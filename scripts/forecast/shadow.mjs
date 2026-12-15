// A read-only challenger, never an input to ventilation, set points or alarms.
// Uses one immutable row per forecast target time and horizon. The receipt timestamp
// of a resolved outcome matters: an old value may have arrived only after a gap.
import { SLOT_MS, TARGETS, inWorkHours, outsideModel } from "./grid.mjs";
import { intervalScores, pointScores, quantile, skill } from "./metrics.mjs";

export const SHADOW_VERSION = 1;
export const LOOKBACK_MS = 48 * 3600000;
const MIN_FIT = 8;
const MAX_MOVE = { co2: 30, temperature: 0.5, humidity: 4, pm25: 10, tvoc: 0.3 };
const finite = Number.isFinite;
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const median = values => quantile(values.sort((a, b) => a - b), 0.5);
const dayNumber = t => Math.floor((t - 1 + 8 * 3600000) / 86400000);

// Fit the fraction of model movement to keep. A weighted median of the ratios
// minimises absolute error on the local linear path base + w (model - base).
// Cap leverage and add a small prior at w = 1 to stabilise short samples.
function movementWeight(pool, cap) {
  const ratios = [];
  for (const row of pool) {
    const move = row.predicted - row.base;
    if (move === 0) continue;
    ratios.push({ x: clamp((row.actual - row.base) / move, 0, 1), w: Math.min(Math.abs(move), cap) });
  }
  if (!ratios.length) return 1;
  ratios.push({ x: 1, w: 2 * median(ratios.map(r => r.w)) });
  let half = ratios.reduce((sum, r) => sum + r.w, 0) / 2;
  for (const item of ratios.sort((a, b) => a.x - b.x)) {
    half -= item.w;
    if (half < 0) return item.x;
  }
  return 1;
}

function usableInput(row) {
  return finite(row.issued) && Number.isSafeInteger(row.t) && row.t > 0 && row.t % SLOT_MS === 0 &&
    finite(row.origin) && row.origin <= row.issued && Number.isSafeInteger(row.lead) && row.lead > 0 &&
    row.issued < row.t - SLOT_MS && row.t - row.origin === row.lead * 60000 &&
    !outsideModel(row.target, row.base) && !outsideModel(row.target, row.predicted);
}

const cutOff = row => Math.min(row.issued, row.received ?? row.issued);

export function shadowAt(row, archive) {
  if (!usableInput(row) || row.grade === "poor") return null;
  // Both the outcome and its first report must predate the issue. No observations
  // at the origin are used to fit the correction. Work hours are known in advance,
  // actual target occupancy is withheld until scoring.
  const work = inWorkHours(row.t);
  const eligible = archive.filter(p =>
    p.target === row.target && p.lead === row.lead && p.source === row.source && p.model === row.model &&
    p.t >= row.origin - LOOKBACK_MS && p.t <= row.origin - SLOT_MS &&
    finite(p.observed) && p.observed >= p.t && p.observed < cutOff(row) && !outsideModel(p.target, p.actual) &&
    usableInput(p) && p.grade !== "poor" && inWorkHours(p.t) === work
  );
  const pool = [...new Map(eligible.map(p => [p.t, p])).values()];
  if (pool.length < MIN_FIT) return null;
  const cap = MAX_MOVE[row.target], spec = TARGETS[row.target];
  const weight = movementWeight(pool, cap);
  const blend = p => p.base + weight * (p.predicted - p.base);
  const bias = median(pool.map(p => p.actual - blend(p))) * pool.length / (pool.length + MIN_FIT);
  const move = clamp(blend(row) + bias - row.predicted, -cap, cap);
  const value = clamp(row.predicted + move, spec.min, spec.max);
  return {
    version: SHADOW_VERSION, value: Number(value.toFixed(spec.digits + 1)),
    n: pool.length, weight: Number(weight.toFixed(4)), latest: Math.max(...pool.map(p => p.observed)),
  };
}

// A replay is not an issued forecast. Require the exact origin reading (never a
// nearest neighbour) to compare with holding the last value. Allow one 10-minute
// observation lag before using a historical residual. No replay row enters storage.
export function shadowReplay(points, target, lead, asOf) {
  if (!Array.isArray(points) || !finite(asOf) || !Number.isSafeInteger(lead) ||
      lead <= 0 || !Object.hasOwn(TARGETS, target)) return [];
  const byTime = new Map();
  for (const p of points) {
    if (!Number.isSafeInteger(p?.t) || p.t % SLOT_MS || p.t > asOf || !finite(p.actual) || !finite(p.predicted)) continue;
    const previous = byTime.get(p.t);
    const conflict = previous === null || (previous && (previous.predicted !== p.predicted || previous.actual !== p.actual));
    byTime.set(p.t, conflict ? null : p);
  }
  const rows = [];
  for (const p of [...byTime.values()].filter(Boolean).sort((a, b) => a.t - b.t)) {
    const origin = p.t - lead * 60000;
    const base = byTime.get(origin)?.actual;
    if (!finite(base)) continue;
    const row = { target, lead, t: p.t, origin, issued: origin, observed: p.t + SLOT_MS, base, grade: p.grade ?? "good",
      predicted: p.predicted, actual: p.actual, low: p.low, high: p.high };
    row.shadow = shadowAt(row, rows);
    row.occupied = typeof p.occupied === "boolean" ? p.occupied : null;
    rows.push(row);
  }
  return rows;
}

const validPair = row => finite(row.actual) && finite(row.predicted) && finite(row.base);
const pointError = (rows, field) => pointScores(rows.map(r => ({ actual: r.actual, predicted: field(r) }))).mae;
function compare(rows, field, threshold) {
  const mae = pointError(rows, field);
  if (threshold == null) return { mae };
  const high = r => r.actual > threshold;
  const alerted = r => field(r) > threshold;
  const misses = rows.filter(r => high(r) && !alerted(r)).length;
  const falseAlarms = rows.filter(r => !high(r) && alerted(r)).length;
  return { mae, misses, falseAlarms };
}

export function scoreGroup(input, threshold = null) {
  const rows = input.filter(validPair);
  const bands = intervalScores(rows.filter(r => finite(r.low) && finite(r.high) && r.low <= r.predicted && r.predicted <= r.high), 0.8);
  const mae = pointError(rows, r => r.predicted);
  const persistenceMae = pointError(rows, r => r.base);
  const matched = rows.filter(r => r.shadow?.version === SHADOW_VERSION && usableInput(r) &&
    !outsideModel(r.target, r.shadow.value) && Number.isSafeInteger(r.shadow.n) && r.shadow.n >= MIN_FIT &&
    finite(r.shadow.latest) && r.shadow.latest >= r.origin - LOOKBACK_MS && r.shadow.latest < cutOff(r));
  const original = compare(matched, r => r.predicted, threshold);
  const candidate = compare(matched, r => r.shadow.value, threshold);
  const held = compare(matched, r => r.base, threshold);
  return {
    samples: rows.length, mae, persistenceMae, skill: skill(mae, persistenceMae),
    held80: bands.coverage, bandSamples: bands.n,
    shadow: {
      n: matched.length, days: new Set(matched.map(r => dayNumber(r.t))).size,
      original, candidate, held, skill: skill(candidate.mae, original.mae),
      positives: threshold == null ? null : matched.filter(r => r.actual > threshold).length,
    },
  };
}

// A descriptive error decomposition, never a correction. Use only the latest
// contiguous run of scored windows. A gap, model change or clipped input cannot
// masquerade as a trend. The 10-minute targets may have overlapping lead times.
export function recentChange(pairs) {
  const end = [...pairs].sort((a, b) => b.t - a.t);
  const last = end[0];
  if (!last || !Object.hasOwn(TARGETS, last.target)) return null;
  const selected = [];
  for (const row of end) {
    if (selected.length === 6 || !validPair(row) || !usableInput(row) ||
        row.target !== last.target || row.model !== last.model || row.source !== last.source ||
        row.lead !== last.lead || row.level !== last.level || row.grade === "poor" ||
        !finite(row.received) || row.received >= row.t - SLOT_MS ||
        !finite(row.observed) || row.observed < row.t || outsideModel(row.target, row.actual) ||
        row.t !== last.t - selected.length * SLOT_MS) break;
    selected.push(row);
  }
  if (selected.length < 3) return null;
  const mean = f => selected.reduce((sum,row) => sum+f(row),0)/selected.length;
  const predictedMove = mean(row => row.predicted-row.base);
  const actualMove = mean(row => row.actual-row.base);
  return {
    target:last.target, lead:last.lead, start:selected.at(-1).t, stop:last.t,
    samples:selected.length, high:selected.filter(row=>row.predicted>row.actual).length,
    low:selected.filter(row=>row.predicted<row.actual).length,
    predictedMove, actualMove, bias:predictedMove-actualMove,
    overlap:last.lead * 60000 > SLOT_MS,
  };
}

// Fixed screening criteria for deciding whether further validation is warranted.
// A pass does not promote a model. Actual seat evidence is a separate split from
// the calendar. Missing seats are never reclassified as an empty room.
export function auditScores(rows, target) {
  const threshold = target === "co2" ? 800 : target === "pm25" ? 35 : null;
  const pairs = rows.filter(validPair);
  const group = predicate => scoreGroup(pairs.filter(predicate), threshold);
  const all = scoreGroup(pairs, threshold);
  const work = group(r => inWorkHours(r.t));
  const off = group(r => !inWorkHours(r.t));
  const occupied = group(r => r.occupied === true);
  const empty = group(r => r.occupied === false);
  const unknown = pairs.length - occupied.samples - empty.samples;
  let verdict = "insufficient";
  const evidence = [all.shadow, work.shadow, occupied.shadow];
  if (all.shadow.n >= 72 && all.shadow.days >= 5 && work.shadow.n >= 24 && occupied.shadow.n >= 24 &&
      evidence.every((s, i) => s.n >= [all, work, occupied][i].samples / 2)) {
    const safer = s => s.candidate.misses <= s.original.misses && s.candidate.falseAlarms <= s.original.falseAlarms;
    const improves = s => s.candidate.mae < s.original.mae && s.candidate.mae < s.held.mae;
    if (!evidence.every(improves) || all.shadow.skill < 0.05) verdict = "no-gain";
    else if (threshold != null && !evidence.every(safer)) verdict = "more-errors";
    else if (threshold == null || all.shadow.positives >= 3) verdict = "review";
  }
  return { all, work, off, occupied, empty, unknown, threshold, verdict };
}

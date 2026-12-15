// Local, read-only competition. Decisions are frozen before outcomes arrive.
// Never feed a replay candidate, a ranking or an alarm screen to the controls.
import { SLOT_MS, TARGETS, inWorkHours, onGrid, outsideModel } from "./grid.mjs";
import { LOOKBACK_MS, SHADOW_VERSION } from "./shadow.mjs";
import { quantile, skill } from "./metrics.mjs";

export const POLICY_VERSION = 1;
const FIT_PAIRS = 8, MIN_BLOCKS = 3;
const finite = Number.isFinite;
const horizon = r => r.lead * 60000;
const asOf = r => Math.min(r.issued, r.received ?? r.issued);
const line = target => target === "co2" ? 800 : target === "pm25" ? 35 : null;
const validClock = r => onGrid(r.t) && onGrid(r.origin) && [60, 180].includes(r.lead) &&
  r.t - r.origin === horizon(r) && finite(r.issued) && r.origin <= r.issued &&
  (r.received == null || finite(r.received)) && Math.max(r.issued, r.received ?? 0) < r.t - SLOT_MS;
const validPrior = (r, n, latest) => Number.isSafeInteger(n) && n >= FIT_PAIRS &&
  Number.isSafeInteger(latest) && latest >= r.origin - LOOKBACK_MS && latest < asOf(r);
const usable = r => ["good", "fair"].includes(r.grade) && !outsideModel(r.target, r.base) &&
  !outsideModel(r.target, r.predicted);
const hasCorrection = r => r.shadow?.version === SHADOW_VERSION && usable(r) &&
  !outsideModel(r.target, r.shadow.value) && validPrior(r, r.shadow.n, r.shadow.latest);
const expert = {
  original: r => r.predicted,
  held: r => r.base,
  adjusted: r => hasCorrection(r) ? r.shadow.value : r.predicted,
};
const day = t => Math.floor((t - 1 + 8 * 3600000) / 86400000);

// Historical updates cannot silently resolve conflicts or count one target twice.
function unique(rows) {
  const map = new Map();
  for (const r of rows) map.set(r.t, map.has(r.t) ? null : r);
  return [...map.values()].filter(Boolean).sort((a, b) => a.t - b.t);
}

// A challenger must beat the issued forecast on pooled error AND win more
// horizon-sized blocks than it loses. Blocks mitigate a burst of near-identical
// forecasts dominating the vote. They are not independent observations.
function fit(rows, estimate, threshold) {
  let sum = 0, gaps = 0, falseAlarms = 0;
  const blocks = new Map();
  for (const r of rows) {
    const prediction = estimate(r), abs = Math.abs(prediction - r.actual);
    sum += abs;
    if (threshold != null && r.actual > threshold && prediction <= threshold) gaps++;
    if (threshold != null && r.actual <= threshold && prediction > threshold) falseAlarms++;
    const t = Math.floor((r.t - 1) / horizon(r));
    blocks.set(t, (blocks.get(t) || 0) + abs);
  }
  return { sum, gaps, falseAlarms, blocks };
}

// Flat scalar fields keep the local evidence log immutable when a detached copy
// goes to other views. The selected value can always be recovered from this row.
export function policyAt(row, archive) {
  const stamp = (choice, n = 0, latest = null) => ({
    policyVersion: POLICY_VERSION, policyChoice: choice, policyN: n, policyLast: latest,
  });
  if (!validClock(row) || !usable(row)) return stamp("blocked");
  const work = inWorkHours(row.t), threshold = line(row.target);
  const pool = unique(archive.filter(p =>
    p.target === row.target && p.lead === row.lead && p.source === row.source && p.model === row.model &&
    (p.received == null) === (row.received == null) && p.t >= row.origin - LOOKBACK_MS &&
    p.t <= row.origin - SLOT_MS && validClock(p) && usable(p) && inWorkHours(p.t) === work &&
    !outsideModel(p.target, p.actual) && Number.isSafeInteger(p.observed) &&
    p.observed >= p.t && p.observed < asOf(row)
  ));
  const n = pool.length, latest = n ? Math.max(...pool.map(p => p.observed)) : null;
  if (n < FIT_PAIRS) return stamp("warming", n, latest);
  const original = fit(pool, expert.original, threshold);
  if (original.blocks.size < MIN_BLOCKS) return stamp("warming", n, latest);
  let choice = "original", best = original.sum;
  for (const key of ["held", "adjusted"]) {
    if (key === "adjusted" && !hasCorrection(row)) continue;
    // Never erase an alert in the current forecast to improve average error.
    if (threshold != null && row.predicted > threshold && expert[key](row) <= threshold) continue;
    const alt = fit(pool, expert[key], threshold);
    if (alt.sum >= best || alt.sum > 0.95 * original.sum ||
        alt.gaps > original.gaps || alt.falseAlarms > original.falseAlarms) continue;
    let votes = 0;
    for (const [block, error] of alt.blocks) votes += Math.sign(original.blocks.get(block) - error);
    if (votes <= 0) continue;
    choice = key;
    best = alt.sum;
  }
  return stamp(choice, n, latest);
}

// Historical scoring explicitly opts in to reconstruction. The live ledger is
// never backfilled. Rows with receipt timestamps belong to prospective capture.
export function replayLeague(rows) {
  const prior = [];
  for (const row of unique(rows.filter(r => r.received == null && r.issued === r.origin))) {
    prior.push({ ...row, ...policyAt(row, prior) });
  }
  return prior;
}

export function policyChoice(r) {
  if (r.policyVersion !== POLICY_VERSION || !validClock(r)) return null;
  const k = r.policyChoice;
  if (k === "blocked") return usable(r) ? null : k;
  if (!usable(r)) return null;
  if (k === "warming") return Number.isSafeInteger(r.policyN) && r.policyN >= 0 &&
    (r.policyN === 0 ? r.policyLast === null : validPrior(r, FIT_PAIRS, r.policyLast)) ? k : null;
  if (typeof k !== "string" || !Object.hasOwn(expert, k) || !validPrior(r, r.policyN, r.policyLast) ||
      (k === "adjusted" && !hasCorrection(r))) return null;
  const threshold = line(r.target);
  if (threshold != null && r.predicted > threshold && expert[k](r) <= threshold) return null;
  return k;
}

export function policyValue(r) {
  const key = policyChoice(r);
  return key == null ? null : (expert[key] || expert.original)(r);
}

function spaced(rows) {
  const result = [];
  for (const row of rows) if (!result.length || row.origin >= result.at(-1).t) result.push(row);
  return result;
}

function score(rows, value, threshold) {
  const errors = [];
  let misses = 0, falseAlarms = 0, under = 0;
  for (const row of rows) {
    const prediction = value(row);
    errors.push(Math.abs(prediction - row.actual));
    if (prediction < row.actual) under++;
    if (threshold != null && row.actual > threshold && prediction <= threshold) misses++;
    if (threshold != null && row.actual <= threshold && prediction > threshold) falseAlarms++;
  }
  return {
    mae: rows.length ? errors.reduce((sum, n) => sum + n, 0) / rows.length : null,
    p90: quantile(errors.sort((a, b) => a - b), 0.9), under,
    misses: threshold != null ? misses : null, falseAlarms: threshold != null ? falseAlarms : null,
  };
}

// Require one origin/target grid, source, model and issuance type throughout.
// In the absence of a registered policy, retain the two original comparators.
// All methods receive the same targets, including warm-up and extreme outcomes.
export function scoreLeague(input, target, lead, mode) {
  if (!Object.hasOwn(TARGETS, target) || ![60, 180].includes(lead) || !["replay", "issued"].includes(mode)) return null;
  const paired = unique(input.filter(r => r.target === target && r.lead === lead && validClock(r) &&
    (mode === "issued" ? finite(r.received) && Boolean(r.source) && finite(r.model) :
      r.received == null && r.issued === r.origin) &&
    [r.actual, r.predicted, r.base, r.observed].every(finite) && r.observed >= r.t
  ));
  if (!paired.length || paired.some(r => r.source !== paired[0].source || r.model !== paired[0].model)) return null;
  const recorded = paired.filter(r => policyChoice(r) != null);
  const rows = recorded.length ? recorded : paired;
  const threshold = line(target);
  const choices = { held: 0, original: 0, adjusted: 0, warming: 0, blocked: 0 };
  for (const r of recorded) choices[policyChoice(r)]++;
  const n = rows.length, days = new Set(rows.map(r => day(r.t))).size;
  const clipped = rows.filter(r => outsideModel(target, r.base) || outsideModel(target, r.actual)).length;
  const candidates = rows.filter(hasCorrection).length;
  const enabled = choices.held + choices.original + choices.adjusted;
  const switched = choices.held + choices.adjusted;
  const positive = threshold == null ? null : rows.filter(r => r.actual > threshold);
  const models = { original: expert.original, held: expert.held };
  if (candidates) models.adjusted = expert.adjusted;
  if (enabled) models.policy = policyValue;
  const groups = {
    all: rows, work: rows.filter(r => inWorkHours(r.t)), occupied: rows.filter(r => r.occupied === true),
    rising: rows.filter(r => r.actual > r.base), spaced: spaced(rows),
  };
  const scores = {};
  for (const [name, group] of Object.entries(groups)) {
    const available = group.filter(r => Object.hasOwn(expert, policyChoice(r))).length;
    const result = scores[name] = { n: group.length, available };
    for (const [key, value] of Object.entries(models)) result[key] = score(group, value, threshold);
  }
  const worst = rows.reduce((a, b) =>
    Math.abs(a.predicted - a.actual) > Math.abs(b.predicted - b.actual) ? a : b);
  const references = [scores.all, scores.work, scores.occupied, scores.spaced];
  const better = s => s.policy.mae < s.original.mae && s.policy.mae < s.held.mae;
  const safer = s => s.policy.misses <= s.original.misses && s.policy.falseAlarms <= s.original.falseAlarms;
  const gain = enabled ? skill(scores.all.policy.mae, scores.all.original.mae) : null;
  const distinctHigh = positive ? spaced(positive).length : null;
  let verdict = "collect";
  if (clipped) verdict = "verify";
  else if (mode === "replay") verdict = "replay";
  else if (n >= 72 && days >= 5 && scores.work.n >= 24 && scores.occupied.n >= 24 &&
      references.every(s => s.available >= s.n / 2)) {
    if (!references.every(better) || gain < 0.05) verdict = "no-gain";
    else if (threshold != null && !references.every(safer)) verdict = "risk";
    else if (threshold == null || distinctHigh >= 3) verdict = "review";
  }
  return {
    mode, target, lead, scores, threshold, positives: positive?.length ?? null, distinctHigh,
    days, clipped, n, skipped: paired.length - rows.length, candidates, enabled, switched, choices,
    gain, verdict, start: rows[0].t, end: rows.at(-1).t,
    worst: { t: worst.t, forecast: worst.predicted, actual: worst.actual, policy: policyValue(worst) },
  };
}

// Descriptive CO₂ experiment for the native 7-day and 30-day diagnostics.
// The predictor sees only the trailing window. It never reads the measured
// outcome, control actions, a weather replay or any full-period sensor offsets.
import { AIR, historyGrid, validSample } from "../shared/history-grid.js";
import { inWorkHours, parseTime } from "../../../scripts/forecast/grid.mjs";

export const DECAY_METHOD = Object.freeze({
  version: "co2-coherent-decline-v1", backgroundHours: 24, backgroundQuantile: 0.10,
  lagMinutes: 60, agreeingSensors: 4, minimumExcessPpm: 20, minimumDropPpm: 8,
  relaxationWeight: 0.5, largeUnderestimatePpm: 50, screeningPpm: 800,
});
const method = DECAY_METHOD;
const day = 86400000;
const order = (a, b) => a - b;
const horizons = { 7: [60, 180, 360], 30: [72, 216, 360] };

export function closedGrid(h, now) {
  if (!h || h.kind !== "sampled" || h.aggregation !== "last" || h.preview || h.simulated ||
      h.demo || h.error || (h.site != null && h.site !== "ZB202") ||
      ["demo", "file", "csv", "simulation"].includes(h.source) ||
      (h.failed != null && !Array.isArray(h.failed)) ||
      !Number.isSafeInteger(now)) return null;
  const captured = parseTime(h.capturedAt), grid = historyGrid(h.days, h.stop);
  if (!grid || grid.stop !== h.stop || h.stop > now || grid.start !== h.start ||
      h.stepMinutes !== grid.stepMinutes || !Number.isSafeInteger(captured) ||
      captured < h.stop || captured > now + 30000 || (h.expected != null && h.expected !== grid.expected) ||
      (h.hours != null && h.hours !== grid.hours) ||
      (h.requestHours != null && h.requestHours !== grid.requestHours)) return null;
  const step = grid.stepMinutes * 60000;
  const channels = [];
  for (const id of AIR) {
    const source = h.sensors?.[id]?.co2;
    if (!Array.isArray(source) || !source.length || h.failed?.includes(id)) return null;
    const data = new Map();
    for (const pair of source) {
      if (!Array.isArray(pair) || pair.length !== 2) return null;
      const [t, value] = pair;
      if (!Number.isSafeInteger(t) || t % step || t <= grid.start || t > grid.stop) return null;
      // Conflicting duplicates make this station unavailable for the slot.
      const conflict = data.has(t) && data.get(t) !== value;
      data.set(t, validSample("co2", value) && !conflict ? value : null);
    }
    channels.push(data);
  }
  const rooms = Array.from({ length: grid.expected }, (_, i) => {
    const t = grid.start + (i + 1) * step;
    const values = channels.map(c => c.get(t));
    if (!values.every(Number.isFinite)) return null;
    return { t, values, median: values.slice().sort(order)[2] };
  });
  return { grid, rooms };
}

// A strict prefix ending at the issue's origin. A missing 24-hour history
// falls back to holding the actual origin and remains in the comparison.
function condition(prefix, stepMinutes) {
  const current = prefix.at(-1);
  if (!current) return null;
  const prior = prefix.slice(0, -1);
  const hold = { base: current.median, active: false, fallback: false };
  if (prior.length < method.backgroundHours * 60 / stepMinutes || prior.includes(null)) {
    return { ...hold, fallback: true };
  }
  const sorted = prior.map(r => r.median).sort(order);
  const k = method.backgroundQuantile * (sorted.length - 1);
  const i = Math.floor(k);
  const background = sorted[i] + (sorted[Math.ceil(k)] - sorted[i]) * (k - i);
  const excess = current.median - background;
  const lag = Math.ceil(method.lagMinutes / stepMinutes);
  const previous = prior.at(-lag);
  if (excess < method.minimumExcessPpm || previous.median - current.median < method.minimumDropPpm) return hold;
  const votes = current.values.filter((v, j) => v < previous.values[j]).length;
  if (votes < method.agreeingSensors) return hold;
  return { ...hold, active: true, excess, retention: excess / (previous.median - background), lag: lag * stepMinutes };
}

function makeBucket() {
  return { n: 0, active: 0, fallback: 0, error: 0, reference: 0, under50: 0, persistenceUnder50: 0,
    above800: 0, missed800: 0, persistenceMissed800: 0, dates: new Set() };
}

function add(group, outcome, start, point) {
  const actual = outcome.median;
  group.n++;
  group.dates.add(Math.floor((outcome.t - 1 + 8 * 3600000) / day));
  if (start.active) group.active++;
  if (start.fallback) group.fallback++;
  group.error += Math.abs(actual - point);
  group.reference += Math.abs(actual - start.base);
  if (actual - point > method.largeUnderestimatePpm) group.under50++;
  if (actual - start.base > method.largeUnderestimatePpm) group.persistenceUnder50++;
  if (actual > method.screeningPpm) {
    group.above800++;
    if (point <= method.screeningPpm) group.missed800++;
    if (start.base <= method.screeningPpm) group.persistenceMissed800++;
  }
}

function summarize({ dates, error, reference, ...counts }) {
  const { n } = counts;
  return { ...counts, days: dates.size, mae: n ? error / n : null, persistenceMae: n ? reference / n : null,
    skill: reference > 0 ? 1 - error / reference : null };
}

// Returns null for incompatible sources. No network, device, DOM or storage.
// An eligible run can have zero pairs. Missing observations never score as zero.
export function decayTrial(history, now = Date.now(), { onPair } = {}) {
  const input = closedGrid(history, now);
  if (!input) return null;
  const { grid, rooms } = input;
  const { days, start, stop, stepMinutes } = grid;
  const count = rooms.filter(Boolean).length;
  const priorSlots = method.backgroundHours * 60 / stepMinutes;
  const prefix = [];
  const conditions = rooms.map(room => {
    prefix.push(room);
    if (prefix.length > priorSlots + 1) prefix.shift();
    return condition(prefix, stepMinutes);
  });
  const scores = horizons[days].map(minutes => {
    const all = makeBucket(), work = makeBucket(), off = makeBucket();
    const ahead = minutes / stepMinutes;
    const expected = rooms.length - ahead;
    for (let i = 0; i < expected; i++) {
      const start = conditions[i];
      if (!start) continue;
      const point = start.active ? start.base - method.relaxationWeight * start.excess *
        (1 - start.retention ** (minutes / start.lag)) : start.base;
      const outcome = rooms[i + ahead];
      if (!outcome) continue;
      const workHours = inWorkHours(outcome.t);
      add(all, outcome, start, point);
      add(workHours ? work : off, outcome, start, point);
      // Both instants are the original window ends in Unix milliseconds.
      // Export a detached object so callbacks cannot alter the trial.
      if (typeof onPair === "function") onPair({
        startMs: rooms[i].t, targetMs: outcome.t, minutes,
        active: start.active, fallback: start.fallback, work: workHours,
        initial: start.base, estimate: point, actual: outcome.median,
      });
    }
    return { minutes, expected, unavailable: expected - all.n,
      all: summarize(all), work: summarize(work), off: summarize(off) };
  });
  return { days, start, stop, stepMinutes, capturedAt: history.capturedAt,
    rooms: count, missing: rooms.length - count, method, horizons: scores };
}

// Window-to-window forecast of the room's environment.
//
// Input window: the last 6 hours of every room series (plus the same clock time one day and one
// week earlier). Output window: the next 24 hours of one target at 13 lead times.
//
// Five levels of model complexity share the same inputs and are compared by backtest:
//   L0 persistence      the latest value stays
//   L1 profile          the typical value for that time of the week
//   L2 damped anomaly   profile + the current deviation from it, shrinking with lead time
//   L3 ridge            linear regression on the whole input window, one model per lead time
//   L4 ridge + trees    L3 plus boosted regression trees fitted to what L3 leaves unexplained
import { hkClock, median } from "./dataset.mjs";

export const SLOT_MS = 10 * 60000;
export const HORIZONS = [1, 2, 3, 6, 9, 12, 18, 24, 36, 48, 72, 108, 144]; // slots: 10 min … 24 h
export const LEVELS = ["persistence", "profile", "damped", "ridge", "boosted"];
export const WINDOW_SLOTS = 36; // 6-hour input window
const WINSOR = 0.05; // share of training targets capped at each end (robust fit)

export const TARGETS = {
  co2: { unit: "ppm", digits: 0, min: 380, max: 5000 },
  temperature: { unit: "°C", digits: 1, min: 5, max: 45 },
  humidity: { unit: "%", digits: 0, min: 5, max: 100 },
  pm25: { unit: "µg/m³", digits: 0, min: 0, max: 500 },
  tvoc: { unit: "", digits: 1, min: 0, max: 500 },
};
const CONTEXT = ["co2", "temperature", "humidity", "noise", "power", "light"];

// Hong Kong general holidays in the data period; the room then follows the weekend pattern.
export const HOLIDAYS = new Set(["2026-09-26", "2026-10-01", "2026-10-19", "2026-12-25", "2026-12-26", "2027-01-01"]);

const finite = Number.isFinite;

export function dayType(tMs) {
  const clock = hkClock(tMs - 1); // a slot is labelled by its end, so 00:00 belongs to the day before
  return { type: clock.weekend || HOLIDAYS.has(clock.dateKey) ? 1 : 0, slot: clock.slot, hour: clock.hour };
}

// Typical value for each (weekday | weekend, 10-minute slot): the median of the last `weeks` weeks
// before index `end`, smoothed over ±20 minutes. Slots without data fall back to the overall median.
export function buildProfile(values, t, end = values.length, weeks = 6) {
  const start = Math.max(0, end - weeks * 7 * 144);
  const buckets = [Array.from({ length: 144 }, () => []), Array.from({ length: 144 }, () => [])];
  const all = [];
  for (let i = start; i < end; i += 1) {
    if (!finite(values[i])) continue;
    const { type, slot } = dayType(t[i]);
    buckets[type][slot].push(values[i]);
    all.push(values[i]);
  }
  const overall = median(all) ?? 0;
  const table = buckets.map((day) => {
    const raw = day.map((bucket) => (bucket.length >= 3 ? median(bucket) : null));
    return raw.map((_, slot) => {
      const near = [];
      for (let k = -2; k <= 2; k += 1) { const value = raw[(slot + k + 144) % 144]; if (value !== null) near.push(value); }
      return near.length ? near.reduce((a, b) => a + b, 0) / near.length : overall;
    });
  });
  return { table, overall, samples: all.length };
}

export const profileAt = (profile, tMs) => { const { type, slot } = dayType(tMs); return profile.table[type][slot]; };

function windowMean(values, end, length, minShare = 0.5) {
  let total = 0;
  let count = 0;
  for (let i = Math.max(0, end - length + 1); i <= end; i += 1) if (finite(values[i])) { total += values[i]; count += 1; }
  return count >= length * minShare ? total / count : null;
}

// Grams of water per kg of dry air; the room's humidity follows outdoor moisture, not outdoor RH.
export function humidityRatio(temperatureC, humidityPct) {
  if (!finite(temperatureC) || !finite(humidityPct)) return null;
  const saturation = 0.61094 * Math.exp(17.625 * temperatureC / (temperatureC + 243.04)); // kPa
  const vapour = saturation * humidityPct / 100;
  return 622 * vapour / (101.325 - vapour);
}

export const FEATURE_NAMES = [
  "own.now", "own.mean1h", "own.mean3h", "own.mean6h", "own.mean24h", "own.change30", "own.change60", "own.sameTimeBefore",
  "own.now×workTarget", "own.now×offTarget", "profile.change",
  ...CONTEXT.map((name) => `ctx.${name}`), "ctx.noise1h", "ctx.doors1h",
  "cal.sin1", "cal.cos1", "cal.sin2", "cal.cos2", "cal.offDayTarget", "cal.workNow", "cal.workTarget",
  // Outdoor inputs are differences, never levels: levels drift with the season and a model fitted
  // in summer would extrapolate in winter.
  "out.tempChange", "out.tempVsDay", "out.moistChange", "out.moistVsDay", "out.solarNow", "out.solarTarget", "out.pm25Change", "out.pm25VsDay",
];

const isWork = (clock) => clock.type === 0 && clock.hour >= 8.5 && clock.hour < 19;

// Shared state for building rows: profiles of every series (from data before `end` only) and
// samplers for the outdoor series.
// `tables` (from a trained model) replaces the profiles so that serving uses exactly what training used.
export function makeContext(ds, outdoor, end = ds.n, weeks = 6, tables = null) {
  const profiles = {};
  const clocks = ds.t.map((tMs) => dayType(tMs));
  const typical = {}; // profile value at every index, and its running sum for window means
  for (const name of new Set([...Object.keys(TARGETS), ...CONTEXT])) {
    profiles[name] = tables?.[name] ? { table: tables[name] } : buildProfile(ds[name], ds.t, end, weeks);
    const values = new Float64Array(ds.n);
    const running = new Float64Array(ds.n + 1);
    for (let i = 0; i < ds.n; i += 1) { values[i] = profiles[name].table[clocks[i].type][clocks[i].slot]; running[i + 1] = running[i] + values[i]; }
    typical[name] = { values, running };
  }
  return { ds, profiles, outdoor, clocks, typical };
}

// The input window at origin index i for a forecast `h` slots ahead. Returns null when the target
// series has no fresh value at the origin (no forecast can start from a missing reading).
export function featureRow(context, target, i, h, tTarget = context.ds.t[i] + h * SLOT_MS) {
  const { ds, profiles, outdoor, clocks, typical } = context;
  const y = ds[target];
  if (!finite(y[i])) return null;
  const tNow = ds.t[i];
  const profile = profiles[target];
  const own = typical[target];
  const pNow = own.values[i];
  const pTarget = i + h < ds.n ? own.values[i + h] : profileAt(profile, tTarget);
  const anomaly = y[i] - pNow;
  const typicalMean = (name, length) => { const start = Math.max(0, i - length + 1); return (typical[name].running[i + 1] - typical[name].running[start]) / (i + 1 - start); };
  const meanAnomaly = (length) => {
    const mean = windowMean(y, i, length);
    return mean === null ? anomaly : mean - typicalMean(target, length);
  };
  // Same clock time as the target, one day earlier (one week earlier for the 24-hour lead).
  const back = i + h - (h < 144 ? 144 : 1008);
  const before = back >= 0 && finite(y[back]) ? y[back] - own.values[back] : 0;
  const now = clocks[i];
  const then = i + h < ds.n ? clocks[i + h] : dayType(tTarget);
  const workTarget = isWork(then) ? 1 : 0;
  const angle = 2 * Math.PI * then.hour / 24;
  const contextValues = CONTEXT.map((name) => (name === target || !finite(ds[name][i]) ? 0 : ds[name][i] - typical[name].values[i]));
  const noise1h = windowMean(ds.noise, i, 6);
  let doors = 0;
  for (let k = Math.max(0, i - 5); k <= i; k += 1) doors += ds.doorEvents[k] || 0;
  const out = (field, tMs) => outdoor?.[field]?.(tMs) ?? null;
  const moist = (tMs) => humidityRatio(out("temperature", tMs), out("humidity", tMs));
  const minus = (a, b) => (finite(a) && finite(b) ? a - b : null);
  // Mean of the 24 hours before the origin, sampled every 3 hours.
  const dayMean = (read) => { let total = 0; let count = 0; for (let k = 0; k < 8; k += 1) { const value = read(tNow - k * 3 * 3600000); if (finite(value)) { total += value; count += 1; } } return count >= 4 ? total / count : null; };
  const temp = (tMs) => out("temperature", tMs);
  const pm = (tMs) => out("pm25", tMs);
  const outdoorValues = [
    minus(temp(tTarget), temp(tNow)), minus(temp(tTarget), dayMean(temp)), minus(moist(tTarget), moist(tNow)), minus(moist(tTarget), dayMean(moist)),
    out("solar", tNow), out("solar", tTarget), minus(pm(tTarget), pm(tNow)), minus(pm(tTarget), dayMean(pm)),
  ];
  return {
    x: [
      anomaly, meanAnomaly(6), meanAnomaly(18), meanAnomaly(36), meanAnomaly(144),
      i >= 3 && finite(y[i - 3]) ? y[i] - y[i - 3] : 0, i >= 6 && finite(y[i - 6]) ? y[i] - y[i - 6] : 0, before,
      anomaly * workTarget, anomaly * (1 - workTarget), pTarget - pNow,
      ...contextValues, noise1h === null ? 0 : noise1h - typicalMean("noise", 6), doors,
      Math.sin(angle), Math.cos(angle), Math.sin(2 * angle), Math.cos(2 * angle), then.type, isWork(now) ? 1 : 0, workTarget,
      ...outdoorValues.map((value) => (finite(value) ? value : NaN)),
    ],
    now: y[i], pNow, pTarget, anomaly,
  };
}

// ---- L3: ridge regression on standardised inputs ---------------------------------------------

export function fitRidge(rows, targets, lambda = 30) {
  const n = rows.length;
  const p = rows[0].length;
  const mean = new Array(p).fill(0);
  const scale = new Array(p).fill(0);
  const counts = new Array(p).fill(0);
  for (const row of rows) row.forEach((value, j) => { if (finite(value)) { mean[j] += value; counts[j] += 1; } });
  for (let j = 0; j < p; j += 1) mean[j] = counts[j] ? mean[j] / counts[j] : 0;
  for (const row of rows) row.forEach((value, j) => { if (finite(value)) scale[j] += (value - mean[j]) ** 2; });
  for (let j = 0; j < p; j += 1) scale[j] = counts[j] > 1 ? Math.sqrt(scale[j] / counts[j]) : 0;
  const yMean = targets.reduce((a, b) => a + b, 0) / n;
  const a = Array.from({ length: p }, () => new Float64Array(p));
  const b = new Float64Array(p);
  const z = new Float64Array(p);
  for (let r = 0; r < n; r += 1) {
    const row = rows[r];
    for (let j = 0; j < p; j += 1) z[j] = scale[j] > 1e-9 && finite(row[j]) ? (row[j] - mean[j]) / scale[j] : 0;
    const dy = targets[r] - yMean;
    for (let j = 0; j < p; j += 1) {
      if (z[j] === 0) continue;
      b[j] += z[j] * dy;
      const aj = a[j];
      for (let k = j; k < p; k += 1) aj[k] += z[j] * z[k];
    }
  }
  for (let j = 0; j < p; j += 1) { for (let k = 0; k < j; k += 1) a[j][k] = a[k][j]; a[j][j] += lambda * n / 1000 + 1e-6; }
  // Gaussian elimination with partial pivoting.
  const w = Float64Array.from(b);
  for (let col = 0; col < p; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < p; r += 1) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    [w[col], w[pivot]] = [w[pivot], w[col]];
    for (let r = col + 1; r < p; r += 1) {
      const factor = a[r][col] / a[col][col];
      if (!factor) continue;
      for (let k = col; k < p; k += 1) a[r][k] -= factor * a[col][k];
      w[r] -= factor * w[col];
    }
  }
  const beta = new Array(p).fill(0);
  for (let r = p - 1; r >= 0; r -= 1) {
    let total = w[r];
    for (let k = r + 1; k < p; k += 1) total -= a[r][k] * beta[k];
    beta[r] = total / a[r][r];
  }
  return { mean, scale, beta, intercept: yMean };
}

export function predictRidge(model, row) {
  let total = model.intercept;
  for (let j = 0; j < row.length; j += 1) {
    if (model.scale[j] > 1e-9 && finite(row[j])) total += model.beta[j] * (row[j] - model.mean[j]) / model.scale[j];
  }
  return total;
}

// ---- L4: gradient-boosted regression trees (least squares, histogram splits) -------------------

export function fitTrees(rows, residuals, { trees = 60, depth = 3, rate = 0.08, bins = 24, minLeaf = 40 } = {}) {
  const n = rows.length;
  const p = rows[0].length;
  // Bin edges from quantiles of each input; missing values go to bin 0.
  const edges = [];
  const binned = Array.from({ length: p }, () => new Uint8Array(n));
  for (let j = 0; j < p; j += 1) {
    const sorted = rows.map((row) => row[j]).filter(finite).sort((x, y) => x - y);
    const cut = [];
    for (let b = 1; b < bins; b += 1) {
      const value = sorted[Math.floor(b * (sorted.length - 1) / bins)];
      if (sorted.length && (cut.length === 0 || value > cut[cut.length - 1])) cut.push(value);
    }
    edges.push(cut);
    for (let r = 0; r < n; r += 1) binned[j][r] = binOf(cut, rows[r][j]);
  }
  const gradient = Float64Array.from(residuals);
  const forest = [];
  for (let m = 0; m < trees; m += 1) {
    const tree = growTree(binned, gradient, edges, depth, minLeaf, p, n);
    forest.push(tree);
    for (let r = 0; r < n; r += 1) gradient[r] -= rate * leafValue(tree, (j) => binned[j][r]);
  }
  return { edges, forest, rate };
}

function binOf(cut, value) {
  if (!finite(value)) return 0;
  let low = 0;
  let high = cut.length;
  while (low < high) { const middle = (low + high) >> 1; if (value > cut[middle]) low = middle + 1; else high = middle; }
  return low + 1;
}

function growTree(binned, gradient, edges, depth, minLeaf, p, n) {
  const build = (index, level) => {
    let total = 0;
    for (const r of index) total += gradient[r];
    const node = { value: total / index.length };
    if (level >= depth || index.length < 2 * minLeaf) return node;
    let best = null;
    for (let j = 0; j < p; j += 1) {
      const size = edges[j].length + 2;
      if (size <= 2) continue;
      const sums = new Float64Array(size);
      const counts = new Uint32Array(size);
      const column = binned[j];
      for (const r of index) { sums[column[r]] += gradient[r]; counts[column[r]] += 1; }
      let leftSum = 0;
      let leftCount = 0;
      for (let b = 0; b < size - 1; b += 1) {
        leftSum += sums[b];
        leftCount += counts[b];
        const rightCount = index.length - leftCount;
        if (leftCount < minLeaf || rightCount < minLeaf) continue;
        const gain = leftSum ** 2 / leftCount + (total - leftSum) ** 2 / rightCount - total ** 2 / index.length;
        if (!best || gain > best.gain) best = { gain, feature: j, bin: b };
      }
    }
    if (!best || best.gain <= 1e-12) return node;
    const left = [];
    const right = [];
    const column = binned[best.feature];
    for (const r of index) (column[r] <= best.bin ? left : right).push(r);
    node.feature = best.feature;
    node.bin = best.bin;
    node.gain = best.gain;
    node.left = build(left, level + 1);
    node.right = build(right, level + 1);
    return node;
  };
  return build(Array.from({ length: n }, (_, r) => r), 0);
}

function leafValue(node, binAt) {
  let current = node;
  while (current.left) current = binAt(current.feature) <= current.bin ? current.left : current.right;
  return current.value;
}

export function predictTrees(model, row) {
  let total = 0;
  for (const tree of model.forest) total += model.rate * leafValue(tree, (j) => binOf(model.edges[j], row[j]));
  return total;
}

// Share of the trees' total split gain owed to each input (which inputs the trees rely on).
export function treeImportance(model, names = FEATURE_NAMES) {
  const gains = new Array(names.length).fill(0);
  const visit = (node) => { if (!node.left) return; gains[node.feature] += node.gain; visit(node.left); visit(node.right); };
  model.forest.forEach(visit);
  const total = gains.reduce((a, b) => a + b, 0) || 1;
  return names.map((name, j) => ({ name, share: gains[j] / total })).sort((a, b) => b.share - a.share);
}

// ---- Training and prediction for one target and one lead time ----------------------------------

// Rows from origins in [from, to) whose target value is a measurement inside [from, limit).
export function trainingSet(context, target, h, from, to, limit = to, stride = 1) {
  const { ds } = context;
  const y = ds.measured?.[target] || ds[target]; // only real measurements are learnt from
  const rows = [];
  const targets = [];
  const damping = { xy: 0, xx: 0 };
  for (let i = Math.max(from, WINDOW_SLOTS); i < to && i + h < limit; i += stride) {
    if (!finite(y[i + h]) || !finite(y[i])) continue;
    const row = featureRow(context, target, i, h);
    if (!row) continue;
    // Damped level: how much of the current deviation from the profile is still there at the target.
    const residual = y[i + h] - row.pTarget;
    damping.xy += row.anomaly * residual;
    damping.xx += row.anomaly ** 2;
    // Learnt levels predict the change beyond "the deviation stays as it is", so that shrinking
    // the model's weights moves it towards that safe forecast, never towards a stale profile.
    rows.push(row.x);
    targets.push(residual - row.anomaly);
  }
  return { rows, targets, damping: damping.xx > 0 ? Math.min(1, Math.max(0, damping.xy / damping.xx)) : 0 };
}

export function fitHorizon(context, target, h, from, to, { withTrees = true, stride = 1 } = {}) {
  const set = trainingSet(context, target, h, from, to, to, stride);
  if (set.rows.length < 300) return { damping: set.damping, samples: set.rows.length };
  // Robust fit: rare jumps (door left open, sensor glitch, AHU fault) are capped at the 1st and 99th
  // percentile so that a handful of events cannot steer the model for every ordinary hour.
  const sorted = [...set.targets].sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * WINSOR)];
  const high = sorted[Math.ceil(sorted.length * (1 - WINSOR)) - 1];
  const capped = set.targets.map((value) => Math.min(high, Math.max(low, value)));
  const ridge = fitRidge(set.rows, capped);
  let trees = null;
  if (withTrees) {
    const leftover = capped.map((value, r) => value - predictRidge(ridge, set.rows[r]));
    trees = fitTrees(set.rows, leftover);
  }
  return { damping: set.damping, ridge, trees, samples: set.rows.length };
}

// All five levels' predictions for one origin and lead time (null where a level is unavailable).
export function predictLevels(fitted, row, spec) {
  const clamp = (value) => (value === null ? null : Math.min(spec.max, Math.max(spec.min, value)));
  const ridge = fitted.ridge ? row.pTarget + row.anomaly + predictRidge(fitted.ridge, row.x) : null;
  return {
    persistence: clamp(row.now),
    profile: clamp(row.pTarget),
    damped: clamp(row.pTarget + fitted.damping * row.anomaly),
    ridge: clamp(ridge),
    boosted: clamp(ridge !== null && fitted.trees ? ridge + predictTrees(fitted.trees, row.x) : null),
  };
}

// Trees as stored in model.json ({ f, b, l, r } / { v }) → the in-memory form used by predictTrees.
export function unpackTrees(packed) {
  if (!packed) return null;
  const open = (node) => ("v" in node ? { value: node.v } : { feature: node.f, bin: node.b, gain: node.g, left: open(node.l), right: open(node.r) });
  return { rate: packed.rate, edges: packed.edges, forest: packed.forest.map(open) };
}

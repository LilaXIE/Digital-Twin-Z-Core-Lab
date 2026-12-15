// Offline adversarial audit. No site data, network access or control writes.
// Re-evaluate the returned schedule and every reachable six-block grid
// schedule without the production search, beam, clipping or pruning code.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { linkedScenarios } from "../../web/src/twin/data/method-comparison.js";
import { marginalPenalty } from "../../web/src/twin/data/mixed-cost.js";

const climates = [
  // Outside T/RH, start/end room T/RH, marginal half-widths at 60 min
  ["humid", [31, 82], [24, 58], [24.8, 61], [0.4, 3]],
  ["mild", [21.6, 64], [24.1, 57], [24.5, 58], [0.3, 2]],
  ["equal", [24, 60], [24, 60], [24, 60], [0, 0]],
  ["cold-outside", [12, 50], [24, 58], [24, 58], [0.3, 1]],
  ["cold-return", [32, 72], [14, 46], [16, 52], [0.5, 3]],
  ["changing-sign", [24, 58], [23, 50], [26, 70], [1.4, 7]],
  ["both-cold", [11, 62], [15, 48], [16, 52], [0.2, 1]],
  ["missing-bands", [31, 85], [24, 58], [26, 65], null],
];
const profiles = [
  // Baseline equivalent people by block, temporary arrivals, delay,
  // forecast allowance, use recent CO₂ to infer excess load
  ["empty", [0, 0, 0, 0, 0, 0], 0, 0, 0, false],
  ["steady", [4, 4, 4, 4, 4, 4], 0, 0, 25, false],
  ["meeting", [1, 1, 9, 9, 9, 9], 0, 0, 0, false],
  ["surprise", [1, 2, 2, 3, 4, 4], 6, 20, 40, true],
  ["leaving", [9, 9, 6, 2, 1, 0], 0, 0, 60, true],
  ["overload", [8, 8, 9, 9, 9, 9], 6, 0, 100, false],
];
const t0 = Date.UTC(2026, 8, 1, 1);
const iso = minute => new Date(t0 + minute * 60000).toISOString();
const baseline = 90, max = 300, outside = 433, volume = 280, source = 0.005, cop = 4.5;
const moveCost = 0.012 / max;
const epsilon = 1e-6;
const close = (x, y, tol = 1e-9) => {
  if (!(Math.abs(x - y) <= tol)) throw new Error(`${x} != ${y}`);
};

// Recreate just the public inputs. The perfectly predictable synthetic
// ramp produces a blend weight of one with zero extra residual allowance.
// The constant observed history has an analytic implied steady-state load.
function fixture(s) {
  function target(value, end = value, width = 0) {
    return { now: { t: iso(0), value }, quality: { grade: "good" },
      points: [{ t: iso(60), leadMinutes: 60, value: end,
        p80: width === null ? null : [end - width, end + width] }] };
  }
  const { initial, profile, climate, duration, ramp } = s;
  const [, counts, extraPeople, arrival, reserve, infer] = profile;
  const [, weather, first, last, half] = climate;
  const origin = 620;
  const co2 = target(initial, origin + reserve);
  co2.track = { 60: Array.from({ length: 64 }, (_, i) => ({
    t: iso((i - 63) * 30), actual: initial + i - 63, predicted: initial + i - 63,
  })) };
  co2.history = Array.from({ length: 6 }, (_, i) => ({ t: iso((i - 5) * 10), v: initial }));
  const fc = { generatedAt: iso(0), targets: {
    co2, temperature: target(first[0], last[0], half ? half[0] : null),
    humidity: target(first[1], last[1], half ? half[1] : null), pm25: target(9),
  } };
  const rec = {
    generatedAt: iso(0), horizonMinutes: 60, ahu: { running: true, nextStop: iso(duration) },
    co2: { current: initial, at60: { baseline: origin }, limit: 800 },
    occupancy: { measured: !infer, forecast: [...counts, counts[5]].map((n, k) => ({ t: iso(10 * k), n })) },
    airflow: { plan: [90, 120, 120, 90, 60, 60].map((lps, k) => ({ t: iso(10 * k), lps })) },
    assumptions: {
      volumeM3: volume, outdoorPpm: outside, generationLpsPerPerson: source, plantCop: cop,
      maxLps: max, existingLps: baseline, maxFlowChangeFraction: ramp / max, optimizer: "dp",
      floorAreaM2: 46.6, minPerPersonLps: 2.5, minPerAreaLps: 0.3, targetPpm: 750, limitPpm: 800,
    },
  };
  return { system: "mixed", now: t0, valid: true, fresh: true, stale: false, demo: false,
    rec, fc, extraPeople, arrival, supply: { temperatureC: 18, humidityPct: 60 },
    outdoor: { receivedAt: iso(-2), temperature: weather[0], humidity: weather[1] } };
}

// Independent psychrometric algebra with the same pressure convention.
function enthalpy(t, rh) {
  const p = 610.94 * Math.exp(17.625 * t / (243.04 + t)) * rh / 100;
  return 1.006 * t + (2501 + 1.86 * t) * (0.622 * p / (101325 - p));
}

// Hull of all possible marginal costs at the two return-air corners.
// For a coil transition include both the off and active branches.
function marginalRange(climate, minute) {
  const [, weather, first, last, widths] = climate;
  if (!widths) return null;
  const hs = enthalpy(18, 60), ho = enthalpy(...weather);
  const candidates = [];
  for (const sign of [-1, 1]) {
    const hr = enthalpy(...first.map((x, j) => x + (last[j] - x + sign * widths[j]) * minute / 60));
    if (Math.min(ho, hr) < hs) candidates.push(0);
    if (Math.max(ho, hr) > hs) candidates.push((ho - hr) / 3000 / cop);
    if (ho === hr) candidates.push(0);
  }
  return [Math.min(...candidates), Math.max(...candidates)];
}

function inputBlocks(s, output) {
  const [, people, added, arrival, reserve, infer] = s.profile;
  const equilibrium = (s.initial - outside) * baseline / (source * 1e6);
  const gap = infer ? Math.max(0, equilibrium - people[0]) : 0;
  close(output.projection.loadGap, gap);
  close(output.projection.margin, reserve);
  const blocks = Array.from({ length: 6 }, () => ({ minutes: [], floor: 0, lower: 0, upper: 0, shift: 0 }));
  for (let m = 0; m < s.duration; m++) {
    const dt = Math.min(s.duration - m, 1);
    const index = Math.floor(m / 10), block = blocks[index];
    const n = people[index] + (m >= arrival ? added : 0);
    const high = n + Math.max(0, 1 - m / 30) * gap;
    block.minutes.push({ dt, n, high, margin: reserve * (m + dt) / 60 });
    block.floor = Math.max(block.floor, 0.3 * 46.6 + 2.5 * high);
    const range = marginalRange(s.climate, m + dt / 2);
    const productionRate = output.climate.rates[m];
    if (range) {
      close(range[0], productionRate.range.low, 1e-13);
      close(range[1], productionRate.range.high, 1e-13);
    } else assert.equal(productionRate.range, null);
    const [lo, hi] = range || [0, 0];
    const factor = 0.06 * dt;
    const shift = baseline * Math.max(0, lo) * factor;
    block.lower += lo * factor;
    // Do not take credit for economizer operation above the base airflow.
    block.upper += Math.max(0, hi) * factor;
    block.shift += shift;
    for (const q of [0, 20, 89.9, 90, 90.1, 245, 300]) {
      const shifted = marginalPenalty(q, baseline, productionRate, dt);
      assert.ok(shifted >= 0);
      close(shifted - shift, (q - baseline) * (q <= baseline ? lo : Math.max(0, hi)) * factor, 1e-12);
      stats.stageChecks++;
    }
  }
  return blocks;
}

// Compare physical penalties, then *unshifted* worst-case cooling plus
// movement. All paths have the same forecast-only thermal penalty in a
// fixed-total-supply system. It cancels in every pairwise comparison.
function better(a, b) {
  return a.limit < b.limit - 1e-7 || (Math.abs(a.limit - b.limit) <= 1e-7 &&
    (a.target < b.target - 1e-7 || (Math.abs(a.target - b.target) <= 1e-7 && a.cost < b.cost - 1e-10)));
}
function advance(state, q, block) {
  let { center, upper, limit, target, peak } = state;
  const equilibrium = source * 1e6 / q;
  for (const { dt, n, high, margin } of block.minutes) {
    const mix = -Math.expm1(-q * 0.06 * dt / volume);
    center += (outside + n * equilibrium - center) * mix;
    upper += (outside + high * equilibrium - upper) * mix;
    const demand = Math.max(center + margin, upper);
    peak = Math.max(peak, demand);
    limit += Math.max(0, demand - 800 - epsilon) * dt;
    target += Math.max(0, demand - 750 - epsilon) * dt;
  }
  const cost = state.cost + moveCost * Math.abs(q - state.q) +
    (q - baseline) * (q <= baseline ? block.lower : block.upper);
  return { center, upper, limit, target, peak, q, cost };
}

function challenge(s) {
  const inputs = fixture(s);
  const start = performance.now();
  const rows = linkedScenarios(inputs);
  timings.push(performance.now() - start);
  const hybrid = rows.find(r => r.method === "hybrid");
  assert.equal(rows.length, 4);
  assert.ok(hybrid.mixed.available);
  assert.equal(hybrid.mixed.hasBand, !!s.climate[4]);
  assert.ok(rows.every(r => r.electricKwh === null));
  for (const row of rows) {
    close(row.comfort.minT, hybrid.comfort.minT);
    close(row.comfort.maxH, hybrid.comfort.maxH);
    close(row.comfort.riskMinutes, hybrid.comfort.riskMinutes);
  }
  const blocks = inputBlocks(s, hybrid);
  const initial = { center: s.initial, upper: s.initial, peak: s.initial, q: baseline, limit: 0, target: 0, cost: 0 };
  const chosen = hybrid.path.slice(0, -1).filter((_, i) => i % 10 === 0).map(p => p.q);
  assert.equal(chosen.length, blocks.length);
  let selected = initial;
  for (const [k, block] of blocks.entries()) {
    const q = chosen[k];
    assert.ok(q <= max + epsilon && q >= block.floor - epsilon);
    assert.ok(Math.abs(q - selected.q) <= s.ramp + epsilon);
    selected = advance(selected, q, block);
  }
  close(hybrid.stressPeak, selected.peak, 1e-7);
  close(hybrid.path.at(-1).ppm, selected.center, 1e-7);
  close(hybrid.search.cost, selected.cost + blocks.reduce((sum, b) => sum + b.shift, 0), 1e-9);
  assert.equal(hybrid.search.limitExceeded, selected.peak > 800 + epsilon);
  assert.equal(hybrid.search.marginExceeded, selected.peak > 750 + epsilon);
  if (selected.peak > 800 + epsilon) stats.aboveLimit++;
  else if (selected.peak > 750 + epsilon) stats.aboveTargetOnly++;
  else stats.withinTarget++;

  const step = Math.max(15, s.ramp / 2);
  assert.equal(hybrid.search.verification.gridStep, step);
  // Exhaustive, no prefix or dominance test. Include all grid sequences
  // that respect the per-block floor, hardware cap and ten-minute ramp.
  let best = null, bestPlan;
  const path = [];
  function visit(k, state) {
    const block = blocks[k];
    const start = Math.ceil(Math.max(block.floor, state.q - s.ramp) / step) * step;
    const end = Math.min(max, state.q + s.ramp);
    for (let q = start; q <= end; q += step) {
      path[k] = q;
      const next = advance(state, q, block);
      if (k < 5) visit(k + 1, next);
      else {
        stats.gridSchedules++;
        if (!best || better(next, best)) { best = next; bestPlan = path.slice(); }
      }
    }
  }
  visit(0, initial);
  assert.ok(best);
  if (better(best, selected)) failures.push({ s, chosen, selected, bestPlan, best });
  if (better(selected, best)) stats.betterThanGrid++;
  stats.scenarios++;
}

const stats = { scenarios: 0, gridSchedules: 0, stageChecks: 0, withinTarget: 0,
  aboveTargetOnly: 0, aboveLimit: 0, betterThanGrid: 0 };
const failures = [], timings = [];
for (const climate of climates) for (const profile of profiles) {
  for (const initial of [390, 545, 710, 825]) for (const duration of [60, 54.5]) {
    challenge({ climate, profile, initial, duration, ramp: 30 });
  }
  for (const ramp of [15, 60]) challenge({ climate, profile, initial: 675, duration: 60, ramp });
}
timings.sort((a, b) => a - b);
const quantile = p => Number(timings[Math.ceil(p * timings.length) - 1].toFixed(3));
console.log(JSON.stringify({ ...stats, betterGridWitnesses: failures.length,
  linkedScenariosMs: { median: quantile(0.5), p95: quantile(0.95) },
  witnesses: failures.slice(0, 3) }, null, 2));
if (failures.length) process.exitCode = 1;

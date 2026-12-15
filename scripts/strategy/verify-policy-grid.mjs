// Offline regression benchmark. The only production import is the public
// four-policy simulator. This file never reads user or site telemetry.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { linkedScenarios } from "../../web/src/twin/data/method-comparison.js";

const anchor = Date.UTC(2026, 8, 1, 1);
const iso = m => new Date(anchor + m * 60000).toISOString();
const person = (n, m) => ({ t: iso(m), n });
const plan = schedule => schedule.map((lps, i) => ({ lps, t: iso(i * 10) }));
const tolerance = 1e-6;
const assumptions = {
  volumeM3: 280, generationLpsPerPerson: 0.005, outdoorPpm: 430, existingLps: 90,
  maxLps: 300, maxFlowChangeFraction: 0.1, minPerAreaLps: 0.3, floorAreaM2: 46.6,
  minPerPersonLps: 2.5, plantCop: 4.5, limitPpm: 800, targetPpm: 750,
};

function constant(value, halfWidth = 0) {
  const points = [10, 20, 30, 60].map(leadMinutes => ({
    t: iso(leadMinutes), leadMinutes, value, p80: [value - halfWidth, value + halfWidth],
  }));
  return { now: { t: iso(0), value }, quality: { grade: "good" }, points };
}

function scenario({ initial, n0, n1, arrival, stop = 60, t = 24, h = 56,
  supply = [18, 60], band = [0, 0], issued = Array(6).fill(60) }) {
  const rec = {
    generatedAt: iso(0), horizonMinutes: 60, ahu: { running: true, nextStop: iso(stop) },
    co2: { current: initial, limit: 800, at60: { baseline: initial + 40 } },
    occupancy: { measured: false, forecast: [person(n0, 0), person(n1, arrival), person(n0, stop)] },
    airflow: { plan: plan(issued) }, assumptions,
  };
  // Back-solve a source-free, fixed-flow concentration trajectory for the
  // six readings that support all three 30-minute load estimates. This
  // preserves the original zero excess load without bypassing load checks.
  const { existingLps, volumeM3, outdoorPpm } = assumptions;
  const history = [-50, -40, -30, -20, -10, 0].map(m => ({
    t: iso(m),
    v: outdoorPpm + (initial - outdoorPpm) * Math.exp(-existingLps * 0.06 * m / volumeM3),
  }));
  // End the settled synthetic residual track before that history so no
  // timestamp carries two different observations. Its allowance is zero.
  const track = Array.from({ length: 64 }, (_, i) => ({
    t: iso((i - 69) * 10), actual: initial, predicted: initial + 15,
  }));
  const fc = {
    generatedAt: iso(0), targets: {
      co2: { ...constant(initial), history, track: { 60: track } }, pm25: constant(12),
      temperature: constant(t, band[0]), humidity: constant(h, band[1]),
    },
  };
  return { rec, fc, now: anchor, system: "dedicated", valid: true, stale: false, demo: false, fresh: true,
    supply: { temperatureC: supply[0], humidityPct: supply[1] },
    outdoor: { receivedAt: iso(-1), temperature: 30, humidity: 75 } };
}

// Use the project's air-property conventions so the objective is identical.
// Independent Buck/one-second comparisons live in review-policy-independent.
const sat = t => 610.94 * Math.exp(17.625 * t / (t + 243.04));
const ratio = (t, h) => 0.622 / (101325 / (sat(t) * h / 100) - 1);
const enthalpy = (t, h) => 1.006 * t + (2501 + 1.86 * t) * ratio(t, h);
function costRate(s) {
  const cooling = enthalpy(s.outdoor.temperature, s.outdoor.humidity)
    - enthalpy(s.supply.temperatureC, s.supply.humidityPct);
  return 1.2 * Math.max(0, cooling) / (3600 * assumptions.plantCop) + 0.0001;
}
const scheduleOf = row => row.path.slice(0, -1).filter((_, i) => i % 10 === 0).map(x => x.q);
const flowFloor = count => assumptions.minPerAreaLps * assumptions.floorAreaM2 + assumptions.minPerPersonLps * count;

function checkCommands(row, s) {
  const schedule = scheduleOf(row), rate = costRate(s);
  let previous = 90, cost = 0;
  assert.equal(row.projection.margin, 0);
  assert.equal(row.climate.system, "dedicated");
  assert.equal(row.projection.hasLoad, true);
  assert.equal(row.holds.includes("loadMissing"), false);
  // Only an empty first block exposes roundoff when inverting the exact
  // exponential (~1e-15 equivalent people). No physical tolerance is used.
  if (s.rec.occupancy.forecast[0].n === 0)
    assert.ok(Math.abs(row.projection.loadGap) < 32 * Number.EPSILON);
  else assert.equal(row.projection.loadGap, 0);
  assert.ok(row.projection.hasMargin);
  assert.equal(schedule.length, row.duration / 10);
  for (const q of schedule) {
    assert.ok(q > 0 && q <= 300 + tolerance && Math.abs(q - previous) <= 30 + tolerance);
    cost += 0.6 * q * rate + 0.012 * Math.abs(q - previous) / 300;
    previous = q;
  }
  assert.ok(Math.abs(row.search.cost - cost) < 1e-8);
  // A low objective with a missing hold must not be counted as a win.
  // Check the returned trace against a separate scalar room balance.
  const start = s.fc.targets.temperature.now.value, w = ratio(start, s.fc.targets.humidity.now.value);
  const dT = s.supply.temperatureC - start, dW = ratio(s.supply.temperatureC, s.supply.humidityPct) - w;
  let ppm = s.rec.co2.current, phi = 0, volume = 0;
  assert.equal(row.path.length, 1 + row.duration);
  for (let m = 0; m < row.duration; m++) {
    const t = anchor + m * 60000, point = row.path[m], q = schedule[Math.floor(m / 10)];
    const n = s.rec.occupancy.forecast.findLast(p => Date.parse(p.t) <= t).n;
    assert.equal(point.t, t);
    assert.equal(point.n, n);
    assert.equal(point.q, q);
    const mixture = -Math.expm1(-q * 0.06 / 280);
    ppm += (430 + 5000 * n / q - ppm) * mixture;
    phi += (1 - 90 / q - phi) * mixture;
    volume += q * 0.06;
    const temp = start + dT * phi, moisture = w + dW * phi;
    const rh = 100 * 101325 * moisture / ((0.622 + moisture) * sat(temp));
    assert.ok(Math.abs(row.path[m + 1].ppm - ppm) < tolerance);
    if (row.holds.length) continue;
    assert.ok(q + tolerance >= flowFloor(n) && ppm <= 750 + tolerance);
    assert.ok(temp >= 22 - tolerance && temp <= 26 + tolerance);
    assert.ok(rh >= 40 - tolerance && rh <= 65 + tolerance);
    assert.ok(Math.abs(row.comfort.trace[m + 1].temp - temp) < tolerance);
    assert.ok(Math.abs(row.comfort.trace[m + 1].rh - rh) < tolerance);
  }
  assert.ok(Math.abs(row.volume - volume) < tolerance);
  return cost;
}

// All matrix cases are constant in T, RH and supply. For either X = T or
// X = humidity ratio, the room deviation is phi * (Xs - X0). The same
// dimensionless phi therefore updates both quantities. This representation
// and the ten-minute closed form differ from the solver's minute recurrence.
function challenger(s, incumbent) {
  const a = assumptions;
  const t = s.fc.targets.temperature.now.value, w = ratio(t, s.fc.targets.humidity.now.value);
  const dT = s.supply.temperatureC - t, dW = ratio(s.supply.temperatureC, s.supply.humidityPct) - w;
  function comfortable(phi) {
    const air = t + dT * phi, humidity = w + dW * phi;
    const rh = 100 * 101325 * humidity / ((0.622 + humidity) * sat(air));
    return air >= 22 && air <= 26 && rh >= 40 && rh <= 65;
  }
  const profile = Array.from({ length: 6 }, (_, block) =>
    s.rec.occupancy.forecast.findLast(x => Date.parse(x.t) <= anchor + block * 600000).n);
  const rate = costRate(s);
  const actions = Array.from({ length: 20 }, (_, i) => {
    const q = 15 * (1 + i);
    const decay = Array.from({ length: 10 }, (_, k) => Math.exp(-q * (k + 1) * 0.06 / a.volumeM3));
    return { q, decay, equilibrium: 1 - a.existingLps / q, charge: 0.6 * q * rate };
  });
  let best = incumbent, witness = null;
  const path = [];
  function search(block, previous, concentration, phi, total) {
    const count = profile[block];
    for (const { q, decay, equilibrium, charge } of actions) {
      if (q < flowFloor(count) || Math.abs(q - previous) > 30) continue;
      const cost = total + charge + 0.012 * Math.abs(q - previous) / 300;
      if (cost > best) continue; // All remaining costs are non-negative.
      const steady = a.outdoorPpm + count * a.generationLpsPerPerson * 1e6 / q;
      const next = steady + (concentration - steady) * decay[9];
      // With fixed n and q, CO₂ moves monotonically. Relative humidity
      // need not do so. Check every minute before extending a prefix.
      if (next > a.targetPpm + tolerance) continue;
      if (decay.some(d => !comfortable(equilibrium + (phi - equilibrium) * d))) continue;
      path[block] = q;
      if (block === profile.length - 1) {
        best = cost;
        witness = path.slice();
      } else {
        search(block + 1, q, next, equilibrium + (phi - equilibrium) * decay[9], cost);
      }
    }
  }
  search(0, a.existingLps, s.rec.co2.current, 0, 0);
  return witness && { schedule: witness, cost: best };
}

function* discoveryCases() {
  for (const initial of [620, 695, 735])
    for (const t of [22.05, 22.25, 22.6, 23, 23.5, 24, 25.5, 25.9])
      for (const n0 of [1, 4])
        for (const n1 of [7, 8, 9, 10, 12, 15])
          for (const arrival of [20, 30, 40, 50]) yield { initial, t, n0, n1, arrival };
}

function* edgeCases() {
  for (const initial of [390, 430, 690])
    for (const t of [22.1, 24, 25.8, 25.95])
      for (const h of [55, 64.8])
        for (const supply of [[16, 45], [18, 60], [20, 75]])
          for (const n0 of [0, 4])
            for (const n1 of [6, 9, 13])
              for (const arrival of [20, 40]) yield { initial, t, h, supply, n0, n1, arrival };
}

function* capacityCases() {
  for (const initial of [390, 430, 560, 760, 825])
    for (const n0 of [1, 6, 120])
      for (const n1 of [115, 175])
        for (const arrival of [20, 30, 40])
          for (const stop of [50, 60]) yield { initial, n0, n1, arrival, stop };
}

function challenge(matrix) {
  const result = { cases: 0, passed: 0, misses: 0, higherCost: 0, worstCostRatio: null, examples: [] };
  const elapsed = [];
  for (const params of matrix) {
    const s = scenario(params);
    const start = performance.now();
    const rows = linkedScenarios(s);
    elapsed.push(performance.now() - start);
    assert.equal(rows.length, 4);
    const row = rows.find(r => r.method === "hybrid");
    const cost = checkCommands(row, s);
    const passed = row.holds.length === 0;
    result.cases++;
    if (passed) result.passed++;
    const witness = challenger(s, passed ? cost * (1 - tolerance) : Infinity);
    if (!witness) continue;
    // Confirm a challenge by replaying its exact schedule through the
    // separate one-minute scorer. A disagreement must also fail the audit.
    s.rec.airflow.plan = plan(witness.schedule);
    const comparison = linkedScenarios(s).find(r => r.method === "planned");
    assert.deepEqual(comparison.holds, [], JSON.stringify({ params, witness, holds: comparison.holds }));
    if (passed) {
      result.higherCost++;
      result.worstCostRatio = Math.max(result.worstCostRatio || 0, cost / witness.cost);
    } else {
      result.misses++;
    }
    if (result.examples.length < 3)
      result.examples.push({ params, rejectedFor: row.holds, chosen: scheduleOf(row), alternative: witness.schedule });
  }
  elapsed.sort((a, b) => a - b);
  const at = f => Number(elapsed[Math.min(elapsed.length - 1, Math.floor(elapsed.length * f))].toFixed(3));
  result.fourPolicyMs = { median: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
  return result;
}

function capacityCheck() {
  const result = { cases: 0, correctlyFlagged: 0 };
  for (const params of capacityCases()) {
    const s = scenario(params);
    const row = linkedScenarios(s).find(r => r.method === "hybrid");
    checkCommands(row, s);
    const below = params.n0 >= 115 ? params.stop : params.stop - params.arrival;
    result.cases++;
    if (row.search.insufficient && row.holds.includes("flow") && row.minutesBelowMinimum >= below)
      result.correctlyFlagged++;
  }
  return result;
}

const cold = scenario({ initial: 620, t: 22.4, h: 56, n0: 1, n1: 9, arrival: 20,
  band: [0.2, 2], issued: [60, 45, 60, 90, 105, 135] });
// Negative control. A missing supporting reading must withhold the result
// rather than pass through to the zero-gap experiment.
const incomplete = structuredClone(cold);
incomplete.fc.targets.co2.history.shift();
const missing = linkedScenarios(incomplete);
assert.equal(missing.length, 4);
assert.ok(missing.every(r => !r.projection.hasLoad && r.holds.includes("loadMissing")));
const counterexample = linkedScenarios(cold).filter(r => ["planned", "hybrid"].includes(r.method)).map(r => ({
  method: r.method, schedule: scheduleOf(r), holds: r.holds, riskMinutes: r.comfort.riskMinutes,
  peakPpm: Number(r.stressPeak.toFixed(6)), airM3: Number(r.volume.toFixed(4)),
}));
const discovery = challenge(discoveryCases());
const edges = challenge(edgeCases());
const capacity = capacityCheck();
console.log(JSON.stringify({ counterexample, discovery, edges, capacity }, null, 2));
assert.equal(discovery.cases, 1152);
assert.equal(edges.cases, 864);
assert.equal(capacity.cases, 180);
assert.equal(counterexample.length, 2);
if (discovery.misses || discovery.higherCost || edges.misses || edges.higherCost ||
    capacity.correctlyFlagged !== capacity.cases || counterexample.some(r => r.holds.length)) process.exitCode = 1;

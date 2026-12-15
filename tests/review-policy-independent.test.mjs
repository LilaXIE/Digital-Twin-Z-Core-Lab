import test from "node:test";
import assert from "node:assert/strict";
import { linkedScenarios, ventilationScenarios } from "../web/src/twin/data/method-comparison.js";
import { climateInputs, selectAlignedForecast } from "../web/src/twin/data/policy-climate.js";
import { searchVentilation } from "../web/src/twin/data/ventilation-search.js";

// Deterministic fixtures. No telemetry, external services or actuators.
const anchor = Date.UTC(2026, 8, 1, 1);
const iso = m => new Date(anchor + m * 60000).toISOString();
const person = (n, m) => ({ t: iso(m), n });
const command = (lps, m) => ({ t: iso(m), lps });
function series(value, spread = 0, drift = 0) {
  const points = [10, 20, 30, 60].map(leadMinutes => {
    const x = value + drift * leadMinutes / 10;
    return { t: iso(leadMinutes), leadMinutes, value: x, p80: [x - spread, x + spread] };
  });
  return { now: { t: iso(0), value }, quality: { grade: "good" }, points };
}

function scenario() {
  const rec = {
    generatedAt: iso(0), horizonMinutes: 60, ahu: { running: true, nextStop: iso(60) },
    co2: { current: 620, limit: 800, at60: { baseline: 590 } },
    occupancy: { measured: false, forecast: [person(1, 0), person(9, 20), person(9, 60)] },
    airflow: { plan: [60, 45, 60, 90, 105, 135].map((q, i) => command(q, 10 * i)) },
    assumptions: {
      outdoorPpm: 430, targetPpm: 750, limitPpm: 800, volumeM3: 280, generationLpsPerPerson: 0.005,
      minPerAreaLps: 0.3, minPerPersonLps: 2.5, floorAreaM2: 46.6, maxLps: 300, plantCop: 4.5, existingLps: 90,
    },
  };
  const fc = { generatedAt: iso(0), targets: {
    co2: { ...series(550), track: { 60: Array.from({ length: 64 }, (_, i) =>
      ({ t: iso((i - 63) * 10), actual: 525, predicted: 540 })) } },
    temperature: series(22.4, 0.2), humidity: series(56, 2), pm25: series(12),
  } };
  return { rec, fc, now: anchor, valid: true, stale: false, demo: false, fresh: true,
    supply: { temperatureC: 18, humidityPct: 60 },
    outdoor: { receivedAt: iso(-1), temperature: 30, humidity: 75 } };
}

// Independent check of the moist-air state. Use the Buck over-water
// relation and a 0.621945 molecular mass ratio, unlike the product's
// Magnus approximation. Small differences are expected.
const sat = t => 611.21 * Math.exp((18.678 - t / 234.5) * t / (257.14 + t));
const humidity = (t, rh) => {
  const vapour = sat(t) * rh / 100;
  return 0.621945 * vapour / (101325 - vapour);
};
const toRh = (t, w) => 100 * 101325 * w / ((0.621945 + w) * sat(t));
const enthalpy = (t, rh) => 1.006 * t + (2501 + 1.86 * t) * humidity(t, rh);
function expectedDelta(s) {
  return Math.max(0, enthalpy(s.outdoor.temperature, s.outdoor.humidity)
    - enthalpy(s.supply.temperatureC, s.supply.humidityPct));
}

function estimate(entry, minute) {
  let lead = 0, value = entry.now.value;
  for (const next of entry.points) {
    if (minute <= next.leadMinutes + 1e-8)
      return value + (next.value - value) * (minute - lead) / (next.leadMinutes - lead);
    lead = next.leadMinutes;
    value = next.value;
  }
  throw Error("Reference extrapolation is not allowed");
}

// The implementation holds the reference at a minute midpoint. Independently
// integrate CO₂ and the paired temperature and humidity-ratio deviations
// with one-second explicit midpoint steps and changing reference forcing.
// Inputs to this calculation are the public forecasts and trial flow only.
function verifyTrace(row, s) {
  const { rec, fc, supply } = s;
  const a = rec.assumptions, start = Date.parse(rec.generatedAt);
  const ref = m => {
    const temp = estimate(fc.targets.temperature, m);
    return [temp, humidity(temp, estimate(fc.targets.humidity, m))];
  };
  const supplyW = humidity(supply.temperatureC, supply.humidityPct);
  const errors = { ppm: 0, temperature: 0, humidityPct: 0 };
  let co2 = rec.co2.current, tempD = 0, ratioD = 0, volume = 0;
  assert.equal(row.comfort.trace.length, row.path.length);
  for (let i = 0; i + 1 < row.path.length; i++) {
    const { t, q, n } = row.path[i], end = row.path[i + 1];
    const elapsed = (t - start) / 60000;
    const occupation = rec.occupancy.forecast.findLast(p => Date.parse(p.t) <= t).n;
    assert.equal(n, occupation + (elapsed >= (s.arrival || 0) ? (s.extraPeople || 0) : 0));
    if (row.method === "planned") assert.equal(q, rec.airflow.plan.findLast(p => Date.parse(p.t) <= t).lps);
    if (row.method === "fixed") assert.equal(q, a.existingLps);
    const rate = q / (1000 * a.volumeM3);
    const pairedRate = (q - a.existingLps) / (1000 * a.volumeM3);
    const co2Rate = x => n * a.generationLpsPerPerson * 1000 / a.volumeM3 + rate * (a.outdoorPpm - x);
    const thermalRate = (d, gap) => pairedRate * gap - rate * d;
    for (let ms = t; ms < end.t; ms += 1000) {
      const sec = Math.min(1000, end.t - ms) / 1000;
      const [t1, w1] = ref((ms - start) / 60000);
      const [t2, w2] = ref((ms - start + sec * 500) / 60000);
      const tempMid = tempD + sec / 2 * thermalRate(tempD, supply.temperatureC - t1);
      const ratioMid = ratioD + sec / 2 * thermalRate(ratioD, supplyW - w1);
      tempD += sec * thermalRate(tempMid, supply.temperatureC - t2);
      ratioD += sec * thermalRate(ratioMid, supplyW - w2);
      co2 += sec * co2Rate(co2 + sec / 2 * co2Rate(co2));
      volume += q * sec / 1000;
    }
    const [temperature, w] = ref((end.t - start) / 60000);
    const trial = row.comfort.trace[i + 1];
    assert.equal(trial.t, end.t);
    errors.ppm = Math.max(errors.ppm, Math.abs(end.ppm - co2));
    errors.temperature = Math.max(errors.temperature, Math.abs(trial.temp - (temperature + tempD)));
    errors.humidityPct = Math.max(errors.humidityPct, Math.abs(trial.rh - toRh(temperature + tempD, w + ratioD)));
  }
  const kwh = volume * 1.2 * expectedDelta(s) / (3600 * a.plantCop);
  assert.ok(Math.abs(row.volume - volume) < 1e-7);
  assert.ok(Math.abs(row.electricKwh - kwh) <= 0.0001 + 0.005 * kwh);
  assert.ok(errors.ppm < 0.0001, JSON.stringify(errors));
  assert.ok(errors.temperature < 0.002, JSON.stringify(errors));
  assert.ok(errors.humidityPct < 0.10, JSON.stringify(errors));
  return { errors, volume, kwh };
}

// For this benchmark all block floors are physically reachable and the
// thermal channel is absent. Exhaustively enumerate complete grid schedules
// without calling any production transition, cost or pruning functions.
function massBalance(c, n, q, seconds, a) {
  const dose = 1000 * n * a.generationLpsPerPerson * seconds / a.volumeM3;
  const changes = q * seconds / (1000 * a.volumeM3);
  if (changes === 0) return c + dose;
  const fraction = -Math.expm1(-changes);
  return c + (a.outdoorPpm - c) * fraction + dose * (fraction / changes);
}

function score(schedule, fixture) {
  const { initial, slots, a, climate } = fixture;
  let current = initial, high = initial, peak = initial, exposure = 0, shortage = 0;
  let prev = a.existingLps, totalMovement = 0, m3 = 0;
  for (const [i, slot] of slots.entries()) {
    const q = schedule[Math.floor(i / 10)];
    const seconds = slot.dt * 60;
    const next = massBalance(current, slot.n, q, seconds, a);
    high = massBalance(high, slot.high, q, seconds, a);
    const worst = Math.max(next + slot.reserve, high);
    peak = Math.max(peak, worst);
    exposure += slot.dt * Math.max(0, worst - a.limitPpm - 1e-6);
    shortage += slot.dt * Math.max(0, worst - a.targetPpm - 1e-6);
    m3 += q * seconds / 1000;
    totalMovement += Math.abs(q - prev);
    prev = q;
    current = next;
  }
  const cost = (climate.perM3 + 0.0001) * m3 + totalMovement * 0.012 / a.maxLps;
  return { peak, cost, objective: [exposure, shortage, cost] };
}

function compare(a, b) {
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-7) return a[i] - b[i];
  return 0;
}

test("an independent full-grid challenger cannot improve the search on feasible or CO₂-constrained loads", () => {
  for (const [initial, n0, n1, rate] of [[390, 0, 6, 0.1], [700, 4, 8, 0.1], [735, 16, 25, 0.2]]) {
    const a = { ...scenario().rec.assumptions, maxFlowChangeFraction: rate };
    const previous = a.existingLps;
    const slots = Array.from({ length: 46 }, (_, m) => {
      const n = m < 17 ? n0 : n1;
      return { n, m, dt: m === 45 ? 0.75 : 1, reserve: 36 * (m + 1) / 60, high: n + Math.max(0, 3 - m * 0.1) };
    });
    const fixture = { initial, slots, previous, a, climate: { perM3: 0.0018 } };
    const floors = Array.from({ length: 5 }, (_, block) => a.floorAreaM2 * a.minPerAreaLps
      + a.minPerPersonLps * Math.max(...slots.slice(block * 10, block * 10 + 10).map(x => x.high)));
    const maxChange = rate * a.maxLps;
    let optimum, complete = 0;
    function enumerate(path) {
      if (path.length === floors.length) {
        const { objective } = score(path, fixture);
        if (!optimum || compare(objective, optimum) < 0) optimum = objective;
        complete++;
        return;
      }
      const last = path.at(-1) ?? previous;
      for (let q = 0; q <= a.maxLps; q += rate === 0.1 ? 15 : 30) {
        if (q >= floors[path.length] && Math.abs(q - last) <= maxChange) enumerate([...path, q]);
      }
    }
    enumerate([]);
    assert.ok(complete > 100);
    const result = searchVentilation(fixture);
    const chosen = result.blocks.map(b => b.q);
    for (const [i, q] of chosen.entries()) {
      assert.ok(q >= floors[i] - 1e-6 && q <= a.maxLps + 1e-6);
      assert.ok(Math.abs(q - (i ? chosen[i - 1] : previous)) <= maxChange + 1e-6);
    }
    const actual = score(chosen, fixture);
    assert.ok(Math.abs(actual.peak - result.peakStress) < 1e-7);
    assert.ok(Math.abs(actual.cost - result.cost) < 1e-7);
    assert.ok(compare(actual.objective, optimum) <= 0, JSON.stringify({ chosen, actual, optimum }));
    if (n0 === 16) assert.ok(optimum[0] > 0 && result.limitExceeded);
    if (initial === 390) assert.equal(actual.objective[1], 0);
  }
});

test("independent dry-air balance, time-varying thermal forcing and cooling integral across all four policies", () => {
  const s = scenario();
  s.rec.ahu.nextStop = iso(42.375);
  s.fc.targets.temperature = series(24, 0.4, 0.35);
  s.fc.targets.humidity = series(60, 1, -1.2);
  s.rec.airflow.plan = [command(0, 0), command(75, 5), command(130, 25)];
  s.extraPeople = 2;
  s.arrival = 17;
  const rows = linkedScenarios(s);
  assert.equal(rows.length, 4);
  for (const row of rows) {
    verifyTrace(row, s);
    assert.equal(row.path.at(-1).t, Date.parse(s.rec.ahu.nextStop));
    assert.deepEqual(row.path.map(p => [p.t, p.n]), rows[0].path.map(p => [p.t, p.n]));
  }
  const fixedEnd = rows[0].comfort.trace.at(-1);
  assert.ok(Math.abs(fixedEnd.temp - (24 + 0.35 * 4.2375)) < 1e-10);
  assert.ok(Math.abs(fixedEnd.rh - (60 - 1.2 * 4.2375)) < 1e-10);
});

test("cooling is sensitive to vapour enthalpy, including opposite-signed sensible effects", () => {
  for (const [temperature, humidityPct, active] of [[17, 100, true], [23, 10, false], [32, 85, true], [18, 60, false]]) {
    const s = scenario();
    Object.assign(s.outdoor, { temperature, humidity: humidityPct });
    const climate = climateInputs(s);
    const reference = expectedDelta(s);
    assert.equal(reference > 0, active);
    assert.equal(climate.deltaH > 0, active);
    assert.ok(Math.abs(climate.deltaH - reference) < 0.01 + 0.005 * reference);
    const fixed = linkedScenarios(s)[0];
    assert.ok(Math.abs(fixed.electricKwh - 324 * 1.2 * reference / 3600 / 4.5) < 0.01);
  }
  const s = scenario();
  s.supply.humidityPct = 111;
  const row = linkedScenarios(s).at(-1);
  assert.equal(row.electricKwh, null);
  assert.ok(row.holds.includes("energyMissing"));
  assert.ok(row.holds.includes("comfortMissing"));
});

test("control timing uses the load at the issue and never shifts or fills a missing issued block", () => {
  const { rec } = scenario();
  rec.occupancy.forecast.unshift(person(0, -10));
  assert.equal(ventilationScenarios(rec, { load: 1 })[0].projection.loadGap, 0);
  const plan = rec.airflow.plan;
  rec.airflow.plan = [command(30, 0), command(90, 5)];
  const schedule = () => ventilationScenarios(rec).find(r => r.method === "planned");
  assert.ok(Math.abs(schedule().volume - 306) < 1e-9);
  assert.equal(schedule().maxJump, 60);
  rec.airflow.plan[1].t = iso(5.1);
  assert.equal(schedule(), undefined);
  rec.assumptions.optimizer = "dp";
  rec.airflow.plan = plan.filter((_, i) => i !== 2);
  assert.equal(schedule(), undefined);
  rec.airflow.plan = plan;
  assert.ok(schedule());
  rec.ahu.nextStop = "not-a-time";
  assert.deepEqual(ventilationScenarios(rec), []);
});

test("arriving forecasts cannot contribute observations posted after issue or replace the matching prior cycle early", () => {
  const s = scenario();
  const latest = { ...s.fc, generatedAt: iso(10) };
  assert.equal(selectAlignedForecast(latest, s.fc, s.rec, anchor + 660000), s.fc);
  assert.equal(selectAlignedForecast(latest, s.fc, s.rec, anchor + 840000), latest);
  s.fc.generatedAt = iso(-1);
  const row = linkedScenarios(s).at(-1);
  assert.equal(row.comfort, null);
  assert.ok(row.holds.includes("forecast"));
  assert.equal(row.projection.hasMargin, false);
});

test("initial exceedances survive the first dilution step, invalid generation and baseline do not masquerade as zero load", () => {
  const s = scenario();
  s.rec.occupancy.forecast = [person(0, 0), person(0, 60)];
  for (const initial of [750.1, 801]) {
    s.rec.co2.current = initial;
    const row = linkedScenarios(s).at(-1);
    assert.ok(row.search.marginExceeded);
    assert.equal(row.search.limitExceeded, initial > 800);
    assert.equal(row.firstLimit, initial > 800 ? anchor : null);
    assert.equal(row.stressPeak, initial);
    assert.equal(row.above, 0);
  }
  for (const field of ["outdoorPpm", "generationLpsPerPerson"]) {
    const sample = scenario();
    sample.rec.assumptions[field] = 0;
    assert.deepEqual(linkedScenarios(sample), []);
  }
});

test("high-load capacity and first-step ramp infeasibility remain visible, even at an unusually low initial CO₂", () => {
  for (const initial of [390, 620, 840]) {
    const s = scenario();
    s.rec.co2.current = initial;
    s.rec.occupancy.forecast = [person(120, 0), person(120, 60)];
    const rows = linkedScenarios(s);
    const row = rows.at(-1);
    for (const r of rows) {
      assert.equal(r.minutesBelowMinimum, 60);
      assert.ok(r.holds.includes("flow"));
      assert.ok(r.holds.includes("limit"));
    }
    assert.equal(row.search.insufficient, true);
    assert.ok(row.search.shortfall > 0);
    assert.deepEqual(row.search.blocks.map(b => b.q), [120, 150, 180, 210, 240, 270]);
    assert.equal(row.maxJump, 30);
  }
  const s = scenario();
  s.rec.occupancy.forecast = [person(52, 0), person(0, 10), person(0, 60)];
  const row = linkedScenarios(s).at(-1);
  assert.ok(row.holds.includes("flow"));
  assert.equal(row.search.insufficient, false);
  assert.equal(row.minutesBelowMinimum, 10);
  assert.equal(row.first, 120);
});

test("cold-start counterexample keeps a lower-flow, zero-risk trajectory even when no schedule is supplied", () => {
  const s = scenario();
  // With neither a measurement nor the required history, feasibility alone
  // must not clear the check. Then isolate the optimiser with a measured load.
  for (const row of linkedScenarios(s)) assert.ok(row.holds.includes("loadMissing"));
  s.rec.occupancy.measured = true;
  const witness = linkedScenarios(s).find(r => r.method === "planned");
  assert.deepEqual(witness.holds, []);
  verifyTrace(witness, s);
  assert.ok(Math.abs(witness.volume - 297) < 1e-8);
  assert.ok(Math.abs(witness.peak - 749.61216) < 0.0001);
  for (const plan of [s.rec.airflow.plan, []]) {
    s.rec.airflow.plan = plan;
    const row = linkedScenarios(s).at(-1);
    verifyTrace(row, s);
    assert.equal(row.comfort.riskMinutes, 0);
    assert.deepEqual(row.holds, []);
    assert.ok(row.peak <= 750.000001);
    assert.ok(row.volume < 300);
    assert.ok(row.maxJump <= 30.000001);
    assert.ok(row.electricKwh <= witness.electricKwh + 0.000001);
  }
});

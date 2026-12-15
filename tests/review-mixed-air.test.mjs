import { test } from "node:test";
import assert from "node:assert/strict";
import { mixedAirRates, mixedAirReview } from "../web/src/twin/data/mixed-air.js";
import { climateInputs } from "../web/src/twin/data/policy-climate.js";
import { ventilationScenarios } from "../web/src/twin/data/method-comparison.js";
import { enthalpy } from "../scripts/strategy/energy.mjs";

const t = Date.parse("2026-09-01T08:00:30+08:00");
const minute = 60000;
const iso = m => new Date(t + m * minute).toISOString();
const air = (temperatureC, humidityPct) => ({ temperatureC, humidityPct });
const point = (temp, rh, margins = [0, 0, 0, 0]) => ({ temp, rh, margins });
const h = a => enthalpy(a.temperatureC, a.humidityPct);
const close = (value, expected, tolerance = 1e-11) => assert.ok(
  Math.abs(value - expected) < tolerance, `${value} != ${expected}`);
const encloses = (pair, x) => assert.ok(pair.low - 1e-11 <= x && x <= pair.high + 1e-11,
  `${x} outside [${pair.low}, ${pair.high}]`);

function caseRow({
  outdoor = air(21.6, 64), supply = air(18, 60), room = () => point(24.1, 57),
  flow = () => 55, baseline = 90, duration = 60,
} = {}) {
  const climate = {
    weather: outdoor, supply, at: t, weatherTime: t - minute, weatherSource: "hko",
    airDensity: 1.2, plantCop: 4.5, hasBand: true, band: [22, 26], hBand: [40, 65],
    path: Array.from({length: 61}, (_, m) => room(m)), reasons: [],
  };
  const path = Array.from({length: Math.ceil(duration)}, (_, m) => ({ t: t + minute * m, q: flow(m) }));
  const volume = path.reduce((sum, p, m) => sum + 0.06 * p.q * Math.min(1, duration - m), 0);
  path.push({ t: t + minute * duration, q: path.at(-1).q });
  return { climate, path, duration, volume, flowDelta: baseline * 0.06 * duration - volume,
    method: "planned", projection: { reviewedAt: t } };
}

// Independent oracle. Evaluate both full mixed-air coil loads before
// subtracting, with the SAME total supply Q in the two counterfactuals.
function cooling(q, Q, dt, outsideH, returnH, supplyH) {
  const mixed = (q * outsideH + (Q - q) * returnH) / Q;
  return 1.2 * (Q / 1000) * Math.max(0, mixed - supplyH) * (dt / 60) / 4.5;
}

test("mild outdoor air can reverse a dedicated-outdoor-air cooling comparison", () => {
  const row = caseRow();
  const before = structuredClone(row);
  const m = mixedAirReview(row);
  assert.equal(m.available, true);
  assert.equal(m.intervals.length, 6);
  close(m.volumeDelta, 126);
  close(m.outdoorH, 47.86, 0.02);
  close(m.supplyH, 37.57, 0.02);
  close(m.returnH.min, 51.39, 0.02);
  const dedicated = 1.2 * 126 * Math.max(0, m.outdoorH - m.supplyH) / (3600 * 4.5);
  close(dedicated, 0.096, 0.0001);
  close(m.nominal.low, -0.03294, 0.0001);
  assert.equal(m.direction, "more");
  assert.deepEqual(m.range, m.nominal);
  assert.deepEqual(row, before);
});

test("same-side streams have exact differences, crossing the supply enthalpy is inconclusive", () => {
  const hot = mixedAirReview(caseRow({ outdoor: air(32, 72) }));
  assert.equal(hot.direction, "less");
  assert.ok(hot.nominal.low > 0);
  close(hot.nominal.high, hot.nominal.low);
  const bothCold = mixedAirReview(caseRow({ outdoor: air(10, 45), room: () => point(12, 55) }));
  assert.deepEqual(bothCold.range, { low: 0, high: 0, direction: "same" });
  const straddles = mixedAirReview(caseRow({ outdoor: air(10, 45) }));
  assert.ok(straddles.nominal.low < 0 && straddles.nominal.high === 0);
  assert.equal(straddles.direction, "uncertain");
  const reverse = mixedAirReview(caseRow({ outdoor: air(10, 45), flow: () => 140 }));
  assert.ok(reverse.range.low === 0 && reverse.range.high > 0);
  assert.equal(reverse.direction, "uncertain");
  const noChange = mixedAirReview(caseRow({ flow: () => 90 }));
  assert.deepEqual(noChange.nominal, { low: 0, high: 0, direction: "same" });
});

test("the mixed-air envelope contains explicit coil calculations across total flows, marginal bands and partial minutes", () => {
  let count = 0;
  for (const outdoor of [air(8, 40), air(18, 60), air(24, 60), air(34, 88)]) {
    for (const temp of [12, 18, 24, 29]) {
      for (const q of [0, 50, 90, 220]) {
        const row = caseRow({ outdoor, duration: 0.5, flow: () => q, room: () => point(temp, 60, [2, 1, 6, 9]) });
        const result = mixedAirReview(row, { existingLps: 90 });
        const rates = mixedAirRates(row.climate, 0, 0.5);
        const delta = (90 - q) * 0.03;
        close(result.range.low, Math.min(delta * rates.range.low, delta * rates.range.high));
        close(result.range.high, Math.max(delta * rates.range.low, delta * rates.range.high));
        for (const Q of [Math.max(90, q), 300, 500, 2000]) {
          for (const roomT of [temp - 2, temp - 0.5, temp, temp + 1]) {
            for (const rh of [54, 60, 64, 69]) {
              const load = x => cooling(x, Q, 0.5, h(outdoor), enthalpy(roomT, rh), h(row.climate.supply));
              const diff = load(90) - load(q);
              encloses(result.range, diff);
              if (roomT === temp && rh === 60) encloses(result.nominal, diff);
              count++;
            }
          }
        }
      }
    }
  }
  assert.equal(count, 4096);
});

test("the nominal direction alone cannot settle the effect of changed return humidity", () => {
  const r = caseRow({ outdoor: air(24.3, 57), room: () => point(24.1, 57, [0, 0, 4, 4]) });
  const m = mixedAirReview(r);
  assert.equal(m.nominal.direction, "less");
  assert.equal(m.direction, "uncertain");
  assert.ok(m.range.low < 0 && m.range.high > 0);
  for (const broken of [null, [], [0, 0, -1, 2], [0, 0, 0, 50], [0, 0, 0, NaN]]) {
    r.climate.path[1].margins = broken;
    const result = mixedAirReview(r);
    assert.equal(result.available, true);
    assert.equal(result.hasBand, false);
    assert.equal(result.range, null);
    assert.equal(result.direction, "uncertain");
    assert.equal(result.comfort.riskMinutes, null);
    assert.equal(mixedAirRates(r.climate, 0, 1).range, null);
  }
  const noBand = caseRow();
  noBand.climate.hasBand = false;
  assert.equal(mixedAirReview(noBand).range, null);
  assert.equal(mixedAirRates(noBand.climate, 0, 1).range, null);
});

test("partial shutdown, mixed flow directions, time-varying return air and comfort all use the same clock", () => {
  const r = caseRow({
    duration: 12.5, flow: m => m < 10 ? 60 : 150, outdoor: air(30, 76),
    room: m => point(24 + m / 5, 55, [0.1, 1, 1, 2]),
  });
  r.comfort = { minT: -999, minutes: 999 }; // Dedicated-air result must be ignored.
  const result = mixedAirReview(r);
  assert.deepEqual(result.intervals.map(i => i.minutes), [10, 2.5]);
  assert.equal(result.intervals[1].end, t + 12.5 * minute);
  assert.deepEqual(result.intervals.map(i => i.direction), ["less", "more"]);
  assert.deepEqual(result.comfort, { minT: 24, maxT: 26.5, minH: 55, maxH: 55, minutes: 2.5, riskMinutes: 7.5 });
  close(result.volumeDelta, 9);
  for (const key of ["low", "high"]) {
    for (const band of ["nominal", "range"]) {
      close(result[band][key], result.intervals.reduce((s, i) => s + i[band][key], 0));
    }
  }
  let exact = 0;
  for (let i = 0; i < 13; i++) {
    const dt = Math.min(1, 12.5 - i);
    const returnH = enthalpy(24 + (i + dt / 2) / 5, 55);
    const load = q => cooling(q, 450, dt, h(r.climate.weather), returnH, h(r.climate.supply));
    exact += load(90) - load(r.path[i].q);
  }
  close(result.nominal.low, exact);
  close(result.nominal.high, exact);
});

test("unknown or malformed inputs never yield a savings direction", () => {
  for (const mutate of [
    r => { r.climate.weather = null; }, r => { r.climate.weatherTime -= 91 * minute; },
    r => { r.climate.weather.humidityPct = 101; }, r => { r.climate.supply = null; },
    r => { r.climate.plantCop = 0; }, r => { r.climate.airDensity = -1; },
    r => { r.climate.path[0].temp = null; }, r => { r.climate.reasons = ["comfortMissing"]; },
    r => { r.climate.reasons = ["demo"]; },
  ]) {
    const r = caseRow(); mutate(r);
    assert.equal(mixedAirRates(r.climate, 0, 1), null);
    const fail = mixedAirReview(r);
    assert.equal(fail.available, false);
    assert.equal(fail.direction, "unavailable");
    assert.deepEqual([fail.range, fail.nominal, fail.intervals], [null, null, []]);
  }
  for (const mutate of [
    r => { r.path[1].q = NaN; }, r => { r.path[4].q = -1; }, r => { r.path.splice(3, 1); },
    r => { r.path[0].t += 1; }, r => { r.path.at(-1).t += 1; },
    r => { r.projection.reviewedAt = t - 1; }, r => { r.projection.reviewedAt = t + 91 * minute; },
  ]) {
    const r = caseRow(); mutate(r);
    assert.equal(mixedAirReview(r).available, false);
  }
  assert.equal(mixedAirReview(null).available, false);
  assert.equal(mixedAirReview(caseRow(), { existingLps: 95 }).available, false);
  for (const [m, dt] of [[-1, 1], [1, 1.1], [0, 0], [0, NaN], [59.8, 0.3]]) {
    assert.equal(mixedAirRates(caseRow().climate, m, dt), null);
  }
});

test("all four real model row shapes share the same reference thermal trajectory", () => {
  const assumptions = { volumeM3: 280, generationLpsPerPerson: 0.005, outdoorPpm: 433, plantCop: 4.5,
    existingLps: 90, maxLps: 300, minPerPersonLps: 2.5, minPerAreaLps: 0.3,
    floorAreaM2: 46.6, targetPpm: 750, limitPpm: 800, optimizer: "dp" };
  const rec = { assumptions, generatedAt: iso(0), horizonMinutes: 60, ahu: { running: true, nextStop: iso(31.5) },
    occupancy: { measured: true, forecast: [{ t: iso(0), n: 3 }, { t: iso(60), n: 3 }] },
    co2: { current: 550, at60: { baseline: 610 } },
    airflow: { plan: [0, 10, 20, 30].map(m => ({ t: iso(m), lps: 60 })) } };
  const entry = value => ({ quality: { grade: "good" }, now: { t: iso(0), value },
    points: [{ t: iso(60), leadMinutes: 60, value, p80: [value - 0.5, value + 0.5] }] });
  const fc = { generatedAt: iso(0), targets: {
    co2: entry(550), temperature: entry(24), humidity: entry(57), pm25: entry(7),
  } };
  const climate = climateInputs({ fc, rec, now: t, fresh: true,
    outdoor: { receivedAt: iso(-1), temperature: 28, humidity: 70 } });
  const rows = ventilationScenarios(rec, { climate, upper: 620 });
  assert.equal(rows.length, 4);
  for (const row of rows) {
    const review = mixedAirReview(row);
    assert.equal(review.available, true);
    close(review.baselineLps, 90);
    close(review.volumeDelta, row.flowDelta);
    assert.equal(review.intervals.at(-1).minutes, 1.5);
    assert.deepEqual(review.comfort, { minT: 24, maxT: 24, minH: 57, maxH: 57, minutes: 0, riskMinutes: 0 });
  }
});

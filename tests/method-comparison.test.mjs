import test from "node:test";
import assert from "node:assert/strict";
import {
  adaptiveBlend,
  comfortReference,
  residualReview,
  ventilationScenarios,
} from "../web/src/twin/data/method-comparison.js";
const start = Date.UTC(2026, 8, 1);
const iso = (m) => new Date(start + m * 60000).toISOString();

test("forecast correction uses only resolved outcomes and current site observations", () => {
  const track = Array.from({ length: 20 }, (_, i) => ({ t: iso(i * 30), predicted: 790, actual: 810 }));
  const score = residualReview(track, 60, start + 15 * 30 * 60000, 790);
  assert.equal(score.n, 7);
  assert.equal(score.positives, 7);
  assert.equal(score.base.misses, 7);
  assert.equal(score.adapted.misses, 0);
  assert.equal(score.adjusted, 810);
  assert.equal(residualReview(track, 60, start + 6 * 30 * 60000, 790).adjusted, null);
});

test("shadow policies share interval, cap capacity and respect a shutdown inside the horizon", () => {
  const rec = {
    generatedAt: iso(0),
    horizonMinutes: 60,
    co2: { current: 720 },
    ahu: { nextStop: iso(20), running: true },
    occupancy: {
      forecast: [
        { t: iso(0), n: 1 },
        { t: iso(10), n: 8 },
        { t: iso(60), n: 8 },
      ],
    },
    assumptions: {
      volumeM3: 280,
      generationLpsPerPerson: 0.005,
      outdoorPpm: 430,
      targetPpm: 750,
      limitPpm: 800,
      maxLps: 300,
      existingLps: 90,
      minPerAreaLps: 0.3,
      floorAreaM2: 46.6,
      minPerPersonLps: 2.5,
    },
    airflow: {
      plan: [
        { t: iso(0), lps: 30 },
        { t: iso(10), lps: 75 },
      ],
    },
  };
  const rows = ventilationScenarios(rec);
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.equal(row.path.length, 21);
    assert.equal(row.path[0].ppm, rec.co2.current);
    assert.equal(row.path[0].q, row.first);
    assert.equal(row.path.at(-1).t, Date.parse(rec.ahu.nextStop));
    assert.equal(Math.max(...row.path.map((point) => point.ppm)), row.peak);
    const integrated = row.path.slice(0, -1).reduce((sum, point) => sum + point.q * 0.06, 0);
    assert.ok(Math.abs(integrated - row.volume) < 1e-8);
  }
  assert.ok(rows.every((r) => r.duration === 20 && r.first <= 300));
  assert.ok(Math.abs(rows[0].volume - 108) < 1e-8);
  assert.ok(Math.abs(rows[2].volume - 63) < 1e-8);

  assert.equal(rows[3].method, "hybrid");
  assert.ok(rows[3].peak <= 750.01);
  const stressed = ventilationScenarios(rec, {load: 10}, 2);
  assert.ok(stressed[3].first > rows[3].first);
  assert.equal(stressed[2].volume, rows[2].volume);
  rec.co2.at60 = {baseline: 730};
  assert.ok(ventilationScenarios(rec, {upper: 900})[3].first >= rows[3].first);
  rec.ahu.running = false;
  assert.deepEqual(ventilationScenarios(rec), []);
});

test("adaptive blend scores identical held-out timestamps and ignores future observations", () => {
  const track = Array.from({ length: 60 }, (_, i) => ({
    t: iso(i * 30),
    actual: 710 + i,
    predicted: 716 + i,
  }));
  const evaluate = (rows) => adaptiveBlend(rows, 60, start + 30 * 30 * 60000, 740, 748, 730);
  const result = evaluate(track);
  assert.deepEqual(result, evaluate(track.slice(0, 31)));
  assert.equal(result.w, 0.25);
  assert.equal(result.value, 742);
  assert.deepEqual(result.mae, [2, 6, 0]);
  assert.equal(evaluate(track.slice(0, 6)).value, null);
});

test("bounded comfort reference responds to five categories and saturates", () => {
  assert.equal(comfortReference(24, "cool"), 24.5);
  assert.equal(comfortReference(24, "warm"), 23.5);
  assert.equal(comfortReference(25.5, "cold"), 26);
  assert.equal(comfortReference(22, "hot"), 22);
  assert.equal(comfortReference(24, "neutral"), 24);
});

test("equivalent occupancy requires complete aligned windows and reports airflow sensitivity", async () => {
  const { occupancySensitivity } = await import("../web/src/twin/data/method-comparison.js");
  const rec = {
    ahu: { running: true },
    assumptions: {
      outdoorPpm: 430,
      volumeM3: 280,
      generationLpsPerPerson: 0.005,
      existingLps: 100,
      maxLps: 300,
    },
  };
  const history = Array.from({ length: 6 }, (_, i) => ({ t: iso(10 * i), v: 530 }));
  const time = Date.parse(iso(50));
  const r = occupancySensitivity(history, rec, time);
  assert.equal(r.low, 0);
  assert.ok(Math.abs(r.nominal - 2) < 1e-8 && Math.abs(r.high - 6) < 1e-8);
  assert.equal(occupancySensitivity(history.slice(1), rec, time), null);
  rec.ahu.running = false;
  assert.equal(occupancySensitivity(history, rec, time), null);
});

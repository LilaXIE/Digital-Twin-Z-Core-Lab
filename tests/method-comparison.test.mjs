import test from "node:test";
import assert from "node:assert/strict";
import { residualReview, ventilationScenarios } from "../web/src/twin/data/method-comparison.js";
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
  assert.ok(rows.every((r) => r.duration === 20 && r.first <= 300));
  assert.ok(Math.abs(rows[0].volume - 108) < 1e-8);
  assert.ok(Math.abs(rows[3].volume - 63) < 1e-8);
  assert.ok(rows[2].peak <= 750.01);
  rec.ahu.running = false;
  assert.deepEqual(ventilationScenarios(rec), []);
});

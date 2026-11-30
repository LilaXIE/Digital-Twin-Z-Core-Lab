import test from "node:test";
import assert from "node:assert/strict";
import { FORECAST_STALE_MS, accuracyRows, fanData, forecastState, forecastTargets, leadParts, skillParts, trackPoints } from "../web/src/twin/data/forecast-view.js";

const NOW = Date.parse("2026-11-25T04:00:00Z");
const iso = (ms) => new Date(ms).toISOString();

// A small message in the shape scripts/forecast/service.mjs sends (the full path is covered in forecast.test.mjs).
function message() {
  return {
    type: "forecast", generatedAt: iso(NOW),
    model: { trainedAt: iso(NOW - 86400000), dataFrom: "2026-08-14", dataTo: "2026-11-24", testWeeks: 11, inputWindowMinutes: 360, horizons: [10, 60], bands: [0.5, 0.8, 0.95] },
    targets: {
      humidity: { unit: "%", quality: { grade: "none" }, points: [], history: [], typical: [], live: [], track: { 60: [], 180: [] }, backtest: null },
      co2: {
        unit: "ppm", now: { t: iso(NOW), value: 520 },
        quality: { grade: "good", ageMinutes: 0, completeness: 1, sensors: 4, sensorsTotal: 5, spread: 12 },
        points: [
          { t: iso(NOW + 600000), leadMinutes: 10, value: 525, level: "boosted", p50: [521, 529], p80: [517, 533], p95: [510, 540] },
          { t: iso(NOW + 3600000), leadMinutes: 60, value: 560, level: "ridge", p50: null, p80: [530, 590], p95: null },
        ],
        history: [{ t: iso(NOW - 13 * 3600000), v: 430 }, { t: iso(NOW - 3600000), v: 500 }, { t: iso(NOW), v: 520 }],
        typical: [{ t: iso(NOW + 1800000), v: 540 }],
        live: [{ minutes: 10, samples: 300, mae: 3.2, bias: 0.1, persistenceMae: 4, skill: 0.2, held80: 0.82 }, { minutes: 60, samples: 0, mae: null, bias: null, persistenceMae: null, skill: null, held80: null }],
        track: { 60: [{ t: iso(NOW - 1800000), predicted: 505, low: 480, high: 530, actual: 510 }], 180: [] },
        backtest: [
          { minutes: 10, samples: 9000, chosen: "boosted", mae: { persistence: 4.1, profile: 30, damped: 4, ridge: 3.6, boosted: 3.4 }, skillVsPersistence: 0.171, coverage: { 0.5: { held: 0.5 }, 0.8: { held: 0.79 }, 0.95: { held: 0.95 } } },
          { minutes: 60, samples: 9000, chosen: "ridge", mae: { persistence: 10, profile: 30, damped: 9.5, ridge: 8.5, boosted: null }, skillVsPersistence: 0.15, coverage: { 0.8: { held: 0.8 } } },
        ],
      },
    },
  };
}

test("a forecast is current for 25 minutes and stale when the bridge is gone", () => {
  assert.deepEqual(forecastState(null, NOW), { available: false, stale: false, generatedAt: null });
  assert.equal(forecastState({ type: "forecast" }, NOW).available, false);
  assert.equal(forecastState(message(), NOW + FORECAST_STALE_MS).stale, false);
  assert.equal(forecastState(message(), NOW + FORECAST_STALE_MS + 1).stale, true);
  assert.equal(forecastState(message(), NOW, false).stale, true);
});

test("targets come in the page's order, whatever the message's order", () => {
  assert.deepEqual(forecastTargets(message()), ["co2", "humidity"]);
  assert.deepEqual(forecastTargets(null), []);
});

test("the fan chart gets ranges widest first and keeps a missing range as a gap", () => {
  const fan = fanData(message(), "co2", 24);
  assert.equal(fan.nowT, NOW);
  assert.equal(fan.xMin, NOW - 12 * 3600000);
  assert.equal(fan.xMax, NOW + 24 * 3600000);
  assert.deepEqual(fan.forecast[0].bands, [[510, 540], [517, 533], [521, 529]]);
  assert.deepEqual(fan.forecast[1].bands, [null, [530, 590], null]);
  assert.deepEqual(fan.measured.at(-1), { t: NOW, v: 520 });
  // The six-hour view shows three hours of history.
  assert.equal(fanData(message(), "co2", 6).xMin, NOW - 3 * 3600000);
  assert.equal(fanData(message(), "tvoc", 24), null);
  assert.deepEqual(fanData(message(), "humidity", 24).forecast, []);
});

test("accuracy rows join the backtest with the past week and leave gaps empty", () => {
  const [ten, hour] = accuracyRows(message(), "co2");
  assert.equal(ten.level, "boosted");
  assert.deepEqual(ten.backtest, { mae: 3.4, persistenceMae: 4.1, skill: 0.171, held80: 0.79, samples: 9000 });
  assert.deepEqual(ten.live, { mae: 3.2, persistenceMae: 4, skill: 0.2, held80: 0.82, samples: 300 });
  assert.equal(ten.levels.ridge, 3.6);
  assert.equal(hour.levels.boosted, null);
  assert.equal(hour.live, null); // nothing replayed yet at this lead time
  assert.deepEqual(accuracyRows(message(), "humidity"), []);
  assert.deepEqual(accuracyRows(null, "co2"), []);
});

test("track points, lead times and skill are worded from plain numbers", () => {
  assert.deepEqual(trackPoints(message(), "co2", 60), [{ t: NOW - 1800000, actual: 510, predicted: 505, low: 480, high: 530 }]);
  assert.deepEqual(trackPoints(message(), "co2", 180), []);
  assert.deepEqual(leadParts(30), { n: 30, unit: "minute" });
  assert.deepEqual(leadParts(90), { n: 1.5, unit: "hour" });
  assert.deepEqual(leadParts(1440), { n: 24, unit: "hour" });
  assert.deepEqual(skillParts(0.204), { percent: 20, direction: "better" });
  assert.deepEqual(skillParts(-0.05), { percent: 5, direction: "worse" });
  assert.deepEqual(skillParts(0.004), { percent: 0, direction: "same" });
  assert.equal(skillParts(null), null);
});

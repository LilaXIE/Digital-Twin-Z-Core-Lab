import test from "node:test";
import assert from "node:assert/strict";
import { AdaptiveLevel, errorPools, halfWidthFromTable, percentileTable } from "../scripts/forecast/conformal.mjs";
import { buildDataset } from "../scripts/forecast/dataset.mjs";
import { intervalScores, pointScores, skill } from "../scripts/forecast/metrics.mjs";
import { HORIZONS, TARGETS, featureRow, fitHorizon, fitRidge, fitTrees, makeContext, predictLevels, predictRidge, predictTrees, unpackTrees } from "../scripts/forecast/model.mjs";
import { chooseLevel, runBacktest, trainFinal } from "../scripts/forecast/backtest.mjs";
import { ForecastService, assessQuality } from "../scripts/forecast/service.mjs";
import { DEFAULT_CONFIG } from "../scripts/strategy/config.mjs";
import { simulateCo2 } from "../scripts/strategy/co2-model.mjs";
import { occupancyFromCo2Path } from "../scripts/strategy/recommend.mjs";
import { TRACK_LEADS, accuracyRows, fanData, forecastState, trackPoints } from "../web/src/twin/data/forecast-view.js";

function random(seed) {
  let state = seed;
  return () => { state = (state * 1664525 + 1013904223) % 4294967296; return state / 4294967296 - 0.5; };
}

// Six synthetic weeks: CO₂ rises on weekday working hours, other series are nearly flat.
function syntheticCache(days = 42, startMs = Date.parse("2026-09-07T00:00:00+08:00")) {
  const noise = random(7);
  const t = [];
  const series = {};
  const put = (key, value) => (series[key] ||= []).push(value);
  let co2 = 430;
  for (let i = 0; i < days * 144; i += 1) {
    const tMs = startMs + (i + 1) * 600000;
    t.push(tMs);
    const local = new Date(tMs - 1 + 8 * 3600000);
    const hour = local.getUTCHours() + local.getUTCMinutes() / 60;
    const weekday = local.getUTCDay() >= 1 && local.getUTCDay() <= 5;
    const busy = weekday && hour >= 10 && hour < 18;
    co2 += ((busy ? 620 : 430) - co2) * 0.08 + noise() * 6;
    for (const [id, offset] of [["AM103_05", 0], ["AM103_06", 140], ["AM103_07", 0], ["AM103_08", -130], ["AM308_01", -10]]) {
      put(`${id}.co2_ppm`, co2 + offset + noise() * 4);
      put(`${id}.temperature_c`, 24.3 + noise() * 0.1);
      put(`${id}.relative_humidity_pct`, 63 + noise());
    }
    put("AM308_01.pm2_5_ugm3", 6 + Math.round(noise() * 2));
    put("AM308_01.tvoc_index", 1);
    put("AM308_01.light_level", busy ? 1 : 0);
    put("WS302_01.noise_laeq_db", busy ? 48 + noise() : 45 + noise());
    put("WS523_01.active_power", busy ? 120 : 25);
  }
  return { t, series };
}

test("room series removes fixed sensor offsets and reports which slots were measured", () => {
  const ds = buildDataset(syntheticCache(7));
  assert.ok(Math.abs(ds.co2Offsets.AM103_06 - 140) <= 6);
  assert.ok(Math.abs(ds.co2Offsets.AM103_08 + 130) <= 6);
  assert.equal(ds.measured.co2.filter(Number.isFinite).length, ds.n);
  assert.equal(ds.sensorsFresh.co2[10], 5);
});

test("ridge recovers a linear relation and trees pick up what it cannot", () => {
  const noise = random(3);
  const rows = Array.from({ length: 2000 }, () => [noise() * 4, noise() * 4, noise() * 4]);
  const linear = rows.map((row) => 2 * row[0] - row[1] + 5);
  const ridge = fitRidge(rows, linear, 0.01);
  assert.ok(Math.abs(predictRidge(ridge, [1, 1, 0]) - 6) < 0.05);
  const stepped = rows.map((row) => (row[2] > 0 ? 3 : -3));
  const trees = fitTrees(rows, stepped, { trees: 40 });
  assert.ok(predictTrees(trees, [0, 0, 1.5]) > 2 && predictTrees(trees, [0, 0, -1.5]) < -2);
  // Missing inputs are tolerated.
  assert.ok(Number.isFinite(predictRidge(ridge, [NaN, 1, 0])) && Number.isFinite(predictTrees(trees, [NaN, NaN, NaN])));
});

test("the simplest level wins unless a more complex one is clearly better", () => {
  assert.equal(chooseLevel({ persistence: 1, profile: 2, damped: 0.995, ridge: 0.99, boosted: 0.985 }), "persistence");
  assert.equal(chooseLevel({ persistence: 1, profile: 2, damped: 0.9, ridge: 0.89, boosted: 0.7 }), "boosted");
  assert.equal(chooseLevel({ persistence: 1, profile: 0.5, damped: 0.495, ridge: null, boosted: null }), "profile");
});

test("ranges come from past errors and the adaptive level corrects a drift", () => {
  const errors = Array.from({ length: 200 }, (_, k) => ({ work: k % 2 === 0, error: (k % 2 === 0 ? 10 : 2) * ((k % 20) / 20) }));
  const table = percentileTable(errorPools(errors));
  assert.ok(halfWidthFromTable(table, true, 0.8) > 4 * halfWidthFromTable(table, false, 0.8));
  const level = new AdaptiveLevel(0.8);
  for (let k = 0; k < 200; k += 1) level.update(false); // every range missed → widen
  assert.ok(level.current > 0.95);
  const scores = intervalScores([{ actual: 5, low: 0, high: 10 }, { actual: 12, low: 0, high: 10 }], 0.8);
  assert.equal(scores.coverage, 0.5);
  assert.equal(skill(pointScores([{ actual: 1, predicted: 2 }]).mae, 2), 0.5);
});

test("backtest, training and serving agree on a synthetic room", () => {
  const cache = syntheticCache();
  const ds = buildDataset(cache);
  const result = runBacktest({ ds, outdoor: null, minTrainWeeks: 3, targets: ["co2"] });
  const horizons = result.report.targets.co2.horizons;
  assert.equal(horizons.length, HORIZONS.length);
  // The room has a daily pattern, so at six hours the chosen level must beat persistence clearly.
  const sixHours = horizons.find((row) => row.minutes === 360);
  assert.ok(sixHours.skillVsPersistence > 0.3, `skill ${sixHours.skillVsPersistence}`);
  assert.notEqual(sixHours.chosen, "persistence");
  // The 80 % range, calibrated on earlier weeks only, holds roughly 80 % of the time.
  assert.ok(Math.abs(horizons[3].coverage[0.8].held - 0.8) < 0.1, `held ${horizons[3].coverage[0.8].held}`);

  const model = JSON.parse(JSON.stringify(trainFinal({ ds, outdoor: null, ...result })));
  for (const entries of Object.values(model.targets)) for (const entry of entries) entry.fitted = { damping: entry.damping, ridge: entry.ridge, trees: unpackTrees(entry.trees) };
  const nowMs = ds.t.at(-1) + 60000;
  const service = new ForecastService({ model, backtest: result.report, now: () => nowMs });
  const message = service.compute(ds);
  const co2 = message.targets.co2;
  assert.equal(co2.quality.grade, "good");
  assert.equal(co2.points.length, HORIZONS.length);
  for (const point of co2.points) assert.ok(point.p50[0] <= point.value && point.value <= point.p50[1] && point.p95[0] <= point.p80[0] && point.p80[1] <= point.p95[1]);
  assert.ok(co2.live.find((row) => row.minutes === 360).samples > 100);
  assert.ok(co2.track[60].length > 50);

  // Stored and in-memory models give the same forecast.
  const context = makeContext(ds, null, ds.n, 6, model.profiles);
  const fitted = fitHorizon(context, "co2", 6, 0, ds.n, { withTrees: model.targets.co2[3].level === "boosted" });
  const row = featureRow(context, "co2", ds.n - 1, 6);
  const direct = predictLevels(fitted, row, TARGETS.co2)[model.targets.co2[3].level];
  assert.ok(Math.abs(direct - co2.points[3].value) < 1.5, `${direct} vs ${co2.points[3].value}`);

  // The page reads this message through web/src/twin/data/forecast-view.js.
  const sent = JSON.parse(JSON.stringify(message));
  assert.deepEqual(forecastState(sent, nowMs + 60000), { available: true, stale: false, generatedAt: nowMs });
  const fan = fanData(sent, "co2", 24);
  assert.equal(fan.forecast.length, HORIZONS.length);
  assert.ok(fan.measured.length > 60 && fan.typical.length === 48);
  for (const point of fan.forecast) assert.ok(point.bands[0][0] <= point.bands[1][0] && point.bands[1][0] <= point.bands[2][0] && point.bands[2][1] <= point.bands[1][1] && point.bands[1][1] <= point.bands[0][1]);
  const accuracy = accuracyRows(sent, "co2");
  assert.deepEqual(accuracy.map((item) => item.minutes), HORIZONS.map((h) => h * 10));
  const hour = accuracy.find((item) => item.minutes === 60);
  assert.equal(hour.level, model.targets.co2[3].level);
  assert.equal(hour.backtest.mae, horizons[3].mae[horizons[3].chosen]);
  assert.ok(hour.live.samples > 100 && hour.live.mae > 0 && hour.live.held80 > 0.5);
  for (const lead of TRACK_LEADS) assert.ok(trackPoints(sent, "co2", lead).length > 50);
});

test("data quality steps the forecast down and finally withholds it", () => {
  const cache = syntheticCache(9);
  const cut = (from) => { for (const [key, values] of Object.entries(cache.series)) if (key.includes("co2_ppm")) for (let i = from; i < values.length; i += 1) values[i] = null; };
  const n = cache.t.length;
  assert.equal(assessQuality(buildDataset(cache), "co2", n - 1).grade, "good");
  cut(n - 5); // last reading 50 minutes old
  assert.equal(assessQuality(buildDataset(cache), "co2", n - 1).grade, "fair");
  cut(n - 12);
  assert.equal(assessQuality(buildDataset(cache), "co2", n - 1).grade, "poor");
  cut(n - 30);
  assert.equal(assessQuality(buildDataset(cache), "co2", n - 1).grade, "none");
});

test("people implied by a CO₂ path reproduce that path at the existing airflow", () => {
  const config = DEFAULT_CONFIG;
  const nowMs = Date.parse("2026-10-14T03:00:00Z");
  const truth = simulateCo2({ startPpm: 500, startMs: nowMs, minutes: 60, occupancyAt: () => 5, airflowAt: () => 90, config });
  const path = truth.filter((point, index) => index > 0 && index % 10 === 0).map((point) => ({ t: point.t, ppm: point.ppm }));
  const occupancyAt = occupancyFromCo2Path({ nowMs, roomPpm: 500, path, baselineAt: () => 90, config });
  assert.ok(Math.abs(occupancyAt(nowMs + 25 * 60000) - 5) < 0.05);
  const replayed = simulateCo2({ startPpm: 500, startMs: nowMs, minutes: 60, occupancyAt, airflowAt: () => 90, config });
  assert.ok(Math.abs(replayed.at(-1).ppm - truth.at(-1).ppm) < 1);
});

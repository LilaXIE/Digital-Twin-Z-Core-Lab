import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDataset, closedSeatStates } from "../scripts/forecast/dataset.mjs";
import { SLOT_MS as slot } from "../scripts/forecast/grid.mjs";
import { ForecastService } from "../scripts/forecast/service.mjs";
import { forecastTrust, seatWindows } from "../scripts/forecast/trust.mjs";
import { changesFor, readRelease } from "../web/src/twin/data/forecast-records.js";
import { accuracyRows, trackPoints } from "../web/src/twin/data/forecast-view.js";

const start = Date.parse("2026-12-14T03:00:00Z"), hour = 6 * slot;
const iso = ms => new Date(ms).toISOString();
const clock = start + 18000;

function issue(origin = start) {
  return {
    type: "forecast", generatedAt: iso(origin + 6000), model: { trainedAt: iso(start - 14 * 24 * hour) },
    targets: { co2: {
      unit: "ppm", quality: { grade: "good", ageMinutes: 0 },
      now: { t: iso(origin), value: 454 }, history: [{ t: iso(origin), v: 454 }],
      points: [{ t: iso(origin + hour), value: 462, leadMinutes: 60, level: "boosted", p80: [434, 490] }],
      live: [{ minutes: 60, samples: 317, mae: 14.2, persistenceMae: 15.8, skill: 0.101, held80: 0.79 }],
      backtest: [{ minutes: 60, samples: 3020, chosen: "boosted", mae: { boosted: 8.5, persistence: 10.6 },
        maeWork: 17.6, maeOff: 4.6, skillVsPersistence: 0.198, coverage: { 0.8: { held: 0.8 } } }],
    } },
  };
}

test("read-only assistant and cards share the lead, clock, baseline and separate historical scores", () => {
  const fc = issue();
  const trust = forecastTrust(fc, "co2", 60, clock);
  const [scores] = accuracyRows(fc, "co2");
  const record = readRelease(fc, clock, "test").records[0];
  assert.equal(trust.status, "ready");
  assert.equal(trust.usable, true);
  assert.deepEqual([trust.current, trust.predicted, trust.low80, trust.high80], [record.base, record.predicted, record.low, record.high]);
  assert.deepEqual([trust.trainedAt, trust.generatedAt, trust.originAt, trust.targetAt],
    [record.model, record.issued, record.origin, record.t].map(iso));
  assert.equal(trust.remainingMinutes, 59.7);
  assert.deepEqual(trust.replay, scores.live);
  assert.deepEqual(trust.backtest, scores.backtest);
  assert.equal(trust.backtest.maeWork, 17.6);
  assert.equal(trust.backtest.maeOff, 4.6);
  assert.equal(trust.replay.mae, 14.2);
  assert.equal(trust.replay.samples, 317);
  assert.doesNotMatch(JSON.stringify(trust), /history|seat|account|device|occupancy|source/);
  fc.targets.co2.live[0].samples = 0;
  assert.equal(forecastTrust(fc, "co2", 60, clock).replay, null);
});

test("trust refuses unsupported, late, inconsistent and out-of-range releases", () => {
  const fc = issue();
  const e = fc.targets.co2;
  const blocked = [
    ["missing", null], ["missing", { ...fc, model: undefined }],
    ["demo", { ...fc, kind: "demo" }], ["demo", { ...fc, outdoor: { source: "demo" } }],
    ["clock", fc, start - slot], ["stale", fc, start + 3 * slot], ["stale", fc, start, false],
    ["missing", { ...fc, targets: { co2: { ...e, now: { ...e.now, value: 455 } } } }],
    ["missing", { ...fc, targets: { co2: { ...e, points: [] } } }],
    ["out-of-range", { ...fc, targets: { co2: { ...e, now: { ...e.now, value: 370 }, history: [{ t: iso(start), v: 370 }] } } }],
  ];
  for (const [reason, packet, now = clock, online = true] of blocked) {
    const report = forecastTrust(packet, "co2", 60, now, online);
    assert.deepEqual([report.status, report.usable, report.predicted, report.low80, report.high80], [reason, false, null, null, null]);
  }
  assert.equal(forecastTrust(fc, "humidity", 60, clock).usable, false);
  assert.equal(forecastTrust(fc, "co2", 180, clock).usable, false);
  e.quality = { grade: "fair", ageMinutes: 40 };
  fc.generatedAt = iso(start + 4 * slot);
  const degraded = forecastTrust(fc, "co2", 60, start + 4 * slot);
  assert.deepEqual([degraded.status, degraded.remainingMinutes], ["degraded", 20]);
  assert.equal(forecastTrust(fc, "co2", 60, start + 5 * slot).status, "stale");
});

function cache(known, busy = false, n = 38) {
  const series = {};
  for (let i = 1; i <= known; i++) {
    const field = "VS341_" + String(i).padStart(2, "0") + ".occupancy";
    series[field] = [i === 1 && busy ? 1 : 0];
    series[field + "#n"] = [1];
  }
  return { t: Array.from({ length: n }, (_, i) => start + i * slot), series };
}

test("closed VS341 grouping checks raw counts, known devices, ambiguity and conservative event age", () => {
  assert.equal(closedSeatStates(cache(7, true))[0], null);
  assert.equal(closedSeatStates(cache(8, true))[0], true);
  assert.equal(closedSeatStates(cache(9, false))[0], null);
  const full = closedSeatStates(cache(10, false));
  assert.equal(full[35], false);
  assert.equal(full[36], null, "at the oldest possible time the event is over six hours old");
  const mixed = cache(10, true);
  mixed.series["VS341_01.occupancy"].push(0.5, null, 0);
  mixed.series["VS341_01.occupancy#n"].push(2, null, 1);
  assert.deepEqual(closedSeatStates(mixed).slice(0, 4), [true, null, null, false]);
  const missing = cache(10);
  delete missing.series["VS341_02.occupancy#n"];
  assert.equal(closedSeatStates(missing)[0], null);
  const extra = cache(10);
  delete extra.series["VS341_09.occupancy"];
  extra.series["VS341_11.occupancy"] = [1];
  extra.series["VS341_11.occupancy#n"] = [1];
  assert.equal(closedSeatStates(extra)[0], null);
  const irregular = cache(10);
  irregular.t[0] += 2;
  assert.equal(closedSeatStates(irregular)[0], null);
});

test("the service attaches only historical seat groups without changing any forecast or input", () => {
  const c = cache(10, true, 4);
  c.series["AM308_01.co2_ppm"] = [470, null, 475, 510];
  c.series["VS341_01.occupancy"].push(null, 0, 1);
  c.series["VS341_01.occupancy#n"].push(null, 1, 1);
  const profiles = { co2: [new Array(144).fill(465), new Array(144).fill(445)] };
  const entries = [{ h: 6, fitted: { damping: 0.8 }, level: "damped", ranges: {} }];
  const service = new ForecastService({ model: { trainedAt: iso(start - hour), profiles, targets: { co2: entries } },
    now: () => start + 2 * slot + 5000 });
  const ds = buildDataset(c);
  const a = service.compute(ds);
  const b = service.compute({ ...ds, closedSeats: [false, true, true, true] });
  assert.deepEqual(a.targets, b.targets);
  assert.deepEqual(a.seatWindows, [[start, true], [start + 2 * slot, false]]);
  assert.doesNotMatch(JSON.stringify(a), /VS341|occupancy#n/);
  assert.ok(a.targets.co2.points.length > 0);
});

test("a conflicting flag, future slot or prior-day nearest neighbour cannot classify a pair", () => {
  const target = start + hour;
  const released = readRelease(issue(), clock, "local").records;
  const observation = issue(target);
  const status = windows => changesFor(readRelease({ ...observation, seatWindows: windows }, target + 9000, "local"),
    released).find(r => r.t === target).occupied;
  assert.equal(status([[target, true]]), true);
  assert.equal(status([[target, false]]), false);
  assert.equal(status([[target + slot, true]]), null);
  assert.equal(status([[target - slot, false]]), null);
  assert.equal(status([[target, false], [target, true]]), null);
  assert.equal(status([[target, 1]]), null);
  observation.targets.co2.track = { 60: [{ t: iso(target), predicted: 462, actual: 454 }] };
  observation.seatWindows = [[target, true], [target + slot, true], [target - 73 * hour, true], [target - 10, true]];
  assert.equal(seatWindows(observation, target).size, 1);
  assert.equal(trackPoints(observation, "co2", 60)[0].occupied, true);
});

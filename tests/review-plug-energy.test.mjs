import assert from "node:assert/strict";
import test from "node:test";
import { latestPlugDemand, PLUG_IDS, sampledPlugPower, todayPlugEnergy } from "../web/src/twin/data/plug-energy.js";
import { loadRange } from "../web/src/twin/data/diagnostic-history.js";
import { analyzeCSV } from "../web/src/review/engine.js";
import { makeSnapshot } from "../web/src/shared/review-snapshot.js";

const HOUR = 3600000;
const DAY = 24 * HOUR;
const day = Date.UTC(2026, 11, 13, 16); // 14 December, midnight in Hong Kong
const step = 20 * 60000;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, a + " ≠ " + b);

function room(watts, ends = [1, 2, 3]) {
  const sockets = {};
  for (const [i, id] of PLUG_IDS.entries()) sockets[id] = ends.map(n => [day + n * step, watts[i]]);
  return { start: day - 12 * HOUR, stop: day + 12 * HOUR, stepMinutes: 20, sockets };
}

test("today includes only closed Hong Kong windows of all four registered plugs", () => {
  const h = room([100, 25, 25, 0], [-2, -1, 0, 1, 2, 3, 4]);
  h.sockets["WS523-05"] = [[day + step, 900]];
  h.sockets["WS523-02"] = h.sockets["WS523-02"].filter(([t]) => t !== day + 2 * step);
  const profile = todayPlugEnergy(h, day + 4 * step - 1);
  assert.equal(profile.start, day);
  assert.equal(profile.stop, day + 3 * step);
  assert.equal(profile.expected, 3);
  assert.equal(profile.valid, 2);
  close(profile.hours, 2 / 3);
  close(profile.kWh, 0.1);
  assert.deepEqual(profile.points, [
    { t: day + step, v: .15 }, { t: day + 2 * step, v: null }, { t: day + 3 * step, v: .15 },
  ]);
  close(todayPlugEnergy(h, day + 4 * step).kWh, .15);
});

test("a full native mean straddling midnight contributes only the part in today's day", () => {
  const h = room([100, 100, 100, 100]);
  h.stepMinutes = 45; // first close is at 00:30 HKT, opening the night before
  for (const id of PLUG_IDS) h.sockets[id] = [[day + 30 * 60000, 100]];
  const profile = todayPlugEnergy(h, day + HOUR);
  assert.equal(profile.valid, 1);
  close(profile.kWh, .2);
  close(profile.hours, .5);
  h.start = day;
  assert.equal(todayPlugEnergy(h, day + HOUR).kWh, null, "native first window was truncated");
});

test("missing, zero, stale and malformed metering remain distinct", () => {
  const zero = room([0, 0, 0, 0]);
  assert.equal(todayPlugEnergy(zero, day).kWh, null);
  assert.equal(todayPlugEnergy(zero, day + step - 1).expected, 0);
  assert.equal(todayPlugEnergy(zero, day + HOUR).kWh, 0);
  assert.equal(todayPlugEnergy(null, day), null);
  assert.equal(todayPlugEnergy({ ...zero, error: "timeout" }, day), null);
  assert.equal(todayPlugEnergy({ ...zero, stepMinutes: 0 }, day), null);
  assert.equal(todayPlugEnergy({ ...zero, aggregation: "last" }, day), null);
  assert.equal(sampledPlugPower(zero, day), null);
  const clipped = todayPlugEnergy({ ...zero, stop: day + step }, day + HOUR);
  assert.equal(clipped.valid, 1);
  assert.equal(clipped.expected, 3);
  const frozen = todayPlugEnergy({ ...zero, completedThrough: day + step }, day + HOUR);
  assert.deepEqual(frozen.points.map(p => p.v), [0, null, null]);
  delete zero.sockets["WS523-01"];
  const absent = todayPlugEnergy(zero, day + HOUR);
  assert.equal(absent.kWh, null);
  assert.equal(absent.hours, null);
  assert.deepEqual(absent.unreported, ["WS523-01"]);
  assert.ok(absent.points.every(p => p.v === null));
});

test("an off-grid timestamp never substitutes for a missing grid point and conflicting duplicates stay invalid", () => {
  const h = room([300, 50, 50, 0]);
  h.sockets["WS523-03"] = [
    [day + step, 50], [day + step, 50], [day + 2 * step, 50], [day + 2 * step, 80],
    [day + 2 * step, 50], [day + 3 * step - 1, 50],
  ];
  const profile = todayPlugEnergy(h, day + HOUR);
  assert.deepEqual(profile.points.map(p => p.v), [.4, null, null]);
  close(profile.kWh, .4 / 3);
  for (const invalid of [NaN, Infinity, "50", null, -1]) {
    h.sockets["WS523-03"] = [[day + step, invalid]];
    assert.equal(todayPlugEnergy(h, day + HOUR).kWh, null);
  }
});

test("a full day from the same four instruments reconciles with the native diagnosis engine", () => {
  const h = room([150.123, 23.456, 1, 35.3], Array.from({ length: 72 }, (_, i) => i + 1));
  h.start = day;
  h.stop = day + DAY;
  h.sockets["WS523-02"].splice(23, 2);
  const now = day + DAY - 1;
  const profile = todayPlugEnergy(h, now);
  const snap = makeSnapshot(h, () => [], false, now);
  const diagnosis = analyzeCSV(snap.text, { bridgeStepMinutes: snap.stepMinutes });
  assert.equal(profile.expected, 71);
  assert.equal(profile.valid, 69);
  assert.equal(profile.valid, diagnosis.stats.watts.count);
  close(profile.kWh, diagnosis.kWh);
  close(profile.hours, diagnosis.powerHours);
});

test("7-day and 30-day profiles use the same closed samples as diagnostics and never infer kWh", async t => {
  const end = Date.UTC(2026, 11, 14);
  t.mock.method(Date, "now", () => end + 1);
  const provider = {
    kind: "live",
    requestDiagnosticSensor(deviceId, hours) {
      const interval = hours * 6000;
      const points = [{ time: end, value: 50 }, { time: end - interval * 2, value: 0 }];
      if (deviceId !== "WS523-02") points.push({ time: end - interval, value: 30 });
      return { type: "sensor-history", deviceId, hours, trends: { co2: [{ time: end, value: 470 }], activePower: points } };
    },
  };
  for (const days of [7, 30]) {
    const history = await loadRange(provider, days);
    const profile = sampledPlugPower(history);
    assert.equal(profile.expected, days === 7 ? 504 : 600);
    assert.equal(profile.valid, 2);
    assert.equal(profile.hours, null);
    assert.equal(profile.kWh, null);
    assert.deepEqual(profile.points.slice(-3).map(p => p.v), [0, null, .2]);
    assert.equal(todayPlugEnergy(history), null);
    assert.equal(sampledPlugPower({ ...history, aggregation: "mean" }), null);
    assert.equal(sampledPlugPower(history, end - 1), null);
    const partial = { ...history, sockets: { ...history.sockets } };
    delete partial.sockets["WS523-01"];
    assert.equal(sampledPlugPower(partial).valid, 0);
    assert.deepEqual(sampledPlugPower(partial).unreported, ["WS523-01"]);
  }
});

test("latest demand is withheld if any plug has absent, future, stale or invalid power", () => {
  const readings = PLUG_IDS.map((id, i) => ({ id, power: i * 20, stale: false, powerAt: day - i * 5000, maxAgeMs: HOUR }));
  assert.deepEqual(latestPlugDemand(readings, day), { value: .12, missing: [] });
  for (const bad of [{ stale: true }, { powerAt: day + 1 }, { powerAt: day - HOUR - 1 }, { power: -1 }, { power: null }]) {
    const input = [{ ...readings[0], ...bad }, ...readings.slice(1)];
    assert.deepEqual(latestPlugDemand(input, day), { value: null, missing: ["WS523-01"] });
  }
  assert.equal(latestPlugDemand(readings.slice(0, 3), day).value, null);
  assert.equal(latestPlugDemand(readings.map(r => ({ ...r, power: 0 })), day).value, 0);
  assert.equal(latestPlugDemand(readings.map(r => ({ ...r, powerAt: day + .5 })), day + .5).value, .12);
});

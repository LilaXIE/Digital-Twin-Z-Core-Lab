import test from "node:test";
import assert from "node:assert/strict";
import { sensorEvidence, CHECKS } from "../web/src/twin/data/sensor-evidence.js";
import { inspectWindow, particlePairs } from "../web/src/twin/data/sensor-window.js";

const minute = 60_000;
const now = Date.UTC(2026, 11, 15, 5, 30);
const row = (ago, value) => ({ time: now - ago * minute, value });
const channel = (key, value, ago = 0) => ({
  values: { [key]: value }, metricUpdatedAt: { [key]: now - ago * minute }, updatedAt: now,
});
const read = (trends = {}, options = {}) => {
  const { key = "pm25", deviceId = "AM308-01", hours = 1 } = options;
  return sensorEvidence({
    now, deviceId, key, hours, online: true, snapshot: channel(key, 12),
    history: { deviceId, hours, trends, asOf: now },
    ...options,
  });
};
const sequence = (n, spacing = 10, value = 12) =>
  Array.from({ length: n }, (_, i) => row(spacing * i, value));
const peer = (id, value, ago = 0, health) =>
  ({ id, online: true, snapshot: channel("co2", value, ago), health, unit: "ppm" });

test("quality review keeps conflicts, rejected records and repeated transmissions distinct", () => {
  const source = { pm25: [row(-1, 3), row(61, 3), row(3, 4), row(3, 4), row(2, 7), row(2, 8),
    row(1, 5), row(1, -1), row(0, null), null, { time: NaN, value: 4 }] };
  const result = inspectWindow(source, "pm25", now - 60 * minute, now);
  assert.deepEqual(result.rows.map(r => r.code), ["valid", "conflict", "conflict", "invalid"]);
  assert.deepEqual(result.rows.map(r => r.v), [4, null, null, null]);
  assert.deepEqual(result.rows[1].values, [7, 8]);
  assert.equal(result.valid, 1);
  assert.equal(result.repeats, 1);
  assert.equal(result.conflicts, 2);
  assert.equal(result.invalid, 1);
  assert.equal(result.undated, 2);
  assert.equal(inspectWindow(source, "pm25", NaN, now).rows.length, 0);
});

test("pair comparisons require the same bucket and two unambiguous numeric particle values", () => {
  const trends = {
    pm25: [row(4, 1), row(5, 6), row(6, 7), row(7, 2), row(8, 1), row(9, 0)],
    pm10: [row(4.01, 1), row(5, 6), row(6, 5), row(7, 3), row(8, 1), row(8, 2), row(9, 0)],
  };
  const p = read(trends).history.pair;
  assert.equal(p.rows.length, 7);
  assert.equal(p.pairs, 4);
  assert.equal(p.equal, 2);
  assert.equal(p.equalLevels, 2);
  const constant = read({ pm25: sequence(7), pm10: sequence(7) }).history.pair;
  assert.equal(constant.equal, 7);
  assert.equal(constant.equalLevels, 1);
  assert.equal(p.reversed, 1);
  assert.equal(p.other.conflicts, 1);
  assert.deepEqual(p.last, { t: now - 5 * minute, pm25: 6, pm10: 6 });
  assert.deepEqual(particlePairs(trends, now - 60 * minute, now), { pairs: 4, equal: 2, last: p.last });
  const reverse = read(trends, { key: "pm10" }).history.pair;
  assert.deepEqual(reverse.rows, p.rows);
  assert.equal(reverse.reversed, 1);
  assert.equal(read({ pm25: trends.pm25 }).history.pair.pairs, 0);
  assert.equal(read({}).history.pair.last, null);
});

test("unknown units suppress pair comparison and the PM2.5 alert cannot use PM10", () => {
  const trends = { pm25: [row(10, 12)], pm10: [row(10, 12)] };
  const units = { pm25: "mg/m³", pm10: "μg/m³" };
  const bad = read(trends, { units, snapshot: channel("pm25", 620) });
  assert.equal(bad.history.pair.unitMismatch, true);
  assert.equal(bad.raised, false);
  assert.equal(read(trends, { key: "pm10", snapshot: channel("pm10", 620) }).raised, false);
  assert.equal(read(trends, { units: { ...units, pm25: "ug/m3" } }).history.pair.equal, 1);
  for (const unit of ["", null, "mg/m3"]) {
    assert.equal(read(trends, { units: { pm25: unit } }).history.pair.unitMismatch, true);
  }
  assert.equal(read(trends, { snapshot: channel("pm25", 35) }).raised, false);
  assert.equal(read(trends, { snapshot: channel("pm25", 36) }).raised, true);
});

test("live particle checks require matching timestamps even when each field is fresh", () => {
  const snapshot = {
    values: { pm25: 620, pm10: 400 }, metricUpdatedAt: { pm25: now, pm10: now },
  };
  const inspect = (key, units) => read({}, { snapshot, key, units });
  assert.deepEqual(inspect("pm25").companion, { key: "pm10", value: 400 });
  assert.deepEqual(inspect("pm10").companion, { key: "pm25", value: 620 });
  assert.equal(inspect("pm10").raised, true);
  assert.equal(inspect("pm25").reversedNow, true);
  assert.equal(inspect("pm10").reversedNow, true);
  assert.equal(inspect("pm10", { pm25: "mg/m3" }).companion, null);
  snapshot.metricUpdatedAt.pm10--;
  assert.equal(inspect("pm10").companion, null);
  assert.equal(inspect("pm10").raised, false);
  assert.equal(inspect("pm25").raised, true);
  assert.equal(inspect("pm25").reversedNow, false);
  assert.equal(inspect("pm10").reversedNow, false);
});

test("channel age, device availability and time validity are independent checks", () => {
  const latest = (ago, value = 610, online = true) => read({}, { snapshot: channel("pm25", value, ago), online });
  assert.equal(latest(15).live.status, "recent");
  assert.equal(latest(16).live.status, "stale");
  assert.equal(latest(16).raised, false);
  assert.equal(latest(-2).live.status, "future");
  assert.equal(latest(0, -1).live.status, "invalid");
  assert.equal(latest(0, 4, false).live.status, "offline");
  assert.equal(read({}, { snapshot: channel("temperature", 24) }).live.status, "missing");
  assert.equal(read({}, { snapshot: { values: { pm25: 411 }, updatedAt: now } }).live.status, "undated");
  assert.equal(read({}, { key: "humidity", snapshot: channel("humidity", 101) }).live.status, "invalid");
  assert.equal(read({}, { key: "temperature", snapshot: channel("temperature", -4) }).live.status, "recent");
});

test("a late, failed or different history response cannot turn into evidence for the active selection", () => {
  const history = { deviceId: "AM308-01", hours: 1, asOf: now, trends: { pm25: [row(5, 5)] } };
  for (const patch of [{ deviceId: "AM103-05" }, { hours: 24 }, { loading: true }, { error: "busy" },
    { trends: { pm25: "bad" } }, { trends: { pm10: {} } }, { asOf: now + 5 * minute }, { asOf: null }, { trends: [] }, { trends: null }]) {
    const report = read({}, { history: { ...history, ...patch } });
    assert.notEqual(report.history.status, "ready");
    assert.equal(report.history.field, undefined);
  }
  const old = read({}, { history: { ...history, asOf: now - minute } });
  assert.equal(old.history.end, now - minute);
  assert.equal(old.history.field.rows[0].v, 5);
  assert.equal(old.live.value, 12);
});

test("same-room comparisons exclude self, repeated ids, stale, suspect, distant and unrelated sensors", () => {
  const peers = [peer("AM308-01", 1800), peer("AM103-05", 502), peer("AM103-05", 320),
    peer("AM103-06", 506, 5), peer("AM103-07", 800, 6), peer("AM103-08", 730, 0, { state: "suspect" }),
    peer("WS523-03", 680)];
  const examine = (others, ago = 0) => read({}, { key: "co2", units: { co2: "ppm" }, snapshot: channel("co2", 501, ago), peers: others }).reference;
  const reference = examine(peers);
  assert.deepEqual(reference.rows.map(x => x.id), ["AM103-05", "AM103-06"]);
  assert.equal(reference.center, 504);
  assert.equal(reference.delta, -3);
  assert.equal(examine([peers[1], { ...peers[3], online: false }]).center, null);
  assert.equal(examine([peers[1], { ...peers[3], unit: "%" }]).delta, null);
  assert.equal(examine([peer("AM103-05", 510, 16), peer("AM103-06", 505, 14)], 13).center, null);
  assert.equal(examine(peers, 17).rows.length, 0);
  assert.equal(read({}, { peers }).reference, null);
});

test("the CO₂ correction must reproduce the live value before its raw field is shown", () => {
  const snapshot = { ...channel("co2", 517), corrections: { co2: { raw: 504, offsetPpm: -13 } } };
  const calibration = { offsets: { "AM308-01": -13 } };
  const inspect = () => read({}, { key: "co2", snapshot, calibration }).calibration;
  assert.equal(inspect().raw, 504);
  snapshot.values.co2++;
  assert.equal(inspect().raw, null);
  snapshot.corrections.co2.raw++;
  calibration.offsets["AM308-01"] = 0;
  assert.equal(inspect().raw, null);
  assert.equal(inspect().offset, 0);
});

test("window cadence respects sampling, quantisation and window edges", () => {
  const values = sequence(6);
  const observed = read({ pm25: values }).history;
  assert.equal(observed.pace.source, "observed");
  assert.equal(observed.pace.stepMs, 10 * minute);
  assert.equal(observed.gaps.length, 0);
  const missing = read({ pm25: [...values.slice(0, 2), ...values.slice(3)] }, { intervalMinutes: 10 }).history;
  assert.equal(missing.longest.ms, 20 * minute);
  assert.equal(missing.gaps.length, 1);
  const edges = read({ pm25: [row(25, 4), row(35, 4)] }, { intervalMinutes: 10 }).history;
  assert.deepEqual(edges.gaps.map(g => g.ms), [25 * minute, 25 * minute]);
  const long = read({ pm25: sequence(600, 72) }, { hours: 720, intervalMinutes: 10 }).history;
  assert.equal(long.pace.source, "bucket");
  assert.equal(long.binMs, 72 * minute);
  assert.equal(long.gaps.length, 0);
  const rounded = read({ pm25: [row(10, 2), row(28, 3)] }, { hours: 90, intervalMinutes: 10 }).history;
  assert.equal(rounded.binMs, 9 * minute);
  assert.equal(rounded.pace.limitMs, 18 * minute);
  assert.equal(rounded.gaps.length, 1); // opening boundary only
});

test("long equal runs break on a gap, a conflict or an invalid reading", () => {
  const pm25 = sequence(13);
  const observed = read({ pm25 }, { hours: 12 }).history;
  assert.equal(observed.flat.count, 13);
  assert.equal(observed.flat.to - observed.flat.from, CHECKS.flatMs);
  assert.equal(read({ pm25: pm25.slice(0, 12) }, { hours: 12 }).history.flat, null);
  const interrupted = pm25.filter((_, i) => i !== 6);
  for (const series of [interrupted, [...pm25, row(60, 1)], [...interrupted, row(60, -1)]]) {
    assert.equal(read({ pm25: series }, { hours: 12 }).history.flat, null);
  }
  assert.equal(read({ pm25: sequence(5, 72) }, { hours: 720, intervalMinutes: 10 }).history.flat, null);
});

test("quiet sockets, event sensors and battery fields do not raise flat or missed-packet inferences", () => {
  const history = (deviceId, key) => read({ [key]: sequence(13, 10, 0) }, { deviceId, key, hours: 12, intervalMinutes: 10 }).history;
  for (const [deviceId, key] of [["VS341-01","occupancy"], ["WS301-01","magnetStatus"], ["WS523-01","socketStatus"], ["AM308-01","battery"]]) {
    const review = history(deviceId, key);
    assert.equal(review.pace, null);
    assert.equal(review.gaps.length, 0);
    assert.equal(review.flat, null);
  }
  assert.equal(history("WS523-01", "activePower").flat, null);
  assert.equal(read({ pm25: [row(5, 0), row(55, 1)] }).history.pace, null);
  assert.equal(read({ pm25: [] }, { intervalMinutes: 10 }).history.gaps.length, 0);
});

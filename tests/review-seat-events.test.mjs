import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeField } from "../scripts/sensor-fields.mjs";
import { acceptSeatRow, seatValue } from "../scripts/seat-events.mjs";
import { DEFAULT_CONFIG } from "../scripts/strategy/config.mjs";
import { StrategyService } from "../scripts/strategy/service.mjs";
import { measuredOccupancy } from "../scripts/strategy/sensors.mjs";
import { createDataset, ingestTelemetry } from "../web/src/twin/data/devices.js";
import { seatingAt } from "../web/src/twin/data/forecast-records.js";

const minute = 60000;
const now = Math.floor(Date.now() / (10 * minute)) * 10 * minute;
const iso = t => new Date(t).toISOString();
const id = "VS341_01";
const field = normalizeField("occupancy");
const fixture = () => {
  const historyByDevice = new Map(), seen = new Set();
  const rememberRow = key => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  const send = (raw, t = now, deviceId = id, nowMs = now) => acceptSeatRow({
    row: { _value: raw }, field, devEui: "", deviceId, receivedAtMs: t, historyByDevice, seenRows: seen, rememberRow, nowMs,
  });
  return { send, historyByDevice, seen };
};

test("VS341 wire values require 0/1 or their numeric representation, with unknown kept distinct from zero", () => {
  for (const value of [0, 1, " 0 ", "1", "0.0", "1.000"]) assert.equal(seatValue(value), Number(value));
  for (const raw of [null, undefined, "", " ", false, true, [], {}, "0x1", "1e-999", "0.1", 2, 0.3, -1, NaN, Infinity]) {
    assert.equal(seatValue(raw), null);
    const { send } = fixture();
    const event = send(raw);
    assert.equal(event.values.occupancy, null);
    assert.equal(event.metrics.occupancy.invalid, true);
    assert.equal(send(0), null);
  }
});

test("a future packet consumes neither the history slot nor the de-duplication key", () => {
  const { send, historyByDevice, seen } = fixture();
  for (const t of [now + 1, now + 600000, NaN, Infinity]) assert.equal(send(0, t), null);
  assert.equal(historyByDevice.size, 0);
  assert.equal(seen.size, 0);
  const event = send(1, now + 1, id, now + 1);
  assert.equal(event.values.occupancy, 1);
  assert.equal(send(1, now + 1, id, now + 1), null);
  assert.equal(seen.size, 1);
});

test("a conflict within one poll leaves one unknown state and retains sibling channels", () => {
  const { send, historyByDevice, seen } = fixture();
  const packet = { deviceId: id, receivedAt: iso(now), values: { battery: 86 }, metrics: { battery: { unit: "%" } } };
  historyByDevice.set(id, [packet]);
  const outgoing = new Set();
  for (const [device, value] of [[id, 1], [id, "1"], ["vs341-01", 0], [id, 1]]) {
    const result = send(value, now, device);
    if (result) outgoing.add(result);
  }
  assert.equal(outgoing.size, 1);
  assert.equal(seen.size, 2);
  assert.equal([...outgoing][0], packet);
  assert.deepEqual(packet.values, { battery: 86, occupancy: null });
  assert.equal(packet.metrics.occupancy.invalid, true);
  assert.deepEqual(packet.metrics.battery, { unit: "%" });
  assert.equal(send(0), null);
  seen.clear();
  assert.equal(send(1), null);
});

test("a conflict is still detected after battery packets displaced the event from the reconnect buffer", () => {
  const { send, historyByDevice } = fixture();
  const t = now - 2 * minute;
  assert.equal(send(1, t).values.occupancy, 1);
  historyByDevice.set(id, Array.from({ length: 24 }, (_, i) => ({
    deviceId: id, receivedAt: iso(now - i * 1000), values: { battery: 80 }, metrics: {},
  })));
  assert.equal(send(1, t), null);
  assert.equal(send(0, t).values.occupancy, null);
  assert.equal(send(1, t), null);
  assert.equal(send(0, t), null);
  assert.equal(historyByDevice.get(id).length, 24);
  assert.ok(historyByDevice.get(id).every(p => p.values.battery === 80));
});

test("a later poll retracts a previously received vote from the strategy, live state and forecast grouping", () => {
  const { send, historyByDevice } = fixture();
  const service = new StrategyService({ config: DEFAULT_CONFIG, now: () => now });
  const browser = createDataset("live");
  const receive = packet => {
    const message = JSON.parse(JSON.stringify(packet));
    service.ingestTelemetry(message);
    return ingestTelemetry(browser, message);
  };
  const tally = () => measuredOccupancy(service.occupancyReadings, now, DEFAULT_CONFIG);
  receive(send(0, now - 10 * minute));
  for (const deviceId of DEFAULT_CONFIG.occupancy.occupancySensors) {
    receive(send(deviceId === id ? 1 : 0, now - minute, deviceId));
  }
  assert.deepEqual(tally(), { count: 1, reporting: 10, available: true });
  assert.equal(seatingAt(browser.snapshots, now), true);
  const correction = send(0, now - minute);
  const { snapshot, changed } = receive(correction);
  assert.deepEqual(changed, ["occupancy"]);
  assert.equal(snapshot.values.occupancy, null);
  assert.deepEqual(snapshot.trends.occupancy, [
    { time: now - 10 * minute, value: 0 }, { time: now - minute, value: null },
  ]);
  assert.deepEqual(tally(), { count: 0, reporting: 9, available: true });
  assert.equal(seatingAt(browser.snapshots, now), null);
  assert.equal(send(1, now - minute), null);
  const reconnected = createDataset("live");
  for (const packet of historyByDevice.get(id)) ingestTelemetry(reconnected, packet);
  assert.equal(reconnected.snapshots.get("VS341-01").values.occupancy, null);
  receive(send(0));
  assert.equal(snapshot.values.occupancy, 0);
  assert.deepEqual(tally(), { count: 0, reporting: 10, available: true });
  assert.equal(seatingAt(browser.snapshots, now), false);
  receive(correction);
  assert.equal(snapshot.values.occupancy, 0);
  assert.equal(snapshot.metricUpdatedAt.occupancy, now);
});

test("an explicit unknown is limited to occupancy and valid historical samples survive", () => {
  const { send } = fixture();
  const browser = createDataset("live");
  const { snapshot } = ingestTelemetry(browser, send(1, now - 1));
  ingestTelemetry(browser, send(null, now));
  assert.equal(snapshot.values.occupancy, null);
  assert.equal(snapshot.trends.occupancy[0].value, 1);
  const packet = { deviceId: "AM308_01", receivedAt: iso(now - 1), values: { co2: 550 } };
  const other = ingestTelemetry(browser, packet).snapshot;
  ingestTelemetry(browser, { ...packet, receivedAt: iso(now), values: { co2: null }, metrics: { co2: { invalid: true } } });
  assert.equal(other.values.co2, 550);
  assert.equal(other.metricUpdatedAt.co2, now - 1);
});

test("legacy telemetry cannot turn a blank or contradictory seat value into vacancy", () => {
  const browser = createDataset("live");
  const receive = (occupancy, offset) => ingestTelemetry(browser, {
    deviceId: id, receivedAt: iso(now + offset), values: { occupancy },
  }).snapshot.values.occupancy;
  assert.equal(receive("1", -5), 1);
  assert.equal(receive("", -4), null);
  assert.equal(receive("0", -3), 0);
  assert.equal(receive(1, -3), null);
  assert.equal(receive(0, -3), null);
  assert.equal(receive(1, -2), 1);
  assert.equal(receive(false, -1), null);
  assert.equal(receive(0, 0), 0);
});

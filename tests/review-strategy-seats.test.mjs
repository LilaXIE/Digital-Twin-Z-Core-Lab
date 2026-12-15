import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG } from "../scripts/strategy/config.mjs";
import { measuredOccupancy } from "../scripts/strategy/sensors.mjs";
import { StrategyService } from "../scripts/strategy/service.mjs";

const minute = 60000;
const now = Date.parse("2026-10-14T05:00:00Z");
const seatIds = DEFAULT_CONFIG.occupancy.occupancySensors;
const read = (value, age = 0) => ({ value, t: now - age });
const none = { available: false, count: 0, reporting: 0 };
const tally = (readings, at = now, config = DEFAULT_CONFIG) => measuredOccupancy(readings, at, config);
const rows = (n, value, age) => Object.fromEntries(seatIds.slice(0, n).map(id => [id, read(value, age)]));

test("only configured binary seat events no later than the decision can supply measured occupancy", () => {
  for (const value of [-1, 0.1, 1.001, 2, NaN, Infinity, "1", true, false, null, undefined]) {
    assert.deepEqual(tally(rows(8, value)), none);
  }
  assert.deepEqual(tally(rows(8, 1, -1)), none);
  assert.deepEqual(tally(rows(8, 1, -10 * minute)), none);
  assert.deepEqual(tally(rows(8, 1), NaN), none);
  assert.deepEqual(tally({ VS341_11: read(1), VS341_99: read(1), AM308_01: read(1), VS341_01: { value: 1 } }), none);
  assert.deepEqual(tally(rows(8, 0)), { available: true, count: 0, reporting: 8 });
  assert.deepEqual(tally(rows(8, 1)), { available: true, count: 8, reporting: 8 });
});

test("event validity and minimum reporting follow the bridge configuration, independently of a short UI window", () => {
  const age = 360 * minute;
  const valid = rows(8, 1, age);
  assert.deepEqual(tally(valid), { available: true, count: 8, reporting: 8 });
  assert.deepEqual(tally(valid, now + 1), none);
  valid.VS341_04 = read(1, age + 1);
  assert.deepEqual(tally(valid), { available: false, count: 7, reporting: 7 });
  const shorter = { ...DEFAULT_CONFIG, occupancy: {
    ...DEFAULT_CONFIG.occupancy, occupancySensors: ["VS341_02", "VS341_04"],
    measuredMaxAgeMinutes: 30, measuredMinReportingSensors: 2,
  } };
  const readings = rows(10, 1, 30 * minute);
  readings.VS341_04 = read(0);
  assert.deepEqual(tally(readings, now, shorter), { available: true, count: 1, reporting: 2 });
  assert.deepEqual(tally(readings, now + 1, shorter), { available: false, count: 0, reporting: 1 });
});

test("aliases cannot supply extra votes or break ties between contradictory states", () => {
  const seats = rows(7, 1);
  const short = { available: false, count: 7, reporting: 7 };
  assert.deepEqual(tally({ ...seats, "vs341-01": read(1), " VS341-01 ": read(1) }), short);
  for (const votes of [[0, 1, 0], [1, 0, 1], [null, 1, 1], [1, 1, 2]]) {
    const events = ["VS341_08", "vs341-08", " VS341-08 "].map((id, i) => [id, read(votes[i])]);
    for (const sequence of [events, events.toReversed()]) {
      assert.deepEqual(tally(new Map([...Object.entries(seats), ...sequence])), short);
    }
  }
  const newest = { available: true, count: 7, reporting: 8 };
  assert.deepEqual(tally({ ...seats, "vs341-08": read(0), VS341_08: read(1, 1) }), newest);
  assert.deepEqual(tally({ ...seats, VS341_08: read(1, 1), "vs341-08": read(0) }), newest);
  assert.deepEqual(tally({ ...seats, VS341_08: read(1, 1), "vs341-08": read(2) }), short);
  assert.deepEqual(tally({ ...seats, VS341_08: read(0), "vs341-08": read(1, -1) }), newest);
});

function serviceFixture() {
  let clock = now;
  const config = { ...DEFAULT_CONFIG, control: { ...DEFAULT_CONFIG.control, mode: "L0" } };
  const service = new StrategyService({ config, now: () => clock, fetchImpl: async () => assert.fail("no external data") });
  service.appendLog = async () => {};
  const post = (deviceId, values, age = 0) => service.ingestTelemetry({
    deviceId, values, receivedAt: new Date(clock - age).toISOString(),
  });
  const current = () => tally(service.occupancyReadings, clock, config);
  return { service, post, current, advance: dt => { clock += dt; } };
}

test("bridge ingestion rejects future events without poisoning subsequent valid messages", () => {
  const { service, post, current, advance } = serviceFixture();
  post("VS341_11", { occupancy: 1 });
  post("VS341_01", { occupancy: 1 }, -10 * minute);
  assert.equal(service.occupancyReadings.size, 0);
  post("vs341-01", { occupancy: 0 }, 4 * minute);
  post("VS341_01", { occupancy: 1 }, -minute);
  post("VS341_01", { battery: 91 });
  advance(2 * minute);
  assert.deepEqual(current(), { available: false, count: 0, reporting: 1 });
  post("VS341_01", { occupancy: 1 });
  post("VS341_01", { occupancy: 1 });
  post("VS341_01", { occupancy: 0 }, 1);
  assert.deepEqual(current(), { available: false, count: 1, reporting: 1 });
  post("VS341_01", { occupancy: 2 });
  post("VS341_01", { occupancy: 1 });
  assert.deepEqual(current(), none);
  advance(1);
  post("VS341_01", { occupancy: 1 });
  assert.equal(current().count, 1);
  advance(360 * minute + 1);
  post("VS341_01", { battery: 92 });
  assert.deepEqual(current(), none);
});

test("conflicting eighth seat withholds measured status in the actual recommendation until a newer valid event", async () => {
  const { service, post, advance } = serviceFixture();
  post("WEATHER", { temperature: 30, humidity: 75 });
  post("AM308_01", { co2: 460, temperature: 24, humidity: 56 });
  for (const id of seatIds.slice(0, 8)) post(id, { occupancy: 1 });
  post("vs341-08", { occupancy: 0 });
  post("VS341_08", { occupancy: 1 });
  post("VS341_08", { occupancy: 1 }, minute);
  const first = await service.tick();
  assert.equal(first.controlMode, "L0");
  assert.equal(first.occupancy.measured, false);
  assert.equal(service.history.at(-1).measuredReporting, 7);
  assert.equal(service.history.at(-1).measuredCount, 7);
  advance(10 * minute);
  post("VS341_08", { occupancy: 1 });
  const second = await service.tick();
  assert.equal(second.occupancy.measured, true);
  assert.equal(second.occupancy.current, 8);
  assert.equal(service.history.at(-1).measuredReporting, 8);
  assert.equal(service.history.at(-1).measuredCount, 8);
});

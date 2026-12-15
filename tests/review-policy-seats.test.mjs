import { test } from "node:test";
import assert from "node:assert/strict";

const minute = 60000;
const anchor = Date.UTC(2026, 8, 1, 1);
const iso = m => new Date(anchor + m * minute).toISOString();

async function setup(t) {
  const windowBefore = globalThis.window;
  globalThis.window = {
    location: { search: "?lang=zh&demo=0", hostname: "localhost", port: "5202" },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  };
  let now = anchor + 90_000;
  t.mock.method(Date, "now", () => now);
  const { ui, settings } = await import("../web/src/twin/state.js");
  const { createDataset, ingestTelemetry, registry } = await import("../web/src/twin/data/devices.js");
  const { live } = await import("../web/src/twin/data/store.js");
  const { occupancyInfo, seatOccupancy, policyOccupancy } = await import("../web/src/twin/data/derived.js");
  const { policyProjection } = await import("../web/src/twin/ui/policy-store.js");
  const original = { ...live }, oldSize = registry.devices.length, replay = ui.replay, demo = settings.demo;
  t.after(() => {
    if (windowBefore === undefined) delete globalThis.window;
    else globalThis.window = windowBefore;
    Object.assign(live, original);
    registry.devices.length = oldSize;
    settings.demo = demo;
    ui.replay = replay;
  });
  settings.demo = false;
  ui.replay = null;
  Object.assign(live, createDataset("live"));
  Object.assign(live.connection, { known: true, connected: true });
  live.recommendation = {
    status: "ok", generatedAt: iso(0), horizonMinutes: 60, ahu: { running: true, nextStop: iso(60) },
    co2: { current: 460, at60: { baseline: 590 }, limit: 800 },
    occupancy: { measured: false, current: 1, forecast: [0, 60].map(m => ({ t: iso(m), n: 1 })) },
    assumptions: {
      basis: "forecast", volumeM3: 280, generationLpsPerPerson: 0.005, outdoorPpm: 430, plantCop: 4.5,
      existingLps: 90, maxLps: 300, floorAreaM2: 46.6, minPerPersonLps: 2.5, minPerAreaLps: 0.3,
      targetPpm: 750, limitPpm: 800,
    },
  };
  const field = value => ({ quality: { grade: "good" }, now: { t: iso(0), value },
    points: [{ t: iso(60), value, leadMinutes: 60, p80: [value, value] }] });
  const co2 = field(460);
  co2.history = [-50, -40, -30, -20, -10, 0].map(m => ({ t: iso(m), v: 460 }));
  co2.track = { 60: Array.from({ length: 64 }, (_, i) => ({
    t: iso((i - 63) * 30), actual: 460, predicted: 475,
  })) };
  live.forecast = { generatedAt: iso(0), targets: { co2, temperature: field(24), humidity: field(56), pm25: field(8) } };
  live.outdoor = { receivedAt: iso(-1), temperature: 30, humidity: 75 };
  const post = (seat, values, age = 0) => {
    const deviceId = "VS341-" + String(seat).padStart(2, "0");
    assert.ok(ingestTelemetry(live, { deviceId, values, receivedAt: new Date(now - age).toISOString() }));
  };
  const trial = () => policyProjection({ system: "mixed" }).scenarios.at(-1);
  return { live, post, ui, occupancyInfo, seatOccupancy, policyOccupancy, trial, advance: delta => { now += delta; } };
}

test("one recent seat or battery must not refresh old occupancy signals in the trial", async t => {
  const { post, occupancyInfo, policyOccupancy, seatOccupancy, trial, advance } = await setup(t);
  for (let i = 1; i <= 7; i++) {
    post(i, { occupancy: 1 }, 240 * minute);
    post(i, { battery: 90 });
  }
  post(8, { occupancy: 0 });
  post(9, { occupancy: 1 }, 15 * minute);
  post(10, { occupancy: 1 }, 15 * minute + 1);
  assert.equal(occupancyInfo().count, 9);
  assert.equal(seatOccupancy("VS341-01"), true);
  assert.deepEqual(policyOccupancy(), { count: 1, seats: 2, totalSeats: 10, measured: true, at: Date.now() });
  const before = trial();
  assert.equal(before.projection.seatFloor, 1);
  assert.ok(!before.holds.includes("occupancyConflict"));
  for (let i = 1; i <= 7; i++) post(i, { occupancy: 1 });
  const after = trial();
  assert.equal(after.projection.seatFloor, 8);
  assert.deepEqual(after.path.slice(0, 3).map(p => p.stressN), [1, 1, 8]);
  assert.ok(after.holds.includes("occupancyConflict"));
  // Same wall-clock minute and same latest seat timestamp. Expiring one
  // member must still invalidate the projection cache.
  advance(1);
  assert.equal(trial().projection.seatFloor, 7);
  assert.equal(occupancyInfo().count, 9);
});

test("faults, future or conflicting states, unbound devices, replay and disconnect do not enter a trial", async t => {
  const { live, post, ui, policyOccupancy, trial } = await setup(t);
  post(1, { occupancy: 1 }, -1);
  post(2, { occupancy: 2 });
  post(3, { occupancy: 1 });
  live.faults.add("VS341-03");
  post(4, { occupancy: 0 });
  post(4, { occupancy: 1 });
  post(5, { occupancy: 1 });
  live.offline = new Set(["VS341-05"]);
  post(6, { battery: 95 });
  post(99, { occupancy: 1 });
  assert.equal(policyOccupancy(), null);
  assert.equal(trial().projection.seatFloor, 0);
  post(7, { occupancy: 1 });
  assert.deepEqual(policyOccupancy(), { count: 1, seats: 1, totalSeats: 10, measured: true, at: Date.now() });
  ui.replay = { t: anchor - 3 * minute };
  assert.equal(policyOccupancy(), null);
  ui.replay = null;
  live.connection.connected = false;
  assert.equal(policyOccupancy(), null);
});

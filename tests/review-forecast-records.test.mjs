import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { SLOT_MS as slot } from "../scripts/forecast/grid.mjs";
import { changesFor, modelStamp, partitionForecasts, readRelease, RETAIN_MS, seatingAt } from "../web/src/twin/data/forecast-records.js";
import { createSessionLog, sourceHash } from "../web/src/twin/data/forecast-ledger.js";

const hour = 6 * slot;
const start = Date.parse("2026-12-14T03:00:00Z");
const model = start - 14 * 24 * hour;
const iso = time => new Date(time).toISOString();
const source = "bridgeA";

function message(origin = start, base = 500, value = 525) {
  return {
    type: "forecast", generatedAt: iso(origin + 8000), model: { trainedAt: iso(model) },
    targets: { co2: {
      unit: "ppm", now: { t: iso(origin), value: base }, history: [{ t: iso(origin), v: base }],
      quality: { grade: "good", ageMinutes: 0 },
      points: [60, 180].map(leadMinutes => ({
        t: iso(origin + leadMinutes * 60000), leadMinutes, value, level: "boosted", p80: [value - 20, value + 20],
      })),
    } },
  };
}
const read = (m, received = Date.parse(m.generatedAt) + 1000, key = source) => readRelease(m, received, key);
const initial = () => changesFor(read(message()), []);
const query = (now, lead = 60) => ({ source, model, now, lead, target: "co2" });

function seats(t, count = 10, occupied = false) {
  return new Map(Array.from({ length: count }, (_, i) => [
    "VS341-" + String(i + 1).padStart(2, "0"),
    { trends: { occupancy: [{ time: t, value: i === 0 && occupied ? 1 : 0 }] } },
  ]));
}

test("live evidence requires a trained model, valid clocks, timezone, source and non-demo packet", () => {
  const m = message();
  assert.equal(modelStamp(m), model);
  assert.equal(modelStamp({ model: { trainedAt: "2026-02-31T03:00:00Z" } }), null);
  assert.equal(modelStamp({ model: { trainedAt: "2026-12-14T03:00:00" } }), null);
  assert.equal(modelStamp({ model: { trainedAt: "2026-12-14T11:00:00+08:00" } }), start);
  for (const extra of [
    { type: "recommendation" }, { model: null }, { model: { trainedAt: iso(start + slot) } },
    { generatedAt: "yesterday" }, { demo: true }, { kind: "demo" }, { outdoor: { source: "demo" } },
  ]) assert.equal(read({ ...m, ...extra }).error, "unsupported");
  assert.equal(read(m, start, "").error, "unsupported");
  assert.equal(read(m, start - 60000).error, "clock");
  assert.equal(read(m, start + 26 * 60000).error, "stale");
  assert.deepEqual(changesFor(read(m, start + hour), []), []);
});

test("exact measured origin, target time, units, lead and trustworthy forecast value are mandatory", () => {
  const [first, second] = initial();
  assert.deepEqual([first.lead, first.level, first.base, first.predicted, first.low, first.high], [60, "boosted", 500, 525, 505, 545]);
  assert.deepEqual([first.issued, first.received, first.origin, first.t, second.t], [start + 8000, start + 9000, start, start + hour, start + 3 * hour]);
  assert.equal(first.shadow, null);
  for (const change of [
    e => { e.now.t = iso(start - 1); }, e => { e.history = []; }, e => { e.unit = "ppb"; },
    e => { e.history.push({ t: iso(start), v: 511 }); }, e => { e.quality.grade = "none"; },
    e => { e.quality.completeness = 0.3; }, e => { e.quality.sensors = 0; },
    e => { e.quality.sensors = 7; e.quality.sensorsTotal = 5; },
    e => { e.quality.ageMinutes = 20; }, e => { e.points[0].t = iso(start + hour + slot); },
    e => { e.points[0].leadMinutes = 65; }, e => { e.points[0].value = Infinity; },
    e => { e.points[0].value = 10100; }, e => { e.points[0].level = "profile2"; },
    e => { e.points.push({ ...e.points[0], value: 526 }); }, e => { e.now.value = 502; },
  ]) {
    const m = message();
    change(m.targets.co2);
    assert.equal(read(m).records.some(r => r.lead === 60), false, change.toString());
  }
  const m = message();
  m.targets.co2.points[0].p80 = [550, 510];
  const [forecast] = read(m).records;
  assert.deepEqual([forecast.predicted, forecast.low, forecast.high], [525, null, null]);
});

test("an old origin and reconnect can leave less than a full observation slot before target", () => {
  const m = message();
  m.generatedAt = iso(start + 4 * slot + 8000);
  m.targets.co2.quality = { grade: "fair", ageMinutes: 40 };
  const packet = read(m, start + 5 * slot);
  assert.equal(packet.excluded.get("co2/60"), "late");
  assert.deepEqual(packet.records.map(r => r.lead), [180]);
  assert.equal(read(m, start + 5 * slot - 1).records.length, 2);
  m.targets.co2.history.push({ t: iso(start + 2 * slot), v: 498 });
  assert.equal(read(m).records.length, 0, "an origin cannot precede another reading already seen at issue");
});

test("a capped PM forecast stays verifiable against the original unbounded reading", () => {
  const m = message(start, 589, 500);
  m.targets.pm25 = { ...m.targets.co2, unit: "µg/m³" };
  delete m.targets.co2;
  const [p] = changesFor(read(m), []);
  assert.deepEqual([p.target, p.base, p.predicted, p.shadow], ["pm25", 589, 500, null]);
});

test("pair only exact target readings from the same source, version and metric", () => {
  const [one, three] = initial();
  const next = message(one.t, 530);
  const different = structuredClone(next);
  different.model.trainedAt = iso(model - slot);
  const missing = structuredClone(next);
  missing.targets.co2.history = [{ t: iso(one.t - slot), v: 530 }];
  missing.targets.co2.track = { 60: [{ t: iso(one.t), predicted: 525, actual: 530 }] };
  missing.targets.co2.typical = [{ t: iso(one.t), v: 530 }];
  const conflict = structuredClone(next);
  conflict.targets.co2.history.push({ t: iso(one.t), v: 540 });
  const wrong = structuredClone(next);
  wrong.targets.temperature = { ...wrong.targets.co2, unit: "°C" };
  delete wrong.targets.co2;
  const future = message(one.t - slot);
  future.targets.co2.history.push({ t: iso(one.t), v: 530 });
  for (const p of [read(next, one.t + 9000, "bridgeB"), read(different), read(missing), read(conflict), read(wrong), read(future)]) {
    assert.equal(changesFor(p, [one, three]).some(row => row.actual != null), false);
  }
  const result = changesFor(read(next), [one, three], seats(one.t, 8, true)).filter(row => row.actual != null);
  assert.deepEqual(result, [{ ...one, actual: 530, outcomeIssued: one.t + 8000, observed: one.t + 9000, occupied: true }]);
  assert.equal(one.actual, null, "never mutate the original release in memory");
});

test("a second tab, refresh or revised actual cannot rewrite a release or outcome", () => {
  const ledger = createSessionLog();
  assert.equal(ledger.update(read(message())), 2);
  assert.equal(ledger.update(read(message(start, 503, 550))), 0);
  const t = start + hour;
  ledger.update(read(message(t, 530)), seats(t, 10, false));
  ledger.update(read(message(t, 540), t + slot), seats(t, 10, true));
  const [first] = ledger.read(query(t + slot));
  assert.deepEqual([first.base, first.predicted, first.actual, first.observed, first.occupied], [500, 525, 530, t + 9000, false]);
  assert.equal(ledger.read(query(t + slot, 180))[0].actual, null);
  assert.deepEqual(ledger.read({ ...query(t + slot), source: "bridgeB" }), []);
  assert.deepEqual(ledger.read({ ...query(t + slot), model: model - slot }), []);
  assert.doesNotMatch(JSON.stringify(first), /VS341|trends|device|calendar|account|token/);
});

test("one-hour issues freeze their own adjustment before any outcome carried by the same message", () => {
  const ledger = createSessionLog();
  for (let i = 0; i <= 14; i++) ledger.update(read(message(start + i * slot, 500, 520)));
  const rows = ledger.read(query(start + 15 * slot));
  assert.equal(rows.length, 15);
  // At issue 13 the eighth outcome has just arrived, so only seven are
  // already known. At issue 14 it has become eligible.
  assert.equal(rows[13].shadow, null);
  const frozen = rows[14].shadow;
  assert.equal(frozen.n, 8);
  assert.equal(frozen.latest, start + 13 * slot + 9000);
  assert.equal(frozen.value, 500);
  assert.equal(rows[14].actual, null);
  ledger.update(read(message(rows[14].t, 870, 900)));
  const resolved = ledger.read(query(rows[14].t + slot))[14];
  assert.equal(resolved.actual, 870);
  assert.deepEqual(resolved.shadow, frozen);
});

test("reopening can fill an outcome through the last closed 12-hour history window only", () => {
  const [one] = initial();
  const messages = [one.t + 12 * hour, one.t + 12 * hour + slot];
  for (const time of messages) {
    const m = message(time);
    m.targets.co2.history.unshift({ t: iso(one.t), v: 502 });
    const pair = changesFor(read(m), [one]).find(r => r.t === one.t);
    if (time === messages[0]) assert.equal(pair.actual, 502);
    else assert.equal(pair, undefined);
  }
  const d = t => partitionForecasts([one], t);
  assert.deepEqual(d(one.received - 1).pending, []);
  assert.deepEqual(d(one.received).pending, [one]);
  assert.deepEqual(d(one.t).waiting, [one]);
  assert.deepEqual(d(messages[1] - 1).waiting, [one]);
  assert.deepEqual(d(messages[1]).missed, [one]);
  assert.deepEqual(d(one.t + RETAIN_MS + 1).missed, []);
  const pair = { ...one, actual: 502, observed: one.t + 8000 };
  assert.equal(partitionForecasts([pair], one.t).paired.length, 0);
  assert.equal(partitionForecasts([pair], pair.observed).paired.length, 1);
});

test("a seat state uses only earlier reports, handles conflicts, and keeps unknown distinct from empty", () => {
  assert.equal(seatingAt(null, start), null);
  assert.equal(seatingAt(seats(start, 7, true), start), null);
  assert.equal(seatingAt(seats(start, 8, true), start), true);
  assert.equal(seatingAt(seats(start, 9, false), start), null);
  assert.equal(seatingAt(seats(start, 10, false), start), false);
  assert.equal(seatingAt(seats(start - 6 * hour, 10, true), start), true);
  assert.equal(seatingAt(seats(start - 6 * hour - 1, 10, true), start), null);
  assert.equal(seatingAt(seats(start + 1, 10, false), start), null);
  const snapshots = seats(start, 10, false);
  const events = snapshots.get("VS341-01").trends.occupancy;
  events.push({ time: start + 1, value: 1 }, { time: start - 1, value: 1 });
  assert.equal(seatingAt(snapshots, start), false);
  events.push({ time: start, value: 1 });
  assert.equal(seatingAt(snapshots, start), null);
});

test("bridge scoping never stores raw connection URLs, even with a path or query", async () => {
  const a = "wss://sensor.example/a?room=test";
  const digest = url => sourceHash(url, webcrypto.subtle);
  const key = await digest(a);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(key, await digest(a));
  assert.notEqual(key, await digest(a.replace("/a?", "/b?")));
  assert.notEqual(key, await digest(a + "2"));
  assert.equal(await digest("https://sensor.example/"), null);
  assert.equal(await sourceHash(a, null), null);
});

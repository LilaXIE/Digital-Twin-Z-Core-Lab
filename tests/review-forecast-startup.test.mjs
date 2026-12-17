import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { InfluxDB, RequestTimedOutError } from "@influxdata/influxdb-client";
import { dateKeyOf, dayStartMs, fetchForecastDays, GRID_MS } from "../scripts/forecast/fetch-history.mjs";
import { ForecastService, loadForecastModel } from "../scripts/forecast/service.mjs";
import { at, coldRun, day, parseQuery, transport } from "./fixtures/forecast-startup.mjs";

const iso = t => new Date(t).toISOString();
const serviceFor = (fixture, options) => new ForecastService({ model: { profiles: {}, targets: {} }, ...fixture, ...options });

test("16-day cold read issues eight requests, keeps two in flight and matches the entire serial forecast", async () => {
  const model = await loadForecastModel();
  const serial = await coldRun(model, true, 1), batch = await coldRun(model, false, 1);
  const old = serial.fixture.stats, now = batch.fixture.stats;
  assert.equal(old.calls.length, 32);
  assert.equal(now.calls.length, 8);
  assert.equal(now.weather, 2);
  assert.ok(now.overlap && !old.overlap);
  assert.equal(now.peak, 2);
  assert.equal(old.peak, 2);
  assert.equal(now.retained, 0);
  assert.ok(old.retained > 0);
  const means = now.calls.filter(x => !x.counts);
  assert.equal(means[0].from, dayStartMs("2026-11-30"));
  assert.equal(means.at(-1).to, Math.floor(at / GRID_MS) * GRID_MS);
  for (let i = 0; i < means.length; i++) {
    assert.ok(means[i].to - means[i].from <= 4 * day);
    if (i) assert.equal(means[i].from, means[i - 1].to);
  }
  assert.equal(batch.service.days.size, 16);
  assert.deepEqual(batch.service.dataset(), serial.service.dataset());
  assert.deepEqual(batch.result, serial.result);
  assert.equal(batch.result.targets.co2.quality.grade, "good");
  assert.ok(batch.result.targets.co2.track[60].length > 100);
  assert.ok(batch.result.seatWindows.some(([, value]) => value !== null));
  assert.ok(batch.result.targets.co2.history.every(p => Date.parse(p.t) <= at));
  const next = await batch.service.tick();
  assert.deepEqual(next, batch.result);
  assert.equal(now.calls.length, 10, "a warm update re-reads only today's two streams");
  assert.equal(now.weather, 2);
});

test("real Influx decoder streams annotated CSV across HKT midnight and retains no raw result rows", async () => {
  const calls = [];
  const client = new InfluxDB({ url: "http://127.0.0.1:1", transport: {
    send(_path, body, _options, observer) {
      const spec = parseQuery(JSON.parse(body).query);
      calls.push(spec);
      const csv = [
        "#datatype,string,long,dateTime:RFC3339,double,string,string",
        "#group,false,false,false,false,true,true",
        "#default,_result,,,,,",
        ",result,table,_time,_value,_measurement,_field",
        ...(spec.counts ? [",,0,2026-12-14T16:00:00.000Z,1,vs341_01,occupancy"] : [
          ",,0,2026-12-14T16:10:00.000Z,470.2517,am103_05,co2_ppm",
          ",,0,2026-12-14T16:00:00.000Z,459.1,am103_05,co2_ppm",
          ",,1,2026-12-14T16:00:00.000Z,0,vs341_01,occupancy",
        ]), "",
      ].join("\n");
      for (let i = 0; i < csv.length; i += 17) observer.next(Buffer.from(csv.slice(i, i + 17)));
      observer.complete();
    },
  } }).getQueryApi("local");
  const api = { async collectRows(...args) {
    const rows = await client.collectRows(...args);
    assert.deepEqual(rows, []);
    return rows;
  } };
  const [prev, today] = await fetchForecastDays(api, "unit", "2026-12-14", 2, at);
  assert.equal(calls.length, 2);
  assert.equal(prev.series["AM103_05.co2_ppm"][143], 459.1);
  assert.equal(today.series["AM103_05.co2_ppm"][0], 470.252);
  assert.equal(prev.series["VS341_01.occupancy"][143], 0);
  assert.equal(prev.series["VS341_01.occupancy#n"][143], 1);
  assert.equal(today.series["VS341_01.occupancy"], undefined);
});

test("gaps, nulls, open windows, off-grid and invalid rows never become a zero or nearest neighbour", async () => {
  const midnight = dayStartMs(dateKeyOf(at));
  const stamp = Math.floor(at / GRID_MS) * GRID_MS;
  const make = (t, value) => ({ _measurement: "am103_05", _field: "co2_ppm", _time: iso(t), _value: value });
  const api = { async collectRows(query) {
    const { counts, to } = parseQuery(query);
    assert.equal(to, stamp);
    return counts ? [] : [
      make(midnight, 444), make(midnight + GRID_MS, null), make(midnight + 2 * GRID_MS, " "),
      make(midnight + 3 * GRID_MS - 1, 888), make(midnight + 4 * GRID_MS, "not numeric"),
      make(midnight + 5 * GRID_MS, 0), make(stamp, "442.1235"), make(stamp + GRID_MS, 3000), null,
    ];
  } };
  const [d] = await fetchForecastDays(api, "unit", dateKeyOf(at), 1, at);
  const y = d.series["AM103_05.co2_ppm"];
  assert.equal(y.length, 144);
  assert.deepEqual(y.filter(Number.isFinite), [0, 442.124]);
  assert.throws(() => fetchForecastDays(api, "unit", dateKeyOf(at), 5, at), RangeError);
  const [newDay] = await fetchForecastDays(api, "unit", dateKeyOf(at), 1, midnight);
  assert.deepEqual(newDay.series, {}, "no request for an empty day");
});

test("drain both streams before narrowing a timed-out request, avoid duplicate publishing across callers", async () => {
  let unblock;
  const held = new Promise(resolve => { unblock = resolve; });
  const fixture = transport({ empty: true, before(spec, id) {
    if (id === 2) return held;
    if (spec.to - spec.from > 2 * day) throw new RequestTimedOutError();
  } });
  const svc = serviceFor(fixture);
  let reports = 0;
  svc.onForecast(() => reports++);
  const work = svc.tick();
  assert.equal(svc.tick(), work);
  await nextTurn();
  assert.equal(fixture.stats.calls.length, 2);
  assert.equal(svc.days.size, 0);
  assert.equal(svc.latest, null);
  unblock();
  await work;
  assert.equal(svc.batchDays, 2);
  assert.equal(fixture.stats.calls.length, 18);
  assert.equal(fixture.stats.peak, 2);
  assert.equal(svc.days.size, 16);
  assert.equal(reports, 1);
});

test("rate limiting leaves the prior packet untouched, preserves successful batches and permits a later retry", async () => {
  const fixture = transport({ empty: true, before(_spec, id) {
    if (id === 4) throw Object.assign(new Error("throttled"), { statusCode: 429 });
  } });
  const svc = serviceFor(fixture);
  const previous = svc.latest = { type: "forecast", generatedAt: iso(at - GRID_MS) };
  let reports = 0;
  svc.onForecast(() => reports++);
  await assert.rejects(svc.tick(), /throttled/);
  assert.equal(reports, 0);
  assert.equal(svc.latest, previous);
  assert.equal(svc.days.size, 4);
  assert.equal(fixture.stats.calls.length, 4);
  await svc.tick();
  assert.equal(svc.days.size, 16);
  assert.equal(reports, 1);
  assert.equal(fixture.stats.calls.length, 10);
  assert.equal(fixture.stats.calls[4].from, fixture.stats.calls[3].from);
  assert.equal(fixture.stats.weather, 2);
});

test("a concurrent timeout cannot hide a throttle response or cause a retry storm", async () => {
  const fixture = transport({ empty: true, before({ counts }) {
    if (counts) throw Object.assign(new Error("throttled"), { statusCode: 429 });
    throw new RequestTimedOutError();
  } });
  const svc = serviceFor(fixture);
  await assert.rejects(svc.tick(), /throttled/);
  assert.equal(fixture.stats.calls.length, 2);
  assert.equal(svc.days.size, 0);
  assert.equal(svc.latest, null);
});

test("split cache gaps do not force reloading complete days between them", async () => {
  const fixture = transport({ empty: true });
  const svc = serviceFor(fixture);
  await svc.refreshData();
  const start = dayStartMs(svc.firstDay());
  for (const i of [1, 2, 6]) svc.days.delete(dateKeyOf(start + i * day));
  fixture.stats.calls.length = 0;
  await svc.refreshData();
  assert.deepEqual(fixture.stats.calls.filter(x => !x.counts).map(x => [x.from, x.to]), [
    [start + day, start + 3 * day], [start + 6 * day, start + 7 * day],
    [start + 15 * day, Math.floor(at / GRID_MS) * GRID_MS],
  ]);
});

test("midnight rollover refreshes the newly closed window and honors the 30-minute late-report grace period", async () => {
  const midnight = dayStartMs("2026-12-15");
  let time = midnight - 1000;
  const fixture = transport({ empty: true, clock: () => time, before(_spec, id) {
    if (id === 8) time = midnight + GRID_MS + 5000;
  } });
  const svc = serviceFor(fixture);
  const message = await svc.tick();
  const calls = fixture.stats.calls;
  assert.equal(message.generatedAt, iso(time));
  assert.equal(calls.length, 10);
  assert.equal(calls.at(-1).from, midnight - day);
  assert.equal(calls.at(-1).to, midnight + GRID_MS);
  assert.equal(svc.days.size, 16);
  assert.equal(svc.days.has("2026-11-29"), false);
  assert.equal(svc.days.get("2026-12-14").complete, false);
  time = midnight + 3 * GRID_MS;
  await svc.tick();
  assert.equal(svc.days.get("2026-12-14").complete, false);
  time += 1;
  await svc.tick();
  assert.equal(svc.days.get("2026-12-14").complete, true);
  assert.equal(calls.at(-1).from, midnight - day);
  time += GRID_MS;
  await svc.tick();
  assert.equal(calls.at(-1).from, midnight);
});

test("a second elapsed observation window stops publication and a subsequent fresh tick recovers", async () => {
  let time = at;
  const fixture = transport({ empty: true, clock: () => time, before(_spec, id) {
    if (id === 8 || id === 10) time += GRID_MS;
  } });
  const svc = serviceFor(fixture);
  await assert.rejects(svc.tick(), /crossed another/);
  assert.equal(svc.latest, null);
  assert.equal(fixture.stats.calls.length, 10);
  const report = await svc.tick();
  assert.equal(report.generatedAt, iso(time));
  assert.equal(fixture.stats.calls.length, 12);
});

test("failed or empty weather does not delay a retry until cache expiration", async () => {
  const fixture = transport({ empty: true });
  const warnings = [];
  const service = serviceFor(fixture, {
    fetchImpl: async () => { throw new Error("no forecast"); },
    logger: { warn: message => warnings.push(message) },
  });
  assert.equal((await service.tick()).outdoor, null);
  assert.equal(warnings.length, 1);
  service.fetchImpl = async () => ({ ok: true, json: async () => ({
    hourly: { time: [null, at / 1000], temperature_2m: [12.5, null], pm2_5: [8, 9] },
  }) });
  assert.equal((await service.tick()).outdoor, null);
  assert.equal(warnings.length, 2);
  service.fetchImpl = fixture.fetchImpl;
  const recovered = await service.tick();
  assert.equal(recovered.outdoor.source, "open-meteo");
  assert.equal(recovered.outdoor.fetchedAt, iso(at));
});

import test from "node:test";
import assert from "node:assert/strict";
import { groundedAnswer, partitionPlan } from "../scripts/assistant.mjs";
import { sanitizeRequest } from "../web/src/shared/assistant-intent.js";
import { registry } from "../web/src/twin/data/devices.js";

// Synthetic, offline inputs. The clock is Monday 00:05 Hong Kong time.
const now = Date.UTC(2026, 11, 13, 16, 5);
const minute = 60000;
const iso = delta => new Date(now + delta * minute).toISOString();
const answer = async (request, ctx = {}, lang = "en") =>
  groundedAnswer([request], { connected: true, ...ctx }, lang, now);
const missing = result => {
  assert.match(result.text, /No matching records/);
  assert.deepEqual(result.sources, []);
};
const sample = (deviceId, minutes, values) => ({ deviceId, receivedAt: iso(-minutes), values });
const live = { mode: "live", metric: "co2" };
const history = { mode: "history", metric: "co2", from: iso(-60), to: iso(0) };

test("scoped requests cannot silently drop a sensor, history period, field, model or forecast lead", () => {
  const invalid = [
    { ...live, period: "today" }, { ...live, from: iso(-10) }, { ...live, lead: 30 },
    { ...live, method: "hybrid" }, { ...live, device: "<AM103-05>" }, { ...live, metric: "windSpeed" },
    { ...history, to: null }, { ...history, metric: "pm10" }, { ...history, period: "week" },
    { mode: "health", metric: "pm25" }, { mode: "health", device: "WS523-02" },
    { mode: "forecast", device: "AM103-05", metric: "co2", lead: 60 },
    { mode: "forecast", metric: "pm10" }, { mode: "method", metric: "activePower" },
    { mode: "outdoor", metric: "co2" }, { mode: "savings" }, { mode: "savings", period: "week", metric: "activePower" },
    { mode: "compare", method: "fixed", lead: 50 }, { mode: "room", metric: "windSpeed" },
    { mode: "energy", metric: "activePower" }, { mode: "particle", metric: "co2" },
  ];
  for (const request of invalid) assert.deepEqual(sanitizeRequest(request), { mode: "unsupported" });
  const mixed = partitionPlan([
    { mode: "accuracy", lead: 30, metric: "temperature", modelText: "untrusted" },
    { mode: "compare", method: "planned", extraPeople: 123 },
    { mode: "forecast", metric: "tvoc", lead: 60 }, { mode: "savings", period: "week" },
  ], true);
  assert.deepEqual(mixed.dashboard, [{ mode: "accuracy", metric: "temperature", lead: 30 }, { mode: "compare", method: "planned" }]);
  assert.deepEqual(mixed.evidence, [{ mode: "forecast", metric: "tvoc", lead: 60 }, { mode: "savings", period: "week" }]);
});

test("one vote per known probe, with field freshness, unit checks and no radio identifiers in text or sources", async () => {
  const radio = registry.devices.find(d => d.id === "AM103-08").devEui;
  const devices = () => [
    [sample("AM308_01", 0, { co2: 520 })],
    [sample("AM308-01", 0, { co2: 520 })], // alias
    [sample("AM103-05", 16, { co2: 950 }), sample("AM103-05", 0, { humidity: 70 })],
    [sample("AM103-06", 2, { co2: 1400 })],
    [sample("AM103-07", 2, { co2: 0 })],
    [{ ...sample("", 15, { co2: 540 }), devEui: radio }],
    [sample("AM103-99", 1, { co2: 720 })],
  ];
  const ctx = { devices, health: { sensors: { "AM103-06": { state: "suspect" } } } };
  const result = await answer(live, ctx);
  assert.match(result.text, /Recent sensor median 530 ppm \(2 devices\)/);
  assert.match(result.text, /950 ppm \(last recorded\)/);
  assert.match(result.text, /1400 ppm \(flagged, excluded from median\)/);
  assert.match(result.text, /AM103-08 · CO₂ 540 ppm/);
  assert.doesNotMatch(JSON.stringify(result), /AM103-99|AM103-07/);
  assert.ok(!JSON.stringify(result).includes(radio));
  const direct = await answer({ ...live, device: "am103_08" }, ctx);
  assert.doesNotMatch(direct.text, /median|AM308/);
  for (const state of [{ kind: "demo" }, { replay: true }]) missing(await answer(live, { ...ctx, ...state }));
  const bad = sample("AM308-01", 0, { pm25: 38, pm10: -1, humidity: 112, occupancy: 1 });
  bad.metrics = { pm25: { unit: "mg/m³" } };
  for (const metric of ["pm25", "pm10", "humidity", "occupancy"])
    missing(await answer({ ...live, metric }, { devices: () => [[bad]] }));
});

test("staggered socket measurements and tagged sample data retain their source", async () => {
  const request = { mode: "live", metric: "activePower" };
  const records = [
    [sample("WS523-01", 20, { activePower: 36 })],
    [sample("WS523-02", 31, { activePower: 37 })],
    [{ ...sample("WS523-03", 0, { activePower: 38 }), source: "demo" }],
  ];
  const { text } = await answer(request, { devices: () => records });
  assert.match(text, /36 W · 2026/);
  assert.match(text, /37 W \(last recorded\)/);
  assert.doesNotMatch(text, /WS523-03/);
  missing(await answer(history, { history: async () => ({ demo: true,
    sensors: { "AM308-01": { co2: [[now, 630]] } } }) }));
  missing(await answer({ mode: "savings", period: "today" }, {
    rec: { kind: "demo", generatedAt: iso(0), energy: { savedTodayKwhElectric: 5 } },
  }));
});

test("a conflicting, invalid or future packet cannot be interpreted as the current reading", async () => {
  const a = sample("AM103-06", 1, { co2: 521 });
  const b = sample("AM103-06", 1, { co2: 523 });
  const invalid = sample("AM103-06", 0, { co2: -3 });
  const future = sample("AM103-06", -1, { co2: 740 });
  for (const devices of [[[a, b, a]], [[a, invalid]], [[future]]]) missing(await answer(live, { devices: () => devices }));
  const result = await answer(live, { devices: () => [[b, future]] });
  assert.match(result.text, /523 ppm/);
  assert.doesNotMatch(result.text, /740/);
});

test("historical statistics use only unambiguous in-range bins and query a shared interval once", async () => {
  let calls = 0;
  const ctx = { history: async (from, to) => {
    calls++;
    assert.equal(from, now - 60 * minute);
    assert.equal(to, now);
    return {
      stepMinutes: 5,
      sensors: { AM103_05: {
        co2: [[now, 505], [now - 20 * minute, 499], [now - 20 * minute, 499], [now - 10 * minute, 900],
          [now - 10 * minute, 850], [now - 61 * minute, 1000], [now + 1, 1200], [now - minute, 0]],
      } },
      sockets: { "WS523-01": [[now - minute, 12], [now, -12]] },
    };
  } };
  const output = await groundedAnswer([history, { ...history, metric: "activePower" }], ctx, "en", now);
  assert.equal(calls, 1);
  assert.match(output.text, /mean 502 ppm · first → last 499 → 505 ppm \(2 bins\)/);
  assert.match(output.text, /mean 12 W/);
  assert.doesNotMatch(output.text, /850|900|1000|1200|-12 W/);
  for (const patch of [{ to: iso(0.1) }, { from: "2026-02-30T06:00:00Z", to: "2026-03-04T06:00:00Z" },
    { from: "2026-12-13T16:00" }, { device: "WS523-03" }]) missing(await answer({ ...history, ...patch }, ctx));
  assert.equal(calls, 1);
  const interrupted = new AbortController();
  await assert.rejects(groundedAnswer([history], { history: async () => interrupted.abort() }, "en", now, interrupted.signal),
    { name: "AbortError" });
});

function forecast() {
  const point = { t: iso(25), leadMinutes: 30, level: "ridge", value: 61, p80: [57, 64] };
  const entry = { now: { t: iso(-5), value: 58 }, unit: "%", quality: { grade: "good" },
    points: [point], history: [{ t: iso(-5), v: 58 }] };
  return { type: "forecast", generatedAt: iso(-4), model: { trainedAt: iso(-1440) }, targets: { humidity: entry } };
}
const askForecast = fc => answer({ mode: "forecast", metric: "humidity", lead: 30, explain: true }, { fc });

test("issued projections require the model cycle, measured origin, dimension, unique lead and plausible interval", async () => {
  const fc = forecast();
  const { text } = await askForecast(fc);
  assert.match(text, /61 % \(80% · 57–64 %\)/);
  assert.match(text, /30 min · .*ridge/);
  for (const mutate of [
    f => { f.generatedAt = iso(-6); }, f => { f.generatedAt = iso(1); },
    f => { f.model.trainedAt = iso(-2); }, f => { f.demo = true; },
    (_, e) => { e.unit = "ppm"; }, (_, e) => { delete e.unit; },
    (_, e) => { e.history = []; }, (_, e) => { e.history.push({ ...e.history[0], v: 55 }); },
    (_, e) => { e.points.push({ ...e.points[0] }); }, (_, e) => { e.now.value = 120; },
    (_, e) => { e.quality.grade = "unknown"; }, (_, e) => { e.points[0].value = 119; },
    (_, e) => { e.points[0].t = iso(26); }, (_, e) => { e.points[0].level = "not_a_model"; },
  ]) {
    const f = forecast();
    mutate(f, f.targets.humidity);
    missing(await askForecast(f));
  }
  fc.targets.humidity.points[0].p80 = [90, 30];
  fc.targets.humidity.quality.grade = "fair";
  const limited = await askForecast(fc);
  assert.match(limited.text, /Degraded inputs/);
  assert.doesNotMatch(limited.text, /80%|undefined|NaN/);
  delete fc.model;
  delete fc.targets.humidity.history;
  assert.match((await askForecast(fc)).text, /61 %/);
});

test("an already-open ten-minute outcome window cannot be described as a prospective forecast", async () => {
  const fc = forecast();
  fc.targets.humidity.points = [{ t: iso(5), leadMinutes: 10, level: "ridge", value: 62, p80: [60, 64] }];
  const { text } = await answer({ mode: "forecast", metric: "humidity", lead: 10 }, { fc });
  assert.match(text, /already started/);
  assert.doesNotMatch(text, /62 %/);
});

test("health and weather cannot replace a requested metric, promote old data or invent a station", async () => {
  const health = { at: iso(-1), sensors: {
    "AM308-01": { state: "suspect", at: now - 2 * minute, reasons: ["flatline", "private-message"] },
    "AM103-05": { state: "ok", at: now - 65 * minute },
  } };
  const { text } = await answer({ mode: "health" }, { health });
  assert.match(text, /AM308-01 · Needs review · Persistent equal values/);
  assert.match(text, /AM103-05 · Stale/);
  assert.doesNotMatch(text, /private-message/);
  missing(await answer({ mode: "health", metric: "pm25" }, { health }));
  for (const at of [iso(-30), iso(2), "bad"]) missing(await answer({ mode: "health" }, { health: { ...health, at } }));
  const request = { mode: "outdoor", metric: "temperature" };
  const outdoor = { source: "other", station: "private-station", receivedAt: iso(-30), temperature: 24.2 };
  const other = await answer(request, { outdoor });
  assert.match(other.text, /24.2 °C/);
  assert.doesNotMatch(JSON.stringify(other), /private-station|HKO|King's Park/);
  for (const receivedAt of [iso(-91), iso(2), "bad"])
    missing(await answer(request, { outdoor: { ...outdoor, receivedAt } }));
  const hko = await answer(request, { outdoor: { ...outdoor, source: "hko", station: "King's Park" } });
  assert.equal(hko.sources[0].label, "HKO · King's Park");
});

test("a recent recommendation from Sunday cannot become Monday's daily or weekly savings", async () => {
  const rec = { status: "ok", generatedAt: iso(-10), energy: { savedTodayKwhElectric: 3.2, savedWeekKwhElectric: 42 } };
  for (const period of ["today", "week"]) {
    const request = { mode: "savings", period };
    missing(await answer(request, { rec }));
    missing(await answer(request, { rec: { ...rec, generatedAt: iso(0), status: "no-data" } }));
    const current = await answer(request, { rec: { ...rec, generatedAt: iso(-5) } });
    assert.match(current.text, period === "today" ? /3.2 kWh/ : /42 kWh/);
    assert.match(current.text, /unverified/);
  }
});

test("default policy explanation checks the live PM probe and avoids causal claims about an untested minimum", async () => {
  const rec = {
    status: "ok", generatedAt: iso(0), horizonMinutes: 60, ahu: { running: true, nextStop: iso(60) },
    co2: { current: 500 }, occupancy: { forecast: [{ t: iso(0), n: 1 }, { t: iso(60), n: 1 }] },
    assumptions: { volumeM3: 280, generationLpsPerPerson: 0.005, outdoorPpm: 430, existingLps: 90,
      maxLps: 300, minPerAreaLps: 0.3, floorAreaM2: 46.6, minPerPersonLps: 2.5, limitPpm: 800, targetPpm: 750 },
  };
  const ctx = { rec, devices: () => [[sample("AM308-01", 1, { pm25: 501 })]] };
  const q = { mode: "policy", method: "hybrid", explain: true };
  const { text } = await answer(q, ctx);
  assert.match(text, /PM₂.₅ 501 µg\/m³/);
  assert.match(text, /First-block ventilation floor 16.48 L\/s/);
  assert.doesNotMatch(text, /Minimum flow fails/);
  assert.match((await answer(q, ctx, "zh-Hant")).text, /待核實/);
  assert.match((await answer(q, ctx, "zh")).text, /待核查/);
});

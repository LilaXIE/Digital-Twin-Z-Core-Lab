import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { setLang } from "../web/src/twin/i18n.js";
import { accuracyRows, forecastState, fanData } from "../web/src/twin/data/forecast-view.js";

globalThis.window = {
  location: { search: "?lang=zh&demo=0", protocol: "https:", hostname: "localhost" },
  matchMedia: () => new EventTarget(),
};
const { settings, on, ui, select } = await import("../web/src/twin/state.js");
const { openEvidence } = await import("../web/src/twin/ui/open-evidence.js");
const { live } = await import("../web/src/twin/data/store.js");
const { captureForecast, forecastLog, readForAnswer } = await import("../web/src/twin/data/forecast-capture.js");
const { auditSelector, backtestPanel, boundsNotice, issuedCsv, issuedPanel, issuedTrend, replayPanel } = await import("../web/src/twin/ui/forecast-audit.js");

const origin = Date.parse("2026-12-14T03:00:00Z");
const minute = 60000, hour = 60 * minute, slot = 10 * minute;
const iso = t => new Date(t).toISOString();
const model = origin - 20 * 24 * hour;
const initial = {
  source: "ws://host.example?fake=private", target: "co2", model, lead: 60, level: "boosted", grade: "good",
  origin, issued: origin + 6000, received: origin + 4 * minute, t: origin + hour, base: 460, predicted: 475,
  low: 455, high: 495, actual: null, observed: null, occupied: null, shadow: null,
};
const paired = { ...initial, actual: 468, outcomeIssued: initial.t + 6000, observed: initial.t + 7000, occupied: true };
const makeLog = (...rows) => ({ target: "co2", model, lead: 60, persistent: true, status: "ready", rows });
const now = paired.observed + minute;
const caption = html => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

function message(t = origin, value = 460) {
  return {
    type: "forecast", generatedAt: iso(t + 6000), model: { trainedAt: iso(model) },
    targets: { co2: {
      now: { t: iso(t), value }, quality: { grade: "good", ageMinutes: 0 },
      unit: "ppm", history: [{ t: iso(t), v: value }],
      points: [{ t: iso(t + hour), leadMinutes: 60, value: 475, level: "boosted", p80: [455, 495] }],
      backtest: [{ minutes: 60, samples: 200, chosen: "boosted",
        mae: { boosted: 5.4, persistence: 7.2 }, maeWork: 7.1, maeOff: 3.5, coverage: { 0.8: { held: 0.82 } } }],
    } },
  };
}

test("the issued trend and its axes cover only matched target times and preserve real gaps", () => {
  setLang("zh");
  const n=(i,extra={})=>({...paired,t:paired.t+i*slot,...extra});
  assert.equal(issuedTrend([n(0)],"co2"),null);
  const trend=issuedTrend([n(3),n(0),n(1),n(2,{actual:null}),n(-70),n(20,{target:"humidity"})],"co2");
  assert.equal(trend.count,3);
  assert.equal(trend.start,paired.t);
  assert.equal(trend.stop,n(3).t);
  for(const s of trend.series){
    assert.deepEqual(s.points.map(r=>r.t),[paired.t,n(1).t,n(3).t]);
    assert.equal(s.gapMs,slot);
  }
  assert.deepEqual(trend.series.map(s=>s.points[0].v),[460,475,468]);
  assert.match(issuedPanel(makeLog(paired,n(1),n(3)),"co2",now+hour,new Set(),trend),/issued-chart/);
  assert.doesNotMatch(issuedPanel(makeLog(initial),"co2",initial.received,new Set()),/issued-chart/);
});

test("all three languages distinguish pending, paired, temporary and historical data", () => {
  for (const [lang, words] of Object.entries({
    zh: ["已发预报", "尚无配对实测", "工位有占用", "校正", "历史天气", "刷新后丢失", "起点", "缺口"],
    "zh-Hant": ["已發預報", "尚無配對實測", "工位有佔用", "校正", "歷史天氣", "重新整理後會遺失", "起點", "缺口"],
    en: ["Issued", "No matched observations", "Occupied seats", "adjustments", "historical weather", "lost on reload", "starting value", "Latest gap"],
  })) {
    setLang(lang);
    const chooser = auditSelector("issued");
    assert.equal(chooser.match(/aria-pressed="true"/g).length, 1);
    assert.ok(chooser.includes(words[0]));
    const first = issuedPanel(makeLog(initial), "co2", initial.received, new Set());
    assert.ok(first.includes(words[1]));
    assert.match(first, /59\.9/);
    assert.match(first, /56\.0/);
    assert.doesNotMatch(first, /NaN|undefined|fake=private|host\.example|null|VS341/);
    assert.ok(!first.includes(words[2]), "no occupied accuracy before observations arrive");
    const second = { ...initial, origin: origin + 3 * slot, t: initial.t + 3 * slot };
    const html = issuedPanel(makeLog(paired, second), "co2", now, new Set(["issued-log"]));
    assert.ok(html.includes(words[2]));
    assert.ok(html.includes(words[3]));
    assert.ok(html.includes(words[7]));
    assert.match(html, /data-key="issued-log" open/);
    assert.match(html, /data-evidence-csv/);
    assert.match(caption(html), /8\.0 7\.0 100%/);
    assert.doesNotMatch(html, /NaN|undefined|host\.example|fake=private/);
    const [row] = accuracyRows(message(), "co2");
    const trained = backtestPanel(row, "co2", "2026-08-14", "2026-11-24");
    assert.ok(trained.includes(words[4]));
    assert.match(trained, /7\.1/);
    assert.match(trained, /3\.5/);
    assert.match(trained, /7\.2 ppm/);
    assert.match(trained, /82%/);
    const fallback = issuedPanel({ ...makeLog(initial), persistent: false }, "co2", initial.received, new Set());
    assert.ok(fallback.includes(words[5]));
    const warning = boundsNotice("pm25", { now: { value: 589 } });
    assert.ok(warning.includes(words[6]));
    assert.match(warning, /589 µg\/m³/);
    assert.match(warning, /0–500/);
    assert.match(warning, /AM308-01/);
    assert.doesNotMatch(warning, /data-forecast-inspect/);
    assert.match(boundsNotice("pm25", { now: { value: 589 } }, true), /data-forecast-inspect/);
    assert.doesNotMatch(boundsNotice("co2", { now: { value: 370 } }, true), /data-forecast-inspect/);
    assert.equal(boundsNotice("pm25", { now: { value: 500 } }), "");
  }
});

test("sensor inspection leaves full-screen AI before selecting and preserves an open diagnosis", t => {
  globalThis.history = { replaceState() {} };
  const actions = [];
  const stopView = on("view", ({ view }) => {
    if (ui.selection) select(null, { fromHash: true });
    actions.push(view);
  });
  const stopSelect = on("select", selection => actions.push(selection));
  t.after(() => {
    stopView();
    stopSelect();
    delete globalThis.history;
    ui.view = "home";
    ui.selection = null;
    settings.demo = false;
  });
  ui.view = "ai";
  settings.demo = true;
  assert.equal(openEvidence(), false);
  settings.demo = false;
  assert.equal(openEvidence("not-a-device"), false);
  assert.equal(openEvidence("AM103-05", "pm25"), false);
  assert.deepEqual(actions, []);
  assert.equal(openEvidence(), true);
  assert.deepEqual(actions, ["home", { kind: "sensor", id: "AM308-01", metric: "pm25", evidence: true }]);
  ui.view = "diagnostics";
  assert.equal(openEvidence("am103_06", "rh"), true);
  assert.equal(ui.view, "diagnostics");
  assert.deepEqual(ui.selection, { kind: "sensor", id: "AM103-06", metric: "humidity", evidence: true });
});

test("archived CSV identifies numeric metric names, keeps precise clocks and withholds unpaired values", () => {
  const data = issuedCsv(makeLog(paired), now);
  assert.equal(data.rows.length, 1);
  assert.equal(data.rows[0].length, data.header.length);
  const cell = key => data.rows[0][data.header.indexOf(key)];
  assert.equal(cell("metric"), "co2");
  assert.equal(cell("unit"), "ppm");
  assert.equal(cell("trained_utc"), iso(model));
  assert.equal(cell("issued_utc"), iso(initial.issued));
  assert.equal(cell("received_utc"), iso(initial.received));
  assert.equal(cell("outcome_issued_utc"), iso(paired.outcomeIssued));
  assert.equal(cell("outcome_seen_utc"), iso(paired.observed));
  assert.equal(cell("nominal_min"), 60);
  assert.equal(cell("issued_to_target_min"), 59.9);
  assert.equal(cell("received_to_target_min"), 56);
  assert.equal(cell("work_hours_hkt"), 1);
  assert.equal(cell("occupied_seat"), 1);
  assert.equal(cell("status"), "paired");
  assert.equal(cell("actual"), 468);
  assert.equal(cell("origin_outside_model"), 0);
  assert.equal(cell("inside80"), 1);
  assert.doesNotMatch(JSON.stringify(data), /host\.example|fake=private|VS341-/);
  const stale = issuedCsv(makeLog(paired), initial.t);
  assert.equal(stale.rows[0][data.header.indexOf("status")], "waiting");
  assert.equal(stale.rows[0][data.header.indexOf("actual")], null);
  assert.equal(stale.rows[0][data.header.indexOf("occupied_seat")], null);
  assert.equal(stale.rows[0][data.header.indexOf("inside80")], null);
  const pm = issuedCsv(makeLog({ ...paired, target: "pm25", level: "=HYPERLINK()", grade: "+data" }), now);
  assert.equal(pm.rows[0][0], "pm25");
  assert.doesNotMatch(JSON.stringify(pm), /HYPERLINK|\+data/);
});

test("historical clipping remains visible and coverage uses only verifiable issued bands", () => {
  const clipped = { ...paired, target: "pm25", base: 590, predicted: 500, low: 489, high: 500, actual: 610 };
  const inRange = { ...paired, target: "pm25", base: 490, predicted: 490, low: null, high: null, actual: 488,
    origin: origin + slot, t: paired.t + slot, issued: paired.issued + slot, received: paired.received + slot,
    outcomeIssued: paired.outcomeIssued + slot, observed: paired.observed + slot };
  const log = { ...makeLog(clipped, inRange), target: "pm25" };
  for (const [locale, copy] of [["zh", "1 条起点超出"], ["zh-Hant", "1 條起點超出"], ["en", "1 matched forecast started"]]) {
    setLang(locale);
    const text = caption(issuedPanel(log, "pm25", now + slot, new Set()));
    assert.ok(text.includes(copy));
    assert.ok(text.includes("0% (n=1)"));
  }
  const { header, rows } = issuedCsv(log, now + slot);
  assert.deepEqual(rows.map(r => r[header.indexOf("origin_outside_model")]), [1, 0]);
  assert.deepEqual(rows.map(r => r[header.indexOf("inside80")]), [0, null]);
});

test("adjustment replay discloses the stronger comparator and never implies real issuance", () => {
  setLang("en");
  const samples = Array.from({ length: 36 }, (_, i) => ({
    t: origin + slot * i, actual: 500, predicted: 525,
  }));
  const html = replayPanel({}, "co2", 60, samples.at(-1).t, samples, new Set(["challenger"]));
  assert.match(html, /common pairs/);
  assert.match(html, /Replay uses historical weather/);
  assert.match(html, /Work hours/);
  assert.match(html, /800 ppm/);
  assert.match(html, /0 readings above/);
  assert.doesNotMatch(html, /data-evidence-csv|NaN|undefined/);
  const empty = replayPanel({}, "co2", 60, origin, [], new Set());
  assert.match(empty, /Collecting/);
});

test("future clocks, inverted ranges and future measurements do not render usable current evidence", () => {
  const m = message();
  const e = m.targets.co2;
  assert.equal(forecastState(m, origin - 2 * minute).stale, true);
  e.history.push({ t: iso(origin + slot), v: 999 });
  e.points[0].p80 = [505, 455];
  const chart = fanData(m, "co2");
  assert.equal(chart.measured.length, 1);
  assert.equal(chart.forecast[0].bands[1], null);
});

test("capture without persistent storage isolates demo, tolerates reordered callbacks and settles once", async t => {
  let clock = initial.received;
  t.mock.method(Date, "now", () => clock);
  const first = message();
  live.forecast = first;
  settings.demo = true;
  assert.equal(captureForecast(first, clock), undefined);
  assert.equal(forecastLog(first, "co2", 60).status, "demo");
  settings.demo = false;
  assert.equal(forecastLog(first, "co2", 60).status, "registering");
  await captureForecast(first, clock);
  const selected = forecastLog(first, "co2", 60);
  assert.equal(selected.status, "loading");
  await nextTurn();
  assert.equal(selected.status, "ready");
  assert.equal(selected.persistent, false);
  assert.equal(selected.rows.length, 1);
  assert.equal(selected.rows[0].actual, null);

  const next = message(initial.t, 468);
  live.forecast = next;
  clock = now;
  await captureForecast(next, clock);
  await captureForecast(first, initial.received);
  const read = forecastLog(next, "co2", 60);
  await nextTurn();
  assert.equal(read.status, "ready");
  assert.equal(read.rows.length, 2);
  assert.equal(read.rows[0].actual, 468);
  assert.equal(read.rows[0].observed, clock);
  assert.equal(read.rows[0].received, initial.received);
  assert.equal(read.rows[1].actual, null);
  const otherHorizon = forecastLog(next, "co2", 180);
  await nextTurn();
  assert.deepEqual(otherHorizon.rows, []);
  assert.equal(otherHorizon.excluded, "missing");
  assert.equal(captureForecast({ ...next, demo: true }, clock), undefined);
  assert.equal(forecastLog({ ...next, outdoor: { source: "demo" } }, "co2", 60).status, "demo");
});

test("read-only answers wait for deferred live capture without writing, selecting or emitting", async t => {
  const stamp = origin + 10 * 24 * hour;
  const start = message(stamp), end = message(stamp + hour, 464);
  start.model.trainedAt = end.model.trainedAt = iso(stamp - hour);
  let clock = stamp + minute;
  t.mock.method(Date, "now", () => clock);
  const before = live.forecast, demo = settings.demo;
  let renders = 0;
  const stop = on("forecast-audit", () => renders++);
  t.after(() => { stop(); live.forecast = before; settings.demo = demo; });
  settings.demo = false;
  live.forecast = start;
  // Ask before the bridge idle callback. That callback alone can archive.
  const answer = readForAnswer(start, "co2", 60);
  await nextTurn();
  assert.equal(renders, 0);
  await captureForecast(start, stamp + 36000);
  const initialLog = await answer;
  assert.equal(initialLog.status, "ready");
  assert.equal(initialLog.rows.length, 1);
  assert.equal(initialLog.rows[0].received, stamp + 36000);
  assert.equal(renders, 1);
  assert.ok(!("source" in initialLog.rows[0]));
  initialLog.rows[0].base = 900;
  clock += hour;
  live.forecast = end;
  const writing = captureForecast(end, clock);
  const reading = readForAnswer(end, "co2", 60);
  await writing;
  const second = await reading;
  assert.equal(second.model, stamp - hour);
  assert.equal(second.persistent, false);
  assert.equal(second.rows[0].actual, 464);
  assert.equal(second.rows[0].base, 460);
  assert.equal(second.rows.length, 2);
  assert.equal(renders, 2);
  const selected = forecastLog(end, "co2", 60);
  await nextTurn();
  const count = renders;
  const different = await readForAnswer(end, "temperature", 180);
  assert.deepEqual(different.rows, []);
  assert.equal(different.excluded, "missing");
  assert.equal(forecastLog(end, "co2", 60), selected);
  assert.equal(renders, count);
  assert.equal((await readForAnswer(start, "co2", 60)).status, "registering");
  assert.equal((await readForAnswer(end, "co2", 120)).status, "unsupported");
  assert.equal((await readForAnswer(end, "fake", 60)).status, "unsupported");
  assert.equal((await readForAnswer({ ...end, demo: true }, "co2", 60)).status, "demo");
  const interrupted = readForAnswer(end, "co2", 60);
  settings.demo = true;
  assert.equal((await interrupted).status, "demo");
  assert.equal((await readForAnswer(end, "co2", 60)).rows.length, 0);
});

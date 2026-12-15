import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { pick, setLang } from "../web/src/twin/i18n.js";

const now = Date.UTC(2026, 11, 11, 5), minute = 60000;
const iso = ago => new Date(now - ago * minute).toISOString();
class Element extends EventTarget {
  dataset = {};
  children = new Map();
  classList = { toggle() {} };
  innerHTML = "";
  hidden = true;
  querySelector(key) {
    if (!this.children.has(key)) this.children.set(key, Object.assign(new Element(), { parentElement: this }));
    return this.children.get(key);
  }
  querySelectorAll() { return []; }
  append() {}
  part(name) { return this.querySelector(`[data-part="${name}"]`); }
}

// Load the real views, data store and aggregates. Capture the chart specifications
// in memory and isolate the renderer, downloads and external services.
test("operational data sources stay distinct across views", {
  skip: typeof nodeModule.registerHooks !== "function" && "Requires synchronous Node module hooks",
}, async t => {
  const body = new Element();
  const byId = id => body.querySelector("#" + id);
  globalThis.document = {
    body, getElementById: byId, createElement: () => new Element(), querySelector: k => body.querySelector(k),
  };
  globalThis.window = { location: { search: "?lang=zh&demo=0" }, matchMedia: () => new EventTarget() };
  globalThis.history = { replaceState() {} };
  globalThis.cancelAnimationFrame = () => {};
  const mocks = {
    "./charts/timeline.js": `export const lineChart=(el,spec)=>el.spec=spec, miniChart=null,
      cssVar=k=>k,legend=series=>series.map(s=>s.label).join(" | ");`,
    "./charts/fan.js": "export const fanChart=(el,spec)=>el.spec=spec",
    "./ventilation-methods.js": `export const bindMethods=null, renderMethods=null, methodPicker=null,
      methodsText=()=>({accuracyDetails:"Scores",chartDetails:"Info"}),
      selectedScenario=()=>({name:"Scenario",row:{duration:60,peak:713,above:0,path:[]}});`,
    "./export.js": "export const exportSavingsCsv=null,printWeeklyReport=null,shareUrl=null,showQr=null;",
    "./panel.js": "export const updateViewInset=null",
    "./savings-evidence.js": "export const savingsEvidence=null",
    "./alarms.js": "export const toggleAlarmPopover=null",
    "./today.js": "export const feedbackHtml=null,todayHtml=null",
    "../scene/daylight.js": "export const daylightState=null",
    "../scene/index.js": "export const sceneState={},focusDevice=null,focusItem=null,selectOutline=null,detailsFor=null,itemByKey=null",
    "../scene/markers.js": "export const markerFor=null",
    "../scene/intro.js": "export const planOutline=null",
    "../scene/viewer.js": "export const camera=null,getControls=null,flyTo=null",
    "../config/assets.json": "export default {}",
  };
  const hooks = nodeModule.registerHooks({
    resolve(id, ctx, next) {
      if (Object.hasOwn(mocks, id)) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mocks[id]) };
      return next(id, ctx);
    },
  });
  t.after(() => {
    hooks.deregister();
    for (const key of ["window", "document", "history", "cancelAnimationFrame"]) delete globalThis[key];
  });
  t.mock.method(Date, "now", () => now);
  const { live, registerProviders } = await import("../web/src/twin/data/store.js");
  const { ingestTelemetry } = await import("../web/src/twin/data/devices.js");
  const { renderSocketCard } = await import("../web/src/twin/ui/home-dock.js");
  const { renderForecastCards } = await import("../web/src/twin/ui/ai-page.js");
  const { initSensorSheet } = await import("../web/src/twin/ui/sensor-sheet.js");
  const { ui, select, emit } = await import("../web/src/twin/state.js");
  const { stopReplay, startReplay } = await import("../web/src/twin/data/replay.js");
  live.connection = { known: true, connected: true };
  live.control.readOnly = true;
  const ai = byId("ai-page"), accuracy = ai.part("accuracy"), forecast = ai.part("forecast");
  const entry = {
    unit: "ppm", quality: { grade: "good", ageMinutes: 5 }, points: [],
    live: [{ minutes: 60, samples: 19, mae: 6, held80: .81 }],
    backtest: [{ minutes: 60, samples: 207, chosen: "ridge", mae: { ridge: 12 } }],
    track: { 60: [4500, 90, 60, 30, -5].map(ago => ({ t: iso(ago), actual: 620, predicted: ago === 60 ? null : 630 })) },
  };
  live.forecast = { generatedAt: iso(0), model: { testWeeks: 4 }, targets: { co2: entry } };
  const visible = el => el.innerHTML.split("<details")[0];

  await t.test("seven-day replay, three-day matched samples and backtest fallback are labeled before expansion", () => {
    for (const [lang, replay, unavailable] of [
      ["zh", "7 天历史重算", "7 天评分不可用"], ["zh-Hant", "7 天歷史重算", "7 天評分不可用"],
      ["en", "7-day replay", "7-day score unavailable"],
    ]) {
      setLang(lang);
      entry.live[0].samples = 19;
      renderForecastCards();
      assert.ok(visible(accuracy).includes(replay));
      assert.match(visible(accuracy), /19 .*(?:样本|樣本|pairs)/);
      assert.match(visible(accuracy), /6\.0 ppm/);
      const chart = accuracy.part("track-chart").spec;
      assert.equal(chart.xMax - chart.xMin, 72 * 3600000);
      assert.equal(chart.series[0].points.length, 2);
      assert.equal(chart.series[1].points.length, 2);
      assert.equal(chart.series[1].gapMs, 30 * minute);
      assert.match(chart.series[1].label, /重算|replay/);
      entry.live[0].samples = 0;
      renderForecastCards();
      assert.ok(visible(accuracy).includes(unavailable));
      assert.match(visible(accuracy), /207 .*(?:样本|樣本|pairs)/);
      assert.match(visible(accuracy), /12\.0 ppm/);
    }
  });

  await t.test("a stale issue time stays visible and excludes the current policy overlay", () => {
    setLang("en");
    renderForecastCards();
    assert.equal(forecast.part("forecast-chart").spec.extra.length, 2);
    live.forecast.generatedAt = iso(26);
    renderForecastCards();
    assert.match(visible(forecast), /Forecast interrupted.*HKT/);
    assert.match(visible(accuracy), /Forecast interrupted.*HKT/);
    assert.equal(forecast.part("forecast-chart").spec.nowLabel, "Issued");
    assert.equal(forecast.part("forecast-chart").spec.extra.length, 1);
    assert.doesNotMatch(forecast.part("forecast-table").innerHTML, /Scenario/);
  });

  await t.test("latest demand requires four recent watts readings, independent of relay freshness", () => {
    setLang("zh");
    const card = byId("socket-card");
    const send = (i, values, age = 1) => ingestTelemetry(live, { deviceId: "WS523-0" + i, values, receivedAt: iso(age) });
    for (const i of [1,2,3]) send(i, { activePower: 30, socketStatus: 1 });
    renderSocketCard();
    assert.equal(card.part("total").textContent, "—");
    assert.match(card.part("missing").textContent, /WS523-04/);
    assert.match(card.part("count").textContent, /1 未知/);
    send(4, { activePower: 21 }, 55);
    send(4, { socketStatus: 0 });
    renderSocketCard();
    assert.equal(card.part("total").textContent, "—");
    assert.match(card.part("count").textContent, /3\/4/);
    send(4, { activePower: 21 });
    send(5, { activePower: 500, socketStatus: 1 });
    renderSocketCard();
    assert.equal(card.part("total").textContent, "0.111");
    assert.equal(card.part("missing").hidden, true);
    assert.match(card.part("count").textContent, /3\/4/);
    for (const i of [1,2,3,4]) send(i, { activePower: 0 }, 0);
    renderSocketCard();
    assert.equal(card.part("total").textContent, "0.000");
  });

  await t.test("device routes stop playback once, cancel late loads and handle the opposite transition", async () => {
    // Run the route handlers in isolation, without booting the app or scene.
    const source = readFileSync(new URL("../web/src/twin/app.js", import.meta.url), "utf8");
    const routes = source.slice(source.indexOf("function leaveReplayForDevice("), source.indexOf("function handleEscape("));
    const notices = [], noop = () => {};
    const { onView, onSelect } = runInNewContext(routes + "\n({onView, onSelect})", {
      ui, stopReplay, pick, toast: text => notices.push(text), document, select,
      closePopover: noop, showTheme: noop, analysis: null, sceneState: {}, $: () => ({}),
      openSelection: noop, updateSceneBindings: noop, refreshOcclusion: noop,
    });
    ui.replay = { t: now - minute };
    onSelect(null);
    onSelect({ kind: "ifc" });
    assert.ok(ui.replay);
    onView({ view: "devices", previous: "home" });
    onSelect({ kind: "sensor", id: "WS523-01" });
    assert.equal(ui.replay, null);
    assert.equal(notices.length, 1);
    ui.replay = { t: now - minute };
    onSelect({ kind: "sensor", id: "AM308-01" });
    assert.equal(ui.replay, null);
    assert.equal(notices.length, 2);
    let finish;
    registerProviders({ bridge: { requestRoomHistory: () => new Promise(resolve => { finish = resolve; }) } });
    const pending = startReplay();
    onView({ view: "devices", previous: "environment" });
    finish({ start: now - 3600000, stop: now, stepMinutes: 10 });
    assert.equal(await pending, false);
    assert.equal(notices.length, 2);
    initSensorSheet();
    ui.view = "devices";
    ui.selection = { kind: "sensor", id: "WS523-01" };
    ui.replay = { t: now - minute };
    emit("replay", { kind: "start" });
    assert.ok(ui.replay);
    assert.equal(ui.selection, null);
    assert.equal(ui.view, "home");
  });
});

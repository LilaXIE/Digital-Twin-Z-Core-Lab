import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { getLang, setLang } from "../web/src/twin/i18n.js";
import { ventilationScenarios } from "../web/src/twin/data/method-comparison.js";

const minute = 60000;
const origin = Date.parse("2026-12-15T05:50:00Z");
const at = seconds => new Date(origin + 1000 * seconds).toISOString();
const rec = {
  generatedAt: at(30), horizonMinutes: 60, ahu: { running: true, nextStop: at(1200) },
  co2: { current: 1200 }, occupancy: { forecast: [{ t: at(30), n: 0 }, { t: at(3630), n: 0 }] },
  assumptions: {
    volumeM3: 280, generationLpsPerPerson: 0.005, outdoorPpm: 430, existingLps: 300, maxLps: 300,
    minPerPersonLps: 2.5, minPerAreaLps: 0.3, floorAreaM2: 46.6, targetPpm: 750, limitPpm: 800,
  },
};
const entry = {
  unit: "ppm", quality: { grade: "good" }, now: { t: at(0), value: 1200 },
  points: [10, 20, 30].map(leadMinutes => ({ t: at(leadMinutes * 60), leadMinutes, value: 900, level: "ridge" })),
};

class Element extends EventTarget {
  parts = new Map();
  innerHTML = "";
  querySelector(key) {
    if (!this.parts.has(key)) this.parts.set(key, new Element());
    return this.parts.get(key);
  }
  querySelectorAll() { return []; }
  part(name) { return this.querySelector(`[data-part="${name}"]`); }
  append(child) { this.lastChild = child; }
}

test("policy overlays respect issue cycles and use the trial's physical clock", {
  skip: typeof nodeModule.registerHooks !== "function" && "Requires synchronous Node module hooks",
}, async ctx => {
  const mocks = {
    "./activity-state.js": "export const activityForIntent=null,explainActivity=null",
    "../state.js": "export const reducedMotion=null,ui=null,settings={},setView=null,on=null,emit=null",
    "../data/store.js": "export const provider=null,data=()=>document.dataset",
    "../data/derived.js": "export const recommendationState=()=>({rec:document.dataset.recommendation,valid:true,stale:false})",
    "../data/forecast-capture.js": "export const forecastLog=()=>null",
    "./open-evidence.js": "export const openEvidence=null",
    "./charts/timeline.js": "export const cssVar=x=>x,legend=ss=>ss.map(s=>s.label).join('|'),lineChart=(el,s)=>el.spec=s",
    "./charts/fan.js": "export const fanChart=(el,s)=>el.spec=s",
    "./export.js": "export const exportSavingsCsv=null,printWeeklyReport=null",
    "./sockets.js": "export const controlUnlocked=null,unlockControl=null",
    "./panel.js": "export const updateViewInset=null",
    "./ventilation-methods.js": "export const bindMethods=null,renderMethods=null,methodsText=()=>({chartDetails:'Details',accuracyDetails:'Accuracy'}),methodPicker=null,selectedScenario=()=>document.trial",
  };
  const hooks = nodeModule.registerHooks({
    resolve(id, options, next) {
      if (!Object.hasOwn(mocks, id)) return next(id, options);
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mocks[id]) };
    },
  });
  const original = getLang();
  ctx.after(() => { setLang(original); hooks.deregister(); delete globalThis.document; });
  ctx.mock.method(Date, "now", () => origin + 11 * minute);
  const dataset = {
    kind: "live", connection: { connected: true }, recommendation: rec,
    forecast: { generatedAt: at(6), targets: { co2: entry } },
  };
  const body = new Element(), card = body.part("forecast");
  const trial = { name: "Test trial", row: ventilationScenarios(rec)[0] };
  globalThis.document = { dataset, trial, getElementById: () => body, createElement: () => new Element() };
  const { renderForecastCards } = await import("../web/src/twin/ui/ai-page.js");
  const table = () => card.part("forecast-table").innerHTML;
  const chart = () => card.part("forecast-chart").spec;
  const column = () => [...table().matchAll(/<td>([^<]*)<\/td><\/tr>/g)].map(m => m[1]);
  setLang("en");

  await ctx.test("closed-form decay at 9.5 minutes, exact half-minute stop, no extrapolation", () => {
    renderForecastCards();
    // Independent reference at the exact timestamp. A nearest-minute lookup
    // or linear interpolation of this curve gives a different rounded value.
    const decayed = seconds => (430 + 770 * Math.exp(-0.3 * seconds / 280)).toFixed(1);
    assert.deepEqual(column(), [decayed(570), decayed(1170), "—"]);
    assert.equal(chart().extra[0].points[0].t, origin + 30000);
    assert.match(card.querySelector('[data-key="points"]').lastChild.textContent, /instantaneous/);
    const path = trial.row.path;
    trial.row.path = path.filter((_, i) => i !== 9);
    renderForecastCards();
    assert.deepEqual(column(), ["—", decayed(1170), "—"]);
    trial.row.path = path;
  });

  await ctx.test("opening a meeting keeps site forecasts independent of the selected live policy", () => {
    trial.planning = true;
    renderForecastCards();
    assert.doesNotMatch(table(), /Test trial/);
    assert.equal(chart().extra.some(s=>s.label.includes("Test trial")),false);
    assert.ok(chart().forecast.points.length);
    trial.planning = false;
    renderForecastCards();
    assert.match(table(), /Test trial/);
  });

  await ctx.test("a fresh next-cycle forecast cannot absorb a previous-cycle trial", () => {
    const original = dataset.forecast;
    dataset.forecast = { generatedAt: at(606), targets: { co2: { ...entry, now: { ...entry.now, t: at(600) } } } };
    renderForecastCards();
    assert.equal(chart().extra.length, 1);
    assert.doesNotMatch(table(), /Test trial/);
    assert.match(card.querySelector('[data-key="quality"]').lastChild.textContent, /withheld/);
    dataset.forecast = original;
    dataset.recommendation = { ...rec, generatedAt: at(630) };
    renderForecastCards();
    assert.doesNotMatch(table(), /Test trial/);
    dataset.recommendation = rec;
  });

  await ctx.test("out-of-range PM remains available only as labelled raw evidence", () => {
    dataset.forecast.targets = { pm25: {
      ...entry, unit: "µg/m³", now: { t: at(0), value: 589 },
      points: [{ t: at(600), value: 500, leadMinutes: 10, level: "ridge" }],
    } };
    for (const [lang, warning] of [["zh", "起点超出模型范围"], ["zh-Hant", "起點超出模型範圍"], ["en", "input out of range"]]) {
      setLang(lang);
      renderForecastCards();
      assert.ok(card.innerHTML.includes(warning));
      assert.match(table(), /500/);
      assert.equal(chart().forecast.points.length, 0);
      assert.equal(chart().extra.length, 0);
    }
  });
});

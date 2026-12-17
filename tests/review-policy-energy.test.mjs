import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { energyPeriods } from "../web/src/twin/data/policy-energy.js";
import { climateInputs } from "../web/src/twin/data/policy-climate.js";
import { intervalSavings } from "../scripts/strategy/energy.mjs";
import { getLang, setLang, t } from "../web/src/twin/i18n.js";

const monday = "2026-12-14T00:00:00+08:00";
const tuesday = Date.parse("2026-12-15T00:00:00+08:00");
const minute = 60000;
const iso = ms => new Date(ms).toISOString();
const rec = (generatedAt, extra = {}) => ({ status: "ok", generatedAt, energy: {
  savedTodayKwhElectric: 12.34, savedWeekKwhElectric: 56.78, ...extra,
} });
const empty = { today: false, week: false, asOf: null, since: null };

test("calendar labels use Hong Kong midnight and Monday, independently of the viewer's time zone", () => {
  const at = tuesday - minute;
  const issued = rec(iso(at), { weekStart: monday, coveredSince: iso(at - 20 * minute) });
  assert.deepEqual(energyPeriods(issued, at), { today: true, week: true, asOf: at, since: at - 20 * minute });
  assert.deepEqual(energyPeriods(issued, tuesday), { today: false, week: true, asOf: at, since: at - 20 * minute });
  const mon = Date.parse(monday);
  assert.deepEqual(energyPeriods(rec(iso(mon - 1)), mon), empty);
  assert.deepEqual(energyPeriods(rec(monday), mon), { today: true, week: true, asOf: mon, since: null });
});

test("expired, future, missing and ambiguous recommendation clocks cannot supply current totals", () => {
  assert.equal(energyPeriods(rec(iso(tuesday)), tuesday + 25 * minute).today, true);
  assert.deepEqual(energyPeriods(rec(iso(tuesday)), tuesday + 25 * minute + 1), empty);
  for (const invalid of [
    null, { generatedAt: iso(tuesday) }, { ...rec(iso(tuesday)), status: "no-data" },
    rec(iso(tuesday + 1)), rec(null), rec("2026-12-15T00:00:00"), rec("2026-12-14T24:00:00+08:00"),
  ]) assert.deepEqual(energyPeriods(invalid, tuesday), empty);
  assert.deepEqual(energyPeriods(rec("2026-02-30T00:00:00Z"), Date.parse("2026-03-02T00:00:00Z")), empty);
  assert.deepEqual(energyPeriods(rec(iso(tuesday)), NaN), empty);
});

test("inconsistent week metadata cannot contaminate the separate day column", () => {
  for (const metadata of [
    { weekStart: "2026-12-07T00:00:00+08:00" }, { weekStart: "2026-12-14T00:00:00Z" },
    { coveredSince: iso(tuesday + 1) }, { coveredSince: iso(Date.parse(monday) - 1) }, { coveredSince: "" },
  ]) {
    assert.deepEqual(energyPeriods(rec(iso(tuesday), metadata), tuesday), {
      today: true, week: false, asOf: tuesday, since: null,
    });
  }
});

test("the same air reduction can show a supply-air benefit and zero room-based savings", () => {
  // Mild weather, between room and assumed supply enthalpies. Calculations
  // must remain distinguishable even when flow, COP and duration all match.
  const outdoor = { temperatureC: 21.6, humidityPct: 64 };
  const indoor = { temperatureC: 24.1, humidityPct: 57 };
  const energy = { plantCop: 4.5, airDensityKgM3: 1.2 };
  const history = intervalSavings({
    baselineLps: 90, recommendedLps: 55, seconds: 3600, outdoor, indoor, config: { energy },
  });
  const trial = climateInputs({
    now: tuesday, rec: { generatedAt: iso(tuesday), assumptions: energy },
    outdoor: { receivedAt: iso(tuesday), temperature: outdoor.temperatureC, humidity: outdoor.humidityPct },
  });
  assert.equal(history.airM3, 126);
  assert.equal(history.electricKwh, 0);
  assert.ok(Math.abs(trial.perM3 * history.airM3 - 0.096) < 0.0001);
});

test("energy view keeps a dated historical review when the current recommendation rolls over", {
  skip: typeof nodeModule.registerHooks !== "function" && "Requires synchronous Node module hooks",
}, async ctx => {
  const mocks = {
    "./activity-state.js": "export const activityForIntent=null,explainActivity=null",
    "../state.js": "export const reducedMotion=null,ui=null,settings=null,setView=null,on=null,emit=null",
    "../data/store.js": "export const provider=null,data=()=>document.dataset",
    "../data/derived.js": "export const recommendationState=()=>({rec:document.dataset.recommendation,valid:true,stale:false})",
    "../data/forecast-capture.js": "export const forecastLog=null",
    "./forecast-audit.js": "export const auditSelector=null,backtestPanel=null,boundsNotice=null,issuedCsv=null,issuedPanel=null,issuedTrend=null,replayPanel=null",
    "./open-evidence.js": "export const openEvidence=null",
    "./charts/timeline.js": "export const cssVar=x=>x,legend=ss=>ss.map(s=>s.label).join('|'),lineChart=(el,s)=>el.spec=s",
    "./charts/fan.js": "export const fanChart=null",
    "./export.js": "export const exportSavingsCsv=null,printWeeklyReport=null",
    "./sockets.js": "export const controlUnlocked=null,unlockControl=null",
    "./panel.js": "export const updateViewInset=null",
    "./ventilation-methods.js": "export const bindMethods=null,renderMethods=null,methodsText=()=>({simulated:'S',energyDetails:'E',simulationOnly:'H'}),methodPicker=null,selectedScenario=()=>document.trial",
  };
  const hooks = nodeModule.registerHooks({
    resolve(id, options, next) {
      if (!Object.hasOwn(mocks, id)) return next(id, options);
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mocks[id]) };
    },
  });
  const original = getLang();
  ctx.after(() => { setLang(original); hooks.deregister(); delete globalThis.document; });
  ctx.mock.method(Date, "now", () => tuesday);
  const elements = new Map();
  const host = {
    querySelectorAll: () => [],
    querySelector(key) {
      if (!elements.has(key)) elements.set(key, new EventTarget());
      return elements.get(key);
    },
  };
  const dataset = {
    kind: "live", connection: { connected: true },
    recommendation: rec(iso(tuesday)), aiReview: { savings: {
      from: monday, to: iso(tuesday), totals: { baselineKwh: 56, savedKwh: 9.3, savedSharePct: 16.6 },
      hours: [{ t: monday, baselineKwh: 56, recommendedKwh: 46.7 }],
    } },
  };
  globalThis.document = {
    getElementById: () => ({ querySelector: () => host }), dataset,
    trial: { name: "Test", row: { duration: 60, electricDelta: 0.096 } },
  };
  const { renderEnergy } = await import("../web/src/twin/ui/ai-page.js");
  for (const [lang, supply, room] of [
    ["zh", "假设送风", "室外与室内"], ["zh-Hant", "假設送風", "室外與室內"],
    ["en", "outdoor-to-supply", "outdoor-to-room"],
  ]) {
    setLang(lang);
    renderEnergy();
    const [preview, history] = host.innerHTML.split('data-energy-basis="room"');
    assert.ok(preview.includes(supply) && preview.includes("0.096"));
    assert.ok(history.includes(room) && history.includes("HKT") && !history.includes("0.096"));
    assert.ok(history.includes("12.34") && history.includes("56.78"));
    assert.ok(host.querySelector('[data-part="proof-legend"]').innerHTML.includes(t("savedElectric")));
    assert.equal(host.querySelector('[data-part="proof-chart"]').spec.unit, "kWh");
    document.trial.row.electricDelta = -0.473;
    renderEnergy();
    assert.equal(host.innerHTML.split('data-energy-basis="room"')[1], history);
    document.trial.planning = true;
    renderEnergy();
    assert.doesNotMatch(host.innerHTML, /data-energy-basis="supply"|0\.473/);
    assert.equal(host.innerHTML.split('data-energy-basis="room"')[1], history);
    document.trial.planning = false;
    document.trial.row.electricDelta = 0.096;
  }
  dataset.recommendation = rec(iso(tuesday - minute));
  renderEnergy();
  assert.ok(!host.innerHTML.includes("12.34") && host.innerHTML.includes("56.78"));
  dataset.connection.connected = false;
  document.trial.row = null;
  renderEnergy();
  assert.doesNotMatch(host.innerHTML, /data-energy-basis="supply"|56\.78|12\.34|tw-energy"/);
  assert.ok(host.innerHTML.includes("9.3") && host.innerHTML.includes("HKT"));
});

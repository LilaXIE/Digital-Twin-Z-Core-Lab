import test from "node:test";
import assert from "node:assert/strict";
import * as modules from "node:module";
import { setLang } from "../web/src/twin/i18n.js";
import { sensorEvidence } from "../web/src/twin/data/sensor-evidence.js";

// Exercise actual view, routing state, timestamps and CSV with no network,
// WebGL, user storage, browser automation or physical device controls.
const id = "AM308-01", minute = 60000, now = Date.UTC(2026, 11, 15, 5, 30);
const row = (ago, value) => ({ time: now - ago * minute, value });
const pm = Array.from({ length: 7 }, (_, i) => row(60 - i * 10, 600 + i));
const trends = { pm25: pm, pm10: pm, co2: [row(60, 426), row(5, 430)] };

class NodeStub {
  dataset = {};
  handlers = new Map();
  children = new Map();
  hidden = false;
  isConnected = true;
  set innerHTML(value) { this.html = value; this.children.clear(); }
  get innerHTML() { return this.html || ""; }
  querySelector(selector) {
    if (selector === ".tw-evidence" && !this.innerHTML.includes('class="tw-evidence"')) return null;
    if (selector === ".tw-note-form" || selector.includes("textarea")) return null;
    if (!this.children.has(selector)) this.children.set(selector, new NodeStub());
    return this.children.get(selector);
  }
  querySelectorAll() { return []; }
  contains(node) { return Boolean(node); }
  closest() { return null; }
  hasAttribute() { return false; }
  focus() { document.activeElement = this; }
  scrollIntoView() { this.scrolled = true; }
  animate() { return { finished: Promise.resolve() }; }
  addEventListener(type, callback) { this.handlers.set(type, callback); }
  fire(type, target = this) { this.handlers.get(type)({ target }); }
}

test("device inspection UI", {
  skip: typeof modules.registerHooks !== "function" && "Requires synchronous Node module hooks",
}, async t => {
  const root = new NodeStub(), byId = id => root.querySelector("#" + id);
  const body = byId("sheet-body");
  globalThis.document = { getElementById: byId, querySelector: () => null, addEventListener() {} };
  globalThis.window = {
    location: { search: "?lang=zh&demo=0" }, matchMedia: () => ({ matches: false, addEventListener() {} }),
    setInterval: () => undefined,
  };
  const mocks = {
    "../styles/sensor-evidence.css": "",
    "../scene/index.js": `export const sceneState={deviceItems:new Map(),anchors:new Map()},focusDevice=()=>{},focusItem=()=>{},
      selectOutline=()=>{},detailsFor=null,itemByKey=()=>null`,
    "../scene/markers.js": "export const markerFor=()=>null",
    "../scene/intro.js": "export const planOutline=()=>null",
    "../scene/viewer.js": "export const camera=null,getControls=null,flyTo=null",
    "../config/assets.json": "export default {models:{}}",
    "./sockets.js": "export const controlUnlocked=null,unlockControl=null",
    "./export.js": "export const shareUrl=null,showQr=null,downloadCsv=(...args)=>globalThis.file=args",
    "./charts/timeline.js": "export const lineChart=(el,spec)=>el.spec=spec,cssVar=k=>k",
  };
  const hooks = modules.registerHooks({
    resolve(key, context, next) {
      if (Object.hasOwn(mocks, key)) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mocks[key]) };
      return next(key, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    for (const name of ["file","document","window"]) delete globalThis[name];
  });
  t.mock.method(Date, "now", () => now);
  const { live, registerProviders, setDemo } = await import("../web/src/twin/data/store.js");
  const { createDataset, ingestTelemetry, metricDescriptor } = await import("../web/src/twin/data/devices.js");
  const { emit, ui, settings } = await import("../web/src/twin/state.js");
  const { evidenceCsv, evidencePanel, bindEvidence } = await import("../web/src/twin/ui/sensor-evidence.js");
  const { initSensorSheet, openSelection } = await import("../web/src/twin/ui/sensor-sheet.js");
  byId("sensor-sheet").hidden = true;
  live.connection = { known: true, connected: true };
  live.control.writeProtected = true;
  const requests = [];
  let up = true;
  registerProviders({
    bridge: { kind: "live", isOpen: () => up, requestSensorHistory(deviceId,hours) {
      requests.push([deviceId, hours]);
      live.sensorHistory = { deviceId, hours, loading:true, trends:null };
    } },
    demoFactory: { create: async () => createDataset("demo"), start() {}, stop() {}, api: { requestSensorHistory() {} } },
  });
  initSensorSheet();
  const packet = { deviceId: id, receivedAt: new Date(now).toISOString(), values: { pm25:606, pm10:606,co2:430 } };
  const reply = patch => {
    live.sensorHistory = { ...live.sensorHistory, loading:false, asOf:now, trends, ...patch };
    emit("data", { kind:"sensor-history", deviceId:live.sensorHistory.deviceId });
  };

  await t.test("routed inspection opens the requested field and recent 24 h history before the first uplink", async () => {
    ui.view = "diagnostics";
    await openSelection({ kind:"sensor", id, metric:"pm25", evidence:true });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests, [[id, 24]]);
    assert.match(body.innerHTML, /value="pm25" selected/);
    assert.match(body.innerHTML, /data-check="open" open/);
    assert.match(body.innerHTML, /诊断时刻保留/);
    assert.match(body.innerHTML, /暂无该字段/);
    assert.doesNotMatch(body.innerHTML, /窗口同值/);
    assert.equal(body.querySelector("[data-inspector]").scrolled, true);
    ingestTelemetry(live, packet);
    emit("data", {kind:"telemetry", deviceId:id});
    assert.match(body.innerHTML, /同刻 PM10/);
    assert.doesNotMatch(body.innerHTML, /窗口同值/);
    reply();
    assert.match(body.innerHTML, /1 段间断/);
    assert.match(body.innerHTML, /PM2.5 与 PM10 同值/);
    assert.match(body.innerHTML, /7 \/ 7/);
    assert.match(body.innerHTML, /7 种读数/);
    assert.match(body.innerHTML, /独立仪器复测/);
    assert.equal(body.querySelector("[data-device-chart]").spec.series[0].points.length, 7);
    assert.equal(requests.length, 1);
  });

  await t.test("metric changes reuse the same reply and no PM evidence leaks into CO₂ or a missing channel", () => {
    const choose = key => {
      const control = body.querySelector("[data-field]");
      control.value = key;
      control.fire("change");
    };
    choose("co2");
    assert.doesNotMatch(body.innerHTML, /窗口同值|独立仪器复测/);
    assert.equal(body.querySelector("[data-device-chart]").spec.series[0].points.length, 2);
    choose("humidity");
    assert.match(body.innerHTML, /这个时间段没有记录/);
    assert.doesNotMatch(body.innerHTML, /data-device-chart/);
    assert.equal(requests.length, 1);
  });

  await t.test("a failed history query keeps the packet but cannot chart the in-memory telemetry buffer", async () => {
    await openSelection({ kind:"sensor", id, evidence:true, metric:"pm25", hours:1 });
    assert.deepEqual(requests.at(-1), [id, 1]);
    reply({error:"busy"});
    assert.match(body.innerHTML, /重试历史查询/);
    assert.match(body.innerHTML, /606/);
    assert.doesNotMatch(body.innerHTML, /窗口同值|data-device-chart|data-evidence-action="csv"/);
    body.querySelector("[data-range-retry]").fire("click");
    assert.deepEqual(requests.at(-1), [id,1]);
    reply({deviceId:"AM103-05"});
    assert.doesNotMatch(body.innerHTML, /窗口同值|data-device-chart/);
  });

  await t.test("direct links wait for a connected bridge once, and ignore earlier windows", async () => {
    up = false;
    const before = requests.length;
    await openSelection({kind:"sensor", id, metric:"temp"});
    assert.equal(requests.length, before);
    assert.match(body.innerHTML,/等待数据连接/);
    assert.match(body.innerHTML,/value="temperature" selected/);
    up = true;
    emit("data", {kind:"connection"});
    emit("data", {kind:"connection"});
    assert.equal(requests.length, before + 1);
    assert.deepEqual(requests.at(-1), [id,1]);
    reply({hours:24});
    assert.doesNotMatch(body.innerHTML,/data-device-chart/);
  });

  await t.test("manual range and device switching isolate the chosen channel without an empty-value query", async () => {
    await openSelection({kind:"sensor", id:"WS523-01", metric:"watts", hours:12, evidence:true});
    assert.match(body.innerHTML, /value="activePower" selected/);
    assert.doesNotMatch(body.innerHTML,/同刻 PM10|606/);
    assert.deepEqual(requests.at(-1),["WS523-01",12]);
    const input = body.querySelector(".tw-custom-hours input"), count = requests.length;
    input.value = "";
    input.fire("change");
    assert.equal(requests.length,count);
    input.value = "750";
    input.fire("change");
    assert.deepEqual(requests.at(-1),["WS523-01",720]);
    reply({trends:{activePower:[row(31,21),row(45,0)]}});
    assert.equal(body.querySelector("[data-device-chart]").spec.series[0].points.length,2);
    assert.match(body.innerHTML,/value="720"/);
    await openSelection({kind:"sensor", id, metric:"pm25", evidence:true});
    assert.deepEqual(requests.at(-1),[id,24]);
    assert.doesNotMatch(body.innerHTML,/activePower|value="720"/);
  });

  await t.test("demo never renders the live evidence view or CSV", async () => {
    settings.demo = true;
    await setDemo(true);
    assert.doesNotMatch(body.innerHTML,/tw-evidence|data-evidence-action|606/);
    settings.demo = false;
    await setDemo(false);
    assert.match(body.innerHTML,/tw-evidence/);
    await openSelection(null);
  });

  const report = sensorEvidence({
    deviceId:id,key:"pm25",hours:1,now,online:true,snapshot:live.snapshots.get(id),
    history:{deviceId:id,hours:1,asOf:now,trends},
  });
  const metric = metricDescriptor("pm25");
  await t.test("all locales present PM provenance, HKT, sample times and one neutral action", () => {
    for (const [lang,title,origin] of [["zh","测点核查","同一台仪器"],["zh-Hant","測點核查","同一部儀器"],["en","Probe checks","one instrument"]]) {
      setLang(lang);
      const html = evidencePanel(report,metric,{open:true});
      assert.ok(html.includes(title));
      assert.ok(html.includes(origin));
      assert.match(html, /HKT/);
      assert.match(html, /12\/15 13:30:00/);
      assert.match(html, /7\/7/);
      assert.doesNotMatch(html,/NaN|undefined|Infinity|null|[Ss]core/);
    }
    setLang("zh");
    const hostile = evidencePanel(report,{...metric,label:"<img>",unit:"<script>"});
    assert.doesNotMatch(hostile, /<img>|<script>/);
  });

  await t.test("corrected CO₂ and the other room probes remain independently inspectable in each locale", () => {
    const recent = (v, minutes) => ({values:{co2:v},metricUpdatedAt:{co2:now-minutes*minute}});
    const snapshot = {...recent(517,0),corrections:{co2:{raw:504,offsetPpm:-13}}};
    const inputs = {
      deviceId:id, key:"co2", hours:1, now, online:true, snapshot,
      calibration:{offsets:{[id]:-13},calibratedAt:"2026-11-05"},
      health:{state:"suspect",at:now,reasons:["deviates","untrusted-source"]},
      peers:["AM103-05","AM103-06","AM103-07"].map((id,i)=>({
        id,online:true,snapshot:recent(514+2*i,[1,2,6][i]),unit:"ppm",
      })),
    };
    const c = sensorEvidence(inputs), co2 = metricDescriptor("co2");
    for (const language of ["zh","zh-Hant","en"]) {
      setLang(language);
      const html = evidencePanel(c,co2,{open:true,peers:true});
      for (const key of ["504 ppm","+13 ppm","517 ppm","515 ppm","+2 ppm","AM103-05","AM103-06","2026-11-05"])
        assert.ok(html.includes(key),key);
      assert.doesNotMatch(html,/AM103-07|untrusted-source|undefined|NaN|Infinity|PM10/);
    }
    setLang("zh");
    snapshot.metricUpdatedAt.co2 -= 16 * minute;
    const stale = evidencePanel(sensorEvidence(inputs),co2,{open:true,peers:true});
    assert.match(stale,/较早读数/);
    assert.doesNotMatch(stale,/同室其他 2 点中位数/);
  });

  await t.test("each marked window opens the right page, including trailing gaps and rejected values", () => {
    const invalidAt = row(40, -2), conflictAt = row(50, 34), invertedAt = row(60, 460);
    const pm25 = [...pm.filter(p => p.time !== invalidAt.time), invalidAt, conflictAt];
    const h = { deviceId:id, hours:1, asOf:now, trends:{pm25,pm10:[invertedAt, ...pm.slice(1)]} };
    const result = sensorEvidence({ deviceId:id, key:"pm25", hours:1, now, intervalMinutes:10, online:true, history:h });
    const state = {}, card = new NodeStub();
    const html = evidencePanel(result,metric,state);
    const locators = [...html.matchAll(/data-evidence-action="locate" data-at="(\d+)"/g)].map(m => Number(m[1]));
    for (const point of [invalidAt,conflictAt,invertedAt]) assert.ok(locators.includes(point.time));
    bindEvidence(card,result,metric,state);
    const locate = at => card.fire("click",{closest:()=>({dataset:{evidenceAction:"locate",at:String(at)}})});
    locate(invertedAt.time);
    assert.equal(state.page,1);
    assert.equal(state.samples,true);
    assert.equal(card.querySelector('[data-check="samples"]').open,true);
    assert.equal(card.querySelector('tr[aria-current="true"]').scrolled,true);
    assert.match(card.querySelector("tbody").innerHTML,/aria-current="true".*12:30:00/);
    locate(conflictAt.time);
    assert.equal(state.page,0);
    assert.match(card.querySelector("tbody").innerHTML,/冲突 · 601 \/ 34/);
    const other = sensorEvidence({ deviceId:id,key:"pm10",hours:1,now,online:true,history:h });
    assert.match(evidencePanel(other,metricDescriptor("pm10")),/PM2.5 冲突或无效/);
    const csv = evidenceCsv(result,metric);
    assert.deepEqual(csv.rows[1].slice(2,5),[null,"conflict","冲突 · 601 / 34"]);
    assert.deepEqual(csv.rows[2].slice(2,5),[null,"invalid","无效 · -2"]);
    const tail = sensorEvidence({ deviceId:id,key:"pm25",hours:1,now,intervalMinutes:10,online:true,
      history:{...h,trends:{pm25:[row(52,4),row(43,8)]}},
    });
    assert.ok(evidencePanel(tail,metric,state).includes('data-at="' + row(43).time + '"'));
    const unsafe = evidenceCsv(result,{ ...metric,key:"../bad!name",unit:"\n=external()",label:{zh:"=NOW()"} });
    assert.doesNotMatch(unsafe.file, /[.!/\\].*\.csv/);
    for (const item of unsafe.header) assert.doesNotMatch(item,/^[=+@-]|[\r\n]/);
  });

  await t.test("only six samples render per page while CSV preserves every tagged pair", () => {
    const card = new NodeStub(), state = {};
    bindEvidence(card,report,metric,state);
    const click = action => card.fire("click",{closest:()=>({dataset:{evidenceAction:action}})});
    click("older");
    assert.equal(state.page, 1);
    assert.equal(card.querySelector("output").textContent,"2 / 2");
    assert.match(card.querySelector("tbody").innerHTML,/12\/15 12:30:00/);
    click("newer");
    assert.equal((card.querySelector("tbody").innerHTML.match(/<tr>/g)||[]).length,6);
    click("csv");
    const [file, headers, rows] = globalThis.file;
    assert.equal(file,"ZB202-AM308-01-pm25-20261215133000.csv");
    assert.equal(rows.length,7);
    assert.equal(rows[0].length,headers.length);
    assert.deepEqual(rows.at(-1),["2026-12-15 13:30:00",6,606,"valid",null,606,"valid",null]);
    assert.equal(evidenceCsv({...report,history:{status:"loading"}},metric),null);
  });
});

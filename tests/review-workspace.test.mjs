import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { WORKSPACES, workspace, visibleViews, rankMeters } from "../web/src/twin/data/workspaces.js";
import { PLUG_IDS, afterHoursPlugEnergy } from "../web/src/twin/data/plug-energy.js";
import { SITE } from "../web/src/twin/config/site.js";
import { makeSnapshot } from "../web/src/shared/review-snapshot.js";
import { analyzeCSV } from "../web/src/review/engine.js";

test("profiles have unique names in every locale, and unknown preferences revert to overview", () => {
  assert.deepEqual(WORKSPACES.map(p => p.id).sort(), ["all","energy","facility","occupant","operator"]);
  for (const role of WORKSPACES) {
    assert.equal(workspace(role.id), role);
    for (const field of [role.name, role.hint]) {
      assert.equal(field.length, 3);
      assert.ok(field.every(s => typeof s === "string" && s.trim().length > 0));
    }
  }
  for (let n = 0; n < 3; n++) {
    assert.equal(new Set(WORKSPACES.map(p => p.name[n])).size, WORKSPACES.length);
  }
  for (const invalid of [null, undefined, false, "", {}, ["energy"], "ADMIN", "__proto__", "unknown"]) {
    assert.equal(workspace(invalid).id, "all");
  }
});

test("changing layout stores just a validated preference and leaves controls and demo mode alone", async t => {
  const original = globalThis.window;
  const stored = new Map([["zb202-role", "misspelled"]]);
  globalThis.window = {
    location: {search:"?lang=zh&demo=0"},
    matchMedia: () => ({matches:false, addEventListener(){}}),
    localStorage: {getItem:k => stored.get(k), setItem:(k,v)=>stored.set(k,v)},
  };
  t.after(() => {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  });
  const {settings, updateSetting, on} = await import("../web/src/twin/state.js");
  const {live} = await import("../web/src/twin/data/store.js");
  assert.equal(settings.role, "all");
  const originalControl = {...live.control};
  const changes = [];
  t.after(on("setting:role", role => changes.push(role)));
  updateSetting("role", "operator");
  updateSetting("role", "operator");
  assert.equal(stored.get("zb202-role"), "operator");
  const fresh = await import("../web/src/twin/state.js?test-workspace-reload");
  assert.equal(fresh.settings.role, "operator");
  updateSetting("role", "nonexistent");
  assert.equal(settings.role, "all");
  assert.deepEqual([...stored], [["zb202-role", "all"]]);
  assert.deepEqual(changes, ["operator", "all"]);
  assert.deepEqual(live.control, originalControl);
  assert.equal(settings.demo, false);
  globalThis.window.localStorage = {
    getItem(){ throw new Error("Browser storage unavailable"); },
    setItem(){ throw new Error("Browser storage unavailable"); },
  };
  const blocked = await import("../web/src/twin/state.js?test-blocked-workspace");
  assert.equal(blocked.settings.role, "all");
  blocked.updateSetting("role", "energy");
  assert.equal(blocked.settings.role, "energy");
});

test("role tabs follow tasks and retain the selected panel on deep links without modifying the profile", () => {
  const baseline = ["home","environment","energy","devices","diagnostics","ai"];
  const second = {facility:"diagnostics", operator:"devices", energy:"energy", occupant:"environment"};
  assert.deepEqual(visibleViews("all", "home"), baseline);
  for (const [id, priority] of Object.entries(second)) {
    const normal = [...visibleViews(id, "home")];
    assert.deepEqual(normal.slice(0,2), ["home", priority]);
    assert.ok(normal.length < baseline.length);
    assert.ok(normal.every(view => baseline.includes(view)));
    assert.equal(new Set(normal).size, normal.length);
    for (const target of baseline) {
      const actual = visibleViews(id, target);
      assert.deepEqual(actual, normal.includes(target) ? normal : [...normal, target]);
      assert.equal(actual.filter(tab => tab === target).length, 1);
    }
    assert.deepEqual(visibleViews(id, "unregistered"), normal);
    assert.deepEqual(visibleViews(id, "home", true), baseline);
    assert.deepEqual(visibleViews(id, "home"), normal);
  }
});

test("inspection order separates event sensors, suspect signals, low batteries and periodic gaps", () => {
  const periodic = (completeness, longestGapMinutes, intervalMinutes = 5) =>
    ({completeness,longestGapMinutes,intervalMinutes});
  const report = {devices:{
    "AM103-05":periodic(100,5),
    "AM103-06":periodic(94.99,10),
    "AM103-07":periodic(95,60),
    "WS523-01":periodic(98,121,20),
    "WS523-02":periodic(99,120,20),
    "VS341-01":periodic(null,1300,null),
    "VS341-02":periodic(null,1300,null),
    "VS341-03":periodic(null,1300,null),
    ignored:null,
  }};
  const cells = new Map([
    ["VS341-01", {values:{battery:19}}],
    ["VS341-02", {values:{battery:20}}],
    ["VS341-03", {values:{battery:-1}}],
  ]);
  const rows = rankMeters(report, cells, id => id==="AM103-05");
  assert.deepEqual(rows.map(r => r.id), ["AM103-05","AM103-06","WS523-01","VS341-01","AM103-07","WS523-02"]);
  assert.deepEqual(rows.map(r => r.concern), [true,true,true,true,false,false]);
  assert.equal(rows[0].flagged, true);
  assert.equal(rows[1].missing, true);
  assert.equal(rows[2].missing, true);
  assert.equal(rows[3].low, true);
  assert.equal(rows[3].missing, false);
  assert.equal(rows[3].coverage, null);
  assert.deepEqual(rankMeters(null, cells, () => false), []);
  assert.deepEqual(rankMeters({...report,error:"offline"}, cells, () => false), []);
});

const M = 60_000, H = 60*M, D = 24*H;
const monday = Date.UTC(2026,11,13,16); // Monday 14 December, 00:00 HKT
const sockets = SITE.energySchedule.sockets;

async function initLive(t) {
  const original = globalThis.window;
  globalThis.window = {
    location:{search:"?lang=zh&demo=0", hostname:"127.0.0.1", port:"5202"},
    matchMedia:()=>({matches:false,addEventListener(){}}),
  };
  t.after(()=>{
    if (original===undefined) delete globalThis.window;
    else globalThis.window=original;
  });
  const now=monday+D;
  t.mock.method(Date,"now",()=>now);
  const {settings,ui}=await import("../web/src/twin/state.js");
  const {live}=await import("../web/src/twin/data/store.js");
  const {createDataset,ingestTelemetry}=await import("../web/src/twin/data/devices.js");
  const originalLive={...live};
  const role=settings.role, demo=settings.demo, replay=ui.replay;
  t.after(()=>{
    Object.assign(live,originalLive);
    Object.assign(settings,{role,demo});
    ui.replay=replay;
  });
  Object.assign(live,createDataset("live"));
  Object.assign(live.connection,{known:true,connected:true});
  live.deviceHealth={devices:Object.fromEntries(PLUG_IDS.map(id=>[id,{intervalMinutes:20}]))};
  settings.demo=false;
  ui.replay=null;
  const post=(deviceId,values,age=0)=>{
    const receivedAt=new Date(now-age).toISOString();
    assert.ok(ingestTelemetry(live,{deviceId,values,receivedAt}));
  };
  return {settings,ui,live,now,post};
}

test("socket markers and power tiles expire relay and power independently, even after delayed packets", async t => {
  const {live,ui,now,post}=await initLive(t);
  const {deviceState,socketInfo}=await import("../web/src/twin/data/derived.js");
  const id="WS523-02";
  post(id,{socketStatus:1,activePower:140},H+1);
  post(id,{activePower:0},M);
  assert.equal(deviceState(id).online,true);
  assert.equal(deviceState(id).on,null);
  assert.equal(socketInfo(id).on,null);
  assert.equal(socketInfo(id).lastOn,true);
  assert.equal(socketInfo(id).power,0);
  post(id,{socketStatus:0},H);
  post(id,{socketStatus:1},H+10*M);
  assert.equal(deviceState(id).on,false);
  assert.equal(socketInfo(id).on,false);
  const other="WS523-03";
  post(other,{activePower:110},H+1);
  post(other,{socketStatus:1},M);
  assert.equal(socketInfo(other).on,true);
  assert.equal(socketInfo(other).stale,true);
  assert.equal(socketInfo(other).power,null);
  live.connection.connected=false;
  assert.equal(deviceState(id).online,false);
  assert.equal(socketInfo(id).on,null);
  assert.equal(socketInfo(id).power,null);
  ui.replay={t:now-D,sensors:{[id]:{activePower:125}}};
  assert.equal(socketInfo(id).power,125);
  assert.equal(socketInfo(id).on,null);
  assert.equal(socketInfo(id).lastOn,null);
});

test("fresh battery packets cannot make a missing seat report look vacant",async t=>{
  const {post,live}=await initLive(t);
  const {registry}=await import("../web/src/twin/data/devices.js");
  const {seatOccupancy,occupancyInfo}=await import("../web/src/twin/data/derived.js");
  const seats=registry.devices.filter(d=>d.model==="VS341").map(d=>d.id);
  const [stale,occupied,future,invalid,...others]=seats;
  post(stale,{occupancy:0},3*D);
  post(stale,{battery:91});
  post(occupied,{occupancy:1},M);
  post(future,{occupancy:0},-H);
  post(invalid,{occupancy:-1},M);
  for(const id of others) post(id,{occupancy:0},M);
  for(const id of [stale,future,invalid]) assert.equal(seatOccupancy(id),null,id);
  assert.equal(seatOccupancy(occupied),true);
  assert.equal(seatOccupancy(others[0]),false);
  const partial=occupancyInfo();
  assert.equal(partial.count,1);
  assert.equal(partial.seats,seats.length-3);
  assert.equal(partial.totalSeats,seats.length);
  live.connection.connected=false;
  assert.equal(seatOccupancy(occupied),null);
  assert.equal(occupancyInfo(),null);
});

test("energy cards require four current loads and gate savings on coverage, independent of relay control",
  {skip:!nodeModule.registerHooks},async t=>{
    const {live,settings,post}=await initLive(t);
    // The Vite entry tree includes a JSON forecast import without a Node import attribute.
    const hook=nodeModule.registerHooks({load:(url,ctx,next)=>url.endsWith(".json")
      ? next(url,{...ctx,importAttributes:{type:"json"}}) : next(url,ctx)});
    t.after(()=>hook.deregister());
    const {cards}=await import("../web/src/twin/ui/workspace-cards.js");
    settings.role="energy";
    const before={...live.control};
    const plain=html=>html.replace(/<[^>]+>/g,"");
    for (const id of PLUG_IDS.slice(1)) post(id,{activePower:250},20*M);
    assert.doesNotMatch(plain(cards(25).main),/0\.750\s*kW/);
    assert.doesNotMatch(cards(25).side,/data-work-action="rate:/);
    post("WS523-01",{activePower:250});
    const partial=dayOfPower();
    partial.sockets["WS523-01"].splice(0,8);
    live.roomHistory=partial;
    assert.match(plain(cards(25).main),/1\.000\s*kW/);
    assert.doesNotMatch(cards(25).side,/data-work-action="rate:/);
    live.roomHistory=dayOfPower();
    const full=cards(25);
    for (const id of PLUG_IDS) assert.ok(full.main.includes("sensor:"+id));
    assert.match(plain(full.side),/12\.00\s*kWh/);
    assert.match(plain(full.side),/3\.00\s*kWh/);
    const {setLang,getLang}=await import("../web/src/twin/i18n.js");
    const original=getLang();
    t.after(()=>setLang(original));
    for(const [lang,label] of [["zh","预计减少用电"],["zh-Hant","預計減少用電"],["en","Estimated reduction"]]){
      setLang(lang);
      const side=plain(cards(25).side);
      assert.ok(side.includes(label));
      assert.doesNotMatch(side,/不代表|未計為實績|verified savings/);
    }
    assert.match(plain(cards(50).side),/6\.00\s*kWh/);
    assert.equal((full.side.match(/data-work-action="rate:/g)||[]).length,3);
    assert.deepEqual(live.control,before);
    live.connection.connected=false;
    assert.doesNotMatch(plain(cards(25).main),/1\.000\s*kW|250\s*W/);
    settings.demo=true;
    assert.doesNotMatch(cards(25).side,/data-work-action="rate:/);
  });

const close = (n,expected) => {
  assert.ok(Number.isFinite(n) && Math.abs(n-expected) < 1e-9, String(n)+" ≠ "+expected);
};
function dayOfPower(start = monday, watts = 250) {
  const ends = Array.from({length:72},(_,i)=>start+(i+1)*20*M);
  return {
    start,stop:start+D,stepMinutes:20,
    sockets:Object.fromEntries(PLUG_IDS.map(id => [id,ends.map(t=>[t,watts])])),
  };
}

test("weekday, weekend and cross-midnight plug estimates use the Hong Kong socket schedule", () => {
  // 4 x 250 W gives 1 kW, so kWh equals observed hours.
  for (const [start,hours] of [[monday,12],[monday+5*D,24],[monday+4*D+19*H,23],[monday+6*D+19*H,13]]) {
    const history=dayOfPower(start);
    const scope=afterHoursPlugEnergy(history,sockets,start+D+19*M);
    assert.equal(scope.start,start);
    assert.equal(scope.stop,start+D);
    assert.equal(scope.expectedHours,hours);
    assert.equal(scope.hours,hours);
    assert.equal(scope.coverage,1);
    close(scope.kWh,hours);
    const snapshot=makeSnapshot(history,()=>[],false,start+D);
    const diagnosis=analyzeCSV(snapshot.text, {
      bridgeStepMinutes:snapshot.stepMinutes,startHour:8,endHour:20,weekdaysOnly:true,
    });
    close(scope.kWh,diagnosis.offKWh);
    close(scope.hours,diagnosis.offPowerHours);
  }
});

test("minute-precise schedule edges split native means without counting the end stamp twice", () => {
  const history=dayOfPower(monday,0);
  // 08:00–08:20 has a 6 kW mean, 19:40–20:00 a 3 kW mean.
  // Only 10 and 5 minutes, respectively, fall outside this schedule.
  const one=history.sockets[PLUG_IDS[0]];
  one[24][1]=6000;
  one[59][1]=3000;
  const shift={weekday:[["08:10","12:00"],["13:00","19:55"]],weekend:[]};
  const scope=afterHoursPlugEnergy(history,shift,monday+D);
  close(scope.hours,13.25);
  close(scope.kWh,1.25);
  assert.equal(scope.coverage,1);
  close(afterHoursPlugEnergy(history,sockets,monday+D).kWh,0);
});

test("off-schedule coverage excludes incomplete or conflicting native windows and does not upscale the rest", () => {
  const history=dayOfPower();
  const first=history.sockets[PLUG_IDS[0]];
  // Missing WS523-01 (not present in the IFC) still invalidates this window.
  first[0][0]+=1;
  first.push([first[1][0],300],[first[1][0],250]);
  first[2][1]=-1;
  first[3][1]=null;
  first[4][1]=Infinity;
  first[5][1]="250";
  first[30][1]=null; // Missing within schedule, irrelevant to the overnight denominator.
  history.sockets["WS523-09"]=first.map(([time])=>[time,1700]);
  const partial=afterHoursPlugEnergy(history,sockets,monday+D);
  close(partial.hours,10);
  close(partial.expectedHours,12);
  close(partial.coverage,10/12);
  close(partial.kWh,10);
  history.completedThrough=history.stop-20*M;
  const frozen=afterHoursPlugEnergy(history,sockets,monday+D);
  close(frozen.hours,29/3);
  close(frozen.coverage,29/36);
  close(frozen.kWh,29/3);
  delete history.sockets["WS523-01"];
  const missing=afterHoursPlugEnergy(history,sockets,monday+D);
  assert.equal(missing.kWh,null);
  assert.equal(missing.hours,0);
  assert.equal(missing.coverage,0);
  const idle=afterHoursPlugEnergy(dayOfPower(monday,0),sockets,monday+D);
  assert.equal(idle.kWh,0);
  assert.equal(idle.coverage,1);
});

test("an incomplete source head cannot count, and a fully scheduled day has no off-hours denominator", () => {
  const history=dayOfPower();
  history.start+=1;
  const partial=afterHoursPlugEnergy(history,sockets,monday+D);
  close(partial.hours,35/3);
  close(partial.kWh,35/3);
  close(partial.coverage,35/36);
  const full={weekday:[["00:00","24:00"]], weekend:[]};
  const all=afterHoursPlugEnergy(history,full,monday+D);
  assert.equal(all.expectedHours,0);
  assert.equal(all.coverage,null);
  assert.equal(all.kWh,null);
});

test("only native mean histories with a valid interval can be integrated", () => {
  const history=dayOfPower();
  for (const invalid of [null, {error:"offline"}, {kind:"sampled"}, {aggregation:"last"},
      {stepMinutes:0}, {stepMinutes:70}, {stepMinutes:1.2}, {start:history.stop},
      {completedThrough:"pending"}, {aggregation:"max"}]) {
    const h=invalid && {...history,...invalid};
    assert.equal(afterHoursPlugEnergy(h,sockets,monday+D),null,JSON.stringify(invalid));
  }
  close(afterHoursPlugEnergy({...history,aggregation:"mean"},sockets,monday+D).kWh,12);
});

test("an invalid schedule cannot turn all measured demand into outside-hours use", () => {
  const history=dayOfPower();
  for (const shift of [null,{}, {weekday:null,weekend:[]}, {weekday:[[null,"20:00"]],weekend:[]},
    {weekday:[["08:70","20:00"]],weekend:[]}, {weekday:[["08:00","08:00"]],weekend:[]}]) {
    assert.equal(afterHoursPlugEnergy(history,shift,monday+D),null);
  }
});

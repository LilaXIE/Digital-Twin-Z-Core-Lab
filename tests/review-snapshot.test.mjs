import test from "node:test";
import assert from "node:assert/strict";
import { makeSnapshot, sourceAt } from "../web/src/shared/review-snapshot.js";
import { analyzeCSV } from "../web/src/review/engine.js";
import { findIssues, defaults } from "../web/src/review/findings.js";
import { exampleCsv } from "./fixtures/review-sample.js";
import { roomHistoryFromRows } from "../scripts/room-history.mjs";

globalThis.window = { location: { search: "?lang=zh" }, matchMedia: () => ({ addEventListener() {} }) };
const { roomSeries } = await import("../web/src/twin/data/derived.js");

test("local and live snapshots distinguish point times and ending windows, excluding incomplete totals",()=>{
  const t=Date.UTC(2026,11,7), step=600000;
  const h={stepMinutes:10,sensors:{"AM308-01":{co2:[[t,800],[t+step,810],[t+2*step,820]]}},
    sockets:{a:[[t,10],[t+step,10],[t+2*step,10]],b:[[t,15],[t+2*step,30]]}};
  const a=analyzeCSV(makeSnapshot(h,roomSeries,false,t+step).text);
  assert.equal(new Date(a.start).toISOString(),"2026-12-07T07:50:00.000Z");
  assert.deepEqual(a.rows.map(r=>r.watts),[25,null]);
  assert.equal(a.rows[0].off,true);
  assert.equal(a.offKWh,25/6/1000);
  assert.match(makeSnapshot(h,roomSeries,true,t+step).text,/08:00,800,25/);
  assert.equal(makeSnapshot(null,roomSeries,true),null);
});

const t0 = Date.UTC(2026,11,7,0,0), dt = 600000;
const t1 = t0 + dt, t2 = t1 + dt;
const now = t2 + 1000;
const hk = t => t + 8*3600000 - dt;
test("room median contributions use the exact closed HK window, not current or nearby values",()=>{
  const h={stepMinutes:10,start:t0-dt,stop:t2+dt,sensors:{
    "AM103-05":{co2:[[t0,490],[t1,550],[t1,550],[t2,0]],humidity:[[t1,55],[t2,120]]},
    "AM103-06":{co2:[[t0,470],[t1,880],[t1,890],[t2,720]],temperature:[[t0,26],[t2,22]]},
    "AM308-01":{co2:[[t0,500],[t1,650],[t2,740]],pm25:[[t0,-2],[t1,394],[t2,12],[t2+dt,990]]},
    "AM103-07":{co2:[[t2+dt,9500]]},
    "unregistered":{co2:[[t1,1900]]},
  }};
  const snap=makeSnapshot(h,roomSeries,false,now);
  assert.deepEqual(snap.sources,{
    co2:["AM103-05","AM103-06","AM308-01"], temp:["AM103-06"], rh:["AM103-05"], pm25:["AM308-01"],watts:[],
  });
  assert.equal(snap.stepMinutes,10);
  const analysis=analyzeCSV(snap.text,{bridgeStepMinutes:snap.stepMinutes});
  assert.deepEqual(analysis.rows.map(r=>r.co2),[490,600,730]);
  assert.deepEqual(analysis.rows.map(r=>r.pm25),[null,394,12]);
  assert.equal(analysis.stats.rh.max,55);
  assert.deepEqual(sourceAt(h,"co2",hk(t1),false,now),[{id:"AM103-05",value:550},{id:"AM308-01",value:650}]);
  assert.deepEqual(sourceAt(h,"co2",hk(t2),false,now),[{id:"AM103-06",value:720},{id:"AM308-01",value:740}]);
  assert.deepEqual(sourceAt(h,"pm25",hk(t1),false,now),[{id:"AM308-01",value:394}]);
  assert.deepEqual(sourceAt(h,"pm25",hk(t1)+1,false,now),[]);
  assert.deepEqual(sourceAt(h,"pm25",hk(t2+dt),false,now),[]);
  assert.deepEqual(sourceAt(h,"rh",hk(t2),false,now),[]);
  assert.deepEqual(sourceAt(h,"__proto__",hk(t2),false,now),[]);
});

test("incomplete power rows never masquerade as falling demand; a confirmed zero remains zero",()=>{
  const h={stepMinutes:10,sockets:{
    "WS523-01":[[t0,0],[t1,200],[t2,80]],
    "WS523-02":[[t0,0],[t1,25],[t1,30],[t2,20]],
  }};
  const snap=makeSnapshot(h,roomSeries,false,now);
  assert.deepEqual(snap.sources.watts,["WS523-01","WS523-02"]);
  assert.deepEqual(snap.unreportedSockets,["WS523-03","WS523-04"]);
  const a=analyzeCSV(snap.text,{bridgeStepMinutes:snap.stepMinutes});
  assert.deepEqual(a.rows.map(r=>r.watts),[0,null,100]);
  assert.equal(a.powerHours,2/6);
  assert.equal(a.offKWh,0);
  assert.deepEqual(sourceAt(h,"watts",hk(t1),false,now),[]);
  assert.deepEqual(snap.missingPlugs.get(hk(t1)),["WS523-02"]);
  assert.equal(snap.missingPlugs.has(hk(t2)),false);
  assert.deepEqual(sourceAt(h,"watts",hk(t2),false,now),[{id:"WS523-01",value:80},{id:"WS523-02",value:20}]);
});

test("a declared mean interval cannot be extended across missing periods, and the last complete bucket counts",()=>{
  const h={stepMinutes:10,sockets:{"WS523-01":[[t0,600],[t2,300],[t2+2*dt,300]]}};
  const snap=makeSnapshot(h,roomSeries,false,t2+2*dt);
  const a=analyzeCSV(snap.text,{bridgeStepMinutes:snap.stepMinutes});
  assert.equal(a.end,hk(t2+3*dt));
  assert.equal(a.missing,2);
  assert.equal(a.coverage,3/5);
  assert.equal(a.gaps,2);
  assert.equal(a.rows[0].gapAfter,true);
  assert.equal(a.powerHours,0.5);
  assert.equal(a.offKWh,0.1);
  assert.equal(a.kWh,0.2);
  assert.throws(()=>analyzeCSV(snap.text,{bridgeStepMinutes:0}));
  assert.throws(()=>analyzeCSV(snap.text,{bridgeStepMinutes:15}));
  const demo=makeSnapshot(h,roomSeries,true,t2+2*dt);
  assert.equal(demo.stepMinutes,undefined);
  assert.equal(analyzeCSV(demo.text).rows.at(-1).hours,0);
});

test("no substitution for missing bridge metadata, invalid evidence or failed queries",()=>{
  const h={sockets:{"WS523-01":[[t0,10],[t1,10]]}};
  assert.equal(makeSnapshot(h,roomSeries,false,now),null);
  assert.equal(makeSnapshot({...h,stepMinutes:10,error:"failed"},roomSeries,false,now),null);
  assert.equal(makeSnapshot({stepMinutes:10,sockets:{"WS523-01":[[t0,-1],[t1,null]]}},roomSeries,false,now),null);
  assert.equal(makeSnapshot({...h,stepMinutes:10},roomSeries,false,t0),null);
});
test("room history includes PM mass units, not particle counts",()=>{
  const env=["pm2_5_ug_m3","pm25_count"].map((_field,i)=>({_field,_value:13+i,_measurement:"AM308_01",_time:"2026-12-07T00:00Z"}));
  assert.deepEqual(roomHistoryFromRows({env}).sensors["AM308-01"].pm25,[[Date.UTC(2026,11,7),13]]);
});
test("all three demo CSV time headers round-trip",()=>{
  for(const heading of ["演示数据 · 时间（香港）","示範數據 · 時間（香港）","Demo data · Time (Hong Kong)"]) {
    const data=analyzeCSV(heading+",CO₂ (ppm)\n2026-12-07 00:00,455\n2026-12-07 00:10,466");
    assert.equal(data.stats.co2.max,466);
  }
});
test("weekly review identifies evidence without confusing cost with savings",()=>{
  const a=analyzeCSV(exampleCsv(),defaults), issues=findIssues(a,defaults);
  assert.deepEqual(issues.map(i=>i.key),["pm25","co2","watts"]);
  assert.equal(issues[1].runs.length,2);
  assert.match(issues[1].companion,/人数 .+ 人 · 机组开启/);
  assert.equal(a.offCost.toFixed(2),"23.26");
  assert.equal((a.offCost*defaults.reduction/100).toFixed(2),"5.82");
  assert.deepEqual(findIssues(a,{...defaults,pm25:65,co2:1133}).map(i=>i.key),["watts"]);
});

import assert from "node:assert/strict";
import test from "node:test";
import { SITE } from "../web/src/twin/config/site.js";
import { PLUG_IDS } from "../web/src/twin/data/plug-energy.js";
import { makeSnapshot } from "../web/src/shared/review-snapshot.js";
import { analyzeCSV } from "../web/src/review/engine.js";
import { defaults, stamp } from "../web/src/review/findings.js";
import { findingsFor, periodEvidence, profile } from "../web/src/review/period.js";

const originalWindow = globalThis.window;
globalThis.window = {location:{search:"?lang=zh"},matchMedia:()=>({addEventListener(){}})};
const { roomSeries } = await import("../web/src/twin/data/derived.js");
if (originalWindow === undefined) delete globalThis.window;
else globalThis.window = originalWindow;

const minute = 60000, day = 86400000, hk = 8*3600000;
const monday = Date.UTC(2026,11,7);
const pm = "AM308-01";

function historical({ start, values, minutes, sampled, conflict }) {
  const step = minutes * minute;
  const series = v => values.map((_,i) => [start+(i+1)*step,v]);
  const stop = start + values.length * step;
  const sensors = Object.fromEntries(SITE.envSensors.map(id=>[id,{
    co2:series(468),temperature:series(24),humidity:series(53),
  }]));
  const particles = series(0).map(([t],i)=>[t,values[i]]);
  if (conflict != null) particles.push([particles[conflict][0],999]);
  sensors[pm].pm25 = particles;
  const sockets = Object.fromEntries(PLUG_IDS.map(id=>[id,series(0)]));
  const history = { start, stop, stepMinutes:minutes, sensors, sockets, requiredSocketIds:[...PLUG_IDS],
    ...(sampled ? {kind:"sampled",aggregation:"last"} : {type:"room-history",completedThrough:stop}) };
  const snap = {...makeSnapshot(history,roomSeries,false,stop),history};
  const a = analyzeCSV(snap.text,sampled ? {sampledStepMinutes:minutes} : {bridgeStepMinutes:minutes});
  const period = periodEvidence(a,defaults,snap);
  return { a, p:period.profiles.pm25, issues:findingsFor(a,defaults,snap,period) };
}

test("a Friday UTC Flux window is timed once at its Hong Kong start, including a weekend boundary", () => {
  const start = Date.UTC(2026,11,11,15,40);
  const {a,p} = historical({start,values:[5,36,37,38,35,34],minutes:20,sampled:false});
  const t = p.timeline;
  assert.equal(stamp(a.start),"12/11 23:40");
  assert.equal(stamp(t.firstCrossing.start),"12/12 00:00");
  assert.equal(stamp(t.firstSustained.confirmed),"12/12 00:40");
  assert.equal(stamp(t.latest.recoveryConfirmed),"12/12 01:20");
  assert.equal(t.weekend.comparable,5);
  assert.equal(t.firstCrossing.start - hk + 20*minute, start+40*minute);
});

test("a conflict in one device field cannot fill a missing confirmation window", () => {
  const {p} = historical({start:monday-hk,values:[10,40,42,41,41,10,10],minutes:20,sampled:false,conflict:2});
  const t = p.timeline;
  assert.equal(t.comparable,6);
  assert.deepEqual(t.events.map(e=>[e.count,e.left,e.reason,e.confirmed]),
    [[1,null,"gap",null],[2,"gap",null,null]]);
  assert.equal(t.firstSustained,null);
});

test("a seven-day Saturday departure is discoverable without adding artificial findings or disturbing checklist identity", () => {
  const start = monday - hk;
  const values = Array(504).fill(5);
  values.fill(26,370,378);
  const {a,p,issues} = historical({start,values,minutes:20,sampled:true});
  assert.equal(a.kWh,null);
  assert.equal(p.runs.length,0);
  assert.equal(p.timeline.firstChange.count,8);
  assert.equal(p.timeline.firstChange.sign,1);
  assert.equal(p.timeline.firstChange.startValue,26);
  assert.equal(p.timeline.firstCrossing,null);
  assert.deepEqual(issues,[]);
});

test("72-minute history keeps weekend slots matched to prior weekends and a distinct adjacent reference", () => {
  // 00:48 Hong Kong corresponds to a real 72-minute UTC window edge.
  const start = monday - hk + 48*minute;
  const values = Array(600).fill(5);
  const index = 19*20 + 4; // third Saturday, four earlier weekend dates
  values.fill(30,index,index+3);
  const {a,p,issues} = historical({start,values,minutes:72,sampled:true});
  const t = p.timeline;
  const [local,similar] = t.events;
  assert.equal(t.events.length,2);
  assert.equal(t.weekend.matched,80);
  assert.equal(t.weekend.comparable,160);
  assert.equal(local.kind,"change");
  assert.equal(local.referenceEnd-local.referenceStart,18*72*minute);
  assert.equal(similar.kind,"baseline");
  assert.equal(similar.start,local.start);
  assert.equal(similar.confirmed,local.confirmed);
  assert.deepEqual(similar.referenceTimes,[5,6,12,13].map(d=>a.start+d*day+4*72*minute));
  assert.equal(similar.referenceStart,null);
  assert.equal(similar.n,4);
  assert.deepEqual([similar.count,similar.peak,similar.delta],[3,similar.start,25]);
  assert.equal(p.ref.get(similar.start).n,4);
  assert.equal(p.pairs.count,140);
  assert.equal(issues.find(issue=>issue.key==="shift").run,p.runs[0]);
  assert.ok(a.rows.every(r=>!r.hours));
});

function weekdaySlots({missingDay=-1,missingSlot=-1}={}) {
  const rows=[], membership=new Map();
  const prior=[20,5,80,25,20,20], observed=[20,25,96,65,20,20];
  for (let d=0;d<5;d++) {
    for (const [i,value] of (d===4 ? observed : prior).entries()) {
      const t = monday + d*day + i*20*minute;
      if (d===missingDay && i===missingSlot) continue;
      rows.push({t,pm25:value});
      membership.set(t,{pm25:pm});
    }
  }
  return { a:{sampled:true,stepMinutes:20,rows}, membership, p:{...defaults,pm25:200} };
}

test("the largest signed departure uses that slot's center and discloses its distinct source windows", () => {
  const {a,membership,p} = weekdaySlots();
  const {timeline:t,runs} = profile(a,"pm25",p,membership);
  const e = t.firstBaseline;
  const at = i=>monday+4*day+i*20*minute;
  assert.equal(t.firstChange,null); // non-consecutive slots are not a local history
  assert.deepEqual([e.start,e.n,e.center,e.limit,e.confirmed,e.recovered],[at(1),4,5,20,at(3),at(4)]);
  assert.deepEqual([e.peak,e.peakValue,e.peakCenter,e.peakLimit,e.delta],[at(3),65,25,40,40]);
  assert.deepEqual(e.referenceTimes,[4,3,2,1].map(n=>at(1)-n*day));
  assert.deepEqual(e.peakReferenceTimes,[4,3,2,1].map(n=>at(3)-n*day));
  assert.deepEqual([e.start,e.peak,e.count,e.delta],[runs[0].start,runs[0].peak,runs[0].count,runs[0].delta]);
});

test("a missing same-slot reference is not evidence of recovery or an exact onset", () => {
  for (const i of [0,4]) {
    const {a,membership,p} = weekdaySlots({missingDay:1,missingSlot:i});
    const e = profile(a,"pm25",p,membership).timeline.firstBaseline;
    if (i===0) assert.deepEqual([e.left,e.leftReason],["gap","reference"]);
    else assert.deepEqual([e.status,e.reason,e.recovered],["interrupted","reference",null]);
  }
});

test("missing device identity, reversed rows and duplicate wall slots cannot generate a timeline", () => {
  const {a,membership,p} = weekdaySlots();
  assert.deepEqual(profile(a,"pm25",p).timeline.events,[]);
  for (const rows of [a.rows.slice().reverse(),a.rows.concat(a.rows.at(-1))]) {
    const t = profile({...a,rows},"pm25",p,membership).timeline;
    assert.deepEqual(t.events,[]);
    assert.equal(t.latest,null);
  }
});

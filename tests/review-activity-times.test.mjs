import { test } from "node:test";
import assert from "node:assert/strict";
import { meetingWindow, planMeeting } from "../web/src/twin/data/meeting-plan.js";
import { planActivity } from "../web/src/twin/data/activity-plan.js";
import { activityTimes } from "../web/src/twin/data/activity-times.js";

const minute = 60000;
const origin = Date.parse("2026-12-15T07:30:00+08:00");
const at = m => origin+m*minute;
const iso = m => new Date(at(m)).toISOString();
const now = at(2);
const offsets = result => result.options.map(o=>(o.start-origin)/minute);
const defaults = [430,450,500,550,600,650,700,750,820,500];
const steady = Array(10).fill(450);

function fixture({co2=defaults,temperature,humidity,people=6,high=false,requested=60,off=false}={}) {
  const entry = values => ({quality:{grade:"good"},now:{t:iso(0),value:values[0]},
    points:values.map((value,i)=>({t:iso(30*(i+1)),leadMinutes:30*(i+1),value,p80:[value-14,value+14]}))});
  const fc = {generatedAt:iso(1),type:"forecast",targets:{
    co2:entry(co2),temperature:entry(temperature??co2.map(()=>24)),humidity:entry(humidity??co2.map(()=>55)),
  }};
  const rec = {
    generatedAt:iso(1),status:off?"ahu-off":"ok",
    ahu:{running:!off,nextStart:iso(30),nextStop:iso(30*co2.length),ppmAtNextStart:450},
    assumptions:{outdoorPpm:430,volumeM3:280,generationLpsPerPerson:.005,
      existingLps:90,maxLps:300,maxFlowChangeFraction:.1,minPerPersonLps:2.5,minPerAreaLps:.3,
      floorAreaM2:46.6,targetPpm:750,limitPpm:800,optimizer:"dp",plantCop:4.5},
  };
  const win = meetingWindow({rec,fc,now,kind:"live",connected:true,replay:false});
  const p = planMeeting(win,{start:at(requested),people,duration:60,high});
  return {win,p,settings:{flex:30,spread:10,fc,meetings:[],now}};
}

test("each alternative matches a fresh single-slot meeting and dispatch, including a restart",async()=>{
  const {win,p,settings} = fixture({off:true,high:true});
  const before = structuredClone({win,p,settings});
  const result = await activityTimes(win,p,settings);
  assert.equal(result.checked,7);
  assert.equal(result.conflicts,0);
  assert.equal(result.invalid,0);
  assert.equal(win.starts[0].source,"restart");
  assert.equal(p.initial,464);
  assert.equal(result.options.length,6);
  assert.ok(!offsets(result).includes(60)); // current
  assert.ok(!offsets(result).includes(240)); // high arrival, misses the target
  assert.ok(!offsets(result).includes(270)); // 30 min only before stop
  for (const opt of result.options) {
    const p2 = planMeeting(win,{start:opt.start,people:p.people,duration:p.duration});
    const best = planActivity(win,p2,settings).best;
    assert.equal(opt.worst,best.worst);
    assert.equal(opt.margin,best.margin);
    assert.equal(opt.volume,best.volume);
    assert.equal(opt.duration,best.duration);
    assert.ok(opt.volume<=324 && opt.worst<=750+1e-6);
    assert.equal(opt.climate.outside,false);
    assert.equal(opt.climate.perM3,null);
  }
  assert.deepEqual({win,p,settings},before);
});

test("sort by longest time together before air, retain all arrivals and respect refusal to split",async()=>{
  const {win,p,settings} = fixture();
  const x = await activityTimes(win,p,settings);
  assert.deepEqual(offsets(x),[30,90,120,150,180,210]);
  assert.deepEqual(x.options.map(row=>row.duration),[60,60,60,60,45,45]);
  assert.ok(x.options[4].volume<x.options[0].volume);
  const y = await activityTimes(win,p,{...settings,flex:0});
  assert.equal(y.checked,x.checked);
  assert.deepEqual(offsets(y),[30,90,120,150]);
  const other = fixture({people:8});
  const z = await activityTimes(other.win,other.p,{...other.settings,flex:0});
  assert.equal(z.checked,7);
  assert.deepEqual(z.options,[]);
});

test("thermal outlook separates within-band, missing tail and out-of-band, then resolves ties by clock",async()=>{
  const {win,p,settings} = fixture({requested:120,co2:steady,temperature:[30,24,24,24,24,24,24,24]});
  const result = await activityTimes(win,p,settings);
  assert.deepEqual(offsets(result),[90,150,60,180,210,240,30]);
  assert.deepEqual(result.options.map(x=>x.climate.outside),[false,false,false,false,null,null,true]);
  assert.equal(result.options.at(-1).climate.temp[1],30);
  assert.equal(result.options[4].climate.temp,null);
});

test("busy time after a candidate's shorter ending still blocks it, adjacent events do not",async()=>{
  const {win,p,settings} = fixture({people:8,co2:steady});
  const meetings = [{start:iso(140),end:iso(150),title:"never expose calendar details"}];
  const base = await activityTimes(win,p,settings);
  assert.equal(base.options.find(row=>row.start===at(90)).duration,45);
  const x = await activityTimes(win,p,{...settings,meetings});
  assert.equal(x.checked,5);
  assert.equal(x.conflicts,2);
  assert.ok(!offsets(x).includes(90));
  assert.ok(!offsets(x).includes(120));
  assert.ok(offsets(x).includes(150));
  assert.doesNotMatch(JSON.stringify(x),/calendar details/);
  win.starts.find(slot=>slot.t===at(30)).busy = true;
  win.starts.find(slot=>slot.t===at(240)).available = false;
  const y = await activityTimes(win,p,{...settings,meetings});
  assert.equal(y.conflicts,4);
  assert.equal(y.checked,3);
});

test("malformed events, stale or demo data, missing future coverage and inconsistent clocks fail closed",async()=>{
  const {win,p,settings} = fixture();
  const skip = {options:[],invalid:1,conflicts:0,checked:0};
  for (const meetings of [null,undefined,{},[null],[{start:iso(30).slice(0,-1),end:iso(90)}],
    [{start:iso(90),end:iso(80)}],[{start:iso(90),end:""}]]) {
    assert.deepEqual(await activityTimes(win,p,{...settings,meetings}),skip);
  }
  for (const patch of [{now:at(27)},{now:at(0)},{now:at(60)},{fc:null},
    {flex:45},{spread:25},{fc:{...settings.fc,generatedAt:iso(2)}},
    {fc:{...settings.fc,demo:true}},{fc:{...settings.fc,outdoor:{source:"demo"}}}])
    assert.deepEqual(await activityTimes(win,p,{...settings,...patch}),skip);
  for (const w of [null,{...win,demo:true},{...win,kind:"demo"},{...win,replay:true},
    {...win,connected:false},{...win,starts:[...win.starts,win.starts[0]]}])
    assert.deepEqual(await activityTimes(w,p,settings),skip);
  assert.deepEqual(await activityTimes(win,{...p,initial:p.initial+1},settings),skip);
  assert.deepEqual(await activityTimes(win,{...p,slot:win.starts[0]},settings),skip);
  // A replaced opening or dropped upper value cannot quietly gain a more
  // permissive decision while the other valid alternatives remain available.
  win.starts[0].upper = null;
  const x = await activityTimes(win,p,settings);
  assert.equal(x.invalid,1);
  assert.equal(x.checked,6);
  assert.ok(!offsets(x).includes(30));
});

test("a cancelled search yields before scanning and cannot return a partial list",async()=>{
  const {win,p,settings} = fixture();
  const abort = new AbortController();
  const running = activityTimes(win,p,{...settings,signal:abort.signal});
  abort.abort();
  await assert.rejects(running,{name:"AbortError"});
  await assert.rejects(activityTimes(win,p,{...settings,signal:abort.signal}),{name:"AbortError"});
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { meetingWindow, planMeeting, arrivalCeiling } from "../web/src/twin/data/meeting-plan.js";

// Synthetic Tuesday 20:00 HKT. Meeting times deliberately cross HK midnight
// and do not depend on the machine's local zone or actual clock.
const minute = 60000;
const origin = Date.UTC(2026, 8, 8, 12);
const at = m => origin + m * minute;
const iso = m => new Date(at(m)).toISOString();
const first = at(720);
const last = at(1320);
const rooms = [190, 235, 280];

function fixture() {
  const schedule = {weekday:[["08:00","18:00"]], weekend:[]};
  const assumptions = {
    basis:"schedule", outdoorPpm:430, volumeM3:280, generationLpsPerPerson:.005,
    limitPpm:800, targetPpm:750, existingLps:90, maxLps:300, maxFlowChangeFraction:.1,
    minPerPersonLps:2.5, minPerAreaLps:.3, floorAreaM2:46.6, plantCop:4.5,
    ahuOffLps:22, ahuSchedule:schedule, ahuScheduleSource:"inferred",
  };
  const rec = {
    type:"recommendation", status:"ahu-off", generatedAt:iso(1), horizonMinutes:60, assumptions,
    co2:{current:600,limit:800}, calendar:[],
    ahu:{running:false, nextStart:iso(720), nextStop:iso(1320), source:"inferred",
      schedule, ppmAtNextStart:450, assumedLps:90, offLps:22},
  };
  const points = [[10,580,610],[60,520,580],[180,480,530],[360,460,500],
    [480,450,480],[720,450,480],[1080,570,660],[1440,590,690]]
    .map(([leadMinutes,value,upper])=>({leadMinutes,t:iso(leadMinutes),value,p80:[value-20,upper]}));
  const co2 = {now:{t:iso(0),value:600}, quality:{grade:"good",ageMinutes:0,completeness:1,sensors:5}, points};
  const fc = {type:"forecast", generatedAt:iso(2), targets:{co2}};
  return {rec,fc,now:at(3),kind:"live",connected:true,replay:false};
}
const request = {start:first, people:8, duration:60, high:false};

// Independent forward check. Use the analytic increment of excess above
// outdoor air. A zero-flow interval has a linear source term. No production
// integrator, controller, ranking or inverse solver is called in this oracle.
function worst(flow, people, a, initial) {
  let peak = initial;
  for (const v of rooms) {
    let excess = initial - a.outdoorPpm;
    const source = people * a.generationLpsPerPerson * 1e6;
    for (const q of flow) {
      excess += q === 0 ? .06 * source / v : (source/q - excess) * -Math.expm1(-.06*q/v);
      peak = Math.max(peak, a.outdoorPpm + excess);
    }
  }
  return peak;
}

test("off-hours planning needs a current live bridge, an off period and a real upcoming interval",()=>{
  const base = fixture();
  for(const value of [undefined,null,{},[]]) assert.equal(meetingWindow(value),null);
  for (const patch of [{rec:null},{connected:false},{connected:"true"},{replay:true},{kind:"demo"},{kind:"file"},
    {now:at(40)}, {now:at(0)}, {now:NaN}, {now:Infinity}]) {
    assert.equal(meetingWindow({...base,...patch}),null);
  }
  for (const edit of [
    r=>r.status="no-data", r=>r.ahu.running=true, r=>r.ahu=null,
    r=>r.ahu.nextStart=null, r=>r.ahu.nextStart=iso(-10),
    r=>r.ahu.nextStop=iso(720), r=>r.ahu.nextStop=iso(710), r=>r.ahu.nextStop=iso(749),
    r=>r.ahu.nextStop=iso(720+1441), r=>r.ahu.nextStop="missing", r=>r.generatedAt="invalid",
    r=>r.assumptions=null,
  ]) {
    const input = fixture();
    edit(input.rec);
    assert.equal(meetingWindow(input),null,String(edit));
  }
});

test("an invalid physical model never yields an actionable meeting result",()=>{
  for (const change of [{generationLpsPerPerson:0},{existingLps:301},{maxLps:-1},
    {volumeM3:NaN},{targetPpm:800},{minPerPersonLps:null},{minPerAreaLps:-1},
    {maxFlowChangeFraction:-1},{maxFlowChangeFraction:1.05},{outdoorPpm:Infinity},
    {existingLps:"90"},{maxLps:0},{limitPpm:749},{floorAreaM2:0}]) {
    const input=fixture();
    Object.assign(input.rec.assumptions,change);
    assert.equal(meetingWindow(input),null,JSON.stringify(change));
  }
});

test("the window interpolates both CO₂ and its upper bound from observation time and never extrapolates",()=>{
  const input=fixture();
  const before=structuredClone(input);
  const window=meetingWindow(input);
  assert.equal(window.starts[0].t,first);
  assert.equal(window.stop,last);
  const nine=window.starts.find(p=>p.t===at(780));
  assert.ok(nine);
  assert.equal(nine.ppm,470);
  assert.equal(nine.upper,510);
  const high=planMeeting(window,{...request,start:nine.t,high:true});
  assert.equal(high.initial,510);
  assert.equal(planMeeting(window,{...request,start:nine.t}).initial,470);
  assert.deepEqual(input,before);
  const co2=input.fc.targets.co2;
  co2.points=co2.points.filter(p=>p.leadMinutes<=1080);
  const short=meetingWindow(input);
  assert.ok(short.starts.every(p=>p.t<=at(1080)));
  assert.equal(planMeeting(short,{...request,start:at(1140)}),null);
});

test("an opening-only estimate cannot be carried forward as a full-day forecast",()=>{
  const input=fixture();
  input.fc=null;
  const window=meetingWindow(input);
  assert.equal(window.starts.length,1);
  assert.equal(window.starts[0].t,first);
  assert.equal(window.starts[0].ppm,450);
  assert.notEqual(window.starts[0].ppm,input.rec.co2.current);
  assert.equal(planMeeting(window,{...request,high:true}),null);
  assert.equal(planMeeting(window,{...request,start:first+minute*60}),null);
  input.rec.ahu.ppmAtNextStart=null;
  assert.equal(meetingWindow(input),null);
});

test("old, future, bad-quality or misaligned forecasts leave only a valid restart estimate",()=>{
  for (const edit of [
    f=>f.generatedAt=iso(-30), f=>f.generatedAt=iso(5), f=>f.generatedAt=iso(-1),
    f=>f.targets.co2.quality.grade="poor", f=>f.targets.co2.now.t=iso(-60),
    f=>f.targets.co2.points[0].t=iso(11), f=>f.targets.co2.points[0].leadMinutes="10",
    f=>f.targets.co2.points[1]=null, f=>f.targets.co2.points=null,
    f=>f.targets.co2.now.value=6000, f=>f.targets.co2.now.value=-20,
    f=>f.targets.co2.points[1]=structuredClone(f.targets.co2.points[0]),
  ]) {
    const input=fixture();
    edit(input.fc);
    const window=meetingWindow(input);
    assert.equal(window.starts.length,1,String(edit));
    assert.equal(window.starts[0].source,"restart");
    assert.equal(window.starts[0].upper,null);
  }
  const damaged=fixture();
  damaged.fc.targets.co2.points.find(p=>p.leadMinutes===1080).p80=[580,600];
  const window=meetingWindow(damaged);
  assert.ok(window.starts.find(p=>p.t===at(780)));
  assert.equal(planMeeting(window,{...request,start:at(780),high:true}),null);
});

test("out-of-domain restart values are rejected and an invalid forecast interval cannot be interpolated",()=>{
  for (const invalid of [NaN, Infinity, "450", -11, 379, 5001]) {
    const input=fixture();
    input.fc=null;
    input.rec.ahu.ppmAtNextStart=invalid;
    assert.equal(meetingWindow(input),null,String(invalid));
  }
  for (const edit of [
    points=>points.splice(points.findIndex(p=>p.leadMinutes===1080),1),
    points=>points.find(p=>p.leadMinutes===1080).value=5100,
    points=>points.find(p=>p.leadMinutes===1080).value=null,
  ]) {
    const input=fixture();
    edit(input.fc.targets.co2.points);
    const window=meetingWindow(input);
    assert.ok(window.starts[0].source==="restart");
    assert.ok(!window.starts.find(p=>p.t===at(780)));
    assert.equal(planMeeting(window,{...request,start:at(780)}),null);
  }
  for (const badBand of [[500,9000],[-5,600],[500,560],[580,590],[500],[500,600,700],null]){
    const input=fixture();
    input.fc.targets.co2.points.find(p=>p.leadMinutes===1080).p80=badBand;
    const nine=meetingWindow(input).starts.find(p=>p.t===at(780));
    assert.equal(nine.ppm,470);
    assert.equal(nine.upper,null);
  }
});

test("missing or nonphysical temperature and humidity do not invent a comfort response",()=>{
  const input=fixture();
  function target(center,tail) {
    return {now:{t:iso(0),value:center},quality:{grade:"good"},
      points:[{leadMinutes:720,t:iso(720),value:center},{leadMinutes:1080,t:iso(1080),value:tail}]};
  }
  input.fc.targets.temperature=target(24,27);
  input.fc.targets.humidity=target(50,62);
  const nine=meetingWindow(input).starts.find(p=>p.t===at(780));
  assert.equal(nine.temp,24.5);
  assert.equal(nine.rh,52);
  input.fc.targets.temperature.points[1].value=-200;
  input.fc.targets.humidity.points[1].value=120;
  const window=meetingWindow(input);
  const damaged=window.starts.find(p=>p.t===at(780));
  assert.equal(damaged.temp,null);
  assert.equal(damaged.rh,null);
  const plan=planMeeting(window,{...request,start:at(780)});
  assert.equal(plan.r.current.comfort,null);
  assert.equal(plan.r.grid.priced,false);
});

test("a long weekend cannot stretch either the restart simulation or the 24 h forecast",()=>{
  const input=fixture();
  input.rec.ahu.nextStart=iso(60*80);
  input.rec.ahu.nextStop=iso(60*80+600);
  assert.equal(meetingWindow(input).starts.length,1);
  input.rec.ahu.nextStart=iso(60*81);
  assert.equal(meetingWindow(input),null);
});

test("during operation the next future half hour starts a scenario and the stop is a hard boundary",()=>{
  const input=fixture();
  input.rec.status="ok";
  Object.assign(input.rec.ahu,{running:true,nextStop:iso(120),ppmAtNextStart:null});
  const window=meetingWindow(input);
  assert.equal(window.off,false);
  assert.deepEqual(window.starts.map(p=>p.t),[at(30),at(60),at(90)]);
  assert.equal(window.starts[0].source,"forecast");
  assert.equal(planMeeting(window,{...request,start:at(90),duration:45}),null);
  const p=planMeeting(window,{...request,start:at(90),duration:30});
  assert.equal(p.end,at(120));
  assert.equal(p.r.slots.length,30);
  const q=planMeeting(window,{...request,start:at(60),duration:45});
  assert.equal(q.end,at(105));
  assert.equal(q.r.slots.length,45);
  assert.ok(Math.abs(q.r.current.volume-90*.06*45)<1e-7);
});

test("meeting input rejects invalid headcounts, times and durations without rounding or truncation",()=>{
  const window=meetingWindow(fixture());
  for (const invalid of [undefined,null,{},[],{starts:null},{starts:[]}]){
    assert.equal(planMeeting(window,invalid),null);
    assert.equal(planMeeting(invalid,request),null);
  }
  assert.equal(planMeeting({...window,starts:[null]},request),null);
  for (const people of [0,-1,1.5,11,NaN,Infinity,"8",null]) {
    assert.equal(planMeeting(window,{...request,people}),null);
  }
  for (const duration of [0,-1,10,29,30.5,50,61,90,NaN,Infinity,"60",null]) {
    assert.equal(planMeeting(window,{...request,duration}),null);
  }
  for (const start of [first-minute, last, first+1, NaN, Infinity, null]) {
    assert.equal(planMeeting(window,{...request,start}),null);
  }
  for (const high of [0,1,"false",null])assert.equal(planMeeting(window,{...request,high}),null);
  assert.ok(planMeeting(window,{...request,people:1}));
  const full=planMeeting(window,{...request,people:10});
  assert.ok(full);
  assert.equal(full.r.current.plusOne,undefined);
  assert.equal(full.r.options.reserve,undefined);
});

test("fixed-flow headcount uses all three volumes and minute peaks, with no future electricity credit",()=>{
  const window=meetingWindow(fixture());
  const result=planMeeting(window,request);
  const {a}=window;
  const q=Array(60).fill(a.existingLps);
  assert.deepEqual(result.r.current.flow,q);
  assert.equal(result.r.current.kwh,null);
  assert.equal(result.r.options.cooling,undefined);
  assert.equal(result.r.current.paths.length,3);
  assert.ok(Math.abs(result.r.current.worst-worst(q,8,a,result.initial))<1e-7);
  for (const [limit,n] of [[a.targetPpm,result.capacity.target],[a.limitPpm,result.capacity.limit]]) {
    assert.ok(worst(q,n,a,result.initial)<=limit);
    assert.ok(worst(q,n+1,a,result.initial)>limit);
  }
  assert.equal(result.capacity.target,6);
  assert.equal(result.capacity.limit,8);
  const raised=planMeeting(window,{...request,high:true});
  assert.equal(raised.initial,480);
  assert.equal(raised.capacity.target,6);
  assert.equal(raised.capacity.limit,7);
  const restricted=fixture();
  restricted.rec.assumptions.existingLps=20;
  const limited=planMeeting(meetingWindow(restricted),{...request,duration:30});
  // 20 L/s leaves 6.02 L/s after area ventilation, enough for two people.
  assert.equal(limited.capacity.target,2);
  assert.equal(limited.capacity.limit,2);
});

test("starting above the ceiling admits zero people even if the concentration later drops",()=>{
  const input=fixture();
  input.rec.ahu.ppmAtNextStart=825;
  const result=planMeeting(meetingWindow(input),{...request,people:1});
  assert.equal(result.initial,825);
  assert.equal(result.capacity.target,0);
  assert.equal(result.capacity.limit,0);
  assert.equal(result.r.current.worst,825);
  assert.equal(result.r.grid.within,0);
  assert.equal(result.r.options.target,undefined);
});

test("all displayed alternatives reproduce independently and the extra arrival is counted only once",()=>{
  const window=meetingWindow(fixture());
  const {r,initial,ceilings}=planMeeting(window,request);
  for (const [key,option] of Object.entries(r.options)) {
    const {flow}=option;
    assert.ok(Math.abs(worst(flow,8,window.a,initial)-option.worst)<1e-7,key);
    assert.ok(Math.abs(worst(flow,9,window.a,initial)-option.plusOne)<1e-7,key);
    for(const [type,limit] of [["target",750],["limit",800]]){
      const cap=ceilings[key][type];
      assert.ok(worst(flow,8,window.a,cap)<=limit+1e-8,key);
      assert.ok(worst(flow,8,window.a,cap+1)>limit+1e-8,key);
    }
  }
  assert.ok(r.options.target.worst<=750);
  assert.ok(r.options.reserve.plusOne<=750);
});

test("inverse arrival ceiling is the greatest integer safe for every intermediate minute in all rooms",()=>{
  const a=fixture().rec.assumptions;
  for (const [blocks,people,threshold,expected] of [
    [[90,90,90,90,90,90],7,750,439],
    [[45,60,75,90,105,135],7,750,509],
    [[30,60,90,120,150,180],8,750,504],
    [[0,0,90,90,90,90],5,750,592],
    [[90,90,90,90,90,90],5,750,750],
    [[90,90,90,90,90,90],8,800,464],
  ]) {
    const flow=blocks.flatMap(q=>Array(10).fill(q));
    const c=arrivalCeiling(flow,people,a,threshold);
    assert.ok(Number.isInteger(c));
    assert.equal(c,expected);
    assert.ok(worst(flow,people,a,c)<=threshold+1e-8);
    assert.ok(worst(flow,people,a,c+1)>threshold+1e-8);
  }
});

test("restart, forecast and upper starts replay the selected flow without re-optimising",()=>{
  const input=fixture();
  input.rec.ahu.ppmAtNextStart=463;
  const win=meetingWindow(input);
  for(const settings of [{},{alternative:true},{high:true}]){
    const p=planMeeting(win,{...request,...settings});
    assert.equal(p.initial,settings.high?480:settings.alternative?450:463);
    assert.equal(p.sensitivity.length,2);
    assert.deepEqual([p.initial,...p.sensitivity.map(s=>s.ppm)].sort(),[450,463,480]);
    for(const [k,item] of Object.entries(p.r.options)){
      for(const row of p.sensitivity){
        assert.ok(Math.abs(worst(item.flow,8,win.a,row.ppm)-row.peaks[k])<1e-8);
      }
      if(!item.plusOneFloor)continue;
      const max=p.ceilings[k].spare;
      assert.ok(worst(item.flow,9,win.a,max)<=750+1e-8);
      assert.ok(worst(item.flow,9,win.a,max+1)>750+1e-8);
    }
  }
  assert.equal(planMeeting(win,{...request,high:true,alternative:true}),null);
  assert.equal(planMeeting(win,{...request,alternative:"true"}),null);
  assert.equal(planMeeting(win,{...request,start:at(780),alternative:true}),null);
});

test("a timestamp without a time zone cannot shift a site meeting to the visitor's zone",()=>{
  const input=fixture();
  input.rec.ahu.nextStart=input.rec.ahu.nextStart.replace("Z","");
  assert.equal(meetingWindow(input),null);
  const other=fixture();
  other.fc.generatedAt=other.fc.generatedAt.replace("Z","");
  assert.equal(meetingWindow(other).starts.length,1);
});

test("the activity panel and briefing show missing PM without inventing a reading in any language", async t => {
  globalThis.window={location:{search:""},matchMedia:()=>({matches:false,addEventListener(){}}),addEventListener(){}};
  globalThis.document={activeElement:null};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  const {mountMeeting,explainMeeting}=await import("../web/src/twin/ui/meeting-planner.js");
  const {getLang,setLang}=await import("../web/src/twin/i18n.js");
  const previous=getLang();
  t.after(()=>setLang(previous));
  const win=meetingWindow(fixture());
  for(const [lang,missing] of [["zh","PM₂.₅ 暂缺"],["zh-Hant","PM₂.₅ 暫缺"],["en","PM₂.₅ unavailable"]]){
    setLang(lang);
    const host={parentNode:{querySelector:()=>null},querySelector:()=>null,contains:()=>false,addEventListener(){},clientWidth:360};
    mountMeeting(host,win,null);
    assert.ok(host.innerHTML.includes("<span>"+missing+"</span>"));
    assert.match(host.innerHTML,/data-mp-verify/);
    assert.match(host.innerHTML,/data-ac-plot/);
    const answer=explainMeeting(host);
    assert.ok(answer.text.includes(missing));
    assert.doesNotMatch(answer.text,/— µg\/m³/);
    assert.deepEqual(answer.followups,["case-pm25"]);
  }
});

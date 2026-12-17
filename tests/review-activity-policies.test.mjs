import { test } from "node:test";
import assert from "node:assert/strict";
import { meetingWindow, planMeeting } from "../web/src/twin/data/meeting-plan.js";
import { activityClimate, activityPolicies } from "../web/src/twin/data/activity-policies.js";
import { optimizeDynamic } from "../scripts/strategy/optimizer.mjs";

// Wall clock crosses UTC midnight. No system clock, timezone or runtime
// sample is used. The mock recommendation deliberately contains an unrelated
// issued schedule which must not be transplanted into the requested meeting.
const minute = 60000;
const origin = Date.parse("2026-12-15T07:30:00+08:00");
const at = m => origin+m*minute;
const iso = m => new Date(at(m)).toISOString();
const now = at(2);
const settings = {spread:10,flex:30};
const close = (x,y) => assert.ok(Math.abs(x-y)<1e-7,`${x} vs ${y}`);
function fixture(optimizer="dp") {
  const entry = values => ({
    quality:{grade:"good"},now:{t:iso(0),value:values[0]},
    points:[30,60,75,90].map((leadMinutes,i)=>({
      t:iso(leadMinutes),leadMinutes,value:values[i+1],
      p80:[values[i+1]-10,values[i+1]+10],
    })),
  });
  const fc = {generatedAt:iso(1),targets:{
    co2:entry([490,470,480,490,500]),
    temperature:entry([20,24,23,26,31]),
    humidity:entry([70,50,62,65,54]),
  }};
  const rec = {
    generatedAt:iso(1),status:"ahu-off",airflow:{plan:[{t:iso(1),lps:300}]},
    occupancy:{forecast:[{t:iso(1),n:1},{t:iso(120),n:1}]},
    assumedLps:90,ahu:{running:false,nextStart:iso(30),nextStop:iso(630),ppmAtNextStart:450},
    assumptions:{
      outdoorPpm:430,volumeM3:280,generationLpsPerPerson:.005,
      existingLps:90,maxLps:300,maxFlowChangeFraction:.1,minPerPersonLps:2.5,
      minPerAreaLps:.3,floorAreaM2:46.6,targetPpm:750,limitPpm:800,optimizer,plantCop:4.5,
    },
  };
  const w = meetingWindow({rec,fc,now,kind:"live",connected:true,replay:false});
  const p = planMeeting(w,{people:8,start:at(30),duration:60});
  const weather = {temperature:30,humidity:75,receivedAt:iso(-10),source:"weather"};
  return {w,p,fc,weather};
}

// Reference exact one-minute equation for this test room and G=0.005 L/s.
function next(c,q,volume=280,n=8) {
  return c + (430+5000*n/q-c)*-Math.expm1(-.06*q/volume);
}
function curve(flow,initial,volume,factor=1,n=8) {
  const c = [initial];
  for (const q of flow) c.push(next(c.at(-1),Math.min(300,q*factor),volume,n));
  return c;
}

test("all four policies use the meeting's real UTC start, total attendance and exact occupied duration",()=>{
  const {w,p} = fixture();
  const before = structuredClone({w,p});
  assert.equal(p.start,Date.parse("2026-12-15T00:00:00Z"));
  assert.equal(p.initial,450);
  for (const duration of [30,45,60]) {
    const rows = activityPolicies(w,p,duration,settings);
    assert.deepEqual(rows.map(r=>r.method),["fixed","feedback","planned","hybrid"]);
    const [fixed,feedback,planned,hybrid] = rows;
    assert.deepEqual(fixed.flow,Array(duration).fill(90));
    assert.ok(planned.flow.some(q=>q!==300));
    assert.ok(planned.flow.every(q=>Number.isInteger(q/15)));
    assert.ok(hybrid.maxJump<=30+1e-6);
    assert.ok(hybrid.rampMet);
    let ppm = 450, q;
    for (let i=0; i<duration; i++) {
      if (i%10===0) q = 33.98+Math.max(0,Math.min(1,(ppm-750)/50))*(300-33.98);
      close(feedback.flow[i],q);
      ppm = next(ppm,q);
    }
    for (const row of rows) {
      assert.equal(row.flow.length,duration);
      assert.equal(row.envelope.length,duration+1);
      assert.equal(row.asyncMinutes,60-duration);
      assert.equal(row.total,27);
      close(row.volume,row.flow.reduce((s,q)=>s+q*60/1000,0));
      for (const path of row.paths) {
        const expected = curve(row.flow,450,path.volumeM3);
        assert.equal(path.points.length,duration+1);
        path.points.forEach((point,i)=>{
          assert.equal(point.t,at(30+i));
          close(point.ppm,expected[i]);
        });
      }
      const forecasts = [450,470,480].flatMap(c=>[190,235,280].flatMap(v=>
        [.9,1,1.1].map(f=>curve(row.flow,c,v,f))));
      close(row.worst,Math.max(...forecasts.flat()));
      row.envelope.forEach((pt,i)=>{
        assert.equal(pt.t,at(30+i));
        close(pt.ppm,Math.max(...forecasts.map(seq=>seq[i])));
      });
    }
  }
  assert.deepEqual({w,p},before);
});

test("unsupported or missing service optimizers omit planned control and never borrow a stale trajectory",()=>{
  const {w,p} = fixture("bisection");
  const rows = activityPolicies(w,p,60,settings);
  const plan = rows.find(row=>row.method==="planned");
  assert.equal(new Set(plan.flow).size,1);
  const q = plan.flow[0];
  assert.ok(q>33.98 && q<300);
  assert.ok(Math.max(...curve(plan.flow,450,280))<=750);
  assert.ok(Math.max(...curve(Array(60).fill(q-.25),450,280))>750);
  for (const optimizer of [null,undefined,"legacy","DP"]) {
    w.a.optimizer = optimizer;
    assert.deepEqual(activityPolicies(w,p,45,settings).map(x=>x.method),["fixed","feedback","hybrid"]);
  }
  assert.deepEqual(activityPolicies(w,p,45,{...settings,flex:0}),[]);
  assert.deepEqual(activityPolicies(w,p,30,{...settings,flex:15}),[]);
  assert.deepEqual(activityPolicies(w,p,65,settings),[]);
  assert.deepEqual(activityPolicies(w,null,45,settings),[]);
  assert.deepEqual(activityPolicies(null,p,45,settings),[]);
  assert.deepEqual(activityPolicies(w,p,45,null),[]);
});

// Exhaust all 2^5 command strings independently of the strategy service.
// 60/120 L/s and a nonzero cooling price make charging the last five minutes
// as a ten-minute block choose a different schedule. The group remains fixed.
function bestTinyDP(chargeWholeTail) {
  const scores = [];
  for (let mask=0; mask<32; mask++) {
    const flow = [];
    let cost = 0, ppm = 480, previous = 60;
    for (let i=0; i<5; i++) {
      const seconds = i===4 ? 300 : 600;
      const q = mask>>i&1 ? 120 : 60;
      let peak = -Infinity;
      for (let m=0; m<seconds/60; m++) {
        ppm = next(ppm,q,190,7);
        peak = Math.max(peak,ppm);
      }
      const charged = chargeWholeTail ? 600 : seconds;
      const outdoorM3 = q*charged/1000;
      const coolingKwh = outdoorM3*1.2*1/3600;
      cost += coolingKwh + q*1e-4*charged/600 + .02*Math.abs(q-previous)/120 + 1000*Math.max(0,peak-750);
      flow.push(q);
      previous = q;
    }
    scores.push({flow,cost});
  }
  return scores.sort((a,b)=>a.cost-b.cost)[0].flow;
}

test("the DP final hold ends at minute 45, including its exact price and occupancy reads",()=>{
  const config = {
    co2:{targetPpm:750,generationLpsPerPerson:.005,outdoorPpm:430},
    room:{volumeM3:190,floorAreaM2:46.6},
    ventilation:{damperCurve:[[0,0],[100,120]],damperStepPct:50,damperMaxPct:100,
      damperMinPct:50,perAreaLps:.3,perPersonLps:2.5},
    optimizer:{dpSmoothingWeight:.02,dpCo2BinPpm:2},energy:{airDensityKgM3:1.2},
    horizon:{stepMinutes:10,simulationStepMinutes:1},
  };
  const reads = new Set();
  const plan = optimizeDynamic({
    config,nowMs:at(30),horizonMinutes:45,startPpm:480,enthalpyDeltaKjPerKg:1,previousDamperPct:50,
    occupancyAt:t=>{ reads.add(t); return 7; },
  });
  assert.deepEqual([...reads].sort((a,b)=>a-b),Array.from({length:45},(_,i)=>at(30+i)));
  assert.deepEqual(plan.plan.map(x=>x.t),[30,40,50,60,70].map(at));
  const best = bestTinyDP(false);
  assert.notDeepEqual(best,bestTinyDP(true));
  assert.deepEqual(plan.plan.map(x=>x.lps),best);
  const expected = curve(best.flatMap(q=>Array(10).fill(q)).slice(0,45),480,190,1,7);
  assert.equal(plan.trajectory.length,46);
  plan.trajectory.forEach((pt,i)=>{
    assert.equal(pt.t,at(30+i));
    close(pt.ppm,expected[i]);
  });
  close(plan.peak,Math.max(...expected));
});

test("comfort checks every occupied minute and excludes the suffix after the negotiated end",()=>{
  const {w,p,fc,weather} = fixture();
  const f = d=>activityClimate(w,p,d,fc,weather,now);
  assert.deepEqual(f(30).temp,[23,24]);
  assert.deepEqual(f(30).rh,[50,62]);
  assert.equal(f(30).outside,false);
  const mid = f(45);
  assert.deepEqual(mid.temp,[23,26]);
  assert.deepEqual(mid.rh,[50,65]);
  assert.equal(mid.outside,false);
  assert.equal(f(60).outside,true);
  assert.deepEqual(f(60).temp,[23,31]);
  fc.targets.humidity.points[1].value = 66;
  assert.equal(f(45).outside,true);
  const h = (t,rh)=>{
    const vapour = 610.94*Math.exp(17.625*t/(t+243.04))*rh/100;
    const moisture = .622*vapour/(101325-vapour);
    return 1.006*t+(2501+1.86*t)*moisture;
  };
  close(mid.perM3,(h(30,75)-h(24,50))*1.2/3600/4.5);
  assert.equal(mid.weatherAt,at(-10));
  assert.equal(activityClimate(w,p,45,fc,{...weather,temperature:10},now).perM3,0);
  w.a.plantCop = 0;
  assert.equal(f(45).perM3,null);
});

test("a missing forecast tail, mismatched issue, shifted target clock or untrusted weather cannot price the trial",()=>{
  const {w,p,fc,weather} = fixture();
  const check = (forecast=fc,observed=weather,when=now)=>activityClimate(w,p,45,forecast,observed,when);
  for (const alter of [
    x=>x.generatedAt=iso(2), x=>x.targets.temperature.points[2].t=iso(76),
    x=>x.targets.humidity.points.splice(2), x=>x.targets.humidity.quality.grade="poor",
    x=>x.targets.temperature.points[1].value=60,
  ]) {
    const copy = structuredClone(fc);
    alter(copy);
    const out = check(copy);
    assert.equal(out.perM3,null);
    assert.equal(out.temp,null);
    assert.equal(out.rh,null);
    assert.equal(out.outside,null);
  }
  assert.equal(check(fc,weather,at(29)).temp,null);
  assert.equal(check(fc,null).perM3,null);
  for (const d of [undefined,-1,0,20,45.5,90])
    assert.equal(activityClimate(w,p,d,fc,weather,now).temp,null);
  assert.equal(activityClimate(w,{...p,duration:30},45,fc,weather,now).temp,null);
  for (const patch of [{temperature:null},{humidity:101},{receivedAt:iso(-89)},{receivedAt:iso(3)},
    {receivedAt:"invalid"},{receivedAt:iso(-10).slice(0,-1)},{source:"demo"}]) {
    const out = check(fc,{...weather,...patch});
    assert.equal(out.perM3,null,JSON.stringify(patch));
    assert.deepEqual(out.temp,[23,26]);
  }
});

test("changing the high arrival influences predictive control without changing fixed airflow or proportional feedback",()=>{
  const first=fixture(), second=fixture();
  const slot=second.w.starts.find(v=>v.t===second.p.start);
  slot.upper=695;
  second.p=planMeeting(second.w,{people:8,start:second.p.start,duration:60});
  const low=activityPolicies(first.w,first.p,60,settings);
  const high=activityPolicies(second.w,second.p,60,settings);
  for(let i=0;i<3;i++)assert.deepEqual(high[i].flow,low[i].flow);
  assert.notDeepEqual(high[3].flow,low[3].flow);
  assert.ok(high[3].rampMet);
  assert.ok(high[3].volume>=low[3].volume);
});

test("a live transport carrying a demo packet does not authorize a site plan",()=>{
  const {w,fc}=fixture();
  const rec={status:"ahu-off",generatedAt:iso(1),assumptions:w.a,
    ahu:{running:false,nextStart:iso(30),nextStop:iso(630),ppmAtNextStart:450}};
  const input={kind:"live",connected:true,replay:false,now,rec,fc};
  assert.ok(meetingWindow(input));
  for (const demo of [{demo:true},{kind:"demo"}]){
    assert.equal(meetingWindow({...input,rec:{...rec,...demo}}),null);
    assert.equal(meetingWindow({...input,fc:{...fc,...demo}}),null);
  }
  assert.equal(meetingWindow({...input,fc:{...fc,outdoor:{source:"demo"}}}),null);
});

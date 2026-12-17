import { test } from "node:test";
import assert from "node:assert/strict";
import { meetingWindow, planMeeting } from "../web/src/twin/data/meeting-plan.js";
import { evaluateActivityFlow, planActivity } from "../web/src/twin/data/activity-plan.js";

const start = Date.parse("2026-12-14T00:00:00Z");
const iso = m => new Date(start+m*60000).toISOString();
const rooms = [190,235,280];
const settings = {flex:30,spread:10};
const close = (x,y) => assert.ok(Math.abs(x-y)<1e-7, `${x} != ${y}`);

// Deterministic fixtures only. The production entry point consumes the real
// site planner's validated window and cannot source a fallback from here.
function fixture({assumptions={},people=8,duration=60,restart=450,high=false,fc=true}={}) {
  const rec = {
    generatedAt:iso(-59),status:"ahu-off",
    ahu:{running:false,nextStart:iso(0),nextStop:iso(240),source:"inferred",ppmAtNextStart:restart},
    assumptions:{
      outdoorPpm:430,volumeM3:280,generationLpsPerPerson:.005,
      existingLps:90,maxLps:300,maxFlowChangeFraction:.1,
      minPerPersonLps:2.5,minPerAreaLps:.3,floorAreaM2:46.6,targetPpm:750,limitPpm:800,
      ...assumptions,
    },
  };
  const forecast = {generatedAt:iso(-59),targets:{co2:{
    quality:{grade:"good"},now:{t:iso(-60),value:500},
    points:[{t:iso(0),leadMinutes:60,value:440,p80:[420,480]}],
  }}};
  const input = {kind:"live",connected:true,replay:false,rec,fc:fc?forecast:null,now:start-58*60000};
  const w = meetingWindow(input);
  const p = planMeeting(w,{start,people,duration,high});
  return {w,p,input};
}

// Independent oracle using excess concentration and expm1, with no model,
// solver or controller imported. Integrate every minute including zero flow.
function trace(a, flow, initial, people, factor, volume) {
  const ppm = [initial];
  const source = people*a.generationLpsPerPerson*1e6;
  for (const requested of flow) {
    const q = Math.min(a.maxLps,requested*factor);
    const previous = ppm.at(-1);
    const diff = q===0 ? source*.06/volume :
      (previous-a.outdoorPpm-source/q)*Math.expm1(-.06*q/volume);
    ppm.push(previous+diff);
  }
  return ppm;
}

test("only issued live inputs and matching arrival, duration and site assumptions can be used",()=>{
  const {w,p,input} = fixture();
  const source = structuredClone({w,p});
  for (const patch of [{kind:"demo"},{connected:false},{replay:true},{now:start}])
    assert.equal(planActivity(meetingWindow({...input,...patch}),p),null);
  for (const bad of [null,{},[],{...w,issue:NaN},{...w,stop:p.end-1},
    {...w,a:{...w.a,targetPpm:740}},{...w,a:{...w.a,maxFlowChangeFraction:0}},
    {...w,starts:[{...p.slot,alternative:442}]}]) assert.equal(planActivity(bad,p),null);
  for (const bad of [null,{},[],{...p,initial:"450"},{...p,people:0},{...p,duration:45}])
    assert.equal(planActivity(w,bad),null);
  for (const bad of [null,"",[],{flex:"15"},{flex:-1},{flex:true},{spread:"5"},{spread:0},{spread:30}])
    assert.equal(planActivity(w,p,bad),null);
  assert.equal(planActivity(w,p).flex,0);
  assert.deepEqual({w,p},source);
});

test("the original group is preserved and split consent is a cap, never a forced change",()=>{
  const {w,p} = fixture();
  const strict = planActivity(w,p);
  assert.deepEqual(strict.options.map(x=>x.duration),[60]);
  assert.equal(strict.best,null);
  const brief = planActivity(w,p,{flex:15});
  assert.deepEqual(brief.options.map(x=>x.duration),[60,45]);
  assert.equal(brief.best?.duration,45);
  const x = planActivity(w,p,settings);
  assert.equal(x.budget,324);
  assert.equal(x.best,x.options[1]);
  assert.ok(x.options[2].volume<x.best.volume);
  assert.equal(x.baseline.status,"over");
  assert.equal(x.options[0].status,"limit");
  assert.equal(x.best.status,"target");
  assert.equal(x.baseline.peak,p.r.current.worst);
  assert.deepEqual(x.baseline.flow,p.r.current.flow);
  for (const row of x.options) {
    assert.equal(row.asyncMinutes+row.duration,60);
    assert.equal(row.duration,row.flow.length);
    assert.equal(row.paths[0].points.at(-1).t,start+row.duration*60000);
    assert.ok(row.floorMet && row.budgetMet && row.rampMet);
    assert.ok(row.volume<=324);
    for (let i=0; i<row.duration; i++) {
      const prev = i ? row.flow[i-1] : w.a.existingLps;
      assert.ok(Math.abs(row.flow[i]-prev) <= (i%10===0 ? 30 : 0));
    }
  }
  const short = fixture({people:3,duration:45});
  const y = planActivity(short.w,short.p,settings);
  assert.deepEqual(y.options.map(x=>x.duration),[45,30]);
  assert.equal(y.best.duration,45);
  assert.equal(y.best.asyncMinutes,0);
});

test("all 27 outcomes, envelope, witness, held-flow pressure tests and inverse threshold replay independently",()=>{
  const {w,p} = fixture();
  for (const spread of [5,10,20]) {
    const x = planActivity(w,p,{flex:30,spread});
    for (const row of [x.baseline,...x.options]) {
      const {flow,paths,witness,ceiling} = row;
      assert.equal(paths.length,3);
      assert.equal(row.total,27);
      assert.equal(row.total,row.replay.length);
      const grid = row.replay.map(r=>{
        const curve = trace(w.a,flow,r.initial,p.people,r.factor,r.volumeM3);
        close(r.peak,Math.max(...curve));
        if (r.initial===p.initial && r.factor===1) {
          const points = paths.find(t=>t.volumeM3===r.volumeM3).points;
          points.forEach((point,i)=>close(point.ppm,curve[i]));
        }
        return curve;
      });
      assert.equal(row.passes,grid.filter(y=>Math.max(...y)<=750+1e-6).length);
      row.envelope.forEach((point,i)=>{
        assert.equal(point.t,p.start+i*60000);
        close(point.ppm,Math.max(...grid.map(curve=>curve[i])));
      });
      close(row.worst,Math.max(...grid.flat()));
      close(row.margin,x.target-row.worst);
      close(witness.ppm,row.worst);
      close(row.worst,trace(w.a,flow,witness.initial,p.people,witness.factor,witness.volumeM3)[witness.minute]);
      const peak = (d,initial) => Math.max(...[1-d/100,1,1+d/100].flatMap(f=>rooms.flatMap(v=>
        trace(w.a,flow,initial,p.people,f,v))));
      for (const t of row.tests) close(t.worst,peak(t.spread,480));
      assert.equal(row.status,row.tests.find(t=>t.spread===spread).status);
      if (ceiling===null) assert.ok(peak(spread,430)>750);
      else {
        assert.ok(peak(spread,ceiling)<=750+1e-7);
        assert.ok(peak(spread,ceiling+1)>750);
      }
    }
  }
});

test("the 45-minute grid winner matches exhaustive independent enumeration including the five-minute tail",()=>{
  const {w,p} = fixture();
  const result = planActivity(w,p,settings).options.find(o=>o.duration===45);
  const feasible = [];
  let count = 0;
  function enumerate(flow,prev,motion) {
    if (flow.length<45) {
      for (const change of [-30,-15,0,15,30]) {
        const q = prev+change;
        if (q*.9<33.98 || q>300) continue;
        const block = Array(Math.min(10,45-flow.length)).fill(q);
        enumerate(flow.concat(block),q,motion+Math.abs(change));
      }
      return;
    }
    const volume = flow.reduce((s,x)=>s+x,0)*.06;
    if (volume>324) return;
    count++;
    // For this fixture all starts exceed outdoor, so delivery at 90% and
    // arrival at 480 bound the alternatives at the same mixing volume.
    const worst = Math.max(...rooms.flatMap(v=>trace(w.a,flow,480,8,.9,v)));
    if (worst<=750) feasible.push({flow,volume,motion,worst});
  }
  enumerate([],90,0);
  feasible.sort((a,b)=>a.volume-b.volume || a.motion-b.motion || a.worst-b.worst);
  assert.equal(result.count,count);
  assert.deepEqual(result.flow,feasible[0].flow);
  close(result.worst,feasible[0].worst);
  assert.equal(result.travel,feasible[0].motion);
});

test("only independent current leave-one-out statistics use the live sensors",()=>{
  const {w,p} = fixture();
  const raw = [450,449,481,474,431];
  const x = planActivity(w,p,{...settings,readings:raw});
  assert.deepEqual(x.sensors,{count:5,median:450,low:449.5,high:462});
  assert.deepEqual(raw,[450,449,481,474,431]);
  assert.deepEqual({...x,sensors:null},planActivity(w,p,settings));
  assert.equal(x.priority,"volume");
  assert.ok(x.baseline.axes[0].cross);
  for (const axis of x.baseline.axes) {
    assert.equal(axis.cross,axis.low<=x.target && axis.high>x.target);
  }
  for (const readings of [[],[500,490,null,"430",NaN],[0,50,6000],null,[...raw,520]])
    assert.equal(planActivity(w,p,{readings}).sensors,null);
  const low = fixture({people:1,fc:false});
  const y = planActivity(low.w,low.p,settings);
  assert.equal(y.priority,null);
  assert.equal(y.baseline.total,9);
});

test("the forecast selection shifts nominal curves but never discards higher supported arrivals",()=>{
  const {w,p} = fixture();
  const x = planActivity(w,p,settings);
  const alternate = planMeeting(w,{people:8,start,duration:60,alternative:true});
  const high = planMeeting(w,{people:8,start,duration:60,high:true});
  const y = planActivity(w,alternate,settings), z = planActivity(w,high,settings);
  assert.ok(y.baseline.peak<x.baseline.peak && x.baseline.peak<z.baseline.peak);
  assert.equal(z.baseline.worst,y.baseline.worst);
  assert.deepEqual(x.best.flow,y.best.flow);
  assert.deepEqual(x.best.flow,z.best.flow);
});

test("when floor, ramp, budget or arrival precludes success the engine can withhold a recommendation",()=>{
  const noAir = fixture({assumptions:{existingLps:35,maxFlowChangeFraction:0}});
  const x = planActivity(noAir.w,noAir.p,settings);
  assert.equal(x.baseline.status,"floor");
  assert.equal(x.baseline.ceiling,null);
  assert.equal(x.best,null);
  assert.deepEqual(x.options,[]);
  const high = fixture({people:1,restart:900,fc:false});
  const y = planActivity(high.w,high.p,settings);
  assert.equal(y.best,null);
  assert.ok(y.options.every(o=>o.status==="over" && o.witness.minute===0));
  const fixed = fixture({assumptions:{maxFlowChangeFraction:0}});
  const z = planActivity(fixed.w,fixed.p,settings);
  assert.ok(z.options.every(o=>o.count===1 && o.maxJump===0));
});

test("external commands are replayed minute for minute without refitting or silently repairing the budget",()=>{
  const {w,p} = fixture();
  const check = flow=>evaluateActivityFlow(w,p,settings,flow);
  for (const bad of [undefined,null,{},[],new Array(60),Array(61).fill(90),Array(44).fill(90)])
    assert.equal(check(bad),null);
  for (const bad of [null,"90",NaN,-1,301,Infinity]) assert.equal(check(Array(45).fill(bad)),null);
  assert.equal(evaluateActivityFlow(w,p,{flex:0},Array(45).fill(90)),null);
  const external = Array.from({length:60},(_,i)=>i%3===1 ? 300 : 60);
  const item = check(external);
  assert.equal(item.budgetMet,false);
  assert.equal(item.rampMet,false);
  assert.equal(item.maxJump,240);
  assert.equal(item.floorMet,true);
  external[0] = 0;
  assert.equal(item.flow[0],60);
  for (const row of item.replay)
    close(row.peak,Math.max(...trace(w.a,item.flow,row.initial,p.people,row.factor,row.volumeM3)));
  close(item.tests.find(x=>x.spread===10).worst,item.worst);
  const empty = check(Array(60).fill(0));
  assert.equal(empty.floorMet,false);
  assert.equal(empty.status,"floor");
  assert.equal(empty.passes,0);
  close(empty.worst,Math.max(...trace(w.a,empty.flow,480,8,1,190)));
});

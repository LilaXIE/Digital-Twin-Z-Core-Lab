import {test} from "node:test";
import assert from "node:assert/strict";
import {linkedScenarios} from "../web/src/twin/data/method-comparison.js";
import {robustDispatch} from "../web/src/twin/data/robust-dispatch.js";
import {slices} from "../web/src/twin/ui/policy-steps.js";
import {dispatchCsv} from "../web/src/twin/ui/robust-panel.js";

const minute=60000, start=Date.UTC(2026,1,3,4,20,30,58);
const iso=m=>new Date(start+m*minute).toISOString();
const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-7,"expected "+y+" got "+x);
function fixture(options={}){
  const a={limitPpm:800,targetPpm:750,outdoorPpm:433,volumeM3:280,generationLpsPerPerson:.005,
    minPerAreaLps:.3,minPerPersonLps:2.5,floorAreaM2:46.6,existingLps:90,maxLps:300,plantCop:4.5,
    ...options.a};
  const rec={generatedAt:iso(0),assumptions:a,ahu:{running:true,nextStop:iso(options.stop??60)},horizonMinutes:60,
    co2:{current:451,at60:{baseline:510}},occupancy:{measured:true,current:1,forecast:[{t:iso(0),n:1},{t:iso(60),n:1}]},
    airflow:{plan:[{t:iso(0),lps:30}]}};
  const target=value=>({quality:{grade:"good"},now:{t:iso(0),value},points:[{value,p80:[value-.1,value+.1],leadMinutes:60,t:iso(60)}]});
  const fc={generatedAt:iso(0),targets:{co2:target(451),temperature:target(24),humidity:target(55),pm25:target(65)}};
  const outdoor=options.noWeather?null:{source:"hko",temperature:options.hot?32:(options.cold?16:19),humidity:68,receivedAt:iso(-15)};
  const rows=linkedScenarios({rec,fc,outdoor,valid:true,fresh:true,now:start+(options.delay??1264),
    extraPeople:options.people??6,arrival:10,system:options.system??"mixed"});
  const row=rows.find(x=>x.method==="planned");
  return {a,row,rows,study:robustDispatch(row,a)};
}

// Independent source/sink integral for constant ventilation and one load change.
function expected(v,q,seconds,arrival,n){
  const k=q/(1000*v);
  const add=(t,load)=>.005*1e6*load/(1000*v)*(-Math.expm1(-k*t))/k;
  return 433+(451-433)*Math.exp(-k*seconds)+add(seconds,1)+add(Math.max(0,seconds-arrival),n);
}
test("fractional arrival is conserved in the four controllers, interval report and frozen-flow replay",()=>{
  const {a,row,rows,study}=fixture();
  for(const r of rows){
    assert.equal(r.projection.arrivalAt,start+601264);
    close(r.path[10].delaySeconds,1.264);
    assert.equal(r.path[10].added,6);
    close(slices(r)[1].n,1+6*(600-1.264)/600);
    close(slices(r)[1].stressN,slices(r)[1].n);
    const test=robustDispatch(r,a);
    close(test.current.nominal.peak,r.peak);
    close(test.current.worst,Math.max(...test.current.paths.map(p=>p.stressPeak)));
  }
  close(row.minutesBelowMinimum,50-1.264/60);
  close(study.current.floorMinutes,row.minutesBelowMinimum);
  for(const p of study.current.paths){
    close(p.peak,expected(p.volumeM3,30,3600,601.264,6));
    close(p.points[11].ppm,expected(p.volumeM3,30,660,601.264,6));
  }
  close(study.current.plusOne,expected(190,30,3600,601.264,7));
  assert.ok(study.current.flags.includes("particle"));
});
test("an arrival 0.5 s before shutdown contributes exactly 0.5 s, never a full minute",()=>{
  const {row,study}=fixture({stop:10.5,delay:29500});
  close(row.path.at(-1).ppm,expected(280,30,630,629.5,6));
  close(row.minutesBelowMinimum,.5/60);
  assert.equal(row.path.at(-1).n,7);
  assert.ok(study.grid);
  const late=fixture({stop:10.5,delay:30000});
  assert.ok(late.row.holds.includes("arrivalOutside"));
  assert.equal(late.study.grid,null);
  close(late.row.path.at(-1).ppm,expected(280,30,630,630,6));
});
test("grid enforces demand floor, ramp, hard ceiling, tighter target and spare-person load",()=>{
  const {study:s}=fixture();
  assert.ok(s.grid.priced && s.grid.count>s.grid.within && s.grid.within>=s.grid.tight);
  assert.ok(s.grid.reserve>0 && s.grid.reserve<=s.grid.tight);
  for(const key of ["volume","cooling","target","reserve"]){
    const x=s.options[key];
    assert.equal(x.floorMinutes,0);
    assert.ok(x.maxJump<=30);
    assert.ok(x.flags.includes("particle"));
    assert.ok(x.worst<=800+1e-6);
    assert.ok(x.flow.every((q,i)=>!i||i%10===0||q===x.flow[i-1]));
    assert.ok(s.options.volume.volume<=x.volume+1e-6);
    assert.equal(x.comfort.riskMinutes,s.current.comfort.riskMinutes);
  }
  assert.ok(s.options.target.worst<=750+1e-6);
  assert.ok(s.options.reserve.plusOne<=750+1e-6);
  assert.equal(s.options.reserve.plusOneFloor,true);
  assert.ok(s.options.reserve.volume>=s.options.target.volume-1e-6);
});
test("missing weather, hot, mild and cold regimes do not share stale cooling rates",()=>{
  const c=fixture(),h=fixture({hot:true});
  assert.ok(c.study.current.kwh.low>0);
  const uncertain=fixture({cold:true}).study.current.kwh;
  close(uncertain.low,0);
  assert.ok(uncertain.high>0);
  assert.ok(h.study.current.kwh.high<0);
  h.row.climate.rates=c.row.climate.rates;
  assert.deepEqual(robustDispatch(h.row,h.a).options.cooling.flow,h.study.options.cooling.flow);
  const {study}=fixture({noWeather:true});
  assert.equal(study.grid.priced,false);
  assert.equal(study.current.kwh,null);
  assert.equal(study.options.cooling,undefined);
  assert.equal(study.current.comfort.riskMinutes,0);
  assert.equal(fixture({system:"dedicated"}).study.grid,null);
});
test("candidate grid respects a small ramp, a locked position and an unreachable floor",()=>{
  const x=fixture({a:{maxFlowChangeFraction:.02}}).study;
  assert.equal(x.grid.step,3);
  assert.ok(x.grid.count>1);
  for(const [k,v] of Object.entries(x.options))if(k!=="current")assert.ok(v.maxJump<=6);
  const locked=fixture({a:{maxFlowChangeFraction:0}}).study;
  assert.equal(locked.grid.count,1);
  assert.equal(locked.grid.step,0);
  const unreachable=fixture({a:{minPerAreaLps:10}}).study;
  assert.equal(unreachable.grid.count,0);
  assert.deepEqual(Object.keys(unreachable.options),["current"]);
});
test("malformed sample sequences never receive a dispatch ranking",()=>{
  const {row,a}=fixture();
  for(const mutate of [r=>r.holds="flow",r=>r.path[1]=null,r=>delete r.path[4],r=>r.duration=1,
    r=>r.path[5].t+=1000,r=>r.path[10].delaySeconds=61,r=>r.path[10].stressN=-1,r=>r.path[1].q=NaN]){
    const invalid=structuredClone(row);mutate(invalid);assert.equal(robustDispatch(invalid,a),null);
  }
});
test("minute CSV keeps the arrival split, flags, initial floor and one energy total per trajectory",()=>{
  const {study}=fixture();
  const [head,...rows]=dispatchCsv(study).trim().split(/\r?\n/).map(s=>s.split(","));
  assert.ok(rows.every(r=>r.length===head.length));
  assert.equal(rows.length,61*3*5);
  const col=k=>head.indexOf(k);
  const split=rows[10];
  close(Number(split[col("arrival_delay_s")]),1.264);
  assert.equal(split[col("step_added_people")],"6");
  close(Number(split[col("initial_floor_lps")]),16.48);
  assert.equal(split[col("method")],"planned");
  assert.equal(rows.filter(r=>r[col("modelled_coil_delta_low_kwh_total")]!=="").length,15);
  assert.ok(rows[0][col("flags")].includes("particle"));
});

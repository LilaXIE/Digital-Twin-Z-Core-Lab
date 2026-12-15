import { test } from "node:test";
import assert from "node:assert/strict";
import { linkedScenarios, ventilationScenarios } from "../web/src/twin/data/method-comparison.js";
import { normalizeTrial, trialSummary, compareTrials, energyText, energyBasis, statusLine } from "../web/src/twin/ui/policy-lab.js";
import { selectAlignedForecast } from "../web/src/twin/data/policy-climate.js";
import { slices, renderSteps, trialCsv } from "../web/src/twin/ui/policy-steps.js";
import { setLang } from "../web/src/twin/i18n.js";
const anchor=Date.UTC(2026,8,8,3,0,0);
const iso=(m=0)=>new Date(anchor+m*60000).toISOString();
const f=(value,width)=>({
  now:{value,t:iso()}, quality:{grade:"good"},
  points:Array.from({length:6},(_,i)=>({t:iso(10*(i+1)),leadMinutes:10*(i+1),value,p80:[value-width,value+width]}))
});
function inputs(){
  const rec={
    generatedAt:iso(),horizonMinutes:60,ahu:{running:true,nextStop:iso(120)},
    assumptions:{outdoorPpm:430,targetPpm:750,limitPpm:800,volumeM3:280,generationLpsPerPerson:.005,
      minPerAreaLps:.3,minPerPersonLps:2.5,floorAreaM2:46.6,maxLps:300,plantCop:4.5,existingLps:90},
    co2:{current:520,at60:{baseline:535},limit:800},
    occupancy:{current:2,measured:true,forecast:[{t:iso(),n:2},{t:iso(60),n:2}]},
    airflow:{plan:Array.from({length:6},(_,i)=>({t:iso(i*10),lps:60}))}
  };
  const fc={generatedAt:iso(),targets:{co2:{...f(535,12),track:{60:Array.from({length:100},(_,i)=>({
    t:iso((i-99)*10),predicted:535,actual:520
  }))}},temperature:f(24,.3),humidity:f(52,2),pm25:f(13,3)}};
  return {valid:true,stale:false,demo:false,fresh:true,rec,fc,now:anchor,outdoor:{source:"hko",temperature:30,humidity:78,receivedAt:iso(-35)}};
}
test("the offline trial report preserves units, times, holds, origin and signed consumption across languages",async()=>{
  const {trialReport}=await import("../web/src/twin/ui/trial-report.js");
  for(const system of ["mixed","dedicated"]) for(const lang of ["zh","zh-Hant","en"]){
    setLang(lang);
    const scenarios=linkedScenarios({...inputs(),system,pm:601,extraPeople:4,arrival:10});
    for(const row of scenarios){
      const report=trialReport({row,scenarios,fixed:scenarios[0]});
      const {html}=report;
      assert.match(report.filename,/^ZB202-[a-z]+-\d+\.html$/);
      assert.equal(html.match(/<svg /g)?.length,2);
      assert.equal(html.match(/<th scope="row"/g)?.length,10);
      assert.doesNotMatch(html,/script|NaN|undefined|Infinity|<link|href=/i);
      for(const text of ["Δ kWh","ppm","L/s","HKT","PM₂.₅","601","°C","% RH","COP","11:00","12:00"]) assert.ok(html.includes(text),text);
      assert.ok(html.includes(({zh:"只读试算","zh-Hant":"唯讀試算",en:"Read-only simulation"})[lang]));
    }
  }
  const scenarios=linkedScenarios({...inputs(),system:"mixed",outdoor:null});
  const {html}=trialReport({row:scenarios[1],scenarios,fixed:scenarios[0],demo:true});
  assert.match(html,/Demo data/);
  assert.doesNotMatch(html,/NaN|undefined/);
  assert.equal(trialReport({row:null}),null);
  setLang("zh");
});

test("shadow replay rejects late weather and duplicates without changing a frozen comparison",async()=>{
  const {replayObservations}=await import("../scripts/strategy/review-shadow-log.mjs");
  const {rec,fc,outdoor}=inputs();
  const w={...outdoor,type:"outdoor-weather",received:anchor-2000};
  const forecast={...fc,type:"forecast",received:anchor+3000};
  const recommendation={...rec,status:"ok",type:"recommendation",received:anchor+6000};
  const data=[w,recommendation,forecast];
  const result=replayObservations(data);
  assert.equal(result.trials.length,1);
  assert.equal(result.trials[0].rows.length,4);
  assert.deepEqual(result,replayObservations([...data,...data,{...forecast,received:anchor+7000}]));
  for(const x of [{received:anchor+7000},{source:"demo"},{receivedAt:iso(0.01)},{simulated:true}])
    assert.equal(replayObservations([{...w,...x},forecast,recommendation]).trials.length,0);
  assert.equal(replayObservations([w,{...forecast,demo:true},recommendation]).trials.length,0);
  assert.equal(replayObservations([w,{...forecast,generatedAt:iso(-10)},recommendation]).trials.length,0);
  assert.equal(replayObservations([w,forecast,{...recommendation,status:"no-data"}]).excluded[0].reason,"issue");
});

test("arrival delays run from review time and explicit hourly totals keep their issue reference",()=>{
  const x=inputs(), now=anchor+18*60000;
  const rows=linkedScenarios({...x,now,extraPeople:4,arrival:10});
  for(const r of rows){
    assert.equal(r.path[0].t,anchor);
    assert.equal(r.projection.arrival,28);
    assert.equal(r.projection.arrivalAt,now+10*60000);
    assert.equal(r.path[27].n,2);
    assert.equal(r.path[28].n,6);
    for(const reason of ["stepElapsed","forecast","particleMissing","comfortMissing"])assert.ok(r.holds.includes(reason),reason);
  }
  const csv=trialCsv(rows);
  for(const [field,value] of Object.entries({arrival_utc:iso(28),reviewed_at_utc:iso(18),requested_delay_min:10,arrival_after_min:28}))
    assert.equal(csv.rows[0][csv.header.indexOf(field)],value);
  x.rec.ahu.nextStop=iso(10);
  assert.deepEqual(linkedScenarios({...x,now}),[]);
  for(const r of linkedScenarios({...x,extraPeople:2,arrival:10})){
    assert.equal(r.holds[0],"arrivalOutside");
    assert.ok(r.path.every(p=>p.n===2));
  }
});
test("do not silently infer people or accept expired temperature or particle channels",()=>{
  const x=inputs();
  x.rec.occupancy.measured=false;
  x.fc.targets.temperature.now.t=iso(-2);
  x.fc.targets.pm25.now.t=iso(-2);
  const r=linkedScenarios({...x,now:anchor+14*60000})[3];
  assert.ok(r.holds.includes("loadMissing"));
  assert.ok(r.holds.includes("comfortMissing"));
  assert.ok(r.holds.includes("particleMissing"));
  assert.equal(r.climate.pm25,null);
  assert.ok(!r.holds.includes("forecast"));
});
test("a new issue arriving first retains the last matched control pair briefly",()=>{
  const x=inputs();
  const next={...x.fc,generatedAt:iso(10)};
  assert.equal(selectAlignedForecast(next,x.fc,x.rec,anchor+10*60000),x.fc);
  assert.equal(selectAlignedForecast(next,x.fc,x.rec,anchor+16*60000),next);
  assert.equal(selectAlignedForecast(next,x.fc,{...x.rec,generatedAt:iso(10)},anchor+10*60000),next);
  assert.equal(selectAlignedForecast(next,null,x.rec,anchor+10*60000),next);
});
test("controls accept a bounded read-only trial and reset unlisted inputs",()=>{
  assert.deepEqual(normalizeTrial({arrival:10,extraPeople:4,humidityPct:75,temperatureC:16,write:true}),
    {arrival:10,extraPeople:4,humidityPct:75,temperatureC:16});
  assert.deepEqual(normalizeTrial({arrival:600,extraPeople:-2,temperatureC:NaN,humidityPct:107}),normalizeTrial());
});
test("policies share arrivals and baseline trajectory. The issued schedule stays frozen under stress",()=>{
  const x=inputs(),base=linkedScenarios(x);
  const rows=linkedScenarios({...x,extraPeople:6,arrival:20});
  assert.equal(rows.length,4);
  for(const [i,r] of rows.entries()){
    assert.deepEqual(r.path.map(p=>p.n),rows[0].path.map(p=>p.n));
    assert.equal(r.path[19].n,2);assert.equal(r.path[20].n,8);
    assert.deepEqual(r.path.map(p=>p.t),base[i].path.map(p=>p.t));
    assert.equal(r.stressPeak,Math.max(...r.path.map(p=>p.stress)));
    assert.ok(r.electricKwh>0);
    assert.ok(Math.abs(r.electricDelta-r.flowDelta*r.climate.perM3)<1e-9);
  }
  assert.equal(base[2].volume,rows[2].volume);
  assert.ok(rows[2].peak>base[2].peak);
  assert.ok(rows[3].maxJump<=30.000001);
  assert.ok(rows[3].search.blocks[0].q>=60);
  assert.equal(rows[0].comfort.minT,24);
  assert.ok(Math.abs(rows[0].comfort.maxH-52)<1e-7);
  assert.equal(rows[0].electricDelta,0);
});
test("a delayed arrival cannot affect prior state at fixed flow, but the optimizer can prepare",()=>{
  const x=inputs();
  x.rec.occupancy.forecast[0].n=6;
  x.rec.co2.current=707;
  const b=linkedScenarios(x),s=linkedScenarios({...x,extraPeople:6,arrival:20});
  assert.deepEqual(b[0].path.slice(0,20),s[0].path.slice(0,20));
  assert.equal(b[0].path[20].ppm,s[0].path[20].ppm);
  assert.ok(s[0].path[21].ppm>b[0].path[21].ppm);
  assert.ok(s[3].volume>b[3].volume);
  assert.ok(s[3].stressPeak<=s[0].stressPeak);
});
test("stale, disconnected, off-schedule or invalid inputs yield no actions",()=>{
  const x=inputs();
  for(const p of [{valid:false},{stale:true},{now:anchor+26*60000},{now:anchor-3*60000},{extraPeople:Infinity},{extraPeople:-1}])
    assert.deepEqual(linkedScenarios({...x,...p}),[]);
  x.rec.ahu.running=false;
  assert.deepEqual(linkedScenarios(x),[]);
  x.rec.ahu.running=true;
  x.rec.ahu.nextStop=iso(12.5);
  for(const r of linkedScenarios(x)){
    assert.equal(r.duration,12.5);
    assert.equal(r.path.at(-1).t,anchor+750000);
    assert.equal(r.comfort.trace.at(-1).t,r.path.at(-1).t);
    assert.equal(r.search?.blocks?.length??2,2);
  }
  x.rec.assumptions.maxLps=80;
  assert.deepEqual(ventilationScenarios(x.rec),[]);
});
test("a high PM reading blocks interpretation even with excellent CO₂, model limits and missing values are distinct",()=>{
  const x=inputs();
  const clear=linkedScenarios(x)[0];
  assert.deepEqual(clear.holds,[]);
  const r=linkedScenarios({...x,pm:588})[0];
  assert.equal(r.holds[0],"particle");
  assert.equal(r.climate.pm25,588);
  assert.match(statusLine(r),/588/);
  delete x.fc.targets.pm25;
  assert.ok(linkedScenarios(x)[0].holds.includes("particleMissing"));
  delete x.fc.targets.co2.track;
  assert.ok(linkedScenarios(x)[0].holds.includes("marginMissing"));
  delete x.fc.targets.temperature.points.at(-1).p80;
  assert.ok(linkedScenarios(x)[0].holds.includes("uncertainty"));
  x.fc.targets.humidity.points.pop();
  assert.ok(linkedScenarios(x)[0].holds.includes("comfortMissing"));
});
test("future, misaligned and old forecasts cannot clear checks, or silently shift a 60-min lead",()=>{
  for(const offset of [1,-10]){
    const x=inputs(); x.fc.generatedAt=iso(offset);
    const r=linkedScenarios(x)[3];
    assert.ok(r.holds.includes("forecast"));
    assert.equal(r.comfort,null);
    assert.equal(r.projection.hasMargin,false);
  }
  const x=inputs();
  x.fc.targets.co2.points.at(-1).t=iso(70);
  assert.ok(linkedScenarios(x)[3].holds.includes("marginMissing"));
  x.fc.targets.temperature.now.t=iso(-10);
  assert.equal(linkedScenarios(x)[3].comfort,null);
});
test("missing or old weather never reuses an arbitrary outdoor reference; enthalpy can yield zero",()=>{
  const x=inputs();
  for(const outdoor of [null,{...x.outdoor,humidity:101},{...x.outdoor,receivedAt:iso(-91)},{...x.outdoor,receivedAt:iso(1)}]){
    const r=linkedScenarios({...x,outdoor})[3];
    assert.ok(r.holds.includes("energyMissing"));
    assert.equal(r.electricKwh,null);assert.equal(r.electricDelta,null);
    assert.doesNotMatch(energyText(r),/kWh/);
  }
  const r=linkedScenarios({...x,outdoor:{...x.outdoor,temperature:10,humidity:40}})[3];
  assert.equal(r.electricKwh,0);
  assert.equal(r.electricDelta,0);
  assert.ok(!r.holds.includes("energyMissing"));
  assert.ok(energyBasis(r).includes("COP 4.5"));
});
test("comfort is evaluated per minute. Risk at a marginal band is distinct from a central excursion",()=>{
  const x=inputs();
  x.fc.targets.temperature=f(25.8,.5);
  let r=linkedScenarios(x)[0];
  assert.equal(r.comfort.minutes,0);
  assert.ok(r.comfort.riskMinutes>0);
  assert.ok(r.holds.includes("comfortRisk"));
  r=linkedScenarios({...x,reference:22})[0];
  assert.equal(r.comfort.minutes,60);
  assert.ok(r.holds.includes("comfort"));
  assert.equal(r.comfort.firstOutside,anchor+60000);
  assert.deepEqual(r.climate.band,[22,24]);
});
test("an unreachable ventilation floor remains visible even when the search chooses the fastest increase",()=>{
  const x=inputs();
  x.rec.occupancy.forecast[0].n=150;
  const rows=linkedScenarios(x);
  for(const r of rows)assert.ok(r.holds.includes("flow") && r.holds.includes("limit"));
  assert.equal(rows[3].first,120);
  assert.equal(rows[3].search.insufficient,true);
  assert.ok(rows[3].maxJump<=30.000001);
});
test("search retains a cool-room preconditioning path even when the cheapest prefixes get too cold later",()=>{
  const x=inputs();
  x.rec.co2.current=620;
  x.rec.co2.at60.baseline=750;
  // The hand-checked witness assumes one occupant in the first block.
  x.rec.occupancy.current=1;
  x.rec.occupancy.forecast=[{t:iso(),n:1},{t:iso(20),n:9},{t:iso(60),n:9}];
  x.fc.targets.temperature=f(22.4,.2);
  x.fc.targets.humidity=f(56,2);
  x.outdoor.humidity=75;
  const r=linkedScenarios(x)[3];
  assert.equal(r.comfort.riskMinutes,0);
  assert.ok(r.peak<=750.000001 && r.volume<=297.000001);
  assert.ok(r.search.verification.visited>0 && r.search.verification.gridStep===15);
});
test("a low CO₂ proxy cannot erase eight measured occupied seats or double-count an arrival",()=>{
  const x=inputs();
  x.rec.occupancy.current=8;
  x.rec.occupancy.forecast=[{t:iso(),n:1},{t:iso(60),n:1}];
  x.rec.co2.current=460;
  const rows=linkedScenarios({...x,system:"mixed"});
  for(const r of rows){
    assert.ok(r.holds.includes("occupancyConflict"));
    assert.ok(r.path.every(p=>p.stressN===8 && p.n===1));
  }
  const chosen=rows.at(-1);
  assert.ok(chosen.stressPeak<=750.000001);
  assert.ok(chosen.path.every(p=>p.q>=33.98-1e-6));
  assert.ok(rows[1].stressPeak>800);
  x.rec.occupancy.current=1;
  const fresh={count:8,at:anchor+120000,totalSeats:10,seats:9,measured:true};
  const live=linkedScenarios({...x,system:"mixed",occupancy:fresh,now:anchor+120000,extraPeople:2,arrival:10}).at(-1);
  assert.deepEqual([1,2,11,12].map(i=>live.path[i].stressN),[1,8,8,10]);
  assert.ok(live.holds.includes("occupancyConflict"));
  assert.equal(live.projection.seatFloor,8);
  const invalid=linkedScenarios({...x,occupancy:{...fresh,count:11}}).at(-1);
  assert.equal(invalid.projection.seatFloor,1);
});
test("constant supply OA decisions differ on hot vs mild days and expose only identifiable deltas",()=>{
  const x=inputs();
  const mild=linkedScenarios({...x,system:"mixed",outdoor:{...x.outdoor,temperature:21,humidity:60}});
  const hot=linkedScenarios({...x,system:"mixed"});
  const planned=mild[2];
  assert.ok(planned.mixed.nominal.low<0 && planned.dedicatedDelta>0);
  assert.ok(mild.every(r=>r.electricKwh===null));
  assert.ok(Math.abs(mild.at(-1).volume-324)<1e-6);
  assert.ok(hot.at(-1).volume<mild.at(-1).volume);
  assert.ok(hot.every(r=>r.comfort.minH===52 && r.comfort.maxT===24));
  for(const rows of [hot,mild]){
    const {header,rows:lines}=trialCsv(rows);
    for(const r of rows){
      const subset=lines.filter(values=>values[0]===r.method);
      assert.ok(subset.every(x=>x[header.indexOf("cooling_electricity_kWh")]===null));
      const col=header.indexOf("mixed_fixed_minus_policy_nominal_low_kWh");
      assert.ok(Math.abs(subset.reduce((s,v)=>s+v[col],0)-r.mixed.nominal.low)<1e-6);
    }
  }
});
test("trial CSV integrates half-open windows, including a fractional shutdown. Missing weather stays blank",()=>{
  const x=inputs();
  x.rec.ahu.nextStop=iso(32.5);
  x.rec.airflow.plan[2]={t:iso(15),lps:50};
  for(const weather of [x.outdoor,null]){
    const rows=linkedScenarios({...x,outdoor:weather,extraPeople:2,arrival:10});
    const csv=trialCsv(rows);
    assert.equal(csv.rows.length,16);
    assert.ok(csv.rows.every(row=>csv.header.length===row.length && row[1]==="simulation_only"));
    assert.equal(csv.rows[3][5],iso(32.5));
    for(const row of rows) {
      const parts=slices(row);
      assert.ok(Math.abs(parts.reduce((sum,w)=>sum+w.volume,0)-row.volume)<1e-7);
      assert.equal(parts.at(-1).ppm,row.path.at(-1).ppm);
      assert.equal(parts.at(-1).dt,2.5);
      const sum=csv.rows.filter(r=>r[0]===row.method).reduce((n,r)=>n+r[csv.header.indexOf("fixed_minus_policy_kWh")],0);
      if(weather)assert.ok(Math.abs(sum-row.electricDelta)<1e-6);
      else assert.ok(csv.rows.every(r=>r[16]===null && r[17]===null));
      const html=renderSteps({row,fixed:rows[0],name:"policy"},5);
      assert.equal(html.match(/data-step=/g).length,4);
      assert.ok(html.includes('data-step="3" aria-pressed="true"'));
    }
  }
});
test("all languages include per-policy numbers, holds and supply inputs; no invalid HTML values",()=>{
  const x=inputs(); const trial=normalizeTrial({extraPeople:4,arrival:20});
  const rows=linkedScenarios({...x,...trial,pm:582});
  const s={simulated:"trial",first:"initial",volume:"air",over:"excess"};
  for(const lang of ["zh","zh-Hant","en"]){
    setLang(lang);
    const html=trialSummary({s,row:rows[3],name:"hybrid",trial,rec:x.rec})+compareTrials(rows,rows[3],trial);
    assert.equal(html.match(/data-compare=/g).length,4);
    assert.ok(html.includes("582")&&html.includes('data-trial="arrival"')&&html.includes("kWh"));
    assert.doesNotMatch(html,/undefined|null|NaN|Infinity/);
  }
});

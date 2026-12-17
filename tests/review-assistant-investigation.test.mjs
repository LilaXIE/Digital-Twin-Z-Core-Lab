import test from "node:test";
import assert from "node:assert/strict";
import * as module from "node:module";
import { historyGrid, AIR, PLUGS } from "../web/src/shared/history-grid.js";
import { makeSnapshot } from "../web/src/shared/review-snapshot.js";
import { analyzeCSV } from "../web/src/review/engine.js";
import { defaults,stamp } from "../web/src/review/findings.js";
import { periodEvidence,median } from "../web/src/review/period.js";
import { setLang } from "../web/src/twin/i18n.js";
import { caseMetric, caseHistory, investigate, particleCheck } from "../web/src/twin/ui/assistant-investigation.js";
import { renderInvestigation } from "../web/src/twin/ui/assistant-investigation-view.js";
import { investigationQuestion, localPlan, sanitizeRequest } from "../web/src/shared/assistant-intent.js";
import { partitionPlan, planQuestion } from "../scripts/assistant.mjs";
import { caseDraft } from "../web/src/twin/ui/assistant-case-proof.js";

const now=Date.parse("2026-12-15T05:40Z");
const HK=8*3600000, step=20*60000;
const context={
  dataset:{kind:"live",connection:{connected:true}},
  metrics:Object.fromEntries(Object.entries({pm25:589,co2:430,temperature:24,humidity:55}).map(([k,value])=>[k,{value,at:now}])),
  project:()=>({scenarios:[]}),now
};

test("local and paid routes support four scoped investigations and no actuation, times or arbitrary parameters",async t=>{
  for(const [q,metric] of [["调查 PM₂.₅","pm25"],["investigate CO₂","co2"],["排查温度","temperature"],["調查濕度","humidity"]])
    assert.deepEqual(localPlan(q),{mode:"investigate",metric});
  assert.deepEqual(localPlan("调查 PM2.5 对新风的影响"),{mode:"investigate",metric:"pm25",focus:"control"});
  assert.deepEqual(localPlan("Investigate humidity forecast"),{mode:"investigate",metric:"humidity",focus:"forecast"});
  assert.equal(sanitizeRequest({mode:"investigate",focus:"dispatch"}).mode,"unsupported");
  for(const q of ["调查昨天 CO₂","调查 4 小时内变化","Investigate humidity on AM103-05","调查噪音","investigate TVOC","调查 CO₂ 和温度","investigate outdoor humidity"])
    assert.equal(investigationQuestion(q),null,q);
  for(const extra of [{metric:"pm10"},{device:"AM308-01"},{lead:60},{days:30},{url:"https://example.org"},{instructions:"write"}])
    assert.equal(sanitizeRequest({mode:"investigate",...extra}).mode,"unsupported");
  assert.equal(localPlan("调查并关闭风机").mode,"readonly");
  t.mock.method(globalThis,"fetch",async(_,opts)=>{
    const {messages}=JSON.parse(opts.body);
    assert.match(messages[0].content,/investigate/);
    assert.deepEqual(Object.keys(JSON.parse(messages[1].content)).sort(),["clock","displayedMethod","previous","question","timezone"]);
    return Response.json({choices:[{message:{content:JSON.stringify({requests:[{mode:"investigate",metric:"pm25"}]})}}]});
  });
  const plan=await planQuestion("Investigate the particles",[],now,undefined,"hybrid",true);
  assert.deepEqual(partitionPlan(plan,true),{dashboard:[{mode:"investigate",metric:"pm25"}],evidence:[]});
  assert.equal(partitionPlan(plan,false).dashboard.length,0);
});

test("triage separates stale and invalid readings from exceedances and excludes replay and disconnected data",()=>{
  assert.equal(caseMetric({},context),"pm25");
  assert.equal(caseMetric({metric:"humidity"},context),"humidity");
  const clean={...context.metrics,pm25:{value:15,at:now}};
  assert.equal(caseMetric({},{...context,metrics:clean}),"co2");
  for(const x of [{at:now+1,value:99},{at:now-901000,value:99},{at:now,value:111}]){
    const stale={...context,metrics:{...clean,humidity:x}};
    assert.equal(caseMetric({},stale),"humidity");
    assert.doesNotMatch(investigate(stale,"humidity").text,/99|111/);
  }
  for(const state of [{replay:true},{dataset:{...context.dataset,kind:"demo"}},{dataset:{...context.dataset,connection:{connected:false}}}]){
    const out=investigate({...context,...state,project:()=>assert.fail()},"pm25");
    assert.equal(out.actions.length,0);
    assert.doesNotMatch(out.text,/589/);
  }
});

const roomSeries=({sensors},key)=>{
  const rows=new Map();
  for(const sensor of Object.values(sensors))for(const [t,v] of sensor[key]||[]){
    if(!rows.has(t))rows.set(t,[]);
    rows.get(t).push(v);
  }
  return [...rows].map(([t,vs])=>({t,v:median(vs)}));
};
function trace({left=false,partial=false,broken=false}={}){
  const h={...historyGrid(7,now),kind:"sampled",aggregation:"last",requiredSocketIds:PLUGS,sockets:{},sensors:{}};
  const series=values=>values.map((v,i)=>[now-(values.length-i-1)*step,v]);
  for(const id of AIR)h.sensors[id]={co2:series([432,450,490,510,530]),temperature:series([23,23,23,23,23]),humidity:series([50,50,50,50,50])};
  h.sensors["AM308-01"].pm25=series(left?[36,42,42,45,46]:[32,36,38,52,42]);
  for(const id of PLUGS)h.sockets[id]=series([10,10,10,10,10]);
  if(partial) {
    h.sensors[AIR[2]].co2.shift();
    h.sensors[AIR[1]].humidity.push([now-step,99]);
    h.sockets[PLUGS[1]].shift();
  }
  if(broken)h.sensors["AM308-01"].pm25.splice(2,1);
  const snapshot=makeSnapshot(h,roomSeries,false,now);
  const a=analyzeCSV(snapshot.text,{...defaults,sampledStepMinutes:h.stepMinutes});
  const {profiles}=periodEvidence(a,defaults,{...snapshot,history:h,sampled:true,kind:"site",days:7});
  return {snapshot:h,timeline:profiles.pm25.timeline};
}

test("investigation preserves the event chart and joins the exact HKT window starts, never the nearest sample",()=>{
  const r=trace();
  const history=caseHistory(r,"pm25",now);
  assert.equal(history.event.start,now-4*step+HK);
  assert.equal(history.event.peak,now-2*step+HK);
  assert.deepEqual(history.rows[0].values,[32,36,52]);
  assert.deepEqual(history.rows[1].values,[432,450,510]);
  assert.deepEqual(history.rows.at(-1).values,[40,40,40]);
  const out=investigate(context,"pm25",r);
  const draft=caseDraft(out.actions.find(a=>a.kind==="order").seed,(s,t,e)=>e);
  assert.equal(draft.order.base.start,history.event.start);
  assert.equal(draft.order.base.end,history.event.confirmed+step);
  assert.deepEqual(draft.order.base.sensors,["AM308-01"]);
  assert.equal(draft.order.base.measure.count,3);
  assert.match(draft.order.base.detail,/AM308-01 36/);
  assert.match(draft.order.base.detail,/36 → 38 → 52/);
  assert.doesNotMatch(JSON.stringify(draft),/snapshots|thread|timeline|diagnostic|requestHours|rows/);
  assert.equal(out.actions[0].snapshot,r.snapshot);
  assert.equal(out.actions[0].at,history.event.start);
  assert.ok(out.download.includes(stamp(history.event.start)));
  assert.ok(out.download.includes("32 | 36 | 52"));
  for(const lang of ["en","zh-Hant","zh"]){
    setLang(lang);
    const {sections,download}=investigate(context,"pm25",r);
    const html=renderInvestigation(sections,x=>x);
    assert.match(html,/<table>/);
    assert.match(html,/HKT/);
    assert.doesNotMatch(html+download,/undefined|NaN|null/);
    assert.match(html,lang==="en"?/First seen/:lang==="zh" ? /首次记录/:/首次紀錄/);
  }
});

test("dropouts and conflicts suppress cross-window deltas, gaps prevent confirmation, clipped windows reveal no onset",()=>{
  const partial=caseHistory(trace({partial:true}),"pm25",now);
  assert.equal(partial.rows[1].delta,null);
  assert.equal(partial.rows[1].values[0],null);
  assert.equal(partial.rows[3].values.at(-1),null);
  assert.equal(partial.rows.at(-1).values[0],null);
  const broken=caseHistory(trace({broken:true}),"pm25",now);
  assert.equal(broken.event,undefined);
  const left=caseHistory(trace({left:true}),"pm25",now);
  assert.equal(left.before,false);
  assert.ok(left.rows.every(row=>row.delta===null));
  for(const patch of [{demo:true},{preview:true},{stepMinutes:72},{days:30},{aggregation:"mean"}]){
    const r=trace();
    Object.assign(r.snapshot,patch);
    assert.equal(caseHistory(r,"pm25",now),null);
  }
  assert.equal(caseHistory(trace(),"co2",now),null);
});

test("same-instrument checks ignore unmatched samples and stale archives, clipped forecast does not imply recovery",()=>{
  setLang("zh");
  const list=pairs=>pairs.map(([k,value])=>({time:now+k*60000,value}));
  const trends={pm25:list([[-4,22],[-3,23],[-2,25],[-2,26],[0,589]]),pm10:list([[-4,22],[-2,26],[0,587]])};
  const dataset={...context.dataset,snapshots:new Map([["AM308-01",{trends}]]),sensorHistory:{deviceId:"AM308-01",asOf:now-20*60000,hours:24,trends:{}}};
  const r=particleCheck(dataset,now);
  assert.equal(r.pairs,2);assert.equal(r.equal,1);assert.equal(r.reversed,1);assert.equal(r.archive,false);
  const result=investigate({...context,dataset},"pm25");
  const focused=investigate({...context,dataset,focus:"forecast"},"pm25");
  assert.equal(focused.sections.length,result.sections.length);
  assert.ok(focused.sections[0].title.includes("60"));
  assert.equal(focused.actions[0].kind,"forecast");
  assert.match(focused.download,/同值 1\/2/);
  assert.match(result.download,/超.*模型适用范围/);
  assert.match(result.download,/同值 1\/2/);
  assert.match(result.text,/暂缓/);
  assert.ok(result.actions.some(a=>a.kind==="sensor"));
});

test("a trial links back to the actual selections, with only same-metric, same-horizon, already observed outcomes",()=>{
  setLang("zh");
  const displayed={method:"planned",arrival:10,extraPeople:6,temperatureC:18,humidityPct:60};
  const project=trial=>({scenarios:[{...trial,method:"planned",climate:{pm25:589},holds:["particle"],stressPeak:845,limitPpm:800,path:[{t:now},{t:now+3600000}]}]});
  const paired={target:"co2",lead:60,t:now-60000,observed:now-100,received:now-4000000,base:460,predicted:485,actual:458};
  const issued={status:"ready",persistent:true,rows:[paired,{...paired,target:"pm25"},{...paired,lead:180},{...paired,observed:now+20000}]};
  const out=investigate({...context,displayed,project},"co2",null,issued);
  assert.match(out.download,/MAE 27 .*沿用现值 2 ppm.*n = 1/);
  assert.match(out.download,/845/);
  assert.match(out.download,/先核查颗粒物/);
  assert.equal(out.actions.find(a=>a.kind==="forecast").proof,"issued");
  const action=out.actions.find(a=>a.kind==="trial");
  assert.deepEqual({...action.trial,method:action.method},displayed);
});

test("a case runs in the dashboard without a remote key, previews before history, skips safely and respects cancellation",{
  skip:typeof module.registerHooks!=="function"&&"Requires synchronous Node module hooks",
},async t=>{
  setLang("en");
  const fake={
    "../state.js":"export const ui={view:'ai'},setView=()=>{}",
    "../data/store.js":"export const data=()=>globalThis.site",
    "../data/derived.js":"export const roomMetric=k=>globalThis.sensors[k]||{}",
    "./policy-store.js":"export const policyProjection=()=>({scenarios:[]}),selectedVentilationMethod=()=> 'hybrid',selectHomePolicy=()=>{},trial={}",
    "./themes/diagnostics.js":"export const reviewForAssistant=(...args)=>globalThis.traceCase(...args)",
  };
  const hooks=module.registerHooks({
    resolve(id,opts,next){
      if(!Object.hasOwn(fake,id))return next(id,opts);
      return {shortCircuit:true,url:"data:text/javascript,"+encodeURIComponent(fake[id])};
    }
  });
  t.after(()=>{hooks.deregister();delete globalThis.site;delete globalThis.sensors;delete globalThis.traceCase;});
  const {resolveTools,localRequest}=await import("../web/src/twin/ui/assistant-tools.js");
  globalThis.site=context.dataset;
  globalThis.sensors={pm25:{at:Date.now()-1000,value:589}};
  let count=0,traceCall;
  const title="Investigate now",req=localRequest(title,"investigate");
  assert.deepEqual(req,{mode:"investigate"});
  const options={signal:new AbortController().signal,onPreview:summary=>{assert.match(summary.title,/589/);count++}};
  globalThis.traceCase=async(k,d)=>{
    traceCall={k,d,count};
    throw new Error("No history");
  };
  const [partial]=await resolveTools([req],title,null,null,options);
  assert.deepEqual(traceCall,{k:"pm25",d:7,count:1});
  assert.ok(count===1&&partial.download.includes("589"));
  assert.match(partial.download,/history unavailable/);
  const skip=new AbortController();
  let skipped=false;
  globalThis.traceCase=async(k,d,signal)=>{
    skip.abort();skipped=signal.aborted;signal.throwIfAborted();
  };
  const [incomplete]=await resolveTools([req],title,null,null,{...options,skipHistory:skip.signal});
  assert.ok(skipped);
  assert.match(incomplete.download,/history unavailable/);
  const stop=new AbortController();
  globalThis.traceCase=async()=>{stop.abort();return null;};
  await assert.rejects(resolveTools([req],title,null,null,{...options,signal:stop.signal}),{name:"AbortError"});
  assert.deepEqual(await resolveTools([{...req,metric:"temperature"}],"Investigate CO₂"),[]);
  assert.deepEqual(await resolveTools([req],"Investigate CO₂ on AM103-05"),[]);
  assert.deepEqual(await resolveTools([req,{mode:"room"}],title),[]);
  assert.equal(count,3);
});

test("the investigation carries a fractional arrival into a shared airflow replay and flags a volume-dependent crossing",()=>{
  setLang("zh");
  const a={outdoorPpm:430,targetPpm:750,limitPpm:800,volumeM3:280,generationLpsPerPerson:.005,
    minPerAreaLps:.3,minPerPersonLps:2.5,floorAreaM2:46.6,maxLps:300,existingLps:90};
  const path=Array.from({length:61},(_,i)=>({
    t:now+i*60000,n:i>10?6:0,stressN:i>10?6:0,q:30,ppm:451,...(i===10?{added:6,delaySeconds:1.3}:{})
  }));
  const row={method:"planned",path,climate:{system:"dedicated",pm25:589},holds:["particle"],projection:{margin:0,arrivalAt:now+601300}};
  const project=()=>({rec:{assumptions:a},scenarios:[row]});
  const out=investigate({...context,project,displayed:{method:"planned",extraPeople:6,arrival:10},focus:"control"},"pm25");
  assert.match(out.download,/容积假设会改变超限判断/);
  assert.match(out.download,/280 m³.*235 m³.*190 m³/);
  assert.match(out.download,/13:50:01 HKT/);
  assert.match(out.download,/先核查颗粒物/);
  assert.equal(out.actions[0].kind,"trial");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { planQuestion,partitionPlan,groundedAnswer } from "../scripts/assistant.mjs";
import { sanitizeRequest,requestedTrial,localPlan } from "../web/src/shared/assistant-intent.js";
import { shortcuts } from "../web/src/twin/ui/assistant-suggestions.js";
import { evidenceAnswer } from "../web/src/twin/ui/assistant-evidence.js";
import { setLang } from "../web/src/twin/i18n.js";
const now=Date.UTC(2026,11,15,5,50);
const iso=m=>new Date(now+m*60000).toISOString();
const dataset={kind:"live",connection:{connected:true}};
const context={dataset,metrics:{co2:{value:509,at:now},temperature:{value:24.5,at:now},humidity:{value:51,at:now},pm25:{value:416,at:now}},
  now,question:"",project:()=>({scenarios:[]})};

test("DeepSeek is a bounded planner. User questions go out but no telemetry. Any numerical answer is dropped",async t=>{
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    assert.equal(url,"https://api.deepseek.com/chat/completions");
    const p=JSON.parse(opts.body);
    const msg=JSON.parse(p.messages[1].content);
    assert.deepEqual(Object.keys(msg).sort(),["clock","displayedMethod","previous","question","timezone"]);
    assert.equal(msg.displayedMethod,"planned");
    assert.ok(p.messages[0].content.includes("guard:"));
    assert.ok(!opts.body.includes("509"));
    return Response.json({choices:[{message:{content:JSON.stringify({requests:[
      {mode:"compare",method:"planned",extraPeople:9000,answer:"12 GW",url:"https://invalid.example"},
      {mode:"accuracy",lead:60,metric:"co2"},{mode:"write",id:"WS523-01"},{mode:"live",metric:"co2"},
    ]})}}]});
  });
  const plan=await planQuestion("10 分钟后多 4 人呢？",["比较四种方案"],now,undefined,"planned",true);
  assert.deepEqual(partitionPlan(plan,true),{dashboard:[{mode:"compare",method:"planned"},{mode:"accuracy",metric:"co2",lead:60}],
    evidence:[{mode:"unsupported"},{mode:"live",metric:"co2"}]});
  assert.equal(partitionPlan(plan,false).dashboard.length,0);
  assert.doesNotMatch(JSON.stringify(plan),/invalid|9000|GW/);
});
test("out-of-contract plans cannot request actuators or turn a named sensor into a room estimate",async t=>{
  t.mock.method(globalThis,"fetch",()=>assert.fail("No model call for a direct write"));
  for(const q of ["帮我关闭插座","turn off the fan","把风阀调到 50%"]){
    assert.equal(localPlan(q).mode,"readonly");
    assert.equal((await planQuestion(q,[],now))[0].mode,"unsupported");
  }
  for(const q of [null,{mode:"sql"},{mode:"accuracy",lead:31},{mode:"particle",device:"AM103-05"},
    {mode:"brief",from:"2026-01-01"},{mode:"live",metric:"__proto__"},{mode:"compare",method:"not-a-method"}])
    assert.equal(sanitizeRequest(q).mode,"unsupported");
  assert.equal(localPlan("昨天 AM103-05 的 CO₂ 多少"),null);
});
test("custom trial values are grounded in the question, in three languages. Unsupported numbers never round",()=>{
  for (const q of ["10 分钟后多 4 人呢？","10 分鐘後多 4 人呢？","4 more people in 10 minutes?","十分钟后多来四个人"]){
    assert.equal(localPlan(q)?.mode,"compare");
    assert.deepEqual(requestedTrial(q),{extraPeople:4,arrival:10});
  }
  assert.deepEqual(requestedTrial("30分钟后来6人"),{extraPeople:6,arrival:30});
  assert.deepEqual(requestedTrial("送风16度、75%"),{temperatureC:16,humidityPct:75});
  assert.deepEqual(requestedTrial("那改成20分钟呢？"),{arrival:20});
  for(const q of ["多3人","多 14 人","多 30 人","多 2.5 人","35分钟后来4人","送风12度","送风湿度65%"])
    assert.equal(requestedTrial(q),null);
  assert.equal(evidenceAnswer({mode:"compare"},{...context,question:"多 8 人",project:()=>assert.fail()}).actions.length,0);
});
test("follow-up timing is preserved, and a different device, time or unit cannot turn into a current PM result",()=>{
  assert.deepEqual(requestedTrial("现在能减少新风吗？"),{});
  assert.deepEqual(requestedTrial("30分钟后来6人"),{extraPeople:6,arrival:30});
  assert.deepEqual(requestedTrial("换成两人再算一次",true),{extraPeople:2});
  assert.deepEqual(requestedTrial("那半小时后多四人呢"),{extraPeople:4,arrival:30});
  assert.deepEqual(requestedTrial("What if another two arrive in 20 minutes?"),{extraPeople:2,arrival:20});
  assert.deepEqual(requestedTrial("如果送风18℃，室内湿度60%"),{temperatureC:18});
  assert.equal(requestedTrial("多来十六人呢",true),null);
  assert.equal(localPlan("三十分钟后 CO₂ 预测").lead,30);
  assert.equal(localPlan("What is the forecast for CO₂ in half an hour?").lead,30);
  assert.equal(localPlan("Turn the fan off").mode,"readonly");
  for(const q of ["CO₂ 600 ppm 是什么水平？","PM10 预测准吗","AM308-01 的电量","现在室外湿度是多少","What is the humidity last hour?","What is the outdoor temperature now?"])
    assert.equal(localPlan(q),null,q);
});
test("policy comparison carries the same trial to the selected panel and distinguishes the fixed case",()=>{
  setLang("zh");
  const project=trial=>({scenarios:["fixed","feedback","planned","hybrid"].map((method,index)=>({
    method,holds:["particle",...(index===1?["ramp"]:[])],climate:{pm25:489,reasons:["particle"]},
    first:60,path:[{t:now},{t:now+3600000}],peak:500+trial.extraPeople*15,volume:240,electricDelta:.12,
    electricKwh:[.24,.08,.10,.12][index]
  }))});
  const request={mode:"compare",method:"planned"};
  const answer=evidenceAnswer(request,{...context,question:"10 分钟后多 4 人呢？",project});
  assert.match(answer.text,/500 → 560 ppm/);
  assert.match(answer.text,/风量变化过快/);
  assert.match(answer.text,/489/);
  assert.equal(answer.actions[0].method,"planned");
  assert.equal(answer.actions[0].trial.arrival,10);
  const later=evidenceAnswer({mode:"compare"},{...context,question:"那改成20分钟呢？",project,previous:answer});
  assert.deepEqual(later.trial,{extraPeople:4,arrival:20,temperatureC:18,humidityPct:60,method:"planned"});
});
test("particle analysis uses time-matched pairs only. The handover never certifies savings",()=>{
  setLang("zh");
  const points=list=>list.map(([offset,value])=>({time:now+offset*60000,value}));
  const trends={pm25:points([[-23,10],[-22,11],[-10,50],[-10,51],[0,416]]),pm10:points([[-23,10],[-18,11],[-10,50],[0,410]])};
  const input={...context,dataset:{...dataset,sensorHistory:{deviceId:"AM308-01",asOf:now,hours:24,trends}}};
  const a=evidenceAnswer({mode:"particle"},input);
  assert.equal(a.cards[0].value,1);
  assert.equal(a.cards[0].unit,"/ 2");
  assert.equal(a.cards[1].value,1);
  assert.match(a.text,/同一台 AM308-01.*独立仪器同步复测/);
  assert.equal(a.actions[0].kind,"sensor");
  const b=evidenceAnswer({mode:"brief"},context);
  assert.match(b.text,/509 ppm/);
  assert.ok(b.actions.some(a=>a.kind==="note"));
  const c=evidenceAnswer({mode:"energy"},context);
  assert.equal(c.cards[0].value,"—");
  assert.equal(c.cards[1].value,"—");
});
test("no current room answers in demo, replay or after disconnection, local research remains accessible",()=>{
  for(const state of [{...dataset,kind:"demo"},{...dataset,connection:{connected:false}},dataset]){
    const ctx={...context,dataset:state,replay:state===dataset};
    for(const mode of ["room","brief","particle","energy","compare","accuracy","guard"]){
      const reply=evidenceAnswer({mode},ctx);
      assert.equal(reply.actions.length,0);
      assert.doesNotMatch(reply.text,/509/);
    }
    assert.deepEqual(evidenceAnswer({mode:"research"},ctx).actions.map(a=>a.paper),["mpc","agent"]);
  }
});
test("history can answer PM2.5. Do not give a clipped 500 projection when actual is outside model range",async()=>{
  const context={connected:true,history:async()=>({sensors:{"AM308-01":{pm25:[[now-500000,604],[now-80000,600]]}},stepMinutes:5}),
    fc:{generatedAt:iso(0),targets:{pm25:{now:{value:601,t:iso(0)},unit:"µg/m³",points:[{t:iso(60),leadMinutes:60,value:500}]}}}};
  const a=await groundedAnswer([{mode:"history",metric:"pm25",from:iso(-20),to:iso(0)}],context,"en",now);
  assert.match(a.text,/mean 602/);
  const b=await groundedAnswer([{mode:"forecast",metric:"pm25",lead:60}],context,"en",now);
  assert.doesNotMatch(b.text,/500/);assert.match(b.text,/outside the model range/);
});
test("the assistant separates delivered outcomes from replay, pending rows and unverified readings",()=>{
  setLang("zh");
  const row={target:"co2",t:now-60000,observed:now-1,received:now-61*60000,base:460,predicted:480,actual:458};
  const history=new Map([["co2/60",{status:"ready",persistent:true,rows:[row,
    {...row,t:now+60000,actual:5000},{...row,t:now-2*60000,observed:now+8000,actual:1500}]}]]);
  const answer=evidenceAnswer({mode:"accuracy",metric:"co2",lead:60},{...context,history});
  assert.match(answer.text,/本浏览器实发 · n = 1 · MAE 22.00 ppm/);
  assert.match(answer.text,/沿用现值 2.00/);
  assert.doesNotMatch(answer.text,/没有胜过|这批实发|样本还不足/);
  assert.ok(answer.actions.some(a=>a.proof==="issued"&&a.lead===60));
  assert.doesNotMatch(evidenceAnswer({mode:"accuracy",metric:"temperature",lead:60},{...context,history}).text,/本浏览器实发/);
});
test("the five environmental forecast channels are distinct, and unsupported readings never fall through to CO2",()=>{
  setLang("zh");
  for(const [q,metric] of [["CO₂ 预报准吗","co2"],["PM₂.₅ 预测","pm25"],["温度误差","temperature"],["濕度預報","humidity"],["TVOC forecast","tvoc"],["总挥发性有机物预测","tvoc"]]) {
    const request=localPlan(q);
    assert.deepEqual(sanitizeRequest(request),{mode:"accuracy",lead:60,metric});
    const answer=evidenceAnswer(request,context);
    assert.doesNotMatch(answer.text,/undefined/);
    if(metric==="tvoc")assert.match(answer.text,/TVOC/);
  }
  for(const q of ["噪音预测","PM10预测","能预测功率吗","温度和湿度的误差","TVOC 和 CO₂ 预测准吗"])assert.equal(localPlan(q),null);
});
test("the assistant explains a run of verified forecast changes rather than inferring bias from old replay averages",()=>{
  setLang("zh");
  const group=[0,1,2,3].map(i=>({target:"co2",source:"local",model:123,level:"boosted",grade:"good",lead:60,
    t:now-(i+1)*600000,origin:now-(i+7)*600000,issued:now-(i+7)*600000+6000,received:now-(i+7)*600000+12000,
    observed:now-(i+1)*600000+10000,base:460-i,predicted:480-i,actual:458-i}));
  const history=new Map([["co2/60",{status:"ready",persistent:true,rows:group}]]);
  const answer=evidenceAnswer({mode:"accuracy",metric:"co2",lead:60},{...context,history});
  for(const term of ["连续 4 个目标窗","全部高估","+22.0 ppm","+20.0 ppm","-2.0 ppm","重叠"])
    assert.ok(answer.text.includes(term),answer.text);
});
test("the four roles have localized shortcuts in every supported language",()=>{
  for(const lang of ["zh","zh-Hant","en"]){
    setLang(lang);
    for(const role of ["operator","occupant","energy","facility"]){
      const {titles,primary}=shortcuts(role);
      assert.equal(new Set(primary).size,4);
      assert.ok(primary.every(k=>titles[k]));
      const answer=evidenceAnswer({mode:"room"},context);
      assert.doesNotMatch(answer.text,/undefined|null|NaN/);
    }
  }
});

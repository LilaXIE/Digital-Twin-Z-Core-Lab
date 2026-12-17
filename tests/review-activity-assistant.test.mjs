import test from "node:test";
import assert from "node:assert/strict";
import module from "node:module";
import {activityRequest, localPlan, sanitizeRequest} from "../web/src/shared/assistant-intent.js";
import {planQuestion, partitionPlan} from "../scripts/assistant.mjs";
import {shortcuts} from "../web/src/twin/ui/assistant-suggestions.js";
import {activityReply} from "../web/src/twin/ui/assistant-activity-reply.js";
import {setLang} from "../web/src/twin/i18n.js";

const now=Date.parse("2026-12-15T03:00:00+08:00");
const start=Date.parse("2026-12-16T14:30:00+08:00");
const fixed={people:8,duration:60,flex:0};
const route={mode:"activity"};
const read=(q,prior)=>activityRequest(q,prior,now);

test("activity amounts mean total attendees. Consent is explicit in all three languages",()=>{
  for(const q of ["8人60分钟","八位同事开会一小时","八人開會一個小時","8 people 1 hour","Eight people meeting for an hour"]){
    assert.deepEqual(localPlan(q),route,q);
    assert.deepEqual(read(q).intent,fixed,q);
  }
  for(const q of ["8人60分钟，可提前15分钟预读","八個人開會六十分鐘，可以提前十五分鐘預讀","Eight people, one hour. Allow 15 min pre-reading."]){
    assert.deepEqual(read(q).intent,{...fixed,flex:15},q);
  }
  for(const q of ["8人60分钟，不可以提前15分钟预读","8人60分钟，全程参加","8 people 1 hour, no pre-reading"]){
    assert.deepEqual(read(q),{intent:fixed,locked:true},q);
  }
  assert.equal(read("8人60分钟，15分钟预读").issue,"flex");
  assert.equal(read("8 people 60 min, can we allow 15 min async?").issue,"flex");
  assert.equal(read("8人60分钟，可以提前30分钟读完材料").intent.flex,30);
  assert.equal(read("Eight people for forty-five minutes").intent.duration,45);
  assert.equal(read("八人会议半小时").intent.duration,30);
});

test("HKT starts never use machine timezone, round, roll forward or drop an explicit date",()=>{
  for(const q of ["明天下午两点半，八人开会一小时","明天 14:30，8 人開會 60 分鐘","8 people for 1 hour tomorrow at 2:30 pm",
    "2026-12-16 14:30 HKT, 8 people meeting for 60 minutes"]){
    assert.deepEqual(read(q).intent,{...fixed,start},q);
  }
  for(const time of ["昨天","明天","明天下午","明天 14:05","25:30","01:00","tomorrow 14:30 PST","2026-02-30 14:30","tomorrow 9:00 or 9:30"]){
    assert.ok(read(time+" 8 people meeting for 1 hour").issue,time);
  }
  const afterHKMidnight=Date.parse("2026-12-15T16:05:00Z");
  assert.equal(activityRequest("明天 8:30，8人60分钟",null,afterHKMidnight).intent.start,Date.parse("2026-12-17T00:30:00Z"));
  assert.equal(read("明天下午两点8人60分钟").intent.start,start-1800000);
  assert.equal(read("明天下午两点一刻 8人60分钟").issue,"time");
});

test("one missing constraint at a time, bounded follow-ups and a fresh request resets permission",()=>{
  const q1=read("我想安排一个会议");
  assert.equal(q1.issue,"needPeople");
  const q2=read("8",q1);
  assert.equal(q2.issue,"needDuration");
  const q3=read("60",q2);
  assert.deepEqual(q3.intent,fixed);
  const split=read("可预读15分钟",q3);
  assert.deepEqual(split.intent,{...fixed,flex:15});
  const later=read("那明天下午两点半呢",split);
  assert.deepEqual(later.intent,{...fixed,flex:15,start});
  assert.deepEqual(read("改为9人",later).intent,{...fixed,people:9,flex:15,start});
  assert.deepEqual(read("必须全程同处",later).intent,{...fixed,start});
  assert.deepEqual(read("8人60分钟",later).intent,fixed);
  assert.equal(read("10 分钟后多 4 人呢？"),null);
  assert.equal(localPlan("10 分钟后多 4 人呢？").mode,"compare");
  assert.equal(read("会议室温度多少？"),null);
  assert.equal(read("How is the meeting room now?"),null);
  assert.equal(localPlan("请打开空调，8个人开会60分钟").mode,"readonly");
});

test("follow-up dates and consent are bound to a concrete preceding question",async()=>{
  const missing=read("明天下午我们八个人开会一小时");
  assert.equal(missing.issue,"needTime");
  const hint=await activityReply(missing,{live:true},()=>assert.fail());
  assert.match(hint.text,/2026-12-16/);
  const scheduled=read("14:30",hint.activity);
  assert.deepEqual(scheduled.intent,{...fixed,start});
  assert.equal(read("改成 15:00",scheduled).intent.start,start+1800000);
  assert.equal(read("可以",scheduled),null);
  const ask=async (req,askFlex)=>activityReply(req,{live:true},()=>({text:"question",start,askFlex}));
  const first=await ask(scheduled,15);
  const firstYes=read("可以。",first.activity);
  assert.deepEqual(firstYes.intent,{...fixed,start,flex:15});
  const second=await ask(firstYes,30);
  assert.deepEqual(read("yes",second.activity).intent,{...fixed,start,flex:30});
  assert.deepEqual(read(second.actions[1].question).intent,{...fixed,start,flex:30});
  const no=read("不可以",second.activity);
  assert.equal(no.locked,true);
  assert.deepEqual(no.intent,firstYes.intent);
  assert.equal(read("可以",no),null);
  assert.equal(read("不允许预读",second.activity).intent.flex,0);
});

test("a planning request never books, converts arrivals into total attendance or rounds unsupported values",()=>{
  for(const q of ["帮我预订会议室给8人开会60分钟","Book a meeting for 8 people 1 hour","0人开会30分钟","8.5人开会60分钟",
    "9人开会90分钟","11 人 60 分钟","8–9 人开会一小时","8人或9人 60分钟","8人会议，允许提前20分钟预读，总时长60分钟",
    "8人会议，30分钟，可以预读15分钟","8 people arrive for a 1 hour meeting","8人1小时后开会","8人开会1小时 CO₂ 700ppm",
    "8人开会60分钟，提前15分钟到场"]){
    assert.ok(read(q)?.issue,q);
  }
});

test("only a standalone, argument-free tool identifier passes through the model",async t=>{
  for(const arg of [{people:7},{flex:15},{start},{metric:"co2"},{url:"x"},{answer:"42"},{duration:60}]){
    assert.deepEqual(sanitizeRequest({...route,...arg}),{mode:"unsupported"});
  }
  t.mock.method(globalThis,"fetch",async(_,opts)=>{
    const body=JSON.parse(opts.body);
    assert.match(body.messages[0].content,/activity:/);
    assert.deepEqual(Object.keys(JSON.parse(body.messages[1].content)).sort(),["clock","displayedMethod","previous","question","timezone"]);
    return Response.json({choices:[{message:{content:JSON.stringify({requests:[route]})}}]});
  });
  const plan=await planQuestion("Could we all work here for 45 min?",[],now,undefined,"hybrid",true);
  assert.deepEqual(partitionPlan(plan,true),{dashboard:[route],evidence:[]});
  assert.deepEqual(partitionPlan(plan,false).dashboard,[]);
});

test("local scenario links preserve exact start and a refusal omits the split suggestion",async()=>{
  for(const lang of ["zh","zh-Hant","en"]){
    setLang(lang);
    const question=shortcuts("occupant").titles.activity;
    const response={mode:"meeting",text:"computed",start,cards:[{title:"CO₂",value:"810"}],sources:[],followups:[],actions:[{kind:"note"}]};
    const a=await activityReply(read(question),{live:true},async intent=>{
      assert.deepEqual(intent,fixed);
      return response;
    });
    assert.equal(a.text,response.text);
    assert.deepEqual(a.cards,response.cards);
    assert.deepEqual(a.actions[0].intent,{...fixed,start});
    assert.equal(a.actions[0].kind,"activity");
    const alternate=read(a.actions[1].question);
    assert.deepEqual(alternate.intent,{...fixed,start,flex:15});
    const b=await activityReply(alternate,{live:true},()=>response);
    const decline=read(b.actions[1].question);
    assert.deepEqual(decline.intent,{...fixed,start});
    const c=await activityReply(decline,{live:true},intent=>{assert.equal(intent.locked,true);return response;});
    assert.deepEqual(c.actions.map(v=>v.kind),["activity","note"]);
    assert.equal(c.actions[0].intent.locked,true);
    assert.equal((await activityReply(alternate,{live:true},()=>({...response,start:start+1}))).actions.length,0);
    assert.equal((await activityReply(alternate,{live:false},()=>assert.fail())).actions.length,0);
    const controller=new AbortController();
    controller.abort();
    await assert.rejects(activityReply(alternate,{live:true,signal:controller.signal},()=>assert.fail()),{name:"AbortError"});
  }
});

test("assistant tools call the same live planner for an answer and opening the source, with replay and offline isolation",{
  skip:typeof module.registerHooks!=="function"&&"Requires synchronous Node module hooks"
},async t=>{
  const fake={
    "../state.js":"export const ui=globalThis.activityUI,setView=()=>{}",
    "../data/store.js":"export const data=()=>globalThis.activitySite",
    "../data/derived.js":"export const roomMetric=()=>({})",
    "./policy-store.js":"export const policyProjection=()=>({scenarios:[]}),selectedVentilationMethod=()=> 'hybrid',selectHomePolicy=()=>{},trial={}",
    "./ai-page.js":"export const planFromAssistant=(intent,options)=>globalThis.activityRun(intent,options)"
  };
  const hooks=module.registerHooks({resolve(id,opts,next){
    if(!Object.hasOwn(fake,id))return next(id,opts);
    return {shortCircuit:true,url:"data:text/javascript,"+encodeURIComponent(fake[id])};
  }});
  t.after(()=>{hooks.deregister();delete globalThis.activitySite;delete globalThis.activityUI;delete globalThis.activityRun;});
  globalThis.activitySite={kind:"live",connection:{connected:true}};
  globalThis.activityUI={view:"home"};
  const calls=[];
  globalThis.activityRun=(intent,opts)=>{
    calls.push({intent,open:!!opts.open});
    return {text:"computed",start:Date.now()+3600000,cards:[],actions:[],sources:[],followups:[]};
  };
  const {resolveTools,localRequest,openTool}=await import("../web/src/twin/ui/assistant-tools.js");
  const q="8人60分钟，可提前15分钟预读";
  assert.deepEqual(localRequest(q),route);
  const [a]=await resolveTools([route],q);
  assert.equal(a.text,"computed");
  assert.deepEqual(calls[0],{intent:{...fixed,flex:15},open:false});
  await openTool(a.actions[0]);
  assert.deepEqual(calls[1],{intent:{...fixed,start:a.start,flex:15},open:true});
  assert.deepEqual(localRequest("改成 9 人",null,a),route);
  assert.deepEqual(await resolveTools([route,{mode:"room"}],q),[]);
  assert.deepEqual(await resolveTools([route],"开会8人60分钟，打开空调"),[]);
  globalThis.activityUI.replay=true;
  assert.equal((await resolveTools([route],q))[0].actions.length,0);
  globalThis.activityUI.replay=false;
  globalThis.activitySite.connection.connected=false;
  assert.equal((await resolveTools([route],q))[0].actions.length,0);
  assert.equal(calls.length,2);
});

test("other times keep a resolved activity and its refusal, never move it on an ambiguous new question",async()=>{
  const prior={intent:{...fixed,start},locked:true};
  for(const q of ["还有别的时间吗？","比較其他時段","any other times?","换个时段"]){
    const request=read(q,prior);
    assert.deepEqual(request,{...prior,compare:true});
    const response=await activityReply(request,{live:true},async(intent,p)=>{
      assert.equal(p.compare,true);
      assert.equal(intent.locked,true);
      return {start,actions:[{kind:"activity",intent:{...fixed,start:start+1800000}}]};
    });
    assert.equal(response.actions[0].intent.start,start);
    assert.equal(response.actions[1].intent.start,start+1800000);
  }
  assert.equal(read("还有别的时间吗？")?.compare,undefined);
  assert.equal(read("还有别的时间吗？改成 8 人",prior)?.compare,undefined);
});

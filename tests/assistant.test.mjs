import assert from "node:assert/strict";
import test from "node:test";
import { groundedAnswer, planQuestion } from "../scripts/assistant.mjs";
const now = Date.parse("2026-12-03T02:00:00Z");
const time = new Date(now).toISOString();
const ctx = {connected:true,devices:()=>[[{deviceId:"AM103-05",receivedAt:time,values:{co2:508}}]],history:async()=>({stepMinutes:5,sensors:{"AM103-05":{co2:[[now-600000,501],[now-300000,509]]}},sockets:{}})};
test("colloquial question is planned without disclosing telemetry; model prose cannot enter answers",async t=>{
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    const payload=JSON.parse(options.body);
    assert.equal(url,"https://api.deepseek.com/chat/completions");
    assert.ok(!JSON.stringify(payload).includes("508"));
    return Response.json({choices:[{message:{content:JSON.stringify({requests:[{mode:"live",metric:"co2",answer:"99999"}]})}}]});
  });
  const plan=await planQuestion("屋里是不是有点闷？",[],now);
  const reply=await groundedAnswer(plan,ctx,"zh",now);
  assert.match(reply.text,/508 ppm/);
  assert.doesNotMatch(reply.text,/99999/);
  assert.ok(reply.sources.some(s=>s.label.includes("AM103-05")));
});
test("bounded historical windows return observed bin statistics", async()=>{
  const req={mode:"history",metric:"co2",from:"2026-12-03T09:00:00+08:00",to:"2026-12-03T10:00:00+08:00"};
  const answer=await groundedAnswer([req],ctx,"zh",now);
  assert.match(answer.text,/501–509 ppm/);
  assert.match(answer.text,/505 ppm/);
  const bad=await groundedAnswer([{...req,from:"bad-date"}],{history:()=>assert.fail()}, "en",now);
  assert.match(bad.text,/No matching/);
});
test("disconnected readings are labeled and stale predictions are withheld",async()=>{
  const out=await groundedAnswer([{mode:"live",metric:"co2"},{mode:"forecast",metric:"co2"}],{...ctx,connected:false,fc:{generatedAt:time}},"en",now);
  assert.match(out.text,/last recorded/);
  assert.match(out.text,/No matching/);
});
test("forecast explanation uses the issued horizon, level and interval", async()=>{
  const fc={generatedAt:time,targets:{co2:{now:{t:time,value:508},unit:"ppm",quality:{grade:"good"},points:[{t:new Date(now+1800000).toISOString(),leadMinutes:30,value:540,p80:[510,565],level:"ridge"}]}}};
  const out=await groundedAnswer([{mode:"forecast",metric:"co2",lead:30,explain:true}],{...ctx,fc},"en",now);
  assert.match(out.text,/540 ppm/);assert.match(out.text,/ridge regression/);
});

test("general method explanation remains available without live observations",async()=>{
  const out=await groundedAnswer([{mode:"method",method:"hybrid"}],{},"en",now);
  assert.match(out.text,/occupancy-based minimum/);
  assert.deepEqual(out.sources,[{label:"web/src/twin/data/method-comparison.js"}]);
});

test("live names match historical IDs and contribute to the room median",async()=>{
  const actual={...ctx,devices:()=>[[{deviceId:"AM103_05",receivedAt:time,values:{co2:508}}]]};
  const {text}=await groundedAnswer([{mode:"live",metric:"co2",device:"AM103-05"},{mode:"live",metric:"co2"}],actual,"en",now);
  assert.match(text,/AM103-05 · CO₂ 508 ppm/);
  assert.match(text,/Recent sensor median 508 ppm/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { historyGrid, gridPacket, unpackGrid, CHANNELS, AIR, PLUGS } from "../web/src/shared/history-grid.js";
import { loadRange } from "../web/src/twin/data/diagnostic-history.js";
import { createBatchHistory, packetFromRows, historyFlux } from "../scripts/diagnostic-batch.mjs";
import { createPreviewGrid } from "../scripts/review-history-grid.mjs";
import { createVisitorRelay } from "../scripts/review-monitor.mjs";
import { SITE } from "../web/src/twin/config/site.js";
import { registry } from "../web/src/twin/data/devices.js";

const minute=60000, day=Date.UTC(2026,11,15);
const grid=historyGrid(7,day);
const config={co2:{sensors:AIR.map(id=>id.replaceAll("-","_")),sensorOffsetsPpm:{AM103_05:20}}};
const sample={co2:530,temperature:24,humidity:48,pm25:0,activePower:0};
const normalizeField=key=>({key});
const points=(t,change={})=>CHANNELS.map(([id,key])=>({_measurement:id.replaceAll("-","_"),_field:key,
  _time:new Date(t).toISOString(),_value:sample[key]+(change[key]||0)}));
const ready=(range=grid)=>gridPacket(range,(_,key)=>[[range.stop,sample[key]]],range.stop);
const status={type:"bridge-status",connected:true,features:{diagnosticGrid:1}};

test("batch matches registered real devices, slot counts and closed boundaries",()=>{
  assert.deepEqual(AIR,SITE.envSensors);
  assert.deepEqual(PLUGS,registry.devices.filter(x=>x.model==="WS523"&&!x.demoOnly).map(x=>x.id).sort());
  assert.equal(CHANNELS.length,20);
  for(const days of [7,30]){
    const r=historyGrid(days,day+59*1000);
    assert.equal(r.expected,days===7?504:600);
    assert.equal(r.stop,day);
    const block=gridPacket(r,(_,k)=>[[r.start,sample[k]],[r.start+r.stepMinutes*minute,sample[k]],
      [r.stop,sample[k]],[r.stop+1,sample[k]]],day);
    const result=unpackGrid(block,r,day);
    assert.deepEqual(result.sockets["WS523-01"],[[r.start+r.stepMinutes*minute,0],[day,0]]);
  }
  for(const bad of ["7",24,0,1,NaN]) assert.equal(historyGrid(bad),null);
});

test("packet conflicts, missing and zero are distinct; a bad sample cannot displace a later unit",()=>{
  const t=day-20*minute;
  const rows=[...points(t),...points(day),...points(day-1),...points(t,{co2:1,humidity:700}),...points(t)];
  const packet=packetFromRows({range:grid,rows,config,normalizeField,now:day});
  const h=unpackGrid(packet,grid,day);
  assert.deepEqual(h.sensors["AM103-05"].co2,[[day,510]]);
  assert.deepEqual(h.sensors["AM103-05"].humidity,[[day,48]]);
  assert.deepEqual(h.sensors["AM308-01"].pm25,[[t,0],[day,0]]);
  for(const corrupt of [
    p=>p.site="elsewhere",p=>p.start+=minute,p=>p.stop-=minute,p=>p.observedAt+=60000,
    p=>p.days=30,p=>p.aggregation="mean",p=>p.version=2,p=>p.matrix.reverse(),p=>p.matrix.pop(),
    p=>p.matrix[0][2].pop(),p=>p.matrix[0][2].fill(null),p=>p.matrix[0][2][1]="444",
    p=>p.matrix[0][2][1]=0,p=>p.matrix[1][2][1]=NaN,p=>p.matrix[2][2][1]=101,p=>p.matrix[16][2][1]=-1
  ]) {
    const other=structuredClone(packet);corrupt(other);
    assert.equal(unpackGrid(other,grid,day),null);
  }
});

test("server coalesces users, rejects arbitrary filters, expires at boundary and replaces late overlap without double calibration",async()=>{
  let time=day+3000, queries=[];
  const query=async flux=>{
    queries.push(flux);
    if(queries.length===1)return [...points(day-16*20*minute),...points(day-20*minute),...points(day)];
    return points(day+20*minute,{temperature:1});
  };
  const s=createBatchHistory({query,bucket:"test",normalizeField,config,now:()=>time});
  assert.equal((await s.read({days:23})).error,"mismatch");
  assert.equal((await s.read({days:7,stop:day+20*minute})).error,"mismatch");
  const [a,b]=await Promise.all([s.read({days:7,device:"X",field:"X"}),s.read({days:7})]);
  assert.equal(queries.length,1);
  assert.equal(a,b);
  assert.match(queries[0],/every: 20m, fn: last/);
  assert.ok(!queries[0].includes('"X"'));
  assert.equal((await s.read({days:7})).cached,true);
  time+=20*minute;
  const c=await s.read({days:7});
  assert.equal(queries.length,2);
  assert.ok(queries[1].includes(new Date(day-4*60*minute).toISOString()));
  const out=unpackGrid(c,historyGrid(7,time),time);
  assert.deepEqual(out.sensors["AM103-05"].co2,[[day-16*20*minute,510],[day+20*minute,510]]);
  assert.deepEqual(out.sensors["AM103-05"].temperature,[[day-16*20*minute,24],[day+20*minute,25]]);
  assert.equal((await s.read({days:7,force:true})).error,"busy");
  time+=15000;
  await s.read({days:7,force:true});
  assert.equal(queries[2],historyFlux("test",historyGrid(7,time)));
  s.close();
});

test("failed queries have no raw error text and a partial channel set never becomes a shared history", async()=>{
  let count=0, time=day;
  const s=createBatchHistory({query:async()=>{
    count++;
    if(count===1) throw Error("private DB path");
    return count===2 ? points(day).slice(0,-1):points(day);
  },bucket:"demo",normalizeField,config,now:()=>time});
  assert.deepEqual(await s.read({days:7}),{type:"diagnostic-history",error:"unavailable"});
  time+=15000;
  assert.equal((await s.read({days:7})).error,"empty");
  time+=15000;
  assert.ok(unpackGrid(await s.read({days:7}),grid,time));
  assert.equal(count,3);
  s.close();
});

test("browser signs up once per range, rejects wrong grids and never mixes them with serial fallback",async t=>{
  t.mock.method(Date,"now",()=>day+1234);
  let n=0, bulk=0, batch=ready();
  const provider={kind:"live",supportsHistoryGrid:()=>true,requestDiagnosticRange:async()=>{bulk++;return batch;},
    requestDiagnosticSensor:async(deviceId,hours)=>{
      n++;
      return {type:"sensor-history",deviceId,hours,trends:Object.fromEntries(Object.entries(sample).map(([k,v])=>[k,[{time:day,value:k==="pm25"?7:v}]]))};
    }};
  const [a,b]=await Promise.all([loadRange(provider,7),loadRange(provider,7)]);
  assert.equal(a,b);assert.equal(n,0);assert.equal(bulk,1);
  assert.equal(a.sensors["AM308-01"].pm25[0][1],0);
  batch=ready(historyGrid(30,day));
  const fallback=await loadRange(provider,7,{force:true});
  assert.equal(bulk,2);assert.equal(n,9);
  assert.deepEqual(fallback.sensors["AM308-01"].pm25,[[day,7]]);
  batch={...ready(),cached:true};
  await loadRange(provider,7,{force:true});assert.equal(n,18);
});

test("a standalone CO₂ study closes after five sensors, a later full study resumes on the plugs",async t=>{
  t.mock.method(Date,"now",()=>day+1234);
  const ids=[];
  const provider={kind:"live",requestDiagnosticSensor:async(deviceId,hours)=>{
    ids.push(deviceId);
    const trends=Object.fromEntries(Object.entries(sample).map(([k,v])=>[k,[{time:day,value:k==="pm25"?7:v}]]));
    return {type:"sensor-history",deviceId,hours,trends};
  }};
  const air=await loadRange(provider,30,{airOnly:true,priority:"co2"});
  assert.equal(air.scope,"air");
  assert.equal(ids.length,5);
  assert.equal(Object.keys(air.sensors).length,5);
  assert.equal(air.sockets,undefined);
  assert.ok(ids.every(id=>id.startsWith("AM")));
  const full=await loadRange(provider,30);
  assert.equal(ids.length,9);
  assert.equal(new Set(ids).size,9);
  assert.equal(full.socketGroupComplete,true);
  assert.equal(full.scope,undefined);
  assert.equal(air.sockets,undefined);
});

test("an air-only result cannot cut off the shared power and room investigation",async t=>{
  t.mock.method(Date,"now",()=>day+1234);
  let queries=0;
  const provider={kind:"live",requestDiagnosticSensor:async(deviceId,hours)=>{
    queries++;
    const trends=Object.fromEntries(Object.entries(sample).map(([k,v])=>[k,[{time:day,value:k==="pm25"?7:v}]]));
    return {type:"sensor-history",deviceId,hours,trends};
  }};
  const air=loadRange(provider,7,{airOnly:true,priority:"co2"});
  const full=loadRange(provider,7);
  assert.equal((await air).scope,"air");
  assert.equal((await full).socketGroupComplete,true);
  assert.equal(queries,9);
});

test("relay issues only fixed read packets and binds them to the requesting viewer",()=>{
  const sent=[],received=[],relay=createVisitorRelay({transmit:r=>sent.push(r),sendLocal:r=>received.push(r)});
  relay.open();relay.receive(structuredClone(status));
  const range=historyGrid(7);
  const req={type:"diagnostic-history-request",days:7,stop:range.stop,requestId:"id",token:"private",force:false};
  relay.request({...req,days:500});assert.equal(sent.length,0);
  relay.request(req); assert.equal(sent.length,1); assert.equal(sent[0].token,undefined);
  relay.receive({...ready(range),requestId:"not-mine"});assert.equal(received.at(-1).error,"mismatch");
  relay.receive({...ready(range),requestId:sent[0].requestId,secret:"ignored"});
  assert.equal(received.at(-1).secret,undefined); assert.equal(received.at(-1).requestId,"id");
  assert.ok(unpackGrid(received.at(-1),range));
  relay.close();
});

test("legacy preview shares only the current closed grid and a force request invalidates it",async t=>{
  let at=day+1000;
  t.mock.method(Date,"now",()=>at);
  const cache=createPreviewGrid({delay:0,now:()=>at});
  let n=0;
  const cancel=cache.watch(async(deviceId,hours)=>{
    n++;
    return {type:"sensor-history",deviceId,hours,trends:Object.fromEntries(Object.entries(sample).map(([k,v])=>[k,[{time:day,value:v}]]))};
  });
  await new Promise(r=>setTimeout(r,24));
  cancel();
  assert.equal(n,9);
  assert.equal(cache.lookup(7,day)?.cached,true);
  assert.equal(cache.lookup(7,day,true),null);
  assert.equal(cache.lookup(7,day),null);
  assert.equal(cache.lookup(30,day),null);
});

import test from "node:test";
import assert from "node:assert/strict";
import { historyGrid, unpackGrid } from "../web/src/shared/history-grid.js";
import { makeSnapshot } from "../web/src/shared/review-snapshot.js";
import { analyzeCSV } from "../web/src/review/engine.js";
import { loadRange } from "../web/src/twin/data/diagnostic-history.js";
import { createBatchHistory, historyFlux, packetFromRows } from "../scripts/diagnostic-batch.mjs";
import { calibratedHistory, historyValue, normalizeField, sensorTrends } from "../scripts/sensor-fields.mjs";
import { createPreviewGrid } from "../scripts/review-history-grid.mjs";
import { createClosedHistoryCache, createVisitorRelay } from "../scripts/review-monitor.mjs";

// Use the actual room reducer without opening a browser, WebSocket or database.
const oldWindow = globalThis.window;
globalThis.window = {location:{search:""},matchMedia:()=>({addEventListener(){}})};
const { roomSeries } = await import("../web/src/twin/data/derived.js");
if (oldWindow === undefined) delete globalThis.window;
else globalThis.window = oldWindow;

const minute=60000, hk=480*minute;
const env=["AM103-05","AM103-06","AM103-07","AM103-08","AM308-01"];
const plugs=["WS523-01","WS523-02","WS523-03","WS523-04"];
const offset={AM103_05:-25,AM103_06:15,AM103_07:0,AM103_08:-12,AM308_01:2};
const config={co2:{sensors:Object.keys(offset),sensorOffsetsPpm:offset}};
const iso = n => new Date(n).toISOString();
const wire = v => JSON.parse(JSON.stringify(v));

// Influx aggregateWindow(fn:last) labels the RIGHT edge. Generate raw
// measurements and field names independently of the matrix channel order.
function readings(time,{alias=false,pm=8,co2=500}={}) {
  const id = name => alias ? name : name.replaceAll("-","_");
  const row = (device,field,value) => ({_time:iso(time),_measurement:id(device),_field:field,_value:value});
  return [
    ...env.flatMap((name,i) => [
      row(name,alias?"CO_2_ppm":"co2_ppm",co2+i+offset[name.replace("-","_")]),
      row(name,alias?"Temp":"temperature_c",23.5+i/10),
      row(name,alias?"rh":"relative_humidity_pct",55+i),
    ]),
    row("AM308-01",alias?"PM_2_5_ug_m3":"pm2_5_ug_m3",pm),
    ...plugs.map((name,i) => row(name,alias?"Active Power":"active_power",String(i*5))),
  ];
}

const prefilter = range => {
  const flux = historyFlux("offline",range);
  const body = flux.match(/r\._field =~ \/\(\?i\)([^/]+)\//)[1];
  return new RegExp(body,"i");
};

test("the Flux prefilter keeps raw diagnostic aliases and field metadata agrees with sensor charts", () => {
  const include = prefilter(historyGrid(7));
  const fields = [
    ["co2","ppm",["CO2","co2_ppm","Co_2_ppm","co2 concentration"]],
    ["temperature","°C",["temp","Temperature (°C)","temperature_c"]],
    ["humidity","%",["RH","relativeHumidity","relative_humidity_pct","humidity"]],
    ["pm25","µg/m³",["pm2.5_ug_m3","pm_2_5_ug_m3","PM25_UG_M3"]],
    ["activePower","W",["active_power","ACTIVE POWER","activePower"]],
  ];
  for (const [key,unit,spellings] of fields) for (const field of spellings) {
    assert.ok(include.test(field),field);
    assert.deepEqual(normalizeField(field),{key,unit,sourceField:field});
  }
  assert.deepEqual(normalizeField(" tvoc_index "),{key:"tvoc",unit:"index",sourceField:"tvoc_index"});
  assert.equal(normalizeField("condition_code").key,"weatherCode");
  assert.equal(normalizeField("socket_status").key,"socketStatus");
  assert.equal(normalizeField("new_sensor_field").key,"newSensorField");
  assert.equal(historyValue("socketStatus",false),0);
  assert.equal(historyValue("socketStatus",true),1);
});

test("a calibration offset cannot rescue non-physical raw values or hide an invalid duplicate", () => {
  const pairs = [[1,0],[2,-1],[3,null],[4,500],[5,999999]];
  assert.deepEqual(calibratedHistory("AM103-05",pairs,config),[[1,null],[2,null],[3,null],[4,525],[5,null]]);
  assert.deepEqual(calibratedHistory("AM103-06",[{time:0,value:15}],config),[{time:0,value:null}]);
  assert.equal(pairs[0][1],0);
  for (const key of ["co2","pm25","humidity","activePower","temperature"]) {
    for (const bad of [null,undefined,false,true,"","  ","NaN","0x10",[],Infinity]) {
      assert.equal(historyValue(key,bad),null);
    }
  }
  assert.equal(historyValue("activePower","0"),0);
  assert.equal(historyValue("temperature"," -1.25e+1 "),-12.5);
  const range=historyGrid(7,Date.UTC(2026,11,9));
  const last=readings(range.stop);
  const rows=[...readings(range.stop-20*minute),...last,{...last[0],_value:0},last[0]];
  const tape=sensorTrends(rows.filter(r=>r._measurement==="AM103_05"),"AM103-05",config);
  assert.deepEqual(tape.co2.map(p=>p.value),[500,500,null,500]);
  const packet=packetFromRows({range,rows,config,now:range.stop});
  assert.deepEqual(unpackGrid(packet,range,range.stop).sensors["AM103-05"].co2,[[range.stop-20*minute,500]]);
});

for (const days of [7,30]) test(`${days} d · native and per-device histories agree through the HK snapshot on every comparable slot`,async t=>{
  const step=(days===7?20:72)*minute, count=days===7?504:600;
  const stop=Date.UTC(2026,11,11,16,days===7?0:48), now=stop+10200;
  t.mock.method(Date,"now",()=>now);
  const range=historyGrid(days,now), include=prefilter(range);
  assert.equal(range.stop,stop);
  assert.equal(range.start,stop-count*step);
  const rows=[];
  for(let i=0;i<count;i++) {
    const data=readings(range.start+(i+1)*step,{alias:i%2,pm:i>=count-3 ? 42 : 8});
    if (i===count-5) data.push({...data.at(-1),_value:999},data.at(-1));
    rows.push(...data);
  }
  rows.push(...readings(range.start),...readings(stop+step),...readings(stop-1));
  rows.reverse();
  const perDevice = {kind:"live",requestDiagnosticSensor:async(deviceId,hours)=>{
    const data=rows.filter(r=>r._measurement.replaceAll("_","-")===deviceId);
    return {type:"sensor-history",deviceId,hours,trends:sensorTrends(data,deviceId,config)};
  }};
  const serial=await loadRange(perDevice,days);
  const packet=packetFromRows({range,rows:rows.filter(r=>include.test(r._field)),config,now});
  const full=unpackGrid(wire(packet),range,now);
  assert.equal(full.sensors["AM103-05"].co2.length,count);
  assert.equal(serial.sensors["AM103-05"].co2.length,days===30 ? count-1 : count);
  // The legacy rolling 720-hour request has an incomplete first window.
  // Native UTC-aligned sampling can legitimately return one additional slot.
  if(days===30) for(const channel of packet.matrix) channel[2][0]=null;
  const grid=await loadRange({kind:"live",supportsHistoryGrid:()=>true,
    requestDiagnosticRange:async()=>wire(packet),requestDiagnosticSensor:()=>assert.fail("unexpected fallback")},days);
  assert.deepEqual(grid.sensors,serial.sensors);
  assert.deepEqual(grid.sockets,serial.sockets);
  const snapshot=makeSnapshot(grid,roomSeries,false,now);
  assert.deepEqual(snapshot,makeSnapshot(serial,roomSeries,false,now));
  const a=analyzeCSV(snapshot.text,{sampledStepMinutes:step/minute});
  assert.equal(a.start,range.start+hk);
  assert.equal(a.end,stop+hk);
  assert.equal(a.rows.at(-1).t,stop-step+hk);
  assert.equal(a.rows.at(-1).co2,502);
  assert.equal(a.rows.at(-1).pm25,42);
  assert.equal(a.rows.at(-1).watts,30);
  assert.equal(a.rows.at(-5).watts,null);
  assert.deepEqual(snapshot.missingPlugs.get(stop-5*step+hk),["WS523-04"]);
  assert.equal(a.kWh,null);
});

for (const days of [7,30]) test(`${days} d · shifted grid replaces late rows and withdrawals, then refreshes older corrections at six hours`,async t=>{
  const step=(days===7?20:72)*minute;
  const stop=Date.UTC(2026,11,15), overlap=Math.ceil(240*minute/step)*step;
  const start=stop-overlap, corrected=start+step, older=start-step;
  let now=stop+4000;
  const queries=[];
  const service=createBatchHistory({config,bucket:"offline",now:()=>now,query:async flux=>{
    const [from,until]=[...flux.matchAll(/time\(v: "([^"]+)"\)/g)].map(m=>Date.parse(m[1]));
    queries.push([from,until]);
    const times=new Set([older,start,corrected,stop,until]);
    const rows=[];
    for (const at of times) {
      if (at<=from || at>until || (queries.length>1 && at===stop)) continue;
      const changed=queries.length>1 && (at===older || at===corrected);
      rows.push(...readings(at,{co2:changed?808:500,pm:changed?44:8}));
    }
    return rows;
  }});
  t.after(()=>service.close());
  const first=await service.read({days});
  const original=wire(first);
  now+=3*step;
  const tail=unpackGrid(await service.read({days}),historyGrid(days,now),now);
  assert.deepEqual(first,original);
  assert.deepEqual(queries[1],[start,stop+3*step]);
  assert.deepEqual(tail.sensors["AM103-05"].co2,[[older,500],[start,500],[corrected,808],[stop+3*step,500]]);
  assert.deepEqual(tail.sensors["AM308-01"].pm25,[[older,8],[start,8],[corrected,44],[stop+3*step,8]]);
  now=stop+360*minute+4000;
  const range=historyGrid(days,now);
  const refreshed=unpackGrid(await service.read({days}),range,now);
  assert.deepEqual(queries[2],[range.start,range.stop]);
  assert.deepEqual(refreshed.sensors["AM103-05"].co2[0],[older,808]);
  assert.ok(!refreshed.sensors["AM308-01"].pm25.some(([t])=>t===stop));
});

test("a rate-limited manual refresh cannot regress to the older shared packet when the browser cache expires",async t=>{
  const stop=Date.UTC(2026,11,15);
  let now=stop+2000, pm=43, queries=0, serial=0;
  t.mock.method(Date,"now",()=>now);
  const service=createBatchHistory({bucket:"offline",config,now:()=>now,query:async()=>{
    queries++;
    return readings(stop,{pm});
  }});
  t.after(()=>service.close());
  const provider={kind:"live",supportsHistoryGrid:()=>true,
    requestDiagnosticRange:(days,stop,{force})=>service.read({days,stop,force}),
    requestDiagnosticSensor:async(deviceId,hours)=>{
      serial++;
      const data=readings(stop,{pm}).filter(r=>r._measurement.replaceAll("_","-")===deviceId);
      return {type:"sensor-history",deviceId,hours,trends:sensorTrends(data,deviceId,config)};
    }};
  const last = async (p,force=false) => (await loadRange(p,7,{force})).sensors["AM308-01"].pm25.at(-1)[1];
  assert.equal(await last(provider),43);
  now+=4000;
  pm=18;
  assert.equal(await last(provider,true),18);
  assert.equal(await last({...provider}),18);
  assert.equal(serial,18);
  assert.equal(queries,1);
  now+=599999;
  assert.equal(await last(provider),18);
  assert.equal(queries,1);
  now++;
  assert.equal(await last(provider),18);
  assert.equal(queries,2);
  assert.equal(await last({...provider}),18);
  assert.equal(queries,2);
});

test("a pre-refresh in-flight packet drains for its viewers but never seeds a new cache entry",async t=>{
  const stop=Date.UTC(2026,11,15);
  let now=stop+3000, deliver, queries=0;
  const service=createBatchHistory({bucket:"offline",config,now:()=>now,query:async()=>{
    queries++;
    return queries===1 ? new Promise(resolve=>{deliver=resolve;}) : readings(stop,{pm:18});
  }});
  t.after(()=>service.close());
  const first=service.read({days:7});
  await Promise.resolve();
  assert.equal((await service.read({days:7,force:true})).error,"busy");
  assert.equal((await service.read({days:7})).error,"busy");
  deliver(readings(stop,{pm:43}));
  const last = packet => unpackGrid(packet,historyGrid(7,now),now).sensors["AM308-01"].pm25.at(-1)[1];
  assert.equal(last(await first),43);
  assert.equal((await service.read({days:7})).error,"busy");
  now+=10000;
  const [a,b]=await Promise.all([service.read({days:7,force:true}),service.read({days:7,force:true})]);
  assert.equal(last(a),18);
  assert.equal(last(b),18);
  assert.equal(last(await service.read({days:7})),18);
  assert.equal(queries,2);
});

function viewer(t,cache,grid) {
  const sent=[], received=[];
  const relay=createVisitorRelay({cache,grid,transmit:m=>sent.push(m),sendLocal:m=>received.push(m)});
  t.after(()=>relay.close());
  relay.open();
  relay.receive({type:"bridge-status",connected:true,features:{}});
  const ask = (deviceId,id,force=false) => relay.request({type:"sensor-history-request",deviceId,
    requestId:"diagnostic-"+id,hours:200,force});
  const reply = (i,trends) => relay.receive({...sent[i],type:"sensor-history",trends});
  const result = id => received.find(m=>m.requestId==="diagnostic-"+id);
  return {relay,sent,ask,reply,result};
}

test("legacy preview aborts speculation on refresh while preserving callers of the dispatched read", async t=>{
  const stop=Date.UTC(2026,11,15);
  t.mock.method(Date,"now",()=>stop+1000);
  const grid=createPreviewGrid({delay:0});
  const v=viewer(t,createClosedHistoryCache(),grid);
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(v.sent.map(m=>m.deviceId),["AM308-01"]);
  v.ask("AM308-01","foreground");
  v.relay.request({type:"diagnostic-history-request",days:7,stop,force:true,requestId:"grid"});
  v.ask("AM308-01","fresh",true);
  assert.equal(v.sent.length,1);
  const reply = pm=>sensorTrends(readings(stop,{pm}).filter(r=>r._measurement==="AM308_01"),"AM308-01",config);
  v.reply(0,reply(43));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(v.result("foreground").trends.pm25[0].value,43);
  assert.equal(v.result("fresh"),undefined);
  assert.deepEqual(v.sent.map(m=>m.deviceId),["AM308-01","AM308-01"]);
  v.reply(1,reply(18));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(v.result("fresh").trends.pm25[0].value,18);
  assert.equal(v.sent.length,2);
  assert.equal(grid.lookup(7,stop),null);
});

test("legacy concurrent refreshes share one fresh read across visitors, even if the old response arrives last",t=>{
  const stop=Date.UTC(2026,11,15);
  t.mock.method(Date,"now",()=>stop+1000);
  const cache=createClosedHistoryCache(), device="WS523-01";
  const [a,b,c]=[1,2,3].map(()=>viewer(t,cache));
  const values = value => ({activePower:Array.from({length:504},(_,i)=>({time:stop-(503-i)*20*minute,value}))});
  a.ask(device,"old");
  b.ask(device,"old");
  b.ask(device,"new",true);
  c.ask(device,"new",true);
  c.ask(device,"reader");
  assert.deepEqual([a.sent.length,b.sent.length,c.sent.length],[1,1,0]);
  b.reply(0,values(18));
  a.reply(0,values(43));
  c.ask(device,"after");
  const watts = (v,id) => v.result(id).trends.activePower.at(-1).value;
  assert.equal(watts(a,"old"),43);
  assert.equal(watts(b,"old"),43);
  assert.equal(watts(b,"new"),18);
  for (const id of ["new","reader","after"]) assert.equal(watts(c,id),18);
  assert.equal(c.sent.length,0);
});

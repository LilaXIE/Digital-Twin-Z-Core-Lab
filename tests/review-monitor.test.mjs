import test from "node:test";
import assert from "node:assert/strict";
import {createClosedHistoryCache, createVisitorRelay, particleHours,query,withParticles} from "../scripts/review-monitor.mjs";
import {buildSensorHistoryQuery} from "../scripts/sensor-history.mjs";
test("local visitor reads only ZB202 history without forwarding writes or credentials",()=>{
  for(const type of ["login","resume","feedback","socket-control","calendar","assistant-ask","set-control-mode"])assert.equal(query({type}),null);
  assert.deepEqual(query({type:"room-history-request",hours:24,token:"unused",requestId:"1",stepMinutes:10}),{type:"room-history-request",hours:24,stepMinutes:20,requestId:"1"});
});
test("AM308 sensor windows never straddle a room boundary",()=>{
  assert.equal(particleHours(24),25);
  assert.equal(particleHours(48),50);
  for(let hours=1;hours<=48;hours++) {
    const req=query({type:"room-history-request",hours});
    const sourceHours=particleHours(req.hours);
    const flux=buildSensorHistoryQuery({deviceId:"AM308-01",bucket:"test",hours:sourceHours,stop:0});
    const seconds=Number(flux.match(/every: (\d+)s, fn: last/)[1]);
    assert.ok(sourceHours>=hours);
    assert.equal((req.stepMinutes*60)%seconds,0);
  }
});
test("AM308 history fills only real bins and respects native PM data",()=>{
  const h={sensors:{"AM308-01":{}},stepMinutes:10,start:0,stop:1800000};
  const points=[{time:100,value:32},{time:600000,value:38},{time:1500000,value:0}];
  withParticles(h,points);withParticles(h,[{time:200,value:1}]);
  assert.deepEqual(h.sensors["AM308-01"].pm25,[[600000,35],[1800000,0]]);
});
test("AM308 extended range, duplicates and errors cannot add spurious room readings",()=>{
  const history={sensors:{"AM308-01":{}},stepMinutes:20,start:1200000,stop:4800000};
  const samples=[
    null,{time:1200000,value:201},{time:1350000,value:41},{time:1350000,value:41},
    {time:1500000,value:37},{time:2400000,value:42},{time:2400000,value:100},
    {time:2550000,value:null},{time:2700000,value:-1},{time:2850000,value:Infinity},
    {time:4800000,value:0},{time:4800001,value:201},
  ];
  withParticles({...history,error:"unavailable"},samples);
  assert.equal(history.sensors["AM308-01"].pm25,undefined);
  withParticles(history,samples);
  assert.deepEqual(history.sensors["AM308-01"].pm25,[[2400000,39],[4800000,0]]);
  assert.equal(history.particleSource,"AM308-window-samples");
});

const midnight = Date.UTC(2026, 11, 14);
const minute = 60000;
const sensor = (requestId, deviceId = "AM308-01", hours = 25) =>
  ({ type: "sensor-history-request", requestId, deviceId, hours });
const room = requestId => ({ type: "room-history-request", requestId, hours: 24 });
const respond = (wire, trends = {}, more = {}) => ({
  ...wire, type: "sensor-history", trends, ...more,
});
const roomReply = (wire, more = {}) => ({
  ...wire, type: "room-history", hours: 24, stepMinutes: 20,
  start: midnight - 1420 * minute, stop: midnight + 20 * minute,
  sensors: { "AM308-01": { co2: [[midnight, 410]] } }, sockets: {}, ...more,
});
function mockTime(t, offset = 5) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: midnight + offset * minute });
  return ms => t.mock.timers.tick(ms);
}
function connect(t, cache, ready = true) {
  const upstream = [], received = [];
  const relay = createVisitorRelay({ cache, transmit: m => upstream.push(m), sendLocal: m => received.push(m) });
  t.after(() => relay.close());
  if (ready) relay.open();
  return { ...relay, upstream, received };
}

test("visitor schema rejects unusual input and never forwards writes, credentials or local flags", t => {
  mockTime(t);
  const r = connect(t, undefined, false);
  r.request({ type: "socket-control", key: "secret" });
  r.request(sensor("a", ["AM103-05"]));
  r.request(sensor("b", "AM103-05", { toString: false }));
  r.request({ ...sensor("diagnostic-z", "AM103-05", 200), force: true, token: "sensitive", devEui: "no" });
  assert.equal(r.upstream.length, 0);
  r.open();
  assert.deepEqual(r.upstream, [sensor(r.upstream[0].requestId, "AM103-05", 200)]);
  assert.notEqual(r.upstream[0].requestId, "diagnostic-z");
  r.receive({ type: "session", token: "no" });
  r.receive({ type: "bridge-status", connected: true, features: { assistant: true, writes: true } });
  assert.deepEqual(r.received, [{ type: "bridge-status", connected: true,
    features: { assistant: false, localMonitor: true } }]);
});

test("room PM, device detail and diagnostic reads use FIFO; equal live reads share one flight", t => {
  mockTime(t);
  const r = connect(t);
  r.request(sensor("diagnostic-a", "AM103-05", 200));
  r.request(room("room-a"));
  r.request(room("room-a"));
  r.request(room("room-b"));
  r.request(sensor("chart", "WS523-01", 24));
  assert.equal(r.upstream.length, 2);
  r.receive(roomReply(r.upstream[1]));
  r.request(sensor("detail"));
  assert.equal(r.upstream.length, 2, "no automatic PM request until the lane clears");
  r.receive(respond(r.upstream[0]));
  assert.equal(r.upstream[2].deviceId, "WS523-01");
  r.receive(respond(r.upstream[2]));
  assert.equal(r.upstream[3].deviceId, "AM308-01");
  assert.equal(r.upstream[3].hours, 25);
  const pm25 = [{ time: midnight - 150000, value: 3 }, { time: midnight, value: 5 },
    { time: midnight + minute, value: 100 }]; // falls in the in-progress room window
  r.receive(respond(r.upstream[3], { pm25 }));
  assert.deepEqual(r.received.map(m => m.requestId), ["diagnostic-a", "chart", "room-a", "room-b", "detail"]);
  for (const m of r.received.slice(2, 4)) {
    assert.equal(m.completedThrough, midnight);
    assert.equal(m.particleSource, "AM308-window-samples");
    assert.deepEqual(m.sensors["AM308-01"].pm25, [[midnight, 4]]);
    assert.deepEqual(m.sensors["AM308-01"].co2, [[midnight, 410]]);
  }
  assert.deepEqual(r.received[4].trends.pm25, pm25);
  assert.equal(r.upstream.length, 4);
});

test("a busy reply retries with a new ID, late or unrelated messages cannot settle the new attempt", t => {
  const tick = mockTime(t);
  const r = connect(t);
  r.request(room("room"));
  r.receive(roomReply(r.upstream[0]));
  const first = r.upstream[1];
  r.receive(respond(first, {}, { error: "History query busy; retry shortly" }));
  r.receive(respond(first, { pm25: [{ time: midnight, value: 999 }] }));
  tick(249);
  assert.equal(r.upstream.length, 2);
  tick(1);
  const second = r.upstream[2];
  assert.notEqual(first.requestId, second.requestId);
  r.receive(respond(first, { pm25: [{ time: midnight, value: 999 }] }));
  r.receive(roomReply(second));
  assert.equal(r.received.length, 0);
  r.receive(respond(second, { pm25: [{ time: midnight, value: 0 }] }));
  assert.deepEqual(r.received[0].sensors["AM308-01"].pm25, [[midnight, 0]]);
  tick(100000);
  assert.equal(r.received.length, 1);
});

test("no PM sample, busy, mismatched replies, failure and timeout keep the other room data", t => {
  const tick = mockTime(t);
  const r = connect(t);
  for (const code of ["empty", "busy", "mismatch", "unavailable", "timeout"]) {
    r.request(room(code));
    r.receive(roomReply(r.upstream.at(-1)));
    const wire = r.upstream.at(-1);
    if (code === "timeout") {
      tick(15000);
      r.receive(respond(wire, { pm25: [{ time: midnight, value: 1 }] }));
    } else if (code === "busy") {
      for (const delay of [250,700,1800,0]) {
        r.receive(respond(r.upstream.at(-1), {}, { error: "busy" }));
        tick(delay);
      }
    } else {
      const override = code === "mismatch" ? { deviceId: "AM103-05" } :
        code === "unavailable" ? { error: "upstream unavailable" } : {};
      r.receive(respond(wire, {}, override));
    }
    const m = r.received.at(-1);
    assert.equal(m.requestId, code);
    assert.equal(m.particleError, code);
    assert.equal(m.error, undefined);
    assert.equal(m.sensors["AM308-01"].pm25, undefined);
    assert.deepEqual(m.sensors["AM308-01"].co2, [[midnight, 410]]);
  }
  assert.equal(r.received.length, 5);
});

test("bounded waiting jobs, bounded duplicate fan-out and no late work after close", t => {
  const tick = mockTime(t);
  const r = connect(t);
  for (let i=1; i<=13; i++) r.request(sensor("q"+i, "AM308-01", i));
  assert.equal(r.upstream.length, 1);
  assert.equal(r.received[0].error, "queue-full");
  r.request(room("room"));
  r.receive(roomReply(r.upstream.at(-1)));
  assert.equal(r.received.at(-1).particleError, "queue-full");
  tick(25000);
  assert.equal(r.received.length, 14);
  assert.equal(r.received.filter(m => m.error === "timeout").length, 12);
  const s = connect(t);
  for (let i=0; i<25; i++) s.request(sensor("duplicate"+i));
  assert.equal(s.upstream.length, 1);
  assert.equal(s.received.at(-1).error, "queue-full");
  s.receive(respond(s.upstream[0], {}, {error:"busy"}));
  s.close();
  tick(80000);
  assert.equal(s.upstream.length, 1);
  assert.equal(s.received.length, 1);
});

test("native particles are preserved, missing AM308 metadata can be recovered from identified particles", t => {
  mockTime(t);
  const r = connect(t);
  r.request(room("native"));
  const sensors = { "AM308-01": { pm25: [[midnight, 11]] } };
  r.receive(roomReply(r.upstream[0], { sensors }));
  assert.equal(r.upstream.length, 1);
  assert.deepEqual(r.received[0].sensors, sensors);
  r.request(room("absent"));
  r.receive(roomReply(r.upstream[1], { sensors: {} }));
  r.receive(respond(r.upstream[2], { pm25: [{ time: midnight, value: 18 }] }));
  assert.deepEqual(r.received[1].sensors["AM308-01"].pm25, [[midnight,18]]);
});

function powerSeries(hours) {
  // Both query edges may be partial, the client only uses whole UTC windows.
  const activePower = Array.from({ length:600 }, (_,i) => ({
    time: midnight - (599-i)*hours*6000, value: i,
  }));
  activePower.push({ time:midnight+minute, value:8000 });
  return { activePower };
}
for (const hours of [200, 720]) {
  test("shared diagnostic cache " + hours + " h serves only complete aligned data; detail and refresh bypass it", t => {
    const tick = mockTime(t);
    const cache = createClosedHistoryCache();
    const a = connect(t, cache), b = connect(t, cache);
    const read = id => sensor("diagnostic-"+id, "WS523-01", hours);
    a.request(read("one"));
    b.request(read("two"));
    assert.equal(b.upstream.length, 0, "the second browser joins the first request");
    const series = powerSeries(hours);
    a.receive(respond(a.upstream[0],series));
    assert.equal(a.received[0].requestId,"diagnostic-one");
    assert.equal(b.received[0].requestId,"diagnostic-two");
    const completedAt = Date.now();
    tick(1500);
    b.request(read("three"));
    const hit = b.received[1];
    assert.equal(b.upstream.length,0);
    assert.equal(hit.requestId,"diagnostic-three");
    assert.equal(hit.cachedAt,completedAt);
    assert.equal(hit.completedThrough,midnight);
    assert.equal(hit.trends.activePower.length,hours===200?504:599);
    assert.equal(hit.trends.activePower.at(-1).value,599);
    assert.ok(hit.trends.activePower.every(({time})=>time<=midnight && time%(hours*6000)===0));
    b.request(sensor("detail", "WS523-01", hours));
    assert.equal(b.upstream.length,1);
    b.receive(respond(b.upstream.at(-1),series));
    assert.equal(b.received.at(-1).trends.activePower.length,601);
    b.request({ ...read("refresh"),force:true });
    assert.equal(b.upstream.length,2);
    assert.equal(b.upstream.at(-1).force,undefined);
    b.receive(respond(b.upstream.at(-1),series));
    tick(5*minute+1);
    a.request(read("expired"));
    assert.equal(a.upstream.length,2);
  });
}

test("sharing expires on the next window and failed, partial, invalid, duplicate or misaligned replies never enter the cache", t => {
  const tick = mockTime(t,19);
  const cache = createClosedHistoryCache();
  const a = connect(t,cache), b = connect(t,cache);
  const read = id => sensor("diagnostic-"+id, "WS523-01", 200);
  a.request(read("old"));
  a.receive(respond(a.upstream[0],powerSeries(200)));
  tick(minute);
  b.request(read("new"));
  assert.equal(b.upstream.length,1);
  const x=connect(t,cache), y=connect(t,cache);
  const cases = ["failure","empty","gap","negative","misaligned","duplicate","wrong hours"];
  for (const [i,kind] of cases.entries()) {
    const request = sensor("diagnostic-test-"+i, "WS523-02", 720);
    const series = powerSeries(720);
    const override={};
    if (kind==="failure") override.error="failed";
    if (kind==="empty") series.activePower.length=0;
    if (kind==="gap") series.activePower.splice(500,1);
    if (kind==="negative") series.activePower[50].value=-1;
    if (kind==="misaligned") series.activePower[36].time++;
    if (kind==="duplicate") series.activePower.push(series.activePower[20]);
    if (kind==="wrong hours") override.hours=24;
    x.request(request);
    assert.equal(x.upstream.length,i+1);
    x.receive(respond(x.upstream.at(-1),series,override));
    y.request(request);
    assert.equal(y.upstream.length,i+1,kind);
    y.receive(respond(y.upstream.at(-1),{}, {error:"failed"}));
  }
});

test("cached AM308 requires CO2, temperature, humidity and PM. Owner close releases other clients to retry", t => {
  mockTime(t);
  const cache = createClosedHistoryCache();
  const x=connect(t,cache),y=connect(t,cache);
  const request = sensor("diagnostic-pm","AM308-01",200);
  x.request(request);
  y.request(request);
  x.close();
  assert.equal(y.received[0].error,"busy");
  y.request(request);
  assert.equal(y.upstream.length,1);
  const points=powerSeries(200).activePower.map(({time})=>({time,value:24}));
  const partial={co2:points,temperature:points,humidity:points};
  y.receive(respond(y.upstream[0],partial));
  y.request(request);
  assert.equal(y.upstream.length,2);
  y.receive(respond(y.upstream[1],{ ...partial, pm25:points }));
  y.request(request);
  assert.equal(y.upstream.length,2);
  assert.equal(y.received.at(-1).trends.pm25.length,504);
});

test("a pending query cannot revive an expired lane or seed the next slot", t => {
  const tick = mockTime(t, 19);
  const a=connect(t,undefined,false);
  a.request(sensor("cold"));
  tick(25000);
  a.open();
  assert.equal(a.upstream.length,0);
  assert.equal(a.received[0].error,"timeout");
  const cache=createClosedHistoryCache();
  const b=connect(t,cache), c=connect(t,cache);
  tick(30000);
  b.request(sensor("diagnostic-x","WS523-01",200));
  tick(6000);
  b.receive(respond(b.upstream[0],powerSeries(200)));
  c.request(sensor("diagnostic-y","WS523-01",200));
  assert.equal(c.upstream.length,1);
});

test("a new room window never reuses an older active one. A room error cannot initiate PM reads", t => {
  const tick = mockTime(t, 19.95);
  const r=connect(t);
  r.request(room("old"));
  tick(5000);
  r.request(room("new"));
  r.receive(roomReply(r.upstream[0], { error:"failed" }));
  assert.equal(r.received[0].requestId,"old");
  assert.equal(r.received[0].error,"unavailable");
  assert.equal(r.upstream[1].type,"room-history-request");
  r.receive(roomReply(r.upstream[1], { stepMinutes:10 }));
  assert.equal(r.received[1].requestId,"new");
  assert.equal(r.received[1].error,"mismatch");
  assert.equal(r.upstream.length,2);
});

function fullRoom(wire) {
  const series = value => Array.from({length:72},(_,i)=>[midnight+(i-70)*20*minute,value]);
  const sensors = {};
  for (const id of ["AM103-05","AM103-06","AM103-07","AM103-08","AM308-01"]) {
    sensors[id] = {co2:series(430),temperature:series(21),humidity:series(50)};
  }
  sensors["AM308-01"].pm25 = series(9);
  const sockets = {};
  for (const id of ["WS523-01","WS523-02","WS523-03","WS523-04"]) sockets[id] = series(0);
  const events = [0,1].map(i=>({t:midnight+i*minute,deviceId:"WS301-01",type:"door"}));
  return roomReply(wire,{sensors,sockets,events,solar:series(100)});
}

test("room cache shares closed observations only and preserves client IDs, clock and explicit force semantics", t => {
  const tick = mockTime(t);
  const cache = createClosedHistoryCache(), a=connect(t,cache), b=connect(t,cache);
  a.request(room("first"));
  const raw=fullRoom(a.upstream[0]);
  raw.unknown="not part of the public schema";
  a.receive(raw);
  const sentAt=Date.now();
  tick(1000);
  b.request(room("second"));
  assert.equal(b.upstream.length,0);
  const hit=b.received[0];
  assert.equal(hit.requestId,"second");
  assert.equal(hit.cachedAt,sentAt);
  assert.equal(hit.completedThrough,midnight);
  assert.equal(hit.stop,midnight+20*minute);
  assert.equal(hit.unknown,undefined);
  assert.equal(hit.events.length,1);
  for(const series of [hit.sensors["AM308-01"].pm25,hit.sockets["WS523-01"],hit.solar]) {
    assert.equal(series.length,71);
    assert.equal(series.at(-1)[0],midnight);
  }
  assert.equal(a.received[0].sockets["WS523-01"].length,72);
  b.request({...room("refresh"),force:true});
  assert.equal(b.upstream.length,1);
  assert.equal(b.upstream[0].force,undefined);
  b.receive(roomReply(b.upstream[0],{error:"upstream failed"}));
  a.request(room("after-failure"));
  assert.equal(a.upstream.length,2,"failed refresh cannot revive a previous hit");
});

test("room cache waits for the PM supplement and preserves its provenance", t => {
  mockTime(t);
  const r=connect(t);
  r.request(room("original"));
  const raw=fullRoom(r.upstream[0]);
  const pm25=raw.sensors["AM308-01"].pm25.map(([time,value])=>({time,value}));
  delete raw.sensors["AM308-01"].pm25;
  r.receive(raw);
  assert.equal(r.received.length,0);
  r.receive(respond(r.upstream[1],{pm25}));
  r.request(room("again"));
  assert.equal(r.upstream.length,2);
  assert.equal(r.received[1].particleSource,"AM308-window-samples");
  assert.equal(r.received[1].sensors["AM308-01"].pm25.length,71);
  assert.ok(r.received[1].cachedAt);
});

test("room cache rejects partial, conflicting, invalid, malformed or missing required channels", t => {
  mockTime(t);
  for (const damage of [
    h=>h.sockets["WS523-02"].shift(),
    h=>h.sensors["AM308-01"].pm25.shift(),
    h=>h.sensors["AM103-05"].co2.push([midnight,999]),
    h=>{h.sensors["AM103-06"].humidity[1][1]=101;},
    h=>{delete h.sockets["WS523-01"];},
    h=>{h.sensors["AM103-07"].temperature[2]=null;},
    h=>{h.particleError="timeout";},
  ]) {
    const r=connect(t);
    r.request(room("check"));
    const h=fullRoom(r.upstream[0]);
    damage(h);
    r.receive(h);
    r.request(room("retry"));
    assert.equal(r.upstream.length,2);
  }
});

test("24 hour history cannot cross its TTL, the next closed boundary or a forced refresh in another tab", t => {
  const tick=mockTime(t,18);
  const cache=createClosedHistoryCache(), a=connect(t,cache), b=connect(t,cache);
  a.request(room("ttl"));
  a.receive(fullRoom(a.upstream[0]));
  tick(45000);
  a.request(room("expired"));
  assert.equal(a.upstream.length,2);
  b.request({...room("refresh"),force:true});
  b.receive(roomReply(b.upstream[0],{error:"failed"}));
  a.receive(fullRoom(a.upstream[1]));
  a.request(room("after-older-late-reply"));
  assert.equal(a.upstream.length,3);
  a.receive(fullRoom(a.upstream[2]));
  tick(60000);
  a.request(room("near-boundary"));
  assert.equal(a.upstream.length,4);
  a.receive(fullRoom(a.upstream[3]));
  tick(15000);
  b.request(room("new-grid"));
  assert.equal(b.upstream.length,2);
});

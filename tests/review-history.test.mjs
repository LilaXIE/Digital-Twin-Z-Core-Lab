import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { loadRange } from "../web/src/twin/data/diagnostic-history.js";

const HOUR = 3600000;
const DAY = HOUR * 24;
const end = Date.UTC(2026, 11, 14);
const weekStep = 20 * 60000;
const last = (time, value) => ({ time, value });
function at(t) {
  let now = end + 1234;
  t.mock.method(Date, "now", () => now);
  return ms => { now += ms; };
}
function complete(deviceId, hours) {
  return {
    type: "sensor-history", hours, deviceId, trends: {
      co2: [last(end, 440)], temperature: [last(end, 24)], humidity: [last(end, 60)],
      pm25: [last(end, 12)], activePower: [last(end, 0)], powerConsumption: [last(end, 500)],
    },
  };
}
const source = (query = complete) => ({ kind: "live", requestDiagnosticSensor: query });
const tick = () => new Promise(resolve => setImmediate(resolve));

test("seven days trim 200 h of last-of-window samples to 504 UTC grid cells, not means or nearest readings", async t => {
  at(t);
  const data = await loadRange(source((id, hours) => {
    const reply = complete(id, hours);
    reply.trends.co2 = [
      last(end, 470), last(end + 1, 800), last(end + weekStep, 900),
      last(end - weekStep + 1, 555), last(end - 7 * DAY, 455), last(end - 7 * DAY + weekStep, 480),
    ];
    return reply;
  }), 7);
  assert.equal(data.stepMinutes, 20);
  assert.equal(data.hours, 7 * 24);
  assert.equal(data.requestHours, 200);
  assert.equal(data.expected, 504);
  assert.equal(data.start, end - 7 * DAY);
  assert.equal(data.stop, end);
  assert.equal(data.aggregation, "last");
  assert.equal(data.kind, "sampled");
  assert.equal(data.socketGroupComplete, true);
  assert.deepEqual(data.failed, []);
  assert.equal(Object.keys(data.sensors).length, 5);
  assert.equal(Object.keys(data.sockets).length, 4);
  assert.deepEqual(data.sensors["AM103-05"].co2, [[end - 7 * DAY + weekStep, 480], [end, 470]]);
  assert.equal(data.sensors["AM103-05"].pm25, undefined);
  assert.deepEqual(data.sensors["AM308-01"].pm25, [[end, 12]]);
  assert.deepEqual(data.sockets["WS523-02"], [[end, 0]]);
});

test("30 d uses 72 minutes, rejects the truncated grid-aligned head and non-grid tail, keeps the denominator", async t => {
  at(t);
  const start = end - 30 * DAY;
  const step = 72 * 60000;
  const data = await loadRange(source((id, hours) => {
    const reply = complete(id, hours);
    reply.trends.co2 = Array.from({ length: 600 }, (_, i) => last(start + (i + 1) * step, 433));
    reply.trends.co2.push(last(end + 1234, 1250));
    return reply;
  }), 30);
  assert.equal(data.requestHours, 720);
  assert.equal(data.stepMinutes, 72);
  assert.equal(data.expected, 600);
  assert.equal(data.start, start);
  assert.equal(data.stop, end);
  const points = data.sensors["AM103-07"].co2;
  assert.equal(points.length, 599);
  assert.deepEqual(points[0], [start + 2 * step, 433]);
  assert.deepEqual(points.at(-1), [end, 433]);
});

test("duplicates cannot restore a conflict, invalid channels stay empty and failures are never zeroes", async t => {
  at(t);
  const data = await loadRange(source((id, hours) => {
    if (id === "WS523-04") return { error: "timeout" };
    if (id === "AM103-05") return complete("AM103-06", hours);
    if (id === "AM103-07") return complete(id, 720);
    if (id === "AM103-08") throw new Error("device failed");
    const reply = complete(id, hours);
    reply.trends.co2 = [last(end, 0), last(end - weekStep, 480), last(end - weekStep, 481), last(end - weekStep, 480)];
    reply.trends.temperature = [last(end, -111), last(end, -1), last(end - weekStep, "45")];
    reply.trends.humidity = [last(end, 110), last(end - weekStep, 45), last(end - weekStep, 45)];
    reply.trends.pm25 = [last(end, -1), last(end - weekStep, 0), last(end - 2 * weekStep, Infinity)];
    if (id === "WS523-03") reply.trends.activePower = [last(end, -1)];
    return reply;
  }), 7);
  assert.deepEqual(data.failureReasons, {
    "AM103-05": "mismatch", "AM103-07": "mismatch", "AM103-08": "request", "WS523-03": "empty", "WS523-04": "timeout",
  });
  assert.equal(data.socketGroupComplete, false);
  assert.equal(data.requiredSocketIds.length, 4);
  assert.equal(data.sockets["WS523-03"], undefined);
  assert.deepEqual(data.sensors["AM308-01"], { humidity: [[end - weekStep, 45]], pm25: [[end - weekStep, 0]] });
});

test("coalescing, serial requests, window expiry and forced refresh are provider-local", async t => {
  const advance = at(t);
  let calls = 0, busy = 0, peak = 0, forced = 0;
  const provider = source(async (id, hours, flags) => {
    if (flags.force) forced++;
    calls++;
    peak = Math.max(peak, ++busy);
    await tick();
    busy--;
    return complete(id, hours);
  });
  const progress = [];
  const [a, b, c] = await Promise.all([
    loadRange(provider, 7, { onProgress: p => progress.push(p.done) }),
    loadRange(provider, 7),
    loadRange(provider, 30),
  ]);
  assert.equal(c.days, 30);
  assert.equal(a, b);
  assert.equal(calls, 18);
  assert.equal(peak, 1);
  assert.deepEqual(progress, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(await loadRange(provider, 7), a);
  assert.equal(calls, 18);
  assert.notEqual(await loadRange(source(), 7), a);
  const fresh = await loadRange(provider, 7, { force: true });
  assert.notEqual(fresh, a);
  assert.equal(calls, 27);
  assert.equal(forced, 9);
  advance(weekStep);
  assert.equal((await loadRange(provider, 7)).stop, end + weekStep);
  assert.equal(calls, 36);
});

test("cancelling one viewer leaves a shared query alive; detaching the last stops further queries", async t => {
  at(t);
  let calls = 0;
  const provider = source(async (id, hours) => {
    calls++;
    await tick();
    return complete(id, hours);
  });
  const viewer = new AbortController();
  const one = loadRange(provider, 7, { signal: viewer.signal });
  const two = loadRange(provider, 7);
  viewer.abort();
  await assert.rejects(one, { name: "AbortError" });
  assert.equal((await two).days, 7);
  assert.equal(calls, 9);
  const lastViewer = new AbortController();
  await assert.rejects(loadRange(provider, 30, {
    signal: lastViewer.signal, onProgress: p => { if (p.done === 1) lastViewer.abort(); },
  }), { name: "AbortError" });
  const progress = [];
  const resumed = await loadRange(provider, 30, { onProgress:p => progress.push(p) });
  // The first validated reply was already acquired before cancellation.
  // The second attempt sends only the remaining eight queries.
  assert.equal(progress[0].reused, 1);
  assert.equal(progress[0].done, 1);
  assert.equal(calls, 18);
  assert.equal(resumed.days, 30);
});

test("selected channel gets its own preview before the batch, without parallel requests or a partial room total", async t => {
  at(t);
  for (const metric of ["pm25", "co2", "watts"]) {
    const calls=[], previews=[], progress=[];
    let loading=false;
    const provider=source(async (id,hours) => {
      assert.equal(loading,false);
      loading=true;
      calls.push(id);
      await tick();
      loading=false;
      return complete(id,hours);
    });
    const finished=await loadRange(provider,7,{
      priority:metric,
      onPreview:({metrics,history})=>previews.push({metrics,history,at:calls.length}),
      onProgress:p=>progress.push(p),
    });
    assert.equal(calls.length,9);
    assert.equal(new Set(calls).size,9);
    assert.equal(progress[0].deviceId,calls[0]);
    assert.deepEqual(progress[0].remaining,calls.slice(1));
    assert.deepEqual(progress.at(-1).remaining,[]);
    const early=previews.find(p=>p.metrics.includes(metric));
    assert.equal(early.history.preview,true);
    assert.equal(early.at,metric==="pm25"?1:metric==="watts"?4:5);
    assert.equal(early.history.stop,finished.stop);
    assert.equal(early.history.expected,504);
    if (metric==="pm25") {
      assert.equal(calls[0],"AM308-01");
      assert.deepEqual(early.metrics,["pm25"]);
      assert.deepEqual(Object.keys(early.history.sensors["AM308-01"]),["pm25"]);
    }
    if (metric==="co2") assert.equal(Object.keys(early.history.sensors).length,5);
    if (metric==="watts") assert.equal(Object.keys(early.history.sockets).length,4);
    assert.equal(finished.preview,undefined);
    assert.deepEqual(finished.failed,[]);
  }
});

test("only successful responses containing every required channel can be resumed", async t=>{
  at(t);
  const calls=[], previews=[];
  const provider=source((id,hours)=>{
    const first=!calls.includes(id);
    calls.push(id);
    const reply=complete(id,hours);
    if (first && id==="AM308-01") delete reply.trends.pm25;
    if (first && id==="AM103-05") delete reply.trends.co2;
    if (first && id==="AM103-06") return {error:"timeout"};
    return reply;
  });
  const signal=new AbortController();
  await assert.rejects(loadRange(provider,7,{
    priority:"pm25",signal:signal.signal,onPreview:p=>previews.push(p),
    onProgress:p=>{if(p.done===5)signal.abort();},
  }),{name:"AbortError"});
  assert.equal(calls.length,5);
  assert.deepEqual(previews,[]);
  const resume=[];
  const result=await loadRange(provider,7,{priority:"pm25",onProgress:p=>resume.push(p)});
  assert.equal(resume[0].reused,2);
  assert.equal(resume[0].deviceId,"AM308-01");
  for(const id of ["AM308-01","AM103-05","AM103-06"])assert.equal(calls.filter(v=>v===id).length,2);
  assert.equal(calls.length,12);
  assert.deepEqual(result.failed,[]);
  assert.equal(result.sensors["AM308-01"].pm25.length,1);
});

test("an in-flight reply drains before resumption without leaking a stale preview or duplicating completed devices",async t=>{
  at(t);
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const sent=[], previews=[], resumed=[];
  const provider=source(async (id,hours)=>{
    sent.push(id);
    if(sent.length===2)await gate;
    return complete(id,hours);
  });
  const controller=new AbortController();
  const first=loadRange(provider,7,{signal:controller.signal,priority:"pm25",onPreview:p=>previews.push(...p.metrics)});
  await tick();
  assert.equal(sent.length,2);
  assert.deepEqual(previews,["pm25"]);
  controller.abort();
  await assert.rejects(first,{name:"AbortError"});
  const next=loadRange(provider,7,{priority:"watts",onProgress:p=>resumed.push(p)});
  await tick();
  assert.equal(sent.length,2);
  release();
  assert.equal((await next).socketGroupComplete,true);
  assert.equal(resumed[0].reused,1);
  assert.equal(sent.filter(id=>id==="AM308-01").length,1);
  assert.ok(sent.slice(2,6).every(id=>id.startsWith("WS523-")));
  assert.equal(sent.length,10);
  assert.deepEqual(previews,["pm25"]);
});

test("changing priority affects unsent devices only, and a missing channel cannot poison a later full batch",async t=>{
  at(t);
  let metric="pm25";
  const sent=[];
  const provider=source((id,hours)=>{
    sent.push(id);
    const reply=complete(id,hours);
    if(sent.length===1){
      metric="watts";
      delete reply.trends.pm25;
    }
    return reply;
  });
  const partial=await loadRange(provider,7,{priority:()=>metric});
  assert.equal(sent[0],"AM308-01");
  assert.ok(sent.slice(1,5).every(id=>id.startsWith("WS523-")));
  assert.equal(new Set(sent).size,9);
  assert.equal(partial.sensors["AM308-01"].pm25,undefined);
  const fresh=await loadRange(provider,7);
  assert.equal(sent.length,18);
  assert.equal(fresh.sensors["AM308-01"].pm25.length,1);
  assert.equal(await loadRange(provider,7,{onProgress(){throw new Error("detached");}}),fresh);
});

test("resumption is isolated by provider, period, cutoff and freshness, and force always reissues every request", async t=>{
  const advance=at(t);
  for(const change of ["provider","period","cutoff","expired","force"]){
    if(change==="cutoff")advance(weekStep-2000);
    const sent=[];
    const read=(id,hours,options)=>{sent.push({id,hours,force:options.force});return complete(id,hours);};
    const provider=source(read);
    const abort=new AbortController();
    await assert.rejects(loadRange(provider,7,{
      priority:"watts", signal:abort.signal, onProgress:p=>{if(p.done===4)abort.abort();},
    }),{name:"AbortError"});
    if(change==="cutoff")advance(2000); // pre-TTL expiry but across a closed window
    if(change==="expired")advance(600000);
    await loadRange(change==="provider"?source(read):provider,change==="period"?30:7,{force:change==="force"});
    assert.equal(sent.length,13,change);
    assert.equal(sent.filter(c=>c.force).length,change==="force"?9:0);
  }
});

test("busy replies back off, disconnects end the batch and partial batches are not cached", async t => {
  at(t);
  const delays = [];
  t.mock.method(globalThis, "setTimeout", (fn, delay) => { delays.push(delay); return setImmediate(fn); });
  let calls = 0;
  const provider = source((id, hours) => {
    calls++;
    if (calls === 1) return { error: "History query busy; retry shortly" };
    if (calls === 4) return { error: "offline" };
    return complete(id, hours);
  });
  const partial = await loadRange(provider, 7);
  assert.equal(calls, 4);
  assert.deepEqual(delays, [400]);
  assert.equal(partial.failed.length, 7);
  assert.equal(partial.socketGroupComplete, false);
  assert.deepEqual((await loadRange(provider, 7)).failed, []);
  assert.equal(calls, 13);
});

test("only real sensors and approved ranges are queried; no synthetic fallback after a failure", async t => {
  at(t);
  await assert.rejects(loadRange(source(), 24), { code: "unsupported" });
  await assert.rejects(loadRange({ ...source(), kind: "demo" }, 7), { code: "unsupported" });
  await assert.rejects(loadRange({ ...source(), isOpen: () => false }, 7), { code: "offline" });
  await assert.rejects(loadRange(source((id, hours) => ({ ...complete(id, hours), trends: {} })), 7), { code: "empty" });
});


// This is an in-memory cut through the real aggregation, chart and BIM data
// pipeline. The grid origin remains UTC even though review rows encode HKT.
test("72-minute labels survive Hong Kong conversion, coverage and required-plug checks without fictitious kWh", async t => {
  at(t);
  const previous = globalThis.window;
  globalThis.window = { location: { search: "?lang=zh" }, matchMedia: () => ({ addEventListener() {} }) };
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const { roomSeries } = await import("../web/src/twin/data/derived.js");
  const { sourceAt, makeSnapshot } = await import("../web/src/shared/review-snapshot.js");
  const { analyzeCSV } = await import("../web/src/review/engine.js");
  const step = 72 * 60000;
  const data = await loadRange(source((id, hours) => {
    if (id === "WS523-03") return { error: "timeout" };
    const reply = complete(id, hours);
    reply.trends.co2 = Array.from({ length: 600 }, (_, i) => last(end - i * step, 440 + i));
    return reply;
  }), 30);
  const snap = makeSnapshot(data, roomSeries, false);
  const a = analyzeCSV(snap.text, { sampledStepMinutes: data.stepMinutes });
  assert.equal(a.expected, 600);
  assert.equal(a.emptyRows, 1);
  assert.equal(a.stats.co2.count, 599);
  assert.equal(a.stats.watts.count, 0);
  assert.equal(a.coverage, 599 / 600);
  assert.equal(a.kWh, null);
  assert.equal(a.offKWh, null);
  const tLast = end - step + 8 * HOUR;
  assert.equal(a.rows.at(-1).t, tLast);
  assert.equal(a.rows.at(-1).co2, 440);
  assert.equal(sourceAt(data, "co2", tLast).length, 5);
  assert.deepEqual(sourceAt(data, "watts", tLast), []);
  assert.deepEqual(snap.missingPlugs.get(tLast), ["WS523-03"]);
});

test("diagnostic replies do not overwrite the device sheet, stale ids are ignored and a disconnect unblocks the queue", {
  skip: typeof nodeModule.registerHooks !== "function" && "The test adapter requires Node's synchronous module hooks",
}, async t => {
  const before = { window: globalThis.window, WebSocket: globalThis.WebSocket };
  const timers = new Set();
  const packets = [];
  let socket;
  class InMemorySocket {
    static OPEN = 1;
    static CLOSING = 2;
    readyState = 1;
    handlers = {};
    constructor() { socket = this; }
    addEventListener(name, cb) { this.handlers[name] = cb; }
    send(raw) { packets.push(JSON.parse(raw)); }
    receive(reply) { this.handlers.message({ data: JSON.stringify(reply) }); }
    close() { this.readyState = 3; this.handlers.close(); }
  }
  globalThis.WebSocket = InMemorySocket;
  globalThis.window = {
    location: { search: "?lang=zh" }, matchMedia: () => ({ addEventListener() {} }), addEventListener() {},
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
  };
  // Only replace the Vite import.meta.env-dependent URL resolver. No network.
  const hooks = nodeModule.registerHooks({
    resolve(specifier, context, next) {
      if (specifier.endsWith("/bridge-url.js") && context.parentURL?.endsWith("/twin/data/bridge.js")) {
        return { shortCircuit: true, url: "data:text/javascript,export function bridgeUrl(){return 'ws://localhost'}" };
      }
      return next(specifier, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    if (before.window === undefined) delete globalThis.window; else globalThis.window = before.window;
    globalThis.WebSocket = before.WebSocket;
  });
  const { connect, bridgeApi } = await import("../web/src/twin/data/bridge.js");
  const { live } = await import("../web/src/twin/data/store.js");
  connect();
  const request = () => bridgeApi.requestDiagnosticSensor("AM308-01", 200, { force: true });
  assert.equal((await bridgeApi.requestDiagnosticSensor("WS301-01", 200)).error, "unsupported");
  live.roomHistoryLoading = true;
  assert.equal((await request()).error, "busy");
  live.roomHistoryLoading = false;
  const sheet = { ...live.sensorHistory };
  const first = request();
  assert.equal((await request()).error, "busy");
  assert.equal(packets[0].force, true);
  assert.equal(packets.length, 1);
  assert.match(packets[0].requestId, /^diagnostic-/);
  const expired = [...timers][0];
  expired();
  assert.equal((await first).error, "timeout");
  const second = request();
  socket.receive({ ...complete("AM308-01", 200), requestId: packets[0].requestId });
  socket.receive({ ...complete("AM308-01", 200), requestId: packets[1].requestId });
  assert.equal((await second).requestId, packets[1].requestId);
  assert.equal(timers.size, 0);
  assert.deepEqual(live.sensorHistory, sheet);
  assert.equal(live.snapshots.size, 0);
  const third = request();
  socket.close();
  assert.equal((await third).error, "offline");
  assert.equal((await request()).error, "offline");

  // A room reply can cross a boundary in transit. Its partial mean must
  // remain ineligible even after the browser clock advances.
  const advance = at(t);
  connect();
  function room(requestId, completedThrough) {
    const points = [[end - weekStep, 425], [end, 430], [end + weekStep, 900]];
    return { type: "room-history", requestId, hours: 24, stepMinutes: 20,
      start: end - DAY + weekStep, stop: end + weekStep, completedThrough,
      sensors: { "AM308-01": { co2: points } }, sockets: { "WS523-01": points },
      solar: points, events: [{ t: end }, { t: end + 1 }] };
  }
  const sendRoom = () => bridgeApi.requestRoomHistory(24, 20);
  const started = sendRoom();
  const same = sendRoom();
  const sent = packets.at(-1);
  assert.equal(packets.filter(p => p.type === "room-history-request").length, 1);
  advance(weekStep);
  socket.receive(room(sent.requestId));
  const closed = await started;
  assert.equal(await same, closed);
  assert.equal(closed.completedThrough, end);
  assert.equal(closed.stop, end + weekStep);
  assert.equal(closed.sensors["AM308-01"].co2.length, 2);
  assert.equal(closed.sockets["WS523-01"].length, 2);
  assert.equal(closed.solar.length, 2);
  assert.deepEqual(closed.events, [{ t: end }]);
  const pmRequest = packets.at(-1);
  assert.equal(pmRequest.type, "sensor-history-request");
  assert.equal(pmRequest.deviceId, "AM308-01");
  assert.equal(pmRequest.hours, 25);
  const pmReply = { type: "sensor-history", deviceId: "AM308-01", hours: 25,
    requestId: pmRequest.requestId, trends: { pm25: [last(end, 17),last(end + weekStep, 99)] } };
  socket.receive(pmReply);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(live.roomHistory.particleSource, "AM308-window-samples");
  assert.deepEqual(live.roomHistory.sensors["AM308-01"].pm25, [[end, 17]]);
  assert.equal(closed.sensors["AM308-01"].pm25, undefined);
  assert.deepEqual(live.sensorHistory, sheet);

  const nativeJob = sendRoom();
  const native = room(packets.at(-1).requestId);
  native.sensors["AM308-01"].pm25 = [[end, 23]];
  socket.receive(native);
  assert.deepEqual((await nativeJob).sensors["AM308-01"].pm25, [[end, 23]]);
  assert.equal(packets.at(-1).type, "room-history-request");

  // A different query and its reply can supersede an earlier, slower one.
  const old = sendRoom();
  const oldId = packets.at(-1).requestId;
  const replacement = bridgeApi.requestRoomHistory(48, 20);
  socket.receive(room(packets.at(-1).requestId, end - weekStep));
  const current = await replacement;
  assert.equal(current.completedThrough, end - weekStep);
  assert.deepEqual(current.sensors["AM308-01"].co2, [[end - weekStep, 425]]);
  socket.receive(room(oldId));
  assert.equal(await old, null);
  assert.equal(live.roomHistory, current);
  assert.equal(live.roomHistoryLoading, false);
  const lost = sendRoom();
  const lostId = packets.at(-1).requestId;
  const previous = socket;
  previous.close();
  assert.equal(await lost, null);
  assert.equal(live.roomHistoryLoading, false);
  assert.equal(live.roomHistoryError, "offline");
  connect();
  const restored = sendRoom();
  previous.receive(room(lostId));
  assert.equal(live.roomHistoryLoading, true);
  socket.receive(room(packets.at(-1).requestId));
  assert.equal((await restored).completedThrough, end + weekStep);
  assert.equal(live.roomHistoryError, null);
  assert.equal(live.roomHistoryLoading, false);
  const staleParticles = { ...pmReply, requestId: packets.at(-1).requestId };
  const freshJob = sendRoom();
  socket.receive({ ...native, requestId: packets.at(-1).requestId });
  const fresh = await freshJob;
  socket.receive(staleParticles);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(live.roomHistory, fresh);
  assert.deepEqual(live.roomHistory.sensors["AM308-01"].pm25, [[end, 23]]);
  socket.close();

});

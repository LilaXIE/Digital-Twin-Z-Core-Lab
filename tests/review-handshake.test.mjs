import assert from "node:assert/strict";
import test from "node:test";
import * as nodeModule from "node:module";

// Transport and timers run in memory. Only Vite's import.meta.env is adapted.
// The real bridge URL selection, early socket, bridge handoff, event bus and
// telemetry ingestion run together, including the case where the UI is late.
const adapter = {
  skip: typeof nodeModule.registerHooks !== "function" && "Node synchronous module hooks required",
};
const query = "?lang=zh&demo=0&bridgePort=8792";
const endpoint = "ws://127.0.0.1:8792";
const fixtureReading = (co2, at=0) => ({
  type:"telemetry",deviceId:"AM103-05",values:{co2},
  receivedAt:new Date(Date.now() - 60_000 + at).toISOString(),
});

class Signals {
  events = new Map();
  addEventListener(type, fn) {
    if (!this.events.has(type)) this.events.set(type, new Set());
    this.events.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.events.get(type)?.delete(fn); }
  emit(type, data) {
    for (const fn of [...this.events.get(type) || []]) fn({type, data});
  }
}

let serial = 0;
async function fixture(t) {
  const sockets = [], sent = [], events = [], session = new Map();
  const timers = new Map();
  const schedule = (fn,ms) => { timers.set(fn,ms); return fn; };
  const cancel = id => timers.delete(id);
  const fire = fn => { assert.ok(timers.delete(fn)); fn(); };
  const tab = Object.assign(new Signals(),{
    location:new URL("http://127.0.0.1:5202/twin.html"+query),
    matchMedia:()=>new Signals(),
    sessionStorage:{getItem:key=>session.get(key)??null},
    setTimeout:schedule,clearTimeout:cancel,
  });
  class Socket extends Signals {
    static OPEN=1;
    static CLOSING=2;
    readyState=0;
    constructor(url) { super(); this.url=url; sockets.push(this); }
    open() { this.readyState=1; this.emit("open"); }
    send(raw) { assert.equal(this.readyState, 1); sent.push(JSON.parse(raw)); }
    receive(message) { this.emit("message",typeof message==="string"?message:JSON.stringify(message)); }
    close() {
      if (this.readyState===3) return;
      this.readyState=3;
      this.emit("close");
    }
  }
  const restore=[];
  let off;
  t.after(()=>{
    try {
      off?.();
      tab.emit("pagehide");
      tab.emit("beforeunload");
      timers.clear();
    } finally {
      for (const fn of restore) fn();
    }
  });
  for (const [name,value] of Object.entries({
    window:tab, location:tab.location, sessionStorage:tab.sessionStorage, WebSocket:Socket,
  })) {
    const old=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,writable:true,value});
    restore.push(()=>{
      if (old) Object.defineProperty(globalThis,name,old);
      else delete globalThis[name];
    });
  }
  const sourceURL = new URL("../web/src/shared/bridge-url.js",import.meta.url);
  const urlAdapter = "import {bridgeUrl as resolve} from "+JSON.stringify(sourceURL.href)+
    "; export function bridgeUrl(){ return resolve(window.location,{DEV:false}); }";
  const hooks = nodeModule.registerHooks({
    resolve(specifier,context,next) {
      if (specifier.endsWith("/shared/bridge-url.js") && context.parentURL?.includes("/twin/data/")) {
        return {shortCircuit:true,url:"data:text/javascript,"+encodeURIComponent(urlAdapter)};
      }
      return next(specifier,context);
    },
  });
  t.after(()=>hooks.deregister());
  const early = await import("../web/src/twin/data/handshake.js");
  const bridge = await import("../web/src/twin/data/bridge.js?fixture="+(++serial));
  const { live } = await import("../web/src/twin/data/store.js");
  const { createDataset } = await import("../web/src/twin/data/devices.js");
  const { on } = await import("../web/src/twin/state.js");
  Object.assign(live,createDataset("live"));
  off = on("data",ev=>events.push(ev.kind));
  t.mock.method(globalThis,"setTimeout",schedule);
  t.mock.method(globalThis,"clearTimeout",cancel);
  return { ...early, ...bridge, tab, session, sockets, sent, events, live, timers, fire };
}

test("device range replies cannot replace another range or truncate the live sensor buffer",adapter,async t=>{
  const {prepareBridge,sockets,connect,bridgeApi,live} = await fixture(t);
  prepareBridge();
  const [socket]=sockets;
  socket.open();
  socket.receive({type:"bridge-status",connected:true});
  socket.receive(fixtureReading(487,0));
  connect();
  const deviceId="AM103-05";
  const original=live.snapshots.get(deviceId).trends.co2;
  bridgeApi.requestSensorHistory(deviceId,1);
  const state=live.sensorHistory;
  const older=state.requestId;
  bridgeApi.requestSensorHistory(deviceId,24);
  const frame={type:"sensor-history",hours:24,deviceId,trends:{co2:[{time:Date.now(),value:400}]}};
  socket.receive({...frame,hours:1,requestId:older});
  assert.equal(state.loading,true);
  socket.receive({...frame,deviceId:"AM308-01",requestId:state.requestId});
  assert.equal(state.error,"mismatch");
  assert.equal(state.trends,null);
  bridgeApi.requestSensorHistory(deviceId,24);
  socket.receive({...frame,requestId:state.requestId});
  assert.equal(state.trends.co2[0].value,400);
  assert.equal(state.error,null);
  assert.equal(live.snapshots.get(deviceId).trends.co2,original);
  assert.equal(original[0].value,487);
});

test("explicit demo and remembered demo never initiate a live connection",adapter,async t=>{
  const {tab,session,sockets,prepareBridge,wantsDemo} = await fixture(t);
  tab.location.search="?demo=1";
  prepareBridge();
  session.set("zb202-demo","on");
  tab.location.search="?lang=zh";
  prepareBridge();
  assert.equal(sockets.length,0);
  assert.equal(wantsDemo(new URLSearchParams("?demo=0")),false);
  tab.location.search=query;
  prepareBridge();
  assert.equal(sockets.length,1);
  assert.equal(sockets[0].url,endpoint);
  tab.sessionStorage.getItem=()=>{ throw new Error("Storage unavailable"); };
  assert.equal(wantsDemo(new URLSearchParams()),false);
  assert.equal(wantsDemo(new URLSearchParams("?demo=1")),true);
});

test("an already-open visitor socket hands off its retained messages once, in arrival order",adapter,async t=>{
  const {sockets,events,sent,live,prepareBridge,takeBridge,connect,bridgeApi,timers} = await fixture(t);
  prepareBridge();
  prepareBridge();
  assert.equal(sockets.length,1);
  const [socket]=sockets;
  socket.open();
  const old=fixtureReading(433,0), latest=fixtureReading(471,1000);
  socket.receive({type:"control-status",readOnly:true,connected:false});
  socket.receive({type:"bridge-status",connected:true});
  socket.receive(latest);
  socket.receive(old); // Out-of-order delivery cannot revert the latest reading.
  socket.receive(latest);
  assert.equal(sent.length,0);
  assert.equal(live.snapshots.size,0);
  assert.deepEqual(events,[]);
  connect();
  connect();
  assert.equal(bridgeApi.isOpen(),true);
  assert.equal(takeBridge(endpoint),null);
  assert.equal(timers.size,0);
  assert.equal(sockets.length,1);
  assert.deepEqual(sent,[]);
  assert.deepEqual(events,["socket-open","control","connection","telemetry","telemetry"]);
  assert.equal(socket.events.get("message").size,1);
  assert.equal(live.control.readOnly,true);
  assert.equal(live.connection.connected,true);
  const snapshot=live.snapshots.get("AM103-05");
  assert.equal(snapshot.values.co2,471);
  assert.deepEqual(snapshot.trends.co2.map(p=>p.value),[433,471]);
  socket.receive(fixtureReading(483,2000));
  assert.equal(snapshot.values.co2,483);
  assert.equal(events.length,6);
});

test("a connection still opening is adopted without dropping it or receiving duplicate packets",adapter,async t=>{
  const {sockets,events,sent,prepareBridge,connect,bridgeApi,tab,timers} = await fixture(t);
  prepareBridge();
  connect();
  assert.equal(sockets.length,1);
  assert.deepEqual(events,[]);
  assert.equal(timers.size,0);
  assert.equal(bridgeApi.isOpen(),false);
  const [socket]=sockets;
  socket.open();
  socket.receive(fixtureReading(512));
  tab.emit("pagehide"); // The early-connection cancellation handler is gone.
  assert.equal(bridgeApi.isOpen(),true);
  assert.deepEqual(events,["socket-open","telemetry"]);
  assert.equal(sent.length,0);
});

test("the bootstrap never sends a saved member session before application ownership",adapter,async t=>{
  const {session,sockets,sent,prepareBridge,connect} = await fixture(t);
  session.set("zb202-member-token","in-memory-test-session");
  prepareBridge();
  sockets[0].open();
  assert.deepEqual(sent,[]);
  connect();
  connect();
  assert.deepEqual(sent.map(p=>p.type),["resume"]);
});

test("the monitor declares read-only feedback even when preview ports differ from the default",adapter,async t=>{
  const {tab,live,sockets,sent,prepareBridge,connect} = await fixture(t);
  const {createDataset} = await import("../web/src/twin/data/devices.js");
  tab.location.port="5204";
  tab.location.search="?demo=0&bridgePort=8794";
  assert.equal(createDataset("live").localReadOnly,true);
  tab.location.port="5236";
  tab.location.search="?demo=0&bridgePort=8796";
  Object.assign(live,createDataset("live"));
  prepareBridge();
  const [socket]=sockets;
  assert.equal(socket.url,"ws://127.0.0.1:8796");
  socket.open();
  socket.receive({type:"control-status",readOnly:true,connected:false,monitor:true});
  socket.receive({type:"bridge-status",connected:true});
  connect();
  assert.equal(live.connection.connected,true);
  assert.equal(live.localReadOnly,true);
  assert.equal(live.control.readOnly,true);
  assert.equal(live.control.connected,false);
  assert.deepEqual(sent,[]);
});

test("page exit, expiry, mismatched URLs and early closure discard incomplete transports",adapter,async t=>{
  const {sockets,tab,events,timers,fire,prepareBridge,takeBridge,connect} = await fixture(t);
  for (const condition of ["exit","timeout","mismatch","offline"]) {
    prepareBridge();
    const socket=sockets.at(-1);
    socket.open();
    socket.receive(fixtureReading(500));
    if (condition==="exit") tab.emit("pagehide");
    if (condition==="timeout") {
      const [[expiry,ms]]=[...timers];
      assert.equal(ms,15_000);
      fire(expiry);
    }
    if (condition==="mismatch") assert.equal(takeBridge("ws://127.0.0.1:8793"),null);
    if (condition==="offline") socket.close();
    assert.equal(socket.readyState,3);
    assert.equal(takeBridge(endpoint),null);
    assert.equal(timers.size,0);
    assert.equal(tab.events.get("pagehide").size,0);
    assert.equal(socket.events.get("message").size,0);
  }
  connect();
  assert.equal(sockets.length,5);
  sockets.at(-1).open();
  assert.deepEqual(events,["socket-open"]);
});

test("a packet or byte budget overrun restarts with a clean stream instead of using partial telemetry",adapter,async t=>{
  const {sockets,events,live,prepareBridge,takeBridge,connect} = await fixture(t);
  prepareBridge();
  sockets[0].open();
  for (let i=0;i<256;i++) sockets[0].receive(fixtureReading(400+i));
  assert.equal(sockets[0].readyState,1);
  sockets[0].receive(fixtureReading(700));
  assert.equal(sockets[0].readyState,3);
  assert.equal(takeBridge(endpoint),null);
  prepareBridge();
  sockets[1].open();
  sockets[1].receive("x".repeat(2_097_153));
  assert.equal(sockets[1].readyState,3);
  connect();
  assert.equal(sockets.length,3);
  sockets[2].open();
  assert.equal(live.snapshots.size,0);
  assert.deepEqual(events,["socket-open"]);
});

test("a corrupt history frame cannot block handoff or suppress valid readings behind it",adapter,async t=>{
  const {sockets,events,prepareBridge,connect,live} = await fixture(t);
  prepareBridge();
  const [socket]=sockets;
  socket.open();
  socket.receive("not JSON");
  socket.receive(null);
  socket.receive({type:"recommendation-history",entries:{},room:null});
  socket.receive(fixtureReading(476));
  assert.doesNotThrow(connect);
  assert.equal(live.snapshots.get("AM103-05").values.co2,476);
  assert.equal(events.at(-1),"telemetry");
});

test("a live disconnect disables stale state, schedules one retry and ignores the old socket",adapter,async t=>{
  const {sockets,events,timers,fire,live,prepareBridge,connect,bridgeApi} = await fixture(t);
  prepareBridge();
  const [first]=sockets;
  first.open();
  first.receive({type:"bridge-status",connected:true,features:{assistant:true}});
  connect();
  first.close();
  assert.ok(!bridgeApi.isOpen());
  assert.equal(live.connection.connected,false);
  assert.equal(live.assistantReady,false);
  assert.equal(live.roomHistoryError,"offline");
  const [[retry,delay]]=[...timers];
  assert.equal(timers.size,1);
  assert.ok(delay>=1000 && delay<=1500);
  fire(retry);
  assert.equal(sockets.length,2);
  sockets[1].open();
  sockets[1].receive({type:"bridge-status",connected:true});
  first.receive({type:"bridge-status",connected:false});
  first.receive(fixtureReading(999));
  assert.equal(live.connection.connected,true);
  assert.equal(live.snapshots.size,0);
  assert.equal(events.filter(e=>e==="socket-open").length,2);
  assert.equal(timers.size,0);
});

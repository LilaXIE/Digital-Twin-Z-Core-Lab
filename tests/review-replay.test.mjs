import test from "node:test";
import assert from "node:assert/strict";

globalThis.window={location:{search:"?lang=zh"},matchMedia:()=>({addEventListener(){}})};
globalThis.requestAnimationFrame=()=>1;
globalThis.cancelAnimationFrame=()=>{};
const {registerProviders,live}=await import("../web/src/twin/data/store.js");
const {startReplay,seek,clearReplayCache,stopReplay,replayMarks}=await import("../web/src/twin/data/replay.js");
const {ui}=await import("../web/src/twin/state.js");
const {todaySummary}=await import("../web/src/twin/data/derived.js");
const step = 20*60000;
const t = Date.UTC(2026,0,12,1); // Monday 09:00 in HK
const history = {start:t,stop:t+3*step,stepMinutes:20,
  sensors:{"AM308-01":{co2:[[t+step,1200],[t+3*step,530]],pm25:[[t+step,8],[t+3*step,42]]}},
  sockets:{"WS523-02":[[t+step,0],[t+3*step,22]]}};
test("Flux replay respects ending labels, observed zero and missing periods",async()=>{
  clearReplayCache();
  registerProviders({bridge:{requestRoomHistory:async()=>history}});
  assert.equal(await startReplay(),true);
  assert.equal(ui.replay.room.co2,1200);
  assert.equal(ui.replay.sensors["WS523-02"].activePower,0);
  seek(t+step);
  assert.equal(ui.replay.sensors["WS523-02"].activePower,null);
  assert.equal(ui.replay.room.co2,null);
  seek(t+3*step);
  assert.equal(ui.replay.room.pm25,42);
  assert.deepEqual(replayMarks(1000).over,[{from:t,to:t+step}]);
  clearReplayCache();
});
test("late replies cannot switch a user back into replay after changing source or view",async()=>{
  for (const cancel of [clearReplayCache,stopReplay]){
    let reply;
    registerProviders({bridge:{requestRoomHistory:()=>new Promise(resolve=>{reply=resolve;})}});
    const pending=startReplay();
    cancel();reply(history);
    assert.equal(await pending,false);assert.equal(ui.replay,null);
  }
});
test("business hours use interval starts, not the trailing edge",()=>{
  live.roomHistory={stepMinutes:20,sensors:{"AM103-05":{co2:[[t,1100],[t+step,600],[t+10*3600000,620]]}}};
  const a=todaySummary(t+10*3600000);
  assert.equal(a.workingSamples,2); assert.equal(a.compliance,1);
  assert.equal(a.events[0].start,t-step);
  assert.equal(a.completeness,3/57);
});

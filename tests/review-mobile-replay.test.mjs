import test from "node:test";
import assert from "node:assert/strict";
import * as modules from "node:module";

// Use the real hash parser, replay controller and renderers. No network,
// browser or WebGL context is necessary for the orientation change.
test("portrait only displays live readings, including during a pending replay", {
  skip: !modules.registerHooks,
}, async t => {
  const noop = () => {};
  const location = new URL("http://127.0.0.1/twin?lang=zh&sensor=AM103_05");
  const phone = Object.assign(new EventTarget(), { matches:false });
  const display = { hidden:true, dataset:{}, querySelector:()=>null, querySelectorAll:()=>[],
    replaceChildren(next) { this.html=next.html; } };
  const notice = { hidden:true, get textContent() { return this.innerHTML.replace(/<[^>]+>/g,""); } };
  const bar = { hidden:true, querySelector:()=>new EventTarget(), querySelectorAll:()=>[] };
  const page = {
    body:{toggleAttribute:noop}, documentElement:{toggleAttribute:noop},
    getElementById:id=>({"mobile-view":display,toast:notice,"replay-bar":bar})[id],
    querySelector:selector=>selector==="#toast"?notice:null,
    createElement:()=>({set innerHTML(html) { this.content={html,querySelector:()=>null}; }}),
  };
  const browser = Object.assign(new EventTarget(), { location, matchMedia:()=>phone,
    setInterval:noop, setTimeout:noop, clearTimeout:noop });
  for (const [k,v] of Object.entries({ location, window:browser, document:page, requestAnimationFrame:noop, cancelAnimationFrame:noop })) {
    const prev=Object.getOwnPropertyDescriptor(globalThis,k);
    Object.defineProperty(globalThis,k,{value:v,configurable:true});
    t.after(()=>{if(prev) Object.defineProperty(globalThis,k,prev); else delete globalThis[k];});
  }
  const stub="data:text/javascript,"+encodeURIComponent(
    'export const homeProjection=null,methodsText=null,profilePicker=()=>"",miniChart=()=>{},startAnimation=()=>{},stopAnimation=()=>{};'
  );
  const hook=modules.registerHooks({resolve(spec,ctx,next) {
    if (["./workspace.js","./ventilation-methods.js","./charts/timeline.js","../scene/viewer.js"].includes(spec))
      return {url:stub,shortCircuit:true};
    return next(spec,ctx);
  }});
  t.after(()=>hook.deregister());
  const { ui } = await import("../web/src/twin/state.js");
  const { registerProviders } = await import("../web/src/twin/data/store.js");
  const { startReplay } = await import("../web/src/twin/data/replay.js");
  const { initReplayBar } = await import("../web/src/twin/ui/replay-bar.js");
  const { initMobile,renderMobile } = await import("../web/src/twin/ui/mobile.js");
  const { t:label } = await import("../web/src/twin/i18n.js");
  const rotate = portrait => { phone.matches=portrait;phone.dispatchEvent(new Event("change")); };
  initReplayBar();
  initMobile();

  const end=Math.floor(Date.now()/1200000)*1200000;
  const history={start:end-3600000,stop:end,stepMinutes:20,sensors:{}};
  registerProviders({bridge:{requestRoomHistory:async()=>null}});
  assert.equal(await startReplay(),false);
  assert.equal(notice.hidden,false);
  assert.equal(notice.textContent,label("replayFailed"));

  let finish;
  registerProviders({bridge:{requestRoomHistory:()=>new Promise(resolve=>{finish=resolve;})}});
  const pending=startReplay();
  assert.equal(notice.hidden,false);
  assert.equal(notice.textContent,label("replayLoading"));
  rotate(true);
  finish(history);
  assert.equal(await pending,false);
  assert.equal(ui.replay,null);
  assert.match(display.html,/tw-m-sensor/);
  location.hash="#sensor=%";
  renderMobile();
  assert.doesNotMatch(display.html,/tw-m-sensor/);
  rotate(false);

  registerProviders({bridge:{requestRoomHistory:async()=>history}});
  assert.equal(await startReplay(),true);
  assert.equal(notice.hidden,true);
  assert.ok(ui.replay);
  assert.equal(bar.hidden,false);
  rotate(true);
  assert.equal(ui.replay,null);
  assert.equal(bar.hidden,true);
  assert.equal(display.hidden,false);

  const {todayHtml} = await import("../web/src/twin/ui/today.js");
  const summary={limit:1000,compliance:null,todaySamples:1,completeness:1,stepMs:1200000,
    events:[{start:end-1200000,end:end-1200000,peak:1175,minutes:20}]};
  const mobile=todayHtml(summary,{mobile:true});
  assert.match(mobile,/data-work-action="diagnose:co2"/);
  assert.doesNotMatch(mobile,/data-replay-at/);
  assert.match(todayHtml(summary),/data-replay-at/);
});

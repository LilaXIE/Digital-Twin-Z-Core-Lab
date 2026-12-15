import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { SITE } from "../web/src/twin/config/site.js";

// Exercise the production navigation handlers and hash writer with a deterministic
// clock. No WebGL canvas, bridge, browser or real timers are required.
const options={skip:!nodeModule.registerHooks};
const idle=SITE.kioskIdleMs, cycle=SITE.kioskThemeMs;
const noop=()=>{};
const offscreen="data:text/javascript,"+encodeURIComponent(`
  export const sceneState={ready:true}, setFrameCap=()=>{}, startSway=()=>{},
    stopSway=()=>{}, flyToView=()=>{}, pick=()=>({}), ripple=()=>{},
    daylightState=()=>{}, homeProjection=()=>{}, renderMobile=()=>{};
`);

function events(props={}) {
  const listeners=new Map();
  return {
    ...props,
    addEventListener(type,fn) {
      if (!listeners.has(type)) listeners.set(type,[]);
      listeners.get(type).push(fn);
    },
    fire(type,detail={}) {
      for (const fn of listeners.get(type)||[]) fn({type,target:this,preventDefault:noop,...detail});
    },
  };
}

let serial=0;
async function setup(t,entry="kiosk") {
  let now=0;
  const timers=new Map(), hashes=[];
  const hint={hidden:true};
  const tab=events({
    location:new URL("http://127.0.0.1/twin?lang=zh&kiosk=1"),
    matchMedia:()=>({matches:true,addEventListener:noop}),
    clearTimeout:fn=>timers.delete(fn),
    setTimeout(fn,ms) { timers.set(fn,now+ms); return fn; },
    setInterval:noop,
  });
  const doc=events({
    hidden:false, fields:[], dialog:"", body:{dataset:{},setAttribute:noop,removeAttribute:noop},
    getElementById:id=>id==="kiosk-hint"?hint:null,
    querySelectorAll:selector=>selector.includes("form")?doc.fields:[],
    querySelector:selector=>selector==="#tabbar"?doc.bar:
      doc.dialog && selector.includes(doc.dialog) ? {} : null,
    hide(value) { this.hidden=value; this.fire("visibilitychange"); },
  });
  const history={replaceState(_s,_title,path) {
    tab.location=new URL(path,tab.location);
    hashes.push(tab.location.hash);
  }};
  for (const [name,value] of Object.entries({
    window:tab,document:doc,history,requestAnimationFrame:noop,cancelAnimationFrame:noop,
  })) {
    const previous=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>{ if(previous) Object.defineProperty(globalThis,name,previous); else delete globalThis[name]; });
  }
  const suffix="?navigation="+(++serial);
  const stateUrl=new URL("../web/src/twin/state.js"+suffix,import.meta.url).href;
  const entryUrl=new URL("../web/src/twin/ui/"+entry+".js"+suffix,import.meta.url).href;
  const hooks=nodeModule.registerHooks({
    resolve(spec,ctx,next) {
      if (ctx.parentURL===entryUrl) {
        if (spec==="../state.js") return {url:stateUrl,shortCircuit:true};
        if (spec.startsWith("../scene/") || ["./ventilation-methods.js","./mobile.js"].includes(spec))
          return {url:offscreen,shortCircuit:true};
      }
      return next(spec,ctx);
    },
  });
  t.after(()=>hooks.deregister());
  const state=await import(stateUrl);
  const api=await import(entryUrl);
  if (entry==="kiosk") {
    api.initKiosk();
    state.emit("scene-ready");
  }
  function tick(ms) {
    const end=now+ms;
    while(timers.size) {
      const [fn,due]=[...timers].sort((a,b)=>a[1]-b[1])[0];
      if (due>end) break;
      now=due;
      timers.delete(fn);
      fn();
    }
    now=end;
  }
  return {tab,doc,hint,hashes,tick,...state,...api};
}

test("backgrounding cancels the old idle deadline and does not navigate on resume",options,async t=>{
  const {tab,doc,hint,hashes,tick,setView,ui}=await setup(t);
  setView("energy");
  tick(idle-1);
  doc.hide(true);
  tick(2*idle);
  assert.equal(tab.location.hash,"#energy");
  doc.hide(false);
  tick(idle-1);
  assert.deepEqual(hashes,["#energy"]);
  tick(1);
  assert.equal(hint.hidden,false);
  assert.equal(ui.view,"home");
  tick(cycle);
  assert.equal(ui.view,"environment");
  doc.hide(true);
  tick(2*idle);
  assert.equal(hint.hidden,true);
  assert.equal(tab.location.hash,"#environment");
});

test("diagnostics and work orders retain their route across inactivity, hidden tabs and a running tour",options,async t=>{
  const {doc,hint,hashes,tick,setView,ui}=await setup(t);
  setView("diagnostics");
  tick(2*idle);
  doc.hide(true);
  tick(idle);
  doc.hide(false);
  tick(idle);
  assert.deepEqual(hashes,["#diagnostics"]);
  assert.ok(hint.hidden);
  setView("home");
  tick(idle+cycle);
  assert.equal(ui.view,"environment");
  setView("diagnostics");
  tick(idle+cycle);
  assert.equal(ui.view,"diagnostics");
  assert.ok(hint.hidden);
});

test("dialog, editing, draft, replay and sensor sheet activity defer the tour",options,async t=>{
  const {doc,hint,tick,setView,ui}=await setup(t);
  setView("devices");
  function stillHere(){
    tick(idle);
    assert.equal(ui.view,"devices");
    assert.ok(hint.hidden);
  }
  for(const selector of ["dialog[open]",'[role="alertdialog"]','[role="dialog"]']){
    doc.dialog=selector;
    stillHere();
  }
  doc.dialog="";
  doc.activeElement={isContentEditable:true};
  stillHere();
  doc.activeElement={closest:s=>s.includes("form")};
  stillHere();
  doc.activeElement=null;
  doc.fields=[{type:"text",defaultValue:"",value:"Unsaved note",closest:()=>null}];
  stillHere();
  doc.fields=[];
  ui.replay={t:1};
  stillHere();
  ui.replay=null;
  ui.selection={kind:"sensor",id:"AM103-05"};
  stillHere();
  ui.selection=null;
  tick(idle);
  assert.equal(ui.view,"home");
});

test("unattended tours cycle normally, but touching a field mid-tour keeps that view",options,async t=>{
  const {tab,hint,tick,ui}=await setup(t);
  tick(idle);
  for(const view of ["environment","energy","devices","ai","home","environment"]){
    tick(cycle);
    assert.equal(ui.view,view);
  }
  tab.fire("pointerdown",{target:{closest:s=>s.includes("input")}});
  assert.ok(hint.hidden);
  assert.equal(ui.view,"environment");
  tick(idle+cycle);
  tab.fire("keydown");
  assert.ok(hint.hidden);
  assert.equal(ui.view,"home");
});

test("a dialog opening during a tour holds the current view and disabling kiosk cancels any retry",options,async t=>{
  const {doc,hint,tick,ui,updateSetting}=await setup(t);
  tick(idle+2*cycle);
  assert.equal(ui.view,"energy");
  doc.dialog="dialog[open]";
  tick(cycle);
  assert.ok(hint.hidden);
  assert.equal(ui.view,"energy");
  updateSetting("kiosk",false);
  doc.dialog="";
  doc.hide(true);
  doc.hide(false);
  tick(2*idle);
  assert.equal(ui.view,"energy");
  assert.ok(hint.hidden);
});

test("drag cancellations never commit a tab, while pointerup chooses the nearest visible tab",options,async t=>{
  const {tab,doc,initShell,setView,ui,hashes,VIEWS}=await setup(t,"shell");
  const thumb={style:{},dataset:{},getBoundingClientRect:()=>({width:90})};
  const tabs=VIEWS.map((view,i)=>events({
    dataset:{view},querySelector:()=>({textContent:view}),setAttribute:noop,
    getBoundingClientRect:()=>({left:100*i,width:90}),
  }));
  const classes=new Set();
  const bar=doc.bar=events({
    dataset:{},style:{setProperty:noop},append:noop,setPointerCapture:noop,
    classList:{add:c=>classes.add(c),remove:c=>classes.delete(c),contains:c=>classes.has(c)},
    getBoundingClientRect:()=>({left:0,width:600}),
    querySelectorAll:()=>tabs,
    querySelector:s=>s===".tw-tab-thumb"?thumb:tabs.find(el=>s.includes('"'+el.dataset.view+'"')),
  });
  initShell();
  setView("diagnostics");
  const drag=()=>{
    bar.fire("pointerdown",{button:0,pointerId:1,clientX:445});
    bar.fire("pointermove",{pointerId:1,buttons:1,clientX:120});
    assert.ok(classes.has("is-dragging"));
  };
  for(const event of ["pointercancel","lostpointercapture","blur"]){
    drag();
    (event==="blur"?tab:bar).fire(event,{pointerId:1,clientX:0});
    bar.fire("pointerup",{pointerId:1,clientX:0});
    assert.equal(ui.view,"diagnostics");
    assert.equal(thumb.dataset.x,"400");
    assert.ok(!classes.has("is-dragging"));
    assert.deepEqual(hashes,["#diagnostics"]);
  }
  drag();
  bar.fire("lostpointercapture",{pointerId:1,target:tabs[4]});
  bar.fire("pointercancel",{pointerId:2});
  tabs[1].hidden=true;
  bar.fire("pointerup",{pointerId:1,clientX:175});
  assert.equal(ui.view,"energy");
  assert.deepEqual(hashes,["#diagnostics","#energy"]);
});

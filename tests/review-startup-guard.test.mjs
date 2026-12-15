import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const html=readFileSync(new URL("../web/twin.html",import.meta.url),"utf8");
const guard=html.match(/<script id="startup-guard">([\s\S]*?)<\/script>/)[1];
const launch=readFileSync(new URL("../web/src/twin/launch.js",import.meta.url),"utf8");
const app=readFileSync(new URL("../web/src/twin/app.js",import.meta.url),"utf8");

function surface({query="",stored=null,language="en",mounted=true}={}) {
  const events=new Map(),timers=new Map();
  const elements=Object.fromEntries(["boot-notice","boot-title","boot-hint","boot-reload","intro-percent","intro-error"]
    .map(id=>[id,{hidden:html.match(new RegExp('<[^>]+id="'+id+'"[^>]*>'))?.[0].includes("hidden"),textContent:""}]));
  const stylesheet={tagName:"LINK",rel:"stylesheet"};
  const addEventListener=(type,fn)=>events.set(type,fn);
  const send=(type,target)=>events.get(type)?.({type,target});
  let count=0, reloads=0;
  const context={
    URLSearchParams,Event,console:{error(){}},
    navigator:{languages:[language]},
    location:{search:query,reload:()=>reloads++},
    localStorage:{getItem:()=>{if(stored===false) throw Error("blocked");return stored;}},
    setTimeout(fn,delay){ timers.set(++count,{fn,delay});return count; },
    clearTimeout:id=>timers.delete(id),
    document:{getElementById:id=>mounted ? elements[id] : null,querySelector:()=>stylesheet,addEventListener},
    window:{addEventListener,removeEventListener:type=>events.delete(type),dispatchEvent:e=>send(e.type)},
  };
  runInNewContext(guard,context);
  return {context,stylesheet,send,events,timers,get:id=>elements[id],reloads:()=>reloads,
    mount(){mounted=true;send("readystatechange");},
    tick(){assert.equal(timers.size,1);const [[id,{fn,delay}]]=timers;assert.equal(delay,12000);timers.delete(id);fn();},
  };
}

test("no extra startup requests, and a slow but successful launch is never restarted",()=>{
  assert.ok(html.indexOf('id="startup-guard"')<html.indexOf('rel="stylesheet"'));
  const s=surface({query:"?lang=en",stored:"zh-Hant"});
  const box=s.get("boot-notice");
  assert.equal(box.hidden,true);
  s.tick();
  assert.equal(box.hidden,false);
  assert.equal(box.lang,"en");
  assert.match(s.get("boot-title").textContent,/still loading/);
  s.send("tw:boot-ready");
  assert.equal(box.hidden,true);
  assert.equal(s.reloads(),0);
  assert.equal(s.timers.size,0);
  assert.equal(s.events.size,0);
  s.send("tw:boot-failed");
  assert.equal(box.hidden,true);
});

test("continuing model progress grants more time and an existing model error keeps its own controls",()=>{
  const s=surface({stored:false,language:"zh-HK"});
  for(const text of ["35%","65%"]) {
    s.get("intro-percent").textContent=text;
    s.tick();
    assert.equal(s.get("boot-notice").hidden,true);
  }
  s.tick();
  assert.equal(s.get("boot-notice").lang,"zh-Hant");
  assert.match(s.get("boot-title").textContent,/仍在載入/);
  s.get("intro-error").hidden=false;
  s.send("tw:boot-ready");
  assert.equal(s.get("intro-error").hidden,false);
  assert.equal(s.get("boot-notice").hidden,true);
});

test("entry failure before body parsing and a missing core stylesheet both provide one explicit retry",()=>{
  for(const kind of ["script","style"]) {
    const s=surface({stored:"zh",mounted:false});
    s.send("error",kind==="script" ? {tagName:"SCRIPT",type:"module",src:"/assets/twin.js"} : s.stylesheet);
    s.mount();
    assert.equal(s.get("boot-notice").hidden,false);
    assert.match(s.get("boot-title").textContent,/未能启动/);
    assert.equal(s.timers.size,0);
    assert.equal(s.reloads(),0);
    const button=s.get("boot-reload");
    assert.equal(button.textContent,"重新加载");
    button.onclick();
    button.onclick();
    assert.equal(s.reloads(),1);
  }
});

test("optional preloads, unrelated errors and a fast successful start never display a warning",()=>{
  const s=surface();
  for(const target of [
    {tagName:"LINK",rel:"modulepreload"},{tagName:"LINK",rel:"stylesheet"},
    {tagName:"IMG"},{tagName:"SCRIPT",type:"module",src:"/\u0040vite/client"},s.context.window,
  ]) s.send("error",target);
  assert.equal(s.timers.size,1);
  s.send("tw:boot-ready");
  assert.equal(s.timers.size,0);
  assert.equal(s.get("boot-notice").hidden,true);
});

test("the launch chain starts transport once and observes asynchronous boot rejection after module resolution",async()=>{
  assert.match(app,/export const startup\s*=\s*boot\(\)/);
  assert.doesNotMatch(app,/void boot\(\)/);
  for (const mode of ["module","init","success"]) {
    const s=surface({query:"?lang=zh-TW"});
    let prepared=0, imported=0, finish, fail;
    const startup=new Promise((resolve,reject)=>{finish=resolve;fail=reject;});
    s.context.prepareBridge=()=>prepared++;
    s.context.getApp=async()=>{
      imported++;
      if(mode==="module")throw Error("unavailable");
      return {startup};
    };
    runInNewContext(launch.replace(/^import .+;\s*/,"").replace('import("./app.js")',"getApp()"),s.context);
    await new Promise(resolve=>setImmediate(resolve));
    if (mode!=="module") assert.equal(s.timers.size,1);
    if(mode==="init")fail(Error("unavailable"));
    else finish();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(s.get("boot-notice").hidden,mode==="success");
    if(mode!=="success") assert.match(s.get("boot-title").textContent,/未能啟動/);
    assert.equal(s.timers.size,0);
    assert.equal(prepared,1);
    assert.equal(imported,1);
    assert.equal(s.reloads(),0);
  }
});

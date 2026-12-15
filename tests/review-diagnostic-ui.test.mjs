import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { analyzeCSV } from "../web/src/review/engine.js";
import { defaults } from "../web/src/review/findings.js";
import { profile } from "../web/src/review/period.js";
import { visibleEvidence, chooseReading, metricKey, readingText, adjacentChange, sensorComparison } from "../web/src/review/diagnostic-summary.js";
import { metricBrief, weeklySummary } from "../web/src/twin/ui/themes/diagnostic-brief.js";

const DAY=86400000, MIN=60000;
const zh=x=>x, glyph=id=>`<i>${id}</i>`;
const context=(csv,opts={})=>({a:analyzeCSV(csv,{...defaults,...opts}),p:defaults,issues:[]});
const csv = `timestamp,co2,pm25,temp,rh,watts
2026-06-11 23:20,1000,35,22,40,50
2026-06-11 23:40,1400,36,26,65,40
2026-06-12 00:00,500,0,20,75,30
2026-06-12 00:20,700,,29,25,20
2026-06-12 00:40,300,14,24,60,10`;

test("each metric owns its evidence, follow-up action and valid-window denominator",()=>{
  const ctx=context(csv,{bridgeStepMinutes:20});
  for(const [key,count,title] of [["co2",5,"通风核查"],["pm25",4,"颗粒物复核"],["temp",5,"室温分布"],["rh",5,"湿度分布"],["watts",5,"排程外负荷"]]){
    const e=visibleEvidence(ctx,key);
    assert.equal(e.count,count);
    assert.equal(e.expected,5);
    assert.match(metricBrief(ctx,e,{L:zh,glyph}),new RegExp(title));
    assert.ok(Number.isFinite(e.peak[key]));
  }
  assert.equal(visibleEvidence(ctx,"co2").above,1);
  const particles=visibleEvidence(ctx,"pm25");
  assert.equal(particles.above,1);
  assert.equal(particles.minimum.pm25,0);
  assert.equal(particles.gaps,1);
  assert.equal(chooseReading(ctx.a.rows,"pm25",particles.firstMissing.t).pm25,null);
  for(const key of ["temp","rh"]){
    const e=visibleEvidence(ctx,key);
    assert.equal(e.above,1);
    assert.equal(e.below,1);
  }
  const power=visibleEvidence(ctx,"watts");
  assert.equal(power.offCount,5);
  assert.equal(power.offMedian,30);
  assert.equal(power.offPeak.watts,50);
  assert.equal(metricKey("temperature"),"temp");
  assert.equal(metricKey("humidity"),"rh");
  assert.equal(metricKey("power"),"watts");
  assert.equal(metricKey("constructor"),null);
});

test("day zoom changes all summaries, strips full-period comparisons, and withholds empty dates",()=>{
  const ctx=context(csv,{sampledStepMinutes:20});
  ctx.sampled=true;
  ctx.period={profiles:{co2:profile(ctx.a,"co2",defaults)},devices:[]};
  const first=visibleEvidence(ctx,"co2","2026-06-11"),second=visibleEvidence(ctx,"co2","2026-06-12");
  assert.equal(first.count,2);
  assert.equal(first.median,1200);
  assert.equal(first.peak.co2,1400);
  assert.equal(first.profile,null);
  assert.equal(second.count,3);
  assert.equal(second.median,500);
  assert.equal(second.peak.co2,700);
  assert.equal(second.above,0);
  assert.equal(metricBrief(ctx,visibleEvidence(ctx,"co2","2026-06-10"),{L:zh,glyph}),"");
  assert.equal(weeklySummary(second,zh,glyph),"");
  const sparse=context("timestamp,co2\n2026-06-10 07:00,505\n2026-06-10 07:20,600\n2026-06-10 08:00,700");
  assert.equal(visibleEvidence(sparse,"co2","2026-06-10").expected,4);
});

test("last-sample power excludes schedule-straddling windows and exposes no energy",()=>{
  const ctx=context("timestamp,watts\n2026-06-10 06:00,15\n2026-06-10 07:12,1300\n2026-06-10 08:24,20",{sampledStepMinutes:72});
  ctx.sampled=true;
  const e=visibleEvidence(ctx,"watts");
  assert.equal(e.offCount,1);
  assert.equal(e.offPeak.watts,15);
  assert.equal(ctx.a.kWh,null);
  assert.doesNotMatch(metricBrief(ctx,e,{L:zh,glyph}),/kWh|HK\$/);
});

test("weekly comparison uses paired median rather than subtracting medians, and guards sparse coverage",()=>{
  const key="rh";
  const pair={count:131,total:140,enough:true,before:47,now:53,delta:3};
  const view=()=>weeklySummary({key,profile:{pairs:pair}},zh,glyph);
  assert.match(view(),/\+3 个百分点/);
  assert.match(view(),/131\/140/);
  pair.enough=false;
  pair.count=17;
  assert.match(view(),/暂不比较/);
  assert.doesNotMatch(view(),/\+3 个百分点/);
});

test("delta, spread and top plug share are withheld when evidence cannot support them",()=>{
  const {a}=context(csv,{bridgeStepMinutes:20});
  const members=new Map(a.rows.map(r=>[r.t,{co2:"A|B"}]));
  const one=a.rows[0], two=a.rows[1], three=a.rows[2];
  assert.deepEqual(adjacentChange(a,"co2",two,members),{t:one.t,change:400});
  assert.equal(adjacentChange(a,"co2",three,members,"2026-06-12"),null);
  members.set(two.t,{co2:"A"});
  assert.equal(adjacentChange(a,"co2",two,members),null);
  const sensors=[{id:"A",value:20},{id:"B",value:60}];
  assert.deepEqual(sensorComparison(sensors,"watts"),{id:"B",share:.75});
  assert.deepEqual(sensorComparison(sensors,"rh"),{spread:40});
  sensors[0].value=60;
  assert.equal(sensorComparison(sensors,"watts"),null);
  assert.equal(sensorComparison([sensors[0]],"temp"),null);
  assert.equal(readingText("watts",.003),"0.003");
  assert.equal(readingText("watts",0),"0");
  assert.equal(readingText("temp",24.33),"24.3");
  assert.equal(readingText("rh",null),"—");
});

test("a recent run counts only adjacent high samples at the end, never hours",()=>{
  const tailContext=rows=>{
    const ctx=context("timestamp,pm25\n"+rows.map(([time,v])=>"2026-06-11 "+time+","+v).join("\n"),{sampledStepMinutes:72});
    ctx.sampled=true;
    return ctx;
  };
  const ctx=tailContext([["00:00",410],["01:12",35],["02:24",89],["03:36",549]]);
  const e=visibleEvidence(ctx,"pm25");
  assert.deepEqual(e.trailing,{count:2,latest:549,t:ctx.a.rows.at(-1).t});
  assert.equal(visibleEvidence(ctx,"pm25","2026-06-11").trailing,null);
  e.profile={pairs:{count:140,total:140,enough:true,before:22,now:24,delta:2}};
  const notice=weeklySummary(e,zh,glyph);
  assert.match(notice,/549 µg\/m³/);
  assert.match(notice,/连续 2 个样本高于 35/);
  assert.doesNotMatch(notice,/小时|分钟/);
  assert.match(weeklySummary(e,(a,b)=>b,glyph),/連續 2 個樣本/);
  assert.match(weeklySummary(e,(a,b,en)=>en,glyph),/2 consecutive samples/);
  for(const skipped of [
    [["00:00",80],["01:12",""],["02:24",549]],
    [["00:00",80],["02:24",549]],
  ])assert.equal(visibleEvidence(tailContext(skipped),"pm25").trailing.count,1);
  for(const latest of ["",35,22]){
    const normal=visibleEvidence(tailContext([["00:00",549],["01:12",latest]]),"pm25");
    assert.equal(normal.trailing,null);
    normal.profile=e.profile;
    assert.doesNotMatch(weeklySummary(normal,zh,glyph),/dg-recent/);
  }
});

// Render the actual theme, SVG and range loader with an in-memory DOM. The
// hooks replace browser CSS, physical-model APIs and the downloadable report.
// No network, BIM or filesystem downloads.
class Node {
  events=new Map();
  children=new Map();
  attributes={};
  classList={add(){},toggle(){}};
  style={};
  isConnected=true;
  clientWidth=315;
  clientHeight=158;
  firstChild={};
  lastChild={};
  get innerHTML(){return this.html||"";}
  set innerHTML(value){
    this.html=value;
    this.children.clear();
    if(value==='<div class="tw-diag"></div>')this.firstElementChild=new Node();
  }
  addEventListener(type,handler,opts){
    this.events.set(type,handler);
    opts?.signal?.addEventListener("abort",()=>this.removeEventListener(type));
  }
  removeEventListener(type){this.events.delete(type);}
  setAttribute(name,value){this.attributes[name]=String(value);}
  removeAttribute(name){delete this.attributes[name];}
  querySelector(sel){
    if(sel.startsWith("[data-")&&!this.innerHTML.includes(sel.slice(1,sel.indexOf("]"))))return null;
    if(!this.children.has(sel))this.children.set(sel,Object.assign(new Node(),{parentElement:this}));
    return this.children.get(sel);
  }
  querySelectorAll(){return [];}
  append(node){this.latest=node;}
  before(node){this.previous=node;}
  remove(){this.removed=true;}
  focus(){}
  scrollIntoView(){}
  showModal(){this.open=true;}
  close(){this.open=false;queueMicrotask(()=>this.events.get("close")?.());}
  click(dataset,review=false){
    const target={dataset,closest:s=>s==="button"||review&&s===".dg-review"?target:null};
    this.events.get("click")({target});
  }
}
const moduleHookAvailable=typeof nodeModule.registerHooks==="function";
test("mounted diagnostics switch metrics, BIM readings, checks and live 24h / 7d / 30d evidence together",{
  skip: !moduleHookAvailable && "Requires synchronous Node module hooks",
},async t=>{
  const body=new Node();
  const mocks={
    document:{body,documentElement:{},createElement:()=>new Node()},
    window:Object.assign(new Node(),{matchMedia:()=>new Node(),location:{search:"?lang=zh&demo=0"}}),
    getComputedStyle:()=>({fontSize:"16px"}),
    ResizeObserver:class{observe(){} disconnect(){}},
    localStorage:{getItem:()=>null},
  };
  for(const [key,value] of Object.entries(mocks)){
    const old=globalThis[key];
    globalThis[key]=value;
    t.after(()=>{if(old===undefined)delete globalThis[key];else globalThis[key]=old;});
  }
  const hooks=nodeModule.registerHooks({
    resolve(id,ctx,next){
      const js=src=>({shortCircuit:true,url:"data:text/javascript,"+encodeURIComponent(src)});
      if(id.endsWith(".css"))return js("");
      if(id.endsWith("/scene/markers.js"))return js("export function pulseMarker(){}");
      if(id.endsWith("/scene/index.js"))return js("export const sceneState={ready:true,anchors:{has:()=>true}}");
      if(id.endsWith("/review/report.js"))return js("export const reportHtml=x=>x.lang+'-'+x.sourceKind+'-'+x.a.expected,actionsCsv=x=>x.lang;");
      return next(id,ctx);
    },
  });
  t.after(()=>hooks.deregister());
  const end=Date.UTC(2026,5,12,12);
  t.mock.method(Date,"now",()=>end+1000);
  const {live,registerProviders}=await import("../web/src/twin/data/store.js");
  const {setLang}=await import("../web/src/twin/i18n.js");
  const {ui}=await import("../web/src/twin/state.js");
  ui.view="diagnostics";
  const {mount,unmount,markerReadout,showingPlugs}=await import("../web/src/twin/ui/themes/diagnostics.js");
  const room=(v)=>Array.from({length:72},(_,i)=>[end-(71-i)*20*MIN,v+i%4]);
  live.connection.connected=true;
  live.roomHistory={start:end-DAY,stop:end,stepMinutes:20,completedThrough:end,
    sensors:{"AM308-01":{co2:room(1070),pm25:room(240).filter((_,i)=>i!==22),temperature:room(23),humidity:room(42)}},
    sockets:Object.fromEntries([1,2,3,4].map(n=>["WS523-0"+n,room(n)]))};
  let connected=false, hold;
  registerProviders({bridge:{kind:"live",isOpen:()=>connected,requestDiagnosticSensor:async(deviceId,hours)=>{
    if(hold && deviceId!=="AM308-01")await hold;
    const step=hours*60*MIN/600;
    const samples=value=>Array.from({length:600},(_,i)=>({time:end-(599-i)*step,value:value+i%3}));
    return {type:"sensor-history",deviceId,hours,trends:{
      co2:samples(1044),pm25:samples(26),temperature:samples(23),humidity:samples(55),activePower:samples(15),
    }};
  }}});
  const host=new Node();
  host.parentElement=new Node();
  const close=host.parentElement.querySelector("#panel-close");
  mount(host,{metric:"temperature"});
  assert.match(close.previous.innerHTML,/data-do="settings"/);
  const root=host.firstElementChild;
  const html=()=>root.innerHTML;
  const plot=()=>root.querySelector("[data-plot]");
  const picked=()=>root.querySelector("[data-selection]").innerHTML;
  assert.match(html(),/data-active-metric="temp"/);
  assert.match(plot().innerHTML,/diag-band/);
  assert.match(plot().innerHTML,/°C · HKT/);
  assert.match(html(),/data-do="checks"/);
  assert.doesNotMatch(html(),/class="dg-review"/);
  assert.equal(markerReadout("AM308-01").metric,"temp");
  for(const key of ["co2","pm25","watts","temp","rh"]){
    root.click({metric:key});
    assert.match(html(),new RegExp(`data-insight="${key}"`));
    assert.equal(html().match(/data-insight=/g)?.length,1);
    assert.equal(html().includes('class="dg-energy"'),key==="watts");
    assert.equal(Boolean(markerReadout("WS523-01")),key==="watts");
    assert.equal(Boolean(markerReadout("AM308-01")),key!=="watts");
    assert.equal(showingPlugs(),key==="watts");
    assert.match(plot().innerHTML,/class="axis-line"/);
    assert.doesNotMatch(plot().innerHTML,/NaN|Infinity|undefined/);
    if(key==="pm25"){
      assert.match(plot().innerHTML,/筛查线 35 · 轴下 ↓/);
      assert.doesNotMatch(plot().innerHTML,/class="ref"/);
      assert.match(plot().innerHTML,/class="diag-missing"[^>]*d="M/);
      assert.match(plot().innerHTML,/class="line" d="M[^"]*M/);
      assert.match(picked(),/µg\/m³/);
      root.click({at:String(end-(72-22)*20*MIN+8*60*MIN)});
      assert.equal(markerReadout("AM308-01"),null);
      assert.match(picked(),/缺测/);
    }
  }
  window.events.get("zb202:diagnostic-focus")({detail:{metric:"power"}});
  assert.equal(showingPlugs(),true);
  root.click({do:"checks"});
  assert.match(body.latest.innerHTML,/class="dg-review"/);
  assert.match(body.latest.innerHTML,/data-issue="co2"/);
  body.latest.querySelector(".dg-review").click({issue:"co2"},true);
  assert.match(body.latest.innerHTML,/data-back/);
  assert.match(body.latest.innerHTML,/data-create/);
  body.latest.close();
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(html(),/data-active-metric="co2"/);
  root.click({period:"7"});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(html(),/数据桥未连接 · 仍显示 24 小时/);
  connected=true;
  root.click({period:"7"});
  root.click({do:"cancel"});
  await new Promise(resolve=>setImmediate(resolve));
  assert.doesNotMatch(html(),/数据桥未连接|di-week-days/);
  root.click({metric:"pm25"});
  let release;
  hold=new Promise(resolve=>{release=resolve;});
  root.click({period:"7"});
  await new Promise(resolve=>setImmediate(resolve));
  const loading=root.querySelector("[data-progress]").innerHTML;
  const early=root.querySelector("[data-early]");
  assert.match(early.innerHTML,/data-preview="pm25"/);
  assert.match(early.innerHTML,/504\/504/);
  assert.match(early.querySelector("[data-early-chart]").innerHTML,/<svg/);
  assert.match(loading,/WS523-/);
  assert.doesNotMatch(html(),/data-do="report"|data-selection|data-study="pairs"/);
  assert.match(html(),/完成查询后可核查和导出报告/);
  assert.equal(markerReadout("AM308-01").text,"28");
  root.click({metric:"watts"});
  assert.equal(markerReadout("AM308-01"),null);
  assert.match(root.querySelector("[data-early]").innerHTML,/4 台插座/);
  root.click({period:"30"});
  assert.match(html(),/aria-pressed="true" data-metric="watts"/);
  root.click({metric:"rh"});
  root.click({period:"1"});
  assert.match(html(),/data-active-metric="rh"/);
  root.click({metric:"pm25"});
  root.click({period:"7"});
  release();
  hold=null;
  await new Promise(resolve=>setImmediate(resolve));
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(html(),/滚动 7 天跨 8 个香港日期/);
  root.click({metric:"co2"});
  assert.match(html(),/504\/504/);
  assert.match(html(),/20 min · 末次读数/);
  assert.match(html(),/class="di-week-days"/);
  assert.doesNotMatch(html(),/class="dg-weeks"|dg-energy/);
  root.click({study:"map"});
  const heatmap=body.latest.querySelector(".di-study");
  assert.match(heatmap.innerHTML,/class="di-map"/);
  assert.equal(heatmap.innerHTML.match(/tabindex="0"/g)?.length,1);
  const selectedTime=Date.UTC(2026,5,11,10,20);
  const cell={dataset:{tip:"reading",t:String(selectedTime)}};
  heatmap.events.get("keydown")({target:cell,key:"ArrowRight",preventDefault(){},stopPropagation(){}});
  assert.equal(cell.tabIndex,-1);
  heatmap.click({t:String(selectedTime)});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(html(),/72\/72/);
  assert.match(picked(),/06\/11 10:20/);
  root.click({do:"unzoom"});
  assert.match(html(),/504\/504/);
  root.click({date:"2026-06-11"});
  assert.match(html(),/72\/72/);
  assert.match(html(),/data-do="unzoom"/);
  assert.doesNotMatch(html(),/di-week-days/);
  setLang("en");
  root.click({do:"report"});
  setLang("zh");
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(body.latest.innerHTML,/Full period/);
  assert.equal(body.latest.querySelector("iframe").srcdoc,"en-site-504");
  body.latest.close();
  await new Promise(resolve=>setImmediate(resolve));
  root.click({period:"30"});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(html(),/72 min · 末次读数/);
  assert.match(html(),/599\/600/);
  assert.match(html(),/140\/140/);
  assert.match(html(),/data-study="pairs"/);
  assert.doesNotMatch(html(),/di-week-days|class="dg-energy"/);
  root.click({do:"quality"});
  assert.match(body.latest.innerHTML,/首窗无读数/);
  body.latest.close();
  await new Promise(resolve=>setImmediate(resolve));
  root.click({study:"pairs"});
  const study=body.latest.querySelector(".di-study");
  assert.match(study.innerHTML,/class="di-compare"/);
  study.click({key:"rh"});
  assert.match(study.innerHTML,/湿度 · 140\/140/);
  body.latest.close();
  await new Promise(resolve=>setImmediate(resolve));
  setLang("en");
  root.click({metric:"watts"});
  assert.match(html(),/After-hours load/);
  assert.doesNotMatch(html(),/class="dg-energy"/);
  assert.match(html(),/Median paired Δ/);
  setLang("zh-Hant");
  root.click({period:"1"});
  assert.match(html(),/排程外負荷/);
  assert.match(html(),/class="dg-energy"/);
  unmount();
  assert.equal(close.previous.removed,true);
  assert.equal(window.events.has("zb202:diagnostic-focus"),false);
  assert.equal(markerReadout("WS523-01"),null);
  ui.view="home";
  mount(host,{openCases:true});
  assert.ok(!body.latest.open);
  unmount();
  ui.view="diagnostics";
  setLang("en");
  mount(host,{metric:"power",openCases:true});
  assert.equal(showingPlugs(),true);
  assert.match(body.latest.innerHTML,/Work orders/);
  assert.doesNotMatch(body.latest.querySelector(".dc-root").innerHTML,/History unavailable/);
  unmount();
  live.roomHistory={...live.roomHistory,sensors:{"AM308-01":{co2:room(530)}}};
  mount(host,{metric:"pm25"});
  assert.match(host.firstElementChild.innerHTML,/data-active-metric="pm25"/);
  assert.equal(host.firstElementChild.innerHTML.match(/data-metric="/g).length,5);
  assert.match(host.firstElementChild.querySelector("[data-sensors]").innerHTML,/AM308-01/);
  assert.equal(markerReadout("AM308-01"),null);
  unmount();
  live.roomHistory=null;
  mount(host,{openCases:true});
  assert.match(body.latest.querySelector(".dc-root").innerHTML,/History unavailable/);
  unmount();
});

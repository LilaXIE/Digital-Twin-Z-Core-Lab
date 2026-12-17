import test from "node:test";
import assert from "node:assert/strict";
import { makeSnapshot, sourceAt } from "../web/src/shared/review-snapshot.js";
import { analyzeCSV } from "../web/src/review/engine.js";
import { findIssues, defaults } from "../web/src/review/findings.js";
import { exampleCsv } from "./fixtures/review-sample.js";
import { roomHistoryFromRows } from "../scripts/room-history.mjs";

globalThis.window = { location: { search: "?lang=zh" }, matchMedia: () => ({ addEventListener() {} }) };
const { roomSeries } = await import("../web/src/twin/data/derived.js");

test("local and live snapshots distinguish point times and ending windows, excluding incomplete totals",()=>{
  const t=Date.UTC(2026,11,7), step=600000;
  const h={stepMinutes:10,sensors:{"AM308-01":{co2:[[t,800],[t+step,810],[t+2*step,820]]}},
    sockets:{a:[[t,10],[t+step,10],[t+2*step,10]],b:[[t,15],[t+2*step,30]]}};
  const a=analyzeCSV(makeSnapshot(h,roomSeries,false,t+step).text);
  assert.equal(new Date(a.start).toISOString(),"2026-12-07T07:50:00.000Z");
  assert.deepEqual(a.rows.map(r=>r.watts),[25,null]);
  assert.equal(a.rows[0].off,true);
  assert.equal(a.offKWh,25/6/1000);
  assert.match(makeSnapshot(h,roomSeries,true,t+step).text,/08:00,800,25/);
  assert.equal(makeSnapshot(null,roomSeries,true),null);
});

const t0 = Date.UTC(2026,11,7,0,0), dt = 600000;
const t1 = t0 + dt, t2 = t1 + dt;
const now = t2 + 1000;
const hk = t => t + 8*3600000 - dt;
test("room median contributions use the exact closed HK window, not current or nearby values",()=>{
  const h={stepMinutes:10,start:t0-dt,stop:t2+dt,sensors:{
    "AM103-05":{co2:[[t0,490],[t1,550],[t1,550],[t2,0]],humidity:[[t1,55],[t2,120]]},
    "AM103-06":{co2:[[t0,470],[t1,880],[t1,890],[t2,720]],temperature:[[t0,26],[t2,22]]},
    "AM308-01":{co2:[[t0,500],[t1,650],[t2,740]],pm25:[[t0,-2],[t1,394],[t2,12],[t2+dt,990]]},
    "AM103-07":{co2:[[t2+dt,9500]]},
    "unregistered":{co2:[[t1,1900]]},
  }};
  const snap=makeSnapshot(h,roomSeries,false,now);
  assert.deepEqual(snap.sources,{
    co2:["AM103-05","AM103-06","AM308-01"], temp:["AM103-06"], rh:["AM103-05"], pm25:["AM308-01"],watts:[],
  });
  assert.equal(snap.stepMinutes,10);
  const analysis=analyzeCSV(snap.text,{bridgeStepMinutes:snap.stepMinutes});
  assert.deepEqual(analysis.rows.map(r=>r.co2),[490,600,730]);
  assert.deepEqual(analysis.rows.map(r=>r.pm25),[null,394,12]);
  assert.equal(analysis.stats.rh.max,55);
  assert.deepEqual(sourceAt(h,"co2",hk(t1),false,now),[{id:"AM103-05",value:550},{id:"AM308-01",value:650}]);
  assert.deepEqual(sourceAt(h,"co2",hk(t2),false,now),[{id:"AM103-06",value:720},{id:"AM308-01",value:740}]);
  assert.deepEqual(sourceAt(h,"pm25",hk(t1),false,now),[{id:"AM308-01",value:394}]);
  assert.deepEqual(sourceAt(h,"pm25",hk(t1)+1,false,now),[]);
  assert.deepEqual(sourceAt(h,"pm25",hk(t2+dt),false,now),[]);
  assert.deepEqual(sourceAt(h,"rh",hk(t2),false,now),[]);
  assert.deepEqual(sourceAt(h,"__proto__",hk(t2),false,now),[]);
});

test("incomplete power rows never masquerade as falling demand; a confirmed zero remains zero",()=>{
  const h={stepMinutes:10,sockets:{
    "WS523-01":[[t0,0],[t1,200],[t2,80]],
    "WS523-02":[[t0,0],[t1,25],[t1,30],[t2,20]],
  }};
  const snap=makeSnapshot(h,roomSeries,false,now);
  assert.deepEqual(snap.sources.watts,["WS523-01","WS523-02"]);
  assert.deepEqual(snap.unreportedSockets,["WS523-03","WS523-04"]);
  const a=analyzeCSV(snap.text,{bridgeStepMinutes:snap.stepMinutes});
  assert.deepEqual(a.rows.map(r=>r.watts),[0,null,100]);
  assert.equal(a.powerHours,2/6);
  assert.equal(a.offKWh,0);
  assert.deepEqual(sourceAt(h,"watts",hk(t1),false,now),[]);
  assert.deepEqual(snap.missingPlugs.get(hk(t1)),["WS523-02"]);
  assert.equal(snap.missingPlugs.has(hk(t2)),false);
  assert.deepEqual(sourceAt(h,"watts",hk(t2),false,now),[{id:"WS523-01",value:80},{id:"WS523-02",value:20}]);
});

test("a declared mean interval cannot be extended across missing periods, and the last complete bucket counts",()=>{
  const h={stepMinutes:10,sockets:{"WS523-01":[[t0,600],[t2,300],[t2+2*dt,300]]}};
  const snap=makeSnapshot(h,roomSeries,false,t2+2*dt);
  const a=analyzeCSV(snap.text,{bridgeStepMinutes:snap.stepMinutes});
  assert.equal(a.end,hk(t2+3*dt));
  assert.equal(a.missing,2);
  assert.equal(a.coverage,3/5);
  assert.equal(a.gaps,2);
  assert.equal(a.rows[0].gapAfter,true);
  assert.equal(a.powerHours,0.5);
  assert.equal(a.offKWh,0.1);
  assert.equal(a.kWh,0.2);
  assert.throws(()=>analyzeCSV(snap.text,{bridgeStepMinutes:0}));
  assert.throws(()=>analyzeCSV(snap.text,{bridgeStepMinutes:15}));
  const demo=makeSnapshot(h,roomSeries,true,t2+2*dt);
  assert.equal(demo.stepMinutes,undefined);
  assert.equal(analyzeCSV(demo.text).rows.at(-1).hours,0);
});

test("no substitution for missing bridge metadata, invalid evidence or failed queries",()=>{
  const h={sockets:{"WS523-01":[[t0,10],[t1,10]]}};
  assert.equal(makeSnapshot(h,roomSeries,false,now),null);
  assert.equal(makeSnapshot({...h,stepMinutes:10,error:"failed"},roomSeries,false,now),null);
  assert.equal(makeSnapshot({stepMinutes:10,sockets:{"WS523-01":[[t0,-1],[t1,null]]}},roomSeries,false,now),null);
  assert.equal(makeSnapshot({...h,stepMinutes:10},roomSeries,false,t0),null);
});
test("room history includes PM mass units, not particle counts",()=>{
  const env=["pm2_5_ug_m3","pm25_count"].map((_field,i)=>({_field,_value:13+i,_measurement:"AM308_01",_time:"2026-12-07T00:00Z"}));
  assert.deepEqual(roomHistoryFromRows({env}).sensors["AM308-01"].pm25,[[Date.UTC(2026,11,7),13]]);
});
test("all three demo CSV time headers round-trip",()=>{
  for(const heading of ["演示数据 · 时间（香港）","示範數據 · 時間（香港）","Demo data · Time (Hong Kong)"]) {
    const data=analyzeCSV(heading+",CO₂ (ppm)\n2026-12-07 00:00,455\n2026-12-07 00:10,466");
    assert.equal(data.stats.co2.max,466);
  }
});
test("weekly review identifies evidence without confusing cost with savings",()=>{
  const a=analyzeCSV(exampleCsv(),defaults), issues=findIssues(a,defaults);
  assert.deepEqual(issues.map(i=>i.key),["pm25","co2","watts"]);
  assert.equal(issues[1].runs.length,2);
  assert.match(issues[1].companion,/人数 .+ 人 · 机组开启/);
  assert.equal(a.offCost.toFixed(2),"23.26");
  assert.equal((a.offCost*defaults.reduction/100).toFixed(2),"5.82");
  assert.deepEqual(findIssues(a,{...defaults,pm25:65,co2:1133}).map(i=>i.key),["watts"]);
});

// Canvas export is separate from the review CSV above. Capture the actual
// drawing commands, substituting only the WebGL driver and download target.
const { registerHooks } = await import("node:module");
const needsHooks = {skip: !registerHooks};
const captureInfo = {
  room:"ZB202", theme:"Diagnostics", subtitle:"ZB202 AI-Empowered Digital Twin Platform",
  demo:"Demo data", replayLabel:"Replay · 08 Dec 00:04", illustration:"Illustrative chairs",
  timeMs:Date.UTC(2026,11,7,16,4), sky:{colors:["#112","#123","#223","#234","#112"],glow:"transparent",x:50,y:75},dark:false,
  font:"sans-serif",footer:"ZB202 Digital Twin",
  values:[
    ["CO₂","1,246","ppm","Stale data"], ["Temperature","25.9","°C","Comfortable"],
    ["Humidity","54","%","Good"], ["Est. occupants","0","",""],
    ["PM2.5","45.6","µg/m³","High"], ["插座最近有效功率","1,233.456","kW","数据过期"],
  ].map(([label,value,unit,status],i)=>({label,value,unit,status,color:"#00330"+i})),
};

function recordingCanvas(width,height,failure) {
  const plates=[],texts=[],dots=[],stack=[];
  let points=[];
  const context={
    font:"12px sans-serif",textAlign:"left",factor:1,tilted:false,
    createLinearGradient:()=>({addColorStop(){}}),createRadialGradient:()=>({addColorStop(){}}),fillRect(){},
    drawImage(canvas,x,y,w,h){
      assert.deepEqual([x,y,w,h],[0,0,width*2,height*2]);
      assert.equal(canvas.clientWidth,width);
      if(failure==="copy") throw new Error("copy");
    },
    save(){stack.push({...this});},restore(){Object.assign(this,stack.pop());},
    scale(x,y){ if(x===y) this.factor*=x; else assert.deepEqual([x,y],[width*2*.56,height*2*.6]); },
    translate(){},rotate(){this.tilted=true;},
    beginPath(){points=[];}, moveTo(){}, closePath(){},
    arcTo(x,y){points.push([x*this.factor,y*this.factor]);},
    arc(){dots.push(this.fillStyle);},
    fill(){
      if(!points.length) return;
      const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
      plates.push([Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)]);
    },
    size(){return Number(this.font.match(/([0-9.]+)px/)[1]);},
    measureText(value){
      const em=Array.from(String(value)).reduce((w,c)=>w+(c.codePointAt(0)>255 ? 1 : .6),0);
      return {width:this.size()*em};
    },
    fillText(label,x,y,limit){
      texts.push(String(label));
      if(this.tilted) return;
      const [left,top,right,bottom]=plates.at(-1);
      const length=Math.min(this.measureText(label).width,limit);
      const start=x-(this.textAlign==="center"?length/2:0);
      assert.ok(start*this.factor>=left-0.01 && (start+length)*this.factor<=right+.01,
        String(label)+" exceeds its horizontal bounds");
      assert.ok((y-this.size()/2)*this.factor>=top-.01 && (y+this.size()/2)*this.factor<=bottom+.01,
        String(label)+" exceeds its vertical bounds");
    },
  };
  return {plates,texts,dots,getContext:()=>context,
    toBlob(fn,mime){assert.equal(mime,"image/png");fn(failure==="encoding"?null:new Blob(["PNG"]));},
    toDataURL:()=>"data:image/jpeg;base64,preview"};
}

async function exporter(t){
  const snapshot=new URL("../web/src/twin/scene/snapshot.js",import.meta.url).href;
  const source="export let current; export function reset(driver){current=driver;}"+
    "export const getRenderer=()=>current, getCanvas=()=>current.canvas,"+
    " renderNow=()=>current.render(), resize=()=>current.resize();";
  const stub="data:text/javascript,"+encodeURIComponent(source);
  const hooks=registerHooks({resolve(spec,ctx,next){
    if(spec==="./viewer.js" && ctx.parentURL===snapshot) return {url:stub,shortCircuit:true};
    return next(spec,ctx);
  }});
  t.after(()=>hooks.deregister());
  const {reset}=await import(stub);
  const {captureSnapshot}=await import(snapshot);
  const previous=globalThis.document;
  const oldTimer=window.setTimeout;
  window.setTimeout=fn=>fn();
  t.after(()=>{
    if(previous===undefined) delete globalThis.document; else globalThis.document=previous;
    if(oldTimer===undefined) delete window.setTimeout; else window.setTimeout=oldTimer;
  });
  const revoke=t.mock.method(URL,"revokeObjectURL",()=>{});
  t.mock.method(URL,"createObjectURL",()=>"blob:test-only");

  return async (width,height,info,failure)=>{
    const out=recordingCanvas(width,height,failure);
    const driver={
      canvas:{clientWidth:width,clientHeight:height},ratio:1.25,target:null,resizes:0,
      getPixelRatio(){return this.ratio;},setPixelRatio(r){this.ratio=r;},
      getRenderTarget(){return this.target;},setRenderTarget(target){this.target=target;},
      setSize(w,h,style){assert.deepEqual([w,h,style],[width,height,false]);},
      render(){
        assert.equal(this.ratio,2);
        if(failure==="render"){ this.target={pass:1}; throw new Error("render"); }
      },
      resize(){ this.resizes++; },
    };
    reset(driver);
    const link={click(){if(failure==="download") throw new Error("download");this.clicked=true;},
      remove(){this.removed=true;}};
    const preview={
      getContext:()=>({drawImage(source,x,y,w,h){
        assert.equal(source,out);
        assert.deepEqual([x,y,w,h],[0,0,preview.width,preview.height]);
        assert.ok(w<=640 && h<=1280);
        assert.ok(Math.abs(w*height-h*width)<=(height+width)/2);
      }}),
      toDataURL:mime=>{assert.equal(mime,"image/jpeg");return "data:image/jpeg;base64,preview";},
    };
    const canvases=[out,preview];
    globalThis.document={body:{appendChild(){}},createElement:kind=>kind==="canvas"?canvases.shift():link};
    const before=revoke.mock.callCount();
    const result=captureSnapshot(info);
    if(failure) await assert.rejects(result,new RegExp(failure));
    else {
      const {filename,thumbnail}=await result;
      assert.equal(canvases.length,0);
      assert.equal(filename,"ZB202_2026-12-08_0004.png");
      assert.equal(link.download,filename);
      assert.ok(link.clicked && thumbnail.startsWith("data:image/jpeg"));
    }
    const hasLink=!failure||failure==="download";
    assert.equal(Boolean(link.removed),hasLink);
    assert.equal(revoke.mock.callCount()-before,Number(hasLink));
    assert.equal(driver.ratio,1.25);
    assert.equal(driver.target,null);
    assert.equal(driver.resizes,1);
    return out;
  };
}

test("2× scene exports retain all measurements, freshness, chair note and both watermarks without overlap",needsHooks,async t=>{
  const capture=await exporter(t);
  for(const [w,h] of [[320,568],[375,812],[568,320],[667,375],[768,1024],[1024,480],[1366,768],[1920,1080],[3840,2160]]){
    const out=await capture(w,h,{...captureInfo,dark:w%2===1});
    assert.deepEqual([out.width,out.height],[2*w,2*h]);
    const {texts,plates,dots}=out;
    assert.equal(plates.length,captureInfo.values.length+4);
    for (let i=0;i<plates.length;i++){
      const [x,y,r,b]=plates[i];
      assert.ok(x>=0 && y>=0 && x<r && y<b && r<=out.width && b<=out.height,`${w}×${h} overflow`);
      for(const [x2,y2,r2,b2] of plates.slice(i+1))
        assert.ok(r<=x2||b<=y2||r2<=x||b2<=y,`${w}×${h} overlapping panels`);
    }
    assert.deepEqual(dots,captureInfo.values.map(item=>item.color));
    for(const {label,status,value,unit} of captureInfo.values){
      assert.ok(texts.includes(status?label+" · "+status:label));
      assert.ok(texts.includes(value));
      if(unit) assert.ok(texts.includes(unit));
    }
    assert.ok(texts.includes("2026-12-08 00:04 HKT · Diagnostics"));
    assert.ok(texts.includes(captureInfo.footer));
    assert.ok(texts.includes(captureInfo.illustration));
    assert.ok(texts.includes(captureInfo.replayLabel));
    assert.equal(texts.filter(v=>v===captureInfo.demo).length,2);
  }
});

test("an empty live snapshot adds no invented readings, seating disclaimer or replay flags",needsHooks,async t=>{
  const capture=await exporter(t);
  const out=await capture(320,320,{...captureInfo,values:[],illustration:null,demo:null,replayLabel:null});
  assert.equal(out.plates.length,2);
  assert.deepEqual(out.texts,[captureInfo.room,"2026-12-08 00:04 HKT · Diagnostics",captureInfo.subtitle,captureInfo.footer]);
});

test("snapshot render, canvas copy, PNG and download failures restore renderer and release resources",needsHooks,async t=>{
  const capture=await exporter(t);
  for(const phase of ["render","copy","encoding","download"]) await capture(390,844,captureInfo,phase);
});

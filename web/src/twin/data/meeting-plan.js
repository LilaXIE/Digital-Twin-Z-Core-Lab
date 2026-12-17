// Prospective, read-only CO2 scenarios. The forecast supplies the starting
// concentration only. Attendance is the total, constant from arrival to end.
import { stepCo2 } from "../../../../scripts/strategy/co2-model.mjs";
import { TARGETS,parseTime } from "../../../../scripts/forecast/grid.mjs";
import { demoForecast } from "../../../../scripts/forecast/trust.mjs";
import { SITE } from "../config/site.js";
import { rooms, robustDispatch } from "./robust-dispatch.js";

const min=60000, half=30*min, eps=1e-6;
const valid=Number.isFinite;
const fresh=(time,now)=>valid(time)&&time<=now&&now-time<=SITE.aiStaleAfterMs;
const cfg=(co2,volumeM3)=>({co2,room:{volumeM3}});
export const durations=[30,45,60];
export const peopleMax=10;

// Use the forecast's wall-clock targets. A damaged or missing endpoint
// invalidates that interval, never extrapolate or bridge a bad sample.
export function outlook(entry,t,issued,now,key) {
  const {min:lo,max:hi}=TARGETS[key];
  const inRange=v=>valid(v)&&v>=lo&&v<=hi;
  const anchor=parseTime(entry?.now?.t);
  if(!fresh(issued,now)||!fresh(anchor,now)||anchor>issued||
    !inRange(entry.now.value)||entry?.quality?.grade!=="good"||!Array.isArray(entry.points)||
    t<=anchor||t>anchor+1440*min)return null;
  const high=p=>Array.isArray(p?.p80)&&p.p80.length===2&&p.p80.every(valid)&&
    inRange(p.p80[0])&&inRange(p.p80[1])&&p.p80[0]<=p.value&&p.value<=p.p80[1]?p.p80[1]:null;
  let left=anchor,v=entry.now.value,u=v;
  for(const p of entry.points){
    const right=parseTime(p?.t);
    if(!valid(right)||right<=left||!Number.isInteger(p.leadMinutes)||right!==anchor+p.leadMinutes*min)return null;
    const h=high(p);
    if(right===t)return inRange(p.value)?{value:p.value,upper:h}:null;
    if(right>t){
      if(!inRange(v)||!inRange(p.value)||right-left>360*min)return null;
      const f=(t-left)/(right-left);
      return {value:v+(p.value-v)*f,upper:valid(h)&&valid(u)?u+(h-u)*f:null};
    }
    left=right;v=p.value;u=h;
  }
  return null;
}

export function meetingWindow(input){
  const {rec,fc,now,kind,connected,replay}=input??{};
  const issue=parseTime(rec?.generatedAt),forecast=parseTime(fc?.generatedAt);
  const ahu=rec?.ahu,a=rec?.assumptions,off=rec?.status==="ahu-off";
  if(kind!=="live"||connected!==true||replay||rec?.demo||rec?.kind==="demo"||demoForecast(fc)||!valid(now)||!fresh(issue,now)||
     !a||![a.existingLps,a.maxLps,a.outdoorPpm,a.volumeM3,a.generationLpsPerPerson,a.floorAreaM2,a.targetPpm,a.limitPpm]
      .every(n=>valid(n)&&n>0)||a.targetPpm>=a.limitPpm||a.existingLps>a.maxLps||
     ![a.minPerAreaLps,a.minPerPersonLps,a.maxFlowChangeFraction].every(n=>valid(n)&&n>=0)||a.maxFlowChangeFraction>1||
     !(off?ahu?.running===false:ahu?.running===true&&["ok","at-max"].includes(rec.status)))return null;
  const start=off?parseTime(ahu.nextStart):Math.ceil((now+min)/half)*half;
  const stop=parseTime(ahu.nextStop);
  if(!(start>now&&stop>=start+half&&stop-start<=24*60*min))return null;
  const starts=[];
  for(let t=start;t+half<=stop;t+=half){
    const value=key=>outlook(fc?.targets?.[key],t,forecast,now,key);
    const c=value("co2");
    const opening=off&&t===start&&start-issue<=80*60*min&&valid(ahu.ppmAtNextStart)&&ahu.ppmAtNextStart>=TARGETS.co2.min&&ahu.ppmAtNextStart<=TARGETS.co2.max;
    const ppm=opening?ahu.ppmAtNextStart:c?.value;
    if(!valid(ppm)||ppm<=0)continue;
    starts.push({t,ppm,alternative:opening&&valid(c?.value)&&Math.abs(c.value-ppm)>.05?c.value:null,upper:c?.value>0&&c.upper>ppm?c.upper:null,source:opening?"restart":"forecast",
      temp:value("temperature")?.value??null,rh:value("humidity")?.value??null});
  }
  return starts.length?{starts,a,start,stop,off,issue,forecast:fresh(forecast,now)?forecast:null,
    inferred:ahu.source==="inferred"}:null;
}

// Each one-minute map is affine in the initial concentration. Intersect
// the admissible starts across ALL minutes, including t=0, and all volumes.
export function arrivalCeiling(flow,people,a,threshold) {
  let upper=threshold;
  for(const v of rooms){
    let gain=1,offset=0;
    for(const q of flow){
      gain*=Math.exp(-.06*q/v);
      offset=stepCo2(offset,people,q,60,cfg(a,v));
      upper=Math.min(upper,(threshold-offset)/gain);
    }
  }
  return Math.floor(upper+1e-9);
}

function baselineCapacity(a,initial,duration,ceiling){
  // Constant flow and load give a monotone exponential. Both endpoints
  // bound the full interval, including situations with a high initial CO2.
  if(initial>ceiling+eps)return 0;
  for(let n=peopleMax;n>0;n--){
    if(a.existingLps+eps<a.minPerAreaLps*a.floorAreaM2+a.minPerPersonLps*n)continue;
    if(rooms.every(v=>stepCo2(initial,n,a.existingLps,duration*60,cfg(a,v))<=ceiling+eps))return n;
  }
  return 0;
}

// Replay an alternative initial estimate against the SAME flow. The
// concentration difference has no source term, so it decays exponentially.
function peakAt(item,ppm,initial){
  let peak=ppm;
  for(const path of item.paths){
    let d=ppm-initial;
    for(let i=0;i<item.flow.length;i++){
      d*=Math.exp(-.06*item.flow[i]/path.volumeM3);
      peak=Math.max(peak,path.points[i+1].ppm+d);
    }
  }
  return peak;
}

export function planMeeting(win,settings){
  if(!Array.isArray(win?.starts)||!win.a||!settings)return null;
  const {start,people,duration,high=false,alternative=false}=settings;
  const slot=win.starts.find(s=>s?.t===start);
  if(!slot||!durations.includes(duration)||start+duration*min>win.stop||
    !Number.isInteger(people)||people<1||people>peopleMax||typeof high!=="boolean"||
    typeof alternative!=="boolean"||(alternative&&high))return null;
  const initial=high?slot.upper:alternative?slot.alternative:slot.ppm;
  if(!valid(initial)||initial<=0)return null;
  const {a}=win;
  const path=Array.from({length:duration+1},(_,i)=>({
    t:start+i*min,n:people,stressN:people,q:a.existingLps,ppm:initial
  }));
  const row={method:"fixed",duration,path,
    projection:{margin:0,extraPeople:people<peopleMax?people:0,arrivalAt:start,reviewedAt:win.issue},
    climate:{system:"mixed",reasons:["comfortMissing","energyMissing"]},
    holds:["comfortMissing","energyMissing"]};
  const r=robustDispatch(row,a);
  if(!r?.grid)return null;
  const capacity={target:baselineCapacity(a,initial,duration,r.target),limit:baselineCapacity(a,initial,duration,r.limit)};
  const ceilings=Object.fromEntries(Object.entries(r.options).map(([k,item])=>[k,{
    target:arrivalCeiling(item.flow,people,a,r.target),limit:arrivalCeiling(item.flow,people,a,r.limit),
    spare:item.plusOneFloor?arrivalCeiling(item.flow,people+1,a,r.target):null
  }]));
  const other=[...new Set([slot.ppm,slot.alternative,slot.upper])].filter(v=>valid(v)&&v!==initial);
  const sensitivity=other.map(ppm=>({ppm,peaks:Object.fromEntries(Object.entries(r.options).map(
    ([k,item])=>[k,peakAt(item,ppm,initial)]))}));
  return {r,slot,initial,high,alternative,start,end:start+duration*min,people,duration,capacity,ceilings,sensitivity};
}

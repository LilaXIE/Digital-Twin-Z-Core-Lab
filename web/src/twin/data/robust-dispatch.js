// Counterfactual comparison on a shared outdoor-air sequence. Only the effective
// air volume changes between rooms. Neither occupancy nor feedback is refitted.
import { stepWithArrival } from "../../../../scripts/strategy/co2-model.mjs";
import { mixedAirReview, mixedAirRates } from "./mixed-air.js";

const minute = 60000;
const eps = 1e-6;
const ok = Number.isFinite;
export const rooms = Object.freeze([190, 235, 280]);
const nonNegative = v => ok(v) && v >= 0;
const compare = (a, b) => Math.abs(a-b) < 1e-9 ? 0 : a-b;
const config = (a, volumeM3) => ({co2:a,room:{volumeM3}});
const floor = (a, p) => a.minPerAreaLps * a.floorAreaM2 + a.minPerPersonLps * p.stressN;
const jump = a => a.maxLps * (ok(a.maxFlowChangeFraction) ? Math.min(1,Math.max(0,a.maxFlowChangeFraction)) : .1);

function timeline(row,a) {
  if (!a || !Array.isArray(row?.path) || row.path.length<2 || row.path.length>61 ||
      (row.holds!=null && (!Array.isArray(row.holds)||!row.holds.every(k=>typeof k==="string"))) ||
      Array.from(row.path).some(p=>!p||!Number.isSafeInteger(p.t)) ||
      (row.duration!=null && (!ok(row.duration)||Math.abs((row.path.at(-1).t-row.path[0].t)/minute-row.duration)>eps)) ||
      ![a.maxLps,a.existingLps,a.outdoorPpm,a.volumeM3,a.generationLpsPerPerson,a.minPerAreaLps,
        a.minPerPersonLps,a.floorAreaM2,a.targetPpm,a.limitPpm,row.projection?.margin].every(nonNegative)
      || !a.maxLps || !a.outdoorPpm || !a.generationLpsPerPerson || !a.volumeM3 || a.existingLps>a.maxLps ||
      a.targetPpm>=a.limitPpm || !(row.path[0]?.ppm>0) || !ok(row.path[0].ppm)) return null;
  const start=row.path[0].t;
  const slots=row.path.slice(0,-1).map((p,i)=>{
    const end=row.path[i+1].t, dt=(end-p.t)/minute;
    const initialFloor=floor(a,p);
    return { ...p,end,dt,initialFloor,floor:initialFloor+a.minPerPersonLps*(p.added??0),reserve:row.projection.margin*(i+dt)/60 };
  });
  if(!slots.every((s,i)=>s.t===start+i*minute && ok(s.t) && s.dt>0 && s.dt<=1 &&
    [s.n,s.stressN,s.q,s.floor,s.reserve].every(nonNegative) && s.stressN>=s.n && s.q<=a.maxLps+eps &&
    (s.added==null || (nonNegative(s.added)&&nonNegative(s.delaySeconds)&&s.delaySeconds<s.dt*60))))return null;
  return slots;
}

function trace(slots,a,volumeM3) {
  const cfg=config(a,volumeM3);
  let ppm=slots[0].ppm, high=ppm, peak=ppm, stressPeak=ppm, above=0;
  let crossing=ppm>a.limitPpm?0:null;
  const points=[{t:slots[0].t,ppm,stress:ppm}];
  for (const s of slots) {
    ppm=stepWithArrival(ppm,s.n,s.q,s.dt*60,cfg,s);
    high=stepWithArrival(high,s.stressN,s.q,s.dt*60,cfg,s);
    const stress=Math.max(high,ppm+s.reserve);
    peak=Math.max(peak,ppm);
    stressPeak=Math.max(stressPeak,stress);
    if (stress>a.limitPpm+eps) {
      above+=s.dt;
      crossing??=(s.end-slots[0].t)/minute;
    }
    points.push({t:s.end,ppm,stress});
  }
  return {volumeM3,peak,stressPeak,crossing,above,points};
}

function inspect(row,a,slots) {
  const paths=rooms.map(v=>trace(slots,a,v));
  const worst=Math.max(...paths.map(p=>p.stressPeak));
  const volume=slots.reduce((s,p)=>s+p.q*p.dt*.06,0);
  const floorMinutes=slots.reduce((s,p)=>s+(p.q+eps<p.initialFloor?p.dt:p.q+eps<p.floor?p.dt-p.delaySeconds/60:0),0);
  const deltas=slots.map((p,i)=>Math.abs(p.q-(i?slots[i-1].q:a.existingLps)));
  const maxJump=Math.max(...deltas);
  const travel=deltas.reduce((s,v)=>s+v,0);
  const path=slots.concat({...slots.at(-1),t:slots.at(-1).end});
  const mixed=row.climate?.system==="mixed" ?
    mixedAirReview({path,volume,projection:row.projection,climate:row.climate},a) : null;
  const band=mixed?.range;
  const kwh=band?{low:-band.high,high:-band.low}:null;
  const flags=[...new Set((row.holds||[]).filter(k=>!["limit","reserve","ramp","flow"].includes(k)))];
  if(floorMinutes)flags.push("flow");
  if(maxJump>jump(a)+eps)flags.push("ramp");
  if(worst>a.limitPpm+eps) flags.push("limit");
  else if(worst>a.targetPpm+eps) flags.push("reserve");
  return {paths,worst,volume,floorMinutes,maxJump,travel,kwh,flags,flow:slots.map(s=>s.q),
    comfort:mixed?.comfort??(row.climate?.system==='mixed' && row.climate.hasBand && !flags.includes('comfortMissing') ? row.comfort??null : null),nominal:paths.find(p=>p.volumeM3===a.volumeM3)??trace(slots,a,a.volumeM3)};
}

// Cache the exact affine CO₂ transitions once per 10-minute block and flow.
// Check both load paths and the one-sided residual allowance every minute,
// including a partial last step. Mixed-air temperature and humidity are shared.
function action(block,q,a,rates) {
  let volume=0,cost=0;
  for (const s of block) {
    volume+=s.dt*.06*q;
    if (rates) {
      const rate=rates[s.i].range;
      const delta=(q-a.existingLps)*s.dt*.06;
      cost+=delta*(delta<=0?rate.low:Math.max(0,rate.high));
    }
  }
  const transforms=rooms.map(v=>{
    let d=1,c=0,h=0;
    const cfg=config(a,v);
    return block.map(s=>{
      d*=Math.exp(-.06*q*s.dt/v);
      c=stepWithArrival(c,s.n,q,60*s.dt,cfg,s);
      h=stepWithArrival(h,s.stressN,q,60*s.dt,cfg,s);
      return {d,c,h,upper:c+s.reserve};
    });
  });
  return {q,cost,volume,transforms};
}

function advance(prev,act) {
  const states=[];
  let worst=prev.worst;
  for(let i=0;i<rooms.length;i++){
    const p=prev.states[i];
    const seq=act.transforms[i];
    for(const u of seq)worst=Math.max(worst,p.c*u.d+u.upper,p.h*u.d+u.h);
    const end=seq.at(-1);
    states.push({c:p.c*end.d+end.c,h:p.h*end.d+end.h});
  }
  return {states,worst,cost:prev.cost+act.cost,volume:prev.volume+act.volume,
    travel:prev.travel+Math.abs(act.q-prev.q),q:act.q,plan:[...prev.plan,act.q]};
}

// Epsilon-constraint search. Each objective is minimized under its own explicit
// CO₂ ceiling. No weighted conversion from ppm to money, comfort or health.
function grid(slots,a,rates) {
  const initial=slots[0].ppm;
  const ramp=jump(a);
  // Two increments per permitted move, at most twelve from the baseline.
  const step=ramp/2;
  const blocks=[];
  for(let i=0;i<slots.length;i+=10){
    const block=slots.slice(i,i+10).map((s,j)=>({...s,i:i+j}));
    const min=Math.max(...block.map(s=>s.floor));
    const levels=[];
    const span=step>0?12:0;
    for(let k=-span;k<=span;k++){
      const q=a.existingLps+k*step;
      if(q>=-eps && q<=a.maxLps+eps && q+eps>=min)
        levels.push({...action(block,Math.min(a.maxLps,Math.max(0,q)),a,rates),k});
    }
    blocks.push(levels);
  }
  let count=0,within=0,tight=0,volume=null,cooling=null,target=null;
  const lowerCost=(x,y)=>compare(x.cost,y.cost) || compare(x.volume,y.volume) || compare(x.travel,y.travel) || compare(x.worst,y.worst);
  const lowerFlow=(x,y)=>compare(x.volume,y.volume) || compare(x.cost,y.cost) || compare(x.travel,y.travel) || compare(x.worst,y.worst);
  function walk(prev,i) {
    for(const act of blocks[i]){
      if(Math.abs(act.k-prev.k)>2 || Math.abs(act.q-prev.q)>ramp+eps) continue;
      const s=advance(prev,act);
      s.k=act.k;
      if(i+1<blocks.length){walk(s,i+1); continue;}
      count++;
      if(s.worst>a.limitPpm+eps)continue;
      within++;
      if(!volume || lowerFlow(s,volume)<0)volume=s;
      if(rates && (!cooling || lowerCost(s,cooling)<0))cooling=s;
      if(s.worst>a.targetPpm+eps)continue;
      tight++;
      if(!target || lowerCost(s,target)<0)target=s;
    }
  }
  walk({states:rooms.map(()=>({c:initial,h:initial})),worst:initial,
    q:a.existingLps,k:0,cost:0,volume:0,travel:0,plan:[]},0);
  return {step,count,within,tight,volume,cooling,target};
}

export function robustDispatch(row,a) {
  const slots=timeline(row,a);
  if(!slots)return null;
  const current=inspect(row,a,slots);
  const result={current,slots,limit:a.limitPpm,target:a.targetPpm,baseline:a.existingLps,method:row.method,
    options:{current},grid:null,arrival:row.projection.arrivalAt,extra:row.projection.extraPeople};
  // Under dedicated OA the room response depends on airflow and volume.
  // Do not rank that plant with mixed-air assumptions.
  if(row.climate?.system!=="mixed" || current.flags.includes("demo") ||
     current.flags.includes("arrivalOutside"))return result;
  const rates=current.kwh ? slots.map((s,i)=>mixedAirRates(row.climate,i,s.dt)) : null;
  const priced=!!current.kwh && Array.isArray(rates) && rates.length===slots.length &&
    rates.every(r=>ok(r?.range?.low)&&ok(r?.range?.high)&&r.range.low<=r.range.high);
  const g=grid(slots,a,priced?rates:null);
  result.grid={step:g.step,count:g.count,within:g.within,tight:g.tight,priced};
  // One additional visitor at the same arrival instant, not another
  // uncertainty percentile. Preserve the original load paths for reporting.
  const extra=Number.isSafeInteger(result.arrival)&&result.extra>0&&result.arrival<slots.at(-1).end ?
    slots.map(s=>{
      if(s.end<=result.arrival)return s;
      const floor=s.floor+a.minPerPersonLps;
      if(s.t<result.arrival)
        return {...s,added:(s.added||0)+1,delaySeconds:(result.arrival-s.t)/1000,floor};
      return {...s,n:s.n+1,stressN:s.stressN+1,floor,initialFloor:floor};
    }):null;
  if(extra){
    const guard=grid(extra,a,priced?rates:null);
    g.reserve=guard.target;
    result.grid.reserve=guard.tight;
  }
  for(const k of ["volume","cooling","target","reserve"]){
    const candidate=g[k];
    if (!candidate)continue;
    const variant=slots.map((s,i)=>({...s,q:candidate.plan[Math.floor(i/10)]}));
    const review=inspect(row,a,variant);
    if(review.floorMinutes || review.maxJump>jump(a)+eps || review.worst>(k==="target"||k==="reserve"?a.targetPpm:a.limitPpm)+eps)
      throw new Error("Dispatch did not reproduce under exact replay");
    result.options[k]=review;
  }
  if(extra)for(const [k,v] of Object.entries(result.options)){
    const frozen=extra.map((s,i)=>({...s,q:v.flow[i]}));
    v.plusOne=Math.max(...rooms.map(room=>trace(frozen,a,room).stressPeak));
    v.plusOneFloor=frozen.every(s=>s.q+eps>=s.floor);
    if(k==="reserve"&&(!v.plusOneFloor || v.plusOne>a.targetPpm+eps))
      throw new Error("Reserve did not reproduce with one additional arrival");
  }
  return result;
}

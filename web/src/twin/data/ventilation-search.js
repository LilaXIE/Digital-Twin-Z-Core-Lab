// Single-zone finite-horizon search for the fourth SHADOW policy.
// Using Zhang et al. (2025), §§2.3.1–2.3.2 as design motivation; this is
// not their fitted SDE, multi-actuator controller or published experiment.
// See docs/strategy/field-trials.md for assumptions and decision order.
import { marginalPenalty } from "./mixed-cost.js";
import { stepWithArrival } from "../../../../scripts/strategy/co2-model.mjs";
import { climateAt, climateStep, relativeHumidity, comfortCost } from "./policy-climate.js";

const peak=(path)=>Math.max(...path);
const compare=(a,b)=>a.shortfall-b.shortfall || a.limit-b.limit || a.target-b.target || a.thermal-b.thermal ||
  a.cost-b.cost || a.travel-b.travel || a.q-b.q;
const lane=10, EPS=1e-6;
const maximumStates=32;

// For each candidate action, precompute affine state transitions at all
// observation times. This avoids repeating exponentials in each beam state.
function action(q, slots, a, climate, reserve, floor) {
  const config={room:a,co2:a};
  let base=0, high=0, decay=1;
  const ppm=[],stress=[],coefficient=[],time=[],temp=[],water=[];
  let climateState={tempDelta:0,waterDelta:0};
  const thermal=!!climate?.path?.length;
  let energy=0,robust=0;
  for (const s of slots) {
    const dt=s.dt;
    decay*=Math.exp(-q*0.06*dt/a.volumeM3);
    base=stepWithArrival(base,s.n,q,dt*60,config,s);
    high=stepWithArrival(high,s.high,q,dt*60,config,s);
    coefficient.push(decay);
    ppm.push(base);
    stress.push(high);
    time.push(dt);
    if(thermal){
      climateState=climateStep(climate,climateState,s.m,dt,q,a);
      temp.push(climateState.tempDelta);
      water.push(climateState.waterDelta);
    }
    energy+=q*0.06*dt;
    if (climate?.system==="mixed") robust+=marginalPenalty(q,a.existingLps,climate.rates?.[s.m],dt);
  }
  const perM3=climate?.perM3;
  // The small flow term breaks ties even when the sensible + latent
  // ventilation cooling load is zero. It is not metered fan electricity.
  const cost=climate?.system==="mixed"?robust:energy*((perM3 ?? 0)+0.0001);
  return {q,coefficient,ppm,stress,time,energy,temp,water,cost,reserve,floor,slots};
}

function trial(prev,control,a,climate) {
  let limit=prev.limit,target=prev.target,peakStress=prev.peakStress;
  let base,high;
  for(let k=0;k<control.ppm.length;k++){
    base=control.coefficient[k]*prev.base+control.ppm[k];
    high=control.coefficient[k]*prev.high+control.stress[k];
    // Residual reserve and unmodelled load may reflect the same disturbance.
    // Screen against the worse case. Do not sum the two margins.
    const demand=Math.max(base+control.reserve[k],high);
    peakStress=Math.max(peakStress,demand);
    limit+=Math.max(0,demand-a.limitPpm-EPS)*control.time[k];
    target+=Math.max(0,demand-a.targetPpm-EPS)*control.time[k];
  }
  let thermal=prev.thermal,tempDelta=0,waterDelta=0;
  if(control.temp.length) {
    // The exact per-minute room deviation is separately re-evaluated after
    // the search. Inspect every minute in this block for the comfort term.
    for(let i=0;i<control.temp.length;i++){
      const slot=control.slots[i];
      const ref=climateAt(climate,slot.m+slot.dt);
      tempDelta=control.coefficient[i]*prev.tempDelta+control.temp[i];
      waterDelta=control.coefficient[i]*prev.waterDelta+control.water[i];
      const tempC=ref.temp+tempDelta;
      const rh=climate.system==="mixed"?ref.rh:relativeHumidity(tempC,ref.w+waterDelta);
      const weight=slot.n>0?1:0.1;
      thermal+=weight*slot.dt*comfortCost(climate,ref,tempC,rh);
    }
  }
  const move=prev.q===null ? 0:Math.abs(control.q-prev.q)/a.maxLps;
  return {base,high,peakStress,limit,target,thermal,tempDelta,waterDelta,
    shortfall:prev.shortfall+Math.max(0,control.floor-control.q-EPS),
    q:control.q,travel:prev.travel+move,cost:prev.cost+control.cost+0.012*move,
    prev,control};
}

// The five leading components only increase when another interval is
// appended. A prefix already worse in lexicographic order can never win.
// Do not compare terminal flow here. It can decrease later in the sequence.
function dominated(prefix,best) {
  return (prefix.shortfall-best.shortfall || prefix.limit-best.limit ||
    prefix.target-best.target || prefix.thermal-best.thermal ||
    prefix.cost-best.cost || prefix.travel-best.travel)>0;
}

function shortlist(candidates) {
  if (candidates.length<=maximumStates) return candidates;
  // Preserve a path that pre-ventilates for future arrivals, even if its
  // immediate energy score is poor. Keep diversity in CO₂ and actuator state.
  candidates.sort(compare);
  const best=[],seen=new Set();
  let coldest=candidates[0];
  for(const c of candidates){
    if(c.high<coldest.high)coldest=c;
    if(best.length>=maximumStates-1)continue;
    const key=Math.round(c.base/1.5)+"|"+Math.round(c.high/2)+"|"+Math.round(c.q/10)+"|"+Math.round(c.tempDelta*10);
    if(!seen.has(key)){seen.add(key);best.push(c);}
  }
  if(!best.includes(coldest))best.push(coldest);
  return best;
}

export function searchVentilation({initial,initialHigh=initial,a,slots,climate,previous=null,issued=null}) {
  if(!slots.length)return null;
  // A prospective arrival estimate is a starting state. Its influence
  // decays with the actual trajectory instead of growing with the horizon.
  const high=Number.isFinite(initialHigh)?Math.max(initial,initialHigh):initial;
  let states=[{shortfall:0,base:initial,high,peakStress:high,limit:0,target:0,thermal:0,
    q:previous,travel:0,cost:0,tempDelta:0,waterDelta:0}];
  // The reviewed installation has no measured actuator position. Start the
  // shadow exercise at the assumed baseline and use the published span limit.
  const maxChange=a.maxLps*(Number.isFinite(a.maxFlowChangeFraction)?Math.min(1,Math.max(0,a.maxFlowChangeFraction)):0.1);
  const seed=states[0], blocks=[], matrices=[];
  for(let k=0;k<slots.length;k+=lane) {
    const block=slots.slice(k,k+lane);
    const requested=a.minPerAreaLps*a.floorAreaM2+a.minPerPersonLps*peak(block.map(s=>s.high+(s.added||0)));
    const floor=Math.min(a.maxLps,requested);
    const levels=new Set([floor,a.maxLps,Math.max(floor,a.existingLps)]);
    for(let i=1;i<20;i++){
      const v=a.maxLps*i/20;
      if(v>floor+EPS)levels.add(v);
    }
    // Include the block's continuous minimum plus a few small increments
    // for low-flow sites where a 5% actuator increment would be coarse.
    for(const v of [floor+2,floor+5,floor+10])if(v<a.maxLps)levels.add(v);
    const reserve=block.map(s=>s.reserve);
    const actions=[...levels].filter(q=>q<=a.maxLps).map(q=>action(q,block,a,climate,reserve,floor));
    const next=[];
    const boundaries=new Map(actions.map(c=>[c.q,c]));
    const optionAt=q=>{
      const key=Math.round(q*1e7)/1e7;
      if(!boundaries.has(key))boundaries.set(key,action(q,block,a,climate,reserve,floor));
      return boundaries.get(key);
    };
    matrices.push({optionAt,floor});
    for(const state of states) {
      const hi=state.q===null?a.maxLps:Math.min(a.maxLps,state.q+maxChange);
      const lo=state.q===null?floor:Math.min(hi,Math.max(floor,state.q-maxChange));
      for(const option of actions) {
        if(option.q>=lo-EPS && option.q<=hi+EPS)next.push(trial(state,option,a,climate));
      }
      // Include exact reachable bounds. If the new floor is unreachable,
      // use the fastest physically available correction and flag the gap.
      for(const q of new Set([lo,hi])){
        if(levels.has(q))continue;
        next.push(trial(state,optionAt(q),a,climate));
      }
    }
    states=shortlist(next);
    blocks.push({floor,requested});
  }
  let best=states.sort(compare)[0];
  // A short beam can prune a useful early action before a later meeting.
  // Explicitly challenge it with constant commands (including the actual
  // comparison baseline) and ramp-limited alternatives. No unverified
  // improvement is inferred from a cheaper but less feasible trajectory.
  function evaluate(demands) {
    let state=seed;
    for(let i=0;i<blocks.length;i++) {
      const cap=state.q===null?a.maxLps:Math.min(a.maxLps,state.q+maxChange);
      const floor=state.q===null?blocks[i].floor:Math.max(blocks[i].floor,state.q-maxChange);
      const q=Math.min(cap,Math.max(floor,demands[i]));
      state=trial(state,matrices[i].optionAt(q),a,climate);
    }
    if(compare(state,best)<0)best=state;
  }
  evaluate(blocks.map(()=>a.existingLps));
  for(let i=0;i<=20;i++)evaluate(blocks.map(()=>a.maxLps*i/20));
  if(issued?.length===blocks.length && issued.every(Number.isFinite))evaluate(issued);

  // Certify the incumbent against every admissible sequence on the regular
  // grid, including paths discarded by the beam because they temporarily
  // raise cost. At the site setting a 5% step gives at most five successors.
  // Larger ramp limits coarsen this verification grid, never the hard limits.
  // The beam and refinement can still improve upon this discrete certificate.
  const gridStep=Math.max(a.maxLps/20,maxChange/2);
  const grid=Array.from({length:Math.floor(a.maxLps/gridStep+1e-8)+1},(_,i)=>Math.min(a.maxLps,i*gridStep));
  const gridActions=matrices.map((matrix,i)=>grid
    .filter(q=>q+EPS>=blocks[i].requested).map(matrix.optionAt));
  let visited=0,complete=0,pruned=0;
  function verify(prefix,k) {
    for(const act of gridActions[k]) {
      if(prefix.q!==null&&Math.abs(act.q-prefix.q)>maxChange+EPS)continue;
      const next=trial(prefix,act,a,climate);
      visited++;
      if(k+1===blocks.length) {
        complete++;
        if(compare(next,best)<0)best=next;
      } else if(!dominated(next,best))verify(next,k+1);
      else pruned++;
    }
  }
  verify(seed,0);
  const verification={gridStep,visited,complete,pruned};
  // Refine around the selected schedule in decreasing increments. A move
  // propagates only as far as necessary to respect the specified rate.
  for(const step of [a.maxLps/20,a.maxLps/60,a.maxLps/240]) {
    for(let j=blocks.length-1;j>=0;j--) {
      const path=[];
      for(let u=best;u.prev;u=u.prev)path.unshift(u.q);
      for(const sign of [-1,1])evaluate(path.map((q,i)=>i===j?q+sign*step:q));
    }
  }
  let at=best;
  for(let k=blocks.length-1;k>=0;k--){
    Object.assign(blocks[k],{q:at.q,ppm:at.base,high:at.high});
    at=at.prev;
  }
  return {blocks,maxChange,previous,verification,shortfall:best.shortfall,peakStress:best.peakStress,marginExceeded:best.peakStress>a.targetPpm+EPS,limitExceeded:best.peakStress>a.limitPpm+EPS,
    insufficient:blocks.some(b=>b.requested>a.maxLps+EPS),cost:best.cost,travel:best.travel};
}

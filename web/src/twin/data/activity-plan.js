// ZB202 meeting trade-offs. Reuse the live planner's issued arrival, dispatch
// grid, physics and site limits. This is a shadow test, with no device writes.
import { stepCo2 } from "../../../../scripts/strategy/co2-model.mjs";
import { outsideModel } from "../../../../scripts/forecast/grid.mjs";
import { SITE } from "../config/site.js";
import { arrivalCeiling, durations, peopleMax } from "./meeting-plan.js";
import { rooms } from "./robust-dispatch.js";

const eps = 1e-6;
const spreads = [5, 10, 20];
const finite = Number.isFinite;
const difference = (x,y) => Math.abs(x-y)<1e-9 ? 0 : x-y;
const factors = spread => [1 - spread/100, 1, 1 + spread/100];
const realized = (q, factor, a) => Math.min(q * factor, a.maxLps);
const ppmOk = value => !outsideModel("co2", value);
const cfg = (a, volumeM3) => ({co2:a, room:{volumeM3}});

// Inputs here are already freshness-checked, one per live device. Keep the
// current disagreement separate from the concentration at a future arrival.
function sensorCheck(readings) {
  if (!Array.isArray(readings) || readings.length > SITE.envSensors.length) return null;
  const data = readings.filter(ppmOk).sort((x,y) => x-y);
  const count = data.length;
  if (count < 3) return null;
  const middle = values => (values[Math.floor((values.length-1)/2)] + values[Math.floor(values.length/2)])/2;
  const leaveOneOut = data.map((_, i) => middle(data.filter((_, j) => j !== i)));
  return {count, median:middle(data), low:Math.min(...leaveOneOut), high:Math.max(...leaveOneOut)};
}

// A 10-minute hold (or the 5-minute final hold) has constant occupancy
// and flow. Its exact concentration is monotone in time, so both endpoints
// bound every minute. It is increasing in the starting concentration for
// every sequence. During search only the highest supported arrival is needed.
// Keep all 9 flow × volume paths; do not assume the smallest volume or the
// lowest flow is always worst, e.g. a start below ambient or falling CO₂.
function levels(ctx, minutes) {
  const {a, people, step, spread, floor} = ctx;
  const span = step ? 12 : 0;
  const set = [];
  for (let k=-span; k<=span; k++) {
    const raw = a.existingLps + k*step;
    if (raw < -eps || raw > a.maxLps+eps) continue;
    const q = Math.max(0, Math.min(raw, a.maxLps));
    if (q * (1-spread/100) + eps < floor) continue;
    const gain = [], offset = [];
    for (const factor of factors(spread)) {
      const flow = realized(q, factor, a);
      for (const v of rooms) {
        gain.push(flow <= 1e-9 ? 1 : Math.exp(-.06*flow*minutes/v));
        offset.push(stepCo2(0, people, flow, 60*minutes, cfg(a,v)));
      }
    }
    set.push({k,q,gain,offset,volume:q*.06*minutes});
  }
  return set;
}

// Same 10-minute dispatch lattice and ramp as robustDispatch. Here the
// occupied-period nominal air budget and the stressed minimum are hard
// constraints. Among target-feasible schedules prefer less air, then less
// movement. If none qualify, retain the lowest peak for comparison only.
function search(ctx, duration) {
  const {a, budget, starts, target, step} = ctx;
  const blocks = Math.ceil(duration/10);
  const initial = Math.max(...starts);
  const stack = Array.from({length:blocks+1}, () => new Float64Array(3*rooms.length));
  stack[0].fill(initial);
  const schedule = [];
  let best = null, count = 0;
  function walk(i, k, q, used, travel, peak) {
    const actions = i === blocks-1 && duration%10 ? ctx.half : ctx.full;
    const prev = stack[i], next = stack[i+1];
    for (const act of actions) {
      const move = Math.abs(act.q-q);
      const volume = used+act.volume;
      if (Math.abs(act.k-k)>2 || move>2*step+eps || volume>budget+eps) continue;
      schedule[i] = act.q;
      let worst = peak;
      for (let j=0; j<prev.length; j++) {
        next[j] = prev[j]*act.gain[j]+act.offset[j];
        worst = Math.max(worst,next[j]);
      }
      const motion = travel + move;
      if (i+1<blocks) {
        walk(i+1,act.k,act.q,volume,motion,worst);
        continue;
      }
      count++;
      const miss = worst>target+eps ? worst-target : 0;
      if (!best || (difference(miss,best.miss) || difference(volume,best.volume) ||
          difference(motion,best.motion) || difference(worst,best.worst))<0)
        best = {miss,volume,motion,worst,plan:schedule.slice()};
    }
  }
  walk(0,0,a.existingLps,0,0,initial);
  if (!best) return null;
  const flow = Array.from({length:duration}, (_,i) => best.plan[Math.floor(i/10)]);
  return describe(ctx,flow,count);
}

function status(ctx, worst, floorMet) {
  return !floorMet ? "floor" : worst>ctx.limit+eps ? "over" : worst>ctx.target+eps ? "limit" : "target";
}

// Freeze the selected commands while widening or narrowing the uncertainty.
// Recheck the same group at every supported arrival, with one persistent
// multiplicative delivery error per scenario, capped at the plant maximum.
function stressTest(ctx, flow, spread) {
  const {a, people, starts, floor} = ctx;
  let worst = Math.max(...starts), floorMet = true;
  for (const factor of factors(spread)) {
    for (const v of rooms) {
      const config = cfg(a,v);
      let ppm = Math.max(...starts);
      // External comparison policies can vary within a ten-minute block.
      for (const requested of flow) {
        const q = realized(requested,factor,a);
        if (q+eps<floor) floorMet = false;
        ppm = stepCo2(ppm,people,q,60,config);
        worst = Math.max(worst,ppm);
      }
    }
  }
  return {spread,worst,status:status(ctx,worst,floorMet)};
}

// One-factor sweeps around the chosen arrival and nominal commands. Varying
// flow or arrival keeps the same max-over-volumes rule for all points. The
// volume sweep instead compares each room's nominal peak. Crossings are
// scenario sensitivities to the CO₂ target, never probabilities or diagnoses.
function axesFor(ctx, replay) {
  const nominal = replay.filter(x => x.factor===1);
  const selected = replay.filter(x => x.initial===ctx.p.initial);
  const maxPeak = rows => Math.max(...rows.map(r => r.peak));
  function axis(key,values) {
    const low = Math.min(...values), high = Math.max(...values);
    return {key,low,high,cross:low<=ctx.target+eps && high>ctx.target+eps};
  }
  return [
    axis("flow", factors(ctx.spread).map(f => maxPeak(selected.filter(x=>x.factor===f)))),
    axis("volume", selected.filter(x=>x.factor===1).map(x=>x.peak)),
    axis("arrival", ctx.starts.map(ppm => maxPeak(nominal.filter(x=>x.initial===ppm)))),
  ].sort((x,y) => Number(y.cross)-Number(x.cross) || (y.high-y.low)-(x.high-x.low));
}

// Replay the winning schedule at one-minute resolution to expose an
// auditable counterexample and curves for the existing twin chart.
function describe(ctx,flow,count) {
  const {a,p,starts,spread,people,target,floor} = ctx;
  const duration = flow.length;
  const times = Array.from({length:duration+1}, (_,i) => p.start+i*60000);
  const envelope = times.map(t => ({t,ppm:0}));
  const paths = [], replay = [];
  let ceiling = target, passes = 0, floorMet = true, witness = null;
  for (const factor of factors(spread)) {
    const actual = flow.map(q=>realized(q,factor,a));
    const ok = actual.every(q=>q+eps>=floor);
    if (!ok) floorMet = false;
    ceiling = Math.min(ceiling,arrivalCeiling(actual,people,a,target));
    for (const initial of starts) for (const volumeM3 of rooms) {
      const config = cfg(a,volumeM3);
      const selected = factor===1 && initial===p.initial;
      const points = [];
      let ppm = initial, peak = initial;
      for (let minute=0; minute<=duration; minute++) {
        if (minute) ppm = stepCo2(ppm,people,actual[minute-1],60,config);
        if (selected) points.push({t:times[minute],ppm});
        if (ppm>envelope[minute].ppm) envelope[minute].ppm = ppm;
        if (!witness || ppm>witness.ppm)
          witness = {initial,volumeM3,factor,minute,ppm};
        peak = Math.max(peak,ppm);
      }
      if (selected) paths.push({volumeM3,peak,points});
      if (ok && peak<=target+eps) passes++;
      replay.push({initial,volumeM3,factor,peak,floorMet:ok});
    }
  }
  const worst = witness.ppm;
  const moves = flow.map((q,i)=>Math.abs(q-(i ? flow[i-1] : a.existingLps)));
  const volume = flow.reduce((sum,q)=>sum+q,0)*.06;
  const maxJump = Math.max(...moves);
  return {
    duration,asyncMinutes:p.duration-duration,flow,count,volume,
    peak:Math.max(...paths.map(r=>r.peak)),worst,margin:target-worst,
    ceiling:floorMet && ceiling>=a.outdoorPpm ? ceiling : null,
    floorMet,status:status(ctx,worst,floorMet),passes,total:replay.length,
    travel:moves.reduce((sum,m)=>sum+m,0),maxJump,
    rampMet:maxJump<=2*ctx.step+eps,budgetMet:volume<=ctx.budget+eps,
    tests:spreads.map(s=>stressTest(ctx,flow,s)),axes:axesFor(ctx,replay),
    paths,envelope,witness,replay,
  };
}

// win is a validated meetingWindow, p its planMeeting result. Revalidate
// their common basis because the live site can refresh between renders.
function context(win,p,settings) {
  if (!settings || typeof settings!=="object" || Array.isArray(settings)) return null;
  const {flex=0, spread=10} = settings;
  const a = win?.a, r = p?.r;
  if (!a || !r?.grid || !Array.isArray(win.starts) || !durations.includes(p.duration) ||
      !Number.isInteger(p.people) || p.people<1 || p.people>peopleMax ||
      ![0,15,30].includes(flex) || !spreads.includes(spread) ||
      !Number.isSafeInteger(p.start) || !finite(win.issue) || !(p.start>win.issue) ||
      p.end!==p.start+p.duration*60000 || !(p.end<=win.stop) ||
      ![a.existingLps,a.maxLps,a.outdoorPpm,a.generationLpsPerPerson,a.floorAreaM2,a.targetPpm,a.limitPpm]
        .every(v=>finite(v)&&v>0) ||
      ![a.minPerAreaLps,a.minPerPersonLps,a.maxFlowChangeFraction].every(v=>finite(v)&&v>=0) ||
      a.maxFlowChangeFraction>1 || a.existingLps>a.maxLps || a.targetPpm>=a.limitPpm ||
      r.grid.step!==a.maxLps*a.maxFlowChangeFraction/2 ||
      r.target!==a.targetPpm || r.limit!==a.limitPpm || r.baseline!==a.existingLps ||
      !Array.isArray(r.current?.flow) || r.current.flow.length!==p.duration ||
      Array.from(r.current.flow).some(q=>q!==a.existingLps)) return null;
  const slot = win.starts.find(s=>s?.t===p.start);
  if (!slot || !["forecast","restart"].includes(slot.source) || !ppmOk(slot.ppm) || !ppmOk(p.initial) ||
      [slot.alternative,slot.upper].some(v=>v!==null && !ppmOk(v)) ||
      ["source","t","ppm","alternative","upper"].some(k=>slot[k]!==p.slot?.[k]) ||
      p.initial!==(p.high ? slot.upper : p.alternative ? slot.alternative : slot.ppm)) return null;
  const starts = [...new Set([slot.ppm,slot.alternative,slot.upper].filter(ppmOk))];
  const budget = a.existingLps*p.duration*.06;
  const floor = a.minPerAreaLps*a.floorAreaM2 + a.minPerPersonLps*p.people;
  const {target,limit} = r;
  return {a,p,people:p.people,step:r.grid.step,spread,flex,starts,target,limit,budget,floor};
}

// Compare a complete minute-by-minute command series from another policy.
// Keep budget and actuator ramp failures visible, without clipping commands,
// optimising again, or confusing them with the CO₂/floor status.
export function evaluateActivityFlow(win,p,settings,flow) {
  const ctx = context(win,p,settings);
  if (!ctx || !Array.isArray(flow) || !durations.includes(flow.length) ||
      flow.length>p.duration || p.duration-flow.length>ctx.flex ||
      Array.from(flow).some(q=>!finite(q) || q<0 || q>ctx.a.maxLps)) return null;
  return describe(ctx,flow.slice(),1);
}

export function planActivity(win,p,settings={}) {
  const ctx = context(win,p,settings);
  if (!ctx) return null;
  const {budget,flex,spread,target,limit} = ctx;
  ctx.full = levels(ctx,10);
  ctx.half = levels(ctx,5);
  const baseline = describe(ctx,p.r.current.flow.slice(),1);
  const options = durations.filter(d=>d<=p.duration && p.duration-d<=flex)
    .reverse().map(d=>search(ctx,d)).filter(Boolean);
  const best = options.find(x=>x.status==="target")??null;
  const priority = baseline.axes.find(axis=>axis.cross)?.key??null;
  return {budget,flex,spread,target,limit,baseline,options,best,priority,sensors:sensorCheck(settings.readings)};
}

// On-demand comparison of *other* starts in the live AHU window. No remote
// queries, calendar changes or writes to the active meeting are performed.
import { parseTime } from "../../../../scripts/forecast/grid.mjs";
import { demoForecast } from "../../../../scripts/forecast/trust.mjs";
import { SITE } from "../config/site.js";
import { durations, peopleMax, outlook } from "./meeting-plan.js";
import { planActivity } from "./activity-plan.js";
import { activityClimate } from "./activity-policies.js";

const minute = 60000;
const stamp = t => Number.isSafeInteger(t) && t>0;
const fresh = (t,now) => stamp(t) && t<=now && now-t<=SITE.aiStaleAfterMs;
const demo = value => demoForecast(value) || value?.source==="demo";
const climateRank = row => row.climate.outside===false ? 0 : row.climate.outside===true ? 2 : 1;
const rank = requested => (x,y) => y.duration-x.duration || climateRank(x)-climateRank(y) ||
  x.volume-y.volume || y.margin-x.margin || Math.abs(x.start-requested)-Math.abs(y.start-requested) ||
  x.start-y.start;
const yieldThread = () => globalThis.scheduler?.yield
  ? globalThis.scheduler.yield() : new Promise(resolve=>setTimeout(resolve,0));

// Preserve meetingWindow's arrival contract, including the optional second
// estimate at restart. Never switch the original selected high estimate into
// an unrelated time or silently drop a supported upper bound during a refresh.
function supported(win,slot,fc,now) {
  if (!slot || demo(slot) || !stamp(slot.t) || slot.t<=now || slot.t<win.start ||
      (slot.t-win.start)%(30*minute) || slot.t+30*minute>win.stop) return false;
  const restart = slot.source==="restart";
  if (restart && (!win.off || slot.t!==win.start || slot.t-win.issue>80*60*minute)) return false;
  const c = outlook(fc?.targets?.co2,slot.t,win.forecast,now,"co2");
  if (!restart && (slot.source!=="forecast" || !c || c.value!==slot.ppm)) return false;
  const alt = restart && c && Math.abs(c.value-slot.ppm)>.05 ? c.value : null;
  const upper = c?.upper>slot.ppm ? c.upper : null;
  return slot.alternative===alt && slot.upper===upper;
}

// A busy interval occupies [start,end); a back-to-back booking is allowed.
// Missing or unparseable calendar evidence cannot establish availability.
// Retain only timestamps so no booking title can enter the result.
function intervals(meetings) {
  if (!Array.isArray(meetings)) return null;
  const busy = [];
  for (const m of meetings) {
    const start = parseTime(m?.start), end = parseTime(m?.end);
    if (!(end>start)) return null;
    busy.push({start,end});
  }
  return busy;
}

export async function activityTimes(win,p,settings) {
  const {flex=0,spread=10,fc,meetings,now,signal} = settings??{};
  signal?.throwIfAborted();
  const result = {options:[],checked:0,conflicts:0,invalid:0};
  const busy = intervals(meetings);
  const selected = Array.isArray(win?.starts) && win.starts.find(s=>s?.t===p?.start);
  if (!busy || !win?.a || !Array.isArray(win.starts) || !win.starts.length || win.starts.length>48 ||
      win.replay || win.connected===false || (win.kind!==undefined && win.kind!=="live") ||
      !stamp(now) || !fresh(win.issue,now) || !stamp(win.start) || !stamp(win.stop) ||
      !(win.stop>win.start) || win.stop-win.start>24*60*minute ||
      !p?.r?.grid || !Array.isArray(p.r.current?.flow) || !durations.includes(p.duration) ||
      !Number.isInteger(p.people) || p.people<1 || p.people>peopleMax ||
      ![0,15,30].includes(flex) || ![5,10,20].includes(spread) ||
      !stamp(p.start) || p.start<=now || p.end!==p.start+p.duration*minute || p.end>win.stop ||
      [win,win.a,p,fc,fc?.targets?.co2,fc?.targets?.temperature,fc?.targets?.humidity].some(demo) ||
      (win.forecast!==null && (!fresh(win.forecast,now) || parseTime(fc?.generatedAt)!==win.forecast)) ||
      new Set(win.starts.map(s=>s?.t)).size!==win.starts.length ||
      !supported(win,selected,fc,now) ||
      ["t","source","ppm","upper","alternative"].some(k=>selected[k]!==p.slot?.[k]) ||
      p.initial!==(p.high ? selected.upper : p.alternative ? selected.alternative : selected.ppm))
    return {...result,invalid:1};

  // Only the dispatch grid step and the constant reference commands depend
  // solely on the site assumptions and the requested duration. Reuse those
  // values; every future curve and constrained optimum is computed anew.
  // This avoids rebuilding the unrelated spare-seat and expert schedules.
  const {target,limit,baseline,grid,current} = p.r;
  const r = {target,limit,baseline,grid:{step:grid.step},current:{flow:current.flow.slice()}};
  const {duration,people,start:requested} = p;
  const length = duration*minute;
  let lastYield = -Infinity;
  for (const slot of win.starts) {
    signal?.throwIfAborted();
    if (slot?.t===requested || slot?.t+length>win.stop) continue;
    if (!supported(win,slot,fc,now)) { result.invalid++; continue; }
    const start = slot.t, end = start+length;
    // Screen the ENTIRE requested duration even when pre-reading is allowed.
    if (slot.busy || slot.available===false || busy.some(m=>m.start<end && m.end>start)) {
      result.conflicts++;
      continue;
    }
    if (performance.now()-lastYield>=6) {
      await yieldThread();
      signal?.throwIfAborted();
      lastYield = performance.now();
    }
    const trial = {r,slot,start,end,duration,people,initial:slot.ppm,high:false,alternative:false};
    const comparison = planActivity(win,trial,{flex,spread});
    if (!comparison) { result.invalid++; continue; }
    result.checked++;
    const best = comparison.best;
    if (!best || !best.budgetMet || !best.rampMet || !best.floorMet || best.status!=="target" ||
        best.passes!==best.total || !Number.isFinite(best.worst)) continue;
    const climate = activityClimate(win,trial,best.duration,fc,null,now);
    result.options.push({start,duration:best.duration,volume:best.volume,worst:best.worst,
      margin:best.margin,climate});
  }
  result.options.sort(rank(requested));
  return result;
}

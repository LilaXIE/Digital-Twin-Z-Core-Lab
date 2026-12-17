// Freeze only the quantities needed to replay a prospective ZB202 CO₂ test.
// No calendar data, sensor IDs, prompts or connection string enter the journal.
import { parseTime, SLOT_MS } from "../../../../scripts/forecast/grid.mjs";
import { measured, checkIssue, demoForecast } from "../../../../scripts/forecast/trust.mjs";
import { stepCo2 } from "../../../../scripts/strategy/co2-model.mjs";
import { SITE } from "../config/site.js";
import { rooms } from "./robust-dispatch.js";

const minute = 60000;
const stamp = t => Number.isSafeInteger(t) && t > 0 && t <= 8640000000000000;
const positive = v => Number.isFinite(v) && v > 0 && v <= 1e6;
const fresh = (t, now) => stamp(t) && t <= now && now-t <= SITE.aiStaleAfterMs;
const answers = ["unknown","yes","no"];
const methods = ["fixed","planned","feedback","hybrid","optimized"];
export const recordLimit = 24;

function plan(input, saved) {
  if (!input || !stamp(saved)) return null;
  const { start, end, people, target, peak, initial, source, issue, requestedMinutes, uncertainty, flow, method } = input;
  const forecast = input.forecast ?? null;
  const { outdoorPpm, generationLpsPerPerson } = input.a || {};
  const limit = input.limit ?? null, worst = input.worst ?? null;
  const minutes = (end-start)/minute;
  if (!stamp(start) || start <= saved || !stamp(end) || start % minute ||
      ![30,45,60].includes(requestedMinutes) || ![30,45,60].includes(minutes) || minutes > requestedMinutes ||
      !Number.isInteger(people) || people < 1 || people > 10 ||
      !methods.includes(method) || ![.05,.1,.2].includes(uncertainty) || !["restart","forecast","high"].includes(source) ||
      !fresh(issue,saved) || ((forecast !== null || source !== "restart") && !fresh(forecast,saved)) ||
      (source === "restart" ? start-issue > 80*60*minute : start-forecast > 24*60*minute) ||
      ![target,peak,initial,outdoorPpm,generationLpsPerPerson].every(positive) ||
      (limit !== null && !(positive(limit) && limit > target)) || (worst !== null && !positive(worst)) ||
      !Array.isArray(flow) || flow.length !== minutes ||
      !Array.from(flow).every(q => q === 0 || positive(q))) return null;
  return {start,end,people,initial,target,limit,peak,worst,source,issue,forecast,requestedMinutes,method,
    uncertainty,flow:[...flow],a:{outdoorPpm,generationLpsPerPerson}};
}

export function freezeActivity(input, dataset, now = Date.now()) {
  if (dataset?.kind !== "live" || !dataset.connection?.connected || dataset.replay ||
      dataset.recommendation?.demo || parseTime(dataset.recommendation?.generatedAt) !== input?.issue) return null;
  const p = plan(input,now);
  if (!p || (p.forecast !== null && (parseTime(dataset.forecast?.generatedAt) !== p.forecast ||
      demoForecast(dataset.forecast)))) return null;
  return {saved:now,plan:p,attendance:"unknown",air:"unknown",evidence:null};
}

export function attestActivity(row, field, value, now = Date.now()) {
  if (!["attendance","air"].includes(field) || !answers.includes(value) || !stamp(now) || now < row.plan.end) return row;
  return {...row,[field]:value};
}

// Use only complete windows fully inside the occupied period. A 45-minute
// meeting never inherits readings from its next five minutes.
function slots(p, step) {
  const ends = [], width = step * minute;
  for (let t = Math.ceil(p.start/width)*width + width; t <= p.end; t += width) ends.push(t);
  return ends;
}

function historySeries(packet, now) {
  const {issued,error} = checkIssue(packet,now);
  const entry = packet?.targets?.co2;
  if (error || issued > now || entry?.unit !== "ppm") return null;
  // This field is the service's measured consensus, never points/track.
  const values = measured(entry,"co2",issued);
  return {step:SLOT_MS/minute,through:issued,read:t=>positive(values.get(t)) ? values.get(t) : null};
}

function roomSeries(packet, now) {
  if (packet?.type !== "room-history" || packet.demo || packet.kind === "demo" || packet.error ||
      (packet.aggregation != null && packet.aggregation !== "mean") || packet.kind === "sampled") return null;
  const {start,stop,stepMinutes:step,completedThrough:through} = packet;
  const width = step*minute;
  if (![5,10,20].includes(step) || !stamp(start) || !stamp(stop) || !stamp(through) ||
      start >= through || through > stop || stop > now+width || through % width || start % width ||
      stop % width || !fresh(through,now)) return null;
  const sensors = SITE.envSensors.map(id=>{
    const map = new Map(), readings = packet.sensors?.[id]?.co2;
    if (Array.isArray(readings)) for (const pair of readings) {
      if (!Array.isArray(pair)) continue;
      const [t,v] = pair;
      if (!stamp(t) || t % width || t-width < start || t > through) continue;
      map.set(t, positive(v) && (!map.has(t) || map.get(t) === v) ? v : null);
    }
    return map;
  });
  return {step,through,read(t) {
    const a = sensors.map(s=>s.get(t)).filter(positive).sort((a,b)=>a-b);
    // Do not substitute one desk for the whole room.
    return a.length >= 3 ? (a[Math.floor(a.length/2)]+a[Math.ceil(a.length/2)-1])/2 : null;
  }};
}

function covered(evidence) {
  return evidence ? evidence.step*evidence.values.filter(positive).length : 0;
}

export function collectActivity(row, dataset, now = Date.now()) {
  const p = row.plan;
  if (!stamp(now) || now < p.end || dataset?.kind !== "live" || dataset.replay || !dataset.connection?.connected ||
      covered(row.evidence) >= p.flow.length) return row;
  // Never mix distinct aggregations or backfill a gap with a neighbouring
  // window. Keep the first packet at equal coverage, even after reconnect.
  let evidence = row.evidence;
  for (const [kind,series] of [["forecast",historySeries(dataset.forecast,now)],
    ["room", !dataset.roomHistoryError && !dataset.roomHistoryLoading && roomSeries(dataset.roomHistory,now)]]) {
    if (!series || series.through < p.end) continue;
    const {step,through} = series;
    const candidate = {kind,step,through,received:now,values:slots(p,step).map(series.read)};
    if (covered(candidate)>covered(evidence)) evidence = candidate;
  }
  return evidence === row.evidence ? row : {...row,evidence};
}

// The frozen peak is a minute maximum. Compare the measured aggregates to
// predictions averaged over those same windows, not to that maximum. Integrate
// the exponential within each minute; handle the zero-flow linear limit.
function means(p, volumeM3) {
  let c = p.initial;
  return p.flow.map(q=>{
    const start = c;
    c = stepCo2(c,p.people,q,60,{room:{volumeM3},co2:p.a});
    const k = .06*q/volumeM3;
    const factor = k < 1e-5 ? .5 + k/12 : -1/Math.expm1(-k) - 1/k;
    return start+(c-start)*factor;
  });
}

export function activityReview(row, now = Date.now()) {
  const p = row.plan, e = row.evidence;
  const step = e?.step ?? SLOT_MS/minute;
  const traces = rooms.map(v=>means(p,v));
  const points = slots(p,step).map((t,i)=>{
    const index = (t-p.start)/minute;
    const values = traces.map(series=>series.slice(index-step,index).reduce((a,b)=>a+b,0)/step);
    return {t,low:Math.min(...values),high:Math.max(...values),actual:e?.values[i]??null};
  });
  const observed = points.filter(pt=>positive(pt.actual));
  const outside = observed.filter(pt=>pt.actual>p.target).length;
  const full = covered(e) === p.flow.length;
  const matched = row.attendance === "yes" && row.air === "yes";
  const state = now < p.start ? "pending" : now < p.end ? "running" :
    !observed.length ? "missing" : !full ? "partial" : !matched ? "unchecked" : "paired";
  // Distance to the nearest model envelope edge, not error against a
  // centreline. Never score a different activity or an incomplete period.
  let deviation = null;
  if (state === "paired") for (const {t,low,high,actual} of observed) {
    const delta = actual - Math.min(high,Math.max(low,actual));
    if (delta && Math.abs(delta)>Math.abs(deviation?.delta ?? 0)) deviation={t,delta};
  }
  return {points,step,state,outside,full,matched,deviation,minutes:covered(e),
    actualMax:observed.length ? Math.max(...observed.map(pt=>pt.actual)) : null};
}

// Reconstruct an allowlisted row on load. Corruption fails closed, so a save
// cannot silently overwrite an unreadable journal.
function restore(r) {
  const p = plan(r?.plan,r?.saved);
  if (!p || !answers.includes(r.attendance) || !answers.includes(r.air)) return null;
  const row = {saved:r.saved,plan:p,attendance:r.attendance,air:r.air,evidence:null};
  if (r.evidence === null) return row;
  const {kind,step,through,received,values} = r.evidence;
  if (!(kind === "forecast" ? step === 10 : kind === "room" && [5,10,20].includes(step)) ||
      !stamp(received) || !fresh(through,received) || through < p.end || !Array.isArray(values) ||
      values.length !== slots(p,step).length || !values.some(positive) ||
      !values.every(v=>v===null || positive(v))) return null;
  return {...row,evidence:{kind,step,through,received,values}};
}

export function readActivities(storage,key) {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return [];
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows) || rows.length > recordLimit) return null;
    const list = rows.map(restore);
    return list.every(Boolean) && new Set(list.map(r=>r.saved)).size===list.length ? list : null;
  } catch { return null; }
}

export function writeActivities(storage,key,rows) {
  try {
    if (rows.length>recordLimit || new Set(rows.map(r=>r.saved)).size!==rows.length ||
        JSON.stringify(rows.map(restore))!==JSON.stringify(rows)) return false;
    if (!rows.length) storage.removeItem(key);
    else storage.setItem(key,JSON.stringify(rows));
    return JSON.stringify(readActivities(storage,key)) === JSON.stringify(rows);
  } catch { return false; }
}

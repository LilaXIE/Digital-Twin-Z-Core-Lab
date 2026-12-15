// Replay only the input packets received before each paired issue. This is
// a control sensitivity study, not a meter or an archive of actual actions.
// Use a local private NDJSON of recommendation / forecast / outdoor-weather
// packets with numeric 'received' (Unix ms), one per line. No network access.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { linkedScenarios } from "../../web/src/twin/data/method-comparison.js";

const minute=60000;
const iso=t=>new Date(t).toISOString();
const num=x=>Number.isFinite(x)?Number(x.toFixed(6)):null;
const wrap=range=>range ? {low:num(range.low),high:num(range.high)}:null;
const fields=row=>({
  policy:row.method,minutes:num(row.duration),volumeM3:num(row.volume),firstLps:num(row.first),
  peakPpm:num(row.peak),stressPpm:num(row.stressPeak),belowFloorMinutes:num(row.minutesBelowMinimum),
  thermalRiskMinutes:num(row.comfort?.riskMinutes),holds:row.holds,
  direction:row.mixed.direction,
  mixedFixedMinusTrialKwh:wrap(row.mixed.nominal),
  mixedFixedMinusTrialBoundsKwh:wrap(row.mixed.range),
  dedicatedFixedMinusTrialKwh:num(row.dedicatedDelta)
});
const issued=p=>Date.parse(p.generatedAt);
const slot=t=>Math.floor(t/(10*minute));
export function replayObservations(observations){
  const input=observations.filter(p=>p && Number.isSafeInteger(p.received)&&p.received>0&&
    !p.demo && !p.simulated && p.source!=="demo").sort((a,b)=>a.received-b.received);
  const forecasts=new Map(),proposals=new Map(),weather=[];
  const used=new Set(),trials=[],excluded=[];
  for(const packet of input){
    if(packet.type==="outdoor-weather"){
      if(packet.source==="hko" && Date.parse(packet.receivedAt)<=packet.received)weather.push(packet);
      continue;
    }
    if(!["forecast","recommendation"].includes(packet.type))continue;
    const issue=issued(packet),key=slot(issue);
    if(!Number.isFinite(issue)||issue>packet.received||used.has(key))continue;
    const bucket=packet.type==="forecast"?forecasts:proposals;
    if(!bucket.has(key))bucket.set(key,packet);
    const fc=forecasts.get(key),rec=proposals.get(key);
    if(!rec||!fc)continue;
    used.add(key);
    const now=packet.received;
    const outdoor=weather.filter(w=>Date.parse(w.receivedAt)<=Math.min(issued(rec),issued(fc)))
      .sort((a,b)=>Date.parse(b.receivedAt)-Date.parse(a.receivedAt))[0];
    if(rec.status!=="ok" || Math.abs(issued(rec)-issued(fc))>2*minute || now-issued(rec)>15*minute){
      excluded.push({at:iso(issue),reason:"issue"});continue;
    }
    const rows=linkedScenarios({rec,fc,outdoor,now,valid:true,fresh:true,system:"mixed"});
    if(rows.length!==4||!rows.every(row=>row.mixed.available)){
      excluded.push({at:iso(issue),reason:"incomplete"});continue;
    }
    const {supply,weatherTime,plantCop}=rows[0].climate;
    trials.push({readAt:iso(now),proposalAt:iso(issued(rec)),forecastAt:iso(issued(fc)),weatherAt:iso(weatherTime),
      weatherC:outdoor.temperature,weatherRH:outdoor.humidity,initialPpm:rec.co2.current,
      reportedPm25:rows[0].climate.pm25,supply,plantCop,
      existingLps:rec.assumptions.existingLps,
      proposedPpmLimit:rec.assumptions.limitPpm,
      rows:rows.map(fields)});
  }
  return {mode:"overlapping_simulation_only",site:"ZB202",trials,excluded};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const path=process.argv[2];
  if(!path)throw new Error("Usage: node scripts/strategy/review-shadow-log.mjs <private-observations.ndjson>");
  const input=readFileSync(path,"utf8").split(/\r?\n/).filter(Boolean).map(row=>JSON.parse(row));
  console.log(JSON.stringify(replayObservations(input),null,2));
}

// Shadow scenarios share the occupancy path and the physical CO₂ transition used by the bridge.
import { impliedOccupancy, stepWithArrival } from "../../../../scripts/strategy/co2-model.mjs";

import { mixedAirReview, mixedAirRates } from "./mixed-air.js";
import { searchVentilation } from "./ventilation-search.js";
import { climateInputs, evaluateComfort, sameForecastCycle, supported } from "./policy-climate.js";

const minute = 60000;
const finite = Number.isFinite;

// Evaluate only the running interval. Infiltration outside AHU hours is not supplied outdoor air.
export function ventilationScenarios(rec, evidence = {}, extraPeople = 0) {
  if (!finite(extraPeople) || extraPeople < 0) return [];
  const a = rec?.assumptions;
  const start = Date.parse(rec?.generatedAt);
  const stop = Date.parse(rec?.ahu?.nextStop);
  if (rec?.ahu?.nextStop != null && !finite(stop)) return [];
  const duration = Math.min(60, rec?.horizonMinutes, finite(stop) ? (stop - start) / minute : Infinity);
  if (!a || rec.ahu?.running !== true || !(duration > 0) || !finite(start)) return [];
  const inputs = [
    rec.co2?.current,
    a.volumeM3,
    a.generationLpsPerPerson,
    a.outdoorPpm,
    a.limitPpm,
    a.targetPpm,
    a.maxLps,
    a.existingLps,
    a.minPerPersonLps,
    a.minPerAreaLps,
    a.floorAreaM2,
  ];
  if (!inputs.every((x) => finite(x) && x >= 0) || !a.volumeM3 || !a.maxLps || !a.generationLpsPerPerson || !a.outdoorPpm || a.limitPpm <= a.targetPpm)
    return [];
  if (!finite(duration) || a.existingLps>a.maxLps || extraPeople>100 ||
      !Array.isArray(rec.occupancy?.forecast) || rec.co2.current<=0) return [];
  const occupants = rec.occupancy.forecast.map((p) => ({ t: Date.parse(p?.t), n:p?.n }));
  if (
    !occupants.length ||
    occupants[0].t > start ||
    occupants.at(-1).t < start + duration * minute ||
    !occupants.every((p, i) => finite(p.t) && finite(p.n) && p.n >= 0 && (!i || p.t > occupants[i - 1].t))
  )
    return [];
  const config = { room: { volumeM3: a.volumeM3 }, co2: a };
  const plan = (Array.isArray(rec.airflow?.plan)?rec.airflow.plan:[]).map((p) => ({ t: Date.parse(p?.t), lps:p?.lps }));
  const hasPlan =
    plan.length &&
    plan[0].t === start &&
    plan.every(
      (p, i) =>
        finite(p.t) && finite(p.lps) && p.lps >= 0 && p.lps <= a.maxLps && Number.isInteger((p.t-start)/minute) && (!i || plan[i - 1].t < p.t),
    ) && (a.optimizer!=="dp" || Array.from({length:Math.ceil(duration/10)},(_,i) =>
      plan[i]?.t===start+i*10*minute).every(Boolean));
  const at = (seq, t) => seq.findLast((p) => p.t <= t);
  // Inputs common to every policy. An arrival is a change in equivalent CO₂
  // load, not an observation or a forecast of actual future attendance.
  const climate=evidence.climate;
  const baseline60=rec.co2?.at60?.baseline;
  const margin=finite(evidence.upper)&&finite(baseline60)?Math.max(0,evidence.upper-baseline60):0;
  const loadGap=!rec.occupancy.measured&&finite(evidence.load)?Math.max(0,evidence.load-at(occupants,start).n):0;
  const arrival=finite(evidence.arrival)?Math.max(0,evidence.arrival):0;
  // An occupied seat is positive evidence of at least one person. An empty
  // seat cannot prove an empty room. Test persistence of that lower bound
  // separately from the central load estimate. Do not add it to the same
  // occupants inferred through CO₂. A later live count cannot backfill data.
  const seats=rec.occupancy.measured&&finite(rec.occupancy.current)&&rec.occupancy.current>0?rec.occupancy.current:0;
  const liveSeats=Number.isInteger(evidence.seats)&&evidence.seats>=0?evidence.seats:0;
  const since=Math.max(0,Math.ceil(((evidence.seatTime??start)-start)/minute));
  const seatFloor=m=>Math.max(seats,m>=since?liveSeats:0);
  const conflict=seats>=at(occupants,start).n+1 ||
    (liveSeats>0&&since<duration&&liveSeats>=at(occupants,start+since*minute).n+1);
  const slots=Array.from({length:Math.ceil(duration)},(_,m)=>{
    const n=at(occupants,start+m*minute).n+(m>=arrival?extraPeople:0);
    const dt=Math.min(1,duration-m);
    const retained=seatFloor(m)+(m>=arrival?extraPeople:0);
    const change=arrival>m&&arrival<m+dt&&extraPeople ? {added:extraPeople,delaySeconds:(arrival-m)*60} : {};
    return {m,n,dt,high:Math.max(retained,n+loadGap*Math.max(0,1-m/30)),reserve:margin*(m+dt)/60,...change};
  });
  const minimum = (n) => Math.min(a.maxLps, a.minPerAreaLps*a.floorAreaM2+a.minPerPersonLps*n);
  function run(method, flow) {
    let ppm=rec.co2.current,high=ppm,peak=ppm,stressPeak=ppm,stress=ppm,first,volume=0,above=0,
      minutesBelowMinimum=0,travel=0,q=0,firstLimit=ppm>a.limitPpm ? start : null;
    const path=[];
    for (const {m,n,dt,high:stressN,reserve,...change} of slots){
      const t=start+m*minute;
      if (m%10===0 || method==="planned"){
        const next=flow(t,ppm,n,m);
        if (m) travel+=Math.abs(q-next);
        q=next;
      }
      if (!m) first=q;
      path.push({t,ppm,q,n,stress,stressN,...change});
      if (q+1e-6<a.minPerAreaLps*a.floorAreaM2+a.minPerPersonLps*stressN) minutesBelowMinimum+=dt;
      else if(change.added && q+1e-6<a.minPerAreaLps*a.floorAreaM2+a.minPerPersonLps*(stressN+change.added))
        minutesBelowMinimum+=dt-change.delaySeconds/60;
      ppm=stepWithArrival(ppm,n,q,60*dt,config,change);
      high=stepWithArrival(high,stressN,q,60*dt,config,change);
      peak=Math.max(peak,ppm);
      stress=Math.max(high,ppm+reserve);
      stressPeak=Math.max(stressPeak,stress);
      volume+=q*dt*0.06;
      if (ppm>a.limitPpm) {above+=dt; firstLimit??=t+dt*minute;}
    }
    const last=slots.at(-1),late=last.added||0;
    path.push({t:start+duration*minute,ppm,q,n:last.n+late,stress,stressN:last.high+late});
    const row={method,first,peak,volume,above,duration,path,stressPeak,firstLimit,minutesBelowMinimum,travel,
      targetPpm:a.targetPpm,limitPpm:a.limitPpm,
      projection:{margin,loadGap,arrival,extraPeople,seatFloor:Math.max(seats,liveSeats),hasMargin:finite(evidence.upper)&&finite(baseline60),hasLoad:finite(evidence.load)},climate};
    row.comfort=evaluateComfort(climate,row,a);
    row.electricKwh=finite(climate?.perM3)?volume*climate.perM3:null;
    const holds=[...(climate?.reasons||[])];
    if (climate && !row.projection.hasMargin && !holds.includes("forecast")) holds.push("marginMissing");
    if (climate && !rec.occupancy.measured && !row.projection.hasLoad) holds.push("loadMissing");
    if (conflict) holds.push("occupancyConflict");
    if (extraPeople && arrival >= duration) holds.unshift("arrivalOutside");
    if (minutesBelowMinimum>0) holds.push("flow");
    if (stressPeak>a.limitPpm+1e-6) holds.push("limit");
    else if (stressPeak>a.targetPpm+1e-6) holds.push("reserve");
    if (row.comfort?.riskMinutes>0) holds.push("comfortRisk");
    if (climate?.path?.length && !row.comfort) holds.push("comfortMissing");
    row.holds=[...new Set(holds)];
    return row;
  }
  const fixed=run("fixed",()=>a.existingLps);
  const reactive=run("feedback",(_,ppm,n)=>{
    const low=minimum(n);
    const fraction=Math.max(0,Math.min(1,(ppm-a.targetPpm)/(a.limitPpm-a.targetPpm)));
    return low+fraction*(a.maxLps-low);
  });
  const rows=[fixed,reactive];
  if(hasPlan) rows.push(run("planned",t=>at(plan,t).lps));
  const issued=hasPlan ? slots.filter(s=>s.m%10===0).map(s=>at(plan,start+s.m*minute).lps) : null;
  const result=searchVentilation({initial:rec.co2.current,initialHigh:evidence.arrivalUpper,a,slots,climate,previous:a.existingLps,issued});

  const hybrid=run("hybrid",(_t,_ppm,_n,m)=>result.blocks[Math.floor(m/10)].q);
  const reason=result.insufficient||hybrid.first>=a.maxLps-1e-6?"capacity":
    hybrid.first<=result.blocks[0].floor+1e-6?"minimum":
    hybrid.comfort && (reactive.comfort?.minutes>hybrid.comfort.minutes)?"comfortLimit":"concentration";
  rows.push({...hybrid,reason,search:result});
  for(const row of rows) {
    const steps=row.path.slice(0,-1);
    row.maxJump=Math.max(...steps.map((p,i)=>Math.abs(p.q-(i?steps[i-1].q:a.existingLps))));
    if (row.maxJump>result.maxChange+1e-6) row.holds.push("ramp");
    if (row.search?.shortfall>0 || row.search?.insufficient) {
      if(!row.holds.includes("flow"))row.holds.push("flow");
    }
    row.electricDelta=finite(row.electricKwh)?fixed.electricKwh-row.electricKwh:null;
    row.flowDelta=fixed.volume-row.volume;
  }
  return rows;
}

// Causal challenger: only outcomes already observed at the forecast issue time can supply residuals.
export function residualReview(track, lead, now, forecast, limit = 800) {
  const rows = (track || [])
    .map((p) => ({ ...p, time: Date.parse(p.t) }))
    .filter((p) => finite(p.actual) && finite(p.predicted) && finite(p.time) && p.time <= now)
    .sort((a, b) => a.time - b.time);
  function offset(issue) {
    const errors = rows
      .filter((p) => p.time <= issue && p.time > issue - 1440 * minute)
      .map((p) => p.actual - p.predicted)
      .sort((a, b) => a - b);
    if (errors.length < 8) return null;
    const mid = Math.floor(errors.length / 2);
    return (errors[mid] + errors[Math.floor((errors.length - 1) / 2)]) / 2;
  }
  const score = () => ({ total: 0, misses: 0, falseAlarms: 0, worstUnder: 0 });
  const base = score(),
    adapted = score();
  let n = 0,
    positives = 0;
  for (const row of rows) {
    const delta = offset(row.time - lead * minute);
    if (delta === null) continue;
    n++;
    if (row.actual > limit) positives++;
    for (const [s, y] of [
      [base, row.predicted],
      [adapted, row.predicted + delta],
    ]) {
      s.total += Math.abs(row.actual - y);
      s.worstUnder = Math.max(s.worstUnder, row.actual - y);
      if (row.actual > limit && y <= limit) s.misses++;
      if (row.actual <= limit && y > limit) s.falseAlarms++;
    }
  }
  const delta = offset(now);
  return {
    n,
    positives,
    base,
    adapted,
    adjusted: delta !== null && finite(forecast) ? forecast + delta : null,
  };
}

// Fit one bounded least-squares weight per horizon, using only resolved site observations.
// Exact timestamps keep a gap from pairing a forecast with the wrong persistence reference.
export function adaptiveBlend(track, lead, now, current, prediction, limit) {
  const series = new Map();
  for (const row of Array.isArray(track) ? track : []) {
    const time = Date.parse(row?.t);
    if (finite(time) && time <= now && finite(row.actual) && finite(row.predicted)) series.set(time, row);
  }
  const pairs = [];
  for (const [time, row] of series) {
    const origin = series.get(time - lead * minute);
    if (origin) pairs.push({ time, observed: row.actual, base: origin.actual, ml: row.predicted });
  }
  function fit(issue) {
    let n = 0,
      cross = 0,
      squares = 0;
    for (const p of pairs) {
      if (p.time > issue || p.time <= issue - 1440 * minute) continue;
      const x = p.ml - p.base;
      cross += x * (p.observed - p.base);
      squares += x * x;
      n++;
    }
    return n >= 8 && squares > 0 ? Math.max(0, Math.min(1, cross / squares)) : null;
  }
  const errors = [0, 0, 0],
    misses = [0, 0, 0];
  const residuals = [];
  let n = 0,
    positives = 0;
  for (const p of pairs) {
    const w = fit(p.time - lead * minute);
    if (w === null) continue;
    n++;
    residuals.push({ t: p.time, error: p.observed - (p.base + w * (p.ml - p.base)) });
    if (p.observed > limit) positives++;
    [p.base, p.ml, p.base + w * (p.ml - p.base)].forEach((v, i) => {
      errors[i] += Math.abs(v - p.observed);
      if (p.observed > limit && v <= limit) misses[i]++;
    });
  }
  const recent = residuals.filter((r) => r.t > now - 1440 * minute).map((r) => r.error).sort((a,b) => a-b);
  const upperError = recent.length >= 8 ? Math.max(0, recent[Math.ceil(0.9 * recent.length)-1]) : null;
  const w = fit(now);
  return {
    n,
    positives,
    misses,
    upperError,
    mae: errors.map((sum) => (n ? sum / n : null)),
    w,
    value: w !== null && finite(current) && finite(prediction) ? current + w * (prediction - current) : null,
  };
}

export function comfortReference(previous, vote) {
  const delta = { cold: 1, cool: 0.5, neutral: 0, warm: -0.5, hot: -1 }[vote];
  return finite(delta) ? Math.min(26, Math.max(22, previous + delta)) : previous;
}

// Three overlapping 30-minute mass-balance estimates at ten-minute spacing.
// The range describes sensitivity to assumed airflow, not statistical confidence.
export function occupancySensitivity(history, rec, at) {
  const a = rec?.assumptions;
  if (
    !a ||
    rec.ahu?.running !== true ||
    !(a.volumeM3 > 0 && a.generationLpsPerPerson > 0) ||
    ![a.outdoorPpm, a.existingLps, a.maxLps].every(finite) ||
    a.existingLps < 0 ||
    a.maxLps < a.existingLps ||
    !finite(at)
  )
    return null;
  const observations = new Map((Array.isArray(history) ? history : []).filter((p) => finite(p?.v)).map((p) => [Date.parse(p.t), p.v]));
  const config = { room: { volumeM3: a.volumeM3 }, co2: a };
  const estimates = [];
  for (const q of [0, a.existingLps, a.maxLps]) {
    const values = [];
    for (let i = 0; i < 3; i++) {
      const end = at - i * 10 * minute;
      const c0 = observations.get(end - 30 * minute),
        c1 = observations.get(end);
      if (!finite(c0) || !finite(c1)) return null;
      values.push(Math.max(0, impliedOccupancy(c0, c1, q, 1800, config)));
    }
    estimates.push(values.sort((x, y) => x - y)[1]);
  }
  return { nominal: estimates[1], low: Math.min(...estimates), high: Math.max(...estimates) };
}

// Used by both the homepage and the server-side assistant.
export function linkedScenarios({ fc, rec, valid, stale, demo, fresh, extraPeople = 0,
  outdoor, now=Date.now(), arrival=0, reference, supply, pm, chamber, system="dedicated", occupancy }) {
  const entry = fc?.targets?.co2;
  const observationTime = Date.parse(entry?.now?.t);
  const target = rec?.co2?.limit ?? 800;
  const at=Date.parse(rec?.generatedAt);
  if (!valid || stale || !rec || !finite(at) || (!demo && (at>now+minute || at<now-25*minute))) return [];
  const stop=Date.parse(rec?.ahu?.nextStop);
  const end=Math.min(at+Math.min(60,rec.horizonMinutes)*minute,finite(stop)?stop:Infinity);
  if (!finite(now) || end<=now || (!demo && at>now) || !Number.isInteger(arrival) || arrival<0 || arrival>60) return [];
  const linked = !demo && fresh && sameForecastCycle(fc,at,now) && supported(entry,at);
  const load = linked ? occupancySensitivity(entry?.history, rec, observationTime) : null;
  const point = (Array.isArray(entry?.points)?entry.points:[]).find((p) => p?.leadMinutes === 60 &&
    (!p.t || Date.parse(p.t) === observationTime+60*minute));
  const fit = linked ? adaptiveBlend(entry.track?.[60], 60, observationTime, entry.now.value, point?.value, target) : null;
  const upper = Number.isFinite(fit?.value) && Number.isFinite(fit?.upperError) ? fit.value + fit.upperError : null;
  const climate = climateInputs({fc,rec,outdoor,now,fresh,demo,reference,supply,pm,chamber});
  climate.system=system==="mixed"?"mixed":"dedicated";
  if(climate.system==="mixed"){
    const duration=(end-at)/minute;
    climate.rates=Array.from({length:Math.ceil(duration)},(_,m)=>mixedAirRates(climate,m,Math.min(1,duration-m)));
  }
  // The comparisons stay on the *issued* trajectory, including any elapsed
  // part. A user's relative time is measured from the review instant.
  // Keep the original millisecond stamp, including arrivals just before stop.
  const offset=extraPeople>0 ? (arrival*minute+Math.max(0,now-at))/minute : 0;
  const liveCount=occupancy?.measured && occupancy.seats>0 && occupancy.seats<=occupancy.totalSeats &&
    occupancy.count<=occupancy.seats && occupancy.at<=now && now-occupancy.at<=15*minute?occupancy.count:0;
  const rows=ventilationScenarios(rec,{upper,load:linked?load?.nominal:null,arrival:offset,climate,
    seats:liveCount,seatTime:now},extraPeople);
  for (const row of rows) {
    row.projection.requestedDelay=arrival;
    row.projection.basis=["forecast","schedule"].includes(rec.assumptions.basis)?rec.assumptions.basis:"unspecified";
    row.projection.arrivalAt=extraPeople>0?at+offset*minute:null;
    row.projection.reviewedAt=now;
    if(climate.system==="mixed"){
      const result=mixedAirReview(row,rec.assumptions);
      row.mixed=result;
      // The measured supply flow, valve position and coil state are unknown.
      // Do not expose absolute plant consumption for the mixed-air system.
      row.dedicatedDelta=row.electricDelta;
      row.electricKwh=null;
      const n=result.nominal;
      row.electricDelta=n&&Math.abs(n.high-n.low)<1e-9?n.low:null;
      if(!result.available && !row.holds.includes("energyMissing"))row.holds.push("mixedMissing");
    }
    if (now>=at+10*minute) row.holds.push("stepElapsed");
  }
  return rows;
}

// Re-plan on the requested occupancy and future clock. The actual site's
// issued controls have different occupancy and must never be time-shifted.
import { parseTime } from "../../../../scripts/forecast/grid.mjs";
import { optimize } from "../../../../scripts/strategy/optimizer.mjs";
import { enthalpy } from "../../../../scripts/strategy/energy.mjs";
import { ventilationScenarios } from "./method-comparison.js";
import { airInput, AIR_DENSITY } from "./policy-climate.js";
import { evaluateActivityFlow } from "./activity-plan.js";
import { outlook } from "./meeting-plan.js";
import { thresholds } from "../config/site.js";

const minute=60000;
const iso=t=>new Date(t).toISOString();
const config=a=>({
  room:{volumeM3:a.volumeM3,floorAreaM2:a.floorAreaM2},co2:a,
  ventilation:{perPersonLps:a.minPerPersonLps,perAreaLps:a.minPerAreaLps,
    damperMinPct:0,damperMaxPct:100,damperCurve:[[0,0],[100,a.maxLps]],damperStepPct:5},
  optimizer:{method:a.optimizer,dpCo2BinPpm:2,dpSmoothingWeight:.02},
  energy:{airDensityKgM3:AIR_DENSITY},horizon:{stepMinutes:10,simulationStepMinutes:1}
});

// Use the same issued forecast as the CO2 plan. Sample the entire occupied
// interval including its final endpoint. Missing coverage stays unknown.
export function activityClimate(win,p,duration,fc,outdoor,now) {
  const empty={temp:null,rh:null,outside:null,perM3:null};
  if(!Number.isSafeInteger(p?.start)||![30,45,60].includes(duration)||duration>p.duration||!win?.forecast || parseTime(fc?.generatedAt)!==win.forecast || !Number.isFinite(now))return empty;
  const points=[];
  for(let m=0;m<=duration;m++){
    const value=k=>outlook(fc?.targets?.[k],p.start+m*minute,win.forecast,now,k)?.value;
    const temp=value("temperature"),rh=value("humidity");
    if(!Number.isFinite(temp)||!Number.isFinite(rh))return empty;
    const within=([lo,hi],v)=>lo<=v&&v<=hi;
    points.push({temp,rh,outside:!within(thresholds.temperature.comfort,temp)||!within(thresholds.humidity.comfort,rh)});
  }
  const bounds=k=>[Math.min(...points.map(v=>v[k])),Math.max(...points.map(v=>v[k]))];
  // Illustrative sensible+latent cooling sensitivity at the observed outdoor
  // state. Not a weather forecast or an estimate of total plant electricity.
  const weatherAt=outdoor?.source==='demo'?NaN:parseTime(outdoor?.receivedAt);
  const weather=weatherAt<=now&&now-weatherAt<=90*minute?airInput(outdoor.temperature,outdoor.humidity):null;
  const cop=win.a.plantCop;
  const deltaH=weather?Math.max(0,enthalpy(weather.temperatureC,weather.humidityPct)-
    enthalpy(points[0].temp,points[0].rh)):null;
  const perM3=Number.isFinite(deltaH)&&Number.isFinite(cop)&&cop>0?AIR_DENSITY*deltaH/3600/cop:null;
  return {temp:bounds("temp"),rh:bounds("rh"),outside:points.some(v=>v.outside),weatherAt,perM3,deltaH,cop,weather};
}

export function activityPolicies(win,p,duration,settings) {
  if(!win?.a||!Number.isSafeInteger(p?.start)||![0,15,30].includes(settings?.flex))return [];
  const {a}=win;
  if(![30,45,60].includes(duration)||duration>p.duration||p.duration-duration>settings.flex)return [];
  const start=p.start,stop=start+duration*minute;
  const approved=["dp","bisection"].includes(a.optimizer);
  // Without a future weather series the DP's air-volume tie-breaker and
  // smoothing apply. This reference assumes a linear damper, like ZB202's
  // default curve. It is not a BAS schedule or a calibrated damper map.
  const plan=approved?optimize({config:config(a),startPpm:p.initial,nowMs:start,horizonMinutes:duration,
    occupancyAt:()=>p.people,previousDamperPct:100*a.existingLps/a.maxLps}).plan:[];
  const rec={assumptions:a,generatedAt:iso(start),horizonMinutes:duration,
    co2:{current:p.initial},ahu:{running:true,nextStop:iso(stop)},
    occupancy:{measured:false,forecast:[{t:iso(start),n:p.people},{t:iso(stop),n:p.people}]},
    airflow:{plan:plan.map(v=>({t:iso(v.t),lps:v.lps}))}};
  const arrivalUpper=Math.max(p.initial,...p.sensitivity.map(v=>v.ppm));
  return ventilationScenarios(rec,{arrivalUpper}).flatMap(row=>{
    const replay=evaluateActivityFlow(win,p,settings,row.path.slice(0,-1).map(i=>i.q));
    return replay?[{...replay,method:row.method}]:[];
  });
}

// One-zone shadow model. The absolute room trajectory comes from the forecast.
// Only the *change* caused by the trial outdoor airflow is integrated. FCU
// response, thermal storage and unmeasured sensible/latent loads are unknown.
// These are sensitivity bounds for engineering review, not BAS set-points.
import { enthalpy, humidityRatio, saturationPressurePa } from "../../../../scripts/strategy/energy.mjs";
import { thresholds, SITE } from "../config/site.js";

const valid=Number.isFinite;
const minute=60000;
export const AIR_DENSITY=1.2;
// Zhang et al., Building Simulation 2025, p.1975 Eq.32. Supply condition
// belongs to that study, not to the ZB202 metering points. Override explicitly.
export const defaultSupply={temperatureC:18,humidityPct:60};
export function airInput(t,h) {
  if (!valid(t) || !valid(h) || t< -40 || t>60 || h<0 || h>100) return null;
  return {temperatureC:t,humidityPct:h};
}
export function relativeHumidity(temp,ratio) {
  if (!(ratio>=0)) return NaN;
  return 100*101325*ratio/(0.622+ratio)/saturationPressurePa(temp);
}
export function sameForecastCycle(fc, start, now) {
  const issue = Date.parse(fc?.generatedAt);
  const latestObservation = Math.max(...Object.values(fc?.targets || {}).map(entry=>Date.parse(entry?.now?.t)).filter(valid));
  return latestObservation <= issue && issue <= now && Math.abs(issue - start) <= 2*minute;
}
export function selectAlignedForecast(latest,prior,rec,now) {
  const at=Date.parse(rec?.generatedAt);
  const next=Date.parse(latest?.generatedAt);
  if (next > at+2*minute && next <= at+12*minute && next<=now &&
      now-at < 13*minute && sameForecastCycle(prior,at,now)) return prior;
  return latest;
}
export function supported(entry, start) {
  const observed=Date.parse(entry?.now?.t);
  return valid(observed) && entry?.quality?.grade==="good" && valid(entry.now.value) &&
    observed<=start && observed>=start-2*minute;
}
function curve(entry, start, min, max,side=null) {
  if (!supported(entry,start)) return null;
  const points=[{leadMinutes:0,value:entry.now.value},...(Array.isArray(entry.points)?entry.points:[]).filter(p=>p && p.leadMinutes<=60 && (!p.t || Date.parse(p.t)===Date.parse(entry.now.t)+p.leadMinutes*minute))
    .map(p=>side===null?p:{leadMinutes:p.leadMinutes,value:Array.isArray(p.p80) && p.p80[0]<=p.value && p.value<=p.p80[1]?p.p80[side]:null})];
  if (points.length<2 || !points.every((p,i)=>valid(p.value)&&p.value>=min&&p.value<=max&&
    (!i || (valid(p.leadMinutes)&&p.leadMinutes>points[i-1].leadMinutes)))) return null;
  // Only interpolate between available horizons, never extrapolate a missing tail.
  return (m)=>{
    const i=points.findIndex(p=>p.leadMinutes>=m);
    if(i<0)return null;
    if(!i)return points[0].value;
    const a=points[i-1],b=points[i];
    return a.value+(b.value-a.value)*(m-a.leadMinutes)/(b.leadMinutes-a.leadMinutes);
  };
}
export function climateInputs({fc, rec, outdoor, fresh, demo, now=Date.now(), reference=24, supply=defaultSupply, pm=null, chamber}) {
  const at=Date.parse(rec?.generatedAt), a=rec?.assumptions;
  // A bridge result can be on time for the 25-minute strategy service but
  // already too old for a 15-minute room check. Validate every channel.
  const recent=key=>{
    const observed=Date.parse(fc?.targets?.[key]?.now?.t);
    return observed<=now && now-observed<=SITE.staleAfterMs;
  };
  const aligned=!demo && fresh && sameForecastCycle(fc,at,now);
  const temperature=aligned && curve(fc?.targets?.temperature,at,-10,50);
  const humidity=aligned && curve(fc?.targets?.humidity,at,0,100);
  const time=Date.parse(outdoor?.receivedAt);
  const weather=!demo && time<=now && time>=now-90*minute && Math.abs(time-at)<=90*minute
    ? airInput(outdoor?.temperature,outdoor?.humidity) : null;
  const sup=airInput(supply?.temperatureC,supply?.humidityPct);
  const plantCop=valid(a?.plantCop)&&a.plantCop>0?a.plantCop:null;
  const dh=weather&&sup ? Math.max(0,enthalpy(weather.temperatureC,weather.humidityPct)-enthalpy(sup.temperatureC,sup.humidityPct)) : null;
  const power=dh!==null&&plantCop!==null ? AIR_DENSITY*dh/3600/plantCop : null;
  const cmp=fc?.targets?.pm25;
  const particles=aligned&&recent("pm25")&&supported(cmp,at)?cmp.now.value:null;
  const pm25=[pm,particles].filter(v=>valid(v)&&v>=0);
  const entry=fc?.targets?.co2;
  const thermal=sup && temperature && humidity && temperature(60)!==null && humidity(60)!==null;
  const tBand=thresholds.temperature.comfort,hBand=thresholds.humidity.comfort;
  const pref=valid(reference)?Math.max(tBand[0],Math.min(tBand[1],reference)):24;
  const band=[Math.max(tBand[0],pref-2),Math.min(tBand[1],pref+2)];
  const reasons=[];
  if (demo) reasons.push("demo");
  if (!aligned || !supported(entry,at) || !recent("co2")) reasons.push("forecast");
  if (!pm25.length) reasons.push("particleMissing");
  else if (Math.max(...pm25)>thresholds.pm25.poorAbove) reasons.push("particle");
  if (!thermal || !recent("temperature") || !recent("humidity")) reasons.push("comfortMissing");
  if (!valid(power)) reasons.push("energyMissing");
  const present=chamber || (thermal && recent("temperature") && recent("humidity") && airInput(temperature(0),humidity(0)));
  if (present && (present.temperatureC<band[0] || present.temperatureC>band[1] ||
      present.humidityPct<hBand[0] || present.humidityPct>hBand[1])) reasons.push("comfort");
  const limits=thermal && [curve(fc.targets.temperature,at,-10,50,0),curve(fc.targets.temperature,at,-10,50,1),
    curve(fc.targets.humidity,at,0,100,0),curve(fc.targets.humidity,at,0,100,1)];
  const hasBand=!!limits && limits.every(f=>f && f(60)!==null);
  if (thermal && !hasBand) reasons.push("uncertainty");
  const path=[];
  if (thermal) for(let i=0;i<=60;i++) {
    const temp=temperature(i),rh=humidity(i);
    // Apply published marginal deviations to the paired sensitivity;
    // no joint coverage probability is inferred.
    const margins=hasBand?[temp-limits[0](i),limits[1](i)-temp,rh-limits[2](i),limits[3](i)-rh]:[0,0,0,0];
    path.push({temp,rh,w:humidityRatio(temp,rh),margins});
  }
  return {supply:sup,wSupply:sup&&humidityRatio(sup.temperatureC,sup.humidityPct),weather,
    weatherTime:weather?time:null,weatherSource:weather?outdoor.source:null,airDensity:AIR_DENSITY,plantCop,
    perM3:power,deltaH:dh,path,hasBand,band,hBand,reference:pref,reasons,at,pm25:pm25.length?Math.max(...pm25):null};
}

export function comfortCost(climate,ref,temp,rh) {
  const [tl,th,hl,hh]=ref.margins;
  const excessT=Math.max(0,climate.band[0]-temp+tl,temp+th-climate.band[1]);
  const excessH=Math.max(0,climate.hBand[0]-rh+hl,rh+hh-climate.hBand[1]);
  return Number.isFinite(excessH)?excessT**2+(excessH/5)**2:1e6;
}

// Interpolate at the true sub-minute endpoint (e.g. a scheduled stop at
// xx:00:00 and a calculation at xx:47:30). Re-evaluate humidity ratio
// from the paired air state rather than interpolating percentages as mass.
export function climateAt(climate,m) {
  const t=Math.min(60,Math.max(0,m));
  const lower=Math.floor(t), f=t-lower, a=climate.path[lower];
  if(!f)return a;
  const b=climate.path[lower+1];
  const temp=a.temp+f*(b.temp-a.temp),rh=a.rh+f*(b.rh-a.rh);
  return {temp,rh,w:humidityRatio(temp,rh),margins:a.margins.map((v,i)=>v+f*(b.margins[i]-v))};
}

// Under the same unmeasured background forcing, the paired deviation dX satisfies
// V d(dX)/dt = (q-q0)(Xs-X0) - q dX for temperature and dry-air humidity ratio.
// Hold X0 at the interval midpoint. Do not translate a temperature delta into kWh.
export function climateStep(climate,state,m,dt,q,a) {
  const end=climateAt(climate,m+dt);
  // At unchanged total supply and supply state, altered OA replaces
  // return air upstream of the coil. There is no separate OA jet here.
  if(climate.system==="mixed")return {tempDelta:0,waterDelta:0,temp:end.temp,rh:end.rh,
    excessT:Math.max(0,climate.band[0]-end.temp,end.temp-climate.band[1]),
    excessH:Math.max(0,climate.hBand[0]-end.rh,end.rh-climate.hBand[1])};
  const mid=climateAt(climate,m+dt/2);
  const x=q*dt*0.06/a.volumeM3;
  const decay=Math.exp(-x);
  const gain=(q-a.existingLps)*(q>1e-6?-Math.expm1(-x)/q:dt*0.06/a.volumeM3);
  const tempDelta=decay*state.tempDelta+gain*(climate.supply.temperatureC-mid.temp);
  const waterDelta=decay*state.waterDelta+gain*(climate.wSupply-mid.w);
  const temp=end.temp+tempDelta, rh=relativeHumidity(temp,end.w+waterDelta);
  const excessT=Math.max(climate.band[0]-temp,0,temp-climate.band[1]);
  const excessH=Math.max(climate.hBand[0]-rh,0,rh-climate.hBand[1]);
  return {tempDelta,waterDelta,temp,rh,excessT,excessH};
}

export function evaluateComfort(climate,row,assumptions) {
  if (!climate?.path?.length) return null;
  const first=climate.path[0];
  let state={tempDelta:0,waterDelta:0,temp:first.temp,rh:first.rh};
  let minT=first.temp,maxT=first.temp,minH=first.rh,maxH=first.rh,minutes=0,riskMinutes=0,firstOutside=null;
  const trace=[{t:row.path[0].t,temp:first.temp,rh:first.rh}];
  for(let i=0;i<row.path.length-1;i++){
    const point=row.path[i], next=row.path[i+1];
    const dt=(next.t-point.t)/minute;
    state=climateStep(climate,state,i,dt,point.q,assumptions);
    if (!valid(state.temp)||!valid(state.rh)||state.rh<0||state.rh>100)return null;
    minT=Math.min(minT,state.temp);maxT=Math.max(maxT,state.temp);
    minH=Math.min(minH,state.rh);maxH=Math.max(maxH,state.rh);
    if (comfortCost(climate,climateAt(climate,i+dt),state.temp,state.rh)>1e-12) riskMinutes+=dt;
    if (state.excessT>1e-6||state.excessH>1e-6) {minutes+=dt;firstOutside??=next.t;}
    trace.push({t:next.t,temp:state.temp,rh:state.rh});
  }
  return {minT,maxT,minH,maxH,minutes,riskMinutes,firstOutside,trace};
}

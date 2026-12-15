import { mixedUse } from "./policy-lab.js";
import { getLang, clockTime } from "../i18n.js";
const L=(zh,hant,en)=>({zh,"zh-Hant":hant,en})[getLang()]||en;
const fmt=(v,d=1)=>Number.isFinite(v)?v.toFixed(d):"—";
const minute=60000;
const iso=t=>Number.isFinite(t)?new Date(t).toISOString():null;
const dec=(x,places=4)=>Number.isFinite(x)?Number(x.toFixed(places)):null;

// Use half-open control windows. End concentrations are states at the right
// edge; outdoor air and cooling are integrals over the preceding window.
export function slices(row) {
  const windows=[];
  for (let i=0;i<row.path.length-1;i+=10) {
    const points=row.path.slice(i,i+11);
    let volume=0,people=0,stressPeople=0;
    for(let j=1;j<points.length;j++){
      const dt=(points[j].t-points[j-1].t)/minute;
      volume+=points[j-1].q*dt*.06;
      const p=points[j-1];
      const addition=p.added?p.added*(dt-p.delaySeconds/60):0;
      people+=p.n*dt+addition;
      stressPeople+=(p.stressN??p.n)*dt+addition;
    }
    const start=points[0],end=points.at(-1);
    const dt=(end.t-start.t)/minute;
    const state=row.comfort?.trace[i+points.length-1];
    windows.push({start:start.t,end:end.t,dt,n:people/dt,stressN:stressPeople/dt,q:volume/dt/.06,volume,
      ppm:end.ppm,stress:end.stress,temp:state?.temp,rh:state?.rh,
      mixed:row.mixed?row.mixed.intervals[windows.length] || {}:null,
      kwh:!row.mixed&&Number.isFinite(row.climate?.perM3)?volume*row.climate.perM3:null});
  }
  return windows;
}

export function trialCsv(rows) {
  const header=["policy","status","hold_reasons","trial_start_utc","start_utc","end_utc","minutes",
    "mean_equivalent_people","added_people","arrival_after_min","mean_flow_L_s","volume_m3","end_CO2_ppm",
    "end_stress_CO2_ppm","end_temperature_C","end_RH_pct","cooling_electricity_kWh","fixed_minus_policy_kWh",
    "assumed_supply_C","assumed_supply_RH_pct","weather_time_utc","outdoor_C","outdoor_RH_pct","COP",
    "screening_pm25_ug_m3","temperature_min_C","temperature_max_C","humidity_min_pct","humidity_max_pct",
    "residual_allowance_ppm","effective_load_gap","baseline_L_s","target_ppm","limit_ppm","max_change_L_s_per_10min",
    "reviewed_at_utc","requested_delay_min","arrival_utc","equivalent_load_source","cooling_basis",
    "mixed_fixed_minus_policy_nominal_low_kWh","mixed_fixed_minus_policy_nominal_high_kWh",
    "mixed_fixed_minus_policy_bound_low_kWh","mixed_fixed_minus_policy_bound_high_kWh","mixed_direction",
    "outdoor_enthalpy_kJ_kg","return_min_kJ_kg","return_max_kJ_kg","assumed_supply_enthalpy_kJ_kg","mean_stress_equivalent_people","occupied_seat_floor"];
  const fixed=slices(rows[0]);
  const result=rows.flatMap(row=>slices(row).map((w,i)=>{
    const {projection:p,climate:c}=row;
    const a=rows.at(-1).search;
    const mixed=w.mixed;
    const exact=mixed?.nominal&&Math.abs(mixed.nominal.high-mixed.nominal.low)<1e-9;
    const delta=mixed?(exact?mixed.nominal.low:null):w.kwh===null?null:fixed[i].kwh-w.kwh;
    return [row.method,"simulation_only",row.holds.join("|"),iso(row.path[0].t),iso(w.start),iso(w.end),dec(w.dt),
      dec(w.n),p.extraPeople,p.extraPeople?p.arrival:null,dec(w.q),dec(w.volume),dec(w.ppm),dec(w.stress),
      dec(w.temp),dec(w.rh),dec(w.kwh,7),dec(delta,7),
      c.supply?.temperatureC,c.supply?.humidityPct,iso(c.weatherTime),c.weather?.temperatureC,c.weather?.humidityPct,c.plantCop,
      c.pm25,...c.band,...c.hBand,p.hasMargin?dec(p.margin):null,p.hasLoad?dec(p.loadGap):null,
      a?.previous,row.targetPpm,row.limitPpm,dec(a?.maxChange),iso(p.reviewedAt),p.extraPeople?p.requestedDelay:null,
      iso(p.arrivalAt),p.basis,mixed?"constant_supply_mixed_coil":"outdoor_to_assumed_supply_positive_delta_h",
      dec(mixed?.nominal?.low,7),dec(mixed?.nominal?.high,7),dec(mixed?.range?.low,7),dec(mixed?.range?.high,7),mixed?.direction,
      dec(row.mixed?.outdoorH),dec(mixed?.returnH?.min),dec(mixed?.returnH?.max),dec(row.mixed?.supplyH),dec(w.stressN),p.seatFloor];
  }));
  return {filename:"ZB202-trial-"+iso(rows[0].path[0].t).replace(/[:.]/g,"-")+".csv",header,rows:result};
}

function readout(w,baseline) {
  const delta=w.kwh===null?null:baseline.kwh-w.kwh;
  const diff=w.mixed?mixedUse(w.mixed):delta===null?"—":Math.abs(delta)<.0005?"0.000":(delta>0?"−":"+")+fmt(Math.abs(delta),3);
  const cells=[
    [L("等效人数","等效人數","Equiv. people"),fmt(w.n),""],
    ["CO₂",fmt(w.ppm,0),"ppm"],
    [L("扰动 CO₂","擾動 CO₂","Stress CO₂"),fmt(w.stress,0),"ppm"],
    [L("室温","室溫","Room temp."),fmt(w.temp),"°C"],
    [L("湿度","濕度","Humidity"),fmt(w.rh),"% RH"],
    [L("用电变化","用電變化","Electricity Δ"),diff,"kWh"]
  ];
  return `<p class="tw-caption">${clockTime(w.start)}–${clockTime(w.end)} HKT · ${L("平均人数、时段末环境及相对定风量的冷却用电变化","平均人數、時段末環境及相對定風量的冷卻用電變化","Mean load, end conditions and cooling electricity vs fixed flow")}</p>
   <div class="pl-readings">${cells.map(([k,v,u])=>`<div><small>${k}</small><strong>${v} <small>${u}</small></strong></div>`).join("")}</div>`;
}
export function renderSteps({row,fixed,name},index=0) {
  if(!row)return "";
  const steps=slices(row),comp=slices(fixed);
  const selected=Math.min(index,steps.length-1);
  const label=L("分时试算","分時試算","Trial intervals");
  const max=Math.max(...steps.map(s=>s.q),...comp.map(s=>s.q),1);
  return `<header><div><h2>${label}</h2><p class="tw-caption">${name} · ${L("平均新风量","平均新風量","Mean airflow")} (L/s)</p></div>
    <div class="pl-export"><button type="button" class="tw-button tw-button-small" data-trial-report aria-label="${L("下载试算报告","下載試算報告","Download trial report")} HTML"><i class="ph ph-file-text" aria-hidden="true"></i> ${L("报告","報告","Report")}</button>
    <button type="button" class="tw-button tw-button-small" data-trial-csv aria-label="${L("导出全部方案","匯出所有方案","Export all policies")} CSV"><i class="ph ph-download-simple" aria-hidden="true"></i> CSV</button></div></header>
    <div class="pl-blocks" style="--count:${steps.length}" role="group" aria-label="${label}">${steps.map((s,i)=>
      `<button type="button" data-step="${i}" aria-pressed="${i===selected}"><small>${clockTime(s.start)}</small>
      <b>${fmt(s.q,1)}</b><span aria-hidden="true"><i style="width:${100*s.q/max}%"></i></span></button>`
    ).join("")}</div>
    <div data-step-profile aria-live="polite">${readout(steps[selected],comp[selected])}</div>`;
}
export function updateStep(host,{row,fixed},index) {
  const current=slices(row)[index];
  if(!current)return;
  for(const b of host.querySelectorAll("[data-step]"))b.setAttribute("aria-pressed",String(Number(b.dataset.step)===index));
  host.querySelector("[data-step-profile]").innerHTML=readout(current,slices(fixed)[index]);
}

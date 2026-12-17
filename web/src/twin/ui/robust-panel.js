import { getLang, clockTime, dateTime } from "../i18n.js";
import { holdReason, policyName } from "./policy-lab.js";
import { robustDispatch } from "../data/robust-dispatch.js";

if (import.meta.env?.MODE) void import("../styles/robust-panel.css");

const L=(zh,hant,en)=>({zh,"zh-Hant":hant,en})[getLang()]||en;
const num=(n,p=0)=>Number.isFinite(n)?n.toFixed(p):"—";
const signed=n=>(n>=.0005?"+":"")+num(Math.abs(n)<.0005?0:n,3);
const span=(v)=>v ? signed(v.low)+(signed(v.low)===signed(v.high)?"":"<span>… "+signed(v.high)+"</span>"):"—";
const fmt=n=>Number(n.toFixed(2)).toLocaleString("en-US");
const time=t=>clockTime(t);
const states=new WeakMap();
const cache=new WeakMap();
function calculate(row,a) {
  if (!row) return null;
  if (!cache.has(row))cache.set(row,robustDispatch(row,a));
  return cache.get(row);
}

function chart(r,item,width,index) {
  const w=Math.max(242,Math.floor(width)),h=w<380?180:201;
  const l=32,top=14,right=w-11,b=h-26;
  const start=r.slots[0].t, end=r.slots.at(-1).end;
  const x=t=>l+(t-start)/(end-start)*(right-l);
  const lower=Math.max(0,Math.floor((Math.min(r.target,...item.paths.flatMap(p=>p.points.map(pt=>pt.stress)))-18)/50)*50);
  const upper=Math.ceil((Math.max(item.worst,r.limit)+25)/50)*50;
  const y=v=>b-(v-lower)/(upper-lower)*(b-top);
  const ticks=[lower,r.limit];
  if(y(r.target)-y(r.limit)>13&&y(lower)-y(r.target)>13)ticks.push(r.target);
  if(y(r.limit)-y(upper)>15)ticks.push(upper);
  const step=upper-lower<=600?100:Math.ceil((upper-lower)/500)*100;
  for(let t=Math.ceil(lower/step)*step;t<upper;t+=step){
    if(ticks.every(other=>Math.abs(y(t)-y(other))>=26))ticks.push(t);
  }
  const minutes=(end-start)/60000;
  const parts=minutes===45?(w<420?3:5):minutes===30?(w<350?3:w<460?5:6):w<350?3:w<460?4:6;
  const marks=Array.from({length:parts+1},(_,i)=>start+(end-start)*i/parts);
  const arrival=r.extra&&r.arrival>=start&&r.arrival<end;
  const stamp=`<g class="rd-axis">${marks.map((t,i)=>`<text x="${x(t)}" y="${h-6}" text-anchor="${i===0?"start":i===parts?"end":"middle"}">${end-start<6*60000?num((t-start)/60000,1)+"′":time(t)}</text>`).join("")}</g>`;
  const p=item.paths[0].points[index];
  const metrics=item.paths.map((path,j)=>`<span class="rd-c${j}"><i></i>${path.volumeM3} m³ <b data-rd-value>${num(path.points[index].stress,1)}</b></span>`).join("");
  return `<div class="rd-chart">
    <div class="rd-legend"><b>CO₂ · ppm</b><span data-rd-time>${time(p.t)} HKT</span></div>
    <svg width="100%" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true" data-rd-plot data-left="${l}" data-right="${right}">
      <rect class="rd-zone" x="${l}" y="${y(r.limit)}" width="${right-l}" height="${y(r.target)-y(r.limit)}" rx="3"/>
      ${ticks.map(v=>`<g class="rd-axis"><path d="M${l} ${y(v)}H${right}" class="${v===r.limit?"rd-ceiling":"rd-guide"}"/><text x="${l-5}" y="${y(v)+4}" text-anchor="end">${v}</text></g>`).join("")}
      ${arrival?`<path class="rd-arrival" d="M${x(r.arrival)} ${top}V${b}"/>`:""}
      ${item.paths.map((path,j)=>`<path class="rd-trace rd-c${j}" d="${path.points.map((p,i)=>(i?"L":"M")+x(p.t).toFixed(2)+" "+y(p.stress).toFixed(2)).join(" ")}"/>`).join("")}
      <path class="rd-cursor" d="M0 ${top}V${b}" transform="translate(${x(p.t)} 0)" data-rd-cursor/>
      ${item.paths.map((path,j)=>`<circle data-rd-dot class="rd-c${j}" cx="${x(p.t)}" cy="${y(path.points[index].stress)}" r="3.25"/>`).join("")}
      ${stamp}
    </svg>
    <input type="range" data-rd-index min="0" max="${item.flow.length}" value="${index}" aria-label="${L("逐分钟查看 CO₂","逐分鐘查看 CO₂","Inspect CO₂ by minute")}"/>
    <div class="rd-readouts">${metrics}</div>
  </div>`;
}

function message(r,item) {
  if(item.flags.includes("arrivalOutside"))return L("增员在停机后，未计入","增員在停機後，未計入","Arrival after shutdown · Excluded");
  const min=Math.min(...item.paths.map(p=>p.stressPeak));
  const peak=item.worst;
  if (min<=r.limit && peak>r.limit+1e-6) return L("部分容积情景超限","部分容積情境超限","Over limit in some volume scenarios");
  if (peak>r.limit+1e-6) return L("三种容积均超限","三種容積均超限","All three volumes exceed the limit");
  if (peak>r.target+1e-6) return L("部分情景高于目标","部分情境高於目標","Above target in some scenarios");
  return L("三种容积均达标","三種容積均達標","All three volumes meet the CO₂ target");
}

const samePlan=(a,b)=>a.flow.every((q,i)=>Math.abs(q-b.flow[i])<1e-6);
function plans(r,row,selected) {
  const keys={
    current:policyName(row.method),
    volume:L("最少新风","最少鮮風","Least air"),
    cooling:L("低冷耗","低冷耗","Low cooling"),
    target:L("守住","守住","Meet")+" "+r.target,
    reserve:L("预留 1 人","預留 1 人","One spare")
  };
  const group=[];
  for(const [k,v] of Object.entries(r.options)){
    const same=group.find(x=>samePlan(v,x.v));
    if(same){same.label+=" · "+keys[k]; continue;}
    group.push({key:k,label:keys[k],v});
  }
  const active=group.find(g=>r.options[selected]&&samePlan(g.v,r.options[selected]))??group[0];
  const headers=[L("对照方案","對照方案","Schedules"),L("最高峰值","最高峰值","Worst peak"),L("新风量","鮮風量","Air"),L("预估冷耗差","預估冷耗差","Est. cooling Δ")];
  return {key:active.key,item:active.v,html:`<div class="rd-tbl">
    <div class="rd-cols rd-head">${headers.map((v,i)=>`<span>${v}<small>${["","ppm","m³","kWh"][i]}</small></span>`).join("")}</div>
    ${group.map(({v,key,label})=>`<button type="button" data-rd-plan="${key}" class="rd-cols" aria-pressed="${key===active.key}">
      <span>${label}</span><b>${num(v.worst,1)}</b><span>${fmt(v.volume)}</span><span class="rd-cost">${span(v.kwh)}</span></button>`).join("")}
  </div>`};
}

function stats(r,item) {
  const c=item.comfort;
  const earliest=Math.min(...item.paths.map(p=>p.crossing??Infinity));
  const stats=[
    [L("峰值范围","峰值範圍","Peak range"),[...new Set([num(Math.min(...item.paths.map(p=>p.stressPeak)),1),num(item.worst,1)])].join("–"),"ppm"],
    [L("首次超限","首次超限","First over limit"),Number.isFinite(earliest)?"+"+fmt(earliest):L("未超","未超","None"),Number.isFinite(earliest)?"min":""],
    [L("温湿度风险","溫濕度風險","T/RH at risk"),num(c?.riskMinutes),Number.isFinite(c?.riskMinutes)?"min":""]
  ];
  return `<div class="rd-stats">${stats.map(([label,value,unit])=>`<div><span>${label}</span><b>${value} <small>${unit}</small></b></div>`).join("")}</div>`;
}

function reserveLine(r,item){
  if(!Number.isFinite(item.plusOne))return "";
  const margin=r.target-item.plusOne;
  const label=margin<0?L("高于目标","高於目標","above target"):L("目标余量","目標餘量","headroom");
  return `<div class="rd-spare">
    <span>${L("再来 1 人","再來 1 人","One more person")} · ${L("同风量峰值","同風量峰值","Peak at same flow")} <b>${num(item.plusOne,1)} ppm</b></span>
    <span>${label} ${num(Math.abs(margin),1)} ppm${item.plusOneFloor?"":" · "+L("低于最低风量","低於最低風量","Below flow floor")}</span>
  </div>`;
}
function schedule(r,item){
  const points=item.flow.flatMap((q,i)=>i%10&&item.flow[i-1]===q?[]:[{q,t:r.slots[i].t}]);
  return `<div class="rd-flow" aria-label="L/s">${points.map(p=>`<span><small>${time(p.t)}</small><b>${fmt(p.q)}</b></span>`).join("")}</div>`;
}

function technical(r,item,row) {
  const g=r.grid;
  const limits=`${r.target} / ${r.limit} ppm`;
  return `<div class="rd-info">
    <p>${L("三种容积逐分钟复算，取负荷扰动与预测余量的较高值。阴影带","三種容積逐分鐘覆算，取負荷擾動與預測餘量的較高值。陰影帶","Minute peaks use the larger of load stress and forecast allowance. Shaded band")} · ${limits}</p>
    ${g?`<p>${L("每 10 分钟调节 · 步长","每 10 分鐘調節 · 步長","10 min · Step")} ${fmt(g.step)} L/s · ${fmt(g.count)} ${L("条候选曲线","條候選曲線","schedules")} · ${fmt(g.within)} ≤ ${r.limit} ppm · ${fmt(g.tight)} ≤ ${r.target} ppm</p>
    <p>${g.priced?L("达标方案先比冷耗，再比新风量。","達標方案先比冷耗，再比鮮風量。","On-target plans rank by cooling, then outdoor air."):L("分别按上限和目标选最少新风。","分別按上限和目標選最少鮮風。","Minimum airflow at each threshold.")}</p>
    ${g.reserve==null?"":`<p>${L("多 1 人仍达标的方案","多 1 人仍達標的方案","Plans meeting target with one more person")} · ${fmt(g.reserve)}</p>`}
    <p>${L("盘管电耗预估 · 基准","盤管電耗預估 · 基準","Est. coil electricity · Baseline")} ${r.baseline} L/s · ${L("正值表示用电增加。","正值表示用電增加。","Positive values mean higher consumption.")}</p>`:""}
    <button type="button" data-rd-csv>${L("导出分钟对照","匯出分鐘對照","Export minute data")} · CSV</button>
  </div>`;
}

export function dispatchCsv(r) {
  const rows=[["scenario","extra_people","arrival_utc","step_utc","duration_min","air_lps","load_people","stress_people","floor_lps","mixing_m3","co2_ppm","stress_ppm","target_ppm","limit_ppm","modelled_coil_delta_low_kwh_total","modelled_coil_delta_high_kwh_total","flags","step_added_people","arrival_delay_s","initial_floor_lps","method","one_more_worst_ppm","one_more_floor_met"]];
  const iso=t=>new Date(t).toISOString();
  for(const [k,item] of Object.entries(r.options))for(const path of item.paths)path.points.forEach((p,i)=>{
    const s=r.slots[i];
    rows.push([k,r.extra,r.arrival?iso(r.arrival):"",iso(p.t),s?.dt,item.flow[i],s?.n,s?.stressN,s?.floor,path.volumeM3,
      p.ppm,p.stress,r.target,r.limit,i===0?item.kwh?.low:null,i===0?item.kwh?.high:null,item.flags.join("|"),s?.added,s?.delaySeconds,s?.initialFloor,r.method,i===0?item.plusOne:null,i===0?item.plusOneFloor:null]);
  });
  return rows.map(line=>line.join(",")).join("\r\n")+"\r\n";
}

function seek(state,k) {
  const {host,item}=state;
  const plot=host.querySelector("[data-rd-plot]");
  const p=item.paths[0].points[k];
  const x=Number(plot.dataset.left)+(Number(plot.dataset.right)-Number(plot.dataset.left))*
    (p.t-state.r.slots[0].t)/(state.r.slots.at(-1).end-state.r.slots[0].t);
  state.index=k;
  host.querySelector("[data-rd-index]").value=k;
  host.querySelector("[data-rd-time]").textContent=time(p.t)+" HKT";
  host.querySelector("[data-rd-cursor]").setAttribute("transform","translate("+x+" 0)");
  const lines=plot.querySelectorAll(".rd-trace");
  const dots=plot.querySelectorAll("[data-rd-dot]");
  host.querySelectorAll("[data-rd-value]").forEach((out,j)=>{
    out.textContent=num(item.paths[j].points[k].stress,1);
    dots[j].setAttribute("cx",x);
    dots[j].setAttribute("cy",lines[j].getAttribute("d").split(/[ML]/)[k+1].split(" ")[1]);
  });
}
function bind(state) {
  const host=state.host;
  host.addEventListener("click",e=>{
    const key=e.target.closest("[data-rd-plan]")?.dataset.rdPlan;
    if(key){
      state.key=key;
      render(state);
      host.querySelector('[data-rd-plan][aria-pressed="true"]')?.focus({preventScroll:true});
    }
    if(e.target.closest("[data-rd-csv]")){
      const a=document.createElement("a");
      a.href=URL.createObjectURL(new Blob([dispatchCsv(state.r)],{type:"text/csv;charset=utf-8"}));
      a.download="ZB202-dispatch-"+state.r.slots[0].t+".csv";
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    }
  });
  bindDispatchChart(state);
}
export {chart as dispatchChart, schedule as dispatchSchedule};
export function bindDispatchChart(state) {
  const {host}=state;
  host.addEventListener("input",e=>{if(e.target.matches("[data-rd-index]"))seek(state,Number(e.target.value));});
  host.addEventListener("pointermove",e=>{
    const plot=e.target.closest("[data-rd-plot]");
    if(!plot||e.pointerType==="touch")return;
    const {left,width}=plot.getBoundingClientRect();
    const x=(e.clientX-left)/width*plot.viewBox.baseVal.width;
    const f=Math.max(0,Math.min(1,(x-plot.dataset.left)/(plot.dataset.right-plot.dataset.left)));
    seek(state,Math.round(f*state.item.flow.length));
  });
}

function render(state) {
  const {host,row,r}=state;
  const {key,item,html}=plans(r,row,state.key);
  state.item=item;
  state.key=key;
  const previous=host.querySelector("details")?.open;
  const when=r.extra && r.arrival<r.slots.at(-1).end ? " · +"+r.extra+" @ "+time(r.arrival):"";
  const note=item.flags.map(k=>holdReason(k,row)).filter(Boolean).join(" · ");
  const g=r.grid;
  const gridNote=!g?(row.climate?.system==="dedicated"?L("切换至混风模式对比方案","切換至混風模式對比方案","Switch to mixed air to compare plans"):""):
    !g.within?L("暂无符合风量、调速和 CO₂ 上限的方案","暫無符合風量、調速和 CO₂ 上限的方案","No plan meets airflow, ramp and CO₂ limits"):
    !g.priced?L("冷耗暂缺 · 按风量比较","冷耗暫缺 · 按風量比較","Cooling unavailable · Comparing airflow"):
    !g.tight?L("暂无达到目标的方案","暫無達到目標的方案","No plan meets the target"):"";
  host.innerHTML=`<div class="rd-heading"><div><span>${dateTime(r.slots[0].t)} HKT${when} · ${L("新风试算","鮮風試算","Airflow estimate")}</span>
    <h2>${message(r,item)}</h2></div><span>${L("目标 / 上限","目標 / 上限","Target / limit")}<b>${r.target} / <span class="rd-limit">${r.limit} ppm</span></b></span></div>
    ${stats(r,item)}
    <div class="rd-grid"><div data-rd-chart></div><div>${html}
    <div class="rd-flow-label">${L("计划新风量","計劃鮮風量","Planned airflow")} · L/s</div>${schedule(r,item)}</div></div>
    ${reserveLine(r,item)}
    ${gridNote?`<p class="rd-note">${gridNote}</p>`:""}
    <div class="rd-end">${note?`<span>${note}</span>`:""}<details ${previous?"open":""}><summary>${L("计算依据与导出","計算依據與匯出","Method and export")}</summary>${technical(r,item,row)}</details></div>`;
  const chartHost=host.querySelector("[data-rd-chart]");
  state.index=Math.min(state.index??item.flow.length,item.flow.length);
  chartHost.innerHTML=chart(r,item,chartHost.clientWidth,state.index);
}
export function mountDispatch(host,row,assumptions) {
  const r=calculate(row,assumptions);
  if(!r){
    const state=states.get(host);
    if(state){state.row=null;state.r=null;state.item=null;state.index=null;}
    host.hidden=true;host.replaceChildren();return;
  }
  host.hidden=false;
  let state=states.get(host);
  if(!state){
    state={host,key:"current"};
    states.set(host,state);
    bind(state);
  }
  const width=host.clientWidth,lang=getLang();
  if(state.row===row && state.width===width && state.lang===lang)return;
  if(state.row?.method!==row.method || state.row?.projection?.extraPeople!==row.projection.extraPeople)state.key="current";
  Object.assign(state,{r,row,width,lang});
  render(state);
}

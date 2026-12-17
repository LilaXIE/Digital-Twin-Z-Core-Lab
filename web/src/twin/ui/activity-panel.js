import { clockTime, dateTime } from "../i18n.js";
import { icon } from "./dom.js";
import { downloadCsv } from "./export.js";
import { dispatchSchedule } from "./robust-panel.js";
import { L,fmt,rangeText as span,strategy,status,nextStep,askMinutes,axisName,splitText } from "./activity-state.js";

const tab=(k,id,text,active)=>`<button type="button" data-ac-${k}="${id}" aria-pressed="${String(active)}">${text}</button>`;
const at=(p,m)=>clockTime(p.start+m*60000);
const label=(item,x)=>item===x.baseline?L("原固定风量","原固定風量","Fixed baseline"):
  item.method?strategy(item.method,x):item.asyncMinutes?L("预读","預讀","Pre-read")+" "+item.asyncMinutes+" min":L("全程优化","全程最佳化","Full duration");
const note=(item,x)=>item===x.best?L("满足目标","滿足目標","Meets target"):
  item===x.baseline?"":item.status==="target"?L("通过","通過","Pass"):"";
const peakName=()=>L("预估峰值","預估峰值","Est. peak");
const heads=()=>[peakName()+" · ppm",L("新风","鮮風","Air")+" · m³",L("通过","通過","Pass")];
const decision=s=>{
  const {item,x,method}=s.activity;
  const subtitle=strategy(method,s.win.a)+" · "+status(item);
  return `<div class="ac-decision" aria-live="polite"><div><span>${subtitle}</span>
    <strong>${splitText(item)}</strong></div>
    <div class="ac-peak" data-peak="${item.status}"><span>${peakName()}</span><b>${fmt(item.worst)} <small>ppm</small></b></div>
    <p>${nextStep(s)} ${item.margin>=0&&item.margin<5?L("目标余量 ","目標餘量 ","Margin ")+fmt(item.margin)+L(" ppm"," ppm"," ppm"):""}</p></div>`;
};
export function activityControls(s){
  const {plan:p,activity:{x}}=s;
  const flex=[0,15,30].filter(m=>m<=p.duration-30);
  return `<div class="ac-choices">
    <div><span>${L("会前预读上限","會前預讀上限","Max pre-reading")}</span>
      <div class="rd-switch" style="--n:${flex.length}">${flex.map(m=>tab("flex",m,m?m+" min":L("不预读","不預讀","None"),x.flex===m)).join("")}</div></div>
    <div><span>${L("新风量偏差","鮮風量偏差","Flow variation")}</span>
      <div class="rd-switch">${[5,10,20].map(v=>tab("spread",v,"±"+v+"%",x.spread===v)).join("")}</div></div>
    </div>`;
}
export function activityTabs(s){
  const options=[
    ["plan",L("活动方案","活動方案","Options")],
    ["methods",L("控制对比","控制對比","Controls")],
    ["checks",L("现场核查","現場核查","Checks")],
    ["expert",L("原时长试算","原時長試算","Original")]];
  return `<div class="ac-tabs rd-switch" role="group" aria-label="${L("预演内容","預演內容","Analysis")}">${options.map(([id,name])=>tab("view",id,name,s.section===id)).join("")}</div>`;
}
function scenarios(s,methods){
  const {x,selected,item}=s.activity;
  const list=methods?s.policies:[x.baseline,...x.options];
  const intro=methods?L("在场","在場","On site")+" · "+selected.duration+" min":
    L("原新风预算","原鮮風預算","Air budget")+" · "+fmt(x.budget)+" m³";
  return `<div class="ac-comparison">
    <div class="ac-row ac-head"><span>${intro}</span>${heads().map(h=>`<span>${h}</span>`).join("")}</div>
    ${list.map(entry=>{
      const name=methods?strategy(entry.method,s.win.a):label(entry,x);
      const text=methods?status(entry):note(entry,x);
      const chosen=methods?entry===item:entry===selected;
      return `<button type="button" class="ac-row" data-ac-${methods?"method":"pick"}="${methods?entry.method:entry===x.baseline?"base":entry.duration}" aria-pressed="${chosen}">
        <span>${name}${text?`<small>${text}</small>`:""}</span><b>${fmt(entry.worst)}</b>
        <span>${fmt(entry.volume)}</span><span>${entry.passes}/${entry.total}</span></button>`;
    }).join("")}
  </div>`;
}
function climateInfo(s){
  const {climate:c,item}=s.activity;
  const fixed=s.win.a.existingLps*item.duration*.06;
  const airDelta=item.volume-fixed;
  const relative=(airDelta>.05?"+":"")+fmt(airDelta);
  const comparison=c.perM3===null?"":c.perM3===0?`<p class="ac-note">${L("预计新风冷负荷为零","預計鮮風冷負荷為零","Estimated fresh-air cooling load · 0")}</p>`:`<p>${L("新风冷却电耗预估","鮮風冷卻電耗預估","Est. outdoor-air cooling energy")} ·
    ${(c.perM3*item.volume).toFixed(3)} kWh · Δh ${fmt(c.deltaH)} kJ/kg · COP ${fmt(c.cop)} · ${dateTime(c.weatherAt)} HKT</p>`;
  return `<div class="ac-climate"><span>${L("现场温湿度预测","現場溫濕度預測","Site forecast")}</span><b>${c.temp?span(c.temp)+" °C · "+span(c.rh)+"% RH":L("数据不足","數據不足","Incomplete")}</b></div>
    <div class="ac-climate ac-air"><span>${L("较同期固定新风","較同期固定鮮風","Air vs fixed · same period")}</span><b>${relative} m³ · ${item.duration} min</b></div>
    ${comparison}`;
}

function chart(s){
  const {plan:p,activity:{x,item}}=s;
  const full=x.baseline.envelope;
  const measured=item.envelope;
  const nominal=measured.map((v,i)=>({t:v.t,ppm:Math.max(...item.paths.map(a=>a.points[i].ppm))}));
  const available=s.host.clientWidth;
  const w=Math.max(200,Math.min(710,available>=900?(available-30)/2:available-2)),h=w<350?145:155;
  const left=32,right=w-14;
  const xAt=i=>left+i/p.duration*(right-left);
  const top=10;
  const lo=Math.max(0,Math.floor((Math.min(...[...full,...nominal].map(y=>y.ppm),x.target)-12)/50)*50);
  const hi=Math.ceil((Math.max(x.baseline.worst,item.worst,x.limit)+10)/50)*50;
  const yAt=v=>top+(hi-v)/(hi-lo)*(h-top);
  const path=pts=>pts.map((point,i)=>(i?"L":"M")+xAt(i).toFixed(1)+" "+yAt(point.ppm).toFixed(2)).join("");
  const times=Array.from({length:w<370?3:5},(_,i)=>Math.round(i*p.duration/(w<370?2:4)));
  const ticks=[x.target,x.limit,lo,hi];
  for(let v=lo+50;v<hi;v+=50)if(v%100===0)ticks.push(v);
  const labels=ticks.filter((v,i)=>!ticks.slice(0,i).some(n=>Math.abs(yAt(n)-yAt(v))<13));
  const selected=path(measured);
  const moment=Math.min(s.acIndex??item.duration,p.duration);
  const lines=[L("原固定 · 最坏","原固定 · 最壞","Fixed · worst"),L("所选 · 最坏","所選 · 最壞","Selected · worst"),L("所选 · 名义","所選 · 名義","Selected · nominal")];
  const series=[full,measured,nominal];
  const title=L("逐分钟浓度对比","逐分鐘濃度對比","Minute-by-minute CO₂");
  return `<div class="ac-chart">
    <div class="ac-plot-title"><b>CO₂ · ppm</b><span data-ac-time>${at(p,moment)} HKT</span></div>
    <svg data-ac-plot data-left="${left}" data-right="${right}" viewBox="0 0 ${w} ${h+27}" role="img" aria-label="${title}">
      <rect x="${left}" y="${yAt(x.limit)}" width="${right-left}" height="${yAt(x.target)-yAt(x.limit)}" class="rd-zone"/>
      ${labels.map(v=>`<path class="${v===x.limit?"rd-ceiling":v===x.target?"rd-target":"rd-guide"}" d="M${left} ${yAt(v)}H${right}"/><text class="rd-axis" x="${left-5}" y="${yAt(v)+4}" text-anchor="end">${v}</text>`).join("")}
      ${times.map((m,i)=>`<text class="rd-axis" x="${i===times.length-1?w-1:xAt(m)}" y="${h+17}" text-anchor="${i===times.length-1?"end":"middle"}">${at(p,m)}</text>`).join("")}
      <path class="ac-band" d="${selected} ${nominal.slice().reverse().map((v,i)=>`L${xAt(item.duration-i).toFixed(1)} ${yAt(v.ppm).toFixed(2)}`).join(" ")} Z"/>
      ${series.map((a,i)=>`<path class="ac-curve ac-c${i}" d="${path(a)}"/>`).join("")}
      <path data-ac-cursor class="rd-cursor" d="M${xAt(moment)} ${top}V${h}"/>
    </svg>
    <input data-ac-index aria-label="${title}" type="range" min="0" max="${p.duration}" step="1" value="${moment}">
    <div class="ac-legend">${lines.map((name,i)=>`<span class="ac-c${i}">${name} <b data-ac-y="${i}">${fmt(series[i][moment]?.ppm)}</b></span>`).join("")}</div>
    <div class="rd-flow-label">${L("计划新风量","計劃鮮風量","Planned airflow")} · L/s</div>
    ${dispatchSchedule(p.r,item)}
  </div>`;
}

export function moveCursor(s,m){
  const {plan:p,activity:{x,item},host}=s;
  const display=host.querySelector("[data-ac-plot]");
  if(!display)return;
  m=s.acIndex=Math.min(p.duration,Math.max(0,Math.round(m)));
  const left=Number(display.dataset.left),right=Number(display.dataset.right);
  const xpos=left+(right-left)*m/p.duration;
  const trace=display.querySelector("[data-ac-cursor]");
  trace.setAttribute("d",trace.getAttribute("d").replace(/^M[^ ]+/,"M"+xpos));
  host.querySelector("[data-ac-time]").textContent=at(p,m)+" HKT";
  host.querySelector("[data-ac-index]").value=m;
  const series=[x.baseline.envelope[m]?.ppm,item.envelope[m]?.ppm,m>item.duration?null:Math.max(...item.paths.map(a=>a.points[m].ppm))];
  host.querySelectorAll("[data-ac-y]").forEach((el,i)=>{el.textContent=fmt(series[i]);});
}

function checks(s){
  const {plan:p,activity:{x,item}}=s;
  const point=item.witness;
  const call=item.axes.find(v=>v.cross);
  const why={
    arrival:L("入场前复测 CO₂。","入場前覆測 CO₂。","Recheck CO₂ before entry."),
    volume:L("核对无人时段的 CO₂ 衰减。","核對無人時段的 CO₂ 衰減。","Check CO₂ decay when vacant."),
    flow:L("测量实际新风量。","量度實際鮮風量。","Measure outdoor airflow.")
  };
  return `<div class="ac-evidence">
    <h3>${L("影响 CO₂ 峰值的因素","影響 CO₂ 峰值的因素","What affects peak CO₂?")}</h3>
    <p>${call?why[call.key]:L("各项单独变化均未跨线。","各項單獨變化均未跨線。","No single change crosses the target.")}</p>
    ${item.axes.map(a=>`<div class="ac-check-row"><span>${axisName(a.key)}</span><b>${fmt(a.low)}–${fmt(a.high)} ppm</b><small>${a.cross?L("跨过目标","跨過目標","Crosses target"):L("未跨线","未跨線","No crossing")}</small></div>`).join("")}
    <p class="ac-note">${L("最不利组合","最不利組合","Worst combination")} ·
      ${at(p,point.minute)} HKT · ${axisName("arrival")} ${fmt(point.initial)} ppm · ${point.volumeM3} m³ · ${fmt(100*point.factor)}% ${axisName("flow")}</p>
    <div class="ac-split">${item.tests.map(t=>`<span>±${t.spread}%<b>${fmt(t.worst)} ppm</b>${t.status==="floor"?L("新风不足","鮮風不足","Below floor"):t.worst<=x.target?L("目标内","目標內","On target"):t.worst>x.limit?L("超过上限","超過上限","Over limit"):L("高于目标","高於目標","Above target")}</span>`).join("")}</div>
    <div class="ac-alternatives ac-investigate">
      <button type="button" data-ac-decay>${icon("ph-sliders-horizontal")}${L("核对无人衰减","核對無人衰減","Review decay")}</button>
      <button type="button" data-ac-investigate>${icon("ph-magnifying-glass")}${L("调查 CO₂ 历史","調查 CO₂ 歷史","Investigate CO₂")}</button>
    </div>
    <h3>${L("BIM 实时测点","BIM 即時測點","Live BIM sensors")}</h3>
    <div class="ac-sensors">${s.sensors.map(v=>`<button type="button" data-ac-sensor="${v.id}">${v.id}<b>${fmt(v.value)} ppm</b><small>${v.at?clockTime(v.at)+" HKT":L("未采用","未採用","Excluded")}</small></button>`).join("")}</div>
    <p class="ac-note">${x.sensors?L("当前中位数","目前中位數","Current median")+" "+fmt(x.sensors.median)+" ppm · "+L("逐点剔除后","逐點剔除後","Leave-one-out")+" "+fmt(x.sensors.low)+"–"+fmt(x.sensors.high)+" ppm":L("有效测点不足 3 个","有效測點不足 3 個","Fewer than 3 valid sensors")}
    </p>
  </div>`;
}

export function activityBody(s,opened){
  const {plan:p,win:w,activity:{item,x}}=s;
  const methods=s.section==="methods";
  const papers=methods&&s.evidence&&item.method?`<details class="ac-papers" ${s.papersOpen?"open":""}><summary>${strategy(item.method,w.a)} · ${L("研究依据","研究依據","Research basis")}</summary>
    ${s.evidence(item.method)}</details>`:"";
  const arrival=item.ceiling!==null?L("入场复核","入場覆核","Arrival check")+" ≤ "+item.ceiling+" ppm":L("入场阈值暂缺","入場閾值暫缺","Arrival threshold unavailable");
  const tools=`<div class="ac-tools">
    <button type="button" data-mp-ask>${icon("ph-sparkle")}${L("问助手","問助手","Ask assistant")}</button>
    <button type="button" data-ac-csv>${icon("ph-download-simple")}CSV</button></div>`;
  return `<div class="ac-body">${decision(s)}${timeComparison(s)}
    ${s.section==="checks"?checks(s):`<div class="ac-grid">
      <div>${scenarios(s,methods)}
      <div class="ac-line">${arrival}</div></div>${chart(s)}</div>`}
    ${papers}${climateInfo(s)}
    <details class="ac-basis" ${opened?"open":""}><summary>${L("计算依据","計算依據","Method")}</summary>
      <p>${L("计划","計劃","Schedule")} · ${dateTime(w.issue)} HKT ${w.forecast?" · "+L("现场预测","現場預測","Forecast")+" "+dateTime(w.forecast)+" HKT":""}</p>
      <p>${L("入场情景","入場情境","Starting cases")} · ${[p.initial,...p.sensitivity.map(k=>k.ppm)].map(fmt).join(" / ")} ppm · 190 / 235 / 280 m³ · ±${x.spread}%
      </p>
      <p>${L("CO₂ 达标且新风量不低于下限。优先保留在场时长，再减少新风总量。","CO₂ 達標且鮮風量不低於下限。優先保留在場時長，再減少鮮風總量。","Passes meet CO₂ and minimum airflow targets. Longer sessions rank first, then lower air volume.")}</p>
      <p>${L("各情景按同一风量曲线复算，项目优化器采用线性风阀假设。","各情境按同一風量曲線覆算，項目最佳化器採用線性風閥假設。","Each plan uses a fixed flow schedule across scenarios. The site optimizer assumes a linear damper.")}</p>
    </details>
    ${tools}</div>`;
}

export function exportActivity(s){
  const {plan:p,activity:{x,item},win:w}=s;
  const rows=[];
  const iso=t=>new Date(t).toISOString();
  for(const u of [x.baseline,...x.options,...s.policies]){
    for(const c of u.replay)rows.push([iso(w.issue),w.forecast?iso(w.forecast):null,iso(p.start),p.people,p.duration,
      u.duration,u===x.baseline?"original":u.method??"optimized",u===item,x.flex,x.spread,x.target,x.limit,
      c.initial,c.volumeM3,c.factor,c.peak,c.floorMet,u.rampMet,u.budgetMet,u.volume,u.ceiling,u.flow.join(" ")]);
  }
  downloadCsv("ZB202-activity-"+iso(p.start).slice(0,16).replace(":","")+"Z.csv",
    ["schedule_utc","forecast_utc","start_utc","total_people","requested_min","together_min","simulation","selected","max_prep_min","spread_pct","target_ppm","limit_ppm","arrival_ppm","volume_m3","flow_factor_capped_at_max","peak_ppm","floor_met","ramp_met","budget_met","nominal_air_m3","check_ppm","nominal_lps_each_min"],rows);
}

export function timeComparison(s){
  if(s.section!=="plan")return "";
  const prep=askMinutes(s);
  const actions=`<div class="ac-alternatives">
    ${prep?`<button type="button" data-ac-consent="${prep}">${L("可预读","可預讀","Allow")} ${prep} min</button><button type="button" data-ac-consent="0">${L("保持全程","保持全程","Stay together")}</button>`:""}
    <button type="button" data-ac-find aria-expanded="${!!s.times}">${icon("ph-calendar-blank")}
      ${s.times?L("收起时段","收起時段","Hide times"):L("比较其他时段","比較其他時段","Compare times")}</button>
    </div>`;
  const times=s.times;
  if(!times)return actions;
  if(times.loading||times.error)return actions+`<p class="ac-note" role="status">${times.error?
    L("时段有变，收起后重试。","時段有變，收起後重試。","Times changed. Close and retry."):
    L("正在核对预约与预测…","正在核對預約與預測…","Checking bookings and forecasts…")}</p>`;
  const count=(times.invalid?L("数据不足","數據不足","Unsupported")+" "+times.invalid+" · ":"")+L("已比较","已比較","Checked")+" "+times.checked+" · "+L("预约冲突","預約衝突","Conflicts")+" "+times.conflicts+
    " · "+L("满足 CO₂ 和风量条件","滿足 CO₂ 和風量條件","Meet CO₂ and flow checks")+" "+times.options.length;
  return actions+`<div class="ac-times"><p role="status">${count}</p>
    ${times.options.slice(0,3).map(v=>{
      const label=v.climate?.outside===false?L("温湿度区间内","溫濕度區間內","Thermal band"):v.climate?.outside?L("温湿度偏离","溫濕度偏離","Outside band"):L("温湿度待核","溫濕度待核","Check climate");
      return `<button type="button" data-ac-time-choice="${v.start}">
        <span><b>${clockTime(v.start)}–${clockTime(v.start+v.duration*60000)}</b><small>${v.duration} min · ${label}</small></span>
        <span>${fmt(v.worst)} ppm <small>${fmt(v.volume)} m³</small></span>${icon("ph-caret-right")}</button>`;
    }).join("")}
  </div>`;
}

import { getLang, dateTime, clockTime } from "../i18n.js";
import { data } from "../data/store.js";
import { activityBody,activityTabs,activityControls,moveCursor,exportActivity } from "./activity-panel.js";
import { renderActivityRecords } from "./activity-records.js";
import { liveInputs, choice, explainActivity, payload } from "./activity-state.js";
import { openEvidence } from "./open-evidence.js";
import { emit } from "../state.js";
import { thresholds } from "../config/site.js";
import { planMeeting, peopleMax, durations } from "../data/meeting-plan.js";
import { dispatchChart, dispatchSchedule, bindDispatchChart } from "./robust-panel.js";
import { downloadCsv } from "./export.js";

if(import.meta.env?.MODE) void import("../styles/meeting-planner.css");

const L=(zh,hant,en)=>({zh,"zh-Hant":hant,en})[getLang()]??en;
const states=new WeakMap();
const fmt=n=>Number.isFinite(n)?String(+n.toFixed(1)):"—";
const count=n=>n.toLocaleString("en-US");
const iso=t=>new Date(t).toISOString();
const delta=n=>(n>.05?"+":"")+fmt(n);
const match=(a,b)=>a.flow.every((q,i)=>Math.abs(q-b.flow[i])<1e-6);

function exportPlan({plan:p,win:w,key}){
  const header=["mode","selected","schedule","schedule_issue_utc","forecast_issue_utc","meeting_start_utc","meeting_end_utc",
    "total_people","start_source","initial_ppm","outdoor_ppm","generation_lps_person","baseline_lps","volume_m3","step_utc",
    "oa_lps_next_minute","co2_ppm","target_ppm","limit_ppm","max_initial_for_target_ppm","max_initial_for_limit_ppm",
    "one_more_peak_ppm","one_more_floor_met","schedule_inferred","one_more_max_initial_target_ppm","target_initial_below_outdoor","limit_initial_below_outdoor","one_more_initial_below_outdoor"];
  const rows=[];
  // An inverse solution below outdoor CO₂ is not an actionable concentration.
  const below=q=>Number.isFinite(q)?q<w.a.outdoorPpm:null;
  const display=q=>below(q)?null:q;
  for(const [k,item] of Object.entries(p.r.options))for(const path of item.paths)path.points.forEach((pt,i)=>{
    rows.push(["scenario_only",k===key,k,iso(w.issue),p.high||p.alternative||p.slot.source==="forecast"?iso(w.forecast):null,
      iso(p.start),iso(p.end),p.people,p.high?"forecast_p80_upper":p.alternative?"forecast":p.slot.source,p.initial,w.a.outdoorPpm,
      w.a.generationLpsPerPerson,p.r.baseline,path.volumeM3,iso(pt.t),item.flow[i],pt.ppm,p.r.target,p.r.limit,
      display(p.ceilings[k].target),display(p.ceilings[k].limit),item.plusOne,item.plusOneFloor,w.inferred,display(p.ceilings[k].spare),
      below(p.ceilings[k].target),below(p.ceilings[k].limit),below(p.ceilings[k].spare)]);
  });
  downloadCsv("ZB202-CO2-"+iso(p.start).slice(0,16).replace(":","")+"Z.csv",header,rows);
}

function field(k,title,list,current,disabled=false){
  const options=list.map(([v,label])=>`<option value="${v}" ${current===v?"selected":""}>${label}</option>`).join("");
  return `<label><span>${title}</span><select data-mp-field="${k}" ${disabled?"disabled":""}>${options}</select></label>`;
}

function controls(w,p) {
  const {slot,start,people,duration,high}=p;
  const starts=w.starts.map(s=>[s.t,clockTime(s.t)]);
  const loads=Array.from({length:peopleMax},(_,i)=>[i+1,i+1]);
  const minutes=durations.filter(m=>start+m*60000<=w.stop).map(m=>[m,m+" min"]);
  const opening=slot.source==="restart";
  const bases=[[0,(opening?L("开机","開機","Restart"):L("预测","預測","Forecast"))+" "+fmt(slot.ppm)]];
  if(slot.alternative!==null)bases.push([2,L("预测","預測","Forecast")+" "+fmt(slot.alternative)]);
  if(slot.upper!==null)bases.push([1,L("偏高","偏高","High")+" "+fmt(slot.upper)]);
  return `<div class="mp-fields">
    ${field("start",L("入场时间","入場時間","Arrival")+" · HKT",starts,start)}
    ${field("people",L("假设总人数","假設總人數","Total people"),loads,people)}
    ${field("duration",L("总时长","總時長","Total time"),minutes,duration)}
    ${field("high",L("入场 CO₂","入場 CO₂","Initial CO₂")+" · ppm",bases,p.alternative?2:+high,bases.length===1)}
  </div>`;
}

function compare(state) {
  const {r,key}=state;
  const labels={
    current:L("固定","固定","Fixed")+" "+r.baseline+" L/s",
    volume:L("守住","守住","Meet")+" "+r.limit,
    target:L("守住","守住","Meet")+" "+r.target,
    reserve:L("预留 1 人","預留 1 人","One spare")
  };
  const groups=[];
  for(const [id,item] of Object.entries(r.options)){
    const g=groups.find(v=>match(v.item,item));
    if(g)g.ids.push(id);
    else groups.push({id,item,ids:[id]});
  }
  const extra=Number.isFinite(r.current.plusOne);
  const heads=[[L("方案","方案","Schedule"),""],[L("最高值","最高值","Peak"),"ppm"],[L("新风量","鮮風量","Air"),"m³"],
    extra?[L("多 1 人","多 1 人","+1 peak"),"ppm"]:[L("上限余量","上限餘量","Margin"),"ppm"]];
  return `<div class="rd-tbl"><div class="rd-cols rd-head">${heads.map(([label,unit])=>`<span>${label}<small>${unit}</small></span>`).join("")}</div>
    ${groups.map(({id,item,ids})=>`<button type="button" data-mp-key="${id}" class="rd-cols" aria-pressed="${ids.includes(key)}">
      <span>${ids.map(i=>labels[i]).join(" · ")}</span><b>${fmt(item.worst)}</b><span>${fmt(item.volume)}</span>
      <span>${extra?fmt(item.plusOne)+(item.plusOneFloor?"":"*"):delta(r.limit-item.worst)}</span></button>`).join("")}
    </div>`;
}

function sensitivityText(p,key){
  const values=p.sensitivity.map(row=>fmt(row.ppm)+" → "+fmt(row.peaks[key]));
  if(!values.length)return "";
  return L("保持所选风量，换一个起点看峰值","保持所選風量，換一個起點看峰值","Same flow, other starts → peaks")+" · "+values.join(" / ")+" ppm";
}

function arrival(state){
  const {item,key,plan:p,r,win:w}=state;
  const goal=key==="volume"||key==="current"&&item.worst>r.target+1e-6?"limit":"target";
  const reserve=key==="reserve";
  const ceiling=reserve?p.ceilings[key].spare:p.ceilings[key][goal],target=r[goal];
  const below=ceiling<w.a.outdoorPpm;
  const note=below?
    L("所需起点低于假设室外浓度。请调整人数或时长。","所需起點低於假設室外濃度。請調整人數或時長。","Required start below assumed outdoor CO₂. Try fewer people or less time."):
    p.initial>ceiling?
    L("预计起点已超过复核线，请换方案或调整人数。","預計起點已超過覆核線，請換方案或調整人數。","Above the check threshold. Change schedule or group size."):
    L("实测高于此值时，请重新试算。","實測高於此值時，請重新試算。","Recalculate if the measured starting value is higher.");
  return `<div class="mp-check"><span>${L("入场复核","入場覆核","Arrival check")} · ${p.people+Number(reserve)} ${L("人","人","people")} · ≤ ${target} ppm</span>
    <b>${below?"—":ceiling+" ppm"}</b><span>${note}</span>
    ${p.sensitivity.length?`<span class="mp-other">${sensitivityText(p,key)}</span>`:""}</div>`;
}

function warning(state){
  const {pm,overlap}=state;
  const msg=pm===null?L("暂缺有效 PM₂.₅ 读数，入场前需核实。","暫缺有效 PM₂.₅ 讀數，入場前需核實。","No current PM₂.₅ reading. Verify before entry."):
    pm>thresholds.pm25.poorAbove?L("当前 PM₂.₅","目前 PM₂.₅","Current PM₂.₅")+" "+fmt(pm)+" µg/m³ · "+
      L("单点偏高，待独立复测。请勿据此预演减少通风。","單點偏高，待獨立複測。請勿據此預演減少通風。","High single-sensor reading. Verify independently before considering any reduction in ventilation."):"";
  return `${overlap?`<p class="mp-conflict">${L("此时段已有预约，请把已预约人员计入总人数。","此時段已有預約，請把已預約人員計入總人數。","An existing booking overlaps. Include everyone in the total.")}</p>`:""}
    ${msg?`<div class="mp-alert"><span>${msg}</span><button type="button" data-mp-verify>${L("查读数","查讀數","Check sensor")}</button></div>`:""}`;
}

function basis(state){
  const {win:w,plan:p,r}=state;
  const g=r.grid;
  const src=p.high?L("预测 80% 区间上沿的敏感性试算，不代表超限概率。","預測 80% 區間上沿的敏感度試算，不代表超限概率。","High start uses the upper edge of the 80% forecast interval. It gives no exceedance probability."):
    !p.alternative&&p.slot.source==="restart"?L("开机浓度由停机期质量平衡估算。","開機濃度由停機期質量平衡估算。","Start derived from the off-hours mass balance."):
    L("入场浓度取已发布的现场预测。","入場濃度取已發出的現場預測。","Starting CO₂ uses the issued site forecast.");
  const temperatures=[p.slot.temp===null?"":fmt(p.slot.temp)+" °C",p.slot.rh===null?"":fmt(p.slot.rh)+"% RH"].filter(Boolean);
  const sourceTime=L("运行计划","運行計劃","Schedule")+" "+dateTime(w.issue)+(w.forecast?" · "+L("预测","預測","Forecast")+" "+dateTime(w.forecast):"");
  return `<div class="rd-info">
    <p>${sourceTime} HKT. ${src} ${L("预报时点之间采用线性插值。","預報時點之間採用線性插值。","Values between forecast timestamps are linearly interpolated.")}</p>
    ${temperatures.length?`<p>${L("入场时的环境预报","入場時的環境預報","Ambient forecast on arrival")} · ${temperatures.join(" · ")}. ${L("未模拟本次人员和风量变化对温湿度的影响。","未模擬本次人員和風量變化對溫濕度的影響。","Thermal response to this group and airflow is unmodelled.")}</p>`:""}
    <p>${L("恒定人数，沿用项目室外浓度与人均产生率","固定人數，沿用項目室外濃度與人均產生率","Constant group size, project outdoor concentration and per-person generation")} · ${w.a.outdoorPpm} ppm · ${w.a.generationLpsPerPerson} L/s. ${L("按 3 种混合容积逐分钟复算，阴影为目标至上限。","按 3 種混合容積逐分鐘複算，陰影為目標至上限。","Three mixing volumes checked every minute. Shading spans target to limit.")}</p>
    <p>${L("每 10 分钟调节，步长","每 10 分鐘調節，步長","10-minute blocks, step")} ${fmt(g.step)} L/s · ${count(g.count)} ${L("条可选曲线，按各阈值筛选最少新风。","條可選曲線，按各閾值篩選最少鮮風。","eligible schedules, minimising air at each threshold.")} ${count(g.within)} ≤ ${r.limit} ppm · ${count(g.tight)} ≤ ${r.target} ppm.</p>
    <p>${L("人数只按 1–10 人内的 CO₂ 和最低风量验算，不能作为场地核定人数。入场复核值取各分钟与三种容积允许起点的最小值，向下取整。","人數只按 1–10 人內的 CO₂ 和最低風量驗算，不能作為場地核定人數。入場覆核值取各分鐘與三種容積允許起點的最小值，向下取整。","People counts test CO₂ and minimum airflow for groups of 1–10 only. They do not establish occupancy limits. Arrival checks round down the lowest admissible start across volumes and minutes.")}</p>
    <button type="button" data-mp-csv>${L("导出逐分钟对照","匯出逐分鐘對照","Export minute data")} · CSV</button></div>`;
}

function render(state){
  const {host,win:w,plan:p,r}=state;
  const item=state.item=r.options[state.key];
  const flow=item.volume-r.current.volume,peak=item.worst-r.current.worst;
  const subtitle=w.off?L("停机中 · 下次运行","停機中 · 下次運行","AHU off · Next run"):L("本次运行至","本次運行至","Running until");
  const run=(w.off?clockTime(w.start)+"–":"")+clockTime(w.stop);
  const comparison=item.floorMinutes?L("低于最低风量","低於最低風量","Below minimum flow"):
    item.worst>r.limit+1e-6?L("超过上限","超過上限","Above limit"):
    item.worst>r.target+1e-6?L("高于目标","高於目標","Above target"):
    L("达到目标","達到目標","On target");
  const metrics=[
    [L("三种容积最高值","三種容積最高值","Peak across volumes"),fmt(item.worst),"ppm"],
    [L("较固定风量","較固定風量","Peak vs fixed"),delta(peak),"ppm"],
    [L("新风总量变化","鮮風總量變化","Air vs fixed"),delta(flow),"m³"]
  ];
  const opened=host.querySelector(".rd-end details")?.open;
  const details=host.querySelector(".ac-basis")?.open;
  state.papersOpen=host.querySelector(".ac-papers")?.open;
  const expert=state.section==="expert"||!state.activity;
  const sensors=state.activity?.x.sensors;
  const live=sensors?L("当前","目前","Now")+" CO₂ "+fmt(sensors.median)+" ppm · "+sensors.count+"/5":L("有效测点不足","有效測點不足","Limited sensors");
  const focused=host.contains(document.activeElement)?document.activeElement.dataset:{};
  const header=`<div class="rd-heading"><div>
      <span>${subtitle} ${run}${w.inferred?" · "+L("推定时段","推定時段","Inferred hours"):""}</span>
      <h2>${dateTime(p.start)}–${clockTime(!expert?p.start+state.activity.item.duration*60000:p.end)} · ${p.people} ${L("人","人","people")}</h2></div>
      <span>${live}<b>${L("目标 / 上限","目標 / 上限","Target / limit")} ${r.target} / ${r.limit} ppm</b></span></div>
    ${controls(w,p)}${!expert?activityControls(state):""}${warning(state)}
    ${state.activity?activityTabs(state):""}`;
  if(!expert){
    host.innerHTML=header+activityBody(state,details);
    if(focused.mpField)host.querySelector('[data-mp-field="'+focused.mpField+'"]')?.focus({preventScroll:true});
    if(focused.acIndex!==undefined)host.querySelector("[data-ac-index]")?.focus({preventScroll:true});
    return;
  }
  host.innerHTML=header+`
    <div aria-live="polite" class="mp-verdict"><strong>CO₂ · ${comparison}</strong>
      <span class="mp-capacity"><span>${L("固定","固定","Fixed")} ${r.baseline} L/s</span>
      <span>≤ ${r.target} ppm · ${p.capacity.target} ${L("人","人","people")}</span>
      <span>≤ ${r.limit} ppm · ${p.capacity.limit} ${L("人","人","people")}</span></span></div>
    <div class="rd-stats">${metrics.map(([label,value,unit])=>`<div><span>${label}</span><b>${value} <small>${unit}</small></b></div>`).join("")}</div>
    <div class="rd-grid"><div data-rd-chart></div><div>${compare(state)}
      <div class="rd-flow-label">${L("所选新风曲线","所選鮮風曲線","Selected air schedule")} · L/s</div>
      ${dispatchSchedule(r,item)}</div></div>
    ${Object.values(r.options).some(i=>i.plusOneFloor===false)?`<p class="rd-note">* ${L("增员后低于最低风量","增員後低於最低風量","Below flow minimum after the extra arrival")}</p>`:""}
    ${arrival(state)}
    <button type="button" data-mp-ask>${L("让助手解释这套方案","讓助手解釋這套方案","Explain this schedule")}</button>
    <div class="rd-end"><span>${L("仅比较 CO₂ 与新风量。实际风量、热舒适和用电仍需现场验证。","僅比較 CO₂ 與鮮風量。實際風量、熱舒適和用電仍需現場驗證。","CO₂ and outdoor air only. Airflow, comfort and electricity need field verification.")}</span>
      <details ${opened?"open":""}><summary>${L("计算依据与导出","計算依據與匯出","Method and export")}</summary>${basis(state)}</details></div>`;
  const target=host.querySelector("[data-rd-chart]");
  state.index=Math.min(state.index??item.flow.length,item.flow.length);
  target.innerHTML=dispatchChart(r,item,target.clientWidth,state.index);
  const next=focused.mpKey?"[data-mp-key][aria-pressed=true]":focused.mpField?'[data-mp-field="'+focused.mpField+'"]':focused.rdIndex!==undefined?"[data-rd-index]":null;
  if(next)host.querySelector(next)?.focus({preventScroll:true});
}

function clearTimes(s) {
  s.search?.abort();
  s.search=s.times=null;
}
async function toggleTimes(s){
  if(s.times){clearTimes(s);s.view=null;refresh(s);return;}
  const search=s.search=new AbortController();
  s.times={loading:true};
  s.view=null;
  refresh(s);
  try {
    const { activityTimes }=await import("../data/activity-times.js");
    const times=await activityTimes(s.win,s.plan,{flex:s.flex,spread:s.spread,fc:data().forecast,
      meetings:s.meetings,now:Date.now(),signal:search.signal});
    if(search.signal.aborted||!s.host.isConnected)return;
    s.times=times;
  } catch {
    if(search.signal.aborted)return;
    s.times={error:true};
  }
  s.view=null;
  refresh(s);
}
function refresh(state){
  const {host,win,settings}=state;
  if(!win)return;
  const slot=settings.start===undefined?win.starts[0]:win.starts.find(s=>s.t===settings.start);
  if(!slot){
    // Never reassign an expired or unsupported request to another day.
    state.view=state.plan=state.activity=state.signature=null;
    clearTimes(state);
    const other=win.starts.map(v=>[v.t,dateTime(v.t)]);
    host.innerHTML='<p class="mp-conflict">'+dateTime(settings.start)+" HKT · "+
      L("所选时段已过或暂无有效预报，请重新选择。","所選時段已過或暫無有效預報，請重新選擇。","Selected time has expired or lost forecast coverage. Please choose another.")+
      '</p><div class="mp-fields">'+field("start","HKT",[[0,"—"],...other],0)+'</div>';
    renderActivityRecords(state.records,null);
    return;
  }
  if(slot.upper===null)settings.high=false;
  if(slot.alternative===null)settings.alternative=false;
  settings.start=slot.t;
  const allowed=durations.filter(n=>slot.t+n*60000<=win.stop);
  if(!allowed.includes(settings.duration))settings.duration=allowed.at(-1);
  state.overlap=state.meetings.some(m=>Date.parse(m.start)<slot.t+settings.duration*60000&&Date.parse(m.end)>slot.t);
  const signature=JSON.stringify([win,settings]);
  if(signature!==state.signature){
    state.plan=planMeeting(win,settings);
    state.signature=signature;
    state.r=state.plan?.r;
    state.index=null;
  }
  if(!state.plan){
    state.view=state.activity=null;
    renderActivityRecords(state.records,null);
    host.textContent=L("当前参数不足以计算。","目前參數不足以計算。","Missing valid model inputs.");
    return;
  }
  if(!state.r.options[state.key])state.key=state.r.options.target?"target":state.r.options.volume?"volume":"current";
  state.flex=Math.min(state.flex,settings.duration-30);
  const searchKey=JSON.stringify([signature,state.flex,state.spread,state.meetings.map(m=>[m.start,m.end])]);
  if(state.searchKey!==searchKey){state.searchKey=searchKey;clearTimes(state);state.view=null;}
  const view=JSON.stringify([signature,state.overlap,state.pm,state.sensors,host.clientWidth,getLang(),state.key,
    state.section,state.flex,state.locked,state.spread,state.pick,state.method,state.weather]);
  if(view===state.view)return;
  state.activity=choice(state);
  if(!state.activity)state.section="expert";
  state.view=view;
  render(state);
  renderActivityRecords(state.records,payload(state));
}

export function mountMeeting(host,win,pm,meetings=[],{planning=false,intent,weather,evidence}={}){
  const records=host.parentNode.querySelector("[data-activity-records]");
  if(records)records.hidden=!planning;
  let state=states.get(host);
  host.hidden=!win;
  if(!win){
    if(state){clearTimes(state);state.win=null;state.activity=null;state.view=null;host.replaceChildren();}
    renderActivityRecords(records,null);
    return;
  }
  if(!state){
    state={host,settings:{people:8,duration:60,high:false},key:"target",section:"plan",flex:0,spread:10};
    states.set(host,state);
    bindDispatchChart(state);
    host.addEventListener("change",event=>{
      const k=event.target.dataset.mpField;
      if(!k||!state.win)return;
      const value=Number(event.target.value);
      if(k==="start"&&!value)return;
      if(k==="high")state.settings.alternative=value===2;
      if(state.section!=="methods")state.method=null;
      state.pick=state.acIndex=null;
      state.settings[k]=k==="high"?value===1:value;
      refresh(state);
    });
    host.addEventListener("input",e=>{
      if(state.activity&&e.target.matches("[data-ac-index]"))moveCursor(state,Number(e.target.value));
    });
    host.addEventListener("pointermove",e=>{
      const plot=e.target.closest("[data-ac-plot]");
      if(!plot||!state.activity||e.pointerType==="touch")return;
      const {left,width}=plot.getBoundingClientRect();
      const x=(e.clientX-left)/width*plot.viewBox.baseVal.width;
      moveCursor(state,(x-plot.dataset.left)/(plot.dataset.right-plot.dataset.left)*state.plan.duration);
    });
    host.addEventListener("click",event=>{
      if(!state.win||!state.plan)return;
      const b=event.target.closest("button");
      if(!b)return;
      const {acView,acSpread,acFlex,acMethod,acPick,acSensor}=b.dataset;
      if(b.hasAttribute("data-ac-find"))return void toggleTimes(state);
      if(b.dataset.acTimeChoice){
        const start=Number(b.dataset.acTimeChoice);
        if(!state.times?.options?.some(o=>o.start===start)||start<=Date.now())return;
        state.settings={...state.settings,start,high:false,alternative:false};
        state.pick=state.method=state.acIndex=null;
        refresh(state);
        host.querySelector(".rd-heading")?.scrollIntoView({block:"center"});
        return;
      }
      if(b.dataset.acConsent){
        state.flex=Number(b.dataset.acConsent);
        state.locked=!state.flex;
        state.pick=state.method=state.acIndex=null;
        refresh(state);
        host.querySelector(".ac-decision")?.scrollIntoView({block:"nearest"});
        return;
      }
      if(acSensor)return void openEvidence(acSensor,"co2");
      if(b.hasAttribute("data-ac-decay"))return host.closest("[data-dispatch]").querySelector("[data-rd-mixing]").click();
      if(b.hasAttribute("data-ac-investigate"))return emit("assistant-investigate",{metric:"co2"});
      if(b.hasAttribute("data-ac-csv")&&state.activity)return exportActivity(state);
      if(acView||acSpread||acFlex||acMethod||acPick){
        if(acFlex){state.flex=Number(acFlex);state.locked=!state.flex;}
        if(acSpread)state.spread=Number(acSpread);
        if(acFlex||acSpread){state.pick=null;if(state.section!=="methods")state.method=null;}
        if(acView){
          state.section=acView;
          if(acView==="methods")state.method??="hybrid";
          if(acView==="plan")state.method=null;
        }
        if(acPick){state.pick=acPick==="base"?"base":Number(acPick);state.method=null;}
        if(acMethod)state.method=acMethod;
        state.acIndex=null;
        const attr=b.getAttributeNames().find(k=>k.startsWith("data-ac-"));
        refresh(state);
        if(attr)host.querySelector("["+attr+"='"+b.getAttribute(attr)+"']")?.focus({preventScroll:true});
        return;
      }
      const k=event.target.closest("[data-mp-key]")?.dataset.mpKey;
      if(k){state.key=k;refresh(state);}
      if(event.target.closest("[data-mp-csv]"))exportPlan(state);
      if(event.target.closest("[data-mp-verify]"))emit("assistant-investigate",{metric:"pm25"});
    });
    if(typeof ResizeObserver==="function"){
      const observer=new ResizeObserver(()=>{
        if(!host.isConnected)observer.disconnect();
        else if(host.clientWidth&&state.win)refresh(state);
      });
      observer.observe(host);
    }
  }
  if(intent){
    clearTimes(state);
    Object.assign(state,{settings:{people:intent.people,duration:intent.duration,start:intent.start,high:false},
      key:"target",section:"plan",flex:intent.flex,locked:intent.locked===true,spread:10,pick:null,method:null,acIndex:null,view:null});
  }
  Object.assign(state,{win,...liveInputs(),meetings,records,weather,evidence});
  refresh(state);
}

// Freeze the numbers visible on this card when the user asks. No booking
// titles, current readouts from a different trial or prompts to a model.
export function explainMeeting(host){
  const state=states.get(host);
  const question=L("这场会议用固定新风够吗？","這場會議用固定鮮風足夠嗎？","Is fixed outdoor air enough for this meeting?");
  const base={mode:"meeting",question,cards:[],sources:[],followups:[],actions:[]};
  if(!state?.win||!state.plan||host.hidden)
    return {...base,text:L("请等候有效运行时段和入场预估。","請等候有效運行時段和入場預估。","Waiting for a valid run window and starting estimate.")};
  if(state.section!=="expert"&&state.activity)return explainActivity(state);
  const {plan:p,win:w,item,r,key,pm}=state;
  const fixed=r.current;
  const points=fixed.paths[0].points;
  const first=points.findIndex((_,i)=>fixed.paths.some(path=>path.points[i].ppm>r.target+1e-6));
  const stamp=dateTime(p.start)+"–"+clockTime(p.end)+" HKT";
  const subject=stamp+" · "+p.people+" "+L("人","人","people")+" · "+fmt(p.initial)+" ppm";
  const verdict=first<0?
    L("固定新风在三种容积下均达到 CO₂ 目标。","固定鮮風在三種容積下均達到 CO₂ 目標。","Fixed air meets the CO₂ target at all three volumes."):
    L(`固定新风最早在 ${clockTime(points[first].t)} 超过 ${r.target} ppm。`,
      `固定鮮風最早於 ${clockTime(points[first].t)} 超過 ${r.target} ppm。`,
      `Fixed air first exceeds ${r.target} ppm at ${clockTime(points[first].t)}.`);
  const capacity=L("按原时长，固定风量下达到目标的最多人数为 ","按原時長，固定風量下達到目標的最多人數為 ","For the full duration at fixed flow, the CO₂ target allows up to ")+p.capacity.target+L(" 人。"," 人。"," people.");
  const reserve=key==="reserve";
  const check=reserve?p.ceilings[key].spare:p.ceilings[key].target;
  const review=check<w.a.outdoorPpm?
    L("所选方案要达到目标，起点需低于室外浓度。请调整时长或人数。","所選方案要達到目標，起點需低於室外濃度。請調整時長或人數。","The selected schedule would need a start below outdoor CO₂. Recheck group size or duration."):
    (reserve?L("若再来 1 人，守住目标的入场值上限为 ","若再來 1 人，守住目標的入場值上限為 ","With one more person, the target requires a start at or below "):
      L("按所选方案，守住目标的入场值上限为 ","按所選方案，守住目標的入場值上限為 ","For this schedule and group, the target requires a start at or below "))+
      check+" ppm"+L("。","。",".");
  const hold=pm===null||pm>thresholds.pm25.poorAbove?
    L("PM₂.₅ 需现场复测。请勿按此预演减少通风。","PM₂.₅ 需現場複測。請勿按此預演減少通風。","Verify PM₂.₅ on site. Do not reduce ventilation based on this scenario."):"";
  const spare=Number.isFinite(item.plusOne);
  const cards=[
    {title:L("固定新风峰值","固定鮮風峰值","Fixed peak"),value:fmt(fixed.worst),unit:"ppm",note:r.baseline+" L/s"},
    {title:L("所选方案峰值","所選方案峰值","Selected peak"),value:fmt(item.worst),unit:"ppm",note:delta(item.volume-fixed.volume)+" m³ "+L("新风变化","鮮風變化","air change")}
  ];
  if(spare)cards.push({title:L("再来 1 人","再來 1 人","One more"),value:fmt(item.plusOne),unit:"ppm",
    note:!item.plusOneFloor?L("低于最低风量","低於最低風量","Below flow minimum"):
      item.plusOne>r.target+1e-6?L("高于目标","高於目標","Over target"):L("仍达到目标","仍達到目標","On target")});
  const text=[subject,verdict+L("",""," ")+capacity,review,sensitivityText(p,key),
    item.floorMinutes||fixed.floorMinutes?L("有方案未达到最低新风。","有方案未達到最低鮮風。","Check the minimum flow constraint."):"",
    state.overlap?L("已有预约，需确认总人数。","已有預約，需確認總人數。","Check overlapping bookings."):"",
    hold,L("只读预演，不代表已节电或舒适达标。","唯讀預演，不代表已節電或舒適達標。","Read-only. Savings and comfort are unverified.")].filter(Boolean).join("\n");
  const source=L("运行计划","運行計劃","Schedule")+" · "+dateTime(w.issue)+" HKT";
  const sources=[source,"190 / 235 / 280 m³"];
  if(w.forecast&&(p.high||p.alternative||p.slot.source==="forecast"||p.sensitivity.length))
    sources.push(L("现场预测","現場預測","Forecast")+" · "+dateTime(w.forecast)+" HKT");
  return {...base,text,cards,sources:sources.map(label=>({label})),
    followups:hold?["case-pm25"]:[],
    actions:[{kind:"note",label:L("下载会前摘要","下載會前摘要","Download briefing")}],
    handover:[text,...cards.map(c=>c.title+" "+c.value+" ppm · "+c.note),...sources].join("\n")};
}

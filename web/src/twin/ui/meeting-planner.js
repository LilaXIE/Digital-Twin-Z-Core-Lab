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
    ${field("people",L("总人数","總人數","People"),loads,people)}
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
  return L("入场值 → 峰值","入場值 → 峰值","Arrival → peak")+" · "+values.join(" / ")+" ppm";
}

function arrival(state){
  const {item,key,plan:p,r,win:w}=state;
  const goal=key==="volume"||key==="current"&&item.worst>r.target+1e-6?"limit":"target";
  const reserve=key==="reserve";
  const ceiling=reserve?p.ceilings[key].spare:p.ceilings[key][goal],target=r[goal];
  const below=ceiling<w.a.outdoorPpm;
  const note=below?
    L("入场要求低于室外浓度，减少人数或缩短时长。","入場要求低於室外濃度，減少人數或縮短時長。","Start below outdoor CO₂ required. Reduce attendance or duration."):
    p.initial>ceiling?
    L("预计超出入场值，换方案或减员。","預計超出入場值，換方案或減員。","High starting CO₂. Change plan or reduce attendance."):
    L("实测超出时重新试算。","實測超出時重新試算。","Recalculate if the reading is higher.");
  return `<div class="mp-check"><span>${L("入场复核","入場覆核","Arrival check")} · ${p.people+Number(reserve)} ${L("人","人","people")} · ≤ ${target} ppm</span>
    <b>${below?"—":ceiling+" ppm"}</b><span>${note}</span>
    ${p.sensitivity.length?`<span class="mp-other">${sensitivityText(p,key)}</span>`:""}</div>`;
}

function warning(state){
  const {pm,overlap}=state;
  const msg=pm===null?L("PM₂.₅ 暂缺","PM₂.₅ 暫缺","PM₂.₅ unavailable"):
    pm>thresholds.pm25.poorAbove?L("PM₂.₅","PM₂.₅","PM₂.₅")+" "+fmt(pm)+" µg/m³ · "+
      L("单点偏高，现场复测","單點偏高，現場覆測","High at one sensor · Recheck on site"):"";
  return `${overlap?`<p class="mp-conflict">${L("预约重叠，核对总人数。","預約重疊，核對總人數。","Booking overlap · Check total attendance.")}</p>`:""}
    ${msg?`<div class="mp-alert"><span>${msg}</span><button type="button" data-mp-verify>${L("查读数","查讀數","Check sensor")}</button></div>`:""}`;
}

function basis(state){
  const {win:w,plan:p,r}=state;
  const g=r.grid;
  const src=p.high?L("入场 CO₂ · 80% 预测区间上沿","入場 CO₂ · 80% 預測區間上沿","Arrival CO₂ · Upper end of 80% prediction interval"):
    !p.alternative&&p.slot.source==="restart"?L("开机 CO₂ · 停机期质量平衡估算","開機 CO₂ · 停機期質量平衡估算","Restart CO₂ · Off-hours mass balance"):
    L("入场 CO₂ · 现场预测","入場 CO₂ · 現場預測","Arrival CO₂ · Site forecast");
  const temperatures=[p.slot.temp===null?"":fmt(p.slot.temp)+" °C",p.slot.rh===null?"":fmt(p.slot.rh)+"% RH"].filter(Boolean);
  const sourceTime=L("运行计划","運行計劃","Schedule")+" "+dateTime(w.issue)+(w.forecast?" · "+L("预测","預測","Forecast")+" "+dateTime(w.forecast):"");
  return `<div class="rd-info">
    <p>${sourceTime} HKT · ${src}</p>
    ${temperatures.length?`<p>${L("入场温湿度预测","入場溫濕度預測","Arrival forecast")} · ${temperatures.join(" · ")}</p>`:""}
    <p>${L("室外 CO₂","室外 CO₂","Outdoor CO₂")} ${w.a.outdoorPpm} ppm · ${L("人均产生率","人均產生率","CO₂ per person")} ${w.a.generationLpsPerPerson} L/s</p>
    <p>${L("每 10 分钟调节 · 步长","每 10 分鐘調節 · 步長","10 min · Step")} ${fmt(g.step)} L/s · ${count(g.count)} ${L("条候选曲线 ·","條候選曲線 ·","schedules ·")} ${count(g.within)} ≤ ${r.limit} ppm · ${count(g.tight)} ≤ ${r.target} ppm</p>
    <p>${L("试算范围 1–10 人。入场值取三种容积逐分钟复算的最低上限。","試算範圍 1–10 人。入場值取三種容積逐分鐘覆算的最低上限。","Groups of 1–10. Arrival threshold uses the lowest limit across all minutes and volumes.")}</p>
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
    [L("预计峰值","預計峰值","Estimated peak"),fmt(item.worst),"ppm"],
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
      <span>${live}<b>${L("目标 / 上限","目標 / 上限","Target / limit")} ${r.target} / <span class="rd-limit">${r.limit} ppm</span></b></span></div>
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
    <button type="button" data-mp-ask>${L("问助手","問助手","Ask assistant")}</button>
    <div class="rd-end">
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
      L("时段已失效，请重选。","時段已失效，請重選。","Time unavailable. Choose another.")+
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
    host.textContent=L("试算参数不足","試算參數不足","Missing inputs");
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
      if(b.hasAttribute("data-ac-decay"))return host.closest("#ai-page").querySelector("[data-rd-mixing]").click();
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
    return {...base,text:L("等待运行时段与入场预估","等待運行時段與入場預估","Waiting for run times and arrival estimate")};
  if(state.section!=="expert"&&state.activity)return explainActivity(state);
  const {plan:p,win:w,item,r,key,pm}=state;
  const fixed=r.current;
  const points=fixed.paths[0].points;
  const first=points.findIndex((_,i)=>fixed.paths.some(path=>path.points[i].ppm>r.target+1e-6));
  const stamp=dateTime(p.start)+"–"+clockTime(p.end)+" HKT";
  const subject=stamp+" · "+p.people+" "+L("人","人","people")+" · "+fmt(p.initial)+" ppm";
  const verdict=first<0?
    L("固定新风预计达到 CO₂ 目标。","固定鮮風預計達到 CO₂ 目標。","Fixed flow is projected to meet the CO₂ target."):
    L(`固定新风最早在 ${clockTime(points[first].t)} 超过 ${r.target} ppm。`,
      `固定鮮風最早於 ${clockTime(points[first].t)} 超過 ${r.target} ppm。`,
      `Fixed air first exceeds ${r.target} ppm at ${clockTime(points[first].t)}.`);
  const capacity=L("原时长内，固定新风预计最多支持 ","原時長內，固定鮮風預計最多支持 ","For the full duration, fixed flow supports up to ")+p.capacity.target+L(" 人。"," 人。"," people.");
  const reserve=key==="reserve";
  const check=reserve?p.ceilings[key].spare:p.ceilings[key].target;
  const review=check<w.a.outdoorPpm?
    L("所需入场值低于室外浓度，调整人数或时长。","所需入場值低於室外濃度，調整人數或時長。","Start below outdoor CO₂ required. Adjust attendance or duration."):
    (reserve?L("再来 1 人，入场 CO₂ ≤ ","再來 1 人，入場 CO₂ ≤ ","One more person · Arrival CO₂ ≤ "):
      L("所选方案入场 CO₂ ≤ ","所選方案入場 CO₂ ≤ ","Selected plan · Arrival CO₂ ≤ "))+
      check+" ppm"+L("。","。",".");
  const hold=pm===null||pm>thresholds.pm25.poorAbove?
    L("现场复测 PM₂.₅。","現場覆測 PM₂.₅。","Recheck PM₂.₅ on site."):"";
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
    hold].filter(Boolean).join("\n");
  const source=L("运行计划","運行計劃","Schedule")+" · "+dateTime(w.issue)+" HKT";
  const sources=[source,"190 / 235 / 280 m³"];
  if(w.forecast&&(p.high||p.alternative||p.slot.source==="forecast"||p.sensitivity.length))
    sources.push(L("现场预测","現場預測","Forecast")+" · "+dateTime(w.forecast)+" HKT");
  return {...base,text,cards,sources:sources.map(label=>({label})),
    followups:hold?["case-pm25"]:[],
    actions:[{kind:"note",label:L("下载会前摘要","下載會前摘要","Download briefing")}],
    handover:[text,...cards.map(c=>c.title+" "+c.value+" ppm · "+c.note),...sources].join("\n")};
}

// A theme in the existing viewer. A diagnosis is a snapshot of the selected
// data source. Never bind an uploaded file or a demo row to physical anchors.
import { t, pick, getLang } from "../../i18n.js";
import { emit, on } from "../../state.js";
import { data, provider } from "../../data/store.js";
import { roomSeries } from "../../data/derived.js";
import { SITE } from "../../config/site.js";
import { sceneState } from "../../scene/index.js";
import { pulseMarker } from "../../scene/markers.js";
import { $, escapeHtml as esc, icon, toast } from "../dom.js";
import { makeSnapshot, sourceAt } from "../../../shared/review-snapshot.js";
import { analyzeCSV } from "../../../review/engine.js";
import { defaults, metrics, fmt, pct, stamp, date, clock } from "../../../review/findings.js";
import { periodEvidence, findingsFor, describeIssue } from "../../../review/period.js";
import { loadRange } from "../../data/diagnostic-history.js";
import { caseSummary, openCases } from "./diagnostic-cases.js";
import { rangeInsights, baselineHint, openStudy, plugBreakdown } from "./diagnostic-insights.js";
import { chart } from "../../../review/plot.js";
import { openTool } from "./diagnostic-tools.js";

export const titleKey = "diagTitle";
const L = (zh, traditional, en) => pick({zh, "zh-Hant":traditional, en});
const glyph = name => icon("ph-" + name);
const slot = SITE.energySchedule.sockets.weekday[0];
const initial = {...defaults, startHour: Number(slot[0].split(":")[0]), endHour: Number(slot[1].split(":")[0])};
const statuses = ["待核查","跟进中","已核查"];
const statusName = s => L(s, ["待核查","跟進中","已核查"][statuses.indexOf(s)], ["Open","In progress","Checked"][statuses.indexOf(s)]);
const title = k => ({
  watts:L("插座功率","插座功率","Power"), temp:L("温度","溫度","Temp."),
  rh:L("湿度","濕度","Humidity"), people:L("人数","人數","People"), ahu:L("空调","空調","AHU"),
}[k] || metrics[k][0]);
const unit = k => k==="people" ? L("人","人","") : k==="ahu" ? "" : metrics[k][1];
const value = (key,n) => key==="ahu" && n!=null ? n ? L("开","開","On") : L("关","關","Off") : fmt(n,key==="watts" || key==="temp" ? 2 : 1);
const byKey = (key,a) => a.stats[key]?.count > 0;
const interval = row => stamp(row.t) + (ctx.a.bridgeStepMinutes || ctx.a.sampled ? " – " + clock(row.t+ctx.a.stepMinutes*60000) : "");
const action = (id,ico,label,small=false) => `<button type="button" class="${small?"tw-icon-button":"tw-button tw-button-small"}" data-do="${id}" aria-label="${esc(label)}" title="${esc(label)}">${glyph(ico)}${small?"":esc(label)}</button>`;
const cache = new Map();
const prefix="zb202:diagnostics:1:";
let host, root, contextInput, ctx, key, selected, stop, dialog, badge, lastState, day="", pin="", noteKey;
let p = {...initial};
let labels = new Map();

function show(heading,body,wide=false) {
  dialog?.close();
  const d = document.createElement("dialog");
  d.className = "dg-dialog glass-thick tw-diag" + (wide?" dg-wide":"");
  d.setAttribute("aria-labelledby","dg-heading");
  d.innerHTML = `<header class="tw-panel-head"><h2 id="dg-heading">${esc(heading)}</h2><button type="button" class="tw-icon-button tw-close" aria-label="${esc(t("close"))}">${glyph("x")}</button></header><div class="dg-modal">${body}</div>`;
  document.body.append(d);
  d.querySelector(".tw-close").onclick=()=>d.close();
  d.addEventListener("close",()=>{
    d.remove();
    if(dialog===d){
      dialog=null;
      if(awaiting && data().kind==="live" && host){const offered=awaiting;awaiting=null;receive(offered);}
      else update();
    }
  },{once:true});
  dialog=d;
  d.showModal();
  return d;
}

// Keep a checked result scoped to the evidence and rules it was checked against.
// Persist notes, provenance and the fingerprint, never the underlying readings. Sliders do not
// change a diagnosis and are deliberately excluded.
function fingerprint(input,opts) {
  const { reduction, ...rules } = opts;
  const identity=[input.kind,input.name,input.sources,input.stepMinutes,rules];
  if(input.sampled)identity.push("samples",input.days);
  const s=JSON.stringify(identity)+input.text;
  let h=2166136261,b=0;
  for(let i=0;i<s.length;i++){
    const c=s.charCodeAt(i);
    h=Math.imul(h^c,16777619); b=Math.imul(b^c,0x5bd1e995);
  }
  return prefix+s.length+":"+h+":"+b;
}
function activate(input,opts=p,reset=false) {
  const a=analyzeCSV(input.text,{...opts,...(input.sampled?{sampledStepMinutes:input.stepMinutes}:{bridgeStepMinutes:input.stepMinutes})});
  const period=input.kind==="site"?periodEvidence(a,opts,input):null;
  const issues=findingsFor(a,opts,input,period);
  const id=fingerprint(input,opts);
  let records=cache.get(id);
  if(!records){
    try { records=JSON.parse(localStorage.getItem(id)); } catch { /* optional */ }
    if(!records || typeof records!=="object" || Array.isArray(records)) records={};
  }
  contextInput=input; p=opts; noteKey=id;
  ctx={a,p,name:input.name,source:input.source,issues:issues.sort((x,y)=>Number(["data","coverage"].includes(x.key))-Number(["data","coverage"].includes(y.key))),records,
    sampled:a.sampled,period,days:input.days || 1,particleSource:input.history?.particleSource,
    capturedAt:input.capturedAt,sources:input.sources,unreportedSockets:input.unreportedSockets};
  if(reset || !byKey(key,a)) {
    key=["pm25","co2","watts"].find(k=>byKey(k,a) && ctx.issues.some(x=>x.key===k)) ||
      ["co2","pm25","watts",...a.columns].find(k=>byKey(k,a));
    selected=null; day=""; pin="";
  }
  if(day && !a.rows.some(r=>date(r.t)===day))day="";
  render();
}
function historyInput(history,demo){
  const sampled=history.kind==="sampled";
  const snap=makeSnapshot(history,roomSeries,demo);
  if(!snap)return null;
  if(sampled)return {...snap,history,kind:"site",name:"ZB202",sampled:true,days:history.days,capturedAt:history.capturedAt,
    source:`ZB202 · 近 ${history.days} 天 · 每 ${history.stepMinutes} 分钟取各设备窗内末次读数`};
  const pm=history.particleSource==="AM308-window-samples" ? " · PM2.5 取 AM308-01 分窗末次样本的均值" : "";
  return {...snap,history,kind:demo?"demo":"site",name:"ZB202",capturedAt:new Date().toISOString(),
    source:demo?"ZB202 演示模式 · 模拟数据":"ZB202 传感器历史 · "+snap.stepMinutes+" 分钟完整窗口"+pm};
}
let request=null, rangeError=0, awaiting=null;
function cancelRange(){
  request?.controller.abort();
  request=null; awaiting=null; rangeError=0;
}
function rangeTitle(days){
  return days===1 ? L("24 小时","24 小時","24 h") : days+" "+L("天","天","d");
}
function rangeControls(){
  const kind=contextInput?.kind || (data().kind==="live"?"site":"demo");
  const {open,overdue}=caseSummary(kind);
  const job=L("工单","工單","Orders")+(open?" "+open:"");
  return `<div class="dg-line dg-range">
    ${kind==="site"?`<div class="dg-tabs" role="group" aria-label="${L("分析时间","分析時間","Analysis period")}">
      ${[1,7,30].map(n=>`<button type="button" aria-pressed="${n===(ctx?.days||1)}" data-period="${n}" class="${request?.days===n?"pending":""}">${rangeTitle(n)}</button>`).join("")}</div>`:""}
    <button class="dg-link dg-orders ${overdue?"late":""}" data-do="cases">${glyph("clipboard-text")}${job}${overdue?`<small>${overdue} ${L("逾期","逾期","late")}</small>`:""}</button>
  </div><div data-progress role="status">${progressHtml()}</div>`;
}
function progressHtml(){
  if(request){
    const {done,total,days}=request;
    return `<div class="dg-progress"><div class="dg-line">
    <span>${L("正在读取","正在讀取","Loading")} ${rangeTitle(days)} · ${done} / ${total} ${L("台设备","部設備","devices")}</span>
    <button type="button" class="dg-link" data-do="cancel">${L("取消","取消","Cancel")}</button>
    </div><progress max="${total}" value="${done}"></progress></div>`;
  }
  if(rangeError)return `<p class="dg-warn">${rangeTitle(rangeError)} · ${L("未取得可用数据，已保留当前窗口。","未取得可用資料，已保留目前窗口。","No usable data. Current view retained.")} <button type="button" class="dg-link" data-period="${rangeError}">${L("重试","重試","Retry")}</button></p>`;
  return "";
}
function receive(input){
  const days=input.days;
  try{
    const preferred=key;
    activate(input,p,true);
    if(preferred && preferred!==key && byKey(preferred,ctx.a)){
      key=preferred; selected=null;render();
    }
    host.scrollTop=0;
  }catch(e){
    console.warn("Diagnostic period",e.message);
    rangeError=days;render();
  }
}
async function changeRange(days,force=false){
  if(request?.days===days && !force)return;
  cancelRange();
  if(days===1){
    const keep=key;
    contextInput=null;ctx=null;lastState=null;day="";pin="";selected=null;
    update();
    if(ctx && keep && byKey(keep,ctx.a)){key=keep;render();}
    if((force || !ctx) && !data().roomHistoryLoading)void provider().requestRoomHistory(24,20,{force});
    return;
  }
  if(data().kind!=="live" || contextInput?.kind==="file")return;
  const job=request={controller:new AbortController(),days,done:0,total:9};
  render();
  try{
    const history=await loadRange(provider(),days,{force,signal:job.controller.signal,onProgress:status=>{
      if(request!==job)return;
      Object.assign(job,status);
      const container=root?.querySelector("[data-progress]");
      if(container)container.innerHTML=progressHtml();
    }});
    if(job!==request || !root || data().kind!=="live")return;
    const input=historyInput(history,false);
    if(!input)throw new Error("empty");
    request=null;
    if(dialog)awaiting=input;
    else receive(input);
  }catch(e){
    if(job!==request || !root)return;
    request=null;
    if(e.name!=="AbortError")rangeError=days;
    render();
  }
}
function loadCSV(name,text) {
  cancelRange();
  activate({name,text,kind:"file",source:"本机导入 CSV · 无设备绑定",capturedAt:new Date().toISOString()},p,true);
}
function refresh(){
  void changeRange(ctx?.days || 1,true);
}
export function update() {
  if(!host || contextInput?.kind==="file")return;
  if(data().kind!=="live")cancelRange();
  if(dialog){
    if(contextInput && (data().kind==="demo")!==(contextInput.kind==="demo"))dialog.close();
    return;
  }
  if(contextInput?.sampled && data().kind==="live"){
    if(lastState?.[3]!==data().connection.connected){
      lastState=[data().kind,null,null,data().connection.connected];
      render();
    }
    return;
  }
  const d=data(), history=d.roomHistory;
  const state=[d.kind,d.roomHistoryLoading,d.roomHistoryError,d.connection.connected,history];
  if(lastState && state.every((v,i)=>v===lastState[i]))return;
  lastState=state;
  if(history && history!==contextInput?.history){
    try {
      const input=historyInput(history,d.kind==="demo");
      if(input){activate(input,p,!ctx || input.kind!==contextInput.kind); return;}
    }catch(e){console.warn("ZB202 history",e.message);}
  }
  if(history!==contextInput?.history){ctx=null;contextInput=null;}
  render();
}
export function mount(body) {
  host=body;
  host.innerHTML='<div class="tw-diag"></div>';
  root=host.firstElementChild;
  root.addEventListener("click",click);
  root.addEventListener("change",chooseDay);
  badge?.remove();
  badge=document.createElement("div");
  badge.className="dg-badge glass-thin"; badge.hidden=true;
  badge.addEventListener("click",e=>{
    const control=e.target.closest("[data-step]");
    if(!control)return;
    const idx=ctx.a.rows.findIndex(r=>r.t===selected)+Number(control.dataset.step);
    const row=ctx.a.rows[idx];
    if(!row)return;
    selected=row.t;
    if(day)day=date(selected);
    render();
    badge.querySelector(`[data-step="${control.dataset.step}"]`)?.focus({preventScroll:true});
  });
  document.body.append(badge);
  lastState=null;
  if(contextInput?.kind==="file")render(); else update();
}
export function unmount(){
  cancelRange();
  stop?.(); stop=null; badge?.remove(); badge=null;
  host=null; root=null; labels.clear();
  dialog?.close(); dialog=null;
}
on("scene-ready",()=>{ if (host && ctx) render(); });
export function markerReadout(id){return labels.get(id) || null;}
export const showingPlugs = () => key==="watts" && contextInput?.kind==="site";
function selectRow(row){
  selected=row.t;
  const site=contextInput.kind==="site";
  const sensors=site?sourceAt(contextInput.history,key,row.t):[];
  const missing=key==="watts"?contextInput.missingPlugs?.get(row.t):null;
  if(sensors.length && !sensors.some(s=>s.id===pin))pin="";
  labels.clear();
  for(const s of sensors){
    if(pin && pin!==s.id)continue;
    const level=["pm25","co2"].includes(key) && s.value>p[key] ? "poor" : "normal";
    labels.set(s.id,{text:value(key,s.value),unit:unit(key),level});
  }
  const located=sensors.filter(s=>sceneState.anchors.has(s.id));
  badge.hidden=!site || !sceneState.ready;
  const step=(n,label,arrow)=>`<button type="button" class="tw-icon-button" data-step="${n}" title="${label}" aria-label="${label}" ${row.t===(n<0?ctx.a.rows[0].t:ctx.a.rows.at(-1).t)?"disabled":""}>${glyph(arrow)}</button>`;
  badge.innerHTML=`${step(-1,L("上一个窗口","上一個窗口","Previous window"),"caret-left")}
    <span>${glyph("clock-counter-clockwise")} ${pin || title(key)} · ${located.length?(ctx.sampled?L("抽样","抽樣","Sample"):L("历史","歷史","History")):L("缺测","缺測","Missing")}</span>
    <strong>${interval(row)}</strong> HKT
    ${step(1,L("下一个窗口","下一個窗口","Next window"),"caret-right")}`;
  const region=$("[data-selection]",root);
  region.innerHTML=`<div class="dg-line"><div><strong class="dg-value">${value(key,row[key])}</strong> <span>${unit(key)}</span></div>
    <div class="dg-stamp">${interval(row)}${contextInput.kind==="file"?"":" HKT"}</div></div>`;
  $("[data-base]",root).innerHTML=baselineHint(ctx,key,row.t,L);
  $("[data-sensors]",root).innerHTML=sensors.map(({id,value:n})=>{
    const enabled=sceneState.anchors.has(id);
    return `<button type="button" data-pin="${esc(id)}" ${enabled?"":"disabled"} aria-pressed="${pin===id}">${enabled?glyph("crosshair"):""}${esc(id)}${sensors.length>1?" · "+value(key,n):""}${!enabled && sceneState.ready?" · "+L("无模型坐标","無模型座標","Unmapped"):""}</button>`;
  }).join("") || (site && row[key]==null ? `<small>${missing?esc(missing.join(", "))+" · ":""}${L("本窗口数据不完整，未计入合计。","本窗口資料不完整，未計入合計。","Incomplete window. Excluded from totals.")}</small>` : "");
  emit("diagnosis");
}
function controls(){
  return `<div class="dg-tools">${action("refresh","arrows-clockwise",L("更新现场历史","更新現場歷史","Refresh history"),true)}
    ${action("settings","sliders-horizontal",L("诊断参数","診斷參數","Settings"),true)}
    ${action("import","upload-simple",L("导入 CSV","匯入 CSV","Import CSV"),true)}
    ${ctx?action("report","file-text",L("报告","報告","Report")):""}</div>`;
}
function sourceLine(){
  const {a}=ctx, file=contextInput.kind==="file",demo=contextInput.kind==="demo";
  const d=data();
  const late=!file && !demo && Date.now()-(a.end-8*3600000)>Math.max(2*a.stepMinutes,45)*60000;
  const warning=!file && !demo && ((!ctx.sampled && d.roomHistoryError) || late || !d.connection.connected);
  const label=file?esc(ctx.name):ctx.sampled?L("设备抽样","設備抽樣","Samples"):demo?L("模拟历史","模擬歷史","Demo history"):warning?L("上次历史","上次歷史","Cached history"):L("传感器历史","感測器歷史","Sensor history");
  return `<div class="dg-line dg-source"><span class="${warning||demo||file?"dg-warn":""}">${glyph(file?"file-csv":demo?"flask":"database")} ${file?"":"ZB202 · "}${label}</span>${controls()}</div>
    ${rangeControls()}<div class="dg-time">${stamp(a.start)} – ${stamp(a.end)} ${file?"":"HKT"} · ${fmt(a.stepMinutes)} min</div>
    ${file?`<button type="button" class="dg-link" data-do="refresh">${L("CSV 未绑定模型 · 返回现场历史","CSV 未綁定模型 · 返回現場歷史","CSV is unlinked · Return to sensor history")}</button>`:""}
    ${ctx.sampled?`<small>${L("窗口末次值 · 按香港时间回看","窗口末次值 · 按香港時間回看","Last observation per window · HKT")}</small>`:""}
    ${!file && !ctx.sampled && d.roomHistoryLoading?`<small role="status">${L("正在更新…","正在更新…","Refreshing…")}</small>`:""}
    ${warning?`<p class="dg-warn">${L("连接中断或数据延迟，请检查历史时间。","連線中斷或資料延遲，請檢查歷史時間。","Connection or history delayed. Check the dates above.")}</p>`:""}`;
}
function render(){
  if(!root)return;
  stop?.(); stop=null; labels.clear(); badge.hidden=true;
  if(!ctx){
    const d=data();
    const error=d.roomHistoryError || (d.roomHistory && !d.roomHistoryLoading);
    root.innerHTML=`<div class="dg-line"><span>ZB202</span>${controls()}</div>${rangeControls()}
      <div class="dg-empty">${glyph(error?"warning-circle":"broadcast")}
      <b>${error?L("暂无可分析的历史窗口","暫無可分析的歷史窗口","No usable history yet"):d.roomHistoryLoading?L("正在读取房间历史","正在讀取房間歷史","Loading room history"):L("正在连接数据桥","正在連線資料橋","Connecting to the bridge")}</b>
      <p>${L("数据来自 ZB202 传感器。缺测时保留空白。","資料來自 ZB202 感測器。缺測時保留空白。","ZB202 sensors only. Missing readings are left blank.")}</p>
      ${action("refresh","arrows-clockwise",L("重试","重試","Retry"))}</div>`;
    emit("diagnosis"); return;
  }
  const {a,records,issues}=ctx;
  const cols=["co2","pm25","watts","temp","rh","people","ahu"].filter(k=>byKey(k,a));
  const done=issues.filter(i=>records[i.key]?.status===statuses[2]).length;
  const todo=issues;
  const days=[...new Set(a.rows.map(r=>date(r.t)))];
  const daily=days.length>1 && a.end-a.start>86400000;
  if(!daily)day="";
  const rows=day?a.rows.filter(r=>date(r.t)===day):a.rows;
  const current=rows.find(r=>r.t===selected) ||
    rows.findLast(r=>Number.isFinite(r[key])) || rows.at(-1);
  const high=rows.reduce((best,r)=>r[key]!=null && (!best || r[key]>best[key])?r:best,null);
  const stat=a.stats[key];
  const valid=day?rows.filter(r=>Number.isFinite(r[key])).length:stat.count;
  const total=day?rows.length:a.expected;
  const daysControl=daily?`<select data-day aria-label="${L("日期","日期","Date")}"><option value="">${L("全部日期","全部日期","All dates")}</option>${days.map(x=>`<option ${day===x?"selected":""}>${x}</option>`).join("")}</select>`:"";
  const aggregate=key==="watts"?L("插座合计","插座合計","Plug total"):key==="pm25"?L("单测点","單測點","Single sensor"):L("房间中位数","房間中位數","Room median");
  root.innerHTML=`${sourceLine()}
    <div class="dg-body"><div class="dg-trend"><div class="dg-tabs">${cols.map(k=>`<button type="button" aria-pressed="${key===k}" data-metric="${k}">${title(k)}</button>`).join("")}</div>
    <div data-selection></div>
    <div data-plot></div>
    <div class="dg-line dg-data">
      <span>${contextInput.kind==="file" ? "CSV" : aggregate} · ${valid}/${total} ${L("有效","有效","valid")}</span>
      ${daysControl}${high?`<button class="dg-link" data-at="${high.t}">${glyph("arrow-up-right")}${L("峰值","峰值","Peak")} ${value(key,high[key])} ${unit(key)}</button>`:""}
    </div>
    <div data-base></div>
    ${rangeInsights(ctx,key,L)}
    <div data-sensors></div>
    ${key==="pm25" && contextInput.history?.particleSource?`<p class="dg-note">${L("AM308 窗内抽样均值，建议用独立仪器复核。","AM308 窗內抽樣均值，建議用獨立儀器複核。","AM308 sample means. Verify with an independent instrument.")}</p>`:""}
    </div><div class="dg-summary"><section class="dg-review"><div class="dg-line"><h3>${L("核查清单","核查清單","Checks")}</h3><span>${done} / ${issues.length} ${L("已核查","已核查","checked")}</span></div>
    ${todo.map(i=>{
      const item=describeIssue(i,a,p,getLang());
      const s=records[i.key]?.status || statuses[0];
      return `<button type="button" class="dg-issue" data-issue="${i.key}" data-tone="${s===statuses[2]?"good":i.tone}">
        ${glyph(s===statuses[2]?"check-circle":i.icon)}
        <span><b>${esc(item.title)}</b><small>${esc(item.short)}</small></span>
        <span class="dg-status">${statusName(s)}</span>${glyph("caret-right")}</button>`;
    }).join("") || `<p>${L("已接入的指标未触发当前规则。","已接入的指標未觸發目前規則。","No checks triggered by the available metrics.")}</p>`}
    <div class="dg-line"><button type="button" class="dg-link" data-do="quality">${glyph("database")}${L("数据质量与来源","資料品質與來源","Coverage & sources")} ${glyph("caret-right")}</button>
      <button type="button" class="dg-link" data-do="log">${glyph("notebook")}${L("核查记录","核查記錄","Check log")}</button></div></section>
    ${a.kWh!=null?energy():""}</div></div>`;
  selectRow(current);
  stop=chart($("[data-plot]",root),rows,key,{...p,selectedT:current.t},false,row=>selectRow(row));
  const slider=$("[data-reduction]",root);
  if(slider)slider.oninput=()=>{p.reduction=Number(slider.value);$(".dg-result",root).innerHTML=scenario();};
}
function energy(){
  const {a}=ctx;
  return `<section class="dg-energy"><div class="dg-line"><h3>${L("插座用电","插座用電","Plug energy")}</h3><b>${fmt(a.kWh,3)} kWh</b></div>
    <p>${L("排程外","排程外","Outside schedule")} · ${fmt(a.offKWh,3)} kWh · HK$ ${fmt(a.offCost,2)}</p>
    ${plugBreakdown(ctx,L,sceneState.anchors)}
    ${a.offKWh>0?`<div class="dg-result">${scenario()}</div>
    <input type="range" min="0" max="100" step="5" data-reduction value="${p.reduction}" aria-label="${L("假设削减比例","假設削減比例","Assumed reduction")}">
    <small>${L("仅针对排程外插座负荷的假设，未计为实绩。","僅針對排程外插座負荷的假設，未計為實績。","Scenario for off-hours loads only. No verified saving.")}</small>`:""}</section>`;
}
function scenario(){
  return `<span>${L("假设削减","假設削減","Reduce by")} ${p.reduction}%</span><strong>${fmt(ctx.a.offKWh*p.reduction/100,3)} kWh · HK$ ${fmt(ctx.a.offCost*p.reduction/100,2)}</strong>`;
}
function quality(){
  const {a,sources}=ctx;
  const gaps=a.rows.flatMap((r,i)=>r.gapAfter?[stamp(r.t+(a.bridgeStepMinutes||0)*60000)+" – "+stamp(a.rows[i+1].t)]:[]);
  const absent=Object.keys(sources||{}).filter(k=>!a.columns.includes(k));
  const columns=[...a.columns,...absent];
  const d=show(L("数据质量与来源","資料品質與來源","Coverage & sources"),`<p>${esc(ctx.name)} · ${stamp(a.start)} – ${stamp(a.end)} ${sources?"HKT":""}</p>
    <p>${L("时序覆盖","時序覆蓋","Timeline coverage")} ${pct(a.coverage)} · ${a.sampled?L("窗口末次抽样","窗口末次抽樣","Last samples"):fmt(Math.max(0,a.includedHours-(a.bridgeStepMinutes?a.emptyRows*a.stepMinutes/60:0)),2)+" h"} · ${a.gaps} ${L("处断档","處斷檔","gaps")}</p>
    ${ctx.period?`<details class="di-device-list"><summary>${L("逐设备覆盖","逐設備覆蓋","Coverage by device")} · ${ctx.period.partial} ${L("项不完整","項不完整","incomplete")}</summary>
      ${ctx.period.devices.map(v=>`<div class="dg-line"><span>${esc(v.id)} · ${title(v.key)}</span><span class="${v.count<v.expected?"dg-warn":""}">${v.count}/${v.expected}</span></div>`).join("")}</details>`:""}
    ${columns.map(k=>{
      const missed=a.rows.filter(r=>r[k]==null);
      return `<div class="dg-q"><div class="dg-line"><b>${title(k)}</b><span>${a.stats[k].count} / ${a.rows.length+a.missing}</span></div>
      ${sources?`<small>${esc(sources[k]?.join(" · ") || "—")}</small>`:""}
      ${missed.length && a.stats[k].count?`<details><summary>${L("缺测","缺測","Missing")} · ${missed.length}</summary>${missed.slice(0,100).map(row=>{
        const ids=k==="watts" && contextInput.missingPlugs?.get(row.t);
        return `<button class="dg-link" data-missing="${row.t}" data-column="${k}">${interval(row)}${ids?" · "+esc(ids.join(", ")):""}</button>`;
      }).join("<br>")}</details>`:""}</div>`;
    }).join("")}
    ${ctx.unreportedSockets?.length?`<p>${L("无上报","無上報","No readings")} · ${esc(ctx.unreportedSockets.join(", "))}</p>`:""}
    ${gaps.slice(0,100).join("<br>")}
    <p>${sources?L("环境指标取同期有效测点的中位数。功率只合计同时有读数的完整插座组。","環境指標取同期有效測點的中位數。功率只合計同時有讀數的完整插座組。","Median of available room sensors. Plug totals require all reporting plugs in the same interval."):L("文件数据仅在本机处理。","檔案資料僅在本機處理。","File processed locally.")}</p>`);
  d.querySelectorAll("[data-missing]").forEach(el=>el.onclick=()=>{
    key=el.dataset.column; selected=Number(el.dataset.missing); pin=""; day=""; render();host.scrollTop=0;d.close();
  });
}
// A moving 24 h window must not lose an earlier check, nor inherit its status.
function logbook(){
  const saved=new Map(cache);
  try{
    for(let i=0;i<localStorage.length;i++){
      const k=localStorage.key(i);
      if(!k?.startsWith(prefix)||saved.has(k))continue;
      try{saved.set(k,JSON.parse(localStorage.getItem(k)));}catch{/* skip corrupted entries */}
    }
  }catch{/* private browsing */}
  const items=Array.from(saved.values()).flatMap(group=>Object.values(group||{}))
    .filter(r=>r?.kind===contextInput.kind && r.title && statuses.includes(r.status) && Number.isFinite(Date.parse(r.updated)))
    .sort((a,b)=>Date.parse(b.updated)-Date.parse(a.updated));
  const source=contextInput.kind==="site"?"ZB202":contextInput.kind==="file"?"CSV":L("模拟","模擬","Demo");
  const when=new Intl.DateTimeFormat(getLang()==="en"?"en-GB":"zh-HK",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Hong_Kong"});
  show(source+" · "+L("核查记录","核查記錄","Check log"),items.map(r=>`
    <div class="dg-q"><div class="dg-line"><b>${esc(r.title)}</b><span>${statusName(r.status)}</span></div>
      <small>${esc(r.window)} ${r.kind==="file"?"":"HKT"}</small><p>${esc(r.summary)}</p>
      <div class="dg-note-text">${esc(r.note)}</div><small>${L("记录于","記錄於","Logged")} ${when.format(new Date(r.updated))} HKT</small></div>`).join("") ||
    `<p>${L("本机还没有保存这个来源的核查记录。","本機還沒有儲存此來源的核查記錄。","No checks saved for this source on this device.")}</p>`);
}
function cases(issueKey,seedNote){
  openCases({ctx,kind:contextInput?.kind || (data().kind==="demo"?"demo":"site"),issueKey,show,L,seedNote,changed:()=>render()});
}
function task(id){
  const {a,records,issues}=ctx;
  const item=describeIssue(issues.find(x=>x.key===id),a,p,getLang());
  const rec=records[id]||{};
  const peak=item.peak;
  const times=item.runs || [];
  const d=show(item.title,`<p>${esc(item.evidence)}</p>
    ${item.companion?`<p>${esc(item.companion)}</p>`:""}
    ${peak!=null?`<button class="dg-link" type="button" data-jump="${peak}">${glyph("crosshair")}${L("定位峰值","定位峰值","Locate peak")} · ${stamp(peak)}</button>`:""}
    ${times.length?`<details><summary>${a.sampled?L("越线样本组","越線樣本組","Sample groups"):L("查看连续时段","查看連續時段","Show intervals")} · ${times.length}</summary>
     ${times.slice(0,100).map(r=>`<button class="dg-link" data-jump="${r.start}">${stamp(r.start)} – ${stamp(r.end)} · ${fmt(r.max)} ${unit(id)}</button>`).join("<br>")}</details>`:""}
    <h3>${L("建议核查","建議核查","Suggested check")}</h3><p>${esc(item.next)}</p>
    <small>${esc(item.caveat)}</small>
    <form class="dg-follow"><div class="dg-tabs">${statuses.map(s=>`<label><input type="radio" name="status" value="${s}" ${s===(rec.status||statuses[0])?"checked":""}>${statusName(s)}</label>`).join("")}</div>
    <textarea name="note" rows="4" maxlength="2000" placeholder="${L("记录现场发现、处理人和复测结果…","記錄現場發現、處理人和複測結果…","Notes, owner and follow-up readings…")}">${esc(rec.note)}</textarea>
    <p>${L("仅保存在本机，关联本次历史窗口与规则。","僅儲存在本機，關聯本次歷史窗口與規則。","Saved locally for this history window and rule set.")}</p>
    <div class="dg-actions"><button type="button" class="tw-button tw-button-small" data-create>${glyph("clipboard-text")}${L("跟进工单","跟進工單","Work order")}</button><button class="tw-button tw-button-small" type="submit">${glyph("check")}${L("保存记录","儲存記錄","Save check")}</button></div></form>`);
  $("[data-create]",d).onclick=()=>cases(id,$("textarea",d).value);
  d.querySelectorAll("[data-jump]").forEach(el=>el.onclick=()=>{
    key=item.metric||id; day=""; pin=""; selected=Number(el.dataset.jump); render(); host.scrollTop=0; d.close();
  });
  $(".dg-follow",d).onsubmit=e=>{
    e.preventDefault();
    const fields=new FormData(e.currentTarget);
    records[id]={status:fields.get("status"),note:fields.get("note").trim(),updated:new Date().toISOString(),
      window:date(a.start)+" "+clock(a.start)+" – "+stamp(a.end),kind:contextInput.kind,
      title:item.title, summary:item.short};
    cache.set(noteKey,records);
    try {localStorage.setItem(noteKey,JSON.stringify(records));toast(L("已保存在本机","已儲存在本機","Saved locally"));}
    catch {toast(L("无法写入，仅当前页面有效","無法寫入，僅目前頁面有效","Saved for this page only"));}
    d.close(); render();
  };
}
function chooseDay(e){if(e.target.matches("[data-day]")){day=e.target.value;render();}}
function click(e){
  const button=e.target.closest("button");
  if(!button || button.disabled)return;
  const {metric,pin:id,at,issue,do:actionId,period}=button.dataset;
  if(period){void changeRange(Number(period));return;}
  const {study,plug,peak}=button.dataset;
  if(study){
    openStudy(study,{ctx,key,L,show,membership:contextInput.membership,jump:(metric,t)=>{
      key=metric;pin="";day="";selected=t;render();host.scrollTop=0;
    }});
    return;
  }
  if(plug && peak){
    key="watts";selected=Number(peak);day="";pin=sceneState.anchors.has(plug)?plug:"";render();host.scrollTop=0;
    if(pin)pulseMarker(pin);
    else toast(plug+" · "+L("无模型坐标，已定位到时间","無模型座標，已定位到時間","Unmapped. Showing the selected time."));
    return;
  }
  if(actionId==="cancel"){cancelRange();render();return;}
  if(metric){key=metric;pin="";render();return;}
  if(id){
    pin=pin===id?"":id;
    selectRow(ctx.a.rows.find(r=>r.t===selected));pulseMarker(id);return;
  }
  if(at){selected=Number(at);render();return;}
  if(issue){
    const item=ctx.issues.find(i=>i.key===issue);
    if(byKey(item.metric||issue,ctx.a)){key=item.metric||issue;pin="";day="";selected=item.peak;render();}
    task(issue);return;
  }
  if(actionId==="refresh"){refresh();return;}
  if(actionId==="quality"){quality();return;}
  if(actionId==="cases"){cases();return;}
  if(actionId==="log"){logbook();return;}
  if(actionId)openTool(actionId,{ctx,p,L,show,initial,loadCSV,apply:opts=>{
    if(ctx)activate(contextInput,opts);else p=opts;
  }});
}

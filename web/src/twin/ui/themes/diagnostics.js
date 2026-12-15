// A theme in the existing viewer. A diagnosis is a snapshot of the selected
// data source. Never bind an uploaded file or a demo row to physical anchors.
import { t, pick, getLang } from "../../i18n.js";
import { emit, on, ui } from "../../state.js";
import { data, provider } from "../../data/store.js";
import { roomSeries, metricStatus } from "../../data/derived.js";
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
import { chooseReading, visibleEvidence, metricKey, screenFor, adjacentChange, sensorComparison, readingText } from "../../../review/diagnostic-summary.js";
import { eventPanel, focusEvent, toggleEventDetails } from "./diagnostic-events.js";
import { openEvidence } from "../open-evidence.js";
import "../../styles/diagnostic-events.css";
import { metricBrief, summaryStrip, weeklySummary } from "./diagnostic-brief.js";

export const titleKey = "diagTitle";
const L = (zh, traditional, en) => pick({zh, "zh-Hant":traditional, en});
const glyph = name => icon("ph-" + name);
const slot = SITE.energySchedule.sockets.weekday[0];
const initial = {...defaults, startHour: Number(slot[0].split(":")[0]), endHour: Number(slot[1].split(":")[0])};
const statuses = ["待核查","跟进中","已核查"];
const statusName = s => {
  const i=Math.max(0,statuses.indexOf(s));
  return L(statuses[i],["待核查","跟進中","已核查"][i],["Open","In progress","Checked"][i]);
};
const title = k => ({
  watts:L("插座功率","插座功率","Power"), temp:L("温度","溫度","Temp."),
  rh:L("湿度","濕度","Humidity"), people:L("人数","人數","People"), ahu:L("空调","空調","AHU"),
}[k] || metrics[k][0]);
const unit = k => k==="people" ? L("人","人","") : k==="ahu" ? "" : metrics[k][1];
const value = (key,n) => key==="ahu" && n!=null ? n ? L("开","開","On") : L("关","關","Off") : readingText(key,n);
const byKey = (key,a) => a.stats[key]?.count > 0;
const interval = row => stamp(row.t) + (ctx.a.bridgeStepMinutes || ctx.a.sampled ? " – " + clock(row.t+ctx.a.stepMinutes*60000) : "");
const action = (id,ico,label,small=false) => `<button type="button" class="${small?"tw-icon-button":"tw-button tw-button-small"}" data-do="${id}" aria-label="${esc(label)}" title="${esc(label)}">${glyph(ico)}${small?"":esc(label)}</button>`;
const cache = new Map();
let screen=null;
export function screenReadout(){return {plugs:showingPlugs(), reading:screen};}
function showOnDisplay(row,metric,source,status){
  screen=source==="site"&&Number.isFinite(row?.t)?{
    // Engine rows already encode Hong Kong wall time in UTC fields. The
    // canvas uses true instants for both its history and live HKT clocks.
    t:row.t-8*3600000, label:title(metric), value:Number.isFinite(row[metric])?value(metric,row[metric])+" "+unit(metric):"—", status
  }:null;
}
const prefix="zb202:diagnostics:1:";
let host, headerTools, root, contextInput, ctx, key, selected, stop, dialog, badge, lastState, day="", pin="", noteKey;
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
function compiled(input,opts) {
  const a=analyzeCSV(input.text,{...opts,...(input.sampled?{sampledStepMinutes:input.stepMinutes}:{bridgeStepMinutes:input.stepMinutes})});
  const period=input.kind==="site"?periodEvidence(a,opts,input):null;
  return {a,period};
}
function activate(input,opts=p,reset=false,at=null) {
  const {a,period}=compiled(input,opts);
  const issues=findingsFor(a,opts,input,period);
  const id=fingerprint(input,opts);
  let records=cache.get(id);
  if(!records){
    try { records=JSON.parse(localStorage.getItem(id)); } catch { /* optional */ }
    if(!records || typeof records!=="object" || Array.isArray(records)) records={};
  }
  // Only a validated import may replace an in-flight live query.
  if(input.kind==="file")cancelRange();
  contextInput=input; p=opts; noteKey=id;
  ctx={a,p,name:input.name,source:input.source,issues:issues.sort((x,y)=>Number(["data","coverage"].includes(x.key))-Number(["data","coverage"].includes(y.key))),records,
    sourceKind:input.kind,sampled:a.sampled,period,days:input.days || 1,particleSource:input.history?.particleSource,
    capturedAt:input.capturedAt,sources:input.sources,unreportedSockets:input.unreportedSockets};
  if(reset || (!byKey(key,a) && !(input.kind==="site" && metricKey(key)))) {
    key=["pm25","co2","watts"].find(k=>byKey(k,a) && ctx.issues.some(x=>x.key===k)) ||
      ["co2","pm25","watts",...a.columns].find(k=>byKey(k,a));
    selected=null; day=""; pin="";
  }
  if(requestedMetric && input.kind!=="file"){
    if(input.kind==="site" || byKey(requestedMetric,a))key=requestedMetric;
    requestedMetric="";day="";pin="";selected=null;
  }
  if(at!=null && a.rows.some(r=>r.t===at))selected=at;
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
// Share the diagnostic settings and source transformation without mutating
// the currently selected day, metric, imported CSV or highlighted event.
export async function reviewForAssistant(metric,days,signal,onProgress) {
  if(![7,30].includes(days)||!metricKey(metric)||ui.replay||!data().connection.connected||data().kind!=="live")return null;
  const history=await loadRange(provider(),days,{signal,onProgress,priority:()=>metric});
  if(signal.aborted||ui.replay||data().kind!=="live"||!data().connection.connected)return null;
  const input=historyInput(history,false);
  if(!input)return null;
  const {period}=compiled(input,p);
  return {timeline:period.profiles[metric]?.timeline,snapshot:history};
}
export function followSnapshot(action) {
  const {snapshot,metric,at,signal}=action;
  if(!host||snapshot?.kind!=="sampled"||data().kind!=="live"||!metricKey(metric)||dialog)return false;
  const input=historyInput(snapshot,false);
  if(!input)return false;
  cancelRange();
  requestedMetric=metric;
  activate(input,p,true,at);
  const timeline=ctx.period?.profiles?.[metric]?.timeline;
  if(timeline && Number.isFinite(at)){
    const index=timeline.events.findIndex(ev=>ev.start===at&&ev.kind===signal);
    if(index>=0){focusEvent(timeline,index);render();}
  }
  host.scrollTop=0;
  return true;
}

let request=null, rangeError=null, awaiting=null;
function cancelRange(){
  request?.controller.abort();
  request=null; awaiting=null; rangeError=null;
}
function rangeTitle(days){
  return days===1 ? L("24 小时","24 小時","24 h") : days+" "+L("天","天","d");
}
function periodName(n) {
  if(n===1)return L("日内趋势","日內趨勢","Intraday");
  if(n===7)return L("逐日规律","逐日規律","Daily pattern");
  return L("两周对照","兩週對照","Week vs week");
}
function rangeControls(){
  const kind=contextInput?.kind || (data().kind==="live"?"site":"demo");
  return `${kind==="site"?`<div class="dg-range dg-tabs" role="group" aria-label="${L("分析时间","分析時間","Analysis period")}">
    ${[1,7,30].map(n=>`<button type="button" aria-pressed="${n===(request?.days||ctx?.days||1)}" aria-busy="${request?.days===n}" data-period="${n}" class="${request?.days===n?"pending":""}">
      <b>${rangeTitle(n)}</b><span>${periodName(n)}</span></button>`).join("")}</div>`:""}
    <div data-progress role="status">${progressHtml()}</div>`;
}
function workflow(){
  const kind=contextInput?.kind || (data().kind==="live"?"site":"demo");
  const {open,overdue}=caseSummary(kind);
  const done=ctx?.issues.filter(i=>ctx.records[i.key]?.status===statuses[2]).length || 0;
  const count=ctx?.issues.length || 0;
  const complete=L("已核查","已核查","checked");
  if(request)return `<div class="dg-workflow">
    <button type="button" disabled>${glyph("list-checks")}<span>${L("核查清单","核查清單","Checks")}</span></button>
    <button type="button" data-do="cases">${glyph("clipboard-text")}<span>${L("工单","工單","Orders")}</span></button>
    <button type="button" disabled>${glyph("file-text")}<span>${L("报告","報告","Report")}</span></button>
  </div>`;
  const checklist=L("核查清单","核查清單","Checks");
  const late=overdue?`${overdue} ${L("逾期","逾期","late")}`:"";
  const job=L("工单","工單","Orders");
  return `<div class="dg-workflow">
    ${ctx?`<button type="button" data-do="checks" aria-label="${checklist} · ${done}/${count} ${complete}">
      ${glyph("list-checks")}<span>${checklist}</span><b class="${done<count?"is-open":""}">${done}/${count}</b></button>`:""}
    <button type="button" data-do="cases" aria-label="${job} · ${open} ${late}">${glyph("clipboard-text")}<span>${job}</span>
      ${overdue?`<b class="is-late">${late}</b>`:open?`<b>${open}</b>`:""}</button>
    ${ctx?`<button type="button" data-do="report">${glyph("file-text")}<span>${L("报告","報告","Report")}</span></button>`:""}
  </div>`;
}
// A preview is kept separate from the active, reportable snapshot. Share the
// same validation, HK grid, per-sensor median and complete plug-group rules.
// Preview rows live only with this request and are never used for reports.
function acceptPreview(job,{history,metrics:keys}){
  if(request!==job || !root || data().kind!=="live" || history.days!==job.days || !history.preview)return;
  const snap=makeSnapshot(history,roomSeries,false);
  if(!snap)return;
  const a=analyzeCSV(snap.text,{...p,sampledStepMinutes:snap.stepMinutes});
  for(const metric of keys){
    const e=visibleEvidence({a,p},metric);
    if(!e.count)continue;
    const total=metric==="watts"?history.requiredSocketIds.length:metric==="pm25"?1:SITE.envSensors.length;
    const partial=e.rows.some(row=>Number.isFinite(row[metric]) &&
      (snap.membership.get(row.t)?.[metric]?.split("|").length||0)<total);
    job.previews.set(metric,{rows:e.rows,history,start:a.start,end:a.end,step:a.stepMinutes,count:e.count,expected:e.expected,
      median:e.median,peak:e.peak[metric],at:e.peak.t,partial});
  }
}
function previewStrip(job){
  const k=job.metric;
  const item=job.previews.get(k);
  if(!item)return "";
  const stats=`${item.count}/${item.expected} ${L("有效","有效","valid")}`;
  const series=k==="watts"?L("插座合计","插座合計","Plug total"):k==="pm25"?"AM308-01":L("房间中位数","房間中位數","Room median");
  return `<div class="dg-preview" data-preview="${k}">
    <div class="dg-line"><b>${rangeTitle(job.days)} · ${title(k)} ${L("预览","預覽","preview")}</b><small>${series} · ${stats}</small></div>
    <div class="dg-line"><span>${L("中位数","中位數","Median")} <b>${value(k,item.median)} ${unit(k)}</b></span>
      <span>${L("峰值","峰值","Peak")} <b>${value(k,item.peak)} ${unit(k)}</b> · ${stamp(item.at)}</span></div>
    <small>${stamp(item.start)} – ${stamp(item.end)} HKT · ${item.step} min ${L("末次读数","末次讀數","last sample")}</small>
    ${item.partial?`<small class="dg-warn">${L("部分窗口按可用测点计算。","部分窗口按可用測點計算。","Some windows use a subset of sensors.")}</small>`:""}
  </div>`;
}
function progressHtml(){
  if(request){
    const {done,total,days,deviceId,remaining=[],failed=[],reused}=request;
    if(request.batch)return `<div class="dg-progress"><div class="dg-line">
      <span>${rangeTitle(days)} · ${L("核对完整时段与测点","核對完整時段與測點","Checking time windows and sensors")}</span>
      <button type="button" class="dg-link" data-do="cancel">${L("取消","取消","Cancel")}</button>
      </div><progress></progress></div>`;
    const pending=remaining.length?`${L("另有","另有","Plus")} ${remaining.length} ${L("台排队","台排隊","queued")}`:"";
    const saved=reused?`${L("复用","沿用","Reused")} ${reused}`:"";
    const problem=failed.length?`${L("未返回","未傳回","Failed")} ${failed.length}`:"";
    const status=[pending,saved,problem].filter(Boolean).join(" · ");
    const now=deviceId?`${L("正在查询","正在查詢","Querying")} ${esc(deviceId)}`:"";
    const names=remaining.length||failed.length?`<details data-queue><summary>${now} · ${status}</summary>
      ${remaining.length?`<small>${L("待查询","待查詢","Queued")} · ${esc(remaining.join(" · "))}</small>`:""}
      ${failed.length?`<small class="dg-warn">${L("未返回","未傳回","Failed")} · ${esc(failed.join(" · "))}</small>`:""}</details>`:now?`<small>${now} ${status}</small>`:"";
    return `<div class="dg-progress"><div class="dg-line">
      <span>${L("正在读取","正在讀取","Loading")} ${rangeTitle(days)} · ${done} / ${total} ${L("台设备","部設備","devices")}</span>
      <button type="button" class="dg-link" data-do="cancel">${L("取消","取消","Cancel")}</button>
    </div><progress max="${total}" value="${done}"></progress>
    ${names}</div>`;
  }
  if(rangeError){
    const {days,reason}=rangeError;
    const message=({
      offline:L("数据桥未连接","資料橋未連線","Bridge offline"),
      busy:L("历史查询繁忙","歷史查詢繁忙","History service busy"),
      timeout:L("历史查询超时","歷史查詢逾時","History request timed out"),
      unsupported:L("当前数据源不支持跨日查询","目前資料來源不支援跨日查詢","Multi-day history unavailable"),
      mismatch:L("返回的设备或周期不匹配","傳回的設備或週期不符","Device or period mismatch"),
    })[reason] || L("未取得可用数据","未取得可用資料","No usable data");
    const retained=ctx?" · "+L("仍显示","仍顯示","Showing")+" "+rangeTitle(ctx.days):"";
    return `<p class="dg-warn">${rangeTitle(days)} · ${message}${retained}
      <button type="button" class="dg-link" data-period="${days}">${L("重试","重試","Retry")}</button></p>`;
  }
  return "";
}
function receive(input){
  const days=input.days;
  try{
    requestedMetric ||= metricKey(key);
    activate(input,p,true,input.previewAt);
    host.scrollTop=0;
  }catch(e){
    console.warn("Diagnostic period",e.message);
    rangeError={days};render();
  }
}
async function changeRange(days,force=false){
  if(request?.days===days && !force)return;
  const nextMetric=request?.metric || requestedMetric || metricKey(key);
  cancelRange();
  if(days===1){
    requestedMetric=nextMetric;
    contextInput=null;ctx=null;lastState=null;day="";pin="";selected=null;
    update();
    if(host)host.scrollTop=0;
    if((force || !ctx) && !data().roomHistoryLoading)void provider()?.requestRoomHistory?.(24,20,{force});
    return;
  }
  if(data().kind!=="live" || contextInput?.kind==="file")return;
  const job=request={controller:new AbortController(),days,done:0,total:9,previews:new Map(),metric:nextMetric || "co2"};
  host.scrollTop=0;
  render();
  try{
    const history=await loadRange(provider(),days,{force,signal:job.controller.signal,
      priority:()=>job.metric,onPreview:preview=>acceptPreview(job,preview),onProgress:status=>{
        if(request!==job)return;
        Object.assign(job,status);
        const container=root?.querySelector("[data-progress]");
        if(!container)return;
        const expanded=container.querySelector("[data-queue]")?.open;
        const active=document.activeElement;
        const restore=active?.closest("[data-progress]")===container;
        container.innerHTML=progressHtml();
        previewSurface(job);
        const details=container.querySelector("[data-queue]");
        if(details && expanded)details.open=true;
        if(restore)container.querySelector(active.tagName==="SUMMARY" && details?"summary":"button")?.focus({preventScroll:true});
      },
    });
    if(job!==request || !root || data().kind!=="live")return;
    const input=historyInput(history,false);
    if(!input)throw new Error("empty");
    requestedMetric=job.metric;
    input.previewAt=job.at;
    request=null;
    if(dialog)awaiting=input;
    else receive(input);
  }catch(e){
    if(job!==request || !root)return;
    request=null;
    if(e.name!=="AbortError")rangeError={days,reason:e.code};
    render();
  }
}
function loadCSV(name,text) {
  activate({name,text,kind:"file",source:"本机导入 CSV · 无设备绑定",capturedAt:new Date().toISOString()},p,true);
}
function refresh(){
  void changeRange(request?.days || ctx?.days || 1,true);
}
const historyLate=()=>contextInput?.kind==="site" && Date.now()-(ctx.a.end-8*3600000)>Math.max(2*ctx.a.stepMinutes,45)*60000;
export function update() {
  if(!host || contextInput?.kind==="file")return;
  if(data().kind!=="live")cancelRange();
  if(dialog){
    if(contextInput && (data().kind==="demo")!==(contextInput.kind==="demo"))dialog.close();
    return;
  }
  if(contextInput?.sampled && data().kind==="live"){
    if(lastState?.[3]!==data().connection.connected || lastState?.[5]!==historyLate()){
      lastState=[data().kind,null,null,data().connection.connected,null,historyLate()];
      render();
    }
    return;
  }
  const d=data(), history=d.roomHistory;
  const state=[d.kind,d.roomHistoryLoading,d.roomHistoryError,d.connection.connected,history,historyLate()];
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
let requestedMetric="";
function focusMetric(event) {
  const desired=metricKey(event.detail?.metric);
  if(!desired || !host)return;
  if(contextInput?.kind==="file"){
    requestedMetric=desired;
    void changeRange(1);
    return;
  }
  if(request){request.metric=desired;render();host.scrollTop=0;return;}
  if(!ctx){requestedMetric=desired;return;}
  if(contextInput.kind!=="site" && !byKey(desired,ctx.a))return;
  key=desired;pin="";day="";selected=null;
  render();host.scrollTop=0;
}
function openRoleCases(){
  if(ui.view!=="diagnostics" || !host?.isConnected || dialog)return;
  // A file left open in diagnostics must never supply evidence to the
  // home-screen work orders. The list is local and works without history.
  const kind=data().kind==="demo"?"demo":"site";
  openCases({ctx:!request && !awaiting && contextInput?.kind===kind?ctx:null,kind,show,L,changed:()=>render()});
}
function focusRequest(event){
  if(dialog || ui.view!=="diagnostics")return;
  focusMetric(event);
  if(event.detail?.openCases===true)openRoleCases();
}
function mountTools(){
  headerTools?.remove();headerTools=null;
  const close=host.parentElement?.querySelector("#panel-close");
  if(!close)return;
  headerTools=document.createElement("div");
  headerTools.className="dg-head-tools";
  headerTools.innerHTML=controls();
  headerTools.addEventListener("click",click);
  // The surrounding header doubles as the sheet drag handle on tablets.
  headerTools.addEventListener("pointerdown",event=>event.stopPropagation());
  headerTools.addEventListener("pointerup",event=>event.stopPropagation());
  close.before(headerTools);
}
export function mount(body, opts={}) {
  host=body;mountTools();
  stop?.();stop=null;
  const desired=metricKey(opts?.metric) || (!root && metricKey(new URLSearchParams(window.location.search).get("metric")));
  if(desired)requestedMetric=desired;
  window.addEventListener("zb202:diagnostic-focus",focusRequest);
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
  if(opts.snapshot && followSnapshot(opts.snapshot))return;
  if(requestedMetric && ctx){
    const metric=requestedMetric;requestedMetric="";
    focusMetric({detail:{metric}});
  }
  if(contextInput?.kind==="file" && !requestedMetric)render(); else update();
  if(opts?.openCases===true)openRoleCases();
}
export function unmount(){
  window.removeEventListener("zb202:diagnostic-focus",focusRequest);
  requestedMetric="";
  cancelRange();
  stop?.(); stop=null; badge?.remove(); badge=null;
  headerTools?.remove(); headerTools=null;
  host=null; root=null; screen=null; labels.clear();
  dialog?.close(); dialog=null;
}
on("scene-ready",()=>{ if (host && ctx) render(); });
export function markerReadout(id){return labels.get(id) || null;}
export const showingPlugs = () => request ? request.metric==="watts" : key==="watts" && contextInput?.kind==="site";
function readingLevel(k,n){
  if(k==="watts")return "normal";
  const metric=({temp:"temperature",rh:"humidity"})[k]||k;
  if(["co2","pm25"].includes(k) && p[k]!==defaults[k])return n>p[k]?"poor":"normal";
  return metricStatus(metric,n)?.level || "normal";
}
const changeUnit=k=>k==="rh"?L("个百分点","個百分點","pp"):unit(k);
function readingHint(row){
  if(!Number.isFinite(row[key])){
    const valid=r=>Number.isFinite(r[key]) && (!day || date(r.t)===day);
    const previous=ctx.a.rows.findLast(r=>r.t<row.t && valid(r));
    const next=ctx.a.rows.find(r=>r.t>row.t && valid(r));
    const other=previous || next;
    if(!other)return "";
    return `<button type="button" class="dg-link dg-recover" data-at="${other.t}">${glyph(previous?"arrow-left":"arrow-right")}
      ${previous?L("前一有值窗口","前一有值窗口","Previous valid window"):L("下一有值窗口","下一有值窗口","Next valid window")} · ${stamp(other.t)}</button>`;
  }
  const base=baselineHint(ctx,key,row.t,L);
  if(base || contextInput.kind!=="site")return base;
  const delta=adjacentChange(ctx.a,key,row,contextInput.membership,day);
  if(!delta)return "";
  return `<div class="di-base"><span>${L("较上窗","較上窗","Previous window")} · ${L("同一组测点","同一組測點","Same sensors")}</span>
    <b>${delta.change>0?"+":""}${fmt(delta.change,2)} ${changeUnit(key)}</b></div>`;
}
function sensorHint(sensors,row){
  if(key==="pm25"){
    const context=["co2","rh"].filter(k=>Number.isFinite(row[k]));
    return context.length?`<div class="dg-context"><span>${L("同窗房间读数","同窗房間讀數","Room in same window")}</span>
      ${context.map(k=>`<button type="button" class="dg-link" data-companion="${k}">${title(k)} ${value(k,row[k])} ${unit(k)} ${glyph("arrow-up-right")}</button>`).join("")}</div>`:"";
  }
  const detail=sensorComparison(sensors,key);
  if(!detail)return "";
  const text=key==="watts"?`${esc(detail.id)} · ${L("功率占比最高","功率佔比最高","Largest power share")} ${fmt(detail.share*100,1)}%`:
    `${L("同窗测点极差","同窗測點極差","Range across sensors")} · ${fmt(detail.spread,2)} ${changeUnit(key)}`;
  return `<small>${text}</small>`;
}
function missingHint(missing){
  if(!byKey(key,ctx.a)){
    if(key==="pm25")return L("请核对 AM308-01 的 PM2.5 上报和单位。","請核對 AM308-01 的 PM2.5 上報和單位。","Check the PM2.5 field and units reported by AM308-01.");
    if(key==="watts")return L("插座合计需要同一窗口内所有插座均有读数。请核对各设备覆盖。","插座合計需要同一窗口內所有插座均有讀數。請核對各設備覆蓋。","A total requires all plugs in the same window. Review device coverage.");
    return L("请核对环境测点的上报时间和字段。","請核對環境測點的上報時間和欄位。","Check reporting times and fields on the environmental sensors.");
  }
  return (missing?.length?esc(missing.join(", "))+" · ":"")+L("本窗口缺测，未计入统计。","本窗口缺測，未計入統計。","This window has no complete reading. Excluded from statistics.");
}
function selectRow(row){
  selected=row.t;
  const site=contextInput.kind==="site";
  const sensors=site?sourceAt(contextInput.history,key,row.t):[];
  const missing=key==="watts"?contextInput.missingPlugs?.get(row.t):null;
  if(!sensors.some(s=>s.id===pin))pin="";
  labels.clear();
  for(const s of sensors){
    if(pin && pin!==s.id)continue;
    const level=readingLevel(key,s.value);
    labels.set(s.id,{text:value(key,s.value),unit:unit(key),level,metric:key});
  }
  badge.hidden=!site || !sceneState.ready;
  const step=(n,label,arrow)=>`<button type="button" class="tw-icon-button" data-step="${n}" title="${label}" aria-label="${label}" ${row.t===(n<0?ctx.a.rows[0].t:ctx.a.rows.at(-1).t)?"disabled":""}>${glyph(arrow)}</button>`;
  const source=pin || title(key);
  const kind=sensors.length?(ctx.sampled?L("抽样","抽樣","Sample"):L("历史","歷史","History")):L("缺测","缺測","Missing");
  showOnDisplay(row,key,contextInput.kind,kind);
  badge.innerHTML=`${step(-1,L("上一个窗口","上一個窗口","Previous window"),"caret-left")}
    <span>${glyph("clock-counter-clockwise")} ${esc(source)} · ${kind}</span>
    <strong>${interval(row)} HKT</strong>
    ${step(1,L("下一个窗口","下一個窗口","Next window"),"caret-right")}`;
  const aggregate=!site?contextInput.kind==="file"?"CSV":L("模拟","模擬","Demo"):!sensors.length?kind:
    key==="watts"?L("插座合计","插座合計","Plug total"):sensors.length===1?esc(sensors[0].id):L("房间中位数","房間中位數","Room median");
  const region=$("[data-selection]",root);
  const display=value(key,row[key]);
  region.innerHTML=`<div class="dg-line">
    <div class="dg-reading"><strong class="dg-value ${display.length>9?"dg-long":""}">${display}</strong> <span>${unit(key)}</span></div>
    <div class="dg-stamp"><b>${aggregate}</b><time>${interval(row)}</time></div></div>`;
  $("[data-base]",root).innerHTML=readingHint(row);
  const sensorButtons=sensors.map(({id,value:n})=>{
    const enabled=sceneState.anchors.has(id);
    const place=!sceneState.ready?L("模型载入中","模型載入中","BIM loading"):L("无模型坐标","無模型座標","Unmapped");
    const hint=enabled?L("在模型中突出显示","在模型中突出顯示","Highlight in model"):place;
    const name=`${esc(id)} · ${value(key,n)} ${unit(key)}`;
    return `<button type="button" data-pin="${esc(id)}" ${enabled?"":"disabled"} aria-pressed="${pin===id}" title="${hint} · ${name}">
      ${enabled?glyph("crosshair"):""}<span>${esc(id)}</span><b>${value(key,n)} ${unit(key)}</b>${!enabled&&sceneState.ready?`<small>${place}</small>`:""}</button>`;
  }).join("");
  const check=pin||(sensors.length===1?sensors[0].id:null);
  const sensorCheck=check?`<div class="dg-evidence"><button type="button" class="tw-button tw-button-small" data-verify-sensor="${esc(check)}">${glyph("magnifying-glass")} ${L("核查","核查","Inspect")} ${esc(check)}</button>
    <small>${L("另查最近 24 小时，保留此处选时。","另查最近 24 小時，保留此處選時。","Open a separate 24h check. Your selection stays here.")}</small></div>`:"";
  for(const point of root.querySelectorAll("[data-event-point]")){
    if(Number(point.dataset.at)===selected)point.setAttribute("aria-current","time");
    else point.removeAttribute("aria-current");
  }
  $("[data-sensors]",root).innerHTML=sensors.length ?
    `<div class="dg-line"><h3>${title(key)} · ${L("测点","測點","Sensors")}</h3><small>${stamp(row.t)} HKT</small></div>
    ${sensorHint(sensors,row)}<div class="dg-pin-grid">${sensorButtons}</div>${sensorCheck}` : site && row[key]==null ?
    `<small>${missingHint(missing)}</small>`:"";
  emit("diagnosis");
}
function controls(){
  return `<div class="dg-tools">${action("refresh","arrows-clockwise",L("更新现场历史","更新現場歷史","Refresh history"),true)}
    ${action("settings","sliders-horizontal",L("诊断参数","診斷參數","Settings"),true)}
    ${action("import","upload-simple",L("导入 CSV","匯入 CSV","Import CSV"),true)}</div>`;
}
function sourceLine(){
  const {a}=ctx, file=contextInput.kind==="file",demo=contextInput.kind==="demo";
  const d=data();
  const warning=!file && !demo && ((!ctx.sampled && d.roomHistoryError) || historyLate() || !d.connection.connected);
  const label=file?esc(ctx.name):ctx.sampled?L("设备抽样","設備抽樣","Samples"):demo?L("模拟历史","模擬歷史","Demo history"):warning?L("上次历史","上次歷史","Cached history"):L("传感器历史","感測器歷史","Sensor history");
  const method=file||demo?L("间隔","間隔","Cadence"):ctx.sampled?
    L("末次读数","末次讀數","Last sample"):
    key==="pm25"&&ctx.particleSource==="AM308-window-samples"?L("样本均值","樣本均值","Sample mean"):L("均值","均值","Mean");
  const failed=ctx.sampled?contextInput.history?.failed?.length || 0:0;
  const labelText=`${file?"":"ZB202 · "}${label}`;
  const info=L("数据质量与来源","資料品質與來源","Coverage and sources");
  const summary=`${stamp(a.start)} – ${stamp(a.end)}${file?"":" HKT"}`;
  const cadence=`${fmt(a.stepMinutes,2)} min · ${method}`;
  return `${file||demo||warning||!headerTools?`<div class="dg-line dg-source">
      <button type="button" class="dg-link ${warning||demo||file?"dg-warn":""}" data-do="quality" title="${labelText} · ${info}">
        ${glyph(file?"file-csv":demo?"flask":"database")}<span>${labelText}</span></button>
      ${headerTools?"":controls()}</div>`:""}
    ${workflow()}
    ${rangeControls()}
    <button type="button" class="dg-time" data-do="quality" title="${labelText} · ${info}" aria-label="${labelText} · ${summary} · ${cadence} · ${info}">
      <span>${summary}</span><span>${cadence} ${glyph("info")}</span>
    </button>
    ${failed?`<button type="button" class="dg-link dg-warn" data-do="quality">${glyph("warning-circle")}${failed} ${L("台设备未返回，查看覆盖","台設備未傳回，查看覆蓋","devices unavailable. Check coverage")} ${glyph("caret-right")}</button>`:""}
    ${file?`<button type="button" class="dg-link" data-do="refresh">${L("CSV 未绑定模型 · 返回现场历史","CSV 未綁定模型 · 返回現場歷史","CSV is unlinked · Return to sensor history")}</button>`:""}
    ${!file && !ctx.sampled && d.roomHistoryLoading?`<small role="status">${L("正在更新…","正在更新…","Refreshing…")}</small>`:""}
    ${warning?`<p class="dg-warn">${L("连接中断或历史数据延迟，请检查时间。","連線中斷或歷史資料延遲，請檢查時間。","Connection or history delayed. Check the dates above.")}</p>`:""}`;
}
// Keep the previous report for cancellation without showing a stale curve
// or old markers underneath the newly selected duration.
function metricControls(cols,active,a){
  const has=k=>!a || byKey(k,a);
  return `<div class="dg-tabs dg-metrics ${cols.length>5?"dg-extra":""}" role="group" aria-label="${L("诊断指标","診斷指標","Diagnostic metric")}" style="--cols:${Math.min(cols.length,5)}">
      ${cols.map(k=>`<button type="button" aria-pressed="${active===k}" data-metric="${k}" class="${has(k)?"":"is-empty"}"
        title="${title(k)}${has(k)?"":" · "+L("暂无有效读数","暫無有效讀數","No valid readings")}">
        ${k==="watts"?L("功率","功率","Power"):k==="rh"?L("湿度","濕度","RH"):title(k)}</button>`).join("")}
    </div>`;
}

function previewSurface(job){
  if (request!==job || !root || stop) return; // Keep cursor and chart on progress events.
  const box=root.querySelector("[data-early]");
  if(!box)return;
  const metric=job.metric;
  const item=job.previews.get(metric);
  if(!item){
    const info=job.days===7?
      L("逐日分布 · 每 20 分钟取末次读数","逐日分佈 · 每 20 分鐘取末次讀數","Daily patterns · Last sample every 20 min"):
      L("相邻两周同一时段对照 · 每 72 分钟取末次读数","相鄰兩週同一時段對照 · 每 72 分鐘取末次讀數","Matched weeks · Last sample every 72 min");
    const set=metric==="watts"?L("4 台插座","4 部插座","4 plugs"):metric==="pm25"?"AM308-01":L("5 个环境测点","5 個環境測點","5 room sensors");
    box.innerHTML=`<div class="dg-preparing"><b>${rangeTitle(job.days)} · ${title(metric)}</b>
      <span>${info}</span><span>${set} · ${L("等待读数","等待讀數","Waiting for readings")}</span></div>`;
    return;
  }
  box.innerHTML=previewStrip(job)+'<div data-early-chart></div><div class="dg-line" data-early-at></div>';
  const choose=row=>{
    if(request!==job || job.metric!==metric)return;
    const area=box.querySelector("[data-early-at]");
    const range=stamp(row.t)+" – "+clock(row.t+60000*item.step)+" HKT";
    const reading=Number.isFinite(row[metric])?value(metric,row[metric])+" "+unit(metric):L("缺测","缺測","Missing");
    area.innerHTML=`<span>${range}</span><b>${reading}</b>`;
    job.at=row.t;
    labels.clear();
    for(const s of sourceAt(item.history,metric,row.t)){
      labels.set(s.id,{text:value(metric,s.value),unit:unit(metric),level:readingLevel(metric,s.value),metric});
    }
    badge.hidden=!sceneState.ready;
    showOnDisplay(row,metric,"site",L("预览","預覽","Preview"));
    badge.innerHTML=`<span>${glyph("clock-counter-clockwise")}${title(metric)} · ${L("预览","預覽","Preview")}</span><strong>${range}</strong>`;
    emit("diagnosis");
  };
  const row=chooseReading(item.rows,metric,job.at);
  stop=chart(box.querySelector("[data-early-chart]"),item.rows,metric,
    {...p,selectedT:row.t,screen:screenFor(metric,p),level:v=>readingLevel(metric,v),hkt:true},true,choose);
  choose(row);
}

function pendingView(job){
  const notice=L("完成查询后可核查和导出报告。","完成查詢後可核查和匯出報告。","Checks and reports are available once loading finishes.");
  root.innerHTML=`${workflow()}${rangeControls()}
    ${metricControls(["co2","pm25","watts","temp","rh"],job.metric)}
    <section data-early aria-label="${title(job.metric)}"></section>
    <small class="dg-early-note">${notice}</small>`;
  emit("diagnosis");
  previewSurface(job);
}
function render(){
  if(!root)return;
  stop?.(); stop=null; labels.clear(); badge.hidden=true; screen=null;
  if(request){pendingView(request);return;}
  if(!ctx){
    const d=data();
    const error=d.roomHistoryError || (d.roomHistory && !d.roomHistoryLoading);
    root.innerHTML=`<div class="dg-line"><span>ZB202</span>${headerTools?"":controls()}</div>${workflow()}${rangeControls()}
      <div class="dg-empty">${glyph(error?"warning-circle":"broadcast")}
      <b>${error?L("暂无可分析的历史窗口","暫無可分析的歷史窗口","No usable history yet"):d.roomHistoryLoading?L("正在读取房间历史","正在讀取房間歷史","Loading room history"):L("正在连接数据桥","正在連線資料橋","Connecting to the bridge")}</b>
      <p>${L("数据来自 ZB202 传感器。缺测时保留空白。","資料來自 ZB202 感測器。缺測時保留空白。","ZB202 sensors only. Missing readings are left blank.")}</p>
      ${action("refresh","arrows-clockwise",L("重试","重試","Retry"))}</div>`;
    emit("diagnosis"); return;
  }
  const {a}=ctx;
  const site=contextInput.kind==="site";
  // Keep the five known site metrics visible when a particular sensor fails.
  // A missing metric has a real empty state, never a fallback to another one.
  const cols=["co2","pm25","watts","temp","rh","people","ahu"].filter(k=>site?metricKey(k):byKey(k,a));
  const days=[...new Set(a.rows.map(r=>date(r.t)))];
  const daily=days.length>1 && a.end-a.start>86400000;
  if(!daily)day="";
  const e=visibleEvidence(ctx,key,day);
  const current=chooseReading(e.rows,key,selected);
  const daysControl=daily?`<select data-day aria-label="${L("按窗口起始日期查看","按窗口起始日期查看","Filter by window start date")}">
    <option value="">${L("全部日期","全部日期","All dates")}</option>${days.map(x=>`<option ${day===x?"selected":""}>${x}</option>`).join("")}</select>`:"";
  const missing=e.expected-e.count;
  const nextGap=e.firstMissing && (e.rows.find(r=>r.t>current.t && !Number.isFinite(r[key])) || e.firstMissing);
  const gaps=missing?`<button type="button" class="dg-link dg-missing" ${e.count && nextGap?`data-at="${nextGap.t}" title="${L("定位缺测窗口","定位缺測窗口","Locate missing window")} · ${stamp(nextGap.t)}"`:'data-do="quality"'}>
    <i aria-hidden="true"></i>${L("缺测","缺測","Missing")} ${missing}</button>`:"";
  const scope=day?`<button type="button" class="dg-link" data-do="unzoom">${glyph("arrow-u-up-left")}${L("返回全期","返回全期","Full period")}</button>`:"";
  const summary=summaryStrip(e,{L,value,unit,glyph});
  const study=ctx.sampled && e.profile;
  root.innerHTML=`${sourceLine()}
    ${metricControls(cols,key,a)}
    <div class="dg-body" data-active-metric="${key}">
      <div class="dg-trend">
        <div data-selection aria-live="polite"></div>
        <div data-base></div>
        <div data-plot></div>
        ${gaps||daysControl?`<div class="dg-line dg-data">
          <div class="dg-source-info">${gaps}${scope}</div>${daysControl}
        </div>`:""}
        ${summary}
      </div>
      <div class="dg-summary">
        ${site&&ctx.sampled&&key==="co2"&&!day?`<button type="button" class="tw-button tw-button-small" data-decay>${glyph("chart-line")}${L("CO₂ 衰减试验","CO₂ 衰減試驗","CO₂ decay study")}</button>`:""}
        ${site&&e.profile&&e.count?eventPanel(e.profile.timeline,L):""}
        ${study?weeklySummary(e,L,glyph)+rangeInsights(ctx,key,L):""}
        ${metricBrief(ctx,e,{L,glyph})}
        <div data-sensors></div>
        ${key==="watts" && a.kWh!=null && !day?energy():""}
        ${site && e.partial?`<button type="button" class="dg-link dg-warn dg-device-gaps" data-do="quality">${glyph("warning-circle")}${title(key)} · ${L("全期部分设备缺读","全期部分設備缺讀","Incomplete device coverage over full period")} ${glyph("caret-right")}</button>`:""}
      </div>
    </div>`;
  const expanded=root.querySelector("[data-event-details]");
  if(expanded)expanded.ontoggle=()=>toggleEventDetails(e.profile.timeline,expanded.open);
  selectRow(current);
  stop=chart($("[data-plot]",root),e.rows,key,{...p,selectedT:current.t,screen:screenFor(key,p),level:v=>readingLevel(key,v),hkt:contextInput.kind!=="file"},false,row=>selectRow(row));
  const slider=$("[data-reduction]",root);
  if(slider)slider.oninput=()=>{p.reduction=Number(slider.value);$(".dg-result",root).innerHTML=scenario();};
}
function checklist(){
  const {a,issues,records}=ctx;
  const done=issues.filter(i=>records[i.key]?.status===statuses[2]).length;
  const doneText=L("已核查","已核查","checked");
  const d=show(L("核查清单","核查清單","Checklist"),`<div class="dg-review">
    <div class="dg-line"><span>${stamp(a.start)} – ${stamp(a.end)} ${contextInput.kind==="file"?"":"HKT"}</span>
      <b>${done} / ${issues.length} ${doneText}</b></div>
    <progress max="${Math.max(1,issues.length)}" value="${done}" aria-label="${doneText}"></progress>
    ${issues.map(i=>{
      const item=describeIssue(i,a,p,getLang());
      const s=records[i.key]?.status || statuses[0];
      return `<button type="button" class="dg-issue" data-issue="${i.key}" data-tone="${s===statuses[2]?"good":i.tone}">
        ${glyph(s===statuses[2]?"check-circle":i.icon)}
        <span><b>${esc(item.title)}</b><small>${esc(item.short)}</small></span>
        <span class="dg-status">${statusName(s)}</span>${glyph("caret-right")}</button>`;
    }).join("") || `<p>${L("已接入的指标未触发当前规则。","已接入的指標未觸發目前規則。","No checks triggered by the available metrics.")}</p>`}
    <div class="dg-line"><button type="button" class="dg-link" data-do="quality">${glyph("database")}${L("数据质量与来源","資料品質與來源","Coverage & sources")}</button>
      <button type="button" class="dg-link" data-do="log">${glyph("notebook")}${L("核查记录","核查記錄","Check log")}</button></div>
    </div>`);
  $(".dg-review",d).addEventListener("click",click);
}
function energy(){
  const {a}=ctx;
  return `<section class="dg-energy"><div class="dg-line"><h3>${L("插座用电","插座用電","Plug energy")}</h3><b>${fmt(a.kWh,3)} kWh</b></div>
    <p>${a.offKWh==null?L("没有可计量的排程外窗口。","沒有可計量的排程外窗口。","No metered windows outside the schedule."):
      `${L("排程外","排程外","Outside schedule")} · ${fmt(a.offKWh,3)} kWh · HK$ ${fmt(a.offCost,2)}`}</p>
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
  const firstIncomplete=ctx.sampled && ctx.days===30 && !a.columns.some(k=>Number.isFinite(a.rows[0][k]));
  const d=show(L("数据质量与来源","資料品質與來源","Coverage & sources"),`<p>${esc(ctx.name)} · ${date(a.start)} ${clock(a.start)} – ${date(a.end)} ${clock(a.end)} ${sources?"HKT":""}</p>
    ${ctx.sampled?`<p>${L("按窗口起点标时。末次读数不代表整段时长或能耗。","按窗口起點標時。末次讀數不代表整段時長或能耗。","Time labels mark window starts. Last observations cannot establish duration or energy.")}</p>`:""}
    <p>${L("时序覆盖","時序覆蓋","Timeline coverage")} ${pct(a.coverage)} · ${a.sampled?L("窗口末次抽样","窗口末次抽樣","Last samples"):fmt(Math.max(0,a.includedHours-(a.bridgeStepMinutes?a.emptyRows*a.stepMinutes/60:0)),2)+" h"} · ${a.emptyRows} ${L("个空窗","個空窗","empty windows")} · ${a.gaps} ${L("处时间戳断档","處時間戳斷檔","timestamp gaps")}</p>
    ${firstIncomplete?`<p>${L("首窗无读数。30 天请求的起点可能落在窗口中间，系统会排除不完整的首窗。","首窗無讀數。30 天請求的起點可能落在窗口中間，系統會排除不完整的首窗。","The first window is blank. A 30-day request can start mid-window. Partial first windows are excluded.")}</p>`:""}
    ${ctx.period?`<details class="di-device-list"><summary>${L("逐设备覆盖","逐設備覆蓋","Coverage by device")} · ${ctx.period.partial} ${L("项不完整","項不完整","incomplete")}</summary>
      ${ctx.period.devices.map(v=>`<div class="dg-line"><span>${esc(v.id)} · ${title(v.key)}</span><span class="${v.count<v.expected?"dg-warn":""}">${v.count}/${v.expected}</span></div>`).join("")}</details>`:""}
    ${columns.map(k=>{
      const missed=a.rows.filter(r=>r[k]==null);
      return `<div class="dg-q"><div class="dg-line"><b>${title(k)}</b><span>${a.stats[k].count} / ${a.rows.length+a.missing}</span></div>
      ${sources?`<small>${esc(sources[k]?.join(" · ") || "—")}</small>`:""}
      ${missed.length && a.stats[k].count?`<details><summary>${L("缺测","缺測","Missing")} · ${missed.length}${missed.length>100?L("（显示前 100 项）","（顯示首 100 項）"," (first 100)"):""}</summary>${missed.slice(0,100).map(row=>{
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
  openCases({ctx:request || awaiting ? null : ctx,kind:contextInput?.kind || (data().kind==="demo"?"demo":"site"),issueKey,show,L,seedNote,changed:()=>render()});
}
function task(id,fromChecklist=false){
  const {a,records,issues}=ctx;
  const item=describeIssue(issues.find(x=>x.key===id),a,p,getLang());
  const rec=records[id]||{};
  const peak=item.peak;
  const times=item.runs || [];
  const d=show(item.title,`${fromChecklist?`<button class="dg-link" type="button" data-back>${glyph("caret-left")}${L("核查清单","核查清單","Checklist")}</button>`:""}<p>${esc(item.evidence)}</p>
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
  if(fromChecklist)$("[data-back]",d).onclick=checklist;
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
    if(fromChecklist)checklist();
  };
}
function chooseDay(e){
  if(!e.target.matches("[data-day]"))return;
  day=e.target.value;pin="";render();
  $("[data-day]",root)?.focus({preventScroll:true});
}
function click(e){
  const button=e.target.closest("button");
  if(!button || button.disabled)return;
  const {pin:id,at,issue,do:actionId,period,companion}=button.dataset;
  if(button.dataset.decay!==undefined && contextInput?.kind==="site" && ctx?.sampled){
    const snapshot=contextInput.history;
    void import("../decay-study.js").then(m=>{if(host&&contextInput?.history===snapshot)m.openDecay(snapshot);});
    return;
  }
  if(button.dataset.verifySensor && contextInput.kind==="site"){
    openEvidence(button.dataset.verifySensor,key);
    return;
  }
  if(button.dataset.signal && contextInput.kind==="site"){
    const start=focusEvent(ctx.period?.profiles[key]?.timeline,Number(button.dataset.signal));
    if(start==null)return;
    selected=start;pin="";render();
    const focus=root.querySelector(".dg-event-types [aria-pressed=true]");
    focus?.focus({preventScroll:true});
    root.querySelector(".dg-event")?.scrollIntoView({block:"nearest"});
    return;
  }
  const metric=button.dataset.metric||companion;
  if(period){void changeRange(Number(period));return;}
  const {study,plug,peak,date:dateId}=button.dataset;
  if(dateId){
    day=dateId;pin="";selected=null;render();
    $("[data-selection]",root)?.scrollIntoView({block:"nearest"});
    return;
  }
  if(study){
    openStudy(study,{ctx,key,L,show,membership:contextInput.membership,jump:(metric,t,zoom)=>{
      key=metric;pin="";day=zoom?date(t):"";selected=t;render();host.scrollTop=0;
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
  if(metric){
    if(request)request.metric=metric;else {key=metric;pin="";}
    render();
    $("[data-metric][aria-pressed=true]",root)?.focus({preventScroll:true});
    if(companion)$("[data-selection]",root)?.scrollIntoView({block:"nearest"});
    return;
  }
  if(id){
    pin=pin===id?"":id;
    selectRow(ctx.a.rows.find(r=>r.t===selected));pulseMarker(id);return;
  }
  if(at){
    selected=Number(at);pin="";render();
    $("[data-selection]",root)?.scrollIntoView({block:"nearest"});return;
  }
  if(issue){
    const item=ctx.issues.find(i=>i.key===issue);
    if(byKey(item.metric||issue,ctx.a)){key=item.metric||issue;pin="";day="";selected=item.peak;render();}
    task(issue,Boolean(button.closest(".dg-review")));return;
  }
  if(request && (actionId==="checks" || actionId==="report"))return;
  if(actionId==="checks"){checklist();return;}
  if(actionId==="unzoom"){day="";pin="";render();return;}
  if(actionId==="refresh"){refresh();return;}
  if(actionId==="quality"){quality();return;}
  if(actionId==="cases"){cases();return;}
  if(actionId==="log"){logbook();return;}
  if(actionId)openTool(actionId,{ctx,p,L,show,initial,loadCSV,apply:opts=>{
    if(ctx)activate(contextInput,opts);else p=opts;
  }});
}

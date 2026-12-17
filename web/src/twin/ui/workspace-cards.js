import { t, pick, formatNumber } from "../i18n.js";
import { settings } from "../state.js";
import { data } from "../data/store.js";
import { deviceById, registry } from "../data/devices.js";
import { rankMeters } from "../data/workspaces.js";
import { SITE } from "../config/site.js";
import { PLUG_IDS, latestPlugDemand, afterHoursPlugEnergy, todayPlugEnergy } from "../data/plug-energy.js";
import { healthSummary, isSuspect, alarms, roomMetric, metricStatus, occupancyInfo, recommendationState, socketInfo, silenceLimitMs, todaySummary, lastReadingAt } from "../data/derived.js";
import { caseSummary } from "../../review/cases.js";
import { statusLine } from "./policy-lab.js";
import { homeProjection } from "./policy-store.js";
import { feedbackHtml } from "./today.js";
import { escapeHtml as esc, icon, toast } from "./dom.js";
import { printWeeklyReport } from "./export.js";

const L = (zh,tc,en)=>pick({zh,"zh-Hant":tc,en});
const fmt = (n,d=0,suffix="") => Number.isFinite(n) ? formatNumber(n,d)+suffix : "—";
const percent = v => Number.isFinite(v) ? fmt(100*v,0,"%") : "—";
const head = text => `<h3>${esc(text)}</h3>`;
const note = text => `<p>${esc(text)}</p>`;
const figure = (label,value,unit="")=>`<div class="wp-figure"><span>${esc(label)}</span><strong>${esc(String(value))}<small>${esc(unit)}</small></strong></div>`;
function row(label,value,action,flag=false) {
  const tag=action?"button":"div";
  return `<${tag} class="wp-row${flag?" wp-attention":""}" ${action?`type="button" data-work-action="${esc(action)}"`:""}>
    <span>${esc(label)}</span><strong>${esc(String(value))}</strong>${action?icon("ph-caret-right"):""}</${tag}>`;
}
const button = (text,action,glyph) => `<button type="button" class="wp-action" data-work-action="${esc(action)}">${icon(glyph)}${esc(text)}</button>`;
const actions = (...buttons) => `<div class="wp-actions">${buttons.join("")}</div>`;
const nowAvailable = () => (settings.demo || data().connection?.connected) && lastReadingAt();
const waiting = () => note(t(data().connection?.known ? data().connection.connected ? "waitingData" : "disconnected" : "connecting"));
const reading = key => {
  const metric = roomMetric(key);
  if (!nowAvailable() || metric.stale || !Number.isFinite(metric.value)) return null;
  return metric.value;
};
const pmAlert = () => {
  const value = reading("pm25");
  return value != null && metricStatus("pm25",value)?.level==="poor";
};
const pmCheck = ()=>row("AM308-01 · PM2.5",fmt(reading("pm25"),0," µg/m³"),"diagnose:pm25",pmAlert());
const checkNote = ()=>settings.demo ? note(L("演示读数","示範讀數","Demo data")) :
  row(L("单点偏高，核查测点","單點偏高，核查測點","High reading · Inspect"),"AM308-01","evidence:AM308-01");
const risk = () => (pmAlert()?pmCheck()+checkNote():"");

export async function weekly() {
  try { await printWeeklyReport(); }
  catch(error) { console.warn("Weekly report unavailable",error); toast(t("historyFailed")); }
}

function facility() {
  const cases=caseSummary(settings.demo?"demo":"site");
  const open=alarms().filter(a=>a.state==="active");
  const info=todaySummary();
  const actionLabel=L("待确认告警","待確認告警","Open alerts");
  const actionsOpen=cases.error?"—":String(cases.open);
  const intro = nowAvailable() ? figure(actionLabel,String(open.length)) + risk() : waiting();
  return {
    main:intro +
      row(L("本机待跟进工单","本機待跟進工單","Open orders · local"),actionsOpen,"cases") +
      row(L("其中已逾期","其中已逾期","Overdue"),cases.error?"—":String(cases.overdue),"cases",cases.overdue>0) +
      (cases.error?note(L("无法读取本机工单","無法讀取本機工單","Local orders unavailable")):"")+
      actions(button(t("diagTitle"),"view:diagnostics","ph-heartbeat"),button(t("weeklyReport"),"weekly","ph-file-text")),
    side:head(L("今日运行","今日運行","Today in ZB202"))+
      row(L("工时 CO₂ 未越线","工時 CO₂ 未越線","Work hours · CO₂ in range"),percent(info?.compliance),"diagnose:co2")+
      row(L("CO₂ 时序覆盖","CO₂ 時序覆蓋","CO₂ coverage"),percent(info?.completeness),"diagnose:co2")+
      row(L("插座已测电量","插座已測電量","Metered plug energy"),fmt(todayPlugEnergy(data().roomHistory)?.kWh,2," kWh"),"view:energy")+
      note(L("已结束时段 · HKT","已結束時段 · HKT","Closed intervals · HKT"))+
      actions(button(L("看设备","看設備","Devices"),"view:devices","ph-cpu"),button(L("新风预测","新風預測","Forecast"),"view:ai","ph-sparkle"))
  };
}

function operator() {
  const h=healthSummary(), n=h.online+h.fault+h.offline;
  const service=data().deviceHealth;
  const list=rankMeters(service,data().snapshots,isSuspect);
  const issues=list.filter(r=>r.concern);
  const rows=(issues.length?issues:list).slice(0,4).map(r=>row(r.id,
    r.flagged? t("readingSuspect") : r.low ? fmt(r.battery,0,"%") + " · " + L("电池","電池","battery") : fmt(r.coverage,1,"%"),
    "sensor:"+r.id,r.concern)).join("");
  const total=registry.devices.filter(d=>d.model!=="WEATHER");
  const mapped=total.filter(d=>d.sensorGuid).length;
  const main = nowAvailable() ?
    figure(t("devicesOnline"),h.online," / "+n)+
    row(t("offline"),h.offline,"view:devices",h.offline>0)+row(t("fault"),h.fault,"view:devices",h.fault>0)+
    row(L("有 BIM 位置","有 BIM 位置","Located in BIM"),mapped+" / "+total.length,"view:devices") : waiting();
  return {
    main:main + actions(button(t("tabDevices"),"view:devices","ph-cpu"),button(L("本机工单","本機工單","Orders"),"cases","ph-clipboard-text")),
    side:head(L("巡检顺序","巡檢次序","Inspection queue"))+
      (pmAlert()?row("AM308-01", L("复核 PM2.5","覆核 PM2.5","Check PM2.5"),"sensor:AM308-01",true):"")+
      (service?.error?note(t("historyFailed")):!service?note(t("loading")):
       note(issues.length? L("优先核查缺报、低电量和可疑读数","優先核查缺報、低電量和可疑讀數","Missing data, low batteries and suspect signals first"):
       L("过去 24 小时 · 定时上报完整率从低到高","過去 24 小時 · 定時上報完整率從低到高","Past 24h · periodic devices by reporting completeness"))+rows)
  };
}

let cachedShift;
function shiftUse(history) {
  const minute=Math.floor(Date.now()/60000);
  if (cachedShift?.history!==history || cachedShift?.minute!==minute) {
    cachedShift={ history,minute, result:afterHoursPlugEnergy(history,SITE.energySchedule.sockets) };
  }
  return cachedShift.result;
}
function energy(ratio) {
  const now = Date.now();
  const meters = PLUG_IDS.map(id=>({...socketInfo(id),maxAgeMs:silenceLimitMs(deviceById(id))}));
  const demand = latestPlugDemand(meters,now);
  const rows = meters.sort((a,b)=>(b.power??-1)-(a.power??-1)).map(m=>row(m.id,
    demand.missing.includes(m.id)||!nowAvailable()?"—":fmt(m.power, m.power<100?1:0," W"),"sensor:"+m.id)).join("");
  const shift = settings.demo ? null : shiftUse(data().roomHistory);
  const available = shift?.kWh != null && shift.coverage>=.8;
  const savings = available ? shift.kWh * ratio/100 : null;
  const label=L("假设削减","假設削減","Assumed reduction");
  const choices=[10,25,50].map(rate=>`<button type="button" data-work-action="rate:${rate}" aria-pressed="${rate===ratio}">${rate}%</button>`).join("");
  return {
    main:figure(L("插座最近有效功率","插座最近有效功率","Latest valid plug load"),fmt(nowAvailable()?demand.value:null,3)," kW")+
      rows+note(L("各插座最新读数合计","各插座最新讀數合計","Sum of latest readings"))+
      actions(button(t("tabEnergy"),"view:energy","ph-plug"),button(L("负荷诊断","負荷診斷","Load history"),"diagnose:power","ph-chart-line")),
    side:head(L("排程外用电试算","排程外用電試算","After-hours scenario"))+
      row(L("近 24 h 已测","近 24 h 已測","Metered · 24 h"),fmt(shift?.kWh,2," kWh"),"diagnose:power")+
      row(L("排程外覆盖率","排程外覆蓋率","Off-hours coverage"),percent(shift?.coverage))+
      (available?`<div class="wp-rate"><label>${label}</label><div role="group" aria-label="${label}">${choices}</div></div>`+
       figure(L("预计减少用电","預計減少用電","Estimated reduction"),fmt(savings,2)," kWh"):
       note(L("需四路插座均有读数，覆盖率 ≥80%。","需四路插座均有讀數，覆蓋率 ≥80%。","Requires all four plugs and ≥80% coverage.")))+
      note(L("周一至周五 08:00–20:00 HKT","週一至週五 08:00–20:00 HKT","Mon–Fri 08:00–20:00 HKT"))
  };
}

function occupant() {
  const occ=occupancyInfo();
  const { rec, valid, stale } = recommendationState();
  const project = valid && !stale && rec?.ahu?.running !== false && nowAvailable() ? homeProjection() : null;
  const seats=occ?.measured && occ.totalSeats && occ.seats===occ.totalSeats;
  return {
    main:(nowAvailable()?
      figure(seats?L("空闲座位","空閒座位","Free seats"):L("已感应占用","已感應佔用","Detected occupied seats"),
      seats ? fmt(occ.totalSeats-occ.count) : occ?.measured ? fmt(occ.count) : "—",seats?" / "+occ.totalSeats:"")+
      (!seats && occ?.totalSeats ? note(L("有信号座位","有訊號座位","Reporting seats")+" · "+occ.seats+" / "+occ.totalSeats):"")+
      row(t("temperature"),fmt(reading("temperature"),1," °C"),"diagnose:temperature")+
      row(t("humidity"),fmt(reading("humidity"),0,"%"),"diagnose:humidity")+
      pmCheck()+(pmAlert()?checkNote():"") : waiting())+
      actions(button(t("tabEnvironment"),"view:environment","ph-thermometer-simple"),button("CO₂ · "+fmt(reading("co2"),0," ppm"),"diagnose:co2","ph-chart-line")),
    side:head(L("接下来一小时","接下來一小時","Next hour"))+
      (project?figure(L("预计 CO₂ 峰值","預計 CO₂ 峰值","Projected CO₂ peak"),fmt(project.peak)," ppm")+
       (project.holds?.length?note(statusLine(project)):""):
       note(valid&&!stale&&rec?.ahu?.running===false?t("ahuOffTitle"):t("aiWaiting")))+
       actions(button(L("查看新风依据","查看新風依據","Ventilation details"),"view:ai","ph-wind"))+
       feedbackHtml()
  };
}
export function cards(ratio) {
  return ({facility,operator,energy,occupant}[settings.role] || facility)(ratio);
}

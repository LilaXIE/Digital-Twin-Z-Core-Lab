import { activityForIntent,explainActivity } from "./activity-state.js";
import { openCaseCount } from "./assistant-case-store.js";
import { energyBasis, energyText, statusLine } from "./policy-lab.js";
// AI details (section 7.2), carried over from the local strategy.html with all of its content:
// summary tiles, the indoor-environment forecast with its accuracy, estimated savings, CO₂ under the
// recommendation against existing operation, occupancy timeline, airflow history, the assumptions
// behind the recommendation, the former AI card's control mode and supply-air setpoint, meeting
// schedule, and the internal shadow-mode section. The card grows into this page (View Transition).
import { t, pick, getLang, clockTime, dateTime, locale } from "../i18n.js";
import { bindAnalysisSidebar } from "./analysis-sidebar.js";
import { ui, settings, setView, on, emit } from "../state.js";
import { data, provider } from "../data/store.js";
import { recommendationState } from "../data/derived.js";
import { energyPeriods } from "../data/policy-energy.js";
import { sameForecastCycle, supported } from "../data/policy-climate.js";
import { stepWithArrival } from "../../../../scripts/strategy/co2-model.mjs";
import { FORECAST_LEVELS, FORECAST_RANGES, TARGET_VIEW, TRACK_LEADS, accuracyRows, fanData, forecastState, forecastTargets, leadParts, skillParts, trackPoints } from "../data/forecast-view.js";
import { forecastLog } from "../data/forecast-capture.js";
import { SLOT_MS } from "../../../../scripts/forecast/grid.mjs";
import { partitionForecasts } from "../data/forecast-records.js";
import { auditSelector, backtestPanel, boundsNotice, issuedCsv, issuedPanel, issuedTrend, replayPanel } from "./forecast-audit.js";
import { openEvidence } from "./open-evidence.js";
import { lineChart, legend, cssVar } from "./charts/timeline.js";
import { fanChart } from "./charts/fan.js";
import { escapeHtml, icon, term } from "./dom.js";
import { ahuHours, dayTime, reasonText } from "./ai-text.js";
import { SITE } from "../config/site.js";
import { exportSavingsCsv, printWeeklyReport } from "./export.js";
import { savingsEvidence } from "./savings-evidence.js";
import { controlUnlocked, unlockControl } from "./sockets.js";
import { updateViewInset } from "./panel.js";

import { bindMethods, renderMethods, methodsText, methodPicker, selectedScenario } from "./ventilation-methods.js";

const page = () => document.getElementById("ai-page");
let builtForLanguage = null;
let resizeFrame = 0;
const number = (value, digits = 0) => (Number.isFinite(value) ? value.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits }) : "");
const part = (name) => page().querySelector(`[data-part="${name}"]`);
// What the two forecast cards show; kept across re-renders.
const view = { target: "co2", rangeHours: 24, trackLead: 60, proof: "replay" };
const L = (zh, traditional, en) => pick({ zh, "zh-Hant": traditional, en });
const measuredLabel = () => data().kind === "demo" ? L("演示读数", "示範讀數", "Demo reading") : t("measured");

let chromeObserver;
function build() {
  chromeObserver?.disconnect();
  const expanded = page().classList.contains("is-full");
  const expandLabel = escapeHtml(t(expanded ? "collapse" : "expand"));
  const sidebarLabel = L("分析侧栏","分析側欄","Analysis sidebar");
  page().innerHTML = `<div class="tw-ai-inner">
    <header class="tw-ai-top">
      <button type="button" class="tw-icon-button" data-action="close" aria-label="${escapeHtml(t("back"))}">${icon("ph-arrow-left")}</button>
      <button type="button" class="tw-icon-button" data-action="sidebar" aria-label="${sidebarLabel}" title="${sidebarLabel}" aria-controls="ai-sidebar" aria-expanded="false">
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="M9 4v16"/></svg>
      </button>
      <div><p data-part="eyebrow"></p><h1 id="ai-page-title"></h1></div>
      <span class="tw-pill tw-ai-connection" data-part="connection"></span>
      <button type="button" class="tw-icon-button" data-action="ask-trial" aria-label="${escapeHtml(t("assistantTitle"))}" title="${escapeHtml(t("assistantTitle"))}">${icon("ph-sparkle")}</button>
      <button type="button" class="tw-icon-button" data-action="expand" aria-label="${expandLabel}" title="${expandLabel}">${icon(expanded ? "ph-arrows-in-simple" : "ph-arrows-out-simple")}</button>
      <button type="button" class="tw-icon-button" data-action="close" aria-label="${escapeHtml(t("close"))}">${icon("ph-x")}</button>
    </header>
    <div class="tw-ai-workspace">
    <div class="tw-ai-dismiss" hidden></div>
    <aside id="ai-sidebar" class="tw-ai-sidebar" aria-label="${sidebarLabel}" hidden>
      <div class="rd-panel">
      <div class="rd-nav">
        <button type="button" data-rd-expand aria-expanded="true" aria-controls="rd-body">${icon("ph-chart-line")}${L("调度对照","調度對照","Dispatch")}</button>
        <button type="button" data-rd-audit>${icon("ph-wave-sine")}${L("模型评比","模型評比","Models")}</button>
        <button type="button" data-rd-mixing>${icon("ph-sliders-horizontal")}${L("物理校准","物理校準","Calibration")}</button>
        <button type="button" data-rd-investigate>${icon("ph-sparkle")}${L("自动调查","自動調查","Investigate")}</button>
      </div>
      <div class="mp-toolbar">
        <div class="rd-switch mp-mode" role="group" aria-label="${L("调度视图","調度檢視","Dispatch view")}">
          <button type="button" data-mp-mode="current" aria-pressed="true">${L("当前运行","目前運行","Live")}</button>
          <button type="button" data-mp-mode="plan" aria-pressed="false">${L("活动规划","活動規劃","Activity plan")}</button>
        </div>
        <button type="button" data-case-open hidden></button>
      </div>
      <div data-rd-status role="status" hidden></div>
      <p data-rd-empty class="tw-caption" hidden></p>
      </div>
      <div class="tw-policy-rail">${methodPicker()}
        <button type="button" class="tw-button tw-button-small" data-action="method-report" aria-controls="tw-method-panel" aria-label="${escapeHtml(methodsText().rationale)}" aria-expanded="false">${icon("ph-book-open")} <span>${escapeHtml(methodsText().rationale)}</span></button>
      </div>
    </aside>
    <div class="tw-analysis-grid" tabindex="-1">
    <section class="tw-card rd-panel" data-dispatch>
      <div id="rd-body">
        <div class="rd-case" data-rd-archive hidden>
          <div><b data-rd-notice></b><span data-rd-scope></span></div>
          <button type="button" data-rd-toggle></button>
        </div>
        <div data-meeting-host hidden></div>
        <div data-activity-records hidden></div>
        <div data-rd-presets class="rd-presets"></div>
        <div data-rd-view></div>
      </div>
    </section>
    <section class="tw-card tw-method-panel" id="tw-method-panel" hidden></section>
    <div data-policy-dashboard>
      <section class="tw-card" data-policy-summary aria-live="polite"></section>
      <section class="tw-card" data-policy-compare hidden></section>
      <div class="tw-grid-2">
        <section class="tw-card" data-policy-chart="ppm"></section>
        <section class="tw-card" data-policy-chart="q"></section>
      </div>
      <section class="tw-card" data-policy-steps hidden></section>
    </div>
    <h2 class="tw-shared-heading" data-site-heading>${escapeHtml(methodsText().results)}</h2>
    <section class="tw-card" data-part="forecast" hidden></section>
    <section class="tw-card" data-part="accuracy" hidden></section>
    <section class="tw-card" data-part="energy"></section>
    <section class="tw-card" data-part="review"></section>
    <div class="tw-grid-2">
      <section class="tw-card"><header><h2 data-part="occ-title"></h2><div data-part="occ-legend"></div><p class="tw-panel-subtitle" data-part="occ-sub"></p></header><div class="tw-chart" data-part="occ-chart"></div><details class="tw-table-view"><summary data-part="table-label"></summary><div data-part="occ-table"></div></details></section>
      <section class="tw-card"><header><h2 data-part="air-title"></h2><div data-part="air-legend"></div><p class="tw-panel-subtitle" data-part="air-sub"></p></header><div class="tw-chart" data-part="air-chart"></div><details class="tw-table-view"><summary data-part="table-label"></summary><div data-part="air-table"></div></details></section>
    </div>
    <section class="tw-card" data-part="assumptions" hidden></section>
    <section class="tw-card" data-part="control"></section>
    <h2 class="tw-shared-heading" data-part="records-title"></h2>
    <section class="tw-card" data-part="calendar"></section>
    <section class="tw-card" data-part="internal" hidden></section>
    <section class="tw-card" data-comfort></section>
      </div>
    </div>
  </div>`;
  page().querySelector("[data-case-open]").addEventListener("click",()=>emit("assistant-cases"));
  const status=page().querySelector("[data-rd-status]");
  const announce=message=>{status.hidden=!message; status.textContent=message;};
  page().querySelector("[data-rd-investigate]").addEventListener("click",()=>emit("assistant-investigate"));
  page().querySelector("[data-rd-audit]").addEventListener("click",()=>{
    status.dataset.forecast=String(!currentForecast());
    if (!currentForecast()) return announce(L("等待预测","等待預測","Awaiting forecast"));
    announce("");
    view.proof="replay";
    view.target="co2";
    view.trackLead=60;
    renderForecastCards();
    const host=part("accuracy");
    host.scrollIntoView({block:"start"});
  });
  page().querySelector("[data-rd-mixing]").addEventListener("click",async()=>{
    delete status.dataset.forecast;
    if(data().kind!=="live")return announce(L("校准需要现场历史。","校準需要現場歷史。","Calibration needs site history."));
    announce("");
    try {
      const {openMixing}=await import("./decay-study.js");
      if(!page().hidden && data().kind==="live")openMixing();
    } catch {
      announce(L("未能加载校准，请重试。","未能載入校準，請重試。","Could not load calibration. Please retry."));
    }
  });
  page().querySelectorAll('[data-action="close"]').forEach((button) => button.addEventListener("click", () => setView("home")));
  page().querySelector('[data-action="expand"]').addEventListener("click", () => {
    const full = page().classList.toggle("is-full");
    const button = page().querySelector('[data-action="expand"]');
    button.innerHTML = icon(full ? "ph-arrows-in-simple" : "ph-arrows-out-simple");
    button.setAttribute("aria-label", t(full ? "collapse" : "expand"));
    button.title = t(full ? "collapse" : "expand");
    renderAiPage();
    updateViewInset();
  });
  const surface = page();
  chromeObserver = bindAnalysisSidebar(surface, scheduleChartLayout);
  bindMethods(surface, renderAiPage);
  builtForLanguage = getLang();
}

const recText = reasonText;
const modeName = (mode) => t(`mode${mode}`) || mode;

function renderHeader() {
  const dataset = data();
  const connection = page().querySelector('[data-part="connection"]');
  const connected = dataset.kind === "demo" || dataset.connection.connected;
  connection.dataset.level = connected ? "good" : "offline";
  connection.textContent = dataset.kind === "demo" ? t("badgeDemo") : connected ? t("connected") : t("disconnected");
  part("records-title").textContent = dataset.kind === "demo" ? t("badgeDemo") : methodsText().siteRecords;
  page().querySelector('[data-part="eyebrow"]').textContent = t("aiPageEyebrow");
  page().querySelector("#ai-page-title").textContent = t("aiTitle");

}

// From the former AI card: auto/manual mode and the supply-air setpoint. Read-only without AHU
// data and FMO authorisation (demo mode shows the virtual values).
function renderControl() {
  const host = page().querySelector('[data-part="control"]');
  const { rec } = recommendationState();
  const demo = rec?.demo;
  const { row, name } = selectedScenario();
  const s = methodsText();
  // The mode switch can never be used before AHU data and FMO authorisation exist, so customers see
  // a plain statement instead of two disabled buttons; internal mode keeps the full detail.
  const showSwitch = Boolean(demo) || settings.internal;
  host.innerHTML = `<header><div><h2>${escapeHtml(t("aiControlMode"))}</h2>${demo ? `<p>${escapeHtml(t("proofSimulation"))}</p>` : ""}</div>
      ${showSwitch ? `<div class="tw-seg" role="group" aria-label="${escapeHtml(t("aiControlMode"))}">
        <button type="button" ${demo ? "" : "disabled"} aria-pressed="${Boolean(demo?.autoMode)}">${icon("ph-sparkle")} ${escapeHtml(t("aiAutoMode"))}</button>
        <button type="button" ${demo ? "" : "disabled"} aria-pressed="${demo ? !demo.autoMode : true}">${icon("ph-hand")} ${escapeHtml(t("aiManualMode"))}</button>
      </div>` : ""}</header>
    <div class="tw-control-rec">
      ${demo ? `<div><span>${escapeHtml(t("aiSupplySetpoint"))}</span>${demo ? `<strong><span class="tw-num">${demo.supplySetpoint.recommended.toFixed(1)}</span><span class="tw-unit">°C</span></strong><span>${escapeHtml(t("aiCurrentSetpoint", { v: `${demo.supplySetpoint.current.toFixed(1)}°C` }))}</span><br><em class="${demo.supplySetpoint.executed ? "" : "is-waiting"}">${escapeHtml(t(demo.supplySetpoint.executed ? "aiExecuted" : "aiAwaiting"))}</em>` : ""}</div>` : ""}
      <div><span>${escapeHtml(name)} · ${s.projected}</span>${row ? `<strong>${number(row.first, 1)} L/s</strong><span>${escapeHtml(s.first)}</span>` : escapeHtml(s.waiting)}</div>
      <div><span>${L("约束检查","條件檢查","Constraint check")}</span><p>${row ? statusLine(row) : s.waiting}</p></div>
    </div>`;
  if (demo) host.querySelectorAll(".tw-seg button").forEach((button, index) => button.addEventListener("click", () => { demo.autoMode = index === 0; renderControl(); }));
}

function meetingBands() {
  return data().meetings.map((meeting) => ({ from: Date.parse(meeting.start), to: Date.parse(meeting.end), label: `${meeting.title || t("meetingDefault")} · ${meeting.people}` }));
}

function table(element, headers, rows) {
  element.innerHTML = `<table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((cells) => `<tr>${cells.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

function renderCharts() {
  const root = page();
  const { rec } = recommendationState();
  const dataset = data();
  root.querySelectorAll('[data-part="table-label"]').forEach((el) => { el.textContent = t("tableView"); });
  const nowT = rec?.generatedAt ? Date.parse(rec.generatedAt) : Date.now();
  const {planning}=selectedScenario();
  const { name, row, extraPeople, arrival, description } = planning?
    {name:L("现场","現場","Site"),row:null,extraPeople:0,arrival:0,description:""}:selectedScenario();
  const s = methodsText();
  // Occupancy timeline.
  const history = dataset.recHistory.filter((entry) => Date.parse(entry.t) >= nowT - 6 * 3600000).map((entry) => ({ t: Date.parse(entry.t), v: entry.occupancy }));
  const addAt = nowT + arrival * 60000;
  const forecast = row ? row.path.filter((p,i,all) => !i || p.n!==all[i-1].n || i===all.length-1 || i%10===0)
    .map(p=>({t:p.t, v:p.n})) : (rec?.occupancy?.forecast || []).map(item=>{
      const t = Date.parse(item.t);
      return { t, v:item.n+(t>=addAt?extraPeople:0) };
    });
  const stepped = forecast.flatMap((p,i) => i && p.v !== forecast[i-1].v ? [{t:p.t-1,v:forecast[i-1].v},p] : [p]);
  const occSeries = [
    // People are counted in whole numbers everywhere; the curve itself keeps the estimate's shape.
    { label: t("occupancyEstimated"), color: cssVar("--series-1"), points: history, format: (p) => number(p.v, 0) },
    { label: t("occupancyForecast"), color: cssVar("--series-1"), points: stepped, dashed: true, format: (p) => number(p.v, 0), directLabel: t("occupancyForecast") },
  ];
  root.querySelector('[data-part="occ-title"]').textContent = t("occupancyChart");
  root.querySelector('[data-part="occ-sub"]').textContent = planning?
    L("现场人数估计","現場人數估計","Estimated occupancy"):
    name + " · " + s.roomInputs + " · " + description;
  root.querySelector('[data-part="occ-legend"]').innerHTML = legend(occSeries);
  lineChart(root.querySelector('[data-part="occ-chart"]'), { label: t("occupancyChart"), yTitle: t("axisPeople"), series: occSeries, nowT, xMin: nowT - 6 * 3600000, xMax: forecast.length ? forecast.at(-1).t : nowT + 3600000, yMin: 0, yMax: Math.max(4, ...history.map((p) => p.v), ...forecast.map((p) => p.v)), bands: meetingBands(), emptyText: t("noData") });
  table(root.querySelector('[data-part="occ-table"]'), [t("time"), t("occupancyEstimated")], [...history, ...forecast].map((p) => [dateTime(p.t), number(p.v, 0)]));
  // Recommended airflow, past 24 hours (hover shows the damper position).
  const entries = dataset.recHistory;
  const plan = (row?.path || []).map(p => ({ t:p.t, v:p.q }));
  const stepPlan = plan.flatMap((p,i) => i && p.v !== plan[i-1].v ? [{t:p.t-1,v:plan[i-1].v},p] : [p]);
  const airSeries = [
    ...(planning?[]:[{ label:name, points:stepPlan, color:cssVar("--series-1") }]),
    { label: t("proofHistory"), muted: true, color: cssVar("--reference-line"), points: entries.map((e) => ({ t: Date.parse(e.t), v: e.recommendedLps, damper: e.damperPct })), format: (p) => `${number(p.v)} L/s · ${p.damper}%` },
    { label: t("baselineLps"), color: cssVar("--series-2"), points: entries.map((e) => ({ t: Date.parse(e.t), v: e.baselineLps })), dashed: true, format: (p) => `${number(p.v)} L/s` },
  ];
  root.querySelector('[data-part="air-title"]').textContent = t("airflowChart");
  // The axis covers the hours that actually have recommendations, and the subtitle says how many.
  const firstT = entries.length ? Date.parse(entries[0].t) : Date.now();
  const airStart = Math.max(Date.now() - 24 * 3600000, firstT);
  root.querySelector('[data-part="air-sub"]').textContent = planning?
    L("历史推荐风量与基准","歷史建議風量與基準","Past recommendations and baseline"):name + " · " + (row ? s.flowPlan + " " + number(row.duration) + " min" : s.waiting);
  root.querySelector('[data-part="air-legend"]').innerHTML = legend(airSeries);
  lineChart(root.querySelector('[data-part="air-chart"]'), { label: t("airflowChart"), unit: "L/s", series: airSeries, xMin: Math.min(airStart, nowT), xMax: Math.max(Date.now(), plan.at(-1)?.t || nowT), yMin: 0, emptyText: t("noData") });
  table(root.querySelector('[data-part="air-table"]'), [t("time"), `${t("recommendedLps")} (L/s)`, "%", `${t("baselineLps")} (L/s)`], [...entries.map((e) => [dateTime(Date.parse(e.t)), e.recommendedLps, e.damperPct, e.baselineLps]), ...plan.map(p => [dateTime(p.t), number(p.v,1), "—", rec.assumptions.existingLps])]);
}

const trialEnergyBasis = (row) => row?.mixed ? L(
  "混风盘管 · 固定送风状态与总风量",
  "混風盤管 · 固定送風狀態及總風量",
  "Mixed-air coil · fixed supply state and flow") : L(
  "新风冷却 · 室外与假设送风的正焓差",
  "鮮風冷卻 · 室外與假設送風的正焓差",
  "Outdoor-air cooling · positive outdoor-to-supply enthalpy difference");
const historicEnergyBasis = () => L(
  "历史估算依据室外与室内的正焓差。",
  "歷史估算依據室外與室內的正焓差。",
  "Historical basis · positive outdoor-to-room enthalpy difference.");

function energyTotals(dataset) {
  const { rec, valid, stale } = recommendationState();
  const connected = dataset.kind === "demo" || dataset.connection?.connected;
  const period = energyPeriods(connected && valid && !stale ? rec : null);
  const columns = [];
  if (period.today) columns.push(["Today", t("today")]);
  if (period.week) columns.push(["Week", t("week")]);
  if (!columns.length) return `<p class="tw-caption">${L(
    "暂无当前日或周的累计估算。", "暫無當日或本週的累計估算。", "No current day or week totals are available.")}</p>`;
  const cell = (value, unit, digits) => Number.isFinite(value)
    ? `<span class="tw-num">${number(value, digits)}</span> <span class="tw-unit">${unit}</span>`
    : `<span class="tw-unit">${escapeHtml(t("noData"))}</span>`;
  const rows = [
    [escapeHtml(t("savedAir")), "M3", "m³", 0],
    [escapeHtml(t("savedCooling")), "KwhCooling", "kWh", 1],
    [term("power", t("savedElectric")), "KwhElectric", "kWh", 2],
  ];
  const asOf = L("累计至", "累計至", "Totals as of") + " " + dateTime(period.asOf);
  const since = period.since === null ? "" :
    L("本周记录始于", "本週紀錄始於", "Week records start") + " " + dateTime(period.since) + " · ";
  return `<p class="tw-caption">${escapeHtml(since + asOf)} HKT</p>
    <table class="tw-energy"><thead><tr><th></th>${columns.map(([, label]) => `<th scope="col">${escapeHtml(label)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(([label, key, unit, digits]) => `<tr><th scope="row">${label}</th>${columns.map(([periodKey]) =>
      `<td>${cell(rec.energy["saved" + periodKey + key], unit, digits)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

// The rolling review and the current day/week snapshot have distinct clocks.
// Trial settings must only affect the trial readout, never either historical series.
export function renderEnergy() {
  const { row, name, planning } = selectedScenario();
  const s = methodsText();
  const dataset = data();
  const review = dataset.aiReview?.savings;
  const evidence = savingsEvidence(dataset);
  const host = page().querySelector('[data-part="energy"]');
  const trial = row && !planning ? `<div data-energy-basis="${row.mixed?"mixed":"supply"}">
      <p class="tw-key-reading">${escapeHtml(name)} · ${L("相对定风量","相對定風量","vs fixed flow")} <strong>${escapeHtml(energyText(row))}</strong> / ${number(row.duration, 1)} min</p>
      <p class="tw-caption">${s.simulated} · ${trialEnergyBasis(row)}</p></div>` : "";
  const totals = review?.totals;
  const headline = evidence.available ? `
    <div class="tw-proof-head">
      <div><small>${L("节电量","節電量","Electricity saved")}</small><strong><span class="tw-num">${number(totals.savedKwh, 1)}</span><span class="tw-unit">kWh</span></strong></div>
      <div><small>${L("节电率","節電率","Savings rate")}</small><strong><span class="tw-num">${evidence.share ?? "—"}</span>${evidence.share === null ? "" : '<span class="tw-unit">%</span>'}</strong></div>
      <div><small>${L("减排量","減排量","Emissions avoided")}</small><strong><span class="tw-num">${number(totals.savedKwh * SITE.carbonKgPerKwh, 1)}</span><span class="tw-unit">kg CO₂e</span></strong></div>
    </div>
    <div class="tw-proof-meta"><div data-part="proof-legend"></div><span>${escapeHtml(t("proofOfBaseline", { v: number(totals.baselineKwh, 1) }))}</span></div>
    <div class="tw-chart" style="height:200px" data-part="proof-chart"></div>
    <p class="tw-caption" data-part="proof-note"></p>` : `<p class="tw-caption">${escapeHtml(t(review ? "proofNoHours" : data().kind === "live" && !data().connection.connected ? "disconnected" : "loading"))}</p>`;
  host.innerHTML = `<header><div><h2>${escapeHtml(t("energySaved"))}</h2></div>
      <span class="tw-h3-actions"><button type="button" class="tw-button tw-button-small" data-action="savings-csv">${icon("ph-download-simple")}<span>CSV</span></button><button type="button" class="tw-button tw-button-small" data-action="report">${icon("ph-printer")}<span>${escapeHtml(t("weeklyReport"))}</span></button></span></header>
    ${trial}
    <div data-energy-basis="room">
    ${evidence.available ? `<div class="tw-proof-meta"><span>${L(`记录 ${evidence.days} 天`,`紀錄 ${evidence.days} 天`,`${evidence.days} days recorded`)}</span>${evidence.period ? `<span>${escapeHtml(evidence.period)} HKT</span>` : ""}</div>` : ""}
    ${headline}
    <details class="tw-table-view" data-key="energy" ${openKeys(host).has("energy") ? "open" : ""}><summary>${s.energyDetails}</summary>
    ${evidence.method ? `<p>${escapeHtml(evidence.method)}</p>` : ""}
    <p>${historicEnergyBasis()}</p>
    ${evidence.range ? `<p>${escapeHtml([evidence.range, evidence.sensitivity].filter(Boolean).join(" · "))}</p>` : ""}
    ${energyTotals(dataset)}</details></div>`;
  const csv = host.querySelector('[data-action="savings-csv"]');
  csv.disabled = !evidence.hours.length;
  csv.addEventListener("click", () => exportSavingsCsv());
  host.querySelector('[data-action="report"]').addEventListener("click", () => void printWeeklyReport());
  const chart = host.querySelector('[data-part="proof-chart"]');
  if (chart) {
    const toPoints = (key) => evidence.hours.map((h) => ({ t: Date.parse(h.t), v: h[key] }));
    const series = [
      { label: t("baselineSeries"), color: cssVar("--series-2"), points: toPoints("baselineKwh"), dashed: true, gapMs: 70 * 60000, digits: 2 },
      { label: t("recommendedSeries"), color: cssVar("--series-1"), points: toPoints("recommendedKwh"), gapMs: 70 * 60000, digits: 2 },
    ];
    host.querySelector('[data-part="proof-legend"]').innerHTML = legend([...series, { label: t("savedElectric"), color: cssVar("--series-1"), area: true }]);
    // Only AHU working hours have a saving: the nights and weekends between them are cut out.
    lineChart(chart, {
      label: t("energySaved"), unit: "kWh", yTitle: t("proofUnit"), yMin: 0, rightMargin: 10, series, compressGapsMs: 3 * 3600000,
      fillBetween: { from: 0, to: 1, color: cssVar("--series-1"), gapMs: 70 * 60000 },
    });
    host.querySelector('[data-part="proof-note"]').textContent = t("dayBreak");
  }
}

// Forecast review (section C2): what the model predicted an hour ahead against what was measured.
function renderReview() {
  const review = data().aiReview?.forecast;
  const host = page().querySelector('[data-part="review"]');
  const stat = (label, value) => `<div><small>${escapeHtml(label)}</small><strong class="tw-num">${escapeHtml(value)}</strong></div>`;
  const ppm = (value, signed = false) => (value === null || value === undefined ? "" : `${signed && value > 0 ? "+" : ""}${value} ppm`);
  host.innerHTML = `<header><div><h2>${escapeHtml(t("reviewTitle"))}</h2><p>${escapeHtml(t("reviewSub", { h: review?.hours ?? 24 }))}</p></div></header>
    ${review ? `<div class="tw-today-grid">${stat(t("reviewMae60"), ppm(review.mae60))}${stat(t("reviewMae30"), ppm(review.mae30))}${stat(t("reviewBias"), ppm(review.bias60, true))}</div>
      <div data-part="review-legend"></div>
      <div class="tw-chart" style="height:180px" data-part="review-chart"></div>
      <p class="tw-caption">${escapeHtml(t("reviewNote", { n: review.samples60 }))}</p>` : `<p class="tw-caption">${escapeHtml(t("loading"))}</p>`}`;
  const chart = host.querySelector('[data-part="review-chart"]');
  if (chart) {
    const points = review.points.map((p) => ({ t: Date.parse(p.t), actual: p.actual, predicted: p.predicted }));
    const series = [
      { label: measuredLabel(), muted: true, color: cssVar("--reference-line"), points: points.map((p) => ({ t: p.t, v: p.actual })), gapMs: 25 * 60000 },
      { label: t("reviewPredicted"), color: cssVar("--series-1"), points: points.map((p) => ({ t: p.t, v: p.predicted })), dashed: true, gapMs: 25 * 60000 },
    ];
    host.querySelector('[data-part="review-legend"]').innerHTML = legend(series);
    lineChart(chart, { label: t("reviewTitle"), unit: "ppm", series, minSpan: 40, rightMargin: 10, emptyText: t("reviewEmpty") });
  }
}

function renderCalendar() {
  const host = page().querySelector('[data-part="calendar"]');
  const meetings = data().meetings.filter((meeting) => Date.parse(meeting.end) > Date.now() - 86400000);
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const unlocked = controlUnlocked();
  if (!host.dataset.built || host.dataset.lang !== getLang() || host.dataset.unlocked !== String(unlocked)) {
    host.dataset.built = "1";
    host.dataset.lang = getLang();
    host.dataset.unlocked = String(unlocked);
    host.innerHTML = `<header><div><h2>${escapeHtml(t("calendar"))}</h2><p>${escapeHtml(t("calendarSub"))}</p></div></header>
      <p class="tw-caption" data-part="calendar-locked" ${unlocked ? "hidden" : ""}>${escapeHtml(t("calendarLocked"))} <button type="button" class="tw-link" data-action="unlock">${icon("ph-lock-key")}${escapeHtml(t("login"))}</button></p>
      <form class="tw-calendar-form" ${unlocked ? "" : "hidden"}>
        <label><span>${escapeHtml(t("meetingTitle"))}</span><input name="title" maxlength="80" placeholder="${escapeHtml(t("meetingPlaceholder"))}"></label>
        <label><span>${escapeHtml(t("date"))}</span><input name="date" type="date" required value="${today}"></label>
        <label><span>${escapeHtml(t("start"))}</span><input name="start" type="time" step="300" required></label>
        <label><span>${escapeHtml(t("end"))}</span><input name="end" type="time" step="300" required></label>
        <label><span>${escapeHtml(t("expectedPeople"))}</span><input name="people" type="number" min="1" max="10" value="8" required></label>
        <button type="submit" class="tw-button tw-button-primary">${escapeHtml(t("add"))}</button>
      </form>
      <p class="tw-caption" data-part="calendar-status" role="status"></p>
      <ul class="tw-meetings" data-part="meetings"></ul>`;
    host.querySelector('[data-action="unlock"]').addEventListener("click", async () => { await unlockControl(); renderCalendar(); });
    const form = host.querySelector("form");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const status = host.querySelector('[data-part="calendar-status"]');
      const start = new Date(`${form.date.value}T${form.start.value}:00+08:00`);
      const end = new Date(`${form.date.value}T${form.end.value}:00+08:00`);
      if (!(end > start)) { status.className = "tw-caption is-error"; status.textContent = t("invalidTime"); return; }
      const result = await provider().writeRequest({ type: "calendar-update", action: "upsert", meeting: { title: form.title.value.trim(), start: start.toISOString(), end: end.toISOString(), people: Number(form.people.value) } });
      if (!result) return;
      status.className = `tw-caption ${result.ok ? "is-success" : "is-error"}`;
      status.textContent = result.ok ? t("saved") : result.error || "Error";
    });
  }
  const list = host.querySelector('[data-part="meetings"]');
  list.innerHTML = meetings.length ? meetings.map((meeting) => `<li class="${Date.parse(meeting.end) <= Date.now() ? "is-past" : ""}"><span>${escapeHtml(`${dateTime(Date.parse(meeting.start))}–${clockTime(Date.parse(meeting.end))} · ${meeting.title || t("meetingDefault")} · ${meeting.people} ${t("axisPeople")}`)}</span>${unlocked ? `<button type="button" class="tw-icon-button" data-delete="${escapeHtml(meeting.id)}" aria-label="${escapeHtml(t("deleteMeeting"))}" title="${escapeHtml(t("deleteMeeting"))}">${icon("ph-trash")}</button>` : ""}</li>`).join("")
    : `<li>${escapeHtml(t("noMeetings"))}</li>`;
  list.querySelectorAll("[data-delete]").forEach((button) => button.addEventListener("click", async () => {
    const result = await provider().writeRequest({ type: "calendar-update", action: "delete", meeting: { id: button.dataset.delete } });
    const status = host.querySelector('[data-part="calendar-status"]');
    if (result) { status.className = `tw-caption ${result.ok ? "is-success" : "is-error"}`; status.textContent = result.ok ? t("saved") : result.error || "Error"; }
  }));
}

const leadText = (minutes) => { const { n, unit } = leadParts(minutes); return t(unit === "hour" ? "leadHours" : "leadMinutes", { n }); };
const withUnit = (value, digits, unit) => (Number.isFinite(value) ? `${number(value, digits)}${unit ? ` ${unit}` : ""}` : "");
const percent = (share) => (Number.isFinite(share) ? `${Math.round(share * 100)}%` : "");
const dayDate = (ms) => (Number.isFinite(ms) ? new Date(ms).toLocaleDateString(locale(), { year: "numeric", month: "numeric", day: "numeric", timeZone: "Asia/Hong_Kong" }) : "");
function skillText(skill) {
  const parts = skillParts(skill);
  if (!parts) return "";
  return parts.direction === "same" ? t("fcSkillSame") : t(parts.direction === "better" ? "fcSkillBetter" : "fcSkillWorse", { p: parts.percent });
}
const seg = (label, name, options, current) => `<div class="tw-seg" role="group" aria-label="${escapeHtml(label)}">${options.map(([value, text]) => `<button type="button" data-${name}="${value}" aria-pressed="${String(value) === String(current)}">${escapeHtml(text)}</button>`).join("")}</div>`;
const targetSeg = (targets) => seg(t("fcTargetLabel"), "target", targets.map((target) => [target, t(target)]), view.target);
// Tables the reader has opened stay open when the card is redrawn.
const openKeys = (host) => new Set([...host.querySelectorAll("details[data-key]")].filter((details) => details.open).map((details) => details.dataset.key));
function bindSeg(host, name, apply) {
  host.querySelectorAll(`[data-${name}]`).forEach((button) => button.addEventListener("click", () => {
    if (button.getAttribute("aria-pressed") === "true") return;
    const restore = document.activeElement === button;
    const value = button.dataset[name];
    apply(value);
    if (name === "target") renderForecastCards();
    else if (name === "range") renderForecast();
    else renderAccuracy();
    if (restore) host.querySelector(`[data-${name}][aria-pressed="true"]`)?.focus({ preventScroll: true });
  }));
}

function currentForecast() {
  const dataset = data();
  const forecast = dataset.forecast;
  const state = forecastState(forecast, Date.now(), dataset.kind === "demo" || dataset.connection.connected);
  if (!state.available) return null;
  const targets = forecastTargets(forecast);
  if (!targets.length) return null;
  if (!targets.includes(view.target)) view.target = targets[0];
  return { forecast, state, targets, entry: forecast.targets[view.target], meta: TARGET_VIEW[view.target], windowHours: Math.round((forecast.model?.inputWindowMinutes ?? 360) / 60) };
}

// The forecast grid closes on the hour / ten-minute boundary. A strategy
// cycle commonly starts 30 seconds later. Integrate only inside a known
// constant-flow minute, using its left-hand state, load and airflow.
function trialConcentration(path, target, assumptions) {
  if (!Number.isFinite(target) || target < path[0]?.t || target > path.at(-1)?.t) return null;
  const i = path.findIndex(point => point.t >= target);
  if (i < 0) return null;
  const end = path[i];
  if (end.t === target) return end.ppm;
  const start = path[i - 1];
  if (!start || end.t - start.t > 60000 || !(start.t < target && target < end.t) ||
      ![start.ppm, start.q, start.n, assumptions?.volumeM3, assumptions?.generationLpsPerPerson,
        assumptions?.outdoorPpm].every(Number.isFinite) ||
      start.ppm <= 0 || start.q < 0 || start.n < 0 || assumptions.volumeM3 <= 0 ||
      assumptions.generationLpsPerPerson <= 0 || assumptions.outdoorPpm <= 0) return null;
  return stepWithArrival(start.ppm, start.n, start.q, (target - start.t) / 1000,
    { room: { volumeM3: assumptions.volumeM3 }, co2: assumptions },start);
}

// The room's readings over the next 24 hours with their ranges, and how far the inputs can be trusted.
function renderForecast() {
  const host = part("forecast");
  const current = currentForecast();
  host.hidden = !current;
  if (!current) return;
  const { forecast, state, targets, entry, meta, windowHours } = current;
  const open = openKeys(host);
  const quality = entry.quality || { grade: "none" };
  const notice = boundsNotice(view.target, entry, data().kind === "live" && !settings.demo);
  const rangeLabel = h => notice ? L(`近 ${h / 2} 小时`, `近 ${h / 2} 小時`, `Last ${h / 2} h`) : t("fcRange", { h });
  const validity = notice ? L("图中仅显示实测", "圖中僅顯示實測", "Chart shows measurements only") : t("fcQuality", { grade: t(`fcGrade_${quality.grade}`) });
  const tableTitle = notice ? L("原始预报 · 起点超出模型范围", "原始預報 · 起點超出模型範圍",
    "Original forecast · input out of range") : t("tableView");
  const facts = quality.grade === "none" ? "" : t("fcQualityFacts", { age: quality.ageMinutes, w: windowHours, pct: Math.round((quality.completeness ?? 0) * 100), n: quality.sensors ?? 1, total: quality.sensorsTotal ?? 1 });
  const generated = t("fcGenerated", { time: clockTime(state.generatedAt), date: dayDate(Date.parse(forecast.model?.trainedAt)), from: forecast.model?.dataFrom ?? "", to: forecast.model?.dataTo ?? "" });
  const stamp = dateTime(state.generatedAt) + " HKT";
  const source = state.stale ? t("fcStale", { time: stamp }) : L("生成于", "產生於", "Issued") + " " + stamp;
  host.innerHTML = `<header><div><h2>${escapeHtml(t("fcTitle"))}</h2></div>
      <div class="tw-forecast-controls">${targetSeg(targets)}${seg(t("fcRangeLabel"), "range", FORECAST_RANGES.map((hours) => [hours, rangeLabel(hours)]), view.rangeHours)}</div></header>
    <p class="tw-caption${state.stale ? " is-warning" : ""}">${escapeHtml(source)} · ${escapeHtml(validity)}</p>
    ${notice}
    <div data-part="forecast-legend"></div>
    <div class="tw-chart" data-part="forecast-chart"></div>
    <details class="tw-table-view" data-key="quality" ${open.has("quality") ? "open" : ""}><summary>${methodsText().chartDetails}</summary><p>${escapeHtml(notice ? validity : t("fcSub", { w: windowHours }))}</p><p class="tw-forecast-quality">${escapeHtml(notice ? facts : [t(`fcGradeNote_${quality.grade}`, { w: windowHours }), facts].filter(Boolean).join(" · "))}</p><p class="tw-caption">${escapeHtml(generated)}</p></details>
    <details class="tw-table-view" data-key="points" ${open.has("points") ? "open" : ""}><summary>${escapeHtml(tableTitle)}</summary><div class="tw-table-scroll" data-part="forecast-table"></div></details>`;
  bindSeg(host, "target", (value) => { view.target = value; });
  bindSeg(host, "range", (value) => { view.rangeHours = Number(value); });
  host.querySelector("[data-forecast-inspect]")?.addEventListener("click", () => openEvidence());
  const {planning}=selectedScenario();
  const { row, name } = planning?{row:null,name:""}:selectedScenario();
  const s = methodsText();
  // The trial may still be paired with the previous forecast while a new
  // forecast is already visible here. Never put different cycles on top of
  // one another, even though both packets are younger than the stale limit.
  const { rec } = recommendationState();
  const start = row?.path?.[0]?.t;
  const mismatched = row?.holds?.includes("forecast") || (row?.path?.length > 0 &&
    (Date.parse(rec?.generatedAt) !== start || !sameForecastCycle(forecast, start, Date.now()) ||
      (data().kind !== "demo" && !supported(forecast.targets.co2, start))));
  const policyLines = !state.stale && !notice && !mismatched && view.target === "co2" && row ? [{
    label: name + " · " + number(row.duration) + " min", color: cssVar("--series-2"),
    points: row.path.map(p => ({ t: p.t, v: p.ppm })),
  }] : [];
  const fan = fanData(forecast, view.target, view.rangeHours);
  const forecastColor = cssVar("--series-1");
  host.querySelector('[data-part="forecast-legend"]').innerHTML = legend([
    ...policyLines,
    { label: measuredLabel(), muted: true, color: cssVar("--reference-line") },
    ...(notice ? [] : [
      { label: t("fcForecast"), color: forecastColor },
      { label: t("fcBands"), color: forecastColor, area: true },
      { label: t("fcTypical"), muted: true, color: cssVar("--reference-line"), dashed: true },
    ]),
  ]);
  fanChart(host.querySelector('[data-part="forecast-chart"]'), {
    label: `${t(view.target)} · ${notice ? validity : t("fcTitle")}`, unit: entry.unit, digits: meta.digits,
    nowT: notice ? undefined : fan.nowT, xMin: fan.xMin, xMax: notice ? fan.nowT : fan.xMax, minSpan: meta.minSpan,
    emptyText: t(`fcGradeNote_${quality.grade}`, { w: windowHours }), nowLabel: state.stale ? L("生成时", "產生時", "Issued") : t("nowLine"),
    measured: { label: measuredLabel(), muted: true, color: cssVar("--reference-line"), points: fan.measured },
    forecast: { label: t("fcForecast"), color: forecastColor, points: notice ? [] : fan.forecast, bandLabels: [95, 80, 50].map((p) => t("fcBand", { p })) },
    extra: notice ? [] : [...policyLines, { label: t("fcTypical"), muted: true, color: cssVar("--reference-line"), dashed: true, points: fan.typical }],
    refs: view.target === "co2" ? [{ v: 800, label: t("limitLine", { v: 800 }), color: cssVar("--limit-pink") }] : [],
  });
  const caption = document.createElement("p");
  caption.className = "tw-caption";
  caption.textContent = planning?L("现场预报未叠加会议假设。","現場預報未疊加會議假設。","Issued forecasts exclude the meeting scenario."):name + " · " + (view.target !== "co2" ? s.sharedTarget : mismatched ? L(
    "预报与试算未配对，暂不叠加。", "預報與試算未配對，暫不疊加。", "Trial overlay withheld until forecast and trial inputs match.")
    : row ? s.peak + " " + number(row.peak,1) + " ppm · " + s.over + " " + number(row.above) + " min" : s.waiting);
  if (!state.stale && !notice) host.querySelector('[data-key="quality"]').append(caption);
  if (policyLines.length) {
    const note = document.createElement("p");
    note.className = "tw-caption";
    note.textContent = L(
      "预报为 10 分钟汇总，试算为时点值。",
      "預報為 10 分鐘匯總，試算為時點值。",
      "10-minute forecasts · instantaneous trial values");
    host.querySelector('[data-key="points"]').append(note);
  }
  const unitSuffix = entry.unit ? ` (${entry.unit})` : "";
  const simulatedAt = (time) => {
    if (!policyLines.length) return [];
    return [number(trialConcentration(row.path, Date.parse(time), rec?.assumptions), 1) || "—"];
  };
  table(host.querySelector('[data-part="forecast-table"]'), [t("fcColLead"), t("time"), `${t("fcForecast")}${unitSuffix}`, `${t("fcBand", { p: 80 })}${unitSuffix}`, t("fcColLevel"), ...(policyLines.length ? [name + " (ppm)"] : [])],
    (entry.points || []).map((point) => [leadText(point.leadMinutes), dateTime(Date.parse(point.t)), number(point.value, meta.digits), point.p80 ? `${number(point.p80[0], meta.digits)} – ${number(point.p80[1], meta.digits)}` : "", t(`fcLevel_${point.level}`), ...simulatedAt(point.t)]));
}

// How good the forecast has been (backtest and the past week's replay) and which model each lead
// time uses. Without a forecast from the bridge, the earlier one-hour CO₂ review stays in its place.
function renderAccuracy() {
  const host = part("accuracy");
  const active = document.activeElement;
  const focusedControl = host.contains?.(active) && ["target", "lead", "proof"].find(key => active?.dataset?.[key]);
  const current = currentForecast();
  host.hidden = !current;
  part("review").hidden = Boolean(current);
  if (!current) return;
  const { forecast, state, targets, entry, meta, windowHours } = current;
  const open = openKeys(host);
  const rows = accuracyRows(forecast, view.target);
  const s = methodsText();
  const weeks = forecast.model?.testWeeks;
  const backtestLabel = weeks ? t("accGroupBacktest", { weeks }) : t("accGroupBacktestPlain");
  const error = (value) => number(value, meta.errorDigits);
  const row = rows.find((item) => item.minutes === view.trackLead);
  // "live" is the bridge's rolling hindcast, not an archive of issued forecasts.
  // Keep the three-day paired chart distinct from the seven-day score window.
  const scores = row?.live ?? (row?.backtest?.samples === 0 ? null : row?.backtest);
  const lead = leadText(view.trackLead);
  const demo = data().kind === "demo";
  const proof = demo ? "replay" : view.proof;
  const replayLabel = demo ? L("7 天演示", "7 天示範", "7-day demo") : L("7 天历史重算", "7 天歷史重算", "7-day replay");
  const source = !scores ? t("reviewEmpty") : row.live ? replayLabel :
    L("7 天评分不可用", "7 天評分不可用", "7-day score unavailable") + " · " + backtestLabel;
  const pairs = n => Number.isFinite(n) ? " · " + number(n) + L(" 对样本", " 對樣本", n === 1 ? " pair" : " pairs") : "";
  const note = demo ? L("演示数据", "示範數據", "Demo") : L("历史配对 · 30 分钟间隔", "歷史配對 · 30 分鐘間隔", "Replay · 30-minute intervals");
  const mae = L("平均绝对误差", "平均絕對誤差", "Mean absolute error");
  const stat = (label, value) => `<div><small>${escapeHtml(label)}</small><strong class="tw-num">${escapeHtml(value || "—")}</strong></div>`;
  const scoreCells = (score) => (score ? [error(score.mae), skillText(score.skill), percent(score.held80)] : ["", "", ""]);
  const unitSuffix = entry.unit ? ` (${entry.unit})` : "";
  // Align to the latest closed slot. The bridge usually publishes a few
  // seconds later, which would otherwise drop the first sample of the replay.
  const xMax = demo ? state.generatedAt : Math.floor(state.generatedAt / SLOT_MS) * SLOT_MS;
  const xMin = xMax - 72 * 3600000;
  const points = trackPoints(forecast, view.target, view.trackLead)
    .filter(p => p.t >= xMin && p.t <= xMax && Number.isFinite(p.actual) && Number.isFinite(p.predicted));
  const archive = proof === "issued" ? forecastLog(forecast, view.target, view.trackLead) : null;
  const leadLabel = text => proof === "issued" ? L("模型步长 ", "模型步長 ", "Horizon ") + text : t("accLead", { lead: text });
  const sourceName = proof === "issued" ? L("已发预报", "已發預報", "Issued forecasts") :
    proof === "trained" ? backtestLabel + pairs(row?.backtest?.samples) :
    source + pairs(scores?.samples);
  const checkedAt = Date.now();
  const trend = archive?.status === "ready" ? issuedTrend(partitionForecasts(archive.rows, checkedAt).paired, view.target) : null;
  const body = proof === "issued" ? issuedPanel(archive, view.target, checkedAt, open, trend) :
    proof === "trained" ? backtestPanel(row, view.target, forecast.model?.dataFrom, forecast.model?.dataTo) :
    `<div class="tw-today-grid">${stat(mae, scores ? withUnit(scores.mae, meta.errorDigits, entry.unit) : "")}${stat(t("accTileSkill"), scores ? skillText(scores.skill) : "")}${stat(t("accColHeld"), scores ? percent(scores.held80) : "")}</div>
     <div data-part="track-legend"></div>
     <div class="tw-chart" style="height:180px" data-part="track-chart"></div>
     ${demo ? "" : replayPanel(entry, view.target, view.trackLead, xMax, points, open)}`;
  const header = `<header><div><h2>${escapeHtml(t("accTitle"))}</h2></div>
      <div class="tw-forecast-controls">${targetSeg(targets)}${seg(t("accLeadLabel"), "lead", TRACK_LEADS.map((minutes) => [minutes, proof === "issued" ? leadText(minutes) : leadLabel(leadText(minutes))]), view.trackLead)}</div></header>
    ${demo ? "" : auditSelector(proof)}
    <p class="tw-caption${state.stale ? " is-warning" : ""}" data-score-source>${escapeHtml(sourceName)} · ${escapeHtml(leadLabel(lead))}${state.stale ? " · " + escapeHtml(t("fcStale", { time: dateTime(state.generatedAt) + " HKT" })) : ""}</p>`;
  const detail = proof === "issued" ? "" : `<details class="tw-table-view" data-key="scores" ${open.has("scores") ? "open" : ""}><summary>${s.accuracyDetails}</summary>
    <p class="tw-caption">${escapeHtml(note)}</p>
    <div class="tw-table-view tw-table-scroll"><table><thead>
      <tr><th rowspan="2">${escapeHtml(t("fcColLead"))}</th><th rowspan="2">${escapeHtml(t("accColChosen"))}</th><th colspan="3" class="is-group">${escapeHtml(backtestLabel)}</th><th colspan="3" class="is-group">${escapeHtml(replayLabel)}</th></tr>
      <tr>${[0, 1].map(() => `<th>${escapeHtml(`MAE${unitSuffix}`)}</th><th>${escapeHtml(t("accColSkill"))}</th><th>${escapeHtml(t("accColHeld"))}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((item) => `<tr><td>${escapeHtml(leadText(item.minutes))}</td><td>${escapeHtml(item.level ? t(`fcLevel_${item.level}`) : "")}</td>${[...scoreCells(item.backtest), ...scoreCells(item.live)].map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    </details><details class="tw-table-view" data-key="levels" ${open.has("levels") ? "open" : ""}><summary>${escapeHtml(t("accLevelsSummary"))}</summary>
      <p class="tw-caption">MAE${escapeHtml(unitSuffix)} · ${escapeHtml(t("accLevelsNote"))}</p>
      <div class="tw-table-scroll"><table><thead><tr><th>${escapeHtml(t("fcColLead"))}</th>${FORECAST_LEVELS.map((level) => `<th>${escapeHtml(t(`fcLevel_${level}`))}</th>`).join("")}</tr></thead>
        <tbody>${rows.filter((item) => item.levels).map((item) => `<tr><td>${escapeHtml(leadText(item.minutes))}</td>${FORECAST_LEVELS.map((level) => `<td${item.level === level ? ' class="is-chosen"' : ""}>${escapeHtml(error(item.levels[level]))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
      <ul class="tw-basis">${FORECAST_LEVELS.map((level) => `<li>${escapeHtml(t(`fcLevelNote_${level}`, { w: windowHours }))}</li>`).join("")}</ul>
    </details>`;
  const experiment=!demo && view.target==="co2" ? `<div class="fa-trial">
    <button type="button" class="tw-button tw-button-small" data-decay>${icon("ph-chart-line")}${L("CO₂ 衰减试验","CO₂ 衰減試驗","CO₂ decay study")}</button>
    <small>${L("7 / 30 天历史试验","7 / 30 天歷史試驗","7 or 30-day history")}</small></div>`:"";
  host.innerHTML = header + body + experiment + detail;
  host.querySelector("[data-decay]")?.addEventListener("click",async()=>{
    const {openDecay}=await import("./decay-study.js");
    if(!page().hidden && data().kind==="live")openDecay();
  });
  bindSeg(host, "target", (value) => { view.target = value; });
  bindSeg(host, "lead", (value) => { view.trackLead = Number(value); });
  bindSeg(host, "proof", (value) => { view.proof = value; });
  if (focusedControl) host.querySelector(`[data-${focusedControl}][aria-pressed="true"]`)?.focus({ preventScroll: true });
  if (archive?.rows?.length) host.querySelector("[data-evidence-csv]")?.addEventListener("click", async () => {
    const { filename, header, rows } = issuedCsv(archive, Date.now());
    if (rows.length && data().kind === "live") (await import("./export.js")).downloadCsv(filename, header, rows);
  });
  if (trend) {
    const series = trend.series.map(item => ({...item, color: cssVar(item.key)}));
    host.querySelector('[data-part="issued-legend"]').innerHTML = legend(series);
    lineChart(host.querySelector('[data-part="issued-chart"]'), {
      label: trend.label, series, xMin: trend.start, xMax: trend.stop,
      xStepMs: trend.stop - trend.start <= 3600000 ? SLOT_MS : undefined,
      unit: entry.unit, minSpan: meta.minSpan / 2, rightMargin: 24,
    });
  }
  if (proof !== "replay") return;
  const gapMs = 30 * 60000;
  const predicted = demo ? t("accTrackPredicted", { lead }) :
    L(`提前 ${lead}重算`, `提前 ${lead}重算`, `${lead} ahead · replay`);
  const series = [
    { label: L("近 3 天", "近 3 天", "3 days") + " · " + measuredLabel(), muted: true, color: cssVar("--reference-line"), points: points.map((p) => ({ t: p.t, v: p.actual })), gapMs, digits: meta.digits },
    { label: predicted, color: cssVar("--series-1"), points: points.map((p) => ({ t: p.t, v: p.predicted })), dashed: true, gapMs, digits: meta.digits },
  ];
  host.querySelector('[data-part="track-legend"]').innerHTML = legend(series);
  lineChart(host.querySelector('[data-part="track-chart"]'), { label: t("accTitle"), xMin, xMax, unit: entry.unit, series, minSpan: meta.minSpan, rightMargin: 10, emptyText: L("近 3 天无配对", "近 3 天無配對", "No pairs in 3 days") });
}

export function renderForecastCards() {
  renderForecast();
  renderAccuracy();
}

// What the recommendation takes as given (sent by the bridge with every recommendation).
function renderAssumptions() {
  const { rec, valid } = recommendationState();
  const host = part("assumptions");
  const a = valid ? rec?.assumptions : null;
  host.hidden = !a;
  if (!a) return;
  const calibrated = Date.parse(a.calibratedAt);
  const items = [
    t(a.basis === "forecast" ? "asPeopleForecast" : "asPeopleSchedule", { p: Math.round((a.forecastBand ?? 0.8) * 100) }),
    t("asCo2", { limit: a.limitPpm, target: a.targetPpm, margin: a.limitPpm - a.targetPpm, outdoor: a.outdoorPpm }),
    t("asRoom", { volume: a.volumeM3, gen: a.generationLpsPerPerson }),
    t("asMinAir", { pp: a.minPerPersonLps, pa: a.minPerAreaLps, area: a.floorAreaM2, min: rec.airflow.minLps }),
    t("asBaseline", { pct: a.existingDamperPct, lps: a.existingLps, max: a.maxLps }),
    t("asAhu", { hours: ahuHours(a.ahuSchedule) || "—", source: t(a.ahuScheduleSource === "bms" ? "asAhuBms" : "asAhuInferred"), off: a.ahuOffLps }),
    methodsText().note,
    selectedScenario().reason,
    trialEnergyBasis(selectedScenario().row),
    historicEnergyBasis(),
    energyBasis(selectedScenario().row),
    data().kind === "demo" ? t("proofSimulation") : Number.isFinite(calibrated) ? t("asCalibrated", { date: dayDate(calibrated) }) : t("asUncalibrated"),
  ];
  host.innerHTML = `<header><div><h2>${escapeHtml(t("asTitle"))} · ${selectedScenario().name}</h2></div></header><details data-key="assumptions" ${openKeys(host).has("assumptions") ? "open" : ""}><summary>${methodsText().inputs}</summary><ul class="tw-basis">${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></details>`;
}

// Internal mode only: shadow-mode record and control levels L0 / L1 / L2.
function renderInternal() {
  const host = page().querySelector('[data-part="internal"]');
  host.hidden = !settings.internal;
  if (!settings.internal) return;
  const { rec } = recommendationState();
  const internal = rec?.internal;
  const stat = (label, value) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;
  const items = internal ? [
    stat(t("statCommand"), internal.shadow.commandPct === null ? "" : `${internal.shadow.commandPct}%`),
    stat(t("statShadowPpm"), internal.shadow.ppm === null ? "" : `${internal.shadow.ppm} ppm`),
    stat(t("statExceed"), internal.shadow.shadowExceedances), stat(t("statSteps"), internal.shadow.steps), stat(t("statGuards"), internal.shadow.guardActivations),
    stat(t("statRmse30"), internal.forecastAccuracy.rmse30 === null ? `n=${internal.forecastAccuracy.samples30}` : `${internal.forecastAccuracy.rmse30} ppm (n=${internal.forecastAccuracy.samples30})`),
    stat(t("statRmse60"), internal.forecastAccuracy.rmse60 === null ? `n=${internal.forecastAccuracy.samples60}` : `${internal.forecastAccuracy.rmse60} ppm (n=${internal.forecastAccuracy.samples60})`),
    stat(t("statSource"), { co2: t("sourceCo2"), vs341: t("sourceVs341") }[internal.occupancySource] || internal.occupancySource),
    stat(t("statCalibrated"), internal.calibratedAt ? dateTime(Date.parse(internal.calibratedAt)) : ""),
  ].join("") : "";
  const mode = rec?.controlMode;
  const connected = data().kind === "demo" || data().connection.connected;
  host.innerHTML = `<header><div><h2>${escapeHtml(t("internal"))}</h2></div></header><dl class="tw-stats">${items}</dl>
    <div class="tw-toolbar" style="margin-top:12px"><span class="tw-caption" style="margin:0">${escapeHtml(t("controlLevel"))}</span>
      <div class="tw-seg" role="group">${["L0", "L1", "L2"].map((level) => `<button type="button" data-mode="${level}" aria-pressed="${mode === level}" title="${escapeHtml(modeName(level))}" ${!connected || (level === "L2" && !internal?.l2Available) ? "disabled" : ""}>${level}</button>`).join("")}</div>
      <button type="button" class="tw-button tw-button-danger tw-button-small" data-action="exit-auto" ${mode !== "L2" ? "disabled" : ""}>${escapeHtml(t("exitAuto"))}</button></div>
    <p class="tw-caption" data-part="control-status" role="status"></p>`;
  const status = host.querySelector('[data-part="control-status"]');
  const send = async (mode) => {
    const result = await provider().writeRequest({ type: "control-mode-request", mode });
    if (result) { status.className = `tw-caption ${result.ok ? "is-success" : "is-error"}`; status.textContent = result.ok ? t("saved") : result.error || "Error"; }
  };
  host.querySelectorAll("[data-mode]").forEach((button) => button.addEventListener("click", () => send(button.dataset.mode)));
  host.querySelector('[data-action="exit-auto"]').addEventListener("click", () => send("L1"));
}

function refreshCases(){
  if(!builtForLanguage||page().hidden)return;
  const button=page().querySelector("[data-case-open]");
  button.hidden=data().kind!=="live"||!!ui.replay;
  if(button.hidden)return;
  const count=openCaseCount();
  button.textContent=L("核查记录","核查記錄","Case log")+(count===null?"":" · "+count+" "+L("待办","待辦","open"));
}

export function renderAiPage() {
  if (page().hidden) return;
  // A language change can happen while the drawer is closed. Its toolbar
  // and dispatch buttons are created by build(), not by the live data render.
  if (builtForLanguage !== getLang()) build();
  if(pendingActivity){
    const intent=pendingActivity;
    pendingActivity=null;
    const dispatch=page().querySelector("[data-dispatch]");
    dispatch.activityIntent=intent;
    dispatch.dataset.view="plan";
    dispatch.querySelector("#rd-body").hidden=false;
    page().querySelector("[data-rd-expand]").setAttribute("aria-expanded","true");
    page().querySelector(".tw-analysis-grid").scrollTop=0;
  }
  refreshCases();
  const notice=page().querySelector('[data-rd-status][data-forecast="true"]');
  if(notice&&currentForecast()){notice.hidden=true;notice.textContent="";delete notice.dataset.forecast;}
  renderMethods(page());
  renderHeader();
  renderControl();
  renderCharts();
  renderForecastCards();
  renderEnergy();
  renderReview();
  renderCalendar();
  renderAssumptions();
  renderInternal();
}

// History is pulled separately from the pushed forecast and recommendation.
let historyRequestedAt = 0;
let requestedRecommendation;
function refreshHistory(force = false) {
  if (page().hidden || document.hidden) return;
  const api = provider();
  if (!api || (api.kind === "live" && !api.isOpen())) return;
  const dataset = data();
  const revision = dataset.recommendation?.generatedAt;
  const interval = dataset.aiReview?.savings ? 60000 : 15000;
  if (!force && revision === requestedRecommendation && Date.now() - historyRequestedAt < interval) return;
  historyRequestedAt = Date.now();
  requestedRecommendation = revision;
  api.requestRecommendationHistory(24);
  api.requestAiReview(7, 24);
}

// The card grows into the full page (shared-element View Transition) and shrinks back on close.
let pendingActivity=null;
export async function planFromAssistant(intent,{open=false,signal,compare=false}={}){
  signal?.throwIfAborted();
  const s=activityForIntent(intent);
  if(!s)return {mode:"meeting",cards:[],sources:[],actions:[],followups:[],
    text:L("未找到可覆盖这场活动的实时运行时段与入场预测。请核对香港时间、人数和时长，或打开活动规划选择可用时段。",
    "未找到可覆蓋這場活動的即時運行時段與入場預測。請核對香港時間、人數和時長，或開啟活動規劃選擇可用時段。",
    "No valid live schedule and arrival estimate cover these constraints. Check HKT, group size and duration or see available times in Activity plan.")};
  const answer=explainActivity(s);
  if(compare&&!open){
    const {activityTimes}=await import("../data/activity-times.js");
    const dataset=data(), fc=dataset.forecast;
    const other=await activityTimes(s.win,s.plan,{flex:s.flex,spread:s.spread,fc,
      meetings:dataset.meetings,now:Date.now(),signal});
    signal?.throwIfAborted();
    const current=data();
    if(!current.connection?.connected||current.kind!=="live"||ui.replay||
      Date.parse(current.recommendation?.generatedAt)!==s.win.issue||current.forecast!==fc||s.plan.start<=Date.now())
      return {mode:"meeting",text:L("现场资料已更新，请重新提问。","現場資料已更新，請重新提問。","Site data changed. Please ask again."),cards:[],sources:[],followups:[],actions:[]};
    const options=other.options.slice(0,3);
    const summary=L("已比较","已比較","Checked")+" "+other.checked+" · "+L("预约冲突","預約衝突","Conflicts")+" "+other.conflicts+
      " · "+L("满足 CO₂ 和风量条件","滿足 CO₂ 和風量條件","Meet CO₂ and flow checks")+" "+other.options.length;
    const scope=L("沿用原人数、总时长与预读许可。请另行确认 PM₂.₅、舒适度及可预约情况。未改动日程。",
      "沿用原人數、總時長與預讀許可。請另行確認 PM₂.₅、舒適度及可預約情況。未改動日程。",
      "Same attendance, duration and prep allowance. Verify particles, comfort and availability separately. No booking changed.");
    const time=o=>dateTime(o.start)+"–"+clockTime(o.start+o.duration*60000)+" HKT";
    return {...answer,text:summary+"\n"+scope,askFlex:0,handover:undefined,followups:[],
      cards:options.map(o=>({title:time(o),value:number(o.worst,1),unit:"ppm",note:number(o.volume,1)+" m³ · "+o.duration+" min"})),
      actions:options.map(o=>({kind:"activity",intent:{...intent,start:o.start},label:L("试算 ","試算 ","Try ")+clockTime(o.start)}))};
  }
  if(open){
    pendingActivity={...intent,start:s.plan.start};
    if(ui.view!=="ai")setView("ai");
    else renderAiPage();
  }
  return answer;
}
let requestedSection=null;
function focusSection() {
  if(!requestedSection || page().hidden) return;
  const part=requestedSection;
  requestedSection=null;
  const selector=part==="trial"?(page().classList.contains("is-meeting")?"[data-dispatch]":"[data-policy-dashboard]"):'[data-part="'+part+'"]';
  const el=page().querySelector(selector);
  if(!el||el.hidden)return;
  if(el.matches("[data-dispatch]") && el.querySelector("#rd-body").hidden) {
    page().querySelector("[data-rd-expand]").click();
  }
  el.scrollIntoView({block:"start",behavior:"instant"});
}
export function openAnalysisDetail({kind,metric,lead,proof}) {
  if (kind==="forecast" && Object.hasOwn(TARGET_VIEW,metric)) {
    view.target=metric;
    view.proof=proof==="issued"?"issued":"replay";
    if(TRACK_LEADS.includes(lead))view.trackLead=lead;
  }
  requestedSection=kind==="savings"?"energy":kind==="forecast"?(proof==="issued"?"accuracy":"forecast"):"trial";
  if(ui.view!=="ai")setView("ai");
  else {renderAiPage();focusSection();}
}

export function openAiPage() {
  const card = document.getElementById("ai-card");
  const fromKeyboard = document.activeElement?.matches("button:focus-visible, a:focus-visible");
  const show = () => {
    card.style.viewTransitionName = "none";
    page().hidden = false;
    refreshHistory(true);
    page().style.viewTransitionName = "ai-surface";
    renderAiPage();
    updateViewInset();
    focusSection();
    if (fromKeyboard) page().querySelector('[data-action="close"]')?.focus({ preventScroll: true });
  };
  if (document.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) document.startViewTransition(show).ready.catch(() => {}); // a quick second tap skips the transition
  else show();
}

export function closeAiPage() {
  if (page().hidden) return;
  const card = document.getElementById("ai-card");
  const hide = () => {
    page().hidden = true;
    updateViewInset();
    page().style.viewTransitionName = "none";
    card.style.viewTransitionName = "";
  };
  if (document.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches && !card.hidden) document.startViewTransition(hide).ready.catch(() => {});
  else hide();
}

function scheduleChartLayout() {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    if (page().hidden) return;
    renderMethods(page());
    renderCharts();
    renderForecastCards();
    renderEnergy();
    renderReview();
  });
}
let liveFrame;
export function initAiPage() {
  on("assistant-cases-changed",refreshCases);
  on("forecast-audit", () => {
    if (!page().hidden && builtForLanguage && view.proof === "issued" && data().kind === "live") renderAccuracy();
  });
  on("data", (event) => {
    if (page().hidden) return;
    const kind = event?.kind;
    if((kind==="telemetry"&&SITE.envSensors.includes(event.deviceId)||kind==="sensor-health"||kind==="calibration")&&page().classList.contains("is-meeting")){
      if(!liveFrame)liveFrame=requestAnimationFrame(()=>{
        liveFrame=0;
        if(!page().hidden&&builtForLanguage&&page().classList.contains("is-meeting"))renderMethods(page());
      });
      return;
    }
    if (kind === "socket-open" || kind === "dataset") refreshHistory(true);
    else if (kind === "recommendation") refreshHistory();
    if (!kind || ["recommendation","rec-history","ai-review","forecast","calendar","connection","dataset","control-mode","control","device-health","outdoor"].includes(kind)) renderAiPage();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !page().hidden) { refreshHistory(true); renderAiPage(); }
  });
  window.setInterval(() => {
    if (!page().hidden && !document.hidden) { refreshHistory(); renderAiPage(); }
  }, 15000);
  on("settings", () => { if (!page().hidden) { builtForLanguage = null; renderAiPage(); } });
  window.addEventListener("resize", scheduleChartLayout);
}

export { ui };

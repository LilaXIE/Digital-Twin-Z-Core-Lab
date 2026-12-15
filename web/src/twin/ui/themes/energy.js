// Energy theme (section 5.3). Socket switches really switch lab sockets over MQTT, so every
// switch asks for confirmation first and then shows queued → sent → applied (or the failure).
import { t, pick, formatNumber, clockTime, dateTime } from "../../i18n.js";
import { settings, ui, setView } from "../../state.js";
import { SITE } from "../../config/site.js";
import { data, provider } from "../../data/store.js";
import { deviceById } from "../../data/devices.js";
import { loadRange } from "../../data/diagnostic-history.js";
import { PLUG_IDS, latestPlugDemand, sampledPlugPower, todayPlugEnergy } from "../../data/plug-energy.js";
import { socketDevices, socketInfo, totalPowerKw, silenceLimitMs } from "../../data/derived.js";
import { sceneState } from "../../scene/index.js";
import { lineChart, cssVar } from "../charts/timeline.js";
import { escapeHtml, icon, term, rollNumber, closePopover } from "../dom.js";
import { scheduleHtml } from "../energy-schedule.js";
import { controlStatus, confirmSwitch as confirmSockets, confirmOpen, pendingSocketIds, renderBulkButtons, socketStateHtml, switchesInteractive } from "../sockets.js";

let body = null;
let demandRange = "today";
const requested = new Set();
const L = (zh, traditional, en) => pick({ zh, "zh-Hant": traditional, en });
let dataset = null;
let batch = null;
let lastPlot = null;

export function mount(element) {
  body = element;
  switchDataset();
  lastPlot = null;
  body.innerHTML = `
    <section class="tw-section">
      <h3>${term("power", t("totalPower"))}</h3>
      <div class="tw-big"><strong class="tw-num" data-part="total"></strong><span>kW</span></div>
      <p class="tw-caption" data-part="total-note"></p>
    </section>
    <section class="tw-section">
      <h3>${escapeHtml(t("scheduleTitle"))}<small>${escapeHtml(t("today"))}</small></h3>
      <div data-part="schedule"></div>
    </section>
    <section class="tw-section">
      <h3>${escapeHtml(t("sockets"))}<span class="tw-h3-actions tw-bulk" data-part="bulk"></span></h3>
      <div data-part="sockets"></div>
      <p class="tw-caption" data-part="control-status" aria-live="polite"></p>
    </section>
    <section class="tw-section">
      <h3>${escapeHtml(t("demandChart"))}
        <button type="button" data-part="diagnose" class="tw-button tw-button-small">${icon("ph-heartbeat")}${escapeHtml(t("diagTitle"))}</button>
      </h3>
      <div class="tw-seg" role="group" data-part="ranges">
        <button type="button" data-range="today">${escapeHtml(t("today"))}</button>
        <button type="button" data-range="7d">${escapeHtml(t("days7"))}</button>
        <button type="button" data-range="30d">${escapeHtml(t("days30"))}</button>
      </div>
      <p class="tw-energy-total" data-part="kwh" role="status" aria-live="polite"></p>
      <div class="tw-chart" data-part="demand" style="margin-top:10px"></div>
      <p class="tw-caption" data-part="demand-note"></p>
      <button type="button" data-part="refresh" class="tw-button tw-button-small" style="margin-top:.5rem" hidden>${icon("ph-arrows-clockwise")}${L("刷新历史", "重新整理歷史", "Refresh history")}</button>
    </section>
    <section class="tw-section"><h3>${escapeHtml(t("standbyTitle"))}<small>${escapeHtml(t("standbyWindow"))}</small></h3><div data-part="standby"></div></section>`;
  body.querySelector('[data-part="diagnose"]').addEventListener("click", () => setView("diagnostics"));
  body.querySelector('[data-part="refresh"]').addEventListener("click", () => { requestDemand(true); update(); });
  body.querySelectorAll("[data-range]").forEach(button => button.addEventListener("click", () => {
    demandRange = button.dataset.range;
    requestDemand(dataset.kind === "demo");
    update();
  }));
  requestDemand();
  provider().requestStandbyReport?.();
  if (!data().recHistory?.length) provider().requestRecommendationHistory?.(24); // the schedule's fresh-air row
  update();
}

// Standby (section C5): what each socket draws after hours and at weekends, and over a year.
function renderStandby() {
  const host = body.querySelector('[data-part="standby"]');
  const report = data().standby;
  if (!report) { host.innerHTML = `<p class="tw-caption">${escapeHtml(t("loading"))}</p>`; return; }
  if (!report.sockets?.length) { host.innerHTML = `<p class="tw-caption">${escapeHtml(t("noPowerHistory"))}</p>`; return; }
  const max = Math.max(1, ...report.sockets.map((item) => item.yearKwh || 0));
  host.innerHTML = `<div class="tw-standby">${report.sockets.map((item) => `
      <div class="tw-standby-row"><span>${escapeHtml(item.id)}</span>
        <span class="tw-standby-bar" aria-hidden="true"><i style="width:${(((item.yearKwh || 0) / max) * 100).toFixed(1)}%"></i></span>
        <strong>${escapeHtml(t("standbyRow", { w: formatNumber(item.standbyW ?? 0, 1), kwh: item.yearKwh ?? 0 }))}</strong></div>`).join("")}</div>
    <p class="tw-energy-total">${escapeHtml(t("standbyTotal", { kwh: report.totalYearKwh, kg: Math.round(report.totalYearKwh * SITE.carbonKgPerKwh) }))}</p>`;
}

// Demo only. kWh between two times from kW samples (trapezoids; gaps over an hour are not bridged).
function energyKwh(samples, from, to) {
  let kwh = 0;
  for (let i = 1; i < samples.length; i += 1) {
    const a = samples[i - 1];
    const b = samples[i];
    if (b.time <= from || a.time >= to || b.time - a.time > 3600000) continue;
    const start = Math.max(a.time, from);
    const end = Math.min(b.time, to);
    kwh += ((a.value + b.value) / 2) * ((end - start) / 3600000);
  }
  return kwh;
}

// "Today 0.92 kWh · same time yesterday 1.10 kWh" (Hong Kong days).
function renderDemoKwh() {
  const host = body.querySelector('[data-part="kwh"]');
  const today = data().demandHistory.get("today") || [];
  const week = data().demandHistory.get("7d") || [];
  const now = Date.now();
  const dayStart = Math.floor((now + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000;
  if (today.length < 2) { host.hidden = true; return; }
  // Seven days at 30-minute steps give "the same time yesterday". Asked for once today's curve is in,
  // because the bridge runs one demand query at a time.
  if (!week.length && !requested.has(`${data().kind}:7d-compare`) && !data().demandLoading.size) {
    requested.add(`${data().kind}:7d-compare`);
    provider().requestDemandHistory("7d");
  }
  host.hidden = false;
  const kwhToday = energyKwh(today, dayStart, now);
  const kwhYesterday = week.length > 1 ? energyKwh(week, dayStart - 86400000, now - 86400000) : null;
  const parts = [t("kwhToday", { v: formatNumber(kwhToday, 2) })];
  if (kwhYesterday !== null && kwhYesterday > 0) parts.push(t("kwhYesterday", { v: formatNumber(kwhYesterday, 2), d: `${kwhToday >= kwhYesterday ? "+" : "−"}${Math.round(Math.abs(kwhToday / kwhYesterday - 1) * 100)}%` }));
  host.textContent = parts.join(" · ");
}

function discardRange() {
  batch?.controller.abort();
  batch = null;
  lastPlot = null;
}

function switchDataset() {
  if (dataset === data()) return;
  discardRange();
  dataset = data();
  requested.clear();
  demandRange = "today";
}

export function unmount() {
  discardRange();
  dataset = null;
  body = null;
  closePopover();
}

// Live and demo never share state. Native room means already arrive with the
// scene. A multi-day request runs only after an explicit range selection.
function requestDemand(force = false) {
  if (dataset.kind === "demo") {
    const key = dataset.kind + ":" + demandRange;
    if (!force && requested.has(key)) return;
    requested.add(key);
    provider().requestDemandHistory(demandRange);
    return;
  }
  if (demandRange === "today") {
    discardRange();
    if (force && !dataset.roomHistoryLoading) void provider().requestRoomHistory(24, 20);
    return;
  }
  if (!force && batch?.range === demandRange) return;
  discardRange();
  const task = { range: demandRange, controller: new AbortController(), loading: true };
  batch = task;
  const current = () => body && batch === task && dataset === data();
  loadRange(provider(), Number.parseInt(demandRange, 10), {
    force, signal: task.controller.signal,
    onProgress(progress) {
      if (!current()) return;
      task.progress = progress;
      if (!confirmOpen()) renderDemand();
    },
  }).then(history => {
    if (current()) task.profile = sampledPlugPower(history);
  }).catch(() => {
    if (current()) task.profile = null;
  }).finally(() => {
    if (!current()) return;
    task.loading = false;
    if (!confirmOpen()) renderDemand();
  });
}

function renderSockets() {
  const host = body.querySelector('[data-part="sockets"]');
  const devices = socketDevices();
  const infos = devices.map((device) => ({ device, info: socketInfo(device.id) })).filter(({ info }) => info.hasData || settings.internal);
  const interactive = switchesInteractive();
  const pending = pendingSocketIds();
  const placed = new Set(sceneState.anchors.keys());
  const rows = infos.map(({ device, info }) => `
    <div class="tw-socket${info.on === false ? " is-off" : ""}" data-socket="${device.id}">
      <span><strong>${escapeHtml(device.id)}</strong><small>${escapeHtml(placed.has(device.id) || !settings.internal ? t("catSocket") : t("notPlaced"))}</small></span>
      <span class="tw-socket-power">${info.power !== null ? `<span class="tw-num">${formatNumber(info.power, info.power >= 100 ? 0 : 1)}</span><span class="tw-unit">W</span>` : ""}</span>
      ${interactive ? `<label class="tw-switch${pending.has(device.id) ? " is-pending" : ""}"><input type="checkbox" role="switch" ${info.on ? "checked" : ""} ${pending.has(device.id) || info.on === null ? "disabled" : ""} aria-label="${escapeHtml(device.id)}"><span></span></label>` : socketStateHtml(info)}
    </div>`).join("");
  host.innerHTML = rows;
  renderBulkButtons(body.querySelector('[data-part="bulk"]'), infos, { status: body.querySelector('[data-part="control-status"]'), onClose: () => update() });
  host.querySelectorAll("[data-socket] input").forEach((input) => input.addEventListener("click", (event) => {
    event.preventDefault(); // the state changes only after confirmation and the device's own report
    const id = input.closest("[data-socket]").dataset.socket;
    confirmSwitch(input.closest(".tw-switch"), [id], !input.checked ? false : true, t(input.checked ? "confirmOn" : "confirmOff", { id }));
  }));
  controlStatus(body.querySelector('[data-part="control-status"]'));
}

function confirmSwitch(trigger, ids, desired, question) {
  confirmSockets(trigger, ids, desired, question, { status: body?.querySelector('[data-part="control-status"]'), onClose: () => update() });
}

function liveTotal() {
  const readings = PLUG_IDS.map(id => ({ ...socketInfo(id), maxAgeMs: silenceLimitMs(deviceById(id)) }));
  return latestPlugDemand(readings, ui.replay?.t ?? Date.now());
}

function renderTotal() {
  const number = body.querySelector('[data-part="total"]');
  const note = body.querySelector('[data-part="total-note"]');
  const demo = dataset.kind === "demo";
  const total = demo ? totalPowerKw() : liveTotal();
  number.closest(".tw-section").hidden = !total;
  note.hidden = demo;
  if (!total) return;
  if (demo) {
    rollNumber(number, total.value, { digits: 2 });
    number.style.color = total.stale ? "var(--text-3)" : "";
    return;
  }
  number.textContent = total.value == null ? "—" : formatNumber(total.value, 3);
  number.style.color = total.value == null ? "var(--text-3)" : "";
  const source = ui.replay ? clockTime(ui.replay.t) + " HKT" : L("各插座最近有效读数", "各插座最近有效讀數", "Latest readings per plug");
  const missing = total.missing.length
    ? " · " + L("缺测或过期", "缺測或過期", "Missing or stale") + " " + total.missing.join(", ")
    : "";
  note.textContent = source + " · " + (PLUG_IDS.length - total.missing.length) + "/" + PLUG_IDS.length + missing;
}

function demandSummary(profile) {
  const { valid, expected, stepMinutes, sampled, points, kWh } = profile;
  const count = valid + "/" + expected + " " + L("窗完整", "窗完整", "complete windows");
  if (sampled) {
    const peak = valid ? Math.max(...points.filter(p => p.v != null).map(p => p.v)) : null;
    return count + (peak == null ? "" : " · " + L("抽样峰值", "抽樣峰值", "Sample peak") + " " + formatNumber(peak, 4) + " kW");
  }
  if (!expected) return L("等待今日首个完整窗口", "等候今日首個完整窗口", "Waiting for the first complete window today")
    + " · " + stepMinutes + " min";
  return (kWh == null ? "— kWh" : t("kwhToday", { v: formatNumber(kWh, 3) })) + " · " + count;
}

function demandNote(profile) {
  const { start, stop, stepMinutes, sampled, valid, expected, unreported } = profile;
  const span = (sampled ? dateTime(start) + " – " + dateTime(stop) : clockTime(start) + " – " + clockTime(stop)) + " HKT";
  const interpretation = sampled
    ? L("取四个插座各窗末次功率之和，仅看趋势，不折算电量。",
        "取四個插座各窗末次功率之和，僅看趨勢，不折算電量。",
        "Sum of the last power reading per plug in each window. Trend only. No kWh inferred.")
    : L("用四个插座的同窗平均功率计算电量。",
        "用四個插座的同窗平均功率計算電量。",
        "Energy uses the mean power of all four plugs in each window.");
  const gap = valid < expected ? L(" 缺测窗口已排除。", " 缺測窗口已排除。", " Incomplete windows excluded.") : "";
  const missing = unreported.length && expected
    ? " " + L("未取得有效读数", "未取得有效讀數", "No valid readings") + " · " + unreported.join(", ") : "";
  return span + " · " + stepMinutes + " min · " + interpretation + gap + missing;
}

function renderLiveDemand(container, refresh) {
  const today = demandRange === "today";
  const status = body.querySelector('[data-part="kwh"]');
  const note = body.querySelector('[data-part="demand-note"]');
  const loading = today ? dataset.roomHistoryLoading : batch?.loading;
  const source = today ? dataset.roomHistory : batch?.profile;
  const progress = !today && batch?.progress;
  const now = Date.now();
  const grid = today ? Math.floor(now / 60000) : 0;
  const delayed = today && (dataset.roomHistoryError || (dataset.connection.known && !dataset.connection.connected));
  const key = [source, demandRange, grid, loading, delayed, progress, container.clientWidth, container.clientHeight];
  // Telemetry refreshes all panels frequently. Do not replace chart DOM and
  // destroy the hover cursor when this history snapshot has not changed.
  if (lastPlot && key.every((v, i) => v === lastPlot[i])) return;
  lastPlot = key;
  const profile = today ? todayPlugEnergy(source, now) : source;
  status.hidden = false;
  refresh.hidden = Boolean(loading);
  note.classList.toggle("is-warning", !loading && (!profile || Boolean(delayed)));
  if (!profile) {
    container.innerHTML = loading ? '<div class="tw-skeleton" style="height:100%"></div>' : "";
    container.hidden = !loading;
    status.textContent = loading ? t("loading") + (progress ? " " + progress.done + "/" + progress.total : "") : t("noPowerHistory");
    note.textContent = loading ? L("正在读取设备历史。", "正在讀取裝置歷史。", "Loading device history.")
      : L("暂无完整历史，请检查连接后重试。", "暫無完整歷史，請檢查連線後重試。", "No history available. Check the connection and retry.");
    return;
  }
  status.textContent = demandSummary(profile);
  note.textContent = demandNote(profile) + (delayed
    ? L(" 更新失败，显示上次读数。", " 更新失敗，顯示上次讀數。", " Refresh failed. Showing prior readings.") : "");
  container.hidden = !profile.valid;
  if (!profile.valid) { container.replaceChildren(); return; }
  const values = profile.points.filter(p => p.v != null).map(p => p.v);
  const label = t("demandChart") + " · " + t(today ? "today" : demandRange === "7d" ? "days7" : "days30");
  lineChart(container, {
    label, unit: "kW", xMin: profile.start, xMax: profile.stop, rightMargin: 10,
    yMin: Math.max(0, Math.min(...values) - .003), yMax: Math.max(...values) + .003,
    tickFormat: v => formatNumber(v, 3),
    series: [{ label: t("totalPower"), color: cssVar("--series-1"), points: profile.points,
      gapMs: profile.stepMinutes * 60000, area: true, digits: 4 }],
  });
}

function renderDemand() {
  body.querySelectorAll("[data-range]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.range === demandRange)));
  const container = body.querySelector('[data-part="demand"]');
  const refresh = body.querySelector('[data-part="refresh"]');
  if (dataset.kind !== "demo") return renderLiveDemand(container, refresh);
  const samples = dataset.demandHistory.get(demandRange) || [];
  refresh.hidden = true;
  container.hidden = false;
  body.querySelector('[data-part="demand-note"]').classList.remove("is-warning");
  if (!samples.length && dataset.demandLoading.has(demandRange)) { container.innerHTML = '<div class="tw-skeleton" style="height:100%"></div>'; return; }
  body.querySelector('[data-part="demand-note"]').textContent = t("demandUnit");
  renderDemoKwh();
  lineChart(container, { label: t("demandChart"), unit: "kW", emptyText: t("noPowerHistory"), yMin: 0, rightMargin: 10,
    series: [{ label: t("totalPower"), color: cssVar("--series-1"), points: samples.map((s) => ({ t: s.time, v: s.value })), area: true, digits: 2 }] });
}

export function update() {
  if (!body) return;
  if (data() !== dataset) {
    switchDataset();
    // Detach any number animation belonging to the previous dataset.
    const old = body.querySelector('[data-part="total"]');
    old.replaceWith(old.cloneNode(false));
    requestDemand();
  }
  renderTotal();
  const schedule = body.querySelector('[data-part="schedule"]');
  const html = scheduleHtml();
  if (schedule.dataset.html !== html) { schedule.dataset.html = html; schedule.innerHTML = html; }
  if (confirmOpen()) return; // do not redraw under an open confirmation
  renderSockets();
  renderDemand();
  renderStandby();
}

export function markerReadout(deviceId) {
  const info = socketInfo(deviceId);
  if (info.power === null) return null;
  return { text: formatNumber(info.power, info.power >= 100 ? 0 : 1), unit: "W", stale: info.stale, status: info.on === true ? { level: "good" } : null };
}

export function totalReadout() {
  if (data().kind !== "demo") {
    const total = liveTotal();
    return total.value == null ? null : { text: formatNumber(total.value, 3), unit: "kW", stale: false };
  }
  const total = totalPowerKw();
  return total ? { text: formatNumber(total.value, 2), unit: "kW", stale: total.stale } : null;
}

export const titleKey = "energyTitle";
export { icon };

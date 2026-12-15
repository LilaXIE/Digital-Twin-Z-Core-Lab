import { statusLine } from "./policy-lab.js";
import { homeProjection } from "./policy-store.js";
// Portrait phones (section B7): a plain 2D page instead of "please rotate". It shows the status line,
// the room values, the AI recommendation, the 24-hour CO₂ curve and today's summary, and does not
// load the 3D model at all (faster on mobile data). Turning the phone sideways opens the 3D twin.
import { t, formatNumber, clockTime, ago } from "../i18n.js";
import { profilePicker } from "./workspace.js";
import { on, ui, settings, emit, readHash } from "../state.js";
import { stopReplay } from "../data/replay.js";
import { data } from "../data/store.js";
import { roomMetric, metricStatus, occupancyInfo, recommendationState, roomSeries, todaySummary, lastReadingAt, sensorReading, deviceState } from "../data/derived.js";
import { deviceById } from "../data/devices.js";
import { pick } from "../i18n.js";
import { valueHtml, metricLabel } from "./format.js";
import { thresholds } from "../config/site.js";
import { miniChart } from "./charts/timeline.js";
import { ahuOff, dayTime, reasonText } from "./ai-text.js";
import { feedbackHtml, todayHtml } from "./today.js";
import { escapeHtml, icon } from "./dom.js";

const immersive = new URLSearchParams(location.search).get("bim") === "1";
export const phoneQuery = window.matchMedia(immersive ? "not all" : "(orientation: portrait) and (max-width: 760px)");

const VALUES = [
  { key: "co2", unit: "ppm", digits: 0, icon: "ph-atom" },
  { key: "temperature", unit: "°C", digits: 1, icon: "ph-thermometer-simple" },
  { key: "humidity", unit: "%", digits: 0, icon: "ph-drop" },
  { key: "occupancy", unit: "", digits: 0, icon: "ph-users-three" },
  { key: "pm25", unit: "µg/m³", digits: 0, icon: "ph-circles-three" },
  { key: "pm10", unit: "µg/m³", digits: 0, icon: "ph-circles-four" },
];

function valueTile(spec) {
  if (spec.key === "occupancy") {
    const info = occupancyInfo();
    if (!info) return "";
    return `<div class="tw-m-tile">${icon(spec.icon)}<small>${escapeHtml(t(info.measured ? "occupancy" : "occupancyEstimated"))}</small><strong class="tw-num">${formatNumber(info.count, 0)}</strong></div>`;
  }
  const metric = roomMetric(spec.key);
  if (metric.value === null) return spec.key === "pm25" ? `<div class="tw-m-tile is-stale">${icon(spec.icon)}<small>${escapeHtml(t("particleUnavailable"))}</small></div>` : "";
  const status = metricStatus(spec.key, metric.value);
  const level = metric.stale ? "offline" : status?.level || "good";
  return `<div class="tw-m-tile${metric.stale ? " is-stale" : ""}">${icon(spec.icon)}<small>${escapeHtml(t(spec.key))}</small>
    <strong><span class="tw-num">${formatNumber(metric.value, spec.digits)}</span><span class="tw-unit">${spec.unit}</span></strong>
    ${status || metric.stale ? `<span class="tw-m-status"><i class="tw-dot" data-level="${level}"></i>${escapeHtml(metric.stale ? t("stale") : t(status.word))}</span>` : ""}</div>`;
}

function aiHtml() {
  const { rec, stale, valid } = recommendationState();
  if (!rec) return `<p class="tw-caption">${escapeHtml(t("aiWaiting"))}</p>`;
  if (!valid) return `<p>${escapeHtml(reasonText(rec))}</p>`;
  const row = homeProjection();
  if (!row && !ahuOff(rec)) return `<p>${escapeHtml(t("aiWaiting"))}</p>`;
  if (row?.holds?.length) return `<strong class="tw-m-ai-value">${escapeHtml(pick({zh:"方案模拟","zh-Hant":"方案模擬",en:"Simulation"}))}</strong><p>${escapeHtml(statusLine(row))}</p>`;
  const main = ahuOff(rec)
    ? `<strong class="tw-m-ai-value">${escapeHtml(t("ahuOffTitle"))}</strong><small>${escapeHtml(rec.ahu.nextStart ? t("ahuNextStart", { when: dayTime(Date.parse(rec.ahu.nextStart)) }) : "")}</small>`
    : `<strong class="tw-m-ai-value"><span class="tw-num">${formatNumber(row.first, 1)}</span><span class="tw-unit">L/s</span></strong><small>${escapeHtml(pick({zh:"峰值","zh-Hant":"峰值",en:"Peak"}) + " " + formatNumber(row.peak, 1) + " ppm")}</small>`;
  return `${main}<p class="${stale ? "is-stale" : ""}">${escapeHtml(ahuOff(rec) ? t("ahuOffNoSavings") : pick({zh:"预测控制试算","zh-Hant":"預測控制試算",en:"Predictive control trial"}))}</p>`;
}

// #sensor=AM103-05 (from a sensor's QR label): that sensor's readings at the top of the page.
function sensorCard() {
  const id = readHash().sensor;
  const device = deviceById(id);
  if (!device) return "";
  const rows = device.metrics.map((metric) => ({ metric, reading: sensorReading(device.id, metric.key) })).filter(({ reading }) => reading.value !== null);
  const snapshot = data().snapshots.get(device.id);
  const state = deviceState(device.id);
  return `<section class="tw-m-card tw-m-sensor"><h2>${icon("ph-cpu")}${escapeHtml(pick(device.name))}</h2>
    <small><i class="tw-dot" data-level="${state.level}"></i> ${escapeHtml(t(state.key))} · ${escapeHtml(snapshot?.updatedAt ? t("lastRecord", { ago: ago(snapshot.updatedAt) }) : t("noRecord"))}</small>
    <div class="tw-m-grid">${rows.map(({ metric, reading }) => `<div class="tw-m-tile${reading.stale ? " is-stale" : ""}">${icon(metric.icon)}<small>${escapeHtml(metricLabel(metric))}</small><strong>${valueHtml(metric, reading.value)}</strong></div>`).join("")}</div></section>`;
}

function bimUrl(){
  const url=new URL(location.href);
  url.searchParams.set("bim","1");
  return url.href;
}
export function renderMobile() {
  const host = document.getElementById("mobile-view");
  if (!host || host.hidden) return;
  const livePicker=host.querySelector(".wp-choose");
  const oldWorkspace=host.querySelector("#mobile-work");
  const last = lastReadingAt();
  const points = roomSeries(data().roomHistory, "co2").filter((p) => p.t >= Date.now() - 24 * 3600000);
  // Retain the native profile picker and role card during incoming
  // telemetry, especially if the phone's option chooser is still open.
  const template=document.createElement("template");
  template.innerHTML = `
    <header class="tw-m-head"><h1>ZB202</h1><span>${escapeHtml(data().kind === "demo" ? t("badgeDemo") : last && data().connection.connected ? `${t("live")} · ${t("updatedAgo", { ago: ago(last) })}` : t("connecting"))}</span><small>${escapeHtml(`${t("hkTime")} ${clockTime(Date.now())}`)}</small></header>
    ${profilePicker()}
    ${sensorCard()}
    <div id="mobile-work" hidden></div>
    <p class="tw-m-sentence">${escapeHtml(document.getElementById("sentence")?.textContent || "")}</p>
    <section class="tw-m-grid">${VALUES.map(valueTile).join("")}</section>
    <div class="tw-m-actions"><a class="tw-button" href="${escapeHtml(bimUrl())}">${icon("ph-cube")}${pick({zh:"查看 3D 孪生","zh-Hant":"查看 3D 孿生",en:"3D twin"})}</a>
    <a class="tw-button" href="#diagnostics">${icon("ph-heartbeat")}${escapeHtml(t("diagTitle"))} ${icon("ph-arrow-right")}</a></div>
    <section class="tw-m-card" data-default-mobile><h2>${icon("ph-sparkle")}${escapeHtml(t("aiTitle"))}</h2>${aiHtml()}<a class="tw-button tw-button-small" href="#ai">${escapeHtml(t("aiTitle"))} ${icon("ph-arrow-right")}</a></section>
    ${points.length > 1 ? `<section class="tw-m-card"><h2>${icon("ph-chart-line")}CO₂ · ${escapeHtml(t("last24h"))}</h2><div class="tw-chart tw-m-chart" data-part="co2-chart"></div></section>` : ""}
    <section class="tw-m-card" data-default-mobile>${feedbackHtml()}</section>
    <section class="tw-m-card tw-today"><h2>${icon("ph-calendar-check")}${escapeHtml(t("todayTitle"))}</h2>${todayHtml(todaySummary(), { mobile: true })}</section>
    <p class="tw-m-rotate">${icon("ph-device-rotate")}${escapeHtml(t("rotateFor3d"))}</p>`;
  const next=template.content;
  const nextPicker=next.querySelector(".wp-choose");
  if (livePicker && oldWorkspace && host.dataset.pickerLang===settings.lang) {
    livePicker.querySelector("select").value=settings.role;
    const ico=livePicker.querySelector("i");
    if (ico) ico.className=nextPicker.querySelector("i")?.className || ico.className;
    const before=[], after=[];
    for (const child of Array.from(next.children)) {
      if (child===nextPicker || child.id==="mobile-work") continue;
      if (child.classList.contains("tw-m-head")) before.push(child);
      else after.push(child);
    }
    for (const node of [...host.childNodes]) if (node!==livePicker && node!==oldWorkspace) node.remove();
    livePicker.before(...before);
    oldWorkspace.after(...after);
  } else {
    host.dataset.pickerLang=settings.lang;
    host.replaceChildren(next);
  }
  host.querySelectorAll("[data-default-mobile]").forEach(item=>{ item.hidden = settings.role !== "all"; });
  emit("mobile-drawn");
  miniChart(host.querySelector('[data-part="co2-chart"]'), points, { label: "CO₂", unit: "ppm", limit: thresholds.co2.goodBelow, xMin: Date.now() - 24 * 3600000, xMax: Date.now(), minSpan: 80 });
}

export function initMobile() {
  const host = document.getElementById("mobile-view");
  const apply = () => {
    const phone = phoneQuery.matches;
    // Portrait has no replay controls or historical clock. Cancel a pending
    // history request as well, before displaying any readings as live.
    if (phone) stopReplay();
    document.body.toggleAttribute("data-mobile", phone);
    document.documentElement.toggleAttribute("data-phone", phone); // fixed 16 px base (tokens.css)
    host.hidden = !phone;
    renderMobile();
  };
  phoneQuery.addEventListener("change", apply);
  window.addEventListener("hashchange", renderMobile);
  // renderShell already batches data events and refreshes the mobile page.
  on("settings", renderMobile);
  window.setInterval(renderMobile, 30000);
  apply();
  return ui;
}

// Sensor detail (section 10): grows out of the marker, the camera flies to the device and the
// device gets a soft outline. Readings, history with ranges, trends, BIM properties, and the
// fault simulation (demo mode only).
import { t, pick, ago, formatNumber } from "../i18n.js";
import { ui, settings, select, setView, on, emit } from "../state.js";
import { data, provider } from "../data/store.js";
import { deviceById } from "../data/devices.js";
import { deviceState, sensorHealth, sensorReading, metricStatus } from "../data/derived.js";
import { sceneState, focusDevice, focusItem, selectOutline, detailsFor, itemByKey } from "../scene/index.js";
import { markerFor } from "../scene/markers.js";
import { planOutline } from "../scene/intro.js";
import { shareUrl, showQr } from "./export.js";
import assets from "../config/assets.json";
import { camera, getControls, flyTo } from "../scene/viewer.js";
import { controlUnlocked, unlockControl } from "./sockets.js";
import { lineChart, cssVar } from "./charts/timeline.js";
import { escapeHtml, icon, term, growFrom, shrinkTo } from "./dom.js";
import { valueHtml, metricLabel, binaryText } from "./format.js";
import { particlePairs, sensorWindow } from "../data/sensor-window.js";

const sheet = () => document.getElementById("sensor-sheet");
const RANGES = [["1h", 1], ["12h", 12], ["24h", 24]];
let range = { key: "1h", hours: 1 };
let details = null;
let current = null;
let chartMetric = null;

function originFor(selection) {
  if (selection?.kind === "sensor") {
    const marker = markerFor(selection.id);
    if (marker?.onScreen) return { left: marker.x - 8, top: marker.y - 8, width: 16, height: 16 };
  }
  return document.querySelector(`[data-device="${selection?.id}"], [data-ifc="${selection?.key}"]`) || null;
}

export async function openSelection(selection) {
  const element = sheet();
  const wasHidden = element.hidden;
  if (selection?.id !== current?.id) chartMetric = null;
  current = selection;
  details = null;
  if (!selection) { await closeSheet(); return; }
  render();
  if (wasHidden) growFrom(element, originFor(selection), { duration: 450 });
  if (selection.kind === "sensor") {
    const item = sceneState.deviceItems.get(selection.id);
    selectOutline(item || null);
    void focusDevice(selection.id);
    provider().requestSensorHistory(selection.id, range.hours);
    if (item) {
      const next = await detailsFor(item);
      if (current===selection) details=next;
    }
  } else {
    const item = itemByKey(selection.key);
    selectOutline(item || null);
    if (item) {
      void focusItem(item);
      const next = await detailsFor(item);
      if (current===selection) details=next;
    }
  }
  if (current === selection) render();
}

export async function closeSheet() {
  const element = sheet();
  selectOutline(null);
  const origin = originFor(current);
  current = null;
  await shrinkTo(element, origin);
}

function header(title) { document.getElementById("sheet-title").textContent = title; }

function bimSection() {
  if (!details) return "";
  return `<details class="tw-collapse" ${settings.internal ? "open" : ""}><summary>${escapeHtml(t("bim"))}</summary><div><dl class="tw-props">
    <div><dt>${escapeHtml(t("ifcType"))}</dt><dd>${escapeHtml(details.category)}</dd></div>
    ${details.guid ? `<div><dt>${escapeHtml(t("globalId"))}</dt><dd>${escapeHtml(details.guid)}</dd></div>` : ""}
    <div><dt>${escapeHtml(t("expressId"))}</dt><dd>${escapeHtml(details.localId)}</dd></div>
    ${details.objectType ? `<div><dt>Type</dt><dd>${escapeHtml(details.objectType)}</dd></div>` : ""}
  </dl></div></details>`;
}

// A small floor plan with the sensor's position, so a close-up still says where in the room it is.
function locationMap(deviceId) {
  const lines = planOutline();
  const anchor = sceneState.anchors.get(deviceId);
  if (!lines?.length || !anchor) return "";
  const xs = lines.flatMap(([, x1, , x2]) => [x1, x2]);
  const zs = lines.flatMap(([, , z1, , z2]) => [z1, z2]);
  const [minX, maxX, minZ, maxZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const pad = 0.4;
  const view = `${(minX - pad).toFixed(2)} ${(minZ - pad).toFixed(2)} ${(maxX - minX + 2 * pad).toFixed(2)} ${(maxZ - minZ + 2 * pad).toFixed(2)}`;
  const path = lines.map(([kind, x1, z1, x2, z2]) => `<line class="is-${kind}" x1="${x1.toFixed(2)}" y1="${z1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${z2.toFixed(2)}"/>`).join("");
  return `<figure class="tw-locmap"><svg viewBox="${view}" role="img" aria-label="${escapeHtml(t("locationMap"))}">${path}
    <circle class="tw-locmap-ring" cx="${anchor.x.toFixed(2)}" cy="${anchor.z.toFixed(2)}" r="0.45"/><circle class="tw-locmap-dot" cx="${anchor.x.toFixed(2)}" cy="${anchor.z.toFixed(2)}" r="0.18"/></svg>
    <figcaption>${escapeHtml(t("locationMapCaption"))}</figcaption></figure>`;
}

// Asset card (section D4): model facts plus what FMO records per unit (config/assets.json).
function assetSection(device) {
  const model = assets.models[device.model];
  if (!model) return "";
  const unit = assets.devices[device.id] || {};
  const health = data().deviceHealth?.devices?.[device.id];
  const pending = `<span class="tw-unit">${escapeHtml(t("toBeAdded"))}</span>`;
  const row = (label, value) => `<div><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`;
  return `<details class="tw-collapse"><summary>${escapeHtml(t("assetTitle"))}</summary><div><dl class="tw-props">
    ${row(t("assetModel"), escapeHtml(`${model.manufacturer} ${device.model} (${model.family})`))}
    ${row(t("assetRadio"), escapeHtml(`${model.radio} · ${t(model.power === "mains" ? "powerMains" : "powerBattery")}`))}
    ${health?.intervalMinutes ? row(t("assetInterval"), escapeHtml(t("gapMinutes", { n: health.intervalMinutes }))) : ""}
    ${device.devEui ? row("DevEUI", escapeHtml(device.devEui)) : ""}
    ${row(t("assetInstalled"), unit.installed ? escapeHtml(unit.installed) : pending)}
    ${row(t("assetService"), unit.lastService ? escapeHtml(unit.lastService) : pending)}
    ${unit.location ? row(t("assetLocation"), escapeHtml(unit.location)) : ""}
    ${row(t("assetDatasheet"), model.datasheet ? `<a href="${escapeHtml(model.datasheet)}" target="_blank" rel="noopener">${escapeHtml(t("open"))}</a>` : pending)}
  </dl></div></details>`;
}

// Notes pinned to this device (section D4), with the view they were written from. Members only.
function notesSection(target) {
  const dataset = data();
  if (dataset.kind === "live" && dataset.control.writeProtected && !dataset.member) return "";
  const notes = (dataset.notes || []).filter((note) => note.target === target);
  return `<section class="tw-section"><h3>${escapeHtml(t("notesTitle"))}<small>${escapeHtml(t("notesMembers"))}</small></h3>
    ${notes.map((note) => `<div class="tw-note"><p>${escapeHtml(note.text)}</p><small>${escapeHtml(`${note.member} · ${ago(Date.parse(note.t))}`)}</small>
      <span class="tw-h3-actions">${note.camera ? `<button type="button" class="tw-link" data-note-view="${escapeHtml(note.id)}">${icon("ph-eye")}${escapeHtml(t("noteView"))}</button>` : ""}<button type="button" class="tw-link" data-note-delete="${escapeHtml(note.id)}">${icon("ph-trash")}</button></span></div>`).join("")}
    <form class="tw-note-form"><textarea name="text" rows="2" maxlength="500" placeholder="${escapeHtml(t("notePlaceholder"))}"></textarea><button type="submit" class="tw-button tw-button-small">${escapeHtml(t("noteAdd"))}</button></form>
    <p class="tw-caption">${escapeHtml(t("noteHint"))}</p></section>`;
}

function bindNotes(body, target) {
  const form = body.querySelector(".tw-note-form");
  if (!form) return;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = form.text.value.trim();
    if (!text) return;
    if (!controlUnlocked() && !(await unlockControl())) return;
    const view = { position: camera.position.toArray(), target: getControls().target.toArray() };
    const result = await provider().writeRequest({ type: "note-add", target, text, camera: view });
    if (result?.ok) form.text.value = "";
  });
  body.querySelectorAll("[data-note-delete]").forEach((button) => button.addEventListener("click", () => void provider().writeRequest({ type: "note-delete", id: button.dataset.noteDelete })));
  body.querySelectorAll("[data-note-view]").forEach((button) => button.addEventListener("click", () => {
    const note = data().notes.find((item) => item.id === button.dataset.noteView);
    if (note?.camera) void flyTo({ x: note.camera.position[0], y: note.camera.position[1], z: note.camera.position[2] }, { x: note.camera.target[0], y: note.camera.target[1], z: note.camera.target[2] }, 900);
  }));
}

// CO₂ sensors: raw reading, calibration offset and the health check's verdict.
function qualitySection(device, snapshot) {
  const calibration = data().calibration;
  const offset = calibration?.offsets?.[device.id];
  if (offset === undefined) return "";
  const raw = snapshot?.corrections?.co2?.raw;
  const health = sensorHealth(device.id);
  const reasons = health?.state === "suspect" ? health.reasons.map((reason) => t({ "below-outdoor": "healthBelowOutdoor", flatline: "healthFlatline", deviates: "healthDeviates" }[reason] || reason, { v: calibration.outdoorPpm })) : [];
  const row = (label, value) => `<div><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`;
  return `<section class="tw-section"><h3>${escapeHtml(t("dataQuality"))}</h3>
    ${reasons.length ? `<p class="tw-caption is-warning">${icon("ph-warning")} ${escapeHtml(reasons.join(" · "))} · ${escapeHtml(t("excludedFromRoom"))}</p>` : ""}
    <dl class="tw-props">
      ${Number.isFinite(raw) ? row(t("rawReading"), `${formatNumber(raw, 0)} ppm`) : ""}
      ${row(t("correction"), `${offset > 0 ? "−" : offset < 0 ? "+" : "±"}${formatNumber(Math.abs(offset), 0)} ppm`)}
      ${calibration.calibratedAt ? row(t("calibratedOn"), escapeHtml(new Date(calibration.calibratedAt).toLocaleDateString("en-CA", { timeZone: "Asia/Hong_Kong" }))) : ""}
    </dl></section>`;
}

function render() {
  const body = document.getElementById("sheet-body");
  if (!current) return;
  if (current.kind === "ifc") {
    const item = itemByKey(current.key);
    header(t("componentDetails"));
    body.innerHTML = `<section class="tw-section"><h3>${escapeHtml(item?.name || details?.name || "")}</h3>${bimSection() || '<div class="tw-skeleton" style="height:80px"></div>'}</section>`;
    body.querySelector("details")?.setAttribute("open", "");
    return;
  }
  const device = deviceById(current.id);
  if (!device) return;
  header(pick(device.name));
  const state = deviceState(device.id);
  const snapshot = data().snapshots.get(device.id);
  const statusText = t(state.key);
  const metrics = device.metrics.filter((metric) => !(device.model === "WS301" && metric.key === "tamperStatus"));
  const readings = metrics.map((metric) => ({ metric, reading: sensorReading(device.id, metric.key) })).filter(({ reading }) => reading.value !== null || settings.internal);
  const history = data().sensorHistory;
  const same = history.deviceId === device.id && history.hours === range.hours && data().kind === "live";
  const loading = same && history.loading;
  const error = same && history.error;
  const series = same ? history.trends : snapshot?.trends;
  const end = same && history.asOf && series ? history.asOf : Date.now();
  const start = end - range.hours * 3600000;
  // Never default to a different channel merely because the desired one is empty.
  const has = key => metrics.some(m=>m.key===key);
  const particle = has("pm25") && metricStatus("pm25",snapshot?.values?.pm25)?.level === "poor";
  const preferred = ui.view==="environment" && has(ui.focusMetric) ? ui.focusMetric : particle ? "pm25" : null;
  const metric = metrics.find(m=>m.key===(chartMetric || preferred)) || metrics[0];
  const points = sensorWindow(series,metric?.key,start,end);
  const count = points.filter(p=>Number.isFinite(p.v)).length;
  const pair = ["pm25","pm10"].includes(metric?.key) && data().kind==="live" ? particlePairs(series,start,end) : null;
  const L=(zh,tw,en)=>pick({zh,"zh-Hant":tw,en});
  const detail = pair?.pairs ? `<div class="tw-particle-pair">
    <b>PM2.5 · PM10</b><span>${L("读数相同的窗口","讀數相同的窗口","Matches in paired windows")} ${pair.equal} / ${pair.pairs}</span>
    <small>${L("两项来自同一台仪器，不能互相验证。","兩項來自同一部儀器，不能互相驗證。","Both fields come from one instrument and cannot validate each other.")}
      ${particle ? L("请核对字段与单位，使用另一台仪器比对。","請核對欄位與單位，使用另一部儀器比對。","Check field mapping and units, then compare with a second instrument.") : ""}</small>
  </div>` : "";
  body.innerHTML = `
    ${locationMap(device.id)}
    ${ui.view === "diagnostics" ? `<p class="tw-caption">${pick({
      zh: "详情显示最近上报的记录，趋势图截至当前时间。",
      "zh-Hant": "詳情顯示最近上報的紀錄，趨勢圖截至目前時間。",
      en: "Device details show the latest report. Trends end at the current time.",
    })}</p>` : ""}
    <div class="tw-sheet-status">
      <span class="tw-pill" data-level="${state.level}"><span class="tw-dot" data-level="${state.level}"></span>${escapeHtml(statusText)}</span>
      <span>${escapeHtml(snapshot?.updatedAt ? t("lastRecord", { ago: ago(snapshot.updatedAt) }) : t("noRecord"))}</span>
      <button type="button" class="tw-button tw-button-small" data-action="qr">${icon("ph-qr-code")}<span>${escapeHtml(t("qrCode"))}</span></button>
    </div>
    ${!state.online && snapshot?.updatedAt && readings.length ? `<p class="tw-caption tw-cached-note">${icon("ph-clock-counter-clockwise")}${escapeHtml(t("offlineLastKnown", { ago: ago(snapshot.updatedAt) }))}</p>` : ""}
    ${readings.length ? `<div class="tw-metric-grid">${readings.map(({ metric, reading }) => `
      <div class="tw-metric${reading.stale || !state.online ? " is-stale" : ""}"><span>${icon(metric.icon)}${metric.glossary ? term(metric.glossary, metricLabel(metric)) : escapeHtml(metricLabel(metric))}</span>
      <strong>${reading.value !== null ? valueHtml(metric, reading.value) : `<span class="tw-unit">${escapeHtml(t("notConnected"))}</span>`}</strong></div>`).join("")}</div>` : ""}
    <section class="tw-section">
      <h3 class="tw-history-head">${escapeHtml(t("history"))}
        ${metrics.length>1?`<select aria-label="${escapeHtml(t("metricSwitch"))}" data-field>
          ${metrics.map(m=>`<option value="${escapeHtml(m.key)}" ${metric===m?"selected":""}>${escapeHtml(metricLabel(m))}</option>`).join("")}
        </select>`:""}
      </h3>
      <div class="tw-ranges"><div class="tw-seg">${RANGES.map(([key]) => `<button type="button" data-range="${key}" aria-pressed="${range.key === key}">${key}</button>`).join("")}</div>
        <label class="tw-custom-hours"><span>${escapeHtml(t("custom"))}</span><input type="number" min="1" max="720" step="1" inputmode="numeric" value="${range.key === "custom" ? range.hours : ""}" placeholder="…" aria-label="${escapeHtml(t("custom"))}"><span>${escapeHtml(t("hours"))}</span></label></div>
      <p class="tw-caption${error?" is-error":""}">${escapeHtml(loading ? t("loading") : error ? t("historyFailed") : t("readingsInRange", { range: range.key === "custom" ? `${range.hours}h` : range.key, count }))}${count && same ? " · " + L("窗口末值 · 香港时间","窗口末值 · 香港時間","Last per interval · HKT") : ""}</p>
      ${count ? `<div class="tw-chart tw-sheet-trend" data-device-chart></div>${detail}` : loading ? '<div class="tw-skeleton" style="height:120px;margin-top:12px"></div>' : `<div class="tw-empty">${icon("ph-chart-line")}<span>${escapeHtml(t("noRecords"))}</span></div>`}
    </section>
    ${data().kind === "live" ? qualitySection(device, snapshot) : ""}
    ${notesSection(device.id)}
    ${assetSection(device)}
    ${bimSection()}
    ${settings.demo ? `<button type="button" class="tw-button ${data().faults?.has(device.id) ? "" : "tw-button-danger"}" data-action="fault" style="margin-top:14px;width:100%">${icon("ph-warning")}${escapeHtml(t(data().faults?.has(device.id) ? "restoreNormal" : "simulateFault"))}</button>` : ""}`;
  body.querySelector("[data-field]")?.addEventListener("change",event=>{
    chartMetric=event.target.value;
    render();
    body.querySelector("[data-field]")?.focus({preventScroll:true});
  });
  if (count && metric) {
    lineChart(body.querySelector("[data-device-chart]"), {
      label: metricLabel(metric), unit: metric.unit, xMin: start, xMax: end, rightMargin: 12,
      series: [{ label:metricLabel(metric), color:cssVar("--series-1"), points,
        gapMs:Math.max(25*60000, 1.6*Math.ceil(range.hours*3600/600)*1000), step:Boolean(metric.binary),
        area:!metric.binary, digits:metric.digits, format:metric.binary ? p=>binaryText(metric.binary,p.v) : null }],
      yMin: metric.binary ? 0 : undefined, yMax: metric.binary ? 1 : undefined, minSpan: metric.key === "co2" ? 40 : metric.key === "temperature" ? 0.6 : 2,
      tickFormat: metric.binary ? v=>v===1 || v===0 ? binaryText(metric.binary,v) : "" : null,
    });
  }
  body.querySelectorAll("[data-range]").forEach((button) => button.addEventListener("click", () => {
    const [key, hours] = RANGES.find(([k]) => k === button.dataset.range);
    range = { key, hours };
    provider().requestSensorHistory(device.id, hours);
    render();
  }));
  const input = body.querySelector(".tw-custom-hours input");
  input.addEventListener("change", () => {
    range = { key: "custom", hours: Math.max(1, Math.min(720, Math.round(Number(input.value)) || 6)) };
    provider().requestSensorHistory(device.id, range.hours);
    render();
  });
  bindNotes(body, device.id);
  body.querySelector('[data-action="qr"]').addEventListener("click", (event) => showQr(event.currentTarget, { title: pick(device.name), url: shareUrl(`#sensor=${device.id}`), printable: true }));
  body.querySelector('[data-action="fault"]')?.addEventListener("click", () => {
    const faults = data().faults;
    if (faults.has(device.id)) faults.delete(device.id); else faults.add(device.id);
    emit("data", { kind: "fault", deviceId: device.id });
  });
}

export function initSensorSheet() {
  document.getElementById("sheet-close").addEventListener("click", () => select(null));
  // The reverse transition can originate in the CO₂ capsule or an alarm.
  // Do not keep a current sensor report open over the replay timeline.
  on("replay", event => {
    if (event?.kind !== "start") return;
    if (ui.selection?.kind === "sensor") select(null);
    if (ui.view === "devices") setView("home");
  });
  on("data", (event) => {
    if (!current || sheet().hidden) return;
    if (document.activeElement?.closest?.("#sheet-body input") && event?.kind==="telemetry") return;
    if (["sensor-history", "connection", "fault", "dataset", "sensor-health", "calibration", "notes", "control", "device-health"].includes(event?.kind) || (event?.kind === "telemetry" && (event.deviceId === current.id || event.demo))) render();
  });
  on("scene-ready",async()=>{
    const choice = current;
    if (choice?.kind !== "sensor") return;
    const item = sceneState.deviceItems.get(choice.id);
    if (!item) return;
    selectOutline(item);
    void focusDevice(choice.id);
    const extra = await detailsFor(item);
    if (current === choice) { details=extra; render(); }
  });
  on("settings", () => { if (current) render(); });
}

export const currentSelection = () => current;
export { formatNumber };

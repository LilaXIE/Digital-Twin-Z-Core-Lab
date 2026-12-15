// Sensor detail (section 10): grows out of the marker, the camera flies to the device and the
// device gets a soft outline. Readings, history with ranges, trends, BIM properties, and the
// fault simulation (demo mode only).
import { t, pick, ago, dateTime, formatNumber } from "../i18n.js";
import { ui, settings, select, setView, on, emit } from "../state.js";
import { data, provider } from "../data/store.js";
import { deviceById, metricDescriptor } from "../data/devices.js";
import { SITE } from "../config/site.js";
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
import { sensorWindow } from "../data/sensor-window.js";
import { sensorEvidence } from "../data/sensor-evidence.js";

const sheet = () => document.getElementById("sensor-sheet");
const RANGES = [["1h", 1], ["12h", 12], ["24h", 24]];
let preferredRange = { key: "1h", hours: 1 };
let range = preferredRange;
let inspector = null;
let loadingInspector = null;
let inspection = {};
let awaitingConnection = false;
let revealChecks = false;
let refreshTimer;
let rendered;
const L = (zh, tw, en) => pick({zh, "zh-Hant":tw, en});
let details = null;
let current = null;
let chartMetric = null;

// Load the evidence UI and its stylesheet on first inspection only.
// Keep the chart and last measurements available if the chunk is offline.
function loadInspector() {
  if (inspector || loadingInspector || data().kind !== "live") return;
  loadingInspector = import("./sensor-evidence.js").then(view => { inspector = view; })
    .catch(() => { /* The inline retry keeps unrelated readings usable. */ })
    .finally(() => {
      loadingInspector = null;
      if (current?.kind === "sensor" && data().kind === "live") refresh();
    });
}

function requestHistory() {
  const source = provider();
  awaitingConnection = data().kind === "live" && source.isOpen?.() === false;
  if (!awaitingConnection) source.requestSensorHistory(current.id, range.hours);
}

const channelAlias = new Map([["temp","temperature"], ["rh","humidity"], ["watts","activePower"], ["noise","noiseLaeq"]]);
function period(hours) {
  return { key: RANGES.find(([, n]) => n === hours)?.[0] || "custom", hours };
}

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
  clearInterval(refreshTimer);
  if (!selection || (selection.kind === "sensor" && !deviceById(selection.id))) {
    await closeSheet();
    return;
  }
  if (selection?.id !== current?.id || selection?.metric) chartMetric = channelAlias.get(selection?.metric) || selection?.metric || null;
  revealChecks = Boolean(selection?.evidence);
  inspection = { open: revealChecks };
  awaitingConnection = false;
  current = selection;
  details = null;
  document.getElementById("sheet-body").scrollTop = 0;
  if (selection.kind === "sensor") {
    range = revealChecks ? period([1,12,24].includes(selection.hours) ? selection.hours : 24) : preferredRange;
    loadInspector();
    requestHistory();
    // Keep the age of an individual field honest even during radio silence.
    refreshTimer = window.setInterval(() => {
      if (current?.kind === "sensor" && !document.hidden && !sheet().hidden && data().kind === "live") refresh();
    }, 60000);
  }
  render();
  if (wasHidden) growFrom(element, originFor(selection), { duration: 450 });
  if (selection.kind === "sensor") {
    const item = sceneState.deviceItems.get(selection.id);
    selectOutline(item || null);
    void focusDevice(selection.id);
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
  if (current === selection) refresh();
}

export async function closeSheet() {
  clearInterval(refreshTimer);
  const element = sheet();
  selectOutline(null);
  const origin = originFor(current);
  current = null;
  rendered = null;
  await shrinkTo(element, origin);
}

function header(title) { document.getElementById("sheet-title").textContent = title; }

function bimSection() {
  if (!details) return "";
  return `<details class="tw-collapse" data-info="bim" ${settings.internal ? "open" : ""}><summary>${escapeHtml(t("bim"))}</summary><div><dl class="tw-props">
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
  return `<details class="tw-collapse" data-info="asset"><summary>${escapeHtml(t("assetTitle"))}</summary><div><dl class="tw-props">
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
    const selection = current;
    const text = form.text.value.trim();
    if (!text) return;
    if (!controlUnlocked() && !(await unlockControl())) return;
    const view = { position: camera.position.toArray(), target: getControls().target.toArray() };
    const result = await provider().writeRequest({ type: "note-add", target, text, camera: view });
    const active = body.querySelector(".tw-note-form textarea");
    if (result?.ok && selection === current && active?.value.trim() === text) active.value = "";
  });
  body.querySelectorAll("[data-note-delete]").forEach((button) => button.addEventListener("click", () => void provider().writeRequest({ type: "note-delete", id: button.dataset.noteDelete })));
  body.querySelectorAll("[data-note-view]").forEach((button) => button.addEventListener("click", () => {
    const note = data().notes.find((item) => item.id === button.dataset.noteView);
    if (note?.camera) void flyTo({ x: note.camera.position[0], y: note.camera.position[1], z: note.camera.position[2] }, { x: note.camera.target[0], y: note.camera.target[1], z: note.camera.target[2] }, 900);
  }));
}

function inspectChannel(device, metric, metrics, state, snapshot) {
  const dataset = data();
  if (dataset.kind !== "live") return null;
  const peers = ["co2", "temperature", "humidity"].includes(metric.key)
    ? SITE.envSensors.map(id => ({
      id, snapshot: dataset.snapshots.get(id), online: deviceState(id).online, health: sensorHealth(id),
      unit: deviceById(id)?.metrics.find(m => m.key === metric.key)?.unit,
    })) : [];
  return sensorEvidence({
    deviceId: device.id, key: metric.key, hours: range.hours,
    history: awaitingConnection ? null : dataset.sensorHistory, snapshot,
    online: state.online, health: sensorHealth(device.id), calibration: dataset.calibration,
    intervalMinutes: dataset.deviceHealth?.devices?.[device.id]?.intervalMinutes,
    units: Object.fromEntries(metrics.map(m => [m.key, m.unit])), peers,
  });
}

function inspectionMarkup(report, metric) {
  if (!report) return "";
  if (inspector) return inspector.evidencePanel(report, metric, inspection);
  if (loadingInspector) return '<div class="tw-skeleton" style="height:2.5rem;margin-top:.7rem"></div>';
  return `<button type="button" class="tw-button tw-button-small" data-check-retry>
    ${L("重新加载测点核查", "重新載入測點核查", "Reload probe checks")}</button>`;
}

// Optional telemetry and chart redraws must not erase a draft or an in-flight
// manual range entry. A device, member or data-source switch always wins.
const sameContext = () => rendered?.selection === current && rendered.source === data() && rendered.member === data().member;
function redrawAfterInput() { requestAnimationFrame(refresh); }
function refresh() {
  if (!current) return;
  const field = document.activeElement?.closest?.("#sheet-body input, #sheet-body textarea");
  if (field && sameContext()) {
    field.addEventListener("blur", redrawAfterInput, { once: true });
    return;
  }
  render();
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
  if (device.model === "AM308" && data().kind === "live") {
    // A direct check can open before the first PM uplink populates the registry.
    for (const key of ["pm25", "pm10"]) {
      if (!metrics.some(m => m.key === key)) metrics.push(metricDescriptor(key));
    }
  }
  const readings = metrics.map((metric) => ({ metric, reading: sensorReading(device.id, metric.key) })).filter(({ reading }) => reading.value !== null || settings.internal);
  // Pin an explicit metric, even if the response contains no valid values for it.
  const has = key => metrics.some(m => m.key === key);
  const particle = has("pm25") && metricStatus("pm25", snapshot?.values?.pm25)?.level === "poor";
  const preferred = ui.view === "environment" && has(ui.focusMetric) ? ui.focusMetric : particle ? "pm25" : null;
  const metric = metrics.find(m => m.key === (chartMetric || preferred)) || metrics[0];
  if (!metric) return;
  if (inspection.open) chartMetric = metric.key;
  const report = inspectChannel(device, metric, metrics, state, snapshot);
  const history = report?.history;
  const loading = history?.status === "loading";
  const error = history?.status === "failed" || history?.status === "unavailable";
  const end = history?.end ?? Date.now();
  const start = end - range.hours * 3600000;
  // A busy or offline bridge never silently falls back to the live buffer.
  const points = report ? history.field?.rows.map(({t, v}) => ({t, v})) || []
    : sensorWindow(snapshot?.trends, metric.key, start, end);
  const count = points.filter(p => Number.isFinite(p.v)).length;
  const caption = awaitingConnection ? L("等待数据连接", "等候數據連線", "Waiting for data connection")
    : loading ? t("loading") : error ? t("historyFailed")
    : t("readingsInRange", { range: range.hours + "h", count });
  const asOf = history?.status === "ready"
    ? " · " + L("窗口末值 · 查询于 ", "視窗末值 · 查詢於 ", "Last per window · retrieved ") + dateTime(end) + " HKT" : "";
  const fieldChanged = inspection.key !== metric.key;
  if (fieldChanged) inspection = { open: inspection.open, key: metric.key };
  const preserve = sameContext();
  const oldFocus = preserve && body.contains(document.activeElement) ? document.activeElement : null;
  const draft = preserve ? body.querySelector(".tw-note-form textarea")?.value : "";
  const expanded = preserve ? [...body.querySelectorAll("details[data-info][open]")].map(el => el.dataset.info) : [];
  rendered = { selection: current, source: data(), member: data().member };
  const focusedCheck = oldFocus?.closest?.("#sheet-body [data-check]")?.dataset.check;
  const focusedAction = oldFocus?.dataset?.evidenceAction;
  body.innerHTML = `
    ${locationMap(device.id)}
    <div class="tw-sheet-status">
      <span class="tw-pill" data-level="${state.level}"><span class="tw-dot" data-level="${state.level}"></span>${escapeHtml(statusText)}</span>
      <span>${escapeHtml(snapshot?.updatedAt > Date.now() + 60000 ? L("时间戳超前", "時間戳超前", "Future timestamp")
        : snapshot?.updatedAt ? t("lastRecord", { ago: ago(snapshot.updatedAt) }) : t("noRecord"))}</span>
      <button type="button" class="tw-button tw-button-small" data-action="qr">${icon("ph-qr-code")}<span>${escapeHtml(t("qrCode"))}</span></button>
    </div>
    ${!state.online && snapshot?.updatedAt && readings.length ? `<p class="tw-caption tw-cached-note">${icon("ph-clock-counter-clockwise")}${escapeHtml(t("offlineLastKnown", { ago: ago(snapshot.updatedAt) }))}</p>` : ""}
    ${readings.length ? `<div class="tw-metric-grid">${readings.map(({ metric, reading }) => `
      <div class="tw-metric${reading.stale || !state.online ? " is-stale" : ""}"><span>${icon(metric.icon)}${metric.glossary ? term(metric.glossary, metricLabel(metric)) : escapeHtml(metricLabel(metric))}</span>
      <strong>${reading.value !== null ? valueHtml(metric, reading.value) : `<span class="tw-unit">${escapeHtml(t("notConnected"))}</span>`}</strong></div>`).join("")}</div>` : ""}
    <section class="tw-section" data-inspector>
      ${ui.view === "diagnostics" && report ? `<p class="tw-caption">${L(
        "以下为设备最近上报及独立查询的历史。诊断时刻保留在原面板。",
        "以下為裝置最近上報及獨立查詢的歷史。診斷時刻保留在原面板。",
        "Latest packet and separate device history. The diagnostic time stays in the original panel.",
      )}</p>` : ""}
      <h3 class="tw-history-head">${escapeHtml(t("history"))}
        ${metrics.length>1?`<select aria-label="${escapeHtml(t("metricSwitch"))}" data-field>
          ${metrics.map(m=>`<option value="${escapeHtml(m.key)}" ${metric===m?"selected":""}>${escapeHtml(metricLabel(m))}</option>`).join("")}
        </select>`:""}
      </h3>
      <div class="tw-ranges"><div class="tw-seg">${RANGES.map(([key]) => `<button type="button" data-range="${key}" aria-pressed="${range.key === key}">${key}</button>`).join("")}</div>
        <label class="tw-custom-hours"><span>${escapeHtml(t("custom"))}</span><input type="number" min="1" max="720" step="1" inputmode="numeric" value="${range.key === "custom" ? range.hours : ""}" placeholder="…" aria-label="${escapeHtml(t("custom"))}"><span>${escapeHtml(t("hours"))}</span></label></div>
      <p class="tw-caption" role="status">${escapeHtml(caption + asOf)}</p>
      ${error && !awaitingConnection ? `<button type="button" class="tw-button tw-button-small" data-range-retry>
        ${L("重试历史查询", "重試歷史查詢", "Retry history")}</button>` : ""}
      ${inspectionMarkup(report, metric)}
      ${count ? '<div class="tw-chart tw-sheet-trend" data-device-chart></div>'
        : loading ? '<div class="tw-skeleton" style="height:120px;margin-top:12px"></div>'
        : error ? "" : `<div class="tw-empty">${icon("ph-chart-line")}<span>${escapeHtml(t("noRecords"))}</span></div>`}
    </section>
    ${notesSection(device.id)}
    ${assetSection(device)}
    ${bimSection()}
    ${settings.demo ? `<button type="button" class="tw-button ${data().faults?.has(device.id) ? "" : "tw-button-danger"}" data-action="fault" style="margin-top:14px;width:100%">${icon("ph-warning")}${escapeHtml(t(data().faults?.has(device.id) ? "restoreNormal" : "simulateFault"))}</button>` : ""}`;
  for (const key of expanded) body.querySelector(`[data-info="${key}"]`)?.setAttribute("open", "");
  const note = body.querySelector(".tw-note-form textarea");
  if (note && draft) note.value = draft;
  if (oldFocus?.hasAttribute("data-field")) body.querySelector("[data-field]")?.focus({ preventScroll: true });
  if (oldFocus?.dataset.range) body.querySelector(`[data-range="${oldFocus.dataset.range}"]`)?.focus({ preventScroll: true });
  const card = body.querySelector(".tw-evidence");
  if (card) {
    inspector.bindEvidence(card, report, metric, inspection);
    if (revealChecks && !sheet().hidden) {
      revealChecks = false;
      body.querySelector("[data-inspector]").scrollIntoView({ block: "start", behavior: "instant" });
      card.querySelector("summary").focus({ preventScroll: true });
    } else if (oldFocus?.hasAttribute("aria-current") && focusedCheck === "samples") {
      card.querySelector('tr[aria-current="true"]')?.focus({ preventScroll: true });
    } else if (focusedCheck) {
      const focus = focusedAction ? card.querySelector(`[data-evidence-action="${focusedAction}"]`)
        : body.querySelector(`[data-check="${focusedCheck}"] > summary`);
      focus?.focus({ preventScroll: true });
    }
  }
  body.querySelector("[data-range-retry]")?.addEventListener("click", () => { requestHistory(); render(); });
  body.querySelector("[data-check-retry]")?.addEventListener("click", () => { loadInspector(); render(); });
  body.querySelector("[data-field]")?.addEventListener("change",event=>{
    chartMetric=event.target.value;
    render();
    body.querySelector("[data-field]")?.focus({preventScroll:true});
  });
  if (count && metric) {
    lineChart(body.querySelector("[data-device-chart]"), {
      label: metricLabel(metric), unit: metric.unit, xMin: start, xMax: end, rightMargin: 12,
      series: [{ label:metricLabel(metric), color:cssVar("--series-1"), points,
        gapMs:history?.pace?.limitMs ?? Math.max(25*60000, 1.6*Math.ceil(range.hours*3600/600)*1000), step:Boolean(metric.binary),
        area:!metric.binary, digits:metric.digits, format:metric.binary ? p=>binaryText(metric.binary,p.v) : null }],
      yMin: metric.binary ? 0 : undefined, yMax: metric.binary ? 1 : undefined, minSpan: metric.key === "co2" ? 40 : metric.key === "temperature" ? 0.6 : 2,
      tickFormat: metric.binary ? v=>v===1 || v===0 ? binaryText(metric.binary,v) : "" : null,
    });
  }
  body.querySelectorAll("[data-range]").forEach((button) => button.addEventListener("click", () => {
    const [,hours] = RANGES.find(([k]) => k === button.dataset.range);
    if (loading && range.hours === hours) return;
    range = preferredRange = period(hours);
    inspection.page = 0;
    inspection.at = null;
    requestHistory();
    render();
    body.querySelector(`[data-range="${range.key}"]`)?.focus({ preventScroll: true });
  }));
  const input = body.querySelector(".tw-custom-hours input");
  input.addEventListener("change", () => {
    if (!input.value.trim() || !Number.isFinite(Number(input.value))) {
      input.value = range.key === "custom" ? range.hours : "";
      return;
    }
    const hours = Math.min(720, Math.max(1, Math.round(Number(input.value))));
    range = preferredRange = period(hours);
    inspection.page = 0;
    inspection.at = null;
    requestHistory();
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
    if (current.kind === "sensor" && event?.kind === "dataset") {
      inspection = {};
      revealChecks = false;
      loadInspector();
      requestHistory();
    }
    if (awaitingConnection && event?.kind === "connection" && current.kind === "sensor" && provider().isOpen?.()) requestHistory();
    const peer = SITE.envSensors.includes(current.id) && ["co2", "temperature", "humidity"].includes(inspection.key)
      && SITE.envSensors.includes(event?.deviceId);
    if (["sensor-history", "connection", "fault", "dataset", "sensor-health", "calibration", "notes", "control", "device-health"].includes(event?.kind)
      || (event?.kind === "telemetry" && (event.deviceId === current.id || event.demo || peer))) refresh();
  });
  on("scene-ready",async()=>{
    const choice = current;
    if (choice?.kind !== "sensor") return;
    const item = sceneState.deviceItems.get(choice.id);
    if (!item) return;
    selectOutline(item);
    void focusDevice(choice.id);
    const extra = await detailsFor(item);
    if (current === choice) { details=extra; refresh(); }
  });
  document.addEventListener?.("visibilitychange", () => {
    if (!document.hidden && !sheet().hidden && current?.kind === "sensor") refresh();
  });
  on("settings", refresh);
}

export const currentSelection = () => current;
export { formatNumber };

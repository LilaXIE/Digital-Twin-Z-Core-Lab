// Overview cards: two docks of glass cards beside the model (added at the user's request after
// plan v0.4). Left: AI outdoor air (existing card), indoor, outdoor; the air story from what the
// room needs to where the air comes from. Right: alarms and devices, then sockets; what needs
// attention first, then what can be switched. The AHU has no data until the BMS is connected, so it
// lives in the Devices theme instead of a simulated card here.
// On Overview these cards replace the status capsules and the alarm capsule (same data, no repeats).
// Narrow screens keep the capsules; every card also opens its full theme panel.
import { t, pick, formatNumber, clockTime, dateTime, getLang } from "../i18n.js";
import { ui, settings, setView, setFocusMetric, select, on, storage } from "../state.js";
import { data, setAlarmState } from "../data/store.js";
import { lastReadingAt, roomMetric, metricStatus, occupancyInfo, roomSeries, alarms, ALARM_TITLE, ALARM_ICON, healthSummary, socketDevices, socketInfo, totalPowerKw, todaySummary, silenceLimitMs } from "../data/derived.js";
import { PLUG_IDS, latestPlugDemand } from "../data/plug-energy.js";
import { deviceById } from "../data/devices.js";
import { SITE, thresholds } from "../config/site.js";
import { startReplay } from "../data/replay.js";
import { daylightState } from "../scene/daylight.js";
import { miniChart } from "./charts/timeline.js";
import { compassText } from "./format.js";
import { $, escapeHtml, icon, rollNumber } from "./dom.js";
import { controlStatus, confirmSwitch, confirmOpen, pendingSocketIds, renderBulkButtons, socketStateHtml, switchesInteractive } from "./sockets.js";
import { toggleAlarmPopover } from "./alarms.js";
import { feedbackHtml, todayHtml } from "./today.js";
import { statusMark } from "./home-marks.js";

// Each metric has its own icon so small labels are not the only way to tell them apart (section B6).
const INDOOR_STATS = [
  { key: "temperature", unit: "°C", digits: 1, icon: "ph-thermometer-simple" },
  { key: "humidity", unit: "%", digits: 0, icon: "ph-drop" },
  { key: "pm25", unit: "µg/m³", digits: 0, icon: "ph-circles-three" },
  // Six tiles fill the 3 × 2 grid; PM10 (from the 8-in-1 sensor) opens the particle chart.
  { key: "pm10", unit: "µg/m³", digits: 0, icon: "ph-circles-four", chart: "pm25" },
  { key: "noise", unit: "dB(A)", digits: 0, icon: "ph-waveform" },
];
const MAX_ALARMS = 3;

const visible = () => ui.view === "home" && document.documentElement.dataset.tier !== "narrow";
const openButton = (view, label) => `<button type="button" class="tw-icon-button tw-card-open" data-open="${view}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${icon("ph-arrows-out-simple")}</button>`;
const valueHtml = (value, digits, unit) => `<span class="tw-num">${formatNumber(value, digits)}</span>${unit ? `<span class="tw-unit">${escapeHtml(unit)}</span>` : ""}`;
const setHtml = (element, html) => { if (element && element.dataset.html !== html) { element.dataset.html = html; element.innerHTML = html; } };
// Cards are built once per language; numbers and lists update in place.
const needsBuild = (card) => card.dataset.lang !== getLang() && (card.dataset.lang = getLang());

function stat({ key, label, html, level = null, stale = false, title = "", iconName = "" }) {
  return `<button type="button" class="tw-stat${stale ? " is-stale" : ""}" ${key ? `data-metric="${key}"` : 'data-open="environment"'}${title ? ` title="${escapeHtml(title)}"` : ""}>
    <span class="tw-stat-label">${iconName ? icon(iconName) : ""}${escapeHtml(label)}</span>
    <span class="tw-stat-value">${level ? `<i class="tw-dot" data-level="${level}"></i>` : ""}${html}</span></button>`;
}

// Never put a cached measurement in the live number slot. The tooltip keeps
// the last timestamp and value for investigation when its clock is credible.
function unavailable(metric, digits, unit) {
  const at = metric.at;
  if (!Number.isFinite(metric.value) || !Number.isFinite(at) || at <= 0 || at > Date.now() + 60000) {
    return { label: t("noData"), title: t("noData") };
  }
  const label = data().kind === "live" && data().connection.known && !data().connection.connected
    ? t("disconnected") : t("homeExpired");
  return { label, title: `${t("homeLastReading")} · ${formatNumber(metric.value, digits)} ${unit} · ${dateTime(at)} HKT` };
}

function occupancyStat() {
  const occupancy = occupancyInfo();
  if (!occupancy) return "";
  const seats = Number.isFinite(occupancy.seats);
  const label = t(seats ? "homeSeats" : occupancy.measured ? "peopleShort" : "peopleEstimatedShort");
  const title = seats ? t("homeSeatsHint", { n: occupancy.seats, total: occupancy.totalSeats })
    : occupancy.measured ? "" : t("occupancyEstimated");
  return stat({ label, title, iconName: "ph-users-three",
    html: valueHtml(occupancy.count, 0, seats ? `/ ${occupancy.seats}` : "") });
}

// ---- Indoor: CO₂ leads (the metric the AI and the alarms act on), the rest as tiles ----
function renderIndoor() {
  const card = $("#indoor-card");
  if (needsBuild(card)) {
    card.innerHTML = `
      <header class="tw-card-head"><h2 id="indoor-card-title">${icon("ph-house-line")}<span>${escapeHtml(t("indoor"))}</span></h2>${openButton("environment", t("capsuleHint"))}</header>
      <button type="button" class="tw-card-hero" data-metric="co2" data-part="hero">
        <span class="tw-hero-value"><span class="tw-num" data-part="co2"></span><span class="tw-unit">ppm</span><span class="tw-no-reading" hidden>—</span></span>
        <span class="tw-hero-side"><span class="tw-hero-label">CO₂</span><span class="tw-pill" data-part="co2-status"></span></span>
      </button>
      <div class="tw-card-spark tw-chart" data-part="spark"></div>
      <div class="tw-card-caption" data-part="caption-row"><span data-part="caption"></span>
        <button type="button" class="tw-link" data-action="replay">${icon("ph-clock-counter-clockwise")}<span>${escapeHtml(t("replay"))}</span></button></div>
      <div class="tw-card-stats" data-part="stats"></div>
      <p class="tw-card-empty" data-part="empty" hidden>${escapeHtml(t("sNoData"))}</p>`;
    card.querySelector('[data-action="replay"]').addEventListener("click", () => void startReplay());
  }
  const co2 = roomMetric("co2");
  const hasCo2 = Number.isFinite(co2.value);
  const liveValue = hasCo2 && !co2.stale;
  const valueEl = card.querySelector('[data-part="co2"]');
  const hero = card.querySelector('[data-part="hero"]');
  const pill = card.querySelector('[data-part="co2-status"]');
  valueEl.parentElement.classList.toggle("is-stale", !liveValue);
  valueEl.hidden = hero.querySelector(".tw-unit").hidden = !liveValue;
  hero.querySelector(".tw-no-reading").hidden = liveValue;
  if (liveValue) {
    if (ui.replay) valueEl.textContent = formatNumber(co2.value, 0);
    else rollNumber(valueEl, co2.value, { digits: 0 });
    const status = metricStatus("co2", co2.value);
    hero.removeAttribute("title");
    pill.dataset.level = status.level;
    pill.textContent = t(status.word);
  } else {
    const missing = unavailable(co2, 0, "ppm");
    hero.title = missing.title;
    pill.dataset.level = "offline";
    pill.textContent = missing.label;
  }
  const cutoff = (ui.replay ? ui.replay.stop : Date.now()) - 24 * 3600000;
  const points = roomSeries(data().roomHistory, "co2").filter((p) => p.t >= cutoff);
  // The last 24 hours with time and ppm axes; during replay a cursor marks the replayed moment.
  const sparkHost = card.querySelector('[data-part="spark"]');
  sparkHost.hidden = points.length < 2;
  if (!sparkHost.hidden) miniChart(sparkHost, points, { insetAxisLabels: true, label: "CO₂", unit: "ppm", limit: thresholds.co2.goodBelow, cursorT: ui.replay?.t ?? null, xMin: cutoff, xMax: ui.replay ? ui.replay.stop : Date.now(), minSpan: 80 });
  card.querySelector('[data-part="caption"]').textContent = [points.length > 1 ? t("last24h") : "", liveValue && co2.sources ? t("sensorsMedian", { n: co2.sources }) : "", co2.excluded ? t("sensorsExcluded", { n: co2.excluded }) : ""].filter(Boolean).join(" · ");
  card.querySelector('[data-action="replay"]').hidden = Boolean(ui.replay) || points.length < 2;

  const tiles = [];
  const occupancy = occupancyStat();
  let hasSource = hasCo2 || Boolean(occupancy) || points.length > 1;
  for (const spec of INDOOR_STATS) {
    const metric = roomMetric(spec.key);
    hasSource ||= Number.isFinite(metric.value);
    const base = { key: spec.chart || spec.key, label: t(spec.key === "temperature" ? "tempShort" : spec.key), iconName: spec.icon };
    if (metric.stale || !Number.isFinite(metric.value)) {
      const missing = unavailable(metric, spec.digits, spec.unit);
      tiles.push(stat({ ...base, html: escapeHtml(missing.label), stale: true, title: missing.title }));
    } else {
      const status = metricStatus(spec.key, metric.value);
      tiles.push(stat({ ...base, html: valueHtml(metric.value, spec.digits, spec.unit),
        level: status?.level, title: status ? t(status.word) : "" }));
    }
    if (spec.key === "humidity") tiles.push(occupancy || stat({
      label: t("homeSeats"), html: escapeHtml(t("noData")), stale: true, iconName: "ph-users-three",
    }));
  }
  hero.hidden = !hasSource;
  setHtml(card.querySelector('[data-part="stats"]'), hasSource ? tiles.join("") : "");
  card.querySelector('[data-part="empty"]').hidden = hasSource;
}

// ---- Outdoor: HKO King's Park, compared with the room ----
function skyIcon() {
  const daylight = daylightState();
  if (daylight?.dark) return "ph-moon-stars";
  return { skyClear: "ph-sun", skyCloudy: "ph-cloud-sun", skyOvercast: "ph-cloud" }[daylight?.sky] || "ph-cloud-sun";
}

function renderOutdoor() {
  const card = $("#outdoor-card");
  const outdoor = data().outdoor || {};
  const radiation = data().radiation;
  const now = Date.now();
  const observed = Date.parse(outdoor.receivedAt);
  const solarAge = now - Date.parse(radiation?.receivedAt);
  const solar = ui.replay ? ui.replay.solar : solarAge >= 0 && solarAge <= SITE.solarStaleAfterMs ? radiation.value : null;
  // Use the same weather horizon as policy-climate. Solar is a separate stream.
  const weather = data().kind === "demo" || (observed <= now && now - observed <= 90 * 60000);
  const hasTemp = weather && Number.isFinite(outdoor.temperature);
  const hasHumidity = weather && Number.isFinite(outdoor.humidity) && outdoor.humidity >= 0 && outdoor.humidity <= 100;
  const hasWind = weather && Number.isFinite(outdoor.windSpeed) && outdoor.windSpeed >= 0;
  const any = hasTemp || hasHumidity || hasWind || Number.isFinite(solar) || Number.isFinite(observed);
  card.hidden = !any;
  if (!any) return;
  if (needsBuild(card)) {
    card.innerHTML = `
      <header class="tw-card-head"><h2 id="outdoor-card-title"><i class="ph ph-cloud-sun" data-part="sky-icon" aria-hidden="true"></i><span>${escapeHtml(t("outdoor"))}</span></h2>${openButton("environment", t("capsuleHint"))}</header>
      <div class="tw-card-hero is-static" data-part="hero">
        <span class="tw-hero-value"><span class="tw-num" data-part="temp"></span><span class="tw-unit">°C</span></span>
        <span class="tw-hero-side"><span class="tw-hero-label" data-part="sky"></span><small data-part="delta"></small></span>
      </div>
      <div class="tw-card-stats" data-part="stats"></div>
      <p class="tw-card-caption" data-part="source"></p>`;
  }
  card.querySelector('[data-part="sky-icon"]').className = `ph ${skyIcon()}`;
  card.querySelector('[data-part="hero"]').hidden = !hasTemp;
  if (hasTemp) {
    rollNumber(card.querySelector('[data-part="temp"]'), outdoor.temperature, { digits: 1 });
    const daylight = daylightState();
    card.querySelector('[data-part="sky"]').textContent = daylight?.sky && !daylight.dark ? t(daylight.sky) : "";
    const indoor = roomMetric("temperature");
    const delta = indoor.value === null || indoor.stale || ui.replay ? null : outdoor.temperature - indoor.value; // replay has no outdoor history to compare
    card.querySelector('[data-part="delta"]').textContent = delta === null ? "" : Math.abs(delta) < 0.5 ? t("sameAsIndoor")
      : t(delta > 0 ? "warmerThanIndoor" : "coolerThanIndoor", { v: formatNumber(Math.abs(delta), 1) });
  }
  const tiles = [];
  if (hasHumidity) tiles.push(stat({ label: t("humidity"), html: valueHtml(outdoor.humidity, 0, "%") }));
  if (hasWind) {
    const hasDir = Number.isFinite(outdoor.windDirection);
    // The arrow points where the wind blows to; the label names where it comes from.
    const arrow = hasDir ? `<i class="ph ph-arrow-up tw-wind-arrow" style="transform:rotate(${outdoor.windDirection + 180}deg)" aria-hidden="true"></i>` : "";
    tiles.push(stat({ label: hasDir ? `${t("wind")} · ${compassText(outdoor.windDirection)}` : t("wind"), html: `${arrow}${valueHtml(outdoor.windSpeed, 1, "m/s")}` }));
  }
  if (Number.isFinite(solar)) tiles.push(stat({ label: t("solarShort"), html: valueHtml(Math.round(solar), 0, "W/m²") }));
  setHtml(card.querySelector('[data-part="stats"]'), tiles.join(""));
  const weatherLabel = weather ? "" : observed <= now ? t("stale") : t("noData");
  const stamp = observed <= now ? (weather ? clockTime(observed) : dateTime(observed)) : "";
  card.querySelector('[data-part="source"]').textContent = [t("outdoorSource"), stamp, weatherLabel].filter(Boolean).join(" · ");
}

// ---- Today: open alarms first, then how the air has been today (section B2) ----
const deviceLabel = (id) => (id === "dataService" ? t("dataService") : id);
function alarmDetail(alarm) {
  if (alarm.detailKey === "raw") return alarm.detailVars.text || "";
  return alarm.detailKey ? t(alarm.detailKey, alarm.detailVars) : "";
}
function alarmMark(alarm) {
  return alarm.type === "pm25-stale" ? statusMark("stale") : icon(ALARM_ICON[alarm.type] || "ph-warning-circle");
}

function renderAlarmCard() {
  const card = $("#alarm-card");
  if (needsBuild(card)) {
    card.innerHTML = `
      <header class="tw-card-head"><h2 id="alarm-card-title">${icon("ph-calendar-check")}<span>${escapeHtml(t("todayTitle"))}</span></h2>
        <button type="button" class="tw-link" data-action="all" aria-haspopup="dialog">${escapeHtml(t("viewAll"))}${icon("ph-caret-right")}</button></header>
      <div data-part="alarms"></div>
      <div class="tw-today" data-part="today"></div>
      <div data-part="feedback"></div>
      <div class="tw-health" data-part="health"></div>`;
    card.querySelector('[data-action="all"]').addEventListener("click", (event) => toggleAlarmPopover(event.currentTarget));
  }
  const pending = !settings.demo && !ui.replay && !lastReadingAt();
  card.querySelector('[data-action="all"]').disabled = pending;
  if (pending) {
    card.classList.remove("has-alarms", "is-critical");
    const link = data().connection;
    const hint = t(!link?.known ? "connecting" : link.connected ? "waitingData" : "disconnected");
    setHtml(card.querySelector('[data-part="alarms"]'), '<p class="tw-caption">' + escapeHtml(hint) + '</p>');
    for (const part of ["health","today","feedback"]) setHtml(card.querySelector('[data-part="' + part + '"]'), "");
    return;
  }
  const current = alarms();
  const active = current.filter((alarm) => alarm.state === "active");
  const checked = current.find((alarm) => alarm.type.startsWith("pm25") && alarm.state === "acknowledged")
    || current.find((alarm) => alarm.state === "acknowledged");
  card.classList.toggle("has-alarms", active.length > 0);
  card.classList.toggle("is-critical", active.some((alarm) => alarm.level === "critical"));
  // Each alarm row holds two sibling buttons (open, acknowledge) rather than a button inside a button.
  const list = active.length
    ? active.slice(0, MAX_ALARMS).map((alarm) => `
      <div class="tw-alarm-row${alarm.level === "critical" ? " is-critical" : ""}" data-condition="${escapeHtml(alarm.type)}">
        <button type="button" class="tw-alarm-open" data-device="${escapeHtml(alarm.deviceId)}">
          ${alarmMark(alarm)}
          <span><strong>${escapeHtml(t(ALARM_TITLE[alarm.type] || alarm.type))}</strong><small>${escapeHtml(deviceLabel(alarm.deviceId))}${alarmDetail(alarm) ? ` · ${escapeHtml(alarmDetail(alarm))}` : ""}</small></span>
        </button>
        <button type="button" class="tw-icon-button tw-ack" data-ack="${escapeHtml(alarm.id)}" aria-label="${escapeHtml(t("acknowledge"))}" title="${escapeHtml(t("acknowledge"))}">${icon("ph-check")}</button>
      </div>`).join("") + (active.length > MAX_ALARMS ? `<button type="button" class="tw-link tw-more" data-action="more">${escapeHtml(t("moreAlarms", { n: active.length - MAX_ALARMS }))}</button>` : "")
    : checked ? `<div class="tw-alarm-row"><button type="button" class="tw-alarm-open" data-device="${escapeHtml(checked.deviceId)}">
      ${alarmMark(checked)}<span><strong>${escapeHtml(t(ALARM_TITLE[checked.type]))}</strong>
      <small>${escapeHtml([t("alarmAcknowledged"), deviceLabel(checked.deviceId), alarmDetail(checked)].filter(Boolean).join(" · "))}</small></span></button></div>`
    : `<div class="tw-card-ok">${statusMark("clear")}<span><strong>${escapeHtml(t("allClear"))}</strong><small>${escapeHtml(t("noOpenAlarms"))}</small></span></div>`;
  setHtml(card.querySelector('[data-part="alarms"]'), list);
  setHtml(card.querySelector('[data-part="today"]'), todayHtml(todaySummary()));
  setHtml(card.querySelector('[data-part="feedback"]'), feedbackHtml());

  const h = healthSummary();
  const total = h.online + h.offline + h.fault;
  const low = h.batteryLow;
  setHtml(card.querySelector('[data-part="health"]'), `
    <div class="tw-health-head"><span>${escapeHtml(t("devicesOnline"))}</span><strong><span class="tw-num">${h.online}</span><span class="tw-unit">/ ${total}</span></strong></div>
    <div class="tw-dist-legend">${h.fault ? `<span><i class="tw-dot" data-level="poor"></i>${escapeHtml(t("fault"))} ${h.fault}</span>` : ""}${h.offline ? `<span><i class="tw-dot" data-level="offline"></i>${escapeHtml(t("offline"))} ${h.offline}</span>` : ""}${low ? `<span class="is-caution">${icon("ph-battery-warning")}${escapeHtml(t("batteryLowCount", { n: low }))}</span>` : ""}</div>
`);
}

// "Show details" brings back the indoor, outdoor and socket cards; the choice is remembered per browser.
const DETAILS_KEY = "zb202-home-details";
function applyDetails(open) {
  document.body.toggleAttribute("data-home-details", open);
  const button = $("#home-details-toggle");
  button.setAttribute("aria-expanded", String(open));
  button.querySelector("span").textContent = t(open ? "hideDetails" : "showDetails");
  button.querySelector("i").className = `ph ${open ? "ph-caret-up" : "ph-caret-down"}`;
}

// ---- Sockets: total power first, then each socket with its own switch ----
// Match the Energy panel's fixed four-meter boundary. A relay can have a
// newer timestamp than its load, so count known relay states independently.
function renderSocketSummary(card, infos) {
  const demo = data().kind === "demo";
  const meters = demo ? infos : infos.filter(({ device }) => PLUG_IDS.includes(device.id));
  const total = demo ? totalPowerKw() : latestPlugDemand(meters.map(({ device, info }) =>
    ({ ...info, maxAgeMs: silenceLimitMs(device) })));
  const totalEl = card.querySelector('[data-part="total"]');
  totalEl.textContent = total?.value == null ? "—" : formatNumber(total.value, demo ? 2 : 3);
  totalEl.parentElement.classList.toggle("is-stale", total?.value == null || Boolean(total.stale));
  const n = demo ? infos.length : PLUG_IDS.length;
  const on = meters.filter(({ info }) => info.on === true).length;
  const unknown = n - meters.filter(({ info }) => typeof info.on === "boolean").length;
  card.querySelector('[data-part="count"]').textContent = unknown ? pick({
    zh: `${on} 开启 · ${unknown} 未知`, "zh-Hant": `${on} 開啟 · ${unknown} 未知`, en: `${on} on · ${unknown} unknown`,
  }) : t("socketsOnCount", { on, n });
  const note = card.querySelector('[data-part="missing"]');
  note.hidden = !total?.missing?.length;
  note.textContent = note.hidden ? "" : pick({
    zh: "功率缺测或过期", "zh-Hant": "功率缺測或過期", en: "Missing or stale power",
  }) + " · " + total.missing.join(", ");
}

export function renderSocketCard() {
  const card = $("#socket-card");
  if (needsBuild(card)) {
    card.innerHTML = `
      <header class="tw-card-head"><h2 id="socket-card-title">${icon("ph-plug")}<span>${escapeHtml(t("sockets"))}</span></h2>
        <span class="tw-card-head-actions">${openButton("energy", t("openEnergy"))}</span></header>
      <div class="tw-card-hero is-static" data-part="hero">
        <span class="tw-hero-value"><span class="tw-num" data-part="total"></span><span class="tw-unit">kW</span></span>
        <span class="tw-hero-side"><span class="tw-hero-label">${escapeHtml(t("totalPowerShort"))}</span><small data-part="count"></small></span>
      </div>
      <p class="tw-caption" data-part="missing" hidden></p>
      <div class="tw-socket-grid" data-part="sockets"></div>
      <div class="tw-bulk" data-part="bulk"></div>
      <p class="tw-card-caption" data-part="status" aria-live="polite"></p>`;
  }
  if (confirmOpen()) return; // do not redraw under an open confirmation
  const infos = socketInfos();
  card.hidden = !infos.length;
  if (!infos.length) return;
  renderSocketSummary(card, infos);
  const interactive = switchesInteractive();
  const pending = pendingSocketIds();
  const host = card.querySelector('[data-part="sockets"]');
  host.innerHTML = infos.map(({ device, info }) => `
    <div class="tw-socket-tile${info.on === false ? " is-off" : ""}${info.stale ? " is-stale" : ""}" data-socket="${device.id}">
      <span class="tw-socket-name">${escapeHtml(device.id)}</span>
      <span class="tw-socket-power">${info.power !== null ? valueHtml(info.power, info.power >= 100 ? 0 : 1, "W") : "—"}</span>
      ${interactive ? `<label class="tw-switch${pending.has(device.id) ? " is-pending" : ""}"><input type="checkbox" role="switch" ${info.on ? "checked" : ""} ${pending.has(device.id) || info.on === null ? "disabled" : ""} aria-label="${escapeHtml(device.id)}"><span></span></label>` : socketStateHtml(info)}
    </div>`).join("");
  host.querySelectorAll("input").forEach((input) => input.addEventListener("click", (event) => {
    event.preventDefault(); // the state changes only after confirmation and the device's own report
    const id = input.closest("[data-socket]").dataset.socket;
    confirmSwitch(input.closest(".tw-switch"), [id], input.checked, t(input.checked ? "confirmOn" : "confirmOff", { id }), { status: card.querySelector('[data-part="status"]'), onClose: renderSocketCard });
  }));
  renderBulkButtons(card.querySelector('[data-part="bulk"]'), infos, { status: card.querySelector('[data-part="status"]'), onClose: renderSocketCard });
  controlStatus(card.querySelector('[data-part="status"]'));
}

const socketInfos = () => socketDevices().map((device) => ({ device, info: socketInfo(device.id) })).filter(({ info }) => info.hasData || settings.internal);

export function renderHomeDock() {
  document.body.toggleAttribute("data-replay", Boolean(ui.replay));
  if ($("#home-details-toggle")) applyDetails(document.body.hasAttribute("data-home-details")); // relabels after a language change
  if (!visible()) return;
  renderIndoor();
  renderOutdoor();
  if (ui.replay) return; // live-only cards are hidden during replay
  renderAlarmCard();
  renderSocketCard();
}

// The docks start just below the identity card and the top-right actions, whatever their height.
function trackTops() {
  const root = document.documentElement;
  const center = $(".tw-center");
  const roomTools = $(".tw-room-tools");
  const identity = $("#identity");
  const actions = $(".tw-actions");
  const update = () => {
    // Measure once before changing any layout properties. ResizeObserver
    // picks up actual changes to a measured element in the next delivery.
    const bounds = [
      ["--summary-bottom", Math.ceil(center.getBoundingClientRect().bottom + 8)],
      ["--dock-left-top", Math.round(identity.getBoundingClientRect().bottom + 12)],
      ["--dock-right-top", Math.round(actions.getBoundingClientRect().bottom + 12)],
    ];
    for (const [key, size] of bounds) {
      const value = size + "px";
      if (root.style.getPropertyValue(key) !== value) root.style.setProperty(key, value);
    }
  };
  const observer = new ResizeObserver(update);
  for (const item of [center,roomTools,identity,actions]) observer.observe(item);
  window.addEventListener("resize", update);
  update();
}

// A hidden scrollbar needs a cue: fade the bottom edge while more cards are below.
function trackOverflow(dock) {
  const update = () => dock.classList.toggle("is-overflowing", dock.scrollTop + dock.clientHeight < dock.scrollHeight - 4);
  dock.addEventListener("scroll", update, { passive: true });
  const observer = new ResizeObserver(update);
  observer.observe(dock);
  for (const child of dock.children) observer.observe(child);
}

export function initHomeDock() {
  trackTops();
  const leftDock = $("#dock-left");
  const fitLeftDock = () => {
    const top = leftDock.getBoundingClientRect().top;
    const available = window.innerHeight - top - 12;
    if (available > 0 && leftDock.offsetHeight) leftDock.style.setProperty("--overview-fit", Math.min(1, available / leftDock.offsetHeight));
  };
  const fitObserver = new ResizeObserver(fitLeftDock);
  fitObserver.observe(leftDock);
  fitObserver.observe($("#identity"));
  window.addEventListener("resize", fitLeftDock);
  fitLeftDock();
  trackOverflow($("#dock-right"));
  for (const dock of [$("#dock-left"), $("#dock-right")]) {
    dock.addEventListener("click", (event) => {
      const metric = event.target.closest("[data-metric]");
      const open = event.target.closest("[data-open]");
      if (metric) { setFocusMetric(metric.dataset.metric); setView("environment"); return; }
      if (open) { setView(open.dataset.open); return; }
      const ack = event.target.closest("[data-ack]");
      if (ack) { event.stopPropagation(); setAlarmState(ack.dataset.ack, "acknowledged"); return; }
      if (event.target.closest('[data-action="more"]')) { toggleAlarmPopover(event.target.closest('[data-action="more"]')); return; }
      const replayAt = event.target.closest("[data-replay-at]");
      if (replayAt) { void startReplay({ at: Number(replayAt.dataset.replayAt) }); return; }
      const row = event.target.closest(".tw-alarm-open");
      if (row && deviceById(row.dataset.device)) { setView("devices"); select({ kind: "sensor", id: row.dataset.device }); }
    });
  }
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.id = "home-details-toggle";
  toggle.className = "tw-details-toggle glass-thin";
  toggle.innerHTML = '<i class="ph ph-caret-down" aria-hidden="true"></i><span></span>';
  $(".tw-room-tools").append(toggle);
  toggle.addEventListener("click", () => {
    const open = !document.body.hasAttribute("data-home-details");
    storage.set(DETAILS_KEY, open ? "1" : "");
    applyDetails(open);
    renderHomeDock();
  });
  applyDetails(storage.get(DETAILS_KEY) === "1");
  let scheduled = false;
  on("data", () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled=false; renderHomeDock(); });
  });
  on("replay", renderHomeDock);
  on("replay-tick", () => { if (visible()) { renderIndoor(); renderOutdoor(); } });
  on("view", renderHomeDock);
  on("settings", renderHomeDock);
  // "x minutes ago" and working-hours changes.
  window.setInterval(() => { if (visible() && !ui.replay && !document.hidden) renderAlarmCard(); }, 3000);
  renderHomeDock();
}

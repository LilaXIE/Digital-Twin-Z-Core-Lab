// ZB202 digital twin: start-up and wiring.
import "./ui/choice.js";
import { t, pick, setLang, getLang, htmlLang, formatNumber } from "./i18n.js";
import { settings, ui, on, emit, setView, select, readHash, resolvedTheme, updateSetting, coarsePointer, reducedMotion, queryParams } from "./state.js";
import { registerProviders, setDemo, data, provider } from "./data/store.js";
import { connect, bridgeApi } from "./data/bridge.js";
import { demoFactory, activeDemo, previewTime } from "./data/demo.js";
import { registry, deviceById } from "./data/devices.js";
import { deviceState, metricStatus, roomMetric, occupancyInfo, seatOccupancy, socketInfo } from "./data/derived.js";
import { SITE } from "./config/site.js";
import { stopReplay, clearReplayCache } from "./data/replay.js";
import { initScene, runIntro, sceneState, flyToView, offPreset, themeLayers, warmFragments } from "./scene/index.js";
import { getControls, requestRender, prepareRenderer } from "./scene/viewer.js";
import { applyDaylight } from "./scene/daylight.js";
import { currentBackdrop } from "./scene/sky.js";
import { updateMarker, updateSeat, flashMarker, revealMarkers, setDisplayMode, refreshOcclusion } from "./scene/markers.js";
import { initHomeDock, renderHomeDock } from "./ui/home-dock.js";
import { captureSnapshot } from "./scene/snapshot.js";
import { initShell, renderShell } from "./ui/shell.js";
import { initPanel, showTheme, relabelTheme, markerReadout } from "./ui/panel.js";
import { initSensorSheet, openSelection } from "./ui/sensor-sheet.js";
import { initAiCard } from "./ui/ai-card.js";
import { presentation } from "./scene/intro.js";
import { shared } from "./scene/materials.js";
import { jumpToView } from "./scene/camera-presets.js";
import { initAlarms } from "./ui/alarms.js";
import { initSettings } from "./ui/settings.js";
import { initKiosk } from "./ui/kiosk.js";
import { initReplayBar } from "./ui/replay-bar.js";
import { bindButtonTravel } from "./ui/button-travel.js";
import { initPointer } from "./ui/pointer.js";
import { initGlossary } from "./ui/glossary.js";
import { initInternal } from "./ui/internal.js";
import { initMobile, phoneQuery } from "./ui/mobile.js";
import { initFeedback } from "./ui/today.js";
import { initWorkspace } from "./ui/workspace.js";
import { initLegend } from "./ui/marker-legend.js";
import { initViewpoints } from "./ui/viewpoints.js";
import { initMepToggle } from "./ui/mep-toggle.js";
import { initAssistant } from "./ui/assistant.js";
import { mark, reportTimings } from "./perf.js";
import { $, $$, toast, closePopover, popoverOpen } from "./ui/dom.js";

const root = document.documentElement;

// ---- Language, theme, transparency, layout tier ----
// Switches in place. (A page-wide View Transition used to cross-fade this, but snapshotting the 3D
// canvas and the glass layers took 0.6–4 s; without it the new language shows within a frame.)
function applyLanguage(lang) {
  setLang(lang);
  root.lang = htmlLang();
  $$("[data-i18n]").forEach((element) => { element.textContent = t(element.dataset.i18n); });
  $$("[data-i18n-aria]").forEach((element) => element.setAttribute("aria-label", t(element.dataset.i18nAria)));
  $$("[data-i18n-title]").forEach((element) => { element.title = t(element.dataset.i18nTitle); });
  document.title = `ZB202 · ${t("appTitle")}`;
  relabelTheme();
  renderShell();
  renderHomeDock();
}

let lastTheme = null;
function applyTheme(immediate = false) {
  const theme = resolvedTheme();
  root.dataset.theme = theme;
  updateDaylight({ immediate, duration: lastTheme && lastTheme !== theme ? 1200 : 2000 });
  lastTheme = theme;
}

function applyTier() {
  // Large-screen sizing from 1920 px (or 1600 px with ?kiosk=1); smaller screens keep the standard scale.
  const kiosk = window.innerWidth >= 1920 || (settings.kioskTier && window.innerWidth >= 1600);
  root.dataset.tier = kiosk ? "kiosk" : window.innerWidth < 1280 ? "narrow" : "standard";
  root.dataset.touch = String(coarsePointer());
  renderHomeDock();
}

// ---- Daylight: real time, replayed time, or the demo time preview ----
let lastShadowAt = 0;
function updateDaylight({ immediate = false, duration = 2000 } = {}) {
  const dataset = data();
  let timeMs = Date.now();
  const age = timeMs - Date.parse(dataset.radiation?.receivedAt);
  let radiation = age >= 0 && age <= SITE.solarStaleAfterMs ? dataset.radiation.value : null;
  if (ui.replay) { timeMs = ui.replay.t; radiation = ui.replay.solar; }
  else if (activeDemo()?.preview.timeOfDay != null) { timeMs = previewTime(activeDemo().preview.timeOfDay); radiation = activeDemo().preview.solar; }
  applyDaylight({ timeMs, radiation, dark: resolvedTheme() === "dark", immediate, duration, backdropOnly: !sceneState.ready });
}

// ---- Scene bindings: markers, halos, seats, flows follow data, theme and replay ----
const ENV_MODELS = ["AM103", "AM308"];
function updateSceneBindings() {
  if (!sceneState.ready) return;
  for (const device of registry.devices) {
    if (!sceneState.anchors.has(device.id)) continue;
    if (device.model === "VS341") {
      const occupied = seatOccupancy(device.id);
      const seatState = occupied === true ? "occupied" : occupied === false ? "vacant" : "unknown";
      updateSeat(device.id, !["energy", "environment", "diagnostics"].includes(ui.view) && !ui.replay ? seatState : null, { selected: ui.selection?.kind === "sensor" && ui.selection.id === device.id });
      continue;
    }
    // The dot is the device's own state, the same colour as in the device list and the sensor sheet.
    // Readings (CO₂ level and so on) are shown by the label and the floor halo, never by the dot.
    const state = deviceState(device.id);
    const markerStatus = state.key === "readingSuspect" ? "suspect" : state.level;
    let label = null;
    let halo = null;
    let stale = !state.online;
    let powered = false;
    if (ui.view === "diagnostics") {
      // The inspector is a new live query. Do not leave a value from the
      // hidden historical panel floating over the same sensor in that view.
      if (ui.selection) {
        if (ui.selection.id===device.id) label = {text:device.id,unit:""};
      } else {
        label = markerReadout("diagnostics", device.id);
        stale = false;
        halo = label?.level || null;
      }
    } else if (ui.view === "home" && device.id === "AM308-01" && !ui.replay && !settings.demo && !stale) {
      const pm = roomMetric("pm25");
      const level = !pm.stale && pm.value != null && metricStatus("pm25", pm.value)?.level;
      if (pm.sources === 1 && level === "poor") {
        label = { text: "PM2.5 · " + formatNumber(pm.value, 0), unit: "µg/m³", level };
        halo = level;
      }
    } else if (ui.view === "environment" && ENV_MODELS.includes(device.model)) {
      const readout = markerReadout("environment", device.id);
      if (readout) {
        const outdated = readout.stale || !state.online;
        label = { ...readout, level: outdated ? "offline" : readout.suspect ? "caution" : readout.status?.level || null };
        stale = outdated;
        halo = outdated || readout.suspect ? "offline" : readout.status?.level || null;
      }
    } else if (ui.view === "energy" && device.model === "WS523") {
      label = markerReadout("energy", device.id);
      stale = Boolean(label?.stale) || !state.online;
      const info = socketInfo(device.id);
      powered = !stale && info.on === true;
      if (label) label = { ...label, level: powered ? "power" : null };
    }
    const historical = (ui.view === "diagnostics" && !ui.selection) || Boolean(ui.replay);
    // History changes the label and ring, never the meaning of the device core.
    // No live socket-state glow, warning strike-through or seat status in replay.
    if (ui.replay && label) {
      powered = false;
      stale = Boolean(label.stale);
      label = { ...label, suspect:false, level:stale ? "offline" : label.status?.level || "normal" };
      halo = label.level;
    }
    const wanted = ui.view === "diagnostics" || ui.replay ? Boolean(label) :
      ui.view === "energy" ? device.model === "WS523" :
      ui.view === "environment" ? ENV_MODELS.includes(device.model) && Boolean(label) : true;
    updateMarker(device.id, { status:markerStatus, historical,
      wanted, label, halo, stale, powered, selected: ui.selection?.kind === "sensor" && ui.selection.id === device.id });
  }
  requestRender();
}

// ---- Views and selection ----
let analysis;
async function openAnalysis() {
  try {
    const page = await import("./ui/ai-page.js");
    if (!analysis) { analysis = page; analysis.initAiPage(); }
    if (ui.view === "ai") analysis.openAiPage();
  } catch (err) {
    console.warn("AI view unavailable", err);
    if (ui.view === "ai") { setView("home"); toast(t("loadFailed")); }
  }
}
// A device sheet reports the last real (or demo) uplink, not historical
// telemetry. Also invalidate a replay that is still fetching its first frame.
function leaveReplayForDevice() {
  const active = Boolean(ui.replay);
  stopReplay();
  if (active) toast(pick({
    zh: "已退出回放，设备详情显示最近上报的记录。",
    "zh-Hant": "已退出回放，裝置詳情顯示最近上報的紀錄。",
    en: "Replay ended. Devices show their latest reports.",
  }), { icon: "ph-clock-counter-clockwise" });
}
function onView({ view, previous }) {
  document.body.dataset.view = view;
  if (view === "devices") leaveReplayForDevice();
  if (view === "diagnostics") {
    stopReplay();
    if (ui.selection) select(null, { fromHash: true });
  }
  closePopover();
  if (view === "ai") void openAnalysis(); else analysis?.closeAiPage();
  if (ui.selection && previous !== view) select(null, {fromHash:true});
  void showTheme(view, previous);
  sceneState.userMoved = false;
  $("#reset-view").hidden = true;
  updateSceneBindings();
  refreshOcclusion();
}

function onSelect(selection) {
  if (selection?.kind === "sensor") leaveReplayForDevice();
  void openSelection(selection);
  updateSceneBindings();
}

function handleEscape(event) {
  if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
  if (popoverOpen()) return;
  if (ui.selection) { select(null); return; }
  if (ui.view !== "home") setView("home");
}

// ---- Snapshot (section 13.10) ----
async function snapshot() {
  const flash = $("#flash");
  flash.animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: 120, easing: "ease-out" });
  const values = ["co2", "temperature", "humidity"].map((key) => {
    const metric = roomMetric(key);
    if (metric.value === null) return null;
    const status = metricStatus(key, metric.value);
    const css = getComputedStyle(root);
    return { label: t(key), value: formatNumber(metric.value, key === "temperature" ? 1 : 0), unit: { co2: "ppm", temperature: "°C", humidity: "%" }[key],
      status: metric.stale ? t("stale") : t(status.word), color: css.getPropertyValue(`--${metric.stale ? "offline" : status.level}`).trim() };
  }).filter(Boolean);
  const occupancy = occupancyInfo();
  if (occupancy) values.push({ label: t(occupancy.measured ? "occupancy" : "occupancyEstimated"), value: String(occupancy.count), unit: "", status: "", color: getComputedStyle(root).getPropertyValue("--accent").trim() });
  const css = getComputedStyle(root);
  const result = await captureSnapshot({
    room: "ZB202", subtitle: t("appTitle"), theme: t({ home: "tabHome", environment: "tabEnvironment", energy: "tabEnergy", devices: "tabDevices", diagnostics: "tabDiagnostics", ai: "tabAi" }[ui.view]),
    values, demo: settings.demo ? t("badgeDemo") : null, replayLabel: ui.replay ? t("badgeReplay", { time: new Date(ui.replay.t).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short", timeZone: "Asia/Hong_Kong" }) }) : null,
    illustration: document.body.hasAttribute("data-seating") ? pick({zh:"座椅为示意", "zh-Hant":"座椅為示意", en:"Illustrative chairs"}) : null,
    footer: t("snapshotFooter"), timeMs: ui.replay ? ui.replay.t : Date.now(), sky: currentBackdrop(),
    dark: resolvedTheme() === "dark", font: css.getPropertyValue("--font-ui").trim() || "sans-serif",
  });
  // The thumbnail flies into the camera button.
  const thumb = $("#snapshot-thumb");
  const button = $("#snapshot-btn").getBoundingClientRect();
  thumb.src = result.thumbnail;
  thumb.style.width = `${Math.min(320, window.innerWidth * 0.3)}px`;
  thumb.style.left = `${window.innerWidth / 2 - Math.min(320, window.innerWidth * 0.3) / 2}px`;
  thumb.style.top = `${window.innerHeight / 2 - 100}px`;
  thumb.hidden = false;
  const box = thumb.getBoundingClientRect();
  await thumb.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${button.left - box.left}px, ${button.top - box.top}px) scale(0.12)`, opacity: 0.2 }], { duration: 500, easing: "cubic-bezier(0.32, 0.72, 0, 1)" }).finished.catch(() => {});
  thumb.hidden = true;
  toast(t("snapshotSaved"));
}

// ---- Start-up ----
async function boot() {
  // Start downloading the 3D library and models before anything else. Portrait phones show the 2D
  // page and load nothing until the phone is turned sideways (startScene → loadModels warms then).
  if (!phoneQuery.matches) { void prepareRenderer(); warmFragments(); }
  applyTier();
  applyLanguage(settings.lang);
  applyTheme(true);
  root.dataset.transparency = settings.transparency;
  registerProviders({ bridge: bridgeApi, demoFactory });
  if (settings.demo) await setDemo(true);


  initGlossary();
  initShell();
  bindButtonTravel(document, window, reducedMotion);
  initPanel();
  initSensorSheet();
  initAiCard();
  initHomeDock();
  initAlarms();
  initSettings();
  initReplayBar();
  initKiosk();
  initInternal();
  initWorkspace();
  initMobile();
  initFeedback();
  initMepToggle();
  initViewpoints();
  initLegend();
  initAssistant();

  on("setting:lang", (lang) => applyLanguage(lang));
  on("setting:theme", () => applyTheme());
  on("setting:transparency", (value) => { root.dataset.transparency = value; });
  on("setting:demo", async (enabled) => {
    clearReplayCache();
    await setDemo(enabled);
    if (!enabled) connect();
    updateSceneBindings(); updateDaylight(); requestHistory(true);
  });
  on("view", onView);
  on("select", onSelect);
  on("focus-metric", updateSceneBindings);
  on("diagnosis", updateSceneBindings);
  on("replay", () => { updateSceneBindings(); updateDaylight({ duration: 300 }); renderShell(); });
  on("replay-tick", () => {
    updateSceneBindings();
    const now = performance.now();
    if (now - lastShadowAt > 200) { lastShadowAt = now; updateDaylight({ immediate: true }); } // shadows at most every 200 ms
  });
  let firstLive = false, framePending = false;
  on("data", (event) => {
    if (!firstLive && !settings.demo && event?.kind === "telemetry" && !event.demo && roomMetric("co2").value != null) {
      firstLive = true;
      mark("first-live-co2");
    }
    if (event?.kind === "telemetry" && event.changed?.length && !event.demo && !ui.replay && ui.view !== "diagnostics") flashMarker(event.deviceId);
    if (event?.kind === "radiation" || (event?.kind === "telemetry" && event.preview)) updateDaylight();
    if (event?.kind === "socket-open") requestHistory(true);
    // A reconnect replays a burst of retained packets. Consume every packet,
    // but only update 3D labels once per displayed frame.
    if (sceneState.ready && !framePending) {
      framePending = true;
      requestAnimationFrame(() => { framePending = false; updateSceneBindings(); });
    }
  });
  window.addEventListener("keydown", handleEscape);
  window.addEventListener("resize", applyTier);
  $("#reset-view").addEventListener("click", () => { sceneState.userMoved = false; $("#reset-view").hidden = true; void flyToView(ui.view); });
  $("#snapshot-btn").addEventListener("click", async event => {
    const button=event.currentTarget;
    button.disabled=true;
    try { await snapshot(); }
    catch (error) {
      console.warn("Snapshot unavailable", error);
      toast(pick({zh:"截图未能完成，请缩小窗口后重试。","zh-Hant":"截圖未能完成，請縮小視窗後重試。",en:"Could not capture the room. Try a smaller window."}));
    } finally { button.disabled=false; }
  });
  $("#reload-btn").addEventListener("click", () => window.location.reload());

  // A fresh demo tab needs local history immediately and no live connection.
  if (settings.demo) requestHistory(true);
  else { connect(); window.setTimeout(() => requestHistory(), 1500); }
  window.setInterval(() => requestHistory(true), 10 * 60000);
  // A minute of solar movement only needs one 3D frame. CSS eases the sky
  // independently. Replay and fixed demo times already have their own clock.
  const tickSun = () => {
    if (!document.hidden && !ui.replay && activeDemo()?.preview.timeOfDay == null) updateDaylight({ duration: 0 });
  };
  window.setInterval(tickSun, 60000);
  document.addEventListener("visibilitychange", tickSun);

  const initial = readHash();
  if (!presentation) {
    document.body.dataset.phase = "interactive";
    $("#snapshot-btn").disabled = true;
    if (!initial.sensor && initial.view !== "home" && (!phoneQuery.matches || ["diagnostics","ai"].includes(initial.view))) {
      setView(initial.view, { fromHash: true });
    }
    mark("shell-interactive");
  } else if (initial.view === "ai") setView("ai", { fromHash: true });

  // Portrait phones get the 2D page and never download the model; turning sideways loads it.
  if (phoneQuery.matches) {
    if (initial.view === "diagnostics" && ui.view !== "diagnostics") setView("diagnostics", { fromHash: true });
    const later = () => { if (!phoneQuery.matches) { phoneQuery.removeEventListener("change", later); void startScene(); } };
    phoneQuery.addEventListener("change", later);
    return;
  }
  await startScene();
}

async function startScene() {
  mark("scene-start");
  const percent = $("#intro-percent");
  try {
    await initScene({ canvas: $("#twin-canvas"), markerLayer: $("#marker-layer"), onProgress: (value) => { percent.textContent = `${Math.round(value * 100)}%`; $("#intro-bar").style.width = `${Math.round(value * 100)}%`; } });
  } catch (error) {
    console.error("Model loading failed", error);
    $("#intro-error").hidden = false;
    $("#intro-text").textContent = t("loadFailed");
    return;
  }
  percent.textContent = "100%";
  $("#intro-skip").hidden = !presentation;
  $("#snapshot-btn").disabled = false;
  if (!presentation) jumpToView(ui.view);
  themeLayers(ui.view);
  updateDaylight({ immediate: true });
  setDisplayMode("all");
  updateSceneBindings();
  getControls().addEventListener("end", () => {
    if (sceneState.userMoved && offPreset(ui.view)) $("#reset-view").hidden = false;
  });
  initPointer();
  if (presentation) document.body.classList.add("ui-entering");
  await runIntro({
    onMarkers: (immediate) => revealMarkers(immediate),
    onUi: () => {
      document.body.dataset.phase = "ready";
      requestAnimationFrame(() => document.body.classList.remove("ui-entering"));
      $("#intro").hidden = true;
    },
  });
  mark("intro-done");
  reportTimings(settings.internal);
  emit("scene-ready");
  // Optional virtual surface: never delay the interactive room.
  void import("./scene/wall-display.js").then(m=>m.initWallDisplay(sceneState))
    .catch(error=>console.warn("Virtual display unavailable",error));
  if (settings.internal) window.__twin = { sceneState, ui, data, registry, shared, requestRender };
  // Deep links: twin.html#environment, twin.html#sensor=AM103-05 (device.html and overview.html land here too).
  applyRoute();
  themeLayers(ui.view);
  updateSceneBindings();
  refreshOcclusion();
}

function applyRoute() {
  const target=readHash();
  const sensor=target.sensor && deviceById(target.sensor);
  const view=sensor && target.view==="home" ? "devices" : target.view;
  if (view!==ui.view) setView(view,{fromHash:true});
  if (sensor) select({kind:"sensor",id:target.sensor},{fromHash:true});
  else if (ui.selection?.kind==="sensor") select(null,{fromHash:true});
}

let lastHistoryRequest = 0;
function requestHistory(force = false) {
  if (!force && Date.now() - lastHistoryRequest < 60000) return;
  lastHistoryRequest = Date.now();
  if (provider().isOpen()) {
    void provider().requestRoomHistory(24, 20);
    // Each device's real reporting interval decides when it counts as offline (data/derived.js
    // deviceState), so every page needs it, not only the Devices panel.
    provider().requestDeviceHealth?.();
  }
}

window.addEventListener("hashchange", applyRoute);

// launch.js waits for asynchronous initialization as well as module evaluation.
export const startup = boot();
export { updateSetting, queryParams };

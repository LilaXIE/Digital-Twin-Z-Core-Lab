import { visibleViews } from "../data/workspaces.js";
import { homeProjection } from "./policy-store.js";
// The home layer (section 4): identity, up to four status capsules, the one-line status,
// mode badges, the alarm capsule, the language switch, tools and the tab bar.
import { t, ago, clockTime, formatNumber, getLang, pick } from "../i18n.js";
import { ui, settings, setView, setFocusMetric, emit, on, updateSetting, coarsePointer, reducedMotion } from "../state.js";
import { data } from "../data/store.js";
import { roomMetric, metricStatus, occupancyInfo, lastReadingAt, alarms, socketDevices, socketInfo, safetyFacts, recommendationState, roomSeries, healthSummary } from "../data/derived.js";
import { SITE, isWorkingTime, thresholds } from "../config/site.js";
import { roomState, sentenceText } from "./room-state.js";
import { $, $$, escapeHtml, rollNumber, term } from "./dom.js";
import { miniChart } from "./charts/timeline.js";
import { daylightState } from "../scene/daylight.js";
import { startReplay } from "../data/replay.js";
import { renderMobile } from "./mobile.js";

const CAPSULES = [
  { key: "co2", unit: "ppm", digits: 0, glossary: "co2" },
  { key: "temperature", unit: "°", digits: 1 },
  { key: "humidity", unit: "%", digits: 0, glossary: "humidity" },
  { key: "occupancy", unit: "", digits: 0, glossary: "estimated" },
];

function capsuleData(spec) {
  if (spec.key === "occupancy") {
    const info = occupancyInfo();
    if (!info) return null; // no occupancy source: the capsule is not shown at all
    return { value: info.count, label: t(info.measured ? "occupancy" : "occupancyEstimated"), measured: info.measured, at: info.at, stale: false, status: null };
  }
  const metric = roomMetric(spec.key);
  if (metric.value === null) return null;
  return { value: metric.value, label: t(spec.key), at: metric.at, stale: metric.stale, status: metricStatus(spec.key, metric.value) };
}

function renderCapsules() {
  const host = $("#capsules");
  const items = CAPSULES.map((spec) => ({ spec, info: capsuleData(spec) })).filter((item) => item.info);
  const ids = items.map((item) => item.spec.key).join(",");
  if (host.dataset.ids !== ids) {
    host.dataset.ids = ids;
    host.innerHTML = items.map(({ spec }) => `
      <div class="tw-capsule-wrap" role="listitem" data-key="${spec.key}">
        <button type="button" class="tw-capsule glass-thin" data-capsule="${spec.key}" aria-describedby="capsule-detail-${spec.key}">
          ${spec.key === "occupancy" ? '<i class="ph ph-users-three tw-capsule-icon" aria-hidden="true"></i>' : '<span class="tw-dot" aria-hidden="true"></span>'}
          <span class="tw-capsule-value"><span class="tw-num" data-role="value"></span><span class="tw-unit">${spec.unit}</span></span>
          <span class="tw-capsule-label" data-role="label"></span>
        </button>
        <div class="tw-capsule-detail glass-thin">
          <div id="capsule-detail-${spec.key}" role="tooltip" data-role="detail"></div>
          ${spec.key === "co2" ? `<button type="button" class="tw-button tw-button-small" data-action="replay"><i class="ph ph-clock-counter-clockwise" aria-hidden="true"></i><span data-i18n="replay24h">${escapeHtml(t("replay24h"))}</span></button>` : ""}
        </div>
      </div>`).join("");
    for (const wrap of $$(".tw-capsule-wrap", host)) bindCapsule(wrap);
  }
  for (const { spec, info } of items) {
    const wrap = host.querySelector(`[data-key="${spec.key}"]`);
    const button = wrap.querySelector(".tw-capsule");
    const level = info.stale ? "stale" : info.status?.level || "stale";
    const dot = button.querySelector(".tw-dot");
    if (dot) dot.dataset.level = level;
    button.classList.toggle("is-stale", info.stale);
    const valueEl = button.querySelector('[data-role="value"]');
    if (ui.replay) valueEl.textContent = formatNumber(info.value, spec.digits); // replay jumps to each real sample
    else rollNumber(valueEl, info.value, { digits: spec.digits });
    const statusWord = info.stale ? t("stale") : info.status ? t(info.status.word) : "";
    // The word beside the dot is the status; the unit tells the metrics apart (occupancy has its icon).
    button.querySelector('[data-role="label"]').textContent = spec.key === "occupancy" ? (info.measured ? "" : t("estimatedShort")) : statusWord;
    button.setAttribute("aria-label", `${info.label} ${formatNumber(info.value, spec.digits)} ${spec.unit} ${statusWord} · ${t("capsuleHint")}`);
    renderCapsuleDetail(wrap.querySelector('[data-role="detail"]'), spec, info);
    const replayButton = wrap.querySelector('[data-action="replay"]');
    if (replayButton) replayButton.hidden = Boolean(ui.replay);
  }
}

function renderCapsuleDetail(element, spec, info) {
  const history = data().roomHistory;
  const points = spec.key === "occupancy" ? [] : roomSeries(history, spec.key).map((p) => ({ t: p.t, v: p.v }));
  const limit = spec.key === "co2" ? thresholds.co2.goodBelow : null;
  const title = spec.glossary ? term(spec.key === "occupancy" && info.measured ? null : spec.glossary, info.label) : escapeHtml(info.label);
  element.innerHTML = `
    <header><span>${title}</span><span>${points.length ? escapeHtml(t("last24h")) : ""}</span></header>
    ${points.length > 1 ? '<div class="tw-chart tw-capsule-chart" data-part="chart"></div>' : ""}
    <p>${escapeHtml(info.at ? ago(info.at) : "")}</p>`;
  const now = Date.now();
  miniChart(element.querySelector('[data-part="chart"]'), points.filter((p) => p.t >= now - 24 * 3600000), { label: info.label, unit: spec.unit === "°" ? "°C" : spec.unit, limit, digits: spec.digits, xMin: now - 24 * 3600000, xMax: now, minSpan: spec.key === "co2" ? 80 : spec.key === "temperature" ? 1 : 4 });
}

let openDetail = null;
function bindCapsule(wrap) {
  const button = wrap.querySelector(".tw-capsule");
  const open = () => { if (coarsePointer() || document.documentElement.dataset.tier === "narrow") return; openDetail?.classList.remove("is-open"); wrap.classList.add("is-open"); openDetail = wrap; };
  const close = () => { wrap.classList.remove("is-open"); if (openDetail === wrap) openDetail = null; };
  wrap.addEventListener("pointerenter", open);
  wrap.addEventListener("pointerleave", close);
  button.addEventListener("focus", open);
  // Focus may move from the capsule to the replay button inside the detail without closing it.
  wrap.addEventListener("focusout", (event) => { if (!wrap.contains(event.relatedTarget)) close(); });
  wrap.querySelector('[data-action="replay"]')?.addEventListener("click", () => { close(); void startReplay(); });
  button.addEventListener("click", () => {
    close();
    const key = wrap.dataset.key;
    if (key !== "occupancy") setFocusMetric(key);
    setView("environment");
  });
}

function renderSentence() {
  const element = $("#sentence");
  if (ui.replay) { element.textContent = ""; return; }
  const co2 = roomMetric("co2");
  const pm = roomMetric("pm25");
  const history = data().roomHistory;
  let rise = null;
  const series = roomSeries(history, "co2");
  if (series.length > 3 && Date.now() - series.at(-1).t < 30 * 60000) {
    const recent = series.at(-1).v;
    const earlier = series.find((p) => p.t >= series.at(-1).t - 30 * 60000)?.v;
    if (Number.isFinite(earlier)) rise = recent - earlier;
  }
  const { rec, stale, valid } = recommendationState();
  const count = occupancyInfo();
  const result = roomState({
    working: isWorkingTime(),
    // Partial seat coverage cannot establish that the whole room is vacant.
    occupancy: count?.totalSeats && count.seats < count.totalSeats && !count.count ? null : count,
    co2: co2.stale ? null : co2.value,
    co2Rise30: rise,
    sockets: socketDevices().map((device) => socketInfo(device.id)),
    safety: safetyFacts(),
    recommendation: valid && !stale ? rec : null,
  });
  ui.roomState = result;
  // One line answers "is the room OK, what is the AI doing, what has it saved" (section B1).
  if (!lastReadingAt()) {
    element.textContent = t(data().connection?.known ? data().connection.connected ? "waitingData" : "disconnected" : "connecting");
    return;
  }
  if (!pm.stale && pm.sources === 1 && pm.value != null && metricStatus("pm25", pm.value)?.level === "poor") {
    const unit = formatNumber(pm.value,0) + " µg/m³";
    element.textContent = pick({zh:"PM2.5 单点读数偏高 · " + unit + " · 请复核 AM308-01", "zh-Hant":"PM2.5 單點讀數偏高 · " + unit + " · 請覆核 AM308-01", en:"High PM2.5 · " + unit + " · Check AM308-01"});
    return;
  }
  const parts = [sentenceText(result, t, getLang())];
  if (rec && valid && !stale) {
    const row = homeProjection();
    if (rec.ahu?.running === false) parts.push(t("lineAhuOff"));
    else if (row && !row.holds?.length) parts.push(pick({zh:"新风试算", "zh-Hant":"新風試算", en:"Simulated airflow"})+" "+formatNumber(row.first, 1)+" L/s");
    const kwh = rec.energy?.savedTodayKwhElectric;
    if (row && !row.holds?.length && kwh >= 0.01) parts.push(t("lineSaved", { kwh: formatNumber(kwh, kwh < 1 ? 2 : 1), kg: formatNumber(kwh * SITE.carbonKgPerKwh, kwh * SITE.carbonKgPerKwh < 1 ? 2 : 1) }));
  }
  const text = parts.join(" · ");
  if (element.textContent !== text) element.textContent = text;
}

function renderIdentity() {
  const dataset = data();
  const live = $("#live-status");
  const last = lastReadingAt();
  const label = live.querySelector("span");
  live.classList.remove("is-delayed", "is-connecting");
  if (ui.replay) {
    label.textContent = t("badgeReplay", { time: clockTime(ui.replay.t) });
  } else if (!dataset.connection.connected && !last) {
    live.classList.add("is-connecting");
    label.textContent = dataset.connection.known ? t("bridgeDown") : t("connecting");
  } else if (!last) {
    live.classList.add("is-connecting");
    label.textContent = t("waitingData");
  } else if (Date.now() - last > 15 * 60000 || !dataset.connection.connected) {
    live.classList.add("is-delayed");
    label.textContent = t("dataDelayed", { time: clockTime(last) });
  } else {
    label.textContent = `${t(dataset.kind === "demo" ? "badgeDemo" : "live")} · ${t("updatedAgo", { ago: ago(last) })}`;
  }
  live.title = label.textContent;
  if (window.innerWidth<=760 && document.documentElement.hasAttribute("data-bim")) {
    live.setAttribute("aria-label",label.textContent);
    label.textContent = ui.replay ? clockTime(ui.replay.t) : !last ?
      pick({zh:"连接中","zh-Hant":"連接中",en:"Linking"}) :
      live.classList.contains("is-delayed")?t("stale"):t(dataset.kind==="demo"?"badgeDemo":"live");
    if (!dataset.connection.connected && dataset.connection.known && !last) {
      label.textContent = pick({zh:"离线","zh-Hant":"離線",en:"Offline"});
    }
  } else live.removeAttribute("aria-label");
  const outdoor = dataset.outdoor;
  const daylight = daylightState();
  const temperature = Number.isFinite(outdoor?.temperature) ? `${formatNumber(outdoor.temperature, 0)}°` : null;
  const sky = daylight?.sky && !daylight.dark ? t(daylight.sky) : null;
  $("#outdoor-line").textContent = temperature ? (sky ? t("outdoorLineSky", { temp: temperature, sky }) : t("outdoorLine", { temp: temperature })) : "";
  const clock = $("#hk-clock");
  const now = Date.now();
  clock.textContent = `${t("hkTime")} ${clockTime(now)}`;
  clock.dateTime = new Date(now).toISOString();
  const stats = dataset.readingStats;
  const statsLine = $("#stats-line");
  statsLine.hidden = !stats;
  // One count everywhere: the registry's devices (as "devices online n / total"), then how many reported today.
  if (stats) statsLine.textContent = t("statsLine", { total: healthSummary().total, sensors: stats.sensorsReporting, readings: stats.readingsToday.toLocaleString("en-US") });
}

function renderBadges() {
  const host = $("#badges");
  const badges = [];
  if (settings.demo) badges.push(`<span class="tw-badge is-demo"><i class="ph ph-flask" aria-hidden="true"></i>${escapeHtml(t("badgeDemo"))}</span>`);
  if (ui.replay) {
    const time = new Date(ui.replay.t).toLocaleString(getLang() === "en" ? "en-GB" : getLang() === "zh-Hant" ? "zh-HK" : "zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Hong_Kong" });
    badges.push(`<span class="tw-badge is-replay"><i class="ph ph-clock-counter-clockwise" aria-hidden="true"></i>${escapeHtml(t("badgeReplay", { time }))}</span>`);
  }
  const html = badges.join("");
  if (host.innerHTML !== html) host.innerHTML = html;
}

function renderAlarmCapsule() {
  const active = alarms().filter((alarm) => alarm.state === "active");
  const button = $("#alarm-capsule");
  button.classList.toggle("has-alarms", active.length > 0);
  button.classList.toggle("is-critical", active.some((alarm) => alarm.level === "critical"));
  const pending = !settings.demo && !lastReadingAt();
  button.disabled = pending;
  $("#alarm-text").textContent = pending ? t(data().connection?.known ? data().connection.connected ? "waitingData" : "disconnected" : "connecting") : active.length ? t("alarmsCount", { n: active.length }) : t("allClear");
}

// ---- Tab bar with a sliding glass thumb (drag it to another tab on touch or mouse) ----
// The lens travels like a drop of liquid: it stretches along the way and settles with a small
// overshoot (the iOS 26/27 tab bar).
function moveThumb(container, target, thumb) {
  if (!target) return;
  const box = container.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  const x = rect.left - box.left;
  const previous = Number.parseFloat(thumb.dataset.x);
  thumb.style.width = `${rect.width}px`;
  thumb.style.transform = `translateX(${x}px)`;
  thumb.dataset.x = String(x);
  if (!Number.isFinite(previous) || Math.abs(previous - x) < 1 || reducedMotion() || container.classList.contains("is-dragging")) return;
  const stretch = 1 + Math.min(0.32, (Math.abs(x - previous) / Math.max(1, rect.width)) * 0.14);
  const jelly = getComputedStyle(document.documentElement).getPropertyValue("--ease-jelly").trim() || "ease-out";
  thumb.getAnimations().forEach((animation) => animation.cancel());
  thumb.animate([
    { transform: `translateX(${previous}px)`, scale: "1 1", easing: "cubic-bezier(0.35, 0, 0.45, 1)" },
    { transform: `translateX(${previous + (x - previous) * 0.62}px)`, scale: `${stretch} ${1 - (stretch - 1) * 0.45}`, offset: 0.38, easing: jelly },
    { transform: `translateX(${x}px)`, scale: "1 1" },
  ], { duration: 620 });
}

function renderTabs() {
  const tabbar = $("#tabbar");
  const views = visibleViews(settings.role,ui.view,ui.showAllPanels);
  const order = views.join(" ");
  if (tabbar.dataset.order !== order) {
    tabbar.dataset.order = order;
    tabbar.style.setProperty("--tab-count",String(views.length));
    for (const tab of $$(".tw-tab",tabbar)) tab.hidden = !views.includes(tab.dataset.view);
    for (const name of views) tabbar.append(tabbar.querySelector('[data-view="' + name + '"]'));
  }
  for (const tab of $$(".tw-tab", tabbar)) {
    tab.setAttribute("aria-selected", String(tab.dataset.view === ui.view));
    tab.setAttribute("aria-label",tab.querySelector("span").textContent);
    tab.tabIndex = tab.dataset.view === ui.view ? 0 : -1;
  }
  moveThumb(tabbar, tabbar.querySelector(`[data-view="${ui.view}"]`), tabbar.querySelector(".tw-tab-thumb"));
  document.body.dataset.view = ui.view;
}

function bindTabs() {
  const tabbar = $("#tabbar");
  const thumb = tabbar.querySelector(".tw-tab-thumb");
  const tabs = $$(".tw-tab", tabbar);
  tabs.forEach((tab) => tab.addEventListener("click", () => setView(tab.dataset.view)));
  tabbar.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const tabs = $$(".tw-tab:not([hidden])",tabbar);
    const index = tabs.findIndex((tab) => tab.dataset.view === ui.view);
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].focus();
    setView(tabs[next].dataset.view);
  });
  let drag = null;
  tabbar.addEventListener("pointerdown", (event) => {
    if (drag?.moved || event.isPrimary === false || event.button !== 0) return;
    const box = tabbar.getBoundingClientRect();
    drag = { id: event.pointerId, startX: event.clientX, moved: false, box };
  });
  tabbar.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    if (event.buttons === 0) { finish(event); return; }
    if (!drag.moved) {
      if (Math.abs(event.clientX - drag.startX) < 8) return;
      tabbar.setPointerCapture(event.pointerId);
      drag.moved = true;
      tabbar.classList.add("is-dragging");
    }
    const width = thumb.getBoundingClientRect().width;
    const x = Math.max(5, Math.min(drag.box.width - width - 5, event.clientX - drag.box.left - width / 2));
    thumb.style.transition = "none";
    thumb.style.transform = `translateX(${x}px)`;
    thumb.dataset.x = String(x);
  });
  const finish = (event) => {
    if (!drag || (event.type !== "blur" && drag.id !== event.pointerId)) return;
    // Touch can transfer implicit capture from a child tab to the bar mid-drag.
    if (event.type === "lostpointercapture" && event.target !== tabbar) return;
    const moved = drag.moved;
    drag = null;
    tabbar.classList.remove("is-dragging");
    thumb.style.transition = "";
    if (!moved) return;
    // A cancellation has no drop position. Its clientX often defaults to zero.
    if (event.type !== "pointerup") { renderTabs(); return; }
    const nearest = tabs.filter(tab=>!tab.hidden).reduce((best, tab) => {
      const rect = tab.getBoundingClientRect();
      const distance = Math.abs(rect.left + rect.width / 2 - event.clientX);
      return !best || distance < best.distance ? { tab, distance } : best;
    }, null);
    if (nearest) { if (nearest.tab.dataset.view === ui.view) renderTabs(); else setView(nearest.tab.dataset.view); }
    event.preventDefault();
  };
  tabbar.addEventListener("pointerup", finish);
  tabbar.addEventListener("pointercancel", finish);
  tabbar.addEventListener("lostpointercapture", finish);
  window.addEventListener("blur", finish);
  window.addEventListener("resize", renderShell);
}

function renderLang() {
  const host = $("#lang-switch");
  for (const button of $$("button", host)) button.setAttribute("aria-checked", String(button.dataset.lang === getLang()));
  moveThumb(host, host.querySelector(`[data-lang="${getLang()}"]`), host.querySelector(".tw-seg-thumb"));
}

function bindLang() {
  for (const button of $$("#lang-switch button")) button.addEventListener("click", () => updateSetting("lang", button.dataset.lang));
}

let frame = 0;
export function renderShell() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    renderIdentity();
    renderBadges();
    renderCapsules();
    renderSentence();
    renderAlarmCapsule();
    renderTabs();
    renderLang();
    renderMobile(); // the phone page reuses the status line computed above
  });
}

export function initShell() {
  bindTabs();
  bindLang();
  on("data", renderShell);
  on("view", renderShell);
  on("replay", renderShell);
  on("replay-tick", renderShell);
  on("settings", renderShell);
  on("daylight", renderShell);
  window.setInterval(renderShell, 20000); // keeps "x min ago" and the clock current
  renderShell();
}

export { pick, emit };

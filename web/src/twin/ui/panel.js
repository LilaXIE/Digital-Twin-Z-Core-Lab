// Theme panels (section 5): the camera flies to the theme's preset, scene layers switch, and a
// thick-glass panel slides in from the right (a bottom sheet on narrow screens).
import { t, pick } from "../i18n.js";
import { ui, on, setView, emit } from "../state.js";
import * as devices from "./themes/devices.js";
import { flyToView, themeLayers, sceneState } from "../scene/index.js";
import { usePlugView } from "../scene/camera-presets.js";
import { setViewInset } from "../scene/viewer.js";
import { $, growFrom, shrinkTo } from "./dom.js";

// Keep the secondary sheet on the very same edge as its parent, even
// when the general tablet layout would otherwise move it to the bottom.
const diagnosticSide = () => window.matchMedia("(min-width: 900px) and (min-aspect-ratio: 6/5), (min-width: 760px) and (min-aspect-ratio: 3/2)").matches;
const THEMES = {
  environment: () => import("./themes/environment.js"),
  energy: () => import("./themes/energy.js"),
  devices: () => devices,
  diagnostics: () => import("./diagnostic-entry.js"),
};
let generation = 0;
let focusMetric = null;
let focusSnapshot = null;
let casesRequested = false;
export function showWorkOrders() {
  if (mountedView === "diagnostics") {
    window.dispatchEvent(new CustomEvent("zb202:diagnostic-focus",{detail:{openCases:true}}));
    return;
  }
  casesRequested = true;
  setView("diagnostics");
}
export function diagnose(metric,snapshot=null) {
  if (mountedView === "diagnostics") {
    if (snapshot && mounted.followSnapshot?.(snapshot))return;
    window.dispatchEvent(new CustomEvent("zb202:diagnostic-focus", { detail: { metric } }));
  } else {
    focusSnapshot = snapshot;
    focusMetric = metric;
    setView("diagnostics");
  }
}
let mounted = null;
let mountedView = null;

function tabFor(view) { return document.querySelector(`.tw-tab[data-view="${view}"]`); }

export async function showTheme(view, previous) {
  const panel = $("#theme-panel");
  const load = THEMES[view];
  const revision = ++generation;
  if (view !== "diagnostics") { usePlugView(false); focusMetric = null; focusSnapshot=null; casesRequested = false; }
  if (mounted) mounted.unmount();
  mounted = mountedView = null;
  themeLayers(view);
  if (!load) {
    if (!panel.hidden) {
      await shrinkTo(panel, tabFor(previous));
      if (revision !== generation && THEMES[ui.view]) panel.hidden = false;
    }
    if (revision !== generation) return;
    updateViewInset();
    if (sceneState.ready) void flyToView(view, 550);
    return;
  }
  const wasOpen = !panel.hidden;
  const body = $("#panel-body");
  panel.hidden = false;
  panel.classList.remove("is-expanded");
  body.setAttribute("aria-busy", "true");
  const wait = document.createElement("p");
  wait.className = "tw-panel-wait";
  wait.setAttribute("role", "status");
  wait.textContent = pick({ zh:"正在加载…", "zh-Hant":"正在載入…", en:"Loading…" });
  body.replaceChildren(wait);
  const titles = { diagnostics:"diagTitle", environment:"tabEnvironment", energy:"tabEnergy", devices:"tabDevices" };
  $("#panel-title").textContent = t(titles[view]);
  let theme;
  try { theme = await load(); }
  catch (error) {
    if (revision !== generation) return;
    body.removeAttribute("aria-busy");
    console.warn("Panel unavailable", error);
    const notice=document.createElement("p");
    notice.setAttribute("role","alert");
    notice.textContent=pick({zh:"面板未能载入。网络恢复后，或站点已更新时，请重新加载本页。","zh-Hant":"面板未能載入。網絡恢復後，或網站已更新時，請重新載入本頁。",en:"Panel unavailable. Reload if the site has been updated or once your connection is back."});
    const retry=document.createElement("button");
    retry.type="button";
    retry.className="tw-button";
    retry.textContent=pick({zh:"重新加载","zh-Hant":"重新載入",en:"Reload page"});
    retry.addEventListener("click",()=>window.location.reload());
    body.replaceChildren(notice,retry);
    updateViewInset();
    return;
  }
  if (revision !== generation || ui.view !== view) return;
  body.removeAttribute("aria-busy");
  wait.remove();
  mounted = theme;
  mountedView = view;
  $("#panel-title").textContent = t(theme.titleKey);
  body.scrollTop = 0;
  theme.mount(body, { metric:focusMetric, openCases:casesRequested, snapshot:focusSnapshot });
  focusSnapshot=null;
  casesRequested = false;
  focusMetric = null;
  emit("focus-metric");
  if (wasOpen) body.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "ease-out" });
  else growFrom(panel, tabFor(view), { duration: 450, distance: 0.35 });
  updateViewInset();
  if (sceneState.ready && !ui.selection && !sceneState.userMoved) void flyToView(view, 580);
}

// Keep the room clear of whichever panel is open (right side, or bottom sheet on narrow screens).
export function updateViewInset() {
  const aiPage = $("#ai-page");
  const aiCoversRoom = aiPage.classList.contains("is-full") || document.documentElement.dataset.tier === "narrow";
  const sheet=$("#sensor-sheet");
  const inspecting=ui.view==="diagnostics" && !sheet.hidden;
  const open = inspecting ? [sheet] : [$("#theme-panel"), sheet, ...(aiCoversRoom ? [] : [aiPage])].filter((element) => !element.hidden);
  $("#theme-panel").inert = !$("#sensor-sheet").hidden;
  document.body.toggleAttribute("data-sheet", !$("#sensor-sheet").hidden); // the right-hand Overview cards make way
  if (!open.length) { setViewInset({}); return; }
  const narrow = ui.view === "diagnostics" ? !diagnosticSide() : document.documentElement.dataset.tier === "narrow";
  const width = Math.max(...open.map((element) => element.offsetWidth));
  const height = Math.max(...open.map((element) => element.offsetHeight));
  // Plugs are close to the floor. Shift their labels clear of the sheet
  // without losing the orientation the user chose in the 3D scene.
  const plugs = ui.view === "diagnostics" && mounted?.showingPlugs?.() && $("#sensor-sheet").hidden;
  const extra = plugs ? Math.round(innerHeight * .12) : 0;
  const badge=ui.view==="diagnostics" && !inspecting ? document.querySelector(".dg-badge") : null;
  const labelBottom=badge?.offsetHeight ? innerHeight - badge.offsetTop : narrow ? height : 0;
  const surfaceBottom = innerHeight - Math.min(...open.map(el => el.offsetTop));
  setViewInset(narrow ? { bottom: height + extra, labelBottom, surfaceBottom } : { right: width + 16, labelBottom });
  if (ui.view==="ai" && open.includes(aiPage) && sceneState.ready && !sceneState.userMoved && !ui.selection) void flyToView("ai",380);
}

export function refreshTheme() { mounted?.update(); }
export function relabelTheme() {
  if (!mounted) return;
  $("#panel-title").textContent = t(mounted.titleKey);
  mounted.mount($("#panel-body"));
}
export const markerReadout = (view, id) => mountedView === view ? mounted?.markerReadout?.(id) ?? null : null;
export const diagnosticScreen = () => mountedView === "diagnostics" ? mounted?.screenReadout?.() : null;
export const energyTotalReadout = () => mounted?.totalReadout?.() ?? null;

export function initPanel() {
  $("#panel-close").addEventListener("click", () => setView("home"));
  // Narrow screens: drag or tap the grip to raise the sheet to full height.
  for (const sheet of [$("#theme-panel"), $("#sensor-sheet")]) {
    const head = sheet.querySelector(".tw-panel-head");
    let startY = null;
    head.addEventListener("pointerdown", (event) => {
      startY = null;
      if (!event.isPrimary || event.target.closest("button,input,select,a,summary,[role=button]")) return;
      if (document.body.hasAttribute("data-mobile") ||
          (ui.view === "diagnostics" ? diagnosticSide() : document.documentElement.dataset.tier !== "narrow")) return;
      startY = event.clientY;
      head.setPointerCapture?.(event.pointerId);
    });
    head.addEventListener("pointercancel", () => { startY = null; });
    head.addEventListener("pointerup", (event) => {
      if (startY === null) return;
      const dy = event.clientY - startY;
      startY = null;
      if (Math.abs(dy) < 6) sheet.classList.toggle("is-expanded");
      else sheet.classList.toggle("is-expanded", dy < 0);
    });
  }
  let inspectedView = null;
  const sheetWatcher = new MutationObserver(() => {
    updateViewInset();
    if (!$("#sensor-sheet").hidden) { inspectedView=ui.view; return; }
    if (inspectedView === ui.view && !ui.selection && sceneState.ready && !sceneState.userMoved) {
      void flyToView(ui.view,380);
    }
    inspectedView=null;
  });
  for (const sheet of [$("#sensor-sheet"), $("#theme-panel")]) {
    sheet.addEventListener("transitionend",event=>{
      if(event.target===sheet && event.propertyName==="height")updateViewInset();
    });
    sheetWatcher.observe(sheet, { attributes: true, attributeFilter: ["hidden", "class"] });
  }
  let pendingResize;
  window.addEventListener("resize", () => {
    updateViewInset();
    clearTimeout(pendingResize);
    pendingResize = setTimeout(() => {
      if (sceneState.ready && !sceneState.userMoved && !ui.selection) void flyToView(ui.view, 210);
    }, 120);
  });
  on("data", () => refreshTheme());
  on("diagnosis",()=>{
    if (ui.view!=="diagnostics") return;
    updateViewInset();
    const changed=usePlugView(mounted?.showingPlugs?.());
    if (changed && sceneState.ready && !sceneState.userMoved && !ui.selection) void flyToView(ui.view,500);
  });
  let lastTick = 0;
  on("replay-tick", () => {
    // Panels follow the replay at most ~3 times a second (charts are SVG, the scene does the rest).
    const now = performance.now();
    if (now - lastTick < 300 || !(ui.view === "environment" || ui.view === "energy")) return;
    lastTick = now;
    refreshTheme();
  });
  on("replay", () => refreshTheme());
}

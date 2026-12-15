// Standby showcase for the lab display (section 13.7, D5): after 3 idle minutes it cycles
// Overview → Environment → Energy → Devices → AI (≈20 s each), sways the camera gently, plays one
// ripple per round, and stops on the first touch, click or key. Live data throughout; 30 fps cap.
// While it runs, Overview shows the indoor and outdoor cards side by side and the socket card.
import { settings, ui, setView, on, reducedMotion, queryParams } from "../state.js";
import { SITE } from "../config/site.js";
import { setFrameCap } from "../scene/viewer.js";
import { startSway, stopSway, flyToView, sceneState, pick } from "../scene/index.js";
import { ripple } from "../scene/digital-layer.js";
import { popoverOpen } from "./dom.js";

const ORDER = ["home", "environment", "energy", "devices", "ai"];
let idleTimer = 0;
let cycleTimer = 0;
let swayTimer = 0;
let rippleTimer = 0;
let active = false;
let step = 0;

const editing = element => element?.isContentEditable ||
  element?.closest?.('form, input, textarea, select, [role="textbox"]');

function inUse(target) {
  if (ui.view === "diagnostics" || ui.replay || ui.selection || popoverOpen()) return true;
  if (editing(target) || editing(document.activeElement)) return true;
  // AI is itself a full-page stop on the tour. Protect dialogs inside it as usual.
  if (document.querySelector('dialog[open], [role="alertdialog"]:not([hidden]), [role="dialog"]:not(#ai-page):not([hidden])')) return true;
  // Keep unfinished notes, questions and calendar changes even after a field loses focus.
  return Array.from(document.querySelectorAll("form input, form textarea")).some(field => {
    if (field.disabled || field.closest("[hidden]")) return false;
    return ["checkbox", "radio"].includes(field.type)
      ? field.checked !== field.defaultChecked : field.value !== field.defaultValue;
  });
}

function resetIdle(event) {
  window.clearTimeout(idleTimer);
  if (active) stop(event?.type !== "visibilitychange" && !document.hidden && !inUse(event?.target));
  // Internal mode can shorten the wait for on-site checks: ?mode=internal&kioskIdle=10 (seconds).
  const idleMs = settings.internal && Number(queryParams.get("kioskIdle")) > 0 ? Number(queryParams.get("kioskIdle")) * 1000 : SITE.kioskIdleMs;
  if (settings.kiosk && sceneState.ready && !document.hidden) idleTimer = window.setTimeout(start, idleMs);
}

function start() {
  if (active || !settings.kiosk || document.hidden) return;
  if (inUse()) { resetIdle(); return; }
  active = true;
  step = 0;
  setFrameCap(30);
  document.body.setAttribute("data-showcase", "");
  document.getElementById("kiosk-hint").hidden = false;
  advance();
}

function advance() {
  if (!active) return;
  if (document.hidden || inUse()) { stop(false); resetIdle(); return; }
  const view = ORDER[step % ORDER.length];
  setView(view);
  swayTimer = window.setTimeout(() => { if (active && !reducedMotion()) startSway(view); }, 1100);
  // One ripple per round, on the floor in the middle of the room.
  if (view === "home" && !reducedMotion()) {
    rippleTimer = window.setTimeout(() => {
      if (!active) return;
      const canvas = document.getElementById("twin-canvas").getBoundingClientRect();
      const hit = pick(canvas.left + canvas.width / 2, canvas.top + canvas.height * 0.6, { selectableOnly: false });
      if (hit.surface) ripple(hit.surface);
    }, 6000);
  }
  step += 1;
  cycleTimer = window.setTimeout(() => { stopSway(); advance(); }, SITE.kioskThemeMs);
}

function stop(returnHome) {
  active = false;
  window.clearTimeout(cycleTimer);
  window.clearTimeout(swayTimer);
  window.clearTimeout(rippleTimer);
  stopSway();
  setFrameCap(0);
  document.body.removeAttribute("data-showcase");
  document.getElementById("kiosk-hint").hidden = true;
  if (returnHome) {
    setView("home");
    void flyToView("home", 600);
  }
}

export function initKiosk() {
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart", "input", "compositionstart"]) window.addEventListener(type, resetIdle, { capture: true, passive: true });
  window.addEventListener("pointermove", () => { if (!active) resetIdle(); }, { passive: true });
  document.addEventListener("focusin", event => { if (editing(event.target)) resetIdle(event); });
  on("view", ({ view }) => { if (view === "diagnostics") resetIdle(); });
  on("setting:kiosk", resetIdle);
  on("scene-ready", resetIdle);
  document.addEventListener("visibilitychange", resetIdle);
}

// Settings menu (section 6.3), grown out of the gear button.
import { profileSettings } from "./workspace.js";
import { startupDetails, bindStartupDetails } from "./startup-details.js";
import { t } from "../i18n.js";
import { settings, updateSetting, on } from "../state.js";
import { activeDemo, demoFactory } from "../data/demo.js";
import { data, provider } from "../data/store.js";
import { currentTier, applyTier, TIERS } from "../scene/quality.js";
import { escapeHtml, openAsPopover, closePopover } from "./dom.js";
import { startCoordinatePick } from "./internal.js";
import { printWeeklyReport, shareUrl, showQr } from "./export.js";

function seg(name, options, value) {
  return `<div class="tw-seg" role="group" data-setting="${name}">${options.map(([key, label]) => `<button type="button" data-value="${key}" aria-pressed="${String(value) === String(key)}">${escapeHtml(label)}</button>`).join("")}</div>`;
}

// Members log in here (or when they first try to switch something); visitors only look.
function memberRow() {
  const dataset = data();
  if (dataset.kind !== "live" || !dataset.control.writeProtected) return "";
  const member = dataset.member;
  return `<div class="tw-menu-row"><span>${escapeHtml(t("memberLabel"))}${member ? `<small>${escapeHtml(t("memberAs", { name: member.name }))}</small>` : ""}</span>
    <button type="button" class="tw-button tw-button-small" data-action="${member ? "logout" : "login"}">${escapeHtml(t(member ? "logout" : "login"))}</button></div>`;
}

// A language or profile change can replace every label and add/remove rows.
// Restore the same control by its stable key, not its position or translated text.
function focusSelector(menu) {
  const active = document.activeElement;
  if (!menu.contains(active)) return null;
  if (active.matches(".tw-startup summary")) return ".tw-startup summary";
  if (active.hasAttribute("data-value")) {
    return `[data-setting="${active.closest("[data-setting]").dataset.setting}"] [data-value="${active.dataset.value}"]`;
  }
  for (const key of ["data-toggle", "data-preview", "data-action", "data-work-profile", "data-all-panels"]) {
    if (active.hasAttribute(key)) return `[${key}="${active.getAttribute(key)}"]`;
  }
  return null;
}

let unbindStartup;
function render() {
  const menu = document.getElementById("settings-menu");
  const open = !menu.hidden && menu.querySelector(".tw-startup")?.open;
  const focus = !menu.hidden && focusSelector(menu);
  const scrollTop = menu.hidden ? 0 : menu.scrollTop;
  unbindStartup?.();
  const demo = activeDemo();
  const hours = demo?.preview.timeOfDay;
  menu.innerHTML = `<header><h2>${escapeHtml(t("settingsTitle"))}</h2></header>
    ${profileSettings()}
    <div class="tw-menu-row"><span>${escapeHtml(t("language"))}</span>${seg("lang", [["zh", "简"], ["zh-Hant", "繁"], ["en", "EN"]], settings.lang)}</div>
    <div class="tw-menu-row"><span>${escapeHtml(t("appearance"))}</span>${seg("theme", [["light", t("themeLight")], ["dark", t("themeDark")], ["system", t("themeSystem")]], settings.theme)}</div>
    <div class="tw-menu-row"><span>${escapeHtml(t("transparency"))}</span>${seg("transparency", [["standard", t("standard")], ["reduced", t("reduced")]], settings.transparency)}</div>
    ${startupDetails(open)}
    ${memberRow()}
    <div class="tw-menu-row"><span>${escapeHtml(t("shareTitle"))}<small>${escapeHtml(t("shareHint"))}</small></span><span class="tw-h3-actions"><button type="button" class="tw-button tw-button-small" data-action="qr">${escapeHtml(t("qrCode"))}</button><button type="button" class="tw-button tw-button-small" data-action="report">${escapeHtml(t("weeklyReport"))}</button></span></div>
    <div class="tw-menu-row"><span>${escapeHtml(t("kiosk"))}</span><label class="tw-switch"><input type="checkbox" role="switch" data-toggle="kiosk" ${settings.kiosk ? "checked" : ""}><span></span></label></div>
    <div class="tw-menu-row"><span>${escapeHtml(t("demoMode"))}<small>${escapeHtml(t("demoHint"))}</small></span><label class="tw-switch"><input type="checkbox" role="switch" data-toggle="demo" ${settings.demo ? "checked" : ""}><span></span></label></div>
    ${demo ? `
      <div class="tw-menu-row"><span>${escapeHtml(t("valuePreview"))}<small>${demo.preview.co2 !== null ? `${demo.preview.co2} ppm` : ""}</small></span><input type="range" min="420" max="1400" step="10" value="${demo.preview.co2 ?? 600}" data-preview="co2" aria-label="${escapeHtml(t("valuePreview"))}"></div>
      <div class="tw-menu-row"><span>${escapeHtml(t("timePreview"))}<small>${hours === null || hours === undefined ? "" : `${String(Math.floor(hours)).padStart(2, "0")}:${String(Math.round((hours % 1) * 60)).padStart(2, "0")}`}</small></span><input type="range" min="0" max="23.75" step="0.25" value="${hours ?? 12}" data-preview="timeOfDay" aria-label="${escapeHtml(t("timePreview"))}"></div>` : ""}
    ${settings.internal ? `
      <div class="tw-menu-row"><span>${escapeHtml(t("quality"))}</span>${seg("quality", [["auto", t("qualityAuto")], ["high", t("qualityHigh")], ["medium", t("qualityMedium")], ["low", t("qualityLow")]], settings.quality)}</div>
      <div class="tw-menu-row"><span>${escapeHtml(t("engineering"))}</span><button type="button" class="tw-button tw-button-small" data-action="pick">${escapeHtml(t("pickCoordinate"))}</button></div>
      <div class="tw-menu-row"><span>${escapeHtml(t("diagnostics"))}<small>${escapeHtml(data().connection.diagnostic || (data().connection.connected ? t("connected") : t("disconnected")))}</small></span></div>` : ""}`;
  menu.querySelectorAll("[data-setting] button").forEach((button) => button.addEventListener("click", () => {
    const name = button.closest("[data-setting]").dataset.setting;
    updateSetting(name, button.dataset.value);
    if (name === "quality") applyTier(button.dataset.value === "auto" ? currentTier() : button.dataset.value);
  }));
  menu.querySelectorAll("[data-toggle]").forEach((input) => input.addEventListener("change", () => updateSetting(input.dataset.toggle, input.checked)));
  menu.querySelectorAll("[data-preview]").forEach((input) => input.addEventListener("input", () => {
    const dataset = activeDemo();
    if (!dataset) return;
    demoFactory.setPreview(dataset, input.dataset.preview, Number(input.value));
    input.closest(".tw-menu-row").querySelector("small").textContent = input.dataset.preview === "co2" ? `${input.value} ppm` : `${String(Math.floor(input.value)).padStart(2, "0")}:${String(Math.round((input.value % 1) * 60)).padStart(2, "0")}`;
  }));
  menu.querySelector('[data-action="qr"]').addEventListener("click", () => { const button = document.getElementById("settings-btn"); closePopover(); showQr(button, { title: t("shareTitle"), url: shareUrl() }); });
  menu.querySelector('[data-action="report"]').addEventListener("click", () => { closePopover(); void printWeeklyReport(); });
  menu.querySelector('[data-action="login"]')?.addEventListener("click", async () => { closePopover(); await provider().login?.(); });
  menu.querySelector('[data-action="logout"]')?.addEventListener("click", () => { provider().logout?.(); render(); });
  menu.querySelector('[data-action="pick"]')?.addEventListener("click", () => { closePopover(); startCoordinatePick(); });
  unbindStartup = bindStartupDetails(menu.querySelector(".tw-startup"));
  if (focus) menu.querySelector(focus)?.focus({ preventScroll: true });
  menu.scrollTop = scrollTop;
}

export function initSettings() {
  const button = document.getElementById("settings-btn");
  button.addEventListener("click", () => {
    const menu = document.getElementById("settings-menu");
    if (!menu.hidden) { closePopover(); return; }
    render();
    openAsPopover(menu, button, { align: "end", onClose: () => { unbindStartup?.(); unbindStartup = null; } });
  });
  // Demo setup may complete asynchronously. Redraw on the real dataset event
  // instead of a delayed full render after every click.
  on("settings", () => { if (unbindStartup) render(); });
  on("data", event => { if (unbindStartup && event?.kind === "dataset") render(); });
}

export { TIERS };

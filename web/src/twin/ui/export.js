// Export and sharing (section D3): CSV downloads, a printable weekly report (save as PDF from the
// print dialog), and QR codes that open a sensor or the current view on a phone.
import { t, pick } from "../i18n.js";
import { data, provider } from "../data/store.js";
import { deviceById } from "../data/devices.js";
import { roomSeries, todaySummary, healthSummary } from "../data/derived.js";
import { SITE } from "../config/site.js";
import { escapeHtml, icon, openAsPopover, closePopover } from "./dom.js";
import { savingsEvidence } from "./savings-evidence.js";

const iso = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ");

export function downloadCsv(filename, header, rows) {
  const quote = (value) => (value === null || value === undefined ? "" : /[",\n]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : String(value));
  // BOM so Excel reads the Chinese headers as UTF-8.
  const text = `﻿${[header, ...rows].map((row) => row.map(quote).join(",")).join("\r\n")}\r\n`;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 4000);
}

const stamp = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

// Room history (24 h, 10-minute steps): the room median and every environment sensor, offset-corrected.
export function exportRoomCsv() {
  const history = data().roomHistory;
  if (!history?.sensors) return false;
  const times = [...new Set(Object.values(history.sensors).flatMap((metrics) => Object.values(metrics).flatMap((series) => series.map(([time]) => time))))].sort((a, b) => a - b);
  const room = Object.fromEntries(["co2", "temperature", "humidity"].map((key) => [key, new Map(roomSeries(history, key).map((p) => [p.t, p.v]))]));
  const value = (id, key, time) => history.sensors[id]?.[key]?.find(([t0]) => t0 === time)?.[1] ?? "";
  const header = [t("csvTime"), `${t("co2")} (ppm)`, `${t("temperature")} (°C)`, `${t("humidity")} (%)`, ...SITE.envSensors.map((id) => `${id} CO₂ (ppm)`)];
  const rows = times.map((time) => [iso(time), Math.round(room.co2.get(time) ?? NaN) || "", room.temperature.get(time)?.toFixed(1) ?? "", room.humidity.get(time)?.toFixed(0) ?? "", ...SITE.envSensors.map((id) => value(id, "co2", time))]);
  const demo = data().kind === "demo";
  if (demo) header[0] = `${t("badgeDemo")} · ${header[0]}`;
  downloadCsv(`ZB202-${demo ? "demo-" : ""}room-${stamp()}.csv`, header, rows);
  return true;
}

// Keep the estimate and source labels when a row leaves the dashboard.
export function exportSavingsCsv() {
  const { hours, schedule, disclaimer } = savingsEvidence(data());
  if (!hours.length) return false;
  const source = [schedule, disclaimer].filter(Boolean).join(" · ");
  downloadCsv(`ZB202-${data().kind === "demo" ? "demo-" : ""}estimated-savings-${stamp()}.csv`, [t("csvTime"), `${t("baselineSeries")} (kWh)`, `${t("recommendedSeries")} (kWh)`, `${t("savedElectric")} (kWh)`, t("proofSource")],
    hours.map((h) => [iso(Date.parse(h.t)), h.baselineKwh, h.recommendedKwh, Math.round((h.baselineKwh - h.recommendedKwh) * 10000) / 10000, source]));
  return true;
}

// Public link to a sensor (phones open its card) or to the current view; internal mode is never shared.
export function shareUrl(hash = window.location.hash) {
  const url = new URL(window.location.href);
  url.searchParams.delete("mode");
  url.searchParams.delete("bridge");
  url.searchParams.delete("bridgePort");
  url.hash = hash;
  return url.toString();
}

export async function showQr(trigger, { title, url, printable = false }) {
  const popover = document.getElementById("qr-popover");
  popover.innerHTML = `<header><h2>${escapeHtml(title)}</h2><button type="button" class="tw-icon-button" data-action="close" aria-label="${escapeHtml(t("close"))}">${icon("ph-x")}</button></header>
    <div class="tw-qr" role="status" aria-busy="true" style="min-height:15rem;color:#424a57;text-align:center">${escapeHtml(t("loading"))}</div><p class="tw-caption tw-qr-url">${escapeHtml(url)}</p>
    <div class="tw-confirm-actions"><button type="button" class="tw-button" data-action="copy">${icon("ph-copy")}${escapeHtml(t("copyLink"))}</button>${printable ? `<button type="button" class="tw-button" data-action="print" disabled>${icon("ph-printer")}${escapeHtml(t("printLabel"))}</button>` : ""}</div>`;
  let current = true;
  openAsPopover(popover, trigger, { align: "end", onClose: () => { current = false; } });
  const slot = popover.querySelector(".tw-qr");
  const print = popover.querySelector('[data-action="print"]');
  popover.querySelector('[data-action="close"]').addEventListener("click", () => closePopover());
  popover.querySelector('[data-action="copy"]').addEventListener("click", async () => {
    try { if (navigator.clipboard) return await navigator.clipboard.writeText(url); } catch { /* allow manual copy */ }
    if (current) window.getSelection()?.selectAllChildren(popover.querySelector(".tw-qr-url"));
  });
  // Keep the link usable while loading. Never reopen a dismissed popover or
  // replace a more recent sensor's label when a slow chunk finally arrives.
  try {
    const { default: qrcode } = await import("qrcode-generator");
    if (!current) return;
    const qr = qrcode(0, "M");
    qr.addData(url);
    qr.make();
    const svg = cellSize => qr.createSvgTag({ cellSize, margin: 2, scalable: true });
    slot.innerHTML = svg(4);
    slot.setAttribute("role","img");
    slot.setAttribute("aria-label",t("qrCode"));
    if (print) {
      print.addEventListener("click", () => printHtml(`<div class="tw-print-label"><div class="tw-print-qr">${svg(6)}</div><div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(t("labelHint"))}</p><p class="tw-print-url">${escapeHtml(url)}</p></div></div>`));
      print.disabled = false;
    }
  } catch {
    if (current) slot.textContent = pick({zh:"二维码暂不可用，请复制链接。","zh-Hant":"二維碼暫時無法使用，請複製連結。",en:"QR code unavailable. Copy the link instead."});
  } finally {
    slot.removeAttribute("aria-busy");
  }
}

// ---- Printing (the browser's print dialog also saves as PDF) ----
export function printHtml(html) {
  const host = document.getElementById("print-report");
  host.innerHTML = html;
  document.body.classList.add("is-printing");
  const done = () => { document.body.classList.remove("is-printing"); host.innerHTML = ""; window.removeEventListener("afterprint", done); };
  window.addEventListener("afterprint", done);
  window.print();
}

const waitFor = (check, ms = 4000) => new Promise((resolve) => {
  const start = Date.now();
  const tick = () => (check() || Date.now() - start > ms ? resolve() : window.setTimeout(tick, 150));
  tick();
});

// Start the report-only chart code and the existing read requests together.
// Do not replace an active room-history request (e.g. another panel's query).
export async function printWeeklyReport() {
  const dataset = data();
  const bundle = import("./weekly-report.js");
  const api = provider();
  if (!dataset.aiReview) api?.requestAiReview?.(7, 24);
  if (!dataset.standby) api?.requestStandbyReport?.();
  if (!dataset.deviceHealth) api?.requestDeviceHealth?.();
  if (!dataset.roomHistory && !dataset.roomHistoryLoading) void api?.requestRoomHistory?.(24,20);
  const [{ weeklyReportHtml }] = await Promise.all([bundle, waitFor(() => data() !== dataset ||
    (dataset.aiReview && dataset.standby && dataset.deviceHealth && !dataset.roomHistoryLoading))]);
  if (data() !== dataset) return; // A mode switch invalidates an in-flight report.
  const now = Date.now();
  printHtml(weeklyReportHtml({
    dataset, now, summary: todaySummary(now), observations: roomSeries(dataset.roomHistory,"co2"), state: healthSummary(),
  }));
}

export const sensorTitle = (id) => { const device = deviceById(id); return device ? pick(device.name) : id; };

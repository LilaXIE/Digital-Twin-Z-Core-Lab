// AI recommendation card (section 7.1): recommended outdoor air and damper, the 60-minute CO₂ peak
// and the reason. A new recommendation rolls the numbers and sweeps a soft highlight once.
import { t, clockTime, formatNumber } from "../i18n.js";
import { homeProjection, methodsText, selectHomePolicy } from "./ventilation-methods.js";
import { ui, setView, on } from "../state.js";
import { recommendationState } from "../data/derived.js";
import { escapeHtml, icon, rollNumber } from "./dom.js";
import { ahuOff, dayTime, reasonText } from "./ai-text.js";

let lastGenerated = null;

export function renderAiCard() {
  const card = document.getElementById("ai-card");
  const { rec, stale, valid } = recommendationState();
  card.setAttribute("aria-label", t("aiOpen"));
  if (ui.replay) { card.hidden = true; return; }
  card.hidden = false;
  if (!card.dataset.built) {
    card.dataset.built = "1";
    card.innerHTML = `<span class="tw-sweep" aria-hidden="true"></span>
      <header><span>${icon("ph-sparkle")}<span data-part="title"></span></span>${icon("ph-arrows-out-simple")}</header>
      <div class="tw-ai-value"><span class="tw-num" data-part="lps"></span><span class="tw-unit">L/s</span></div>
      <div class="tw-ai-value tw-ai-off" data-part="off" hidden></div>
      <div class="tw-ai-meta"><span data-part="damper"></span><span data-part="peak"></span></div>
      <p class="tw-ai-value-line" data-part="value" hidden></p>
      <p class="tw-ai-reason" data-part="reason"></p>
      <p class="tw-ai-note" data-part="note" hidden></p>`;
  }
  card.querySelector('[data-part="title"]').textContent = t("aiTitle");
  const note = card.querySelector('[data-part="note"]');
  const lps = card.querySelector('[data-part="lps"]');
  const off = card.querySelector('[data-part="off"]');
  off.hidden = true;
  const valueLine = card.querySelector('[data-part="value"]');
  valueLine.hidden = true;
  if (!rec) {
    lps.textContent = "";
    lps.parentElement.hidden = true;
    card.querySelector('[data-part="damper"]').textContent = "";
    card.querySelector('[data-part="peak"]').textContent = "";
    card.querySelector('[data-part="reason"]').textContent = t("aiWaiting");
    note.hidden = true;
    card.classList.remove("is-stale");
    return;
  }
  if (!valid) {
    lps.parentElement.hidden = true;
    card.querySelector('[data-part="damper"]').textContent = "";
    card.querySelector('[data-part="peak"]').textContent = "";
    card.querySelector('[data-part="reason"]').textContent = reasonText(rec);
    note.hidden = true;
    return;
  }
  // After hours the AHU supplies no outdoor air: say so instead of showing an airflow nobody can set.
  if (ahuOff(rec)) {
    lps.parentElement.hidden = true;
    off.hidden = false;
    off.textContent = t("ahuOffTitle");
    card.querySelector('[data-part="damper"]').textContent = rec.ahu.nextStart ? t("ahuNextStart", { when: dayTime(Date.parse(rec.ahu.nextStart)) }) : "";
    card.querySelector('[data-part="peak"]').textContent = Number.isFinite(rec.ahu.ppmAtNextStart) ? t("ahuStartCo2", { v: rec.ahu.ppmAtNextStart }) : "";
    card.querySelector('[data-part="reason"]').textContent = t("ahuOffNoSavings");
    card.classList.toggle("is-stale", stale);
    note.hidden = !stale;
    note.textContent = stale ? t("aiInterrupted", { time: clockTime(Date.parse(rec.generatedAt)) }) : "";
    lastGenerated = rec.generatedAt;
    return;
  }
  const row = homeProjection();
  const s = methodsText();
  lps.parentElement.hidden = !row;
  if (row) rollNumber(lps, row.first, { digits: 1 });
  card.querySelector('[data-part="damper"]').textContent = row ? s.simulated + " · " + formatNumber(row.duration, 0) + " min" : "";
  card.querySelector('[data-part="peak"]').textContent = row ? s.peak + " " + formatNumber(row.peak, 1) + " ppm" : "";
  card.querySelector('[data-part="reason"]').textContent = row ? s.hybrid : s.waiting;
  valueLine.hidden = !row;
  valueLine.textContent = row ? `${s.volume} ${formatNumber(row.volume, 1)} m³ · ${s.over} ${formatNumber(row.above, 1)} min` : "";
  card.classList.toggle("is-stale", stale);
  note.hidden = !stale && !row?.reason;
  note.textContent = stale ? t("aiInterrupted", { time: clockTime(Date.parse(rec.generatedAt)) }) : (row?.reason ? `${s.decision} · ${s[row.reason]}` : "");
  if (lastGenerated && lastGenerated !== rec.generatedAt && !stale) {
    card.classList.remove("is-sweeping");
    void card.offsetWidth;
    card.classList.add("is-sweeping");
  }
  lastGenerated = rec.generatedAt;
}

export function initAiCard() {
  const card = document.getElementById("ai-card");
  const open = () => { selectHomePolicy(); setView("ai"); };
  card.addEventListener("click", open);
  card.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } });
  on("data", (event) => { if (!event || ["recommendation", "forecast", "dataset", "connection"].includes(event.kind)) renderAiCard(); });
  on("settings", renderAiCard);
  on("replay", renderAiCard);
  window.setInterval(renderAiCard, 60000);
  renderAiCard();
}

export { escapeHtml };

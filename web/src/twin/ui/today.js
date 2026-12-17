// Today's summary (section B2), shared by the Overview card and the alarm popover on narrow screens.
import { t, pick, clockTime, formatNumber } from "../i18n.js";
import { data, provider } from "../data/store.js";
import { escapeHtml, icon, toast } from "./dom.js";
import { statusMark } from "./home-marks.js";

// One-tap comfort feedback (section D2). Anyone may vote (the bridge limits how often); the room's
// readings at that moment are stored with each vote, so complaints can be matched to CO₂ later.
export const VOTES = [["stuffy", "ph-cloud-fog"], ["warm", "ph-thermometer-hot"], ["cold", "ph-snowflake"], ["ok", "ph-smiley"]];
const hkDay = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);

export function feedbackHtml() {
  if (data().localReadOnly) return `<small class="tw-caption">${icon("ph-lock-simple")} ${pick({
    zh:"本机只读预览 · 已关闭现场反馈", "zh-Hant":"本機唯讀預覽 · 已關閉現場回饋", en:"Local read-only preview · Voting disabled"
  })}</small>`;
  const today = (data().feedback || []).filter((entry) => hkDay(Date.parse(entry.t)) === hkDay(Date.now()));
  const counts = Object.fromEntries(VOTES.map(([vote]) => [vote, today.filter((entry) => entry.vote === vote).length]));
  return `<div class="tw-feedback"><small>${escapeHtml(t("feedbackAsk"))}</small>
    <div class="tw-feedback-buttons">${VOTES.map(([vote, iconName]) => `<button type="button" data-vote="${vote}">${icon(iconName)}<span>${escapeHtml(t(`vote_${vote}`))}</span>${counts[vote] ? `<b>${counts[vote]}</b>` : ""}</button>`).join("")}</div></div>`;
}

let bound = false;
export function initFeedback() {
  if (bound) return;
  bound = true;
  document.addEventListener("click", async (event) => {
    const button = event.target.closest?.("[data-vote]");
    if (!button) return;
    button.disabled = true;
    const result = await provider().sendFeedback?.(button.dataset.vote);
    button.disabled = false;
    toast(t(result?.ok ? "feedbackThanks" : result?.limited ? "feedbackLimited" : "feedbackFailed"), { icon: result?.ok ? "ph-check-circle" : "ph-info" });
  });
}

const IAQ_BADGE = { excellent: "iaqExcellent", good: "iaqGood", below: "iaqBelow" };

function todayMetric(label, value, tone, description) {
  return `<div title="${escapeHtml(description)}"><small>${escapeHtml(t(label))}</small>
    <strong class="tw-num" data-tone="${tone}">${escapeHtml(value)}</strong></div>`;
}

export function todayHtml(summary, { mobile = false } = {}) {
  if (!summary) return `<p class="tw-card-caption">${escapeHtml(t("todayWaiting"))}</p>`;
  const badgeKey = IAQ_BADGE[summary.iaqClass];
  const badge = badgeKey && Number.isFinite(summary.average8h)
    ? `<div class="tw-iaq-badge" data-class="${summary.iaqClass}">${statusMark(summary.iaqClass)}<span><strong>${escapeHtml(t(badgeKey))}</strong><small>${escapeHtml(t("iaqBasis", { v: Math.round(summary.average8h) }))}</small></span></div>`
    : `<div class="tw-iaq-badge" data-class="partial">${statusMark("stale")}<span>${escapeHtml(t("co2Partial"))}</span></div>`;
  const rate = value => {
    if (!Number.isFinite(value)) return "—";
    // Only complete series can display 100%, even for sub-minute grids.
    if (value < 1 && value >= .995) return ">99%";
    if (value > 0 && value < .005) return "<1%";
    return `${Math.round(value * 100)}%`;
  };
  const compliance = summary.compliance;
  const passTone = !Number.isFinite(compliance) ? "missing" : compliance === 1 ? "reading" : "issue";
  const events = summary.events.map(event => {
    const interval = escapeHtml(`${clockTime(event.start)}–${clockTime(event.end + summary.stepMs)}`);
    const peak = escapeHtml(t("eventPeak", { v: formatNumber(Math.round(event.peak), 0), m: event.minutes }));
    if (mobile) return `<div class="tw-row"><span>${interval}</span><small>${peak}</small></div>`;
    return `<button type="button" class="tw-event-row" data-replay-at="${event.start}">${icon("ph-trend-up")}<span>${interval}</span><small>${peak}</small></button>`;
  }).join("");
  // Portrait offers a single explicit CO₂ drill-down. Only the 3D layout
  // has a replay bar that can seek to the individual event's timestamp.
  const heading = mobile ? `CO₂ &gt; ${escapeHtml(summary.limit)} ppm` : escapeHtml(t("todayEvents", { limit: summary.limit }));
  const action = mobile ? `<button type="button" class="tw-button tw-button-small" data-work-action="diagnose:co2">CO₂ · ${escapeHtml(t("diagTitle"))}</button>` : "";
  return `${badge}
    <div class="tw-today-grid" role="group" aria-label="CO₂">
      ${todayMetric("homeCompliance", rate(compliance), passTone, Number.isFinite(compliance) ? t("todayCompliance")+" · CO₂ ≤ "+summary.limit+" ppm" : t("todayNoWorkingData"))}
      ${todayMetric("homeExceed", summary.todaySamples ? summary.events.length : "—", !summary.todaySamples ? "missing" : summary.events.length ? "issue" : "", t("todayExceed")+" · CO₂ > "+summary.limit+" ppm")}
      ${todayMetric("homeCompleteness", rate(summary.completeness), "reference", t("todayCompleteness"))}
    </div>
    ${events ? `<div class="tw-events"><small>${heading}</small>${events}${action}</div>` : ""}`;
}


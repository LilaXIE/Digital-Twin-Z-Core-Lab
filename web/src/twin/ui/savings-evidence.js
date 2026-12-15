import { t, dateTime, formatNumber } from "../i18n.js";

// The review is a comparison between two modelled cooling loads. A BMS
// schedule describes the time basis, never whether a recommendation ran.
export function savingsEvidence(dataset) {
  const review = dataset.aiReview?.savings;
  const totals = review?.totals;
  const a = review?.assumptions || {};
  const demo = dataset.kind === "demo";
  const source = a.ahuScheduleSource ?? dataset.recommendation?.assumptions?.ahuScheduleSource;
  const schedule = t("proofSchedule", {
    source: t(source === "bms" ? "asAhuBms" : source === "inferred" ? "asAhuInferred" : "proofScheduleUnknown"),
  });
  const disclaimer = demo ? t("proofSimulation") : t("proofDisclaimer");
  const method = Number.isFinite(a.baselineDamperPct) && Number.isFinite(a.plantCop) && a.plantCop > 0
    ? t("proofMethod", { pct: a.baselineDamperPct, cop: a.plantCop }) : "";

  // Count just the local days with usable observations, including for demo
  // reports, which have hourly values but no daily roll-up or from/to fields.
  const hours = (review?.hours || []).filter((hour) => Number.isFinite(Date.parse(hour?.t))
    && Number.isFinite(hour.baselineKwh) && Number.isFinite(hour.recommendedKwh));
  const days = new Set(hours.map(({ t }) => Math.floor((Date.parse(t) + 8 * 3600000) / 86400000))).size;
  const from = Date.parse(review?.from ?? hours[0]?.t);
  const to = Date.parse(review?.to ?? hours.at(-1)?.t);
  const period = Number.isFinite(from) && Number.isFinite(to)
    ? t("reportFor", { from: dateTime(from), to: dateTime(to) }) : "";
  const available = days > 0 && Number.isFinite(totals?.baselineKwh) && Number.isFinite(totals?.savedKwh);
  const share = available && totals.baselineKwh > 0 && Number.isFinite(totals.savedSharePct)
    ? totals.savedSharePct : null;

  // More cooling than the baseline produces negative savings. The bounds
  // reverse in that case. These are sensitivities, not confidence intervals.
  const bounds = [totals?.savedKwhLow, totals?.savedKwhHigh];
  const range = available && bounds.every(Number.isFinite) ? t("proofRange", {
    low: formatNumber(Math.min(...bounds), 2), high: formatNumber(Math.max(...bounds), 2),
  }) : "";
  const sensitivity = range && Number.isFinite(a.airflowShare) && Number.isFinite(a.copDelta)
    ? t("proofUncertainty", { pct: Math.round(a.airflowShare * 100), delta: a.copDelta }) : "";
  return { disclaimer, schedule: demo ? "" : schedule, method, period, days, hours, available, share, range, sensitivity };
}

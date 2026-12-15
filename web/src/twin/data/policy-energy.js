import { hkDayStart, hkWeekStart } from "../../../../scripts/strategy/occupancy-forecast.mjs";
import { SITE } from "../config/site.js";

// Reject a timestamp without a zone (browser and server clocks may differ)
// and invalid calendar dates that Date.parse would silently normalise.
function stamp(value) {
  if (Number.isSafeInteger(value)) return value;
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return NaN;
  const day = value.slice(0, 10);
  const midnight = Date.parse(day + "T00:00:00Z");
  return Number.isFinite(midnight) && new Date(midnight).toISOString().startsWith(day) ? Date.parse(value) : NaN;
}

// Only for the two cumulative estimates carried by a recommendation. Dated
// observations in aiReview.savings retain their own independent time window.
// A fresh Sunday result cannot supply Monday's totals, while a fresh Monday
// result just before midnight can still support this week's figure on Tuesday.
export function energyPeriods(rec, now = Date.now()) {
  const energy = rec?.energy;
  const at = stamp(rec?.generatedAt);
  if (!energy || rec.status === "no-data" || !Number.isFinite(at) ||
      !Number.isSafeInteger(now) || now < 0 || now >= 8.64e15 - 8 * 3600000 ||
      at > now || now - at > SITE.aiStaleAfterMs) {
    return { today: false, week: false, asOf: null, since: null };
  }
  const start = hkWeekStart(now);
  const since = energy.coveredSince == null ? null : stamp(energy.coveredSince);
  const today = at >= hkDayStart(now);
  // Older recommendations omit the week metadata. If supplied, it must
  // describe this week and cannot assert coverage after the issue time.
  const week = at >= start && (energy.weekStart == null || stamp(energy.weekStart) === start) &&
    (since === null || (since >= start && since <= at));
  return { today, week, asOf: today || week ? at : null, since: week ? since : null };
}

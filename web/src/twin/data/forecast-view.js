// Browser-safe view of the bridge packet. Its validation and scores also serve
// the local read-only assistant, with no extra requests.
import { FORECAST_TARGETS, seatWindows } from "../../../../scripts/forecast/trust.mjs";
import { SLOT_MS } from "../../../../scripts/forecast/grid.mjs";
export { FORECAST_TARGETS, FORECAST_LEVELS, FORECAST_STALE_MS, accuracyRows, forecastState } from "../../../../scripts/forecast/trust.mjs";
export const FORECAST_RANGES = [6, 24]; // hours shown ahead of now
export const TRACK_LEADS = [60, 180];

// digits: decimals of a value. errorDigits: decimals of an error. minSpan: least height of the value axis.
export const TARGET_VIEW = {
  co2: { digits: 0, errorDigits: 1, minSpan: 80 },
  temperature: { digits: 1, errorDigits: 2, minSpan: 1.5 },
  humidity: { digits: 0, errorDigits: 1, minSpan: 6 },
  pm25: { digits: 0, errorDigits: 1, minSpan: 8 },
  tvoc: { digits: 1, errorDigits: 2, minSpan: 1 },
};

const finite = Number.isFinite;
const time = (iso) => Date.parse(iso);

// Targets the message carries, in the page's order.
export function forecastTargets(forecast) {
  return FORECAST_TARGETS.filter((target) => forecast?.targets?.[target]);
}

// Everything the fan chart draws for one target: measured history, the forecast line with its
// ranges (widest first, as charts/fan.js expects) and the typical-day curve.
export function fanData(forecast, target, rangeHours = 24) {
  const entry = forecast?.targets?.[target];
  if (!entry) return null;
  const nowT = time(forecast.generatedAt);
  const xMin = Math.floor(nowT / SLOT_MS) * SLOT_MS - Math.min(12, rangeHours / 2) * 3600000;
  const xMax = nowT + rangeHours * 3600000;
  const points = (entry.points || []).filter((point) => finite(point?.value) && time(point.t) > nowT).map((point) => ({
    t: time(point.t), v: point.value, leadMinutes: point.leadMinutes, level: point.level,
    bands: [point.p95, point.p80, point.p50].map((band) => (Array.isArray(band) && band.length === 2 &&
      band.every(finite) && band[0] <= point.value && point.value <= band[1] ? band : null)),
  }));
  return {
    nowT, xMin, xMax,
    measured: (entry.history || []).filter((point) => finite(point?.v) && time(point.t) <= nowT)
      .map((point) => ({ t: time(point.t), v: point.v })),
    forecast: points,
    typical: (entry.typical || []).map((point) => ({ t: time(point.t), v: point.v })),
  };
}

// Current model replayed from `leadMinutes` earlier against three days of measurements.
// Historical occupancy is attached to scoring rows, never prediction inputs.
export function trackPoints(forecast, target, leadMinutes) {
  const seats = seatWindows(forecast, time(forecast?.generatedAt));
  return (forecast?.targets?.[target]?.track?.[leadMinutes] || [])
    .map((point) => {
      const t = time(point.t);
      return { t, actual: point.actual, predicted: point.predicted, low: point.low, high: point.high,
        ...(["fair", "poor"].includes(point.grade) ? { grade: point.grade } : {}),
        ...(seats.has(t) ? { occupied: seats.get(t) } : {}) };
    })
    .filter((point) => finite(point.t));
}

// 90 → { n: 1.5, unit: "hour" }, 30 → { n: 30, unit: "minute" }.
export function leadParts(minutes) {
  return minutes >= 60 ? { n: Math.round((minutes / 60) * 10) / 10, unit: "hour" } : { n: minutes, unit: "minute" };
}

// A skill (1 − error / reference error) as a whole percentage with its direction.
export function skillParts(skill) {
  if (!finite(skill)) return null;
  const percent = Math.round(Math.abs(skill) * 100);
  return { percent, direction: percent === 0 ? "same" : skill > 0 ? "better" : "worse" };
}

// Shapes the bridge's forecast message (scripts/forecast/service.mjs) for the AI page.
// Pure: no DOM and no imports, so the same code is tested in Node against the real service.

export const FORECAST_TARGETS = ["co2", "temperature", "humidity", "pm25", "tvoc"];
export const FORECAST_LEVELS = ["persistence", "profile", "damped", "ridge", "boosted"];
export const FORECAST_RANGES = [6, 24]; // hours shown ahead of now
// Lead times (minutes) whose forecast-against-measured curve the bridge sends.
export const TRACK_LEADS = [60, 180];
// The bridge recalculates every 10 minutes; a forecast this old is no longer current.
export const FORECAST_STALE_MS = 25 * 60000;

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

// available: a forecast message has arrived. stale: it is too old to present as current.
export function forecastState(forecast, nowMs, connected = true) {
  const generatedAt = time(forecast?.generatedAt);
  if (!finite(generatedAt)) return { available: false, stale: false, generatedAt: null };
  return { available: true, stale: !connected || nowMs - generatedAt > FORECAST_STALE_MS, generatedAt };
}

// Everything the fan chart draws for one target: measured history, the forecast line with its
// ranges (widest first, as charts/fan.js expects) and the typical-day curve.
export function fanData(forecast, target, rangeHours = 24) {
  const entry = forecast?.targets?.[target];
  if (!entry) return null;
  const nowT = time(forecast.generatedAt);
  const xMin = nowT - Math.min(12, rangeHours / 2) * 3600000;
  const xMax = nowT + rangeHours * 3600000;
  const points = (entry.points || []).filter((point) => finite(point.value)).map((point) => ({
    t: time(point.t), v: point.value, leadMinutes: point.leadMinutes, level: point.level,
    bands: [point.p95, point.p80, point.p50].map((band) => (Array.isArray(band) && band.every(finite) ? band : null)),
  }));
  return {
    nowT, xMin, xMax,
    measured: (entry.history || []).map((point) => ({ t: time(point.t), v: point.v })),
    forecast: points,
    typical: (entry.typical || []).map((point) => ({ t: time(point.t), v: point.v })),
  };
}

// One row per lead time: the level the backtest chose, the backtest scores and the scores of the
// past week's replay. A score that does not exist is null.
export function accuracyRows(forecast, target) {
  const entry = forecast?.targets?.[target];
  if (!entry) return [];
  const live = new Map((entry.live || []).map((row) => [row.minutes, row]));
  const backtest = new Map((entry.backtest || []).map((row) => [row.minutes, row]));
  const minutes = [...new Set([...backtest.keys(), ...live.keys()])].sort((a, b) => a - b);
  const value = (number) => (finite(number) ? number : null);
  return minutes.map((lead) => {
    const tested = backtest.get(lead);
    const replayed = live.get(lead);
    return {
      minutes: lead,
      level: tested?.chosen || null,
      levels: tested?.mae ? Object.fromEntries(FORECAST_LEVELS.map((level) => [level, value(tested.mae[level])])) : null,
      backtest: tested ? {
        mae: value(tested.mae?.[tested.chosen]), persistenceMae: value(tested.mae?.persistence),
        skill: value(tested.skillVsPersistence), held80: value(tested.coverage?.["0.8"]?.held), samples: tested.samples ?? null,
      } : null,
      live: replayed && replayed.samples > 0 ? {
        mae: value(replayed.mae), persistenceMae: value(replayed.persistenceMae),
        skill: value(replayed.skill), held80: value(replayed.held80), samples: replayed.samples,
      } : null,
    };
  });
}

// Forecasts issued `leadMinutes` earlier against what was then measured (the last three days).
export function trackPoints(forecast, target, leadMinutes) {
  return (forecast?.targets?.[target]?.track?.[leadMinutes] || [])
    .map((point) => ({ t: time(point.t), actual: point.actual, predicted: point.predicted, low: point.low, high: point.high }))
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

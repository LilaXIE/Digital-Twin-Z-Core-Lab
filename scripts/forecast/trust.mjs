// One pure contract for the read-only assistant, forecast cards and browser
// archive. The three kinds of accuracy evidence are never interchangeable.
import { SLOT_MS, TARGETS, onGrid, outsideModel, parseTime } from "./grid.mjs";

export const FORECAST_TARGETS = Object.keys(TARGETS);
export const FORECAST_LEVELS = ["persistence", "profile", "damped", "ridge", "boosted"];
export const FORECAST_STALE_MS = 25 * 60000;
export const HISTORY_MS = 12 * 3600000;
const finite = Number.isFinite;
const time = iso => Date.parse(iso);
const supported = (target, value) => finite(value) && (target === "temperature" || value >= 0) && (target !== "humidity" || value <= 100);

export function modelStamp(forecast) {
  const model = parseTime(forecast?.model?.trainedAt);
  return model > 0 ? model : null;
}

// available: a forecast message has arrived. stale: it is too old to present as current.
export function forecastState(forecast, nowMs, connected = true) {
  const generatedAt = time(forecast?.generatedAt);
  if (!finite(generatedAt)) return { available: false, stale: false, generatedAt: null };
  return { available: true, stale: !connected || generatedAt > nowMs + 60000 || nowMs - generatedAt > FORECAST_STALE_MS, generatedAt };
}

// One row per lead time: the level the backtest chose, the backtest scores and the scores of the
// past week's replay. A score that does not exist is null.
export function accuracyRows(forecast, target) {
  const entry = forecast?.targets?.[target];
  if (!entry) return [];
  const byLead = rows => new Map((Array.isArray(rows) ? rows : []).filter(r => Number.isSafeInteger(r?.minutes) && r.minutes > 0).map(r => [r.minutes, r]));
  const live = byLead(entry.live);
  const backtest = byLead(entry.backtest);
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
        ...(finite(tested.maeWork) || finite(tested.maeOff) ?
          { maeWork: value(tested.maeWork), maeOff: value(tested.maeOff) } : {}),
        skill: value(tested.skillVsPersistence), held80: value(tested.coverage?.["0.8"]?.held), samples: tested.samples ?? null,
      } : null,
      live: replayed && replayed.samples > 0 ? {
        mae: value(replayed.mae), persistenceMae: value(replayed.persistenceMae),
        skill: value(replayed.skill), held80: value(replayed.held80), samples: replayed.samples,
      } : null,
    };
  });
}

// Only history[] originates from actual measured 10-minute slots. A historical
// model replay (track[]), typical profile or chart interpolation cannot settle a row.
export function measured(entry, target, issued) {
  const history = new Map();
  if (!Array.isArray(entry?.history)) return history;
  for (const point of entry.history) {
    const t = parseTime(point?.t);
    if (!onGrid(t) || t > issued || t < Math.floor(issued / SLOT_MS) * SLOT_MS - HISTORY_MS) continue;
    if (!supported(target, point.v) || (history.has(t) && history.get(t) !== point.v)) history.set(t, null);
    else history.set(t, point.v);
  }
  return history;
}

export function demoForecast(message) {
  return Boolean(message?.demo || message?.kind === "demo" || message?.outdoor?.source === "demo");
}

export function checkIssue(message, received) {
  const issued = parseTime(message?.generatedAt);
  const model = modelStamp(message);
  if (message?.type !== "forecast" || demoForecast(message) ||
      !model || !finite(issued) || model > issued) return { error: "unsupported" };
  if (!Number.isSafeInteger(received) || received <= 0 || issued > received + 60000) return { error: "clock" };
  if (received - issued > FORECAST_STALE_MS) return { error: "stale" };
  return { issued, model };
}

function supportsOrigin(quality, age) {
  const { grade, ageMinutes, completeness, sensors, sensorsTotal } = quality || {};
  if (!["good", "fair", "poor"].includes(grade) ||
      age < 0 || age > ({ good: 20, fair: 60, poor: 180 })[grade] ||
      (ageMinutes != null && ageMinutes !== age)) return false;
  if (completeness != null && (!finite(completeness) || completeness > 1 ||
      completeness < ({ good: 0.8, fair: 0.5, poor: 0 })[grade])) return false;
  if (sensors != null && (!Number.isSafeInteger(sensors) || sensors < 1)) return false;
  return sensorsTotal == null || (Number.isSafeInteger(sensorsTotal) && sensorsTotal >= (sensors || 1));
}

export function releasePoint(entry, target, lead, history, issued, received) {
  const origin = parseTime(entry.now?.t);
  const base = entry.now?.value;
  const grade = entry.quality?.grade;
  const age = Math.floor((issued - origin) / SLOT_MS) * 10;
  const originValid = onGrid(origin) && supportsOrigin(entry.quality, age) &&
    supported(target, base) && history.get(origin) === base &&
    ![...history].some(([stamp, reading]) => stamp > origin && finite(reading));
  const matches = Array.isArray(entry.points) ? entry.points.filter(p => p?.leadMinutes === lead) : [];
  const point = matches[0];
  const t = parseTime(point?.t);
  if (!originValid || matches.length !== 1 || !onGrid(t) || t - origin !== lead * 60000 ||
      outsideModel(target, point.value) || !FORECAST_LEVELS.includes(point.level)) return { error: "missing" };
  // Do not claim prospective evidence once the outcome window has started.
  if (Math.max(received, issued) >= t - SLOT_MS) return { error: "late" };
  const band = point.p80;
  const bounded = Array.isArray(band) && band.length === 2 && band.every(finite) && band[0] <= point.value && point.value <= band[1];
  return { target, lead, origin, issued, received, t, base, predicted: point.value,
    grade, level: point.level, low: bounded ? band[0] : null, high: bounded ? band[1] : null };
}

// Optional room-level evidence contains only past closed windows. An explicit
// unknown or a conflicting duplicate cannot be interpreted as an empty room.
export function seatWindows(message, issued) {
  const result = new Map();
  if (!finite(issued) || !Array.isArray(message?.seatWindows)) return result;
  const from = Math.floor(issued / SLOT_MS) * SLOT_MS - 72 * 3600000;
  for (const item of message.seatWindows) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const [t, state] = item;
    if (!onGrid(t) || t > issued || t < from) continue;
    const conflict = result.has(t) && result.get(t) !== state;
    result.set(t, conflict || typeof state !== "boolean" ? null : state);
  }
  return result;
}

// Use nominal horizons only for model selection. remainingMinutes is the
// actual time from this read to the target. No raw payload or local archive
// is exposed. A clipped input can never present a plausible fall as a forecast.
export function forecastTrust(forecast, target = "co2", leadMinutes = 60, now = Date.now(), connected = true) {
  const valid = FORECAST_TARGETS.includes(target);
  const entry = valid ? forecast?.targets?.[target] : null;
  const iso = ms => finite(ms) ? new Date(ms).toISOString() : null;
  const result = {
    target: valid ? target : null, unit: valid ? TARGETS[target].unit : null, leadMinutes,
    generatedAt: iso(parseTime(forecast?.generatedAt)), trainedAt: iso(modelStamp(forecast)),
    originAt: null, targetAt: null, grade: null, status: "missing", usable: false,
    current: null, predicted: null, low80: null, high80: null, remainingMinutes: null, replay: null, backtest: null,
  };
  if (demoForecast(forecast)) return { ...result, status: "demo" };
  const issue = checkIssue(forecast, now);
  if (issue.error) return { ...result, status: issue.error === "unsupported" ? "missing" : issue.error };
  if (!connected) return { ...result, status: "stale" };
  if (!entry || entry.unit !== result.unit || !Number.isSafeInteger(leadMinutes) || leadMinutes <= 0) return result;
  const metric = releasePoint(entry, target, leadMinutes, measured(entry, target, issue.issued), issue.issued, now);
  if (metric.error) return { ...result, status: metric.error === "late" ? "stale" : "missing" };
  const scores = accuracyRows(forecast, target).find(r => r.minutes === leadMinutes);
  Object.assign(result, {
    originAt: iso(metric.origin), targetAt: iso(metric.t), grade: metric.grade, current: metric.base,
    remainingMinutes: Number(((metric.t - now) / 60000).toFixed(1)),
    replay: scores?.live || null, backtest: scores?.backtest || null,
  });
  if (outsideModel(target, metric.base)) return { ...result, status: "out-of-range" };
  return { ...result, status: metric.grade === "good" ? "ready" : "degraded", usable: true,
    predicted: metric.predicted, low80: metric.low, high80: metric.high };
}

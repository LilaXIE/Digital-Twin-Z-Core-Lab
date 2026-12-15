// ZB202 night-time identification. Only k = Q / V is identifiable in a
// source-free, well-mixed zone. Never export an AHU setpoint or mutate strategy.
import { AIR } from "../shared/history-grid.js";
import { closedGrid } from "./decay-trial.js";
import { parseTime } from "../../../scripts/forecast/grid.mjs";

const referenceLps = 22, referenceVolume = 280;
export const MIXING_METHOD = Object.freeze({
  version: "zb202-night-mixing-v1", hourHkt: 20, fitHours: 3.6, minExcess: 60,
  minEndExcess: 10, minDrop: 30, minVotes: 4, maxDeviation: 0.12, maxMedianResidual: 12,
  backgroundShift: 10, minTraining: 5, minTest: 3,
  // Fixed comparison, derived from DEFAULT_CONFIG, NOT the site's live state.
  referenceLps, referenceVolume, referenceRate: 3.6 * referenceLps / referenceVolume,
});
const method = MIXING_METHOD;
const hour = 3600000, day = 24 * hour;
const finite = Number.isFinite;
const stamp = ms => new Date(ms + 8 * hour).toISOString().slice(0, 10);
function percentile(values, p = 0.5) {
  const a = values.filter(finite).sort((a, b) => a - b);
  if (!a.length) return null;
  const x = (a.length - 1) * p;
  return a[Math.floor(x)] + (x % 1) * (a[Math.ceil(x)] - a[Math.floor(x)]);
}
const median = values => percentile(values);
const point = (ppm, bg, rate, hours) => bg + (ppm - bg) * Math.exp(-rate * hours);

// Count expected nights by time, never by the availability, slope or outcome.
// At both native resolutions a window ends exactly at 20:00 HKT.
function nightsOf({ grid, rooms }) {
  const step = grid.stepMinutes * 60000;
  const count = Math.round(method.fitHours * hour / step);
  const nights = [];
  for (let i = 0; i + count < rooms.length; i++) {
    const t = grid.start + (i + 1) * step;
    if ((t + 8 * hour) % day !== method.hourHkt * hour) continue;
    nights.push({ t, date: stamp(t), samples: rooms.slice(i, i + count + 1) });
  }
  return { nights, minutes: count * grid.stepMinutes };
}

// Median per instrument per night, then low quantile across training nights.
// The overnight floor is a proxy, not an outdoor measurement. The last
// training morning ends long before the first held-out origin.
function trainingFloor(training, rooms, stepMinutes) {
  const daily = [];
  const minPoints = Math.ceil(0.75 * 180 / stepMinutes);
  for (const { t } of training) {
    const values = rooms.filter(p => p && p.t > t + 7 * hour && p.t <= t + 10 * hour);
    if (values.length >= minPoints) daily.push(AIR.map((_, j) => median(values.map(x => x.values[j]))));
  }
  if (daily.length < 3) return null;
  const sensors = AIR.map((_, j) => percentile(daily.map(v => v[j]), 0.1));
  return { n: daily.length, sensors, room: median(sensors) };
}

// Theil–Sen estimate of -d log(C - B) / dt. A static sensor bias largely
// cancels because B was obtained from this instrument's own training nights.
function rateOf(ppms, bg, hours) {
  const first = ppms[0], last = ppms.at(-1);
  if (first - last < method.minDrop || ppms.some(v => v - bg < method.minEndExcess)) return null;
  const logs = ppms.map(v => Math.log(v - bg));
  const slopes = [];
  for (let i = 0; i < logs.length - 1; i++) {
    for (let j = i + 1; j < logs.length; j++) slopes.push((logs[i] - logs[j]) / ((j - i) * hours));
  }
  const rate = median(slopes);
  if (!(rate > 0)) return null;
  const error = median(ppms.map((v, i) => Math.abs(v - point(first, bg, rate, i * hours))));
  return error <= method.maxMedianResidual ? rate : null;
}

function estimate(samples, bg, stepHours, shift = 0) {
  const rates = bg && !samples.includes(null) ? AIR.map((_, j) =>
    rateOf(samples.map(s => s.values[j]), bg.sensors[j] + shift, stepHours)) : [];
  const center = median(rates);
  const agreed = rates.filter(v => finite(v) && Math.abs(v - center) <= method.maxDeviation);
  return { votes: agreed.length, rate: agreed.length >= method.minVotes ? median(agreed) : null };
}

function signal(start, bg) {
  if (!start) return "gap";
  if (!bg) return "floor";
  if (start.median - bg.room < method.minExcess) return "weak";
  return "active";
}

function fitNight({ t, date, samples }, bg, stepMinutes) {
  const initial = samples[0]?.median ?? null, actual = samples.at(-1)?.median ?? null;
  const row = { t, date, initial, actual, phase: "fit", status: signal(samples[0], bg),
    rate: null, votes: 0, lowerBgRate: null, higherBgRate: null };
  if (samples.includes(null)) return { ...row, status: "gap" };
  if (row.status !== "active") return row;
  const { rate, votes } = estimate(samples, bg, stepMinutes / 60);
  if (!finite(rate)) return { ...row, status: "discordant", votes };
  return { ...row, status: "fit", rate, votes,
    lowerBgRate: estimate(samples, bg, stepMinutes / 60, -method.backgroundShift).rate,
    higherBgRate: estimate(samples, bg, stepMinutes / 60, method.backgroundShift).rate };
}

// Use only the 20:00 initial value and fixed training parameters. Never
// filter an unseen night by the eventual direction of its CO₂ trajectory.
function predictNight({ t, date, samples }, model, stepMinutes) {
  const { bg, rate } = model;
  const initial = samples[0]?.median ?? null;
  const status = signal(samples[0], bg);
  const active = status === "active" && finite(rate);
  const trace = samples.map((s, i) => {
    const minutes = i * stepMinutes;
    const forecast = k => active ? point(initial, bg.room, k, minutes / 60) : null;
    return { t: t + minutes * 60000, minutes, actual: s?.median ?? null,
      estimate: forecast(rate), reference: forecast(method.referenceRate) };
  });
  const { actual, estimate, reference } = trace.at(-1);
  return { phase: "test", t, date, status: !active && status === "active" ? "unfitted" : status,
    active, initial, actual, estimate, reference, trace };
}

function assess(test) {
  const paired = test.filter(r => r.active && finite(r.actual));
  const n = paired.length;
  const mae = key => n ? paired.reduce((sum, r) => sum + Math.abs(r[key] - r.actual), 0) / n : null;
  const under = key => n ? paired.filter(r => r.actual - r[key] > 50).length : null;
  return { n, eligible: test.filter(r => r.active).length, mae: mae("estimate"),
    persistence: mae("initial"), reference: mae("reference"),
    under: under("estimate"), referenceUnder: under("reference") };
}

function verdict({ n, rate, q25, q75, bg }, scores) {
  if (!bg) return "floor";
  if (n < method.minTraining) return "training";
  if (scores.n < method.minTest) return "test";
  if (q75 - q25 > rate / 2) return "spread";
  if (scores.under > scores.referenceUnder) return "risk";
  if (scores.mae >= Math.min(scores.persistence, scores.reference)) return "error";
  return "review"; // More shadow validation only. No write or policy change.
}

export function mixingCalibration(history, now = Date.now()) {
  const input = closedGrid(history, now);
  if (!input) return null;
  const { grid, rooms } = input;
  const { nights, minutes } = nightsOf(input);
  const cut = Math.floor(2 * nights.length / 3);
  const training = nights.slice(0, cut);
  const bg = trainingFloor(training, rooms, grid.stepMinutes);
  const fit = training.map(n => {
    const row = fitNight(n, bg, grid.stepMinutes);
    const trace = n.samples.map((s, i) => {
      const dt = i * grid.stepMinutes;
      return { t: n.t + dt * 60000, minutes: dt, actual: s?.median ?? null,
        estimate: finite(row.rate) ? point(row.initial, bg.room, row.rate, dt / 60) : null };
    });
    return { ...row, trace };
  });
  const rates = fit.map(r => r.rate).filter(finite);
  const matched = fit.filter(r => finite(r.rate) && finite(r.lowerBgRate) && finite(r.higherBgRate));
  const sensitivity = { n: matched.length, lower: median(matched.map(r => r.lowerBgRate)),
    base: median(matched.map(r => r.rate)), higher: median(matched.map(r => r.higherBgRate)) };
  const model = { n: rates.length, rate: median(rates), q25: percentile(rates, 0.25),
    q75: percentile(rates, 0.75), bg, sensitivity };
  const test = nights.slice(cut).map(n => predictNight(n, model, grid.stepMinutes));
  const scores = assess(test);
  return { grid, method, minutes, fit, model, test, scores, decision: verdict(model, scores) };
}

// Context shown NEXT TO the study, never used to fit or score it. A current
// recommendation cannot establish what was assumed on an earlier night.
export function issuedMixingSnapshot(state, now = Date.now()) {
  const rec = state?.rec;
  if (!state?.valid || state.stale !== false || rec?.type !== "recommendation" ||
      rec.status !== "ok" || rec.demo || rec.simulated || (rec.site != null && rec.site !== "ZB202")) return null;
  const t = parseTime(rec.generatedAt);
  const { ahuOffLps, volumeM3, outdoorPpm, calibratedAt } = rec.assumptions ?? {};
  if (!Number.isSafeInteger(t) || !Number.isSafeInteger(now) || t > now ||
      !finite(ahuOffLps) || ahuOffLps < 0 || !finite(volumeM3) || volumeM3 <= 0) return null;
  const rate = 3.6 * ahuOffLps / volumeM3;
  if (!finite(rate)) return null;
  const calibrated = parseTime(calibratedAt);
  return { t, ahuOffLps, volumeM3, rate, outdoorPpm: finite(outdoorPpm) && outdoorPpm > 0 ? outdoorPpm : null,
    calibrated: Number.isSafeInteger(calibrated) && calibrated <= t ? calibrated : null };
}

// Manual, local-only evidence. Require a match to one fitted interval, NOT
// the multi-night rate, the 22 L/s assumption or a damper position.
export function volumeFromMeasurement(study, measurement) {
  const { t, outdoorLps, confirmed } = measurement ?? {};
  if (confirmed !== true || !finite(outdoorLps) || outdoorLps <= 0) return null;
  const row = study?.fit.find(r => r.t === t && r.status === "fit");
  if (!row || !(row.rate > 0)) return null;
  const volume = 3.6 * outdoorLps / row.rate;
  if (!(volume > 0) || !finite(volume)) return null;
  const rates = [row.rate, row.lowerBgRate, row.higherBgRate];
  const sensitivity = rates.map(k => k > 0 ? 3.6 * outdoorLps / k : null);
  return { t, volume, outside: volume < 190 || volume > 280,
    range: sensitivity.every(finite) ? [Math.min(...sensitivity), Math.max(...sensitivity)] : null };
}

export function mixingCsv(study) {
  const { grid, method, minutes, model, fit, test } = study;
  const header = ["method", "site", "step_min", "horizon_min", "origin_utc", "target_utc", "phase",
    "status", "initial_ppm", "actual_ppm", "fit_sensors", "night_k_per_h", "k_at_bg_minus10", "k_at_bg_plus10",
    "train_floor_ppm", "train_k_per_h", "reference_k_per_h", "persistence_ppm", "reference_ppm", "candidate_ppm"];
  const rows = [...fit, ...test].map(r => [method.version, "ZB202", grid.stepMinutes, minutes,
    new Date(r.t).toISOString(), new Date(r.t + minutes * 60000).toISOString(), r.phase, r.status, r.initial, r.actual,
    r.votes ?? null, r.rate ?? null, r.lowerBgRate ?? null, r.higherBgRate ?? null, model.bg?.room ?? null,
    model.rate, method.referenceRate, r.active ? r.initial : null, r.reference ?? null, r.estimate ?? null]);
  return { header, rows };
}

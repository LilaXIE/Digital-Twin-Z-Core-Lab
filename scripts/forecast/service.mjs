// Serves the indoor-environment forecast inside the data bridge.
//
// Every 10 minutes it re-reads the last days from InfluxDB through the same 10-minute pipeline the
// model was trained on, issues a 24-hour forecast for each target, and replays the forecasts it
// would have issued over the past week against what was then measured. The replay gives the live
// accuracy shown on the page and drives the adaptive width of the prediction ranges; nothing has
// to be stored between restarts.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { AdaptiveLevel, BANDS, boundedRange, halfWidthFromTable } from "./conformal.mjs";
import { buildDataset } from "./dataset.mjs";
import { assembleDays, dateKeyOf, dayStartMs, fetchForecastDays, MAX_FORECAST_DAYS } from "./fetch-history.mjs";
import { pointScores, skill } from "./metrics.mjs";
import { dayType, inWorkHours } from "./grid.mjs";
import { HORIZONS, SLOT_MS, TARGETS, WINDOW_SLOTS, featureRow, makeContext, predictLevels, unpackTrees } from "./model.mjs";
import { fetchRecentOutdoor, outdoorSampler } from "./outdoor.mjs";
import { projectRoot } from "../strategy/config.mjs";

export const forecastDir = path.join(projectRoot, "data", "forecast");
const BUFFER_DAYS = 16; // one week back for the weekly input, plus a week of replay
const DAY_MS = 86400000;
const slotOf = ms => Math.floor(ms / SLOT_MS);
function canNarrow(error) {
  if (error instanceof AggregateError) return error.errors.length > 0 && error.errors.every(canNarrow);
  return [408, 413, 504].includes(error?.statusCode ?? error?.status) ||
    ["ETIMEDOUT", "ESOCKETTIMEDOUT"].includes(error?.code) || error?.name === "RequestTimedOutError";
}
const REPLAY_SLOTS = 7 * 144;
const REPLAY_STRIDE = 3; // one replayed forecast every 30 minutes
const TRACK_LEADS = [6, 18]; // lead times (slots) whose forecast-vs-measured curve is sent to the page
const finite = Number.isFinite;
const round = (value, digits) => (finite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null);
const SIMPLER = { boosted: "damped", ridge: "damped", damped: "damped", profile: "profile", persistence: "persistence" };

export async function loadForecastModel(dir = forecastDir) {
  const model = JSON.parse(await readFile(path.join(dir, "model.json"), "utf8"));
  let backtest = null;
  try { backtest = JSON.parse(await readFile(path.join(dir, "backtest.json"), "utf8")); } catch { /* accuracy table is optional */ }
  for (const entries of Object.values(model.targets)) for (const entry of entries) entry.fitted = { damping: entry.damping, ridge: entry.ridge, trees: unpackTrees(entry.trees) };
  return { model, backtest };
}

// How far the inputs of one target can be trusted right now.
//   good  fresh reading, input window nearly complete        → the level chosen by the backtest
//   fair  reading up to an hour old or window half empty     → learnt levels step down to "damped"
//   poor  reading up to three hours old                      → typical-day profile only
//   none  nothing usable                                     → no forecast
export function assessQuality(ds, target, nowIndex) {
  const measured = ds.measured[target];
  let origin = -1;
  for (let i = nowIndex; i >= Math.max(0, nowIndex - 18); i -= 1) if (finite(measured[i])) { origin = i; break; }
  if (origin < 0) return { grade: "none", origin: -1, ageMinutes: null, completeness: 0, sensors: null, sensorsTotal: null, spread: null };
  let present = 0;
  for (let i = origin - WINDOW_SLOTS + 1; i <= origin; i += 1) if (i >= 0 && finite(measured[i])) present += 1;
  const completeness = present / WINDOW_SLOTS;
  const ageMinutes = (nowIndex - origin) * 10;
  const grade = ageMinutes <= 20 && completeness >= 0.8 ? "good" : ageMinutes <= 60 && completeness >= 0.5 ? "fair" : "poor";
  const fresh = ds.sensorsFresh?.[target];
  return {
    grade, origin, ageMinutes, completeness: round(completeness, 2),
    sensors: fresh ? Math.max(fresh[origin], fresh[Math.max(0, origin - 1)]) : 1,
    sensorsTotal: fresh ? 5 : 1,
    spread: ds.sensorSpread?.[target] ? round(ds.sensorSpread[target][origin], 1) : null,
  };
}

export class ForecastService {
  constructor({ model, backtest, queryApi = null, bucket = "zb202_iot", now = () => Date.now(), fetchImpl = fetch, logger = console }) {
    Object.assign(this, { model, backtest, queryApi, bucket, now, fetchImpl, logger });
    this.days = new Map(); // dateKey → fetched day
    this.batchDays = MAX_FORECAST_DAYS;
    this.inFlight = null;
    this.outdoor = null; // { hours, fetchedAt }
    this.latest = null;
    this.listeners = new Set();
  }

  onForecast(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }

  firstDay(at = this.now()) { return dateKeyOf(at - (BUFFER_DAYS - 1) * DAY_MS); }

  async refreshData(nowMs = this.now()) {
    const first = this.firstDay(nowMs), last = dateKeyOf(nowMs), stop = dayStartMs(last);
    for (const key of this.days.keys()) if (key < first || key > last) this.days.delete(key);
    const needed = [];
    const final = start => nowMs > start + DAY_MS + 30 * 60000;
    for (let day = dayStartMs(first); day <= stop; day += DAY_MS) {
      // Refresh today and give yesterday a final pass after the late-report
      // allowance. A complete day between two gaps is never re-read.
      if (!final(day) || !this.days.get(dateKeyOf(day))?.complete) needed.push(day);
    }
    for (let i = 0; i < needed.length;) {
      let count = 1;
      while (count < this.batchDays && needed[i + count] === needed[i] + count * DAY_MS) count++;
      let days;
      try {
        days = await fetchForecastDays(this.queryApi, this.bucket, dateKeyOf(needed[i]), count, nowMs);
      } catch (error) {
        // Wide requests may exceed a deployment's size or time limit. Halve
        // their width down to a day. Never spin on rate limits or credentials.
        if (count === 1 || !canNarrow(error)) throw error;
        this.batchDays = Math.ceil(count / 2);
        continue;
      }
      for (const day of days) {
        day.complete = final(day.from);
        this.days.set(day.date, day);
      }
      i += count;
    }
  }

  async refreshOutdoor() {
    if (this.outdoor) {
      const age = this.now() - this.outdoor.fetchedAt;
      if (age >= 0 && age < 30 * 60000) return;
      if (age < 0) this.outdoor = null;
    }
    try { this.outdoor = { ...await fetchRecentOutdoor({ pastDays: BUFFER_DAYS + 1, forecastDays: 3, fetchImpl: this.fetchImpl }), fetchedAt: this.now() }; }
    catch (error) { this.logger.warn?.(`[Forecast] Outdoor data unavailable: ${error.message}`); }
  }

  dataset(at = this.now()) {
    return buildDataset(assembleDays((key) => this.days.get(key) || null, this.firstDay(at), dateKeyOf(at)));
  }

  tick() {
    // A second caller shares the result of the same update.
    this.inFlight ??= this.runTick().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  async runTick() {
    const start = this.now();
    const results = await Promise.allSettled([
      this.queryApi ? this.refreshData(start) : null,
      this.refreshOutdoor(),
    ]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    let issue = this.now();
    if (this.queryApi && slotOf(issue) !== slotOf(start)) {
      // Startup may cross midnight or close a new aggregate. Do not call a
      // partial window a measurement, or publish yesterday under today's date.
      await this.refreshData(issue);
      const end = this.now();
      if (slotOf(end) !== slotOf(issue)) throw new Error("Forecast history crossed another observation window");
      issue = end;
    }
    this.latest = this.compute(this.dataset(issue), issue);
    for (const listener of this.listeners) listener(this.latest);
    return this.latest;
  }

  // One forecast from origin index i: [{ h, t, value, level, work, entry }] or null.
  // `grade` steps the level down when the inputs are not fully trustworthy.
  forecastFrom(context, target, i, grade = "good") {
    const points = [];
    for (const entry of this.model.targets[target]) {
      const row = featureRow(context, target, i, entry.h);
      if (!row) return null;
      const levels = predictLevels(entry.fitted, row, TARGETS[target]);
      let level = grade === "good" ? entry.level : grade === "fair" ? SIMPLER[entry.level] : "profile";
      if (levels[level] === null) level = "damped";
      const t = context.ds.t[i] + entry.h * SLOT_MS;
      points.push({ h: entry.h, t, value: levels[level], level, work: inWorkHours(t), entry });
    }
    return points;
  }

  compute(ds, nowMs = this.now()) {
    const outdoor = this.outdoor ? Object.fromEntries(["temperature", "humidity", "solar", "pm25"].map((field) => [field, outdoorSampler(this.outdoor.hours, field)])) : null;
    const context = makeContext(ds, outdoor, ds.n, 6, this.model.profiles);
    // A feed entirely ahead of the clock has no closed slot. Do not fall back
    // to the final (future) row when the first future observation is index 0.
    const firstFuture = ds.t.findIndex((t) => t > nowMs);
    const nowIndex = firstFuture === -1 ? ds.n - 1 : firstFuture - 1;
    const targets = {};
    const outcomeTimes = new Set();
    for (const target of Object.keys(this.model.targets)) {
      const spec = TARGETS[target];
      const digits = spec.digits + 1;
      const quality = assessQuality(ds, target, nowIndex);
      const replay = this.replay(context, target, nowIndex);
      let points = [];
      if (quality.grade !== "none") {
        points = (this.forecastFrom(context, target, quality.origin, quality.grade) || []).filter((point) => point.t > nowMs).map((point) => {
          const item = { t: new Date(point.t).toISOString(), leadMinutes: Math.round((point.t - ds.t[quality.origin]) / 60000), value: round(point.value, digits), level: point.level };
          for (const band of BANDS) {
            const half = halfWidthFromTable(point.entry.ranges[point.level], point.work, replay.adaptive[point.h][band].current);
            item[`p${Math.round(band * 100)}`] = boundedRange(point.value, half, spec)?.map(v => round(v, digits)) ?? null;
          }
          return item;
        });
      }
      const history = [];
      for (let i = Math.max(0, nowIndex - 12 * 6); i <= nowIndex; i += 1) {
        if (!finite(ds.measured[target][i])) continue;
        history.push({ t: new Date(ds.t[i]).toISOString(), v: round(ds.measured[target][i], digits) });
        outcomeTimes.add(ds.t[i]);
      }
      for (const track of Object.values(replay.track)) for (const point of track) outcomeTimes.add(Date.parse(point.t));
      const { origin, ...qualityOut } = quality;
      targets[target] = {
        unit: spec.unit,
        now: origin >= 0 ? { t: new Date(ds.t[origin]).toISOString(), value: round(ds[target][origin], digits) } : null,
        quality: qualityOut,
        points, history,
        typical: typicalCurve(this.model.profiles[target], nowMs),
        live: replay.summary, track: replay.track,
        backtest: this.backtest?.targets?.[target]?.horizons || null,
      };
    }
    // Send a single optional status per already reported outcome. No raw seat
    // ID, event, count, future label or additional database read is required.
    const seatWindows = [];
    if (ds.closedSeats) for (let i = Math.max(0, nowIndex - 3 * 144); i <= nowIndex; i++) {
      if (outcomeTimes.has(ds.t[i])) seatWindows.push([ds.t[i], ds.closedSeats[i] ?? null]);
    }
    return {
      type: "forecast", generatedAt: new Date(nowMs).toISOString(),
      ...(seatWindows.length ? { seatWindows } : {}),
      model: { trainedAt: this.model.trainedAt, dataFrom: this.model.dataFrom, dataTo: this.model.dataTo, testWeeks: this.backtest?.folds?.length ?? null, inputWindowMinutes: WINDOW_SLOTS * 10, horizons: HORIZONS.map((h) => h * 10), bands: BANDS },
      outdoor: this.outdoor ? { source: "open-meteo", fetchedAt: new Date(this.outdoor.fetchedAt).toISOString() } : null,
      targets,
    };
  }

  // Replays the past week: every 30 minutes, the forecast the model gives from the data up to
  // then, scored against what was measured later. Returns the live error per lead time, the
  // adaptive range levels, and forecast-vs-measured curves for the page.
  replay(context, target, nowIndex) {
    const { ds } = context;
    const measured = ds.measured[target];
    const entries = this.model.targets[target];
    const adaptive = Object.fromEntries(entries.map((entry) => [entry.h, Object.fromEntries(BANDS.map((band) => [band, new AdaptiveLevel(band)]))]));
    const pairs = Object.fromEntries(entries.map((entry) => [entry.h, { model: [], naive: [], hits: 0, scored: 0 }]));
    const track = Object.fromEntries(TRACK_LEADS.map((h) => [h * 10, []]));
    const start = Math.max(1008 + WINDOW_SLOTS, nowIndex - REPLAY_SLOTS);
    // A three-hour outcome cannot influence the band issued half an hour later.
    // Horizons mature out of order, so settle by observation slot, not by issue.
    const pending = new Map();
    let cursor = start;
    function settleThrough(end) {
      for (; cursor <= end; cursor++) {
        for (const { level, hit } of pending.get(cursor) || []) level.update(hit);
        pending.delete(cursor);
      }
    }
    for (let i = start; i <= nowIndex; i += REPLAY_STRIDE) {
      settleThrough(i);
      if (!finite(measured[i])) continue;
      // Preserve the same quality fallback as a real forecast from this
      // measured origin. assessQuality reads only its preceding input window.
      const { grade } = assessQuality(ds, target, i);
      const points = this.forecastFrom(context, target, i, grade);
      if (!points) continue;
      for (const point of points) {
        const at = i + point.h;
        if (at > nowIndex || !finite(measured[at])) continue;
        const actual = measured[at];
        const state = adaptive[point.h];
        const bucket = pairs[point.h];
        const table = point.entry.ranges[point.level];
        bucket.model.push({ actual, predicted: point.value });
        bucket.naive.push({ actual, predicted: measured[i] });
        if (!pending.has(at)) pending.set(at, []);
        for (const band of BANDS) {
          const half = halfWidthFromTable(table, point.work, state[band].current);
          const interval = boundedRange(point.value, half, TARGETS[target]);
          const hit = interval && actual >= interval[0] && actual <= interval[1];
          if (interval) pending.get(at).push({ level: state[band], hit });
          if (band !== 0.8) continue;
          if (interval) { bucket.scored += 1; if (hit) bucket.hits += 1; }
          if (track[point.h * 10] && at >= nowIndex - 3 * 144) {
            track[point.h * 10].push({ t: new Date(ds.t[at]).toISOString(), predicted: round(point.value, 2),
              low: round(interval?.[0], 2), high: round(interval?.[1], 2), actual: round(actual, 2),
              ...(grade === "good" ? {} : { grade }) });
          }
        }
      }
    }
    settleThrough(nowIndex);
    const summary = entries.map((entry) => {
      const bucket = pairs[entry.h];
      const model = pointScores(bucket.model);
      const naive = pointScores(bucket.naive);
      return { minutes: entry.h * 10, samples: model.n, mae: round(model.mae, 3), bias: round(model.bias, 3), persistenceMae: round(naive.mae, 3), skill: round(skill(model.mae, naive.mae), 3), held80: bucket.scored ? round(bucket.hits / bucket.scored, 3) : null };
    });
    return { adaptive, summary, track };
  }
}

// The typical-day curve for the next 24 hours (every 30 minutes), drawn as a faint reference.
function typicalCurve(table, nowMs) {
  const points = [];
  for (let t = Math.ceil(nowMs / (3 * SLOT_MS)) * 3 * SLOT_MS; t <= nowMs + 24 * 3600000; t += 3 * SLOT_MS) {
    const { type, slot } = dayType(t);
    points.push({ t: new Date(t).toISOString(), v: Math.round(table[type][slot] * 100) / 100 });
  }
  return points;
}

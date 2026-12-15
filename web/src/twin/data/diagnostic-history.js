// Multi-day diagnostics use the public sensor-history read API, never the
// native 24 h room means. Flux aggregateWindow(fn:last) stamps each sample at
// the END of its window, not at the time the instrument actually reported it.
import { SITE } from "../config/site.js";
import { registry } from "./devices.js";

const HOUR = 3600000;
const DEVICES = [...SITE.envSensors, ...registry.devices
  .filter(d => d.model === "WS523" && !d.demoOnly).map(d => d.id).sort()];
const SOCKETS = DEVICES.filter(id => id.startsWith("WS523-"));
const sessions = new WeakMap();
const retries = [400, 800, 1600, 3200, 5000]; // allow a user-opened device chart to go first
const MAX_TIME_MS = 180000;
const fields = {
  co2: v => v > 0 && v <= 1e6,
  temperature: v => v >= -100 && v <= 100,
  humidity: v => v >= 0 && v <= 100,
  pm25: v => v >= 0,
  activePower: v => v >= 0,
};
const failure = code => Object.assign(new Error("Diagnostic history: " + code), { code });
const aborted = () => new DOMException("History request cancelled", "AbortError");

function plan(days) {
  if (days !== 7 && days !== 30) throw failure("unsupported");
  // scripts/sensor-history.mjs selects a spacing of ceil(hours × 3600 / 600) s.
  // Padding the week to 200 h gives 20-minute sample windows, matching the
  // WS523 reporting cycle. At the bridge's 720 h cap the grid is 72 minutes.
  const requestHours = days === 7 ? 200 : 720;
  const step = Math.ceil(requestHours * 3600 / 600) * 1000;
  const stop = Math.floor(Date.now() / step) * step;
  const start = stop - days * 24 * HOUR;
  return { days, hours: days * 24, requestHours, stepMinutes: step / 60000, start, stop, expected: (stop - start) / step };
}

function samples(points, key, from, stop, step) {
  if (!Array.isArray(points)) return [];
  const byTime = new Map();
  for (const point of points) {
    if (!point) continue;
    const { time, value } = point;
    if (!Number.isSafeInteger(time) || time % step || time > stop || time - step < from) continue;
    // Equal duplicates have no extra weight. Conflicting or invalid samples
    // invalidate this device & metric only, even if a third duplicate arrives.
    const valid = Number.isFinite(value) && value <= Number.MAX_SAFE_INTEGER && fields[key](value);
    const conflict = byTime.has(time) && byTime.get(time) !== value;
    byTime.set(time, valid && !conflict ? value : null);
  }
  return [...byTime].filter(([, v]) => v !== null).sort(([a], [b]) => a - b);
}

function extract(reply, id, result) {
  if (reply?.type !== "sensor-history" || reply.deviceId !== id || reply.hours !== result.requestHours) return "mismatch";
  const step = result.stepMinutes * 60000;
  // The first label can be grid-aligned despite representing a truncated
  // window. The service ends its rolling request on processing, no later than
  // receipt. Err on the side of dropping an uncertain first window if a slow
  // request straddled a boundary. Only a padded 7 d request can cover slot 1.
  const from = Math.max(result.start, Date.now() - result.requestHours * HOUR);
  const socket = SOCKETS.includes(id);
  const keys = socket ? ["activePower"] : ["co2", "temperature", "humidity"];
  if (id === "AM308-01") keys.push("pm25");
  const readings = {};
  for (const key of keys) {
    const series = samples(reply.trends?.[key], key, from, result.stop, step);
    if (series.length) readings[key] = series;
  }
  if (!Object.keys(readings).length) return "empty";
  if (socket) result.sockets[id] = readings.activePower;
  else result.sensors[id] = readings;
  return null;
}

function pause(delay, signal) {
  return new Promise(resolve => {
    const wake = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", wake);
      resolve();
    };
    const timer = setTimeout(wake, delay);
    signal.addEventListener("abort", wake, { once: true });
  });
}

async function readDevice(provider, id, result, job, deadline) {
  const { signal } = job.controller;
  for (let attempt = 0; ; attempt++) {
    if (signal.aborted) throw aborted();
    if (Date.now() >= deadline) return "timeout";
    if (provider.isOpen && !provider.isOpen()) return "offline";
    let reply;
    try {
      reply = await provider.requestDiagnosticSensor(id, result.requestHours, { force: job.force });
    } catch {
      return "request";
    }
    if (signal.aborted) throw aborted();
    if (!reply?.error) return extract(reply, id, result);
    if (!/busy/i.test(reply.error)) return ["offline", "timeout", "unsupported"].includes(reply.error) ? reply.error : "request";
    if (attempt === retries.length) return "busy";
    await pause(retries[attempt], signal);
  }
}

async function collect(provider, range, job) {
  const signal = job.controller.signal;
  const deadline = Date.now() + MAX_TIME_MS;
  const result = {
    ...range, kind: "sampled", aggregation: "last", sensors: {}, sockets: {},
    requiredSocketIds: [...SOCKETS], failed: [], failureReasons: {},
  };
  let offline = false;
  for (const [index, id] of DEVICES.entries()) {
    if (signal.aborted) throw aborted();
    job.progress = { done: index, total: DEVICES.length, deviceId: id };
    for (const listener of job.listeners) listener(job.progress);
    const error = offline ? "offline" : await readDevice(provider, id, result, job, deadline);
    if (error) {
      if (error === "offline") offline = true;
      result.failed.push(id);
      result.failureReasons[id] = error;
    }
  }
  if (signal.aborted) throw aborted();
  job.progress = { done: DEVICES.length, total: DEVICES.length, deviceId: null };
  for (const listener of job.listeners) listener(job.progress);
  if (result.failed.length === DEVICES.length) {
    const reasons = Object.values(result.failureReasons);
    throw failure(["offline", "timeout", "busy", "unsupported", "request", "mismatch"].find(code => reasons.includes(code)) || "empty");
  }
  result.socketGroupComplete = SOCKETS.every(id => result.sockets[id]?.length > 0);
  result.capturedAt = new Date().toISOString();
  return result;
}

// An aborted viewer detaches immediately. A sent query has no cancel command:
// drain that single reply (or timeout) before starting another on this bridge.
function subscribe(job, signal, onProgress) {
  return new Promise((resolve, reject) => {
    const listener = progress => {
      try { onProgress?.(progress); } catch { /* a view must not interrupt shared work */ }
    };
    const cleanup = () => {
      job.listeners.delete(listener);
      signal?.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      cleanup();
      if (!job.listeners.size) job.controller.abort();
      reject(aborted());
    };
    job.listeners.add(listener);
    signal?.addEventListener("abort", cancel, { once: true });
    if (job.progress) listener(job.progress);
    job.promise.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
  });
}

// One serial queue per provider, deduplicated within each closed range.
// Cache complete batches only, in memory, at most one per supported duration.
export async function loadRange(provider, days, { onProgress, force = false, signal } = {}) {
  if (signal?.aborted) throw aborted();
  if (provider?.kind !== "live" || typeof provider.requestDiagnosticSensor !== "function") throw failure("unsupported");
  const range = plan(days);
  if (!sessions.has(provider)) sessions.set(provider, { saved: new Map(), jobs: new Map(), tail: Promise.resolve() });
  const state = sessions.get(provider);
  const key = days + "/" + range.stop;
  const active = state.jobs.get(key);
  if (active && !active.controller.signal.aborted && (!force || active.force)) return subscribe(active, signal, onProgress);
  const saved = state.saved.get(days);
  if (!force && saved?.stop === range.stop && Date.now() - Date.parse(saved.capturedAt) < 600000) {
    onProgress?.({ done: DEVICES.length, total: DEVICES.length, deviceId: null });
    return saved;
  }
  state.saved.delete(days);
  const job = { listeners: new Set(), controller: new AbortController(), force };
  state.jobs.set(key, job);
  job.promise = state.tail.then(() => collect(provider, range, job)).then(result => {
    if (state.jobs.get(key) === job && !job.controller.signal.aborted && !result.failed.length) state.saved.set(days, result);
    return result;
  }).finally(() => {
    if (state.jobs.get(key) === job) state.jobs.delete(key);
  });
  state.tail = job.promise.then(() => {}, () => {});
  return subscribe(job, signal, onProgress);
}

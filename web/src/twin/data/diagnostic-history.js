// Multi-day diagnostics use the public sensor-history read API, never the
// native 24 h room means. Flux aggregateWindow(fn:last) stamps each sample at
// the END of its window, not at the time the instrument actually reported it.
import { SITE } from "../config/site.js";
import { registry } from "./devices.js";
import { historyGrid, unpackGrid, validSample } from "../../shared/history-grid.js";

const HOUR = 3600000;
const DEVICES = [...SITE.envSensors, ...registry.devices
  .filter(d => d.model === "WS523" && !d.demoOnly).map(d => d.id).sort()];
const SOCKETS = DEVICES.filter(id => id.startsWith("WS523-"));
const sessions = new WeakMap();
const retries = [400, 800, 1600, 3200, 5000]; // allow a user-opened device chart to go first
const MAX_TIME_MS = 180000;
const failure = code => Object.assign(new Error("Diagnostic history: " + code), { code });
const aborted = () => new DOMException("History request cancelled", "AbortError");

function plan(days) {
  const range = historyGrid(days);
  if (!range) throw failure("unsupported");
  return range;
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
    const valid = validSample(key,value);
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

const PARTICLE = "AM308-01";
const AIR_FIRST = DEVICES.includes(PARTICLE) ? [PARTICLE,...DEVICES.filter(id => id !== PARTICLE)] : DEVICES;
const PLUGS_FIRST = [...SOCKETS, ...AIR_FIRST.filter(id => !SOCKETS.includes(id))];
const TTL = 10 * 60 * 1000;
const fresh = (record, stop) => {
  const age = Date.now() - record?.since;
  return record?.stop === stop && age >= 0 && age < TTL;
};

// Never interrupt a query on the bridge. The currently selected metric only
// changes the order of devices that have not been sent yet.
function orderFor(priority) {
  let metric;
  try { metric = typeof priority === "function" ? priority() : priority; }
  catch { return DEVICES; }
  if (metric === "watts") return PLUGS_FIRST;
  return ["pm25","co2","temp","rh"].includes(metric) ? AIR_FIRST : DEVICES;
}

// Missing channels (e.g. AM308 without PM) require a fresh request. Natural
// gaps within a valid series are retained exactly as received.
function completeSensor(id, readings) {
  return readings?.co2?.length && readings.temperature?.length && readings.humidity?.length &&
    (id !== PARTICLE || readings.pm25?.length);
}

function saveInterrupted(state, result, since) {
  const sensors = {}, sockets = {};
  for (const [id, readings] of Object.entries(result.sensors)) {
    if (completeSensor(id,readings)) sensors[id] = readings;
  }
  for (const [id, values] of Object.entries(result.sockets)) if (values.length) sockets[id] = values;
  if (Object.keys(sensors).length || Object.keys(sockets).length) {
    state.paused.set(result.days, { stop:result.stop, since, sensors, sockets });
  }
}

// Previews are a separate channel. The resolved history always represents a
// finished batch, including explicit failures. Nothing in the preview is a
// substitute for missing contributors to a room median or a plug total.
function preparePreviews(job, range, result) {
  const { sensors, sockets } = result;
  const offer = (group, metrics, readings, plugs = {}) => {
    if (!metrics.length || job.previews.has(group)) return;
    const history = { ...range, kind:"sampled", aggregation:"last", preview:true,
      sensors:readings, sockets:plugs, requiredSocketIds:[...SOCKETS] };
    job.previews.set(group,{ metrics, history });
  };
  const pm = sensors[PARTICLE]?.pm25;
  if (pm?.length) offer("pm25", ["pm25"], { [PARTICLE]:{pm25:pm} });
  if (SITE.envSensors.every(id => sensors[id])) {
    const channels = { co2:"co2", temp:"temperature", rh:"humidity" };
    const ready = Object.keys(channels).filter(key => SITE.envSensors.every(id => sensors[id][channels[key]]?.length));
    offer("room", ready, { ...sensors });
  }
  if (SOCKETS.every(id => sockets[id]?.length)) offer("plugs", ["watts"], {}, { ...sockets });
}

async function collect(provider, range, job, state) {
  const signal = job.controller.signal;
  if (signal.aborted) throw aborted();
  const deadline = Date.now() + MAX_TIME_MS;
  // Check at the head of the serial queue: a cancelled predecessor might
  // still be draining its single outstanding bridge response at enqueue time.
  // Batch support is opt-in on each connection. A fallback starts from the
  // original closed boundary and never splices an invalid batch into a curve.
  if (provider.supportsHistoryGrid?.() && provider.requestDiagnosticRange) {
    job.progress={batch:true,done:0,total:DEVICES.length,deviceId:null,failed:[],remaining:[]};
    for (const listener of job.listeners) listener(job.progress);
    if (signal.aborted) throw aborted();
    let packet;
    try { packet=await provider.requestDiagnosticRange(range.days,range.stop,{force:job.force}); }
    catch { /* a legacy relay can still serve the individual histories */ }
    if (signal.aborted) throw aborted();
    const bundle=job.force && packet?.cached ? null : unpackGrid(packet,range);
    if (bundle) {
      state.paused.delete(range.days);
      job.since=Date.now();
      job.progress={batch:false,done:DEVICES.length,total:DEVICES.length,deviceId:null,remaining:[],
        failed:[],reused:packet.cached?DEVICES.length:0};
      for (const listener of job.listeners) listener(job.progress);
      return bundle;
    }
  }
  const previous = state.paused.get(range.days);
  state.paused.delete(range.days);
  const resume = !job.force && fresh(previous, range.stop) ? previous : null;
  job.since = resume?.since ?? Date.now();
  const result = {
    ...range, kind:"sampled", aggregation:"last", sensors:{ ...resume?.sensors }, sockets:{ ...resume?.sockets },
    requiredSocketIds:[...SOCKETS], failed:[], failureReasons:{},
  };
  const pending = new Set(DEVICES.filter(id => !result.sensors[id] && !result.sockets[id]));
  const reused = DEVICES.length - pending.size;
  const notify = remaining => {
    // CO₂ studies require all five environmental devices and no plugs.
    // Deliver a separate, closed air-only record without promoting any
    // preview or saving it as a complete room + power history.
    if(!job.air && SITE.envSensors.every(id=>result.sensors[id]?.co2?.length)){
      job.air={...range,kind:"sampled",aggregation:"last",scope:"air",
        sensors:{...result.sensors},failed:[],capturedAt:new Date(Date.now()).toISOString()};
    }
    if (remaining.length) preparePreviews(job,range,result);
    job.progress = { batch:false, done:DEVICES.length - remaining.length, total:DEVICES.length, deviceId:remaining[0] || null,
      remaining:remaining.slice(1), failed:[...result.failed], reused,
      airDone:SITE.envSensors.filter(id=>!pending.has(id)).length };
    for (const listener of job.listeners) listener(job.progress);
  };
  let offline = false;
  try {
    while (pending.size) {
      if (signal.aborted) throw aborted();
      const remaining = orderFor(job.priority).filter(id => pending.has(id));
      const id = remaining[0];
      notify(remaining);
      if (signal.aborted) throw aborted();
      const error = offline ? "offline" : await readDevice(provider, id, result, job, deadline);
      pending.delete(id);
      if (error) {
        if (error === "offline") offline = true;
        result.failed.push(id);
        result.failureReasons[id] = error;
      }
    }
    if (signal.aborted) throw aborted();
    notify([]);
    if (result.failed.length === DEVICES.length) {
      const reasons = Object.values(result.failureReasons);
      throw failure(["offline","timeout","busy","unsupported","request","mismatch"].find(code => reasons.includes(code)) || "empty");
    }
    result.socketGroupComplete = SOCKETS.every(id => result.sockets[id]?.length > 0);
    result.capturedAt = new Date(Date.now()).toISOString();
    return result;
  } finally {
    if (signal.aborted && !job.force) saveInterrupted(state,result,job.since);
  }
}

// An aborted viewer detaches immediately. A sent query has no cancel command:
// drain that single reply (or timeout) before starting another on this bridge.
function subscribe(job, signal, onProgress, onPreview,airOnly) {
  return new Promise((resolve, reject) => {
    const seen = new Set();
    const listener = progress => {
      if (onPreview) for (const [group, preview] of job.previews) {
        if (seen.has(group) || signal?.aborted) continue;
        seen.add(group);
        try { onPreview(preview); } catch { /* optional preview, final data unaffected */ }
      }
      if (signal?.aborted) return;
      try { onProgress?.(airOnly ? {...progress,total:SITE.envSensors.length,done:progress.airDone??0} : progress); } catch { /* a view must not interrupt shared work */ }
      if (airOnly && job.air && !signal?.aborted) {
        cleanup();
        resolve(job.air);
        // Leave a concurrent diagnostics / assistant subscriber running.
        if(!job.listeners.size && progress.done<progress.total) job.controller.abort();
      }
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
// All caches are per-provider, in memory only, one closed window per duration.
// Failed batches are never cached. A cancelled batch may contribute individual
// previously validated responses to the next attempt at that exact window.
export async function loadRange(provider, days, { onProgress, onPreview, priority, force = false, signal,airOnly=false } = {}) {
  if (signal?.aborted) throw aborted();
  if (provider?.kind !== "live" || typeof provider.requestDiagnosticSensor !== "function") throw failure("unsupported");
  const range = plan(days);
  if (!sessions.has(provider)) sessions.set(provider, { saved: new Map(), paused: new Map(), jobs: new Map(), tail: Promise.resolve() });
  const state = sessions.get(provider);
  const key = days + "/" + range.stop;
  const active = state.jobs.get(key);
  if (active && !active.controller.signal.aborted && (!force || active.force)) {
    active.priority ??= priority;
    return subscribe(active, signal, onProgress, onPreview,airOnly);
  }
  const saved = state.saved.get(days);
  if (!force && fresh(saved, range.stop)) {
    try {
      onProgress?.({ done:DEVICES.length, total:DEVICES.length, deviceId:null, remaining:[], failed:[], reused:DEVICES.length });
    } catch { /* a detached progress view cannot invalidate the saved data */ }
    if (signal?.aborted) throw aborted();
    return saved.history;
  }
  state.saved.delete(days);
  const job = { listeners:new Set(), previews:new Map(), controller:new AbortController(), force, priority };
  state.jobs.set(key, job);
  job.promise = state.tail.then(() => collect(provider, range, job, state)).then(result => {
    if (state.jobs.get(key) === job && !job.controller.signal.aborted && !result.failed.length &&
        result.socketGroupComplete && SITE.envSensors.every(id=>completeSensor(id,result.sensors[id]))) {
      state.saved.set(days,{ stop:range.stop, since:job.since, history:result });
    }
    return result;
  }).finally(() => {
    if (state.jobs.get(key) === job) state.jobs.delete(key);
  });
  state.tail = job.promise.then(() => {}, () => {});
  return subscribe(job, signal, onProgress, onPreview,airOnly);
}

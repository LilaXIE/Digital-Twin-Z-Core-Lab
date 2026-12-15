import { SITE } from "../twin/config/site.js";
import { registry } from "../twin/data/devices.js";

const HK = 8 * 3600000;
const fields = { co2: "co2", temp: "temperature", rh: "humidity", pm25: "pm25" };
const valid = {
  co2: v => v > 0 && v <= 1e6,
  temp: v => v >= -100 && v <= 100,
  rh: v => v >= 0 && v <= 100,
  pm25: v => v >= 0,
  watts: v => v >= 0,
};

// Flux aggregateWindow timestamps denote bucket ends. Demo observations are
// instantaneous, so they must never acquire a synthetic observation duration.
function windowMs(history, simulated) {
  const step = history?.stepMinutes;
  if (simulated) return 0;
  if (history?.kind === "sampled" && history.aggregation === "last" && step === 72) return step * 60000;
  return Number.isInteger(step) && step > 0 && step <= 60 ? step * 60000 : null;
}

// A duplicate must not change the median's sensor weighting. A conflict makes
// just that device and metric unavailable at that timestamp.
function index(history, key, shift, now) {
  const required = history.requiredSocketIds ?? (shift && Number.isFinite(history.completedThrough)
    ? registry.devices.filter(d => d.model === "WS523" && !d.demoOnly).map(d => d.id) : null);
  const entries = key === "watts" ? (required?.map(id=>[id,history.sockets?.[id] || []]) || Object.entries(history.sockets || {}))
    : SITE.envSensors.map(id => [id, history.sensors?.[id]?.[fields[key]]]);
  const series = new Map();
  for (const [id, samples] of entries) {
    if (!Array.isArray(samples)) continue;
    const readings = new Map();
    for (const pair of samples) {
      if (!Array.isArray(pair)) continue;
      const [t, v] = pair;
      if (!Number.isSafeInteger(t) || t > now || t > history.stop || t - shift < history.start) continue;
      if (shift && t % shift !== 0) continue;
      const good = Number.isFinite(v) && v <= Number.MAX_SAFE_INTEGER && valid[key](v);
      const conflict = readings.has(t) && readings.get(t) !== v;
      readings.set(t, good && !conflict ? v : null);
    }
    if (readings.size || (key === "watts" && required?.includes(id))) series.set(id, readings);
  }
  return series;
}

function readingsAt(series, t, complete) {
  const list = [];
  for (const [id, readings] of series) {
    const value = readings.get(t);
    if (value != null) list.push({ id, value });
    else if (complete) return [];
  }
  return list;
}

// t is an engine wall-clock timestamp (UTC fields encode Hong Kong time).
// Never associate a nearest sample, current reading or guessed device.
export function sourceAt(history, key, t, simulated = false, now = Date.now()) {
  const shift = windowMs(history, simulated);
  if (!history || history.error || shift === null || !Object.hasOwn(valid, key) || !Number.isFinite(t)) return [];
  return readingsAt(index(history, key, shift, Math.min(now,history.completedThrough ?? now)), t - HK + shift, key === "watts");
}

export function makeSnapshot(history, roomSeries, simulated, now = Date.now()) {
  const shift = windowMs(history, simulated);
  if (!history || history.error || shift === null) return null;
  const sources = { co2: [], temp: [], rh: [], pm25: [], watts: [] };
  const cols = new Map(), stamps = new Set(), sensors = {};
  const missingPlugs = new Map(), membership = new Map();
  // Use the entire requested range including missing first/last windows. Only
  // materialise time labels, never values. Bound the grid before iterating.
  now = Math.min(now, history.completedThrough ?? now);
  const end = Math.min(history.stop, Math.floor(now / shift) * shift);
  if (shift && Number.isSafeInteger(history.start) && Number.isSafeInteger(end)
      && history.start % shift === 0 && end % shift === 0 && (end-history.start)/shift <= 1500) {
    for(let t=history.start+shift; t<=end; t+=shift) stamps.add(t);
  }
  for (const key of Object.keys(sources)) {
    const series = index(history, key, shift, now);
    if (!series.size) continue;
    const values = new Map();
    for (const [id, readings] of series) {
      for (const t of readings.keys()) stamps.add(t);
      const good = [...readings].filter(([, v]) => v !== null);
      if (good.length) sources[key].push(id);
      if (key !== "watts") (sensors[id] ||= {})[fields[key]] = good;
    }
    for(const t of stamps){
      const wall = t-shift+HK;
      if (!membership.has(wall)) membership.set(wall,{});
      membership.get(wall)[key] = readingsAt(series,t,false).map(v=>v.id).sort().join("|");
    }
    if (key === "watts") {
      for (const t of stamps) {
        const contributors = readingsAt(series, t, true);
        // A changing device count is never treated as a reduction in load.
        if (contributors.length) values.set(t, +contributors.reduce((sum, r) => sum + r.value, 0).toFixed(3));
        else missingPlugs.set(t - shift + HK, [...series].filter(([, readings]) => readings.get(t) == null).map(([id]) => id));
      }
    } else {
      for (const { t, v } of roomSeries({ sensors }, fields[key])) {
        if (Number.isFinite(v)) values.set(t, v);
      }
    }
    cols.set(key, values);
  }
  const times = [...stamps].sort((a, b) => a - b);
  if (times.length < 2 || ![...cols.values()].some(col => col.size)) return null;
  const stamp = t => new Date(t - shift + HK).toISOString().slice(0, 16).replace("T", " ");
  const lines = [["timestamp", ...cols.keys()].join(",")];
  for (const t of times) lines.push([stamp(t), ...Array.from(cols.values(), s => s.get(t) ?? "")].join(","));
  const unreportedSockets = registry.devices
    .filter(d => d.model === "WS523" && !d.demoOnly && !sources.watts.includes(d.id)).map(d => d.id);
  return {
    text: lines.join("\r\n"), simulated, sources, sockets: sources.watts.length, unreportedSockets, missingPlugs, membership,
    stepMinutes: shift ? history.stepMinutes : undefined,
  };
}

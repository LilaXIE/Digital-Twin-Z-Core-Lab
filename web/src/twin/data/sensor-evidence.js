// Inspection is read-only. No check here changes the room representative,
// replaces a sample, controls equipment or certifies a sensor as reliable.
import { SITE, thresholds } from "../config/site.js";
import { inspectWindow, joinParticles, validValue } from "./sensor-window.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const referenceFields = new Set(["co2", "temperature", "humidity"]);
const constantChecks = new Set([...referenceFields, "pm25", "pm10"]);
const periodic = {
  AM103: ["co2", "temperature", "humidity"],
  AM308: ["co2", "temperature", "humidity", "pm25", "pm10", "tvoc", "pressure", "light"],
  WS302: ["noiseLaeq", "noiseLai", "noiseLaiMax"],
  WS523: ["activePower", "current", "voltage", "powerConsumption", "powerFactor"],
};
const median = values => {
  const ordered = [...values].sort((a, b) => a - b);
  const i = ordered.length >> 1;
  return ordered.length % 2 ? ordered[i] : (ordered[i - 1] + ordered[i]) / 2;
};

export const CHECKS = Object.freeze({
  comparisonMs: 5 * MINUTE, minPeers: 2, flatMs: 2 * HOUR, minFlat: 6,
  gapFactor: 1.5, clockTolerance: MINUTE,
});

// A recent packet for the device need not contain the selected channel.
function channel(snapshot, key, now, online) {
  const at = snapshot?.metricUpdatedAt?.[key];
  const value = snapshot?.values?.[key];
  const validTime = Number.isFinite(at) && at > 0 && at <= 8.64e15 - 28800000;
  const status = value == null ? "missing"
    : !validTime ? "undated"
    : at > now + CHECKS.clockTolerance ? "future"
    : !validValue(key, value) ? "invalid"
    : !online ? "offline"
    : now - at > SITE.staleAfterMs ? "stale" : "recent";
  return { at: validTime ? at : null, value: Number.isFinite(value) ? value : null, status };
}

// Only compare the other configured room probes. The target does not vote
// for itself. The room median may use different sensors and different times.
export function peerReview({ deviceId, key, live, peers = [], unit, now }) {
  if (!referenceFields.has(key) || !SITE.envSensors.includes(deviceId)) return null;
  const rows = [];
  const seen = new Set([deviceId]);
  if (live.status === "recent") {
    for (const peer of peers) {
      if (!SITE.envSensors.includes(peer.id) || seen.has(peer.id) || !peer.online ||
          (peer.unit && unit && peer.unit !== unit)) continue;
      if (key === "co2" && ["suspect", "stale"].includes(peer.health?.state)) continue;
      const other = channel(peer.snapshot, key, now, peer.online);
      if (other.status !== "recent" || Math.abs(live.at - other.at) > CHECKS.comparisonMs) continue;
      seen.add(peer.id);
      rows.push({ id: peer.id, at: other.at, value: other.value });
    }
  }
  const center = rows.length >= CHECKS.minPeers ? median(rows.map(row => row.value)) : null;
  return { rows, center, delta: center == null ? null : live.value - center };
}

// Use the 24 h uplink interval as context, not as proof of the channel's
// completeness. A channel can report less often. Without an uplink estimate
// we require at least four intervals, with 75% close to their median.
function cadence(rows, intervalMinutes, binMs) {
  const good = rows.filter(point => point.code === "valid");
  const diffs = good.slice(1).map((row, i) => row.t - good[i].t);
  const uplink = Number.isFinite(intervalMinutes) && intervalMinutes > 0 && intervalMinutes <= 30
    ? intervalMinutes * MINUTE : 0;
  let inferred = 0;
  if (diffs.length >= 4) {
    const center = median(diffs);
    const margin = Math.max(center * 0.2, Math.min(binMs, center * 0.5));
    const similar = diffs.filter(d => Math.abs(d - center) <= margin).length;
    if (similar >= 0.75 * diffs.length) inferred = center;
  }
  const nominal = Math.max(uplink, inferred);
  if (!nominal) return null;
  const stepMs = Math.max(binMs, nominal);
  // If reports arrive every 10 minutes and the bin is 9 minutes, an 18 min
  // difference between labels can be ordinary rounding to the next bin.
  const limitMs = Math.max(stepMs * CHECKS.gapFactor, Math.ceil(nominal / binMs) * binMs);
  return { stepMs, limitMs, source: binMs >= nominal ? "bucket" : uplink >= inferred ? "uplink" : "observed" };
}

function intervals(rows, cadence, start, end, key) {
  let previous = start, run = null, flat = null, longest = null;
  const gaps = [];
  function observe(t) {
    const ms = t - previous;
    if (ms > cadence.limitMs) {
      const gap = { from: previous, to: t, ms };
      gaps.push(gap);
      if (!longest || longest.ms < ms) longest = gap;
      run = null;
    }
    previous = t;
  }
  for (const row of rows) {
    if (row.code !== "valid") { run = null; continue; }
    observe(row.t);
    if (!constantChecks.has(key)) continue;
    if (!run || run.v !== row.v) run = { from: row.t, to: row.t, v: row.v, count: 0 };
    run.count++;
    run.to = row.t;
    const span = run.to - run.from;
    if (span >= CHECKS.flatMs && run.count >= CHECKS.minFlat && (!flat || span >= flat.to - flat.from)) flat = run;
  }
  observe(end);
  return { gaps, longest, flat };
}

// Units from device metadata may use the two Unicode micro signs or ASCII.
// Omitted options use ZB202's canonical PM units. An explicitly empty,
// missing or incompatible unit from device metadata cannot be compared.
const particleUnit = unit => unit === undefined || (typeof unit === "string" && /^[µμu]g\/m(?:³|3|\^3)$/i.test(unit.replaceAll(" ", "")));

function reviewHistory({ deviceId, key, hours, history, now, intervalMinutes, units }) {
  if (!history || history.deviceId !== deviceId || history.hours !== hours ||
      !Number.isInteger(hours) || hours < 1 || hours > 720) return { status: "unavailable" };
  if (history.loading) return { status: "loading" };
  if (history.error || !history.trends || typeof history.trends !== "object" || Array.isArray(history.trends))
    return { status: "failed" };
  const end = history.asOf;
  if (!Number.isFinite(end) || end <= 0 || end > now + CHECKS.clockTolerance) return { status: "unavailable" };
  const isParticle = key === "pm25" || key === "pm10";
  const fields = isParticle ? ["pm25", "pm10"] : [key];
  if (fields.some(name => Object.hasOwn(history.trends, name) && !Array.isArray(history.trends[name])))
    return { status: "failed" };
  const start = end - hours * HOUR;
  const binMs = 1000 * Math.ceil(hours * 3600 / 600); // scripts/sensor-history.mjs
  const field = inspectWindow(history.trends, key, start, end);
  const regular = periodic[deviceId.split("-")[0]]?.includes(key) ?? false;
  const pace = regular && field.valid ? cadence(field.rows, intervalMinutes, binMs) : null;
  const runs = pace ? intervals(field.rows, pace, start, end, key) : { gaps: [], longest: null, flat: null };
  let pair = null;
  if (isParticle) {
    const otherKey = key === "pm25" ? "pm10" : "pm25";
    const other = inspectWindow(history.trends, otherKey, start, end);
    const unitsMatch = particleUnit(units.pm25) && particleUnit(units.pm10);
    if (unitsMatch) {
      pair = key === "pm25" ? joinParticles(field, other) : joinParticles(other, field);
      pair.other = other;
    } else pair = { unitMismatch: true };
  }
  return { status: "ready", start, end, binMs, regular, pace, ...runs, field, pair };
}

function co2Info({ snapshot, calibration, health, deviceId }, live) {
  const correction = snapshot?.corrections?.co2;
  const offset = calibration?.offsets?.[deviceId] ?? correction?.offsetPpm;
  const known = Number.isFinite(offset);
  const raw = correction?.raw;
  // Corrections can outlive their associated packet in the live store.
  // Never present the previous raw value as proof of a new correction.
  const verified = known && Number.isFinite(raw) && correction.offsetPpm === offset &&
    Math.round(raw - offset) === live.value;
  return {
    offset: known ? offset : null, raw: verified ? raw : null, calibratedAt: calibration?.calibratedAt,
    suspect: health?.state === "suspect", reasons: Array.isArray(health?.reasons) ? health.reasons : [],
    checkedAt: Number.isFinite(health?.at) && health.at > 0 && health.at <= 8.64e15 - 28800000 ? health.at : null,
  };
}

export function sensorEvidence(options) {
  const { deviceId, key, snapshot, online, now = Date.now(), units = {} } = options;
  const live = channel(snapshot, key, now, online);
  const reference = peerReview({ deviceId, key, live, peers: options.peers, unit: units[key], now });
  const calibration = key === "co2" ? co2Info(options, live) : null;
  // Matching window ends are weaker evidence than matching packet times.
  // Only show another live field alongside the target if both timestamps
  // agree exactly. An unrelated fresh uplink cannot refresh either field.
  const isParticle = key === "pm25" || key === "pm10";
  const otherKey = key === "pm25" ? "pm10" : "pm25";
  const other = isParticle ? channel(snapshot, otherKey, now, online) : null;
  const companion = live.status === "recent" && other?.status === "recent" &&
    live.at === other.at && particleUnit(units.pm25) && particleUnit(units.pm10)
    ? { key: otherKey, value: other.value } : null;
  const fine = key === "pm25" ? live : companion?.key === "pm25" ? other : null;
  const reversedNow = Boolean(companion && fine.value > (key === "pm25" ? companion.value : live.value));
  const raised = fine?.status === "recent" && particleUnit(units.pm25) && fine.value > thresholds.pm25.poorAbove;
  const history = reviewHistory({ ...options, units, now });
  return { deviceId, key, live, history, reference, calibration, raised, companion, reversedNow };
}

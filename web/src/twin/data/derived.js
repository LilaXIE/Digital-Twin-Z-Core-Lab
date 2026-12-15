// Values derived from the active dataset: room representative values, statuses, occupancy, alarms.
// During a replay the replay values take precedence (data/replay.js fills ui.replay).
import { validValue } from "./sensor-window.js";
import { SITE, isWorkingTime, thresholds } from "../config/site.js";
import { data, alarmStates } from "./store.js";
import { deviceById, deviceStatusFromValues, registry } from "./devices.js";
import { settings, ui } from "../state.js";

const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const now = () => (ui.replay ? ui.replay.t : Date.now());
const PARTICLE_SENSOR = "AM308-01";

export function deviceStatus(id, dataset = data()) {
  if (dataset.faults?.has(id)) return "fault";
  if (dataset.offline?.has(id)) return "offline";
  const snapshot = dataset.snapshots.get(id);
  if (!snapshot?.updatedAt) return "unavailable";
  if (dataset.kind === "live" && dataset.connection.known && !dataset.connection.connected) return "unavailable";
  const device = deviceById(id);
  return device ? deviceStatusFromValues(device, snapshot.values) : snapshot.status;
}

export const isOnline = (id) => deviceState(id).online;

export function isStale(timeMs, at = Date.now()) {
  return !Number.isFinite(timeMs) || at - timeMs > SITE.staleAfterMs;
}

export function sensorReading(id, key) {
  if (ui.replay) {
    const value = ui.replay.sensors?.[id]?.[key];
    if (value !== undefined) return { value, at: ui.replay.t, stale: value === null, replay: true };
    if (["co2", "temperature", "humidity", "activePower", "socketStatus", "pm2_5", "pm25", "pm10"].includes(key)) return { value: null, at: ui.replay.t, stale: true, replay: true };
  }
  const dataset = data();
  if (dataset.offline?.has(id)) return { value: null, at: null, stale: true };
  const snapshot = dataset.snapshots.get(id);
  const value = snapshot?.values[key];
  const at = snapshot?.metricUpdatedAt[key] ?? null;
  return { value: validValue(key, value) ? value : null, at, stale: isStale(at) || at > Date.now() + 60000 };
}

// How long a device may stay silent before it counts as offline. Periodic sensors report every few
// minutes; seats, doors and the leak sensor report on events plus a slow heartbeat. When the bridge's
// data-health report knows a device's real interval, three missed reports is the limit.
const PERIODIC = ["AM103", "AM308", "WS302", "WS523"];
export function silenceLimitMs(device) {
  const interval = data().deviceHealth?.devices?.[device.id]?.intervalMinutes;
  if (Number.isFinite(interval) && interval > 0) return Math.max(30, interval * 3) * 60000;
  return PERIODIC.includes(device.model) ? 30 * 60000 : 24 * 3600000;
}

// The one state of a device, used by every page (device list, sensor sheet, scene marker, socket tiles),
// so a device never looks online in one place and offline in another.
//   level: good | idle | caution | poor | offline · key: i18n text · online: reporting now · on: socket relay
export function deviceState(id) {
  const device = deviceById(id);
  const status = deviceStatus(id);
  const snapshot = data().snapshots.get(id);
  const lastAt = snapshot?.updatedAt || null;
  const base = { lastAt, on: null };
  if (status === "fault") return { ...base, level: "poor", key: "statusFault", online: true };
  if (status === "offline") return { ...base, level: "offline", key: "statusOffline", online: false };
  if (status === "unavailable") return { ...base, level: "offline", key: lastAt ? "statusNoSource" : "statusNoData", online: false };
  if (device && Date.now() - lastAt > silenceLimitMs(device)) return { ...base, level: "offline", key: "statusSilent", online: false };
  if (isSuspect(id)) return { ...base, level: "caution", key: "readingSuspect", online: true };
  if (device?.model === "WS523") {
    // Green only when the socket's own latest report in InfluxDB (socketStatus) says its relay is on.
    const relay = snapshot?.values.socketStatus;
    const stamp = snapshot?.metricUpdatedAt?.socketStatus;
    const fresh = Number.isFinite(stamp) && stamp <= Date.now() && Date.now() - stamp <= silenceLimitMs(device);
    const on = fresh && (relay === 0 || relay === 1) ? relay === 1 : null;
    if (on !== true) return { ...base, level: "idle", key: on === false ? "socketOffState" : "statusNormal", online: true, on };
    return { ...base, level: "good", key: "socketOnState", online: true, on };
  }
  return { ...base, level: "good", key: "statusNormal", online: true };
}

// CO₂ health from the bridge (scripts/co2-quality.mjs): { state: "ok" | "suspect" | "stale", reasons }.
export function sensorHealth(id) {
  const dataset = data();
  return dataset.kind === "live" ? dataset.sensorHealth?.sensors?.[id] || null : null;
}
export const isSuspect = (id) => sensorHealth(id)?.state === "suspect";

// Room value = median of the five environment sensors (CO₂ already offset-corrected by the bridge);
// fresh readings win over stale ones, and CO₂ sensors flagged by the health check are left out.
export function roomMetric(key) {
  if (ui.replay) {
    const value = ui.replay.room?.[key];
    const valid = validValue(key, value);
    return { value: valid ? value : null, at: ui.replay.t, stale: !valid, sources: 0, replay: true };
  }
  const ids = key === "pm25" || key === "pm10" ? [PARTICLE_SENSOR] : key === "noise" ? registry.devices.filter((d) => d.model === "WS302").map((d) => d.id) : SITE.envSensors;
  const field = key === "noise" ? "noiseLaeq" : key;
  const readings = ids.map((id) => ({ id, ...sensorReading(id, field) })).filter((reading) => reading.value !== null);
  const dataset = data();
  const trusted = readings.filter(({ id }) => !dataset.faults?.has(id) && (key !== "co2" || !isSuspect(id)));
  const excluded = readings.length - trusted.length;
  if (!trusted.length) return { value: null, at: null, stale: true, sources: 0, excluded };
  const fresh = trusted.filter((reading) => !reading.stale);
  const used = fresh.length ? fresh : trusted;
  const disconnected = dataset.kind === "live" && dataset.connection.known && !dataset.connection.connected;
  return { value: median(used.map((reading) => reading.value)), at: Math.max(...used.map((reading) => reading.at || 0)), stale: disconnected || !fresh.length, sources: used.length, excluded };
}

// Good / caution / poor, with comfort wording for temperature and humidity (section 4.5).
export function metricStatus(key, value) {
  if (!validValue(key, value)) return null;
  if (key === "co2") {
    const c = thresholds.co2;
    return value < c.goodBelow ? { level: "good", word: "good" } : value <= c.poorAbove ? { level: "caution", word: "caution" } : { level: "poor", word: "poor" };
  }
  if (key === "pm25") {
    const c = thresholds.pm25;
    return value <= c.goodAtMost ? { level: "good", word: "good" } : value <= c.poorAbove ? { level: "caution", word: "caution" } : { level: "poor", word: "poor" };
  }
  if (key === "temperature" || key === "humidity") {
    const c = thresholds[key];
    if (value >= c.comfort[0] && value <= c.comfort[1]) return { level: "good", word: "comfortable" };
    if (value >= c.caution[0] && value <= c.caution[1]) return { level: "caution", word: "caution" };
    if (key === "temperature") return { level: "poor", word: value < c.caution[0] ? "cold" : "hot" };
    return { level: "poor", word: value < c.caution[0] ? "dry" : "humid" };
  }
  return null;
}

export function recommendationState() {
  const dataset = data();
  const rec = dataset.recommendation;
  if (!rec) return { rec: null, stale: false, valid: false };
  const generated = Date.parse(rec.generatedAt);
  const stale = !Number.isFinite(generated) || Date.now() - generated > SITE.aiStaleAfterMs
    || (dataset.kind === "live" && dataset.connection.known && !dataset.connection.connected);
  return { rec, stale, valid: rec.status !== "no-data" };
}

// Measured from the seat sensors that are reporting now (a seat whose sensor went silent is never
// counted from its last cached reading), otherwise the strategy's CO₂ estimate.
export function occupancyInfo() {
  if (ui.replay) return null;
  const seats = registry.devices.filter((device) => device.model === "VS341");
  const live = seats.map(device => seatSample(device.id)).filter(Boolean);
  if (live.length) return { count: live.filter((reading) => reading.value > 0).length, measured: true, seats: live.length, totalSeats: seats.length, at: Math.max(...live.map((r) => r.at || 0)) };
  const { rec, stale, valid } = recommendationState();
  if (rec && valid && !stale && Number.isFinite(rec.occupancy?.current)) {
    return { count: rec.occupancy.current, measured: Boolean(rec.occupancy.measured), at: Date.parse(rec.generatedAt) };
  }
  return null;
}

// The seat map shows event states until their device heartbeat expires.
// A ventilation trial needs a much narrower window for each occupancy
// channel. A fresh battery packet or another seat cannot renew that window.
// Only use the room's BIM-linked seats, never newly discovered radios.
const policySeats = registry.devices.filter(d => d.model === "VS341" && d.sensorGuid);
export function policyOccupancy(now = Date.now()) {
  const dataset = data();
  if (ui.replay || dataset.kind !== "live" || !dataset.connection?.connected || !Number.isFinite(now)) return null;
  let count = 0, seats = 0, at = -Infinity;
  for (const { id } of policySeats) {
    const sample = seatSample(id);
    if (!sample || sample.at > now || now - sample.at > SITE.staleAfterMs) continue;
    // A duplicate timestamp retains the first value in the trend, while
    // the current field holds the last. Do not vote if they disagree.
    const last = dataset.snapshots.get(id)?.trends?.occupancy?.at(-1);
    if (last?.time === sample.at && last.value !== sample.value) continue;
    count += sample.value;
    seats++;
    at = Math.max(at, sample.at);
  }
  return seats ? { count, seats, totalSeats: policySeats.length, measured: true, at } : null;
}

function seatSample(id) {
  if (ui.replay) return null;
  const device = deviceById(id);
  const state = deviceState(id);
  if (!device || device.model !== "VS341" || !state.online || state.level==="poor") return null;
  const sample = sensorReading(id,"occupancy");
  if (sample.value !== 0 && sample.value !== 1) return null;
  const age = Date.now() - sample.at;
  return Number.isFinite(sample.at) && age>=0 && age<=silenceLimitMs(device) ? sample : null;
}

export function seatOccupancy(deviceId) {
  const reading = seatSample(deviceId);
  return reading ? reading.value === 1 : null;
}

export function socketDevices() {
  return registry.devices.filter((device) => device.model === "WS523").sort((a, b) => a.id.localeCompare(b.id));
}

// A socket that stopped reporting has no known relay state: its last cached "on" is not shown as on.
export function socketInfo(id) {
  const power = sensorReading(id, "activePower");
  const relay = sensorReading(id, "socketStatus");
  const state = ui.replay ? { online: true, level: "good", key: "statusNormal" } : deviceState(id);
  const lastOn = !ui.replay && (relay.value === 0 || relay.value === 1) ? relay.value === 1 : null;
  // Freshness follows the socket's own reporting interval (most report every 20 minutes), not the
  // 15-minute rule for room readings, so a socket does not flicker to "stale" between reports.
  const device = deviceById(id);
  const stale = ui.replay ? power.stale : !state.online || !device || state.level === "poor" ||
    !Number.isFinite(power.at) || power.at > Date.now() || Date.now() - power.at > silenceLimitMs(device);
  return { id, power: stale || power.value < 0 ? null : power.value, powerAt: power.at, relayAt: relay.at, stale, online: state.online, state, on: !ui.replay && state.online ? state.on : null, lastOn, hasData: power.value !== null || relay.value !== null };
}

// Total demand of the sockets reporting now; only when none is, the last known total (shown as stale).
export function totalPowerKw() {
  const values = socketDevices().map((device) => socketInfo(device.id)).filter((info) => info.power !== null);
  if (!values.length) return null;
  const live = values.filter((info) => !info.stale);
  const used = live.length ? live : values;
  return { value: used.reduce((sum, info) => sum + info.power, 0) / 1000, stale: !live.length };
}

export function safetyFacts() {
  const doors = registry.devices.filter((d) => d.model === "WS301").map((d) => sensorReading(d.id, "magnetStatus")).filter((r) => r.value !== null && !r.stale);
  const leaks = registry.devices.filter((d) => d.model === "WS303").map((d) => sensorReading(d.id, "leakageStatus")).filter((r) => r.value !== null && !r.stale);
  return {
    doorsKnown: doors.length > 0, doorsClosed: doors.every((r) => r.value === 0),
    leakKnown: leaks.length > 0, leakFree: leaks.every((r) => r.value === 0),
  };
}

export function lastReadingAt() {
  if (ui.replay) return ui.replay.t;
  let latest = null;
  for (const snapshot of data().snapshots.values()) if (snapshot.updatedAt && (!latest || snapshot.updatedAt > latest)) latest = snapshot.updatedAt;
  return latest;
}

export function healthSummary() {
  const dataset = data();
  const devices = registry.devices.filter((device) => device.model !== "WEATHER");
  const states = devices.map((device) => deviceState(device.id));
  const batteries = devices.map((device) => dataset.snapshots.get(device.id)?.values.battery).filter(Number.isFinite);
  return {
    online: states.filter((state) => state.online && state.level !== "poor").length,
    offline: states.filter((state) => !state.online).length,
    fault: states.filter((state) => state.level === "poor").length,
    batteryHigh: batteries.filter((value) => value >= 50).length,
    batteryMid: batteries.filter((value) => value >= 20 && value < 50).length,
    batteryLow: batteries.filter((value) => value < 20).length,
    total: devices.length,
  };
}

// Always check the current dataset (not the playback cursor). Use the PM field's
// own timestamp: an uplink with a fresh CO₂ reading cannot refresh stale PM data.
function particleAlarm(dataset) {
  const id = PARTICLE_SENSOR;
  if (dataset.offline?.has(id) || dataset.faults?.has(id)) return null;
  if (dataset.kind === "live" && !dataset.connection.connected && (dataset.connection.known || !dataset.snapshots.size)) return null;
  const sensor = dataset.snapshots.get(id);
  const value = sensor?.values.pm25;
  const at = sensor?.metricUpdatedAt.pm25;
  const issue = (type, detailKey, detailVars = {}) => ({ id: `${type}:${id}`, type, level: "warning", deviceId: id, detailKey, detailVars });
  if (!validValue("pm25", value) || !Number.isFinite(at) || at > Date.now() + 60000) return issue("pm25-missing", "particleCheck");
  if (isStale(at)) return issue("pm25-stale", "stale");
  if (metricStatus("pm25", value).level !== "poor") return null;
  return issue("pm25-high", "particleDetail", { value, limit: thresholds.pm25.poorAbove });
}

// Alarms derived from the latest readings, plus the data-service connection.
export function alarms() {
  const dataset = data();
  const list = [];
  const add = (type, level, deviceId, detailKey, detailVars = {}) => list.push({ id: `${type}:${deviceId}`, type, level, deviceId, detailKey, detailVars });
  for (const device of registry.devices) {
    const values = dataset.snapshots.get(device.id)?.values || {};
    if (dataset.offline?.has(device.id)) { add("offline", "warning", device.id); continue; }
    if (dataset.faults?.has(device.id)) add("fault", "critical", device.id);
    if (values.magnetStatus > 0) add("door", "critical", device.id);
    if (values.leakageStatus > 0) add("leak", "critical", device.id);
    if (values.tamperStatus > 0) add("tamper", "critical", device.id);
    if (Number.isFinite(values.battery) && values.battery < 20) add("battery", "warning", device.id, "batteryRemaining", { v: Math.round(values.battery) });
    if (device.model === "WS523" && values.activePower > 2500) add("socket-load", "critical", device.id, "raw", { text: `${Math.round(values.activePower)} W` });
    if (device.model === "WS523" && Number.isFinite(values.voltage) && (values.voltage < 200 || values.voltage > 250)) add("socket-voltage", "warning", device.id, "raw", { text: `${values.voltage.toFixed(1)} V` });
  }
  const particle = particleAlarm(dataset);
  if (particle?.id !== dataset.acknowledgedParticleAlarm) dataset.acknowledgedParticleAlarm = null;
  if (particle) list.unshift(particle);
  list.sort((a, b) => Number(b.level === "critical") - Number(a.level === "critical"));
  if (dataset.kind === "live" && dataset.connection.known && !dataset.connection.connected) {
    // The bridge's diagnostic is English technical text: internal mode only.
    list.unshift({ id: "connection:database", type: "connection", level: "critical", deviceId: "dataService",
      ...(settings.internal ? { detailKey: "raw", detailVars: { text: dataset.connection.diagnostic } } : { detailKey: "connectionRetrying", detailVars: {} }) });
  }
  return list.map((alarm) => ({ ...alarm, state: alarm.id === dataset.acknowledgedParticleAlarm ? "acknowledged" : alarmStates[alarm.id] || "active" }));
}

export const ALARM_TITLE = { door: "alarmDoor", leak: "alarmLeak", tamper: "alarmTamper", battery: "alarmBattery", "socket-load": "alarmSocketLoad",
  "pm25-high": "particleHigh", "pm25-stale": "particleUnavailable", "pm25-missing": "particleUnavailable",
  "socket-voltage": "alarmSocketVoltage", connection: "alarmConnection", offline: "alarmOffline", fault: "statusFault" };
export const ALARM_ICON = { door: "ph-door-open", leak: "ph-drop", tamper: "ph-shield-warning", battery: "ph-battery-warning", "socket-load": "ph-plug",
  "pm25-high": "ph-circles-three", "pm25-stale": "ph-clock", "pm25-missing": "ph-question",
  "socket-voltage": "ph-plug", connection: "ph-plugs", offline: "ph-wifi-slash", fault: "ph-warning-circle" };

// Room-level series from a room-history response: median of the environment sensors at each step.
export function roomSeries(history, key) {
  if (!history?.sensors) return [];
  const byTime = new Map();
  for (const id of SITE.envSensors) {
    for (const [time, value] of history.sensors[id]?.[key] || []) {
      if (!Number.isFinite(time) || !validValue(key, value)) continue;
      const entry = byTime.get(time) || [];
      entry.push(value);
      byTime.set(time, entry);
    }
  }
  return [...byTime.entries()].sort((a, b) => a[0] - b[0]).map(([time, values]) => ({ t: time, v: median(values) }));
}

const hkDayStart = (tMs) => Math.floor((tMs + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000;

// Today's air quality in one place (section B2): working-hours CO₂ compliance, the times CO₂ went
// over the limit, completeness, and a *CO₂-only* indication for a fully observed 8-hour window.
export function todaySummary(nowMs = Date.now()) {
  const limit = thresholds.co2.goodBelow;
  const stepMs = (data().roomHistory?.stepMinutes || 10) * 60000;
  const series = roomSeries(data().roomHistory, "co2").filter((p) => Number.isFinite(p.v) && p.t <= nowMs);
  if (!series.length) return null;
  const dayStart = hkDayStart(nowMs);
  const windowed = data().kind === "live";
  const today = series.map(p=>({t:p.t-(windowed?stepMs:0),v:p.v})).filter(p=>p.t>=dayStart);
  const working = today.filter((p) => isWorkingTime(p.t));
  const events = [];
  let run = null;
  for (const point of today) {
    if (point.v > limit && run && point.t - run.end <= stepMs) { run.end = point.t; run.peak = Math.max(run.peak, point.v); continue; }
    if (run) { events.push(run); run = null; }
    if (point.v > limit) run = { start: point.t, end: point.t, peak: point.v };
  }
  if (run) events.push(run);
  for (const event of events) event.minutes = Math.round((event.end - event.start + stepMs) / 60000);
  const expected = Math.max(1, Math.floor((nowMs - dayStart) / stepMs) + (windowed ? 0 : 1));
  const last8h = series.filter((p) => p.t > nowMs - 8 * 3600000);
  const fullWindow = stepMs > 0 && last8h.length >= Math.ceil(8 * 3600000 / stepMs)
    && last8h[0].t - (nowMs - 8 * 3600000) <= stepMs
    && last8h.every((p, i) => !i || p.t - last8h[i - 1].t <= stepMs)
    && nowMs - last8h.at(-1).t <= stepMs;
  const average8h = fullWindow ? last8h.reduce((sum, p) => sum + p.v, 0) / last8h.length : null;
  const iaqClass = average8h === null ? null : average8h < limit ? "excellent" : average8h <= thresholds.co2.poorAbove ? "good" : "below";
  return {
    compliance: working.length ? working.filter((p) => p.v <= limit).length / working.length : null,
    workingSamples: working.length,
    todaySamples: today.length,
    stepMs,
    events,
    completeness: Math.min(1, today.length / expected),
    average8h,
    iaqClass,
    limit,
  };
}

// Splits a series wherever consecutive points are further apart than maxGapMs (gaps are never interpolated).
export function splitGaps(points, maxGapMs) {
  const segments = [];
  let current = [];
  for (const point of points) {
    if (current.length && point.t - current.at(-1).t > maxGapMs) { segments.push(current); current = []; }
    current.push(point);
  }
  if (current.length) segments.push(current);
  return segments;
}

export const currentTime = now;

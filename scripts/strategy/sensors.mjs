// Turns raw sensor readings into room-level inputs for the strategy engine.

export const sensorKey = (value) => String(value || "").trim().replaceAll("-", "_").toUpperCase();

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// readings: Map/obj sensorId → { ppm, t }. Offsets come from calibration (sensor − room consensus).
// The median of offset-corrected values tolerates one faulty sensor; sensors flagged by the health
// check (exclude) are left out unless no other sensor is fresh.
export function roomCo2(readings, nowMs, config, exclude = null) {
  const entries = readings instanceof Map ? [...readings] : Object.entries(readings || {});
  const maxAge = config.co2.maxReadingAgeMinutes * 60000;
  const used = [];
  for (const [id, reading] of entries) {
    const key = sensorKey(id);
    if (!config.co2.sensors.includes(key)) continue;
    if (!Number.isFinite(reading?.ppm) || !Number.isFinite(reading?.t) || nowMs - reading.t > maxAge || reading.t > nowMs + 60000) continue;
    used.push({ id: key, ppm: reading.ppm - (config.co2.sensorOffsetsPpm[key] || 0) });
  }
  if (!used.length) return null;
  const kept = exclude?.size ? used.filter((item) => !exclude.has(item.id)) : used;
  const chosen = kept.length ? kept : used;
  return { ppm: median(chosen.map((item) => item.ppm)), sensors: chosen.map((item) => item.id) };
}

// One event state per configured seat. A future timestamp must not displace
// a good reading or block a later correction. An invalid value or conflict
// at the latest timestamp makes that state unknown until a newer event.
export function recordOccupancy(latest, id, reading, nowMs, config) {
  const key = sensorKey(id);
  const t = reading?.t;
  if (!key || !Number.isFinite(nowMs) || !Number.isFinite(t) || t > nowMs ||
      !config.occupancy.occupancySensors.some(sensor => sensorKey(sensor) === key)) return;
  const prior = latest.get(key);
  if (prior && prior.t > t) return;
  const value = reading.value;
  const valid = (value === 0 || value === 1) && (prior?.t !== t || prior.value === value);
  latest.set(key, { t, value: valid ? value : null });
}

// Accept a Map or object, including aliases such as VS341-01 and VS341_01.
export function measuredOccupancy(readings, nowMs, config) {
  const entries = readings instanceof Map ? readings : Object.entries(readings || {});
  const latest = new Map();
  for (const [id, reading] of entries) recordOccupancy(latest, id, reading, nowMs, config);
  const maxAge = config.occupancy.measuredMaxAgeMinutes * 60000;
  let count = 0, reporting = 0;
  for (const { t, value } of latest.values()) {
    if (value === null || !Number.isFinite(maxAge) || nowMs - t > maxAge) continue;
    reporting++;
    count += value;
  }
  return { available: reporting >= config.occupancy.measuredMinReportingSensors, count, reporting };
}

// True when any door contact changed state in (fromMs, toMs].
export function doorChanged(doorHistory, fromMs, toMs) {
  for (const events of Object.values(doorHistory || {})) {
    let previous = null;
    for (const event of events) {
      if (event.t > toMs) break;
      if (previous !== null && event.t > fromMs && event.value !== previous) return true;
      previous = event.value;
    }
  }
  return false;
}

export function latestNoise(readings, nowMs, maxAgeMinutes = 20) {
  const values = Object.values(readings || {}).filter((reading) => Number.isFinite(reading?.value) && nowMs - reading.t <= maxAgeMinutes * 60000);
  return values.length ? Math.max(...values.map((reading) => reading.value)) : null;
}

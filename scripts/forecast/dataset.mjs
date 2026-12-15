// Turns the cached device history into room-level series on the 10-minute grid.
// Every series is an array aligned with `t`; a missing value is null.
import { HK_OFFSET_MS } from "./fetch-history.mjs";
import { onGrid, SEAT_COUNT, SEAT_MAX_AGE, SLOT_MS, seatClass } from "./grid.mjs";

export const CO2_SENSORS = ["AM103_05", "AM103_06", "AM103_07", "AM103_08", "AM308_01"];
export const SOCKETS = ["WS523_01", "WS523_02", "WS523_03", "WS523_04"];

const finite = Number.isFinite;
export const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// Fixed offset of each sensor against the median of all sensors in the same slot.
export function sensorOffsets(series, keys, minSensors = 3) {
  const differences = keys.map(() => []);
  const n = Math.max(0, ...keys.map((key) => series[key]?.length || 0));
  for (let i = 0; i < n; i += 1) {
    const values = keys.map((key) => series[key]?.[i]);
    const present = values.filter(finite);
    if (present.length < minSensors) continue;
    const consensus = median(present);
    values.forEach((value, k) => { if (finite(value)) differences[k].push(value - consensus); });
  }
  return keys.map((_, k) => (differences[k].length ? median(differences[k]) : 0));
}

// Median of offset-corrected sensors per slot. A sensor more than `rejectAbove` away from the
// median of the others in that slot is dropped (stuck or drifting sensor).
export function consensus(series, keys, { offsets = null, rejectAbove = Infinity } = {}) {
  const shifts = offsets || sensorOffsets(series, keys);
  const n = Math.max(0, ...keys.map((key) => series[key]?.length || 0));
  const out = new Array(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    let values = keys.map((key, k) => (finite(series[key]?.[i]) ? series[key][i] - shifts[k] : null)).filter(finite);
    if (values.length >= 3 && finite(rejectAbove)) {
      const centre = median(values);
      values = values.filter((value) => Math.abs(value - centre) <= rejectAbove);
    }
    out[i] = values.length ? median(values) : null;
  }
  return out;
}

// Carries a value forward across gaps of at most maxSlots (sensors report every 10–20 min).
export function fillForward(values, maxSlots = 2) {
  const out = values.slice();
  let last = null;
  let age = Infinity;
  for (let i = 0; i < out.length; i += 1) {
    if (finite(out[i])) { last = out[i]; age = 0; } else if (last !== null && (age += 1) <= maxSlots) out[i] = last;
  }
  return out;
}

const sum = (series, keys, n) => {
  const out = new Array(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    let total = 0;
    let seen = 0;
    for (const key of keys) if (finite(series[key]?.[i])) { total += series[key][i]; seen += 1; }
    if (seen) out[i] = total;
  }
  return out;
};

export function hkClock(tMs) {
  const local = new Date(tMs + HK_OFFSET_MS);
  const day = local.getUTCDay();
  return { day, weekend: day === 0 || day === 6, hour: local.getUTCHours() + local.getUTCMinutes() / 60, slot: local.getUTCHours() * 6 + Math.floor(local.getUTCMinutes() / 10), dateKey: local.toISOString().slice(0, 10) };
}

// Room value from several sensors. Each sensor is first carried across its own reporting gaps (the
// sensors report at different moments, and a median over a changing set of sensors would jump
// between slots), then the offset-corrected median is taken. `fresh` counts the sensors that
// really reported in the slot; `spread` is the range between the corrected sensors.
function roomSeries(series, keys, n, rejectAbove) {
  const offsets = sensorOffsets(series, keys);
  const filled = Object.fromEntries(keys.map((name) => [name, fillForward(series[name] || new Array(n).fill(null), 2)]));
  const values = consensus(filled, keys, { offsets, rejectAbove });
  const fresh = new Array(n).fill(0);
  const spread = new Array(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    const present = [];
    keys.forEach((name, k) => {
      if (finite(series[name]?.[i])) fresh[i] += 1;
      if (finite(filled[name][i])) present.push(filled[name][i] - offsets[k]);
    });
    if (present.length >= 2) spread[i] = Math.max(...present) - Math.min(...present);
  }
  return { values, fresh, spread, offsets };
}

// Anonymous outcome grouping only. The raw query already supplies VS341
// event counts and means. A mean between 0 and 1 does not identify the final
// state, so it invalidates that seat until another unambiguous report. Age is
// counted from the START of the reporting slot (the oldest possible event).
export function closedSeatStates({ t, series }) {
  const seats = Array.from({ length: SEAT_COUNT }, (_, k) => {
    const key = "VS341_" + String(k + 1).padStart(2, "0") + ".occupancy";
    return { means: series[key], counts: series[key + "#n"], last: null };
  });
  return t.map((stamp, i) => {
    if (!onGrid(stamp) || (i > 0 && stamp <= t[i - 1])) {
      for (const seat of seats) seat.last = null;
      return null;
    }
    let known = 0, occupied = false;
    for (const seat of seats) {
      const mean = seat.means?.[i], count = seat.counts?.[i];
      if (mean != null || count != null) {
        const valid = Number.isSafeInteger(count) && count > 0 && (mean === 0 || mean === 1);
        seat.last = valid ? { stamp, mean } : null;
      }
      if (!seat.last || stamp - seat.last.stamp + SLOT_MS > SEAT_MAX_AGE) continue;
      known++;
      if (seat.last.mean === 1) occupied = true;
    }
    return seatClass(known, occupied);
  });
}

// cache: { t, series } from loadCache().
// Each room series has a companion in `measured`: the same values, but null wherever no sensor
// reported in that slot. Models read the carried-forward series; scoring uses `measured` only.
export function buildDataset(cache) {
  const { t, series } = cache;
  const n = t.length;
  const key = (id, field) => `${id}.${field}`;
  const room = {
    co2: roomSeries(series, CO2_SENSORS.map((id) => key(id, "co2_ppm")), n, 120),
    temperature: roomSeries(series, CO2_SENSORS.map((id) => key(id, "temperature_c")), n, 3),
    humidity: roomSeries(series, CO2_SENSORS.map((id) => key(id, "relative_humidity_pct")), n, 12),
  };
  const raw = (id, field) => series[key(id, field)] || new Array(n).fill(null);
  const single = (id, field) => fillForward(raw(id, field));
  const socketsOn = SOCKETS.filter((id) => series[key(id, "active_power")]);
  const doorKeys = Object.keys(series).filter((name) => /^WS301_\d+\.magnet_status#n$/.test(name));
  const seatKeys = Object.keys(series).filter((name) => /^VS341_\d+\.occupancy$/.test(name));
  const measuredRoom = (name) => room[name].values.map((value, i) => (room[name].fresh[i] > 0 ? value : null));
  return {
    t,
    n,
    co2Offsets: Object.fromEntries(CO2_SENSORS.map((id, k) => [id, Math.round(room.co2.offsets[k])])),
    co2: room.co2.values,
    temperature: room.temperature.values,
    humidity: room.humidity.values,
    pm25: single("AM308_01", "pm2_5_ugm3"),
    pm10: single("AM308_01", "pm10_ugm3"),
    tvoc: single("AM308_01", "tvoc_index"),
    pir: single("AM308_01", "pir"),
    light: single("AM308_01", "light_level"),
    pressure: single("AM308_01", "pressure_hpa"),
    noise: fillForward(consensus(series, ["WS302_01.noise_laeq_db", "WS302_02.noise_laeq_db"], { offsets: [0, 0] })),
    power: fillForward(sum(series, socketsOn.map((id) => key(id, "active_power")), n), 3),
    socketPower: Object.fromEntries(socketsOn.map((id) => [id, fillForward(series[key(id, "active_power")], 3)])),
    doorEvents: sum(series, doorKeys, n).map((value) => value ?? 0),
    seats: sum(series, seatKeys, n),
    // Never part of makeContext or featureRow. Used only after an outcome.
    closedSeats: seatKeys.length ? closedSeatStates(cache) : null,
    measured: {
      co2: measuredRoom("co2"), temperature: measuredRoom("temperature"), humidity: measuredRoom("humidity"),
      pm25: raw("AM308_01", "pm2_5_ugm3"), tvoc: raw("AM308_01", "tvoc_index"),
    },
    sensorsFresh: { co2: room.co2.fresh, temperature: room.temperature.fresh, humidity: room.humidity.fresh },
    sensorSpread: { co2: room.co2.spread, temperature: room.temperature.spread, humidity: room.humidity.spread },
  };
}

// Share of slots with a value, overall and for the most recent `days`.
export function coverage(values, days = null) {
  const slice = days ? values.slice(-days * 144) : values;
  return slice.length ? slice.filter(finite).length / slice.length : 0;
}

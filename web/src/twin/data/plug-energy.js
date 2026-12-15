// ZB202 metering boundary. WS523-01 is in the equipment plan even though
// there is no spatial anchor. Neither discovery nor demo devices change scope.
export const PLUG_IDS = Object.freeze(["WS523-01", "WS523-02", "WS523-03", "WS523-04"]);
const HOUR = 3600000;
const HK = 8 * HOUR;
const DAY = 24 * HOUR;
const validW = v => Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;

// Live readings can arrive at staggered times. A latest known load is not a
// quantity of energy, and relay activity cannot refresh an old power sample.
export function latestPlugDemand(readings, now = Date.now()) {
  const missing = [];
  let sum = 0;
  for (const id of PLUG_IDS) {
    const item = readings.find(r => r.id === id);
    if (!item || item.stale || !validW(item.power) || !Number.isFinite(item.powerAt) || !Number.isFinite(now)
      || item.powerAt > now || now - item.powerAt > item.maxAgeMs || !Number.isFinite(item.maxAgeMs)) {
      missing.push(id);
    } else {
      sum += item.power;
    }
  }
  return { value: missing.length ? null : sum / 1000, missing };
}

function byEnd(series, first, stop, history, step) {
  const values = new Map();
  if (!Array.isArray(series)) return values;
  for (const pair of series) {
    if (!Array.isArray(pair)) continue;
    const [time, watts] = pair;
    if (!Number.isSafeInteger(time) || time % step || time < first || time > stop
      || time - step < history.start || time > history.stop || time > (history.completedThrough ?? history.stop)) continue;
    const conflict = values.has(time) && values.get(time) !== watts;
    values.set(time, validW(watts) && !conflict ? watts : null);
  }
  return values;
}

// Flux stamps window ends. Full-grid points including explicit nulls let the
// chart retain both edges and all gaps. Only native means carry a duration.
function aggregate(history, start, stop, sampled) {
  const step = history.stepMinutes * 60000;
  const first = Math.floor(start / step) * step + step;
  const meters = PLUG_IDS.map(id => byEnd(history.sockets?.[id], first, stop, history, step));
  const points = [];
  let wattMs = 0, observedMs = 0, valid = 0;
  for (let t = first; t <= stop; t += step) {
    const values = meters.map(meter => meter.get(t));
    const watts = values.every(validW) ? values.reduce((a, b) => a + b, 0) : null;
    points.push({ t, v: watts === null ? null : watts / 1000 });
    if (watts === null) continue;
    valid++;
    if (sampled) continue;
    const ms = Math.min(step, t - start); // only the part after HK midnight
    wattMs += watts * ms;
    observedMs += ms;
  }
  return {
    start, stop, stepMinutes: history.stepMinutes, sampled, points, valid, expected: points.length,
    kWh: observedMs ? wattMs / (1000 * HOUR) : null,
    hours: observedMs ? observedMs / HOUR : null,
    unreported: PLUG_IDS.filter((id, i) => ![...meters[i].values()].some(validW)),
  };
}

function usable(history, now) {
  return history && !history.error && Number.isSafeInteger(history.start) && Number.isSafeInteger(history.stop)
    && history.start < history.stop && Number.isSafeInteger(now) && Number.isInteger(history.stepMinutes)
    && (history.completedThrough == null || Number.isSafeInteger(history.completedThrough));
}

export function todayPlugEnergy(history, now = Date.now()) {
  if (!usable(history, now) || history.kind === "sampled" || (history.aggregation != null && history.aggregation !== "mean")
    || history.stepMinutes < 1 || history.stepMinutes > 60) return null;
  const step = history.stepMinutes * 60000;
  const start = Math.floor((now + HK) / DAY) * DAY - HK;
  const stop = Math.max(start, Math.floor(now / step) * step);
  return aggregate(history, start, stop, false);
}

// Only native closed means are integrable. Full-fleet gaps remain gaps.
// Split windows at the schedule boundary before calculating the energy share.
export function afterHoursPlugEnergy(history, schedule, now = Date.now()) {
  if (!usable(history,now) || history.kind === "sampled" || (history.aggregation != null && history.aggregation !== "mean")
      || history.stepMinutes < 1 || history.stepMinutes > 60 || !schedule) return null;
  const step = history.stepMinutes * 60000;
  const stop = Math.floor(now / step) * step;
  const start = stop - DAY;
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const minutes = t => Number(t.slice(0,2))*60 + Number(t.slice(3,5));
  for (const entries of [schedule.weekday,schedule.weekend]) {
    if (!Array.isArray(entries) || entries.some(span=> !Array.isArray(span) || span.length!==2 ||
      !span.every((t,i)=>typeof t==="string" && (time.test(t) || (i===1 && t==="24:00"))) || minutes(span[1])<=minutes(span[0]))) return null;
  }
  const { points } = aggregate(history,start,stop,false);
  let expected = 0, observed = 0, kWh = 0;
  for (const { t, v } of points) {
    for (let ms = Math.max(start,t-step); ms < t; ms += 60000) {
      const hk = new Date(ms + HK);
      const minute = hk.getUTCHours()*60 + hk.getUTCMinutes();
      const hours = [0,6].includes(hk.getUTCDay()) ? schedule.weekend : schedule.weekday;
      if (!Array.isArray(hours)) return null;
      if (hours.some(([a,b])=>minute >= minutes(a) && minute < minutes(b))) continue;
      expected++;
      if (v == null) continue;
      observed++;
      kWh += v/60;
    }
  }
  return { start, stop, kWh:observed ? kWh : null, hours:observed / 60,
    expectedHours:expected / 60, coverage:expected ? observed / expected : null };
}

export function sampledPlugPower(history, now = Date.now()) {
  if (!usable(history, now) || history.kind !== "sampled" || history.aggregation !== "last"
    || ![7, 30].includes(history.days) || history.stepMinutes !== (history.days === 7 ? 20 : 72)
    || history.stop - history.start !== history.days * DAY || history.stop > now
    || history.start % (history.stepMinutes * 60000)) return null;
  return aggregate(history, history.start, history.stop, true);
}

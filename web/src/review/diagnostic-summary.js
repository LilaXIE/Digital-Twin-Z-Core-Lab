// The chart, evidence strip and action all share exactly the same visible
// rows. Checklist, reports and weekly matching retain the complete snapshot.
import { thresholds } from "../twin/config/site.js";
import { date, fmt } from "./findings.js";
import { median } from "./period.js";

const aliases = new Map([
  ["co2","co2"], ["pm25","pm25"], ["temperature","temp"], ["temp","temp"],
  ["humidity","rh"], ["rh","rh"], ["power","watts"], ["watts","watts"],
]);
export const metricKey = name => aliases.get(name) || null;

// Match the selected value, BIM labels, summary cells and chart tooltip.
// Retain small nonzero plug loads instead of rounding them to an apparent 0.
export function readingText(key, v) {
  if (!Number.isFinite(v)) return "—";
  const abs=Math.abs(v);
  if (abs > 0 && abs < .001) return v.toExponential(1);
  return fmt(v,abs > 0 && abs < .1 ? 3 : key==="watts" && abs<10 ? 2 : 1);
}

export function screenFor(key, p) {
  if (key === "co2" || key === "pm25") return { high:p[key] };
  if (key === "temp" || key === "rh") {
    const [low, high] = thresholds[key === "temp" ? "temperature" : "humidity"].comfort;
    return { low, high };
  }
  return {};
}

// Anchor to the actual end of the selected period, never the last *valid*
// point. A null or skipped slot breaks a run. A last-of-window observation
// establishes neither how long a condition lasted nor its present status.
function trailingAbove(a,key,high) {
  if(!a.sampled || !["pm25","co2"].includes(key) || !Number.isFinite(high))return null;
  const step=a.stepMinutes*60000;
  let expected=a.end-step,count=0;
  for(let i=a.rows.length-1;i>=0;i--){
    const row=a.rows[i];
    if(row.t!==expected || row.gapAfter || !Number.isFinite(row[key]) || row[key]<=high)break;
    count++;
    expected-=step;
  }
  return count ? {count,latest:a.rows.at(-1)[key],t:a.end-step} : null;
}

export function visibleEvidence(ctx, key, day = "") {
  const {a, p, period} = ctx;
  const rows = day ? a.rows.filter(r => date(r.t) === day) : a.rows;
  const step = a.stepMinutes * 60000;
  const {low, high} = screenFor(key, p);
  const values = [], offValues = [];
  const overDates = new Set();
  let minimum = null, peak = null, below = 0, above = 0, offPeak = null;
  let firstMissing = null, gaps = 0, skipped = 0, partial = false;
  for (const [i, row] of rows.entries()) {
    const prev = rows[i-1];
    if (prev?.gapAfter) {
      skipped += Math.max(0, Math.round((row.t - prev.t) / step) - 1);
      gaps++;
    }
    const n = row[key];
    if (!Number.isFinite(n)) {
      if (!firstMissing) firstMissing = row;
      if (!prev || Number.isFinite(prev[key])) gaps++;
      continue;
    }
    values.push(n);
    if (!peak || n > peak[key]) peak = row;
    if (!minimum || n < minimum[key]) minimum = row;
    if (n > high) { above++; overDates.add(date(row.t)); }
    if (n < low) below++;
    // The sampled history flags off only when the WHOLE window falls
    // outside the schedule. A straddling mean is also excluded here.
    if (key === "watts" && (a.sampled ? row.off : row.hours > 0 && row.offHours === row.hours)) {
      offValues.push(n);
      if (!offPeak || n > offPeak[key]) offPeak = row;
    }
  }
  const count = values.length, expected = day ? rows.length + skipped : a.expected;
  const profile = period?.profiles[key];
  // Losing one contributor can leave a perfectly continuous room median.
  // Never equate point coverage with the availability of each device.
  if (period) {
    const devices = period.devices.filter(d => d.key === key);
    partial = devices.some(d => d.count < a.stats[key].count);
  }
  return {
    rows, day, key, low, high, count, expected, partial, firstMissing, gaps,
    above, below, overDates:overDates.size, minimum, peak,
    median:median(values), offMedian:median(offValues), offPeak, offCount:offValues.length,
    profile:day ? null : profile,
    trailing:day ? null : trailingAbove(a,key,high),
  };
}

export function chooseReading(rows, key, selected) {
  return rows.find(r => r.t === selected) || rows.findLast(r => Number.isFinite(r[key])) || rows.at(-1);
}

// No "previous" change if a sensor was lost or a time slot is missing.
// Identical stamps alone would hide a change in the underlying population.
export function adjacentChange(a, key, row, membership, day = "") {
  const ids = membership?.get(row.t)?.[key];
  if (!ids || !Number.isFinite(row[key])) return null;
  const i = a.rows.findIndex(r => r.t === row.t);
  const prev = a.rows[i - 1];
  if (!prev || prev.gapAfter || prev.t + a.stepMinutes * 60000 !== row.t ||
      !Number.isFinite(prev[key]) || membership.get(prev.t)?.[key] !== ids ||
      day && date(prev.t) !== day) return null;
  return { t:prev.t, change:row[key] - prev[key] };
}

// The denominator uses the same, unrounded contributing observations
// shown in the BIM. Never calculate a share from a missing or zero total.
export function sensorComparison(sensors, key) {
  if (sensors.length < 2 || !sensors.every(s => Number.isFinite(s.value))) return null;
  const ranked = [...sensors].sort((a,b)=>b.value-a.value);
  const top = ranked[0], bottom = ranked.at(-1);
  if (key === "watts") {
    const sum = ranked.reduce((acc,s) => acc + s.value,0);
    if (sum <= 0 || top.value === ranked[1].value) return null;
    return { id:top.id, share:top.value / sum };
  }
  return { spread:top.value - bottom.value };
}

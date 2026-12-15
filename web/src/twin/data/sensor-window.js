// Keep the bounded per-device reply separate from the live telemetry buffer.
export const validValue = (key, value) => Number.isFinite(value)
  && (key !== "co2" || value > 0)
  && (!["pm25", "pm10"].includes(key) || value >= 0)
  && (key !== "humidity" || (value >= 0 && value <= 100));

// The bridge returns the last reading in each time bucket. An absent field
// and two different values claiming the same bucket are different findings.
// Preserve both in the inspection table, but never average them together.
export function inspectWindow(source, key, start, end) {
  const groups = new Map();
  const rows = source?.[key];
  const result = { rows: [], valid: 0, invalid: 0, conflicts: 0, undated: 0, repeats: 0 };
  if (!Array.isArray(rows) || !Number.isFinite(start) || !Number.isFinite(end) || start > end) return result;
  for (const point of rows) {
    const t = point?.time, v = point?.value;
    if (!Number.isFinite(t)) { result.undated++; continue; }
    if (t < start || t > end) continue;
    if (!groups.has(t)) groups.set(t, new Set());
    const group = groups.get(t);
    const sample = Number.isFinite(v) ? v : null;
    if (group.has(sample)) ++result.repeats;
    group.add(sample);
  }
  for (const [t, group] of groups) {
    const values = [...group];
    const conflict = values.length > 1;
    const valid = !conflict && validValue(key, values[0]);
    const code = conflict ? "conflict" : valid ? "valid" : "invalid";
    ++result[conflict ? "conflicts" : code];
    result.rows.push({ t, v: valid ? values[0] : null, code, values });
  }
  result.rows.sort((a, b) => a.t - b.t);
  return result;
}

export function sensorWindow(source, key, start, end) {
  return inspectWindow(source, key, start, end).rows
    .filter(row => row.code !== "invalid").map(({t, v}) => ({t, v}));
}

// Exact bucket-end joins only. Simultaneous window labels do not prove
// the two source readings were taken at the same instant.
export function joinParticles(fine, coarse) {
  const index = new Map();
  for (const pm25 of fine.rows) index.set(pm25.t, { t: pm25.t, pm25 });
  for (const pm10 of coarse.rows) {
    if (!index.has(pm10.t)) index.set(pm10.t, {t: pm10.t});
    index.get(pm10.t).pm10 = pm10;
  }
  const rows = [...index.values()].sort((a, b) => a.t - b.t);
  const matches = new Set();
  let pairs = 0, equal = 0, reversed = 0, last = null;
  for (const row of rows) {
    const pm25 = row.pm25?.v, pm10 = row.pm10?.v;
    if (!Number.isFinite(pm25) || !Number.isFinite(pm10)) continue;
    ++pairs;
    if (pm25 === pm10) { ++equal; matches.add(pm25); }
    if (pm25 > pm10) ++reversed;
    last = { t: row.t, pm25, pm10 };
  }
  return { rows, pairs, equal, equalLevels: matches.size, reversed, last };
}

export function particlePairs(trends, start, end) {
  const {pairs,equal,last} = joinParticles(
    inspectWindow(trends, "pm25", start, end),
    inspectWindow(trends, "pm10", start, end),
  );
  return { pairs, equal, last };
}

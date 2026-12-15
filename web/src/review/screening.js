// Screening settings for the diagnostic view. Neither the magnitude floors
// nor the robust bands are calibrated instrument limits or compliance tests.
export const floors = Object.freeze({ co2:75, pm25:15, temp:1, rh:5, watts:25 });
export const rules = Object.freeze({
  localN: 18, multiplier: 4.5,
  baselineN: 4, baselineMultiplier: 3,
  confirmN: 3, recoveryN: 2,
});

export function median(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a,b)=>a-b);
  const i = Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[i] : (sorted[i-1]+sorted[i])/2;
}

// HK wall-clock fields are already stored in UTC slots by the CSV engine.
export const dayType = ms => [0,6].includes(new Date(ms).getUTCDay()) ? "weekend" : "weekday";

// makeSnapshot emits a sorted, pipe-delimited list of contributors per
// reading. A duplicate ID must not satisfy a minimum instrument count.
export function normalKey(key, ids) {
  if (key === "pm25") return ids === "AM308-01";
  if (typeof ids !== "string" || !ids) return false;
  const members = ids.split("|");
  if ((key === "watts" ? members.length !== 4 : members.length < 3)
      || members.some(id => !id || id !== id.trim()) || new Set(members).size !== members.length) return false;
  return true;
}

export function band(values, floor, multiplier) {
  const center = median(values);
  const mad = median(values.map(v => Math.abs(v-center)));
  return { center, mad, radius: Math.max(multiplier * mad, floor), n: values.length };
}

// Decimal measurements can turn an exact boundary tie into a positive
// residue (20.1 - 5.1 > 15 in binary64). Allow only floating-point roundoff
// from the median, deviation and subtraction, never a display-unit deadband.
export function outsideBand(value, center, radius) {
  const roundoff = 8 * Number.EPSILON * Math.max(Math.abs(value), Math.abs(center), radius);
  return Math.abs(value-center) - radius > roundoff;
}

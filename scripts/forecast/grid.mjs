// Browser-safe contract shared by training, serving and verification. A timestamp is
// the END of a ten-minute observation window. Bounds apply to predictions only.
export const SLOT_MS = 10 * 60000;

export function parseTime(iso) {
  // Require a clock and explicit zone. Date.parse alone also accepts local
  // dates and silently normalises impossible days (e.g. 31 February).
  if (typeof iso !== "string" || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(iso)) return NaN;
  const day = iso.slice(0, 10);
  const midnight = Date.parse(day + "T00:00:00Z");
  return Number.isFinite(midnight) && new Date(midnight).toISOString().startsWith(day) ? Date.parse(iso) : NaN;
}

export const TARGETS = {
  co2: { unit: "ppm", digits: 0, min: 380, max: 5000 },
  temperature: { unit: "°C", digits: 1, min: 5, max: 45 },
  humidity: { unit: "%", digits: 0, min: 5, max: 100 },
  pm25: { unit: "µg/m³", digits: 0, min: 0, max: 500 },
  tvoc: { unit: "", digits: 1, min: 0, max: 500 },
};

// This is the trained model's calendar, independent of the plug and AHU schedules.
// Dates beyond the listed holidays use the weekday/weekend pattern.
export const HOLIDAYS = new Set(["2026-09-26", "2026-10-01", "2026-10-19", "2026-12-25", "2026-12-26", "2027-01-01"]);

export function dayType(endMs) {
  const local = new Date(endMs - 1 + 8 * 3600000);
  const day = local.getUTCDay();
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const off = day === 0 || day === 6 || HOLIDAYS.has(local.toISOString().slice(0, 10));
  return { type: off ? 1 : 0, slot: Math.floor(minute / 10), hour: minute / 60 };
}

export const isWork = clock => clock.type === 0 && clock.hour >= 8.5 && clock.hour < 19;
export const inWorkHours = t => isWork(dayType(t));

export function outsideModel(target, value) {
  const spec = TARGETS[target];
  return !Object.hasOwn(TARGETS, target) || !Number.isFinite(value) || value < spec.min || value > spec.max;
}

export const onGrid = t => Number.isSafeInteger(t) && t > 0 && t % SLOT_MS === 0;
export const SEAT_COUNT = 10;
export const SEAT_MAX_AGE = 6 * 3600000;
export const seatClass = (known, anyOccupied) => known >= 8 && anyOccupied ? true : known === SEAT_COUNT ? false : null;

// Outdoor conditions for the lab's location from Open-Meteo: hourly temperature, humidity, solar
// radiation and PM2.5. History comes from the reanalysis archive plus the recent-days feed; the
// same request also returns the forecast for the next days, which the indoor forecast uses as
// its outdoor input. No key is needed; only the site's coordinates are sent.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export const SITE = { latitude: 22.304, longitude: 114.18 };
const HOUR = 3600000;
const WEATHER_FIELDS = "temperature_2m,relative_humidity_2m,shortwave_radiation";
const place = `latitude=${SITE.latitude}&longitude=${SITE.longitude}&timeformat=unixtime&timezone=GMT`;

async function getJson(url, fetchImpl) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Open-Meteo HTTP ${response.status}`);
  return response.json();
}

function merge(target, hourly, map) {
  (hourly?.time || []).forEach((seconds, index) => {
    if (!Number.isFinite(seconds)) return;
    const t = seconds * 1000;
    const row = (target.get(t) || target.set(t, { t }).get(t));
    for (const [field, name] of Object.entries(map)) {
      const value = hourly[field]?.[index];
      if (Number.isFinite(value)) row[name] = value;
    }
  });
}

const WEATHER_MAP = { temperature_2m: "temperature", relative_humidity_2m: "humidity", shortwave_radiation: "solar" };

// Recent days and the forecast: { hours: [{ t, temperature, humidity, solar, pm25 }], fetchedAt }.
export async function fetchRecentOutdoor({ pastDays = 7, forecastDays = 3, fetchImpl = fetch } = {}) {
  const rows = new Map();
  const [weather, air] = await Promise.allSettled([
    getJson(`https://api.open-meteo.com/v1/forecast?${place}&hourly=${WEATHER_FIELDS}&past_days=${pastDays}&forecast_days=${forecastDays}`, fetchImpl),
    getJson(`https://air-quality-api.open-meteo.com/v1/air-quality?${place}&hourly=pm2_5&past_days=${pastDays}&forecast_days=${forecastDays}`, fetchImpl),
  ]);
  if (weather.status !== "fulfilled") throw weather.reason;
  merge(rows, weather.value.hourly, WEATHER_MAP);
  // An empty 200 response should not suppress the next refresh for 30 min.
  if (![...rows.values()].some(r => [r.temperature, r.humidity, r.solar].some(Number.isFinite)))
    throw new Error("Open-Meteo returned no usable weather observations");
  if (air.status === "fulfilled") merge(rows, air.value.hourly, { pm2_5: "pm25" });
  return { hours: [...rows.values()].sort((a, b) => a.t - b.t), fetchedAt: Date.now() };
}

// Full history for backtests, cached in one file. fromKey/toKey are YYYY-MM-DD (UTC dates).
export async function loadOutdoorHistory({ fromKey, toKey, cacheFile, fetchImpl = fetch, refresh = false }) {
  if (!refresh) {
    try {
      const cached = JSON.parse(await readFile(cacheFile, "utf8"));
      if (cached.fromKey <= fromKey && cached.toKey >= toKey) return cached;
    } catch { /* no cache yet */ }
  }
  const rows = new Map();
  const archiveEnd = new Date(Date.parse(`${toKey}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10);
  if (archiveEnd > fromKey) {
    merge(rows, (await getJson(`https://archive-api.open-meteo.com/v1/archive?${place}&hourly=${WEATHER_FIELDS}&start_date=${fromKey}&end_date=${archiveEnd}`, fetchImpl)).hourly, WEATHER_MAP);
  }
  try {
    merge(rows, (await getJson(`https://air-quality-api.open-meteo.com/v1/air-quality?${place}&hourly=pm2_5&start_date=${fromKey}&end_date=${toKey}`, fetchImpl)).hourly, { pm2_5: "pm25" });
  } catch { /* PM2.5 history is optional */ }
  const recent = await fetchRecentOutdoor({ pastDays: 10, forecastDays: 1, fetchImpl });
  for (const row of recent.hours) rows.set(row.t, { ...(rows.get(row.t) || {}), ...row });
  const result = { fromKey, toKey, hours: [...rows.values()].sort((a, b) => a.t - b.t), fetchedAt: Date.now() };
  await mkdir(path.dirname(cacheFile), { recursive: true });
  await writeFile(cacheFile, JSON.stringify(result));
  return result;
}

// Hourly rows → linear interpolation onto arbitrary times. Returns null outside the covered span
// or across a gap of more than three hours.
export function outdoorSampler(hours, field) {
  const points = hours.filter((row) => Number.isFinite(row[field]));
  return (tMs) => {
    let low = 0;
    let high = points.length - 1;
    if (high < 0 || tMs < points[0].t - HOUR || tMs > points[high].t + HOUR) return null;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (points[middle].t <= tMs) low = middle; else high = middle;
    }
    const a = points[low];
    const b = points[high];
    if (b.t - a.t > 3 * HOUR) return null;
    if (b.t === a.t) return a[field];
    const weight = Math.min(1, Math.max(0, (tMs - a.t) / (b.t - a.t)));
    return a[field] + (b[field] - a[field]) * weight;
  };
}

// Downloads the full ZB202 sensor history into a local cache on a 10-minute grid, one file per
// Hong Kong day, so model fitting and backtests never have to query InfluxDB again.
//   npm run forecast:fetch -- [--from 2026-08-14] [--days 120] [--refresh]
// Completed days are kept; today and yesterday are always refreshed.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { projectRoot } from "../strategy/config.mjs";
import { parseArgs } from "../strategy/csv.mjs";

export const GRID_MS = 10 * 60000;
export const MAX_FORECAST_DAYS = 4;
const DAY_MS = 144 * GRID_MS;
export const HK_OFFSET_MS = 8 * 3600000;
export const cacheDir = path.join(projectRoot, "data", "forecast", "cache");
export const FIRST_DAY = "2026-08-14"; // CO₂ history starts here.

export const dayStartMs = (dateKey) => Date.parse(`${dateKey}T00:00:00+08:00`);
export const dateKeyOf = (tMs) => new Date(tMs + HK_OFFSET_MS).toISOString().slice(0, 10);

const q = JSON.stringify;

// Keep the offline training cache general. For live inference ask only for the
// fields consumed by buildDataset, including both occupancy and its count.
const FORECAST_FIELDS = [
  "co2_ppm", "temperature_c", "relative_humidity_pct", "pm2_5_ugm3", "pm10_ugm3", "tvoc_index",
  "pir", "light_level", "pressure_hpa", "noise_laeq_db", "active_power", "occupancy",
];
function meanQuery(bucket, from, to, serving) {
  const filter = serving ? FORECAST_FIELDS.map(field => `r._field == ${q(field)}`).join(" or ")
    : 'r._field != "battery_pct" and r._field != "tamper_status"';
  return `from(bucket: ${q(bucket)})
  |> range(start: time(v: ${q(new Date(from).toISOString())}), stop: time(v: ${q(new Date(to).toISOString())}))
  |> filter(fn: (r) => ${filter})
  |> toFloat()
  |> aggregateWindow(every: 10m, fn: mean, createEmpty: false)
  |> keep(columns: ["_time", "_value", "_measurement", "_field"])`;
}

// Number of raw reports per window for event-driven devices (door contacts, seat sensors).
function countQuery(bucket, from, to) {
  return `from(bucket: ${q(bucket)})
  |> range(start: time(v: ${q(new Date(from).toISOString())}), stop: time(v: ${q(new Date(to).toISOString())}))
  |> filter(fn: (r) => r._measurement =~ /^(WS301|VS341)/ and (r._field == "magnet_status" or r._field == "occupancy"))
  |> toFloat()
  |> aggregateWindow(every: 10m, fn: count, createEmpty: false)
  |> keep(columns: ["_time", "_value", "_measurement", "_field"])`;
}

// Pack results during CSV decoding. Influx's collectRows mapper discards
// undefined, so the client never materializes a second copy of the whole batch.
// Every query starts at midnight HKT. A label of 00:00 belongs to the previous
// day's final slot, even if tables or rows arrive out of chronological order.
async function readDays(queryApi, bucket, dateKey, count, closedThrough, serving) {
  const from = dayStartMs(dateKey);
  const to = Math.min(from + count * DAY_MS, closedThrough);
  const days = Array.from({ length: count }, (_, i) => {
    const start = from + i * DAY_MS;
    return { date: dateKeyOf(start), from: start, stepMs: GRID_MS, series: {} };
  });
  if (to <= from) return days;
  function accept(row, suffix) {
    const stamp = Date.parse(row?._time);
    const slot = (stamp - from) / GRID_MS - 1;
    if (!Number.isInteger(slot) || slot < 0 || stamp > to ||
        typeof row._measurement !== "string" || !row._measurement ||
        typeof row._field !== "string" || !row._field) return;
    const raw = row._value;
    const value = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
    if (!Number.isFinite(value)) return;
    const series = days[Math.floor(slot / 144)].series;
    const key = `${row._measurement.toUpperCase()}.${row._field}${suffix}`;
    (series[key] ||= new Array(144).fill(null))[slot % 144] = Math.round(value * 1000) / 1000;
  }
  async function collect(query, suffix) {
    const rows = await queryApi.collectRows(query, (values, meta) => {
      accept(meta.toObject(values), suffix);
    });
    // Also support query adapters that return already-decoded objects.
    for (const row of rows) accept(row, suffix);
  }
  // Drain both queries before retrying. Never cache a batch missing one of
  // its two streams, or issue a second batch while a sibling request is busy.
  const results = await Promise.allSettled([
    collect(meanQuery(bucket, from, to, serving), ""),
    collect(countQuery(bucket, from, to), "#n"),
  ]);
  const failed = results.filter(result => result.status === "rejected").map(result => result.reason);
  if (failed.length === 1) throw failed[0];
  if (failed.length > 1) throw new AggregateError(failed, failed.map(e => e?.message ?? "Query failed").join(" / "));
  return days;
}

export function fetchForecastDays(queryApi, bucket, first, count, asOf) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_FORECAST_DAYS ||
      !Number.isFinite(dayStartMs(first)) || !Number.isFinite(asOf)) throw new RangeError("Invalid forecast day range");
  return readDays(queryApi, bucket, first, count, Math.floor(asOf / GRID_MS) * GRID_MS, true);
}

export async function fetchDay(queryApi, bucket, dateKey) {
  const [day] = await readDays(queryApi, bucket, dateKey, 1, Infinity, false);
  return day;
}

// Day objects → continuous arrays: { t: [ms…], series: { "AM103_05.co2_ppm": [value|null…] } }.
// Slot i covers (t[i] − 10 min, t[i]]. `dayOf(dateKey)` returns a fetched day or null.
export function assembleDays(dayOf, from, to) {
  const t = [];
  const series = {};
  let slots = 0;
  for (let day = dayStartMs(from); day <= dayStartMs(to); day += 86400000) {
    const file = dayOf(dateKeyOf(day));
    for (let i = 0; i < 144; i += 1) t.push(day + (i + 1) * GRID_MS);
    for (const [key, values] of Object.entries(file?.series || {})) {
      const target = (series[key] ||= []);
      while (target.length < slots) target.push(null);
      target.push(...values);
    }
    slots += 144;
    for (const values of Object.values(series)) while (values.length < slots) values.push(null);
  }
  return { t, series };
}

export async function loadCache({ from = FIRST_DAY, to = dateKeyOf(Date.now()), dir = cacheDir } = {}) {
  const days = new Map();
  for (let day = dayStartMs(from); day <= dayStartMs(to); day += 86400000) {
    try { days.set(dateKeyOf(day), JSON.parse(await readFile(path.join(dir, `${dateKeyOf(day)}.json`), "utf8"))); } catch { /* missing day stays empty */ }
  }
  return assembleDays((key) => days.get(key) || null, from, to);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await import("dotenv/config");
  const { InfluxDB } = await import("@influxdata/influxdb-client");
  const { ZB202_INFLUX_URL: url, ZB202_INFLUX_TOKEN: token, ZB202_INFLUX_ORG: org, ZB202_INFLUX_BUCKET: bucket = "zb202_iot" } = process.env;
  if (!url || !token || !org) throw new Error("Set ZB202_INFLUX_URL, ZB202_INFLUX_TOKEN and ZB202_INFLUX_ORG in .env");
  const queryApi = new InfluxDB({ url, token, timeout: 180000 }).getQueryApi(org);
  await mkdir(cacheDir, { recursive: true });
  const today = dateKeyOf(Date.now());
  const first = typeof args.from === "string" ? args.from : FIRST_DAY;
  const refreshFrom = dayStartMs(today) - 86400000;
  let fetched = 0;
  for (let day = dayStartMs(first); day <= dayStartMs(today); day += 86400000) {
    const key = dateKeyOf(day);
    const file = path.join(cacheDir, `${key}.json`);
    if (!args.refresh && day < refreshFrom) {
      try { await readFile(file); continue; } catch { /* not cached yet */ }
    }
    for (let attempt = 1; ; attempt += 1) {
      try {
        const result = await fetchDay(queryApi, bucket, key);
        await writeFile(file, JSON.stringify(result));
        fetched += 1;
        console.log(`${key}: ${Object.keys(result.series).length} series`);
        break;
      } catch (error) {
        if (attempt >= 3) { console.warn(`${key}: failed (${error.message})`); break; }
      }
    }
  }
  console.log(`Fetched ${fetched} day(s) into ${path.relative(process.cwd(), cacheDir)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exit(1); });
}

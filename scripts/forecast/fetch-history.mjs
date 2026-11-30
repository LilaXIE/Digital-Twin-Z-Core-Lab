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
export const HK_OFFSET_MS = 8 * 3600000;
export const cacheDir = path.join(projectRoot, "data", "forecast", "cache");
export const FIRST_DAY = "2026-08-14"; // CO₂ history starts here.

export const dayStartMs = (dateKey) => Date.parse(`${dateKey}T00:00:00+08:00`);
export const dateKeyOf = (tMs) => new Date(tMs + HK_OFFSET_MS).toISOString().slice(0, 10);

const q = JSON.stringify;

// Every numeric field of every device, averaged over 10-minute windows (window labelled by its end).
function meanQuery(bucket, from, to) {
  return `from(bucket: ${q(bucket)})
  |> range(start: time(v: ${q(new Date(from).toISOString())}), stop: time(v: ${q(new Date(to).toISOString())}))
  |> filter(fn: (r) => r._field != "battery_pct" and r._field != "tamper_status")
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

function pack(rows, from, suffix = "") {
  const series = {};
  for (const row of rows) {
    const index = Math.round((Date.parse(row._time) - from) / GRID_MS) - 1; // window end → slot index
    const value = Number(row._value);
    if (index < 0 || index >= 144 || !Number.isFinite(value)) continue;
    const key = `${String(row._measurement).toUpperCase()}.${row._field}${suffix}`;
    (series[key] ||= new Array(144).fill(null))[index] = Math.round(value * 1000) / 1000;
  }
  return series;
}

export async function fetchDay(queryApi, bucket, dateKey) {
  const from = dayStartMs(dateKey);
  const to = from + 86400000;
  const [means, counts] = await Promise.all([
    queryApi.collectRows(meanQuery(bucket, from, to)),
    queryApi.collectRows(countQuery(bucket, from, to)),
  ]);
  return { date: dateKey, from, stepMs: GRID_MS, series: { ...pack(means, from), ...pack(counts, from, "#n") } };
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

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exit(1); });
}

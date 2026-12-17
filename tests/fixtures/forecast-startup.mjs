// Deterministic offline transport. It cannot open a socket, read .env or
// write a cache. Its only delay is the fixed per-round-trip test parameter.
import { setTimeout as delay } from "node:timers/promises";
import { dateKeyOf, dayStartMs, fetchDay, GRID_MS } from "../../scripts/forecast/fetch-history.mjs";
import { ForecastService } from "../../scripts/forecast/service.mjs";

export const at = Date.parse("2026-12-15T15:40:06.512+08:00");
export const day = 144 * GRID_MS;
export function parseQuery(query) {
  const [, from, to] = /range\(start: time\(v: "([^"]+)"\), stop: time\(v: "([^"]+)"\)\)/.exec(query);
  return { from: Date.parse(from), to: Date.parse(to), counts: query.includes("fn: count") };
}

// Synthetic ten-minute measurements for all model inputs. Include gaps,
// anonymous seat reports, two event channels and genuine zero-valued readings.
function emitRows({ from, to, counts }, stop, emit) {
  for (let t = Math.min(to, Math.floor(stop / GRID_MS) * GRID_MS); t > from; t -= GRID_MS) {
    const iso = new Date(t).toISOString(), i = t / GRID_MS;
    const put = (id, field, value) => emit({ _time: iso, _measurement: id, _field: field, _value: value });
    if (i % 17 === 0) put("WS301_01", "magnet_status", counts ? 2 : 0.5);
    if (i % 15 === 0) for (let k = 1; k <= 10; k++)
      put("VS341_" + String(k).padStart(2, "0"), "occupancy", counts ? 1 : Number((i + k) % 5 === 0));
    if (counts || i % 31 === 0) continue;
    const phase = Math.cos(i * Math.PI / 72);
    for (const [k, sensor] of ["am103_05", "AM103_06", "AM103_07", "AM103_08", "AM308_01"].entries()) {
      put(sensor, "co2_ppm", 505 + 30 * phase + k);
      put(sensor, "temperature_c", 24 + phase + .03 * k);
      put(sensor, "relative_humidity_pct", 56 - phase + .08 * k);
    }
    for (const [field, val] of [["pm2_5_ugm3", 8], ["pm10_ugm3", 11], ["tvoc_index", 1.1],
      ["pir", 0], ["light_level", 3], ["pressure_hpa", 1012]]) put("AM308_01", field, val);
    put("WS302_01", "noise_laeq_db", 44 + phase);
    put("WS523_02", "active_power", 32 + 5 * phase);
  }
}

export function transport({ latency = 0, clock = () => at, mapped = true, before, empty = false } = {}) {
  const stats = { calls: [], concurrent: 0, peak: 0, weather: 0, overlap: false, rows: 0, retained: 0 };
  const queryApi = {
    async collectRows(query, mapper) {
      const spec = parseQuery(query);
      const id = stats.calls.push(spec);
      stats.peak = Math.max(stats.peak, ++stats.concurrent);
      try {
        if (before) await before(spec, id);
        if (latency) await delay(latency);
        const rows = [];
        const meta = { toObject: value => value };
        const fields = new Set([...query.matchAll(/r\._field == "([^"]+)"/g)].map(match => match[1]));
        if (!empty) emitRows(spec, clock(), row => {
          // Model-serving Flux pushes field selection before aggregation.
          if (!spec.counts && fields.size && !fields.has(row._field)) return;
          stats.rows++;
          const result = mapped && mapper ? mapper(row, meta) : row;
          if (result !== undefined) rows.push(result);
        });
        stats.retained = Math.max(stats.retained, rows.length);
        return rows;
      } finally { stats.concurrent--; }
    },
  };
  async function fetchImpl(url) {
    stats.weather++;
    if (stats.concurrent) stats.overlap = true;
    if (latency) await delay(latency);
    const time = Array.from({ length: 480 }, (_, i) => Math.floor(at / 3600000 + i - 410) * 3600);
    const hourly = url.includes("air-quality") ? { time, pm2_5: time.map(() => 18) } : {
      time, temperature_2m: time.map(() => 22), relative_humidity_2m: time.map(() => 66),
      shortwave_radiation: time.map(() => 100),
    };
    return { ok: true, json: async () => ({ hourly }) };
  }
  return { stats, queryApi, now: clock, fetchImpl };
}

// Original request schedule, same model, same closed-slot input, same clock.
// The legacy adapter materializes the two result arrays as collectRows did.
export async function serialInputs(service) {
  const start = dayStartMs(service.firstDay());
  for (let i = 0; i < 16; i++) {
    const key = dateKeyOf(start + i * day);
    const value = await fetchDay(service.queryApi, service.bucket, key);
    service.days.set(key, value);
  }
  await service.refreshOutdoor();
}

export async function coldRun(model, serial, latency) {
  const fixture = transport({ latency, mapped: !serial });
  const service = new ForecastService({ ...model, ...fixture });
  let loaded;
  const dataset = service.dataset.bind(service);
  service.dataset = (...args) => { loaded = performance.now(); return dataset(...args); };
  const start = performance.now();
  if (serial) await serialInputs(service);
  const result = serial ? service.compute(service.dataset()) : await service.tick();
  return { fixture, service, result, historyMs: loaded - start, forecastMs: performance.now() - start };
}

// Offline only, without secrets or network I/O. Use a fixed mock latency to
// isolate the effect of round-trip count. Alternate execution order after warmup.
import assert from "node:assert/strict";
import { loadForecastModel } from "../scripts/forecast/service.mjs";
import { at, coldRun } from "./fixtures/forecast-startup.mjs";

const latency = Number(process.argv[2] ?? 25);
const repeats = Number(process.argv[3] ?? 5);
if (!Number.isInteger(latency) || latency < 0 || latency > 500 ||
    !Number.isInteger(repeats) || repeats < 1 || repeats > 20)
  throw new Error("Usage: node tests/forecast-startup-bench.mjs [mock latency 0–500 ms] [1–20 runs]");
const model = await loadForecastModel();
const samples = [[], []];
for (let i = 0; i <= repeats; i++) {
  const pair = [];
  for (const index of i % 2 ? [0, 1] : [1, 0]) {
    const run = await coldRun(model, index === 0, i ? latency : 0);
    pair[index] = run.result;
    if (i) {
      const stats = run.fixture.stats;
      samples[index].push({
        requests: stats.calls.length, peak: stats.peak,
        maxCollectedRows: stats.retained, weatherRequests: stats.weather,
        inputMs: run.historyMs, forecastMs: run.forecastMs,
      });
    }
  }
  assert.deepEqual(pair[1], pair[0]);
}
const median = values => {
  const x = [...values].sort((a, b) => a - b);
  return (x[(x.length - 1) >> 1] + x[x.length >> 1]) / 2;
};
const [serial, batched] = samples.map(rows => Object.fromEntries(Object.keys(rows[0])
  .map(key => [key, +median(rows.map(r => r[key])).toFixed(2)])));
console.log(JSON.stringify({
  mode: "offline synthetic rows, fixed per-request delay, checked-in forecast model",
  fixtureUtc: new Date(at).toISOString(), modelTrainedAt: model.model.trainedAt,
  latencyMs: latency, measuredRuns: repeats, allFieldsEqual: true, serial, batched,
  medianInputSpeedup: +(serial.inputMs / batched.inputMs).toFixed(2),
  medianFullForecastSpeedup: +(serial.forecastMs / batched.forecastMs).toFixed(2),
}, null, 2));

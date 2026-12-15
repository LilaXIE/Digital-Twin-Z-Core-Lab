// Prediction ranges from past forecast errors (split conformal prediction), with the adaptive
// update of Gibbs & Candès (2021): after every scored forecast the quantile used for the range
// moves up when the range missed and down when it held, so the long-run share of hits tracks the
// nominal level even when the room's behaviour drifts.
import { quantile } from "./metrics.mjs";

export const BANDS = [0.5, 0.8, 0.95];
const GAMMA = 0.01;

export class AdaptiveLevel {
  constructor(level, gamma = GAMMA) { this.level = level; this.gamma = gamma; this.q = level; }
  // Quantile of the absolute-error pool to use now.
  get current() { return Math.min(0.999, Math.max(0.05, this.q)); }
  update(hit) { this.q += this.gamma * ((hit ? 0 : 1) - (1 - this.level)); this.q = Math.min(1.2, Math.max(0, this.q)); }
}

// Sorted absolute errors, split by whether the target time is in working hours.
export function errorPools(records) {
  const pools = { work: [], off: [] };
  for (const record of records) if (Number.isFinite(record.error)) pools[record.work ? "work" : "off"].push(Math.abs(record.error));
  pools.work.sort((a, b) => a - b);
  pools.off.sort((a, b) => a - b);
  return pools;
}

// Half-width of the range at `q`; a group with too few errors borrows the other group's pool.
export function halfWidth(pools, work, q) {
  const own = pools[work ? "work" : "off"];
  const pool = own.length >= 30 ? own : (pools.work.length >= pools.off.length ? pools.work : pools.off);
  return pool.length >= 30 ? quantile(pool, q) : null;
}

// Fixed quantiles per band for storing with a trained model: { work: [..], off: [..] } as
// 101 percentiles (0…100 %) of the absolute error, enough to read any adaptive level.
export function percentileTable(pools) {
  const table = (pool) => (pool.length >= 30 ? Array.from({ length: 101 }, (_, k) => Math.round(quantile(pool, k / 100) * 1000) / 1000) : null);
  return { work: table(pools.work), off: table(pools.off) };
}

export function halfWidthFromTable(table, work, q) {
  const row = table?.[work ? "work" : "off"] || table?.work || table?.off;
  if (!row) return null;
  if (q >= 1) return row[100] * (1 + (q - 1) * 5); // beyond the largest error seen: stretch it
  const position = Math.max(0, q) * 100;
  const low = Math.floor(position);
  return row[low] + (row[Math.min(100, low + 1)] - row[low]) * (position - low);
}

// Replay, validation and the published band must all use the same output
// bounds. A value above the PM model's ceiling can never count as covered.
export function boundedRange(value, half, spec) {
  if (!Number.isFinite(value) || !Number.isFinite(half) || half < 0) return null;
  return [Math.max(spec.min, value - half), Math.min(spec.max, value + half)];
}

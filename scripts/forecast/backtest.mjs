// Rolling-origin backtest of every complexity level, then training of the model the bridge serves.
//   npm run forecast:train -- [--weeks 6] [--no-write]
// Each test week is forecast by models that saw only earlier data (profiles included). The report
// gives the error of each level per target and lead time, the level chosen, and how often the
// prediction ranges held when calibrated on earlier weeks only.
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { projectRoot } from "../strategy/config.mjs";
import { parseArgs } from "../strategy/csv.mjs";
import { buildDataset, coverage } from "./dataset.mjs";
import { cacheDir, dateKeyOf, loadCache } from "./fetch-history.mjs";
import { AdaptiveLevel, BANDS, boundedRange, errorPools, halfWidth, percentileTable } from "./conformal.mjs";
import { intervalScores, pointScores, skill } from "./metrics.mjs";
import { isWork } from "./grid.mjs";
import { FEATURE_NAMES, HORIZONS, LEVELS, TARGETS, featureRow, fitHorizon, makeContext, predictLevels, treeImportance } from "./model.mjs";
import { loadOutdoorHistory, outdoorSampler } from "./outdoor.mjs";

export const forecastDir = path.join(projectRoot, "data", "forecast");
const WEEK = 7 * 144;
export const TRAIN_WEEKS = 52; // use all history; a shorter window did not help in the backtest
export const CALIBRATION_FOLDS = 4; // ranges come from the errors of the most recent four test weeks
const finite = Number.isFinite;
const round = (value, digits = 2) => (finite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null);

export function outdoorSamplers(hours) {
  return Object.fromEntries(["temperature", "humidity", "solar", "pm25"].map((field) => [field, outdoorSampler(hours, field)]));
}

// A more complex level must beat the simpler one by this share of MAE to be chosen.
const PARSIMONY = 0.02;
export function chooseLevel(maeByLevel) {
  let chosen = null;
  for (const level of LEVELS) {
    const mae = maeByLevel[level];
    if (!finite(mae)) continue;
    if (chosen === null || mae < maeByLevel[chosen] * (1 - PARSIMONY)) chosen = level;
  }
  return chosen;
}

export function runBacktest({ ds, outdoor, minTrainWeeks = 4, testStride = 3, trainStride = 2, targets = Object.keys(TARGETS), log = () => {} }) {
  const first = ds.co2.findIndex(finite);
  const last = ds.n - 1 - [...ds.co2].reverse().findIndex(finite);
  const folds = [];
  for (let start = first + minTrainWeeks * WEEK; start + WEEK / 2 < last; start += WEEK) folds.push({ start, end: Math.min(last + 1, start + WEEK) });
  const records = {}; // target → h → [{ fold, i, actual, work, <level>: prediction }]
  for (const target of targets) records[target] = Object.fromEntries(HORIZONS.map((h) => [h, []]));

  folds.forEach((fold, foldIndex) => {
    const context = makeContext(ds, outdoor, fold.start);
    for (const target of targets) {
      for (const h of HORIZONS) {
        const fitted = fitHorizon(context, target, h, Math.max(first, fold.start - TRAIN_WEEKS * WEEK), fold.start, { stride: trainStride });
        for (let i = fold.start; i < fold.end && i + h < ds.n; i += testStride) {
          const actual = ds.measured[target][i + h];
          if (!finite(actual) || !finite(ds.measured[target][i])) continue; // score real readings from real origins
          const row = featureRow(context, target, i, h);
          if (!row) continue;
          const clock = context.clocks[i + h];
          records[target][h].push({ fold: foldIndex, i, actual, work: isWork(clock), ...predictLevels(fitted, row, TARGETS[target]) });
        }
      }
    }
    log(`fold ${foldIndex + 1}/${folds.length} (test from ${dateKeyOf(ds.t[fold.start])})`);
  });

  const report = { folds: folds.map((fold) => ({ from: dateKeyOf(ds.t[fold.start]), to: dateKeyOf(ds.t[fold.end - 1]) })), targets: {} };
  for (const target of targets) {
    const perHorizon = [];
    for (const h of HORIZONS) {
      const rows = records[target][h];
      const scores = Object.fromEntries(LEVELS.map((level) => [level, pointScores(rows.map((row) => ({ actual: row.actual, predicted: row[level] })))]));
      const mae = Object.fromEntries(LEVELS.map((level) => [level, scores[level].mae]));
      const chosen = chooseLevel(mae);
      const best = Math.min(mae.persistence ?? Infinity, mae.profile ?? Infinity);
      // Ranges for a forecast use only errors already known when it was issued: the pool is the
      // previous test weeks, and the adaptive level is updated only by forecasts whose target
      // time has passed.
      const intervals = Object.fromEntries(BANDS.map((level) => [level, []]));
      const adaptive = Object.fromEntries(BANDS.map((level) => [level, new AdaptiveLevel(level)]));
      const pending = [];
      for (let k = 1; k < folds.length; k += 1) {
        // An origin near the previous week's end can have its target inside
        // this test week. Exclude it until that outcome is actually available.
        const pools = errorPools(rows.filter((row) => row.fold < k && row.fold >= k - CALIBRATION_FOLDS &&
          row.i + h < folds[k].start && finite(row[chosen])).map((row) => ({ work: row.work, error: row[chosen] - row.actual })));
        for (const row of rows.filter((item) => item.fold === k && finite(item[chosen]))) {
          while (pending.length && pending[0].due <= row.i) { const done = pending.shift(); adaptive[done.level].update(done.hit); }
          for (const level of BANDS) {
            const half = halfWidth(pools, row.work, adaptive[level].current);
            const interval = boundedRange(row[chosen], half, TARGETS[target]);
            if (!interval) continue;
            const entry = { actual: row.actual, low: interval[0], high: interval[1] };
            intervals[level].push(entry);
            pending.push({ due: row.i + h, level, hit: entry.actual >= entry.low && entry.actual <= entry.high });
          }
        }
      }
      const split = (flag) => pointScores(rows.filter((row) => row.work === flag).map((row) => ({ actual: row.actual, predicted: row[chosen] })));
      perHorizon.push({
        minutes: h * 10, samples: rows.length, chosen,
        mae: Object.fromEntries(LEVELS.map((level) => [level, round(mae[level], 3)])),
        rmse: round(scores[chosen].rmse, 3), bias: round(scores[chosen].bias, 3),
        skillVsPersistence: round(skill(mae[chosen], mae.persistence), 3),
        skillVsProfile: round(skill(mae[chosen], mae.profile), 3),
        skillVsBestNaive: round(skill(mae[chosen], best), 3),
        maeWork: round(split(true).mae, 3), maeOff: round(split(false).mae, 3),
        coverage: Object.fromEntries(BANDS.map((level) => { const score = intervalScores(intervals[level], level); return [level, { held: round(score.coverage, 3), width: round(score.width, 2) }]; })),
      });
    }
    report.targets[target] = { unit: TARGETS[target].unit, dataShare: round(coverage(ds[target].slice(first, last + 1)), 3), horizons: perHorizon };
  }
  return { report, records, first, last };
}

// Final model: fitted on all data, with the level chosen by the backtest and ranges from its
// out-of-sample errors.
export function trainFinal({ ds, outdoor, report, records, first, last }) {
  const context = makeContext(ds, outdoor, last + 1);
  const model = { trainedAt: new Date().toISOString(), dataFrom: dateKeyOf(ds.t[first]), dataTo: dateKeyOf(ds.t[last]), featureNames: FEATURE_NAMES, horizons: HORIZONS, bands: BANDS, profiles: {}, targets: {} };
  for (const [name, profile] of Object.entries(context.profiles)) model.profiles[name] = profile.table.map((day) => day.map((value) => round(value, 3)));
  for (const target of Object.keys(report.targets)) {
    const entries = [];
    report.targets[target].horizons.forEach((summary, index) => {
      const h = HORIZONS[index];
      const level = summary.chosen;
      const fitted = fitHorizon(context, target, h, first, last + 1, { withTrees: level === "boosted" });
      const recent = records[target][h].filter((row) => row.fold >= report.folds.length - CALIBRATION_FOLDS);
      const ranges = Object.fromEntries(LEVELS.map((name) => [name, percentileTable(errorPools(recent.filter((row) => finite(row[name])).map((row) => ({ work: row.work, error: row[name] - row.actual }))))]));
      entries.push({
        h, level, damping: round(fitted.damping, 4), samples: fitted.samples,
        ridge: level === "ridge" || level === "boosted" ? { mean: fitted.ridge.mean.map((v) => round(v, 5)), scale: fitted.ridge.scale.map((v) => round(v, 5)), beta: fitted.ridge.beta.map((v) => round(v, 5)), intercept: round(fitted.ridge.intercept, 5) } : null,
        trees: level === "boosted" ? compactTrees(fitted.trees) : null,
        importance: level === "boosted" ? treeImportance(fitted.trees).slice(0, 6).map((item) => ({ name: item.name, share: round(item.share, 3) })) : null,
        ranges,
      });
    });
    model.targets[target] = entries;
  }
  return model;
}

function compactTrees(trees) {
  const pack = (node) => (node.left ? { f: node.feature, b: node.bin, g: round(node.gain, 4), l: pack(node.left), r: pack(node.right) } : { v: round(node.value, 5) });
  return { rate: trees.rate, edges: trees.edges.map((cut) => cut.map((value) => round(value, 5))), forest: trees.forest.map(pack) };
}

function printReport(report) {
  for (const [target, entry] of Object.entries(report.targets)) {
    console.log(`\n${target} (${entry.unit || "index"}), data share ${Math.round(entry.dataShare * 100)}%`);
    console.log("lead    n     persist profile damped  ridge   boosted | chosen       skill  work/off MAE   80% held (±)");
    for (const row of entry.horizons) {
      const lead = row.minutes < 60 ? `${row.minutes}m` : `${row.minutes / 60}h`;
      const cells = LEVELS.map((level) => String(row.mae[level] ?? "-").padEnd(7)).join(" ");
      console.log(`${lead.padEnd(7)} ${String(row.samples).padEnd(5)} ${cells} | ${row.chosen.padEnd(12)} ${String(row.skillVsBestNaive).padEnd(6)} ${row.maeWork}/${row.maeOff}`.padEnd(100) + ` ${row.coverage[0.8].held} (${row.coverage[0.8].width / 2})`);
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cache = await loadCache();
  const ds = buildDataset(cache);
  const first = ds.co2.findIndex(finite);
  if (first < 0) throw new Error("No cached history. Run: npm run forecast:fetch");
  const outdoorHistory = await loadOutdoorHistory({ fromKey: dateKeyOf(ds.t[first] - 86400000), toKey: dateKeyOf(Date.now()), cacheFile: path.join(cacheDir, "outdoor.json") });
  const outdoor = outdoorSamplers(outdoorHistory.hours);
  const started = Date.now();
  const result = runBacktest({ ds, outdoor, log: (line) => console.log(line) });
  printReport(result.report);
  console.log(`\nBacktest took ${Math.round((Date.now() - started) / 1000)} s`);
  if (args["no-write"]) return;
  await mkdir(forecastDir, { recursive: true });
  const model = trainFinal({ ds, outdoor, ...result });
  await writeFile(path.join(forecastDir, "backtest.json"), `${JSON.stringify({ generatedAt: new Date().toISOString(), sensorOffsetsPpm: ds.co2Offsets, ...result.report }, null, 1)}\n`);
  await writeFile(path.join(forecastDir, "model.json"), JSON.stringify(model));
  console.log("Wrote data/forecast/backtest.json and data/forecast/model.json");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error); process.exit(1); });
}

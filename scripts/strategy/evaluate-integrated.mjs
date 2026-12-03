// Replay two read-only bridge messages, as received or projected to their public modelling fields.
import { readFileSync } from "node:fs";
import { adaptiveBlend, occupancySensitivity, ventilationScenarios } from "../../web/src/twin/data/method-comparison.js";

const [forecastPath, recommendationPath] = process.argv.slice(2);
const fc = JSON.parse(readFileSync(forecastPath));
const rec = JSON.parse(readFileSync(recommendationPath));
const entry = fc.targets?.co2 ?? fc.co2;
const at = Date.parse(entry.now.t);
const aligned = Math.abs(Date.parse(rec.generatedAt) - at) <= 25 * 60000 &&
  Math.abs(Date.parse(fc.generatedAt) - at) <= 25 * 60000 && entry.quality.grade === "good";
const load = aligned ? occupancySensitivity(entry.history, rec, at)?.nominal : null;
const horizons = {};
for (const lead of [60, 180]) {
  const prediction = entry.points.find((p) => p.leadMinutes === lead)?.value;
  horizons[lead] = adaptiveBlend(entry.track[lead], lead, at, entry.now.value, prediction, rec.co2.limit);
}
const {value, upperError} = horizons[60];
const upper = aligned && Number.isFinite(value) && Number.isFinite(upperError) ? value + upperError : null;
const scenarios = [0, 2].map((extra) => ({
  extra, rows: ventilationScenarios(rec, {load, upper}, extra),
}));
console.log(JSON.stringify({issued:rec.generatedAt, observed:entry.now.t, load, upper, horizons, scenarios}, null, 2));

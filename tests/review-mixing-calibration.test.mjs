import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { AIR, historyGrid } from "../web/src/shared/history-grid.js";
import { DEFAULT_CONFIG } from "../scripts/strategy/config.mjs";
import { MIXING_METHOD, mixingCalibration, issuedMixingSnapshot, volumeFromMeasurement, mixingCsv } from "../web/src/review/mixing-calibration.js";
import { getLang, setLang } from "../web/src/twin/i18n.js";

const now = Date.parse("2026-12-15T12:00:00+08:00");
const close = (v, expected, tolerance = 1e-8) => {
  assert.ok(Number.isFinite(v) && Math.abs(v - expected) <= tolerance, v + " vs " + expected);
};

// Exact exponential with fixed individual sensor offsets. Only test fixtures;
// never imported in the app. Nights start at 20:00 HKT.
function history(days = 30, rate = 0.20) {
  const grid = historyGrid(days, now);
  const sensors = {};
  for (const [j, id] of AIR.entries()) {
    const co2 = Array.from({ length: grid.expected }, (_, i) => {
      const t = grid.start + (i + 1) * grid.stepMinutes * 60000;
      const hours = (t % 86400000) / 3600000 - 12;
      const excess = hours >= 0 && hours < 4 ? 200 * Math.exp(-rate * hours) : 0;
      return [t, 430 + (j - 2) * 10 + excess];
    });
    sensors[id] = { co2 };
  }
  return { ...grid, kind: "sampled", aggregation: "last", site: "ZB202", sensors, capturedAt: new Date(now).toISOString() };
}
const run = h => mixingCalibration(h, now);
const at = (h, id, t) => h.sensors[id].co2.find(p => p[0] === t);

test("native 20 and 72 minute windows yield the right HKT origin and rate, without resampling or counting probes as nights", () => {
  assert.ok(Object.isFrozen(MIXING_METHOD));
  close(MIXING_METHOD.referenceRate, 3.6 * DEFAULT_CONFIG.ventilation.ahuOffLps / DEFAULT_CONFIG.room.volumeM3);
  for (const days of [7, 30]) {
    const h = history(days);
    const copy = structuredClone(h);
    const r = run(h);
    assert.deepEqual(h, copy);
    assert.equal(r.minutes, days === 7 ? 220 : 216);
    assert.equal(r.fit.length, Math.floor(days * 2 / 3));
    assert.equal(r.fit.length, r.model.n);
    assert.equal(r.test.length, r.scores.n);
    assert.equal(r.fit.length + r.test.length, days);
    assert.ok(r.fit.every(row => row.votes === 5));
    assert.deepEqual(r.model.bg.sensors, [410, 420, 430, 440, 450]);
    close(r.model.rate, 0.20);
    close(r.model.q25, 0.20);
    close(r.model.q75, 0.20);
    const delta = r.model.sensitivity;
    assert.equal(delta.n, r.fit.length);
    assert.ok(delta.lower < delta.base && delta.higher > delta.base);
    close(r.scores.mae, 0);
    assert.ok(r.scores.reference > 0 && r.scores.persistence > r.scores.reference);
    assert.equal(r.decision, days === 7 ? "training" : "review");
    for (const row of [...r.fit, ...r.test]) {
      assert.equal(new Date(row.t).getUTCHours(), 12);
      assert.equal(row.trace.length, r.minutes / h.stepMinutes + 1);
      assert.equal(row.trace.at(-1).t, row.t + r.minutes * 60000);
    }
  }
});

test("the held-out future cannot train the floor, select nights, change rates or benefit from excluding adverse rebounds", () => {
  const h = history();
  const before = run(h), issue = before.test[0].t;
  for (const id of AIR) {
    for (const p of h.sensors[id].co2) {
      if (p[0] > issue && p[0] < issue + 86400000) p[1] += 520;
    }
  }
  const after = run(h);
  assert.deepEqual(before.model, after.model);
  assert.deepEqual(before.fit, after.fit);
  assert.equal(after.test[0].estimate, before.test[0].estimate);
  assert.equal(after.test[0].reference, before.test[0].reference);
  assert.equal(after.scores.n, before.scores.n);
  assert.equal(after.scores.under, 1);
  close(after.scores.mae, 520 / 10);
});

test("a better fixed control assumption blocks replacement even when persistence is far worse", () => {
  const h = history();
  const b = run(h), fixed = history(30, MIXING_METHOD.referenceRate);
  for (const id of AIR) {
    h.sensors[id].co2 = h.sensors[id].co2.map((row, i) => row[0] < b.test[0].t ? row : fixed.sensors[id].co2[i]);
  }
  const r = run(h);
  close(r.scores.reference, 0);
  assert.ok(r.scores.mae > 0 && r.scores.mae < r.scores.persistence);
  assert.equal(r.decision, "error");
});

const issued = { type: "recommendation", status: "ok", generatedAt: new Date(now - 1000).toISOString(),
  assumptions: { ahuOffLps: 23, volumeM3: 280, outdoorPpm: 433, calibratedAt: "2026-10-14T16:22:52.718Z" } };
const state = { rec: issued, valid: true, stale: false };
test("the separate issued snapshot documents the actual assumptions without backfilling prior nights", () => {
  const snap = issuedMixingSnapshot(state, now);
  close(snap.rate, 23 * 3.6 / 280);
  assert.notEqual(snap.rate, MIXING_METHOD.referenceRate);
  assert.equal(snap.calibrated, Date.parse(issued.assumptions.calibratedAt));
  assert.equal(snap.outdoorPpm, 433);
  for (const patch of [{ valid: false }, { stale: true }, { rec: null }]) {
    assert.equal(issuedMixingSnapshot({ ...state, ...patch }, now), null);
  }
  for (const patch of [
    { status: "no-data" }, { demo: true }, { site: "elsewhere" }, { generatedAt: new Date(now + 1).toISOString() },
    { assumptions: {} }, { assumptions: { volumeM3: 0, ahuOffLps: 23 } },
  ]) assert.equal(issuedMixingSnapshot({ ...state, rec: { ...issued, ...patch } }, now), null);
});

test("a flat probe is tolerated, two reject the fit, and a conflict never substitutes a value or bridges an invalid fit", () => {
  const h = history();
  const row = run(h).fit[0];
  for (const p of row.trace) at(h, AIR[0], p.t)[1] = 600;
  assert.equal(run(h).fit[0].votes, 4);
  close(run(h).fit[0].rate, 0.2);
  for (const p of row.trace) at(h, AIR[1], p.t)[1] = 600;
  assert.equal(run(h).fit[0].status, "discordant");
  assert.equal(run(h).model.n, 19);
  const second = run(h).fit[1];
  const p = at(h, AIR[0], second.trace[1].t);
  h.sensors[AIR[0]].co2.push(p.slice(), [p[0], p[1] + 15], p.slice());
  assert.equal(run(h).fit[1].status, "gap");
  assert.equal(run(h).model.n, 18);
});

test("only origin and outcome affect holdout pairing, and a lost outcome leaves a prediction but no zero error", () => {
  const h = history();
  const rows = run(h).test;
  at(h, AIR[0], rows[0].trace[1].t)[1] = null;
  at(h, AIR[1], rows[1].trace.at(-1).t)[1] = null;
  at(h, AIR[2], rows[2].t)[1] = null;
  const r = run(h);
  assert.equal(r.scores.n, 8);
  assert.equal(r.scores.eligible, 9);
  assert.equal(r.test[0].trace[1].actual, null);
  assert.equal(r.test[1].estimate, rows[1].estimate);
  assert.equal(r.test[1].actual, null);
  assert.equal(r.test[2].estimate, null);
  for (const row of rows) for (const id of AIR) at(h, id, row.t)[1] = 440;
  const weak = run(h);
  assert.equal(weak.scores.n, 0);
  assert.equal(weak.scores.mae, null);
  assert.equal(weak.scores.reference, null);
  assert.equal(weak.decision, "test");
});

test("incomplete background, demo, simulation, wrong cadence or future snapshots cannot masquerade as calibrated data", () => {
  const h = history();
  for (const patch of [
    { site: "other" }, { simulated: true }, { source: "csv" }, { kind: "demo" }, { stop: now + 1 },
    { stepMinutes: 10 }, { aggregation: "mean" }, { failed: [AIR[0]] }, { preview: true },
  ]) assert.equal(run({ ...h, ...patch }), null);
  for (const p of h.sensors[AIR[0]].co2) if (p[0] % 86400000 >= 19 * 3600000) p[1] = null;
  const r = run(h);
  assert.equal(r.decision, "floor");
  assert.equal(r.model.rate, null);
  assert.equal(r.scores.mae, null);
});

test("volume needs an independent, confirmed measurement for the fitted interval and a positive finite flow", () => {
  const r = run(history()), copy = structuredClone(r);
  const measured = { t: r.fit[0].t, confirmed: true, outdoorLps: 240 * 0.2 / 3.6 };
  for (const bad of [
    {}, { ...measured, confirmed: 1 }, { ...measured, t: r.test[0].t }, { ...measured, t: measured.t + 1 },
    ...[0, -1, NaN, Infinity, null, "13"].map(outdoorLps => ({ ...measured, outdoorLps })),
  ]) assert.equal(volumeFromMeasurement(r, bad), null);
  const v = volumeFromMeasurement(r, measured);
  close(v.volume, 240);
  assert.equal(v.outside, false);
  assert.ok(v.range[0] < v.volume && v.range[1] > v.volume);
  const out = volumeFromMeasurement(r, { ...measured, outdoorLps: 40 });
  close(out.volume, 720);
  assert.equal(out.outside, true);
  assert.deepEqual(r, copy);
});

test("CSV rows have exact UTC endpoints, identify the holdout, reproduce MAE and omit manual evidence", () => {
  const r = run(history());
  const { header, rows } = mixingCsv(r);
  assert.equal(rows.length, 30);
  assert.ok(rows.every(row => row.length === header.length));
  const records = rows.map(row => Object.fromEntries(row.map((x, i) => [header[i], x])));
  assert.equal(records[0].candidate_ppm, null);
  const pairs = records.filter(e => e.phase === "test" && e.candidate_ppm !== null);
  assert.ok(pairs.every(e => Date.parse(e.target_utc) - Date.parse(e.origin_utc) === e.horizon_min * 60000));
  const mae = key => pairs.reduce((s, row) => s + Math.abs(row[key] - row.actual_ppm), 0) / pairs.length;
  close(mae("candidate_ppm"), r.scores.mae);
  close(mae("persistence_ppm"), r.scores.persistence);
  close(mae("reference_ppm"), r.scores.reference);
  assert.doesNotMatch(header.join(), /volume|outdoorLps/);
});

test("the three languages render paired scores, inspectable native traces and a local-only volume check", {
  skip: typeof nodeModule.registerHooks !== "function" && "Requires synchronous Node module hooks",
}, async ctx => {
  const mocks = {
    "../state.js": "export const reducedMotion=null",
    "../styles/mixing-calibration.css": "",
    "./charts/timeline.js": "export const cssVar=x=>x,legend=ss=>ss.map(s=>s.label).join('|'),lineChart=(el,s)=>el.spec=s",
  };
  const hooks = nodeModule.registerHooks({
    resolve(id, options, next) {
      return Object.hasOwn(mocks,id) ? { shortCircuit:true, url:"data:text/javascript," + encodeURIComponent(mocks[id]) } : next(id,options);
    },
  });
  const original = getLang();
  ctx.after(() => { hooks.deregister(); setLang(original); delete globalThis.ResizeObserver; });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  const { mountMixing } = await import("../web/src/twin/ui/mixing-calibration.js");
  for (const [lang, expected] of [["zh", "夜间有效衰减率"], ["zh-Hant", "夜間有效衰減率"], ["en", "Night decay rate"]]) {
    const nodes = new Map();
    const get = k => {
      if (!nodes.has(k)) nodes.set(k, Object.assign(new EventTarget(), { querySelector: () => null, value: "0" }));
      return nodes.get(k);
    };
    const host = { querySelector: () => ({ querySelector: get }) };
    setLang(lang);
    const stop = mountMixing(host, run(history()), issuedMixingSnapshot(state, now));
    assert.ok(host.innerHTML.includes(expected));
    assert.match(host.innerHTML, /0\.200/);
    assert.match(host.innerHTML, /22 L\/s ÷ 280 m³ → 0\.283/);
    assert.match(host.innerHTML, /23 L\/s ÷ 280 m³ → 0\.296/);
    assert.doesNotMatch(host.innerHTML, /NaN|undefined|null/);
    const chart = get("[data-night-chart]");
    assert.equal(chart.spec.unit, "ppm");
    assert.equal(chart.spec.series.length, 3);
    assert.equal(chart.spec.series[0].points.length, 4);
    const before = chart.spec.xMin;
    get("[data-prev]").dispatchEvent(new Event("click"));
    assert.equal(chart.spec.xMin, before - 86400000);
    const input = get("[data-flow]"), check = get("[data-confirm]"), out = get("[data-estimate]");
    input.valueAsNumber = 240 * 0.2 / 3.6;
    input.dispatchEvent(new Event("input"));
    assert.doesNotMatch(out.textContent, /240\.0/);
    check.checked = true;
    check.dispatchEvent(new Event("change"));
    assert.match(out.textContent, /240\.0/);
    get("[data-flow-date]").dispatchEvent(new Event("change"));
    assert.equal(check.checked, false);
    assert.equal(input.value, "");
    stop();
  }
});

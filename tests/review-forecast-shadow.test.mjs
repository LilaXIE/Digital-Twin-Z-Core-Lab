import { test } from "node:test";
import assert from "node:assert/strict";
import { SLOT_MS as slot, inWorkHours } from "../scripts/forecast/grid.mjs";
import { LOOKBACK_MS, SHADOW_VERSION, auditScores, scoreGroup, shadowAt, shadowReplay } from "../scripts/forecast/shadow.mjs";
import { buildDataset } from "../scripts/forecast/dataset.mjs";
import { ForecastService } from "../scripts/forecast/service.mjs";

const hour = 6 * slot, day = 24 * hour;
const start = Date.parse("2026-12-14T12:00:00+08:00"); // Monday
const rowAt = t => ({
  target: "co2", lead: 60, model: start - 90 * day, source: "test", grade: "good",
  t, origin: t - hour, issued: t - hour + 1100, received: t - hour + 1500, observed: t + 1200,
  base: 500, predicted: 520, actual: 505, low: 501, high: 539, occupied: null,
});
const future = { ...rowAt(start + hour), actual: null, observed: null };
const history = Array.from({ length: 8 }, (_, i) => rowAt(start - (i + 1) * slot));

test("issued movement is paired to each origin and stops on gaps, clipping, poor quality and model changes",async()=>{
  const { recentChange } = await import("../scripts/forecast/shadow.mjs");
  const { explainRecentChanges } = await import("../web/src/twin/ui/forecast-errors.js");
  const { setLang } = await import("../web/src/twin/i18n.js");
  const rows = history.map((r,i)=>({...r,base:500+i*2,predicted:520+i*2,actual:499+i*2}));
  const d=recentChange([...rows].reverse());
  assert.deepEqual([d.samples,d.predictedMove,d.actualMove,d.high,d.low,d.bias,d.overlap],[6,20,-1,6,0,21,true]);
  assert.equal(d.start,rows[5].t);
  assert.equal(d.stop,rows[0].t);
  assert.equal(recentChange(rows.slice(0,2)),null);
  assert.equal(recentChange([rows[0],...rows.slice(2)]),null);
  for(const change of [{base:200},{actual:NaN},{model:"different"},{level:"different"},{lead:180},
    {source:"different"},{observed:null},{grade:"poor"},{received:rows[1].t-slot}])
    assert.equal(recentChange([rows[0],{...rows[1],...change},...rows.slice(2)]),null);
  for(const lang of ["zh","zh-Hant","en"]){
    setLang(lang);
    const text=explainRecentChanges(rows);
    for(const term of ["HKT","+20.0 ppm","-1.0 ppm","+21.0 ppm",lang==="en"?"Overlapping":lang==="zh"?"重叠":"重疊"])
      assert.ok(text.includes(term),text);
  }
});

test("calendar uses the model's Hong Kong slot-end rule and listed holidays", () => {
  const work = value => inWorkHours(Date.parse(value + "+08:00"));
  assert.equal(work("2026-12-14T08:30:00"), false);
  assert.equal(work("2026-12-14T08:40:00"), true);
  assert.equal(work("2026-12-14T19:00:00"), true);
  assert.equal(work("2026-12-14T19:10:00"), false);
  assert.equal(work("2026-12-13T12:00:00"), false);
  assert.equal(work("2026-12-25T12:00:00"), false);
});

test("rolling fit accepts only earlier settled outcomes and needs eight distinct comparable slots", () => {
  const wanted = shadowAt(future, history);
  assert.deepEqual(wanted, { version: SHADOW_VERSION, n: 8, value: 505, weight: 0.25, latest: start - slot + 1200 });
  assert.equal(shadowAt(future, history.slice(1)), null);
  assert.equal(shadowAt(future, [...history.slice(1), history[1]]), null);
  const guard = [
    { source: "wrong" }, { model: start - day }, { target: "humidity" }, { lead: 180 },
    { grade: "poor" }, { actual: NaN }, { base: 300 }, { observed: null },
    { observed: history[0].t - 1 }, { observed: future.issued }, { observed: future.received + 1 },
    rowAt(start), rowAt(start + slot), rowAt(start - 4 * hour), rowAt(start - LOOKBACK_MS - slot),
  ];
  for (const patch of guard) {
    const invalid = { ...history[0], ...patch };
    assert.equal(shadowAt(future, [invalid, ...history.slice(1)]), null, JSON.stringify(patch));
  }
  assert.equal(shadowAt({ ...future, received: history[0].observed }, history), null);
  assert.equal(shadowAt({ ...future, grade: "poor" }, history), null);
  assert.equal(shadowAt({ ...future, base: 300 }, history), null);
  assert.deepEqual(shadowAt({ ...future, actual: 880, occupied: true }, history), wanted);
  assert.deepEqual(shadowAt(future, [...history, { ...rowAt(start + 2 * hour), actual: 980 }]), wanted);
});

test("the challenger bounds movement and remains robust to a single outlier", () => {
  const previous = history.map(row => ({ ...row, predicted: 600, actual: 500 }));
  const p = shadowAt({ ...future, predicted: 600 }, previous);
  assert.equal(p.weight, 0);
  assert.equal(p.value, 570, "CO₂ movement capped at 30 ppm even when fitted weight is zero");
  previous[0].actual = 2000;
  assert.equal(shadowAt({ ...future, predicted: 600 }, previous).value, p.value);
  const flat = history.map(row => ({ ...row, predicted: 500 }));
  assert.equal(shadowAt({ ...future, predicted: 500 }, flat).value, 502.5);
});

test("replay uses the exact origin, rejects conflicting rows and never learns from later observations", () => {
  const points = Array.from({ length: 19 }, (_, i) => ({
    t: start - 3 * hour + i * slot, predicted: 520, actual: 500 + (i % 3),
  }));
  const result = shadowReplay([...points].reverse(), "co2", 60, start);
  assert.equal(result.length, points.length - 6);
  assert.equal(result[0].base, points[0].actual);
  const missing = points[7].t;
  const conflict = shadowReplay([...points, { ...points[7], actual: 860 }], "co2", 60, start);
  assert.ok(!conflict.some(r => r.t === missing || r.origin === missing));
  assert.equal(shadowReplay(points.filter(p => p.t !== missing), "co2", 60, start).length, result.length - 2);
  assert.equal(shadowReplay([...points, points[0]], "co2", 60, start).length, result.length);
  assert.equal(shadowReplay(points, "co2", 60, NaN).length, 0);
  // More than two full hours of earlier comparable target windows are needed
  // for the final prediction to carry an adjustment.
  const long = Array.from({ length: 36 }, (_, i) => ({
    t: start - 3 * hour + i * slot, predicted: 525, actual: 500,
  }));
  const last = long.at(-1).t;
  const before = shadowReplay(long, "co2", 60, last).at(-1);
  assert.ok(before.shadow?.n >= 8);
  const changed = long.map(p => p.t >= before.origin + slot ? { ...p, actual: 950 } : p);
  const after = shadowReplay(changed, "co2", 60, last).at(-1);
  assert.notEqual(before.actual, after.actual);
  assert.deepEqual(before.shadow, after.shadow);
  assert.ok(before.shadow.latest < before.issued);
});

test("candidate errors compare identical eligible samples, never the entire original pool", () => {
  const current = { ...future, actual: 505, shadow: shadowAt(future, history) };
  const result = scoreGroup([current, { ...rowAt(start), actual: 1100 }, { ...future, actual: null }], 800);
  assert.equal(result.samples, 2);
  assert.equal(result.held80, 0.5);
  assert.equal(result.shadow.n, 1);
  assert.equal(result.shadow.held.mae, 5);
  assert.equal(result.shadow.original.mae, 15);
  assert.equal(result.shadow.candidate.mae, 0);
  assert.equal(result.shadow.positives, 0);
  assert.equal(scoreGroup([{ ...current, shadow: { ...current.shadow, latest: current.issued } }]).shadow.n, 0);
  assert.equal(scoreGroup([{ ...current, shadow: { ...current.shadow, version: SHADOW_VERSION + 1 } }]).shadow.n, 0);
  assert.equal(scoreGroup([{ ...current, low: 800 }]).held80, null);
});

test("cohorts are grouped by outcome timestamp and measured seat evidence, independently", () => {
  const rows = [
    { ...rowAt(start), occupied: true }, { ...rowAt(start + hour), occupied: null },
    { ...rowAt(start - 4 * hour), occupied: true }, { ...rowAt(start - 5 * hour), occupied: false },
  ];
  const s = auditScores(rows, "co2");
  assert.deepEqual([s.all.samples, s.work.samples, s.off.samples, s.occupied.samples, s.empty.samples, s.unknown], [4, 2, 2, 2, 1, 1]);
  assert.equal(s.verdict, "insufficient");
});

test("manual review requires enough days, work and occupied evidence, both baselines, and alerts", () => {
  const rows = Array.from({ length: 80 }, (_, i) => {
    const r = rowAt(start + Math.floor(i / 16) * day + (i % 16) * slot);
    const actual = i % 5 === 0 ? 811 : 790;
    return { ...r, actual, base: actual - 18, predicted: actual - 8, occupied: i % 2 === 0,
      shadow: { version: SHADOW_VERSION, value: actual, n: 8, weight: 0.5, latest: r.origin - slot } };
  });
  const result = auditScores(rows, "co2");
  assert.equal(result.verdict, "review");
  assert.equal(result.all.shadow.days, 5);
  assert.equal(result.all.shadow.positives, 16);
  assert.equal(auditScores(rows.slice(0, 65), "co2").verdict, "insufficient");
  assert.equal(auditScores(rows.map(r => ({ ...r, occupied: null })), "co2").verdict, "insufficient");
  assert.equal(auditScores(rows.map(r => ({ ...r, base: r.actual })), "co2").verdict, "no-gain");
  const altered = structuredClone(rows);
  altered[0].shadow.value = 799;
  assert.equal(auditScores(altered, "co2").verdict, "more-errors");
  altered[0].shadow.value = 811;
  altered[2].shadow.value = 801;
  assert.equal(auditScores(altered, "co2").verdict, "more-errors");
});

test("adaptive replay waits for the target of a prior forecast before changing later bands", () => {
  const cutoff = 1100, startIndex = 1008 + 36;
  const table = Array.from({ length: 101 }, (_, i) => i);
  const entry = { h: 6, ranges: { ridge: { work: table, off: table } } };
  const service = new ForecastService({ model: { targets: { co2: [entry] } } });
  service.forecastFrom = () => [{ h: 6, level: "ridge", value: 500, work: true, entry }];
  const ds = {
    t: Array.from({ length: cutoff + 1 }, (_, i) => start + slot * i),
    measured: { co2: new Array(cutoff + 1).fill(500) },
  };
  ds.measured.co2[startIndex + 6] = 900;
  const replay = service.replay({ ds }, "co2", cutoff);
  const [first, halfHourLater, hourLater] = replay.track[60];
  assert.equal(first.high, 580);
  assert.equal(halfHourLater.high, first.high);
  assert.equal(hourLater.high, 580.8);
});

test("a feed entirely in the future must never yield a forecast, and a holiday uses the off-day profile", () => {
  const now = Date.parse("2026-12-25T12:00:00+08:00");
  const ds = buildDataset({ t: [now + slot], series: { "AM308_01.co2_ppm": [500] } });
  const profiles = { co2: [new Array(144).fill(570), new Array(144).fill(466)] };
  const service = new ForecastService({ model: { profiles, targets: { co2: [{ h: 6 }] } }, now: () => now });
  const target = service.compute(ds).targets.co2;
  assert.equal(target.quality.grade, "none");
  assert.equal(target.now, null);
  assert.deepEqual(target.points, []);
  assert.deepEqual(target.history, []);
  assert.equal(target.typical[0].v, 466);
});

test("replayed coverage cannot count a reading above the published model ceiling as a hit", () => {
  const cutoff = 1060;
  const table = new Array(101).fill(100);
  const entry = { h: 6, ranges: { ridge: { work: table, off: table } } };
  const service = new ForecastService({ model: { targets: { pm25: [entry] } } });
  service.forecastFrom = () => [{ h: 6, level: "ridge", value: 500, work: true, entry }];
  const ds = {
    t: Array.from({ length: cutoff + 1 }, (_, i) => start + slot * i),
    measured: { pm25: new Array(cutoff + 1).fill(589) },
  };
  const replay = service.replay({ ds }, "pm25", cutoff);
  assert.equal(replay.track[60][0].high, 500);
  assert.equal(replay.summary[0].held80, 0);
});

test("replay downgrades a sparse origin without using a later recovery in data quality", () => {
  const origin = 1008 + 36;
  const cutoff = origin + 50;
  const entry = { h: 6, ranges: {} };
  const service = new ForecastService({ model: { targets: { co2: [entry] } } });
  service.forecastFrom = (_context, _target, _i, grade) => [
    { h: 6, level: "profile", value: grade === "poor" ? 470 : 500, work: true, entry },
  ];
  const ds = {
    t: Array.from({ length: cutoff + 1 }, (_, i) => start + slot * i),
    measured: { co2: Array.from({ length: cutoff + 1 }, (_, i) => i >= origin ? 500 : null) },
  };
  const track = service.replay({ ds }, "co2", cutoff).track[60];
  assert.deepEqual([track[0].grade, track[0].predicted], ["poor", 470]);
  assert.deepEqual([track.at(-1).grade, track.at(-1).predicted], [undefined, 500]);
});

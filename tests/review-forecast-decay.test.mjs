import { test } from "node:test";
import assert from "node:assert/strict";
import { AIR, historyGrid } from "../web/src/shared/history-grid.js";
import { DECAY_METHOD, decayTrial } from "../web/src/review/decay-trial.js";

const current = Date.parse("2026-12-15T08:40:00+08:00");
const iso = t => new Date(t).toISOString();
function history(days = 7, now = current) {
  const g = historyGrid(days, now);
  return {
    ...g, kind: "sampled", aggregation: "last", capturedAt: iso(now), failed: [],
    sensors: Object.fromEntries(AIR.map(id => [id, { co2: Array.from({ length: g.expected }, (_, i) =>
      [g.start + (i + 1) * g.stepMinutes * 60000, 440]) }])),
  };
}

// With background 440, P=600, C=520 the retained excess is 1/2.
// At one lag a complete decline would give 480. The fixed half projection is 500.
function ending({ days = 7, at = current, previous = 600, base = 520, actual = 500, votes = 5 } = {}) {
  const h = history(days, at);
  const lag = Math.ceil(60 / h.stepMinutes);
  for (const [k, id] of AIR.entries()) {
    const points = h.sensors[id].co2;
    points.at(-1 - 2 * lag)[1] = k < votes ? previous : base - 5;
    points.at(-1 - lag)[1] = base;
    points.at(-1)[1] = actual;
  }
  return h;
}
function first(h) {
  return decayTrial(h, Date.parse(h.capturedAt)).horizons[0];
}
const saved = r => (r.persistenceMae - r.mae) * r.n;

test("the native 7 and 30 day grids have distinct horizons and retain the cold start in the baseline", () => {
  for (const days of [7, 30]) {
    const h = history(days);
    const r = decayTrial(h, current);
    assert.equal(r.method.version, "co2-coherent-decline-v1");
    assert.ok(Object.isFrozen(DECAY_METHOD));
    assert.equal(r.rooms, h.expected);
    assert.equal(r.missing, 0);
    assert.deepEqual(r.horizons.map(v => v.minutes), days === 7 ? [60, 180, 360] : [72, 216, 360]);
    for (const x of r.horizons) {
      assert.equal(x.expected, h.expected - x.minutes / h.stepMinutes);
      assert.equal(x.unavailable, 0);
      assert.equal(x.all.n, x.expected);
      assert.equal(x.work.n + x.off.n, x.all.n);
      assert.equal(x.all.active, 0);
      assert.equal(x.all.fallback, days === 7 ? 72 : 20);
      assert.deepEqual([x.all.mae, x.all.persistenceMae, x.all.skill], [0, 0, null]);
    }
  }
});

test("only complete observed windows in the original sampled history can enter the trial", () => {
  const h = history();
  for (const patch of [
    { kind: "file" }, { source: "demo" }, { source: "csv" }, { aggregation: "mean" },
    { site: "elsewhere" }, { simulated: true }, { demo: true }, { preview: true },
    { start: h.start + 1 }, { stop: h.stop - 1 }, { stepMinutes: 10 }, { expected: 503 },
    { hours: 720 }, { requestHours: 168 }, { days: 1 }, { failed: ["AM103-08"] },
    { capturedAt: iso(current - 1) }, { capturedAt: iso(current + 60000) }, { capturedAt: "2026-12-15" },
  ]) assert.equal(decayTrial({ ...h, ...patch }, current), null, JSON.stringify(patch));
  assert.equal(decayTrial(h, current - 1), null);
  const march = Date.parse("2026-03-01T00:00:00Z");
  assert.equal(decayTrial({ ...history(7, march), capturedAt: "2026-02-29T00:00:00Z" }, march), null);
  assert.ok(decayTrial({ ...h, failed: ["WS523-01"] }, current), "plug status is not a predictor");
  h.sensors["AM103-05"].co2[0][0]++;
  assert.equal(decayTrial(h, current), null);
  delete h.sensors["AM103-05"];
  assert.equal(decayTrial(h, current), null);
});

test("the fixed first-order projection uses the native lag, requires four declining sensors and preserves inputs", () => {
  for (const days of [7, 30]) {
    const h = ending({ days, votes: 4 });
    const copy = structuredClone(h);
    const r = first(h);
    assert.equal(r.all.active, 1);
    assert.ok(Math.abs(saved(r.all) - 20) < 1e-9);
    assert.deepEqual(h, copy);
    assert.equal(first(ending({ days, votes: 3 })).all.active, 0);
    assert.equal(first(ending({ days, base: 459 })).all.active, 0);
    assert.equal(first(ending({ days, previous: 527 })).all.active, 0);
    assert.equal(first(ending({ days, base: 460, previous: 468 })).all.active, 1);
  }
});

test("future observations affect scoring only, including a harmful rebound and a newly missed threshold", () => {
  const decline = first(ending({ actual: 500 }));
  const rise = first(ending({ actual: 560 }));
  assert.equal(decline.all.active, rise.all.active);
  assert.ok(Math.abs(saved(decline.all) - 20) < 1e-9);
  assert.ok(Math.abs(saved(rise.all) + 20) < 1e-9);
  assert.equal(rise.all.under50, rise.all.persistenceUnder50 + 1);
  assert.equal(rise.work.under50, rise.work.persistenceUnder50 + 1);
  assert.ok(rise.all.skill < 0);
  const crossing = first(ending({ previous: 1240, base: 840, actual: 850 }));
  assert.equal(crossing.all.missed800, crossing.all.persistenceMissed800 + 1);
  assert.equal(crossing.all.above800, 3);
});

test("calendar splits use target windows even for an off-hour origin, and respect holidays", () => {
  const regular = first(ending());
  assert.equal(regular.work.active, 1);
  assert.equal(regular.off.active, 0);
  const holiday = first(ending({ at: Date.parse("2026-12-25T08:40:00+08:00") }));
  assert.equal(holiday.work.active, 0);
  assert.equal(holiday.off.active, 1);
});

test("a conflict invalidates one endpoint or the history used by the candidate, never a zero substitute", () => {
  const h = ending();
  const points = h.sensors[AIR[0]].co2;
  const sample = points.at(-24);
  points.push(sample.slice());
  assert.equal(first(h).all.active, 1);
  points.push([sample[0], 455], sample.slice());
  const r = decayTrial(h, current);
  assert.equal(r.missing, 1);
  assert.equal(r.horizons[0].unavailable, 2);
  assert.equal(r.horizons[0].all.active, 0);
  assert.ok(r.horizons[0].all.fallback > 72);
  const blank = history();
  for (const pair of blank.sensors[AIR[0]].co2) pair[1] = null;
  const noSamples = first(blank);
  assert.equal(noSamples.unavailable, noSamples.expected);
  assert.deepEqual([noSamples.all.n, noSamples.all.mae, noSamples.all.persistenceMae, noSamples.all.skill], [0, null, null, null]);
});

test("CSV callbacks expose detached exact UTC endpoint pairs and reconstruct every score", () => {
  const h = ending();
  const normal = decayTrial(h, current);
  const rows = [];
  const result = decayTrial(h, current, { onPair(row) {
    rows.push({ ...row });
    row.estimate = -999;
    row.actual = -999;
  } });
  assert.deepEqual(result, normal);
  assert.equal(rows.length, result.horizons.reduce((n, item) => n + item.all.n, 0));
  assert.deepEqual(rows[0], {
    startMs: h.start + 1200000, targetMs: h.start + 4800000, minutes: 60,
    active: false, fallback: true, work: true, initial: 440, estimate: 440, actual: 440,
  });
  assert.deepEqual(rows.find(row => row.active), {
    startMs: current - 3600000, targetMs: current, minutes: 60,
    active: true, fallback: false, work: true, initial: 520, estimate: 500, actual: 500,
  });
  for (const horizon of result.horizons) {
    const matching = rows.filter(r => r.minutes === horizon.minutes);
    assert.ok(matching.every((r,i) => r.targetMs - r.startMs === r.minutes * 60000 && (!i || r.startMs > matching[i-1].startMs)));
    const mae = key => matching.reduce((s,r) => s + Math.abs(r[key] - r.actual), 0) / matching.length;
    assert.equal(mae("estimate"), horizon.all.mae);
    assert.equal(mae("initial"), horizon.all.persistenceMae);
  }
  let count = 0;
  decayTrial({ ...h, preview: true }, current, { onPair() { count++; } });
  assert.equal(count, 0);
});

test("altering all five future tracks cannot change any earlier forecast", () => {
  const h = ending();
  const cut = current - 3600000;
  const prefix = history => {
    const result = [];
    decayTrial(history, current, { onPair({ actual, ...row }) {
      if (row.startMs <= cut) result.push(row);
    } });
    return result;
  };
  const before = prefix(h);
  for (const id of AIR) for (const point of h.sensors[id].co2) if (point[0] > cut) point[1] += 600;
  assert.ok(before.some(r => r.active && r.targetMs > cut));
  assert.deepEqual(prefix(h), before);
});

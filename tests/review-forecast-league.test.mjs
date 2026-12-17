import assert from "node:assert/strict";
import { test } from "node:test";
import { SLOT_MS as slot } from "../scripts/forecast/grid.mjs";
import { shadowReplay } from "../scripts/forecast/shadow.mjs";
import { POLICY_VERSION, policyAt, policyChoice, policyValue, replayLeague, scoreLeague } from "../scripts/forecast/forecast-league.mjs";
import { changesFor } from "../web/src/twin/data/forecast-records.js";
import { setLang } from "../web/src/twin/i18n.js";

globalThis.window = {
  location: { search: "?lang=zh&demo=0", protocol: "https:", hostname: "localhost" },
  matchMedia: () => new EventTarget(),
};
const { issuedCsv, issuedPanel, replayPanel } = await import("../web/src/twin/ui/forecast-audit.js");

const hour = 6 * slot;
const origin = Date.parse("2026-12-14T08:00:00Z"); // Monday 16:00 HKT
const model = origin - 14 * 24 * hour;
const source = "secret-local-key";
const row = (t = origin + hour, more = {}) => ({
  target: "co2", lead: 60, model, source, t, origin: t - hour, issued: t - hour + 1000,
  received: t - hour + 2000, observed: t + 2000, outcomeIssued: t + 1000,
  predicted: 550, base: 505, actual: 500, occupied: null, grade: "good", level: "boosted", ...more,
});
const past = () => Array.from({ length: 8 }, (_, i) => row(origin - (i + 1) * 3 * slot));
const frozen = (r, choice, n = 8) => ({
  ...r, policyVersion: POLICY_VERSION, policyChoice: choice, policyN: n,
  policyLast: n ? r.origin - slot : null,
});
const audit = (rows, target = "co2") => scoreLeague(rows, target, 60, "issued");

test("selection uses the prior, same calendar group, feed, version, horizon and exact grid only", () => {
  const release = row(), observations = past();
  assert.deepEqual(policyAt(release, observations), {
    policyVersion: POLICY_VERSION, policyChoice: "held", policyN: 8, policyLast: origin - 3 * slot + 2000,
  });
  const same = { ...release, occupied: true, actual: 2500, observed: release.t + 1000 };
  assert.deepEqual(policyAt(same, observations.toReversed()), policyAt(release, observations));
  for (const bad of [
    { source: "wrong" }, { model: 1 }, { grade: "poor" }, { target: "pm25" },
    { received: undefined }, { observed: release.issued }, { observed: null }, { actual: 5555 },
    { received: observations[0].t - slot }, { lead: 180 }, { t: observations[0].t + 1 },
    row(origin - 9 * hour), row(origin - 72 * hour), row(origin + slot), row(origin),
  ]) {
    const pool = [{ ...observations[0], ...bad }, ...observations.slice(1)];
    assert.equal(policyAt(release, pool).policyChoice, "warming", JSON.stringify(bad));
  }
  assert.equal(policyAt(release, [...observations, observations[0]]).policyN, 7);
  assert.equal(policyAt({ ...release, grade: "poor" }, observations).policyChoice, "blocked");
  assert.equal(policyAt({ ...release, base: 5001 }, observations).policyChoice, "blocked");
  const dense = Array.from({ length: 8 }, (_, i) => row(origin - (i + 1) * slot));
  assert.equal(policyAt(release, dense).policyChoice, "warming", "two time blocks are not enough");
});

test("switching respects current alerts, past misses and false alerts and block votes", () => {
  const history = past();
  assert.equal(policyAt(row(), history).policyChoice, "held");
  assert.equal(policyAt(row(undefined, { predicted: 801 }), history).policyChoice, "original");
  const altered = ({ ...details }) => [{ ...history[0], ...details }, ...history.slice(1)];
  for (const patch of [
    { base: 800, predicted: 801, actual: 810 }, // one extra missed alert
    { base: 801, predicted: 800, actual: 790 }, // one extra false alert
  ]) assert.equal(policyAt(row(), altered(patch)).policyChoice, "original");
  const burst = history.map((entry, i) => ({ ...entry, predicted: i < 2 ? 700 : 501 }));
  assert.equal(policyAt(row(), burst).policyChoice, "original");
  assert.equal(policyAt(row(), history.map(entry => ({ ...entry, base: 548 }))).policyChoice, "original");
});

test("a prior adjusted forecast must be frozen, valid and available before the next issue", () => {
  const adjust = r => ({ ...r, shadow: { version: 1, value: 500, n: 10, latest: r.origin - slot } });
  const r = adjust(row());
  const h = past().map(adjust);
  const choice = policyAt(r, h);
  assert.equal(choice.policyChoice, "adjusted");
  assert.equal(policyValue({ ...r, ...choice }), 500);
  assert.equal(policyAt(r, h.map(p => ({ ...p, shadow: { ...p.shadow, latest: p.issued } }))).policyChoice, "held");
  assert.equal(policyChoice({ ...r, ...choice, policyLast: r.issued }), null);
  assert.equal(policyChoice({ ...r, ...choice, policyVersion: 2 }), null);
  assert.equal(policyChoice({ ...r, ...choice, shadow: null }), null);
  assert.equal(policyChoice({ ...r, ...choice, predicted: 801 }), null);
  assert.equal(policyChoice({ ...r, ...choice, policyChoice: "constructor" }), null);
});

test("same packet outcomes cannot affect a candidate and a later packet cannot rewrite it", () => {
  const history = past();
  const current = row(undefined, { actual: null, observed: null });
  const packet = { issued: current.issued, received: current.received, model, source,
    records: [current], readings: new Map([["co2", new Map([[history[0].t, 500]])]]) };
  const prior = history.map((entry, i) => i ? entry : { ...entry, actual: null, observed: null });
  const writes = changesFor(packet, prior);
  const stored = writes.find(r => r.t === current.t);
  assert.equal(stored.policyChoice, "warming");
  assert.equal(stored.policyN, 7);
  assert.equal(policyValue(stored), stored.predicted);
  const repeated = changesFor(packet, [...writes, ...prior.slice(1)]);
  assert.deepEqual(repeated, []);
  const matched = changesFor({ ...packet, records: [], issued: current.t + 1000, received: current.t + 2000,
    readings: new Map([["co2", new Map([[current.t, 515]])]]) }, [stored]);
  assert.equal(matched[0].policyChoice, "warming");
  assert.equal(matched[0].actual, 515);
  const csv = issuedCsv({ rows: matched, target: "co2", lead: 60 }, current.t + 3000);
  for (const [key, expected] of Object.entries({
    policy_version: 1, policy_choice: "warming", policy_prediction: 550, policy_prior_pairs: 7,
    policy_last_prior_utc: new Date(stored.policyLast).toISOString(),
  })) assert.equal(csv.rows[0][csv.header.indexOf(key)], expected);
  assert.ok(!JSON.stringify(csv).includes(source));
});

test("changing future observations or target seat observations never changes an earlier decision", () => {
  const points = Array.from({ length: 135 }, (_, i) => ({ t: origin + 3 * i * slot, actual: 550 + i % 3, predicted: 580 }));
  const run = list => replayLeague(shadowReplay(list, "co2", 60, points.at(-1).t));
  const baseline = run(points);
  const cutoff = points[110].t;
  const perturbed = run(points.map(p => ({ ...p, actual: p.t >= cutoff ? 950 : p.actual, occupied: true })));
  assert.ok(baseline.some(r => r.policyChoice === "held" || r.policyChoice === "adjusted"));
  const prefix = rows => rows.filter(r => r.origin < cutoff).map(r => [r.t, r.policyChoice, r.policyLast, policyValue(r)]);
  assert.deepEqual(prefix(perturbed), prefix(baseline));
  assert.equal(replayLeague(past()).length, 0);
  assert.equal(audit(baseline), null);
  assert.equal(scoreLeague(baseline, "co2", 180, "replay"), null);
  assert.equal(scoreLeague(baseline, "pm25", 60, "replay"), null);
  assert.equal(scoreLeague(baseline, "co2", 60, "replay").verdict, "replay");
});

test("all-method errors include warm-up, retain extreme outcomes, deduplicate and withhold legacy policy", () => {
  const rows = [frozen(row(), "held"), frozen(row(origin + hour + slot, { actual: 560 }), "warming", 0),
    frozen(row(origin + 2 * hour, { actual: 5100 }), "held")];
  const x = audit([...rows, row(origin + 3 * hour)]);
  assert.equal(x.n, 3);
  assert.equal(x.skipped, 1);
  assert.equal(x.scores.spaced.n, 2);
  assert.equal(x.scores.rising.n, 2);
  assert.equal(x.scores.occupied.n, 0);
  assert.equal(x.scores.occupied.policy.mae, null);
  assert.equal(x.scores.all.policy.mae, (5 + 10 + 4595) / 3);
  assert.equal(x.scores.all.original.mae, (50 + 10 + 4550) / 3);
  assert.equal(x.scores.all.policy.misses, 1);
  assert.equal(x.scores.all.held.falseAlarms, 0);
  assert.equal(x.scores.all.held.p90, 3687);
  assert.equal(x.positives, 1);
  assert.equal(x.worst.actual, 5100);
  assert.equal(x.verdict, "verify");
  assert.equal(audit([...rows, rows[0]]).n, 2);
  assert.equal(audit([row()]).scores.all.policy, undefined);
  assert.equal(audit([row(), row(origin, { source: "other" })]), null);
  assert.equal(audit([row(), row(origin, { model: model + 1 })]), null);
});

test("manual review requires occupancy, non-overlapping highs and improvement over both references", () => {
  const archive = Array.from({ length: 5 }, (_, d) => Array.from({ length: 16 }, (_, k) => {
    const t = origin + d * 24 * hour + k * slot;
    const a = k % 4 === 0;
    return frozen(row(t, { actual: a ? 815 : 730, base: a ? 815 : 675, predicted: a ? 790 : 730, occupied: true }),
      a ? "held" : "original");
  })).flat();
  assert.equal(audit(archive).verdict, "review");
  assert.equal(audit(archive.map(r => ({ ...r, occupied: null }))).verdict, "collect");
  assert.equal(audit(archive.map(r => ({ ...r, base: r.actual }))).verdict, "no-gain");
  assert.equal(audit(archive.map(r => ({ ...r, actual: r.actual - 100, predicted: r.predicted - 100,
    base: r.base - 100 }))).verdict, "collect");
  assert.equal(audit(archive.map((r, i) => i ? r : { ...r, actual: 799 })).verdict, "risk");
});

test("three languages keep source, sample count and errors visible with numeric details on demand", () => {
  const points = Array.from({ length: 137 }, (_, i) => ({ t: origin + 3 * i * slot, actual: 550, predicted: 580 }));
  const rows = [frozen(row(), "held"), frozen(row(origin + 2 * hour, { actual: null, observed: null }), "held")];
  for (const [lang, title, replayLabel, issuedLabel, pending] of [
    ["zh", "动态择优", "近 3 天重算", "已发预报", "待实测"],
    ["zh-Hant", "動態擇優", "近 3 天重算", "已發預報", "待實測"],
    ["en", "Adaptive", "3-day replay", "Issued", "Pending"],
  ]) {
    setLang(lang);
    const replay = replayPanel({}, "co2", 60, points.at(-1).t, points, new Set(["league"]));
    const issued = issuedPanel({ status: "ready", model, lead: 60, rows, persistent: true }, "co2", rows[0].observed + 1, new Set());
    for (const [text, label] of [[replay, replayLabel], [issued, issuedLabel]]) {
      const section = text.match(/<section data-forecast-league[\s\S]*?<\/section>/)?.[0];
      assert.ok(section);
      const [ranking, details] = section.split("<details");
      assert.ok(ranking.includes(title) && ranking.includes(label));
      assert.match(ranking, /n = \d+ · ppm/);
      assert.match(ranking, />MAE<.*>P90</);
      assert.doesNotMatch(ranking, /<caption>|<p\b/);
      assert.match(details, /&gt; 800 ppm · n = 0/);
      assert.match(details, /<td>—<\/td><td>0<\/td>/);
      assert.doesNotMatch(text, /NaN|undefined|null|secret-local-key/);
    }
    assert.match(replay, /data-key="league" open/);
    assert.ok(issued.includes(pending));
  }
});

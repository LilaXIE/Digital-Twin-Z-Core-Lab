import test from "node:test";
import assert from "node:assert/strict";
import { setLang, t } from "../web/src/twin/i18n.js";
import { savingsEvidence } from "../web/src/twin/ui/savings-evidence.js";

function dataset() {
  return {
    kind: "live",
    recommendation: { assumptions: { ahuScheduleSource: "inferred" } },
    aiReview: { savings: {
      assumptions: { plantCop: 4.5, baselineDamperPct: 30, airflowShare: .25, copDelta: 1 },
      hours: [
        { t: "2026-12-14T15:00:00Z", baselineKwh: 1, recommendedKwh: 1.5 },
        { t: "2026-12-14T16:00:00Z", baselineKwh: 1, recommendedKwh: 1.5 },
      ],
      totals: { baselineKwh: 2, savedSharePct: -50, savedKwh: -1, savedKwhLow: -.61, savedKwhHigh: -1.61 },
    } },
  };
}

test("Historical coverage uses Hong Kong days, with ordered sensitivity bounds for increased loads", () => {
  setLang("en");
  const e = savingsEvidence(dataset());
  assert.equal(e.available, true);
  assert.equal(e.days, 2);
  assert.equal(e.share, -50);
  assert.match(e.range, /-1.61.*-0.61/);
  assert.match(e.sensitivity, /25%.*COP ±1/);
  assert.match(e.method, /30%.*4.5/);
  assert.match(e.schedule, /inferred from data/);
  assert.doesNotMatch(e.schedule, /BMS/);
  assert.equal(e.disclaimer, "Model estimate");
});

test("A BMS schedule does not prove metered savings or execution", () => {
  setLang("zh");
  const data = dataset();
  data.recommendation.assumptions.ahuScheduleSource = "bms";
  const e = savingsEvidence(data);
  assert.match(e.schedule, /来自 BMS/);
  assert.equal(e.disclaimer, "模型估算");
});

test("Missing records, missing readings and a zero baseline don't yield invented percentages", () => {
  const data = dataset();
  const review = data.aiReview.savings;
  review.totals.baselineKwh = 0;
  assert.equal(savingsEvidence(data).share, null);
  review.hours[0].t = "invalid";
  review.hours[1].recommendedKwh = null;
  assert.equal(savingsEvidence(data).available, false);
  assert.equal(savingsEvidence(data).period, "");
  assert.equal(savingsEvidence({}).days, 0);
  assert.equal(savingsEvidence({}).share, null);
});

test("Three languages label estimates and simulated evidence in page and report", () => {
  const data = dataset();
  data.kind = "demo";
  for (const [lang, estimate, simulated] of [
    ["zh", /估算/, /模拟数据/], ["zh-Hant", /估算/, /模擬數據/], ["en", /Est[.]/, /Simulated data/],
  ]) {
    setLang(lang);
    const live = savingsEvidence({ ...data, kind: "live" });
    assert.equal(live.disclaimer, lang === "en" ? "Model estimate" : "模型估算");
    const e = savingsEvidence(data);
    assert.match(e.disclaimer, simulated);
    assert.equal(e.schedule, "");
    assert.doesNotMatch(e.period, /Invalid|undefined|NaN/);
    for (const key of ["lineSaved", "aiValueSaved", "savedElectric", "proofSaved"]) assert.match(t(key), estimate);
    assert.doesNotMatch(e.method, /IPMVP/);
  }
});

test("Demo estimates reconcile hourly, daily and weekly figures at Hong Kong boundaries", async () => {
  const { demoSavings } = await import("../web/src/twin/data/demo-savings.js");
  const sample = (at) => demoSavings(Date.parse(at), () => 4);
  const before = sample("2026-12-14T07:59:00+08:00");
  assert.equal(before.energy.savedWeekKwhElectric, 0);
  const half = sample("2026-12-14T08:30:00+08:00");
  const hour = sample("2026-12-14T09:00:00+08:00");
  assert.ok(half.energy.savedTodayKwhElectric > 0);
  assert.equal(half.energy.savedTodayKwhElectric * 2, hour.energy.savedTodayKwhElectric);
  assert.equal(half.energy.savedWeekKwhElectric, half.energy.savedTodayKwhElectric);
  const { energy, savings } = sample("2026-12-19T18:00:00+08:00");
  assert.equal(energy.savedTodayKwhElectric, 0);
  assert.equal(savings.hours.length, 50);
  assert.ok(Math.abs(energy.savedWeekKwhElectric - savings.totals.savedKwh) < 1e-10);
  assert.ok(Math.abs(energy.savedWeekKwhCooling / 4.5 - energy.savedWeekKwhElectric) < 1e-10);
});

import test from "node:test";
import assert from "node:assert/strict";
import { analyzeCSV } from "../web/src/review/engine.js";
import { defaults, findIssues } from "../web/src/review/findings.js";
import { localizeIssue } from "../web/src/review/issue-i18n.js";

const p = { ...defaults, co2: 950, pm25: 30, tariff: 1.625, bridgeStepMinutes: 30 };
const a = analyzeCSV(`timestamp,co2,pm25,temp,rh,people,watts,ahu
2026-12-14 18:00,960,34,24,41,2,1200,1
2026-12-14 18:30,1200,39,,,0,800,0
2026-12-14 19:30,1000,30,25,50,1,400,1
2026-12-14 19:30,1000,30,25,50,1,400,1
bad timestamp,1000,30,25,50,1,400,1`, p);
const issues = findIssues(a, p);
const get = (key, lang) => localizeIssue(issues.find(i => i.key === key), a, p, lang);

test("localised findings retain replay data and leave the original copy untouched", () => {
  assert.deepEqual(issues.map(i => i.key), ["data", "pm25", "co2", "ahu", "watts"]);
  for (const issue of issues) {
    assert.equal(get(issue.key, "zh"), issue);
    for (const lang of ["en", "zh-Hant"]) {
      const local = get(issue.key, lang);
      assert.deepEqual(Object.keys(local), Object.keys(issue));
      for (const k of ["key", "icon", "tone", "peak", "runs"]) assert.equal(local[k], issue[k]);
      for (const k of ["title", "short", "evidence", "next", "caveat", "companion"]) {
        if (!(k in issue)) continue;
        assert.ok(local[k]);
        assert.doesNotMatch(local[k], /undefined|null|NaN/);
        if (lang === "en") assert.doesNotMatch(local[k], /\p{Script=Han}/u);
      }
    }
  }
  assert.deepEqual(issues, findIssues(a, p));
});

test("screening text follows custom thresholds, exact peak time and separate runs across gaps", () => {
  const en = get("co2", "en");
  assert.match(en.evidence, /1,200 ppm at 12\/14 18:30.*3 of 3.*950 ppm.*2 periods/);
  assert.match(en.companion, /0 occupants · AHU off · PM2.5 39 µg\/m³/);
  assert.doesNotMatch(en.companion, /Temperature/);
  assert.match(en.caveat, /complete sampling window/);
  const hk = get("pm25", "zh-Hant");
  assert.match(hk.evidence, /12\/14 18:30.*39 µg\/m³.*3 個有效讀數.*2 個高於 30 µg\/m³.*1 段/);
  assert.match(hk.companion, /CO₂ 1,200 ppm · 0 人 · 機組關閉/);
  assert.doesNotMatch(hk.companion, /濕度/);
  const csv = analyzeCSV("timestamp,co2\n2026-12-14 18:00,1200\n2026-12-14 18:30,950");
  const issue = findIssues(csv, p)[0];
  for (const lang of ["en", "zh-Hant"]) assert.equal(localizeIssue(issue, csv, p, lang).companion, "");
  assert.match(localizeIssue(issue, csv, p, "en").caveat, /gap-free interval/);
});

test("both translations preserve observed coverage and estimated energy costs", () => {
  assert.equal(get("data", "en").short, "1 gap · 2 blank or invalid values · 1 invalid row · 1 duplicate timestamp");
  assert.match(get("data", "zh-Hant").short, /1 處斷檔.*2 個空白或無效值.*1 行無效.*1 個重複時間/);
  for (const lang of ["en", "zh-Hant"]) {
    assert.match(get("data", lang).evidence, /75%/);
    assert.match(get("watts", lang).short, /1\.2 kWh.*HK\$ 1\.95/);
    assert.match(get("watts", lang).evidence, /08:00–18:00.*1\.5.*1\.2 kWh.*HK\$ 1\.625\/kWh/);
    assert.match(get("ahu", lang).short, /1 h/);
  }
});

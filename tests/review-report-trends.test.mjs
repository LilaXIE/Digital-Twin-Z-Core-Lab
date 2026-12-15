import test from "node:test";
import assert from "node:assert/strict";
import { analyzeCSV } from "../web/src/review/engine.js";
import { defaults, findIssues } from "../web/src/review/findings.js";
import { actionsCsv, reportHtml } from "../web/src/review/report.js";
import { timePlot } from "../web/src/review/report-chart.js";
import { describeIssue } from "../web/src/review/period.js";
import { weeklyReportHtml } from "../web/src/twin/ui/weekly-report.js";
import { setLang, t } from "../web/src/twin/i18n.js";

const interval = 20 * 60000;
const figures = html => html.match(/<figure class="zt">[\s\S]+?<\/figure>/g) || [];
const marks = fig => fig.match(/class="zt-path" d="([^"]*)"/)?.[1] || "";
const ctx = (csv, options) => {
  const p = {...defaults, ...options};
  const a = analyzeCSV(csv, p);
  return {a,p,issues:findIssues(a,p),name:"ZB202",source:"Test fixture"};
};
const start = Date.UTC(2026, 10, 30, 23);
const date = h => new Date(start + h * 3600000).toISOString();

test("all valid channels get numerical axes, clock ticks, units, legible legends and peak labels", () => {
  const sample = ctx(`timestamp,co2,pm25,temp,rh,watts,people,ahu
2026-11-30 23:00,580,33,24,63,150,1,1
2026-11-30 23:20,850,50,24,64,110,1,0
2026-11-30 23:40,850,50,25,65,130,2,1`,{bridgeStepMinutes:20,co2:800,pm25:42});
  const html = reportHtml(sample);
  const plots = figures(html);
  assert.equal(plots.length,7);
  for (const fig of plots) {
    assert.match(fig,/11\/30<br>23:00/);
    assert.match(fig,/12\/01<br>00:00/);
    assert.match(fig,/zt-legend/);
    assert.match(fig,/峰值/);
    assert.match(fig,/class="zt-peak"/);
    assert.match(fig,/role="img" aria-label="[^"]+"/);
    assert.ok((fig.match(/class="zt-tick"/g) || []).length >= 2);
    assert.match(marks(fig),/^M/);
  }
  assert.match(plots[0],/峰值 <b>850 ppm<\/b> · 11\/30 23:20/);
  assert.match(plots[0],/筛查线 800 ppm/);
  assert.match(plots[0],/越线 2 个（66.67%）/);
  assert.match(plots[1],/筛查线 42 µg\/m³/);
  assert.match(plots[2],/参考区间 22–26 °C/);
  assert.match(plots[3],/参考区间 40–65 %/);
  assert.match(plots[4],/中位数 130 W/);
  assert.match(marks(plots.at(-1)),/H[\d.]+V[\d.]+/);
  assert.match(html,/P95/);
  assert.match(html,/优先核查/);
  assert.doesNotMatch(html,/<script|<link|https?:|url\(|NaN|undefined|Infinity/i);
});

test("paths break at absent rows and missing cells, isolated observations remain visible", () => {
  const sample = ctx(`timestamp,co2,pm25,watts
2026-11-30 23:00,580,35,
2026-11-30 23:20,850,36,
2026-11-30 23:40,,39,
2026-12-01 00:00,711,35,
2026-12-01 01:00,633,36,
2026-12-01 01:20,620,42,`,{bridgeStepMinutes:20});
  const plots = figures(reportHtml(sample));
  assert.equal(plots.length,2);
  assert.equal((marks(plots[0]).match(/M/g) || []).length,2);
  assert.match(plots[0],/class="zt-point" cx="37.5000%"/);
  assert.match(plots[0],/有效 5 \/ 8/);
  assert.match(plots[0],/缺测 3/);
  assert.match(plots[0],/class="zt-gap" style="left:25.0000%;width:12.5000%"/);
  assert.match(plots[0],/class="zt-gap" style="left:50.0000%;width:25.0000%"/);
  assert.equal((marks(plots[1]).match(/M/g) || []).length,2);
  assert.match(plots[1],/缺测 2/);
});

test("remote references are labelled off scale without inflating a 0.05 degree fluctuation", () => {
  const sample = ctx(`timestamp,co2,temp
2026-12-01 10:00,447,24.2
2026-12-01 10:20,484,24.25`,{bridgeStepMinutes:20});
  const [air,temp] = figures(reportHtml(sample));
  assert.match(air,/筛查线 1,000 ppm ↑ 轴外/);
  assert.doesNotMatch(air,/class="zt-ref"/);
  const ticks = Array.from(temp.matchAll(/class="zt-tick"[^>]*><span>([\d.]+)/g),m => +m[1]);
  assert.ok(ticks.at(-1) - ticks[0] >= 1);
  assert.ok(ticks.at(-1) - ticks[0] < 4);
  assert.match(temp,/峰值 <b>24.25 °C/);
});

test("a relative-humidity shift is expressed in percentage points in each language", () => {
  const item = {key:"shift", run:{key:"rh",delta:5.5,start,end:start+3*interval,count:3}};
  for (const [lang,unit] of [["zh","个百分点"],["zh-Hant","個百分點"],["en","pp"]]) {
    const issue = describeIssue(item,{sampled:true},defaults,lang);
    assert.ok(issue.short.includes("+5.5 " + unit));
  }
});

test("a negative paired change stays a number in CSV while a formula-like note stays text", () => {
  const sample = ctx(`timestamp,rh
2026-12-01 10:00,57
2026-12-01 10:20,55`,{sampledStepMinutes:20});
  sample.issues = [{key:"shift",metric:"rh",run:{key:"rh",count:4},title:"RH"}];
  sample.period = {profiles:{rh:{pairs:{enough:true,count:90,total:100,before:61,now:55,delta:-6}}}};
  sample.records = {shift:{note:"-6+1"}};
  const csv = actionsCsv(sample);
  assert.match(csv,/"90","100","-6","百分点"/);
  assert.ok(csv.includes("\"'-6+1\""));
});

test("a flat trace, isolated negative value or midnight boundary never divide by zero or change date", () => {
  const base = {field:"v",start,interval,end:start+interval*4,title:"<img>",units:"°C",series:"A&B",nonnegative:false};
  const row = (i,v) => ({t:start + interval*i,v});
  const flat = timePlot({...base,rows:[row(0,-2),row(1,-2)]});
  assert.match(flat,/&lt;img&gt;/);
  assert.match(flat,/A&amp;B/);
  assert.match(flat,/峰值 <b>-2 °C/);
  assert.doesNotMatch(flat,/<img>|NaN|Infinity/);
  const isolated = timePlot({...base,rows:[row(0,null),row(3,-2)]});
  assert.equal(marks(isolated),"");
  assert.match(isolated,/12\/01 00:00/);
  assert.equal(timePlot({...base,rows:[row(0,null)]}),"");
});

function week() {
  return {
    now: start + 2 * 3600000,
    dataset: {
      kind:"live",
      aiReview:{
        savings:{
          from:date(-1),to:date(2),hours:[{t:date(-1),baselineKwh:3,recommendedKwh:2},{t:date(1),baselineKwh:1,recommendedKwh:3}],
          totals:{baselineKwh:4,recommendedKwh:5,savedKwh:-1,savedKwhLow:-.3,savedKwhHigh:-1.2,savedSharePct:-25},
        },
        forecast:{hours:24,samples30:2,samples60:4,mae30:9,mae60:10,bias60:-3},
      },
      standby:{sockets:[{id:"<script>",standbyW:null,yearKwh:null}],totalYearKwh:0},
      deviceHealth:{devices:{"AM103-01":{completeness:90},"<test>":{completeness:0}}},
    },
    observations:[{t:start+interval,v:505},{t:start+2*interval,v:810}],
    summary:{stepMs:interval,limit:800,todaySamples:2,workingSamples:2,compliance:.5,completeness:.5,events:[],average8h:null},
    state:{online:1,total:2,batteryLow:1},
  };
}

test("weekly charts distinguish modelled deltas and observations, applying HKT and right-edge adjustment once", () => {
  setLang("zh");
  const html = weeklyReportHtml(week());
  const plots = figures(html);
  assert.equal(plots.length,2);
  assert.match(plots[0],/基准减建议/);
  assert.match(plots[0],/峰值 <b>1 kWh<\/b> · 12\/01 06:00/);
  assert.equal(marks(plots[0]),"");
  assert.match(plots[1],/峰值 <b>810 ppm<\/b> · 12\/01 07:20/);
  assert.match(plots[1],/参考线 800 ppm/);
  assert.match(html,/记录不完整，不列全年合计/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/&lt;test&gt;/);
  assert.match(html,/暂无.*执行.*核证/);
  assert.match(html,/-1.20.*-0.30/);
  assert.match(html,/MAE \(ppm\)/);
  assert.doesNotMatch(html,/<script|undefined|NaN|Infinity|一年约 0 kWh/);
});

test("weekly exports label demo data in all languages and never certify a missing health or energy record", () => {
  for (const language of ["zh","zh-Hant","en"]) {
    setLang(language);
    const sample = week();
    sample.dataset.kind = "demo";
    const html = weeklyReportHtml(sample);
    assert.ok(html.includes(t("badgeDemo")));
    assert.ok(html.includes(t("proofSimulation")));
    assert.match(html,/@page\{size:A4/);
    const empty = weeklyReportHtml({dataset:{kind:"live"}});
    assert.ok(empty.includes(t("noData")));
    assert.ok(!empty.includes(t("healthNoIssues")));
    assert.doesNotMatch(empty,/0 kWh|NaN|undefined|Invalid Date|<figure/);
  }
  setLang("zh");
});

test("weekly review reports high PM2.5 independently of a low CO₂ mean, excluding open and missing bins", () => {
  setLang("zh");
  const sample = week();
  sample.summary.average8h=503;
  sample.summary.iaqClass="excellent";
  sample.dataset.roomHistory={stepMinutes:20,sensors:{"AM308-01":{pm25:[
    [start,23],[start+interval,555],[start+2*interval,null],[sample.now+interval,789],
  ]}}};
  const html=weeklyReportHtml(sample);
  assert.match(html,/峰值 555.0 µg\/m³ · 2026-12-01 07:00/);
  assert.match(html,/单点筛查越线/);
  assert.match(html,/超过 35 µg\/m³ · 1 \/ 2/);
  assert.doesNotMatch(html,/789.0 µg\/m³/);
});

test("a completely absent registered socket suppresses the aggregate annual extrapolation", () => {
  setLang("zh");
  const sample=week();
  sample.dataset.standby={sockets:[{id:"WS523-01",standbyW:25,yearKwh:150}],totalYearKwh:150};
  const html=weeklyReportHtml(sample);
  assert.match(html,/WS523-04/);
  assert.match(html,/记录不完整，不列全年合计/);
  assert.doesNotMatch(html,/一年约 150 kWh/);
});

test("weekly PM tail skips open data, rejects conflicting repeats and counts only adjacent windows", () => {
  setLang("zh");
  const sample=week();
  const readings=[[sample.now,549],[sample.now-interval,555],[sample.now-interval,555],
    [sample.now-2*interval,511],[sample.now-2*interval,513],[sample.now-3*interval,470],
    [sample.now+interval,721]];
  sample.dataset.roomHistory={stepMinutes:20,particleSource:"AM308-window-samples",
    sensors:{"AM308-01":{pm25:readings}}};
  const html=weeklyReportHtml(sample);
  assert.match(html,/末段连续 2 个读数越线/);
  assert.match(html,/末窗起点 2026-12-01 08:40/);
  assert.match(html,/窗内抽样均值/);
  assert.match(html,/超过 35 µg\/m³ · 3 \/ 3/);
  assert.doesNotMatch(html,/721 µg\/m³/);
  sample.dataset.roomHistory.completedThrough=sample.now-interval;
  const stale=weeklyReportHtml(sample);
  assert.match(stale,/末窗缺测/);
  assert.match(stale,/最近有效 2026-12-01 08:20 · 555 µg\/m³/);
  assert.doesNotMatch(stale,/末段连续/);
});

test("file observations do not bridge a timestamp gap or invent an AM308 source", () => {
  const input = ctx(`timestamp,co2,pm25
2026-12-01 13:00,480,88
2026-12-01 13:20,490,83
2026-12-01 14:00,510,99
2026-12-01 14:20,510,36`);
  const intro=reportHtml(input).split("指标概览")[0];
  assert.match(intro,/末段连续 2 个读数越线/);
  assert.match(intro,/末个时刻 2026-12-01 14:20/);
  assert.match(intro,/表内本地时间/);
  assert.doesNotMatch(intro,/AM308|香港时间/);
});

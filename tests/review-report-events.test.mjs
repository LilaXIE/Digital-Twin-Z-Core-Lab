import assert from "node:assert/strict";
import test from "node:test";
import { analyzeCSV } from "../web/src/review/engine.js";
import { defaults } from "../web/src/review/findings.js";
import { periodEvidence } from "../web/src/review/period.js";
import { reportHtml, actionsCsv } from "../web/src/review/report.js";

const monday = Date.UTC(2026,11,7);
const room = "AM103-05|AM103-06|AM103-07";
const ids = {pm25:"AM308-01",co2:room,temp:room,rh:room,watts:"WS523-01|WS523-02|WS523-03|WS523-04"};
const repeat = (v,n) => Array(n).fill(v);

function period(series,{days=7,start=monday,step=20,devices=()=>ids,params={}}={}) {
  const p = {...defaults,...params};
  const keys = Object.keys(series);
  const sources = Object.fromEntries(keys.map(k=>[k,ids[k].split("|")]));
  const lines = [["timestamp",...keys].join(",")], membership = new Map();
  for (let i=0;i<series[keys[0]].length;i++) {
    const t = start+i*step*60000;
    lines.push([new Date(t).toISOString().slice(0,16),...keys.map(k=>series[k][i])].join(","));
    membership.set(t,devices(i));
  }
  const a = analyzeCSV(lines.join("\n"),days===1 ? {bridgeStepMinutes:step} : {sampledStepMinutes:step});
  const review = periodEvidence(a,p,{membership,sources});
  return {a,p,period:review,issues:[],name:"ZB202",days,sources,sourceKind:"site"};
}

const text = html => html.replace(/<[^>]+>/g," ").replace(/\s+/g," ").trim();
const chapters = html => Array.from(html.matchAll(/<section class="trace">([\s\S]*?)<\/section>/g),m=>m[1]);
const rows = chapter => Array.from(chapter.matchAll(/<tr>(.*?)<\/tr>/gs),m=>text(m[1])).slice(1);
const paths = html => Array.from(html.matchAll(/class="zt-path" d="([^"]*)"/g),m=>m[1]);

test("a weekend-only local shift shows the exact reference, confirmation and two distinct return slots", () => {
  const pm25 = repeat(5,504);
  pm25.fill(26,378,381);
  const input = period({pm25});
  const html = reportHtml(input);
  const [air] = chapters(html);
  assert.deepEqual(rows(air),["PM2.5 · 局部变化 26 &gt; 20 µg/m³ 12/12 06:00 12/12 06:40 12/12 07:00 12/12 07:20"]);
  assert.match(air,/5 ± 15 µg\/m³ · n = 18 · \[12\/12 00:00, 12\/12 06:00\)/);
  assert.match(air,/末次偏离 12\/12 06:40 · 26 µg\/m³/);
  assert.match(air,/AM308-01/);
  assert.match(text(html),/周末局部参照 周末同刻基线 PM2.5 15 µg\/m³ 72 0 144 \/ 144 0 \/ 144/);
  assert.match(html,/周末缺少 4 个更早的同刻样本/);
  assert.match(html,/连续 18 窗的中位数/);
  assert.match(html,/4\.5 倍中位数绝对偏差/);
  assert.doesNotMatch(air,/筛查线|仍偏离|kWh|HK\$/);
  assert.equal(actionsCsv(input).trim().split("\r\n").length,1);
});

test("24 h starts above the line, with a short return and a gap, without inventing onset or recovery", () => {
  const input = period({pm25:[52,51,58,42,43,null,43]}, {days:1,params:{pm25:42}});
  const html = reportHtml(input);
  const [air] = chapters(html);
  assert.deepEqual(rows(air),[
    "PM2.5 · 筛查线 52 &gt; 42 µg/m³ 12/07 00:00 期初已偏离 12/07 00:40 — 仅回带一窗",
    "PM2.5 · 筛查线 43 &gt; 42 µg/m³ 12/07 01:20 不足 3 窗 — 缺测中断",
    "PM2.5 · 筛查线 43 &gt; 42 µg/m³ 12/07 02:00 缺测后 不足 3 窗 — 末窗仍偏离",
  ]);
  assert.match(html,/本期首条高于筛查线的记录为 2026-12-07 00:00/);
  assert.doesNotMatch(html,/本期首次越线|周末缺少/);
  assert.match(html,/偏差下限 PM2.5 15 µg\/m³/);
});

test("a 30-day weekend comparison discloses only prior same-slot dates, beside an independent local reference", () => {
  const pm25 = repeat(5,600);
  pm25.fill(30,384,387);
  const input = period({pm25},{days:30,start:monday+48*60000,step:72});
  const html = reportHtml({...input,lang:"en"});
  const [air] = chapters(html);
  assert.deepEqual(rows(air),["Local shift","Time match"].map(rule =>
    `PM2.5 · ${rule} 30 &gt; 20 µg/m³ 12/26 05:36 12/26 08:00 12/26 09:12 12/26 10:24`));
  assert.match(air,/n = 18 · \[12\/25 08:00, 12\/26 05:36\)/);
  assert.match(air,/n = 4 · 12\/12 05:36, 12\/13 05:36, 12\/19 05:36, 12\/20 05:36/);
  assert.match(text(html),/160 \/ 160 80 \/ 160/);
  assert.doesNotMatch(html,/No weekend slot|kWh|HK\$|[\u4e00-\u9fff]/);
});

test("signs, lower comfort limits, socket changes and contributor changes survive the printed excerpt", () => {
  const series = {
    temp:[24,21,20,19,...repeat(24,17)],
    rh:[50,70,71,72,...repeat(52,17)],
    watts:[...repeat(160,18),0,0,0],
  };
  const input = period(series,{devices:i=>i<4 ? ids : {...ids,rh:"A|B|C"}});
  const [chapter] = chapters(reportHtml(input));
  const result = rows(chapter);
  assert.equal(result.length,3);
  assert.match(result[0],/温度 · 舒适带 21 &lt; 22 °C .*01:20 12\/07 01:40/);
  assert.match(result[1],/相对湿度 · 舒适带 70 &gt; 65 % .*— 测点变动/);
  assert.match(result[2],/插座功率 · 局部变化 0 &lt; 135 W .*末窗仍偏离/);
  assert.doesNotMatch(chapter,/插座功率 · 筛查线|kWh|HK\$/);
});

test("a noisy trace stays short, retains each metric and the final exceedance, and never mutates the results", () => {
  const pm25 = Array.from({length:144},(_,i)=>i%3===1 ? 36 : 5);
  pm25.fill(45,141);
  const co2 = repeat(480,144);
  co2.fill(1020,70,73);
  const input = period({pm25,co2});
  const before = structuredClone(input.period);
  const html = reportHtml(input);
  const [air] = chapters(html);
  const selected = rows(air);
  assert.equal(selected.length,5);
  assert.match(air,/选列 5 \/ \d+ 条信号/);
  assert.ok(selected.some(s=>s.includes("CO₂ · 筛查线")));
  assert.ok(selected.some(s=>s.includes("45 &gt; 35 µg/m³") && s.includes("末窗仍偏离")));
  const starts = selected.map(s=>s.match(/\d\d\/\d\d \d\d:\d\d/)[0]);
  assert.deepEqual(starts,starts.slice().sort());
  assert.deepEqual(input.period,before);
  assert.equal((html.match(/<details>/g)||[]).length,1);
  assert.equal((air.match(/<li>/g)||[]).length,5);
  assert.match(html,/\.trace details\{display:none\}/);
});

test("translated mobile headers and escaped contributor IDs leave plot paths and CSV unchanged", () => {
  const devices = ()=>({...ids,co2:'A|B|<script>alert("abc")</script>'});
  const input = period({co2:[510,1050,1100,1200,510,510]},{devices});
  const original = reportHtml(input);
  for (const [lang,title,heading] of [["zh","事件时间轴","首个证据窗"],["zh-Hant","事件時間軸","首個證據窗"],["en","Event timeline","First window"]]) {
    const html = reportHtml({...input,lang});
    const [chapter] = chapters(html);
    assert.ok(chapter.includes(title));
    assert.ok(chapter.includes(heading));
    assert.ok(html.includes(`.signals td:nth-child(3):before{content:"${heading}"}`));
    assert.match(chapter,/&lt;script&gt;alert\(&quot;abc&quot;\)&lt;\/script&gt;/);
    assert.doesNotMatch(html,/<script|<link|<iframe|https?:|url\(|NaN|undefined|Infinity/);
    assert.deepEqual(paths(html),paths(original));
    assert.equal(actionsCsv({...input,lang}),actionsCsv({...input,period:null,lang}));
  }
});

test("empty, unbound and incompatible snapshots omit the chapter, even when another period had an event", () => {
  const flat = period({pm25:repeat(14,144)}), high = period({pm25:repeat(55,144)});
  for (const ctx of [flat,{...high,period:null},{...high,sourceKind:"file"},{...high,p:{...defaults,pm25:70}},
      {...high,a:{...high.a,start:high.a.start-86400000}},
      {...high,a:{...high.a,stepMinutes:72}},{...high,a:{...high.a,sampled:false,bridgeStepMinutes:0}}]) {
    assert.deepEqual(chapters(reportHtml(ctx)),[]);
  }
});

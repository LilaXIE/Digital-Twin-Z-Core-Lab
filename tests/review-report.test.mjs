import test from "node:test";
import assert from "node:assert/strict";
import { analyzeCSV } from "../web/src/review/engine.js";
import { defaults, findIssues } from "../web/src/review/findings.js";
import { actionsCsv, reportHtml } from "../web/src/review/report.js";
import { periodEvidence, findingsFor } from "../web/src/review/period.js";

function fixture(csv, options = {}) {
  const p = { ...defaults, ...options };
  const a = analyzeCSV(csv, p);
  const issues = findIssues(a, p);
  return { a, p, issues, name: "ZB202", source: "合成样例 · 非现场数据" };
}

const data = fixture(`timestamp,co2,pm25,temp,rh,people,watts,ahu
2026-12-14 18:00,1100,51,23,50,1,1200,1
2026-12-14 19:00,540,11,23,50,0,100,0`, { reduction: 20, tariff: 2 });

test("standalone A4 report retains provenance, screened readings, estimated costs and notes", () => {
  const records = {
    co2: { status: "已核查", note: "已完成复核。", updated: "2026-12-15T06:00:00Z" },
    pm25: { status: "跟进中", note: "待回访。" },
  };
  const html = reportHtml({ ...data, records });
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /@page\{size:A4/);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /<script|<link|<iframe|https?:|url\(|NaN|undefined/i);
  for (const text of ["合成样例 · 非现场数据", "ZB202 数字孪生", "2026-12-14 18:00", "PM2.5", "1,100", "排程外运行",
    "1.2 kWh", "HK$ 2.4", "20%", "0.24 kWh", "HK$ 0.48", "未验证实际节省", "1 项已核查", "待核查",
    "跟进中", "已完成复核。", "待回访。", "2026-12-15 06:00 UTC"]) {
    assert.ok(html.includes(text), text);
  }
});

test("bridge report maps sensors, Hong Kong time and complete windows to both outputs", () => {
  const sources = { co2:["AM103-05","AM308-01"], pm25:["AM308-01"], watts:["WS523-02","WS523-02"] };
  const clean = fixture("timestamp,co2,pm25,watts\n2026-12-14 18:00,1220,41,600\n2026-12-14 18:10,830,23,300", {bridgeStepMinutes:10});
  const snapshot = { ...clean, sources, capturedAt:"2026-12-14T20:03:21.008Z", unreportedSockets:["WS523-03"] };
  for (const result of [reportHtml(snapshot), actionsCsv(snapshot)]) {
    for (const text of ["AM103-05","AM308-01","WS523-02","WS523-03","2026-12-14 18:20","2026-12-15 04:03:21","香港时间","10 分钟完整窗口","包含末个完整窗口","0.15"]) {
      assert.ok(result.includes(text), text);
    }
    assert.doesNotMatch(result,/末点不延长|WS523-02、WS523-02|Z-Core/);
  }
  const local = reportHtml(data);
  assert.match(local,/末点不延长/);
  assert.doesNotMatch(local,/包含末个完整窗口|报告快照/);
});

test("device IDs are untrusted and the snapshot clock needs an unambiguous offset", () => {
  const snapshot = { ...data, sources:{pm25:["=1+2"],co2:["<script>literal</script>"]}, capturedAt:"2026-12-14T20:03:21" };
  const html = reportHtml(snapshot);
  assert.match(html, /&lt;script&gt;literal&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>|报告快照|Invalid Date/);
  assert.ok(actionsCsv(snapshot).includes('"\'=1+2"'));
});

test("missing socket observations never yield zero energy or money", () => {
  const local = fixture("timestamp,watts,co2\n2026-12-14 18:00,,450\n2026-12-14 18:30,,455");
  const html = reportHtml({...local, sources: {co2:["AM103-05"]}});
  assert.match(html, /无有效记录/);
  assert.match(html, /缺少可积分的有效功率记录/);
  assert.doesNotMatch(html, /0 kWh|HK\$ 0|未验证实际节省/);
  const row = actionsCsv(local).split("\r\n")[1];
  assert.ok(row.includes(',"","","","","按相邻时间点'));
});

test("no flagged readings and no power column do not imply zero consumption or an all-clear", () => {
  const local = fixture("timestamp,co2\n2026-12-14 08:00,480\n2026-12-14 08:30,500");
  const html = reportHtml(local);
  assert.match(html, /未触发核查规则/);
  assert.match(html, /未识别到插座功率列/);
  assert.doesNotMatch(html, /一切正常|核查清单|HK\$ 0|NaN/);
  assert.equal(actionsCsv(local).trim().split(/\r?\n/).length, 1);
});

test("no observed after-hours power and true zero load remain distinguishable", () => {
  const day = fixture("timestamp,watts\n2026-12-14 08:00,1200\n2026-12-14 08:30,400");
  const evening = fixture("timestamp,watts\n2026-12-14 18:00,0\n2026-12-14 18:30,400");
  assert.match(reportHtml(day), /无法估计该时段费用/);
  assert.doesNotMatch(reportHtml(day), /HK\$ 0/);
  assert.match(reportHtml(evening), /HK\$ 0</);
});

test("unsafe names, labels and annotations are always literal text", () => {
  const records = { co2: { note: '<img src=x onerror="alert(1)">\n复核 & 记录', updated: "bad date" } };
  const html = reportHtml({ ...data, name: "</title><script>1</script>", source: "<style>body{}</style>", records });
  assert.doesNotMatch(html, /<script|<img|<style>body|Invalid Date/);
  assert.match(html, /&lt;\/title&gt;&lt;script&gt;/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;\n复核 &amp; 记录/);
});

test("action CSV is Excel-readable, quotes commas and guards formulas even after whitespace", () => {
  const records = { co2: { status: "跟进中", note: '  \t=SUM(1,2)\n"quote"', updated: "2026-12-10T12:30:00Z" } };
  const csv = actionsCsv({ ...data, name: "@区域", source: "＋1", records });
  assert.ok(csv.startsWith('\ufeff"区域"'));
  assert.ok(csv.includes('\r\n"\'@区域","\'＋1"'));
  assert.ok(csv.includes('"\'  \t=SUM(1,2)\n""quote"""'));
  assert.ok(csv.includes('"2026-12-10 12:30 UTC"'));
  assert.ok(csv.includes('"跟进中"'));
  assert.ok(csv.includes('"待核查"'));
  assert.equal(csv.split("\r\n").length, data.issues.length + 2);
});

function historyFixture(days, {drop = false} = {}) {
  const step = days === 30 ? 72 : 20;
  const n = 1440 / step * days;
  const begin = Date.UTC(2026, 10, 15);
  const p = {...defaults,endHour:20};
  const env = ["AM103-05","AM103-06","AM103-07","AM103-08","AM308-01"];
  const plugs = ["WS523-01","WS523-02","WS523-03","WS523-04"];
  const sources = {co2:env,temp:env,rh:env,pm25:["AM308-01"],watts:plugs};
  const membership = new Map();
  const lines = ["timestamp,co2,pm25,temp,rh,watts"];
  for (let i=0;i<n;i++) {
    const t=begin+i*step*60000;
    const tt=new Date(t).toISOString().slice(0,16).replace("T"," ");
    if (!i) {
      lines.push(tt+",,,,,");
      continue;
    }
    const recent=i>=n-7*1440/step;
    const missing = drop && recent && i%2===0;
    const co2=recent?630:500;
    lines.push([tt,co2,missing?"":50,24.1,60, i%3===1?120:10].join(","));
    membership.set(t,{co2:env.join("|"),temp:env.join("|"),rh:env.join("|"),
      watts:plugs.join("|"),pm25:missing ? "" : "AM308-01"});
  }
  const a = analyzeCSV(lines.join("\n"),{...p,sampledStepMinutes:step});
  const snap = {sources,history:{requiredSocketIds:plugs},membership};
  const period = periodEvidence(a,p,snap);
  const issues = findingsFor(a,p,snap,period);
  return {a,p,issues,period,sources,name:"ZB202",source:"历史抽样",sampled:true,days};
}

test("7-day export uses observed samples, handles empty boundary slots and suppresses all estimates", () => {
  const ctx = historyFixture(7);
  assert.equal(ctx.a.emptyRows,1);
  ctx.a.kWh = ctx.a.offKWh = ctx.a.offCost = 975317;
  ctx.period.plugs=[{id:"Fake plug",kWh:11,offKWh:7,share:.12}];
  const html=reportHtml(ctx), csv=actionsCsv(ctx);
  for(const s of [html,csv]){
    assert.doesNotMatch(s,/kWh|HK\$|975317|Fake plug|末点不延长|平均功率积分|窗口均值|按连续采样的左端读数|NaN|undefined/);
    assert.match(s,/20 分钟取各设备窗内末次有效读数/);
    assert.match(s,/香港时间/);
    assert.match(s,/WS523-01/);
    assert.match(s,/AM308-01/);
  }
  for (const k of ["逐日趋势","503 / 504","设备数据覆盖","越线日","7 / 7","样本平均","14 天","同窗周对照","中位数 10 W"]) {
    assert.ok(html.includes(k),k);
  }
  assert.match(csv,/WS523-01 \[watts\] 503\/504/);
  assert.match(csv,/全空窗口/);
  assert.doesNotMatch(html,/<script|<iframe|<link|url\(|https?:/i);
  const rows=csv.trim().split("\r\n");
  assert.equal(rows.length,ctx.issues.length+1);
  assert.ok(rows.every(r => r.split('","').length===rows[0].split('","').length));
});

test("30-day report uses exact device-matched weekly pairs and forward-only baseline descriptions", () => {
  const ctx=historyFixture(30);
  const html=reportHtml(ctx), csv=actionsCsv(ctx);
  assert.equal(ctx.period.profiles.co2.pairs.delta,130);
  assert.ok(ctx.issues.some(i=>i.key==="shift"));
  for (const k of ["72 分钟","30 / 30","140 / 140","配对差中位数","+130","80%","相隔 7 天","4 个可比历史样本",
    "中位数绝对偏差（MAD）","连续至少 3 个","最长偏离段","持续偏离基线","偏离时段测点","AM103-05"]) {
    assert.ok(html.includes(k),k);
  }
  const shift=csv.split("\r\n").find(r=>r.includes("持续偏离基线"));
  assert.match(shift,/"140","140","130","ppm"/);
  assert.doesNotMatch(html,/kWh|HK\$|undefined|NaN/);
  assert.match(html,/#006d61/);
});

test("insufficient device pairs leave comparison cells blank even when stale deltas exist", () => {
  const ctx=historyFixture(30,{drop:true});
  const pair=ctx.period.profiles.pm25.pairs;
  assert.equal(pair.enough,false);
  pair.delta=71924;
  const html=reportHtml(ctx), csv=actionsCsv(ctx);
  assert.match(html,/70 \/ 140/);
  assert.match(html,/可比数据不足/);
  assert.doesNotMatch(html+csv,/71924/);
  const air=csv.split("\r\n").find(r=>r.includes("PM2.5 浓度偏高"));
  assert.match(air,/"70","140","","µg\/m³"/);
  // The blank first window is in addition to 70 later PM-specific gaps.
  assert.match(html,/529 \/ 600/);
});

test("plug attribution uses only comparable windows and never invents a denominator", () => {
  const ctx=fixture("timestamp,watts\n2026-12-14 21:00,300\n2026-12-14 21:20,150",{bridgeStepMinutes:20});
  const plugs=[
    {id:"WS523-01",kWh:.1,offKWh:.1,hours:2/3,offHours:2/3,share:2/3},
    {id:"WS523-02",kWh:.05,offKWh:.05,hours:2/3,offHours:2/3,share:1/3},
  ];
  const html=reportHtml({...ctx,period:{plugs}});
  for (const text of ["分插座用电","WS523-01","WS523-02","66.67%","33.33%","0.15 kWh"]) {
    assert.ok(html.includes(text), text);
  }
  assert.doesNotMatch(reportHtml({...ctx,period:{plugs:[]}}),/分插座用电/);
  const zero=fixture("timestamp,watts\n2026-12-14 21:00,0\n2026-12-14 21:20,0",{bridgeStepMinutes:20});
  const observed=reportHtml({...zero,period:{plugs:[{...plugs[0],kWh:0,offKWh:0,share:null}]}});
  assert.match(observed,/0 kWh/);
  assert.match(observed.replace(/>\s+</g,"><"),/WS523-01<\/td><td>0\.67<\/td><td>0\.67<\/td><td>0<\/td><td>0<\/td><td>—<\/td>/);
  const daytime=fixture("timestamp,watts\n2026-12-14 12:00,20\n2026-12-14 12:20,0",{bridgeStepMinutes:20});
  const notObserved=reportHtml({...daytime,period:{plugs:[{...plugs[0],offHours:0,offKWh:0,share:null}]}});
  assert.match(notObserved.replace(/>\s+</g,"><"),/0\.1<\/td><td>—<\/td><td>—<\/td>/);
});

test("report escapes device metadata and separates private work orders from snapshot notes", () => {
  const ctx=historyFixture(7);
  ctx.period.devices[0].id="<svg onload=x>";
  ctx.period.missingDevices.push("<img onerror=x>");
  ctx.issues.find(i=>i.key==="coverage").affected=["＋2+3"];
  ctx.cases = [{owner:"PrivateOwner",note:"PrivateDetail"}];
  const html=reportHtml(ctx),csv=actionsCsv(ctx);
  assert.match(html,/&lt;svg onload=x&gt;/);
  assert.match(html,/&lt;img onerror=x&gt;/);
  assert.match(csv,/"'＋2\+3"/);
  assert.doesNotMatch(html+csv,/PrivateOwner|PrivateDetail/);
  assert.doesNotMatch(html,/<svg onload|<img onerror/);
});

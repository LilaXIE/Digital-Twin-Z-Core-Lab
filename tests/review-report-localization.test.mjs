import test from "node:test";
import assert from "node:assert/strict";
import { analyzeCSV } from "../web/src/review/engine.js";
import { defaults, findIssues } from "../web/src/review/findings.js";
import { periodEvidence, findingsFor } from "../web/src/review/period.js";
import { actionsCsv, reportHtml } from "../web/src/review/report.js";
import { getLang, setLang } from "../web/src/twin/i18n.js";

const issuesFile = `timestamp,co2,pm25,temp,rh,watts,people,ahu
2026-12-14 20:20,1100,59,24.2,61,900,2,1
2026-12-14 20:40,850,12,24.3,62,200,1,0
2026-12-14 21:00,600,10,24,60,50,0,0`;

function file() {
  const p = {...defaults}, a = analyzeCSV(issuesFile,p);
  return {a,p,issues:findIssues(a,p),sourceKind:"file",source:"本机导入 CSV · 无设备绑定",name:"lab.csv",
    records:{pm25:{status:"已核查",note:"Inspection complete."},co2:{status:"跟进中"}},
    capturedAt:"2026-12-14T21:15:10Z"};
}

function site(days, endPm = []) {
  const p = {...defaults,endHour:20};
  const step = days === 30 ? 72 : 20;
  const size = days * 1440 / step;
  const first = Date.UTC(2026,10,15,8);
  const env = ["AM103-05","AM103-06","AM103-07","AM103-08","AM308-01"];
  const plugs = ["WS523-01","WS523-02","WS523-03","WS523-04"];
  const sources = {co2:env,pm25:["AM308-01"],temp:env,rh:env,watts:plugs};
  const membership = new Map();
  const lines = ["timestamp,co2,pm25,temp,rh,watts"];
  for(let i=0;i<size;i++){
    const t = first + i * step * 60000;
    const time = new Date(t).toISOString().slice(0,16).replace("T"," ");
    const shifted = i >= size - 7*1440/step;
    const pm = i >= size - endPm.length ? endPm[i-size+endPm.length] : i===2 ? 58 : 10;
    lines.push([time,i%3?510:530,pm,24.25,shifted?54:60,i===1?"":110].join(","));
    membership.set(t,{co2:env.join("|"),pm25:pm === "" ? "" : "AM308-01",temp:env.join("|"),rh:env.join("|"),
      watts:i===1?"":plugs.join("|")});
  }
  const opts = days===1 ? {bridgeStepMinutes:step} : {sampledStepMinutes:step};
  const a = analyzeCSV(lines.join("\n"),{...p,...opts});
  const snap = {sources,history:{requiredSocketIds:plugs},membership};
  const period = periodEvidence(a,p,snap);
  const issues = findingsFor(a,p,snap,period);
  return {a,p,sourceKind:"site",source:"ZB202 传感器历史",name:"ZB202",days,sources,period,issues,
    particleSource:days===1?"AM308-window-samples":null};
}

const geometry = html => Array.from(html.matchAll(/class="zt-path" d="([^"]*)"/g),m=>m[1]);
const body = html => html.split("</style>")[1].replace(/<[^>]+>/g," ").replace(/\s+/g," ");

test("a flat matched-week median and a checked item cannot hide the latest exceedances", () => {
  const ctx=site(30,[460,"",448,503,555,549]);
  ctx.records={pm25:{status:"已核查"}};
  const pair=ctx.period.profiles.pm25.pairs;
  assert.equal(pair.before,pair.now);
  assert.equal(pair.delta,0);
  for(const [lang,checked,tail,caution] of [
    ["zh","已记录核查，末端仍越线","末段连续 4 个读数越线","周中位数可能掩盖近期越线"],
    ["zh-Hant","已記錄核查，末段仍越線","末段連續 4 個讀數越線","週中位數可能掩蓋近期越線"],
    ["en","Checked, still above threshold","Consecutive exceedances at period end · 4","Weekly medians can mask recent exceedances"],
  ]) {
    const full=body(reportHtml({...ctx,lang})), csv=actionsCsv({...ctx,lang});
    const firstPage=full.split("01 / 06")[0];
    for(const text of [tail,"549 µg/m³","35 µg/m³","AM308-01","2026-12-15 06:48"]){
      assert.ok(firstPage.includes(text),text);
      assert.ok(csv.includes(text),text);
    }
    assert.ok(firstPage.includes(checked));
    assert.ok(full.includes(caution));
    assert.doesNotMatch(full+csv,/kWh|HK\$|4\.8 h|4\.8 小时/);
  }
});

test("a missing final slot shows the last valid window separately, with no current run", () => {
  const ctx=site(7,[420,451,""]);
  const firstPage=body(reportHtml(ctx)).split("01 / 06")[0];
  assert.match(firstPage,/末窗缺测/);
  assert.match(firstPage,/最近有效 2026-11-22 07:20 · 451 µg\/m³/);
  assert.match(firstPage,/末窗起点 2026-11-22 07:40/);
  assert.doesNotMatch(firstPage,/末段连续/);
  assert.match(actionsCsv({...ctx,lang:"en"}),/Final window missing/);
  const equal=body(reportHtml(site(1,[470,35]))).split("01 / 05")[0];
  assert.match(equal,/等于筛查线 35 µg\/m³/);
  assert.match(equal,/窗内抽样均值/);
  assert.doesNotMatch(equal,/末段连续/);
});

test("language is an explicit export parameter and never follows or mutates application state", () => {
  setLang("zh-Hant");
  const ctx = file();
  const before = JSON.stringify(ctx);
  const original = reportHtml(ctx);
  assert.match(original,/lang="zh-Hans"/);
  assert.equal(original, reportHtml({...ctx,lang:"zh"}));
  assert.equal(original, reportHtml({...ctx,lang:'evil"><script>'}));
  assert.equal(actionsCsv(ctx),actionsCsv({...ctx,lang:"zh"}));
  const en = reportHtml({...ctx,lang:"en"});
  assert.match(en,/lang="en"/);
  assert.match(en,/Operations diagnostic report/);
  assert.match(en,/Local CSV · No linked devices/);
  assert.match(en,/Local time in file/);
  assert.match(en,/2026-12-15 05:15:10 HKT/);
  assert.match(en,/AHU running after hours/);
  assert.match(en,/After-hours socket use/);
  assert.match(en,/In progress/);
  assert.match(en,/Checked/);
  assert.match(en,/Inspection complete/);
  assert.match(en,/MM\/DD/);
  assert.match(en,/Peak <b>59 µg\/m³<\/b> · 12\/14 20:20/);
  assert.match(en,/at 12\/14 20:20/);
  assert.doesNotMatch(en,/[\u4e00-\u9fff]|14\/12 20:20/);
  const tw = reportHtml({...ctx,lang:"zh-Hant"});
  for (const word of ["運行診斷報告","本機匯入 CSV","跟進中","未驗證實際節省","空調機組"]) {
    assert.ok(tw.includes(word),word);
  }
  assert.deepEqual(geometry(en),geometry(original));
  assert.deepEqual(geometry(tw),geometry(original));
  assert.equal(JSON.stringify(ctx),before);
  assert.equal(getLang(),"zh-Hant");
  setLang("zh");
});

for (const days of [1,7,30]) test(`${days}-day HTML and action CSV share the same measurements in three languages`, () => {
  const ctx = site(days);
  const en = {...ctx,lang:"en"}, tw = {...ctx,lang:"zh-Hant"};
  const english = reportHtml(en), traditional = reportHtml(tw);
  const cEn=actionsCsv(en), cTw=actionsCsv(tw);
  assert.doesNotMatch(english+cEn,/[\u4e00-\u9fff]|NaN|undefined|Invalid Date|Infinity/);
  assert.doesNotMatch(traditional+cTw,/传感器|排程外贡献|样本|数据|湿度|读数|电费|标示|无效|筛查|时间|跟进|浓度/);
  assert.ok(cEn.startsWith('\ufeff"Zone","Source"'));
  assert.ok(cTw.startsWith('\ufeff"區域","數據來源"'));
  assert.match(cEn,/Affected devices|affected devices/);
  assert.match(cTw,/受影響設備/);
  assert.match(english,/Each|Window|window/);
  assert.match(english,/class="zt-gap"/);
  assert.match(english,/class="zt-hatch">Missing/);
  assert.match(english,/\.overview td:nth-child\(3\):before\{content:"Coverage"/);
  assert.match(traditional,/\.overview td:nth-child\(3\):before\{content:"覆蓋率"/);
  assert.match(english,/Check data coverage/);
  assert.match(traditional,/採集完整性複核/);
  assert.match(english,/PM2.5 comes from AM308-01 alone/);
  assert.match(traditional,/PM2.5 僅來自 AM308-01/);
  assert.equal(geometry(english).length,5);
  assert.deepEqual(geometry(english),geometry(reportHtml(ctx)));
  assert.deepEqual(geometry(english),geometry(traditional));
  for(const csv of [cEn,cTw,actionsCsv(ctx)]){
    const lines = csv.trim().split("\r\n");
    assert.equal(lines.length,ctx.issues.length+1);
    const cells=lines[0].split('","').length;
    assert.ok(lines.every(line => line.split('","').length===cells));
  }
  if(days===1){
    assert.match(english,/Complete 20-min windows/);
    assert.match(english+cEn,/mean of available AM308-01 samples/);
    assert.match(traditional,/分窗末次樣本的均值/);
    assert.match(english,/Integrated energy/);
    assert.match(cEn,/Assumed tariff/);
    return;
  }
  assert.doesNotMatch(english+cEn+traditional+cTw,/kWh|HK\$/);
  assert.match(english,new RegExp("Last "+days+" days"));
  assert.match(english,/Last valid reading per device/);
  assert.match(cTw,/抽樣方法/);
  if(days===7){
    assert.match(english,/Daily patterns and shifts/);
    assert.match(english,/14 consecutive days/);
    assert.match(traditional,/逐日趨勢與偏離篩查/);
    assert.match(body(english),/504 \/ 504/);
  } else {
    assert.match(english,/Weekly comparison and shifts/);
    assert.match(english,/Median paired change/);
    assert.match(body(english),/140 \/ 140/);
    assert.match(english,/-6 pp/);
    assert.match(traditional,/-6 個百分點/);
    assert.match(cEn,/"-6","pp"/);
    assert.match(cTw,/"-6","個百分點"/);
  }
});

test("custom identifiers and follow-up notes stay literal, even when they resemble built-in copy", () => {
  const ctx = site(7);
  delete ctx.sourceKind;
  ctx.source = "外部档案 · Archive";
  ctx.name = "=Ops";
  ctx.sources.pm25 = ['<script>1</script>'];
  ctx.records = {pm25:{status:"跟进中",note:' @SUM(1) <img src="x"> 运行诊断报告'}};
  for (const lang of ["en","zh-Hant","zh"]){
    const html=reportHtml({...ctx,lang}),csv=actionsCsv({...ctx,lang});
    assert.ok(html.includes("外部档案 · Archive"));
    assert.ok(html.includes("运行诊断报告"));
    assert.match(html,/&lt;script&gt;1&lt;\/script&gt;/);
    assert.match(html,/&lt;img src=&quot;x&quot;&gt;/);
    assert.doesNotMatch(html,/<script|<iframe|<img|url\(|NaN|undefined|https?:/);
    assert.ok(csv.includes('"\'=Ops"'));
    assert.ok(csv.includes('"\' @SUM(1) <img src=""x""> 运行诊断报告"'));
  }
});

test("demo labels survive both translated outputs and missing metrics use the selected language", () => {
  const ctx = file();
  ctx.sourceKind="demo";
  ctx.source="ZB202 演示模式 · 模拟数据";
  ctx.issues.push({key:"coverage",affected:["AM103-05"],lost:["temp","rh","watts"],gaps:1,partial:3});
  for(const render of [reportHtml,actionsCsv]){
    const en=render({...ctx,lang:"en"}),tw=render({...ctx,lang:"zh-Hant"});
    assert.match(en,/Simulated data/);
    assert.match(en,/Temperature \/ RH \/ Plug power/);
    assert.match(tw,/模擬數據/);
    assert.match(tw,/溫度 \/ 相對濕度 \/ 插座功率/);
  }
});

test("legacy snapshots without sourceKind translate only the exact built-in provenance", () => {
  const ctx={...file(),lang:"en"};
  delete ctx.sourceKind;
  for (const render of [reportHtml,actionsCsv]){
    assert.match(render(ctx),/Local CSV · No linked devices/);
    const custom={...ctx,source:ctx.source+" · user archive"};
    assert.ok(render(custom).includes(custom.source));
    const demo={...ctx,source:"ZB202 演示模式 · 模拟数据"};
    assert.match(render(demo),/Simulated data/);
    const noLabel={...ctx,sourceKind:"demo",source:""};
    assert.match(render(noLabel),/Simulated data/);
  }
});

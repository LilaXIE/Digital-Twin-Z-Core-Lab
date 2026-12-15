// Loaded on demand. This renderer accepts an already captured set of room
// observations so it never opens a second connection or switches datasets.
import { SITE, thresholds } from "../config/site.js";
import { registry } from "../data/devices.js";
import { t, getLang, clockTime, formatNumber } from "../i18n.js";
import { savingsEvidence } from "./savings-evidence.js";
import { timePlot, plotStyles, screeningTail, escapeText as esc } from "../../review/report-chart.js";

const HOUR = 3600000;
const hk = time => time + 8 * HOUR;
const date = time => new Date(hk(time)).toISOString().slice(0,16).replace("T"," ");
const value = (n, unit = "", precision = 1) => Number.isFinite(n) ? formatNumber(n,precision) + unit : "—";
const L = (zh, tw, en) => getLang() === "en" ? en : getLang() === "zh-Hant" ? tw : zh;
const row = values => `<tr>${values.map(v => `<td>${esc(v)}</td>`).join("")}</tr>`;
const table = (head, body) => `<table><thead><tr>${head.map(v => `<th>${esc(v)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>`;
const cards = pairs => `<div class="zr-cards">${pairs.map(([label, number]) =>
  `<div><small>${esc(label)}</small><strong>${esc(number)}</strong></div>`).join("")}</div>`;
const detail = (...items) => `<p class="zr-note">${items.filter(Boolean).map(esc).join(" · ")}</p>`;

function workHours(work) {
  if (!work?.workStart || !work.workEnd) return "";
  const weekdays = work.workDays?.join(",") === "1,2,3,4,5" ? L("周一至周五","星期一至五","Mon–Fri") + " " : "";
  return weekdays + work.workStart + "–" + work.workEnd + " HKT";
}

function modelReview(dataset) {
  const e = savingsEvidence(dataset);
  const savings = dataset.aiReview?.savings;
  const header = `<h2>${esc(t("energySaved"))}</h2>`;
  const source = detail(e.schedule,e.disclaimer);
  if (!e.available) return header + source + detail(t("proofNoHours"));
  const totals = savings.totals;
  const hours = e.hours.map(h => ({
    t: hk(Date.parse(h.t)),
    delta: h.baselineKwh - h.recommendedKwh,
  })).sort((a,b) => a.t - b.t);
  const first = hours[0].t, last = hours.at(-1).t;
  const start = Math.min(first, hk(Date.parse(savings.from ?? e.hours[0].t)) || first);
  const end = Math.max(last, hk(Date.parse(savings.to)) || (last + HOUR));
  const plot = timePlot({
    rows:hours, field:"delta", start, end:Math.max(start+1,end), interval:HOUR,
    title:L("逐时估算用电差","逐時估算用電差","Hourly estimated difference"),
    series:L("基准减建议","基準減建議","Baseline minus proposed"), units:"kWh",
    guide:[0], guideLabel:L("零差值","零差值","Zero"), nonnegative:false, minSpan:.01, peakDigits:3, lang:getLang(),
    caption:L("横轴为小时起点。负值表示建议方案估算用电较高。无记录时断开，部分小时仅覆盖部分运行时段。",
      "橫軸為小時起點。負值表示建議方案估算用電較高。無記錄時斷開，部分小時僅覆蓋部分運行時段。",
      "Hour starts. Negative values indicate higher proposed use. Missing hours break the line. Some hours have partial coverage."),
  });
  const overview = cards([
    [L("基准估算用电","基準估算用電","Baseline estimate"),value(totals.baselineKwh," kWh",2)],
    [L("建议估算用电","建議估算用電","Proposed estimate"),value(totals.recommendedKwh," kWh",2)],
    [t("savedElectric"),value(totals.savedKwh," kWh",2)],
  ]);
  const breakdown = detail(t("proofSaved",{d:e.days}), t("proofShare") + " " + value(e.share,"%"),
    t("proofCarbon") + " " + value(totals.savedKwh * SITE.carbonKgPerKwh," kg CO₂e",2));
  return header + detail(e.period) + source + overview + breakdown + plot +
    detail(e.method, t("proofCarbonBasis",{f:SITE.carbonKgPerKwh})) + (e.range ? detail(e.range,e.sensitivity) : "");
}

function standbyReview(standby) {
  const header = `<h2>${esc(t("standbyTitle"))}<small>${esc(t("standbyWindow"))}</small></h2>`;
  if (!standby?.sockets?.length) return header + detail(t("noData"));
  const body = standby.sockets.map(item => row([
    item.id, value(item.workingW), value(item.standbyW), value(item.standbyHours,"",0), value(item.yearKwh,"",0),
  ])).join("");
  const columns = [
    L("设备","設備","Device"),
    L("工时均值","工時均值","Work") + " (W)",
    L("排程外均值","排程外均值","After hours") + " (W)",
    L("排程外窗口数","排程外窗口數","Hourly bins"),
    L("年化估算","年化估算","Annual est.") + " (kWh)",
  ];
  const seen = new Set(standby.sockets.map(d => d.id));
  const expected = registry.devices.filter(d => d.model === "WS523" && !d.demoOnly);
  const absent = expected.filter(d => !seen.has(d.id)).map(d => d.id);
  const complete = !absent.length && seen.size === standby.sockets.length &&
    standby.sockets.every(d => Number.isFinite(d.yearKwh) && Number.isFinite(d.standbyW));
  const estimated = complete && Number.isFinite(standby.totalYearKwh) ? t("standbyTotal",{
    kwh:standby.totalYearKwh, kg:Math.round(standby.totalYearKwh * SITE.carbonKgPerKwh),
  }) : L("记录不完整，不列全年合计。","記錄不完整，不列全年合計。","Incomplete readings. Annual total withheld.");
  const hours = standby.standbyHoursPerYear;
  const description = Number.isFinite(hours) ? L(
    `以排程外平均功率乘以每年约 ${hours} 个排程外小时。先确认常开负荷用途，再复测可调负荷。`,
    `以排程外平均功率乘以每年約 ${hours} 個排程外小時。先確認常開負荷用途，再複測可調負荷。`,
    `Extrapolated over ${hours} hours outside the schedule per year. Check essential loads before retesting flexible loads.`,
  ) : "";
  const missing = absent.length ? t("noData") + " · " + absent.join(", ") : "";
  return header + table(columns,body) + detail(estimated,missing) + detail(workHours(standby.work),description);
}

function particleReview(dataset, now) {
  const history = dataset.roomHistory;
  const live = dataset.kind === "live";
  const step = (history?.stepMinutes || 20) * 60000;
  const end = live ? Math.floor(now / step) * step : now;
  const points = history?.sensors?.["AM308-01"]?.pm25;
  const through = live && Number.isFinite(history?.completedThrough) ? Math.min(end,history.completedThrough) : end;
  const unique = new Map();
  for (const point of Array.isArray(points) ? points : []) {
    if (!Array.isArray(point)) continue;
    const [t,v] = point;
    if (!Number.isFinite(t) || t > through || t - (live ? step : 0) < end - 24 * HOUR) continue;
    const valid = Number.isFinite(v) && v >= 0 && (!unique.has(t) || unique.get(t) === v);
    unique.set(t, valid ? v : null);
  }
  const eligible = [...unique].filter(([,v]) => Number.isFinite(v)).sort(([a],[b]) => a-b);
  const title = "PM2.5 · AM308-01 · " + t("healthWindow");
  if (!eligible.length) return detail(title,t("noData"));
  const limit = thresholds.pm25.poorAbove;
  const rows = eligible.map(([t,v]) => ({t:hk(t - (live ? step : 0)),pm25:v}));
  const tail = screeningTail({rows,field:"pm25",endSlot:live ? hk(end-step) : rows.at(-1).t,
    interval:step,limit,units:"µg/m³",lang:getLang(),windowed:live});
  const basis = !live ? t("badgeDemo") : history?.particleSource === "AM308-window-samples"
    ? L("窗内抽样均值","窗內抽樣均值","Mean of window samples") : L("窗口均值","窗口平均值","Window mean");
  const high = eligible.filter(([,v]) => v > limit);
  const peak = eligible.reduce((a,b) => b[1] > a[1] ? b : a);
  const screening = L("超过","超過","Above") + " " + limit + " µg/m³ · " + high.length + " / " + eligible.length;
  const peakText = L("峰值","峰值","Peak") + " " + value(peak[1]," µg/m³") + " · " + date(peak[0] - (live ? step : 0));
  const next = high.length && L("单点筛查越线。请核对单位和设备状态，并用独立仪器复测。",
    "單點篩查越線。請核對單位和設備狀態，並用獨立儀器複測。",
    "Single-sensor exceedance. Verify units and sensor status, then check with an independent instrument.");
  return `<aside class="${high.length || tail.missing ? "zr-alert" : ""}"><strong>${esc(title)} · ${esc(tail.level)}</strong>
    ${detail(tail.comparison,tail.timing,basis)}${detail(screening,peakText,next)}</aside>`;
}

function roomReview(dataset, summary, observations, now) {
  const header = `<h2>${esc(t("todayTitle"))}<small>${date(now).slice(0,10)} · HKT</small></h2>`;
  const particles = particleReview(dataset,now);
  if (!summary) return header + detail("CO₂",t("noData")) + particles;
  const { limit, stepMs, compliance, average8h, completeness, events } = summary;
  const live = dataset.kind === "live";
  // Flux labels a mean by the right boundary. Demo labels are instantaneous.
  const end = live ? Math.floor(now / stepMs) * stepMs : now;
  const start = end - 24 * HOUR;
  const rows = observations.filter(p => Number.isFinite(p.t) && p.t <= end)
    .map(p => ({t:hk(p.t - (live ? stepMs : 0)), co2:p.v})).filter(p => p.t >= hk(start));
  const limitLabel = L("当日参考线","當日參考線","Daily view reference") + " " + value(limit," ppm",0);
  const overview = cards([
    [t("iaqBasisShort"),value(average8h," ppm",0)],
    [L("工时内","工時內","At work") + " ≤ " + value(limit," ppm",0), Number.isFinite(compliance) ? value(compliance*100,"%") : "—"],
    [t("todayCompleteness"),summary.todaySamples && Number.isFinite(completeness) ? value(completeness*100,"%") : "—"],
  ]);
  const plot = timePlot({
    rows, field:"co2", start:hk(start), end:hk(end), interval:stepMs,
    title:L("过去 24 小时","過去 24 小時","Last 24 hours") + " · CO₂", units:"ppm", series:L("房间中位数","房間中位數","Room median"),
    guide:[limit], guideLabel:limitLabel, minSpan:50, peakDigits:1, lang:getLang(), windowed:live,
    caption: (live ? L(`每 ${stepMs/60000} 分钟取各测点均值的中位数，按窗口起点标注。`,
      `每 ${stepMs/60000} 分鐘取各測點均值的中位數，按窗口起點標註。`,
      `Median of sensor means at the start of each ${stepMs/60000}-minute window. `) : "") +
      L("缺测处断开。此线用于今日运行筛查，不用于空气质量认证。",
        "缺測處斷開。此線用於今日運行篩查，不用於空氣質素認證。",
        "Gaps indicate missing readings. This operating reference is for screening only."),
  });
  const runs = summary.todaySamples && Array.isArray(events)
    ? detail(t("todayExceed") + " " + events.length,
      ...events.map(event => clockTime(event.start) + " · " + value(event.peak," ppm",0))) : "";
  const grade = Number.isFinite(average8h) && summary.iaqClass
    ? t({excellent:"iaqExcellent",good:"iaqGood",below:"iaqBelow"}[summary.iaqClass]) : "";
  return header + overview + detail(grade,workHours(SITE), L("今日有效读数","今日有效讀數","Readings today") + " " + value(summary.todaySamples,"",0),
    L("工时读数","工時讀數","Working-hour samples") + " " + value(summary.workingSamples,"",0)) + runs + particles + plot;
}

function prediction(forecast) {
  const heading = `<h2>${esc(t("reviewTitle"))}<small>${esc(value(forecast?.hours," h",0))}</small></h2>`;
  if (!forecast || !(forecast.samples30 || forecast.samples60)) return heading + detail(t("reviewEmpty"));
  const columns = [L("提前量","提前量","Horizon"), L("配对数","配對數","Pairs"), "MAE (ppm)", t("reviewBias") + " (ppm)"];
  const body = [30,60].map(m => {
    const n = forecast["samples" + m];
    return row([m + " min",value(n,"",0),value(n > 0 ? forecast["mae" + m] : null),value(n > 0 ? forecast["bias" + m] : null)]);
  }).join("");
  return heading + table(columns,body) + detail(L(
    "MAE 为预测与实测 CO₂ 的平均绝对误差。正偏差表示预测偏低。仅计有实测值可比的时刻。",
    "MAE 為預測與實測 CO₂ 的平均絕對誤差。正偏差表示預測偏低。僅計有實測值可比的時刻。",
    "MAE is the mean absolute CO₂ error. A positive bias indicates underprediction. Only paired observations count.",
  ));
}

function deviceReview(health, state) {
  const header = `<h2>${esc(t("healthTitle"))}<small>${esc(t("healthWindow"))}</small></h2>`;
  const eligible = Object.entries(health?.devices || {}).filter(([,d]) => Number.isFinite(d?.completeness));
  const partial = eligible.filter(([,d]) => d.completeness < 95).sort((a,b) => a[1].completeness - b[1].completeness);
  const stats = detail(state?.total > 0 && t("devicesOnline") + " " + state.online + " / " + state.total,
    state?.batteryLow > 0 && t("batteryLowCount",{n:state.batteryLow}));
  if (!eligible.length) return header + stats + detail(t("noData"));
  const mean = eligible.reduce((sum,[,d]) => sum + d.completeness,0) / eligible.length;
  return header + stats + detail(t("healthAverage",{n:eligible.length,v:value(mean)}),
    t("colCompleteness") + " < 95% · " + t("healthIssues",{n:partial.length})) +
    (partial.length ? detail(...partial.map(([id,d]) => id + " " + value(d.completeness,"%"))) : "");
}

export function weeklyReportHtml({dataset,summary,observations=[],state,now=Date.now()}) {
  const demo = dataset.kind === "demo";
  const header = `<header><h1>${esc(t("reportTitle"))}</h1><strong>${esc(demo ? t("badgeDemo") : t("weeklyReport"))} · ${date(now)} HKT</strong></header>`;
  const provenance = demo ? t("proofSimulation") : L("ZB202 运行记录与模型估算","ZB202 運行記錄與模型估算","ZB202 observations and model estimates");
  const page = (content,n) => `<section>${header}${content}<footer>${esc(provenance)} <b>0${n} / 02</b></footer></section>`;
  return `<style>${weeklyStyles}${plotStyles}</style><article class="tw-print-report zr-week">
    ${page(modelReview(dataset) + standbyReview(dataset.standby),1)}
    ${page(roomReview(dataset,summary,observations,now) + prediction(dataset.aiReview?.forecast) + deviceReview(dataset.deviceHealth,state),2)}
  </article>`;
}

const weeklyStyles = `
@page{size:A4;margin:12mm 14mm}
@media print{
 html,body.is-printing{height:auto!important;overflow:visible!important;margin:0!important;background:#fff!important}
 body.is-printing #print-report{display:block}
 .zr-week section+section{break-before:page}
}
.zr-week{font:9.5pt/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:#152f35;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;print-color-adjust:exact;-webkit-print-color-adjust:exact}
.zr-week *{box-sizing:border-box}
.zr-week header,.zr-week h2,.zr-week footer{display:flex;align-items:center;justify-content:space-between;gap:10px}
.zr-week header{border-bottom:1px solid #c7e7df;padding-bottom:10px;color:#006d61}
.zr-week header h1{font-size:16pt;line-height:1.25;margin:0}
.zr-week section h2{margin:15px 0 4px;font-size:11.5pt;border:none;break-after:avoid}
.zr-week section h2 small,.zr-week .zr-note,.zr-week section footer,.zr-cards small{font-size:8.5pt;color:#52686f;font-weight:400}
.zr-week section footer{border-top:1px solid #c7e7df;margin-top:16px;padding-top:9px}
.zr-week .zr-note{margin:4px 0;break-inside:avoid}
.zr-week aside{padding:6px 10px;background:#f2f7f7;border-left:2px solid #79b9ae;break-inside:avoid}
.zr-week aside.zr-alert{border-color:#ac5415;background:#fff6eb;color:#874315}
.zr-week .zr-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;padding:10px 14px;background:#ecf8f5;border-radius:10px;border:1px solid #c7e7df;margin:9px 0;break-inside:avoid}
.zr-cards strong{display:block;font-size:14pt;color:#006d61}
.zr-week section table{width:100%;border-collapse:collapse;margin:7px 0;break-inside:avoid}
.zr-week section th,.zr-week section td{width:auto;text-align:right;padding:4px 6px;border-bottom:1px solid #d8e6e5;font-size:9pt}
.zr-week section th{background:#f2f7f7;font-size:8.5pt;color:#52686f;font-weight:500}
.zr-week section td:first-child,.zr-week section th:first-child{text-align:left}
@media screen and (max-width:600px){
 .zr-week header,.zr-week section h2{display:grid;gap:3px}
 .zr-week .zr-cards{grid-template-columns:1fr}
 .zr-cards div{display:flex;justify-content:space-between;align-items:center}
 .zr-cards strong{font-size:11pt}
 .zr-week section th,.zr-week section td{font-size:8pt;padding:4px 2px}
}`;

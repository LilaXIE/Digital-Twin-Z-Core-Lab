import { metrics, fmt, pct, schedule, date, clock } from "./findings.js";
import { MIN_PAIRS, REVIEW_KEYS, describeIssue } from "./period.js";

// Only final, escaped values enter the document. Never embed the source CSV,
// local paths, or the app state in metadata, scripts or external resources.
const escape = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const local = t => date(t) + " " + clock(t);
const period = a => local(a.start) + " – " + local(a.end);
const verified = records => issue => records?.[issue.key]?.status === "已核查";
const provenance = source => source || "未标注来源";
const unit = (v, u, digits = 2) => v == null ? "—" : `${fmt(v, digits)} ${u}`;
const money = v => v == null ? "—" : `HK$ ${fmt(v, 2)}`;
const zone = (a, sources) => a.sampled || a.bridgeStepMinutes || sources ? "香港时间" : "表内本地时间";
function integration(a, particleSource) {
  if (a.sampled) return `每 ${fmt(a.stepMinutes)} 分钟取各设备窗内末次有效读数，时间按窗口起点标注。各设备的上报时刻可能不同。样本只反映观测值，不能据此推算持续时长、电量、费用或节能实绩。`;
  if (a.bridgeStepMinutes) {
    const particle = particleSource === "AM308-window-samples" ? "PM2.5 取 AM308-01 窗内已有抽样的平均值。" : "";
    return `按 ${fmt(a.bridgeStepMinutes, 3)} 分钟完整窗口的平均功率积分，包含末个完整窗口。采集范围截止于末窗口右边界，断档与缺测不计为零。${particle}`;
  }
  return "按相邻时间点的起点功率积分。间隔超过采样间隔众数的 1.5 倍时不积分。末点不延长，缺测不计为零。";
}

// Rows already use unshifted, wall-clock fields. The snapshot timestamp is
// an instant (ISO with an explicit offset), converted to Hong Kong time once.
function capturedTime(iso) {
  if (typeof iso !== "string" || !/(?:Z|[+-]\d\d:\d\d)$/i.test(iso)) return "";
  const t = Date.parse(iso) + 8 * 3600000;
  return Number.isFinite(t) && t <= 8.64e15 ? new Date(t).toISOString().slice(0,19).replace("T"," ") : "";
}

function uniqueIds(ids) {
  return Array.isArray(ids) ? [...new Set(ids.filter(v => typeof v === "string" && v.trim()))].sort() : [];
}
const devices = (sources, key) => uniqueIds(sources?.[key]);

function deviceGroups(a, sources) {
  const groups = new Map();
  for (const key of a.columns) {
    const ids = devices(sources, key);
    const label = ids.length ? ids.join("、") : "未提供设备编号";
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(metrics[key][0]);
  }
  return [...groups].map(([label, names]) => [names.join(" / "), label]);
}

function lastUpdate(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return "";
  return new Date(iso).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function csvCell(value) {
  let text = String(value ?? "").replaceAll("\0", "");
  // Quotes alone do not prevent spreadsheet formula evaluation. Inspect a
  // normalized prefix but preserve the original spelling and line breaks.
  if (/^[\s\p{Cc}\p{Cf}]*[=+@-]|^[\t\r\n]/u.test(text.normalize("NFKC"))) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

const keyOf = issue => issue.metric || (issue.key === "meter" ? "watts" : issue.key);
const idsOf = (issue, sources) => issue.key === "coverage" ? uniqueIds(issue.affected)
  : issue.key === "shift" && typeof issue.run?.ids === "string" ? uniqueIds(issue.run.ids.split("|"))
    : devices(sources, keyOf(issue));
const countOf = issue => issue.key === "meter" ? issue.count : issue.key === "shift" ? issue.run?.count : null;
const expected = a => a.expected ?? a.rows.length + a.missing;
const withSign = x => Number.isFinite(x) ? (x > 0 ? "+" : "") + fmt(x, 2) : "—";
const enoughPairs = pair => pair?.enough && pair.total > 0 && pair.count / pair.total >= MIN_PAIRS
  && [pair.before, pair.now, pair.delta].every(Number.isFinite);

// A sampled panel has no metered energy. Make this a property of the export,
// rather than relying on every input field having been cleared by the UI.
function exportIssues(a, issues, p) {
  if (!a.sampled) return issues;
  return issues.filter(item => !["watts","ahu"].includes(item.key)).map(issue => {
    if (!["co2","pm25"].includes(issue.key) || !Array.isArray(issue.runs) || !Number.isFinite(issue.peak)) return issue;
    const valid = new Set(), high = new Set();
    for (const row of a.rows) {
      if (!Number.isFinite(row[issue.key])) continue;
      valid.add(date(row.t));
      if (row[issue.key] > p[issue.key]) high.add(date(row.t));
    }
    return describeIssue({...issue, validDays:valid.size, highDays:high.size}, a, p, "zh");
  });
}

export function actionsCsv({a,p,issues,records,name,source,sources,capturedAt,unreportedSockets,period:review,particleSource}) {
  const first = ["区域", "数据来源", "开始时间（表内）", "结束时间（表内）", "核查项", "跟进状态",
    "依据", "建议行动", "适用范围", "备注", "更新时刻（UTC）", "工作时段"];
  const detail = ["采样时区", "报告快照（香港时间）", "关联设备（完整性核查列出受影响设备）", "时序覆盖率", "断档处数", "对应指标有效点数",
    "CO₂ 筛查线（ppm）", "PM2.5 筛查线（µg/m³）"];
  const tail = ["无有效记录的登记插座", "应有时间点或窗口", "全空窗口或时间点", "缺读设备（有效 / 应有）", "核查涉及的样本数", "证据摘要"];
  const rows = [[...first, ...(a.sampled ? [] : ["假设电价（HK$/kWh）"]), ...detail,
    ...(a.sampled ? ["抽样口径","越线日期数","有值日期数","周配对数","应有配对数","配对差中位数","单位"] :
      ["有效功率时长（h）","非工作时段电量（kWh）","假设可减少（%）","本期情景估算（HK$，未经验证）","积分口径"]), ...tail]];
  const all = deviceGroups(a, sources).map(([names, ids]) => names + "　" + ids).join(" / ");
  const absent = uniqueIds(unreportedSockets).join("、");
  const incomplete = (review?.devices || []).filter(d => d.count < d.expected)
    .map(d => `${d.id} [${d.key}] ${d.count}/${d.expected}`).join(" / ");
  const canEstimate = !a.sampled && a.offCost != null && Number.isFinite(p.reduction);
  for (const issue of exportIssues(a, issues, p)) {
    const record = records?.[issue.key];
    const key = keyOf(issue);
    const profile = review?.profiles?.[key], pairs = profile?.pairs;
    const approach = integration(a, particleSource);
    const values = a.sampled
      ? [approach, ["co2","pm25"].includes(key) ? profile?.highDays ?? issue.highDays : "",
        profile?.validDays ?? issue.validDays, pairs?.count, pairs?.total, enoughPairs(pairs) ? +pairs.delta.toFixed(3) : "",
        metrics[key]?.[1]]
      : [a.kWh == null ? "" : +a.powerHours.toFixed(3), a.offKWh == null ? "" : +a.offKWh.toFixed(4),
        canEstimate ? p.reduction : "", canEstimate ? +(a.offCost * p.reduction / 100).toFixed(2) : "", approach];
    rows.push([name, provenance(source), local(a.start), local(a.end), issue.title, record?.status || "待核查",
      [issue.evidence,issue.companion].filter(Boolean).join(" "), issue.next, issue.caveat, record?.note, lastUpdate(record?.updated),
      schedule(p), ...(a.sampled ? [] : [p.tariff]), zone(a,sources), capturedTime(capturedAt),
      issue.key === "data" ? all : idsOf(issue,sources).join("、") || "未提供设备编号",
      pct(a.coverage), a.gaps, a.stats[key]?.count, p.co2, p.pm25, ...values, absent, expected(a), a.emptyRows || 0,
      incomplete, countOf(issue), issue.short]);
  }
  return "\ufeff" + rows.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

const styles = `
*{box-sizing:border-box}
:root{--accent:#006d61;--muted:#596270;--line:#dce8e5;--ink:#12161d}
body{margin:0;background:#e9f1f0;color:var(--ink);font:14px/1.58 Inter,"Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.sheet{width:min(100%,210mm);margin:24px auto;padding:clamp(18px,6vw,14mm);background:#fff;border-radius:18px;box-shadow:0 8px 34px #0a302c14}
header,.brand,.line,h2,.tag{display:flex;align-items:center;gap:10px}
header,h2,.line{justify-content:space-between}
header{border-bottom:1px solid var(--line);padding-bottom:12px}
.brand{font-size:19px;font-weight:650;letter-spacing:-.45px;white-space:nowrap}
.brand small{font-size:13px;padding-left:10px;border-left:1px solid var(--line)}
.source{font-size:12px;text-align:right;color:var(--muted);line-height:1.5}
.source b{font-weight:550}
h1,h2,h3,p{margin:0}
h1{font-size:25px;line-height:1.35;margin:19px 0 4px;letter-spacing:-.5px}
h2{font-size:16px;margin:19px 0 7px;break-after:avoid}
h3{font-size:14px}
p+p{margin-top:4px}
small,.fine,footer,th{color:var(--muted);font-size:12px;font-weight:400;letter-spacing:0}
.summary,.energy{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.summary{margin:16px 0 6px;padding:15px 18px;background:linear-gradient(125deg,#def6f0,#f4faf9);border-radius:14px;border:1px solid #cae9e0}
strong{display:block;color:var(--accent);font-size:21px;font-weight:600;line-height:1.45}
.energy{margin:5px 0 9px;padding:10px 0;border-block:1px solid var(--line)}
.energy strong{font-size:17px}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:6px 3px;text-align:right;border-bottom:1px solid var(--line);white-space:nowrap}
th:first-child,td:first-child{text-align:left;padding-left:0}
td:first-child{font-weight:600}
.gap{color:#964000}.plug{break-inside:avoid}.numbers{overflow-x:auto}.numbers td:first-child{white-space:normal;overflow-wrap:anywhere}table svg{width:100px;height:19px;vertical-align:middle}
.method,.notes{margin-top:9px}
.method p,.scope{font-size:12.5px;line-height:1.6;color:#424a57}
.scope{padding:10px 13px;border-radius:10px;background:#f2f7f6}
.scope p{display:grid;grid-template-columns:minmax(105px,27%) 1fr;gap:12px}
.scope span{color:var(--muted)}
.entry,.energy,.method,.scope,tr{break-inside:avoid}
.entry{padding:14px 0;border-top:1px solid var(--line)}
.entry .line{margin-bottom:5px}
.tag{font-size:12px;color:var(--accent);padding:3px 10px;background:#e5f7f3;border-radius:15px;white-space:nowrap}
b{color:var(--accent)}
.n{margin-right:10px;color:var(--accent)}
.note{margin-top:6px;border-left:2px solid #40ac99;padding:4px 9px;background:#f2f7f6;white-space:pre-wrap}
footer{margin-top:20px;border-top:1px solid var(--line);padding-top:9px}
@media screen and (max-width:680px){
  .sheet{margin:0 auto;border-radius:0;box-shadow:none} h1{font-size:21px}.summary,.energy{gap:8px;grid-template-columns:1fr}
  header{display:grid;gap:6px}.source{text-align:left}.scope p{display:block}.scope span{display:block}
  .summary div,.energy div{display:flex;align-items:center;justify-content:space-between}
  strong,.energy strong{font-size:16px}.numbers{overflow:auto}h2,.line{flex-wrap:wrap}
}
@page{size:A4;margin:12mm 14mm}
@media print{
  body{background:white;font-size:9.5pt;line-height:1.45;print-color-adjust:exact;-webkit-print-color-adjust:exact}
  .sheet{padding:0;width:100%;margin:0;border-radius:0;box-shadow:none}
  .sheet+.sheet{break-before:page}
  h1{font-size:17pt;margin-top:11px}h2{font-size:12pt;margin-top:11px}h3{font-size:10.5pt}
  .summary{margin-top:10px;padding:9px 13px}.scope{padding:7px 10px}.scope p,.method p{font-size:8.5pt}
  th,td{padding:4px 3px}footer{margin-top:10px}.energy{padding:6px 0}
  table,.tag{font-size:9pt}small,.fine,footer,th,.source{font-size:8.5pt}
  .entry{padding:10px 0}.note{orphans:2;widows:2}
}`;

const mark = `<svg aria-hidden="true" width="26" height="28" viewBox="0 0 32 34"><path fill="#d3f8ef" d="M16 1 30 9 16 17 2 9Z"/><path fill="#7ed6c6" d="M2 9 16 17V33L2 25Z"/><path fill="#00a591" d="m16 17 14-8v16l-14 8Z"/><path fill="none" stroke="#006d61" stroke-linejoin="round" stroke-width="1.4" d="m16 1 14 8v16l-14 8L2 25V9Z M2 9l14 8 14-8 M16 17v16"/></svg>`;

// Each vertical stroke is the observed min–max of a time bin. Blank bins
// remain blank. No interpolation across missing observations.
function strip(a, key) {
  const { min, max, count } = a.stats[key];
  if (!count) return "—";
  const bins = Array.from({ length: 72 }, () => [Infinity, -Infinity]);
  for (const row of a.rows) {
    if (row[key] == null) continue;
    const pair = bins[Math.min(71, Math.floor(72 * (row.t - a.start) / (a.end - a.start)))];
    pair[0] = Math.min(pair[0], row[key]);
    pair[1] = Math.max(pair[1], row[key]);
  }
  const y = v => max === min ? 10 : Math.round(18 - 16 * (v - min) / (max - min));
  const path = bins.map(([lo, hi], i) => hi < lo ? "" : `M${i + 0.5} ${y(hi) - 1}V${y(lo) + 1}`).join("");
  return `<svg aria-hidden="true" viewBox="0 0 72 20" preserveAspectRatio="none"><path d="${path}" stroke="#008c7a" stroke-width=".94"/></svg>`;
}

function statsTable(a) {
  const body = a.columns.map(key => {
    const [label, units] = metrics[key];
    const s = a.stats[key];
    const extreme = v => key === "ahu" && v != null ? (v ? "开" : "关") : fmt(v, 2);
    const avg = key === "ahu" && s.count ? pct(s.mean) : fmt(s.mean, 2);
    return `<tr><td>${escape(label)} <small>${escape(units)}</small></td><td>${strip(a, key)}</td>
      <td>${fmt(s.count, 0)}</td><td>${pct(s.coverage)}</td><td>${extreme(s.min)}</td><td>${avg}</td><td>${extreme(s.max)}</td></tr>`;
  }).join("");
  return `<div class="numbers"><table><thead><tr><th>指标与单位</th><th>时序分布</th><th>有效点</th><th>覆盖率</th><th>最低</th><th>${a.sampled ? "样本平均" : "均值"}</th><th>最高</th></tr></thead><tbody>${body}</tbody></table></div>
    <p class="fine notes">分布图按时间等分，以各指标独立刻度显示区间内最小至最大读数。${a.sampled?"样本平均仅对可用样本作算术平均，不代表时段平均。":"均值按有效读数计算。"}${a.columns.includes("ahu") ? "空调机组均值为开机读数占比。" : ""}</p>`;
}

function sourceList(a, sources, unreportedSockets) {
  if (!sources) return "";
  const groups = deviceGroups(a, sources);
  const absent = uniqueIds(unreportedSockets);
  const missing = ["co2","pm25","temp","rh","watts","people","ahu"]
    .filter(k => !a.stats[k]?.count).map(k => metrics[k][0]);
  return `<h2>采集范围 <small>分析期内参与汇总的设备</small></h2>
    <div class="scope">${groups.map(([label, ids]) => `<p><span>${escape(label)}</span>${escape(ids)}</p>`).join("")}
    ${missing.length ? `<p><span>无有效记录</span>${escape(missing.join(" / "))}</p>` : ""}
    ${absent.length ? `<p><span>无有效记录的登记插座</span>${escape(absent.join("、"))}</p>` : ""}</div>
    <p class="fine notes">环境指标取同期可用测点的中位数，各窗口参与测点可能不同。${a.sampled?"插座功率只在要求的设备均有有效样本时合计。":"插座电量仅涵盖列出的设备。"}</p>`;
}

function energy(a, p) {
  if (!a.columns.includes("watts")) {
    return "<h2>插座用电与费用</h2><p>未识别到插座功率列，未估算用电量及费用。</p>";
  }
  if (!a.stats.watts.count || a.kWh == null) {
    return "<h2>插座用电与费用</h2><p>缺少可积分的有效功率记录，无法估算用电量、费用或节省金额。</p>";
  }
  const fraction = p.reduction / 100;
  return `<h2>插座用电与费用 <small>有效功率覆盖 ${unit(a.powerHours, "h")}</small></h2>
    <div class="energy"><div><small>积分电量</small><strong>${unit(a.kWh, "kWh")}</strong></div>
      <div><small>非工作时段电量</small><strong>${unit(a.offKWh, "kWh")}</strong></div>
      <div><small>非工作时段估算电费</small><strong>${money(a.offCost)}</strong></div></div>
    ${a.offKWh === null
      ? "<p>非工作时段缺少可积分的功率区间，无法估计该时段费用或节省金额。</p>"
      : `<p>非工作时段有 ${unit(a.offPowerHours, "h")} 有效功率记录。若其中 ${fmt(p.reduction, 2)}% 的用电可减少，当前分析期内预计可少用 <b>${unit(a.offKWh * fraction, "kWh")}</b>，对应 <b>${money(a.offCost * fraction)}</b>。</p>
        <p class="fine">情景估算包含可能需要持续供电的负荷，需核对设备用途。未验证实际节省，未外推全年。</p>`}`;
}

function plugBreakdown(a, review) {
  if (a.sampled || !a.bridgeStepMinutes || a.kWh == null || !review?.plugs?.length) return "";
  const rows = review.plugs.map(item => {
    const off = item.offHours > 0 && Number.isFinite(item.offKWh);
    const share = off && a.offKWh > 0 && Number.isFinite(item.share) && item.share >= 0 && item.share <= 1;
    return `<tr><td>${escape(item.id)}</td><td>${fmt(item.hours, 2)}</td><td>${fmt(item.offHours, 2)}</td>
      <td>${item.hours > 0 ? fmt(item.kWh,3) : "—"}</td><td>${off ? fmt(item.offKWh, 3) : "—"}</td>
      <td>${share ? pct(item.share) : "—"}</td></tr>`;
  }).join("");
  return `<section class="plug"><h2>分插座用电 <small>仅计参与合计的完整窗口</small></h2>
    <div class="numbers"><table><thead><tr><th>设备</th><th>有效 h</th><th>排程外 h</th><th>合计 kWh</th>
      <th>排程外 kWh</th><th>排程外贡献</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="fine notes">排程外贡献以所有参与插座的排程外电量为分母。总量为零或缺少有效时段时不计算占比。数值经四舍五入，排程外用电仍可能是必要负荷。</p></section>`;
}

function deviceCoverage(review) {
  if (!review?.devices?.length) return "";
  const rows = new Map();
  for (const entry of review.devices) {
    if (!REVIEW_KEYS.includes(entry.key)) continue;
    if (!rows.has(entry.id)) rows.set(entry.id, new Map());
    rows.get(entry.id).set(entry.key, entry);
  }
  const body = [...rows].map(([id, values]) => `<tr><td>${escape(id)}</td>${REVIEW_KEYS.map(k => {
    const d = values.get(k);
    if (!d) return "<td>—</td>";
    return `<td class="${d.count < d.expected ? "gap" : ""}">${fmt(d.count,0)} / ${fmt(d.expected,0)}</td>`;
  }).join("")}</tr>`).join("");
  const missing = uniqueIds(review.missingDevices);
  return `<h2>设备数据覆盖 <small>有效窗口 / 应有窗口</small></h2>
    <div class="numbers"><table><thead><tr><th>测点</th>${REVIEW_KEYS.map(k => `<th>${metrics[k][0]}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>
    <p class="fine notes">破折号表示不适用。某台设备缺读时，房间仍可能有观测值。设备上报完整度与房间指标覆盖率分开统计。</p>
    ${missing.length ? `<p class="fine gap">至少一项指标无有效记录或请求未成功　${escape(missing.join("、"))}</p>` : ""}`;
}

// Daily medians are individual dots. Do not bridge blank days, connect
// endpoints or stretch a partial first/last Hong Kong date to 24 h.
function daysStrip(days) {
  const values = days.map(d => d.median).filter(Number.isFinite);
  if (!values.length) return "—";
  const low = Math.min(...values), high = Math.max(...values);
  const marks = days.map((d, i) => {
    if (!Number.isFinite(d.median)) return "";
    const x = (i + .5) * 116 / days.length;
    const y = low === high ? 10 : 18 - 15 * (d.median - low) / (high - low);
    const label = escape(`${d.id} · ${fmt(d.median, 2)} · ${fmt(d.count,0)}/${fmt(d.expected,0)}`);
    return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="1.55" fill="${d.above ? "#b25718" : "#007d71"}"><title>${label}</title></circle>`;
  }).join("");
  return `<svg viewBox="0 0 116 21" aria-hidden="true">${marks}</svg>`;
}

function matchedWeeks(profiles) {
  const pairs = profiles.map(p => p.pairs).filter(p => p && REVIEW_KEYS.includes(p.key));
  if (!pairs.length) {
    return '<h2>同窗周对照</h2><p class="fine">两周对照需要连续 14 天的分析范围和相同的测点组合。当前未取得两个可配对的周区间。</p>';
  }
  const first = pairs[0];
  const threshold = pct(MIN_PAIRS);
  const rows = pairs.map(pair => {
    const [name, unit] = metrics[pair.key];
    const result = enoughPairs(pair)
      ? `<td>${fmt(pair.before,2)}</td><td>${fmt(pair.now,2)}</td><td><b>${withSign(pair.delta)}</b></td>`
      : '<td colspan="3" class="gap">可比数据不足</td>';
    return `<tr><td>${name} <small>${unit}</small></td><td>${fmt(pair.count,0)} / ${fmt(pair.total,0)}</td>${result}</tr>`;
  }).join("");
  return `<h2>同窗周对照 <small>配对覆盖门槛 ${threshold}</small></h2>
    <p class="fine">前 7 天　${local(first.start)} – ${local(first.split)}<br>后 7 天　${local(first.split)} – ${local(first.end)}</p>
    <div class="numbers"><table><thead><tr><th>指标</th><th>有效配对 / 应有</th><th>前周中位数</th><th>后周中位数</th><th>配对差中位数</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="fine notes">仅匹配最近两个 7 天区间中相隔 7 天、时段与设备组合一致的观测。每对取后周减前周，再计算这些差值的中位数。配对覆盖低于 ${threshold} 时不报告变化。差值反映观测变化，不能直接归因为控制措施。</p>`;
}

function sampledReview(a, review) {
  if (!a.sampled) return "";
  const profiles = REVIEW_KEYS.map(k => review?.profiles?.[k]).filter(p => p?.days?.length && REVIEW_KEYS.includes(p.key));
  if (!profiles.length) return "";
  const rows = profiles.map(p => {
    const [name, unit] = metrics[p.key];
    const high = ["co2","pm25"].includes(p.key) ? fmt(p.highDays, 0) : "—";
    const medians = p.days.map(d => d.median).filter(Number.isFinite);
    const range = medians.length ? fmt(Math.min(...medians),2) + " – " + fmt(Math.max(...medians),2) : "—";
    return `<tr><td>${name} <small>${unit}</small></td><td>${daysStrip(p.days)}</td>
      <td>${fmt(p.validDays,0)} / ${p.days.length}</td><td>${high}</td><td>${range}</td></tr>`;
  }).join("");
  const checks = profiles.map(p => {
    const [name, unit] = metrics[p.key];
    const eligible = p.ref?.size || 0;
    return `<tr><td>${name}</td><td>${fmt(p.floor,2)} ${unit}</td><td>${fmt(eligible,0)}</td>
      <td>${eligible ? fmt(p.runs?.length || 0,0) : "—"}</td></tr>`;
  }).join("");
  const longest = review.runs?.[0];
  const example = longest && REVIEW_KEYS.includes(longest.key)
    ? `<p class="scope notes">最长偏离段　${metrics[longest.key][0]} · ${local(longest.start)} – ${local(longest.end)} · 连续 ${fmt(longest.count,0)} 个样本 · 最大偏差 ${withSign(longest.delta)} ${metrics[longest.key][1]}</p>` : "";
  return `<h2>逐日趋势 <small>每日观测的中位数</small></h2>
    <div class="numbers"><table><thead><tr><th>指标</th><th>每日中位数</th><th>有值日 / 日期数</th><th>越线日</th><th>日中位数范围</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <p class="fine notes">按窗口起点的香港日期分组，首尾日期可能不足一天。各行独立刻度，缺测日期留空。橙点表示当天至少一个 CO₂ 或 PM2.5 样本超过筛查线。越线日不表示全天持续超限。</p>
    ${matchedWeeks(profiles)}
    <h2>持续偏离筛查 <small>只使用各样本之前的可比记录</small></h2>
    <div class="numbers"><table><thead><tr><th>指标</th><th>偏差下限</th><th>有可比基线的样本</th><th>连续偏离段</th></tr></thead><tbody>${checks}</tbody></table></div>
    <div class="method"><p>每个样本只与本分析期内更早、同为周一至周五或同为周末、时刻和测点组合均相同的样本比较。至少有 4 个可比历史样本才建立中位数基线。CO₂、温度和湿度至少需 3 个环境测点，PM2.5 使用 AM308-01，插座功率需 4 台设备。</p>
    <p>偏差门槛取 3 倍中位数绝对偏差（MAD）与表中偏差下限的较大值。连续至少 3 个相邻窗口由相同设备同方向越过门槛才记为一段。没有可比基线时保留空白，偏离结果仅供调查。</p></div>
    ${example}`;
}

function entry(issue, i, records, sources) {
  const record = records?.[issue.key];
  const ids = idsOf(issue, sources);
  const updated = lastUpdate(record?.updated);
  return `<article class="entry">
    <div class="line"><h3><span class="n">${String(i + 1).padStart(2, "0")}</span>${escape(issue.title)}</h3>
      <span class="tag">${escape(record?.status || "待核查")}</span></div>
    ${["meter","shift"].includes(issue.key) ? `<p><b>${escape(issue.short)}</b></p>` : ""}<p>${escape(issue.evidence)}</p>${issue.companion ? `<p>${escape(issue.companion)}</p>` : ""}<p><b>建议</b>　${escape(issue.next)}</p>
    ${ids.length ? `<p class="fine">${issue.key==="coverage"?"受影响设备":issue.key==="shift"?"偏离时段测点":"分析期内参与设备"}　${escape(ids.join("、"))}</p>` : ""}
    <p class="fine">${escape(issue.caveat)}</p>
    ${record?.note || updated ? `<div class="note"><b>跟进记录</b>${updated ? `　<small>${updated}</small>` : ""}${record?.note ? "<br>" + escape(record.note) : ""}</div>` : ""}
  </article>`;
}

export function reportHtml({a,p,issues,records,name,source,sources,capturedAt,unreportedSockets,period:review,particleSource}) {
  issues = exportIssues(a,issues,p);
  const captured = capturedTime(capturedAt);
  const summary = `<header><span class="brand">${mark}ZB202 <small>数字孪生</small></span>
    <span class="source"><b>${escape(provenance(source))}</b>${captured ? `<br>报告快照　${captured} 香港时间` : ""}</span></header>`;
  const subtitle = `<p class="fine">${escape(name)}　/　${period(a)}　/　${zone(a, sources)}</p>`;
  const done = issues.filter(verified(records)).length;
  const sampleDetails = sampledReview(a,review);
  const coverage = deviceCoverage(review);
  const attribution = plugBreakdown(a,review);
  const frameTitle = a.sampled ? "抽样间隔" : a.bridgeStepMinutes ? "汇总窗口" : "常见间隔";
  const empty = a.emptyRows || 0;
  return `<!doctype html>
<html lang="zh-Hans"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(name)} · 运行诊断报告 · ZB202 数字孪生</title><style>${styles}</style></head>
<body><main><section class="sheet">${summary}<h1>运行诊断报告</h1>${subtitle}
<div class="summary"><div><small>${a.sampled || a.bridgeStepMinutes ? "有值窗口 / 应有" : "有值时间点 / 应有"}</small>
<strong>${fmt(a.rows.length-empty,0)} / ${fmt(expected(a),0)}</strong></div>
<div><small>时序覆盖率</small><strong>${pct(a.coverage)}</strong></div>
<div><small>已核查 / 核查项</small><strong>${done} / ${issues.length}</strong></div></div>
${issues.length ? "" : "<p>当前数据未触发核查规则。未监测或缺失的指标无法判断。</p>"}
${a.sampled ? `<p class="scope">${integration(a, particleSource)}</p>` : ""}
<h2>指标概览 <small>${frameTitle} ${unit(a.bridgeStepMinutes || a.stepMinutes, "分钟", 3)}</small></h2>
${statsTable(a)}
${sourceList(a, sources, unreportedSockets)}
${a.sampled ? "" : energy(a, p)}
${attribution}
<section class="method"><h2>数据与筛查口径</h2>
<p>工作时段为${escape(schedule(p))}。${!a.sampled && a.kWh != null ? `电价按 HK$ ${fmt(p.tariff, 3)} / kWh 估算。` : ""}CO₂ 高于 ${fmt(p.co2)} ppm 或 PM2.5 高于 ${fmt(p.pm25)} µg/m³ 的读数列入核查。逐点筛查不能用于室内空气质量认证。</p>
<p>断档 ${fmt(a.gaps,0)} 处，估计缺 ${fmt(a.missing,0)} 个时间点，另有 ${fmt(empty,0)} 个时间点全部指标为空。记录中有 ${fmt(a.duplicates,0)} 条重复记录、${fmt(a.invalidRows,0)} 条无效记录及 ${fmt(a.invalidCells,0)} 个空白、无效或冲突读数。时序覆盖统计至少一个指标有值的时段，不能代表每项指标均完整。</p>
${a.sampled ? "" : `<p>${integration(a, particleSource)}</p>`}</section>
<footer>ZB202 数字孪生　／　运行诊断　·　${escape(provenance(source))}</footer></section>
${sampleDetails ? `<section class="sheet">${summary}<h1>趋势与可比时段</h1>${subtitle}${sampleDetails}
<footer>序列来自各窗口内的末次读数。测点、时间或样本覆盖不同的区间不直接比较。</footer></section>` : ""}
${issues.length || coverage ? `<section class="sheet">${summary}<h1>${issues.length ? "核查与跟进" : "测点数据质量"}</h1>${subtitle}
${coverage}
${issues.length ? `<h2>核查清单 <small>${issues.length - done} 项待处理　·　${done} 项已核查</small></h2>` : ""}
${issues.map((issue, i) => entry(issue, i, records, sources)).join("")}
<footer>核查状态与备注由使用者记录。完成核查不代表问题已消除或节能效果已验证。</footer></section>` : ""}
</main></body></html>`;
}

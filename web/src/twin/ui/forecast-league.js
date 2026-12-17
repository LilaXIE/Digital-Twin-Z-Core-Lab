// One common cohort for every visible method. Keep the replay distinct from
// both the model-training backtest and the browser's prospective evidence.
import { TARGETS } from "../../../../scripts/forecast/grid.mjs";
import { policyChoice, policyValue } from "../../../../scripts/forecast/forecast-league.mjs";
import { TARGET_VIEW } from "../data/forecast-view.js";
import { pick, dateTime } from "../i18n.js";
import { escapeHtml as e } from "./dom.js";

if (import.meta.env?.MODE) void import("../styles/forecast-league.css");

const L = (zh, traditional, en) => pick({ zh, "zh-Hant": traditional, en });
const note = s => s ? `<p class="fl-note">${e(s)}</p>` : "";
const labels = () => ({
  original: L("原预报", "原預報", "Forecast"),
  held: L("沿用现值", "沿用現值", "Last value"),
  adjusted: L("滚动校正", "滾動校正", "Adjusted"),
  policy: L("动态择优", "動態擇優", "Adaptive"),
  method: L("方法", "方法", "Method"),
  work: L("工作时段", "工作時段", "Work hours"),
  occupied: L("有占用", "有佔用", "Occupied"),
  rising: L("实测上升", "實測上升", "Rising"),
  spaced: L("无重叠", "無重疊", "Disjoint"),
});

const table = (title, cols, rows) =>
  `<table class="fl-grid"><caption>${e(title)}</caption><thead><tr>${cols.map(s => `<th scope="col">${e(s)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(([name, ...cells]) => `<tr><th scope="row">${e(name)}</th>${cells.map(s => `<td>${e(s)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;

function drilldown(x, s, models, fmt, unit, open) {
  const groups = ["work", "occupied", "rising", "spaced"];
  const split = table(`MAE${unit} · ${dateTime(x.start)} – ${dateTime(x.end)} HKT`,
    [s.method, ...groups.map(key => `${s[key]} (${x.scores[key].n})`)],
    models.map(id => [s[id], ...groups.map(key => fmt(x.scores[key][id].mae))]));
  const alerts = x.threshold == null ? "" : table(
    `${L("实测", "實測", "Observed")} > ${x.threshold}${unit} · n = ${x.positives} · ${s.spaced} ${x.distinctHigh}`,
    [s.method, L("漏报", "漏報", "Misses"), L("误报", "誤報", "False alerts")],
    models.map(id => [s[id], x.positives > 0 ? x.scores.all[id].misses : "—",
      x.n > x.positives ? x.scores.all[id].falseAlarms : "—"]));
  const choices = !x.enabled ? "" : table(L("择优次数", "擇優次數", "Selections"),
    [L("合计", "合計", "Total"), s.original, s.held, s.adjusted],
    [[x.enabled, x.choices.original, x.choices.held, x.choices.adjusted]]);
  const w = x.worst;
  const extreme = w.forecast === w.actual ? "" : note(
    `${L("最大误差", "最大誤差", "Largest error")} · ${dateTime(w.t)} HKT · ${s.original} ${fmt(w.forecast)}${unit} · ${L("实测", "實測", "Observed")} ${fmt(w.actual)}${unit}`);
  const exceptions = [
    x.clipped && `${L("超出模型范围", "超出模型範圍", "Out of range")} ${x.clipped}`,
    x.skipped && `${L("未纳入", "未納入", "Excluded")} ${x.skipped}`,
  ].filter(Boolean).join(" · ");
  return `<details class="tw-table-view fa-details" data-key="league" ${open.has("league") ? "open" : ""}>
    <summary>${L("分组明细", "分組明細", "Breakdown")}</summary>
    ${split}${alerts}${choices}${extreme}${note(exceptions)}</details>`;
}

export function pendingPolicy(row, target) {
  if (!row || row.target !== target) return "";
  const key = policyChoice(row);
  if (!["held", "original", "adjusted"].includes(key)) return "";
  const value = (policyValue(row).toFixed(TARGET_VIEW[target].errorDigits) + " " + TARGETS[target].unit).trim();
  const name = labels()[key], stamp = dateTime(row.t) + " HKT";
  return note(`${L("待实测", "待實測", "Pending")} · ${stamp} · ${name} ${value}`);
}

export function leaguePanel(x, open) {
  const title = L("模型对比", "模型對比", "Model comparison");
  const wrapper = html => `<section data-forecast-league class="fl-panel" tabindex="-1" aria-label="${e(title)}">${html}</section>`;
  if (!x) return wrapper(note(L("暂无配对数据", "暫無配對資料", "No matched data")));
  const s = labels(), all = x.scores.all;
  const unit = TARGETS[x.target].unit ? " " + TARGETS[x.target].unit : "";
  const digits = Math.max(TARGET_VIEW[x.target].errorDigits, all.original.mae < 1 ? 3 : 2);
  const fmt = n => Number.isFinite(n) ? n.toFixed(digits) : "—";
  const models = ["original", "held", "adjusted", "policy"].filter(id => all[id])
    .sort((a, b) => all[a].mae - all[b].mae);
  const max = all[models.at(-1)].mae;
  const cells = models.map(id => {
    const score = all[id], share = max > 0 ? 100 * score.mae / max : 0;
    return `<tr><th scope="row">${e(s[id])}</th><td><div><span aria-hidden="true"><i style="width:${share.toFixed(3)}%"></i></span>
      <b>${fmt(score.mae)}</b></div></td><td>${fmt(score.p90)}</td></tr>`;
  }).join("");
  const source = x.mode === "issued" ? L("已发预报", "已發預報", "Issued") : L("近 3 天重算", "近 3 天重算", "3-day replay");
  const mae = L("平均绝对误差", "平均絕對誤差", "Mean absolute error");
  const p90 = L("绝对误差 P90", "絕對誤差 P90", "Absolute error P90");
  return wrapper(`<div class="fl-head"><h3>${title} · ${x.lead / 60} h</h3><span>${source} · n = ${x.n}${e(unit ? " ·" + unit : "")}</span></div>
    <table class="fl-rank" aria-label="${e(title + unit)}"><thead><tr><th scope="col">${s.method}</th>
      <th scope="col" aria-label="${mae}">MAE</th><th scope="col" aria-label="${p90}">P90</th></tr></thead>
      <tbody>${cells}</tbody></table>
    ${drilldown(x, s, models, fmt, unit, open)}`);
}

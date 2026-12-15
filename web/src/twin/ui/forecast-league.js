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

function comparison(x, fmt, unit) {
  if (!x.enabled) return L("动态择优还在积累有效样本。", "動態擇優還在累積有效樣本。", "Adaptive is collecting eligible pairs.");
  if (!x.switched) return L("动态择优在这一批样本中均保留原预报。", "動態擇優在這一批樣本中均保留原預報。",
    "Adaptive kept the original forecast throughout this sample.");
  const { original, held, policy } = x.scores.all;
  const delta = ref => {
    const difference = policy.mae - ref.mae;
    if (!Number(fmt(Math.abs(difference)))) return L("持平", "持平", "unchanged");
    const sign = difference > 0 ? "+" : "−";
    return sign + fmt(Math.abs(difference)) + unit;
  };
  return L(`动态择优的平均绝对误差与原预报相比 ${delta(original)}，与沿用现值相比 ${delta(held)}。`,
    `動態擇優的平均絕對誤差與原預報相比 ${delta(original)}，與沿用現值相比 ${delta(held)}。`,
    `Adaptive MAE vs Forecast ${delta(original)}, vs Last value ${delta(held)}.`);
}

function decision(x) {
  return ({
    "no-gain": L("动态择优未稳定优于两条基线，保留原预报。", "動態擇優未穩定優於兩條基線，保留原預報。",
      "Adaptive did not consistently beat both references. Keep the current forecast."),
    risk: L("动态择优增加了漏报或误报，保留原预报。", "動態擇優增加了漏報或誤報，保留原預報。",
      "Adaptive increased missed or false alerts. Keep the current forecast."),
    collect: L("实发证据不足，暂不替换模型。", "實發證據不足，暫不替換模型。", "Too little issued evidence to switch models."),
    verify: L(`${x.clipped} 对含模型范围外的实测，已计入误差。请先核对测点。`,
      `${x.clipped} 對含模型範圍外的實測，已計入誤差。請先核對測點。`,
      `Out-of-range readings count in ${x.clipped} pairs. Check the sensor first.`),
    replay: L("历史重算仅供筛选，需用已发预报验证。", "歷史重算僅供篩選，需用已發預報驗證。",
      "Check replay results against issued forecasts before switching."),
    review: L("动态择优达到试点复核条件，仍由工程师确认。", "動態擇優達到試點覆核條件，仍由工程師確認。",
      "Adaptive is ready for a pilot review by an engineer."),
  })[x.verdict];
}

function screens(x, unit) {
  if (x.threshold == null) return "";
  const value = x.threshold + unit;
  if (x.positives === 0) return L(`没有实测超过 ${value}，无法判断漏报风险。`,
    `沒有實測超過 ${value}，無法判斷漏報風險。`, `No measurement exceeded ${value}. Miss risk remains unknown.`);
  return L(`${x.positives} 次实测超过 ${value}，其中 ${x.distinctHigh} 个预测时段互不重叠。`,
    `${x.positives} 次實測超過 ${value}，其中 ${x.distinctHigh} 個預測時段互不重疊。`,
    `${x.positives} readings above ${value}, including ${x.distinctHigh} non-overlapping windows.`);
}

const table = (title, cols, rows) =>
  `<table class="fl-grid"><caption>${e(title)}</caption><thead><tr>${cols.map(s => `<th scope="col">${e(s)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(([name, ...cells]) => `<tr><th scope="row">${e(name)}</th>${cells.map(s => `<td>${e(s)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;

function drilldown(x, s, models, fmt, unit, open) {
  const groups = ["work", "occupied", "rising", "spaced"];
  const split = table(L("平均绝对误差", "平均絕對誤差", "Mean absolute error") + unit,
    [s.method, ...groups.map(key => s[key] + " · " + x.scores[key].n)],
    models.map(id => [s[id], ...groups.map(key => fmt(x.scores[key][id].mae))]));
  const alerts = x.threshold == null ? "" : table(
    L("逐点筛查", "逐點篩查", "Per-reading screen") + " > " + x.threshold + unit,
    [s.method, L("漏报", "漏報", "Misses"), L("误报", "誤報", "False alerts")],
    models.map(id => [s[id], x.positives > 0 ? x.scores.all[id].misses : "—",
      x.n > x.positives ? x.scores.all[id].falseAlarms : "—"]));
  const describe = L("上升按目标实测高于起点事后划分。无重叠组从首个配对起按完整预测时距抽取。各组会重叠，缺工位记录时不推断有无人。",
    "上升按目標實測高於起點事後劃分。無重疊組從首個配對起按完整預測時距抽取。各組會重疊，缺工位記錄時不推斷有無人。",
    "Rising means the outcome exceeded the starting value. Disjoint keeps the earliest non-overlapping horizons. Groups overlap. Missing seat data stays unknown.");
  const method = L(
    "只参考此前 48 小时已收到的同类时段结果。按预测步长分组，至少 8 对、跨 3 组。择优需平均绝对误差至少降低 5%，胜出组多于落后组，且漏报和误报都不增加。若原预报越线，择优也须越线。",
    "只參考此前 48 小時已收到的同類時段結果。按預測步長分組，至少 8 對、跨 3 組。擇優需平均絕對誤差至少降低 5%，勝出組多於落後組，且漏報和誤報都不增加。若原預報越線，擇優也須越線。",
    "Adaptive uses at least 8 previously received pairs from similar hours in the prior 48 h, across 3 horizon blocks. Switching requires 5% lower MAE, more block wins than losses and no extra missed or false alerts. It preserves forecast alerts.");
  const counts = L(`滚动校正可用 ${x.candidates} 次。动态择优可用 ${x.enabled} 次，其中 ${x.choices.held} 次沿用现值，${x.choices.adjusted} 次选校正。不可用时均按原预报计分。`,
    `滾動校正可用 ${x.candidates} 次。動態擇優可用 ${x.enabled} 次，其中 ${x.choices.held} 次沿用現值，${x.choices.adjusted} 次選校正。不可用時均按原預報計分。`,
    `Adjustments available for ${x.candidates} targets. Adaptive eligible for ${x.enabled}, selecting last value ${x.choices.held} times and adjusted ${x.choices.adjusted} times. Both revert to Forecast when unavailable.`);
  const skipped = x.skipped ? L(`另有 ${x.skipped} 对未记录本版择优结果，未参与此表。`, `另有 ${x.skipped} 對未記錄本版擇優結果，未參與此表。`,
    `${x.skipped} other pairs lacked this policy version and were excluded.`) : "";
  const w = x.worst, stamp = dateTime(w.t) + " HKT";
  const extreme = w.forecast === w.actual ? "" : L(
    `原预报误差最大的一次在 ${stamp}，预报 ${fmt(w.forecast)}，实测 ${fmt(w.actual)}${unit}。`,
    `原預報誤差最大的一次在 ${stamp}，預報 ${fmt(w.forecast)}，實測 ${fmt(w.actual)}${unit}。`,
    `Largest forecast error at ${stamp}. Predicted ${fmt(w.forecast)}, observed ${fmt(w.actual)}${unit}.`);
  const quota = x.mode !== "issued" ? "" : L(
    `试点复核进度 · 香港日 ${x.days}/5，配对 ${x.n}/72，工作时段 ${x.scores.work.n}/24，有占用 ${x.scores.occupied.n}/24。还需检查覆盖率、分组误差和越线表现。`,
    `試點覆核進度 · 香港日 ${x.days}/5，配對 ${x.n}/72，工作時段 ${x.scores.work.n}/24，有佔用 ${x.scores.occupied.n}/24。還需檢查覆蓋率、分組誤差和越線表現。`,
    `Pilot checks · HKT days ${x.days}/5, pairs ${x.n}/72, work ${x.scores.work.n}/24, occupied ${x.scores.occupied.n}/24. Coverage, group errors and alerts also matter.`);
  return `<details class="tw-table-view fa-details" data-key="league" ${open.has("league") ? "open" : ""}>
    <summary>${L("查看分组误差与择优依据", "檢視分組誤差與擇優依據", "Compare groups and selection rules")}</summary>
    ${note(dateTime(x.start) + " – " + dateTime(x.end) + " HKT") + note(extreme) + split + note(describe) + alerts +
      note(counts) + note(skipped) + note(method) + note(quota)}</details>`;
}

export function pendingPolicy(row, target) {
  if (!row || row.target !== target) return "";
  const key = policyChoice(row);
  if (!["held", "original", "adjusted"].includes(key)) return "";
  const value = (policyValue(row).toFixed(TARGET_VIEW[target].errorDigits) + " " + TARGETS[target].unit).trim();
  const name = labels()[key], stamp = dateTime(row.t) + " HKT";
  return note(L(`已冻结的择优对照 · ${stamp} 选用${name} ${value}，等待实测。`,
    `已凍結的擇優對照 · ${stamp} 選用${name} ${value}，等待實測。`,
    `Frozen candidate for ${stamp} · ${name} ${value}. Awaiting measurement.`));
}

export function leaguePanel(x, open) {
  const title = L("模型对比", "模型對比", "Model comparison");
  const wrapper = html => `<section data-forecast-league class="fl-panel" tabindex="-1" aria-label="${e(title)}">${html}</section>`;
  if (!x) return wrapper(note(L("等待同一时距的可比预报与实测。", "等待同一時距的可比預報與實測。",
    "Waiting for matching forecasts and measurements at this horizon.")));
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
  const pairs = L(`${x.n} 对共同样本`, `${x.n} 對共同樣本`, `${x.n} matched targets`);
  const source = x.mode === "issued" ? L("已发预报", "已發預報", "Issued") : L("近 3 天重算", "近 3 天重算", "3-day replay");
  const caption = L("绝对误差越小越好。P90 表示第 90 百分位。", "絕對誤差越小越好。P90 表示第 90 百分位。", "Lower absolute errors are better. P90 is the 90th percentile.");
  return wrapper(`<div class="fl-head"><h3>${title} · ${x.lead / 60} h</h3><span>${source} · ${pairs}</span></div>
    <table class="fl-rank"><caption>${caption}</caption><thead><tr><th scope="col">${s.method}${e(unit ? " ·" + unit : "")}</th>
      <th scope="col">${L("平均绝对误差", "平均絕對誤差", "Mean absolute error")}</th><th scope="col">P90</th></tr></thead>
      <tbody>${cells}</tbody></table>
    ${note(comparison(x, fmt, unit))}
    ${note([decision(x), screens(x, unit)].filter(Boolean).join(" "))}
    ${drilldown(x, s, models, fmt, unit, open)}`);
}

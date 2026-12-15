// Evidence for the existing accuracy card. Replay, rolling backtest and this
// browser's prospective evaluations have deliberately separate panels.
import { SLOT_MS, TARGETS, inWorkHours, outsideModel } from "../../../../scripts/forecast/grid.mjs";
import { explainRecentChanges } from "./forecast-errors.js";
import { auditScores, shadowReplay } from "../../../../scripts/forecast/shadow.mjs";
import { policyChoice, policyValue, replayLeague, scoreLeague } from "../../../../scripts/forecast/forecast-league.mjs";
import { leaguePanel, pendingPolicy } from "./forecast-league.js";
import { partitionForecasts } from "../data/forecast-records.js";
import { TARGET_VIEW } from "../data/forecast-view.js";
import { t, pick, dateTime } from "../i18n.js";
import { escapeHtml as e } from "./dom.js";

if (import.meta.env?.MODE) void import("../styles/forecast-audit.css");

const L = (zh, traditional, en) => pick({ zh, "zh-Hant": traditional, en });
const finite = Number.isFinite;
const format = (value, digits = 1) => finite(value) ? value.toFixed(digits) : "—";
const share = value => finite(value) ? Math.round(value * 100) + "%" : "—";
const unit = (text, symbol) => symbol ? text + " (" + symbol + ")" : text;
const note = text => `<p class="tw-caption fa-note">${e(text)}</p>`;
const label = () => ({
  all: L("全部", "全部", "All"), work: L("工作时段", "工作時段", "Work hours"),
  off: L("其他时段", "其他時段", "Off hours"), occupied: L("工位有占用", "工位有佔用", "Occupied seats"),
  empty: L("工位全空", "工位全空", "All seats empty"), samples: L("样本", "樣本", "Pairs"),
  group: L("分组", "分組", "Group"), baseline: L("沿用现值", "沿用現值", "Last value"),
  original: L("原预报", "原預報", "Forecast"), challenger: L("校正候选", "校正候選", "Adjusted"),
  mae: L("平均绝对误差", "平均絕對誤差", "Mean absolute error"),
  workHours: L("模型工作时段按香港时间周一至周五 08:30–19:00 划分，扣除模型日历中的假日。",
    "模型工作時段按香港時間週一至週五 08:30–19:00 劃分，扣除模型日曆中的假日。",
    "Work hours follow the model calendar, Mon–Fri 08:30–19:00 HKT excluding listed holidays."),
});
const details = (key, open, heading, body) =>
  `<details class="tw-table-view fa-details" data-key="${key}" ${open.has(key) ? "open" : ""}><summary>${e(heading)}</summary>${body}</details>`;
const table = (title, columns, rows) =>
  `<table class="fa-table"><caption>${e(title)}</caption><thead><tr>${columns.map(c => `<th scope="col">${e(c)}</th>`).join("")}</tr></thead>
  <tbody>${rows.map(([title, ...cells]) => `<tr><th scope="row">${e(title)}</th>${cells.map(c => `<td>${e(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
const strip = items => `<dl class="fa-strip">${items.map(([name, value]) =>
  `<div><dt>${e(name)}</dt><dd>${e(value)}</dd></div>`).join("")}</dl>`;

export function auditSelector(selected) {
  const choices = [
    ["replay", L("历史重算", "歷史重算", "Replay")],
    ["issued", L("已发预报", "已發預報", "Issued")],
    ["trained", L("滚动回测", "滾動回測", "Backtest")],
  ];
  return `<div class="tw-seg fa-chooser" role="group" aria-label="${L("验证数据来源", "驗證數據來源", "Verification source")}">
    ${choices.map(([k, text]) => `<button type="button" data-proof="${k}" aria-pressed="${k === selected}">${e(text)}</button>`).join("")}</div>`;
}

// The model clamps every output (including persistence). Keep the actual
// measurement untouched, so a fall back to its ceiling cannot look like recovery.
export function boundsNotice(target, entry, live = false) {
  const spec = TARGETS[target], reading = entry.now?.value;
  if (!spec || !finite(reading) || !outsideModel(target, reading)) return "";
  const origin = reading + (spec.unit ? " " + spec.unit : "");
  const bounds = spec.min + "–" + spec.max + (spec.unit ? " " + spec.unit : "");
  const message = L(
    `起点 ${origin} 已超出模型输出范围 ${bounds}。图中仅保留实测，原始预报可在表格中核对。`,
    `起點 ${origin} 已超出模型輸出範圍 ${bounds}。圖中僅保留實測，原始預報可在表格中核對。`,
    `The starting value of ${origin} is outside the output range of ${bounds}. Only measurements are plotted. The table retains the original forecast.`);
  const pm = target === "pm25" ? L("限幅可能造成回落假象，请核对 AM308-01 的读数和单位。", "限幅可能造成回落假象，請核對 AM308-01 的讀數和單位。",
    " Clipping can suggest a false decline. Verify the AM308-01 reading and unit.") : "";
  const inspect = pm && live ? `<button type="button" class="tw-button tw-button-small" data-forecast-inspect>${L("核查测点", "核查測點", "Inspect sensor")}</button>` : "";
  return `<div class="fa-warning" role="note"><span>${e(message + pm)}</span>${inspect}</div>`;
}

export function backtestPanel(row, target, dataFrom, dataTo) {
  const score = row?.backtest;
  if (!score || !finite(score.mae) || score.samples === 0) return note(L("此提前量暂无回测结果。", "此提前量暫無回測結果。", "No backtest at this lead."));
  const s = label(), digits = TARGET_VIEW[target].errorDigits, u = TARGETS[target].unit;
  const rates = [[s.all, score.mae], [s.work, score.maeWork], [s.off, score.maeOff]];
  const top = Math.max(0, ...rates.map(([, value]) => finite(value) ? value : 0));
  const baseline = format(score.persistenceMae, digits);
  const holding = share(score.held80);
  const dates = dataFrom && dataTo ? L("建模数据 ", "建模數據 ", "Model data ") + dataFrom + " – " + dataTo + " · " : "";
  const info = L("各轮用更早时段拟合。回测使用历史天气，也用于选择模型。请在「已发预报」复核实际表现。",
    "各輪用更早時段擬合。回測使用歷史天氣，亦用於選擇模型。請在「已發預報」覆核實際表現。",
    "Each fold fits earlier data. The backtest uses historical weather and informs model selection. Check Issued for prospective results.");
  return `<div class="fa-proof">
    <p class="fa-measure">${e(unit(s.mae, u))}</p>
    <dl class="fa-bars">${rates.map(([name, value]) => `<div><dt>${e(name)}</dt><dd>
      <i aria-hidden="true"><span style="width:${finite(value) && top > 0 ? Math.max(0, 100 * value / top) : 0}%"></span></i>
      <strong>${format(value, digits)}</strong></dd></div>`).join("")}</dl>
    ${strip([[L("沿用现值（限幅）", "沿用現值（限幅）", "Last value (clipped)"), baseline + (u && baseline !== "—" ? " " + u : "")], [t("accColHeld"), holding], [t("accColChosen"), row.level ? t("fcLevel_" + row.level) : "—"]])}
    ${note(dates + info + " " + s.workHours)}
  </div>`;
}

function candidatePanel(scores, target, open, replay) {
  const s = label();
  const all = scores.all.shadow;
  const title = replay ? L("近 3 天滚动校正", "近 3 天滾動校正", "3-day adjustment test") :
    L("已发预报的校正对照", "已發預報的校正對照", "Issued forecasts vs adjustments");
  const count = L(`${all.n} 对共同样本`, `${all.n} 對共同樣本`, `${all.n} common ${all.n === 1 ? "pair" : "pairs"}`);
  const method = L("校正只参考预报前 48 小时内已知的同类时段误差。有效样本少于 8 对、输入质量差或起点超出模型范围时跳过。",
    "校正只參考預報前 48 小時內已知的同類時段誤差。有效樣本少於 8 對、輸入品質差或起點超出模型範圍時跳過。",
    "Adjustments require 8 earlier pairs in similar hours from the prior 48 hours, usable inputs and an in-range starting value.");
  const caution = replay ? L("重算使用现模型和历史天气，实际表现请核对已发预报。", "重算使用現模型和歷史天氣，實際表現請核對已發預報。",
    "Replay tests the method using historical weather. Use Issued for prospective results.") : L("校正仅供比对，不更改设备控制。", "校正僅供比對，不更改設備控制。", "Adjustments never change equipment controls.");
  if (!all.n) return details("challenger", open, title + " · " + L("待积累", "待累積", "Collecting"), note(method + " " + caution));
  const digits = TARGET_VIEW[target].errorDigits;
  const seatGroups = !replay || scores.occupied.samples + scores.empty.samples > 0;
  const groups = seatGroups ? ["all", "work", "off", "occupied", "empty"] : ["all", "work", "off"];
  const rows = groups.map(k => {
    const x = scores[k].shadow;
    return [s[k], x.n, ...[x.held, x.original, x.candidate].map(v => format(v.mae, digits))];
  });
  const smallest = Math.min(all.held.mae, all.original.mae, all.candidate.mae);
  const winners = [[s.baseline, all.held], [s.original, all.original], [s.challenger, all.candidate]]
    .filter(([, v]) => format(v.mae, digits) === format(smallest, digits));
  const comparison = winners.length !== 1 ? "" : note(L(
    `在共同样本中，误差最小的是「${winners[0][0]}」。`,
    `在共同樣本中，誤差最小的是「${winners[0][0]}」。`,
    `Lowest error on the common sample was from ${winners[0][0].toLowerCase()}.`));
  const unclassified = all.n - scores.occupied.shadow.n - scores.empty.shadow.n;
  const seatNote = !replay ? "" : note(seatGroups ? L(
    `按目标时刻的工位上报分组。另有 ${unclassified} 对占用未知，仍计入总误差。`,
    `按目標時刻的工位上報分組。另有 ${unclassified} 對佔用未知，仍計入總誤差。`,
    `Seat groups use reports up to target time. The total includes ${unclassified} ${unclassified === 1 ? "pair" : "pairs"} without seat evidence.`) :
    L("重算未提供可核对的工位状态，工作时段不能代表现场有人。", "重算未提供可核對的工位狀態，工作時段不能代表現場有人。",
      "No verifiable seat states in this replay. Scheduled hours do not establish occupancy."));
  const explanation = replay ? "" : ({
    insufficient: L("实发证据仍不足。", "實發證據仍不足。", "More issued evidence is needed."),
    "no-gain": L("未稳定优于两条基线。", "未穩定優於兩條基線。", "No consistent gain over both references."),
    "more-errors": L("漏报或误报增多，保留原方案。", "漏報或誤報增多，保留原方案。", "More missed or false alerts. Keep the original."),
    review: L("已满足试点比较条件，可人工复核。", "已滿足試點比較條件，可人工複核。", "Ready for manual review."),
  })[scores.verdict];
  const events = scores.threshold == null ? "" : note(L(
    `按 ${scores.threshold} ${TARGETS[target].unit} 逐点筛查，${all.positives} 个点越线。原预报与候选分别漏报 ${all.original.misses} 和 ${all.candidate.misses} 次，误报 ${all.original.falseAlarms} 和 ${all.candidate.falseAlarms} 次。`,
    `按 ${scores.threshold} ${TARGETS[target].unit} 逐點篩查，${all.positives} 個點越線。原預報與候選分別漏報 ${all.original.misses} 和 ${all.candidate.misses} 次，誤報 ${all.original.falseAlarms} 和 ${all.candidate.falseAlarms} 次。`,
    `${all.positives} ${all.positives === 1 ? "reading" : "readings"} above ${scores.threshold} ${TARGETS[target].unit}. Original vs adjusted misses ${all.original.misses} vs ${all.candidate.misses}, false alerts ${all.original.falseAlarms} vs ${all.candidate.falseAlarms}.`));
  return details("challenger", open, title + " · " + count,
    table(unit(s.mae, TARGETS[target].unit), [s.group, s.samples, s.baseline, s.original, s.challenger], rows) +
    comparison + events + seatNote + note((explanation + " " + caution).trim()) + note(method + " " + s.workHours));
}

const replayCache = new WeakMap();
export function replayPanel(entry, target, lead, asOf, points, open) {
  const key = [target, lead, asOf].join("/");
  let snapshot = replayCache.get(entry);
  if (snapshot?.key !== key) {
    const rows = shadowReplay(points, target, lead, asOf);
    const league = scoreLeague(replayLeague(rows), target, lead, "replay");
    replayCache.set(entry, snapshot = { key, scores: auditScores(rows, target), league });
  }
  return `<div class="fa-proof">${leaguePanel(snapshot.league, open)}${candidatePanel(snapshot.scores, target, open, true)}</div>`;
}

function progressLabel(reason) {
  return ({
    demo: L("演示数据不存档。", "示範數據不存檔。", "Demo data is never stored."),
    registering: L("等待本页收到可核验的预报。", "等待本頁收到可核驗的預報。", "Waiting for a verifiable forecast."),
    loading: L("正在读取本地预报…", "正在讀取本機預報…", "Reading local forecasts…"),
    unavailable: L("本地预报暂时无法读取。", "本機預報暫時無法讀取。", "Local history is unavailable."),
    unsupported: L("预报来源或模型版本不明，无法归档。", "預報來源或模型版本不明，無法歸檔。", "Missing forecast source or model version."),
    stale: L("最新预报已过期，未写入。", "最新預報已過期，未寫入。", "Latest forecast too old to record."),
    clock: L("预报时间超前，请检查本机时钟。", "預報時間超前，請檢查本機時鐘。", "Forecast dated in the future. Check your clock."),
    missing: L("本次缺少可对应的起点或预报值。", "本次缺少可對應的起點或預報值。", "No matching origin or forecast in this update."),
    late: L("这次收到时目标窗口已经开始，不补记预报。", "這次收到時目標視窗已經開始，不補記預報。", "The target interval had started. This receipt was skipped."),
  })[reason] ?? "";
}

function statusByRow(groups) {
  return new Map(Object.entries(groups).flatMap(([name, rows]) => rows.map(r => [r, name])));
}

// Missing forecasts and missed measurements are different. An empty slot
// between two receipts says nothing about what the service actually issued.
function gapsNote(rows) {
  let count = 0, last;
  for (let i = 1; i < rows.length; i++) {
    const start = rows[i - 1].t + SLOT_MS, end = rows[i].t - SLOT_MS;
    if (start > end) continue;
    last = dateTime(start) + (end !== start ? " – " + dateTime(end) : "") + " HKT";
    count += (end - start) / SLOT_MS + 1;
  }
  if (!last) return "";
  return note(L(
    `首末记录间有 ${count} 个 10 分钟时点未存预报。最近缺口 ${last}。关闭页面期间无法补存。`,
    `首末記錄間有 ${count} 個 10 分鐘時點未存預報。最近缺口 ${last}。關閉頁面期間無法補存。`,
    `${count} ten-minute ${count === 1 ? "slot" : "slots"} without a recorded forecast. Latest gap ${last}. Forecasts missed while closed cannot be recovered.`));
}

// A stable, machine-readable export. Never include the bridge address, the
// storage key, seat identifiers or user data. Timestamps retain millisecond UTC.
export function issuedCsv(log, now) {
  const iso = ms => finite(ms) ? new Date(ms).toISOString() : null;
  const clean = value => typeof value === "string" && /^[a-z][a-z0-9-]*$/.test(value) ? value : null;
  const parts = partitionForecasts(log.rows || [], now);
  const status = statusByRow(parts);
  const header = ["metric", "unit", "trained_utc", "issued_utc", "received_utc", "origin_utc", "target_utc",
    "nominal_min", "issued_to_target_min", "received_to_target_min", "level", "quality",
    "hold_last", "forecast", "low80", "high80", "status", "actual", "outcome_issued_utc", "outcome_seen_utc",
    "work_hours_hkt", "occupied_seat", "shadow_version", "shadow_prediction", "prior_pairs", "model_weight", "last_prior_utc",
    "origin_outside_model", "inside80", "policy_version", "policy_choice", "policy_prediction", "policy_prior_pairs", "policy_last_prior_utc"];
  const rows = (log.rows || []).filter(r => status.has(r)).map(r => {
    const remaining = from => Number(((r.t - from) / 60000).toFixed(3));
    const matched = status.get(r) === "paired";
    const band = finite(r.low) && finite(r.high) && r.low <= r.predicted && r.predicted <= r.high;
    const choice = policyChoice(r);
    const output = [clean(r.target), TARGETS[r.target]?.unit, iso(r.model), iso(r.issued), iso(r.received), iso(r.origin), iso(r.t),
      r.lead, remaining(r.issued), remaining(r.received), clean(r.level), clean(r.grade),
      r.base, r.predicted, r.low, r.high, status.get(r), matched ? r.actual : null,
      matched ? iso(r.outcomeIssued) : null, matched ? iso(r.observed) : null,
      Number(inWorkHours(r.t)), !matched || r.occupied == null ? null : Number(r.occupied),
      r.shadow?.version, r.shadow?.value, r.shadow?.n, r.shadow?.weight, iso(r.shadow?.latest),
      Number(outsideModel(r.target, r.base)), matched && band ? Number(r.low <= r.actual && r.actual <= r.high) : null,
      choice ? r.policyVersion : null, choice, policyValue(r), choice ? r.policyN : null, choice ? iso(r.policyLast) : null];
    return output.map(v => typeof v === "string" && /^[=+@-]/.test(v.trim()) ? "'" + v : v);
  });
  return { filename: `ZB202-issued-${log.target}-${log.lead}m-${iso(now).slice(0,10)}.csv`, header, rows };
}

// The log is immutable until the next capture. Avoid re-scoring a month of
// evidence on each chart resize or unrelated telemetry update.
const issuedCache = new WeakMap();
function issuedScores(rows, target, lead, paired) {
  const prior = issuedCache.get(rows);
  if (prior && prior.target === target && prior.lead === lead && prior.n === paired.length &&
      prior.first === paired[0] && prior.last === paired.at(-1)) return prior;
  const snapshot = { target, lead, n: paired.length, first: paired[0], last: paired.at(-1),
    scores: auditScores(paired, target), league: scoreLeague(paired, target, lead, "issued") };
  issuedCache.set(rows, snapshot);
  return snapshot;
}

// Keep this trend separate from the rolling replay. Only compare the same
// scored windows, including out-of-range measurements. Retain the real time
// axis and gaps even when this browser was closed or a sensor went missing.
export function issuedTrend(paired, target) {
  const valid = paired.filter(p => p.target === target && Number.isSafeInteger(p.t) &&
    [p.actual,p.predicted,p.base].every(finite)).sort((a,b)=>a.t-b.t);
  if (valid.length < 2) return null;
  const stop = valid.at(-1).t;
  const range = valid.filter(r=>r.t>stop-12*3600000);
  if (range.length<2 || range[0].t===stop) return null;
  const points = key => range.map(r=>({t:r.t,v:r[key]}));
  const s=label();
  return {
    start:range[0].t,stop,count:range.length,
    label:L("已发预报与实测", "已發預報與實測", "Issued and observed"),
    series:[
      {label:s.baseline,key:"--series-3",points:points("base"),dashed:true},
      {label:s.original,key:"--series-1",points:points("predicted")},
      {label:L("实测","實測","Observed"),key:"--text",points:points("actual")},
    ].map(item=>({...item,gapMs:SLOT_MS,digits:TARGET_VIEW[target].errorDigits})),
  };
}

export function issuedPanel(log, target, now, open, trend = null) {
  if (log.status !== "ready") return note(progressLabel(log.status));
  const s = label(), u = TARGETS[target].unit, digits = TARGET_VIEW[target].errorDigits;
  const groups = partitionForecasts(log.rows, now);
  const { paired, pending, missed, waiting } = groups;
  const state = statusByRow(groups);
  const rows = [...paired, ...missed, ...waiting, ...pending].sort((a, b) => a.t - b.t);
  const recent = paired.at(-1) || pending[0] || waiting.at(-1) || missed.at(-1);
  const { scores, league } = issuedScores(log.rows, target, log.lead, paired);
  const changes = explainRecentChanges(paired);
  const store = log.persistent ? L("此浏览器 · 近 28 天", "此瀏覽器 · 近 28 天", "This browser · last 28 days") :
    L("本页临时记录 · 刷新后丢失", "本頁臨時記錄 · 重新整理後會遺失", "Temporary log · lost on reload");
  const version = L("模型训练于", "模型訓練於", "Model trained") + " " +
    new Date(log.model + 8 * 3600000).toISOString().slice(0, 19).replace("T", " ") + " HKT";
  const status = [
    [L("已配对", "已配對", "Matched"), paired.length],
    [L("未到期", "未到期", "Future"), pending.length],
    [L("待补录", "待補錄", "Awaiting"), waiting.length],
    [L("缺实测", "缺實測", "No reading"), missed.length],
  ];
  const states = { paired: status[0][0], pending: status[1][0], waiting: status[2][0], missed: status[3][0] };
  const soon = pending.length ? " · " + L("下次核对", "下次核對", "Next check") + " " + dateTime(pending[0].t) + " HKT" : "";
  const collect = log.persistent ? L("只记录页面打开时收到的预报。重开后可用同源、同版本最近 12 小时的实测补评。",
    "只記錄頁面開啟時收到的預報。重開後可用同源、同版本最近 12 小時的實測補評。",
    "Only forecasts received while open are recorded. Revisiting can match the last 12 hours of readings from this source and model.") :
    L("请保持页面打开，等待后续实测配对。", "請保持頁面開啟，等待後續實測配對。", "Keep the page open to match later observations.");
  const seat = L(`工位占用未知 ${scores.unknown} 对。按目标时刻最近 6 小时的工位上报判断，有占用至少需 8 个工位上报，全空需 10 个。`,
    `工位佔用未知 ${scores.unknown} 對。按目標時刻最近 6 小時的工位上報判斷，有佔用至少需 8 個工位上報，全空需 10 個。`,
    `Seat status unknown for ${scores.unknown} ${scores.unknown === 1 ? "pair" : "pairs"}. Occupancy needs reports from at least 8 seats in the 6 hours to target time. Empty requires all 10.`);
  const grouped = ["all", "work", "off", "occupied", "empty"].map(k => {
    const a = scores[k];
    const base = a.bandSamples < a.samples ? " (n=" + a.bandSamples + ")" : "";
    return [s[k], a.samples, format(a.persistenceMae, digits), format(a.mae, digits), share(a.held80) + base];
  });
  const outside = paired.filter(r => outsideModel(target, r.base)).length;
  const warning = !outside ? "" : note(L(
    `已配对预报中有 ${outside} 条起点超出模型输出范围。误差仍计入，限幅后的变化不能说明环境改善。`,
    `已配對預報中有 ${outside} 條起點超出模型輸出範圍。誤差仍計入，限幅後的變化不能說明環境改善。`,
    `${outside} matched ${outside === 1 ? "forecast started" : "forecasts started"} outside the output range. Errors still count. Clipping can mimic improvement.`));
  const due = L("目标时刻", "目標時刻", "Target");
  const observed = L("实测", "實測", "Measured");
  const checked = L("本次对照", "本次對照", "Latest pair");
  const next = L("待核验", "待核驗", "Unverified");
  const published = L("发出", "發出", "Issued");
  const first = L("尚无配对实测，暂不计算误差。", "尚無配對實測，暫不計算誤差。", "No matched observations yet. Errors are pending.");
  const observedValue = row => state.get(row) === "paired" ? format(row.actual, digits) : "—";
  const before = key => format((recent.t - recent[key]) / 60000);
  const leadTime = recent ? note(L(
    `发出时距目标 ${before("issued")} 分钟，收到时还剩 ${before("received")} 分钟。`,
    `發出時距目標 ${before("issued")} 分鐘，收到時還剩 ${before("received")} 分鐘。`,
    `Issued ${before("issued")} min and received ${before("received")} min before target time.`)) : "";
  const observation = recent ? table(unit((paired.length ? checked : next) + " · " + dateTime(recent.t) + " HKT", u),
    [published, s.baseline, s.original, observed], [[dateTime(recent.issued), format(recent.base, digits), format(recent.predicted, digits), observedValue(recent)]]) + leadTime : "";
  const machine = note(store + " · " + version);
  const recentTable = table(unit(L("最近 12 条", "最近 12 條", "Latest 12") + " · HKT", u),
    [due, s.original, observed, L("状态", "狀態", "State")],
    rows.slice(-12).reverse().map(r => [dateTime(r.t), format(r.predicted, digits), observedValue(r), states[state.get(r)]]));
  return `<div class="fa-proof">
    ${note(store + soon)}
    ${strip(status)}
    ${log.excluded ? note(progressLabel(log.excluded)) : ""}
    ${observation}
    ${pendingPolicy(pending[0], target)}
    ${trend ? note(trend.label + " · " + dateTime(trend.start) + " – " + dateTime(trend.stop) +
      " HKT · n = " + trend.count) + '<div data-part="issued-legend"></div><div class="tw-chart" style="height:180px" data-part="issued-chart"></div>' : ""}
    ${paired.length ? leaguePanel(league, open) : ""}
    ${paired.length ? table(unit(s.mae, u), [s.group, s.samples, s.baseline, s.original, L("80% 覆盖", "80% 覆蓋", "80% held")], grouped) :
      note(first)}
    ${warning}
    ${changes ? '<p class="tw-caption fa-note fa-recent">' + e(changes) + '</p>' : ""}
    ${note(collect)}
    ${paired.length ? candidatePanel(scores, target, open, false) : ""}
    ${details("issued-log", open, L("核对预报记录", "核對預報記錄", "Check forecast records"),
      machine + gapsNote(rows) + note(s.workHours + " " + seat) + (rows.length ? recentTable +
        `<button type="button" class="tw-button tw-button-small" data-evidence-csv>${L("导出记录 CSV", "匯出記錄 CSV", "Export records CSV")}</button>` : ""))}
  </div>`;
}

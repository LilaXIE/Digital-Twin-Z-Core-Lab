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
  workHours: L("周一至周五 08:30–19:00 HKT，模型假日除外。",
    "週一至週五 08:30–19:00 HKT，模型假日除外。",
    "Mon–Fri 08:30–19:00 HKT, excluding model holidays."),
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
    `起点 ${origin} 超出模型范围 ${bounds}。图示实测，原预报见表。`,
    `起點 ${origin} 超出模型範圍 ${bounds}。圖示實測，原預報見表。`,
    `The starting value ${origin} is outside ${bounds}. Chart shows readings. Forecast in table.`);
  const pm = target === "pm25" ? L("核对 AM308-01 读数与单位。", "核對 AM308-01 讀數與單位。",
    " Check AM308-01 readings and units.") : "";
  const inspect = pm && live ? `<button type="button" class="tw-button tw-button-small" data-forecast-inspect>${L("核查测点", "核查測點", "Inspect sensor")}</button>` : "";
  return `<div class="fa-warning" role="note"><span>${e(message + pm)}</span>${inspect}</div>`;
}

export function backtestPanel(row, target, dataFrom, dataTo) {
  const score = row?.backtest;
  if (!score || !finite(score.mae) || score.samples === 0) return note(L("暂无回测数据", "暫無回測數據", "No backtest data"));
  const s = label(), digits = TARGET_VIEW[target].errorDigits, u = TARGETS[target].unit;
  const rates = [[s.all, score.mae], [s.work, score.maeWork], [s.off, score.maeOff]];
  const top = Math.max(0, ...rates.map(([, value]) => finite(value) ? value : 0));
  const baseline = format(score.persistenceMae, digits);
  const holding = share(score.held80);
  const dates = dataFrom && dataTo ? L("建模数据 ", "建模數據 ", "Model data ") + dataFrom + " – " + dataTo + " · " : "";
  const info = L("按时间滚动拟合，使用历史天气选模。",
    "按時間滾動擬合，使用歷史天氣選模。",
    "Rolling model selection with historical weather.");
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
  const method = L("前 48 小时同类时段至少 8 对有效样本，起点须在模型范围内。",
    "前 48 小時同類時段至少 8 對有效樣本，起點須在模型範圍內。",
    "Requires 8 valid pairs in similar hours over the past 48 h and an in-range start.");
  const source = replay ? L("重算采用历史天气。", "重算採用歷史天氣。",
    "Replay uses historical weather.") : L("校正对照 · 只读", "校正對照 · 唯讀", "Read-only comparison");
  if (!all.n) return details("challenger", open, title + " · " + L("待积累", "待累積", "Collecting"), note(method + " " + source));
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
    `最低误差 · ${winners[0][0]}`,
    `最低誤差 · ${winners[0][0]}`,
    `Lowest error · ${winners[0][0]}`));
  const unclassified = all.n - scores.occupied.shadow.n - scores.empty.shadow.n;
  const seatNote = !replay ? "" : note(seatGroups ? L(
    `总计含 ${unclassified} 对占用未知样本。`,
    `總計含 ${unclassified} 對佔用未知樣本。`,
    `Total includes ${unclassified} ${unclassified === 1 ? "pair" : "pairs"} with unknown occupancy.`) :
    L("缺少工位记录", "缺少工位紀錄",
      "No seat records"));
  const explanation = replay ? "" : ({
    insufficient: L("已发样本不足", "已發樣本不足", "Too few issued forecasts"),
    "no-gain": L("未稳定优于两条基线", "未穩定優於兩條基線", "No consistent gain over both baselines"),
    "more-errors": L("漏报或误报增加，保留原方案", "漏報或誤報增加，保留原方案", "More missed or false alerts. Keep original."),
    review: L("可人工复核", "可人工複核", "Ready for review"),
  })[scores.verdict];
  const events = scores.threshold == null ? "" : note(L(
    `超过 ${scores.threshold} ${TARGETS[target].unit} 共 ${all.positives} 次。原预报 / 校正漏报 ${all.original.misses} / ${all.candidate.misses}，误报 ${all.original.falseAlarms} / ${all.candidate.falseAlarms}。`,
    `超過 ${scores.threshold} ${TARGETS[target].unit} 共 ${all.positives} 次。原預報 / 校正漏報 ${all.original.misses} / ${all.candidate.misses}，誤報 ${all.original.falseAlarms} / ${all.candidate.falseAlarms}。`,
    `${all.positives} ${all.positives === 1 ? "reading" : "readings"} above ${scores.threshold} ${TARGETS[target].unit}. Original / adjusted misses ${all.original.misses} / ${all.candidate.misses}, false alerts ${all.original.falseAlarms} / ${all.candidate.falseAlarms}.`));
  return details("challenger", open, title + " · " + count,
    table(unit(s.mae, TARGETS[target].unit), [s.group, s.samples, s.baseline, s.original, s.challenger], rows) +
    comparison + events + seatNote + note([explanation, source].filter(Boolean).join(" · ")) + note(method + " " + s.workHours));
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
    demo: L("演示数据不存档", "示範數據不存檔", "Demo data not saved"),
    registering: L("等待可核验的预报", "等待可核驗的預報", "Waiting for a valid forecast"),
    loading: L("读取本地预报…", "讀取本機預報…", "Loading local forecasts…"),
    unavailable: L("本地记录不可用", "本機紀錄無法使用", "Local history unavailable"),
    unsupported: L("缺少预报来源或模型版本", "缺少預報來源或模型版本", "Missing source or model version"),
    stale: L("预报过期，未存档", "預報過期，未存檔", "Expired forecast skipped"),
    clock: L("预报时间超前，请核对时钟", "預報時間超前，請核對時鐘", "Future forecast timestamp. Check clock."),
    missing: L("缺少起点或预报值", "缺少起點或預報值", "Missing origin or forecast"),
    late: L("目标时段已开始，未存档", "目標時段已開始，未存檔", "Target interval already started. Entry skipped."),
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
    `缺 ${count} 个 10 分钟时点 · 最近缺口 ${last}`,
    `缺 ${count} 個 10 分鐘時點 · 最近缺口 ${last}`,
    `${count} missing 10 min ${count === 1 ? "slot" : "slots"} · Latest gap ${last}`));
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
  const collect = log.persistent ? L("本页开启时记录预报，可补配同源同版本近 12 小时实测。",
    "本頁開啟時記錄預報，可補配同源同版本近 12 小時實測。",
    "While open, this page logs forecasts and matches up to 12 h of readings from the same source and model.") :
    L("保持本页开启以配对实测。", "保持本頁開啟以配對實測。", "Keep open to match readings.");
  const seat = L(`工位状态未知 ${scores.unknown} 对。目标前 6 小时至少 8 个工位上报可判有占用，全空需 10 个。`,
    `工位狀態未知 ${scores.unknown} 對。目標前 6 小時至少 8 個工位上報可判有佔用，全空需 10 個。`,
    `Unknown occupancy · ${scores.unknown} ${scores.unknown === 1 ? "pair" : "pairs"}. Reports in prior 6 h required from ≥8 seats for occupied, all 10 for empty.`);
  const grouped = ["all", "work", "off", "occupied", "empty"].map(k => {
    const a = scores[k];
    const base = a.bandSamples < a.samples ? " (n=" + a.bandSamples + ")" : "";
    return [s[k], a.samples, format(a.persistenceMae, digits), format(a.mae, digits), share(a.held80) + base];
  });
  const outside = paired.filter(r => outsideModel(target, r.base)).length;
  const warning = !outside ? "" : note(L(
    `${outside} 条起点超出模型范围，仍计入误差。`,
    `${outside} 條起點超出模型範圍，仍計入誤差。`,
    `${outside} matched ${outside === 1 ? "forecast started" : "forecasts started"} outside model bounds. Errors included.`));
  const due = L("目标时刻", "目標時刻", "Target");
  const observed = L("实测", "實測", "Measured");
  const checked = L("本次对照", "本次對照", "Latest pair");
  const next = L("待核验", "待核驗", "Unverified");
  const published = L("发出", "發出", "Issued");
  const first = L("尚无配对实测", "尚無配對實測", "No matched observations");
  const observedValue = row => state.get(row) === "paired" ? format(row.actual, digits) : "—";
  const before = key => format((recent.t - recent[key]) / 60000);
  const leadTime = recent ? note(L(
    `发出提前 ${before("issued")} 分钟 · 收到提前 ${before("received")} 分钟`,
    `發出提前 ${before("issued")} 分鐘 · 收到提前 ${before("received")} 分鐘`,
    `Lead time · ${before("issued")} min at issue · ${before("received")} min at receipt`)) : "";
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

// Lazy detail view. Its only outward action is a user-requested local CSV.
// The history and the latest packet have independent timestamps.
import "../styles/sensor-evidence.css";
import { pick, t } from "../i18n.js";
import { escapeHtml as esc, icon } from "./dom.js";
import { binaryText, metricLabel } from "./format.js";
import { downloadCsv } from "./export.js";

const L = (zh, tw, en) => pick({ zh, "zh-Hant": tw, en });
const hk = t => new Date(t + 28800000).toISOString().slice(0, 19).replace("T", " ");
const stamp = t => hk(t).slice(5).replace("-", "/");
const span = (a, b) => {
  const from = stamp(a), to = stamp(b);
  return from + " – " + (from.slice(0,5) === to.slice(0,5) ? to.slice(6) : to);
};
const duration = ms => ms < 60000 || ms % 600 ? (ms / 1000) + " s" : (ms / 60000) + " min";
function sign(value) {
  const rounded = Number(value.toFixed(3));
  return (rounded > 0 ? "+" : "") + rounded;
}
function elapsed(ms) {
  const mins = Math.round(ms / 60000);
  if (mins < 1) return duration(ms);
  return (ms % 60000 ? "≈" : "") + (mins >= 60 ? Math.floor(mins / 60) + " h " : "")
    + (mins % 60 ? (mins % 60) + " min" : "");
}
function line(label, value, target) {
  let content = esc(value);
  if (Number.isFinite(target)) {
    const caption = L("查看窗口", "查看視窗", "Inspect window") + " · " + label + " · " + value + " · " + stamp(target);
    content = `<button type="button" data-evidence-action="locate" data-at="${target}" aria-label="${esc(caption)}">
      <span>${content}</span>${icon("ph-caret-right")}</button>`;
  }
  return `<div><dt>${esc(label)}</dt><dd>${content}</dd></div>`;
}
const note = text => text ? `<p>${esc(text)}</p>` : "";
const row = (label, value) => `<header><b>${esc(label)}</b><span>${esc(value)}</span></header>`;
const reading = (v, metric) => !Number.isFinite(v) ? "—"
  : metric.binary ? binaryText(metric.binary, v) : [v, metric.unit].filter(Boolean).join(" ");
const statusLabel = status => ({
  invalid: L("读数无效", "讀數無效", "Invalid value"),
  undated: L("缺少时间戳", "缺少時間戳", "Missing timestamp"),
  future: L("时间戳超前", "時間戳超前", "Future timestamp"),
  offline: L("最近留存值", "最近留存值", "Last known value"),
  stale: L("较早读数", "較早讀數", "Older reading"),
  missing: L("暂无该字段", "暫無此欄位", "No value for this field"),
  recent: L("最近上报", "最近上報", "Latest report"),
})[status];

function headline({ live, history: h, calibration, reference, raised, reversedNow }) {
  if (live.status !== "recent") return statusLabel(live.status);
  if (calibration?.suspect) return L("校正待复核", "校正待覆核", "Check calibration");
  if (h.pair?.unitMismatch) return L("核对单位", "核對單位", "Check units");
  if (reversedNow) return "PM2.5 > PM10";
  if (h.field?.conflicts || h.pair?.other?.conflicts) return L("同窗冲突", "同窗衝突", "Conflicting values");
  if (h.pair?.reversed) return `PM2.5 > PM10 × ${h.pair.reversed}`;
  if (h.flat) return L("长时同值", "長時同值", "Repeated values");
  if (h.field?.invalid || h.field?.undated || h.pair?.other?.invalid || h.pair?.other?.undated)
    return L("有无效记录", "有無效紀錄", "Invalid records");
  if (h.gaps?.length) return L(`${h.gaps.length} 段间断`, `${h.gaps.length} 段間斷`, `Gaps · ${h.gaps.length}`);
  if (h.pair?.pairs) return `${h.pair.equal}/${h.pair.pairs} ${L("窗口同值", "視窗同值", "matched values")}`;
  if (raised) return L("单点待复核", "單點待覆核", "Check single source");
  if (h.status === "ready" && !h.field.valid) return L("无历史读数", "無歷史讀數", "No history");
  if (reference?.center != null) {
    const n = reference.rows.length;
    return L(`同室 ${n} 点对照`, `同室 ${n} 點對照`, `${n} other probes`);
  }
  return L("查看依据", "查看依據", "Inspect data");
}

function nextStep({ live, calibration, history: h, raised, reversedNow }) {
  if (live.status === "future" || live.status === "undated") return L("核对设备和网关时钟。", "核對裝置和閘道時鐘。", "Check the device and gateway clocks.");
  if (live.status === "invalid" || h.pair?.unitMismatch) return L("核对原始字段、单位和量程。", "核對原始欄位、單位和量程。", "Verify field names, units and range.");
  if (live.status === "offline" || live.status === "missing") return L("先检查连接和字段上报。", "先檢查連線和欄位上報。", "Check connectivity and reporting for this field.");
  if (live.status === "stale" && h.regular) return L("核对该字段的上报周期，再确认最近读数。", "核對此欄位的上報週期，再確認最近讀數。", "Verify the field’s reporting interval and last uplink.");
  if (raised) return L("PM2.5 读数偏高。核对单位，用独立仪器复测。", "PM2.5 讀數偏高。核對單位，用獨立儀器複測。", "PM2.5 is elevated. Check units and compare with another instrument.");
  if (reversedNow || h.pair?.reversed) return L("核对颗粒物字段和单位，用独立仪器复测。", "核對懸浮粒子欄位和單位，用獨立儀器複測。", "Check particle fields and units, then compare with another instrument.");
  if (calibration?.suspect) return L("核对校正量，并与同室其他测点比对。", "核對校正量，並與同室其他測點比對。", "Check the calibration and compare with the other probes.");
  if ([h.field, h.pair?.other].some(channel => channel?.conflicts || channel?.invalid || channel?.undated))
    return L("核对网关时间与字段映射。", "核對閘道時間與欄位對應。", "Check gateway times and field mapping.");
  if (h.status === "ready" && !h.field.valid && h.regular)
    return L("扩大历史时段，检查该字段的上报情况。", "擴大歷史時段，檢查此欄位的上報情況。", "Try a longer range and check this field’s uplinks.");
  if (h.flat) return L("核对仪器分辨率，复测该时段的变化。", "核對儀器解像度，複測該時段的變化。", "Check resolution and look for changes in a repeat measurement.");
  if (h.gaps?.length) return L("比对间断时段的网关记录。", "比對間斷時段的閘道紀錄。", "Review gateway logs for the gap.");
  return "";
}

function calibrationLines(c) {
  if (!c) return "";
  const when = Date.parse(c.calibratedAt);
  const reasons = c.reasons.filter(reason => ["below-outdoor","flatline","deviates"].includes(reason)).map(reason => ({
    "below-outdoor": L("低于室外参考范围", "低於室外參考範圍", "Below the outdoor reference range"),
    flatline: L("读数长时不变", "讀數長時不變", "Unchanged readings"),
    deviates: t("healthDeviates"),
  })[reason]).filter(Boolean);
  return [
    c.raw != null ? line(t("rawReading"), `${c.raw} ppm`) : "",
    c.offset != null ? line(c.raw == null ? L("配置校正量", "設定校正量", "Configured correction") : t("correction"), `${sign(-c.offset)} ppm`) : "",
    Number.isFinite(when) ? line(t("calibratedOn"), hk(when).slice(0,10)) : "",
    c.suspect ? line(L("网关标记的读数", "閘道標記的讀數", "Flagged reading") + (c.checkedAt ? " · " + stamp(c.checkedAt) : ""), [...reasons, t("excludedFromRoom")].join(" · ")) : "",
  ].join("");
}

function comparison(reference, metric, open) {
  if (!reference) return "";
  const { center, delta, rows } = reference;
  if (center == null) return note(L(
    "5 分钟内可对照的其他测点不足 2 个。",
    "5 分鐘內可對照的其他測點不足 2 個。",
    "Fewer than two comparable room probes within 5 min.",
  ));
  const unit = metric.key === "humidity" ? L("百分点", "百分點", "pp") : metric.unit;
  const compared = L(`同室其他 ${rows.length} 点中位数`, `同室其他 ${rows.length} 點中位數`, `Median of ${rows.length} other probes`);
  return `<details data-check="peers" ${open ? "open" : ""}>
    <summary><span>${esc(compared)}</span><b>${esc(reading(Number(center.toFixed(3)), metric))}</b></summary>
    <dl>${rows.map(peer => line(peer.id + " · " + stamp(peer.at), reading(peer.value, metric))).join("")}</dl>
    ${note(L("仅比较本次上报前后 5 分钟内的有效读数，点位不同会造成差异。",
      "只比較本次上報前後 5 分鐘內的有效讀數，位置不同會造成差異。",
      "Valid readings within 5 minutes of this report. Location can affect the difference."))}
  </details>
  <dl>${line(L("本点与中位数之差", "本點與中位數之差", "Difference from median"), sign(delta) + " " + unit)}</dl>`;
}

function intervalLines(h, metric) {
  const { pace, gaps, longest, flat } = h;
  if (!pace) return note(h.regular
    ? L("上报节奏不明确，暂不判断间断。", "上報頻率不明確，暫不判斷間斷。", "No stable interval to check for gaps.")
    : L("此字段不按固定周期判断缺报。", "此欄位不按固定週期判斷缺報。", "No periodic gap check for this field."));
  const cadence = ({
    bucket: L("按窗口宽度", "按視窗寬度", "Window width"),
    uplink: L("按设备上报间隔", "按裝置上報間隔", "Device interval"),
    observed: L("按历史间隔中位数", "按歷史間隔中位數", "Median observed interval"),
  })[pace.source];
  // At a trailing gap the last known value marks its start. Otherwise
  // the first returned value after the gap marks its end.
  const maxGap = longest ? line(L("最长间断", "最長間斷", "Longest gap") + " · " + elapsed(longest.ms), span(longest.from, longest.to),
    h.field.rows.some(r => r.t === longest.to && r.code === "valid") ? longest.to : longest.from) : "";
  const constant = flat ? line(L("最长同值段", "最長同值段", "Longest constant run"),
    `${reading(flat.v, metric)} × ${flat.count} · ${span(flat.from, flat.to)}`) : "";
  return `<dl>
    ${line(L("间断筛查", "間斷篩查", "Gap check"), `${cadence} ${duration(pace.stepMs)}`)}
    ${line(L("间断段数", "間斷段數", "Gaps") + " > " + duration(pace.limitMs), gaps.length)}
    ${maxGap}${constant}</dl>${flat ? note(L("连续至少 6 次同值，跨度至少 2 小时。环境稳定时也可能同值。",
      "連續至少 6 次同值，跨度至少 2 小時。環境穩定時也可能同值。",
      "At least 6 adjacent readings spanning 2 hours. Stable conditions can also give equal values.")) : ""}`;
}

function pairLines(pair, key) {
  if (!pair) return "";
  if (pair.unitMismatch) return note(L("颗粒物单位不一致，暂停比较。", "懸浮粒子單位不一致，暫停比較。", "Particle units differ. Comparison unavailable."));
  const paired = `${pair.equal} / ${pair.pairs}`;
  const other = key === "pm25" ? "PM10" : "PM2.5";
  const excluded = pair.other.conflicts + pair.other.invalid;
  const lastMatch = pair.equal && pair.rows.findLast(r => r.pm25?.v != null && r.pm25.v === r.pm10?.v);
  const lastInverted = pair.reversed && pair.rows.findLast(r => r.pm10?.v != null && r.pm25?.v > r.pm10.v);
  return `<dl>
    ${line(L("PM2.5 与 PM10 同值", "PM2.5 與 PM10 同值", "PM2.5 = PM10"), pair.pairs ? paired : "—", lastMatch?.t)}
    ${pair.equal > 1 ? line(L("同值样本", "同值樣本", "Distinct matched values"),
      L(`${pair.equalLevels} 种读数`, `${pair.equalLevels} 種讀數`, pair.equalLevels)) : ""}
    ${pair.reversed ? line("PM2.5 > PM10", `${pair.reversed} / ${pair.pairs}`, lastInverted.t) : ""}
    ${excluded ? line(other + L(" 冲突或无效", " 衝突或無效", " invalid or conflicting"), excluded,
      pair.other.rows.findLast(r => r.code !== "valid").t) : ""}
    ${pair.other.undated ? line(other + L(" 无时间记录", " 無時間紀錄", " undated"), pair.other.undated) : ""}
    ${pair.rows.length > pair.pairs ? line(L("未配对窗口", "未配對視窗", "Unpaired windows"), pair.rows.length - pair.pairs) : ""}
  </dl>${note(L("只比较同窗有效末值。两项来自同一台仪器，无法互相验证。",
    "只比較同窗有效末值。兩項來自同一部儀器，無法互相驗證。",
    "Both fields come from one instrument. Only matched windows count."))}`;
}

// Entries retain rejected and conflicting values. Six rows per page works
// for the 1 h AM308 inspection and keeps the 720 h view bounded.
const pageSize = 6;
function samples(h) {
  return h.pair?.rows || h.field.rows;
}

function cells(h, item) {
  return h.pair?.rows ? [item.pm25, item.pm10] : [item];
}

function labels(h, metric) {
  return h.pair?.rows ? ["PM2.5", "PM10"] : [metricLabel(metric)];
}

function sampleText(item) {
  if (!item) return "—";
  if (item.code === "valid") return String(item.v);
  const status = item.code === "conflict" ? L("冲突", "衝突", "Conflict") : L("无效", "無效", "Invalid");
  return status + " · " + item.values.map(value => value ?? "—").join(" / ");
}

function pageBody(h, page, at) {
  const records = samples(h);
  const stop = records.length - page * pageSize;
  return records.slice(Math.max(0, stop - pageSize), stop).reverse().map(item =>
    `<tr${item.t === at ? ' tabindex="-1" aria-current="true"' : ""}><th scope="row">${esc(stamp(item.t))}</th>${cells(h,item).map(cell =>
      `<td>${esc(sampleText(cell))}</td>`).join("")}</tr>`).join("");
}

// Fixed text prefix for any user- or device-provided header. No source
// strings, credentials, device secrets or note text in the data rows.
export function evidenceCsv(report, metric) {
  const { history: h, deviceId } = report;
  if (h.status !== "ready" || !samples(h).length) return null;
  const clean = s => s.replace(/[^a-z0-9_-]/gi, "_");
  const file = `ZB202-${clean(deviceId)}-${clean(metric.key)}-${hk(h.end).replace(/\D/g, "")}.csv`;
  const header = [L("窗口标记", "視窗標記", "Window label") + " (HKT)", L("窗口秒数", "視窗秒數", "Bin width (s)"),
    ...labels(h, metric).flatMap(label => [
      `${L("窗口末值", "視窗末值", "Last")} · ${label} ${metric.unit || ""}${metric.key === "co2" ? L("（已校正）", "（已校正）", " (corrected)") : ""}`.replace(/[\r\n]/g, " ").trim(),
      L("状态码","狀態碼","Validity"), L("排除值","排除值","Excluded values"),
    ])];
  const rows = samples(h).map(item => [hk(item.t), h.binMs / 1000,
    ...cells(h, item).flatMap(entry => [entry?.v ?? null, entry?.code || "missing",
      entry && entry.code !== "valid" ? sampleText(entry) : null])]);
  return { file, header, rows };
}

function recordList(report, metric, state) {
  const h = report.history;
  const total = samples(h).length;
  if (!total) return "";
  const pages = Math.ceil(total / pageSize);
  const page = Math.min(state.page || 0, pages - 1);
  const title = L("窗口明细", "視窗明細", "Window values") + (metric.unit ? " · " + metric.unit : "");
  return `<details data-check="samples" ${state.samples ? "open" : ""}>
    <summary><span>${esc(title)}</span><b>${total}</b></summary>
    <table><thead><tr><th scope="col">HKT</th>${labels(h, metric).map(label => `<th scope="col">${esc(label)}</th>`).join("")}</tr></thead>
      <tbody>${pageBody(h, page, state.at)}</tbody>
    </table>
    <footer>
      <button type="button" data-evidence-action="csv" aria-label="${L("下载窗口明细 CSV", "下載視窗明細 CSV", "Download window values as CSV")}">${icon("ph-download-simple")} CSV</button>
      ${pages > 1 ? `<button type="button" data-evidence-action="newer" aria-label="${L("上一页", "上一頁", "Previous page")}" ${page ? "" : "disabled"}>${icon("ph-caret-left")}</button>
        <output>${page + 1} / ${pages}</output>
        <button type="button" data-evidence-action="older" aria-label="${L("下一页", "下一頁", "Next page")}" ${page < pages - 1 ? "" : "disabled"}>${icon("ph-caret-right")}</button>` : ""}
    </footer>
  </details>`;
}

function windowReview(report, metric, state) {
  const h = report.history;
  if (h.status !== "ready") return "";
  const { field } = h;
  const coverage = [
    line(L("有效窗口", "有效視窗", "Valid windows"), field.valid),
    field.conflicts ? line(L("冲突已排除", "已排除衝突", "Conflicts excluded"), field.conflicts, field.rows.findLast(r => r.code === "conflict").t) : "",
    field.invalid ? line(L("无效已排除", "已排除無效值", "Invalid values excluded"), field.invalid, field.rows.findLast(r => r.code === "invalid").t) : "",
    field.undated ? line(L("无时间记录", "無時間紀錄", "Undated rows"), field.undated) : "",
    field.repeats ? line(L("重复记录已合并", "重複紀錄已合併", "Duplicates merged"), field.repeats) : "",
  ].join("");
  return `<section>
    ${row(L("历史窗口", "歷史視窗", "History"), span(h.start, h.end))}
    <dl>${coverage}</dl>
    ${h.flat ? `<dl>${line(L("同值段跨度", "同值段跨度", "Constant run span"), elapsed(h.flat.to - h.flat.from), h.flat.to)}</dl>` : ""}
    ${pairLines(h.pair, metric.key)}
    <details data-check="method" ${state.method ? "open" : ""}>
      <summary><span>${L("采样与间断", "取樣與間斷", "Sampling and gaps")}</span>
        <b>${h.gaps.length ? L(`${h.gaps.length} 段间断`, `${h.gaps.length} 段間斷`, `Gaps · ${h.gaps.length}`) : duration(h.binMs)}</b></summary>
      ${note(L(`每 ${duration(h.binMs)} 取末值，香港时间。窗口标记可能与实际采样时刻不同。`,
        `每 ${duration(h.binMs)} 取末值，香港時間。視窗標記可能與實際取樣時刻不同。`,
        `Last value per ${duration(h.binMs)} window, HKT. Sampling times can differ from window labels.`))}
      ${intervalLines(h,metric)}
    </details>
    ${recordList(report, metric, state)}
  </section>`;
}

export function evidencePanel(report, metric, state = {}) {
  const { live, calibration, reference, companion } = report;
  const sameTime = companion ? line(
    L("同刻", "同時", "Same time") + (companion.key === "pm25" ? " PM2.5" : " PM10"),
    reading(companion.value, metric),
  ) : "";
  const action = nextStep(report);
  const fieldLabel = calibration?.raw != null ? L("校正后 CO₂", "校正後 CO₂", "Corrected CO₂") : metricLabel(metric);
  const timestamp = live.at == null ? "" : stamp(live.at) + " HKT";
  return `<details class="tw-evidence" data-check="open" ${state.open ? "open" : ""}>
    <summary>
      <span>${icon("ph-list-checks")}${L("测点核查", "測點核查", "Probe checks")}</span><b>${esc(headline(report))}</b>
    </summary>
    ${action ? `<p class="ev-step">${esc(action)}</p>` : ""}
    <section>
      ${row(statusLabel(live.status), timestamp)}
      <dl>${line(fieldLabel, reading(live.value,metric))}${sameTime}${calibrationLines(calibration)}</dl>
      ${live.status === "recent" ? comparison(reference, metric, state.peers) : ""}
    </section>
    ${windowReview(report, metric, state)}
  </details>`;
}

export function bindEvidence(card, report, metric, state) {
  for (const section of [card, ...card.querySelectorAll("details[data-check]")]) {
    section.addEventListener("toggle", () => {
      if (section.isConnected) state[section.dataset.check] = section.open;
    });
  }
  card.addEventListener("click", event => {
    const button = event.target.closest("[data-evidence-action]");
    if (!button || button.disabled) return;
    const action = button.dataset.evidenceAction;
    if (action === "csv") {
      const csv = evidenceCsv(report, metric);
      if (csv) downloadCsv(csv.file, csv.header, csv.rows);
      return;
    }
    const h = report.history;
    const records = samples(h);
    const pages = Math.ceil(records.length / pageSize);
    let page;
    if (action === "locate") {
      const at = Number(button.dataset.at);
      const index = records.findIndex(row => row.t === at);
      if (index < 0) return;
      page = Math.floor((records.length - 1 - index) / pageSize);
      state.at = at;
      state.samples = true;
      card.querySelector('[data-check="samples"]').open = true;
    } else {
      page = Math.max(0, Math.min((state.page || 0) + (action === "newer" ? -1 : 1), pages - 1));
      state.at = null;
    }
    state.page = page;
    card.querySelector("tbody").innerHTML = pageBody(h, page, state.at);
    if (action === "locate") {
      const row = card.querySelector('tr[aria-current="true"]');
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
    if (pages === 1) return;
    card.querySelector("output").textContent = `${page + 1} / ${pages}`;
    const previous = card.querySelector('[data-evidence-action="newer"]');
    const next = card.querySelector('[data-evidence-action="older"]');
    previous.disabled = page === 0;
    next.disabled = page >= pages - 1;
    if (button.disabled) (previous.disabled ? next : previous).focus({ preventScroll: true });
  });
}

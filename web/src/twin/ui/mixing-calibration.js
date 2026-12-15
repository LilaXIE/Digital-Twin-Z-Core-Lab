import { pick, clockTime, dateTime } from "../i18n.js";
import { mixingCsv, volumeFromMeasurement } from "../../review/mixing-calibration.js";
import { escapeHtml, icon } from "./dom.js";
import { cssVar, legend, lineChart } from "./charts/timeline.js";
import "../styles/mixing-calibration.css";

const L = (zh, tc, en) => pick({ zh, "zh-Hant": tc, en });
const num = (v, d = 2) => Number.isFinite(v) ? v.toFixed(d) : "—";
const fixed = () => L("默认参数", "預設參數", "Code default");
const calibrated = () => L("自校准", "自校準", "Calibrated");
const fit = () => L("拟合", "擬合", "Fit");
const holdout = () => L("留出", "留出", "Holdout");
const interval = (t, min) => "20:00–" + clockTime(t + min * 60000) + " HKT";
const nightOptions = rows => rows.map((r, i) =>
  `<option value="${i}">${r.date} · ${r.phase === "test" ? holdout() : fit()}</option>`).join("");

function decisionCopy(code) {
  return {
    floor: L("缺少三晚完整的凌晨背景数据。", "缺少三晚完整的凌晨背景數據。", "Fewer than three usable mornings for the background."),
    training: L("通过一致性检验的夜晚少于五晚。", "通過一致性檢驗的夜晚少於五晚。", "Fewer than five nights passed the fit checks."),
    test: L("留出期可核验的夜晚少于三晚。", "留出期可核驗的夜晚少於三晚。", "Fewer than three test nights can be scored."),
    spread: L("各晚衰减率差异过大，需核对运行状态。", "各晚衰減率差異過大，需核對運行狀態。", "The rates vary too widely. Check operating conditions."),
    risk: L("相较默认参数，低估超过 50 ppm 的次数增加。", "相較預設參數，低估超過 50 ppm 的次數增加。", "More underestimates above 50 ppm than with the code default."),
    error: L("留出误差未同时优于默认参数和沿用现值。", "留出誤差未同時優於預設參數和沿用現值。", "The candidate did not beat both baselines on unseen nights."),
    review: L("达到初筛条件。继续逐晚验证，暂不替换运行参数。", "達到初篩條件。繼續逐晚驗證，暫不替換運行參數。", "Passed screening. Continue nightly validation with no change to operating parameters."),
  }[code];
}

function assumptions(method, issued) {
  const source = L("项目默认停机假设", "項目預設停機假設", "Code default · AHU off");
  const explain = L("实发假设不回填历史评分", "實發假設不回填歷史評分", "Issued assumptions are excluded from past scores");
  const stamp = issued ? L("实发假设", "實發假設", "Issued") + " · " + escapeHtml(dateTime(issued.t)) + " HKT" : "";
  const rate = (q, v, k) => `${q} L/s ÷ ${v} m³ → ${num(k, 3)} h⁻¹`;
  return `<div class="mc-sources">
    <div><span>${source}</span><b>${rate(method.referenceLps, method.referenceVolume, method.referenceRate)}</b></div>
    ${issued ? `<div><span>${stamp}</span><b>${rate(issued.ahuOffLps, issued.volumeM3, issued.rate)}</b></div>
      <small>${explain}${issued.outdoorPpm == null ? "" : " · CO₂ " + L("室外假设", "室外假設", "outdoor assumption") + " " + issued.outdoorPpm + " ppm"}
      ${issued.calibrated == null ? "" : " · " + L("标定于", "標定於", "Calibrated") + " " + escapeHtml(dateTime(issued.calibrated)) + " HKT"}</small>` :
      `<small>${L("暂无可核验的现场建议参数。", "暫無可核驗的現場建議參數。", "Verified site assumptions unavailable.")}</small>`}
  </div>`;
}

function metrics(study, issued) {
  const { model: m, scores: s, decision, grid, minutes } = study;
  const review = decision === "review";
  const title = review ? L("继续验证", "繼續驗證", "Continue testing") : L("保留运行参数", "保留運行參數", "Keep operating settings");
  return `<div class="mc-head">
    <p class="ds-note">${escapeHtml(dateTime(grid.start))} – ${escapeHtml(dateTime(grid.stop))} HKT · ${grid.stepMinutes} min</p>
    <div class="mc-summary">
      <div><span>${L("夜间有效衰减率", "夜間有效衰減率", "Night decay rate")}</span>
        <strong>${num(m.rate, 3)} <small>h⁻¹</small></strong>
        <small>${fit()} ${m.n} / ${study.fit.length} · ${L("背景估计", "背景估計", "Floor")} ${num(m.bg?.room, 1)} ppm</small>
      </div>
      <div><b>${title}</b><p>${decisionCopy(decision)}</p></div>
    </div>
    <h3>${L("留出期平均绝对误差", "留出期平均絕對誤差", "Holdout MAE")} · ${minutes} min</h3>
    <div class="mc-errors">${[[L("沿用现值", "沿用現值", "Persistence"), s.persistence], [fixed(), s.reference], [calibrated(), s.mae]]
      .map(([k,v]) => `<div><small>${k}</small><b>${num(v)} <small>ppm</small></b></div>`).join("")}
    </div>
    <p class="ds-note">${L("留出夜数", "留出夜數", "Held out")} ${study.test.length} · ${L("起点符合条件", "起點符合條件", "Eligible starts")} ${s.eligible} · ${L("可配对", "可配對", "Paired")} ${s.n}
      ${s.n ? " · " + L("低估超 50 ppm", "低估超 50 ppm", "Under by >50 ppm") + " " + s.referenceUnder + " → " + s.under : ""}</p>
    ${assumptions(study.method, issued)}
  </div>`;
}

function volumePanel(study, matches) {
  const rate = study.model.rate;
  const label = L("需要同一时段的独立风量实测", "需要同一時段的獨立風量實測", "An independent flow measurement is needed");
  const explain = L("仅凭夜间 CO₂ 只能得到风量与容积的比值。以下两组假设会产生同一衰减率，均不能代表白天新风量。",
    "僅憑夜間 CO₂ 只能得到風量與容積的比值。以下兩組假設會產生同一衰減率，均不能代表日間新風量。",
    "Night CO₂ identifies a flow-to-volume ratio. Both scenarios fit the same rate. Neither estimates daytime outdoor airflow.");
  return `<section class="mc-volume">
    <h3>${L("能确定混合容积吗？", "能確定混合容積嗎？", "Can we identify the mixing volume?")}</h3>
    <p>${matches.length ? explain : L("暂无可靠的夜间衰减率。", "暫無可靠的夜間衰減率。", "No usable night rate.")}</p>
    ${!matches.length ? "" : `<div class="mc-pair">${[190, 280].map(v => `<div><small>${v} m³</small><b>${num(rate * v / 3.6, 1)} L/s</b></div>`).join("")}</div>`}
    ${!matches.length ? `<small>${label}</small>` : `<details>
      <summary>${L("用同晚实测风量反推容积", "用同晚實測風量反推容積", "Estimate volume from a measured flow")}</summary>
      <p>${label} · ${interval(matches[0].t, study.minutes)}</p>
      <div class="mc-fields">
        <label>${L("拟合夜晚", "擬合夜晚", "Fitted night")}<select data-flow-date>${nightOptions(matches)}</select></label>
        <label>${L("等效室外风量", "等效室外風量", "Outdoor flow")} · L/s<input data-flow type="number" inputmode="decimal" min="0" step="any" autocomplete="off"></label>
      </div>
      <label class="mc-proof"><input type="checkbox" data-confirm>
      <span>${L("我已核实该时段无人、混合充分，风量稳定且实测含渗透，未使用风阀开度或额定值。", "我已核實該時段無人、混合充分，風量穩定且實測含滲透，未使用風閥開度或額定值。", "I verified a vacant, well-mixed room and steady measured outdoor flow including infiltration. I excluded damper settings and rated flow.")}</span></label>
      <output data-estimate aria-live="polite"></output>
      <small>${L("仅本地计算。更换日期会清空输入。", "僅本地計算。更換日期會清空輸入。", "Local only. Changing dates clears the entry.")}</small>
    </details>`}
  </section>`;
}

function mountMeasurement(root, study, matches) {
  if (!matches.length) return;
  const date = root.querySelector("[data-flow-date]"), q = root.querySelector("[data-flow]");
  const confirmed = root.querySelector("[data-confirm]"), output = root.querySelector("[data-estimate]");
  const update = () => {
    const row = matches[Number(date.value)];
    const result = volumeFromMeasurement(study, { t: row.t, outdoorLps: q.valueAsNumber, confirmed: confirmed.checked });
    const rate = "k = " + num(row.rate, 3) + " h⁻¹ · ";
    if (!result) {
      output.textContent = rate + L("请填入有效风量并确认条件。", "請填入有效風量並確認條件。", "Enter a positive flow and verify the conditions.");
      return;
    }
    const sensitivity = result.range ? result.range.map(x => num(x, 1)).join("–") + " m³" : L("无法稳定拟合", "無法穩定擬合", "Fit unavailable");
    const warning = L("超出 190–280 m³ 假设范围，请复查测量和混合条件。", "超出 190–280 m³ 假設範圍，請覆查測量和混合條件。", "Outside 190–280 m³. Recheck the measurement and mixing assumptions.");
    output.textContent = rate + "V ≈ " + num(result.volume, 1) + " m³ · " +
      L("背景", "背景", "Floor") + " ±10 ppm → " + sensitivity + (result.outside ? " · " + warning : "");
  };
  date.addEventListener("change", () => { q.value = ""; confirmed.checked = false; update(); });
  q.addEventListener("input", update);
  confirmed.addEventListener("change", update);
  update();
}

function methodDetails(study) {
  const { model, method } = study;
  const delta = model.sensitivity;
  return `<details class="mc-method"><summary>${L("筛选方法与限制", "篩選方法與限制", "Method and limits")}</summary>
    <p>${L("每天只取 20:00 HKT 一个起点。按日期先后，前约三分之二拟合，余下留出。背景取训练期各探头每日凌晨 03–06 时窗中位数的第 10 百分位，未测室外 CO₂。", "每日只取 20:00 HKT 一個起點。按日期先後，前約三分之二擬合，餘下留出。背景取訓練期各探頭每日凌晨 03–06 時窗中位數的第 10 百分位，未測室外 CO₂。", "One origin at 20:00 HKT per night. The first two thirds train the model. Each sensor’s background is the 10th percentile of training-night 03:00–06:00 medians. Outdoor CO₂ is unmeasured.")}</p>
    <p>${L("起点须高出估计背景至少 60 ppm。仅拟合期要求各窗五点齐全，至少四台下降 ≥30 ppm 且对数斜率一致。每晚取合格探头衰减率的中位数，再取各晚中位数。", "起點須高出估計背景至少 60 ppm。僅擬合期要求各窗五點齊全，至少四部下降 ≥30 ppm 且對數斜率一致。每晚取合格探頭衰減率的中位數，再取各晚中位數。", "Starts must exceed the estimated floor by 60 ppm. Fitting needs complete five-sensor windows and at least four agreeing log slopes with a ≥30 ppm drop. Take the median rate across accepted probes, then nights.")}</p>
    <p>${L("留出期不根据后续降幅筛选。三种方法共用起点、目标窗。低估次数按固定参数 → 自校准排列。", "留出期不根據後續降幅篩選。三種方法共用起點、目標窗。低估次數按固定參數 → 自校準排列。", "Holdout selection ignores later declines. All methods use identical initial and target windows. Underestimates show fixed → calibrated.")}</p>
    <p>${L("默认参数取自项目初始配置，作为不随本次拟合变化的基准。它和候选共用训练背景。", "預設參數取自項目初始配置，作為不隨本次擬合變化的基準。它和候選共用訓練背景。", "The code default is a fixed comparison from the original configuration. It uses the same training background as the candidate.")}<br>
    ${fixed()} · ${method.referenceLps} L/s ÷ ${method.referenceVolume} m³ × 3.6 = ${num(method.referenceRate,3)} h⁻¹<br>
    ${L("拟合夜晚四分位数", "擬合夜晚四分位數", "Fit quartiles")} · ${num(model.q25, 3)}–${num(model.q75, 3)} h⁻¹</p>
    ${delta.n ? `<p>${L("同一组夜晚调整背景假设", "同一組夜晚調整背景假設", "Matched-night background sensitivity")} · n = ${delta.n}<br>
      −10 / 0 / +10 ppm → ${[delta.lower, delta.base, delta.higher].map(r => num(r, 3)).join(" / ")} h⁻¹</p>` : ""}
    <p>${L("初筛要求至少 5 晚拟合、3 晚配对，四分位距不超过中位数的一半，平均绝对误差优于两项对照，且大幅低估次数不超过固定参数。无人和混合假设待现场核实。", "初篩要求至少 5 晚擬合、3 晚配對，四分位距不超過中位數的一半，平均絕對誤差優於兩項對照，且大幅低估次數不超過固定參數。無人和混合假設待現場核實。", "Screening needs 5 fitted and 3 paired nights, IQR ≤ half the median, smaller MAE than both baselines and no increase in large underestimates vs fixed. Vacancy and mixing need site confirmation.")}</p>
    <small>${method.version}</small>
  </details>`;
}

function drawNight(root, study, night) {
  const test = night.phase === "test";
  const info = {
    fit: night.votes + " / 5 · k = " + num(night.rate, 3) + " h⁻¹",
    active: "k = " + num(study.model.rate, 3) + " h⁻¹",
    floor: L("背景数据不足", "背景數據不足", "No background estimate"),
    weak: L("起点信号弱", "起點訊號弱", "Low initial excess"),
    gap: L("时窗缺测", "時窗缺測", "Missing observations"),
    discordant: L("未通过衰减一致性检验", "未通過衰減一致性檢驗", "Insufficient agreement"),
    unfitted: L("无合格拟合", "無合格擬合", "No accepted fit"),
  };
  const observed = L("实测", "實測", "Observed");
  const series = [
    ["reference", fixed(), "--text-3", true],
    ["estimate", test ? calibrated() : fit(), "--series-1", false],
    ["actual", observed, "--text", false],
  ].map(([key, label, color, dashed]) => ({ label, color: cssVar(color), dashed, digits: 1,
    gapMs: study.grid.stepMinutes * 60000, points: night.trace.map(p => ({ t: p.t, v: p[key] })) }))
    .filter(s => s.points.some(p => Number.isFinite(p.v)));
  root.querySelector("[data-night-summary]").textContent = interval(night.t, study.minutes) + " · " + info[night.status];
  root.querySelector("[data-night-legend]").innerHTML = legend(series);
  const chart = root.querySelector("[data-night-chart]");
  lineChart(chart, {
    label: night.date + " · " + (test ? holdout() : fit()) + " · CO₂", series, unit: "ppm",
    xMin: night.t, xMax: night.t + study.minutes * 60000, minSpan: 30,
  });
  // A native dialog sits above the page-level tooltip. Keep exact values
  // available inside the dialog and support the chart's keyboard users.
  const readout = root.querySelector("[data-night-result]");
  const end = night.trace.length - 1;
  let index = -1;
  const display = i => {
    if (i === index) return;
    index = Math.max(0, Math.min(i, end));
    const at = clockTime(night.trace[index].t);
    readout.textContent = series.length ? at + " · " +
      series.map(s => s.label + " " + num(s.points[index].v, 1)).join(" · ") + " ppm" : "";
  };
  display(end);
  const hit = chart.querySelector(".hit");
  if (!hit) return;
  const track = event => {
    const bounds = hit.getBoundingClientRect();
    if (bounds.width > 0) display(Math.round((event.clientX - bounds.left) / bounds.width * end));
  };
  hit.addEventListener("pointerdown", track);
  hit.addEventListener("pointermove", track);
  hit.addEventListener("pointerleave", () => display(end));
  hit.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    display({ ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: end }[event.key]);
  });
}

export function mountMixing(host, study, issued = null) {
  const matches = study.fit.filter(r => r.status === "fit").reverse();
  const nights = [...study.fit, ...study.test];
  const initial = study.test.findLast(r => r.active && Number.isFinite(r.actual)) ?? matches[0] ?? nights.at(-1);
  host.innerHTML = `<div class="mc-root">
    ${metrics(study, issued)}
    <section class="mc-inspect">
      <div class="ds-bar">
        <h3>${L("逐夜核对", "逐夜核對", "Inspect nights")}</h3>
        <div class="mc-switch">
          <button class="tw-icon-button" type="button" data-prev aria-label="${L("上一晚", "上一晚", "Previous night")}">${icon("ph-caret-left")}</button>
          <select data-night aria-label="${L("核对日期", "核對日期", "Select night")}">${nightOptions(nights)}</select>
          <button class="tw-icon-button" type="button" data-next aria-label="${L("下一晚", "下一晚", "Next night")}">${icon("ph-caret-right")}</button>
        </div>
      </div>
      <small data-night-summary></small>
      <div data-night-legend></div><div class="tw-chart" data-night-chart></div>
      <small data-night-result aria-live="polite"></small>
    </section>
    ${volumePanel(study, matches)}
    ${methodDetails(study)}
    <div class="ds-bar">
      <span>${L("拟合与留出明细", "擬合與留出明細", "Fit and holdout records")}</span>
      <button class="tw-button tw-button-small" type="button" data-mixing-csv>${icon("ph-download-simple")} CSV</button>
    </div>
  </div>`;
  const root = host.querySelector(".mc-root");
  const select = root.querySelector("[data-night]");
  const prev = root.querySelector("[data-prev]"), next = root.querySelector("[data-next]");
  const draw = () => {
    const i = select.selectedIndex;
    prev.disabled = i <= 0;
    next.disabled = i >= nights.length - 1;
    drawNight(root, study, nights[i]);
  };
  select.selectedIndex = nights.indexOf(initial);
  select.addEventListener("change", draw);
  prev.addEventListener("click", () => { select.selectedIndex--; draw(); });
  next.addEventListener("click", () => { select.selectedIndex++; draw(); });
  draw();
  mountMeasurement(root, study, matches);
  root.querySelector("[data-mixing-csv]").addEventListener("click", async () => {
    const { downloadCsv } = await import("./export.js");
    const { header, rows } = mixingCsv(study);
    downloadCsv("ZB202-night-calibration-" + study.grid.days + "d-" + study.grid.stop + ".csv", header, rows);
  });
  const observer = new ResizeObserver(draw);
  observer.observe(root.querySelector("[data-night-chart]"));
  return () => observer.disconnect();
}

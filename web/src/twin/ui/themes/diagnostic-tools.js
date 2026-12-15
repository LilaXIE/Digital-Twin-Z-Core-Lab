import { $, escapeHtml, icon } from "../dom.js";
import { getLang } from "../../i18n.js";
import { date, clock } from "../../../review/findings.js";

const template = "\uFEFFtimestamp,co2 (ppm),pm25 (µg/m³),temp (°C),rh (%),people,watts (W),ahu (0/1)\r\n";
const alert = '<p role="alert" hidden></p>';

function button(id, glyph, label, submit = false) {
  return `<button type="${submit ? "submit" : "button"}" data-tool="${id}"
    class="tw-button tw-button-small${submit ? " tw-button-primary" : ""}">${icon(glyph)}${escapeHtml(label)}</button>`;
}

function download(filename, text, type = "text/csv") {
  const a = document.createElement("a");
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  a.download = filename;
  a.href = url;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function message(dialog, text = "") {
  const target = $('[role="alert"]', dialog);
  target.textContent = text;
  target.hidden = !text;
}

function settingsTool(p, show, apply, L, defaults) {
  const fields = [
    ["startHour", L("开始时间（时）", "開始時間（時）", "Start hour"), 0, 1, 23],
    ["endHour", L("结束时间（时）", "結束時間（時）", "End hour"), 0, 1, 24],
    ["co2", L("CO₂ 筛查线", "CO₂ 篩查線", "CO₂ threshold") + " (ppm)", 0.1, 0.1],
    ["pm25", L("PM2.5 筛查线", "PM2.5 篩查線", "PM2.5 threshold") + " (µg/m³)", 0.1, 0.1],
    ["tariff", L("电价", "電價", "Tariff") + " (HK$/kWh)", 0, 0.001],
  ];
  const dialog = show(L("诊断参数", "診斷參數", "Diagnostic settings"), `
    <form class="dg-form">
      <p>${L("按 24 小时制填写整点。结束时间早于开始时间时，视为跨夜。仅用于诊断，不会调整设备排程。",
        "按 24 小時制填寫整點。結束時間早於開始時間時，視為跨夜。僅用於診斷，不會調整設備排程。",
        "Use whole hours on a 24-hour clock. An earlier end hour means an overnight shift. These settings only affect the analysis.")}</p>
      ${fields.map(([key, label, min, step, max]) => `<label>${escapeHtml(label)}
        <input type="number" name="${key}" value="${escapeHtml(p[key])}" required min="${min}" step="${step}"
          inputmode="${step === 1 ? "numeric" : "decimal"}"${max == null ? "" : ` max="${max}"`}></label>`).join("")}
      <label class="dg-check"><input type="checkbox" name="weekdaysOnly"${p.weekdaysOnly ? " checked" : ""}>
        ${L("仅周一至周五", "僅星期一至五", "Monday to Friday only")}</label>
      ${alert}
      <div class="dg-actions">
        ${button("defaults", "ph-arrow-counter-clockwise", L("恢复默认", "還原預設", "Restore defaults"))}
        ${button("apply", "ph-check", L("应用", "套用", "Apply"), true)}
      </div>
    </form>`);
  const form = $("form", dialog);
  const controls = form.elements;
  $('[data-tool="defaults"]', form).addEventListener("click", () => {
    for (const [key] of fields) controls[key].value = defaults[key];
    controls.weekdaysOnly.checked = defaults.weekdaysOnly;
    message(dialog);
  });
  form.addEventListener("input", () => message(dialog));
  form.addEventListener("submit", event => {
    event.preventDefault();
    const next = { ...p, weekdaysOnly: controls.weekdaysOnly.checked };
    for (const [key] of fields) next[key] = controls[key].valueAsNumber;
    if (next.startHour === next.endHour) {
      message(dialog, L("开始和结束时间不能相同。", "開始和結束時間不能相同。", "Start and end hours must differ."));
      controls.endHour.focus();
      return;
    }
    try {
      apply(next);
      dialog.close();
    } catch (error) {
      message(dialog, error.message || L("参数无法应用。", "參數無法套用。", "Could not apply these settings."));
    }
  });
}

function importError(error, L) {
  const text = error.message || "";
  if (text.startsWith("CSV 文件为空")) return L(text, "CSV 檔案是空的。", "The CSV file is empty.");
  if (text.startsWith("CSV 引号")) return L(text, "請檢查 CSV 的引號是否正確配對。", "Check the quotation marks in the CSV.");
  if (text.startsWith("列名重复")) return L(text, "同一指標有多欄，請只保留一欄。", "Keep only one column per metric.");
  if (text.startsWith("未找到时间列")) return L(text, "請加入 timestamp 欄。", "Include a timestamp column.");
  if (text.startsWith("至少需要")) return L(text, "請提供最少兩個不同的有效時間點。", "Provide at least two distinct, valid timestamps.");
  if (text.startsWith("采样点间隔")) return L(text, "採樣間隔過長，請提供每天多個時間點。", "Include several readings per day.");
  if (/^(没有有效指标|未识别到)/.test(text)) return L(text, "請核對讀數、欄名及單位。功率使用 W 或 kW。", "Check readings, column names and units. Use W or kW for power.");
  return text || L("无法读取文件。", "無法讀取檔案。", "Could not read the file.");
}

function importTool(show, loadCSV, L) {
  const dialog = show(L("导入 CSV", "匯入 CSV", "Import CSV"), `
    <form class="dg-form">
      <p>${L("文件只在此浏览器内解析，不会上传。可使用房间导出的 CSV，或填写空白模板。",
        "檔案只在此瀏覽器內處理，不會上載。可使用房間匯出的 CSV，或填寫空白範本。",
        "Your file stays in this browser. Use a room CSV export or fill in the blank template.")}</p>
      <label class="dg-file">${L("选择文件", "選擇檔案", "Choose file")} (UTF-8)
        <input type="file" name="csv" accept=".csv,text/csv" required></label>
      <p>${L("保留 timestamp 和至少一列指标。提供两个或以上不同的本地时间（YYYY-MM-DD HH:mm），缺测留空。机组状态用 1 表示开，0 表示关。",
        "保留 timestamp 及最少一欄指標。提供兩個或以上不同的本地時間（YYYY-MM-DD HH:mm），缺測留空。機組狀態以 1 表示開，0 表示關。",
        "Include timestamp and at least one metric. Use two or more local times (YYYY-MM-DD HH:mm). Leave missing readings blank. For AHU status, use 1 for on and 0 for off.")}</p>
      ${alert}
      <div class="dg-actions">
        ${button("template", "ph-download-simple", L("空白模板", "空白範本", "Blank template"))}
        ${button("load", "ph-file-csv", L("导入并分析", "匯入並分析", "Import and analyse"), true)}
      </div>
    </form>`);
  const form = $("form", dialog);
  const input = form.elements.csv;
  const submit = $('[data-tool="load"]', form);
  $('[data-tool="template"]', form).addEventListener("click", () => download("ZB202-template.csv", template));
  input.addEventListener("change", () => message(dialog));
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const file = input.files[0];
    if (!file || submit.disabled) return;
    input.disabled = submit.disabled = true;
    message(dialog);
    try {
      const text = await file.text();
      if (!dialog.open) return;
      loadCSV(file.name, text);
      dialog.close();
    } catch (error) {
      if (dialog.open) message(dialog, importError(error, L));
    } finally {
      input.disabled = submit.disabled = false;
    }
  });
}

async function reportTool(ctx, show, L) {
  // Keep the printable chart engine off the diagnostic critical path. Open
  // the dialog first to freeze this snapshot while the chunk is fetched.
  const snapshot = { ...ctx, lang:getLang() };
  const base = `ZB202-${date(ctx.a.start)}`;
  const title = L("运行诊断报告", "運行診斷報告", "Operations diagnostic report");
  const when = ms => date(ms) + " " + clock(ms);
  const dialog = show(title, `
    <small class="dg-report-scope">${L("完整周期", "完整週期", "Full period")} · ${when(ctx.a.start)} – ${when(ctx.a.end)}${ctx.sources ? " HKT" : ""}</small>
    <div class="dg-actions">
      ${button("html", "ph-download-simple", L("下载 HTML", "下載 HTML", "Download HTML"))}
      ${button("csv", "ph-file-csv", L("核查清单 CSV", "核查清單 CSV", "Checklist CSV"))}
      ${button("print", "ph-printer", L("打印 / PDF", "列印 / PDF", "Print / PDF"))}
    </div>
    ${alert}
    <p role="status">${L("正在生成全期报告…", "正在產生全期報告…", "Preparing the full-period report…")}</p>
    <iframe title="${escapeHtml(title)}" sandbox="allow-same-origin allow-modals"></iframe>`, true);
  const tools = dialog.querySelectorAll("[data-tool]");
  for (const control of tools) control.disabled = true;
  let html, csv;
  try {
    const { reportHtml, actionsCsv } = await import("../../../review/report.js");
    if (!dialog.open) return;
    html = reportHtml(snapshot);
    csv = actionsCsv(snapshot);
  } catch {
    if (dialog.open) message(dialog, L("报告生成失败，请重试。", "報告產生失敗，請重試。", "Could not prepare the report. Please retry."));
    return;
  } finally {
    $('[role="status"]', dialog).hidden = true;
  }
  for (const control of tools) control.disabled = false;
  $('[data-tool="html"]', dialog).addEventListener("click", () => download(`${base}-report.html`, html, "text/html"));
  $('[data-tool="csv"]', dialog).addEventListener("click", () => download(`${base}-actions.csv`, csv));
  const frame = $("iframe", dialog);
  const print = $('[data-tool="print"]', dialog);
  print.disabled = true;
  frame.addEventListener("load", () => {
    if (frame.contentDocument?.querySelector("main")) print.disabled = false;
  });
  print.addEventListener("click", () => {
    try {
      frame.contentWindow.print();
    } catch {
      message(dialog, L("浏览器无法打印预览，请下载 HTML 后打印。", "瀏覽器無法列印預覽，請下載 HTML 後列印。", "Download the HTML report and print it from your browser."));
    }
  });
  // Same-origin access and modal permission are needed for print(). No scripts.
  frame.srcdoc = html;
}

export function openTool(action, { ctx, p, show, apply, loadCSV, L, initial }) {
  if (action === "settings") settingsTool(p, show, apply, L, initial);
  if (action === "import") importTool(show, loadCSV, L);
  if (action === "report" && ctx) reportTool(ctx, show, L);
}

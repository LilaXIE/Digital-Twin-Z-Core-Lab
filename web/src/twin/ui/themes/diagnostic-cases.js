// A local work queue linked to the evidence behind the diagnostics panel.
// All copies of the source data here are summaries, never the original rows.
import { $, escapeHtml as esc, icon } from "../dom.js";
import { emit } from "../../state.js";
import { comparisonRecord, downloadHandover } from "../assistant-case-proof.js";
import { fmt, metrics, stamp } from "../../../review/findings.js";
import {
  caseStates, hkDate, latest, isOpen, overdue, windowTime, loggedTime, prepareCase,
  matchCase, retest, readCases, saveCase, caseCsv,
} from "../../../review/cases.js";
import "../../styles/diagnostic-cases.css";
import "../../styles/assistant-cases.css";

export { caseSummary } from "../../../review/cases.js";

const glyph = name => icon("ph-" + name);
const shortId = item => item.id.slice(0, 8).toUpperCase();
const period = v => windowTime(v.start) + " – " + windowTime(v.end);
const line = value => `<div class="dc-copy">${esc(value)}</div>`;

function labels(L) {
  const states = {
    open: L("待跟进", "待跟進", "Open"),
    retest: L("待复测", "待複測", "Awaiting retest"),
    closed: L("人工结单", "人手結單", "Closed manually"),
    dismissed: L("已排除", "已排除", "Ruled out"),
  };
  const issue = {
    pm25: L("PM₂.₅ 浓度偏高", "PM₂.₅ 濃度偏高", "Elevated PM₂.₅"),
    co2: L("CO₂ 浓度偏高", "CO₂ 濃度偏高", "Elevated CO₂"),
    watts: L("非工作时段插座用电", "非工作時段插座用電", "After-hours plug energy"),
    meter: L("非工作时段插座功率", "非工作時段插座功率", "After-hours plug power"),
    ahu: L("排程外空调运行", "排程外空調運行", "After-hours AHU use"),
    data: L("采样数据复核", "採樣資料複核", "Check data quality"),
    coverage: L("测点覆盖复核", "測點覆蓋複核", "Check sensor coverage"),
    shift: L("持续偏离基线", "持續偏離基線", "Persistent baseline deviation"),
  };
  const source = {
    site: "ZB202", demo: L("演示数据", "示範資料", "Demo data"), file: L("本机 CSV", "本機 CSV", "Local CSV"),
  };
  const messages = {
    blocked: L("此浏览器禁用了本地存储，无法读写工单。", "此瀏覽器停用了本機儲存，無法讀寫工單。", "This browser blocks local storage. Work orders are unavailable."),
    corrupt: L("本机工单格式异常，已停止写入并保留原数据。", "本機工單格式異常，已停止寫入並保留原資料。", "Invalid work order data. Writes are paused to preserve the original records."),
    write: L("保存失败，请检查浏览器存储空间与权限。", "儲存失敗，請檢查瀏覽器儲存空間與權限。", "Could not save. Check browser storage and permissions."),
    conflict: L("工单已在其他页面更改，请返回清单重新打开。", "工單已在其他頁面更改，請返回清單重新開啟。", "This work order changed elsewhere. Reopen it from the list."),
    duplicate: L("已有同类工单，请返回清单继续跟进。", "已有同類工單，請返回清單繼續跟進。", "A matching work order exists. Continue from the list."),
    due: L("请填写有效的复核日期。", "請填寫有效的複核日期。", "Enter a valid review date."),
    clock: L("设备时间早于最近记录，请检查系统时钟。", "裝置時間早於最近記錄，請檢查系統時鐘。", "The device clock is earlier than the last update. Check system time."),
    unchanged: L("请修改内容或添加进展记录。", "請修改內容或新增進度記錄。", "Edit the work order or add a progress note."),
    time: L("请填写有效的对照时间，不能晚于当前香港时间。","請填寫有效的對照時間，不可晚於目前香港時間。","Enter a valid comparison time no later than now in Hong Kong."),
    explain: L("请填写参照仪器，并在记录中写明现场结论。","請填寫參照儀器，並在記錄中寫明現場結論。","Name the reference instrument and record the field conclusion in the note."),
    value: L("请核对两个读数的数值范围，最多保留三位小数。","請核對兩個讀數的數值範圍，最多保留三位小數。","Check both readings and their range. Use at most three decimal places."),
    evidence: L("结单前请记录复测依据或排除原因。", "結單前請記錄複測依據或排除原因。", "Document retest findings or the reason for ruling this out."),
    unbound: L("CSV 无现场绑定，复核结果请手动填写。", "CSV 無現場綁定，複核結果請手動填寫。", "CSV files have no site binding. Record the retest manually."),
    scope: L("来源不同，不能自动附上复测数据。", "來源不同，不能自動附上複測資料。", "The data source changed. Automatic attachment is unavailable."),
    overlap: L("需选择上次取证结束以后的独立时段，当前时段不能用于复测。", "需選擇上次取證結束以後的獨立時段，目前時段不能用於複測。", "Use a window after the last observation. Earlier or overlapping windows cannot serve as retests."),
    method: L("采样或分析条件不同，不能直接复测。", "採樣或分析條件不同，不能直接複測。", "Sampling or screening rules changed. Automatic attachment is unavailable."),
    devices: L("测点组合有变化或不完整，请手动记录。", "測點組合有變化或不完整，請手動記錄。", "The sensor set changed or is missing. Record the retest manually."),
    partial: L("设备存在缺读，无法自动附上同口径复测，请手动记录。", "設備存在缺讀，無法自動附上同口徑複測，請手動記錄。", "Partial sensor coverage. Record a manual retest instead."),
    absent: L("暂无可用的同类复测指标，可手动记录。", "暫無可用的同類複測指標，可手動記錄。", "No matching retest metric. You can enter a manual note."),
    bad: L("工单资料缺失或无效，未保存。", "工單資料缺失或無效，未儲存。", "Incomplete or invalid work order. No changes saved."),
  };
  const metric = k => ({
    temp:L("温度","溫度","Temperature"), rh:L("湿度","濕度","Humidity"), watts:L("功率","功率","Power")
  })[k] || metrics[k]?.[0] || "";
  function describe(v) {
    const m = v.measure;
    if (!m) return "";
    if (m.type === "shift") return `${metric(v.column)} · ${L("最大偏差", "最大偏差", "Largest deviation")} ${m.value > 0 ? "+" : ""}${fmt(m.value,2)} ${metrics[v.column]?.[1] || ""} · n=${m.count} · ${stamp(m.start)} – ${stamp(m.end)}`;
    if (m.type === "deviceCoverage") return `${m.value}/${m.total} ${L("组设备指标完整", "組設備指標完整", "complete sensor-metric series")}`;
    if (m.type === "coverage") return `${L("时序覆盖", "時序覆蓋", "Time coverage")} ${fmt(m.value, 2)}% · ${L("空缺或无效值", "空缺或無效值", "Missing or invalid")} ${m.invalid} · ${L("断档", "斷檔", "Gaps")} ${m.gaps}`;
    if (["co2", "pm25"].includes(m.type)) {
      const unit = m.type === "co2" ? "ppm" : "µg/m³";
      const peak=v.method==="samples"&&m.count===3&&v.source.endsWith(" · HKT")
        ?L("初始三窗峰值","首三個時窗峰值","Peak in first three slots"):L("峰值", "峰值", "Peak");
      return `${peak} ${fmt(m.value, 2)} ${unit} · ${m.high}/${m.count} ${L("高于", "高於", "above")} ${fmt(m.limit, 2)} ${unit}`;
    }
    const [from, to, weekday] = m.schedule;
    const time = [from, to].map(n => String(n).padStart(2, "0") + ":00").join("–");
    const hours = (weekday ? L("周一至周五", "週一至週五", "Mon–Fri") : L("每日", "每日", "Daily")) + " " + time;
    const off = L("排程外", "排程外", "Off-hours") + " · ";
    if (m.type === "samplePower") return off + L("中位数", "中位數", "Median") + ` ${fmt(m.value, 2)} W · n=${m.count} · ${hours}`;
    if (m.type === "energy") return off + `${fmt(m.value, 3)} kWh · ${fmt(m.hours, 2)} h · ${hours}`;
    return off + `${fmt(m.value, 2)} h · ${hours}`;
  }
  return {
    source, describe, status: key => states[key], label: item => item.key === "shift"
      ? [metric(item.base.column), issue.shift].filter(Boolean).join(" · ")
      : Object.hasOwn(issue, item.key) ? issue[item.key] : item.title,
    error: reason => messages[reason] || messages.bad,
  };
}

function download(items, copy, L) {
  const columns = [
    L("工单", "工單", "ID"), L("来源", "來源", "Source"), L("房间或文件", "房間或檔案", "Room or file"),
    L("采集时区", "採集時區", "Observation zone"), L("核查项", "核查項", "Check"), L("序号", "序號", "Revision"),
    L("记录时间 HKT", "記錄時間 HKT", "Logged HKT"), L("状态", "狀態", "Status"), L("负责人", "負責人", "Owner"),
    L("复核日期 HKT", "複核日期 HKT", "Due HKT"), L("措施", "措施", "Action"), L("进展及依据", "進展及依據", "Evidence note"),
  ];
  const measures = [
    L("开始", "開始", "Start"), L("结束", "結束", "End"), L("测点", "測點", "Sensors"),
    L("不完整测点（有效窗 / 应有窗）", "不完整測點（有效窗 / 應有窗）", "Partial sensors (valid / expected)"), L("数据来源", "資料來源", "Provenance"),
    L("方法", "方法", "Method"), L("间隔 min", "間隔 min", "Step min"), L("指标", "指標", "Metric"),
    L("原始说明", "原始說明", "Source text"), L("取证时间 HKT", "取證時間 HKT", "Captured HKT"),
  ];
  const headers = [...columns, ...[L("初始", "初始", "Initial"), L("复测", "複測", "Retest")].flatMap(k => measures.map(v => k + " · " + v))];
  const blob = new Blob([caseCsv(items, { ...copy, headers })], { type:"text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${items[0].kind === "site" ? "ZB202" : items[0].kind}-work-orders-${hkDate()}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 4000);
}

export function openCases({ctx, kind, issueKey, show, L, changed, seedNote, investigation, fromAssistant=false}) {
  const copy = labels(L);
  const {status, label, error, describe} = copy;
  const title = L("跟进工单", "跟進工單", "Work orders") + " · " + copy.source[kind];
  const dialog = show(title, '<div class="dc-root"></div>');
  dialog.classList.add("dc-dialog");
  const root = $(".dc-root", dialog);
  const statusBadge = s => `<span class="dc-state" data-state="${s}">${status(s)}</span>`;
  const alert = text => `<p role="alert">${esc(text)}</p>`;
  function fallback(node,item,fields){
    const button=document.createElement("button");
    button.type="button";
    button.className="tw-button tw-button-small dc-fallback";
    button.textContent=L("下载本次未保存的草稿","下載這次未儲存的草稿","Download unsaved draft");
    button.onclick=()=>downloadHandover(item,copy,L,fields);
    node.append(button);
  }
  const reset = () => { root.parentElement.scrollTop = 0; };
  const dueText = item => overdue(item) ? L("已逾期", "已逾期", "Overdue") : L("复核", "複核", "Due");
  let filter = "active";

  function list(hint = "") {
    const {items, error: warning} = readCases(kind);
    if (warning) {root.innerHTML = alert(error(warning)); return;}
    const active = items.filter(isOpen).sort((a, b) => latest(a).due.localeCompare(latest(b).due) || latest(b).at - latest(a).at);
    const closed = items.filter(c => !isOpen(c)).sort((a,b) => latest(b).at - latest(a).at);
    const tabs = [
      ["active", L("待处理", "待處理", "Active"), active],
      ["overdue", L("逾期", "逾期", "Overdue"), active.filter(c => overdue(c))],
      ["done", L("已结单", "已結單", "Resolved"), closed],
    ];
    const rows = tabs.find(([key]) => key === filter)[2];
    root.innerHTML = `
      ${hint ? `<p class="dc-flash" role="status">${glyph("check-circle")} ${esc(hint)}</p>` : ""}
      ${fromAssistant?`<p role="status">${L("可在工单中记录现场对照。若需附上独立时段的复测，请在运行诊断中选择该时段。","可於工單內記錄現場比對。如需附上獨立時段的複測，請在運行診斷中選擇該時段。","Record a field comparison in the order. To attach a separate retest period, select it in Diagnostics.")}</p>`:
        !ctx ? `<p role="status">${L("暂未取得本期历史。可查看本机工单，待历史载入后重新打开即可附加复测数据。","暫未取得本期歷史。可查看本機工單，待歷史載入後重新開啟即可附加複測資料。","History unavailable. You can review local orders now. Reopen after history loads to attach retest data.")}</p>` : ""}
      <div class="dg-tabs">${tabs.map(([key,name,group]) => `<button type="button" data-filter="${key}" aria-pressed="${key===filter}">${name} · ${group.length}</button>`).join("")}</div>
      ${rows.map((item, i) => {
        const current = latest(item);
        return `<button type="button" class="dc-row" data-order="${i}">
          <span class="dc-space"><b>${esc(label(item))}</b>${statusBadge(current.status)}</span>
          <span class="dc-snip">${esc(current.action || item.base.detail || describe(item.base))}</span>
          <span class="dc-space"><small>#${shortId(item)} · ${esc(current.owner || L("待分配","待分配","Unassigned"))}</small>
          <small class="${overdue(item)?"dc-late":""}">${isOpen(item)?dueText(item)+" "+current.due:loggedTime(current.at)}</small></span>
          ${kind==="file"?`<small>${esc(item.scope)}</small>`:""}
        </button>`;
      }).join("") || `<p class="dc-empty">${glyph("clipboard-text")} ${!items.length ?
        L("打开核查清单中的问题，即可创建第一张跟进工单。", "開啟核查清單中的問題，即可建立第一張跟進工單。", "Select a finding in the checklist to create a work order.") :
        L("此列表暂无工单。", "此清單暫無工單。", "No work orders in this list.")}</p>`}
      <footer class="dc-space"><small>${L("仅存本浏览器，使用同一浏览器配置的人可见。不会上传或通知任何人。日期按香港时间。", "僅存此瀏覽器，使用同一瀏覽器設定檔的人可見。不會上傳或通知任何人。日期按香港時間。", "Saved only in this browser profile and visible to others using it. No upload or notifications. Dates in Hong Kong time.")}</small>
      ${items.length ? `<button type="button" class="tw-button tw-button-small" data-export>${glyph("download-simple")} ${L("全部工单 CSV", "全部工單 CSV", "All orders CSV")}</button>` : ""}</footer>`;
    root.querySelectorAll("[data-filter]").forEach(b => b.onclick = () => {
      filter = b.dataset.filter; list();
      $('[aria-pressed="true"]', root)?.focus({preventScroll:true});
    });
    root.querySelectorAll("[data-order]").forEach(b => b.onclick = () => edit(rows[Number(b.dataset.order)]));
    $("[data-export]", root)?.addEventListener("click", () => download(items, copy, L));
    reset();
  }

  function proof(v, name) {
    const method = v.method === "particleSamples" ? L("窗内抽样均值", "窗內抽樣均值", "Window sample means")
      : v.method === "samples" ? L("历史抽样", "歷史抽樣", "Historical samples")
      : v.method === "windows" ? L("窗口均值", "窗口均值", "Window means") : L("时点记录", "時點記錄", "Point readings");
    const unit = kind === "file" ? L("表内时间", "表內時間", "File time") : "HKT";
    const summary = describe(v);
    return `<div class="dc-proof">
      <span class="dc-space"><b>${name}</b><small>${method} · ${fmt(v.step, 2)} min</small></span>
      <span>${period(v)} ${unit}</span>
      ${v.sensors.length ? `<small>${esc(v.sensors.join(" · "))}</small>` : ""}
      ${line(summary || v.detail)}
      ${v.partial.length ? `<details><summary>${L("缺读明细", "缺讀明細", "Partial coverage")} · ${v.partial.length}</summary>
        <small>${L("有效窗 / 应有窗", "有效窗 / 應有窗", "Valid / expected")}</small>
        ${line(v.partial.join("\n"))}</details>` : ""}
      <details ${v.source.endsWith(" · HKT")?"open":""}><summary>${L("来源与原始说明", "來源與原始說明", "Source details")}</summary>
        ${summary && v.detail ? line(v.detail) : ""}
        <small>${esc(v.recorded==null?v.source:v.source.replace(/ · HKT$/,""))} ${v.recorded == null ? "" : " · " + loggedTime(v.recorded) + " HKT"}</small>
      </details>
    </div>`;
  }

  function history(item) {
    return `<details class="dc-history"><summary>${L("处理记录", "處理記錄", "History")} · ${item.events.length}</summary>
      ${[...item.events].reverse().map(e => `<article>
        <div class="dc-space"><b>${loggedTime(e.at)} HKT</b>${statusBadge(e.status)}</div>
        <small>${esc(e.owner || L("待分配","待分配","Unassigned"))} · ${L("复核日期", "複核日期", "Review date")} ${e.due}</small>
        ${line(e.action)}
        ${e.note ? `<div class="dc-log">${line(e.note)}</div>` : ""}
        ${e.observation ? proof(e.observation, L("复测时段", "複測時段", "Retest window")) : ""}
      </article>`).join("")}
    </details>`;
  }

  function edit(item, existing = false) {
    if (!item) { root.innerHTML = alert(error("bad")); return; }
    const creating = !item.id;
    const saved = latest(item);
    const closed = !creating && !isOpen(item);
    const review = !creating && !fromAssistant ? retest(item, ctx, kind) : null;
    const note = creating ? seedNote ?? ctx?.records?.[item.key]?.note ?? "" : "";
    const initial = saved?.status || "open";
    const due = saved?.due || hkDate(Date.now(), 1);
    const book = L("全部工单","全部工單","All orders");
    const fieldUnit=kind==="site"&&["pm25","co2","temp","rh"].includes(item.base.column)?metrics[item.base.column][1]:"";
    const addition=existing&&investigation?.order?.base;
    const extraNote=addition&&addition.detail!==item.base.detail&&addition.recorded>=(item.base.recorded??0)
      ?L("后续调查快照（未作独立复测）","後續調查快照（未作獨立複測）","Follow-up snapshot, not an independent retest")+" · "+loggedTime(addition.recorded)+" HKT\n"+addition.detail:"";
    const canAppend=extraNote&&!item.events.some(e=>e.note.includes(extraNote));
    root.innerHTML = `
      <div class="dc-space"><button type="button" class="dg-link" data-back>${glyph("caret-left")} ${book}</button>
        <small>${creating ? L("创建工单", "建立工單", "New work order") : "#" + shortId(item)}</small>
      </div>
      <h3>${esc(label(item))}</h3>
      ${kind==="site"?`<p class="dc-local">${L("仅存本浏览器，共用此浏览器的人可见。不会上传或通知任何人。结单只记录人工处理，读数恢复须另行确认。","僅存此瀏覽器，共用此瀏覽器的人可見。不會上傳或通知任何人。結單只記錄人手處理，讀數回復須另行確認。","Stored in this browser profile and visible to others using it. No upload or notification. Closing an order records manual follow-up only. Confirm sensor recovery separately.")}</p>`:""}
      ${kind==="file"?`<small>${esc(item.scope)}</small>`:""}
      ${existing?`<p role="status">${L("已打开对应工单，保留首次取证记录。","已開啟對應工單，保留首次取證記錄。","Existing work order found. Initial evidence retained.")}</p>`:""}
      ${proof(item.base, L("初始证据", "初始證據", "Initial evidence"))}
      ${canAppend?`<div class="dc-proof">${line(extraNote)}</div>`:""}
      ${creating ? "" : history(item)}
      ${!creating&&kind==="site"?`<div class="dc-space dc-handoff">
        <button type="button" class="tw-button tw-button-small" data-handover>${glyph("download-simple")} ${L("导出已保存的交接记录","匯出已儲存的交接紀錄","Export saved handover")}</button>
        ${closed?`<button type="button" class="tw-button tw-button-small" data-reopen>${L("重新跟进","重新跟進","Reopen")}</button>`:""}
      </div>`:""}
      <form class="dc-form">
        <label class="dc-wide">${L("状态", "狀態", "Status")}
          <select name="status">
            ${caseStates.map(s => `<option value="${s}" ${initial===s?"selected":""}>${closed && s==="open" ? L("重新跟进","重新跟進","Reopen") : status(s)}</option>`).join("")}
          </select>
        </label>
        <label>${L("负责人", "負責人", "Owner")}
          <input name="owner" autocomplete="off" maxlength="80" value="${esc(saved?.owner)}" placeholder="${L("姓名或岗位","姓名或崗位","Name or role")}">
        </label>
        <label>${L("复核日期", "複核日期", "Review date")} · HKT
          <input type="date" name="due" required value="${due}">
        </label>
        <label class="dc-wide">${L("跟进措施", "跟進措施", "Action")}
          <textarea name="action" rows="2" maxlength="1000" placeholder="${L("下一步由谁做什么？", "下一步由誰做甚麼？", "What needs to happen next?")}">${esc(saved?.action??(creating?investigation?.action:""))}</textarea>
        </label>
        ${review ? `<div class="dc-wide dc-attach">
          ${review.reason ? `<small>${error(review.reason)}</small>` : `
          <label><input type="checkbox" name="attach"> ${L("附上当前时段的复测指标", "附上目前時段的複測指標", "Attach this window as retest evidence")}</label>
          ${proof(review.observation, L("复测预览","複測預覽","Proposed retest"))}
          <small>${L("请核对运行条件和覆盖率。复测记录不能证明节能或归因。","請核對運行條件和覆蓋率。複測記錄不能證明節能或歸因。","Check operating conditions and coverage. Retests alone cannot verify savings or causality.")}</small>`}
        </div>` : ""}
        ${canAppend?`<label class="dc-wide"><input type="checkbox" name="appendCase"> ${L("将此次调查摘要附在进展中，保留初始证据","將這次調查摘要附於進度中，保留初始證據","Attach this snapshot to the update and preserve the original evidence")}</label>`:""}
        ${fieldUnit?`<details class="dc-wide dc-compare">
          <summary>${L("记录现场仪器对照（可选）","記錄現場儀器比對（選填）","Record an instrument comparison (optional)")}</summary>
          <small>${L("请在同一位置、同一时间抄录读数，并在下方写明结论。","請在同一位置、同一時間抄錄讀數，並於下方寫明結論。","Use co-located readings taken at the same time. Add your conclusion below.")}</small>
          <div class="dc-compare-fields">
            <label>${L("对照时间","比對時間","Measured")} · HKT<input name="checkAt" type="datetime-local"></label>
            <label>${L("参照仪器","參照儀器","Reference instrument")}<input name="checkDevice" type="text" maxlength="80" autocomplete="off"></label>
            <label>${L("现场测点","現場測點","Site sensor")} · ${fieldUnit}<input name="checkLocal" type="text" inputmode="decimal" maxlength="16" autocomplete="off"></label>
            <label>${L("参照读数","參照讀數","Reference")} · ${fieldUnit}<input name="checkReference" type="text" inputmode="decimal" maxlength="16" autocomplete="off"></label>
          </div>
        </details>`:""}
        <label class="dc-wide"><span data-note-label></span>
          <textarea name="note" rows="3" maxlength="1400" placeholder="${L("记录现场检查、复测时间与结果，或排除原因。","記錄現場檢查、複測時間與結果，或排除原因。","Record the site check, retest time and findings, or reason for ruling this out.")}">${esc(note)}</textarea>
        </label>
        <p class="dc-wide" role="alert" hidden></p>
        <footer class="dc-wide dc-space"><small>${L("仅保存在本浏览器，不会自动通知负责人。", "只儲存在此瀏覽器，不會自動通知負責人。", "Saved in this browser. No notifications are sent.")}</small>
          <div class="dg-actions"><button type="submit" class="tw-button tw-button-small">${glyph(creating?"plus":"check")}
            ${creating ? L("创建工单","建立工單","Create order") : L("保存进展","儲存進度","Save update")}
          </button></div>
        </footer>
      </form>`;
    $("[data-back]",root).onclick = () => list();
    const form = $(".dc-form",root);
    const fields = form.elements;
    const target = $('[role="alert"]', form);
    const submit = $('button[type="submit"]', form);
    form.addEventListener("input",()=>{
      if(!target.hidden){target.hidden=true;target.textContent="";}
    });
    const sync = () => {
      const finishing = ["closed","dismissed"].includes(fields.status.value);
      fields.note.required = finishing;
      $("[data-note-label]", form).textContent = finishing
        ? L("结单依据（必填）","結單依據（必填）","Closing evidence (required)")
        : L("进展记录","進度記錄","Progress note");
    };
    fields.status.onchange = sync;
    $("[data-handover]",root)?.addEventListener("click",()=>downloadHandover(item,copy,L));
    $("[data-reopen]",root)?.addEventListener("click",()=>{
      fields.status.value="open";sync();submit.focus();
    });
    sync();
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      if(fields.note.required&&!fields.note.value.trim()){
        target.textContent=error("evidence");target.hidden=false;fields.note.focus();return;
      }
      const checked=comparisonRecord(item.base.column,{
        at:fields.checkAt?.value,device:fields.checkDevice?.value,local:fields.checkLocal?.value,
        reference:fields.checkReference?.value,note:fields.note.value,
      },L);
      if(checked.error){
        $(".dc-compare",form).open=true;
        target.textContent=error(checked.error);target.hidden=false;
        target.scrollIntoView({block:"nearest"});return;
      }
      submit.disabled = true;
      const change = {
        status: fields.status.value, owner: fields.owner.value, due: fields.due.value,
        action: fields.action.value, note: [checked.note.trim(),fields.appendCase?.checked?extraNote:""].filter(Boolean).join("\n\n"),
        observation: fields.attach?.checked ? review.observation : null,
      };
      // Serialise same-origin writers where supported. saveCase also checks
      // the revision read by this dialog before accepting the update.
      const write = () => saveCase(item, change);
      let result;
      try {
        result = navigator.locks?.request ? await navigator.locks.request("zb202-cases-" + kind, write) : write();
      } catch { result = {error:"write"}; }
      submit.disabled = false;
      if (result.error) {
        target.textContent = error(result.error); target.hidden = false;
        if(kind==="site"&&["blocked","corrupt","write","conflict"].includes(result.error))fallback(target,item,change);
        target.scrollIntoView({block:"nearest"});
        return;
      }
      changed?.();
      if(kind==="site")emit("assistant-cases-changed");
      filter = isOpen(result.item) ? "active" : "done";
      list(L("已保存在本机","已儲存在本機","Saved locally") + " · #" + shortId(result.item));
    };
    reset();
  }

  if (!issueKey&&!investigation) return list();
  const {items, error: warning} = readCases(kind);
  if (warning) {
    root.innerHTML = alert(error(warning));
    if(investigation)fallback(root,investigation.order,{action:investigation.action});
    return;
  }
  const candidate = investigation?.order||prepareCase(ctx, kind, issueKey);
  const found = candidate && matchCase(items, candidate);
  edit(found || candidate, Boolean(found));
}

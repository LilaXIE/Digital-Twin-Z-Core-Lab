import { dateTime, clockTime, getLang } from "../i18n.js";
import { emit, on, ui, settings } from "../state.js";
import { data, provider } from "../data/store.js";
import { bridgeUrl } from "../../shared/bridge-url.js";
import { sourceHash } from "../data/forecast-ledger.js";
import { activityReview, attestActivity, collectActivity, freezeActivity, readActivities, recordLimit, writeActivities } from "../data/activity-records.js";
import { downloadCsv } from "./export.js";

if (import.meta.env?.MODE) void import("../styles/activity-records.css");

const L = (zh,hant,en) => ({zh,"zh-Hant":hant,en})[getLang()] ?? en;
const fmt = n => Number.isFinite(n) ? String(+n.toFixed(1)) : "—";
const iso = n => n ? new Date(n).toISOString() : "";
const live = () => !settings.demo && !ui.replay && data().kind === "live";
const title = p => dateTime(p.start)+"–"+clockTime(p.end)+" HKT · "+p.people+" "+L("人","人","people");
const method = p => ({
  fixed:L("固定风量","固定風量","Fixed airflow"),
  feedback:L("比例反馈","比例回饋","Proportional feedback"),
  planned:L("现场算法重算","現場算法重算","Site solver replay"),
  hybrid:L("负荷校正预测控制","負荷校正預測控制","Load-corrected control"),
  optimized:L("预算内优化","預算內優化","Within-budget search")
})[p.method];
const button = (key,label,attrs="") => `<button type="button" data-ar="${key}" ${attrs}>${label}</button>`;
let host, input, key, store, selected, deleting, note, expanded = false, busy = false;

function status(key) {
  return {
    pending:L("待入场","待進場","Upcoming"),
    running:L("进行中","進行中","In progress"),
    missing:L("待补实测","待補實測","Awaiting readings"),
    partial:L("时段覆盖不全","時段覆蓋不全","Partial coverage"),
    unchecked:L("待确认现场条件","待確認現場條件","Check conditions"),
    paired:L("已按时窗对照","已按時窗對照","Windows paired"),
    different:L("实际条件有变","實際條件有變","Conditions differ"),
    error:L("本机记录无法读写。请检查浏览器存储权限。","本機記錄無法讀寫。請檢查瀏覽器儲存權限。","Local records unavailable. Check browser storage permissions."),
    invalid:L("当前方案已更新或过期，请刷新后重试。","目前方案已更新或過期，請重新整理後重試。","Plan changed or expired. Refresh and try again."),
    saved:L("已保存至此浏览器，未预约或控制设备。","已儲存至此瀏覽器，未預約或控制設備。","Saved on this browser. No booking or control action."),
    duplicate:L("已保存这份方案。","已儲存這份方案。","This plan is already saved."),
    limit:L("已存满 24 份。请先导出并删除旧方案。","已存滿 24 份。請先匯出並刪除舊方案。","24 plans saved. Export and remove older plans first."),
    retry:L("未取得更完整的时窗，请稍后再试。","未取得更完整的時窗，請稍後再試。","No additional coverage. Try again later."),
    archived:L("已移除此记录。","已移除此記錄。","Removed from this browser."),
    updated:L("已补充房间实测记录。","已補充房間實測記錄。","Room readings added.")
  }[key] ?? "";
}

function exportRecord(row) {
  const p = row.plan, e = row.evidence, review = activityReview(row);
  const header = ["scope","frozen_utc","schedule_issue_utc","forecast_issue_utc","start_utc","end_utc","requested_min",
    "simulated_method","people","attendance_as_planned","air_as_planned","target_ppm","limit_ppm","initial_source","initial_ppm","outdoor_ppm",
    "generation_lps_person","nominal_lps_each_min","flow_uncertainty","nominal_3_volume_peak_ppm","stress_peak_ppm",
    "covered_min","source","source_through_utc","read_utc","window_end_utc","window_min",
    "model_mean_low_ppm","model_mean_high_ppm","observed_room_ppm","observed_above_target"];
  const rows = review.points.map(pt=>["window_comparison_only",iso(row.saved),iso(p.issue),iso(p.forecast),iso(p.start),iso(p.end),
    p.requestedMinutes,p.method,p.people,row.attendance,row.air,p.target,p.limit,p.source,p.initial,p.a.outdoorPpm,p.a.generationLpsPerPerson,
    p.flow.join(" "),p.uncertainty,p.peak,p.worst,review.minutes,
    !e?"":e.kind==="room"?"room_means_median_min3":"forecast_history_measured_consensus",
    iso(e?.through),iso(e?.received),iso(pt.t),review.step,pt.low,pt.high,pt.actual,pt.actual==null?null:pt.actual>p.target]);
  downloadCsv("ZB202-review-"+row.saved+".csv",header,rows);
}

function choice(row, field, label) {
  const list = [["unknown",L("未核实","未核實","Unverified")],["yes",L("一致","一致","Matched")],["no",L("有变化","有變化","Different")]];
  return `<label>${label}<select data-ar="${field}">${list.map(([k,v])=>`<option value="${k}" ${k===row[field]?"selected":""}>${v}</option>`).join("")}</select></label>`;
}

function comparison(row,review) {
  const {plan:p,evidence:e} = row;
  const {minutes,points,step,actualMax,outside,full,matched,deviation} = review;
  // A 20-minute fallback cannot fill the edge of a 45-minute activity.
  const grid = 20*60000;
  const possible = (Math.floor(p.end/grid)-Math.ceil(p.start/grid))*20;
  const withinRange = Date.now()-p.start < 48*3600000 && possible > minutes;
  const observe = e ? `<div class="ar-line">
      <b>${L("实测窗最高值","實測窗最高值","Highest observed window")} ${fmt(actualMax)} ppm</b>
      <span>${L("超目标","超目標","Over target")} ${outside} / ${minutes/step} · ${L("覆盖","覆蓋","Coverage")} ${minutes}/${p.flow.length} min</span></div>
    <table><thead><tr><th>${step} min · HKT</th><th>${L("模型均值范围","模型均值範圍","Model means")}</th><th>${L("实测","實測","Observed")} · ppm</th></tr></thead>
    <tbody>${points.map(pt=>`<tr><td>${clockTime(pt.t-step*60000)}–${clockTime(pt.t)}</td><td>${fmt(pt.low)}–${fmt(pt.high)}</td><td>${fmt(pt.actual)}</td></tr>`).join("")}</tbody></table>
    <p>${e.kind==="forecast" ?
      L("预测服务的实测历史，有新读数的时窗才计入。房间汇总可含上次读数。","預測服務的實測歷史，有新讀數的時窗才計入。房間彙總可含上次讀數。","Forecast service history. Windows require new observations. The room aggregate can include recent held readings.") :
      L("房间历史，至少三个测点的时窗均值取中位数。","房間歷史，至少三個測點的時窗均值取中位數。","Room history. Median of at least three sensor means.")} ${dateTime(e.received)} HKT</p>` : "";
  const caveat = !full ? L("只比较完整时窗。缺测及跨越活动边界的部分不计入。","只比較完整時窗。缺測及跨越活動邊界的部分不計入。","Only complete windows inside the activity count. Gaps remain unverified.") :
    !matched ? L("请核实现场条件。条件不同或未知时，只作同期观察。","請核實現場條件。條件不同或未知時，只作同期觀察。","Verify conditions. Different or unknown conditions allow observation only.") :
    L("按手动确认的条件对照三种容积的均值。","按手動確認的條件對照三種容積的均值。","Three volume means compared under self-reported conditions.");
  const retry = !full && withinRange ? button("fetch",busy ?
    L("补查中…","補查中…","Checking…") : L("补查房间历史","補查房間歷史","Check room history"),
    busy || !data().connection.connected || data().roomHistoryLoading?"disabled":"") : "";
  const assessment = review.state!=="paired" ? "" : !deviation ?
    L("各时窗实测均在模型均值范围内。","各時窗實測均在模型均值範圍內。","Every observation lies inside its model range.") :
    clockTime(deviation.t-step*60000)+"–"+clockTime(deviation.t)+" HKT · "+
      (deviation.delta>0 ? L("最大偏差高于模型上沿","最大偏差高於模型上沿","Largest deviation above the model range") :
        L("最大偏差低于模型下沿","最大偏差低於模型下沿","Largest deviation below the model range"))+
      " "+(Math.abs(deviation.delta)<.1?"&lt;0.1":fmt(Math.abs(deviation.delta)))+" ppm";
  return `<div class="ar-choices">
    ${choice(row,"attendance",L("人数和时段","人數及時段","Group and timing"))}
    ${choice(row,"air",L("实测新风曲线","實測鮮風曲線","Measured airflow"))}
    </div>${observe}
    ${assessment?`<b>${assessment}</b>`:""}
    <p>${caveat} ${L("窗值无法证明瞬时达标或节能。","窗值無法證明瞬時達標或節能。","Window values cannot verify instantaneous compliance or savings.")}</p>
    ${retry}`;
}

function detail(row) {
  const p = row.plan, review = activityReview(row);
  const upcoming = ["pending","running"].includes(review.state);
  const changed = [row.attendance,row.air].includes("no");
  const label = changed ? "different" : review.state;
  const title = L("名义风量下三种容积峰值","名義風量下三種容積峰值","Peak across volumes at nominal flow");
  const conditions = p.worst !== null ? " · "+L("压力测试","壓力測試","Stress")+" "+fmt(p.worst)+" ppm" : "";
  const segments = [];
  for (const q of p.flow) {
    if (segments.at(-1)?.q === q) segments.at(-1).min++;
    else segments.push({q,min:1});
  }
  return `<div class="ar-detail">
    <div class="ar-line"><b>${status(label)}</b><span>${L("封存于","封存於","Saved")} ${dateTime(row.saved)} HKT</span></div>
    <p>${method(p)} · ${title} <b>${fmt(p.peak)} ppm</b>${conditions} · ${L("目标","目標","Target")} ≤ ${fmt(p.target)} ppm</p>
    <p>${L("新风","鮮風","Air")} ±${fmt(p.uncertainty*100)}% · ${segments.map(x=>fmt(x.q)+" L/s × "+x.min+" min").join(" → ")}</p>
    ${upcoming ? `<p>${L("结束后打开本页，自动对照近 12 小时的 10 分钟实测历史。可补查近 48 小时的 20 分钟房间历史。","結束後開啟本頁，自動對照近 12 小時的 10 分鐘實測歷史。可補查近 48 小時的 20 分鐘房間歷史。","Return after the meeting to compare 10-minute readings from the past 12 hours. Room history provides 20-minute windows for up to 48 hours.")}</p>` : comparison(row,review)}
    <div class="ar-actions">${button("csv",L("导出复核单","匯出覆核單","Export review")+" · CSV")}
      ${deleting===row.saved ? button("cancel",L("取消","取消","Cancel"))+button("confirm",L("确认删除","確認刪除","Confirm removal")) :
        button("remove",L("删除此记录","刪除此記錄","Remove record"))}</div></div>`;
}

function list() {
  return key && store ? readActivities(store,key) : null;
}

function commit(rows) {
  if (!writeActivities(store,key,rows)) { note="error"; return false; }
  emit("activity-records-changed");
  return true;
}

function draw() {
  if (!host?.isConnected) return;
  const rows = list();
  // The parent owns container visibility when switching between the
  // prospective planner and the separate, current policy trial.
  if (!live() || (!input && !rows?.length && !note)) {
    host.replaceChildren();
    return;
  }
  const active = rows?.find(r=>r.saved===selected) ?? rows?.[0];
  selected=active?.saved;
  const content = `<section class="ar-log"><div class="ar-line"><div>
    <b>${L("会后复核","會後覆核","After the meeting")}</b>
    <p>${L("仅保存在此浏览器，按实测时窗对照 CO₂。","僅保存在此瀏覽器，按實測時窗對照 CO₂。","Browser only. Compare CO₂ with measured windows.")}</p></div>
    <div class="ar-actions">${rows?.length ? button("toggle",L("记录","記錄","Records")+" · "+rows.length,`aria-expanded="${expanded}"`) : ""}
    ${input ? button("save",L("封存所选方案","封存所選方案","Save for review"),!rows || !data().connection.connected?"disabled":"") : ""}</div></div>
    <p role="status">${status(rows?note:key===undefined?"":"error")}</p>
    ${active && expanded ? `<select data-ar="select" aria-label="${L("已保存方案","已儲存方案","Saved plan")}">${rows.map(r=>`<option value="${r.saved}" ${r===active?"selected":""}>${title(r.plan)} · ${method(r.plan)} · ${fmt(r.plan.peak)} ppm</option>`).join("")}</select>${detail(active)}` : ""}
    </section>`;
  if (host.firstChild?.arHtml===content) return;
  const focus=host.contains(document.activeElement) && document.activeElement.dataset.ar;
  host.innerHTML=content;
  host.firstChild.arHtml=content;
  if (focus) host.querySelector(`[data-ar="${focus}"]`)?.focus({preventScroll:true});
}

function collect() {
  const rows = live() && list();
  if (!rows?.length) return false;
  const now = Date.now();
  const current = rows.map(r=>collectActivity(r,data(),now));
  return current.some((r,i)=>r!==rows[i]) && commit(current);
}

async function interact(event) {
  const action = event.target.closest("[data-ar]");
  if (!action || !live() || event.type!== (action.tagName==="SELECT"?"change":"click")) return;
  const rows=list(), k=action.dataset.ar;
  if (!rows) return;
  const row=rows.find(r=>r.saved===selected);
  note=null;
  if (k==="save") {
    const next = freezeActivity(input,data());
    const same = next && rows.find(r=>JSON.stringify(r.plan)===JSON.stringify(next.plan));
    if (!next) note="invalid";
    else if (same) { note="duplicate"; selected=same.saved; expanded=true; }
    else if (rows.length>=recordLimit) note="limit";
    else if (commit([next,...rows])) { note="saved"; selected=next.saved; expanded=true; }
  } else if (k==="toggle") expanded=!expanded;
  else if (k==="select") selected=Number(action.value);
  else if (row) {
    if (k==="csv") exportRecord(row);
    if (k==="confirm" && deleting===row.saved && commit(rows.filter(r=>r!==row))) note="archived";
    if (k==="attendance" || k==="air") commit(rows.map(r=>r===row?attestActivity(r,k,action.value):r));
    if (k==="fetch" && !busy && data().connection.connected && !data().roomHistoryLoading) {
      busy=true; draw();
      try {
        const packet=await provider()?.requestRoomHistory?.(48,20);
        if (live() && packet) collect();
        const current=list()?.find(r=>r.saved===row.saved);
        if (live() && selected===row.saved && current && note!=="error")
          note=activityReview(current).minutes>activityReview(row).minutes?"updated":"retry";
      } catch { note="retry"; }
      finally { busy=false; }
    }
  }
  deleting=k==="remove" ? selected : null;
  draw();
}

// One meeting panel per twin. Retain the selected record through parent
// redraws, while allowing access after the next forecast becomes unavailable.
export function renderActivityRecords(container, payload) {
  if (!container) return;
  if (host!==container) {
    host?.removeEventListener("click",interact);
    host?.removeEventListener("change",interact);
    host=container;
    host.addEventListener("click",interact);
    host.addEventListener("change",interact);
  }
  input=payload;
  draw();
}

async function init() {
  try {
    const source=await sourceHash(bridgeUrl(),globalThis.crypto?.subtle);
    if (source) { store=window.localStorage; key="zb202:activity:1:"+source; }
  } catch { /* Browser storage or crypto unavailable. */ }
  if (!list()) key=null;
  collect(); draw();
}

if (typeof window!=="undefined") {
  on("activity-records-open",()=>{
    expanded=true;
    draw();
    host?.scrollIntoView({block:"center",behavior:"instant"});
  });
  on("data",({kind}={})=>{
    if (["forecast","room-history","dataset","connection"].includes(kind)) { collect(); draw(); }
  });
  window.addEventListener("storage",event=>{
    if (!event.key || event.key===key) { deleting=null; note=null; draw(); }
  });
  void init();
}

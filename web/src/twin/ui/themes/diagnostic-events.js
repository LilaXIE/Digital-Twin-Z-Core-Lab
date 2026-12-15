// A time is the start of a recorded HK window. The chart, record and BIM
// selection all use that same number, including when the window has gaps.
import { stamp, fmt, metrics } from "../../../review/findings.js";
import { readingText } from "../../../review/diagnostic-summary.js";
import { escapeHtml as esc } from "../dom.js";

const chosen = new WeakMap();
const openDetails = new WeakSet();
const kinds=["change","level","baseline"];
const valid=Number.isFinite;
export function focusEvent(timeline,index) {
  const e=timeline?.events?.[index];
  if(!e)return null;
  chosen.set(timeline,e);
  return e.start;
}
export function toggleEventDetails(timeline,open) {
  if(!timeline)return;
  if(open)openDetails.add(timeline);
  else openDetails.delete(timeline);
}
export function eventAt(timeline) {
  return chosen.get(timeline)||timeline.firstChange||timeline.firstCrossing||timeline.firstSustained||timeline.latest;
}

export function eventPanel(timeline,L) {
  if(!timeline?.comparable)return "";
  const {key,events,weekend,rules,stepMinutes}=timeline;
  const active=eventAt(timeline);
  const unit=metrics[key][1];
  const reading=n=>readingText(key,n)+" "+unit;
  const labels={
    change:L("局部变化","局部變化","Local shift"),
    level:L("越过参考线","超出參考線","Limit"),
    baseline:L("同刻偏离","同刻偏離","Time-slot shift")
  };
  const state={
    open:L("未确认恢复","未確認恢復","No confirmed return"),
    recovered:L("已回到范围内","已回到範圍內","Back in range"),
    interrupted:L("记录中断","紀錄中斷","Interrupted")
  };
  const breaks={
    gap:L("数据断档","資料缺口","Data gap"),
    devices:L("测点组合变化","測點組合變化","Sensors changed"),
    reference:L("缺少可比参照","缺少可比參照","Reference missing"),
    short:L("只回到范围内一次","僅回到範圍內一次","Only one return"),
    reversal:L("偏离方向改变","偏離方向改變","Direction reversed")
  };
  const left={
    window:L("首窗已偏离，起点未知","首窗已偏離，起點未明","Already outside at the first window"),
    gap:L("断档后已偏离","缺口後已偏離","Outside after gap"),
    devices:L("测点变化后已偏离","測點變化後已偏離","Outside after sensor change"),
    reference:L("此前无参照，起点未知","此前無參照，起點未明","No earlier reference")
  };
  const name=L("事件追踪","事件追蹤","Event history");
  const group=k=>events.filter(ev=>ev.kind===k);
  const index=e=>events.indexOf(e);
  const options=kinds.filter(k=>k==="baseline"?timeline.sampled:k!=="level" || timeline.low!=null || timeline.high!=null)
    .map(k=>{
      const entries=group(k);
      const first=k==="level"?timeline.firstCrossing||entries[0]:entries[0];
      const missing=(k==="baseline"&&!timeline.matched)||(k==="change"&&!timeline.local);
      const count=missing?L("不足","不足","N/A"):entries.length;
      return `<button type="button" data-signal="${index(first)}" aria-pressed="${active?.kind===k}" ${entries.length?"":"disabled"}>
        <span>${labels[k]}</span><small>${count}</small></button>`;
    }).join("");
  const coverage=weekend.comparable? `<div class="dg-event-coverage">
    <strong>${L("周末可比窗口","週末可比時窗","Comparable weekend windows")}</strong>
    <span>${L("局部","局部","Local")} <b>${weekend.local} / ${weekend.comparable}</b></span>
    ${timeline.sampled?`<span>${L("同刻","同刻","Same slot")} <b>${weekend.matched} / ${weekend.comparable}</b></span>`:""}
    </div>${timeline.sampled&&weekend.matched===0?`<p>${L("周末同刻样本不足，不能据此判断是否异常。","週末同刻樣本不足，不能據此判斷有否異常。","Too few matching weekends to assess same-slot deviations.")}</p>`:""}`:"";
  const summaryText=L("核对规则与样本","核對規則及樣本","Rules and samples");
  const refInfo=active?.kind==="change"?L("对照首窗前的连续读数","對照首窗前的連續讀數","Contiguous prior readings")+
    " · "+stamp(active.referenceStart)+" – "+stamp(active.referenceEnd-stepMinutes*60000):
    active?.kind==="baseline"?L("首窗的同刻样本","首窗的同刻樣本","Prior matching slots")+" · "+(active.referenceTimes||[]).map(stamp).join(" / "):"";
  const refDetails=active?.center!=null?`<p>${refInfo}</p><p>${L("中位数","中位數","Median")} ${fmt(active.center,2)} · MAD ${fmt(active.mad,2)} · n = ${active.n}</p>`:"";
  const rulesContent=`<details data-event-details ${openDetails.has(timeline)?"open":""}><summary>${summaryText}</summary>
      ${refDetails}
      ${active?`<p>${esc(active.ids.split("|").join(" · "))}</p>`:""}
      <p>${L("局部参照取此前连续 18 窗的中位数，偏离需超过下限和 4.5 倍 MAD。","局部參照取此前連續 18 窗中位數，偏離需超過下限及 4.5 倍 MAD。","Local basis uses the previous 18 consecutive windows. A change must exceed both the floor and 4.5 × MAD.")} ${L("下限","下限","Floor")} ${timeline.floor} ${key==="rh"?L("个百分点","個百分點","pp"):unit}</p>
      ${timeline.sampled?`<p>${L("同刻比较要求至少 4 个同类日、同一时刻、同一组测点，偏离需同时超过下限和 3 倍 MAD。","同刻比較需至少 4 個同類日、同一時刻、同一組測點，偏離需同時超過下限及 3 倍 MAD。","Time-slot comparisons require four prior weekdays or weekend days with the same sensors and time. Departure must exceed both the floor and 3 × MAD.")}</p>`:""}
      <p>${L("连续 3 窗确认偏离，连续 2 窗回到范围内确认恢复。窗口时间不代表现场变化的准确时刻或持续时长。","連續 3 窗確認偏離，連續 2 窗回到範圍內確認恢復。時窗無法確定實際變化時刻或持續時間。","Three consecutive departures confirm a signal. Two consecutive returns confirm recovery. Window starts do not establish onset or duration.")}</p>
    </details>`;
  let body="";
  if(active){
    const k=active.kind;
    const list=group(k);
    const num=list.indexOf(active);
    const adjacent=(dir,icon,label)=>`<button type="button" data-signal="${index(list[num+dir])}" aria-label="${label}" ${list[num+dir]?"":"disabled"}><i class="ph ph-caret-${icon}" aria-hidden="true"></i></button>`;
    const line=(label,t,v,sub="")=>!valid(t)?"":`<button type="button" data-at="${t}" data-event-point><span>${label}</span><time>${stamp(t)}</time><b>${reading(v)}</b>${sub?`<small>${sub}</small>`:""}</button>`;
    const boundary=(active.sign>0?"&gt; ":"&lt; ")+fmt(active.limit,2)+" "+unit;
    const endLabel=active.status==="interrupted" ? breaks[active.reason]||state.interrupted : state[active.status];
    const before=!active.left&&valid(active.before)?line(L("前一窗","前一窗","Prior"),active.before,active.beforeValue):"";
    const peak=active.peak!==active.start&&active.peak!==active.confirmed?line(L("最大偏离","最大偏離","Largest gap"),active.peak,active.peakValue):"";
    const confirm=valid(active.confirmed)?line(L("连续确认","連續確認","Confirmed"),active.confirmed,active.confirmedValue):"";
    const last=active.last!==active.peak&&active.last!==active.confirmed?line(L("末次偏离","末次偏離","Last outside"),active.last,active.lastValue):"";
    body=`<div class="dg-event-meta"><strong>${labels[k]} · ${num+1} / ${list.length}</strong><span>${boundary}</span>
      ${list.length>1?`<nav>${adjacent(-1,"left",L("上一段","上一段","Previous event"))}${adjacent(1,"right",L("下一段","下一段","Next event"))}</nav>`:""}</div>
      <div class="dg-event-points">${before}
        ${line(L("首个证据","首個證據","First seen"),active.start,active.startValue,left[active.leftReason])}
        ${confirm}${peak}${last}
        ${line(L("首次回到范围内","首次回到範圍內","Returned"),active.recovered,active.recoveredValue)}
        ${line(L("恢复确认","恢復確認","Recovered"),active.recoveryConfirmed,active.recoveryConfirmedValue)}
      </div>
      <p>${active.count} ${L("个偏离窗口","個偏離時窗","outside windows")} · ${active.count<rules.confirmN?L("未达连续确认条件 · ","未達連續確認條件 · ","Below confirmation count · "):""}${endLabel}</p>`;
  }else body=`<p>${L("未发现符合现有规则的事件。","未發現符合現有規則的事件。","No events under these screening rules.")}</p>`;
  return `<section class="dg-event" aria-label="${name}">
    <header><h3>${name}</h3><small>${stepMinutes} min · ${L("窗口起点","時窗起點","Window start")} HKT</small></header>
    <div class="dg-event-types" role="group" aria-label="${name}">${options}</div>
    ${body}
    ${timeline.sampled?`<p>${L("同刻可比窗口","同刻可比時窗","Matching time slots")} · ${timeline.matched} / ${timeline.comparable}</p>`:""}
    ${coverage}${rulesContent}
  </section>`;
}

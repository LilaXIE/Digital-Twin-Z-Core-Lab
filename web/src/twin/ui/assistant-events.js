// The assistant's answer and link use the same snapshot and thresholds as
// the diagnostic chart. No intermediate prose or numbers come from a model.
import { getLang } from "../i18n.js";
import { metrics, stamp, fmt } from "../../review/findings.js";
import { readingText } from "../../review/diagnostic-summary.js";

const L=(s,t,e)=>({zh:s,"zh-Hant":t,en:e})[getLang()] || e;
const labels=()=>({
  co2:"CO₂",pm25:"PM₂.₅",temp:L("温度","溫度","Temperature"),rh:L("湿度","濕度","Humidity"),
  watts:L("插座功率","插座功率","Plug load")
});
const isValid=Number.isFinite;

function response(key) {
  return {mode:"events",cards:[],actions:[],sources:[],followups:key==="pm25"?["particle","guard"]:["brief","accuracy"]};
}

export function summarizeEvents({timeline,days}) {
  const {key,events,comparable,stepMinutes,periodStart,periodEnd}=timeline;
  const result=response(key);
  const read=v=>readingText(key,v)+" "+metrics[key][1];
  const name=labels()[key];
  const confirmed=e=>isValid(e.confirmed);
  const sustained=kind=>events.find(e=>e.kind===kind && confirmed(e));
  const change=sustained("change");
  const threshold=sustained("level");
  const baseline=sustained("baseline");
  const pulse=change||threshold||baseline||timeline.firstChange||timeline.firstCrossing||timeline.latest;
  const tips=[];
  const duration=days+L(" 天"," 天"," days");
  const add=(text)=>tips.push(text);
  const expected=Math.round((periodEnd-periodStart)/60000/stepMinutes);
  add(name+" · "+duration+" · "+stamp(periodStart)+" – "+stamp(periodEnd)+" HKT");
  if(!comparable)add(L("没有可比窗口，无法判断变化。","沒有可比時窗，無法判斷變化。","No comparable windows. A change cannot be assessed."));
  else if(!change&&!threshold&&!baseline)add(events.length?
    L("只有零散偏离，没有连续三窗确认的变化。","只有零星偏離，沒有連續三窗確認的變化。","Departures did not persist for three successive windows."):
    L("在可比窗口内未找到符合规则的变化。","可比時窗內未找到符合規則的變化。","No changes matched the rules in comparable windows."));
  const describe=(e,title)=>{
    if(!e)return;
    const time=L("首次记录","首次紀錄","First seen");
    const pieces=[title,time+" "+stamp(e.start)+" · "+read(e.startValue)];
    if(e.left)pieces.push(L("起点未知","起點未知","Onset unknown"));
    if(e.kind==="change")pieces.push(L("此前中位数","此前中位數","Prior median")+" "+read(e.center));
    if(e.kind==="level")pieces.push(L("参考线","參考線","Reference")+" "+fmt(e.limit,2)+" "+metrics[key][1]);
    pieces.push(L("连续确认","連續確認","Confirmed")+" "+stamp(e.confirmed));
    if(isValid(e.recoveryConfirmed))pieces.push(L("确认恢复","確認恢復","Recovery confirmed")+" "+stamp(e.recoveryConfirmed));
    else if(e.status==="interrupted")pieces.push(L("证据中断","證據中斷","Evidence interrupted"));
    else pieces.push(L("未确认恢复","未確認恢復","No confirmed return"));
    add(pieces.join(" · "));
  };
  describe(change,L("局部变化","局部變化","Local shift"));
  describe(threshold,L("越过参考线","超出參考線","Outside reference"));
  if(!threshold&&!change)describe(baseline,L("同刻偏离","同刻偏離","Same-slot shift"));
  if(events.some(e=>e.kind==="level" && confirmed(e) && e!==threshold))
    add(L("还有后续越线事件，请逐段核对。","另有後續越線事件，請逐段核對。","Later crossings are available in the event list."));
  if(key==="pm25")add(L("仅 AM308-01 有 PM₂.₅ 记录，需独立复核。","僅 AM308-01 有 PM₂.₅ 紀錄，須獨立覆核。","Only AM308-01 reports PM₂.₅. Independent confirmation is needed."));
  add(L("时间标记为窗口起点，实际变化时刻与原因尚不能确定。","時間標記為時窗起點，實際變化時間及原因尚未確定。","Times mark window starts. Physical onset and cause remain unknown."));
  result.sources.push({label:"ZB202 · "+stepMinutes+" min · "+L("末次抽样","末次抽樣","Last samples")+" · "+comparable+" / "+expected});
  if(timeline.weekend.comparable&&!timeline.weekend.matched)result.sources.push({label:L("周末同刻样本不足","週末同刻樣本不足","Too few matching weekends")});
  result.text=tips.join("\n\n");
  result.actions.push({label:name+" · "+L("查看原图与测点","查看原圖及測點","Inspect chart & sensors"),
    kind:"diagnostic",metric:key,days,at:pulse?.start,signal:pulse?.kind});
  return result;
}

export async function answerEvents(request,signal,onProgress) {
  const {metric,days}=request;
  const {reviewForAssistant}=await import("./themes/diagnostics.js");
  try {
    const review=await reviewForAssistant(metric,days,signal,onProgress);
    if(!review?.timeline)throw new Error("No traceable history");
    const result=summarizeEvents({timeline:review.timeline,days});
    // This private action object is never serialized or sent back to the
    // remote planner. Keep the very snapshot the user is reading.
    result.actions[0].snapshot=review.snapshot;
    return result;
  } catch(error) {
    if(signal.aborted)throw error;
    return {...response(metric),text:L("未取得完整的现场历史。请在实时模式连接 ZB202 后重试。","未能取得現場歷史。請在即時模式連接 ZB202 後重試。","Site history unavailable. Reconnect to live ZB202 and try again.")};
  }
}

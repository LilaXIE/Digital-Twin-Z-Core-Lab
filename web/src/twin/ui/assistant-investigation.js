// One read-only case, prepared from the same diagnostic event and observed
// samples as the panels. No generated text or numbers enter the case.
import { getLang } from "../i18n.js";
import { SITE, thresholds } from "../config/site.js";
import { sourceAt } from "../../shared/review-snapshot.js";
import { validSample } from "../../shared/history-grid.js";
import { floors, median, normalKey } from "../../review/screening.js";
import { stamp, fmt } from "../../review/findings.js";
import { forecastTrust } from "../../../../scripts/forecast/trust.mjs";
import { outsideModel } from "../../../../scripts/forecast/grid.mjs";
import { auditScores } from "../../../../scripts/forecast/shadow.mjs";
import { partitionForecasts } from "../data/forecast-records.js";
import { inspectWindow, joinParticles } from "../data/sensor-window.js";
import { normalizeTrial, policyName, holdReason } from "./policy-lab.js";
import { robustDispatch } from "../data/robust-dispatch.js";

const L=(zh,hant,en)=>({zh,"zh-Hant":hant,en})[getLang()]||en;
const finite=Number.isFinite;
const HK=8*3600000;
export const caseKeys={pm25:"pm25",co2:"co2",temperature:"temp",humidity:"rh"};
const names=()=>({co2:"CO₂",pm25:"PM₂.₅",temp:L("温度","溫度","Temp."),rh:L("湿度","濕度","RH"),watts:L("插座","插座","Plugs")});
const units={pm25:"µg/m³",co2:"ppm",temp:"°C",rh:"% RH",watts:"W"};
const read=(key,v)=>finite(v)?fmt(v,1)+" "+units[key]:"—";
const hk=ms=>finite(ms)?stamp(ms+HK):"—";
const timeOf=value=>hk(Date.parse(value));
const live=ctx=>ctx.dataset?.kind==="live"&&ctx.dataset?.connection?.connected&&!ctx.replay;

function current(ctx,metric) {
  const r=ctx.metrics[metric];
  if(!r || !validSample(metric,r.value)||!finite(r.at)||r.stale||r.replay||r.at>ctx.now||ctx.now-r.at>SITE.staleAfterMs)return null;
  return r;
}

function priority(metric,r){
  if(!r)return 2; // Missing evidence takes priority over moderate departures.
  const {value:v}=r,s=thresholds[metric];
  if(metric==="pm25")return v>s.poorAbove?4:v>s.goodAtMost?1:0;
  if(metric==="co2")return v>s.poorAbove?3:v>=s.goodBelow?1:0;
  const inside=band=>v>=band[0]&&v<=band[1];
  return inside(s.comfort)?0:inside(s.caution)?1:3;
}
export function caseMetric(request,ctx){
  if(request.metric)return Object.hasOwn(caseKeys,request.metric)?request.metric:null;
  const score=m=>priority(m,current(ctx,m));
  return Object.keys(caseKeys).reduce((best,m)=>score(m)>score(best)?m:best,"co2");
}

// Use the same HKT wall-clock window identifiers as the event engine.
// Each column is a recorded sample, not an interpolated time or duration.
function windowSample(snapshot,key,t,now) {
  const values=sourceAt(snapshot,key,t,false,now);
  const ids=values.map(r=>r.id).sort().join("|");
  if(!normalKey(key,ids))return null;
  return {ids,value:key==="watts"?values.reduce((s,r)=>s+r.value,0):median(values.map(r=>r.value)),values};
}

export function caseHistory(review,key,now) {
  const {timeline:v,snapshot:h}=review||{};
  if(!v||!h||h.demo||h.simulated||h.preview||h.error||h.kind!=="sampled"||h.aggregation!=="last"||
    h.days!==7||v.key!==key||v.stepMinutes!==h.stepMinutes||h.stepMinutes!==20||
    h.stop>now||v.periodStart!==h.start+HK||v.periodEnd!==h.stop+HK||
    h.stop-h.start!==7*86400000||!Array.isArray(v.events))return null;
  const confirmed=v.events.filter(e=>finite(e.confirmed));
  const last=confirmed.filter(e=>e.kind==="level"&&e.status==="open").at(-1)||
    confirmed.filter(e=>e.status==="open").at(-1)||confirmed.at(-1);
  const out={v,h,count:confirmed.length};
  if(!last)return out;
  const before=!last.left&&last.before===last.start-v.stepMinutes*60000;
  const columns=[];
  if(before)columns.push({label:L("前一窗","前一窗","Prior"),at:last.before});
  columns.push({label:L("首次","首次","First"),at:last.start});
  if(last.peak!==last.start)columns.push({label:L("最大偏离","最大偏離","Largest gap"),at:last.peak});
  else if(last.confirmed!==last.start)columns.push({label:L("确认","確認","Confirmed"),at:last.confirmed});
  const keys=[key,...Object.keys(units).filter(m=>m!==key)];
  const rows=keys.map(k=>{
    const samples=columns.map(col=>windowSample(h,k,col.at,now));
    const origin=samples[before?1:0];
    // Suppress comparisons across a contributor change even when both
    // room medians are separately valid.
    const values=samples.map(s=>s&&s.ids===origin?.ids?s.value:null);
    const delta=before&&finite(values[0])&&finite(values[1])?values[1]-values[0]:null;
    return {key:k,label:names()[k],unit:units[k],values,delta,origin};
  });
  const focus=rows[0].origin;
  if(!focus||focus.ids!==last.ids||Math.abs(focus.value-last.startValue)>0.001)return null;
  const matches=focus.values.filter(r=>last.sign*(r.value-last.limit)>0).length;
  return {...out,event:last,columns,rows,matches,total:focus.values.length,before};
}

function historySection(report,key,now) {
  const title=L("回到事件发生时","回到事件發生時","At the event");
  if(!report)return {title,lines:[L("未能核对七天历史。当前读数无法说明何时开始。","未能核對七天歷史。目前讀數無法說明何時開始。","Seven-day history unavailable. Current readings cannot establish onset.")]};
  const {v,h,event:e,columns,rows,matches,total,before}=report;
  const foot=stamp(v.periodStart)+" – "+stamp(v.periodEnd)+" HKT · "+v.comparable+" / "+Math.round((h.stop-h.start)/(60000*v.stepMinutes))+" "+
    L("可比窗","可比窗","comparable slots")+" · "+v.stepMinutes+" min · "+L("末值，按窗起点标时","末值，按時窗起點標示","last sample, slot starts shown");
  if(!e)return {title,foot,lines:[v.comparable?L("未发现连续三窗确认的变化。缺测时段仍需单独核查。","未發現連續三窗確認的變化。缺測時段仍需單獨核查。","No change confirmed across three windows. Gaps remain unassessed."):
    L("没有可比窗口，无法判断变化。","沒有可比時窗，無法判斷變化。","No comparable slots to assess change.")]};
  const kind=e.kind==="level"?L("超出参考带","超出參考帶","Outside reference"):e.kind==="change"?L("相对近期变化","相對近期變化","Recent shift"):L("相对历史同刻偏离","相對歷史同刻偏離","Same-slot shift");
  const status=e.status==="recovered"?L("确认恢复","確認恢復","Return confirmed")+" "+stamp(e.recoveryConfirmed):
    e.status==="interrupted"?L("后续证据中断","後續證據中斷","Evidence interrupted"):L("窗口末仍未确认恢复","時窗末仍未確認回復","No confirmed return by the end");
  const lines=[kind+" · "+e.count+" "+L("个连续采样窗","個連續採樣窗","consecutive samples")+" · "+status,
    L("首次记录","首次紀錄","First seen")+" "+stamp(e.start)+" · "+L("三窗确认","三窗確認","Confirmed")+" "+stamp(e.confirmed)+" HKT"];
  if(!before)lines.push(L("缺少相邻前窗，实际起点未知。","缺少相鄰前窗，實際起點未知。","No comparable prior slot. Actual onset unknown."));
  const comparisons=rows.slice(1).filter(r=>finite(r.delta));
  if(comparisons.length){
    const large=comparisons.filter(r=>Math.abs(r.delta)>=floors[r.key]);
    const quiet=comparisons.filter(r=>!large.includes(r));
    const changes=(list)=>list.map(r=>r.label+" "+(r.delta>0?"+":"")+fmt(r.delta,1)+" "+r.unit).join(" · ");
    if(large.length)lines.push(L("同窗也有较大变化","同窗亦有較大變化","Other shifts in this slot")+" · "+changes(large));
    if(quiet.length)lines.push(L("首窗较前一窗变化较小","首窗較前一窗變化較小","Smaller first-slot changes")+" · "+changes(quiet));
  }
  const explanations=[
    L("首窗参考边界","首窗參考邊界","First-slot boundary")+" "+read(key,e.limit)+" · "+matches+" / "+total+" "+L("测点同向越界","測點同向越界","sensors beyond it in the same direction"),
    L("同一窗内各设备的末次采样，无法确定先后或因果。缺测或测点变更显示为 —。","同一時窗內各設備的末次採樣，無法確定先後或因果。缺測或測點變更顯示為 —。","Last samples per slot cannot establish sequence or causality. Missing or changed contributors appear as —.")];
  if(comparisons.length)explanations.push(L("首窗绝对变化筛查线","首窗絕對變化篩查線","First-slot change screens")+" · "+comparisons.map(r=>r.label+" "+read(r.key,floors[r.key])).join(" · "));
  if(now-h.stop>2*v.stepMinutes*60000)explanations.push(L("历史结束较早，不推断此后状态。","歷史結束較早，不推斷此後狀態。","Older snapshot. No inference after the last slot."));
  return {title,lines,foot,explanations,table:{columns:columns.map(c=>[c.label,stamp(c.at)]),
    rows:rows.map(r=>[r.label,r.unit,...r.values.map(v=>finite(v)?fmt(v,1):"—")])}};
}

export function particleCheck(dataset,now) {
  const h=dataset.sensorHistory;
  const history=h?.deviceId==="AM308-01"&&!h.loading&&!h.error&&!h.demo&&Number.isInteger(h.hours)&&h.hours>0&&h.hours<=24&&
    h.asOf<=now&&h.asOf>=now-SITE.staleAfterMs&&h.trends;
  const end=history?h.asOf:now;
  const trends=history||dataset.snapshots?.get("AM308-01")?.trends;
  const inspect=key=>inspectWindow(trends,key,end-(history?h.hours:24)*3600000,end);
  const {rows,pairs,equal,reversed}=joinParticles(inspect("pm25"),inspect("pm10"));
  const first=rows.find(r=>finite(r.pm25?.v)&&finite(r.pm10?.v));
  const last=rows.findLast(r=>finite(r.pm25?.v)&&finite(r.pm10?.v));
  return {pairs,equal,reversed,first:first?.t,last:last?.t,archive:!!history};
}
function particleSection(ctx){
  const r=particleCheck(ctx.dataset,ctx.now);
  return {title:L("同机双通道","同機雙通道","Two channels, one instrument"),lines:[
    r.pairs?L("PM₂.₅ 与 PM₁₀ 同值","PM₂.₅ 與 PM₁₀ 同值","Equal PM₂.₅ and PM₁₀")+" "+r.equal+"/"+r.pairs+" · PM₂.₅ > PM₁₀ "+r.reversed+"/"+r.pairs:
      L("没有同刻有效配对。","沒有同時有效配對。","No valid matching pairs."),
    L("AM308-01 是唯一颗粒物测点。两个通道无法独立验证读数或证明故障。","AM308-01 是唯一顆粒物測點。兩個通道無法獨立驗證讀數或證明故障。","AM308-01 is the only particle sensor. Its two channels cannot independently verify a reading or establish a fault.")],
    foot:r.pairs?hk(r.first)+" – "+hk(r.last)+" HKT · "+(r.archive?L("设备历史分窗末值","設備歷史分窗末值","device window ends"):L("已加载配对","已載入配對","loaded pairs")):""};
}

function forecastSection(ctx,metric,key,reading,ledger){
  const f=forecastTrust(ctx.dataset.forecast,metric,60,ctx.now,true);
  const lines=[];
  if(f.status==="out-of-range"||reading&&outsideModel(metric,reading.value)) {
    lines.push(L("读数超过模型适用范围，不能据限幅结果判断即将恢复。","讀數超出模型適用範圍，無法依限幅結果判斷即將回復。","A reading is outside the model range. A clipped prediction cannot establish recovery."));
  }else if(f.usable){
    lines.push(timeOf(f.originAt)+" · "+read(key,f.current)+" → "+timeOf(f.targetAt)+" HKT · "+read(key,f.predicted));
    if(finite(f.low80)&&finite(f.high80))lines.push(L("80% 预测区间","80% 預測區間","80% interval")+" "+fmt(f.low80,1)+" – "+read(key,f.high80));
    if(f.status==="degraded")lines.push(L("输入质量受限。","輸入品質受限。","Degraded input quality."));
  }else lines.push(L("当前没有可复核的有效预报。","目前沒有可覆核的有效預報。","No verifiable current forecast."));
  let foot="";
  if(ledger?.status==="ready") {
    const {paired,pending,waiting}=partitionForecasts(ledger.rows,ctx.now);
    const rows=paired.filter(r=>r.target===metric&&r.lead===60);
    const {all:s}=auditScores(rows,metric);
    if(s.samples&&finite(s.mae)&&finite(s.persistenceMae)){
      lines.push(L("实发误差 MAE","實發誤差 MAE","Issued MAE")+" "+fmt(s.mae,2)+" / "+L("沿用现值","沿用現值","persistence")+" "+fmt(s.persistenceMae,2)+" "+units[key]+" · n = "+s.samples);
      if(s.mae>=s.persistenceMae)lines.push(L("这批实发未胜过沿用现值。","這批實發未勝過沿用現值。","No improvement over persistence on these pairs."));
      else lines.push(L("仅说明本批平均误差较小，样本可能重叠。","僅說明本批平均誤差較小，樣本可能重疊。","Lower error on this sample. Outcomes may overlap."));
      foot=(ledger.persistent?L("本浏览器","此瀏覽器","This browser"):L("本页","此頁","This page"))+" · "+
        hk(Math.min(...rows.map(r=>r.t)))+" – "+hk(Math.max(...rows.map(r=>r.t)))+" HKT";
    }else lines.push(L("本机尚无到期配对，待核对","本機尚無到期配對，待核對","No verified pairs yet. Pending")+" "+(pending.length+waiting.length));
  }else lines.push(L("本机实发核验暂不可用。","本機實發核驗暫不可用。","Local forecast log unavailable."));
  return {title:names()[key]+" · "+L("60 分钟预报","60 分鐘預報","60-minute outlook"),lines,foot};
}

function trialSection(ctx,actions){
  const trial=normalizeTrial(ctx.displayed||{});
  const method=ctx.displayed?.method||"hybrid";
  const p=ctx.project(trial);
  const row=p.scenarios.find(r=>r.method===method);
  const title=L("对新风试算的影响","對鮮風試算的影響","Ventilation implications");
  if(!row||p.demo||p.valid===false)return {title,lines:[p.rec?.ahu?.running===false?
    L("计划停机时段，无运行试算。","計劃停機時段，無運行試算。","AHU scheduled off. No active trial."):
    L("没有时间对齐的运行试算。","沒有時間對齊的運行試算。","No aligned operating trial.")]};
  actions.push({kind:"trial",trial,method,label:L("复核试算","覆核試算","Check trial")});
  const lines=[policyName(method)+" · "+hk(row.path[0].t)+" – "+hk(row.path.at(-1).t)+" HKT"];
  if(trial.extraPeople){
    const arrival=row.projection?.arrivalAt;
    const time=finite(arrival)?new Date(arrival+HK).toISOString().slice(11,19)+" HKT":"";
    lines.push("+"+trial.extraPeople+" "+L("人","人","people")+" · +"+trial.arrival+" min"+(time?" · "+time:""));
  }
  const explanations=[];
  let holds=row.holds;
  if(!row.holds.includes("arrivalOutside")) {
    const a=p.rec?.assumptions;
    const dispatch=a?robustDispatch(row,a):null;
    if(dispatch){
      const {current,limit,target,grid}=dispatch;
      const paths=[...current.paths].sort((a,b)=>b.volumeM3-a.volumeM3);
      const over=paths.filter(p=>p.stressPeak>limit+1e-6);
      if(paths.some(p=>p.volumeM3===a.volumeM3))holds=holds.filter(code=>!["limit","reserve"].includes(code));
      if(over.length&&over.length<paths.length)lines.push(
        L("相同新风量下，容积假设会改变超限判断。需现场复核。","相同鮮風量下，容積假設會改變超限判讀。需現場覆核。","The same airflow crosses the limit under some volume assumptions. Verify on site."));
      else if(over.length)lines.push(L("三种容积假设均有超限风险。","三種容積假設均有超限風險。","All three volume cases exceed the limit."));
      else if(current.worst>target+1e-6)lines.push(L("三种假设均未超上限，部分峰值高于目标","三種假設均未超上限，部分峰值高於目標","All cases are within the limit. At least one exceeds the target")+" "+target+" ppm");
      else lines.push(L("三种容积假设均满足目标","三種容積假設均滿足目標","All three volume cases meet the target")+" "+target+" ppm");
      lines.push(L("CO₂ 扰动峰值","CO₂ 擾動峰值","Stress CO₂")+" · "+paths.map(p=>p.volumeM3+" m³ → "+fmt(p.stressPeak,1)).join(" · ")+" ppm · "+L("上限","上限","limit")+" "+limit+" ppm");
        if(finite(current.plusOne)) {
          lines.push(L("同一时间多来 1 人，原风量下最高","同一時間多來 1 人，原風量下最高","One extra arrival at the same time and flow peaks at")+" "+fmt(current.plusOne,1)+" ppm");
          if(dispatch.options.reserve) explanations.push(L("预留 1 人时的候选曲线，额外增员后最高","預留 1 人時的候選曲線，額外增員後最高","Peak with one extra arrival on the reserve schedule")+" "+fmt(dispatch.options.reserve.plusOne,1)+" ppm");
        }
      explanations.push(L("固定相同人数和风量轨迹。项目上限","固定相同人數及風量軌跡。項目上限","Identical occupancy and flow paths. Project limit")+" "+limit+" ppm");
      if(grid?.count)explanations.push(
        L("同时满足三种容积 CO₂ 上限的候选","同時滿足三種容積 CO₂ 上限的候選","Candidates under the CO₂ limit in all three cases")+" "+grid.within+" / "+grid.count+" · "+
        L("仍需核实颗粒物、热舒适及机组响应。","仍需核實顆粒物、熱舒適及機組反應。","Particle, comfort and equipment checks still apply."));
    }else lines.push(L("CO₂ 扰动峰值","CO₂ 擾動峰值","Stress CO₂")+" "+fmt(row.stressPeak,1)+" / "+L("限值","限值","limit")+" "+fmt(row.limitPpm,1)+" ppm");
  }
  lines.push(...holds.map(code=>holdReason(code,row)).filter(Boolean));
  if(p.syncing)lines.push(L("沿用上一轮完整试算。","沿用上一輪完整試算。","Showing the prior aligned trial."));
  return {title,lines,explanations,foot:L("只读试算。未执行，未核证节电。","唯讀試算。未執行，未核證節電。","Read-only trial. No dispatch or verified savings.")};
}

function nextCheck(metric,reading,pm,level){
  const checks=[];
  if(!reading)checks.push(L("先核对缺测点、时间戳和数据连接。","先核對缺測點、時間戳及資料連線。","Check missing sources, timestamps and connectivity first."));
  if(!pm||pm.value>thresholds.pm25.poorAbove)checks.push(L("暂缓依据 CO₂ 减风，先核实颗粒物和过滤状态。","暫緩依據 CO₂ 減風，先核實顆粒物及過濾狀態。","Withhold CO₂-based reductions pending particle and filtration checks."));
  if(metric==="pm25")checks.push(L("在 AM308-01 旁用另一台仪器同刻复测，再比对两个原始通道与采样时间。","在 AM308-01 旁以另一台儀器同時覆測，再比對兩個原始通道及採樣時間。","Co-locate a second monitor with AM308-01 and compare both raw channels and timestamps."));
  else if(metric==="co2")checks.push(level?
    L("核对同窗各点分布、使用记录和实测新风量，区分局部偏高与全室变化。","核對同窗各點分佈、使用紀錄及實測鮮風量，區分局部偏高與全室變化。","Compare the sensors, occupancy log and measured outdoor airflow for local versus room-wide changes."):
    L("当前 CO₂ 未触及项目筛查线。对照到期预报和实测风量，再评估方案。","目前 CO₂ 未觸及項目篩查線。比對到期預報及實測風量，再評估方案。","Current CO₂ is below the screening level. Check the forecast outcome and measured flow before judging the trial."));
  else checks.push(metric==="temperature"?L("逐点对照温度与送风实测，复核冷热分布。","逐點比對溫度及送風實測，覆核冷熱分佈。","Compare individual temperatures to measured supply conditions."):
    L("对照同窗温度和送风含湿量，再核查除湿表现。","比對同窗溫度及送風含濕量，再核查除濕表現。","Check temperature and measured supply humidity ratio before assessing dehumidification."));
  return checks;
}

export function caseSummary(ctx,metric) {
  if(!live(ctx)||!Object.hasOwn(caseKeys,metric))return null;
  const key=caseKeys[metric],r=current(ctx,metric),level=priority(metric,r);
  const value=r?read(key,r.value)+" · "+hk(r.at)+" HKT":L("缺少新读数","缺少新讀數","No current reading");
  const sources=Number.isInteger(r?.sources)&&r.sources>0?" · "+r.sources+" "+L("个测点","個測點",r.sources===1?"sensor":"sensors"):"";
  const title=names()[key]+" · "+value+sources;
  const checks=nextCheck(metric,r,current(ctx,"pm25"),level);
  return {title,checks,key,r};
}

// Only the small packet assigned to this button can enter the work queue.
// Preserve all three confirmation readings and the original sensor set.
function orderEvidence({key,r,checks},report,now){
  const seed={key,at:now,action:checks.join(" ")};
  if(r)seed.reading={at:r.at,value:r.value};
  const e=report?.event;
  if(e){
    const step=report.v.stepMinutes;
    const first=[0,1,2].map(i=>windowSample(report.h,key,e.start+i*step*60000,now));
    if(first.every(s=>s?.ids===e.ids))seed.event={
      step,first:first.map(s=>s.value),origin:first[0].values,start:e.start,confirmed:e.confirmed,
      left:!!e.left,limit:e.limit,kind:e.kind,status:e.status,recovery:e.recoveryConfirmed,
    };
  }
  return seed.event||seed.reading?seed:null;
}

function exportCase(title,checks,sections,now) {
  const details=sections.map(section=>{
    const {table,lines,explanations}=section;
    const rows=table?[table.columns.map(c=>c.join(" ")).join(" | "),...table.rows.map(([label,unit,...values])=>label+" ("+unit+") · "+values.join(" | "))]:[];
    return [section.title,...lines,...rows,...(explanations||[]),section.foot].filter(Boolean).join("\n");
  });
  return [new Date(now+HK).toISOString().slice(0,19).replace("T"," ")+" HKT",title,...checks,...details].join("\n\n");
}

export function investigate(ctx,metric,review,ledger) {
  const result={mode:"investigate",cards:[],actions:[],sources:[],followups:[]};
  const summary=caseSummary(ctx,metric);
  if(!summary)return {...result,text:L("需要连接 ZB202 实时数据，回放或演示期间不开展调查。","需要連接 ZB202 即時資料，重播或示範期間不進行調查。","Connect to live ZB202 data. Investigations are disabled in replay and demo modes.")};
  const {title,checks,key,r}=summary;
  const report=caseHistory(review,key,ctx.now);
  const checksByTopic=new Map([["history",historySection(report,key,ctx.now)]]);
  const {actions}=result;
  const diagnosis={kind:"diagnostic",metric:key,label:L("核对原图","核對原圖","Trace chart")};
  if(report)Object.assign(diagnosis,{days:7,snapshot:report.h,at:report.event?.start,signal:report.event?.kind});
  actions.push(diagnosis);
  if(metric==="pm25"){
    checksByTopic.set("sensor",particleSection(ctx));
    actions.push({kind:"sensor",label:"AM308-01"});
  }
  checksByTopic.set("forecast",forecastSection(ctx,metric,key,r,ledger));
  actions.push({kind:"forecast",metric,lead:60,proof:ledger?.status==="ready"?"issued":undefined,label:L("核对预报","核對預報","Check forecast")});
  checksByTopic.set("control",trialSection(ctx,actions));
  // A verified focus can change presentation order only. It cannot hide a
  // missing reading, a hold or a historical counterexample.
  const sections=[...checksByTopic.values()];
  if(checksByTopic.has(ctx.focus)){
    const index=[...checksByTopic.keys()].indexOf(ctx.focus);
    sections.unshift(...sections.splice(index,1));
    const focusAction={sensor:"sensor",history:"diagnostic",control:"trial",forecast:"forecast"}[ctx.focus];
    const first=actions.findIndex(a=>a.kind===focusAction);
    if(first>0)actions.unshift(...actions.splice(first,1));
  }
  const selected=actions.find(a=>a.kind==="trial");
  const trial=selected?{...selected.trial,method:selected.method}:undefined;
  const seed=orderEvidence(summary,report,ctx.now);
  if(seed)actions.push({kind:"order",label:L("加入本机待核查","加入本機待核查","Follow up locally"),seed});
  actions.push({kind:"note",label:L("下载调查记录","下載調查紀錄","Save investigation")});
  const text=title+"\n"+checks.join(" ");
  return {...result,text,sections,trial,download:exportCase(title,checks,sections,ctx.now),
    followups:metric==="pm25"?["case-co2","events30","guard"]:["case-pm25","compare","guard"]};
}

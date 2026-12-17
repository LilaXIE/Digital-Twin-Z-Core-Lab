import { data } from "../data/store.js";
import { roomMetric, isSuspect, sensorReading } from "../data/derived.js";
import { SITE, thresholds } from "../config/site.js";
import { ui } from "../state.js";
import { meetingWindow, planMeeting } from "../data/meeting-plan.js";
import { planActivity } from "../data/activity-plan.js";
import { activityClimate, activityPolicies } from "../data/activity-policies.js";
import { getLang, clockTime, dateTime } from "../i18n.js";
import { policyName } from "./policy-lab.js";

export const L=(zh,hant,en)=>({zh,"zh-Hant":hant,en})[getLang()]??en;
export const fmt=n=>Number.isFinite(n)?String(+n.toFixed(1)):"—";
export const rangeText=v=>!v?"—":fmt(v[0])===fmt(v[1])?fmt(v[0]):fmt(v[0])+"–"+fmt(v[1]);
export const strategy=(id,a)=>id==="planned"?(a.optimizer==="dp"?L("动态规划","動態規劃","DP plan"):L("二分求解","二分求解","Bisection")):
  id?policyName(id):L("约束优化","約束最佳化","Constrained");
export function liveInputs(now=Date.now()){
  const dataset=data();
  if(dataset.kind!=="live"||ui.replay||!dataset.connection?.connected)return {sensors:[],pm:null};
  const sensors=SITE.envSensors.map(id=>{
    const {value,at,stale}=sensorReading(id,"co2");
    const ok=!stale&&at<=now&&Number.isFinite(value)&&!isSuspect(id)&&!dataset.faults?.has(id);
    return {id,value:ok?value:null,at:ok?at:null};
  });
  const pm=roomMetric("pm25");
  return {sensors,pm:!pm.stale&&pm.at<=now&&Number.isFinite(pm.value)?pm.value:null};
}
export const conflict=(meetings,start,end)=>meetings?.some(m=>Date.parse(m.start)<end&&Date.parse(m.end)>start)??false;
export function choice(state){
  const {win,plan:p,flex,spread,sensors}=state;
  const settings={flex,spread,readings:sensors.flatMap(v=>Number.isFinite(v.value)?[v.value]:[])};
  const batchKey=JSON.stringify([state.signature,flex,spread,settings.readings]);
  if(batchKey!==state.batchKey){
    state.batch=planActivity(win,p,settings);
    state.batchKey=batchKey;
  }
  const x=state.batch;
  if(!x)return null;
  // Only explicit consent unlocks shorter alternatives. If none passes,
  // show the smallest remaining miss, retaining full time on a tie.
  const closest=x.options.reduce((best,v)=>!best||v.worst<best.worst-1e-6?v:best,null);
  const selected=state.pick==="base"?x.baseline:x.options.find(o=>o.duration===state.pick)??x.best??closest??x.baseline;
  const dataset=data();
  const key=JSON.stringify([state.signature,flex,spread,selected.duration]);
  if(state.policyKey!==key){
    state.policies=activityPolicies(win,p,selected.duration,settings);
    state.policyKey=key;
  }
  const policy=state.policies.find(row=>row.method===state.method);
  const item=policy??(state.section==="methods"?(state.policies.find(row=>row.method==="hybrid")??selected):selected);
  const climate=activityClimate(win,p,item.duration,dataset.forecast,dataset.outdoor,Date.now());
  return {x,selected,item,climate,method:item.method??(selected===x.baseline?"fixed":null)};
}
export function payload(state){
  const {win:w,plan:p,activity}=state;
  if(!w||!activity||state.section==="expert")return null;
  const {x,item}=activity;
  return {start:p.start,end:p.start+item.duration*60000,people:p.people,initial:p.initial,
    target:x.target,limit:x.limit,peak:item.peak,worst:item.worst,flow:item.flow.slice(),issue:w.issue,
    source:p.high?"high":p.alternative?"forecast":p.slot.source,requestedMinutes:p.duration,
    method:activity.method??'optimized',uncertainty:x.spread/100,forecast:w.forecast,a:w.a};
}

export function status(item){
  if(!item.rampMet)return L("风量变化过快","風量變化過快","Ramp exceeded");
  if(!item.floorMet)return L("低于最低新风","低於最低鮮風","Below minimum air");
  if(item.status==="over")return L("有情景超过上限","有情境超過上限","Limit exceeded");
  if(item.status==="limit")return L("有情景高于目标","有情境高於目標","Target exceeded");
  if(!item.budgetMet)return L("超过原新风总量","超過原鮮風總量","Over air budget");
  return L("通过 CO₂ 与风量检查","通過 CO₂ 與風量檢查","CO₂ and flow checks pass");
}
export function axisName(key){
  return key==="arrival"?L("入场浓度","入場濃度","Arrival CO₂"):
    key==="flow"?L("有效新风量","有效鮮風量","Outdoor airflow"):L("混合容积","混合容積","Mixing volume");
}
export const splitText=item=>item.asyncMinutes?
  L(`同处 ${item.duration} 分钟，另用 ${item.asyncMinutes} 分钟预读`,`同處 ${item.duration} 分鐘，另用 ${item.asyncMinutes} 分鐘預讀`,`${item.duration} min together, ${item.asyncMinutes} min pre-reading`):
  L(`全程同处 ${item.duration} 分钟`,`全程同處 ${item.duration} 分鐘`,`${item.duration} min together`);
export const askMinutes=s=>!s.locked&&!s.activity.item.method&&!s.activity.x.best&&s.flex<Math.min(30,s.plan.duration-30)?s.flex+15:0;
export function nextStep(s){
  const {item,climate}=s.activity;
  if(askMinutes(s)===30)return L("仍未守住目标，预读上限可以放宽到 30 分钟吗？","仍未守住目標，預讀上限可以放寬到 30 分鐘嗎？","Could you allow up to 30 minutes of pre-reading?");
  if(askMinutes(s)===15)
    return L("在原新风总量内，仍有情景未达目标。能否提前预读 15 分钟？","在原鮮風總量內，仍有情境未達目標。能否提前預讀 15 分鐘？","No robust match within budget. Could 15 minutes move to pre-reading?");
  if(!item.rampMet||!item.budgetMet||!item.floorMet||item.status!=="target")
    return L("请调整时段或查看其他控制方案。","請調整時段或查看其他控制方案。","Check other times or controls.");
  if(climate.outside)return L("预计温湿度偏离舒适区，请核实场地条件。","預計溫濕度偏離舒適區，請核實場地條件。","Thermal outlook outside the comfort band. Verify on site.");
  if(climate.outside===null)return L("缺少全程温湿度预报，需另行核查。","缺少全程溫濕度預報，需另行核查。","Verify comfort separately. Forecast coverage is incomplete.");
  if(s.pm===null||s.pm>thresholds.pm25.poorAbove)return L("还需复测 PM₂.₅，暂不能确认整体环境适宜。","還需覆測 PM₂.₅，暫不能確認整體環境適宜。","Verify PM₂.₅ before judging overall suitability.");
  return L("入场前核对实际风量和 CO₂。","入場前核對實際風量和 CO₂。","Check actual airflow and CO₂ before entry.");
}

export function explainActivity(s){
  const {win:w,plan:p,pm,activity:{x,item,method,climate}}=s;
  const time=dateTime(p.start)+"–"+clockTime(p.start+item.duration*60000)+" HKT";
  const who=p.people+L(" 人"," 人"," people");
  const point=item.axes.find(q=>q.cross);
  const step=nextStep(s);
  const list=[
    time+" · "+who+" · "+splitText(item),
    strategy(method,w.a)+" · "+status(item)+" · "+L("目标 / 上限","目標 / 上限","Target / limit")+" "+x.target+" / "+x.limit+" ppm.",
    L("风量扰动","風量擾動","Air variation")+" ±"+x.spread+"% · "+item.passes+"/"+item.total+" "+
      L("组满足目标与最低风量。","組滿足目標與最低風量。","tests meet target and minimum air."),
    item.ceiling!==null?L("入场 CO₂ 复核线","入場 CO₂ 覆核線","Arrival CO₂ check")+" ≤ "+item.ceiling+" ppm.":"",
    item.margin>=0&&item.margin<5?L("目标余量很小，仅 ","目標餘量很小，僅 ","Small margin of ")+fmt(item.margin)+" ppm.":"",
    point?L("单独改变","單獨改變","Varying ")+axisName(point.key)+L("会改变目标判定。","會改變目標判定。"," can change the verdict.")+` ${fmt(point.low)}–${fmt(point.high)} ppm.`:"",
    step.includes("PM₂.₅")?"":step,
    s.overlap?L("已有预约，请核对总人数。","已有預約，請核對總人數。","Check total attendance against bookings."):"",
    pm===null||pm>thresholds.pm25.poorAbove?"PM₂.₅ "+fmt(pm)+" µg/m³ · "+L("需独立复核，请勿据此减少通风。","需獨立覆核，請勿據此減少通風。","Verify independently before considering any reduction in ventilation."):"",
    climate.temp?L("现场温湿度预报","現場溫濕度預報","Site outlook")+" · "+rangeText(climate.temp)+" °C · "+rangeText(climate.rh)+"% RH":
      (askMinutes(s)?L("温湿度覆盖不完整。","溫濕度覆蓋不完整。","Thermal coverage incomplete."):""),
    L("仅做预演，未预约、未下发控制或验证节能。","僅作預演，未預約、未下發控制或驗證節能。","Scenario only. No booking, commands or verified savings.")
  ];
  const cards=[
    {title:L("原固定风量","原固定風量","Original fixed"),value:fmt(x.baseline.worst),unit:"ppm",note:p.duration+" min"},
    {title:L("所选最坏峰值","所選最壞峰值","Worst peak"),value:fmt(item.worst),unit:"ppm",note:item.duration+" min"},
    {title:L("所选新风量","所選鮮風量","Outdoor air"),value:fmt(item.volume),unit:"m³",note:L("原预算","原預算","Original budget")+" "+fmt(x.budget)+" m³"}
  ];
  const sources=[L("运行计划","運行計劃","Schedule")+" · "+dateTime(w.issue)+" HKT","190 / 235 / 280 m³"];
  if(w.forecast)sources.push(L("现场预测","現場預測","Forecast")+" · "+dateTime(w.forecast)+" HKT");
  if(x.sensors)sources.push("ZB202 · "+x.sensors.count+" "+L("个有效测点","個有效測點","current sensors")+" · "+fmt(x.sensors.median)+" ppm");
  const text=list.filter(Boolean).join("\n").replace(/ppm\.$/gm,getLang()==="en"?"ppm.":"ppm。");
  return {mode:"meeting",question:L("这个活动方案可靠吗？","這個活動方案可靠嗎？","How robust is this activity plan?"),
    text,start:p.start,cards,askFlex:askMinutes(s),
    ...(!s.method&&!s.pick&&!p.high&&!p.alternative&&s.spread===10?{activity:{intent:{people:p.people,duration:p.duration,flex:s.flex,start:p.start},locked:!!s.locked}}:{}),sources:sources.map(label=>({label})),followups:pm===null||pm>thresholds.pm25.poorAbove?["case-pm25"]:[],
    actions:[{kind:"note",label:L("下载会前摘要","下載會前摘要","Download briefing")}],
    handover:[text,...cards.map(c=>c.title+" "+c.value+" "+c.unit+" · "+c.note),...sources].join("\n")};
}

export function activityForIntent(intent,now=Date.now()){
  const d=data();
  const win=meetingWindow({rec:d.recommendation,fc:d.forecast,now,kind:d.kind,connected:d.connection?.connected,replay:ui.replay});
  if(!win||![0,15,30].includes(intent?.flex)||intent.flex>intent.duration-30)return null;
  const start=intent.start===undefined?win.starts[0].t:intent.start;
  const settings={start,people:intent.people,duration:intent.duration};
  const plan=planMeeting(win,settings);
  if(!plan)return null;
  const s={...liveInputs(now),win,plan,settings,locked:intent.locked===true,flex:intent.flex,spread:10,overlap:conflict(d.meetings,start,plan.end)};
  s.activity=choice(s);
  return s.activity?s:null;
}

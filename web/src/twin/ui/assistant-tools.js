import { data } from "../data/store.js";
import { roomMetric } from "../data/derived.js";
import { ui, setView } from "../state.js";
import { assistantTools,activityRequest,localPlan,eventQuestion,investigationQuestion,sanitizeRequest,writesRequested } from "../../shared/assistant-intent.js";
import { activityReply } from "./assistant-activity-reply.js";
import { policyProjection, selectedVentilationMethod, selectHomePolicy, trial } from "./policy-store.js";
import { evidenceAnswer } from "./assistant-evidence.js";
export { renderInvestigation } from "./assistant-investigation-view.js";

export function localRequest(question,shortcut,previous) {
  if(writesRequested(question))return {mode:"readonly"};
  if(shortcut==="added")return {mode:"compare"};
  if(shortcut?.startsWith("case-"))return sanitizeRequest({mode:"investigate",metric:shortcut.slice(5)});
  if(assistantTools.includes(shortcut))return {mode:shortcut};
  if(previous?.activity&&activityRequest(question,previous.activity))return {mode:"activity"};
  return investigationQuestion(question)||eventQuestion(question)||localPlan(question,previous?.mode);
}
function readings(now) {
  const metrics={};
  for(const key of ["co2","temperature","humidity","pm25","pm10"]){
    const m=roomMetric(key);
    if(!m.stale&&!m.replay&&Number.isFinite(m.at)&&m.at<=now+60000&&Number.isFinite(m.value))metrics[key]=m;
  }
  return metrics;
}

async function runCase(request,origin,{signal,onPreview,onProgress,skipHistory}){
  const {caseKeys,caseMetric,caseSummary,investigate}=await import("./assistant-investigation.js");
  signal.throwIfAborted();
  const now=Date.now(),site=data();
  const ctx={now,dataset:site,replay:!!ui.replay,displayed:origin,focus:request.focus,metrics:readings(now),project:policyProjection};
  const metric=caseMetric(request,ctx);
  const preview=caseSummary(ctx,metric);
  if(!preview)return investigate(ctx,metric);
  const fc=site.forecast;
  onPreview?.(preview);
  const controller=new AbortController();
  const abort=()=>controller.abort();
  signal.addEventListener("abort",abort,{once:true});
  skipHistory?.addEventListener("abort",abort,{once:true});
  try{
    const trace=async()=>{
      const {reviewForAssistant}=await import("./themes/diagnostics.js");
      controller.signal.throwIfAborted();
      return reviewForAssistant(caseKeys[metric],7,controller.signal,onProgress);
    };
    const log=async()=>{
      if(!fc)return null;
      const {readForAnswer}=await import("../data/forecast-capture.js");
      signal.throwIfAborted();
      return readForAnswer(fc,metric,60);
    };
    // Missing history must not erase a valid particle check or vice versa.
    const [history,archive]=await Promise.allSettled([trace(),log()]);
    signal.throwIfAborted();
    const latest=data();
    const at=Date.now();
    const fresh={...ctx,dataset:latest,now:at,metrics:readings(at),replay:!!ui.replay};
    return investigate(fresh,metric,history.value,fc===latest.forecast?archive.value:null);
  }finally{
    signal.removeEventListener("abort",abort);
    skipHistory?.removeEventListener("abort",abort);
  }
}

export async function resolveTools(requests,question,previous,origin,options={signal:new AbortController().signal}) {
  const plan=requests.slice(0,3).map(sanitizeRequest);
  if(plan.some(r=>r.mode==="activity")){
    if(plan.length!==1||writesRequested(question))return [];
    const request=activityRequest(question,previous?.activity,Date.now(),true);
    const live=data().kind==="live"&&data().connection?.connected&&!ui.replay;
    return [await activityReply(request,{live,signal:options.signal},async(intent,params)=>{
      const {planFromAssistant}=await import("./ai-page.js");
      params.signal?.throwIfAborted();
      return planFromAssistant(intent,params);
    })];
  }
  if(plan.some(r=>r.mode==="investigate")){
    const scope=investigationQuestion(question,true);
    const r=plan[0];
    if(plan.length!==1||!scope||scope.metric&&r.metric&&scope.metric!==r.metric)return [];
    return [await runCase({...r,...scope},origin||previous?.trial,options)];
  }
  const message=data().forecast;
  const queries=plan.filter(r=>r.mode==="accuracy");
  const history=new Map();
  if(queries.length && message && data().kind==="live" && !ui.replay){
    try {
      const {readForAnswer}=await import("../data/forecast-capture.js");
      await Promise.all(queries.map(async request=>{
        const metric=request.metric||"co2",lead=request.lead||60;
        const log=await readForAnswer(message,metric,lead);
        if(log.status==="ready")history.set(metric+"/"+lead,log);
      }));
    }catch { /* Keep the live forecast and mark this local archive unavailable. */ }
  }
  const dataset=data(),now=Date.now();
  if(dataset.forecast!==message)history.clear();
  const metrics=readings(now);
  const ctx={now,dataset,question,previous,displayed:origin,metrics,history,project:policyProjection,replay:!!ui.replay};
  const answers=[];
  for(const value of requests.slice(0,3)){
    const request=value?.mode==="readonly"?{mode:"readonly"}:sanitizeRequest(value);
    if(!assistantTools.includes(request.mode)&&request.mode!=="readonly")continue;
    answers.push(evidenceAnswer(request,ctx));
  }
  return answers;
}
export function activeTrial() {
  if(ui.view!=="ai")return null;
  const v=trial;
  const {extraPeople,arrival,temperatureC,humidityPct}=v;
  return {method:selectedVentilationMethod(),extraPeople,arrival,temperatureC,humidityPct,...(v.system?{system:v.system}:{})};
}
export function saveSummary(text,caseFile=false) {
  const url=URL.createObjectURL(new Blob(["\uFEFFZB202\r\n\r\n",text],{type:"text/plain;charset=utf-8"}));
  const link=document.createElement("a");
  link.href=url;
  link.download=(caseFile?"ZB202-investigation-":"ZB202-handover-")+new Date(Date.now()+28800000).toISOString().slice(0,10)+".txt";
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),4000);
}
export async function openTool(action) {
  if(action.kind==="activity"){
    const {planFromAssistant}=await import("./ai-page.js");
    return planFromAssistant(action.intent,{open:true});
  }
  if(action.kind==="sensor"){
    const {openEvidence}=await import("./open-evidence.js");
    openEvidence();
  }
  if(action.kind==="diagnostic"){
    const {diagnose}=await import("./panel.js");
    diagnose(action.metric,action.snapshot ? action : null);
  }
  if(action.kind==="energy")setView("energy");
  if(["trial","forecast","savings"].includes(action.kind)){
    const {openAnalysisDetail}=await import("./ai-page.js");
    if(action.kind==="trial")selectHomePolicy(action.trial,action.method);
    openAnalysisDetail(action);
  }
}

// A single reader shared by the AI accuracy page and the history panel.
// Never exchanges trial results with the operating recommendation.
import { pick, dateTime, t } from "../i18n.js";
import { ui } from "../state.js";
import { provider, data } from "../data/store.js";
import { recommendationState } from "../data/derived.js";
import { loadRange } from "../data/diagnostic-history.js";
import { decayTrial } from "../../review/decay-trial.js";
import { mixingCalibration, issuedMixingSnapshot } from "../../review/mixing-calibration.js";
import { mountMixing } from "./mixing-calibration.js";
import { escapeHtml, icon } from "./dom.js";
import { lineChart, legend, cssVar } from "./charts/timeline.js";
import "../styles/diagnostics.css";
import "../styles/decay-study.css";

const L=(zh,tc,en)=>pick({zh,"zh-Hant":tc,en});
const name=()=>L("CO₂ 衰减试验","CO₂ 衰減試驗","CO₂ decay study");
const num=v=>Number.isFinite(v)?v.toFixed(2):"—";
const day=n=>n+L(" 天"," 天"," days");
const lead=n=>n+" min";
const observed=()=>L("实测","實測","Observed");
const experimental=()=>L("衰减候选","衰減候選","Decay model");
const naive=()=>L("沿用现值","沿用現值","Persistence");
const live=()=>data().kind==="live"&&!ui.replay;
const escape=e=>escapeHtml(String(e));
const option=(action,n,label,on)=>`<button type="button" data-${action}="${n}" aria-pressed="${on}">${label}</button>`;

function score(r,key) {
  const s=r[key],active=key==="all";
  const title={all:L("全部","全期","All"),work:L("工作时段","工作時段","Work"),off:L("非工作时段","非工作時段","Off hours")}[key];
  const gain=Number.isFinite(s.skill)?(s.skill>0?"+":"")+(100*s.skill).toFixed(1)+"%":"—";
  return `<tr><th scope="row">${title}<small>${s.n} · ${s.active}</small></th>
    <td>${num(s.persistenceMae)}</td><td>${active?"<b>":""}${num(s.mae)}${active?"</b>":""}</td>
    <td>${gain}</td><td>${s.n?s.persistenceUnder50+" → "+s.under50:"—"}</td></tr>`;
}

function fields(study,r) {
  const {all:s}=r;
  const steps=study.stepMinutes;
  const warnings=[];
  if(!s.above800)warnings.push(L("没有超过 800 ppm 的目标窗，无法判断高浓度漏报。","沒有超過 800 ppm 的目標時窗，無法判斷高濃度漏報。","No target windows exceeded 800 ppm. Miss risk is unknown."));
  else warnings.push(L("实测高于 800 ppm","實測高於 800 ppm","Observed above 800 ppm")+" · "+s.above800+" · "+
    L("漏报","漏報","Missed")+" "+s.persistenceMissed800+" → "+s.missed800);
  if(s.under50>s.persistenceUnder50)warnings.push(L("候选的大幅低估次数更多。","候選的大幅低估次數更多。","Large underestimates increased."));
  if(r.work.n&&r.work.mae>=r.work.persistenceMae)warnings.push(L("工作时段未优于沿用现值。","工作時段未優於沿用現值。","No improvement during working hours."));
  return `<p class="ds-note">${escape(dateTime(study.start))} – ${escape(dateTime(study.stop))} HKT · ${steps} min · ${L("五测点中位数","五測點中位數","Five-sensor median")}</p>
  <div class="ds-bar"><h3>${L("预测时距","預測時距","Horizon")}</h3><div class="tw-seg" role="group" aria-label="${L("预测时距","預測時距","Horizon")}">
  ${study.horizons.map((h,i)=>option("horizon",i,lead(h.minutes),h===r)).join("")}</div></div>
  <div class="ds-measure">
    <span>${L("平均绝对误差","平均絕對誤差","Mean absolute error")} · ppm</span>
    <strong>${num(s.persistenceMae)} → ${num(s.mae)}</strong>
    <p>${naive()} → ${experimental()} · ${s.n} / ${r.expected} ${L("可配对","可配對","paired")}</p>
  </div>
  <div data-legend></div><div class="tw-chart" data-curve></div>
  <table><thead><tr>
    <th scope="col">${L("目标时段","目標時段","Target")}<small>${L("配对 · 触发","配對 · 觸發","Pairs · active")}</small></th>
    <th scope="col">${naive()}<small>MAE</small></th><th scope="col">${experimental()}<small>MAE</small></th>
    <th scope="col">${L("改善","改善","Gain")}</th><th scope="col">${L("低估","低估","Under")}<small>&gt; 50 ppm</small></th>
  </tr></thead><tbody>${["all","work","off"].map(k=>score(r,k)).join("")}</tbody></table>
  <p class="ds-note">${L("改善为正表示误差降低。低估次数按沿用现值 → 候选排列。","改善為正表示誤差降低。低估次數按沿用現值 → 候選排列。","Positive gain means lower error. Underestimates show persistence → candidate.")}</p>
  <p>${warnings.join(" ")}</p>
  <details><summary>${L("如何计算与复核","如何計算及覆核","Method and limitations")}</summary>
    <p>${L("每窗取五台设备的末次读数。起点和目标窗均需五点齐全。工作时段按目标窗结束前一刻判断，采用预测日历工作日 08:30–19:00。","每窗取五部設備的末次讀數。起點及目標窗均需五點齊全。工作時段按目標時窗結束前一刻判斷，採用預測日曆工作日 08:30–19:00。","Both windows require last readings from all five sensors. Work hours are 08:30–19:00 on model workdays, just before the target window closes.")}</p>
    <p>${L("取此前 24 小时的第 10 百分位作背景。至少四台同时下降，房间中位数较上一小时附近下降至少 8 ppm、仍高于背景至少 20 ppm 时，将一阶衰减外推与现值各取一半。其余沿用现值。","取此前 24 小時的第 10 百分位作背景。至少四部同步下降，房間中位數較上一小時附近下降至少 8 ppm、仍高於背景至少 20 ppm 時，一階衰減外推與現值各佔一半。其餘沿用現值。","Background is the previous 24-hour 10th percentile. At least four sensors must decline, the median must drop at least 8 ppm in roughly an hour and remain at least 20 ppm above background. Only then blend first-order decay with persistence at equal weights.")}</p>
    <p>${L("历史不足或断档时沿用现值","歷史不足或中斷時沿用現值","Fallback for short or incomplete history")} · ${s.fallback} / ${s.n} · ${escape(study.method.version)}</p>
    <p>${L("相邻窗口有关联。不同粒度、不同样本与网站实发预报不能直接排名。","相鄰時窗互相關聯。不同粒度、不同樣本與網站實發預報不可直接排名。","Adjacent windows overlap. These scores cannot rank different time grids or the issued forecasts.")}</p>
  </details>
  <div class="ds-bar"><span>${L("所有时距 · 逐窗配对","全部時距 · 逐窗配對","Individual pairs · all horizons")}</span>
    <button class="tw-button tw-button-small" type="button" data-export ${s.n?"":"disabled"}>${icon("ph-download-simple")} CSV</button></div>`;
}

function plot(host,study,r,pairs) {
  const data=pairs.filter(p=>p.minutes===r.minutes);
  const series=[
    ["initial",naive(),"--text-3",true],["estimate",experimental(),"--series-1",false],["actual",observed(),"--text",false],
  ].map(([key,label,token,dashed])=>({label,color:cssVar(token),dashed,digits:1,gapMs:study.stepMinutes*60000,
    points:data.map(p=>({t:p.targetMs,v:p[key]}))}));
  host.querySelector("[data-legend]").innerHTML=legend(series);
  lineChart(host.querySelector("[data-curve]"),{label:name(),xMin:study.start,xMax:study.stop,unit:"ppm",series,minSpan:50,
    emptyText:L("尚无配对","暫無配對","No paired samples")});
}

async function exportStudy(study,pairs) {
  const {downloadCsv}=await import("./export.js");
  const header=["method","site","step_min","horizon_min","origin_window_end_utc","target_window_end_utc","target_work_hours","active",
    "fallback","persistence_ppm","candidate_ppm","observed_ppm","persistence_abs_error","candidate_abs_error"];
  const rows=pairs.map(p=>[study.method.version,"ZB202",study.stepMinutes,p.minutes,new Date(p.startMs).toISOString(),
    new Date(p.targetMs).toISOString(),Number(p.work),Number(p.active),Number(p.fallback),p.initial,p.estimate,p.actual,
    Math.abs(p.initial-p.actual),Math.abs(p.estimate-p.actual)]);
  downloadCsv("ZB202-CO2-decay-"+study.days+"d-"+study.stop+".csv",header,rows);
}

export function openMixing(history) {
  openDecay(history,"mixing");
}

export function openDecay(history,mode="trial") {
  const dialog=document.createElement("dialog");
  dialog.className="dg-dialog glass-thick ds-study";
  dialog.setAttribute("aria-labelledby","ds-title");
  dialog.innerHTML=`<header class="tw-panel-head"><h2 id="ds-title">${name()}</h2><button type="button" class="tw-icon-button" data-close aria-label="${escape(t("close"))}">${icon("ph-x")}</button></header>
    <div class="dg-modal">
    <div class="ds-nav">
    <div class="tw-seg" role="group" aria-label="${name()}">
      ${option("study-mode","trial",L("预测回测","預測回測","Backtest"),mode==="trial")}
      ${option("study-mode","mixing",L("物理自校准","物理自校準","Calibration"),mode==="mixing")}
    </div>
    <div class="tw-seg" role="group" aria-label="${L("历史范围","歷史範圍","History range")}">
    ${[7,30].map(n=>option("days",n,day(n),false)).join("")}</div></div>
    <p class="ds-readonly">${L("独立历史试验 · 不参与控制","獨立歷史試驗 · 不參與控制","Historical experiment · No control")}</p>
    <div data-study></div></div>`;
  const host=dialog.querySelector("[data-study]");
  let controller,study,mixing,dispose,pairs=[];
  function show(i=0){
    dispose?.();
    dispose=null;
    if(mode==="mixing"){
      const snapshot=live()?issuedMixingSnapshot(recommendationState()):null;
      dispose=mountMixing(host,mixing,snapshot);
      return;
    }
    const r=study.horizons[i];
    const wasFocused=host.contains(document.activeElement);
    host.innerHTML=fields(study,r);
    if(wasFocused)host.querySelector('[data-horizon][aria-pressed="true"]').focus({preventScroll:true});
    plot(host,study,r,pairs);
  }
  async function load(days){
    controller?.abort();
    dispose?.();
    dispose=null;
    controller=new AbortController();
    const {signal}=controller;
    study=null;
    const busy=L("核对传感器窗口","核對感測器時窗","Matching sensor windows");
    host.innerHTML=`<p role="status">${busy}…</p>`;
    for(const b of dialog.querySelectorAll("[data-days]"))b.setAttribute("aria-pressed",String(Number(b.dataset.days)===days));
    try {
      if(!live())throw new Error("offline");
      const input=history?.days===days?history:await loadRange(provider(),days,{signal,priority:()=>"co2",airOnly:true,
        onProgress:p=>{if(!signal.aborted)host.querySelector("p").textContent=busy+" · "+p.done+" / "+p.total;}});
      if(signal.aborted)return;
      pairs=[];
      const now=Date.now();
      study=live()&&decayTrial(input,now,{onPair:row=>pairs.push(row)});
      mixing=study&&mixingCalibration(input,now);
      if(!study||!mixing)throw new Error("unsupported history");
      show();
    }catch(e) {
      if(signal.aborted)return;
      host.innerHTML=`<p role="alert">${L("无法取得符合要求的现场历史。请在实时模式连接 ZB202。","無法取得符合條件的歷史。請在即時模式連接 ZB202。","No eligible site history. Connect to live ZB202.")}</p>
        <button class="tw-button tw-button-small" data-days="${days}">${L("重试","重試","Retry")}</button>`;
    }
  }
  dialog.addEventListener("click",event=>{
    const btn=event.target.closest("button");
    if(!btn)return;
    if(btn.hasAttribute("data-close"))dialog.close();
    if(btn.dataset.studyMode&&btn.dataset.studyMode!==mode){
      mode=btn.dataset.studyMode;
      for(const b of dialog.querySelectorAll("[data-study-mode]"))b.setAttribute("aria-pressed",String(b.dataset.studyMode===mode));
      if(study)show();
    }
    if(btn.dataset.days)void load(Number(btn.dataset.days));
    if(study&&btn.dataset.horizon)show(Number(btn.dataset.horizon));
    if(study&&btn.hasAttribute("data-export"))void exportStudy(study,pairs);
  });
  dialog.addEventListener("close",()=>{controller?.abort();dispose?.();dialog.remove();},{once:true});
  document.body.append(dialog);
  dialog.showModal();
  void load(history?.days||(mode==="mixing"?30:7));
}

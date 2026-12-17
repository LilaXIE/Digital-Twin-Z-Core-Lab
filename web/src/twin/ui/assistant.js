// AI assistant (frontend). Three ways in: the ask box on the Overview, the floating button at the
// bottom right (a compact window) and the full assistant page (the window expanded, or #assistant).
// The AI tab stays the fresh-air control and forecast page; the assistant is the conversational way
// to ask about anything on the twin, that page included.
//
// Every answer arrives with the same rhythm, driven by events from the bridge (data/bridge.js):
//   step      a line per tool call, ticked off when it finishes   { kind: "step", id, label, state }
//   text      the answer, revealed letter by letter               { kind: "text", delta }
//   card      a figure that springs in under the text             { kind: "card", card: { title, value, unit, note, level } }
//   sources   where the answer comes from, as small tags          { kind: "sources", items: [{ label }] }
//   followups questions to ask next, as chips                     { kind: "followups", items: [string] }
//   done / error
// The live bridge resolves each question against telemetry and versioned model outputs.
import { t, getLang, pick } from "../i18n.js";
import { ui, settings, on, emit } from "../state.js";
import { selectedVentilationMethod } from "./policy-store.js";
import { data, provider } from "../data/store.js";
import { shortcuts } from "./assistant-suggestions.js";
import { escapeHtml, icon, toast } from "./dom.js";
import "../styles/assistant-investigation.css";

const $ = (selector, root = document) => root.querySelector(selector);
let windowEl = null;
let logEl = null;
let pending = null; // { id, message } while an answer is streaming
const thread = [];

const assistantStar = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 1C13.7 8.4 15.6 10.3 23 12C15.6 13.7 13.7 15.6 12 23C10.3 15.6 8.4 13.7 1 12C8.4 10.3 10.3 8.4 12 1Z"/></svg>';
const L=(zh,hant,en)=>pick({zh,"zh-Hant":hant,en});
const papers={mpc:"https://doi.org/10.1007/s12273-025-1300-4",agent:"https://doi.org/10.1145/3765611.3815366"};
let lastResult=null;
const attached=new WeakMap();
let activeMember;
const canUsePlanner=()=>data().kind==="live"&&data().assistantReady&&data().assistantTools&&!ui.replay;
function remoteNotice(){
  return L("在线解析会把问题和最近 3 条在线提问发送给 DeepSeek。快捷选项仅在本地处理。","線上解析會把問題及最近 3 條線上提問傳送至 DeepSeek。快捷選項僅在本機處理。","Online routing sends your question and up to 3 previous online questions to DeepSeek. Shortcuts stay local.");
}
function updateMode(){
  const external=canUsePlanner();
  windowEl.querySelector('[data-part="sub"]').textContent=connectionLabel();
  for(const el of document.querySelectorAll("[data-planner-notice]")){
    el.hidden=!external;
    el.textContent=external?remoteNotice():"";
  }
}
function suggestions(ids){
  const {titles,primary}=shortcuts(settings.role);
  return (ids||primary).map((key,i)=>titles[key]?`<button type="button" class="tw-chip" data-intent="${key}" data-q="${escapeHtml(titles[key])}" style="--i:${i}">${escapeHtml(titles[key])}</button>`:"").join("");
}
function assistantTools(live){
  const {titles}=shortcuts(settings.role);
  const tool=(key, glyph, label, detail)=>
    `<button type="button" class="tw-case-start" data-intent="${key}" data-q="${escapeHtml(titles[key])}"
       title="${escapeHtml(detail)}" aria-description="${escapeHtml(detail)}">${icon(glyph)}<span>${escapeHtml(label)}</span></button>`;
  const activity=live?tool("activity","ph-calendar-dots",L("活动规划","活動規劃","Activity plan"),
    L("试算 8 人开会 60 分钟，查看 CO₂ 与新风方案","試算 8 人開會 60 分鐘，查看 CO₂ 與鮮風方案","Explore CO₂ and ventilation for 8 people meeting for 60 minutes")):"";
  const investigate=tool("investigate","ph-magnifying-glass",titles.investigate,
    L("筛查室内读数，核对近 7 天变化、预报与新风约束","篩查室內讀數，核對近 7 天變化、預報及鮮風限制","Check readings, 7-day changes, forecasts and ventilation constraints"));
  const orders=live?`<button type="button" data-assistant-orders>${icon("ph-clipboard-text")}<span>${L("本机工单","本機工單","Local work orders")}</span></button>`:"";
  return `<div class="tw-assistant-tools">${activity}${investigate}${orders}</div>`;
}
function connectionLabel(){
  return canUsePlanner() ?
    L("DeepSeek · 本地核算","DeepSeek · 本機核算","DeepSeek · Site data"):
    L("本地查证","本機查證","Site data");
}

async function showOrders(seed){
  const member=activeMember;
  try{
    const {showAssistantCases}=await import("./assistant-cases.js");
    if(member===activeMember&&data().kind==="live"&&!ui.replay)showAssistantCases(seed);
  }catch{
    toast(L("无法打开本机工单，请重新加载。","無法開啟本機工單，請重新載入。","Could not open local work orders. Please reload."));
  }
}

function build() {
  // Ask box on the Overview, just above the tab bar.
  document.body.insertAdjacentHTML("beforeend", `
    <form class="tw-ask" id="ask-box" autocomplete="off" role="search">
      <button type="button" class="tw-ask-orb" data-open-assistant>${assistantStar}</button>
      <input id="ask-input" type="text" maxlength="400" enterkeyhint="send" aria-describedby="ask-notice">
      <button type="submit" class="tw-ask-send" data-part="send" disabled>${icon("ph-arrow-up")}</button>
      <div class="tw-ask-suggest" id="ask-suggest"></div>
    </form>
    <section class="tw-assistant" id="assistant" role="dialog" aria-labelledby="assistant-title" hidden>
      <header class="tw-assistant-head">
        <span class="tw-ask-orb" aria-hidden="true">${assistantStar}</span>
        <div><h2 id="assistant-title"></h2><p data-part="sub"></p></div>
        <button type="button" class="tw-icon-button" data-action="new">${icon("ph-note-pencil")}</button>
        <button type="button" class="tw-icon-button" data-action="expand">${icon("ph-arrows-out-simple")}</button>
        <button type="button" class="tw-icon-button" data-action="close">${icon("ph-x")}</button>
      </header>
      <div class="tw-assistant-log" id="assistant-log" aria-live="polite"></div>
      <small id="assistant-notice" data-planner-notice hidden></small>
      <form class="tw-assistant-input" id="assistant-form" autocomplete="off">
        <textarea rows="1" maxlength="400" enterkeyhint="send" aria-describedby="assistant-notice"></textarea>
        <button type="submit" class="tw-ask-send" disabled>${icon("ph-arrow-up")}</button>
      </form>
    </section>`);
  windowEl = $("#assistant");
  logEl = $("#assistant-log");

  const box = $("#ask-box");
  box.querySelector("[data-open-assistant]").addEventListener("click", () => openAssistant());
  const input = $("#ask-input");
  input.addEventListener("input", () => { box.querySelector('[data-part="send"]').disabled = !input.value.trim(); });
  box.addEventListener("submit", (event) => { event.preventDefault(); const q = input.value.trim(); if (!q) return; input.value = ""; input.blur(); box.querySelector('[data-part="send"]').disabled = true; openAssistant(); ask(q); });
  let hideSuggestions;
  box.addEventListener("focusin", event => {
    clearTimeout(hideSuggestions);
    if (event.target === input) box.classList.add("is-open");
  });
  box.addEventListener("focusout", event => {
    if (box.contains(event.relatedTarget)) return;
    // Safari can report a null destination while pressing a suggestion.
    // Keep its target mounted through activation, even before focus settles.
    hideSuggestions = setTimeout(() => {
      if (!box.contains(document.activeElement)) box.classList.remove("is-open");
    }, 160);
  });
  const chooseSuggestion=event=>{
    const chip = event.target.closest("[data-q]");
    if (!chip) return;
    event.preventDefault();
    input.blur();
    openAssistant();
    ask(chip.dataset.q,chip.dataset.intent);
  };
  $("#ask-suggest").addEventListener("pointerdown",chooseSuggestion);
  $("#ask-suggest").addEventListener("click",event=>{if(event.detail===0)chooseSuggestion(event);});

  windowEl.querySelector('[data-action="close"]').addEventListener("click", () => closeAssistant());
  windowEl.querySelector('[data-action="expand"]').addEventListener("click", () => setPage(!windowEl.classList.contains("is-page")));
  windowEl.querySelector('[data-action="new"]').addEventListener("click", () => { cancelPending(); thread.length = 0; lastResult=null; renderEmpty(); });
  const form = $("#assistant-form");
  const area = form.querySelector("textarea");
  const grow = () => { area.style.height = "auto"; area.style.height = `${Math.min(area.scrollHeight, 128)}px`; form.querySelector("button").disabled = !area.value.trim(); };
  area.addEventListener("input", grow);
  area.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); } });
  form.addEventListener("submit", (event) => { event.preventDefault(); const q = area.value.trim(); if (!q || pending) return; area.value = ""; grow(); ask(q); });
  logEl.addEventListener("click", async (event) => {
    if(event.target.closest("[data-assistant-orders]")){showOrders();return;}
    const chip=event.target.closest("[data-q]");
    if(chip&&!pending)ask(chip.dataset.q,chip.dataset.intent);
    const btn=event.target.closest("[data-evidence]");
    if(!btn)return;
    const attachedAction=attached.get(btn);
    if(!attachedAction)return;
    const {action,text}=attachedAction;
    if(action.kind==="activity-change"){
      if(!pending)ask(action.question,"activity");
      return;
    }
    if(action.kind==="order"){showOrders(action.seed);return;}
    const tools=await import("./assistant-tools.js");
    if(action.kind==="note"){tools.saveSummary(text,attachedAction.caseFile);return;}
    if(action.kind==="activity"){
      try{
        const reply=await tools.openTool(action);
        if(reply?.start===action.intent.start)closeAssistant();
        else toast(reply?.text||t("assistantError"));
      }catch{toast(t("assistantError"));}
      return;
    }
    closeAssistant();
    await tools.openTool(action);
  });
  document.addEventListener("keydown", (event) => {
    if(event.target.closest?.("dialog.dc-dialog"))return;
    if (event.key === "Escape" && !windowEl.hidden) {
      event.stopImmediatePropagation();
      closeAssistant();
    }
  },true);
  window.addEventListener("hashchange", fromHash);
}

function relabel() {
  $("#ask-box [data-open-assistant]").setAttribute("aria-label", t("assistantTitle"));
  $("#ask-input").placeholder = t("askPlaceholder");
  $("#ask-input").setAttribute("aria-label", t("askPlaceholder"));
  $("#ask-box [data-part='send']").setAttribute("aria-label", t("askSend"));
  $("#ask-suggest").innerHTML = `<div class="tw-chips">${suggestions(["investigate","activity"])}${suggestions()}</div>
    <small id="ask-notice" data-planner-notice hidden></small>`;
  $("#assistant-title").textContent = t("assistantTitle");
  updateMode();
  windowEl.querySelector('[data-action="close"]').setAttribute("aria-label", t("close"));
  windowEl.querySelector('[data-action="new"]').setAttribute("aria-label", t("assistantNew"));
  windowEl.querySelector('[data-action="new"]').title = t("assistantNew");
  const page = windowEl.classList.contains("is-page");
  windowEl.querySelector('[data-action="expand"]').setAttribute("aria-label", t(page ? "collapse" : "expand"));
  windowEl.querySelector('[data-action="expand"]').title = t(page ? "collapse" : "expand");
  $("#assistant-form textarea").placeholder = t("assistantInput");
  $("#assistant-form textarea").setAttribute("aria-label", t("assistantInput"));
  $("#assistant-form button").setAttribute("aria-label", t("askSend"));
  if (!thread.length) renderEmpty();
}

function renderEmpty() {
  const live=data().kind==="live"&&!ui.replay;
  const intro=live?t("assistantIntro"):L("比较新风方案、核对预测或整理交接。","比較鮮風方案、核對預測或整理交接。","Compare ventilation options, verify forecasts or prepare a handover.");
  logEl.innerHTML = `<div class="tw-assistant-empty">
      <span class="tw-ask-orb is-large" aria-hidden="true">${assistantStar}</span>
      <h3>${escapeHtml(t("assistantHello"))}</h3>
      <p>${escapeHtml(intro)}</p>
      <div class="tw-chips">${suggestions()}</div>
      ${assistantTools(live)}
    </div>`;
}

export function openAssistant({ page = false } = {}) {
  if (!windowEl) return;
  relabel();
  if (page) setPage(true);
  if (!windowEl.hidden) return;
  windowEl.hidden = false;
  document.body.toggleAttribute("data-assistant", true);
  document.body.toggleAttribute("data-assistant-page", windowEl.classList.contains("is-page"));
  windowEl.classList.remove("is-leaving");
  requestAnimationFrame(() => windowEl.classList.add("is-open"));
  setTimeout(() => $("#assistant-form textarea")?.focus({ preventScroll: true }), 220);
}

export function closeAssistant() {
  if (!windowEl || windowEl.hidden) return;
  windowEl.classList.remove("is-open");
  windowEl.classList.add("is-leaving");
  document.body.removeAttribute("data-assistant");
  document.body.removeAttribute("data-assistant-page");
  if (window.location.hash === "#assistant") history.replaceState(null, "", window.location.pathname + window.location.search);
  setTimeout(() => { if (!windowEl.classList.contains("is-open")) { windowEl.hidden = true; windowEl.classList.remove("is-leaving"); setPage(false); } }, 260);
}

function setPage(page) {
  windowEl.classList.toggle("is-page", page);
  document.body.toggleAttribute("data-assistant-page", page && !windowEl.hidden);
  const button = windowEl.querySelector('[data-action="expand"]');
  button.innerHTML = icon(page ? "ph-arrows-in-simple" : "ph-arrows-out-simple");
  button.setAttribute("aria-label", t(page ? "collapse" : "expand"));
  button.title = t(page ? "collapse" : "expand");
}

function fromHash() {
  if (window.location.hash === "#assistant") openAssistant({ page: true });
}

// ---- One exchange ----
function cancelPending() {
  if (!pending) return;
  pending.controller?.abort();
  if(pending.id)provider().cancelAssistant?.(pending.id);
  pending.stop?.();
  pending = null;
}

function scrollToEnd() {
  // Keep the first line (including any hold) visible for a long answer.
  const last=logEl.lastElementChild;
  const top=last ? last.getBoundingClientRect().top-logEl.getBoundingClientRect().top+logEl.scrollTop-10 : logEl.scrollHeight;
  logEl.scrollTo({top:Math.min(top,logEl.scrollHeight),behavior:"smooth"});
}

async function ask(question,shortcut,meeting) {
  if (pending) return;
  if (!thread.length) logEl.innerHTML = "";
  thread.push({ role: "user", text: question });
  logEl.insertAdjacentHTML("beforeend", `<div class="tw-msg is-user"><p>${escapeHtml(question)}</p></div>`);
  logEl.insertAdjacentHTML("beforeend", `<div class="tw-msg is-assistant is-thinking">
      <ol class="tw-steps" data-part="steps"></ol>
      <div class="tw-answer" data-part="text"></div>
      <div class="tw-answer-cards" data-part="cards"></div>
      <div class="tw-sources" data-part="sources"></div>
      <div class="tw-evidence-actions" data-part="actions"></div>
      <div class="tw-chips" data-part="followups"></div>
    </div>`);
  const message = logEl.lastElementChild;
  scrollToEnd();
  const writer = typewriter(message.querySelector('[data-part="text"]'));
  const job={id:null,message,stop:writer.stop,controller:new AbortController()};
  pending=job;
  const post=event=>{if(pending===job)handle(message,writer,event);};
  const stage=(label,state="done")=>post({kind:"step",id:"analysis",label,state});
  const direct=L("本地查证","本機查證","Local evidence");
  let ended=false;
  try {
    const tools=await import("./assistant-tools.js");
    if(pending!==job)return;
    const origin=tools.activeTrial();
    const previous=lastResult;
    const input=tools.localRequest(question,shortcut,previous);
    if(previous?.activity)lastResult={...previous,activity:null};
    const remote=canUsePlanner();
    // Explicit schedules stay local. Free-form questions may still resolve
    // to the bounded activity tool via the bridge's DeepSeek planner.
    const route=remote&&!shortcut&&input?.mode!=="readonly"&&input?.mode!=="activity"&&(data().assistantTools||!input);
    const requests=[];
    let streamed=false;
    const resolve=async(planned,via,computed)=>{
      let preview;
      const skip=new AbortController();
      const onProgress=progress=>{
        const state=L("核对七天历史","核對七天歷史","Checking seven days");
        stage(state+(progress?.total?" · "+progress.done+" / "+progress.total:""),"run");
      };
      const onPreview=({title,checks})=>{
        if(pending!==job)return;
        onProgress();
        preview=message.querySelector('[data-part="cards"]');
        preview.innerHTML=`<section class="tw-case-preview"><strong>${escapeHtml(title)}</strong>
          <p>${escapeHtml(checks.join(" "))}</p>
          <button class="tw-button tw-button-small" type="button">${L("跳过历史，先看其余结果","略過歷史，先看其餘結果","Skip history and show available checks")}</button></section>`;
        preview.querySelector("button").addEventListener("click",()=>skip.abort(),{once:true});
      };
      let answers;
      try{
        answers=computed||await tools.resolveTools(planned,question,previous,origin,{signal:job.controller.signal,onPreview,onProgress,skipHistory:skip.signal});
      }finally{
        if(preview)preview.textContent="";
      }
      if(pending!==job)return false;
      if(!answers.length)return false;
      stage(via);
      const followups=new Set(),notes=new Set(),used=new Set();
      const area=message.querySelector('[data-part="actions"]');
      for(const a of answers){
        lastResult={mode:a.mode,trial:a.trial||lastResult?.trial,
          activity:a.activity&&{...a.activity,askFlex:a.askFlex}};
        post({kind:"text",delta:(streamed?"\n\n":"")+a.text});
        streamed=true;
        if(a.sections){
          message.querySelector('[data-part="cards"]').insertAdjacentHTML("beforeend",tools.renderInvestigation(a.sections,escapeHtml));
        }
        for(const card of a.cards)post({kind:"card",card});
        for(const source of a.sources)notes.add(source.label);
        for(const q of a.followups)followups.add(q);
        for(const act of a.actions) {
          if(used.has(act.label))continue;
          used.add(act.label);
          if(act.kind==="paper"&&Object.hasOwn(papers,act.paper)){
            area.insertAdjacentHTML("beforeend",`<a class="tw-button tw-button-small" target="_blank" rel="noopener noreferrer" href="${papers[act.paper]}">${escapeHtml(act.label)} ${icon("ph-arrow-up-right")}</a>`);
            continue;
          }
          area.insertAdjacentHTML("beforeend",`<button type="button" class="tw-button tw-button-small" data-evidence>${icon(act.kind==="note"?"ph-download-simple":act.kind==="order"?"ph-clipboard-text":"ph-arrow-up-right")}${escapeHtml(act.label)}</button>`);
          attached.set(area.lastElementChild,{action:act,text:a.handover||a.download||a.text,caseFile:!!a.download});
          if(act.kind==="activity-change"){
            const button=area.lastElementChild;
            button.disabled=true;
            writer.then(()=>{button.disabled=false;});
          }
        }
      }
      post({kind:"sources",items:[...notes].map(label=>({label}))});
      writer.then(()=>{
        message.querySelector('[data-part="followups"]').innerHTML=suggestions([...followups].slice(0,3));
        scrollToEnd();
      });
      return true;
    };
    const finishLocal=async(fallback=false)=>{
      if(ended||pending!==job)return;
      ended=true;
      const label=fallback?L("模型未响应 · 本地查证","模型未回應 · 本機查證","Planner unavailable · Local evidence"):direct;
      if(!input||!await resolve([input],label)){
        if(pending!==job)return;
        stage(label);
        post({kind:"text",delta:L("这个问题需要进一步解析。当前可直接核查以下内容，或提问「10 分钟后多 4 人呢？」。","此問題需要進一步解析。目前可直接核查以下內容，或提問「10 分鐘後多 4 人呢？」。","This requires further interpretation. Try one of these checks or ask “4 more people in 10 minutes?”")});
        writer.then(()=>{message.querySelector('[data-part="followups"]').innerHTML=suggestions();scrollToEnd();});
      }
      post({kind:"done"});
    };
    if(meeting){
      await resolve([],direct,[meeting]);
      ended=true;
      post({kind:"done"});
      return;
    }
    if(input?.mode==="events"){
      const working=L("正在核对历史窗口","正在核對歷史時窗","Checking history");
      stage(working,"run");
      const {answerEvents}=await import("./assistant-events.js");
      if(pending!==job)return;
      const answer=await answerEvents(input,job.controller.signal,progress=>{
        if(progress?.total)stage(working+" · "+progress.done+" / "+progress.total,"run");
      });
      if(pending!==job)return;
      await resolve([],direct,[answer]);
      ended=true;
      post({kind:"done"});
      return;
    }
    if(!route){await finishLocal();return;}
    const steps=L("DeepSeek 正在理解问题","DeepSeek 正在理解問題","DeepSeek is interpreting your question");
    const routed=L("DeepSeek 理解问题 · 现场查证","DeepSeek 理解問題 · 現場查證","DeepSeek routing · Site evidence");
    stage(steps,"run");
    const onEvent=async event=>{
      if(pending!==job||ended)return;
      try{
        if(event.kind==="workspace"){
          if(Array.isArray(event.requests))requests.push(...event.requests.slice(0,3));
          return;
        }
        if(event.kind==="done"){
          stage(routed);
          if(requests.length)await resolve(requests,routed);
          if(pending!==job)return;
          if(!streamed){await finishLocal(true);return;}
          ended=true;
        }
        if(event.kind==="error"){
          if(!streamed){await finishLocal(true);return;}
          stage(steps,"fail");ended=true;
        }
        if(event.kind==="text"&&event.delta)streamed=true;
        post(event);
      }catch{
        ended=true;
        post({kind:"error"});
      }
    };
    const context={lang:getLang(),view:ui.view,method:ui.view==="ai"?selectedVentilationMethod():"hybrid",
      workspaceVersion:1,previous:thread.slice(0,-1).filter(v=>v.role==="user"&&v.remote).slice(-3).map(v=>v.text)};
    const sent=thread.at(-1);
    job.id=provider().askAssistant?.(question,context,onEvent);
    if(job.id)sent.remote=true;
    if(!job.id)await finishLocal(true);
  }catch{
    post({kind:"error"});
  }
}
function handle(message, writer, event) {
  const part = (name) => message.querySelector(`[data-part="${name}"]`);
  switch (event.kind) {
    case "step": {
      const steps = part("steps");
      let row = steps.querySelector(`[data-step="${CSS.escape(String(event.id))}"]`);
      if (!row) { steps.insertAdjacentHTML("beforeend", `<li data-step="${escapeHtml(String(event.id))}"><i class="tw-step-mark" aria-hidden="true"></i><span></span></li>`); row = steps.lastElementChild; }
      row.querySelector("span").textContent = event.label || "";
      row.dataset.state = event.state || "run";
      break;
    }
    case "text":
      message.classList.remove("is-thinking");
      writer.push(event.delta || "");
      break;
    case "card": {
      const c = event.card || {};
      part("cards").insertAdjacentHTML("beforeend", `<article class="tw-answer-card"${c.level ? ` data-level="${escapeHtml(c.level)}"` : ""}><small>${escapeHtml(c.title || "")}</small><strong><span class="tw-num">${escapeHtml(String(c.value ?? ""))}</span>${c.unit ? `<span class="tw-unit">${escapeHtml(c.unit)}</span>` : ""}</strong>${c.note ? `<span>${escapeHtml(c.note)}</span>` : ""}</article>`);
      break;
    }
    case "sources":
      writer.then(() => { part("sources").innerHTML += (event.items || []).map((item, index) => `<span class="tw-source" style="--i:${index}">${icon("ph-database")}${escapeHtml(item.label || "")}</span>`).join(""); scrollToEnd(); });
      break;
    case "followups":
      writer.then(() => { part("followups").innerHTML = (event.items || []).map((q, index) => `<button type="button" class="tw-chip" data-q="${escapeHtml(q)}" style="--i:${index}">${escapeHtml(q)}</button>`).join(""); scrollToEnd(); });
      break;
    case "error":
      message.classList.remove("is-thinking");
      writer.push(event.message || t("assistantError"));
      // falls through
    case "done":
      writer.then(() => { message.classList.remove("is-thinking"); message.classList.add("is-done"); thread.push({ role: "assistant", text: writer.text() }); pending = null; scrollToEnd(); });
      break;
    default:
      break;
  }
  scrollToEnd();
}

// Reveals text at a steady pace (a timer, not animation frames, so a busy 3D frame never stalls
// it); speeds up when a long reply is waiting.
function typewriter(element) {
  let queue = "";
  let shown = "";
  let timer = 0;
  let waiters = [];
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const tick = () => {
    const step = reduced ? queue.length : 4 + Math.floor(queue.length / 10);
    shown += queue.slice(0, step);
    queue = queue.slice(step);
    element.textContent = shown;
    if (queue) timer = setTimeout(tick, 24);
    else { timer = 0; const done = waiters; waiters = []; done.forEach((fn) => fn()); }
  };
  return {
    push(text) { queue += text; if (!timer) timer = setTimeout(tick, 24); },
    then(fn) { if (!queue && !timer) fn(); else waiters.push(fn); },
    text: () => shown + queue,
    stop() { clearTimeout(timer); timer = 0; queue = ""; waiters = []; },
  };
}

export function initAssistant() {
  build();
  relabel();
  fromHash();
  on("settings", relabel);
  on("assistant-cases",()=>showOrders());
  window.addEventListener("storage",event=>{
    if(!event.key||event.key==="zb202:cases:1:site")emit("assistant-cases-changed");
  });
  on("assistant-investigate",detail=>{
    openAssistant({page:true});
    const titles=shortcuts(settings.role).titles;
    const id="case-"+detail?.metric;
    const action=Object.hasOwn(titles,id)?id:"investigate";
    if(!pending)ask(titles[action],action);
  });
  on("assistant-trial",meeting=>{
    openAssistant();
    if(!pending) {
      lastResult=null;
      if(meeting?.mode==="meeting")ask(meeting.question,"meeting",meeting);
      else ask(shortcuts(settings.role).titles.guard,"guard");
    }
  });
  activeMember=data().member?.name;
  on("data",e=>{
    const member=data().member?.name;
    if(e?.kind==="dataset"||activeMember!==member){
      document.querySelector("dialog[data-assistant-orders]")?.close();
      activeMember=member;
      $("#ask-input").value="";
      $("#assistant-form textarea").value="";
      $("#ask-box [data-part=send]").disabled=true;
      $("#assistant-form button").disabled=true;
      cancelPending();
      thread.length=0;lastResult=null;relabel();
    } else if(e?.kind==="connection")updateMode();
  });
}

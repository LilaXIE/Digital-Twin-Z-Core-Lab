import { pick, t } from "../i18n.js";
import { icon, escapeHtml, toast } from "./dom.js";
import { openCases } from "./themes/diagnostic-cases.js";
import { caseDraft } from "./assistant-case-proof.js";
import "../styles/diagnostics.css";

const L=(zh,hant,en)=>pick({zh,"zh-Hant":hant,en});
function show(heading,body){
  const dialog=document.createElement("dialog");
  dialog.className="dg-dialog glass-thick tw-diag";
  dialog.dataset.assistantOrders="";
  dialog.setAttribute("aria-labelledby","assistant-orders-title");
  dialog.innerHTML=`<header class="tw-panel-head"><h2 id="assistant-orders-title">${escapeHtml(heading)}</h2>
    <button type="button" class="tw-icon-button tw-close" aria-label="${escapeHtml(t("close"))}">${icon("ph-x")}</button>
    </header><div class="dg-modal">${body}</div>`;
  document.body.append(dialog);
  dialog.querySelector(".tw-close").onclick=()=>dialog.close();
  dialog.addEventListener("close",()=>dialog.remove(),{once:true});
  dialog.showModal();
  return dialog;
}

export function showAssistantCases(seed) {
  if(document.querySelector("dialog.dc-dialog[open]"))return;
  const draft=seed?caseDraft(seed,L):null;
  if(seed&&!draft){
    toast(L("无法核对这份调查的证据，请重新调查。","無法核對此份調查的證據，請重新調查。","Evidence could not be verified. Run the investigation again."));
    return;
  }
  openCases({ctx:null,kind:"site",investigation:draft,fromAssistant:true,show,L});
}

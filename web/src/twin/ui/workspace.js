import { settings, ui, on, updateSetting, setView, select, emit } from "../state.js";
import { WORKSPACES, workspace } from "../data/workspaces.js";
import { pick } from "../i18n.js";
import { escapeHtml as esc, icon, closePopover } from "./dom.js";
import { diagnose, showWorkOrders } from "./panel.js";
import { stopReplay } from "../data/replay.js";
import { deviceById } from "../data/devices.js";

const L = (zh,tc,en)=>pick({zh,"zh-Hant":tc,en});
let module, request, frame, hub;
const title = ()=>L("工作身份","工作身分","Work profile");

export function profilePicker(describe = false) {
  const item = workspace(settings.role);
  const help = L("仅调整本机布局，控制权限不变。","僅調整本機版面，控制權限不變。","Layout only. Control permissions are unchanged.");
  const options = WORKSPACES.map(w=>`<option value="${w.id}" ${w.id===item.id?"selected":""}>${esc(L(...w.name))}</option>`).join("");
  return `<div class="wp-choose">
    <label>${icon(item.icon)}<span>${title()}</span>
      <select data-work-profile aria-label="${title()}">${options}</select>
    </label>
    ${describe?`<p>${esc(L(...item.hint))}</p><small>${help}</small>`:""}
  </div>`;
}

export function profileSettings() {
  return profilePicker(true) + (settings.role!=="all" ? `<div class="tw-menu-row"><span>${L("显示全部面板","顯示全部面板","Show all panels")}</span>
    <label class="tw-switch"><input type="checkbox" role="switch" data-all-panels ${ui.showAllPanels?"checked":""} aria-label="${L("全部面板","全部面板","All panels")}"><span></span></label></div>`:"") +
    `<div class="tw-menu-row"><span>${L("室内数据屏","室內數據屏","In-room display")}<small>${L("仅在三维模型中显示","只在三維模型中顯示","Virtual display in this model only")}</small></span>
    <label class="tw-switch"><input type="checkbox" role="switch" data-toggle="wallDisplay" aria-label="${L("室内数据屏","室內數據屏","In-room display")}" ${settings.wallDisplay?"checked":""}><span></span></label></div>
    <div class="tw-menu-row"><span>${L("座椅示意","座椅示意","Illustrative chairs")}<small>${L("依桌下测点排列，原 BIM 不含座椅","依桌下測點排列，原 BIM 不含座椅","Placed by seat sensors. Chairs are absent from the IFC.")}</small></span>
    <label class="tw-switch"><input type="checkbox" role="switch" data-toggle="showSeats" aria-label="${L("座椅示意","座椅示意","Illustrative chairs")}" ${settings.showSeats?"checked":""}><span></span></label></div>`;
}

let ratio = 25;
let expanded = false;
function refresh() {
  if (frame) return;
  frame = requestAnimationFrame(draw);
}

async function draw() {
  frame = null;
  document.body.dataset.profile = settings.role;
  if (settings.role === "all" || ui.view !== "home" || ui.selection || ui.replay) {
    hub.hidden=true;
    const card = document.querySelector("#mobile-work");
    if (card) card.hidden=true;
    return;
  }
  if (!module) {
    request ||= import("./workspace-cards.js");
    try { module = await request; refresh(); }
    catch (error) {
      request = null;
      console.warn("Work profile unavailable", error);
      document.body.dataset.profile = "all";
    }
    return;
  }
  const mobile = document.body.hasAttribute("data-mobile");
  const target = mobile ? document.querySelector("#mobile-work") : hub;
  if (!target) return;
  const content = module.cards(ratio);
  const html = `<section class="wp-card wp-main glass-thick">
    <header>${icon(workspace(settings.role).icon)}<h2>${esc(L(...workspace(settings.role).name))}</h2>
      <button class="wp-more" type="button" data-work-action="expand" aria-expanded="${expanded}">${expanded?L("收起","收起","Less"):L("详情","詳情","Details")}${icon(expanded?"ph-caret-up":"ph-caret-down")}</button>
    </header>${content.main}
  </section>
  <section class="wp-card wp-side glass-thick">${content.side}</section>`;
  if (target.wpContent !== html) {
    const active = target.contains(document.activeElement) ? document.activeElement.dataset?.workAction : null;
    const offsets = [...target.children].map(c=>c.scrollTop);
    target.innerHTML = html;
    target.wpContent = html;
    if (active) [...target.querySelectorAll("[data-work-action]")].find(b=>b.dataset.workAction===active)?.focus({preventScroll:true});
    [...target.children].forEach((c,i)=>{ c.scrollTop=offsets[i] || 0; });
  }
  target.toggleAttribute("data-expanded",expanded);
  target.hidden = false;
  hub.hidden = mobile;
}

function act(action) {
  if (!action) return;
  const [kind, arg] = action.split(":");
  if (kind === "expand") { expanded=!expanded; refresh(); return; }
  if (kind === "rate") { if (["10","25","50"].includes(arg)) ratio = Number(arg); refresh(); return; }
  if (kind === "cases") { showWorkOrders(); return; }
  if (kind === "diagnose") { diagnose(arg); return; }
  if (kind === "evidence" && arg==="AM308-01") {
    void import("./open-evidence.js").then(m=>m.openEvidence(arg,"pm25"));
    return;
  }
  if (kind === "weekly") { void module.weekly(); return; }
  if (kind === "sensor" && !deviceById(arg)) return;
  if (document.body.hasAttribute("data-mobile") && !(kind==="view" && arg==="ai")) {
    const url = new URL(location.href);
    url.searchParams.set("bim","1");
    url.hash = kind==="sensor" ? "sensor=" + encodeURIComponent(arg) : arg;
    window.location.assign(url.href);
    return;
  }
  if (kind === "sensor") {
    setView("devices");
    select({ kind:"sensor", id:arg });
  } else if(kind === "view") setView(arg);
}

export function initWorkspace() {
  hub = document.createElement("aside");
  hub.id = "work-hub";
  hub.hidden = true;
  document.body.append(hub);
  document.addEventListener("change", event => {
    if (event.target.matches("[data-work-profile]")) {
      if (ui.replay) stopReplay();
      ui.showAllPanels = false;
      expanded = false;
      updateSetting("role",event.target.value);
      closePopover();
      if (ui.selection) select(null);
      if (ui.view !== "home") setView("home");
    } else if(event.target.matches("[data-all-panels]")) {
      ui.showAllPanels=event.target.checked;
      emit("settings", { key:"panels" });
    }
  });
  document.addEventListener("click", e=> {
    const button = e.target.closest?.("[data-work-action]");
    if (button) act(button.dataset.workAction);
  });
  for (const e of ["data","view","select","replay","settings","scene-ready","mobile-drawn"]) on(e,refresh);
  window.addEventListener("resize",refresh);
  window.addEventListener("storage",refresh);
  setInterval(()=>{ if(!document.hidden && settings.role!=="all") refresh(); },30000);
  refresh();
}

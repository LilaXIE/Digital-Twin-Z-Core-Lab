// One scene and one set of IFC anchors across all operating views.
import { pick } from "../i18n.js";
import { on, updateSetting } from "../state.js";
import { flyToView, setMepMode, sceneState } from "../scene/index.js";
import { activeHomeView, chooseHomeView } from "../scene/camera-presets.js";

export function initViewpoints() {
  const host = document.createElement("nav");
  host.className = "tw-views glass-thin";
  document.body.append(host);
  const root = document.documentElement;
  if (new URLSearchParams(location.search).get("bim") === "1") root.dataset.bim = "";
  const L = (zh, tc, en) => pick({zh,"zh-Hant":tc,en});
  function draw() {
    const options = [
      ["home","cube",L("空间","空間","Spatial")],
      ["interior","armchair",L("室内","室內","Interior")],
      ["services","pipe",L("机电","機電","MEP")],
    ];
    host.setAttribute("aria-label",L("模型视角","模型視角","Camera views"));
    host.replaceChildren();
    for (const [id,icon,text] of options) {
      const button=document.createElement("button");
      button.type="button";
      button.dataset.angle=id;
      button.setAttribute("aria-pressed",String(activeHomeView()===id));
      button.innerHTML=`<i class="ph ph-${icon}" aria-hidden="true"></i>${text}`;
      host.append(button);
    }
    const note=document.createElement("button");
    note.type="button";
    note.className="tw-seat-key";
    note.title=L("座椅按桌下测点示意，点击隐藏","座椅按桌下測點示意，點擊隱藏","Chairs follow seat sensors. Click to hide.");
    note.textContent=L("座椅示意","座椅示意","Chairs · illustrative");
    note.addEventListener("click",()=>updateSetting("showSeats",false));
    host.append(note);
    if (root.hasAttribute("data-bim")) {
      const back=document.createElement("a");
      const url=new URL(location.href);
      url.searchParams.delete("bim");
      url.hash="";
      back.href=url.href;
      back.textContent=L("读数","讀數","Readings");
      host.append(back);
    }
  }
  host.addEventListener("click",event=>{
    const button=event.target.closest("button[data-angle]");
    if (!button || !sceneState.ready) return;
    chooseHomeView(button.dataset.angle);
    setMepMode("auto");
    sceneState.userMoved=false;
    document.getElementById("reset-view").hidden=true;
    for(const el of host.querySelectorAll("button[data-angle]"))el.setAttribute("aria-pressed",String(el===button));
    void flyToView("home",570);
  });
  // Apply the shared dictionary first, independent of listener registration order.
  on("setting:lang", () => queueMicrotask(draw));
  draw();
}

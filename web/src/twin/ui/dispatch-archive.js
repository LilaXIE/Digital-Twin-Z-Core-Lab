// A private replay is kept outside the detector, live store and assistant.
// It never contributes to monitoring, prediction scores or equipment settings.
import { mountDispatch } from "./robust-panel.js";
import { dateTime, pick, setLang } from "../i18n.js";
import { policyName } from "./policy-lab.js";

export async function loadReviewCase() {
  if(location.hostname!=="127.0.0.1" || !["5208","5206","5204","5202"].includes(location.port))return null;
  const response=await fetch("/__zb-review/dispatch.json",{cache:"no-store",mode:"same-origin"});
  if(!response.ok || !response.headers.get("Content-Type")?.includes("application/json"))return null;
  const review=await response.json();
  return review?.schema==="zb202.dispatch.v1" && review?.cases?.[6]?.planned ? review:null;
}

export function caseNotice(review) {
  const label=pick({zh:"现场归档复盘", "zh-Hant":"現場歸檔重播",en:"Archived site replay"});
  return label+" · "+dateTime(review.at)+" HKT";
}

// Same renderer and calculations as the Digital Twin, without the live bridge.
export function mountOffline(review,root) {
  setLang("zh");
  let people=6,method="planned";
  const host=root.querySelector("[data-rd-view]");
  root.querySelector(".rd-nav").innerHTML=["fixed","feedback","planned","hybrid"]
    .map(key=>`<button type="button" data-method="${key}">${policyName(key)}</button>`).join("");
  const draw=()=>{
    for(const el of root.querySelectorAll("[data-method]"))el.setAttribute("aria-pressed",String(el.dataset.method===method));
    for(const el of root.querySelectorAll("[data-load]"))el.setAttribute("aria-pressed",String(+el.dataset.load===people));
    mountDispatch(host,review.cases[people][method],review.assumptions);
  };
  root.addEventListener("click",e=>{
    if(e.target.dataset.method)method=e.target.dataset.method;
    else if(e.target.dataset.load)people=Number(e.target.dataset.load);
    else return;
    draw();
  });
  new ResizeObserver(draw).observe(root);
  draw();
}

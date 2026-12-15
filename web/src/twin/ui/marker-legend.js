import { pick } from "../i18n.js";
import { on } from "../state.js";
import { closePopover, openAsPopover, icon } from "./dom.js";

const words = (zh, tc, en) => pick({ zh, "zh-Hant":tc, en });
const entries = [
  ["good","设备在线","設備在線","Device online"],
  ["idle","插座在线，未确认通电","插座在線，未確認通電","Plug online, power off or unknown"],
  ["offline","离线或没有有效信号","離線或沒有有效訊號","Offline or no signal"],
  ["suspect","CO₂ 读数待核实","CO₂ 讀數待核實","Check CO₂ sensor"],
  ["fault","设备报告故障","設備報告故障","Device fault"],
];
const rings = [
  ["power","橙色外圈 · 插座通电","橙色外圈 · 插座通電","Amber ring · plug switched on"],
  ["poor","粉色外圈 · 读数越过筛查线","粉色外圈 · 讀數越過篩查線","Pink ring · reading outside limits"],
  ["history","虚线外圈 · 所选历史窗口","虛線外圈 · 所選歷史視窗","Dashed ring · historical reading"],
];

export function initLegend() {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "tw-icon-button";
  button.id = "map-key";
  button.innerHTML = icon("ph-map-pin");
  const legend = document.createElement("aside");
  legend.id = "map-key-card";
  legend.className = "tw-popover glass-thick tw-marker-key";
  legend.hidden = true;
  button.setAttribute("aria-controls",legend.id);
  button.setAttribute("aria-expanded","false");
  button.setAttribute("aria-haspopup","dialog");
  legend.setAttribute("role","dialog");
  document.querySelector("#snapshot-btn").before(button);
  document.body.append(legend);
  const rows = items => items.map(([key,...text])=>`<div class="tw-key-row"><i data-key="${key}" aria-hidden="true"></i>${words(...text)}</div>`).join("");
  function translate() {
    const title = words("测点图例","測點圖例","Sensor legend");
    button.title = title;
    legend.setAttribute("aria-label",title);
    button.setAttribute("aria-label",title);
    legend.innerHTML = `<header>${words("中心点 · 当前设备状态","中心點 · 目前設備狀態","Centre · current device state")}</header>
      ${rows(entries)}<header>${words("外圈 · 所选读数","外圈 · 所選讀數","Ring · selected reading")}</header>${rows(rings)}
      <header>${words("座位感应","座位感應","Seat sensing")}</header>
      <p>${words("空心人形表示空闲，深底人形表示已占用，问号表示缺少有效信号。","空心人形表示空閒，深底人形表示已佔用，問號表示缺少有效訊號。","Outline means vacant, a dark disc means occupied and a question mark indicates no valid signal.")}</p>
      <p>${words("标签和光圈跟随所选指标与时间。未定位的设备只显示在列表中。","標籤和光圈跟隨所選指標與時間。未定位的設備只顯示在清單中。","Labels and halos follow the metric and time. Devices without a BIM location appear only in lists.")}</p>`;
  }
  button.addEventListener("click",()=>legend.hidden ? openAsPopover(legend,button,{align:"end"}) : closePopover());
  translate();
  on("setting:lang", () => queueMicrotask(translate));
}

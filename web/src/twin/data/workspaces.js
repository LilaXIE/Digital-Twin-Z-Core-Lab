// An on-device layout preference only. Never consult it for write access.
export const WORKSPACES = [
  { id:"all", name:["综合总览","綜合總覽","Overview"], icon:"ph-squares-four",
    hint:["全部面板与现场动态","全部面板與現場動態","All panels and room status"],
    views:["home","environment","energy","devices","diagnostics","ai"] },
  { id:"facility", name:["设施经理","設施經理","Facilities manager"], icon:"ph-buildings",
    hint:["优先事项、工单进度和周报","優先事項、工單進度和週報","Priorities, work orders and weekly brief"],
    views:["home","diagnostics","environment","energy","ai"] },
  { id:"operator", name:["运维工程师","運維工程師","Operations engineer"], icon:"ph-wrench",
    hint:["设备可用性、缺测和定位复核","設備可用性、缺測和定位覆核","Fleet health, missing data and inspection"],
    views:["home","devices","diagnostics","environment","energy"] },
  { id:"energy", name:["能源分析师","能源分析師","Energy analyst"], icon:"ph-lightning",
    hint:["负荷、排程外用电和节电情景","負荷、排程外用電和節電情景","Load, out-of-hours use and scenarios"],
    views:["home","energy","ai","diagnostics"] },
  { id:"occupant", name:["空间使用者","空間使用者","Room user"], icon:"ph-armchair",
    hint:["体感、空气、座位与新风预测","體感、空氣、座位與新風預測","Comfort, air, seating and ventilation forecast"],
    views:["home","environment","ai"] },
];
export const workspace = id => WORKSPACES.find(entry => entry.id === id) || WORKSPACES[0];

export function visibleViews(role, current, showAll = false) {
  const scope = workspace(showAll ? "all" : role).views;
  // A deep link to another panel must still have a visible selected tab.
  return scope.includes(current) || !WORKSPACES[0].views.includes(current) ? scope : [...scope,current];
}

export function rankMeters(report, snapshots, suspect) {
  if (!report?.devices || report.error) return [];
  return Object.entries(report.devices).filter(([,row])=>row).map(([id,row])=>{
    const battery = snapshots.get(id)?.values?.battery;
    const gap = row.longestGapMinutes;
    const coverage = row.completeness;
    const low = Number.isFinite(battery) && battery >= 0 && battery < 20;
    const flagged = Boolean(suspect(id));
    const missing = Number.isFinite(coverage) && (coverage < 95 ||
      (row.intervalMinutes > 0 && gap > Math.max(60,row.intervalMinutes * 6)));
    return { id, coverage, gap, low, battery, flagged, missing, concern:flagged || low || missing };
  }).filter(r => r.concern || Number.isFinite(r.coverage))
    .sort((a,b)=> Number(b.concern) - Number(a.concern) || Number(b.flagged) - Number(a.flagged)
      || (a.coverage ?? 101) - (b.coverage ?? 101) || (b.gap ?? 0) - (a.gap ?? 0) || a.id.localeCompare(b.id));
}

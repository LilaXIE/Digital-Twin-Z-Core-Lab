import thresholds from "../twin/config/thresholds.json" with { type: "json" };

export const metrics = {
  co2: ["CO₂", "ppm", "cloud"],
  pm25: ["PM2.5", "µg/m³", "wind"],
  watts: ["插座功率", "W", "plug"],
  temp: ["温度", "°C", "thermometer"],
  rh: ["相对湿度", "%", "drop"],
  people: ["人数", "人", "users"],
  ahu: ["空调机组", "开 / 关", "fan"],
};
export const defaults = {
  startHour: 8, endHour: 18, weekdaysOnly: true, tariff: 1.5,
  co2: thresholds.co2.poorAbove, pm25: thresholds.pm25.poorAbove, reduction: 25,
};
export const fmt = (v, digits = 1) => Number.isFinite(v) ? Number(v.toFixed(digits)).toLocaleString("en-US", {maximumFractionDigits:digits}) : "—";
export const date = (ms) => new Date(ms).toISOString().slice(0, 10);
export const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
export const stamp = (ms) => date(ms).slice(5).replace("-", "/") + " " + clock(ms);
export const schedule = (p) => (p.weekdaysOnly ? "周一至周五" : "每天") + " " + [p.startHour,p.endHour].map(h=>String(h).padStart(2,"0")+":00").join("–");
export const pct = (v) => fmt(v*100,2)+"%";

// Co-observation is evidence for triage, not attribution. Never interpolate
// another series or substitute the closest non-missing observation.
export function atPeak(row, key) {
  const order = key === "pm25" ? ["co2", "people", "ahu", "rh"] : ["people","ahu","pm25","temp"];
  const readings = order.filter(k=>row[k]!=null).map(k=>{
    const [name,unit]=metrics[k];
    if(k==="ahu")return "机组"+(row.ahu?"开启":"关闭");
    return name+" "+fmt(row[k])+" "+unit;
  });
  return readings.length?"同一时刻　"+readings.join(" · "):"";
}

export function findIssues(a, p) {
  const issues = [];
  for (const key of ["pm25","co2"]) {
    const [label, unit, icon] = metrics[key];
    const high = a.rows.filter(r=>r[key] > p[key]);
    if (!high.length) continue;
    const peak = high.reduce((a,b)=>b[key] > a[key] ? b : a);
    const runs = [];
    for (const row of high) {
      const last = runs.at(-1);
      const span = a.sampled ? a.stepMinutes*60000 : Math.round(row.hours*3600000);
      if (last && last.end === row.t && (a.sampled || last.hours > 0)) {
        last.end += span;
        last.hours += row.hours;
        last.count++;
        last.max = Math.max(last.max,row[key]);
      } else runs.push({start:row.t, end:row.t+span, count:1, hours:row.hours, max:row[key]});
    }
    issues.push({
      key, icon, tone:key === "pm25" ? "coral" : "amber", title: key==="pm25" ? "PM2.5 浓度偏高" : "CO₂ 浓度偏高",
      short: `峰值 ${fmt(peak[key])} ${unit} · ${high.length} 个读数越线`,
      evidence: `${stamp(peak.t)}${a.bridgeStepMinutes ? "–"+clock(peak.t+a.bridgeStepMinutes*60000)+" 窗口均值" : ""} 达到 ${fmt(peak[key])} ${unit}。在 ${a.stats[key].count} 个有效读数中，${high.length} 个高于 ${fmt(p[key])} ${unit} 的筛查线，共 ${runs.length} 段。`,
      next: key === "pm25" ? "先复核测点单位和传感器状态，再用独立仪器比对。查看同一时段的室外颗粒物和清洁作业记录。" : "对照同时段的在场人数、会议记录和新风运行反馈，确认高值是否随人员集中出现，并核实传感器偏差。",
      caveat: "逐点筛查不能代替 8 小时平均评价或室内空气质量认证。" + (a.bridgeStepMinutes ? `每个读数代表一个完整的 ${a.bridgeStepMinutes} 分钟窗口。` : "时间段按连续采样的左端读数估算。"),
      runs, peak:peak.t, companion:atPeak(peak,key),
    });
  }
  if (a.offAhuHours > 0) issues.push({
    key:"ahu", icon:"fan", tone:"blue", title:"空调机组在排程外运行", short:`非工作时段开机约 ${fmt(a.offAhuHours)} h`,
    evidence:`按工作时段（${schedule(p)}）划分，机组开机记录在排程外覆盖约 ${fmt(a.offAhuHours,2)} 小时。`,
    next:"核对实际开关反馈、加班和预冷安排，记录需要保留的运行时段。", caveat:"运行状态无法代表实际功率，未推算节能量。",
  });
  if (a.offKWh > 0) issues.push({
    key:"watts", icon:"plug", tone:"blue", title:"非工作时段插座用电", short:`${fmt(a.offKWh,2)} kWh · 估算电费 HK$ ${fmt(a.offCost,2)}`,
    evidence:`工作时段为${schedule(p)}。排程外有 ${fmt(a.offPowerHours,2)} 小时有效功率，累计 ${fmt(a.offKWh,2)} kWh。按 HK$ ${fmt(p.tariff,3)}/kWh 估算费用。`,
    next:"核对持续供电清单与设备用途，区分必要负荷和可调整负荷。后续用相同口径复测。", caveat:"包含可能需要持续供电的负荷，不代表浪费或已实现的节省。",
  });
  if (a.gaps || a.invalidCells || a.invalidRows || a.duplicates || a.missing) issues.unshift({
    key:"data", icon:"database", tone:"slate", title:"采样数据需要复核", short:[
      a.gaps && `${a.gaps} 处断档`, a.invalidCells && `${a.invalidCells} 个空白或无效值`,
      a.invalidRows && `${a.invalidRows} 行无效`, a.duplicates && `${a.duplicates} 个重复时间`,
    ].filter(Boolean).join(" · "),
    evidence:`时序覆盖率 ${pct(a.coverage)}，${a.invalidRows} 行无效。已识别列中存在 ${a.invalidCells} 个空白或无效值，重复时间 ${a.duplicates} 个。`,
    next:"核对导出周期、时间戳、单位和设备离线记录。修复后重新导入原始记录。", caveat:"缺测未视作正常，断档不计入电量。时序覆盖率仅衡量时间点，不代表每列完整。",
  });
  return issues;
}

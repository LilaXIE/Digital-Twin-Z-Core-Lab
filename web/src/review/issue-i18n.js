import { fmt, metrics, pct, stamp } from "./findings.js";

const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function workingHours(p, en) {
  const days = p.weekdaysOnly ? (en ? "Mon–Fri" : "星期一至五") : (en ? "Daily" : "每天");
  const times = [p.startHour, p.endHour].map(hour => String(hour).padStart(2, "0") + ":00");
  return `${days} ${times.join("–")}`;
}

// Match atPeak's order and timestamp. In particular, a missing AHU status
// must remain absent while an observed zero means the unit was off.
function companion(row, key, en) {
  const keys = key === "pm25" ? ["co2", "people", "ahu", "rh"] : ["people", "ahu", "pm25", "temp"];
  const values = keys.filter(k => Number.isFinite(row[k])).map(k => {
    if (k === "ahu") return en ? (row.ahu ? "AHU on" : "AHU off") : (row.ahu ? "機組開啟" : "機組關閉");
    if (k === "people") return en ? count(row.people, "occupant") : `${row.people} 人`;
    const labels = en ? { rh: "RH", temp: "Temperature" } : { rh: "相對濕度", temp: "溫度" };
    return `${labels[k] ?? metrics[k][0]} ${fmt(row[k])} ${metrics[k][1]}`;
  });
  return values.length ? (en ? "At the same time · " : "同一時間　") + values.join(" · ") : "";
}

function airQuality(issue, a, p, en) {
  const { key, runs } = issue;
  const [name, unit] = metrics[key];
  const row = a.rows.find(r => r.t === issue.peak);
  const peak = `${fmt(row[key])} ${unit}`;
  const limit = `${fmt(p[key])} ${unit}`;
  const valid = a.stats[key].count;
  const high = runs.reduce((sum, run) => sum + run.count, 0);
  const time = stamp(issue.peak);
  const method = a.bridgeStepMinutes
    ? (en ? "Each reading covers one complete sampling window." : "每個讀數涵蓋一個完整的採樣時段。")
    : (en ? "Durations use the first reading of each gap-free interval." : "時長按連續採樣區間的起始讀數估算。");
  return {
    ...issue,
    companion: companion(row, key, en),
    title: en ? `Elevated ${name}` : `${name} 濃度偏高`,
    short: en ? `Peak ${peak} · ${high} above threshold` : `峰值 ${peak} · ${high} 個讀數越線`,
    evidence: en
      ? `The peak was ${peak} at ${time}. ${high} of ${count(valid, "valid reading")} exceeded the screening threshold of ${limit} across ${count(runs.length, "period")}.`
      : `${time} 錄得峰值 ${peak}。在 ${valid} 個有效讀數中，${high} 個高於 ${limit} 的篩查線，共 ${runs.length} 段。`,
    next: key === "pm25"
      ? (en ? "Check the units and sensor status, then compare with an independent meter. Review outdoor particle levels and cleaning logs for the same period."
        : "先核對單位和感應器狀態，再用獨立儀器比對。查看同一時段的室外懸浮粒子濃度和清潔紀錄。")
      : (en ? "Compare occupancy, meeting records and fresh air supply at the time of the peak. Check whether higher readings coincide with larger groups and verify sensor accuracy."
        : "對照同一時段的在場人數、會議紀錄和鮮風供應，確認高值是否與人數增加有關，並核實感應器偏差。"),
    caveat: en
      ? `Screening individual readings cannot replace an 8-hour average assessment or indoor air quality certification. ${method}`
      : `逐點篩查不能取代 8 小時平均評估或室內空氣質素認證。${method}`,
  };
}

function dataQuality(issue, a, en) {
  const { gaps, invalidCells, invalidRows, duplicates } = a;
  const problems = [
    gaps && (en ? count(gaps, "gap") : `${gaps} 處斷檔`),
    invalidCells && (en ? count(invalidCells, "blank or invalid value") : `${invalidCells} 個空白或無效值`),
    invalidRows && (en ? count(invalidRows, "invalid row") : `${invalidRows} 行無效`),
    duplicates && (en ? count(duplicates, "duplicate timestamp") : `${duplicates} 個重複時間`),
  ];
  return {
    ...issue,
    title: en ? "Check data quality" : "採樣數據需要覆核",
    short: problems.filter(Boolean).join(" · "),
    evidence: en
      ? `Timestamp coverage was ${pct(a.coverage)}. The data contained ${count(invalidRows, "invalid row")}, ${count(invalidCells, "blank or invalid value")} in recognised columns and ${count(duplicates, "duplicate timestamp")}.`
      : `時間點覆蓋率為 ${pct(a.coverage)}，${invalidRows} 行無效。已識別的欄位中有 ${invalidCells} 個空白或無效值，重複時間共 ${duplicates} 個。`,
    next: en ? "Check the sampling interval, timestamps, units and device outage logs. Reload the records after correcting any errors."
      : "核對採樣週期、時間戳、單位和設備離線紀錄。修正後重新載入原始紀錄。",
    caveat: en ? "Missing readings remain unknown. Energy totals exclude gaps. Timestamp coverage alone cannot establish whether each column is complete."
      : "缺測並未視為正常，斷檔不計入電量。時間點覆蓋率無法反映每欄的完整程度。",
  };
}

// Keep the original finding intact for follow-up records, exports and replay.
export function localizeIssue(issue, a, p, lang) {
  if (lang !== "en" && lang !== "zh-Hant") return issue;
  const en = lang === "en";
  if (issue.key === "co2" || issue.key === "pm25") return airQuality(issue, a, p, en);
  if (issue.key === "data") return dataQuality(issue, a, en);
  const schedule = workingHours(p, en);
  if (issue.key === "ahu") {
    const hours = fmt(a.offAhuHours, 2);
    return {
      ...issue,
      title: en ? "AHU running after hours" : "空調機組在排程外運行",
      short: en ? `About ${fmt(a.offAhuHours)} h outside schedule` : `非工作時段開機約 ${fmt(a.offAhuHours)} h`,
      evidence: en ? `The AHU was on for about ${hours} h outside working hours (${schedule}).`
        : `按工作時段（${schedule}）劃分，機組在排程外運行約 ${hours} 小時。`,
      next: en ? "Check the actual on/off signals, overtime and pre-cooling plans. Record which operating hours are necessary."
        : "核對實際開關訊號、加班和預冷安排，記錄需要保留的運行時段。",
      caveat: en ? "On/off signals alone cannot establish power use or energy savings."
        : "開關狀態無法反映實際功率，因此未推算節能量。",
    };
  }
  if (issue.key === "watts") {
    const hours = fmt(a.offPowerHours, 2);
    const energy = `${fmt(a.offKWh, 2)} kWh`;
    const rate = `HK$ ${fmt(p.tariff, 3)}/kWh`;
    return {
      ...issue,
      title: en ? "After-hours socket use" : "非工作時段插座用電",
      short: `${energy} · ${en ? "Est." : "估算電費"} HK$ ${fmt(a.offCost, 2)}`,
      evidence: en ? `Outside working hours (${schedule}), valid power readings covered ${hours} h and totalled ${energy}. The cost estimate uses ${rate}.`
        : `工作時段為${schedule}。排程外有 ${hours} 小時有效功率讀數，累計用電 ${energy}。電費按 ${rate} 估算。`,
      next: en ? "Identify equipment that needs continuous power and loads that can be rescheduled. Repeat the measurement on the same basis."
        : "核對長期供電清單及設備用途，區分必要負荷和可調整負荷。其後按相同方法複測。",
      caveat: en ? "Some loads may need continuous power. These figures do not establish waste or realised savings."
        : "部分設備可能需要持續供電，這些數字不代表浪費或已實現的節省。",
    };
  }
  return issue;
}

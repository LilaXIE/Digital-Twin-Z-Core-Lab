// Metric-specific evidence. A selected calendar date narrows both the data
// and the recommendation. No period totals are copied into a daily slice.
import { fmt, stamp, metrics } from "../../../review/findings.js";
import { MIN_PAIRS } from "../../../review/period.js";
import { readingText } from "../../../review/diagnostic-summary.js";

const units = key => key === "rh" ? "%" : metrics[key][1];
const deltaUnit = (key,L) => key === "rh" ? L("个百分点","個百分點","pp") : units(key);
const sign = v => (v > 0 ? "+" : "") + fmt(v,2);

export function summaryStrip(e, {L, value, unit, glyph}) {
  if (!e.count) return "";
  const k=e.key;
  const reading = n => `<b>${value(k,n)} <small>${unit(k)}</small></b>`;
  const cell = (label,row) => `<button type="button" data-at="${row.t}" title="${stamp(row.t)}">
    <span>${label} ${glyph("arrow-up-right")}</span>${reading(row[k])}<time>${stamp(row.t)}</time></button>`;
  const center = k==="ahu" ? `<b>${e.rows.filter(r=>r.ahu===1).length} / ${e.count}</b>` :
    k==="people" ? `<b>${fmt(e.median)} <small>${unit(k)}</small></b>` : reading(e.median);
  return `<div class="dg-stats">
    ${cell(L("最低","最低","Low"),e.minimum)}
    <div><span>${k==="ahu"?L("开机读数","開機讀數","On"):L("中位数","中位數","Median")}</span>${center}<small>${e.count}/${e.expected} ${L("有效","有效","valid")}</small></div>
    ${cell(L("峰值","峰值","Peak"),e.peak)}
  </div>`;
}

export function metricBrief(ctx,e,{L,glyph}) {
  const k=e.key;
  if (!e.count) return "";
  const n=e.count, total=`${e.above}/${n}`, sample = ctx.sampled;
  const issue = !e.day && ctx.issues.find(i=>(i.metric||i.key)===k);
  const nudge = issue ? `<button class="dg-link" type="button" data-issue="${issue.key}">${glyph("clipboard-text")}${L("核查此项","核查此項","Review")} ${glyph("caret-right")}</button>` : "";
  let title, result, action, caution, when, calendar;
  if (k==="co2" || k==="pm25") {
    const particle=k==="pm25";
    title = particle ? L("颗粒物复核","顆粒物複核","Particle check") : L("通风核查","通風核查","Ventilation check");
    const threshold = fmt(e.high)+" "+units(k);
    const days = sample && e.profile ? " · "+e.overDates+"/"+e.profile.validDays+" "+L("个有值日出现越线","個有值日出現越線","dates above") : "";
    const dates=e.profile?.days?.length;
    if(sample && dates>ctx.days)calendar=L(
      `滚动 ${ctx.days} 天跨 ${dates} 个香港日期，首尾不满一天。`,
      `滾動 ${ctx.days} 天跨 ${dates} 個香港日期，首尾不滿一天。`,
      `Rolling ${ctx.days} days cover ${dates} Hong Kong dates, including two partial dates.`);
    result=L(`${total} 个读数高于 ${threshold}`,`${total} 個讀數高於 ${threshold}`,`${total} readings above ${threshold}`)+days;
    action=particle
      ? e.above ? L("对照峰值时的清洁记录和室外颗粒物，使用独立仪器复测。","對照峰值時的清潔記錄和室外顆粒物，使用獨立儀器複測。","Check cleaning logs and outdoor particles at the peak. Verify with a second instrument.")
                : L("可对照清洁前后读数，定期用独立仪器比对。","可對照清潔前後讀數，定期用獨立儀器比對。","Compare readings around cleaning and check against a second instrument.")
      : e.above ? L("对照峰值窗口的在场人数与新风反馈，复核各测点是否同步升高。","對照峰值窗口的在場人數與新風回饋，複核各測點是否同步升高。","Check occupancy and fresh-air feedback at the peak. Did nearby sensors rise together?")
                : L("回看人员集中时段，比较各测点的读数和新风运行记录。","回看人員集中時段，比較各測點的讀數和新風運行記錄。","Review occupied periods and compare individual readings with ventilation logs.");
    if (e.above===n && n>1) action=particle
      ? L("先核对传感器单位、量程与字段映射，再用独立仪器复测。","先核對感測器單位、量程與欄位映射，再用獨立儀器複測。","Verify units, sensor range and field mapping, then cross-check independently.")
      : L("先比对各测点和仪器零偏，再核查人员离场后的新风反馈。","先比對各測點和儀器零偏，再核查人員離場後的新風回饋。","Check sensor offsets and ventilation feedback after occupants leave.");
  } else if (k==="temp" || k==="rh") {
    const heat=k==="temp";
    title=heat ? L("室温分布","室溫分佈","Room temperature") : L("湿度分布","濕度分佈","Relative humidity");
    const range=`${e.low}–${e.high} ${units(k)}`;
    result=L(`${n-e.below-e.above}/${n} 落在 ${range} · 偏低 ${e.below} · 偏高 ${e.above}`,
      `${n-e.below-e.above}/${n} 落在 ${range} · 偏低 ${e.below} · 偏高 ${e.above}`,
      `${n-e.below-e.above}/${n} within ${range} · ${e.below} low · ${e.above} high`);
    action=heat
      ? L("核对送风时段、设定温度和风口附近的读数。","核對送風時段、設定溫度和風口附近的讀數。","Check supply times, setpoints and readings near diffusers.")
      : L("核对同期温度、室外湿度和除湿记录。","核對同期溫度、室外濕度和除濕紀錄。","Check concurrent temperature, outdoor humidity and dehumidification logs.");
  } else if (k==="watts") {
    title=L("排程外负荷","排程外負荷","After-hours load");
    result=e.offCount
      ? L(`${e.offCount} 个排程外读数 · 中位数 ${fmt(e.offMedian,2)} W`,
          `${e.offCount} 個排程外讀數 · 中位數 ${fmt(e.offMedian,2)} W`,
          `${e.offCount} after-hours readings · Median ${fmt(e.offMedian,2)} W`)
      : L("没有完整落在排程外的有效窗口","沒有完整落在排程外的有效窗口","No valid windows entirely outside the schedule");
    action=e.offCount
      ? L("核对插座对应设备和常开清单，优先复测可调整负荷。","核對插座對應設備和常開清單，優先複測可調整負荷。","Match plugs to equipment and verify essential loads before retesting flexible loads.")
      : L("核对工作时段和插座读数的完整性。","核對工作時段和插座讀數的完整性。","Review the schedule and check for incomplete plug readings.");
    caution=sample ? L("窗口末次功率 · W","時窗末次功率 · W","Last power reading per interval · W")
      : L("跨时段电量按排程边界分摊。","跨時段電量按排程邊界分攤。","Energy is split at schedule boundaries.");
    when=e.offPeak;
  } else if (k==="people") {
    title=L("人员分布","人員分佈","Occupancy");
    result=L("有人的读数","有人的讀數","Occupied readings")+" · "+e.rows.filter(r=>r.people>0).length+"/"+n;
    action=L("对照会议排程，复核峰值时段的通风记录。","對照會議排程，複核峰值時段的通風記錄。","Check meeting schedules and ventilation logs at peak occupancy.");
  } else {
    title=L("空调状态","空調狀態","AHU status");
    result=L("开机读数","開機讀數","On readings")+" · "+e.rows.filter(r=>r.ahu===1).length+"/"+n;
    action=L("核对启停反馈和加班安排。","核對啟停回饋和加班安排。","Check AHU feedback and overtime schedules.");
  }
  return `<section class="dg-brief" data-insight="${k}">
    <div class="dg-line"><h3>${glyph(metrics[k][2])} ${title}</h3>${nudge}</div>
    <b>${result}</b>${calendar?`<small>${calendar}</small>`:""}<p>${action}</p>
    ${when?`<button type="button" class="dg-link" data-at="${when.t}">${glyph("crosshair")} ${L("排程外峰值","排程外峰值","After-hours peak")} · ${stamp(when.t)} · ${fmt(when[k],2)} ${units(k)}</button>`:""}
    ${caution?`<small>${caution}</small>`:""}</section>`;
}

export function weeklySummary(e,L,glyph) {
  const pair=e.profile?.pairs;
  if(!pair)return "";
  const unit=units(e.key);
  const matched=`${L("同测点同时段配对","同測點同時段配對","Same sensors and time")} · ${pair.count}/${pair.total}`;
  const name=L("相邻两周对照","相鄰兩週對照","Week comparison");
  const dates=Number.isFinite(pair.start)?`${stamp(pair.start)} – ${stamp(pair.end)} HKT`:"";
  const last=e.trailing;
  const notice=last?`<span class="dg-recent" title="${stamp(last.t)} HKT">
    ${glyph("warning-circle")}<span>${L("末次","末次","Last")} <b>${readingText(e.key,last.latest)} ${unit}</b> ·
    ${L(`连续 ${last.count} 个样本高于 ${fmt(e.high)}`,`連續 ${last.count} 個樣本高於 ${fmt(e.high)}`,
      `${last.count} ${last.count===1?"sample":"consecutive samples"} above ${fmt(e.high)}`)}</span></span>`:"";
  return `<button class="dg-weeks" type="button" data-study="pairs">
    <span class="dg-line"><b>${name}</b><span>${matched} ${glyph("caret-right")}</span></span>
    ${pair.enough?`<span class="dg-pair">
      <span>${L("前 7 天中位数","前 7 天中位數","Prior 7d median")}<b>${fmt(pair.before,2)} ${unit}</b></span>
      <span>${L("近 7 天中位数","近 7 天中位數","Last 7d median")}<b>${fmt(pair.now,2)} ${unit}</b></span>
      <span>${L("配对差中位数","配對差中位數","Median paired Δ")}<b>${sign(pair.delta)} ${deltaUnit(e.key,L)}</b></span>
    </span>`:`<span class="dg-warn">${L("配对率不足","配對率不足","Match rate below")} ${fmt(MIN_PAIRS*100)}% · ${L("暂不比较","暫不比較","Comparison withheld")}</span>`}
    ${pair.enough && Math.abs((pair.now-pair.before)-pair.delta)>.005?`<small>${L("先逐对相减，再取中位数。","先逐對相減，再取中位數。","Median of individual paired differences.")}</small>`:""}
    ${dates?`<small>${dates}</small>`:""}
    ${notice}
  </button>`;
}

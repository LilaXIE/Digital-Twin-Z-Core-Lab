import { getLang, clockTime } from "../i18n.js";
import { thresholds } from "../config/site.js";
import { defaultSupply } from "../data/policy-climate.js";


const L=(zh,hant,en)=>({zh,"zh-Hant":hant,en})[getLang()] || en;
const fmt=(v,n=1)=>Number.isFinite(v)?Number(v).toFixed(n):"—";
const range=(lo,hi,n=1)=>Number.isFinite(lo) && Number.isFinite(hi) ?
  (fmt(lo,n)===fmt(hi,n)?fmt(lo,n):fmt(lo,n)+"–"+fmt(hi,n)):"—";
const options={extraPeople:[0,2,4,6],arrival:[0,10,20,30],temperatureC:[16,18,20],humidityPct:[60,75,90]};
export const defaultTrial=Object.freeze({extraPeople:0,arrival:0,...defaultSupply});
export function normalizeTrial(input={}) {
  const numeric=Object.fromEntries(Object.entries(options).map(([key,values])=>[key,
    values.includes(input[key])?input[key]:defaultTrial[key]]));
  if(["dedicated","mixed"].includes(input.system))numeric.system=input.system;
  return numeric;
}
export function trialDescription({extraPeople,arrival},s) {
  return extraPeople ? "+"+extraPeople+" "+L("人","人","people")+" · "+
    (arrival?"+"+arrival+" min":L("现在","現在","now")) : s.scenario;
}
function group(key,title,trial,format,disabled=false) {
  return `<div class="pl-line"><span>${title}</span><div class="tw-seg" role="group" aria-label="${title}">${options[key].map(v=>
    `<button type="button" data-trial="${key}" data-option="${v}" aria-pressed="${trial[key]===v}" ${disabled?"disabled":""}>${format(v)}</button>`
  ).join("")}</div></div>`;
}
function trialControls(trial) {
  return group("extraPeople",L("临时增员","臨時增員","Extra people"),trial,v=>v?"+"+v:L("无","無","None"))+
    (trial.extraPeople?group("arrival",L("到达时间","抵達時間","Arrival"),trial,v=>v?"+"+v+"′":L("现在","現在","Now")):"");
}
export function policyName(id) {
  return {
    fixed:L("定风量","定風量","Fixed"),
    feedback:L("反馈","回饋","Feedback"),
    planned:L("已发计划","已發計劃","Issued plan"),
    hybrid:L("预测控制","預測控制","Predictive"),
  }[id];
}
export function loadBasis(rec) {
  const a=rec?.assumptions;
  if (a?.basis==="forecast") return a.forecastBand===.8?
    L("按 CO₂ 的 80% 区间上沿反推等效负荷，与会议人数取较大值。","按 CO₂ 的 80% 區間上沿反推等效負荷，與會議人數取較大值。","Equivalent load uses the higher of the CO₂ 80% upper-bound estimate and meeting count."):
    L("以 CO₂ 轨迹反推等效负荷，叠加会议人数下限。","以 CO₂ 軌跡反推等效負荷，疊加會議人數下限。","CO₂-derived equivalent load with a meeting occupancy floor.");
  if (a?.basis==="schedule")return L("按日程估计负荷。","按日程估計負荷。","Schedule-based load estimate.");
  return L("使用方案的等效负荷。","使用方案的等效負荷。","Equivalent load from the issued plan.");
}
export function holdReason(code,row) {
  const pm=row?.climate?.pm25;
  return {
    particle:L("先核查颗粒物","先核查顆粒物","Check particle readings first")+" · PM₂.₅ "+fmt(pm,0)+" > "+thresholds.pm25.poorAbove+" µg/m³",
    particleMissing:L("缺少近期 PM₂.₅","缺少近期 PM₂.₅","Recent PM₂.₅ unavailable"),
    forecast:L("CO₂ 预测缺失或时间不匹配","CO₂ 預測缺失或時間不符","CO₂ forecast absent or out of sync"),
    comfortMissing:L("温湿度预测不完整","溫濕度預測不完整","Incomplete thermal forecast"),
    occupancyConflict:L("工位占用高于推算负荷","工位佔用高於推算負荷","Seats exceed inferred load"),
    loadMissing:L("缺少连续的等效负荷证据","缺少連續的等效負荷證據","Insufficient load history"),
    arrivalOutside:L("到达时间已超出运行窗口，未计入增员","抵達時間已超出運行時窗，未計入增員","Arrival outside running window. No people added."),
    stepElapsed:L("首段已结束，等待新一轮试算","首段已結束，等待新一輪試算","First step elapsed. Waiting for next cycle."),
    marginMissing:L("可核对的 CO₂ 误差不足","可核對的 CO₂ 誤差不足","Insufficient CO₂ residuals"),
    uncertainty:L("缺少温湿度预测区间","缺少溫濕度預測區間","Thermal uncertainty unavailable"),
    mixedMissing:L("混风盘管估算依据不足","混風盤管估算依據不足","Insufficient mixed-air evidence"),
    energyMissing:L("缺少近期室外观测或冷站参数","缺少近期室外觀測或冷站參數","Weather or plant data unavailable"),
    comfort:L("当前温湿度超出参考带","當前溫濕度超出參考帶","Current conditions outside comfort band"),
    comfortRisk:L("温湿度可能越界","溫濕度可能越界","Comfort band at risk"),
    flow:L("未满足最低风量","未滿足最低風量","Ventilation floor missed"),
    ramp:L("风量变化过快","風量變化過快","Flow changes too fast"),
    limit:L("扰动下 CO₂ 可能超限","擾動下 CO₂ 可能超限","Stressed CO₂ over limit"),
    reserve:L("CO₂ 裕量不足","CO₂ 餘量不足","Low CO₂ headroom"),
    demo:L("演示数据","示範資料","Demo data"),
  }[code] || "";
}
export const statusLine=row=>row?.holds?.length ? holdReason(row.holds[0],row):
  L("当前模拟通过约束检查","目前模擬通過條件檢查","Model checks passed");
export function mixedUse(result) {
  const n=result?.nominal;
  if(!Number.isFinite(n?.low)||!Number.isFinite(n?.high))return "—";
  const signed=v=>Math.abs(v)<.0005?"0.000":(v<0?"−":"+")+fmt(Math.abs(v),3);
  const lo=signed(-n.high),hi=signed(-n.low);
  return lo===hi?lo:lo+" … "+hi;
}
export function energyText(row) {
  if(row?.mixed){
    const r=row.mixed;
    if(!r.available)return holdReason("mixedMissing");
    const n=r.nominal,delta=mixedUse(r)+" kWh";
    if(r.direction==="uncertain")return L("方向待核查","方向待核查","Direction uncertain")+" · "+delta;
    if(Math.abs(n.high)<.0005&&Math.abs(n.low)<.0005)return L("盘管用电持平","盤管用電持平","No coil electricity change");
    return L("盘管用电变化","盤管用電變化","Coil electricity change")+" "+delta;
  }
  const val=row?.electricDelta;
  if(!Number.isFinite(val))return L("新风冷却用电差值待核","新風冷卻用電差值待核","Cooling estimate unavailable");
  const label=Math.abs(val)<0.0005 ? L("新风冷却用电持平","新風冷卻用電持平","Same cooling electricity") :
    val>0?L("预计少用","預計少用","Less electricity"):L("预计多用","預計多用","More electricity");
  return label+" "+fmt(Math.abs(val),3)+" kWh";
}
export function energyBasis(row) {
  const c=row?.climate;
  if(!c?.weather || !c.supply || !Number.isFinite(c.perM3))return holdReason("energyMissing",row);
  if(row.mixed){
    const r=row.mixed;
    if(!r.available)return holdReason("mixedMissing");
    return (c.weatherSource==="hko"?L("天文台","天文台","HKO"):L("室外","室外","Outdoor"))+
      " "+clockTime(c.weatherTime)+" · "+L("室外焓","室外焓","Outdoor")+" "+fmt(r.outdoorH)+" · "+
      L("回风估计","回風估計","Return proxy")+" "+range(r.returnH.min,r.returnH.max)+" · "+
      L("假定送风","假定送風","Supply")+" "+fmt(r.supplyH)+" kJ/kg · COP "+fmt(c.plantCop);
  }
  return (c.weatherSource==="hko"?L("天文台","天文台","HKO"):L("室外","室外","Outdoor"))+
    " "+clockTime(c.weatherTime)+" · "+fmt(c.weather.temperatureC)+" °C / "+fmt(c.weather.humidityPct,0)+"% RH · "+
    L("假设送风","假設送風","Assumed supply")+" "+fmt(c.supply.temperatureC,0)+" °C / "+fmt(c.supply.humidityPct,0)+"% RH · Δh⁺ "+
    fmt(c.deltaH)+" kJ/kg · COP "+fmt(c.plantCop);
}
function systemControl(row) {
  const mixed=!!row.mixed;
  const label=L("空调形式","空調形式","Air system");
  return `<div class="pl-line pl-system"><span>${label}</span><div class="tw-seg" role="group" aria-label="${label}">
    <button type="button" data-trial="system" data-option="mixed" aria-pressed="${mixed}">${L("ZB202 混风","ZB202 混風","ZB202 mixed")}</button>
    <button type="button" data-trial="system" data-option="dedicated" aria-pressed="${!mixed}">${L("独立新风","獨立鮮風","Dedicated OA")}</button>
  </div></div>`;
}
export function systemNote(row) {
  return row?.mixed ? L("混风机组假设总送风量与送风状态不变，新风替代回风。温湿度共用房间预测，未计额外人员散热和散湿。",
    "混風機組假設總送風量及送風狀態不變，鮮風替代回風。溫濕度共用房間預測，未計額外人員散熱和散濕。",
    "Outdoor air displaces return air at constant total supply and supply state. All policies share the room forecast. Added occupant heat and moisture are excluded."):
    L("独立新风为论文条件下的敏感性试算，仅估计新风变化。未计增员散热、散湿和风机盘管响应。",
    "獨立鮮風為論文條件下的敏感性試算，只估計鮮風變化。未計增員散熱、散濕及風機盤管響應。",
    "Dedicated outdoor air is a sensitivity study. It excludes extra occupant heat, moisture and fan coil response.");
}
export function coilNote(r) {
  if(!r?.available)return holdReason("mixedMissing");
  if(r.outdoorH<r.returnH.min && r.supplyH<=r.outdoorH)
    return L("室外焓低于回风，减风可能增加盘管用电。","室外焓低於回風，減風可能增加盤管用電。","Outdoor enthalpy is lower. Reducing outdoor air can increase coil load.");
  if(r.supplyH<=r.returnH.min && r.outdoorH>r.returnH.max)
    return L("室外焓高于回风，减风可能减少盘管用电。","室外焓高於回風，減風可能減少盤管用電。","Outdoor enthalpy is higher. Reducing outdoor air may reduce coil load.");
  if(r.supplyH>=Math.max(r.returnH.max,r.outdoorH))
    return L("此假设下无正冷量需求。","此假設下無正冷量需求。","No positive cooling demand under these assumptions.");
  return L("盘管负荷取决于实际混风比例和送风状态。","盤管負荷取決於實際混風比例及送風狀態。","Coil load depends on actual mixing and supply conditions.");
}
const hint=L=>'<p class="tw-caption">'+L+'</p>';
export function trialSummary({s,name,demo,trial,row,rec,syncing}) {
  const c=row?.climate, a=rec?.assumptions;
  const subtitle=[demo?s.demo:"",s.simulated,row?clockTime(row.path[0].t)+"–"+clockTime(row.path.at(-1).t)+" HKT":"",L("只读","唯讀","Read only"),syncing?L("正在配对新一轮数据","正在配對下一輪資料","Matching next cycle"):""].filter(Boolean).join(" · ");
  const head=`<header><div><h2>${name}</h2><p>${subtitle}</p></div></header>`;
  if(!row)return head+hint(s.waiting);
  const band=row.comfort;
  const metrics=[
    [s.first,fmt(row.first),"L/s"],
    [L("CO₂ 峰值","CO₂ 峰值","CO₂ peak"),fmt(row.peak,0),"ppm"],
    [L("扰动峰值","擾動峰值","Stress peak"),fmt(row.stressPeak,0),"ppm"],
    [L("室温范围","室溫範圍","Room temp."),range(band?.minT,band?.maxT),"°C"],
    [L("相对湿度","相對濕度","Humidity"),range(band?.minH,band?.maxH,0),"%"],
    [s.volume,fmt(row.volume,0),"m³"]
  ];
  const arrival=trial.extraPeople&&Number.isFinite(row.projection.arrivalAt)?
    hint(L("预计到达","預計抵達","Assumed arrival")+" · "+clockTime(row.projection.arrivalAt)+" HKT · "+
      L("按实际到达时刻分段推演","按實際抵達時刻分段推演","Split at the exact arrival time")):"";
  const label=rec.occupancy.measured?L("实测","實測","Measured"):L("估计","估計","Estimated");
  return head+`<div class="pl-controls">${systemControl(row)}${trialControls(trial)}</div>${arrival}
    <div class="pl-status"><i aria-hidden="true" class="ph ${row.holds.length?"ph-pause-circle":"ph-check-circle"}"></i><strong>${statusLine(row)}</strong></div>
    <div class="tw-ai-summary">${metrics.map(([title,v,unit])=>`<article class="tw-tile"><span>${title}</span><strong>${v}<small> ${unit}</small></strong></article>`).join("")}</div>
    <p class="tw-caption">${label} ${fmt(rec.occupancy.current,0)} ${L("人","人","people")} · CO₂ ${fmt(rec.co2.current,0)} ppm · ${L("目标","目標","Target")} ${a.targetPpm} ppm</p>
    <details class="pl-details" data-pl-detail="screen"><summary>${L("检查依据与假设","檢查依據與假設","Checks and assumptions")}${row.holds.length?" · "+row.holds.length:""}</summary>
    ${row.holds.length?hint(row.holds.map(r=>holdReason(r,row)).join(" · ")):""}
    ${row.holds.includes("particle")?hint(L("颗粒物来源及过滤效果待核实。CO₂ 模型不能判断增加或减少新风对颗粒物的影响。","顆粒物來源及過濾效果待核實。CO₂ 模型無法判斷增減新風對顆粒物的影響。","Verify particle sources and filtration. CO₂ alone cannot establish the effect of airflow on particles.")):""}
    ${hint(loadBasis(rec))}
    ${row.projection.seatFloor?hint(L("工位持续占用压力情景","工位持續佔用壓力情境","Occupied-seat persistence stress")+" ≥ "+fmt(row.projection.seatFloor,0)+" · "+L("取工位与等效负荷较大者，再计临时增员。","取工位及等效負荷較大者，再計臨時增員。","Use the larger of occupied seats and equivalent load, then add arrivals.")):""}
    ${hint(L("整轮从发布时刻算起，包含已经过的时段。到达延时从查看时刻算起。","整輪從發佈時計起，包含已過時段。抵達延時由查看時計起。","Full trial totals include elapsed time since issue. Arrival delay starts at review time."))}
    ${hint(L("模拟限值","模擬限值","Simulation limit")+" "+a.limitPpm+" ppm · "+s.over+" "+fmt(row.above,0)+" min · "+L("最大单步变化","最大單步變化","Largest change")+" "+fmt(row.maxJump)+" L/s")}
    ${hint(L("误差裕量","誤差餘量","Error allowance")+" "+fmt(row.projection.hasMargin?row.projection.margin:null)+" ppm · "+L("额外等效负荷","額外等效負荷","Excess load")+" "+fmt(row.projection.hasLoad?row.projection.loadGap:null)+" "+L("人","人","people"))}
    ${hint(c.band.join("–")+" °C · "+c.hBand.join("–")+"% RH · "+L("中心轨迹越界","中心軌跡越界","Central estimate outside")+" "+fmt(band?.minutes,0)+" min")}
    ${hint(c.hasBand&&band ? L("分别计入温度、湿度的 80% 预测区间后，任一项可能越界的时间","分別計入溫度、濕度的 80% 預測區間後，任何一項可能越界的時間","Time either marginal 80% interval may leave its band")+" · "+fmt(band.riskMinutes,0)+" min" : holdReason("comfortMissing"))}
    ${hint(systemNote(row))}
    </details>`;
}
export function compareFlags(row) {
  if (!row) return L("无有效计划","無有效計劃","No valid plan");
  const specific=[];
  if(row.holds.includes("ramp"))specific.push(L("风量跳变","風量跳變","Ramp"));
  if(row.holds.includes("flow"))specific.push(L("低于最低风量","低於最低風量","Low flow"));
  if(row.holds.includes("limit") || row.holds.includes("reserve"))specific.push(L("CO₂ 风险","CO₂ 風險","CO₂ risk"));
  if(row.holds.includes("comfortRisk"))specific.push(L("温湿度风险","溫濕度風險","Thermal risk")+" "+fmt(row.comfort?.riskMinutes,0)+" min");
  return specific.join(" · ") || (row.holds.length?L("待核查","待核查","Pending checks"):L("试算通过","試算通過","Model checks passed"));
}
export function compareTrials(rows,row,trial) {
  const mixed=row.mixed;
  const columns=[L("方案","方案","Policy"),"CO₂",L("新风量","新風量","Volume"),mixed?L("盘管变化","盤管變化","Coil Δ"):L("冷却用电","冷卻用電","Cooling")];
  return `<header><div><h2>${L("同条件比较","同條件比較","Policy comparison")}</h2><p>${fmt(row.duration,0)} min · ${L("固定风量为基准","固定風量為基準","Fixed flow as reference")}</p></div></header>
    <div class="pl-cmp">
      <div class="pl-grid">${columns.map((v,i)=>`<span>${v}<small>${["",L("峰值","峰值","Peak")+" ppm","m³","kWh"][i]}</small></span>`).join("")}</div>
      ${["fixed","feedback","planned","hybrid"].map(id=>{
        const r=rows.find(r=>r.method===id);
        return `<button type="button" class="pl-grid" data-compare="${id}" aria-pressed="${id===row.method}" ${r?"":"disabled"}>
         <span>${policyName(id)}</span><span>${fmt(r?.peak,0)}</span><span>${fmt(r?.volume,0)}</span><span>${mixed?mixedUse(r?.mixed):fmt(r?.electricKwh,3)}</span>
         <small class="pl-checks">${compareFlags(r)}</small></button>`;
      }).join("")}
    </div>
    <p class="pl-difference">${row.method==="fixed"?L("基准风量","基準風量","Fixed baseline")+" · "+fmt(row.first)+" L/s":energyText(row)}</p>
    ${mixed?hint(coilNote(mixed))+hint(L("正数表示多用电，负数表示少用电。仅计盘管，未核证节电。","正數表示多用電，負數表示少用電。只計盤管，未核證節電。","Positive uses more. Negative uses less. Coil only. Savings unverified.")):hint(L("仅估算处理新风的冷却用电。未计风机和再热，未核实实际节电。","僅估計處理新風的冷卻用電。未計風機和再熱，尚未核實實際節電。","Outdoor-air cooling only. Fan power and reheat are excluded. Savings are unverified."))}
    <details class="pl-details" data-pl-detail="supply"><summary>${L("送风假设","送風假設","Supply assumption")} · ${trial.temperatureC} °C / ${trial.humidityPct}% RH</summary>
    ${group("temperatureC",L("送风温度","送風溫度","Temperature"),trial,v=>v+"°")}
    ${group("humidityPct",L("送风湿度","送風濕度","Humidity"),trial,v=>v+"%")}
    ${hint(energyBasis(row))}
    ${mixed?.range?hint(L("计入温湿度区间，盘管用电变化边界","計入溫濕度區間，盤管用電變化邊界","With thermal intervals, coil change bounds")+" · "+mixedUse({nominal:mixed.range})+" kWh"):""}
    ${mixed?hint(L("AHU-LG1-10 缺少独立新风量实测。室温湿度代理回风，供风与冷站效率均为假设。","AHU-LG1-10 缺少獨立鮮風量實測。室溫濕度代替回風，送風與冷站效率均為假設。","AHU-LG1-10 lacks an outdoor airflow measurement. Room conditions proxy return air. Supply conditions and plant COP are assumed.")):""}
    ${hint(L("默认条件取自团队论文式 (32)。切换假设会重新计算四种情景。","預設條件來自團隊論文式 (32)。切換假設會重新計算四種情境。","Defaults follow Eq. (32) in the team study. Changing either input recalculates all four policies."))}
    </details>`;
}

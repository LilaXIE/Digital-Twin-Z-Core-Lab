import { fmt } from "./findings.js";
import { rules } from "./screening.js";

// Export copy is selected once per snapshot. No read or write of the app's
// mutable language, and no translation of rendered HTML, filenames or notes.
export function reportLocale({lang:requested, a, p, source, sourceKind, days, sources, particleSource}) {
  const lang = ["zh-Hant","en"].includes(requested) ? requested : "zh";
  const L = (zh, tw, en) => lang === "en" ? en : lang === "zh-Hant" ? tw : zh;
  const sep = L("、","、",", ");
  const hkt = L("香港时间","香港時間","HKT");
  const minutes = L("分钟","分鐘","min");
  const workingDays = p.weekdaysOnly ? L("周一至周五","星期一至五","Mon–Fri") : L("每天","每天","Daily");
  const schedule = workingDays + " " + [p.startHour,p.endHour].map(h => String(h).padStart(2,"0")+":00").join("–");
  const temp = L("温度","溫度","Temperature");
  const rh = L("相对湿度","相對濕度","RH");
  const watts = L("插座功率","插座功率","Plug power");
  const states = L(["关","开"],["關","開"],["Off","On"]);
  const metrics = {
    co2:["CO₂","ppm"], pm25:["PM2.5","µg/m³"], temp:[temp,"°C"], rh:[rh,"%"], watts:[watts,"W"],
    people:[L("人数","人數","Occupancy"),L("人","人","people")],
    ahu:[L("空调机组","空調機組","AHU"),states.slice().reverse().join(" / ")],
  };
  const differenceUnit = key => key === "rh" ? L("百分点","個百分點","pp") : metrics[key]?.[1];
  const statuses = new Map([
    ["待核查",L("待核查","待核查","Open")],
    ["跟进中",L("跟进中","跟進中","In progress")],
    ["已核查",L("已核查","已核查","Checked")],
  ]);
  const status = value => statuses.get(value || "待核查") ?? value;
  const step = fmt(a.stepMinutes,3);
  const secondary = particleSource === "AM308-window-samples";
  const integration = a.sampled ? L(
    `每 ${step} 分钟取各设备窗内末次有效读数，时间按窗口起点标注。各设备的上报时刻可能不同。样本只反映观测值，不能据此推算持续时长、电量、费用或节能实绩。`,
    `每 ${step} 分鐘取各設備窗內最後一次有效讀數，按窗口起點標示。各設備上報時刻可能不同。樣本僅反映觀測值，不能據此推算持續時間、用電量、費用或實際節能成效。`,
    `Last valid reading per device in each ${step}-minute window, labelled by window start. Devices may report at different times. Samples cannot establish duration, energy, cost or realised savings.`,
  ) : a.bridgeStepMinutes ? L(
    `按 ${step} 分钟完整窗口的平均功率积分，包含末个完整窗口。采集范围截止于末窗口右边界，断档与缺测不计为零。`,
    `按 ${step} 分鐘完整窗口的平均功率積分，包括最後一個完整窗口。採集範圍截至最後窗口的右邊界，斷檔與缺測不計為零。`,
    `Energy integrates mean power over complete ${step}-minute windows, including the final window. The period ends at its right boundary. Gaps and missing readings are excluded.`,
  ) + (secondary ? L("PM2.5 取 AM308-01 窗内已有抽样的平均值。","PM2.5 取 AM308-01 窗內已有抽樣的平均值。",
    " PM2.5 uses the mean of available AM308-01 samples in each window.") : "") : L(
    "按相邻时间点的起点功率积分。间隔超过采样间隔众数的 1.5 倍时不积分。末点不延长，缺测不计为零。",
    "按相鄰時間點的起點功率積分。間隔超過採樣間隔眾數的 1.5 倍時不積分。末點不延長，缺測不計為零。",
    "Each interval uses its starting power. Intervals longer than 1.5 times the modal interval are excluded. The last reading is not extended. Missing data remain unknown.",
  );
  function provenance() {
    // Older snapshots carry only the original label. Recognise exact
    // built-in labels, preserving independent provenance strings verbatim.
    const duration = fmt(days || (a.end - a.start) / 86400000);
    const demo = "ZB202 演示模式 · 模拟数据";
    const file = "本机导入 CSV · 无设备绑定";
    const site = a.sampled ? `ZB202 · 近 ${duration} 天 · 每 ${step} 分钟取各设备窗内末次读数`
      : `ZB202 传感器历史 · ${step} 分钟完整窗口` + (secondary ? " · PM2.5 取 AM308-01 分窗末次样本的均值" : "");
    if (lang === "zh" && source) return source;
    if (sourceKind === "demo" || source === demo) return L(demo,"ZB202 示範模式 · 模擬數據","ZB202 demo · Simulated data");
    if (sourceKind === "file" || source === file) return L(file,"本機匯入 CSV · 未綁定設備","Local CSV · No linked devices");
    if (sourceKind !== "site" && source !== site) return source || L("未标注来源","未標示來源","Source unspecified");
    if (a.sampled) return L(site,`ZB202 · 近 ${duration} 天 · 每 ${step} 分鐘取各設備窗內末次讀數`,
      `ZB202 · Last ${duration} days · Last reading per ${step}-min window`);
    return L(site,`ZB202 感應器歷史 · ${step} 分鐘完整窗口`,`ZB202 sensors · Complete ${step}-min windows`)
      + (secondary ? L(""," · PM2.5 取 AM308-01 分窗末次樣本的均值"," · PM2.5 from AM308-01 samples") : "");
  }

  // The same headings drive table headers and mobile row labels.
  const average = a.sampled ? L("样本平均","樣本平均","Sample mean") : L("均值","平均值","Mean");
  const median = L("中位数","中位數","Median");
  const minimum = L("最低","最低","Min");
  const maximum = L("最高","最高","Max");
  const metric = L("指标","指標","Metric");
  const withUnits = L("指标与单位","指標與單位","Metric & unit");
  const readings = ["CO₂ (ppm)", "PM2.5 (µg/m³)", L("温度 (°C)","溫度 (°C)","Temp. (°C)"), rh + " (%)", L("功率 (W)","功率 (W)","Power (W)")];
  const columns = {
    overview:[withUnits, L("有效点","有效點","Valid"), L("覆盖率","覆蓋率","Coverage"), minimum, average, median, "P95", maximum],
    split:[withUnits, ...L(
      ["排程内样本数","排程内中位数","排程外样本数","排程外中位数"],
      ["排程內樣本數","排程內中位數","排程外樣本數","排程外中位數"],
      ["In hours · n","In hours · median","After hours · n","After hours · median"],
    )],
    parts:L(["设备","有效 h","排程外 h","合计 kWh","排程外 kWh","排程外贡献"],
      ["設備","有效 h","排程外 h","合計 kWh","排程外 kWh","排程外佔比"],
      ["Socket","Valid h","After hours · h","Total kWh","After hours · kWh","After-hours share"]),
    devices:[L("测点","測點","Device"),"CO₂","PM2.5",temp,rh,watts],
    paired:[metric,...L(["有效配对 / 应有","前周中位数","后周中位数","配对差中位数"],
      ["有效配對 / 應有","前週中位數","後週中位數","配對差中位數"],
      ["Pairs / expected","Earlier median","Later median","Median paired change"])],
    week:[L("香港日期","香港日期","Date (HKT)"),...readings],
    dates:[metric,...L(["有值日 / 日期数","越线日","日中位数范围","最高中位数日期"],
      ["有值日 / 日期數","越線日","日中位數範圍","最高中位數日期"],
      ["Dates covered / total","Dates above","Daily median range","Highest median on"])],
    deviation:[metric,...L(
      ["偏差下限","同刻基线样本","连续偏离段","周末局部参照","周末同刻基线"],
      ["偏差下限","同刻基線樣本","連續偏離段","週末局部參照","週末同刻基線"],
      ["Minimum deviation","Samples with baseline","Sustained shifts","Weekend local reference","Weekend time match"])],
    signals:L(
      ["指标 · 规则","首窗读数与界值","首个证据窗","确认窗","回带首窗","回带确认 / 状态"],
      ["指標 · 規則","首窗讀數與界值","首個證據窗","確認窗","回帶首窗","回帶確認 / 狀態"],
      ["Metric · Rule","First value vs. limit","First window","Confirmed","In band","Return / status"]),
    events:[L("峰值项","峰值項","Peak"), L("时刻","時刻","Time"), ...readings],
  };
  const absentSockets = L("无有效记录的登记插座","無有效記錄的已登記插座","Registered sockets with no valid readings");
  const coverage = L("时序覆盖率","時序覆蓋率","Time coverage");
  const csvHeader = [
    ...L(["区域","数据来源","开始时间（表内）","结束时间（表内）","核查项","跟进状态","依据","建议行动","适用范围","备注","更新时刻（UTC）","工作时段"],
      ["區域","數據來源","開始時間（表內）","結束時間（表內）","核查項","跟進狀態","依據","建議行動","適用範圍","備註","更新時刻（UTC）","工作時段"],
      ["Zone","Source","Start (source time)","End (source time)","Check","Status","Evidence","Suggested action","Limitations","Note","Updated (UTC)","Working hours"]),
    ...(a.sampled ? [] : [L("假设电价（HK$/kWh）","假設電價（HK$/kWh）","Assumed tariff (HK$/kWh)")]),
    L("采样时区","採樣時區","Sampling time zone"), L("报告快照（香港时间）","報告快照（香港時間）","Snapshot (HKT)"),
    L("关联设备（完整性核查列出受影响设备）","關聯設備（完整性核查列出受影響設備）","Linked devices (affected devices for coverage checks)"), coverage,
    ...L(["断档处数","对应指标有效点数","CO₂ 筛查线（ppm）","PM2.5 筛查线（µg/m³）"],
      ["斷檔處數","對應指標有效點數","CO₂ 篩查線（ppm）","PM2.5 篩查線（µg/m³）"],
      ["Gaps","Valid readings for metric","CO₂ screen (ppm)","PM2.5 screen (µg/m³)"]),
    ...(a.sampled ? L(["抽样口径","越线日期数","有值日期数","周配对数","应有配对数","配对差中位数","单位"],
      ["抽樣方法","越線日期數","有值日期數","週配對數","應有配對數","配對差中位數","單位"],
      ["Sampling method","Dates above threshold","Dates with readings","Weekly pairs","Expected pairs","Median paired change","Unit"]) :
      L(["有效功率时长（h）","非工作时段电量（kWh）","假设可减少（%）","本期情景估算（HK$，未经验证）","积分口径"],
        ["有效功率時長（h）","非工作時段電量（kWh）","假設可減少（%）","本期情景估算（HK$，未經驗證）","積分方法"],
        ["Valid power (h)","After-hours energy (kWh)","Assumed reduction (%)","Scenario estimate (HK$, unverified)","Integration method"])),
    absentSockets,
    ...L(["应有时间点或窗口","全空窗口或时间点","缺读设备（有效 / 应有）","核查涉及的样本数","证据摘要"],
      ["應有時間點或窗口","全空窗口或時間點","缺讀設備（有效 / 應有）","核查涉及的樣本數","證據摘要"],
      ["Expected readings or windows","Empty windows or readings","Incomplete devices (valid / expected)","Samples in check","Evidence summary"]),
  ];

  return {
    lang, htmlLang:lang === "zh" ? "zh-Hans" : lang, metrics, states, status, differenceUnit, sep, hkt,
    columns, csvHeader, schedule, integration, absentSockets, coverage, average, median, minimum,
    timeline:timelineLabels(L),
    provenance:provenance(),
    zone:a.sampled || a.bridgeStepMinutes || sources ? hkt : L("表内本地时间","表內本地時間","Local time in file"),
    unknownIds:L("未提供设备编号","未提供設備編號","Device IDs unavailable"),
    snapshot:L("报告快照","報告快照","Snapshot"),
    twin:L("数字孪生","數碼孿生","Digital twin"),
    title:L("运行诊断报告","運行診斷報告","Operations diagnostic report"),
    frame:(a.sampled ? L("抽样间隔","抽樣間隔","Sampling interval") :
      a.bridgeStepMinutes ? L("汇总窗口","彙總窗口","Aggregation window") :
      L("常见间隔","常見間隔","Typical interval")) + " " + step + " " + minutes,
    windows:L("有值窗口 / 应有","有值窗口 / 應有","Valid windows / expected"),
    timestamps:L("有值时间点 / 应有","有值時間點 / 應有","Valid timestamps / expected"),
    checked:L("已核查 / 核查项","已核查 / 核查項","Checked / total"),
    priority:L("优先核查","優先核查","Priority check"),
    atEnd:L("报告末端读数","報告末端讀數","At period end"),
    pastAir:L("复核本期越线","複核本期越線","Review earlier exceedances"),
    checkedHigh:L("已记录核查，末端仍越线","已記錄核查，末段仍越線","Checked, still above threshold at period end"),
    sampleMean:L("窗内抽样均值","窗內抽樣均值","Mean of window samples"),
    windowMean:L("窗口均值","窗口平均值","Window mean"),
    roomMedian:L("房间中位数","房間中位數","Room median"),
    tailNote:L("仅计相邻越线读数，缺测中断，不能推算持续时长。","僅計相鄰越線讀數，缺測中斷，不能推算持續時間。",
      "Gaps break the count. Adjacent readings cannot establish duration."),
    medianWarning:L("周中位数可能掩盖近期越线，请核对报告末端读数。","週中位數可能掩蓋近期越線，請核對報告末段讀數。",
      "Weekly medians can mask recent exceedances. Check the final samples."),
    noChecks:L("当前数据未触发核查规则。未监测或缺失的指标无法判断。","目前數據未觸發核查規則。未監測或缺失的指標無法判斷。",
      "No checks were triggered. Missing or unmonitored metrics cannot be assessed."),
    allChecked:L("本期核查项均已记录为已核查。建议按相同时段与测点复测，再判断变化。",
      "本期核查項均已記錄為已核查。建議在相同時段及測點複測，再評估變化。",
      "All items are marked as checked. Retest at matching times with the same sensors before assessing changes."),
    overview:L("指标概览","指標概覽","Metric overview"),
    meanNote:a.sampled ? L("样本平均仅对可用样本作算术平均，不代表时段平均。",
      "樣本平均僅為可用樣本的算術平均，並不代表時段平均。","Sample means use available readings only. They are not time averages.") :
      L("均值按有效读数计算。","平均值按有效讀數計算。","Means use valid readings."),
    percentile:L("P95 为从低到高排序后第 95% 位置的读数，序号向上取整。",
      "P95 為由低至高排序後第 95% 位置的讀數，序號向上取整。",
      "P95 is the reading at rank 0.95 × n, rounded up, in ascending order."),
    ahuAverage:L("空调机组均值为开机读数占比。","空調機組平均值為開機讀數佔比。","The AHU mean is the share of on readings."),
    coverageNote:L("时序覆盖率仅要求各时间点至少一个指标有值。请同时查看各指标和测点覆盖率。",
      "時序覆蓋率僅要求每個時間點至少一項指標有值。請同時查閱各指標和測點的覆蓋率。",
      "Time coverage counts a timestamp if any metric is present. Check coverage by metric and device as well."),
    split:L("排程内外对照","排程內外對照","In hours vs after hours"),
    splitNote:n => L(
      `仅计完全落在排程内或排程外的窗口。剔除跨越排程边界的 ${n} 个窗口。两组测点和占用情况可能不同。`,
      `僅計完全落在排程內或排程外的窗口。剔除跨越排程邊界的 ${n} 個窗口。兩組測點和佔用情況可能不同。`,
      `Only windows fully inside or outside working hours are included. Windows crossing a boundary excluded · ${n}. Sensor mix and occupancy may differ.`,
    ),
    scope:L("采集范围","採集範圍","Measurement scope"),
    contributing:L("分析期内参与汇总的设备","分析期內參與彙總的設備","Contributing devices in this period"),
    noValid:L("无有效记录","無有效記錄","No valid readings"),
    excluded:L("本报告未覆盖","本報告未涵蓋","Outside report scope"),
    roomNote:L("环境指标取同期可用测点的中位数，各窗口参与测点可能不同。",
      "環境指標取同期可用測點的中位數，各窗口參與測點可能不同。",
      "Environmental metrics use the median of available sensors. Contributors can vary by window."),
    plugScope:a.sampled ? L("插座功率只在要求的设备均有有效样本时合计。","只在所有指定設備均有有效樣本時合計插座功率。",
      "Plug power is summed only when every required socket reports a valid sample.") :
      L("插座电量仅涵盖列出的设备。","插座用電量僅涵蓋列出的設備。","Plug energy covers only the listed devices."),
    energy:L("插座用电与费用","插座用電與費用","Plug energy and cost"),
    noPowerColumn:L("未识别到插座功率列，未估算用电量及费用。","未能識別插座功率欄，未估算用電量及費用。",
      "No plug-power column found. Energy and cost estimates are unavailable."),
    noPowerData:L("缺少可积分的有效功率记录，无法估算用电量、费用或节省金额。",
      "缺少可積分的有效功率記錄，無法估算用電量、費用或節省金額。",
      "Insufficient valid power intervals to estimate energy, cost or savings."),
    powerCoverage:L("有效功率覆盖","有效功率覆蓋","Valid power coverage"),
    energyTotal:L("积分电量","積分電量","Integrated energy"),
    energyAfter:L("非工作时段电量","非工作時段電量","After-hours energy"),
    costAfter:L("非工作时段估算电费","非工作時段估算電費","Est. after-hours cost"),
    noAfterHours:L("非工作时段缺少可积分的功率区间，无法估计该时段费用或节省金额。",
      "非工作時段缺少可積分的功率區間，無法估算該時段的費用或節省金額。",
      "No valid power intervals outside working hours. After-hours cost and savings are unavailable."),
    scenario:(hours,reduction) => L(
      `非工作时段有 ${hours} 有效功率记录。若其中 ${reduction}% 的用电可减少，当前分析期内预计可少用`,
      `非工作時段有 ${hours} 有效功率記錄。若其中 ${reduction}% 的用電可減少，本期預計可少用`,
      `Valid after-hours readings cover ${hours}. Reducing this energy by ${reduction}% would save an estimated`,
    ),
    equivalent:L("，对应","，相當於",", worth"),
    scenarioNote:L("情景估算包含可能需要持续供电的负荷，需核对设备用途。未验证实际节省，未外推全年。",
      "情景估算包括可能需要持續供電的負荷，須核對設備用途。未驗證實際節省，亦未推算全年。",
      "Check which loads need continuous power. This scenario covers the observed period only. Actual savings remain unverified."),
    plugBreakdown:L("分插座用电","分插座用電","Energy by socket"),
    completeWindows:L("仅计参与合计的完整窗口","只計參與合計的完整窗口","Only complete windows included in the total"),
    shareNote:L("排程外贡献以所有参与插座的排程外电量为分母。总量为零或缺少有效时段时不计算占比。数值经四舍五入，排程外用电仍可能是必要负荷。",
      "排程外佔比以所有參與插座的排程外用電量為分母。總量為零或缺少有效時段時不計算佔比。數值經四捨五入，排程外用電仍可能是必要負荷。",
      "Shares use the total after-hours energy of participating sockets. A zero or missing total has no share. Values are rounded. Some after-hours loads may be essential."),
    devices:L("设备数据覆盖","設備數據覆蓋","Device coverage"),
    validWindows:L("有效窗口 / 应有窗口","有效窗口 / 應有窗口","Valid / expected windows"),
    deviceNote:L("破折号表示不适用。某台设备缺读时，房间仍可能有观测值。设备上报完整度与房间指标覆盖率分开统计。",
      "破折號表示不適用。個別設備缺讀時，房間仍可能有觀測值。設備上報完整度與房間指標覆蓋率分開統計。",
      "A dash means not applicable. Room values may remain available when one sensor is missing. Device and room coverage are calculated separately."),
    deviceProblem:L("至少一项指标无有效记录或请求未成功","至少一項指標無有效記錄或請求未成功","At least one metric unavailable or request failed"),

    // Sampled history, daily medians and matched week pairs.
    comparisons:L("同窗周对照","同窗週對照","Matched weeks"),
    notPaired:L("两周对照需要连续 14 天的分析范围和相同的测点组合。当前未取得两个可配对的周区间。",
      "兩週對照需要連續 14 天的分析範圍及相同的測點組合。目前未有兩個可配對的週區間。",
      "A weekly comparison needs 14 consecutive days with matching devices. Two comparable weeks are unavailable."),
    insufficient:L("可比数据不足","可比數據不足","Insufficient paired data"),
    threshold:L("配对覆盖门槛","配對覆蓋門檻","Minimum pair coverage"),
    earlier:L("前 7 天","前 7 天","Earlier week"),
    later:L("后 7 天","後 7 天","Later week"),
    pairedNote:threshold => L(
      `仅匹配最近两个 7 天区间中相隔 7 天、时段与设备组合一致的观测。每对取后周减前周，再计算这些差值的中位数。配对覆盖低于 ${threshold} 时不报告变化。差值反映观测变化，不能直接归因为控制措施。`,
      `只配對最近兩個 7 天區間中相隔 7 天、時段與設備組合相同的觀測。每對取後週減前週，再計算差值的中位數。配對覆蓋低於 ${threshold} 時不報告變化。觀測差異不能直接歸因於控制措施。`,
      `Pairs must be 7 days apart at the same time with the same devices. Changes are medians of the individual later-minus-earlier differences. We withhold changes below ${threshold} coverage. A change alone cannot establish the effect of a control action.`,
    ),
    dot:L("。","。",". "),
    highDays:(label,valid,total,above) => L(
      `${label} 有值 ${valid} / ${total} 日，越线 ${above} 日`,
      `${label} 有值 ${valid} / ${total} 日，越線 ${above} 日`,
      `${label} · dates covered ${valid} / ${total}, dates above threshold ${above}`,
    ),
    weekNote:L("首尾日期可能不足一天。星号标记越线日，即当天至少一个样本越线，日中位数仍可能低于筛查线。",
      "首尾日期可能不足一天。星號標記越線日，即當天至少一個樣本越線，日中位數仍可能低於篩查線。",
      "The first and last dates may be partial. An asterisk marks a date with at least one exceedance, even when the median was below the threshold."),
    longest:L("最长偏离段","最長偏離段","Longest shift"),
    consecutive:n => L(`连续 ${n} 个样本`,`連續 ${n} 個樣本`,`${n} consecutive samples`),
    largest:L("最大偏差","最大偏差","Largest deviation"),
    datesNote:L("按窗口起点的香港日期分组，首尾日期可能不足一天。最高中位数并列时列首日。越线日指当天至少一个对应指标样本超过筛查线，不能据此判断持续时长。",
      "按窗口起點的香港日期分組，首尾日期可能不足一天。最高中位數並列時列首日。越線日指當天至少一個相應指標樣本超過篩查線，不能據此判斷持續時間。",
      "Dates use window starts in HKT. The first and last dates may be partial. Ties use the first date. One sample above the threshold flags that date, regardless of duration."),
    daily:L("逐日趋势","逐日趨勢","Daily trends"),
    dailyMedian:L("每日观测的中位数","每日觀測的中位數","Median of observations per date"),
    screen:L("持续偏离筛查","持續偏離篩查","Sustained shifts"),
    priorOnly:L("只使用各样本之前的可比记录","只採用各樣本之前的可比記錄","Earlier comparable readings only"),
    historyNote:L("每个样本只与本分析期内更早、同为周一至周五或同为周末、时刻和测点组合均相同的样本比较。至少有 4 个可比历史样本才建立中位数基线。CO₂、温度和湿度至少需 3 个环境测点，PM2.5 使用 AM308-01，插座功率需 4 台设备。",
      "每個樣本只與本期較早、同為平日或同為週末、時刻和測點組合均相同的樣本比較。至少有 4 個可比歷史樣本才建立中位數基線。CO₂、溫度及濕度至少需 3 個環境測點，PM2.5 使用 AM308-01，插座功率需 4 台設備。",
      "The baseline is the median of at least 4 earlier samples in this period at the same time, with the same devices and day type (weekday or weekend). CO₂, temperature and RH require at least 3 sensors. PM2.5 uses AM308-01. Plug power requires 4 sockets."),
    shiftNote:L("偏差门槛取 3 倍中位数绝对偏差（MAD）与表中偏差下限的较大值。连续至少 3 个相邻窗口由相同设备同方向越过门槛才记为一段。没有可比基线时保留空白，偏离结果仅供调查。",
      "偏差門檻取 3 倍中位數絕對偏差（MAD）與表中偏差下限的較大值。至少連續 3 個相鄰窗口由相同設備同方向越過門檻才記為一段。沒有可比基線時保留空白，偏離結果僅供調查。",
      "The threshold is the larger of 3 × median absolute deviation (MAD) and the minimum shown. A shift needs 3 adjacent windows beyond it in one direction with the same devices. Blank means no baseline. Use shifts for investigation only."),
    weekly:L("逐日趋势与偏离筛查","逐日趨勢與偏離篩查","Daily patterns and shifts"),
    monthly:L("跨周对照与偏离筛查","跨週對照與偏離篩查","Weekly comparison and shifts"),
    sampleNote:L("序列来自各窗口内的末次读数。测点、时间或样本覆盖不同的区间不直接比较。",
      "序列來自各窗口內的末次讀數。測點、時間或樣本覆蓋不同的區間不作直接比較。",
      "Each window uses the last reading. Avoid direct comparisons across different sensors, times or coverage."),

    // Findings, chart keys and investigation prompts.
    advice:L("建议","建議","Suggested action"),
    affected:L("受影响设备","受影響設備","Affected devices"),
    inShift:L("偏离时段测点","偏離時段測點","Devices in shift"),
    included:L("分析期内参与设备","分析期內參與設備","Devices in period"),
    note:L("跟进记录","跟進記錄","Follow-up note"),
    follow:L("核查与跟进","核查與跟進","Checks and follow-up"),
    checklist:L("核查清单","核查清單","Checklist"),
    counts:(open,done) => L(`${open} 项待处理　·　${done} 项已核查`,`${open} 項待處理　·　${done} 項已核查`,
      `${open} outstanding · ${done} checked`),
    followNote:L("核查状态与备注由使用者记录。完成核查不代表问题已消除或节能效果已验证。",
      "核查狀態與備註由使用者記錄。完成核查不代表問題已消除或節能成效已驗證。",
      "Users record status and notes. Completing a check does not verify resolution or savings."),
    valid:L("有效","有效","Valid"),
    missing:L("缺测","缺測","Missing"),
    limit:L("筛查线","篩查線","Screening threshold"),
    over:(n,share) => L(`越线 ${n} 个（${share}）`,`越線 ${n} 個（${share}）`,`Exceedances ${n} (${share})`),
    reference:L("参考区间","參考區間","Reference range"),
    within:L("区间内","區間內","In range"),
    onShare:L("开机读数占比","開機讀數佔比","On readings"),
    series:a.sampled ? L("末次样本","末次樣本","Last sample") : a.bridgeStepMinutes ?
      L("分窗汇总","分窗彙總","Window summary") : L("表内读数","表內讀數","File reading"),
    particle:(device,time) => L(
      `PM2.5 仅来自 ${device}。本期首条高于筛查线的记录为 ${time}。请核对测点单位和状态，并用独立仪器复测。`,
      `PM2.5 僅來自 ${device}。本期首筆高於篩查線的記錄為 ${time}。請核對測點單位和狀態，並以獨立儀器複測。`,
      `PM2.5 comes from ${device} alone. First reading above the line this period at ${time}. Check units and device status, then verify with an independent instrument.`,
    ),
    peaks:L("峰值与同期工况","峰值與同期工況","Conditions at the peak"),
    ties:a.sampled || a.bridgeStepMinutes ? L("并列时列首次出现的窗口起点","並列時列首次出現的窗口起點",
      "Ties show the first window start") : L("并列时列首次出现的时刻","並列時列首次出現的時刻","Ties show the first occurrence"),
    peaksNote:L("破折号表示同期无可用记录。请对照人员活动、室外空气及设备记录，避免仅凭峰值判断原因。",
      "破折號表示同期無可用記錄。請對照人員活動、室外空氣及設備記錄，避免僅憑峰值判斷原因。",
      "Dashes indicate unavailable readings. Check occupancy, outdoor air and equipment logs before attributing a cause."),
    starts:a.sampled || a.bridgeStepMinutes ? L("时间标注为窗口起点。","時間標示為窗口起點。","Times are window starts. ") : "",
    legend:L("折线只连接相邻有效读数，缺测处断开。橙点标出首次峰值，箭头指示轴外参考值。",
      "折線只連接相鄰有效讀數，缺測處斷開。橙點標出首次峰值，箭頭指示軸外參考值。",
      "Lines break at missing readings. Orange marks the first peak. Arrows indicate off-scale references."),
    air:L("空气质量趋势","空氣質素趨勢","Air quality trends"),
    airNote:L("图中筛查线采用本次诊断参数。越线比例按有效读数计算，不能等同于持续时长。",
      "圖中篩查線採用本次診斷參數。越線比例按有效讀數計算，不能等同於持續時間。",
      "Thresholds use the current diagnostic settings. Shares count valid readings. Duration cannot be inferred."),
    thermalPower:L("热环境与插座负荷","熱環境與插座負荷","Thermal conditions and plug loads"),
    thermal:L("热环境趋势","熱環境趨勢","Thermal conditions"),
    power:L("插座负荷","插座負荷","Plug loads"),
    thermalNote:L("温湿度参考区间采用站点设置，仅供筛查。插座负荷中位数反映本期观测分布。",
      "溫濕度參考區間採用站點設定，僅供篩查。插座負荷中位數反映本期觀測分佈。",
      "Temperature and RH ranges are site screening references. Median plug power describes this period only."),
    occupancy:L("人员与机组状态","人員與機組狀態","Occupancy and AHU status"),
    occupancyNote:L("机组状态按记录时刻绘制。状态变化的实际时刻及机组功率需另行核实。",
      "機組狀態按記錄時刻繪製。狀態變化的實際時刻及機組功率需另行核實。",
      "AHU status follows recorded timestamps. Check actual switching times and power separately."),

    // Analysis boundaries and quality controls.
    quality:L("测点与数据质量","測點與數據質素","Sensors and data quality"),
    method:L("数据与筛查口径","數據與篩查方法","Data and screening methods"),
    work:L("工作时段为","工作時段為","Working hours "),
    tariff:rate => L(`电价按 HK$ ${rate} / kWh 估算。`,`電價按 HK$ ${rate} / kWh 估算。`,
      `Assumed tariff HK$ ${rate} / kWh. `),
    limits:(co2,pm) => L(
      `CO₂ 高于 ${co2} ppm 或 PM2.5 高于 ${pm} µg/m³ 的读数列入核查。逐点筛查不能用于室内空气质量认证。`,
      `CO₂ 高於 ${co2} ppm 或 PM2.5 高於 ${pm} µg/m³ 的讀數列入核查。逐點篩查不能用作室內空氣質素認證。`,
      `Readings above ${co2} ppm CO₂ or ${pm} µg/m³ PM2.5 trigger a check. Individual readings cannot certify indoor air quality.`,
    ),
    qualityNote:(gaps,missing,empty,duplicates,invalid,cells) => L(
      `断档 ${gaps} 处，估计缺 ${missing} 个时间点，另有 ${empty} 个时间点全部指标为空。记录中有 ${duplicates} 条重复记录、${invalid} 条无效记录及 ${cells} 个空白、无效或冲突读数。时序覆盖统计至少一个指标有值的时段，不能代表每项指标均完整。`,
      `斷檔 ${gaps} 處，估計缺 ${missing} 個時間點，另有 ${empty} 個時間點全部指標為空。記錄中有 ${duplicates} 條重複記錄、${invalid} 條無效記錄及 ${cells} 個空白、無效或衝突讀數。時序覆蓋統計至少一項指標有值的時段，不能代表每項指標均完整。`,
      `Gaps · ${gaps}. Estimated missing timestamps · ${missing}. Timestamps with no readings · ${empty}. Duplicate rows · ${duplicates}. Invalid rows · ${invalid}. Blank, invalid or conflicting readings · ${cells}. Time coverage requires at least one reading per timestamp and can exceed coverage for an individual metric.`,
    ),
    axesNote:L("纵轴随观测范围调整。参考线超出纵轴范围时以箭头标注。温度纵轴跨度至少为 1 °C，相对湿度至少为 5 个百分点。汇总值和统计量的小数位数仅用于呈现计算结果，仪器准确度需查验校准记录。",
      "縱軸隨觀測範圍調整。參考線超出縱軸範圍時以箭頭標示。溫度縱軸跨度至少為 1 °C，相對濕度至少為 5 個百分點。彙總值和統計量的小數位數僅用於呈現計算結果，儀器準確度須查驗校準記錄。",
      "Vertical scales follow the observed range with a minimum span of 1 °C or 5 percentage points for RH. Arrows indicate off-scale references. Decimal places reflect calculation precision. Consult calibration records for instrument accuracy."),
    archive:L("缺测保留为空白。设备参与情况、数据覆盖和筛查参数应随核查记录归档。",
      "缺測保留為空白。設備參與情況、數據覆蓋和篩查參數應隨核查記錄歸檔。",
      "Missing values remain blank. Archive the device list, coverage and screening parameters with follow-up records."),
  };
}

function timelineLabels(L) {
  const { localN, multiplier, confirmN, recoveryN, baselineN } = rules;
  return {
    title:L("事件时间轴","事件時間軸","Event timeline"),
    count:(shown,total) => L(`选列 ${shown} / ${total} 条信号`, `選列 ${shown} / ${total} 條訊號`, `${shown} of ${total} signals shown`),
    level:L("筛查线","篩查線","Limit"),
    comfort:L("舒适带","舒適帶","Comfort"),
    change:L("局部变化","局部變化","Local shift"),
    baseline:L("同刻基线","同刻基線","Time match"),
    left:{
      window:L("期初已偏离","期初已偏離","At period start"),
      gap:L("缺测后","缺測後","After gap"),
      devices:L("测点变动后","測點變動後","Device change"),
      reference:L("前窗无基线","前窗無基線","No prior baseline"),
      priorSide:L("前窗已在同侧","前窗已在同側","Already outside"),
    },
    interruption:{
      gap:L("缺测中断","缺測中斷","Data gap"),
      devices:L("测点变动","測點變動","Device change"),
      reference:L("参照中断","參照中斷","No reference"),
      reversal:L("方向反转","方向反轉","Reversal"),
      short:L("仅回带一窗","僅回帶一窗","One in band"),
    },
    open:L("末窗仍偏离","末窗仍偏離","Outside at end"),
    unconfirmed:L(`不足 ${confirmN} 窗`, `不足 ${confirmN} 窗`, `Under ${confirmN} windows`),
    note:L(
      `同一组测点连续 ${confirmN} 窗同向偏离才确认，连续 ${recoveryN} 窗回到范围内才确认回带。规则可重叠。首窗无法确定实际起点，回带不能证明设备已修复。`,
      `同一組測點連續 ${confirmN} 窗同向偏離才確認，連續 ${recoveryN} 窗回到範圍內才確認回帶。規則可重疊。首窗無法確定實際起點，回帶不能證明設備已修復。`,
      `With the same devices, ${confirmN} consecutive windows on one side confirm a signal and ${recoveryN} back in range confirm a return. Rules may overlap. These windows establish neither the actual onset nor a repair.`),
    weekend:L(
      "周末两列为有相应参照的窗口数 / 测点符合条件的周末窗口数。",
      "週末兩欄為有相應參照的窗口數 / 測點符合條件的週末窗口數。",
      "Weekend columns show windows with that reference / weekend windows meeting device requirements."),
    noMatch:L(
      `本期周末缺少 ${baselineN} 个更早的同刻样本，无法据此判断是否偏离。`,
      `本期週末缺少 ${baselineN} 個較早的同刻樣本，無法據此判斷是否偏離。`,
      `No weekend slot has ${baselineN} earlier matches. Time-matched shifts cannot be assessed there.`),
    local:L(
      `局部变化以此前同测点连续 ${localN} 窗的中位数为中心，半宽取 ${multiplier} 倍中位数绝对偏差（MAD）与偏差下限的较大值。首次偏离后固定该参照，缺测或测点变化时重新积累。`,
      `局部變化以此前同測點連續 ${localN} 窗的中位數為中心，半寬取 ${multiplier} 倍中位數絕對偏差（MAD）與偏差下限的較大值。首次偏離後固定該參照，缺測或測點變化時重新累積。`,
      `Local shifts use the median of the previous ${localN} adjacent windows from the same devices. The half-width is the larger of ${multiplier} × median absolute deviation (MAD) and the minimum deviation. The reference stays fixed during an excursion and resets on gaps or device changes.`),
    floors:L("偏差下限","偏差下限","Minimum deviations"),
    inspect:L("核对所列信号的参照和测点","核對所列訊號的參照和測點","Check references and devices for the signals shown"),
    consecutive:n => L(`连续偏离 ${n} 窗`, `連續偏離 ${n} 窗`, `${n} consecutive outside`),
    basis:L("首窗参照","首窗參照","First-window reference"),
    prior:L("前窗","前窗","Previous window"),
    last:L("末次偏离","末次偏離","Last outside"),
  };
}

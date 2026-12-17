// Parallel copy for the three supported languages. The catalogue is also usable when the telemetry bridge is offline.
import { lineChart, legend, cssVar } from "./charts/timeline.js";
import { getLang, clockTime, t } from "../i18n.js";
import { SITE } from "../config/site.js";
import { emit, ui } from "../state.js";
import { meetingWindow } from "../data/meeting-plan.js";
import { explainMeeting, mountMeeting } from "./meeting-planner.js";
import { data } from "../data/store.js";
import { roomMetric } from "../data/derived.js";
import { escapeHtml } from "./dom.js";
import {
  adaptiveBlend,
} from "../data/method-comparison.js";
import { trial, policies, activePolicy, currentReference, saveReference, setPolicy, setTrial, policyProjection } from "./policy-store.js";
import { policyName, trialDescription, trialSummary, compareTrials } from "./policy-lab.js";
import { renderSteps, updateStep, trialCsv } from "./policy-steps.js";
import { downloadCsv } from "./export.js";
import { mountDispatch } from "./robust-panel.js";
import { loadReviewCase, caseNotice } from "./dispatch-archive.js";
import archive from "../../../../data/forecast/backtest.json";

const copy = {
  results: ["方案分析", "方案分析", "Policy analysis"],
  siteRecords: ["现场记录、日程与反馈", "現場紀錄、日程與回饋", "Site records, calendar and feedback"],
  projected: ["本方案模拟", "本方案模擬", "Policy projection"],
  standardEnergy: ["工况估算（室外 27 °C／78% RH，室内 24 °C／60% RH，空气密度 1.2 kg/m³）", "工況估算（室外 27 °C／78% RH，室內 24 °C／60% RH，空氣密度 1.2 kg/m³）", "Scenario estimate (outside 27 °C / 78% RH, inside 24 °C / 60% RH, air density 1.2 kg/m³)"],
  siteHistory: ["现场历史记录", "現場歷史紀錄", "Recorded site history"],
  headroom: ["模拟 CO₂ 峰值余量", "模擬 CO₂ 峰值餘量", "Simulated CO₂ headroom"],
  errorScope: ["误差取自已发预报。方案实测需匹配执行记录与 CO₂ 读数。", "誤差取自已發預報。方案實測需配對執行紀錄與 CO₂ 讀數。", "Errors cover issued forecasts. Policy checks require matching control logs and CO₂ readings."],
  sharedTarget: ["共用现场预测", "共用現場預測", "Shared site forecast"],
  saving: ["相对定风量减少的新风量", "相對定風量減少的鮮風量", "Less outdoor air vs fixed flow"],
  roomInputs: ["各方案共用预计人数", "各方案共用預計人數", "Shared occupancy forecast"],
  comparison: ["各方案累计新风量","各方案累計鮮風量","Outdoor-air volume by policy"],
  chartDetails: ["图表数据","圖表數據","Chart data"],
  energyDetails: ["计算条件与历史数据","計算條件與歷史數據","Inputs and history"],
  accuracyDetails: ["回测样本与误差表","回測樣本與誤差表","Evaluation samples and errors"],
  rationale: ["方案思路", "方案思路", "Rationale"],
  window: ["按 10 分钟汇总近 6 小时读数，预测未来 10 分钟至 24 小时。", "按 10 分鐘彙總近 6 小時讀數，預測未來 10 分鐘至 24 小時。", "Inputs cover 6 h in 10 min intervals. Forecasts span 10 min to 24 h."],
  inputs: ["输入与计算", "輸入與計算", "Inputs and calculation"],
  outcome: ["模拟结果与回测", "模擬結果與回測", "Simulation and backtest"],
  model: ["单区 CO₂ 平衡按分钟计算，输入为室内外浓度、房间体积、人数、人均排放和新风量。", "單區 CO₂ 平衡按分鐘計算，輸入為室內外濃度、房間體積、人數、人均排放和鮮風量。", "Minute-by-minute CO₂ balance uses indoor and outdoor levels, room volume, occupancy, per-person emissions and airflow."],
  unknownCadence: ["缺少采样间隔", "缺少採樣間隔", "Sampling interval unavailable"],
  simulationOnly: ["节能核证待补风量、控制记录和电表读数。", "節能核證待補風量、控制紀錄和電錶讀數。", "Savings verification needs airflow, control logs and meter readings."],
  decision: ["首步控制依据", "首步控制依據", "First control step"],
  minimum: ["未来占用下的新风下限", "預計佔用人數下的新風下限", "Minimum ventilation for anticipated occupancy"],
  capacity: ["可用风量上限", "可用風量上限", "Available airflow capacity"],
  concentration: ["未来浓度目标", "預測濃度目標", "Projected concentration target"],
  operations: ["现场运行与共用环境预测", "現場運行與共用環境預測", "Site operations and shared environmental forecasts"],
  simulated: ["方案模拟", "方案模擬", "Policy simulation"],
  trajectory: ["室内 CO₂ 预测", "室內 CO₂ 預測", "Projected indoor CO₂"],
  flowPlan: ["新风量计划", "新風量計劃", "Outdoor-air schedule"],
  difference: ["累计新风量变化（对比定风量）", "累計鮮風量變化（對比定風量）", "Volume change vs fixed flow"],
  accuracyNote: ["方案模拟 · 现场误差见共用预测", "方案模擬 · 現場誤差見共用預測", "Policy simulation · Site errors under shared forecasts"],
  fixedWhy: ["假设现有风量不变，作为 CO₂ 与累计新风量的比较基准。", "假設現有風量不變，作為 CO₂ 與累計鮮風量的比較基準。", "The assumed existing flow sets the baseline for CO₂ and air volume."],
  feedbackWhy: ["每 10 分钟按模拟 CO₂ 调风，范围从人数与面积对应的下限到设备上限。", "每 10 分鐘按模擬 CO₂ 調風，範圍由人數及面積對應的下限至設備上限。", "Every 10 min, simulated CO₂ sets flow between the occupancy and area minimum and equipment capacity."],
  plannedWhy: ["沿用已发布的风量计划，试算临时增员后的 CO₂ 余量。", "沿用已發出的風量計劃，試算臨時增員後的 CO₂ 餘量。", "The issued airflow plan tests CO₂ headroom for extra arrivals."],
  hybrid: ["负荷校正与误差裕量预测控制", "負荷校正與誤差裕量預測控制", "Load-corrected, error-aware predictive control"],
  plannedName: ["已发布的新风计划", "已發佈的鮮風計劃", "Issued ventilation plan"],
  stressLine: ["扰动情景","擾動情境","Stress case"],
  scenario: ["原等效负荷", "原等效負荷", "Original load"],
  catalog: ["同一人数情景下，对比定风量、CO₂ 反馈、已发计划和负荷校正预测控制。", "同一人數情境下，比較定風量、CO₂ 回饋、已發計劃和負荷校正預測控制。", "Compare fixed flow, CO₂ feedback, the issued plan and predictive control under the same occupancy."],
  comfortLimit:["温湿度参考带","溫濕度參考帶","Thermal comfort band"],
  design: ["每 10 分钟选一次风量，最多推演 60 分钟，停机即止。模型与现值按预测时距加权。近 24 小时有至少 8 个已核对误差时，取 P90 作单侧裕量。分别检验 60 分钟上界相对定风量的正偏差和 30 分钟内衰减的额外排放负荷。先满足新风下限与 CO₂ 约束，再比较温湿度风险、冷却用电和风量变化。", "每 10 分鐘選一次風量，最多推算 60 分鐘，停機即止。模型與現值按預測時距加權。近 24 小時有至少 8 個已核對誤差時，取 P90 作單側餘量。分別檢驗 60 分鐘上限相對定風量的正偏差和 30 分鐘內衰減的額外排放負荷。先滿足鮮風下限與 CO₂ 限制，再比較溫濕度風險、冷卻用電和風量變化。", "The model searches 10 min steps up to 60 min or shutdown. Each lead blends the forecast with the last reading. At least 8 matched errors in 24 h set the one-sided P90 margin. Separate tests cover excess over the fixed-flow 60 min projection and extra load decaying over 30 min. Feasible flows meet ventilation and CO₂ limits before comparison on thermal risk, cooling and flow changes."],
  status: ["模拟采用现有人数轨迹，临时增员发生在计划发布后。", "模擬採用現有人數軌跡，臨時增員發生於計劃發出後。", "Simulation follows available occupancy data, with extra arrivals after plan issue."],
  margin: ["60 分钟融合预测上界（经验估计）", "60 分鐘融合預測上界（經驗估計）", "60-minute blended upper estimate"],
  cadence: ["CO₂ 实测上报间隔", "CO₂ 實測上報間隔", "CO₂ reporting interval"],
  blend: ["在线加权组合预测", "在線加權組合預測", "Adaptive forecast blending"],
  mlWeight: ["机器学习权重", "機器學習權重", "ML weight"],
  load: [
    "瞬态质量平衡 · 等效人数",
    "瞬態質量平衡 · 等效人數",
    "Transient mass balance · equivalent occupancy",
  ],
  sensitivity: ["风量假设敏感范围", "假設風量的敏感範圍", "Airflow sensitivity range"],
  loadNote: [
    "取 3 个相隔 10 分钟的 30 分钟窗口，按 CO₂ 平衡反推负荷并取中位数。中心值用假设的现有风量，范围覆盖零、现有和最大风量。",
    "取 3 個相隔 10 分鐘的 30 分鐘時段，按 CO₂ 平衡反推負荷並取中位數。中心值用假設的現有風量，範圍涵蓋零、現有和最大風量。",
    "Median load from three 30 min CO₂ balances spaced 10 min apart. The estimate assumes existing flow. The range compares zero, existing and maximum flow.",
  ],
  cold: ["冷", "冷", "Cold"],
  hot: ["热", "熱", "Hot"],
  reference: [
    "反馈参考温度（会话模拟）",
    "回饋參考溫度（工作階段模擬）",
    "Feedback reference temperature (session simulation)",
  ],
  comfortBasis: [
    "Zhang 等（2026）表 3 · 香港每日初值 24 °C，五档反馈调整 +1、+0.5、0、−0.5、−1 °C，范围 22–26 °C。",
    "Zhang 等（2026）表 3 · 香港每日初值 24 °C，五級回饋調整 +1、+0.5、0、−0.5、−1 °C，範圍 22–26 °C。",
    "Zhang et al. (2026), Table 3 · Daily Hong Kong reset to 24 °C. Votes adjust by +1, +0.5, 0, −0.5 or −1 °C within 22–26 °C.",
  ],
  lowest: ["本窗口平均绝对误差最低", "本時段平均絕對誤差最低", "Lowest MAE in this window"],
  noEvents: [
    "无超限样本",
    "無超限樣本",
    "No observed exceedances",
  ],
  transfer: [
    "可拓展的模型与所需数据",
    "可擴展的模型與所需數據",
    "Model extensions and required measurements",
  ],
  transferNote: [
    "各时距独立选模。多房间图网络与 Brick需先映射传感器、末端和区域。除湿需湿度与设备性能，RC 模型需温度响应和设备输入，迁移学习需本地时序测试集。",
    "各時距獨立選模。多房間圖網絡與 Brick須先對應感測器、末端和區域。除濕需濕度與設備性能，RC 模型需溫度響應和設備輸入，遷移學習需本地時序測試集。",
    "Models vary by lead. Multi-room graph models and Brick need sensor, terminal and zone mappings. Dehumidification needs humidity and equipment data. RC models need temperature response and plant inputs. Transfer learning requires a site time-series test set.",
  ],
  scope: ["文献适用范围", "文獻適用範圍", "Where the research applies"],
  scopeNote: [
    "人数反演参考 Wang 与 Jin 的 CO₂ 平衡。舒适反馈采用五档规则。多区协调、压差控制、冷站优化和个性化控制仍需分区风量、压差、设备功率和个人反馈。",
    "人數反演參考 Wang 與 Jin 的 CO₂ 平衡。舒適回饋採用五級規則。多區協調、壓差控制、冷站優化和個人化控制仍需分區風量、壓差、設備功率和個人回饋。",
    "Occupancy follows Wang and Jin’s CO₂ balance. Comfort uses a five-point scale. Multizone, pressure, plant and personal control still need zone flows, pressure readings, equipment power and personal feedback.",
  ],
  button: ["算法方案", "演算法方案", "Methods"],
  title: ["方案与研究依据", "方案與研究依據", "Policy and research"],
  report: ["核心思路与研究依据", "核心思路與研究依據", "Design rationale and evidence"],
  predictions: [
    "CO₂ 预测 · 时间顺序回测",
    "CO₂ 預測 · 時序回測",
    "CO₂ forecasting · rolling-origin evaluation",
  ],
  name: ["方法", "方法", "Method"],
  n: ["样本数", "樣本數", "Samples"],
  period: ["历史回测区间", "歷史回測期間", "Historical evaluation period"],
  forecastNote: [
    "同一目标时刻的平均绝对误差（ppm）",
    "同一目標時刻的平均絕對誤差（ppm）",
    "Mean absolute error at matched times (ppm)",
  ],
  persistence: ["持续值基准", "持續值基準", "Persistence baseline"],
  boosted: ["岭回归＋残差提升树", "嶺迴歸＋殘差提升樹", "Ridge with boosted residual trees"],
  work: ["入选模型 · 工作时段", "獲選模型 · 工作時段", "Selected model · working hours"],
  off: ["入选模型 · 其他时段", "獲選模型 · 其他時段", "Selected model · other hours"],
  base: ["原预测", "原預測", "Original forecast"],
  next: ["预测浓度", "預測濃度", "Forecast"],
  miss: ["漏报 / 实际超限", "漏報 / 實際超限", "Misses / observed exceedances"],
  falseAlarm: ["误报", "誤報", "False alarms"],
  under: ["最大低估", "最大低估", "Largest underprediction"],
  policies: ["新风策略 · 同场景模拟", "新風策略 · 相同情境模擬", "Outdoor-air policies · matched scenarios"],
  fixed: ["固定风量基准", "固定風量基準", "Fixed-flow reference"],
  feedback: ["比例反馈按需通风", "比例回饋按需通風", "Proportional demand-controlled ventilation"],
  first: ["起始风量", "起始風量", "Initial flow"],
  peak: ["峰值", "峰值", "Peak"],
  volume: ["累计新风", "累計新風", "Outdoor-air volume"],
  over: ["超限时间", "超限時間", "Time above limit"],
  note: [
    "各方案共用起始 CO₂ 和人数轨迹，最多模拟 60 分钟，停机即止。",
    "各方案共用起始 CO₂ 和人數軌跡，最多模擬 60 分鐘，停機即止。",
    "All trials start from the same CO₂ and occupancy path and run up to 60 min or shutdown.",
  ],
  waiting: [
    "运行数据不足或 AHU 已停机",
    "運行數據不足或 AHU 已停機",
    "Missing operating data or AHU off",
  ],
  demo: ["演示数据 · 情景模拟", "示範數據 · 情境模擬", "Demo data · simulated scenario"],
  live: ["近 3 天滚动回放", "近 3 天滾動回算", "3-day replay"],
  insufficient: [
    "配对样本不足",
    "配對樣本不足",
    "Too few matched readings",
  ],
  forecastReport: [
    "按 10 分钟对齐近 6 小时的 CO₂、温湿度、噪声、照度、用电及前一天和上周同期数据。对未来 10 分钟至 24 小时逐时距回测，比较持续值、典型日、衰减偏差、岭回归和残差提升树。",
    "按 10 分鐘對齊近 6 小時的 CO₂、溫濕度、噪音、照度、用電及前一天和上週同期數據。對未來 10 分鐘至 24 小時逐時距回測，比較持續值、典型日、衰減偏差、嶺迴歸和殘差提升樹。",
    "The model combines 6 h of 10 min CO₂, thermal, noise, light and power readings with daily and weekly lags. Backtests compare persistence, day profiles, damped anomalies, ridge and boosted residual trees at leads from 10 min to 24 h.",
  ],
  validation: [
    "历史误差来自既有运行记录。其他方案为模拟，节电估算取决于风量、人数、混风、焓差和冷站 COP。",
    "歷史誤差來自現有運行紀錄。其他方案為模擬，節電估算取決於風量、人數、混風、焓差和冷站 COP。",
    "Errors use historical operation. Simulated savings depend on airflow, occupancy, mixing, enthalpy difference and plant COP.",
  ],
  evidence: ["研究依据", "研究依據", "Research evidence"],
  comfort: ["热舒适反馈", "熱舒適回饋", "Thermal comfort feedback"],
  comfortNote: [
    "仅调整本次试算的温度参考带。",
    "只調整本次試算的溫度參考帶。",
    "Adjusts the temperature band for this session’s trial.",
  ],
  cool: ["偏冷", "偏冷", "Cool"],
  neutral: ["适中", "適中", "Neutral"],
  warm: ["偏热", "偏熱", "Warm"],
  votes: ["本次记录", "本次記錄", "Session log"],
  training: ["训练数据区间", "訓練數據期間", "Training period"],
};
export function methodsText() {
  const index = { zh: 0, "zh-Hant": 1, en: 2 }[getLang()] ?? 2;
  return Object.fromEntries(Object.entries(copy).map(([key, values]) => [key, values[index]]));
}
const primaryPapers = {
  "balance": [
    "Wang & Jin (1998)",
    "CO₂-Based Occupancy Detection for On-Line Outdoor Air Flow Control",
    "10.1177/1420326X9800700305"
  ],
  "field": [
    "Sun, Wang & Ma (2011)",
    "In-situ implementation and validation of a CO₂-based adaptive demand-controlled ventilation strategy in a multi-zone office building",
    "10.1016/j.buildenv.2010.07.008"
  ],
  "trade": [
    "Li & Wang (2020)",
    "A multi-agent based distributed approach for optimal control of multi-zone ventilation systems considering indoor air quality and energy use",
    "10.1016/j.apenergy.2020.115371"
  ],
  "mpc": [
    "Zhang et al. (2025)",
    "Stochastic occupancy-integrated MPC for multi-objective optimal built environment control",
    "10.1007/s12273-025-1300-4"
  ]
};
const policyReferences = {
  "fixed": [
    [
      "balance",
      "四种方案沿用同一人数轨迹，以假设的现有风量为固定基准。",
      "四種方案沿用同一人數軌跡，以假設的現有風量為固定基準。",
      "All four policies share one occupancy path and a fixed baseline at the assumed existing flow."
    ],
    [
      "trade",
      "以定风量为基准，比较 CO₂ 峰值、超限分钟数和估算节电量。",
      "以定風量為基準，比較 CO₂ 峰值、超限分鐘數和估算節電量。",
      "Peak CO₂, minutes above limit and estimated savings use fixed flow as the reference."
    ]
  ],
  "feedback": [
    [
      "field",
      "借鉴香港办公楼的多区按需通风，ZB202 按单区模拟 CO₂ 每 10 分钟调风。",
      "借鑑香港辦公樓的多區按需通風，ZB202 按單區模擬 CO₂ 每 10 分鐘調風。",
      "ZB202 adapts the Hong Kong office study to one room, adjusting airflow to simulated CO₂ every 10 min."
    ],
    [
      "balance",
      "沿用论文的两种按需策略与定风量对照设计。ZB202 在目标浓度与限值之间线性增风。",
      "沿用論文的兩種按需策略與定風量對照設計。ZB202 在目標濃度與限值之間線性增風。",
      "The study compares two demand-based controls against fixed flow. ZB202 adds a linear ramp from target to limit."
    ]
  ],
  "planned": [
    [
      "mpc",
      "ZB202 按人数预测和会议日程安排新风量，再试算临时增员后的 CO₂ 余量。",
      "ZB202 按人數預測和會議日程編排風量，再試算臨時增員後的 CO₂ 餘量。",
      "ZB202 schedules airflow from occupancy forecasts and meetings, then tests CO₂ headroom for extra arrivals."
    ],
    [
      "trade",
      "在 CO₂ 限值内优化单区风量，同时计入频繁调阀的代价。",
      "在 CO₂ 限值內優化單區風量，同時計入頻繁調閥的代價。",
      "Single-zone scheduling balances energy and damper movements under a CO₂ limit."
    ]
  ],
  "hybrid": [
    [
      "balance",
      "用近期 CO₂ 变化和假设风量估计等效人数，修正短时负荷。",
      "用近期 CO₂ 變化和假設風量估計等效人數，修正短時負荷。",
      "Recent CO₂ changes and assumed airflow estimate equivalent occupancy for short-term load correction."
    ],
    [
      "mpc",
      "借鉴论文中的人数不确定性建模。ZB202 按 10 分钟分段推演 60 分钟，采用现场预测误差 P90 留出裕量。",
      "借鑑論文中的人數不確定性建模。ZB202 按 10 分鐘分段推算 60 分鐘，採用現場預測誤差 P90 預留餘量。",
      "The study models occupancy uncertainty. ZB202 uses 10 min steps, a 60 min horizon and a margin based on site P90 errors."
    ]
  ]
};

function policyEvidence(policy) {
  const language = { zh: 0, "zh-Hant": 1, en: 2 }[getLang()] ?? 2;
  const heading = ["论文与应用", "論文與應用", "Papers and applications"][language];
  const items = policyReferences[policy].map(([key, ...notes]) => {
    const [authors, title, doi] = primaryPapers[key];
    return `<li><a href="https://doi.org/${doi}" target="_blank" rel="noopener noreferrer">${escapeHtml(authors)} · ${escapeHtml(title)}</a><p>${escapeHtml(notes[language])}</p></li>`;
  });
  return `<h3>${heading}</h3><ul>${items.join("")}</ul>`;
}

const sources = [
  ["Wang & Jin (1998) · Dynamic occupancy detection", "https://doi.org/10.1177/1420326X9800700305"],
  [
    "Wang et al. (1999) · Field validation of occupancy detection",
    "https://doi.org/10.1177/1420326X9900800605",
  ],
  ["Wang et al. (2011) · Online ventilation optimisation", "https://doi.org/10.1177/1420326X10394491"],
  ["Multi-zone VAV outdoor-air optimisation (2009)", "https://doi.org/10.1016/j.applthermaleng.2008.02.017"],
  ["Office HVAC operational analytics (2020)", "https://doi.org/10.1016/j.rser.2020.109885"],
  ["Terminal–zone spatio-temporal correlations (2026)", "https://doi.org/10.1016/j.buildenv.2026.114982"],
  [
    "Multi-zone desiccant outdoor air and chilled ceilings (2012)",
    "https://doi.org/10.1007/s12273-012-0087-2",
  ],
  ["Dual-horizon cooling-load predictions (2025)", "https://doi.org/10.1016/j.enbuild.2025.115352"],
  ["IoT-based RC thermal models (2023)", "https://doi.org/10.26868/25222708.2023.1727"],
  ["Sampling-cost-aware active learning (2024)", "https://doi.org/10.1016/j.adapen.2024.100189"],
  ["Transfer learning for information-poor buildings (2020)", "https://doi.org/10.1007/s12273-020-0711-5"],
  ["Brick-based multi-source data integration (2023)", "https://doi.org/10.26868/25222708.2023.1726"],
  ["BIM–IoT interactive digital twins (2025)", "https://doi.org/10.1016/j.autcon.2025.106277"],
  ["Long-term AC optimisation with AI agents (2026)", "https://doi.org/10.1145/3765611.3815366"],
  [
    "Building-management agent field implementation (2026)",
    "https://drive.google.com/file/d/1gaOOMCrFsGCp1E5TwmtqS-PMV5nVef5S/view",
  ],
  ["Graph-based indoor environment forecasting", "https://doi.org/10.1016/j.buildenv.2023.110600"],
  [
    "Human-in-the-loop reinforcement learning for multi-FCU control",
    "https://doi.org/10.1016/j.buildenv.2026.115526",
  ],
  ["Technology-guided occupant behaviour", "https://doi.org/10.1007/s12273-020-0605-6"],
  [
    "Thermal comfort and energy in museum HVAC",
    "https://publications.ibpsa.org/proceedings/bs/2009/papers/bs2009_2236_2242.pdf",
  ],
  ["Learning-based morning start control", "https://doi.org/10.1016/j.apenergy.2023.120650"],
  ["Distributed real-time HVAC control", "https://doi.org/10.1016/j.apenergy.2020.115322"],
  ["Edge-based distributed HVAC control", "https://doi.org/10.1109/JIOT.2021.3132033"],
  ["Coordinated cleanroom ventilation", "https://doi.org/10.1016/j.buildenv.2021.107588"],
  ["Differential-energy outdoor-air control", "https://doi.org/10.1016/j.buildenv.2023.110025"],
  ["Local energy gradient optimisation", "https://doi.org/10.1016/j.jobe.2026.116448"],
  ["Probabilistic building flexibility", "https://doi.org/10.1016/j.adapen.2024.100186"],
  ["Disturbance compensation for HVAC frequency response", "https://doi.org/10.1016/j.renene.2021.01.102"],
  ["Xiao et al. (2022) · HVAC data preprocessing", "https://doi.org/10.1016/j.enbuild.2022.111832"],
  [
    "Xu et al. (2024) · Semantic deployment of building applications",
    "https://doi.org/10.1016/j.autcon.2024.105579",
  ],
  ["Zhang et al. (2025) · Stochastic occupancy-integrated MPC", "https://doi.org/10.1007/s12273-025-1300-4"],
  ["Zhang et al. (2026) · Occupant-in-the-loop MPC", "https://doi.org/10.1016/j.jobe.2026.115648"],
  [
    "Sun et al. (2011) · CO₂-based adaptive demand-controlled ventilation",
    "https://doi.org/10.1016/j.buildenv.2010.07.008",
  ],
  [
    "Li & Wang (2020) · IAQ and ventilation energy optimisation",
    "https://doi.org/10.1016/j.apenergy.2020.115371",
  ],
  ["Chen et al. (2025) · Energy baseline uncertainty", "https://doi.org/10.1016/j.energy.2025.139292"],
];
const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "—");
function table(headers, rows) {
  return (
    '<div class="tw-method-scroll"><table class="tw-energy"><thead><tr>' +
    headers.map((h) => "<th>" + escapeHtml(h) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows.map((row) => "<tr>" + row.map((v) => "<td>" + escapeHtml(v) + "</td>").join("") + "</tr>").join("") +
    "</tbody></table></div>"
  );
}
const votes = [];
let selectedStep = 0;
const renderedContent = new WeakMap();
export function methodPicker() {
  const s = methodsText();
  const icons = {fixed:"ph-equals",feedback:"ph-wave-sine",planned:"ph-calendar",hybrid:"ph-sliders-horizontal"};
  return `<h2>${s.button}</h2><nav class="tw-policy-options" aria-label="${s.button}">${Object.entries(policies).map(([id,key]) => `<button type="button" data-policy="${id}" aria-label="${s[key]}" title="${s[key]}" aria-pressed="${id === activePolicy}"><i aria-hidden="true" class="ph ${icons[id]}"></i><span class="pl-long">${s[key]}</span><span class="pl-short">${policyName(id)}</span></button>`).join("")}</nav>`;
}
let scenarioView;
let reviewCase, replayActive=false, replayLoad=6;
export function selectedScenario() { return scenarioView; }

export function bindMethods(root, refreshDashboard) {
  const menu = root.querySelector(".tw-policy-options");
  const panel = root.querySelector('[data-policy-dashboard]');
  const report = root.querySelector('#tw-method-panel');
  const reportButton = root.querySelector('[data-action="method-report"]');
  const dispatch=root.querySelector("[data-dispatch]");
  const body=dispatch.querySelector("#rd-body");
  const expand=root.querySelector("[data-rd-expand]");
  const grid=root.querySelector(".tw-analysis-grid");
  const askTrial=()=>{
    refreshDashboard();
    const meeting=root.classList.contains("is-meeting")&&!body.hidden;
    emit("assistant-trial",meeting?explainMeeting(dispatch.querySelector("[data-meeting-host]")):undefined);
  };
  root.querySelector('[data-action="ask-trial"]').addEventListener("click",askTrial);
  dispatch.addEventListener("click",e=>{if(e.target.closest("[data-mp-ask]"))askTrial();});
  for(const button of root.querySelectorAll("[data-mp-mode]"))button.addEventListener("click",()=>{
    delete dispatch.activityIntent;
    dispatch.dataset.view=button.dataset.mpMode;
    replayActive=false;
    body.hidden=false;
    expand.setAttribute("aria-expanded","true");
    refreshDashboard();
    grid.scrollTop=0;
  });
  if(reviewCase===undefined){
    loadReviewCase().then(review=>{
      reviewCase=review;
      if(!review)return;
      if(new URLSearchParams(location.search).get("study")==="1"){
        replayActive=true;
        setPolicy("planned");
        for (const option of menu.children) option.setAttribute("aria-pressed", String(option.dataset.policy===activePolicy));
      }
      refreshDashboard();
    }).catch(()=>{reviewCase=null;});
  }
  dispatch.querySelector("[data-rd-toggle]").addEventListener("click",()=>{
    replayActive=!replayActive;
    refreshDashboard();
  });
  expand.addEventListener("click",()=>{
    body.hidden=!body.hidden && grid.scrollTop < 1;
    expand.setAttribute("aria-expanded",String(!body.hidden));
    if(!body.hidden) renderMethods(root);
    grid.scrollTop=0;
  });
  dispatch.addEventListener("click",e=>{
    const choice=e.target.closest("[data-rd-load]");
    if (!choice) return;
    const extraPeople=Number(choice.dataset.rdLoad);
    if(replayActive)replayLoad=extraPeople;
    else setTrial({...trial,extraPeople,arrival:extraPeople?10:0});
    refreshDashboard();
    dispatch.querySelector('[data-rd-load="'+extraPeople+'"]')?.focus({preventScroll:true});
  });
  menu.onclick = (e) => {
    const id = e.target.closest("[data-policy]")?.dataset.policy;
    if (!Object.hasOwn(policies, id)) return;
    setPolicy(id);
    for (const option of menu.children) option.setAttribute("aria-pressed", String(option.dataset.policy === id));
    report.hidden = true;
    reportButton.setAttribute("aria-expanded", "false");
    refreshDashboard();
    (body.hidden?panel:dispatch).scrollIntoView({block:"start"});
  };
  reportButton.addEventListener("click", () => {
    report.hidden = !report.hidden;
    reportButton.setAttribute("aria-expanded", String(!report.hidden));
    renderMethods(root);
    if (!report.hidden) report.scrollIntoView({block:"start"});
  });
  panel.addEventListener("click", (e) => {
    const targetStep = e.target.closest("[data-step]");
    if (targetStep && scenarioView?.row) {
      selectedStep = Number(targetStep.dataset.step);
      updateStep(panel.querySelector("[data-policy-steps]"),scenarioView,selectedStep);
      return;
    }
    if (e.target.closest("[data-trial-report]") && scenarioView?.row) {
      const snapshot = scenarioView;
      import("./trial-report.js").then(module => module.downloadTrial(snapshot));
      return;
    }
    if (e.target.closest("[data-trial-csv]") && scenarioView?.row) {
      const {filename,header,rows} = trialCsv(scenarioView.scenarios);
      downloadCsv(filename,header,rows);
      return;
    }
    const toggle = e.target.closest("[data-trial]");
    const compare = e.target.closest("[data-compare]");
    if (!toggle && !compare) return;
    if (compare) {
      if (!Object.hasOwn(policies, compare.dataset.compare)) return;
      setPolicy(compare.dataset.compare);
      for (const option of menu.children) option.setAttribute("aria-pressed", String(option.dataset.policy === activePolicy));
    } else {
      const {trial:key,option} = toggle.dataset;
      setTrial({...trial, [key]:key==="system"?option:Number(option)});
    }
    refreshDashboard();
  });
  const comfort = root.querySelector("[data-comfort]");
  comfort.addEventListener("click", (e) => {
    const value = e.target.closest("[data-sensation]")?.dataset.sensation;
    if (!["cold", "cool", "neutral", "warm", "hot"].includes(value)) return;
    const temperature = roomMetric("temperature"),
      humidity = roomMetric("humidity");
    const time = Date.now();
    saveReference(time,value);
    votes.push({
      value,
      at: Date.now(),
      kind: data().kind,
      temperature: temperature.stale || temperature.replay ? null : temperature.value,
      humidity: humidity.stale || humidity.replay ? null : humidity.value,
    });
    if (votes.length > 30) votes.shift();
    refreshDashboard();
    comfort.querySelector('[data-sensation="' + value + '"]')?.focus({ preventScroll: true });
  });
}
export function renderMethods(root) {
  const panel = root.querySelector("[data-policy-dashboard]");
  const report = root.querySelector("#tw-method-panel");
  const s = methodsText();

  const {rec, valid, demo, entry, target, observationTime, fresh, scenarios, syncing} = policyProjection(trial);
  const scoring = archive.targets.co2.horizons.filter((h) => [30, 60].includes(h.minutes));
  const scores = ["persistence", "boosted"].map((k) => [
    s[k],
    ...scoring.map((h) => fmt(h.mae[k], 2)),
  ]);
  for (const [label, key] of [
    [s.work, "maeWork"],
    [s.off, "maeOff"],
    [s.n, "samples"],
  ])
    scores.push([label, ...scoring.map((h) => fmt(h[key], key === "samples" ? 0 : 2))]);

  const cadence = SITE.envSensors.flatMap((id) => {
    const interval = data().deviceHealth?.devices?.[id]?.intervalMinutes;
    return !demo && Number.isFinite(interval) && interval > 0 ? [id + " " + fmt(interval) + " min"] : [];
  });
  const sessionVotes = votes.filter((v) => v.kind === data().kind);
  const blendTables = (demo || report.hidden || activePolicy !== "hybrid" ? [] : [30, 60, 180])
    .map((lead) => {
      const prediction = entry?.points?.find((p) => p.leadMinutes === lead)?.value;
      const result = adaptiveBlend(
        entry?.track?.[lead],
        lead,
        observationTime,
        entry?.now?.value,
        prediction,
        target,
      );
      if (!result.n) return "";
      const names = [s.persistence, s.base, s.blend];
      const best = names.filter((name, i) => result.mae[i] === Math.min(...result.mae)).join(" / ");
      return (
        "<p>" +
        lead +
        " min · n = " +
        result.n +
        " · " +
        s.mlWeight +
        " " +
        fmt(fresh && result.w !== null ? 100 * result.w : null, 0) +
        "%</p>" +
        table(
          [s.name, s.next + " (ppm)", "MAE (ppm)", s.miss],
          [s.persistence, s.base, s.blend].map((name, i) => [
            name,
            fmt(fresh ? [entry.now.value, prediction, result.value][i] : null),
            fmt(result.mae[i], 2),
            result.misses[i] + " / " + result.positives,
          ]),
        ) +
        "<p>" +
        s.lowest +
        " · " +
        best +
        ". " +
        (result.positives ? "" : s.noEvents) +
        "</p>"
      );
    })
    .join("");
  const trajectoryOpen = panel.querySelector("[data-trajectory]")?.open;
  const open = new Set(Array.from(panel.querySelectorAll("[data-pl-detail][open]"), d => d.dataset.plDetail));
  const focused = panel.contains(document.activeElement) ? document.activeElement.dataset : {};
  const row = scenarios.find((item) => item.method === activePolicy);
  const dispatch = root.querySelector("[data-dispatch]");
  const dataset=data();
  const live=dataset.kind==="live"&&!ui.replay;
  const duringOff=live&&rec?.status==="ahu-off"&&rec?.ahu?.running===false;
  const replay=replayActive&&reviewCase;
  if(dispatch.dataset.planInit===undefined){
    dispatch.dataset.planInit="true";
    if(new URLSearchParams(location.search).get("plan")==="1")dispatch.dataset.view="plan";
  }
  const planning=live&&!replay&&(dispatch.dataset.view?dispatch.dataset.view==="plan":duringOff);
  root.classList.toggle("is-meeting",planning);
  root.querySelector("[data-site-heading]").textContent=planning?
    ({"zh":"现场预测与历史记录","zh-Hant":"現場預測與歷史記錄",en:"Site forecasts and history"})[getLang()]:s.results;
  for(const button of root.querySelectorAll("[data-mp-mode]")){
    button.setAttribute("aria-pressed",String(!replay&&button.dataset.mpMode===(planning?"plan":"current")));
    button.disabled=button.dataset.mpMode==="plan"&&!live;
  }
  if(!dispatch.querySelector("#rd-body").hidden){
    const presets=dispatch.querySelector("[data-rd-presets]");
    const empty=root.querySelector("[data-rd-empty]");
    const l=(zh,hant,en)=>({zh,"zh-Hant":hant,en})[getLang()]??en;
    const source=planning?null:replay?reviewCase.cases[replayLoad][activePolicy]:row;
    const win=planning?meetingWindow({rec,fc:dataset.forecast,now:Date.now(),kind:dataset.kind,connected:dataset.connection?.connected,replay:ui.replay}):null;
    const intent=dispatch.activityIntent;
    if(intent&&win)delete dispatch.activityIntent;
    mountMeeting(dispatch.querySelector("[data-meeting-host]"),win,win?roomMetric("pm25"):null,dataset.meetings,{planning,intent,weather:dataset.outdoor?.receivedAt,evidence:policyEvidence});
    dispatch.querySelector("[data-rd-archive]").hidden=planning||!reviewCase;
    if(reviewCase&&!planning){
      dispatch.querySelector("[data-rd-notice]").textContent=replay?caseNotice(reviewCase):
        l("现场试算","現場試算","Live calculation");
      dispatch.querySelector("[data-rd-scope]").textContent=replay?
        l("本卡回放 · 其他面板实时","本卡回放 · 其他面板即時","Card replay · Other panels live"):"";
      dispatch.querySelector("[data-rd-toggle]").textContent=replay?l("返回现场","返回現場","Return to live"):caseNotice(reviewCase);
    }
    if(!presets.childElementCount){
      presets.innerHTML='<span>'+l("10 分钟后增员","10 分鐘後增員","Arrivals in 10 min")+'</span>'+
        '<div class="rd-switch">'+[0,2,4,6].map(n=>'<button type="button" data-rd-load="'+n+'">'+(n?'+'+n:l("无","無","None"))+'</button>').join("")+'</div>';
    }
    for (const option of presets.querySelectorAll("[data-rd-load]")) {
      option.setAttribute("aria-pressed",String(replay?replayLoad===Number(option.dataset.rdLoad):
        trial.extraPeople===Number(option.dataset.rdLoad)&&(!trial.extraPeople||trial.arrival===10)));
    }
    presets.hidden=!source;
    empty.hidden=!!source||!!win;
    dispatch.classList.toggle("is-empty",!source&&!win&&dispatch.querySelector("[data-rd-archive]").hidden);
    empty.textContent=live&&!dataset.connection?.connected?l("正在连接 ZB202…","正在連接 ZB202…","Connecting to ZB202…"):
      live&&!rec?l("正在读取 AHU 计划…","正在讀取 AHU 計劃…","Loading AHU schedule…"):
      planning?l("需开机计划、入场 CO₂ 和至少 30 分钟运行时间。","需開機計劃、入場 CO₂ 和至少 30 分鐘運行時間。","Requires a schedule, starting CO₂ and 30 min before shutdown."):
      duringOff?l("AHU 已停机，可规划下次开机后的活动。","AHU 已停機，可規劃下次開機後的活動。","AHU off. Plan activities for the next run."):
      live&&!dataset.forecast?l("正在生成预测…","正在產生預測…","Preparing forecasts…"):
      !row&&scenarios.length ? l("本轮暂无该方案，请切换方法。","本輪暫無此方案，請切換方法。","No plan this cycle. Select another method.") : s.waiting;
    mountDispatch(dispatch.querySelector("[data-rd-view]"),source,replay?reviewCase.assumptions:rec?.assumptions);
  }
  const name = s[policies[activePolicy]];
  const measured = row ? (entry?.history || []).map((p) => ({t:Date.parse(p.t), v:p.v}))
    .filter((p) => Number.isFinite(p.v) && p.t <= row.path[0].t && p.t >= row.path[0].t - 3600000) : [];
  const reason = {fixed:s.fixedWhy, feedback:s.feedbackWhy, planned:s.plannedWhy, hybrid:s.design}[activePolicy];
  scenarioView = { name, reason, demo, planning, row, scenarios, fixed: scenarios[0], ...trial, description:trialDescription(trial,s) };
  const result = row ? `${s.peak} ${fmt(row.peak)} ppm · ${s.over} ${fmt(row.above, 0)} min · ${s.difference} ${fmt(row.volume - scenarios[0].volume)} m³` : s.waiting;
  if (!report.hidden) {
    const referencesOpen = report.querySelector("details")?.open;
    const evidence = table([s.name, ...scoring.map(h => h.minutes + " min")], scores);
    const reportHtml = `<header><h2>${name} · ${s.rationale}</h2></header>
      <p>${reason}</p><h3>${s.inputs}</h3><p>${s.model} ${s.note}</p>
      <p>${s.window} ${cadence.length ? s.cadence + " · " + escapeHtml(cadence.join(", ")) : s.unknownCadence}</p>
      <h3>${s.outcome}</h3><p>${s.simulated} · ${result}</p>
      <p>${s.predictions} · ${s.boosted} · ${scoring.map(h => h.minutes + " min MAE " + fmt(h.mae.boosted, 1) + " ppm").join(" / ")}</p>
      <details><summary>${s.evidence}</summary>${policyEvidence(activePolicy)}<p>${s.forecastReport}</p>
      <p>${s.predictions} · ${s.period} ${archive.folds[0].from} – ${archive.folds.at(-1).to}</p><p>${s.forecastNote}</p>${evidence}
      ${activePolicy === "hybrid" ? "<p>" + s.loadNote + "</p>" + blendTables : ""}
      <ul>${sources.map(([title,url]) => '<li><a target="_blank" rel="noopener noreferrer" href="' + url + '">' + escapeHtml(title) + '</a></li>').join("")}</ul></details>`;
    if (renderedContent.get(report) !== reportHtml) {
      report.innerHTML = reportHtml;
      report.querySelector("details").open = !!referencesOpen;
      renderedContent.set(report, reportHtml);
    }
  }
  const comfort = root.querySelector("[data-comfort]");
  const comfortHtml = "<h3>" +
    s.comfort +
    "</h3><p>" +
    s.comfortNote +
    "</p><p><strong>" +
    s.reference +
    " · " +
    fmt(currentReference(Date.now())) +
    " °C</strong>" +
    '</p><div class="tw-seg">' +
    ["cold", "cool", "neutral", "warm", "hot"]
      .map((k) => '<button type="button" data-sensation="' + k + '">' + s[k] + "</button>")
      .join("") +
    "</div>" +
    (sessionVotes.length
      ? "<p>" +
        s.votes +
        " · " +
        sessionVotes
          .slice(-3)
          .map(
            (v) =>
              new Date(v.at).toLocaleTimeString(getLang(), {
                hour: "2-digit",
                minute: "2-digit",
                timeZone: "Asia/Hong_Kong",
              }) +
              " " +
              s[v.value] +
              " (" +
              fmt(v.temperature) +
              " °C, " +
              fmt(v.humidity, 0) +
              "% RH)",
          )
          .join(" · ") +
        "</p>"
      : "");
  if (renderedContent.get(comfort) !== comfortHtml) {
    comfort.innerHTML = comfortHtml;
    renderedContent.set(comfort, comfortHtml);
  }
  const summary = trialSummary({s,name,demo,trial,row,rec,syncing});
  const comparison = row ? compareTrials(scenarios,row,trial) : "";
  const signature = JSON.stringify([summary, comparison, name, row?.path, scenarios[0]?.path, measured,
    panel.clientWidth, target, rec?.assumptions?.targetPpm, row?.comfort?.trace]);
  if (renderedContent.get(panel) === signature) return;
  renderedContent.set(panel, signature);
  panel.querySelector("[data-policy-summary]").innerHTML = summary;
  const compare = panel.querySelector("[data-policy-compare]");
  compare.hidden = !row;
  compare.innerHTML = comparison;
  for (const detail of panel.querySelectorAll("[data-pl-detail]")) detail.open = open.has(detail.dataset.plDetail);
  const strip = panel.querySelector("[data-policy-steps]");
  strip.hidden = !row;
  strip.innerHTML = renderSteps(scenarioView,selectedStep);
  if (focused.step) strip.querySelector('[data-step="'+focused.step+'"]')?.focus({preventScroll:true});
  for (const key of ["ppm","q"]) {
    const host = panel.querySelector('[data-policy-chart="' + key + '"]');
    host.hidden = !row;
    if (!row) { host.replaceChildren(); continue; }
    const title = key === "ppm" ? s.trajectory : s.flowPlan;
    const unit = key === "ppm" ? "ppm" : "L/s";
    const series = [];
    if (key === "ppm" && measured.length) series.push({label:t("measured"), points:measured, muted:true, color:cssVar("--reference-line")});
    if (activePolicy !== "fixed") series.push({label:s.fixed,points:scenarios[0].path.map(p => ({t:p.t,v:p[key]})),color:cssVar("--series-2"),dashed:true});
    if (key==="ppm" && row.path.some(p=>p.stress-p.ppm>.5)) {
      series.push({label:s.stressLine,points:row.path.map(p=>({t:p.t,v:p.stress})),color:cssVar("--limit-pink"),dashed:true});
    }
    const points = row.path.map(p => ({t:p.t,v:p[key]}));
    series.push({label:name,color:cssVar("--series-1"),area:key === "q",points:key === "q" ? points.flatMap((p,i) => i && p.v !== points[i-1].v ? [{t:p.t-1,v:points[i-1].v},p] : [p]) : points});
    host.innerHTML = `<header><h2>${title}</h2>${legend(series)}</header><div class="tw-chart tw-policy-plot"></div>`;
    lineChart(host.querySelector(".tw-chart"), {label:name + " · " + title, unit, series, nowT:row.path[0].t,
      refs:key === "ppm" ? [rec.assumptions.targetPpm,target].map(v => ({v,label:v+" ppm",color:v === target ? cssVar("--limit-pink") : cssVar("--reference-line")})) : []});
    if (key === "q") {
      const details = document.createElement("details");
      details.dataset.trajectory = "";
      details.innerHTML = "<summary>" + t("tableView") + "</summary>" + table([t("time"), s.trajectory+" (ppm)", s.flowPlan+" (L/s)"],row.path.filter((p,i) => i % 5 === 0 || i === row.path.length-1).map(p => [clockTime(p.t),fmt(p.ppm),fmt(p.q)]));
      details.open = !!trajectoryOpen;
      host.append(details);
    }
  }
  if (focused.trial || focused.compare) {
    const controls = Array.from(panel.querySelectorAll("[data-trial],[data-compare]"));
    controls.find(b => focused.compare ? b.dataset.compare === focused.compare :
      b.dataset.trial === focused.trial && b.dataset.option === focused.option)?.focus({preventScroll:true});
  }
}

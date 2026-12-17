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
  results: ["所选方案的运行分析", "所選方案的運行分析", "Selected policy analysis"],
  siteRecords: ["现场记录、日程与反馈", "現場紀錄、日程與回饋", "Site records, calendar and feedback"],
  projected: ["本方案模拟", "本方案模擬", "Policy projection"],
  standardEnergy: ["工况估算（室外 27 °C／78% RH，室内 24 °C／60% RH，空气密度 1.2 kg/m³）", "工況估算（室外 27 °C／78% RH，室內 24 °C／60% RH，空氣密度 1.2 kg/m³）", "Scenario estimate (outside 27 °C / 78% RH, inside 24 °C / 60% RH, air density 1.2 kg/m³)"],
  siteHistory: ["现场历史记录", "現場歷史紀錄", "Recorded site history"],
  headroom: ["模拟峰值距 CO₂ 限值", "模擬峰值距 CO₂ 限值", "CO₂ limit minus simulated peak"],
  errorScope: ["下表误差来自现场已发布的环境预测。各通风方案的实测误差需要相应的执行与浓度记录。", "下表誤差來自現場已發出的環境預測。各通風方案的實測誤差需要相應的執行與濃度紀錄。", "The scores below evaluate issued site forecasts. Field errors for each ventilation policy require matched records of execution and measured CO₂."],
  sharedTarget: ["该环境量使用现场共用预测模型。", "此環境量採用現場共用預測模型。", "This variable uses the shared site forecasting model."],
  saving: ["相对固定风量减少的新风", "相對定風量減少的新風", "Air volume saved against fixed flow"],
  roomInputs: ["预计人数是各方案的共同输入", "預計人數是各方案的共同輸入", "Expected occupancy is a shared policy input"],
  comparison: ["四种方案的累计新风量","四種方案的累計新風量","Outdoor-air volume by policy"],
  chartDetails: ["图表与数据说明","圖表與數據說明","Chart and data details"],
  energyDetails: ["计算条件与历史明细","計算條件與歷史明細","Calculation inputs and historical totals"],
  accuracyDetails: ["回测样本与误差表","回測樣本與誤差表","Evaluation samples and errors"],
  rationale: ["方案思路", "方案思路", "Rationale"],
  window: ["共用环境预测将最近 6 小时的传感器数据按 10 分钟对齐，预测未来 10 分钟至 24 小时。", "共用環境預測將最近 6 小時的感測器資料按 10 分鐘對齊，預測未來 10 分鐘至 24 小時。", "The shared environmental forecast aligns the last six hours of readings to ten-minute intervals and predicts ten minutes to 24 hours ahead."],
  inputs: ["输入与计算", "輸入與計算", "Inputs and calculation"],
  outcome: ["模拟结果与现场验证", "模擬結果與現場驗證", "Simulated outcome and field evidence"],
  model: ["单区 CO₂ 质量平衡用当前浓度、室外浓度、房间体积、预计人数及人均排放量，逐分钟计算人员排放与新风稀释后的浓度。", "單區 CO₂ 質量平衡使用當前濃度、室外濃度、房間體積、預計人數及人均排放量，逐分鐘計算人員排放與新風稀釋後的濃度。", "A single-zone CO₂ balance starts at the current reading and advances one minute at a time using outdoor CO₂, room volume, occupancy, emissions per person and outdoor airflow."],
  unknownCadence: ["现场采样间隔暂无记录", "現場採樣間隔暫無紀錄", "Field sampling interval unavailable"],
  simulationOnly: ["节能核证需对照现场风量、执行记录与电表读数。", "節能核證須對照現場風量、執行紀錄與電錶讀數。", "Verifying energy savings requires measured airflow, control logs and metered electricity."],
  decision: ["预测控制首步的决定因素", "預測控制首步的決定因素", "First predictive action is governed by"],
  minimum: ["未来占用下的新风下限", "預計佔用人數下的新風下限", "Minimum ventilation for anticipated occupancy"],
  capacity: ["可用风量上限", "可用風量上限", "Available airflow capacity"],
  concentration: ["未来浓度目标", "預測濃度目標", "Projected concentration target"],
  operations: ["现场运行与共用环境预测", "現場運行與共用環境預測", "Site operations and shared environmental forecasts"],
  simulated: ["方案模拟", "方案模擬", "Policy simulation"],
  trajectory: ["室内 CO₂ 预测", "室內 CO₂ 預測", "Projected indoor CO₂"],
  flowPlan: ["新风量计划", "新風量計劃", "Outdoor-air schedule"],
  difference: ["与固定风量相比的累计新风变化", "與定風量相比的累計新風變化", "Outdoor-air volume change from fixed flow"],
  accuracyNote: ["这些曲线是该方案下的模拟结果。现场预测误差见共用环境预测。", "這些曲線是此方案下的模擬結果。現場預測誤差見共用環境預測。", "These curves simulate the selected policy. Recorded forecast errors are available under shared environmental forecasts."],
  fixedWhy: ["整段使用既有假设风量，计算相同人数轨迹下的 CO₂ 变化和送入室内的新风总量。", "全段採用現有假設風量，計算相同人數軌跡下的 CO₂ 變化及新風總量。", "Holds the assumed existing flow constant and projects CO₂ and air volume for the occupancy trajectory."],
  feedbackWhy: ["每 10 分钟根据当前模拟 CO₂ 调整风量，从人数和面积要求的下限逐步增至设备上限。", "每 10 分鐘按當前模擬 CO₂ 調節風量，從人數及面積要求的下限逐步增至設備上限。", "Every ten minutes, simulated CO₂ determines how far to raise flow above the area and occupancy minimum toward capacity."],
  plannedWhy: ["按系统已发布的风量计划推演浓度。临时增员会改变浓度轨迹，便于检验原计划的余量。", "按系統已發出的風量計劃推算濃度。臨時增員會改變濃度軌跡，可檢驗原計劃的餘量。", "Projects CO₂ using the issued ventilation schedule. Extra arrivals test how much headroom the issued schedule provides."],
  hybrid: ["负荷校正与误差裕量预测控制", "負荷校正與誤差裕量預測控制", "Load-corrected, error-aware predictive control"],
  plannedName: ["已发布的新风计划", "已發佈的鮮風計劃", "Issued ventilation plan"],
  stressLine: ["扰动情景","擾動情境","Stress case"],
  scenario: ["原等效负荷", "原等效負荷", "Original load"],
  catalog: ["四种方案共用同一房间和人数情景。固定风量提供参照，比例反馈响应当前浓度，第三种沿用系统已发布的风量计划，第四种方案按预测误差及近期排放负荷调整新风。", "四種方案共用同一房間及人數情境。定風量提供參照，比例回饋按當前濃度調節，日程最佳化沿用系統已產生的風量計劃，第四種方案按預測誤差及近期排放負荷調節新風。", "Four approaches share the room and occupancy scenario. Fixed flow supplies the reference. Proportional feedback responds to concentration. Schedule-aware optimisation uses the issued plan. Load-corrected control adjusts for recent emissions and forecast errors."],
  comfortLimit:["温湿度参考带","溫濕度參考帶","Thermal comfort band"],
  design: ["第四种方案按 10 分钟分段搜索未来一小时的风量，临近停机时缩短时域。本站模型与持续值的融合权重按预测时距单独拟合。过去 24 小时至少有 8 个已验证融合误差时，取其第 90 百分位形成单侧裕量。将 60 分钟浓度上界与既有风量情景比较，按提前量逐步引入正偏差。同时用 CO₂ 变化反演近期负荷，超出预计人数的部分在 30 分钟内衰减。对两种扰动分别检验，优先检查通风下限与 CO₂ 约束，再比较温湿度越界风险、冷却用电和风量变化。", "第四種方案每 10 分鐘分段搜尋未來一小時的風量，臨近停機時縮短時域。本站模型與持續值的融合權重按預測時距分別擬合。過去 24 小時至少有 8 個已驗證融合誤差時，取其第 90 百分位形成單側裕量。將 60 分鐘濃度上界與現有風量情境比較，按預測時距逐步引入正偏差。同時以 CO₂ 變化反演近期負荷，超出預計人數的部分在 30 分鐘內衰減。分別檢驗兩種擾動，先查通風下限與 CO₂ 限制，再比較溫濕度越界風險、冷卻用電和風量變化。", "The fourth policy searches up to one hour ahead in ten-minute steps, stopping at AHU shutdown. Persistence and the site model are blended separately at each lead. With eight resolved blend errors in the last day, their 90th percentile gives a one-sided allowance. Positive excess over the fixed-flow 60-minute projection enters gradually. Recent CO₂ changes independently estimate excess emission load, which decays over thirty minutes. Both paths are checked against minimum ventilation and CO₂ targets, then thermal risk, cooling and flow changes are compared."],
  status: ["输入不足时按可用的人数轨迹进行物理推演。增员情景在已发布计划之后发生。下表为模拟结果。", "輸入不足時按可用的人數軌跡進行物理推演。增員情境發生於計劃發出後。下表為模擬結果。", "Missing inputs fall back to the available occupancy trajectory and physical model. Extra arrivals occur after the original plan was issued. Results below are simulated."],
  margin: ["60 分钟融合预测上界（经验估计）", "60 分鐘融合預測上界（經驗估計）", "60-minute blended upper estimate"],
  cadence: ["CO₂ 传感器实际报告间隔", "CO₂ 感測器實際報告間隔", "Observed CO₂ sensor reporting intervals"],
  blend: ["在线加权组合预测", "在線加權組合預測", "Adaptive forecast blending"],
  mlWeight: ["机器学习权重", "機器學習權重", "ML weight"],
  load: [
    "瞬态质量平衡 · 等效人数",
    "瞬態質量平衡 · 等效人數",
    "Transient mass balance · equivalent occupancy",
  ],
  sensitivity: ["风量假设敏感范围", "假設風量的敏感範圍", "Airflow sensitivity range"],
  loadNote: [
    "取最近三个相隔 10 分钟的 30 分钟 CO₂ 变化窗口，按单区质量平衡反推排放负荷，取中位数降噪。中心值采用假设的既有风量，范围比较零风量、既有风量和最大风量。该范围仅反映风量假设的影响。",
    "取最近三個相隔 10 分鐘的 30 分鐘 CO₂ 變化時段，按單區質量平衡反推排放負荷，取中位數降低雜訊。中心值採用假設的現有風量，範圍比較零風量、現有風量及最大風量，只反映風量假設的影響。",
    "Three overlapping 30-minute CO₂ changes, ten minutes apart, give mass-balance estimates of the emission load. Their median reduces noise. The central estimate assumes existing flow. The range compares zero, existing and maximum flow and describes airflow sensitivity only.",
  ],
  cold: ["冷", "冷", "Cold"],
  hot: ["热", "熱", "Hot"],
  reference: [
    "反馈参考温度（会话模拟）",
    "回饋參考溫度（工作階段模擬）",
    "Feedback reference temperature (session simulation)",
  ],
  comfortBasis: [
    "参照 Zhang 等（2026）表 3，香港时间每天从 24 °C 开始，五档投票分别调整 +1、+0.5、0、−0.5、−1 °C，限制在 22–26 °C。本页仅演算参考温度。",
    "依據 Zhang 等（2026）表 3，每日按香港時間從 24 °C 起算，五級投票分別調整 +1、+0.5、0、−0.5、−1 °C，限制於 22–26 °C。本頁僅模擬參考溫度。",
    "Following Zhang et al. (2026), Table 3, the daily Hong Kong reference starts at 24 °C. Five sensation votes shift it by +1, +0.5, 0, −0.5 or −1 °C within 22–26 °C. This is a simulated reference.",
  ],
  lowest: ["本窗口平均绝对误差最低", "本時段平均絕對誤差最低", "Lowest MAE in this window"],
  noEvents: [
    "此窗口未观测到超限，无法评估漏报率。",
    "此時段未觀測到超限，無法評估漏報率。",
    "No observed exceedances in this window. Miss rate cannot be estimated.",
  ],
  transfer: [
    "可拓展的模型与所需数据",
    "可擴展的模型與所需數據",
    "Model extensions and required measurements",
  ],
  transferNote: [
    "双时域负荷预测提示需按提前量单独选模；本页的在线组合以本站已揭晓的误差学习权重。末端与占用区的时空关联、图网络和 Brick 语义模型可支撑多房间扩展，需先建立传感器、末端及服务区域映射。除湿新风策略需实测湿度与设备性能，RC 热模型需温度响应及设备输入，迁移学习需保留本站时间顺序测试集。",
    "雙時域負荷預測說明應按預測時距分開選模；本頁的在線組合根據本站已觀測的誤差學習權重。末端與使用區域的時空關聯、圖網絡及 Brick 語義模型可支援多房間擴展，須先建立感測器、末端及服務區域的對應。除濕新風策略需要實測濕度與設備性能，RC 熱模型需要溫度響應及設備輸入，遷移學習須保留本站的時序測試集。",
    "Dual-horizon load forecasting motivates evaluating each lead separately. The online blend is a site adaptation fitted to resolved errors. Terminal–zone correlations, graph networks and Brick can support multi-room extensions once sensors, terminals and served zones are mapped. Desiccant ventilation requires humidity and plant performance measurements. RC models need temperature response and equipment inputs. Transfer learning requires a held-out site time series.",
  ],
  scope: ["文献适用范围", "文獻適用範圍", "Where the research applies"],
  scopeNote: [
    "人数反演借鉴 Wang 与 Jin 的动态 CO₂ 平衡和后续现场验证。这里用本站风量假设并显式显示敏感性。热舒适采用现场研究的五档规则。多区协调、洁净室压差、冷站能量梯度和个性化强化学习分别需要分区风量、压差、设备功率或长期个人反馈。ZB202 单区数据尚不足以在本站验证这些策略。设备节能核证还需要独立计量和基线误差分析。",
    "人數反演採用 Wang 與 Jin 的動態 CO₂ 平衡思路及其後的現場驗證。本頁使用本站風量假設並顯示敏感性。熱舒適採用現場研究的五級規則。多區協調、潔淨室壓差、冷站能量梯度和個人化強化學習分別需要分區風量、壓差、設備功率或長期個人回饋。現有單區數據不足以在本站驗證這些策略。設備節能核證仍需獨立計量及基線誤差分析。",
    "Equivalent occupancy adapts the dynamic CO₂ balance of Wang and Jin and its subsequent field validation. Site airflow assumptions are shown through sensitivity. Comfort uses the five-level field-study rule. Multi-zone coordination, cleanroom pressure control, cooling-plant gradient optimisation and personalised RL require zone flows, pressure, equipment power or longitudinal individual feedback, respectively. These strategies cannot yet be validated with this room’s data. Verifying energy savings requires independent metering and baseline uncertainty analysis.",
  ],
  button: ["算法方案", "演算法方案", "Methods"],
  title: ["预测与控制方案", "預測與控制方案", "Forecast and control methods"],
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
    "各列为该提前量的平均绝对误差（ppm），越小越好。所有模型按相同未来时刻评分。",
    "各欄為相應預測時距的平均絕對誤差（ppm），愈小愈好。各模型按相同未來時刻評分。",
    "Mean absolute error (ppm) at each lead time. Lower is better. Models are evaluated at the same target times.",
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
    "各方案采用相同的初始 CO₂、人数轨迹及最长 60 分钟的运行区间；遇停机截断。风量和超限分钟数来自模型。",
    "各方案採用相同的初始 CO₂、人數軌跡及最長 60 分鐘的運行時段；遇停機即截斷。風量及超限分鐘數均由模型估算。",
    "Policies share the initial CO₂, occupancy path and up to 60 minutes of AHU operation, ending at the next shutdown. Air volume and minutes above the limit are model estimates.",
  ],
  waiting: [
    "当前缺少有效运行数据，或 AHU 已停机。",
    "目前缺少有效運行數據，或空氣處理機組已停機。",
    "No valid operating scenario is available, or the AHU is off.",
  ],
  demo: ["演示数据 · 情景模拟", "示範數據 · 情境模擬", "Demo data · simulated scenario"],
  live: ["最近三天的滚动回放", "最近三天的滾動回算", "Rolling replay over the past three days"],
  insufficient: [
    "有效样本不足；暂不评价该候选模型。",
    "有效樣本不足；暫不評估此候選模型。",
    "Insufficient matched observations to assess the challenger.",
  ],
  forecastReport: [
    "房间传感器读数对齐为 10 分钟序列。模型利用最近 6 小时的 CO₂、温湿度、噪声、照度和用电等信号，以及前一天和前一周的同期信息，分别预测未来 10 分钟至 24 小时。持续值、典型日和衰减偏差提供简单对照；岭回归提取线性规律，提升树学习剩余的非线性误差。按提前量比较滚动回测误差，数据不足时可降级。",
    "房間感測器數據按 10 分鐘對齊。模型利用最近 6 小時的 CO₂、溫濕度、噪音、照度和用電等訊號，以及前一天和前一星期的同期資料，分別預測未來 10 分鐘至 24 小時。持續值、典型日及衰減偏差提供簡單對照；嶺迴歸擷取線性規律，提升樹學習餘下的非線性誤差。系統按預測時距比較滾動回測誤差，資料不足時可改用較簡單的方法。",
    "Observations are aligned to ten-minute intervals. Six hours of CO₂, temperature, humidity, sound, light and power, plus same-time daily and weekly lags, inform separate forecasts from ten minutes to 24 hours. Persistence, day profiles and damped anomalies provide references. Ridge regression captures linear effects; boosted trees learn residual structure. Rolling tests rank models by lead, with simpler fallbacks for incomplete data.",
  ],
  validation: [
    "历史误差衡量既有运行条件下的预测能力。替代风量的效果是影子模拟；阀位与实际风量、人员计数、混合程度及冷站 COP 的误差均会影响结果。节电量按室内外焓差和 COP 估算。文献中的节能率仅属于各自的试验。",
    "歷史誤差反映既有運行條件下的預測能力。其他風量的效果屬影子模擬；閥位與實際風量、人數、混合程度及冷水機組 COP 的誤差均會影響結果。節電量按室內外焓差及 COP 估算。文獻中的節能率只適用於各自的試驗。",
    "Historical error measures prediction under recorded operation. Alternative airflow outcomes are shadow simulations, sensitive to damper calibration, headcount, mixing and plant COP. Electricity savings are estimated from enthalpy difference and COP. Published savings refer to the respective field trials.",
  ],
  evidence: ["研究依据", "研究依據", "Research evidence"],
  comfort: ["热舒适反馈", "熱舒適回饋", "Thermal comfort feedback"],
  comfortNote: [
    "仅在本设备本次会话中调整今天的温度参考带并重新试算，不改变设备设定。",
    "僅在此裝置本次工作階段內調整今天的溫度參考帶，重新試算，不改變設備設定。",
    "Today's reference band updates the local trial in this session only. Equipment settings are unchanged.",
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
      "论文用恒定新风量作对照，比较人数变化时各策略的空气质量和能耗。ZB202 沿用这一对照设计，固定本站假设的既有风量，让四个方案使用同一条人数轨迹。",
      "論文以固定新風量作對照，比較人數變化時各策略的空氣質素及能耗。ZB202 沿用此設計，固定本站假設的現有風量，四個方案採用同一條人數軌跡。",
      "The study compared ventilation strategies against constant outdoor airflow under varying occupancy. ZB202 holds the site's assumed existing flow constant and uses the same occupancy trajectory across policies."
    ],
    [
      "trade",
      "论文把室内空气质量和通风能耗同时列为评价目标。本站用 CO₂ 峰值、超限分钟数和估算节电量比较各方案，固定风量提供节能计算的参照。",
      "論文同時考慮室內空氣質素及通風能耗。本站以 CO₂ 峰值、超限分鐘數及估算節電量比較方案，並以固定風量作為計算節能的參照。",
      "The study evaluates air quality alongside ventilation energy. ZB202 uses peak CO₂, minutes above the limit and estimated electricity savings, with fixed flow as the energy reference."
    ]
  ],
  "feedback": [
    [
      "field",
      "论文在香港办公楼利用 CO₂ 动态估计占用需求并调整多区通风。本站借鉴按需求调风的原则，在单房间内每 10 分钟按模拟 CO₂ 调整一次风量。",
      "論文在香港辦公樓利用 CO₂ 動態估計佔用需求並調節多區通風。本站採用按需調風的原則，在單一房間內每 10 分鐘按模擬 CO₂ 調整風量。",
      "The field study used CO₂-based occupancy detection to adapt multizone ventilation in a Hong Kong office. ZB202 adapts demand-responsive airflow to one room, updating flow from simulated CO₂ every ten minutes."
    ],
    [
      "balance",
      "论文将两种 CO₂ 按需策略与恒定风量放在同一情景中比较。本站沿用该比较方法，目标浓度至限值之间的线性增风规则由本项目设定。",
      "論文在相同情境下比較兩種 CO₂ 按需策略與固定風量。本站沿用該比較方法，並自行設定目標濃度至限值之間的線性增風規則。",
      "The paper compared two CO₂-responsive strategies with constant flow under matched conditions. ZB202 uses that comparison design and defines its own linear airflow ramp between the target and limit."
    ]
  ],
  "planned": [
    [
      "mpc",
      "论文把未来人数带来的 CO₂ 排放纳入预测控制。本站用预计人数和会议日程生成新风计划，再用这份已发布的计划推演浓度，检验临时增员后的余量。",
      "論文將未來人數帶來的 CO₂ 排放納入預測控制。本站以預計人數和會議日程產生新風計劃，再按已發出的計劃推算濃度，檢驗臨時增員後的餘量。",
      "The study models occupancy-dependent CO₂ generation in predictive control. ZB202 uses anticipated occupancy and meetings to plan airflow, then tests that issued schedule against unexpected arrivals."
    ],
    [
      "trade",
      "论文研究如何在满足空气质量要求的同时降低通风能耗。本站将这一目标用于单区风量排程，在 CO₂ 约束下选择风量，并考虑风阀频繁动作的代价。",
      "論文研究如何在滿足空氣質素要求的同時降低通風能耗。本站將此目標用於單區風量排程，在 CO₂ 約束下選擇風量，並考慮風閥頻繁動作的代價。",
      "The paper optimises ventilation for both air quality and energy use. ZB202 applies that objective to a single-zone schedule, choosing airflow under a CO₂ constraint and accounting for changes in damper position."
    ]
  ],
  "hybrid": [
    [
      "balance",
      "论文利用浓度动态和新风量反推占用人数。本站将近期 CO₂ 变化和假设风量换算为等效排放人数，用于修正短时负荷，并显示风量假设对估计的影响。",
      "論文利用濃度變化及新風量反推佔用人數。本站以近期 CO₂ 變化及假設風量估計等效排放人數，用以修正短時負荷，並顯示風量假設的影響。",
      "The paper infers occupancy from CO₂ dynamics and outdoor airflow. ZB202 uses recent CO₂ changes and assumed flow to estimate equivalent occupancy, correct near-term load and show sensitivity to the airflow assumption."
    ],
    [
      "mpc",
      "论文将人数不确定性纳入预测控制。本站据此检验额外负荷下的 CO₂ 轨迹，再选择满足目标的风量。按 10 分钟分段向前看 60 分钟，以及用本站预测误差的第 90 百分位留出裕量，均为项目设计。",
      "論文將人數不確定性納入預測控制。本站據此檢驗額外負荷下的 CO₂ 軌跡，再選擇符合目標的風量。按 10 分鐘分段向前看 60 分鐘，以及按本站預測誤差的第 90 百分位預留餘量，均為項目設計。",
      "The study incorporates occupancy uncertainty into predictive control. ZB202 checks CO₂ under excess load before selecting airflow. The ten-minute steps, one-hour look-ahead and allowance based on the site's 90th-percentile forecast error are project design choices."
    ]
  ]
};

function policyEvidence(policy) {
  const language = { zh: 0, "zh-Hant": 1, en: 2 }[getLang()] ?? 2;
  const heading = ["本方案主要参考论文与具体借鉴", "本方案主要參考論文與具體借鑑", "Key papers and their use in this policy"][language];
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
  const expand=dispatch.querySelector("[data-rd-expand]");
  const askTrial=()=>{
    refreshDashboard();
    const meeting=root.classList.contains("is-meeting")&&!body.hidden;
    emit("assistant-trial",meeting?explainMeeting(dispatch.querySelector("[data-meeting-host]")):undefined);
  };
  root.querySelector('[data-action="ask-trial"]').addEventListener("click",askTrial);
  dispatch.addEventListener("click",e=>{if(e.target.closest("[data-mp-ask]"))askTrial();});
  for(const button of dispatch.querySelectorAll("[data-mp-mode]"))button.addEventListener("click",()=>{
    delete dispatch.activityIntent;
    dispatch.dataset.view=button.dataset.mpMode;
    replayActive=false;
    body.hidden=false;
    expand.setAttribute("aria-expanded","true");
    refreshDashboard();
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
    body.hidden=!body.hidden;
    expand.setAttribute("aria-expanded",String(!body.hidden));
    if(!body.hidden) renderMethods(root);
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
  for(const button of dispatch.querySelectorAll("[data-mp-mode]")){
    button.setAttribute("aria-pressed",String(!replay&&button.dataset.mpMode===(planning?"plan":"current")));
    button.disabled=button.dataset.mpMode==="plan"&&!live;
  }
  if(!dispatch.querySelector("#rd-body").hidden){
    const presets=dispatch.querySelector("[data-rd-presets]");
    const empty=dispatch.querySelector("[data-rd-empty]");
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
        l("仅本卡使用历史数据，其他面板仍连接现场。","僅此卡使用歷史數據，其他面板仍連接現場。","This card alone uses archived inputs. Other panels stay live."):"";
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
    empty.textContent=live&&!dataset.connection?.connected?l("正在连接 ZB202，等候最新现场数据。","正在連接 ZB202，等候最新現場數據。","Connecting to ZB202 for current site data."):
      live&&!rec?l("已连接，正在读取空调运行计划。","已連接，正在讀取空調運行計劃。","Connected. Waiting for the AHU schedule."):
      planning?l("等待有效的开机计划和入场浓度。可选时段需在停机前至少留出 30 分钟。","等待有效的開機計劃和入場濃度。可選時段需在停機前至少留出 30 分鐘。","A current schedule, starting CO₂ and at least 30 minutes before shutdown are required."):
      duringOff?l("当前处于停机时段。可切换至活动规划，比较下次开机后的需要。","目前處於停機時段。可切換至活動規劃，比較下次開機後的需要。","AHU is off. Select Activity plan to plan the next run."):
      live&&!dataset.forecast?l("正在汇总历史记录和天气，预测就绪后将自动更新。","正在彙整歷史記錄及天氣，預測就緒後將自動更新。","Preparing history and weather. Forecasts will appear automatically."):
      !row&&scenarios.length ? l("本轮缺少此方法的计划，请选择其他方法。","本輪缺少此方法的計劃，請選擇其他方法。","No plan for this method in the current cycle. Select another method.") : s.waiting;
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
    if (key === "ppm" && measured.length) series.push({label:t("measured"), points:measured, color:cssVar("--text-3")});
    if (activePolicy !== "fixed") series.push({label:s.fixed,points:scenarios[0].path.map(p => ({t:p.t,v:p[key]})),color:cssVar("--series-2"),dashed:true});
    if (key==="ppm" && row.path.some(p=>p.stress-p.ppm>.5)) {
      series.push({label:s.stressLine,points:row.path.map(p=>({t:p.t,v:p.stress})),color:cssVar("--text-2"),dashed:true});
    }
    const points = row.path.map(p => ({t:p.t,v:p[key]}));
    series.push({label:name,color:cssVar("--series-1"),area:key === "q",points:key === "q" ? points.flatMap((p,i) => i && p.v !== points[i-1].v ? [{t:p.t-1,v:points[i-1].v},p] : [p]) : points});
    host.innerHTML = `<header><h2>${title}</h2>${legend(series)}</header><div class="tw-chart tw-policy-plot"></div>`;
    lineChart(host.querySelector(".tw-chart"), {label:name + " · " + title, unit, series, nowT:row.path[0].t,
      refs:key === "ppm" ? [rec.assumptions.targetPpm,target].map(v => ({v,label:v+" ppm",color:v === target ? "#e576b4" : cssVar("--text-3")})) : []});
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

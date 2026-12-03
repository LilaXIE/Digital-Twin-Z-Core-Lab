// Parallel copy for the three supported languages. The catalogue is also usable when the telemetry bridge is offline.
import { getLang } from "../i18n.js";
import { SITE } from "../config/site.js";
import { data } from "../data/store.js";
import { recommendationState, roomMetric } from "../data/derived.js";
import { escapeHtml } from "./dom.js";
import {
  adaptiveBlend,
  comfortReference,
  occupancySensitivity,
  residualReview,
  ventilationScenarios,
} from "../data/method-comparison.js";
import archive from "../../../../data/forecast/backtest.json";

const copy = {
  cadence: ["CO₂ 传感器实际报告间隔", "CO₂ 感測器實際報告間隔", "Observed CO₂ sensor reporting intervals"],
  blend: ["在线加权组合预测", "在線加權組合預測", "Adaptive forecast blending"],
  mlWeight: ["机器学习权重", "機器學習權重", "ML weight"],
  blendNote: [
    "以过去 24 小时已揭晓的至少 8 对本站数据拟合权重，融合持续值与机器学习预测。在相同时间点检验误差和漏报。此候选独立于当前控制器。",
    "以過去 24 小時已觀測的至少 8 對本站數據擬合權重，結合持續值及機器學習預測。以相同時間點檢驗誤差及漏報。此候選獨立於現行控制器。",
    "Fits a weight on at least eight resolved site observations from the preceding 24 hours. Persistence and ML are blended and compared at identical target times. This candidate runs independently of the active controller.",
  ],
  receding: ["滚动时域最小新风控制", "滾動時域最小新風控制", "Receding-horizon minimum outdoor air"],
  lookahead: [
    "每 10 分钟用未来 20 分钟的人数轨迹搜索能满足浓度目标和人数新风下限的最小恒定风量，只采用前 10 分钟，再重新计算。预测负荷突增或初始浓度过高时可能达到风量上限。",
    "每 10 分鐘根據未來 20 分鐘的人數預測搜尋符合濃度目標及人數新風下限的最小定風量，只採用首 10 分鐘再重新計算。負荷突增或初始濃度過高時可能達到風量上限。",
    "Every ten minutes, the controller searches the next twenty minutes of expected occupancy for the lowest constant flow meeting the concentration target and occupancy minimum. It applies the first ten minutes in simulation, then replans. High initial CO₂ or a sudden load increase can saturate capacity.",
  ],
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
  profile: ["典型日时段曲线", "典型日時段曲線", "Day-type profile"],
  damped: ["衰减偏差模型", "衰減偏差模型", "Damped anomaly model"],
  ridge: ["多时距岭回归", "多時距嶺迴歸", "Direct multi-horizon ridge regression"],
  boosted: ["岭回归＋残差提升树", "嶺迴歸＋殘差提升樹", "Ridge with boosted residual trees"],
  work: ["入选模型 · 工作时段", "獲選模型 · 工作時段", "Selected model · working hours"],
  off: ["入选模型 · 其他时段", "獲選模型 · 其他時段", "Selected model · other hours"],
  risk: ["在线残差校正 · 候选预测", "在線殘差校正 · 候選預測", "Online residual correction · challenger"],
  riskNote: [
    "用过去 24 小时内已观测到的同提前量误差中位数修正偏差，至少需要 8 个样本。下表按预测发出时可用的信息回放，仅统计两个方案都有结果的样本。",
    "以過去 24 小時已取得的相同預測時距誤差中位數修正偏差，至少需要 8 個樣本。下表只使用發出預測時已知的資料，比較兩種方法均有結果的樣本。",
    "Corrects drift using the median error of at least eight resolved forecasts at the same lead over the preceding 24 hours. Replay uses information available at issue time and scores both methods on matched observations.",
  ],
  base: ["原预测", "原預測", "Original forecast"],
  adjusted: ["残差校正", "殘差校正", "Residual-corrected"],
  next: ["预测浓度", "預測濃度", "Forecast"],
  miss: ["漏报 / 实际超限", "漏報 / 實際超限", "Misses / observed exceedances"],
  falseAlarm: ["误报", "誤報", "False alarms"],
  under: ["最大低估", "最大低估", "Largest underprediction"],
  policies: ["新风策略 · 同场景模拟", "新風策略 · 相同情境模擬", "Outdoor-air policies · matched scenarios"],
  fixed: ["固定风量基准", "固定風量基準", "Fixed-flow reference"],
  feedback: ["比例反馈按需通风", "比例回饋按需通風", "Proportional demand-controlled ventilation"],
  constant: ["恒定风量预测优化", "定風量預測優化", "Constant-flow predictive optimisation"],
  planned: ["当前推荐计划", "當前建議方案", "Current recommended schedule"],
  dp: ["约束动态规划预测控制", "約束動態規劃預測控制", "Constrained dynamic-programming MPC"],
  bisection: ["在线二分风量优化", "在線二分風量優化", "Online bisection airflow optimisation"],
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
  controlReport: [
    "单区质量平衡把人员排放、有效容积和室外空气稀释联系起来。预测可用时，由浓度预测区间上沿推算人员负荷，并结合会议日程。固定基准沿用假设风量；反馈策略每 10 分钟读取当下模拟浓度，在控制目标与限值之间按比例加大新风；恒定风量方案用二分搜索找满足目标的风量；动态规划权衡超目标、冷量和开度变化。模型达到送风上限时仍可能超标。",
    "單區質量平衡連結人員排放、有效容積及室外空氣稀釋作用。如有濃度預測，系統以預測區間上界推算人員負荷，並結合會議日程。固定基準採用假設風量；回饋策略每 10 分鐘讀取當下模擬濃度，在控制目標與限值之間按比例增加新風；定風量方案以二分搜尋找出符合目標的風量；動態規劃權衡超出目標、冷量及閥門開度變化。風量達上限時仍可能超標。",
    "A single-zone mass balance links occupant emissions, effective volume and outdoor-air dilution. When available, the upper forecast band informs the occupancy path alongside scheduled meetings. The reference holds the assumed airflow. Feedback updates every ten minutes, increasing flow proportionally between target and limit. Bisection searches for a constant flow that meets the target. Dynamic programming balances target violations, cooling and damper movement. Capacity can limit achievable air quality.",
  ],
  validation: [
    "历史误差衡量既有运行条件下的预测能力。替代风量的效果是影子模拟；阀位与实际风量、人员计数、混合程度及冷站 COP 的误差均会影响结果。节电量按室内外焓差和 COP 估算。文献中的节能率仅属于各自的试验。",
    "歷史誤差反映既有運行條件下的預測能力。其他風量的效果屬影子模擬；閥位與實際風量、人數、混合程度及冷水機組 COP 的誤差均會影響結果。節電量按室內外焓差及 COP 估算。文獻中的節能率只適用於各自的試驗。",
    "Historical error measures prediction under recorded operation. Alternative airflow outcomes are shadow simulations, sensitive to damper calibration, headcount, mixing and plant COP. Electricity savings are estimated from enthalpy difference and COP. Published savings refer to the respective field trials.",
  ],
  evidence: ["研究依据", "研究依據", "Research evidence"],
  comfort: ["热舒适反馈", "熱舒適回饋", "Thermal comfort feedback"],
  comfortNote: [
    "记录此刻的冷热感受，仅保存在本设备当前会话；可用于现场核对，与新风控制独立。",
    "記錄此刻的冷熱感受，只儲存在此裝置的本次工作階段，供現場核對，與新風控制獨立。",
    "Log your sensation for on-site review. Votes stay in this device’s session and are independent of ventilation control.",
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
const references = new Map();
const hkDate = (time) => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
function currentReference(time) {
  const ref = references.get(data().kind);
  return ref?.day === hkDate(time) ? ref.value : 24;
}
const renderedContent = new WeakMap();
export function bindMethods(root) {
  const button = root.querySelector('[data-action="methods"]');
  const panel = root.querySelector("#tw-method-panel");
  button.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    button.setAttribute("aria-expanded", String(!panel.hidden));
    renderMethods(root);
  });
  root.querySelector('[data-action="method-report"]').addEventListener("click", () => {
    panel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    renderMethods(root);
    panel.querySelector("details").open = true;
    panel.querySelector("summary").focus();
    panel.querySelector("summary").scrollIntoView({ block: "center" });
  });
  panel.addEventListener("click", (e) => {
    const value = e.target.closest("[data-sensation]")?.dataset.sensation;
    if (!["cold", "cool", "neutral", "warm", "hot"].includes(value)) return;
    const temperature = roomMetric("temperature"),
      humidity = roomMetric("humidity");
    const time = Date.now();
    references.set(data().kind, {
      day: hkDate(time),
      value: comfortReference(currentReference(time), value),
    });
    votes.push({
      value,
      at: Date.now(),
      kind: data().kind,
      temperature: temperature.stale || temperature.replay ? null : temperature.value,
      humidity: humidity.stale || humidity.replay ? null : humidity.value,
    });
    if (votes.length > 30) votes.shift();
    renderMethods(root);
    panel.querySelector('[data-sensation="' + value + '"]')?.focus({ preventScroll: true });
  });
}
export function renderMethods(root) {
  const panel = root.querySelector("#tw-method-panel");
  if (!panel || panel.hidden) return;
  const s = methodsText();
  const fc = data().forecast;
  const { rec, valid, stale } = recommendationState();
  const demo = data().kind === "demo";
  const scoring = archive.targets.co2.horizons.filter((h) => [30, 60].includes(h.minutes));
  const scores = ["persistence", "profile", "damped", "ridge", "boosted"].map((k) => [
    s[k],
    ...scoring.map((h) => fmt(h.mae[k], 2)),
  ]);
  for (const [label, key] of [
    [s.work, "maeWork"],
    [s.off, "maeOff"],
    [s.n, "samples"],
  ])
    scores.push([label, ...scoring.map((h) => fmt(h[key], key === "samples" ? 0 : 2))]);
  const scenarios = valid && !stale ? ventilationScenarios(rec) : [];
  const fcTime = Date.parse(fc?.generatedAt);
  const entry = fc?.targets?.co2;
  const target = rec?.co2?.limit ?? 800;
  const cadence = SITE.envSensors.flatMap((id) => {
    const interval = data().deviceHealth?.devices?.[id]?.intervalMinutes;
    return !demo && Number.isFinite(interval) && interval > 0 ? [id + " " + fmt(interval) + " min"] : [];
  });
  const sessionVotes = votes.filter((v) => v.kind === data().kind);
  const riskTables = (demo ? [] : [30, 60])
    .map((lead) => {
      const prediction = entry?.points?.find((p) => p.leadMinutes === lead)?.value;
      const review = residualReview(entry?.track?.[lead], lead, fcTime, prediction, target);
      if (!review.n) return "";
      const observationTime = Date.parse(entry?.now?.t);
      const fresh =
        Math.abs(Date.now() - fcTime) <= 25 * 60000 && Math.abs(Date.now() - observationTime) <= 25 * 60000;
      const rows = [
        [s.base, review.base, prediction],
        [s.adjusted, review.adapted, review.adjusted],
      ].map(([name, result, point]) => [
        name,
        fmt(fresh ? point : null),
        fmt(result.total / review.n, 2),
        result.misses + " / " + review.positives,
        result.falseAlarms,
        fmt(result.worstUnder),
      ]);
      return (
        "<p>" +
        lead +
        " min · n = " +
        review.n +
        " · " +
        target +
        " ppm</p>" +
        table([s.name, s.next + " (ppm)", "MAE (ppm)", s.miss, s.falseAlarm, s.under + " (ppm)"], rows)
      );
    })
    .join("");
  const observationTime = Date.parse(entry?.now?.t);
  const fresh =
    Math.abs(Date.now() - observationTime) <= 25 * 60000 && Math.abs(Date.now() - fcTime) <= 25 * 60000;
  const load =
    !demo && valid && !stale && fresh ? occupancySensitivity(entry?.history, rec, observationTime) : null;
  const blendTables = (demo ? [] : [30, 60, 180])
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
  const detailsOpen = panel.querySelector("details")?.open;
  const bibliographyOpen = panel.querySelector("[data-bibliography]")?.open;
  const focused = panel.contains(document.activeElement) ? document.activeElement.dataset : {};
  const markup =
    "<header><h2>" +
    s.title +
    "</h2></header><h3>" +
    s.predictions +
    "</h3><p>" +
    s.forecastNote +
    '</p><p class="tw-caption">' +
    s.period +
    " · " +
    archive.folds[0].from +
    " – " +
    archive.folds.at(-1).to +
    "</p>" +
    table([s.name, ...scoring.map((h) => h.minutes + " min")], scores) +
    "<h3>" +
    s.risk +
    "</h3><p>" +
    s.riskNote +
    "</p><small>" +
    (demo ? s.demo : s.live) +
    "</small>" +
    (riskTables || "<p>" + s.insufficient + "</p>") +
    "<h3>" +
    s.blend +
    "</h3><p>" +
    s.blendNote +
    "</p>" +
    (blendTables || "<p>" + (demo ? s.demo : s.insufficient) + "</p>") +
    "<h3>" +
    s.load +
    "</h3><p>" +
    s.loadNote +
    "</p><p>" +
    (load
      ? fmt(load.nominal) + " · " + s.sensitivity + " " + fmt(load.low) + " – " + fmt(load.high)
      : demo
        ? s.demo
        : s.waiting) +
    "</p><h3>" +
    s.policies +
    "</h3><p>" +
    s.note +
    " " +
    s.lookahead +
    "</p>" +
    (demo ? "<small>" + s.demo + "</small>" : "") +
    (scenarios.length
      ? table(
          [s.name, s.first + " (L/s)", s.peak + " (ppm)", s.volume + " (m³)", s.over + " (min)"],
          scenarios.map((r) => [
            r.method === "planned" && ["dp", "bisection"].includes(rec?.airflow?.method)
              ? s[rec.airflow.method]
              : s[r.method],
            fmt(r.first),
            fmt(r.peak, 0),
            fmt(r.volume),
            fmt(r.above, 0),
          ]),
        )
      : "<p>" + s.waiting + "</p>") +
    "<h3>" +
    s.comfort +
    "</h3><p>" +
    s.comfortNote +
    " " +
    s.comfortBasis +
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
      : "") +
    "<details" +
    '><summary data-report="1">' +
    s.report +
    "</summary><p>" +
    s.forecastReport +
    (cadence.length ? "</p><p>" + s.cadence + " · " + cadence.join(", ") : "") +
    "</p>" +
    (fc?.model?.dataFrom
      ? "<p>" +
        s.training +
        " · " +
        escapeHtml(fc.model.dataFrom) +
        " – " +
        escapeHtml(fc.model.dataTo) +
        "</p>"
      : "") +
    "<p>" +
    s.controlReport +
    "</p><p>" +
    s.validation +
    "</p><h3>" +
    s.scope +
    "</h3><p>" +
    s.scopeNote +
    "</p><h3>" +
    s.transfer +
    "</h3><p>" +
    s.transferNote +
    "</p><details data-bibliography><summary>" +
    s.evidence +
    "</summary><ul>" +
    sources
      .map(
        ([title, url]) =>
          '<li><a href="' +
          url +
          '" target="_blank" rel="noopener noreferrer">' +
          escapeHtml(title) +
          "</a></li>",
      )
      .join("") +
    "</ul></details></details>";
  if (renderedContent.get(panel) === markup) return;
  renderedContent.set(panel, markup);
  panel.innerHTML = markup;
  panel.querySelector("details").open = Boolean(detailsOpen);
  panel.querySelector("[data-bibliography]").open = Boolean(bibliographyOpen);
  if (focused?.report) panel.querySelector("summary").focus({ preventScroll: true });
  else if (focused?.sensation)
    panel.querySelector('[data-sensation="' + focused.sensation + '"]')?.focus({ preventScroll: true });
}

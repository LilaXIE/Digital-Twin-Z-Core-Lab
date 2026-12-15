import { recentChange } from "../../../../scripts/forecast/shadow.mjs";
import { TARGETS } from "../../../../scripts/forecast/grid.mjs";
import { TARGET_VIEW } from "../data/forecast-view.js";
import { dateTime, pick } from "../i18n.js";

const L = (zh,traditional,en) => pick({ zh, "zh-Hant":traditional, en });

// Used in both the issued evidence card and the assistant. Report changes
// from each release's OWN origin. It is not a change across the chart.
export function explainRecentChanges(pairs) {
  const d = recentChange(pairs);
  if (!d) return "";
  const digits = TARGET_VIEW[d.target].errorDigits;
  const signed = v => {
    const value = Number(v.toFixed(digits));
    return (value > 0 ? "+" : "") + value.toFixed(digits);
  };
  const first = dateTime(d.start), end = dateTime(d.stop);
  const unit = TARGETS[d.target].unit;
  const value = v => signed(v) + (unit ? " " + unit : "");
  const direction = d.high === d.samples ? L("全部高估", "全部高估", "All above observations") :
    d.low === d.samples ? L("全部低估", "全部低估", "All below observations") :
    L("平均偏差", "平均偏差", "Mean bias");
  const range = first + " – " + end + " HKT";
  const count = L("连续 " + d.samples + " 个目标窗", "連續 " + d.samples + " 個目標窗", d.samples + " consecutive targets");
  const motion = L("相对各自起点，预计平均变化", "相對各自起點，預計平均變化", "Mean change from each start, forecast") +
    " " + value(d.predictedMove) + " · " + L("实测", "實測", "observed") + " " + value(d.actualMove);
  const bias = L("预报减实测", "預報減實測", "forecast minus observed");
  const caution = d.overlap ? L("预测时段重叠，不能视为独立试验。", "預測時段重疊，不能視為獨立試驗。", "Overlapping horizons are not independent trials.") : "";
  return [range, count + " · " + direction + " (" + bias + " " + value(d.bias) + ")", motion, caution].filter(Boolean).join("\n");
}

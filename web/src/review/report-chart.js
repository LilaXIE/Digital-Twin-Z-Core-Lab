// Static, script-free plots for both exports. The caller supplies local clock
// fields represented as UTC numbers. Never apply the browser's time zone here.
import { fmt, date, clock } from "./findings.js";

export const escapeText = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

const HOUR = 3600000;
const number = (v, digits) => {
  if (Math.abs(v) >= 1e6 || (v && Math.abs(v) < 0.00001)) return v.toExponential(2);
  return fmt(v, digits);
};
const percent = fraction => (100 * fraction).toFixed(4) + "%";
const coord = n => +n.toFixed(3);

// End-of-period evidence for both reports. Rows are sorted, deduplicated,
// and use local clock fields. A missing final slot has no current run.
// Only immediately adjacent observations count, never interpolated time.
export function screeningTail({rows, field, endSlot, interval, limit, units, lang = "zh", windowed = true}) {
  const L = (zh, tw, en) => lang === "en" ? en : lang === "zh-Hant" ? tw : zh;
  const index = rows.findLastIndex(row => row.t <= endSlot && Number.isFinite(row[field]));
  const last = rows[index];
  const missing = !last || last.t !== endSlot;
  const active = !missing && last[field] > limit;
  let count = 0;
  if (active) {
    for (let i = index; i >= 0; i--) {
      const row = rows[i];
      if (!Number.isFinite(row[field]) || row[field] <= limit) break;
      if (i < index && (row.gapAfter || rows[i + 1].t - row.t !== interval)) break;
      count++;
    }
  }
  const local = t => date(t) + " " + clock(t);
  const slot = windowed ? L("末窗起点","末窗起點","Final window start") : L("末个时刻","最後時刻","Final timestamp");
  const edge = slot + " " + local(endSlot);
  const noData = L("本期无有效读数","本期無有效讀數","No valid readings this period");
  const unavailable = windowed ? L("末窗缺测","末窗缺測","Final window missing")
    : L("末点缺测","末點缺測","Final reading missing");
  if (!last) return {missing,active,count:null,level:noData,comparison:"",timing:edge};

  const n = last[field];
  const precision = n !== limit && fmt(n,2) === fmt(limit,2) ? String : v => fmt(v,2);
  const level = precision(n) + " " + units;
  const relation = n > limit ? L("高于筛查线","高於篩查線","Above threshold")
    : n < limit ? L("低于筛查线","低於篩查線","Below threshold")
    : L("等于筛查线","等於篩查線","At threshold");
  const comparison = relation + " " + precision(limit) + " " + units;
  if (missing) {
    const previous = L("最近有效","最近有效","Last valid") + " " + local(last.t);
    return {missing,active,count:null,level:unavailable,comparison:previous + " · " + level + " · " + comparison,timing:edge};
  }
  const run = active && L(
    `末段连续 ${fmt(count,0)} 个读数越线`, `末段連續 ${fmt(count,0)} 個讀數越線`,
    `Consecutive exceedances at period end · ${fmt(count,0)}`,
  );
  return {missing,active,count,level,comparison:[comparison,run].filter(Boolean).join(" · "),timing:edge};
}

function chartTime(t, precision, dayFirst) {
  const iso = new Date(t).toISOString();
  const day = iso.slice(5, 10).split("-");
  if (dayFirst) day.reverse();
  return [day.join("/"), iso.slice(11, precision > 1 ? 23 : precision ? 19 : 16)];
}

// A fixed number of evenly spaced labelled ticks. Expand outward, including
// the references and allowing for a constant measurement or a binary state.
function scale(low, high, guide, binary, nonnegative, spanFloor) {
  if (binary) return { min: 0, max: 1, ticks: [0, 1], digits: 0 };
  // An outlying limit should not flatten a stable 450 ppm series. Keep
  // nearby limits, with a minimum span to avoid magnifying sensor noise.
  const margin = 1.5 * Math.max(high - low, spanFloor);
  const nearby = guide.filter(v => v >= low - margin && v <= high + margin);
  const lowRef = Math.min(low, ...nearby);
  const highRef = Math.max(high, ...nearby);
  const span = Math.max(highRef - lowRef, spanFloor);
  const pad = Math.max(span * .08, (span - highRef + lowRef) / 2);
  const from = nonnegative ? Math.max(0, lowRef - pad) : lowRef - pad;
  const to = Math.max(from + spanFloor, highRef + pad);
  const roughStep = (to - from) / 4;
  const power = 10 ** Math.floor(Math.log10(roughStep));
  const multiplier = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * power >= roughStep) || 10;
  const step = multiplier * power;
  const offset = Math.floor(from / step);
  const ticks = Array.from({ length: Math.ceil(to / step) - offset + 1 }, (_, i) => (offset + i) * step);
  return { min: ticks[0], max: ticks.at(-1), ticks, digits: Math.max(0, 2 - Math.floor(Math.log10(step))) };
}

// Keep each contiguous run separate, including singletons. A large local CSV
// is reduced only within a run, retaining both extrema in each display bin.
function runsOf(rows, field, interval) {
  const runs = [];
  let run;
  for (const row of rows) {
    if (!Number.isFinite(row[field])) { run = null; continue; }
    const prev = run?.at(-1);
    if (!prev || prev.gapAfter || row.t - prev.t > interval * 1.5) {
      run = [];
      runs.push(run);
    }
    run.push(row);
  }
  return runs;
}

function compress(run, field, atX) {
  if (run.length <= 2000) return run;
  const reduced = [];
  let first = 0;
  while (first < run.length) {
    const bin = Math.floor(atX(run[first].t));
    let last = first, lo = first, hi = first;
    while (last + 1 < run.length && Math.floor(atX(run[last + 1].t)) === bin) {
      last++;
      if (run[last][field] < run[lo][field]) lo = last;
      if (run[last][field] > run[hi][field]) hi = last;
    }
    for (const i of new Set([first, Math.min(lo, hi), Math.max(lo, hi), last])) reduced.push(run[i]);
    first = last + 1;
  }
  return reduced;
}

// Text is real HTML outside the scaled SVG, so type never stretches. Keep
// circles in an unscaled overlay for the same reason. The reference labels
// sit in the key, clear of the readings at any viewport width.
export function timePlot({
  rows, field, start, end, interval, title, units, series, guide = [], guideLabel = "", binaryLabels,
  minSpan = 1, nonnegative = true, lang = "zh", dayFirst = lang === "en", caption = "", peakDigits = 2, windowed = false,
}) {
  const L = (zh, tw, en) => lang === "en" ? en : lang === "zh-Hant" ? tw : zh;
  const runs = runsOf(rows, field, interval);
  if (!runs.length || !(end > start) || !(interval > 0)) return "";
  let peak, low = Infinity, count = 0;
  for (const run of runs) for (const row of run) {
    if (!peak || row[field] > peak[field]) peak = row;
    low = Math.min(low, row[field]);
    count++;
  }
  const refs = guide.filter(Number.isFinite);
  const { min, max, ticks, digits } = scale(low, peak[field], refs, !!binaryLabels, nonnegative, minSpan);
  const xf = t => (t - start) / (end - start);
  const yf = v => (max - v) / (max - min);
  const x = t => coord(1000 * xf(t));
  const y = v => coord(160 * yf(v));
  const precision = interval < 1000 || (end - start) < 4000 ? 2
    : interval < 60000 || (end - start) < 240000 ? 1 : 0;
  const yTicks = ticks.map(value => `<span class="zt-tick" style="top:${percent(yf(value))}"><span>${escapeText(binaryLabels?.[value] ?? number(value, digits))}</span></span>`).join("");
  const xTicks = [0, .25, .5, .75, 1].map((fraction, i) => {
    const elapsed = fraction * (end - start);
    const align = i > 0 && i < 4 && end - start >= 8 * interval;
    const timeMs = start + (align ? Math.round(elapsed / interval) * interval : Math.round(elapsed));
    const [day, time] = chartTime(timeMs, precision, dayFirst);
    const side = i === 0 ? " zt-start" : i === 4 ? " zt-end" : i % 2 ? " zt-extra" : "";
    return `<span class="zt-date${side}" style="left:${percent(xf(timeMs))}"><span>${day}<br>${time}</span></span>`;
  }).join("");
  const band = refs.length === 2;
  const hidden = refs[0] > max || refs.at(-1) < min;
  const top = Math.min(max, refs.at(-1) ?? max);
  const bottom = Math.max(min, refs[0] ?? min);
  let marker = "";
  if (hidden) guideLabel += (refs[0] > max ? " ↑ " : " ↓ ") + L("轴外","軸外","off scale");
  else if (band) {
    const noTop = refs[1] > max ? "border-top:0;" : "";
    const noBottom = refs[0] < min ? "border-bottom:0;" : "";
    marker = `<span class="zt-ref zt-band" style="top:${percent(yf(top))};height:${percent((top-bottom)/(max-min))};${noTop}${noBottom}"></span>`;
  } else if (refs.length) marker = `<span class="zt-ref" style="top:${percent(yf(top))}"></span>`;
  // Only a regular window grid can identify the exact missing interval.
  // CSV gaps and unmodelled hours remain blank without invented extents.
  let gaps = "";
  if (windowed) {
    let next = start;
    const stripe = (from,to) => `<span class="zt-gap" style="left:${percent(xf(from))};width:${percent((to-from)/(end-start))}"></span>`;
    for (const run of runs) {
      if (run[0].t > next) gaps += stripe(next,run[0].t);
      next = run.at(-1).t + interval;
    }
    if (next < end) gaps += stripe(next,end);
  }
  const circle = (row, className) => `<circle class="${className}" cx="${percent(xf(row.t))}" cy="${percent(yf(row[field]))}" r="${className === "zt-peak" ? 4 : 2.1}"/>`;
  let path = "", dots = "";
  for (const run of runs) {
    if (run.length === 1) { dots += circle(run[0], "zt-point"); continue; }
    for (const [i, row] of compress(run, field, x).entries()) {
      const px = x(row.t), py = y(row[field]);
      path += !i ? `M${px} ${py}` : binaryLabels ? `H${px}V${py}` : `L${px} ${py}`;
      if (count <= 24) dots += circle(row, "zt-point");
    }
  }
  const peakValue = binaryLabels?.[peak[field]] ?? number(peak[field], peakDigits) + " " + units;
  const peakTime = chartTime(peak.t, precision, dayFirst).join(" ");
  const peakLabel = L("峰值", "峰值", "Peak");
  const dateLabel = L("月/日", "月/日", dayFirst ? "DD/MM" : "MM/DD");
  const description = `${title} · ${series} · ${peakLabel} ${peakValue} · ${peakTime}`;
  return `<figure class="zt">
    <figcaption><strong>${escapeText(title)} <small>${escapeText(units)}</small></strong>
      <span class="zt-high">${peakLabel} <b>${escapeText(peakValue)}</b> · ${peakTime}</span></figcaption>
    <div class="zt-legend"><span>${escapeText(series)}</span>
      ${refs.length ? `<span class="${hidden ? "zt-hidden" : band ? "zt-fill" : "zt-line"}">${escapeText(guideLabel)}</span>` : ""}
      ${gaps ? `<span class="zt-hatch">${L("缺测","缺測","Missing")}</span>` : ""}
      <small>${dateLabel} · ${precision ? "HH:mm:ss" : "HH:mm"}</small></div>
    <div class="zt-plot" role="img" aria-label="${escapeText(description)}">
      ${yTicks}${xTicks}${marker}${gaps}
      <svg viewBox="0 0 1000 160" preserveAspectRatio="none" aria-hidden="true"><path class="zt-path" d="${path}" vector-effect="non-scaling-stroke"/></svg>
      <svg aria-hidden="true">${dots}${circle(peak,"zt-peak")}</svg>
    </div>
    ${caption ? `<p class="zt-detail">${escapeText(caption)}</p>` : ""}
  </figure>`;
}

export const plotStyles = `
.zt{margin:15px 0 0;break-inside:avoid;color:#132e34;padding:14px 16px;border:1px solid #d8e5e4;border-radius:14px;font-variant-numeric:tabular-nums}
.zt figcaption,.zt-legend,.zt-legend>span{display:flex;align-items:center;flex-wrap:wrap}
.zt figcaption{justify-content:space-between;gap:3px 10px}
.zt figcaption strong{font-weight:650;font-size:16px;color:#132e34;line-height:1.35}
.zt small,.zt-legend,.zt-detail{font-size:12px;color:#52696e;font-weight:400}
.zt-high{font-size:12px;white-space:nowrap;color:#52696e}
.zt-high b{color:#9d4309;font-size:13px}
.zt-high:before,.zt-legend>span:before{content:"";display:inline-block;vertical-align:middle;margin-right:5px}
.zt-high:before{width:7px;height:7px;border-radius:100%;background:#c24f0a}
.zt-legend{margin-top:4px;gap:2px 15px}
.zt-legend>span:before{width:15px;border-top:2px solid #00796e}
.zt-legend>span.zt-line:before,.zt-ref{border-top:1.4px dashed #ab5c22}
.zt-legend>span.zt-fill:before,.zt-band{background:#d6f2eb;border-block:1px solid #79b9ae}
.zt-legend>span.zt-fill:before{height:7px}
.zt-legend>span.zt-hidden:before{display:none}
.zt-legend>span.zt-hatch:before,.zt-gap{background:repeating-linear-gradient(125deg,#e8ebee 0 2px,#a1aab0 2px 3px)}
.zt-legend>span.zt-hatch:before{height:8px;border:none}
.zt-gap{position:absolute;top:0;height:100%;opacity:.8}
.zt-legend>small{margin-left:auto}
.zt-plot{position:relative;margin:17px 8px 40px 53px;height:148px;font-size:11.5px;color:#455e64;line-height:1.3;white-space:nowrap;isolation:isolate}
.zt-plot svg,.zt-tick,.zt-date,.zt-ref{position:absolute;left:0;width:100%;height:100%;top:0;overflow:visible}
.zt-plot .zt-tick{height:0;border-top:1px solid #dce7e7}
.zt-tick>span{position:absolute;right:calc(100% + 8px);transform:translateY(-50%)}
.zt-date{width:0;border-left:1px solid #e7eeee}
.zt-date>span{position:absolute;top:calc(100% + 6px);text-align:center;transform:translateX(-50%)}
.zt-end>span{transform:translateX(-100%);text-align:right}
.zt-start>span{transform:none;text-align:left}
.zt-ref{height:0}
.zt-band{z-index:-1}
.zt-path{stroke:#00796e;stroke-width:1.8;stroke-linejoin:round;fill:none}
.zt-point{fill:#00796e}
.zt-peak{fill:#c24f0a;stroke:#fff;stroke-width:1.4}
.zt-detail{margin:0;padding-top:7px;border-top:1px solid #e1ebea;line-height:1.5}
@media screen and (max-width:570px){
 .zt{padding:12px 10px}.zt-plot{height:140px;font-size:10.5px;margin-left:45px}
 .zt-extra{display:none}.zt-legend{gap:1px 10px}.zt-legend>small{font-size:10.5px}
 .zt figcaption{display:grid}.zt-high{white-space:normal}.zt-detail,.zt-legend{font-size:11.5px}
}
@media print{
 .zt{padding:9px 12px;margin-top:10px;border-radius:8px}
 .zt figcaption strong{font-size:11pt}.zt-high b{font-size:9pt}
 .zt-legend,.zt small,.zt-high,.zt-detail{font-size:8.5pt}
 .zt-plot{height:122px;margin-top:13px;margin-bottom:37px;font-size:8pt}
 .zt-detail{padding-top:5px}
}`;

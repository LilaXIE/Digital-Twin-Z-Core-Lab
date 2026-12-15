import "./plot.css";
import { pick, t } from "../twin/i18n.js";
import { metrics, clock, date, stamp, fmt } from "./findings.js";
import { readingText } from "./diagnostic-summary.js";

const HOUR = 3600000;
let sequence = 0;

function label(key) {
  if (key === "watts") return pick({zh:"插座功率", "zh-Hant":"插座功率", en:"Plug power"});
  return t(({temp:"temperature", rh:"humidity", people:"occupancy", ahu:"ahuTitle"})[key] || key);
}

function reading(key, v) {
  if (!Number.isFinite(v)) return t("noData");
  if (key === "ahu") return t(v ? "on" : "off");
  if (key === "people") return t("people", { n: v });
  return readingText(key, v) + " " + metrics[key][1];
}

// A distant screening line should not flatten the actual sensor variation.
function ticksFor(min, max, threshold, key, compact) {
  if (key === "ahu") return [0, 1];
  const minSpan = {temp:1, rh:2, co2:40, pm25:4, people:2, watts:2}[key];
  const span = Math.max(max - min, minSpan);
  if (threshold >= min - span * .45 && threshold <= max + span * .45) {
    min = Math.min(min, threshold);
    max = Math.max(max, threshold);
  }
  const mid = (min + max) / 2;
  const range = Math.max(max - min, minSpan);
  const raw = range / (compact ? 3 : 4);
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(f => f * power).find(v => v >= raw && (key !== "people" || Number.isInteger(v))) || 10 * power;
  const low = Math.max(key === "temp" ? -Infinity : 0, Math.floor((mid - range / 2) / step) * step);
  const count = Math.ceil((mid + range / 2 - low) / step - 1e-8);
  return Array.from({length: count + 1}, (_, i) => low + i * step);
}

// Engine timestamps already contain table-local fields. UTC getters preserve
// the Hong Kong clock even on a computer in a different time zone.
function timeTicks(lo, hi, width, scale) {
  const span = hi - lo;
  const interval = span / Math.max(1, Math.floor(width / (60 * scale)));
  const step = [1, 5, 10, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400]
    .map(s => s * 1000).find(s => s >= interval) || Math.ceil(interval / (24 * HOUR)) * 24 * HOUR;
  const ticks = [];
  for (let time = Math.ceil(lo / step) * step; time <= hi; time += step) ticks.push(time);
  if (!ticks.length) ticks.push(lo);
  return ticks.map(time => {
    const midnight = time % (24 * HOUR) === 0;
    const text = step >= 24 * HOUR || (midnight && span >= 12 * HOUR)
      ? date(time).slice(5).replace("-", "/")
      : step < 60000 ? new Date(time).toISOString().slice(11, 19) : clock(time);
    return {time, text};
  });
}

function nearest(rows, time) {
  let a = 0, b = rows.length - 1;
  while (a < b) {
    const m = (a + b) >> 1;
    if (rows[m].t < time) a = m + 1;
    else b = m;
  }
  return a && time - rows[a-1].t < rows[a].t - time ? a - 1 : a;
}

export function chart(el, rows, key, params = {}, compact = false, onPick) {
  const name = label(key);
  const unit = key === "people" || key === "ahu" ? name : metrics[key][1];
  const valid = row => Number.isFinite(row?.[key]);
  const gapAfter = row => row?.gapAfter === true || (!row?.sampled && row?.hours === 0);
  const threshold = ["co2","pm25"].includes(key) && Number.isFinite(params[key]) ? params[key] : NaN;
  const band = Number.isFinite(params.screen?.low) && Number.isFinite(params.screen?.high) ? params.screen : null;
  const color = "var(--series-1)";
  const id = "diag-fill-" + (++sequence);
  el.classList.add("tw-chart", "diag-plot");
  el.classList.toggle("is-compact", compact);
  let min = Infinity, max = -Infinity;
  for (const row of rows) if (valid(row)) {
    min = Math.min(min, row[key]);
    max = Math.max(max, row[key]);
  }
  if (!Number.isFinite(min)) {
    el.innerHTML = '<div class="diag-no-records"></div>';
    el.firstChild.textContent = t("noRecords");
    return () => {};
  }
  const lo = rows[0].t, hi = rows.at(-1).t;
  const ticks = ticksFor(min, max, threshold, key, compact);
  const tickText = v => key === "ahu" ? reading(key, v) : fmt(v, 2);
  const longLabel = Math.max(...ticks.map(v => tickText(v).length));
  let pinned = rows.findIndex(r => r.t === params.selectedT);
  let cursor = pinned >= 0 ? pinned : rows.findIndex(valid);
  const zone = params.hkt ? " HKT" : "";
  const describe = row => stamp(row.t) + zone + " · " + reading(key, row[key]);
  const hint = pick({zh:"左右键查看，回车选择", "zh-Hant":"左右鍵查看，按回車選擇", en:"Use arrow keys to browse, Enter to select"});
  el.setAttribute("role", "slider");
  el.setAttribute("aria-label", name + " · " + hint);
  el.setAttribute("aria-valuemin", "1");
  el.setAttribute("aria-valuemax", rows.length);
  el.tabIndex = 0;
  let listeners, lastSize;

  function draw() {
    if (!el.isConnected || el.clientWidth < 80) return;
    const w = el.clientWidth, h = el.clientHeight || 160;
    const k = (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;
    const size = [w,h,k].join("/");
    // ResizeObserver also reports its initial dimensions after our first
    // synchronous draw. Keep the existing SVG and its pointer state.
    if (size === lastSize) return;
    lastSize = size;
    listeners?.abort();
    listeners = new AbortController();
    const bind = (event, fn) => el.addEventListener(event, fn, {signal:listeners.signal});
    const left = Math.min(w * .33, Math.max(33, longLabel * 7.6 + 10) * k);
    const right = w - 8 * k, top = 26 * k, bottom = h - 23 * k;
    const width = right - left;
    const X = time => left + width * (hi === lo ? .5 : (time - lo) / (hi - lo));
    const Y = value => top + (bottom - top) * (ticks.at(-1) - value) / (ticks.at(-1) - ticks[0]);
    const f = x => x.toFixed(1);
    let grid = "", axes = `<text class="axis-title" x="${left}" y="${12*k}">${unit}${zone?" · HKT":""}</text>`;
    for (const value of ticks) {
      const y = Y(value);
      grid += `<line x1="${left}" x2="${right}" y1="${y}" y2="${y}"/>`;
      const text = tickText(value);
      const fit = text.length*7.6*k > left-7*k ? `textLength="${left-7*k}" lengthAdjust="spacingAndGlyphs"` : "";
      axes += `<text text-anchor="end" x="${left-6*k}" y="${y+4*k}" ${fit}>${text}</text>`;
    }
    for (const {time, text} of timeTicks(lo, hi, width, k)) {
      const x = Math.min(w - text.length * 3.85 * k, X(time));
      grid += `<line x1="${X(time)}" x2="${X(time)}" y1="${top}" y2="${bottom}" stroke-dasharray="2 3"/>`;
      axes += `<text x="${x}" y="${h-5*k}" text-anchor="middle">${text}</text>`;
    }
    let ref = "", shade = "";
    if (Number.isFinite(threshold)) {
      const y = Y(threshold);
      const caption = pick({zh:"筛查线", "zh-Hant":"篩查線", en:"Screening"});
      if (top <= y && y <= bottom) ref = `<path class="ref" d="M${left} ${y}H${right}" stroke="var(--poor)"/>`;
      const outside = y > bottom ? pick({zh:"轴下 ↓","zh-Hant":"軸下 ↓",en:"below ↓"}) :
        y < top ? pick({zh:"轴上 ↑","zh-Hant":"軸上 ↑",en:"above ↑"}) : "";
      const text = `${caption} ${fmt(threshold)}${outside ? " · " + outside : ""}`;
      const available = Math.max(80*k, width - (zone?unit.length+8:unit.length)*7.5*k);
      const fit = text.length*8*k > available ? `textLength="${available}" lengthAdjust="spacingAndGlyphs"` : "";
      axes += `<text class="diag-ref-label" text-anchor="end" x="${right}" y="${12*k}" ${fit}>${text}</text>`;
    }
    if (band) {
      const y1 = Math.max(top, Y(band.high)), y2 = Math.min(bottom, Y(band.low));
      if (y1 < y2) shade = `<rect class="diag-band" x="${left}" y="${y1}" width="${width}" height="${y2-y1}"/>`;
      const caption = pick({zh:"参考", "zh-Hant":"參考", en:"Band"});
      for (const y of [Y(band.low), Y(band.high)]) if (top <= y && y <= bottom) {
        ref += `<path class="ref" d="M${left} ${y}H${right}" stroke="var(--caution)"/>`;
      }
      axes += `<text class="axis-title" text-anchor="end" x="${right}" y="${12*k}">${caption} ${fmt(band.low)}–${fmt(band.high)} ${unit}</text>`;
    }
    const dotColor = v => {
      const level = params.level?.(v);
      if (v > threshold || level === "poor") return "var(--poor)";
      if (level === "caution" || band && (v < band.low || v > band.high)) return "var(--caution)";
      return color;
    };
    let path = "", area = "", dots = "", gaps = "", violations = "", outside = "";
    let first, last, count = 0;
    function finish() {
      if (!count) return;
      if (count === 1) dots += `<circle cx="${first}" cy="${last.y}" r="2.4" fill="${color}"/>`;
      area += `L${last.x} ${bottom}H${first}Z`;
      count = 0;
    }
    for (const [i, row] of rows.entries()) {
      const prev = rows[i-1];
      const gap = gapAfter(prev);
      if (gap || !valid(row)) finish();
      if (gap) gaps += `M${f(X(prev.t))} ${top}H${f(X(row.t))}V${bottom}H${f(X(prev.t))}Z`;
      // Real null rows are kept on the axis. Hatch each missing slot to the
      // neighbour midpoints and never bridge a gap with the series path.
      if (!valid(row)) {
        const next = rows[i+1];
        const start = prev ? X((prev.t + row.t)/2) : left;
        const end = next ? X((row.t + next.t)/2) : right;
        gaps += `M${f(start)} ${top}H${f(end)}V${bottom}H${f(start)}Z`;
        continue;
      }
      const x = f(X(row.t)), y = f(Y(row[key]));
      const part = !count ? `M${x} ${y}` : key === "ahu" ? `H${x}V${y}` : `L${x} ${y}`;
      path += part; area += part;
      if (!count++) first = x;
      last = {x,y};
      if (dotColor(row[key]) === "var(--poor)") violations += `M${x} ${y}h.01`;
      else if (band && (row[key] < band.low || row[key] > band.high)) outside += `M${x} ${y}h.01`;
    }
    finish();
    el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true">
      <defs><linearGradient id="${id}" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".26"/><stop offset="1" stop-color="${color}" stop-opacity=".02"/></linearGradient>
        <pattern id="${id}-missing" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(30)">
          <line x1="0" x2="0" y1="0" y2="5" stroke="var(--line-strong)" stroke-width="2"/>
        </pattern></defs>
      ${shade}
      <g class="grid">${grid}</g><g class="axis">${axes}</g>
      <g class="axis-line"><line x1="${left}" x2="${right}" y1="${bottom}" y2="${bottom}"/><line x1="${left}" x2="${left}" y1="${top}" y2="${bottom}"/></g>
      <path class="diag-missing" fill="url(#${id}-missing)" d="${gaps}"/><path class="area" d="${area}" fill="url(#${id})"/>
      <path class="line" d="${path}" stroke="${color}"/>${dots}${ref}
      <path d="${outside}" stroke="var(--caution)" stroke-linecap="round" stroke-width="3"/>
      <path d="${violations}" stroke="var(--poor)" stroke-linecap="round" stroke-width="3.6"/>
      <g class="diag-guide" visibility="hidden"><line class="crosshair" y1="${top}" y2="${bottom}"/><circle r="4" stroke="var(--surface-raised)" stroke-width="1.5"/></g>
    </svg><div class="diag-tooltip" aria-hidden="true" hidden><time></time><b></b></div>`;
    const guide = el.querySelector(".diag-guide"), dot = guide.querySelector("circle");
    const tip = el.querySelector(".diag-tooltip");
    const aria = row => {
      el.setAttribute("aria-valuenow", cursor + 1);
      el.setAttribute("aria-valuetext", describe(row));
    };
    function inspect(index, hover = true) {
      const row = rows[index];
      tip.hidden = !hover || !row;
      guide.setAttribute("visibility", row ? "visible" : "hidden");
      if (!row) return;
      cursor = index;
      aria(row);
      const x = X(row.t);
      guide.setAttribute("transform", `translate(${x} 0)`);
      dot.setAttribute("visibility", valid(row) ? "inherit" : "hidden");
      dot.setAttribute("cy", valid(row) ? Y(row[key]) : 0);
      dot.setAttribute("fill", dotColor(row[key]));
      if (!hover) return;
      tip.firstChild.textContent = stamp(row.t) + zone;
      tip.lastChild.textContent = reading(key, row[key]);
      const tx = x > w / 2 ? x - tip.offsetWidth - 10 : x + 10;
      tip.style.left = Math.max(0, Math.min(w - tip.offsetWidth, tx)) + "px";
    }
    function pickPoint(index) {
      if (!rows[index]) return;
      pinned = index;
      inspect(index, false);
      onPick?.(rows[index]);
    }
    function indexAt(event) {
      const box = el.getBoundingClientRect();
      const x = (event.clientX - box.left) * w / box.width;
      const i = nearest(rows, lo + (x - left) / width * (hi - lo));
      const gap = x < X(rows[i].t) ? gapAfter(rows[i-1]) : i < rows.length-1 && gapAfter(rows[i]);
      if (gap && Math.abs(X(rows[i].t) - x) > 4) return -1;
      return x >= left - 5 && x <= right + 5 ? i : -1;
    }
    const restore = () => inspect(pinned, false);
    bind("pointermove", event => { if (event.pointerType !== "touch") inspect(indexAt(event)); });
    bind("pointerleave", restore);
    bind("blur", restore);
    bind("click", event => pickPoint(indexAt(event)));
    bind("focus", () => { if (el.matches(":focus-visible")) inspect(cursor); });
    bind("keydown", event => {
      const keys = {ArrowRight:cursor+1, ArrowLeft:cursor-1, ArrowUp:cursor+1, ArrowDown:cursor-1, Home:0, End:rows.length-1};
      if (event.key in keys) inspect(Math.max(0, Math.min(rows.length-1, keys[event.key])));
      else if (event.key === "Enter" || event.key === " ") pickPoint(cursor);
      else return;
      event.stopPropagation();
      event.preventDefault();
    });
    aria(rows[cursor]);
    restore();
  }
  draw();
  const observer = new ResizeObserver(draw);
  observer.observe(el);
  return () => {
    observer.disconnect();
    listeners?.abort();
    for (const attr of ["role","tabindex","aria-label","aria-valuemin","aria-valuemax","aria-valuenow","aria-valuetext"]) el.removeAttribute(attr);
  };
}

// Fan chart for a forecast: measured history, the forecast line and its nested prediction ranges.
// Shares the look (classes) and the tooltip element of charts/timeline.js.
import { escapeHtml } from "../dom.js";
import { clockTime, dateTime, locale } from "../../i18n.js";


// The forecast card rebuilds its markup on every refresh, so the chart element is new each time.
// Remember what it last drew, and only replay the line-drawing when the target or the range changes.
const drawnCharts = new Map();

const tip = () => document.getElementById("chart-tip");

function niceStep(raw) {
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= raw) ?? 10 * power;
}

// spec: { label, unit, digits, nowT, xMin, xMax, minSpan, emptyText, nowLabel,
//   measured: { label, color, points: [{ t, v }] },
//   forecast: { label, color, points: [{ t, v, bands: [[low, high] widest first] }], bandLabels: [..] },
//   extra: [{ label, color, dashed, points }],  refs: [{ v, label, color }] }
export function fanChart(container, spec) {
  const width = Math.max(1, container.clientWidth || 320);
  const height = container.clientHeight || 220;
  const k = (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;
  const margin = { top: 34 * k, right: 12 * k, bottom: 22 * k, left: 49 * k };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;
  const { xMin, xMax } = spec;
  const inside = (point) => point.t >= xMin && point.t <= xMax && Number.isFinite(point.v);
  const measured = spec.measured.points.filter(inside);
  const forecast = spec.forecast.points.filter(inside);
  const extra = (spec.extra || []).map((series) => ({ ...series, points: series.points.filter(inside) }));
  if (!measured.length && !forecast.length) {
    container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(spec.label)}"><text class="empty" x="${width / 2}" y="${height / 2}" text-anchor="middle">${escapeHtml(spec.emptyText || "")}</text></svg>`;
    return;
  }
  const values = [...measured.map((p) => p.v), ...forecast.flatMap((p) => [p.v, ...(p.bands?.[0] || [])]), ...extra.flatMap((series) => series.points.map((p) => p.v))].filter(Number.isFinite);
  let yMin = Math.min(...values);
  let yMax = Math.max(...values);
  // A limit line is shown when the data comes near it; it never stretches the axis on its own.
  const refs = (spec.refs || []).filter((ref) => ref.v <= yMax + (yMax - yMin) * 0.6 + (spec.minSpan || 0) / 2);
  for (const ref of refs) yMax = Math.max(yMax, ref.v);
  if (spec.minSpan && yMax - yMin < spec.minSpan) { const mid = (yMax + yMin) / 2; yMin = mid - spec.minSpan / 2; yMax = mid + spec.minSpan / 2; }
  const step = niceStep((yMax - yMin) / 4 || 1);
  yMin = Math.floor(yMin / step) * step;
  yMax = Math.ceil(yMax / step) * step;
  if (yMax === yMin) yMax = yMin + step;
  const tickDigits = step < 1 ? (step < 0.1 ? 2 : 1) : 0;
  const fmt = (value, digits = spec.digits ?? tickDigits) => value.toLocaleString(locale(), { maximumFractionDigits: digits, minimumFractionDigits: digits });
  const x = (time) => margin.left + ((time - xMin) / (xMax - xMin || 1)) * plotW;
  const y = (value) => margin.top + (1 - (value - yMin) / (yMax - yMin)) * plotH;
  const hour = 3600000;
  const span = (xMax - xMin) / hour;
  const xStep = span > 30 ? 6 * hour : span > 14 ? 3 * hour : span > 7 ? 2 * hour : hour;
  const parts = [];
  const ticksY = [];
  for (let value = yMin; value <= yMax + 1e-9; value += step) {
    if (!ticksY.length || Math.abs(y(value) - y(ticksY.at(-1))) >= 17 * k) ticksY.push(value);
  }
  const ticksX = [];
  for (let tick = Math.ceil((xMin + 8 * hour) / xStep) * xStep - 8 * hour; tick <= xMax; tick += xStep) {
    if (!ticksX.length || x(tick) - x(ticksX.at(-1)) >= 50 * k) ticksX.push(tick);
  }
  parts.push(`<g class="grid">${ticksY.map((v) => `<line x1="${margin.left}" x2="${margin.left + plotW}" y1="${y(v)}" y2="${y(v)}"></line>`).join("")}</g>`);
  parts.push(`<g class="axis-line"><line x1="${margin.left}" x2="${margin.left}" y1="${margin.top}" y2="${margin.top + plotH}"></line><line x1="${margin.left}" x2="${margin.left + plotW}" y1="${margin.top + plotH}" y2="${margin.top + plotH}"></line></g>`);
  parts.push(`<g class="axis">${ticksY.map((v) => `<text x="${margin.left - 6}" y="${y(v) + 3.5}" text-anchor="end">${fmt(v, tickDigits)}</text>`).join("")}${ticksX.map((tick) => `<text x="${Math.max(22 * k, Math.min(width - 22 * k, x(tick)))}" y="${height - 5}" text-anchor="middle">${clockTime(tick)}</text>`).join("")}${spec.unit ? `<text class="axis-title" x="${margin.left}" y="${13 * k}" text-anchor="start">${escapeHtml(spec.unit)}</text>` : ""}</g>`);
  // Ranges, widest first; each is drawn from the latest measurement so the fan opens at "now".
  const anchor = measured.at(-1);
  const bandCount = forecast[0]?.bands?.length || 0;
  for (let b = 0; b < bandCount; b += 1) {
    const rows = forecast.filter((p) => p.bands?.[b]);
    if (!rows.length) continue;
    const start = anchor ? [`${x(anchor.t).toFixed(1)},${y(anchor.v).toFixed(1)}`] : [];
    const upper = rows.map((p) => `${x(p.t).toFixed(1)},${y(Math.min(yMax, p.bands[b][1])).toFixed(1)}`);
    const lower = [...rows].reverse().map((p) => `${x(p.t).toFixed(1)},${y(Math.max(yMin, p.bands[b][0])).toFixed(1)}`);
    parts.push(`<polygon class="fan fan-${b}" fill="${spec.forecast.color}" points="${[...start, ...upper, ...lower].join(" ")}"></polygon>`);
  }
  for (const ref of refs) {
    parts.push(`<line class="ref" x1="${margin.left}" x2="${margin.left + plotW}" y1="${y(ref.v)}" y2="${y(ref.v)}" stroke="${ref.color}"></line><text class="ref-label" text-anchor="end" x="${margin.left + plotW - 5 * k}" y="${y(ref.v) - margin.top < 15 * k ? y(ref.v) + 13 * k : y(ref.v) - 4 * k}" fill="${ref.color}">${escapeHtml(ref.label)}</text>`);
  }
  if (spec.nowT >= xMin && spec.nowT <= xMax) {
    parts.push(`<line class="now" x1="${x(spec.nowT)}" x2="${x(spec.nowT)}" y1="${margin.top}" y2="${margin.top + plotH}"></line><text class="band-label" x="${x(spec.nowT) + 3}" y="${margin.top + 10}">${escapeHtml(spec.nowLabel || "")}</text>`);
  }
  const path = (points) => points.map((p, index) => `${index ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
  for (const series of extra) if (series.points.length > 1) parts.push(`<path class="line faint${series.muted ? " muted" : ""}${series.dashed ? " dashed" : ""}" stroke="${series.color}" d="${path(series.points)}"${series.dashed ? "" : ' pathLength="1"'}></path>`);
  if (measured.length) parts.push(`<path class="line muted" stroke="${spec.measured.color}" d="${path(measured)}" pathLength="1"></path>`);
  if (forecast.length) parts.push(`<path class="line" stroke="${spec.forecast.color}" d="${path(anchor ? [anchor, ...forecast] : forecast)}" pathLength="1"></path>`);
  if (anchor) parts.push(`<circle cx="${x(anchor.t)}" cy="${y(anchor.v)}" r="3.5" fill="${spec.measured.color}" stroke="var(--surface-raised)" stroke-width="2"></circle>`);
  parts.push(`<line class="crosshair" x1="0" x2="0" y1="${margin.top}" y2="${margin.top + plotH}" visibility="hidden"></line><g class="dots"></g>`);
  parts.push(`<rect class="hit" x="${margin.left}" y="${margin.top}" width="${plotW}" height="${plotH}" fill="transparent" tabindex="0" aria-label="${escapeHtml(spec.label)}"></rect>`);
  container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(spec.label)}">${parts.join("")}</svg>`;
  const drawKey = `${spec.label}|${Math.round((spec.xMax - spec.xMin) / 3600000)}`;
  const identity = container.dataset.part || container.id || "fan";
  if (drawnCharts.get(identity) !== drawKey) {
    drawnCharts.set(identity, drawKey);
    container.classList.add("is-entering");
    clearTimeout(container._enterTimer);
    container._enterTimer = setTimeout(() => container.classList.remove("is-entering"), 1300);
  }

  const svg = container.querySelector("svg");
  const crosshair = svg.querySelector(".crosshair");
  const dots = svg.querySelector(".dots");
  const all = [...measured.map((p) => ({ ...p, kind: "measured" })), ...forecast.map((p) => ({ ...p, kind: "forecast" }))];
  const show = (clientX, clientY) => {
    const box = svg.getBoundingClientRect();
    const tAt = xMin + (((clientX - box.left) * (width / box.width) - margin.left) / plotW) * (xMax - xMin);
    let nearest = all[0];
    for (const point of all) if (Math.abs(point.t - tAt) < Math.abs(nearest.t - tAt)) nearest = point;
    crosshair.setAttribute("x1", x(nearest.t));
    crosshair.setAttribute("x2", x(nearest.t));
    crosshair.setAttribute("visibility", "visible");
    const color = nearest.kind === "measured" ? spec.measured.color : spec.forecast.color;
    dots.innerHTML = `<circle cx="${x(nearest.t)}" cy="${y(nearest.v)}" r="3.5" fill="${color}"></circle>`;
    const element = tip();
    element.replaceChildren();
    const heading = document.createElement("time");
    heading.textContent = dateTime(nearest.t);
    element.append(heading);
    const line = (keyColor, value, label) => {
      const row = document.createElement("div");
      const key = document.createElement("i");
      key.style.color = keyColor;
      const strong = document.createElement("b");
      strong.textContent = value;
      const text = document.createElement("span");
      text.textContent = label;
      row.append(key, strong, text);
      element.append(row);
    };
    line(color, `${fmt(nearest.v)} ${spec.unit || ""}`, nearest.kind === "measured" ? spec.measured.label : spec.forecast.label);
    if (nearest.kind === "forecast") {
      // Narrowest range first: the reader's eye goes from the likely to the possible.
      [...(nearest.bands || [])].map((band, index) => ({ band, label: spec.forecast.bandLabels[index] })).reverse()
        .forEach(({ band, label }) => { if (band) line("transparent", `${fmt(band[0])} – ${fmt(band[1])}`, label); });
    }
    element.hidden = false;
    const tipBox = element.getBoundingClientRect();
    element.style.left = `${Math.min(window.innerWidth - tipBox.width - 8, clientX + 14)}px`;
    element.style.top = `${Math.max(8, clientY - tipBox.height - 12)}px`;
  };
  const hide = () => { tip().hidden = true; crosshair.setAttribute("visibility", "hidden"); dots.innerHTML = ""; };
  const hit = svg.querySelector(".hit");
  hit.addEventListener("pointermove", (event) => { if (event.pointerType !== "touch" || hit.hasPointerCapture(event.pointerId)) show(event.clientX, event.clientY); });
  hit.addEventListener("pointerdown", (event) => { if (event.pointerType === "touch") { hit.setPointerCapture(event.pointerId); show(event.clientX, event.clientY); } });
  hit.addEventListener("pointerup", (event) => { if (event.pointerType === "touch") hide(); });
  hit.addEventListener("pointerleave", (event) => { if (event.pointerType !== "touch") hide(); });
  hit.addEventListener("focus", () => { if (!hit.matches(":focus-visible")) return; const box = svg.getBoundingClientRect(); show(box.left + box.width * 0.7, box.top + 20); });
  hit.addEventListener("blur", hide);
}

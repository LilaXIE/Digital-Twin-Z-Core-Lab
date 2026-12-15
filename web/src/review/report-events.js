import { fmt, stamp } from "./findings.js";
import { escapeText as escape } from "./report-chart.js";

const stampOrDash = t => t == null ? "—" : stamp(t);
const label = (e, l) => {
  const rule = e.kind === "level" && ["temp","rh"].includes(e.key) ? "comfort" : e.kind;
  return l.metrics[e.key][0] + " · " + l.timeline[rule];
};

// Bound the printed excerpt, even with noisy sensors. Give each affected
// metric a row, then preserve early evidence and separate screening rules.
// Select by importance but always present in chronological order.
function excerpt(timelines, max) {
  const groups = timelines.map(({events}) => {
    const levels = events.filter(e => e.kind === "level");
    const current = levels.find(e => e.status === "open");
    const first = levels[0];
    const crossing = levels.find(e => !e.left);
    const change = events.find(e => e.kind === "change");
    const baseline = events.find(e => e.kind === "baseline");
    const main = current ?? levels.find(e => e.confirmed != null) ?? first
      ?? events.find(e => e.status === "open") ?? events[0];
    return {events, first, crossing, change, baseline, main, priority:current ? 0 : first ? 1 : 2};
  }).sort((a,b) => a.priority - b.priority);
  const all = groups.flatMap(g => g.events).sort((a,b) => a.start-b.start);
  const selected = new Set();
  for (const field of ["main","first","crossing","change","baseline"]) {
    for (const g of groups) if (selected.size < max && g[field]) selected.add(g[field]);
  }
  for (let i=all.length-1;i>=0 && selected.size<max;i--) selected.add(all[i]);
  return {total:all.length, events:all.filter(e => selected.has(e))};
}

function comparison(e, unit) {
  // Do not print a contradiction such as "35 > 35" after rounding.
  for (const digits of [2,3,4]) {
    const value = fmt(e.startValue,digits), limit = fmt(e.limit,digits);
    if (value !== limit) return value + (e.sign > 0 ? " &gt; " : " &lt; ") + limit + " " + unit;
  }
  return "≈ " + fmt(e.startValue,4) + " " + unit;
}

function row(e,l) {
  const t = l.timeline;
  const reason = e.leftReason === "reference" && e.kind === "change" ? "priorSide" : e.leftReason;
  const left = reason ? `<small>${t.left[reason]}</small>` : "";
  const outcome = e.status === "open" ? t.open : e.status === "recovered" ? stamp(e.recoveryConfirmed)
    : t.interruption[e.reason];
  return `<tr><td>${label(e,l)}</td><td>${comparison(e,l.metrics[e.key][1])}</td>
    <td>${stamp(e.start)}${left}</td><td>${e.confirmed == null ? t.unconfirmed : stamp(e.confirmed)}</td>
    <td>${stampOrDash(e.recovered)}</td><td>${outcome}</td></tr>`;
}

// Native disclosure keeps the static HTML auditable offline. The local range
// is half open. A non-contiguous same-time baseline lists its actual dates.
function evidence(e,l) {
  const t=l.timeline, unit=l.metrics[e.key][1];
  const fields = [t.consecutive(fmt(e.count,0))];
  if (e.before != null) fields.push(`${t.prior} ${stamp(e.before)} · ${fmt(e.beforeValue,3)} ${unit}`);
  fields.push(`${t.last} ${stamp(e.last)} · ${fmt(e.lastValue,3)} ${unit}`);
  if (e.kind !== "level") {
    const dates = e.kind === "change" ? `[${stamp(e.referenceStart)}, ${stamp(e.referenceEnd)})`
      : e.referenceTimes.map(stamp).join(l.sep);
    fields.push(`${t.basis} ${fmt(e.center,3)} ± ${fmt(e.radius,3)} ${unit} · n = ${e.n} · ${dates}`);
  }
  fields.push(e.ids.split("|").join(l.sep));
  return `<li><strong>${stamp(e.start)}　${label(e,l)}</strong><br>${escape(fields.join("　/　"))}</li>`;
}

export function eventSection(input, keys, l, table, max) {
  const {a,p,period} = input;
  if ((!a.sampled && !a.bridgeStepMinutes) || input.sourceKind === "file") return "";
  const timelines = keys.map(key => period?.profiles?.[key]?.timeline)
    .filter(t => t?.events.length && t.periodStart === a.start && t.periodEnd === a.end
      && t.stepMinutes === a.stepMinutes && t.sampled === !!a.sampled
      && (!["co2","pm25"].includes(t.key) || t.high === p[t.key]));
  if (!timelines.length) return "";
  const {events,total} = excerpt(timelines,max), t = l.timeline;
  const heading = t.count(fmt(events.length,0),fmt(total,0)) + " · " + l.hkt;
  return `<section class="trace"><h2>${t.title} <small>${heading}</small></h2>
    ${table(l,"signals",events.map(e => row(e,l)).join(""))}
    <p class="fine notes">${t.note}</p>
    <details><summary>${t.inspect}</summary><ol>${events.map(e => evidence(e,l)).join("")}</ol></details></section>`;
}

export function eventMethod(a,period,l) {
  const profiles = a.columns.map(key => period?.profiles?.[key]).filter(p => p?.timeline?.comparable);
  if (!profiles.length || (!a.sampled && !a.bridgeStepMinutes)) return "";
  // Sampled exports already list the per-metric floors in the daily review.
  const minimum = a.sampled ? "" : " " + l.timeline.floors + " " +
    profiles.map(p => `${l.metrics[p.key][0]} ${fmt(p.floor,2)} ${l.differenceUnit(p.key)}`).join(l.sep) + l.dot;
  return `<p>${l.timeline.local}${minimum}</p>`;
}

export function weekendCells(profile) {
  const w = profile.timeline?.weekend;
  return ["local","matched"].map(k => w?.comparable
    ? `<td>${fmt(w[k],0)} / ${fmt(w.comparable,0)}</td>` : "<td>—</td>").join("");
}

export function weekendNote(profiles,l) {
  const weekends = profiles.map(p => p.timeline?.weekend).filter(w => w?.comparable);
  if (!weekends.length) return "";
  const note = weekends.some(w => w.matched) ? "" : " " + l.timeline.noMatch;
  return `<p>${l.timeline.weekend}${note}</p>`;
}

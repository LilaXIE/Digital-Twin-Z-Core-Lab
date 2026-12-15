import { fmt, pct, date, clock, stamp } from "./findings.js";
import { MIN_PAIRS, REVIEW_KEYS, describeIssue, median } from "./period.js";
import { escapeText as escape, timePlot, screeningTail } from "./report-chart.js";
import { reportStyles } from "./report-style.js";
import { reportLocale } from "./report-i18n.js";
import { eventMethod, eventSection, weekendCells, weekendNote } from "./report-events.js";
import thresholds from "../twin/config/thresholds.json" with { type: "json" };

// Only final, escaped values enter the document. Never embed the source CSV,
// local paths, or the app state in metadata, scripts or external resources.
const local = t => date(t) + " " + clock(t);
const period = a => local(a.start) + " – " + local(a.end);
const verified = records => issue => records?.[issue.key]?.status === "已核查";

const unit = (v, u, digits = 2) => v == null ? "—" : `${fmt(v, digits)} ${u}`;
const money = v => v == null ? "—" : `HK$ ${fmt(v, 2)}`;

// Table headings and narrow-screen cell labels always share one source.
function table(l, key, rows) {
  const headings = l.columns[key].map(label => `<th scope="col">${escape(label)}</th>`).join("");
  return `<div class="numbers"><table class="${key}"><thead><tr>${headings}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

// Rows already use unshifted, wall-clock fields. The snapshot timestamp is
// an instant (ISO with an explicit offset), converted to Hong Kong time once.
function capturedTime(iso) {
  if (typeof iso !== "string" || !/(?:Z|[+-]\d\d:\d\d)$/i.test(iso)) return "";
  const t = Date.parse(iso) + 8 * 3600000;
  return Number.isFinite(t) && t <= 8.64e15 ? new Date(t).toISOString().slice(0,19).replace("T"," ") : "";
}

function uniqueIds(ids) {
  return Array.isArray(ids) ? [...new Set(ids.filter(v => typeof v === "string" && v.trim()))].sort() : [];
}
const devices = (sources, key) => uniqueIds(sources?.[key]);

function deviceGroups(a, sources, l) {
  const groups = new Map();
  for (const key of a.columns) {
    const ids = devices(sources, key);
    const label = ids.length ? ids.join(l.sep) : l.unknownIds;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(l.metrics[key][0]);
  }
  return [...groups].map(([label, names]) => [names.join(" / "), label]);
}

function lastUpdate(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return "";
  return new Date(iso).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function csvCell(value) {
  // A computed negative difference must stay numeric in a spreadsheet.
  if (Number.isFinite(value)) return '"' + value + '"';
  let text = String(value ?? "").replaceAll("\0", "");
  // Quotes alone do not prevent spreadsheet formula evaluation. Inspect a
  // normalized prefix but preserve the original spelling and line breaks.
  if (/^[\s\p{Cc}\p{Cf}]*[=+@-]|^[\t\r\n]/u.test(text.normalize("NFKC"))) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

const keyOf = issue => issue.metric || (issue.key === "meter" ? "watts" : issue.key);
const idsOf = (issue, sources) => issue.key === "coverage" ? uniqueIds(issue.affected)
  : issue.key === "shift" && typeof issue.run?.ids === "string" ? uniqueIds(issue.run.ids.split("|"))
    : devices(sources, keyOf(issue));
const countOf = issue => issue.key === "meter" ? issue.count : issue.key === "shift" ? issue.run?.count : null;
const expected = a => a.expected ?? a.rows.length + a.missing;
const withSign = x => Number.isFinite(x) ? (x > 0 ? "+" : "") + fmt(x, 2) : "—";

const enoughPairs = pair => pair?.enough && pair.total > 0 && pair.count / pair.total >= MIN_PAIRS
  && [pair.before, pair.now, pair.delta].every(Number.isFinite);

// A sampled panel has no metered energy. Make this a property of the export,
// rather than relying on every input field having been cleared by the UI.
function exportIssues(a, issues, p, l) {
  const candidates = a.sampled ? issues.filter(item => !["watts","ahu"].includes(item.key)) : issues;
  return candidates.map(issue => {
    if (a.sampled && ["co2","pm25"].includes(issue.key) && Array.isArray(issue.runs) && Number.isFinite(issue.peak)) {
      const valid = new Set(), high = new Set();
      for (const row of a.rows) {
        if (!Number.isFinite(row[issue.key])) continue;
        valid.add(date(row.t));
        if (row[issue.key] > p[issue.key]) high.add(date(row.t));
      }
      return describeIssue({...issue, validDays:valid.size, highDays:high.size}, a, p, l.lang);
    }
    return l.lang === "zh" ? issue : describeIssue(issue, a, p, l.lang);
  });
}

// Derive the end signal directly from the selected period, independently of
// checklist state and week-on-week medians. Never reuse live card readings.
function recentAir(input, l) {
  const {a,p,sources,particleSource,period} = input;
  const windowed = a.sampled || !!a.bridgeStepMinutes;
  const interval = Math.round(a.stepMinutes * 60000);
  const endSlot = windowed ? a.end - interval : a.end;
  const tails = [];
  for (const key of ["pm25","co2"]) {
    if (!a.columns.includes(key) && !period?.lost?.includes(key)) continue;
    const [label, units] = l.metrics[key];
    const tail = screeningTail({rows:a.rows,field:key,endSlot,interval,limit:p[key],units,lang:l.lang,windowed});
    if (!tail.missing && !tail.active && !(a.stats[key]?.max > p[key])) continue;
    const ids = devices(sources,key);
    const origin = ids.length === 1 ? ids[0] : ids.length > 1 ? l.roomMedian : "";
    const mean = key === "pm25" && particleSource === "AM308-window-samples" ? l.sampleMean : l.windowMean;
    const basis = [origin,a.bridgeStepMinutes ? mean : l.series,tail.timing,l.zone].filter(Boolean).join(" · ");
    const text = [label,tail.level,tail.comparison,basis].filter(Boolean).join(" · ");
    tails.push({...tail,key,label,basis,text});
  }
  return tails.sort((a,b) => Number(b.active) - Number(a.active));
}

export function actionsCsv(input) {
  const {a,p,issues,records,name,sources,capturedAt,unreportedSockets,period:review} = input;
  const l = reportLocale(input);
  const tails = recentAir(input,l);
  const rows = [l.csvHeader];
  const all = deviceGroups(a, sources, l).map(([names, ids]) => names + " " + ids).join(" / ");
  const absent = uniqueIds(unreportedSockets).join(l.sep);
  const incomplete = (review?.devices || []).filter(d => d.count < d.expected)
    .map(d => `${d.id} [${d.key}] ${d.count}/${d.expected}`).join(" / ");
  const canEstimate = !a.sampled && a.offCost != null && Number.isFinite(p.reduction);
  for (const issue of exportIssues(a, issues, p, l)) {
    const record = records?.[issue.key];
    const key = keyOf(issue);
    const profile = review?.profiles?.[key], pairs = profile?.pairs;
    const approach = l.integration;
    const values = a.sampled
      ? [approach, ["co2","pm25"].includes(key) ? profile?.highDays ?? issue.highDays : "",
        profile?.validDays ?? issue.validDays, pairs?.count, pairs?.total, enoughPairs(pairs) ? +pairs.delta.toFixed(3) : "",
        l.differenceUnit(key)]
      : [a.kWh == null ? "" : +a.powerHours.toFixed(3), a.offKWh == null ? "" : +a.offKWh.toFixed(4),
        canEstimate ? p.reduction : "", canEstimate ? +(a.offCost * p.reduction / 100).toFixed(2) : "", approach];
    const relevant = tails.filter(t => t.key === issue.key || (t.missing && ["coverage","data"].includes(issue.key)));
    const evidence = [issue.evidence,issue.companion,...relevant.map(t => t.text),relevant.some(t=>t.active) && l.tailNote];
    rows.push([name, l.provenance, local(a.start), local(a.end), issue.title, l.status(record?.status),
      evidence.filter(Boolean).join(" "), issue.next, issue.caveat, record?.note, lastUpdate(record?.updated),
      l.schedule, ...(a.sampled ? [] : [p.tariff]), l.zone, capturedTime(capturedAt),
      issue.key === "data" ? all : idsOf(issue,sources).join(l.sep) || l.unknownIds,
      pct(a.coverage), a.gaps, a.stats[key]?.count, p.co2, p.pm25, ...values, absent, expected(a), a.emptyRows || 0,
      incomplete, countOf(issue), issue.short]);
  }
  return "\ufeff" + rows.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

const mark = `<svg aria-hidden="true" width="26" height="28" viewBox="0 0 32 34"><path fill="#d3f8ef" d="M16 1 30 9 16 17 2 9Z"/><path fill="#7ed6c6" d="M2 9 16 17V33L2 25Z"/><path fill="#00a591" d="m16 17 14-8v16l-14 8Z"/><path fill="none" stroke="#006d61" stroke-linejoin="round" stroke-width="1.4" d="m16 1 14 8v16l-14 8L2 25V9Z M2 9l14 8 14-8 M16 17v16"/></svg>`;

const observations = (a, key) => a.rows.map(row => row[key]).filter(Number.isFinite);
const highCount = (a, key, limit) => a.rows.filter(row => Number.isFinite(row[key]) && row[key] > limit).length;

function statsTable(a,l) {
  const body = a.columns.map(key => {
    const [label, units] = l.metrics[key];
    const s = a.stats[key];
    const values = observations(a, key).sort((x,y) => x - y);
    const extreme = v => key === "ahu" && v != null ? l.states[v] : fmt(v, 2);
    const avg = key === "ahu" && s.count ? pct(s.mean) : fmt(s.mean, 2);
    const mid = values.length && key !== "ahu" ? fmt(median(values),2) : "—";
    const p95 = values.length && key !== "ahu" ? fmt(values[Math.ceil(.95 * values.length) - 1], 2) : "—";
    return `<tr><td>${escape(label)} <small>${escape(units)}</small></td><td>${fmt(s.count, 0)}</td>
      <td${s.coverage < 1 ? ' class="gap"' : ""}>${pct(s.coverage)}</td><td>${extreme(s.min)}</td><td>${avg}</td>
      <td>${mid}</td><td>${p95}</td><td>${extreme(s.max)}</td></tr>`;
  }).join("");
  const note = [l.meanNote, l.percentile, a.columns.includes("ahu") && l.ahuAverage].filter(Boolean).join(" ");
  return table(l,"overview",body) + `<p class="fine notes">${note}</p>`;
}

function scheduleSplit(a, l) {
  const rows = REVIEW_KEYS.filter(k => a.stats[k]?.count).map(key => {
    const [label, units] = l.metrics[key];
    const values = a.rows.filter(row => !row.crossesSchedule && Number.isFinite(row[key]));
    const cells = [false,true].map(off => {
      const group = values.filter(row => row.off === off).map(row => row[key]);
      return `<td>${fmt(group.length,0)}</td><td>${fmt(median(group),2)}</td>`;
    }).join("");
    return `<tr><td>${label} <small>${units}</small></td>${cells}</tr>`;
  }).join("");
  if (!rows) return "";
  const crossed = fmt(a.rows.filter(row => row.crossesSchedule).length,0);
  return `<h2>${l.split} <small>${escape(l.schedule)}</small></h2>
    ${table(l,"split",rows)}<p class="fine notes">${l.splitNote(crossed)}</p>`;
}

function sourceList(a, sources, unreportedSockets, l) {
  if (!sources) return "";
  const groups = deviceGroups(a, sources, l);
  const absent = uniqueIds(unreportedSockets);
  const missing = a.columns.filter(k => !a.stats[k]?.count).map(k => l.metrics[k][0]);
  const excluded = Object.keys(l.metrics).filter(k => !a.columns.includes(k)).map(k => l.metrics[k][0]);
  return `<h2>${l.scope} <small>${l.contributing}</small></h2>
    <div class="scope">${groups.map(([label, ids]) => `<p><span>${escape(label)}</span>${escape(ids)}</p>`).join("")}
    ${missing.length ? `<p><span>${l.noValid}</span>${escape(missing.join(" / "))}</p>` : ""}
    ${excluded.length ? `<p><span>${l.excluded}</span>${escape(excluded.join(" / "))}</p>` : ""}
    ${absent.length ? `<p><span>${l.absentSockets}</span>${escape(absent.join(l.sep))}</p>` : ""}</div>
    <p class="fine notes">${l.roomNote} ${l.plugScope}</p>`;
}

function energy(a, p, l) {
  if (!a.columns.includes("watts")) return `<h2>${l.energy}</h2><p>${l.noPowerColumn}</p>`;
  if (!a.stats.watts.count || a.kWh == null) return `<h2>${l.energy}</h2><p>${l.noPowerData}</p>`;
  const fraction = p.reduction / 100;
  return `<h2>${l.energy} <small>${l.powerCoverage} ${unit(a.powerHours, "h")}</small></h2>
    <div class="energy"><div><small>${l.energyTotal}</small><strong>${unit(a.kWh, "kWh")}</strong></div>
      <div><small>${l.energyAfter}</small><strong>${unit(a.offKWh, "kWh")}</strong></div>
      <div><small>${l.costAfter}</small><strong>${money(a.offCost)}</strong></div></div>
    ${a.offKWh === null ? `<p>${l.noAfterHours}</p>`
      : `<p>${l.scenario(unit(a.offPowerHours, "h"),fmt(p.reduction,2))} <b>${unit(a.offKWh * fraction, "kWh")}</b>${l.equivalent} <b>${money(a.offCost * fraction)}</b>${l.dot}</p>
        <p class="fine">${l.scenarioNote}</p>`}`;
}

function plugBreakdown(a, review, l) {
  if (a.sampled || !a.bridgeStepMinutes || a.kWh == null || !review?.plugs?.length) return "";
  const rows = review.plugs.map(item => {
    const off = item.offHours > 0 && Number.isFinite(item.offKWh);
    const share = off && a.offKWh > 0 && Number.isFinite(item.share) && item.share >= 0 && item.share <= 1;
    return `<tr><td>${escape(item.id)}</td><td>${fmt(item.hours, 2)}</td><td>${fmt(item.offHours, 2)}</td>
      <td>${item.hours > 0 ? fmt(item.kWh,3) : "—"}</td><td>${off ? fmt(item.offKWh, 3) : "—"}</td>
      <td>${share ? pct(item.share) : "—"}</td></tr>`;
  }).join("");
  return `<section class="plug"><h2>${l.plugBreakdown} <small>${l.completeWindows}</small></h2>
    ${table(l,"parts",rows)}<p class="fine notes">${l.shareNote}</p></section>`;
}

function deviceCoverage(review, l) {
  if (!review?.devices?.length) return "";
  const rows = new Map();
  for (const entry of review.devices) {
    if (!REVIEW_KEYS.includes(entry.key)) continue;
    if (!rows.has(entry.id)) rows.set(entry.id, new Map());
    rows.get(entry.id).set(entry.key, entry);
  }
  const body = [...rows].map(([id, values]) => `<tr><td>${escape(id)}</td>${REVIEW_KEYS.map(k => {
    const d = values.get(k);
    if (!d) return "<td>—</td>";
    return `<td class="${d.count < d.expected ? "gap" : ""}">${fmt(d.count,0)} / ${fmt(d.expected,0)}</td>`;
  }).join("")}</tr>`).join("");
  const missing = uniqueIds(review.missingDevices);
  return `<h2>${l.devices} <small>${l.validWindows}</small></h2>
    ${table(l,"devices",body)}<p class="fine notes">${l.deviceNote}</p>
    ${missing.length ? `<p class="fine gap">${l.deviceProblem}　${escape(missing.join(l.sep))}</p>` : ""}`;
}

function matchedWeeks(profiles, l, tails) {
  const pairs = profiles.map(p => p.pairs).filter(p => p && REVIEW_KEYS.includes(p.key));
  if (!pairs.length) {
    return `<h2>${l.comparisons}</h2><p class="fine">${l.notPaired}</p>`;
  }
  const first = pairs[0];
  const threshold = pct(MIN_PAIRS);
  const alerts = tails.filter(t => t.active && pairs.some(pair => pair.key === t.key && enoughPairs(pair)))
    .map(t => `${t.label} ${t.level} · ${t.comparison}`);
  const caution = alerts.length ? `<p class="fine gap notes">${l.medianWarning} ${escape(alerts.join(" / "))}</p>` : "";
  const rows = pairs.map(pair => {
    const [name, unit] = l.metrics[pair.key];
    const result = enoughPairs(pair)
      ? `<td>${fmt(pair.before,2)}</td><td>${fmt(pair.now,2)}</td><td><b>${withSign(pair.delta)} ${l.differenceUnit(pair.key)}</b></td>`
      : `<td colspan="3" class="gap">${l.insufficient}</td>`;
    return `<tr><td>${name} <small>${unit}</small></td><td>${fmt(pair.count,0)} / ${fmt(pair.total,0)}</td>${result}</tr>`;
  }).join("");
  return `<h2>${l.comparisons} <small>${l.threshold} ${threshold}</small></h2>
    <p class="fine">${l.earlier}　${local(first.start)} – ${local(first.split)}<br>${l.later}　${local(first.split)} – ${local(first.end)}</p>
    ${table(l,"paired",rows)}${caution}<p class="fine notes">${l.pairedNote(threshold)}</p>`;
}

// A rolling seven-day window can touch eight local calendar dates. Show
// the actual boundaries instead of conflating partial dates with full days.
function weekTable(profiles, l) {
  const dates = [...new Set(profiles.flatMap(p => p.days.map(d => d.id)))].sort();
  const byKey = new Map(profiles.map(p => [p.key, new Map(p.days.map(d => [d.id,d]))]));
  const rows = dates.map(id => {
    const cells = REVIEW_KEYS.map(k => {
      const day = byKey.get(k)?.get(id);
      return day?.above > 0 ? `<td class="gap">${fmt(day.median,2)} *</td>`
        : `<td>${fmt(day?.median,2)}</td>`;
    }).join("");
    return `<tr><td>${escape(id)}</td>${cells}</tr>`;
  }).join("");
  const high = profiles.filter(p => ["co2","pm25"].includes(p.key))
    .map(p => l.highDays(l.metrics[p.key][0],fmt(p.validDays,0),dates.length,fmt(p.highDays,0))).join(l.dot);
  return table(l,"week",rows) + `<p class="fine notes">${high ? high + l.dot : ""}${l.weekNote}</p>`;
}

function sampledReview(a, review, l, tails) {
  if (!a.sampled) return "";
  const profiles = REVIEW_KEYS.map(k => review?.profiles?.[k]).filter(p => p?.days?.length && REVIEW_KEYS.includes(p.key));
  if (!profiles.length) return "";
  const rows = profiles.map(p => {
    const [name, unit] = l.metrics[p.key];
    const high = ["co2","pm25"].includes(p.key) ? fmt(p.highDays, 0) : "—";
    const medians = p.days.map(d => d.median).filter(Number.isFinite);
    const range = medians.length ? fmt(Math.min(...medians),2) + " – " + fmt(Math.max(...medians),2) : "—";
    const peakDay = p.days.reduce((day, d) => Number.isFinite(d.median) && (!day || d.median > day.median) ? d : day, null);
    return `<tr><td>${name} <small>${unit}</small></td>
      <td>${fmt(p.validDays,0)} / ${p.days.length}</td><td>${high}</td><td>${range}</td><td>${escape(peakDay?.id || "—")}</td></tr>`;
  }).join("");
  const checks = profiles.map(p => {
    const [name] = l.metrics[p.key];
    const eligible = p.ref?.size || 0;
    return `<tr><td>${name}</td><td>${fmt(p.floor,2)} ${l.differenceUnit(p.key)}</td><td>${fmt(eligible,0)}</td>
      <td>${eligible ? fmt(p.runs?.length || 0,0) : "—"}</td>${weekendCells(p)}</tr>`;
  }).join("");
  const longest = review.runs?.[0];
  const example = longest && REVIEW_KEYS.includes(longest.key)
    ? `<p class="scope notes">${l.longest}　${l.metrics[longest.key][0]} · ${local(longest.start)} – ${local(longest.end)} · ${l.consecutive(fmt(longest.count,0))} · ${l.largest} ${withSign(longest.delta)} ${l.differenceUnit(longest.key)}</p>` : "";
  const dates = a.end - a.start <= 7 * 86400000 ? weekTable(profiles,l)
    : table(l,"dates",rows) + `<p class="fine notes">${l.datesNote}</p>`;
  return `<h2>${l.daily} <small>${l.dailyMedian}</small></h2>
    ${dates}${matchedWeeks(profiles,l,tails)}
    <h2>${l.screen} <small>${l.priorOnly}</small></h2>
    ${table(l,"deviation",checks)}
    <div class="method"><p>${l.historyNote}</p><p>${l.shiftNote}</p>${weekendNote(profiles,l)}</div>
    ${example}`;
}

function entry(issue, i, records, sources, l) {
  const record = records?.[issue.key];
  const ids = idsOf(issue, sources);
  const updated = lastUpdate(record?.updated);
  return `<article class="entry">
    <div class="line"><h3><span class="n">${String(i + 1).padStart(2, "0")}</span>${escape(issue.title)}</h3>
      <span class="tag">${escape(l.status(record?.status))}</span></div>
    ${["meter","shift"].includes(issue.key) ? `<p><b>${escape(issue.short)}</b></p>` : ""}
    <p>${escape(issue.evidence)}</p>${issue.companion ? `<p>${escape(issue.companion)}</p>` : ""}
    <p><b>${l.advice}</b>　${escape(issue.next)}</p>
    ${ids.length ? `<p class="fine">${issue.key==="coverage"?l.affected:issue.key==="shift"?l.inShift:l.included}　${escape(ids.join(l.sep))}</p>` : ""}
    <p class="fine">${escape(issue.caveat)}</p>
    ${record?.note || updated ? `<div class="note"><b>${l.note}</b>${updated ? `　<small>${updated}</small>` : ""}${record?.note ? "<br>" + escape(record.note) : ""}</div>` : ""}
  </article>`;
}

function focus(issues, records, l, tails) {
  const complete = verified(records);
  const pending = issues.filter(item => !complete(item));
  const active = tails.find(t => t.active);
  const current = active && issues.find(issue => issue.key === active.key);
  const item = current || pending.find(issue => ["co2","pm25"].includes(issue.key)) || pending[0];
  if (!item && !tails.length) return `<p class="scope notes">${issues.length ? l.allChecked : l.noChecks}</p>`;
  const earlier = !active && ["co2","pm25"].includes(item?.key);
  const title = current && complete(current) ? l.checkedHigh : earlier ? l.pastAir + " · " + l.metrics[item.key][0]
    : item ? l.priority + " · " + escape(item.title) : l.atEnd;
  const readings = tails.map(t => `<div class="tail">
    <p><strong>${t.label}　${escape(t.level)}</strong> ${escape(t.comparison)}</p>
    <p class="fine">${escape(t.basis)}</p></div>`).join("");
  const action = item ? escape(item.next) : issues.length ? l.allChecked : l.noChecks;
  return `<div class="priority warn"><h2>${title} ${item?.short ? `<small>${escape(item.short)}</small>` : ""}</h2>
    ${readings}<p class="caption">${action}</p>
    ${active ? `<p class="fine">${l.tailNote}</p>` : ""}</div>`;
}

function plot(a, p, key, l) {
  const [title, units] = l.metrics[key];
  const stats = a.stats[key];
  const values = observations(a,key);
  const mid = median(values);
  const facts = [`${l.valid} ${fmt(stats.count,0)} / ${fmt(expected(a),0)}`];
  const missing = expected(a) - stats.count;
  if (missing > 0) facts.push(`${l.missing} ${fmt(missing,0)}`);
  let guide = [], guideLabel = "";
  const binaryLabels = key === "ahu" ? l.states : null;
  if (["co2","pm25"].includes(key)) {
    guide = [p[key]];
    guideLabel = `${l.limit} ${unit(p[key], units)}`;
    const count = highCount(a, key, p[key]);
    facts.push(l.over(fmt(count,0),pct(count / stats.count)), `${l.median} ${unit(mid,units)}`);
  } else if (["temp","rh"].includes(key)) {
    guide = (key === "temp" ? thresholds.temperature : thresholds.humidity).comfort;
    guideLabel = `${l.reference} ${guide.join("–")} ${units}`;
    const count = values.filter(v => v >= guide[0] && v <= guide[1]).length;
    facts.push(`${l.within} ${pct(count / stats.count)}`, `${l.median} ${unit(mid,units)}`);
  } else if (binaryLabels) {
    facts.push(`${l.onShare} ${pct(stats.mean)}`);
  } else {
    guide = [mid];
    guideLabel = `${l.median} ${unit(mid,units)}`;
    facts.push(`${l.minimum} ${unit(stats.min, units)}`, `${l.average} ${unit(stats.mean,units)}`);
  }
  return timePlot({
    rows:a.rows, field:key, start:a.start, end:a.end, interval:a.stepMinutes * 60000,
    // Keep short dates in the same order as stamp() in the checklist and CSV.
    title, units, series:l.series, lang:l.lang, dayFirst:false, guide, guideLabel, binaryLabels, nonnegative:key !== "temp",
    minSpan:key === "co2" ? 50 : key === "rh" ? 5 : 1, caption:facts.join("　·　"),
    windowed:a.sampled || !!a.bridgeStepMinutes,
  });
}

function airEvidence(a,p,keys,sources,l) {
  const body = keys.map(key => {
    const [label] = l.metrics[key];
    const peak = a.rows.find(row => row[key] === a.stats[key].max);
    if (!peak) return "";
    const cells = REVIEW_KEYS.map(k => {
      const value = fmt(peak[k],2);
      return `<td>${k === key ? "<b>" + value + "</b>" : value}</td>`;
    }).join("");
    return `<tr><td>${label}</td><td>${stamp(peak.t)}</td>${cells}</tr>`;
  }).join("");
  const first = a.rows.find(row => Number.isFinite(row.pm25) && row.pm25 > p.pm25);
  const ids = devices(sources,"pm25");
  const caution = first && ids.length === 1
    ? `<p class="fine gap notes">${escape(l.particle(ids[0],local(first.t)))}</p>` : "";
  return `<h2>${l.peaks} <small>${l.ties}</small></h2>
    ${table(l,"events",body)}${caution}<p class="fine notes">${l.peaksNote}</p>`;
}

function method(a,p,l,review) {
  const counts = [a.gaps,a.missing,a.emptyRows || 0,a.duplicates,a.invalidRows,a.invalidCells].map(value => fmt(value,0));
  const pricing = !a.sampled && a.kWh != null ? l.tariff(fmt(p.tariff,3)) : "";
  return `<section class="method"><h2>${l.method}</h2>
    <p>${l.work}${escape(l.schedule)}${l.dot}${pricing}${l.limits(fmt(p.co2),fmt(p.pm25))}</p>
    <p>${l.qualityNote(...counts)}</p><p>${l.integration}</p>${eventMethod(a,review,l)}<p>${l.axesNote}</p></section>`;
}

export function reportHtml(input) {
  const {a,p,records,name,sources,capturedAt,unreportedSockets,period:review} = input;
  const l = reportLocale(input);
  const issues = exportIssues(a,input.issues,p,l);
  const tails = recentAir(input,l);
  const captured = capturedTime(capturedAt);
  const done = issues.filter(verified(records)).length;
  const windowed = a.sampled || !!a.bridgeStepMinutes;
  const sheets = [];
  const add = (title, content, caption) => sheets.push({title,content,caption});
  add(l.title, `
    <div class="summary"><div><small>${windowed ? l.windows : l.timestamps}</small>
      <strong>${fmt(a.rows.length-(a.emptyRows || 0),0)} / ${fmt(expected(a),0)}</strong></div>
      <div><small>${l.coverage}</small><strong>${pct(a.coverage)}</strong></div>
      <div><small>${l.checked}</small><strong>${done} / ${issues.length}</strong></div></div>
    ${focus(issues,records,l,tails)}
    <h2>${l.overview} <small>${l.frame}</small></h2>${statsTable(a,l)}
    ${a.sampled ? scheduleSplit(a,l) + `<p class="scope notes">${l.integration}</p>`
      : energy(a,p,l) + plugBreakdown(a,review,l)}`, l.coverageNote);

  const air = ["co2","pm25"].filter(k => a.stats[k]?.count);
  const thermal = ["temp","rh","watts"].filter(k => a.stats[k]?.count);
  const operating = ["people","ahu"].filter(k => a.stats[k]?.count);
  const legend = `<p class="fine notes">${l.frame}${l.dot}${l.starts}${l.legend}</p>`;
  const graphs = keys => keys.map(key => plot(a,p,key,l)).join("");
  if (air.length) add(l.air, legend + graphs(air) + eventSection(input,air,l,table,5) + airEvidence(a,p,air,sources,l), l.airNote);
  if (thermal.length) {
    const title = thermal.includes("watts") ? thermal.length > 1 ? l.thermalPower : l.power : l.thermal;
    add(title, legend + graphs(thermal) + eventSection(input,thermal,l,table,3), l.thermalNote);
  }
  if (operating.length) add(l.occupancy, legend + graphs(operating), l.occupancyNote);

  const details = sampledReview(a,review,l,tails);
  if (details) add(a.end - a.start <= 7 * 86400000 ? l.weekly : l.monthly, details, l.sampleNote);
  if (issues.length) add(l.follow,
    `<h2>${l.checklist} <small>${l.counts(issues.length-done,done)}</small></h2>` +
      issues.map((issue, i) => entry(issue, i, records, sources,l)).join(""), l.followNote);
  add(l.quality, deviceCoverage(review,l) + sourceList(a,sources,unreportedSockets,l) + method(a,p,l,review), l.archive);

  const header = `<header><span class="brand">${mark}ZB202 <small>${l.twin}</small></span>
    <span class="source"><b>${escape(l.provenance)}</b>${captured ? `<br>${l.snapshot}　${captured} ${l.hkt}` : ""}</span></header>`;
  const subtitle = `<p class="fine">${escape(name)}　/　${period(a)}　/　${l.zone}</p>`;
  const document = sheets.map(({title,content,caption},i) => `<section class="sheet">
    ${header}<h1>${title}</h1>${subtitle}${content}
    <footer><span>${caption}</span><b>${String(i+1).padStart(2,"0")} / ${String(sheets.length).padStart(2,"0")}</b></footer></section>`).join("");
  return `<!doctype html>
<html lang="${l.htmlLang}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(name)} · ${l.title} · ZB202 ${l.twin}</title><style>${reportStyles(a.sampled,l.columns)}</style></head>
<body><main>${document}</main></body></html>`;
}

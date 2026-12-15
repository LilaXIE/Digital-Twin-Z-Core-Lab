// Follow-up work outlives a rolling diagnostics window. Keep a small immutable
// observation with each case, never the sensor stream or the imported file.
import { median } from "./period.js";

const KINDS = ["site", "file", "demo"];
export const caseStates = ["open", "retest", "closed", "dismissed"];
const zone = 8 * 3600000;
const day = 24 * 3600000;
const asDate = n => new Date(n).toISOString().slice(0, 10);
export const hkDate = (ms = Date.now(), days = 0) => asDate(ms + zone + days * day);
export const windowTime = n => new Date(n).toISOString().slice(0, 16).replace("T", " ");
export const loggedTime = n => windowTime(n + zone);
export const latest = c => c.events.at(-1);
export const isOpen = c => ["open", "retest"].includes(latest(c).status);
export const overdue = (c, today = hkDate()) => isOpen(c) && latest(c).due < today;
const safeTime = n => Number.isSafeInteger(n) && Math.abs(n) < 8.63e15;
const validDay = d => typeof d === "string" && /^\d{4}-\d\d-\d\d$/.test(d)
  && Number.isFinite(Date.parse(d)) && asDate(Date.parse(d)) === d;
const text = (v, n) => typeof v === "string" && v.length <= n;
const clip = (v, n) => String(v ?? "").trim().slice(0, n);
const ids = values => [...new Set(values.filter(id => text(id, 64) && id))].sort();
const finite = Number.isFinite;
function scope(ctx, kind) {
  return kind === "file" ? clip(ctx?.name || "CSV", 512) : "ZB202";
}

// The selected metric can outlive its warning. Record the observed value
// even when no issue fires in the follow-up window. No savings inference.
export function observation(ctx, key) {
  const a = ctx?.a;
  if (!a || !safeTime(a.start) || !safeTime(a.end) || a.start >= a.end) return null;
  const issue = ctx.issues?.find(i => i.key === key);
  const p = ctx.p || {};
  const sampled = Boolean(ctx.sampled || a.sampled);
  const run = key === "shift" ? issue?.run : null;
  const column = key === "meter" ? "watts" : run?.key || issue?.metric || key;
  const devices = (ctx.period?.devices || []).filter(d => key === "coverage" || d.key === column);
  const group = run?.ids?.split("|") || (key === "coverage" && devices.length ? devices.map(d => d.id) : ctx.sources?.[column]);
  const sensors = ids(Array.isArray(group) ? group : Object.values(ctx.sources || {}).flat());
  const partial = devices.filter(d => d.count < d.expected)
    .map(d => `${d.id} [${d.key}] ${d.count}/${d.expected}`);
  const particleSamples = column === "pm25" && ctx.particleSource === "AM308-window-samples";
  const frame = {
    start: a.start, end: a.end, sensors, step: a.stepMinutes, column, partial,
    method: sampled ? "samples" : particleSamples ? "particleSamples" : a.bridgeStepMinutes ? "windows" : "points",
    source: clip(ctx.source, 512), detail: sampled && ["watts","ahu"].includes(key) ? "" : clip(issue?.evidence || issue?.short, 1800),
    recorded: safeTime(Date.parse(ctx.capturedAt)) ? Date.parse(ctx.capturedAt) : null,
    measure: null,
  };
  const stat = a.stats?.[column];
  if (run && finite(run.delta)) {
    frame.measure = {type:"shift", value:run.delta, count:run.count, start:run.start, end:run.end};
  } else if (key === "coverage" && devices.length) {
    frame.measure = {type:"deviceCoverage", value:devices.length - partial.length, total:devices.length};
  } else if (["co2", "pm25"].includes(key) && stat?.count && finite(stat.max) && finite(p[key])) {
    const high = a.rows.filter(r => finite(r[key]) && r[key] > p[key]);
    frame.measure = { type: key, value: stat.max, count: stat.count, high: high.length, limit: p[key] };
  } else if (["watts", "meter", "ahu"].includes(key)) {
    const schedule = [p.startHour, p.endHour, p.weekdaysOnly];
    if (sampled && column === "watts") {
      const points = a.rows.filter(r => r.off && finite(r.watts)).map(r => r.watts);
      if (points.length) {
        frame.measure = { type: "samplePower", value: median(points), peak: Math.max(...points),
          count: points.length, schedule };
      }
    } else if (!sampled && column === "watts" && finite(a.offKWh) && a.offPowerHours > 0) {
      frame.measure = { type: "energy", value: a.offKWh, hours: a.offPowerHours, schedule };
    } else if (!sampled && key === "ahu" && finite(a.offAhuHours)) {
      frame.measure = { type: "ahu", value: a.offAhuHours, schedule };
    }
  } else if (key === "data" && finite(a.coverage)) {
    frame.measure = { type: "coverage", value: a.coverage * 100, invalid: a.invalidCells, gaps: a.gaps };
  }
  return frame;
}

export function prepareCase(ctx, kind, key, title) {
  const issue = ctx?.issues?.find(i => i.key === key);
  const base = observation(ctx, key);
  if (!KINDS.includes(kind) || !issue || !base) return null;
  return { kind, scope: scope(ctx, kind), key, title: clip(title || issue.title || key, 256), base, events: [] };
}

function sameTask(left, right) {
  return left.kind === right.kind && left.key === right.key && left.scope === right.scope
    && (left.key !== "shift" || left.base.column === right.base.column);
}

export function matchCase(cases, candidate) {
  const matches = cases.filter(item => sameTask(item, candidate));
  return matches.find(isOpen) || matches.find(item => item.base.start === candidate.base.start
    && item.base.end === candidate.base.end && item.base.method === candidate.base.method);
}

// Do not reuse an overlapping reading as a second observation, even if the
// user opened a different tab, changed a threshold or moved the time range.
function compare(previous, next, kind) {
  if (kind === "file") return "unbound";
  if (!next) return "absent";
  if (next.start < previous.end) return "overlap";
  if (previous.method !== next.method || previous.step !== next.step) return "method";
  if (!previous.sensors.length || !next.sensors.length || JSON.stringify(previous.sensors) !== JSON.stringify(next.sensors)) return "devices";
  if (!previous.measure || !next.measure) return "absent";
  if (previous.column !== next.column) return "method";
  if (previous.measure.type !== "deviceCoverage" && (previous.partial.length || next.partial.length)) return "partial";
  const before = previous.measure, after = next.measure;
  if (before.type !== after.type || before.limit !== after.limit
    || JSON.stringify(before.schedule) !== JSON.stringify(after.schedule)) return "method";
  return "";
}

function lastObservation(item) {
  return item.events.findLast(e => e.observation)?.observation || item.base;
}

export function retest(item, ctx, kind) {
  if (kind !== item.kind || scope(ctx, kind) !== item.scope) return { reason: "scope" };
  const next = observation(ctx, item.key);
  const reason = compare(lastObservation(item), next, kind);
  return reason ? { reason } : { observation: next };
}

function validFrame(v) {
  if (!v || !safeTime(v.start) || !safeTime(v.end) || v.start >= v.end
      || !(v.recorded === null || safeTime(v.recorded)) || !finite(v.step) || v.step <= 0
      || !["samples", "windows", "points", "particleSamples"].includes(v.method)
      || !text(v.column, 96) || !Array.isArray(v.partial) || !v.partial.every(s => text(s, 128))
      || !Array.isArray(v.sensors) || !v.sensors.every(id => text(id, 64))
      || !text(v.source, 512) || !text(v.detail, 1800)) return false;
  const m = v.measure;
  if (m === null) return true;
  if (!m || !finite(m.value)) return false;
  if (m.type === "shift") return safeTime(m.start) && safeTime(m.end) && m.end > m.start
    && Number.isInteger(m.count) && m.count > 0;
  if (m.value < 0) return false;
  if (m.type === "deviceCoverage") return Number.isInteger(m.value) && Number.isInteger(m.total) && m.total >= m.value;
  if (["co2", "pm25"].includes(m.type)) return finite(m.limit) && m.limit > 0
    && Number.isInteger(m.count) && m.count > 0 && Number.isInteger(m.high) && m.high >= 0 && m.high <= m.count;
  if (m.type === "coverage") return m.value <= 100 && Number.isInteger(m.invalid) && Number.isInteger(m.gaps);
  const s = m.schedule;
  if (!Array.isArray(s) || s.length !== 3 || !finite(s[0]) || !finite(s[1]) || typeof s[2] !== "boolean") return false;
  if (m.type === "samplePower") return v.method === "samples" && Number.isInteger(m.count)
    && m.count > 0 && finite(m.peak) && m.peak >= m.value;
  if (v.method === "samples") return false;
  return m.type === "ahu" || (m.type === "energy" && finite(m.hours) && m.hours > 0);
}

function eventError(event) {
  if (!event || !caseStates.includes(event.status) || !safeTime(event.at)) return "bad";
  if (!validDay(event.due)) return "due";
  if (!text(event.owner, 80) || !text(event.action, 1000) || !text(event.note, 1400)) return "length";
  if (["closed", "dismissed"].includes(event.status) && !event.note.trim()) return "evidence";
  if (event.observation && !validFrame(event.observation)) return "bad";
  return "";
}

function validCase(c, kind) {
  if (!c || c.kind !== kind || !text(c.id, 64) || !/^[a-f0-9-]+$/.test(c.id)
    || !text(c.scope, 512) || !text(c.key, 96) || !text(c.title, 256) || !validFrame(c.base)
    || !Array.isArray(c.events) || !c.events.length) return false;
  let previous = c.base, last = -Infinity;
  for (const e of c.events) {
    if (eventError(e) || e.at < last) return false;
    if (e.observation) {
      if (compare(previous, e.observation, kind)) return false;
      previous = e.observation;
    }
    last = e.at;
  }
  return true;
}

// Corrupted or unreadable storage is never treated as an empty writable book.
const storageKey = kind => "zb202:cases:1:" + kind;
export function readCases(kind, storage) {
  if (!KINDS.includes(kind)) return { items: [], error: "scope" };
  let raw;
  try { raw = (storage || globalThis.localStorage).getItem(storageKey(kind)); }
  catch { return { items: [], error: "blocked" }; }
  if (raw == null) return { items: [] };
  try {
    const items = JSON.parse(raw);
    if (Array.isArray(items) && items.every(c => validCase(c, kind))
      && new Set(items.map(c => c.id)).size === items.length) return { items };
  } catch { /* invalid JSON */ }
  return { items: [], error: "corrupt" };
}

export function caseSummary(kind, storage, today = hkDate()) {
  const {items, error} = readCases(kind, storage);
  const counts = { open: items.filter(isOpen).length, overdue: items.filter(c => overdue(c, today)).length, total: items.length };
  return error ? { ...counts, error } : counts;
}

export function saveCase(item, fields, { storage, now = Date.now() } = {}) {
  const {kind} = item;
  const {items, error} = readCases(kind, storage);
  if (error) return {error};
  const prior = items.find(c => c.id === item.id);
  if ((!prior && item.id) || (prior && JSON.stringify(prior) !== JSON.stringify(item))) return {error: "conflict"};
  if (![fields?.owner, fields?.action, fields?.note].every(v => typeof v === "string")) return {error: "bad"};
  const event = { at: now, status: fields.status, owner: fields.owner.trim(), due: fields.due,
    action: fields.action.trim(), note: fields.note.trim(), observation: fields.observation || null };
  const invalid = eventError(event);
  if (invalid) return {error: invalid};
  if (event.observation) {
    const mismatch = compare(lastObservation(item), event.observation, kind);
    if (mismatch) return {error: mismatch};
  }
  if (prior) {
    const before = latest(prior);
    if (now < before.at) return {error: "clock"};
    if (!event.note && !event.observation && ["status","owner","due","action"].every(k => before[k] === event[k])) {
      return {error: "unchanged"};
    }
  }
  if ((!prior && matchCase(items, item))
    || (prior && ["open","retest"].includes(event.status) && items.some(c => c.id !== item.id && sameTask(c, item) && isOpen(c)))) {
    return {error: "duplicate"};
  }
  const next = prior ? { ...prior, events: [...prior.events, event] }
    : { ...item, id: crypto.randomUUID(), events: [event] };
  if (!validCase(next, kind)) return {error: "bad"};
  const updated = prior ? items.map(c => c.id === prior.id ? next : c) : [next, ...items];
  try { (storage || globalThis.localStorage).setItem(storageKey(kind), JSON.stringify(updated)); }
  catch { return {error: "write"}; }
  return {item: next};
}

export function caseCsvCell(value) {
  const text = String(value ?? "").replaceAll("\0", "");
  const unsafe = /^[\s\p{Cc}\p{Cf}]*[=+@-]|^[\t\r\n]/u.test(text.normalize("NFKC"));
  return '"' + (unsafe ? "'" : "") + text.replaceAll('"','""') + '"';
}

export function caseCsv(items, {headers, status, label, describe}) {
  const rows = [headers];
  const cells = v => v ? [windowTime(v.start), windowTime(v.end), v.sensors.join(" / "), v.partial.join(" / "),
    v.source, v.method, v.step, describe(v), v.detail, v.recorded == null ? "" : loggedTime(v.recorded)] : Array(10).fill("");
  for (const item of items) {
    item.events.forEach((e, i) => rows.push([
      item.id, item.kind, item.scope, item.kind === "file" ? "CSV" : "HKT", label(item), i + 1,
      loggedTime(e.at), status(e.status), e.owner, e.due, e.action, e.note, ...cells(item.base), ...cells(e.observation)
    ]));
  }
  return "\ufeff" + rows.map(row => row.map(caseCsvCell).join(",")).join("\r\n") + "\r\n";
}

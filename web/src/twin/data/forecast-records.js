// Keep only the data needed to verify one public room forecast. No site URL,
// raw occupancy, identifiers, device history, meeting or account data is logged.
import { SLOT_MS, TARGETS, onGrid, SEAT_COUNT, SEAT_MAX_AGE, seatClass } from "../../../../scripts/forecast/grid.mjs";
import { checkIssue, FORECAST_TARGETS, HISTORY_MS, measured, releasePoint, seatWindows } from "../../../../scripts/forecast/trust.mjs";
import { LOOKBACK_MS, shadowAt } from "../../../../scripts/forecast/shadow.mjs";
import { policyAt } from "../../../../scripts/forecast/forecast-league.mjs";
import { TRACK_LEADS } from "./forecast-view.js";
export { modelStamp } from "../../../../scripts/forecast/trust.mjs";

const HOUR = 3600000;
export const RETAIN_MS = 28 * 24 * HOUR;
export const READ_BEFORE_MS = LOOKBACK_MS + 3 * HOUR;
export const READ_AHEAD_MS = Math.max(...TRACK_LEADS) * 60000;
const finite = Number.isFinite;

// VS341 sends state transitions and a slow heartbeat. Match the last state at
// the outcome boundary with the strategy service's six-hour age limit. Require
// eight reporting seats for an occupied group, all ten to assert zero occupied.
// Missing or contradictory seats never imply an empty room.
export function seatingAt(snapshots, t) {
  if (!snapshots?.get || !onGrid(t)) return null;
  let known = 0, occupied = false;
  for (let i = 1; i <= SEAT_COUNT; i++) {
    const trend = snapshots.get("VS341-" + String(i).padStart(2, "0"))?.trends?.occupancy;
    if (!Array.isArray(trend)) continue;
    let at = -Infinity, value = null;
    for (const event of trend) {
      if (!Number.isSafeInteger(event?.time) || event.time < t - SEAT_MAX_AGE || event.time > t || event.time < at) continue;
      value = event.time === at && event.value !== value ? null : event.value;
      at = event.time;
    }
    if (value !== 0 && value !== 1) continue;
    known++;
    if (value) occupied = true;
  }
  return seatClass(known, occupied);
}

export function readRelease(message, received, source) {
  if (typeof source !== "string" || !source) return { error: "unsupported" };
  const issue = checkIssue(message, received);
  if (issue.error) return issue;
  const { issued, model } = issue;
  const readings = new Map(), records = [], excluded = new Map();
  for (const target of FORECAST_TARGETS) {
    const entry = message.targets?.[target];
    if (!entry || entry.unit !== TARGETS[target].unit) {
      for (const lead of TRACK_LEADS) excluded.set(target + "/" + lead, "missing");
      continue;
    }
    const history = measured(entry, target, issued);
    readings.set(target, history);
    for (const lead of TRACK_LEADS) {
      const point = releasePoint(entry, target, lead, history, issued, received);
      if (point.error) excluded.set(target + "/" + lead, point.error);
      else records.push({ source, model, ...point });
    }
  }
  return { source, model, issued, received, readings, records, excluded, seating: seatWindows(message, issued) };
}

const id = r => r.target + "/" + r.lead + "/" + r.t;

// Return just new or newly paired rows for an atomic write. First receipt wins
// per source/model/target/horizon/window. A reconnect can supply an outcome but
// never revise the original prediction, candidate, baseline or first measurement.
export function changesFor(packet, previous, snapshots) {
  if (packet.error) return [];
  const same = previous.filter(r => r.source === packet.source && r.model === packet.model);
  const keys = new Set(same.map(id));
  const writes = [];
  const classes = new Map();
  for (const row of same) {
    if (finite(row.actual) || row.t > packet.issued || row.t > packet.received || row.received >= packet.received) continue;
    const actual = packet.readings.get(row.target)?.get(row.t);
    if (!finite(actual)) continue;
    if (!classes.has(row.t)) {
      const local = seatingAt(snapshots, row.t);
      const occupancy = packet.seating?.has(row.t) ? packet.seating.get(row.t) : local;
      classes.set(row.t, local != null && local !== occupancy ? null : occupancy);
    }
    writes.push({ ...row, actual, outcomeIssued: packet.issued, observed: packet.received, occupied: classes.get(row.t) });
  }
  for (const row of packet.records) {
    if (keys.has(id(row))) continue;
    // Fit before exposing the outcomes contained in this very packet.
    const frozen = { ...row, shadow: shadowAt(row, same) };
    writes.push({ ...frozen, ...policyAt(frozen, same), actual: null, observed: null, occupied: null });
  }
  return writes;
}

export function partitionForecasts(rows, now) {
  const out = { paired: [], pending: [], waiting: [], missed: [] };
  for (const row of rows) {
    if (row.t < now - RETAIN_MS || row.received > now) continue;
    if (row.t > now) out.pending.push(row);
    else if (finite(row.actual) && finite(row.observed) && row.observed >= row.t && row.observed <= now) out.paired.push(row);
    else if (now - row.t >= HISTORY_MS + SLOT_MS) out.missed.push(row);
    else out.waiting.push(row);
  }
  return out;
}

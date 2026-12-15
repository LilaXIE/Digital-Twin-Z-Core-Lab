// Causal per-metric screening. All times are the starts of the review
// engine's Hong Kong wall-clock windows, never the instant of a physical
// change. Even adjacent "last" samples do not establish elapsed exposure.
import { thresholds } from "../twin/config/site.js";
import { band, dayType, floors, normalKey, outsideBand, rules } from "./screening.js";

const priority = { level: 0, change: 1, baseline: 2 };

// Keep these boundaries identical to the graph's screenFor(). Power is
// measured, not subject to a made-up universal "too high" threshold.
function limits(key, p) {
  if (key === "temp" || key === "rh") {
    const [low, high] = thresholds[key === "temp" ? "temperature" : "humidity"].comfort;
    return { low, high };
  }
  if ((key === "pm25" || key === "co2") && Number.isFinite(p?.[key])) {
    return { low:null, high:p[key] };
  }
  return { low:null, high:null };
}

function direction(value, basis) {
  if (basis.center != null) {
    const gap = value - basis.center;
    return outsideBand(value, basis.center, basis.radius) ? Math.sign(gap) : 0;
  }
  if (basis.high != null && value > basis.high) return 1;
  if (basis.low != null && value < basis.low) return -1;
  return 0;
}

function boundary(basis, sign) {
  if (basis.center != null) return basis.center + sign * basis.radius;
  return sign > 0 ? basis.high : basis.low;
}

function entry(kind, sample, basis, sign, left, previous) {
  const { key, t, value, ids } = sample;
  return {
    kind, key, sign, ids, start:t, startValue:value,
    left:left === "reference" ? "gap" : left, leftReason:left,
    before:previous?.t ?? null, beforeValue:previous?.value ?? null,
    center:basis.center ?? null, radius:basis.radius ?? null, mad:basis.mad ?? null,
    n:basis.n ?? 0, limit:boundary(basis, sign),
    referenceStart:basis.start ?? null, referenceEnd:basis.end ?? null,
    referenceTimes:basis.times ?? null,
    confirmed:null, confirmedValue:null, last:t, lastValue:value, count:0,
    status:"open", reason:null,
    recovered:null, recoveredValue:null, recoveryConfirmed:null, recoveryConfirmedValue:null,
  };
}

function append(event, {t, value}, basis) {
  event.last = t;
  event.lastValue = value;
  event.count++;
  if (event.count === rules.confirmN) {
    event.confirmed = t;
    event.confirmedValue = value;
  }
  // A same-slot baseline is different at every tick. Its most extreme
  // departure is not necessarily the largest absolute reading.
  const delta = value - (basis.center ?? event.limit);
  if (event.count === 1 || Math.abs(delta) > Math.abs(event.delta)) {
    event.peak = t;
    event.peakValue = value;
    event.delta = delta;
    event.peakCenter = basis.center ?? null;
    event.peakLimit = boundary(basis, event.sign);
    event.peakReferenceTimes = basis.times ?? null;
  }
}

// Each rule has its own episodes. A return to a configured limit cannot
// "recover" an unrelated local shift and losing the reference is not a return.
class Track {
  constructor(kind, events) {
    this.kind = kind;
    this.events = events;
    this.active = null;
    this.basis = null;
    this.returns = [];
  }

  close(reason) {
    if (this.active) {
      this.active.status = reason ? "interrupted" : "recovered";
      this.active.reason = reason;
    }
    this.active = null;
    this.basis = null;
    this.returns.length = 0;
  }

  // Return true on a confirmed excursion's second successive in-band
  // sample. A lone in-band value separates runs but proves no recovery.
  observe(sample, basis, previous, left) {
    const sign = direction(sample.value, basis);
    if (!sign) {
      if (!this.active) return false;
      this.returns.push(sample);
      if (this.returns.length !== rules.recoveryN) return false;
      const event = this.active;
      event.recovered = this.returns[0].t;
      event.recoveredValue = this.returns[0].value;
      event.recoveryConfirmed = sample.t;
      event.recoveryConfirmedValue = sample.value;
      this.close(null);
      return event.confirmed != null;
    }
    if (this.returns.length) this.close("short");
    if (this.active && sign !== this.active.sign) this.close("reversal");
    if (!this.active) {
      this.active = entry(this.kind, sample, basis, sign, left, previous);
      this.basis = basis;
    }
    append(this.active, sample, basis);
    // Preserve every threshold excursion as an observation. Suppress
    // unconfirmed pattern candidates rather than presenting them as shifts.
    if (this.active.count === (this.kind === "level" ? 1 : rules.confirmN)) {
      this.events.push(this.active);
    }
    return false;
  }
}

function localBasis(recent, floor, end) {
  return { ...band(recent.map(r=>r.value), floor, rules.multiplier), start:recent[0].t, end };
}

function summarize(timeline) {
  const {events} = timeline;
  events.sort((a,b) => a.start-b.start || priority[a.kind]-priority[b.kind]);
  const evidenceTime = event => event.recoveryConfirmed ?? event.last;
  for (const event of events) {
    // A trace that starts outside the band is not an observed crossing.
    if (event.kind === "level" && !event.left) timeline.firstCrossing ??= event;
    if (event.kind === "change") timeline.firstChange ??= event;
    if (event.kind === "baseline") timeline.firstBaseline ??= event;
    if (event.confirmed != null && (!timeline.firstSustained ||
        event.confirmed < timeline.firstSustained.confirmed)) timeline.firstSustained = event;
    const last = timeline.latest;
    if (!last || evidenceTime(event) > evidenceTime(last) ||
        (evidenceTime(event) === evidenceTime(last) && priority[event.kind] < priority[last.kind])) {
      timeline.latest = event;
    }
  }
  return timeline;
}

export function eventTimeline(a, key, p, membership, ref, priorTimes) {
  const step = a.stepMinutes * 60000, floor = floors[key];
  const levelBand = limits(key, p);
  const timeline = {
    key, periodStart:a.start, periodEnd:a.end, stepMinutes:a.stepMinutes, sampled:!!a.sampled, ...levelBand, floor, rules,
    events:[], firstCrossing:null, firstChange:null, firstBaseline:null, firstSustained:null, latest:null,
    comparable:0, matched:0, local:0, weekend:{comparable:0, matched:0, local:0},
  };
  if (!floor || !membership || !Number.isSafeInteger(step) || step <= 0) return timeline;
  // analyzeCSV guarantees ordered, unique stamps. Never let malformed input
  // to a direct caller backdate a signal or contaminate its reference.
  if (a.rows.some((row, i) => !Number.isSafeInteger(row.t) || (i && row.t <= a.rows[i-1].t))) return timeline;
  const level = new Track("level", timeline.events);
  const change = new Track("change", timeline.events);
  const baseline = new Track("baseline", timeline.events);
  const recent = [];
  function interrupt(reason) {
    for (const track of [level, change, baseline]) track.close(reason);
    recent.length = 0;
  }
  let previous, left = "window";
  for (const row of a.rows) {
    const t = row.t, ids = membership.get(t)?.[key], value = row[key];
    const missing = !Number.isFinite(value);
    if (missing || !normalKey(key, ids)) {
      left = missing ? "gap" : "devices";
      interrupt(left);
      previous = null;
      continue;
    }
    if (previous) {
      left = previous.gapAfter || previous.t + step !== t ? "gap" : previous.ids !== ids ? "devices" : null;
      if (left) {
        interrupt(left);
        previous = null;
      }
    } else if (left === "window" && a.start < t) left = "gap";
    const sample = {key, t, ids, value, gapAfter:row.gapAfter};
    const weekend = dayType(t) === "weekend";
    timeline.comparable++;
    if (weekend) timeline.weekend.comparable++;
    level.observe(sample, levelBand, previous, left);
    const point = ref.get(t);
    if (point) {
      timeline.matched++;
      if (weekend) timeline.weekend.matched++;
      const basis = { ...point, times:priorTimes.get(t) };
      const noBefore = left || (!ref.has(previous?.t) ? "reference" : null);
      baseline.observe(sample, basis, previous, noBefore);
    } else baseline.close("reference");

    // An independent reference of contiguous observations, also available
    // on weekends. It is frozen at the first candidate, BEFORE confirmation,
    // so a sustained excursion cannot immediately normalize itself away.
    if (recent.length === rules.localN) {
      timeline.local++;
      if (weekend) timeline.weekend.local++;
      let basis = change.basis;
      if (basis) {
        const sign = direction(value, basis);
        if (sign && (change.returns.length || sign !== change.active.sign)) {
          change.close(change.returns.length ? "short" : "reversal");
          basis = null;
        }
      }
      basis ??= localBasis(recent, floor, t);
      const priorSide = direction(previous.value, basis);
      const recovered = change.observe(sample, basis, previous,
        priorSide && priorSide === direction(value, basis) ? "reference" : null);
      // A long excursion can dominate the rolling median and make a
      // normal return look like a *new* shift in the opposite direction.
      // Re-seed only if at least half of the next reference would still
      // be out-of-band. Short excursions retain a usable reference.
      if (recovered) {
        const outside = recent.slice(1).filter(point=>direction(point.value,basis)).length;
        if (2 * outside >= rules.localN) recent.splice(0, recent.length - rules.recoveryN + 1);
      }
    }
    recent.push(sample);
    if (recent.length > rules.localN) recent.shift();
    previous = sample;
  }
  if (previous && (previous.gapAfter || a.end > previous.t + step)) interrupt("gap");
  for (const track of [level, change, baseline]) if (track.returns.length) track.close("short");
  return summarize(timeline);
}

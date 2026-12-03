// Shadow scenarios share the occupancy path and the physical CO₂ transition used by the bridge.
import { impliedOccupancy, stepCo2 } from "../../../../scripts/strategy/co2-model.mjs";

const minute = 60000;
const finite = Number.isFinite;

// Evaluate only the running interval. Infiltration outside AHU hours is not supplied outdoor air.
export function ventilationScenarios(rec, evidence = {}, extraPeople = 0) {
  if (!finite(extraPeople) || extraPeople < 0) return [];
  const a = rec?.assumptions;
  const start = Date.parse(rec?.generatedAt);
  const stop = Date.parse(rec?.ahu?.nextStop);
  const duration = Math.min(60, rec?.horizonMinutes, finite(stop) ? (stop - start) / minute : Infinity);
  if (!a || rec.ahu?.running !== true || !(duration > 0) || !finite(start)) return [];
  const inputs = [
    rec.co2?.current,
    a.volumeM3,
    a.generationLpsPerPerson,
    a.outdoorPpm,
    a.limitPpm,
    a.targetPpm,
    a.maxLps,
    a.existingLps,
    a.minPerPersonLps,
    a.minPerAreaLps,
    a.floorAreaM2,
  ];
  if (!inputs.every((x) => finite(x) && x >= 0) || !a.volumeM3 || !a.maxLps || a.limitPpm <= a.targetPpm)
    return [];
  const occupants = (rec.occupancy?.forecast || []).map((p) => ({ t: Date.parse(p.t), n: finite(p.n) ? p.n + extraPeople : NaN }));
  if (
    !occupants.length ||
    occupants[0].t > start ||
    occupants.at(-1).t < start + duration * minute ||
    !occupants.every((p, i) => finite(p.t) && finite(p.n) && p.n >= 0 && (!i || p.t > occupants[i - 1].t))
  )
    return [];
  const config = { room: { volumeM3: a.volumeM3 }, co2: a };
  const plan = (rec.airflow?.plan || []).map((p) => ({ t: Date.parse(p.t), lps: p.lps }));
  const hasPlan =
    plan.length &&
    plan[0].t === start &&
    plan.every(
      (p, i) =>
        finite(p.t) && finite(p.lps) && p.lps >= 0 && p.lps <= a.maxLps && (!i || plan[i - 1].t < p.t),
    );
  const at = (seq, t) => seq.findLast((p) => p.t <= t);
  function run(method, flow) {
    let ppm = rec.co2.current,
      peak = rec.co2.current,
      volume = 0,
      above = 0,
      first;
    const path = [];
    let q = 0;
    for (let i = 0; i < duration; i++) {
      const dt = Math.min(1, duration - i);
      const t = start + i * minute;
      const n = at(occupants, t).n;
      if (i % 10 === 0) q = flow(t, ppm, n);
      if (!i) first = q;
      path.push({t, ppm, q});
      ppm = stepCo2(ppm, n, q, 60 * dt, config);
      peak = Math.max(peak, ppm);
      volume += q * dt * 0.06;
      if (ppm > a.limitPpm) above += dt;
    }
    path.push({t: start + duration * minute, ppm, q});
    return { method, first, peak, volume, above, duration, path };
  }
  const minimum = (n) => Math.min(a.maxLps, a.minPerAreaLps * a.floorAreaM2 + a.minPerPersonLps * n);
  const fixed = run("fixed", () => a.existingLps);
  const reactive = run("feedback", (_, ppm, n) => {
    const low = minimum(n);
    const fraction = Math.max(0, Math.min(1, (ppm - a.targetPpm) / (a.limitPpm - a.targetPpm)));
    return low + fraction * (a.maxLps - low);
  });
  const rows = [fixed, reactive];
  if (hasPlan) rows.push(run("planned", (t) => at(plan, t).lps));

  // Estimate excess over the same room's fixed-flow forecast. Both estimates describe
  // the same disturbance, so use their maximum rather than adding them together.
  const baseline60 = rec.co2?.at60?.baseline;
  const margin = finite(evidence.upper) && finite(baseline60)
    ? Math.max(0, evidence.upper - baseline60) : 0;
  const loadGap = !rec.occupancy.measured && finite(evidence.load)
    ? Math.max(0, evidence.load - occupants[0].n + extraPeople) : 0;
  let reason;
  const hybrid = run("hybrid", (t, ppm) => {
    const span = Math.min(30, (start + duration * minute - t) / minute);
    const steps = Array.from({ length: Math.ceil(span) }, (_, i) => {
      const elapsed = (t - start) / minute + i;
      const scheduled = at(occupants, t + i * minute).n;
      return { n: scheduled, stress: scheduled + loadGap * Math.max(0, 1 - elapsed / 30),
        dt: Math.min(1, span - i), reserve: margin * Math.min(1, (elapsed + 1) / 60) };
    });
    const feasible = (q) => {
      let nominal = ppm, stress = ppm, recovery = ppm;
      return steps.every(({ n, stress: upperLoad, dt, reserve }) => {
        nominal = stepCo2(nominal, n, q, 60 * dt, config);
        stress = stepCo2(stress, upperLoad, q, 60 * dt, config);
        // When starting above target, require recovery at the maximum achievable
        // rate until the target can be met.
        recovery = stepCo2(recovery, upperLoad, a.maxLps, 60 * dt, config);
        return Math.max(nominal + reserve, stress) <= Math.max(a.targetPpm, recovery + reserve) + 1e-6;
      });
    };
    let lower = Math.max(...steps.map((p) => minimum(p.stress))), upper = a.maxLps;
    if (feasible(lower)) {
      if (t === start) reason = "minimum";
      return lower;
    }
    while (upper - lower > 0.25) {
      const mid = (lower + upper) / 2;
      if (feasible(mid)) upper = mid;
      else lower = mid;
    }
    if (t === start) reason = upper >= a.maxLps - 0.25 ? "capacity" : "concentration";
    return upper;
  });
  rows.push({...hybrid, reason});
  return rows;
}

// Causal challenger: only outcomes already observed at the forecast issue time can supply residuals.
export function residualReview(track, lead, now, forecast, limit = 800) {
  const rows = (track || [])
    .map((p) => ({ ...p, time: Date.parse(p.t) }))
    .filter((p) => finite(p.actual) && finite(p.predicted) && finite(p.time) && p.time <= now)
    .sort((a, b) => a.time - b.time);
  function offset(issue) {
    const errors = rows
      .filter((p) => p.time <= issue && p.time > issue - 1440 * minute)
      .map((p) => p.actual - p.predicted)
      .sort((a, b) => a - b);
    if (errors.length < 8) return null;
    const mid = Math.floor(errors.length / 2);
    return (errors[mid] + errors[Math.floor((errors.length - 1) / 2)]) / 2;
  }
  const score = () => ({ total: 0, misses: 0, falseAlarms: 0, worstUnder: 0 });
  const base = score(),
    adapted = score();
  let n = 0,
    positives = 0;
  for (const row of rows) {
    const delta = offset(row.time - lead * minute);
    if (delta === null) continue;
    n++;
    if (row.actual > limit) positives++;
    for (const [s, y] of [
      [base, row.predicted],
      [adapted, row.predicted + delta],
    ]) {
      s.total += Math.abs(row.actual - y);
      s.worstUnder = Math.max(s.worstUnder, row.actual - y);
      if (row.actual > limit && y <= limit) s.misses++;
      if (row.actual <= limit && y > limit) s.falseAlarms++;
    }
  }
  const delta = offset(now);
  return {
    n,
    positives,
    base,
    adapted,
    adjusted: delta !== null && finite(forecast) ? forecast + delta : null,
  };
}

// Fit one bounded least-squares weight per horizon, using only resolved site observations.
// Exact timestamps keep a gap from pairing a forecast with the wrong persistence reference.
export function adaptiveBlend(track, lead, now, current, prediction, limit) {
  const series = new Map();
  for (const row of track || []) {
    const time = Date.parse(row.t);
    if (finite(time) && time <= now && finite(row.actual) && finite(row.predicted)) series.set(time, row);
  }
  const pairs = [];
  for (const [time, row] of series) {
    const origin = series.get(time - lead * minute);
    if (origin) pairs.push({ time, observed: row.actual, base: origin.actual, ml: row.predicted });
  }
  function fit(issue) {
    let n = 0,
      cross = 0,
      squares = 0;
    for (const p of pairs) {
      if (p.time > issue || p.time <= issue - 1440 * minute) continue;
      const x = p.ml - p.base;
      cross += x * (p.observed - p.base);
      squares += x * x;
      n++;
    }
    return n >= 8 && squares > 0 ? Math.max(0, Math.min(1, cross / squares)) : null;
  }
  const errors = [0, 0, 0],
    misses = [0, 0, 0];
  const residuals = [];
  let n = 0,
    positives = 0;
  for (const p of pairs) {
    const w = fit(p.time - lead * minute);
    if (w === null) continue;
    n++;
    residuals.push({ t: p.time, error: p.observed - (p.base + w * (p.ml - p.base)) });
    if (p.observed > limit) positives++;
    [p.base, p.ml, p.base + w * (p.ml - p.base)].forEach((v, i) => {
      errors[i] += Math.abs(v - p.observed);
      if (p.observed > limit && v <= limit) misses[i]++;
    });
  }
  const recent = residuals.filter((r) => r.t > now - 1440 * minute).map((r) => r.error).sort((a,b) => a-b);
  const upperError = recent.length >= 8 ? Math.max(0, recent[Math.ceil(0.9 * recent.length)-1]) : null;
  const w = fit(now);
  return {
    n,
    positives,
    misses,
    upperError,
    mae: errors.map((sum) => (n ? sum / n : null)),
    w,
    value: w !== null && finite(current) && finite(prediction) ? current + w * (prediction - current) : null,
  };
}

export function comfortReference(previous, vote) {
  const delta = { cold: 1, cool: 0.5, neutral: 0, warm: -0.5, hot: -1 }[vote];
  return finite(delta) ? Math.min(26, Math.max(22, previous + delta)) : previous;
}

// Three overlapping 30-minute mass-balance estimates at ten-minute spacing.
// The range describes sensitivity to assumed airflow, not statistical confidence.
export function occupancySensitivity(history, rec, at) {
  const a = rec?.assumptions;
  if (
    !a ||
    rec.ahu?.running !== true ||
    !(a.volumeM3 > 0 && a.generationLpsPerPerson > 0) ||
    ![a.outdoorPpm, a.existingLps, a.maxLps].every(finite) ||
    a.existingLps < 0 ||
    a.maxLps < a.existingLps ||
    !finite(at)
  )
    return null;
  const observations = new Map((history || []).filter((p) => finite(p.v)).map((p) => [Date.parse(p.t), p.v]));
  const config = { room: { volumeM3: a.volumeM3 }, co2: a };
  const estimates = [];
  for (const q of [0, a.existingLps, a.maxLps]) {
    const values = [];
    for (let i = 0; i < 3; i++) {
      const end = at - i * 10 * minute;
      const c0 = observations.get(end - 30 * minute),
        c1 = observations.get(end);
      if (!finite(c0) || !finite(c1)) return null;
      values.push(Math.max(0, impliedOccupancy(c0, c1, q, 1800, config)));
    }
    estimates.push(values.sort((x, y) => x - y)[1]);
  }
  return { nominal: estimates[1], low: Math.min(...estimates), high: Math.max(...estimates) };
}

// Used by both the homepage and the server-side assistant.
export function linkedScenarios({ fc, rec, valid, stale, demo, fresh, extraPeople = 0 }) {
  const entry = fc?.targets?.co2;
  const observationTime = Date.parse(entry?.now?.t);
  const target = rec?.co2?.limit ?? 800;
  const load =
    !demo && valid && !stale && fresh ? occupancySensitivity(entry?.history, rec, observationTime) : null;
  const linked = !demo && fresh && entry?.quality?.grade === "good" &&
    Math.abs(Date.parse(rec?.generatedAt) - observationTime) <= 25 * 60000;
  const point = entry?.points?.find((p) => p.leadMinutes === 60);
  const fit = linked ? adaptiveBlend(entry.track?.[60], 60, observationTime, entry.now.value, point?.value, target) : null;
  const upper = Number.isFinite(fit?.value) && Number.isFinite(fit?.upperError) ? fit.value + fit.upperError : null;
  return valid && !stale ? ventilationScenarios(rec, {upper, load: linked ? load?.nominal : null}, extraPeople) : [];
}

// Shadow scenarios share the occupancy path and the physical CO₂ transition used by the bridge.
import { stepCo2 } from "../../../../scripts/strategy/co2-model.mjs";

const minute = 60000;
const finite = Number.isFinite;

// Evaluate only the running interval. Infiltration outside AHU hours is not supplied outdoor air.
export function ventilationScenarios(rec) {
  const a = rec?.assumptions;
  const start = Date.parse(rec?.generatedAt);
  const stop = Date.parse(rec?.ahu?.nextStop);
  const duration = Math.min(60, rec?.horizonMinutes, finite(stop) ? (stop - start) / minute : Infinity);
  if (!a || rec.ahu?.running === false || !(duration > 0) || !finite(start)) return [];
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
  const occupants = (rec.occupancy?.forecast || []).map((p) => ({ t: Date.parse(p.t), n: p.n }));
  if (
    !occupants.length ||
    occupants[0].t > start ||
    occupants.at(-1).t < start + duration * minute ||
    !occupants.every(
      (p, i) => finite(p.t) && finite(p.n) && p.n >= 0 && (!i || p.t > occupants[i - 1].t),
    )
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
      peak = -Infinity,
      volume = 0,
      above = 0,
      first;
    let q = 0;
    for (let i = 0; i < duration; i++) {
      const dt = Math.min(1, duration - i);
      const t = start + i * minute;
      const n = at(occupants, t).n;
      if (i % 10 === 0) q = flow(t, ppm, n);
      if (!i) first = q;
      ppm = stepCo2(ppm, n, q, 60 * dt, config);
      peak = Math.max(peak, ppm);
      volume += q * dt * 0.06;
      if (ppm > a.limitPpm) above += dt;
    }
    return { method, first, peak, volume, above, duration };
  }
  const minimum = (n) => Math.min(a.maxLps, a.minPerAreaLps * a.floorAreaM2 + a.minPerPersonLps * n);
  const fixed = run("fixed", () => a.existingLps);
  const reactive = run("feedback", (_, ppm, n) => {
    const low = minimum(n);
    const fraction = Math.max(0, Math.min(1, (ppm - a.targetPpm) / (a.limitPpm - a.targetPpm)));
    return low + fraction * (a.maxLps - low);
  });
  let lo = Math.max(
    ...occupants.filter((p) => p.t < start + duration * minute).map((p) => minimum(p.n)),
  );
  let hi = a.maxLps;
  while (hi - lo > 0.25) {
    const q = (lo + hi) / 2;
    if (run("constant", () => q).peak <= a.targetPpm) hi = q;
    else lo = q;
  }
  const rows = [fixed, reactive, run("constant", () => hi)];
  if (hasPlan) rows.push(run("planned", (t) => at(plan, t).lps));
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

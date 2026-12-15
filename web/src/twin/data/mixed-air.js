// Conditional mixed-air AHU sensitivity. Total supply and supply state stay
// fixed. The unmeasured return state is represented by the common room
// forecast, not by a trial that already assumed dedicated outdoor air.
// See docs/strategy/mixed-air.md for the two coil regimes and the envelope.
import { enthalpy } from "../../../../scripts/strategy/energy.mjs";
import { airInput } from "./policy-climate.js";

const finite = Number.isFinite;
const minute = 60000;
const maxWeatherAge = 90 * minute;
const hasReason = (c, reason) => Array.isArray(c?.reasons) && c.reasons.includes(reason);
const validAir = air => airInput(air?.temperatureC, air?.humidityPct) !== null;
const h = air => enthalpy(air.temperatureC, air.humidityPct);

function conditions(c) {
  if (!c || hasReason(c, "demo") || c.weatherSource === "demo") return null;
  if (hasReason(c, "comfortMissing") || hasReason(c, "energyMissing")) return null;
  if (!validAir(c.weather) || !validAir(c.supply) || !Array.isArray(c.path)) return null;
  if (![c.weatherTime, c.at, c.plantCop, c.airDensity].every(finite) ||
      Math.abs(c.weatherTime - c.at) > maxWeatherAge || c.plantCop <= 0 || c.airDensity <= 0) return null;
  const factor = c.airDensity / (3600 * c.plantCop);
  if (!finite(factor) || factor <= 0) return null;
  return { outdoorH: h(c.weather), supplyH: h(c.supply), factor };
}

function validBand(p) {
  const v = p.margins;
  return Array.isArray(v) && v.length === 4 && v.every(d => finite(d) && d >= 0) &&
    validAir({ temperatureC: p.temp - v[0], humidityPct: p.rh - v[2] }) &&
    validAir({ temperatureC: p.temp + v[1], humidityPct: p.rh + v[3] });
}

// Interpolate the forecasted T and RH before evaluating the nonlinear
// enthalpy. Missing/malformed marginal bands only remove the uncertainty
// result. They must not masquerade as zero-width, high-confidence ranges.
function sample(c, m) {
  const i = Math.floor(m), f = m - i, a = c.path[i], b = c.path[Math.ceil(m)];
  if (!airInput(a?.temp, a?.rh) || !airInput(b?.temp, b?.rh)) return null;
  const mix = (x, y) => x + f * (y - x);
  const temp = mix(a.temp, b.temp), rh = mix(a.rh, b.rh);
  const band = c.hasBand && validBand(a) && validBand(b) ? {
    minT: temp - mix(a.margins[0], b.margins[0]), maxT: temp + mix(a.margins[1], b.margins[1]),
    minH: rh - mix(a.margins[2], b.margins[2]), maxH: rh + mix(a.margins[3], b.margins[3]),
  } : null;
  return { temp, rh, band, h: enthalpy(temp, rh) };
}

// The positive part of a coil load has secant slope in [0,1]. When both
// streams lie on the same side of the supply enthalpy the slope is known.
// Keep the signed difference, including free cooling in mild conditions.
function envelope(state, returnH) {
  const { outdoorH, supplyH, factor } = state;
  const change = (outdoorH - returnH) * factor;
  if (Math.min(outdoorH, returnH) >= supplyH) return { low: change, high: change };
  if (Math.max(outdoorH, returnH) <= supplyH) return { low: 0, high: 0 };
  return { low: Math.min(0, change), high: Math.max(0, change) };
}

function ratesAt(state, mid) {
  const nominal = envelope(state, mid.h);
  if (!finite(nominal.low) || !finite(nominal.high)) return null;
  if (!mid.band) return { nominal, range: null };
  // Enthalpy increases with both T and RH over the accepted domain.
  // The envelope at both extremes encloses every intermediate possibility.
  const b = mid.band;
  const cold = envelope(state, enthalpy(b.minT, b.minH));
  const warm = envelope(state, enthalpy(b.maxT, b.maxH));
  const low = Math.min(cold.low, warm.low, nominal.low);
  const high = Math.max(cold.high, warm.high, nominal.high);
  return { nominal, range: finite(low) && finite(high) ? { low, high } : null };
}

// kWh per m³ of outdoor air replacing the same volume of return air.
// m is the elapsed minute from the forecast cycle. dt is a positive
// integration step in minutes, possibly truncated by AHU shutdown.
export function mixedAirRates(climate, m, dt) {
  if (!finite(m) || !finite(dt) || m < 0 || dt <= 0 || dt > 1 || m + dt > 60) return null;
  const state = conditions(climate);
  const mid = state && sample(climate, m + dt / 2);
  return mid ? ratesAt(state, mid) : null;
}

const direction = (low, high) => low > 0 ? "less" : high < 0 ? "more" :
  low === 0 && high === 0 ? "same" : "uncertain";

function aggregate(steps, key) {
  let low = 0, high = 0;
  for (const step of steps) {
    const rate = step.rates[key];
    if (!rate) return null;
    const a = step.volumeDelta * rate.low, b = step.volumeDelta * rate.high;
    low += Math.min(a, b);
    high += Math.max(a, b);
  }
  return finite(low) && finite(high) ? { low, high, direction: direction(low, high) } : null;
}

function comfortSummary(c, steps, points, hasBand) {
  const validLimits = a => Array.isArray(a) && a.length === 2 && a.every(finite) && a[0] <= a[1];
  if (!validLimits(c.band) || !validLimits(c.hBand)) return null;
  const outside = (minT, maxT, minH, maxH) => minT < c.band[0] - 1e-6 || maxT > c.band[1] + 1e-6 ||
    minH < c.hBand[0] - 1e-6 || maxH > c.hBand[1] + 1e-6;
  let minutes = 0, riskMinutes = hasBand ? 0 : null;
  // Use the same right-endpoint rule as evaluateComfort for comparison.
  for (const { endState: { temp, rh, band }, dt } of steps) {
    if (outside(temp, temp, rh, rh)) minutes += dt;
    if (hasBand && outside(band.minT, band.maxT, band.minH, band.maxH)) riskMinutes += dt;
  }
  const temps = points.map(p => p.temp), humidity = points.map(p => p.rh);
  return { minT: Math.min(...temps), maxT: Math.max(...temps),
    minH: Math.min(...humidity), maxH: Math.max(...humidity), minutes, riskMinutes };
}

function summary(c, steps) {
  const points = [steps[0].startState, ...steps.map(step => step.endState)];
  const hs = [...points.map(p => p.h), ...steps.map(step => step.mid.h)];
  const nominal = aggregate(steps, "nominal");
  const range = points.every(p => p.band) ? aggregate(steps, "range") : null;
  const start = steps[0].start, end = steps.at(-1).end;
  return {
    start, end, minutes: (end - start) / minute,
    volumeDelta: steps.reduce((sum, step) => sum + step.volumeDelta, 0),
    returnH: { min: Math.min(...hs), max: Math.max(...hs) },
    nominal, range, hasBand: !!range, direction: range?.direction ?? "uncertain",
    comfort: comfortSummary(c, steps, points, !!range),
  };
}

function unavailable(reason) {
  return { available: false, reason, hasBand: false, direction: "unavailable", baselineLps: null,
    outdoorH: null, returnH: null, supplyH: null, nominal: null, range: null, comfort: null, intervals: [] };
}

// Positive kWh means less modelled coil electricity than fixed outdoor air.
// The issue-time reference trajectory and flow assumptions are never mutated.
export function mixedAirReview(row, assumptions = {}) {
  const c = row?.climate, path = row?.path;
  if (!c || !Array.isArray(path) || path.length < 2 || path.length > 61) return unavailable("trajectory");
  if (hasReason(c, "demo") || c.weatherSource === "demo") return unavailable("demo");
  if (hasReason(c, "comfortMissing") || !c.path?.length) return unavailable("return");
  const state = conditions(c);
  if (!state) return unavailable("conditions");
  const reviewed = row.projection?.reviewedAt;
  if (reviewed != null && (!finite(reviewed) || reviewed < c.at || c.weatherTime > reviewed ||
      reviewed - c.weatherTime > maxWeatherAge)) return unavailable("time");
  const start = path[0]?.t, duration = (path.at(-1)?.t - start) / minute;
  if (start !== c.at || !finite(duration) || duration <= 0 || duration > 60 ||
      (row.duration != null && (!finite(row.duration) || Math.abs(duration - row.duration) > 1e-6))) return unavailable("time");
  // Every comparison row carries unrounded volume and fixed minus policy
  // volume, including policies without a search object.
  const inferred = finite(row.volume) && finite(row.flowDelta) ? (row.volume + row.flowDelta) / (0.06 * duration) : null;
  const q0 = assumptions?.existingLps ?? row.search?.previous ?? (row.method === "fixed" ? row.first : inferred);
  if (!finite(q0) || q0 < 0 || (inferred !== null && Math.abs(q0 - inferred) > 1e-6)) return unavailable("flow");
  const steps = [];
  for (let i = 0; i < path.length - 1; i++) {
    const t = path[i]?.t, end = path[i + 1]?.t, q = path[i]?.q;
    const dt = (end - t) / minute;
    if (t !== start + i * minute || !finite(end) || dt <= 0 || dt > 1) return unavailable("time");
    if (!finite(q) || q < 0) return unavailable("flow");
    const startState = i ? steps[i - 1].endState : sample(c, i);
    const endState = sample(c, i + dt), mid = sample(c, i + dt / 2);
    if (!startState || !endState || !mid) return unavailable("return");
    const rates = ratesAt(state, mid);
    if (!rates) return unavailable("conditions");
    const volumeDelta = Math.abs(q0 - q) < 1e-10 ? 0 : (q0 - q) * 0.06 * dt;
    steps.push({ start: t, end, dt, volumeDelta, rates, startState, endState, mid });
  }
  const result = summary(c, steps);
  if (!result.nominal || !finite(result.volumeDelta)) return unavailable("conditions");
  const intervals = [];
  for (let i = 0; i < steps.length; i += 10) intervals.push(summary(c, steps.slice(i, i + 10)));
  return { available: true, reason: null, baselineLps: q0, outdoorH: state.outdoorH,
    supplyH: state.supplyH, ...result, intervals };
}

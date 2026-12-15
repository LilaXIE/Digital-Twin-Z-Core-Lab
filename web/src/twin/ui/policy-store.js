// The home card and the AI workspace use one projection. The much larger
// paper catalogue, archive and dashboard UI load only on an explicit visit.
import { data } from "../data/store.js";
import { recommendationState,roomMetric,policyOccupancy } from "../data/derived.js";
import { SITE } from "../config/site.js";
import { airInput,selectAlignedForecast } from "../data/policy-climate.js";
import { comfortReference,linkedScenarios } from "../data/method-comparison.js";
import { defaultTrial,normalizeTrial } from "./policy-lab.js";

const references = new Map();
const hkDate = (time) => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
export function currentReference(time) {
  const ref = references.get(data().kind);
  return ref?.day === hkDate(time) ? ref.value : 24;
}
export let trial = defaultTrial;

export const policies = {fixed:"fixed",feedback:"feedback",planned:"plannedName",hybrid:"hybrid"};
export let activePolicy="hybrid";
export const selectedVentilationMethod = () => activePolicy;
export function setPolicy(method) {
  if(Object.hasOwn(policies,method))activePolicy=method;
}
export function setTrial(next) {
  trial=normalizeTrial(next);
}
export function saveReference(time,value) {
  references.set(data().kind,{day:hkDate(time),value:comfortReference(currentReference(time),value)});
}
const projections = [];
function valueOf(key) {
  const m = roomMetric(key);
  return m.stale || m.replay || !Number.isFinite(m.value) ? null : m.value;
}
export function policyProjection(options = defaultTrial) {
  const { extraPeople, arrival, system=SITE.ventilationSystem, ...supply } = normalizeTrial(options);
  const { forecast, priorForecast, outdoor, kind } = data();
  const { rec, valid, stale } = recommendationState();
  const demo = kind === "demo";
  const now = Date.now();
  const reference = currentReference(now);
  const fc = selectAlignedForecast(forecast,priorForecast,rec,now);
  const fcTime = Date.parse(fc?.generatedAt);
  const entry = fc?.targets?.co2;
  const target = rec?.co2?.limit ?? 800;
  const observationTime = Date.parse(entry?.now?.t);
  const fresh = [observationTime, fcTime].every(t => t <= now + 60000 && t >= now - SITE.aiStaleAfterMs);
  const pm = valueOf("pm25");
  const occupancy = policyOccupancy(now);
  const chamber = airInput(valueOf("temperature"),valueOf("humidity"));
  const key = [fc, forecast, rec, valid, stale, demo, fresh, extraPeople, arrival, system, reference, supply.temperatureC,
    supply.humidityPct, outdoor, pm, occupancy?.at, occupancy?.count, occupancy?.seats, chamber?.temperatureC, chamber?.humidityPct, Math.floor(now / 60000),
    Math.ceil((now-Date.parse(rec?.generatedAt))/60000), now>=Date.parse(rec?.ahu?.nextStop),
    ...["co2","pm25","temperature","humidity"].map(m=>now-Date.parse(fc?.targets?.[m]?.now?.t)>SITE.staleAfterMs)];
  const cached = projections.find(p => key.every((v,i)=>p.key[i] === v));
  if (cached) return cached.value;
  const scenarios = linkedScenarios({ fc, rec, valid, stale, demo, fresh, extraPeople, arrival, system, outdoor, reference, supply, pm, chamber, occupancy, now });
  const value = {rec, valid, demo, entry, target, observationTime, fresh, scenarios, syncing:fc !== forecast};
  projections.unshift({key, value});
  projections.length = Math.min(4, projections.length);
  return value;
}

export function homeProjection() {
  return policyProjection().scenarios.find(row => row.method === "hybrid");
}

export function selectHomePolicy(options = defaultTrial, method = "hybrid") {
  activePolicy = Object.hasOwn(policies,method) ? method : "hybrid";
  trial = normalizeTrial(options);
  for (const option of document.querySelectorAll(".tw-policy-options [data-policy]")) {
    option.setAttribute("aria-pressed", String(option.dataset.policy === activePolicy));
  }
}

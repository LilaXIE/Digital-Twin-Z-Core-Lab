// Shared by the per-device diagnostic query and the room grid. Keep this
// module free of bridge startup, credentials and client state.
import { validSample } from "../web/src/shared/history-grid.js";
import { correctCo2Samples } from "./co2-quality.mjs";

const knownFields = {
  temperaturec: ["temperature", "°C"], temperature: ["temperature", "°C"], temp: ["temperature", "°C"],
  relativehumiditypct: ["humidity", "%"], humidity: ["humidity", "%"], relativehumidity: ["humidity", "%"], rh: ["humidity", "%"],
  co2ppm: ["co2", "ppm"], co2: ["co2", "ppm"], co2concentration: ["co2", "ppm"],
  batterypct: ["battery", "%"], lightlevel: ["light", "lx"], pir: ["pir", ""],
  pm25ugm3: ["pm25", "µg/m³"], pm10ugm3: ["pm10", "µg/m³"], pressurehpa: ["pressure", "hPa"],
  tvocindex: ["tvoc", "index"], occupancy: ["occupancy", ""], magnetstatus: ["magnetStatus", ""],
  tamperstatus: ["tamperStatus", ""], noiselaeqdb: ["noiseLaeq", "dB(A)"], noiselaidb: ["noiseLai", "dB(A)"],
  noiselaimaxdb: ["noiseLaiMax", "dB(A)"], leakagestatus: ["leakageStatus", ""],
  activepower: ["activePower", "W"], current: ["current", "mA"], powerconsumption: ["powerConsumption", "Wh"],
  powerfactor: ["powerFactor", "%"], socketstatus: ["socketStatus", ""], voltage: ["voltage", "V"],
  windspeed: ["windSpeed", "m/s"], windspeedms: ["windSpeed", "m/s"], windspeedmps: ["windSpeed", "m/s"],
  winddirection: ["windDirection", "°"], winddirectiondeg: ["windDirection", "°"], winddir: ["windDirection", "°"],
  winddirction: ["windDirection", "°"],
  rainfall: ["rainfall", "mm"], rainfallmm: ["rainfall", "mm"], precipitation: ["rainfall", "mm"],
  weathercode: ["weatherCode", ""], conditioncode: ["weatherCode", ""],
};

export function normalizeField(field) {
  const rawField = String(field || "").trim();
  const compact = rawField.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (Object.hasOwn(knownFields,compact)) {
    const [key, unit] = knownFields[compact];
    return {key, unit, sourceField:rawField};
  }
  const key = rawField.toLowerCase().replace(/[^a-z0-9]+(.)/g, (_, letter) => letter.toUpperCase()).replace(/[^a-zA-Z0-9]/g, "");
  return key ? { key, unit: "", sourceField: rawField } : null;
}

// The Flux prefilter must be a superset of normalization. A field such
// as pm_2_5_ug_m3 or CO_2_ppm may change spelling partway through a range.
// All prefixes below are fixed strings. The exact device/metric allowlist
// is enforced after normalization.
const separator = "[^a-z0-9]*";
const prefixes = ["co2","temp","relative","humidity","rh","pm2","active"];
export const fieldPrefix = "^" + separator + "(" + prefixes.map(s=>[...s].join(separator)).join("|") + ")";

const diagnosticKeys = new Set(["co2","temperature","humidity","pm25","activePower"]);
export function historyValue(key, raw) {
  // Preserve the ordinary sensor chart's handling of switch/status fields.
  if (!diagnosticKeys.has(key)) {
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
  }
  // Retain invalid points as explicit gaps, including conflicts with an
  // otherwise valid duplicate. Number(null), false and "" must not yield 0.
  const value = typeof raw === "string" && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim())
    ? Number(raw) : raw;
  return validSample(key,value) ? value : null;
}

const reading = point => Array.isArray(point) ? point[1] : point.value;
export function calibratedHistory(id, points, config) {
  const corrected = correctCo2Samples(id,points,config);
  return corrected.map((point,i) => {
    // A negative offset must never turn a raw zero into a positive reading.
    if (validSample("co2",reading(points[i])) && validSample("co2",reading(point))) return point;
    return Array.isArray(point) ? [point[0],null] : {...point,value:null};
  });
}

export function sensorTrends(rows, id, config) {
  const trends = {};
  for (const row of rows) {
    const field = normalizeField(row._field);
    const time = Date.parse(row._time);
    if (!field || !Number.isFinite(time)) continue;
    const value = historyValue(field.key,row._value);
    if (value === undefined) continue;
    (trends[field.key] ||= []).push({time,value});
  }
  if (trends.co2) trends.co2 = calibratedHistory(id,trends.co2,config);
  return trends;
}

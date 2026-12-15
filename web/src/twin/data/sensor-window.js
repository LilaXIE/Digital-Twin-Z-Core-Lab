// Keep the bounded per-device reply separate from the live telemetry buffer.
export const validValue = (key, value) => Number.isFinite(value)
  && (key !== "co2" || value > 0)
  && (!["pm25", "pm10"].includes(key) || value >= 0)
  && (key !== "humidity" || (value >= 0 && value <= 100));

export function sensorWindow(source, key, start, end) {
  const values = new Map();
  const rows = source?.[key];
  if (!Array.isArray(rows)) return [];
  for (const point of rows) {
    const t = point?.time, v = point?.value;
    if (!Number.isFinite(t) || t < start || t > end || !validValue(key,v)) continue;
    // Conflicting readings for the same time do not count as a matched pair.
    values.set(t,values.has(t) && values.get(t)!==v ? null : v);
  }
  return Array.from(values, ([t,v])=>({t,v})).sort((a,b)=>a.t-b.t);
}

export function particlePairs(trends, start, end) {
  const coarse = new Map(sensorWindow(trends,"pm10",start,end).map(p=>[p.t,p.v]));
  let pairs=0, equal=0, last=null;
  for (const {t,v} of sensorWindow(trends,"pm25",start,end)) {
    const pm10=coarse.get(t);
    if(!Number.isFinite(pm10) || !Number.isFinite(v))continue;
    ++pairs;
    if (pm10===v) ++equal;
    last={t,pm25:v,pm10};
  }
  return {pairs,equal,last};
}

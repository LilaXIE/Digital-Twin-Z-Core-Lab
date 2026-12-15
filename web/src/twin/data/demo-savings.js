import { addSavings, intervalSavings } from "../../../../scripts/strategy/energy.mjs";

const HOUR = 3600000;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();

// The demo dashboard, AI charts and CSV all use these same modelled
// intervals. Include elapsed time only, with calendar boundaries in HK.
export function demoSavings(now, peopleAt) {
  const today = Math.floor((now + 8 * HOUR) / DAY) * DAY - 8 * HOUR;
  const monday = today - (new Date(today + 8 * HOUR).getUTCDay() + 6) % 7 * DAY;
  const from = today - 6 * DAY;
  const cop = 4.5;
  let day = { airM3: 0, coolingKwh: 0, electricKwh: 0 };
  let week = day;
  const hours = [];
  for (let t = from; t < now; t += HOUR) {
    const local = new Date(t + 8 * HOUR);
    if ([0, 6].includes(local.getUTCDay()) || local.getUTCHours() < 8 || local.getUTCHours() >= 18) continue;
    const base = {
      baselineLps: 90, seconds: Math.min(now - t, HOUR) / 1000,
      outdoor: { temperatureC: 27, humidityPct: 78 }, indoor: { temperatureC: 24, humidityPct: 60 },
      config: { energy: { airDensityKgM3: 1.2, plantCop: cop } },
    };
    const delta = intervalSavings({ ...base, recommendedLps: Math.max(26, peopleAt(t) * 7 + 14) });
    const baselineKwh = intervalSavings({ ...base, recommendedLps: 0 }).electricKwh;
    hours.push({ t: iso(t), baselineKwh, recommendedKwh: baselineKwh - delta.electricKwh });
    if (t >= today) day = addSavings(day, delta);
    if (t >= monday) week = addSavings(week, delta);
  }
  const energy = {
    outdoorSource: "demo", plantCop: cop, weekStart: iso(monday),
    savedTodayM3: day.airM3, savedTodayKwhCooling: day.coolingKwh, savedTodayKwhElectric: day.electricKwh,
    savedWeekM3: week.airM3, savedWeekKwhCooling: week.coolingKwh, savedWeekKwhElectric: week.electricKwh,
  };
  const baselineKwh = hours.reduce((s, h) => s + h.baselineKwh, 0);
  const recommendedKwh = hours.reduce((s, h) => s + h.recommendedKwh, 0);
  const savedKwh = baselineKwh - recommendedKwh;
  const savings = {
    from: iso(from), to: iso(now), hours, days: [],
    totals: {
      baselineKwh, recommendedKwh, savedKwh,
      savedSharePct: baselineKwh > 0 ? Math.round(savedKwh / baselineKwh * 1000) / 10 : null,
      savedKwhLow: savedKwh * .75 * cop / (cop + 1),
      savedKwhHigh: savedKwh * 1.25 * cop / (cop - 1),
    },
    assumptions: { plantCop: cop, baselineDamperPct: 30, airflowShare: .25, copDelta: 1 },
  };
  return { energy, savings };
}

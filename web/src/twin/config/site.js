import thresholds from "./thresholds.json" with { type: "json" };

export { thresholds };

export const SITE = Object.freeze({
  // PolyU, Hung Hom.
  latitude: 22.304,
  longitude: 114.18,
  timeZone: "Asia/Hong_Kong",
  // ZB202 AHU-LG1-10, documented in docs/strategy/ai-recommendation-strategy.md.
  // No measured OA flow or proof of valve position. This selects a shadow model.
  ventilationSystem: "mixed",
  // The door faces south, so IFC +Y is true north. Change here if the model is re-oriented.
  trueNorthDeg: 0,
  // Working hours for the room-state sentence (Hong Kong time).
  workDays: [1, 2, 3, 4, 5],
  workStart: "09:00",
  workEnd: "19:00",
  staleAfterMs: 15 * 60 * 1000,
  solarStaleAfterMs: 30 * 60 * 1000,
  aiStaleAfterMs: 25 * 60 * 1000,
  kioskIdleMs: 3 * 60 * 1000,
  kioskThemeMs: 20 * 1000,
  // Grid carbon intensity for "kg CO₂e saved": CLP Power, 2024 (kg CO₂e per kWh).
  carbonKgPerKwh: 0.38,
  // Room representative values are the median of these five sensors (as the strategy service does).
  envSensors: ["AM103-05", "AM103-06", "AM103-07", "AM103-08", "AM308-01"],
  // Energy schedule (Energy theme), Hong Kong time. The AHU hours here are only used until the
  // strategy service sends its own; lighting and socket power follow these hours.
  energySchedule: Object.freeze({
    ahu: { weekday: [["08:00", "18:00"]], weekend: [] },
    lighting: { weekday: [["08:30", "19:30"]], weekend: [] },
    sockets: { weekday: [["08:00", "20:00"]], weekend: [] },
  }),
});

const minutesOf = (text) => {
  const [hours, minutes] = text.split(":").map(Number);
  return hours * 60 + minutes;
};

export function hongKongParts(timeMs = Date.now()) {
  const local = new Date(timeMs + 8 * 3600000);
  return { day: local.getUTCDay(), minutes: local.getUTCHours() * 60 + local.getUTCMinutes(), hours: local.getUTCHours() + local.getUTCMinutes() / 60 };
}

export function isWorkingTime(timeMs = Date.now()) {
  const { day, minutes } = hongKongParts(timeMs);
  return SITE.workDays.includes(day) && minutes >= minutesOf(SITE.workStart) && minutes < minutesOf(SITE.workEnd);
}

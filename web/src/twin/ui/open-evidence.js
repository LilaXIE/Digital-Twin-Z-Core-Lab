import { select, setView, settings, ui } from "../state.js";
import { deviceById } from "../data/devices.js";
import { data } from "../data/store.js";

if (import.meta.env?.MODE) void import("../styles/open-evidence.css");

const aliases = new Map([["temp", "temperature"], ["rh", "humidity"], ["watts", "activePower"], ["noise", "noiseLaeq"]]);

// One route into the existing read-only sensor inspection. Leaving the full
// AI view clears selections, so select afterwards. Diagnostics keeps its
// current window and scroll position behind the sheet.
export function openEvidence(id = "AM308-01", metric = "pm25") {
  if (settings.demo || data().kind !== "live" || typeof id !== "string") return false;
  const device = deviceById(id.trim().toUpperCase().replaceAll("_", "-"));
  if (!device) return false;
  const key = aliases.get(metric) || metric;
  const particle = device.model === "AM308" && (key === "pm25" || key === "pm10");
  if (!particle && !device.metrics.some(m => m.key === key)) return false;
  if (ui.view === "ai") setView("home");
  select({ kind: "sensor", id: device.id, metric: key, evidence: true });
  return true;
}

// Loaded after the first paint. Only packets observed on the live bridge can enter
// the local forecast log. Demo, history replays and strategy simulations never do.
import { bridgeUrl } from "../../shared/bridge-url.js";
import { emit, on, settings } from "../state.js";
import { live } from "./store.js";
import { demoForecast, FORECAST_TARGETS } from "../../../../scripts/forecast/trust.mjs";
import { TRACK_LEADS } from "./forecast-view.js";
import { modelStamp, readRelease } from "./forecast-records.js";
import { persistentStorage, createSessionLog, sourceHash } from "./forecast-ledger.js";

let tail = Promise.resolve();
let storage, source, latest, selected;
let persistent = false;

function useMemory() {
  storage = createSessionLog();
  source ||= "this-page";
  persistent = false;
}

async function connectStorage() {
  try {
    source = await sourceHash(bridgeUrl(), window.crypto?.subtle);
    if (source && window.indexedDB && window.IDBKeyRange) {
      storage = persistentStorage(window.indexedDB, window.IDBKeyRange);
      persistent = true;
      return;
    }
  } catch { /* Browser policy or insecure context. */ }
  useMemory();
}

async function record(message, receivedAt) {
  if (!storage) await connectStorage();
  const packet = readRelease(message, receivedAt, source);
  if (!packet.error) {
    try { await storage.update(packet, live.snapshots); }
    catch {
      useMemory();
      storage.update(packet, live.snapshots);
    }
  }
  // An older idle callback may run after a recent reconnect. Preserve its
  // evidence without replacing the selected live packet on screen.
  if (live.forecast && live.forecast !== message) return;
  latest = { message, error: packet.error, excluded: packet.excluded };
  selected = null;
  emit("forecast-audit");
}

export function captureForecast(message, receivedAt = Date.now()) {
  if (settings.demo || message?.type !== "forecast" || demoForecast(message) || live.kind !== "live") return;
  tail = tail.then(() => record(message, receivedAt)).catch(() => {
    if (live.forecast && live.forecast !== message) return;
    latest = { message, error: "unsupported" };
    selected = null;
    emit("forecast-audit");
  });
  return tail;
}

// Read at most the selected metric and horizon, only after the AI screen opens.
// A late read from another selection or model can never replace the current view.
export function forecastLog(message, target, lead) {
  if (settings.demo || demoForecast(message)) return { status: "demo" };
  const model = modelStamp(message);
  if (!model) return { status: "unsupported" };
  if (message !== latest?.message) return { status: "registering" };
  if (selected?.target === target && selected.lead === lead) return selected;
  const item = { target, lead, model, status: "loading", persistent,
    excluded: latest.error || latest.excluded?.get(target + "/" + lead) };
  selected = item;
  const query = { source, model, target, lead, now: Date.now() };
  Promise.resolve().then(() => storage.read(query)).then(rows => {
    item.rows = rows;
    item.status = "ready";
  }).catch(() => {
    item.status = "unavailable";
  }).finally(() => {
    if (selected === item) emit("forecast-audit");
  });
  return item;
}

// The assistant can ask just after the forecast arrives, before its deferred
// storage task has even started. Wait for the bridge's original receipt. Never
// register an extra receipt with the later query time or disturb the open card.
async function awaitReceipt(message) {
  await tail;
  if (message === latest?.message || message !== live.forecast || settings.demo) return;
  await new Promise(resolve => {
    function done() {
      clearTimeout(timeout);
      stop();
      resolve();
    }
    const stop = on("forecast-audit", () => {
      if (message === latest?.message || message !== live.forecast || settings.demo) done();
    });
    const timeout = setTimeout(done, 5000); // bridge idle deadline is 4.5 seconds
  });
  await tail;
}

export async function readForAnswer(message, target, lead) {
  const unavailable = status => ({ status, rows: [], model: null, persistent: false });
  const blocked = () => settings.demo || live.kind !== "live" || demoForecast(message);
  if (blocked()) return unavailable("demo");
  const model = modelStamp(message);
  if (!model || message?.type !== "forecast" || !FORECAST_TARGETS.includes(target) ||
      !TRACK_LEADS.includes(lead)) return unavailable("unsupported");
  if (message !== live.forecast) return unavailable("registering");
  try {
    await awaitReceipt(message);
    if (blocked()) return unavailable("demo");
    if (message !== live.forecast || message !== latest?.message) return unavailable("registering");
    const log = storage, channel = source;
    if (!log || !channel) return unavailable("unavailable");
    const rows = await log.read({ source: channel, model, target, lead, now: Date.now() });
    if (blocked()) return unavailable("demo");
    if (message !== live.forecast || message !== latest?.message ||
        log !== storage || channel !== source) return unavailable("registering");
    return {
      status: "ready", model, persistent, excluded: latest.error || latest.excluded?.get(target + "/" + lead),
      // Detach the in-memory fallback too, and never pass the source digest on.
      rows: rows.map(({ source, shadow, ...row }) => ({ ...row, shadow: shadow && { ...shadow } })),
    };
  } catch { return unavailable("unavailable"); }
}

// WebSocket connection to the data bridge (scripts/influxdb-bridge.mjs, port 8787).
// Negotiate optional room batches per connection. Older bridges still return device histories.
import { takeBridge } from "./handshake.js";
import { bridgeUrl } from "../../shared/bridge-url.js";
import { roomStep, particleHours, withParticles } from "../../shared/room-particles.js";
import { forgetBridgeKey, memberToken, promptForKey, setMemberToken } from "../../shared/bridge-key.js";
import { live } from "./store.js";
import { deviceById, ingestTelemetry, registry, snapshotFor } from "./devices.js";
import { emit } from "../state.js";
import { t } from "../i18n.js";

const SOCKET_CONTROL_TIMEOUT_MS = 60000;
const MAX_SEEN = 5000;
const seen = new Set();
let socket = null;
let retryAttempt = 0;
let retryTimer = null;
let closing = false;
const pendingReplies = new Map();
// The public bridge permits one sensor-history query per connection. A range
// must never replace the device sheet's selection, trend data or loading state.
let diagnosticQuery = null;
let batchVersion = 0;
let roomQuery = null;

// The bridge rounds stop UP, so a returned mean may still describe a partial
// window. Freeze eligibility at request time, not redraw time or reply time.
function closedHistory(reply, requestedAt) {
  if (reply.error) return reply;
  const { start, stop, stepMinutes } = reply;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(stop) || stop <= start ||
      !Number.isInteger(stepMinutes) || stepMinutes < 1 || stepMinutes > 60 ||
      (reply.completedThrough != null && !Number.isSafeInteger(reply.completedThrough))) {
    return { error: "invalid room history" };
  }
  const step = stepMinutes * 60000;
  const cutoff = Math.min(stop, requestedAt, reply.completedThrough ?? stop);
  const completedThrough = Math.floor(cutoff / step) * step;
  const series = points => Array.isArray(points) ? points.filter(pair =>
    Array.isArray(pair) && Number.isSafeInteger(pair[0]) && pair[0] % step === 0 &&
    pair[0] - step >= start && pair[0] <= completedThrough) : [];
  const fields = group => Object.fromEntries(Object.entries(group || {}).map(([key, points]) => [key, series(points)]));
  const sensors = Object.fromEntries(Object.entries(reply.sensors || {}).map(([id, group]) => [id, fields(group)]));
  const events = Array.isArray(reply.events) ? reply.events.filter(e =>
    Number.isSafeInteger(e?.t) && e.t >= start && e.t <= completedThrough) : [];
  return { ...reply, completedThrough, sensors, sockets: fields(reply.sockets), solar: series(reply.solar), events };
}

function finishDiagnostic(reply) {
  if (!diagnosticQuery || diagnosticQuery.id !== reply.requestId) return;
  const pending = diagnosticQuery;
  diagnosticQuery = null;
  window.clearTimeout(pending.timer);
  pending.resolve(reply);
}

const isOpen = () => socket && socket.readyState === WebSocket.OPEN;
const requestId = (type) => `${type}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

function send(message) {
  if (!isOpen()) return false;
  socket.send(JSON.stringify(message));
  return true;
}

// AI assistant: one listener per question; the bridge streams its answer as assistant-event messages.
const assistantListeners = new Map();

function settleReply(message) {
  const pending = pendingReplies.get(message.requestId);
  if (!pending) return;
  pendingReplies.delete(message.requestId);
  window.clearTimeout(pending.timer);
  pending.resolve(message);
}

function awaitReply(id, timeoutMs, fallback) {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => { pendingReplies.delete(id); resolve(fallback); }, timeoutMs);
    pendingReplies.set(id, { resolve, timer });
  });
}

function controlMessage(deviceId, phase, key, vars = {}, level = "pending") {
  live.controlMessage = { deviceId, phase, key, vars: { id: deviceId, ...vars }, level, at: Date.now() };
  emit("data", { kind: "control-phase", deviceId });
}

function handle(message) {
  switch (message.type) {
    case "telemetry": {
      const key = `${message.deviceId || message.devEui}:${message.receivedAt}:${JSON.stringify(message.values)}`;
      if (seen.has(key)) return;
      seen.add(key);
      if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value);
      const result = ingestTelemetry(live, message);
      if (!result) return;
      confirmSocketControl(result);
      emit("data", { kind: "telemetry", deviceId: result.device.id, changed: result.changed, sampleTime: result.sampleTime });
      return;
    }
    case "assistant-event": {
      const listener = assistantListeners.get(message.requestId);
      if (!listener) return;
      if (message.event?.kind === "done" || message.event?.kind === "error") assistantListeners.delete(message.requestId);
      listener(message.event || {});
      return;
    }
    case "bridge-status":
      batchVersion = message.features?.diagnosticGrid===1 ? 1 : 0;
      live.assistantTools = message.features?.assistantTools===1;
      live.assistantReady = Boolean(message.features?.assistant); // set by a bridge that has a model connected
      live.connection = { ...live.connection, known: true, connected: Boolean(message.connected), retryAt: null,
        diagnostic: message.error ? `Query failed (${message.error.code || message.error.name}): ${message.error.message}. Last success: ${message.lastSuccessAt || "none"}` : "" };
      emit("data", { kind: "connection" });
      return;
    case "control-status":
      if (message.monitor && message.readOnly) live.localReadOnly = true;
      live.control = { connected: Boolean(message.connected), readOnly: Boolean(message.readOnly ?? live.control.readOnly), writeProtected: Boolean(message.writeProtected ?? live.control.writeProtected) };
      emit("data", { kind: "control" });
      return;
    case "outdoor-weather": live.outdoor = message; emit("data", { kind: "outdoor" }); return;
    case "solar-radiation": live.radiation = message; emit("data", { kind: "radiation" }); return;
    case "reading-stats": live.readingStats = message; emit("data", { kind: "stats" }); return;
    case "sensor-calibration": live.calibration = message.co2 || null; emit("data", { kind: "calibration" }); return;
    case "sensor-health": live.sensorHealth = message; emit("data", { kind: "sensor-health" }); return;
    case "recommendation":
      live.recommendation = message;
      live.recommendationAt = Date.now();
      if (Array.isArray(message.calendar)) live.meetings = message.calendar;
      emit("data", { kind: "recommendation" });
      return;
    case "recommendation-history":
      live.recHistory = (Array.isArray(message.entries) ? message.entries : []).filter((entry) => Number.isFinite(Date.parse(entry?.t)));
      live.recRoom = (Array.isArray(message.room) ? message.room : []).filter((point) => Number.isFinite(Date.parse(point?.t)) && Number.isFinite(point.ppm));
      emit("data", { kind: "rec-history" });
      return;
    case "calendar": live.meetings = message.meetings || []; emit("data", { kind: "calendar" }); return;
    case "ai-review": live.aiReview = { savings: message.savings, forecast: message.forecast }; emit("data", { kind: "ai-review" }); return;
    case "forecast": {
      const receivedAt = Date.now();
      // Forecast and control arrive independently. Retain only the preceding
      // issue so a new forecast never changes the previous control's inputs.
      if (live.forecast?.generatedAt !== message.generatedAt) live.priorForecast = live.forecast;
      live.forecast = message;
      emit("data", { kind: "forecast" });
      const capture=()=>void import("./forecast-capture.js").then(m=>m.captureForecast(message,receivedAt)).catch(()=>{});
      if (typeof window.requestIdleCallback==="function") window.requestIdleCallback(capture,{timeout:4500});
      else window.setTimeout(capture,1600);
      return;
    }
    case "diagnostic-history":
      if (String(message.requestId).startsWith("diagnostic-grid-")) settleReply(message);
      return;
    case "device-health": live.deviceHealth = message; emit("data", { kind: "device-health" }); return;
    case "standby-report": live.standby = message; emit("data", { kind: "standby" }); return;
    case "calendar-result":
    case "control-mode-result":
    case "note-result":
      if (message.keyRejected) signedOut();
      settleReply(message);
      return;
    case "feedback-result": settleReply(message); return;
    case "session":
      live.member = message.member ? { name: message.member } : null;
      if (message.token) setMemberToken(message.token);
      if (!message.member) setMemberToken("");
      settleReply(message);
      emit("data", { kind: "control" });
      return;
    case "audit-log": live.auditLog = message.entries || []; emit("data", { kind: "audit-log" }); return;
    case "notes": live.notes = message.notes || []; emit("data", { kind: "notes" }); return;
    case "feedback": live.feedback = message.entries || []; emit("data", { kind: "feedback" }); return;
    case "control-mode": emit("data", { kind: "control-mode", mode: message.mode }); return;
    case "demand-history": {
      const range = ["today", "7d", "30d"].includes(message.range) ? message.range : "today";
      live.demandLoading.delete(range);
      live.demandHistory.set(range, (message.samples || []).map((sample) => ({ time: Date.parse(sample.time), value: Number(sample.value) }))
        .filter((sample) => Number.isFinite(sample.time) && Number.isFinite(sample.value)));
      emit("data", { kind: "demand", range });
      return;
    }
    case "sensor-history": {
      if (typeof message.requestId === "string" && message.requestId.startsWith("diagnostic-")) {
        finishDiagnostic(message);
        return;
      }
      const state = live.sensorHistory;
      if (!state.loading || !state.requestId || message.requestId !== state.requestId) return;
      state.loading = false;
      const mismatch = message.deviceId !== state.deviceId || message.hours !== state.hours;
      const invalid = !message.trends || Array.isArray(message.trends) || typeof message.trends !== "object";
      state.error = message.error || (mismatch || invalid ? "mismatch" : null);
      // Viewing a one-hour trend must not truncate the live environment buffer.
      state.trends = state.error ? null : message.trends;
      state.asOf = Date.now();
      emit("data", { kind: "sensor-history", deviceId: state.deviceId });
      return;
    }
    case "room-history":
      settleReply(message);
      return;
    case "control-queued": {
      const pending = live.pendingControls.get(message.requestId);
      if (pending) pending.phase = "queued";
      controlMessage(message.deviceId, "queued", "phaseQueued");
      return;
    }
    case "control-result": {
      const pending = live.pendingControls.get(message.requestId);
      if (!pending) return;
      if (!message.ok) {
        live.pendingControls.delete(message.requestId);
        if (message.keyRejected) signedOut();
        controlMessage(pending.deviceId, "failed", "phaseFailed", { reason: message.error || "Unknown error" }, "error");
        return;
      }
      pending.phase = "sent";
      pending.timeoutId = window.setTimeout(() => {
        if (!live.pendingControls.delete(message.requestId)) return;
        controlMessage(pending.deviceId, "failed", "phaseTimeout", { s: SOCKET_CONTROL_TIMEOUT_MS / 1000 }, "error");
      }, SOCKET_CONTROL_TIMEOUT_MS);
      controlMessage(pending.deviceId, "sent", "phaseSent");
      return;
    }
    default:
  }
}

// "Applied" only once the device itself reports the new state.
function confirmSocketControl({ device, snapshot }) {
  const status = snapshot.values.socketStatus;
  if (!Number.isFinite(status)) return;
  for (const [id, pending] of live.pendingControls) {
    if (pending.deviceId !== device.id || pending.phase !== "sent") continue;
    if ((snapshot.metricUpdatedAt.socketStatus || 0) <= pending.baselineTelemetryAt || (status > 0) !== pending.desired) continue;
    window.clearTimeout(pending.timeoutId);
    live.pendingControls.delete(id);
    controlMessage(device.id, "applied", "phaseApplied", { state: t(pending.desired ? "stateOn" : "stateOff") }, "success");
  }
}

export function connect() {
  if (socket && socket.readyState < WebSocket.CLOSING) return;
  let queued;
  try {
    const url = bridgeUrl();
    queued = takeBridge(url);
    socket = queued?.ws ?? new WebSocket(url);
  } catch (error) {
    console.warn("Data bridge unavailable", error);
    scheduleReconnect();
    return;
  }
  const owner = socket;
  batchVersion=0;
  const onOpen = () => {
    if (owner !== socket) return;
    retryAttempt = 0;
    // A member stays logged in across reconnects for this tab (the token expires after 12 hours).
    if (memberToken()) send({ type: "resume", token: memberToken(), requestId: requestId("resume") });
    emit("data", { kind: "socket-open" });
  };
  const onMessage = (event) => {
    if (owner !== socket) return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message && typeof message === "object") {
      try { handle(message); }
      catch (error) { console.warn("Ignored malformed bridge message", error?.name); }
    }
  };
  socket.addEventListener("message", onMessage);
  socket.addEventListener("open", onOpen);
  socket.addEventListener("close", () => {
    if (owner !== socket) return;
    if (diagnosticQuery) finishDiagnostic({ requestId: diagnosticQuery.id, error: "offline" });
    for (const id of pendingReplies.keys()) {
      if (id.startsWith("room-history-") || id.startsWith("diagnostic-grid-")) settleReply({ requestId: id, error: "offline" });
    }
    roomQuery = null;
    live.roomHistoryLoading = false;
    live.roomHistoryError = "offline";
    live.assistantReady = false;
    live.assistantTools = false;
    for (const listener of assistantListeners.values()) listener({kind:"error"});
    assistantListeners.clear();
    socket = null;
    live.connection = { ...live.connection, known: true, connected: false, diagnostic: "Browser lost the connection to the data bridge; reconnecting" };
    live.control = { ...live.control, connected: false };
    live.priorForecast = null;
    live.member = null; // the next connection resumes the session from the token
    for (const pending of live.pendingControls.values()) window.clearTimeout(pending.timeoutId);
    live.pendingControls.clear();
    live.demandLoading.clear();
    if (live.sensorHistory.loading) live.sensorHistory.error = "offline";
    live.sensorHistory.loading = false;
    scheduleReconnect();
    emit("data", { kind: "connection" });
  });
  socket.addEventListener("error", () => owner.close());
  if (queued && socket.readyState === WebSocket.OPEN) {
    onOpen();
    for (const event of queued.events) onMessage(event);
  }
}

function signedOut() {
  live.member = null;
  setMemberToken("");
  forgetBridgeKey();
  emit("data", { kind: "control" });
}

const loginLabels = () => ({ title: t("loginTitle"), field: t("keyField"), cancel: t("cancel"), unlock: t("login") });

function scheduleReconnect() {
  if (closing) return;
  window.clearTimeout(retryTimer);
  const delay = Math.min(30000, 1000 * 2 ** retryAttempt++) + Math.random() * 500;
  live.connection.retryAt = Date.now() + delay;
  retryTimer = window.setTimeout(connect, delay);
}

window.addEventListener("beforeunload", () => { closing = true; window.clearTimeout(retryTimer); socket?.close(); });

// Older hosted bridges return no room PM series. Publish their room result
// immediately, then enrich that exact snapshot with the same calculation
// used by the local read-only monitor. Native PM data always wins.
async function enrichRoomParticles(history, owner) {
  const hours = particleHours(24);
  const deviceId = "AM308-01";
  const result = await bridgeApi.requestDiagnosticSensor(deviceId, hours);
  if (owner !== socket || !isOpen() || roomQuery || live.roomHistory !== history ||
      result?.error || result?.type !== "sensor-history" ||
      result.deviceId !== deviceId || result.hours !== hours) return;
  const enriched = withParticles({ ...history }, result.trends?.pm25, history.completedThrough);
  if (!enriched.sensors?.[deviceId]?.pm25?.length) return;
  live.roomHistory = enriched;
  emit("data", { kind: "room-history" });
}

// ---- Request API (the demo provider implements the same functions) ----
export const bridgeApi = {
  kind: "live",
  isOpen,
  // Returns the request id, or null when no assistant is connected (the UI then says so).
  askAssistant(question, context, onEvent) {
    if (!live.assistantReady || !isOpen()) return null;
    const id = requestId("assistant");
    assistantListeners.set(id, onEvent);
    send({ type: "assistant-ask", requestId: id, question, ...context });
    return id;
  },
  cancelAssistant(id) {
    if (!assistantListeners.delete(id)) return;
    send({ type: "assistant-cancel", requestId: id });
  },
  supportsHistoryGrid: () => batchVersion===1,
  async requestDiagnosticRange(days,stop,{force=false}={}) {
    if (!isOpen()) return {error:"offline"};
    if (batchVersion!==1 || ![7,30].includes(days)) return {error:"unsupported"};
    const id=requestId("diagnostic-grid");
    const pending=awaitReply(id,33000,{error:"timeout"});
    try {
      if (send({type:"diagnostic-history-request", requestId:id, days, stop, force})) return pending;
    } catch { /* disconnected */ }
    settleReply({requestId:id,error:"offline"});
    return pending;
  },
  async requestDiagnosticSensor(deviceId, hours, { force = false } = {}) {
    const device = deviceById(deviceId);
    if (!device || device.demoOnly || !["AM103", "AM308", "WS523"].includes(device.model)
      || !([200, 720].includes(hours) || (deviceId === "AM308-01" && hours === particleHours(24)))) return { error: "unsupported" };
    if (!isOpen()) return { error: "offline" };
    // The local read-only monitor may need the sensor channel to supplement
    // the room's PM2.5 series. Give that and the interactive sheet priority.
    if (diagnosticQuery || live.sensorHistory.loading || live.roomHistoryLoading) return { error: "busy" };
    const id = requestId("diagnostic");
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => finishDiagnostic({ requestId: id, error: "timeout" }), 35000);
      diagnosticQuery = { id, timer, resolve };
      try {
        if (!send({ type: "sensor-history-request", requestId: id, deviceId, hours, ...(force ? { force: true } : {}) })) {
          finishDiagnostic({ requestId: id, error: "offline" });
        }
      } catch {
        finishDiagnostic({ requestId: id, error: "offline" });
      }
    });
  },
  requestSensorHistory(deviceId, hours) {
    const device = deviceById(deviceId);
    if (!device || !isOpen()) return;
    const state = live.sensorHistory;
    state.requestId = `${deviceId}:${Date.now()}:${Math.random()}`;
    state.deviceId = deviceId;
    state.hours = hours;
    state.trends = null;
    state.loading = true;
    state.error = null;
    const id = state.requestId;
    window.setTimeout(() => {
      if (state.requestId === id && state.loading) { state.loading = false; state.error = "timeout"; emit("data", { kind: "sensor-history", deviceId }); }
    }, 35000);
    send({ type: "sensor-history-request", requestId: id, deviceId, devEui: device.devEui, hours });
  },
  requestDemandHistory(range) {
    if (live.demandLoading.has(range) || !isOpen()) return;
    live.demandLoading.add(range);
    send({ type: "demand-history-request", range });
    window.setTimeout(() => { if (live.demandLoading.delete(range)) emit("data", { kind: "demand", range }); }, 35000);
  },
  async requestRoomHistory(hours = 24, stepMinutes = 10, {force = false} = {}) {
    if (!isOpen()) return null;
    const requestedAt = Date.now();
    const key = [hours, stepMinutes, Math.floor(requestedAt / (stepMinutes * 60000))].join("/");
    if (roomQuery?.key === key && roomQuery.owner === socket) return roomQuery.promise;
    const id = requestId("room-history");
    const job = { key, owner: socket };
    roomQuery = job;
    live.roomHistoryLoading = true;
    job.promise = awaitReply(id, 60000, { error: "timeout" }).then(message => {
      if (roomQuery !== job || job.owner !== socket) return null;
      const reply = closedHistory(message, requestedAt);
      roomQuery = null;
      live.roomHistoryLoading = false;
      live.roomHistoryError = reply.error || null;
      if (!reply.error) live.roomHistory = reply;
      emit("data", { kind: "room-history" });
      if (!reply.error && !live.localReadOnly && hours === 24 && reply.stepMinutes === roomStep &&
          !reply.sensors?.["AM308-01"]?.pm25?.length) void enrichRoomParticles(reply, job.owner);
      return reply.error ? null : reply;
    });
    try {
      if (!send({ type: "room-history-request", requestId: id, hours, stepMinutes, ...(force && live.localReadOnly ? {force:true} : {}) })) {
        settleReply({ requestId: id, error: "offline" });
      }
    } catch { settleReply({ requestId: id, error: "offline" }); }
    emit("data", { kind: "room-history" });
    return job.promise;
  },
  requestRecommendationHistory(hours = 24) {
    send({ type: "recommendation-history-request", requestId: requestId("rec-history"), hours });
  },
  requestDeviceHealth() { send({ type: "device-health-request", requestId: requestId("device-health") }); },
  requestStandbyReport() { send({ type: "standby-report-request", requestId: requestId("standby") }); },
  requestAiReview(days = 7, hours = 24) {
    send({ type: "ai-review-request", requestId: requestId("ai-review"), days, hours });
  },
  // Members log in once with their own key; protected bridges refuse writes from visitors.
  async login() {
    if (live.member) return true;
    if (!isOpen()) return false;
    const key = await promptForKey(t("loginPrompt"), loginLabels());
    if (!key) return false;
    const id = requestId("login");
    send({ type: "login", key, requestId: id });
    const reply = await awaitReply(id, 15000, { member: null, error: "timeout" });
    return Boolean(reply.member);
  },
  logout() {
    send({ type: "logout" });
    signedOut();
  },
  async ensureMember() {
    return !live.control.writeProtected || Boolean(live.member) || this.login();
  },
  async sendFeedback(vote) {
    if (!isOpen()) return { ok: false };
    const id = requestId("feedback");
    send({ type: "feedback", vote, requestId: id });
    return awaitReply(id, 15000, { ok: false, error: "timeout" });
  },
  requestAuditLog() { send({ type: "audit-log-request" }); },
  async socketControl(deviceId, desired) {
    if (!(await this.ensureMember())) return false;
    if (!live.control.connected || !isOpen()) {
      controlMessage(deviceId, "failed", "phaseFailed", { reason: t("reasonMqtt") }, "error");
      return false;
    }
    const id = crypto.randomUUID?.() || requestId("socket");
    const snapshot = snapshotFor(live, deviceId);
    live.pendingControls.set(id, { deviceId, desired, phase: "queued", baselineTelemetryAt: snapshot.metricUpdatedAt.socketStatus || 0, timeoutId: null });
    controlMessage(deviceId, "queued", "phaseQueued");
    send({ type: "socket-control", requestId: id, deviceId, action: desired ? "on" : "off" });
    return true;
  },
  async writeRequest(message) {
    if (!(await this.ensureMember())) return null;
    if (!isOpen()) return { ok: false, error: t("disconnected") };
    const id = requestId(message.type);
    send({ ...message, requestId: id });
    return awaitReply(id, 30000, { ok: false, error: "timeout" });
  },
};

export const supportedSocketIds = () => registry.devices.filter((device) => device.model === "WS523").map((device) => device.id).sort();

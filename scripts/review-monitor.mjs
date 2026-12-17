// A local visitor-mode monitoring client for the documented public ZB202
// bridge. Fixed endpoint and strictly read-only request schema. No secrets.
import { createPreviewGrid } from "./review-history-grid.mjs";
import { historyGrid, unpackGrid } from "../web/src/shared/history-grid.js";
import { WebSocketServer, WebSocket } from "ws";
import { pathToFileURL } from "node:url";
const upstream = "wss://zb202-bridge.onrender.com";

// The WS523 plugs report at different offsets on a 20-minute cycle.
// Request native Flux means on that grid; missing plugs must stay missing.
import { roomStep, particleHours, withParticles } from "../web/src/shared/room-particles.js";
export { particleHours, withParticles };
const events = new Set(["telemetry","reading-stats","bridge-status","solar-radiation","outdoor-weather","sensor-calibration","sensor-health","recommendation","recommendation-history","ai-review","forecast","device-health","standby-report","room-history","sensor-history","demand-history","calendar"]);
export function query(m) {
  if (!m || typeof m.type!=="string") return null;
  if (m.hours != null && !["number","string"].includes(typeof m.hours)) return null;
  const base = {type:m.type,requestId:typeof m.requestId==="string"?m.requestId.slice(0,90):undefined};
  switch(m.type){
    case "room-history-request": return {...base,hours:Math.min(48,Math.max(1,Math.round(Number(m.hours)||24))),stepMinutes:roomStep};
    case "sensor-history-request":
      if(typeof m.deviceId!=="string" || !/^(AM103|AM308|WS301|WS302|WS303|VS341|WS523)-\d{2}$/.test(m.deviceId))return null;
      return {...base,deviceId:m.deviceId,hours:Math.min(720,Math.max(1,Number(m.hours)||24))};
    case "demand-history-request":return {...base,range:["today","7d","30d"].includes(m.range)?m.range:"today"};
    case "device-health-request":
    case "standby-report-request":return base;
    case "recommendation-history-request":return {...base,hours:24};
    case "ai-review-request":return {...base,days:7,hours:24};
    default:return null;
  }
}

// The public bridge admits one active request of each history type per
// socket. A room PM lookup competes with device charts and longer diagnostics.
// Use FIFO lanes with bounded fan-out and deadlines that include queue time.
// This queue joins only in-flight work. The separate diagnostics cache below
// accepts only closed, verified device ranges.
const backoffMs = [250, 700, 1800];
const maxJobs = 12;
const maxListeners = 24;
function historyLane(sensor, transmit) {
  const jobs = [];
  let active = null;
  let ready = false;
  let closed = false;

  function finish(job, error, result) {
    const index = jobs.indexOf(job);
    if (index < 0) return;
    clearTimeout(job.deadline);
    clearTimeout(job.retry);
    clearTimeout(job.watchdog);
    jobs.splice(index, 1);
    if (active === job) active = null;
    for (const done of job.listeners.values()) done(error, result, job.sentAt);
    pump();
  }
  function send(job) {
    if (closed || job !== active) return;
    // Several queued timers can expire on the same tick. Do not send an
    // already expired request when the previous job releases the lane.
    if (Date.now() >= job.expires) return finish(job, "timeout");
    job.id = crypto.randomUUID();
    job.sentAt = Date.now();
    job.watchdog = setTimeout(() => finish(job, "timeout"), sensor ? 15000 : 25000);
    transmit({ ...job.request, requestId: job.id });
  }
  function pump() {
    if (!closed && ready && !active && jobs.length) {
      active = jobs[0];
      send(active);
    }
  }
  function ask(request, done, fresh = false) {
    if (closed) return;
    const { hours, deviceId, requestId } = request;
    // Never combine requests made on opposite sides of a source boundary.
    const width = sensor ? Math.ceil(hours * 6) * 1000 : roomStep * 60000;
    const slot = Math.floor(Date.now() / width);
    // A refresh may reuse a queued read that has not been dispatched yet.
    // An already-sent request belongs to the original viewers only.
    let job = jobs.find(j => (!fresh || j !== active) && j.slot === slot &&
      j.request.hours === hours && j.request.deviceId === deviceId);
    // An internal lookup has no client request ID. Its listener belongs to
    // one original room request, even if a chart asks for the same history.
    const listener = requestId ?? Symbol();
    if (job?.listeners.has(listener)) return;
    if ((!job && jobs.length >= maxJobs) ||
        jobs.reduce((sum, j) => sum + j.listeners.size, 0) >= maxListeners) {
      done("queue-full");
      return;
    }
    if (!job) {
      job = { request, slot, attempts: 0, listeners: new Map() };
      // Keep the combined room + optional supplement under the 60 s UI timeout.
      const timeout = sensor ? 25000 : 32000;
      job.expires = Date.now() + timeout;
      job.deadline = setTimeout(() => finish(job, "timeout"), timeout);
      jobs.push(job);
    }
    job.listeners.set(listener, done);
    pump();
  }
  function receive(message) {
    const job = active;
    if (!job?.id || message.requestId !== job.id) return;
    clearTimeout(job.watchdog);
    job.id = null; // late replies and duplicate responses cannot settle a retry
    if (message.error) {
      if (typeof message.error !== "string" || !/\bbusy\b/i.test(message.error)) return finish(job, "unavailable");
      if (job.attempts >= backoffMs.length) return finish(job, "busy");
      job.retry = setTimeout(() => send(job), backoffMs[job.attempts++]);
      return;
    }
    const wrongTarget = sensor
      ? message.deviceId !== job.request.deviceId || !message.trends || typeof message.trends !== "object" || Array.isArray(message.trends)
      : message.stepMinutes !== roomStep || !Number.isSafeInteger(message.start) ||
        !Number.isSafeInteger(message.stop) || message.stop - message.start !== job.request.hours * 3600000;
    if (wrongTarget || message.hours !== job.request.hours) return finish(job, "mismatch");
    finish(job, null, message);
  }
  function close() {
    closed = true;
    for (const job of jobs) {
      clearTimeout(job.deadline);
      clearTimeout(job.retry);
      clearTimeout(job.watchdog);
    }
    active = null;
    jobs.length = 0;
  }
  return { ask, receive, close, open() { ready = true; pump(); } };
}

// A 200 h query pads the 7 d view. A rolling 720 h query has a clipped
// first window, leaving 599 fully observable bins. Never fill that 600th
// bin or return a cached sensor-detail response containing a partial tail.
const slotsPerRange = new Map([[200, 504], [720, 599]]);
const validReading = {
  co2: v => v > 0 && v <= 1e6,
  temperature: v => v >= -100 && v <= 100,
  humidity: v => v >= 0 && v <= 100,
  pm25: v => v >= 0,
  activePower: v => v >= 0,
};
function closedSlice(request, trends, stop) {
  const { deviceId, hours } = request;
  const count = slotsPerRange.get(hours);
  const step = hours * 6000;
  const start = stop - count * step;
  const keys = deviceId.startsWith("WS523") ? ["activePower"] : ["co2", "temperature", "humidity"];
  if (deviceId === "AM308-01") keys.push("pm25");
  const closed = {};
  for (const key of keys) {
    if (!Array.isArray(trends[key])) return null;
    const points = new Map();
    for (const sample of trends[key]) {
      if (!Number.isSafeInteger(sample?.time)) return null;
      const { time, value } = sample;
      if (time <= start || time > stop) continue;
      if (time % step || !Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER ||
          !validReading[key](value) || points.has(time)) return null;
      points.set(time, { time, value });
    }
    if (points.size !== count) return null;
    closed[key] = [...points.values()].sort((a,b) => a.time - b.time);
  }
  return closed;
}

// A room includes an open tail in Flux. Copy only closed data, retaining
// start/stop and completedThrough so a cache hit has exactly the same grid.
// Whitelist public observations, never the originating request or metadata.
const roomWidth = roomStep * 60000;
const roomTTL = 45000;
function closedRoom(history, sentAt) {
  const { start, stop, completedThrough, hours, stepMinutes, particleSource } = history;
  if (history.error || history.particleError || history.cachedAt != null ||
      hours!==24 || stepMinutes!==roomStep || stop-start!==24*3600000 ||
      stop!==Math.ceil(sentAt/roomWidth)*roomWidth ||
      completedThrough!==Math.floor(sentAt/roomWidth)*roomWidth ||
      !Array.isArray(history.solar) || !Array.isArray(history.events)) return null;
  const count = (completedThrough-start)/roomWidth;
  function series(samples, key) {
    if (!Array.isArray(samples)) return null;
    const points = new Map();
    for (const pair of samples) {
      if (!Array.isArray(pair)) return null;
      const [t,v] = pair;
      if (!Number.isSafeInteger(t) || t%roomWidth || t<=start || t>stop) return null;
      if (t>completedThrough) continue;
      if (!Number.isFinite(v) || v>Number.MAX_SAFE_INTEGER || points.has(t) ||
          (key && !validReading[key](v))) return null;
      points.set(t,[t,v]);
    }
    if (key && points.size!==count) return null;
    return [...points.values()].sort((a,b)=>a[0]-b[0]);
  }
  const sensors = {}, sockets = {}, events = [];
  for (const id of ["AM103-05","AM103-06","AM103-07","AM103-08","AM308-01"]) {
    const keys = ["co2","temperature","humidity"];
    if (id==="AM308-01") keys.push("pm25");
    sensors[id] = {};
    for (const key of keys) {
      const points = series(history.sensors?.[id]?.[key],key);
      if (!points) return null;
      sensors[id][key] = points;
    }
  }
  for (const id of ["WS523-01","WS523-02","WS523-03","WS523-04"]) {
    sockets[id] = series(history.sockets?.[id],"activePower");
    if (!sockets[id]) return null;
  }
  const solar = series(history.solar);
  if (!solar || history.events.length>1000) return null;
  for (const item of history.events) {
    if (!Number.isSafeInteger(item?.t) || item.t<start || item.t>stop ||
        typeof item.deviceId!=="string" || !/^WS30[123]-\d{2}$/.test(item.deviceId) ||
        !["door","leak","tamper"].includes(item.type)) return null;
    if (item.t<=completedThrough) events.push({t:item.t,deviceId:item.deviceId,type:item.type});
  }
  return {type:"room-history", hours, stepMinutes, start, stop, completedThrough,
    sensors, sockets, solar, events, cachedAt:sentAt,
    ...(particleSource==="AM308-window-samples" && {particleSource})};
}

// Shared only within this read-only local monitor. Public sensor samples are
// held in RAM for at most five minutes, never beyond the next source boundary.
// No credentials, client IDs, chart history, failures or partial datasets are
// stored. Concurrent requests share the original in-flight query.
export function createClosedHistoryCache() {
  let room = null, expiry, generation = 0;
  function beginRoom(request, force, sendLocal) {
    if (request.hours!==24) return () => {};
    const now = Date.now();
    if (!force && room && now>=room.cachedAt && now-room.cachedAt<roomTTL &&
        room.completedThrough===Math.floor(now/roomWidth)*roomWidth &&
        room.stop===Math.ceil(now/roomWidth)*roomWidth) {
      sendLocal({...structuredClone(room),requestId:request.requestId});
      return null;
    }
    clearTimeout(expiry);
    room = null;
    const version = ++generation;
    return (history,sentAt) => {
      const at = Date.now();
      const until = Math.min(sentAt+roomTTL,history.completedThrough+roomWidth);
      if (version!==generation || sentAt<now || at<sentAt || at>=until) return;
      room = closedRoom(history,sentAt);
      if (!room) return;
      expiry = setTimeout(() => { if (version===generation) room=null; },until-at);
      expiry.unref?.();
    };
  }
  const saved = new Map();
  const pending = new Map();
  const limit = 18; // nine mapped/reporting devices, two diagnostic ranges
  const ttl = 5 * 60000;
  function forget(key) {
    clearTimeout(saved.get(key)?.expiry);
    saved.delete(key);
  }
  function ask(lane, request, force, done) {
    const { deviceId, hours, requestId } = request;
    if (!requestId?.startsWith("diagnostic-") || !slotsPerRange.has(hours) ||
        !/^(AM103-0[5-8]|AM308-01|WS523-0[1-4])$/.test(deviceId)) return lane.ask(request, done);
    const step = hours * 6000;
    const now = Date.now();
    const stop = Math.floor(now / step) * step;
    const key = deviceId + "/" + hours;
    const entry = saved.get(key);
    if (!force && entry && entry.stop === stop && entry.at <= now && now - entry.at < ttl) {
      return done(null, { trends: entry.trends, cachedAt: entry.at, completedThrough: stop });
    }
    forget(key);
    const original = key + "/" + stop;
    const refresh = original + "/refresh";
    const prior = pending.get(original);
    if (force && prior) prior.obsolete = true;
    // Keep existing listeners attached to their read. Concurrent refreshes,
    // including ones from other viewers, share one new per-device request.
    const fresh = force || prior?.obsolete || pending.has(refresh);
    const inflight = fresh ? refresh : original;
    const listener = { lane, done, requestId };
    const other = pending.get(inflight);
    if (other) {
      if (other.listeners.some(l => l.lane === lane && l.requestId === requestId)) return;
      if (other.listeners.length >= maxListeners) return done("queue-full");
      other.listeners.push(listener);
      return;
    }
    if (pending.size >= limit) return done("queue-full");
    const job = { lane, listeners: [listener] };
    pending.set(inflight, job);
    lane.ask(request, (error, result, sentAt) => {
      if (pending.get(inflight) !== job) return;
      pending.delete(inflight);
      const at = Date.now();
      if (!job.obsolete && !error && sentAt >= stop && at >= sentAt && at < stop + step) {
        const trends = closedSlice(request, result.trends, stop);
        if (trends) {
          if (saved.size >= limit) forget(saved.keys().next().value);
          const expiry = setTimeout(() => forget(key), Math.min(ttl, stop + step - at));
          expiry.unref?.();
          saved.set(key, { trends, stop, at, expiry });
        }
      }
      for (const item of job.listeners) item.done(error, result);
    }, fresh);
  }
  function release(lane) {
    for (const [id, job] of pending) {
      job.listeners = job.listeners.filter(item => item.lane !== lane);
      if (job.lane === lane) {
        pending.delete(id);
        // The owner disconnected. Other browsers may retry on their own socket.
        for (const item of job.listeners) item.done("busy");
      }
    }
  }
  return { ask, release, beginRoom };
}

// One instance per browser socket. The only route to the upstream socket is
// query() or the fixed internal AM308 lookup. Sensor and room history use
// private request IDs so a late upstream response cannot settle a newer job.
export function createVisitorRelay({ transmit, sendLocal, cache = createClosedHistoryCache(), grid=null, assistant=false }) {
  const rooms = historyLane(false, transmit);
  const sensors = historyLane(true, transmit);
  const pending = [];
  let connected = false;
  let closed = false;

  // Only the explicit activity preview may route typed questions. Do not
  // proxy arbitrary payloads, sensor context, commands or credentials.
  let assistantReady = false, asked = null;
  function ask(raw) {
    const id = raw.requestId;
    if (!assistant || !connected || typeof id !== "string" || !/^assistant-\d{10,15}-[0-9a-f]{1,6}$/.test(id)) return;
    if (raw.type === "assistant-cancel") {
      if (id === asked) { transmit({type:"assistant-cancel", requestId:id}); asked=null; }
      return;
    }
    if (asked || !assistantReady || raw.workspaceVersion!==1 || typeof raw.question!=="string" ||
        !raw.question.trim() || raw.question.length>2000) {
      sendLocal({type:"assistant-event", requestId:id, event:{kind:"error"}});
      return;
    }
    asked = id;
    transmit({type:"assistant-ask",requestId:id,workspaceVersion:1,question:raw.question,
      method:["fixed","feedback","planned","hybrid"].includes(raw.method)?raw.method:"hybrid",
      lang:["zh","zh-Hant","en"].includes(raw.lang)?raw.lang:"zh",
      previous:Array.isArray(raw.previous)?raw.previous.slice(-3).filter(v=>typeof v==="string").map(v=>v.slice(0,500)):[]});
  }
  let nativeGrid = false, nativePending, unwatch;
  function warmSensor(deviceId,hours) {
    return new Promise(resolve=>{
      if (closed) return resolve({error:"offline"});
      const request = {type:"sensor-history-request",deviceId,hours,requestId:"diagnostic-warm-"+crypto.randomUUID()};
      cache.ask(sensors,request,false,(error,result)=>{
        if (error) return resolve({error});
        resolve({type:"sensor-history",deviceId,hours,trends:result.trends});
      });
    });
  }
  function rangeRequest(raw) {
    const {days,stop}=raw, force=raw.force===true;
    const requestId = String(raw.requestId||"").slice(0,90);
    const fail=error=>sendLocal({type:"diagnostic-history",requestId,error});
    const range=historyGrid(days);
    if (!range || range.stop!==stop || !requestId) return fail("mismatch");
    if (nativeGrid) {
      if (nativePending) return fail("busy");
      const id=crypto.randomUUID();
      const timer=setTimeout(()=>{ nativePending=null;fail("timeout"); },31000);
      nativePending={id,requestId,range,timer};
      transmit({type:"diagnostic-history-request",requestId:id,days,stop,force});
      return;
    }
    const packet=grid?.lookup(days,stop,force);
    if (packet) sendLocal({...packet,requestId});
    else fail("unsupported"); // fall back immediately, allow progressive curves
  }
  function sensorRequest(request, force) {
    cache.ask(sensors, request, force, (error, result) => {
      const { requestId, deviceId, hours } = request;
      sendLocal({ type: "sensor-history", requestId, deviceId, hours,
        trends: result?.trends ?? {}, ...(error && { error }),
        ...(result?.cachedAt != null && { cachedAt: result.cachedAt, completedThrough: result.completedThrough }) });
    });
  }
  function roomRequest(request, force) {
    const save = cache.beginRoom(request,force,sendLocal);
    if (!save) return;
    rooms.ask(request, (error, result, sentAt) => {
      const { requestId, hours } = request;
      if (error) {
        sendLocal({ type: "room-history", requestId, error, sensors: {}, sockets: {}, events: [], solar: [] });
        return;
      }
      // A delayed PM reply must not promote an unfinished sensor window into
      // a complete one. The AM308 lookup is pinned to the original request.
      const step = result.stepMinutes * 60000;
      const completedThrough = Math.min(result.stop, Math.floor(sentAt / step) * step);
      const history = { ...result, requestId, completedThrough };
      const deliver = () => { save(history,sentAt); sendLocal(history); };
      if (history.sensors?.["AM308-01"]?.pm25?.length) return deliver();
      sensors.ask({ type: "sensor-history-request", deviceId: "AM308-01", hours: particleHours(hours) },
        (failure, reply) => {
          if (!failure) withParticles(history, reply.trends.pm25, completedThrough);
          if (!history.sensors?.["AM308-01"]?.pm25?.length) history.particleError = failure || "empty";
          deliver();
        });
    });
  }
  return {
    open() {
      if (closed) return;
      connected = true;
      rooms.open();
      sensors.open();
      pending.splice(0).forEach(transmit);
    },
    request(raw) {
      if (closed) return;
      if (raw?.type==="assistant-ask" || raw?.type==="assistant-cancel") return ask(raw);
      if (raw?.type==="diagnostic-history-request") return rangeRequest(raw);
      const request = query(raw);
      if (!request) return;
      if (request.type === "sensor-history-request") return sensorRequest(request, raw.force === true);
      if (request.type === "room-history-request") return roomRequest(request, raw.force === true);
      if (connected) transmit(request);
      else if (pending.length < 20) pending.push(request);
    },
    receive(m) {
      if (!closed && m?.type==="diagnostic-history" && nativePending && m.requestId===nativePending.id) {
        const {requestId,range,timer}=nativePending;
        clearTimeout(timer);
        nativePending=null;
        const data=unpackGrid(m,range);
        if (!data) return sendLocal({type:"diagnostic-history",requestId,error:"unavailable"});
        sendLocal({type:"diagnostic-history",version:1,requestId,days:range.days,site:"ZB202",
          start:range.start,stop:range.stop,stepMinutes:range.stepMinutes,aggregation:"last",
          observedAt:m.observedAt,cached:m.cached===true,matrix:m.matrix});
        return;
      }
      if (!closed && asked && m?.type==="assistant-event" && m.requestId===asked) {
        if (["text","sources","workspace","done","error"].includes(m.event?.kind)) {
          if (["done","error"].includes(m.event.kind)) asked=null;
          sendLocal({type:m.type,requestId:m.requestId,event:m.event});
        }
        return;
      }
      if (closed || !events.has(m?.type)) return;
      if (m.type === "sensor-history") return sensors.receive(m);
      if (m.type === "room-history") return rooms.receive(m);
      if (m.type === "bridge-status") {
        nativeGrid=m.features?.diagnosticGrid===1;
        if (grid && !nativeGrid && m.connected && !unwatch) unwatch=grid.watch(warmSensor);
        if ((nativeGrid || !m.connected) && unwatch) {unwatch(); unwatch=null;}
        assistantReady = assistant===true && m.features?.assistant===true && m.features?.assistantTools===1;
        m.features = { assistant: assistantReady, ...(assistantReady && {assistantTools:1}), localMonitor: true, ...((nativeGrid||grid) && {diagnosticGrid:1}) };
      }
      sendLocal(m);
    },
    close() {
      closed = true;
      unwatch?.();
      clearTimeout(nativePending?.timer);
      rooms.close();
      sensors.close();
      cache.release(sensors);
      pending.length = 0;
    },
  };
}

export function monitor({ port = 8792, uiPort = 5202, prepare = true, assistant = false } = {}) {
  const grid=prepare ? createPreviewGrid() : null;
  const origins = new Set([`http://127.0.0.1:${uiPort}`, `http://localhost:${uiPort}`]);
  const cache = createClosedHistoryCache();
  const server = new WebSocketServer({ host: "127.0.0.1", port, maxPayload: 16384,
    verifyClient: ({ origin }) => origins.has(origin) });
  server.on("listening", () => console.log(`ZB202 read-only monitor on 127.0.0.1:${port}`));
  server.on("connection", local => {
    const remote = new WebSocket(upstream, { handshakeTimeout: 65000 });
    const sendLocal = m => { if (local.readyState === WebSocket.OPEN) local.send(JSON.stringify(m)); };
    const transmit = m => { if (remote.readyState === WebSocket.OPEN) remote.send(JSON.stringify(m)); };
    const relay = createVisitorRelay({ transmit, sendLocal, cache, grid, assistant });
    sendLocal({ type: "control-status", readOnly: true, connected: false, writeProtected: false, monitor: true });
    remote.on("open", relay.open);
    local.on("message", raw => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      relay.request(msg);
    });
    remote.on("message", raw => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      relay.receive(m);
    });
    remote.on("error", () => local.close());
    remote.on("close", () => { relay.close(); local.close(); });
    local.on("error", () => local.close());
    local.on("close", () => { relay.close(); remote.close(); });
  });
  return server;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) monitor();

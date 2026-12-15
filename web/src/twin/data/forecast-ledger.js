// All reads that decide which forecasts are new and which are resolved share
// one read-write transaction. This also deduplicates simultaneous browser tabs.
import { READ_AHEAD_MS, READ_BEFORE_MS, RETAIN_MS, changesFor } from "./forecast-records.js";

const DB = "zb202-forecast-audit", STORE = "forecasts";
const primary = ["t", "source", "model", "target", "lead"];

function connect(idb) {
  return new Promise((resolve, reject) => {
    const request = idb.open(DB, 1);
    let expired = false;
    const timer = setTimeout(() => { expired = true; reject(new Error("Storage unavailable")); }, 4000);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: primary });
      store.createIndex("window", ["source", "model", "t"]);
      store.createIndex("series", ["source", "model", "target", "lead", "t"]);
    };
    request.onerror = () => { clearTimeout(timer); reject(request.error); };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (expired) request.result.close();
      else resolve(request.result);
    };
  });
}

async function transaction(idb, mode, query) {
  const db = await connect(idb);
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const store = tx.objectStore(STORE);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || new Error("Local history unavailable"));
      const request = store.index(query.index).getAll(query.range);
      request.onsuccess = () => {
        try {
          result = query.apply ? query.apply(request.result, store) : request.result;
        } catch (err) { tx.abort(); reject(err); }
      };
    });
  } finally { db.close(); }
}

export function persistentStorage(idb, ranges) {
  const between = (prefix, start, end) => ranges.bound([...prefix, start], [...prefix, end]);
  return {
    update(packet, snapshots) {
      const { model, source, issued } = packet;
      return transaction(idb, "readwrite", {
        index: "window",
        range: between([source, model], issued - READ_BEFORE_MS, issued + READ_AHEAD_MS),
        apply(rows, store) {
          const writes = changesFor(packet, rows, snapshots);
          for (const row of writes) store.put(row);
          // Time is the first component of the primary key. One range delete
          // expires every source and model on this origin, including old ones.
          store.delete(ranges.upperBound([issued - RETAIN_MS]));
          return writes.length;
        },
      });
    },
    read({ source, model, target, lead, now }) {
      return transaction(idb, "readonly", {
        index: "series", range: between([source, model, target, lead], now - RETAIN_MS, now + READ_AHEAD_MS),
      });
    },
  };
}

// Storage restrictions, quota errors and private mode must not take down the
// live view. A session-only log is explicitly labelled and lost on reload.
export function createSessionLog() {
  const records = new Map();
  return {
    update(packet, snapshots) {
      const recent = [];
      for (const [key, row] of records) {
        if (row.t < packet.issued - RETAIN_MS) records.delete(key);
        else if (row.t >= packet.issued - READ_BEFORE_MS && row.t <= packet.issued + READ_AHEAD_MS) recent.push(row);
      }
      const writes = changesFor(packet, recent, snapshots);
      for (const row of writes) records.set(primary.map(k => row[k]).join("/"), row);
      return writes.length;
    },
    read({ source, model, target, lead, now }) {
      return [...records.values()].filter(row =>
        row.source === source && row.model === model && row.target === target && row.lead === lead &&
        row.t >= now - RETAIN_MS && row.t <= now + READ_AHEAD_MS
      ).sort((a, b) => a.t - b.t);
    },
  };
}

// Do not retain raw connection strings, which may carry credentials. Without
// Web Crypto the capture module refuses persistence and uses only page memory.
export async function sourceHash(url, subtle) {
  if (!subtle) return null;
  const key = new URL(url);
  if (!["ws:", "wss:"].includes(key.protocol)) return null;
  const bytes = new TextEncoder().encode("ZB202/forecast/v1/" + key.href);
  const digest = await subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}

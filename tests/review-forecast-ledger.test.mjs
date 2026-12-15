import { test } from "node:test";
import assert from "node:assert/strict";
import { persistentStorage } from "../web/src/twin/data/forecast-ledger.js";
import { RETAIN_MS, readRelease } from "../web/src/twin/data/forecast-records.js";

// Minimal contract for the compound key paths and callbacks used by the
// adapter. Native browser persistence and quota policy still need browser QA.
function testDatabase() {
  let schema;
  const records = new Map();
  const order = (a, b) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    }
    return a.length - b.length;
  };
  const ranges = {
    bound: (low, high) => key => order(key, low) >= 0 && order(key, high) <= 0,
    upperBound: high => key => order(key, high) <= 0,
  };
  const createStore = (name, { keyPath }) => {
    const indices = new Map();
    const makeKey = row => keyPath.map(k => row[k]);
    schema = { name, indices, makeKey };
    return { createIndex: (key, path) => indices.set(key, path) };
  };
  function transaction(name, mode) {
    assert.equal(name, schema.name);
    const tx = {
      objectStore: () => ({
        index: key => ({
          getAll(range) {
            const request = {};
            const project = row => schema.indices.get(key).map(k => row[k]);
            queueMicrotask(() => {
              request.result = structuredClone([...records.values()].filter(row => range(project(row)))
                .sort((a, b) => order(project(a), project(b))));
              request.onsuccess();
              tx.oncomplete();
            });
            return request;
          },
        }),
        put(row) {
          assert.equal(mode, "readwrite");
          records.set(JSON.stringify(schema.makeKey(row)), structuredClone(row));
        },
        delete(range) {
          assert.equal(mode, "readwrite");
          for (const [key, row] of records) if (range(schema.makeKey(row))) records.delete(key);
        },
      }),
      abort: () => tx.onabort(),
    };
    return tx;
  }
  const idb = {
    open() {
      const request = { result: { createObjectStore: createStore, transaction, close() {} } };
      queueMicrotask(() => {
        if (!schema) request.onupgradeneeded();
        request.onsuccess();
      });
      return request;
    },
  };
  return { idb, ranges, records };
}

const start = Date.parse("2026-12-14T03:00:00Z"), hour = 3600000;
const model = start - 24 * hour;
const iso = t => new Date(t).toISOString();
const put = (origin, value, source = "A", trained = model) => readRelease({
  type: "forecast", generatedAt: iso(origin + 5000), model: { trainedAt: iso(trained) },
  targets: { co2: {
    unit: "ppm", history: [{ t: iso(origin), v: value }], now: { t: iso(origin), value }, quality: { grade: "good" },
    points: [60, 180].map(leadMinutes => ({ t: iso(origin + leadMinutes * 60000), leadMinutes, level: "ridge", value: value + 10 })),
  } },
}, origin + 7000, source);

test("compound IDB key paths isolate sources, model versions and horizons across reopen", async () => {
  const { idb, ranges, records } = testDatabase();
  const a = persistentStorage(idb, ranges), reopened = persistentStorage(idb, ranges);
  const read = { source: "A", target: "co2", model, lead: 60, now: start + hour };
  assert.equal(await a.update(put(start, 500)), 2);
  assert.equal(await reopened.update(put(start, 502)), 0);
  await reopened.update(put(start, 505, "B"));
  await a.update(put(start, 506, "A", model - hour));
  assert.equal(records.size, 6);
  await reopened.update(put(start + hour, 515));
  const rows = await a.read(read);
  assert.deepEqual(rows.map(r => [r.predicted, r.actual]), [[510, 515], [525, null]]);
  assert.equal((await a.read({ ...read, source: "B" }))[0].actual, null);
  assert.equal((await a.read({ ...read, model: model - hour }))[0].actual, null);
  assert.equal((await a.read({ ...read, lead: 180 }))[0].actual, null);
  const next = start + RETAIN_MS + 8 * hour;
  await a.update(put(next, 520));
  assert.equal(records.size, 2, "old models and sources are trimmed with the same range delete");
  assert.equal((await a.read({ ...read, now: next })).length, 1);
});

test("unavailable IndexedDB rejects clearly so the browser can use a temporary log", async () => {
  const { ranges } = testDatabase();
  const broken = { open() {
    const request = { error: new Error("blocked") };
    queueMicrotask(() => request.onerror());
    return request;
  } };
  await assert.rejects(persistentStorage(broken, ranges).update(put(start, 500)), /blocked/);
});

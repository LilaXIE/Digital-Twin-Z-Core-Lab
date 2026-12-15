import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import * as modules from "node:module";
import * as THREE from "three";
import { unpackBim, unpackOverlay, digitalGeometry, fetchBim, fetchOverlay } from "../web/src/twin/scene/model-binary.js";
import { createOverlaySource, buildDigitalGeometry } from "../web/src/twin/scene/digital-layer.js";
import { shared } from "../web/src/twin/scene/materials.js";

const asset = file => readFile(new URL("../web/public/models/fragments/" + file, import.meta.url));
const bytes = data => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
function decode(packed) {
  const raw = gunzipSync(packed);
  const len = raw.readUInt32LE(4);
  return { buffer: bytes(raw), header: JSON.parse(raw.toString("utf8", 8, 8 + len)), body: raw.subarray((len + 11) & ~3) };
}
function repack(magic, metadata, body) {
  const header = Buffer.from(JSON.stringify(metadata));
  const prefix = Buffer.alloc(8);
  prefix.write(magic);
  prefix.writeUInt32LE(header.length, 4);
  return bytes(Buffer.concat([prefix, header, Buffer.alloc((4 - header.length % 4) % 4), body]));
}
const mainFile = await asset("zb202.bim"), overlayFile = await asset("zb202.zbd");
const main = decode(mainFile), extra = decode(overlayFile);
const model = unpackBim(main.buffer);
const key = model.digital.key;
const overlay = unpackOverlay(extra.buffer, key);
const turn = () => new Promise(resolve => setImmediate(resolve));

test("the entry package contains the source-bound BIM only and the overlay is content matched", async () => {
  assert.equal(model.version, 3);
  assert.deepEqual(Object.keys(model.digital), ["key"]);
  assert.equal(extra.header.key, key);
  assert.equal(createHash("sha256")
    .update(JSON.stringify({ sources: main.header.sources, packedDigital: extra.header.digital }))
    .update(extra.body).digest("hex"), key);
  assert.ok(mainFile.length < 420 * 1024);
  assert.ok(overlayFile.length < 146 * 1024);
  for (const [id, file] of [["archi", "Lab-archi.frag"], ["mep", "Lab-mep.frag"], ["sensor", "Sensor.frag"]]) {
    assert.equal(model.sources[id], createHash("sha256").update(await asset(file)).digest("hex"));
  }
  assert.equal(model.models.sensor.length, 23);
  assert.ok(overlay.lines.attributes.position.count > 0);
  assert.ok(overlay.ghostMesh.index.count > 0);
});

test("optional data cannot invalidate the room, and mismatched or malformed overlays are rejected", () => {
  assert.throws(() => unpackOverlay(extra.buffer, "f".repeat(64)), /Mismatched/);
  assert.throws(() => unpackOverlay(main.buffer, key), /Unexpected/);
  assert.throws(() => unpackOverlay(extra.buffer.slice(0, -1), key), /Invalid/);
  const bad = structuredClone(extra.header);
  bad.digital.lines.attributes.position[0] = -1;
  assert.throws(() => unpackOverlay(repack("ZBD1", bad, extra.body), key), /span/);
  const room = unpackBim(repack("ZB20", { ...main.header, digital: { key: "broken" } }, main.body));
  assert.equal(room.digital, null);
  assert.equal(room.models.sensor.length, 23);
});

test("v2 single-file caches still work without an overlay request", async () => {
  const digital = structuredClone(extra.header.digital);
  for (const item of Object.values(digital)) {
    for (const entry of Object.values(item.attributes)) entry[0] += main.body.length;
    if (item.index) item.index[0] += main.body.length;
  }
  const body = Buffer.concat([main.body, extra.body]);
  const old = unpackBim(repack("ZB20", { ...main.header, version: 2, bytes: body.length, digital }, body));
  assert.deepEqual(old.digital.lines.attributes.position.array, overlay.lines.attributes.position.array);
  assert.deepEqual(old.digital.ghostMesh.index.array, overlay.ghostMesh.index.array);
  const items = new Map();
  digitalGeometry.set(items, old.digital);
  let calls = 0;
  const read = createOverlaySource(items, () => ++calls, () => ++calls);
  assert.equal(await read(true), old.digital);
  assert.equal(calls, 0);
});

test("native gzip reads the primary and secondary requests separately", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push([url, init.priority]);
    return new Response(url.includes(".bim?") ? mainFile : overlayFile);
  });
  const first = await fetchBim();
  assert.deepEqual(requests, [["./models/fragments/zb202.bim?v=3", "high"]]);
  const next = await fetchOverlay(first.digital.key);
  assert.deepEqual(requests.at(-1), ["./models/fragments/zb202.zbd?v=" + key.slice(0, 16), "low"]);
  assert.deepEqual(next.ghostMesh.index.array, overlay.ghostMesh.index.array);
  await assert.rejects(fetchOverlay("../different"), /Invalid/);
  assert.equal(requests.length, 2);
});

test("a failed speculative read never welds geometry before an explicit use", async () => {
  const items = new Map();
  digitalGeometry.set(items, { key });
  let fetches = 0, rebuilds = 0;
  const read = createOverlaySource(items, async () => { fetches++; throw Error("offline"); }, source => {
    assert.equal(source, items);
    ++rebuilds;
    return overlay;
  });
  assert.equal(await read(), null);
  assert.equal(rebuilds, 0);
  const first = read(true);
  assert.equal(read(true), first);
  assert.equal(await first, overlay);
  assert.equal(await read(), overlay);
  assert.deepEqual([fetches, rebuilds], [1, 1]);
  const missing = createOverlaySource(new Map(), () => ++fetches, () => { throw Error("unavailable"); });
  assert.equal(await missing(true), null);
  assert.equal(fetches, 1);
});

test("the overlay deadline locally recovers once and ignores a stale late completion", async t => {
  let release, deadline, fetches = 0, rebuilds = 0;
  const items = new Map();
  digitalGeometry.set(items, { key });
  const read = createOverlaySource(items, () => {
    ++fetches;
    return new Promise(resolve => { release = resolve; });
  }, () => { ++rebuilds; return overlay; });
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    assert.equal(ms, 700);
    deadline = fn;
    return 0;
  });
  const warm = read();
  const active = read(true);
  await Promise.resolve();
  deadline();
  assert.equal(await active, overlay);
  release({ stale: true });
  await warm;
  assert.equal(await read(true), overlay);
  assert.deepEqual([fetches, rebuilds], [1, 1]);
});

test("offline regeneration on lit geometry matches the complete compiled overlay", () => {
  const items = Object.values(model.models).flat();
  const surface = items[0].meshes[0].geometry;
  const before = surface.attributes.position.array.slice();
  surface.setAttribute("twLight", new THREE.BufferAttribute(new Uint16Array(surface.attributes.position.count * 2), 2, true));
  try {
    const rebuilt = buildDigitalGeometry(items);
    for (const part of ["lines", "ghostMesh"]) {
      assert.deepEqual(rebuilt[part].index?.array, overlay[part].index?.array);
      for (const [name, attr] of Object.entries(overlay[part].attributes)) {
        assert.deepEqual(rebuilt[part].attributes[name].array, attr.array);
      }
    }
    assert.deepEqual(surface.attributes.position.array, before);
    assert.ok(surface.attributes.twLight);
  } finally {
    surface.deleteAttribute("twLight");
  }
});

// Use Three's actual visible traversal. A single invisible group must
// skip the wireframe, ghost triangles and sensor lines before submission.
async function frameHarness(t, name) {
  const saved = new Map();
  function replace(key, value) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable:true, writable:true, value });
  }
  const before = new Set(), after = new Set(), motions = new Set(), pending = new Map();
  let clock = 0, timer = 0;
  const scene = new THREE.Scene();
  const labels = [];
  replace("document", { createElement: () => ({ style:{} }) });
  replace("window", { matchMedia: () => ({ matches:true }) });
  replace("requestAnimationFrame", fn => { pending.set(++timer, fn); return timer; });
  replace("cancelAnimationFrame", id => pending.delete(id));
  replace("performance", { now: () => clock, mark: () => {} });
  replace("overlayViewer", { scene, before, after, motions, camera:new THREE.PerspectiveCamera() });
  const wrapper = `const { scene, before, after, motions, camera } = globalThis.overlayViewer;
    export { scene, camera };
    export const getCanvas = () => ({ clientWidth: 640, clientHeight: 480 });
    export const onBeforeRender = fn => { before.add(fn); return () => before.delete(fn); };
    export const onAfterRender = fn => { after.add(fn); return () => after.delete(fn); };
    export const startAnimation = tag => motions.add(tag), stopAnimation = tag => motions.delete(tag);
    export const requestRender = () => {};`;
  const hooks = modules.registerHooks({
    resolve(id, context, next) {
      if (id !== "./viewer.js" || !context.parentURL.includes("/scene/digital-layer.js")) return next(id, context);
      return { url: "data:text/javascript," + encodeURIComponent(wrapper) + "#" + name, shortCircuit:true };
    },
  });
  t.after(() => {
    hooks.deregister();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    for (const field of ["uRippleRadius", "uRippleFade", "uLensStrength", "uIntroActive"]) shared[field].value = 0;
    shared.uRealRadius.value = shared.uIntroCut.value = 1e5;
  });
  const api = await import("../web/src/twin/scene/digital-layer.js?test=" + name);
  const point = new THREE.Vector3(.5, .1, -3);
  const init = (source, presentation = false) => api.initDigitalLayer({
    source, presentation, topY: 3, sensorAnchors: [{id:"AM308-01", anchor:point}],
    element:{ appendChild: el => labels.push(el) },
  });
  function draw(ms = 0) {
    clock += ms;
    const work = [...pending.values()];
    pending.clear();
    for (const fn of work) fn(clock);
    for (const fn of before) fn();
    const submitted = [];
    scene.traverseVisible(node => { if (node.isLineSegments || node.isMesh) submitted.push(node); });
    for (const fn of after) fn();
    return submitted.length;
  }
  return { api, point, init, draw, labels, motions };
}
const hookTest = { skip: !modules.registerHooks && "Requires synchronous Node module hooks" };

test("normal startup waits for a rendered frame, then stays GPU idle across overlapping gestures", hookTest, async t => {
  const { api, point, init, draw, labels, motions } = await frameHarness(t, "idle");
  const reads = [];
  init(async demand => { reads.push(demand); return overlay; });
  assert.deepEqual(reads, []);
  assert.equal(draw(), 0);
  await turn();
  assert.deepEqual(reads, [false]);
  assert.equal(draw(), 0);
  api.lensStart(point);
  assert.equal(draw(151), 3);
  assert.equal(labels[0].hidden, false);
  assert.equal(motions.size, 0, "a stationary lens needs no continuous redraw");
  api.lensMove(point.clone().addScalar(4));
  assert.equal(draw(), 3);
  assert.equal(labels[0].hidden, true);
  api.ripple(point);
  assert.equal(draw(50), 3);
  assert.equal(labels[0].hidden, false);
  api.lensEnd();
  assert.equal(draw(305), 3, "ripple is still alive after the lens releases");
  api.lensStart(point);
  api.ripple(point);
  assert.equal(draw(700), 3, "lens survives a restarted and completed ripple");
  api.lensEnd();
  draw(50);
  api.lensStart(point);
  assert.equal(draw(160), 3);
  api.lensEnd();
  assert.equal(draw(301), 0);
  assert.equal(labels[0].hidden, true);
  assert.equal(motions.size, 0);
  assert.deepEqual(reads, [false]);
});

test("a first click during download keeps its reveal and installs a single set of drawables", hookTest, async t => {
  const { api, point, init, draw, motions } = await frameHarness(t, "cold");
  const items = new Map();
  digitalGeometry.set(items, { key });
  let release, count = 0;
  init(createOverlaySource(items, () => {
    ++count;
    return new Promise(resolve => { release = resolve; });
  }));
  assert.equal(draw(), 0);
  await turn();
  api.ripple(point);
  assert.equal(draw(650), 1, "sensor lines are already available");
  assert.ok(motions.has("ripple"));
  release(overlay);
  await turn();
  assert.equal(draw(16), 3);
  assert.equal(count, 1);
  assert.equal(draw(450), 0);
  assert.equal(motions.size, 0);
});

test("guided intro requests the layer before drawing and reliably clears it when skipped", hookTest, async t => {
  const { point, init, draw, labels } = await frameHarness(t, "presentation");
  const reads = [];
  await init(async demand => { reads.push(demand); return overlay; }, true);
  assert.deepEqual(reads, [true]);
  shared.uIntroActive.value = 1;
  shared.uIntroCut.value = point.y + .1;
  shared.uRealRadius.value = 0;
  assert.equal(draw(), 3);
  assert.equal(labels[0].hidden, false);
  shared.uIntroActive.value = 0;
  shared.uRealRadius.value = 1e5;
  assert.equal(draw(), 0);
  assert.equal(labels[0].hidden, true);
  assert.deepEqual(reads, [true]);
});

test("a repeat guided tour exposes real surfaces alone and does not block the first frame", hookTest, async t => {
  const { point, init, draw, labels } = await frameHarness(t, "repeat");
  const reads = [];
  init(async demand => { reads.push(demand); return overlay; }, false);
  shared.uIntroCut.value = point.y + .1;
  shared.uIntroActive.value = 1;
  shared.uRealRadius.value = 1e5;
  assert.deepEqual(reads, []);
  assert.equal(draw(), 0);
  await turn();
  assert.deepEqual(reads, [false]);
  assert.equal(draw(), 0);
  assert.equal(labels[0].hidden, true);
  shared.uIntroActive.value = 0;
  assert.equal(draw(), 0);
});

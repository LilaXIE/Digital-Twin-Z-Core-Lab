// After compile-bim.mjs, run "node scripts/bake-room.mjs" to update the optional
// local IBL and two-channel light field. --check validates it without tracing.
// Only light coordinates and irradiance are emitted, never replacement meshes.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { availableParallelism } from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import assert from "node:assert/strict";
import { Box3, Vector3 } from "three";
import { unpackBim } from "../web/src/twin/scene/model-binary.js";
import { decodeRoom, roomMeshes, roomSignature, ROOM_VERSION, PROBE_SIZE } from "../web/src/twin/scene/room-atlas.js";
import { makeTracer, boundaryKind } from "./room-tracer.mjs";
import { bakeProbe } from "./room-probe.mjs";

const root = new URL("../web/public/models/fragments/", import.meta.url);
const preview = process.argv.includes("--preview");
const output = preview ? new URL("../.cache/room-preview.zbl", import.meta.url) : new URL("zb202.zbl", root);
const unpack = compressed => {
  const data = gunzipSync(compressed);
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.length);
};
const { models } = unpackBim(unpack(await readFile(new URL("zb202.bim", root))));
const items = Object.values(models).flat();
const meshes = roomMeshes(items);
const width = 1024;
const samples = preview ? 12 : 120;
const clamp = (v, min, max) => Math.max(min, Math.min(v, max));
const room = new Box3();
for (const { geometry, key } of meshes) if (key === "floor") room.union(geometry.boundingBox);
const eye = room.getCenter(new Vector3()).setY(room.max.y + 1.64);

function sourceHash() {
  const hash = createHash("sha256");
  for (const { id, geometry: g } of meshes) {
    hash.update(id).update(g.attributes.position.array).update(g.attributes.normal.array).update(g.index.array);
  }
  return hash.digest("hex");
}

// Group coplanar faces without changing even one index. Use light maps for the
// major orthogonal surfaces; curved fittings receive interpolated vertex light.
function unwrap({ key, geometry: g }, meshIndex, charts) {
  if (["grating", "glass", "sensorPlastic", "sensorGlass"].includes(key)) return null;
  const p = g.attributes.position.array, n = g.attributes.normal.array;
  const groups = new Map(), assigned = [];
  for (let i = 0; i < p.length; i += 3) {
    const axis = [0, 1, 2].find(k => Math.abs(n[i + k]) >= 0.999999);
    if (axis === undefined) continue;
    const sign = Math.sign(n[i + axis]), level = p[i + axis];
    const id = [axis, sign, Math.round(level * 10000)].join("-");
    if (!groups.has(id)) groups.set(id, {
      axis, sign, level, u: (axis + 1) % 3, v: (axis + 2) % 3, meshIndex,
      minU: Infinity, maxU: -Infinity, minV: Infinity, maxV: -Infinity,
      vertices: [], area: 0, mixed: false,
    });
    const c = groups.get(id);
    c.minU = Math.min(c.minU, p[i + c.u]); c.maxU = Math.max(c.maxU, p[i + c.u]);
    c.minV = Math.min(c.minV, p[i + c.v]); c.maxV = Math.max(c.maxV, p[i + c.v]);
    c.vertices.push(i / 3);
    assigned[i / 3] = c;
  }
  for (let i = 0; i < g.index.count; i += 3) {
    const a = g.index.getX(i), b = g.index.getX(i + 1), d = g.index.getX(i + 2);
    const c = assigned[a];
    if (!c || c !== assigned[b] || c !== assigned[d]) {
      for (const k of [a, b, d]) if (assigned[k]) assigned[k].mixed = true;
      continue;
    }
    const { u, v } = c;
    c.area += 0.5 * Math.abs((p[3*b+u] - p[3*a+u]) * (p[3*d+v] - p[3*a+v]) -
      (p[3*d+u] - p[3*a+u]) * (p[3*b+v] - p[3*a+v]));
  }
  for (const c of groups.values()) {
    const w = c.maxU - c.minU, h = c.maxV - c.minV;
    if (c.mixed || c.area < 0.025 || c.area < 0.24 * w * h || Math.min(w, h) < 0.015) continue;
    const tabletop = key === "hplWhite" && c.axis === 1 && c.sign > 0;
    const inside = c.sign !== Math.sign(c.level - eye.getComponent(c.axis));
    const density = tabletop ? 64 : key === "floor" && c.axis === 1 && c.sign > 0 ? 60 :
      key === "wallPaint" ? (inside ? 32 : 12) :
      key === "floor" ? 12 : key === "tvBlack" ? 26 : 42;
    const scale = preview ? density / 3 : density;
    c.w = Math.ceil(w * scale) + 1; c.h = Math.ceil(h * scale) + 1;
    charts.push(c);
  }
  return new Int16Array(2 * g.attributes.position.count);
}

function layout(charts) {
  charts.sort((a,b) => b.h - a.h);
  let x = 1, y = 1, row = 0;
  for (const c of charts) {
    assert.ok(c.w + 2 <= width);
    if (x + c.w + 1 > width) { x = 1; y += row + 2; row = 0; }
    c.x = x; c.y = y; x += c.w + 2; row = Math.max(row, c.h);
  }
  const height = y + row + 1;
  assert.ok(height <= 4096);
  return height;
}

function collectPoints(charts, coords, height) {
  // Each point carries a world position and a unit surface normal.
  const capacity = width * height + coords.reduce((sum, a) => sum + (a?.length || 0) / 2, 0);
  const data = new Float32Array(6 * capacity);
  const receivers = new Uint8Array(capacity);
  let count = 0;
  for (const c of charts) {
    const p = meshes[c.meshIndex].geometry.attributes.position.array, uv = coords[c.meshIndex];
    const w = c.maxU - c.minU, h = c.maxV - c.minV;
    for (const i of c.vertices) {
      const u = (p[3 * i + c.u] - c.minU) / w, v = (p[3 * i + c.v] - c.minV) / h;
      uv[2 * i] = Math.round(32767 * (c.x + 0.5 + (c.w - 1) * u) / width);
      uv[2 * i + 1] = Math.round(32767 * (c.y + 0.5 + (c.h - 1) * v) / height);
    }
    c.offset = count;
    receivers.fill(boundaryKind(meshes[c.meshIndex].key), count, count + c.w * c.h);
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) {
      data[6 * count + c.u] = c.minU + clamp(w * x / (c.w - 1), 0.001, w - 0.001);
      data[6 * count + c.v] = c.minV + clamp(h * y / (c.h - 1), 0.001, h - 0.001);
      data[6 * count + c.axis] = c.level;
      data[6 * count + 3 + c.axis] = c.sign;
      count++;
    }
  }
  const vertices = [];
  for (const [j, uv] of coords.entries()) {
    if (!uv) continue;
    const { position, normal } = meshes[j].geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      if (uv[2 * i]) continue;
      data.set(position.array.subarray(i * 3, i * 3 + 3), count * 6);
      data.set(normal.array.subarray(i * 3, i * 3 + 3), count * 6 + 3);
      receivers[count] = boundaryKind(meshes[j].key);
      vertices.push({ uv, index: i * 2, offset: count++ });
    }
  }
  return { data: data.slice(0, 6 * count), receivers, vertices };
}

async function trace(data, receivers) {
  const output = new Float32Array(data.length / 3);
  const workers = Math.min(6, Math.max(1, availableParallelism() - 2));
  const chunk = Math.ceil(data.length / 6 / workers);
  await Promise.all(Array.from({ length: workers }, (_, i) => new Promise((resolve, reject) => {
    const start = i * chunk, input = data.slice(6 * start, 6 * (start + chunk));
    const kinds = receivers.slice(start, start + chunk);
    const worker = new Worker(new URL(import.meta.url), { workerData: { input, kinds }, transferList: [input.buffer, kinds.buffer] });
    worker.once("message", values => { output.set(values, start * 2); resolve(); });
    worker.once("error", reject);
    worker.once("exit", code => { if (code) reject(Error("Tracing worker " + code)); });
  })));
  return output;
}

function image(charts, vertices, values, height) {
  const pixels = new Uint8Array(2 * width * height);
  // Filter within each chart only. Keep contact shadows sharp, but denoise
  // indirect luminaire samples with a wider separable kernel.
  for (const { x, y, w, h, offset } of charts) {
    for (const channel of [0, 1]) {
      const kernel = channel ? [1, 8, 28, 56, 70, 56, 28, 8, 1] : [1, 4, 6, 4, 1];
      const norm = kernel.reduce((a, b) => a + b, 0);
      const tmp = new Float32Array(w * h);
      for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) {
        for (let k = 0; k < kernel.length; k++) {
          const u = clamp(j + k - (kernel.length >> 1), 0, w - 1);
          tmp[i * w + j] += kernel[k] * values[2 * (offset + i * w + u) + channel] / norm;
        }
      }
      for (let i = -1; i <= h; i++) for (let j = -1; j <= w; j++) {
        let val = 0;
        for (let k = 0; k < kernel.length; k++) {
          const v = clamp(clamp(i, 0, h - 1) + k - (kernel.length >> 1), 0, h - 1);
          val += kernel[k] * tmp[v * w + clamp(j, 0, w - 1)] / norm;
        }
        pixels[2 * ((y + i) * width + x + j) + channel] = Math.min(255, 3 * Math.round(85 * val));
      }
    }
  }
  for (const { uv, index, offset } of vertices) {
    // Negative X denotes direct vertex light, positive X is an atlas coordinate.
    uv[index] = -Math.max(1, 2047 * Math.round(16 * values[2 * offset]));
    uv[index + 1] = 2047 * Math.round(16 * values[2 * offset + 1]);
  }
  for (let i = pixels.length - 1; i >= 2; i--) pixels[i] -= pixels[i - 2];
  return pixels;
}

function check(file) {
  const { header, attrs } = decodeRoom(unpack(file), items);
  assert.equal(header.sha256, sourceHash(), "Re-bake after a BIM change");
  assert.equal(header.lamps, 6);
  assert.equal(header.samples, samples);
  for (const { geometry, values } of attrs) {
    for (let i = 0; i < geometry.index.count; i += 3) {
      const sign = j => Math.sign(values[2 * geometry.index.getX(i + j)]);
      assert.ok(sign(0) !== 0 && sign(0) === sign(1) && sign(1) === sign(2), "Invalid chart seam");
    }
  }
  console.info("Verified", attrs.length, "mesh buffers,", header.lamps, "emitters,", file.length, "gzip bytes");
}

async function bake() {
  console.time("Bake");
  const charts = [];
  const coords = meshes.map((m, i) => unwrap(m, i, charts));
  const height = layout(charts);
  const { data, receivers, vertices } = collectPoints(charts, coords, height);
  console.info(charts.length, "charts,", width, "×", height, "texels,", data.length / 6, "samples at", samples, "rays each");
  const task = trace(data, receivers);
  const tracer = makeTracer(items);
  const probe = bakeProbe(tracer, eye);
  const pixels = image(charts, vertices, await task, height);
  const meta = Buffer.from(JSON.stringify({
    version: ROOM_VERSION, signature: roomSignature(meshes), sha256: sourceHash(), width, height, lamps: tracer.lamps.length, samples,
    probe: PROBE_SIZE, eye: eye.toArray(), min: [room.min.x, room.max.y, room.min.z],
    max: [room.max.x, tracer.lamps[0].y, room.max.z],
    meshes: meshes.map(({ id }, i) => ({ id, lit: !!coords[i] })),
  }));
  const header = Buffer.alloc((meta.length + 5) & ~1);
  header.writeUInt32LE(meta.length);
  meta.copy(header, 4);
  const file = gzipSync(Buffer.concat([header, ...coords.filter(Boolean).map(a => Buffer.from(a.buffer)), probe, pixels]), { level: 9 });
  check(file);
  if (preview) await mkdir(new URL(".", output), { recursive: true });
  await writeFile(output, file);
  console.timeEnd("Bake");
}

if (!isMainThread) {
  const { input, kinds } = workerData;
  const values = new Float32Array(input.length / 3);
  const tracer = makeTracer(items);
  for (let i = 0; i < input.length / 6; i++) {
    const p = i * 6;
    const cell = Math.round(1024 * input[p]) + 8192 * Math.round(1024 * input[p+1]) + 104729 * Math.round(1024 * input[p+2]);
    const seed = (Math.imul(cell, 0x9e3779b9) >>> 0) / 4294967296;
    values.set(tracer.irradiance(input[p], input[p+1], input[p+2], input[p+3], input[p+4], input[p+5], seed, samples, kinds[i]), i * 2);
  }
  parentPort.postMessage(values, [values.buffer]);
} else if (process.argv.includes("--check")) check(await readFile(output));
else await bake();

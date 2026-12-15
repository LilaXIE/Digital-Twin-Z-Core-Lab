// Run "node scripts/compile-bim.mjs" after regenerating the three .frag sources or
// changing the IFC-to-display mapping. Add --check for a read-only freshness test.
// The source assets remain usable independently.
import { readFile, writeFile } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { gzipSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { FragmentsModels } from "@thatopen/fragments";
import { MODELS } from "../web/src/twin/scene/model-loader.js";
import { extractModel } from "../web/src/twin/scene/model-geometry.js";
import { buildDigitalGeometry } from "../web/src/twin/scene/digital-layer.js";
import { camera } from "../web/src/twin/scene/viewer.js";
import { unpackBim, unpackOverlay } from "../web/src/twin/scene/model-binary.js";
import { registry } from "../web/src/twin/data/devices.js";
import assert from "node:assert/strict";

// Use the same Fragments worker and scene coordinates as the web client.
globalThis.window = { innerWidth: 1920, innerHeight: 1080, screen: { width: 1920, height: 1080 }, devicePixelRatio: 1 };
globalThis.Worker = class extends Worker {
  constructor() {
    const source = `import { parentPort } from "node:worker_threads";
      import "${import.meta.resolve("@thatopen/fragments/worker")}";
      parentPort.on("message", data => globalThis.onmessage({ data }));`;
    super(new URL("data:text/javascript," + encodeURIComponent(source)));
  }
};
const root = new URL("../web/public/", import.meta.url);
const fragments = new FragmentsModels("node");
const models = {};
const instances = new WeakMap();
const sources = {};
const checksum = (bytes) => createHash("sha256").update(bytes).digest("hex");
console.time("Extract original display geometry");
try {
  for (const { id, url } of MODELS) {
    const raw = await readFile(new URL(url, root));
    sources[id] = checksum(raw);
    const model = await fragments.load(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), { modelId: id, camera });
    await fragments.update(true);
    models[id] = await extractModel(fragments.editor, model, instances);
    if (!models[id].length || models[id].some(item => !item.guid)) throw Error(`Incomplete: ${id}`);
    console.info(id, models[id].length, "components", models[id].flatMap(item => item.meshes).length, "meshes");
  }
} finally {
  await fragments.dispose();
}
console.timeEnd("Extract original display geometry");
console.time("Weld & build digital edges");
const digital = buildDigitalGeometry(Object.values(models).flat());
console.timeEnd("Weld & build digital edges");

// Keep every IEEE-754 bit. All arrays begin at four-byte boundaries, so the
// browser can create typed views on one inflated buffer without parsing floats.
let length = 0;
const blocks = [];
const shared = new Map();
function pack(array) {
  const digest = checksum(array);
  if (shared.has(digest)) return [shared.get(digest), array.length, array.BYTES_PER_ELEMENT];
  const offset = length;
  shared.set(digest, offset);
  const size = array.byteLength;
  blocks.push(Buffer.from(array.buffer, array.byteOffset, size));
  const pad = (4 - size % 4) % 4;
  if (pad) blocks.push(Buffer.alloc(pad));
  length += size + pad;
  return [offset, array.length, array.BYTES_PER_ELEMENT];
}
// Keep a single local-space mesh for every repeated family. The same IFC
// transforms, normal conversion and UV projection as the fallback are applied
// on read. The verification below compares every output array bit for bit.
function packIndex(index) {
  // Small signed steps, kept modulo the index width. Unsigned typed arrays
  // recover the original stream without changing order or triangle winding.
  const differences = index.map((value,i) => value - (index[i-1] ?? 0));
  return [...pack(differences), 1];
}
function sourcePart({ data, modelMatrix }) {
  const { positions, normals, indices, transform } = data;
  const signed = normals?.length && normals.every(n => Number.isInteger(n) && n >= -32768 && n <= 32767);
  const compact = indices.every(i => i >= 0 && i < 65536);
  return {
    positions: pack(new Float32Array(positions)),
    normals: normals?.length ? pack(signed ? new Int16Array(normals) : new Float64Array(normals)) : null,
    indices: packIndex(compact ? new Uint16Array(indices) : new Uint32Array(indices)),
    matrix: modelMatrix.clone().multiply(transform).toArray(),
  };
}
function geometry(g) {
  if (!g.boundingBox) g.computeBoundingBox();
  if (!g.boundingSphere) g.computeBoundingSphere();
  const { min, max } = g.boundingBox;
  const { center, radius } = g.boundingSphere;
  const instance = instances.get(g);
  const attributes = {};
  if (!instance) for (const [name, attribute] of Object.entries(g.attributes)) {
    if (!(attribute.array instanceof Float32Array)) throw Error(`Unsupported attribute ${name}`);
    attributes[name] = [...pack(attribute.array), attribute.itemSize];
  }
  return {
    ...(instance ? { parts: instance.parts.map(sourcePart), scale:instance.scale } : { attributes }),
    index: g.index && (!instance || g.groups.length) ? packIndex(g.index.array) : null, groups: g.groups,
    bounds: [...min, ...max, ...center, radius],
  };
}
const packedModels = {};
for (const [id, records] of Object.entries(models)) {
  packedModels[id] = records.map(({ meshes, ...item }) => ({
    ...item,
    meshes: meshes.map(mesh => ({ ...mesh, geometry: geometry(mesh.geometry) })),
  }));
}
// Separate address spaces. An overlay cannot borrow an array from the
// main buffer, even when two spans happen to have the same contents.
const modelBytes = length;
const modelBlocks = blocks.splice(0);
shared.clear();
length = 0;
const packedDigital = { lines: geometry(digital.lines), ghostMesh: digital.ghostMesh ? geometry(digital.ghostMesh) : null };
const key = checksum(Buffer.concat([Buffer.from(JSON.stringify({ sources, packedDigital })), ...blocks]));
function encode(name, magic, manifest, buffers) {
  const header = Buffer.from(JSON.stringify(manifest));
  const prefix = Buffer.alloc(8);
  prefix.write(magic);
  prefix.writeUInt32LE(header.length, 4);
  const payload = Buffer.concat([prefix, header, Buffer.alloc((4 - header.length % 4) % 4), ...buffers]);
  const packed = gzipSync(payload, { level: 9 });
  console.info(name, payload.length, "raw bytes,", packed.length, "gzip bytes");
  return { name, packed, payload };
}
const main = encode("zb202.bim", "ZB20", {
  version: 3, sources, models: packedModels, digital: { key }, bytes: modelBytes,
}, modelBlocks);
const overlay = encode("zb202.zbd", "ZBD1", { version: 1, key, digital: packedDigital, bytes: length }, blocks);
const decode = ({ packed }) => new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
console.time("Decode precomputed geometry");
const actual = unpackBim(await decode(main));
console.timeEnd("Decode precomputed geometry");
const actualDigital = unpackOverlay(await decode(overlay), actual.digital.key);
function verifyGeometry(original, copy) {
  assert.deepEqual(copy.index?.array, original.index?.array);
  for (const [key, attribute] of Object.entries(original.attributes)) {
    assert.deepEqual(copy.attributes[key].array, attribute.array);
    assert.equal(copy.attributes[key].itemSize, attribute.itemSize);
  }
  assert.deepEqual(copy.boundingBox, original.boundingBox);
  assert.deepEqual(copy.boundingSphere, original.boundingSphere);
  assert.deepEqual(copy.groups, original.groups);
}
for (const [id, records] of Object.entries(models)) {
  for (const [i, { meshes, ...record }] of records.entries()) {
    const { meshes: copies, ...copy } = actual.models[id][i];
    assert.deepEqual(record, copy);
    assert.equal(meshes.length, copies.length);
    meshes.forEach(({ geometry, ...metadata }, j) => {
      const { geometry: decoded, ...decodedMetadata } = copies[j];
      assert.deepEqual(metadata, decodedMetadata);
      verifyGeometry(geometry, decoded);
    });
  }
}
verifyGeometry(digital.lines, actualDigital.lines);
if (digital.ghostMesh) verifyGeometry(digital.ghostMesh, actualDigital.ghostMesh);
const byGuid = new Set(actual.models.sensor.map(item => item.guid));
const sensors = registry.devices.filter(device => device.sensorGuid);
for (const device of sensors) assert.ok(byGuid.has(device.sensorGuid), `Missing IFC binding for ${device.id}`);
console.info(`Matched all ${sensors.length} sensor bindings and verified all geometry buffers.`);
for (const { name, payload, packed } of [overlay, main]) {
  const output = new URL("models/fragments/" + name, root);
  if (process.argv.includes("--check")) {
    assert.ok(gunzipSync(await readFile(output)).equals(payload), "Stale " + name + ". Run node scripts/compile-bim.mjs");
  } else {
    await writeFile(output, packed);
  }
}

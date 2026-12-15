// Geometry arrays are immutable on the display path. Identical index and normal
// blocks (notably the 23 sensor housings) share backing storage in the package.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { boxProjectUvs, geometryFromMeshData } from "./model-geometry.js";

export const digitalGeometry = new WeakMap();

function decoder(buffer, magic) {
  const view = new DataView(buffer);
  if (view.getUint32(0) !== magic) throw Error("Unexpected BIM package");
  const length = view.getUint32(4, true);
  if (length > buffer.byteLength - 8) throw Error("Invalid BIM header");
  const start = (length + 11) & ~3;
  const manifest = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
  if (buffer.byteLength !== start + manifest.bytes) throw Error("Invalid BIM package");

  const identity = new THREE.Matrix4();
  function typed([offset, size, width, delta], kind) {
    const Type = kind === "position" ? Float32Array : kind === "normal" ?
      (width === 2 ? Int16Array : Float64Array) : width === 2 ? Uint16Array : Uint32Array;
    if (width !== Type.BYTES_PER_ELEMENT || !Number.isSafeInteger(offset) || !Number.isSafeInteger(size) ||
        offset < 0 || size <= 0 || offset + size * width > manifest.bytes) throw Error("Invalid BIM mesh span");
    // Double-precision normals are uncommon. Their offset may be four-byte aligned.
    if ((start + offset) % width) return new Type(buffer.slice(start + offset, start + offset + size * width));
    const view = new Type(buffer, start + offset, size);
    if (kind !== "index" || !delta) return view;
    // Several components may share this packed span. Decode into a private
    // array so a second reference never accumulates an already decoded index.
    const values = view.slice();
    for (let j = 1; j < size; ++j) values[j] += values[j-1];
    return values;
  }
  function geometry({ attributes = {}, index, groups, bounds, parts, scale }) {
    const instances = parts?.map(part => geometryFromMeshData({
      positions: typed(part.positions, "position"),
      normals: part.normals && typed(part.normals, "normal"),
      indices: typed(part.indices, "index"),
      transform: new THREE.Matrix4().fromArray(part.matrix),
    }, identity));
    const result = !instances ? new THREE.BufferGeometry() : instances.length === 1 ?
      instances[0] : mergeGeometries(instances, false);
    if (instances) boxProjectUvs(result, scale);
    for (const [name, [offset, size, width, stride]] of Object.entries(attributes)) {
      if (!Number.isInteger(stride) || stride < 1 || size % stride !== 0) throw Error("Invalid BIM attribute");
      const data = typed([offset, size, width], "position");
      result.setAttribute(name, new THREE.BufferAttribute(data, stride));
    }
    if (index) {
      result.setIndex(new THREE.BufferAttribute(typed(index, "index"), 1));
    }
    result.groups = groups;
    const point = (offset) => new THREE.Vector3().fromArray(bounds, offset);
    result.boundingBox = new THREE.Box3(point(0), point(3));
    result.boundingSphere = new THREE.Sphere(point(6), bounds[9]);
    return result;
  }
  return { manifest, geometry };
}

const validKey = key => typeof key === "string" && /^[a-f0-9]{64}$/.test(key);

export function unpackBim(buffer) {
  const { manifest, geometry } = decoder(buffer, 0x5a423230); // ZB20
  if (![1, 2, 3].includes(manifest.version)) throw Error("Unknown BIM version");
  const { models, digital } = manifest;
  for (const id of ["archi", "mep", "sensor"]) {
    if (!models[id]?.length) throw Error(`Missing model ${id}`);
    for (const item of models[id]) {
      if (item.modelId !== id || !item.guid || !item.meshes.length) throw Error("Incomplete BIM component");
      for (const mesh of item.meshes) mesh.geometry = geometry(mesh.geometry);
    }
  }
  // Older caches contain the complete digital layer in this file.
  if (manifest.version < 3) {
    digital.lines = geometry(digital.lines);
    if (digital.ghostMesh) digital.ghostMesh = geometry(digital.ghostMesh);
  } else {
    // A bad optional reference must not cause a second download of the BIM.
    manifest.digital = validKey(digital?.key) ? { key: digital.key } : null;
  }
  return manifest;
}

export function unpackOverlay(buffer, key) {
  const { manifest, geometry } = decoder(buffer, 0x5a424431); // ZBD1
  if (manifest.version !== 1 || !validKey(key) || manifest.key !== key) throw Error("Mismatched BIM overlay");
  const { lines, ghostMesh } = manifest.digital;
  function readOverlayMesh(spec, primitive) {
    if (spec.parts || spec.attributes?.position?.[3] !== 3) throw Error("Invalid BIM overlay mesh");
    const mesh = geometry(spec);
    const vertices = mesh.attributes.position;
    const count = mesh.index?.count ?? vertices.count;
    if (!count || count % primitive || mesh.index?.array.some(i => i >= vertices.count) ||
        !vertices.array.every(Number.isFinite)) throw Error("Invalid BIM overlay topology");
    return mesh;
  }
  return { lines: readOverlayMesh(lines, 2), ghostMesh: ghostMesh ? readOverlayMesh(ghostMesh, 3) : null };
}

async function fetchPackage(url, priority, timeout) {
  if (!globalThis.DecompressionStream) throw Error("No native gzip support");
  const response = await fetch(url, { priority, signal: AbortSignal.timeout(timeout) });
  if (!response.ok || !response.body) throw Error(`BIM package HTTP ${response.status}`);
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

export async function fetchBim() {
  return unpackBim(await fetchPackage("./models/fragments/zb202.bim?v=3", "high", 12000));
}

export async function fetchOverlay(key, priority = "low") {
  if (!validKey(key)) throw Error("Invalid BIM overlay key");
  const url = "./models/fragments/zb202.zbd?v=" + key.slice(0, 16);
  return unpackOverlay(await fetchPackage(url, priority, 4500), key);
}

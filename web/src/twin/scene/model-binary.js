// Geometry arrays are immutable on the display path. Identical index and normal
// blocks (notably the 23 sensor housings) share backing storage in the package.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { boxProjectUvs, geometryFromMeshData } from "./model-geometry.js";

export const digitalGeometry = new WeakMap();

export function unpackBim(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0) !== 0x5a423230) throw Error("Unexpected BIM package");
  const length = view.getUint32(4, true);
  const start = (length + 11) & ~3;
  const manifest = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
  if (![1, 2].includes(manifest.version) || buffer.byteLength !== start + manifest.bytes) throw Error("Invalid BIM package");

  const identity = new THREE.Matrix4();
  function typed([offset, size, width, delta], kind) {
    const Type = kind === "position" ? Float32Array : kind === "normal" ?
      (width === 2 ? Int16Array : Float64Array) : width === 2 ? Uint16Array : Uint32Array;
    if (width !== Type.BYTES_PER_ELEMENT || offset < 0 || size <= 0 || offset + size * width > manifest.bytes) throw Error("Invalid BIM mesh span");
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
    for (const [name, [offset, size, , stride]] of Object.entries(attributes)) {
      result.setAttribute(name, new THREE.BufferAttribute(new Float32Array(buffer, start + offset, size), stride));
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
  const { models, digital } = manifest;
  for (const id of ["archi", "mep", "sensor"]) {
    if (!models[id]?.length) throw Error(`Missing model ${id}`);
    for (const item of models[id]) {
      if (item.modelId !== id || !item.guid || !item.meshes.length) throw Error("Incomplete BIM component");
      for (const mesh of item.meshes) mesh.geometry = geometry(mesh.geometry);
    }
  }
  digital.lines = geometry(digital.lines);
  if (digital.ghostMesh) digital.ghostMesh = geometry(digital.ghostMesh);
  return manifest;
}

export async function fetchBim() {
  if (!globalThis.DecompressionStream) throw Error("No native gzip support");
  const response = await fetch("./models/fragments/zb202.bim?v=2", {
    priority: "high", signal: AbortSignal.timeout(12000),
  });
  if (!response.ok || !response.body) throw Error(`BIM package HTTP ${response.status}`);
  const bytes = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  return unpackBim(bytes);
}

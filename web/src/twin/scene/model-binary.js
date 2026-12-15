// Geometry arrays are immutable on the display path. Identical index and normal
// blocks (notably the 23 sensor housings) share backing storage in the package.
import * as THREE from "three";

export const digitalGeometry = new WeakMap();

export function unpackBim(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0) !== 0x5a423230) throw Error("Unexpected BIM package");
  const length = view.getUint32(4, true);
  const start = (length + 11) & ~3;
  const manifest = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
  if (manifest.version !== 1 || buffer.byteLength !== start + manifest.bytes) throw Error("Invalid BIM package");

  function geometry({ attributes, index, groups, bounds }) {
    const result = new THREE.BufferGeometry();
    for (const [name, [offset, size, , stride]] of Object.entries(attributes)) {
      result.setAttribute(name, new THREE.BufferAttribute(new Float32Array(buffer, start + offset, size), stride));
    }
    if (index) {
      const [offset, size, width] = index;
      const ArrayType = width === 2 ? Uint16Array : Uint32Array;
      result.setIndex(new THREE.BufferAttribute(new ArrayType(buffer, start + offset, size), 1));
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
  const response = await fetch("./models/fragments/zb202.bim", {
    priority: "high", signal: AbortSignal.timeout(12000),
  });
  if (!response.ok || !response.body) throw Error(`BIM package HTTP ${response.status}`);
  const bytes = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  return unpackBim(bytes);
}

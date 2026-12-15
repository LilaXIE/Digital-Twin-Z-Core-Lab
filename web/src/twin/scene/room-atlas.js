// Shared by the offline baker, the renderer and the release check. The static
// lighting never modifies positions, normals, BIM groups or picking geometry.
import * as THREE from "three";

export const ROOM_VERSION = 1;
export const PROBE_SIZE = 128;
export const PROBE_WIDTH = 3 * PROBE_SIZE;
export const PROBE_HEIGHT = 4 * PROBE_SIZE;
export const roomMeshes = items => [...items].flatMap(item => item.meshes.map(mesh => ({
  id: [item.guid, mesh.userData.key, mesh.geometry.attributes.position.count, mesh.geometry.index.count].join("/"),
  key: mesh.userData.key, geometry: mesh.geometry,
})));

// The same GUID and vertex count can survive a moved wall. Reject a stale
// atlas even in that case. Release checks additionally compare full SHA-256.
export function roomSignature(meshes) {
  let hash = 2166136261;
  for (const { geometry: g } of meshes) {
    for (const attribute of [g.attributes.position, g.attributes.normal, g.index]) {
      const a = attribute.array;
      const bits = a instanceof Float32Array ? new Uint32Array(a.buffer, a.byteOffset, a.length) : a;
      for (let i = 0; i < bits.length; i++) hash = Math.imul(hash ^ bits[i], 16777619);
    }
  }
  return hash >>> 0;
}

export function roomProbe(samples) {
  // Three r185 expects a prefiltered cubeUV texture. A neutral half-float
  // placeholder of the SAME layout keeps the first frame and shader keys stable.
  const lookup = new Uint16Array(256);
  for (let i = 0; i < 256; i++) lookup[i] = THREE.DataUtils.toHalfFloat((i / 90) ** 3);
  const data = new Uint16Array(PROBE_WIDTH * PROBE_HEIGHT * 4);
  if (samples) {
    for (let i = 0; i < samples.length; i++) {
      const v = lookup[samples[i]];
      const p = 4 * i;
      data[p] = data[p + 1] = data[p + 2] = v;
      data[p + 3] = 0x3c00;
    }
  } else data.fill(lookup[84]);
  const map = new THREE.DataTexture(data, PROBE_WIDTH, PROBE_HEIGHT, THREE.RGBAFormat, THREE.HalfFloatType);
  map.mapping = THREE.CubeUVReflectionMapping;
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export function decodeRoom(buffer, items) {
  const headerLength = new DataView(buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength)));
  const meshes = roomMeshes(items);
  if (header.version !== ROOM_VERSION || header.probe !== PROBE_SIZE || header.meshes.length !== meshes.length ||
      header.signature !== roomSignature(meshes) ||
      !meshes.every((mesh, i) => mesh.id === header.meshes[i].id)) throw Error("Room lighting and BIM differ");
  let pos = (4 + headerLength + 1) & ~1;
  const attrs = [];
  for (const [i, { geometry }] of meshes.entries()) {
    if (!header.meshes[i].lit) continue;
    const values = new Int16Array(buffer, pos, 2 * geometry.attributes.position.count);
    attrs.push({ geometry, values });
    pos += values.byteLength;
  }
  const samples = new Uint8Array(buffer, pos, PROBE_WIDTH * PROBE_HEIGHT);
  pos += samples.byteLength;
  const { width, height } = header;
  if (!(width > 0 && height > 0 && width <= 4096 && height <= 4096) ||
      buffer.byteLength !== pos + 2 * width * height) throw Error("Invalid room lighting");
  const image = new Uint8Array(buffer, pos);
  // Restore horizontally differenced texels in-place. This keeps the map small
  // during transfer and avoids browser image colour conversions.
  for (let i = 2; i < image.length; i++) image[i] += image[i - 2];
  const atlas = new THREE.DataTexture(image, width, height, THREE.RGFormat);
  atlas.minFilter = atlas.magFilter = THREE.LinearFilter;
  atlas.needsUpdate = true;
  return { header, attrs, atlas, probe: roomProbe(samples) };
}

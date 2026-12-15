// Identical BIM geometry pipeline for the offline compiler and the live .frag fallback.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { materialKeyFor, UV_SCALE } from "./materials.js";

const readable = (value) => {
  while (value && typeof value === "object" && "value" in value) value = value.value;
  return value === null || value === undefined ? "" : String(value);
};

// World-space box projection: the dominant normal axis picks the plane for the UVs.
export function boxProjectUvs(geometry, scale) {
  const position = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i += 1) {
    const nx = Math.abs(normal.getX(i)), ny = Math.abs(normal.getY(i)), nz = Math.abs(normal.getZ(i));
    const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
    if (ny >= nx && ny >= nz) { uv[i * 2] = x * scale; uv[i * 2 + 1] = z * scale; }
    else if (nx >= nz) { uv[i * 2] = z * scale; uv[i * 2 + 1] = y * scale; }
    else { uv[i * 2] = x * scale; uv[i * 2 + 1] = y * scale; }
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

export function geometryFromMeshData(data, modelMatrix) {
  if (!data.positions?.length || !data.indices?.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(data.positions), 3));
  if (data.normals?.length) {
    const normals = new Float32Array(data.normals.length);
    for (let i = 0; i < normals.length; i += 1) normals[i] = data.normals[i] / 32767;
    geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  }
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  const matrix = new THREE.Matrix4().multiplyMatrices(modelMatrix, data.transform);
  geometry.applyMatrix4(matrix);
  if (!data.normals?.length) geometry.computeVertexNormals();
  else {
    const normal = geometry.attributes.normal;
    const v = new THREE.Vector3();
    for (let i = 0; i < normal.count; i += 1) { v.fromBufferAttribute(normal, i).normalize(); normal.setXYZ(i, v.x, v.y, v.z); }
  }
  return geometry;
}

// Lamps get a separate emissive lens: the downward-facing faces at the bottom of the fixture.
function splitLampLens(geometry) {
  const index = geometry.index;
  const position = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  geometry.computeBoundingBox();
  const bottom = geometry.boundingBox.min.y;
  const lens = [];
  const frame = [];
  const n = new THREE.Vector3();
  for (let t = 0; t < index.count; t += 3) {
    const a = index.getX(t), b = index.getX(t + 1), c = index.getX(t + 2);
    n.set(normal.getX(a) + normal.getX(b) + normal.getX(c), normal.getY(a) + normal.getY(b) + normal.getY(c), normal.getZ(a) + normal.getZ(b) + normal.getZ(c)).normalize();
    const y = (position.getY(a) + position.getY(b) + position.getY(c)) / 3;
    (n.y < -0.8 && y - bottom < 0.03 ? lens : frame).push(a, b, c);
  }
  geometry.setIndex(frame.concat(lens));
  geometry.clearGroups();
  geometry.addGroup(0, frame.length, 0);
  geometry.addGroup(frame.length, lens.length, 1);
  return lens.length > 0;
}

export async function extractModel(editor, model, instances = null) {
  const originals = instances && new WeakMap();
  const modelId = model.modelId;
  const localIds = await model.getItemsIdsWithGeometry();
  const categories = await model.getItemsOfCategories([/.*/]);
  const categoryOf = new Map();
  for (const [category, ids] of Object.entries(categories)) for (const id of ids) categoryOf.set(id, category);
  const [guids, attributes, elements, geometries] = await Promise.all([
    model.getGuidsByLocalIds(localIds),
    Promise.all(localIds.map((id) => model.getItem(id).getAttributes().catch(() => null))),
    editor.getElements(model.modelId, localIds).catch(() => []),
    model.getItemsGeometry(localIds),
  ]);
  const elementOf = new Map(elements.map((element) => [element.localId, element]));
  model.object.updateWorldMatrix(true, true);
  const modelMatrix = model.object.matrixWorld;

  const records = [];
  localIds.forEach((localId, index) => {
    const category = categoryOf.get(localId) || "IFC";
    const name = readable(attributes[index]?.object?.Name) || readable(attributes[index]?.object?.ObjectType) || `${category} #${localId}`;
    const element = elementOf.get(localId);
    const item = { modelId, localId, category, name, guid: guids[index], ifcName: readable(attributes[index]?.object?.Name), objectType: readable(attributes[index]?.object?.ObjectType), meshes: [] };
    const isLamp = modelId === "mep" && /Lighting Fixture/i.test(name);
    // Samples of one component that share a material are merged: one draw call per component and material.
    const byMaterial = new Map();
    for (const data of geometries[index] || []) {
      const geometry = geometryFromMeshData(data, modelMatrix);
      if (!geometry) continue;
      const sample = element?.core.samples?.[data.sampleId];
      const raw = sample ? element.core.materials?.[sample.material] : null;
      const key = materialKeyFor({ modelId, category, name, rgba: raw });
      if (!key) { geometry.dispose(); continue; }
      boxProjectUvs(geometry, UV_SCALE[key] ?? 1);
      if (!byMaterial.has(key)) byMaterial.set(key, []);
      byMaterial.get(key).push(geometry);
      originals?.set(geometry, { data, modelMatrix });
    }
    for (const [key, parts] of byMaterial) {
      const geometry = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
      if (parts.length > 1) parts.forEach((part) => part.dispose());
      if (!geometry) continue;
      if (instances) instances.set(geometry, { scale: UV_SCALE[key] ?? 1, parts: parts.map(part => originals.get(part)) });
      const lens = isLamp && splitLampLens(geometry);
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      item.meshes.push({ userData: { key }, lens, geometry });
    }
    if (item.meshes.length) records.push(item);
  });
  return records;
}

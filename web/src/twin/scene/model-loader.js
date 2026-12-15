// Prefer the precomputed display geometry and IFC sheet fields compiled from the
// same three Fragments models. Keep the full worker path for legacy clients and
// installations without a valid package.
import * as THREE from "three";
import { digitalGeometry, fetchBim } from "./model-binary.js";
import { camera } from "./viewer.js";
import { materialFor } from "./materials.js";
import { mark } from "../perf.js";

export const MODELS = [
  { id: "archi", url: "./models/fragments/Lab-archi.frag", label: "Lab Architecture", weight: 0.62 },
  { id: "mep", url: "./models/fragments/Lab-mep.frag", label: "Lab MEP", weight: 0.16 },
  { id: "sensor", url: "./models/fragments/Sensor.frag", label: "Lab Sensors", weight: 0.22 },
];

let fragments = null;
let libraryPromise = null; // [Fragments module, worker URL module]
let fragmentsPromise = null;
const downloads = new Map(); // model id → Promise<ArrayBuffer>

async function download(spec) {
  const response = await fetch(spec.url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${spec.url}`);
  return response.arrayBuffer();
}

let packagePromise;

export function warmFragments() {
  if (packagePromise) return;
  mark("bim-fetch");
  packagePromise = fetchBim().then(data => {
    mark("bim-decoded");
    return data;
  }).catch(error => {
    mark("bim-fallback");
    console.warn("[BIM] Loading original Fragments:", error?.message || "unreadable package");
    warmOriginals();
    return null;
  });
}

function warmOriginals() {
  if (!libraryPromise) {
    libraryPromise = Promise.all([import("@thatopen/fragments"), import("@thatopen/fragments/worker?url").then((module) => workerBlobUrl(module.default))]);
    libraryPromise.catch(() => {});
  }
  for (const spec of MODELS) {
    if (downloads.has(spec.id)) continue;
    const task = download(spec);
    task.catch(() => {});
    downloads.set(spec.id, task);
  }
}

// The library gives each loaded model its own worker thread (a pool of up to CPU cores − 3), and
// every `new Worker(url)` fetched the 3.2 MB worker script again. Downloading it once and handing
// out a blob URL means one request however many threads start. The worker is self-contained, so
// it runs the same from a blob; if the download fails, the original URL is used.
async function workerBlobUrl(url) {
  try {
    const response = await fetch(url);
    if (!response.ok) return url;
    return URL.createObjectURL(new Blob([await response.arrayBuffer()], { type: "text/javascript" }));
  } catch {
    return url;
  }
}

function ensureFragments() {
  warmOriginals();
  fragmentsPromise ||= libraryPromise.then(([module, workerUrl]) => {
    fragments = new module.FragmentsModels(workerUrl);
    return fragments;
  });
  return fragmentsPromise;
}

// The device sheet needs three IFC attributes and the GUID. Keep the lookup
// synchronous in memory while preserving the relevant Fragments API.
function packedModel(modelId, records) {
  const byId = new Map(records.map(item => [item.localId, item]));
  const byGuid = new Map(records.map(item => [item.guid, item.localId]));
  return {
    modelId,
    async getLocalIdsByGuids(guids) { return guids.map(guid => byGuid.get(guid)); },
    getItem(localId) {
      const item = byId.get(localId);
      if (!item) throw Error(`Unknown IFC component ${modelId}:${localId}`);
      return {
        async getGuid() { return item.guid; },
        async getAttributes() { return { object: { GlobalId: item.guid, Name: item.ifcName, ObjectType: item.objectType } }; },
      };
    },
  };
}

export async function loadModels({ onProgress } = {}) {
  warmFragments();
  const packed = await packagePromise;
  const result = { models: new Map(), items: new Map(), groups: {}, box: new THREE.Box3(), byCategory: new Map(), lamps: [], walls: [], gratings: [] };
  let done = 0;
  if (packed) {
    digitalGeometry.set(result.items, packed.digital);
    for (const spec of MODELS) {
      const records = packed.models[spec.id];
      result.models.set(spec.id, packedModel(spec.id, records));
      buildDisplayLayer(spec.id, records, result);
      done += spec.weight;
      onProgress?.(Math.min(0.99, done), spec);
    }
    for (const group of Object.values(result.groups)) result.box.expandByObject(group);
    mark("bim-displayed");
    return result;
  }
  const [, { extractModel }] = await Promise.all([ensureFragments(), import("./model-geometry.js")]);
  mark("fragments-ready");
  for (const spec of MODELS) {
    const buffer = await downloads.get(spec.id);
    mark(`${spec.id}-downloaded`);
    const model = await fragments.load(buffer, {
      modelId: spec.id,
      camera,
      onProgress(event) { onProgress?.(Math.min(0.92, done + spec.weight * 0.6 * (event?.progress ?? 0)), spec); },
    });
    result.models.set(spec.id, model);
    await fragments.update(true);
    mark(`${spec.id}-parsed`);
    onProgress?.(done + spec.weight * 0.65, spec);
    buildDisplayLayer(spec.id, await extractModel(fragments.editor, model), result);
    mark(`${spec.id}-displayed`);
    done += spec.weight;
    onProgress?.(Math.min(0.99, done), spec);
  }
  for (const group of Object.values(result.groups)) result.box.expandByObject(group);
  return result;
}

function buildDisplayLayer(modelId, records, result) {
  const group = new THREE.Group();
  group.name = `display-${modelId}`;
  result.groups[modelId] = group;
  for (const { localId, category, name, guid, meshes } of records) {
    const item = { modelId, localId, category, name, guid, meshes: [], box: new THREE.Box3() };
    const isWall = /WALL/.test(category);
    const isDoor = category === "IFCDOOR";
    const isLamp = modelId === "mep" && /Lighting Fixture/i.test(name);
    for (const { userData: { key }, geometry, lens } of meshes) {
      let material;
      if (lens) material = [materialFor("lampFrame"), materialFor("lampLens", { unique: `${localId}` })];
      else material = materialFor(key, { unique: isWall || isDoor ? `${localId}` : null, revealable: isWall || key === "grating", frontGlow: modelId === "archi" && (isWall || key === "floor" || key === "columnPaint") });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `${modelId}:${localId}`;
      mesh.userData = { modelId, localId, category, key };
      mesh.castShadow = !isWall && key !== "grating" && key !== "glass" && key !== "floor";
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
      item.meshes.push(mesh);
      item.box.union(geometry.boundingBox);
    }
    result.items.set(`${modelId}:${localId}`, item);
    if (!result.byCategory.has(category)) result.byCategory.set(category, []);
    result.byCategory.get(category).push(item);
    if (isWall || isDoor) result.walls.push(item);
    if (isLamp) result.lamps.push(item);
    if (category === "IFCCOVERING") result.gratings.push(item);
  }
}

export const fragmentsInstance = () => fragments;

// IFC properties for the BIM section of the sensor sheet.
export async function itemDetails(model, localId, known = {}) {
  try {
    const readable = (value) => {
      while (value && typeof value === "object" && "value" in value) value = value.value;
      return value == null ? "" : String(value);
    };
    const item = model.getItem(localId);
    const [attributes, guid] = await Promise.all([item.getAttributes().catch(() => null), known.guid ? Promise.resolve(known.guid) : item.getGuid().catch(() => null)]);
    const object = attributes?.object || {};
    return { localId, category: known.category || "IFC", guid: guid || readable(object.GlobalId), name: readable(object.Name) || `IFC #${localId}`, objectType: readable(object.ObjectType) };
  } catch {
    return null;
  }
}

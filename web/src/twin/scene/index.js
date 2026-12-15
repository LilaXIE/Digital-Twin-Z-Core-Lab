// Scene assembly and the API the UI uses (fly to a theme, focus a device, pick, layers, snapshot).
import * as THREE from "three";
import { cancelFlight, initViewer, scene, camera, getControls, getCanvas, requestRender, onBeforeRender, onAfterRender } from "./viewer.js";
import { loadModels, itemDetails, warmFragments } from "./model-loader.js";
import { initLighting, warmRoomPrograms } from "./lighting.js";
import { initNight } from "./night.js";
import { activeHomeView, navigationBounds, initPresets, flyToView, focusBox, focusSensor, presetFor, offPreset, startSway, stopSway, jumpToView } from "./camera-presets.js";
import { initCutaway, fadedWallMeshes } from "./cutaway.js";
import { initMarkers, addMarker, setDisplayMode } from "./markers.js";
import { createOverlaySource, initDigitalLayer } from "./digital-layer.js";
import { presentation, firstVisit, startPlan, setPlanProgress, alignPlan, failPlan, playIntro } from "./intro.js";
import { setSelectionOutline, setHoverOutline } from "./outline.js";
import { applyTier, initialTier, startMeasuring } from "./quality.js";
import { deviceById, registry } from "../data/devices.js";
import { emit, settings, ui } from "../state.js";
import { mark } from "../perf.js";
import { refineVinyl } from "./materials.js";

export const sceneState = {
  ready: false,
  result: null,
  floorY: 0,
  roomBox: new THREE.Box3(),
  anchors: new Map(), // deviceId → Vector3 (top of the sensor)
  deviceItems: new Map(), // deviceId → display item
  layerVisibility: { archi: true, mep: true, sensor: true },
  sensorMode: "all",
};

export async function initScene({ canvas, markerLayer, onProgress }) {
  await initViewer(canvas);
  warmRoomPrograms();
  const planTask = startPlan(markerLayer).then(() => mark("plan-ready"));
  let result;
  try {
    result = await loadModels({ onProgress: (value, spec) => { setPlanProgress(value); onProgress?.(value, spec); } });
  } catch (error) {
    failPlan();
    throw error;
  }
  sceneState.result = result;
  const source = createOverlaySource(result.items);
  // The repeat intro reveals realistic surfaces directly. Only the first
  // guided tour needs the digital surfaces before its first animation frame.
  const guidedReveal = presentation && firstVisit();
  const overlayTask = guidedReveal ? source(true) : null;
  const archiBox = new THREE.Box3().setFromObject(result.groups.archi);
  sceneState.roomBox.copy(archiBox);
  const slab = result.byCategory.get("IFCSLAB")?.[0];
  sceneState.floorY = slab ? slab.box.max.y : archiBox.min.y;
  const floorY = sceneState.floorY;
  // A missing 2D outline must never delay the actual room or its controls.
  // Keep the plan alone on stage during a slow optional fetch. Otherwise
  // its animation loop would draw the entire room before the reveal.
  if (presentation) { await Promise.all([planTask, overlayTask]); alignPlan(archiBox); }
  else void planTask.then(() => alignPlan(archiBox));

  for (const group of Object.values(result.groups)) scene.add(group);
  initLighting(archiBox, result, floorY);
  initNight(result.lamps, floorY);

  // Bind IFC sensors (by GlobalId) to their display items; the marker sits on top of each one.
  // The display layer already holds every item's GlobalId, so the lookup needs no round trip to the
  // Fragments worker (getLocalIdsByGuids took ~2.3 s on a slow CPU); the worker is asked only for
  // GUIDs that are not found here.
  const sensorModel = result.models.get("sensor");
  const sensorDevices = registry.devices.filter((device) => device.sensorGuid);
  const localIdByGuid = new Map();
  for (const item of result.items.values()) if (item.modelId === "sensor" && item.guid) localIdByGuid.set(item.guid, item.localId);
  const localIds = sensorDevices.map((device) => localIdByGuid.get(device.sensorGuid));
  const missing = sensorDevices.filter((device, index) => localIds[index] === undefined);
  if (missing.length && sensorModel) {
    if (settings.internal) console.warn(`[Scene] ${missing.length} sensor GUID(s) not in the display layer; asking the model: ${missing.map((device) => device.id).join(", ")}`);
    const found = await sensorModel.getLocalIdsByGuids(missing.map((device) => device.sensorGuid));
    missing.forEach((device, index) => { localIds[sensorDevices.indexOf(device)] = found[index]; });
  }
  sensorDevices.forEach((device, index) => {
    const localId = localIds[index];
    const item = localId == null ? null : result.items.get(`sensor:${localId}`);
    if (!item) return;
    device.binding = { modelId: "sensor", localId };
    sceneState.deviceItems.set(device.id, item);
    const center = item.box.getCenter(new THREE.Vector3());
    sceneState.anchors.set(device.id, new THREE.Vector3(center.x, item.box.max.y + 0.03, center.z));
  });

  const table = (result.byCategory.get("IFCFURNISHINGELEMENT") || []).find((item) => /Table/i.test(item.name));
  const tableCenter = table ? table.box.getCenter(new THREE.Vector3()).setY(table.box.max.y) : null;
  mark("sensors-bound");
  const positionsFor = (...models) => sensorDevices.filter(d => models.includes(d.model))
    .map(d => sceneState.anchors.get(d.id)).filter(Boolean);
  initPresets({ box: archiBox, floorY, tableCenter, slab: slab?.box,
    air: positionsFor("AM103", "AM308"), sockets: positionsFor("WS523") });
  onBeforeRender(()=>{
    if (sceneState.userMoved && !ui.selection) navigationBounds(ui.view);
  });
  initCutaway(result.walls, archiBox.getCenter(new THREE.Vector3()));

  // Powered sockets glow in the Energy theme (no wiring is drawn). The ring lies on what the socket stands on.

  const markerAnchors = [...sceneState.anchors.entries()].map(([id, anchor]) => ({ id, anchor }));
  const overlayReady = initDigitalLayer({ source, presentation: guidedReveal, sensorAnchors: markerAnchors,
    topY: Math.min(archiBox.max.y, floorY + 4.2), element: markerLayer });

  const allMeshes = Object.values(result.groups).flatMap((group) => group.children);
  initMarkers({ element: markerLayer, floorLevel: floorY, meshes: allMeshes, excluded: fadedWallMeshes, table: table?.box || null, room: archiBox });
  for (const device of registry.devices) {
    const anchor = sceneState.anchors.get(device.id);
    if (!anchor) continue;
    if (device.model === "VS341") {
      // Occupancy: a person just above the table at the seat (12 cm, so it stays on its seat as the view turns).
      const tableTop = table ? table.box.max.y : floorY + 0.75;
      addMarker(device.id, new THREE.Vector3(anchor.x, tableTop + 0.12, anchor.z), { kind: "seat" });
    } else {
      addMarker(device.id, anchor, { halo: ["AM103", "AM308"].includes(device.model) });
    }
  }

  // Manual orbiting shows "back to default view"; flights do not count.
  getControls().addEventListener("start", () => { sceneState.userMoved = true; cancelFlight(); stopSway(); });
  applyTier(initialTier());
  // MEP items for the Devices list.
  registry.mep = (result.byCategory.get("IFCFLOWSEGMENT") || []).concat(result.byCategory.get("IFCFLOWTERMINAL") || [], result.byCategory.get("IFCFLOWFITTING") || [], (result.byCategory.get("IFCBUILDINGELEMENTPROXY") || []).filter((item) => item.modelId === "mep"))
    .map((item) => ({ key: `${item.modelId}:${item.localId}`, name: item.name, category: item.category, modelId: item.modelId, localId: item.localId, guid: item.guid }));
  if (guidedReveal) await overlayReady;
  sceneState.ready = true;
  mark("scene-built");
  requestRender();
  return result;
}

export function runIntro({ onUi, onMarkers }) {
  mark("room-visible"); // the intro starts drawing the room
  const off = onAfterRender(() => {
    off();
    mark("room-drawn");
    void refineVinyl().then(requestRender).catch(()=>mark("floor-fallback"));
  });
  const preset = presetFor(ui.view);
  return playIntro({ box: sceneState.roomBox, floorY: sceneState.floorY, home: preset, onUi, onMarkers }).then(() => startMeasuring());
}

export function setLayerVisible(layer, visible) {
  sceneState.layerVisibility[layer] = visible;
  const group = sceneState.result?.groups[layer];
  if (!group) return;
  if (layer === "mep") {
    // Lamps stay visible with the MEP layer off (they light the room at night).
    for (const mesh of group.children) mesh.visible = visible || /Lighting Fixture/i.test(sceneState.result.items.get(mesh.name)?.name || "");
  } else group.visible = visible;
  if (layer === "archi") emit("archi-layer",visible);
  requestRender();
}

export function setSensorMode(mode) {
  sceneState.sensorMode = mode;
  setLayerVisible("sensor", mode !== "hidden");
  setDisplayMode(mode);
}

export function themeLayers(view) {
  currentView = view;
  applyMep();
}

// MEP display. "auto" follows the theme: faded everywhere except Devices, where it is solid. The
// toolbar button (ui/mep-toggle.js) pins "faded", "shown" or "hidden" for this visit.
let mepMode = "auto";
let currentView = "home";
export function mepDisplay() {
  if (!sceneState.layerVisibility.mep) return "hidden";
  if (mepMode !== "auto") return mepMode;
  if (currentView === "ai" || (currentView === "home" && activeHomeView() === "interior")) return "hidden";
  return currentView === "devices" || (currentView === "home" && activeHomeView() === "services") ? "shown" : "faded";
}
export function setMepMode(mode) {
  mepMode = ["faded", "shown", "hidden"].includes(mode) ? mode : "auto";
  setLayerVisible("mep", mepMode !== "hidden");
  applyMep();
}
function applyMep() {
  const result = sceneState.result;
  if (result) {
    const roomOnly = currentView === "ai" || (currentView === "home" && activeHomeView() === "interior");
    for (const mesh of result.groups.archi.children) {
      if (mesh.userData.key === "grating") mesh.visible = !roomOnly;
    }
    for (const mesh of result.groups.mep.children) {
      mesh.visible = mepDisplay() !== "hidden" || /Lighting Fixture/i.test(result.items.get(mesh.name)?.name || "");
    }
    requestRender();
  }
  setMepEmphasis(mepDisplay() === "shown");
  emit("mep", mepDisplay());
}

// Ducts, pipes and the AHU recede outside the Devices theme so the table, people and sensors lead
// (section B4). Lamps stay solid. Materials are shared per kind, so each is changed once.
const MEP_FADED_OPACITY = 0.3;
let mepFull = null;
export function setMepEmphasis(full) {
  const group = sceneState.result?.groups.mep;
  if (!group || mepFull === full) return;
  mepFull = full;
  const opacity = full ? 1 : MEP_FADED_OPACITY;
  const done = new Set();
  for (const mesh of group.children) {
    if (/Lighting Fixture/i.test(sceneState.result.items.get(mesh.name)?.name || "")) continue;
    for (const material of [].concat(mesh.material)) {
      if (!material || done.has(material) || material.name === "lampFrame") continue;
      done.add(material);
      const transparent = opacity < 1;
      // Toggling transparency changes the shader's OPAQUE define, so the program is rebuilt.
      if (material.transparent !== transparent) { material.transparent = transparent; material.needsUpdate = true; }
      material.opacity = opacity;
      material.depthWrite = !transparent;
    }
  }
  requestRender();
}

// Raycast against the display layer. Walls, floor and furniture are context, not selectable.
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
export function pick(clientX, clientY, { selectableOnly = true } = {}) {
  const canvas = getCanvas();
  const rect = canvas.getBoundingClientRect();
  pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const faded = new Set(fadedWallMeshes());
  const candidates = Object.entries(sceneState.result.groups)
    .filter(([id]) => sceneState.layerVisibility[id])
    .flatMap(([, group]) => group.children)
    .filter((mesh) => mesh.visible && !faded.has(mesh) && mesh.userData.key !== "grating");
  const hits = raycaster.intersectObjects(candidates, false);
  const surface = hits[0]?.point || raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -sceneState.floorY), new THREE.Vector3());
  if (!selectableOnly) return { surface };
  for (const hit of hits) {
    const { modelId, localId, category } = hit.object.userData;
    if (modelId === "archi") break;
    const item = sceneState.result.items.get(`${modelId}:${localId}`);
    const deviceId = [...sceneState.deviceItems].find(([, value]) => value === item)?.[0];
    return { surface, item, deviceId, category };
  }
  return { surface, item: null };
}

export function focusDevice(deviceId) {
  const item = sceneState.deviceItems.get(deviceId);
  const anchor = sceneState.anchors.get(deviceId);
  if (item) return focusSensor(item.box, deviceById(deviceId)?.model === "VS341");
  if (anchor) return focusBox(new THREE.Box3(anchor.clone().subScalar(0.2), anchor.clone().addScalar(0.2)));
  return Promise.resolve();
}

export function focusItem(item) { return focusBox(item.box); }

export function selectOutline(item) { setSelectionOutline(item ? item.meshes : null); }
export function hoverOutline(item) { setHoverOutline(item ? item.meshes : null); }

export function detailsFor(item) {
  const model = sceneState.result?.models.get(item.modelId);
  return model ? itemDetails(model, item.localId, { category: item.category, guid: item.guid }) : Promise.resolve(null);
}

export const itemByKey = (key) => sceneState.result?.items.get(key);
export { flyToView, offPreset, startSway, stopSway, jumpToView, onBeforeRender, warmFragments };

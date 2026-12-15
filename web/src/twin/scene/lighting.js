// Pre-filtered local reflections, one moving sun and sky/ground tint.
// Static interior light never holds up the viewer.
import * as THREE from "three";
import { initRoomLight } from "./room-light.js";
import { scene, camera, getRenderer, requestRender, onBeforeRender, onAfterRender } from "./viewer.js";
import { bakeContacts, groundDarkness } from "./contact-shadows.js";
import { enhance, shared } from "./materials.js";
import { roomProbe } from "./room-atlas.js";
import { mark } from "../perf.js";

export const lights = {};
const indoorBounce = new THREE.Color(0xffe1ba);
let roomBox = null;
// Queue just the two expensive PBR pipelines while the BIM package is in
// transit. Zero vertices, no rendered proxies, no network requests, no await.
export function warmRoomPrograms() {
  const renderer = getRenderer();
  if (!renderer?.extensions.has("KHR_parallel_shader_compile")) return;
  mark("shader-warm-start");
  const stage = new THREE.Scene();
  const sun = new THREE.DirectionalLight();
  sun.castShadow = document.documentElement.dataset.theme !== "dark";
  const geometry = new THREE.BufferGeometry();
  for (const key of ["position", "normal", "uv"]) {
    geometry.setAttribute(key, new THREE.BufferAttribute(new Float32Array(), key === "uv" ? 2 : 3));
  }
  const variants = [false, true].map(transparent => enhance(new THREE.MeshStandardMaterial({ transparent })));
  stage.environment = roomProbe();
  stage.add(sun, new THREE.HemisphereLight(), ...variants.map(material => new THREE.Mesh(geometry, material)));
  const cleanup = () => {
    variants.forEach(material => material.dispose());
    geometry.dispose();
    stage.environment.dispose();
  };
  try {
    const done = renderer.compileAsync(stage, camera).then(() => mark("shader-warm-ready"), () => mark("shader-warm-skipped"));
    mark("shader-warm-queued");
    // Keep the cache entries alive until the real BIM materials hold them.
    const off = onAfterRender(() => {
      if (!lights.ground) return;
      off();
      void done.then(cleanup);
    });
  } catch {
    cleanup();
    mark("shader-warm-skipped");
  }
}

// The sun map is cached between frames. Track the actual casting set too,
// or a hidden service or sensor can leave its silhouette on the floor.
export function trackShadowCasters(groups) {
  const casters = [];
  for (const group of Object.values(groups)) for (const mesh of group.children) {
    if (!mesh.castShadow) continue;
    const split = Array.isArray(mesh.material);
    casters.push({
      group, mesh, material: split ? mesh.material[0] : mesh.material,
      fades: group === groups.mep && !split, active: undefined,
    });
  }
  return () => {
    let changed = false;
    for (const caster of casters) {
      const { group, mesh, material, fades } = caster;
      if (fades) mesh.castShadow = material.opacity >= 0.5;
      const active = group.visible && mesh.visible && material.visible && mesh.castShadow;
      if (active !== caster.active) { caster.active = active; changed = true; }
    }
    return changed;
  };
}

export function initLighting(box, result, floorY) {
  roomBox = box.clone();
  shared.uFloorLevel.value = floorY ?? box.min.y;
  initRoomLight(result);
  scene.environmentIntensity = 0.49;

  const tint = new THREE.HemisphereLight(0xf2f6ff, 0xd9d2c4, 0.35);
  scene.add(tint);

  const sun = new THREE.DirectionalLight(0xfff3e2, 2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.00025;
  sun.shadow.normalBias = 0.006;
  sun.shadow.radius = 3;
  const size = box.getSize(new THREE.Vector3());
  // Fit any solar angle with a small margin, keeping thinner furniture legs resolved.
  const extent = size.length() * 0.54;
  Object.assign(sun.shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent, near: 0.5, far: Math.max(size.x, size.y, size.z) * 4 });
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun, sun.target);

  // A matte presentation surface follows the underside of the room.
  const center = box.getCenter(new THREE.Vector3());
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(size.x * 4, size.z * 4), new THREE.ShadowMaterial({ color: 0x1d2633, opacity: 0.22, transparent: true, depthWrite: false }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(center.x, box.min.y - 0.002, center.z);
  ground.receiveShadow = true;
  ground.renderOrder = -1;
  bakeContacts(result, box, floorY, ground);
  const changedCasters = trackShadowCasters(result.groups);
  onBeforeRender(() => {
    ground.visible = result?.groups.archi.visible !== false && !shared.uIntroActive.value;
    if (changedCasters() && sun.castShadow) getRenderer().shadowMap.needsUpdate = true;
  });
  scene.add(ground);

  Object.assign(lights, { sun, tint, ground, center, size });
  setSun({ direction: new THREE.Vector3(-0.4, 0.8, 0.45).normalize(), color: 0xfff3e2, intensity: 2, softness: 0.4, shadowOpacity: 0.22 });
  return lights;
}

export function setSun({ direction, color, intensity, softness = 0.4, shadowOpacity = 0.22, castShadow = true, updateShadow = true }) {
  const { sun, center, size, ground } = lights;
  const distance = Math.max(size.x, size.y, size.z) * 1.8;
  sun.position.copy(center).addScaledVector(direction, distance);
  sun.target.position.copy(center);
  sun.target.updateMatrixWorld();
  sun.color.set(color);
  // Reserve highlight detail on pale worktops and white diffusers in direct sun.
  sun.intensity = 0.77 * intensity;
  sun.castShadow = castShadow && intensity > 0.05;
  sun.shadow.radius = 2.4 + softness * 6.5;
  ground.material.opacity = shadowOpacity;
  if (updateShadow) getRenderer().shadowMap.needsUpdate = true;
  requestRender();
}

export function setEnvironment({ intensity, tintSky, tintGround, tintIntensity, exposure, groundDark = 0 }) {
  // An indoor bounce component keeps metal, dark fittings and seats readable
  // through the twilight transition. Keep the actual sun direction unchanged.
  const dusk = 1 - THREE.MathUtils.smoothstep(intensity, 0.2, 0.58);
  groundDarkness.value = groundDark;
  scene.environmentIntensity = 0.72 * intensity + 0.1 * dusk;
  // Mix the warm ceiling bounce into the existing hemisphere, retaining a cool
  // sky component at night without adding a bank of per-fragment point lights.
  lights.tint.color.set(tintSky).lerp(indoorBounce, 0.28 * dusk);
  lights.tint.groundColor.set(tintGround);
  lights.tint.intensity = tintIntensity + 0.1;
  if (exposure !== undefined) getRenderer().toneMappingExposure = exposure;
  requestRender();
}

export function setShadowMapSize(size) {
  const { sun } = lights;
  if (sun.shadow.mapSize.x === size) return;
  sun.shadow.mapSize.set(size, size);
  sun.shadow.map?.dispose();
  sun.shadow.map = null;
  getRenderer().shadowMap.needsUpdate = true;
  requestRender();
}

export const roomBounds = () => roomBox;

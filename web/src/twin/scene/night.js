// Night lighting uses the real lens groups and their shared baked irradiance.
// No glowing decals through the table or new draw calls on the floor.
import * as THREE from "three";
import { startAnimation, stopAnimation, requestRender } from "./viewer.js";
import { field } from "./room-light.js";

const lamps = [];
let lampsOn = null;
let transition = 0;

export function initNight(lampItems) {
  lamps.length = 0;
  // Order lamps along the room so they light up one after another.
  const sorted = [...lampItems].sort((a, b) => a.box.getCenter(new THREE.Vector3()).z - b.box.getCenter(new THREE.Vector3()).z);
  for (const item of sorted) {
    const lens = item.meshes.flatMap((mesh) => (Array.isArray(mesh.material) ? [mesh.material[1]] : [])).filter(Boolean);
    lamps.push({ lens, level: 0 });
  }
  if (lampsOn !== null) setLampsOn(lampsOn, { immediate: true });
}

function setLevel(lamp, level) {
  lamp.level = level;
  for (const material of lamp.lens) material.emissiveIntensity = level * 2.2;
}

function updateLight() {
  field.twLampPower.value = lamps.reduce((sum, lamp) => sum + lamp.level, 0) / Math.max(1, lamps.length);
  requestRender();
}

// Lamps switch in sequence (80 ms apart, 300 ms each); no flicker.
export function setLampsOn(on, { immediate = false } = {}) {
  if (lampsOn === on && !immediate) return;
  const generation = ++transition;
  lampsOn = on;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (immediate || reduced) {
    lamps.forEach((lamp) => setLevel(lamp, on ? 1 : 0));
    updateLight();
    return;
  }
  const start = performance.now();
  const id = `lamps-${generation}`;
  startAnimation(id);
  const order = on ? lamps : [...lamps].reverse();
  const previous = order.map(lamp => lamp.level);
  const step = () => {
    if (generation !== transition) { stopAnimation(id); return; }
    const elapsed = performance.now() - start;
    let finished = true;
    order.forEach((lamp, index) => {
      const x = Math.min(1, Math.max(0, (elapsed - index * 80) / 300));
      if (x < 1) finished = false;
      const ease = x * x * (3 - 2 * x);
      setLevel(lamp, THREE.MathUtils.lerp(previous[index], on ? 1 : 0, ease));
    });
    updateLight();
    if (!finished && lampsOn === on) requestAnimationFrame(step);
    else stopAnimation(id);
  };
  requestAnimationFrame(step);
}

export const lampsAreOn = () => Boolean(lampsOn);

// Walls facing the camera fade (dithered, so no transparency sorting) to show the interior.
// Nothing is deleted; the walls return as the camera moves round.
import * as THREE from "three";
import { camera, getControls, onBeforeRender, startAnimation, stopAnimation } from "./viewer.js";

const walls = [];
let center = new THREE.Vector3();
const FADED = 0;
let enabled = true;
let moving = false;

export function initCutaway(wallItems, roomCenter) {
  center = roomCenter.clone();
  for (const item of wallItems) {
    const wallCenter = item.box.getCenter(new THREE.Vector3()).sub(center);
    const size = item.box.getSize(new THREE.Vector3());
    // Outward normal from the wall's thin axis, pointing away from the room centre.
    const outward = size.x < size.z ? new THREE.Vector3(Math.sign(wallCenter.x) || 1, 0, 0) : new THREE.Vector3(0, 0, Math.sign(wallCenter.z) || 1);
    const materials = item.meshes.flatMap((mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material])).filter((m) => m.userData.tw);
    walls.push({ item, outward, materials, value: 1, target: 1, plane: wallCenter.dot(outward) });
  }
  onBeforeRender(update);
  getControls().addEventListener("change", retarget);
  retarget();
}

export function setCutawayEnabled(value) {
  enabled = value;
  retarget();
}

function retarget() {
  const offset = camera.position.clone().sub(center).setY(0);
  const view = offset.clone().normalize();
  let changed = false;
  for (const wall of walls) {
    // Keep the enclosing walls in a true walk-in view. Use a small deadband
    // at grazing angles so a slow orbit does not chatter at the threshold.
    const limit = wall.target === FADED ? 0.18 : 0.24;
    const outside = offset.dot(wall.outward) > wall.plane;
    const target = enabled && wall.outward.dot(view) > limit && outside ? FADED : 1;
    if (target !== wall.target) {
      // On a flight through the wall, 210 ms of dithering can put a solid
      // panel in front of the entire lens. Switch at the crossing, while
      // the surface is behind the near plane. Keep the fade for orbits.
      const along = wall.outward.x ? "z" : "x";
      const { min, max } = wall.item.box;
      wall.crossing = wall.outside !== outside &&
        camera.position[along] >= min[along] - .2 && camera.position[along] <= max[along] + .2 &&
        camera.position.y >= min.y - .2 && camera.position.y <= max.y + .2;
      wall.target = target;
      changed = true;
    }
    wall.outside = outside;
  }
  if (changed) { moving = true; startAnimation("cutaway"); lastStep = performance.now(); }
}

let lastStep = 0, firstFrame = true;
function update() {
  if (!moving) return;
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastStep) / 1000);
  lastStep = now;
  moving = false;
  const instant = firstFrame || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  for (const wall of walls) {
    if (wall.value === wall.target) continue;
    const speed = instant || wall.crossing ? 1 : dt / 0.21;
    wall.value = wall.target < wall.value ? Math.max(wall.target, wall.value - speed) : Math.min(wall.target, wall.value + speed);
    for (const material of wall.materials) {
      // Keep the same opaque shader throughout the orbit. No ghost film over
      // the room and no extra fragments once the near wall is out of view.
      material.userData.tw.uFade.value = wall.value;
      material.visible = wall.value > 0;
    }
    if (wall.value !== wall.target) moving = true;
  }
  firstFrame = false;
  if (!moving) stopAnimation("cutaway");
}

// Walls currently faded (used for marker occlusion: faded walls do not hide markers).
export function fadedWallMeshes() {
  return walls.filter((wall) => wall.target < 1).flatMap((wall) => wall.item.meshes);
}

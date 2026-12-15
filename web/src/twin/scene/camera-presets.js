// Camera positions for each theme, the "back to default view" check, and the standby sway.
import * as THREE from "three";
import { camera, getControls, flyTo, onCameraStep, viewInset, startAnimation, stopAnimation } from "./viewer.js";

let presets = {};
let room = null;
let homeView = "interior";
let diagnosticPlugs = false;
export function usePlugView(next) {
  const changed = diagnosticPlugs !== Boolean(next);
  diagnosticPlugs = Boolean(next);
  return changed;
}
export function chooseHomeView(next) { homeView = next; }
export function activeHomeView() { return homeView; }

// The door is on the south wall (+Z). Positions are derived from the model so they follow model changes.
export function initPresets({ box, floorY, tableCenter }) {
  room = { box, floorY, center: box.getCenter(new THREE.Vector3()), size: box.getSize(new THREE.Vector3()) };
  const c = room.center;
  const s = room.size;
  // Camera coordinates use the same world transform as the IFC sensors.
  const table = tableCenter || new THREE.Vector3(c.x, floorY + 0.75, c.z);
  presets = {
    // From the door side (south), lower than before so the meeting table, people and sensors sit in
    // the middle of the picture rather than the ducts and the ladder (section B4).
    home: { target: new THREE.Vector3(c.x + 0.3, floorY + 1.5, c.z + 0.4), position: new THREE.Vector3(c.x - s.x * 1.04, floorY + s.y * 1.21, room.box.max.z + s.z * 1.32) },
    // Look along the table from the door end, beneath the service deck.
    interior: { target: table.clone().add(new THREE.Vector3(.11, 0, .38)).setY(floorY + 1.25), position: new THREE.Vector3(table.x - 1.12, floorY + 2.16, room.box.max.z + 3.28) },
    services: { target: new THREE.Vector3(c.x, floorY + s.y * .6, c.z), position: new THREE.Vector3(c.x - s.x * 1.1, floorY + s.y * 1.88, c.z + s.z * 1.04) },
    // From the door (south), below the 4 m grating, looking down across the meeting table.
    environment: { target: table.clone().setY(table.y - 0.2), position: new THREE.Vector3(table.x - 0.9, floorY + 3.1, room.box.max.z + 4.4) },
    // From the door side, below the 4 m grating and west of the ladder, looking along the west wall:
    // all sockets and the lines to the total meter are in view (the old east view looked through the ladder).
    energy: { target: new THREE.Vector3(room.box.min.x + 0.8, floorY + 0.4, c.z - 0.2), position: new THREE.Vector3(c.x + 1.5, floorY + 3.3, room.box.max.z + 5.0) },
    // High, steep view to show the ducts and terminals.
    devices: { target: new THREE.Vector3(c.x, floorY + 2.2, c.z), position: new THREE.Vector3(c.x - s.x * 0.45, floorY + s.y * 2.05, c.z + s.z * 0.55) },
  };
  presets.diagnostics = presets.environment;
  const controls = getControls();
  controls.minDistance = 1.2;
  controls.maxDistance = s.length() * (innerWidth < 760 ? 4 : 2.6);
  return presets;
}

// Keep the front cut face of ZB202 below the bottom of the portrait view.
// Only the camera changes. The floor, long table and IFC anchors stay fixed.
export function frameInterior(base, aspect, scale = 1) {
  const eye = base.position.clone().sub(base.target);
  // A portrait crop should still see the long axis of the table.
  const dist = THREE.MathUtils.clamp(1.07/aspect,.91,1.15) * scale;
  const narrow = 1 - THREE.MathUtils.smoothstep(aspect, .5, 1.19);
  const wide = THREE.MathUtils.smoothstep(aspect, 1.95, 3.5);
  // Centre the monitor and table on a phone. On ultrawide screens,
  // move the eye closer to the opening to keep both side walls in view.
  const target = base.target.clone();
  target.x -= narrow * .11;
  target.y += .21 * (1 - THREE.MathUtils.smoothstep(aspect, .96, 1.16));
  eye.x *= 1 - narrow * .89 - wide * .5;
  return { target, position:target.clone().addScaledVector(eye, dist*(1-.18*wide)) };
}

// Match the framing to the unobstructed viewport. Keep the table and
// occupied zone central, with only enough setback for labels or a sheet.
// Orbiting and manual zoom always override automatic reframing.
export function presetFor(view) {
  const selected = view === "home" ? homeView : view === "ai" ? "interior" : view==="diagnostics" && diagnosticPlugs ? "energy" : view;
  const base = presets[selected] || presets.home;
  const { right, bottom } = viewInset();
  const w = Math.max(innerWidth * .28, innerWidth - right);
  const h = Math.max(innerHeight * .22, innerHeight - bottom);
  const aspect = w / h;
  if (selected === "interior") return frameInterior(base, aspect, innerHeight / h);
  const eye = base.position.clone().sub(base.target);
  const { center, size, floorY } = room;
  if (["home", "services", "ai", "devices"].includes(selected)) {
    const high = selected === "devices" || selected === "services";
    const target = center.clone().setY(floorY + (high ? 2.7 : 1.9));
    const dir = eye.normalize();
    const horizontal = new THREE.Vector3(dir.z,0,-dir.x).normalize();
    const vertical = new THREE.Vector3().crossVectors(dir,horizontal);
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov * .5));
    let d = 0;
    for (const x of [-size.x/2,size.x/2]) for (const z of [-size.z/2,size.z/2]) {
      for (const y of high ? [-2.1,2.6] : [-1.9,2.3]) {
        const p = new THREE.Vector3(x,y,z);
        const reach = Math.max(Math.abs(p.dot(horizontal)) / (.94 * aspect), Math.abs(p.dot(vertical)) / .86);
        d = Math.max(d,p.dot(dir) + reach / half);
      }
    }
    return { target, position:target.clone().addScaledVector(dir, Math.min(d * innerHeight / h, size.length() * 3.8)) };
  }
  const scale = Math.min(3.45, innerHeight / h * Math.max(.95, 1.16 / aspect));
  return { target: base.target, position: base.target.clone().addScaledVector(eye, scale) };
}

// A navigation target outside the only surveyed room has no data to show.
// Clamp the pivot, translating the camera by the same vector to preserve
// the user's viewing direction. Leave room to inspect the entire room
// through the dedicated cutaway and MEP presets.
export function constrainRoom(box, floorY, position, target, maxDistance) {
  const {min,max}=box;
  const delta=position.clone().sub(target);
  const limit=(x,a,b)=>Math.min(b,Math.max(a,x));
  const x=limit(target.x,min.x+.1,max.x-.1);
  const y=limit(target.y,floorY,max.y-.1);
  const z=limit(target.z,min.z+.1,max.z-.1);
  if (target.x===x && target.y===y && target.z===z && delta.lengthSq()<=maxDistance*maxDistance) return false;
  target.set(x,y,z);
  position.copy(target).add(delta.clampLength(0,maxDistance));
  return true;
}

let previousBounds;
export function navigationBounds(view) {
  const {right,bottom}=viewInset();
  const key=[view,homeView,diagnosticPlugs,innerWidth,innerHeight,right,bottom].join("/");
  if (previousBounds?.key !== key) {
    const {position,target}=presetFor(view);
    const interior=view==="ai" || (view==="home" && homeView==="interior");
    previousBounds={key, distance:position.distanceTo(target)*(interior ? 1.2 : 1.35)};
  }
  const controls=getControls();
  if (constrainRoom(room.box,room.floorY,camera.position,controls.target,previousBounds.distance)) {
    camera.lookAt(controls.target);
    camera.updateMatrixWorld();
  }
}

export function flyToView(view, duration = 1000) {
  const preset = presetFor(view);
  return flyTo(preset.position, preset.target, duration);
}

export function jumpToView(view) {
  const preset = presetFor(view);
  camera.position.copy(preset.position);
  getControls().target.copy(preset.target);
  getControls().update();
}

// Distance from the theme's preset, used to show the "back to default view" button.
export function offPreset(view) {
  const preset = presetFor(view);
  return camera.position.distanceTo(preset.position) > 0.6 || getControls().target.distanceTo(preset.target) > 0.4;
}

// Focus on one object: keep the current viewing direction, move in to a comfortable distance.
export function focusBox(box, duration = 1000) {
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() * 0.5, 0.35);
  const direction = camera.position.clone().sub(getControls().target).normalize();
  if (direction.y < 0.35) direction.y = 0.35;
  direction.normalize();
  // Far enough to see where in the room the object is, not just its surface.
  const position = center.clone().addScaledVector(direction, Math.max(3.6, radius * 8));
  return flyTo(position, center, duration);
}

// Standby showcase: a slow ±25° swing around the theme's target (not a full orbit), 120 s per cycle.
let swayRemove = null;
export function startSway(view) {
  stopSway();
  const preset = presetFor(view);
  const offset = preset.position.clone().sub(preset.target);
  const radius = Math.hypot(offset.x, offset.z);
  const baseAngle = Math.atan2(offset.z, offset.x);
  const start = performance.now();
  startAnimation("sway");
  swayRemove = onCameraStep(() => {
    const t = (performance.now() - start) / 1000;
    const angle = baseAngle + Math.sin((t / 120) * Math.PI * 2) * THREE.MathUtils.degToRad(25);
    camera.position.set(preset.target.x + Math.cos(angle) * radius, preset.target.y + offset.y, preset.target.z + Math.sin(angle) * radius);
    getControls().target.copy(preset.target);
  });
}
export function stopSway() {
  swayRemove?.();
  swayRemove = null;
  stopAnimation("sway");
}

export const roomInfo = () => room;

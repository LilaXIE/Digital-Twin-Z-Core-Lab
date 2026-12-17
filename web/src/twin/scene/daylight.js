// The room and the background use a single solar position for live and replay views.
import * as THREE from "three";
import { sunState, skyPalette, clearnessIndex, setBackdrop, smooth } from "./sky.js";
export { sunState, clearnessIndex, clearSkyIrradiance } from "./sky.js";
import { setSun, setEnvironment, lights } from "./lighting.js";
import { setLampsOn } from "./night.js";
import { startAnimation, stopAnimation } from "./viewer.js";
import { emit } from "../state.js";

// Light parameters ease from the previous state (2 s for time updates, 1.2 s for a theme change).
let applied = null;
let tween = 0;
function transition(target, duration) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const from = applied;
  cancelAnimationFrame(tween);
  if (!from || duration <= 0 || reduced) { stopAnimation("daylight"); push(target, true); return; }
  const start = performance.now();
  let lastShadow = 0;
  const id = "daylight"; // one id: a new transition replaces the running one
  startAnimation(id);
  const step = (now) => {
    const x = Math.min(1, (now - start) / duration);
    const e = x * x * (3 - 2 * x);
    const blended = {
      direction: from.direction.clone().lerp(target.direction, e).normalize(),
      sunColor: new THREE.Color(from.sunColor).lerp(new THREE.Color(target.sunColor), e),
      sunIntensity: from.sunIntensity + (target.sunIntensity - from.sunIntensity) * e,
      softness: from.softness + (target.softness - from.softness) * e,
      castShadow: target.castShadow || from.castShadow,
      envIntensity: from.envIntensity + (target.envIntensity - from.envIntensity) * e,
      tintSky: new THREE.Color(from.tintSky).lerp(new THREE.Color(target.tintSky), e),
      tintGround: new THREE.Color(from.tintGround).lerp(new THREE.Color(target.tintGround), e),
      tintIntensity: from.tintIntensity + (target.tintIntensity - from.tintIntensity) * e,
      exposure: from.exposure + (target.exposure - from.exposure) * e,
    };
    // Shadow maps re-render at most every 200 ms while the light moves.
    const shadowDue = now - lastShadow > 200 || x >= 1;
    if (shadowDue) lastShadow = now;
    push(x >= 1 ? target : blended, shadowDue);
    if (x < 1) tween = requestAnimationFrame(step);
    else stopAnimation(id);
  };
  tween = requestAnimationFrame(step);
}
function push(p, updateShadow) {
  // Rapid theme/replay changes continue from the last rendered values.
  applied = p;
  setSun({ direction: p.direction, color: p.sunColor, intensity: p.sunIntensity, softness: p.softness, castShadow: p.castShadow, updateShadow });
  setEnvironment({ intensity: p.envIntensity, tintSky: p.tintSky, tintGround: p.tintGround, tintIntensity: p.tintIntensity, exposure: p.exposure });
}

const mix = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), t);
export const skyWord = (k) => (k === null ? null : k >= 0.7 ? "skyClear" : k >= 0.3 ? "skyCloudy" : "skyOvercast");

let current = null;

export function applyDaylight({ timeMs, radiation, dark, immediate = false, duration = 2000, backdropOnly = false }) {
  const sun = sunState(timeMs);
  const k = clearnessIndex(radiation, sun.altitude);
  const sky = skyPalette(sun, k, dark);
  setBackdrop(sky, immediate || window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  if (backdropOnly) return; // First paint, before the scene and its lights have loaded.

  const altitudeDeg = sun.altitudeDeg;
  const isNight = altitudeDeg < -2;
  const cloud = sky.haze;
  const lowSun = sun.direction.y > 0.05 ? sun.direction : new THREE.Vector3(sun.direction.x, 0.05, sun.direction.z).normalize();
  const warm = 1 - smooth(4, 35, altitudeDeg);
  const daylight = smooth(-1, 12, altitudeDeg);
  const night = dark ? 1 : 1 - smooth(-8, 3, altitudeDeg);
  // Let the lamps pick up the room as the outdoor light recedes, even in light UI mode.
  transition({
    direction: lowSun,
    sunColor: mix(0xfff2e2, 0xffb36b, warm),
    sunIntensity: 2.3 * (1 - 0.75 * cloud) * daylight * (1 - night),
    castShadow: daylight > 0.02 && night < 1,
    softness: 0.12 + 0.83 * cloud,
    envIntensity: THREE.MathUtils.lerp(0.5 + 0.18 * daylight - warm * 0.06, 0.2, night),
    tintSky: mix(mix(0xeef3ff, 0xffe3c8, warm * daylight), 0x90a4cd, night),
    tintGround: mix(0xd8d0c2, 0x675442, night),
    tintIntensity: 0.3 + 0.18 * night,
    exposure: 1 + 0.08 * night,
  }, immediate ? 0 : duration);
  setLampsOn(dark || altitudeDeg < 2, { immediate });
  const next = { k, sky: skyWord(k), altitudeDeg, isNight, dark };
  const changed = !current || current.sky !== next.sky || current.isNight !== next.isNight || current.dark !== next.dark;
  current = next;
  if (changed) emit("daylight", next);
  return next;
}

export const daylightState = () => current;
export { lights };

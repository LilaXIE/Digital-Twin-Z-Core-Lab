// The digital layer (section 13.4): component outlines, MEP in translucent accent, sensor IDs and
// a vertical data line from each sensor. Hidden until a ripple, the lens or the opening reveals it.
import * as THREE from "three";
import { digitalGeometry, fetchOverlay } from "./model-binary.js";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { scene, camera, getCanvas, onBeforeRender, onAfterRender, startAnimation, stopAnimation, requestRender } from "./viewer.js";
import { shared, MASK_GLSL } from "./materials.js";
import { mark } from "../perf.js";

let ensureOverlay = null;

const vertexShader = "varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }";
const digitalFragment = /* glsl */`
uniform vec3 uColor; uniform float uOpacity;
varying vec3 vW;
${MASK_GLSL}
void main() {
  float m = max(max(twRipple(vW), twLens(vW)), twIntroDigital(vW));
  float f = twFront(vW);
  float a = uOpacity * clamp(m + f * 0.9, 0.0, 1.0);
  if (a < 0.01) discard;
  gl_FragColor = vec4(uColor * (1.0 + f * 0.8), a);
}`;

function digitalMaterial(opacity, { depthTest = true } = {}) {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared, uColor: { value: new THREE.Color(0x2f8cff) }, uOpacity: { value: opacity } },
    vertexShader, fragmentShader: digitalFragment, transparent: true, depthWrite: false, depthTest, toneMapped: false,
  });
}

export function buildDigitalGeometry(items) {
  const edgeGeometries = [];
  const ghostGeometries = [];
  for (const item of items.values()) {
    if (item.modelId === "sensor") continue; // sensors are shown by their ID labels instead
    for (const mesh of item.meshes) {
      if (mesh.userData.key === "grating") continue;
      // The live model may already carry baked light and edge attributes.
      // Weld on position only, exactly as in the offline compiler.
      const base = new THREE.BufferGeometry();
      base.setAttribute("position", mesh.geometry.attributes.position);
      if (mesh.geometry.index) base.setIndex(mesh.geometry.index);
      const welded = mergeVertices(base, 1e-4);
      edgeGeometries.push(new THREE.EdgesGeometry(welded, 30));
      if (item.modelId === "mep") {
        welded.computeVertexNormals();
        ghostGeometries.push(welded);
      }
      base.dispose();
    }
  }
  return {
    lines: mergeGeometries(edgeGeometries.filter((g) => g.attributes.position.count)),
    ghostMesh: ghostGeometries.length ? mergeGeometries(ghostGeometries) : null,
  };
}

// Share one request between a background warmup, presentation and gestures.
// A failed speculative request never spends CPU welding the scene. On use,
// reconstruct just the missing lines from the already-loaded IFC surfaces.
export function createOverlaySource(items, request = fetchOverlay, build = buildDigitalGeometry) {
  const descriptor = digitalGeometry.get(items);
  let warm, required;
  return (demand = false) => {
    warm ??= Promise.resolve().then(() => {
      if (descriptor?.lines) return descriptor; // v1/v2 package
      if (!descriptor?.key) return null; // original Fragments path
      mark("overlay-fetch");
      return request(descriptor.key, demand ? "high" : "low");
    }).catch(() => null);
    if (demand && !required) {
      // Do not let an unresponsive optional download hold a guided intro
      // or swallow the first interaction. A late response cannot replace
      // the geometry chosen for this scene.
      let timer;
      const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), 700); });
      required = Promise.race([warm, timeout]).then(loaded => {
        clearTimeout(timer);
        if (loaded) return loaded;
        mark("overlay-rebuild");
        return build(items);
      }).catch(() => {
        mark("overlay-skipped");
        return null; // keep the primary room and sensor IDs usable
      });
    }
    return required || warm;
  };
}

export function initDigitalLayer({ source, sensorAnchors, topY, element, presentation }) {
  const layer = new THREE.Group();
  layer.name = "Digital overlay";
  layer.visible = false;
  scene.add(layer);
  const labels = [];
  let installed = false;
  async function prepare(demand) {
    if (installed) return;
    const geometry = await source(demand);
    if (!geometry || installed) return;
    const edges = new THREE.LineSegments(geometry.lines, digitalMaterial(.9));
    edges.renderOrder = 6;
    edges.frustumCulled = false;
    layer.add(edges);
    if (geometry.ghostMesh) {
      const ghost = new THREE.Mesh(geometry.ghostMesh, digitalMaterial(.32, { depthTest: false }));
      ghost.renderOrder = 7;
      ghost.frustumCulled = false;
      layer.add(ghost);
    }
    installed = true;
    mark("overlay-ready");
    if (layer.visible) requestRender();
  }
  ensureOverlay = () => installed ? null : prepare(true);
  // Data lines: straight up from each sensor to a "data plane" at the top of the room. The LoRaWAN
  // gateway position is not known yet, so no network topology is drawn.
  const positions = [];
  for (const { anchor } of sensorAnchors) positions.push(anchor.x, anchor.y, anchor.z, anchor.x, topY, anchor.z);
  const lineGeometry = new THREE.BufferGeometry();
  lineGeometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const dataLines = new THREE.LineSegments(lineGeometry, digitalMaterial(0.75));
  dataLines.renderOrder = 6;
  layer.add(dataLines);
  for (const { id, anchor } of sensorAnchors) {
    const el = document.createElement("span");
    el.className = "tw-digital-label";
    el.textContent = id;
    el.hidden = true;
    element.appendChild(el);
    labels.push({ el, anchor });
  }
  onBeforeRender(() => updateDigitalLayer(layer, labels));
  if (presentation) return ensureOverlay();
  const off = onAfterRender(() => {
    off();
    void prepare(false);
  });
}

const projected = new THREE.Vector3();
function digitalStrength(point) {
  const ripple = shared.uRippleRadius.value > 0 && point.distanceTo(shared.uRippleCenter.value) < shared.uRippleRadius.value ? shared.uRippleFade.value : 0;
  const lens = point.distanceTo(shared.uLensCenter.value) < shared.uLensRadius.value ? shared.uLensStrength.value : 0;
  const intro = shared.uIntroActive.value > 0.5 && point.y < shared.uIntroCut.value && Math.hypot(point.x - shared.uRealCenter.value.x, point.z - shared.uRealCenter.value.z) > shared.uRealRadius.value ? 1 : 0;
  return Math.max(ripple, lens, intro);
}
function updateDigitalLayer(layer, labels) {
  // Read the same uniforms as the shader. An overlapping lens and ripple
  // must remain visible until both are done. Skip all draw calls at rest.
  const active = (shared.uRippleRadius.value > 0 && shared.uRippleFade.value > 0) ||
    shared.uLensStrength.value > 0 || (shared.uIntroActive.value > .5 && shared.uRealRadius.value < 1e5);
  if (!active && !layer.visible) return;
  layer.visible = active;
  if (!active) {
    for (const label of labels) label.el.hidden = true;
    return;
  }
  const canvas = getCanvas();
  const width = canvas.clientWidth, height = canvas.clientHeight;
  for (const label of labels) {
    const strength = digitalStrength(label.anchor);
    label.el.hidden = strength < 0.05;
    if (label.el.hidden) continue;
    projected.copy(label.anchor).project(camera);
    label.el.style.opacity = strength.toFixed(2);
    label.el.style.transform = `translate3d(${((projected.x + 1) * 0.5 * width).toFixed(1)}px, ${((1 - projected.y) * 0.5 * height).toFixed(1)}px, 0)`;
  }
}

let rippleTimer = 0;
// Click on empty space: a ring grows to ~6 m in 900 ms, holds 600 ms, then the layer fades in 500 ms.
export function ripple(point) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  cancelAnimationFrame(rippleTimer);
  shared.uRippleCenter.value.copy(point);
  const start = performance.now();
  const grow = reduced ? 0 : 900;
  const hold = reduced ? 300 : 600;
  const fade = reduced ? 300 : 500;
  const maxRadius = 6;
  // Start the ring immediately. If the very first click races a network
  // failure, keep the reveal until the local outlines have had a frame.
  let fadeAt = start + grow + hold;
  const pending = ensureOverlay?.();
  let ready = !pending;
  if (pending) void pending.then(() => {
    ready = true;
    fadeAt = Math.max(fadeAt, performance.now() + 100);
  });
  startAnimation("ripple");
  const step = (now) => {
    const t = Math.max(0, now - start);
    const growX = grow ? Math.min(1, t / grow) : 1;
    shared.uRippleRadius.value = maxRadius * (1 - (1 - growX) ** 3);
    shared.uRippleFade.value = !ready || now < fadeAt ? 1 : Math.max(0, 1 - (now - fadeAt) / fade);
    requestRender();
    if (!ready || now < fadeAt + fade) rippleTimer = requestAnimationFrame(step);
    else {
      shared.uRippleRadius.value = 0;
      shared.uRippleFade.value = 0;
      stopAnimation("ripple");
    }
  };
  rippleTimer = requestAnimationFrame(step);
}

let lensTimer = 0;
export function lensStart(point) {
  shared.uLensCenter.value.copy(point);
  void ensureOverlay?.();
  animateLens(1, 150);
}
export function lensMove(point) {
  shared.uLensCenter.value.copy(point);
  requestRender();
}
export function lensEnd() { animateLens(0, 300); }
function animateLens(target, duration) {
  cancelAnimationFrame(lensTimer);
  const from = shared.uLensStrength.value;
  const start = performance.now();
  startAnimation("lens");
  const step = (now) => {
    const x = THREE.MathUtils.clamp((now - start) / duration, 0, 1);
    shared.uLensStrength.value = from + (target - from) * x;
    requestRender();
    if (x < 1) lensTimer = requestAnimationFrame(step);
    else stopAnimation("lens"); // a held, motionless lens needs no frames
  };
  lensTimer = requestAnimationFrame(step);
}

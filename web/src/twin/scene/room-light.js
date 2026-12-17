// The field supplies local visibility and irradiance for the existing PBR
// shader. No extra camera, depth prepass, light per fixture or reflection pass.
import * as THREE from "three";
import envmapPhysical from "three/src/renderers/shaders/ShaderChunk/envmap_physical_pars_fragment.glsl.js";
import { decodeRoom, roomProbe } from "./room-atlas.js";
import { onAfterRender, onBeforeRender, getRenderer, requestRender, scene, startAnimation, stopAnimation } from "./viewer.js";
import { mark } from "../perf.js";

export const field = {
  twAtlas: { value: null },
  twFieldStrength: { value: 0 },
  twLampPower: { value: 0 },
  twProbeEye: { value: new THREE.Vector3() },
  twProbeMin: { value: new THREE.Vector3(-1, -1, -1) },
  twProbeMax: { value: new THREE.Vector3(1, 1, 1) },
};

export function initRoomLight(result) {
  mark("light-init");
  scene.environment = roomProbe();
  const before = onBeforeRender(() => { before(); mark("draw-start"); });
  const after = onAfterRender(() => {
    after();
    mark("draw-finish");
    mark("shader-count-" + getRenderer().info.programs.length);
  });
  if (!globalThis.DecompressionStream || !result?.items?.size) { mark("light-fallback"); return; }
  // A missing, stale or corrupt optional map must never block the room or
  // change which IFC components can be selected.
  void loadField(result).catch(error => {
    mark("light-fallback");
    console.warn("[BIM] Using base light:", error.message);
  });
}

// A narrow normal roll on the *existing* edges of rectangular BIM elements.
// Store distances to the four face margins, leaving every original position
// and triangle intact. Ignore pipes, curved fittings and non-planar faces.
export function addEdgeProfile({ geometry, userData: { key } }) {
  if (!["hplWhite", "ahu", "powderWhite", "duct", "tvBlack"].includes(key)) return;
  const { position: p, normal: n } = geometry.attributes;
  if (key === "duct" && p.count > 24) return;
  const min = geometry.boundingBox.min.toArray(), max = geometry.boundingBox.max.toArray();
  const margins = new Uint16Array(4 * p.count).fill(65535);
  for (let i = 0; i < p.count; i++) {
    const j = 3 * i;
    const axis = Math.abs(n.array[j]) > 0.99999 ? 0 : Math.abs(n.array[j+1]) > 0.99999 ? 1 : 2;
    if (Math.abs(n.array[j + axis]) < 0.99999) continue;
    const side = n.array[j + axis] > 0 ? max : min;
    if (Math.abs(side[axis] - p.array[j + axis]) > 0.0002) continue;
    for (let k = 0; k < 2; k++) {
      const a = (axis + 1 + k) % 3;
      margins[i * 4 + k * 2] = Math.round(4096 * (p.array[j + a] - min[a]));
      margins[i * 4 + k * 2 + 1] = Math.round(4096 * (max[a] - p.array[j + a]));
    }
  }
  geometry.setAttribute("twMargins", new THREE.BufferAttribute(margins, 4, true));
}

async function loadField(result) {
  mark("light-fetch");
  const response = await fetch("./models/fragments/zb202.zbl?v=3", {
    priority: "low", signal: AbortSignal.timeout(15000),
  });
  if (!response.ok || !response.body) throw Error("Lighting HTTP " + response.status);
  const data = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  mark("light-inflated");
  const { header, atlas, probe, attrs } = decodeRoom(data, result.items.values());
  mark("light-decoded");
  // Install only after the digital fallback has welded the original buffers.
  for (const item of result.items.values()) {
    for (const mesh of item.meshes) addEdgeProfile(mesh);
  }
  for (const { geometry, values } of attrs) {
    geometry.setAttribute("twLight", new THREE.BufferAttribute(values, 2, true));
  }
  field.twProbeEye.value.fromArray(header.eye);
  field.twProbeMin.value.fromArray(header.min);
  field.twProbeMax.value.fromArray(header.max);
  field.twAtlas.value = atlas;
  scene.environment.dispose();
  scene.environment = probe;
  mark("light-upload-pending");
  let first = true;
  const rendered = onAfterRender(() => {
    if (first) { mark("light-drawn"); first = false; }
    if (field.twFieldStrength.value === 1) { rendered(); mark("light-settled"); }
  });
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    field.twFieldStrength.value = 1;
    requestRender();
    return;
  }
  const start = performance.now();
  const off = onBeforeRender(() => {
    const t = THREE.MathUtils.smoothstep(performance.now() - start, 0, 320);
    field.twFieldStrength.value = t;
    if (t >= 1) { off(); stopAnimation("room-light"); }
  });
  startAnimation("room-light");
}

const fieldPars = /* glsl */`
varying vec2 vTwLight;
varying vec4 vTwMargins;
uniform sampler2D twAtlas;
uniform float twFieldStrength;
uniform float twLampPower;
uniform vec3 twProbeEye;
uniform vec3 twProbeMin;
uniform vec3 twProbeMax;

// Box projection gives the ceiling strips a stable position on the cabinet
// and table when orbiting. Fall back to a distant probe above the service deck.
vec3 twLocalRay(vec3 ray) {
  vec3 origin = clamp(vTwWorld, twProbeMin + 0.002, twProbeMax - 0.002);
  vec3 edge = mix(twProbeMin, twProbeMax, step(vec3(0.0), ray));
  vec3 delta = abs(edge - origin) / max(abs(ray), vec3(0.00001));
  float t = min(min(delta.x, delta.y), delta.z);
  float local = 1.0 - smoothstep(0.0, 0.4, distance(origin, vTwWorld));
  return mix(ray, normalize(origin + t * ray - twProbeEye), local * twFieldStrength);
}
`;

// Keep joins free of occlusion stripes. Separate the section by normal so
// even the top millimetres of the cut face stay concrete, never vinyl.
const shellLight = /* glsl */`
  bool twSlabCut = uFinish == 2.0 && twWorldNormal.y < 0.5;
  if (uFinish == 1.0 || twSlabCut) {
    vec3 twBase = material.diffuseColor;
    float twPlane = 0.85 + 0.12 * abs(twWorldNormal.z) + 0.09 * twWorldNormal.y;
    if (twSlabCut) {
      // Light concrete swatch (#c4c4c2, in linear RGB). Reuse the existing
      // mip-filtered roughness texture at aggregate and cement-cloud scales.
      float twGrain = 1.0;
      #ifdef USE_ROUGHNESSMAP
        float aggregate = texelRoughness.g - 169.0 / 255.0;
        float cement = texture2D(roughnessMap, vRoughnessMapUv * 0.107 + vec2(0.31, 0.53)).g - 169.0 / 255.0;
        twGrain += 0.86 * aggregate + 0.42 * cement;
        twGrain -= 0.09 * (1.0 - smoothstep(-0.088, -0.054, aggregate));
      #endif
      twBase = vec3(0.552, 0.552, 0.539) * twGrain;
      twPlane -= 0.085 * smoothstep(0.0, 0.52, uFloorLevel - vTwWorld.y);
      #if NUM_DIR_LIGHTS > 0
        // Broad sun-facing light only. Never sample a shadow map on the cut.
        vec3 sun = directionalLights[0].color;
        twBase *= 1.0 + 0.115 * max(0.0, dot(normal, directionalLights[0].direction)) * sun;
      #endif
    }
    vec3 twWash = mix(vec3(1.0), vec3(0.61, 0.58, 0.54), twLampPower);
    reflectedLight.indirectDiffuse = twBase * twPlane * twWash;
    reflectedLight.directDiffuse *= twSlabCut ? 0.0 : 0.12;
    reflectedLight.directSpecular = vec3(0.0);
    reflectedLight.indirectSpecular = vec3(0.0);
  }`;

const applyField = /* glsl */`
  // A positive X indexes a chart. Curved fittings have interpolated vertex
  // light (negative X). Missing attributes default to zero for open or moving layers.
  vec2 twSample = vTwLight.x > 0.0 ? texture2D(twAtlas, vTwLight).rg : abs(vTwLight);
  float twWeight = twFieldStrength * step(0.00001, abs(vTwLight.x));
  float twVisibility = mix(1.0, 0.055 + 1.19 * twSample.r * twSample.r, twWeight);
  float twIrradiance = mix(0.27, twSample.g, twWeight);
  vec3 twSkyTint = mix(vec3(0.91, 0.967, 1.045), vec3(0.61, 0.74, 1.0), twLampPower);
  reflectedLight.indirectDiffuse *= twVisibility * twSkyTint;
  reflectedLight.indirectSpecular *= 0.14 + 0.86 * sqrt(twVisibility);
  reflectedLight.directDiffuse *= 0.56 + 0.44 * twVisibility;
  reflectedLight.directSpecular *= 0.72 + 0.28 * twVisibility;
  vec3 twLightColor = mix(vec3(0.16, 0.16, 0.15), vec3(0.95, 0.72, 0.48), twLampPower);
  reflectedLight.indirectDiffuse += material.diffuseColor * twIrradiance * twLightColor;
  if (uFinish == 2.0) {
    // A modest, neutral lift in linear light on the vinyl face alone.
    reflectedLight.indirectDiffuse *= 1.17;
    reflectedLight.directDiffuse *= 1.17;
  }
`;

export function addRoomField(shader) {
  Object.assign(shader.uniforms, field);
  shader.vertexShader = `attribute vec2 twLight; varying vec2 vTwLight;
    attribute vec4 twMargins; varying vec4 vTwMargins;\n` + shader.vertexShader.replace(
    "#include <begin_vertex>", "#include <begin_vertex>\nvTwLight = twLight; vTwMargins = twMargins * 16.0;");
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
      vec4 twWidth = min(vec4(0.010), 0.003 + 0.42 * fwidth(vTwMargins));
      vec4 twBevel = 1.0 - smoothstep(vec4(0.0), twWidth, vTwMargins);
      vec2 twTilt = twBevel.yw - twBevel.xz;
      vec3 twWorldNormal = transformNormalByInverseViewMatrix(normal, viewMatrix);
      vec3 twAxis = abs(twWorldNormal);
      vec3 twLip = twTilt.x * twAxis.zxy + twTilt.y * twAxis.yzx;
      normal = normalize(normal + 0.8 * mat3(viewMatrix) * twLip);`)
    .replace("#include <envmap_physical_pars_fragment>", fieldPars + envmapPhysical.replace(
      "envMapRotation * reflectVec", "envMapRotation * twLocalRay(reflectVec)"))
    .replace("#include <aomap_fragment>", `#include <aomap_fragment>
      ${shellLight} else {
        ${applyField}
      }`);
}

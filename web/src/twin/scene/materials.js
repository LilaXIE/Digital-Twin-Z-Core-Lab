// IFC styles → PBR finishes, including the Revit floor texture and local fallback swatches,
// and the shader hook shared by every realistic material: dithered cut-away, the ripple/lens
// that reveals the digital layer, and the opening section plane.
import * as THREE from "three";
import { mark } from "../perf.js";
import { brushed, speckle, zinc } from "./finishes.js";
import { addRoomField } from "./room-light.js";

// Uniforms shared by realistic and digital-layer materials.
export const shared = {
  uRippleCenter: { value: new THREE.Vector3() },
  uRippleRadius: { value: 0 },
  uRippleWidth: { value: 0.25 },
  uRippleFade: { value: 0 },
  uLensCenter: { value: new THREE.Vector3() },
  uLensRadius: { value: 1.2 },
  uLensStrength: { value: 0 },
  uIntroCut: { value: 1e5 },
  uIntroActive: { value: 0 },
  uRealCenter: { value: new THREE.Vector3() },
  uRealRadius: { value: 1e5 },
  uAccent: { value: new THREE.Color(0x2f8cff) },
  uFloorLevel: { value: 0 },
};

export const MASK_GLSL = /* glsl */`
uniform vec3 uRippleCenter; uniform float uRippleRadius; uniform float uRippleWidth; uniform float uRippleFade;
uniform vec3 uLensCenter; uniform float uLensRadius; uniform float uLensStrength;
uniform float uIntroCut; uniform float uIntroActive; uniform vec3 uRealCenter; uniform float uRealRadius;
uniform vec3 uAccent;
float twRipple(vec3 p) {
  if (uRippleRadius <= 0.0) return 0.0;
  float d = distance(p, uRippleCenter);
  return (1.0 - smoothstep(uRippleRadius - 0.06, uRippleRadius, d)) * uRippleFade;
}
float twFront(vec3 p) {
  if (uRippleRadius <= 0.0) return 0.0;
  float d = distance(p, uRippleCenter);
  return (1.0 - smoothstep(0.0, uRippleWidth, abs(d - uRippleRadius))) * uRippleFade;
}
float twLens(vec3 p) { return (1.0 - smoothstep(uLensRadius * 0.82, uLensRadius, distance(p, uLensCenter))) * uLensStrength; }
float twIntroDigital(vec3 p) {
  if (uIntroActive < 0.5) return 0.0;
  return step(p.y, uIntroCut) * step(uRealRadius, distance(p.xz, uRealCenter.xz));
}
float twDither() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); }
`;

let materialSerial = 0;
const seenPrograms = new Set();
const finishId = { wallPaint: 1, columnPaint: 1, floor: 2, glass: 3, tvBlack: 4 };
const neutral = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
neutral.needsUpdate = true;

// flags: { revealable: walls/grating become see-through in the ripple; frontGlow: ripple ring drawn on the surface }
export function enhance(material, { revealable = false, frontGlow = false } = {}) {
  // Keep a single PBR program for solid surfaces plus the transparency variant.
  // Neutral one-pixel defaults give every surface the same map/UV defines.
  material.map ||= neutral;
  material.roughnessMap ||= neutral;
  const own = { uFinish: { value: finishId[material.name] ?? 0 }, uFade: { value: 1 }, uRevealable: { value: revealable ? 1 : 0 }, uFrontGlow: { value: frontGlow ? 1 : 0 } };
  material.userData.tw = own;
  material.defaultAttributeValues = { twLight: [0, 0], twMargins: [1, 1, 1, 1] };
  const id = ++materialSerial;
  material.onBeforeCompile = (shader) => {
    const pass = material.transparent ? "transparent" : "solid";
    if (!seenPrograms.has(pass)) { seenPrograms.add(pass); mark("shader-" + pass); }
    Object.assign(shader.uniforms, shared, own);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vTwWorld;")
      .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvTwWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vTwWorld;\nuniform float uFinish; uniform float uFloorLevel; uniform float uFade; uniform float uRevealable; uniform float uFrontGlow;\n${MASK_GLSL}`)
      .replace("void main() {", `void main() {
  if (vTwWorld.y > uIntroCut) discard;
  if (uIntroActive > 0.5 && distance(vTwWorld.xz, uRealCenter.xz) > uRealRadius) discard;
  float twReveal = uRevealable * max(twRipple(vTwWorld), twLens(vTwWorld));
  float twKeep = uFade * (1.0 - twReveal * 0.94);
  if (twKeep < 0.999 && twDither() > twKeep) discard;`)
      .replace("#include <dithering_fragment>", `#include <dithering_fragment>
  gl_FragColor.rgb += uAccent * twFront(vTwWorld) * uFrontGlow * 0.9;`);
    addRoomField(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
        if (uFinish == 2.0) {
          // Structural cut face below the polished finish.
          float twSurface = smoothstep(-0.016, -0.010, vTwWorld.y - uFloorLevel);
          diffuseColor.rgb = mix(vec3(0.254, 0.264, 0.274), diffuseColor.rgb, twSurface);
          roughnessFactor = mix(0.91, roughnessFactor, twSurface);
        }`)
      .replace("#include <opaque_fragment>", `
        if (uFinish == 3.0) {
          // Thin glass with Fresnel edges, without a separate transmission pass.
          float twGrazing = 1.0 - abs(dot(normal, normalize(vViewPosition)));
          float twFresnel = pow(clamp(twGrazing, 0.0, 1.0), 3.0);
          diffuseColor.a = mix(diffuseColor.a, 0.68, twFresnel);
          outgoingLight = mix(0.57 * totalDiffuse + 1.85 * totalSpecular,
            vec3(0.07, 0.14, 0.15) + totalSpecular, twFresnel);
        } else if (uFinish == 4.0) {
          // This IFC's screen panel belongs to tvBlack. Retain the reflected
          // room under neutral tone mapping, which compresses low luminances.
          vec3 twFilm = vec3(0.009, 0.016, 0.027) * (0.6 + 0.32 * (vTwWorld.y - uFloorLevel));
          outgoingLight = twFilm + 2.96 * reflectedLight.indirectSpecular + reflectedLight.directSpecular;
        }
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => "tw-room-pbr";
  material.userData.twId = id;
  return material;
}

// UV scale (texture repeats per metre) is applied by the loader's box projection.
const library = {};
function make(name, create) { return () => (library[name] ||= create()); }

export const MATERIALS = {
  wallPaint: make("wallPaint", () => new THREE.MeshStandardMaterial({ color: 0xeae7e0, map: speckle("plaster", 245, 19, 61), roughness: 0.95, metalness: 0, roughnessMap: speckle("paintRough", 228, 40, 3) })),
  columnPaint: make("columnPaint", () => new THREE.MeshStandardMaterial({ color: 0xece9e3, roughness: 0.88, metalness: 0 })),
  floor: make("floor", () => new THREE.MeshStandardMaterial({ color: 0x5f7387, roughness: 0.64, metalness: 0, roughnessMap: speckle("floorRough", 169, 50, 11) })),
  concrete: make("concrete", () => new THREE.MeshStandardMaterial({ color: 0xc4c4c2, roughness: 0.85, metalness: 0, roughnessMap: speckle("concreteRough", 210, 50, 13) })),
  hplWhite: make("hplWhite", () => new THREE.MeshStandardMaterial({ color: 0xebe9e1, roughness: 0.56, metalness: 0, roughnessMap: speckle("hplRough", 150, 22, 5) })),
  hplBlack: make("hplBlack", () => new THREE.MeshStandardMaterial({ color: 0x373c40, roughness: 0.64, metalness: 0, roughnessMap: speckle("hplRough", 150, 22, 5) })),
  aluminium: make("aluminium", () => new THREE.MeshStandardMaterial({ color: 0xd2d6d8, roughness: 0.43, roughnessMap: brushed(), metalness: 0.86 })),
  blackAluminium: make("blackAluminium", () => new THREE.MeshStandardMaterial({ color: 0x484d52, roughness: 0.42, roughnessMap: brushed(), metalness: 0.62 })),
  chrome: make("chrome", () => new THREE.MeshStandardMaterial({ color: 0xeef0f2, roughness: 0.18, metalness: 1 })),
  paintedMetal: make("paintedMetal", () => new THREE.MeshStandardMaterial({ color: 0x6d7074, roughness: 0.5, metalness: 0.35 })),
  galvanized: make("galvanized", () => new THREE.MeshStandardMaterial({ color: 0xbabcbe, map: zinc(), roughness: 0.45, metalness: 0.83, roughnessMap: speckle("galvRough", 170, 70, 17) })),
  grating: make("grating", () => new THREE.MeshStandardMaterial({ color: 0xa0a5a6, roughness: 0.47, metalness: 0.75, transparent: true, opacity: 0.2, depthWrite: false })),
  lacquer: make("lacquer", () => new THREE.MeshStandardMaterial({ color: 0x16191c, roughnessMap: speckle("satinLacquer", 219, 17, 52), roughness: 0.38, metalness: 0.12 })),
  tvBlack: make("tvBlack", () => new THREE.MeshStandardMaterial({ color: 0x14202b, roughness: 0.09, metalness: 0.04 })),
  screen: make("screen", () => new THREE.MeshStandardMaterial({ color: 0x12161b, roughness: 0.16, metalness: 0.23 })),
  glass: make("glass", () => new THREE.MeshStandardMaterial({ color: 0x98b2b4, roughness: 0.11, metalness: 0.08, transparent: true, opacity: 0.2, depthWrite: false })),
  insulation: make("insulation", () => new THREE.MeshStandardMaterial({ color: 0xd8d2c0, roughness: 0.95 })),
  plainWhite: make("plainWhite", () => new THREE.MeshStandardMaterial({ color: 0xf4f4f2, roughness: 0.7 })),
  plainGrey: make("plainGrey", () => new THREE.MeshStandardMaterial({ color: 0x8a8a88, roughness: 0.7 })),
  duct: make("duct", () => new THREE.MeshStandardMaterial({ color: 0xbac0c6, map: zinc(), roughness: 0.47, metalness: 0.69, roughnessMap: speckle("galvRough", 170, 70, 17) })),
  copper: make("copper", () => new THREE.MeshStandardMaterial({ color: 0xc9845a, roughness: 0.35, metalness: 1 })),
  powderWhite: make("powderWhite", () => new THREE.MeshStandardMaterial({ color: 0xf5f5f3, roughness: 0.55, metalness: 0.1 })),
  lampFrame: make("lampFrame", () => new THREE.MeshStandardMaterial({ color: 0xf6f6f4, roughness: 0.5, metalness: 0.1 })),
  lampLens: make("lampLens", () => new THREE.MeshStandardMaterial({ color: 0xf9f8f4, roughness: 0.4, emissive: new THREE.Color(0xfff1dc), emissiveIntensity: 0 })),
  ahu: make("ahu", () => new THREE.MeshStandardMaterial({ color: 0x9ba3a8, roughness: 0.43, metalness: 0.5 })),
  sensorPlastic: make("sensorPlastic", () => new THREE.MeshStandardMaterial({ color: 0xf7f7f5, roughness: 0.42, metalness: 0 })),
  sensorGlass: make("sensorGlass", () => new THREE.MeshStandardMaterial({ color: 0x17212b, roughness: 0.13, metalness: 0.1 })),
};

// UV repeats per metre for box projection.
export const UV_SCALE = { floor: 0.55, concrete: 0.8, wallPaint: 1.2, hplWhite: 1.5, hplBlack: 1.5, grating: 30, galvanized: 2, duct: 2, lacquer: 1.2 };

// IFC surface styles, matched by colour (0–255) and alpha within one model.
const STYLE_COLORS = {
  archi: [
    ["transparent", 120, 120, 120, 0], ["blue", 120, 120, 120, 255], ["concrete", 192, 192, 192, 255], ["insulation", 127, 127, 127, 255],
    ["air", 255, 255, 255, 255], ["aluminium", 244, 244, 244, 255], ["plaster", 249, 249, 249, 255], ["paintedMetal", 104, 104, 104, 255],
    ["hplWhite", 238, 238, 238, 255], ["blackAluminium", 25, 25, 25, 255], ["hplBlack", 20, 20, 20, 255], ["tvBlack", 49, 49, 49, 255],
    ["screen", 157, 157, 157, 26], ["lacquer", 90, 85, 69, 255], ["glass", 236, 240, 239, 20], ["galvanized", 189, 187, 185, 255],
  ],
  sensor: [["sensorPlastic", 250, 250, 250, 255], ["sensorGlass", 20, 20, 20, 255]],
};

function styleFor(modelId, rgba) {
  const styles = STYLE_COLORS[modelId];
  if (!styles || !rgba) return null;
  let best = null;
  let bestDistance = Infinity;
  for (const [name, r, g, b, a] of styles) {
    const distance = Math.abs(r - rgba.r) + Math.abs(g - rgba.g) + Math.abs(b - rgba.b) + Math.abs(a - rgba.a) * 0.5;
    if (distance < bestDistance) { bestDistance = distance; best = name; }
  }
  return bestDistance <= 12 ? best : null;
}

// Category and name decide first (walls are always paint, coverings are the 4 m grating), then the IFC style.
export function materialKeyFor({ modelId, category, name, rgba }) {
  const style = styleFor(modelId, rgba);
  // Walls and columns carry the placeholder "transparent" style in this IFC, so category decides first.
  if (modelId === "archi") {
    if (/WALL/.test(category)) return style === "insulation" ? "insulation" : "wallPaint";
    if (category === "IFCSLAB") return "floor";
    if (category === "IFCCOLUMN") return "columnPaint";
    if (category === "IFCCOVERING") return "grating";
    if (category === "IFCBUILDINGELEMENTPROXY") return style === "paintedMetal" ? "paintedMetal" : "galvanized";
    if (style === "transparent") return null;
    return ({ concrete: "concrete", aluminium: /cabiet|Cristaleira/i.test(name) ? "chrome" : "aluminium", plaster: "wallPaint", paintedMetal: "paintedMetal",
      hplWhite: "hplWhite", blackAluminium: "blackAluminium", hplBlack: "hplBlack", tvBlack: "tvBlack", screen: "screen", lacquer: "lacquer",
      glass: "glass", galvanized: "galvanized", insulation: "insulation", air: "plainWhite", blue: "plainGrey" })[style] || "plainWhite";
  }
  if (modelId === "mep") {
    if (/Lighting Fixture/i.test(name)) return "lampFrame";
    if (/Pipe|CU\b|Soldered/i.test(name)) return "copper";
    if (/Duct|Bend|Tee|Taper|Shoe|Branch/i.test(name)) return "duct";
    if (/Diffuser|Grille/i.test(name)) return "powderWhite";
    if (/AHU/i.test(name)) return "ahu";
    return "galvanized";
  }
  if (modelId === "sensor") return style === "sensorGlass" ? "sensorGlass" : "sensorPlastic";
  return "plainWhite";
}

const instances = new Map();
// One enhanced material per (key, variant); walls get their own instance so each can fade on its own.
export function materialFor(key, { unique = null, revealable = false, frontGlow = false } = {}) {
  const cacheKey = `${key}:${unique ?? ""}:${revealable}:${frontGlow}`;
  if (!instances.has(cacheKey)) {
    const base = MATERIALS[key]?.() || MATERIALS.plainWhite();
    const material = unique === null && !revealable && !frontGlow ? base : base.clone();
    material.name = key;
    instances.set(cacheKey, enhance(material, { revealable, frontGlow }));
  }
  return instances.get(cacheKey);
}

// The original image binding is present in the RVT/FBX appearance asset
// but absent from the IFC colour table. Keep the original UV projection.
// Load it *after* frame one, without changing shader defines or the model.
export async function refineVinyl() {
  const floors = [...instances.values()].filter(m=>m.name==="floor");
  if (!floors.length) return;
  const image = new Image();
  image.decoding="async";
  image.fetchPriority="low";
  image.src="./models/fragments/zb202-floor.jpg";
  await image.decode();
  if (image.naturalWidth!==768 || image.naturalHeight!==768) throw new Error("Unexpected floor map dimensions");
  const map=new THREE.Texture(image);
  map.colorSpace=THREE.SRGBColorSpace;
  map.wrapS=map.wrapT=THREE.RepeatWrapping;
  map.anisotropy=8;
  map.needsUpdate=true;
  // The small neutral fallback uses the sampled sRGB mean of the source.
  // The real bitmap is already in colour. A white multiplier preserves
  // the Revit diffuse appearance under the same light as the rest of ZB202.
  for (const floor of floors) {
    floor.color.setHex(0xffffff);
    floor.map=map;
  }
  mark("floor-texture");
}

export function allMaterials() { return [...instances.values()]; }

// The low tier softens small, bright reflected details to avoid subpixel flicker.
export function setGlassQuality(high) {
  for (const material of instances.values()) {
    if (material.name !== "glass") continue;
    material.roughness = high ? 0.11 : 0.24;
    material.opacity = high ? 0.2 : 0.235;
  }
}

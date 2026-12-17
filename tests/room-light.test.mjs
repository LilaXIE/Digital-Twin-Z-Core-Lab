import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import * as THREE from "three";
import { unpackBim } from "../web/src/twin/scene/model-binary.js";
import { decodeRoom, roomMeshes, roomSignature, roomProbe } from "../web/src/twin/scene/room-atlas.js";
import { addEdgeProfile, field } from "../web/src/twin/scene/room-light.js";
import { MATERIALS, materialFor, refineVinyl, setSurfaceShadows } from "../web/src/twin/scene/materials.js";
import { initNight, setLampsOn } from "../web/src/twin/scene/night.js";
import { trackShadowCasters } from "../web/src/twin/scene/lighting.js";

const root = new URL("../web/public/models/fragments/", import.meta.url);
async function asset(name) {
  const data = gunzipSync(await readFile(new URL(name, root)));
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
}
const { models } = unpackBim(await asset("zb202.bim"));
const items = Object.values(models).flat();
const meshes = roomMeshes(items);
const encoded = await asset("zb202.zbl");
const { header, attrs, probe, atlas } = decodeRoom(encoded.slice(0), items);

test("Revit vinyl uses the bitmap without a tint, including after a failed first request", async t => {
  const floor = materialFor("floor");
  const sample = floor.clone();
  const Image = globalThis.Image;
  t.after(() => {
    floor.map = sample.map;
    floor.color.copy(sample.color);
    if (Image === undefined) delete globalThis.Image;
    else globalThis.Image = Image;
  });
  assert.equal(floor.color.getHex(), 0x5f7387);
  assert.equal(materialFor("lacquer").color.getHex(), 0x16191c);
  assert.ok((await readFile(new URL("zb202-floor.jpg", root))).length < 145 * 1024);
  let unavailable = true;
  globalThis.Image = class {
    async decode() {
      if (unavailable) throw new Error("offline");
      this.naturalWidth = this.naturalHeight = 768;
    }
  };
  await assert.rejects(refineVinyl(), /offline/);
  assert.equal(floor.color.getHex(), 0x5f7387);
  assert.equal(floor.map, sample.map);
  unavailable = false;
  await refineVinyl();
  assert.equal(floor.color.getHex(), 0xffffff);
  assert.equal(floor.map.image.src, "./models/fragments/zb202-floor.jpg");
  assert.equal(floor.map.colorSpace, THREE.SRGBColorSpace);
  assert.equal(floor.map.wrapS, THREE.RepeatWrapping);
  assert.equal(floor.map.wrapT, THREE.RepeatWrapping);
});

test("the light field belongs to the checked-in real geometry and covers each receiver", () => {
  const hash = createHash("sha256");
  for (const { id, geometry: g } of meshes) {
    hash.update(id).update(g.attributes.position.array).update(g.attributes.normal.array).update(g.index.array);
  }
  assert.equal(hash.digest("hex"), header.sha256);
  assert.equal(roomSignature(meshes), header.signature);
  assert.equal(header.lamps, 6);
  assert.equal(attrs.length, 88);
  for (const { geometry, values } of attrs) {
    assert.equal(values.length, geometry.attributes.position.count * 2);
    for (let i = 0; i < geometry.index.count; i += 3) {
      const sign = offset => Math.sign(values[2 * geometry.index.getX(i + offset)]);
      assert.ok(sign(0) && sign(0) === sign(1) && sign(1) === sign(2), "No mixed chart/vertex interpolation");
    }
  }
});

test("a truncated field or changed room with the same GUID cannot apply stale shadows", () => {
  assert.throws(() => decodeRoom(encoded.slice(0, -1), items));
  const entry = items.find(item => item.category === "IFCSLAB");
  const changed = entry.meshes[0].geometry.clone().translate(0.02, 0, 0);
  const stale = items.map(item => item !== entry ? item : {
    ...item, meshes: [{ ...entry.meshes[0], geometry: changed }, ...entry.meshes.slice(1)],
  });
  assert.throws(() => decodeRoom(encoded.slice(0), stale), /differ/);
});

// Inspect the actual atlas in world coordinates, using the same projection as
// the planar charts in the baker. Require a face on the requested side.
function faceSampler(mesh, axis, sign) {
  const { geometry, values } = attrs.find(a => a.geometry === mesh.geometry);
  const { position, normal } = geometry.attributes;
  const uv = new THREE.BufferAttribute(values, 2, true);
  const chart = new THREE.Box2();
  const plane = (sign > 0 ? geometry.boundingBox.max : geometry.boundingBox.min).getComponent(axis);
  for (let i = 0; i < position.count; i++) {
    if (normal.getComponent(i, axis) * sign > 0.999 && Math.abs(position.getComponent(i, axis) - plane) < 0.001) {
      chart.expandByPoint(new THREE.Vector2().fromBufferAttribute(uv, i));
    }
  }
  assert.ok(!chart.isEmpty() && chart.min.x > 0);
  const { width, height, data } = atlas.image;
  return (x, y, z) => {
    const p = geometry.boundingBox.getParameter(new THREE.Vector3(x, y, z), new THREE.Vector3());
    const u = THREE.MathUtils.lerp(chart.min.x, chart.max.x, p.getComponent((axis + 1) % 3));
    const v = THREE.MathUtils.lerp(chart.min.y, chart.max.y, p.getComponent((axis + 2) % 3));
    const offset = 2 * (Math.floor(v * height) * width + Math.floor(u * width));
    return { ambient: data[offset], fixtures: data[offset + 1] };
  };
}

test("the actual floor receives table and cabinet shadows, independent of the camera", () => {
  const slab = meshes.find(mesh => mesh.key === "floor");
  const floor = faceSampler(slab, 1, 1);
  const sample = (x,z) => floor(x,slab.geometry.boundingBox.max.y,z);
  const table = sample(0.7, -2.68), aisle = sample(-1.2, -2.68), cabinet = sample(3.4, -2.68);
  assert.ok(aisle.fixtures > 120 && table.fixtures < 50 && cabinet.fixtures < 12);
  assert.ok(aisle.ambient > table.ambient && table.ambient > cabinet.ambient);
});

test("real wall and column meshes skip both sun paths and bevels without disabling furniture contact", () => {
  const counts = { wall: 0, post: 0, slab: 0, furniture: 0 };
  for (const { category, meshes } of models.archi) for (const source of meshes) {
    const { key } = source.userData;
    const mesh = new THREE.Mesh(source.geometry.clone(), materialFor(key));
    mesh.userData = { key, category };
    setSurfaceShadows(mesh);
    addEdgeProfile(mesh);
    if (/WALL/.test(category) || category === "IFCCOLUMN") {
      counts[category === "IFCCOLUMN" ? "post" : "wall"]++;
      assert.equal(mesh.castShadow, false);
      assert.equal(mesh.receiveShadow, false);
      assert.equal(mesh.material.userData.tw.uFinish.value, 1);
      assert.equal(mesh.geometry.hasAttribute("twMargins"), false);
    } else if (category === "IFCSLAB") {
      counts.slab++;
      assert.equal(mesh.castShadow, false);
      assert.equal(mesh.receiveShadow, true);
      assert.equal(mesh.material.userData.tw.uFinish.value, 2);
      assert.equal(mesh.geometry.hasAttribute("twMargins"), false);
    } else if (["lacquer", "hplWhite"].includes(key)) {
      counts.furniture++;
      assert.equal(mesh.castShadow, true);
      assert.equal(mesh.receiveShadow, true);
    }
    mesh.geometry.dispose();
  }
  assert.ok(Object.values(counts).every(n => n > 0));
});

test("matte shell and slab cuts bypass the baked field, keeping the upward vinyl face in it", () => {
  const { vertexShader, fragmentShader } = THREE.ShaderLib.standard;
  const shader = { vertexShader, fragmentShader, uniforms: {} };
  materialFor("floor").onBeforeCompile(shader);
  assert.match(shader.fragmentShader, /twSlabCut = uFinish == 2\.0 && twWorldNormal\.y < 0\.5/);
  assert.match(shader.fragmentShader, /if \(uFinish == 1\.0 \|\| twSlabCut\) \{[\s\S]*?\} else \{[^{}]+texture2D\(twAtlas/);
  assert.doesNotMatch(shader.fragmentShader, /vTwWorld\.y - uFloorLevel\);\s*diffuseColor\.rgb/);
});

test("the cut slab uses the local concrete swatch and stable grain, with a neutral lift only on vinyl", () => {
  const { vertexShader, fragmentShader } = THREE.ShaderLib.standard;
  const shader = { vertexShader, fragmentShader, uniforms: {} };
  const floor = materialFor("floor");
  floor.onBeforeCompile(shader);
  const cut = shader.fragmentShader.split("if (twSlabCut) {")[1].split("vec3 twWash")[0];
  const swatch = cut.match(/twBase = vec3\(([^)]+)\) \* twGrain/)[1].split(",").map(Number);
  assert.ok(swatch.every((v,i) => Math.abs(v - MATERIALS.concrete().color.toArray()[i]) < 0.001));
  assert.match(cut, /texture2D\(roughnessMap, vRoughnessMapUv/);
  assert.doesNotMatch(cut, /gl_FragCoord|twAtlas|shadowMap/);
  assert.ok(floor.roughnessMap.generateMipmaps);
  const grain = floor.roughnessMap.image.data.filter((_, i) => i % 4 === 1);
  assert.ok(Math.abs(grain.reduce((sum,v) => sum + v, 0) / grain.length - 169) < 1);
  assert.match(shader.fragmentShader, /if \(uFinish == 2\.0\) \{[^{}]*indirectDiffuse \*= (1\.\d+);\s*reflectedLight\.directDiffuse \*= \1;/);
});

test("the exposed wall/slab junction has no dark band on either face", () => {
  const slab = meshes.find(mesh => mesh.key === "floor");
  const { x, y } = slab.geometry.boundingBox.max;
  const wall = meshes.find(m => m.key === "wallPaint" && Math.abs(m.geometry.boundingBox.min.x - x) < 0.001 &&
    m.geometry.boundingBox.min.z < -5.2 && m.geometry.boundingBox.max.z > -0.7);
  const floorAt = faceSampler(slab, 1, 1);
  const wallAt = faceSampler(wall, 0, -1);
  // On both sides of the black cabinet. Compare the first texel with a
  // point 10 cm away, allowing the gradual variation of the six fixtures.
  for (const z of [-5.2, -4.5, -2, -1.5, -0.7]) {
    for (const sample of [d => floorAt(x - d, y, z), d => wallAt(x, y + d, z)]) {
      const seam = sample(0.001), interior = sample(0.1);
      assert.ok(Math.abs(seam.ambient - interior.ambient) <= 9, "No contact shading at Z " + z);
      assert.ok(Math.abs(seam.fixtures - interior.fixtures) <= 12, "No buried chart bleed at Z " + z);
    }
  }
});

test("the probe contains HDR emitters and shares the startup texture layout", () => {
  const fallback = roomProbe();
  assert.equal(probe.mapping, THREE.CubeUVReflectionMapping);
  assert.equal(probe.mapping, fallback.mapping);
  assert.equal(probe.image.width, fallback.image.width);
  assert.equal(probe.image.height, fallback.image.height);
  assert.ok(probe.image.data.some(v => THREE.DataUtils.fromHalfFloat(v) > 8));
  fallback.dispose();
});

test("cached sun shadows track layer visibility and transparent service states", () => {
  const mep = new THREE.Group(), sensor = new THREE.Group();
  const device = new THREE.Mesh(), duct = new THREE.Mesh();
  device.castShadow = duct.castShadow = true;
  mep.add(duct);
  sensor.add(device);
  const changed = trackShadowCasters({ mep, sensor });
  assert.equal(changed(), true);
  assert.equal(changed(), false);
  sensor.visible = false;
  assert.equal(changed(), true);
  assert.equal(changed(), false);
  duct.material.opacity = 0.3;
  assert.equal(changed(), true);
  assert.equal(duct.castShadow, false);
  duct.material.opacity = 1;
  assert.equal(changed(), true);
  assert.equal(duct.castShadow, true);
  assert.equal(changed(), false);
});

test("bevel profiles preserve original vertices, normals, index and draw groups", () => {
  for (const mesh of items.flatMap(item => item.meshes)) {
    const { attributes, index, groups } = mesh.geometry;
    const { position, normal } = attributes;
    addEdgeProfile(mesh);
    assert.equal(position, mesh.geometry.attributes.position);
    assert.equal(normal, mesh.geometry.attributes.normal);
    assert.equal(index, mesh.geometry.index);
    assert.equal(groups, mesh.geometry.groups);
    if (attributes.twMargins) assert.equal(attributes.twMargins.count, position.count);
  }
});

test("all BIM finishes share two shader variants and retain cutaway and ripple hooks", () => {
  const variants = new Set();
  for (const name of Object.keys(MATERIALS)) {
    const material = materialFor(name);
    const { vertexShader, fragmentShader } = THREE.ShaderLib.standard;
    const shader = { vertexShader, fragmentShader, uniforms: {} };
    material.onBeforeCompile(shader);
    variants.add([material.type, material.customProgramCacheKey(), material.transparent, shader.vertexShader, shader.fragmentShader].join("/"));
    assert.ok(material.map && material.roughnessMap);
    assert.equal(material.transmission, undefined);
    assert.equal(shader.uniforms.twAtlas, field.twAtlas);
    assert.match(shader.vertexShader, /vTwLight = twLight/);
    assert.match(shader.fragmentShader, /twLocalRay\(reflectVec\)/);
    assert.match(shader.fragmentShader, /twDither\(\) > twKeep/);
    assert.match(shader.fragmentShader, /twRipple\(vTwWorld\)/);
  }
  assert.equal(variants.size, 2);
});

test("all IFC lens groups and the irradiance field switch together without decals", () => {
  const before = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  try {
    const fixtures = items.filter(item => item.meshes.some(m => m.lens)).map(item => ({
      box: item.meshes[0].geometry.boundingBox,
      meshes: [{ material: [materialFor("lampFrame"), materialFor("lampLens", { unique: item.guid })] }],
    }));
    assert.equal(fixtures.length, header.lamps);
    initNight(fixtures);
    setLampsOn(true, { immediate: true });
    assert.equal(field.twLampPower.value, 1);
    assert.ok(fixtures.every(f => f.meshes[0].material[1].emissiveIntensity > 0));
    setLampsOn(false, { immediate: true });
    assert.equal(field.twLampPower.value, 0);
    assert.ok(fixtures.every(f => f.meshes[0].material[1].emissiveIntensity === 0));
  } finally {
    if (before === undefined) delete globalThis.window;
    else globalThis.window = before;
  }
});

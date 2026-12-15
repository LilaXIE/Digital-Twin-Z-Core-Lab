import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as modules from "node:module";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import * as THREE from "three";
import { registry } from "../web/src/twin/data/devices.js";
import { unpackBim } from "../web/src/twin/scene/model-binary.js";
import { inRoomViewport } from "../web/src/twin/scene/markers.js";
import { readingFrame, sensorFrame } from "../web/src/twin/scene/room-framing.js";
import { setViewInset, stopAnimation, viewInset } from "../web/src/twin/scene/viewer.js";

// Use ZB202's packed IFC triangles, including the real shelf, cabinet,
// ladder, TV and structural slab. Neither the device coordinates nor their
// order come from fixtures.
const asset = new URL("../web/public/models/fragments/zb202.bim", import.meta.url);
const bytes = gunzipSync(await readFile(asset));
const { models } = unpackBim(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const bounds = item => item.meshes.reduce((box, mesh) => box.union(mesh.geometry.boundingBox), new THREE.Box3());
const center = box => box.getCenter(new THREE.Vector3());
const box = models.archi.reduce((b, item) => b.union(bounds(item)), new THREE.Box3());
const slab = bounds(models.archi.find(i => i.category === "IFCSLAB"));
const table = bounds(models.archi.find(i => i.category === "IFCFURNISHINGELEMENT" && /table/i.test(i.name)));
const devices = registry.devices.filter(d => d.sensorGuid).map(device => {
  const box = bounds(models.sensor.find(item => item.guid === device.sensorGuid));
  const seat = device.model === "VS341";
  return { id: device.id, model: device.model, seat, center: center(box),
    anchor: center(box).setY(seat ? table.max.y + .12 : box.max.y + .03) };
});
const air = devices.filter(d => ["AM103", "AM308"].includes(d.model));
const sockets = devices.filter(d => d.model === "WS523");
const room = {
  box, slab, center: center(box), floorY: slab.max.y, table: center(table).setY(table.max.y),
  air: air.map(d => d.anchor), sockets: sockets.map(d => d.anchor),
};

const opaque = [], shell = [];
const material = new THREE.MeshBasicMaterial();
for (const item of [...models.archi, ...models.mep.filter(i => /Lighting Fixture/i.test(i.name))]) {
  const box = bounds(item);
  const surface = /IFCWALL|IFCDOOR|IFCSLAB|IFCCOLUMN/.test(item.category);
  for (const m of item.meshes) {
    if (["glass", "grating"].includes(m.userData.key)) continue;
    const mesh = new THREE.Mesh(m.geometry, material);
    mesh.name = item.name;
    // The reading views look in through the cutaway on the south wall.
    mesh.userData.south = surface && center(box).z > slab.max.z && box.min.z > slab.max.z - .1;
    opaque.push(mesh);
    if (surface) shell.push(mesh);
  }
}

const ray = new THREE.Raycaster();
function place({ position, target }, { width, height, right = 0, bottom = 0 }) {
  const cam = new THREE.PerspectiveCamera(40, width / height, .05, 400);
  cam.setViewOffset(width, height, right / 2, bottom / 2, width, height);
  cam.position.copy(position);
  cam.lookAt(target);
  cam.updateMatrixWorld();
  const delta = position.clone().sub(target);
  assert.ok(delta.length() > 1.2, "OrbitControls must not push the eye away");
  assert.ok(Math.acos(delta.y / delta.length()) < Math.PI * .498, "OrbitControls must not steepen this shot");
  return cam;
}
function visible(cam, list) {
  return cam.position.z > slab.max.z + .1 ? list.filter(m => !m.userData.south) : list;
}
function sightline(cam, anchor, description) {
  const direction = anchor.clone().sub(cam.position);
  ray.near = .05;
  ray.far = direction.length() - .08;
  ray.set(cam.position, direction.normalize());
  const first = ray.intersectObjects(visible(cam, opaque), false)[0];
  assert.equal(first?.object.name, undefined, description);
}

// Sample rays to the enclosing surfaces rather than counting sky-coloured
// pixels. This also detects a dark slab face in either lighting mode.
function coverage(cam, viewport, name, columns = 33, rows = 41, compactSockets = false) {
  const { width, height, right, surfaceBottom } = viewport;
  const context = visible(cam, shell);
  let lost = 0, edge = 0;
  const ndc = new THREE.Vector2();
  ray.near = .05;
  ray.far = 400;
  for (let y = 0; y < rows; ++y) for (let x = 0; x < columns; ++x) {
    const px = (x + .5) * (width - right) / columns;
    const py = (y + .5) * (height - surfaceBottom) / rows;
    ray.setFromCamera(ndc.set(px / width * 2 - 1, 1 - py / height * 2), cam);
    const hit = ray.intersectObjects(context, false)[0];
    if (!hit) ++lost;
    else if (hit.point.y < room.floorY - .01) ++edge;
  }
  assert.ok(lost / (columns * rows) < .005, name + " sky rays " + lost);
  // In a short landscape crop leave room for the south socket above
  // navigation, even if a sliver of the slab is visible below its label.
  const edgeLimit = compactSockets ? .025 : .007;
  assert.ok(edge / (columns * rows) < edgeLimit, name + " structural edge rays " + edge);
}

const layouts = [
  // Width, height, right inset, bottom sheet, measured bottom obstruction.
  [3440,1440,873,0,0], [1920,1080,659,0,0], [1440,900,527,0,0],
  [1366,768,473,0,0], [1280,800,470,0,0], [1280,1024,470,0,0],
  [1024,768,408,0,0], [900,750,408,0,0], [844,390,408,0,0], [760,500,408,0,0],
  [900,900,0,442,515], [768,1024,0,442,515], [834,1194,0,442,515],
  [430,932,0,485,571], [390,844,0,439,525], [360,800,0,416,502],
];

for (const plugs of [false, true]) {
  test((plugs ? "plug" : "air") + " readings fit the uncovered BIM with clear sightlines", () => {
    const markers = plugs ? sockets : air;
    assert.equal(markers.length, plugs ? 3 : 5);
    for (const [width, height, right, sheet, surfaceBottom] of layouts) {
      const bottom = sheet && plugs ? sheet + Math.round(.12 * height) : sheet;
      const viewport = { width, height, right, bottom, surfaceBottom };
      const cam = place(readingFrame(room, viewport, plugs), viewport);
      const name = width + "×" + height;
      for (const { id, anchor } of markers) {
        const p = anchor.clone().project(cam);
        const x = (1 + p.x) * width / 2, y = (1 - p.y) * height / 2;
        assert.ok(inRoomViewport(x, y, p.z, width, height, viewport), name + " " + id);
        assert.ok(x > 8 && x < width - right - 8, name + " lateral inset for " + id);
        const clearance = sheet ? 18 : 71;
        assert.ok(y > 53 && y < height - surfaceBottom - clearance, name + " vertical inset for " + id);
        sightline(cam, anchor, name + " " + id);
      }
      coverage(cam, viewport, name, 33, 41, plugs && !sheet && height < 760);
    }
  });
}

test("all 23 sensor views keep the selected anchor clear and the room in frame", () => {
  assert.equal(devices.length, 23);
  for (const d of devices) {
    const before = d.center.clone();
    const pose = sensorFrame(room, d.center, d.seat);
    assert.ok(d.center.equals(before));
    assert.ok(pose.target.equals(d.seat ? d.anchor : before));
    for (const [width, height, right, bottom, surfaceBottom] of [layouts[2], layouts.at(-2)]) {
      const viewport = { width, height, right, bottom, surfaceBottom };
      const cam = place(pose, viewport);
      sightline(cam, d.anchor, d.id + " anchor");
      sightline(cam, pose.target, d.id + " target");
      coverage(cam, viewport, d.id, 15, 13);
    }
  }
});

test("a translated BIM retains exactly the same framing and mounting-face choices", () => {
  const shift = new THREE.Vector3(-30, 3.8, 9);
  const move = v => v.clone().add(shift);
  const translated = {
    box: room.box.clone().translate(shift), slab: slab.clone().translate(shift),
    center: move(room.center), table: move(room.table), floorY: room.floorY + shift.y,
    air: room.air.map(move), sockets: room.sockets.map(move),
  };
  const equivalent = (original, other) => {
    for (const key of ["position", "target"]) assert.ok(move(original[key]).distanceTo(other[key]) < 1e-10, key);
  };
  for (const d of devices) {
    equivalent(sensorFrame(room, d.center, d.seat), sensorFrame(translated, move(d.center), d.seat));
  }
  for (const plugs of [false, true]) {
    const vp = { width: 390, height: 844, bottom: plugs ? 540 : 439, surfaceBottom: 525 };
    equivalent(readingFrame(room, vp, plugs), readingFrame(translated, vp, plugs));
  }
});

test("hidden markers do not leak a readout from under the sheet or right panel", () => {
  try {
    setViewInset({ bottom: 540, labelBottom: 575, surfaceBottom: 525 });
    assert.equal(inRoomViewport(315, 310, .5, 390, 844, viewInset()), true);
    assert.equal(inRoomViewport(315, 319, .5, 390, 844, viewInset()), false);
    setViewInset({ bottom: 439, labelBottom: 439, surfaceBottom: 525 });
    assert.equal(viewInset().labelBottom, 525);
    setViewInset({ right: 408 });
    assert.equal(inRoomViewport(615, 320, .5, 1024, 768, viewInset()), true);
    for (const [x,y,z] of [[616,320,.5], [-1,40,.5], [65,-1,.5], [80,60,1.2], [50,60,-2]]) {
      assert.equal(inRoomViewport(x, y, z, 1024, 768, viewInset()), false);
    }
  } finally {
    setViewInset();
    stopAnimation("inset");
  }
});

test("moving through an opening switches the near wall without a frame of full opacity", {
  skip: !modules.registerHooks && "Requires synchronous Node module hooks",
}, async t => {
  const original = globalThis.window;
  const controls = new THREE.EventDispatcher();
  const mock = globalThis.cameraAdapter = {
    camera: new THREE.PerspectiveCamera(), controls, render: null,
  };
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  const source = `const api = globalThis.cameraAdapter;
    export const camera = api.camera, getControls = () => api.controls;
    export const onBeforeRender = fn => { api.render = fn; };
    export const startAnimation = () => {}, stopAnimation = () => {};`;
  const hooks = modules.registerHooks({
    resolve(id, context, next) {
      if (id !== "./viewer.js" || !context.parentURL.includes("/scene/cutaway.js")) return next(id, context);
      return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
    },
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.cameraAdapter;
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  });
  const { initCutaway } = await import("../web/src/twin/scene/cutaway.js?crossing-test");
  const wall = models.archi.find(i => i.category.includes("WALL") && center(bounds(i)).z > slab.max.z);
  const material = { visible: true, userData: { tw: { uFade: { value: 1 } } } };
  const wallBox = bounds(wall);
  const at = z => {
    mock.camera.position.set(room.center.x, room.floorY + 1.6, z);
    controls.dispatchEvent({ type: "change" });
    mock.render();
  };
  mock.camera.position.set(room.center.x, room.floorY + 1.6, slab.max.z + 2);
  initCutaway([{ box: wallBox, meshes: [{ material }] }], room.center);
  mock.render();
  assert.equal(material.visible, false);
  at(slab.max.z - .5);
  assert.equal(material.userData.tw.uFade.value, 1);
  at(slab.max.z + .3);
  assert.equal(material.visible, false);
  assert.equal(material.userData.tw.uFade.value, 0);
});

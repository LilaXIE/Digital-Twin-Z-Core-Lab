import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import * as THREE from "three";
import { registry } from "../web/src/twin/data/devices.js";
import { unpackBim } from "../web/src/twin/scene/model-binary.js";
import { makeSeating, seatPositions } from "../web/src/twin/scene/seating.js";
import { constrainRoom, frameInterior } from "../web/src/twin/scene/camera-presets.js";

// Use the shipped, world-space IFC meshes. No sample room, hand-placed
// points or assumptions about the ordering of the sensor components.
const asset = new URL("../web/public/models/fragments/zb202.bim", import.meta.url);
const bytes = gunzipSync(await readFile(asset));
const { models } = unpackBim(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
function bounds(item) {
  return item.meshes.reduce((box, m) => box.union(m.geometry.boundingBox), new THREE.Box3());
}
const room = models.archi.reduce((box, item) => box.union(bounds(item)), new THREE.Box3());
const slab = bounds(models.archi.find(item => item.category === "IFCSLAB"));
const floor = slab.max.y;
const furniture = models.archi.filter(item => item.category === "IFCFURNISHINGELEMENT");
const table = bounds(furniture.find(item => /table/i.test(item.name)));
const devices = registry.devices.filter(device => device.model === "VS341");
const anchors = devices.map(({id, sensorGuid}) => {
  const matches = models.sensor.filter(item => item.guid === sensorGuid);
  assert.equal(matches.length, 1, id + " must resolve to exactly one IFC object");
  const box = bounds(matches[0]);
  const anchor = box.getCenter(new THREE.Vector3()).setY(box.max.y + .03);
  return { id, anchor };
});
const near = (a,b,tolerance=1e-6) => assert.ok(Math.abs(a-b) <= tolerance, a + " != " + b);

test("the front face of the real slab stays below the interior crop on phones and wide displays", () => {
  const center = table.getCenter(new THREE.Vector3());
  const base = {
    target: new THREE.Vector3(center.x+.11, floor+1.25, center.z+.38),
    position: new THREE.Vector3(center.x-1.12, floor+2.16, room.max.z+3.28),
  };
  for(const [width,height] of [[360,800],[390,844],[504,719],[810,833],[900,900],[1280,720],[1920,1080],[3440,1440]]) {
    const cam = new THREE.PerspectiveCamera(40, width/height, .05, 400);
    const {position,target} = frameInterior(base,cam.aspect);
    cam.position.copy(position);
    cam.lookAt(target);
    cam.updateMatrixWorld();
    const surface = new THREE.Plane(new THREE.Vector3(0,1,0), -floor);
    const ray = new THREE.Raycaster();
    for (const x of [-1,1]) {
      ray.setFromCamera(new THREE.Vector2(x,-1),cam);
      const hit = ray.ray.intersectPlane(surface,new THREE.Vector3());
      assert.ok(hit && hit.z < slab.max.z, `cut face at ${width} × ${height}, side ${x}`);
    }
    const tableMid = center.clone().setY(table.max.y).project(cam);
    assert.ok(Math.abs(tableMid.x) < .15 && Math.abs(tableMid.y) < .55);
  }
});

test("the ten VS341 positions generate two inward-facing rows along the actual table", () => {
  const points = seatPositions(table, floor, anchors);
  assert.equal(devices.length, 10);
  assert.equal(new Set(devices.map(device => device.sensorGuid)).size, 10);
  assert.equal(points.length, devices.length);
  assert.deepEqual(points.map(p => p.id).sort(), devices.map(d => d.id).sort());
  const middle = table.getCenter(new THREE.Vector3()).x;
  const rows = [[],[]];
  for (const p of points) {
    const { anchor } = anchors.find(a => a.id === p.id);
    near(p.z, anchor.z);
    near(p.y, floor + .001);
    const side = Math.sign(anchor.x - middle);
    const edge = side < 0 ? table.min.x : table.max.x;
    assert.ok((p.x - edge) * side > 0 && Math.abs(p.x-anchor.x) <= .65);
    const forward = new THREE.Vector3(0,0,1).applyAxisAngle(new THREE.Vector3(0,1,0),p.angle);
    near(forward.x,-side);
    rows[side === 1 ? 1 : 0].push(p.z);
  }
  for (const row of rows) {
    row.sort((a,b)=>a-b);
    assert.equal(row.length,5);
    for (let i=1;i<row.length;i++) assert.ok(row[i]-row[i-1] >= .5);
  }
  rows[0].forEach((z,i)=>near(z,rows[1][i],.005));
});

test("missing, malformed, implausible or ambiguous BIM anchors never produce replacement seats", () => {
  for (const geometry of [null,{},new THREE.Box3(),table.clone().translate(new THREE.Vector3(0,1,0))]) {
    assert.deepEqual(seatPositions(geometry,floor,anchors),[]);
  }
  for (const floorY of [undefined,NaN,Infinity]) assert.deepEqual(seatPositions(table,floorY,anchors),[]);
  for (const candidates of [undefined,null,{},[],[null]]) assert.deepEqual(seatPositions(table,floor,candidates),[]);
  const [one,two,...rest] = anchors;
  const invalid = [
    {id:one.id}, {anchor:one.anchor}, {id:" ",anchor:one.anchor}, {id:one.id,anchor:{}},
    ...[["x",NaN],["z",Infinity],["y",null],["x",table.max.x+1],["y",floor],
      ["z",table.min.z-.01],["x",(table.min.x+table.max.x)/2]]
      .map(([axis,v]) => ({id:one.id,anchor:{...one.anchor,[axis]:v}})),
  ];
  const ids = candidates => seatPositions(table,floor,candidates).map(p=>p.id).sort();
  const remaining = rest.map(p=>p.id).sort();
  assert.deepEqual(ids(rest),remaining);
  for (const bad of invalid) assert.deepEqual(ids([bad,...rest]),remaining);
  assert.deepEqual(ids([one,{...two,id:one.id},...rest]),remaining);
  assert.deepEqual(ids([one,{...two,anchor:one.anchor.clone().setZ(one.anchor.z-.1)},...rest]),remaining);
});

test("instanced chairs stay on the slab, clear IFC furniture and one another, and cannot be picked", () => {
  const points = seatPositions(table,floor,anchors);
  const group = makeSeating(points);
  assert.equal(group.userData.illustration,true);
  assert.equal(group.children.length,3);
  const solid = points.map(()=>new THREE.Box3());
  for (const mesh of group.children) {
    assert.ok(mesh.isInstancedMesh && mesh.userData.illustration);
    assert.equal(mesh.count,points.length);
    mesh.geometry.computeBoundingBox();
    for (const [i,p] of points.entries()) {
      const matrix = new THREE.Matrix4();
      mesh.getMatrixAt(i,matrix);
      const frame = new THREE.Matrix4().makeRotationY(p.angle).setPosition(p.x,p.y,p.z);
      matrix.elements.forEach((v,j)=>near(v,frame.elements[j]));
      const world = mesh.geometry.boundingBox.clone().applyMatrix4(matrix);
      assert.ok(world.min.x >= slab.min.x && world.max.x <= slab.max.x);
      assert.ok(world.min.z >= slab.min.z && world.max.z <= slab.max.z);
      if (!mesh.material.transparent) solid[i].union(world);
    }
  }
  for (const [i,chair] of solid.entries()) {
    assert.ok(chair.min.y >= floor && chair.min.y-floor < .005);
    assert.ok(chair.max.y > table.max.y && chair.max.y < floor+1.1);
    for (const item of furniture) assert.ok(!chair.intersectsBox(bounds(item)),item.name);
    for (const other of solid.slice(i+1)) assert.ok(!chair.intersectsBox(other));
    const ray = new THREE.Raycaster(new THREE.Vector3(points[i].x,floor+1.5,points[i].z),new THREE.Vector3(0,-1,0));
    assert.deepEqual(ray.intersectObject(group,true),[]);
  }
});

test("seating uses three shared indexed meshes and one compact contact texture for the whole room", () => {
  const group = makeSeating(seatPositions(table,floor,anchors));
  let vertices=0, triangles=0;
  for (const {geometry:g,count,material} of group.children) {
    const {position,normal,color} = g.attributes;
    assert.equal(g.groups.length,0);
    assert.ok(g.index.count > 0 && g.index.count % 3 === 0);
    assert.ok(g.index.array.every(i=>i >= 0 && i < position.count));
    assert.equal(position.count,normal.count);
    assert.ok(position.array.every(Number.isFinite));
    const v = new THREE.Vector3();
    for (let i=0;i<normal.count;i++) near(v.fromBufferAttribute(normal,i).length(),1,1e-4);
    if (!material.transparent) {
      assert.equal(color.count,position.count);
      assert.ok(color.array.every(n=>Number.isFinite(n) && n >= 0 && n <= 1));
    }
    vertices+=position.count;
    triangles+=count*g.index.count/3;
  }
  // Count uploaded geometry once, but each instance contributes triangles to a pass.
  assert.ok(vertices <= 1600, "Shared seating vertices: " + vertices);
  assert.ok(triangles <= 30000, "Instanced seating triangles per pass: " + triangles);
  const shadows = group.children.filter(mesh=>mesh.material.map);
  assert.equal(shadows.length,1);
  const [shadow] = shadows;
  assert.ok(shadow.material.transparent && !shadow.material.depthWrite && !shadow.castShadow);
  const {data,width,height} = shadow.material.map.image;
  assert.equal(data.byteLength,width*height*4);
  assert.ok(data.byteLength<=64*1024);
  assert.equal(data[3],0);
  assert.ok(data[4*(Math.floor(height/2)*width+Math.floor(width/2))+3]>0);
});

test("the orbit pivot cannot leave ZB202 and clamping preserves bearing and any shorter zoom", () => {
  const middle = table.getCenter(new THREE.Vector3()).setY(table.max.y);
  const limit = room.getSize(new THREE.Vector3()).length();
  const inside = middle.clone().add(new THREE.Vector3(1,2,3));
  assert.equal(constrainRoom(room,floor,inside,middle,limit),false);
  const directions = [new THREE.Vector3(1,2,3),new THREE.Vector3(-3,.1,-4),new THREE.Vector3(0,1,0)];
  for (const x of [room.min.x-100,middle.x,room.max.x+100])
    for (const y of [floor-10,middle.y,room.max.y+10])
      for (const z of [room.min.z-100,middle.z,room.max.z+100])
        for (const direction of directions) for (const distance of [1.2,limit*3]) {
          const desired = new THREE.Vector3(x,y,z);
          const target = desired.clone();
          const position = target.clone().addScaledVector(direction.clone().normalize(),distance);
          const moved = constrainRoom(room,floor,position,target,limit);
          assert.equal(moved,!desired.equals(middle) || distance>limit);
          near(target.x,THREE.MathUtils.clamp(x,room.min.x+.1,room.max.x-.1));
          near(target.y,THREE.MathUtils.clamp(y,floor,room.max.y-.1));
          near(target.z,THREE.MathUtils.clamp(z,room.min.z+.1,room.max.z-.1));
          const delta = position.clone().sub(target);
          near(delta.length(),Math.min(distance,limit));
          near(delta.normalize().dot(direction.clone().normalize()),1);
          const before = position.clone();
          constrainRoom(room,floor,position,target,limit);
          near(position.distanceTo(before),0);
        }
});

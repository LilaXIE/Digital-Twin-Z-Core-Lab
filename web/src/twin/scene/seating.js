// Optional, illustrative furniture for the interior view only. The IFC
// contains under-table VS341 devices but no chair geometry. Keep these
// meshes out of the IFC collection, picking, exports and engineering views.
import * as THREE from "three";

export function seatPositions(table, floor, anchors) {
  const finitePoint=p=>p && [p.x,p.y,p.z].every(Number.isFinite);
  if (!finitePoint(table?.min) || !finitePoint(table?.max) || !Number.isFinite(floor) || !Array.isArray(anchors)) return [];
  const { min, max } = table;
  const width = max.x - min.x;
  if (width < .8 || width > max.z - min.z || Math.abs(max.y - floor - .75) > .1) return [];
  const seats = [];
  for (const entry of anchors) {
    const { id, anchor:p } = entry || {};
    if (typeof id!=="string" || !id.trim() || !finitePoint(p)) continue;
    if ( p.x < min.x || p.x > max.x || p.z < min.z || p.z > max.z || Math.abs(max.y - p.y) > .12) continue;
    const side = p.x < (max.x + min.x) * .5 ? -1 : 1;
    const x = side < 0 ? min.x - .255 : max.x + .255;
    if (Math.abs(p.x - x) > .65) continue;
    seats.push({ id, x, y:floor + .001, z:p.z, angle:-side * Math.PI / 2 });
  }
  return seats.filter(p=>!seats.some(q=>q!==p && (q.id===p.id || (q.x===p.x && Math.abs(q.z-p.z)<.5))));
}

// A set of closed cross-sections. Each loft is one smooth indexed surface.
// The fabric back and waterfall seat use a rounded, slightly dished profile.
function surfaces() {
  const vertices = [], indices = [], tones = [];
  function loft(rings, sides, vertex, flip = false) {
    const first = vertices.length / 3;
    for (let i=0; i<rings.length; i++) {
      for (let j=0; j<sides; j++) {
        const angle = (flip ? -1 : 1) * 2 * Math.PI * j / sides;
        const [x,y,z,k=1] = vertex(rings[i],Math.cos(angle),Math.sin(angle));
        vertices.push(x,y,z);
        tones.push(k,k,k);
        if (!i) continue;
        const a=first + (i-1)*sides + j, b=first + (i-1)*sides + (j+1)%sides;
        indices.push(a,b,b+sides, a,b+sides,a+sides);
      }
    }
  }
  function geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position",new THREE.Float32BufferAttribute(vertices,3));
    g.setAttribute("color",new THREE.Float32BufferAttribute(tones,3));
    g.setIndex(indices);
    g.computeVertexNormals();
    return g;
  }
  return {loft,geometry};
}

const curve = a => Math.sign(a)*Math.pow(Math.abs(a),.43);
function cloth() {
  const shape = surfaces();
  shape.loft([[-.037,.001],[-.036,.86],[-.032,.94],[-.022,.984],[-.008,1],[.006,1],[.018,.986],[.028,.953],[.034,.882],[.037,.68],[.038,.45],[.039,.22],[.039,.001]],40,
    ([h,r],a,b)=>{
      const x=r*curve(a), z=r*curve(b);
      return [.235*x,.425+h+.013*x*x-.024*z**6+.008*z,.223*z, (.86+.13*z) * (z<-.48?1-.52*(z+.48)**2:1)];
    },true);
  shape.loft([[-.025,.001],[-.025,.88],[-.02,.956],[-.012,.991],[0,1],[.012,.991],[.021,.953],[.025,.88],[.026,.7],[.027,.52],[.027,.32],[.027,.14],[.027,.001]],40,
    ([d,r],a,b)=>{
      const x=r*curve(a), y=r*curve(b);
      return [(.228+.01*y)*x,.707+.177*y-.009*x*x,-.229+d+.057*x*x-.036*y+.012*Math.cos(y*Math.PI),.91+.09*y];
    });
  return shape.geometry();
}

function legs() {
  const frame = surfaces();
  // Slightly splayed steel legs, with polymer feet and two curved back supports.
  for (const x of [-1,1]) {
    for (const z of [-1,1]) {
      frame.loft([[.001,.001],[.001,.011],[.011,.013],[.014,.013],[.015,.012],[.38,.016],[.403,.016],[.404,.001]],12,
        ([y,r],a,b)=> [x*(.215-.109*y)+r*a,y,z*(.209-.101*y)+r*b,y<.014?.2:1-.28*y],true);
    }
    frame.loft([[.36,-.165],[.383,-.183],[.418,-.194],[.467,-.193],[.523,-.184],[.586,-.181],[.622,-.182]],12,
      ([y,z],a,b)=>[x*.172+.014*a,y,z+.013*b],true);
  }
  return frame.geometry();
}

// Soft contact shadows under the seat and its four feet. These sit entirely
// inside the slab. They do not alter the light bake or sensor overlays.
function contact() {
  const size=96, texels=new Uint8Array(size*size*4);
  for (let i=0;i<size*size;i++) {
    const x=Math.abs((i%size+.5)/size-.5), z=Math.abs((Math.floor(i/size)+.5)/size-.5);
    const d=(x-.215)**2+(z-.209)**2;
    const contact=.55*Math.exp(-d*2100)+.22*Math.exp(-d*270);
    const shadow=.32*Math.exp(-15*(x*x+z*z)) * Math.min(1,12*(.5-Math.max(x,z)));
    texels[4*i+3]=Math.round(255*Math.min(.9,contact+shadow));
  }
  const map=new THREE.DataTexture(texels,size,size);
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate=true;
  return map;
}

export function seatingGeometry() {
  return [cloth(),legs(),new THREE.PlaneGeometry(1,1).rotateX(-Math.PI/2).translate(0,.001,0)];
}

export function makeSeating(points) {
  const seats=new THREE.Group();
  seats.name="Illustrative seating";
  seats.userData.illustration=true;
  const materials=[
    new THREE.MeshStandardMaterial({color:0x44636a, vertexColors:true, roughness:.87}),
    new THREE.MeshStandardMaterial({color:0x4b5056, vertexColors:true, metalness:.63, roughness:.32}),
    new THREE.MeshBasicMaterial({map:contact(), transparent:true, depthWrite:false, toneMapped:false}),
  ];
  seatingGeometry().forEach((geometry,index)=>{
    const mesh = new THREE.InstancedMesh(geometry,materials[index],points.length);
    const frame=new THREE.Matrix4();
    points.forEach(({x,y,z,angle},i)=>mesh.setMatrixAt(i,frame.makeRotationY(angle).setPosition(x,y,z)));
    mesh.castShadow=mesh.receiveShadow=index!==2;
    mesh.raycast=()=>{};
    mesh.userData.illustration=true;
    seats.add(mesh);
  });
  return seats;
}

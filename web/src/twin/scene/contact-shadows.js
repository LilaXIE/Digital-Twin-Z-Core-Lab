// A one-time, plan-space bake. The model loader already put the IFC vertices in
// world coordinates, so this also works for rotated chairs, legs and cut-outs.
// No extra draw calls, shadow cameras, raycast targets or screen-space passes.
import * as THREE from "three";

function surface(size) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  return canvas.getContext("2d");
}

// Project the actual low faces, keeping a common winding so overlaps add to
// the silhouette. Batch paths to limit the cost on highly tessellated chairs.
function silhouette(ctx, items, top) {
  ctx.save();
  ctx.resetTransform();
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
  ctx.beginPath();
  let faces = 0;
  for (const item of items) {
    for (const mesh of item.meshes) {
      const { attributes: { position: p }, index, boundingBox } = mesh.geometry;
      if (boundingBox?.min.y > top) continue;
      const count = index?.count ?? p.count;
      for (let i = 0; i + 2 < count; i += 3) {
        const a = index ? index.getX(i) : i;
        const b = index ? index.getX(i + 1) : i + 1;
        const c = index ? index.getX(i + 2) : i + 2;
        if (Math.max(p.getY(a), p.getY(b), p.getY(c)) > top) continue;
        const x = p.getX(a), z = p.getZ(a);
        const x1 = p.getX(b), z1 = p.getZ(b), x2 = p.getX(c), z2 = p.getZ(c);
        const area = (x1 - x) * (z2 - z) - (z1 - z) * (x2 - x);
        if (Math.abs(area) < 1e-6) continue;
        ctx.moveTo(x, z);
        ctx.lineTo(area > 0 ? x1 : x2, area > 0 ? z1 : z2);
        ctx.lineTo(area > 0 ? x2 : x1, area > 0 ? z2 : z1);
        ctx.closePath();
        if (++faces % 512 === 0) { ctx.fill(); ctx.beginPath(); }
      }
    }
  }
  ctx.fill();
}

// Blurred shadow of a source drawn off-canvas. Canvas shadows are supported
// even where CanvasRenderingContext2D.filter is unavailable.
function blur(dst, src, radius, alpha) {
  dst.save();
  dst.shadowColor = "black";
  dst.shadowBlur = Math.max(1, 2 * radius);
  dst.shadowOffsetX = src.width * 2;
  dst.globalAlpha = alpha;
  dst.drawImage(src, -src.width * 2, 0);
  dst.restore();
}

export function bakeContacts(result, box, floorY, ground) {
  const slabs = result?.byCategory.get("IFCSLAB")?.filter(item => item.modelId === "archi");
  if (!slabs?.length || !Number.isFinite(floorY)) return;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const span = Math.max(size.x, size.z) + 2.4;
  const pixels = 768;
  const scale = pixels / span;
  const x0 = center.x - span / 2, z0 = center.z - span / 2;
  const mask = surface(pixels), ao = surface(pixels), base = surface(pixels);
  if (!mask || !ao || !base) return;
  mask.setTransform(scale, 0, 0, scale, -x0 * scale, -z0 * scale);
  const floorObjects = [...result.items.values()].filter(item => item.modelId === "archi"
    && /^(IFCFURNISHINGELEMENT|IFCFURNITURE|IFCCOLUMN|IFCWALL.*)$/.test(item.category)
    && item.box.min.y <= floorY + 0.18 && item.box.max.y >= floorY);
  ao.fillStyle = "white";
  ao.fillRect(0, 0, pixels, pixels);
  silhouette(mask, floorObjects, floorY + 1.1);
  blur(ao, mask.canvas, scale * 0.22, 0.36);
  silhouette(mask, floorObjects, floorY + 0.14);
  blur(ao, mask.canvas, scale * 0.058, 0.64);
  blur(ao, mask.canvas, scale * 0.017, 0.7);

  const texture = new THREE.CanvasTexture(ao.canvas);
  texture.channel = 1;
  for (const slab of slabs) {
    for (const mesh of slab.meshes) {
      const p = mesh.geometry.attributes.position;
      const uv = new Float32Array(2 * p.count);
      for (let i = 0; i < p.count; i++) {
        uv[2 * i] = (p.getX(i) - x0) / span;
        uv[2 * i + 1] = 1 - (p.getZ(i) - z0) / span;
      }
      mesh.geometry.setAttribute("uv1", new THREE.BufferAttribute(uv, 2));
      mesh.material.aoMap = texture;
      mesh.material.aoMapIntensity = 0.88;
      mesh.material.needsUpdate = true;
    }
  }

  // Reuse the existing sun-shadow catcher. The second mask follows the actual
  // slab footprint, even at night or when real-time shadows are disabled.
  silhouette(mask, slabs, Infinity);
  blur(base, mask.canvas, scale * 0.32, 0.26);
  blur(base, mask.canvas, scale * 0.072, 0.4);
  const footprint = new THREE.CanvasTexture(base.canvas);
  const stretch = new THREE.Vector2(4 * size.x / span, 4 * size.z / span);
  ground.material.onBeforeCompile = shader => {
    shader.uniforms.twFootprint = { value: footprint };
    shader.uniforms.twStretch = { value: stretch };
    shader.vertexShader = shader.vertexShader.replace("void main() {",
      "varying vec2 twUV; uniform vec2 twStretch; void main() { twUV = (uv - 0.5) * twStretch + 0.5;");
    shader.fragmentShader = shader.fragmentShader.replace("void main() {",
      "varying vec2 twUV; uniform sampler2D twFootprint; void main() {")
      .replace("#include <tonemapping_fragment>",
        "gl_FragColor.a += (1.0 - gl_FragColor.a) * texture2D(twFootprint, twUV).a;\n#include <tonemapping_fragment>");
  };
}

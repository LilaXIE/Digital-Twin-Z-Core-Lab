// Contact with the presentation ground only. The room's own surface contacts
// and penumbrae are computed from actual triangles by scripts/bake-room.mjs.
import * as THREE from "three";

export const groundDarkness = { value: 0 };

function surface(size) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  return canvas.getContext("2d");
}

// Project slab faces with a common winding so overlaps add to the silhouette.
function silhouette(ctx, items) {
  ctx.beginPath();
  for (const item of items) {
    for (const mesh of item.meshes) {
      const { attributes: { position: p }, index } = mesh.geometry;
      const count = index?.count ?? p.count;
      for (let i = 0; i + 2 < count; i += 3) {
        const a = index ? index.getX(i) : i;
        const b = index ? index.getX(i + 1) : i + 1;
        const c = index ? index.getX(i + 2) : i + 2;
        const x = p.getX(a), z = p.getZ(a);
        const x1 = p.getX(b), z1 = p.getZ(b), x2 = p.getX(c), z2 = p.getZ(c);
        const area = (x1 - x) * (z2 - z) - (z1 - z) * (x2 - x);
        if (Math.abs(area) < 1e-6) continue;
        ctx.moveTo(x, z);
        ctx.lineTo(area > 0 ? x1 : x2, area > 0 ? z1 : z2);
        ctx.lineTo(area > 0 ? x2 : x1, area > 0 ? z2 : z1);
        ctx.closePath();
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
  const pixels = 384;
  const scale = pixels / span;
  const x0 = center.x - span / 2, z0 = center.z - span / 2;
  const mask = surface(pixels), base = surface(pixels);
  if (!mask || !base) return;
  mask.setTransform(scale, 0, 0, scale, -x0 * scale, -z0 * scale);
  silhouette(mask, slabs);
  blur(base, mask.canvas, scale * 0.68, 0.29);
  blur(base, mask.canvas, scale * 0.17, 0.38);
  blur(base, mask.canvas, scale * 0.038, 0.63);
  const footprint = new THREE.CanvasTexture(base.canvas);
  const stretch = new THREE.Vector2(4 * size.x / span, 4 * size.z / span);
  // One matte presentation surface, anchored to the actual underside of the
  // slab. Feather its far edge into the page background instead of drawing a
  // horizon, an infinite grid or fictitious surrounding rooms.
  ground.material.toneMapped = false;
  ground.material.onBeforeCompile = shader => {
    shader.uniforms.twDark = groundDarkness;
    shader.uniforms.twFootprint = { value: footprint };
    shader.uniforms.twStretch = { value: stretch };
    shader.vertexShader = shader.vertexShader.replace("void main() {",
      "varying vec2 twUV; uniform vec2 twStretch; void main() { twUV = (uv - 0.5) * twStretch + 0.5;");
    shader.fragmentShader = shader.fragmentShader.replace("void main() {",
      "varying vec2 twUV; uniform sampler2D twFootprint; uniform float twDark; void main() {")
      .replace("#include <tonemapping_fragment>", `
        vec2 p = twUV - 0.5;
        float edge = 1.0 - smoothstep(0.44, 1.10, length(p));
        float contact = texture2D(twFootprint, twUV).a;
        float shade = 1.0 - (1.0 - gl_FragColor.a) * (1.0 - contact);
        float light = 1.08 - 0.24 * dot(p, vec2(0.77, -0.64)) - 0.18 * length(p);
        float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
        vec3 stone = mix(vec3(0.765, 0.773, 0.745), vec3(0.028, 0.037, 0.052), twDark);
        vec3 relief = stone * (light + grain * mix(0.018, 0.065, twDark));
        gl_FragColor = vec4(mix(relief, color * (1.0 - 0.92 * twDark), shade), edge);
        #include <tonemapping_fragment>`);
  };
}

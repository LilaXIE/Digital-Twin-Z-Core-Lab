// CPU-only transport for the room preview. No WebGL, browser or native dependencies.
// Both irradiance and radiance are relative artistic values, never measured illuminance.
import { Vector3, Box3 } from "three";

const reflectance = {
  // Revit vinyl diffuse luminance from linear RGB (0.1184, 0.1738, 0.2465).
  floor: 0.167, tvBlack: 0.031, screen: 0.09, hplBlack: 0.08, blackAluminium: 0.1,
  hplWhite: 0.78, lacquer: 0.032, galvanized: 0.4, paintedMetal: 0.27, ahu: 0.46,
  duct: 0.49, copper: 0.32, wallPaint: 0.76, columnPaint: 0.78, plainWhite: 0.81,
};

// Classify both ends of a ray. Suppress only the wall/slab contact pair,
// never a furniture or equipment shadow that happens to fall near a wall.
const SLAB = 1, WALL = 2;
export const boundaryKind = key => key === "floor" ? SLAB :
  key === "wallPaint" || key === "columnPaint" ? WALL : 0;

// A flat, escape-index BVH. The bake traces tens of millions of short rays, so keep
// each query allocation-free. The first intersection is also our diffuse bounce.
function tree(triangles) {
  const nodes = [], faces = [];
  const span = new Vector3();
  const area = box => {
    const { x, y, z } = box.getSize(span);
    return x * y + z * (x + y);
  };
  const grow = (box, t) => box.expandByPoint(t.a).expandByPoint(t.b).expandByPoint(t.c);
  const prefix = new Float64Array(triangles.length);
  function visit(list) {
    const box = new Box3();
    for (const t of list) grow(box, t);
    const node = { start: faces.length, count: 0, exit: 0, min: box.min, max: box.max };
    nodes.push(node);
    if (list.length <= 4) {
      node.count = list.length;
      faces.push(...list);
    } else {
      // Surface-area split to isolate large walls from tiny fasteners.
      let axis = "x", cut = 1, minCost = Infinity;
      const bounds = new Box3();
      for (const k of ["x", "y", "z"]) {
        list.sort((a, b) => a.mid[k] - b.mid[k]);
        bounds.makeEmpty();
        for (let j = 0; j < list.length - 1; j++) prefix[j] = (j + 1) * area(grow(bounds, list[j]));
        bounds.makeEmpty();
        for (let j = list.length - 1; j > 0; j--) {
          const cost = prefix[j - 1] + (list.length - j) * area(grow(bounds, list[j]));
          if (cost < minCost) { minCost = cost; axis = k; cut = j; }
        }
      }
      list.sort((a, b) => a.mid[axis] - b.mid[axis]);
      visit(list.slice(0, cut));
      visit(list.slice(cut));
    }
    node.exit = nodes.length;
  }
  visit(triangles);
  return { nodes, faces };
}

// Ignore transparent panes, open grating and switchable sensor markers in this
// diffuse bake. Fine grating geometry remains in the live BIM. Lamp samples are
// derived from the downward lens group of each supplied IFC fixture.
export function makeTracer(items) {
  const triangles = [], lamps = [];
  let floorY = -Infinity;
  for (const { meshes, modelId } of items) {
    if (modelId === "sensor") continue;
    for (const { geometry: g, userData: { key }, lens } of meshes) {
      if (key === "glass" || key === "grating") continue;
      const boundary = boundaryKind(key);
      if (boundary === SLAB) floorY = Math.max(floorY, g.boundingBox.max.y);
      const vertex = i => new Vector3().fromBufferAttribute(g.attributes.position, g.index.getX(i));
      const luminous = lens && g.groups.find(group => group.materialIndex === 1);
      const panel = new Box3();
      for (let i = 0; i < g.index.count; i += 3) {
        const a = vertex(i), b = vertex(i + 1), c = vertex(i + 2);
        const edge = b.clone().sub(a), leg = c.clone().sub(a);
        const n = new Vector3().crossVectors(edge, leg);
        if (n.lengthSq() < 1e-16) continue;
        const emit = luminous && i >= luminous.start && i < luminous.start + luminous.count;
        if (emit) panel.expandByPoint(a).expandByPoint(b).expandByPoint(c);
        triangles.push({
          a, b, c, edge, leg, n: n.normalize(), mid: a.clone().add(b).add(c).divideScalar(3),
          emit, albedo: reflectance[key] ?? 0.6, boundary,
        });
      }
      if (!panel.isEmpty()) {
        const center = panel.getCenter(new Vector3());
        const extent = panel.getSize(new Vector3());
        lamps.push({ ...center, w: extent.x, h: extent.z, area: extent.x * extent.z });
      }
    }
  }
  const { nodes, faces } = tree(triangles);
  let hit;
  function shoot(x, y, z, dx, dy, dz, far, any = false) {
    const ix = 1 / (dx || 1e-20), iy = 1 / (dy || 1e-20), iz = 1 / (dz || 1e-20);
    let best = far;
    hit = null;
    for (let j = 0; j < nodes.length;) {
      const { start, count, exit, min, max } = nodes[j];
      const x0 = (min.x - x) * ix, x1 = (max.x - x) * ix;
      const y0 = (min.y - y) * iy, y1 = (max.y - y) * iy;
      const z0 = (min.z - z) * iz, z1 = (max.z - z) * iz;
      if (Math.min(best, Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)) <
          Math.max(0, Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1))) {
        j = exit;
        continue;
      }
      j++;
      for (let k = start; k < start + count; k++) {
        const face = faces[k];
        const { a, edge, leg } = face;
        const px = dy * leg.z - dz * leg.y, py = dz * leg.x - dx * leg.z, pz = dx * leg.y - dy * leg.x;
        const det = edge.x * px + edge.y * py + edge.z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const rx = x - a.x, ry = y - a.y, rz = z - a.z;
        const u = (rx * px + ry * py + rz * pz) / det;
        if (u < 0 || u > 1) continue;
        const qx = ry * edge.z - rz * edge.y, qy = rz * edge.x - rx * edge.z, qz = rx * edge.y - ry * edge.x;
        const v = (dx * qx + dy * qy + dz * qz) / det;
        if (v < 0 || u + v > 1) continue;
        const t = (leg.x * qx + leg.y * qy + leg.z * qz) / det;
        if (t <= 0.0002 || t >= best) continue;
        hit = face;
        if (any) return t;
        best = t;
      }
    }
    return best;
  }

  // Differential area emitter, inverse square falloff and both cosine terms.
  function rayToLamp(x, y, z, nx, ny, nz, light, u, v) {
    const dy = light.y - 0.002 - y;
    if (dy <= 0) return 0;
    const dx = light.x + light.w * (u - 0.5) - x;
    const dz = light.z + light.h * (v - 0.5) - z;
    const cosine = dx * nx + dy * ny + dz * nz;
    if (cosine <= 0 || shoot(x, y, z, dx, dy, dz, 1, true) < 1) return 0;
    const r2 = dx * dx + dy * dy + dz * dz;
    return light.area * dy * cosine / (r2 * r2 + 0.0001);
  }

  // Cosine-weighted hemisphere with a reproducible per-texel rotation. Trace a
  // stratified subset one additional bounce towards the real ceiling fixtures.
  function irradiance(x, y, z, nx, ny, nz, seed, samples, receiver = 0) {
    // The painted faces extend into the slab. Extend the last lit row into
    // this buried strip to prevent bilinear filtering from leaking a line
    // of zero lamp energy into the visible side of the joint.
    if (receiver === WALL && Math.abs(ny) < 0.001 && y < floorY + 0.003) y = floorY + 0.003;
    const adjacent = receiver === WALL ? SLAB : receiver === SLAB && ny > 0.999 ? WALL : 0;
    x += nx * 0.001; y += ny * 0.001; z += nz * 0.001;
    const span = Math.sqrt(nx * nx + nz * nz);
    const tx = span > 1e-6 ? -nz / span : 1, tz = span > 1e-6 ? nx / span : 0;
    const bx = ny * tz, by = nz * tx - nx * tz, bz = -ny * tx;
    let ambient = 0, light = 0, bounce = 0;
    const spin = Math.PI * 2 * seed;
    for (let i = 0; i < samples; i++) {
      const r2 = (i + 0.5) / samples;
      const phi = spin + i * 2.399963229728653;
      const a = Math.sqrt(r2) * Math.cos(phi), b = Math.sqrt(r2) * Math.sin(phi), c = Math.sqrt(1 - r2);
      const dx = a * tx + b * bx + c * nx, dy = b * by + c * ny, dz = a * tz + b * bz + c * nz;
      const d = shoot(x, y, z, dx, dy, dz, 8);
      const surface = hit;
      if (!surface) { ambient += 1; continue; }
      // Short-range occlusion, broad penumbra and low-frequency diffuse return.
      const visibility = adjacent && surface.boundary === adjacent
        ? 1 : 1 - 0.52 / (1 + d * 6) - 0.48 / (1 + d * 0.52);
      ambient += visibility * (0.68 + 0.41 * surface.albedo) * (dy > 0 ? 1 : 0.86);
      if (i % 4 === 0 && !surface.emit) {
        const { n } = surface;
        const dir = dx * n.x + dy * n.y + dz * n.z > 0 ? -1 : 1;
        const l = lamps[((i / 4) + Math.floor(seed * lamps.length)) % lamps.length];
        const cos = rayToLamp(x + dx * (d - 0.002), y + dy * (d - 0.002), z + dz * (d - 0.002),
          n.x * dir, n.y * dir, n.z * dir, l, (seed + i * 0.041) % 1, (seed + i * 0.15) % 1);
        bounce += surface.albedo * Math.min(0.16, cos);
      }
    }
    const strata = samples / 12;
    for (const l of lamps) {
      for (let i = 0; i < strata; i++) {
        light += rayToLamp(x, y, z, nx, ny, nz, l, (i + seed) / strata, (0.618034 * i + seed) % 1);
      }
    }
    const indirect = 4 * lamps.length * bounce / samples;
    return [ambient / samples, 1 - Math.exp(-11 * (light / strata + indirect))];
  }

  function radiance(eye, ray) {
    const t = shoot(eye.x, eye.y, eye.z, ray.x, ray.y, ray.z, 30);
    const surface = hit;
    if (!surface) return 1.75 + ray.y * 0.8;
    if (surface.emit) return 18;
    const { n } = surface;
    const dir = ray.dot(n) > 0 ? -1 : 1;
    const x = eye.x + ray.x * (t - 0.001), y = eye.y + ray.y * (t - 0.001), z = eye.z + ray.z * (t - 0.001);
    let direct = 0;
    for (const l of lamps) direct += rayToLamp(x, y, z, dir * n.x, dir * n.y, dir * n.z, l, 0.5, 0.5);
    return surface.albedo * (0.62 + 0.24 * n.y * dir + 0.23 * n.z * dir + 0.05 * y + Math.min(1.5, 5 * direct));
  }
  return { lamps, irradiance, radiance };
}

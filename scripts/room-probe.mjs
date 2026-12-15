// Offline local reflection probe. Trace the supplied room once from above the
// meeting table, then prefilter in the layout expected by Three's cubeUV shader.
import { Vector3 } from "three";
import { PROBE_SIZE, PROBE_WIDTH, PROBE_HEIGHT } from "../web/src/twin/scene/room-atlas.js";

function direction(face, u, v) {
  return [
    new Vector3(1, v, u), new Vector3(-u, 1, -v), new Vector3(-u, v, 1),
    new Vector3(-1, v, -u), new Vector3(-u, -1, v), new Vector3(u, v, -1),
  ][face].normalize();
}

function sample(raw, x, y, z) {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  let face, u, v;
  if (ax >= Math.max(ay, az)) {
    face = x > 0 ? 0 : 3; u = z / x; v = y / ax;
  } else if (ay >= az) {
    face = y > 0 ? 1 : 4; u = -x / ay; v = -z / y;
  } else {
    face = z > 0 ? 2 : 5; u = -x / z; v = y / az;
  }
  const col = Math.floor((u + 1) * (PROBE_SIZE - 2) * 0.5 + 1);
  const row = Math.floor((v + 1) * (PROBE_SIZE - 2) * 0.5 + 1);
  return raw[(face * PROBE_SIZE + row) * PROBE_SIZE + col];
}

// Importance-sampled GGX with a cosine-weighted last level for diffuse IBL.
function kernel(roughness) {
  const rays = [];
  const count = roughness === 1 ? 2048 : 192;
  const alpha2 = roughness ** 4;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const s = (i + 0.5) / count;
    const cos = roughness === 1 ? Math.sqrt(1 - s) : 2 * (1 - s) / (1 + (alpha2 - 1) * s) - 1;
    if (cos <= 0) continue;
    const sin = Math.sqrt(1 - cos * cos), phi = i * 2.399963229728653;
    const w = roughness === 1 ? 1 : cos;
    rays.push({ x: sin * Math.cos(phi), y: sin * Math.sin(phi), z: cos, w });
    sum += w;
  }
  for (const ray of rays) ray.w /= sum;
  return rays;
}

export function bakeProbe(tracer, eye) {
  const raw = new Float32Array(6 * PROBE_SIZE ** 2);
  const output = new Uint8Array(PROBE_WIDTH * PROBE_HEIGHT);
  const axis = new Vector3(0, 1, 0), t = new Vector3(), b = new Vector3();
  const maxMip = Math.log2(PROBE_SIZE);
  for (let mip = maxMip; mip >= -2; mip--) {
    const size = Math.max(16, 2 ** mip);
    const roughness = [1, 0.8, 2 / 3, 8 / 15, 0.4, 0.305, 0.21][mip + 2] ?? (2 ** (-mip / 2) / 1.16);
    const rays = kernel(roughness);
    for (let face = 0; face < 6; face++) {
      const left = (face % 3) * size + Math.max(0, 4 - mip) * 48;
      const top = (face > 2 ? size : 0) + 4 * (PROBE_SIZE - size);
      for (let row = 0; row < size; row++) {
        for (let col = 0; col < size; col++) {
          const n = direction(face, (2 * col - 1) / (size - 2) - 1, (2 * row - 1) / (size - 2) - 1);
          let value = 0;
          if (mip === maxMip) {
            value = tracer.radiance(eye, n);
            raw[(face * size + row) * size + col] = value;
          } else {
            t.crossVectors(axis, n).normalize();
            b.crossVectors(n, t);
            for (const { x, y, z, w } of rays) {
              value += w * sample(raw,
                t.x * x + b.x * y + n.x * z,
                t.y * x + b.y * y + n.y * z,
                t.z * x + b.z * y + n.z * z);
            }
          }
          output[(top + row) * PROBE_WIDTH + left + col] = Math.min(255, Math.round(90 * Math.cbrt(value)));
        }
      }
    }
  }
  return output;
}

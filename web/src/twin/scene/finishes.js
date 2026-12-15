// Small, periodic material swatches shared by the existing IFC box UVs.
// These are visual finishes only; the model's type/material metadata stays intact.
import * as THREE from "three";

const cache = new Map();
function swatch(name, seed, size, srgb, paint) {
  if (cache.has(name)) return cache.get(name);
  let state = seed;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  const pixels = new Uint8ClampedArray(4 * size * size);
  paint(pixels, random, size);
  const map = new THREE.DataTexture(new Uint8Array(pixels.buffer), size, size);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.anisotropy = 4;
  if (srgb) map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;
  cache.set(name, map);
  return map;
}

export function speckle(name, base, spread, seed) {
  return swatch(name, seed, 128, false, (pixels, random) => {
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = pixels[i + 1] = pixels[i + 2] = base + (random() - 0.5) * spread;
      pixels[i + 3] = 255;
    }
  });
}

export function brushed() {
  return swatch("brushed", 23, 128, false, (pixels, random, size) => {
    for (let y = 0; y < size; y++) {
      const row = 166 + random() * 74;
      for (let x = 0; x < size; x++) {
        const i = 4 * (y * size + x);
        pixels[i] = pixels[i + 1] = pixels[i + 2] = row + 12 * random();
        pixels[i + 3] = 255;
      }
    }
  });
}

// The facets on galvanized steel share a crystal pattern, repeated at the
// metre scale already supplied by the model. Keep it quiet at room scale.
export function zinc() {
  return swatch("zinc", 83, 128, false, (pixels, random, size) => {
    const cells = 32;
    const jitters = Float32Array.from({ length: cells * cells * 3 }, random);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x * cells / size, v = y * cells / size;
      let closest = Infinity, shade = 1;
      for (let j = Math.floor(v) - 1; j <= Math.floor(v) + 1; j++) {
        for (let i = Math.floor(u) - 1; i <= Math.floor(u) + 1; i++) {
          const k = 3 * (((j + cells) % cells) * cells + (i + cells) % cells);
          const d = (u - i - jitters[k]) ** 2 + (v - j - jitters[k + 1]) ** 2;
          if (d < closest) { closest = d; shade = jitters[k + 2]; }
        }
      }
      const i = 4 * (y * size + x), tone = 218 + 33 * shade + 4 * random();
      pixels[i] = tone - 2; pixels[i + 1] = tone; pixels[i + 2] = tone + 1;
      pixels[i + 3] = 255;
    }
  });
}

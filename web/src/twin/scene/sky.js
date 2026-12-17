// Site time, including playback, determines the sky. The UI theme only dims it.
import { Vector3 } from "three";
import SunCalc from "suncalc";
import { SITE } from "../config/site.js";

const DEG = Math.PI / 180;
export const smooth = (lo, hi, x) => {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};

export function sunState(timeMs) {
  const { altitude, azimuth } = SunCalc.getPosition(new Date(timeMs), SITE.latitude, SITE.longitude);
  // SunCalc measures from south towards west. Site east is +X, south is +Z.
  const angle = azimuth + SITE.trueNorthDeg * DEG;
  const horizontal = Math.cos(altitude);
  const direction = new Vector3(-Math.sin(angle) * horizontal, Math.sin(altitude), Math.cos(angle) * horizontal);
  return { altitude, altitudeDeg: altitude / DEG, direction, morning: azimuth < 0 };
}

// Haurwitz clear-sky global horizontal irradiance (W/m²).
export function clearSkyIrradiance(zenithRad) {
  const cos = Math.cos(zenithRad);
  return cos <= 0 ? 0 : 1098 * cos * Math.exp(-0.057 / cos);
}

export function clearnessIndex(radiation, altitude) {
  if (!Number.isFinite(radiation) || altitude < 5 * DEG) return null;
  const clear = clearSkyIrradiance(Math.PI / 2 - altitude);
  return clear > 0 ? Math.min(1.2, Math.max(0, radiation / clear)) : null;
}

// Art-directed sRGB samples at zenith, clear air, haze, horizon and lower sky.
// A narrow warm band at first/last light recedes into a cool blue hour.
const NIGHT = [0x040812, 0x0a1220, 0x111e30, 0x1a283a, 0x09101b];
const BLUE = [0x101e40, 0x293f69, 0x4e6387, 0x957b82, 0x394664];
const DAWN = [0x547cb4, 0x9eb7d9, 0xe0d8dd, 0xffd2ab, 0xe6c6bc];
const DUSK = [0x466aab, 0x8f9dc7, 0xe1bdbe, 0xffbb89, 0xdfaaa0];
const GOLD = [0x78a7e1, 0xb9d4f1, 0xeae7e5, 0xffd6ae, 0xf5c9a7];
const DAY = [0x81b6ec, 0xb4d7f6, 0xe3edf5, 0xffebd5, 0xf7d7ba];
const HAZE = [0xa1bcda, 0xc2d5e7, 0xdfe7ed, 0xf6e9db, 0xf0d9c4];
const levels = [0, 0.32, 0.55, 0.76, 1];
const mix = (a, b, t) => a + (b - a) * t;
const channel = (color, shift) => (color >> shift) & 255;

export function skyPalette(sun, k, dark = false) {
  const a = sun.altitudeDeg;
  const horizon = sun.morning ? DAWN : DUSK;
  const [from, to, fraction] =
    a < -6 ? [NIGHT, BLUE, smooth(-13, -6, a)] :
    a < 0 ? [BLUE, horizon, smooth(-6, 0, a)] :
    a < 12 ? [horizon, GOLD, smooth(0, 12, a)] :
    [GOLD, DAY, smooth(12, 45, a)];
  // Fade in measured radiation only when the sun is high enough for a useful ratio.
  const haze = k == null ? 0 : (1 - smooth(0.12, 0.78, k)) * smooth(5, 20, a);
  const dim = dark ? 0.68 * smooth(-12, 4, a) : 0;
  const colors = from.map((color, i) => {
    const rgb = [16, 8, 0].map(shift => {
      const clear = mix(channel(color, shift), channel(to[i], shift), fraction);
      return Math.round(mix(mix(clear, channel(HAZE[i], shift), haze), channel(NIGHT[i], shift), dim));
    });
    return `rgb(${rgb.join(",")})`;
  });
  // The broad atmospheric glow drifts from east (right in the opening
  // view) to west. It deliberately does not draw a projected solar disc.
  const height = smooth(-2, 56, a);
  const x = 50 + sun.direction.x * 36;
  const y = 73 - height * 58;
  const opacity = (0.52 - height * 0.17) * (1 - 0.65 * haze) * (1 - dim);
  const alpha = (opacity * smooth(-10, 1, a)).toFixed(3);
  const glow = `rgba(255,${Math.round(215 + height * 37)},${Math.round(165 + height * 82)},${alpha})`;
  return { colors, x, y, glow, haze };
}

export function setBackdrop(sky, immediate) {
  const layer = document.querySelector(".tw-sky");
  layer.classList.toggle("sky-instant", immediate);
  sky.colors.forEach((color, i) => layer.style.setProperty("--sky-" + i, color));
  layer.style.setProperty("--sky-glow", sky.glow);
  layer.style.setProperty("--sky-x", sky.x.toFixed(2) + "%");
  layer.style.setProperty("--sky-y", sky.y.toFixed(2) + "%");
}

// Read the interpolated CSS values so a screenshot during twilight has the
// same horizon and light as the visible scene, even mid-transition.
export function currentBackdrop() {
  const css = getComputedStyle(document.querySelector(".tw-sky"));
  const read = key => css.getPropertyValue("--sky-" + key).trim();
  return { colors: levels.map((_, i) => read(i)), glow: read("glow"), x: parseFloat(read("x")), y: parseFloat(read("y")) };
}

export function paintBackdrop(ctx, w, h, sky) {
  const gradient = ctx.createLinearGradient(0, 0, 0, h);
  levels.forEach((stop, i) => gradient.addColorStop(stop, sky.colors[i]));
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.translate(w * sky.x / 100, h * sky.y / 100);
  ctx.scale(w * 0.56, h * 0.6);
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  glow.addColorStop(0, sky.glow);
  glow.addColorStop(1, "transparent");
  ctx.fillStyle = glow;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

import test from "node:test";
import assert from "node:assert/strict";
import { sunState, skyPalette, clearnessIndex, setBackdrop, currentBackdrop } from "../web/src/twin/scene/sky.js";

const hongKong = time => sunState(Date.parse(`2026-12-16T${time}:00+08:00`));
const samples = sky => sky.colors.map(color => color.match(/\d+/g).map(Number));

test("Hong Kong sun drives day, dusk and night even when the browser uses another time zone", () => {
  const day = hongKong("12:00");
  assert.deepEqual(day, sunState(Date.parse("2026-12-16T04:00:00Z")));
  const noon = skyPalette(day, null);
  const [[red, , blue], , , [r, g, b]] = samples(noon);
  assert.ok(blue > red + 50 && r > g && g > b);
  const dawn = skyPalette(hongKong("07:00"), null);
  const dusk = skyPalette(hongKong("17:40"), null);
  assert.ok(dawn.x > noon.x && noon.x > dusk.x && noon.y < dusk.y);
  assert.notDeepEqual(dawn.colors, dusk.colors);
  const night = skyPalette(hongKong("23:00"), null);
  assert.ok(Math.max(...samples(night).flat()) < 60);
  assert.deepEqual(night.colors, skyPalette(hongKong("23:00"), null, true).colors);
  assert.notDeepEqual(night.colors, skyPalette(day, null, true).colors);
});

test("seasonal daylight and irradiance affect the sky without flattening overcast days to grey", () => {
  const winter = hongKong("18:30");
  const summer = sunState(Date.parse("2026-06-16T18:30:00+08:00"));
  assert.ok(winter.altitudeDeg < -8 && summer.altitudeDeg > 5);
  assert.equal(clearnessIndex(200, winter.altitude), null);
  const day = hongKong("12:00");
  assert.equal(clearnessIndex(null, day.altitude), null);
  const overcast = skyPalette(day, clearnessIndex(0, day.altitude));
  const clear = skyPalette(day, clearnessIndex(1000, day.altitude));
  assert.ok(overcast.haze > clear.haze);
  const [[red, , blue], , , , [bottomRed, , bottomBlue]] = samples(overcast);
  assert.ok(blue > red + 30 && bottomRed > bottomBlue + 20);
  // A small change at the weather label thresholds must not cause a colour jump.
  for (const k of [0.3, 0.7]) {
    const a = samples(skyPalette(day, k - 0.001)).flat();
    const b = samples(skyPalette(day, k + 0.001)).flat();
    assert.ok(a.every((value, i) => Math.abs(value - b[i]) <= 1));
  }
});

test("CSS stop values, halo and position reach the PNG exporter without a second time lookup", t => {
  const values = new Map();
  let instant = false;
  const layer = {
    style: { setProperty: (key, value) => values.set(key, value) },
    classList: { toggle: (_, value) => { instant = value; } },
  };
  globalThis.document = { querySelector: () => layer };
  globalThis.getComputedStyle = () => ({ getPropertyValue: key => values.get(key) });
  t.after(() => { delete globalThis.document; delete globalThis.getComputedStyle; });
  const sky = skyPalette(hongKong("17:40"), null);
  setBackdrop(sky, true);
  assert.equal(instant, true);
  const captured = currentBackdrop();
  assert.deepEqual(captured.colors, sky.colors);
  assert.equal(captured.glow, sky.glow);
  assert.ok(Math.abs(captured.x - sky.x) <= 0.005 && Math.abs(captured.y - sky.y) <= 0.005);
  setBackdrop(sky, false);
  assert.equal(instant, false);
});

// ZB202 camera composition in the same metric world space as the BIM.
// The spatial overview needs the whole slab. For readings we instead
// compose through the south opening, leaving its exposed edge below frame.
import { MathUtils, Vector3 } from "three";

const { clamp, lerp } = MathUtils;

// Each keyed shot is [clear width / canvas height, eye X, height above
// floor, setback, target X, target height]. X is relative to the table.
// Setback is along +Z from the measuring plane, just beyond table centre.
// Keep the west shelf and the east ladder out of the sensor sightlines.
const AIR = [
  [.65, -2.10, 5.93, 11.37, -.23, 1.98],
  [.74, -2.42, 3.93, 10.42, -.29, 1.90],
  [.80, -2.12, 3.22, 9.98, -.28, 1.82],
  [.90, -1.34, 2.68, 9.42, -.18, 1.63],
  [1.00, -1.31, 2.68, 9.03, -.14, 1.48],
  [1.23, -1.18, 2.68, 7.94, -.13, 1.26],
  [1.65, -1.05, 2.68, 7.34, -.12, 1.16],
  [2.30, -.94, 2.52, 6.55, -.12, .94],
];
const SOCKETS = [
  [.65, -.03, 1.76, 8.86, -2.23, 1.67],
  [.80, -.58, 1.49, 8.19, -1.78, 1.40],
  [1.00, -.92, 1.36, 7.83, -1.37, 1.22],
  [1.25, -1.02, 1.29, 7.26, -1.09, .85],
  [1.65, -1.02, 1.34, 6.95, -.98, .50],
  [2.60, -.88, 1.21, 6.10, -.93, .30],
];
// In short landscape windows, come closer to the south socket instead
// of tilting the whole scene down and exposing the slab below it.
const SOCKETS_LANDSCAPE = [
  [.65, .50, .92, 6.27, -3.42, .70],
  [1.02, .20, .92, 6.16, -2.57, .49],
  [1.90, -.53, .93, 6.11, -1.21, .31],
];
// On a phone the nearest socket is on the south wall. Looking across it
// from the east separates it from the west-wall pair even in a narrow crop.
const SOCKETS_OVER_SHEET = [
  [.36, 1.53, 1.25, 13.56, -2.70, .67],
  [.46, .96, 1.24, 11.84, -2.23, .59],
  [.75, .40, 1.15, 8.76, -2.15, .46],
  [1.00, .08, 1.02, 7.06, -2.09, .33],
  [1.30, -.01, 1.00, 6.26, -1.75, .27],
  [2.10, -.08, 1.00, 5.86, -1.42, .08],
];

function interpolate(shots, ratio) {
  let i = 1;
  while (i < shots.length - 1 && ratio > shots[i][0]) ++i;
  const a = shots[i - 1], b = shots[i];
  const t = clamp((ratio - a[0]) / (b[0] - a[0]), 0, 1);
  return a.map((v, j) => lerp(v, b[j], t));
}

function airAboveSheet(ratio, covered) {
  // Fit both opposite-wall anchors without showing past the sides of the
  // opening. As the eye retreats, move west to see past the ladder.
  const extraSpace = clamp(1 - covered / .52, 0, 1);
  const tablet = MathUtils.smoothstep(ratio, .8, 1.1);
  const setback = clamp(Math.max(8.5 / ratio,
    Math.min(18.41, 3.06 + (1.27 + (7 + .67 * tablet) / ratio) * (1 - .39 * extraSpace))), 5.9, 24);
  const narrow = Math.max(0, .63 - ratio);
  const x = clamp(2.58 - setback * .27, -2.83, -.26);
  return [ratio, x, 2.34 + Math.min(narrow * 9, 1.95), setback, -.15, .98 + 1.3 * extraSpace + narrow * .4];
}

// Project the slab edge and the real device anchors analytically. An
// optical offset shifts the principal point but does not change the focal
// length. This is why fitting against the panel aspect alone reveals the
// slab or pushes an anchor into the bottom sheet.
function fitPitch(room, position, target, sockets, viewport) {
  const { height, bottom, surfaceBottom, fov } = viewport;
  const clear = Math.max(height * .15, height - surfaceBottom);
  const cy = (height - bottom) / 2;
  const focal = height / (2 * Math.tan(MathUtils.degToRad(fov * .5)));
  const depth = Math.hypot(position.x - target.x, position.z - target.z);
  const sin = (position.x - target.x) / depth, cos = (position.z - target.z) / depth;
  const along = (x, z) => sin * (position.x - x) + cos * (position.z - z);
  const slab = room.slab || room.box;
  const front = Math.max(along(slab.min.x, slab.max.z), along(slab.max.x, slab.max.z));
  const lower = Math.atan((clear - cy) / focal);
  // Preserve a little downward tilt above a sheet, raising the eye if
  // necessary for the front socket.
  const minPitch = bottom ? .032 : .0065;
  if (sockets && bottom) {
    position.y = Math.max(position.y, room.floorY + Math.tan(lower + .04) * front);
  }
  const slabLimit = Math.atan2(position.y - room.floorY, front) - lower - .003;
  const top = Math.min(clear * .25, 67);
  // On tablets the time controls move to the left of the meeting table.
  const lowerMargin = sockets ? 22 : viewport.width >= 640 ? 16 : 56;
  const low = clear - (bottom ? Math.min(clear * .18, lowerMargin) : Math.min(72, clear * .21));
  let pitchMin = minPitch, pitchMax = bottom ? slabLimit : Infinity;
  for (const anchor of (sockets ? room.sockets : room.air) || []) {
    const angle = Math.atan2(anchor.y - position.y, along(anchor.x, anchor.z));
    pitchMin = Math.max(pitchMin, Math.atan((cy - low) / focal) - angle);
    pitchMax = Math.min(pitchMax, Math.atan((cy - top) / focal) - angle);
  }
  const desired = Math.atan((position.y - target.y) / depth);
  const pitch = Math.max(pitchMin, Math.min(pitchMax, desired));
  target.y = position.y - Math.tan(pitch) * depth;
  // The sightline can meet the measuring plane beyond the floor or wall.
  // Pull the pivot in along that same ray to prevent a jump on first orbit.
  if (target.y < room.floorY) target.lerp(position, (room.floorY - target.y) / (position.y - target.y));
  const west = room.box.min.x + .16;
  if (target.x < west) target.lerp(position, (west - target.x) / (position.x - target.x));
}

export function readingFrame(room, { width, height, right = 0, bottom = 0, surfaceBottom = bottom, fov = 40 }, sockets) {
  const table = room.table || room.center;
  const ratio = Math.max(.28, (width - right) / height);
  const shot = bottom && !sockets
    ? airAboveSheet(ratio, bottom / height)
    : interpolate(sockets ? (bottom ? SOCKETS_OVER_SHEET : SOCKETS) : AIR, ratio);
  if (sockets && !bottom && height < 700) {
    const low = interpolate(SOCKETS_LANDSCAPE, ratio);
    const factor = MathUtils.smoothstep(700 - height, 0, 185);
    for (let i = 1; i < shot.length; i++) shot[i] = lerp(shot[i], low[i], factor);
  }
  const [, x, y, depth, u, v] = shot;
  const target = new Vector3(table.x + u, room.floorY + v, table.z - .36);
  const position = new Vector3(table.x + x, room.floorY + y, target.z + depth);
  // A sheet stops growing at its CSS height cap. In a tall viewport use
  // the additional clear space for a closer view, not the sky above ZB202.
  if (bottom && !sockets) {
    const spare = Math.max(0, .56 - surfaceBottom / height);
    const narrow = clamp((.71 - ratio) / .19, 0, 1);
    position.y += Math.min(4, spare * 13) * narrow - .35 * MathUtils.smoothstep(ratio, .8, 1.15);
    position.z -= Math.min(.105, spare * .47) * narrow * depth;
  } else if (bottom && sockets && ratio < .65) {
    const spare = Math.max(0, .48 - surfaceBottom / height);
    position.x += spare * 4;
    position.z -= depth * spare * .5;
    target.x -= spare * 2.4;
  }
  if (bottom || sockets) fitPitch(room, position, target, sockets, { width, height, bottom, surfaceBottom, fov });
  return { position, target };
}

// Treat the mounting face as the reference. Inheriting the last orbit
// direction can put the eye outside the west wall or inside the ladder.
// The IFC item and its marker remain fixed when switching devices.
export function sensorFrame(room, center, seat = false) {
  const target = center.clone();
  const { box, floorY, table } = room;
  const { x, z } = target;
  const height = target.y - floorY;
  let offset;
  if (x < box.min.x + .3) {
    // West wall, above the shelves or at the two low sockets.
    offset = height > 1 ? [2.73, 1, 1.84] : z < room.center.z ? [2.43, 1.10, .84] : [2.53, 1.24, -1];
  } else if (x > box.max.x - .7) {
    // Cabinet top. Stay below the grating and look from the aisle.
    offset = [-2.83, .94, 1.61];
  } else if (z > box.max.z - .3) {
    // South door and the adjacent low wall socket, viewed from inside.
    offset = x < room.center.x ? [-1, 1.36, -2.46] : [-.46, height > 1 ? 1.01 : 1.62, -2.65];
  } else if (z < box.min.z + .3) {
    // North wall below the TV. An oblique view avoids the table legs.
    offset = x < room.center.x ? [-2.03, .84, 1.69] : [1.36, .84, 2.2];
  } else {
    // Under-table occupancy markers already sit just above the worktop.
    if (seat && table) target.y = table.y + .12;
    const aisle = (table || room.center).x;
    offset = [clamp(aisle - x, -.58, .45), 1.5, 3.15];
  }
  return { target, position: target.clone().add(new Vector3(...offset)) };
}

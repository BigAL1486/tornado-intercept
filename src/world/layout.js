// Deterministic world layout shared by the terrain shader, vegetation, landmarks and gameplay.
import { ROAD } from '../core/config.js';
import { makeRng, mod, smoothstep } from '../core/math.js';

// ---------------------------------------------------------------- tornado track
// The vortex always advances eastward, so its track is a function of x. That lets any point on the
// ground ask "have I been hit?" without stored state: compare x with the vortex x and |z - trackZ(x)|
// with the swath radius.
export const TRACK = { x0: -620, x1: 5200, texX0: -2400, texLen: 9600, texN: 1024 };

export function trackZ(x) {
  const s = x - TRACK.x0;
  return -640 + 70 * Math.sin(s / 610) + 150 * Math.sin(s / 1750 + 0.15) + 34 * Math.sin(s / 233 + 1.0) - 0.012 * s;
}
/** Ground condensation radius (m) as a function of track position: pulses, then ropes out. */
export function trackR(x) {
  const s = x - TRACK.x0;
  const pulse = 182 + 34 * Math.sin(s / 520 + 0.6) + 20 * Math.sin(s / 187) + 26 * smoothstep(900, 2300, s);
  const rope = smoothstep(4300, 5500, s);
  return pulse * (1 - rope) + 24 * rope;
}
/** 0..1 overall vigour (drives wind speed, darkness, dust). */
export function trackI(x) {
  const s = x - TRACK.x0;
  return (0.86 + 0.14 * Math.sin(s / 700 + 0.9)) * (1 - 0.62 * smoothstep(4500, 5700, s));
}
/** Radius inside which structures and crops are destroyed. */
export const swathR = (x) => trackR(x) * 1.32;

// ---------------------------------------------------------------- fields
// 402 m quarter-section fields. Types: 0 ripe wheat, 1 native pasture, 2 row corn (mid June: head high, not yet tasselled),
// 3 stubble/tilled.
export const FIELD_N = 64;
export const FIELD_CELL = ROAD.L / 2;
export const fieldData = (() => {
  const r = makeRng(77), d = new Uint8Array(FIELD_N * FIELD_N);
  // central Kansas in June is mostly wheat, with irrigated corn on about a fifth of the ground
  for (let i = 0; i < d.length; i++) { const v = r(); d[i] = v < 0.48 ? 0 : v < 0.70 ? 1 : v < 0.89 ? 2 : 3; }
  const set = (cx, cz, t) => { d[mod(cz, FIELD_N) * FIELD_N + mod(cx, FIELD_N)] = t; };
  // Fields around the opening shot: ripe wheat west of the start road and up the track, and one long stand of corn
  // on the east side from z -180 to 1026 (the hero farm's yard is cut out of it).
  for (let cz = -4; cz <= 2; cz++) { set(-1, cz, 0); set(0, cz, cz >= 0 ? 2 : 0); }
  set(-2, -1, 0); set(-2, 0, 0); set(1, 0, 0); set(1, -1, 0); set(-1, -2, 0); set(1, 1, 2); set(-2, 1, 1);
  return d;
})();
export const fieldCell = (x, z) => [Math.floor((x - ROAD.NS0) / FIELD_CELL), Math.floor((z - ROAD.EW0) / FIELD_CELL)];
export function fieldType(x, z) { const [a, b] = fieldCell(x, z); return fieldData[mod(b, FIELD_N) * FIELD_N + mod(a, FIELD_N)]; }

// ---------------------------------------------------------------- roads
const tri = (v, o, L) => Math.abs(mod(v - o + L / 2, L) - L / 2);
/** Distance to nearest N-S road centreline and nearest E-W road centreline. */
export const roadDX = (x) => tri(x, ROAD.NS0, ROAD.L);
export const roadDZ = (z) => tri(z, ROAD.EW0, ROAD.L);
export const roadDist = (x, z) => Math.min(roadDX(x), roadDZ(z));

// ---------------------------------------------------------------- farmsteads
// x,z centre; r = bare yard radius; rot = yaw of the layout; drive: 1 west, 2 east, 3 north, 4 south
// (direction in which the driveway runs out to the road).
export const FARMS = [
  { x: 78, z: 268, r: 34, rot: -0.12, drive: 1, kind: 'hero' },       // foreground right of the opening frame, clear of the track
  { x: -412, z: -640, r: 38, rot: 0.3, drive: 1, kind: 'full' },     // being torn apart in frame one
  { x: 96, z: -688, r: 36, rot: -0.2, drive: 1, kind: 'full' },      // right beside the start road, hit about a minute in
  { x: 700, z: -520, r: 38, rot: 0.15, drive: 2, kind: 'full' },
  { x: 1240, z: -270, r: 36, rot: 1.5, drive: 4, kind: 'full' },
  { x: 1705, z: -420, r: 36, rot: -0.4, drive: 1, kind: 'full' },
  { x: 2330, z: -560, r: 38, rot: 0.2, drive: 2, kind: 'full' },
  { x: 2950, z: -880, r: 36, rot: 1.6, drive: 3, kind: 'full' },
  { x: 3330, z: -790, r: 36, rot: -0.1, drive: 1, kind: 'full' },
  { x: 4110, z: -770, r: 36, rot: 0.25, drive: 1, kind: 'full' },
];
// Pull every track farm onto the damage swath so each one is really hit.
for (let i = 1; i < FARMS.length; i++) {
  const f = FARMS[i], c = trackZ(f.x), lim = trackR(f.x) * 0.75;
  if (Math.abs(f.z - c) > lim) f.z = c + Math.sign(f.z - c) * lim;
  const d = roadDZ(f.z); // keep yards off the E-W roads
  if (d < f.r + 14) f.z += (f.z > ROAD.EW0 - ROAD.L / 2 ? -1 : 1) * (f.r + 14 - d);
}

// ---------------------------------------------------------------- terrain height
// Sum of sines so JS physics and the GLSL displacement agree exactly.
const bump = (d) => { const u = (d - ROAD.ditch) / 3.1; const v = 1 - u * u; return v > 0 ? v * v : 0; };
export function baseHeight(x, z) {
  return 5.2 * Math.sin(x * 0.0021 + 1.3) * Math.cos(z * 0.0017 - 0.4)
    + 2.4 * Math.sin(x * 0.0043 + z * 0.0029 + 2.1)
    + 1.0 * Math.sin(z * 0.0083 - x * 0.0047 + 0.7)
    + 0.22 * Math.sin(x * 0.031 + 0.5) * Math.sin(z * 0.027 + 1.1);
}
export function terrainHeight(x, z) {
  const a = roadDX(x), b = roadDZ(z);
  // ditches run beside each road and are filled where the other road crosses
  const da = bump(a) * smoothstep(4.5, 8.0, b), db = bump(b) * smoothstep(4.5, 8.0, a);
  const r = Math.min(a, b);
  const crown = 0.16 * (1 - smoothstep(0, ROAD.half + 1.2, r));
  return baseHeight(x, z) + crown - ROAD.ditchDepth * Math.max(da, db);
}
export function terrainNormal(x, z, out, e = 0.6) {
  const hx = terrainHeight(x + e, z) - terrainHeight(x - e, z), hz = terrainHeight(x, z + e) - terrainHeight(x, z - e);
  return out.set(-hx, 2 * e, -hz).normalize();
}

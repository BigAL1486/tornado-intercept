// Storm simulation: vortex position, structure, wind, pressure and precipitation.
// windAt() is mirrored in GLSL by windAt() in shaders/common.js. Change both together.
import * as THREE from 'three';
import { TRACK, trackZ, trackR, trackI, swathR, terrainHeight } from './layout.js';
import { clamp, lerp, smoothstep, noise1 } from '../core/math.js';

export class Storm {
  constructor(U) {
    this.U = U;
    this.reset();
  }
  reset(x = TRACK.x0) {
    this.t = 0; this.x = x; this.z = trackZ(x);
    this.speedMul = 1;
    this._derive(0);
  }
  /** Forward speed along the track, with surges and stalls. */
  groundSpeed() {
    const s = this.x - TRACK.x0; // slow while the chaser closes in, then it accelerates
    const k = smoothstep(330, 1100, s);
    return (lerp(5.4, 13.2, k) + k * (1.9 * Math.sin(s / 430) + 1.0 * Math.sin(s / 151))) * this.speedMul;
  }

  update(dt) {
    this.t += dt;
    const v = this.groundSpeed();
    const slope = (trackZ(this.x + 2) - trackZ(this.x - 2)) / 4;
    this.x += (v / Math.hypot(1, slope)) * dt;
    this._derive(dt);
  }
  _derive() {
    const x = this.x;
    this.z = trackZ(x);
    const slope = (trackZ(x + 2) - trackZ(x - 2)) / 4, k = 1 / Math.hypot(1, slope), v = this.groundSpeed();
    this.vx = v * k; this.vz = v * k * slope;
    this.R = trackR(x);                          // condensation radius at the ground
    this.I = trackI(x);                          // 0..1 vigour
    this.H = 640;                                // cloud base height above ground at the wall cloud
    this.rope = clamp(1 - this.R / 120);         // 0 wedge .. ~0.8 rope
    this.Rt = lerp(430, 70, this.rope);         // funnel radius at cloud base
    this.Rc = this.R * 1.12 + 6;                 // radius of maximum wind
    this.Vmax = lerp(48, 118, this.I);           // peak tangential wind, m/s (118 m/s = 264 mph, EF5)
    this.y = terrainHeight(x, this.z);
    // The funnel leans and writhes; more so while roping out.
    const w = 0.35 + this.rope * 2.2;
    this.leanX = (60 + 40 * Math.sin(this.t * 0.07)) * w + this.rope * 160;
    this.leanZ = (-30 + 45 * Math.cos(this.t * 0.053)) * w - this.rope * 90;
    const U = this.U; if (!U) return;
    U.uTor.value.set(this.x, this.z, this.R, this.I);
    U.uTor2.value.set(this.H, this.Rt, this.leanX, this.leanZ);
    U.uTor3.value.set(this.Rc, this.Vmax, this.rope, this.y);
    U.uTorVel.value.set(this.vx, this.vz);
  }

  /**
   * Rankine-type vortex: solid-body inside Rc, power-law decay outside, low-level radial inflow,
   * annular updraft with a weak core downdraft, plus storm motion and a rear-flank surge.
   */
  windAt(px, py, pz, out = new THREE.Vector3()) {
    const dx = px - this.x, dz = pz - this.z, r = Math.hypot(dx, dz) + 1e-3;
    const h = Math.max(0, py - this.y);
    const Rc = this.Rc, q = r / Rc;
    const prof = q < 1 ? q : Math.pow(q, -1.25);
    const surf = 0.62 + 0.38 * smoothstep(0, 24, h);                 // surface friction
    const vt = this.Vmax * prof * surf;
    const inflow = this.Vmax * 0.36 * prof * smoothstep(0.35, 1.15, q) * Math.exp(-h / 190);
    const a = (q - 0.78) / 0.52;
    const w = this.Vmax * 0.62 * Math.exp(-a * a) * smoothstep(0, 26, h) - 9 * Math.exp(-q * q * 9);
    const ix = dx / r, iz = dz / r;
    // counter-clockwise seen from above: tangent = (iz, -ix)
    out.set(iz * vt - ix * inflow, w, -ix * vt - iz * inflow);
    const near = 1 / (1 + (q / 3.2) ** 2);
    out.x += this.vx * 0.7 * near; out.z += this.vz * 0.7 * near;
    // rear-flank downdraft surge wrapping the south-west side
    const rfd = this.rfdAt(px, pz);
    out.x += 9 * rfd * this.I; out.z -= 3 * rfd * this.I;
    // ambient south-easterly inflow feeding the storm
    const amb = 1 - near;
    out.x += -5.5 * amb; out.z += -6.5 * amb;
    return out;
  }
  /** Rear-flank clear slot, 0..1: a hook-shaped arc wrapping from the west round the south of the vortex. */
  rfdAt(px, pz) {
    const dx = px - this.x, dz = pz - this.z, r = Math.hypot(dx, dz) / Math.max(this.R, 90);
    if (r > 9) return 0;
    const s = (-dx * 0.62 + dz * 0.78) / (Math.hypot(dx, dz) + 1e-3); // toward south-south-west
    return smoothstep(0.15, 0.85, s) * smoothstep(1.5, 2.3, r) * (1 - smoothstep(4.2, 6.5, r));
  }
  /** Wind including turbulent gusts, for the truck, instruments and debris near the player. */
  gustyWindAt(px, py, pz, out) {
    this.windAt(px, py, pz, out);
    const sp = out.length(), t = this.t;
    const g = 1 + 0.16 * noise1(t * 1.7, 1) + 0.1 * noise1(t * 4.3, 2) + 0.05 * noise1(t * 11, 3);
    out.multiplyScalar(g);
    out.x += noise1(t * 2.3, 5) * sp * 0.09; out.z += noise1(t * 2.7, 6) * sp * 0.09; out.y += noise1(t * 3.1, 7) * sp * 0.05;
    return out;
  }
  dist(px, pz) { return Math.hypot(px - this.x, pz - this.z); }
  /** Surface pressure in hPa. The deficit follows Rankine cyclostrophic balance (about rho*V^2 at the centre). */
  pressureAt(px, pz) {
    const q = this.dist(px, pz) / this.Rc, d = 1.08 * this.Vmax * this.Vmax * 0.01;
    return 972 - d * (q < 1 ? 1 - 0.5 * q * q : 0.5 / Math.pow(q, 1.72)) - 2.5 * this.rfdAt(px, pz);
  }
  /** Precipitation 0..1: forward-flank core north-east of the vortex, hooking round its north and west sides. */
  rainAt(px, pz) {
    const dx = px - this.x, dn = -(pz - this.z);               // east, north
    const ex = (dx - 1500) / 2600, en = (dn - 2300) / 1700;
    let core = Math.exp(-(ex * ex + en * en) * 1.15) * 1.25;
    const r = Math.hypot(dx, dn), th = Math.atan2(dn, dx);      // 0 east, PI/2 north, PI west
    const hookR = 1180 - 260 * clamp((th - 1.2) / 2.6);
    const hw = (r - hookR) / 330;
    const hook = Math.exp(-hw * hw) * smoothstep(0.55, 1.3, th) * 0.95;
    const wrap = Math.exp(-(((r - hookR * 0.92) / 250) ** 2)) * smoothstep(-2.0, -2.9, th) * 0.55;
    // light wind-driven rain reaches the road south of the vortex (stormMap.js draws a thinner veil there: seen from
    // miles off, the full amount washes out the cloud base behind it)
    const fringe = 0.16 * Math.exp(-(((r - 900) / 800) ** 2));
    return clamp(Math.max(core, hook, wrap, fringe) * (0.55 + 0.45 * this.I));
  }
  hailAt(px, pz) { return smoothstep(0.55, 0.95, this.rainAt(px, pz)); }
  /** True once the vortex has swept this ground point. */
  hit(px, pz, margin = 1) { return px < this.x && Math.abs(pz - trackZ(px)) < swathR(px) * margin; }
}

/** 1D lookup of the track for shaders: R = z centre, G = swath radius, B = condensation radius. */
export function makeTrackTexture() {
  const d = new Float32Array(TRACK.texN * 4);
  for (let i = 0; i < TRACK.texN; i++) {
    const x = TRACK.texX0 + (i + 0.5) / TRACK.texN * TRACK.texLen;
    d.set([trackZ(x), swathR(x), trackR(x), x < TRACK.x0 - 900 ? 0 : 1], i * 4);
  }
  const t = new THREE.DataTexture(d, TRACK.texN, 1, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}

// Yard iron: the pickup by the house, the gravity fuel tank, the propane tank, the disc left in the weeds.
// Static detail geometry (see farmDetail.js) built in the frame of the struct that owns it; nothing here is
// instanced, so every shape can be a real lofted or turned form rather than a stack of boxes.

import * as THREE from 'three';
import { farmTruck, TRIM_PAL } from '../vehicle/truckModel.js';
import { TRIM } from '../vehicle/truckTextures.js';

export function createProps(DT) {
  // paint(colour, roughness, rust): sun-chalked enamel; chrome and rubber are the same material with other numbers
  const paint = (c, rough = 0.5, rust = 0.3, ao = 1) => { DT.col(c[0], c[1], c[2], ao); DT.aux(rough, 0, rust, 0); };
  const chrome = (rust = 0.25) => { DT.col(0.55, 0.56, 0.57, 1); DT.aux(0.22, 1, rust, 0); };
  const rubber = () => { DT.col(0.03, 0.028, 0.026, 1); DT.aux(0.9, 0, 0, 0); };
  const dark = (ao = 0.6) => { DT.col(0.02, 0.019, 0.018, ao); DT.aux(0.8, 0, 0, 0); };

  /** A tyre and steel wheel on an axle along z at (x, y, z); s = which side the face is on. Sunk a little so the tread sits flat. */
  function wheel(x, y, z, s, R = 0.37, w = 0.25, rim = [0.3, 0.3, 0.29]) {
    const h = w / 2;
    DT.lod(0); rubber();
    DT.lathe('metal', [x, y, z], [0, 0, 1], [[R * 0.56, -h], [R * 0.9, -h * 1.04], [R * 0.985, -h * 0.72], [R, 0], [R * 0.985, h * 0.72], [R * 0.9, h * 1.04], [R * 0.56, h]], { seg: 18 });
    paint(rim, 0.4, 0.3);
    DT.lathe('metal', [x, y, z + s * h * 0.55], [0, 0, s], [[R * 0.57, 0.035], [R * 0.53, -0.015], [R * 0.34, -0.03], [R * 0.3, 0.0], [R * 0.2, 0.022], [R * 0.08, 0.03], [0, 0.03]], { seg: 14 });
  }

  // The family pickup: the same make as the chase truck, straight off the lot forty seasons ago. Enamel gone chalky, seams dark
  // with grime, windows full of dusk. Its front points along +x of the struct.
  let shell = null;
  const TURN = new THREE.Matrix4().makeRotationY(-Math.PI / 2);
  const LAMPS = [[0.2, 0.012, 0.01], [0.3, 0.1, 0.015], [0.32, 0.31, 0.29], [0.42, 0.42, 0.40], [0.16, 0.012, 0.01], [0.3, 0.3, 0.28], [0.3, 0.3, 0.28], [0.12, 0.01, 0.01], [0.3, 0.1, 0.015]];
  function pickup(S, rng) {
    const pal = [[0.075, 0.105, 0.15], [0.34, 0.29, 0.20], [0.17, 0.042, 0.034], [0.065, 0.095, 0.07], [0.145, 0.195, 0.205], [0.21, 0.14, 0.08]];
    const c = pal[(rng() * pal.length) | 0], rust = 0.42 + rng() * 0.2, ro = 0.34 + rng() * 0.16;
    shell ||= farmTruck();
    for (const { g, kind, M } of shell) {
      const m = TURN.clone(); if (M) m.multiply(M);
      DT.lod(kind === 'paint' || kind === 'tyre' ? 0 : 1);
      DT.soup('metal', g, m, (a) => {
        if (kind === 'paint') { const k = 1 - 0.55 * a; DT.col(c[0] * k, c[1] * k, c[2] * k, 1 - 0.4 * a); DT.aux(ro + 0.3 * a, 0, rust + 0.25 * a, -1); }
        else if (kind === 'glass') { DT.col(0.012 + 0.03 * a, 0.014 + 0.028 * a, 0.015 + 0.022 * a, 1); DT.aux(0.06 + 0.3 * a, 0, 0, -1); }
        else if (kind === 'lamp') { const l = LAMPS[a | 0] || LAMPS[2]; DT.col(l[0], l[1], l[2], 1); DT.aux(0.16, 0, 0.1, 0); }
        else if (kind === 'tyre') rubber();
        else { const t = TRIM_PAL[a | 0], rim = (a | 0) === TRIM.rim; rim ? DT.col(0.42, 0.42, 0.40, 1) : DT.col(t[0], t[1], t[2], 1); DT.aux(rim ? 0.4 : t[3], rim ? 0.35 : t[4], rim ? 0.35 : t[4] > 0.5 ? 0.35 : 0.1, 0); }
      }, kind === 'glass' ? 0.003 : 0.45);
    }
    DT.lod(0);
  }

  /** A horizontal tank with dished ends, axis along x: rolled shell, a weld bead where each head joins it. */
  function drumTank(c, r, len, seg = 24) {
    const h = len / 2, d = r * 0.22, prof = [], n = 9, sup = (a) => [r * Math.pow(Math.sin(a), 0.5), d * Math.pow(Math.cos(a), 0.75)];   // a shallow dish with a tight knuckle
    for (let k = 0; k <= n; k++) { const q = sup((k / n) * Math.PI / 2); prof.push([k ? q[0] : 0, -h - q[1]]); }
    for (let k = n; k >= 0; k--) { const q = sup((k / n) * Math.PI / 2); prof.push([k ? q[0] : 0, h + q[1]]); }
    DT.lathe('metal', c, [1, 0, 0], prof, { seg, up: [0, 1, 0] });
    DT.lod(1);
    for (const x of [-h + 0.02, 0, h - 0.02]) DT.lathe('metal', [c[0] + x, c[1], c[2]], [1, 0, 0], [[r - 0.002, -0.011], [r + 0.006, -0.004], [r + 0.006, 0.004], [r - 0.002, 0.011]], { seg, up: [0, 1, 0] });
    DT.lod(0);
  }
  /** Angle iron from a to b, its two flanges facing the x and z sides given by sx, sz. */
  function angle(a, b, w, sx, sz) {
    const t = 0.008;
    DT.bar('metal', [a[0] - sx * w / 2, a[1], a[2]], [b[0] - sx * w / 2, b[1], b[2]], w, t, { up: [0, 0, 1] });
    DT.bar('metal', [a[0], a[1], a[2] - sz * w / 2], [b[0], b[1], b[2] - sz * w / 2], w, t, { up: [1, 0, 0] });
  }
  /** Smooth pipe or hose through points (Catmull-Rom). */
  function hose(p, r, n = 4, seg = 6) {
    const at = (i) => p[Math.max(0, Math.min(p.length - 1, i))]; let q = p[0];
    for (let i = 0; i < p.length - 1; i++) for (let k = 1; k <= n; k++) {
      const t = k / n, a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2), o = [0, 1, 2].map((j) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t));
      DT.tube('metal', q, o, r, { seg }); q = o;
    }
  }
  /** A steel drum standing at (x, 0, z). */
  function drum(x, z, c, rust, tilt = 0) {
    const r = 0.29, h = 0.88, prof = [[0, 0], [r, 0], [r + 0.008, 0.012], [r, 0.03]];
    for (const y of [0.3, 0.59]) prof.push([r, y - 0.025], [r + 0.012, y], [r, y + 0.025]);
    prof.push([r, h - 0.03], [r + 0.008, h - 0.012], [r, h], [r - 0.012, h - 0.018], [0, h - 0.018]);
    DT.col(c[0], c[1], c[2], 1); DT.aux(0.55, 0, rust, -2); DT.lathe('metal', [x, -0.01, z], [tilt, 1, 0], prof, { seg: 20 });
  }

  // 300 gallons of farm diesel on an angle-iron stand: gravity feeds a filter, a hose and a nozzle hung on the leg
  function fuelStand(S, rng) {
    const red = rng() < 0.32, k = 0.85 + rng() * 0.2, c = red ? [0.108 * k, 0.046 * k, 0.038 * k] : [0.235 * k, 0.24 * k, 0.235 * k], rust = 0.45 + rng() * 0.3, H = 1.75, r = 0.48, y = H + r + 0.075;
    const iron = () => { DT.col(0.085, 0.07, 0.06, 1); DT.aux(0.75, 0.2, 0.75, 0); };
    DT.lod(0); iron();
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) angle([sx * 0.84, -0.2, sz * 0.6], [sx * 0.72, H, sz * 0.44], 0.065, sx, sz);
    for (const z of [-1, 1]) { DT.bar('metal', [-0.8, H, z * 0.44], [0.8, H, z * 0.44], 0.008, 0.07); DT.bar('metal', [-0.8, H + 0.035, z * 0.41], [0.8, H + 0.035, z * 0.41], 0.065, 0.008); }
    for (const x of [-0.72, 0.72]) DT.bar('metal', [x, H, -0.47], [x, H, 0.47], 0.008, 0.07);
    DT.lod(1);
    // flat-bar cross braces, bolted where they cross; one has let go at the foot
    for (const z of [-1, 1]) { DT.bar('metal', [-0.82, 0.42, z * 0.565], [0.735, 1.6, z * 0.462], 0.007, 0.04); DT.bar('metal', [0.82, 0.42, z * 0.575], [-0.735, 1.6, z * 0.47], 0.007, 0.04); }
    DT.bar('metal', [0.82, 0.42, -0.56], [0.74, 1.6, 0.44], 0.04, 0.007); DT.bar('metal', [-0.8, 0.95, -0.5], [-0.8, 0.12, 0.36], 0.04, 0.007);
    // saddles
    for (const x of [-0.48, 0.48]) { DT.lathe('metal', [x - 0.035, y, 0], [1, 0, 0], [[r + 0.006, 0], [r + 0.006, 0.07]], { seg: 10, up: [0, 1, 0], arc: [-Math.PI + 0.45, -0.45] }); for (const z of [-1, 1]) DT.bar('metal', [x, H, z * 0.43], [x, y - r * 0.42, z * r * 0.9], 0.07, 0.008); }
    // the tank itself (shell, heads, filler neck) is a loose piece in the debris pool, so it can rock on its saddles and go; see farms.js
    DT.lod(1); iron();
    // outlet: elbow, shut-off with a red lever, glass-bowl filter
    hose([[-0.62, y - r + 0.03, 0], [-0.62, H - 0.05, 0], [-0.64, H - 0.12, 0.02]], 0.02, 3);
    DT.tube('metal', [-0.64, H - 0.08, 0.02], [-0.64, H - 0.16, 0.02], 0.034, { seg: 8, caps: [true, true] }); DT.tube('metal', [-0.64, H - 0.17, 0.02], [-0.64, H - 0.31, 0.02], 0.045, { seg: 10, caps: [true, true] });
    paint([0.2, 0.03, 0.02], 0.5, 0.2); DT.bar('metal', [-0.64, H - 0.12, 0.05], [-0.56, H - 0.1, 0.13], 0.018, 0.006);
    rubber(); hose([[-0.64, H - 0.3, 0.02], [-0.65, 1.15, 0.05], [-0.7, 0.55, 0.2], [-0.8, 0.2, 0.42], [-0.9, 0.17, 0.6], [-0.95, 0.42, 0.68], [-0.9, 0.85, 0.63], [-0.88, 1.16, 0.58]], 0.0155, 4, 7);
    // nozzle: body, guard and spout, hooked over a bracket
    paint([0.3, 0.3, 0.29], 0.45, 0.3); DT.bar('metal', [-0.88, 1.14, 0.58], [-0.87, 1.33, 0.56], 0.035, 0.05); hose([[-0.87, 1.31, 0.56], [-0.86, 1.4, 0.53], [-0.8, 1.43, 0.45], [-0.76, 1.38, 0.38]], 0.012, 3);
    dark(0.8); hose([[-0.89, 1.15, 0.61], [-0.9, 1.2, 0.67], [-0.89, 1.29, 0.66], [-0.875, 1.32, 0.59]], 0.006, 3, 4); iron(); DT.bar('metal', [-0.78, 1.42, 0.5], [-0.92, 1.42, 0.55], 0.03, 0.008);
    DT.lod(0);
    const dc = [[0.07, 0.1, 0.15], [0.16, 0.075, 0.04], [0.15, 0.14, 0.12], [0.08, 0.1, 0.07]];
    const n = 1 + ((rng() * 3) | 0);
    const drums = [];
    for (let k = 0; k < n; k++) { const x = 1.5 + k * 0.64 + rng() * 0.05, z = -0.2 + rng() * 0.5, ci = (rng() * dc.length) | 0, rs = 0.3 + rng() * 0.5; rng(); drums.push({ x, z, ci, rust: rs }); }
    return { tank: { y, r, ci: red ? 4 : 5, rust }, drums };
  }

  // a 500-gallon tank on concrete blocks: chalked white, a domed valve cover, rust where the water sits
  function propane(S) {
    const rng = S.rng, r = 0.47, y = 0.8;
    DT.lod(0); DT.col(0.47, 0.47, 0.44, 1); DT.aux(0.6, 0, 0.3 + rng() * 0.25, -2); drumTank([0, y, 0], r, 2.25, 24);
    paint([0.42, 0.42, 0.4], 0.55, 0.4);
    DT.lathe('metal', [0, y + r - 0.02, 0], [0, 1, 0], [[0.17, 0], [0.17, 0.12], [0.14, 0.19], [0.07, 0.23], [0, 0.24]], { seg: 12 });
    for (const x of [-0.8, 0.8]) {
      paint([0.2, 0.16, 0.12], 0.7, 0.8); DT.box('metal', [x, y - r - 0.02, 0], [0.09, 0.1, 0.62]);
      DT.col(0.8, 0.79, 0.75, 0.8); DT.aux(0, 0); DT.box('concrete', [x, 0.02, 0], [0.4, 0.62, 0.8], { skip: 'y-' });
    }
    DT.lod(1); paint([0.1, 0.085, 0.07], 0.6, 0.7);
    DT.tube('metal', [0.1, y + r + 0.05, 0.1], [0.1, 0.1, 0.62], 0.012, { seg: 5 }); DT.box('metal', [-0.5, y + 0.12, r - 0.005], [0.16, 0.1, 0.01]);
    DT.lod(0);
  }

  // a tandem disc parked where it was last unhitched
  function discHarrow(S, rng) {
    const frame = rng() < 0.5 ? [0.15, 0.035, 0.028] : [0.05, 0.085, 0.045], n = 9;
    DT.lod(0);
    for (const gx of [-1, 1]) for (const row of [-0.6, 0.6]) {
      const yaw = gx * row * 0.3, cx = gx * 1.5, ax = Math.cos(yaw), az = -Math.sin(yaw), A = (t, y) => [cx + ax * t, y, row + az * t];
      paint(frame, 0.6, 0.55); DT.bar('metal', A(-1.4, 0.7), A(1.4, 0.7), 0.09, 0.09);
      for (const t of [-0.9, 0.9]) DT.bar('metal', A(t, 0.7), A(t, 0.32), 0.07, 0.025);
      paint([0.1, 0.075, 0.055], 0.7, 0.9); DT.tube('metal', A(-1.3, 0.3), A(1.3, 0.3), 0.022, { seg: 6 });
      for (let k = 0; k < n; k++) {
        const t = (k / (n - 1) - 0.5) * 2.5, s = gx * (row > 0 ? 1 : -1);
        DT.col(0.13, 0.095, 0.07, 0.8); DT.aux(0.5, 0.6, 0.75, 0);
        DT.lathe('metal', A(t, 0.3), [ax * s, 0, az * s], [[0.03, 0.055], [0.14, 0.04], [0.24, 0.018], [0.3, 0]], { seg: 14 });
      }
    }
    paint(frame, 0.6, 0.55);
    DT.bar('metal', [0, 0.74, -0.9], [0, 0.74, 0.9], 0.1, 0.1); DT.bar('metal', [-2.6, 0.76, 0], [2.6, 0.76, 0], 0.09, 0.09);
    DT.bar('metal', [0, 0.72, 0.8], [0, 0.5, 3.2], 0.09, 0.09);
    for (const x of [-0.95, 0.95]) { DT.bar('metal', [x, 0.74, 0], [x, 0.36, -0.1], 0.06, 0.06); wheel(x, 0.345, -0.1, x > 0 ? 1 : -1, 0.36, 0.2, [0.3, 0.28, 0.25]); }
  }

  // dusk-to-dawn lamp on the yard pole: a spun aluminium hood over a glowing refractor
  function lamp(S, at) {
    DT.lod(0); paint([0.3, 0.3, 0.3], 0.45, 0.3);
    DT.tube('metal', [0.05, at[1] - 0.12, 0], [at[0] - 0.12, at[1] + 0.1, 0], 0.025, { seg: 6 });
    DT.lathe('metal', [at[0], at[1] + 0.16, at[2]], [0, -1, 0], [[0, 0], [0.09, 0.01], [0.11, 0.1], [0.25, 0.14], [0.27, 0.18]], { seg: 14 });
    DT.col(1.0, 0.8, 0.45, 1); DT.aux(0.3, 0, 0, 3.2);
    DT.lathe('metal', [at[0], at[1], at[2]], [0, -1, 0], [[0.2, 0], [0.19, 0.08], [0.12, 0.17], [0, 0.2]], { seg: 12 });
  }

  // galvanised stock tank: rolled rim over a tube, pressed ribs, a riveted seam, clear dark water with scum at the edge
  function stockTank(c, r, h) {
    const galv = (k, rough, rust, ao = 1) => { DT.col(0.42 * k, 0.43 * k, 0.44 * k, ao); DT.aux(rough, 0.85, rust, 0); };
    DT.lod(0); galv(0.92, 0.45, 0.42);
    const prof = [[r, -0.05]];
    for (const y of [0.2, 0.42, 0.64]) prof.push([r, h * y - 0.032], [r + 0.013, h * y - 0.012], [r + 0.013, h * y + 0.012], [r, h * y + 0.032]);
    prof.push([r, h - 0.03]);
    DT.lathe('metal', c, [0, 1, 0], prof, { seg: 40 });
    galv(1.25, 0.3, 0.12); DT.lathe('metal', c, [0, 1, 0], [[r - 0.002, h - 0.032], [r + 0.018, h - 0.026], [r + 0.026, h - 0.008], [r + 0.018, h + 0.01], [r + 0.002, h + 0.014], [r - 0.012, h + 0.004], [r - 0.012, h - 0.02]], { seg: 40 });
    galv(0.5, 0.6, 0.6, 0.7); DT.lathe('metal', c, [0, 1, 0], [[r - 0.01, h - 0.01], [r - 0.012, h * 0.4]], { seg: 40, flip: true });
    DT.col(0.012, 0.016, 0.013, 1); DT.aux(0.03, 0, 0, -3);
    DT.lathe('metal', [c[0], c[1] + h - 0.12, c[2]], [0, 1, 0], [[r - 0.012, 0], [r * 0.6, 0], [0, 0]], { seg: 40 });
    DT.lod(1); galv(0.8, 0.5, 0.6);
    for (let k = 0; k < 9; k++) { const a = 2.2, y = c[1] + 0.05 + k * h * 0.105; DT.box('metal', [c[0] + Math.cos(a) * (r + 0.006), y, c[2] + Math.sin(a) * (r + 0.006)], [0.012, 0.018, 0.018], { yaw: -a }); }
    DT.box('metal', [c[0] + Math.cos(2.2) * (r + 0.002), c[1] + h / 2, c[2] + Math.sin(2.2) * (r + 0.002)], [0.008, h * 0.92, 0.07], { yaw: -2.2 });
  }
  /** Well head under the tower and the lead pipe to the tank, emptying at (x, y, 0). */
  function pump(x, y) {
    DT.lod(0); paint([0.075, 0.065, 0.055], 0.7, 0.75);
    DT.tube('metal', [0.05, -0.1, 0], [0.05, 0.95, 0], 0.055, { seg: 10, caps: [false, true] }); DT.tube('metal', [0.05, 0.02, 0], [0.05, 0.07, 0], 0.11, { seg: 10, caps: [false, true] });
    DT.lod(1); hose([[0.05, y + 0.03, 0], [0.3, y + 0.03, 0], [x - 0.15, y, 0], [x, y - 0.02, 0], [x + 0.03, y - 0.1, 0]], 0.021, 3, 8);
    DT.lod(0);
  }

  return { pickup, fuelStand, propane, discHarrow, lamp, stockTank, pump, drum, wheel };
}

// Mobile-Doppler radar computed from the real storm field (storm.windAt / storm.rainAt).
// A radial sweeps the polar grid (1 deg x ~50 m gates) and refreshes only the wedge it passes, so the cost is a
// few azimuths per frame. Gates are painted into two field images (velocity, reflectivity) through a pixel->gate
// lookup built once; the three display canvases (square view, laptop screen, HUD map) are composited at a few Hz.
import * as THREE from 'three';
import '@fontsource/overpass-mono/latin-500.css';
import '@fontsource/overpass-mono/latin-700.css';
import { ROAD } from '../core/config.js';
import { clamp } from '../core/math.js';

const TAU = Math.PI * 2, D2R = Math.PI / 180;
const NA = 360, NG = 64, RMAX = 3218.688, GATE = RMAX / NG, FS = 640, MPP = (2 * RMAX) / FS;
const MPH = 2.23694, MI = 1 / 1609.344, NYQ = 78, MAP_R = 2400;
const SWEEP = 120;                     // deg/s: one volume every 3 s
const MONO = '"Overpass Mono", ui-monospace, Menlo, Consolas, monospace', SANS = 'Overpass, "Helvetica Neue", Arial, sans-serif';

// ---------------------------------------------------------------- colour tables
const pack = (r, g, b, a = 255) => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
function ramp(stops, v) {
  let i = 1; while (i < stops.length - 1 && v > stops[i][0]) i++;
  const a = stops[i - 1], b = stops[i], t = clamp((v - a[0]) / (b[0] - a[0]));
  return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t, a[4] === undefined ? 255 : a[4] + (b[4] - a[4]) * t];
}
// storm-relative radial velocity, m/s. Negative = inbound (greens to cyan), positive = outbound (reds to pink).
const VSTOPS = [
  [-78, 214, 255, 255], [-62, 40, 232, 240], [-46, 66, 250, 170], [-32, 44, 232, 70], [-20, 24, 168, 50], [-9, 16, 98, 44], [-2.5, 28, 62, 42],
  [-1.2, 112, 114, 112], [1.2, 118, 112, 112], [2.5, 70, 28, 32], [9, 116, 26, 30], [20, 176, 28, 30], [32, 238, 56, 46], [46, 255, 106, 120], [62, 255, 70, 222], [78, 255, 206, 250],
];
const VLUT = new Uint32Array(NYQ * 4 + 1);
for (let i = 0; i < VLUT.length; i++) { const c = ramp(VSTOPS, i / 2 - NYQ); VLUT[i] = pack(c[0] | 0, c[1] | 0, c[2] | 0); }
const PURPLE = pack(176, 76, 255), PURPLE2 = pack(118, 40, 206);
const velCol = (v) => (v > NYQ || v < -NYQ ? (Math.abs(v) > NYQ + 24 ? PURPLE2 : PURPLE) : VLUT[Math.round((v + NYQ) * 2)]);
// reflectivity, dBZ: weak echo dim and translucent, then green, yellow, orange, red, magenta, debris white-violet
const RSTOPS = [
  [4, 36, 74, 96, 20], [12, 40, 110, 150, 70], [16, 40, 150, 170, 150], [20, 44, 190, 70, 255], [28, 22, 150, 34, 255], [34, 20, 118, 24, 255], [38, 238, 232, 40, 255], [44, 232, 176, 20, 255],
  [48, 252, 130, 18, 255], [53, 244, 30, 20, 255], [58, 190, 12, 16, 255], [63, 246, 20, 232, 255], [68, 168, 90, 214, 255], [74, 250, 232, 255, 255],
];
const RLUT = new Uint32Array(161);
for (let i = 0; i < RLUT.length; i++) { const c = ramp(RSTOPS, i / 2); RLUT[i] = pack(c[0] | 0, c[1] | 0, c[2] | 0, c[3] | 0); }
const reflCol = (d) => RLUT[Math.min(160, Math.round(d * 2))];

// ---------------------------------------------------------------- value noise (world-fixed echo texture)
function h2(ix, iz) { let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vn(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz, u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = h2(ix, iz), b = h2(ix + 1, iz), c = h2(ix, iz + 1), d = h2(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

const pad = (n) => String(n).padStart(2, '0');
const mmss = (s) => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };
const CARD = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

export async function create(ctx) {
  const { storm, truck, layout } = ctx;
  // Every canvas is CPU-backed (willReadFrequently): putImageData on a GPU canvas queued behind the 3D frame and stalled for 100s of ms.
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

  // ---- polar grid and pixel -> gate lookup (CSR by azimuth)
  const vel = new Float32Array(NA * NG).fill(NaN), dbz = new Float32Array(NA * NG).fill(-99);
  const cnt = new Uint32Array(NA + 1), pa = new Int16Array(FS * FS).fill(-1), pg = new Uint8Array(FS * FS);
  for (let j = 0; j < FS; j++) for (let i = 0; i < FS; i++) {
    const dx = (i + 0.5 - FS / 2) * MPP, dz = (j + 0.5 - FS / 2) * MPP, r = Math.hypot(dx, dz); if (r >= RMAX) continue;
    const a = Math.min(NA - 1, Math.floor(((Math.atan2(dx, -dz) / D2R) + 360) % 360)), k = j * FS + i; pa[k] = a; pg[k] = Math.min(NG - 1, Math.floor(r / GATE)); cnt[a + 1]++;
  }
  for (let a = 0; a < NA; a++) cnt[a + 1] += cnt[a];
  const total = cnt[NA], list = new Int32Array(total), lg = new Uint8Array(total), fill = cnt.slice(0, NA);
  const bb = new Int16Array(NA * 4); for (let a = 0; a < NA; a++) bb.set([FS, FS, 0, 0], a * 4);
  for (let k = 0; k < FS * FS; k++) {
    const a = pa[k]; if (a < 0) continue; const n = fill[a]++; list[n] = k; lg[n] = pg[k];
    const x = k % FS, y = (k / FS) | 0, o = a * 4; if (x < bb[o]) bb[o] = x; if (y < bb[o + 1]) bb[o + 1] = y; if (x > bb[o + 2]) bb[o + 2] = x; if (y > bb[o + 3]) bb[o + 3] = y;
  }
  const field = (name) => {
    const canvas = mk(FS, FS), g = canvas.getContext('2d', { willReadFrequently: true }), img = g.createImageData(FS, FS);
    return { canvas, g, img, px: new Uint32Array(img.data.buffer), name };
  };
  const FV = field('vel'), FR = field('refl');
  let dirty = null; // union of painted pixels since the last upload

  const cv = new Uint32Array(NG), cr = new Uint32Array(NG), W = new THREE.Vector3();
  let sweepF = 0, sweepIdx = 0, pass = 0, catchUp = NA;

  function scanAz(a) {
    const az = (a + 0.5) * D2R, sx = Math.sin(az), cz = -Math.cos(az), ox = truck.pos.x, oz = truck.pos.z;
    const svx = storm.vx * 0.7, svz = storm.vz * 0.7, Rd = storm.R * 1.15 + 25, yw = storm.y + 28, base = a * NG;
    for (let g = 0; g < NG; g++) {
      const r = (g + 0.5) * GATE, x = ox + sx * r, z = oz + cz * r, i = base + g, nz = h2(a * 977 + g * 31, pass * 7919 + 13);
      // echo: precipitation field with world-fixed texture, a weak clear-air return, a debris ball and lofted dust round the vortex
      const rain = storm.rainAt(x, z), tex = vn(x / 150, z / 150) * 0.62 + vn(x / 47, z / 47) * 0.38;
      let d = rain > 0.01 ? 7 + 55 * Math.pow(rain, 0.85) + (tex - 0.5) * 16 * Math.min(1, rain * 2.2) : 0;
      d = Math.max(d, 9 + 6 * tex - 4 * r / RMAX);
      const q = Math.hypot(x - storm.x, z - storm.z) / Rd;
      if (q < 3.2) {
        const dust = 24 + 12 * tex, ball = Math.exp(-q * q * 1.15);
        d = Math.max(d, dust * Math.exp(-q * q * 0.12));
        if (ball > 0.02) d = d + (66 + 7 * tex - d) * Math.min(1, ball * 1.25);
      }
      d += (nz - 0.5) * 3.2;
      const minD = 4 + 10 * (r / RMAX);
      if (d < minD || (d < 14 && nz > 0.55 + 0.4 * (1 - (d - minD) / 10))) { vel[i] = NaN; dbz[i] = -99; cv[g] = 0; cr[g] = 0; continue; }
      storm.windAt(x, yw, z, W);
      let v = (W.x - svx) * sx + (W.z - svz) * cz + (h2(a * 31 + g, pass * 131 + 7) - 0.5) * 2.4;
      if (r < 140) v *= r / 140; // ground-clutter filter near the dish
      vel[i] = v; dbz[i] = d; cv[g] = velCol(v); cr[g] = reflCol(d);
    }
    const o = a * 4, vp = FV.px, rp = FR.px;
    for (let k = cnt[a]; k < cnt[a + 1]; k++) { const p = list[k], g = lg[k]; vp[p] = cv[g]; rp[p] = cr[g]; }
    if (!dirty) dirty = [bb[o], bb[o + 1], bb[o + 2], bb[o + 3]];
    else { if (bb[o] < dirty[0]) dirty[0] = bb[o]; if (bb[o + 1] < dirty[1]) dirty[1] = bb[o + 1]; if (bb[o + 2] > dirty[2]) dirty[2] = bb[o + 2]; if (bb[o + 3] > dirty[3]) dirty[3] = bb[o + 3]; }
  }
  function flush() {
    if (!dirty) return; const [x0, y0, x1, y1] = dirty; dirty = null;
    FV.g.putImageData(FV.img, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1); FR.g.putImageData(FR.img, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  }
  function sweep(rdt) {
    const rate = catchUp > 0 ? 360 : SWEEP; sweepF += Math.min(rate * rdt, 9);
    const target = Math.floor(sweepF); let n = 0;
    while (sweepIdx < target && n < 10) { scanAz(sweepIdx % NA); sweepIdx++; n++; if (catchUp > 0) catchUp--; if (sweepIdx % NA === 0) pass++; }
    if (sweepIdx < target) sweepIdx = target;
    if (sweepF >= NA * 4) { sweepF -= NA * 4; sweepIdx -= NA * 4; }
  }
  const sweepAz = () => (sweepF % NA) * D2R;

  // ---- derived readouts (2 Hz)
  const info = { range: 0, bearing: 0, eta: 0, miss: 0, shear: 0, utc: '' };
  function refreshInfo() {
    const dx = storm.x - truck.pos.x, dz = storm.z - truck.pos.z, r = Math.hypot(dx, dz);
    info.range = r; info.bearing = ((Math.atan2(dx, -dz) / D2R) + 360) % 360;
    const ap = ctx.game?.approach?.(truck.pos.x, truck.pos.z); info.eta = ap ? ap.eta : 0; info.miss = ap ? ap.miss : 0;
    let sh = 0;
    if (r > 150 && r < RMAX - 2 * GATE) {
      const a0 = Math.floor(info.bearing), g0 = Math.floor(r / GATE);
      const span = Math.min(9, Math.max(2, Math.ceil(storm.Rc * 1.3 / (r * D2R)))), gs = Math.max(1, Math.ceil(storm.Rc / GATE));
      let mn = 1e9, mx = -1e9;
      for (let da = -span; da <= span; da++) for (let dg = -gs; dg <= gs; dg++) {
        const g = g0 + dg; if (g < 0 || g >= NG) continue; const v = vel[((a0 + da + NA) % NA) * NG + g];
        if (v === v) { if (v < mn) mn = v; if (v > mx) mx = v; }
      }
      sh = mx > mn ? mx - mn : 0;
    }
    info.shear = sh; const t = 25 * 3600 + 19 * 60 + 10 + (ctx.game?.t || 0); info.utc = `${pad(Math.floor(t / 3600) % 24)}:${pad(Math.floor(t / 60) % 60)}:${pad(Math.floor(t) % 60)}Z`;
  }

  // ---- shared vector overlay
  const V = { cx: 0, cy: 0, k: 1, c: 1, s: 0, ox: 0, oz: 0 };
  const X = (x, z) => V.cx + ((x - V.ox) * V.c + (z - V.oz) * V.s) * V.k;
  const Y = (x, z) => V.cy + (-(x - V.ox) * V.s + (z - V.oz) * V.c) * V.k;
  const L = ROAD.L, trackZ = layout.trackZ, trackR = layout.trackR;
  // the warning polygon is issued once, so it is fixed in the world
  const poly = [[-1700, -1], [900, -1], [3300, -1], [5800, -1]].map(([x]) => [x, trackZ(x) - 1750 - (x > 3000 ? 200 : 0)])
    .concat([[6000, 0], [3500, 0], [800, 0], [-1500, 0]].map(([x]) => [x, trackZ(x) + 1500 + (x < 1000 ? 380 : 0)]));
  const CONE_T = 300, CONE_N = 16;

  function overlay(g, cx, cy, Rp, Rview, rot, u, o) {
    V.cx = cx; V.cy = cy; V.k = Rp / Rview; V.c = Math.cos(rot); V.s = Math.sin(rot); V.ox = truck.pos.x; V.oz = truck.pos.z;
    const k = V.k, game = ctx.game;
    g.save(); g.beginPath(); g.arc(cx, cy, Rp, 0, TAU); g.clip();
    g.lineJoin = 'round'; g.lineCap = 'round';
    // rings
    g.strokeStyle = 'rgba(205,222,205,0.30)'; g.lineWidth = u;
    for (let i = 1; i <= 4; i++) { const r = L * 0.5 * i * k; if (r < Rp - 2) { g.beginPath(); g.arc(cx, cy, r, 0, TAU); g.stroke(); } }
    // roads
    g.strokeStyle = 'rgba(236,222,180,0.30)'; g.lineWidth = u * 1.1; g.beginPath();
    const R2 = Rview * 1.05;
    for (let i = Math.floor((V.ox - R2 - ROAD.NS0) / L); i <= Math.ceil((V.ox + R2 - ROAD.NS0) / L); i++) { const x = ROAD.NS0 + i * L; g.moveTo(X(x, V.oz - R2), Y(x, V.oz - R2)); g.lineTo(X(x, V.oz + R2), Y(x, V.oz + R2)); }
    for (let i = Math.floor((V.oz - R2 - ROAD.EW0) / L); i <= Math.ceil((V.oz + R2 - ROAD.EW0) / L); i++) { const z = ROAD.EW0 + i * L; g.moveTo(X(V.ox - R2, z), Y(V.ox - R2, z)); g.lineTo(X(V.ox + R2, z), Y(V.ox + R2, z)); }
    g.stroke();
    // tornado warning polygon
    g.beginPath(); for (let i = 0; i < poly.length; i++) { const p = poly[i]; if (i) g.lineTo(X(p[0], p[1]), Y(p[0], p[1])); else g.moveTo(X(p[0], p[1]), Y(p[0], p[1])); } g.closePath();
    g.strokeStyle = 'rgba(255,58,48,0.85)'; g.lineWidth = u * 2; g.stroke();
    // projected track with uncertainty cone and minute ticks
    const sx = storm.x, vx = Math.max(6, storm.vx);
    g.beginPath();
    for (let side = 0; side < 2; side++) for (let i = 0; i <= CONE_N; i++) {
      const t = side ? CONE_T * (1 - i / CONE_N) : CONE_T * i / CONE_N, x = sx + vx * t, z = trackZ(x), m = (trackZ(x + 12) - trackZ(x - 12)) / 24, n = Math.hypot(1, m);
      const w = (trackR(x) * 0.8 + 12 + 0.15 * vx * t) * (side ? -1 : 1), px = x + (-m / n) * w, pz = z + (1 / n) * w;
      if (i || side) g.lineTo(X(px, pz), Y(px, pz)); else g.moveTo(X(px, pz), Y(px, pz));
    }
    g.closePath(); g.fillStyle = 'rgba(255,184,64,0.13)'; g.fill(); g.strokeStyle = 'rgba(255,184,64,0.75)'; g.lineWidth = u * 1.2; g.stroke();
    g.beginPath(); for (let i = 0; i <= CONE_N; i++) { const x = sx + vx * CONE_T * i / CONE_N, z = trackZ(x); if (i) g.lineTo(X(x, z), Y(x, z)); else g.moveTo(X(x, z), Y(x, z)); }
    g.setLineDash([u * 5, u * 4]); g.strokeStyle = 'rgba(255,196,92,0.95)'; g.lineWidth = u * 1.4; g.stroke(); g.setLineDash([]);
    g.fillStyle = 'rgba(255,200,100,0.98)'; g.font = `700 ${(o.fs * 0.78) | 0}px ${MONO}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let mnt = 1; mnt * 60 <= CONE_T; mnt++) {
      const x = sx + vx * mnt * 60, z = trackZ(x), m = (trackZ(x + 12) - trackZ(x - 12)) / 24, n = Math.hypot(1, m), px = X(x, z), py = Y(x, z);
      const nx = (X(x - m / n, z + 1 / n) - px), ny = (Y(x - m / n, z + 1 / n) - py), nl = Math.hypot(nx, ny) || 1;
      g.beginPath(); g.moveTo(px - nx / nl * 6 * u, py - ny / nl * 6 * u); g.lineTo(px + nx / nl * 6 * u, py + ny / nl * 6 * u); g.lineWidth = u * 2; g.strokeStyle = 'rgba(255,200,100,0.98)'; g.stroke();
      if (o.fs > 0) { g.strokeStyle = 'rgba(0,0,0,0.8)'; g.lineWidth = 3 * u; g.strokeText(String(mnt), px + nx / nl * 13 * u, py + ny / nl * 13 * u); g.fillText(String(mnt), px + nx / nl * 13 * u, py + ny / nl * 13 * u); }
    }
    // deployed probes
    const probes = game?.probes;
    if (probes) for (const p of probes) {
      const px = X(p.x, p.z), py = Y(p.x, p.z), s = 5.5 * u; g.beginPath(); g.moveTo(px, py - s); g.lineTo(px + s, py); g.lineTo(px, py + s); g.lineTo(px - s, py); g.closePath();
      g.fillStyle = p.state === 'live' ? 'rgba(255,196,80,1)' : 'rgba(10,14,14,0.85)'; g.fill(); g.strokeStyle = 'rgba(255,200,100,1)'; g.lineWidth = u * 1.6; g.stroke();
    }
    // vortex: inverted red triangle (clamped to the rim when it is off the display)
    let vx2 = X(storm.x, storm.z), vy2 = Y(storm.x, storm.z); const vd = Math.hypot(vx2 - cx, vy2 - cy), edge = vd > Rp - 8 * u;
    if (edge) { const f = (Rp - 8 * u) / vd; vx2 = cx + (vx2 - cx) * f; vy2 = cy + (vy2 - cy) * f; }
    const ts = (edge ? 6.5 : 8.5) * u;
    g.beginPath(); g.moveTo(vx2 - ts, vy2 - ts * 0.9); g.lineTo(vx2 + ts, vy2 - ts * 0.9); g.lineTo(vx2, vy2 + ts * 1.1); g.closePath();
    g.fillStyle = '#ff2b22'; g.fill(); g.strokeStyle = 'rgba(255,255,255,0.92)'; g.lineWidth = u * 1.4; g.stroke();
    // radar truck, heading arrow
    g.save(); g.translate(cx, cy); g.rotate(truck.yaw - rot); const ts2 = 7.5 * u;
    g.beginPath(); g.moveTo(0, -ts2 * 1.25); g.lineTo(ts2 * 0.85, ts2); g.lineTo(0, ts2 * 0.45); g.lineTo(-ts2 * 0.85, ts2); g.closePath();
    g.fillStyle = '#fff4dc'; g.fill(); g.strokeStyle = 'rgba(10,12,12,0.9)'; g.lineWidth = u * 1.2; g.stroke(); g.restore();
    // sweeping radial with a short afterglow
    if (o.sweep) {
      const a0 = sweepAz();
      for (let i = 0; i < 4; i++) {
        const a = a0 - i * 3.5 * D2R, ex = X(V.ox + Math.sin(a) * Rview, V.oz - Math.cos(a) * Rview), ey = Y(V.ox + Math.sin(a) * Rview, V.oz - Math.cos(a) * Rview);
        g.beginPath(); g.moveTo(cx, cy); g.lineTo(ex, ey); g.strokeStyle = `rgba(170,255,185,${0.62 - i * 0.16})`; g.lineWidth = u * (i ? 1 : 1.6); g.stroke();
      }
    }
    g.restore();
    // rim, range labels, north tick
    g.beginPath(); g.arc(cx, cy, Rp, 0, TAU); g.strokeStyle = 'rgba(205,222,205,0.5)'; g.lineWidth = u * 1.4; g.stroke();
    if (o.labels) {
      g.font = `500 ${o.fs}px ${MONO}`; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = 'rgba(214,228,214,0.85)';
      g.strokeStyle = 'rgba(0,0,0,0.75)'; g.lineWidth = 3.2 * u;
      for (let i = 1; i <= 4; i++) { const r = L * 0.5 * i * k; if (r < Rp - 6) { const s = i === 4 ? '2 mi' : `${i * 0.5}`.replace(/^0\./, '.'), lx = cx + r * 0.5 + 3 * u, ly = cy + r * 0.866; g.strokeText(s, lx, ly); g.fillText(s, lx, ly); } }
    }
    const nx = cx - V.s * Rp, ny = cy - V.c * Rp, ux = -V.s, uy = -V.c;
    g.beginPath(); g.moveTo(nx, ny); g.lineTo(nx - ux * 15 * u, ny - uy * 15 * u); g.strokeStyle = '#ffb23d'; g.lineWidth = u * 3; g.lineCap = 'butt'; g.stroke();
    g.font = `700 ${(o.fs * 1.1) | 0}px ${SANS}`; g.fillStyle = '#ffb23d'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.strokeStyle = 'rgba(0,0,0,0.8)'; g.lineWidth = 3.4 * u; g.strokeText('N', nx - ux * 27 * u, ny - uy * 27 * u); g.fillText('N', nx - ux * 27 * u, ny - uy * 27 * u);
  }

  const text = (g, s, x, y, size, color, align = 'left', weight = 500, fam = MONO) => { g.font = `${weight} ${size}px ${fam}`; g.fillStyle = color; g.textAlign = align; g.textBaseline = 'alphabetic'; g.fillText(s, x, y); };

  // ---- 512 square velocity view
  const canvas = mk(512, 512), cg = canvas.getContext('2d', { willReadFrequently: true });
  function drawView() {
    flush(); cg.fillStyle = '#05080a'; cg.fillRect(0, 0, 512, 512);
    cg.imageSmoothingEnabled = true; cg.drawImage(FV.canvas, 0, 0, 512, 512);
    overlay(cg, 256, 256, 252, RMAX, 0, 0.9, { sweep: true, labels: true, fs: 14 });
    text(cg, 'SRV 0.5\u00B0', 10, 22, 17, 'rgba(230,238,228,0.9)', 'left', 700);
  }

  // ---- 1024x640 laptop screen
  const laptopCanvas = mk(1024, 640), lg2 = laptopCanvas.getContext('2d', { willReadFrequently: true });
  const legend = (() => { const c = mk(1, 256), g = c.getContext('2d', { willReadFrequently: true }), im = g.createImageData(1, 256); const p = new Uint32Array(im.data.buffer); for (let i = 0; i < 256; i++) p[i] = velCol(NYQ - (i / 255) * 2 * NYQ); g.putImageData(im, 0, 0); return c; })();
  function drawLaptop() {
    flush(); const g = lg2, game = ctx.game, t = ctx.time?.now || 0;
    g.fillStyle = '#0d1112'; g.fillRect(0, 0, 1024, 640);
    g.fillStyle = '#1c2325'; g.fillRect(0, 0, 1024, 30); text(g, 'MDR  Mobile Doppler Radar', 12, 22, 20, '#a3adaf', 'left', 500, SANS);
    text(g, '1\u00B0 \u00D7 50 m gates', 1012, 22, 20, '#7d888a', 'right', 500, SANS);
    // velocity pane
    g.fillStyle = '#05080a'; g.fillRect(6, 36, 600, 598);
    g.imageSmoothingEnabled = true; g.drawImage(FV.canvas, 306 - 296, 335 - 296, 592, 592);
    overlay(g, 306, 335, 296, RMAX, 0, 1.15, { sweep: true, labels: true, fs: 20 });
    text(g, 'SRV', 16, 64, 28, '#f1f4ec', 'left', 700); text(g, '0.5\u00B0  storm-relative', 84, 64, 20, '#aab4b0', 'left', 500, SANS);
    // reflectivity inset
    g.fillStyle = '#05080a'; g.fillRect(616, 36, 262, 262);
    g.drawImage(FR.canvas, 616 + 131 - 125, 36 + 131 - 125, 250, 250);
    overlay(g, 747, 167, 125, RMAX, 0, 0.8, { sweep: false, labels: false, fs: 0 });
    text(g, 'REF', 624, 62, 24, '#f1f4ec', 'left', 700);
    // velocity colour table, outbound at the top
    g.imageSmoothingEnabled = false; g.drawImage(legend, 0, 0, 1, 256, 892, 40, 22, 254); g.imageSmoothingEnabled = true;
    g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1; g.strokeRect(892.5, 40.5, 21, 253);
    for (let i = 0; i < 7; i++) { const v = 150 - i * 50, y = 40 + 254 * ((NYQ * MPH - v) / (2 * NYQ * MPH)); g.fillStyle = 'rgba(255,255,255,0.7)'; g.fillRect(914, y, 5, 1.5); text(g, String(Math.abs(v)), 922, y + 6, 18, '#aab4b0', 'left', 500); }
    text(g, 'OUT', 892, 316, 16, '#ff8a9a', 'left', 700); text(g, 'IN', 1012, 316, 16, '#74f0c0', 'right', 700); text(g, 'mph', 952, 316, 16, '#8a9694', 'center', 500);
    // data column
    const rows = [
      ['RNG', fmtDist(info.range), '#e8efe6'],
      ['BRG', `${CARD[Math.round(info.bearing / 22.5) % 16]} ${pad(Math.round(info.bearing) % 360).padStart(3, '0')}\u00B0`, '#e8efe6'],
      ['ETA', info.eta < 0 ? 'PASSED' : info.miss < storm.R * 0.6 && info.eta < 9 ? 'ON TOP' : mmss(info.eta), info.eta >= 0 && info.eta < 30 ? '#ffb23d' : '#e8efe6'],
      ['G2G', info.shear > 0 ? `${Math.round(info.shear * MPH)} mph` : '--', info.shear * MPH > 150 ? '#ff6a58' : '#e8efe6'],
      ['UTC', info.utc, '#e8efe6'],
    ];
    for (let i = 0; i < rows.length; i++) {
      const y = 340 + i * 44; g.fillStyle = 'rgba(255,255,255,0.1)'; g.fillRect(616, y - 34, 402, 1);
      text(g, rows[i][0], 622, y, 22, '#8c9896', 'left', 500, SANS); text(g, rows[i][1], 1012, y, 34, rows[i][2], 'right', 700);
    }
    g.fillStyle = 'rgba(255,255,255,0.1)'; g.fillRect(616, 526, 402, 1);
    text(g, 'VCP 12   EL 0.5\u00B0   AZ ' + pad(Math.floor(sweepAz() / D2R)).padStart(3, '0'), 622, 554, 20, '#8c9896', 'left', 500);
    // warning band
    const done = game?.state === 'done', flash = ((t * 1.6) | 0) % 2 === 0;
    g.fillStyle = done ? '#2a3234' : flash ? '#b81414' : '#8e0e0e'; g.fillRect(616, 572, 402, 62);
    text(g, done ? 'TORNADO ROPING OUT' : 'TORNADO WARNING', 817, 604, 33, '#fff6ee', 'center', 700, SANS);
    text(g, done ? 'warning continues' : 'radar indicated rotation', 817, 626, 19, 'rgba(255,240,230,0.82)', 'center', 500, SANS);
  }

  // ---- compact HUD map, heading up, reflectivity underlay
  const mapCanvas = mk(440, 440), mg = mapCanvas.getContext('2d', { willReadFrequently: true });
  function drawMap() {
    flush(); const g = mg; g.clearRect(0, 0, 440, 440);
    g.beginPath(); g.arc(220, 220, 212, 0, TAU); g.fillStyle = 'rgba(5,9,10,0.5)'; g.fill();
    g.save(); g.beginPath(); g.arc(220, 220, 212, 0, TAU); g.clip(); g.translate(220, 220); g.rotate(-truck.yaw); g.imageSmoothingEnabled = true; g.globalAlpha = 0.88;
    const s = (RMAX / MAP_R) * 212; g.drawImage(FR.canvas, -s, -s, 2 * s, 2 * s); g.restore(); g.globalAlpha = 1;
    overlay(g, 220, 220, 212, MAP_R, truck.yaw, 1.15, { sweep: false, labels: false, fs: 15 });
  }

  const texOf = (c) => { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = Math.min(8, ctx.renderer?.capabilities?.getMaxAnisotropy?.() || 1); t.magFilter = THREE.LinearFilter; return t; };
  const texture = texOf(canvas), laptopTexture = texOf(laptopCanvas);
  const jobs = [
    { draw: drawMap, every: 1 / 14, t: 0, tex: null }, { draw: drawLaptop, every: 1 / 9, t: 0.03, tex: laptopTexture }, { draw: drawView, every: 1 / 5, t: 0.06, tex: texture },
  ];
  const stats = { avg: 0, max: 0 }; let infoT = 0, clock = 0;

  const radar = {
    canvas, texture, laptopCanvas, laptopTexture, mapCanvas, info, stats,
    /** Scan the whole polar grid at once and redraw every display (used at load and by test tools). */
    prime() { for (let a = 0; a < NA; a++) scanAz(a); catchUp = 0; refreshInfo(); for (const j of jobs) { j.draw(); if (j.tex) j.tex.needsUpdate = true; } },
    /** Blank the scope (a ghost of the old storm position is worse than an empty one) and re-sweep fast. */
    reset() { FV.px.fill(0); FR.px.fill(0); vel.fill(NaN); dbz.fill(-99); dirty = [0, 0, FS - 1, FS - 1]; catchUp = NA; sweepF = sweepIdx = 0; infoT = 1; },
    update(dt, rdt) {
      const t0 = performance.now(); clock += rdt;
      sweep(rdt); infoT += rdt; if (infoT > 0.5) { infoT = 0; refreshInfo(); }
      let best = null, late = 0;
      for (const j of jobs) { const l = (clock - j.t) / j.every; if (l >= 1 && l > late) { late = l; best = j; } }
      if (best) { best.t = clock; best.draw(); if (best.tex) best.tex.needsUpdate = true; }
      const ms = performance.now() - t0; stats.avg += (ms - stats.avg) * 0.02; if (ms > stats.max) stats.max = ms;
    },
  };
  radar.prime();
  if (document.fonts?.load) Promise.all([document.fonts.load('700 20px "Overpass Mono"'), document.fonts.load('500 20px "Overpass Mono"')]).catch(() => {});
  return radar;
}

function fmtDist(m) { const mi = m * MI; return mi < 0.2 ? `${Math.round(m * 3.28084 / 10) * 10} ft` : mi < 10 ? `${mi.toFixed(2)} mi` : `${Math.round(mi)} mi`; }

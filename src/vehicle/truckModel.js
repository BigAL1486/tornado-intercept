// Hero vehicle: a weathered white heavy-duty crew-cab chase pickup with bolt-on steel armour, entirely procedural.
// Body space: origin on the ground between the axles, forward -z, right +x (see CONTRACT.md).
import * as THREE from 'three';
import { Geo, spline, fillet, V, mat, makeMaterials, makeDirtUniforms, DIRT_VERT_PARS, DIRT_FRAG_PARS, DIRT_FRAG_ROUGH, DIRT_FRAG_METAL, DIRT_FRAG_NORMAL, TRIM, TRIM_PAL } from './truckTextures.js';
import { patchStandard } from '../shaders/common.js';
import { createContactShadow } from './contactShadow.js';
import { clamp, damp, lerp, smoothstep, makeRng, TAU } from '../core/math.js';

const WR = 0.445, WX = 0.87, WZ = 1.975;
const AR = { a: 0.62, b: 0.585, y: 0.42, n: 3.3 };   // squared wheel-arch opening (superellipse); the dirt shader uses the same numbers
const MX = new THREE.Matrix4().makeScale(-1, 1, 1), SIDES = [null, MX], I4 = new THREE.Matrix4();
const X = (M, L) => (M ? M.clone().multiply(L) : L);
const sm = smoothstep, fr = (x) => x - Math.floor(x);
const range = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);
const uniq = (l) => { l.sort((a, b) => a - b); const o = []; for (const v of l) if (!o.length || v - o[o.length - 1] > 1e-5) o.push(v); return o; };
const edgeList = (a, b, step) => { const l = [a, b]; for (const e of [0.002, 0.005, 0.01, 0.018, 0.03]) l.push(a + e, b - e); for (let v = a + step; v < b; v += step) l.push(v); return uniq(l); };
/** Panel edge roll: how far a skin edge curls inward at distance e from the end. */
const roll = (e, r) => (e >= r ? 0 : r - Math.sqrt(Math.max(r * r - (r - e) * (r - e), 0)));
const grime = (e) => clamp(1 - e / 0.016);

/** Geometry buckets: one draw call per material and layer. Trim and lamp parts tag their vertices with a palette id. */
class Kit {
  constructor() { this.m = new Map(); }
  geo(m, layer = 'body') { const k = `${m}|${layer}`; let v = this.m.get(k); if (!v) { v = new Geo(); v.mat = m; v.layer = layer; this.m.set(k, v); } return v; }
  tagged(m, id, layer) {
    const t = this.geo(m, layer);
    return new Proxy(t, { get: (o, k) => (typeof o[k] !== 'function' ? o[k] : (...a) => { const n0 = o.n; o[k](...a); for (let i = n0; i < o.n; i++) o.aux[i] = id; }) });
  }
  trim(name, layer) { return this.tagged('trim', TRIM[name], layer); }
  lamp(id, layer) { return this.tagged('lamp', id, layer); }
}
const LAMP = { tail: 0, amber: 1, reverse: 2, head: 3, reflex: 4, drl: 5, plate: 6, stop: 7, marker: 8 };

// ---- body side: one section shared by fenders, doors and bed so the shoulder line runs the length of the truck
function sideD(y, lift = 0, chamfer = 0.052) {
  const ys = y - lift * sm(0.95, 1.15, y);
  let d = -chamfer * Math.pow(clamp((ys - 1.205) / 0.095), 1.5);       // shoulder leans in to the belt
  d += 0.005 * Math.exp(-(((ys - 1.2) / 0.022) ** 2));                   // crisp shoulder crease
  d -= 0.011 * sm(0.87, 0.81, y);                                        // lower body steps in below the character line
  d -= 0.05 * Math.pow(clamp((0.66 - y) / 0.17), 1.6);                   // rocker tuck
  return d;
}
const YL = [0, 0.012, 0.05, 0.11, 0.18, 0.27, 0.36, 0.42, 0.47, 0.52, 0.60, 0.72, 0.86, 1], YU = [1.17, 1.19, 1.2, 1.21, 1.225, 1.245, 1.27, 1.29, 1.30];
const archTop = (z, zc) => { const u = Math.abs(z - zc) / AR.a; return u < 1 ? AR.y + AR.b * Math.pow(1 - Math.pow(u, AR.n), 1 / AR.n) : 0; };
const archPt = (th, zc, grow = 0) => { const c = Math.cos(th), s = Math.sin(th), e = 2 / AR.n; return [zc + (AR.a + grow) * Math.sign(c) * Math.pow(Math.abs(c), e), AR.y + (AR.b + grow) * Math.pow(Math.max(s, 0), e)]; };
const archZs = (zc, z0, z1) => { const l = []; for (let i = -22; i <= 22; i++) { const z = zc + AR.a * Math.sin((i / 22) * Math.PI / 2); if (z > z0 && z < z1) l.push(z); } return l; };

/** A flat-sided body panel between z0 and z1 with rolled shut-line edges; `curl` continues the skin inward over the top. */
function sidePanel(G, { z0, z1, zc = null, yBot, lift = 0, curl, M }) {
  const nL = YL.length, nU = YU.length, n = nL + nU + curl.length, yTop = 1.30 + lift;
  const zs = edgeList(z0, z1, 0.10).concat(zc === null ? [] : archZs(zc, z0, z1));
  const yb = (z) => Math.max(typeof yBot === 'function' ? yBot(z) : yBot, zc === null ? 0 : archTop(z, zc));
  G.patch(uniq(zs), range(0, n - 1, n - 1), (z, j, out) => {
    let x, y;
    if (j < nL) { const b = yb(z); y = lerp(b, 1.14, YL[j]); x = 1 + sideD(y, lift) - roll(y - b, 0.008); }
    else if (j < nL + nU) { y = YU[j - nL] + lift; x = 1 + sideD(y, lift); }
    else { const c = curl[j - nL - nU]; y = yTop + c[1]; x = 1 + sideD(yTop, lift) + c[0]; }
    out.set(x - roll(Math.min(z - z0, z1 - z), 0.010), y, z);
  }, { M, flip: true, aux: (z, j) => Math.max(grime(Math.min(z - z0, z1 - z)), j === 0 ? 1 : 0) });
}

// ---- nose: plan outline of the front clip (right half), and the hood cut line inset from it
const NOSE = spline([[1.0, -1.008], [1.0, -1.5], [1.0, -2.0], [1.0, -2.5], [1.0, -2.70], [0.985, -2.82], [0.94, -2.905], [0.86, -2.948], [0.70, -2.962], [0.40, -2.968], [0, -2.97]].map(([x, z]) => V(x, z, 0)));
const noseTab = range(0, 1, 800).map((w) => NOSE(w));
function wAtZ(z) { let lo = 0, hi = 800; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (noseTab[m].y > z) lo = m; else hi = m; } const a = noseTab[lo].y, b = noseTab[hi].y; return (lo + (a - z) / Math.max(a - b, 1e-9)) / 800; }
function nosePath(w) {
  const p = NOSE(w), a = NOSE(Math.max(w - 0.003, 0)), b = NOSE(Math.min(w + 0.003, 1)); let tx = b.x - a.x, tz = b.y - a.y; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
  return { x: p.x, z: p.y, nx: -tz, nz: tx };
}
const frontness = (z) => sm(-2.74, -2.93, z);
const noseDrop = (z) => 0.005 + 0.022 * Math.pow(clamp((-1.0 - z) / 1.93), 1.2);      // fender top falls from the cowl to the nose
const noseChamfer = (z) => lerp(0.052, 0.03, frontness(z)), fenderTopW = (z) => 0.092 - noseChamfer(z);   // constant total inset keeps the hood cut line convex
const HP = range(0, 1, 260).map((w) => { const p = nosePath(w), d = noseChamfer(p.z) + fenderTopW(p.z) + 0.014; return V(p.x - p.nx * d, p.z - p.nz * d, 0); });
const HOOD_X = HP[0].x, HOOD_Z0 = -1.062;
function hoodFrontZ(ax) { if (ax >= HOOD_X - 1e-4) return -2.5; for (let i = 0; i < HP.length - 1; i++) if (HP[i].x >= ax && HP[i + 1].x < ax) { const f = (HP[i].x - ax) / (HP[i].x - HP[i + 1].x); return lerp(HP[i].y, HP[i + 1].y, f); } return HP[HP.length - 1].y; }
function hoodEdgeDist(ax, z) {
  let d = 1e9;
  for (let i = 0; i < HP.length - 1; i++) {
    const ax0 = HP[i].x, az0 = HP[i].y, bx = HP[i + 1].x - ax0, bz = HP[i + 1].y - az0, l2 = bx * bx + bz * bz || 1e-9;
    const t = clamp(((ax - ax0) * bx + (z - az0) * bz) / l2), dx = ax - ax0 - bx * t, dz = z - az0 - bz * t; d = Math.min(d, Math.hypot(dx, dz));
  }
  return d;
}
function hoodY(x, z) {
  const ax = Math.abs(x), t = clamp((-1.0 - z) / 1.93), e = hoodEdgeDist(ax, z), rise = sm(0, 0.13, e);
  let y = 1.30 - noseDrop(z) + 0.008;                                                  // sits a few millimetres proud of the fender tops
  y += rise * 0.014 * (1 - (ax / 0.9) ** 2);                                           // crown
  y += rise * 0.030 * (1 - sm(0.27, 0.37, ax)) * (1 - 0.5 * sm(0.75, 1, t));           // raised power dome, bluff to the front
  y += rise * 0.006 * Math.exp(-(((ax - 0.62) / 0.035) ** 2)) * (1 - sm(0.75, 0.95, t));
  return y - roll(Math.min(e, z < HOOD_Z0 ? HOOD_Z0 - z : 0), 0.012);
}

// ---- greenhouse: a ring loft along the roofline profile (windscreen, roof, back wall)
const PROF = spline([[-1.00, 1.30], [-0.918, 1.37], [-0.80, 1.471], [-0.62, 1.624], [-0.44, 1.778], [-0.335, 1.868], [-0.25, 1.925], [-0.13, 1.962], [0.1, 1.978], [0.6, 1.982], [0.98, 1.972], [1.11, 1.948], [1.18, 1.895], [1.205, 1.81], [1.21, 1.6], [1.212, 1.43], [1.212, 1.30]].map(([z, y]) => V(z, y, 0)));
const BELT = 1.30, HWB = 0.948;
function station(s) {
  const p = PROF(s), a = PROF(Math.max(s - 0.004, 0)), b = PROF(Math.min(s + 0.004, 1)); let tz = b.x - a.x, ty = b.y - a.y; const l = Math.hypot(tz, ty) || 1; tz /= l; ty /= l;
  const y = p.y, z = p.x, w = lerp(HWB, 0.865, clamp((y - BELT) / 0.62)), cr = clamp((y - BELT) * 0.6, 0.008, 0.06);
  const crown = z < 0.2 ? lerp(0.07, 0.035, sm(1.85, 1.97, y)) : lerp(0.015, 0.035, sm(1.85, 1.97, y));   // screen bulges, roof is flatter
  return { z, y, Nz: -ty, Ny: tz, w, cr, crown, yE: Math.max(BELT + 0.004, y - cr), xE: w + 0.012 };
}
const topPoint = (x, st, lift = 0) => { const off = st.crown * (1 - (x / st.w) ** 2) + lift; return V(x, st.y + st.Ny * off, st.z + st.Nz * off); };
const wallPoint = (st, y, lift = 0) => V(lerp(HWB, st.xE, clamp((y - BELT) / Math.max(st.yE - BELT, 1e-4))) + lift, y, st.z);
function ringPoints(s) {
  const st = station(s), R = [], Nt = 8;
  for (let k = 0; k <= Nt; k++) R.push(topPoint(((st.w - st.cr) * k) / Nt, st));
  const T = R[R.length - 1], C = V(st.w, st.y, st.z), E = V(st.xE, st.yE, st.z);
  for (let k = 1; k <= 4; k++) { const t = k / 4, u = 1 - t; R.push(V(u * u * T.x + 2 * u * t * C.x + t * t * E.x, u * u * T.y + 2 * u * t * C.y + t * t * E.y, u * u * T.z + 2 * u * t * C.z + t * t * E.z)); }
  for (let k = 1; k <= 4; k++) R.push(wallPoint(st, lerp(st.yE, BELT, k / 4)));
  const ring = [];
  for (let i = R.length - 1; i >= 1; i--) ring.push(V(-R[i].x, R[i].y, R[i].z));
  return ring.concat(R);
}
const PS = range(0, 1, 400).map((s) => ({ s, ...station(s) }));
const sWhere = (f) => PS.find(f)?.s ?? 0, sLast = (f) => { let r = 0; for (const p of PS) if (f(p)) r = p.s; return r; };

// =====================================================================================================================
function buildBody(K) {
  const paint = K.geo('paint'), black = K.trim('black'), zinc = K.trim('zinc'), chassis = K.trim('chassis'), plastic = K.trim('plastic'), rubber = K.trim('rubber'), liner = K.trim('liner'), armour = K.trim('armour');

  // ---- front clip: fenders wrapping into the bluff nose (one skin per side). Round the corner the skin shrinks to
  // the header lip above the grille; the lamp units and grille fill the opening below it.
  {
    const nL = YL.length, nU = YU.length, n = nL + nU + 5, wJump = wAtZ(-2.80), bF = 1.185;
    const ws = uniq(range(-1.02, -2.96, 26).map(wAtZ).concat(archZs(-WZ, -2.7, -1.02).map(wAtZ), range(wJump, 1, 30), [0.0006, 0.0016, 0.003, 0.006, 0.01, wJump - 0.004, wJump + 0.004], [0, 1]));
    for (const M of SIDES) {
      let cw = NaN, p, fb, drop, yTop, I;
      paint.patch(ws, range(0, n - 1, n - 1), (w, j, out) => {
        if (w !== cw) { cw = w; p = nosePath(w); fb = sm(wJump - 0.004, wJump + 0.004, w); drop = noseDrop(p.z); yTop = 1.30 - drop; I = fenderTopW(p.z); }
        const ch = noseChamfer(p.z); let y, d;
        if (j < nL + nU) {
          const ys = j < nL ? lerp(0.5, 1.14, YL[j]) : YU[j - nL];
          const b = Math.max(0.50, archTop(p.z, -WZ)), yA = j < nL ? lerp(b, 1.14 - drop, YL[j]) : YU[j - nL] - drop, dA = sideD(yA, -drop, ch) - (j < nL ? roll(yA - b, 0.008) : 0);
          const yB = bF + ((ys - 0.5) / 0.8) * (yTop - bF), dB = sideD(ys, 0, ch);
          y = lerp(yA, yB, fb); d = lerp(dA, dB, fb);
        } else {
          const c = [[-0.008, 0.004], [-I * 0.55, 0.007], [-I, 0.008], [-I - 0.005, 0.004], [-I - 0.007, -0.014]][j - nL - nU];
          y = yTop + c[1]; d = sideD(1.30, 0, ch) + c[0];
        }
        d -= roll(Math.abs(p.z + 1.008), 0.010);
        out.set(p.x + p.nx * d, y, p.z + p.nz * d);
      }, { M, aux: (w, j) => Math.max(grime(Math.abs(nosePath(w).z + 1.008)), j === 0 || j >= n - 2 ? 1 : 0) });
    }
  }

  // ---- hood: full-width clamshell with a raised dome
  {
    const half = [0, 0.1, 0.2, 0.26, 0.29, 0.32, 0.35, 0.38, 0.42, 0.5, 0.56, 0.6, 0.64, 0.7, 0.76, 0.81, 0.845, 0.868, 0.882, 0.890, 0.894].map((v) => (v / 0.894) * HOOD_X);
    const us = half.slice(1).reverse().map((x) => -x).concat(half);
    const vs = [0, 0.004, 0.009, 0.02].concat(range(0.05, 0.9, 22), [0.93, 0.955, 0.972, 0.984, 0.992, 0.997, 1]);
    paint.patch(us, vs, (x, v, out) => { const z = lerp(HOOD_Z0, hoodFrontZ(Math.abs(x)), v); out.set(x, hoodY(x, z), z); },
      { aux: (x, v) => { const z = lerp(HOOD_Z0, hoodFrontZ(Math.abs(x)), v); return grime(Math.min(hoodEdgeDist(Math.abs(x), z), z - HOOD_Z0 < 0 ? HOOD_Z0 - z : 0)); } });
    chassis.box(1.72, 0.05, 1.86, 0.0, mat(0, 1.215, -1.98), 0); chassis.box(1.16, 0.62, 1.7, 0.0, mat(0, 0.88, -1.95), 0);   // darkness under the shut lines, engine bay
    plastic.box(1.74, 0.03, 0.075, 0.008, mat(0, 1.302, -1.028), 1);             // cowl grille under the glass
    for (const M of SIDES) for (let i = 0; i < 4; i++) plastic.box(0.2, 0.006, 0.016, 0.002, X(M, mat(0.50, 1.343 - i * 0.0006, -1.50 - i * 0.045, 0.02, 0.0, 0)), 0);   // hood louvres
  }

  // ---- doors: two per side, sill curling in under the glass
  const doorCurl = [[-0.008, 0.009], [-0.02, 0.014], [-0.034, 0.011]];
  for (const [z0, z1] of [[-0.992, 0.092], [0.108, 1.192]]) for (const M of SIDES) sidePanel(paint, { z0, z1, yBot: 0.50, curl: doorCurl, M });
  for (const M of SIDES) {
    K.trim('chassis', 'cab').box(0.04, 0.74, 2.2, 0.0, X(M, mat(0.912, 0.88, 0.10)), 0);   // darkness behind the shut lines; in the cab layer because it would stand inside the cockpit's door cards
    paint.box(0.05, 0.075, 2.18, 0.012, X(M, mat(0.925, 0.485, 0.10)), 1);        // sill under the doors
    rubber.box(0.018, 0.016, 2.16, 0.005, X(M, mat(0.945, 1.322, 0.10)), 1);      // belt weatherstrip
  }
  paint.box(1.86, 0.78, 0.03, 0.01, mat(0, 0.91, 1.20), 1);                       // cab back wall below the glass

  // ---- bed sides, rail caps, inner walls
  {
    const z0 = 1.25, z1 = 2.985;
    for (const M of SIDES) {
      sidePanel(paint, { z0, z1, zc: WZ, yBot: (z) => (z < WZ ? 0.50 : 0.56), lift: 0.04, curl: [[-0.006, 0.006], [-0.02, 0.008], [-0.034, 0.003]], M });
      plastic.box(0.105, 0.024, 1.73, 0.008, X(M, mat(0.902, 1.345, 2.118)), 1);
      liner.patch([z0 + 0.02, z1 - 0.03], [0.86, 1.34], (z, y, out) => out.set(0.853, y, z), { M });
      liner.box(0.40, 0.27, 0.86, 0.05, X(M, mat(0.69, 0.985, WZ)), 1);            // wheel house
      paint.box(0.10, 0.80, 0.03, 0.01, X(M, mat(0.90, 0.94, 1.262)), 1);         // front end of the double wall
    }
    // ribbed floor and headboard under spray-in liner
    const xs = [], rib = 0.12; for (let x = -0.852; x <= 0.8521; x += rib / 4) xs.push(x);
    liner.patch(xs, [1.27, 2.955], (x, z, out) => { const b = Math.sin(Math.PI * fr(x / rib + 0.5)); out.set(x, 0.862 + 0.009 * Math.pow(Math.max(b, 0), 0.6), z); }, { flip: true });
    liner.box(1.72, 0.50, 0.05, 0.015, mat(0, 1.10, 1.285), 1);
    chassis.box(1.76, 0.12, 1.74, 0.0, mat(0, 0.79, 2.11), 0);
  }

  // ---- tailgate: deep stamped recess, spoiler lip, cap, handle with camera
  {
    const hw = 0.858, y0 = 0.70, y1 = 1.335, zT = 3.0, xs = [], ys = [];
    const sdRR = (x, y, cx, cy, hx, hy, r) => { const qx = Math.abs(x - cx) - hx + r, qy = Math.abs(y - cy) - hy + r; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r; };
    for (const e of [0, 0.002, 0.005, 0.01, 0.018, 0.03]) { xs.push(-hw + e, hw - e); ys.push(y0 + e, y1 - e); }
    for (let x = -0.80; x <= 0.801; x += 0.05) xs.push(x); for (const x of [0.71, 0.725, 0.74, 0.755, 0.77]) xs.push(x, -x);
    for (const y of [0.75, 0.775, 0.79, 0.805, 0.82, 0.835, 0.88, 0.94, 1.0, 1.06, 1.12, 1.15, 1.165, 1.18, 1.195, 1.21, 1.24, 1.262, 1.275, 1.288, 1.30]) ys.push(y);
    paint.patch(uniq(xs), uniq(ys), (x, y, out) => {
      const e = Math.min(hw - Math.abs(x), y - y0, y1 - y), d = sdRR(x, y, 0, 0.995, 0.745, 0.18, 0.035);
      out.set(x, y, zT - 0.034 * sm(0.024, -0.006, d) + 0.018 * sm(1.262, 1.30, y) - 0.008 * sm(0.80, 0.745, y) - roll(e, 0.012));
    }, { aux: (x, y) => { const d = sdRR(x, y, 0, 0.995, 0.745, 0.18, 0.035); return Math.max(grime(Math.min(hw - Math.abs(x), y - y0, y1 - y)), 0.55 * sm(0.03, 0.0, Math.abs(d - 0.006)) * (y > 0.995 ? 1 : 0.5)); } });
    plastic.box(1.71, 0.022, 0.085, 0.008, mat(0, 1.339, 2.962), 1);
    liner.box(1.71, 0.60, 0.03, 0.01, mat(0, 1.03, 2.945), 1);
    plastic.box(0.50, 0.086, 0.016, 0.006, mat(0, 1.238, 3.004), 1);                // black applique carrying the handle and camera
    black.box(0.30, 0.066, 0.028, 0.01, mat(0, 1.236, 3.010), 1); chassis.box(0.20, 0.03, 0.012, 0.004, mat(0, 1.226, 3.022), 1);
    black.cyl(0.016, 0, 0.012, 10, mat(0, 1.262, 3.018, Math.PI / 2, 0, 0), 0.003); K.trim('chrome').cyl(0.008, 0.011, 0.014, 8, mat(0, 1.262, 3.018, Math.PI / 2, 0, 0));
    chassis.box(1.80, 0.05, 0.05, 0.0, mat(0, 0.69, 2.96), 0);
  }

  // ---- tail lamps: tall wrap-round units. Red stop/tail over a reflex band, amber turn, clear reverse.
  for (const M of SIDES) {
    const L = (id, y, h) => { K.lamp(id).box(0.118, h, 0.02, 0.008, X(M, mat(0.936, y, 3.026)), 1); K.lamp(id).box(0.02, h, 0.075, 0.006, X(M, mat(1.003, y, 2.975)), 1); };
    black.box(0.148, 0.47, 0.115, 0.018, X(M, mat(0.935, 1.10, 2.975)), 1);
    L(LAMP.tail, 1.215, 0.20); L(LAMP.reflex, 1.073, 0.062); L(LAMP.amber, 0.992, 0.078); L(LAMP.reverse, 0.912, 0.062);
  }
  K.lamp(LAMP.stop).box(0.42, 0.022, 0.02, 0.006, mat(0, 1.90, 1.222), 1);        // high-mount stop lamp
  black.box(0.46, 0.038, 0.03, 0.008, mat(0, 1.90, 1.212), 1);

  // ---- rear step bumper: plate steel, tread-plate steps, lights, plate, hitch, chains, shackles
  if (!K.plain) {
    black.box(1.50, 0.215, 0.15, 0.018, mat(0, 0.585, 3.07), 1);
    for (const M of SIDES) {
      black.box(0.40, 0.215, 0.15, 0.018, X(M, mat(0.875, 0.585, 3.012, 0, 0.36, 0)), 1);
      black.box(0.05, 0.11, 0.42, 0.01, X(M, mat(0.50, 0.60, 2.86)), 0);                                   // frame brackets
      K.trim('tread').box(0.30, 0.012, 0.115, 0.003, X(M, mat(0.80, 0.697, 3.035, 0, 0.36, 0)), 1);       // corner steps
      K.lamp(LAMP.reverse).box(0.085, 0.06, 0.016, 0.006, X(M, mat(0.52, 0.585, 3.148)), 1); chassis.box(0.105, 0.08, 0.02, 0.006, X(M, mat(0.52, 0.585, 3.14)), 1);
      K.lamp(LAMP.reflex).box(0.10, 0.03, 0.014, 0.004, X(M, mat(0.93, 0.60, 3.068, 0, 0.36, 0)), 0);
      // recovery shackles
      const ring = range(0, TAU, 14).map((a) => V(Math.cos(a) * 0.045, Math.sin(a) * 0.055 - 0.03, 0));
      zinc.tube(ring, 0.011, 6, X(M, mat(0.30, 0.50, 3.16, 0.15, 0, 0))); black.box(0.035, 0.07, 0.06, 0.006, X(M, mat(0.30, 0.50, 3.13)), 0);
    }
    K.trim('tread').box(0.62, 0.012, 0.13, 0.003, mat(0, 0.697, 3.075), 1);
    K.trim('plate').box(0.305, 0.153, 0.004, 0.0, mat(0, 0.592, 3.149), 0); chassis.box(0.33, 0.178, 0.008, 0.003, mat(0, 0.592, 3.144), 1);
    K.lamp(LAMP.plate).box(0.10, 0.014, 0.016, 0.004, mat(0, 0.688, 3.146), 0);
    chassis.box(0.09, 0.09, 0.36, 0.008, mat(0, 0.43, 3.02), 1); chassis.box(0.115, 0.115, 0.03, 0.008, mat(0, 0.43, 3.19), 1);   // receiver and collar
    zinc.box(0.062, 0.062, 0.20, 0.005, mat(0, 0.43, 3.27), 1); zinc.box(0.062, 0.022, 0.12, 0.004, mat(0, 0.385, 3.36), 1);        // drop drawbar
    zinc.cyl(0.011, 0.385, 0.42, 8, mat(0, 0, 3.39)); K.trim('chrome').lathe([[[0.0, 0.418], [0.022, 0.418], [0.028, 0.432], [0.030, 0.45], [0.024, 0.468], [0.012, 0.478], [0, 0.48]]], 12, mat(0, 0, 3.39));
    zinc.cyl(0.008, -0.07, 0.07, 6, mat(0, 0.43, 3.14, 0, 0, Math.PI / 2));                                                           // hitch pin
    for (const sx of [-1, 1]) { const ch = range(0, 1, 10).map((t) => V(sx * lerp(0.13, 0.03, t), 0.47 - 0.19 * Math.sin(t * Math.PI) * (1 - 0.3 * t) - 0.03 * t, lerp(3.10, 3.30, t))); zinc.tube(ch, 0.009, 5, null); }
    plastic.cyl(0.03, 0, 0.05, 10, mat(-0.2, 0.455, 3.12, Math.PI / 2, 0, 0), 0.004);                                                  // trailer socket
  }

  // ---- wheel arches: bolt-on pocket flares, liners; mud flaps
  for (const [zc, front] of [[-WZ, true], [WZ, false]]) for (const M of SIDES) {
    const lift = front ? 0 : 0.04, th = range(0.02, Math.PI - 0.02, 40), xB = (y) => 1 + sideD(y, lift);
    const sec = [[0.078, 0.0], [0.072, 0.012], [0.05, 0.03], [0.02, 0.042], [0.004, 0.046], [-0.008, 0.04], [-0.012, 0.02]];   // [outward from the opening, proud of the body]
    plastic.patch(th, range(0, sec.length - 1, sec.length - 1), (a, k, out) => { const [z, y] = archPt(a, zc, sec[k][0]); out.set(xB(Math.max(y, 0.5)) + sec[k][1], y, z); }, { M, flip: true });
    liner.patch(th, [0, 1], (a, v, out) => { const [z, y] = archPt(a, zc, -0.012); out.set(xB(Math.max(y, 0.5)) + 0.03 - v * 0.44, y, z); }, { M, flip: true });
    for (let k = 0; k < 9; k++) { const a = 0.22 + (k / 8) * (Math.PI - 0.44), [z, y] = archPt(a, zc, 0.046); zinc.cyl(0.010, 0, 0.008, 6, X(M, mat(xB(y) + 0.032, y, z, 0, 0, -Math.PI / 2))); }
    const zf = zc + (front ? 0.70 : 0.705), w = front ? 0.28 : 0.30, y0 = front ? 0.27 : 0.25, y1 = front ? 0.56 : 0.58, xf = 0.85;
    rubber.box(w, y1 - y0, 0.016, 0.005, X(M, mat(xf, (y0 + y1) / 2, zf, front ? -0.06 : -0.10, 0, 0)), 1);
    zinc.box(w * 0.86, 0.035, 0.006, 0.0, X(M, mat(xf, y0 + 0.05, zf + 0.012, front ? -0.06 : -0.10, 0, 0)), 0);
    black.box(w, 0.04, 0.03, 0.006, X(M, mat(xf, y1, zf)), 0);
  }
  if (!K.plain) for (const M of SIDES) { armour.box(0.012, 0.40, 0.27, 0.004, X(M, mat(0.996, 0.745, -1.185)), 1); armour.box(0.012, 0.36, 0.30, 0.004, X(M, mat(0.996, 0.775, 2.78)), 1); }
}

function buildNoseGear(K) {
  const black = K.trim('black'), zinc = K.trim('zinc'), chassis = K.trim('chassis'), plastic = K.trim('plastic'), chrome = K.trim('chrome'), armour = K.trim('armour');
  // ---- grille: tall upright opening with a deep surround, punched backing and twin bars
  plastic.box(1.21, 0.05, 0.085, 0.012, mat(0, 1.165, -2.962), 1); plastic.box(1.21, 0.05, 0.085, 0.012, mat(0, 0.795, -2.962), 1);
  for (const sx of [-1, 1]) plastic.box(0.05, 0.42, 0.085, 0.012, mat(sx * 0.58, 0.98, -2.962), 1);
  K.trim('mesh').box(1.12, 0.33, 0.01, 0.0, mat(0, 0.98, -2.915), 0);
  for (const y of [0.905, 1.055]) armour.box(1.12, 0.05, 0.05, 0.012, mat(0, y, -2.958), 1);
  armour.box(0.07, 0.32, 0.04, 0.01, mat(0, 0.98, -2.95), 1);
  chassis.box(1.9, 0.46, 0.05, 0.0, mat(0, 0.98, -2.88), 0);
  plastic.box(1.94, 0.05, 0.12, 0.012, mat(0, 0.75, -2.925), 1);                  // valance between lamps and bumper
  // ---- headlamps: open buckets with stacked square projectors, a C-shaped running light and an amber corner
  for (const M of SIDES) {
    const L = (x, y, z) => X(M, mat(0.795 + x, 0.98 + y, -2.915 + z));
    plastic.box(0.355, 0.03, 0.14, 0.01, L(0, 0.20, 0), 1); plastic.box(0.355, 0.03, 0.14, 0.01, L(0, -0.20, 0), 1);
    plastic.box(0.03, 0.42, 0.14, 0.01, L(-0.163, 0, 0), 1); plastic.box(0.03, 0.42, 0.14, 0.01, L(0.163, 0, 0), 1);
    chassis.box(0.31, 0.38, 0.02, 0.0, L(0, 0, 0.045), 0);
    for (const dy of [-0.092, 0.092]) { chrome.box(0.15, 0.145, 0.05, 0.02, L(-0.035, dy, 0.012), 1); K.lamp(LAMP.head).box(0.10, 0.095, 0.03, 0.02, L(-0.035, dy, -0.022), 1); }
    K.lamp(LAMP.drl).box(0.018, 0.36, 0.02, 0.005, L(-0.135, 0, -0.05), 1);
    for (const dy of [-0.174, 0.174]) K.lamp(LAMP.drl).box(0.20, 0.016, 0.02, 0.005, L(-0.045, dy, -0.05), 1);
    K.lamp(LAMP.amber).box(0.05, 0.35, 0.03, 0.008, L(0.118, 0, -0.045), 1); K.lamp(LAMP.amber).box(0.014, 0.24, 0.07, 0.005, L(0.176, 0, 0.02), 0);
  }
  if (K.plain) return;
  // ---- plate-steel bumper with swept-back ends, skid, fog pods, fairlead, shackles
  black.box(1.52, 0.29, 0.15, 0.02, mat(0, 0.585, -3.02), 1);
  for (const M of SIDES) {
    black.box(0.36, 0.29, 0.15, 0.02, X(M, mat(0.88, 0.585, -2.955, 0, -0.40, 0)), 1);
    black.box(0.05, 0.27, 0.24, 0.015, X(M, mat(1.015, 0.595, -2.80)), 1);          // return plate wrapping back to the arch
    K.lamp(LAMP.drl).box(0.085, 0.085, 0.02, 0.008, X(M, mat(0.56, 0.585, -3.092)), 1); chassis.box(0.115, 0.115, 0.03, 0.008, X(M, mat(0.56, 0.585, -3.085)), 1);
    const ring = range(0, TAU, 14).map((a) => V(Math.cos(a) * 0.045, Math.sin(a) * 0.055 - 0.03, 0));
    zinc.tube(ring, 0.011, 6, X(M, mat(0.36, 0.52, -3.115, -0.15, 0, 0))); black.box(0.035, 0.08, 0.07, 0.006, X(M, mat(0.36, 0.53, -3.09)), 0);
  }
  armour.box(1.36, 0.016, 0.34, 0.004, mat(0, 0.435, -2.87, -0.30, 0, 0), 1);
  zinc.box(0.30, 0.10, 0.02, 0.006, mat(0, 0.59, -3.10), 1); for (const sx of [-1, 1]) chrome.cyl(0.012, -0.04, 0.04, 8, mat(sx * 0.09, 0.59, -3.112)); chassis.box(0.15, 0.05, 0.012, 0.0, mat(0, 0.59, -3.108), 0);
  K.trim('red').box(0.03, 0.07, 0.03, 0.008, mat(0, 0.59, -3.13), 1);            // winch hook stop
  // ---- grille guard: plate uprights with gussets, heavy tube hoops, welded tabs, expanded-steel panel
  const bar = (pts, r = 0.03, M = null) => black.tube(fillet(pts.map((p) => V(...p)), 0.085, 5), r, 10, M, { caps: true });
  for (const sx of [-1, 1]) {
    black.box(0.03, 0.53, 0.11, 0.006, mat(sx * 0.345, 0.98, -3.085, -0.06, 0, 0), 1);
    black.box(0.03, 0.14, 0.14, 0.004, mat(sx * 0.345, 0.785, -3.05, 0.6, 0, 0), 0);
    black.box(0.11, 0.012, 0.13, 0.004, mat(sx * 0.345, 0.738, -3.06), 0);
    for (const y of [0.80, 0.92, 1.04, 1.16]) zinc.cyl(0.011, 0, 0.008, 6, mat(sx * (0.345 + 0.015), y, -3.09, 0, 0, -sx * Math.PI / 2));
  }
  bar([[-0.345, 1.215, -3.10], [-0.345, 1.272, -3.105], [0.345, 1.272, -3.105], [0.345, 1.215, -3.10]]);
  bar([[-0.33, 0.80, -3.12], [0.33, 0.80, -3.12]], 0.024); bar([[-0.33, 1.02, -3.135], [0.33, 1.02, -3.135]], 0.024);
  for (const M of SIDES) {
    bar([[0.35, 1.235, -3.105], [0.72, 1.235, -3.10], [0.985, 1.21, -3.00], [1.02, 1.0, -2.93], [0.985, 0.78, -2.99], [0.92, 0.745, -3.02]], 0.027, M);
    bar([[0.36, 0.99, -3.125], [0.70, 0.99, -3.12], [1.0, 0.99, -2.99]], 0.02, M);
    black.box(0.07, 0.05, 0.012, 0.003, X(M, mat(0.93, 0.745, -3.02, 0, -0.4, 0)), 0);
  }
  for (let i = 0; i <= 12; i++) { const x = -0.30 + i * 0.05; black.box(0.007, 0.43, 0.012, 0, mat(x, 1.01, -3.118), 0); }
  for (let j = 0; j <= 8; j++) black.box(0.62, 0.007, 0.012, 0, mat(0, 0.82 + j * 0.05, -3.114), 0);
}

function buildDetail(K) {
  const black = K.trim('black'), zinc = K.trim('zinc'), chassis = K.trim('chassis'), plastic = K.trim('plastic'), armour = K.trim('armour');
  // ---- bolted armour plates over the lower doors and quarters, stood off the skin on spacers
  const plate = (M, y0, y1, z0, z1) => {
    armour.box(0.012, y1 - y0, z1 - z0, 0.004, X(M, mat(0.997, (y0 + y1) / 2, (z0 + z1) / 2)), 1);
    const w = z1 - z0, h = y1 - y0, nz = Math.max(2, Math.round(w / 0.24)), ny = Math.max(2, Math.round(h / 0.2));
    for (let i = 0; i <= nz; i++) for (let j = 0; j <= ny; j++) { if (i > 0 && i < nz && j > 0 && j < ny) continue;
      zinc.cyl(0.0115, 0, 0.007, 6, X(M, mat(1.003, y0 + 0.035 + ((h - 0.07) * j) / ny, z0 + 0.035 + ((w - 0.07) * i) / nz, 0, 0, -Math.PI / 2))); }
  };
  for (const M of SIDES) {
    plate(M, 0.535, 0.93, -0.955, 0.055); plate(M, 0.535, 0.93, 0.145, 1.155); plate(M, 0.535, 0.93, 1.275, 1.365);
    // rock slider with step plates
    chassis.tube(fillet([V(1.02, 0.40, -1.0), V(1.085, 0.40, -0.86), V(1.085, 0.40, 1.04), V(1.02, 0.40, 1.18)], 0.08, 4), 0.032, 10, M, { caps: true });
    for (const z of [-0.45, 0.65]) K.trim('tread').box(0.10, 0.012, 0.42, 0.003, X(M, mat(1.075, 0.437, z)), 1);
    for (const z of [-0.7, 0.1, 0.9]) chassis.tube([V(1.08, 0.40, z), V(0.9, 0.47, z)], 0.018, 6, M);
    // door handles, fuel door, tow mirrors
    for (const z of [-0.20, 0.90]) { black.box(0.03, 0.036, 0.17, 0.012, X(M, mat(1.0, 1.165, z)), 1); chassis.box(0.008, 0.07, 0.21, 0.003, X(M, mat(0.992, 1.165, z)), 0); }
    // tow mirror: two arms (the lower one lands on a rubber foot on the door top, the upper one on the pillar base), a housing
    // with a moulded lip and the glass sunk inside it
    black.tube([V(0.97, 1.30, -0.89), V(1.12, 1.45, -0.80)], 0.013, 6, M, { caps: true });
    black.tube([V(0.93, 1.49, -0.88), V(1.12, 1.60, -0.80)], 0.013, 6, M, { caps: true });
    black.box(0.075, 0.016, 0.15, 0.006, X(M, mat(0.985, 1.327, -0.89)), 1);
    black.box(0.05, 0.05, 0.04, 0.01, X(M, mat(1.0, 1.31, -0.89)), 1);
    const MM = mat(1.205, 1.535, -0.80, 0, 0.10, 0), TL = (x, y, z) => X(M, MM.clone().multiply(new THREE.Matrix4().makeTranslation(x, y, z)));
    plastic.box(0.20, 0.30, 0.084, 0.03, TL(0, 0, -0.008), 2);
    plastic.box(0.20, 0.014, 0.016, 0.004, TL(0, 0.143, 0.040), 2); plastic.box(0.20, 0.014, 0.016, 0.004, TL(0, -0.143, 0.040), 2);
    plastic.box(0.014, 0.272, 0.016, 0.004, TL(0.093, 0, 0.040), 2); plastic.box(0.014, 0.272, 0.016, 0.004, TL(-0.093, 0, 0.040), 2);
    K.trim('mirror').box(0.176, 0.272, 0.004, 0.0, TL(0, 0, 0.0385), 0);
    K.lamp(LAMP.marker).box(0.05, 0.02, 0.03, 0.005, X(M, mat(1.29, 1.60, -0.845, 0, 0.10, 0)), 0);
    if (M) K.geo('paint').cyl(0.085, 0, 0.005, 20, X(M, mat(0.999, 1.17, 1.47, 0, 0, -Math.PI / 2)), 0.003);
    for (let i = 0; i < 3; i++) plastic.box(0.008, 0.012, 0.13, 0.003, X(M, mat(1.0, 1.07 + i * 0.028, -1.22)), 0);                // fender vent
  }
}

function buildUnder(K) {
  const chassis = K.trim('chassis'), zinc = K.trim('zinc'), black = K.trim('black');
  for (const sx of [-1, 1]) chassis.box(0.085, 0.17, 5.6, 0.01, mat(sx * 0.46, 0.52, 0.12), 0);
  for (const z of [-2.5, -1.1, 0.25, 1.4, 2.7]) chassis.box(0.98, 0.09, 0.10, 0.0, mat(0, 0.49, z), 0);
  chassis.box(1.78, 0.12, 5.3, 0.0, mat(0, 0.67, 0.05), 0);                        // floor pan
  // axles, diffs, cover
  chassis.tube([V(-0.78, WR, -WZ), V(0.78, WR, -WZ)], 0.05, 8, null); chassis.tube([V(-0.80, WR, WZ), V(0.80, WR, WZ)], 0.058, 8, null);
  chassis.lathe([[[0, -0.19], [0.1, -0.17], [0.15, -0.06], [0.16, 0.0], [0.15, 0.06], [0.1, 0.16], [0, 0.18]]], 12, mat(-0.12, WR + 0.02, -WZ, 0, 0, Math.PI / 2));
  chassis.lathe([[[0, -0.17], [0.12, -0.15], [0.17, -0.04], [0.18, 0.0], [0.17, 0.05], [0.12, 0.14], [0, 0.17]]], 14, mat(0.0, WR + 0.02, WZ, 0, 0, Math.PI / 2));
  zinc.lathe([[[0.0, 0.05], [0.09, 0.045], [0.135, 0.02], [0.15, 0.0], [0.15, -0.02]]], 16, mat(0, WR + 0.02, WZ + 0.165, Math.PI / 2, 0, 0));
  for (let i = 0; i < 10; i++) { const a = (i / 10) * TAU; black.cyl(0.009, 0, 0.012, 5, mat(Math.cos(a) * 0.138, WR + 0.02 + Math.sin(a) * 0.138, WZ + 0.168, Math.PI / 2, 0, 0)); }
  // leaf packs with shackles, shocks, coils, driveshafts
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 4; i++) { const L = 1.42 - i * 0.24, pts = range(0, 1, 8).map((t) => V(sx * 0.58, 0.345 + 0.045 * (1 - (2 * t - 1) ** 2) * -1 + 0.04 - i * 0.014, WZ + (t - 0.5) * L)); zinc.tube(pts, 0.034, 6, null, { sx: 1, sy: 0.2 }); }
    chassis.tube([V(sx * 0.58, 0.385, WZ + 0.71), V(sx * 0.58, 0.52, WZ + 0.76)], 0.016, 6, null); chassis.tube([V(sx * 0.58, 0.385, WZ - 0.71), V(sx * 0.58, 0.50, WZ - 0.71)], 0.02, 6, null);
    for (const z of [-0.07, 0.07]) zinc.tube([V(sx * 0.615, 0.33, WZ + z), V(sx * 0.615, 0.51, WZ + z), V(sx * 0.545, 0.51, WZ + z), V(sx * 0.545, 0.33, WZ + z)], 0.008, 5, null);
    const sh = (x0, y0, z0, x1, y1, z1) => { K.trim('white').tube([V(x0, y0, z0), V(lerp(x0, x1, 0.55), lerp(y0, y1, 0.55), lerp(z0, z1, 0.55))], 0.03, 8, null, { caps: true }); zinc.tube([V(x0, y0, z0), V(x1, y1, z1)], 0.014, 6, null); };
    sh(sx * 0.69, 0.36, WZ + 0.14, sx * 0.50, 0.74, WZ + 0.30); sh(sx * 0.66, 0.40, -WZ + 0.12, sx * 0.58, 0.88, -WZ + 0.14);
    const coil = range(0, 1, 60).map((t) => { const a = t * TAU * 5; return V(sx * 0.58 + Math.cos(a) * 0.075, 0.52 + t * 0.34, -WZ - 0.05 + Math.sin(a) * 0.075); });
    black.tube(coil, 0.013, 5, null);
  }
  chassis.tube([V(0, 0.5, 0.25), V(0, 0.47, 1.80)], 0.04, 8, null); chassis.tube([V(-0.12, 0.5, 0.2), V(-0.12, 0.47, -1.85)], 0.034, 8, null);
  chassis.box(0.42, 0.34, 1.05, 0.04, mat(-0.05, 0.50, -0.20), 1);                 // transmission and transfer case
  chassis.box(0.56, 0.28, 1.0, 0.04, mat(0.50, 0.50, 0.90), 1);                    // fuel tank
  // spare slung under the bed
  chassis.lathe([[[0.20, 0.0], [0.40, 0.0], [0.43, 0.04], [0.43, 0.24], [0.40, 0.28], [0.20, 0.28]]], 20, mat(0, 0.50, 2.56));
  // exhaust: muffler, tailpipe over the axle, sooty turn-down tip under the bumper
  zinc.tube(fillet([V(0.30, 0.42, -0.6), V(0.30, 0.42, 1.30), V(0.34, 0.64, 1.75), V(0.36, 0.64, 2.25), V(0.52, 0.40, 2.75), V(0.56, 0.37, 3.07)], 0.10, 4), 0.045, 10, null);
  zinc.cyl(0.10, 0.2, 1.0, 14, mat(0.30, 0.42, 0, Math.PI / 2, 0, 0), 0.02);
  K.trim('chrome').lathe([[[0.046, 0.0], [0.062, 0.02], [0.064, 0.15], [0.063, 0.168], [0.054, 0.176], [0.046, 0.168], [0.046, 0.02]]], 14, mat(0.56, 0.37, 3.03, Math.PI / 2 + 0.06, 0, 0));
  chassis.cyl(0.05, 0.0, 0.01, 10, mat(0.56, 0.37, 3.10, Math.PI / 2 + 0.06, 0, 0));
}

function buildCargo(K) {
  const black = K.trim('black'), zinc = K.trim('zinc'), plastic = K.trim('plastic'), strap = K.trim('strap'), tread = K.trim('tread'), lamp = (id) => K.lamp(id);
  const fl = 0.866;
  // headache rack behind the cab: tube frame, expanded-steel wings, work lights
  const tube = (pts, r, M) => black.tube(fillet(pts.map((p) => V(...p)), 0.07, 4), r, 8, M, { caps: true });
  tube([[-0.86, 1.36, 1.31], [-0.86, 1.95, 1.31], [0.86, 1.95, 1.31], [0.86, 1.36, 1.31]], 0.024, null);
  tube([[-0.86, 1.42, 1.31], [0.86, 1.42, 1.31]], 0.018, null);
  for (const M of SIDES) {
    tube([[0.58, 1.42, 1.31], [0.58, 1.95, 1.31]], 0.016, M); tube([[0.86, 1.50, 1.31], [0.80, 1.36, 1.62]], 0.016, M);
    for (let i = 0; i < 6; i++) black.box(0.26, 0.022, 0.006, 0, X(M, mat(0.72, 1.47 + i * 0.085, 1.31, 0.5, 0, 0)), 0);
    black.box(0.12, 0.02, 0.10, 0.004, X(M, mat(0.86, 1.358, 1.33)), 0);
    black.box(0.10, 0.075, 0.06, 0.012, X(M, mat(0.70, 2.005, 1.32)), 1); lamp(LAMP.reverse).box(0.082, 0.056, 0.012, 0.006, X(M, mat(0.70, 2.005, 1.354)), 1);
  }
  // low crossover toolbox in tread plate
  tread.box(1.80, 0.11, 0.44, 0.012, mat(0, 1.405, 1.56), 1); tread.box(1.66, 0.42, 0.40, 0.012, mat(0, 1.14, 1.56), 1);
  for (const sx of [-1, 1]) { zinc.box(0.08, 0.035, 0.012, 0.004, mat(sx * 0.62, 1.38, 1.785), 0); black.box(0.035, 0.05, 0.014, 0.004, mat(sx * 0.62, 1.34, 1.787), 0); }
  // jerry cans and a hard case in the pockets behind the wheel houses
  const can = (g, x, z) => { g.box(0.34, 0.46, 0.16, 0.025, mat(x, fl + 0.24, z), 1); g.box(0.18, 0.05, 0.07, 0.01, mat(x - 0.04, fl + 0.50, z), 0); black.cyl(0.026, 0, 0.05, 8, mat(x + 0.11, fl + 0.46, z)); };
  can(K.trim('olive'), -0.67, 2.53); can(K.trim('red'), -0.67, 2.71);
  strap.box(0.045, 0.012, 0.40, 0.0, mat(-0.67, fl + 0.475, 2.62), 0); zinc.box(0.06, 0.02, 0.07, 0.004, mat(-0.67, fl + 0.48, 2.62), 0);
  K.trim('case').box(0.30, 0.24, 0.44, 0.03, mat(0.68, fl + 0.125, 2.67), 1);
  strap.lathe([[[0.06, 0.0], [0.13, 0.0], [0.135, 0.04], [0.13, 0.08], [0.06, 0.08]]], 14, mat(0.68, fl + 0.25, 2.67));
  for (const sx of [-1, 1]) for (const z of [1.86, 2.86]) zinc.cyl(0.02, 0, 0.012, 8, mat(sx * 0.82, fl + 0.01, z));
  // probe magazine: a welded base ring with three guide posts and a ratchet strap; the probes nest in a stack
  const cz = PROBE_Z, R = 0.50;
  black.lathe([[[R - 0.05, 0.0], [R + 0.03, 0.0], [R + 0.03, 0.045], [R - 0.05, 0.045]]], 28, mat(0, fl + 0.005, cz));
  for (const z of [cz - 0.30, cz + 0.30]) black.box(0.96, 0.04, 0.05, 0.006, mat(0, fl + 0.025, z), 0);
  for (let k = 0; k < 3; k++) { const a = Math.PI / 2 + (k / 3) * TAU + Math.PI, x = Math.cos(a) * (R + 0.012), z = cz + Math.sin(a) * (R + 0.012);
    black.tube([V(x, fl + 0.04, z), V(x, fl + 0.50, z), V(x * 1.06, fl + 0.56, cz + (z - cz) * 1.06)], 0.016, 6, null, { caps: true }); zinc.cyl(0.021, fl + 0.045, fl + 0.06, 8, mat(x, 0, z)); }
  plastic.box(0.05, 0.03, 0.07, 0.006, mat(0.0, fl + 0.04, cz + R + 0.03), 0);
}
const PROBE_Z = 2.36;

// =====================================================================================================================
function buildCab(K) {
  const paint = K.geo('paint', 'cab'), glass = K.geo('glass', 'cab'), rub = K.trim('rubber', 'cab'), plastic = K.trim('plastic', 'cab');
  const ss = uniq(range(0, 1, 84).concat(range(0, 0.3, 30), range(0.62, 0.82, 24)));
  paint.patch(ss, range(0, 32, 32), (s, i, out) => { out.copy(ringCache(s)[i]); }, { flip: false });

  // glass overlays follow the skin exactly, 3.5 mm proud, inside rubber seals. aux is 1 at the pane border (dust shelf).
  const seal = (pts, r = 0.0085) => rub.tube(pts, r, 6, null, { len: 1 });
  const border = (a, b) => clamp(1 - Math.min(1 - Math.abs(a), b, 1 - b) / 0.22);
  const sw0 = sWhere((p) => p.z > -0.999), sw1 = sWhere((p) => p.z > -0.325), sr0 = sLast((p) => p.y > 1.415 && p.z > 1.14 && p.s > 0.5), sr1 = sLast((p) => p.y > 1.86 && p.z > 1.1 && p.s > 0.5);
  const wgf = (st) => lerp(0.86, 0.775, clamp((st.y - 1.32) / 0.58));
  const wsPos = (u, s, lift = 0.0035) => { const st = station(s); return topPoint(u * wgf(st), st, lift); };
  const wsV = range(sw0 + 0.012, sw1, 24), f01 = (l, v) => (v - l[0]) / (l[l.length - 1] - l[0]);
  glass.patch(range(-1, 1, 20), wsV, (u, s, out) => out.copy(wsPos(u, s)), { flip: true, aux: (u, s) => border(u, f01(wsV, s)) });
  const loop = (pos, us, vs) => { const ol = []; for (const v of vs) ol.push(pos(us[0], v)); for (const u of us) ol.push(pos(u, vs[vs.length - 1])); for (const v of [...vs].reverse()) ol.push(pos(us[us.length - 1], v)); for (const u of [...us].reverse()) ol.push(pos(u, vs[0])); return ol; };
  seal(loop((u, s) => wsPos(u, s, 0.005), range(-1, 1, 20), wsV), 0.011);
  // rear window
  const rs = range(sr0, sr1, 12), rgw = 0.76;
  const rwPos = (u, s, lift = 0.0035) => { const st = station(s); return topPoint(u * Math.min(rgw, st.w - 0.06), st, lift); };
  glass.patch(range(-1, 1, 14), rs, (u, s, out) => out.copy(rwPos(u, s)), { flip: false, aux: (u, s) => border(u, f01(rs, s)) });
  seal(loop((u, s) => rwPos(u, s, 0.005), range(-1, 1, 14), rs), 0.011);
  for (const u of [-0.34, 0.34]) rub.tube([rwPos(u, rs[0], 0.006), rwPos(u, rs[rs.length - 1], 0.006)], 0.007, 5, null);     // sliding centre pane
  // side windows and the blacked-out B pillar between them
  const yBot = 1.42, wy = (st) => Math.min(st.yE - 0.035, st.y - 0.14);
  const sideWin = (za, zb, M) => {
    const sl = PS.filter((p) => p.z >= za && p.z <= zb && p.s < 0.9 && wy(p) > yBot + 0.04); if (sl.length < 3) return;
    const sv = sl.filter((_, i) => i % 2 === 0 || i === sl.length - 1).map((p) => p.s), as = range(0, 1, 6), T = M || I4;
    const pos = (s, a, lift = 0.0035) => { const st = station(s); return wallPoint(st, lerp(yBot, wy(st), a), lift); };
    glass.patch(sv, as, (s, a, out) => out.copy(pos(s, a)), { M, flip: true, aux: (s, a) => clamp(1 - Math.min(f01(sv, s), 1 - f01(sv, s), a * 0.6, 1 - a) / 0.2) });
    seal(loop((s, a) => pos(s, a, 0.005).applyMatrix4(T), sv, as));
  };
  for (const M of SIDES) {
    sideWin(-0.86, 0.045, M); sideWin(0.155, 1.0, M);
    const bp = PS.filter((p) => p.z >= 0.04 && p.z <= 0.16 && p.s < 0.9).map((p) => p.s);
    plastic.patch([bp[0], bp[bp.length - 1]], range(0, 1, 4), (s, a, out) => { const st = station(s); out.copy(wallPoint(st, lerp(yBot - 0.012, wy(st) + 0.012, a), 0.003)); }, { M, flip: true });
    const st = PS.find((p) => p.z > 0.10 && p.s > 0.05); rub.tube([wallPoint(st, yBot - 0.01, 0.005), wallPoint(st, wy(st) + 0.01, 0.005)].map((p) => p.applyMatrix4(M || I4)), 0.003, 4, null);
    // drip rail along the roof edge
    const dr = PS.filter((p) => p.z > -0.30 && p.z < 1.12 && p.s < 0.9).filter((_, i) => i % 6 === 0).map((p) => V(p.xE + 0.002, p.yE + 0.028, p.z).applyMatrix4(M || I4));
    rub.tube(dr, 0.006, 5, null);
  }
  if (!K.plain) buildRoofGear(K);
}
const ringMemo = new Map();
function ringCache(s) { let r = ringMemo.get(s); if (!r) { r = ringPoints(s); ringMemo.set(s, r); } return r; }
const roofY = (x, z) => { const st = PS.reduce((a, b) => (Math.abs(b.z - z) < Math.abs(a.z - z) && b.s < 0.8 ? b : a)); return topPoint(x, st).y; };

const RACK_Y = 2.075, MAST = { x: 0.56, z: 0.86 };
function buildRoofGear(K) {
  const blk = K.trim('black', 'cab'), zinc = K.trim('zinc', 'cab'), plastic = K.trim('plastic', 'cab');
  // two load bars on clamp feet; the light bar rides the front one, mast and whips the rear
  for (const z of [0.02, 0.86]) {
    blk.box(1.70, 0.028, 0.075, 0.01, mat(0, RACK_Y, z), 1);
    for (const sx of [-1, 1]) { const ry = roofY(sx * 0.78, z); blk.box(0.07, RACK_Y - ry + 0.02, 0.09, 0.012, mat(sx * 0.80, (RACK_Y + ry) / 2 - 0.01, z), 1); zinc.cyl(0.009, 0, 0.008, 5, mat(sx * 0.837, RACK_Y - 0.04, z, 0, 0, -sx * Math.PI / 2)); }
  }
  blk.box(1.18, 0.03, 0.26, 0.01, mat(0, RACK_Y + 0.03, 0.02), 1);
  for (const sx of [-1, 1]) blk.box(0.04, 0.085, 0.27, 0.012, mat(sx * 0.60, RACK_Y + 0.075, 0.02), 1);
  // five amber clearance lamps across the roof leading edge
  for (const x of [-0.62, -0.30, 0, 0.30, 0.62]) { const y = roofY(x, -0.14); plastic.box(0.10, 0.022, 0.06, 0.008, mat(x, y + 0.008, -0.14), 1); K.lamp(LAMP.marker, 'cab').box(0.08, 0.02, 0.045, 0.008, mat(x, y + 0.022, -0.143), 1); }
  // instrument mast: pole, base plate, guy rods, logger box
  const { x: mx, z: mz } = MAST;
  blk.tube([V(mx, RACK_Y, mz), V(mx, 3.02, mz)], 0.016, 8, null, { caps: true });
  blk.box(0.13, 0.014, 0.13, 0.004, mat(mx, RACK_Y + 0.02, mz), 0);
  for (const dx of [-0.34, 0.2]) blk.tube([V(mx + dx, RACK_Y + 0.02, mz), V(mx, 2.62, mz)], 0.007, 5, null);
  zinc.cyl(0.022, 3.02, 3.05, 8, mat(mx, 0, mz)); K.trim('white', 'cab').box(0.07, 0.11, 0.06, 0.01, mat(mx, 2.84, mz + 0.035), 1);
  // antenna bases
  for (const a of ANT) if (a.y > 1.5) { zinc.cyl(0.022, a.y - 0.02, a.y + 0.02, 8, mat(a.x, 0, a.z)); blk.lathe([[[0.011, a.y + 0.02], [0.011, a.y + 0.05], [0.007, a.y + 0.075]]], 6, mat(a.x, 0, a.z)); }
}

// =====================================================================================================================
const TY = { base: 0.434, h: 0.011 };   // shallow voids between the blocks: sunlight skimming deeper ones breaks the tread into lace at a distance
function makeWheelGeo() {
  const tyre = new Geo(), K = new Kit(), rim = K.trim('rim'), nut = K.trim('zinc'), cap = K.trim('black');
  const K2 = new Kit(), disc = K2.trim('disc'), cal = K2.trim('red');
  // carcass: bead to bead through the sidewall bulge and tread base
  tyre.lathe([[[0.222, -0.125], [0.25, -0.148], [0.30, -0.166], [0.36, -0.168], [0.40, -0.158], [0.420, -0.140], [TY.base, -0.112], [TY.base, 0.112], [0.420, 0.140], [0.40, 0.158], [0.36, 0.168], [0.30, 0.166], [0.25, 0.148], [0.222, 0.125]]], 56);
  // mud-terrain blocks: two staggered centre rows and long shoulder lugs that wrap onto the sidewall
  const N = 22, rc = TY.base + TY.h / 2 - 0.002;
  for (const [yc, wy, stag, len, skew] of [[-0.046, 0.076, 0.0, 0.094, 0.22], [0.046, 0.076, 0.5, 0.094, -0.22], [-0.124, 0.058, 0.30, 0.082, -0.12], [0.124, 0.058, 0.80, 0.082, 0.12]]) for (let i = 0; i < N; i++) {
    const phi = ((i + stag) / N) * TAU; tyre.box(TY.h + 0.004, wy, len, 0, mat(Math.cos(phi) * rc, yc, Math.sin(phi) * rc, 0, -phi, 0).multiply(mat(0, 0, 0, skew, 0, 0)), 0);
  }
  for (const sy of [-1, 1]) for (let i = 0; i < N; i++) { const phi = ((i + (sy > 0 ? 0.80 : 0.30)) / N) * TAU, r = 0.409; tyre.box(0.05, 0.03, 0.062, 0, mat(Math.cos(phi) * r, sy * 0.150, Math.sin(phi) * r, 0, -phi, sy * 0.55), 0); }
  // steel wheel: barrel, rolled lip, dished face with eight slots, hub cap and lugs
  rim.lathe([[[0.262, -0.148], [0.244, -0.13], [0.218, -0.1], [0.216, 0.08], [0.226, 0.118], [0.250, 0.136], [0.262, 0.142], [0.258, 0.150], [0.240, 0.146], [0.218, 0.12], [0.206, 0.085]]], 40);
  rim.lathe([[[0.208, 0.09], [0.17, 0.062], [0.12, 0.05], [0.085, 0.075], [0.08, 0.095]]], 40);
  for (let i = 0; i < 8; i++) { const a = ((i + 0.5) / 8) * TAU; cap.box(0.07, 0.012, 0.045, 0.02, mat(Math.cos(a) * 0.158, 0.064, Math.sin(a) * 0.158, 0, -a, 0.3), 1); }
  // hub centre: a domed steel cap in a flange, ringed by the studs. Painted pale steel and not black, so it still reads where the wheel sits in shadow
  K.trim('white').lathe([[[0.08, 0.08], [0.066, 0.085], [0.064, 0.098], [0.060, 0.115], [0.052, 0.130], [0.03, 0.139], [0.0, 0.140]]], 20);
  nut.lathe([[[0.066, 0.108], [0.084, 0.111], [0.094, 0.104], [0.094, 0.088], [0.084, 0.080], [0.066, 0.080]]], 20);
  for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU; nut.cyl(0.013, 0.07, 0.10, 6, mat(Math.cos(a) * 0.105, 0, Math.sin(a) * 0.105)); }
  // brake disc and caliper do not spin with the wheel (the disc is featureless, so nobody can tell)
  disc.lathe([[[0.07, 0.03], [0.07, 0.0], [0.12, 0.0], [0.122, -0.012], [0.195, -0.012], [0.195, 0.012], [0.122, 0.012], [0.12, 0.03]]], 28);
  cal.box(0.07, 0.07, 0.15, 0.02, mat(0.172, 0.0, 0.0), 1);
  return { tyre, rim: K.geo('trim'), brake: K2.geo('trim') };
}

function plateTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 256; const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 256); gr.addColorStop(0, '#f2efe6'); gr.addColorStop(0.55, '#dfe3dc'); gr.addColorStop(1, '#2a4f84'); g.fillStyle = gr; g.fillRect(0, 0, 512, 256);
  g.strokeStyle = '#173a73'; g.lineWidth = 6; g.strokeRect(8, 8, 496, 240);
  g.fillStyle = '#1a3f7c'; g.textAlign = 'center'; g.font = 'bold 40px Arial'; g.fillText('KANSAS', 256, 52);
  g.font = 'bold 132px "Arial Narrow", Arial'; g.fillStyle = '#16335f'; g.fillText('STM 417', 256, 176);
  g.fillStyle = '#f4f2ea'; g.font = 'bold 28px Arial'; g.fillText('TO THE STARS', 256, 228);
  g.fillStyle = '#e8c33a'; g.beginPath(); g.arc(70, 44, 14, 0, TAU); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
/** Mask atlas read by the paint and dirt shaders: R tailgate lettering, G hand and finger wipes on the tailgate, B door lettering. */
function decalTexture() {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 512; const g = c.getContext('2d'), rng = makeRng(23);
  g.fillStyle = '#000'; g.fillRect(0, 0, 1024, 512); g.globalCompositeOperation = 'lighter'; g.textAlign = 'center'; g.textBaseline = 'middle';
  // tailgate: the canvas spans x -0.865..0.865 m, y 1.32 (top) .. 0.70 m
  const px = (x) => ((x + 0.865) / 1.73) * 1024, py = (y) => ((1.32 - y) / 0.62) * 512, sy = (512 / 0.62) / (1024 / 1.73);
  g.save(); g.translate(px(0), py(0.995)); g.scale(1, sy); g.fillStyle = '#f00'; g.font = '900 86px "Arial Narrow", "Helvetica Neue", Arial, sans-serif';
  try { g.letterSpacing = '14px'; } catch { /* older canvas */ }
  g.fillText('STORM INTERCEPT', 0, 0); g.fillRect(-372, 52, 744, 7); g.font = '700 25px Arial, sans-serif'; try { g.letterSpacing = '3px'; } catch { /* older canvas */ }
  g.fillText('MOBILE RESEARCH UNIT 3  \u00b7  KEEP BACK 500 FT', 0, 82, 690); g.restore();
  // wipes: a soft round brush dragged along strokes
  const stroke = (pts, w, a) => { g.strokeStyle = `rgba(0,255,0,${a})`; g.lineWidth = w; g.lineCap = g.lineJoin = 'round'; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(px(x), py(y)) : g.moveTo(px(x), py(y)))); g.stroke(); };
  g.filter = 'blur(3px)';
  for (let k = 0; k < 7; k++) stroke([[-0.17 + rng() * 0.05, 1.20 + rng() * 0.05], [0.0 + (rng() - 0.5) * 0.08, 1.14 + rng() * 0.08], [0.17 - rng() * 0.05, 1.20 + rng() * 0.05]], 26 + rng() * 22, 0.45);      // palms round the handle
  for (let k = 0; k < 4; k++) { const x = 0.40 + k * 0.034, y = 1.16 - k * 0.006; stroke([[x, y], [x + 0.07, y - 0.12], [x + 0.19, y - 0.25], [x + 0.26, y - 0.29]], 13, 0.8); }                                     // four fingers dragged down
  stroke([[-0.60, 1.14], [-0.47, 1.10], [-0.42, 1.01]], 30, 0.5); stroke([[-0.07, 1.30], [0.07, 1.30]], 40, 0.9);
  g.filter = 'none';
  // door block (top 47% of the canvas, B channel)
  g.fillStyle = '#00f'; g.font = '900 104px "Arial Narrow", "Helvetica Neue", Arial, sans-serif'; try { g.letterSpacing = '10px'; } catch { /* older canvas */ }
  g.fillText('STORM INTERCEPT', 512, 78); g.font = '700 46px Arial, sans-serif'; try { g.letterSpacing = '12px'; } catch { /* older canvas */ }
  g.fillText('SEVERE WEATHER RESEARCH', 512, 172); g.fillRect(96, 128, 832, 8);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.anisotropy = 8; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; return t;
}
function lettersTexture() {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 64; const g = c.getContext('2d');
  g.clearRect(0, 0, 1024, 64); g.fillStyle = '#fff'; g.font = 'bold 30px "Arial Narrow", Arial, sans-serif'; g.textBaseline = 'middle';
  g.fillText('GRAVEL HOUND M/T   LT 35x12.50R17 121Q   LOAD RANGE E   MUD & SNOW', 14, 34);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.wrapS = THREE.RepeatWrapping; t.anisotropy = 8; t.generateMipmaps = true; return t;
}
function radialTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, '#fff'); gr.addColorStop(0.45, '#aaa'); gr.addColorStop(1, '#000');
  g.fillStyle = '#000'; g.fillRect(0, 0, 128, 128); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; return t;
}

// =====================================================================================================================
const ANT = [{ x: -0.60, y: RACK_Y + 0.02, z: 0.86, L: 1.9 }, { x: 0.0, y: 2.03, z: 0.50, L: 0.85 }, { x: -0.945, y: 1.285, z: -1.42, L: 1.05 }];
function buildAnimatedGeo() {
  const lb = new Geo(), ant = new Geo(), cups = new Geo(), vane = new Geo(), wip = new Geo();
  // strobe bar: eight lens modules, each with its own strobe channel (aux)
  for (let i = 0; i < 8; i++) { const n = lb.n; lb.box(0.132, 0.05, 0.23, 0.014, mat(-0.497 + i * 0.142, RACK_Y + 0.078, 0.02), 1); for (let k = n; k < lb.n; k++) lb.aux[k] = i; }
  // antennas: tapered whips; aux = index + height fraction so the vertex shader can bend them and hold a minimum width
  ANT.forEach((a, idx) => {
    const pts = range(0, 1, 20).map((t) => V(a.x, a.y + 0.07 + t * a.L, a.z)), n = ant.n;
    ant.tube(pts, (t) => 0.0042 * (1 - 0.72 * t) + 0.0012, 5, null);
    for (let j = 0; j <= 20; j++) for (let i = 0; i <= 5; i++) ant.aux[n + j * 6 + i] = idx + Math.min(j / 20, 0.99) * 0.99;
  });
  // cups: three hemispheres on arms
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * TAU, th = Math.atan2(-Math.cos(a), -Math.sin(a));
    cups.tube([V(0, 0, 0), V(Math.cos(a) * 0.075, 0, Math.sin(a) * 0.075)], 0.0045, 5, null, { caps: true });
    const hemi = [[0, -0.026], [0.012, -0.0235], [0.0215, -0.0148], [0.026, 0.0], [0.0235, 0.0105], [0.0215, 0.0148]].reverse();
    cups.lathe([hemi.map(([r, y]) => [r, -y])], 10, new THREE.Matrix4().compose(V(Math.cos(a) * 0.088, 0, Math.sin(a) * 0.088), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, th, -Math.PI / 2, 'YXZ')), V(1, 1, 1)));
  }
  cups.cyl(0.011, -0.012, 0.014, 8, null, 0.002);
  // vane: boom, counterweight, tail fin
  vane.tube([V(0, 0, 0.14), V(0, 0, -0.24)], 0.0055, 6, null, { caps: true });
  vane.box(0.004, 0.075, 0.12, 0.0, mat(0, 0, 0.13), 0); vane.box(0.004, 0.04, 0.07, 0.0, mat(0, 0.045, 0.16), 0);
  vane.lathe([[[0.0, -0.30], [0.012, -0.275], [0.011, -0.24]]], 8, mat(0, 0, 0, Math.PI / 2, 0, 0));
  vane.cyl(0.012, -0.012, 0.012, 8, null, 0.002);
  // wiper arm + blade (local: +x along the arm, plane xy)
  wip.tube([V(0.02, 0, 0), V(0.60, 0, 0)], 0.007, 5, null, { caps: true });
  wip.box(0.52, 0.014, 0.016, 0.0, mat(0.34, 0.0, 0.012), 0);
  for (const g of [cups, vane, wip]) g.aux.fill(TRIM.plastic);
  return { lb, ant, cups, vane, wip };
}

/** Coarse stand-ins that cast the truck's shadow, so the sun pass does not redraw every bolt. */
function buildShadowProxies() {
  const body = new Geo(), cab = new Geo();
  body.box(1.94, 0.80, 4.20, 0, mat(0, 0.89, -0.86), 0); body.box(1.94, 0.36, 1.76, 0, mat(0, 0.70, 2.11), 0);
  for (const sx of [-1, 1]) body.box(0.10, 0.50, 1.76, 0, mat(sx * 0.92, 1.09, 2.11), 0);
  body.box(1.74, 0.64, 0.05, 0, mat(0, 1.02, 2.975), 0); body.box(2.0, 0.22, 0.16, 0, mat(0, 0.585, 3.06), 0); body.box(2.0, 0.30, 0.16, 0, mat(0, 0.605, -3.0), 0);
  body.box(1.76, 0.52, 0.42, 0, mat(0, 1.17, 1.56), 0); body.box(0.7, 0.5, 0.06, 0, mat(0, 1.0, -3.1), 0);
  for (const sx of [-1, 1]) { body.box(0.10, 0.31, 0.21, 0, mat(sx * 1.19, 1.535, -0.80), 0); body.box(0.05, 0.6, 0.05, 0, mat(sx * 0.86, 1.65, 1.31), 0); }
  body.box(1.76, 0.05, 0.05, 0, mat(0, 1.95, 1.31), 0);
  const ss = range(0, 1, 16);
  cab.patch(ss, [0, 1, 2, 3], (s, k, out) => { const st = station(s); if (k === 0 || k === 3) out.set((k ? 1 : -1) * 0.93, 1.28, st.z); else out.set((k === 2 ? 1 : -1) * (st.w - 0.03), st.y + st.crown * st.Ny - 0.02, st.z + st.crown * st.Nz); });
  cab.box(1.56, 0.04, 0.08, 0, mat(0, RACK_Y, 0.02), 0); cab.box(1.56, 0.04, 0.08, 0, mat(0, RACK_Y, 0.86), 0); cab.box(1.2, 0.09, 0.26, 0, mat(0, RACK_Y + 0.07, 0.02), 0);
  cab.box(0.03, 0.95, 0.03, 0, mat(MAST.x, 2.55, MAST.z), 0);
  return { body, cab };
}

/**
 * The same make of pickup as a farmer drives it: stock body and cab, chrome bumpers, no armour and no gear. Returns plain
 * geometry [{ pos, nor, aux, idx, n, kind, trim }] in body space for farmProps.js, which paints it. kind: paint | glass |
 * trim | lamp | tyre; for trim and lamp, aux is the entry in TRIM_PAL or the LAMP id.
 */
export function farmTruck() {
  const K = new Kit(); K.plain = true; buildBody(K); buildNoseGear(K); buildCab(K);
  const chrome = K.trim('chrome'), black = K.trim('black'), chassis = K.trim('chassis');
  for (const [z, s] of [[-3.0, -1], [3.08, 1]]) {
    chrome.box(1.62, 0.19, 0.09, 0.03, mat(0, 0.60, z), 1);
    for (const M of SIDES) chrome.box(0.26, 0.19, 0.085, 0.03, X(M, mat(0.905, 0.60, z - s * 0.045, 0, s * 0.38, 0)), 1);
    black.box(1.3, 0.05, 0.02, 0.006, mat(0, 0.565, z + s * 0.046), 1);
  }
  chassis.box(1.5, 0.2, 5.2, 0.02, mat(0, 0.47, 0.05), 0);
  const out = [...K.m.values()].map((g) => ({ g, kind: g.mat, M: null })), wg = makeWheelGeo();
  for (const z of [-WZ, WZ]) for (const sx of [-1, 1]) {
    const M = mat(sx * WX, WR - 0.02, z).multiply(new THREE.Matrix4().makeRotationZ(-sx * Math.PI / 2));
    out.push({ g: wg.tyre, kind: 'tyre', M }, { g: wg.rim, kind: 'trim', M });
  }
  return out;
}
export { TRIM_PAL, LAMP };

export async function create(ctx) {
  const { truck } = ctx, group = truck.group, du = makeDirtUniforms(), lampLevel = new Float32Array(9);
  du.uDecal.value = decalTexture();
  const M = makeMaterials(ctx, du, { plate: plateTexture(), lamp: lampLevel });
  const K = new Kit();
  buildBody(K); buildNoseGear(K); buildDetail(K); buildUnder(K); buildCargo(K); buildCab(K);

  const root = new THREE.Group(); root.name = 'truckModel'; group.add(root);
  const body = new THREE.Group(), cabTop = new THREE.Group(); root.add(body, cabTop);
  let tris = 0;
  for (const [, g] of K.m) {
    const mesh = new THREE.Mesh(g.toBuffer(), M[g.mat]); mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = `${g.mat}-${g.layer}`;
    (g.layer === 'cab' ? cabTop : body).add(mesh); tris += g.idx.length / 3;
  }
  // shadow casters: drawn into the sun's depth map only (no colour or depth in the main pass)
  const shadowMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false, side: THREE.DoubleSide }), SP = buildShadowProxies();
  for (const [g, parent] of [[SP.body, body], [SP.cab, cabTop]]) { const m = new THREE.Mesh(g.toBuffer(), shadowMat); m.castShadow = true; m.name = 'shadow'; parent.add(m); tris += g.idx.length / 3; }

  // ---- wheels: instanced tyre, wheel, brake
  const wg = makeWheelGeo(), lett = lettersTexture();
  const tyreMat = patchStandard(new THREE.MeshPhysicalMaterial({ color: new THREE.Color(0.014, 0.013, 0.012), roughness: 0.9, metalness: 0, specularIntensity: 0.3 }), ctx.U, {
    vertPars: DIRT_VERT_PARS, vertPos: 'vOP=transformed; vAux=aAux; vLUv=uv;', vertNormal: 'vON=objectNormal;',
    fragPars: DIRT_FRAG_PARS + 'uniform sampler2D uLetters;',
    fragColor: /* glsl */`{
      vec3 P=vOP; float r=length(P.xz), ay=abs(P.y), ang=atan(P.z,P.x);
      float depth=clamp((r-${TY.base.toFixed(4)})/${TY.h.toFixed(4)},0.,1.);
      float tread=smoothstep(.400,.420,r)*(1.-smoothstep(.150,.172,ay));
      float n=fbm2(vec2(ang*9.,P.y*14.)), n2=vnoise(vec2(ang*70.,P.y*45.));
      float m=uMud*(.45+1.0*n);
      // voids pack with mud first; the block faces are scrubbed nearly clean by the road
      float packedM=tread*(1.-smoothstep(.25,.9,depth))*clamp(m*2.4,0.,1.);
      float topM=tread*smoothstep(.6,1.,depth)*clamp(m*.6-.14,0.,1.)*smoothstep(.50,.74,n2*.7+n*.5);
      float splash=smoothstep(.30,.41,r)*(1.-tread)*clamp(m*1.3-.10,0.,1.)*smoothstep(.38,.70,vnoise(vec2(ang*26.,r*70.))+n*.35);
      gMud=clamp(packedM+topM+splash,0.,1.); gH=packedM*.004+topM*.003+splash*.002; gBead=0.; gWear=0.;
      float dry=clamp(.25+.55*(1.-packedM)-uWetT*.4,0.,1.);
      vec3 mudCol=mix(vec3(.050,.036,.024),vec3(.115,.088,.058),dry)*(.8+.4*n2);
      gDust=clamp(uDust*(.35+.4*n)*(.55+.1*tread),0.,.8)*(1.-gMud);
      float side=(1.-smoothstep(.39,.405,r))*step(.12,P.y);
      vec2 luv=vec2(ang/6.2832*2.,clamp((r-.275)/.07,0.,1.));
      float let=texture2D(uLetters,luv).a*side*step(.275,r)*step(r,.345);
      diffuseColor.rgb*=.55+.45*smoothstep(.0,.8,depth)+.5*(1.-tread);
      diffuseColor.rgb+=vec3(.035,.035,.033)*let;
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.115,.092,.064)*(.45+.55*(1.-tread)),gDust*.7);
      diffuseColor.rgb=mix(diffuseColor.rgb,mudCol,gMud);
    }`,
    fragRough: DIRT_FRAG_ROUGH + 'roughnessFactor=max(roughnessFactor,.985);', fragMetal: DIRT_FRAG_METAL,
    // rubber seen edge-on reflects the bright horizon at full Fresnel, which turns skimming tread into a pale lace: keep the facets from turning fully away
    fragNormal: DIRT_FRAG_NORMAL + 'normal=normalize(normal+normalize(vViewPosition)*max(0.,.38-dot(normal,normalize(vViewPosition))));',
  }, { ...du, uLetters: { value: lett } }, 'truck-tyre');
  const tyres = new THREE.InstancedMesh(wg.tyre.toBuffer(), tyreMat, 4), rims = new THREE.InstancedMesh(wg.rim.toBuffer(), M.trimLocal, 4), brakes = new THREE.InstancedMesh(wg.brake.toBuffer(), M.trimLocal, 4);
  const wheelShadow = new THREE.InstancedMesh(new THREE.CylinderGeometry(WR - 0.01, WR - 0.01, 0.31, 20), shadowMat, 4); wheelShadow.castShadow = true;
  for (const m of [tyres, rims, brakes, wheelShadow]) { m.frustumCulled = false; m.receiveShadow = m !== wheelShadow; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); body.add(m); }
  tris += ((wg.tyre.idx.length + wg.rim.idx.length + wg.brake.idx.length) / 3 + 80) * 4;

  // ---- animated roof gear: strobe bar, anemometer, vane, whip antennas
  const A = buildAnimatedGeo(), strobe = new Float32Array(8);
  const barMat = patchStandard(new THREE.MeshStandardMaterial({ color: new THREE.Color(0.40, 0.15, 0.015), roughness: 0.12, metalness: 0, emissive: new THREE.Color(1, 0.4, 0.04), emissiveIntensity: 0 }), ctx.U, {
    vertPars: 'attribute float aAux; varying float vSeg; varying vec2 vBUv;', vertPos: 'vSeg=aAux; vBUv=uv;', fragPars: 'varying float vSeg; varying vec2 vBUv; uniform float uStrobe[8];',
    fragEmissive: 'vec2 bc=fract(vBUv*vec2(3.,2.))-.5; totalEmissiveRadiance=vec3(1.,.40,.04)*(uStrobe[int(vSeg+.5)]+.06)*(.45+.9*exp(-dot(bc,bc)*14.));',
  }, { uStrobe: { value: strobe } }, 'truck-lightbar');
  const bar = new THREE.Mesh(A.lb.toBuffer(), barMat); bar.castShadow = false; cabTop.add(bar); tris += A.lb.idx.length / 3;
  const bend = [0, 1, 2].map(() => new THREE.Vector4()), antMat = patchStandard(new THREE.MeshStandardMaterial({ color: new THREE.Color(0.02, 0.02, 0.022), roughness: 0.45, metalness: 0.4 }), ctx.U, {
    vertPars: 'attribute float aAux; uniform vec4 uBend[3];',
    // bend with the wind, then keep the whip at least ~1.7 px wide so it never breaks into dashes
    vertPos: /* glsl */`float aI=floor(aAux+.001), aH=fract(aAux+.001)*1.0101; vec4 bd=uBend[int(aI)];
      float r0=.0042*(1.-.72*aH)+.0012; vec3 ctr=transformed-objectNormal*r0;
      ctr.xz+=bd.xy*aH*aH; ctr.y-=aH*aH*dot(bd.xy,bd.xy)*.5/max(bd.z,.1);
      float vz=max(-(modelViewMatrix*vec4(ctr,1.)).z,.05), px=vz*2./(projectionMatrix[1][1]*max(uRes.y,1.));
      transformed=ctr+objectNormal*max(r0,.86*px);`,
  }, { uBend: { value: bend } }, 'truck-antenna');
  const ants = new THREE.Mesh(A.ant.toBuffer(), antMat); ants.castShadow = false; ants.frustumCulled = false; cabTop.add(ants); tris += A.ant.idx.length / 3;
  const { x: mx, z: mz } = MAST;
  const cupG = new THREE.Mesh(A.cups.toBuffer(), M.trimLocal), cupHolder = new THREE.Group(); cupHolder.position.set(mx, 3.07, mz); cupHolder.add(cupG); cabTop.add(cupHolder);
  const blurMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.05, 0.05, 0.055), transparent: true, opacity: 0, depthWrite: false });
  const blur = new THREE.Mesh(new THREE.CircleGeometry(0.1, 24).rotateX(-Math.PI / 2), blurMat); blur.position.set(mx, 3.074, mz); blur.visible = false; cabTop.add(blur);
  const vaneG = new THREE.Group(), vaneM = new THREE.Mesh(A.vane.toBuffer(), M.trimLocal); vaneG.add(vaneM); vaneG.position.set(mx, 2.74, mz); cabTop.add(vaneG);
  const wiperG = new THREE.Group(), wipers = [[-0.52, 0.62], [-0.02, 0.56]].map(([x, s]) => {
    const m = new THREE.Mesh(A.wip.toBuffer(), M.trimLocal), g = new THREE.Group(); g.position.set(x, 1.318, -0.985); g.add(m); m.scale.set(s / 0.6, 1, 1); wiperG.add(g); return g; });
  root.add(wiperG);
  const qN = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0.761, -0.649)), qW = new THREE.Quaternion(), AZ0 = new THREE.Vector3(0, 0, 1);

  // ---- soft ground occlusion under the body and each tyre
  const decalTex = radialTexture(), dg = new THREE.BufferGeometry(), dp = [], dt = [], di = [];
  const blob = (cx, cz, sx, sz, y) => { const b = dp.length / 3; dp.push(cx - sx, y, cz - sz, cx + sx, y, cz - sz, cx + sx, y, cz + sz, cx - sx, y, cz + sz); dt.push(0, 0, 1, 0, 1, 1, 0, 1); di.push(b, b + 2, b + 1, b, b + 3, b + 2); };
  blob(0, 0.1, 1.35, 3.6, 0.03); for (const sx of [-1, 1]) for (const z of [-WZ, WZ]) blob(sx * WX, z, 0.42, 0.7, 0.034);
  dg.setAttribute('position', new THREE.Float32BufferAttribute(dp, 3)); dg.setAttribute('uv', new THREE.Float32BufferAttribute(dt, 2)); dg.setIndex(di);
  const decal = new THREE.Mesh(dg, new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: decalTex, transparent: true, opacity: 0.7, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  decal.renderOrder = -1; decal.frustumCulled = false; root.add(decal);

  // ---- lights: one shadowless headlight spot, one small amber strobe point light
  const spot = new THREE.SpotLight(0xfff0d8, 650, 95, 0.52, 0.7, 2); spot.position.set(0, 1.02, -3.2); spot.target.position.set(0, 0.3, -30); root.add(spot, spot.target);
  const amber = new THREE.PointLight(0xff9020, 0, 14, 2); amber.position.set(0, RACK_Y + 0.75, 0.02); root.add(amber);

  const fl0 = 0.866 + 0.05;
  const api = { group: root, anchors: { eye: new THREE.Vector3(-0.42, 1.62, 0.02), rack: new THREE.Vector3(0, RACK_Y, 0.4), exhaust: new THREE.Vector3(0.56, 0.36, 3.2), tail: [new THREE.Vector3(-0.94, 1.15, 3.05), new THREE.Vector3(0.94, 1.15, 3.05)], lightbar: new THREE.Vector3(0, RACK_Y + 0.1, 0.02),
    cradle: [0, 1, 2].map((i) => new THREE.Vector3(0, fl0 + i * 0.112, PROBE_Z)), cradleScale: 1 }, materials: M, stats: { tris } };
  const qz = new THREE.Quaternion(), qx = new THREE.Quaternion(), qy = new THREE.Quaternion(), qt = new THREE.Quaternion(), pos = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), m4 = new THREE.Matrix4(), AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AZ = new THREE.Vector3(0, 0, 1);
  function wheels() {
    for (let i = 0; i < 4; i++) {
      const w = truck.wheels[i], sx = i % 2 === 0 ? -1 : 1, z = i < 2 ? -WZ : WZ;
      pos.set(sx * WX, WR + clamp(w.comp, -0.2, 0.22), z);
      qz.setFromAxisAngle(AZ, sx > 0 ? -Math.PI / 2 : Math.PI / 2); qy.setFromAxisAngle(AY, -(w.steer || 0));
      qx.setFromAxisAngle(AX, -w.spin); qt.copy(qy).multiply(qx).multiply(qz);
      m4.compose(pos, qt, one); tyres.setMatrixAt(i, m4); rims.setMatrixAt(i, m4); wheelShadow.setMatrixAt(i, m4);
      qt.copy(qy).multiply(qz); m4.compose(pos, qt, one); brakes.setMatrixAt(i, m4);
    }
    tyres.instanceMatrix.needsUpdate = rims.instanceMatrix.needsUpdate = brakes.instanceMatrix.needsUpdate = wheelShadow.instanceMatrix.needsUpdate = true;
  }
  wheels();

  // ---- per-frame state
  const S = { t: 0, omega: 0, cupA: 0, vane: 0, vaneV: 0, dent: 0, mode: '', ant: ANT.map(() => ({ x: 0, z: 0, vx: 0, vz: 0 })) };
  const qInv = new THREE.Quaternion(), air = new THREE.Vector3(), rng = makeRng(7), ph = ANT.map(() => rng() * 6.28);
  const pulse = (x, a, b) => sm(a - 0.012, a + 0.012, x) * (1 - sm(b - 0.012, b + 0.012, x));
  function strobeLevel(t, k) {
    const per = 1.1, tt = t + (k & 1 ? 0.55 : 0) + k * 0.013, c = Math.floor(tt / per), x = (tt / per - c) * per, h = fr(Math.sin(c * 12.9898 + (k & 1) * 4.1) * 43758.5453);
    const gap = 0.14 + h * 0.05; return pulse(x, 0.0, 0.055) + pulse(x, gap, gap + 0.055) + (h > 0.7 ? pulse(x, gap * 2, gap * 2 + 0.05) : 0);
  }
  function frame(dt, rdt) {
    S.t += dt; const t = S.t, loft = truck.state === 'loft';
    const mode = ctx.rig?.mode; if (mode !== S.mode) api.setView(mode);
    // lamps: running tail, brake, reverse; loft makes everything stutter
    const fl = loft ? (Math.sin(t * 57) * Math.sin(t * 23.7 + 1) > 0.1 ? 1 : 0.06) : 1, brk = truck.braking > 0.12, L = lampLevel;
    L[LAMP.tail] = (brk ? 8 : 2.2) * fl; L[LAMP.stop] = brk ? 8 * fl : 0; L[LAMP.reverse] = truck.reverse ? 5 * fl : 0; L[LAMP.amber] = 0.22 * fl; L[LAMP.marker] = 1.6 * fl;
    L[LAMP.head] = 5 * fl; L[LAMP.drl] = 1.6 * fl; L[LAMP.plate] = 1.2 * fl; L[LAMP.reflex] = 0;
    // in evening sun a headlight pool does not show on the road; under the rain core or in the dust it does
    const dim = clamp(ctx.U.uRain.value * 1.6 + smoothstep(700, 250, ctx.storm.dist(truck.pos.x, truck.pos.z)));
    spot.intensity = 650 * fl * (0.06 + 0.94 * dim);
    // strobes: irregular double flash, half-bar alternating; one small amber light follows the mean
    let sum = 0; for (let k = 0; k < 8; k++) { const v = strobeLevel(t, k < 4 ? 0 : 1) * 14 * (loft ? (fr(t * 9.1 + k) > 0.4 ? 1 : 0) : 1); strobe[k] = v; sum += v; }
    amber.intensity = (sum / 8) * 0.4;
    // anemometer: spin follows relative wind smoothly; blur disc takes over at speed
    const ws = truck.windSpeed || 0; S.omega = damp(S.omega, Math.min(ws * 2.4, 120), 4, dt); S.cupA += S.omega * dt; cupHolder.rotation.y = S.cupA % TAU;
    const bl = smoothstep(14, 70, S.omega); blurMat.opacity = bl * 0.5; blur.visible = bl > 0.01; cupG.visible = bl < 0.97;
    // relative air in body space, shared by vane and whips
    qInv.copy(group.quaternion).invert(); air.copy(truck.airRel || ctx.truck.wind).applyQuaternion(qInv);
    const target = Math.atan2(-air.x, -air.z), dv = Math.atan2(Math.sin(target - S.vane), Math.cos(target - S.vane));
    S.vaneV += (dv * 38 - S.vaneV * 5.2) * dt; S.vane += S.vaneV * dt; vaneG.rotation.y = S.vane;
    const sp = Math.hypot(air.x, air.z), dx = sp > 0.01 ? air.x / sp : 0, dz = sp > 0.01 ? air.z / sp : 0;
    ANT.forEach((a, i) => {
      const s = S.ant[i], mag = Math.min(0.42 * a.L, a.L * 0.00042 * sp * sp), tx = dx * mag, tz = dz * mag, w2 = 70 / (a.L * 0.7 + 0.3);
      s.vx += ((tx - s.x) * w2 - s.vx * 2.2) * dt; s.vz += ((tz - s.z) * w2 - s.vz * 2.2) * dt;
      const fa = Math.min(0.04 * a.L, 0.0011 * sp * a.L) * Math.sin(t * (38 + i * 7) + ph[i]); s.vx += -dz * fa * 60 * dt; s.vz += dx * fa * 60 * dt;
      s.x += s.vx * dt; s.z += s.vz * dt; bend[i].set(s.x, s.z, a.L, 0);
    });
    // wipers follow the cockpit's state when it exists
    const wa = ctx.wiper ? clamp(ctx.wiper.angle ?? 0) : 0; wipers.forEach((g) => { qW.setFromAxisAngle(AZ0, wa * 1.9); g.quaternion.copy(qN).multiply(qW); });
    // dirt: mud from physics, dented by hail and slams, wet from rain
    const U = ctx.U, wet = clamp((U.uWet.value - 0.3) * 1.3 + U.uRain.value * 1.2);
    S.dent = clamp(Math.max(S.dent, truck.damage * 0.85) + (truck.hail || 0) * dt * 0.02);
    du.uMud.value = clamp(truck.mud ?? 0.45); du.uDent.value = S.dent; du.uWetT.value = damp(du.uWetT.value, wet, 1.5, rdt); du.uDust.value = 0.30 * (1 - 0.7 * du.uWetT.value);
    wheels();
  }
  api.setView = (mode) => { S.mode = mode; const c = mode === 'cockpit'; cabTop.visible = !c; wiperG.visible = !c; };
  api.reset = () => { S.dent = 0; S.omega = 0; S.ant.forEach((s) => { s.x = s.z = s.vx = s.vz = 0; }); wheels(); };
  const contact = createContactShadow(ctx);
  api.update = (dt, rdt) => { frame(dt, rdt); contact.update(); };
  api.setQuality = (q) => { spot.visible = q.name !== 'LOW'; };
  return api;
}

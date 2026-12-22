// Farmsteads: barns, silos, windmills, farmhouses, sheds, corrals and bales assembled from the shared instanced pieces
// in debris.js, plus the destruction model that turns those very pieces into flying debris as the vortex arrives.
import * as THREE from 'three';
import { bakedParams, BAKED_DECODE } from '../render/bake.js';
import { patchStandard } from '../shaders/common.js';
import { makeRng, clamp } from '../core/math.js';
import { createDetail } from './farmDetail.js';
import { buildHouse } from './house.js';
import { createProps } from './farmProps.js';
import { createYard } from './farmYard.js';

const TAU = Math.PI * 2;
// Global scale on every failure threshold (m/s): the one knob for "how hard must it blow".
const FAIL_SCALE = 1.18;
// Nominal geometry sizes (x width, y thickness/height, z length) of the debris pool types used here.
const NOM = { panel: [0.889, 1, 2.6], gpanel: [0.889, 1, 2.6], plank: [0.14, 0.03, 2.4], beam: [0.15, 0.2, 4], strut: [0.05, 0.05, 1], wall: [2.4, 0.04, 1.2], shingle: [2.4, 0.04, 1.2], window: [1, 0.08, 1.4], bale: [1.4, 1.4, 1.2], sqbale: [0.46, 0.36, 0.92], slat: [0.22, 1, 1.5], steel: [1, 1, 1], wedge: [1.45, 1, 4.07] };
const PITCH = 0.82;                       // sheet pitch with a lap
const SILO_RC = 3.6 * Math.sin(Math.PI / 10) / (Math.PI / 10);

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const UP = [0, 1, 0];

export async function create(ctx) {
  const D = ctx.debris; if (!D) return null;
  const { layout, scene } = ctx, FARMS = layout.FARMS, terrainHeight = layout.terrainHeight;
  const tex = D.tex;
  const DT = createDetail(ctx, tex), PR = createProps(DT), YD = createYard(ctx, DT);
  const _m = new THREE.Matrix4(), _l = new THREE.Matrix4();

  // ------------------------------------------------------------------ build-time stores
  const pieces = [];       // {t, m, v, st, thr, role, x, y, z}
  const structs = [];      // structure records
  const windmills = [];
  const typeNames = Object.keys(D.pools);
  const typeIdx = Object.fromEntries(typeNames.map((n, i) => [n, i]));
  const stat = { concrete: { pos: [], nor: [], uv: [], col: [], idx: [] }, brick: { pos: [], nor: [], uv: [], col: [], idx: [] }, paint: { pos: [], nor: [], uv: [], col: [], idx: [] }, light: { pos: [], nor: [], uv: [], col: [], idx: [] } };

  /** Append a transformed copy of `geo` to a static mesh batch. Triplanar metric UVs keep textures square. */
  function addStatic(kind, geo, m4, color) {
    const acc = stat[kind], g = geo.index ? geo : geo, p = g.attributes.position, n = g.attributes.normal, base = acc.pos.length / 3;
    const v = new THREE.Vector3(), nn = new THREE.Vector3(), nm = new THREE.Matrix3().getNormalMatrix(m4);
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m4); nn.fromBufferAttribute(n, i).applyMatrix3(nm).normalize();
      acc.pos.push(v.x, v.y, v.z); acc.nor.push(nn.x, nn.y, nn.z); acc.col.push(color[0], color[1], color[2]);
      const ax = Math.abs(nn.x), ay = Math.abs(nn.y), az = Math.abs(nn.z);
      if (ay >= ax && ay >= az) acc.uv.push(v.x, v.z); else if (ax >= az) acc.uv.push(v.z, v.y); else acc.uv.push(v.x, v.y);
    }
    if (g.index) for (const i of g.index.array) acc.idx.push(i + base); else for (let i = 0; i < p.count; i++) acc.idx.push(i + base);
  }
  const boxG = new THREE.BoxGeometry(1, 1, 1), cylG = new THREE.CylinderGeometry(1, 1, 1, 24, 1);
  const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3(), _p3 = new THREE.Vector3();
  /** Static box in a structure's local frame. */
  function sbox(S, kind, c, size, yaw, color) {
    _e.set(0, yaw, 0); _q.setFromEuler(_e); _s.set(size[0], size[1], size[2]); _p3.set(c[0], c[1], c[2]);
    _l.compose(_p3, _q, _s); _m.multiplyMatrices(S.M, _l); addStatic(kind, boxG, _m, color);
  }
  function scyl(S, kind, c, r, h, color, rx = 0, rz = 0) {
    _e.set(rx, 0, rz); _q.setFromEuler(_e); _s.set(r, h, r); _p3.set(c[0], c[1], c[2]);
    _l.compose(_p3, _q, _s); _m.multiplyMatrices(S.M, _l); addStatic(kind, cylG, _m, color);
  }

  // ------------------------------------------------------------------ structure + piece helpers
  /** A structure: local frame (x right, y up, z back, origin at the footprint centre on the ground). */
  function newStruct(farm, rng, kind, a, b, yaw, size, opts = {}) {
    // farm-local (a toward the road, b lateral) -> world through the farm frame
    const F = farm.F, v = new THREE.Vector3(a, 0, b).applyMatrix4(F);
    const gy = Math.max(terrainHeight(v.x, v.z), ...(opts.corners || []).map(([cx, cz]) => { const w = new THREE.Vector3(a + cx, 0, b + cz).applyMatrix4(F); return terrainHeight(w.x, w.z); }));
    const M = new THREE.Matrix4().multiplyMatrices(F, new THREE.Matrix4().makeTranslation(a, 0, b).multiply(new THREE.Matrix4().makeRotationY(yaw)));
    M.elements[13] = gy - 0.02;
    const S = { id: structs.length, kind, rng, M, x: M.elements[12], z: M.elements[14], gy, size, first: pieces.length, n: 0, failed: 0, state: 0, active: false, t0: 0, tsweep: -1, cool: 0, hit: false, tough: opts.tough ?? 1, frame: null, prog: 0, peak: 0, plan: false, th: 0, om: 0, dx: 0, dz: 0, skew: 0, fall: 0, done: false, rack: -1, thrMin: 1e9, thrMax: 0, collider: null, minThr: 1e9, sweepT: 0, surge: 0, dust: 0, grit: 0, stir: false };
    structs.push(S); DT.setFarm(farm.i); DT.frame(M); DT.part(0); DT.lod(0); return S;
  }
  // Loose yard things go before and with the buildings, not after: scale on the thresholds the recipes give them
  const PROP_K = { bales: 0.66, corral: 0.74 };
  function endStruct(S) {
    S.n = pieces.length - S.first;
    const pk = PROP_K[S.kind]; if (pk) for (let i = S.first; i < pieces.length; i++) pieces[i].thr *= pk * (0.88 + 0.24 * hashf(i, S.id));
    S.stir = !!pk || S.kind === 'clutter';
    for (let i = S.first; i < pieces.length; i++) { const p = pieces[i]; if (p.thr < S.thrMin) S.thrMin = p.thr; if (p.thr > S.thrMax) S.thrMax = p.thr; }
    S.minThr = S.thrMin;
  }
  const T = (S, base, spread) => (base + S.rng() * spread) * S.tough * FAIL_SCALE;
  const V = (S, a, b) => [a, b, S.rng(), S.rng()];

  function addPiece(S, type, c, ex, ey, ez, sx, sy, sz, v, thr, role) {
    const e = _l.elements;
    e[0] = ex[0] * sx; e[1] = ex[1] * sx; e[2] = ex[2] * sx; e[3] = 0;
    e[4] = ey[0] * sy; e[5] = ey[1] * sy; e[6] = ey[2] * sy; e[7] = 0;
    e[8] = ez[0] * sz; e[9] = ez[1] * sz; e[10] = ez[2] * sz; e[11] = 0;
    e[12] = c[0]; e[13] = c[1]; e[14] = c[2]; e[15] = 1;
    _m.multiplyMatrices(S.M, _l);
    const m = new Float32Array(_m.elements);
    pieces.push({ t: type, m, v, st: S.id, thr, role, x: m[12], y: m[13], z: m[14], l: [c[0], c[1], c[2]] });
    return pieces.length - 1;
  }
  /** Linear member between two local points. w,h are the cross-section in metres. */
  function member(S, type, a, b, w, h, v, thr, role, up) {
    const d = sub(b, a), len = Math.hypot(d[0], d[1], d[2]); if (len < 1e-3) return -1;
    const ez = [d[0] / len, d[1] / len, d[2] / len], ref = up || (Math.abs(ez[1]) > 0.92 ? [1, 0, 0] : UP);
    const dd = ref[0] * ez[0] + ref[1] * ez[1] + ref[2] * ez[2];
    const ey = norm([ref[0] - dd * ez[0], ref[1] - dd * ez[1], ref[2] - dd * ez[2]]), ex = cross(ey, ez), n = NOM[type];
    return addPiece(S, type, lerp3(a, b, 0.5), ex, ey, ez, w / n[0], h / n[1], len / n[2], v, thr, role);
  }
  /** Flat sheet on a wall: outward normal (nx,nz); centre c; length along up. */
  function wallSheet(S, type, c, nx, nz, width, len, v, thr, role, lean = 0) {
    const ey = [nx, lean, nz], ez = [0, 1, 0], ex = [-nz, 0, nx], n = NOM[type];
    return addPiece(S, type, c, ex, norm(ey), ez, width / n[0], 1, len / n[2], v, thr, role);
  }
  /** Sheet on a sloping plane. dirUp points up the slope, along is the horizontal axis of the sheet, out hints the outward side. */
  function slopeSheet(S, type, c, dirUp, along, out, sx, sz, v, thr, role) {
    const ez = norm(dirUp); let ex = norm(along); let ey = cross(ez, ex);
    if (ey[0] * out[0] + ey[1] * out[1] + ey[2] * out[2] < 0) { ex = [-ex[0], -ex[1], -ex[2]]; ey = cross(ez, ex); }
    return addPiece(S, type, c, ex, ey, ez, sx, 1, sz, v, thr, role);
  }
  const rj = (S, a) => (S.rng() - 0.5) * 2 * a;
  /** Open a detail part whose hidden twin in a debris pool takes over the moment it is torn off. */
  function partTwin(S, type, c, ex, ey, ez, sx, sy, sz, v, thr, role) {
    const id = DT.newPart(), i = addPiece(S, type, c, ex, ey, ez, sx, sy, sz, v, thr, role);
    pieces[i].hidden = true; pieces[i].part = id; return id;
  }
  /** Open a detail part with no twin: when it fails it vanishes in dust and `spawn` = [type, count, [v0, v1], [sx, sy, sz]] flies instead. */
  function part(S, c, thr, role, spawn) {
    const id = DT.newPart(), w = DT.world(c);
    pieces.push({ t: null, m: null, v: null, st: S.id, thr, role, x: w[0], y: w[1], z: w[2], l: [c[0], c[1], c[2]], part: id, spawn }); return id;
  }
  const K = { DT, addPiece, member, partTwin, part, T };
  const hashf = (a, b) => { const q = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return q - Math.floor(q); };
  /** The diesel tank and the drums beside its stand are loose pooled pieces (they rock, slide and roll), not part of the static detail. */
  function fuelPieces(S, fs) {
    const tc = fs.tank;
    addPiece(S, 'ftank', [0, tc.y, 0], [1, 0, 0], UP, [0, 0, 1], 1, 1, 1, [tc.ci, tc.rust, hashf(S.id, 1), hashf(S.id, 2)], 50 * S.tough * FAIL_SCALE, 'tank');
    fs.drums.forEach((d, k) => addPiece(S, 'drum', [d.x, 0.435, d.z], [1, 0, 0], UP, [0, 0, 1], 1, 1, 1, [d.ci, d.rust, hashf(S.id, k + 3), hashf(S.id, k + 9)], (32 + 5 * k) * S.tough * FAIL_SCALE, 'drum'));
  }
  /** A small square bale, its length along local z before yaw. */
  function sqbale(S, x, y, z, yaw) { const c = Math.cos(yaw), s = Math.sin(yaw), r = S.rng; addPiece(S, 'sqbale', [x + rj(S, 0.02), y, z + rj(S, 0.02)], [c, 0, -s], UP, [s, 0, c], 1, 1, 1, [0, r() * 0.5, r(), r()], T(S, 72, 10), 'bale'); }

  // Boards are detail geometry in the building and plain pool planks once they fly. v is the pool's variation vector:
  // v[0] < 0 red paint, > 0 white, 0 bare; its size is how much paint is left.
  const RED = [0.135, 0.034, 0.027], WHT = [0.56, 0.55, 0.5];
  function boardLook(S, v) {
    const c = v[0] < 0 ? RED : v[0] > 0 ? WHT : [1, 1, 1], k = 1 - v[1] * 0.5;
    DT.col(c[0] * k, c[1] * k, c[2] * k, 1); DT.aux(S.rng() * 40, Math.abs(v[0]));
  }
  /** A vertical board standing on (x, y0, z) against a wall with outward normal (nx,nz); its top may be cut on the rake (yL at the -ex edge, yR at +ex). */
  function dboard(S, x, z, nx, nz, w, y0, yL, yR, v, thr, role, t = 0.025) {
    const ex = [-nz, 0, nx], len = Math.max(yL, yR) - y0, lean = rj(S, 0.006), out = rj(S, 0.004), h = w / 2, f = t / 2;
    partTwin(S, 'plank', [x, y0 + len / 2, z], ex, [nx, 0, nz], UP, w / 0.14, t / 0.03, len / 2.4, v, thr, role);
    const P = (a, y, d) => { const q = a + lean * (y - y0), e = d + out * (y - y0); return [x + ex[0] * q + nx * e, y, z + ex[2] * q + nz * e]; };
    boardLook(S, v); const sd = S.rng() * 3;
    DT.poly('bboard', [P(-h, y0, f), P(h, y0, f), P(h, yR, f), P(-h, yL, f)], [[0, y0 + sd], [1, y0 + sd], [1, yR + sd], [0, yL + sd]], [nx, 0, nz], [-0.013, 0.013, 0.013, -0.013]);
    for (const sg of [-1, 1]) { const yy = sg < 0 ? yL : yR; DT.poly('bboard', [P(sg * h, y0, -f), P(sg * h, y0, f), P(sg * h, yy, f), P(sg * h, yy, -f)], [[0.4, y0], [0.55, y0], [0.55, yy], [0.4, yy]], [sg * ex[0], 0, sg * ex[2]], [-sg * t, 0, 0, -sg * t]); }
    DT.poly('bboard', [P(-h, yL, f), P(h, yR, f), P(h, yR, -f), P(-h, yL, -f)], [[0, 0], [1, 0], [1, 0.03], [0, 0.03]], [0, 1, 0]);
    // the inside face never saw paint
    DT.aux(S.rng() * 40, 0); DT.col(0.8, 0.78, 0.74, 0.7);
    DT.poly('bboard', [P(-h, y0, -f), P(h, y0, -f), P(h, yR, -f), P(-h, yL, -f)], [[0, y0 + sd + 3], [1, y0 + sd + 3], [1, yR + sd + 3], [0, yL + sd + 3]], [-nx, 0, -nz], [0.013, -0.013, -0.013, 0.013]);
  }
  const vboard = (S, c, nx, nz, w, len, v, thr, role, t) => dboard(S, c[0], c[2], nx, nz, w, c[1] - len / 2, c[1] + len / 2, c[1] + len / 2, v, thr, role, t);
  /** A board lying along a→b flat against a surface with outward normal n (face out). */
  function fboard(S, a, b, n, w, v, thr, role, t = 0.025) {
    const d = sub(b, a), len = Math.hypot(d[0], d[1], d[2]), ez = [d[0] / len, d[1] / len, d[2] / len];
    const k = n[0] * ez[0] + n[1] * ez[1] + n[2] * ez[2], ey = norm([n[0] - k * ez[0], n[1] - k * ez[1], n[2] - k * ez[2]]), ex = cross(ey, ez);
    partTwin(S, 'plank', lerp3(a, b, 0.5), ex, ey, ez, w / 0.14, t / 0.03, len / 2.4, v, thr, role);
    boardLook(S, v); DT.bar('bboard', a, b, w, t, { up: ey, uk: [1 / w, 1], uo: [0, S.rng() * 3] });
  }

  // ------------------------------------------------------------------ BARN
  // A timber frame under vertical board siding that was last painted oxide red a generation ago, on a limestone
  // footing, with a tin roof. Every board is its own piece, so the wind takes the wall apart a board at a time.
  function barn(S, o) {
    const { W, L, He, Hr } = o, rng = S.rng, R = (a, b) => a + rng() * (b - a);
    const prof = o.gambrel ? [[W / 2, He], [W * 0.35, He + (Hr - He) * 0.66], [0, Hr]] : [[W / 2, He], [0, Hr]];
    const ytop = (ax) => { for (let k = 0; k < prof.length - 1; k++) { const [x0, y0] = prof[k], [x1, y1] = prof[k + 1]; if (ax <= x0 + 1e-6 && ax >= x1 - 1e-6) return y0 + (y1 - y0) * ((x0 - ax) / (x0 - x1)); } return He; };
    const nb = Math.max(3, Math.round(L / 3)), dz = L / nb, zk = (k) => -L / 2 + k * dz;
    const wood = (a) => [a, 0.15 + rng() * 0.35, rng(), rng()];
    const FT = 0.5, GO = 0.32;                                    // footing height, gable overhang of the roof
    const DW = 2.4, DH = 4.3, LW = 0.95, L0 = Math.min(5.3, He + 0.3), L1 = L0 + 1.9;   // door half-width and height, loft door
    // ---- frame: posts, plates, ties, rafters, purlins, girts, braces
    for (let k = 0; k <= nb; k++) {
      for (const s of [-1, 1]) {
        member(S, 'beam', [s * W / 2, FT - 0.05, zk(k)], [s * W / 2, He, zk(k)], 0.2, 0.2, wood(0), T(S, 80, 12), 'post');
        let prev = [s * W / 2, He];
        for (let j = 1; j < prof.length; j++) { const q = prof[j]; member(S, 'beam', [prev[0], prev[1], zk(k)], [s * q[0], q[1], zk(k)], 0.12, 0.2, wood(0), T(S, 76, 12), 'rafter'); prev = [s * q[0], q[1]]; }
        member(S, 'beam', [s * W / 2, He - 1.5, zk(k)], [s * (W / 2 - 1.5), He, zk(k)], 0.1, 0.14, wood(0), T(S, 76, 10), 'brace');
      }
      member(S, 'beam', [-W / 2, He, zk(k)], [0, He, zk(k)], 0.12, 0.22, wood(0), T(S, 78, 10), 'tie');
      member(S, 'beam', [0, He, zk(k)], [W / 2, He, zk(k)], 0.12, 0.22, wood(0), T(S, 78, 10), 'tie');
      if (o.gambrel && k % 2 === 0) member(S, 'beam', [-prof[1][0], prof[1][1], zk(k)], [prof[1][0], prof[1][1], zk(k)], 0.1, 0.18, wood(0), T(S, 74, 10), 'tie');
    }
    for (const x of [-W / 4, W / 4]) for (const z of [-L / 2, L / 2]) member(S, 'beam', [x, FT - 0.05, z], [x, ytop(Math.abs(x)) - 0.2, z], 0.14, 0.14, wood(0), T(S, 78, 12), 'post');
    for (const x of [-DW - 0.1, DW + 0.1]) member(S, 'beam', [x, 0.1, -L / 2], [x, DH + 0.2, -L / 2], 0.16, 0.16, wood(0), T(S, 78, 12), 'post');
    const nseg = Math.round(L / 4.5), sl = L / nseg;
    for (let j = 0; j < nseg; j++) {
      const z0 = -L / 2 + j * sl, z1 = z0 + sl;
      member(S, 'beam', [0, Hr - 0.1, z0], [0, Hr - 0.1, z1], 0.12, 0.22, wood(0), T(S, 74, 10), 'ridge');
      for (const s of [-1, 1]) {
        member(S, 'beam', [s * W / 2, He, z0], [s * W / 2, He, z1], 0.14, 0.2, wood(0), T(S, 78, 10), 'plate');
        member(S, 'beam', [s * W / 2, FT + 0.06, z0], [s * W / 2, FT + 0.06, z1], 0.18, 0.14, wood(0), T(S, 84, 8), 'plate');
        for (let p = 0; p < prof.length - 1; p++) for (const t of [0.5, 1]) {
          const a = lerp3([prof[p][0] * s, prof[p][1], 0], [prof[p + 1][0] * s, prof[p + 1][1], 0], t);
          if (t === 1 && p === prof.length - 2) continue;
          member(S, 'beam', [a[0], a[1] + 0.08, z0], [a[0], a[1] + 0.08, z1], 0.1, 0.1, wood(0), T(S, 70, 12), 'purlin');
        }
        for (const y of [1.6, 2.9, 4.1]) if (y < He - 0.3) member(S, 'beam', [s * W / 2, y, z0], [s * W / 2, y, z1], 0.1, 0.14, wood(0), T(S, 72, 14), 'girt');
      }
    }
    for (const z of [-L / 2, L / 2]) for (const y of [1.6, 2.9, 4.1, He + (Hr - He) * 0.4]) for (let j = 0; j < 3; j++) {
      const x0 = -W / 2 + j * W / 3, x1 = x0 + W / 3, yy = Math.min(y, ytop(Math.max(Math.abs(x0), Math.abs(x1))) - 0.3);
      if (z < 0 && j === 1 && y < DH + 0.2) continue;                  // door opening
      member(S, 'beam', [x0, yy, z], [x1, yy, z], 0.1, 0.14, wood(0), T(S, 72, 14), 'girt');
    }
    member(S, 'beam', [-DW - 0.2, DH + 0.28, -L / 2], [DW + 0.2, DH + 0.28, -L / 2], 0.16, 0.24, wood(0), T(S, 76, 10), 'beam');

    // ---- board skin
    const paint = () => -clamp(0.66 - o.fade * 0.45 + rj(S, 0.13), 0.12, 0.9), bv = (dark = 0) => [paint(), 0.08 + rng() * 0.22 + dark, rng(), rng()];
    const white = () => [clamp(0.75 - o.fade * 0.3 + rj(S, 0.1), 0.3, 1), 0.05 + rng() * 0.15, rng(), rng()];
    const BP = 0.2, wins = o.gambrel || L > 15 ? [-L / 4, L / 4] : [0], WY0 = 2.0, WY1 = 2.75, WH = 0.42;
    for (const s of [-1, 1]) {
      const x = s * (W / 2 + 0.115), n = Math.round(L / BP), pitch = L / n;
      for (let k = 0; k < n; k++) {
        const z = -L / 2 + (k + 0.5) * pitch, w = pitch - 0.004 - rng() * 0.012;
        if (rng() < o.miss) continue;
        const inWin = wins.some((wz) => Math.abs(z - wz) < WH);
        const y0 = FT + 0.03 + (rng() < 0.12 ? rng() * 0.25 : 0) + rng() * 0.03, y1 = He + 0.12 + rng() * 0.03;
        if (inWin) { vboard(S, [x, (y0 + WY0) / 2, z], s, 0, w, WY0 - y0, bv(0.05), T(S, 58, 12), 'wall'); vboard(S, [x, (WY1 + y1) / 2, z], s, 0, w, y1 - WY1, bv(), T(S, 56, 12), 'wall'); }
        else vboard(S, [x + s * 0.004 * (k % 2), (y0 + y1) / 2, z], s, 0, w, y1 - y0, bv(), T(S, 58, 12), 'wall');
      }
      // six-light barn sash, white frame, dusty glass
      for (const wz of wins) {
        DT.lod(0); part(S, [x, (WY0 + WY1) / 2, wz], T(S, 56, 10), 'window', ['plank', 2, [1, 0.2], [0.4, 1, 0.35]]);
        DT.col(1, 1, 1, 0.8); DT.aux(rng() * 50, 0.6, 0.1);
        for (const sg of [-1, 1]) { DT.box('trim', [x, (WY0 + WY1) / 2, wz + sg * (WH - 0.035)], [0.05, WY1 - WY0, 0.07]); DT.box('trim', [x, sg > 0 ? WY1 - 0.035 : WY0 + 0.035, wz], [0.05, 0.07, 2 * WH - 0.14], { grain: 2 }); }
        DT.lod(1); DT.box('trim', [x - s * 0.01, (WY0 + WY1) / 2, wz], [0.03, 0.025, 2 * WH - 0.14], { grain: 2 }); for (const sg of [-1, 1]) DT.box('trim', [x - s * 0.01, (WY0 + WY1) / 2, wz + sg * (WH - 0.07) / 3], [0.03, WY1 - WY0 - 0.14, 0.025]);
        DT.lod(0); DT.col(1, 1, 1, 1); DT.aux(2 * WH, WY1 - WY0, rng() * 50, 0);
        DT.rect('glass', [x - s * 0.02, WY0, wz - s * WH], [0, 0, s], UP, 0.07, 2 * WH - 0.07, 0.07, WY1 - WY0 - 0.07, [s, 0, 0]);
      }
      for (const sz of [-1, 1]) { vboard(S, [x + s * 0.022, (FT + He) / 2 + 0.08, sz * (L / 2 + 0.03)], s, 0, 0.15, He - FT + 0.1, white(), T(S, 60, 10), 'trim'); }
    }
    for (const sz of [-1, 1]) {
      const z = sz * (L / 2 + 0.115), n = Math.round(W / BP), pitch = W / n;
      for (let k = 0; k < n; k++) {
        const xc = -W / 2 + (k + 0.5) * pitch, ax = Math.abs(xc), w = pitch - 0.004 - rng() * 0.012;
        // tops are cut on the rake: the -ex edge of a board on this wall is at xc + sz*w/2
        const tl = ytop(Math.min(W / 2, Math.abs(xc + sz * w / 2))) + 0.04, tr = ytop(Math.min(W / 2, Math.abs(xc - sz * w / 2))) + 0.04, top = Math.max(tl, tr);
        const y0 = FT + 0.03 + (rng() < 0.12 ? rng() * 0.25 : 0) + rng() * 0.03;
        const seg = (a, b, dz2 = 0, raked = false) => { if (b - a > 0.15 && rng() >= o.miss) dboard(S, xc, z + sz * dz2, 0, sz, w, a, raked ? tl : b, raked ? tr : b, bv(), T(S, 60, 12) - (a > He ? 3 : 0), 'gable'); };
        const lowTop = Math.min(He + 0.1, top), lowRaked = top <= He + 0.3;
        if (!(sz < 0 && ax < DW)) seg(y0, lowTop, 0, lowRaked);
        if (top > He + 0.3) {
          // gable boards lap over the wall boards at the plate
          if (sz < 0 && ax < DW && lowTop > DH + 0.25) seg(DH + 0.18, lowTop);
          if (sz < 0 && ax < LW) { seg(He + 0.02, L0 - 0.02, 0.027); seg(L1 + 0.02, top, 0.027, true); } else seg(He + 0.02, top, 0.027, true);
        } else if (sz < 0 && ax < DW) seg(DH + 0.18, top, 0, true);
      }
      for (const sx of [-1, 1]) vboard(S, [sx * (W / 2 + 0.03), (FT + He) / 2 + 0.08, z + sz * 0.022], 0, sz, 0.15, He - FT + 0.1, white(), T(S, 60, 10), 'trim');
      // drip board where the gable laps the wall, and rake boards under the tin
      if (Hr - He > 1) fboard(S, [-W / 2 - 0.05, He + 0.02, z + sz * 0.05], [W / 2 + 0.05, He + 0.02, z + sz * 0.05], [0, 0, sz], 0.12, white(), T(S, 58, 10), 'trim');
      for (const s of [-1, 1]) for (let p = 0; p < prof.length - 1; p++) {
        const a = [s * prof[p][0], prof[p][1] - 0.02, z + sz * (GO - 0.13)], b = [s * prof[p + 1][0], prof[p + 1][1] - 0.02, z + sz * (GO - 0.13)];
        fboard(S, a, b, [0, 0, sz], 0.19, white(), T(S, 54, 10), 'trim');
        fboard(S, [a[0], a[1] + 0.02, sz * (L / 2 + 0.14)], [b[0], b[1] + 0.02, sz * (L / 2 + 0.14)], [0, 0, sz], 0.2, white(), T(S, 56, 10), 'trim');
      }
    }
    // ---- tin roof: full-length sheets, overhanging eaves and gables, a ridge roll on top
    const tin = o.tin || 'gpanel';
    for (let p = 0; p < prof.length - 1; p++) {
      const [x0, y0] = prof[p], [x1, y1] = prof[p + 1];
      for (const s of [-1, 1]) {
        const P0 = [s * x0, y0, 0], P1 = [s * x1, y1, 0], dirUp = norm(sub(P1, P0)), segLen = Math.hypot(x0 - x1, y1 - y0);
        const nOut = norm(cross(dirUp, [0, 0, s])), cnt = Math.round((L + 2 * GO) / PITCH), ext = p === 0 ? 0.42 : 0.12;
        for (let k = 0; k < cnt; k++) {
          const zc = -L / 2 - GO + (k + 0.5) * (L + 2 * GO) / cnt;
          if (S.rng() < o.miss * 1.6) continue;
          const mid = lerp3(P0, P1, 0.5), edge = k === 0 || k === cnt - 1 || p === prof.length - 2;
          const rust = clamp(o.rust * (0.5 + S.rng() * 1.0) + 0.06, 0, 1), lift = 0.14 + 0.012 * (k % 2) + (p ? 0.012 : 0);
          const c = [mid[0] + nOut[0] * lift - dirUp[0] * ext * 0.5, mid[1] + nOut[1] * lift - dirUp[1] * ext * 0.5, zc + rj(S, 0.008)];
          slopeSheet(S, tin, c, dirUp, [0, 0, 1], nOut, ((L + 2 * GO) / cnt + 0.07) / 0.889, (segLen + ext + 0.1) / 2.6, tin === 'gpanel' ? V(S, 0, rust) : V(S, o.fade, rust), T(S, 46, 14) - (edge ? 4 : 0) - (p === 0 ? 0 : 2), 'roof');
        }
      }
    }
    DT.lod(0);
    { const n = Math.round((L + 2 * GO) / 3), yr = Hr + 0.17 + (prof.length > 2 ? 0.0 : 0.02);
      for (let k = 0; k < n; k++) {
        const z0 = -L / 2 - GO + k * (L + 2 * GO) / n, z1 = z0 + (L + 2 * GO) / n + 0.04;
        part(S, [0, yr, (z0 + z1) / 2], T(S, 44, 10), 'roof', ['scrap', 1, [0, 0.5], [0.5, 1, 1.4]]);
        DT.col(0.38, 0.39, 0.39, 1); DT.aux(0.5, 0.85, 0.25 + o.rust * 0.6);
        DT.tube('metal', [0, yr - 0.06, z0], [0, yr - 0.06 + rj(S, 0.01), z1], 0.1, { seg: 6, arc: [0.15, Math.PI - 0.15], up: [0, 1, 0] });
        const dn = norm([prof[prof.length - 2][0], -(Hr - prof[prof.length - 2][1]), 0]);
        for (const s of [-1, 1]) DT.poly('metal', [[s * 0.09, yr - 0.02, z0], [s * 0.09, yr - 0.02, z1], [s * (0.09 + dn[0] * 0.2), yr - 0.02 + dn[1] * 0.2, z1], [s * (0.09 + dn[0] * 0.2), yr - 0.02 + dn[1] * 0.2, z0]], [[0, 0], [0, z1 - z0], [0.2, z1 - z0], [0.2, 0]], [s * 0.3, 1, 0]);
      }
    }
    // ---- doors: two sliding leaves hung from a steel track, one rolled back
    const front = -L / 2 - 0.2;
    const leaf = (cx, zo) => {
      const z = front - zo, n = 12;
      for (let i = 0; i < n; i++) vboard(S, [cx - DW / 2 + (i + 0.5) * (DW / n), 0.22 + DH / 2, z], 0, -1, DW / n - 0.006, DH, bv(), T(S, 56, 12), 'door');
      const tv = () => white();
      for (const y of [0.3, DH * 0.5 + 0.2, DH + 0.12]) fboard(S, [cx - DW / 2, y, z - 0.028], [cx + DW / 2, y, z - 0.028], [0, 0, -1], 0.15, tv(), T(S, 58, 10), 'door');
      for (const sx of [-1, 1]) vboard(S, [cx + sx * (DW / 2 - 0.075), 0.2 + DH / 2, z - 0.028], 0, -1, 0.15, DH - 0.16, tv(), T(S, 58, 10), 'door');
      for (const [ya, yb] of [[0.38, DH * 0.5 + 0.12], [DH * 0.5 + 0.28, DH + 0.04]]) { fboard(S, [cx - DW / 2 + 0.15, ya, z - 0.03], [cx + DW / 2 - 0.15, yb, z - 0.03], [0, 0, -1], 0.14, tv(), T(S, 58, 10), 'door'); fboard(S, [cx - DW / 2 + 0.15, yb, z - 0.032], [cx + DW / 2 - 0.15, ya, z - 0.032], [0, 0, -1], 0.14, tv(), T(S, 58, 10), 'door'); }
      // hangers
      DT.lod(1); part(S, [cx, DH + 0.3, z], T(S, 60, 6), 'door', null); DT.col(0.1, 0.09, 0.085, 1); DT.aux(0.7, 0.6, 0.6);
      for (const sx of [-1, 1]) { DT.box('metal', [cx + sx * DW * 0.3, DH + 0.3, z - 0.05], [0.07, 0.34, 0.012]); DT.tube('metal', [cx + sx * DW * 0.3, DH + 0.5, z - 0.09], [cx + sx * DW * 0.3, DH + 0.5, z - 0.04], 0.05, { seg: 8, caps: [true, true] }); }
      DT.lod(0);
    };
    const openX = -DW - 0.25 - rng() * 0.5;
    leaf(DW / 2 + 0.02, 0); leaf(openX, 0.07);
    part(S, [0, DH + 0.55, front], T(S, 62, 10), 'track', ['strut', 2, [0, 0.6], [1.5, 1.5, 2.5]]);
    DT.col(0.12, 0.105, 0.095, 1); DT.aux(0.7, 0.6, 0.6);
    DT.box('metal', [openX / 2 + DW / 4 + 0.3, DH + 0.56, front - 0.06], [Math.abs(openX) + DW * 1.5 + 0.6, 0.07, 0.07], { grain: 0 });
    fboard(S, [openX - DW / 2 - 0.1, DH + 0.68, front - 0.07], [DW + 0.2, DH + 0.68, front - 0.07], [0, 0.5, -1], 0.2, white(), T(S, 58, 10), 'trim');
    // ---- hay door, and on a gambrel barn the hood over it with its track beam and pulley
    if (Hr - L1 > 0.6) {
      const zf = -L / 2 - 0.115 - 0.06;
      for (let i = 0; i < 9; i++) vboard(S, [-LW + (i + 0.5) * (2 * LW / 9), (L0 + L1) / 2, zf + 0.03], 0, -1, 2 * LW / 9 - 0.006, L1 - L0 - 0.04, bv(0.05), T(S, 54, 10), 'door');
      for (const y of [L0 - 0.05, L1 + 0.05]) fboard(S, [-LW - 0.16, y, zf], [LW + 0.16, y, zf], [0, 0, -1], 0.15, white(), T(S, 56, 10), 'trim');
      for (const sx of [-1, 1]) fboard(S, [sx * (LW + 0.08), L0 - 0.1, zf], [sx * (LW + 0.08), L1 + 0.1, zf], [0, 0, -1], 0.15, white(), T(S, 56, 10), 'trim');
      fboard(S, [-LW + 0.1, L0 + 0.1, zf - 0.004], [LW - 0.1, L1 - 0.1, zf - 0.004], [0, 0, -1], 0.13, white(), T(S, 56, 8), 'door');
      fboard(S, [-LW + 0.1, L1 - 0.1, zf - 0.008], [LW - 0.1, L0 + 0.1, zf - 0.008], [0, 0, -1], 0.13, white(), T(S, 56, 8), 'door');
    }
    if (o.gambrel) {
      const zG = -L / 2 - GO, HL = 1.7, zT = zG - HL, xb = prof[1][0], yb = prof[1][1], ry = Hr + 0.14, by = yb + 0.14;
      member(S, 'beam', [0, Hr - 0.32, -L / 2 + 2.5], [0, Hr - 0.32, zT + 0.15], 0.14, 0.2, wood(0), T(S, 70, 8), 'beam');
      for (const s of [-1, 1]) {
        const up = norm([-s * xb, ry - by, 0]), nO = norm(cross(up, [0, 0, s])), slen = Math.hypot(xb, ry - by);
        DT.lod(0);
        partTwin(S, 'gpanel', [s * xb * 0.3, ry - (ry - by) * 0.3, zG - HL * 0.3], [0, 0, 1], nO, up, HL * 0.7 / 0.889, 1, slen * 0.6 / 2.6, V(S, 0, clamp(o.rust * 1.2, 0, 1)), T(S, 44, 8), 'roof');
        DT.col(0.4, 0.41, 0.41, 1); DT.aux(0.45, 0.85, 0.2 + o.rust * 0.7);
        // corrugated triangle: the roof plane carried forward and cut back to the ridge
        const nu = Math.round(HL * 9 * 4);
        DT.surf('metal', nu, 1, (u, v, out) => {
          const a = u * HL, b = v * slen * (1 - u * 0.985), h = 0.0125 * Math.cos(a * 9 * TAU);
          out[0] = s * b * xb / slen + nO[0] * h; out[1] = ry - b * (ry - by) / slen + nO[1] * h; out[2] = zG - a; out[3] = a; out[4] = b;
        }, nO);
      }
      DT.lod(1); part(S, [0, Hr - 0.5, zT + 0.3], T(S, 60, 6), 'beam', null); DT.col(0.1, 0.09, 0.08, 1); DT.aux(0.7, 0.6, 0.7);
      DT.tube('metal', [-0.04, Hr - 0.62, zT + 0.3], [0.04, Hr - 0.62, zT + 0.3], 0.11, { seg: 10, caps: [true, true] }); DT.box('metal', [0, Hr - 0.5, zT + 0.3], [0.03, 0.2, 0.05]);
      DT.lod(0);
    }
    // ---- cupola: louvred box under a little hipped tin cap
    if (o.cupola) {
      const cy = Hr + 0.05, cw = 0.6, ch = 1.15;
      part(S, [0, cy + 0.6, 0], T(S, 62, 8), 'cupola', ['plank', 6, [1, 0.25], [0.8, 1, 0.45]]);
      DT.aux(rng() * 30, 0.55, 0.1); DT.col(1, 1, 1, 1);
      for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ex = [-nz, 0, nx], q = (a, y, d = 0) => [nx * (cw + d) + ex[0] * a, cy + y, nz * (cw + d) + ex[2] * a];
        DT.col(1, 1, 1, 1);
        DT.poly('trim', [q(-cw, -0.35), q(cw, -0.35), q(cw, 0.32), q(-cw, 0.32)], [[0, 0], [2 * cw, 0], [2 * cw, 0.67], [0, 0.67]], [nx, 0, nz]);
        for (const sg of [-1, 1]) DT.poly('trim', [q(sg * cw, 0.32), q(sg * (cw - 0.13), 0.32), q(sg * (cw - 0.13), ch), q(sg * cw, ch)], [[0, 0], [0.13, 0], [0.13, ch], [0, ch]], [nx, 0, nz]);
        DT.poly('trim', [q(-cw, ch - 0.1), q(cw, ch - 0.1), q(cw, ch), q(-cw, ch)], [[0, 0], [0, 2 * cw], [0.1, 2 * cw], [0.1, 0]], [nx, 0, nz]);
        DT.col(0.03, 0.03, 0.03, 1); DT.poly('trim', [q(-cw + 0.13, 0.32, -0.08), q(cw - 0.13, 0.32, -0.08), q(cw - 0.13, ch - 0.1, -0.08), q(-cw + 0.13, ch - 0.1, -0.08)], [[0, 0], [1, 0], [1, 1], [0, 1]], [nx, 0, nz]);
        DT.lod(1); DT.col(0.9, 0.9, 0.9, 0.8);
        for (let k = 0; k < 6; k++) { const y = 0.36 + k * 0.105; DT.poly('trim', [q(-cw + 0.13, y, -0.07), q(cw - 0.13, y, -0.07), q(cw - 0.13, y + 0.075, -0.005), q(-cw + 0.13, y + 0.075, -0.005)], [[0, 0], [0, 1], [0.1, 1], [0.1, 0]], [nx, 0.6, nz]); }
        DT.lod(0);
      }
      part(S, [0, cy + ch + 0.3, 0], T(S, 54, 8), 'cupola', ['scrap', 2, [0, 0.4], [0.9, 1, 0.9]]);
      DT.col(0.38, 0.39, 0.39, 1); DT.aux(0.45, 0.85, 0.3 + o.rust * 0.5);
      const ov = cw + 0.2, apex = [0, cy + ch + 0.62, 0];
      for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const ex = [-nz, 0, nx]; DT.poly('metal', [[nx * ov - ex[0] * ov, cy + ch - 0.04, nz * ov - ex[2] * ov], [nx * ov + ex[0] * ov, cy + ch - 0.04, nz * ov + ex[2] * ov], apex], [[0, 0], [2 * ov, 0], [ov, 1]], [nx, 1, nz]); }
      DT.poly('metal', [[-ov, cy + ch - 0.04, -ov], [ov, cy + ch - 0.04, -ov], [ov, cy + ch - 0.04, ov], [-ov, cy + ch - 0.04, ov]], [[0, 0], [1, 0], [1, 1], [0, 1]], [0, -1, 0]);
      DT.lod(1); DT.col(0.12, 0.11, 0.1, 1); DT.aux(0.6, 0.7, 0.5);
      DT.tube('metal', apex, [0, apex[1] + 1.1, 0], 0.012, { seg: 5 }); DT.lathe('metal', [0, apex[1] + 0.25, 0], UP, [[0, 0], [0.06, 0.05], [0, 0.1]], { seg: 8 });
      const wa = rng() * TAU, wc = Math.cos(wa), ws = Math.sin(wa);
      DT.bar('metal', [-wc * 0.4, apex[1] + 0.95, -ws * 0.4], [wc * 0.4, apex[1] + 0.95, ws * 0.4], 0.012, 0.012);
      DT.poly('metal', [[wc * 0.4, apex[1] + 0.95, ws * 0.4], [wc * 0.25, apex[1] + 1.03, ws * 0.25], [wc * 0.25, apex[1] + 0.87, ws * 0.25]], [[0, 0], [0.1, 0], [0.1, 0.1]]);
      DT.poly('metal', [[-wc * 0.25, apex[1] + 0.95, -ws * 0.25], [-wc * 0.48, apex[1] + 1.06, -ws * 0.48], [-wc * 0.48, apex[1] + 0.84, -ws * 0.48]], [[0, 0], [0.1, 0], [0.1, 0.1]]);
      DT.lod(0);
    }
    // ---- loft floor over the tie beams, bales below and above
    if (o.gambrel) {
      DT.lod(0);
      DT.col(0.42, 0.37, 0.3, 0.5); DT.aux(rng() * 9, 1);
      DT.panels('board', { O: [0, He + 0.13, 0], ex: [1, 0, 0], ey: [0, 0, 1], n: UP }, [[-W / 2 + 0.15, -L / 2 + 3.2], [W / 2 - 0.15, -L / 2 + 3.2], [W / 2 - 0.15, L / 2 - 0.15], [-W / 2 + 0.15, L / 2 - 0.15]], 3, 3, [], [0, 0],
        (c) => part(S, [c.sc, He + 0.13, c.tc], T(S, 74, 8), 'floor', ['plank', 3, [0, 0.4], [1, 1, 1]]), [1 / 0.2, 1]);
      for (let i = 0; i < 14; i++) sqbale(S, -1.6 + (i % 4) * 0.96, He + 0.33 + (i > 7 ? 0.365 : 0), -L / 2 + 4.2 + (Math.floor(i / 4) % 2) * 0.5, Math.PI / 2 + rj(S, 0.06));
    }
    // stacked on the floor behind the closed leaf, every other course turned to bind the stack
    for (let j = 0; j < 4; j++) for (let i = 0; i < o.bales * 2; i++) {
      const cols = 4, r = Math.floor(i / cols), c = i % cols; if (j === 3 && rng() < 0.45) continue;
      if (j % 2) sqbale(S, 2.75 + (c % 2) * 0.95, 0.26 + j * 0.365, -L / 2 + 3.4 + r * 0.95 + Math.floor(c / 2) * 0.47, Math.PI / 2 + rj(S, 0.05)); else sqbale(S, 2.5 + c * 0.475, 0.26 + j * 0.365, -L / 2 + 3.6 + r * 0.95, rj(S, 0.05));
    }
    // ---- limestone footing, a dirt floor, a worn concrete apron at the door
    DT.lod(0); DT.part(0); DT.col(1, 1, 1, 1); DT.aux(0, 0);
    for (const s of [-1, 1]) DT.box('stone', [s * (W / 2 + 0.02), (FT - 0.7) / 2, 0], [0.34, FT + 0.7, L + 0.38], { grain: 1, uo: [R(0, 5), 0] });
    DT.box('stone', [0, (FT - 0.7) / 2, L / 2 + 0.02], [W - 0.3, FT + 0.7, 0.34], { grain: 1, uo: [R(0, 5), 0] });
    for (const s of [-1, 1]) DT.box('stone', [s * (W / 4 + DW / 2 + 0.05), (FT - 0.7) / 2, -L / 2 - 0.02], [W / 2 - DW - 0.4, FT + 0.7, 0.34], { grain: 1, uo: [R(0, 5), 0] });
    DT.col(0.42, 0.34, 0.25, 0.6); DT.box('concrete', [0, -0.3, 0], [W - 0.3, 0.76, L - 0.3], { skip: 'y-' });
    DT.col(0.85, 0.83, 0.78, 1); DT.box('concrete', [0, -0.27, -L / 2 - 1.3], [2 * DW + 0.6, 0.72, 2.6], { rot: [0.035, 0, 0], skip: 'y-' });
  }

  // ------------------------------------------------------------------ SILO
  function silo(S, o) {
    const s = o.s, nr = o.rings, rng = S.rng, rh = 1.1 * s, base = 0.4;
    sbox(S, 'concrete', [0, 0.12, 0], [8.4 * s, 0.5, 8.4 * s], 0, [0.6, 0.58, 0.54]);
    scyl(S, 'concrete', [0, 0.14, 0], 4.45 * s, 0.56, [0.6, 0.58, 0.54]);
    const topY = base + nr * rh;
    for (let k = 0; k < nr; k++) {
      const thrK = 64 + (nr - 1 - k) * 2.3 * (9 / nr);
      // a bin is one batch of sheets: the whole shell weathers alike, and only the odd replaced sheet stands out
      const ringV = k === 0 ? (S.binV = [rng(), rng()]) : S.binV;
      for (let i = 0; i < 10; i++) {
        const th = (i + 0.5 * (k % 2)) * (TAU / 10), ox = Math.sin(th), oz = Math.cos(th);
        const ex = [oz, 0, -ox], ey = UP, ez = [ox, 0, oz], rr = SILO_RC * s;
        const own = rng() < 0.1;
        addPiece(S, 'steel', [ox * rr, base + (k + 0.5) * rh, oz * rr], ex, ey, ez, s, s, s, [0, clamp(o.rust * (0.6 + rng()), 0, 1), own ? rng() : ringV[0], own ? rng() : ringV[1]], T(S, thrK, 6), 'ring');
      }
    }
    // vertical stiffener channels: every second seam, two rings per piece
    for (let k = 0; k < nr; k += 2) for (let i = 0; i < 10; i++) {
      const th = (i + 0.5 * (k % 2) + 0.5) * (TAU / 10), ox = Math.sin(th), oz = Math.cos(th), r = 3.66 * s;
      const y1 = Math.min(topY, base + (k + 2) * rh);
      member(S, 'strut', [ox * r, base + k * rh, oz * r], [ox * r, y1, oz * r], 0.1, 0.07, V(S, 0, 0.1 + rng() * 0.3), T(S, 70 + (nr - k) * 1.5, 8), 'stiff');
    }
    // ladder up one side
    const la = o.ladder, lx = Math.sin(la), lz = Math.cos(la), lr = 3.72 * s;
    for (const off of [-0.2, 0.2]) {
      for (let y = base; y < topY - 0.2; y += 2.2) {
        const y1 = Math.min(topY - 0.1, y + 2.2);
        member(S, 'strut', [lx * lr - lz * off, y, lz * lr + lx * off], [lx * lr - lz * off, y1, lz * lr + lx * off], 0.045, 0.045, V(S, 0, 0.35), T(S, 58, 8), 'ladder');
      }
    }
    for (let y = base + 0.5; y < topY - 0.2; y += 0.3) member(S, 'strut', [lx * lr - lz * 0.2, y, lz * lr + lx * 0.2], [lx * lr + lz * 0.2, y, lz * lr - lx * 0.2], 0.035, 0.035, V(S, 0, 0.3), T(S, 58, 8), 'ladder');
    // access door
    wallSheet(S, 'gpanel', [Math.sin(la + 0.9) * 3.7 * s, base + 1.2, Math.cos(la + 0.9) * 3.7 * s], Math.sin(la + 0.9), Math.cos(la + 0.9), 0.6, 0.9, V(S, 0, 0.5), T(S, 62, 8), 'door');
    // conical roof of radial panels
    const run = 3.72 * s, rise = 1.65 * s;
    for (let i = 0; i < 16; i++) {
      const th = (i + 0.5) * (TAU / 16), o3 = [Math.sin(th), 0, Math.cos(th)], t3 = [Math.cos(th), 0, -Math.sin(th)];
      const ez = norm([o3[0] * run, -rise, o3[2] * run]);
      const ey = cross(ez, t3), c = [o3[0] * run * 0.5, topY + rise * 0.5 + 0.05, o3[2] * run * 0.5];
      addPiece(S, 'wedge', c, t3, ey, ez, s, 1, s, V(S, 0, 0.1 + rng() * 0.4), T(S, 56, 12) - (i % 4 === 0 ? 3 : 0), 'roof');
    }
    scyl(S, 'paint', [0, topY + rise + 0.1, 0], 0.35 * s, 0.3, [0.5, 0.5, 0.48]);
  }

  // ------------------------------------------------------------------ WINDMILL
  const TANK = [3.75, 0, 0];
  function windmill(S, o) {
    const rng = S.rng, H = o.h, half0 = 1.5, half1 = 0.42, nP = 5, strutV = () => V(S, 0, 0.25 + rng() * 0.4);
    const corners = (h) => { const half = half0 + (half1 - half0) * (h / H); return [[-half, h, -half], [half, h, -half], [half, h, half], [-half, h, half]]; };
    for (let p = 0; p < nP; p++) {
      const h0 = (p / nP) * H, h1 = ((p + 1) / nP) * H, c0 = corners(h0), c1 = corners(h1), tb = 70 - h0 * 0.9;
      for (let i = 0; i < 4; i++) {
        member(S, 'strut', c0[i], c1[i], 0.1, 0.1, strutV(), T(S, tb + 6, 12), 'leg');
        const j = (i + 1) % 4;
        member(S, 'strut', c1[i], c1[j], 0.06, 0.06, strutV(), T(S, tb, 10), 'girt');
        member(S, 'strut', c0[i], c1[j], 0.05, 0.05, strutV(), T(S, tb - 2, 10), 'brace');
        member(S, 'strut', c1[i], c0[j], 0.05, 0.05, strutV(), T(S, tb - 2, 10), 'brace');
      }
    }
    // concrete footings, stock tank, pump rod
    for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) sbox(S, 'concrete', [x * half0, 0.05, z * half0], [0.5, 0.4, 0.5], 0, [0.6, 0.58, 0.54]);
    const tank = TANK;
    PR.stockTank([tank[0], -0.06, tank[2]], 1.5, 0.74); PR.pump(tank[0] - 1.32, 0.86);
    member(S, 'strut', [0.05, 1, 0], [0.05, H, 0], 0.05, 0.05, strutV(), T(S, 70, 10), 'rod');
    for (const [x, z] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) member(S, 'plank', [x * 0.4 - z * 0.45, H + 0.02, z * 0.4 + x * 0.45], [x * 0.4 + z * 0.45, H + 0.02, z * 0.4 - x * 0.45], 0.14, 0.04, V(S, 0, 0.3), T(S, 64, 8), 'deck');
    // head, gearbox, tail and wheel are animated pieces: they yaw to the wind and the wheel spins
    const hh = H + 0.45, wm = { S, H, hh, anim: [], yaw: 0, phase: rng() * TAU, omega: 0 };
    const head = (type, c, ex, ey, ez, sx, sy, sz, v, thr, role, wheel) => { const id = addPiece(S, type, [c[0], c[1] + hh, c[2]], ex, ey, ez, sx, sy, sz, v, thr, role); wm.anim.push({ id, wheel, head: new THREE.Matrix4() }); };
    const Rw = o.wheel;
    head('beam', [0, 0, 0.1], [1, 0, 0], UP, [0, 0, 1], 2.4, 2.0, 0.3, strutV(), T(S, 64, 8), 'gear', false);
    head('strut', [0, 0, -1.6], [1, 0, 0], UP, [0, 0, 1], 1, 1, 2.8, strutV(), T(S, 60, 8), 'tail', false);
    head('gpanel', [0, 0.35, -3.0], [0, 0, 1], [1, 0, 0], UP, 1, 1, 0.5, V(S, 0, 0.3), T(S, 54, 8), 'tail', false);
    const hubZ = 0.75, nS = 18;
    for (let i = 0; i < nS; i++) {
      const a = (i / nS) * TAU, ca = Math.cos(a), sa = Math.sin(a), rad = Rw * 0.73;
      const ez = [ca, sa, 0], tg = [-sa, ca, 0], p = 0.42, ey = norm([tg[0] * Math.sin(p), tg[1] * Math.sin(p), Math.cos(p)]), ex = cross(ey, ez);
      head('slat', [ca * rad, sa * rad, hubZ], ex, ey, ez, 1.15, 1, (Rw * 0.52) / 1.5, [0.3, 0.2 + rng() * 0.3, rng(), rng()], T(S, 47, 12), 'slat', true);
      for (const rr2 of [Rw, Rw * 0.45]) {
        const a2 = a + TAU / nS * 0.5, len = 2 * rr2 * Math.sin(Math.PI / nS), cs = Math.cos(a2), sn = Math.sin(a2), k = rr2 * Math.cos(Math.PI / nS);
        head('strut', [cs * k, sn * k, hubZ - 0.02], [-cs, -sn, 0], [0, 0, 1], [-sn, cs, 0], 1.4, 1.4, len, strutV(), T(S, 52, 10), 'rim', true);
      }
      if (i % 3 === 0) head('strut', [ca * Rw * 0.5, sa * Rw * 0.5, hubZ - 0.04], [-sa, ca, 0], [0, 0, 1], [ca, sa, 0], 1, 1, Rw * 0.9, strutV(), T(S, 54, 8), 'spoke', true);
    }
    windmills.push(wm); S.windmill = wm;
  }

  // ------------------------------------------------------------------ MACHINE SHED (galvanised pole building, open on one long side)
  function shed(S, o) {
    const { W, L, He, Hr } = o, rng = S.rng, wood = () => [0, 0.3 + rng() * 0.3, rng(), rng()];
    const nb = Math.round(L / 3), dz = L / nb;
    for (let k = 0; k <= nb; k++) {
      const z = -L / 2 + k * dz;
      for (const s of [-1, 1]) member(S, 'beam', [s * W / 2, 0, z], [s * W / 2, He, z], 0.22, 0.22, wood(), T(S, 78, 14), 'post');
      for (const s of [-1, 1]) member(S, 'beam', [s * W / 2, He, z], [0, Hr, z], 0.1, 0.18, wood(), T(S, 74, 12), 'rafter');
      member(S, 'beam', [-W / 2, He - 0.4, z], [W / 2, He - 0.4, z], 0.1, 0.2, wood(), T(S, 78, 10), 'tie');
    }
    const nseg = Math.round(L / 4.5), sl = L / nseg;
    for (let j = 0; j < nseg; j++) {
      const z0 = -L / 2 + j * sl, z1 = z0 + sl;
      for (const s of [-1, 1]) {
        member(S, 'beam', [s * W / 2, He, z0], [s * W / 2, He, z1], 0.12, 0.2, wood(), T(S, 78, 10), 'plate');
        for (const t of [0.35, 0.7]) { const a = lerp3([s * W / 2, He, 0], [0, Hr, 0], t); member(S, 'beam', [a[0], a[1] + 0.1, z0], [a[0], a[1] + 0.1, z1], 0.1, 0.12, wood(), T(S, 72, 10), 'purlin'); }
        for (const y of [1.4, 2.8]) member(S, 'beam', [s * W / 2, y, z0], [s * W / 2, y, z1], 0.1, 0.14, wood(), T(S, 70, 12), 'girt');
      }
      member(S, 'beam', [0, Hr + 0.1, z0], [0, Hr + 0.1, z1], 0.12, 0.2, wood(), T(S, 76, 8), 'ridge');
    }
    const ytop = (ax) => He + (Hr - He) * (1 - ax / (W / 2));
    // walls: back long wall (+x) closed, both gable ends closed, front (-x) open
    const gs = (c, nx, nz, ivs) => { for (const [y0, y1] of ivs) { const n = Math.ceil((y1 - y0) / 2.45), h = (y1 - y0) / n; for (let j = 0; j < n; j++) { if (rng() < o.miss) continue; wallSheet(S, 'gpanel', [c[0] + nx * 0.011 * (j % 2), y0 + (j + 0.5) * h, c[2] + nz * 0.011 * (j % 2)], nx, nz, 0.889, h + 0.12, V(S, 0, clamp(o.rust * (0.5 + rng()), 0, 1)), T(S, 58, 12), 'wall', rj(S, 0.012)); } } };
    for (let k = 0; k < Math.floor(L / PITCH); k++) gs([W / 2 + 0.13, 0, -L / 2 + (k + 0.5) * PITCH], 1, 0, [[0.3, He + 0.1]]);
    for (const sz of [-1, 1]) for (let k = 0; k < Math.floor(W / PITCH); k++) {
      const xc = -W / 2 + (k + 0.5) * PITCH; if (xc < -W / 2 + 0.01) continue;
      gs([xc, 0, sz * (L / 2 + 0.13)], 0, sz, [[0.3, ytop(Math.abs(xc)) + 0.05]]);
    }
    for (const s of [-1, 1]) {
      const P0 = [s * W / 2, He, 0], P1 = [0, Hr, 0], dirUp = norm(sub(P1, P0)), nOut = norm(cross(dirUp, [0, 0, s])), segLen = Math.hypot(W / 2, Hr - He), cnt = Math.floor(L / PITCH) + 1;
      for (let k = 0; k < cnt; k++) {
        if (rng() < o.miss * 1.5) continue;
        const mid = lerp3(P0, P1, 0.5), edge = k === 0 || k === cnt - 1;
        slopeSheet(S, 'gpanel', [mid[0] + nOut[0] * 0.13, mid[1] + nOut[1] * 0.13 + 0.01 * (k % 2), -L / 2 + 0.1 + k * PITCH], dirUp, [0, 0, 1], nOut, 1, (segLen + 0.3) / 2.6, V(S, 0, clamp(o.rust * (0.5 + rng()), 0, 1)), T(S, 46, 12) - (edge ? 4 : 0), 'roof');
      }
    }
    for (let i = 0; i < o.bales; i++) addPiece(S, 'bale', [-W / 2 + 1.6 + (i % 3) * 1.58, 0.74, -L / 2 + 2 + Math.floor(i / 3) * 1.4], [1, 0, 0], UP, [0, 0, 1], 1, 1, 1, [0, 0.4, rng(), rng()], T(S, 70, 14), 'bale');
    sbox(S, 'concrete', [0, 0.02, 0], [W + 0.4, 0.14, L + 0.4], 0, [0.5, 0.48, 0.44]);
  }

  // ------------------------------------------------------------------ SMALL THINGS
  function corral(S, o) {
    const rng = S.rng, w = o.w, d = o.d, pstep = 2.4, posts = [];
    const run = (A, B) => {
      const len = Math.hypot(B[0] - A[0], B[2] - A[2]), n = Math.max(1, Math.round(len / pstep));
      const nx = (B[2] - A[2]) / len, nz = -(B[0] - A[0]) / len, old = () => [0, 0.78 + rng() * 0.22, rng(), rng()];
      // split posts set by eye, leaning whichever way the cattle pushed; rails sag, twist, split and go missing
      for (let i = 0; i <= n; i++) { const p = lerp3(A, B, i / n), h = 1.5 + rj(S, 0.14); member(S, 'beam', [p[0], -0.1, p[2]], [p[0] + rj(S, 0.11), h, p[2] + rj(S, 0.11)], 0.13 + rng() * 0.05, 0.12 + rng() * 0.04, old(), T(S, 56, 18), 'rail'); posts.push([p[0], p[2]]); }
      const board = (a, b) => { const tw = rj(S, 0.16); member(S, 'plank', a, b, 0.13 + rng() * 0.03, 0.03, old(), T(S, 52, 16), 'rail', norm([nx, tw, nz])); };
      for (let i = 0; i < n; i++) for (const y of [0.42, 0.84, 1.26]) {
        const o = 0.085, r = rng(), P = (t, h) => { const p = lerp3(A, B, (i + t) / n); return [p[0] + nx * (o + rj(S, 0.008)), h, p[2] + nz * (o + rj(S, 0.008))]; };
        const y0 = y + rj(S, 0.025), y1 = y + rj(S, 0.025);
        if (r < 0.07) continue;                                                                                           // gone
        if (r < 0.13) { board(P(-0.04, y0), P(0.55, 0.06 + rng() * 0.1)); continue; }                                      // one end down in the dirt
        if (r < 0.19) { const c = 0.35 + rng() * 0.3; board(P(-0.04, y0), P(c, y0 - 0.1 * rng())); if (rng() < 0.6) board(P(c + 0.12, y1 - 0.3 * rng()), P(1.04, y1)); continue; } // snapped
        const sag = 0.008 + rng() * rng() * 0.05; board(P(-0.05, y0), P(0.5, (y0 + y1) / 2 - sag)); board(P(0.485, (y0 + y1) / 2 - sag), P(1.05, y1));
      }
    };
    const c = [[-w / 2, 0, -d / 2], [w / 2, 0, -d / 2], [w / 2, 0, d / 2], [-w / 2, 0, d / 2]];
    for (let i = 0; i < 4; i++) { if (i === 3) continue; run(c[i], c[(i + 1) % 4]); }
    return posts;
  }
  function bales(S, o) {
    const rng = S.rng;
    const rows = [[0, 0.645], [1.53, 0.645], [3.06, 0.645], [0.76, 1.87], [2.3, 1.87], [1.53, 3.1]].slice(0, o.n);
    for (const [x, y] of rows) addPiece(S, 'bale', [x + rj(S, 0.08), y, rj(S, 0.1)], [1, 0, 0], UP, [0, 0, 1], 1, 1, 1, [0, 0.2 + rng() * 0.5, rng(), rng()], T(S, 66, 18), 'bale');
  }
  function yardLight(S) {
    member(S, 'beam', [0, 0, 0], [0, 7, 0], 0.2, 0.2, [0, 0.6, S.rng(), S.rng()], T(S, 62, 10), 'pole');
    member(S, 'beam', [0, 6.8, 0], [0.8, 6.9, 0], 0.08, 0.08, [0, 0.6, S.rng(), S.rng()], T(S, 60, 8), 'arm');
    PR.lamp(S, [0.9, 6.72, 0]);
  }
  // ------------------------------------------------------------------ farm assembly
  // Per-farm recipe. (a toward the road, b lateral). `tough` scales every threshold of the farm.
  const SPEC = [
    { barn: { W: 12, L: 18, He: 5, Hr: 9.5, gambrel: true, rust: 0.28, fade: 0.35, miss: 0.012, galvP: 0.03, cupola: true, bales: 6 }, silos: [{ s: 1.05, rings: 8 }, { s: 0.72, rings: 8 }], windmill: { h: 11, wheel: 1.9 }, house: { lit: 2, upper: true }, shed: { W: 9, L: 16, He: 4.2, Hr: 5.8, rust: 0.45, miss: 0.02, bales: 3 }, corral: true, bales: 6, light: true, tough: 1.2 },
    { barn: { W: 11, L: 16, He: 4.6, Hr: 8.4, gambrel: false, rust: 0.8, fade: 0.7, miss: 0.05, galvP: 0.1, bales: 3 }, silos: [{ s: 1, rings: 7 }], house: { lit: 0, upper: true }, shed: { W: 8, L: 14, He: 4, Hr: 5.4, rust: 0.8, miss: 0.04, bales: 0 }, light: true, tough: 0.95 },
    { barn: { W: 12, L: 18, He: 5, Hr: 9.5, gambrel: true, rust: 0.35, fade: 0.4, miss: 0.015, galvP: 0.04, cupola: true, bales: 6 }, silos: [{ s: 1.05, rings: 8 }, { s: 0.7, rings: 7 }], windmill: { h: 11, wheel: 1.9 }, house: { lit: 1, upper: true }, corral: true, bales: 5, light: true },
    { barn: { W: 10, L: 20, He: 4.8, Hr: 8.6, gambrel: false, rust: 0.5, fade: 0.5, miss: 0.03, galvP: 0.06, bales: 4 }, silos: [{ s: 0.95, rings: 8 }], house: { lit: 1, upper: false }, shed: { W: 9, L: 18, He: 4.2, Hr: 5.8, rust: 0.5, miss: 0.02, bales: 2 }, bales: 4, tough: 0.97 },
    { shed: { W: 10, L: 24, He: 4.6, Hr: 6.2, rust: 0.35, miss: 0.015, bales: 4 }, silos: [{ s: 1.1, rings: 8 }, { s: 0.8, rings: 7 }], house: { lit: 1, upper: true }, windmill: { h: 10, wheel: 1.8 }, bales: 6, light: true },
    { barn: { W: 12, L: 17, He: 5, Hr: 9.2, gambrel: true, rust: 0.55, fade: 0.55, miss: 0.03, galvP: 0.07, cupola: false, bales: 3 }, silos: [{ s: 1, rings: 8 }], house: { lit: 1, upper: true }, corral: true },
    { barn: { W: 10, L: 15, He: 4.4, Hr: 7.9, gambrel: false, rust: 0.4, fade: 0.45, miss: 0.02, galvP: 0.04, bales: 2 }, windmill: { h: 11, wheel: 1.9 }, house: { lit: 1, upper: false }, shed: { W: 8, L: 14, He: 4, Hr: 5.4, rust: 0.6, miss: 0.03, bales: 2 }, light: true },
    { shed: { W: 9, L: 20, He: 4.4, Hr: 6, rust: 0.6, miss: 0.04, bales: 3 }, silos: [{ s: 1, rings: 8 }], house: { lit: 1, upper: true }, bales: 6, corral: true },
    { barn: { W: 12, L: 18, He: 5, Hr: 9.5, gambrel: true, rust: 0.45, fade: 0.5, miss: 0.025, galvP: 0.05, cupola: true, bales: 4 }, silos: [{ s: 1.05, rings: 8 }, { s: 0.75, rings: 7 }], windmill: { h: 11, wheel: 1.9 }, house: { lit: 1, upper: true }, light: true },
    { barn: { W: 9, L: 14, He: 4.2, Hr: 7.4, gambrel: false, rust: 0.7, fade: 0.65, miss: 0.04, galvP: 0.09, bales: 2 }, silos: [{ s: 0.85, rings: 7 }], house: { lit: 0, upper: false }, bales: 3, tough: 0.98 },
  ];

  function buildFarm(i) {
    const f = FARMS[i], sp = SPEC[i % SPEC.length], rng = makeRng(9000 + i * 131);
    const o = layout.driveDir ? layout.driveDir(f.drive) : [[-1, 0], [1, 0], [0, -1], [0, 1]][f.drive - 1];
    // frame: local x toward the road, local z = x cross up, then the layout's own small rotation
    const F = new THREE.Matrix4(), bx = new THREE.Vector3(o[0], 0, o[1]), bz = new THREE.Vector3(-o[1], 0, o[0]);
    F.makeBasis(bx, new THREE.Vector3(0, 1, 0), bz);
    F.multiply(new THREE.Matrix4().makeRotationY(f.rot * 0.35));
    F.setPosition(f.x, 0, f.z);
    const farm = { F, i }, mirror = rng() < 0.5 ? -1 : 1, J = () => (rng() - 0.5) * 3;
    const slot = (a, b) => [a + J(), b * mirror + J() * 0.5];
    const front = -Math.PI / 2;
    const tough = sp.tough ?? 1, cr0 = makeRng(6100 + i * 37);
    // the yard remembers where things stand and where people and wheels go
    const _w = new THREE.Vector3(), at = (S, x, z) => { _w.set(x, 0, z).applyMatrix4(S.M); return [_w.x, _w.z]; };
    const hubV = new THREE.Vector3(3, 0, 1.5 * mirror).applyMatrix4(F), hub = [hubV.x, hubV.z];
    const way = (to, wide = true) => { const mx = (hub[0] + to[0]) / 2 + (rng() - 0.5) * 3, mz = (hub[1] + to[1]) / 2 + (rng() - 0.5) * 3; YD.path(i, hub, [mx, mz], wide); YD.path(i, [mx, mz], to, wide); };
    { const R = f.r + 5, k = 14; YD.path(i, hub, [f.x + o[0] * k, f.z + o[1] * k]); YD.path(i, [f.x + o[0] * k, f.z + o[1] * k], [f.x + o[0] * (R + 2), f.z + o[1] * (R + 2)]); }
    if (sp.barn) {
      const [a, b] = slot(-12, 4), W = sp.barn.W, L = sp.barn.L;
      const S = newStruct(farm, rng, 'barn', a, b, front + (rng() - 0.5) * 0.08, Math.max(W, L), { tough, corners: [[L / 2, W / 2], [-L / 2, W / 2], [L / 2, -W / 2], [-L / 2, -W / 2]] });
      barn(S, { ...sp.barn }); endStruct(S); S.frame = { W, L, He: sp.barn.He, Hr: sp.barn.Hr, brk: sp.barn.gambrel ? sp.barn.He + (sp.barn.Hr - sp.barn.He) * 0.66 : sp.barn.Hr, Tc: 5.3, w0: 44 * FAIL_SCALE * tough, pad: 0.9 }; S.collider = { x: S.x, z: S.z, r: Math.max(W, L) * 0.5, h: sp.barn.Hr, kind: 'building', dead: false }; S.halfSize = L / 2 + 2;
      YD.foot(i, S.M, W / 2 + 0.2, L / 2 + 0.2); way(at(S, 0, -L / 2 - 4)); YD.path(i, at(S, 0, -L / 2 - 4), at(S, 0, -L / 2 + 1));
      { const d = at(S, 0.5, -L / 2 - 1.5); YD.spot(i, d[0], d[1], 5, 1); }
    }
    (sp.silos || []).forEach((sl, k) => {
      const [a, b] = slot(sp.barn ? -5 - k * 8 : -8 - k * 9, (sp.barn ? -12 : -6) * 1);
      const S = newStruct(farm, rng, 'silo', a, b, 0, 9 * sl.s, { tough });
      silo(S, { ...sl, rust: 0.04 + rng() * 0.14, ladder: rng() * TAU }); endStruct(S); S.halfSize = 5 * sl.s;
      S.collider = { x: S.x, z: S.z, r: 3.9 * sl.s, h: 0.4 + sl.rings * 1.1 * sl.s, kind: 'building', dead: false };
      YD.foot(i, S.M, 4.2 * sl.s, 4.2 * sl.s); if (k === 0) { const d = hub[0] - S.x, e = hub[1] - S.z, l = Math.hypot(d, e) || 1; way([S.x + d / l * 6.5 * sl.s, S.z + e / l * 6.5 * sl.s]); }
    });
    if (sp.windmill) {
      const [a, b] = slot(9, 13), S = newStruct(farm, rng, 'windmill', a, b, 0, sp.windmill.h, { tough });
      windmill(S, sp.windmill); endStruct(S); S.halfSize = 5;
      for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) YD.foot(i, S.M, 0.27, 0.27, x * 1.5, z * 1.5);
      YD.foot(i, S.M, 0, 0, TANK[0], TANK[2], 1.52); { const d = at(S, TANK[0] + 0.4, TANK[2] + 0.5); YD.spot(i, d[0], d[1], 3.5, 3); way(at(S, TANK[0], -2.4), false); }
    }
    if (sp.house) {
      const [a, b] = slot(16, -9), S = newStruct(farm, rng, 'house', a, b, front, 10, { tough, corners: [[4.5, 3.6], [-4.5, 3.6], [4.5, -3.6], [-4.5, -3.6]] });
      const info = buildHouse(K, S, { ...sp.house, ell: -mirror, acSide: rng() < 0.5 ? -1 : 1 }); endStruct(S); S.halfSize = 6; S.collider = { x: S.x, z: S.z, r: 5.6, h: 7, kind: 'building', dead: false };
      // the kitchen ell stands outside the main block's circle
      const ew = DT.world([info.ell.x, 0, info.ell.z]); S.collider2 = { x: ew[0], z: ew[2], r: info.ell.r, h: 4, kind: 'building', dead: false };
      YD.foot(i, S.M, info.W / 2 + 0.16, info.Dp / 2 + 0.16); YD.foot(i, S.M, info.ell.hx + 0.14, info.ell.hz + 0.14, info.ell.x, info.ell.z); YD.foot(i, S.M, info.porch.hx, info.porch.hz, 0, info.porch.z);
      way(at(S, 0, info.porch.z - info.porch.hz - 1.4), false); YD.path(i, at(S, 0, info.porch.z - info.porch.hz - 1.4), at(S, 0, info.porch.z - info.porch.hz + 0.2), false);
      { const b0 = at(S, info.ell.x - mirror * (info.ell.hx + 0.8), info.ell.z + 0.6); way(b0, false); }
    }
    if (sp.shed) {
      const [a, b] = slot(sp.barn ? -26 : -14, sp.barn ? -10 : 12), S = newStruct(farm, rng, 'shed', a, b, rng() < 0.5 ? 0 : Math.PI, Math.max(sp.shed.W, sp.shed.L), { tough, corners: [[sp.shed.W / 2, sp.shed.L / 2], [-sp.shed.W / 2, -sp.shed.L / 2], [sp.shed.W / 2, -sp.shed.L / 2], [-sp.shed.W / 2, sp.shed.L / 2]] });
      shed(S, sp.shed); endStruct(S); S.frame = { W: sp.shed.W, L: sp.shed.L, He: sp.shed.He, Hr: sp.shed.Hr, brk: sp.shed.Hr, Tc: 4.4, w0: 43 * FAIL_SCALE * tough, pad: 0.8 }; S.halfSize = sp.shed.L / 2 + 2; S.collider = { x: S.x, z: S.z, r: Math.min(sp.shed.W, sp.shed.L) * 0.55, h: sp.shed.Hr, kind: 'building', dead: false };
      YD.foot(i, S.M, sp.shed.W / 2 + 0.1, sp.shed.L / 2 + 0.1); { const d = hub[0] - S.x, e = hub[1] - S.z, l = Math.hypot(d, e) || 1, q = sp.shed.W / 2 + 3; way([S.x + d / l * q, S.z + e / l * q]); YD.spot(i, S.x + d / l * q, S.z + e / l * q, 2.2, 0); }
    }
    if (sp.corral) { const [a, b] = slot(-4, 19); const S = newStruct(farm, rng, 'corral', a, b, 0, 14, { tough }); const ps = corral(S, { w: 12, d: 9 }); endStruct(S); S.halfSize = 7; for (const [x, z] of ps) YD.foot(i, S.M, 0, 0, x, z, 0.08); for (let k = 0; k < 4; k++) { const e = at(S, (cr0() - 0.5) * 8, (cr0() - 0.5) * 5); YD.spot(i, e[0], e[1], 2.4 + cr0() * 1.6, 3); } }
    if (sp.bales) { const [a, b] = slot(-26, 14); const S = newStruct(farm, rng, 'bales', a, b, rng() * 0.6, 5, { tough }); bales(S, { n: sp.bales }); endStruct(S); S.halfSize = 3; YD.foot(i, S.M, Math.min(sp.bales, 3) * 0.72, 0.6, Math.min(sp.bales - 1, 2) * 0.765, 0); YD.spot(i, S.x, S.z, 5, 1); }
    if (sp.light) { const [a, b] = slot(5, -2.5); const S = newStruct(farm, rng, 'pole', a, b, 0, 7, { tough }); yardLight(S); endStruct(S); S.halfSize = 2; YD.foot(i, S.M, 0, 0, 0, 0, 0.13); }
    if (i === 0 || i === 2 || i === 8) { const [a, b] = slot(20, -1.5); const S = newStruct(farm, rng, 'tank', a, b, 0, 4, { tough }); PR.propane(S); endStruct(S); S.halfSize = 2; for (const x of [-0.8, 0.8]) YD.foot(i, S.M, 0.2, 0.4, x, 0); YD.foot(i, S.M, 1.2, 0.3, 0, 0, 0, true); }
    // clutter has its own random stream so the buildings stand exactly where they always did
    const cr = makeRng(7700 + i * 53), junk = (a, b, yaw, fn) => { const S = newStruct(farm, cr, 'clutter', a + (cr() - 0.5) * 2, b * mirror + (cr() - 0.5) * 2, yaw, 4, { tough }); fn(S, cr); endStruct(S); S.halfSize = 3; };
    if (sp.house) junk(9.5, -3.5, front + (cr() - 0.5) * 0.7 + (cr() < 0.5 ? Math.PI : 0), (S, r) => {
      PR.pickup(S, r); YD.foot(i, S.M, 2.95, 1.0, 0, 0, 0, true); const e = at(S, 1.5, 0.1); YD.spot(i, e[0], e[1], 1.3, 0); way(at(S, -4.5, 0));
    });
    if (cr() < 0.8) junk(-15, 25, cr() * 3, (S, r) => { PR.discHarrow(S, r); YD.foot(i, S.M, 2.9, 1.0); YD.foot(i, S.M, 0.12, 1.3, 0, 2); });
    if (cr() < 0.8) junk(1, 8.5, cr() < 0.5 ? 0 : Math.PI / 2, (S, r) => {
      fuelPieces(S, PR.fuelStand(S, r)); for (const x of [-0.84, 0.84]) for (const z of [-0.57, 0.57]) YD.foot(i, S.M, 0, 0, x, z, 0.06);
      YD.foot(i, S.M, 0.9, 0.5, 0, 0, 0, true); const e = at(S, -0.8, 0.5); YD.spot(i, e[0], e[1], 1.7, 0); way(at(S, -0.9, 3.2));
    });
  }
  FARMS.forEach((_, i) => buildFarm(i));

  // ------------------------------------------------------------------ commit pieces to the pools
  const N = pieces.length;
  const bases = {}, counts = {};
  // a hidden twin needs no slot: it is spawned from its matrix when the wall it belongs to lets go
  for (const p of pieces) if (p.t && !p.hidden) counts[p.t] = (counts[p.t] || 0) + 1;
  for (const t of Object.keys(counts)) bases[t] = D.reserve(t, counts[t]);
  const cursor = {}, NONE = 255;
  const pType = new Uint8Array(N), pSlot = new Int32Array(N), pThr = new Float32Array(N), pDelay = new Float32Array(N), pState = new Uint8Array(N), pRole = new Uint8Array(N);
  const pOx = new Float32Array(N), pOz = new Float32Array(N), pPart = new Int32Array(N), pHidden = new Uint8Array(N);
  const pSl = new Float32Array(N);                                  // how far a loose prop has crept downwind
  const pT = new Float32Array(N), pTh = new Float32Array(N);        // when a frame building sheds this piece, and how far the frame leans before it goes
  const ROLES = ['post', 'beam', 'bale'];
  for (let i = 0; i < N; i++) {
    const p = pieces[i], t = p.t;
    pThr[i] = p.thr; pState[i] = 0; pRole[i] = ROLES.indexOf(p.role) + 1; pPart[i] = p.part ?? 0; pHidden[i] = p.hidden ? 1 : 0;
    const S = structs[p.st]; pOx[i] = (p.x - S.x) / Math.max(S.halfSize || 8, 1); pOz[i] = (p.z - S.z) / Math.max(S.halfSize || 8, 1);
    if (!t || p.hidden) { pType[i] = t ? typeIdx[t] : NONE; pSlot[i] = -1; continue; }
    const s = (cursor[t] = (cursor[t] ?? -1) + 1), slot = bases[t] + s;
    pType[i] = typeIdx[t]; pSlot[i] = slot;
    D.setStatic(t, slot, p.m, p.v);
  }
  for (const S of structs) {
    for (let i = S.first; i < S.first + S.n; i++) {
      const rank = S.thrMax > S.thrMin ? (pThr[i] - S.thrMin) / (S.thrMax - S.thrMin) : 0;
      pDelay[i] = rank * rank * 6.5 + S.rng() * 1.3;
    }
    if (S.collider) ctx.colliders.push(S.collider);
    if (S.collider2) ctx.colliders.push(S.collider2);
  }
  YD.commit();
  const detailTris = DT.commit(FARMS);
  // windmills: store each animated piece in head space (origin at the top of the tower, y axis = the yaw axis)
  for (const wm of windmills) {
    const inv = new THREE.Matrix4().copy(wm.S.M).invert(), neg = new THREE.Matrix4().makeTranslation(0, -wm.hh, 0);
    for (const a of wm.anim) { _m.fromArray(pieces[a.id].m); a.head.multiplyMatrices(neg, _l.multiplyMatrices(inv, _m)); }
  }

  // ------------------------------------------------------------------ static meshes (footings, chimneys, tanks, lamp heads)
  function staticMesh(kind, material, cast = true) {
    const a = stat[kind]; if (!a.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(a.pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(a.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(a.uv, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(a.col, 3)); g.setIndex(a.idx);
    const m = new THREE.Mesh(g, material); m.frustumCulled = false; m.castShadow = cast; m.receiveShadow = true; m.name = `farm-static-${kind}`; scene.add(m); return m;
  }
  const bakedMat = (t, key) => { const m = new THREE.MeshStandardMaterial({ ...bakedParams(tex[t]), vertexColors: true }); return patchStandard(m, ctx.U, { fragColor: BAKED_DECODE }, {}, key); };
  staticMesh('concrete', bakedMat('concrete', 'farm-concrete'));
  staticMesh('brick', bakedMat('brick', 'farm-brick'));
  staticMesh('paint', patchStandard(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.3 }), ctx.U, {}, {}, 'farm-paint'));
  staticMesh('light', new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }), false);

  // ------------------------------------------------------------------ destruction
  const st = () => ctx.storm, _w = new THREE.Vector3(), _pv = new THREE.Vector3(), _vv = new THREE.Vector3(), _po = {};
  const rngRun = makeRng(4242), rr = () => rngRun();
  const HEAVY = new Set(['beam', 'bale', 'sqbale', 'ftank']);
  let simT = 0, sweepCheck = 0;

  const now = new Float32Array(16), _qe = new THREE.Quaternion(), _eu = new THREE.Euler(), _bx = new THREE.Vector3(), _by = new THREE.Vector3(), _bz = new THREE.Vector3();
  const R2 = (a, b) => a + rr() * (b - a), J2 = (a) => (rr() - 0.5) * 2 * a;
  const hit = (S) => { if (!S.hit) { S.hit = true; ctx.events.emit('structureHit', { pos: new THREE.Vector3(S.x, S.gy + 3, S.z), size: S.size, kind: S.kind }); } };
  const crowded = () => D.bodyCount() > ctx.quality.debris + 1500;

  // gusts: the air in a farmyard is never steady, so everything that depends on the wind pulses with this
  const gustE = (t, k) => clamp(0.5 + 0.32 * Math.sin(t * 0.83 + k * 1.9) + 0.22 * Math.sin(t * 2.17 + k * 3.1) + 0.12 * Math.sin(t * 4.6 + k), 0.04, 1.2);
  /** Dust, chips and grit where something has just let go. n = how much. */
  function emitBurst(S, x, y, z, kind, n = 1) {
    D.chips(Math.round((9 + rr() * 12) * n), kind, x, y, z, _w.x * 0.2, 2, _w.z * 0.2, 7, 0.12, 0.8);
    if (S.cool > 0 || !ctx.particles) return; S.cool = 0.06;
    _pv.set(x, y, z); _vv.set(_w.x * 0.5, 2.5 + rr() * 4, _w.z * 0.5);
    _po.size = R2(1.8, 3.2) + S.size * 0.14; _po.count = 2; _po.spread = 6; _po.life = R2(3.8, 5.4); _po.alpha = 0.2; _po.scatter = 2.6;
    if (rr() < 0.5) { _pv.y = S.gy + 0.6; _vv.y = 1; _po.alpha = 0.32; _po.size *= 1.3; } // the rest scours out along the ground
    ctx.particles.emit('dust', _pv, _vv, _po); D.chips(5, 3, x, S.gy + 0.4, z, _w.x * 0.2, 4, _w.z * 0.2, 5, 0.03, 1.5);
    D.chips(4, rr() < 0.5 ? 2 : 5, x, y, z, _w.x * 0.3, 3, _w.z * 0.3, 6, 0.06, 1.2);        // insulation and straw, leaves
  }
  /**
   * The brown fog a failing building stands in: dust, pulverised timber and insulation billow from the whole footprint (thickest
   * low down and on the lee side), stream away on the wind in gusts, and thicken as more of it comes apart.
   */
  function plume(S, dt, wx, wz, W) {
    if (!ctx.particles || dt <= 0) return;
    const cam = ctx.camera.position; if ((cam.x - S.x) ** 2 + (cam.z - S.z) ** 2 > 360 * 360) return;
    const F = S.frame, dmg = S.n ? S.failed / S.n : 0, k = clamp(0.1 + 1.6 * dmg, 0, 1) * clamp((W - 28) / 22, 0.3, 1.1) * gustE(simT, S.id);
    S.dust += (7 + 34 * k) * clamp(S.size / 16, 0.7, 1.4) * dt; let n = Math.floor(S.dust); S.dust -= n;
    if (n > 6) n = 6; if (ctx.particles.stats().puffs > 1500) return;
    const e = S.M.elements, wl = Math.hypot(wx, wz) || 1, ux = wx / wl, uz = wz / wl;
    while (n-- > 0) {
      const a = (rr() - 0.5) * F.W, b = (rr() - 0.5) * F.L, h = 0.25 + rr() * rr() * (F.He + 2), lee = rr() * F.W * 0.5;
      _pv.set(S.x + e[0] * a + e[8] * b + ux * lee, S.gy + h, S.z + e[2] * a + e[10] * b + uz * lee);
      _vv.set(wx * 0.35 + J2(2), 0.4 + rr() * 2.2, wz * 0.35 + J2(2));
      _po.size = R2(2.6, 4.6) * (0.65 + 0.5 * k); _po.count = 1; _po.spread = 3.5; _po.life = R2(3.8, 6); _po.alpha = R2(0.12, 0.21) * (h < 2.5 ? 1.35 : 1) * (0.55 + 0.45 * k); _po.scatter = 2;
      ctx.particles.emit('dust', _pv, _vv, _po);
    }
  }
  /** Loose dirt, straw and leaves race across the yard in streaks, in gusts. */
  function yardStreaks(S, dt, wx, wz, W) {
    if (dt <= 0 || W < 22) return;
    const cam = ctx.camera.position; if ((cam.x - S.x) ** 2 + (cam.z - S.z) ** 2 > 260 * 260) return;
    const wl = Math.hypot(wx, wz) || 1, ux = wx / wl, uz = wz / wl;
    S.grit += 70 * gustE(simT + 7, S.id + 4) ** 2 * clamp((W - 22) / 22, 0, 1) * dt; let n = Math.floor(S.grit); S.grit -= n; if (n > 8) n = 8;
    while (n-- > 0) {
      const back = rr() * 34, side = J2(22), x = S.x - ux * back - uz * side, z = S.z - uz * back + ux * side, y = terrainHeight(x, z) + 0.08 + rr() * rr() * 2.4, r = rr();
      if (r < 0.45) { _pv.set(x, y, z); _vv.set(wx * 0.85, 0.5 + rr() * 1.5, wz * 0.85); _po.count = 1; _po.spread = 1.2; _po.life = R2(1.2, 2.2); ctx.particles?.emit('straw', _pv, _vv, _po); }
      else D.chips(r < 0.75 ? 4 : 3, r < 0.62 ? 5 : r < 0.8 ? 3 : 2, x, y, z, wx * 0.8, 0.6, wz * 0.8, 1.4, 0.05 + rr() * 0.05, 0.4);
      if (r > 0.93 && ctx.particles) { _pv.set(x, y, z); _vv.set(wx * 0.6, 0.6, wz * 0.6); _po.size = R2(1, 2); _po.count = 1; _po.spread = 1.5; _po.life = 2.6; _po.alpha = 0.13; ctx.particles.emit('dust', _pv, _vv, _po); }
    }
  }

  // ---- loose things move before they go: they rock on their footing, creep downwind in the gusts and rattle on their nails
  const _sm = new THREE.Matrix4(), _sr = new THREE.Matrix4(), _st = new THREE.Matrix4(), _sx = new THREE.Vector3(), _sa = new THREE.Vector3();
  function stir(S, eff, dt) {
    const wl = Math.hypot(_w.x, _w.z) || 1, dx = _w.x / wl, dz = _w.z / wl, end = S.first + S.n, ge = 0.5 + 0.7 * gustE(simT, S.id);
    for (let i = S.first; i < end; i++) {
      if (pState[i] !== 0 || pSlot[i] < 0) continue;
      const p = pieces[i], f = clamp((eff * ge / p.thr - 0.6) / 0.4, 0, 1); if (f <= 0) continue;
      const m = p.m, gw = 0.5 + 0.5 * Math.sin(simT * (1.9 + (i % 7) * 0.33) + i * 1.3), role = p.role;
      let ang = 0, px = m[12], py = m[13], pz = m[14], ax = dz, ay = 0, az = -dx, slide = 0;
      if (role === 'bale') { ang = f * 0.1 * (0.3 + 0.7 * gw); px += dx * 0.75; py -= 0.65; pz += dz * 0.75; pSl[i] = Math.min(2.4, pSl[i] + f * f * 0.45 * (0.2 + gw) * dt); slide = pSl[i]; }
      else if (role === 'drum') { ang = f * 0.22 * (0.25 + 0.75 * gw); px += dx * 0.29; py -= 0.435; pz += dz * 0.29; }
      else if (role === 'tank') { ang = f * 0.09 * (0.3 + 0.7 * gw); px += dx * 0.48; py -= 0.48; pz += dz * 0.48; }
      else if (p.t === 'beam') { ang = f * 0.15 * (0.4 + 0.6 * gw); const sg = m[9] > 0 ? -1 : 1; px += sg * m[8] * 2; py += sg * m[9] * 2; pz += sg * m[10] * 2; }
      else if (p.t === 'plank') { ang = f * 0.11 * Math.sin(simT * (13 + (i % 5) * 2.1) + i); px -= m[8] * 1.2; py -= m[9] * 1.2; pz -= m[10] * 1.2; _sx.set(m[0], m[1], m[2]).normalize(); ax = _sx.x; ay = _sx.y; az = _sx.z; }
      else continue;
      _sa.set(ax, ay, az); _sr.makeRotationAxis(_sa, ang); _st.makeTranslation(px, py, pz); _sm.multiplyMatrices(_st, _sr); _st.makeTranslation(-px, -py, -pz); _sm.multiply(_st);
      _sm.multiply(_l.fromArray(m)); const o = _sm.elements; o[12] += dx * slide; o[14] += dz * slide;
      const pool = D.pools[p.t]; pool.mat.set(o, pSlot[i] * 16); D.markDirty(pool, pSlot[i]);
      if (f > 0.35 && rr() < dt * 1.6 * f && ctx.particles && role !== 'rail') { _pv.set(px, S.gy + 0.15, pz); _vv.set(_w.x * 0.2, 0.8, _w.z * 0.2); _po.size = 0.9; _po.count = 1; _po.spread = 1; _po.life = 2.4; _po.alpha = 0.16; ctx.particles.emit('dust', _pv, _vv, _po); }
    }
  }

  // ---- a leaning frame: everything still fastened to it is sheared over by the same angle (the detail geometry does it in its vertex shader)
  function rackMat(S, m, l) {
    if (l[1] < 0.9) return; const a = S.th * (1 + S.skew * (l[2] / (S.frame.L * 0.5))), sa = Math.sin(a), ca = Math.cos(a);
    for (let c = 0; c < 12; c += 4) { const vy = m[c + 1]; m[c] += S.dx * vy * sa; m[c + 2] += S.dz * vy * sa; m[c + 1] = vy * ca; }
    const h = m[13] - S.gy; m[12] += S.dx * h * sa; m[14] += S.dz * h * sa; m[13] = S.gy + h * ca;
  }
  /** Where a piece is at this moment. */
  function nowMat(S, i) {
    const p = pieces[i];
    if (pSlot[i] >= 0) { const m = D.pools[p.t].mat, o = pSlot[i] * 16; for (let k = 0; k < 16; k++) now[k] = m[o + k]; } else if (p.m) { now.set(p.m); if (S.th > 0) rackMat(S, now, p.l); }
    return now;
  }
  /** What the falling frame adds to a piece's velocity at height h. */
  const frameVel = (S, h, out) => { const v = S.om * h, c = Math.cos(S.th), s = Math.sin(S.th); out[0] = S.dx * v * c; out[1] = -v * s; out[2] = S.dz * v * c; return out; };
  const _fv = [0, 0, 0];

  const _so = { scale: { x: 1, y: 1, z: 1 }, quat: new THREE.Quaternion(), color: null, ext: null, kd: 1, pin: false, tilt: 0 }, _se = [0, 0, 0, 0];
  /**
   * A board or timber comes apart along its length and the lengths go their own ways. m = its matrix, type = plank | beam.
   * o: { k: share of the wind it starts with, pin: ends up in the heap, whole: chance of not breaking }
   */
  function breakLumber(S, type, m, v, wx, wz, o) {
    const n = NOM[type], lx = Math.hypot(m[0], m[1], m[2]), ly = Math.hypot(m[4], m[5], m[6]), lz = Math.hypot(m[8], m[9], m[10]);
    if (lx < 1e-4 || ly < 1e-4 || lz < 1e-4) return;
    _bx.set(m[0] / lx, m[1] / lx, m[2] / lx); _bz.set(m[8] / lz, m[9] / lz, m[10] / lz); _by.crossVectors(_bz, _bx).normalize(); _bx.crossVectors(_by, _bz); // a leaning frame shears the axes: square them up again
    _so.quat.setFromRotationMatrix(_m.makeBasis(_bx, _by, _bz));
    const w = lx * n[0], h = ly * n[1], L = lz * n[2], board = h < 0.07, kind = board ? 'splint' : 'timber', r = rr();
    let cnt = board ? (L > 1.3 ? (r < 0.10 ? 1 : r < 0.42 ? 2 : r < 0.78 ? 3 : 4) : (r < 0.5 ? 1 : 2)) : (L > 2 ? (r < 0.3 ? 1 : r < 0.78 ? 2 : 3) : (r < 0.6 ? 1 : 2));
    if (rr() < (o.whole || 0) || crowded()) cnt = 1;
    const cut = [0]; for (let k = 1; k < cnt; k++) cut.push((k + J2(0.42)) / cnt); cut.push(1);
    _so.color = v; _so.scale.x = w / (board ? 0.14 : 0.15); _so.scale.y = h / (board ? 0.025 : 0.2); _so.ext = _se; _so.pin = !!o.pin; _so.kd = o.kd ?? 1;
    frameVel(S, m[13] - S.gy, _fv); if (o.pin) { _fv[0] *= 0.45; _fv[2] *= 0.45; }
    for (let k = 0; k < cnt; k++) {
      const len = (cut[k + 1] - cut[k]) * L, mid = ((cut[k] + cut[k + 1]) / 2 - 0.5) * L, X = m[12] + _bz.x * mid, Y = m[13] + _bz.y * mid, Z = m[14] + _bz.z * mid;
      if (k) { const q = (cut[k] - 0.5) * L; D.chips(board ? 3 : 5, v[0] < 0 && rr() < 0.4 ? 1 : 0, m[12] + _bz.x * q, m[13] + _bz.y * q, m[14] + _bz.z * q, wx * 0.2, 2, wz * 0.2, 5, board ? 0.09 : 0.14, 0.15); }
      if (len < 0.2 || (len < 0.5 && !o.pin && rr() < 0.35)) { D.chips(4, v[0] < 0 ? 1 : 0, X, Y, Z, wx * 0.2, 2, wz * 0.2, 4, 0.16, 0.2); continue; }
      const jag = Math.min(board ? 0.45 : 0.4, len * 0.34);
      _se[0] = k > 0 || rr() < 0.4 ? jag * R2(0.25, 1) : 0; _se[1] = k < cnt - 1 || rr() < 0.4 ? jag * R2(0.25, 1) : 0; _se[2] = board && len > 1.2 ? J2(0.03) * len : 0; _se[3] = rr();
      // boards split along the grain: a short bit is a sliver, never a square tile
      if (board) _so.scale.x = Math.min(w, len < 2.6 * w ? len * R2(0.16, 0.42) : rr() < 0.28 ? w * R2(0.35, 0.8) : w) / 0.14;
      _so.scale.z = len; _so.tilt = o.pin ? J2(Math.min(0.75, 1.5 / len)) : 0;
      const kk = o.k ?? 0.2, sp = (k - (cnt - 1) / 2) * 1.6;
      _pv.set(X, Y, Z); _vv.set(wx * kk + _fv[0] + _bz.x * sp + J2(2.6), (o.up ?? 2) * R2(0, 1.6) + _fv[1] + _bz.y * sp, wz * kk + _fv[2] + _bz.z * sp + J2(2.6));
      D.spawn(kind, _pv, _vv, _so);
    }
  }

  const _sp = { scale: { x: 1, y: 1, z: 1 }, color: [0, 0, 0, 0] };
  /** A detail part with no twin lets go: it is gone from the mesh and a few loose pieces of the right kind fly from where it was. */
  function looseFail(S, i, wx, wz) {
    const p = pieces[i], sp = p.spawn; if (!sp) return;
    for (let k = 0; k < sp[1]; k++) {
      if (k && rr() < 0.3) continue;
      _sp.scale.x = sp[3][0] * R2(0.6, 1.1); _sp.scale.y = sp[3][1]; _sp.scale.z = sp[3][2] * R2(0.35, 1.1);
      _sp.color[0] = sp[2][0]; _sp.color[1] = sp[2][1]; _sp.color[2] = rr(); _sp.color[3] = rr();
      _pv.set(p.x + J2(0.5), p.y + J2(0.5), p.z + J2(0.5)); _vv.set(wx * 0.3 + J2(3), 2 + rr() * 5, wz * 0.3 + J2(3));
      D.spawn(sp[0], _pv, _vv, _sp);
    }
    emitBurst(S, p.x, p.y, p.z, sp[0] === 'plank' || sp[0] === 'beam' ? 0 : 4);
  }
  const drop = (S, i) => { pState[i] = 1; S.failed++; if (pPart[i] > 0) DT.hide(pPart[i]); };

  /** Neighbouring boards that leave together, still nailed to their girts. Returns true when a section went. */
  function sectionFail(S, i, wx, wz) {
    const p = pieces[i], end = S.first + S.n, set = [i]; let q = p;
    for (let j = i + 1; j < end && set.length < 6; j++) {
      const o = pieces[j]; if (o.role !== p.role || o.t !== 'plank') break;
      if (pState[j] !== 0 || Math.abs(o.l[1] - p.l[1]) > 0.7 || Math.hypot(o.l[0] - q.l[0], o.l[2] - q.l[2]) > 0.3) continue;
      set.push(j); q = o;
    }
    if (set.length < 4) return false;
    const mid = set[set.length >> 1], m = nowMat(S, mid), lz = Math.hypot(m[8], m[9], m[10]), L = lz * 2.4; if (L < 1.4) return false;
    const n = set.length, len = Math.min(L * R2(0.4, 0.85), 3.2), off = (L - len) * J2(0.5), lx = Math.hypot(m[0], m[1], m[2]);
    _bx.set(m[0] / lx, m[1] / lx, m[2] / lx); _bz.set(m[8] / lz, m[9] / lz, m[10] / lz); _by.crossVectors(_bz, _bx).normalize(); _bx.crossVectors(_by, _bz);
    _so.quat.setFromRotationMatrix(_m.makeBasis(_bx, _by, _bz)); _so.color = p.v; _so.ext = _se; _so.pin = false; _so.kd = 1; _so.scale.x = n / 5; _so.scale.y = 1; _so.scale.z = len;
    _se[0] = Math.min(0.4, len * 0.2) * R2(0.4, 1); _se[1] = Math.min(0.4, len * 0.2) * R2(0.4, 1); _se[2] = J2(0.05); _se[3] = rr();
    _pv.set(m[12] + _bz.x * off, m[13] + _bz.y * off, m[14] + _bz.z * off); frameVel(S, m[13] - S.gy, _fv);
    _vv.set(wx * 0.16 + _fv[0] + J2(1.5), 1 + rr() * 3 + _fv[1], wz * 0.16 + _fv[2] + J2(1.5));
    const got = D.spawn('clump', _pv, _vv, _so) >= 0;
    for (const j of set) {
      // what the section left behind of each board goes on its own
      if (!got) breakLumber(S, 'plank', nowMat(S, j), pieces[j].v, wx, wz, {});
      else if (L - len > 0.7 && rr() < 0.6) { const b = nowMat(S, j), k = (L - len) / L * 0.8, t = off > 0 ? -1 : 1, s0 = (1 - k) * 0.5 * L * t; b[12] += _bz.x * s0; b[13] += _bz.y * s0; b[14] += _bz.z * s0; b[8] *= k; b[9] *= k; b[10] *= k; breakLumber(S, 'plank', b, pieces[j].v, wx, wz, {}); }
      drop(S, j);
    }
    emitBurst(S, _pv.x, _pv.y, _pv.z, 0, 2); return true;
  }

  // ---- roof sheets peel before they fly: the loose end lifts, the fold runs up the sheet, the last nails go
  const peels = [];
  function startPeel(S, i, wx, wz) {
    const p = pieces[i], e = S.M.elements, lee = pieces[i].l[0] * (wx * e[0] + wz * e[2]) > 0;
    const slot = D.hold('tin', [p.t === 'panel' ? 2 : 0, p.v[1], p.v[2], p.v[3]], [0, -1, 0, 0]);
    if (slot < 0) { failPiece(S, i, wx, wz); return; }
    pState[i] = 2; D.hide(p.t, pSlot[i]);
    // wind comes under the eave on the near slope and under the ridge on the far one
    peels.push({ S, i, slot, t: 0, dur: S.fall > 0 ? 0.2 : R2(0.35, 1.25), lee, A: R2(1.2, 2.3), ph: rr() * 9, fr: R2(17, 27), wx, wz });
  }
  function stepPeels(dt) {
    for (let n = peels.length - 1; n >= 0; n--) {
      const q = peels[n], S = q.S, p = pieces[q.i]; q.t += dt; const k = Math.min(1, q.t / q.dur);
      now.set(p.m); if (S.th > 0) rackMat(S, now, p.l);
      if (q.lee) for (const c of [0, 1, 2, 8, 9, 10]) now[c] = -now[c];
      const lift = k * k * (3 - 2 * k), A = q.A * lift + 0.32 * Math.sin(q.t * q.fr + q.ph) * Math.min(1, k * 5) * (1 - 0.5 * k), f = -0.98 + 1.7 * Math.pow(k, 1.4);
      if (k < 1) { D.pose('tin', q.slot, now, Math.max(-0.06, A), f, 0, 0.1 * k); continue; }
      // free. Half of them have torn across at the fold and go as two
      peels[n] = peels[peels.length - 1]; peels.pop(); S.failed++; pState[q.i] = 1;
      const lz = Math.hypot(now[8], now[9], now[10]), zx = now[8] / lz, zy = now[9] / lz, zz = now[10] / lz, ly = Math.hypot(now[4], now[5], now[6]), ny = now[5] / ly, len = lz * 2.6;
      frameVel(S, now[13] - S.gy, _fv);
      const V0 = _w.x * 0.28 + now[4] / ly * 4 + _fv[0], V1 = 3.5 + rr() * 4 + ny * 2 + _fv[1], V2 = _w.z * 0.28 + now[6] / ly * 4 + _fv[2], ox = now[0], oy = now[1], oz = now[2], ol = Math.hypot(ox, oy, oz), om = R2(3, 9) * (rr() < 0.8 ? -1 : 1) / Math.max(0.7, len / 2.6);
      const split = len > 1.7 && rr() < 0.55, cut = split ? R2(0.35, 0.65) : 1;
      if (split) {
        const l2 = len * (1 - cut), at = len * cut * 0.5;
        _so.quat.setFromRotationMatrix(_m.makeBasis(_bx.set(ox / ol, oy / ol, oz / ol), _by.set(now[4] / ly, now[5] / ly, now[6] / ly), _bz.set(zx, zy, zz)));
        _so.color = [p.t === 'panel' ? 2 : 0, p.v[1], rr(), rr()]; _so.ext = null; _so.pin = false; _so.kd = 1; _so.scale.x = ol; _so.scale.y = 1; _so.scale.z = l2 / 2.6;
        _pv.set(now[12] + zx * at, now[13] + zy * at, now[14] + zz * at); _vv.set(V0 * 0.8 + J2(3), V1 * 0.6, V2 * 0.8 + J2(3)); D.spawn('tin', _pv, _vv, _so);
        const s0 = (len - len * cut) * 0.5; now[12] -= zx * s0; now[13] -= zy * s0; now[14] -= zz * s0; for (const c of [8, 9, 10]) now[c] *= cut;
      }
      D.pose('tin', q.slot, now, q.A * R2(0.6, 1), R2(0.1, 0.7), J2(0.4), R2(0.14, 0.36));
      D.launch('tin', q.slot, V0 + J2(2), V1, V2 + J2(2), ox / ol * om + J2(1.5), oy / ol * om + J2(2), oz / ol * om + J2(1.5));
      emitBurst(S, now[12], now[13], now[14], rr() < 0.6 ? 0 : 4);
      // a sheet never leaves whole: scraps tear off it as it goes, small ones far more often than large
      for (let k = 0, ns = 2 + ((rr() * rr() * 7) | 0); k < ns && !crowded(); k++) {
        const s0 = R2(0.14, 0.34) + rr() * rr() * 0.6, at = J2(len * 0.5);
        _sp.scale.x = s0; _sp.scale.y = 1; _sp.scale.z = s0 * R2(0.6, 1.5); _sp.color[0] = p.t === 'panel' ? 1 : rr() < 0.12 ? 0.5 : 0; _sp.color[1] = p.v[1]; _sp.color[2] = rr(); _sp.color[3] = rr();
        _pv.set(now[12] + zx * at + J2(0.4), now[13] + zy * at + J2(0.4), now[14] + zz * at + J2(0.4)); _vv.set(V0 * R2(0.5, 1.1) + J2(5), V1 * R2(0.4, 1.2) + rr() * 4, V2 * R2(0.5, 1.1) + J2(5));
        D.spawn('scrap', _pv, _vv, _sp);
      }
      D.chips(14, 4, now[12], now[13], now[14], V0 * 0.5, V1 * 0.4, V2 * 0.5, 5, 0.09, 1.2);
    }
  }

  /** One piece lets go. Boards and timbers break, siding and shingles tear, everything else flies as it is. o: see breakLumber. */
  function failPiece(S, i, wx, wz, o = {}) {
    S.surge = Math.min(0.2, S.surge + 0.005); hit(S);
    const p = pieces[i], t = p.t, slot = pSlot[i];
    if (!t) { drop(S, i); looseFail(S, i, wx, wz); return; }
    if (t === 'plank' && !o.pin && (p.role === 'wall' || p.role === 'gable' || p.role === 'door') && rr() < 0.32 && sectionFail(S, i, wx, wz)) return;
    const m = nowMat(S, i); drop(S, i);
    const wood = t === 'plank' || t === 'beam';
    if (!o.pin || rr() < 0.3) emitBurst(S, m[12], m[13], m[14], t === 'sqbale' || t === 'bale' ? 2 : wood ? (p.v[0] < 0 && rr() < 0.4 ? 1 : 0) : 4, t === 'sqbale' ? 3 : 1);
    if (wood && slot >= 0 && t === 'beam' && pRole[i] === 1 && m[9] > Math.hypot(m[8], m[10]) && rr() < 0.65) {
      // a snapped post: the stub stays in the ground with a splintered top, leaning the way it was pushed
      const L = Math.hypot(m[8], m[9], m[10]) * 4, keep = Math.min(0.45, R2(0.25, 1.5) / L), len = L * keep, lean = S.th > 0 ? R2(0, 0.35) : J2(0.1), sx = Math.hypot(m[0], m[1], m[2]), sy = Math.hypot(m[4], m[5], m[6]);
      _bz.set(S.dx * lean + J2(0.05), 1, S.dz * lean + J2(0.05)).normalize(); _bx.set(m[0], m[1], m[2]).normalize(); _by.crossVectors(_bz, _bx).normalize(); _bx.crossVectors(_by, _bz);
      _q.setFromRotationMatrix(_m.makeBasis(_bx, _by, _bz)); const base = p.m[13] - Math.abs(p.m[9]) * 2;
      D.put('timber', p.v, [0, Math.min(0.4, len * 0.5) * R2(0.5, 1), 0, rr()], p.m[12] + _bz.x * len / 2, base + _bz.y * len / 2, p.m[14] + _bz.z * len / 2, _q.x, _q.y, _q.z, _q.w, sx, sy, len);
      D.hide(t, slot); const k = 1 - keep; for (let c = 0; c < 3; c++) { m[12 + c] += m[8 + c] * 2 * keep; m[8 + c] *= k; } breakLumber(S, t, m, p.v, wx, wz, { ...o, whole: 0.5 }); return;
    }
    if (wood && (slot < 0 || rr() > (o.pin ? 0.25 : 0.22))) { if (slot >= 0) D.hide(t, slot); breakLumber(S, t, m, p.v, wx, wz, o); return; }
    const heavy = HEAVY.has(t), k = o.k ?? (heavy ? 0.12 : 0.3); frameVel(S, m[13] - S.gy, _fv); if (o.pin) { _fv[0] *= 0.45; _fv[2] *= 0.45; }
    const vx = wx * k + pOx[i] * 3 + J2(1.5) + _fv[0], vy = (o.up ?? 3) * R2(0.3, heavy ? 1.2 : 3) + _fv[1], vz = wz * k + pOz[i] * 3 + J2(1.5) + _fv[2];
    if (slot < 0) {
      // siding, shingles, sash: torn down to pieces of no particular size
      _m.fromArray(m).decompose(_p3, _so.quat, _s); _so.color = p.v; _so.ext = null; _so.pin = !!o.pin; _so.kd = o.kd ?? 1; _so.tilt = J2(0.3);
      const two = t !== 'window' && rr() < 0.55 && !crowded(), a = two ? R2(0.3, 0.6) : R2(0.6, 1);
      for (let c = 0; c < (two ? 2 : 1); c++) {
        const f = c ? 1 - a : a; _so.scale.x = _s.x * (t === 'window' ? 1 : f); _so.scale.y = _s.y; _so.scale.z = _s.z * (t === 'window' ? 1 : R2(0.6, 1)); const at = two ? (c ? a / 2 : -(1 - a) / 2) * NOM[t][0] : 0;
        _pv.set(m[12] + m[0] * at, m[13] + m[1] * at, m[14] + m[2] * at); _vv.set(vx + J2(2), vy + rr() * 2, vz + J2(2)); D.spawn(t, _pv, _vv, _so);
      }
      return;
    }
    const spread = D.pools[t].cfg.spin;
    if (D.launch(t, slot, vx, vy, vz, J2(spread / 2), J2(spread / 2), J2(spread / 2), o.kd ?? 1, !!o.pin, J2(0.35)) < 0) D.hide(t, slot);
  }

  // ------------------------------------------------------------------ buildings with a frame fail in order
  // The clock S.prog runs in seconds of a steady strong blow. Roof first, from the eave the wind reaches; then the wall it
  // leans on, opening outward from a weak spot; then the far wall is blown out from inside; the frame, with nothing left to
  // brace it, leans, and at S.frame.Tc it goes over.
  const bump = (v, k) => { const q = Math.sin(v * 12.9898 + k * 78.233) * 43758.5453; return q - Math.floor(q); };
  function planFrame(S, wx, wz) {
    const F = S.frame, e = S.M.elements, l = Math.hypot(wx, wz) || 1, lx = (wx * e[0] + wz * e[2]) / l, lz = (wx * e[8] + wz * e[10]) / l, ux = lx > 0 ? -1 : 1, uz = lz > 0 ? -1 : 1;
    S.plan = true; S.dx = wx / l; S.dz = wz / l; S.skew = uz * R2(0.15, 0.4);
    const sd = [0, 1, 2, 3].map(() => [J2(0.75), J2(0.75)]);                         // two weak spots per wall, as a share of its half length
    const roofT = (x, y, z) => { const u = 0.5 - 0.5 * z * uz / (F.L * 0.5), up = y > F.brk - 0.4 || F.brk >= F.Hr && y > (F.He + F.Hr) / 2 + 0.6, wind = x * ux >= 0;
      return (wind ? (up ? 0.55 + 1.3 * u : 1.3 * u) : (up ? 1.2 + 1.5 * u : 2.3 + 1.9 * u)) + 0.85 * bump(Math.floor(z / 1.9), S.id + (up ? 3 : 0) + (wind ? 7 : 0)); };
    const wallT = (x, z) => {
      const long = Math.abs(Math.abs(x) - F.W / 2) < Math.abs(Math.abs(z) - F.L / 2), sg = Math.sign(long ? x : z), a = long ? z : x, half = (long ? F.L : F.W) / 2, windward = long ? sg === ux : sg === uz;
      const w = sd[(long ? 0 : 2) + (sg > 0 ? 1 : 0)], d = Math.min(Math.abs(a - w[0] * half), Math.abs(a - w[1] * half) + 1.2);
      return (windward ? (long ? 1.5 : 1.9) : (long ? 2.8 : 2.5)) + 0.36 * d;
    };
    for (let i = S.first; i < S.first + S.n; i++) {
      const p = pieces[i], [x, y, z] = p.l; let t = 1e9; pTh[i] = R2(0.3, 1.25) * (y > F.He ? 0.85 : 1);
      switch (p.role) {
        case 'roof': t = x * ux < 0 && rr() < (y > F.brk - 0.4 ? 0.14 : 0.38) ? 1e9 : roofT(x, y, z) + (p.t === 'gpanel' || p.t === 'panel' ? 0 : 0.2) + rr() * 0.3; break;
        case 'cupola': t = R2(1.5, 2.1); break;
        case 'purlin': case 'ridge': t = rr() < 0.75 ? roofT(x, y, z) + R2(0.6, 2) : 1e9; break;
        case 'rafter': t = rr() < 0.6 ? roofT(x, y, z) + R2(1, 2.6) : 1e9; break;
        case 'wall': case 'window': case 'gable': t = rr() < (Math.abs(x) > F.W / 2 - 0.6 && x * ux < 0 ? 0.45 : 0.2) ? 1e9 : wallT(x, z) + rr() * 0.4 - (p.role === 'gable' && y > F.He ? 0.3 : 0); break;
        case 'trim': t = y > F.He - 0.2 ? roofT(x, y, z) + R2(0.2, 1) : wallT(x, z) + R2(0, 0.6); break;
        case 'door': case 'track': t = R2(2.3, 2.7) + (x > 0 ? 0.9 : 0) + rr() * 0.12; break;
        case 'girt': t = rr() < 0.55 ? wallT(x, z) + R2(0.5, 1.8) : 1e9; break;
        case 'beam': t = R2(3, 5); break;
        case 'plate': if (y < 1) { t = rr() < 0.4 ? 4.5 : 1e9; pTh[i] = rr() < 0.5 ? 0.6 : 99; } break;
        case 'floor': t = rr() < 0.3 ? R2(3.6, 5) : 1e9; break;
        default:
      }
      pT[i] = t;
    }
  }
  function stepFrame(S, dt, W) {
    const F = S.frame, wx = _w.x, wz = _w.z;
    if (!S.plan) { if (W < F.w0 && !S.sweep) return; planFrame(S, wx, wz); S.active = true; S.rack = DT.rackOpen(S.M, S.gy, F.W / 2 + F.pad, F.L / 2 + F.pad + (F.brk < F.Hr ? 1.6 : 0)); }
    S.peak = Math.max(S.peak, W); plume(S, dt, wx, wz, W); yardStreaks(S, dt, wx, wz, W);
    // a blow that is not strong enough strips part of the roof and stops there; once the wind is inside, nothing stops it
    const lim = S.sweep || S.fall > 0 || S.prog > 1.5 ? 99 : (S.peak - F.w0) / 2.6 * F.Tc + 0.9;
    if (S.prog < lim) S.prog += dt * (S.sweep ? 2.2 : clamp(0.8 + (W - F.w0) / 24, 0.55, 1.5));
    const end = S.first + S.n; let left = 16;
    if (S.fall === 0) {
      const want = 0.42 * Math.pow(clamp((S.prog - 1.2) / (F.Tc - 1.2), 0, 1), 1.3); S.th += (want + (want > 0.01 ? 0.012 * Math.sin(simT * 5.1) + 0.008 * Math.sin(simT * 8.7) : 0) - S.th) * Math.min(1, dt * 5);
      if (S.prog > F.Tc) { S.fall = 1e-6; S.om = 0.12; D.pile(S.x + S.dx * F.He * 0.4, S.z + S.dz * F.He * 0.4, S.M.elements[8], S.M.elements[10], F.L * 0.5 + 1.5, F.W * 0.5 + 1.5); }
    } else {
      S.fall += dt; S.om += (9.81 / F.He * 1.25 * Math.sin(S.th) + 0.5) * dt; S.th = Math.min(1.42, S.th + S.om * dt); left = 40;
      // the air driven out from under it and the dirt it lands in
      if (S.cool <= 0 && ctx.particles && S.th > 0.35) {
        S.cool = 0.03; const a = (rr() - 0.5) * F.L, b = J2(F.W * 0.5), k = F.He * Math.sin(S.th), e = S.M.elements;
        _pv.set(S.x + e[8] * a + e[0] * b + S.dx * k, S.gy + 0.8, S.z + e[10] * a + e[2] * b + S.dz * k); _vv.set(S.dx * 7 + J2(4) + wx * 0.12, 2 + rr() * 3, S.dz * 7 + J2(4) + wz * 0.12);
        _po.size = R2(2, 3.6); _po.count = 1; _po.spread = 4; _po.life = 4.2; _po.alpha = 0.34; ctx.particles.emit('dust', _pv, _vv, _po);
        D.chips(16, rr() < 0.5 ? 3 : rr() < 0.6 ? 0 : 2, _pv.x, _pv.y, _pv.z, S.dx * 5, 5, S.dz * 5, 6, 0.09, 2);
      }
    }
    const fallen = S.fall > 0 && (S.th > 1.38 || S.fall > 3);
    // what was inside and what the frame grinds up on the way down: short stuff that fills the gaps in the heap
    if (S.fall > 0 && S.th > 0.5 && !crowded()) for (let k = 0; k < 8; k++) {
      const a = J2(0.44) * F.L * (0.35 + 0.65 * rr()), b = J2(0.44) * F.W * (0.25 + 0.75 * rr()), h = R2(0.4, F.He * Math.cos(S.th) + 0.5), e = S.M.elements, r = rr(), kind = r < 0.7 ? 'splint' : r < 0.86 ? 'tin' : r < 0.95 ? 'clump' : 'timber';
      _eu.set(J2(1), rr() * TAU, J2(1), 'YXZ'); _so.quat.setFromEuler(_eu); _so.color = [kind === 'tin' ? 0 : rr() < 0.6 ? -R2(0.4, 0.8) : 0, R2(0.2, 0.7), rr(), rr()]; _so.ext = null; _so.pin = true; _so.kd = 0.08; _so.tilt = J2(0.9);
      _so.scale.x = kind === 'splint' ? R2(0.7, 1.7) : R2(0.7, 1); _so.scale.y = kind === 'timber' ? 0.7 : 1; _so.scale.z = kind === 'splint' ? 0.5 + 3 * rr() * rr() : kind === 'timber' ? R2(1.2, 3.6) : kind === 'tin' ? R2(0.35, 0.8) : R2(0.8, 1.6);
      _pv.set(S.x + e[8] * a + e[0] * b + S.dx * h * Math.sin(S.th), S.gy + h, S.z + e[10] * a + e[2] * b + S.dz * h * Math.sin(S.th)); _vv.set(S.dx * 2 + J2(1.5), -1, S.dz * 2 + J2(1.5)); D.spawn(kind, _pv, _vv, _so);
    }
    for (let i = S.first; i < end; i++) {
      if (pState[i] !== 0) continue;
      const p = pieces[i];
      if (S.fall > 0 && pTh[i] < 90 && (fallen || S.th > pTh[i])) {
        // most of the frame ends in the heap; the loose stuff on top of it still blows away
        const free = rr() < (p.t === 'beam' ? 0.12 : p.t === 'plank' ? 0.2 : p.t === 'gpanel' ? 0.5 : 0.2);
        failPiece(S, i, wx, wz, free ? { k: 0.12, up: 1.5 } : { k: 0.015, up: 0.4, pin: true, kd: p.t === 'beam' || p.t === 'sqbale' ? 0.1 : 0.07 }); if (--left <= 0) break; continue;
      }
      if (S.prog < pT[i]) continue;
      if (p.role === 'roof' && pSlot[i] >= 0) startPeel(S, i, wx, wz); else failPiece(S, i, wx, wz, p.t === 'beam' ? { k: 0.08 } : {});
      hit(S); if (--left <= 0) break;
    }
    if (fallen && left > 0 && !peels.some((q) => q.S === S)) { S.done = true; S.th = 0; DT.rackClose(S.rack); S.rack = -1; for (let i = S.first; i < end; i++) if (pState[i] === 0 && pSlot[i] >= 0) poseStatic(S, i); return; }
    if (S.rack >= 0) DT.rackPose(S.rack, S.th, S.dx, S.dz, S.skew / (F.L * 0.5));
    if (S.th > 0.002) for (let i = S.first; i < end; i++) if (pState[i] === 0 && pSlot[i] >= 0) poseStatic(S, i);
  }
  /** Put a building's own instanced piece where the lean of the frame has carried it. */
  function poseStatic(S, i) { const p = pieces[i], pool = D.pools[p.t]; now.set(p.m); if (S.th > 0) rackMat(S, now, p.l); pool.mat.set(now, pSlot[i] * 16); D.markDirty(pool, pSlot[i]); }
  const smooth = (x) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };

  /** Resolve a structure already swept: the footing, a heap lying the way the wind went, and litter downwind of it. */
  function resolveInstant(S) {
    if (S.state === 2) return; S.state = 2; S.active = true; S.done = true;
    const sto = st(), a0 = Math.atan2(sto.vz || 0, sto.vx || 6) + J2(0.7), dx = Math.cos(a0), dz = Math.sin(a0), h0 = S.frame ? S.frame.He : 3; let puts = 0; { const F = S.frame, e = S.M.elements; if (F) D.pile(S.x + dx * h0 * 0.4, S.z + dz * h0 * 0.4, e[8], e[10], F.L * 0.5 + 1.5, F.W * 0.5 + 1.5); else D.pile(S.x + dx * 1.8, S.z + dz * 1.8); }
    for (let i = S.first; i < S.first + S.n; i++) {
      if (pState[i] !== 0) continue; pState[i] = 1;
      if (pPart[i] > 0) DT.hide(pPart[i]);
      const p = pieces[i], t = p.t; if (!t) continue;
      const slot = pSlot[i], r = rr();
      if (slot >= 0 && r > (t === 'beam' ? 0.6 : 0.4)) { D.hide(t, slot); continue; }
      if (slot < 0 && (puts > 90 || r > 0.22)) continue;
      const m = p.m, sx = Math.hypot(m[0], m[1], m[2]), sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10]), name = t === 'plank' ? 'splint' : t === 'gpanel' ? 'tin' : t, cfg = D.pools[name].cfg;
      const heap = rr() < 0.62, d = heap ? 0 : 6 + rr() * rr() * 70, sp = heap ? 3.6 : 4 + d * 0.3, X = (heap ? S.x : p.x) + dx * (h0 * 0.6 + d) + (rr() + rr() + rr() - 1.5) * sp, Z = (heap ? S.z : p.z) + dz * (h0 * 0.6 + d) + (rr() + rr() + rr() - 1.5) * sp;
      const len = t === 'plank' ? R2(0.4, 2.6) : sz, half = cfg.dim[2] * len, yaw = rr() * TAU, side = cfg.rest.length > 1 && rr() < 0.5, th = Math.abs(side ? cfg.dim[0] * sx : cfg.dim[1] * sy);
      let h = 0, k = 0; if (heap && !cfg.rest.includes(2)) { const q = D.restOn(X, Z, Math.sin(yaw), Math.cos(yaw), half, rr() < 0.5 ? -1 : 1); h = q.h; k = q.k; D.heapAdd(X, Z, Math.sin(yaw), Math.cos(yaw), half, h + th, k, th); }
      _eu.set(cfg.rest.includes(2) ? Math.PI / 2 : -Math.atan(k), yaw, J2(0.08) + (side ? Math.PI / 2 : 0), 'YXZ'); _qe.setFromEuler(_eu);
      const Y = terrainHeight(X, Z) + (cfg.rest.includes(2) ? half : h + th) + 0.02;
      if (name !== t) { if (slot >= 0) D.hide(t, slot); D.put(name, p.v, null, X, Y, Z, _qe.x, _qe.y, _qe.z, _qe.w, sx, sy, name === 'splint' ? len : sz); puts++; }
      else if (slot >= 0) D.place(t, slot, X, Y, Z, _qe.x, _qe.y, _qe.z, _qe.w, sx, sy, sz); else { D.put(t, p.v, null, X, Y, Z, _qe.x, _qe.y, _qe.z, _qe.w, sx * R2(0.3, 0.8), sy, sz * R2(0.4, 0.9)); puts++; }
    }
    if (S.collider) S.collider.dead = true;
    if (S.collider2) S.collider2.dead = true;
  }

  const _hd = new THREE.Matrix4(), _wr = new THREE.Matrix4(), _hw = new THREE.Matrix4(), _tr = new THREE.Matrix4();
  function updateWindmill(wm, dt, wx, wz) {
    // yaw to face upwind; the wheel follows the wind speed and over-speeds
    const hw = Math.hypot(wx, wz);
    if (hw > 1) { let d = Math.atan2(-wx, -wz) - wm.yaw; d = Math.atan2(Math.sin(d), Math.cos(d)); wm.yaw += d * Math.min(1, dt * 1.2); }
    wm.omega += (Math.min(18, 0.55 * hw) - wm.omega) * Math.min(1, dt * 1.5);
    wm.phase = (wm.phase + wm.omega * dt) % TAU;
    _tr.makeTranslation(0, wm.hh, 0); _hd.multiplyMatrices(wm.S.M, _tr); _hd.multiply(_wr.makeRotationY(wm.yaw));
    _hw.copy(_hd).multiply(_wr.makeRotationZ(wm.phase));
    for (const a of wm.anim) {
      if (pState[a.id] !== 0) continue;
      _m.multiplyMatrices(a.wheel ? _hw : _hd, a.head);
      const pool = D.pools[typeNames[pType[a.id]]]; pool.mat.set(_m.elements, pSlot[a.id] * 16); D.markDirty(pool, pSlot[a.id]);
    }
  }

  function update(dt) {
    const sto = st(); if (!sto) return;
    simT += dt;
    const cam = ctx.camera.position;
    sweepCheck -= dt;
    const doSweep = sweepCheck <= 0; if (doSweep) sweepCheck = 0.25;
    for (let si = 0; si < structs.length; si++) {
      const S = structs[si]; if (S.state === 2) continue;
      S.cool -= dt;
      const dx = sto.x - S.x, dz = sto.z - S.z, dist = Math.hypot(dx, dz);
      const wm = S.windmill;
      if (dist > 1500 && !S.active) {
        if (wm && Math.hypot(cam.x - S.x, cam.z - S.z) < 2600) { sto.gustyWindAt(S.x, S.gy + 12, S.z, _w); updateWindmill(wm, dt, _w.x, _w.z); }
        continue;
      }
      sto.gustyWindAt(S.x, S.gy + 7, S.z, _w);
      const W = Math.hypot(_w.x, _w.z, _w.y * 0.4);
      if (wm) updateWindmill(wm, dt, _w.x, _w.z);
      if (S.done) continue;
      if (doSweep && S.n && !S.sweep && sto.hit(S.x, S.z, 1) && sto.x - S.x > 30) { S.sweep = true; S.sweepT = simT; }
      if (S.stir && W > S.minThr * 0.58) stir(S, W, dt);
      if (S.frame) {
        stepFrame(S, dt, W);
        if (S.collider && !S.collider.dead && S.n && S.failed > 0.4 * S.n) S.collider.dead = true;
        continue;
      }
      if (!S.active) { if (W < S.minThr && !S.sweep) continue; S.active = true; S.t0 = simT; }
      S.surge *= Math.exp(-0.5 * dt);
      const t = simT - S.t0, ux = dx / (dist + 1e-3), uz = dz / (dist + 1e-3), dmg = S.n ? S.failed / S.n : 0;
      let launched = 0;
      const end = S.first + S.n;
      for (let i = S.first; i < end; i++) {
        if (pState[i] !== 0) continue;
        const fac = clamp(pOx[i] * ux + pOz[i] * uz, -1, 1), eff = W * (1 + 0.1 * fac + S.surge);
        const go = S.sweep ? (simT - S.sweepT) * 1.4 > pDelay[i] * 0.45 : (t >= pDelay[i] && eff > pThr[i] * (1 - 0.3 * dmg)
          && rr() < dt * (0.22 + 0.5 * Math.max(0, fac) + 1.3 * dmg + 2.5 * Math.max(0, eff / pThr[i] - 1)));
        if (go) { failPiece(S, i, _w.x, _w.z); if (++launched >= 36) break; }
      }
      if (S.collider && !S.collider.dead && dmg > 0.4) { S.collider.dead = true; if (S.collider2) S.collider2.dead = true; }
    }
    if (peels.length) { sto.gustyWindAt(peels[0].S.x, peels[0].S.gy + 7, peels[0].S.z, _w); stepPeels(dt); }
    DT.update(cam); YD.update(cam);
  }

  function reset() {
    pState.fill(0); pSl.fill(0); DT.showAll(); peels.length = 0;
    for (const S of structs) { S.prog = S.peak = S.th = S.om = S.fall = 0; S.plan = S.done = false; S.rack = -1; S.failed = 0; S.state = 0; S.active = false; S.hit = false; S.sweep = false; S.cool = 0; S.surge = 0; S.dust = S.grit = 0; if (S.collider) S.collider.dead = false; if (S.collider2) S.collider2.dead = false; }
    for (const wm of windmills) { wm.yaw = 0; wm.omega = 0; }
    simT = 0; sweepCheck = 0;
    const sto = st(); if (!sto) return;
    for (const S of structs) if (S.n && sto.hit(S.x, S.z, 1.0) && sto.x - S.x > 40) resolveInstant(S);
  }
  reset();
  return { update, reset, structs, count: N, detailTris };
}

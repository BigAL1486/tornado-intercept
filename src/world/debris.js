// Debris: one InstancedMesh per piece type, shared by the static farm structures (farms.js) and everything that flies.
// A structure piece at rest owns a fixed matrix in its slot; when it fails the same slot becomes a dynamic body, so
// destruction is literal and never swaps a mesh. Physics is CPU typed arrays (no allocation in the loop): velocity
// relaxes toward the vortex wind with per-type drag (area/mass), sheets flutter and tumble, then pieces fall, bounce,
// slide and settle as ground litter. An ambient pool keeps the vortex full of debris.
import * as THREE from 'three';
import { bakedParams, BAKED_DECODE } from '../render/bake.js';
import { patchStandard } from '../shaders/common.js';
import { bakeFarmTextures } from './farmTextures.js';
import { makeRng } from '../core/math.js';

const TAU = Math.PI * 2, G = 9.81;
const f1 = (n) => { const s = String(n); return /[.e]/.test(s) ? s : s + '.0'; };

// ------------------------------------------------------------------ geometry
function gridGeo(nu, nv, fn, expect) {
  const pos = [], uv = [], idx = [], o = [0, 0, 0, 0, 0];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) { fn(i / nu, j / nv, o); pos.push(o[0], o[1], o[2]); uv.push(o[3], o[4]); }
  const row = nu + 1;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * row + i; idx.push(a, a + row, a + 1, a + 1, a + row, a + row + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
  g.computeVertexNormals();
  const c = (Math.floor(nv / 2) * row + Math.floor(nu / 2)) * 3, n = g.attributes.normal.array;
  if (n[c] * expect[0] + n[c + 1] * expect[1] + n[c + 2] * expect[2] < 0) { g.setIndex(idx.map((v, k) => idx[k - (k % 3) + [0, 2, 1][k % 3]])); g.computeVertexNormals(); }
  return g;
}

/** Box with flat normals. uvf(face, a, b) -> [u, v] for local face coordinates a,b (metres from the face centre). */
function boxGeo(w, h, d, uvf) {
  const pos = [], nor = [], uv = [], idx = [], hs = [w / 2, h / 2, d / 2];
  const faces = [[1, 1, 1], [1, -1, 1], [0, 1, 0], [0, -1, 0], [2, 1, 2], [2, -1, 2]];
  for (let fi = 0; fi < 6; fi++) {
    const nAx = faces[fi][0], sg = faces[fi][1], tAx = (nAx + 1) % 3, bAx = (nAx + 2) % 3, base = pos.length / 3;
    for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = [0, 0, 0]; p[nAx] = sg * hs[nAx]; p[tAx] = s * hs[tAx]; p[bAx] = t * hs[bAx];
      pos.push(...p); const n = [0, 0, 0]; n[nAx] = sg; nor.push(...n);
      uv.push(...uvf(fi, s * hs[tAx], t * hs[bAx], tAx, bAx));
    }
    // (t x b) . n decides the winding that faces outward
    const cross = (tAx + 1) % 3 === bAx ? 1 : -1;
    if (cross * sg > 0) idx.push(base, base + 1, base + 2, base, base + 2, base + 3); else idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); return g;
}

function tubeInto(acc, p0, p1, r0, r1, seg) {
  const d = new THREE.Vector3().subVectors(p1, p0), len = d.length(); d.normalize();
  const t = Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(d, t).normalize(), v = new THREE.Vector3().crossVectors(d, u);
  const base = acc.pos.length / 3;
  for (let k = 0; k < 2; k++) for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * TAU, r = k ? r1 : r0, c = Math.cos(a), s = Math.sin(a), p = k ? p1 : p0;
    acc.pos.push(p.x + (u.x * c + v.x * s) * r, p.y + (u.y * c + v.y * s) * r, p.z + (u.z * c + v.z * s) * r);
    acc.uv.push(i / seg * (r0 * TAU / 0.16), k * len);
  }
  for (let i = 0; i < seg; i++) { const a = base + i, b = a + seg + 1; acc.idx.push(a, a + 1, b, a + 1, b + 1, b); }
}

/**
 * Lumber with broken ends. Each piece is a box whose two ends are small grids that the vertex shader pulls back by a random
 * amount per corner, so every instance splinters differently. aEnd = (which end -1/0/1, tooth, board number, 0 long side | 1 end grain | +2 batten).
 * list: { w, h, L, nx, ny, x, y, z, id, cross } with cross = lies along x under the others.
 */
function lumber(list) {
  const pos = [], nor = [], uv = [], end = [], idx = [];
  for (const p of list) {
    const { w, h, L, nx, ny, x = 0, y = 0, z = 0, id = 0, cross = false } = p, k0 = cross ? 2 : 0, rows = [-0.5, -1 / 6, 1 / 6, 0.5];
    const put = (a, b, c, na, nb, nc, u, v, e, tooth, kind) => {
      if (cross) { pos.push(c + x, b + y, -a + z); nor.push(nc, nb, -na); } else { pos.push(a + x, b + y, c + z); nor.push(na, nb, nc); }
      uv.push(u, v); end.push(e, tooth, id, kind + k0); return pos.length / 3 - 1;
    };
    // facing decides the corner order, so no side can end up inside out
    const quad = (a, b, c, d) => {
      const P = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]], A = P(a), B = P(b), D = P(d), e1 = B.map((v, i) => v - A[i]), e2 = D.map((v, i) => v - A[i]);
      const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      if (n[0] * nor[a * 3] + n[1] * nor[a * 3 + 1] + n[2] * nor[a * 3 + 2] > 0) idx.push(a, b, c, a, c, d); else idx.push(a, c, b, a, d, c);
    };
    const tooth = (i, j) => (ny > 1 ? i + j * 7 : i);
    for (const [ax, sg] of [[1, 1], [1, -1], [0, 1], [0, -1]]) {
      const n = ax ? nx : ny, row = n + 1, base = pos.length / 3;
      for (let r = 0; r < 4; r++) for (let i = 0; i <= n; i++) {
        const t = i / n - 0.5, a = ax ? t * w : sg * w / 2, b = ax ? sg * h / 2 : t * h, e = r === 0 ? -1 : r === 3 ? 1 : 0;
        put(a, b, rows[r] * L, ax ? 0 : sg, ax ? sg : 0, 0, (ax ? a + w / 2 : b + h / 2 + 0.05) / 0.16, rows[r] * L + L / 2, e, ax ? tooth(i, sg > 0 ? ny : 0) : tooth(sg > 0 ? nx : 0, i), 0);
      }
      for (let r = 0; r < 3; r++) for (let i = 0; i < n; i++) { const q = base + r * row + i; quad(q, q + 1, q + 1 + row, q + row); }
    }
    for (const sg of [-1, 1]) {
      const row = nx + 1, base = pos.length / 3;
      for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) { const a = (i / nx - 0.5) * w, b = (j / ny - 0.5) * h; put(a, b, sg * L / 2, 0, 0, sg, a / 0.16, b / 0.16, sg, tooth(i, j), 1); }
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const q = base + j * row + i; quad(q, q + 1, q + 1 + row, q + row); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('aEnd', new THREE.Float32BufferAttribute(end, 4)); g.setIndex(idx); return g;
}

const hashf = (a, b) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

/** Surface of revolution about y: profile = [[radius, y], ...] from one pole to the other. Normals come from the profile, so there is no seam. */
function revolve(prof, seg) {
  const n = prof.length, nrm = [];
  for (let i = 0; i < n; i++) {
    const a = prof[Math.max(0, i - 1)], b = prof[Math.min(n - 1, i + 1)]; let dr = b[0] - a[0], dy = b[1] - a[1]; const l = Math.hypot(dr, dy) || 1; dr /= l; dy /= l;
    nrm.push([dy, -dr]);
  }
  const g = gridGeo(seg, n - 1, (u, v, o) => { const q = prof[Math.round(v * (n - 1))], a = u * TAU; o[0] = Math.cos(a) * q[0]; o[1] = q[1]; o[2] = Math.sin(a) * q[0]; o[3] = u * TAU * 0.29; o[4] = q[1]; }, [-1, 0, 0]);
  const na = g.attributes.normal.array, row = seg + 1;
  for (let j = 0; j < n; j++) for (let i = 0; i <= seg; i++) { const a = i / seg * TAU, k = (j * row + i) * 3; na[k] = Math.cos(a) * nrm[j][0]; na[k + 1] = nrm[j][1]; na[k + 2] = Math.sin(a) * nrm[j][0]; }
  return g;
}

const SHEET_W = 8 / 9, SHEET_L = 2.6, SILO_R = 3.6, SILO_N = 10, SILO_H = 1.1, SILO_D = TAU / SILO_N;
const SILO_RC = SILO_R * Math.sin(SILO_D / 2) / (SILO_D / 2); // centroid distance of the arc from the axis
const GEO = {
  sheet: () => gridGeo(24, 4, (u, v, o) => {
    const x = (u - 0.5) * SHEET_W, z = (v - 0.5) * SHEET_L, t = Math.abs(2 * v - 1);
    o[0] = x; o[1] = 0.0125 * Math.cos(x * TAU * 9) + 0.07 * t ** 6 * (0.4 + u) + 0.012 * Math.cos(v * 3.1); o[2] = z; o[3] = x; o[4] = z + SHEET_L / 2;
  }, [0, 1, 0]),
  steel: () => gridGeo(2, 30, (u, v, o) => {
    const ph = (u - 0.5) * SILO_D, y = (v - 0.5) * SILO_H, r = SILO_R + 0.0125 * Math.cos(y * TAU * 9);
    o[0] = r * Math.sin(ph); o[1] = y; o[2] = r * Math.cos(ph) - SILO_RC; o[3] = y; o[4] = ph * SILO_R;
  }, [0, 0, 1]),
  wedge: () => gridGeo(12, 4, (u, v, o) => {
    const w = 1.45 * v, x = (u - 0.5) * w, z = (v - 0.5) * 4.07;
    o[0] = x; o[1] = 0.028 * Math.cos(u * TAU * 3) * v; o[2] = z; o[3] = x; o[4] = z + 2.03;
  }, [0, 1, 0]),
  slat: () => gridGeo(4, 6, (u, v, o) => {
    const x = (u - 0.5) * 0.22, z = (v - 0.5) * 1.5, y = 0.05 * (1 - (2 * u - 1) ** 2), a = 0.45 * z, c = Math.cos(a), s = Math.sin(a);
    o[0] = x * c - y * s; o[1] = x * s + y * c; o[2] = z; o[3] = (x + 0.11) / 0.16; o[4] = z + 0.75;
  }, [0, 1, 0]),
  scrap: () => gridGeo(6, 6, (u, v, o) => {
    const x = (u - 0.5) + (hashf(u * 9, v * 7) - 0.5) * 0.08, z = (v - 0.5) + (hashf(u * 5, v * 11) - 0.5) * 0.08;
    const fold = Math.max(0, x * 0.8 + z * 0.5 - 0.1) * 0.7 + 0.07 * Math.sin(x * 11 + z * 6) + 0.04 * (hashf(u * 13, v * 3) - 0.5);
    o[0] = x; o[1] = fold; o[2] = z; o[3] = x + 0.5; o[4] = z + 0.5;
  }, [0, 1, 0]),
  // flat here: tinBend() in the vertex shader gives it corrugation, folds and flutter
  tin: () => gridGeo(32, 9, (u, v, o) => { o[0] = (u - 0.5) * SHEET_W; o[1] = 0; o[2] = (v - 0.5) * SHEET_L; o[3] = o[0]; o[4] = o[2] + SHEET_L / 2; }, [0, 1, 0]),
  splint: () => lumber([{ w: 0.14, h: 0.025, L: 1, nx: 7, ny: 1 }]),
  timber: () => lumber([{ w: 0.15, h: 0.2, L: 1, nx: 4, ny: 4 }]),
  // a piece of wall: five boards still nailed to two girts
  clump: () => lumber([...[0, 1, 2, 3, 4].map((k) => ({ w: 0.19, h: 0.025, L: 1, nx: 4, ny: 1, x: (k - 2) * 0.198, id: k })),
    ...[-1, 1].map((k) => ({ w: 0.12, h: 0.06, L: 1.16, nx: 3, ny: 1, y: -0.043, z: k * 0.28, x: k * 0.05, id: 7 + k, cross: true }))]),
  // a five-foot round bale: settled flat where it sits, edges rolled soft, loose stems standing out all over
  bale: () => {
    const R = 0.75, L = 1.2, nu = 36, nv = 8, sit = (y) => (y < -0.61 ? -0.61 + (y + 0.61) * 0.3 : y > 0.62 ? 0.62 + (y - 0.62) * 0.7 : y);
    const rim = (v) => { const t = Math.max(0, Math.abs(2 * v - 1) - 0.72) / 0.28; return 1 - 0.05 * t * t; };
    const lump = (a, v) => 1 + 0.02 * Math.sin(a * 3 + v * 5) + 0.014 * Math.sin(a * 7 - v * 9 + 1) + 0.012 * Math.sin(v * 17 + a);
    const side = gridGeo(nu, nv, (u, v, o) => {
      const a = u * TAU, r = R * rim(v) * lump(a, v);
      o[0] = Math.cos(a) * r; o[1] = sit(Math.sin(a) * r); o[2] = (v - 0.5) * L; o[3] = u * TAU * R; o[4] = v * L;
    }, [-1, 0, 0]);                          // the middle of the grid is at half a turn
    const out = [side];
    for (const sg of [-1, 1]) out.push(gridGeo(nu, 4, (u, v, o) => {
      const a = u * TAU, r = R * 0.95 * lump(a, (sg + 1) / 2) * Math.max(v, 0.02), x = Math.cos(a) * r, y = sit(Math.sin(a) * r);
      o[0] = x; o[1] = y; o[2] = sg * (L / 2 + 0.025 * Math.sqrt(1 - v * 0.999) + 0.008 * Math.sin(v * 19)); o[3] = x + 0.5; o[4] = y + 0.5;
    }, [0, 0, sg]));
    const pos = [], uv = [], nor = [], idx = [];
    for (let k = 0; k < 130; k++) {
      const h = (n) => hashf(k * 1.7, n), edge = k < 84, a = h(1) * TAU, sg = h(2) < 0.5 ? -1 : 1, z = edge ? sg * L * (0.47 + 0.04 * h(3)) : (h(3) - 0.5) * L * 0.9, r = R * (edge ? 0.95 : 0.99);
      const x = Math.cos(a) * r, y = sit(Math.sin(a) * r); if (y < -0.55) continue;
      const len = 0.03 + 0.1 * h(4) * h(5), b = a + (h(6) - 0.5) * 1.8, dx = Math.cos(b) * len, dy = Math.sin(b) * len, dz = (edge ? sg * h(7) : h(7) - 0.5) * len * 1.3, w = 0.004 + 0.004 * h(8), i0 = pos.length / 3;
      pos.push(x, y, z - w, x, y, z + w, x + dx, y + dy, z + dz); for (let q = 0; q < 3; q++) { nor.push(Math.cos(a), Math.sin(a), 0); uv.push(a * R + q * 0.004, h(9)); }
      idx.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 1);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); out.push(g);
    return mergeGeos(out);
  },
  // a 55-gallon steel drum, axis along y, rolled hoops at a third and two thirds, chimed rim
  drum: () => {
    const r = 0.29, h = 0.44, prof = [[0, -h], [r - 0.012, -h], [r + 0.008, -h + 0.012], [r, -h + 0.03]];
    for (const y of [-0.14, 0.15]) prof.push([r, y - 0.025], [r + 0.012, y], [r, y + 0.025]);
    prof.push([r, h - 0.03], [r + 0.008, h - 0.012], [r, h], [r - 0.012, h - 0.018], [0, h - 0.018]);
    return revolve(prof, 20);
  },
  // the diesel tank off its stand, axis along x: shell, dished heads, weld beads, filler neck and cap
  ftank: () => {
    const r = 0.48, h = 0.73, d = r * 0.22, prof = [], n = 9, sup = (a) => [r * Math.pow(Math.sin(a), 0.5), d * Math.pow(Math.cos(a), 0.75)];
    for (let k = 0; k <= n; k++) { const q = sup((k / n) * Math.PI / 2); prof.push([k ? q[0] : 0, -h - q[1]]); }
    for (const x of [-h + 0.02, 0, h - 0.02]) prof.push([r - 0.002, x - 0.011], [r + 0.006, x - 0.004], [r + 0.006, x + 0.004], [r - 0.002, x + 0.011]);
    for (let k = n; k >= 0; k--) { const q = sup((k / n) * Math.PI / 2); prof.push([k ? q[0] : 0, h + q[1]]); }
    const body = revolve(prof, 28); body.rotateZ(-Math.PI / 2);
    const neck = revolve([[0, 0], [0.045, 0], [0.045, 0.09], [0.06, 0.09], [0.06, 0.13], [0, 0.13]], 10); neck.translate(0.36, r - 0.02, 0);
    return mergeGeos([body, neck]);
  },
  branch: () => {
    const acc = { pos: [], uv: [], idx: [] }, V = (x, y, z) => new THREE.Vector3(x, y, z);
    tubeInto(acc, V(0, 0, -1.5), V(0.05, 0.08, 1.5), 0.07, 0.018, 6);
    tubeInto(acc, V(0, 0.01, -0.6), V(0.5, 0.35, 0.1), 0.035, 0.008, 5);
    tubeInto(acc, V(0.02, 0.03, 0.2), V(-0.55, 0.3, 0.9), 0.03, 0.007, 5);
    tubeInto(acc, V(0.04, 0.05, 0.9), V(0.3, 0.4, 1.4), 0.02, 0.006, 5);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(acc.pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uv, 2)); g.setIndex(acc.idx);
    g.computeVertexNormals(); return g;
  },
};
function mergeGeos(list) {
  const pos = [], nor = [], uv = [], idx = []; let base = 0;
  for (const g of list) {
    pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array); uv.push(...g.attributes.uv.array);
    for (const i of g.index.array) idx.push(i + base); base += g.attributes.position.count;
  }
  const m = new THREE.BufferGeometry();
  m.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); m.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  m.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); m.setIndex(idx); return m;
}
// (timber passes its distance to either end of the piece in vSheet)
// timber faces: u across a 0.16 m board face, v in metres along the length
const timberBox = (w, h, d) => boxGeo(w, h, d, (fi, a, b, tAx, bAx) => (fi >= 4 ? [a / 0.16, b / 0.16] : (bAx === 2 ? [a / 0.16, b + d / 2] : [b / 0.16, a + d / 2])));
const flatBox = (w, h, d) => boxGeo(w, h, d, (fi, a, b, tAx, bAx) => (fi >= 4 ? [a, b] : (tAx === 0 ? [a + w / 2, b + d / 2] : (bAx === 0 ? [b + w / 2, a + d / 2] : [a + h / 2, b + d / 2]))));
// windows use 0..1 across the face
const winBox = (w, h, d) => boxGeo(w, h, d, (fi, a, b, tAx, bAx) => {
  const ua = tAx === 0 ? a / w + 0.5 : a / d + 0.5, vb = bAx === 2 ? b / d + 0.5 : b / w + 0.5;
  return (fi === 0 || fi === 1) ? [tAx === 2 ? vb : ua, tAx === 2 ? ua : vb] : [a, b];
});

// ------------------------------------------------------------------ piece types
// kd = rho*Cd*A/(2m) in 1/m (terminal fall speed = sqrt(g/kd)); lift = flutter amplitude in g; rest = local axes that may point up
// when lying; flat = local axis that is the sheet normal (-1 for bluff pieces).
const SHEET_SHEET = 'vec2(position.x/.889+.5,position.z/2.6+.5)';
const TYPES = {
  // things that only exist once something has broken. ext (aExt): see BREAK_VS and tinBend()
  splint:  { smear: true, geo: 'splint', tex: 'timber', fx: 'broken', uvk: 'vec2(1.,tiS.z)', sheet: 'vec2(.5)', qu: 0, qv: 0, double: false, stat: 0, dyn: 0.42, kd: 0.055, e: 0.28, lift: 0.35, spin: 9, dim: [0.07, 0.0125, 0.5], rest: [1], flat: 1, ext: true },
  timber:  { smear: true, geo: 'timber', tex: 'timber', fx: 'broken', uvk: 'vec2(1.,tiS.z)', sheet: 'vec2(.5)', qu: 0, qv: 0, double: false, stat: 0, dyn: 0.13, kd: 0.010, e: 0.22, lift: 0, spin: 4, dim: [0.075, 0.1, 0.5], rest: [0, 1], flat: -1, ext: true },
  clump:   { smear: true, geo: 'clump', tex: 'timber', fx: 'broken', uvk: 'vec2(1.,tiS.z)', sheet: 'vec2(.5)', qu: 0, qv: 0, double: false, stat: 0, dyn: 0.036, kd: 0.05, e: 0.15, lift: 0.4, spin: 5, dim: [0.5, 0.05, 0.5], rest: [1], flat: 1, ext: true },
  tin:     { smear: true, geo: 'tin', tex: 'galv', fx: 'tin', uvk: 'vec2(1.,tiS.z)', sheet: SHEET_SHEET, qu: 9, qv: 0, double: true, stat: 0, dyn: 0.16, kd: 0.17, e: 0.12, lift: 0.9, spin: 7, dim: [0.44, 0.07, 1.15], rest: [1], flat: 1, ext: true, up: true },
  panel:   { geo: 'sheet', tex: 'red', fx: 'paint', uvk: 'vec2(1.,tiS.z)', sheet: SHEET_SHEET, qu: 9, qv: 0, double: true, stat: 60, dyn: 0, kd: 0.19, e: 0.15, lift: 0.9, spin: 6, dim: [0.44, 0.02, 1.3], rest: [1], flat: 1 },
  gpanel:  { geo: 'sheet', tex: 'galv', fx: 'galv', uvk: 'vec2(1.,tiS.z)', sheet: SHEET_SHEET, qu: 9, qv: 0, double: true, stat: 1800, dyn: 0, kd: 0.19, e: 0.15, lift: 0.9, spin: 6, dim: [0.44, 0.02, 1.3], rest: [1], flat: 1 },
  steel:   { geo: 'steel', tex: 'galv', fx: 'bolt', uvk: 'vec2(tiS.y,tiS.x)', sheet: 'vec2(position.x/2.26+.5,position.y/1.1+.5)', qu: 0, qv: 0, double: true, stat: 1600, dyn: 0.09, kd: 0.2, e: 0.15, lift: 0.6, spin: 4, dim: [1.1, 0.55, 0.1], rest: [2], flat: 2 },
  wedge:   { geo: 'wedge', tex: 'galv', fx: 'galv', uvk: 'vec2(tiS.x,tiS.z)', sheet: 'vec2(position.x/1.45+.5,position.z/4.07+.5)', qu: 0, qv: 0, double: true, stat: 420, dyn: 0.01, kd: 0.22, e: 0.15, lift: 0.8, spin: 5, dim: [0.7, 0.05, 2], rest: [1], flat: 1 },
  plank:   { geo: () => timberBox(0.14, 0.03, 2.4), tex: 'timber', fx: 'timber', uvk: 'vec2(1.,tiS.z)', sheet: 'vec2(1.2-position.z,1.2+position.z)*tiS.z', qu: 0, qv: 0, double: false, stat: 700, dyn: 0, kd: 0.05, e: 0.3, lift: 0.35, spin: 7, dim: [0.07, 0.015, 1.2], rest: [0, 1], flat: -1 },
  beam:    { geo: () => timberBox(0.15, 0.2, 4), tex: 'timber', fx: 'timber', uvk: 'vec2(1.,tiS.z)', sheet: 'vec2(2.-position.z,2.+position.z)*tiS.z', qu: 0, qv: 0, double: false, stat: 6000, dyn: 0, kd: 0.009, e: 0.3, lift: 0, spin: 3, dim: [0.075, 0.1, 2], rest: [0, 1], flat: -1 },
  strut:   { geo: () => boxGeo(0.05, 0.05, 1, (fi, a, b) => [a, b + 0.5]), tex: 'galv', fx: 'galv', uvk: 'vec2(1.,tiS.z)', sheet: 'vec2(.5)', qu: 0, qv: 0, double: false, stat: 6000, dyn: 0.03, kd: 0.02, e: 0.3, lift: 0.1, spin: 6, dim: [0.025, 0.025, 0.5], rest: [0, 1], flat: -1 },
  slat:    { geo: 'slat', tex: 'timber', fx: 'timber', uvk: 'vec2(1.,tiS.z)', sheet: 'vec2(.75-position.z,.75+position.z)*tiS.z', qu: 0, qv: 0, double: true, stat: 500, dyn: 0, kd: 0.04, e: 0.2, lift: 0.6, spin: 8, dim: [0.11, 0.03, 0.75], rest: [1], flat: 1 },
  wall:    { smear: true, geo: () => flatBox(2.4, 0.04, 1.2), tex: 'clap', fx: 'clap', uvk: 'vec2(tiS.x,tiS.z)', sheet: 'vec2(position.x/2.4+.5,position.z/1.2+.5)', qu: 0, qv: 6, double: false, stat: 0, dyn: 0.06, kd: 0.07, e: 0.2, lift: 0.5, spin: 5, dim: [1.2, 0.02, 0.6], rest: [1], flat: 1 },
  shingle: { smear: true, geo: () => flatBox(2.4, 0.04, 1.2), tex: 'shingle', fx: 'shingle', uvk: 'vec2(tiS.x,tiS.z)', sheet: 'vec2(position.x/2.4+.5,position.z/1.2+.5)', qu: 0, qv: 8, double: false, stat: 0, dyn: 0.14, kd: 0.09, e: 0.15, lift: 0.7, spin: 6, dim: [1.2, 0.02, 0.6], rest: [1], flat: 1 },
  window:  { geo: () => winBox(1, 0.08, 1.4), tex: 'window', fx: 'window', uvk: 'vec2(1.)', sheet: 'vec2(.5)', qu: 0, qv: 0, double: false, stat: 0, dyn: 0.02, kd: 0.05, e: 0.1, lift: 0.3, spin: 5, dim: [0.5, 0.04, 0.7], rest: [1], flat: 1 },
  bale:    { geo: 'bale', tex: 'hay', fx: 'hay', uvk: 'vec2(1.)', sheet: 'vec2(.5)', qu: 0, qv: 0, double: false, stat: 260, dyn: 0.01, kd: 0.0012, e: 0.25, lift: 0, spin: 2, dim: [0.75, 0.67, 0.6], rest: [1], flat: -1 },
  sqbale:  { geo: () => boxGeo(0.46, 0.36, 0.92, (fi, a, b, tAx) => (tAx === 2 ? [b, a] : [a, b])), tex: 'hay', fx: 'sqbale', uvk: 'vec2(1.)', sheet: 'vec2(position.z+.5,0.)', qu: 0, qv: 0, double: false, stat: 600, dyn: 0.015, kd: 0.008, e: 0.12, lift: 0, spin: 4, dim: [0.23, 0.18, 0.46], rest: [0, 1], flat: -1 },
  branch:  { smear: true, geo: 'branch', tex: 'timber', fx: 'bark', uvk: 'vec2(1.)', sheet: 'vec2(.5)', qu: 0, qv: 0, double: false, stat: 0, dyn: 0.08, kd: 0.03, e: 0.2, lift: 0.2, spin: 5, dim: [0.2, 0.2, 1.4], rest: [0, 1], flat: -1 },
  // loose yard iron. roll = [radius, local axis of the cylinder]: it rolls when that axis lies level
  drum:    { geo: 'drum', tex: 'galv', fx: 'drum', uvk: 'vec2(1.)', sheet: 'vec2(.5)', qu: 0, qv: 0, double: false, stat: 48, dyn: 0.012, kd: 0.011, e: 0.3, lift: 0, spin: 3, dim: [0.29, 0.44, 0.29], rest: [0, 1, 2], flat: -1, roll: [0.29, 1] },
  ftank:   { geo: 'ftank', tex: 'galv', fx: 'ftank', uvk: 'vec2(1.)', sheet: 'vec2(.5)', qu: 0, qv: 0, double: false, stat: 16, dyn: 0.004, kd: 0.0009, e: 0.12, lift: 0, spin: 1.5, dim: [0.8, 0.48, 0.48], rest: [1, 2], flat: -1, roll: [0.48, 0] },
  scrap:   { geo: 'scrap', tex: 'galv', fx: 'scrap', uvk: 'vec2(tiS.x,tiS.z)', sheet: 'vec2(position.x+.5,position.z+.5)', qu: 0, qv: 0, double: true, stat: 400, dyn: 0.31, kd: 0.06, e: 0.2, lift: 0.5, spin: 8, dim: [0.5, 0.08, 0.5], rest: [1], flat: 1 },
};
const NAMES = Object.keys(TYPES);
// Names other modules use. `scale` multiplies the nominal geometry, `v` is the default variation vector.
// Whatever flies loose is broken or bent, so the whole-piece names fly as their wrecked counterparts.
const ALIAS = {
  plank: { type: 'splint', scale: [1, 1.1, 2.4], kd: 0.05 }, beam: { type: 'timber', scale: [1, 1, 4], kd: 0.009 },
  panel: { type: 'tin', scale: [1, 1, 1], kd: 0.18, red: true }, gpanel: { type: 'tin', scale: [1, 1, 1], kd: 0.18 },
  post: { type: 'timber', scale: [0.8, 0.6, 2], kd: 0.0105, v: [0, 0.3, 0, 0] },
  pole: { type: 'timber', scale: [1.9, 1.4, 9], kd: 0.0067, v: [0, 0.8, 0, 0] },
  sign: { type: 'scrap', scale: [0.75, 1, 0.75], kd: 0.08, v: [2, 0.2, 0, 0] },
};

// ------------------------------------------------------------------ materials
const FRAG_PARS = /* glsl */`varying vec4 vVar; varying vec2 vSheet; varying vec4 vBrk; float tiR(float s){ return fract(sin(s*91.7+13.1)*437.585); }
// distance inside a ragged outline: negative where the sheet has torn away. m = size in metres, d = how deep the tears run
float tiTorn(vec2 uv,vec2 m,float sd,float d){ vec2 p=uv*m, e=min(uv,1.-uv)*m;
  float n=vnoise(p*2.3+sd*31.)*.62+vnoise(p*9.+sd*17.)*.26+vnoise(p*31.+sd*7.)*.12; return min(e.x,e.y)-d*n*n*1.7; }`;
// Broken lumber. aExt: x, y = how far the break runs up the -z and +z end in metres (0 = still sawn square), z = bow in metres, w = seed.
// vBrk: metres past the break at either end, painted side 1 / bare 0 / end grain -1, board number.
const BREAK_VS = /* glsl */`
  { float e=aEnd.x, sd=aExt.w*57., bd=aEnd.z, bat=step(1.5,aEnd.w), cap=step(.5,mod(aEnd.w,2.));
    float dp=e<0.?aExt.x:aExt.y; if(bat>.5) dp=.22;
    float hb=hash11(bd*7.7+sd+e*3.1+2.), h1=hash11(aEnd.y*13.7+bd*5.3+sd*3.+e*1.9+4.);
    float ac=bat>.5?0.:position.x/.14, d=0.;
    if(abs(e)>.5&&dp>.004){
      // the whole end tears off at a slant, and single fibres run on past it
      float sl=(hash11(bd*2.9+sd*1.3+e*5.)-.5)*2., st=hash11(bd*6.1+sd*2.1+e*2.3); d=dp*clamp((.5+sl*ac)*(.35+.65*hb)+(st>.55?.22:.09)*(h1-.5)+(h1>.86?-.3:0.)*st+.04,0.,1.);
      transformed.y=mix(transformed.y,transformed.y*(.3+.7*smoothstep(0.,.5,d/dp)),bat>.5?0.:1.);
    }
    #ifdef TI_CLUMP
      if(bat<.5){ d+=(abs(e)>.5?1.:0.)*dp*1.6*hash11(bd*3.3+sd*1.7+e*7.);
        if(hash11(bd*9.1+sd*2.3)>.86) transformed=vec3(0.);
        float sp=hash11(bd*4.7+sd); transformed.x+=(sp-.5)*.09*position.z*tiS.z; transformed.y+=max(0.,sp-.6)*.5*position.z*position.z*tiS.z; }
      else { float zc=sign(position.z)*.28; transformed.z=zc+(position.z-zc)/tiS.z; }
    #endif
    if(bat>.5) transformed.x-=e*d; else { transformed.z-=e*d/tiS.z; }
    transformed.y+=aExt.z*(1.-4.*position.z*position.z)/max(tiS.y,.01);
    #ifdef USE_MAP
      if(bat<.5) vMapUv.y-=e*d; else vMapUv.y+=position.z*3.;
    #endif
    float za=(transformed.z+.5)*tiS.z, zb=(.5-transformed.z)*tiS.z;
    vBrk=bat>.5?vec4(9.,9.,0.,bd):vec4(aExt.x>.004?za-aExt.x*.7:9.,aExt.y>.004?zb-aExt.y*.7:9.,cap>.5?-1.:step(.5,normal.y),bd); }`;
// Sheet iron. aExt: x = fold angle (rad), y = where the fold line sits (-1..1 along the sheet), z = curl (rad/m), w = flutter (rad).
// Everything on the -z side of the fold is the loose flap; a sheet being peeled keeps its other side nailed flat.
const TIN_FN = /* glsl */`
vec3 tiBp, tiBn;
float tiAng(float v,vec4 e,float sd){ float q=max(-v,0.); return -e.x*smoothstep(0.,.42,q)+e.z*v*step(.02,abs(e.x)+e.w)+e.w*sin(uTime*(15.+9.*fract(sd*7.3))+sd*40.+v*2.6)*min(q*.9+.12,1.); }
void tinBend(vec3 p,vec4 e,vec3 S,float sd){
  float s=p.z*S.z, f=e.y*1.3*S.z, v=s-f, y=0., z=f, dv=v/6.;
  for(int i=0;i<6;i++){ float a=tiAng((float(i)+.5)*dv,e,sd); y+=sin(a)*dv; z+=cos(a)*dv; }
  float a=tiAng(v,e,sd), wild=min(1.,abs(e.x)*.7+e.w*2.), x=p.x*S.x;
  float tw=(fract(sd*13.7)-.5)*1.5*wild*min(max(-v,0.),1.4)+wild*.25*(fract(sd*3.1)-.5)*v;
  // corrugation, then the shallow dents of something that has hit the ground
  float ph=x*9.*6.28318, c=.0125*cos(ph), dc=-.7069*sin(ph);
  vec2 k=vec2(4.1,2.3)+sd*2., q=vec2(x,s)*k+sd*20.; float am=.045*wild;
  c+=am*sin(q.x)*cos(q.y); dc+=am*k.x*cos(q.x)*cos(q.y); float ds=-am*k.y*sin(q.x)*sin(q.y);
  vec3 T=vec3(0.,sin(a),cos(a)), N=vec3(0.,cos(a),-sin(a)), X=vec3(cos(tw),N.yz*sin(tw)), M=vec3(-sin(tw),N.yz*cos(tw));
  tiBp=(vec3(0.,y,z)+X*x+M*c)/S;
  tiBn=normalize(M-X*dc-T*ds)*S;
}`;
const RUST = /* glsl */`
float tiV=tiR(vVar.z*17.+vVar.w);
float tiN=fbm3o(vMapUv*4.+vVar.zw*29.);
float tiEdge=smoothstep(.85,1.,abs(vSheet.y*2.-1.))*.5*tiN;
float tiRust=smoothstep(.25,.6,clamp(vVar.y*(.2+1.3*tiN)+tiEdge*vVar.y*.7,0.,1.));
diffuseColor.rgb=mix(diffuseColor.rgb,mix(vec3(.066,.033,.021),vec3(.150,.076,.040),tiN)*(.75+.5*vnoise(vMapUv*vec2(19.,4.)+vVar.zw*50.)),tiRust*.93);   // old rust is a dull brown, never orange
diffuseColor.rgb*=vec3(1.+.12*(tiV-.5),1.-.08*(tiV-.5),1.-.16*(tiV-.5))*(.82+.34*tiV);
`;
const FX = {
  tin: {
    color: /* glsl */`
      { float sd=vBrk.x; vec2 tm=vec2(.889*vBrk.y,2.6*vBrk.z);
        if(tiTorn(vSheet,tm,sd,vBrk.w)<0.) discard; }` + RUST + /* glsl */`
      if(vVar.x>1.5) diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.16,.045,.035)*(.6+.9*dot(diffuseColor.rgb,vec3(.6))),(gl_FrontFacing?.9:.25)*(1.-tiRust));
      // bright scratches where the sheets have dragged over each other
      float tiScr=(1.-smoothstep(.0,.03,abs(vnoise(vMapUv*vec2(3.,31.)+vVar.zw*40.)-.5)))*smoothstep(.45,.7,vnoise(vMapUv*3.+7.));
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.55,.56,.56),tiScr*.5*(1.-tiRust));`,
    rough: 'roughnessFactor=mix(roughnessFactor*.82,.92,tiRust);', metal: 'metalnessFactor*=(1.-tiRust)*(vVar.x>1.5&&gl_FrontFacing?.15:1.);',
  },
  // aVar.x < 0 red paint, > 0 white, 0 bare; only the side that faced the weather was ever painted
  broken: {
    color: /* glsl */`
      float tiBd=floor(vBrk.w+.5), tiV=tiR(vVar.z*17.+vVar.w+tiBd*3.71), tiPa=vBrk.z>.5?abs(vVar.x)*(tiBd>5.5?0.:1.):0.;
      float tiPn=fbm3o(vMapUv*vec2(2.,.9)+vVar.zw*17.+tiBd*5.)+.3*vnoise(vMapUv*vec2(25.,3.)+tiBd*3.);
      float tiCover=tiPa>.02?smoothstep(.25,.35,tiPa+.55-tiPn):0.;
      vec3 tiPc=(vVar.x>0.?vec3(.56,.55,.5):vec3(.135,.034,.027))*(1.-vVar.y*.5)*(.82+.3*tiV)*(1.-.22*tiPn);
      tiPc=mix(tiPc,vec3(dot(tiPc,vec3(.4,.4,.2)))+.008,.16);
      float tiG=vnoise(vMapUv*vec2(34.,2.2)+tiV*60.), tiL=dot(diffuseColor.rgb,vec3(.33));
      vec3 tiW=diffuseColor.rgb*(.62+.5*tiV)*(1.-vVar.y*.5)*(vBrk.z<.5?.82:1.);
      diffuseColor.rgb=mix(tiW,tiPc,tiCover*(.8+.2*smoothstep(.4,.9,tiPn)));
      // the break shows clean yellow wood that has never seen the weather
      float tiF=1.-smoothstep(0.,1.,min(vBrk.x,vBrk.y)/(.03+.34*tiG*tiG)); if(vBrk.z<-.5&&min(vBrk.x,vBrk.y)<5.) tiF=1.;
      vec3 tiFr=mix(vec3(.21,.155,.10),vec3(.47,.375,.26),.2+.8*tiG)*(.62+1.*tiL)*(.75+.5*tiV);
      diffuseColor.rgb=mix(diffuseColor.rgb,tiFr,tiF*(.55+.4*tiR(vVar.w*9.+tiBd)));`,
    rough: 'roughnessFactor=mix(roughnessFactor,.6,tiCover*(1.-tiF));', metal: '',
  },
  sqbale: { color: 'float tiV=tiR(vVar.z*17.+vVar.w); diffuseColor.rgb=mix(vec3(dot(diffuseColor.rgb,vec3(.35,.45,.2))),diffuseColor.rgb,.62)*vec3(1.04,1.,.86)*(.82+.4*tiV)*(1.-vVar.y*.3); { float tw=min(abs(vSheet.x-.27),abs(vSheet.x-.73)), pk=vnoise(vMapUv*vec2(46.,9.)+tiV*30.); diffuseColor.rgb*=(.62+.62*pk)*(.72+.28*smoothstep(.002,.012,tw)); }', rough: '', metal: '' },
  // painted red iron: x = extra chalky fade, y = rust amount
  paint: { color: RUST + `diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.42,.2,.15)*dot(diffuseColor.rgb,vec3(.5))*2.6,vVar.x*.5);`, rough: 'roughnessFactor=mix(roughnessFactor,.92,tiRust);', metal: 'metalnessFactor*=1.-tiRust;' },
  galv: { color: RUST, rough: 'roughnessFactor=mix(roughnessFactor,.92,tiRust);', metal: 'metalnessFactor*=1.-tiRust;' },
  bolt: {
    color: RUST + /* glsl */`
      { vec2 b1=vec2((fract(vSheet.x*12.)-.5)*.188,(min(abs(vSheet.y-.07),abs(vSheet.y-.93)))*1.1);
        vec2 b2=vec2(min(abs(vSheet.x-.015),abs(vSheet.x-.985))*2.26,(fract(vSheet.y*6.)-.5)*.183);
        float bolt=max(smoothstep(.024,.017,length(b1)),smoothstep(.024,.017,length(b2)))*(1.-vBrk.w);
        diffuseColor.rgb*=1.-.5*bolt; tiRust=max(tiRust,bolt*.5); }`,
    rough: 'roughnessFactor=mix(roughnessFactor,.9,tiRust);', metal: 'metalnessFactor*=1.-tiRust*.8;',
  },
  timber: {
    color: /* glsl */`
      float tiV=tiR(vVar.z*17.+vVar.w);
      float tiPa=abs(vVar.x);
      float tiPn=fbm3o(vMapUv*vec2(2.,.9)+vVar.zw*17.)+.3*vnoise(vMapUv*vec2(25.,3.));
      float tiCover=tiPa>.02?smoothstep(.25,.35,tiPa+.55-tiPn):0.;
      // the same chalked paint over the same grey wood as the walls in farmDetail.js: a flying board must be the one that just left
      vec3 tiPc=(vVar.x>0.?vec3(.56,.55,.5):vec3(.135,.034,.027))*(1.-vVar.y*.5)*(.82+.3*tiV)*(1.-.22*tiPn);
      tiPc=mix(tiPc,vec3(dot(tiPc,vec3(.4,.4,.2)))+.008,.16);
      if(tiPa>.02){
        // torn off its nails, not sawn: one end or both split along the grain
        vec2 tiAm=vec2(step(.45,fract(tiV*7.3)),step(.45,fract(tiV*13.7)))*(.08+.30*fract(tiV*29.));
        float tiJg=vnoise(vec2(vMapUv.x*7.+tiV*50.,tiV*9.))*.65+vnoise(vec2(vMapUv.x*23.+tiV*80.,3.))*.35;
        if(vSheet.x<tiAm.x*tiJg||vSheet.y<tiAm.y*tiJg) discard;
      }
      float tiOld=tiPa>.02?0.:smoothstep(.62,.85,vVar.y); vec3 tiSv=vec3(dot(diffuseColor.rgb,vec3(.33)))*vec3(1.03,1.,.94)*(.45+.95*vnoise(vMapUv*vec2(9.,1.3)+tiV*20.)); tiSv*=1.-.55*smoothstep(.62,.8,vnoise(vMapUv*vec2(24.,.8)+tiV*70.));
      diffuseColor.rgb=mix(mix(diffuseColor.rgb*(.72+.5*tiV)*(1.-vVar.y*(tiPa>.02?0.:.55)),tiSv*(.7+.45*tiV),tiOld*.88),tiPc,tiCover*(.8+.2*smoothstep(.4,.9,tiPn)));`,
    rough: 'roughnessFactor=mix(roughnessFactor,.6,tiCover);', metal: '',
  },
  // painted steel: x picks the enamel (0 blue, 1 brown, 2 grey, 3 olive, 4 red), y = rust
  drum: {
    color: /* glsl */`
      { vec3 tiPl=vVar.x<.5?vec3(.07,.10,.15):vVar.x<1.5?vec3(.16,.075,.04):vVar.x<2.5?vec3(.15,.14,.12):vVar.x<3.5?vec3(.08,.10,.07):vVar.x<4.5?vec3(.108,.046,.038):vec3(.235,.24,.235);
        diffuseColor.rgb=tiPl*(.7+1.5*dot(diffuseColor.rgb,vec3(.33))); }` + RUST + `
      { // chalked where the sun has had it, runs of rust and grime down the sides, a dented, dull finish
        float tiA=vnoise(vMapUv*vec2(2.3,.8)+vVar.zw*30.), tiB=vnoise(vMapUv*vec2(11.,2.)+vVar.zw*70.), tiC=vnoise(vMapUv*vec2(40.,6.)+3.);
        diffuseColor.rgb*=(.62+.62*tiA)*(.85+.3*tiB)*(.9+.2*tiC);
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(dot(diffuseColor.rgb,vec3(.33)))*vec3(1.12,1.05,.92)+.015,.28*smoothstep(.45,.9,tiA)); }`,
    rough: 'roughnessFactor=mix(.7,.95,tiRust);', metal: 'metalnessFactor=0.;',
  },
  // the diesel tank: chalked aluminium paint gone thin, rust breaking out along the welds and creeping up from the belly, a diesel
  // stain down from the filler (vMapUv: metres round the shell from the belly, metres along it)
  ftank: {
    color: /* glsl */`
      { float tiA=vMapUv.x/.29, tiZ=vMapUv.y, tiBel=.5+.5*cos(tiA), tiN=fbm3o(vec2(tiA*1.7,tiZ*3.)+vVar.zw*29.), tiM=vnoise(vec2(tiA*9.,tiZ*2.2)+vVar.zw*70.), tiF=vnoise(vec2(tiA*31.,tiZ*40.));
        float tiWd=min(min(abs(tiZ),abs(abs(tiZ)-.71)),.2), tiRun=vnoise(vec2(tiZ*46.+vVar.z*9.,tiA*1.1));
        vec3 tiPl=vVar.x<4.5?vec3(.105,.052,.044):vec3(.225,.23,.225);
        tiPl*=(.72+.45*tiN)*(.9+.2*tiF)*mix(1.,.72,tiBel)*(1.-.28*smoothstep(.5,.85,tiRun)*(1.-tiBel));
        float tiRust=smoothstep(.50,.66,tiN*.62+.22*tiF+.30*smoothstep(.10,.0,tiWd)+.30*tiBel*tiBel*tiM+.18*(vVar.y-.5));
        vec3 tiRc=mix(vec3(.060,.030,.020),vec3(.135,.070,.038),tiF*.6+tiM*.4);
        diffuseColor.rgb=mix(tiPl,tiRc,tiRust*.9);
        float tiOil=smoothstep(.10,.02,abs(tiZ-.36+.05*(tiM-.5)))*smoothstep(3.5,2.2,abs(tiA-3.1416)+1.2)*(.5+.5*tiN); diffuseColor.rgb*=1.-.6*tiOil; }`,
    rough: 'roughnessFactor=.72;', metal: 'metalnessFactor=0.;',
  },
  bark: { color: 'float tiV=tiR(vVar.z*17.+vVar.w); diffuseColor.rgb*=vec3(.62,.46,.34)*(.7+.5*tiV);', rough: '', metal: '' },
  clap: { color: 'if(tiTorn(vSheet,vec2(2.,1.),vVar.w*3.+vVar.z,.42)<0.) discard; float tiV=tiR(vVar.z*17.+vVar.w); diffuseColor.rgb*=vec3(1.04,1.,.92)*(.82+.3*tiV)*(1.-vVar.y*.4);', rough: '', metal: '' },
  shingle: { color: 'if(tiTorn(vSheet,vec2(2.,1.),vVar.w*3.+vVar.z,.5)<0.) discard; float tiV=tiR(vVar.z*17.+vVar.w); diffuseColor.rgb*=(.7+.6*tiV);', rough: '', metal: '' },
  // vBrk = position in the bale. The ends show the roll; the barrel is under net wrap; the top has bleached and the foot stays damp
  hay: { color: /* glsl */`
      float tiV=tiR(vVar.z*17.+vVar.w), tiQ=length(vBrk.xy), tiCap=step(.6,abs(vBrk.z))*step(tiQ,.72);
      float tiL=dot(diffuseColor.rgb,vec3(.35,.45,.2)), tiN=fbm3o(vBrk.xyz.xz*3.+vBrk.y*2.+tiV*40.);
      diffuseColor.rgb=mix(vec3(tiL),diffuseColor.rgb,.68)*vec3(1.02,.98,.86)*(.8+.4*tiV)*(1.-vVar.y*.25);
      if(tiCap>.5){
        float sp=tiQ/.052+atan(vBrk.y,vBrk.x)/6.28318+.35*vnoise(vBrk.xy*5.+tiV*9.), fd=1.-smoothstep(.25,.7,fwidth(tiQ)/.052);
        float ln=abs(fract(sp)-.5)*2.;
        diffuseColor.rgb*=(.86+.22*hash11(floor(sp)+tiV*50.)*fd)*(1.-.5*fd*smoothstep(.6,1.,ln)*(.4+.6*tiN))*(.72+.5*mix(.5,vnoise(vBrk.xy*70.),fd));
        diffuseColor.rgb*=1.-.35*smoothstep(.3,.0,tiQ);
      } else {
        vec2 nt=vec2(vBrk.z/.036,atan(vBrk.y,vBrk.x)*14.); float fd=1.-smoothstep(.2,.6,fwidth(nt.x));
        float net=max(1.-smoothstep(.05,.13,abs(fract(nt.x)-.5)),.6*(1.-smoothstep(.04,.1,abs(fract(nt.y+.5*floor(nt.x))-.5))));
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.42,.42,.38),.06+.3*net*fd*(.4+.6*tiN));
        diffuseColor.rgb*=1.-.3*smoothstep(.5,.6,abs(vBrk.z));
      }
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(dot(diffuseColor.rgb,vec3(.33)))*vec3(1.,.97,.9),.5*smoothstep(-.3,.6,vBrk.y)*(.4+.8*tiN));
      diffuseColor.rgb*=1.-.5*(1.-smoothstep(-.66,-.3,vBrk.y+.2*tiN));`, rough: '', metal: '' },
  window: { color: 'float tiV=tiR(vVar.z*17.+vVar.w);', rough: '', metal: '', emissive: 'totalEmissiveRadiance+=vec3(1.5,.68,.2)*step(.5,vVar.x)*(1.-smoothstep(.1,.3,roughnessFactor))*(.8+.4*tiV);' },
  scrap: {
    color: 'if(vVar.x<1.5&&tiTorn(vSheet,vec2(1.),vVar.w*3.+vVar.z,.7)<0.) discard;' + RUST + /* glsl */`
      if(vVar.x>1.5){ vec3 sc=vVar.y>.5?vec3(.02,.2,.07):(vVar.y>.3?vec3(.5,.45,.1):vec3(.55,.55,.5)); diffuseColor.rgb=sc*(.35+1.3*dot(diffuseColor.rgb,vec3(.33))); tiRust*=.4; }
      else if(vVar.x>.75){ diffuseColor.rgb=vec3(.30,.07,.05)*(.45+1.4*dot(diffuseColor.rgb,vec3(.33))); }
      else if(vVar.x>.25){ diffuseColor.rgb=vec3(.035,.032,.028)*(.5+dot(diffuseColor.rgb,vec3(.5))); tiRust=1.; }`,
    rough: 'roughnessFactor=mix(roughnessFactor,.92,tiRust);', metal: 'metalnessFactor*=(1.-tiRust)*(vVar.x>.75?0.:1.);',
  },
};

const GRIME = /* glsl */`
      if(vHg<1.2){ float gn=vnoise(vTiWorld.xz*5.+vTiWorld.y*3.), gs=1.-smoothstep(.03,.6,vHg+.4*gn-.12);
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.2,.165,.12)*(.7+.55*gn),gs*.62); diffuseColor.rgb*=1.-.4*(1.-smoothstep(0.,.16,vHg)); }`;
function buildMaterial(name, cfg, tex, U) {
  const fx = FX[cfg.fx];
  const qa = (q) => (q > 0 ? `floor(aVar.z*${f1(q)})/${f1(q)}` : 'aVar.z'), qb = (q) => (q > 0 ? `floor(aVar.w*${f1(q)})/${f1(q)}` : 'aVar.w');
  const tin = name === 'tin', lum = cfg.ext && !tin;
  const corr = { sheet: 1, steel: 2, wedge: 3 }[cfg.geo] || 0, stood = cfg.stat > 0;
  const vertPos = /* glsl */`
    vVar=aVar; vBrk=vec4(${name === 'bale' || name === 'sqbale' ? 'position' : 'vec3(0.)'},${corr ? 'tiFl' : '0.'});${corr === 1 ? ' transformed.y-=.0125*cos(position.x*56.5487)*tiFl;' : ''}
    ${tin ? `transformed=tiBp; vBrk=vec4(aExt.z*13.+aVar.w*7.,tiS.x,tiS.z,.5*min(1.,abs(aExt.x)*.6)*(.25+.75*fract(aVar.w*9.7)));` : 'vec3 tiS=vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz));'}
    vec2 tiK=${cfg.uvk}, tiO=vec2(${qa(cfg.qu)},${qb(cfg.qv)});
    vSheet=${cfg.sheet};
    #ifdef USE_MAP
      vMapUv=vMapUv*tiK+tiO;
    #endif
    #ifdef USE_NORMALMAP
      vNormalMapUv=vNormalMapUv*tiK+tiO;
    #endif
    #ifdef USE_ROUGHNESSMAP
      vRoughnessMapUv=vRoughnessMapUv*tiK+tiO;
    #endif
    #ifdef USE_METALNESSMAP
      vMetalnessMapUv=vMetalnessMapUv*tiK+tiO;
    #endif${lum ? BREAK_VS + `
    #ifdef USE_MAP
      vNormalMapUv=vRoughnessMapUv=vMetalnessMapUv=vMapUv;
    #endif` : ''}`;
  const m = new THREE.MeshStandardMaterial({ ...bakedParams(tex[cfg.tex]), side: cfg.double ? THREE.DoubleSide : THREE.FrontSide });
  // Fast pieces are blurred the way a shutter would: the trailing end is dragged back along the velocity and fades (alpha to coverage).
  // Whole-frame camera blur does not touch moving objects, so this is cheap and local. Pieces that fly loose also dissolve into the dust with distance.
  const dm = cfg.dim, smear = !!cfg.smear, fade = cfg.stat === 0;
  const smearVS = smear ? `
    vBlur=0.;
    { float tiSp=length(aMot.xyz); if(tiSp>7.){ vec3 vh=aMot.xyz/tiSp; vec3 rel=tiWorld.xyz-(modelMatrix*instanceMatrix[3]).xyz;
      float ext=max(max(${f1(dm[0])}*tiS.x,${f1(dm[1])}*tiS.y),${f1(dm[2])}*tiS.z)+.05, u=clamp(.5+.5*dot(rel,vh)/ext,0.,1.), len=min(tiSp*.024,3.2);
      tiWorld.xyz-=vh*(1.-u)*len; vBlur=(1.-u)*clamp(len/(ext*2.+.25),0.,1.)*smoothstep(7.,16.,tiSp); } }` : '';
  const fadeFS = fade ? `
    { float tiDf=smoothstep(420.,1500.,distance(vTiWorld,uCamPos)); if(tiDf>0.){ float tiDh=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715)))); if(tiDh<tiDf*.94) discard; } }` : '';
  const hooks = { vertPars: `attribute vec4 aVar; varying vec4 vVar; varying vec2 vSheet; varying vec4 vBrk;${cfg.ext ? 'attribute vec4 aExt;' : ''}${lum ? 'attribute vec4 aEnd;' : ''}${smear ? 'attribute vec4 aMot; varying float vBlur;' : ''}${name === 'clump' ? '\n#define TI_CLUMP\n' : ''}${tin ? TIN_FN : ''}`, vertPos, fragPars: FRAG_PARS + (smear ? 'varying float vBlur;' : ''), fragColor: BAKED_DECODE + fx.color + fadeFS + (smear ? 'diffuseColor.a*=1.-.62*vBlur;' : ''), fragRough: fx.rough, fragMetal: fx.metal };
  if (smear) { hooks.vertWorld = smearVS; m.alphaToCoverage = true; }
  if (tin) hooks.vertNormal = 'vec3 tiS=vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz)); tinBend(position,aExt,tiS,aVar.w); objectNormal=tiBn;';
  // corrugation finer than a pixel is noise, not detail: flatten it as it gets there (metres per pixel at 1080 lines)
  if (corr) {
    hooks.vertNormal = `float tiPx=distance(instanceMatrix[3].xyz,uCamPos)/(projectionMatrix[1][1]*540.), tiFl=smoothstep(${corr === 3 ? '.1,.24' : '.026,.06'},tiPx);
      objectNormal=normalize(mix(objectNormal,${corr === 2 ? `normalize(vec3(position.x,0.,position.z+${SILO_RC.toFixed(4)}))` : 'vec3(0.,1.,0.)'},tiFl*.94));`;
    hooks.fragRough = (hooks.fragRough || '') + 'roughnessFactor=mix(roughnessFactor,max(roughnessFactor,.6),vBrk.w);';
  }
  // rain splash and dust on the foot of whatever still stands
  if (stood) {
    hooks.vertPars += 'attribute float aGy; varying float vHg;'; hooks.vertWorld = 'vHg=tiWorld.y-aGy;'; hooks.fragPars += 'varying float vHg;';
    hooks.fragColor += GRIME;
  }
  if (fx.emissive) hooks.fragEmissive = fx.emissive;
  return patchStandard(m, U, hooks, {}, `farm-${name}`);
}

// ------------------------------------------------------------------ module
export async function create(ctx) {
  const { scene, renderer, U } = ctx;
  const rng = makeRng(20517), rnd = rng;
  const layout = ctx.layout, terrainHeight = layout.terrainHeight;
  const tex = bakeFarmTextures(renderer, ctx.quality.aniso);
  const DEBRIS_MAX = 2800; // ULTRA; HIGH uses the first part of each pool

  // ---- depth material for shadows: pieces beyond the shadow frustum are collapsed so they cost nothing
  const mkDepth = (tin) => { const m = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  m.onBeforeCompile = (s) => {
    s.uniforms.uCamPos = U.uCamPos; s.uniforms.uTime = U.uTime;
    if (tin) s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', `vec3 tiS=vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz)); tinBend(position,aExt,tiS,aVar.w); vec3 transformed=tiBp;`);
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\nuniform vec3 uCamPos;${tin ? `uniform float uTime; attribute vec4 aVar; attribute vec4 aExt;${TIN_FN}` : ''}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        #ifdef USE_INSTANCING
        { vec3 tiD=(modelMatrix*instanceMatrix*vec4(transformed,1.)).xyz-uCamPos; if(dot(tiD,tiD)>26000.) gl_Position=vec4(2.,2.,2.,1.); }
        #endif`);
  };
  m.customProgramCacheKey = () => (tin ? 'farm-depth-tin' : 'farm-depth'); return m; };
  const depthMat = mkDepth(false), depthTin = mkDepth(true);

  // ---- pools
  const pools = {};
  const geoCache = {};
  for (const name of NAMES) {
    const cfg = TYPES[name];
    const gk = typeof cfg.geo === 'string' ? cfg.geo : name;
    const geo = (geoCache[gk] ||= (typeof cfg.geo === 'string' ? GEO[cfg.geo]() : cfg.geo())).clone(); // own copy: each pool has its own aVar
    const dynMax = Math.ceil(DEBRIS_MAX * cfg.dyn * 1.25), cap = cfg.stat + dynMax;
    const mesh = new THREE.InstancedMesh(geo, buildMaterial(name, cfg, tex, U), Math.max(cap, 1));
    const mat = mesh.instanceMatrix.array;
    for (let i = 0; i < cap; i++) { mat[i * 16] = mat[i * 16 + 5] = mat[i * 16 + 10] = 0; mat[i * 16 + 15] = 1; }
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const aVar = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(cap, 1) * 4), 4); aVar.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aVar', aVar);
    let gy = null; if (cfg.stat) { gy = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(cap, 1)).fill(-1e4), 1); geo.setAttribute('aGy', gy); }   // ground under a standing piece
    let aExt = null; if (cfg.ext) { aExt = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(cap, 1) * 4), 4); aExt.setUsage(THREE.DynamicDrawUsage); geo.setAttribute('aExt', aExt); }
    let aMot = null; if (cfg.smear) { aMot = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(cap, 1) * 4), 4); aMot.setUsage(THREE.DynamicDrawUsage); geo.setAttribute('aMot', aMot); }
    mesh.frustumCulled = false; mesh.castShadow = true; mesh.receiveShadow = true; mesh.customDepthMaterial = name === 'tin' ? depthTin : depthMat; mesh.count = 0; mesh.name = `piece-${name}`;
    scene.add(mesh);
    pools[name] = {
      name, cfg, mesh, mat, aVar: aVar.array, aVarAttr: aVar, gy: gy?.array || null, ext: aExt?.array || null, extAttr: aExt, mot: aMot?.array || null, motAttr: aMot, home: new Float32Array(cfg.stat * 16), homeVar: new Float32Array(cfg.stat * 4),
      sUsed: 0, dynBase: 0, dynMax, dynActive: 0, next: 0, slotBody: null, slotLive: null, keep: null, dmin: 1e9, dmax: -1, emin: 1e9, emax: -1, dirty: false,
    };
  }
  const poolList = NAMES.map((n) => pools[n]);
  const typeId = Object.fromEntries(NAMES.map((n, i) => [n, i]));

  // ---- bodies
  const CAP = DEBRIS_MAX + 2200;
  const px = new Float32Array(CAP), py = new Float32Array(CAP), pz = new Float32Array(CAP);
  const vx = new Float32Array(CAP), vy = new Float32Array(CAP), vz = new Float32Array(CAP);
  const qx = new Float32Array(CAP), qy = new Float32Array(CAP), qz = new Float32Array(CAP), qw = new Float32Array(CAP);
  const ox = new Float32Array(CAP), oy = new Float32Array(CAP), oz = new Float32Array(CAP);
  const sx = new Float32Array(CAP), sy = new Float32Array(CAP), sz = new Float32Array(CAP);
  const bkd = new Float32Array(CAP), bph = new Float32Array(CAP), bceil = new Float32Array(CAP), bage = new Float32Array(CAP), bsz = new Float32Array(CAP);
  const bwx = new Float32Array(CAP), bwy = new Float32Array(CAP), bwz = new Float32Array(CAP);
  const btype = new Uint8Array(CAP), bstate = new Uint8Array(CAP), bflag = new Uint8Array(CAP), bamb = new Uint8Array(CAP);
  const bslot = new Int32Array(CAP), bgrt = new Float32Array(CAP);
  const bpin = new Uint8Array(CAP), brt = new Float32Array(CAP), brh = new Float32Array(CAP); // lies in a heap; lean of the long axis at rest; height a pinned one rests at
  const piles = []; let pileN = 0;                                     // heaps of wreckage: { x, z, ax, az, la, lw, g } (g: height grid)
  const act = new Int32Array(CAP), actPos = new Int32Array(CAP).fill(-1); let nAct = 0, nAmb = 0;
  const freeB = new Int32Array(CAP); let nFree = 0;
  for (let i = CAP - 1; i >= 0; i--) freeB[nFree++] = i;

  const ST_AIR = 1, ST_GROUND = 2;
  let finalized = false, frameNo = 0, simT = 0;
  const _w = new THREE.Vector3(), _m4 = new THREE.Matrix4(), _pp = new THREE.Vector3(), _pv = new THREE.Vector3(), _po = {};
  const _bq = new THREE.Quaternion(), _bp = new THREE.Vector3(), _bs = new THREE.Vector3();

  // building pieces and flying ones sit at opposite ends of a buffer, so each end keeps its own changed range
  function markDirty(p, slot) { p.dirty = true; if (slot < p.dynBase) { if (slot < p.dmin) p.dmin = slot; if (slot > p.dmax) p.dmax = slot; } else { if (slot < p.emin) p.emin = slot; if (slot > p.emax) p.emax = slot; } }

  function finalize() {
    if (finalized) return; finalized = true;
    const q = ctx.quality.debris / DEBRIS_MAX;
    for (const p of poolList) {
      p.dynBase = p.sUsed; p.dynActive = Math.min(p.dynMax, Math.ceil(p.dynMax * Math.max(q, 0.64)));
      p.slotBody = new Int32Array(p.dynBase + p.dynMax + 1).fill(-1); p.slotLive = new Uint8Array(p.dynBase + p.dynMax + 1); p.keep = new Uint8Array(p.dynBase + p.dynMax + 1);
      p.mesh.count = p.dynBase + p.dynActive;
      p.dmin = 0; p.dmax = p.dynBase - 1; p.emin = p.dynBase; p.emax = p.mesh.count - 1; p.dirty = true;
    }
  }

  /** Upload changed instance ranges. Cheap when nothing moved. */
  function upload(attr, k, p) {
    const top = p.mesh.count - 1;
    // ranges pile up until a draw has sent them (three clears them then): an update with no draw after it must not lose any
    if (attr.updateRanges.length > 40) { attr.clearUpdateRanges(); attr.addUpdateRange(0, (top + 1) * k); attr.needsUpdate = true; return; }
    if (p.dmax >= p.dmin) attr.addUpdateRange(p.dmin * k, (Math.min(p.dmax, top) - p.dmin + 1) * k);
    if (Math.min(p.emax, top) >= p.emin) attr.addUpdateRange(p.emin * k, (Math.min(p.emax, top) - p.emin + 1) * k);
    attr.needsUpdate = true;
  }
  function flush() {
    for (const p of poolList) {
      if (!p.dirty || p.mesh.count === 0) continue;
      upload(p.mesh.instanceMatrix, 16, p); upload(p.aVarAttr, 4, p); if (p.extAttr) upload(p.extAttr, 4, p); if (p.motAttr) upload(p.motAttr, 4, p);
      p.dirty = false; p.dmin = p.emin = 1e9; p.dmax = p.emax = -1;
    }
  }

  function compose(a, o, X, Y, Z, x, y, z, w, SX, SY, SZ) {
    const x2 = x + x, y2 = y + y, z2 = z + z, xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
    a[o] = (1 - (yy + zz)) * SX; a[o + 1] = (xy + wz) * SX; a[o + 2] = (xz - wy) * SX; a[o + 3] = 0;
    a[o + 4] = (xy - wz) * SY; a[o + 5] = (1 - (xx + zz)) * SY; a[o + 6] = (yz + wx) * SY; a[o + 7] = 0;
    a[o + 8] = (xz + wy) * SZ; a[o + 9] = (yz - wx) * SZ; a[o + 10] = (1 - (xx + yy)) * SZ; a[o + 11] = 0;
    a[o + 12] = X; a[o + 13] = Y; a[o + 14] = Z; a[o + 15] = 1;
  }

  // ---- body life cycle
  function bodyFree(b) {
    if (bstate[b] === 0) return;
    const p = poolList[btype[b]];
    if (bslot[b] < p.slotBody.length && p.slotBody[bslot[b]] === b) p.slotBody[bslot[b]] = -1;
    const k = actPos[b]; if (k >= 0) { const last = act[--nAct]; act[k] = last; actPos[last] = k; actPos[b] = -1; }
    if (bamb[b]) nAmb--;
    bstate[b] = 0; freeB[nFree++] = b;
  }
  function hideSlot(p, slot) { if (p.mot) p.mot.fill(0, slot * 4, slot * 4 + 4); const a = p.mat, o = slot * 16; a[o] = a[o + 5] = a[o + 10] = 0; a[o + 12] = a[o + 13] = a[o + 14] = 0; a[o + 15] = 1; markDirty(p, slot); }

  /** Pick a dynamic slot of a pool, preferring free or settled ones (oldest first), else evict the oldest flier. */
  function takeSlot(p) {
    const base = p.dynBase, n = p.dynActive; if (n === 0) return -1;
    // wreckage lying in a heap gives up its slot only when nothing else is free
    for (let k = 0; k < 160; k++) {
      let s = base + p.next; p.next = (p.next + 1) % n;
      const b = p.slotBody[s];
      if (b === -1 && (k > 120 || !p.keep[s])) { p.slotLive[s] = p.keep[s] = 0; return s; }
    }
    // -2 = held by a sheet that is still being peeled off a roof
    for (let k = 0; k < n; k++) { const s = base + p.next; p.next = (p.next + 1) % n; const b = p.slotBody[s]; if (b === -2) continue; if (b >= 0) bodyFree(b); p.keep[s] = 0; return s; }
    return -1;
  }

  function bodyStart(p, slot, X, Y, Z, x, y, z, w, SX, SY, SZ, VX, VY, VZ, WX, WY, WZ, ambient, kd) {
    if (nFree === 0) return -1;
    const b = freeB[--nFree], t = typeId[p.name];
    px[b] = X; py[b] = Y; pz[b] = Z; vx[b] = VX; vy[b] = VY; vz[b] = VZ; qx[b] = x; qy[b] = y; qz[b] = z; qw[b] = w;
    ox[b] = WX; oy[b] = WY; oz[b] = WZ; sx[b] = SX; sy[b] = SY; sz[b] = SZ; bkd[b] = kd; bceil[b] = 1 - Math.log(1 - 0.996 * rnd()) * (ambient ? 27 : 45); bph[b] = rnd() * TAU; bage[b] = 0; bgrt[b] = 0;
    bsz[b] = Math.max(p.cfg.dim[0] * SX, p.cfg.dim[1] * SY, p.cfg.dim[2] * SZ) * 2;
    btype[b] = t; bstate[b] = ST_AIR; bflag[b] = 0; bamb[b] = ambient ? 1 : 0; bslot[b] = slot; bwx[b] = VX; bwy[b] = VY; bwz[b] = VZ;
    bpin[b] = 0; brt[b] = (rnd() - 0.5) * 0.08;
    p.slotBody[slot] = b; p.slotLive[slot] = 1; actPos[b] = nAct; act[nAct++] = b; if (ambient) nAmb++;
    return b;
  }

  // ---- public API
  function resolveType(type) {
    const al = ALIAS[type]; if (al) return { name: al.type, scale: al.scale, kd: al.kd, v: al.v, red: al.red };
    if (!pools[type]) return null; return { name: type, scale: null, kd: TYPES[type].kd, v: null };
  }
  const _id = [0, 0, 0, 0], _ext = [0, 0, 0, 0];
  /** How a loose piece is broken or bent when the caller does not say. len = metres along the grain or the ridges. */
  function wildExt(name, len) {
    const e = _ext;
    if (name === 'tin') { e[0] = (rnd() < 0.8 ? 1 : -1) * (0.3 + rnd() * rnd() * 2); e[1] = (rnd() - 0.5) * 1.3; e[2] = (rnd() - 0.5) * 0.9; e[3] = 0.12 + rnd() * 0.3; }
    else { const m = Math.min(0.42, len * 0.32), k = name === 'timber' ? 1 : 0.85; e[0] = rnd() < 0.82 ? m * k * (0.25 + 0.75 * rnd()) : 0; e[1] = rnd() < 0.82 ? m * k * (0.25 + 0.75 * rnd()) : 0; e[2] = name === 'splint' && len > 1.2 ? (rnd() - 0.5) * 0.05 * len : 0; e[3] = rnd(); }
    return e;
  }
  /**
   * opts: { scale, quat, angVel, color, ambient } and, for wreckage, ext (see BREAK_VS / tinBend), kd (drag multiplier),
   * pin (belongs to a heap: sheltered, lies on what is already there), tilt (its sign says which end drops when it balances).
   */
  function spawn(type, pos, vel, opts = {}) {
    if (!finalized) finalize();
    const r = resolveType(type); if (!r) return -1;
    const p = pools[r.name], c = p.cfg; if (nAct >= ctx.quality.debris + 2100) return -1;
    const slot = takeSlot(p); if (slot < 0) return -1;
    let S = opts.scale ?? 1, SX = S, SY = S, SZ = S;
    if (typeof S === 'object') { SX = S.x ?? 1; SY = S.y ?? 1; SZ = S.z ?? 1; }
    if (r.scale) { SX *= r.scale[0]; SY *= r.scale[1]; SZ *= r.scale[2]; }
    const q = opts.quat; let Qx = 0, Qy = 0, Qz = 0, Qw = 1;
    if (q) { Qx = q.x; Qy = q.y; Qz = q.z; Qw = q.w; } else { Qx = rnd() - 0.5; Qy = rnd() - 0.5; Qz = rnd() - 0.5; Qw = rnd() - 0.5; const l = Math.hypot(Qx, Qy, Qz, Qw) || 1; Qx /= l; Qy /= l; Qz /= l; Qw /= l; }
    // short pieces tumble fast, long ones swing round slowly
    const av = opts.angVel, sp = c.spin * (0.4 + rnd()) * Math.min(3, Math.max(0.45, 1.2 / (2 * Math.max(c.dim[0] * SX, c.dim[2] * SZ))));
    const Wx = av ? av.x : (rnd() - 0.5) * sp, Wy = av ? av.y : (rnd() - 0.5) * sp, Wz = av ? av.z : (rnd() - 0.5) * sp;
    const v = opts.color, a = p.aVar, o = slot * 4;
    const dv = r.v || _id;
    if (Array.isArray(v)) { a[o] = v[0]; a[o + 1] = v[1]; a[o + 2] = v[2] ?? rnd(); a[o + 3] = v[3] ?? rnd(); } else { a[o] = dv[0]; a[o + 1] = dv[1] || rnd() * 0.5; a[o + 2] = rnd(); a[o + 3] = rnd(); }
    if (r.red) a[o] = 2; else if (r.name === 'tin' && a[o] < 2) a[o] = 0;
    if (p.ext) p.ext.set(opts.ext || wildExt(r.name, c.dim[2] * 2 * SZ), o);
    const b = bodyStart(p, slot, pos.x, pos.y, pos.z, Qx, Qy, Qz, Qw, SX, SY, SZ, vel ? vel.x : 0, vel ? vel.y : 0, vel ? vel.z : 0, Wx, Wy, Wz, !!opts.ambient, r.kd * (opts.kd ?? 1));
    if (b < 0) { hideSlot(p, slot); return -1; }
    if (opts.pin) { bpin[b] = 1; brt[b] = opts.tilt || 0; }
    compose(p.mat, slot * 16, pos.x, pos.y, pos.z, Qx, Qy, Qz, Qw, SX, SY, SZ); markDirty(p, slot);
    return b;
  }

  /** farms.js: reserve contiguous static slots of a type; returns the first slot. */
  function reserve(type, n) {
    const p = pools[type]; if (finalized) throw new Error('debris: reserve after finalize');
    if (p.sUsed + n > p.cfg.stat) throw new Error(`debris: static capacity of ${type} exceeded (${p.sUsed + n} > ${p.cfg.stat})`);
    const s = p.sUsed; p.sUsed += n; return s;
  }
  function setStatic(type, slot, m16, variation) {
    const p = pools[type];
    p.mat.set(m16, slot * 16); p.home.set(m16, slot * 16);
    p.aVar.set(variation, slot * 4); p.homeVar.set(variation, slot * 4); if (p.gy) p.gy[slot] = terrainHeight(m16[12], m16[14]);
  }
  /** Make a static (or animated) piece fly. Reads its current matrix; returns the body index or -1 when out of bodies. */
  function launch(type, slot, VX, VY, VZ, WX, WY, WZ, kd = 1, pin = false, tilt = 0) {
    const p = pools[type]; if (!finalized) finalize();
    const b0 = p.slotBody[slot]; if (b0 >= 0) return b0; if (b0 === -2) p.slotBody[slot] = -1;
    _m4.fromArray(p.mat, slot * 16).decompose(_bp, _bq, _bs);
    const b = bodyStart(p, slot, _bp.x, _bp.y, _bp.z, _bq.x, _bq.y, _bq.z, _bq.w, _bs.x, _bs.y, _bs.z, VX, VY, VZ, WX, WY, WZ, false, TYPES[type].kd * kd);
    if (b >= 0 && pin) { bpin[b] = 1; brt[b] = tilt; } return b;
  }
  /** Where a static piece is right now (for emitters). */
  function pieceMatrix(type, slot, out) { return out.fromArray(pools[type].mat, slot * 16); }
  function hide(type, slot) { hideSlot(pools[type], slot); }
  /** A loose piece that is not flying yet (a sheet being peeled): returns a slot to pose, or -1. launch() lets it go. */
  function hold(type, v, ext) {
    if (!finalized) finalize();
    const p = pools[type], s = takeSlot(p); if (s < 0) return -1;
    p.slotBody[s] = -2; p.aVar.set(v, s * 4); p.ext.set(ext, s * 4); hideSlot(p, s); return s;
  }
  function pose(type, slot, m16, e0, e1, e2, e3) {
    const p = pools[type], o = slot * 4; p.mat.set(m16, slot * 16); p.ext[o] = e0; p.ext[o + 1] = e1; p.ext[o + 2] = e2; p.ext[o + 3] = e3; markDirty(p, slot);
  }
  /** Lay a loose piece down as litter with no flight at all. */
  function put(type, v, ext, X, Y, Z, x, y, z, w, SX, SY, SZ) {
    if (!finalized) finalize();
    const p = pools[type], s = takeSlot(p); if (s < 0) return;
    p.aVar.set(v, s * 4); if (p.ext) p.ext.set(ext || wildExt(type, p.cfg.dim[2] * 2 * SZ), s * 4); if (type === 'tin') p.ext[s * 4 + 3] = 0;
    compose(p.mat, s * 16, X, Y, Z, x, y, z, w, SX, SY, SZ); markDirty(p, s);
  }
  // ---- heaps. A coarse grid of how high the wreckage already lies; whatever is flagged `pin` comes to rest on it and adds to it.
  const HN = 40, HC = 0.6, HS = [-0.94, -0.62, -0.3, 0, 0.3, 0.62, 0.94], _hh = new Float32Array(7), _rs = { h: 0, k: 0 };
  /** A new heap, longer along (ax, az): half length la, half width lw. It thins out to loose litter at that edge. */
  function pile(x, z, ax = 1, az = 0, la = 8, lw = 8) { const q = piles[pileN % 8] || (piles[pileN % 8] = { g: new Float32Array(HN * HN) }); pileN++; q.x = x; q.z = z; q.ax = ax; q.az = az; q.la = la; q.lw = lw; q.g.fill(0); }
  function heapAt(x, z) {
    let h = 0; for (const q of piles) { const i = Math.floor((x - q.x) / HC + HN / 2), j = Math.floor((z - q.z) / HC + HN / 2); if (i >= 0 && j >= 0 && i < HN && j < HN) h = Math.max(h, q.g[j * HN + i]); }
    return h;
  }
  /** How something of half length `half` lying along (dx, dz) rests at (x, z): height under its middle and slope. side = which way it tips when it balances. */
  function restOn(x, z, dx, dz, half, side) {
    for (let i = 0; i < 7; i++) _hh[i] = heapAt(x + dx * HS[i] * half, z + dz * HS[i] * half);
    // the grid is coarse and a thin tip fills a whole cell: a short piece sinks to the average of what is under it
    if (half < 0.75) { let m = 0; for (let i = 0; i < 7; i++) m += _hh[i] / 7; _rs.h = Math.min(m, 1.9); _rs.k = Math.max(-0.35, Math.min(0.35, (_hh[5] - _hh[1]) / (half * 1.24))); return _rs; }
    let h = _hh[3], k = 0, bal = true;
    for (let i = 0; i < 3; i++) for (let j = 4; j < 7; j++) { const m = (_hh[j] - _hh[i]) / (HS[j] - HS[i]), y = _hh[i] - m * HS[i]; if (y > h + 1e-3) { h = y; k = m / half; bal = false; } }
    if (bal && h > 0.02) { // held up at the middle only: one end drops until it finds something
      let m = 9; for (let i = 0; i < 7; i++) if (HS[i] * side > 0) m = Math.min(m, (h - _hh[i]) / Math.abs(HS[i])); k = -side * m / half;
    }
    _rs.h = h; _rs.k = Math.max(-1.1, Math.min(1.1, k)); return _rs;
  }
  function heapAdd(x, z, dx, dz, half, h, k, th) {
    // wreckage is mostly air: long pieces prop each other up
    const n = Math.max(1, Math.ceil(half * 2 / 0.45)), c = 1 / Math.sqrt(1 + k * k), por = half > 0.7 ? 0.1 + 0.22 * rnd() : 0.05;
    for (let i = 0; i <= n; i++) {
      const s = (i / n * 2 - 1) * half * c, X = x + dx * s, Z = z + dz * s, top = h + k * s + th * 1.7;
      for (const q of piles) { const a = Math.floor((X - q.x) / HC + HN / 2), b = Math.floor((Z - q.z) / HC + HN / 2); if (a >= 0 && b >= 0 && a < HN && b < HN) { const o = b * HN + a, u = ((X - q.x) * q.ax + (Z - q.z) * q.az) / q.la, v = ((Z - q.z) * q.ax - (X - q.x) * q.az) / q.lw, e = Math.max(0, 1 - u * u - v * v), t = Math.min(0.2 + 2.6 * e, top + por * Math.min(1, e * 2)); if (t > q.g[o]) q.g[o] += (t - q.g[o]) * 0.85; } }
    }
  }
  /** Place a piece instantly as resting litter (no flight). */
  function place(type, slot, X, Y, Z, x, y, z, w, SX, SY, SZ) {
    const p = pools[type]; compose(p.mat, slot * 16, X, Y, Z, x, y, z, w, SX, SY, SZ); markDirty(p, slot);
  }
  function restore() {
    if (!finalized) finalize();
    while (nAct) bodyFree(act[nAct - 1]);
    for (const p of poolList) {
      p.slotBody.fill(-1); p.slotLive.fill(0); p.keep.fill(0); if (p.mot) p.mot.fill(0);
      p.mat.set(p.home.subarray(0, p.sUsed * 16)); p.aVar.set(p.homeVar.subarray(0, p.sUsed * 4));
      for (let s = p.dynBase; s < p.dynBase + p.dynMax; s++) { const o = s * 16; p.mat[o] = p.mat[o + 5] = p.mat[o + 10] = 0; p.mat[o + 12] = p.mat[o + 13] = p.mat[o + 14] = 0; }
      p.dmin = 0; p.dmax = p.dynBase - 1; p.emin = p.dynBase; p.emax = p.mesh.count - 1; p.dirty = true;
    }
    nAmb = 0; ambAcc = 0; piles.length = 0; pileN = 0; chipReset();
  }

  // ---- chips: splinters, paint flakes, hay and grit too small to be bodies. The vertex shader works out where each one is from
  // where and when it was thrown, so a burst of a hundred costs nothing but its upload.
  const CHIP_N = 5200, chipA = [0, 1, 2].map(() => { const a = new THREE.InstancedBufferAttribute(new Float32Array(CHIP_N * 4), 4); a.setUsage(THREE.DynamicDrawUsage); return a; });
  const [cP, cV, cW] = chipA; let chipHead = 0, chipLast = 0, chipMesh = null, cLo = 0, cHi = CHIP_N - 1;
  {
    // a sliver: long, thin, pointed at both ends, a little twisted
    const v = [[-0.5, 0, 0], [-0.12, 0.09, 0.03], [-0.2, -0.1, 0.02], [0.05, 0.02, -0.05], [0.16, 0.08, 0.02], [0.1, -0.1, -0.01], [0.5, 0.03, 0]], f = [0, 1, 2, 0, 3, 1, 0, 2, 3, 1, 4, 5, 1, 5, 2, 1, 3, 4, 2, 5, 3, 4, 6, 5, 3, 6, 4, 3, 5, 6];
    const pos = []; for (const i of f) pos.push(...v[i]);
    const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals();
    g.setAttribute('aP', cP); g.setAttribute('aV', cV); g.setAttribute('aW', cW); g.instanceCount = CHIP_N;
    const m = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
    // aP: start xyz, start time. aV: start velocity, size in metres. aW: wind it is caught by, kind 0 wood 1 red paint 2 hay 3 dirt 4 tin 5 leaf + seed
    patchStandard(m, U, {
      vertPars: 'attribute vec4 aP; attribute vec4 aV; attribute vec4 aW; varying vec4 vChip; vec3 tiCp;',
      vertNormal: /* glsl */`
        { float t=uTime-aP.w; if(t>4.5||t<0.){ tiCp=vec3(0.,-900.,0.); vChip=vec4(0.); } else { float kd=floor(aW.w), sd=fract(aW.w), k=kd==3.?1.1:kd==2.||kd==5.?5.5:2.2+3.*sd, e=1.-exp(-k*t), g=9.81/k;
          vec3 c=aP.xyz+aW.xyz*t+(aV.xyz-aW.xyz)*e/k; c.y+=-g*t+g*e/k;
          float gy=terrainHeight(c.xz), on=step(0.,t)*step(t,4.5)*step(gy,c.y)*(1.-smoothstep(3.6,4.5,t));
          vec3 ax=normalize(vec3(hash11(sd*91.),hash11(sd*57.+3.),hash11(sd*33.+7.))-.5+.001); float an=(6.+34.*hash11(sd*71.))*t+sd*40., ca=cos(an), sa=sin(an);
          vec3 shp=kd==3.?vec3(.5,3.6,5.):kd==5.?vec3(1.3,.1,.8):kd==2.?vec3(1.6,.22,.3):kd==1.?vec3(.8,1.7,.3):vec3(1.,.55+.9*hash11(sd*17.),.8);
          vec3 q=position*shp*aV.w*on; q=q*ca+cross(ax,q)*sa+ax*dot(ax,q)*(1.-ca);
          vec3 n=normal; n=n*ca+cross(ax,n)*sa+ax*dot(ax,n)*(1.-ca); objectNormal=n; tiCp=c+q;
          float r=hash11(sd*23.); vChip=vec4(kd==0.?mix(vec3(.20,.16,.12),vec3(.52,.38,.21),r*r):kd==1.?mix(vec3(.15,.04,.03),vec3(.24,.10,.07),r):kd==2.?mix(vec3(.32,.24,.10),vec3(.52,.42,.19),r):kd==3.?vec3(.13,.09,.06)*(.6+.8*r):kd==5.?mix(vec3(.12,.15,.045),vec3(.34,.3,.09),r):vec3(.4)*(.5+r),kd==4.?1.:0.); } }`,
      vertPos: 'transformed=tiCp;', fragPars: 'varying vec4 vChip;', fragColor: 'diffuseColor.rgb=vChip.rgb;', fragMetal: 'metalnessFactor=vChip.a*.8;',
    }, {}, 'farm-chip');
    const mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.name = 'piece-chips'; scene.add(mesh); chipMesh = mesh;
  }
  function chipReset() { for (let i = 0; i < CHIP_N; i++) cP.array[i * 4 + 3] = -1e6; cLo = 0; cHi = CHIP_N - 1; }
  /** Throw n chips from round (x,y,z). kind: 0 wood, 1 red paint, 2 hay, 3 dirt, 4 tin. size in metres, box = half size of the volume they start in. */
  function chips(n, kind, x, y, z, VX, VY, VZ, spread, size, box = 0.3) {
    ctx.storm.windAt(x, y + 2, z, _w); const now = U.uTime.value; chipLast = now;
    for (let i = 0; i < n; i++) {
      const o = chipHead * 4, k = 0.6 + rnd() * 0.5, d = rnd() * rnd();
      cP.array[o] = x + (rnd() - 0.5) * 2 * box; cP.array[o + 1] = y + (rnd() - 0.5) * 2 * box; cP.array[o + 2] = z + (rnd() - 0.5) * 2 * box; cP.array[o + 3] = now + rnd() * 0.05;
      cV.array[o] = VX + (rnd() - 0.5) * 2 * spread; cV.array[o + 1] = VY + (rnd() - 0.3) * 1.4 * spread; cV.array[o + 2] = VZ + (rnd() - 0.5) * 2 * spread; cV.array[o + 3] = size * (0.35 + 2.4 * d);
      cW.array[o] = _w.x * k; cW.array[o + 1] = _w.y * k + 1.5 * (rnd() - 0.3) * spread * 0.3; cW.array[o + 2] = _w.z * k; cW.array[o + 3] = kind + 0.02 + rnd() * 0.96;
      if (chipHead < cLo) cLo = chipHead; if (chipHead > cHi) cHi = chipHead; chipHead = (chipHead + 1) % CHIP_N;
    }
  }
  function chipFlush() {
    chipMesh.geometry.instanceCount = U.uTime.value - chipLast < 4.6 ? CHIP_N : 1; // drawn once at the start so its shader is ready
    if (cHi < cLo) return;
    for (const a of chipA) { a.clearUpdateRanges(); a.addUpdateRange(cLo * 4, (cHi - cLo + 1) * 4); a.needsUpdate = true; }
    cLo = 1e9; cHi = -1;
  }

  // ---- ground contact helpers
  const REST_AXIS = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; // scratch: world images of the three local axes
  function localAxes(b) {
    const x = qx[b], y = qy[b], z = qz[b], w = qw[b];
    const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
    REST_AXIS[0][0] = 1 - 2 * (yy + zz); REST_AXIS[0][1] = 2 * (xy + wz); REST_AXIS[0][2] = 2 * (xz - wy);
    REST_AXIS[1][0] = 2 * (xy - wz); REST_AXIS[1][1] = 1 - 2 * (xx + zz); REST_AXIS[1][2] = 2 * (yz + wx);
    REST_AXIS[2][0] = 2 * (xz + wy); REST_AXIS[2][1] = 2 * (yz - wx); REST_AXIS[2][2] = 1 - 2 * (xx + yy);
  }

  let puffN = 0;
  function puff(b, x, y, z, speed, big) {
    if (puffN >= 2 || !ctx.particles || rnd() < 0.5) return; puffN++;
    _pp.set(x, y + 0.2, z); _pv.set(vx[b] * 0.4, 1, vz[b] * 0.4);
    _po.size = Math.min(0.8 + bsz[b] * 0.4, 3) * (big ? 1.4 : 1); _po.count = 1; _po.spread = 2.5; _po.life = 1.8; _po.alpha = 0.13;
    ctx.particles?.emit('dust', _pp, _pv, _po);
    if (speed > 20 && TYPES[NAMES[btype[b]]].fx === 'broken') { _po.size = 0.5; _po.count = 4; _po.life = 1.4; ctx.particles?.emit('splinters', _pp, _pv, _po); }
  }

  let passN = 0;
  const _hit = { pos: null, speed: 0 };

  // ---- physics step
  function stepBodies(dt) {
    const st = ctx.storm, cam = ctx.camera.position, tr = ctx.truck, trp = tr?.pos;
    const cx = cam.x, cy = cam.y, cz = cam.z;
    const tx = trp ? trp.x : 1e9, ty = trp ? trp.y + 1 : 0, tz = trp ? trp.z : 1e9;
    const frame = frameNo, sxm = st.x, szm = st.z;
    puffN = 0; passN = 0;
    for (let n = 0; n < nAct; n++) {
      const b = act[n], t = btype[b], p = poolList[t], c = p.cfg;
      bage[b] += dt;
      let X = px[b], Y = py[b], Z = pz[b], VX = vx[b], VY = vy[b], VZ = vz[b];
      // staggered wind sample (every 3rd frame per body)
      if (((b + frame) % 3) === 0) { st.windAt(X, Y, Z, _w); bwx[b] = _w.x; bwy[b] = _w.y; bwz[b] = _w.z; }
      const ph = bph[b] + dt * (3 + 0.12 * Math.abs(VX + VZ)); bph[b] = ph;
      const gust = 1 + 0.17 * Math.sin(ph * 0.43 + b);
      const hws = Math.hypot(bwx[b], bwz[b]);
      // air bursting up through a failing building carries fresh pieces aloft; afterwards only turbulence keeps them hopping
      const boil = hws * (0.46 * Math.exp(-bage[b] / 1.5) * (0.35 + 0.65 * Math.abs(Math.sin(b * 12.9))) + 0.12 * Math.sin(ph * 0.21 + b * 1.7));
      // what the updraft can hold up thins out fast with height: each piece has its own ceiling and rains back down from it
      const top = bceil[b] * (1 + 0.7 * Math.sin(ph * 0.09 + b * 2.3)), above = Y - st.y - top, hold = above > 0 ? 1 / (1 + above * above / (120 + top * top * 0.6)) : 1;
      const rx = bwx[b] * gust - VX, ry = (bwy[b] * gust + boil) * hold - VY, rz = bwz[b] * gust - VZ;
      const sp = Math.sqrt(rx * rx + ry * ry + rz * rz) + 1e-4;
      let kd = bkd[b];
      const x = qx[b], y = qy[b], z = qz[b], w = qw[b];
      if (c.flat >= 0) {
        // sheet normal in world space decides how much area faces the flow
        let nx, ny, nz;
        if (c.flat === 1) { nx = 2 * (x * y - w * z); ny = 1 - 2 * (x * x + z * z); nz = 2 * (y * z + w * x); }
        else { nx = 2 * (x * z + w * y); ny = 2 * (y * z - w * x); nz = 1 - 2 * (x * x + y * y); }
        kd *= 0.3 + 0.7 * Math.abs((nx * rx + ny * ry + nz * rz) / sp);
      }
      const f = 1 - Math.exp(-kd * sp * dt);
      VX += rx * f; VY += ry * f; VZ += rz * f; VY -= G * dt;
      if (c.lift > 0) VY += c.lift * G * Math.sin(ph) * dt * Math.min(1, sp * 0.15);
      // angular velocity: tumbling persists, slowly bled off
      let WX = ox[b], WY = oy[b], WZ = oz[b];
      const wd = Math.exp(-0.12 * dt); WX *= wd; WY *= wd; WZ *= wd;

      X += VX * dt; Y += VY * dt; Z += VZ * dt;

      // ground
      let grounded = false;
      if (Y < 70) {
        const pin = bpin[b]; let hg = terrainHeight(X, Z), slope = 0, lx = 1, lz = 0, half = 0;
        const dx = c.dim[0] * sx[b], dy = c.dim[1] * sy[b], dz = c.dim[2] * sz[b];
        const low = Math.abs(2 * (x * y + w * z)) * dx + Math.abs(1 - 2 * (x * x + z * z)) * dy + Math.abs(2 * (y * z - w * x)) * dz;
        let touch = Y - low <= hg;
        if (pin && VY <= 0 && Y < hg + 4) {
          const ax = 2 * (x * z + w * y), az = 2 * (y * z - w * x), l = Math.hypot(ax, az) + 1e-5, th = c.rest[0] === 1 ? dy : Math.min(dx, dy); lx = ax / l; lz = az / l; half = dz;
          if (bstate[b] !== ST_GROUND) {
            // first touch: this is where it will lie, and the next one down lands on top of it
            let r = restOn(X, Z, lx, lz, half, brt[b]), h = r.h, k = r.k;
            if (Y <= hg + h + th + 0.02) {
              if (half < 0.6 && h > 0.8) { // too short to bridge anything: slides off to the lowest side
                let ux = 0, uz = 0; for (let i = 0; i < 12; i++) { const a = i * 1.0472 + b, d = i < 6 ? 0.8 : 1.7, ex = Math.cos(a) * d, ez = Math.sin(a) * d; r = restOn(X + ex, Z + ez, lx, lz, half, brt[b]); if (r.h < h) { h = r.h; k = r.k; ux = ex; uz = ez; } }
                VX += ux * 8.4; VZ += uz * 8.4; heapAdd(X + ux, Z + uz, lx, lz, half, h + th, k, th);
              } else heapAdd(X, Z, lx, lz, half, h + th, k, th);
              bstate[b] = ST_GROUND; brt[b] = k; brh[b] = h + th; if (Y < hg + h + th - 0.5) VY = 0;
            }
          }
          touch = bstate[b] === ST_GROUND; slope = brt[b];
          if (touch) { Y += (hg + brh[b] - Y) * Math.min(1, 12 * dt); VX *= 0.86; VZ *= 0.86; VY = 0; grounded = true; }
        } else if (touch) {
          Y = hg + low;
          if (VY < 0) {
            const imp = -VY;
            if (imp > 5) puff(b, X, hg, Z, imp + Math.hypot(VX, VZ) * 0.3, bsz[b] > 4);
            VY = imp * c.e; if (VY < 1.6) { VY = 0; } else { WX += (rnd() - 0.5) * 3; WZ += (rnd() - 0.5) * 3; }
            const k = 1 - 0.18 - c.e * 0.2; VX *= k; VZ *= k;
          }
          if (VY === 0) grounded = true;
        }
        if (grounded) {
          bstate[b] = ST_GROUND; bgrt[b] += dt;
          // dry friction against the drag push; light pieces keep skating, heavy ones stay put
          const hs = Math.hypot(VX, VZ); let dec = 0.55 * G * dt;
          if (c.roll && !pin) { localAxes(b); const rax = REST_AXIS[c.roll[1]]; if (Math.hypot(rax[0], rax[2]) > 0.9) dec = 0.07 * G * dt; }
          if (hs <= dec) { VX = 0; VZ = 0; } else { const k = (hs - dec) / hs; VX *= k; VZ *= k; }
          const aer = kd * sp * sp / G;
          if (aer > 1.4 && !pin && rnd() < 7 * dt) { VY = Math.min(14, (aer - 1) * 1.6); WX = (rnd() - 0.5) * c.spin; WZ = (rnd() - 0.5) * c.spin; WY = (rnd() - 0.5) * c.spin; grounded = false; bstate[b] = ST_AIR; }
        } else if (bstate[b] === ST_GROUND) bstate[b] = ST_AIR;
        let rolling = false;
        if (grounded) {
          // align the nearest stable face to up: omega = a x up
          localAxes(b);
          let best = -1, bv = -2, sgn = 1;
          for (let k = 0; k < c.rest.length; k++) { const ax = c.rest[k], yv = REST_AXIS[ax][1], ay = Math.abs(yv); if (ay > bv) { bv = ay; best = ax; sgn = yv < 0 ? -1 : 1; } }
          if (c.up) sgn = 1;
          // a piece lying on others leans: its long axis keeps the sine brt, so its lower end is the one touching the ground
          const ax = REST_AXIS[best], la = REST_AXIS[2], hl = Math.hypot(la[0], la[2]), lean = c.rest.includes(2) || hl < 0.05 ? 0 : pin ? slope / Math.sqrt(1 + slope * slope) : brt[b] * Math.min(1, 0.06 / (c.dim[2] * sz[b]));
          const ux = -la[0] / (hl + 1e-6) * lean, uz = -la[2] / (hl + 1e-6) * lean, uy = Math.sqrt(1 - lean * lean);
          const ex = (ax[1] * uz - ax[2] * uy) * sgn, ey = (ax[2] * ux - ax[0] * uz) * sgn, ez = (ax[0] * uy - ax[1] * ux) * sgn;
          WX = ex * 14; WZ = ez * 14; WY = WY * 0.6 + ey * 14;
          if (c.roll && !pin) {
            // a cylinder lying level rolls with the push instead of sliding: omega = axis * (axis . (up x v)) / R
            const rax = REST_AXIS[c.roll[1]], rl = Math.hypot(rax[0], rax[2]);
            if (rl > 0.9 && Math.hypot(VX, VZ) > 0.05) { const ax2 = rax[0] / rl, az2 = rax[2] / rl, k = (ax2 * VZ - az2 * VX) / c.roll[0] / Math.max(sx[b], 1e-3); WX = ax2 * k; WY = 0; WZ = az2 * k; rolling = true; }
          }
          const err = Math.hypot(ex, ey, ez), hs2 = Math.hypot(VX, VZ);
          if ((err < 0.03 && hs2 < (rolling ? 0.06 : 0.25) && VY === 0) || bgrt[b] > (c.roll ? 40 : 6)) {
            if (pin) p.keep[bslot[b]] = 1;
            // settled: keep the final pose as ground litter and release the body
            compose(p.mat, bslot[b] * 16, X, Y, Z, x, y, z, w, sx[b], sy[b], sz[b]); if (c.up) p.ext[bslot[b] * 4 + 3] = 0; if (p.mot) p.mot.fill(0, bslot[b] * 4, bslot[b] * 4 + 4); markDirty(p, bslot[b]);
            bodyFree(b); n--; continue;
          }
        }
      }

      // integrate orientation
      const hx = 0.5 * dt;
      let nqx = x + hx * (WX * w + WY * z - WZ * y), nqy = y + hx * (WY * w + WZ * x - WX * z), nqz = z + hx * (WZ * w + WX * y - WY * x), nqw = w - hx * (WX * x + WY * y + WZ * z);
      const il = 1 / (Math.hypot(nqx, nqy, nqz, nqw) || 1); nqx *= il; nqy *= il; nqz *= il; nqw *= il;
      px[b] = X; py[b] = Y; pz[b] = Z; vx[b] = VX; vy[b] = VY; vz[b] = VZ; ox[b] = WX; oy[b] = WY; oz[b] = WZ;
      qx[b] = nqx; qy[b] = nqy; qz[b] = nqz; qw[b] = nqw;
      const slot = bslot[b]; compose(p.mat, slot * 16, X, Y, Z, nqx, nqy, nqz, nqw, sx[b], sy[b], sz[b]);
      if (p.mot) { const mo = slot * 4, g = grounded ? 0.25 : 1; p.mot[mo] = VX * g; p.mot[mo + 1] = VY * g; p.mot[mo + 2] = VZ * g; }
      markDirty(p, slot);

      // camera / truck interaction
      const dcx = X - cx, dcy = Y - cy, dcz = Z - cz, d2 = dcx * dcx + dcy * dcy + dcz * dcz;
      const dtx = X - tx, dty = Y - ty, dtz = Z - tz, dt2 = dtx * dtx + dty * dty + dtz * dtz;
      const m2 = d2 < dt2 ? d2 : dt2;
      if (m2 < 196) {
        if (!(bflag[b] & 1) && passN < 3) {
          bflag[b] |= 1; passN++;
          ctx.events.emit('debrisPass', { dist: Math.sqrt(m2), speed: Math.hypot(VX, VY, VZ), pos: new THREE.Vector3(X, Y, Z), size: bsz[b] });
        }
        const lim = 1.6 + bsz[b] * 0.25;
        if (dt2 < lim * lim && !(bflag[b] & 2) && Math.hypot(VX, VY, VZ) > 6) {
          bflag[b] |= 2; const tv = tr.vel; const rs = Math.hypot(VX - (tv?.x || 0), VY - (tv?.y || 0), VZ - (tv?.z || 0));
          ctx.events.emit('debrisHit', { pos: new THREE.Vector3(X, Y, Z), speed: rs });
        }
      } else if (m2 > 900) bflag[b] &= ~3;

      // leave the world: through the cloud deck or far from the vortex while far from the player
      if (bamb[b] && (Y > 760 || (Math.abs(X - sxm) > 2600 && d2 > 2.5e5) || (Math.abs(Z - szm) > 2600 && d2 > 2.5e5))) { hideSlot(p, bslot[b]); p.slotLive[bslot[b]] = 0; bodyFree(b); n--; }
    }
  }

  // ---- ambient pool: debris whirling round the vortex, plus staged near misses
  const AMB = [['panel', 0.19], ['gpanel', 0.04], ['steel', 0.07], ['plank', 0.2], ['beam', 0.07], ['shingle', 0.1], ['scrap', 0.2], ['branch', 0.08], ['strut', 0.03], ['bale', 0.004], ['sign', 0.006]];
  const AMB_TOT = AMB.reduce((s, a) => s + a[1], 0);
  let ambAcc = 0, nearT = 6;
  const _pos = new THREE.Vector3(), _vel = new THREE.Vector3(), _opt = { ambient: true, scale: null, color: null };
  const _sc = { x: 1, y: 1, z: 1 }, _col = [0, 0, 0, 0];
  function ambientKind() { let r = rnd() * AMB_TOT; for (const a of AMB) { r -= a[1]; if (r <= 0) return a[0]; } return 'scrap'; }
  function dressAmbient(kind, big) {
    // sizes: mostly full sheets, rare huge roof sections that read at a kilometre
    _sc.x = _sc.y = _sc.z = 1; _col[0] = 0; _col[1] = rnd() * 0.6; _col[2] = rnd(); _col[3] = rnd();
    if (kind === 'panel' || kind === 'gpanel') { const g = rnd(); if (big && g < 0.03) { _sc.x = 2 + rnd() * 2; _sc.z = 2.4 + rnd() * 2.4; } else if (g < 0.4) { _sc.z = 0.4 + rnd() * 0.6; } _col[0] = rnd() * 0.5; }
    else if (kind === 'steel') { const s = 0.6 + rnd() * 0.8; _sc.x = _sc.y = _sc.z = s; }
    else if (kind === 'plank') { _sc.z = 0.35 + rnd() * 1.1; _col[0] = rnd() < 0.3 ? (rnd() < 0.7 ? 0.5 + rnd() * 0.5 : -0.9) : 0; }
    else if (kind === 'beam') { _sc.z = 0.4 + rnd() * 1.2; _col[0] = rnd() < 0.2 ? 0.7 : 0; }
    else if (kind === 'shingle') { const s = 0.15 + rnd() * 0.5; _sc.x = s * (1 + rnd()); _sc.z = s * (1 + rnd()); if (big && rnd() < 0.08) { _sc.x = 1.4; _sc.z = 1.6; } }
    else if (kind === 'scrap') { const s = 0.25 + rnd() * 0.9; _sc.x = _sc.z = s; _sc.y = 1; _col[0] = rnd() < 0.5 ? 0.5 : (rnd() < 0.5 ? 0 : 1); }
    else if (kind === 'branch') { const s = 0.5 + rnd() * 1.3; _sc.x = _sc.y = _sc.z = s; }
    else if (kind === 'strut') { _sc.z = 0.5 + rnd() * 2.5; _col[1] = 0.3 + rnd() * 0.6; }
    else if (kind === 'sign') { _col[0] = 2; _col[1] = rnd(); }
  }
  // Debris is not an even cloud. It comes in streams (angular lobes that pulse up and die away as they wind round with the
  // vortex) and in radial bands, so the air is full in one gust and clear in the next.
  const GL = 6, gA = new Float32Array(GL), gP = new Float32Array(GL), gW = new Float32Array(GL), gR = new Float32Array(GL), gF = new Float32Array(GL);
  { const gr = makeRng(7211); for (let k = 0; k < GL; k++) { gA[k] = k * TAU / GL + gr() * 0.9; gP[k] = gr() * TAU; gW[k] = 0.3 + gr() * 0.4; gR[k] = 0.45 + gr() * 1.0; gF[k] = 0.31 + gr() * 0.3; } }
  let gOm = 0.1, gEnv = 1;
  function gustDensity(a, rr, t) {
    let d = 0.05;
    for (let k = 0; k < GL; k++) {
      const da = Math.abs((((a - gA[k] - gOm * t) % TAU) + TAU + Math.PI) % TAU - Math.PI), pu = Math.max(0, Math.sin(t * gF[k] + gP[k])), dr = (rr - gR[k]) / 0.28;
      d += pu * pu * Math.exp(-(da / gW[k]) * (da / gW[k]) - dr * dr);
    }
    return Math.min(1, d);
  }
  const gaussian = () => Math.sqrt(-2 * Math.log(1 - rnd() * 0.999)) * Math.cos(TAU * rnd());
  function spawnAmbient(near) {
    const st = ctx.storm, Rc = st.Rc;
    let a = 0, rr = 0;
    for (let i = 0; i < 6; i++) { a = rnd() * TAU; rr = near ? 0.3 + rnd() * 0.9 : 0.35 + rnd() * 1.3; if (rnd() < gustDensity(a, rr, simT)) break; }
    rr *= Rc; const h = rnd() < 0.8 ? rnd() * rnd() * 5 : rnd() * 70;
    const X = st.x + Math.cos(a) * rr, Z = st.z + Math.sin(a) * rr, Y = terrainHeight(X, Z) + 0.6 + h;
    st.windAt(X, Y, Z, _w);
    const kind = ambientKind(); dressAmbient(kind, true);
    // heavy-tailed sizes: a great many specks and scraps, a few whole boards and sheets
    { const m = Math.min(2.2, Math.max(0.07, Math.exp(-1.35 + 0.95 * gaussian()))); _sc.x *= m; _sc.y *= Math.max(m, 0.6); _sc.z *= m; }
    _pos.set(X, Y, Z); _vel.set(_w.x * 0.8, _w.y * 0.8 + rnd() * 6, _w.z * 0.8);
    _opt.scale = _sc; _opt.color = _col; _opt.ambient = true;
    spawn(kind, _pos, _vel, _opt);
  }

  /** Place a flying piece so it crosses a few metres in front of the player: the near miss. */
  function nearMiss() {
    const st = ctx.storm, tr = ctx.truck; if (!tr) return;
    const T = 0.9, t = tr.pos;
    // aim point: ahead of the truck, offset to a side
    const side = rnd() < 0.5 ? -1 : 1, off = 3.5 + rnd() * 6;
    const fx = tr.fwd?.x ?? 0, fz = tr.fwd?.z ?? -1;
    const ax = t.x + (tr.vel?.x || 0) * T + fx * (6 + rnd() * 10) - fz * side * off, az = t.z + (tr.vel?.z || 0) * T + fz * (6 + rnd() * 10) + fx * side * off;
    const ay = terrainHeight(ax, az) + 1 + rnd() * 5;
    st.windAt(ax, ay, az, _w);
    const wl = Math.hypot(_w.x, _w.y, _w.z); if (wl < 25) return;
    const kind = ['panel', 'plank', 'gpanel', 'branch', 'scrap', 'beam', 'steel'][Math.floor(rnd() * 7)];
    dressAmbient(kind, false);
    _pos.set(ax - _w.x * T, ay - _w.y * T, az - _w.z * T); _vel.set(_w.x, _w.y, _w.z);
    _opt.scale = _sc; _opt.color = _col; _opt.ambient = true;
    spawn(kind, _pos, _vel, _opt);
  }

  function update(dt) {
    if (!finalized) finalize();
    frameNo++; simT += dt;
    if (dt > 0) {
      const st = ctx.storm, q = ctx.quality, cam = ctx.camera.position;
      const dv = Math.hypot(cam.x - st.x, cam.z - st.z);
      // keep the vortex loaded: bodies reserved for structure pieces are not counted against the ambient pool
      const near = 1 - 0.55 * Math.min(1, Math.max(0, (dv - 2500) / 3500));
      st.windAt(st.x + st.Rc, terrainHeight(st.x + st.Rc, st.z) + 3, st.z, _w); gOm = Math.max(-0.6, Math.min(0.6, _w.z / st.Rc * 0.45));
      gEnv = 0; for (let k = 0; k < GL; k++) { const pu = Math.max(0, Math.sin(simT * gF[k] + gP[k])); gEnv += pu * pu / GL; }
      const target = Math.floor(q.debris * 0.52 * near * (0.35 + 0.65 * st.I) * (0.22 + 0.78 * Math.min(1, st.R / 170)) * (0.62 + 1.7 * gEnv));
      ambAcc += Math.min(60, (target - nAmb) * 1.6) * dt;
      let n = Math.floor(ambAcc); ambAcc -= n;
      while (n-- > 0 && nAmb < target && nAct < q.debris) spawnAmbient(false);
      // near misses when the player is close to the vortex
      if (ctx.truck && ctx.game?.state !== 'intro' && dv < 650 && ctx.truck.windSpeed > 18) { nearT -= dt; if (nearT <= 0) { nearT = 5 + rnd() * 7; nearMiss(); } }
      stepBodies(dt);
    }
    flush(); chipFlush();
  }

  function setQuality(q) {
    if (!finalized) return;
    const r = Math.max(q.debris / DEBRIS_MAX, 0.64);
    for (const p of poolList) { p.dynActive = Math.min(p.dynMax, Math.ceil(p.dynMax * r)); p.mesh.count = p.dynBase + p.dynActive; p.next %= Math.max(p.dynActive, 1); }
    restore();
  }

  chipReset();
  return {
    update, reset: restore, setQuality, spawn, count: () => nAct, reserve, setStatic, launch, place, hide, hold, pose, put, pile, restOn, heapAdd, chips, restore, flush, finalize, pieceMatrix,
    tex, types: TYPES, pools, markDirty, bodyCount: () => nAct, ambientCount: () => nAmb,
    /** Terminal behaviour hints for emitters (kd of a type). */
    kdOf: (t) => TYPES[t].kd,
  };
}

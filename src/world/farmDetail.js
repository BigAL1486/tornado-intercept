// Detail geometry for the farmsteads: everything that is not one of the shared instanced debris pieces (siding, trim,
// windows, shingles, masonry, vehicles, clutter). Geometry is merged per farm, per material and per level of detail, so
// a distant farm is a handful of culled draw calls. Every vertex carries a part index; a part that has been torn off is
// collapsed in the vertex shader through a one-byte-per-part texture, so destruction never rebuilds a buffer.
import * as THREE from 'three';
import { bakedParams, BAKED_DECODE } from '../render/bake.js';
import { patchStandard } from '../shaders/common.js';

const PW = 1024;                    // part texture width
const NEAR_LOD = 330, MID_LOD = 1000;               // metres within which the small parts (lod 1) are drawn
const TAU = Math.PI * 2;
// default uv scale of boxes per material: timber maps u across one 0.16 m board face
const UK = { board: [6.25, 1] };

const VERT_PARS = () => /* glsl */`
attribute vec4 aCol; attribute vec4 aAux; attribute float aPart;
uniform sampler2D uPartTex;
varying vec4 vCol; varying vec4 vAux; varying vec2 vTuv; ${RACK_PARS}`;
const VERT_POS = /* glsl */`vCol=aCol; vAux=aAux; vTuv=uv;`;
// A building that is going over: every vertex inside its box is sheared by the lean of the frame. Three can lean at once.
// A: origin x, z, ground y, angle. B: lean direction x, z, half width, half length. C: local x axis (x, z), skew per metre along z.
const RACKS = 3, RACK = (p) => `for(int i=0;i<${RACKS};i++) if(uRackA[i].w>0.){ vec2 d=${p}.xz-uRackA[i].xy, q=vec2(dot(d,uRackC[i].xy),dot(d,vec2(-uRackC[i].y,uRackC[i].x)));
  if(abs(q.x)<uRackB[i].z&&abs(q.y)<uRackB[i].w){ float h=${p}.y-uRackA[i].z, a=uRackA[i].w*(1.+uRackC[i].z*q.y)*smoothstep(.6,.95,h); ${p}.xz+=uRackB[i].xy*h*sin(a); ${p}.y=uRackA[i].z+h*cos(a); } }`;
const RACK_PARS = `uniform vec4 uRackA[${RACKS}], uRackB[${RACKS}], uRackC[${RACKS}];`;
const VERT_HIDE = /* glsl */`${RACK('tiWorld')}
if(texelFetch(uPartTex,ivec2(int(mod(aPart,${PW}.)),int(aPart/${PW}.)),0).r>.5) tiWorld.xyz=vec3(0.,-9000.,0.);`;
const FRAG_PARS = /* glsl */`
varying vec4 vCol; varying vec4 vAux; varying vec2 vTuv;
float tiHg(){ return vTiWorld.y-terrainHeight(vTiWorld.xz); }
vec3 tiWN(vec3 n){ return normalize((vec4(n,0.)*viewMatrix).xyz); }
`;
// dust and rain splash thrown up the first half metre of anything that stands on the yard
const SPLASH = /* glsl */`
{ float tiH=tiHg(); float tiSp=(1.-smoothstep(.08,.75,tiH+.3*vnoise(vTiWorld.xz*3.+vTiWorld.y*2.)))*SPL;
  diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.235,.195,.145)*(.8+.4*vnoise(vTiWorld.xz*11.)),tiSp);
  // damp line where wall meets ground
  diffuseColor.rgb*=1.-.55*(1.-smoothstep(.0,.26,tiH-.16*vnoise(vTiWorld.xz*2.3)-.07*vnoise(vTiWorld.xz*9.)))*step(.01,SPL); }`;

export function createDetail(ctx, tex) {
  const { scene, U } = ctx;
  const parts = [null];             // part 0 is permanent
  const batches = new Map();
  const st = { farm: 0, lod: 0, part: 0, col: [1, 1, 1, 1], aux: [0, 0, 0, 0] };
  const M = new THREE.Matrix4(), NM = new THREE.Matrix3(), stack = [];
  let e = M.elements, ne = NM.elements;

  // ------------------------------------------------------------------ state
  const setM = (m) => { M.copy(m); NM.getNormalMatrix(M); };
  const api = {
    parts,
    setFarm(i) { st.farm = i; }, lod(n) { st.lod = n; }, part(id) { st.part = id; },
    col(r, g, b, a = 1) { st.col = [r, g, b, a]; }, ao(a) { st.col = [st.col[0], st.col[1], st.col[2], a]; }, aux(x = 0, y = 0, z = 0, w = 0) { st.aux = [x, y, z, w]; },
    frame(m) { stack.length = 0; setM(m); },
    /** Force one normal on everything built until nrm(null): blades of grass are lit as the ground they grow from. */
    nrm(n) { st.nrm = n; },
    push(m) { stack.push(M.clone()); setM(M.clone().multiply(m)); }, pop() { setM(stack.pop()); },
    /** Register a destructible part. info: { st, c:[x,y,z] local centre, thr, role, spawn } -> part id */
    newPart(info) { parts.push(info); st.part = parts.length - 1; return st.part; },
    world(p) { const x = p[0], y = p[1], z = p[2]; return [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]]; },
  };
  const batch = (mat) => {
    const k = `${st.farm}|${mat}|${st.lod}`; let b = batches.get(k);
    if (!b) batches.set(k, b = { farm: st.farm, mat, lod: st.lod, pos: [], nor: [], uv: [], col: [], aux: [], part: [], idx: [] });
    return b;
  };
  function vert(b, x, y, z, nx, ny, nz, u, v) {
    if (st.nrm) { nx = st.nrm[0]; ny = st.nrm[1]; nz = st.nrm[2]; }
    b.pos.push(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]);
    const a = ne[0] * nx + ne[3] * ny + ne[6] * nz, c = ne[1] * nx + ne[4] * ny + ne[7] * nz, d = ne[2] * nx + ne[5] * ny + ne[8] * nz, l = Math.hypot(a, c, d) || 1;
    b.nor.push(a / l, c / l, d / l); b.uv.push(u, v);
    const cl = st.col, ax = st.aux; b.col.push(cl[0], cl[1], cl[2], cl[3]); b.aux.push(ax[0], ax[1], ax[2], ax[3]); b.part.push(st.part);
    return b.pos.length / 3 - 1;
  }

  // ------------------------------------------------------------------ primitives (all in the current local frame)
  /** Flat polygon (convex, in order). uvs parallel to pts. nHint fixes the facing. */
  function poly(mat, pts, uvs, nHint, az = null) {   // az: aux.z per corner
    const b = batch(mat), a = pts[0], p1 = pts[1], p2 = pts[pts.length - 1];
    let nx = (p1[1] - a[1]) * (p2[2] - a[2]) - (p1[2] - a[2]) * (p2[1] - a[1]), ny = (p1[2] - a[2]) * (p2[0] - a[0]) - (p1[0] - a[0]) * (p2[2] - a[2]), nz = (p1[0] - a[0]) * (p2[1] - a[1]) - (p1[1] - a[1]) * (p2[0] - a[0]);
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    let flip = false; if (nHint && nx * nHint[0] + ny * nHint[1] + nz * nHint[2] < 0) { flip = true; nx = -nx; ny = -ny; nz = -nz; }
    const i0 = b.pos.length / 3;
    for (let i = 0; i < pts.length; i++) { if (az) st.aux[2] = az[i]; vert(b, pts[i][0], pts[i][1], pts[i][2], nx, ny, nz, uvs[i][0], uvs[i][1]); }
    if (az) st.aux[2] = 0;
    for (let i = 1; i < pts.length - 1; i++) flip ? b.idx.push(i0, i0 + i + 1, i0 + i) : b.idx.push(i0, i0 + i, i0 + i + 1);
  }
  /** Rectangle on a plane: O + s*ex + t*ey for s in [s0,s1], t in [t0,t1]; uv = (s,t)*uk + uo. */
  function rect(mat, O, ex, ey, s0, s1, t0, t1, n, uo = [0, 0], uk = 1) {
    const P = (s, t) => [O[0] + ex[0] * s + ey[0] * t, O[1] + ex[1] * s + ey[1] * t, O[2] + ex[2] * s + ey[2] * t];
    const ku = uk.length ? uk[0] : uk, kv = uk.length ? uk[1] : uk, q = (s, t) => [s * ku + uo[0], t * kv + uo[1]];
    poly(mat, [P(s0, t0), P(s1, t0), P(s1, t1), P(s0, t1)], [q(s0, t0), q(s1, t0), q(s1, t1), q(s0, t1)], n);
  }
  // Sutherland-Hodgman against one axis-aligned bound in (s,t)
  function clipAx(pts, ax, lim, less) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], ia = less ? a[ax] <= lim + 1e-9 : a[ax] >= lim - 1e-9, ib = less ? b[ax] <= lim + 1e-9 : b[ax] >= lim - 1e-9;
      if (ia) out.push(a);
      if (ia !== ib) { const k = (lim - a[ax]) / (b[ax] - a[ax]); out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]); }
    }
    return out;
  }
  /**
   * A sheeted plane (siding, shingles, decking) cut into cells that can each be torn off.
   * pl: { O, ex, ey, n } plane frame; outline: convex polygon in (s,t); holes: [[s0,s1,t0,t1]...]; uv = (s,t) + uo.
   * onCell({ s0, s1, t0, t1, sc, tc, w, h, area }) is called before a cell's geometry so the caller can open a part.
   */
  function panels(mat, pl, outline, cw, ch, holes, uo, onCell, uk = 1) {
    let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
    for (const p of outline) { a0 = Math.min(a0, p[0]); a1 = Math.max(a1, p[0]); b0 = Math.min(b0, p[1]); b1 = Math.max(b1, p[1]); }
    const nc = Math.max(1, Math.round((a1 - a0) / cw)), nr = Math.max(1, Math.ceil((b1 - b0) / ch - 0.25));
    const ku = uk.length ? uk[0] : uk, kv = uk.length ? uk[1] : uk;
    for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
      const s0 = a0 + (a1 - a0) * c / nc, s1 = a0 + (a1 - a0) * (c + 1) / nc, t0 = b0 + r * ch, t1 = r === nr - 1 ? b1 : t0 + ch;
      const sb = [s0, s1], tb = [t0, t1];
      for (const h of holes) { for (const v of [h[0], h[1]]) if (v > s0 + 1e-4 && v < s1 - 1e-4) sb.push(v); for (const v of [h[2], h[3]]) if (v > t0 + 1e-4 && v < t1 - 1e-4) tb.push(v); }
      sb.sort((x, y) => x - y); tb.sort((x, y) => x - y);
      const out = []; let area = 0, m0 = 1e9, m1 = -1e9, n0 = 1e9, n1 = -1e9;
      for (let i = 0; i < sb.length - 1; i++) for (let j = 0; j < tb.length - 1; j++) {
        const cs = (sb[i] + sb[i + 1]) / 2, ct = (tb[j] + tb[j + 1]) / 2;
        if (holes.some((h) => cs > h[0] && cs < h[1] && ct > h[2] && ct < h[3])) continue;
        let pg = clipAx(clipAx(clipAx(clipAx(outline, 0, sb[i], false), 0, sb[i + 1], true), 1, tb[j], false), 1, tb[j + 1], true);
        if (pg.length < 3) continue;
        let ar = 0; for (let k = 0; k < pg.length; k++) { const p = pg[k], q = pg[(k + 1) % pg.length]; ar += p[0] * q[1] - q[0] * p[1]; m0 = Math.min(m0, p[0]); m1 = Math.max(m1, p[0]); n0 = Math.min(n0, p[1]); n1 = Math.max(n1, p[1]); }
        if (Math.abs(ar) < 2e-4) continue; area += Math.abs(ar) / 2; out.push(pg);
      }
      if (!out.length) continue;
      onCell({ s0: m0, s1: m1, t0: n0, t1: n1, sc: (m0 + m1) / 2, tc: (n0 + n1) / 2, w: m1 - m0, h: n1 - n0, area, r, c });
      for (const pg of out) poly(mat, pg.map((p) => [pl.O[0] + pl.ex[0] * p[0] + pl.ey[0] * p[1], pl.O[1] + pl.ex[1] * p[0] + pl.ey[1] * p[1], pl.O[2] + pl.ex[2] * p[0] + pl.ey[2] * p[1]]), pg.map((p) => [p[0] * ku + uo[0], p[1] * kv + uo[1]]), pl.n);
    }
  }
  const _bm = new THREE.Matrix4(), _bq = new THREE.Quaternion(), _be = new THREE.Euler(), _bs = new THREE.Vector3(1, 1, 1), _bp = new THREE.Vector3();
  const FACES = [[0, 1, 2, 1], [0, 2, 1, -1], [1, 2, 0, 1], [1, 0, 2, -1], [2, 0, 1, 1], [2, 1, 0, -1]];   // [normal axis, a axis, b axis, sign]
  /** Box centred at c. opt: yaw | quat | rot [x,y,z], skip 'px,ny' faces, grain axis for v (default: the longest), uo uv offset, uk uv scale. */
  function box(mat, c, size, opt = {}) {
    const b = batch(mat);
    if (opt.quat) _bq.copy(opt.quat); else if (opt.rot) _bq.setFromEuler(_be.set(opt.rot[0], opt.rot[1], opt.rot[2], 'YXZ')); else _bq.setFromEuler(_be.set(0, opt.yaw || 0, 0));
    _bm.compose(_bp.set(c[0], c[1], c[2]), _bq, _bs); const m = _bm.elements;
    const hs = [size[0] / 2, size[1] / 2, size[2] / 2], uo = opt.uo || [0, 0], uk0 = opt.uk || UK[mat] || 1, ku = uk0.length ? uk0[0] : uk0, kv = uk0.length ? uk0[1] : uk0, skip = opt.skip || '';
    const grain = opt.grain ?? (hs[1] >= hs[0] && hs[1] >= hs[2] ? 1 : hs[0] >= hs[2] ? 0 : 2);
    for (let f = 0; f < 6; f++) {
      const [na, ta, ba, sg] = FACES[f];
      if (skip && skip.includes('xyz'[na] + (sg > 0 ? '+' : '-'))) continue;
      const n = [0, 0, 0]; n[na] = sg;
      const nx = m[0] * n[0] + m[4] * n[1] + m[8] * n[2], ny = m[1] * n[0] + m[5] * n[1] + m[9] * n[2], nz = m[2] * n[0] + m[6] * n[1] + m[10] * n[2];
      const i0 = b.pos.length / 3;
      for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const p = [0, 0, 0]; p[na] = sg * hs[na]; p[ta] = s * hs[ta]; p[ba] = t * hs[ba];
        const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
        // v runs along the grain when the grain lies in this face
        const ua = ta === grain ? ba : ta, va = ta === grain ? ta : ba;
        vert(b, x, y, z, nx, ny, nz, (p[ua] + hs[ua]) * ku + uo[0], (p[va] + hs[va]) * kv + uo[1]);
      }
      b.idx.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
    }
  }
  const _za = new THREE.Vector3(), _zb = new THREE.Vector3(0, 0, 1), _m3 = new THREE.Matrix4(), _vx = new THREE.Vector3(), _vy = new THREE.Vector3(), _vz = new THREE.Vector3();
  /** Box from a to b: w across, h along the up-most perpendicular. Grain runs along the length. */
  function bar(mat, a, b2, w, h, opt = {}) {
    _vz.set(b2[0] - a[0], b2[1] - a[1], b2[2] - a[2]); const len = _vz.length(); if (len < 1e-4) return; _vz.divideScalar(len);
    const ref = opt.up ? _za.set(opt.up[0], opt.up[1], opt.up[2]) : (Math.abs(_vz.y) > 0.92 ? _za.set(1, 0, 0) : _za.set(0, 1, 0));
    _vy.copy(ref).addScaledVector(_vz, -ref.dot(_vz)).normalize(); _vx.crossVectors(_vy, _vz);
    _m3.makeBasis(_vx, _vy, _vz); const q = new THREE.Quaternion().setFromRotationMatrix(_m3);
    box(mat, [(a[0] + b2[0]) / 2, (a[1] + b2[1]) / 2, (a[2] + b2[2]) / 2], [w, h, len + (opt.ext || 0)], { ...opt, quat: q, grain: 2 });
  }
  /** Round tube from a to b (radius r, r1 at b). opt: seg, caps [a,b], arc [a0,a1] radians, uk. */
  function tube(mat, a, b2, r, opt = {}) {
    const b = batch(mat), seg = opt.seg || 10, r1 = opt.r1 ?? r, a0 = opt.arc ? opt.arc[0] : 0, a1 = opt.arc ? opt.arc[1] : TAU, uk = opt.uk || 1;
    _vz.set(b2[0] - a[0], b2[1] - a[1], b2[2] - a[2]); const len = _vz.length(); if (len < 1e-5) return; _vz.divideScalar(len);
    const ref = opt.up ? _za.set(opt.up[0], opt.up[1], opt.up[2]) : (Math.abs(_vz.y) > 0.92 ? _za.set(1, 0, 0) : _za.set(0, 1, 0));
    _vy.copy(ref).addScaledVector(_vz, -ref.dot(_vz)).normalize(); _vx.crossVectors(_vy, _vz);
    const sl = (r - r1) / len, i0 = b.pos.length / 3;
    for (let k = 0; k < 2; k++) for (let i = 0; i <= seg; i++) {
      const an = a0 + (a1 - a0) * i / seg, c = Math.cos(an), s = Math.sin(an), rr = k ? r1 : r, p = k ? b2 : a;
      const ox = _vx.x * c + _vy.x * s, oy = _vx.y * c + _vy.y * s, oz = _vx.z * c + _vy.z * s;
      vert(b, p[0] + ox * rr, p[1] + oy * rr, p[2] + oz * rr, ox + _vz.x * sl, oy + _vz.y * sl, oz + _vz.z * sl, an * Math.max(r, r1) * uk, k * len * uk);
    }
    for (let i = 0; i < seg; i++) { const p = i0 + i, q = p + seg + 1; b.idx.push(p, p + 1, q, p + 1, q + 1, q); }
    const caps = opt.caps || [false, false];
    for (let k = 0; k < 2; k++) if (caps[k]) {
      const p = k ? b2 : a, rr = k ? r1 : r, sg = k ? 1 : -1, c0 = vert(b, p[0], p[1], p[2], _vz.x * sg, _vz.y * sg, _vz.z * sg, 0, 0), j0 = b.pos.length / 3;
      for (let i = 0; i <= seg; i++) { const an = a0 + (a1 - a0) * i / seg, c = Math.cos(an), s = Math.sin(an); vert(b, p[0] + (_vx.x * c + _vy.x * s) * rr, p[1] + (_vx.y * c + _vy.y * s) * rr, p[2] + (_vx.z * c + _vy.z * s) * rr, _vz.x * sg, _vz.y * sg, _vz.z * sg, c * rr * uk, s * rr * uk); }
      for (let i = 0; i < seg; i++) k ? b.idx.push(c0, j0 + i, j0 + i + 1) : b.idx.push(c0, j0 + i + 1, j0 + i);
    }
  }
  /** Surface of revolution about the axis a->b direction. profile: [[r, t]...] with t in metres along the axis from a. */
  function lathe(mat, a, dir, profile, opt = {}) {
    const b = batch(mat), seg = opt.seg || 16, uk = opt.uk || 1, a0 = opt.arc ? opt.arc[0] : 0, a1 = opt.arc ? opt.arc[1] : TAU;
    _vz.set(dir[0], dir[1], dir[2]).normalize();
    const ref = opt.up ? _za.set(opt.up[0], opt.up[1], opt.up[2]) : (Math.abs(_vz.y) > 0.92 ? _za.set(1, 0, 0) : _za.set(0, 1, 0));
    _vy.copy(ref).addScaledVector(_vz, -ref.dot(_vz)).normalize(); _vx.crossVectors(_vy, _vz);
    const i0 = b.pos.length / 3, n = profile.length; let run = 0;
    for (let j = 0; j < n; j++) {
      const [r, t] = profile[j], pj = profile[Math.max(0, j - 1)], nj = profile[Math.min(n - 1, j + 1)];
      let dr = nj[0] - pj[0], dt = nj[1] - pj[1]; const dl = Math.hypot(dr, dt) || 1; dr /= dl; dt /= dl;   // tangent; normal = (dt, -dr)
      if (j) run += Math.hypot(r - profile[j - 1][0], t - profile[j - 1][1]);
      for (let i = 0; i <= seg; i++) {
        const an = a0 + (a1 - a0) * i / seg, c = Math.cos(an), s = Math.sin(an), ox = _vx.x * c + _vy.x * s, oy = _vx.y * c + _vy.y * s, oz = _vx.z * c + _vy.z * s;
        vert(b, a[0] + ox * r + _vz.x * t, a[1] + oy * r + _vz.y * t, a[2] + oz * r + _vz.z * t, ox * dt - _vz.x * dr, oy * dt - _vz.y * dr, oz * dt - _vz.z * dr, an * (opt.ur ?? r) * uk, run * uk);
      }
    }
    const flip = opt.flip;
    for (let j = 0; j < n - 1; j++) for (let i = 0; i < seg; i++) { const p = i0 + j * (seg + 1) + i, q = p + seg + 1; flip ? b.idx.push(p, q, p + 1, p + 1, q, q + 1) : b.idx.push(p, p + 1, q, p + 1, q + 1, q); }
  }
  /** Grid surface from a function (u,v in 0..1) -> [x,y,z, uu, vv]; smooth normals; nHint fixes the facing. */
  function surf(mat, nu, nv, fn, nHint) {
    const b = batch(mat), P = [], o = [0, 0, 0, 0, 0], row = nu + 1;
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) { fn(i / nu, j / nv, o); P.push([o[0], o[1], o[2], o[3], o[4]]); }
    const N = P.map(() => [0, 0, 0]), tris = [];
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * row + i; tris.push([a, a + 1, a + row], [a + 1, a + row + 1, a + row]); }
    let dotSum = 0;
    for (const [a, c, d] of tris) {
      const A = P[a], B = P[c], C = P[d], ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const k of [a, c, d]) { N[k][0] += nx; N[k][1] += ny; N[k][2] += nz; }
      if (nHint) dotSum += nx * nHint[0] + ny * nHint[1] + nz * nHint[2];
    }
    const flip = dotSum < 0, i0 = b.pos.length / 3, sg = flip ? -1 : 1;
    for (let k = 0; k < P.length; k++) { const l = Math.hypot(N[k][0], N[k][1], N[k][2]) || 1; vert(b, P[k][0], P[k][1], P[k][2], sg * N[k][0] / l, sg * N[k][1] / l, sg * N[k][2] / l, P[k][3], P[k][4]); }
    for (const [a, c, d] of tris) flip ? b.idx.push(i0 + a, i0 + d, i0 + c) : b.idx.push(i0 + a, i0 + c, i0 + d);
  }
  /** Ready-made triangles: g = { pos, nor, aux, idx, n }, M places them, look(aux) sets colour and surface per vertex, uk scales the uvs. */
  function soup(mat, g, m, look, uk = 1) {
    const b = batch(mat), i0 = b.pos.length / 3, p = new THREE.Vector3(), q = new THREE.Vector3(), nm = m ? new THREE.Matrix3().getNormalMatrix(m) : null; let last = NaN;
    for (let i = 0; i < g.n; i++) {
      p.fromArray(g.pos, i * 3); q.fromArray(g.nor, i * 3); if (m) { p.applyMatrix4(m); q.applyMatrix3(nm); }
      if (g.aux[i] !== last) { last = g.aux[i]; look(last); }
      vert(b, p.x, p.y, p.z, q.x, q.y, q.z, (p.x + p.z * 0.4) * uk, (p.y + p.z * 0.6) * uk);
    }
    for (const i of g.idx) b.idx.push(i0 + i);
  }
  Object.assign(api, { soup, poly, rect, box, bar, tube, lathe, surf, panels });

  // ------------------------------------------------------------------ materials
  const partData = new Uint8Array(PW * 64);
  const partTex = new THREE.DataTexture(partData, PW, 64, THREE.RedFormat, THREE.UnsignedByteType);
  partTex.minFilter = partTex.magFilter = THREE.NearestFilter; partTex.generateMipmaps = false; partTex.unpackAlignment = 1; partTex.needsUpdate = true;
  const v4s = () => Array.from({ length: RACKS }, () => new THREE.Vector4());
  const uni = { uPartTex: { value: partTex }, uRackA: { value: v4s() }, uRackB: { value: v4s() }, uRackC: { value: v4s() } }, rackUsed = new Array(RACKS).fill(false);
  let dirty = false;

  /** patchStandard plus the part switch and vertex AO applied to the ambient light only. */
  function mk(key, params, hooks = {}) {
    const m = new THREE.MeshStandardMaterial(params);
    patchStandard(m, U, {
      ...hooks,
      vertPars: VERT_PARS() + (hooks.vertPars || ''), vertPos: VERT_POS + (hooks.vertPos || ''), vertWorld: VERT_HIDE + (hooks.vertWorld || ''),
      fragPars: FRAG_PARS + (hooks.fragPars || ''),
      fragColor: (params.map ? BAKED_DECODE : '') + (hooks.fragColor || 'diffuseColor.rgb*=vCol.rgb;'),
    }, uni, `farmd-${key}`);
    const base = m.onBeforeCompile;
    m.onBeforeCompile = (s, r) => {
      base(s, r);
      s.fragmentShader = s.fragmentShader.replace('#include <aomap_fragment>', '#include <aomap_fragment>\n reflectedLight.indirectDiffuse*=vCol.a; reflectedLight.indirectSpecular*=vCol.a*vCol.a;');
    };
    return m;
  }
  const WEATHER = /* glsl */`
    float tiN1=fbm3o(vTuv*vec2(1.1,6.)+vAux.x*31.), tiN2=vnoise(vTuv*vec2(7.,55.)+vAux.x*9.);
    float tiH=tiHg();`;
  const MATS = {
    // painted lap siding. aux: x seed, y wear 0..1. The back of the sheet is the lath-and-plaster side.
    siding: {
      cast: true, m: mk('siding', { ...bakedParams(tex.clap), side: THREE.DoubleSide }, {
        fragColor: WEATHER + /* glsl */`
          // each course is cut from lengths of board: butt joints, and paint that ages board by board
          float tiCo=floor(vTuv.y*10.), tiJu=vTuv.x/3.4+hash11(tiCo*1.37+vAux.x), tiBd=hash11(floor(tiJu)*7.1+tiCo*3.3+vAux.x*5.);
          float tiJd=abs(fract(tiJu)-.5)*3.4, tiJw=fwidth(vTuv.x);
          float tiJoint=(1.-smoothstep(.0015,.004+tiJw,tiJd))*clamp(.006/max(tiJw,1e-4),0.,1.);
          float tiWear=smoothstep(.66,.88,tiN1*.62+tiN2*.2+tiBd*.16+vAux.y*.30+.3*(1.-smoothstep(.25,1.5,tiH)));
          vec3 tiWood=vec3(.205,.185,.16)*(.75+.5*tiN2);
          diffuseColor.rgb=mix(diffuseColor.rgb*vCol.rgb*(.93+.1*tiBd),tiWood,tiWear*.9);
          diffuseColor.rgb*=1.-.55*tiJoint;
          diffuseColor.rgb*=1.-.22*smoothstep(.35,.9,vnoise(vec2(vTuv.x*5.+vAux.x*7.,vTuv.y*.35)))*(.4+.6*vAux.y);
          #define SPL .62
          ${SPLASH}
          if(!gl_FrontFacing) diffuseColor.rgb=vec3(.27,.24,.19)*(.65+.6*tiN1);`,
        fragRough: 'roughnessFactor=mix(roughnessFactor,.93,tiWear);',
        fragNormal: 'if(!gl_FrontFacing) normal=normalize(vNormal)*-1.;',
      }),
    },
    // smooth painted boards: casings, corner boards, fascia, porch work. aux: x seed, y wear, z gloss
    trim: {
      cast: true, m: mk('trim', { ...bakedParams(tex.trim), side: THREE.DoubleSide }, {
        fragColor: WEATHER + /* glsl */`
          float tiWear=smoothstep(.62,.86,fbm3o(vTuv*vec2(9.,2.2)+vAux.x*31.)*.8+tiN2*.2+vAux.y*.32+.2*(1.-smoothstep(.2,1.4,tiH)));
          vec3 tiWood=vec3(.215,.19,.16)*(.75+.5*tiN2);
          diffuseColor.rgb=mix(diffuseColor.rgb*vCol.rgb,tiWood,tiWear*.9);
          #define SPL .5
          ${SPLASH}`,
        fragRough: 'roughnessFactor=mix(mix(roughnessFactor,.3,vAux.z),.93,tiWear);',
      }),
    },
    // bare weathered boards, optionally stained by aCol
    board: {
      cast: true, m: mk('board', { ...bakedParams(tex.timber), side: THREE.DoubleSide }, {
        fragColor: /* glsl */`
          { float tiB=floor(vTuv.x), tiF=fract(vTuv.x), tiT=hash11(tiB*3.7+vAux.x*5.);
            diffuseColor.rgb*=vCol.rgb*(.78+.44*tiT)*(.85+.3*vnoise(vTuv*vec2(.7,.25)+vAux.x*13.));
            diffuseColor.rgb*=1.-.8*(1.-smoothstep(.015,.06,min(tiF,1.-tiF)))*vAux.y; }
          #define SPL .45
          ${SPLASH}`,
      }),
    },
    // barn boards: weathered timber under what is left of the paint. uv: u 0..1 across the board, v metres. aCol = paint colour; aux: x seed, y paint left 0..1
    bboard: {
      cast: true, m: mk('bboard', { ...bakedParams(tex.timber), side: THREE.DoubleSide }, {
        // gaps and board edges far thinner than a pixel only sparkle: aux.z slides a corner sideways to close them with distance
        vertWorld: 'tiWorld.xz+=vec2(-normal.z,normal.x)*aAux.z*smoothstep(.009,.03,distance(tiWorld.xyz,uCamPos)/(projectionMatrix[1][1]*540.));',
        fragColor: /* glsl */`
          float tiSd=vAux.x, tiPa=vAux.y;
          float tiFw=fwidth(vTuv.x), tiN=fbm3o(vTuv*vec2(1.6,.8)+tiSd*17.)+.32*mix(vnoise(vTuv*vec2(19.,2.6)+tiSd*5.),.5,smoothstep(.02,.07,tiFw));
          float tiH=tiHg();
          float tiEdge=mix(1.-smoothstep(.0,.16,min(vTuv.x,1.-vTuv.x)),.16,smoothstep(.15,.5,tiFw));
          float tiCover=tiPa>.02?smoothstep(.22-.3*min(tiFw,1.),.36+.3*min(tiFw,1.),tiPa+.58-tiN-.30*(1.-smoothstep(.2,2.4,tiH))-.14*tiEdge):0.;
          float tiTone=hash11(tiSd*7.7);
          vec3 tiWood=diffuseColor.rgb*(.72+.5*tiTone);
          // chalked paint, thinner and paler where the grain shows through
          vec3 tiPc=vCol.rgb*(.82+.3*tiTone)*(1.-.22*tiN); tiPc=mix(tiPc,vec3(dot(tiPc,vec3(.4,.4,.2)))+.008,.16);
          diffuseColor.rgb=mix(tiWood,tiPc,tiCover*(.80+.2*smoothstep(.4,.9,tiN)));
          // water stain creeping up from the sill
          diffuseColor.rgb*=1.-.3*(1.-smoothstep(.0,.9,tiH+.3*tiN));
          #define SPL .4
          ${SPLASH}`,
        fragRough: 'roughnessFactor=mix(roughnessFactor,.72,tiCover);',
      }),
    },
    // asphalt shingles. aux: x seed, y age
    roof: {
      cast: true, m: mk('roof', { ...bakedParams(tex.shingle), side: THREE.DoubleSide }, {
        fragColor: /* glsl */`
          diffuseColor.rgb*=vCol.rgb;
          { float tiSt=vnoise(vec2(vTuv.x*2.3+vAux.x*5.,vTuv.y*.22)), tiBl=fbm3o(vTuv*.31+vAux.x*3.);
            diffuseColor.rgb*=(1.-.26*smoothstep(.45,.9,tiSt))*(.82+.36*tiBl);
            diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.15,.14,.125),vAux.y*.5*smoothstep(.35,.8,tiBl));
            // three-tab courses 0.143 m to the weather; a tab here and there has blown off and shows the dark felt of the course below
            float tiCr=floor(vTuv.y*7.), tiTb=floor(vTuv.x*3.+.5*mod(tiCr,2.)), tiTh=hash11(tiTb*5.3+tiCr*9.1+vAux.x*3.);
            diffuseColor.rgb*=.9+.2*hash11(tiTh*31.7);
            float tiGone=step(1.-.012-.03*vAux.y,tiTh);
            diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.035,.033,.03)*(.8+.5*tiSt),tiGone*.85);
            if(!gl_FrontFacing) diffuseColor.rgb=vec3(.2,.15,.1)*(.6+.6*tiSt); }`,
        fragNormal: 'if(!gl_FrontFacing) normal=normalize(vNormal)*-1.;',
      }),
    },
    stone: { cast: true, m: mk('stone', bakedParams(tex.stone), { fragColor: `diffuseColor.rgb*=vCol.rgb;\n#define SPL .55\n${SPLASH}` }) },
    brick: { cast: true, m: mk('brick', bakedParams(tex.brick), { fragColor: `diffuseColor.rgb*=vCol.rgb; diffuseColor.rgb*=1.-.35*vAux.y*smoothstep(.3,.8,vnoise(vec2(vTuv.x*6.,vTuv.y*.6)));` }) },
    concrete: { cast: true, m: mk('concrete', bakedParams(tex.concrete), { fragColor: `diffuseColor.rgb*=vCol.rgb;\n#define SPL .5\n${SPLASH}` }) },
    // painted or bare metal, rubber, plastic. aCol = base colour; aux: x roughness, y metalness, z rust/dirt 0..1, w emissive gain (-.25: a blade of grass; -1: smooth sprayed enamel, without the bake's dents; -2: a painted tank, rust running down it; -3: standing water)
    metal: {
      cast: true, m: mk('metal', { ...bakedParams(tex.metal), side: THREE.DoubleSide }, {
        fragColor: /* glsl */`
          float tiG=fbm3o(vTuv*3.1+vCol.r*17.), tiG2=vnoise(vTuv*vec2(23.,4.));
          vec3 tiWn=tiWN(normalize(vNormal));
          // rust blooms out of seams, chips and low edges; dust lies on anything that faces up
          float tiRust=smoothstep(1.12-vAux.z*.75,1.3-vAux.z*.6,tiG*1.1+tiG2*.25+.2*(1.-smoothstep(.0,.5,tiHg())));
          bool tiTank=vAux.w<-1.5&&vAux.w>-2.5, tiWater=vAux.w<-2.5;
          if(tiTank){
            // runs of rust from seams and fittings, straight down whichever way the plate faces; bare scabs where the paint has gone
            vec3 P=vTiWorld; float wz=abs(tiWn.z)/(abs(tiWn.x)+abs(tiWn.z)+1e-3);
            float sA=mix(vnoise(vec2(P.z*11.,P.y*.7+9.)),vnoise(vec2(P.x*11.,P.y*.7+3.)),wz), sB=mix(vnoise(vec2(P.z*43.,P.y*1.6+5.)),vnoise(vec2(P.x*43.,P.y*1.6)),wz);
            float side=smoothstep(.85,.25,tiWn.y)*(.55+.45*smoothstep(.3,-.6,tiWn.y));
            tiRust=.8*smoothstep(.72-.3*vAux.z,.98-.3*vAux.z,sA*.62+sB*.38)*side+smoothstep(.69,.84,vnoise(P.xz*7.+P.y*vec2(5.,-6.))*.5+vnoise(P.zx*23.+P.y*vec2(19.,17.))*.32+.18*vnoise(P.xz*61.+P.y*47.))*(.4+vAux.z);
            tiG=vnoise(P.xz*2.1+P.y*1.7); tiRust=clamp(tiRust,0.,1.);
          }
          float tiFade=vAux.z*smoothstep(.2,.95,tiWn.y)*(.5+.5*tiG);
          diffuseColor.rgb*=vCol.rgb;
          diffuseColor.rgb=mix(diffuseColor.rgb,mix(diffuseColor.rgb,vec3(dot(diffuseColor.rgb,vec3(.33))),.55)*1.25+.02,tiFade*.7);
          diffuseColor.rgb=mix(diffuseColor.rgb,mix(vec3(.066,.036,.024),vec3(.132,.074,.045),tiG2)*(tiTank?.62:.74),tiRust*(tiTank?.85:.94));
          if(tiTank) diffuseColor.rgb*=(.86+.24*tiG)*(1.-.35*smoothstep(-.2,-.9,tiWn.y));
          #define SPL (vAux.w<-2.5||vAux.w>.01||abs(vAux.w+.25)<.1?0.:.5)
          ${SPLASH}
          // stock tank: dark, clear, green-brown scum and chaff against the rim
          if(tiWater){ float sc=(1.-smoothstep(.02,.16,vTuv.y+.12*(vnoise(vTiWorld.xz*6.)-.5)))*(.4+.6*vnoise(vTiWorld.xz*40.)); diffuseColor.rgb=mix(vec3(.010,.014,.011),vec3(.10,.095,.045),sc*.8); tiRust=sc*.5; tiFade=0.; }`,
        fragRough: 'roughnessFactor=mix(clamp(vAux.x*(.75+.5*roughnessFactor)+tiFade*.3,.04,1.),.95,tiRust);',
        fragMetal: 'metalnessFactor=vAux.y*(1.-tiRust);',
        fragEmissive: `totalEmissiveRadiance+=vCol.rgb*max(vAux.w,0.);
          if(vAux.w<-2.5){ // sky reflected with fresnel; the low band is the dark wall and rim on the far side of the tank, broken by the ripples
            vec3 Vv=normalize(vViewPosition), Rv=reflect(-Vv,normal); vec3 Rw=normalize((vec4(Rv,0.)*viewMatrix).xyz);
            float F=.02+.98*pow(1.-clamp(dot(normal,Vv),0.,1.),5.);
            vec3 sky=mix(vec3(.36,.37,.38),vec3(.13,.17,.25),smoothstep(0.,.9,Rw.y));
            sky*=mix(.18,1.,smoothstep(.05,.3,Rw.y+.07*(vnoise(vTiWorld.xz*31.+uTime*.4)-.5)));
            totalEmissiveRadiance+=sky*F*.55*(.7+.6*vnoise(vTiWorld.xz*3.+uTime*.15)); }`,
        fragNormal: `if(vAux.w<-2.5){
            // small irregular wind ripples: three octaves of advected value noise, patchy in gusts, nearly flat in the lulls (no regular wave train)
            vec2 q=vTiWorld.xz, wd=vec2(-.7,-.7); float t=uTime, hs[3];
            float gust=smoothstep(.25,.85,vnoise(q*.9+wd*t*.5)*.6+vnoise(q*2.3-wd*t*.8+5.)*.4);
            for(int k=0;k<3;k++){ vec2 qq=q+(k==1?vec2(.008,0.):k==2?vec2(0.,.008):vec2(0.));
              vec2 wp=qq+.06*vec2(vnoise(qq*5.+t*.3),vnoise(qq*5.+9.-t*.3));
              hs[k]=vnoise(wp*vec2(17.,26.)+wd*t*1.1)*.5+vnoise(wp*vec2(39.,52.)-wd*t*.7+3.)*.32+vnoise(wp*97.+wd*t*1.9+11.)*.18; }
            float amp=.0022*(.25+1.6*gust);
            vec2 gr=vec2(hs[1]-hs[0],hs[2]-hs[0])/.008*amp;
            normal=normalize((viewMatrix*vec4(normalize(vec3(-gr.x,1.,-gr.y)),0.)).xyz); }
          else if(vAux.w<-.5) normal=normalize(mix(normal,normalize(vNormal)*(gl_FrontFacing?1.:-1.),.93));
          else if(vAux.w<-.1) normal=normalize(mix(normalize(vNormal)*(gl_FrontFacing?1.:-1.),(viewMatrix*vec4(0.,1.,0.,0.)).xyz,.75));   // thin blades scatter light: shade them like the turf they stand in`,
      }),
    },
    // window glass with a room behind it. uv in metres from the pane's lower left; aux: x width, y height, z seed, w lamp 0..1
    glass: {
      cast: false, m: mk('glass', { roughness: 0.07, metalness: 0, envMapIntensity: 1.25 }, {
        fragColor: /* glsl */`
          vec3 tiE=vec3(0.);
          { vec2 sz=max(vAux.xy,vec2(.05)); float sd=vAux.z;
            vec3 dp1=dFdx(vTiWorld), dp2=dFdy(vTiWorld); vec2 du1=dFdx(vTuv), du2=dFdy(vTuv);
            vec3 T=dp1*du2.y-dp2*du1.y, Bt=dp2*du1.x-dp1*du2.x, Ng=cross(dp1,dp2);
            float tl=max(dot(T,T),1e-16), bl=max(dot(Bt,Bt),1e-16), nl=max(dot(Ng,Ng),1e-16);
            T*=inversesqrt(tl); Bt*=inversesqrt(bl); Ng*=inversesqrt(nl);
            vec3 Vd=normalize(uCamPos-vTiWorld);
            vec2 par=-vec2(dot(Vd,T),dot(Vd,Bt))/max(abs(dot(Vd,Ng)),.2);
            vec2 qc=(vTuv+par*.06)/sz, qr=(vTuv+par*1.3)/sz;
            float h1=hash11(sd*7.31+.3), h2=hash11(sd*3.17+.7), h3=hash11(sd*11.9+.1);
            // gathered curtain panels at the sides, a roller blind pulled part way down behind them
            float open=mix(.22,.8,h1)*step(.12,h2);
            float fold=sin(qc.x*sz.x*46.+2.5*sin(qc.y*2.3+sd*9.)+sd*20.);
            float cov=smoothstep(open*.5-.02,open*.5+.02,abs(qc.x-.5+.04*fold*(1.-qc.y)*(1.-open)));
            cov*=step(0.,qc.x)*step(qc.x,1.)*step(-.02,qc.y)*step(qc.y,1.02);
            float blind=step(1.-mix(.0,.55,h3)*step(.45,h3),qc.y);
            vec3 curt=mix(vec3(.25,.24,.21),vec3(.2,.17,.14),h2)*(.55+.45*fold)*(.7+.3*qc.y);
            vec3 blc=vec3(.2,.18,.135)*(.9+.1*sin(qc.y*sz.y*90.));
            // the room: back wall, ceiling line, a dark shape of furniture
            float inR=step(0.,qr.x)*step(qr.x,1.)*step(0.,qr.y)*step(qr.y,1.);
            vec2 lp=vec2(mix(.2,.8,h2),mix(.25,.5,h1));
            float lamp=exp(-dot((qr-lp)*sz,(qr-lp)*sz)*1.6);
            vec3 roomLit=(vec3(.30,.20,.11)*(.25+lamp*1.6)+vec3(1.3,.85,.42)*smoothstep(.985,.999,1.-dot((qr-lp)*sz,(qr-lp)*sz)*.6))*inR;
            roomLit*=1.-.75*(1.-smoothstep(.3,.34,qr.y))*step(.3,fract(qr.x*1.7+h3));
            vec3 room=vec3(.007,.007,.008);
            float lit=vAux.w;
            vec3 alb=room; alb=mix(alb,blc,blind); alb=mix(alb,curt,cov);
            diffuseColor.rgb=alb;
            // lamp light: straight through the gap, glowing through blind and curtain cloth
            vec3 glow=roomLit; glow=mix(glow,vec3(.40,.25,.10)*(.35+.9*lamp)*(.9+.1*sin(qc.y*sz.y*90.)),blind);
            glow=mix(glow,vec3(.46,.31,.15)*(.3+.9*lamp)*(.55+.45*fold),cov);
            tiE=glow*lit*.55;
            // dust and old putty haze toward the edges of each light
            vec2 ed=min(vTuv,sz-vTuv); float gr=(1.-smoothstep(.0,.09,min(ed.x,ed.y)))*.6+.25*vnoise(vTuv*9.+sd);
            diffuseColor.rgb+=vec3(.05,.047,.04)*gr; }`,
        fragRough: 'roughnessFactor=.06+.25*(1.-smoothstep(0.,.1,min(min(vTuv.x,vAux.x-vTuv.x),min(vTuv.y,vAux.y-vTuv.y))));',
        // old drawn glass is never flat: each light throws a slightly different piece of sky
        fragNormal: 'normal=normalize(normal+.03*vec3(vnoise(vTuv*6.+vAux.z*5.)-.5,vnoise(vTuv*5.+vAux.z*9.+4.)-.5,0.)+.02*vec3(hash11(vAux.z*5.1)-.5,hash11(vAux.z*8.3)-.5,0.));',
        fragEmissive: 'totalEmissiveRadiance+=tiE;',
      }),
    },
  };

  const depthMat = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  depthMat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uni);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aPart; uniform sampler2D uPartTex;\n' + RACK_PARS)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${RACK('transformed')}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n if(texelFetch(uPartTex,ivec2(int(mod(aPart,${PW}.)),int(aPart/${PW}.)),0).r>.5) gl_Position=vec4(2.,2.,2.,1.);`);
  };
  depthMat.customProgramCacheKey = () => 'farmd-depth';

  // ------------------------------------------------------------------ meshes
  const farmMeshes = [];            // per farm: { x, z, near: [mesh], all: [mesh] }
  // One mesh per farm and material. Its index buffer holds the coarse shell first and the fine detail after it, so
  // distance only moves the draw range; beyond MID_LOD the small materials are not drawn at all.
  const FAR_MATS = { siding: 1, roof: 1, bboard: 1, trim: 1, board: 1, stone: 1 };
  function commit(farms) {
    if (parts.length > PW * 64) throw new Error(`farmDetail: too many parts (${parts.length})`);
    for (const f of farms) farmMeshes.push({ x: f.x, z: f.z, meshes: [], tier: -1 });
    let tris = 0; const groups = new Map();
    for (const b of batches.values()) { if (!b.idx.length) continue; const k = `${b.farm}|${b.mat}`; let g = groups.get(k); if (!g) groups.set(k, g = { farm: b.farm, mat: b.mat, lods: [] }); g.lods[b.lod] = b; }
    for (const gr of groups.values()) {
      const cfg = MATS[gr.mat]; if (!cfg) throw new Error(`farmDetail: unknown material ${gr.mat}`);
      const bs = [gr.lods[0], gr.lods[1]].filter(Boolean), cat = (k) => { const o = []; for (const b of bs) for (const v of b[k]) o.push(v); return o; };
      const idx = []; let base = 0, coarse = 0;
      for (const b of bs) { for (const i of b.idx) idx.push(i + base); base += b.pos.length / 3; if (b === gr.lods[0]) coarse = idx.length; }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(cat('pos'), 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(cat('nor'), 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(cat('uv'), 2)); g.setAttribute('aCol', new THREE.Float32BufferAttribute(cat('col'), 4));
      g.setAttribute('aAux', new THREE.Float32BufferAttribute(cat('aux'), 4)); g.setAttribute('aPart', new THREE.Float32BufferAttribute(cat('part'), 1));
      g.setIndex(idx); g.computeBoundingSphere(); tris += idx.length / 3;
      const m = new THREE.Mesh(g, cfg.m); m.matrixAutoUpdate = false; m.castShadow = cfg.cast; m.receiveShadow = true;
      m.customDepthMaterial = depthMat; m.name = `farmd-${gr.farm}-${gr.mat}`; scene.add(m);
      farmMeshes[gr.farm].meshes.push({ m, all: idx.length, coarse, far: !!FAR_MATS[gr.mat] });
    }
    batches.clear();
    return tris;
  }
  function update(cam) {
    for (const f of farmMeshes) {
      const d = Math.hypot(cam.x - f.x, cam.z - f.z), tier = d < NEAR_LOD ? 0 : d < MID_LOD ? 1 : 2;
      if (tier === f.tier) continue; f.tier = tier;
      for (const e of f.meshes) { const n = tier === 0 ? e.all : e.coarse; e.m.geometry.setDrawRange(0, n); e.m.visible = n > 0 && (tier < 2 || e.far); }
    }
    if (dirty) { partTex.needsUpdate = true; dirty = false; }
  }
  Object.assign(api, {
    commit, update, MATS,
    hide(id) { if (id > 0 && !partData[id]) { partData[id] = 255; dirty = true; } },
    showAll() { partData.fill(0); dirty = true; for (let i = 0; i < RACKS; i++) api.rackClose(i); },
    /** Claim a lean for a building with frame matrix M: half width hx and half length hz of the box it covers. -1 when all are in use. */
    rackOpen(m, gy, hx, hz) {
      const i = rackUsed.indexOf(false); if (i < 0) return -1; const q = m.elements, l = Math.hypot(q[0], q[2]); rackUsed[i] = true;
      uni.uRackA.value[i].set(q[12], q[14], gy, 0); uni.uRackB.value[i].set(0, 0, hx, hz); uni.uRackC.value[i].set(q[0] / l, q[2] / l, 0, 0); return i;
    },
    rackPose(i, th, dx, dz, skew) { uni.uRackA.value[i].w = th; const B = uni.uRackB.value[i]; B.x = dx; B.y = dz; uni.uRackC.value[i].z = skew; },
    rackClose(i) { if (i >= 0) { rackUsed[i] = false; uni.uRackA.value[i].w = 0; } },
  });
  return api;
}

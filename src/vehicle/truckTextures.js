// Geometry kit (smooth-normal parametric patches, rounded boxes, lathes, tubes) and the dirt shader / materials
// shared by the truck and the probe. Everything is generated in code.
import * as THREE from 'three';
import { patchStandard } from '../shaders/common.js';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _n = new THREE.Vector3();
const _nm = new THREE.Matrix3();

/** Accumulates indexed triangles; one Geo becomes one draw call. */
export class Geo {
  constructor() { this.pos = []; this.nor = []; this.uv = []; this.aux = []; this.idx = []; this.n = 0; }

  /**
   * Parametric patch. fn(u, v, out) writes a position for each (u,v) from the explicit parameter lists.
   * Normals are central differences on the grid (smooth, consistent). Default facing = dP/du x dP/dv.
   */
  patch(us, vs, fn, o = {}) {
    const nu = us.length, nv = vs.length, P = new Float32Array(nu * nv * 3), t = new THREE.Vector3();
    const wrap = !!o.closedU;
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { fn(us[i], vs[j], t); P.set([t.x, t.y, t.z], (j * nu + i) * 3); }
    const g = (i, j) => (j * nu + i) * 3, base = this.n, M = o.M, flip = !!o.flip, nmat = M ? _nm.getNormalMatrix(M) : null;
    const det = M ? M.determinant() : 1, swap = (flip ? 1 : 0) ^ (det < 0 ? 1 : 0);
    const cols = nu;
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      let i0 = i - 1, i1 = i + 1;
      if (wrap) { if (i0 < 0) i0 = nu - 2; if (i1 > nu - 1) i1 = 1; } else { i0 = Math.max(i0, 0); i1 = Math.min(i1, nu - 1); }
      const j0 = Math.max(j - 1, 0), j1 = Math.min(j + 1, nv - 1);
      _a.set(P[g(i1, j)] - P[g(i0, j)], P[g(i1, j) + 1] - P[g(i0, j) + 1], P[g(i1, j) + 2] - P[g(i0, j) + 2]);
      _b.set(P[g(i, j1)] - P[g(i, j0)], P[g(i, j1) + 1] - P[g(i, j0) + 1], P[g(i, j1) + 2] - P[g(i, j0) + 2]);
      _n.crossVectors(_a, _b);
      if (_n.lengthSq() < 1e-16) { // collapsed pole: borrow the neighbouring row
        const jj = j === 0 ? 1 : j - 1; if (jj < nv) {
          _a.set(P[g(Math.min(i + 1, nu - 1), jj)] - P[g(Math.max(i - 1, 0), jj)], P[g(Math.min(i + 1, nu - 1), jj) + 1] - P[g(Math.max(i - 1, 0), jj) + 1], P[g(Math.min(i + 1, nu - 1), jj) + 2] - P[g(Math.max(i - 1, 0), jj) + 2]);
          _b.set(P[g(i, j1)] - P[g(i, j0)], P[g(i, j1) + 1] - P[g(i, j0) + 1], P[g(i, j1) + 2] - P[g(i, j0) + 2]); _n.crossVectors(_a, _b);
        }
      }
      if (_n.lengthSq() < 1e-20) _n.set(0, 1, 0); _n.normalize(); if (flip) _n.negate();
      _c.set(P[g(i, j)], P[g(i, j) + 1], P[g(i, j) + 2]);
      if (M) { _c.applyMatrix4(M); _n.applyMatrix3(nmat).normalize(); }
      this.pos.push(_c.x, _c.y, _c.z); this.nor.push(_n.x, _n.y, _n.z);
      const uv = o.uv ? o.uv(us[i], vs[j]) : [us[i] * (o.us || 1), vs[j] * (o.vs || 1)];
      this.uv.push(uv[0], uv[1]); this.aux.push(o.aux ? o.aux(us[i], vs[j]) : 0);
    }
    for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) {
      const a = base + j * cols + i, b = a + 1, c = a + cols, d = c + 1;
      if (swap) this.idx.push(a, c, b, b, c, d); else this.idx.push(a, b, c, b, d, c);
    }
    this.n += nu * nv; return this;
  }

  /** Rounded box (centre at origin) whose edges are true quarter-round fillets of radius r. */
  box(sx, sy, sz, r, M, seg = 2) {
    const h = [sx / 2, sy / 2, sz / 2]; r = Math.min(r, Math.min(...h) * 0.98);
    const list = (H) => { const k = []; for (let s = 0; s <= seg; s++) k.push(seg ? r * Math.tan((s / seg) * Math.PI / 4) : 0);
      const l = []; for (let s = seg; s >= 0; s--) l.push(-(H - r) - k[s]); for (let s = 0; s <= seg; s++) l.push((H - r) + k[s]); return l; };
    const L = [list(h[0]), list(h[1]), list(h[2])], inner = h.map((x) => x - r), tmp = new THREE.Vector3();
    const face = (ax, sgn) => {
      const a1 = (ax + 1) % 3, a2 = (ax + 2) % 3;
      this.patch(L[a1], L[a2], (u, v, out) => {
        tmp.set(0, 0, 0); const q = [0, 0, 0]; q[ax] = sgn * h[ax]; q[a1] = u; q[a2] = v;
        const cl = q.map((x, k) => Math.max(-inner[k], Math.min(inner[k], x)));
        _n.set(q[0] - cl[0], q[1] - cl[1], q[2] - cl[2]).normalize();
        out.set(cl[0] + _n.x * r, cl[1] + _n.y * r, cl[2] + _n.z * r);
      }, { M, flip: sgn < 0, uv: (u, v) => [u / sx + 0.5, v / sy + 0.5] });
    };
    for (let ax = 0; ax < 3; ax++) { face(ax, 1); face(ax, -1); }
    return this;
  }

  /** Surface of revolution about +y. chains: arrays of [r, y]; each chain is smooth, chains are hard-edged from each other. */
  lathe(chains, seg = 24, M, o = {}) {
    const us = []; for (let i = 0; i <= seg; i++) us.push(i / seg);
    for (const ch of chains) {
      const vs = ch.map((_, k) => k);
      this.patch(us, vs, (u, v, out) => { const p = ch[v], a = u * Math.PI * 2; out.set(Math.cos(a) * p[0], p[1], Math.sin(a) * p[0]); },
        { M, closedU: true, flip: !o.flip, aux: o.aux ? (u, v) => o.aux(ch[v]) : undefined, uv: (u, v) => [u * (o.uRep || 1), v / Math.max(1, ch.length - 1)] });
    }
    return this;
  }

  /** Cylinder along +y from y0 to y1 with rounded rims of radius bev. */
  cyl(r, y0, y1, seg = 16, M, bev = 0.0) {
    const b = Math.min(bev, r * 0.9, (y1 - y0) * 0.45), ch = [[0, y0]];
    if (b > 0) {
      ch.push([r - b, y0]); for (let s = 1; s <= 3; s++) { const a = (s / 3) * Math.PI / 2; ch.push([r - b + Math.sin(a) * b, y0 + b - Math.cos(a) * b]); }
      ch.push([r, y1 - b]); for (let s = 1; s <= 3; s++) { const a = (s / 3) * Math.PI / 2; ch.push([r - b + Math.cos(a) * b, y1 - b + Math.sin(a) * b]); }
    } else ch.push([r, y0], [r, y1]);
    ch.push([0, y1]); return this.lathe([ch], seg, M);
  }

  /** Sweep a circle (or ellipse via rScale) along a polyline with parallel-transport frames. */
  tube(path, radius, radial = 8, M, o = {}) {
    const n = path.length, T = [], Nn = [], Bb = [];
    for (let i = 0; i < n; i++) { const t = new THREE.Vector3().subVectors(path[Math.min(i + 1, n - 1)], path[Math.max(i - 1, 0)]).normalize(); T.push(t); }
    let up = Math.abs(T[0].y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    let nn = new THREE.Vector3().crossVectors(T[0], up).normalize(), bb = new THREE.Vector3().crossVectors(T[0], nn).normalize();
    for (let i = 0; i < n; i++) {
      if (i > 0) { const ax = new THREE.Vector3().crossVectors(T[i - 1], T[i]); const s = ax.length(); if (s > 1e-6) { ax.divideScalar(s); const ang = Math.asin(Math.min(1, s)); nn = nn.clone().applyAxisAngle(ax, ang); bb = new THREE.Vector3().crossVectors(T[i], nn).normalize(); nn = new THREE.Vector3().crossVectors(bb, T[i]).normalize(); } }
      Nn.push(nn.clone()); Bb.push(bb.clone());
    }
    const us = [], vs = []; for (let i = 0; i <= radial; i++) us.push(i / radial); for (let i = 0; i < n; i++) vs.push(i);
    const rf = typeof radius === 'function' ? radius : () => radius;
    this.patch(us, vs, (u, v, out) => { const a = u * Math.PI * 2, r = rf(v / (n - 1)); out.copy(path[v]).addScaledVector(Nn[v], Math.cos(a) * r * (o.sx || 1)).addScaledVector(Bb[v], Math.sin(a) * r * (o.sy || 1)); },
      { M, closedU: true, flip: !!o.flip, aux: o.aux, uv: (u, v) => [u, v / (n - 1) * (o.len || 1)] });
    if (o.caps) for (const end of [0, n - 1]) {
      const r = rf(end / (n - 1)), c = path[end], tn = T[end], sgn = end === 0 ? -1 : 1;
      const ring = []; for (let i = 0; i <= radial; i++) { const a = (i / radial) * Math.PI * 2; ring.push(new THREE.Vector3().copy(c).addScaledVector(Nn[end], Math.cos(a) * r * (o.sx || 1)).addScaledVector(Bb[end], Math.sin(a) * r * (o.sy || 1))); }
      this.fan(c, ring, tn.clone().multiplyScalar(sgn), M);
    }
    return this;
  }

  /** Flat fan with a fixed normal (caps). */
  fan(c, ring, normal, M) {
    const base = this.n, nmat = M ? _nm.getNormalMatrix(M) : null, nn = normal.clone(); if (M) nn.applyMatrix3(nmat).normalize();
    const put = (p) => { _c.copy(p); if (M) _c.applyMatrix4(M); this.pos.push(_c.x, _c.y, _c.z); this.nor.push(nn.x, nn.y, nn.z); this.uv.push(0.5, 0.5); this.aux.push(0); };
    put(c); ring.forEach(put);
    const det = M ? M.determinant() : 1;
    // winding so the face looks along `normal`
    _a.subVectors(ring[0], c); _b.subVectors(ring[1], c); const ok = _n.crossVectors(_a, _b).dot(normal) > 0;
    for (let i = 0; i < ring.length - 1; i++) { const a = base, b = base + 1 + i, d = base + 2 + i; if (ok === (det > 0)) this.idx.push(a, b, d); else this.idx.push(a, d, b); }
    this.n += ring.length + 1; return this;
  }

  /** Add the contents of another Geo (already in final space) through a matrix. */
  append(o, M) {
    const base = this.n, nmat = M ? _nm.getNormalMatrix(M) : null, swap = M && M.determinant() < 0;
    for (let i = 0; i < o.n; i++) {
      _c.set(o.pos[i * 3], o.pos[i * 3 + 1], o.pos[i * 3 + 2]); _n.set(o.nor[i * 3], o.nor[i * 3 + 1], o.nor[i * 3 + 2]);
      if (M) { _c.applyMatrix4(M); _n.applyMatrix3(nmat).normalize(); }
      this.pos.push(_c.x, _c.y, _c.z); this.nor.push(_n.x, _n.y, _n.z); this.uv.push(o.uv[i * 2], o.uv[i * 2 + 1]); this.aux.push(o.aux[i]);
    }
    for (let i = 0; i < o.idx.length; i += 3) swap ? this.idx.push(base + o.idx[i], base + o.idx[i + 2], base + o.idx[i + 1]) : this.idx.push(base + o.idx[i], base + o.idx[i + 1], base + o.idx[i + 2]);
    this.n += o.n; return this;
  }

  toBuffer() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2)); g.setAttribute('aAux', new THREE.Float32BufferAttribute(this.aux, 1));
    g.setIndex(this.n > 65000 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere(); g.computeBoundingBox(); return g;
  }
}

/** Catmull-Rom through points; returns f(t, out) for t in 0..1. */
export function spline(pts) {
  const n = pts.length - 1, v = pts.map((p) => (p.isVector3 ? p : new THREE.Vector3(p[0], p[1], p[2] || 0)));
  return (t, out = new THREE.Vector3()) => {
    t = Math.min(Math.max(t, 0), 1) * n; const i = Math.min(Math.floor(t), n - 1), f = t - i;
    const p0 = v[Math.max(i - 1, 0)], p1 = v[i], p2 = v[i + 1], p3 = v[Math.min(i + 2, n)], f2 = f * f, f3 = f2 * f;
    return out.set(...[0, 1, 2].map((k) => { const a = [p0.x, p0.y, p0.z][k], b = [p1.x, p1.y, p1.z][k], c = [p2.x, p2.y, p2.z][k], d = [p3.x, p3.y, p3.z][k];
      return 0.5 * ((2 * b) + (-a + c) * f + (2 * a - 5 * b + 4 * c - d) * f2 + (-a + 3 * b - 3 * c + d) * f3); }));
  };
}

/** Round the corners of a polyline with quadratic fillets. */
export function fillet(points, r, steps = 5) {
  const out = [points[0].clone()];
  for (let i = 1; i < points.length - 1; i++) {
    const A = points[i], d1 = _a.subVectors(A, points[i - 1]), d2 = _b.subVectors(points[i + 1], A), l1 = d1.length(), l2 = d2.length();
    const k = Math.min(r, l1 * 0.5, l2 * 0.5), p = A.clone().addScaledVector(d1, -k / l1), q = A.clone().addScaledVector(d2, k / l2);
    for (let s = 0; s <= steps; s++) { const t = s / steps, u = 1 - t; out.push(new THREE.Vector3().addScaledVector(p, u * u).addScaledVector(A, 2 * u * t).addScaledVector(q, t * t)); }
  }
  out.push(points[points.length - 1].clone()); return out;
}

export const V = (x, y, z) => new THREE.Vector3(x, y, z);
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
/** Matrix from translation and optional euler rotation (rx, ry, rz) and scale. */
export function mat(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  _e.set(rx, ry, rz, 'YXZ'); _q.setFromEuler(_e); return new THREE.Matrix4().compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
}
/** Orient +y of a primitive along the segment a->b, origin at a. */
export function between(a, b, extra) {
  const d = new THREE.Vector3().subVectors(b, a), len = d.length(); _q.setFromUnitVectors(_a.set(0, 1, 0), d.normalize());
  const M = new THREE.Matrix4().compose(a, _q, _s.set(1, 1, 1)); if (extra) M.multiply(extra); M.userData = { len }; return M;
}
export { _m };

// ------------------------------------------------------------------------------------------------------------
// Dirt shader: tan caliche mud thrown in fans from the wheels, caked arches and rockers, a dried road film,
// run-off drips, finger wipes, hail dents and rain beads. Works in the object space of the geometry the material
// is on (body space for every merged truck mesh; TI_LOCAL for wheels, probes and other moving parts).
// ------------------------------------------------------------------------------------------------------------
export const DIRT_VERT_PARS = /* glsl */`varying vec3 vOP; varying vec3 vON; attribute float aAux; varying float vAux; varying vec2 vLUv;`;
export const DIRT_VERT_POS = /* glsl */`vOP=transformed; vAux=aAux; vLUv=uv;`;
export const DIRT_VERT_NORMAL = /* glsl */`vON=objectNormal;`;

export const DIRT_FRAG_PARS = /* glsl */`
varying vec3 vOP; varying vec3 vON; varying float vAux; varying vec2 vLUv;
uniform float uMud, uDent, uWetT, uDust;
uniform sampler2D uDecal;
float gMud, gDust, gH, gBead, gWear, gFan, gThick;
vec3 gMudCol, gDustCol;
vec2 tiPlane(vec3 p, vec3 n){ vec3 a=abs(n); return a.x>max(a.y,a.z) ? p.zy : (a.y>a.z ? p.xz : p.xy); }
// Squared wheel-arch outline shared with the geometry: negative inside the opening, roughly metres.
float tiArch(float z, float y){ vec2 d=abs(vec2(abs(z)-1.975,y-.42))/vec2(.62,.585); return (pow(pow(d.x,3.3)+pow(d.y,3.3),.30303)-1.)*.6; }
// Spray leaving one tyre: polar coordinates round the contact patch, strongest low and behind the wheel.
float tiFan(vec3 p, float wz, out vec2 pol){
  vec2 v=vec2(p.z-wz,p.y-.16); float rho=length(v)+1e-4, phi=atan(v.y,abs(v.x)+1e-4);
  pol=vec2(phi*1.25*sign(v.x),rho);
  float env=smoothstep(-.05,.22,phi)*(1.-smoothstep(.85,1.45,phi))*exp(-max(rho-.60,0.)*2.0)*smoothstep(.30,.62,rho);
  return env*(v.x>0. ? 1. : .42);
}
float tiCover(vec3 p, vec3 n, out vec2 qp){
#ifdef TI_LOCAL
  qp=p.xz; gFan=0.;
  float rr=length(p.xz); return (.18+.33*smoothstep(.05,.2,rr)+.2*hash12(floor(p.xz*17.)+floor(p.y*9.)))*(.75+.35*abs(n.y));
#else
  float side=smoothstep(.30,.75,abs(n.x)), rear=smoothstep(.25,.7,n.z), front=smoothstep(.3,.8,-n.z), under=max(-n.y,0.);
  vec2 pa; float fan=tiFan(p,p.z<.25?-1.975:1.975,pa)*(side+.5*rear)*smoothstep(.55,.75,abs(p.x));
  qp=pa; gFan=fan;
  float low=1.-smoothstep(.42,1.02,p.y), rock=1.-smoothstep(.50,.72,p.y);
  float ar=tiArch(p.z,p.y), clod=(1.-smoothstep(0.,.11,abs(ar)))*.85+(1.-smoothstep(-.06,.0,ar))*.75;
  clod*=smoothstep(.55,.70,abs(p.x));
  float c=side*(low*.50+rock*.55)+fan*1.15+clod;
  c+=rear*(.14+.8*(1.-smoothstep(.3,.8,p.y)))+front*low*.22+under*.85;
  c+=max(n.y,0.)*.05;
  // wiped by hands round the door handles; finger and palm marks on the tailgate come from the decal atlas
  vec3 hp=vec3(abs(p.x),p.y,p.z); float wipe=smoothstep(.05,.13,length(hp-vec3(.99,1.165,-.20)))*smoothstep(.05,.13,length(hp-vec3(.99,1.165,.90)));
  if(p.z>2.9&&n.z>.4) wipe*=1.-texture2D(uDecal,vec2((p.x+.865)/1.73,(p.y-.70)/.62)).g;
  if(abs(p.x)>1.06&&p.y>1.3) c*=.35;
  return c*mix(.06,1.,wipe);
#endif
}
// Dried spots: 3x3 neighbourhood, returns coverage and writes a dome height.
float tiDrops(vec2 q, float scale, float cover, float rmax, out float hgt){
  vec2 g=q*scale, ci=floor(g), cf=fract(g); float best=0.; hgt=0.;
  for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){
    vec2 o=vec2(float(i),float(j)), c=ci+o; vec3 h=hash32(c);
    float on=step(h.z,cover);
    vec2 d=o+.12+.76*h.xy-cf;
    // (most drops are fine, a few are fat; the fine ones dry to a thin stain the paint shows through)
    float z=hash12(c+3.7), r=rmax*mix(.26+.74*z*z*z,.3+.7*z,cover)*(.62+.38*cover), k=length(d)/max(r,1e-3);
    float m=on*(1.-smoothstep(.62,1.,k))*mix(.30+.70*z*hash12(c+9.1),1.,cover); best=max(best,m); hgt=max(hgt,m*sqrt(max(1.-k*k,0.)));
  } return best;
}
// Dimples (hail) and beads (rain): returns height in metres, negative for dents.
float tiDimple(vec2 q, float scale, float prob, float rad, out float shape, out vec2 grad){
  vec2 g=q*scale, ci=floor(g), cf=fract(g); float hh=0.; shape=0.; grad=vec2(0.);
  for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){
    vec2 o=vec2(float(i),float(j)), c=ci+o; vec3 h=hash32(c+11.);
    float on=step(h.z,prob); vec2 d=o+.15+.7*h.xy-cf; float rr=rad*(.55+.6*h.x), k=length(d)/rr;
    float m=on*max(1.-k*k,0.), v=m*m; if(v>hh){ hh=v; grad=4.*m*d*scale/(rr*rr); } shape=max(shape,on*(1.-smoothstep(.8,1.,k)));
  } return hh;
}
vec2 gQ, gHG;                            // surface coordinates (m) and the exact slope of the fine beads in them
vec3 tiBump(vec3 N, vec3 vp, float h){
  vec3 sx=dFdx(vp), sy=dFdy(vp), r1=cross(sy,N), r2=cross(N,sx); float det=dot(sx,r1);
  if(abs(det)<1e-12) return N;
  // screen differences are blocky across a 2x2 quad, which shows on beads a few pixels wide: those bring their own gradient
  vec2 qx=dFdx(gQ), qy=dFdy(gQ); if(dot(qx,qx)+dot(qy,qy)>1e-3) { qx=vec2(0.); qy=vec2(0.); }
  vec3 g=sign(det)*((dFdx(h)+dot(gHG,qx))*r1+(dFdy(h)+dot(gHG,qy))*r2);
  // on a rim, a chain link or any surface turning edge-on inside the 2x2 quad the screen differences span two surfaces and the tilt runs away:
  // that was the gold dotted outline on thin metal, flickering as the truck moved. Bound the tilt (about 30 degrees).
  float gl=length(g), lim=.30*abs(det); if(gl>lim) g*=lim/gl;
  g*=smoothstep(.04,.32,abs(dot(N,normalize(vp))))*(1.-smoothstep(.10,.30,length(fwidth(N))));   // and no bump where the surface itself turns within a pixel
  return normalize(abs(det)*N-g);
}
// A view-space direction in the truck's own axes. The truck is rigid, so the triangle's derivatives give the same basis in both spaces.
vec3 tiToObj(vec3 v){
  vec3 T1=dFdx(vOP), T2=dFdy(vOP), V1=-dFdx(vViewPosition), V2=-dFdy(vViewPosition), No=cross(T1,T2), Nv=cross(V1,V2);
  float dn=dot(Nv,Nv); if(dn<1e-20) return vec3(0.,0.,1.);
  return normalize(T1*dot(cross(v,V2),Nv)/dn+T2*dot(cross(V1,v),Nv)/dn+No*dot(v,Nv)/dn);
}
`;

/** Works out gMud/gDust/gH/gBead and the mud colour; DIRT_FRAG_APPLY then tints diffuseColor. A material may edit the g* values in between. */
export const DIRT_FRAG_CALC = /* glsl */`
{
  vec3 P=vOP, N=normalize(vON); vec2 q=tiPlane(P,N), qp;
  float c=tiCover(P,N,qp)*uMud*2.2;
  float big=fbm3o(q*3.1+vec2(7.,3.)), mid=vnoise(q*19.+5.), fine=vnoise(q*64.+2.);
  float clump=.45+1.1*smoothstep(.25,.75,fbm3o(q*5.3+vec2(2.,9.)));
  float hd1,hd2,hd3,hd4;
  float d1=tiDrops(q,120.,clamp(c*clump*.85,0.,.92),.36,hd1);
  float d2=tiDrops(q+17.,36.,clamp(c*clump*.55,0.,.88),.42,hd2);
  float fc=gFan*uMud*2.2;
  float d3=tiDrops(qp*vec2(1.,.34)+31.,64.,clamp(fc*1.25,0.,.94),.46,hd3);
  float d4=tiDrops(qp*vec2(1.,.30)+5.,31.,clamp(fc*.55-.12,0.,.7),.46,hd4);
  float drip=vnoise(vec2(q.x*37.,q.y*2.6+1.));
  float cake=smoothstep(.60,.84,c*(.50+.95*big)+(mid-.5)*.26+(fine-.5)*.10+(drip-.5)*.22-.04);
  gMud=clamp(max(cake,max(max(d3,d4*.95),max(d1*.9,d2))),0.,1.);
  gThick=cake;
  gH=cake*(.004+.007*mid+.003*fine)+d1*hd1*.0014+d2*hd2*.003+d3*hd3*.0032+d4*hd4*.005;
  // thin splatter dries pale; the cores of thick cake stay damp and dark
  float damp=clamp(cake*(.04+.40*smoothstep(.55,.85,big))+uWetT*.7,0.,1.);
#ifndef TI_LOCAL
  damp=max(damp,(1.-smoothstep(-.05,.02,tiArch(P.z,P.y)))*smoothstep(.5,.7,abs(P.x))*.85);
#endif
  gMudCol=mix(vec3(.385,.300,.200),vec3(.125,.090,.058),damp)*(.80+.40*mid)*(.92+.16*fine);
#ifdef TI_LOCAL
  float film=uDust*(.30+.4*max(N.y,0.))*(.6+.8*big);
#else
  // road film: a gradient up the flanks, heavy on the tail where the wake curls round, light on top faces
  float side=smoothstep(.3,.8,abs(N.x)), rear=smoothstep(.25,.7,N.z);
  float film=uDust*(.20+.42*max(N.y,0.)+side*.75*(1.-smoothstep(.45,1.25,P.y))+rear*(.40+.75*(1.-smoothstep(.55,1.25,P.y)))+.5*max(-N.y,0.));
  film*=.55+.9*big;
  // dried run-off: dirty water streaks hanging below the belt line and the bed rail
  float sk=vnoise(vec2(q.x*58.,q.y*1.7+4.)), top=P.z>1.22?1.34:1.30, dd=top-.012-P.y;
  film+=side*uDust*1.5*smoothstep(.62,.9,sk)*step(0.,dd)*(1.-smoothstep(.0,.20+.35*vnoise(vec2(q.x*58.,9.)),dd));
  if(P.z>2.9&&N.z>.4) film*=1.-.92*texture2D(uDecal,vec2((P.x+.865)/1.73,(P.y-.70)/.62)).g;
#endif
#ifndef TI_LOCAL
  if(abs(P.x)>1.06&&P.y>1.3) film*=.40;
#endif
  film*=1.-.6*uWetT;
  gDust=clamp(film,0.,.93);
  gDustCol=vec3(.40,.325,.225)*(.85+.3*big);
  // hail dents on up-facing surfaces, rain beads everywhere clean
  float dsh, bsh; vec2 dg, bg; float dh=tiDimple(q,12.,uDent*.55,.30,dsh,dg)*step(.25,N.y)*uDent;
  float vd=length(vViewPosition); float bf=1.-smoothstep(3.,11.,vd);
  float bh=tiDimple(q+3.,150.,uWetT*.42,.42,bsh,bg)*bf*(1.-gMud), bh2; vec2 bg2; float bsh2; bh2=tiDimple(q+9.,62.,uWetT*.16,.40,bsh2,bg2)*bf*(1.-gMud);
  gQ=q; gHG=(bg*.0006+bg2*.0016)*bf*(1.-gMud);
  gH+=-dh*.0028; gBead=max(bsh,bsh2)*bf*uWetT*(1.-gMud);
}`;
export const DIRT_FRAG_APPLY = /* glsl */`
gDust*=1.-gMud;
diffuseColor.rgb=mix(diffuseColor.rgb,gDustCol,gDust);
diffuseColor.rgb=mix(diffuseColor.rgb,gMudCol,gMud);
`;
export const DIRT_FRAG_ROUGH = /* glsl */`roughnessFactor=mix(roughnessFactor,.97,gMud); roughnessFactor=mix(roughnessFactor,.86,gDust*.9); roughnessFactor=mix(roughnessFactor,.12,gBead*.8);`;
export const DIRT_FRAG_METAL = /* glsl */`metalnessFactor*=(1.-gMud)*(1.-gDust*.7);`;
export const DIRT_FRAG_NORMAL = /* glsl */`normal=tiBump(normal,-vViewPosition,gH);`;

// Low sun on pale ground: the road and wheat throw warm light back up under the truck, which the sky-only IBL lacks.
export const DIRT_FRAG_BOUNCE = /* glsl */`totalEmissiveRadiance+=diffuseColor.rgb*(1.-metalnessFactor)*uSunCol*(.016*(.5-.5*normalize(vON).y)*sunVis(vTiWorld));`;

/** Replaces the clearcoat setup so mud and dust kill the lacquer. */
function dirtClearcoat(mat) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (s) => {
    prev(s);
    s.fragmentShader = s.fragmentShader.replace('#include <lights_physical_fragment>', THREE.ShaderChunk.lights_physical_fragment
      .replace('material.clearcoat = clearcoat;', 'material.clearcoat = clearcoat*(1.-gMud)*(1.-gDust*.8)*(1.-gWear);')
      .replace('material.clearcoatRoughness = clearcoatRoughness;', 'material.clearcoatRoughness = mix(clearcoatRoughness,.6,max(gMud,gDust*.8));'));
  };
}

/** 1x1 stand-in for the decal atlas (R lettering, G wipe marks, B door lettering). */
function blankTexture() { const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); t.needsUpdate = true; return t; }
/** Shared dirt uniforms; one object so every material updates together. */
export function makeDirtUniforms() {
  return { uMud: { value: 0.45 }, uDent: { value: 0 }, uWetT: { value: 0 }, uDust: { value: 0.5 }, uDecal: { value: blankTexture() } };
}

/**
 * patchStandard hooks that apply the dirt shader.
 * extra: {local, pre (base colour, under the dirt), mid (edit g* before it is applied), post, roughPre, rough, metalPre, metal, emissive, vertPars, vertPos, fragPars}.
 */
export const dirtHooks = (extra = {}) => ({
  vertPars: DIRT_VERT_PARS + (extra.vertPars || ''), vertPos: DIRT_VERT_POS + (extra.vertPos || ''), vertNormal: DIRT_VERT_NORMAL,
  fragPars: (extra.local ? '#define TI_LOCAL\n' : '') + DIRT_FRAG_PARS + (extra.fragPars || ''),
  fragColor: 'gWear=0.;' + (extra.pre || '') + DIRT_FRAG_CALC + (extra.mid || '') + DIRT_FRAG_APPLY + (extra.post || ''),
  fragRough: (extra.roughPre || '') + DIRT_FRAG_ROUGH + (extra.rough || ''), fragMetal: (extra.metalPre || '') + DIRT_FRAG_METAL + (extra.metal || ''), fragNormal: DIRT_FRAG_NORMAL,
  fragEmissive: (extra.emissive || '') + DIRT_FRAG_BOUNCE,
});

// ---- trim palette: one material draws every non-painted part; the vertex aux attribute picks the entry
export const TRIM = { black: 0, armour: 1, zinc: 2, chassis: 3, plastic: 4, rubber: 5, liner: 6, chrome: 7, strap: 8, olive: 9, red: 10, case: 11, tread: 12, mesh: 13, plate: 14, rim: 15, disc: 16, white: 17, mirror: 18 };
// rgb + roughness, then metalness + rust amount
export const TRIM_PAL = [
  [0.022, 0.023, 0.026, 0.52, 0.30, 0.62], [0.055, 0.057, 0.062, 0.74, 0.55, 0.80], [0.33, 0.33, 0.34, 0.42, 0.90, 0.75], [0.030, 0.030, 0.033, 0.70, 0.40, 1.05],
  [0.020, 0.021, 0.023, 0.64, 0.0, 0.0], [0.015, 0.015, 0.016, 0.90, 0.0, 0.0], [0.013, 0.013, 0.014, 0.86, 0.0, 0.0], [0.60, 0.61, 0.63, 0.16, 1.0, 0.0],
  [0.50, 0.17, 0.02, 0.80, 0.0, 0.0], [0.065, 0.085, 0.04, 0.55, 0.0, 0.3], [0.33, 0.028, 0.02, 0.5, 0.0, 0.3], [0.021, 0.022, 0.025, 0.55, 0.0, 0.0],
  [0.42, 0.43, 0.45, 0.38, 0.95, 0.0], [0.016, 0.016, 0.018, 0.6, 0.2, 0.0], [1, 1, 1, 0.5, 0.2, 0.0], [0.045, 0.046, 0.05, 0.48, 0.75, 0.7],
  [0.15, 0.135, 0.125, 0.42, 0.9, 1.4], [0.55, 0.54, 0.51, 0.5, 0.0, 0.0], [0.004, 0.004, 0.005, 0.10, 0.0, 0.0],
];
const glArr = (type, rows) => `${type}[${rows.length}](${rows.map((r) => `${type}(${r.map((v) => v.toFixed(3)).join(',')})`).join(',')})`;
const TRIM_GLSL = /* glsl */`
const vec4 TPAL[${TRIM_PAL.length}]=${glArr('vec4', TRIM_PAL.map((r) => r.slice(0, 4)))};
const vec2 TMR[${TRIM_PAL.length}]=${glArr('vec2', TRIM_PAL.map((r) => r.slice(4)))};
uniform sampler2D uPlate; float tiR, tiM;`;
const TRIM_PRE = /* glsl */`{
  int id=int(vAux+.5); vec4 tp=TPAL[id]; vec2 mr=TMR[id]; vec3 P=vOP, N=normalize(vON); vec2 q=tiPlane(P,N);
  vec3 col=tp.rgb; tiR=tp.a; tiM=mr.x; gH=0.;
  // steel: fine scratches showing bare metal, rust blooming from edges and welds
  float n=fbm2(q*4.5+P.y*3.1), n2=vnoise(q*55.+P.zz*43.);
  float sc=vnoise(vec2(dot(P,vec3(91.,7.,33.)),dot(P,vec3(5.,63.,11.))*.04)+n*2.);
  float scr=smoothstep(.80,.86,sc)*(.35+.65*n2)*step(.05,mr.x);
  float rust=smoothstep(.66,.84,n*mr.y+n2*.10);
  col=mix(col,vec3(.115,.052,.026)*(.55+.9*n2),rust*.8);
  col=mix(col,vec3(.20,.20,.205),scr*.5);
  gWear=rust; tiR=mix(tiR,.88,rust); tiM*=1.-rust*.85;
  if(id==${TRIM.liner}){ float s=vnoise(q*420.)*.6+vnoise(q*190.)*.4; col*=.7+.6*s; gWear=-s*.0012; }
  if(id==${TRIM.tread}){ // aluminium tread plate: raised lozenges in a herringbone
    vec2 g=q*36.; vec2 ci=floor(g), cf=fract(g)-.5; float flip=mod(ci.x+ci.y,2.)<.5?1.:-1.; vec2 r=vec2(cf.x+cf.y*flip,(cf.x-cf.y*flip)*.32);
    float lz=(1.-smoothstep(.10,.16,length(r)))*(1.-smoothstep(.25,.7,fwidth(g.x))); col*=.72+.5*lz+.2*(n2-.5); tiR=mix(.46,.26,lz); gWear=-lz*.0011;
  }
  if(id==${TRIM.mesh}){ // punched grille backing
    vec2 g=vLUv*vec2(60.,22.); g.x+=.5*mod(floor(g.y),2.); float hole=(1.-smoothstep(.26,.36,length(fract(g)-.5))); col=mix(col*2.2,vec3(.003),hole); tiR=.5;
  }
  if(id==${TRIM.plate}){ col=texture2D(uPlate,vLUv).rgb; col*=.85+.25*n2; }
  if(id==${TRIM.rubber}){ col*=.8+.5*n2; }
  if(id==${TRIM.white}){ col*=.9+.2*n; }
  diffuseColor.rgb=col;
}`;
// Tow mirror: flat glass above, a wide-angle strip below. The reflected ray sees the truck's own flank, then ground, then sky.
const TRIM_MIRROR = /* glsl */`
vec3 tiMirror(vec3 n){
  vec2 uv=vLUv; float split=.27, wide=step(uv.y,split); vec3 v=-normalize(vViewPosition);
  vec3 up=normalize((viewMatrix*vec4(0.,1.,0.,0.)).xyz), sd=normalize(cross(up,n));
  n=normalize(n-sd*sign(vOP.x)*.20);                       // set the way a driver sets it: the truck's own flank along the inner edge
  if(wide>.5) n=normalize(n+sd*(uv.x-.5)*.62+up*(uv.y/split-.5)*.40);
  vec3 r=reflect(v,n), w=normalize((vec4(r,0.)*viewMatrix).xyz), d=tiToObj(r), P=vOP, col;
  vec3 hz=hazeColor(normalize(vec3(w.x,.03,w.z)));
  if(w.y>0.){ float cl=fbm3o(vec2(atan(w.x,w.z)*3.,w.y*8.)+vec2(uTime*.004,3.)); col=mix(hz,hazeColor(w)*.55+vec3(.035,.042,.052),smoothstep(.0,.30,w.y))*(.70+.60*cl);
    float az=atan(w.x,w.z), tl=vnoise(vec2(az*150.,2.))*.6+vnoise(vec2(az*420.,5.))*.4, gr=smoothstep(.45,.62,vnoise(vec2(az*24.,7.))); col=mix(col,vec3(.030,.034,.026)+hz*.12,.85*(1.-smoothstep(-.001,.0015,w.y-gr*(.003+.011*tl)))); }
  else { // what really lies back there: the road, its verge and whichever crop, in tufts squashed by the grazing view
    float t=min(1.55/max(-w.y,.0025),900.), lt=log(t), az=atan(w.x,w.z), far=smoothstep(30.,260.,t); vec3 h=vTiWorld+w*t;
    float ty=fieldType(h.xz), rd=roadDist(h.xz);
    float blade=vnoise(vec2(az*210.,lt*31.))*.55+vnoise(vec2(az*95.+7.,lt*17.))*.45, clump=vnoise(h.xz*.8)*.6+vnoise(h.xz*.23+5.)*.4, tone=vnoise(h.xz*.045+4.)*.6+vnoise(h.xz*.013)*.4;
    vec3 crop=ty<.5?vec3(.47,.385,.235):ty<1.5?vec3(.205,.185,.095):ty<2.5?vec3(.080,.125,.066):ty<3.5?vec3(.38,.315,.20):vec3(.25,.215,.095);
    vec3 g=mix(crop,vec3(.20,.19,.085),(1.-smoothstep(7.5,9.5,rd))*step(4.,rd+blade*1.2));
    g*=mix(.55+.62*blade*blade+.42*clump,.92,far*.75)*(.72+.56*tone);
    g=mix(g,vec3(.36,.30,.22)*(.86+.28*clump)*(1.-.25*exp(-pow((abs(rd)-1.05)*2.4,2.))),1.-smoothstep(3.1,4.1,rd+(blade-.5)*1.1));
    col=mix(hz,g*(uSunCol*sunVis(h)*.10+vec3(.10,.115,.13)),exp(-t/900.)); }
  float s=sign(P.x), dx=d.x*s; if(dx<-1e-3){ float t=(abs(P.x)-.995)/-dx; vec3 h=P+d*t; if(h.z<3.12&&h.y>.52&&h.y<1.88&&t>0.){
    float roof=step(1.32,h.y); if(roof<.5||h.z<1.2){ float belt=smoothstep(.80,.82,h.y); vec3 pc=mix(vec3(.05,.045,.04),vec3(.42,.40,.35),belt); if(roof>.5&&h.y>1.38&&h.y<1.80&&h.z<1.0) pc=vec3(.02,.024,.026);
      col=pc*(vec3(.13,.145,.16)+uSunCol*sunVis(vTiWorld)*max(dot(uSunDir,normalize(cross(up,n))),0.)*.02)+hz*.03; } } }
  float line=1.-smoothstep(.006,.012,abs(uv.y-split)), rim=1.-smoothstep(.0,.03,min(min(uv.x,1.-uv.x),min(uv.y,1.-uv.y)));
  return col*.80*(1.-line)*(1.-.8*rim);
}`;
const TRIM_EM = /* glsl */`if(int(vAux+.5)==${TRIM.mirror}) totalEmissiveRadiance+=tiMirror(normal)*(1.-gMud)*(1.-.8*gDust);`;
const TRIM_MID = /* glsl */`gH+=-min(gWear,0.)*(1.-gMud); gWear=max(gWear,0.);`;

/** Weathered fleet white. aAux is 1 on a panel edge (shut line) falling to 0 a centimetre in. */
const PAINT_PARS = /* glsl */`
float tiDent(vec3 p, vec4 d){ float k=length(p-d.xyz)/d.w; return k<1. ? (1.-k*k)*(1.-k*k) : 0.; }
float tiSideLetters(vec3 P, vec3 N){
  if(abs(N.x)<.7||P.y<.985||P.y>1.175||P.z<-.86||P.z>-.10) return 0.;
  float u=P.x>0. ? (-.10-P.z)/.76 : (P.z+.86)/.76; return texture2D(uDecal,vec2(u,1.-(1.175-P.y)/.19*.47)).b;
}`;
const PAINT_PRE = /* glsl */`{
  vec3 P=vOP, N=normalize(vON); vec2 q=tiPlane(P,N); vec3 col=diffuseColor.rgb;
  float ox=fbm3o(q*1.3+vec2(3.,11.)), n2=vnoise(q*85.), pit=vnoise(q*260.);
  // chalky oxidation in broad patches, faint yellowing low down and in the lee of trim
  col*=.90+.16*ox; col=mix(col,col*vec3(1.,.955,.86),.55*smoothstep(.45,.8,ox));
  gWear=.55*smoothstep(.35,.8,ox)*max(N.y,.25);
  // lettering: vinyl on the tailgate and the front doors, cracked and peeling
  float ink=tiSideLetters(P,N);
  if(P.z>2.9&&N.z>.4) ink=max(ink,texture2D(uDecal,vec2((P.x+.865)/1.73,(P.y-.70)/.62)).r);
  float peel=smoothstep(.38,.52,fbm2(q*23.)+.25*n2);
  col=mix(col,vec3(.028,.036,.052),ink*(.93-.75*(1.-peel)));
  // stone chips: dense on leading faces and on panel edges, a rust pinprick in the larger ones
  float lead=smoothstep(.2,.9,-N.z)*.55+vAux*.45+(1.-smoothstep(.45,.7,P.y))*.12+.04;
  float cn=vnoise(q*140.+31.), chip=smoothstep(1.-.30*lead,1.-.30*lead+.035,cn*.75+pit*.25);
  col=mix(col,mix(vec3(.16,.165,.17),vec3(.19,.075,.03),smoothstep(.5,.8,vnoise(q*31.))),chip);
  // scratches: brush and wheat pinstriping along the flanks, a few long keyed lines
  float sA=vnoise(vec2(q.x*3.+ox*4.,q.y*340.)), sB=vnoise(vec2(dot(q,vec2(.94,.34))*2.5,dot(q,vec2(-.34,.94))*210.)+7.);
  float scr=smoothstep(.83,.90,sA)*smoothstep(.3,.9,abs(N.x))*smoothstep(.5,.7,vnoise(q*2.3+5.))+smoothstep(.90,.94,sB)*.7;
  col=mix(col,vec3(.30,.30,.29),scr*.55);
  gWear=max(gWear,max(chip,scr*.6));
  // grime packed into shut lines
  col*=mix(1.,.30,smoothstep(.45,1.,vAux)); col=mix(col,col*vec3(.80,.70,.56),smoothstep(0.,.8,vAux)*.8);
  diffuseColor.rgb=col;
}`;
const PAINT_MID = /* glsl */`{
  vec3 P=vOP; vec2 q=tiPlane(P,normalize(vON));
  // sheet metal is never flat: slow oil-canning, plus the dents this truck has collected
  float wav=fbm3o(q*5.5)*.0011+vnoise(q*1.7+9.)*.0016;
  vec4 D[7]=vec4[7](vec4(.99,1.00,2.48,.13),vec4(-.99,.98,-1.46,.10),vec4(.42,.97,3.0,.10),vec4(-.99,.93,.66,.15),vec4(-.28,1.31,-2.05,.075),vec4(.99,1.02,-.45,.09),vec4(-.55,1.02,3.0,.065));
  float dn=0.; for(int i=0;i<7;i++) dn+=tiDent(P,D[i])*D[i].w;
  gH+=(wav-dn*.07)*(1.-gThick);
  gDust=clamp(gDust+dn*1.4,0.,.95);
}`;

const LAMP_PARS = /* glsl */`
uniform float uLamp[9];
const vec3 LCOL[9]=vec3[9](vec3(1.,.004,.0),vec3(1.,.36,.03),vec3(1.,.95,.86),vec3(1.,.93,.80),vec3(1.,.004,.0),vec3(.85,.93,1.),vec3(1.,.93,.82),vec3(1.,.004,.0),vec3(1.,.40,.035));
const vec3 LALB[9]=vec3[9](vec3(.22,.006,.005),vec3(.42,.16,.02),vec3(.42,.42,.40),vec3(.30,.32,.34),vec3(.30,.010,.008),vec3(.45,.47,.50),vec3(.45,.45,.42),vec3(.20,.005,.004),vec3(.40,.15,.02));
vec3 tiEm;`;
const LAMP_PRE = /* glsl */`{
  int id=int(vAux+.5); vec2 uv=vLUv; vec3 N=normalize(vON);
  // moulded lens: pillow optics over a faceted reflector; the filament sits behind the middle
  vec2 cell=uv*(id==4?vec2(9.,9.):vec2(5.,11.)); vec2 cf=fract(cell)-.5;
  float pil=1.-dot(cf,cf)*2.6, edge=(1.-smoothstep(.40,.5,max(abs(cf.x),abs(cf.y))));
  float core=exp(-dot(uv-.5,uv-.5)*110.);
  float facet=(.35+.65*pil)*edge;
  diffuseColor.rgb=LALB[id]*(.45+.85*facet);
  // the lens body saturates softly so a brake lamp stays red after tone mapping; only the small filament core runs hot
  float lv=uLamp[id], body=1.25*(1.-exp(-lv*(.22+.55*facet)/1.25));
  tiEm=LCOL[id]*body+mix(LCOL[id],vec3(1.,.42,.16),.25)*lv*2.6*core;
  gH=0.;
}`;
const LAMP_EM = /* glsl */`totalEmissiveRadiance=tiEm*(1.-gMud)*(1.-.55*gDust);`;

const GLASS_MID = /* glsl */`{
  vec3 P=vOP, N=normalize(vON);
  // glass holds a dust film, thick at the edges where no wiper reaches; mud spots stay
  float border=vAux*vAux, film=clamp(uDust*(.10+1.3*border*border+.20*smoothstep(.3,.8,N.z))*(.7+.6*vnoise(P.zy*5.+P.x)),0.,.9); gMud*=.5;
  // rain and slipstream drag the film on the back glass into runs
  if(N.z>.3) film*=.55+.75*smoothstep(.35,.75,vnoise(vec2(P.x*62.,P.y*3.5))*.6+vnoise(vec2(P.x*21.,P.y*2.))*.4);
  if(P.z<-.2&&N.z<-.3){
    vec3 up=vec3(0.,.649,.761); float w=0., ridge=0.;
    for(int i=0;i<2;i++){
      vec3 d=P-vec3(i==0?-.52:-.02,1.318,-.985); float L=i==0?.64:.58, a=d.x, b=dot(d,up), r=length(vec2(a,b)), th=atan(b,a);
      float inA=smoothstep(-.06,.0,th)*(1.-smoothstep(1.92,1.98,th)), inR=smoothstep(.07,.10,r)*(1.-smoothstep(L-.006,L+.006,r));
      w=max(w,inA*inR); ridge=max(ridge,inA*exp(-pow((r-L-.012)/.010,2.))+inR*exp(-pow((th-2.0)*r/.012,2.)));
    }
    film=mix(film,.035+.03*vnoise(P.xy*vec2(9.,160.)),w*.8)+ridge*.07; gMud*=1.-.97*w;
  }
  gDust=clamp(film,0.,.95);
}`;

// What you see through a pane: the cab is a dark box, lit only by whichever window lies on the far side, with two seats and a driver in between.
const GLASS_PARS = /* glsl */`
float tiBox(vec2 p, vec2 b, float r){ return length(max(abs(p)-b+r,0.))-r; }
float tiOpen(vec2 p, vec2 lo, vec2 hi){ vec2 c=(lo+hi)*.5; return 1.-smoothstep(-.035,.035,tiBox(p-c,(hi-lo)*.5,.07)); }
vec3 tiCabView(){
  vec3 v=-normalize(vViewPosition), d=tiToObj(v), P=vOP;
  float open=0., dash=1.;
  // looking forward through the windscreen: the dash top and bonnet fill its lower part, dark against the sky
  if(d.z<-1e-3){ float t=(-.64-P.z)/d.z; if(t>.25){ vec3 h=P+d*t; open=max(open,tiOpen(h.xy,vec2(-.70,1.37),vec2(.70,1.84))); dash=mix(.10,1.,smoothstep(1.43,1.66,h.y+.04*vnoise(vec2(h.x*7.,2.)))); } }
  if(d.z>1e-3){ float t=(1.21-P.z)/d.z; if(t>.25){ vec3 h=P+d*t; open=max(open,tiOpen(h.xy,vec2(-.68,1.45),vec2(.68,1.84))); } }
  if(abs(d.x)>1e-3){ float t=(sign(d.x)*.80-P.x)/d.x; if(t>.25){ vec3 h=P+d*t; open=max(open,max(tiOpen(h.zy,vec2(-.55,1.38),vec2(.05,1.80)),tiOpen(h.zy,vec2(.16,1.38),vec2(.98,1.80)))); } }
  // seats and driver as cut-outs on the planes they occupy
  float sil=0.;
  if(abs(d.z)>1e-3){ float t=(.30-P.z)/d.z; if(t>0.){ vec2 h=(P+d*t).xy; vec2 e=vec2(abs(h.x)-.40,h.y);
      sil=max(sil,1.-smoothstep(0.,.02,min(tiBox(e-vec2(0.,1.57),vec2(.135,.085),.05),tiBox(e-vec2(0.,1.20),vec2(.25,.24),.09)))); }
    t=(.12-P.z)/d.z; if(t>0.){ vec2 h=(P+d*t).xy-vec2(-.40,0.);
      sil=max(sil,1.-smoothstep(0.,.02,min(length((h-vec2(.01,1.63))*vec2(1.12,.88))-.098,tiBox(h-vec2(0.,1.30),vec2(.235,.17),.12)))); } }
  if(abs(d.x)>1e-3){ float t=(-.40-P.x)/d.x; if(t>0.){ vec2 h=(P+d*t).zy;
      sil=max(sil,1.-smoothstep(0.,.02,min(min(length((h-vec2(.11,1.63))*vec2(.95,.86))-.10,tiBox(h-vec2(.14,1.28),vec2(.13,.22),.10)),tiBox(h-vec2(.31,1.50),vec2(.055,.17),.05)))); }
    t=(.40-P.x)/d.x; if(t>0.){ vec2 h=(P+d*t).zy; sil=max(sil,1.-smoothstep(0.,.02,tiBox(h-vec2(.31,1.46),vec2(.055,.21),.05))); } }
  vec3 w=(vec4(v,0.)*viewMatrix).xyz, sky=hazeColor(normalize(vec3(w.x,max(w.y,.02),w.z)));
  // past the glass: sky, a dark line of horizon, then field and road falling away under the eye
  vec3 hz=hazeColor(normalize(vec3(w.x,.03,w.z)));
  vec3 gnd=hz*vec3(.50,.45,.33)*(.55+.25*smoothstep(-.02,-.30,w.y));
  sky=mix(sky,gnd,smoothstep(.012,-.012,w.y));
  sky*=1.+.35*smoothstep(.10,.55,w.y);
  vec3 refl=hazeColor(vec3(0.,1.,0.))*.05*smoothstep(1.50,1.84,P.y)*(.6+.4*vnoise(P.xz*6.+P.y*3.));   // the sky mirrored in the top of the pane
  // the shut part of the cab is not black: the light that comes in through the openings dimly shows headliner, pillars and seat backs
  float room=(1.-open)*(.010+.008*smoothstep(1.4,1.9,P.y))*(1.-.6*sil);
  return sky*vec3(.90,1.,.94)*(dash*(1.-.93*sil)*.46*open+room)+refl*open;                          // two sheets of tinted, dusty glass
}`;
const GLASS_EM = /* glsl */`totalEmissiveRadiance+=tiCabView()*(1.-gMud)*(1.-gDust);`;

/** Build the material palette, each patched with the dirt shader. */
export function makeMaterials(ctx, du, tex = {}) {
  const { U } = ctx; const M = {};
  const make = (name, mt, h, extraU = {}) => { const m = patchStandard(mt, U, h, { ...du, ...extraU }, 'truck-' + name); m.name = name; if (mt.isMeshPhysicalMaterial && mt.clearcoat > 0) dirtClearcoat(m); M[name] = m; return m; };
  const plateU = { uPlate: { value: tex.plate || blankTexture() } };

  make('paint', new THREE.MeshPhysicalMaterial({ color: new THREE.Color(0.66, 0.645, 0.60), metalness: 0, roughness: 0.46, clearcoat: 0.55, clearcoatRoughness: 0.22, envMapIntensity: 1.2 }),
    dirtHooks({ fragPars: PAINT_PARS, pre: PAINT_PRE, mid: PAINT_MID, rough: 'roughnessFactor=mix(roughnessFactor,.8,gWear*(1.-gMud));' }));
  const trim = (name, local) => make(name, new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 1 }),
    dirtHooks({ local, fragPars: TRIM_GLSL + (local ? '' : TRIM_MIRROR), pre: TRIM_PRE, mid: TRIM_MID, emissive: local ? '' : TRIM_EM, roughPre: 'roughnessFactor=tiR;', metalPre: 'metalnessFactor=tiM;',
      // specular anti-aliasing: a rim or bevel thinner than a pixel turns its normal through a wide arc inside one pixel, so a sharp highlight flickers
      // from frame to frame; widening the lobe by the pixel's normal variance (and its bump) keeps that sparkle from ever reaching a single pixel
      rough: '{ vec3 dx=dFdx(normalize(vON)), dy=dFdy(normalize(vON)); float var=.5*(dot(dx,dx)+dot(dy,dy))+.5*(dot(dFdx(vec2(gH)),vec2(1.))*0.), a2=pow(roughnessFactor,4.); roughnessFactor=pow(min(a2+min(var,.35),1.),.25); }' }), plateU);
  trim('trim', false); trim('trimLocal', true);
  make('glass', new THREE.MeshPhysicalMaterial({ color: new THREE.Color(0.008, 0.011, 0.013), metalness: 0, roughness: 0.04, envMapIntensity: 1.2, ior: 1.5 }), dirtHooks({ fragPars: GLASS_PARS, mid: GLASS_MID, emissive: GLASS_EM }));
  make('lamp', new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0, roughness: 0.14, emissive: 0xffffff, emissiveIntensity: 1 }),
    dirtHooks({ fragPars: LAMP_PARS, pre: LAMP_PRE, emissive: LAMP_EM }), { uLamp: { value: tex.lamp || new Float32Array(9) } });
  return M;
}

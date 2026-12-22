// Roadside infrastructure: wooden utility poles with catenary lines, barbed-wire fences, signs, mailboxes, culverts.
// Everything is placed by hashing road-lattice positions inside a window round the camera and drawn instanced; wind
// bending, line whip and falling are done in vertex shaders from windAt(). "Already destroyed" is stateless (storm.hit),
// live failures are remembered in small maps so a rebuild of the window never un-breaks anything.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { patchStandard, GLSL_COMMON, withCommon } from '../shaders/common.js';
import { BAKED_DECODE, bakedParams } from '../render/bake.js';
import { bakedSets, makeSignAtlas, makeTumbleweedTexture, makeMailboxTexture } from './roadsideTextures.js';
import { ROAD } from '../core/config.js';
import { TRACK, FARMS, terrainHeight } from './layout.js';

// ------------------------------------------------------------------ tunables
const L = ROAD.L, EW0 = ROAD.EW0, NS0 = ROAD.NS0;
const POLE_SPACING = 55, POLE_WIN = 760, POLE_REBUILD = 40;
const FENCE_WIN = 300, FENCE_REBUILD = 24, POST_SP = 4.5;
const BARB_NEAR = 16;                  // barbs exist only inside this range (LOD0)
const POLE_THR = [58, 80];             // m/s at 9 m: lines snap (staggered by hash)
const ARC_BURST = [4, 8], ARC_SPAN = 6; // arcs per powered-road crossing and the time they are spread over
const MAX_POLES = 200, MAX_WIRES = MAX_POLES * 4 + 40, MAX_POSTS = 1500, MAX_STRANDS = 7000;
const H0 = 11;                         // reference pole height the geometry is modelled at

const hash = (a, b = 0, c = 0) => {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245); h ^= h >>> 16; h = Math.imul(h, 2246822519); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
};
const AXIS_NS = 0, AXIS_EW = 1;
const roadCoord = (axis, k) => (axis === AXIS_NS ? NS0 + k * L : EW0 + k * L);

// ------------------------------------------------------------------ geometry builder
// All hardware is merged by hand so one draw call carries many parts. Attributes: position, normal, uv, color,
// aMat (roughness, metalness) and aPart (id used by shaders to hide or move groups of vertices).
class GB {
  constructor() { this.parts = []; }
  add(geo, m4, color, mat = [0.7, 0], part = 0, uvs = [1, 1]) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.applyMatrix4(m4);
    const n = g.attributes.position.count, c = new Float32Array(n * 3), am = new Float32Array(n * 2), ap = new Float32Array(n).fill(part);
    for (let i = 0; i < n; i++) { c[i * 3] = color[0]; c[i * 3 + 1] = color[1]; c[i * 3 + 2] = color[2]; am[i * 2] = mat[0]; am[i * 2 + 1] = mat[1]; }
    const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * uvs[0], uv.getY(i) * uvs[1]);
    g.setAttribute('color', new THREE.BufferAttribute(c, 3)); g.setAttribute('aMat', new THREE.BufferAttribute(am, 2)); g.setAttribute('aPart', new THREE.BufferAttribute(ap, 1));
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color', 'aMat', 'aPart'].includes(k)) g.deleteAttribute(k);
    this.parts.push(g); return this;
  }
  build() { return mergeGeometries(this.parts, false); }
}
const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), P = new THREE.Vector3(), S = new THREE.Vector3(1, 1, 1);
const mat4 = (x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => M.compose(P.set(x, y, z), Q.setFromEuler(E.set(rx, ry, rz)), S.set(sx, sy, sz)).clone();

/** Tapered, slightly bowed, checked pole shaft: u round (0..1), v along (metres / 1.8). Part 2. */
const poleRad = (y) => 0.172 - 0.062 * (y / H0) + 0.02 * Math.exp(-y / 0.6);       // butt swell
const poleBow = (y) => 0.05 * Math.sin((Math.PI * y) / H0) + 0.02 * Math.sin(y * 1.7); // where the shaft's axis really is at height y
function poleShaft(gb) {
  const rings = 30, sides = 16, pos = [], nor = [], uv = [], idx = [];
  const rad = poleRad;
  for (let i = 0; i <= rings; i++) {
    const y = H0 * (i / rings), r0 = rad(y), bow = poleBow(y);
    for (let j = 0; j <= sides; j++) {
      const a = (j / sides) * Math.PI * 2, jit = 1 + 0.045 * (hash(i, j % sides, 5) - 0.5) * 2 + 0.03 * Math.sin(a * 2 + y);
      const r = r0 * jit; pos.push(Math.cos(a) * r + bow, y, Math.sin(a) * r);
      const sl = (rad(y + 0.1) - rad(y - 0.1)) / 0.2, n = new THREE.Vector3(Math.cos(a), -sl, Math.sin(a)).normalize(); nor.push(n.x, n.y, n.z);
      uv.push(j / sides, y / 1.8);
    }
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < sides; j++) { const a = i * (sides + 1) + j, b = a + sides + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
  const top = pos.length / 3; pos.push(0.02, H0 + 0.015, 0); nor.push(0, 1, 0); uv.push(0.5, H0 / 1.8);
  const ro = rings * (sides + 1); for (let j = 0; j < sides; j++) idx.push(top, ro + j + 1, ro + j);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
  gb.add(g, new THREE.Matrix4(), [1, 1, 1], [1, 0], 2);
}

function poleGeometries() {
  const wood = new GB(), hw = new GB();
  poleShaft(wood);
  const W = [1, 1, 1];
  // cross-arm with two angle braces; part 3 is the arm (kept visible at range)
  wood.add(new THREE.BoxGeometry(2.44, 0.115, 0.095), mat4(0.05, H0 - 0.62, 0), W, [1, 0], 3, [3.2, 0.3]);
  for (const s of [-1, 1]) wood.add(new THREE.BoxGeometry(1.16, 0.06, 0.04), mat4(0.05 + s * 0.46, H0 - 0.97, 0.06, 0, 0, s * 0.56), W, [1, 0], 4, [2, 0.3]);
  // glass pin insulators (brown) on arm and crown, telephone bracket + insulator
  const ins = new THREE.LatheGeometry([[0.012, 0], [0.05, 0.0], [0.05, 0.022], [0.034, 0.03], [0.058, 0.05], [0.036, 0.062], [0.05, 0.085], [0.028, 0.1], [0.04, 0.125], [0.02, 0.15], [0.016, 0.2]].map(([x, y]) => new THREE.Vector2(x, y)), 10);
  const glass = [0.085, 0.05, 0.034];
  for (const x of [-0.95, 0.95]) { hw.add(ins, mat4(x + 0.05, H0 - 0.56, 0), glass, [0.3, 0], 0); hw.add(new THREE.CylinderGeometry(0.008, 0.008, 0.08, 5), mat4(x + 0.05, H0 - 0.6, 0), [0.35, 0.35, 0.36], [0.5, 0.9], 0); }
  hw.add(ins, mat4(0.0, H0 - 0.02, 0, 0, 0, 0, 1.15, 1.25, 1.15), glass, [0.3, 0], 0);
  // the telephone bracket is a strap bolted through the pole: it starts inside the shaft (the shaft is bowed, so measure where its axis is
  // at that height), runs out past the surface and carries the insulator on its end; a bearing plate sits under the bolt head
  { const yb = H0 - 2.75, cx = poleBow(yb), r = poleRad(yb), x0 = cx - r - 0.5, x1 = cx + 0.03;
    hw.add(new THREE.BoxGeometry(x1 - x0, 0.04, 0.05), mat4((x0 + x1) / 2, yb, 0.0), [0.30, 0.31, 0.32], [0.45, 0.8], 0);
    hw.add(new THREE.BoxGeometry(0.014, 0.1, 0.075), mat4(cx - r * 0.96, yb, 0), [0.26, 0.27, 0.28], [0.5, 0.8], 0);
    hw.add(ins, mat4(x0 + 0.045, yb + 0.02, 0, 0, 0, 0, 0.9, 0.9, 0.9), glass, [0.3, 0], 0); }
  for (const y of [H0 - 0.62, H0 - 2.75]) hw.add(new THREE.CylinderGeometry(0.011, 0.011, 0.26, 6), mat4(poleBow(y), y, 0, Math.PI / 2, 0, 0), [0.3, 0.3, 0.31], [0.5, 0.9], 0); // through-bolts
  // transformer can on a bracket, lid, two porcelain bushings (part 1: hidden on poles without one)
  const can = [0.27, 0.285, 0.275];
  hw.add(new THREE.CylinderGeometry(0.265, 0.27, 0.86, 18), mat4(0.56, H0 - 1.72, 0), can, [0.5, 0.45], 1);
  hw.add(new THREE.CylinderGeometry(0.2, 0.265, 0.1, 18), mat4(0.56, H0 - 1.24, 0), [0.25, 0.265, 0.26], [0.5, 0.45], 1);
  hw.add(new THREE.CylinderGeometry(0.265, 0.265, 0.03, 18), mat4(0.56, H0 - 2.15, 0), [0.17, 0.17, 0.17], [0.55, 0.6], 1);
  for (const z of [-0.09, 0.09]) hw.add(ins, mat4(0.56, H0 - 1.2, z, 0, 0, 0, 0.8, 0.8, 0.8), [0.23, 0.17, 0.12], [0.2, 0], 1);
  hw.add(new THREE.BoxGeometry(0.46, 0.05, 0.1), mat4(0.3, H0 - 1.72, 0), [0.3, 0.3, 0.3], [0.5, 0.8], 1);
  // ground wire stapled down the pole (bare copper gone dull brown), pole tag, step bolts
  for (let i = 0; i < 9; i++) { const y0 = 1.0 + i * 1.12, r = 0.172 - 0.062 * (y0 / H0); hw.add(new THREE.BoxGeometry(0.01, 1.14, 0.01), mat4(r + 0.007, y0 + 0.56, 0.0), [0.1, 0.08, 0.06], [0.75, 0.2], 0); }
  hw.add(new THREE.BoxGeometry(0.11, 0.17, 0.008), mat4(-0.15, 3.3, 0.1, 0, 0.0, 0), [0.62, 0.64, 0.62], [0.35, 0.9], 0);
  hw.add(new THREE.BoxGeometry(0.1, 0.05, 0.014), mat4(-0.105, 4.35, 0.1), [0.45, 0.45, 0.42], [0.5, 0.8], 0);
  return { wood: wood.build(), hw: hw.build() };
}

/** Split-cedar fence post: irregular 7-sided log, split face, sawn top. */
function cedarPostGeometry() {
  const gb = new GB(), rings = 8, sides = 7, pos = [], nor = [], uv = [], idx = [];
  for (let i = 0; i <= rings; i++) {
    const y = -0.35 + (1.7 + 0.35) * (i / rings), t = i / rings;
    for (let j = 0; j <= sides; j++) {
      const a = (j / sides) * Math.PI * 2, r = (0.088 - 0.022 * t) * (1 + 0.28 * (hash(i, j % sides, 9) - 0.5)) * (j % sides === 0 ? 0.8 : 1) * (i === rings ? 0.82 : 1);
      pos.push(Math.cos(a) * r * 1.15, y - (i === rings ? 0.012 * hash(j % sides, 3, 7) + 0.02 * Math.cos(a) : 0), Math.sin(a) * r * 0.9); nor.push(Math.cos(a), 0.15, Math.sin(a)); uv.push(j / sides * 0.5, y / 1.2);
    }
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < sides; j++) { const a = i * (sides + 1) + j, b = a + sides + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
  const top = pos.length / 3; pos.push(0, 1.7, 0); nor.push(0, 1, 0); uv.push(0.3, 1.1);
  const ro = rings * (sides + 1); for (let j = 0; j < sides; j++) idx.push(top, ro + j + 1, ro + j);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
  gb.add(g, new THREE.Matrix4(), [0.8, 0.8, 0.8], [1, 0], 2); return gb.build();
}

/** Steel T-post: flange, web, studs every 5 cm, anchor plate. Painted green, mostly worn to galvanised. */
function tPostGeometry() {
  const gb = new GB(), g = [0.16, 0.20, 0.17];
  gb.add(new THREE.BoxGeometry(0.036, 1.75, 0.005), mat4(0, 0.62, 0.013), g, [0.55, 0.7], 2, [1, 4]);
  gb.add(new THREE.BoxGeometry(0.005, 1.75, 0.034), mat4(0, 0.62, -0.002), g, [0.55, 0.7], 2, [1, 4]);
  for (let i = 0; i < 12; i++) gb.add(new THREE.BoxGeometry(0.02, 0.012, 0.012), mat4(0, 0.65 + i * 0.05, 0.021), g, [0.6, 0.7], 2);
  gb.add(new THREE.BoxGeometry(0.13, 0.16, 0.003), mat4(0, -0.34, 0.0), [0.3, 0.3, 0.3], [0.7, 0.7], 2);
  return gb.build();
}

/** Tubular steel farm gate 4 m wide, hinged at x=0; rails run along +x. */
function gateGeometry() {
  const gb = new GB(), c = [0.55, 0.57, 0.58], pipe = (x0, y0, x1, y1) => { const d = Math.hypot(x1 - x0, y1 - y0); gb.add(new THREE.CylinderGeometry(0.02, 0.02, d, 6), mat4((x0 + x1) / 2, (y0 + y1) / 2, 0, 0, 0, Math.atan2(x1 - x0, -(y1 - y0)) + Math.PI), c, [0.5, 0.6], 2); };
  for (const y of [0.15, 0.5, 0.85, 1.2, 1.45]) pipe(0, y, 4, y);
  for (const x of [0, 1.33, 2.66, 4]) pipe(x, 0.15, x, 1.45);
  pipe(0, 0.15, 4, 1.45); pipe(0, 1.45, 4, 0.15);
  return gb.build();
}

/** Galvanised culvert end: ribbed pipe stub, open mouth. */
function culvertGeometry() {
  const pts = []; for (let i = 0; i <= 14; i++) pts.push(new THREE.Vector2(0.34 + (i % 2 ? 0.022 : 0), -0.6 + i * 0.1));
  const gb = new GB(); gb.add(new THREE.LatheGeometry(pts, 20), mat4(0, 0, 0, Math.PI / 2), [1, 1, 1], [0.8, 0.5], 2, [3, 2]);
  return gb.build();
}

/** Rural mailbox: arched galvanised box with a door, post bracket, flag. Parts: 0 box, 5 flag. u runs along the box. */
function mailboxGeometry() {
  const gb = new GB(), prof = [];
  for (let i = 0; i <= 10; i++) { const a = Math.PI * (i / 10); prof.push([Math.cos(a) * 0.105, 0.085 + Math.sin(a) * 0.125]); }
  prof.push([-0.105, 0]); prof.push([0.105, 0]);
  const pos = [], nor = [], uv = [], idx = [], len = 0.52, N = prof.length;
  for (let i = 0; i < N; i++) { const [x, y] = prof[i], [x2, y2] = prof[(i + 1) % N]; let nx = y2 - y, ny = -(x2 - x); const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
    for (const z of [-len / 2, len / 2]) { pos.push(x, y, z); nor.push(nx, ny, 0); uv.push(z > 0 ? 1 : 0, i / N); } }
  for (let i = 0; i < N; i++) { const a = i * 2, b = ((i + 1) % N) * 2; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
  gb.add(g, new THREE.Matrix4(), [1, 1, 1], [0.5, 0.5], 0);
  gb.add(new THREE.BoxGeometry(0.34, 0.03, 0.4), mat4(0, -0.02, 0), [0.4, 0.28, 0.16], [0.9, 0], 6, [0.001, 0.001]);
  gb.add(new THREE.BoxGeometry(0.012, 0.17, 0.09), mat4(0.128, 0.1, 0.06), [0.72, 0.12, 0.07], [0.45, 0.1], 5, [0.001, 0.001]);
  gb.add(new THREE.BoxGeometry(0.012, 0.045, 0.03), mat4(0.128, 0.19, 0.06), [0.72, 0.12, 0.07], [0.45, 0.1], 5, [0.001, 0.001]);
  return gb.build();
}

// ------------------------------------------------------------------ shaders
const PROP_FN = /* glsl */`
float tiPx(vec3 p){ return length(uCamPos-p)*2./(projectionMatrix[1][1]*uRes.y); }
// Width of the sun's penumbra (m) on the ground for a caster h metres up: the disc is 0.0093 rad wide and the shadow lands h/sin(el) away.
float tiBlur(float h){ return .0093*max(h,0.)/max(uSunDir.y,.05); }
vec3 tiYaw(vec3 v,float a){ float c=cos(a),s=sin(a); return vec3(c*v.x+s*v.z,v.y,-s*v.x+c*v.z); }
vec3 tiRotUp(vec3 v,vec2 dir,float th){ vec3 ax=vec3(dir.y,0.,-dir.x); float c=cos(th),s=sin(th); return v*c+cross(ax,v)*s+ax*dot(ax,v)*(1.-c); }
// Pole top bends downwind; shared by the pole and by the lines that hang from it.
vec2 poleFlex(vec3 base,float y){
  vec3 w=windAt(base+vec3(0.,9.,0.)); float ph=base.x*.31+base.z*.17;
  float g=1.+.35*sin(uTime*2.3+ph)+.2*sin(uTime*5.1+ph*2.);
  vec2 d=clamp(w.xz*.011*g,vec2(-1.6),vec2(1.6)); float f=y/11.; return d*f*f;
}`;
// Sub-pixel posts and poles keep one pixel of width and give up coverage instead, through alpha-to-coverage.
const FADE_FRAG = /* glsl */`diffuseColor.a*=clamp(vFade,0.,1.);`;

const POLE_PARS = /* glsl */`attribute vec4 iA; attribute vec4 iB; attribute vec4 iC; attribute vec2 aMat; attribute float aPart;
varying vec2 vMat; varying float vFade; varying float vPen;
${PROP_FN}
float poleTheta(){ float tau=uTime-iB.x; return tau<=0.?0.:min(1.47,tau*(.1+.9*tau)); }`;
const poleVertPos = (hw) => /* glsl */`{
  vec3 tiBase=vec3(instanceMatrix[3]); float y0=transformed.y*iA.y/11.;
  vMat=aMat; vFade=1.;
  ${hw ? 'if(y0>iB.w-.05 || iC.w>.5 || (aPart>.5 && aPart<1.5 && iC.x<.5)) transformed=vec3(0.);' : 'if(iC.w>.5) transformed=vec3(0.);'}
  ${hw ? `
  #ifdef TI_SHADOW
    if(aPart<.5||aPart>1.5) transformed=vec3(0.);   // only the transformer can is big enough to throw a shadow that survives the penumbra
    vPen=.53/(.53+tiBlur(y0));
  #endif` : `
  #ifdef TI_SHADOW
    { float b=tiBlur(y0), w=aPart<2.5?.26:.115; vPen=w/(w+b);
      if(aPart<2.5) transformed.xz*=(w+b)/w; else if(aPart<3.5) transformed.y=(transformed.y-10.38)*min((w+b)/w,4.)+10.38; else transformed=vec3(0.); }
  #else
  if(aPart>1.5 && aPart<3.5){ float k=max(1.,tiPx(tiBase+vec3(0.,y0,0.))*1.1/.26);
    if(aPart<2.5) transformed.xz*=k; else transformed.y=(transformed.y-10.38)*k+10.38; vFade=1./k; }
  #endif`}
  transformed.y*=iA.y/11.;
  ${hw ? '' : 'transformed.y=min(transformed.y,iB.w+.16*sin(transformed.x*57.+transformed.z*41.));'}
  transformed=tiYaw(transformed,iA.x);
  transformed.xz+=iA.zw*(transformed.y/11.);
  transformed.xz+=poleFlex(tiBase,transformed.y);
  float th=poleTheta(); if(th>0.){ transformed=tiRotUp(transformed,iB.yz,th); transformed.y+=sin(th)*.14; }
}`;
const poleVertNormal = 'objectNormal=tiRotUp(tiYaw(objectNormal,iA.x),iB.yz,poleTheta());';

const POST_PARS = (ref) => /* glsl */`attribute vec4 iA; attribute vec4 iB; attribute vec2 aMat;
varying vec2 vMat; varying float vFade; varying float vPen;
${PROP_FN}
float postRef(){ return ${ref}; }`;
const POST_POS = /* glsl */`{
  vec3 tiBase=vec3(instanceMatrix[3]); vMat=aMat;
  // every post has its own girth and a crook, so a fence line never reads as a row of copies
  float girth=mix(.72,1.38,iB.z), yy=max(transformed.y,0.);
  transformed.xz*=girth; transformed.x+=(sin(yy*2.3+iB.z*40.)*.045+sin(yy*5.1+iB.z*17.)*.012)*yy*step(.1,postRef());
  #ifdef TI_SHADOW
    float k=1.; vFade=1.; { float w=postRef()*girth, b=tiBlur(yy*iA.w); vPen=w/(w+b); transformed.xz*=(w+b)/w; }
  #else
    float k=max(1.,tiPx(tiBase+vec3(0.,.8,0.))*1.1/(postRef()*girth)); vFade=1./k;
  #endif
  transformed.xz*=k; transformed.y*=iA.w; transformed=tiYaw(transformed,iA.x);
  transformed.xz+=iA.yz*max(transformed.y,0.);
  if(iB.y>.5) transformed=vec3(0.);
}`;
const POST_NORMAL = 'objectNormal=tiYaw(objectNormal,iA.x);';

const FRAG_PARS = 'varying vec2 vMat; varying float vFade; varying float vPen;';
const HW_FRAG_ROUGH = 'roughnessFactor=vMat.x;', HW_FRAG_METAL = 'metalnessFactor=vMat.y;';

/** Shadow-pass twin of a displaced material. */
// A thin post far from where its shadow lands throws a wide faint penumbra, not a hard bar. A shadow map cannot blur by
// distance, so the caster itself is widened to the penumbra and thinned out stochastically (vPen = share of light blocked);
// the PCF filter turns that into a soft grey. The pattern is a 4x4 Bayer matrix on the map's own texels, and the shadow
// frustum moves in steps of four texels (main.js), so it is even at every density and does not crawl.
function depthMaterial(U, pars, pos, key) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\n#define TI_SHADOW\n${GLSL_COMMON}\n${pars}\nvarying vec3 vPenP;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvPen=1.; vPenP=position;\n${pos}`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying float vPen; varying vec3 vPenP;
`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n{ ivec2 q=ivec2(gl_FragCoord.xy)&3, h=q>>1, l=q&1; int b=((l.x^l.y)*2+l.y)*4+(h.x^h.y)*2+h.y; if((float(b)+.5)/16.>vPen) discard; }`);
  };
  m.customProgramCacheKey = () => `ti-rsdepth-${key}`;
  return m;
}

const WIRE_VERT = /* glsl */`
in vec4 iA; in vec4 iB; in vec4 iP; in vec4 iQ;
out float vCover; out vec3 vT; out vec3 vW; out float vSide; out float vAlong; out float vSeed; out float vKind; out float vPxW;
${PROP_FN}
vec3 wireAt(float t,out float fall){
  vec3 A=iA.xyz,B=iB.xyz; float seed=iP.y;
  vec2 fa=vec2(0.),fb=vec2(0.);
  if(iQ.w>.5){ fa=poleFlex(vec3(A.x,A.y-iA.w,A.z),iA.w); fb=poleFlex(vec3(B.x,B.y-iB.w,B.z),iB.w); }
  vec3 Ah=A+vec3(fa.x,0.,fa.y),Bh=B+vec3(fb.x,0.,fb.y);
  vec3 ch=Bh-Ah; float d=length(ch.xz)+1e-3; vec2 nrm=vec2(-ch.z,ch.x)/d;
  float a=d*d/(8.*max(iP.x,.01)); float xx=(t-.5)*d;
  vec3 p=mix(Ah,Bh,t); p.y+=a*(cosh(xx/a)-cosh(.5*d/a));
  vec3 w=windAt(p); float ws=length(w.xz);
  float lenF=clamp(d/55.,.04,1.6), bump=4.*t*(1.-t), s1=sin(3.14159*t);
  float blow=clamp(.0009*dot(w.xz,nrm)*ws,-6.,6.)*lenF;
  float g=min(.006*ws+.0004*ws*ws,3.5)*lenF;
  float ph=uTime*(1.5+.8*fract(seed*7.))+seed*6.283;
  p.xz+=nrm*(blow*bump+g*.55*sin(ph*1.3+1.)*s1+g*.25*sin(uTime*3.7+seed*9.+t*9.)*sin(6.283*t));
  p.y+=g*sin(ph)*s1+g*.35*sin(uTime*3.1+seed*4.+t*6.283)*sin(6.283*t);
  fall=0.;
  float tauA=uTime-iP.z,tauB=uTime-iP.w;
  if(tauA>=0.||tauB>=0.){
    float anchA=tauA<0.?1.:0.,anchB=tauB<0.?1.:0.;
    float fA=smoothstep(0.,1.,tauA*1.5-t)*(1.-anchB*t*t*t);
    float fB=smoothstep(0.,1.,tauB*1.5-(1.-t))*(1.-anchA*(1.-t)*(1.-t)*(1.-t));
    fall=max(fA,fB);
    float amp=min(3.5,d*.07), wa=tauA>0.?sin(t*14.-tauA*20.+seed*5.)*exp(-tauA*1.3)*(1.-t)*(1.-t):0.;
    float wb=tauB>0.?sin((1.-t)*14.-tauB*20.+seed*3.)*exp(-tauB*1.3)*t*t:0.;
    vec3 wd=vec3(nrm.x*cos(seed*5.),sin(seed*5.),nrm.y*cos(seed*5.));
    p+=wd*(wa+wb)*amp*(1.-fall);
    vec3 lie=mix(A,B,t); lie.xz+=nrm*(sin(t*17.+seed*3.)*iQ.z+sin(t*43.+seed)*iQ.z*.4); lie.y=terrainHeight(lie.xz)+.04;
    p=mix(p,lie,fall);
  }
  return p;
}
void main(){
  float t=position.x,side=position.y,fall,f2;
  vec3 p=wireAt(t,fall);
  float t2=t<.97?t+.03:t-.03; vec3 p2=wireAt(t2,f2);
  vec3 T=normalize((t<.97?p2-p:p-p2)+vec3(1e-5));
  vec3 V=uCamPos-p; float dist=length(V)+1e-3; V/=dist;
  vec3 Sd=cross(T,V); float sl=length(Sd); Sd=sl>1e-3?Sd/sl:vec3(0.,1.,0.);
  float px=dist*2./(projectionMatrix[1][1]*uRes.y);
  #ifdef BARB
    if(dist>${BARB_NEAR + 4}.||iQ.y>2.5){ gl_Position=vec4(2.,2.,2.,1.); return; }
    float wd=.05; vCover=1.-smoothstep(${BARB_NEAR - 6}.,${BARB_NEAR + 2}.,dist); vPxW=min(t,1.-t)*length(iB.xz-iA.xz);   // metres to the nearer post
  #else
    // analytic antialiasing: the ribbon is the wire plus a pixel of margin; the fragment shader turns distance from the
    // centre line into exact coverage, so a wire thinner than a pixel simply gets fainter instead of breaking into dashes
    float we=max(iQ.x,px), wd=we+2.*px; vPxW=wd/px; vCover=iQ.x/we;
    vCover*=1.-smoothstep(iQ.w>.5?620.:230.,iQ.w>.5?${POLE_WIN}.:${FENCE_WIN}.,dist);
    // close up a barbed strand is drawn in full by the barb pass instead
    if(iQ.y>1.5&&iQ.y<2.5) vCover*=smoothstep(${BARB_NEAR - 6}.,${BARB_NEAR + 2}.,dist);
  #endif
  // lines beyond the vortex are lost in its dust wall; the fx pass has no volumetric depth to do this for us
  { vec2 c=uTor.xy-uCamPos.xz, r=p.xz-uCamPos.xz; float tt=clamp(dot(c,r)/max(dot(r,r),1.),0.,1.); float cl=length(c-r*tt);
    vCover*=mix(1.,smoothstep(uTor.z*.95,uTor.z*1.9,cl),step(tt,.98)*uTor.w); }
  vW=p+Sd*side*wd*.5; vT=T; vSide=side; vSeed=iP.y; vKind=iQ.y; vAlong=t*length(iB.xz-iA.xz);
  gl_Position=projectionMatrix*viewMatrix*vec4(vW,1.);
}`;
const WIRE_FRAG = /* glsl */`
layout(location=0) out highp vec4 tiOut;
in float vCover; in vec3 vT; in vec3 vW; in float vSide; in float vAlong; in float vSeed; in float vKind; in float vPxW;
void main(){
  float a=vCover;
  #ifdef BARB
    // Close-up barbed wire, drawn in the plane of a 50 mm ribbon: x metres along the strand, y across it.
    float x=vAlong+vSeed*3.1, y=vSide*.025, pxw=max(fwidth(y),1e-5), hp=pxw*.5;
    // two 2.5 mm wires twisted once in 70 mm; the one nearer the eye hides the other where they cross
    float tw=x*89.76+vSeed*40., y1=.00125*sin(tw), front=cos(tw);
    float dA=abs(y-y1), dB=abs(y+y1), yc=(dA<dB)==(abs(dA-dB)>.0008||front>0.)?y1:-y1;
    float rS=.00125, we=max(rS,hp), yn=clamp((y-yc)/we,-1.,1.);
    float cov=(1.-smoothstep(we-hp,we+hp,min(dA,dB)))*min(1.,2.4*rS/we), dark=0.;
    // four-point barbs every 100-130 mm: two short wires wrapped round the strand, each showing two cut ends. Every barb
    // is turned its own way about the strand, so an end pointing at the eye is foreshortened to nothing.
    float bsp=.115, sI=x/bsp, id=floor(sI), bx=(fract(sI)-.5-(hash12(vec2(id,vSeed*91.))-.5)*.3)*bsp, phi=hash12(vec2(id+7.,vSeed*53.))*6.2832;
    float wb=max(.0011,hp), kb=min(1.,.0011/wb);
    for(int k=0;k<4;k++){
      float th=phi+float(k)*3.1416+(k>1?1.2+.8*hash12(vec2(id,float(k))):0.);
      vec2 ba=vec2((k>1?-.004:.004)*cos(th*1.7),.0145*cos(th)), pa=vec2(bx-(k>1?.003:-.003),y);
      float hh=clamp(dot(pa,ba)/max(dot(ba,ba),1e-8),0.,1.), c=(1.-smoothstep(wb-hp,wb+hp,length(pa-ba*hh)))*kb;
      if(c>cov){ cov=c; yn=0.; dark=.25; }
    }
    // the wraps at the centre of a barb: a short fat coil; at range it is all that is left, a faint thickening of the line
    { float kw=max(.0034,hp), c=(1.-smoothstep(kw-hp,kw+hp,abs(y)))*(1.-smoothstep(.005,.005+pxw,abs(bx)))*min(1.,.0034/kw);
      if(c>cov*.98){ cov=max(cov,c); yn=clamp(y/kw,-1.,1.)*.8+.2*sin(bx*2600.); dark=.15; } }
    // a staple holds the strand to each post
    { float c=(1.-smoothstep(.0012,.0012+pxw,abs(vPxW-.012)))*(1.-smoothstep(.008,.008+pxw,abs(y)))*min(1.,.0012/max(hp,.0012));
      if(c>cov){ cov=c; yn=0.; dark=-.3; } }
    a*=cov; if(a<.02) discard;
  #else
    a*=clamp((.5*(vPxW-2.)-abs(vSide)*.5*vPxW)+.5,0.,1.);
  #endif
  vec3 L=normalize(uSunDir),V=normalize(uCamPos-vW),T=normalize(vT),H=normalize(L+V);
  float lt=dot(T,L), dl=sqrt(max(1.-lt*lt,0.)), th=dot(T,H), sp=pow(sqrt(max(1.-th*th,0.)),60.);
  vec3 sun=uSunCol*sunVis(vW);
  vec3 amb=hazeColor(normalize(vec3(V.x,.45,V.z)))*.55+.02;
  // weathered aluminium conductor, black telephone drop, galvanised fence wire going to rust in patches
  float rustN=vnoise(vec2(vAlong*1.7+vSeed*31.,vSeed*5.)), rust=smoothstep(.35,.7,rustN+.35*step(.6,fract(vSeed*3.7))-.1);
  // fence wire is dull: zinc weathered to grey, rust to brown-grey, never orange
  vec3 alb=vKind<.5?vec3(.15,.152,.158):vKind<1.5?vec3(.03,.03,.033):mix(vec3(.12,.12,.118),vec3(.06,.05,.044),rust)*(.8+.4*vnoise(vec2(vAlong*23.+vSeed*7.,vSeed)));
  float gl=vKind<.5?.02:vKind<1.5?.01:.05*(1.-rust);
  // a wire is a cylinder: how much of the half facing the eye is sunlit depends on whether the eye is on the sun's side
  vec3 Lp=L-T*lt, Vp=V-T*dot(T,V); float lit=.5+.5*dot(Lp,Vp)/max(length(Lp)*length(Vp),1e-4);
  #ifdef BARB
    // shaded as the little cylinders they are: darker beneath, a thin highlight along the sun side
    vec3 Sd=normalize(cross(T,V)+1e-6), nB=normalize(Sd*yn+V*sqrt(max(1.-yn*yn,0.)));
    alb*=1.-dark;
    vec3 col=alb*(sun*max(dot(nB,L),0.)*.17+amb*(.3+.35*nB.y))+sun*pow(max(dot(nB,H),0.),48.)*gl*1.6+alb*uFlashAmb*.04;
  #else
    vec3 col=alb*(sun*dl*lit*.17+amb*.4)+sun*sp*gl*lit+alb*uFlashAmb*.04;
  #endif
  float dist=distance(uCamPos,vW), hz=hazeAmount(dist*(1.+5.*uRain));
  col=mix(col,hazeColor(-V),hz);
  tiOut=vec4(col,a);
}`;

function wireGeometry(segs) {
  const pos = new Float32Array((segs + 1) * 2 * 3), idx = [];
  for (let i = 0; i <= segs; i++) { const t = i / segs; pos.set([t, -1, 0, t, 1, 0], i * 6); if (i < segs) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } }
  const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(idx); return g;
}

// ------------------------------------------------------------------ module
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4(), _e = new THREE.Euler(), _s = new THREE.Vector3();
const compose = (x, y, z, ry, sx, sy, sz, rx = 0, rz = 0) => _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz, 'YXZ')), _s.set(sx, sy, sz));

export async function create(ctx) {
  const U = ctx.U, renderer = ctx.renderer, scene = ctx.scene, storm = ctx.storm;
  const tex = bakedSets(renderer, ctx.quality.aniso);
  const signAtlas = makeSignAtlas(), mailTex = makeMailboxTexture();
  const tumbleTex = makeTumbleweedTexture();
  const own = { uHeadPos: { value: new THREE.Vector3() }, uHeadDir: { value: new THREE.Vector3(0, 0, -1) }, uSign: { value: signAtlas.tex }, uMb: { value: mailTex } };
  const mk = (geo, mat, max, depth, shadow = true) => {
    const m = new THREE.InstancedMesh(geo, mat, max); m.frustumCulled = false; m.count = 0; m.castShadow = shadow; m.receiveShadow = true;
    if (depth) m.customDepthMaterial = depth; scene.add(m); return m;
  };
  const iattr = (geo, name, n, max) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(max * n), n); a.setUsage(THREE.DynamicDrawUsage); geo.setAttribute(name, a); return a; };
  const retro = /* glsl */`{ vec3 Nw=normalize((vec4(normal,0.)*viewMatrix).xyz); vec3 tp=uHeadPos-vTiWorld; float d=length(tp)+1e-3; vec3 Ld=tp/d;
    float beam=smoothstep(.80,.97,dot(-Ld,uHeadDir)), f=max(dot(Nw,Ld),0.); totalEmissiveRadiance+=diffuseColor.rgb*beam*f*f*7./(1.+d*d*.002); }`;

  // ---- poles
  const pg = poleGeometries();
  const poleA = iattr(pg.wood, 'iA', 4, MAX_POLES), poleB = iattr(pg.wood, 'iB', 4, MAX_POLES), poleC = iattr(pg.wood, 'iC', 4, MAX_POLES);
  pg.hw.setAttribute('iA', poleA); pg.hw.setAttribute('iB', poleB); pg.hw.setAttribute('iC', poleC);
  const woodMat = patchStandard(new THREE.MeshStandardMaterial({ ...bakedParams(tex.timber), vertexColors: true, alphaToCoverage: true }), U,
    { vertPars: POLE_PARS, vertNormal: poleVertNormal, vertPos: poleVertPos(false), fragPars: FRAG_PARS, fragColor: BAKED_DECODE + FADE_FRAG }, own, 'pole-wood');
  const hwMat = patchStandard(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1 }), U,
    { vertPars: POLE_PARS, vertNormal: poleVertNormal, vertPos: poleVertPos(true), fragPars: FRAG_PARS, fragRough: HW_FRAG_ROUGH, fragMetal: HW_FRAG_METAL }, own, 'pole-hw');
  const poleWood = mk(pg.wood, woodMat, MAX_POLES, depthMaterial(U, POLE_PARS, poleVertPos(false), 'pole'));
  const poleHw = mk(pg.hw, hwMat, MAX_POLES, depthMaterial(U, POLE_PARS, poleVertPos(true), 'polehw'));
  poleHw.instanceMatrix = poleWood.instanceMatrix;
  poleWood.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  // ---- wires (power spans and fence strands share one shader)
  const mkWires = (max, segs, barb) => {
    const g = wireGeometry(segs); g.instanceCount = 0;
    const at = { iA: iattr(g, 'iA', 4, max), iB: iattr(g, 'iB', 4, max), iP: iattr(g, 'iP', 4, max), iQ: iattr(g, 'iQ', 4, max) };
    // Wires live in the blended pass: a 13 mm conductor at 200 m covers a twentieth of a pixel, which four MSAA samples cannot express.
    const mat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, uniforms: withCommon(U), transparent: true, depthWrite: false, side: THREE.DoubleSide,
      defines: barb ? { BARB: 1 } : {}, vertexShader: `${GLSL_COMMON}\n${WIRE_VERT}`, fragmentShader: `precision highp float;\n${GLSL_COMMON}\n${WIRE_FRAG}` });
    const mesh = new THREE.Mesh(g, mat); mesh.frustumCulled = false; mesh.renderOrder = -50; ctx.fxScene.add(mesh); return { g, at, mesh };
  };
  const powerW = mkWires(MAX_WIRES, 20, false);
  const strandW = mkWires(MAX_STRANDS, 3, false), barbW = mkWires(MAX_STRANDS, 3, true);
  for (const k of Object.keys(strandW.at)) barbW.g.setAttribute(k, strandW.at[k]);
  barbW.g.instanceCount = 0;

  // ---- fence posts, rails, gates
  const cedarG = cedarPostGeometry(), tG = tPostGeometry();
  const postMesh = (geo, texSet, ref, key, max) => {
    const A = iattr(geo, 'iA', 4, max), B = iattr(geo, 'iB', 4, max);
    const mat = patchStandard(new THREE.MeshStandardMaterial({ ...bakedParams(texSet), vertexColors: true, alphaToCoverage: true }), U,
      { vertPars: POST_PARS(ref), vertNormal: POST_NORMAL, vertPos: POST_POS, fragPars: FRAG_PARS, fragColor: BAKED_DECODE + FADE_FRAG }, own, key);
    const mesh = mk(geo, mat, max, depthMaterial(U, POST_PARS(ref), POST_POS, key), +ref > 0.1); return { mesh, A, B };
  };
  const cedar = postMesh(cedarG, tex.cedar, '.17', 'post-cedar', MAX_POSTS);
  const tpost = postMesh(tG, tex.galv, '.045', 'post-t', MAX_POSTS);
  const miscCedar = postMesh(cedarG.clone(), tex.cedar, '.17', 'post-cedar2', 160), miscT = postMesh(tG.clone(), tex.galv, '.045', 'post-t2', 160);
  const railMesh = mk(new THREE.BoxGeometry(1, 1, 1), patchStandard(new THREE.MeshStandardMaterial({ ...bakedParams(tex.cedar) }), U, { fragColor: BAKED_DECODE }, own, 'rail'), 120);
  const gateG = gateGeometry(); const gateA = iattr(gateG, 'iA', 4, 64);
  const gateMat = patchStandard(new THREE.MeshStandardMaterial({ ...bakedParams(tex.galv), vertexColors: true }), U, {
    vertPars: 'attribute vec4 iA;', vertPos: 'transformed.x*=iA.y; { float c=cos(iA.x),s=sin(iA.x); transformed.xz=vec2(c*transformed.x+s*transformed.z,-s*transformed.x+c*transformed.z); }',
    fragColor: BAKED_DECODE }, own, 'gate');
  const gateMesh = mk(gateG, gateMat, 64);
  const culvertMesh = mk(culvertGeometry(), patchStandard(new THREE.MeshStandardMaterial({ ...bakedParams(tex.galv), vertexColors: true, side: THREE.DoubleSide }), U, { fragColor: BAKED_DECODE }, own, 'culvert'), 48);

  // ---- signs and mailboxes
  const panelG = new THREE.PlaneGeometry(1, 1); const panelUV = iattr(panelG, 'iUV', 4, 96), panelS = iattr(panelG, 'iS', 2, 96);
  const panelMat = patchStandard(new THREE.MeshStandardMaterial({ roughness: 0.42, metalness: 0.15, side: THREE.DoubleSide, alphaToCoverage: true, alphaTest: 0.5 }), U, {
    vertPars: 'attribute vec4 iUV; attribute vec2 iS; varying vec2 vSu;',
    vertPos: `vSu=mix(iUV.xy,iUV.zw,uv); { vec3 b=vec3(instanceMatrix[3]); vec3 w=windAt(b+vec3(0.,1.5,0.)); float ws=length(w.xz); float amp=min(.07,ws*ws*.00005+.0008*ws);
      transformed.z+=amp*sin(uTime*(17.+iS.x*9.)+transformed.y*6.+iS.x*31.)*(.5+transformed.y); transformed.x+=amp*.4*sin(uTime*23.+iS.x*17.)*transformed.y; if(iS.y>.5) transformed=vec3(0.); }`,
    fragPars: 'uniform sampler2D uSign; varying vec2 vSu; uniform vec3 uHeadPos,uHeadDir;',
    fragColor: 'vec4 tiS=texture2D(uSign,vSu); diffuseColor=tiS; if(!gl_FrontFacing){ diffuseColor.rgb=vec3(.40,.41,.42)*(.8+.4*hash12(floor(vSu*300.))); }',
    fragEmissive: retro }, own, 'sign');
  const panelMesh = mk(panelG, panelMat, 96);
  const mailG = mailboxGeometry(); const mailS = iattr(mailG, 'iS', 2, 40);
  const mailMat = patchStandard(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1 }), U, {
    vertPars: 'attribute vec2 iS; attribute vec2 aMat; attribute float aPart; varying vec2 vMat; varying float vPart; varying vec2 vMu;',
    vertPos: `vMat=aMat; vPart=aPart; vMu=vec2(uv.x,(uv.y+iS.y)/4.); if(aPart>4.5&&aPart<5.5){ vec3 q=transformed-vec3(.128,.015,.06); float a=-iS.x*1.45; float c=cos(a),s=sin(a); transformed=vec3(.128,.015,.06)+vec3(q.x,q.y*c-q.z*s,q.y*s+q.z*c); }`,
    fragPars: 'uniform sampler2D uMb; varying vec2 vMat; varying float vPart; varying vec2 vMu; uniform vec3 uHeadPos,uHeadDir;',
    fragColor: 'if(vPart<.5) diffuseColor.rgb=texture2D(uMb,vMu).rgb;', fragRough: 'roughnessFactor=vPart<.5?.5:vMat.x;', fragMetal: 'metalnessFactor=vPart<.5?.55:vMat.y;', fragEmissive: retro }, own, 'mailbox');
  const mailMesh = mk(mailG, mailMat, 40);

  // ---- caught tumbleweeds and plastic bags
  const twMat = patchStandard(new THREE.MeshStandardMaterial({ map: tumbleTex, roughness: 1, alphaToCoverage: true, alphaTest: 0.38, side: THREE.DoubleSide }), U, {}, own, 'tumble');
  const twMesh = mk(new THREE.IcosahedronGeometry(0.5, 2), twMat, 40);
  const bagG = new THREE.PlaneGeometry(1, 0.8, 5, 4); const bagS = iattr(bagG, 'iS', 2, 40);
  const bagMat = patchStandard(new THREE.MeshStandardMaterial({ color: 0xc4c0b6, roughness: 0.55, side: THREE.DoubleSide, alphaToCoverage: true, alphaTest: 0.5 }), U, {
    vertPars: 'attribute vec2 iS; varying vec2 vBg;',
    vertPos: `vBg=uv; { vec3 b=vec3(instanceMatrix[3]); float ws=length(windAt(b).xz); float a=.03+ws*.004; transformed.z+=a*sin(uTime*(11.+iS.x*5.)+transformed.x*8.+iS.x*20.)*(.4+uv.x); transformed.y+=a*.4*sin(uTime*13.+iS.x*7.+transformed.x*5.); }`,
    fragPars: 'varying vec2 vBg;', fragEmissive: 'totalEmissiveRadiance+=diffuseColor.rgb*uSunCol*.12*sunVis(vTiWorld);', fragColor: 'diffuseColor.rgb*=.7+.5*vnoise(vBg*vec2(9.,7.)); diffuseColor.a=smoothstep(.12,.3,vnoise(vBg*6.+3.))+.1*step(.9,vBg.x);' }, own, 'bag');
  const bagMesh = mk(bagG, bagMat, 40, null, false);

  // ================================================================== state
  const poles = Array.from({ length: MAX_POLES }, () => ({ key: '', x: 0, y: 0, z: 0, axis: 0, k: 0, thr: 60, xf: 0, lineT: 1e9, poleT: 1e9, crack: Infinity, hidden: 0, tx: 0, tz: 0, cut: 1e4, prev: -1, next: -1, H: 11, lx: 0, lz: 0, yaw: 0 }));
  let nPoles = 0, nSpans = 0;
  const spanA = new Int16Array(MAX_POLES), spanB = new Int16Array(MAX_POLES);
  const poleMem = new Map(), roadBurst = new Map(), signMem = new Set(), postMem = new Set();
  const queue = [];
  const posts = Array.from({ length: MAX_POSTS * 2 }, () => ({ key: '', x: 0, y: 0, z: 0, thr: 50, hidden: 0, type: 0, idx: 0, prev: -1, strand: -1, nStr: 0, col: -1, lx: 0, lz: 0, h: 1, fail: 1e9, slot: -1 }));
  let nPosts = 0, nCedar = 0, nT = 0, nStrands = 0;
  const signs = [];
  let lastPole = [1e9, 1e9], lastFence = [1e9, 1e9], lastSign = [1e9, 1e9];
  let now = 0, postCursor = 0, signClock = 0, arcClock = 0, colClock = 0, spawnBudget = 0;

  const powered = (axis, k) => axis === AXIS_NS ? (k === 0 || (roadCoord(0, k) > TRACK.x0 - 300 && roadCoord(0, k) < TRACK.x1 + 800) || hash(k, 1, 77) < 0.5) : (k === 0 || hash(k, 2, 78) < 0.45);
  const fenced = (axis, k, m, side) => k === 0 || hash(k * 3 + axis, m * 2 + (side > 0 ? 1 : 0), 31) < 0.88;

  /** Farm driveway road: {axis,k,side,along} where side is the farm's side of the road centreline. */
  const farmRoads = FARMS.map((f) => {
    if (f.drive <= 2) { const k = f.drive === 1 ? Math.floor((f.x - NS0) / L) : Math.ceil((f.x - NS0) / L); return { axis: AXIS_NS, k, side: f.drive === 1 ? 1 : -1, along: f.z, f }; }
    const k = f.drive === 3 ? Math.floor((f.z - EW0) / L) : Math.ceil((f.z - EW0) / L); return { axis: AXIS_EW, k, side: f.drive === 3 ? 1 : -1, along: f.x, f };
  });
  /** Field entrance on a fence line: along-coordinate or NaN. */
  const entrance = (axis, k, m, side, s0, s1) => { const h = hash(k * 5 + axis, m * 2 + (side > 0 ? 1 : 0), 99); return h < 0.45 ? s0 + 70 + hash(k, m, side + 4) * (s1 - s0 - 140) : NaN; };

  // ================================================================== poles + lines
  const DELAY = [0, 0.09, 0.2, 0.38];
  const wireSpec = [[-0.90, -0.42, 0, 0], [1.00, -0.42, 0, 0], [0.02, 0.2, 0, 0], [-0.58, -2.55, 1, 1]]; // lateral, height from top, -, kind
  function setSpanFail(span, endIsB, t) {
    for (let w = 0; w < 4; w++) { const i = span * 4 + w; powerW.at.iP.array[i * 4 + (endIsB ? 3 : 2)] = t < 1e8 && t > -1e8 ? t + DELAY[w] : t; }
    powerW.at.iP.needsUpdate = true;
  }
  function writePole(i) {
    const p = poles[i]; _m.makeTranslation(p.x, p.y, p.z); poleWood.setMatrixAt(i, _m);
    poleA.array.set([p.yaw, p.H, p.lx, p.lz], i * 4); poleB.array.set([p.poleT, p.tx, p.tz, p.cut], i * 4); poleC.array.set([p.xf, 0, hash(i, 1, 2), p.hidden], i * 4);
  }
  function rebuildPoles(cx, cz) {
    nPoles = 0; nSpans = 0; lastPole = [cx, cz];
    const W = POLE_WIN;
    for (let axis = 0; axis < 2; axis++) {
      const c = axis === AXIS_NS ? cx : cz, o = axis === AXIS_NS ? cz : cx, base = axis === AXIS_NS ? NS0 : EW0, obase = axis === AXIS_NS ? EW0 : NS0;
      for (let k = Math.ceil((c - W - base) / L); k <= Math.floor((c + W - base) / L); k++) {
        if (!powered(axis, k)) continue;
        const rd = base + k * L, n = Math.round((L - 28) / POLE_SPACING), sp = (L - 28) / n; let prev = -1;
        for (let m = Math.floor((o - W - obase) / L); m <= Math.floor((o + W - obase) / L); m++) {
          for (let j = 0; j <= n; j++) {
            const s = obase + m * L + 14 + j * sp + (hash(k * 9 + axis, m, j) - 0.5) * 3;
            if (Math.abs(s - o) > W) { prev = -1; continue; }
            if (nPoles >= MAX_POLES) break;
            const p = poles[nPoles], key = `${axis}.${k}.${m}.${j}`, id = nPoles++, jit = (hash(k, m, j * 3 + axis) - 0.5) * 0.5, hs = m * 31 + j;
            p.key = key; p.axis = axis; p.k = k;
            p.x = axis === AXIS_NS ? rd + ROAD.pole + jit : s; p.z = axis === AXIS_NS ? s : rd - ROAD.pole + jit; p.y = terrainHeight(p.x, p.z);
            p.H = 10.2 + 1.7 * hash(k, hs, 4); p.yaw = axis === AXIS_NS ? 0 : Math.PI / 2;
            p.lx = (hash(k, hs, 5) - 0.5) * 0.6; p.lz = (hash(k, hs, 6) - 0.5) * 0.6;
            p.thr = POLE_THR[0] + (POLE_THR[1] - POLE_THR[0]) * hash(k, hs, 7); p.xf = hash(k, hs, 8) < 0.22 ? 1 : 0;
            p.prev = prev; p.next = -1; if (prev >= 0) poles[prev].next = id; prev = id;
            const mem = poleMem.get(key);
            p.lineT = 1e9; p.poleT = 1e9; p.crack = Infinity; p.hidden = 0; p.tx = 0; p.tz = 0; p.cut = 1e4;
            if (mem) { p.lineT = mem.lineT; p.poleT = mem.poleT; p.tx = mem.tx; p.tz = mem.tz; p.hidden = mem.hidden; p.cut = mem.cut; }
            else if (storm.hit(p.x, p.z, 1)) {
              p.lineT = -1e4;
              if (hash(k, hs, 9) < 0.55) { p.poleT = -1e4; const a = hash(k, hs, 10) * 6.283; p.tx = Math.cos(a); p.tz = Math.sin(a); } else p.cut = 0.5 + 1.9 * hash(k, hs, 11);
            }
            writePole(id);
          }
        }
      }
    }
    const iA = powerW.at.iA.array, iB = powerW.at.iB.array, iP = powerW.at.iP.array, iQ = powerW.at.iQ.array;
    for (let i = 0; i < nPoles; i++) {
      const a = poles[i], bI = a.next; if (bI < 0) continue;
      const b = poles[bI], sI = nSpans++, d = Math.hypot(b.x - a.x, b.z - a.z); spanA[sI] = i; spanB[sI] = bI;
      const cA = Math.cos(a.yaw), sA = Math.sin(a.yaw), cB = Math.cos(b.yaw), sB = Math.sin(b.yaw);
      for (let w = 0; w < 4; w++) {
        const lat = wireSpec[w][0], hOff = wireSpec[w][1], kind = wireSpec[w][3], ha = (H0 + hOff) * a.H / H0, hb = (H0 + hOff) * b.H / H0, o = (sI * 4 + w) * 4;
        iA[o] = a.x + cA * lat + a.lx * (ha / 11); iA[o + 1] = a.y + ha; iA[o + 2] = a.z - sA * lat + a.lz * (ha / 11); iA[o + 3] = ha;
        iB[o] = b.x + cB * lat + b.lx * (hb / 11); iB[o + 1] = b.y + hb; iB[o + 2] = b.z - sB * lat + b.lz * (hb / 11); iB[o + 3] = hb;
        iP[o] = Math.max(0.1, (d * d) / 3000 * (0.85 + 0.35 * hash(sI, w, 12)) * (kind ? 1.3 : 1)); iP[o + 1] = hash(a.k, sI * 4 + w, 13) * 40;
        iP[o + 2] = a.lineT < 1e8 ? a.lineT + DELAY[w] : a.lineT; iP[o + 3] = b.lineT < 1e8 ? b.lineT + DELAY[w] : b.lineT;
        iQ[o] = kind ? 0.009 : 0.0135; iQ[o + 1] = kind; iQ[o + 2] = 0.9; iQ[o + 3] = 1;
      }
    }
    for (const k of Object.keys(powerW.at)) powerW.at[k].needsUpdate = true;
    powerW.g.instanceCount = nSpans * 4; poleWood.count = poleHw.count = nPoles;
    poleWood.instanceMatrix.needsUpdate = true; poleA.needsUpdate = poleB.needsUpdate = poleC.needsUpdate = true;
  }

  const arcPos = new THREE.Vector3();
  function queueArc(t0, x, y, z, intensity, dur) { queue.push({ t: t0, x, y, z, i: intensity, d: dur, n: 0 }); }
  function snapLines(p, idx) {
    p.lineT = now; p.crack = now + 0.5 + 0.9 * hash(idx, 5, 3);
    for (let s = 0; s < nSpans; s++) { if (spanB[s] === idx) setSpanFail(s, true, now); if (spanA[s] === idx) setSpanFail(s, false, now); }
    poleMem.set(p.key, { lineT: p.lineT, poleT: p.poleT, tx: 0, tz: 0, hidden: 0, cut: 1e4 });
    const rk = `${p.axis}.${p.k}`; let rb = roadBurst.get(rk);
    if (!rb || now - rb.t0 > ARC_SPAN + 14) { rb = { t0: now, left: ARC_BURST[0] + Math.floor(hash(idx, 8, 9) * (ARC_BURST[1] - ARC_BURST[0] + 1)) }; roadBurst.set(rk, rb); }
    if (rb.left > 0 && now - rb.t0 < ARC_SPAN + 1) {
      const n = Math.min(rb.left, hash(idx, 2, 1) < 0.5 ? 2 : 1); rb.left -= n;
      for (let a = 0; a < n; a++) {
        const lat = a === 0 ? (hash(idx, 3, 1) < 0.5 ? -0.9 : 1.0) : 0, hh = (a === 1 && p.xf) ? (H0 - 1.2) : (H0 - 0.4);
        const c = Math.cos(p.yaw), s = Math.sin(p.yaw), ha = hh * p.H / H0, y = p.y + ha;
        queueArc(now + a * 0.5 + 0.05 * hash(idx, a, 4), p.x + c * lat + p.lx * (ha / 11), y, p.z - s * lat + p.lz * (ha / 11), 0.8 + 0.7 * hash(idx, a, 5), 0.35);
      }
    }
    ctx.particles?.emit('spark', arcPos.set(p.x, p.y + p.H, p.z), _w.set(0, 2, 0), { count: 18, spread: 3, size: 0.06 });
  }
  function crackPole(p, idx) {
    const sp = storm.windAt(p.x, p.y + 9, p.z, _v).length(); p.crack = Infinity;
    if (sp < 0.9 * p.thr) { poleMem.set(p.key, { lineT: p.lineT, poleT: 1e9, tx: 0, tz: 0, hidden: 0, cut: 1e4 }); return; }
    const wl = Math.hypot(_v.x, _v.z) + 1e-3; p.tx = _v.x / wl; p.tz = _v.z / wl;
    ctx.particles?.emit('splinters', arcPos.set(p.x, p.y + 0.4, p.z), _w.set(p.tx * 3, 3, p.tz * 3), { count: 16, spread: 2 });
    ctx.particles?.emit('dust', arcPos.set(p.x, p.y + 0.3, p.z), _w.set(0, 1, 0), { count: 10, spread: 2, size: 2 });
    if (ctx.debris?.spawn && (sp > 88 || (sp > 72 && hash(idx, 4, 4) < 0.4))) {
      p.hidden = 1; _p.set(p.x, p.y + p.H * 0.5, p.z); _w.set(_v.x * 0.55, 8 + 6 * hash(idx, 6, 6), _v.z * 0.55);
      ctx.debris.spawn('pole', _p, _w, { scale: p.H / 10.5 });
      queueArc(now + 0.1, p.x + p.lx * (p.H / 11), p.y + p.H, p.z + p.lz * (p.H / 11), 0.9, 0.3);
    } else p.poleT = now;
    poleMem.set(p.key, { lineT: p.lineT, poleT: p.poleT, tx: p.tx, tz: p.tz, hidden: p.hidden, cut: 1e4 });
    writePole(idx);
  }
  function updatePoles(dt) {
    const sx = storm.x, sz = storm.z; let dirty = false;
    for (let i = 0; i < nPoles; i++) {
      const p = poles[i];
      if (p.lineT > 1e8) {
        const dx = p.x - sx, dz = p.z - sz;
        if (dx * dx + dz * dz < 1.6e6 && storm.windAt(p.x, p.y + 9, p.z, _v).length() > p.thr) { snapLines(p, i); dirty = true; }
      } else if (p.crack < now) { crackPole(p, i); dirty = true; }
    }
    if (dirty) { poleB.needsUpdate = poleC.needsUpdate = true; }
    for (let q = queue.length - 1; q >= 0; q--) {
      const a = queue[q]; if (a.t > now) continue;
      arcPos.set(a.x, a.y, a.z); ctx.events.emit('arc', { pos: arcPos.clone(), intensity: a.i, duration: a.d });
      ctx.particles?.emit('spark', arcPos, _w.set(0, 1, 0), { count: 10, spread: 4, size: 0.05 });
      if (a.n < 2) { a.n++; a.t = now + 0.07 + 0.12 * Math.random(); a.i *= 0.7; } else queue.splice(q, 1);
    }
    arcClock -= dt;
    if (arcClock < 0 && nPoles && storm.dist(ctx.camera.position.x, ctx.camera.position.z) < 1200) {
      arcClock = 1.2 + Math.random() * 1.6;
      const i = Math.floor(Math.random() * nPoles), p = poles[i];
      if (p.lineT > 1e8 && storm.dist(p.x, p.z) < 600 && storm.windAt(p.x, p.y + 9, p.z, _v).length() > 34) queueArc(now, p.x + p.lx * (p.H / 11), p.y + p.H - 0.4, p.z + p.lz * (p.H / 11), 0.35, 0.2);
    }
  }

  // ================================================================== fences
  const H4 = [0.48, 0.78, 1.08, 1.36], H5 = [0.38, 0.62, 0.88, 1.12, 1.38];
  const cedarA = cedar.A.array, cedarB = cedar.B.array, tA = tpost.A.array, tB = tpost.B.array;
  const sA = strandW.at.iA.array, sB = strandW.at.iB.array, sP = strandW.at.iP.array, sQ = strandW.at.iQ.array;
  let nRail = 0, nGate = 0, nCulv = 0, nTw = 0, nBag = 0;

  function addPost(type, x, z, key, big, seed) {
    const p = posts[nPosts], idx = nPosts++;
    p.key = key; p.x = x; p.z = z; p.y = terrainHeight(x, z); p.type = type; p.prev = -1; p.strand = -1; p.nStr = 0; p.col = -1;
    p.thr = 38 + 24 * hash(seed, 3, 1); p.hidden = 0; p.fail = 1e9;
    const hs = hash(seed, 1, 2);
    let tilt = (hs - 0.5) * 0.14; if (hash(seed, 2, 2) < 0.12) tilt *= 3;
    p.lx = tilt; p.lz = (hash(seed, 4, 2) - 0.5) * 0.14; p.h = big ? 1.2 : type === 0 ? 1.03 + 0.2 * hash(seed, 5, 2) : 0.95 + 0.12 * hash(seed, 5, 2);
    const dead = postMem.has(key);
    const sw = storm.hit(x, z, 0.88) ? hash(seed, 6, 2) < 0.97 : storm.hit(x, z, 1) ? hash(seed, 6, 2) < 0.55 : false;
    if (!dead && storm.hit(x, z, 1.15)) { p.lx *= 5; p.lz *= 5; }
    if (dead || sw) { p.hidden = 1; p.fail = -1e4; p.slot = -1; return idx; }
    const yaw = hash(seed, 7, 2) * 6.283;
    if (type === 0) { p.slot = nCedar++; cedarA.set([yaw, p.lx, p.lz, p.h], p.slot * 4); cedarB.set([0, 0, hash(seed, 8, 2), 0], p.slot * 4); _m.makeTranslation(x, p.y, z); cedar.mesh.setMatrixAt(p.slot, _m); }
    else { p.slot = nT++; tA.set([yaw, p.lx, p.lz, p.h], p.slot * 4); tB.set([0, 0, hash(seed, 8, 2), 0], p.slot * 4); _m.makeTranslation(x, p.y, z); tpost.mesh.setMatrixAt(p.slot, _m); }
    return idx;
  }
  function addStrands(ia, ib, n, ks) {
    const a = posts[ia], b = posts[ib], H = n === 4 ? H4 : H5, d = Math.hypot(b.x - a.x, b.z - a.z);
    a.strand = nStrands; a.nStr = n; b.prev = ia;
    for (let s = 0; s < n && nStrands < MAX_STRANDS; s++) {
      const o = nStrands++ * 4, h = H[s] * (0.97 + 0.06 * hash(ks, s, 3));
      sA[o] = a.x + a.lx * h; sA[o + 1] = a.y + h; sA[o + 2] = a.z + a.lz * h; sA[o + 3] = 0;
      sB[o] = b.x + b.lx * h; sB[o + 1] = b.y + h; sB[o + 2] = b.z + b.lz * h; sB[o + 3] = 0;
      sP[o] = (0.02 + 0.05 * hash(ks, s, 4)) * (d / POST_SP); sP[o + 1] = hash(ks, s, 5) * 30; sP[o + 2] = a.hidden ? -1e4 : 1e9; sP[o + 3] = b.hidden ? -1e4 : 1e9;
      sQ[o] = 0.0042; sQ[o + 1] = s === n - 1 && hash(ks, 9, 9) < 0.3 ? 3 : 2; sQ[o + 2] = 0.35; sQ[o + 3] = 0;
    }
  }
  function rebuildFences(cx, cz) {
    lastFence = [cx, cz]; nPosts = nCedar = nT = nStrands = nRail = nGate = nCulv = nTw = nBag = 0; const W = FENCE_WIN;
    const ent = [];
    for (let axis = 0; axis < 2; axis++) {
      const c = axis === AXIS_NS ? cx : cz, o = axis === AXIS_NS ? cz : cx, base = axis === AXIS_NS ? NS0 : EW0, obase = axis === AXIS_NS ? EW0 : NS0;
      for (let k = Math.ceil((c - W - ROAD.fence - base) / L); k <= Math.floor((c + W + ROAD.fence - base) / L); k++) {
        const rd = base + k * L;
        for (let m = Math.floor((o - W - obase) / L); m <= Math.floor((o + W - obase) / L); m++) {
          const s0 = obase + m * L + 15.5, s1 = obase + (m + 1) * L - 15.5;
          for (const side of [-1, 1]) {
            if (!fenced(axis, k, m, side)) continue;
            const lo = Math.max(s0, o - W), hi = Math.min(s1, o + W); if (hi - lo < 6) continue;
            if (Math.abs(rd + side * ROAD.fence - c) > W) continue;
            const gaps = [], lineSeed = k * 977 + m * 31 + side * 7 + axis * 3;
            for (const fr of farmRoads) if (fr.axis === axis && fr.k === k && fr.side === side && fr.along > s0 && fr.along < s1) gaps.push({ c: fr.along, hw: 2.9, farm: 1 });
            const en = entrance(axis, k, m, side, s0, s1); if (!Number.isNaN(en)) gaps.push({ c: en, hw: 2.3, farm: 0 });
            const len = s1 - s0, n = Math.ceil(len / POST_SP), sp = len / n, nStr = hash(lineSeed, 1, 1) < 0.4 ? 5 : 4;
            ent.length = 0;
            for (let j = Math.max(0, Math.floor((lo - s0) / sp)); j <= Math.min(n, Math.ceil((hi - s0) / sp)); j++) {
              const s = s0 + j * sp + (j === 0 || j === n ? 0 : (hash(lineSeed, j, 5) - 0.5) * 1.1); let skip = false;
              for (const g of gaps) if (Math.abs(s - g.c) < g.hw - 0.3) skip = true;
              if (!skip) ent.push({ s, j, corner: j === 0 || j === n, gate: 0 });
            }
            for (const g of gaps) if (g.c > lo - 4 && g.c < hi + 4) {
              ent.push({ s: g.c - g.hw, j: 1000 + (g.c | 0), corner: false, gate: 1 }, { s: g.c + g.hw, j: 2000 + (g.c | 0), corner: false, gate: 2 });
              if (nGate < 64) {
                const open = hash(lineSeed, g.c | 0, 6) < 0.4 ? (hash(lineSeed, g.c | 0, 7) < 0.5 ? 1.2 : -1.2) : 0;
                const gx = axis === AXIS_NS ? rd + side * ROAD.fence : g.c - g.hw, gz = axis === AXIS_NS ? g.c - g.hw : rd + side * ROAD.fence;
                _m.makeRotationY(axis === AXIS_NS ? -Math.PI / 2 : 0).setPosition(gx, terrainHeight(gx, gz) + 0.02, gz); gateMesh.setMatrixAt(nGate, _m);
                gateA.array.set([open, g.hw * 2 / 4, 0, 0], nGate * 4); nGate++;
              }
              if (nCulv < 46) for (const e of [-1, 1]) {
                const cxp = axis === AXIS_NS ? rd + side * 8.3 : g.c + e * (g.hw + 0.7), czp = axis === AXIS_NS ? g.c + e * (g.hw + 0.7) : rd + side * 8.3;
                compose(cxp, terrainHeight(cxp, czp) + 0.14, czp, axis === AXIS_NS ? 0 : Math.PI / 2, 1, 1, 1); culvertMesh.setMatrixAt(nCulv++, _m);
              }
            }
            ent.sort((a, b) => a.s - b.s);
            let prev = -1, prevS = -1e9;
            for (const e of ent) {
              if (nPosts >= posts.length - 4 || nCedar >= MAX_POSTS - 2 || nT >= MAX_POSTS - 2) break;
              const fx = rd + side * ROAD.fence + Math.sin(e.s * 0.011 + lineSeed) * 0.12;
              const x = axis === AXIS_NS ? fx : e.s, z = axis === AXIS_NS ? e.s : fx;
              const cedarType = e.corner || e.gate || e.j % 4 === 0 || hash(lineSeed, e.j, 8) < 0.1;
              const idx = addPost(cedarType ? 0 : 1, x, z, `${axis}.${k}.${m}.${side}.${e.j}`, e.corner || e.gate, lineSeed * 131 + e.j);
              if (prev >= 0 && e.s - prevS < POST_SP * 1.7) {
                addStrands(prev, idx, nStr, lineSeed * 131 + e.j);
                const pa = posts[prev], pb = posts[idx], mx = (pa.x + pb.x) / 2, mz = (pa.z + pb.z) / 2, sk = lineSeed * 131 + e.j;
                if ((e.corner || posts[prev].key.endsWith('.0')) && nRail < 120 && !pa.hidden && !pb.hidden) {
                  compose(mx, (pa.y + pb.y) / 2 + 0.95, mz, axis === AXIS_NS ? Math.PI / 2 : 0, Math.hypot(pb.x - pa.x, pb.z - pa.z), 0.09, 0.08); railMesh.setMatrixAt(nRail++, _m);
                }
                const perp = axis === AXIS_NS ? [1, 0] : [0, 1], skew = hash(sk, 1, 40) < 0.5 ? -1 : 1;
                if (nTw < 40 && hash(sk, 2, 40) < 0.02 && !pa.hidden && !pb.hidden) {
                  const sz = 0.55 + 0.5 * hash(sk, 3, 40), tx = mx + perp[0] * skew * (0.3 + sz * 0.45), tz = mz + perp[1] * skew * (0.3 + sz * 0.45);
                  compose(tx, terrainHeight(tx, tz) + sz * 0.42, tz, hash(sk, 4, 40) * 6.28, sz, sz * 0.9, sz, hash(sk, 5, 40) * 6.28); twMesh.setMatrixAt(nTw++, _m);
                }
                if (nBag < 40 && hash(sk, 6, 40) < 0.018 && !pa.hidden && !pb.hidden) {
                  const bs = 0.28 + 0.2 * hash(sk, 7, 40); compose(mx + perp[0] * 0.03, (pa.y + pb.y) / 2 + 1.0 + 0.3 * hash(sk, 8, 40), mz + perp[1] * 0.03, axis === AXIS_NS ? 0 : Math.PI / 2, bs, bs, bs, 0, hash(sk, 9, 40) - 0.5);
                  bagS.array.set([hash(sk, 10, 40) * 5, 0], nBag * 2); bagMesh.setMatrixAt(nBag++, _m);
                }
              }
              prev = idx; prevS = e.s;
            }
          }
        }
      }
    }
    cedar.mesh.count = nCedar; tpost.mesh.count = nT; railMesh.count = nRail; gateMesh.count = nGate; culvertMesh.count = nCulv; twMesh.count = nTw; bagMesh.count = nBag;
    strandW.g.instanceCount = nStrands; barbW.g.instanceCount = nStrands;
    for (const a of [cedar.A, cedar.B, tpost.A, tpost.B, gateA, bagS, ...Object.values(strandW.at)]) a.needsUpdate = true;
    for (const mm of [cedar.mesh, tpost.mesh, railMesh, gateMesh, culvertMesh, twMesh, bagMesh]) mm.instanceMatrix.needsUpdate = true;
  }

  const _vel = new THREE.Vector3();
  function ripPost(i, w, fromTruck) {
    const p = posts[i]; if (p.hidden) return; p.hidden = 1; postMem.add(p.key);
    const B = p.type === 0 ? cedar.B : tpost.B; if (p.slot >= 0) { B.array[p.slot * 4 + 1] = 1; B.needsUpdate = true; }
    for (let s = 0; s < p.nStr; s++) sP[(p.strand + s) * 4 + 2] = now;
    if (p.prev >= 0) { const q = posts[p.prev]; for (let s = 0; s < q.nStr; s++) sP[(q.strand + s) * 4 + 3] = now; }
    strandW.at.iP.needsUpdate = true;
    if (spawnBudget > 0 && ctx.debris?.spawn) {
      spawnBudget--; _p.set(p.x, p.y + 0.8, p.z);
      if (fromTruck) _vel.set(w.x * 0.8, 3 + 3 * Math.random(), w.z * 0.8); else _vel.set(w.x * 0.8, 6 + 8 * Math.random(), w.z * 0.8);
      ctx.debris.spawn('post', _p, _vel, { scale: 0.9 });
    }
  }
  function updatePosts() {
    if (!nPosts) return;
    spawnBudget = 5;
    for (let c = 0; c < 70; c++) {
      const i = postCursor++ % nPosts, p = posts[i]; if (p.hidden) continue;
      const dx = p.x - storm.x, dz = p.z - storm.z; if (dx * dx + dz * dz > 6.5e5) continue;
      if (storm.windAt(p.x, p.y + 1.2, p.z, _v).length() > p.thr) ripPost(i, _v, false);
    }
  }

  // ================================================================== signs, mailboxes
  let nPanel = 0, nMiscT = 0, nMiscC = 0, nMail = 0;
  const mA = miscT.A.array, mB = miscT.B.array, cA2 = miscCedar.A.array, cB2 = miscCedar.B.array;
  function addSignPost(x, z, top, seed) {
    if (nMiscT >= 150) return; const y = terrainHeight(x, z); _m.makeTranslation(x, y, z); miscT.mesh.setMatrixAt(nMiscT, _m);
    mA.set([hash(seed, 1, 4) * 6.28, (hash(seed, 2, 4) - 0.5) * 0.05, (hash(seed, 3, 4) - 0.5) * 0.05, top / 1.47], nMiscT * 4); mB.set([0, 0, 0, 0], nMiscT * 4); nMiscT++;
  }
  function addSign(cell, x, z, nx, nz, hc, key, scale = 1, post = true, offset = 0.03) {
    if (nPanel >= 94 || storm.hit(x, z, 0.92) || signMem.has(key)) return;
    const y = terrainHeight(x, z), px = x + nx * offset, pz = z + nz * offset;
    if (post) addSignPost(x, z, hc + cell.mh * scale / 2 + 0.12, hash(key.length, x | 0, z | 0));
    compose(px, y + hc, pz, Math.atan2(nx, nz) + (hash(x | 0, z | 0, 1) - 0.5) * 0.06, cell.mw * scale, cell.mh * scale, 1, 0, (hash(z | 0, x | 0, 2) - 0.5) * 0.04);
    panelMesh.setMatrixAt(nPanel, _m); panelUV.array.set([cell.u0, cell.v0, cell.u1, cell.v1], nPanel * 4); panelS.array.set([hash(x | 0, z | 0, 3) * 4, 0], nPanel * 2);
    signs[nPanel] = { key, x, y: y + hc, z, thr: 40 + 25 * hash(x | 0, z | 0, 4), hidden: 0 }; nPanel++;
  }
  function rebuildSigns(cx, cz) {
    lastSign = [cx, cz]; nPanel = nMiscT = nMiscC = nMail = 0; const W = 560;
    for (let k = Math.ceil((cx - W - NS0) / L); k <= Math.floor((cx + W - NS0) / L); k++) {
      const rd = NS0 + k * L;
      for (let m = Math.floor((cz - W - EW0) / L) - 1; m <= Math.floor((cz + W - EW0) / L); m++) {
        const zr = EW0 + m * L, zr1 = EW0 + (m + 1) * L;
        // mile marker mid-segment on the west side, facing northbound traffic
        if (hash(k, m, 50) < 0.8 || (k === 0 && m === 0)) { const z = EW0 + (m + 0.2 + 0.6 * hash(k, m, 51)) * L; if (Math.abs(z - cz) < W) addSign(signAtlas.mile[Math.floor(hash(k, m, 52) * signAtlas.mile.length)], rd - 7.7, z, 0, 1, 1.5, `mile.${k}.${m}`); }
        for (const [ix, iz, mm] of [[rd, zr1, m + 1]]) {
          if (Math.abs(iz - cz) > W) continue;
          const nsStop = hash(k, mm, 3) < 0.5;
          for (const d of [[0, -1], [0, 1], [1, 0], [-1, 0]]) {
            const isNS = d[0] === 0, rx = d[1], rz = -d[0], stop = isNS === nsStop;
            if (stop) addSign(signAtlas.stop, ix + d[0] * 13 + rx * 7.2, iz + d[1] * 13 + rz * 7.2, d[0], d[1], 2.2, `stop.${k}.${mm}.${d[0]}.${d[1]}`);
            else if (hash(k, mm, 60 + d[0] * 2 + d[1]) < 0.35) addSign(signAtlas.diamond, ix + d[0] * 140 + rx * 7.2, iz + d[1] * 140 + rz * 7.2, d[0], d[1], 2.1, `dia.${k}.${mm}.${d[0]}.${d[1]}`);
          }
          const r0 = signAtlas.road[Math.floor(hash(k, mm, 70) * 4)], r1 = signAtlas.road[Math.floor(hash(k, mm, 71) * 4)];
          addSign(r0, ix + 8.9, iz - 8.9, 0, 1, 2.9, `name0.${k}.${mm}`, 1, true, 0.04); addSign(r1, ix + 8.9, iz - 8.9, 1, 0, 2.55, `name1.${k}.${mm}`, 1, false, 0.04);
        }
      }
    }
    farmRoads.forEach((fr, fi) => {
      const f = fr.f; if (Math.hypot(f.x - cx, f.z - cz) > W + 100) return;
      const rd = roadCoord(fr.axis, fr.k), s = hash(fi, 5, 5) < 0.5 ? -1 : 1, off = fr.side * 5.7, al = fr.along + s * 3.6;
      const x = fr.axis === AXIS_NS ? rd + off : al, z = fr.axis === AXIS_NS ? al : rd + off, nx = fr.axis === AXIS_NS ? -fr.side : 0, nz = fr.axis === AXIS_NS ? 0 : -fr.side;
      if (storm.hit(x, z, 0.95) || nMail >= 38) return;
      const y = terrainHeight(x, z), lean = (hash(fi, 6, 5) - 0.5) * 0.14;
      compose(x, y + 1.08, z, Math.atan2(nx, nz) + (hash(fi, 7, 5) - 0.5) * 0.2, 1, 1, 1, 0, lean); mailMesh.setMatrixAt(nMail, _m);
      mailS.array.set([hash(fi, 8, 5) < 0.45 ? 0 : 1, Math.floor(hash(fi, 9, 5) * 4)], nMail * 2); nMail++;
      if (nMiscC < 150) { _m.makeTranslation(x, y, z); miscCedar.mesh.setMatrixAt(nMiscC, _m); cA2.set([hash(fi, 10, 5) * 6.28, lean * 0.6, (hash(fi, 11, 5) - 0.5) * 0.08, 0.8], nMiscC * 4); cB2.set([0, 0, 0, 0], nMiscC * 4); nMiscC++; }
    });
    panelMesh.count = nPanel; miscT.mesh.count = nMiscT; miscCedar.mesh.count = nMiscC; mailMesh.count = nMail;
    for (const a of [panelUV, panelS, miscT.A, miscT.B, miscCedar.A, miscCedar.B, mailS]) a.needsUpdate = true;
    for (const mm of [panelMesh, miscT.mesh, miscCedar.mesh, mailMesh]) mm.instanceMatrix.needsUpdate = true;
  }
  function updateSigns() {
    for (let i = 0; i < nPanel; i++) {
      const s = signs[i]; if (s.hidden) continue;
      const dx = s.x - storm.x, dz = s.z - storm.z; if (dx * dx + dz * dz > 6.5e5) continue;
      if (storm.windAt(s.x, s.y, s.z, _v).length() > s.thr) {
        s.hidden = 1; signMem.add(s.key); panelS.array[i * 2 + 1] = 1; panelS.needsUpdate = true;
        if (ctx.debris?.spawn) { _p.set(s.x, s.y, s.z); _w.set(_v.x * 0.7, 5 + 5 * Math.random(), _v.z * 0.7); ctx.debris.spawn('sign', _p, _w, { scale: 0.8 }); }
      }
    }
  }

  // ================================================================== colliders near the truck
  const pcols = Array.from({ length: 24 }, () => ({ x: 0, z: 0, r: 0.14, h: 1.4, kind: 'post', soft: true, dead: true, post: -1 }));
  const polecols = Array.from({ length: 6 }, () => ({ x: 0, z: 0, r: 0.24, h: 11, kind: 'pole', dead: true, pole: -1 }));
  ctx.colliders.push(...pcols, ...polecols);
  function updateColliders() {
    const t = ctx.truck; if (!t) return; const tx = t.pos.x, tz = t.pos.z;
    for (const c of pcols) { if (c.post >= 0 && c.dead && !posts[c.post]?.hidden) ripPost(c.post, t.vel, true); c.post = -1; c.dead = true; }
    let n = 0;
    for (let i = 0; i < nPosts && n < pcols.length; i++) {
      const p = posts[i]; if (p.hidden || Math.abs(p.x - tx) > 16 || Math.abs(p.z - tz) > 16) continue;
      const c = pcols[n++]; c.x = p.x; c.z = p.z; c.post = i; c.dead = false;
    }
    n = 0; for (const c of polecols) c.dead = true;
    for (let i = 0; i < nPoles && n < polecols.length; i++) {
      const p = poles[i]; if (p.poleT < 1e8 || p.hidden || p.cut < 1e3 || Math.abs(p.x - tx) > 18 || Math.abs(p.z - tz) > 18) continue;
      const c = polecols[n++]; c.x = p.x; c.z = p.z; c.dead = false;
    }
  }

  function rebuildAll(cam) { rebuildPoles(cam.x, cam.z); rebuildFences(cam.x, cam.z); rebuildSigns(cam.x, cam.z); }
  return {
    update(dt) {
      now = U.uTime.value; const cam = ctx.camera.position;
      if (Math.hypot(cam.x - lastPole[0], cam.z - lastPole[1]) > POLE_REBUILD) rebuildPoles(cam.x, cam.z);
      if (Math.hypot(cam.x - lastFence[0], cam.z - lastFence[1]) > FENCE_REBUILD) rebuildFences(cam.x, cam.z);
      if (Math.hypot(cam.x - lastSign[0], cam.z - lastSign[1]) > POLE_REBUILD) rebuildSigns(cam.x, cam.z);
      updatePoles(dt); updatePosts();
      signClock -= dt; if (signClock < 0) { signClock = 0.4; updateSigns(); }
      colClock -= dt; if (colClock < 0) { colClock = 0.12; updateColliders(); }
      const t = ctx.truck; if (t) { const sy = Math.sin(t.yaw), cy = -Math.cos(t.yaw); own.uHeadPos.value.set(t.pos.x + sy * 3, t.pos.y + 0.9, t.pos.z + cy * 3); own.uHeadDir.value.set(sy, -0.03, cy); }
    },
    reset() {
      poleMem.clear(); roadBurst.clear(); signMem.clear(); postMem.clear(); queue.length = 0;
      lastPole = [1e9, 1e9]; lastFence = [1e9, 1e9]; lastSign = [1e9, 1e9];
      rebuildAll(ctx.camera.position);
    },
  };
}

// Row corn in mid June: chest to head high, not yet tasselled. Rows 0.76 m apart running east-west (see fieldRowDir),
// a plant every 0.19 m. Created and updated by grass.js; not a system of its own.
//   L0  to ~6 m     every leaf a bent trough with wavy margins, a ringed stalk (about 650 triangles a plant)
//   L1  to ~16 m    the same leaves, same curves, as flat five-segment strips (about 120)
//   L2  to ~110 m   one card per plant, textured with albedo and normals rendered from the L0 models at start-up,
//                   so cards and geometry take the light the same way
//   L3  to ~350 m   wide cards of several plants; by then the terrain shell (shellLift) stands just under the
//                   canopy top and only the fringe of leaf tips shows above it
//   edge to ~1 km   wide cards along the roads only, in front of the shell's bare side
// Beside a north-south road the outer few metres are end rows, planted along the road, as farmers do.
// As in grass.js, JS only picks chunks: each plant's place, size, turn and bend are hashed from its world cell in
// the vertex shader, and every level uses the same hash, so a plant changes level without moving.
import * as THREE from 'three';
import { FARMS, terrainHeight, fieldData, FIELD_N, FIELD_CELL, roadDist, roadDX } from './layout.js';
import { ROAD } from '../core/config.js';
import { makeRng } from '../core/math.js';
import { patchGround, ROW } from './groundTextures.js';
import { GLSL_NOISE } from '../shaders/common.js';

const STEP = 0.19, VARIANTS = 6, PW = 1.16;   // PW: width of a single plant's card, in plant heights

// ---------------------------------------------------------------- plant models
// A plant is one unit tall to its highest leaf tip and lies in the x-y plane. One upright stalk; leaves clasp it at
// rising collars, left and right in turn; above the last collar the youngest stand in a tight whorl.
//            collar  length  width  angle  arch     (angle at the collar and total arch, radians from upright)
const LEAVES = [
  [0.070, 0.20, 0.022, 1.25, 1.50],
  [0.125, 0.31, 0.029, 1.05, 1.65],
  [0.190, 0.42, 0.038, 0.92, 1.70],
  [0.262, 0.51, 0.046, 0.82, 1.80],
  [0.338, 0.575, 0.052, 0.74, 1.90],
  [0.412, 0.61, 0.055, 0.66, 2.05],
  [0.480, 0.61, 0.056, 0.55, 2.05],
  [0.540, 0.58, 0.054, 0.44, 1.95],
];
const WHORL = [
  [0.560, 0.53, 0.050, 0.31, 1.70],
  [0.575, 0.47, 0.043, 0.19, 1.20],
  [0.590, 0.41, 0.034, 0.10, 0.70],
  [0.600, 0.34, 0.015, 0.03, 0.18],
];
function makeVariant(seed) {
  const r = makeRng(seed), leaves = [], flip = seed % 2 ? 1 : -1, N = LEAVES.length, reach = r.range(0.94, 1.05), droop = r.range(0.85, 1.12);
  const add = ([h, L, W, al, be], i, whorl) => leaves.push({
    h: h * r.range(0.97, 1.03), side: (i % 2 ? 1 : -1) * flip, whorl, age: whorl ? 0.9 + 0.1 * (i - N) / 3 : 0.85 * i / (N - 1),
    L: L * reach * r.range(0.9, 1.08), W: W * r.range(0.93, 1.08), alpha: al * r.range(0.82, 1.18), beta: be * droop * r.range(0.8, 1.2),
    // now and then a blade creases across the midrib and its end hangs straight down
    kink: !whorl && r() < 0.2 ? r.range(0.5, 1.0) : 0, ku: r.range(0.45, 0.7),
    az: r.range(-0.3, 0.3), kaz: r.range(-0.55, 0.55), twist: r.range(-0.8, 0.8) * (whorl ? 0.5 : 1),
    fold: whorl ? 0.42 : 0.27, phase: r() * 6.283, nw: r.range(2.6, 4.2), wamp: (whorl ? 0.004 : r.range(0.007, 0.015)) * (W / 0.055),
  });
  LEAVES.forEach((d, i) => add(d, i, false)); WHORL.forEach((d, i) => add(d, i + N, true));
  return { stalkH: 0.61, leaves, rb: r.range(0.0095, 0.0115) };
}
// Frame of a leaf's midrib at u in 0..1, by integrating its changing angle: centre C, across B, upper side N, width w.
function leafFrame(lf, u) {
  const m = 20, du = u / m; let x = 0, y = lf.h, z = 0;
  const theta = (t) => { const s = (t - lf.ku) / 0.1 + 0.5; return lf.alpha + lf.beta * Math.pow(t, 1.5) * (1.25 - 0.25 * t) + lf.kink * (s < 0 ? 0 : s > 1 ? 1 : s * s * (3 - 2 * s)); };
  for (let i = 0; i < m; i++) { const t = (i + 0.5) * du, th = theta(t), ph = lf.az + lf.kaz * t * t, s = Math.sin(th) * lf.L * du;
    x += lf.side * Math.cos(ph) * s; z += Math.sin(ph) * s; y += Math.cos(th) * lf.L * du; }
  const th = theta(u), ph = lf.az + lf.kaz * u * u, hx = lf.side * Math.cos(ph), hz = Math.sin(ph), st = Math.sin(th), ct = Math.cos(th);
  const T = [hx * st, ct, hz * st], N0 = [-hx * ct, st, -hz * ct];
  const Bh = [T[1] * N0[2] - T[2] * N0[1], T[2] * N0[0] - T[0] * N0[2], T[0] * N0[1] - T[1] * N0[0]];
  const tw = lf.twist * u * u * (3 - 2 * u), c = Math.cos(tw), s = Math.sin(tw);
  const body = u < 0.3 ? 0.55 + 0.45 * Math.sin(u / 0.3 * 1.5708) : 1 - Math.pow((u - 0.3) / 0.7, 2.05);
  return { C: [x, y, z], w: lf.W * Math.max(body, 0),
    B: [Bh[0] * c + N0[0] * s, Bh[1] * c + N0[1] * s, Bh[2] * c + N0[2] * s], N: [N0[0] * c - Bh[0] * s, N0[1] * c - Bh[1] * s, N0[2] * c - Bh[2] * s] };
}
// A point of the blade: s = -1 .. 1 across it. A trough, deepest where it clasps the stalk, with ruffled margins.
function leafPoint(lf, F, u, s, rb) {
  const a = Math.abs(s), fold = Math.max(F.w * lf.fold * Math.pow(1 - u, 0.6), rb * 1.25 * (1 - u / 0.1)), side = s < 0 ? 0 : 2.1;
  const wave = lf.wamp * Math.sin(Math.min(u * 1.4, 1) * 1.5708) * (1 - u * u) * Math.sin(u * lf.nw * 6.283 * (s < 0 ? 1 : 1.17) + lf.phase + side), sb = s * F.w / 2, sn = fold * (Math.pow(a, 1.5) - 1) + wave * a * a;
  return [F.C[0] + F.B[0] * sb + F.N[0] * sn, F.C[1] + F.B[1] * sb + F.N[1] * sn, F.C[2] + F.B[2] * sb + F.N[2] * sn];
}
const FINE_U = [0, 0.07, 0.16, 0.26, 0.36, 0.46, 0.56, 0.66, 0.77, 0.89, 1], COARSE_U = [0, 0.19, 0.4, 0.62, 0.83, 1];
/** Tessellate one plant. fine: 10 segments, three vertices across, ringed stalk; coarse: 5 segments, two across.
 *  Both take their normals from the same curved surface, so the two levels are lit alike. */
function buildPlant(v, fine, slot, out) {
  const { pos, nor, dat, dat2, slots, idx } = out, US = fine ? FINE_U : COARSE_U, SS = fine ? [-1, 0, 1] : [-1, 1];
  const push = (p, n, u, vv, flex, age, phase, ao) => { pos.push(p[0], p[1], p[2]); nor.push(n[0], n[1], n[2]); dat.push(u, vv, flex, age); dat2.push(phase, ao); slots.push(slot[0], slot[1]); };
  // stalk: u = -1 - height; v counts the nodes, so the shader can ring them where the leaves really join
  const sides = fine ? 5 : 3, rings = [[0, v.rb * 1.1, 0]], cols = v.leaves.filter((l) => !l.whorl);
  if (fine) cols.forEach((l, i) => { const r = v.rb * (1.08 - 0.42 * l.h / v.stalkH); rings.push([l.h, r * 1.12, i + 0.99], [l.h + 0.012, r * 0.94, i + 1.01]); });
  else rings.push([0.33, v.rb * 0.95, 4.5]);
  rings.push([v.stalkH + 0.05, v.rb * (fine ? 0.4 : 0.6), cols.length + 0.5]);
  let base = pos.length / 3;
  for (const [y, r, n] of rings) for (let k = 0; k < sides; k++) { const a = k / sides * 6.283, c = Math.cos(a), s = Math.sin(a), t = y / v.stalkH; push([c * r, y, s * r], [c, 0, s], -1 - Math.min(t, 1), n, 0, 0.5, 0, 0.7 + 0.3 * Math.min(t, 1)); }
  for (let s = 0; s < rings.length - 1; s++) for (let k = 0; k < sides; k++) { const a = base + s * sides + k, b = base + s * sides + (k + 1) % sides, c = a + sides, d = b + sides; idx.push(a, c, b, b, c, d); }
  v.leaves.forEach((lf, li) => {
    if (!fine && li === 0) return;
    base = pos.length / 3; const across = SS.length, E = 0.02;
    for (const u of US) {
      // (the tip has no width, so its normal is taken a little way back)
      const F = leafFrame(lf, u), un = Math.min(Math.max(u, E), 0.94), F0 = leafFrame(lf, un - E), F1 = leafFrame(lf, un + E), Fm = leafFrame(lf, un);
      const flex = Math.pow(u, 1.6) * (lf.whorl ? 0.55 : 1), ao = (lf.whorl ? 0.72 + 0.28 * u : 0.55 + 0.45 * Math.min(1, u / 0.35)) * (0.7 + 0.3 * lf.age);
      for (const s of SS) {
        const sm = s * 0.8, p0 = leafPoint(lf, F0, un - E, sm, v.rb), p1 = leafPoint(lf, F1, un + E, sm, v.rb), q0 = leafPoint(lf, Fm, un, sm - 0.2, v.rb), q1 = leafPoint(lf, Fm, un, sm + 0.2, v.rb);
        const du = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], ds = [q1[0] - q0[0], q1[1] - q0[1], q1[2] - q0[2]];
        const n = [ds[1] * du[2] - ds[2] * du[1], ds[2] * du[0] - ds[0] * du[2], ds[0] * du[1] - ds[1] * du[0]], l = Math.hypot(n[0], n[1], n[2]) || 1;
        push(leafPoint(lf, F, u, s, v.rb), [n[0] / l, n[1] / l, n[2] / l], u, s * 0.5 + 0.5, flex, lf.age, lf.phase, ao);
      }
    }
    for (let s = 0; s < US.length - 1; s++) for (let k = 0; k < across - 1; k++) { const a = base + s * across + k, b = a + 1, c = a + across, d = c + 1; idx.push(a, b, c, b, d, c); }
  });
}
const plantArrays = () => ({ pos: [], nor: [], dat: [], dat2: [], slots: [], idx: [] });
function plantGeometry(out) {
  const g = new THREE.BufferGeometry(), F = (a, n) => new THREE.Float32BufferAttribute(a, n);
  g.setAttribute('position', F(out.pos, 3)); g.setAttribute('normal', F(out.nor, 3)); g.setAttribute('aData', F(out.dat, 4)); g.setAttribute('aData2', F(out.dat2, 2)); g.setAttribute('aSlot', F(out.slots, 2));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(out.idx), 1)); return g;
}
function makeGeometry(variants, fine, rows, per) {
  const out = plantArrays(), r = makeRng(99 + rows);
  for (let i = 0; i < rows; i++) for (let j = 0; j < per; j++) buildPlant(variants[(r() * variants.length) | 0], fine, [i, j], out);
  return plantGeometry(out);
}

// ---------------------------------------------------------------- shared GLSL
// Leaf colour relative to the stand's mean (1 = canopyColor). u along the blade, v across, age 0 oldest .. 1 newest.
// gRib: how much of the pixel is midrib, which no light comes through.
const GLSL_LEAF = /* glsl */`
float gRib=0.;
vec4 cornLeaf(float u,float v,float age,float id){
  gRib=0.;
  if(u<0.){ // stalk in its sheaths: pale green, darker just above each node, a pale lip at each collar, dirty at the foot
    float t=-1.-u, f=fract(v), w=max(fwidth(v),.02);
    vec3 c=mix(vec3(1.75,1.42,1.05),vec3(1.40,1.34,1.0),t)*(.92+.12*sin(id+v*2.));
    c*=1.-.24*(1.-smoothstep(.03,.12+w,f)); c*=1.+.14*smoothstep(.86-w,.95,f);
    gRib=1.; return vec4(mix(vec3(1.5,.95,.80),c,smoothstep(.0,.14,t)),1.); }
  float c=abs(v-.5)*2., fc=fwidth(c);
  // long parallel veins (gone before they are finer than a pixel) and a slow mottling along the blade
  float vein=1.+(.10*(sin(c*41.+id)+.6*sin(c*67.+id*3.))+.34*(vnoise(vec2(v*31.+id*7.,u*3.5))-.5))*(1.-smoothstep(.03,.12,fc));
  float mott=vnoise(vec2(u*6.+id*5.,v*2.5+id))-.5, h=hash11(floor(id)+.5);
  vec3 col=mix(vec3(.84,.91,1.03),vec3(1.10,1.07,.93),h)*vein*(1.+.30*mott);
  // blades are yellower where they leave the stalk; the whorl is a little lighter all over
  col*=mix(vec3(1.),vec3(1.42,1.26,.95),max(1.-smoothstep(.0,.16,u),.7*smoothstep(.84,1.,age)*(1.-.6*u)));
  // the oldest leaves at the foot are firing yellow and tan from the tip back
  float old=(1.-smoothstep(.02,.27,age+.14*(hash11(id*.73)-.5)))*smoothstep(.25,.75,vnoise(vec2(u*3.+id*9.,v*1.5))+u*.6);
  col=mix(col,mix(vec3(4.2,2.7,1.0),vec3(3.6,2.3,1.5),vnoise(vec2(u*7.,id*3.))),old);
  // the midrib is pale and broad at the collar and runs out before the tip
  float rw=.13*(1.-.8*u); gRib=(1.-smoothstep(rw*.55,rw+fc,c))*rw/(rw+.5*fc)*(1.-smoothstep(.72,.97,u));
  col=mix(col,vec3(2.7,2.05,1.75),gRib*.8);
  // tips of the older leaves dry out and fray; every leaf's very tip is a little scorched
  float tip=smoothstep(.80+.14*hash11(id*1.9),1.,u+.07*mott)*mix(.75,.2,smoothstep(.15,.6,age));
  col=mix(col,vec3(3.3,2.2,1.4),tip);
  float tear=vnoise(vec2(u*17.+id*9.,v*6.));
  float a=1.-smoothstep(.44,.58,tear)*smoothstep(.6,.95,u)*(1.-smoothstep(.1,.5,age));
  return vec4(col,a);
}
`;
// Light at a field's edge: x = share of the low sun that comes in from the side, y = share of open sky beside the plant.
// Only the outer rows and the ones round a farmyard are asked; further in both are nothing.
const GLSL_EDGE = /* glsl */`
vec2 cornEdge(vec3 P,float yv,float Hc,float gy,float in_,float rdm,float yard){
  float sun=(in_<4.||yard>.5)&&rdm<45.?cropSun(vec3(P.x,gy+yv*typeHeight(2.,.5)/Hc+.05,P.z),gy,yard)*.8:0.;
  return vec2(sun,.8*(1.-smoothstep(.4,2.6,in_))); }
`;
// Light at height yv in a stand Hc tall: x = share of the low sun that gets down here past the plants, y = share of the sky.
const GLSL_DEPTH = /* glsl */`
vec2 cornDepth(float yv,float Hc,vec2 edge){
  return vec2(max(smoothstep(Hc-.52,Hc+.06,yv),edge.x),mix(.13,1.,max(smoothstep(.0,1.05,yv/Hc),edge.y))); }
`;
// How the light that is left falls on a leaf. The sky's share darkens the albedo, so the sun is divided by it: shade
// from the sky is not shade from the sun. Glints are cut by the same share, or leaves deep in the stand mirror the sky.
const GLSL_LIT = /* glsl */`
vec3 cTrans=vec3(0.); float cOcc=1.;
// Shadows of the leaves upwind: a pattern constant along the sun's rays, closing up with depth in the stand.
// e: share of the sun that gets this far, far: 1 where the pattern is finer than the pixels and only its mean is left.
float cornShade(float e,float far){
  float mean=smoothstep(.27,.73,e); if(far>.99) return mean;
  vec2 sd=normalize(uSunDir.xz); float a=dot(vTiWorld.xz,vec2(-sd.y,sd.x)), d=dot(vTiWorld.xz,sd), b=vTiWorld.y-d*uSunDir.y/max(length(uSunDir.xz),1e-3);
  float n=.65*vnoise(vec2(a*7.+b*3.,b*9.+d*.6))+.35*vnoise(vec2(a*19.-b*8.,b*17.+d*.9));
  return mix(smoothstep(.9-e,1.1-e,n),mean,far); }
vec4 cornLit(vec3 c,float a,float sun,float occ,float solid){
  cOcc=occ; tiSunMul=sun/occ;
  // light through a blade is yellower and purer than light off its face, and strongest looking into the sun
  float fw=max(dot(normalize(vTiWorld-uCamPos),uSunDir),0.); cTrans=c*occ*vec3(1.45,1.22,.56)*(.42+.85*fw*fw)*(1.-.75*solid)*.3183;
  return vec4(c*occ,a); }
`;
// Placement of one plant from its world lattice cell. Needs root0 (lattice point) declared before it.
const GLSL_PLANT = /* glsl */`
  #ifdef EDGE
  float yardF=0., headF=0.;
#else
  float yardF=mod(aChunk.z,2.), headF=step(1.5,aChunk.z);      // chunk flags: 1 a farmyard is near, 2 end rows
#endif
  vec2 cid=floor((headF>.5?root0.yx:root0)/vec2(${STEP},ROWW)+.01)+headF*vec2(911.,377.);
  vec3 h1=hash32(cid+.37), h2=hash32(cid.yx*1.31+17.);
  vec2 jit=vec2((h1.x-.5)*${STEP}*.7,(h1.y-.5)*.05), root=root0+(headF>.5?jit.yx:jit);
  float rdm=roadDist(root), gy=terrainHeight(root);
  float type=fieldTypeR(root+fieldWobble(root));
  float keep=step(1.5,type)*step(type,2.5)*step(fieldEdge(root),rdm)*step(.03,h2.z);       // a few seeds never came up
  if(yardF>.5) keep*=1.-smoothstep(.15,.5,yardMask(root)*(1.+(h1.y-.5)*.9));
  float dmg=damageAt(root); keep*=1.-smoothstep(.3,.62,dmg+(h1.z-.5)*.3);
  float Hc=typeHeight(2.,patchTone(root)), sc=Hc*(.9+.2*h2.x)*(1.-.22*step(.94,h1.z));      // one in sixteen is a runt
  // end plants and ones beside a gap are stunted
  sc*=mix(.72,1.,smoothstep(0.,1.6,rdm-fieldEdge(root)+h2.y*.5));
  vec3 toCam=uCamPos-vec3(root.x,gy+.8,root.y); float dist=length(toCam);
  // wind: the stalk leans from the root, leaves stream and flutter; in the vortex the stand is laid flat
  vec3 wv=windAt(vec3(root.x,gy+1.,root.y)); float ws=length(wv.xz), g=gustAt(root);
  vec2 wd=wv.xz/max(ws,1e-3);
  float lean=windLean(ws*(.4+1.25*g))*.42*(.7+.6*h2.z);
  float fl=sin(uTime*(1.9+ws*.12)+h1.x*40.+dot(root,vec2(1.7,2.3)));
  vec2 bend=wd*lean*(1.+.1*fl*min(1.,ws*.08))+(h2.xy-.5)*.07;
  bend+=wd*smoothstep(.05,.45,dmg)*1.3;
  vec2 td=root-uTruckBox.xy, tf=uTruckBox.zw; vec2 tl=vec2(dot(td,vec2(-tf.y,tf.x)),dot(td,tf));
  vec2 tq=max(abs(tl)-vec2(1.02,3.05),0.); float push=1.-smoothstep(.1,1.1,length(tq));
  if(push>0.) bend=mix(bend,td/max(length(td),.01)*1.45,push);
  float th=min(length(bend),1.5); vec2 bd=bend/max(length(bend),1e-4);
  vec3 tint=canopyColor(2.,root)*gustTone(2.,g)*(1.+(h1.z-.5)*.26)*mix(vec3(1.07,1.,.9),vec3(.93,1.,1.07),h2.y);
  float wide=mix(.84,1.16,h1.y);      // some plants spread, some stand narrow
`;

const MESH_VPARS = /* glsl */`
attribute vec4 aData; attribute vec2 aData2, aSlot; attribute vec3 aChunk;
uniform vec4 uTruckBox; uniform vec4 uLod;       // x: L0/L1 changeover, y: L1 fade-out start, z: end
varying vec4 vLeaf; varying vec4 vTint; varying vec2 vSun;
${GLSL_EDGE}
${GLSL_DEPTH}
`;
// (runs where the normal is set up, so the turn and lean can be applied to normal and position alike)
const MESH_VNORMAL = /* glsl */`
  vec2 slot=(aSlot.yx+.5)*vec2(${STEP},ROWW), root0=aChunk.xy+(aChunk.z>1.5?slot.yx:slot);
  ${GLSL_PLANT}
  float j0=mix(.8,1.,h1.z), j1=mix(.82,1.,h2.y);
#ifdef FINE
  keep*=step(dist,uLod.x*j0);
  float fade=1.;
#else
  keep*=step(uLod.x*j0,dist);
  float fade=1.-smoothstep(uLod.y*j1,uLod.z*j1,dist);
#endif
  // leaves fan out across the row, more or less; every plant is turned a little differently
  float yaw=1.5708*(1.-headF)+(h2.z-.5)*2.+step(.5,h1.x)*3.14159, cy=cos(yaw), sy=sin(yaw);
  vec3 lp=position*vec3(wide,1.,wide)*sc*keep*step(.001,fade), ln=objectNormal/vec3(wide,1.,wide);
  // flutter: the free end of each leaf bobs and swings, faster and wider as the wind rises
  float fx=aData.z*sc*(.012+.0045*min(ws,45.))*(.5+g);
  float ph=uTime*(2.3+ws*.2)+aData2.x+h1.y*30.;
  lp+=vec3(sin(ph*1.31)*.5,sin(ph),cos(ph*.83)*.8)*fx*keep;
  vec3 wpn=vec3(cy*lp.x-sy*lp.z,lp.y,sy*lp.x+cy*lp.z);
  vec3 wn=vec3(cy*ln.x-sy*ln.z,ln.y,sy*ln.x+cy*ln.z);
  // leaves stream downwind before the stalk gives
  wpn.xz+=wd*aData.z*sc*min(ws*.012,.5)*(.4+.6*g);
  // lean about the root, a little more with height so the stalk bows rather than hinges
  float la=th*(.55+.45*clamp(lp.y/max(sc,.01),0.,1.)), ca=cos(la), sa=sin(la);
  float al=dot(wpn.xz,bd), na=dot(wn.xz,bd);
  wpn=vec3(wpn.xz+bd*(al*(ca-1.)+wpn.y*sa),wpn.y*ca-al*sa).xzy;
  wn=vec3(wn.xz+bd*(na*(ca-1.)+wn.y*sa),wn.y*ca-na*sa).xzy;
  objectNormal=normalize(wn);
`;
const MESH_VPOS = /* glsl */`
  transformed=vec3(root.x,gy-.01,root.y)+wpn;
  vLeaf=vec4(aData.x,aData.y,aData.w,0.); vTint=vec4(tint,fade);
  float yv=wpn.y; vSun=cornDepth(yv,Hc,cornEdge(transformed,yv,Hc,gy,rdm-fieldEdge(root),rdm,yardF)); vSun.y*=aData2.y;
  vLeaf.w=floor(h1.x*9.+aData2.x*3.)+.5;
`;
const MESH_FPARS = /* glsl */`
varying vec4 vLeaf; varying vec4 vTint; varying vec2 vSun;
${GLSL_LEAF}
${GLSL_LIT}
`;
const MESH_FCOLOR = /* glsl */`
{ vec4 lf=cornLeaf(vLeaf.x,vLeaf.y,vLeaf.z,vLeaf.w);
  // a blade seen edge on, or a tip, thins out before it is finer than a pixel: slivers break up into dots
  float a=lf.a*vTint.a; if(vLeaf.x>=0.) a*=1.-smoothstep(.5,1.3,fwidth(vLeaf.y)); if(a<.04) discard;
  vec3 c=lf.rgb*vTint.rgb*(gl_FrontFacing||vLeaf.x<0.?vec3(1.):vec3(1.16,1.1,1.12));     // the underside is paler and duller
  diffuseColor=cornLit(c,a,cornShade(vSun.x,0.),vSun.y,gRib); }
`;
const F_OUT = /* glsl */`
#if NUM_DIR_LIGHTS > 0
  outgoingLight+=cTrans*tiSun*max(-dot(normal,directionalLights[0].direction),0.);
#endif
  // (a rough, waxy blade does not mirror the sky edge on, and a bright line thinner than a pixel would crawl)
  float graze=smoothstep(.02,.45,abs(dot(normal,normalize(vViewPosition))));
  vec3 glint=reflectedLight.directSpecular*cOcc*graze; outgoingLight-=reflectedLight.directSpecular-glint/(1.+4.*glint)+reflectedLight.indirectSpecular*(1.-cOcc*cOcc*graze);
`;

// ---------------------------------------------------------------- cards (L2, L3)
const CARD_VPARS = /* glsl */`
attribute vec2 aSlot; attribute vec3 aChunk;
uniform vec4 uTruckBox; uniform vec4 uLod;       // fade in from..to, fade out from..to
uniform vec4 uCard;                               // lattice step along, across; card width (plant heights); sprite rect x (0 = single plants)
varying vec2 vCUv; varying vec4 vTint; varying vec2 vHgt; varying vec3 vEdge, vAx, vFw;
${GLSL_EDGE}
`;
const CARD_VPOS = /* glsl */`
{
#ifdef EDGE
  // aChunk is a point on a road's centreline, uCard.xy the steps along the road and in from the field's edge
  float ew=step(3.5,aChunk.z), sd=mod(aChunk.z,2.)*2.-1.; vec2 al=vec2(ew,1.-ew), ac=al.yx*sd, onR=aChunk.xy+al*(aSlot.y+.5)*uCard.x;
  vec2 root0=onR+ac*(fieldEdge(onR+ac*REDGE)+.3+aSlot.x*uCard.y);
#else
  vec2 slot=(aSlot.yx+.5)*uCard.xy, root0=aChunk.xy+(aChunk.z>1.5?slot.yx:slot);
#endif
  ${GLSL_PLANT}
  // each card has its own range at both ends, spread wide, so one level thins into the next plant by plant
  float j1=mix(.82,1.,h2.y), Ti=uCard.w<.5?uLod.y*j1:mix(uLod.x*.62,uLod.y,h2.y), To=mix(uLod.z*.62,uLod.w,h2.y);
  float lod=smoothstep(uCard.w<.5?uLod.x*j1:Ti*.85,Ti,dist)*(1.-smoothstep(To*.85,To,dist));
  // from well above, cards read as tiles; they bow out and the terrain's row shading carries the field, but not its edge
  float in_=rdm-fieldEdge(root); lod*=1.-smoothstep(.07,.2,toCam.y/max(dist,1.))*step(.5,uCard.w)*smoothstep(1.5,3.,in_);
  float grow=keep*lod, H=sc*1.05*mix(.4,1.,grow)*step(.001,grow), W=sc*wide*uCard.z*step(.001,grow);
  // (the shell slopes down to the edge over one cell of the terrain mesh, so the outer cards stand clear of it to the ground)
  float v0=clamp((Hc*shellLift(2.,dist)*clamp(in_/max(dist*.022,.5),0.,1.)-.2)/max(H,.05),0.,.9), t=mix(v0,1.,position.y);
  vec2 tc=normalize(toCam.xz+vec2(1e-4)), perp=vec2(-tc.y,tc.x);
  float tw=(h1.z-.5)*1.3; perp=mat2(cos(tw),-sin(tw),sin(tw),cos(tw))*perp;
  float la=th*(.55+.45*t), yy=t*H;
  vec3 wp=vec3(root.x,gy-.01,root.y)+vec3(bd.x,0.,bd.y)*(yy*sin(la))+vec3(0.,yy*cos(la),0.)+vec3(perp.x,0.,perp.y)*(position.x*W);
  transformed=wp;
  float flip=step(.5,h1.x), var=floor(fract(h2.x*7.31)*11.999);
  vec4 rect=uCard.w<.5?(var<4.?vec4(var*.125,0.,.125,.5):vec4((var-4.)*.125,.5,.125,.5)):vec4(.5,0.,.5,.5);
  vCUv=rect.xy+vec2(mix(position.x+.5,.5-position.x,flip),t)*rect.zw;
  vHgt=vec2(t*sc*1.05*cos(la),Hc);      // (its full height, not that of a card shrinking out of the way)
  // looked down on, only the tops show, so the shade at the foot is lifted before the ground's own row shading takes over
  float el=toCam.y/max(dist,1.), dn=smoothstep(.04,mix(.16,.07,step(.5,uCard.w)),el)*mix(.35,1.,smoothstep(20.,85.,dist));
  vEdge=vec3(cornEdge(vec3(root.x,gy,root.y),.5*Hc,Hc,gy,in_,rdm,yardF),dn);
  vTint=vec4(tint*(1.+vec3(.14,.14,.12)*dn),smoothstep(0.,.35,grow));
  // the card's own axes, to turn the baked normals into the world
  vAx=vec3(perp.x,0.,perp.y)*(1.-2.*flip); vec2 fn=vec2(-perp.y,perp.x); fn*=sign(dot(fn,tc)+1e-4); vFw=vec3(fn.x,headF,fn.y);      // (y only carries the end-row flag)
}
`;
const CARD_FPARS = /* glsl */`
uniform sampler2D tCornA, tCornN; uniform vec4 uCard;
varying vec2 vCUv; varying vec4 vTint; varying vec2 vHgt; varying vec3 vEdge, vAx, vFw;
vec3 cN;
${GLSL_DEPTH}
${GLSL_LIT}
`;
const CARD_FCOLOR = /* glsl */`
{ vec4 t=texture2D(tCornA,vCUv); vec3 n=texture2D(tCornN,vCUv).xyz*2.-1.;
  vec2 tx=vCUv*vec2(2048.,1024.); float lod=max(0.,.5*log2(max(max(dot(dFdx(tx),dFdx(tx)),dot(dFdy(tx),dFdy(tx))),1e-8)));
  float sharp=clamp((t.a-.45)/max(fwidth(t.a),.06)+.5,0.,1.);
  float a=mix(sharp,clamp(t.a*(1.+.35*lod),0.,1.),smoothstep(0.,1.5,lod))*vTint.a;
  if(a<.05) discard;
  // (seen from above, single plants melt into the even tone of the ground that takes over from them)
  float melt=vEdge.z*smoothstep(45.,95.,distance(vTiWorld,uCamPos));
  vec3 c=mix(t.rgb*2.44,vec3(.92,.81,1.04),.65*melt)*vTint.rgb; vec2 l=mix(cornDepth(vHgt.x,vHgt.y,vEdge.xy),vec2(1.),mix(.72,.9,melt)*vEdge.z);
  // from above, the lanes between the rows are the darkest part of the field; the lines fade before they are finer than a pixel
  float rw=(vFw.y>.5?vTiWorld.x:vTiWorld.z)/ROWW, up=smoothstep(.07,.25,(uCamPos.y-vTiWorld.y)/max(distance(uCamPos,vTiWorld),1.))*step(uCard.w,.5);
  c*=1.-up*.68*smoothstep(.25,.95,abs(fract(rw)-.5)*2.)*(1.-smoothstep(.18,.5,fwidth(rw)));
  diffuseColor=cornLit(c,a,cornShade(l.x,smoothstep(32.,75.,distance(vTiWorld,uCamPos))),l.y,.15); cOcc*=1.-.65*melt;
  cN=normalize(vAx*n.x+vec3(0.,1.,0.)*n.y+vec3(vFw.x,0.,vFw.z)*abs(n.z)+vec3(0.,1e-4,0.)); }
`;

// Render the plant models into an atlas: twelve single plants seen from all sides, and a stand 1.6 plant heights wide.
// Albedo is stored at half scale (0.5 = the stand's mean colour) with coverage in alpha; normals in the plant's frame.
function bakeCards(renderer, variants, aniso) {
  const W = 2048, H = 1024;
  const rt = new THREE.WebGLRenderTarget(W, H, { count: 2, samples: 4, depthBuffer: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  for (const t of rt.textures) { t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.anisotropy = aniso; }
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, side: THREE.DoubleSide,
    vertexShader: /* glsl */`in vec4 aData; in vec2 aData2; out vec4 vLeaf; out vec3 vN; out float vAo;
      void main(){ vLeaf=vec4(aData.x,aData.y,aData.w,aData2.x); vAo=aData2.y; vN=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: /* glsl */`precision highp float; in vec4 vLeaf; in vec3 vN; in float vAo; layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;
      ${GLSL_NOISE}
      ${GLSL_LEAF}
      void main(){ vec4 lf=cornLeaf(vLeaf.x,vLeaf.y,vLeaf.z,vLeaf.w); if(lf.a<.5) discard;
        vec3 n=normalize(vN)*(gl_FrontFacing?1.:-1.); o0=vec4(clamp(lf.rgb*vAo*.5,0.,1.),1.); o1=vec4(n*.5+.5,1.); }`,
  });
  const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-0.5, 0.5, 1.05, 0, -2, 2), r = makeRng(7);
  const geos = variants.map((v) => { const out = plantArrays(); buildPlant(v, true, [0, 0], out); return plantGeometry(out); });
  const prev = renderer.getRenderTarget(), ac = renderer.autoClear, col = new THREE.Color(), alpha = renderer.getClearAlpha(); renderer.getClearColor(col);
  renderer.setRenderTarget(rt); renderer.setClearColor(new THREE.Color().setRGB(0.5, 0.5, 0.5), 0); renderer.autoClear = false;
  rt.scissorTest = false; rt.viewport.set(0, 0, W, H); renderer.setRenderTarget(rt); renderer.clear();
  const draw = (x, y, w, h, left, right, list) => {
    scene.clear(); for (const [gi, px, yaw, s] of list) { const m = new THREE.Mesh(geos[gi], mat); m.position.x = px; m.rotation.y = yaw; m.scale.setScalar(s); m.frustumCulled = false; scene.add(m); }
    cam.left = left; cam.right = right; cam.updateProjectionMatrix();
    rt.viewport.set(x, y, w, h); rt.scissor.set(x, y, w, h); rt.scissorTest = true; renderer.setRenderTarget(rt); renderer.render(scene, cam);
  };
  for (let i = 0; i < 12; i++) draw((i < 4 ? i : i - 4) * 256, i < 4 ? 0 : 512, 256, 512, -PW / 2, PW / 2, [[i % variants.length, 0, (i % 4 - 1.5) * 0.62 + r.range(-0.25, 0.25), 1]]);
  const stand = []; for (let i = 0; i < 9; i++) stand.push([(r() * variants.length) | 0, -0.72 + i * 0.18 + r.range(-0.05, 0.05), r.range(-1.3, 1.3), r.range(0.86, 1)]);
  draw(1024, 0, 1024, 512, -0.8, 0.8, stand);
  rt.scissorTest = false; rt.viewport.set(0, 0, W, H);
  renderer.setRenderTarget(prev); renderer.setClearColor(col, alpha); renderer.autoClear = ac;
  for (const g of geos) g.dispose(); mat.dispose();
  return rt;
}

// A chunk of cards: position = (across -0.5..0.5, up 0..1), aSlot = lattice cell.
function makeCardGeometry(rows, per, segs) {
  const pos = [], slots = [], idx = [];
  for (let i = 0; i < rows; i++) for (let j = 0; j < per; j++) { const b = pos.length / 3;
    for (let s = 0; s <= segs; s++) for (let e = 0; e < 2; e++) { pos.push(e - 0.5, s / segs, 0); slots.push(i, j); }
    for (let s = 0; s < segs; s++) { const a = b + s * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aSlot', new THREE.Float32BufferAttribute(slots, 2));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1)); return g;
}

// Is this point in a corn field? (layout's fieldType without its per-call array, for use every frame)
const HCELL = 8 * ROW, HEAD = 6;   // end rows, planted along a north-south road before the rest: this far in, to the nearest chunk
const wrap = (v) => ((Math.floor(v) % FIELD_N) + FIELD_N) % FIELD_N;
export const isCorn = (x, z) => fieldData[wrap((z - ROAD.EW0) / FIELD_CELL) * FIELD_N + wrap((x - ROAD.NS0) / FIELD_CELL)] === 2;

export async function createCorn(ctx, truckBox) {
  const { U, scene, camera, renderer } = ctx;
  const variants = Array.from({ length: VARIANTS }, (_, i) => makeVariant(311 + i * 17));
  const atlas = bakeCards(renderer, variants, Math.min(ctx.quality.aniso || 8, renderer.capabilities.getMaxAnisotropy()));
  const meshMat = (fine) => {
    const uniforms = { uTruckBox: truckBox, uLod: { value: new THREE.Vector4() } };
    const m = patchGround(new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0, side: THREE.DoubleSide, alphaToCoverage: true }), U, {
      vertPars: MESH_VPARS, vertNormal: MESH_VNORMAL, vertPos: MESH_VPOS, fragPars: MESH_FPARS, fragColor: MESH_FCOLOR,
      fragRough: 'roughnessFactor=vLeaf.x<0.?.6:gl_FrontFacing?.46:.62;', fragMetal: 'metalnessFactor=0.;', fragOut: F_OUT,
    }, uniforms, `corn-${fine ? 'fine' : 'coarse'}`);
    if (fine) m.defines = { ...m.defines, FINE: 1 };
    return { m, uniforms };
  };
  const cardMat = (name, card) => {
    const uniforms = { uTruckBox: truckBox, uLod: { value: new THREE.Vector4() }, uCard: { value: new THREE.Vector4(...card) }, tCornA: { value: atlas.textures[0] }, tCornN: { value: atlas.textures[1] } };
    const m = patchGround(new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0, side: THREE.DoubleSide, alphaToCoverage: true }), U, {
      vertPars: CARD_VPARS, vertPos: CARD_VPOS, fragPars: CARD_FPARS, fragColor: CARD_FCOLOR,
      fragRough: 'roughnessFactor=.5;', fragMetal: 'metalnessFactor=0.;',
      fragNormal: 'normal=normalize((viewMatrix*vec4(cN,0.)).xyz);', fragOut: F_OUT,
    }, uniforms, `corn-${name}`);
    if (name === 'edge') m.defines = { ...m.defines, EDGE: 1 };
    return { m, uniforms };
  };
  // level: chunk size is rows*ROW = per*step along the row; r = [in0, in1, out0, out1] metres (meshes use their own)
  const defs = [
    { name: 'L0', geo: makeGeometry(variants, true, 4, 16), ...meshMat(true), size: 4 * ROW, head: true, r: [0, 0, 8, 8], max: 48 },
    { name: 'L1', geo: makeGeometry(variants, false, 8, 32), ...meshMat(false), size: 8 * ROW, head: true, r: [8, 8, 24, 29], max: 160 },
    { name: 'L2', geo: makeCardGeometry(8, 32, 1), ...cardMat('L2', [STEP, ROW, PW, 0]), size: 8 * ROW, head: true, r: [24, 29, 92, 118], max: 900 },
    { name: 'L3', geo: makeCardGeometry(16, 16, 1), ...cardMat('L3', [ROW * 2, ROW * 2, 1.6, 1]), size: 32 * ROW, r: [86, 112, 270, 350], max: 400 },
    // far beyond that the shell's bare side would show where a field ends at a road: two lines of wide cards hide it
    { name: 'edge', geo: makeCardGeometry(2, 16, 1), ...cardMat('edge', [3, 1.4, 3.2, 1]), size: 48, r: [270, 340, 900, 1200], max: 700, edge: true },
  ];
  const levels = defs.map((d, i) => {
    const geo = new THREE.InstancedBufferGeometry(); geo.index = d.geo.index; for (const k in d.geo.attributes) geo.setAttribute(k, d.geo.attributes[k]);
    const data = new Float32Array(d.max * 3), attr = new THREE.InstancedBufferAttribute(data, 3); attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aChunk', attr); geo.instanceCount = 0; geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
    const mesh = new THREE.Mesh(geo, d.m); mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.renderOrder = 1 + i; mesh.visible = false;
    scene.add(mesh);
    return { ...d, geo, data, attr, mesh, lo: 0, hi: 0, keys: new Float32Array(d.max), ox: new Float32Array(d.max), oz: new Float32Array(d.max) };
  });

  function setQuality(q) {
    const k = Math.sqrt(q.grass || 1), [a, b, c, d, e] = levels;
    const r0 = 5.8 * k, r1 = 16.5 * k;
    a.uniforms.uLod.value.set(r0, 0, 0, 0); a.lo = 0; a.hi = r0;
    b.uniforms.uLod.value.set(r0, r1 * 0.82, r1, 0); b.lo = r0 * 0.8; b.hi = r1;
    c.uniforms.uLod.value.set(r1 * 0.82, r1, 92, 118); c.lo = r1 * 0.67; c.hi = 118;
    d.uniforms.uLod.value.set(86, 112, 270, 350); d.lo = 44; d.hi = 350;
    e.uniforms.uLod.value.set(270, 340, 900, 1200); e.lo = 142; e.hi = 1200;
  }
  setQuality(ctx.quality);

  const sphere = new THREE.Sphere();
  // is any corn in or near this square? (fields are 402 m, so the corners and the centre are enough)
  const hasCorn = (x, z, S) => isCorn(x, z) || isCorn(x + S, z) || isCorn(x, z + S) || isCorn(x + S, z + S) || isCorn(x + S / 2, z + S / 2);
  // the field edges along the roads, in 48 m lengths on either side
  function updateEdges(L, c, frustum) {
    const S = L.size, R = ROAD.L; let count = 0;
    for (let ew = 0; ew < 2; ew++) {
      const o = ew ? ROAD.EW0 : ROAD.NS0, across = ew ? c.z : c.x, along = ew ? c.x : c.z;
      for (let k = Math.ceil((across - L.hi - o) / R); k * R + o < across + L.hi; k++) for (let j = Math.floor((along - L.hi) / S); j * S < along + L.hi; j++) for (let side = 0; side < 2; side++) {
        const a = k * R + o, m = (j + 0.5) * S, q = a + (side ? 1 : -1) * (ROAD.edge + 2), x = ew ? m : q, z = ew ? q : m, d = Math.hypot(x - c.x, z - c.z);
        if (count >= L.max || d > L.hi || d + S / 2 < L.lo || !(isCorn(x, z) || isCorn(ew ? x - S / 2 : x, ew ? z : z - S / 2) || isCorn(ew ? x + S / 2 : x, ew ? z : z + S / 2))) continue;
        sphere.center.set(x, terrainHeight(x, z) + 0.9, z); sphere.radius = S / 2 + 3;
        if (!frustum.intersectsSphere(sphere)) continue;
        L.data[count * 3] = ew ? j * S : a; L.data[count * 3 + 1] = ew ? a : j * S; L.data[count * 3 + 2] = ew * 4 + side; count++;
      }
    }
    L.geo.instanceCount = count; L.mesh.visible = count > 0; L.attr.needsUpdate = true;
  }
  function update(frustum) {
    const c = camera.position;
    for (const L of levels) {
      if (L.edge) { updateEdges(L, c, frustum); continue; }
      const S = L.size, n = Math.ceil(L.hi / S) + 1, cx = Math.floor(c.x / S), cz = Math.floor(c.z / S); let count = 0;
      for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
        const x = (cx + i) * S, z = (cz + j) * S, mx = x + S / 2, mz = z + S / 2;
        const dx = Math.max(Math.abs(mx - c.x) - S / 2, 0), dz = Math.max(Math.abs(mz - c.z) - S / 2, 0), d = Math.hypot(dx, dz);
        if (d > L.hi || count >= L.max || !hasCorn(x, z, S)) continue;
        if (L.lo > 0 && Math.hypot(Math.abs(mx - c.x) + S / 2, Math.abs(mz - c.z) + S / 2) < L.lo) continue;   // wholly inside the finer level
        if (roadDist(mx, mz) < 11 - S * 0.71) continue;                                                        // wholly on a road
        sphere.center.set(mx, terrainHeight(mx, mz) + 0.9, mz); sphere.radius = S * 0.72 + 1.8;
        if (!frustum.intersectsSphere(sphere)) continue;
        let k = count++; while (k > 0 && L.keys[k - 1] > d) { L.keys[k] = L.keys[k - 1]; L.ox[k] = L.ox[k - 1]; L.oz[k] = L.oz[k - 1]; k--; }
        L.keys[k] = d; L.ox[k] = x; L.oz[k] = z;
      }
      for (let k = 0; k < count; k++) {
        const x = L.ox[k], z = L.oz[k]; let yard = 0;
        for (const f of FARMS) if (Math.abs(f.x - x - S / 2) < S / 2 + f.r + 420 && Math.abs(f.z - z - S / 2) < S / 2 + f.r + 420) { yard = 1; break; }
        const head = L.head && roadDX((Math.floor(x / HCELL + 1e-4) + 0.5) * HCELL) < ROAD.edge + HEAD;
        L.data[k * 3] = x; L.data[k * 3 + 1] = z; L.data[k * 3 + 2] = yard + (head ? 2 : 0);
      }
      L.geo.instanceCount = count; L.mesh.visible = count > 0; L.attr.needsUpdate = true;
    }
  }
  return { update, setQuality, levels, atlas };
}

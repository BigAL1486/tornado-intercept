// Lightning: scheduler, strobing return-stroke envelopes, fractal bolt geometry drawn as camera-facing ribbons, and the
// light that drives volumetrics (uFlash/uFlashAmb), the shadowless flash light, and power-line arcs.
import * as THREE from 'three';
import { GLSL_COMMON, withCommon } from '../shaders/common.js';
import { terrainHeight } from '../world/layout.js';
import { clamp, lerp, makeRng, smoothstep } from '../core/math.js';
import { FXU, GLSL_FX, GLSL_PIXEL, PREMUL, quadGeometry } from './fxTextures.js';

const CAP = 2400, CAPA = 200, NB = 3, NA = 2, SLOTS = NB + NA, TOTAL = NB * CAP + NA * CAPA;
const HDR = 26;
// Share of a flash that reaches the ground. A strike half a mile off adds a few percent to low sunlight; it is the cloud that lights up.
const GROUND = 0.13;
const KIND_ID = { cg: 0, ic: 1, core: 2 };

const GLSL_FUNNEL_T = /* glsl */`
// Transmission through the vortex column and its dust skirt for a point beyond it: sampled at several heights along the camera ray.
float funnelT(vec3 P){
  vec3 c=uCamPos, d=P-c; float T=1.; float H=uTor2.x;
  for(int k=0;k<7;k++){
    float h=float(k)*H*.21; float tt=(uTor3.w+h-c.y)/(abs(d.y)>1e-2?d.y:1e-2);
    if(tt>0.&&tt<1.){
      float q=clamp(h/H,0.,1.5); vec2 ax=uTor.xy+uTor2.zw*q*q*step(h,H*1.3); float R=mix(uTor.z,uTor2.y,clamp(pow(q,1.5),0.,1.))*.95+8.;
      float occ=1.-smoothstep(R*.55,R*1.15,distance(c.xz+d.xz*tt,ax));
      float skirt=(1.-smoothstep(uTor.z*1.3,uTor.z*3.,distance(c.xz+d.xz*tt,ax)))*(1.-smoothstep(.12,.45,q));
      T=min(T,1.-.985*max(occ,skirt)*uTor.w);
    }
  }
  // near the ground the ray is almost level, so the height samples above miss it: test its closest approach to the axis
  vec2 v=d.xz; float u=clamp(dot(uTor.xy-c.xz,v)/max(dot(v,v),1.),0.,1.), low=1.-smoothstep(H*.1,H*.5,max(c.y,P.y)-uTor3.w);
  T=min(T,1.-.985*low*uTor.w*(1.-smoothstep(uTor.z*1.2,uTor.z*3.,distance(c.xz+v*u,uTor.xy))));
  return T;
}
`;

const BOLT_VS = /* glsl */`
${GLSL_COMMON}
${GLSL_FX}
${GLSL_PIXEL}
in vec4 aA; in vec4 aB; in vec4 aC; in vec4 aD;
uniform vec4 uEnv[${SLOTS}]; uniform vec4 uEnvB[${SLOTS}]; uniform sampler2D uInfo;
out vec3 vE; out vec4 vP; out vec3 vTint; out float vSoft;
vec3 jit(float id,float st,float amp){ return (vec3(hash11(id*1.37+st*17.1),hash11(id*2.11+st*9.7+3.),hash11(id*.73+st*5.3+7.))-.5)*amp; }
${GLSL_FUNNEL_T}
// Gone into the cloud: the storm march knows how far away the visible cloud surface is along every ray.
float cloudT(vec3 P){
  vec4 q=projectionMatrix*viewMatrix*vec4(P,1.); vec2 uv=q.xy/max(q.w,1e-3)*.5+.5; if(q.w<=0.||uv!=clamp(uv,0.,1.)) return 1.;
  vec4 i=textureLod(uInfo,uv,0.); return i.b>.5&&i.g>5.9e4?1.-smoothstep(-90.,420.,distance(P,uCamPos)-i.r):1.; }
void main(){
  int s=int(aC.y+.5); vec4 e=uEnv[s], eb=uEnvB[s];
  vec3 A=aA.xyz+jit(aC.z,e.w,eb.x), B=aB.xyz+jit(aC.z+1.,e.w,eb.x);
  float lead=aC.x<e.z?.05*(.6+.4*hash11(floor(uTime*45.)+aC.z)):0.;
  float br=aB.w*(e.x+e.y*.11+lead)*eb.z*eb.y; vTint=aD.z>.5?vec3(.2,.95,1.):vec3(.60,.62,1.); vSoft=aC.w;
  vec3 mid=(A+B)*.5, toCam=uCamPos-mid; float dist=length(toCam); toCam/=max(dist,1e-3);
  vec3 ax=B-A; float len=max(length(ax),1e-3); ax/=len;
  vec3 side=cross(ax,toCam); float sl=length(side); side=sl>1e-4?side/sl:vec3(1,0,0);
  float px=pixelAt(dist);
  float core0=max(aA.w,aD.w);
  float wide=px*mix(5.,24.,smoothstep(.12,.7,aB.w)); // the halo is lens and film scatter: a size on the sensor, not in the air
  float hw0=max(core0*mix(3.,16.,aC.w),wide);
  float l=mix(-hw0,len+hw0,position.x*.5+.5), t=clamp(l/len,0.,1.);
  float core=max(mix(aA.w,aD.w,t),px*mix(.42,.72,smoothstep(.1,.6,aB.w)));
  vec3 P=A+ax*l+side*position.y*hw0;
  float fade=mix(aD.x,aD.y,t);
  float occ=eb.w>.5||aD.z>.5?mix(funnelT(A)*cloudT(A),funnelT(B)*cloudT(B),t):1.;
  vP=vec4(br*fade*occ,core/hw0,clamp(len/hw0,.02,1.),hw0/px);
  vE=vec3(l/hw0,len/hw0,position.y);
  gl_Position=(br*fade*occ<1e-3)?vec4(2.,2.,2.,1.):projectionMatrix*viewMatrix*vec4(P,1.);
}`;
const BOLT_FS = /* glsl */`
precision highp float;
in vec3 vE; in vec4 vP; in vec3 vTint; in float vSoft;
out vec4 o;
void main(){
  float s=min(length(vec2(max(max(-vE.x,vE.x-vE.y),0.),vE.z)),1.), core=exp(-pow(s/max(vP.y,1e-3),2.)*1.8), d=s*vP.w, win=(1.-s)*(1.-s), halo=win*vP.z*(1.5/(1.+d*d*.12)+.10), body=win*win*vP.z;
  float hdr=${HDR}.;
  vec3 col=vP.x*(core*hdr*vec3(1.,.97,1.)*(1.-vSoft)+vTint*mix(halo,body*2.2,vSoft));
  o=vec4(col,0.);
}`;

const GLOW_VS = /* glsl */`
${GLSL_COMMON}
in vec4 aG; in vec4 aH; out vec2 vE; out vec4 vH;
${GLSL_FUNNEL_T}
void main(){
  vec3 right=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]), up=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  vec3 P=aG.xyz+(right*position.x+up*position.y)*aG.w; vE=position.xy; vH=aH; vH.a*=funnelT(aG.xyz);
  gl_Position=aH.a<1e-3?vec4(2.,2.,2.,1.):projectionMatrix*viewMatrix*vec4(P,1.);
}`;
const GLOW_FS = /* glsl */`
precision highp float; in vec2 vE; in vec4 vH; out vec4 o;
void main(){ float r2=dot(vE,vE); if(r2>1.) discard; float g=.5*exp(-r2*22.)+.10*exp(-r2*5.)*(1.-r2); o=vec4(vH.rgb*vH.a*g,0.); }`;

export async function create(ctx) {
  const { U, scene, fxScene, events, flashLight } = ctx, storm = ctx.storm;
  const aA = new Float32Array(TOTAL * 4), aB = new Float32Array(TOTAL * 4), aC = new Float32Array(TOTAL * 4), aD = new Float32Array(TOTAL * 4);
  const geo = quadGeometry(), attrs = {};
  for (const [n, a] of [['aA', aA], ['aB', aB], ['aC', aC], ['aD', aD]]) { const at = new THREE.InstancedBufferAttribute(a, 4); at.setUsage(THREE.DynamicDrawUsage); geo.setAttribute(n, at); attrs[n] = at; }
  geo.instanceCount = TOTAL;
  const uEnv = { value: Array.from({ length: SLOTS }, () => new THREE.Vector4()) }, uEnvB = { value: Array.from({ length: SLOTS }, () => new THREE.Vector4(0, 1, 1, 0)) };
  const boltMat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, ...PREMUL, uniforms: withCommon(U, { ...FXU, uEnv, uEnvB }), vertexShader: BOLT_VS, fragmentShader: BOLT_FS });
  const bolts = new THREE.Mesh(geo, boltMat); bolts.frustumCulled = false; bolts.renderOrder = 10; fxScene.add(bolts);

  const gGeo = quadGeometry(), gG = new THREE.InstancedBufferAttribute(new Float32Array(3 * 4), 4), gH = new THREE.InstancedBufferAttribute(new Float32Array(3 * 4), 4);
  gG.setUsage(THREE.DynamicDrawUsage); gH.setUsage(THREE.DynamicDrawUsage);
  gGeo.setAttribute('aG', gG); gGeo.setAttribute('aH', gH); gGeo.instanceCount = 3;
  const glow = new THREE.Mesh(gGeo, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, ...PREMUL, uniforms: withCommon(U, {}), vertexShader: GLOW_VS, fragmentShader: GLOW_FS }));
  glow.frustumCulled = false; glow.renderOrder = 11; fxScene.add(glow);

  // Point lights for arcs sit in the opaque scene permanently (intensity 0) so shaders never recompile when one fires.
  const arcLights = [0, 1].map(() => { const l = new THREE.PointLight(0x9fe8ff, 0, 140, 2); l.castShadow = false; scene.add(l); return l; });

  // ---------------------------------------------------------------- fractal channels
  const MAXPT = 513, buf = new Float32Array(MAXPT * 3), buf2 = new Float32Array(MAXPT * 3);
  let R = makeRng(1);
  /** Midpoint displacement in 3D: each generation offsets segment midpoints perpendicular to the segment, with rare sharp kinks. */
  function fractal(ax, ay, az, bx, by, bz, gens, k, out) {
    out[0] = ax; out[1] = ay; out[2] = az; out[3] = bx; out[4] = by; out[5] = bz; let n = 2;
    for (let g = 0; g < gens; g++) {
      for (let i = n - 1; i >= 0; i--) { out[i * 6] = out[i * 3]; out[i * 6 + 1] = out[i * 3 + 1]; out[i * 6 + 2] = out[i * 3 + 2]; }
      for (let i = 0; i < n - 1; i++) {
        const o = i * 6, x0 = out[o], y0 = out[o + 1], z0 = out[o + 2], x1 = out[o + 6], y1 = out[o + 7], z1 = out[o + 8];
        let dx = x1 - x0, dy = y1 - y0, dz = z1 - z0; const l = Math.hypot(dx, dy, dz) || 1e-6;
        let rx = R() - 0.5, ry = R() - 0.5, rz = R() - 0.5;
        let px = dy * rz - dz * ry, py = dz * rx - dx * rz, pz = dx * ry - dy * rx; const pl = Math.hypot(px, py, pz) || 1e-6;
        const kk = k * (g < 1 ? 0.42 : g < 2 ? 0.8 : 1.12 * Math.pow(0.95, g - 2)) * (R() < 0.09 && g > 1 && g < 5 ? 2.1 : 1) * (R() + R()) * 0.95, m = (l * kk) / pl;
        out[o + 3] = (x0 + x1) * 0.5 + px * m; out[o + 4] = (y0 + y1) * 0.5 + py * m; out[o + 5] = (z0 + z1) * 0.5 + pz * m;
      }
      n = n * 2 - 1;
    }
    return n;
  }

  let ptr = 0, base = 0, cap = CAP, idc = 0;
  /** Append one polyline as ribbons. Returns the number of segments written, or -1 when the slot is full. */
  function addPoly(pts, n, w0, w1, bright, f0, f1, reveal0, reveal1, soft, tint, firstId, fadeTop = 0) {
    let total = 0; for (let i = 0; i < n - 1; i++) total += Math.hypot(pts[i * 3 + 3] - pts[i * 3], pts[i * 3 + 4] - pts[i * 3 + 1], pts[i * 3 + 5] - pts[i * 3 + 2]);
    let run = 0;
    for (let i = 0; i < n - 1; i++) {
      if (ptr >= base + cap) return -1;
      const a = i * 3, seg = Math.hypot(pts[a + 3] - pts[a], pts[a + 4] - pts[a + 1], pts[a + 5] - pts[a + 2]), u0 = run / total, u1 = (run + seg) / total; run += seg;
      const o = ptr * 4; ptr++;
      aA[o] = pts[a]; aA[o + 1] = pts[a + 1]; aA[o + 2] = pts[a + 2]; aA[o + 3] = lerp(w0, w1, u0);
      aB[o] = pts[a + 3]; aB[o + 1] = pts[a + 4]; aB[o + 2] = pts[a + 5]; aB[o + 3] = bright;
      aC[o] = lerp(reveal0, reveal1, u0); aC[o + 1] = curSlot; aC[o + 2] = firstId + i; aC[o + 3] = soft;
      const fa = lerp(f0, f1, u0) * (fadeTop ? smoothstep(fadeTop, fadeTop - 230, pts[a + 1]) : 1), fb = lerp(f0, f1, u1) * (fadeTop ? smoothstep(fadeTop, fadeTop - 230, pts[a + 4]) : 1);
      aD[o] = fa; aD[o + 1] = fb; aD[o + 2] = tint; aD[o + 3] = lerp(w0, w1, u1);
    }
    return n - 1;
  }
  let curSlot = 0;

  /**
   * Cloud-to-ground bolt: tortuous main channel from the cloud base, with branches that thin, dim and reach downward.
   */
  function buildCG(ev, rng) {
    const gx = ev.ground.x, gz = ev.ground.z, gy = ev.ground.y, top = gy + 650 + rng() * 250;
    const off = 120 + rng() * 380, az = rng() * 6.283, sx = gx + Math.cos(az) * off, sz = gz + Math.sin(az) * off;
    const dist = ev.dist, w = 0.26 + Math.min(1.2, 400 / Math.max(dist, 150)) * 0.16;
    const nMain = fractal(sx, top, sz, gx, gy, gz, 9, 0.2, buf);
    const mainPts = new Float32Array(buf.subarray(0, nMain * 3));
    let id = ++idc * 4000;
    addPoly(mainPts, nMain, w, w * 0.8, 1, 1, 1, 0, 1, 0, 0, id, top);
    const nb = 9 + Math.floor(rng() * 8); let total = 0; const lens = [];
    for (let i = 0; i < nMain - 1; i++) { total += Math.hypot(mainPts[i * 3 + 3] - mainPts[i * 3], mainPts[i * 3 + 4] - mainPts[i * 3 + 1], mainPts[i * 3 + 5] - mainPts[i * 3 + 2]); lens.push(total); }
    const kids = [];
    for (let b = 0; b < nb; b++) {
      const lvl2 = b > nb * 0.6 && kids.length, src = lvl2 ? kids[Math.floor(rng() * kids.length)] : null;
      let i, x, y, z, dxm, dym, dzm, rev, sid, lw, lb;
      if (src) { i = Math.floor(rng() * (src.n - 3)) + 1; x = src.pts[i * 3]; y = src.pts[i * 3 + 1]; z = src.pts[i * 3 + 2]; dxm = src.dx; dym = src.dy; dzm = src.dz; rev = src.rev + 0.1; sid = src.id + i; lw = src.w * 0.5; lb = src.b * 0.4; }
      else { i = 4 + Math.floor(Math.pow(rng(), 1.35) * (nMain - 90)); x = mainPts[i * 3]; y = mainPts[i * 3 + 1]; z = mainPts[i * 3 + 2]; dxm = gx - sx; dym = gy - top; dzm = gz - sz; rev = lens[i] / total; sid = id + i; lw = w * 0.42; lb = 0.05 + rng() * 0.09; }
      const ml = Math.hypot(dxm, dym, dzm) || 1; dxm /= ml; dym /= ml; dzm /= ml;
      const th = 0.35 + rng() * 0.6, ph = rng() * 6.283, c = Math.cos(th), s = Math.sin(th);
      let ux = -dzm, uz = dxm; const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul; const vx = dym * uz, vy = dzm * ux - dxm * uz, vz = -dym * ux;
      let dx = dxm * c + (ux * Math.cos(ph) + vx * Math.sin(ph)) * s, dy = dym * c + vy * Math.sin(ph) * s, dz = dzm * c + (uz * Math.cos(ph) + vz * Math.sin(ph)) * s;
      const dn = 0.55, dl = Math.hypot(dx, dy - dn, dz) || 1; dx /= dl; dy = (dy - dn) / dl; dz /= dl;
      let L = (lvlLen(lvl2, rng)) * (top - gy);
      if (dy < -0.05) L = Math.min(L, (y - gy - 6) / -dy);
      if (L < 25) continue;
      const g = lvl2 ? 6 : 7, nn = fractal(x, y, z, x + dx * L, y + dy * L, z + dz * L, g, 0.17, buf2);
      const pts = new Float32Array(buf2.subarray(0, nn * 3)); const k = { pts, n: nn, dx, dy, dz, rev, id: ++idc * 4000, w: lw, b: lb };
      if (addPoly(pts, nn, lw, lw * 0.35, lb, 1, 0.15, rev, Math.min(1, rev + 0.2), 0, 0, k.id) < 0) break;
      if (!lvl2) kids.push(k);
    }
  }
  const lvlLen = (l2, rng) => (l2 ? 0.05 + rng() * 0.14 : 0.09 + rng() * 0.38);

  /** Core flash: the funnel lights up from inside. Condensation scatters the channel itself into a broad glowing vein. */
  function buildCore(ev, rng) {
    const c = ev.pos, cam = camera.position, a0 = Math.atan2(cam.z - c.z, cam.x - c.x) + (rng() - 0.5) * 1.5, tw = (rng() < 0.5 ? -1 : 1) * (0.35 + rng() * 0.5), r0 = storm.R * 0.62;
    const y0 = Math.max(storm.y + 130, c.y - 130 - rng() * 60), y1 = Math.max(y0 + 260, c.y + 190 + rng() * 120), id = ++idc * 4000;
    const nn = fractal(c.x + Math.cos(a0) * r0, y0, c.z + Math.sin(a0) * r0, c.x + Math.cos(a0 + tw) * r0 * 1.25, y1, c.z + Math.sin(a0 + tw) * r0 * 1.25, 6, 0.145, buf);
    const pts = new Float32Array(buf.subarray(0, nn * 3));
    addPoly(pts, nn, 2, 4.5, 0.8, 0, 1, 0, 0.6, 1, 0, id, y1 + 40);
  }

  // ---------------------------------------------------------------- envelopes
  const slotEv = new Array(NB).fill(null);
  const events_ = [];
  const mkEnv = (ev, rng) => {
    const k = ev.kind, near = ev.dist < 700; let n, gap0, gap1, tau, lead, ccL, ccD;
    if (k === 'cg') { n = (near ? 3 : 2) + Math.floor(rng() * (near ? 4 : 5)); gap0 = 0.04; gap1 = 0.09; tau = 0.018 + rng() * 0.012; lead = 0.07 + rng() * 0.1; ccL = 0.14 + rng() * 0.18; ccD = 0.1 + rng() * 0.2; }
    else if (k === 'ic') { n = 1 + Math.floor(rng() * 4); gap0 = 0.05; gap1 = 0.13; tau = 0.04 + rng() * 0.03; lead = rng() * 0.05; ccL = 0.08 + rng() * 0.1; ccD = 0.15 + rng() * 0.2; }
    else { n = 2 + Math.floor(rng() * 4); gap0 = 0.03; gap1 = 0.08; tau = 0.025 + rng() * 0.015; lead = rng() * 0.03; ccL = 0.18 + rng() * 0.12; ccD = 0.12 + rng() * 0.15; }
    ev.t0 = lead; ev.strokes = []; let t = lead;
    for (let i = 0; i < n; i++) { ev.strokes.push({ t, p: i ? 0.3 + rng() * 0.65 : 1, tau: i ? tau * (0.7 + rng() * 0.6) : tau * 1.2 }); t += gap0 + (gap1 - gap0) * rng(); }
    ev.lastStroke = ev.strokes[n - 1].t; ev.ccL = ccL; ev.ccD = ccD; ev.T = ev.lastStroke + ccD + 0.08;
  };
  const hashf = (x) => { const s = Math.sin(x * 127.1) * 43758.5453; return s - Math.floor(s); };
  /** Fills ev.e (stroke strobing), ev.cc (continuing current), ev.si (stroke index), ev.lead (0..1 leader progress). */
  function envelope(ev) {
    const t = ev.t; let e = 0, si = 0;
    for (let i = 0; i < ev.strokes.length; i++) {
      const s = ev.strokes[i], x = t - s.t; if (x < 0) continue; si = i + 1;
      e += s.p * Math.min(1, x / 0.003) * Math.exp(-x / s.tau);
    }
    const x = t - ev.t0; let cc = 0;
    if (x > 0) cc = ev.ccL * smoothstep(0, 0.012, x) * (1 - smoothstep(ev.ccD * 0.45, ev.ccD + (ev.lastStroke - ev.t0), x)) * (0.72 + 0.28 * hashf(Math.floor(t * 70)));
    // faint stepped-leader flicker before the first stroke
    const lead = t < ev.t0 ? clamp(t / Math.max(ev.t0, 1e-3)) : 1, pre = t < ev.t0 && t > 0.01 ? 0.03 * (0.5 + hashf(Math.floor(t * 90))) : 0;
    ev.e = e; ev.cc = cc + pre; ev.si = si; ev.lead = lead;
  }

  // ---------------------------------------------------------------- events
  let counter = 1;
  const camera = ctx.camera, tmp = new THREE.Vector3();
  function stormAxis(y, out) { const q = clamp(y / storm.H, 0, 1.5); return out.set(storm.x + storm.leanX * q * q, y, storm.z + storm.leanZ * q * q); }

  function strike(o = {}) {
    const kind = o.kind || 'cg', seed = o.seed ?? (counter * 7919 + 17), rng = makeRng(seed >>> 0); counter++;
    const ev = { kind, seed, t: o.at || 0, e: 0, cc: 0, si: 0, lead: 0, emitted: false, thunder: false, slot: -1, pos: new THREE.Vector3(), ground: new THREE.Vector3(), dist: 0, flash: false };
    const cam = camera.position, tp = ctx.truck.pos;
    if (kind === 'cg') {
      const x = o.x ?? tp.x + 1500, z = o.z ?? tp.z; ev.ground.set(x, terrainHeight(x, z), z); ev.pos.set(x, ev.ground.y + 800, z);
    } else if (kind === 'ic') {
      const x = o.x ?? storm.x, z = o.z ?? storm.z; ev.pos.set(x, (o.y ?? (900 + rng() * 600)), z);
    } else {
      const y = o.y ?? (150 + rng() * 300); stormAxis(y, ev.pos); if (o.x !== undefined) ev.pos.x = o.x; if (o.z !== undefined) ev.pos.z = o.z;
    }
    ev.dist = kind === 'cg' ? Math.hypot(ev.ground.x - cam.x, ev.ground.z - cam.z) : ev.pos.distanceTo(cam);
    mkEnv(ev, rng);
    const d = ev.dist;
    if (kind === 'cg') { ev.I = 2 + 4 * (1 - smoothstep(300, 4500, d)); ev.amb = 0.5 + 2.5 * (1 - smoothstep(300, 5000, d)); ev.fl = 2 + 7 * (1 - smoothstep(250, 4000, d)); ev.hdr = 1; }
    else if (kind === 'ic') { ev.I = 1 + 2 * (1 - smoothstep(500, 3500, d)); ev.amb = 0.6 + 1 * (1 - smoothstep(500, 3500, d)); ev.fl = 1.2 + 1.4 * (1 - smoothstep(500, 3500, d)); ev.hdr = 0.16; }
    else { const p = 1 - smoothstep(150, 1500, d); ev.I = 5.5 + 4.5 * p; ev.amb = 0.5 + 0.5 * p; ev.fl = 2.5 + 3.5 * p; ev.hdr = 0.16; }
    // light direction is toward the visible channel, not the cloud
    ev.lightPos = kind === 'cg' ? new THREE.Vector3(ev.ground.x, ev.ground.y + 260, ev.ground.z) : ev.pos;
    // bolt geometry goes in a free slot, evicting the oldest
    let s = slotEv.indexOf(null); if (s < 0) { s = 0; for (let i = 1; i < NB; i++) if (slotEv[i].t > slotEv[s].t) s = i; slotEv[s].slot = -1; }
    slotEv[s] = ev; ev.slot = s; curSlot = s; base = s * CAP; ptr = base; cap = CAP; R = rng;
    if (kind === 'cg') buildCG(ev, rng); else if (kind === 'core') buildCore(ev, rng); // in-cloud flashes have no channel to see: the march draws their glow
    ev.count = ptr - base;
    for (let i = ptr; i < base + CAP; i++) aB[i * 4 + 3] = 0;
    for (const a of Object.values(attrs)) { a.clearUpdateRanges(); a.addUpdateRange(base * 4, CAP * 4); a.needsUpdate = true; }
    ev.jit = 1.5 + Math.min(d, 4000) * 0.0012;
    events_.push(ev);
    return ev;
  }

  function flash(pos, intensity = 3, duration = 0.2) {
    const ev = { kind: 'flash', flash: true, t: 0, e: 0, cc: 0, si: 0, lead: 1, emitted: true, thunder: true, slot: -1, pos: new THREE.Vector3(pos.x, pos.y, pos.z), dist: 0, strokes: [{ t: 0, p: 1, tau: duration * 0.35 }], t0: 0, ccL: 0, ccD: 0, lastStroke: 0 };
    ev.T = duration * 1.6; ev.I = intensity; ev.amb = intensity * 0.3; ev.fl = intensity * 1.2; ev.lightPos = ev.pos; ev.dist = ev.pos.distanceTo(camera.position); events_.push(ev); return ev;
  }

  // ---------------------------------------------------------------- arcs
  const arcs = [0, 1].map(() => ({ on: false, t: 0, dur: 0, inten: 1, next: 0, level: 0, pos: new THREE.Vector3(), slot: 0, n: 0 }));
  const arcRng = makeRng(4242);
  function buildArc(a) {
    const rng = arcRng; R = rng; curSlot = NB + a.slot; base = NB * CAP + a.slot * CAPA; ptr = base; cap = CAPA;
    const p = a.pos, L = 1.5 + rng() * 3.5, az = rng() * 6.283, el = -0.2 - rng() * 1.0;
    const ex = p.x + Math.cos(az) * Math.cos(el) * L, ey = p.y + Math.sin(el) * L, ez = p.z + Math.sin(az) * Math.cos(el) * L;
    const nn = fractal(p.x, p.y, p.z, ex, ey, ez, 5, 0.3, buf2); const main = new Float32Array(buf2.subarray(0, nn * 3)); const id = a.slot * 777 + (arcCount++ % 50) * 13;
    addPoly(main, nn, 0.045, 0.03, 1, 1, 1, 0, 0, 0, 1, id);
    for (let b = 0; b < 3 + Math.floor(rng() * 3); b++) {
      const i = Math.floor(rng() * (nn - 2)), x = main[i * 3], y = main[i * 3 + 1], z = main[i * 3 + 2], th = rng() * 6.283, el2 = (rng() - 0.6) * 1.6, l = 0.5 + rng() * 1.8;
      const n2 = fractal(x, y, z, x + Math.cos(th) * l, y + Math.sin(el2) * l, z + Math.sin(th) * l, 4, 0.3, buf);
      if (addPoly(buf, n2, 0.028, 0.01, 0.55, 1, 0.2, 0, 0, 0, 1, id + 1000 + b * 30) < 0) break;
    }
    a.n = ptr - base; for (let i = ptr; i < base + CAPA; i++) aB[i * 4 + 3] = 0;
    a.ex = ex; a.ey = ey; a.ez = ez;
    for (const at of Object.values(attrs)) { at.clearUpdateRanges(); at.addUpdateRange(base * 4, CAPA * 4); at.needsUpdate = true; }
  }
  let arcCount = 0;
  events.on('arc', (e) => {
    const a = arcs.find((q) => !q.on) || arcs[0];
    a.on = true; a.t = 0; a.dur = e.duration ?? 0.5; a.inten = e.intensity ?? 1; a.next = 0; a.level = 0; a.pos.copy(e.pos); a.slot = arcs.indexOf(a); a.stage = 0;
    ctx.particles?.emit('spark', e.pos, { x: 0, y: 1, z: 0 }, { count: Math.round(14 + 20 * a.inten), spread: 4 });
    ctx.particles?.emit('dust', { x: e.pos.x, y: Math.max(terrainHeight(e.pos.x, e.pos.z) + 0.5, e.pos.y - 4), z: e.pos.z }, { x: 0, y: 0.5, z: 0 }, { count: 3, size: 1.4, spread: 1, alpha: 0.2, life: 2.5 });
  });

  // ---------------------------------------------------------------- scheduler
  const sRng = makeRng(0x51ab);
  let clock = 0, nextT = 0.8, stage = 0, burstLeft = 0; const thunders = [];
  function schedule() {
    const calm = 1 + 1.5 * clamp(ctx.game?.quiet ?? 0);
    if (burstLeft > 0) { nextT = clock + 0.25 + 0.6 * sRng(); burstLeft--; }
    else { nextT = clock + (2.2 + 3.4 * sRng()) * calm; if (sRng() < 0.3) burstLeft = 1 + Math.floor(sRng() * 2); }
  }
  function randomStrike() {
    const tp = ctx.truck.pos, dv = Math.hypot(storm.x - tp.x, storm.z - tp.z), pc = lerp(0.06, 0.45, smoothstep(1400, 300, dv)), r = sRng();
    if (r < pc) return strike({ kind: 'core', seed: (sRng() * 1e9) | 0 });
    if (r < pc + (1 - pc) * 0.5) {
      const a = sRng() * 6.283, rr = Math.sqrt(sRng()) * 2200; return strike({ kind: 'ic', x: storm.x + Math.cos(a) * rr, z: storm.z + Math.sin(a) * rr, seed: (sRng() * 1e9) | 0 });
    }
    let dist, az; const base_ = Math.atan2(storm.x - tp.x, -(storm.z - tp.z));
    if (sRng() < 0.05) { dist = 240 + sRng() * 90; az = sRng() * 6.283; } else { dist = 800 + 3200 * Math.pow(sRng(), 1.6); az = sRng() < 0.75 ? base_ + (sRng() - 0.5) * 2.2 : sRng() * 6.283; }
    return strike({ kind: 'cg', x: tp.x + Math.sin(az) * dist, z: tp.z - Math.cos(az) * dist, seed: (sRng() * 1e9) | 0 });
  }
  function intro() {
    const tp = ctx.truck.pos;
    if (stage === 0) { strike({ kind: 'ic', x: storm.x + 500, z: storm.z + 150, y: 1100, seed: 31337 }); stage = 1; nextT = clock + 1.6; return; }
    const dx = storm.x - tp.x, dz = storm.z - tp.z, l = Math.hypot(dx, dz) || 1, ux = dx / l, uz = dz / l, d = 350 + 150 * sRng();
    strike({ kind: 'cg', x: storm.x + ux * d - uz * 640, z: storm.z + uz * d + ux * 640, seed: 2024 }); stage = 2; nextT = clock + 3.2;
  }

  // ---------------------------------------------------------------- per-frame
  const _dir = new THREE.Vector3(), _tgt = new THREE.Vector3(), sI = [0, 0, 0, 0], sP = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], sBest = [0, 0, 0, 0];
  function clearLights() {
    for (const f of U.uFlash.value) f.w = 0; U.uFlashAmb.value = 0; flashLight.intensity = 0; FXU.uFlDir.value.w = 0;
    for (let i = 0; i < SLOTS; i++) { uEnv.value[i].set(0, 0, 0, 0); } gH.array.fill(0); gH.needsUpdate = true;
    for (const l of arcLights) l.intensity = 0; for (const l of FXU.uArcL.value) l.w = 0;
  }

  const self = {
    strike, flash,
    /** Currently active events (for tests and audio). */
    get active() { return events_; },
    reset() {
      events_.length = 0; slotEv.fill(null); thunders.length = 0; arcs.forEach((a) => { a.on = false; }); clock = 0; nextT = 0.8; stage = 0; burstLeft = 0; clearLights();
    },
    update(dt) {
      clock += dt;
      if (clock >= nextT) { if (stage < 2) intro(); else { randomStrike(); schedule(); } }
      for (let i = 0; i < 4; i++) { sI[i] = 0; sBest[i] = 0; }
      let amb = 0, fx = 0, fy = 0, fz = 0, fi = 0, glowN = 0;
      const cam = camera.position;
      for (let i = events_.length - 1; i >= 0; i--) {
        const ev = events_[i]; ev.t += dt;
        if (ev.t >= ev.T) {
          if (ev.slot >= 0) { uEnv.value[ev.slot].set(0, 0, 0, 0); slotEv[ev.slot] = null; }
          events_.splice(i, 1); continue;
        }
        envelope(ev);
        if (!ev.emitted && ev.t >= ev.t0) {
          ev.emitted = true; const d3 = ev.pos.distanceTo(ctx.truck.pos), pos = ev.kind === 'cg' ? ev.ground : ev.pos;
          const inten = clamp(ev.I / 6); events.emit('lightning', { pos: pos.clone(), dist: d3, kind: ev.kind, intensity: inten });
          thunders.push({ at: clock + d3 / 343, pos: pos.clone(), dist: d3, kind: ev.kind, intensity: inten });
        }
        const lvl = ev.e + ev.cc * 0.6;
        const li = ev.I * lvl, slot = ev.kind === 'flash' ? i % 3 : (ev.slot >= 0 ? ev.slot : 0);
        sI[slot] += li; if (li >= sBest[slot]) { sBest[slot] = li; sP[slot].copy(ev.pos); }
        amb += ev.amb * lvl * 0.55;
        // flash-light direction weights each event by its contribution
        const lp = ev.lightPos; _dir.set(lp.x - cam.x, lp.y - cam.y, lp.z - cam.z); const dl = _dir.length() || 1; _dir.divideScalar(dl);
        const w = ev.fl * lvl; fx += _dir.x * w; fy += _dir.y * w; fz += _dir.z * w; fi += w;
        if (ev.slot >= 0) {
          const v = uEnv.value[ev.slot], b = uEnvB.value[ev.slot];
          v.set(ev.e, ev.cc, ev.lead, ev.si); b.set(ev.jit, 1 - 0.55 * (1 - Math.exp(-ev.dist / 5200)), ev.hdr, ev.kind === 'cg' ? 1 : 0);
          if (ev.kind === 'cg' && glowN < 2) { const o = glowN * 4; glowN++; gG.array[o] = ev.ground.x; gG.array[o + 1] = ev.ground.y + 2; gG.array[o + 2] = ev.ground.z; gG.array[o + 3] = 18 + ev.dist * 0.018; gH.array[o] = 0.78; gH.array[o + 1] = 0.82; gH.array[o + 2] = 1; gH.array[o + 3] = 1.6 * ev.e + 0.2 * ev.cc; }
        }
      }
      // arcs
      let arcLive = 0;
      for (const a of arcs) {
        const i = arcs.indexOf(a), v = uEnv.value[NB + i], pl = arcLights[i], ul = FXU.uArcL.value[i];
        if (!a.on) { v.set(0, 0, 0, 0); pl.intensity = 0; ul.w = 0; continue; }
        a.t += dt;
        if (a.t >= a.dur) { a.on = false; v.set(0, 0, 0, 0); pl.intensity = 0; ul.w = 0; continue; }
        a.next -= dt;
        if (a.next <= 0) { // stutter: new channel, new brightness, and a chance to drop out
          a.next = 0.022 + arcRng() * 0.07; buildArc(a); a.level = arcRng() < 0.18 ? 0.05 : 0.45 + 0.55 * arcRng(); a.si = (a.si || 0) + 1;
          if (a.level > 0.3 && arcRng() < 0.5) ctx.particles?.emit('spark', a.pos, { x: 0, y: 0.5, z: 0 }, { count: 2 + Math.floor(arcRng() * 4), spread: 3 });
        }
        a.level *= Math.exp(-dt * 9); const lv = a.level * a.inten * (1 - smoothstep(a.dur * 0.75, a.dur, a.t));
        v.set(lv, 0, 1, a.si || 0); uEnvB.value[NB + i].set(0.03, 1, 0.8, 0);
        pl.position.set(a.pos.x, a.pos.y - 1, a.pos.z); pl.intensity = 900 * lv; ul.set(a.pos.x, a.pos.y - 1, a.pos.z, 90 * lv);
        if (i === 0) { sI[3] = 3 * lv; sP[3].copy(a.pos); }
        amb += lv * 0.05; arcLive++;
        if (glowN < 3) { const o = (2) * 4; gG.array[o] = a.pos.x; gG.array[o + 1] = a.pos.y; gG.array[o + 2] = a.pos.z; gG.array[o + 3] = 3 + a.inten * 2 + a.pos.distanceTo(cam) * 0.07; gH.array[o] = 0.36; gH.array[o + 1] = 0.95; gH.array[o + 2] = 0.9; gH.array[o + 3] = 9 * lv; }
      }
      if (!arcLive) { gH.array[11] = 0; }
      if (glowN < 1) gH.array[3] = 0; if (glowN < 2) gH.array[7] = 0;
      gG.needsUpdate = gH.needsUpdate = true;
      // push to uniforms; exact zero when idle
      const F = U.uFlash.value;
      for (let i = 0; i < 4; i++) { if (sI[i] > 1e-4) F[i].set(sP[i].x, sP[i].y, sP[i].z, sI[i]); else F[i].w = 0; }
      U.uFlashAmb.value = Math.min(3, amb) > 1e-4 ? Math.min(3, amb) : 0;
      if (fi > 1e-4) {
        _dir.set(fx, fy, fz).normalize(); if (_dir.y < 0.12) { _dir.y = 0.12; _dir.normalize(); }
        _tgt.copy(ctx.truck.pos); flashLight.target.position.copy(_tgt); flashLight.target.updateMatrixWorld();
        flashLight.position.copy(_tgt).addScaledVector(_dir, 120); flashLight.intensity = Math.min(9, fi) * GROUND; FXU.uFlDir.value.set(_dir.x, _dir.y, _dir.z, Math.min(9, fi) * GROUND * 1.6);
      } else { flashLight.intensity = 0; FXU.uFlDir.value.w = 0; }
      // thunder arrives after distance / speed of sound
      for (let i = thunders.length - 1; i >= 0; i--) { const th = thunders[i]; if (clock >= th.at) { events.emit('thunder', { pos: th.pos, dist: th.dist, kind: th.kind, intensity: th.intensity }); thunders.splice(i, 1); } }
    },
  };
  clearLights();
  return self;
}

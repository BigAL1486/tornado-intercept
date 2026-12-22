// Raymarched supercell sky: storm deck, wedge tornado, dust, rain curtains and all aerial perspective.
// Passes per frame: storm map A/B (2D structure) -> march at half resolution, each sample nudged inside its pixel ->
//   (a) temporal resolve at half resolution, used for the haze over geometry
//   (b) temporal upsampling of the sky to full resolution, used as the scene background
import * as THREE from 'three';
import { blit, fsMaterial } from './bake.js';
import { getNoise3D } from './noise3d.js';
import { GLSL_COMMON, GLSL_UNIFORMS, GLSL_NOISE, GLSL_LIGHT, withCommon } from '../shaders/common.js';
import { MAP_COMMON, MAP_A, MAP_B } from '../shaders/stormMap.js';
import { STORM_GLSL } from '../shaders/storm.js';
import { makeRng, smoothstep, TAU } from '../core/math.js';

const HEAD = /* glsl */`precision highp float; precision highp sampler3D; in vec2 vUv;\n`;
const HF = THREE.HalfFloatType;

const MARCH = HEAD + /* glsl */`layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;
${GLSL_COMMON}${MAP_COMMON}${STORM_GLSL}
uniform sampler2D uSceneDepth; uniform mat4 uInvVP; uniform vec3 uJit; uniform vec2 uSub2, uVolPx;
float ign(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715)))); }
void main(){
  // nearest depth of the full-resolution pixels this one covers, so thin foreground objects always own a sample
  ivec2 b=ivec2(floor(vUv*uRes-.5)), mx=ivec2(uRes)-1; float z=1.;
  for(int k=0;k<4;k++) z=min(z,texelFetch(uSceneDepth,clamp(b+ivec2(k&1,k>>1),ivec2(0),mx),0).r);
  vec2 uv=vUv; if(z>=1.) uv+=uSub2*uVolPx;          // only sky samples wander inside their pixel; the upsampler knows where they landed
  vec4 a=uInvVP*vec4(uv*2.-1.,1.,1.); vec3 rd=normalize(a.xyz/a.w-uCamPos);
  float ts=-1., vz=6e4;
  if(z<1.){ vec4 p=uInvVP*vec4(vUv*2.-1.,z*2.-1.,1.); ts=distance(p.xyz/p.w,uCamPos); float n=uNearFar.x,f=uNearFar.y; vz=min(n*f/(f-z*(f-n)),5.5e4); }
  vec2 info; vec4 c=stormRay(uCamPos,rd,ts,fract(ign(gl_FragCoord.xy+uJit.yz)+uJit.x),info);
  if(!(dot(c,vec4(1.))<1e9)) c=vec4(0.,0.,0.,ts<0.?0.:1.);
  o0=max(c,0.); o1=vec4(info.x,vz,info.y,1.);
}`;

// Where this piece of cloud was a frame ago: carried with the storm, turned by the mesocyclone or the vortex, lifted by the updraft.
// Without it the spinning funnel's own detail is averaged away by the accumulation.
const REPROJ = /* glsl */`
uniform mat4 uInvVP, uPrevVP; uniform vec3 uCamPos, uShift; uniform float uStep; uniform vec4 uTor;
vec3 reproject(vec2 uv0,float dist,float kind){
  vec4 a=uInvVP*vec4(uv0*2.-1.,1.,1.); vec3 wp=uCamPos+normalize(a.xyz/a.w-uCamPos)*dist;
  if(kind>.01){ vec2 rel=wp.xz-uTor.xy; float k=clamp(kind-1.,0.,1.), on=min(kind,1.);
    wp.xz=uTor.xy+rot(rel,mix(mesoOmega(dot(rel,rel)),OM_TOR,k)*uStep*on)-uShift.xz*on; wp.y-=26.*uStep*k; }
  vec4 q=uPrevVP*vec4(wp,1.); vec2 uv=q.xy/max(q.w,1e-4)*.5+.5;
  return vec3(uv,step(1e-3,q.w)*step(0.,uv.x)*step(uv.x,1.)*step(0.,uv.y)*step(uv.y,1.)); }
`;

const RESOLVE = HEAD + /* glsl */`out vec4 o;
uniform sampler2D tCur, tInfo, tHist; uniform vec2 uPx; uniform float uAlpha, uClamp;
${MAP_COMMON}${REPROJ}
void main(){
  vec4 c=texture(tCur,vUv), inf=texture(tInfo,vUv); if(inf.g>5.9e4){ o=c; return; }
  vec4 m1=c, m2=c*c, mn=c, mx=c;
  // Statistics come only from texels at a similar depth: haze over a flying sheet must not count as plausible sky, nor haze over
  // a swaying branch as plausible horizon, or moving things drag ghosts of themselves across the storm.
  float n=1.;
  for(int i=0;i<9;i++){ if(i==4) continue; vec2 p=vUv+vec2(i%3-1,i/3-1)*uPx; if(abs(log2(texture(tInfo,p).g/inf.g))>.7) continue; vec4 s=texture(tCur,p); m1+=s; m2+=s*s; mn=min(mn,s); mx=max(mx,s); n+=1.; }
  m1/=n; m2/=n; vec4 sd=sqrt(max(m2-m1*m1,0.));
  c=mix(m1,c,smoothstep(.05,.2,dot(sd.rgb,vec3(1.))/(dot(m1.rgb,vec3(1.))+.02)+sd.a*2.));
  vec3 q=reproject(vUv,inf.r,inf.b);
  vec4 h=texture(tHist,clamp(q.xy,0.,1.));
  vec4 hc=clamp(h,max(mn,m1-1.3*sd),min(mx,m1+1.3*sd)); h=mix(h,hc,uClamp);
  if(!(dot(h,vec4(1.))<1e9)) { h=c; }
  o=max(mix(c,h,q.z*(1.-uAlpha)),0.);
}`;

// Full-resolution sky. Every frame each half-resolution sample lands somewhere new inside its pixel; gathered over a dozen or so
// frames they rebuild cloud detail at the full pixel grid. Alpha holds how many frames of history a pixel has.
const SKYUP = HEAD + /* glsl */`out vec4 o;
uniform sampler2D tCur, tInfo, tHist; uniform vec2 uPx, uSub2; uniform float uClamp, uMax, uReset;
${GLSL_NOISE}
uniform vec3 uSunDir; uniform float uFlashAmb;
${MAP_COMMON}${REPROJ}
vec3 enc(vec3 c){ return c/(1.+max(c.r,max(c.g,c.b))); }                 // averaging in a compressed space keeps the sun from smearing
vec3 dec(vec3 c){ return c/max(1.-max(c.r,max(c.g,c.b)),1e-3); }
vec4 hist(vec2 uv){ // Catmull-Rom, five fetches: repeated bilinear lookups would blur the sky whenever the camera moves
  vec2 sz=vec2(textureSize(tHist,0)), p=uv*sz, c=floor(p-.5)+.5, f=p-c;
  vec2 w0=f*(-.5+f*(1.-.5*f)), w1=1.+f*f*(-2.5+1.5*f), w2=f*(.5+f*(2.-1.5*f)), w3=f*f*(-.5+.5*f), w12=w1+w2;
  vec2 p0=(c-1.)/sz, p3=(c+2.)/sz, p12=(c+w2/w12)/sz;
  vec4 s=texture(tHist,vec2(p12.x,p0.y))*(w12.x*w0.y)+texture(tHist,vec2(p0.x,p12.y))*(w0.x*w12.y)+texture(tHist,p12)*(w12.x*w12.y)
        +texture(tHist,vec2(p3.x,p12.y))*(w3.x*w12.y)+texture(tHist,vec2(p12.x,p3.y))*(w12.x*w3.y);
  float w=w12.x*w0.y+w0.x*w12.y+w12.x*w12.y+w3.x*w12.y+w12.x*w3.y; return s/w; }
void main(){
  vec2 rp=vUv/uPx-.5; ivec2 ic=ivec2(floor(rp+.5)), mx=textureSize(tCur,0)-1;
  vec3 acc=vec3(0.), m1=vec3(0.), m2=vec3(0.); float ws=0., n=0., bw=0., dist=0., kind=0.;
  for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){
    ivec2 k=clamp(ic+ivec2(x,y),ivec2(0),mx); vec4 inf=texelFetch(tInfo,k,0); if(inf.g<5.9e4) continue;
    vec3 c=enc(texelFetch(tCur,k,0).rgb); vec2 d=vec2(k)+uSub2-rp; float w=exp(-dot(d,d)*2.6);
    // everything that steers the history fades in and out with position; anything decided per sample would show as squares
    vec2 e=vec2(k)-rp; float g=max(1.-e.x*e.x*.444,0.)*max(1.-e.y*e.y*.444,0.); g=g*g+1e-4;
    acc+=c*w; ws+=w; m1+=c*g; m2+=c*c*g; n+=g; dist+=g/max(inf.r,1.); kind+=g*inf.b; bw=max(bw,w); }
  if(n<=0.){ // hidden behind something solid: keep plausible sky here so silhouettes and uncovered areas blend with the right colour
    vec4 s=vec4(0.); for(float r=2.5;r<60.&&s.a<.5;r*=1.7) for(int k=0;k<8;k++){ float an=float(k)*.7854+r; ivec2 q=clamp(ic+ivec2(vec2(cos(an),sin(an))*r),ivec2(0),mx);
      if(texelFetch(tInfo,q,0).g>5.9e4) s+=vec4(enc(texelFetch(tCur,q,0).rgb),1.); }
    o=vec4(s.a>0.?s.rgb/s.a:enc(texture(tCur,vUv).rgb),0.); return; }
  vec3 cur=acc/ws; m1/=n; m2/=n; vec3 sd=sqrt(max(m2-m1*m1,0.)); dist=n/dist; kind/=n;
  vec3 q=reproject(vUv,dist,kind); vec4 h=hist(clamp(q.xy,0.,1.));
  if(!(dot(h,vec4(1.))<1e9)||q.z<.5||uReset>.5) h=vec4(cur,0.);
  // variance clip: lightning and disocclusions pull the history along within a frame or two
  vec3 a=m1-1.7*sd-.004, b=m1+1.7*sd+.004; vec3 hc=clamp(h.rgb,a,b);
  float off=length(hc-h.rgb)/(length(sd)+.01), age=clamp(h.a,0.,1.)*uMax*mix(1.,exp(-off*.8),uClamp); h.rgb=mix(h.rgb,hc,uClamp);
  float al=max(1./(age+1.),mix(.02,.13,bw*bw)*step(.5,uClamp));
  o=vec4(clamp(mix(h.rgb,cur,clamp(al,0.,1.)),0.,.9995),min((age+1.)/uMax,1.));
}`;

const ENV_FS = /* glsl */`precision highp float; precision highp sampler3D; in vec3 vDir; out vec4 o;
${GLSL_COMMON}${MAP_COMMON}${STORM_GLSL}
uniform vec3 uEnvPos;
void main(){ vec2 info; vec4 c=stormRay(uEnvPos,normalize(vDir),-1.,.5,info); o=vec4(min(max(c.rgb,0.),vec3(60.)),1.); }`;

const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };

export async function create(ctx) {
  const { U, renderer } = ctx;
  const noise = getNoise3D(renderer);
  let q = ctx.quality, t = 0, frame = 0, ri = 0, hi = 0, si = 0, needCut = true, raw = [], hist = [], sky = [];
  const mapRT = () => { const r = new THREE.WebGLRenderTarget(q.stormMap, q.stormMap, { type: HF, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }); r.texture.wrapS = r.texture.wrapT = THREE.ClampToEdgeWrapping; return r; };
  let mapA = mapRT(), mapB = mapRT();

  const inv = new THREE.Matrix4(), cur = new THREE.Matrix4(), prev = new THREE.Matrix4();
  const L = {
    tMapA: { value: mapA.texture }, tMapB: { value: mapB.texture }, tN: { value: noise.shape }, tD: { value: noise.detail },
    uRot: { value: new THREE.Vector4() },
    uSub: { value: [0, 1, 2, 3, 4].map(() => new THREE.Vector4()) }, uLook: { value: new THREE.Vector4(1, 1, 1, 1) },
    uInvVP: { value: inv }, uJit: { value: new THREE.Vector3() }, uSub2: { value: new THREE.Vector2() }, uVolPx: { value: new THREE.Vector2() },
    uMapT: { value: 0 }, uEnvPos: { value: new THREE.Vector3() },
  };
  const uni = withCommon(U, L);
  const defs = (k = 1) => ({ CLOUD_STEPS: Math.round(q.cloudSteps * k), RAIN_STEPS: Math.max(4, Math.round(q.rainSteps * k)) });
  const mMapA = fsMaterial(HEAD + 'out vec4 o;' + GLSL_UNIFORMS + GLSL_NOISE + MAP_COMMON + MAP_A, uni);
  const mMapB = fsMaterial(HEAD + 'out vec4 o;' + GLSL_UNIFORMS + MAP_COMMON + MAP_B, uni);
  const mMarch = fsMaterial(MARCH, uni, { defines: defs() });
  const re = { uInvVP: L.uInvVP, uPrevVP: { value: prev }, uCamPos: U.uCamPos, uShift: { value: new THREE.Vector3() }, uStep: { value: 0 }, uTor: U.uTor, uPx: L.uVolPx, uClamp: { value: 1 } };
  const mRes = fsMaterial(RESOLVE, { ...re, tCur: { value: null }, tInfo: { value: null }, tHist: { value: null }, uAlpha: { value: 0.1 } });
  const mSky = fsMaterial(SKYUP, { ...re, tCur: { value: null }, tInfo: { value: null }, tHist: { value: null }, uSub2: L.uSub2, uMax: { value: 28 }, uReset: { value: 1 }, uSunDir: U.uSunDir, uFlashAmb: U.uFlashAmb });

  // Sub-vortices form, orbit and die on their own clocks.
  let rng = makeRng(5);
  const subs = [0, 1, 2, 3, 4].map(() => ({}));
  const spawn = (s, warm) => { s.a = rng() * TAU; s.r = 0.6 + 0.42 * rng(); s.tw = 0.5 + 1.2 * rng(); s.om = 0.25 + 0.2 * rng(); s.life = 8 + rng() * 14; s.peak = 0.55 + 0.45 * rng(); s.t = warm ? rng() * s.life * 0.8 : -rng() * 3; };
  const seed = () => { rng = makeRng(5); subs.forEach((s) => spawn(s, true)); };
  seed();
  function animate(dt) {
    t += dt;
    subs.forEach((s, i) => {
      s.t += dt; s.a -= s.om * dt; if (s.t > s.life) spawn(s, false);
      const k = s.t < 0 ? 0 : s.peak * smoothstep(0, 2.5, s.t) * (1 - smoothstep(s.life - 3.5, s.life, s.t));
      L.uSub.value[i].set(s.a % TAU, s.r, k, s.tw);
    });
    L.uRot.value.set(t * 0.36, t * 0.040, t * 26 / 760, t * 0.0011);   // OM_TOR and OM_DECK in stormMap.js
    L.uMapT.value = t;
  }
  animate(0);

  // The storm map turns about one texel a second, so its two halves take turns: structure on even frames, light on odd ones.
  let mapK = 0;
  function maps(r, both) { if (both || ctx.params.fullmaps || !(mapK & 1)) blit(r, mMapA, mapA); if (both || ctx.params.fullmaps || mapK & 1) blit(r, mMapB, mapB); mapK++; }
  let envCube = null, envScene = null, envCam = null, envMat = null;

  const self = {
    w: 1, h: 1, texture: null, info: null, sky: null, look: L.uLook.value,
    resize(w, h) {
      [...raw, ...hist, ...sky].forEach((x) => x?.dispose());
      self.w = Math.max(1, Math.round(w * q.volScale)); self.h = Math.max(1, Math.round(h * q.volScale));
      const mk = (count, ww = self.w, hh = self.h) => new THREE.WebGLRenderTarget(ww, hh, { count, type: HF, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      raw = mk(2); raw.textures[1].minFilter = raw.textures[1].magFilter = THREE.NearestFilter; raw = [raw];
      hist = [mk(1), mk(1)]; sky = [mk(1, w, h), mk(1, w, h)];
      self.texture = hist[0].texture; self.info = raw[0].textures[1]; self.sky = sky[0].texture; needCut = true;
      L.uVolPx.value.set(1 / self.w, 1 / self.h);
    },
    /** cut: forget everything and gather eight samples now. extra: keep the history, but take this many samples at once. */
    render(r, camera, cut, extra = 0) {
      maps(r, cut || needCut);
      cur.copy(camera.projectionMatrix).multiply(camera.matrixWorldInverse); inv.copy(cur).invert();
      const fresh = cut || needCut, n = fresh ? 8 : extra || 1, s = ctx.storm, dt = ctx.time.dt;
      if (fresh) prev.copy(cur);
      re.uClamp.value = fresh ? 0 : 1;
      re.uShift.value.set(fresh ? 0 : s.vx * dt, 0, fresh ? 0 : s.vz * dt); re.uStep.value = fresh ? 0 : dt;
      for (let k = 0; k < n; k++) {
        // after a cut there is no history: take a few differently jittered samples at once instead of showing noise
        frame++; L.uJit.value.set((frame * 0.61803398875) % 1, (frame * 7919) % 257, (frame * 6151) % 263);
        const j = (frame % 16) + 1; L.uSub2.value.set(halton(j, 2) - 0.5, halton(j, 3) - 0.5);
        blit(r, mMarch, raw[0]);
        const c = raw[0].textures[0], i = raw[0].textures[1];
        const u = mRes.uniforms; u.tCur.value = c; u.tInfo.value = i; u.tHist.value = hist[hi].texture; u.uAlpha.value = fresh ? 1 / (k + 1) : 0.1;
        blit(r, mRes, hist[1 - hi]); hi = 1 - hi;
        const v = mSky.uniforms; v.tCur.value = c; v.tInfo.value = i; v.tHist.value = sky[si].texture;
        v.uReset.value = fresh && k === 0 ? 1 : 0;
        blit(r, mSky, sky[1 - si]); si = 1 - si;
        if (k === 0 && n > 1) { prev.copy(cur); re.uShift.value.set(0, 0, 0); re.uStep.value = 0; }   // the later samples follow in the same instant
      }
      prev.copy(cur); needCut = false;
      self.texture = hist[hi].texture; self.info = raw[0].textures[1]; self.sky = sky[si].texture;
    },
    /** HDR cube of the storm sky as seen from `pos`, with ground colour below the horizon, for image-based lighting. */
    renderEnv(r, pos) {
      if (!envCube) {
        envCube = new THREE.WebGLCubeRenderTarget(128, { type: HF });
        envMat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, side: THREE.BackSide, depthTest: false, depthWrite: false, uniforms: uni, defines: { ENV: 1, ...defs(0.6) },
          vertexShader: `out vec3 vDir; void main(){ vDir=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`, fragmentShader: ENV_FS });
        envScene = new THREE.Scene(); envScene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), envMat));
        envCam = new THREE.CubeCamera(0.1, 100, envCube);
      }
      maps(r, true);
      if (pos) L.uEnvPos.value.copy(pos); else L.uEnvPos.value.copy(U.uCamPos.value);
      envCam.update(r, envScene); return envCube.texture;
    },
    update(dt) { animate(dt); },
    setQuality(nq) {
      q = nq; mMarch.defines = defs(); mMarch.needsUpdate = true;
      if (envMat) { envMat.defines = { ENV: 1, ...defs(0.6) }; envMat.needsUpdate = true; }
      if (mapA.width !== q.stormMap) { mapA.dispose(); mapB.dispose(); mapA = mapRT(); mapB = mapRT(); L.tMapA.value = mapA.texture; L.tMapB.value = mapB.texture; }
    },
    reset() { t = 0; seed(); animate(0); needCut = true; },
  };
  return self;
}

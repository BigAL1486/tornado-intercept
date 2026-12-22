// Rain, ground splashes, road mist and hail. Everything falls through camera-wrapped volumes animated on the GPU; only hail
// impacts on the truck (hailHit events and bounce stones) are simulated on the CPU.
import * as THREE from 'three';
import { GLSL_COMMON, GLSL_DEPTH, withCommon } from '../shaders/common.js';
import { terrainHeight } from '../world/layout.js';
import { clamp, damp, makeRng, smoothstep } from '../core/math.js';
import { FXU, GLSL_FX, GLSL_PIXEL, PREMUL, getPuffAtlas, quadGeometry, updateFxCommon, resetFxCommon } from './fxTextures.js';

const BASE_RAIN = 13000, BASE_SPLASH = 1800, BASE_HAIL = 2600, N_HAIL_GROUND = 700, N_MIST = 56;

const RAIN_VS = /* glsl */`
${GLSL_COMMON}
${GLSL_FX}
${GLSL_PIXEL}
in vec4 aS; in vec2 aT;
uniform vec3 uBox, uVRain; uniform float uDens, uShutter, uGlass;
out vec4 vC; out vec2 vE;
void main(){
  int ly=int(aT.x+.5); float box=ly==0?uBox.x:ly==1?uBox.y:uBox.z; float la=ly==0?.8:ly==1?.6:.4;
  vec3 v=uVRain*(.88+.24*aT.y); v.y=uVRain.y*(.9+.2*aT.y);
  vec3 P0=(aS.xyz-.5)*box, P=P0+v*uTime;
  P=uCamPos+mod(P-uCamPos+box*.5,box)-box*.5;
  // gusty sheets: slow noise advected by the wind thins and thickens the rain
  float sheet=.55+.9*vnoise(P.xz*.012-uVRain.xz*uTime*.012)+.35*vnoise(P.xz*.05+uTime*.3);
  float vis=step(aS.w,uDens*sheet)*step(terrainHeight(P.xz)+.02,P.y);
  vec3 toCam=uCamPos-P; float d=length(toCam); toCam/=max(d,1e-3);
  vec3 rel=v-uCamVel*.9; float sp=length(rel); vec3 ax=sp>1e-3?rel/sp:vec3(0,-1,0);
  float px=pixelAt(d); float base=.0034*(.8+.5*aT.y); float w=min(max(base,px*1.05),px*2.6); float cover=clamp(base/w,.1,1.);
  // capped in angle as well as metres: a drop crossing right in front of the lens must not become a white bar
  float dn=clamp(uDens*1.6,0.,1.), rv=fract(sin(dot(aS.xyz,vec3(12.99,78.23,37.72)))*4375.85);   // (a few drops in light rain are short faint ticks, not scratches)
  float len=clamp(sp*uShutter*mix(.55,1.15,rv),px*2.2,min(.6,d*mix(.026,.07,dn)));
  vec3 side=cross(ax,toCam); float sl=length(side); side=sl>1e-3?side/sl:vec3(1,0,0);
  float t=position.x*.5+.5; vec3 wp=P-ax*len*(1.-t)+side*position.y*w*.5;
  vec3 rd=-toCam;
  vec3 col=hazeColor(rd)*.7+uSunCol*sunVis(P)/3.14159*.34*pow(max(dot(rd,uSunDir),0.),4.)+fxFlash(P,vec3(0,1,0))*1.3+vec3(.05,.058,.07);
  float hz=hazeAmount(d);
  float a=la*cover*(1.-.45*hz)*smoothstep(mix(1.2,4.,uGlass),mix(5.,11.,uGlass),d)*(1.-smoothstep(box*.34,box*.5,d))*(.10+.90*dn)*mix(.55,1.25,rv*rv);
  vC=vec4(col*(1.-hz*.5)+hazeColor(rd)*hz*.5,a); vE=vec2(t,position.y);
  gl_Position=(vis<.5||inCab(P))?vec4(2.,2.,2.,1.):projectionMatrix*viewMatrix*vec4(wp,1.);
}`;
const RAIN_FS = /* glsl */`
precision highp float; in vec4 vC; in vec2 vE; out vec4 o;
void main(){ float a=vC.a*(1.-vE.y*vE.y)*smoothstep(0.,.34,vE.x)*smoothstep(1.,.80,vE.x); o=vec4(vC.rgb*a,a); }`;

const SPLASH_VS = /* glsl */`
${GLSL_COMMON}
${GLSL_FX}
in vec4 aS; uniform float uBoxS, uDens, uRate;
out vec3 vE; out vec4 vC;
void main(){
  float cyc=uTime*uRate*(.6+.8*aS.z)+aS.w, ph=fract(cyc), id=floor(cyc)+aS.w*37.;
  vec2 jt=(vec2(hash11(id*1.7+aS.x*91.),hash11(id*3.1+aS.y*57.))-.5)*1.8;
  vec2 xz=uCamPos.xz+mod(aS.xy*uBoxS-uCamPos.xz+uBoxS*.5,uBoxS)-uBoxS*.5+jt;
  float g=terrainHeight(xz);
  vec3 P=vec3(xz.x,g+.01,xz.y);
  vec3 toCam=uCamPos-P; float d=length(toCam); vec3 rd=-toCam/max(d,1e-3);
  // a few centimetres across on gravel; only standing water carries a wider ripple
  float sz=(.014+.03*aS.z*aS.z)*mix(1.,2.,smoothstep(.6,1.,uWet));
  vec3 wp=P+vec3(position.x,0.,position.y)*sz;
  float vis=step(hash11(id*.37+aS.z*13.),uDens)*step(d,uBoxS*.5);
  vec3 col=(hazeColor(vec3(rd.x,.3,rd.z))*.8+uSunCol*sunVis(P)/3.14159*.2*pow(max(dot(rd,uSunDir),0.),2.)+fxFlash(P,vec3(0,1,0)))*.8+vec3(.05);
  vE=vec3(position.xy,ph);
  vC=vec4(col,mix(.2,.5,uWet)*vis*(1.-smoothstep(uBoxS*.25,uBoxS*.5,d))*smoothstep(.3,1.,d)*(1.-ph));
  gl_Position=vis<.5?vec4(2.,2.,2.,1.):projectionMatrix*viewMatrix*vec4(wp,1.);
}`;
const SPLASH_FS = /* glsl */`
precision highp float;
in vec3 vE; in vec4 vC; out vec4 o;
void main(){
  float r=length(vE.xy), ph=vE.z;
  float ring=exp(-pow((r-(.2+.7*ph))*7.,2.)), ring2=exp(-pow((r-(.1+.5*ph))*9.,2.))*.5, dot_=exp(-r*r*40.)*(1.-ph);
  float a=vC.a*clamp(ring*(1.-ph)+ring2+dot_*.8,0.,1.)*(1.-smoothstep(.8,1.,r)); o=vec4(vC.rgb*a,a);
}`;

const MIST_VS = /* glsl */`
${GLSL_COMMON}
${GLSL_FX}
in vec4 aS; uniform float uBoxM, uAmt;
out vec2 vUv; out vec4 vC; out vec3 vW; out float vD; out float vSz;
void main(){
  vec3 v=uWindCam*(.5+.4*aS.w); vec3 P0=(aS.xyz-.5)*uBoxM;
  vec2 xz=uCamPos.xz+mod(P0.xz+v.xz*uTime-uCamPos.xz+uBoxM*.5,uBoxM)-uBoxM*.5;
  float g=terrainHeight(xz); vec3 P=vec3(xz.x,g+.4+aS.y*2.2,xz.y);
  float sz=5.+9.*aS.w;
  vec3 right=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]), up=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  float rt=aS.z*6.283, c=cos(rt), s=sin(rt); vec2 q=vec2(c*position.x-s*position.y,s*position.x+c*position.y);
  vec3 wp=P+(right*q.x+up*q.y*.45)*sz; vW=wp; vD=distance(P,uCamPos); vSz=sz;
  float cell=floor(aS.z*4.)+8.; vUv=(vec2(mod(cell,4.),floor(cell/4.))+(position.xy*.5+.5)*.964+.018)*.25;
  vec3 rd=normalize(P-uCamPos);
  vec3 col=hazeColor(rd)*.85+uSunCol*sunVis(P)/3.14159*.3*pow(max(dot(rd,uSunDir),0.),3.)+fxFlash(P,vec3(0,1,0))+vec3(.02);
  vC=vec4(col,uAmt*(.6+.4*aS.x));
  gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
}`;
const MIST_FS = /* glsl */`
precision highp float; ${GLSL_COMMON}
${GLSL_DEPTH}
in vec2 vUv; in vec4 vC; in vec3 vW; in float vD; in float vSz; out vec4 o; uniform sampler2D tAtlas;
void main(){ float a=texture(tAtlas,vUv).a*vC.a; a*=softFade(gl_FragCoord,2.5)*smoothstep(1.,vSz*.5+2.,vD); o=vec4(vC.rgb*a,a); }`;

const HAIL_VS = /* glsl */`
${GLSL_COMMON}
${GLSL_FX}
${GLSL_PIXEL}
in vec4 aS; in vec2 aT; uniform float uBox, uDens, uH, uGlass; uniform vec3 uWind;
out vec4 vC; out vec2 vE;
void main(){
  float fall=17.+8.*aT.x, T=uH/fall; float ph=fract(uTime/T+aS.w);
  vec2 xz0=aS.xy*uBox; vec2 xz=uCamPos.xz+mod(xz0+uWind.xz*uTime*.6-uCamPos.xz+uBox*.5,uBox)-uBox*.5;
  float g=terrainHeight(xz); float bh=.35+.9*aT.y, fallPh=.88;
  float yl; vec3 vel;
  if(ph<fallPh){ yl=uH*(1.-ph/fallPh); vel=vec3(uWind.x*.6,-fall,uWind.z*.6); }
  else { float u=(ph-fallPh)/(1.-fallPh); yl=bh*4.*u*(1.-u)+.02; vel=vec3(uWind.x*.4,bh*8.*(1.-2.*u)*3.,uWind.z*.4); }
  vec3 P=vec3(xz.x,g+yl,xz.y);
  float vis=step(aS.z,uDens);
  vec3 toCam=uCamPos-P; float d=length(toCam); toCam/=max(d,1e-3); vec3 rd=-toCam;
  vec3 rel=vel-uCamVel*.9; float sp=length(rel); vec3 ax=sp>1e-3?rel/sp:vec3(0,-1,0);
  float px=pixelAt(d); float sz=.012+.012*aT.y+.01*aT.x; float w=max(sz,px*1.2), cover=clamp(sz/w,.15,1.);
  float len=max(sp*.016,max(sz,px*1.8));
  vec3 side=cross(ax,toCam); float sl=length(side); side=sl>1e-3?side/sl:vec3(1,0,0);
  float t=position.x*.5+.5; vec3 wp=P-ax*len*(1.-t)+side*position.y*w*.5;
  vec3 col=(hazeColor(rd)*.9+uSunCol*sunVis(P)/3.14159*(.35+1.6*pow(max(dot(rd,uSunDir),0.),3.))+fxFlash(P,vec3(0,1,0))+.12)*vec3(.92,.96,1.);
  float hz=hazeAmount(d);
  vC=vec4(col*(1.-hz*.5)+hazeColor(rd)*hz*.5,mix(.8,.5,uGlass)*cover*smoothstep(mix(.3,4.,uGlass),mix(1.,12.,uGlass),d)*(1.-smoothstep(uBox*.35,uBox*.5,d))); vE=vec2(t,position.y);
  gl_Position=(vis<.5||inCab(P))?vec4(2.,2.,2.,1.):projectionMatrix*viewMatrix*vec4(wp,1.);
}`;
const HAIL_FS = /* glsl */`
precision highp float; in vec4 vC; in vec2 vE; out vec4 o;
void main(){ float a=vC.a*smoothstep(1.,.25,length(vec2(vE.y,(vE.x-.5)*1.3))); o=vec4(vC.rgb*a,a); }`;

const HGROUND_VS = /* glsl */`
${GLSL_COMMON}
${GLSL_FX}
in vec4 aS; uniform float uBox, uAcc;
out vec2 vE; out vec4 vC;
void main(){
  vec2 xz=uCamPos.xz+mod(aS.xy*uBox-uCamPos.xz+uBox*.5,uBox)-uBox*.5;
  float g=terrainHeight(xz); float sz=(.012+.03*aS.w)*smoothstep(0.,.4,uAcc-aS.z); 
  vec3 P=vec3(xz.x,g+sz*.5,xz.y); vec3 toCam=uCamPos-P; float d=length(toCam); vec3 rd=-toCam/max(d,1e-3);
  vec3 right=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]), up=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  float px=pixelAt0(d); float w=max(sz,px*1.1); float cover=clamp(sz/w,.1,1.);
  vec3 wp=P+(right*position.x+up*position.y)*w;
  vec3 col=(hazeColor(vec3(rd.x,.3,rd.z))*.9+uSunCol*sunVis(P)/3.14159*(.35+1.2*pow(max(dot(rd,uSunDir),0.),3.))+fxFlash(P,vec3(0,1,0))+.1)*vec3(.9,.95,1.);
  vE=position.xy; vC=vec4(col,.85*cover*step(aS.z,uAcc)*smoothstep(.4,1.2,d)*(1.-smoothstep(uBox*.3,uBox*.5,d)));
  gl_Position=vC.a<.01?vec4(2.,2.,2.,1.):projectionMatrix*viewMatrix*vec4(wp,1.);
}`.replace('pixelAt0(d)', 'd*2./(projectionMatrix[1][1]*uRes.y)');
const HGROUND_FS = /* glsl */`
precision highp float; in vec2 vE; in vec4 vC; out vec4 o;
void main(){ float r=length(vE); if(r>1.) discard; float a=vC.a*smoothstep(1.,.5,r); o=vec4(vC.rgb*(.8+.4*(1.-r))*a,a); }`;

export async function create(ctx) {
  const { U, events, fxScene } = ctx, rnd = makeRng(2718), storm = ctx.storm, truck = ctx.truck;
  const q0 = ctx.quality;
  const inst = (n, k, fn) => { const a = new Float32Array(n * k), r = makeRng(n * 7 + k); for (let i = 0; i < n; i++) fn(a, i * k, i, r); return new THREE.InstancedBufferAttribute(a, k); };
  const mk = (geo, vs, fs, uni, order) => {
    const m = new THREE.Mesh(geo, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, ...PREMUL, uniforms: withCommon(U, { ...FXU, ...uni }), vertexShader: vs, fragmentShader: fs }));
    m.frustumCulled = false; m.renderOrder = order; fxScene.add(m); return m;
  };

  // ---- streaks
  const nRainMax = Math.round(BASE_RAIN * 1.7);
  const rGeo = quadGeometry();
  rGeo.setAttribute('aS', inst(nRainMax, 4, (a, o, i, r) => { a[o] = r(); a[o + 1] = r(); a[o + 2] = r(); a[o + 3] = r(); }));
  rGeo.setAttribute('aT', inst(nRainMax, 2, (a, o, i, r) => { const u = r(); a[o] = u < 0.2 ? 0 : u < 0.56 ? 1 : 2; a[o + 1] = r(); }));
  // from the driver's seat the lens is focused far beyond a wet pane, so drops close outside it are not resolved
  const uGlass = { value: 0 };
  const rainU = { uBox: { value: new THREE.Vector3(11, 34, 100) }, uVRain: { value: new THREE.Vector3(0, -9, 0) }, uDens: { value: 0 }, uShutter: { value: 1 / 48 }, uGlass };
  const rainMesh = mk(rGeo, RAIN_VS, RAIN_FS, rainU, 6);

  // ---- splashes
  const nSplMax = Math.round(BASE_SPLASH * 1.7), sGeo = quadGeometry();
  sGeo.setAttribute('aS', inst(nSplMax, 4, (a, o, i, r) => { a[o] = r(); a[o + 1] = r(); a[o + 2] = r(); a[o + 3] = r(); }));
  const splU = { uBoxS: { value: 40 }, uDens: { value: 0 }, uRate: { value: 2.6 } };
  const splMesh = mk(sGeo, SPLASH_VS, SPLASH_FS, splU, 5);

  // ---- road mist
  const mGeo = quadGeometry();
  mGeo.setAttribute('aS', inst(N_MIST, 4, (a, o, i, r) => { a[o] = r(); a[o + 1] = r(); a[o + 2] = r(); a[o + 3] = r(); }));
  const mistU = { uBoxM: { value: 90 }, uAmt: { value: 0 }, tAtlas: { value: getPuffAtlas() } };
  const mistMesh = mk(mGeo, MIST_VS, MIST_FS, mistU, 1);

  // ---- hail in flight and on the ground
  const nHailMax = Math.round(BASE_HAIL * 1.7), hGeo = quadGeometry();
  hGeo.setAttribute('aS', inst(nHailMax, 4, (a, o, i, r) => { a[o] = r(); a[o + 1] = r(); a[o + 2] = r(); a[o + 3] = r(); }));
  hGeo.setAttribute('aT', inst(nHailMax, 2, (a, o, i, r) => { a[o] = r(); a[o + 1] = r(); }));
  const hailU = { uBox: { value: 44 }, uDens: { value: 0 }, uH: { value: 30 }, uWind: { value: new THREE.Vector3() }, uGlass };
  const hailMesh = mk(hGeo, HAIL_VS, HAIL_FS, hailU, 7);
  const gGeo = quadGeometry();
  gGeo.setAttribute('aS', inst(N_HAIL_GROUND, 4, (a, o, i, r) => { a[o] = r(); a[o + 1] = r(); a[o + 2] = r(); a[o + 3] = r(); }));
  const hgU = { uBox: { value: 36 }, uAcc: { value: 0 } };
  const hgMesh = mk(gGeo, HGROUND_VS, HGROUND_FS, hgU, 4);

  let nRain = 0, nSpl = 0, nHail = 0, density = 0, hailLevel = 0, accum = 0, hitAcc = 0;
  const _w = new THREE.Vector3(), _l = new THREE.Vector3();
  function applyQuality(q) {
    nRain = Math.min(nRainMax, Math.round(BASE_RAIN * q.rain)); rGeo.instanceCount = nRain;
    nSpl = Math.min(nSplMax, Math.round(BASE_SPLASH * q.rain)); sGeo.instanceCount = nSpl;
    nHail = Math.min(nHailMax, Math.round(BASE_HAIL * q.rain)); hGeo.instanceCount = nHail;
    mGeo.instanceCount = N_MIST; gGeo.instanceCount = N_HAIL_GROUND;
  }
  applyQuality(q0);

  /** A hailstone strikes a random place on the hood, roof, windshield or bed. */
  function hit() {
    const r = rnd();
    let x, y, z;
    if (r < 0.34) { z = -2.7 + rnd() * 1.65; x = (rnd() - 0.5) * 1.6; y = 1.2 + (z + 2.7) / 1.65 * 0.09; }
    else if (r < 0.58) { const u = rnd(); z = -1 + 0.68 * u; y = 1.32 + 0.58 * u; x = (rnd() - 0.5) * 1.4; }
    else if (r < 0.8) { z = -0.2 + rnd() * 1.2; x = (rnd() - 0.5) * 1.4; y = 1.98; }
    else { z = 1.3 + rnd() * 1.6; x = (rnd() - 0.5) * 1.6; y = 0.9; }
    _l.set(x, y, z); truck.group.localToWorld(_l);
    events.emit('hailHit', { pos: _l.clone() });
    ctx.particles?.emit('hail', _l, { x: truck.vel.x * 0.6, y: 2.5 + rnd() * 2.5, z: truck.vel.z * 0.6 }, { count: 1, spread: 1.6 });
  }

  return {
    reset() { density = 0; hailLevel = 0; accum = 0; hitAcc = 0; resetFxCommon(); rainU.uDens.value = splU.uDens.value = mistU.uAmt.value = hailU.uDens.value = hgU.uAcc.value = 0; },
    setQuality: applyQuality,
    update(dt) {
      updateFxCommon(ctx, dt, terrainHeight);
      const ur = U.uRain.value, wc = FXU.uWindCam.value;
      uGlass.value = ctx.rig.mode === 'cockpit' ? 1 : 0;
      // rain falls at ~9 m/s and is carried by the local wind; capped so streaks stay legible in the vortex
      _w.set(wc.x, 0, wc.z); const ws = _w.length(); if (ws > 85) _w.multiplyScalar(85 / ws);
      rainU.uVRain.value.set(_w.x * 0.95, -9, _w.z * 0.95);
      density = damp(density, clamp(ur * 1.15), 3, Math.max(dt, 0.001));
      const d = Math.pow(density, 1.15) * (density > 0.02 ? 1 : 0);
      rainU.uDens.value = d; splU.uDens.value = d * 0.85; splU.uRate.value = 2.2 + density * 2;
      mistU.uAmt.value = 0.2 * smoothstep(0.35, 0.9, density) * Math.min(1, 0.4 + U.uWet.value);
      // hail
      const h = truck.hail > 0.01 ? truck.hail * Math.min(1, ur * 1.5) : 0;
      hailLevel = damp(hailLevel, h, 3, Math.max(dt, 0.001));
      hailU.uDens.value = hailLevel > 0.02 ? hailLevel : 0; hailU.uWind.value.set(wc.x, 0, wc.z);
      accum = clamp(accum + (hailLevel > 0.1 ? hailLevel * 0.05 : -0.016) * dt, 0, 1); hgU.uAcc.value = accum;
      if (hailLevel > 0.05 && dt > 0 && truck.state === 'drive') {
        hitAcc += (0.5 + 5.5 * hailLevel) * dt; while (hitAcc >= 1) { hitAcc -= 1; hit(); }
      }
    },
  };
}

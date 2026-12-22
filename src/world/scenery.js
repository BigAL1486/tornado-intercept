// Trees and horizon. Near trees are grown limb by limb (treeModel.js); everything further away is an impostor baked at
// load from those very trees, eight views round each, with the same light data, so the two match where they hand over.
// Placement is hashed by lattice cell, so the plains are endless and a tree the vortex has swept is bare without any
// stored state (storm.hit); live damage is kept on the tree objects.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { patchStandard, GLSL_COMMON, withCommon } from '../shaders/common.js';
import { bakedSets, makeLeafAtlas } from './roadsideTextures.js';
import { makeRng, smoothstep, clamp, noise1 } from '../core/math.js';
import { ROAD, SUN_DIR } from '../core/config.js';
import { SPECIES, SPECIES_KEYS, buildTree } from './treeModel.js';

// ------------------------------------------------------------------ tunables
const CELL = 100;            // placement lattice (m)
const WIN = 2900, FAR_F0 = 2500;     // impostor window radius and where its fade-out starts (m)
const NEAR_OUT = 85, IMP_IN = 46;    // list membership; the shaders fade on true camera distance
const IF0 = 58, IF1 = 65;    // impostor fades in behind the real tree ...
const NF0 = 65, NF1 = 73;    // ... and only then does the real tree fade out, so the crown never thins in between
const REASSIGN = 10;         // camera travel (m) before slots are recycled
const CAND_MOVE = 150;       // camera travel before the candidate set is regathered
const IMP_CAP = 24000;
const FRAMES = 16;           // impostor views round a tree
const SS = 4;                // impostor supersampling per axis: coverage comes from 16 samples a texel
const BASE = 0.035;          // share of an impostor cell below the ground line
const ATLAS_W = 8192;
const HORIZON_S = 2400, HORIZON_R = 7600;
const SUN_H = Math.hypot(SUN_DIR[0], SUN_DIR[2]), SUN_X = SUN_DIR[0] / SUN_H, SUN_Z = SUN_DIR[2] / SUN_H, SUN_TAN = SUN_DIR[1] / SUN_H;
const NEAR_CAP = { cot: 8, elm: 14, cedar: 22, osage: 30, plum: 20 };

const hash = (a, b = 0, c = 0) => {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245); h ^= h >>> 16; h = Math.imul(h, 2246822519); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
};
const col = (r, g, b) => [r, g, b];
const f1 = (x) => Number(x).toFixed(1);

// ------------------------------------------------------------------ GLSL shared by the tree materials
const SURF = /* glsl */`
vec3 tiDecode(vec3 s){ return mix(s/12.92,pow((s+.055)/1.055,vec3(2.4)),step(.04045,s)); }
// bark sheet: pale flat plates over dark furrows; young limbs are smooth and pale, dead ones barkless and silver
vec3 tiBark(vec3 tex, float young, float dead, vec3 plate, vec3 pale){
  float lum=dot(tiDecode(tex),vec3(.333));
  vec3 c=mix(plate*(.22+lum*4.2),pale*(.55+lum*2.6),young);
  return mix(c,vec3(.27,.26,.235)*(.6+lum*1.8),dead*.85);
}
vec2 tiOct(vec3 n){ n/=abs(n.x)+abs(n.y)+abs(n.z); vec2 e=n.y>=0.?n.xz:(1.-abs(n.zx))*vec2(n.x>=0.?1.:-1.,n.z>=0.?1.:-1.); return e*.5+.5; }
vec3 tiUnoct(vec2 e){ e=e*2.-1.; vec3 n=vec3(e.x,1.-abs(e.x)-abs(e.y),e.y); float t=max(-n.y,0.); n.x+=n.x>=0.?-t:t; n.z+=n.z>=0.?-t:t; return normalize(n); }
// every leaf on a sprig has its own tilt, stored beside the colour sheet
// No two clumps and no two trees are the same green: a clump runs a little yellower or bluer, lighter or darker.
vec3 tiTint(vec3 c, float card, float clump, float tree){
  c*=mix(vec3(1.08,1.,.82),vec3(.92,1.,1.16),clamp(clump*.55+tree*.55-.05,0.,1.));
  return c*(mix(.9,1.1,card)*mix(.86,1.1,clump)*mix(.88,1.08,tree));
}
vec3 tiLeafN(vec3 n, vec2 tilt){ vec3 t=normalize(cross(n,vec3(.31,.9,.3))), b=cross(n,t); return normalize(n+(t*tilt.x+b*tilt.y)*.9); }
`;
const SWAY = /* glsl */`
// Whole-tree lean with the wind, limbs streaming and bobbing on top of it (wnd.x grows along each limb), leaf flutter last.
vec3 tiSway(vec3 wp, vec3 base, float H, float seed, vec4 wnd){
  float hh=max(wp.y-base.y,0.), k=clamp(hh/max(H,1.),0.,1.4);
  vec3 w=windAt(vec3(base.x,base.y+hh*.6+1.5,base.z));
  float sp=length(w.xz); vec2 wd=w.xz/max(sp,.5);
  float gust=sin(uTime*(1.1+seed*.6)+base.x*.13+base.z*.11)*.3+sin(uTime*2.7+seed*9.)*.12;
  vec2 d=(w.xz+wd*3.)*(.0032*H)*k*k*(1.+gust);
  float ph=wnd.y*6.283+seed, amp=wnd.x*min(sp*.022,1.6);
  d+=wd*amp*(.6+.4*sin(uTime*(1.6+wnd.y)+ph))+vec2(-wd.y,wd.x)*amp*.35*sin(uTime*(2.3+wnd.y*1.3)+ph*1.7);
  float L=length(d), lim=hh*.62; if(L>lim) d*=lim/max(L,1e-3);
  wp.xz+=d; wp.y-=dot(d,d)/(2.*hh+2.);
  float fa=wnd.z*min(.012+sp*.0035,.2);
  wp+=fa*vec3(sin(uTime*11.+wp.x*3.1+ph*7.),sin(uTime*7.+wp.y*2.3+ph)*.6,sin(uTime*13.+wp.z*2.7+ph*3.));
  return wp;
}
// Width of the sun's penumbra (m) on the ground for a caster h metres up.
float tiBlur(float h){ return .0093*max(h,0.)/max(uSunDir.y,.05); }`;
const TREE_VPARS = /* glsl */`
attribute vec3 aCen; attribute vec2 aDat; attribute vec4 aVis; attribute vec4 aWind; attribute vec3 aCol;
attribute vec4 aTree;    // x strip 0..1, y break height (local, 1e4 = none), z seed, w tree height (m)
attribute vec2 aTree2;   // x height (m) below which trees up-sun shade this one
varying vec2 vTuv; varying vec4 vLf; varying vec3 vNl; varying vec2 vFd; varying vec2 vCl;
${SWAY}`;
// Leaves shrink into their sprig as they are stripped. Above a break the trunk pinches to a splintered stub and limbs lose
// their area. Limbs thinner than a pixel keep a pixel of width and give up coverage instead, so twigs fade out, not flicker.
// In the shadow pass every part is spread to the width of its penumbra and thinned to match (see the depth material).
const TREE_VPOS = /* glsl */`
float tiLeaf=step(0.,aDat.x), tiCut=aTree.y, tiSc=length(instanceMatrix[0].xyz); vTuv=uv; vFd=vec2(1.,aCol.y); vCl=vec2(aCol.z,fract(aTree.z*1.618));
vec3 tiRv=transformed-aCen;
if(tiLeaf>.5){
  float keep=clamp((aDat.x-aTree.x)*10.+.5,0.,1.)*step(aCen.y,tiCut);
  #ifdef TI_SHADOW
    // half the sprigs, each a little larger, throw the same dappled shade for half the work
    float sz=max(length(tiRv)*tiSc,1e-3), bl=tiBlur(aCen.y*tiSc); vFd=vec2(sz/(sz+bl),1.); keep*=(sz+bl)/sz*1.3*step(fract(aDat.x*7.31),.5);
  #endif
  transformed=aCen+tiRv*keep;
} else if(aCen.y>tiCut){
  if(aWind.w<.5){ float jag=sin(transformed.x*43.+transformed.z*57.)*.22; transformed.xz=mix(transformed.xz,aCen.xz,.9); transformed.y=tiCut+jag; } else transformed=aCen;
  #ifdef TI_SHADOW
    vFd.y=0.;
  #endif
} else {
  // a third of the great limbs of a stripped tree are torn off with all they carry, each leaving a splintered stub
  float limb=floor(aCol.z), along=fract(aCol.z)*100., snapped=1.;
  if(aTree.x>.97&&limb>.5&&hash12(vec2(limb*1.7,aTree.z*3.1))<.36){ float stub=.5+1.3*hash12(vec2(limb*5.3+2.,aTree.z)); snapped=1.-smoothstep(stub*.2,stub,along); }
  float rr=max(length(tiRv)*tiSc,1e-4);
  #ifdef TI_SHADOW
    float bl=tiBlur(aCen.y*tiSc)*.5; vFd=vec2(rr/(rr+bl),0.);
    transformed=aWind.w>4.5||snapped<.01?aCen:aCen+tiRv*((rr+bl)/rr)*snapped; if(snapped<.01) vFd.y=0.;
  #else
    vec3 wc=(instanceMatrix*vec4(aCen,1.)).xyz; float px=distance(wc,uCamPos)*2./(projectionMatrix[1][1]*uRes.y);
    float k=max(1.,px*.55/rr);
    if((aWind.w>4.5&&k>5.)||snapped<.01) transformed=aCen; else { transformed=aCen+tiRv*k*snapped; vFd.x=1./k; }
  #endif
}`;
const TREE_VWORLD = /* glsl */`{
  vec3 tb=vec3(instanceMatrix[3]);
  tiWorld.xyz=tiSway(tiWorld.xyz,tb,aTree.w,aTree.z,aWind);
  #ifndef TI_SHADOW
    // the light inside the crown was solved for the sun on four sides; blend the two that bracket where it really is
    vec3 ls=uSunDir*mat3(instanceMatrix); vec4 w4=vec4(max(ls.x,0.),max(-ls.x,0.),max(ls.z,0.),max(-ls.z,0.)); w4*=w4;
    float vis=dot(aVis,w4)/max(w4.x+w4.y+w4.z+w4.w,1e-6);
    vis*=mix(.1,1.,smoothstep(aTree2.x-2.,aTree2.x+2.5,tiWorld.y-tb.y));
    vLf=vec4(tiLeaf,aDat.y,vis,aCol.x); vNl=mat3(instanceMatrix)*objectNormal;
  #endif
}`;
// Shared by real trees and impostors. Needs tiNw (world normal), tiAo, tiLeafK and tiVisK set by the material.
// Sky light is cut by the baked occlusion; a leaf between the eye and the sun passes green light.
const TREE_FPARS = /* glsl */`
vec3 tiNw; float tiAo, tiLeafK, tiVisK;
#define sunVis(p) (sunVis(p)*tiVisK)
// Leaves hang at every angle, so foliage as a mass has no dark side of its own: its normal is drawn toward the sun and
// the darkness of the far side comes from the baked shadowing instead.
vec3 tiLeafBend(vec3 n, float k){ return normalize(n+(uSunDir*.55+vec3(0.,.2,0.))*k); }
${SURF}`;
const TREE_FOUT = /* glsl */`{
  vec3 tV=normalize(cameraPosition-vTiWorld); float tSm=.45*smoothstep(-.1,.35,dot(tiNw,tV));
  // leaves pass and scatter about half the light that strikes them, so the inside of a crown never falls to black
  float tFill=mix(tiAo,.3+.7*tiAo,tiLeafK);
  outgoingLight=reflectedLight.directDiffuse*mix(1.,tiAo,.3)+reflectedLight.directSpecular*tSm
    +(reflectedLight.indirectDiffuse+reflectedLight.indirectSpecular*tSm)*tFill+totalEmissiveRadiance
    +diffuseColor.rgb*vec3(.8,1.,.5)*uSunCol*(.038*tiLeafK*tFill);
  // light through the leaf shows only when looking toward the sun, and only where the sun still reaches that leaf
  float tFwd=max(-dot(tV,uSunDir),0.); tFwd*=tFwd;
  outgoingLight+=diffuseColor.rgb*vec3(1.05,1.3,.5)*uSunCol*(.3183*tiLeafK)*sunVis(vTiWorld)*tFwd*.8;
}`;

/** Depth material mirroring the displacement so shadows follow the bending crowns, with penumbra-wide, thinned casters. */
function treeDepthMaterial(U, leafTex) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U, { uLeaf: { value: leafTex } });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n#define TI_SHADOW\n${GLSL_COMMON}\n${TREE_VPARS}\nvarying vec3 vPenP;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvPenP=position;\n${TREE_VPOS}`)
      .replace('#include <project_vertex>', `
        vec4 tiWorld=modelMatrix*(instanceMatrix*vec4(transformed,1.));
        ${TREE_VWORLD}
        vec4 mvPosition=viewMatrix*tiWorld; gl_Position=projectionMatrix*mvPosition;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform sampler2D uLeaf; varying vec2 vTuv; varying vec2 vFd; varying vec3 vPenP;
        float tiPenHash(vec3 p){ p=fract(p*.1031); p+=dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        { float d=vFd.x; if(vFd.y>.5) d*=d*texture2D(uLeaf,vTuv,1.5).a*1.5;
          if(tiPenHash(floor(vPenP*14.)+.5)>d) discard; }`);
  };
  m.customProgramCacheKey = () => 'ti-treedepth2';
  return m;
}

// ------------------------------------------------------------------ impostor atlas
// Each variant gets a strip of FRAMES views. A cell is rendered at SS x SS its final size with leaves cut stochastically,
// then box-filtered down, so a texel's alpha is true coverage and colour is premultiplied: no pale or dark halo at any mip.
// Sheet A: albedo (premultiplied) + coverage. Sheet B: normal (octahedral, tree space), sky occlusion, leaf share.
// Sheet C: sun visibility from four sides. B is half size and C a quarter; they hold nothing sharper than a leaf clump.
function bakeAtlas(renderer, trees, leaf, bark, aniso) {
  const strips = [];
  for (const key of SPECIES_KEYS) {
    const S = SPECIES[key], mine = trees.filter((t) => t.key === key);
    const W = 2 * Math.max(...mine.map((t) => t.hw)), H = Math.max(...mine.map((t) => t.h)) / (1 - BASE - 0.015);
    const w = Math.ceil((W * S.ppm) / 4) * 4, h = Math.ceil((H * S.ppm) / 4) * 4;
    S.cellW = W; S.cellH = H;
    for (const t of mine) strips.push({ t, bare: false, w, h, W, H });
    for (let b = 0; b < S.bare; b++) strips.push({ t: mine[b], bare: true, w, h, W, H });
  }
  // first-fit shelves, tallest first
  const order = strips.slice().sort((a, b) => b.h - a.h), shelves = [];
  for (const s of order) {
    let sh = shelves.find((q) => q.x + s.w * FRAMES <= ATLAS_W && q.h >= s.h);
    if (s.w * FRAMES > ATLAS_W) throw new Error(`tree atlas: ${FRAMES} views of ${s.w}px do not fit in ${ATLAS_W}`);
    if (!sh) { const y = shelves.length ? shelves[shelves.length - 1].y + shelves[shelves.length - 1].h : 0; sh = { x: 0, y, h: s.h }; shelves.push(sh); }
    s.x = sh.x; s.y = sh.y; sh.x += s.w * FRAMES;
  }
  const last = shelves[shelves.length - 1], AH = Math.ceil((last.y + last.h) / 8) * 8, AW = ATLAS_W;

  const rtA = new THREE.WebGLRenderTarget(AW, AH, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, colorSpace: THREE.SRGBColorSpace });
  const rtB = new THREE.WebGLRenderTarget(AW / 2, AH / 2, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const rtC = new THREE.WebGLRenderTarget(AW / 4, AH / 4, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  rtA.texture.anisotropy = Math.min(aniso, 4);
  const vs = /* glsl */`
    in vec3 aCen; in vec2 aDat; in vec4 aVis; in vec3 aCol; uniform float uStrip;
    out vec2 vTuv; out vec4 vLf; out vec3 vNl; out float vDead; out vec4 vVis;
    void main(){ vec3 p=position; float leaf=step(0.,aDat.x); if(leaf>.5) p=aCen+(p-aCen)*(1.-uStrip);
      vTuv=uv; vLf=vec4(leaf,aDat.y,aCol.z,aCol.x); vNl=normal; vDead=aCol.y; vVis=aVis;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.); }`;
  const fs = /* glsl */`precision highp float;
    in vec2 vTuv; in vec4 vLf; in vec3 vNl; in float vDead; in vec4 vVis;
    layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; layout(location=2) out vec4 o2;
    uniform sampler2D uLeaf, uLeafN, uBark; uniform vec3 uBarkCol, uBarkPale, uLeafTint;
    ${SURF}
    void main(){
      vec3 n=normalize(vNl), alb;
      if(vLf.x>.5){
        vec4 t=texture(uLeaf,vTuv);
        float ign=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
        if(t.a<=ign) discard;
        alb=tiTint(t.rgb*uLeafTint,vLf.w,vLf.z,.5); n=tiLeafN(n,texture(uLeafN,vTuv).xy*2.-1.);
      } else alb=tiBark(texture(uBark,vTuv).rgb,vLf.w,vDead,uBarkCol,uBarkPale);
      o0=vec4(alb,1.); o1=vec4(tiOct(n),vLf.y,vLf.x); o2=vVis;
    }`;
  const mat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: vs, fragmentShader: fs, side: THREE.DoubleSide,
    uniforms: { uLeaf: { value: leaf.map }, uLeafN: { value: leaf.normal }, uBark: { value: bark.map }, uStrip: { value: 0 },
      uBarkCol: { value: new THREE.Vector3() }, uBarkPale: { value: new THREE.Vector3() }, uLeafTint: { value: new THREE.Vector3() } } });
  const fsq = new THREE.PlaneGeometry(2, 2), fvs = 'out vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }';
  const downA = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: fvs, depthTest: false, depthWrite: false, uniforms: { t0: { value: null }, px: { value: new THREE.Vector2() } },
    fragmentShader: /* glsl */`precision highp float; in vec2 vUv; layout(location=0) out vec4 o; uniform sampler2D t0; uniform vec2 px;
      void main(){ o=.25*(texture(t0,vUv+px*vec2(-1.,-1.))+texture(t0,vUv+px*vec2(1.,-1.))+texture(t0,vUv+px*vec2(-1.,1.))+texture(t0,vUv+px*vec2(1.,1.))); }` });
  // empty texels take neutral values, so the coarse mips of a crown edge drift to "lit from above", never to black
  const down = (n, empty) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: fvs, depthTest: false, depthWrite: false, uniforms: { t0: { value: null }, t1: { value: null }, px: { value: new THREE.Vector2() } },
    fragmentShader: /* glsl */`precision highp float; in vec2 vUv; layout(location=0) out vec4 o0; uniform sampler2D t0, t1; uniform vec2 px;
      void main(){ float c=0.; vec4 b=vec4(0.);
        for(int j=0;j<${n};j++) for(int i=0;i<${n};i++){ vec2 u=vUv+px*(vec2(float(i),float(j))*2.-${n - 1}.); c+=texture(t0,u).a; b+=texture(t1,u); }
        o0=c>.01?b/c:${empty}; }` });
  const downB = down(4, 'vec4(.5,.5,.7,0.)'), downC = down(8, 'vec4(.7)');
  const scene = new THREE.Scene(), mesh = new THREE.Mesh(undefined, mat); mesh.frustumCulled = false; scene.add(mesh);
  const qScene = new THREE.Scene(), quad = new THREE.Mesh(fsq, downA); quad.frustumCulled = false; qScene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 300), qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const prevRT = renderer.getRenderTarget(), prevClear = new THREE.Color(), prevA = renderer.getClearAlpha(), prevAuto = renderer.autoClear;
  renderer.getClearColor(prevClear); renderer.autoClear = false; renderer.setClearColor(0x000000, 0);
  for (const rt of [rtA, rtB, rtC]) { renderer.setRenderTarget(rt); renderer.clear(true, false, false); rt.texture.generateMipmaps = false; }
  const temps = new Map();
  for (const s of strips) {
    const tk = `${s.w}x${s.h}`; let tmp = temps.get(tk);
    if (!tmp) { tmp = new THREE.WebGLRenderTarget(s.w * SS, s.h * SS, { count: 3, type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }); temps.set(tk, tmp); }
    const S = SPECIES[s.t.key], u = mat.uniforms;
    u.uBarkCol.value.fromArray(S.bark); u.uBarkPale.value.fromArray(S.pale); u.uLeafTint.value.fromArray(S.leafTint); u.uStrip.value = s.bare ? 1 : 0;
    mesh.geometry = s.t.geo;
    cam.left = -s.W / 2; cam.right = s.W / 2; cam.top = s.H * (1 - BASE); cam.bottom = -s.H * BASE; cam.updateProjectionMatrix();
    for (let k = 0; k < FRAMES; k++) {
      const a = (k / FRAMES) * Math.PI * 2;
      cam.position.set(Math.sin(a) * 120, 0, Math.cos(a) * 120); cam.up.set(0, 1, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
      renderer.setRenderTarget(tmp); renderer.clear(true, true, false); renderer.render(scene, cam);
      const x = s.x + k * s.w;
      quad.material = downA; downA.uniforms.t0.value = tmp.textures[0]; downA.uniforms.px.value.set(1 / (s.w * SS), 1 / (s.h * SS));
      rtA.viewport.set(x, s.y, s.w, s.h); rtA.scissor.set(x, s.y, s.w, s.h); rtA.scissorTest = true; renderer.setRenderTarget(rtA); renderer.render(qScene, qCam);
      for (const [dm, rt, k2, ti] of [[downB, rtB, 2, 1], [downC, rtC, 4, 2]]) {
        quad.material = dm; dm.uniforms.t0.value = tmp.textures[0]; dm.uniforms.t1.value = tmp.textures[ti]; dm.uniforms.px.value.set(1 / (s.w * SS), 1 / (s.h * SS));
        rt.viewport.set(x / k2, s.y / k2, s.w / k2, s.h / k2); rt.scissor.set(x / k2, s.y / k2, s.w / k2, s.h / k2); rt.scissorTest = true; renderer.setRenderTarget(rt); renderer.render(qScene, qCam);
      }
    }
  }
  // one last empty draw per sheet with mipmaps switched back on builds the chains once instead of after every cell
  mesh.visible = false;
  for (const rt of [rtA, rtB, rtC]) { rt.texture.generateMipmaps = true; rt.scissor.set(0, 0, 1, 1); rt.viewport.set(0, 0, rt.width, rt.height); renderer.setRenderTarget(rt); renderer.render(scene, cam); rt.scissorTest = false; }
  renderer.setRenderTarget(prevRT); renderer.setClearColor(prevClear, prevA); renderer.autoClear = prevAuto;
  for (const t of temps.values()) t.dispose();
  mat.dispose(); downA.dispose(); downB.dispose(); downC.dispose(); fsq.dispose();
  // variant table: leafy variants first in build order, then the bare ones
  const rects = [], sizes = [];
  strips.forEach((s, i) => { s.index = i; rects.push(new THREE.Vector4(s.x / AW, s.y / AH, s.w / AW, s.h / AH)); sizes.push(new THREE.Vector3(s.W, s.H, 0)); });
  for (const s of strips) if (!s.bare) { s.t.gi = s.index; const bares = strips.filter((q) => q.bare && q.t.key === s.t.key); s.t.bi = bares[s.t.vi % bares.length].index; }
  return { A: rtA.texture, B: rtB.texture, C: rtC.texture, rects, sizes, n: strips.length };
}

// ------------------------------------------------------------------ horizon geometry
const geoMat = new THREE.Matrix4(), geoQ = new THREE.Quaternion(), geoE = new THREE.Euler();
function part(geo, o, c) {
  const g = geo.clone(); geo.dispose?.();
  geoMat.compose(new THREE.Vector3(o.x || 0, o.y || 0, o.z || 0), geoQ.setFromEuler(geoE.set(o.rx || 0, o.ry || 0, o.rz || 0)), new THREE.Vector3(o.sx || 1, o.sy || 1, o.sz || 1));
  g.applyMatrix4(geoMat);
  const n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const j = o.vary ? 1 + (hash(Math.round(g.attributes.position.getX(i) * 7), Math.round(g.attributes.position.getY(i) * 7), Math.round(g.attributes.position.getZ(i) * 7)) - 0.5) * o.vary : 1; a[i * 3] = c[0] * j; a[i * 3 + 1] = c[1] * j; a[i * 3 + 2] = c[2] * j; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) g.deleteAttribute(k);
  return g;
}
const box = (w, h, d, o, c) => part(new THREE.BoxGeometry(w, h, d), { ...o, y: (o.y || 0) + h / 2 }, c);
const cyl = (r0, r1, h, o, c, seg = 16) => part(new THREE.CylinderGeometry(r1, r0, h, seg, 1), { ...o, y: (o.y || 0) + h / 2 }, c);
const roof = (w, h, d, o, c) => { // gable roof as a 3-sided prism along x
  const g = new THREE.CylinderGeometry(1, 1, 1, 3, 1); g.rotateZ(Math.PI / 2); g.rotateX(Math.PI / 2 * 0);
  return part(g, { ...o, y: (o.y || 0) + h / 2, sx: w, sy: h * 0.5 * 1.15, sz: d * 0.58, ry: o.ry || 0, rz: 0, rx: 0, vary: 0 }, c);
};
const hip = (w, h, d, o, c) => part(new THREE.ConeGeometry(0.7071, 1, 4, 1).rotateY(Math.PI / 4), { ...o, y: (o.y || 0) + h / 2, sx: w, sy: h, sz: d }, c);
const spire = (r, h, o, c) => part(new THREE.ConeGeometry(1, 1, 6, 1), { ...o, y: (o.y || 0) + h / 2, sx: r, sy: h, sz: r, vary: 0.4 }, c);

const CONC = col(0.50, 0.48, 0.42), ROOF = col(0.08, 0.075, 0.07);
const WHITE = col(0.62, 0.60, 0.55), RED = col(0.20, 0.035, 0.025), TIN = col(0.36, 0.37, 0.37), BARN = col(0.17, 0.03, 0.022);

// Far towns, farmsteads and masts. Each returns its merged geometry and where its trees stand: [x, z, species, height].
function buildTown() {
  const G = [], T = [], R = makeRng(909);
  // The elevator: a row of tall concrete silos with the headhouse on top and a taller elevator leg.
  const ex = 0, ez = 0, nS = 7;
  for (let i = 0; i < nS; i++) { const x = ex + (i - (nS - 1) / 2) * 8.7; G.push(cyl(4.5, 4.5, 37, { x, z: ez }, CONC, 18), cyl(4.7, 4.6, 1.2, { x, y: 37, z: ez }, CONC, 18)); G.push(cyl(4.5, 4.5, 37, { x, z: ez + 8.6 }, CONC, 18), cyl(4.7, 4.6, 1.2, { x, y: 37, z: ez + 8.6 }, CONC, 18)); }
  for (let i = 0; i < nS - 1; i++) { const x = ex + (i - (nS - 2) / 2) * 8.7; G.push(box(4, 36.5, 5, { x, z: ez + 4.3 }, CONC)); }
  G.push(box(14, 15, 11, { x: -4, y: 38, z: ez + 4.2 }, WHITE), roof(14, 4.5, 11, { x: -4, y: 53, z: ez + 4.2 }, ROOF));
  G.push(box(6, 66, 6, { x: 7, y: 0, z: ez + 4.2 }, WHITE), box(6.4, 3, 6.4, { x: 7, y: 66, z: ez + 4.2 }, ROOF));
  G.push(box(2.6, 2.4, 60, { x: 0, y: 38.6, z: ez + 4.3, ry: Math.PI / 2 }, TIN));
  G.push(box(18, 26, 14, { x: -12, z: ez + 18 }, TIN), roof(18, 5, 14, { x: -12, y: 26, z: ez + 18 }, ROOF));
  G.push(box(10, 14, 9, { x: 20, z: ez + 17 }, WHITE), roof(10, 3, 9, { x: 20, y: 14, z: ez + 17 }, ROOF));
  for (let i = 0; i < 3; i++) G.push(cyl(4, 4, 11, { x: 32 + i * 9, z: ez + 4 }, TIN), part(new THREE.ConeGeometry(4.3, 3.2, 14, 1), { x: 32 + i * 9, y: 12.6, z: ez + 4 }, TIN));
  G.push(box(240, 0.3, 5, { x: 20, z: ez + 34 }, col(0.05, 0.045, 0.04)));
  // Water tower on a ring of braced legs.
  const wx = -95, wz = 65;
  for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; G.push(part(new THREE.CylinderGeometry(0.35, 0.5, 29, 5), { x: wx + Math.cos(a) * 5.2, y: 14.5, z: wz + Math.sin(a) * 5.2, rz: -Math.cos(a) * 0.07, rx: Math.sin(a) * 0.07 }, TIN)); }
  G.push(cyl(7, 7, 5, { x: wx, y: 29, z: wz }, WHITE, 20), part(new THREE.SphereGeometry(7, 20, 6, 0, Math.PI * 2, 0, Math.PI / 2), { x: wx, y: 34, z: wz, sy: 0.55 }, WHITE), part(new THREE.SphereGeometry(7, 20, 6, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), { x: wx, y: 29, z: wz, sy: 0.45 }, WHITE));
  // Streets of houses, a church, shade trees.
  for (let sx = -3; sx <= 3; sx++) for (let sz = 0; sz < 4; sz++) {
    if (sx === 0 && sz === 0) continue; const x = -120 + sx * 62 + (R() - 0.5) * 26, z = 70 + sz * 46 + (R() - 0.5) * 16; if (R() < 0.18) continue;
    const w = 9 + R() * 4, d = 7 + R() * 3, hc = [col(0.5, 0.48, 0.42), col(0.42, 0.40, 0.36), col(0.32, 0.36, 0.40), col(0.44, 0.38, 0.30)][(R() * 4) | 0], ry = R() < 0.5 ? 0 : Math.PI / 2;
    G.push(box(w, 3.6, d, { x, z, ry }, hc), roof(w + 1, 3.2, d + 1, { x, y: 3.6, z, ry }, ROOF));
    T.push([x + 10 + R() * 4, z + (R() - 0.5) * 12, R() < 0.5 ? 0 : 1, 9 + R() * 9]);
    if (R() < 0.5) T.push([x - 9, z + 6, 1, 7 + R() * 6]);
  }
  G.push(box(11, 7, 18, { x: 40, z: 105 }, WHITE), roof(11, 4, 18, { x: 40, y: 7, z: 105 }, ROOF), box(4.5, 12, 4.5, { x: 40, y: 7, z: 94 }, WHITE), spire(3.2, 9, { x: 40, y: 19, z: 94 }, ROOF));
  for (let i = 0; i < 9; i++) T.push([-150 + i * 38 + R() * 10, 40 + R() * 6, i % 3 ? 1 : 0, 10 + R() * 6]);
  return { geo: mergeGeometries(G), trees: T };
}

function buildFarm(variant) {
  const G = [], T = [], R = makeRng(40 + variant);
  G.push(box(11, 4, 8, { x: 0, z: 0 }, WHITE), roof(12, 3.4, 9, { x: 0, y: 4, z: 0 }, ROOF), box(3, 5, 3, { x: 4.5, y: 4.5, z: 0 }, col(0.3, 0.1, 0.07)));
  G.push(box(15, 7, 11, { x: 22, z: variant ? 8 : -9 }, BARN), roof(16, 5, 12, { x: 22, y: 7, z: variant ? 8 : -9 }, col(0.16, 0.16, 0.16)));
  G.push(box(22, 5.5, 11, { x: -4, z: 24 }, TIN), roof(23, 2, 12, { x: -4, y: 5.5, z: 24 }, col(0.2, 0.2, 0.2)));
  for (let i = 0; i < 3; i++) { G.push(cyl(4.4, 4.4, 7, { x: 38 + i * 10, z: 20 }, TIN), part(new THREE.ConeGeometry(4.7, 3, 14, 1), { x: 38 + i * 10, y: 8.5, z: 20 }, TIN)); }
  G.push(cyl(3.2, 3.2, 20, { x: 18, z: -22 }, col(0.1, 0.16, 0.30)), part(new THREE.SphereGeometry(3.2, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), { x: 18, y: 20, z: -22 }, col(0.1, 0.16, 0.30)));
  G.push(cyl(0.18, 0.18, 9, { x: -14, z: -6 }, col(0.1, 0.08, 0.06), 5));
  for (let i = 0; i < 14; i++) T.push([-34 + i * 5 + R() * 3, -34 + R() * 3, 2, 6.5 + R() * 3.5]);
  for (let i = 0; i < 9; i++) T.push([-36 + R() * 3, -26 + i * 6, i % 4 ? 2 : 1, 7 + R() * 3]);
  T.push([6, -14, 0, 16 + R() * 3], [-12, 14, 1, 12], [30, 30, 0, 14 + R() * 4]);
  return { geo: mergeGeometries(G), trees: T };
}

function buildMast() {
  const G = [], H = 150, bands = 9;
  for (let i = 0; i < bands; i++) G.push(cyl(0.9 - i * 0.04, 0.9 - (i + 1) * 0.04, H / bands, { y: (i * H) / bands }, i % 2 ? col(0.55, 0.52, 0.5) : col(0.35, 0.05, 0.03), 6));
  for (let k = 0; k < 3; k++) { const a = (k / 3) * Math.PI * 2; G.push(part(new THREE.CylinderGeometry(0.04, 0.04, 112, 3), { x: Math.cos(a) * 30, y: 54, z: Math.sin(a) * 30, rz: -Math.cos(a) * 0.5, rx: Math.sin(a) * 0.5 }, col(0.12, 0.12, 0.12))); }
  return { geo: mergeGeometries(G), trees: [] };
}

function wallTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256; const g = cv.getContext('2d'), R = makeRng(7);
  g.fillStyle = '#e4e1d8'; g.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 32) { g.fillStyle = 'rgba(60,55,48,0.20)'; g.fillRect(x, 0, 2, 256); }
  for (let y = 0; y < 256; y += 24) { g.fillStyle = 'rgba(60,55,48,0.10)'; g.fillRect(0, y, 256, 1.5); }
  for (let i = 0; i < 90; i++) { g.fillStyle = `rgba(${R() < 0.5 ? '70,60,45' : '255,255,245'},${0.04 + R() * 0.1})`; g.fillRect(R() * 256, R() * 120, 1 + R() * 3, 20 + R() * 130); }
  for (let i = 0; i < 1200; i++) { g.fillStyle = `rgba(80,75,65,${R() * 0.12})`; g.fillRect(R() * 256, R() * 256, 1.5, 1.5); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; return t;
}

const LIGHT_VS = /* glsl */`
in vec3 aPos; in vec4 aCol; in vec2 aSz;   // aSz = world size, pulse phase (<0 steady)
uniform float uTime; uniform vec2 uRes;
out vec2 vQ; out vec3 vC;
void main(){
  float d=length(aPos-cameraPosition), px=2.*d/(uRes.y*projectionMatrix[1][1]+1e-4);
  float sz=max(aSz.x,2.2*px);
  float pulse=aSz.y<0.?1.:.03+pow(.5+.5*sin(uTime*2.2+aSz.y),6.)*1.;
  vC=aCol.rgb*pulse*min(1.,(aSz.x*aSz.x)/(sz*sz));
  vec3 r=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]), u=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  vQ=position.xy*2.;
  gl_Position=projectionMatrix*viewMatrix*vec4(aPos+(r*position.x+u*position.y)*sz,1.);
}`;
const LIGHT_FS = /* glsl */`precision highp float; in vec2 vQ; in vec3 vC; layout(location=0) out vec4 o;
void main(){ float r=length(vQ); float a=1.-smoothstep(.45,1.,r); if(a<=0.) discard; o=vec4(vC*(1.2-.6*r),a); }`;

// ------------------------------------------------------------------ module
let current = null;
const NO_CASTERS = new Float32Array(0);
/** Living trees near the camera as x, z, height, crown radius (m), nearest first; refreshed when the camera has moved 10 m. */
export const treeShadowCasters = () => (current ? current.casters() : NO_CASTERS);

export async function create(ctx) {
  const { renderer, layout, scene, U } = ctx, cam = ctx.camera;
  const { FARMS, terrainHeight, roadDist } = layout;

  const bark = bakedSets(renderer, ctx.quality.aniso).bark;
  const leaf = makeLeafAtlas(ctx.quality.aniso);
  const models = [];
  for (const key of SPECIES_KEYS) for (let v = 0; v < SPECIES[key].variants; v++) { const m = buildTree(key, v); m.ni = models.length; models.push(m); }
  const atlas = bakeAtlas(renderer, models, leaf, bark, ctx.quality.aniso);
  const bySpecies = SPECIES_KEYS.map((key) => models.filter((m) => m.key === key));

  // ---------------- near meshes: trunk, limbs and leaves of a variant are one draw
  const depthMat = treeDepthMaterial(U, leaf.map);
  const near = models.map((g) => {
    const S = SPECIES[g.key], cap = NEAR_CAP[g.key];
    const mat = new THREE.InstancedBufferAttribute(new Float32Array(cap * 16), 16).setUsage(THREE.DynamicDrawUsage);
    const st = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const st2 = new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2).setUsage(THREE.DynamicDrawUsage);
    g.geo.setAttribute('aTree', st); g.geo.setAttribute('aTree2', st2);
    const m = patchStandard(new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0, side: THREE.DoubleSide, alphaToCoverage: true }), U, {
      vertPars: TREE_VPARS, vertPos: TREE_VPOS, vertWorld: TREE_VWORLD,
      fragPars: `uniform sampler2D uLeaf, uLeafN, uBark, uBarkN; uniform vec3 uBarkCol, uBarkPale, uLeafTint;
        varying vec2 vTuv; varying vec4 vLf; varying vec3 vNl; varying vec2 vFd; varying vec2 vCl;${TREE_FPARS}`,
      fragColor: /* glsl */`{
        float cd=distance(vTiWorld,cameraPosition), fade=1.-smoothstep(${f1(NF0)},${f1(NF1)},cd);
        tiVisK=vLf.z; tiAo=vLf.y; tiLeafK=step(.5,vLf.x);
        if(tiLeafK>.5){
          // Sampled a level and a half sharper than the default, so single leaves hold their outline to a fair distance.
          // Magnified: a pixel-sharp edge. Minified: alpha is the share of the pixel the leaves cover.
          vec4 t=texture2D(uLeaf,vTuv,-1.5);
          float tpp=length(fwidth(vTuv)*vec2(2048.,768.))*.3536, a=clamp((t.a-.5)*max(1.,1.5/max(tpp,.02))+.5,0.,1.);
          // a card seen edge-on smears its leaves into streaks: let it go before that
          vec3 gN=normalize(cross(dFdx(vTiWorld),dFdy(vTiWorld))+1e-9); a*=smoothstep(.1,.38,abs(dot(gN,normalize(vTiWorld-cameraPosition))));
          // at the hand-over the leaves wear away from their edges; a uniform fade would show as a screen of dots
          a=clamp((a-(1.-fade))/max(fade,.3),0.,1.);
          if(a<.02) discard;    // more than half of a sprig card is empty: skip its lighting
          diffuseColor=vec4(tiTint(t.rgb*uLeafTint,vLf.w,vCl.x,vCl.y),a*smoothstep(.5,1.3,cd));
        } else diffuseColor=vec4(tiBark(texture2D(uBark,vTuv).rgb,vLf.w,vFd.y,uBarkCol,uBarkPale),vFd.x*fade);
      }`,
      fragRough: 'roughnessFactor=mix(.92,.5,tiLeafK);',
      // the shading normal is the clump's, not the card's, so it must not flip with the side being drawn
      fragNormal: /* glsl */`{
        vec3 nW=normalize(vNl);
        if(tiLeafK>.5) nW=tiLeafBend(tiLeafN(nW,texture2D(uLeafN,vTuv).xy*2.-1.),1.);
        else {
          vec3 mn=texture2D(uBarkN,vTuv).xyz*2.-1.; mn.xy*=1.6*(1.-.8*vLf.w)*(1.-smoothstep(20.,${f1(NF0)},distance(vTiWorld,cameraPosition)));
          vec3 q0=dFdx(vTiWorld), q1=dFdy(vTiWorld); vec2 s0=dFdx(vTuv), s1=dFdy(vTuv);
          vec3 q1p=cross(q1,nW), q0p=cross(nW,q0), T=q1p*s0.x+q0p*s1.x, B=q1p*s0.y+q0p*s1.y;
          float det=max(dot(T,T),dot(B,B)), sc=det==0.?0.:inversesqrt(det);
          nW=normalize(T*(mn.x*sc)+B*(mn.y*sc)+nW*mn.z);
        }
        tiNw=nW; normal=normalize((viewMatrix*vec4(nW,0.)).xyz);
      }`,
      fragOut: TREE_FOUT,
    }, { uLeaf: { value: leaf.map }, uLeafN: { value: leaf.normal }, uBark: { value: bark.map }, uBarkN: { value: bark.normalMap },
      uBarkCol: { value: new THREE.Vector3(...S.bark) }, uBarkPale: { value: new THREE.Vector3(...S.pale) }, uLeafTint: { value: new THREE.Vector3(...S.leafTint) } }, 'tree');
    const mesh = new THREE.InstancedMesh(g.geo, m, cap);
    mesh.instanceMatrix = mat; mesh.frustumCulled = false; mesh.castShadow = true; mesh.receiveShadow = false; mesh.count = 0; mesh.customDepthMaterial = depthMat; scene.add(mesh);
    return { mat, st, st2, mesh, cap, n: 0, h: g.h };
  });

  // ---------------- impostor mesh
  const impGeo = new THREE.InstancedBufferGeometry(); { const q = new THREE.PlaneGeometry(1, 1); q.translate(0, 0.5, 0); impGeo.index = q.index; for (const k of ['position', 'normal', 'uv']) impGeo.setAttribute(k, q.attributes[k]); }
  const iA = new THREE.InstancedBufferAttribute(new Float32Array(IMP_CAP * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const iB = new THREE.InstancedBufferAttribute(new Float32Array(IMP_CAP * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const iC = new THREE.InstancedBufferAttribute(new Float32Array(IMP_CAP * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const iD = new THREE.InstancedBufferAttribute(new Float32Array(IMP_CAP * 2), 2).setUsage(THREE.DynamicDrawUsage);
  impGeo.setAttribute('iA', iA); impGeo.setAttribute('iB', iB); impGeo.setAttribute('iC', iC); impGeo.setAttribute('iD', iD); impGeo.instanceCount = 0;
  const impMat = patchStandard(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, alphaToCoverage: true }), U, {
    vertPars: /* glsl */`
      attribute vec4 iA;   // base xyz, yaw
      attribute vec4 iB;   // variant, scale, share of the height that still stands, seed
      attribute vec4 iC;   // strip 0..1, shade height (m), flags (1 = a real tree takes over close by, 2 = never fades with range), bare variant
      attribute vec2 iD;   // lean of a storm-bent tree: metres sideways per metre of height
      uniform vec4 uVar[${atlas.n}]; uniform vec3 uVarS[${atlas.n}];
      varying vec2 vQ; varying vec4 vFr; varying vec4 vFb; varying vec3 vK; varying vec4 vW4; varying vec4 vIm; varying vec3 vRot;`,
    vertWorld: /* glsl */`{
      vec3 b=iA.xyz; int vi=int(iB.x+.5); vec3 sz=uVarS[vi];
      vec3 f=vec3(uCamPos.x-b.x,0.,uCamPos.z-b.z); f/=max(length(f),1e-3); vec3 r=vec3(f.z,0.,-f.x);
      float c=cos(iA.w), s=sin(iA.w); vec2 fl=vec2(c*f.x-s*f.z,s*f.x+c*f.z);
      // the two baked views either side of the real one; each holds pure for most of its span
      float fi=fract(atan(fl.x,fl.y)/6.2831853+1.)*${f1(FRAMES)}, k0=floor(fi);
      vK=vec3(k0,mod(k0+1.,${f1(FRAMES)}),smoothstep(.34,.66,fi-k0));
      float sc=iB.y, H=sz.y*sc; vec2 q=vec2(position.x,position.y*iB.z);
      vec3 wp=b+r*(q.x*sz.x*sc)+vec3(0.,(q.y-${BASE})*H,0.);
      vQ=vec2(uv.x,uv.y*iB.z); vFr=uVar[vi]; vFb=uVar[int(iC.w+.5)];
      float hh=max(wp.y-b.y,0.), k=clamp(hh/max(H,1.),0.,1.4);
      vec3 w=windAt(vec3(b.x,b.y+hh*.6+1.5,b.z)); float sp=length(w.xz); vec2 wd=w.xz/max(sp,.5);
      float gust=sin(uTime*(1.1+iB.w*.6)+b.x*.13+b.z*.11)*.3+sin(uTime*2.7+iB.w*9.)*.12;
      vec2 d=(w.xz+wd*3.)*(.0032*H)*k*k*(1.+gust)+wd*k*k*min(sp*.012,.9);
      float L=length(d), lim=hh*.62; if(L>lim) d*=lim/max(L,1e-3);
      wp.xz+=d+iD*hh; wp.y-=dot(d,d)/(2.*hh+2.);
      vec2 ls=vec2(c*uSunDir.x-s*uSunDir.z,s*uSunDir.x+c*uSunDir.z);
      vW4=vec4(max(ls.x,0.),max(-ls.x,0.),max(ls.y,0.),max(-ls.y,0.)); vW4*=vW4; vW4/=max(vW4.x+vW4.y+vW4.z+vW4.w,1e-6);
      vIm=vec4(iC.x,iC.y,b.y,iC.z); vRot=vec3(c,s,fract(iB.w*1.618));
      tiWorld=vec4(wp,1.); }`,
    fragPars: /* glsl */`uniform sampler2D uImpA, uImpB, uImpC;
      varying vec2 vQ; varying vec4 vFr; varying vec4 vFb; varying vec3 vK; varying vec4 vW4; varying vec4 vIm; varying vec3 vRot;${TREE_FPARS}
      // Foliage coverage is pushed toward all or nothing: a crown is leaf or sky, and a broad half-covered film would show
      // the multisample pattern as a screen of dots against a bright field. Bare twigs keep their true fractional coverage.
      // A crown only tens of pixels tall is a solid mass: each gap in it is smaller than a pixel, and four samples can only
      // answer with a white dot. The smaller it is drawn, the fuller it gets.
      float tiSmall(){ return 1.-smoothstep(18.,75.,1./max(fwidth(vQ.y),1e-4)); }
      float tiCov(float a, float leaf){ float sm=leaf*tiSmall();
        return clamp((a-mix(.42,.34,sm))*mix(1.,mix(1.35,1.9,sm),leaf)+mix(.42,.5,sm),0.,1.); }
      void tiImp(vec4 rc, out vec4 A, out vec4 B, out vec4 C){
        vec2 q=vec2(clamp(vQ.x,.004,.996),vQ.y), u0=rc.xy+vec2((vK.x+q.x)*rc.z,q.y*rc.w), u1=rc.xy+vec2((vK.y+q.x)*rc.z,q.y*rc.w);
        float bi=.5*tiSmall();
        // Two views cross-faded show two half-transparent trees. So the crown goes over from one to the other a clump at a time:
        // every part of it is solid throughout, and the outline only shuffles.
        float k=vK.z<.002?0.:vK.z>.998?1.:smoothstep(-.12,.12,vK.z*1.24-.62-(vnoise(vQ*vec2(24.,34.)+vRot.z*40.)*.55+vnoise(vQ*vec2(61.,83.)+vRot.z*70.)*.45-.5)*1.7);
        vec4 a0=texture2D(uImpA,u0,bi), a1=texture2D(uImpA,u1,bi), b0=texture2D(uImpB,u0), b1=texture2D(uImpB,u1); A=mix(a0,a1,k);
        // the surface comes from the views that have a tree here, by their share of it. Normals are octahedral codes: halfway between two of
        // them is a direction neither view has, which glares white against the sun, so one view's is taken whole.
        float ks=k*a1.a/max(k*a1.a+(1.-k)*a0.a,1e-4); B=vec4(ks<.5?b0.rg:b1.rg,mix(b0.ba,b1.ba,ks)); C=mix(texture2D(uImpC,u0),texture2D(uImpC,u1),ks); }`,
    fragColor: /* glsl */`{
      vec4 tA=vec4(0.), tB=vec4(.5,.5,.7,0.), tC=vec4(.7);
      if(vIm.x<.999) tiImp(vFr,tA,tB,tC);
      if(vIm.x>.001){
        // leaves go a patch at a time and show the bare limbs baked beneath
        float gone=step(hash12(floor(vQ*90.)+vIm.z),vIm.x*1.05)*tB.a; tA*=1.-gone;
        vec4 bA, bB, bC; tiImp(vFb,bA,bB,bC);
        // a wrecked tree has lost whole limbs, not only its leaves
        if(vIm.x>.97) bA*=max(step(.34,hash12(floor(vQ*vec2(3.,4.))+vIm.z+7.)),step(abs(vQ.x-.5),.1+.25*(1.-vQ.y)));
        float under=1.-tA.a, wt=tA.a/max(tA.a+bA.a*under,1e-4);
        tB=vec4(wt<.5?bB.rg:tB.rg,mix(bB.ba,tB.ba,wt)); tC=mix(bC,tC,wt); tA+=bA*under;
      }
      float cd=distance(vTiWorld,cameraPosition);
      float fin=mod(vIm.w,2.)>.5?smoothstep(${f1(IF0)},${f1(IF1)},cd):smoothstep(.5,2.5,cd), fout=vIm.w>1.5?1.:1.-smoothstep(${f1(FAR_F0)},${f1(WIN)},cd);
      if(tA.a<.015) discard;
      // drawn larger than it was baked, a crown would go soft: single leaves are put back at the edge and in the shading
      vec2 tx=vQ*vFr.zw*vec2(textureSize(uImpA,0)); float tfw=max(fwidth(tx.x),fwidth(tx.y)), mg=(1.-smoothstep(.5,1.15,tfw))*tB.a, mf=(1.-smoothstep(1.1,2.8,tfw))*tB.a, lfN=0.;
      if(mf>.01) lfN=(vnoise(tx*.40+vIm.z*5.)-.5)*.8*mf;
      if(mg>.01) lfN+=((vnoise(tx*.95+vIm.z*9.)-.5)*.9+(vnoise(tx*2.3+7.)-.5)*.75)*mg;
      tiAo=tB.b; tiLeafK=tB.a;
      vec3 tAlb=tA.rgb/max(tA.a,1e-3)*(1.+.85*lfN); tA.a=clamp(tA.a+lfN*1.5*smoothstep(1.,.6,tA.a),0.,1.);
      diffuseColor=vec4(mix(tAlb,tiTint(tAlb,.5,.5,vRot.z)/tiTint(vec3(1.),.5,.5,.5),tiLeafK),clamp((tiCov(tA.a,tiLeafK)-(1.-fin))/max(fin,.3),0.,1.)*fout*smoothstep(0.,.02,min(vQ.x,1.-vQ.x))*smoothstep(0.,1.,(1.-vQ.y)/max(fwidth(vQ.y)*2.,.004)-.5));   // the cell above must not bleed in over the crown
      vec3 nl=tiUnoct(tB.rg); tiNw=tiLeafBend(vec3(vRot.x*nl.x+vRot.y*nl.z,nl.y,-vRot.y*nl.x+vRot.x*nl.z),tiLeafK);
      tiVisK=dot(tC,vW4)*mix(.1,1.,smoothstep(vIm.y-2.,vIm.y+2.5,vTiWorld.y-vIm.z));
    }`,
    // a card stores the mean direction of many leaves: smooth as a balloon, it would glare in loops wherever it turns edge-on to a low
    // sun. The spread the mean lost comes back as roughness, and the glint is kept to the parts that face the eye.
    fragRough: 'roughnessFactor=mix(.92,.80,tiLeafK);',
    fragNormal: 'normal=normalize((viewMatrix*vec4(tiNw,0.)).xyz);',
    fragOut: TREE_FOUT.replace('smoothstep(-.1,.35,dot(tiNw,tV))', 'smoothstep(.12,.75,dot(tiNw,tV))'),
  }, { uImpA: { value: atlas.A }, uImpB: { value: atlas.B }, uImpC: { value: atlas.C }, uVar: { value: atlas.rects }, uVarS: { value: atlas.sizes } }, 'treeimp');
  const impMesh = new THREE.Mesh(impGeo, impMat); impMesh.frustumCulled = false; scene.add(impMesh);

  // ---------------- placement
  const cells = new Map(), keyOf = (i, j) => i * 65537 + j;
  const farmClose = (x, z, m) => { for (const f of FARMS) if (Math.hypot(x - f.x, z - f.z) < f.r + m) return true; return false; };
  const clearOfRoad = (x, z, m = 15) => roadDist(x, z) > m;
  let idc = 1;
  // the tornado sits left of north from the opening camera; keep tall crowns out of that sky
  const OPEN_X = 1.9, OPEN_Z = 430;
  const COT = 0, ELM = 1, CEDAR = 2, OSAGE = 3, PLUM = 4;
  const addTree = (list, x, z, sp, H, vPick = -1, dead = false) => {
    { const bf = FARMS[2], bx = x - bf.x, bz = z - bf.z, bd = Math.hypot(bx, bz); if (bd < 45 && bx < 0 && bz > -0.4 * bd) return; } // keep the barn readable from the yard
    if (H > 7) { const dx = x - OPEN_X, dz = z - OPEN_Z, d = Math.hypot(dx, dz), b = Math.atan2(dx, -dz); if (d > 450 && b < 0.06 && b > -0.75) H = 4.5 + 1.5 * hash(x, z, 13); }
    const S = SPECIES[SPECIES_KEYS[sp]], vs = bySpecies[sp], g = vs[vPick >= 0 ? vPick : Math.floor(hash(x * 10, z * 10, 5) * vs.length)];
    const seed = hash(x * 3, z * 3, 9), s = H / g.h;
    list.push({ id: idc++, x, z, y: terrainHeight(x, z) - 0.05, sp, g, s, H, rot: hash(x * 7, z * 7, 2) * 6.2832, seed: seed * 6 + 0.01,
      v0: S.strip[0], v1: S.strip[1], snapT: S.snapT[0] + (S.snapT[1] - S.snapT[0]) * hash(x, z, 3), snapY: (S.snapY[0] + (S.snapY[1] - S.snapY[0]) * hash(x, z, 4)) * Math.min(1, s * 1.2),
      snapPref: sp !== PLUM && hash(x, z, 6) < (sp === OSAGE ? 0.4 : 0.7), shade: 1e9, d: 0, strip: dead ? 1 : 0, snap: false, done: false, nk: -1, ik: -1, spawned: 0,
      dead, cut0: dead && hash(x, z, 17) < 0.6 ? H * (0.4 + 0.5 * hash(x, z, 18)) : 1e4, cut: 1e4, lx: 0, lz: 0 });
    const t = list[list.length - 1]; t.cut = t.cut0;
  };
  const getCell = (i, j) => {
    const key = keyOf(i, j); let c = cells.get(key);
    if (c) return c;
    c = { trees: [], gen: false }; cells.set(key, c); return c;
  };
  const cellAt = (x, z) => getCell(Math.floor(x / CELL), Math.floor(z / CELL));
  // Farmstead shelter: a double cedar row on the north side, cottonwoods and elms east and south, plum along the fences.
  // The west side, which faces the vortex, stays open.
  for (let fi = 0; fi < FARMS.length; fi++) {
    const f = FARMS[fi], put = (x, z, sp, H, dead = false) => {
      const dx = x - f.x, dz = z - f.z, len = Math.hypot(dx, dz) + 1e-3;
      if (-dx / len > 0.5 && len > f.r * 0.5) return;
      const o = f.drive === 1 ? [-1, 0] : f.drive === 2 ? [1, 0] : f.drive === 3 ? [0, -1] : [0, 1];
      if (dx * o[0] + dz * o[1] > 0 && Math.abs(dx * o[1] - dz * o[0]) < 7) return;
      if (!clearOfRoad(x, z, 14)) return;
      addTree(cellAt(x, z).trees, x, z, sp, H, -1, dead);
    };
    const R = makeRng(500 + fi);
    // the windbreak is decades old: gaps where cedars died, volunteers of every size, brush grown up along its north side
    for (let k = -8; k <= 8; k++) {
      const g1 = R(), g2 = R();
      if (g1 > 0.12) put(f.x + k * 4.4 + (R() - 0.5) * 2.4, f.z - f.r * 0.95 - R() * 3, CEDAR, 4.5 + R() * 5.5);
      if (g2 > 0.2) put(f.x + k * 4.8 + R() * 3, f.z - f.r * 0.95 - 5.5 - R() * 3, g2 < 0.72 ? CEDAR : ELM, g2 < 0.72 ? 5 + R() * 5 : 7 + R() * 7, g2 > 0.95);
      put(f.x + k * 4.6 + R() * 3, f.z - f.r * 0.95 - 10 - R() * 3, PLUM, 1.6 + R() * 1.8);
      if (R() < 0.5) put(f.x + k * 4.6 + R() * 3, f.z - f.r * 0.95 + 3.5 + R() * 2, PLUM, 1.2 + R() * 1.2);
    }
    for (let k = 0; k < 9; k++) { const a = R() * Math.PI * 2, rr = f.r * (0.7 + R() * 0.5); put(f.x + Math.cos(a) * rr, f.z + Math.sin(a) * rr, k < 5 ? COT : ELM, k < 5 ? 13 + R() * 9 : 6 + R() * 8); }
    for (let k = 0; k < 7; k++) { const a = -1 + R() * 2.2, rr = f.r + 8 + R() * 8; put(f.x + Math.cos(a) * rr, f.z + Math.sin(a) * rr, k % 2 ? PLUM : ELM, k % 2 ? 1.8 + R() * 1.2 : 5 + R() * 7); }
    // weeds and brush grown up along the edge of the yard where nothing is mown or driven
    for (let k = 0; k < 16; k++) { const a = R() * Math.PI * 2, rr = f.r * (0.86 + R() * 0.22); put(f.x + Math.cos(a) * rr, f.z + Math.sin(a) * rr, PLUM, 0.7 + R() * 0.9); }
  }
  // the old cottonwood that stands alone at the corner of the home place
  addTree(cellAt(46, 236).trees, 46, 236, COT, 19.5, 0);

  const FC = layout.FIELD_CELL ?? ROAD.L / 2;
  const creekA = (x) => -2250 + 260 * Math.sin(x / 830 + 0.4) + 90 * Math.sin(x / 270 + 1);
  const creekB = (z) => 1700 + 220 * Math.sin(z / 760);
  const SLOT = 3.4;
  const genCell = (c, i, j) => {
    c.gen = true; const x0 = i * CELL, z0 = j * CELL, L = c.trees;
    const place = (x, z, sp, H, m = 15, dead = false) => { if (x >= x0 && x < x0 + CELL && z >= z0 && z < z0 + CELL && clearOfRoad(x, z, m) && !farmClose(x, z, 12)) addTree(L, x, z, sp, H, -1, dead); };
    // Field lines at the half mile. A stretch is an osage hedge (one dense row with the odd tree grown through it), a
    // planted shelterbelt (cedar, elm and shrub rows) or a neglected fence line with volunteers; most have nothing.
    // Every stretch thins out over its last thirty metres into low brush instead of stopping at a full-height tree.
    for (let axis = 0; axis < 2; axis++) {
      const o = axis === 0 ? ROAD.NS0 : ROAD.EW0, o2 = axis === 0 ? ROAD.EW0 : ROAD.NS0, lo = axis === 0 ? x0 : z0, ln = axis === 0 ? z0 : x0;
      for (let k = Math.ceil((lo - 12 - o) / FC); o + k * FC < lo + CELL + 12; k++) {
        if (!(k & 1)) continue;
        const lineC = o + k * FC, at = (along, off, sp, H, dead) => place(axis === 0 ? lineC + off : along, axis === 0 ? along : lineC + off, sp, H, 15, dead);
        for (let t = Math.floor((ln - 4) / SLOT); t * SLOT < ln + CELL + 4; t++) {
          const along = t * SLOT + (hash(k, t, 3 + axis) - 0.5) * 2.6, q = (along - o2) / FC, seg = Math.floor(q), u = q - seg;
          const hk = hash(k, seg, 11 + axis), r = hash(k, t, 31 + axis), r2 = hash(k, t, 37 + axis), r3 = hash(k, t, 41 + axis), wave = noise1(along / 19, k * 7 + axis), big = noise1(along / 67, k * 5 + axis + 9);
          if (hk > 0.34) { if (r < 0.006) at(along, (r2 - 0.5) * 3, r2 < 0.4 ? CEDAR : r2 < 0.7 ? ELM : PLUM, r2 < 0.4 ? 3 + r2 * 9 : r2 < 0.7 ? 6 + r2 * 6 : 1.6 + r2); continue; }
          const e = Math.min(u - (0.03 + 0.2 * hash(k, seg, 51)), 0.97 - 0.25 * hash(k, seg, 53) - u) * FC; if (e < 0) continue;
          const endK = Math.min(1, e / 30), gap = noise1(along / 41, k * 3 + axis + 20) < -0.62;
          if (gap || r3 > endK * 1.6 + 0.15) { if (r < 0.3 && !gap) at(along, (r2 - 0.5) * 4, PLUM, 1 + r2 * 1.6); continue; }
          const off = (r2 - 0.5) * 2.2, hs = 0.5 + 0.5 * endK;
          if (hk < 0.19) {
            // no two trees in an old hedge are the same height: some were cut for posts, some died back, some got away
            const h4 = hash(k, t, 47 + axis); if (h4 > 0.16) at(along, off, h4 > 0.86 ? CEDAR : OSAGE, (h4 > 0.86 ? 4 + 5 * r2 : 2.7 + 1.3 * wave + 1.5 * big + 6 * r2 * r2 + 1.2 * r3) * hs, r > 0.95);
            if (r < 0.1) at(along + 1.5, off + 0.8, ELM, (6.5 + r2 * 9) * hs); else if (r < 0.14) at(along + 1.5, off - 1, COT, (11 + r2 * 9) * hs);
            else if (r > 0.78) at(along, off + (r2 < 0.5 ? 3.2 : -3.2), PLUM, 1.3 + r3 * 1.6);
          } else if (hk < 0.29) {
            if (r > 0.14) at(along, -5 + off, CEDAR, (3.2 + 1.6 * wave + 1.4 * big + 5.6 * r2 * r2 + r3) * hs);
            if (!(t & 1) && r2 > 0.16) at(along, off * 1.4, ELM, (5.5 + 2.5 * wave + 2 * big + 9 * r * r) * hs, r3 > 0.92);
            if (r < 0.75) at(along, 5.5 + off, r < 0.6 ? PLUM : CEDAR, r < 0.6 ? 1.5 + r2 * 1.9 : 2.5 + r2 * 4);
            if (r3 < 0.55) at(along, -9 + off, PLUM, 1.3 + r * 1.6);
          } else if (wave > -0.1 && r < 0.42) at(along, off * 2, r2 < 0.38 ? ELM : r2 < 0.62 ? CEDAR : r2 < 0.86 ? PLUM : OSAGE, r2 < 0.38 ? 6 + r * 14 : r2 < 0.62 ? 3 + r * 12 : r2 < 0.86 ? 1.5 + r * 3 : 5 + r * 5);
        }
      }
    }
    // Creek bottoms. The channel wanders; the wood along it swells to a gallery of cottonwoods and pinches to a string of
    // shrubs, and never ends square. Old trees stand over elm, hackberry and cedar of every age, snags among them, and a
    // skirt of plum and dogwood brush along both edges hides nearly every trunk from the fields.
    const wood = (t, s0, st, c0, d, put) => {
      const w = 4 + 20 * d * (0.75 + 0.25 * noise1(st / 37, s0 + 11)), tall = 0.55 + 0.45 * (0.5 + 0.5 * noise1(st / 53, s0 + 5));
      if (d < 0.12) { if (hash(t, 0, s0) < 0.25 + d * 3) put(c0 + (hash(t, 1, s0) - 0.5) * 8, PLUM, 1.2 + hash(t, 2, s0) * 2.2); return; }
      for (let q = 0; q < 5; q++) {        // canopy and mid-storey, anywhere across the strip
        const r = hash(t, q, s0), r2 = hash(t, q, s0 + 1), r3 = hash(t, q, s0 + 2); if (r > d * 0.82) continue;
        const f = (r2 - 0.5) * 2, off = f * w, hh = hash(t, q, s0 + 8), env = (8 + 17 * d * tall) * (1 - 0.5 * f * f), H = clamp(env * (0.4 + 0.5 * hh + 0.45 * hh ** 4), 4, 22);
        if (r3 < 0.07) put(c0 + off, H > 10 ? COT : ELM, H * 0.85, true);
        else if (r3 < 0.62) put(c0 + off, H > 9.5 ? COT : ELM, H);
        else if (r3 < 0.86) put(c0 + off, ELM, Math.max(4, H * 0.62));
        else put(c0 + off, r3 < 0.93 ? CEDAR : OSAGE, 3.5 + r * 7);
      }
      for (let q = 0; q < 3; q++) {        // brush and saplings under the trees
        const r = hash(t, q, s0 + 3), off = (hash(t, q, s0 + 4) - 0.5) * 2 * w;
        if (r < 0.62) put(c0 + off, PLUM, 1.6 + r * 3.6); else if (r < 0.78) put(c0 + off, r < 0.72 ? ELM : CEDAR, 3 + (r - 0.62) * 22);
      }
      for (const sd of [-1, 1]) {          // the skirt: a wall of brush along each edge, with outliers in the field
        const r = hash(t, sd, s0 + 6), r2 = hash(t, sd, s0 + 7);
        if (r < 0.93) put(c0 + sd * (w + 1 + r2 * 3), PLUM, 1.8 + r * 2.2 + 2.2 * r2 ** 3);
        if (r2 < 0.6) put(c0 + sd * (w - 2.5 + r * 2), r2 < 0.12 ? ELM : PLUM, r2 < 0.12 ? 4 + r * 4 : 1.6 + r * 2.2);
        if (r2 > 0.72) put(c0 + sd * (w + 5 + r * 6), r2 > 0.94 ? CEDAR : PLUM, r2 > 0.94 ? 2 + r * 3 : 0.9 + r * 1.3);
      }
    };
    const dens = (v) => smoothstep(-0.5, -0.05, v);
    for (let t = Math.floor((x0 - 8) / 5); t * 5 < x0 + CELL + 8; t++) {
      const x = t * 5 + (hash(t, 1, 51) - 0.5) * 5, d = dens(noise1(x / 150, 7) + 0.25 * noise1(x / 31, 17)); if (d <= 0 && hash(t, 3, 51) > 0.1) continue;
      const zc = creekA(x) + 16 * noise1(x / 58, 3); if (zc < z0 - 70 || zc > z0 + CELL + 70) continue;
      wood(t, 53, x, zc, d, (z, sp, H, dead) => place(x + (hash(t, z | 0, 55) - 0.5) * 5, z, sp, H, 14, dead));
    }
    for (let t = Math.floor((z0 - 8) / 5); t * 5 < z0 + CELL + 8; t++) {
      const z = t * 5 + (hash(t, 2, 51) - 0.5) * 5, d = dens(noise1(z / 150, 9) + 0.25 * noise1(z / 31, 19)); if (d <= 0 && hash(t, 4, 51) > 0.1) continue;
      const xc = creekB(z) + 16 * noise1(z / 58, 4); if (xc < x0 - 70 || xc > x0 + CELL + 70) continue;
      wood(t, 63, z, xc, d, (x, sp, H, dead) => place(x, z + (hash(t, x | 0, 65) - 0.5) * 5, sp, H, 14, dead));
    }
    // lone stands are small clumps of mixed heights round an old homesite or a pond, not single giants
    if (hash(i, j, 5) < 0.085) {
      const cx = x0 + hash(i, j, 7) * CELL, cz = z0 + hash(i, j, 8) * CELL, n = 3 + Math.floor(hash(i, j, 15) * 7), big = hash(i, j, 16) < 0.4;
      for (let q = 0; q < n; q++) {
        const r = hash(i, j, 20 + q), a = hash(i, j, 40 + q) * 6.283, rr = 3 + hash(i, j, 60 + q) * 10, h2 = hash(i, j, 80 + q);
        const x = cx + Math.cos(a) * rr * 1.8, z = cz + Math.sin(a) * rr;
        if (r < 0.3) place(x, z, CEDAR, 4 + h2 * 5, 18); else if (r < 0.55) place(x, z, ELM, 6 + h2 * 6, 18); else if (r < 0.72) place(x, z, PLUM, 1.5 + h2 * 1.5, 18);
        else if (big) place(x, z, COT, 11 + h2 * 9, 18); else place(x, z, OSAGE, 4.5 + h2 * 3, 18);
      }
    }
  };
  // Trees stand in each other's shade when the sun is this low: the height up to which the row or wood up-sun darkens a tree.
  const shadeOf = (t) => {
    let top = -50; const reach = 170;
    const xa = Math.min(t.x, t.x + SUN_X * reach) - 14, xb = Math.max(t.x, t.x + SUN_X * reach) + 14, za = Math.min(t.z, t.z + SUN_Z * reach) - 14, zb = Math.max(t.z, t.z + SUN_Z * reach) + 14;
    for (let ci = Math.floor(xa / CELL); ci <= Math.floor(xb / CELL); ci++) for (let cj = Math.floor(za / CELL); cj <= Math.floor(zb / CELL); cj++) {
      const c = getCell(ci, cj); if (!c.gen) genCell(c, ci, cj);
      for (const n of c.trees) {
        if (n === t) continue;
        const dx = n.x - t.x, dz = n.z - t.z, a = dx * SUN_X + dz * SUN_Z; if (a < 1.5 || a > reach) continue;
        const l = Math.abs(dx * SUN_Z - dz * SUN_X), rn = n.g.hw * n.s * 0.8 + 1; if (l > rn) continue;
        const h = n.y - t.y + n.H * (0.9 - 0.35 * (l / rn) * (l / rn)) - a * SUN_TAN;
        if (h > top) top = h;
      }
    }
    return top;
  };

  // ---------------- instance slots
  let cand = [], candX = 1e9, candZ = 1e9, asX = 1e9, asZ = 1e9, dirty = true, castDirty = false, impN = 0, frame = 0;
  const nearList = [], hzTrees = [], byD = (a, b) => a.d - b.d;
  const gather = () => {
    cand = []; candX = cam.position.x; candZ = cam.position.z;
    const i0 = Math.floor((candX - WIN) / CELL), i1 = Math.floor((candX + WIN) / CELL), j0 = Math.floor((candZ - WIN) / CELL), j1 = Math.floor((candZ + WIN) / CELL);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const c = getCell(i, j); if (!c.gen) genCell(c, i, j);
      for (const t of c.trees) { const dx = t.x - candX, dz = t.z - candZ; if (dx * dx + dz * dz < WIN * WIN) cand.push(t); }
    }
    for (const t of cand) if (t.shade === 1e9) t.shade = shadeOf(t);
  };
  const writeImp = (k, t, flags) => {
    const o = k * 4, g = t.g, S = SPECIES[g.key], snapped = t.snap;
    iA.array[o] = t.x; iA.array[o + 1] = t.y; iA.array[o + 2] = t.z; iA.array[o + 3] = t.rot;
    iB.array[o] = g.gi; iB.array[o + 1] = t.s; iB.array[o + 2] = t.cut < 1e3 ? clamp(t.cut / (S.cellH * t.s) + BASE, 0.05, 1) : 1; iB.array[o + 3] = t.seed;
    iC.array[o] = snapped ? 1 : t.strip; iC.array[o + 1] = t.shade; iC.array[o + 2] = flags; iC.array[o + 3] = g.bi; iD.array[k * 2] = t.lx; iD.array[k * 2 + 1] = t.lz;
  };
  const writeState = (t) => {
    if (t.nk >= 0) { const n = near[t.g.ni], a = n.st.array, o = t.nk * 4; a[o] = t.strip; a[o + 1] = t.cut < 1e3 ? t.cut / t.s : 1e4; a[o + 2] = t.seed; a[o + 3] = t.H; n.st2.array[t.nk * 2] = t.shade; putMatrix(n.mat.array, t.nk * 16, t, t.s); n.st.needsUpdate = n.st2.needsUpdate = n.mat.needsUpdate = true; }
    if (t.ik >= 0) { writeImp(t.ik, t, t.nk >= 0 ? 1 : 0); iB.needsUpdate = iC.needsUpdate = iD.needsUpdate = true; }
  };
  const putMatrix = (arr, o, t, sc) => {
    const c = Math.cos(t.rot) * sc, s = Math.sin(t.rot) * sc;
    arr[o] = c; arr[o + 1] = 0; arr[o + 2] = -s; arr[o + 3] = 0; arr[o + 4] = t.lx * sc; arr[o + 5] = sc; arr[o + 6] = t.lz * sc; arr[o + 7] = 0;   // the up axis is sheared over for a storm-bent tree
    arr[o + 8] = s; arr[o + 9] = 0; arr[o + 10] = c; arr[o + 11] = 0; arr[o + 12] = t.x; arr[o + 13] = t.y; arr[o + 14] = t.z; arr[o + 15] = 1;
  };
  // Living crowns near the camera for the shadow system: x, z, height, crown radius (m), nearest first.
  const CASTER_CAP = 768, CASTER_R = 520, casters = new Float32Array(CASTER_CAP * 4), casterList = []; let casterView = casters.subarray(0, 0);
  const listCasters = () => {
    casterList.length = 0;
    for (const t of cand) if (t.d < CASTER_R && t.H > 2.5 && t.strip < 0.6 && !t.snap) casterList.push(t);
    casterList.sort(byD);
    const n = Math.min(casterList.length, CASTER_CAP);
    for (let k = 0; k < n; k++) { const t = casterList[k], o = k * 4; casters[o] = t.x; casters[o + 1] = t.z; casters[o + 2] = t.H; casters[o + 3] = t.g.hw * t.s * 0.82; }
    if (casterView.length !== n * 4) casterView = casters.subarray(0, n * 4);
  };
  const assign = () => {
    asX = cam.position.x; asZ = cam.position.z; dirty = false; impN = 0; nearList.length = 0; for (const n of near) n.n = 0;
    for (const t of cand) { const dx = t.x - asX, dz = t.z - asZ; t.d = Math.sqrt(dx * dx + dz * dz); t.nk = t.ik = -1; if (t.d < NEAR_OUT) nearList.push(t); }
    // the nearest trees of each variant get real geometry; in a thick wood the rest stay impostors
    nearList.sort(byD);
    for (const t of nearList) { const n = near[t.g.ni]; if (n.n < n.cap) t.nk = n.n++; }
    for (const t of cand) { if ((t.nk < 0 || t.d > IMP_IN) && impN < IMP_CAP) t.ik = impN++; if (t.nk >= 0 || t.ik >= 0) writeState(t); }
    for (const t of hzTrees) if (impN < IMP_CAP) writeImp(impN++, t, 2);
    listCasters();
    for (const n of near) { n.mesh.count = n.n; n.mat.needsUpdate = true; n.st.needsUpdate = n.st2.needsUpdate = true; }
    impGeo.instanceCount = impN; iA.needsUpdate = iB.needsUpdate = iC.needsUpdate = iD.needsUpdate = true;
  };

  // ---------------- storm damage
  const _w = new THREE.Vector3(), _p = new THREE.Vector3(), _v = new THREE.Vector3();
  let branchBudget = 0;
  const shed = (t, n, wind) => {
    const sp = ctx.debris?.spawn; if (!sp) return;
    if (Math.hypot(t.x - cam.position.x, t.z - cam.position.z) > 700) return;
    for (let k = 0; k < n && branchBudget > 0; k++, branchBudget--) {
      _p.set(t.x + (hash(t.id, t.spawned, 1) - 0.5) * 5, t.y + t.H * (0.45 + 0.4 * hash(t.id, t.spawned, 2)), t.z + (hash(t.id, t.spawned, 3) - 0.5) * 5);
      _v.copy(wind).multiplyScalar(0.55 + 0.3 * hash(t.id, t.spawned, 4)); _v.y += 3 + 5 * hash(t.id, t.spawned, 5); t.spawned++;
      ctx.debris.spawn('branch', _p.clone(), _v.clone(), { scale: 0.7 + hash(t.id, t.spawned, 6) * 1.1 });
    }
  };
  const live = () => {
    const S = ctx.storm; branchBudget = 3; frame++;
    const lim = Math.max(S.Rc * 4.2, 420), lim2 = lim * lim;
    for (let n = 0; n < cand.length; n++) {
      const t = cand[n]; if (t.done) continue;
      const dx = t.x - S.x; if (dx > lim) continue;
      const dz = t.z - S.z, d2 = dx * dx + dz * dz;
      if (d2 > lim2 && dx > 0) continue;
      if (d2 > (S.Rc * 2) ** 2 && ((frame + t.id) & 3)) continue;
      let strip = t.strip, snap = t.snap, burst = 0;
      if (d2 < lim2) {
        S.windAt(t.x, t.y + t.H * 0.55, t.z, _w); const w = _w.length();
        const target = smoothstep(t.v0, t.v1, w); if (target > strip) strip = target;
        if (!snap && w > t.snapT) { snap = true; strip = 1; burst = 4; }
      }
      if (dx < 0 && S.hit(t.x, t.z, 1)) { if (!snap && t.snapPref) snap = true; strip = 1; }
      if (dx < -Math.max(S.R * 3, 500)) t.done = true;
      if (strip > t.strip + 0.02 || snap !== t.snap) {
        const steps = Math.floor(strip * 3) - Math.floor(t.strip * 3);
        if (t.sp !== PLUM && dx > -120 && (steps > 0 || burst)) { S.windAt(t.x, t.y + t.H * 0.55, t.z, _w); shed(t, burst || steps, _w); }
        if (t.sp !== PLUM && strip > 0.6 && t.lx === 0 && t.lz === 0) {
          // bent over downwind for good; where the wind of the moment is not known the track direction stands in
          const m = 0.04 + 0.36 * hash(t.id, 5, 1) ** 2; let wx = _w.x, wz = _w.z;
          if (d2 >= lim2 || wx * wx + wz * wz < 400) { const a = (hash(t.id, 5, 2) - 0.5) * 1.8; wx = Math.cos(a); wz = Math.sin(a); }
          const wl = Math.hypot(wx, wz); t.lx = (wx / wl) * m; t.lz = (wz / wl) * m;
        }
        if (snap) t.cut = Math.min(t.cut, t.snapY); else if (strip > 0.97 && t.cut > 1e3 && t.sp !== PLUM && hash(t.id, 5, 3) < 0.4) t.cut = t.H * (0.4 + 0.45 * hash(t.id, 5, 4));
        const lost = (strip > 0.6) !== (t.strip > 0.6) || snap !== t.snap;
        t.strip = strip; t.snap = snap; writeState(t); if (lost) castDirty = true;
      }
    }
  };

  // ---------------- horizon
  const wallTex = wallTexture();
  const horizonHooks = { fragPars: 'uniform sampler2D uWall;', fragColor: `{ vec3 wp=vTiWorld; vec3 gn=normalize(cross(dFdx(wp),dFdy(wp))+1e-6); float ax=abs(gn.x),az=abs(gn.z);
      vec2 uvw=abs(gn.y)>.7?wp.xz*.045:(ax>az?vec2(wp.z,wp.y):vec2(wp.x,wp.y))*.045; diffuseColor.rgb*=texture2D(uWall,uvw).rgb*1.1; }` };
  const hMat = (key) => patchStandard(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 }), U, horizonHooks, { uWall: { value: wallTex } }, key);
  const mk = (b, key, cap) => { const m = new THREE.InstancedMesh(b.geo, hMat(key), cap); m.frustumCulled = false; m.count = 0; m.userData.trees = b.trees; scene.add(m); return m; };
  const hTown = mk(buildTown(), 'hztown', 8), hFarm = [mk(buildFarm(0), 'hzfarm0', 40), mk(buildFarm(1), 'hzfarm1', 40)], hMast = mk(buildMast(), 'hzmast', 10);
  const LIGHT_CAP = 600;
  const lgeo = new THREE.InstancedBufferGeometry(); const q = new THREE.PlaneGeometry(1, 1); lgeo.index = q.index; lgeo.setAttribute('position', q.attributes.position);
  const lPos = new THREE.InstancedBufferAttribute(new Float32Array(LIGHT_CAP * 3), 3), lCol = new THREE.InstancedBufferAttribute(new Float32Array(LIGHT_CAP * 4), 4), lSz = new THREE.InstancedBufferAttribute(new Float32Array(LIGHT_CAP * 2), 2);
  lgeo.setAttribute('aPos', lPos); lgeo.setAttribute('aCol', lCol); lgeo.setAttribute('aSz', lSz); lgeo.instanceCount = 0;
  const lights = new THREE.Mesh(lgeo, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, uniforms: withCommon(U, {}), vertexShader: LIGHT_VS, fragmentShader: LIGHT_FS, alphaToCoverage: true, side: THREE.DoubleSide }));
  lights.frustumCulled = false; scene.add(lights);

  let hzX = 1e9, hzZ = 1e9;
  const _m = new THREE.Matrix4(), _qq = new THREE.Quaternion(), _s = new THREE.Vector3(), _t = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
  const rebuildHorizon = () => {
    hzX = cam.position.x; hzZ = cam.position.z; hzTrees.length = 0;
    let nT = 0, nF = [0, 0], nM = 0, nL = 0;
    // the shade trees of a far town or farmstead are the same impostors as every other tree
    const place = (mesh, n, x, z, yaw, sc = 1) => {
      _t.set(x, terrainHeight(x, z) - 1.2, z); _qq.setFromAxisAngle(_up, yaw); _s.set(sc, sc, sc); _m.compose(_t, _qq, _s); mesh.setMatrixAt(n, _m);
      const c = Math.cos(yaw), s = Math.sin(yaw);
      for (const [lx, lz, sp, H] of mesh.userData.trees) {
        const wx = x + (lx * c + lz * s) * sc, wz = z + (-lx * s + lz * c) * sc, vs = bySpecies[sp], g = vs[Math.floor(hash(wx, wz, 5) * vs.length)];
        hzTrees.push({ x: wx, y: terrainHeight(wx, wz) - 0.4, z: wz, g, s: (H * sc) / g.h, rot: hash(wx, wz, 2) * 6.2832, seed: hash(wx, wz, 9) * 6, shade: -50, strip: 0, snap: false, snapY: 0, cut: 1e4, lx: 0, lz: 0 });
      }
    };
    const light = (lx, ly, lz, yaw, x, z, r, g, b, size, phase) => {
      if (nL >= LIGHT_CAP) return; const c = Math.cos(yaw), s = Math.sin(yaw), wx = x + lx * c + lz * s, wz = z - lx * s + lz * c;
      const gain = g < 0.1 ? 160 : 55;
      lPos.setXYZ(nL, wx, terrainHeight(wx, wz) - 1.2 + ly, wz); lCol.setXYZW(nL, r * gain, g * gain, b * gain, 1); lSz.setXY(nL, size, phase); nL++;
    };
    const quant = (v, o, L, h) => o + (Math.round((v - o) / L - 0.5) + 0.5) * L + (h - 0.5) * 260;
    const si0 = Math.floor((hzX - HORIZON_R) / HORIZON_S), si1 = Math.floor((hzX + HORIZON_R) / HORIZON_S), sj0 = Math.floor((hzZ - HORIZON_R) / HORIZON_S), sj1 = Math.floor((hzZ + HORIZON_R) / HORIZON_S);
    const items = [];
    for (let i = si0; i <= si1; i++) for (let j = sj0; j <= sj1; j++) {
      const rx = (k, s) => (i + 0.1 + 0.8 * hash(i, j, k + s)) * HORIZON_S, rz = (k, s) => (j + 0.1 + 0.8 * hash(i, j, k + s + 50)) * HORIZON_S;
      const pin = (i === 0 && j === -2);
      if (pin) { items.push(['town', -300, -2900, 0.05]); items.push(['farm', 1000, -2300, 0.6, 0]); }
      else if (hash(i, j, 1) < 0.05) items.push(['town', quant(rx(10, 0), ROAD.NS0, ROAD.L, hash(i, j, 12)), quant(rz(10, 0), ROAD.EW0, ROAD.L, hash(i, j, 13)), hash(i, j, 14) * 6.28]);
      const nf = Math.floor(hash(i, j, 2) * 3.4); for (let f = 0; f < nf; f++) items.push(['farm', quant(rx(20, f * 3), ROAD.NS0, ROAD.L, hash(i, j, 22 + f)), quant(rz(20, f * 3), ROAD.EW0, ROAD.L, hash(i, j, 26 + f)), hash(i, j, 30 + f) * 6.28, f & 1]);
      if (i === 1 && j === -2) items.push(['mast', 2900, -3200, 0]); else if (hash(i, j, 3) < 0.1) items.push(['mast', rx(40, 0), rz(40, 0), 0]);
      if (i === -1 && j === -2) items.push(['farm', -350, -2900, 2.2, 1]);
    }
    for (const [kind, x, z, yaw, vv] of items) {
      const d = Math.hypot(x - hzX, z - hzZ); if (d > HORIZON_R || d < 300) continue;
      if (FARMS.some((f) => Math.hypot(f.x - x, f.z - z) < 500)) continue;
      if (kind === 'town' && nT < 8) {
        place(hTown, nT++, x, z, yaw, Math.abs(x + 300) < 1 ? 1.3 : 1);
        for (let k = 0; k < 6; k++) light(-100 + k * 36, 7, 70 + (k & 1) * 46, yaw, x, z, 1.0, 0.82, 0.5, 0.45, -1);
        light(7, 67, 4.2, yaw, x, z, 1.0, 0.04, 0.02, 1.0, 0);   // elevator leg beacon
      } else if (kind === 'farm' && nF[vv] < 40) {
        place(hFarm[vv], nF[vv]++, x, z, yaw); light(-14, 9, -6, yaw, x, z, 1.0, 0.8, 0.45, 0.5, -1);
      } else if (kind === 'mast' && nM < 10) {
        place(hMast, nM++, x, z, 0); light(0, 151, 0, 0, x, z, 1.0, 0.03, 0.015, 1.4, x * 0.01);
        for (const hy of [50, 100]) light(0, hy, 0, 0, x, z, 0.8, 0.02, 0.01, 0.8, -1);
      }
    }
    hTown.count = nT; hMast.count = nM; hFarm[0].count = nF[0]; hFarm[1].count = nF[1];
    for (const m of [hTown, hMast, ...hFarm]) m.instanceMatrix.needsUpdate = true;
    lPos.needsUpdate = lCol.needsUpdate = lSz.needsUpdate = true; lgeo.instanceCount = nL; dirty = true;
  };

  const reset = () => {
    for (const c of cells.values()) for (const t of c.trees) { t.strip = t.dead ? 1 : 0; t.snap = false; t.done = false; t.spawned = 0; t.cut = t.cut0; t.lx = t.lz = 0; }
    dirty = true; candX = 1e9;
  };

  rebuildHorizon();
  current = { casters: () => casterView };
  return {
    update() {
      const p = cam.position;
      if (Math.abs(p.x - hzX) + Math.abs(p.z - hzZ) > 500) rebuildHorizon();
      if (Math.abs(p.x - candX) + Math.abs(p.z - candZ) > CAND_MOVE) { gather(); dirty = true; }
      if (candX === 1e9) { gather(); dirty = true; }
      if (dirty || Math.abs(p.x - asX) + Math.abs(p.z - asZ) > REASSIGN) assign();
      live();
      if (castDirty && frame % 30 === 0) { listCasters(); castDirty = false; }
    },
    reset,
    /** Float32Array of x, z, height, crown radius for each living tree within about 500 m of the camera, nearest first. */
    treeShadowCasters: () => casterView,
  };
}

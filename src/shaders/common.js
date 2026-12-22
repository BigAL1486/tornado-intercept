// GLSL shared by every material, plus the single global uniform block `U`.
// All names here are part of the module contract (see CONTRACT.md).
import * as THREE from 'three';
import { ROAD, SUN_DIR, SUN_COL, SUN_POWER } from '../core/config.js';
import { FARMS, FIELD_N, FIELD_CELL, fieldData, TRACK } from '../world/layout.js';
import { makeTrackTexture } from '../world/storm.js';

/** Half-extent (m) of the wide shadow map across the sun and up its own vertical axis; see render/farShadow.js. */
export const FAR_SH_W = 1000, FAR_SH_H = 136;

const f = (n) => { const s = String(n); return /[.e]/.test(s) ? s : s + '.0'; };

export function createUniforms() {
  const fieldTex = new THREE.DataTexture(fieldData.slice(), FIELD_N, FIELD_N, THREE.RedFormat, THREE.UnsignedByteType);
  const noShadow = new THREE.DataTexture(new Float32Array([0, -4000, 0, -4000]), 1, 1, THREE.RGBAFormat, THREE.FloatType); noShadow.needsUpdate = true;
  fieldTex.wrapS = fieldTex.wrapT = THREE.RepeatWrapping; fieldTex.unpackAlignment = 1; fieldTex.needsUpdate = true;
  return {
    uTime: { value: 0 }, uDt: { value: 0.016 }, uFrame: { value: 0 },
    uCamPos: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(...SUN_DIR) },
    uSunCol: { value: new THREE.Vector3(...SUN_COL).multiplyScalar(SUN_POWER) },
    uTor: { value: new THREE.Vector4() },      // x, z, ground radius R, intensity 0..1
    uTor2: { value: new THREE.Vector4() },     // cloud base H, top radius Rt, lean x, lean z
    uTor3: { value: new THREE.Vector4() },     // Rc, Vmax, rope 0..1, ground y
    uTorVel: { value: new THREE.Vector2() },
    uFlash: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 900, 0, 0)) }, // xyz + intensity, lightning sources
    uFlashAmb: { value: 0 },                   // summed scene flash 0..~3
    uWet: { value: 0.35 },                     // road wetness 0..1 round the player
    uRain: { value: 0.1 },                     // rain intensity at the camera 0..1
    uTrack: { value: makeTrackTexture() },
    uField: { value: fieldTex },
    uFarms: { value: FARMS.map((a) => new THREE.Vector4(a.x, a.z, a.r, a.drive)) },
    uTruckPos: { value: new THREE.Vector4(0, 0, 0, 0) },  // xyz, speed
    uFarSh: { value: noShadow },               // long shadows beyond the sun's own shadow map
    uFarShO: { value: new THREE.Vector3() },   // its centre
    uFarShN: { value: new THREE.Vector2() },   // centre of the near shadow box in its axes
    uSceneDepth: { value: null },              // hardware depth of the opaque pass
    uSceneColor: { value: null },              // HDR composite, valid in the glass pass only
    uRes: { value: new THREE.Vector2(1, 1) },  // main target size in pixels
    uNearFar: { value: new THREE.Vector2(0.1, 14000) },
  };
}

export const GLSL_UNIFORMS = /* glsl */`
uniform float uTime, uDt, uFrame, uFlashAmb, uWet, uRain;
uniform vec3 uCamPos, uSunDir, uSunCol;
uniform vec4 uTor, uTor2, uTor3, uTruckPos;
uniform vec4 uFlash[4];
uniform vec4 uFarms[${FARMS.length}];
uniform vec2 uTorVel, uRes, uNearFar;
uniform sampler2D uTrack, uField;
uniform highp sampler2D uFarSh; uniform vec3 uFarShO; uniform vec2 uFarShN;
`;

export const GLSL_NOISE = /* glsl */`
#ifndef TI_NOISE
#define TI_NOISE
float hash11(float p){ p=fract(p*.1031); p*=p+33.33; p*=p+p; return fract(p); }
float hash12(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
vec2 hash22(vec2 p){ vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973)); q+=dot(q,q.yzx+33.33); return fract((q.xx+q.yz)*q.zy); }
vec3 hash32(vec2 p){ vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973)); q+=dot(q,q.yxz+33.33); return fract((q.xxy+q.yzz)*q.zyx); }
float hash13(vec3 p){ p=fract(p*.1031); p+=dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float vnoise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash12(i),hash12(i+vec2(1,0)),f.x),mix(hash12(i+vec2(0,1)),hash12(i+vec2(1,1)),f.x),f.y); }
float fbm2(vec2 p){ float a=.5,s=0.; for(int i=0;i<5;i++){ s+=a*vnoise(p); p=mat2(1.6,1.2,-1.2,1.6)*p+7.3; a*=.5; } return s; }
float fbm3o(vec2 p){ float a=.5,s=0.; for(int i=0;i<3;i++){ s+=a*vnoise(p); p=mat2(1.6,1.2,-1.2,1.6)*p+7.3; a*=.5; } return s; }
mat2 rot2(float a){ float c=cos(a),s=sin(a); return mat2(c,-s,s,c); }
#endif
`;

// Terrain, roads, fields and the damage swath. Mirrors world/layout.js.
export const GLSL_WORLD = /* glsl */`
#ifndef TI_WORLD
#define TI_WORLD
const float RL=${f(ROAD.L)}, REW=${f(ROAD.EW0)}, RNS=${f(ROAD.NS0)}, RHALF=${f(ROAD.half)}, REDGE=${f(ROAD.edge)};
float roadDX(float x){ return abs(mod(x-RNS+RL*.5,RL)-RL*.5); }
float roadDZ(float z){ return abs(mod(z-REW+RL*.5,RL)-RL*.5); }
float roadDist(vec2 p){ return min(roadDX(p.x),roadDZ(p.y)); }
float baseHeight(vec2 p){
  return 5.2*sin(p.x*.0021+1.3)*cos(p.y*.0017-.4)+2.4*sin(p.x*.0043+p.y*.0029+2.1)+1.*sin(p.y*.0083-p.x*.0047+.7)
    +.22*sin(p.x*.031+.5)*sin(p.y*.027+1.1);
}
float ditchBump(float d){ float u=(d-${f(ROAD.ditch)})/3.1; float v=max(0.,1.-u*u); return v*v; }
float terrainHeight(vec2 p){
  float a=roadDX(p.x), b=roadDZ(p.y);
  float da=ditchBump(a)*smoothstep(4.5,8.,b), db=ditchBump(b)*smoothstep(4.5,8.,a);
  float crown=.16*(1.-smoothstep(0.,RHALF+1.2,min(a,b)));
  return baseHeight(p)+crown-${f(ROAD.ditchDepth)}*max(da,db);
}
vec3 terrainNormal(vec2 p,float e){
  return normalize(vec3(terrainHeight(p-vec2(e,0))-terrainHeight(p+vec2(e,0)),2.*e,terrainHeight(p-vec2(0,e))-terrainHeight(p+vec2(0,e))));
}
// 0 wheat, 1 pasture, 2 green milo, 3 stubble
float fieldType(vec2 p){ vec2 c=floor((p-vec2(RNS,REW))/${f(FIELD_CELL)}); return floor(texture2D(uField,(c+.5)/${f(FIELD_N)}).r*255.+.5); }
// Track lookup: x = centre z, y = swath radius, z = condensation radius
vec4 trackAt(float x){ return texture2D(uTrack,vec2((x-(${f(TRACK.texX0)}))/${f(TRACK.texLen)},.5)); }
// 1 where the vortex has already scoured the ground (soft edge), 0 untouched
float damageAt(vec2 p){ vec4 t=trackAt(p.x); float past=1.-smoothstep(-uTor.z*.3,uTor.z*.9,p.x-uTor.x);
  return t.w*past*(1.-smoothstep(t.y*.72,t.y*1.12,abs(p.y-t.x))); }
// Bare farmyard and driveway mask 0..1
float yardMask(vec2 p){ float m=0.;
  for(int i=0;i<${FARMS.length};i++){ vec4 a=uFarms[i]; vec2 d=p-a.xy;
    m=max(m,1.-smoothstep(a.z*.72,a.z,length(d)));
    vec2 o = a.w<1.5?vec2(-1,0): a.w<2.5?vec2(1,0): a.w<3.5?vec2(0,-1):vec2(0,1);
    float along=dot(d,o), side=abs(dot(d,vec2(o.y,-o.x)));
    // the driveway ends at the first road it meets, and does not carry on into the field across it
    float k=a.w<2.5?mod(a.x-RNS,RL):mod(a.y-REW,RL), stop=(o.x+o.y<0.?k:RL-k)+1.;
    m=max(m,step(0.,along)*step(along,stop)*(1.-smoothstep(1.9,2.7,side)));
  } return m; }
#endif
`;

// Wind. Mirrors Storm.windAt().
export const GLSL_WIND = /* glsl */`
#ifndef TI_WIND
#define TI_WIND
float rfdAt(vec2 p){ vec2 d=p-uTor.xy; float l=length(d)+1e-3, r=l/max(uTor.z,90.);
  float s=dot(d/l,vec2(-.62,.78)); return smoothstep(.15,.85,s)*smoothstep(1.5,2.3,r)*(1.-smoothstep(4.2,6.5,r)); }
vec3 windAt(vec3 p){
  vec2 d=p.xz-uTor.xy; float r=length(d)+1e-3, h=max(0.,p.y-uTor3.w), Rc=uTor3.x, V=uTor3.y, q=r/Rc;
  float prof=q<1.?q:pow(q,-1.25);
  float vt=V*prof*(.62+.38*smoothstep(0.,24.,h));
  float inflow=V*.36*prof*smoothstep(.35,1.15,q)*exp(-h/190.);
  float a=(q-.78)/.52;
  float w=V*.62*exp(-a*a)*smoothstep(0.,26.,h)-9.*exp(-q*q*9.);
  vec2 i=d/r; vec3 o=vec3(i.y*vt-i.x*inflow,w,-i.x*vt-i.y*inflow);
  float near=1./(1.+(q/3.2)*(q/3.2)); o.xz+=uTorVel*.7*near;
  float rf=rfdAt(p.xz)*uTor.w; o.x+=9.*rf; o.z-=3.*rf;
  o.xz+=vec2(-5.5,-6.5)*(1.-near); return o;
}
#endif
`;

// Light and air. Needs GLSL_UNIFORMS.
export const GLSL_LIGHT = /* glsl */`
#ifndef TI_LIGHT
#define TI_LIGHT
// Colour of the hazy air along a direction, matching the sky at the horizon.
vec3 hazeColor(vec3 rd){
  vec2 h=normalize(rd.xz+1e-5), s=normalize(uSunDir.xz);
  float c=dot(h,s);
  float warm=pow(max(0.,.5+.5*c),6.), wide=pow(max(0.,.5+.5*c),2.2);
  vec3 cool=mix(vec3(.052,.074,.072),vec3(.070,.086,.100),smoothstep(-.6,.6,h.x*.6-h.y*.4+.3)); // teal in the rain core to slate
  vec3 col=mix(cool,vec3(.42,.305,.195),wide*.55);
  col+=vec3(1.20,.72,.33)*warm;
  col+=vec3(.55,.62,.80)*uFlashAmb*.03;
  return col;
}
// Aerial-perspective density per metre near the ground (before rain).
const float HAZE_K=1.0/9500.0;
float hazeAmount(float dist){ return 1.-exp(-dist*HAZE_K); }
// Shadows of far trees and buildings, from the wide map in render/farShadow.js. The near shadow map already draws buildings inside its box.
float farShade(vec3 p){
  vec3 x=normalize(vec3(-uSunDir.z,0.,uSunDir.x)), y=cross(x,uSunDir), q=p-uFarShO;
  vec2 ab=vec2(dot(q,x),dot(q,y)), e=abs(ab)/vec2(${FAR_SH_W}.,${FAR_SH_H}.); float m=max(e.x,e.y); if(m>=1.) return 1.;
  vec4 f=texture2D(uFarSh,ab/vec2(${FAR_SH_W}.,${FAR_SH_H}.)*.5+.5); float d=dot(q,uSunDir);
  vec2 n=abs(ab-uFarShN); float out_=max(smoothstep(90.,99.,n.x),smoothstep(28.5,31.5,n.y));
  float s=max(f.r*smoothstep(-3.,5.,f.g-d),f.b*smoothstep(-2.,3.,f.a-d)*out_);
  return 1.-s*.94*(1.-smoothstep(.86,1.,m));
}
// Direct-sun visibility at a point: the vortex's own long shadow, slow breaks at the storm's rear edge, and far shadows.
float sunVis(vec3 p){
  vec2 s=normalize(uSunDir.xz), d=uTor.xy-p.xz; float along=dot(d,s), side=abs(d.x*s.y-d.y*s.x);
  float hy=p.y+along*uSunDir.y/length(uSunDir.xz);
  float R=mix(uTor.z,uTor2.y,clamp(pow(max(hy,0.)/uTor2.x,1.5),0.,1.))*1.08;
  float shade=(1.-smoothstep(R*.7,R*1.25,side))*smoothstep(-R*.6,R*.6,along)*(1.-smoothstep(uTor2.x,uTor2.x*1.3,hy));
  float brk=.80+.20*sin(p.x*.0016+p.z*.0021+uTime*.02)*sin(p.z*.0011-p.x*.0007+1.7);
  #ifndef TI_NO_FARSH
  brk*=farShade(p);
  #endif
  // inside the dust the sun is a glow and no longer a light: without this a wall standing in the cloud shines through it
  float dust=uTor.w*(1.-smoothstep(uTor.z*1.1,uTor.z*2.4+40.,length(d)))*exp(-max(p.y-uTor3.w,0.)/(60.+uTor.z*.6));
  return brk*(1.-.93*shade)*(1.-.85*dust);
}
// Exponent-free fresnel helper
float fres(float c,float f0){ float m=1.-clamp(c,0.,1.); float m2=m*m; return f0+(1.-f0)*m2*m2*m; }
#endif
`;

// Reading the scene depth buffer from fx/glass shaders.
export const GLSL_DEPTH = /* glsl */`
#ifndef TI_DEPTH
#define TI_DEPTH
uniform sampler2D uSceneDepth;
float viewDist(float z){ float n=uNearFar.x,fr=uNearFar.y; return n*fr/(fr-z*(fr-n)); } // positive view-space z
float sceneViewZ(vec2 uv){ return viewDist(texture2D(uSceneDepth,uv).r); }
// Soft-particle fade. Call with gl_FragCoord and a fade distance in metres.
float softFade(vec4 fc,float range){ return clamp((sceneViewZ(fc.xy/uRes)-viewDist(fc.z))/range,0.,1.); }
#endif
`;

export const GLSL_COMMON = GLSL_UNIFORMS + GLSL_NOISE + GLSL_WORLD + GLSL_WIND + GLSL_LIGHT;

/** Merge the global uniform objects (by reference) with local ones for a ShaderMaterial. */
export const withCommon = (U, local = {}) => ({ ...U, ...local });

/**
 * Extend a MeshStandard/MeshPhysicalMaterial with the shared GLSL and light model.
 * hooks (all optional GLSL strings):
 *   vertPars   declarations before main()
 *   vertNormal runs after objectNormal exists; may edit `objectNormal`
 *   vertPos    runs after `transformed` exists; may edit `transformed` (object/instance-local space)
 *   vertWorld  runs after the world position is known; may edit `tiWorld` (vec4, world space), which is then projected
 *   fragPars   declarations before main()
 *   fragColor  after diffuseColor has its map; edit `diffuseColor`
 *   fragRough  edit `roughnessFactor`; fragMetal edit `metalnessFactor`
 *   fragNormal edit `normal` (view space) after normal mapping
 *   fragEmissive edit `totalEmissiveRadiance`
 *   fragOut    edit `outgoingLight` just before output
 * The fragment shader always has `vTiWorld` (vec3 world position).
 */
export function patchStandard(mat, U, hooks = {}, uniforms = {}, key = '') {
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U, uniforms);
    const v = s.vertexShader, fr = s.fragmentShader;
    s.vertexShader = v
      .replace('#include <common>', `#include <common>\n${GLSL_COMMON}\nvarying vec3 vTiWorld;\n${hooks.vertPars || ''}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${hooks.vertNormal || ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${hooks.vertPos || ''}`)
      .replace('#include <project_vertex>', /* glsl */`
        vec4 tiWorld=vec4(transformed,1.);
        #ifdef USE_BATCHING
          tiWorld=batchingMatrix*tiWorld;
        #endif
        #ifdef USE_INSTANCING
          tiWorld=instanceMatrix*tiWorld;
        #endif
        tiWorld=modelMatrix*tiWorld;
        ${hooks.vertWorld || ''}
        vTiWorld=tiWorld.xyz;
        vec4 mvPosition=viewMatrix*tiWorld;
        gl_Position=projectionMatrix*mvPosition;`)
      .replace('#include <worldpos_vertex>', `
        #if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
          vec4 worldPosition=tiWorld;
        #endif`);
    s.fragmentShader = fr
      .replace('#include <common>', `#include <common>\n${GLSL_COMMON}\nvarying vec3 vTiWorld;\n${hooks.fragPars || ''}`)
      .replace('#include <map_fragment>', `#include <map_fragment>`)
      .replace('#include <alphatest_fragment>', `${hooks.fragColor || ''}\n#include <alphatest_fragment>`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${hooks.fragRough || ''}`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>\n${hooks.fragMetal || ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${hooks.fragNormal || ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${hooks.fragEmissive || ''}`)
      .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(
        'getDirectionalLightInfo( directionalLight, directLight );',
        'getDirectionalLightInfo( directionalLight, directLight );\n#if UNROLLED_LOOP_INDEX == 0\n directLight.color *= sunVis(vTiWorld);\n#endif'))
      .replace('#include <opaque_fragment>', `${hooks.fragOut || ''}\n#include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => `ti-${key}-${Object.values(hooks).join('').length}-${Object.keys(hooks).join()}`;
  return mat;
}

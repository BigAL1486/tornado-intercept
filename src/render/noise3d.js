// Tiling 3D noise volumes baked once on the GPU. Sampling these is what makes the storm march affordable.
// All channels are normalised to mean 0.5.
//   shape  128^3 RGBA8: R Perlin-Worley (4 cells), G Worley fbm (8), B Worley fbm (16), A Perlin fbm (4)
//   detail  64^3 RGBA8: R Worley fbm (4), G Worley (10+20), B Perlin fbm (5), A ridged Perlin fbm (4): thin curling filaments
// Worley channels are inverted (1 at cell centres) so they read as billows.
import * as THREE from 'three';
import { fsMaterial } from './bake.js';

const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), qScene = new THREE.Scene();
quad.frustumCulled = false; qScene.add(quad);
/** Draw a full-screen material into one layer/face of a target (bake.js blit() cannot address layers). */
export function drawLayer(renderer, material, target, layer = 0) {
  const prev = renderer.getRenderTarget(), ac = renderer.autoClear;
  quad.material = material; renderer.autoClear = false;
  renderer.setRenderTarget(target, layer); renderer.render(qScene, cam);
  renderer.setRenderTarget(prev); renderer.autoClear = ac;
}

const NOISE = /* glsl */`
precision highp float; in vec2 vUv; out vec4 o; uniform float uZ;
vec3 h33(vec3 p){ p=fract(p*vec3(.1031,.1030,.0973)); p+=dot(p,p.yxz+33.33); return fract((p.xxy+p.yxx)*p.zyx); }
float gn(vec3 x,float per){ vec3 i=floor(x), f=fract(x), u=f*f*f*(f*(f*6.-15.)+10.);
  #define GR(a) dot(h33(mod(i+a,per))*2.-1.,f-a)
  float n=mix(mix(mix(GR(vec3(0,0,0)),GR(vec3(1,0,0)),u.x),mix(GR(vec3(0,1,0)),GR(vec3(1,1,0)),u.x),u.y),
              mix(mix(GR(vec3(0,0,1)),GR(vec3(1,0,1)),u.x),mix(GR(vec3(0,1,1)),GR(vec3(1,1,1)),u.x),u.y),u.z);
  return n; }
float pfbm(vec3 p,float per,int oct){ float a=.5,s=0.,n=0.; for(int i=0;i<oct;i++){ s+=a*gn(p*per,per); n+=a; per*=2.; a*=.5; } return clamp(.5+.82*s/n,0.,1.); }
float wor(vec3 p,float per){ vec3 x=p*per, i=floor(x), f=fract(x); float d=1.;
  for(int a=-1;a<=1;a++) for(int b=-1;b<=1;b++) for(int c=-1;c<=1;c++){ vec3 q=vec3(a,b,c); vec3 r=q+h33(mod(i+q,per)+7.3)-f; d=min(d,dot(r,r)); }
  return 1.-min(sqrt(d),1.); }
float wfbm(vec3 p,float per){ return wor(p,per)*.625+wor(p,per*2.)*.25+wor(p,per*4.)*.125; }
float rfbm(vec3 p,float per,int oct){ float a=.5,s=0.,n=0.; for(int i=0;i<oct;i++){ float v=1.-min(abs(gn(p*per+.37*float(i),per))*2.6,1.); s+=a*v*v; n+=a; per*=2.; a*=.5; } return s/n; }
float remap(float v,float a,float b,float c,float d){ return c+(v-a)/(b-a)*(d-c); }
`;

function bake3D(renderer, size, body) {
  const rt = new THREE.WebGL3DRenderTarget(size, size, size, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const t = rt.texture; t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  const m = fsMaterial(NOISE + `void main(){ vec3 p=vec3(vUv,uZ); ${body} }`, { uZ: { value: 0 } });
  for (let z = 0; z < size; z++) {
    // the mip chain is allocated on first use; only build it once, after the last slice
    t.generateMipmaps = z === 0 || z === size - 1;
    m.uniforms.uZ.value = (z + 0.5) / size;
    drawLayer(renderer, m, rt, z);
  }
  m.dispose();
  return t;
}

let cache = null;
/** @returns {{shape: THREE.Data3DTexture, detail: THREE.Data3DTexture}} */
export function getNoise3D(renderer) {
  if (cache) return cache;
  const shape = bake3D(renderer, 128, /* glsl */`
    float pf=pfbm(p,4.,5), w=wfbm(p,4.);
    // every channel is stretched to mean 0.5, deviation ~0.16 so thresholds in the march are comparable
    vec4 v=vec4(remap(pf,w-1.,1.,0.,1.), wfbm(p,8.), wfbm(p,16.), pf);
    o=clamp(.5+(v-vec4(.67,.48,.48,.5))*vec4(2.6,1.45,1.45,1.8),0.,1.);`);
  const detail = bake3D(renderer, 64, /* glsl */`
    vec4 v=vec4(wfbm(p,4.), wor(p,10.)*.68+wor(p,20.)*.32, pfbm(p,5.,3), rfbm(p,4.,4));
    o=clamp(.5+(v-vec4(.48,.48,.5,.46))*vec4(1.45,1.35,1.8,1.5),0.,1.);`);
  return (cache = { shape, detail });
}

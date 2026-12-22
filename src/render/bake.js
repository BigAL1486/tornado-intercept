// GPU texture baking. A surface is described once in GLSL as
//   void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float metal, out float ao)
// with uv in 0..1 and tiling at the edges, and becomes a full set of mipmapped PBR maps.
import * as THREE from 'three';
import { GLSL_NOISE } from '../shaders/common.js';

/** Tileable helpers available to surface() code. `per` is the integer lattice period across uv 0..1. */
export const GLSL_TILE = GLSL_NOISE + /* glsl */`
float tnoise(vec2 uv, float per, float seed){ vec2 p=uv*per, i=floor(p), f=fract(p); f=f*f*f*(f*(f*6.-15.)+10.);
  #define TH(o) hash12(mod(i+o,per)+seed*17.31)
  return mix(mix(TH(vec2(0)),TH(vec2(1,0)),f.x),mix(TH(vec2(0,1)),TH(vec2(1,1)),f.x),f.y); }
float tnoise2(vec2 uv, vec2 per, float seed){ vec2 p=uv*per, i=floor(p), f=fract(p); f=f*f*f*(f*(f*6.-15.)+10.);
  #define TG(o) hash12(mod(i+o,per)+seed*17.31)
  return mix(mix(TG(vec2(0)),TG(vec2(1,0)),f.x),mix(TG(vec2(0,1)),TG(vec2(1,1)),f.x),f.y); }
float tfbm(vec2 uv, float per, float seed){ float a=.5,s=0.; for(int i=0;i<6;i++){ s+=a*tnoise(uv,per,seed+float(i)); per*=2.; a*=.5; } return s; }
// Tiling Worley: x = F1, y = F2, z = cell id
vec3 tworley(vec2 uv, float per, float seed){ vec2 p=uv*per, i=floor(p), f=fract(p); float a=9.,b=9.,id=0.;
  for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){ vec2 o=vec2(x,y), c=mod(i+o,per); vec2 h=hash22(c+seed*13.7);
    float d=length(o+h-f); if(d<a){ b=a; a=d; id=hash12(c+seed*3.1); } else if(d<b) b=d; }
  return vec3(a,b,id); }
`;

const VS = /* glsl */`out vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }`;
const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
quad.frustumCulled = false;
const qScene = new THREE.Scene(); qScene.add(quad);

/** Draw a full-screen material into a target (null = canvas). */
export function blit(renderer, material, target, clear = false) {
  const prev = renderer.getRenderTarget(), ac = renderer.autoClear;
  quad.material = material; renderer.autoClear = clear;
  renderer.setRenderTarget(target); renderer.render(qScene, cam);
  renderer.setRenderTarget(prev); renderer.autoClear = ac;
}

export const fsMaterial = (fragmentShader, uniforms = {}, extra = {}) => new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending, ...extra,
});

function mapTarget(size, count, srgbFirst, aniso) {
  const w = Array.isArray(size) ? size[0] : size, h = Array.isArray(size) ? size[1] : size;
  const rt = new THREE.WebGLRenderTarget(w, h, { count, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
  for (const t of rt.textures) { t.anisotropy = aniso; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; }
  return rt;
}

/**
 * Bake PBR maps.
 * @returns {{map, normalMap, ormMap, size}}  map = albedo (stored gamma 2.2-ish as sqrt, see below) ...
 *   map:       linear albedo in RGBA8 with colorSpace SRGB (hardware decoded), alpha = height
 *   normalMap: tangent-space normal, alpha = height
 *   ormMap:    R = AO, G = roughness, B = metalness (matches three's aoMap/roughnessMap/metalnessMap channels)
 * @param strength  normal strength: height units (0..1) expressed in texels of slope
 */
export function bakeSurface(renderer, surfaceGLSL, { size = 1024, strength = 6, aniso = 8, uniforms = {} } = {}) {
  const w = Array.isArray(size) ? size[0] : size, h = Array.isArray(size) ? size[1] : size;
  const raw = new THREE.WebGLRenderTarget(w, h, { count: 2, type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  for (const t of raw.textures) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  const m1 = fsMaterial(/* glsl */`
    precision highp float; in vec2 vUv; layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;
    ${GLSL_TILE}
    ${surfaceGLSL}
    void main(){ vec3 a=vec3(.5); float h=.5,r=.8,m=0.,ao=1.; surface(vUv,a,h,r,m,ao); o0=vec4(clamp(a,0.,1.),h); o1=vec4(ao,r,m,1.); }`, uniforms);
  blit(renderer, m1, raw);
  const out = mapTarget([w, h], 3, true, aniso);
  const m2 = fsMaterial(/* glsl */`
    precision highp float; in vec2 vUv; layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; layout(location=2) out vec4 o2;
    uniform sampler2D tA, tB; uniform vec2 px; uniform float k;
    float H(vec2 o){ return texture(tA,vUv+o*px).a; }
    void main(){
      vec4 a=texture(tA,vUv), b=texture(tB,vUv);
      float x=(H(vec2(-1,-1))+2.*H(vec2(-1,0))+H(vec2(-1,1)))-(H(vec2(1,-1))+2.*H(vec2(1,0))+H(vec2(1,1)));
      float y=(H(vec2(-1,-1))+2.*H(vec2(0,-1))+H(vec2(1,-1)))-(H(vec2(-1,1))+2.*H(vec2(0,1))+H(vec2(1,1)));
      vec3 n=normalize(vec3(x*k,y*k,8.));
      // cavity term from the height Laplacian deepens creases
      float cav=clamp(1.-(( H(vec2(3,0))+H(vec2(-3,0))+H(vec2(0,3))+H(vec2(0,-3)))*.25-a.a)*2.5,0.45,1.);
      vec3 s=mix(12.92*a.rgb,1.055*pow(max(a.rgb,1e-5),vec3(1./2.4))-.055,step(.0031308,a.rgb));
      o0=vec4(s,a.a); o1=vec4(n*.5+.5,a.a); o2=vec4(clamp(b.r*cav,0.,1.),clamp(b.g,.03,1.),b.b,1.);
    }`, { tA: { value: raw.textures[0] }, tB: { value: raw.textures[1] }, px: { value: new THREE.Vector2(1 / w, 1 / h) }, k: { value: strength } });
  blit(renderer, m2, out);
  raw.dispose(); m1.dispose(); m2.dispose();
  const [map, normalMap, ormMap] = out.textures;
  // The albedo target holds sRGB-encoded bytes in a linear RGBA8 texture. Shaders must decode: see bakedStandard().
  map.userData = { srgbEncoded: true };
  return { map, normalMap, ormMap, size: [w, h] };
}

/** GLSL to decode an albedo texel from bakeSurface(). */
export const GLSL_SRGB = /* glsl */`vec3 fromSRGB(vec3 c){ return mix(c/12.92,pow((c+.055)/1.055,vec3(2.4)),step(.04045,c)); }`;

/** MeshStandardMaterial params for a baked set. Pair with `hooks.fragColor = BAKED_DECODE` in patchStandard. */
export const bakedParams = (b, extra = {}) => ({ map: b.map, normalMap: b.normalMap, roughnessMap: b.ormMap, metalnessMap: b.ormMap, roughness: 1, metalness: 1, ...extra });
/** Undo three's linear treatment of the sRGB bytes (map_fragment already multiplied diffuse by the raw texel). */
export const BAKED_DECODE = /* glsl */`
#ifdef USE_MAP
  { vec3 tiRaw=texture2D(map,vMapUv).rgb; vec3 tiLin=mix(tiRaw/12.92,pow((tiRaw+.055)/1.055,vec3(2.4)),step(.04045,tiRaw)); diffuseColor.rgb*=tiLin/max(tiRaw,vec3(1e-3)); diffuseColor.a=opacity; }
#endif
`;

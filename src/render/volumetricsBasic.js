// Minimal stand-in for render/volumetrics.js: horizon gradient and distance haze only.
// Used when the full storm shader fails to compile, and with ?basic=1 for isolating other systems.
import * as THREE from 'three';
import { blit, fsMaterial } from './bake.js';
import { GLSL_UNIFORMS, GLSL_NOISE, GLSL_LIGHT, withCommon } from '../shaders/common.js';

const SKY = /* glsl */`
vec3 skyColor(vec3 rd){ vec3 h=hazeColor(rd); float up=smoothstep(0.02,.45,rd.y); vec3 top=vec3(.050,.066,.070);
  float gap=smoothstep(.16,.05,rd.y); vec3 c=mix(h*mix(.55,1.,gap),top,up); if(rd.y<0.) c=mix(h,vec3(.16,.115,.055)*.8,smoothstep(0.,.12,-rd.y)); return c; }`;

export async function create(ctx) {
  const { U, renderer } = ctx;
  let rt; const inv = new THREE.Matrix4();
  const mat = fsMaterial(/* glsl */`precision highp float; in vec2 vUv; layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;
    ${GLSL_UNIFORMS}${GLSL_NOISE}${GLSL_LIGHT}${SKY} uniform sampler2D uSceneDepth; uniform mat4 uInvVP;
    void main(){ float z=texture(uSceneDepth,vUv).r; vec4 a=uInvVP*vec4(vUv*2.-1.,1.,1.); vec3 rd=normalize(a.xyz/a.w-uCamPos);
      if(z>=1.){ o0=vec4(skyColor(rd),0.); o1=vec4(1e5,1e5,0,1); return; }
      vec4 p=uInvVP*vec4(vUv*2.-1.,z*2.-1.,1.); float d=distance(p.xyz/p.w,uCamPos), k=hazeAmount(d); o0=vec4(hazeColor(rd)*k,1.-k);
      float n=uNearFar.x,f=uNearFar.y; o1=vec4(d,n*f/(f-z*(f-n)),0,1); }`, withCommon(U, { uInvVP: { value: inv } }));
  const self = {
    w: 1, h: 1, texture: null, info: null,
    resize(w, h) {
      rt?.dispose(); self.w = Math.max(1, Math.round(w * ctx.quality.volScale)); self.h = Math.max(1, Math.round(h * ctx.quality.volScale));
      rt = new THREE.WebGLRenderTarget(self.w, self.h, { count: 2, type: THREE.HalfFloatType, depthBuffer: false }); rt.textures[1].minFilter = rt.textures[1].magFilter = THREE.NearestFilter;
      [self.texture, self.info] = rt.textures;
    },
    render(r, cam) { inv.copy(cam.projectionMatrix).multiply(cam.matrixWorldInverse).invert(); blit(r, mat, rt); },
    /** Cube texture of the surroundings for image-based lighting. */
    renderEnv(r) {
      const cube = self._cube ||= new THREE.WebGLCubeRenderTarget(64, { type: THREE.HalfFloatType });
      if (!self._env) {
        const s = self._env = new THREE.Scene();
        s.add(new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, side: THREE.BackSide, uniforms: withCommon(U),
          vertexShader: `out vec3 d; void main(){ d=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
          fragmentShader: `precision highp float; in vec3 d; out vec4 o; ${GLSL_UNIFORMS}${GLSL_NOISE}${GLSL_LIGHT}${SKY} void main(){ o=vec4(skyColor(normalize(d)),1.); }` })));
        self._cc = new THREE.CubeCamera(0.1, 100, cube);
      }
      self._cc.update(r, self._env); return cube.texture;
    },
    update() {},
  };
  return self;
}

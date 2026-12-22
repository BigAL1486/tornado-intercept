// The dark, soft shade under the truck and where each tyre meets the ground. The sun's shadow map cannot give this: it is sky
// light that the body blocks. A terrain-hugging sheet multiplies the ground by how much sky each point can still see.
import * as THREE from 'three';
import { GLSL_COMMON, withCommon } from '../shaders/common.js';

const VS = /* glsl */`
${GLSL_COMMON}
out vec2 vL;
void main(){ vL=position.xz; vec3 w=(modelMatrix*vec4(position.x,0.,position.z,1.)).xyz; w.y=terrainHeight(w.xz)+.022; gl_Position=projectionMatrix*viewMatrix*vec4(w,1.); }`;
const FS = /* glsl */`
precision highp float; in vec2 vL; out vec4 o; uniform float uLift; uniform vec4 uWheelY;
// share of the sky hidden by a slab of half-size b hanging at height h over p (product of the two slot angles)
float slab(vec2 p,vec2 b,float h){ vec2 a=(b-p)/h, c=(b+p)/h; vec2 s=.5*(a/sqrt(1.+a*a)+c/sqrt(1.+c*c)); return clamp(s.x*s.y,0.,1.); }
void main(){
  float occ=.88*slab(vL,vec2(.93,2.95),.46+uLift);
  for(int i=0;i<4;i++){ vec2 c=vec2((i&1)==0?-.87:.87,i<2?-1.975:1.975), d=abs(vL-c); float y=uWheelY[i];
    // the tyre curves up from its contact patch, so the shade fades slowly fore and aft and fast to the sides
    float t=exp(-pow(max(d.x-.13,0.)/.075,1.2))*exp(-pow(d.y/.26,2.)); occ=max(occ,.93*t*exp(-y*9.)); }
  float edge=(1.-smoothstep(1.5,1.95,abs(vL.x)))*(1.-smoothstep(3.4,4.,abs(vL.y)));
  float k=1.-occ*edge*exp(-uLift*.9); o=vec4(vec3(k)*vec3(1.,.985,.97)+vec3(0.,.006,.012)*(1.-k),1.);
}`;

export function createContactShadow(ctx) {
  const g = new THREE.PlaneGeometry(3.9, 8, 13, 26); g.rotateX(-Math.PI / 2);
  const u = { uLift: { value: 0 }, uWheelY: { value: new THREE.Vector4() } };
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, uniforms: withCommon(ctx.U, u), vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.frustumCulled = false; m.renderOrder = 5; ctx.scene.add(m);
  return {
    update() {
      const T = ctx.truck, lift = Math.max(0, T.pos.y - ctx.layout.terrainHeight(T.pos.x, T.pos.z));
      m.visible = lift < 4; if (!m.visible) return;
      m.position.set(T.pos.x, 0, T.pos.z); m.rotation.y = -T.yaw; u.uLift.value = lift;
      for (let i = 0; i < 4; i++) u.uWheelY.value.setComponent(i, T.wheels[i].contact ? 0 : Math.max(lift, 0.25));
    },
  };
}

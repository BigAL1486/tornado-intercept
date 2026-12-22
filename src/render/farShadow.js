// Long evening shadows beyond the reach of the sun's own shadow map.
// With the sun six degrees up a tree throws a shadow nine times its height, so what the eye reads across a mile of wheat is shadow, not tree.
// Seen from the sun that mile of ground is only about two hundred metres tall, so one wide, short texture covers it. Trees and buildings
// are drawn into it as silhouettes. RG: tree cover and its distance toward the sun. BA: the same for buildings, which cast real shadows near the camera.
// The lookup is farShade() in shaders/common.js, called from sunVis(), so every material and effect receives it.
import * as THREE from 'three';
import { FAR_SH_W, FAR_SH_H } from '../shaders/common.js';
import { terrainHeight } from '../world/layout.js';

const MAX = 4096;
const VS = /* glsl */`
in vec3 position; in vec4 iA, iB;               // iA: x, y, z, height. iB: crown radius, kind (0 tree, 1 building), seed, cover
uniform vec3 uO, uS, uX, uY, uCam;
out vec2 vP; out float vD; flat out vec4 vB;
void main(){
  float real=iB.y<.5?smoothstep(58.,72.,distance(iA.xz,uCam.xz)):1.;   // the nearest trees cast through their own leaves
  vec2 c=position.xy*2.; float r=iB.x*1.25, h=iA.w;
  vP=vec2(c.x*1.25,(c.y*.5+.5)*1.12-.04); vB=vec4(iB.y,iB.z,iB.w*real,h/iB.x);
  vec3 q=iA.xyz-uO; float t=vP.y*h;
  vD=dot(q,uS)+t*uS.y-iB.x*(iB.y<.5?.8:.9);
  vec2 ab=vec2(dot(q,uX)+c.x*r,dot(q,uY)+t*uY.y);
  gl_Position=vec4(ab/vec2(${FAR_SH_W}.,${FAR_SH_H}.),0.,real<=0.?2.:1.);
  if(real<=0.) gl_Position=vec4(2.,2.,2.,1.);
}`;
const FS = /* glsl */`
precision highp float;
in vec2 vP; in float vD; flat in vec4 vB; out vec4 o;
float h2(vec2 p){ p=fract(p*vec2(.1031,.1130)); p+=dot(p,p.yx+33.33); return fract((p.x+p.y)*p.x); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+1.),f.x),f.y); }
void main(){
  float a;
  if(vB.x<.5){
    vec2 c=vec2(vP.x,(vP.y-.62)/.40); float n=vn(c*2.3+vB.y*9.), n2=vn(c*5.5+vB.y*17.);
    float d=length(c)+(n-.5)*.62+(n2-.5)*.30;
    a=(1.-smoothstep(.70,1.02,d))*mix(.60,.97,smoothstep(.25,.6,vn(c*3.7+vB.y*5.)));
    a=max(a,.75*(1.-smoothstep(.04,.13,abs(vP.x)))*step(vP.y,.5)*step(0.,vP.y));
  } else {
    float roof=1.-.34*smoothstep(.0,1.,abs(vP.x)); a=(1.-smoothstep(.93,1.03,abs(vP.x)))*(1.-smoothstep(roof-.03,roof+.03,vP.y));
  }
  a*=vB.z; o=vB.x<.5?vec4(a,vD,0.,-4000.):vec4(0.,-4000.,a,vD);
}`;

export function createFarShadow(ctx) {
  const { U, renderer } = ctx;
  let rt = null;
  const size = () => { const w = ctx.quality.shadow >= 4096 ? 3072 : 2048; return [w, w >> 2]; };
  const make = () => {
    rt?.dispose(); const [w, h] = size();
    rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
    U.uFarSh.value = rt.texture;
  };
  make();
  const geo = new THREE.InstancedBufferGeometry(), q = new THREE.PlaneGeometry(1, 1); geo.index = q.index; geo.setAttribute('position', q.attributes.position);
  const iA = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage), iB = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('iA', iA); geo.setAttribute('iB', iB); geo.instanceCount = 0;
  const u = { uO: { value: new THREE.Vector3() }, uS: U.uSunDir, uX: { value: new THREE.Vector3() }, uY: { value: new THREE.Vector3() }, uCam: { value: new THREE.Vector3() } };
  const mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, uniforms: u, vertexShader: `precision highp float;${VS}`, fragmentShader: FS, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor });
  const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false;
  const scene = new THREE.Scene(); scene.add(mesh); const cam = new THREE.OrthographicCamera();
  const gl = renderer.getContext(), EMPTY = new Float32Array([0, -4000, 0, -4000]), c = new THREE.Vector3(), last = new THREE.Vector3(1e9, 0, 0);
  let tCast = -1e9, tDraw = -1e9;

  const gather = () => {
    let n = 0; const A = iA.array, B = iB.array;
    const put = (x, y, z, h, r, kind, seed, cover) => { if (n >= MAX) return; const o = n++ * 4; A[o] = x; A[o + 1] = y; A[o + 2] = z; A[o + 3] = h; B[o] = r; B[o + 1] = kind; B[o + 2] = seed; B[o + 3] = cover; };
    for (const S of ctx.farms?.structs || []) {
      const k = S.collider; if (!k || S.state === 2 || Math.abs(S.x - c.x) > FAR_SH_W || Math.abs(S.z - c.z) > FAR_SH_W) continue;
      put(S.x, S.gy ?? terrainHeight(S.x, S.z), S.z, k.h, k.r * 1.15, 1, 0, 1 - Math.min(1, (S.n ? S.failed / S.n : 0) * 1.4));
    }
    const T = ctx.scenery?.treeShadowCasters?.();
    if (T) for (let i = 0; i < T.length; i += 4) {
      const x = T[i], z = T[i + 1]; if (Math.abs(x - c.x) > FAR_SH_W * 1.2 || Math.abs(z - c.z) > FAR_SH_W * 1.2) continue;
      put(x, terrainHeight(x, z), z, T[i + 2], T[i + 3], 0, (x * 0.137 + z * 0.071) % 1, 1);
    }
    geo.instanceCount = n; iA.needsUpdate = iB.needsUpdate = true;
  };

  return {
    /** Call once a frame after the systems have moved. nearA, nearB: centre of the sun's own shadow box on its x and y axes. */
    update(now, axisX, axisY, near) {
      const p = ctx.camera.position, moved = last.distanceToSquared(p);
      U.uFarShN.value.set(near.dot(axisX) - u.uO.value.dot(axisX), near.dot(axisY) - u.uO.value.dot(axisY));
      if (moved < 2.25 && Math.abs(now - tDraw) < 0.4) return;
      last.copy(p); tDraw = now; c.set(p.x, terrainHeight(p.x, p.z), p.z);
      if (Math.abs(now - tCast) > 0.8 || moved > 1e4) { tCast = now; gather(); }
      // snapped to whole texels so that edges do not crawl
      const [w, h] = size(); if (rt.width !== w) make();
      const tx = (2 * FAR_SH_W) / w, ty = (2 * FAR_SH_H) / h, a = c.dot(axisX), b = c.dot(axisY), O = u.uO.value;
      O.copy(c).addScaledVector(axisX, Math.round(a / tx) * tx - a).addScaledVector(axisY, Math.round(b / ty) * ty - b);
      u.uX.value.copy(axisX); u.uY.value.copy(axisY); u.uCam.value.copy(p); U.uFarShO.value.copy(O);
      U.uFarShN.value.set(near.dot(axisX) - O.dot(axisX), near.dot(axisY) - O.dot(axisY));
      const prev = renderer.getRenderTarget(), auto = renderer.shadowMap.autoUpdate, clr = renderer.autoClear;
      // cleared directly: the renderer's own clear multiplies colour by alpha, which turns "nothing here" (-4000) into a huge positive distance
      renderer.shadowMap.autoUpdate = false; renderer.autoClear = false; renderer.setRenderTarget(rt); gl.colorMask(true, true, true, true); gl.clearBufferfv(gl.COLOR, 0, EMPTY);
      renderer.render(scene, cam); renderer.setRenderTarget(prev); renderer.shadowMap.autoUpdate = auto; renderer.autoClear = clr;
    },
    get count() { return geo.instanceCount; }, target: () => rt,
  };
}

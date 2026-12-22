// Shared pieces of the fx modules: the baked smoke/dust puff atlas, light uniforms driven by lightning,
// cab-culling uniforms for rain, and common GLSL for lit particles.
import * as THREE from 'three';

/** Uniforms shared by particles, rain and lightning (module-level: there is exactly one game). */
export const FXU = {
  uFlDir: { value: new THREE.Vector4(0, 1, 0, 0) },                 // direction to the dominant flash, intensity
  uArcL: { value: [new THREE.Vector4(0, -999, 0, 0), new THREE.Vector4(0, -999, 0, 0)] }, // arc lights: xyz, intensity
  uCabInv: { value: new THREE.Matrix4() },                          // world -> truck body space
  uCab: { value: 0 },                                               // 1 while the camera is inside the cab
  uCamVel: { value: new THREE.Vector3() },
  uWindCam: { value: new THREE.Vector3() },
  uInfo: { value: null },                                           // cloud march: distance to the visible cloud (r), what it is (b, 0 = none)
};

export const GLSL_FX = /* glsl */`
uniform vec4 uFlDir; uniform vec4 uArcL[2]; uniform mat4 uCabInv; uniform float uCab; uniform vec3 uCamVel, uWindCam;
// Irradiance (per unit albedo, already divided by pi) from lightning and arcs at p with normal n.
vec3 fxFlash(vec3 p, vec3 n){
  vec3 c=vec3(.62,.74,1.)*(uFlDir.w*(.25+.75*max(dot(n,uFlDir.xyz),0.))*.32+uFlashAmb*.05);
  for(int i=0;i<2;i++){ vec3 d=uArcL[i].xyz-p; float r2=dot(d,d)+1.; c+=vec3(.42,.85,1.)*uArcL[i].w/r2*(.35+.65*max(dot(n,d*inversesqrt(r2)),0.)); }
  return c; }
// True inside the passenger cab (truck body space, behind and under the glass), only while in cockpit view.
bool inCab(vec3 p){
  if(uCab<.5) return false;
  vec3 b=(uCabInv*vec4(p,1.)).xyz;
  float glass=1.32+(b.z+1.)*.853;
  return b.z>-1.&&b.z<1.25&&abs(b.x)<1.02&&b.y>.55&&b.y<1.99&&(b.z>-.32||b.y<glass+.1);
}
`;
/** Vertex-shader helper: pixel footprint in metres at distance d. */
export const GLSL_PIXEL = /* glsl */`float pixelAt(float d){ return d*2./(projectionMatrix[1][1]*uRes.y); }`;

const hash = (x, y, s) => {
  let h = (x * 374761393 + y * 668265263 + s * 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};
const vnoise = (x, y, s) => {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy, s), b = hash(ix + 1, iy, s), c = hash(ix, iy + 1, s), d = hash(ix + 1, iy + 1, s);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
};
const fbm = (x, y, s, o = 4) => { let a = 0.5, t = 0, f = 1; for (let i = 0; i < o; i++) { t += a * vnoise(x * f, y * f, s + i * 7); f *= 2.03; a *= 0.5; } return t; };
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

let atlas = null;
/**
 * 4x4 atlas of 128px puffs: cells 0-7 billowing smoke (cauliflower lobes), 8-15 torn dust wisps.
 * RG = fake normal xy of the puff surface, B = thickness, A = coverage.
 */
export function getPuffAtlas() {
  if (atlas) return atlas;
  const C = 4, S = 128, W = C * S, data = new Uint8Array(W * W * 4), h = new Float32Array(S * S), al = new Float32Array(S * S), th = new Float32Array(S * S);
  for (let cell = 0; cell < C * C; cell++) {
    const wisp = cell >= 8, seed = cell * 31 + 5;
    let st = seed * 2654435761 >>> 0; const rnd = () => { st = (Math.imul(st, 1664525) + 1013904223) >>> 0; return st / 4294967296; };
    const lobes = []; const nl = wisp ? 12 : 9;
    for (let i = 0; i < nl; i++) {
      const a = rnd() * 6.283, r = Math.sqrt(rnd()) * (wisp ? 0.3 : 0.22);
      lobes.push([0.5 + Math.cos(a) * r * (wisp ? 1.15 : 1), 0.5 + Math.sin(a) * r * (wisp ? 0.8 : 1), (wisp ? 0.07 : 0.1) + rnd() * (wisp ? 0.12 : 0.15), 0.55 + rnd() * 0.45]);
    }
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S, v = (y + 0.5) / S;
      const wu = u + 0.09 * (fbm(u * 4, v * 4, seed) - 0.5), wv = v + 0.09 * (fbm(u * 4 + 9, v * 4, seed + 1) - 0.5);
      let hv = 0;
      for (const [cx, cy, lr, lh] of lobes) { const d = Math.hypot(wu - cx, wv - cy) / lr; if (d < 1) { const k = 1 - d * d; hv += lh * k * Math.sqrt(k); } }
      hv *= 0.7;
      const det = fbm(u * 13, v * 13, seed + 20, 5), det2 = fbm(u * 31, v * 31, seed + 40, 3), rr = Math.hypot(u - 0.5, v - 0.5) * 2;
      hv = hv * (0.55 + 0.9 * det) + (wisp ? 0.3 : 0.2) * (det - 0.5) + 0.08 * (det2 - 0.5);
      const edge = 1 - sstep(0.46 + 0.25 * (fbm(u * 4, v * 4, seed + 3) - 0.5), 0.98, rr);
      const i = y * S + x; h[i] = Math.max(0, hv * edge);
      let a = sstep(wisp ? 0.1 : 0.07, wisp ? 0.6 : 0.45, h[i] + (det2 - 0.5) * 0.18);
      if (wisp) a *= 0.35 + 1.3 * fbm(u * 8 + 4, v * 8, seed + 11, 3);
      al[i] = Math.min(1, a) * edge; th[i] = Math.min(1, h[i] * 1.5);
    }
    const ox = (cell % C) * S, oy = Math.floor(cell / C) * S;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = y * S + x, xm = Math.max(0, x - 1), xp = Math.min(S - 1, x + 1), ym = Math.max(0, y - 1), yp = Math.min(S - 1, y + 1);
      const gx = (h[y * S + xp] - h[y * S + xm]) * 0.5 * 9, gy = (h[yp * S + x] - h[ym * S + x]) * 0.5 * 9;
      const dx = ((x + 0.5) / S - 0.5) * 2, dy = ((y + 0.5) / S - 0.5) * 2;
      let nx = -gx + dx * 0.45, ny = -gy + dy * 0.45, nz = 1;
      const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l;
      const o = ((oy + y) * W + ox + x) * 4;
      data[o] = (nx * 0.5 + 0.5) * 255; data[o + 1] = (ny * 0.5 + 0.5) * 255; data[o + 2] = th[i] * 255; data[o + 3] = al[i] * 255;
    }
  }
  atlas = new THREE.DataTexture(data, W, W, THREE.RGBAFormat, THREE.UnsignedByteType);
  atlas.generateMipmaps = true; atlas.minFilter = THREE.LinearMipmapLinearFilter; atlas.magFilter = THREE.LinearFilter; atlas.anisotropy = 4;
  atlas.wrapS = atlas.wrapT = THREE.ClampToEdgeWrapping; atlas.needsUpdate = true;
  return atlas;
}

/** Unit quad corners (-1..1) used by the instanced billboards. */
export function quadGeometry() {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

/** Premultiplied-alpha blending: alpha 0 with colour added is additive, so sparks and soft smoke share one pass. */
export const PREMUL = {
  side: THREE.DoubleSide,
  transparent: true, depthWrite: false, depthTest: true, blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
};

// Per-frame camera motion, wind at the camera and cab-culling matrix, shared by particles and rain (computed once per frame).
const _prev = new THREE.Vector3(), _d = new THREE.Vector3(), _wv = new THREE.Vector3();
let lastFrame = -1, camInit = false;
export function updateFxCommon(ctx, dt, groundAt) {
  const f = ctx.U.uFrame.value; if (f === lastFrame) return; lastFrame = f;
  const cam = ctx.camera.position, rdt = ctx.time.rdt || dt;
  if (!camInit) { _prev.copy(cam); camInit = true; }
  _d.copy(cam).sub(_prev); _prev.copy(cam);
  if (_d.length() > 30 || dt <= 0) _d.set(0, 0, 0); else _d.multiplyScalar(1 / Math.max(dt, 1e-4));
  FXU.uCamVel.value.lerp(_d, 1 - Math.exp(-30 * rdt));
  ctx.storm.windAt(cam.x, groundAt(cam.x, cam.z) + 2, cam.z, _wv);
  FXU.uWindCam.value.set(_wv.x, _wv.y * 0.2, _wv.z);
  const cockpit = ctx.rig?.mode === 'cockpit'; FXU.uCab.value = cockpit ? 1 : 0;
  if (cockpit) { ctx.truck.group.updateMatrixWorld(); FXU.uCabInv.value.copy(ctx.truck.group.matrixWorld).invert(); }
}
export const resetFxCommon = () => { camInit = false; };

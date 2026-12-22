// What years of use have done to the ground of a farmyard. The terrain shader paints the bare yard; this lays a
// tint over it — packed wheel tracks, weeds against the walls and in the corners nothing drives through, oil under
// the pickup, straw at the barn door, dried puddles, and the darkening where anything stands on the ground.
// It is drawn as a multiply (2·src·dst) so it inherits the terrain's own lighting and shadows exactly.
import * as THREE from 'three';
import { GLSL_COMMON, withCommon } from '../shaders/common.js';
import { FARMS, terrainHeight, roadDX, roadDZ } from './layout.js';
import { ROAD } from '../core/config.js';
import { makeRng } from '../core/math.js';

const N = 256, PAD = 5, REACH = 3;      // mask resolution, margin beyond the yard radius, metres encoded in the distance channel

const VERT = /* glsl */`
attribute vec2 aDrive;
varying vec3 vP; varying vec2 vDrive;
void main(){ vP=position; vDrive=aDrive;
  // drawn a hair nearer the eye than the ground it tints: the same on screen at any range, unlike a polygon offset
  gl_Position=projectionMatrix*viewMatrix*vec4(mix(position,uCamPos,.004),1.); }`;
const FRAG = /* glsl */`
uniform sampler2D uM1, uM2; uniform vec4 uBox;
varying vec3 vP; varying vec2 vDrive;
void main(){
  vec2 p=vP.xz; float dist=length(vP-uCamPos);
  vec2 uv=(p-uBox.xy)*uBox.z+.5;
  float inb=step(0.,uv.x)*step(uv.x,1.)*step(0.,uv.y)*step(uv.y,1.);
  vec4 a=texture2D(uM1,uv), b=texture2D(uM2,uv)*inb;
  float d=mix(${REACH}.,a.r*${REACH}.,inb), track=a.g*inb, traffic=a.b*inb, oil=a.a*inb;
  float n0=vnoise(p*.43), n1=fbm3o(p*.9), n2=vnoise(p*3.7), n3=vnoise(p*17.);
  // the bare yard as the terrain draws it: this farm's disc and its drive, the same ragged edge
  float ya=max(1.-smoothstep(uBox.w*.72,uBox.w,length(p-uBox.xy)),vDrive.y*(1.-smoothstep(1.9,2.7,abs(vDrive.x))));
  ya=smoothstep(.25,.75,ya*(1.+(n0-.5)*.9));
  if(vDrive.y>.5){ float ac=abs(vDrive.x);
    track=max(track,1.-smoothstep(.12,.45,abs(ac-.82))); traffic=max(traffic,(1.-smoothstep(1.1,2.1,ac))*smoothstep(.1,.5,ac)); }
  track*=.5+.75*n1;
  vec3 m=vec3(.86+.28*vnoise(p*.13+3.));
  // packed pale where wheels run, looser and darker where they do not
  m*=mix(vec3(.93,.91,.87),vec3(1.24,1.21,1.15),clamp(track,0.,1.));
  // weeds: against every wall, and in the corners nothing drives through
  float wall=(1.-smoothstep(.45,1.5,d+(n1-.5)))*step(.02,d);
  float waste=smoothstep(.58,.8,.6*vnoise(p*.21+7.)+.4*n1+.3*(1.-ya))*(1.-smoothstep(0.,.5,traffic));
  float veg=clamp(max(wall*(1.-traffic*1.3),waste*.85),0.,1.)*smoothstep(.2,.55,n2*.6+n3*.4+.12);
  vec3 vegc=mix(vec3(.5,.66,.34),vec3(.84,.78,.5),smoothstep(.35,.75,n0));
  m=mix(m,vegc*.74,veg*.85);
  // contact: whatever stands here shades the ground at its foot
  m*=1.-(exp(-d*2.4)*.5+(1.-smoothstep(0.,.25,d))*.28)*inb;
  // old oil, soaked in and dusted over
  m*=mix(vec3(1.),vec3(.3,.29,.3),smoothstep(.3,.6,oil*(.55+.9*n2)));
  if(b.b>.01){ // wet: overflow round the stock tank, a yard full of cattle; dark, poached into hoof holes
    float wt=smoothstep(.3,.55,b.b*(.5+.95*n1)), hf=smoothstep(.55,.75,vnoise(p*6.5))*(1.-smoothstep(15.,40.,dist));
    m=mix(m,vec3(.47,.44,.41)*(.85+.3*n2)*(1.-.45*hf),wt*.92); }
  if(b.r+b.g>.01){
    // straw: single stalks up close, a yellow cast from further off
    float hay=b.r*(.4+.7*n1), fl=step(1.-hay*.45,hash12(floor(p*vec2(41.,37.))+.5))*(1.-smoothstep(18.,45.,dist));
    m=mix(m,m*vec3(1.22,1.13,.82),hay*.4); m=mix(m,vec3(1.7,1.48,.86),fl*.8);
    // dried puddles: pale silt, a darker tide line, a few cracks
    float si=b.g*(.45+1.1*n1), pud=smoothstep(.45,.6,si), rim=smoothstep(.34,.45,si)*(1.-pud);
    m=mix(m,vec3(1.2,1.18,1.13),pud*.7); m*=1.-.28*rim;
    m*=1.-.3*pud*(1.-smoothstep(0.,.05,abs(n2-.5)))*(1.-smoothstep(20.,50.,dist));
  }
  float k=max(ya,(1.-smoothstep(.3,1.2,d))*inb)*(1.-smoothstep(480.,640.,dist))*(1.-.85*damageAt(p));
  gl_FragColor=vec4(mix(vec3(1.),m,k)*.5,1.);
}`;

export function createYard(ctx, DT) {
  const { scene, U } = ctx;
  const farms = FARMS.map(() => ({ feet: [], paths: [], spots: [] }));
  const meshes = [];
  const _v = new THREE.Vector3();

  const api = {
    /** Something standing on the ground: a box (half sizes hx, hz) or a disc (r) at local (ox, oz) of the frame M. */
    foot(i, M, hx, hz, ox = 0, oz = 0, r = 0, soft = false) {
      const e = M.elements, x = e[0] * ox + e[8] * oz + e[12], z = e[2] * ox + e[10] * oz + e[14], l = Math.hypot(e[0], e[2]) || 1;
      farms[i].feet.push({ x, z, ax: e[0] / l, az: e[2] / l, hx, hz, r, soft });
    },
    /** A worn way from a to b (world xz). wide: wheels, else feet. */
    path(i, a, b, wide = true) { farms[i].paths.push({ a, b, wide }); },
    /** kind: 0 oil, 1 straw, 2 dried puddle, 3 wet ground */
    spot(i, x, z, r, kind) { farms[i].spots.push({ x, z, r, kind }); },
    feet: (i) => farms[i].feet,
    commit, update,
  };

  const sdFoot = (f, x, z) => {
    const dx = x - f.x, dz = z - f.z;
    if (f.r) return Math.hypot(dx, dz) - f.r;
    const u = Math.abs(dx * f.ax + dz * f.az) - f.hx, v = Math.abs(-dx * f.az + dz * f.ax) - f.hz;
    return Math.hypot(Math.max(u, 0), Math.max(v, 0)) + Math.min(Math.max(u, v), 0);
  };
  const sdSeg = (p, x, z) => {
    const ex = p.b[0] - p.a[0], ez = p.b[1] - p.a[1], t = Math.max(0, Math.min(1, ((x - p.a[0]) * ex + (z - p.a[1]) * ez) / (ex * ex + ez * ez + 1e-9)));
    return Math.hypot(x - p.a[0] - ex * t, z - p.a[1] - ez * t);
  };
  const ss = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  function bake(i) {
    const f = FARMS[i], F = farms[i], R = f.r + PAD, m1 = new Uint8Array(N * N * 4), m2 = new Uint8Array(N * N * 4);
    for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) {
      const x = f.x + ((k + 0.5) / N - 0.5) * 2 * R, z = f.z + ((j + 0.5) / N - 0.5) * 2 * R, o = (j * N + k) * 4;
      let d = REACH;
      for (const ft of F.feet) { if (Math.abs(x - ft.x) + Math.abs(z - ft.z) > 40) continue; const q = sdFoot(ft, x, z); if (q < d) d = q; }
      let track = 0, traffic = 0;
      for (const p of F.paths) {
        const q = sdSeg(p, x, z);
        if (p.wide) { track = Math.max(track, 1 - ss(0.1, 0.5, Math.abs(q - 0.82))); traffic = Math.max(traffic, 1 - ss(1.5, 3.4, q)); }
        else { track = Math.max(track, 0.75 * (1 - ss(0.12, 0.5, q))); traffic = Math.max(traffic, 1 - ss(0.4, 1.3, q)); }
      }
      let oil = 0, hay = 0, silt = 0, wet = 0;
      for (const s of F.spots) { const q = 1 - ss(s.r * 0.25, s.r, Math.hypot(x - s.x, z - s.z)); if (s.kind === 0) oil = Math.max(oil, q); else if (s.kind === 1) hay = Math.max(hay, q); else if (s.kind === 2) silt = Math.max(silt, q); else wet = Math.max(wet, q); }
      m1[o] = Math.max(0, d) / REACH * 255; m1[o + 1] = track * 255; m1[o + 2] = traffic * 255; m1[o + 3] = oil * 255;
      m2[o] = hay * 255; m2[o + 1] = silt * 255; m2[o + 2] = wet * 255; m2[o + 3] = 255;
    }
    const mk = (data) => { const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType); t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.needsUpdate = true; return t; };
    return [mk(m1), mk(m2), R];
  }

  function geometry(i, R) {
    const f = FARMS[i], pos = [], drv = [], idx = [], G = Math.ceil(R / 1.25), row = G + 1;
    for (let j = 0; j <= G; j++) for (let k = 0; k <= G; k++) { const x = f.x + (k / G - 0.5) * 2 * R, z = f.z + (j / G - 0.5) * 2 * R; pos.push(x, terrainHeight(x, z), z); drv.push(0, 0); }
    for (let j = 0; j < G; j++) for (let k = 0; k < G; k++) { const a = j * row + k; idx.push(a, a + row, a + 1, a + 1, a + row, a + row + 1); }
    // the drive, from the edge of the mask out to the road
    const o = [[-1, 0], [1, 0], [0, -1], [0, 1]][f.drive - 1], base = pos.length / 3, cols = [-3.2, -1.6, 0, 1.6, 3.2];
    let rows = 0;
    for (let s = R; s < 520; s += 2.5, rows++) {
      const cx = f.x + o[0] * s, cz = f.z + o[1] * s;
      for (const c of cols) { const x = cx - o[1] * c, z = cz + o[0] * c; pos.push(x, terrainHeight(x, z), z); drv.push(c, 1); }
      if ((f.drive < 3 ? roadDX(cx) : roadDZ(cz)) < ROAD.half + 0.5) { rows++; break; }
    }
    for (let j = 0; j < rows - 1; j++) for (let k = 0; k < cols.length - 1; k++) { const a = base + j * cols.length + k; idx.push(a, a + 1, a + cols.length, a + 1, a + cols.length + 1, a + cols.length); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aDrive', new THREE.Float32BufferAttribute(drv, 2)); g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }

  /** Tufts of weed and grass standing where the mask says nothing treads: real blades, so the wall line is never a clean edge. */
  function weeds(i, R) {
    const f = FARMS[i], F = farms[i], rng = makeRng(4100 + i * 17), I = new THREE.Matrix4();
    DT.setFarm(i); DT.frame(I); DT.part(0); DT.lod(1); DT.nrm([0, 1, 0]);
    const trod = (x, z) => { for (const p of F.paths) if (sdSeg(p, x, z) < (p.wide ? 2.2 : 0.7)) return true; return false; };
    const tuft = (x, z, h, dry, m = 7) => {
      const y = terrainHeight(x, z) - 0.03, n = m + ((rng() * 8) | 0);
      for (let b = 0; b < n; b++) {
        const an = rng() * 6.283, lean = 0.15 + rng() * 0.5, hh = h * (0.35 + rng() * 0.75), w = 0.004 + rng() * 0.006, plain = rng() < 0.85, cx = Math.cos(an), cz = Math.sin(an);
        const k = 0.75 + rng() * 0.5, g = dry > rng() ? [0.44 * k, 0.37 * k, 0.2 * k] : [0.16 * k, 0.22 * k, 0.075 * k];
        const bx = x + (rng() - 0.5) * 0.3, bz = z + (rng() - 0.5) * 0.3, mx = bx + cx * lean * hh * 0.35, mz = bz + cz * lean * hh * 0.35, tx = bx + cx * lean * hh, tz = bz + cz * lean * hh;
        DT.aux(0.85, 0, 0, -0.25); if (plain) { DT.col(g[0] * 0.85, g[1] * 0.85, g[2] * 0.85, 0.85); DT.poly('metal', [[bx - cz * w, y, bz + cx * w], [bx + cz * w, y, bz - cx * w], [tx, y + hh, tz]], [[0, 0], [1, 0], [0.5, 1]]); continue; }
        DT.col(g[0] * 0.6, g[1] * 0.6, g[2] * 0.6, 0.7);
        DT.poly('metal', [[bx - cz * w, y, bz + cx * w], [bx + cz * w, y, bz - cx * w], [mx + cz * w * 0.8, y + hh * 0.6, mz - cx * w * 0.8], [mx - cz * w * 0.8, y + hh * 0.6, mz + cx * w * 0.8]], [[0, 0], [1, 0], [1, 0.6], [0, 0.6]]);
        DT.col(g[0], g[1], g[2], 1);
        DT.poly('metal', [[mx - cz * w * 0.8, y + hh * 0.6, mz + cx * w * 0.8], [mx + cz * w * 0.8, y + hh * 0.6, mz - cx * w * 0.8], [tx, y + hh, tz]], [[0, 0.6], [1, 0.6], [0.5, 1]]);
      }
    };
    // along the walls
    for (const ft of F.feet) {
      if (ft.soft) continue;
      const per = ft.r ? 6.283 * ft.r : 4 * (ft.hx + ft.hz), n = Math.round(per * (ft.r && ft.r < 0.4 ? 14 : 8));
      for (let k = 0; k < n; k++) {
        let lx, lz; const out = 0.06 + rng() * rng() * 0.7;
        if (ft.r) { const a = rng() * 6.283; lx = Math.cos(a) * (ft.r + out); lz = Math.sin(a) * (ft.r + out); }
        else { const t = rng() * per, e = ft.hx * 2; if (t < e) { lx = t - ft.hx; lz = ft.hz + out; } else if (t < 2 * e) { lx = t - e - ft.hx; lz = -ft.hz - out; } else { const q = (t - 2 * e) % (2 * ft.hz) - ft.hz; lx = (t - 2 * e < 2 * ft.hz ? 1 : -1) * (ft.hx + out); lz = q; } }
        const x = ft.x + lx * ft.ax - lz * ft.az, z = ft.z + lx * ft.az + lz * ft.ax;
        if (trod(x, z) || rng() < 0.25) continue;
        let inside = false; for (const g of F.feet) if (g !== ft && sdFoot(g, x, z) < 0.05) { inside = true; break; }
        if (!inside) tuft(x, z, (0.12 + rng() * rng() * rng() * 0.5) * (1.1 - out), 0.62, 13);
      }
    }
    // and in loose drifts out in the yard
    for (let k = 0; k < 420; k++) {
      const a = rng() * 6.283, r = Math.sqrt(rng()) * f.r * 0.92, x = f.x + Math.cos(a) * r, z = f.z + Math.sin(a) * r;
      if (trod(x, z) || Math.sin(x * 0.23 + 1.7) * Math.cos(z * 0.19 - 0.6) + (rng() - 0.5) * 0.8 < 0.25) continue;
      let d = 9; for (const g of F.feet) d = Math.min(d, sdFoot(g, x, z)); if (d < 0.1) continue;
      tuft(x, z, 0.07 + rng() * 0.2, 0.7);
    }
    DT.nrm(null); DT.lod(0);
  }

  function commit() {
    for (let i = 0; i < FARMS.length; i++) {
      const rng = makeRng(5200 + i * 29), f = FARMS[i], F = farms[i];
      // a few places where rain stands and leaves its silt
      for (let k = 0; k < 5; k++) { const a = rng() * 6.283, r = (0.15 + rng() * 0.6) * f.r; api.spot(i, f.x + Math.cos(a) * r, f.z + Math.sin(a) * r, 1.5 + rng() * 2.5, 2); }
      const [t1, t2, R] = bake(i);
      weeds(i, R);
      const mat = new THREE.ShaderMaterial({
        uniforms: withCommon(U, { uM1: { value: t1 }, uM2: { value: t2 }, uBox: { value: new THREE.Vector4(f.x, f.z, 0.5 / R, f.r) } }),
        vertexShader: `${GLSL_COMMON}\n${VERT}`, fragmentShader: `precision highp float;\n${GLSL_COMMON}\n${FRAG}`,
        transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.DstColorFactor, blendDst: THREE.SrcColorFactor,
        blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      });
      const mesh = new THREE.Mesh(geometry(i, R), mat); mesh.matrixAutoUpdate = false; mesh.renderOrder = -900; mesh.frustumCulled = true;
      scene.add(mesh); meshes.push(mesh);
      F.feet.length = 0; F.paths.length = 0; F.spots.length = 0;
    }
  }
  function update(cam) {
    for (let i = 0; i < meshes.length; i++) { const f = FARMS[i]; _v.set(f.x - cam.x, 0, f.z - cam.z); meshes[i].visible = _v.lengthSq() < 760 * 760; }
  }
  return api;
}

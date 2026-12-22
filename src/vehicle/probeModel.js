// The tornado probe: a low, wide turtle of brushed titanium (0.95 m across, 0.38 m tall) with a thick bolted skirt, welded
// seams, a worn hazard band, stencilled markings, sensor ports and a status LED. Unused probes nest in a stack in the
// truck bed; deployed ones drop from the tail.
import * as THREE from 'three';
import { Geo, V, mat, dirtHooks, makeDirtUniforms } from './truckTextures.js';
import { patchStandard } from '../shaders/common.js';
import { clamp, smoothstep, makeRng, TAU } from '../core/math.js';

const PROFILE = [[0.456, 0.054], [0.432, 0.074], [0.412, 0.125], [0.375, 0.19], [0.32, 0.245], [0.25, 0.292], [0.17, 0.328], [0.09, 0.350], [0.03, 0.358], [0.0, 0.36]];
const RIBS = 6;
const range = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);

function buildProbe() {
  const g = new Geo(), led = new Geo();
  g.lathe([PROFILE], 44);
  // thick skirt: a rolled plate ring with a bolt circle, open underneath so the probes nest
  g.lathe([[[0.33, 0.0], [0.468, 0.0], [0.476, 0.008], [0.476, 0.046], [0.468, 0.055], [0.44, 0.058], [0.432, 0.074]]], 44);
  g.lathe([[[0.33, 0.0], [0.33, 0.03]]], 24, null, { flip: true });
  for (let i = 0; i < 18; i++) { const a = ((i + 0.5) / 18) * TAU; g.cyl(0.0105, 0.055, 0.066, 6, mat(Math.cos(a) * 0.455, 0, Math.sin(a) * 0.455)); }
  // weld seams run up the shell
  const prof = PROFILE.slice(0, -2), at = (t) => { const f = t * (prof.length - 1), i = Math.min(Math.floor(f), prof.length - 2), u = f - i; return [prof[i][0] + (prof[i + 1][0] - prof[i][0]) * u, prof[i][1] + (prof[i + 1][1] - prof[i][1]) * u]; };
  for (let k = 0; k < RIBS; k++) {
    const a = (k / RIBS) * TAU, ca = Math.cos(a), sa = Math.sin(a);
    g.tube(range(0, 1, 10).map((t) => { const [r, y] = at(t); return V(ca * (r + 0.001), y + 0.001, sa * (r + 0.001)); }), 0.0075, 5, null, { sx: 1.5, sy: 0.6 });
  }
  // two low grab handles welded to the skirt, three pressure ports, top deck with a stub antenna and cable gland
  for (let k = 0; k < 2; k++) g.tube([V(0.45, 0.06, -0.09), V(0.468, 0.105, -0.075), V(0.468, 0.105, 0.075), V(0.45, 0.06, 0.09)], 0.0095, 6, mat(0, 0, 0, 0, k * Math.PI + TAU / 12, 0), { caps: true });
  for (let k = 0; k < 3; k++) {
    const a = ((k + 0.5) / 3) * TAU, M = mat(Math.cos(a) * 0.238, 0.238, Math.sin(a) * 0.238, 0, -a, -0.64);
    g.cyl(0.036, -0.004, 0.016, 12, M, 0.005); g.cyl(0.019, 0.016, 0.021, 8, M);
  }
  g.lathe([[[0.0, 0.366], [0.078, 0.364], [0.085, 0.356], [0.085, 0.343]]], 20);
  g.tube([V(-0.03, 0.36, 0.02), V(-0.03, 0.47, 0.02)], 0.007, 5, null, { caps: true }); g.cyl(0.015, 0.36, 0.385, 8, mat(-0.03, 0, 0.02));
  g.cyl(0.018, 0.36, 0.378, 8, mat(0.04, 0, -0.04));
  g.cyl(0.022, 0.36, 0.372, 10, mat(0.045, 0, 0.04));
  led.lathe([[[0.0, 0.372], [0.013, 0.373], [0.016, 0.378], [0.011, 0.385], [0.0, 0.388]]], 10, mat(0.045, 0, 0.04));
  return { g, led };
}

function stencilTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 64; const x = c.getContext('2d');
  x.clearRect(0, 0, 512, 64); x.fillStyle = '#fff'; x.textBaseline = 'middle'; x.font = '900 44px "Arial Narrow", Arial, sans-serif';
  x.fillText('HP-07', 18, 34); x.font = '700 19px Arial, sans-serif'; x.fillText('IN-SITU PRESSURE / WIND', 190, 22); x.fillText('DO NOT MOVE  \u00b7  RECORDING', 190, 46);
  x.clearRect(64, 0, 3, 64); x.clearRect(110, 0, 3, 64);                              // stencil bridges
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.wrapS = THREE.RepeatWrapping; t.anisotropy = 8; return t;
}

function titaniumMaterial(U, du) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.40, 0.385, 0.365), metalness: 1, roughness: 0.42 });
  return patchStandard(m, U, dirtHooks({
    local: true, fragPars: 'uniform sampler2D uStencil; float tiBr;',
    pre: /* glsl */`{
      vec3 P=vOP; float ang=atan(P.z,P.x), rr=length(P.xz), sl=rr-P.y*1.25;
      // lathe-turned finish: fine rings round the axis, broken by handling scuffs
      float brush=vnoise(vec2(ang*2.5,sl*1100.))*.6+vnoise(vec2(ang*7.,sl*2600.))*.4; tiBr=brush;
      float blot=fbm2(vec2(ang*2.2,sl*7.));
      float sc=smoothstep(.80,.86,vnoise(vec2(ang*26.+P.y*30.,P.y*190.)+blot*2.));
      vec3 col=diffuseColor.rgb*(.78+.34*brush)*(.86+.28*blot);
      // heat tint: straw to blue, only beside the welds (seams, skirt joint, top deck)
      float rib=abs(fract((ang/6.2832)*${RIBS}.+.5)-.5)/${RIBS}.*6.2832*rr;
      float wd=min(min(rib,abs(P.y-.060)*1.3),abs(rr-.088)+step(P.y,.3));
      float heat=exp(-pow(wd/.017,2.))*step(.05,P.y)*(.6+.5*blot);
      vec3 tint=mix(vec3(.50,.36,.12),vec3(.16,.20,.42),smoothstep(.004,.016,wd+.006*(brush-.5)));
      col=mix(col,tint,heat*.62);
      col=mix(col,vec3(.62,.61,.59),sc*.35);
      // worn orange hazard band low on the shell, stencilled markings above it
      float band=smoothstep(.070,.074,P.y)*(1.-smoothstep(.116,.120,P.y))*step(.3,rr);
      float chip=smoothstep(.40,.62,fbm2(vec2(ang*16.,P.y*90.))+sc*.3);
      float orange=band*(1.-chip*.8);
      col=mix(col,vec3(.60,.15,.012)*(.7+.5*brush),orange);
      vec2 suv=vec2(fract(ang/6.2832*2.+.13)*1.9,(P.y-.150)/.058);
      float ink=(suv.x<1.&&suv.y>0.&&suv.y<1.) ? texture2D(uStencil,vec2(1.-suv.x,suv.y)).a : 0.;
      ink*=smoothstep(.25,.5,fbm2(vec2(ang*30.,P.y*120.))+.25);
      col=mix(col,vec3(.035,.035,.04),ink*.88);
      gWear=max(orange,ink);
      diffuseColor.rgb=col;
    }`,
    mid: 'gH+=tiBr*.00022*(1.-gMud);',
    rough: 'roughnessFactor=mix(clamp(roughnessFactor*(.82+.42*tiBr),.3,.6),.6,gWear);', metal: 'metalnessFactor*=1.-gWear*.95;',
  }), { ...du, uStencil: { value: stencilTexture() } }, 'probe-titanium');
}

export async function create(ctx) {
  const du = makeDirtUniforms(); du.uMud.value = 0.16; du.uDust.value = 0.32;
  const { g, led } = buildProbe(), bodyGeo = g.toBuffer(), ledGeo = led.toBuffer(), ti = titaniumMaterial(ctx.U, du);
  const mkLed = (c) => patchStandard(new THREE.MeshStandardMaterial({ color: c.clone().multiplyScalar(0.3), roughness: 0.15, emissive: c, emissiveIntensity: 0 }), ctx.U, {}, {}, `probe-led-${c.getHex()}`);
  const AMBER = new THREE.Color(1, 0.42, 0.04), GREEN = new THREE.Color(0.1, 1, 0.22);
  const fract1 = (x) => x - Math.floor(x), rng = makeRng(11), pool = [], deployed = new Map(), stowed = [], gnd = new THREE.Vector3(), _n = new THREE.Vector3(), _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);

  function makeVis() {
    const root = new THREE.Group(), body = new THREE.Mesh(bodyGeo, ti), amber = mkLed(AMBER), green = mkLed(GREEN), lamp = new THREE.Mesh(ledGeo, amber);
    body.castShadow = body.receiveShadow = true; lamp.castShadow = false; root.add(body, lamp);
    return { root, body, lamp, amber, green, t: 0, phase: rng() * 6, state: 'idle', p: null, from: new THREE.Vector3(), to: new THREE.Vector3(), yaw: 0, tilt: new THREE.Quaternion(), tx: 0, tz: 0 };
  }
  const acquire = () => { const v = pool.pop() || makeVis(); ctx.scene.add(v.root); return v; };
  const slots = () => ctx.truckModel?.anchors?.cradle;

  function terrainTilt(v, x, z) {
    const h = ctx.layout.terrainHeight, e = 0.45; _n.set(h(x - e, z) - h(x + e, z), 2 * e, h(x, z - e) - h(x, z + e)).normalize(); v.tilt.setFromUnitVectors(_up, _n);
  }
  function emitDust(pos, n, size) {
    const P = ctx.particles; if (!P?.emit) return;
    for (let i = 0; i < n; i++) { const a = rng() * TAU, s = 0.8 + rng() * 1.6; P.emit('dust', pos, new THREE.Vector3(Math.cos(a) * s, 0.4 + rng() * 0.9, Math.sin(a) * s), { size, life: 1.2 + rng(), count: 1 }); }
  }

  // stowed probes: cradle slots in the bed, hidden as the game hands them out
  function buildStowed() {
    const a = slots(); if (!a || stowed.length) return;
    a.forEach((pos, i) => { const v = makeVis(); v.root.position.copy(pos); v.root.rotation.y = i * 1.9 + 0.4; v.root.scale.setScalar(ctx.truckModel?.anchors?.cradleScale ?? 1); ctx.truck.group.add(v.root); v.state = 'stowed'; stowed.push(v); });
  }

  const api = {
    add(p) {
      const v = acquire(); v.p = p; v.state = 'drop'; v.t = 0; v.yaw = -p.yaw + rng() * 0.6;
      ctx.truck.group.updateMatrixWorld(true); v.from.set(0, 1.0, 3.25); ctx.truck.group.localToWorld(v.from);
      v.to.set(p.x, p.y, p.z); v.tx = (rng() - 0.5) * 0.5; v.tz = (rng() - 0.5) * 0.5; terrainTilt(v, p.x, p.z);
      v.root.position.copy(v.from); v.landed = false; deployed.set(p, v);
    },
    remove(p) { const v = deployed.get(p); if (!v) return; ctx.scene.remove(v.root); deployed.delete(p); pool.push(v); },
    reset() { for (const p of [...deployed.keys()]) api.remove(p); },
    update(dt) {
      buildStowed();
      const left = ctx.game?.probesLeft ?? 3, t = ctx.time?.now ?? 0;
      stowed.forEach((v, i) => { v.root.visible = i < left; });
      for (const [p, v] of deployed) {
        v.t += dt; const T = 0.55;
        if (v.state === 'drop') {
          const u = clamp(v.t / T), e = u * u, ph = 1 - u;
          v.root.position.set(v.from.x + (v.to.x - v.from.x) * smoothstep(0, 1, u * 1.05), v.from.y + (v.to.y - v.from.y) * e + Math.sin(u * Math.PI) * 0.25, v.from.z + (v.to.z - v.from.z) * smoothstep(0, 1, u * 1.05));
          v.root.quaternion.setFromEuler(new THREE.Euler(v.tx * ph * 1.4, v.yaw, v.tz * ph * 1.4, 'YXZ'));
          if (u >= 1) { v.state = 'settle'; v.t = 0; emitDust(gnd.set(v.to.x, v.to.y + 0.05, v.to.z), 14, 0.9); ctx.events?.emit?.('probeThud', { x: v.to.x, z: v.to.z }); }
        } else {
          const b = Math.max(0, 0.05 * Math.exp(-v.t * 14) * Math.cos(v.t * 40)), s = 1 - clamp(v.t / 0.25);
          v.root.position.set(v.to.x, v.to.y + b - 0.006, v.to.z);
          _q.setFromAxisAngle(_up, v.yaw); v.root.quaternion.copy(v.tilt).multiply(_q);
          if (s > 0) v.root.rotateX(Math.sin(v.t * 30) * 0.03 * s);
          if (v.state === 'settle' && v.t > 0.3) v.state = 'down';
        }
        // LED: amber blink while armed, steady green pulse while live, slow dim blink when done
        const st = p.state; v.lamp.material = st === 'live' ? v.green : v.amber;
        const on = st === 'armed' ? (fract1(t * 1.2 + v.phase) < 0.14 ? 1 : 0.04) : st === 'live' ? 0.65 + 0.35 * Math.sin(t * 5 + v.phase) : (fract1(t * 0.35 + v.phase) < 0.08 ? 0.5 : 0.02);
        v.lamp.material.emissiveIntensity = on * 9;
      }
    },
  };
  return api;
}

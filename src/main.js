import * as THREE from 'three';
import { QUALITY, SUN_COL, SUN_POWER } from './core/config.js';
import { Events, clamp, damp } from './core/math.js';
import { Input } from './core/input.js';
import { createUniforms } from './shaders/common.js';
import * as layout from './world/layout.js';
import { Storm } from './world/storm.js';
import { Pipeline } from './render/pipeline.js';
import { createFarShadow } from './render/farShadow.js';
import { create as createBasicVol } from './render/volumetricsBasic.js';
import { Truck } from './vehicle/truckPhysics.js';
import { CameraRig } from './game/cameras.js';
import { Game } from './game/game.js';

// Each system is an independent module exposing `create(ctx)`. A failure in one is logged and skipped.
const SYSTEMS = [
  ['volumetrics', () => import('./render/volumetrics.js')],
  ['terrain', () => import('./world/terrain.js')],
  ['grass', () => import('./world/grass.js')],
  ['debris', () => import('./world/debris.js')],
  ['farms', () => import('./world/farms.js')],
  ['roadside', () => import('./world/roadside.js')],
  ['scenery', () => import('./world/scenery.js')],
  ['particles', () => import('./fx/particles.js')],
  ['lightning', () => import('./fx/lightning.js')],
  ['rain', () => import('./fx/rain.js')],
  ['radar', () => import('./game/radar.js')],
  ['truckModel', () => import('./vehicle/truckModel.js')],
  ['probeModel', () => import('./vehicle/probeModel.js')],
  ['cockpit', () => import('./vehicle/cockpit.js')],
  ['hud', () => import('./game/hud.js')],
  ['audio', () => import('./audio/audio.js')],
];

const params = Object.fromEntries(new URLSearchParams(location.search));
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false, depth: false });
renderer.toneMapping = THREE.NoToneMapping; renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // the pipeline does both
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.info.autoReset = false;
renderer.debug.checkShaderErrors = !!params.debug || import.meta.env.DEV;

let saved = null; try { saved = localStorage.getItem('tornado-intercept-quality'); } catch { /* storage blocked */ }
const ctx = window.__ctx = {
  params, renderer, canvas, layout, events: new Events(), U: createUniforms(), systems: {}, colliders: [],
  quality: QUALITY[params.q] || QUALITY[saved] || QUALITY.high,
  scene: new THREE.Scene(), fxScene: new THREE.Scene(), glassScene: new THREE.Scene(),
  camera: new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.18, 14000),
  hudRoot: document.getElementById('hud'), time: { scale: 1, dt: 0, rdt: 0, now: 0 },
};
const { U, scene, fxScene, glassScene, camera, events } = ctx;
fxScene.matrixWorldAutoUpdate = glassScene.matrixWorldAutoUpdate = true;

// ---- light rig: one shadowed sun, one shadowless light driven by lightning, image-based ambient
const sun = ctx.sun = new THREE.DirectionalLight(new THREE.Color(...SUN_COL), SUN_POWER);
sun.castShadow = true; scene.add(sun, sun.target);
const flash = ctx.flashLight = new THREE.DirectionalLight(new THREE.Color(0.72, 0.82, 1), 0); scene.add(flash, flash.target);
function setupShadow() {
  const s = sun.shadow, q = ctx.quality; s.mapSize.set(q.shadow, q.shadow >> 1); s.map?.dispose(); s.map = null;
  Object.assign(s.camera, { left: -100, right: 100, top: 32, bottom: -32, near: 1, far: 620 }); s.camera.updateProjectionMatrix();
  s.bias = -0.0006; s.normalBias = 0.05; s.radius = 1.6;
}
const _f = new THREE.Vector3(), _d = new THREE.Vector3(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _yu = new THREE.Vector3();
function updateSun() {
  // Low sun: the shadow frustum is wide and short, and snapped to four texels so neither edges nor stippled penumbrae crawl.
  const d = U.uSunDir.value; camera.getWorldDirection(_f); _f.y = 0; _f.normalize();
  _d.copy(camera.position).addScaledVector(_f, 46); _d.y = layout.terrainHeight(_d.x, _d.z) + 6;
  _x.set(-d.z, 0, d.x).normalize(); _y.crossVectors(d, _x).normalize();
  const s = sun.shadow, tx = 800 / s.mapSize.x, ty = 256 / s.mapSize.y, a = _d.dot(_x), b = _d.dot(_y);
  _d.addScaledVector(_x, Math.round(a / tx) * tx - a).addScaledVector(_y, Math.round(b / ty) * ty - b);
  if (ctx.farShadow) ctx.farShadow.update(ctx.time.now, _x, _yu.copy(_y).negate(), _d);
  sun.target.position.copy(_d); sun.position.copy(_d).addScaledVector(d, 330); sun.target.updateMatrixWorld();
}

const input = ctx.input = new Input(canvas);
const storm = ctx.storm = new Storm(U);
const pipeline = new Pipeline(Object.assign(ctx, { pipeline: null, volumetrics: null })); ctx.pipeline = pipeline;
ctx.game = { controls: false };
const truck = ctx.truck = new Truck(ctx);
const rig = ctx.rig = new CameraRig(ctx);
const game = ctx.game = new Game(ctx);

ctx.setQuality = (name) => {
  ctx.quality = QUALITY[name]; try { localStorage.setItem('tornado-intercept-quality', name); } catch { /* storage blocked */ }
  setupShadow(); pipeline.scale = 1; pipeline.resize(); pipeline.main.samples = ctx.quality.msaa;
  for (const s of Object.values(ctx.systems)) s.setQuality?.(ctx.quality);
  events.emit('quality', ctx.quality);
};
ctx.restart = () => {
  storm.reset(); storm.speedMul = 1; truck.reset(); game.reset(false); rig.slow = false; rig.mode = rig.mode === 'orbit' ? rig.prev : rig.mode; rig.reset();
  for (const s of Object.values(ctx.systems)) s.reset?.();
  pipeline.cut(); events.emit('restart'); game.say('Get ahead of it. Drop a probe in its path.', 4);
};

function hotkeys() {
  if (input.hit('KeyR')) ctx.restart();
  if (input.hit('KeyC')) { if (rig.slow) rig.toggleOrbit(); rig.cycle(); }
  if (input.hit('KeyO')) rig.toggleOrbit();
  if (input.hit('KeyH')) events.emit('toggleHud');
  if (input.hit('KeyG')) ctx.setQuality(ctx.quality === QUALITY.high ? 'ultra' : 'high');
  if (input.hit('KeyM')) events.emit('toggleMute');
  if (game.state === 'intro' && input.pressed.size && ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Space'].some((k) => input.hit(k))) game.drive();
  if ((game.state === 'over' || game.state === 'done') && (input.hit('Enter') || input.hit('Space'))) ctx.restart();
}

let envT = -1e9, envRT = null, pmrem = null;
function updateEnv(force) {
  if (!force && ctx.time.now - envT < 14) return; envT = ctx.time.now;
  pmrem ||= new THREE.PMREMGenerator(renderer);
  const cube = ctx.volumetrics.renderEnv(renderer, camera.position); const next = pmrem.fromCubemap(cube, envRT); envRT = next; scene.environment = next.texture;
}

function step(rdt, render = true) {
  rdt = clamp(rdt, 0, 0.05); input.update(rdt); hotkeys(); // never negative: time running backwards makes every timer count up
  const want = rig.slow ? 0.2 : truck.state === 'loft' ? (truck.loftT < 0.25 ? 1 : 0.3) : 1;
  ctx.time.scale = damp(ctx.time.scale, want, 7, rdt); const dt = rdt * ctx.time.scale;
  Object.assign(ctx.time, { dt, rdt, now: ctx.time.now + dt });
  U.uTime.value += dt; U.uDt.value = dt; U.uFrame.value++;
  if (!ctx.freeze) { storm.update(dt); truck.update(dt); }
  truck.group.updateMatrixWorld(); // the cab camera rides on this matrix, so it must hold this frame's pose, not the last one
  game.update(dt); rig.update(dt, rdt); camera.updateMatrixWorld();
  const rain = storm.rainAt(camera.position.x, camera.position.z);
  U.uRain.value = damp(U.uRain.value, rain, 2, dt); U.uWet.value = damp(U.uWet.value, clamp(0.3 + rain * 1.1), 0.25, dt);
  for (const s of ctx.order) if (s.update) { try { s.update(dt, rdt); } catch (e) { if (!s._err) { s._err = true; console.error('[system update]', s._name, e); } } }
  updateSun(); if (render) { updateEnv(false); renderer.info.reset(); pipeline.render(rdt); }
  input.endFrame();
}

// Hold 60 fps by trading internal resolution, slowly and with hysteresis.
let ema = 16, holdT = 0;
// Dynamic resolution. Judged on the median frame, because a hitch (a shader compile, another program on the GPU) is not something
// fewer pixels would cure. And since a display never delivers frames faster than it refreshes, a steady 60 Hz says nothing about
// headroom: the only way to find out is to try the next step up, waiting longer before each retry that did not hold.
const recent = new Float32Array(90); let nFrames = 0, clock = 0, lastUp = -1e9, retry = 3000;
function adapt(ms) {
  ema += (clamp(ms, 4, 60) - ema) * 0.05; holdT += ms; clock += ms; recent[nFrames++ % recent.length] = ms;
  if (params.fixed || nFrames < recent.length || nFrames % 15) return;
  const mid = recent.slice().sort()[recent.length >> 1];
  if (mid > 20.5 && pipeline.scale > 0.55 && holdT > 1500) {
    if (clock - lastUp < 6000) retry = Math.min(retry * 2, 60000);
    pipeline.setScale(pipeline.scale - 0.1); holdT = 0;
  } else if (mid < 17.8 && pipeline.scale < 1 && holdT > retry) { pipeline.setScale(Math.min(1, pipeline.scale + 0.1)); lastUp = clock; holdT = 0; }
}

async function boot() {
  const only = params.only?.split(','), skip = params.skip?.split(',') || [];
  setupShadow(); ctx.order = [];
  ctx.basicVol = await createBasicVol(ctx); ctx.volumetrics = ctx.basicVol; pipeline.resize();
  for (const [name, load] of SYSTEMS) {
    if ((only && !only.includes(name)) || skip.includes(name) || (params.basic && name === 'volumetrics')) continue;
    try {
      const m = await load(); const s = await m.create(ctx); if (!s) continue;
      s._name = name; ctx.systems[name] = s; ctx[name] = s; ctx.order.push(s);
      if (name === 'volumetrics') pipeline.resize();
    } catch (e) { console.error(`[system ${name}]`, e); }
  }
  if (!params.nofar) ctx.farShadow = createFarShadow(ctx);
  camera.position.set(1.9, 4, 438); rig.update(0.016, 0.016); updateSun(); updateEnv(true);
  if (renderer.compileAsync) await Promise.race([renderer.compileAsync(scene, camera), new Promise((r) => setTimeout(r, 6000))]);
  // one frame from the cab, unseen: its glass and its shadow pass compile now and not as a hitch on the first press of C
  { const m = rig.mode; rig.set('cockpit'); step(1 / 60); rig.set(m); rig.reset(); }
  step(1 / 60); step(1 / 60); updateEnv(true);
  document.body.classList.add('ready'); events.emit('ready');
  addEventListener('resize', () => pipeline.resize());
  if (!params.manual) {
    // A frame's timestamp can predate a performance.now() read just before it, so the clock starts at the first frame.
    let last = -1;
    renderer.setAnimationLoop((now) => { const ms = last < 0 ? 0 : now - last; last = now; if (ms < 250) adapt(ms); step(ms / 1000); });
  }
}

/** Automation hooks used by tools/shot.mjs. */
window.__TI = {
  ctx, THREE, step: (n = 1, dt = 1 / 60) => { for (let i = 0; i < n; i++) step(dt, true); },
  sim: (n = 1, dt = 1 / 60) => { for (let i = 0; i < n; i++) step(dt, i === n - 1); },
  free: (cam, look, fov = 50, near = 0.2) => { rig.free = cam ? { cam, look, fov, near } : null; pipeline.cut(); },
  storm: (x) => { storm.reset(x); for (const s of ctx.order) s.reset?.(); }, truck: (x, z, yaw = 0, speed = 0) => { truck.reset(x, z, yaw, speed); rig.reset(); },
  env: () => updateEnv(true),
  stats: () => ({ calls: renderer.info.render.calls, tris: renderer.info.render.triangles, programs: renderer.info.programs.length, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, res: [pipeline.w, pipeline.h], ema }),
};
window.__TI.ready = boot().catch((e) => { console.error('[boot]', e); throw e; });

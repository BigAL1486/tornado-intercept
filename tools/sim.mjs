// Headless gameplay check: scripted drivers play whole runs against the real storm, truck and scoring code.
//   node tools/sim.mjs
import * as THREE from 'three';
import * as layout from '../src/world/layout.js';
import { Storm } from '../src/world/storm.js';
import { Truck } from '../src/vehicle/truckPhysics.js';
import { Game } from '../src/game/game.js';
import { Events, clamp, damp } from '../src/core/math.js';

function world() {
  const ctx = { scene: new THREE.Scene(), events: new Events(), colliders: [], layout, U: { uWet: { value: 0.35 }, uTruckPos: { value: new THREE.Vector4() } }, input: { throttle: 0, brake: 0, steer: 0, handbrake: 0, deploy: false } };
  ctx.storm = new Storm(null); ctx.game = { controls: true }; ctx.truck = new Truck(ctx); ctx.game = new Game(ctx); return ctx;
}
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
/** Drive toward a point at a target speed with simple pursuit steering. */
function pursue(ctx, x, z, v) {
  const t = ctx.truck, i = ctx.input, want = Math.atan2(x - t.pos.x, -(z - t.pos.z)), e = wrap(want - t.yaw);
  i.steer = clamp(e * 2.4, -1, 1); const tv = v * (Math.abs(e) > 0.5 ? 0.35 : 1);
  i.throttle = t.fwd < tv ? clamp((tv - t.fwd) / 4) : 0; i.brake = t.fwd > tv + 1.5 ? clamp((t.fwd - tv) / 8) : 0;
}
const FPS = 1 / 60;
function run(name, script, T = 420) {
  const ctx = world(), { storm, truck, game } = ctx, log = []; ctx.events.on('message', (m) => log.push(`${game.t.toFixed(0)}s ${m.text}`));
  game.drive(); let maxLight = 0, vmax = 0, nan = false;
  for (let t = 0; t < T && !['over', 'done'].includes(game.state); t += FPS) {
    script(ctx, t); storm.update(FPS); truck.update(FPS); game.update(FPS);
    const rain = storm.rainAt(truck.pos.x, truck.pos.z); ctx.U.uWet.value = damp(ctx.U.uWet.value, clamp(0.3 + rain * 1.1), 0.25, FPS);
    maxLight = Math.max(maxLight, truck.light); vmax = Math.max(vmax, truck.speed);
    if (!Number.isFinite(truck.pos.x + truck.pos.y + truck.yaw + game.score)) { nan = true; break; }
  }
  console.log(`\n== ${name}: ${game.state} at ${game.t.toFixed(0)}s, score ${Math.round(game.score)} (prox ${Math.round(game.proximity)}, wind ${Math.round(game.windScore)}, pres ${Math.round(game.presScore)}, probes ${Math.round(game.probeScore)})`);
  console.log(`   closest ${game.closest.toFixed(0)} m, peak wind ${(game.peakWind * 2.237).toFixed(0)} mph, min p ${game.minPressure.toFixed(0)}, max lift ${maxLight.toFixed(2)}, vmax ${(vmax * 2.237).toFixed(0)} mph${nan ? '  !! NaN' : ''}`);
  console.log('   ' + log.join(' | ')); return { ctx, nan };
}

// 1. Classic intercept: north up the start road, drop at the track, keep going north.
let st = 0;
run('drop and run north', (c) => { const { truck: t, input: i, game: g } = c, tz = layout.trackZ(0) + layout.trackR(0) * 0.8;
  if (g.probesLeft === 3) { const d = t.pos.z - tz; pursue(c, 1.9, t.pos.z - 60, d < 6 ? 0 : Math.min(42, Math.sqrt(Math.max(0, d) * 2 * 3.2) + 2)); i.deploy = d < 14; }
  else { i.deploy = false; pursue(c, 1.9, t.pos.z - 60, 44); if (t.pos.z < -1700) i.throttle = 0; } }, 100);
// 2. Same drop, but reverse course south.
run('drop, U-turn, run south', (c) => { const { truck: t, input: i, game: g } = c, tz = layout.trackZ(0) + layout.trackR(0) * 0.8;
  if (g.probesLeft === 3) { const d = t.pos.z - tz; pursue(c, 1.9, t.pos.z - 60, d < 6 ? 0 : Math.min(42, Math.sqrt(Math.max(0, d) * 6.4) + 2)); i.deploy = d < 14; }
  else { i.deploy = false; const back = Math.abs(wrap(t.yaw - Math.PI)) < 0.5; if (back) pursue(c, -1.9, t.pos.z + 60, 44); else { i.steer = 1; i.throttle = 0.8; i.brake = 0; } } }, 100);
// 3. Drive straight at the funnel.
run('drive into it', (c) => pursue(c, c.storm.x, c.storm.z, 40), 200);
// 4. Park at the start.
run('park at start', (c) => { c.input.throttle = 0; c.input.brake = 1; }, 90);
// 5. Shadow it from 330 m south for a long chase on open ground.
run('shadow from the south', (c) => { const { storm: s } = c; pursue(c, s.x + 160, s.z + s.R + 330, 36); }, 420);
// 6. Leapfrog: get ahead on the east-west road, turn north, drop three probes on successive roads.
{ let leg = 1; run('leapfrog three probes', (c) => { const { truck: t, input: i, game: g, storm: s } = c; const L = 804.67, rx = leg * L;
  const onNS = Math.abs(t.pos.x - rx) < 6, tz = layout.trackZ(rx) + layout.trackR(rx) * 0.75; i.deploy = false;
  if (!onNS) pursue(c, Math.abs(t.pos.z + 180) > 5 && t.pos.x < rx - 20 ? (t.pos.x + (Math.abs(t.pos.z + 180) < 40 ? 40 : 0)) : Math.min(rx, t.pos.x + 45), Math.abs(rx - t.pos.x) < 30 ? -260 : t.pos.z > -150 ? t.pos.z - 45 : -178, t.pos.x > rx - 90 ? 14 : 42);
  else if (g.probesLeft === 4 - leg && s.x < rx - 520) { const d = t.pos.z - tz; pursue(c, rx, t.pos.z - 60, d < 6 ? 0 : Math.min(38, Math.sqrt(Math.max(0, d) * 6) + 2)); i.deploy = d < 14; }
  else if (g.probesLeft < 4 - leg || s.x >= rx - 520) { const back = Math.abs(wrap(t.yaw - Math.PI)) < 0.5; if (t.pos.z > -215) { leg++; } else if (back) pursue(c, rx, t.pos.z + 60, 36); else { i.steer = 1; i.throttle = 0.8; i.brake = 0; } } }, 420); }
// Wind profile
{ const s = new Storm(null), v = new THREE.Vector3(); console.log('\nr/R  wind mph (east side, 1.4 m) | pressure');
  for (const q of [0, 0.5, 1, 1.2, 1.5, 2, 3, 4, 6]) { const x = s.x, z = s.z + q * s.R, w = s.windAt(x, s.y + 1.4, z, v).length(); console.log(`${q}  ${(w * 2.237).toFixed(0)}  ${s.pressureAt(x, z).toFixed(0)} hPa`); }
  console.log('farm hits:', layout.FARMS.map((f) => `${f.x},${f.z.toFixed(0)} off ${(f.z - layout.trackZ(f.x)).toFixed(0)}/${layout.swathR(f.x).toFixed(0)}`).join(' ; ')); }

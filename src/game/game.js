// Run state, probes, scoring and the camera-independent rules.
import * as THREE from 'three';
import { clamp, damp, smoothstep } from '../core/math.js';
import { terrainHeight, TRACK } from '../world/layout.js';

const BEST = 'tornado-intercept-best';
const store = { get() { try { return +localStorage.getItem(BEST) || 0; } catch { return 0; } }, set(v) { try { localStorage.setItem(BEST, String(Math.round(v))); } catch { /* storage blocked */ } } };
export const PROBES = 3, DEPLOY_TIME = 0.9, DEPLOY_MAX_SPEED = 9;

export class Game {
  constructor(ctx) {
    this.ctx = ctx; this.best = store.get(); this.probes = [];
    ctx.events.on('debrisPass', (e) => { if (this.state === 'drive' && e.dist < 4.5) this.award(150, 'DEBRIS NEAR MISS'); });
    ctx.events.on('lofted', () => { this.state = 'lofted'; this.endT = 0; if (this.message) this.message.until = 0; });
    this.reset(true);
  }
  /** state: intro (truck idling, storm nearly stationary), drive, lofted (tumbling), over (summary shown), done (storm roped out) */
  reset(intro = false) {
    this.state = intro ? 'intro' : 'drive'; this.t = 0; this.endT = 0; this.score = 0; this.proximity = 0; this.peakWind = 0; this.minPressure = 1013; this.closest = 9999;
    this.probesLeft = PROBES; this.deployT = 0; this.message = null; this.probeScore = 0; this.windScore = 0; this.presScore = 0; this.bonus = 0; this.timeScale = 1; this.newBest = false; this.quiet = 0;
    for (const p of this.probes) this.ctx.probeModel?.remove?.(p); this.probes.length = 0; this._missT = 0;
  }
  get controls() { return this.state === 'drive'; }
  drive() { if (this.state !== 'intro') return; this.state = 'drive'; this.ctx.events.emit('drive'); this.say('Get ahead of it. Drop a probe in its path.', 5); }
  say(text, dur = 3, kind = 'info') { this.message = { text, until: this.t + dur, kind, id: (this._mid = (this._mid || 0) + 1) }; this.ctx.events.emit('message', this.message); }
  award(n, label) { if (this.t - this._missT < 0.8) return; this._missT = this.t; this.bonus += n; this.ctx.events.emit('award', { points: n, label }); }

  /** Predicted closest approach (m) of the vortex centre to a ground point, and seconds until it. */
  approach(x, z) {
    const { storm } = this.ctx; const dt = (x - storm.x) / Math.max(4, storm.vx);
    return { miss: Math.abs(z - this.ctx.layout.trackZ(Math.max(x, storm.x))), eta: dt };
  }
  update(dt) {
    const { ctx } = this, { truck, storm, input } = ctx; this.t += dt;
    storm.speedMul = damp(storm.speedMul, this.state === 'intro' ? 0.12 : 1, 1.2, dt);
    if (this.state === 'intro') return;
    const d = storm.dist(truck.pos.x, truck.pos.z); this.distance = d;
    // eerie lull in the clear slot just outside the core
    this.quiet = damp(this.quiet, storm.rfdAt(truck.pos.x, truck.pos.z) * (1 - smoothstep(2.6, 4.6, d / storm.R)), 1.5, dt);
    if (this.state === 'drive') {
      this.closest = Math.min(this.closest, d); this.peakWind = Math.max(this.peakWind, truck.windSpeed); this.minPressure = Math.min(this.minPressure, truck.pressure);
      const edge = Math.max(0, d - storm.R); this.proximity += dt * 90 * Math.max(0, 1 - edge / 850) ** 2;
      this._deploy(dt);
      if (storm.x > TRACK.x1 - 120) { this.state = 'done'; this.endT = 0; this.finish(); }
    }
    this.windScore = Math.max(0, this.peakWind - 25) * 55; this.presScore = Math.max(0, 968 - this.minPressure) * 45;
    for (const p of this.probes) this._probe(p, dt);
    this.probeScore = this.probes.reduce((a, p) => a + p.score, 0);
    this.score = this.proximity + this.windScore + this.presScore + this.probeScore + this.bonus;
    if (this.state === 'lofted') { this.endT += dt; if (this.endT > 2.2) { this.state = 'over'; this.finish(); } }
  }
  finish() { this.newBest = this.score > this.best; if (this.newBest) { this.best = this.score; store.set(this.best); } this.ctx.events.emit('summary', { state: this.state }); }

  _deploy(dt) {
    const { input, truck } = this.ctx;
    if (!input.deploy || this.probesLeft <= 0) { this.deployT = Math.max(0, this.deployT - dt * 3); if (!input.deploy) this._latch = false; if (input.deploy && this.probesLeft <= 0 && !this._latch) { this._latch = true; this.say('No probes left'); } return; }
    if (this._latch) return;
    if (truck.speed > DEPLOY_MAX_SPEED) { if (!this._warned || this.t - this._warned > 2.5) { this._warned = this.t; this.say('Too fast to drop. Slow below 20 mph.', 2, 'warn'); } return; }
    this.deployT += dt;
    if (this.deployT < DEPLOY_TIME) return;
    this.deployT = 0; this._latch = true; this.probesLeft--;
    const b = 3.9, x = truck.pos.x - Math.sin(truck.yaw) * b, z = truck.pos.z + Math.cos(truck.yaw) * b;
    const a = this.approach(x, z), p = { id: PROBES - this.probesLeft, x, z, y: terrainHeight(x, z), yaw: truck.yaw, born: this.t, data: 0, score: 0, peak: 0, minP: 1013, closest: 9999, state: 'armed', ...a };
    this.probes.push(p); this.ctx.probeModel?.add?.(p); this.ctx.events.emit('probeDeploy', p);
    if (a.eta < 0) this.say('Probe down, but the vortex has already passed this spot', 4, 'warn');
    else if (a.miss < this.ctx.storm.R) this.say('Probe down in the path. GET OUT.', 4, 'good');
    else this.say(`Probe down. Projected miss ${Math.round(a.miss)} m`, 4);
  }
  _probe(p, dt) {
    const { storm } = this.ctx, d = storm.dist(p.x, p.z); p.dist = d; p.closest = Math.min(p.closest, d);
    if (p.state === 'done') return;
    const w = storm.windAt(p.x, p.y + 1, p.z, _w).length(); p.peak = Math.max(p.peak, w); p.minP = Math.min(p.minP, storm.pressureAt(p.x, p.z));
    const inside = 1 - smoothstep(storm.R * 0.75, storm.R * 1.5, d);
    if (inside > 0.02 && p.state === 'armed') { p.state = 'live'; this.say(`Probe ${p.id} is inside the vortex. Data streaming.`, 4, 'good'); this.ctx.events.emit('probeHit', p); }
    p.data = clamp(p.data + inside * dt / 13); p.score = p.data * 6000 + (p.data > 0.02 ? Math.max(0, 1 - p.closest / storm.R) * 4000 : 0);
    if (p.x < storm.x - storm.R * 1.6) { p.state = 'done'; const pct = Math.round(p.data * 100); if (pct > 0) { this.say(`Probe ${p.id} recovered ${pct}% of the core profile`, 5, 'good'); this.ctx.events.emit('probeDone', p); } }
  }
}
const _w = new THREE.Vector3();

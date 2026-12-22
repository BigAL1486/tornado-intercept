// Chase, cockpit and slow-motion orbit cameras with handheld operator noise.
import * as THREE from 'three';
import { clamp, damp, lerp, noise1, smoothstep, TAU } from '../core/math.js';
import { terrainHeight } from '../world/layout.js';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _q = new THREE.Quaternion();
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export class CameraRig {
  constructor(ctx) {
    this.ctx = ctx; this.cam = ctx.camera; this.mode = 'chase'; this.prev = 'chase'; this.slow = false; this.t = 0;
    this.pos = new THREE.Vector3(); this.shake = 0; this.kick = 0; this.free = null; this.reset();
    ctx.events.on('truckSlam', (e) => { this.kick += clamp(e.speed / 14); });
    ctx.events.on('crash', (e) => { this.kick += clamp(e.speed / 22); });
    ctx.events.on('thunder', (e) => { this.kick += clamp(0.35 - e.dist / 4000, 0, 0.35); });
  }
  reset() { this.yaw = this.ctx.truck.yaw; this.bias = 0; this.lookY = 0; this.first = true; this.orbit = 2.35; this.kick = 0; }
  cycle() { this.set(this.mode === 'chase' ? 'cockpit' : 'chase'); }
  set(m) {
    if (m === this.mode) return;
    this.mode = m; this.first = true; this.ctx.pipeline.cut(true); this.ctx.events.emit('camera', { mode: m });
  }
  toggleOrbit() {
    this.slow = !this.slow;
    if (this.slow) { this.prev = this.mode; const { truck, storm } = this.ctx; this.orbit = Math.atan2(truck.pos.x - storm.x, truck.pos.z - storm.z) - 0.7; this.set('orbit'); } else this.set(this.prev);
  }
  /** Bearing of the vortex relative to the truck heading, wrapped to +-PI (positive = right). */
  stormBearing() { const { truck: t, storm: s } = this.ctx; return wrap(Math.atan2(s.x - t.pos.x, -(s.z - t.pos.z)) - t.yaw); }

  update(dt, rdt) {
    const { truck, storm, input, U } = this.ctx, c = this.cam; this.t += rdt; const T = this.t;
    if (this.free) { c.position.set(...this.free.cam); c.fov = this.free.fov || 50; c.near = this.free.near || 0.2; c.up.set(0, 1, 0); c.lookAt(...this.free.look); c.updateProjectionMatrix(); return; }
    const ws = truck.windSpeed, near = clamp(1 - storm.dist(truck.pos.x, truck.pos.z) / 900);
    this.kick = damp(this.kick, 0, 3.5, rdt);
    const target = 0.16 + clamp(truck.speed / 42) * 0.42 + clamp(ws / 70) * 0.6 + near * 0.35 + this.kick * 4;
    this.shake = damp(this.shake, target, 6, rdt);
    const S = this.shake, n = (f, s) => noise1(T * f, s) * 0.62 + noise1(T * f * 2.7, s + 40) * 0.28 + noise1(T * f * 6.1, s + 80) * 0.1;
    let fov = 58, near2 = 0.18;
    const cockpit = this.mode === 'cockpit' && truck.state !== 'ejected';

    if (cockpit) {
      const g = truck.group; near2 = 0.045; fov = 66 - input.zoom * 14;
      const eye = this.ctx.truckModel?.anchors?.eye || _b.set(-0.42, 1.62, 0.02);
      _a.set(eye.x + n(1.3, 1) * 0.006 * S - truck.ay * 0.0016, eye.y + n(1.7, 2) * 0.012 * S, eye.z + clamp(truck.ax, -9, 6) * 0.0035);
      c.position.copy(_a).applyMatrix4(g.matrixWorld);
      const b = this.stormBearing(); const want = Math.abs(b) < 1.9 ? clamp(b, -1.15, 1.15) * 0.2 : 0;
      this.bias = damp(this.bias, want, 0.9, rdt);
      _e.set(-0.055 - input.lookY + n(0.9, 3) * 0.006 * S, -(this.bias + input.lookX + truck.steerAngle * 0.35 + n(0.8, 4) * 0.006 * S), n(1.1, 5) * 0.008 * S - truck.roll * 0.35);
      c.quaternion.copy(g.quaternion).multiply(_q.setFromEuler(_e));
    } else if (this.mode === 'orbit') {
      this.orbit += rdt * 0.17 + input.lookX * 0; const R = 8.6 + 1.6 * Math.sin(T * 0.13) + input.zoom * 5, a = this.orbit - input.lookX;
      const hgt = 1.05 + 0.75 * (0.5 + 0.5 * Math.sin(T * 0.19)) + clamp(input.lookY, 0, 1) * 5;
      _a.set(truck.pos.x + Math.sin(a) * R, 0, truck.pos.z + Math.cos(a) * R); _a.y = Math.max(terrainHeight(_a.x, _a.z) + 0.7, truck.pos.y + hgt);
      if (this.first) c.position.copy(_a); else c.position.lerp(_a, 1 - Math.exp(-5 * rdt));
      // aim between the truck and the funnel so both stay in frame when they line up
      _b.set(storm.x - truck.pos.x, 0, storm.z - truck.pos.z).normalize();
      const vis = smoothstep(-0.2, 0.9, -(Math.sin(a) * _b.x + Math.cos(a) * _b.z));
      _a.set(truck.pos.x + _b.x * 2.2 * vis, truck.pos.y + 1.45 + vis * 1.5, truck.pos.z + _b.z * 2.2 * vis);
      c.up.set(n(0.5, 6) * 0.012, 1, 0); c.lookAt(_a); fov = 50;
    } else {
      const loft = truck.state === 'loft';
      const b = this.stormBearing(); const want = loft ? 0 : Math.abs(b) < 2.1 ? clamp(b, -1.25, 1.25) * lerp(0.34, 0.5, near) : 0;
      this.bias = damp(this.bias, want, 0.8, rdt);
      const hd = truck.speed > 2 && !loft ? Math.atan2(truck.vel.x, -truck.vel.z) : truck.yaw, mix = truck.fwd < -0.5 ? 0 : 0.45;
      const ty = truck.yaw + wrap(hd - truck.yaw) * mix;
      this.yaw = this.first ? ty : this.yaw + wrap(ty - this.yaw) * (1 - Math.exp(-3.4 * rdt));
      const yaw = this.yaw + this.bias + input.lookX, sp = clamp(truck.speed / 42);
      // the opening frame stands further back, then closes in as the truck pulls away
      this.wide = this.first ? +(this.ctx.game?.state === 'intro') : damp(this.wide ?? 0, this.ctx.game?.state === 'intro' ? 1 : 0, 1.1, rdt);
      const D = 7.1 + sp * 1.0 + this.wide * 1.7 + input.zoom * 3 + (loft ? 5 : 0), hgt = 1.72 + clamp(input.lookY, -0.3, 0.7) * 4 + (loft ? 1.0 : 0);
      _a.set(truck.pos.x - Math.sin(yaw) * D, truck.pos.y + hgt, truck.pos.z + Math.cos(yaw) * D);
      _a.y = Math.max(_a.y, terrainHeight(_a.x, _a.z) + 0.55);
      _a.x += n(0.8, 1) * 0.05 * S; _a.y += n(1.1, 2) * 0.05 * S; _a.z += n(0.9, 3) * 0.05 * S;
      if (this.first) this.pos.copy(_a);
      // lag vertically only: the truck should bob against a steadier camera
      this.pos.x = _a.x; this.pos.z = _a.z; this.pos.y = damp(this.pos.y, _a.y, loft ? 2 : 7, rdt); c.position.copy(this.pos);
      const lookUp = lerp(0.055, 0.085, near) - input.lookY * 0.25;
      if (loft) { c.up.set(n(0.6, 7) * 0.12, 1, 0); c.lookAt(_a.copy(truck.pos).setY(truck.pos.y + 0.6)); }
      else { _e.set(lookUp + n(0.9, 4) * 0.008 * S, -(yaw - this.bias * 0.12) + n(0.7, 5) * 0.008 * S, n(0.8, 6) * 0.012 * S - truck.roll * 0.12); c.quaternion.setFromEuler(_e); }
      fov = 57 + sp * 9 - input.zoom * 6;
    }
    this.fov = this.first ? fov : damp(this.fov, fov, 4, rdt); c.fov = this.fov; c.near = near2; c.updateProjectionMatrix(); this.first = false;
    // water on the lens for outside cameras
    const L = this.ctx.pipeline.lens.value, wet = this.mode === 'cockpit' ? 0 : clamp(truck.rain * 1.1 + near * 0.12); L.x = damp(L.x, wet, wet > L.x ? 0.7 : 0.35, rdt); if (this.mode === 'cockpit') L.x = 0;
  }
}

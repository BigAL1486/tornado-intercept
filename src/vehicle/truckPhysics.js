// Chase-truck dynamics: grip-limited bicycle model, wind load from the vortex field, sprung body, and a
// free-flight state once wind lift exceeds weight.
import * as THREE from 'three';
import { terrainHeight, roadDist, roadDX, roadDZ, fieldType } from '../world/layout.js';
import { ROAD } from '../core/config.js';
import { clamp, damp, lerp, noise1, smoothstep } from '../core/math.js';

const WB = 3.95, TRK = 1.74, G = 9.81;
/** Wheel centres in body space: front-left, front-right, rear-left, rear-right (forward is -z). */
export const WHEELS = [[-TRK / 2, -WB / 2], [TRK / 2, -WB / 2], [-TRK / 2, WB / 2], [TRK / 2, WB / 2]];
export const WHEEL_R = 0.445;
const LIFT_V = 76; // wind speed (m/s) at which the truck becomes weightless
const _w = new THREE.Vector3(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _q = new THREE.Quaternion(), _v = new THREE.Vector3();

export class Truck {
  constructor(ctx) {
    this.ctx = ctx;
    this.group = new THREE.Group(); ctx.scene.add(this.group);
    this.pos = new THREE.Vector3(); this.vel = new THREE.Vector3(); this.angVel = new THREE.Vector3();
    this.wind = new THREE.Vector3(); this.airRel = new THREE.Vector3(); this.quat = this.group.quaternion;
    this.wheels = WHEELS.map(() => ({ spin: 0, omega: 0, steer: 0, comp: 0, contact: true, slip: 0, y: 0, pos: new THREE.Vector3() }));
    this.reset();
  }
  reset(x = 1.9, z = 430, yaw = 0, speed = 0) {
    this.state = 'drive'; this.pos.set(x, terrainHeight(x, z), z); this.yaw = yaw; this.yawRate = 0;
    this.vel.set(Math.sin(yaw) * speed, 0, -Math.cos(yaw) * speed); this.angVel.set(0, 0, 0);
    this.steerAngle = 0; this.speed = speed; this.fwd = speed; this.lat = 0; this.rpm = 750; this.gear = 1; this.load = 0;
    this.heave = 0; this.heaveV = 0; this.pitch = 0; this.pitchV = 0; this.roll = 0; this.rollV = 0; this.ay = 0; this.ax = 0;
    this.slip = 0; this.normal = 1; this.light = 0; this.surface = 'road'; this.mu = 0.8; this.windSpeed = 0; this.pressure = 970; this.rain = 0; this.hail = 0;
    this.mud = this.mud || 0.45; this.airTime = 0; this.throttle = 0; this.braking = 0; this.reverse = false; this.damage = 0;
    this._pose();
  }
  get forward() { return _v.set(0, 0, -1).applyQuaternion(this.group.quaternion); }
  _pose() {
    const h = terrainHeight, c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    _e.set(this.pitch, -this.yaw, this.roll); this.group.quaternion.setFromEuler(_e);
    this.group.position.set(this.pos.x, this.pos.y + this.heave, this.pos.z);
    WHEELS.forEach(([bx, bz], i) => {
      const w = this.wheels[i], x = this.pos.x + c * bx - s * bz, z = this.pos.z + s * bx + c * bz;
      w.pos.set(x, h(x, z), z);
      const bodyY = this.pos.y + this.heave + bz * -Math.sin(this.pitch) + bx * Math.sin(this.roll);
      w.comp = clamp(w.pos.y - bodyY, -0.17, 0.2);       // suspension travel at this corner
    });
  }
  update(dt) {
    const n = Math.max(1, Math.ceil(dt / (1 / 120))), s = dt / n;
    for (let i = 0; i < n; i++) (this.state === 'drive' ? this._drive(s) : this._loft(s));
    if (this.state === 'drive') this._pose();
    const { storm } = this.ctx;
    this.pressure = storm.pressureAt(this.pos.x, this.pos.z); this.rain = storm.rainAt(this.pos.x, this.pos.z); this.hail = storm.hailAt(this.pos.x, this.pos.z);
    this.mud = clamp(this.mud + dt * this.speed * this.rain * 0.0006 * (this.surface === 'road' ? 1 : 1.6), 0, 1);
    this.ctx.U.uTruckPos.value.set(this.pos.x, this.pos.y, this.pos.z, this.speed);
  }
  _drive(dt) {
    const { storm, input, U } = this.ctx, live = this.ctx.game.controls;
    const thr = live ? input.throttle : 0, brk = live ? input.brake : 1, st = live ? input.steer : 0, hb = live ? input.handbrake : 0;
    const x = this.pos.x, z = this.pos.z, fx = Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = -fz, rz = fx;
    let vf = this.vel.x * fx + this.vel.z * fz, vl = this.vel.x * rx + this.vel.z * rz;

    // ---- surface
    const rd = roadDist(x, z), wet = U.uWet.value;
    let mu, roll, rough;
    if (rd < ROAD.half + 0.6) { this.surface = 'road'; mu = lerp(0.82, 0.43, wet); roll = 0.018 + wet * 0.022; rough = 0.45; }
    else if (rd < ROAD.edge) { this.surface = 'ditch'; mu = lerp(0.62, 0.36, wet); roll = 0.05 + wet * 0.05; rough = 1.0; }
    else { this.surface = 'field'; mu = lerp(0.6, 0.34, wet); roll = 0.075 + wet * 0.07 + [0.03, 0.012, 0.055, 0][fieldType(x, z)]; rough = 0.85; }
    this.mu = mu;

    // ---- wind load
    storm.gustyWindAt(x, this.pos.y + 1.4, z, this.wind);
    this.windSpeed = this.wind.length();
    _w.copy(this.wind).sub(this.vel); const ws = Math.hypot(_w.x, _w.z), wf = _w.x * fx + _w.z * fz, wl = _w.x * rx + _w.z * rz;
    this.airRel.copy(_w);
    const mass = 3600, k = 0.5 * 1.06 / mass;
    const awf = k * 3.0 * ws * wf, awl = k * 8.2 * ws * wl;
    const light = (this.windSpeed / LIFT_V) ** 2; this.light = light; // fraction of weight carried by the wind
    const N = clamp(1 - light, 0.03, 1); this.normal = N;
    const grip = mu * G * N;

    // ---- drivetrain
    const wantRev = brk > 0.2 && vf < 0.6 && thr < 0.1 && live; this.reverse = wantRev;
    let drive = 0;
    if (thr > 0.01) drive = Math.min(thr * 8.2, thr * 62 / Math.max(vf, 4));
    if (wantRev) drive = -brk * 3.6 * clamp(1 + vf / 7);
    const driveCap = grip * 0.92; const spin = clamp((Math.abs(drive) - driveCap) / 4, 0, 1);
    drive = clamp(drive, -driveCap, driveCap);
    let brake = wantRev ? 0 : brk * Math.min(9.5, grip) + hb * Math.min(4.2, grip * 0.55);
    let af = drive + awf - Math.sign(vf) * (roll * G * N + vf * vf * 0.00055);
    const nvf = vf + af * dt; vf = Math.abs(brake) > 0 ? Math.sign(nvf) * Math.max(0, Math.abs(nvf) - brake * dt) : nvf;
    if (!live && Math.abs(vf) < 0.3 && Math.abs(awf) < grip) vf = 0;

    // ---- steering and lateral grip
    const maxSt = lerp(0.6, 0.075, clamp(Math.abs(vf) / 38) ** 0.6);
    this.steerAngle = damp(this.steerAngle, st * maxSt, 9, dt);
    let yr = vf * Math.tan(this.steerAngle) / WB;
    const yrMax = grip * 1.05 / Math.max(Math.abs(vf), 3); const over = Math.max(0, Math.abs(yr) - yrMax);
    yr = clamp(yr, -yrMax, yrMax) + Math.sign(this.steerAngle) * hb * clamp(vf / 12) * 0.85;
    // crosswind weathervanes the nose; loose surfaces let it wander
    yr += clamp(wl * ws * 0.000028, -0.35, 0.35) * (1.25 - mu) + noise1(storm.t * 1.9, 9) * wet * clamp(vf / 30) * 0.05;
    this.yawRate = damp(this.yawRate, yr, 7 * mu + 1.2, dt); this.yaw += this.yawRate * dt;
    // Re-project velocity on the turned body: what does not follow is slip, bled off by the tyres.
    const wx = this.vel.x, wz = this.vel.z; const f2x = Math.sin(this.yaw), f2z = -Math.cos(this.yaw), r2x = -f2z, r2z = f2x;
    vl = wx * r2x + wz * r2z + awl * dt;
    const latGrip = grip * (hb ? 0.42 : 1) * (spin > 0.3 ? 0.7 : 1);
    const ds = Math.min(Math.abs(vl), latGrip * dt); vl -= Math.sign(vl) * ds;
    this.slip = damp(this.slip, clamp(Math.abs(vl) / 5 + spin * 0.8 + over * 0.6 + (brake > grip * 0.95 && vf > 4 ? 0.7 : 0)), 10, dt);
    this.vel.set(f2x * vf + r2x * vl, 0, f2z * vf + r2z * vl);
    this.pos.x += this.vel.x * dt; this.pos.z += this.vel.z * dt;
    this._collide();
    this.fwd = vf; this.lat = vl; this.speed = Math.hypot(this.vel.x, this.vel.z);

    // ---- sprung body
    const gh = terrainHeight, c = Math.cos(this.yaw), s = Math.sin(this.yaw), H = WHEELS.map(([bx, bz]) => gh(this.pos.x + c * bx - s * bz, this.pos.z + s * bx + c * bz));
    const gy = (H[0] + H[1] + H[2] + H[3]) / 4, gp = Math.atan2((H[0] + H[1] - H[2] - H[3]) / 2, WB), gr = Math.atan2((H[1] + H[3] - H[0] - H[2]) / 2, TRK);
    const d = this.speed, j = rough * clamp(d / 22, 0, 1.4), T = this.pos.x * 0.9 + this.pos.z * 0.9;
    const bump = (sd, f) => noise1(T * f, sd);
    const py = this.pos.y; this.pos.y = gy; // ride height follows ground, heave holds the difference
    this.heave += (py - gy); 
    this.ax = damp(this.ax, (drive - brake * Math.sign(vf)) , 12, dt); this.ay = damp(this.ay, this.yawRate * vf - awl * 0.6, 12, dt);
    const lift = light * 0.16;
    this.heaveV += ((lift + bump(11, 0.55) * 0.035 * j - this.heave) * 190 - this.heaveV * 13) * dt; this.heave = clamp(this.heave + this.heaveV * dt, -0.16, 0.5);
    const tp = gp + this.ax * 0.0052 + bump(12, 0.4) * 0.016 * j + noise1(storm.t * 3.3, 14) * clamp(ws / 70) * 0.012;
    this.pitchV += ((tp - this.pitch) * 150 - this.pitchV * 14) * dt; this.pitch += this.pitchV * dt;
    const tr = gr - this.ay * 0.0078 + bump(13, 0.47) * 0.02 * j - Math.sign(wl) * light * 0.16 + noise1(storm.t * 4.1, 15) * clamp(ws / 60) * 0.022;
    this.rollV += ((tr - this.roll) * 130 - this.rollV * 11) * dt; this.roll += this.rollV * dt;

    // ---- wheels, engine
    this.wheels.forEach((w, i) => {
      const front = i < 2; w.steer = front ? this.steerAngle : 0;
      const target = (vf / WHEEL_R) * (1 + (front ? 0.2 : 1) * spin * 1.8) * (hb && !front ? 0 : 1);
      w.omega = damp(w.omega, target, 14, dt); w.spin += w.omega * dt; w.slip = this.slip;
    });
    this.throttle = thr; this.braking = live ? brk * (wantRev ? 0 : 1) : (this.speed > 0.2 ? 1 : 0.35);
    const ratios = [0, 3.9, 2.3, 1.52, 1.12, 0.84, 0.66], wheelRpm = Math.abs(vf) * (1 + spin * 0.7) / WHEEL_R * 9.549 * 3.55;
    let r = wheelRpm * ratios[this.gear]; if (r > 3050 && this.gear < 6 && thr > 0) this.gear++; else if (r < 1350 && this.gear > 1) this.gear--;
    this.rpm = damp(this.rpm, clamp(Math.max(740 + thr * 700 * (1 - clamp(vf / 8)), wheelRpm * ratios[this.gear]), 700, 3500), 9, dt);
    this.load = damp(this.load, thr, 8, dt);

    // ---- loss of the truck
    this.airTime = light > 0.93 ? this.airTime + dt : Math.max(0, this.airTime - dt * 2);
    if (this.airTime > 0.32) this.loft();
  }
  loft() {
    if (this.state !== 'drive') return;
    this.state = 'loft'; this._pose(); this.loftT = 0;
    this.vel.x += this.wind.x * 0.2; this.vel.z += this.wind.z * 0.2; this.vel.y = 5.5;
    this.angVel.set(noise1(this.yaw * 9, 1) * 0.6 + 0.35, noise1(this.yaw * 7, 2) * 0.7, (Math.sign(noise1(this.pos.x, 3)) || 1) * 1.15);
    this.pos.y += this.heave; this.heave = 0;
    this.ctx.events.emit('lofted', { pos: this.pos.clone() });
  }
  _loft(dt) {
    const { storm } = this.ctx; this.loftT += dt;
    storm.windAt(this.pos.x, this.pos.y + 1, this.pos.z, this.wind); this.windSpeed = this.wind.length();
    _w.copy(this.wind).sub(this.vel); const ws = _w.length();
    this.vel.addScaledVector(_w, 0.5 * 1.06 * 15 / 3600 * ws * dt);
    // sustained updraft carries it for a while, then weight wins
    this.vel.y += (-G + G * 1.25 * (1 - smoothstep(1.8, 4.5, this.loftT)) * smoothstep(2.6, 0.6, storm.dist(this.pos.x, this.pos.z) / storm.Rc)) * dt;
    this.angVel.x += noise1(this.loftT * 1.3, 21) * 1.6 * dt; this.angVel.y += noise1(this.loftT * 1.1, 22) * 1.3 * dt; this.angVel.z += noise1(this.loftT * 1.2, 23) * 1.6 * dt;
    this.angVel.multiplyScalar(1 - 0.12 * dt);
    this.pos.addScaledVector(this.vel, dt);
    const a = this.angVel.length(); if (a > 1e-4) this.group.quaternion.premultiply(_q.setFromAxisAngle(_v.copy(this.angVel).divideScalar(a), a * dt));
    const g = terrainHeight(this.pos.x, this.pos.z), up = _v.set(0, 1, 0).applyQuaternion(this.group.quaternion).y;
    const clearance = 0.25 + (1 - up) * 0.95;
    if (this.pos.y < g + clearance && this.loftT > 0.6) {
      const imp = -this.vel.y; this.pos.y = g + clearance;
      if (imp > 2) { this.ctx.events.emit('truckSlam', { pos: this.pos.clone(), speed: imp }); this.damage = 1; }
      this.vel.y = Math.max(0, imp * 0.28); this.vel.x *= 0.72; this.vel.z *= 0.72; this.angVel.multiplyScalar(0.62);
    }
    this.speed = this.vel.length(); this.group.position.copy(this.pos);
    this.wheels.forEach((w) => { w.comp = damp(w.comp, -0.17, 6, dt); w.omega *= 1 - 0.4 * dt; w.spin += w.omega * dt; w.pos.copy(this.pos); w.contact = false; });
    this.rpm = damp(this.rpm, 3300, 3, dt); this.load = damp(this.load, 0.2, 2, dt);
  }
  _collide() {
    const cs = this.ctx.colliders, fx = Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    for (const c of cs) {
      if (c.dead || Math.abs(c.x - this.pos.x) > c.r + 5 || Math.abs(c.z - this.pos.z) > c.r + 5) continue;
      for (const o of [2.1, 0, -2.1]) {
        const dx = this.pos.x + fx * o - c.x, dz = this.pos.z + fz * o - c.z, d = Math.hypot(dx, dz), R = c.r + 1.05;
        if (d >= R || d < 1e-4) continue;
        const nx = dx / d, nz = dz / d, vn = this.vel.x * nx + this.vel.z * nz;
        if (vn < -0.2) this.ctx.events.emit('crash', { x: c.x, z: c.z, speed: -vn, collider: c, dir: [this.vel.x, this.vel.z] });
        if (c.soft) { c.dead = true; this.vel.multiplyScalar(0.94); break; }
        this.pos.x += nx * (R - d); this.pos.z += nz * (R - d);
        if (vn < 0) { this.vel.x -= nx * vn * 1.25; this.vel.z -= nz * vn * 1.25; this.vel.multiplyScalar(0.8); this.pitchV += vn * 0.02; this.damage = Math.min(1, this.damage + -vn * 0.012); }
      }
    }
  }
}

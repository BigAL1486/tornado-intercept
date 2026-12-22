import { clamp, damp } from './math.js';

/** Keyboard, mouse-look and gamepad, reduced to smooth axes and one-shot actions. */
export class Input {
  constructor(el) {
    this.keys = new Set(); this.pressed = new Set();
    this.throttle = 0; this.brake = 0; this.steer = 0; this.handbrake = 0; this.deploy = false;
    this.lookX = 0; this.lookY = 0; this.lookIdle = 9; this.zoom = 0; this.any = false; this.virtual = null;
    const typing = (e) => /INPUT|TEXTAREA|SELECT/.test(e.target?.tagName || '');
    addEventListener('keydown', (e) => {
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^(Arrow|Space)/.test(e.code)) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.keys.add(e.code); this.any = true;
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    let drag = null;
    el.addEventListener('pointerdown', (e) => { drag = [e.clientX, e.clientY]; el.setPointerCapture?.(e.pointerId); });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      this.lookX += (e.clientX - drag[0]) * 0.0042; this.lookY = clamp(this.lookY + (e.clientY - drag[1]) * 0.0032, -0.9, 0.7);
      drag = [e.clientX, e.clientY]; this.lookIdle = 0;
    });
    const end = () => { drag = null; };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    el.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom = clamp(this.zoom + Math.sign(e.deltaY) * 0.12, -1, 1.6); }, { passive: false });
    this._drag = () => !!drag;
  }
  hit(code) { return this.pressed.has(code); }
  update(dt) {
    const k = this.keys, on = (...c) => (c.some((x) => k.has(x)) ? 1 : 0);
    let t = on('KeyW', 'ArrowUp'), b = on('KeyS', 'ArrowDown'), s = on('KeyD', 'ArrowRight') - on('KeyA', 'ArrowLeft'), h = on('Space'), d = on('KeyE');
    const pad = navigator.getGamepads?.()?.find?.((g) => g && g.connected);
    if (pad) {
      const dz = (v) => (Math.abs(v) < 0.12 ? 0 : v);
      t = Math.max(t, pad.buttons[7]?.value || 0); b = Math.max(b, pad.buttons[6]?.value || 0);
      s = clamp(s + dz(pad.axes[0] || 0), -1, 1); h = Math.max(h, pad.buttons[0]?.pressed ? 1 : 0); d = Math.max(d, pad.buttons[2]?.pressed ? 1 : 0);
      const lx = dz(pad.axes[2] || 0), ly = dz(pad.axes[3] || 0);
      if (lx || ly) { this.lookX += lx * dt * 2.4; this.lookY = clamp(this.lookY + ly * dt * 1.4, -0.9, 0.7); this.lookIdle = 0; }
      const edge = (i, code) => { const p = pad.buttons[i]?.pressed; if (p && !this['_b' + i]) { this.pressed.add(code); this.any = true; } this['_b' + i] = p; };
      edge(3, 'KeyC'); edge(1, 'KeyO'); edge(9, 'KeyR'); edge(8, 'KeyH');
    }
    if (this.virtual) ({ t = t, b = b, s = s, h = h, d = d } = this.virtual); // scripted driving for tests
    this.throttle = damp(this.throttle, t, t > this.throttle ? 5 : 9, dt);
    this.brake = damp(this.brake, b, 10, dt);
    this.steer = damp(this.steer, s, Math.abs(s) > Math.abs(this.steer) ? 4.2 : 7, dt);
    this.handbrake = h; this.deploy = !!d;
    this.lookIdle = this._drag() ? 0 : this.lookIdle + dt;
    if (this.lookIdle > 2.2) { this.lookX = damp(this.lookX, 0, 1.6, dt); this.lookY = damp(this.lookY, 0, 1.6, dt); }
  }
  endFrame() { this.pressed.clear(); }
}

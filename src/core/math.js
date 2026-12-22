export const TAU = Math.PI * 2;
export const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
/** Frame-rate independent exponential approach. `rate` is 1/seconds. */
export const damp = (a, b, rate, dt) => lerp(a, b, 1 - Math.exp(-rate * dt));
export const fract = (x) => x - Math.floor(x);
export const mod = (a, b) => ((a % b) + b) % b;

/** Small seeded PRNG (mulberry32). Returns a function giving floats in [0,1). */
export function makeRng(seed = 1) {
  let a = seed >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  r.range = (lo, hi) => lo + (hi - lo) * r();
  r.pick = (arr) => arr[Math.floor(r() * arr.length)];
  r.sign = () => (r() < 0.5 ? -1 : 1);
  return r;
}

/** Cheap smooth 1D noise in [-1,1], used for handheld shake, gusts, idle jitter. */
export function noise1(x, seed = 0) {
  const h = (n) => fract(Math.sin(n * 127.1 + seed * 311.7) * 43758.5453) * 2 - 1;
  const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
  return lerp(h(i), h(i + 1), u);
}

export class Events {
  constructor() { this.map = new Map(); }
  on(name, fn) { (this.map.get(name) || this.map.set(name, []).get(name)).push(fn); return fn; }
  emit(name, data) { const l = this.map.get(name); if (l) for (const fn of l) { try { fn(data); } catch (e) { console.error(`[event ${name}]`, e); } } }
}

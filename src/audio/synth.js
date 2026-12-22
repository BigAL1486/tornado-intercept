// Offline synthesis of every sound the game needs. Pure JS (no Web Audio types) so it can be timed and
// inspected in Node. Each task returns { rate, ch:[Float32Array...] } (or an array of those = variants).
// Tasks are small (a few ms each) and run one at a time from audio.js so boot is never blocked.
import { makeRng } from '../core/math.js';

const PI2 = Math.PI * 2;
const F = (n) => new Float32Array(Math.max(1, n | 0));
export const TASKS = [];
const task = (name, essential, fn) => TASKS.push({ name, essential, fn });

// ---------------------------------------------------------------- DSP primitives
function coef(type, f, Q, fs) {
  f = Math.min(Math.max(f, 4), fs * 0.46); const w = PI2 * f / fs, c = Math.cos(w), al = Math.sin(w) / (2 * Q), a0 = 1 + al;
  let b0, b1, b2;
  if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; } else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; } else { b0 = al; b1 = 0; b2 = -al; }
  return [b0 / a0, b1 / a0, b2 / a0, -2 * c / a0, (1 - al) / a0];
}
/** In-place biquad. `wrap` primes the state with the end of the array so loops stay seamless. */
function filt(a, type, f, Q, fs, wrap = false) {
  const [b0, b1, b2, a1, a2] = coef(type, f, Q, fs); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const run = (from, to, write) => { for (let i = from; i < to; i++) { const x = a[i], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; if (write) a[i] = y; } };
  if (wrap) run(Math.max(0, a.length - 6000), a.length, false);
  run(0, a.length, true); return a;
}
function white(n, r) { const a = F(n); for (let i = 0; i < n; i++) a[i] = r() * 2 - 1; return a; }
function pink(n, r) {
  const a = F(n); let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1; b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    a[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
  }
  return a;
}
function unit(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * a[i]; const k = 1 / Math.sqrt(s / a.length + 1e-12); for (let i = 0; i < a.length; i++) a[i] *= k; return a; }
function peakOf(chs) { let p = 1e-9; for (const a of chs) for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > p) p = v; } return p; }
function norm(chs, peak = 0.9) { const k = peak / peakOf(chs); for (const a of chs) for (let i = 0; i < a.length; i++) a[i] *= k; return chs; }
function rmsNorm(chs, target, maxPeak = 0.95) {
  let s = 0, n = 0; for (const a of chs) { for (let i = 0; i < a.length; i++) s += a[i] * a[i]; n += a.length; }
  const k = Math.min(target / Math.sqrt(s / n + 1e-12), maxPeak / peakOf(chs)); for (const a of chs) for (let i = 0; i < a.length; i++) a[i] *= k; return chs;
}
/** Equal-power cross-fade of the tail into the head: input length N+xf, output length N, seamless when looped. */
function loopify(a, xf) {
  const N = a.length - xf, o = F(N); for (let i = 0; i < N; i++) o[i] = a[i];
  for (let i = 0; i < xf; i++) { const th = i / xf * Math.PI / 2; o[i] = a[i] * Math.sin(th) + a[N + i] * Math.cos(th); }
  return o;
}
/** Unit-RMS band-limited noise to cut bursts from. */
function pool(type, f, Q, fs, n, r) { const a = white(n, r); filt(a, type, f, Q, fs, true); return unit(a); }
/** Exponentially decaying burst of pooled noise; `att` samples of linear attack. */
function burst(out, pl, pOff, pos, len, amp, tau, fs, wrap = false, att = 0) {
  const N = out.length, M = pl.length, k = Math.exp(-1 / (Math.max(tau, 1e-4) * fs)); let e = amp, pi = pOff % M;
  for (let i = 0; i < len; i++) {
    let j = pos + i; if (j >= N) { if (!wrap) break; j %= N; } if (j < 0) continue;
    out[j] += pl[pi] * e * (i < att ? i / att : 1); if (++pi >= M) pi = 0; e *= k; if (e < 1e-5 * amp) break;
  }
}
/** Damped sinusoid via a 2-pole recursion (cheap, starts at zero so it never clicks). */
function ring(out, pos, f, tau, amp, fs, wrap = false, len = 0) {
  const N = out.length, r = Math.exp(-1 / (tau * fs)), w = PI2 * f / fs, c1 = 2 * r * Math.cos(w), c2 = -r * r;
  let s0 = 0, s1 = amp * r * Math.sin(w); const n = len || Math.min(Math.ceil(tau * fs * 7), N);
  for (let i = 0; i < n; i++) {
    let j = pos + i; if (j >= N) { if (!wrap) break; j %= N; } if (j >= 0) out[j] += s0;
    const s2 = c1 * s1 + c2 * s0; s0 = s1; s1 = s2;
  }
}
function stamp(out, tpl, pos, amp, wrap = true) {
  const N = out.length; for (let i = 0; i < tpl.length; i++) { let j = pos + i; if (j >= N) { if (!wrap) break; j %= N; } out[j] += tpl[i] * amp; }
}
const sh = (a, k) => { for (let i = 0; i < a.length; i++) a[i] = Math.tanh(a[i] * k); return a; };
const ex = (t, tau) => Math.exp(-t / tau);

// ---------------------------------------------------------------- continuous beds
task('rumble', true, () => {
  // Freight-train sub-bass: pink noise below 80 Hz plus integer-Hz tones (periodic over 10 s, so seamless).
  const fs = 8000, N = fs * 10, xf = fs, r = makeRng(11);
  const a = pink(N + xf, r); filt(a, 'lp', 75, 0.7, fs); filt(a, 'lp', 110, 0.7, fs); const n = loopify(unit(a), xf);
  const am = loopify(unit(filt(white(N + xf, r), 'lp', 0.8, 0.7, fs)), xf), o = F(N);
  const tones = [[26, 0.5], [31, 0.7], [37, 0.9], [44, 0.7], [52, 0.5], [61, 0.3]];
  const tab = F(fs); for (let i = 0; i < fs; i++) tab[i] = Math.sin(PI2 * i / fs);
  const amk = tones.map(() => 1);
  for (let i = 0; i < N; i++) {
    if ((i & 63) === 0) for (let k = 0; k < tones.length; k++) amk[k] = 1 + 0.35 * Math.sin(PI2 * (0.5 + k * 0.3) * i / fs + k);
    let s = 0; for (let k = 0; k < tones.length; k++) s += tab[(tones[k][0] * i + k * 1300) % fs] * tones[k][1] * amk[k];
    o[i] = n[i] * (1.1 + 0.5 * am[i]) + s * 0.55;
  }
  return { rate: fs, ch: norm([o], 0.9) };
});
task('roar', true, () => {
  const fs = 22050, N = fs * 8, xf = fs, r = makeRng(12), p = pink(N + xf, r);
  const lo = p.slice(), md = p.slice(), hi = p.slice(); filt(lo, 'lp', 230, 0.7, fs); filt(md, 'bp', 760, 0.5, fs); filt(hi, 'hp', 2800, 0.7, fs); filt(hi, 'lp', 8500, 0.7, fs);
  const tu = unit(filt(white(N + xf, r), 'lp', 3.5, 0.7, fs)), o = F(N + xf);
  for (let i = 0; i < o.length; i++) o[i] = (lo[i] * 1.0 + md[i] * 0.9 + hi[i] * 0.55) * (1 + 0.28 * tu[i]);
  return { rate: fs, ch: norm([loopify(o, xf)], 0.9) };
});
task('clatter', true, () => {
  // Wheel/rail clatter: groups of four axle strikes (two bogies) per car, irregular like a mixed freight.
  const fs = 16000, N = fs * 4, o = F(N), r = makeRng(13), bp = pool('bp', 1300, 0.9, fs, 8192, r), hp = pool('hp', 3200, 0.7, fs, 4096, r);
  const cars = 24, P = N / cars, off = [0, 0.07, 0.5, 0.57];
  for (let c = 0; c < cars; c++) for (let k = 0; k < 4; k++) {
    const pos = Math.round(c * P + off[k] * P + (r() - 0.5) * P * 0.03), a = (0.55 + 0.45 * r()) * (k === 0 ? 1.15 : 1);
    burst(o, bp, (r() * 8000) | 0, pos, 0.045 * fs, a * 0.9, 0.008, fs, true);
    burst(o, hp, (r() * 3000) | 0, pos, 0.01 * fs, a * 0.35, 0.002, fs, true);
    ring(o, pos, 92, 0.03, a * 0.9, fs, true); ring(o, pos, 2100, 0.006, a * 0.25, fs, true);
  }
  filt(o, 'hp', 40, 0.7, fs, true); return { rate: fs, ch: norm([o], 0.9) };
});
task('crackle', true, () => {
  // Debris grinding and crackling inside the vortex: scraping low band plus sparse ringing snaps.
  const fs = 22050, N = fs * 5, xf = fs >> 1, r = makeRng(14), o = F(N);
  const gr = filt(white(N + xf, r), 'bp', 260, 0.6, fs), env = unit(filt(white(N + xf, r), 'lp', 9, 0.7, fs));
  for (let i = 0; i < gr.length; i++) { const e = Math.max(0, env[i] + 0.4); gr[i] *= e * e; }
  const g = loopify(unit(gr), xf); for (let i = 0; i < N; i++) o[i] = g[i] * 0.35;
  const hp = pool('hp', 1800, 0.7, fs, 4096, r);
  for (let k = 0, n = N * 150 / fs; k < n; k++) {
    const pos = (r() * N) | 0, a = Math.pow(r(), 2.4);
    ring(o, pos, 1500 + r() * 5500, 0.0012 + r() * 0.003, a * 1.3, fs, true); if (r() < 0.3) burst(o, hp, (r() * 3000) | 0, pos, 120, a * 0.8, 0.0012, fs, true);
  }
  return { rate: fs, ch: norm([o], 0.9) };
});
task('wind', true, () => {
  const fs = 16000, N = fs * 8, xf = fs, r = makeRng(15), a = pink(N + xf, r); filt(a, 'hp', 45, 0.7, fs); filt(a, 'lp', 6500, 0.7, fs);
  const sw = unit(filt(white(N + xf, r), 'lp', 0.7, 0.7, fs)); for (let i = 0; i < a.length; i++) a[i] *= 1 + 0.25 * sw[i];
  return { rate: fs, ch: norm([loopify(a, xf)], 0.9) };
});
task('white', true, () => { const fs = 22050, r = makeRng(16); return { rate: fs, ch: norm([loopify(white(fs * 3 + fs / 2, r), fs / 2)], 0.9) }; });
// Slow control noise (-1..1) that modulates gains: gust, buffet and flutter speeds.
for (const [name, f, seed] of [['ctlA', 1.1, 21], ['ctlB', 4.5, 22], ['ctlC', 12, 23]]) task(name, true, () => {
  const fs = 8000, N = fs * 8, xf = fs, a = white(N + xf, makeRng(seed)); filt(a, 'lp', f, 0.7, fs); filt(a, 'lp', f * 1.4, 0.7, fs);
  return { rate: fs, ch: norm([loopify(a, xf)], 1) };
});

// ---------------------------------------------------------------- engine: 6 loops, one per rpm point
export const ENGINE_RPM = [750, 1050, 1500, 2100, 2900, 3550];
ENGINE_RPM.forEach((rpm, idx) => task(`engine${idx}`, true, () => {
  // Turbo-diesel V8, cross-plane: equal 90 degree crank spacing but uneven bank sequence A B B A B A A B.
  // Loop length is a whole number of 2-revolution cycles, pulses wrap around, so it is seamless.
  const fs = 24000, r = makeRng(100 + idx), cyc = Math.round(fs * 120 / rpm), k = Math.max(2, Math.ceil(0.5 * rpm / 120)), N = cyc * k;
  const L = F(N), Rr = F(N), fire = rpm / 15, iv = fs / fire, ivs = 1 / fire;
  const knock = pool('bp', 1700, 0.9, fs, 8192, r), tick = pool('hp', 4800, 0.7, fs, 4096, r), bark = pool('lp', 520, 0.7, fs, 8192, r);
  const bank = [0, 1, 1, 0, 1, 0, 0, 1], amp = [1, 0.84, 0.96, 0.8, 1.04, 0.9, 0.86, 1], f1 = 1.4 * fire + 40;
  const kn = 1.15 - 0.55 * (rpm - 700) / 2850, tau = ivs * 0.75;
  for (let c = 0; c < k; c++) for (let j = 0; j < 8; j++) {
    const pos = Math.round((c * 8 + j) * cyc / 8 + (r() - 0.5) * 0.0006 * fs), a = amp[j] * (0.92 + 0.16 * r()), b = bank[j], wl = b ? 0.6 : 1, wr = b ? 1 : 0.6;
    for (const [o, w] of [[L, wl], [Rr, wr]]) {
      ring(o, pos, f1 * (0.97 + 0.06 * r()), tau, a * w, fs, true); ring(o, pos, f1 * 2.05, tau * 0.6, a * w * 0.45, fs, true);
      burst(o, bark, (r() * 6000) | 0, pos, Math.round(iv * 0.9), a * w * 0.55, tau * 0.5, fs, true);
      burst(o, knock, (r() * 6000) | 0, pos + 3, Math.round(0.012 * fs), a * kn * 1.25 * (0.5 + 0.5 * w), 0.0022, fs, true, 6);
      burst(o, tick, (r() * 2000) | 0, pos + 5, Math.round(0.004 * fs), a * kn * 0.3, 0.0008, fs, true, 3);
    }
  }
  for (const o of [L, Rr]) { filt(o, 'lp', 3200, 0.7, fs, true); filt(o, 'hp', 28, 0.7, fs, true); }
  return { rate: fs, ch: rmsNorm([L, Rr], 0.17) };
}));

// ---------------------------------------------------------------- tyres and ground
task('gravel', true, () => {
  const fs = 22050, N = fs * 3, o = F(N), r = makeRng(31), p1 = pool('bp', 2600, 0.9, fs, 8192, r), p2 = pool('bp', 5200, 0.9, fs, 8192, r), p3 = pool('bp', 700, 0.8, fs, 8192, r);
  for (let k = 0, n = N * 1000 / fs; k < n; k++) { const a = -Math.log(1 - r() * 0.999) * 0.35, pos = (r() * N) | 0; burst(o, r() < 0.5 ? p1 : p2, (r() * 8000) | 0, pos, 55, a, 0.0007, fs, true); }
  for (let k = 0, n = N * 38 / fs; k < n; k++) burst(o, p3, (r() * 8000) | 0, (r() * N) | 0, 260, 0.5 + r() * 0.9, 0.003, fs, true);
  return { rate: fs, ch: norm([o], 0.9) };
});
task('mud', true, () => {
  const fs = 16000, N = fs * 3, o = F(N), r = makeRng(32), p = pool('lp', 650, 0.7, fs, 8192, r), p2 = pool('lp', 2400, 0.7, fs, 8192, r);
  for (let k = 0, n = N * 24 / fs; k < n; k++) { const pos = (r() * N) | 0, a = 0.5 + r(); burst(o, p, (r() * 8000) | 0, pos, Math.round(0.07 * fs), a, 0.014, fs, true, 40); ring(o, pos, 190 + r() * 80, 0.03, a * 0.25, fs, true); }
  for (let k = 0, n = N * 380 / fs; k < n; k++) burst(o, p2, (r() * 8000) | 0, (r() * N) | 0, 90, 0.2 * r(), 0.0025, fs, true);
  return { rate: fs, ch: norm([o], 0.9) };
});
task('swish', true, () => {
  const fs = 16000, N = fs * 4, xf = fs >> 1, r = makeRng(33), a = pink(N + xf, r); filt(a, 'bp', 1150, 0.5, fs); const m = unit(filt(white(N + xf, r), 'lp', 1.6, 0.7, fs));
  for (let i = 0; i < a.length; i++) a[i] *= Math.max(0.15, 0.7 + 0.5 * m[i]);
  return { rate: fs, ch: norm([loopify(a, xf)], 0.9) };
});
task('rattle', true, () => {
  // Loose things in a pickup cab: irregular ticks ringing at body-panel and trim frequencies.
  const fs = 16000, N = fs * 3, o = F(N), r = makeRng(34), hp = pool('hp', 1500, 0.7, fs, 4096, r);
  for (let k = 0, n = 70; k < n; k++) { const pos = (r() * N) | 0, a = Math.pow(r(), 1.7); ring(o, pos, 180 + r() * 1100, 0.006 + r() * 0.02, a, fs, true); burst(o, hp, (r() * 3000) | 0, pos, 60, a * 0.4, 0.001, fs, true); }
  return { rate: fs, ch: norm([o], 0.9) };
});

// ---------------------------------------------------------------- precipitation
const HAIL_F = [640, 860, 1150, 1500, 2050, 2800];
const hailHit = (i, fs = 22050) => {
  const r = makeRng(40 + i), o = F(Math.round(fs * 0.32)), f = HAIL_F[i % 6] * (0.95 + 0.1 * r()), hp = pool('hp', 2400, 0.7, fs, 2048, r);
  ring(o, 0, f, 0.055, 1, fs); ring(o, 0, f * 2.76, 0.03, 0.55, fs); ring(o, 0, f * 5.4, 0.014, 0.3, fs); ring(o, 0, 95 + 20 * i, 0.03, 0.45, fs);
  burst(o, hp, 0, 0, 90, 0.9, 0.0007, fs); return o;
};
task('hailMetal', false, () => [0, 1, 2, 3, 4, 5].map((i) => ({ rate: 22050, ch: norm([hailHit(i)], 0.9) })));
task('hailGlass', false, () => [0, 1, 2].map((i) => {
  const fs = 22050, r = makeRng(50 + i), o = F(fs * 0.12 | 0), hp = pool('hp', 3500, 0.7, fs, 2048, r);
  ring(o, 0, 4600 + 1500 * i, 0.004, 1, fs); ring(o, 0, 7300 + 900 * i, 0.003, 0.7, fs); ring(o, 0, 2900, 0.01, 0.3, fs); burst(o, hp, 0, 0, 40, 0.8, 0.0006, fs);
  return { rate: fs, ch: norm([o], 0.9) };
}));
task('hailBed', true, () => {
  const fs = 22050, N = fs * 6, r = makeRng(55), tpl = [0, 1, 2, 3, 4, 5].map((i) => hailHit(i).subarray(0, 3200)), L = F(N), R = F(N);
  for (const o of [L, R]) for (let k = 0, n = 75 * 6; k < n; k++) stamp(o, tpl[(r() * 6) | 0], (r() * N) | 0, Math.pow(r(), 1.6) * 0.8);
  return { rate: fs, ch: norm([L, R], 0.9) };
});
task('rainRoof', true, () => {
  // Drops on a steel roof and glass: panel boom, tick, and a fine sizzle between.
  const fs = 22050, N = fs * 4, o = F(N), r = makeRng(56), hp = pool('hp', 2600, 0.7, fs, 4096, r), bp = pool('bp', 5200, 0.7, fs, 4096, r);
  const boom = F(1500); ring(boom, 0, 230, 0.03, 1, fs); ring(boom, 0, 520, 0.012, 0.5, fs); burst(boom, hp, 0, 0, 60, 0.7, 0.0007, fs);
  const tick = F(400); ring(tick, 0, 3100, 0.003, 1, fs); burst(tick, hp, 100, 0, 80, 0.7, 0.0007, fs);
  for (let k = 0, n = 4 * 340; k < n; k++) { const p = (r() * N) | 0, a = Math.pow(r(), 1.8); stamp(o, r() < 0.35 ? boom : tick, p, a * 0.9); }
  for (let k = 0, n = 4 * 900; k < n; k++) burst(o, bp, (r() * 3000) | 0, (r() * N) | 0, 50, 0.1 * r(), 0.0006, fs, true);
  return { rate: fs, ch: norm([o], 0.9) };
});
task('rainField', true, () => {
  const fs = 22050, N = fs * 4, r = makeRng(57), mk = () => {
    const o = F(N), p1 = pool('bp', 4800, 0.7, fs, 4096, r), p2 = pool('bp', 2200, 0.7, fs, 4096, r), p3 = pool('lp', 600, 0.7, fs, 4096, r);
    for (let k = 0, n = 4 * 800; k < n; k++) burst(o, r() < 0.7 ? p1 : p2, (r() * 3000) | 0, (r() * N) | 0, 70, 0.15 + r() * 0.5, 0.0009, fs, true);
    for (let k = 0, n = 4 * 60; k < n; k++) burst(o, p3, (r() * 3000) | 0, (r() * N) | 0, 300, 0.2 + r() * 0.5, 0.004, fs, true);
    return o;
  };
  return { rate: fs, ch: norm([mk(), mk()], 0.9) };
});

// ---------------------------------------------------------------- one-shots: truck
task('pingStone', false, () => [0, 1, 2, 3].map((i) => {
  const fs = 22050, r = makeRng(60 + i), o = F(fs * 0.22 | 0), hp = pool('hp', 3000, 0.7, fs, 1024, r);
  ring(o, 0, 1400 + 700 * i, 0.012, 1, fs); ring(o, 0, 3300 + 400 * i, 0.007, 0.6, fs); burst(o, hp, 0, 0, 40, 0.8, 0.0005, fs);
  return { rate: fs, ch: norm([o], 0.9) };
}));
task('thudSusp', false, () => [0, 1].map((i) => {
  const fs = 11025, r = makeRng(64 + i), o = F(fs * 0.35 | 0), lp = pool('lp', 320, 0.7, fs, 4096, r);
  ring(o, 0, 62 + 14 * i, 0.07, 1, fs); ring(o, 0, 130, 0.04, 0.5, fs); burst(o, lp, 0, 0, 1200, 0.8, 0.03, fs);
  return { rate: fs, ch: norm([o], 0.9) };
}));
task('clunk', false, () => {
  const fs = 22050, r = makeRng(66), o = F(fs * 0.3 | 0), lp = pool('lp', 900, 0.7, fs, 2048, r);
  ring(o, 0, 80, 0.05, 1, fs); ring(o, 0, 310, 0.02, 0.6, fs); burst(o, lp, 0, 0, 800, 0.9, 0.01, fs); ring(o, 150, 1700, 0.006, 0.3, fs);
  return { rate: fs, ch: norm([o], 0.9) };
});
task('flutter', false, () => {
  // Compressor surge on throttle lift: pulsed air whoosh with a falling whistle.
  const fs = 16000, N = fs * 0.8 | 0, o = F(N), r = makeRng(67), p = pool('bp', 2600, 1.4, fs, 8192, r); let ph = 0;
  for (let i = 0; i < N; i++) {
    const t = i / fs, g = Math.pow(Math.max(0, Math.sin(PI2 * (15 - 6 * t) * t)), 1.5), e = ex(t, 0.28) * Math.min(1, t * 60);
    ph += PI2 * (4800 - 3400 * t) / fs; o[i] = (p[i % p.length] * 0.7 + Math.sin(ph) * 0.5) * g * e;
  }
  return { rate: fs, ch: norm([o], 0.9) };
});
task('brake', true, () => { const fs = 22050, r = makeRng(68), o = F(fs * 1.5 | 0); const p = pool('bp', 2300, 1.0, fs, 8192, r); for (let i = 0; i < o.length; i++) o[i] = p[i % p.length]; return { rate: fs, ch: norm([loopify(o, 4000)], 0.9) }; });
task('wiperSqueak', false, () => [0, 1].map((i) => {
  const fs = 16000, N = fs * 0.7 | 0, o = F(N), r = makeRng(70 + i), nz = white(N, r); let ph = 0, ph2 = 0;
  for (let n = 0; n < N; n++) {
    const t = n / N, f = (i ? 1500 - 500 * t : 950 + 650 * t) * (1 + 0.04 * Math.sin(n * 0.004));
    ph += PI2 * f / fs; ph2 += (58 + 22 * Math.sin(n * 0.0023 + i)) / fs; const saw = ph2 - Math.floor(ph2), g = Math.pow(saw, 1.8) * 1.6, e = Math.min(1, t * 14) * Math.min(1, (1 - t) * 8);
    const tone = Math.sin(ph) + 0.45 * Math.sin(ph * 2 + 1) + 0.25 * Math.sin(ph * 3.01); o[n] = (tone + nz[n] * 0.5) * g * e;
  }
  filt(o, 'bp', i ? 1700 : 1500, 2.2, fs); return { rate: fs, ch: norm([o], 0.9) };
}));
task('wiperThump', false, () => [0, 1].map((i) => {
  const fs = 22050, r = makeRng(72 + i), o = F(fs * 0.28 | 0), lp = pool('lp', 500, 0.7, fs, 2048, r), hp = pool('hp', 1600, 0.7, fs, 1024, r);
  ring(o, 0, 105 + 18 * i, 0.03, 1, fs); burst(o, lp, 0, 0, 1500, 0.7, 0.02, fs); ring(o, 0, 640, 0.012, 0.35, fs); burst(o, hp, 0, 0, 60, 0.4, 0.001, fs);
  return { rate: fs, ch: norm([o], 0.9) };
}));
task('earPop', false, () => [0, 1].map((i) => {
  const fs = 11025, r = makeRng(74 + i), o = F(fs * 0.5 | 0), lp = pool('lp', 260, 0.7, fs, 4096, r), hp = pool('hp', 1200, 0.7, fs, 1024, r);
  burst(o, lp, 0, 0, 3500, 1, 0.045, fs, false, 30); ring(o, 0, 62 + 8 * i, 0.09, 0.9, fs); burst(o, hp, 0, 120, 40, 0.15, 0.0012, fs);
  return { rate: fs, ch: norm([o], 0.9) };
}));

// ---------------------------------------------------------------- one-shots: destruction
task('metalHit', false, () => [0, 1, 2, 3].map((i) => {
  const fs = 22050, r = makeRng(80 + i), o = F(fs * 1.0 | 0), hp = pool('hp', 900, 0.7, fs, 4096, r), lp = pool('lp', 420, 0.7, fs, 4096, r);
  for (let m = 0; m < 7; m++) ring(o, 0, 170 + r() * 2800 + m * 250, 0.07 + r() * 0.3, 0.9 / (1 + m * 0.35), fs);
  burst(o, hp, 0, 0, 4000, 1.1, 0.012, fs); ring(o, 0, 88 + 12 * i, 0.05, 1.1, fs); burst(o, lp, 0, 0, 3000, 0.7, 0.03, fs);
  return { rate: fs, ch: norm([o], 0.9) };
}));
task('metalHeavy', false, () => [0, 1].map((i) => {
  const fs = 22050, r = makeRng(85 + i), o = F(fs * 1.8 | 0), lp = pool('lp', 380, 0.7, fs, 4096, r), hp = pool('hp', 700, 0.7, fs, 4096, r);
  for (let m = 0; m < 8; m++) ring(o, 0, 55 + r() * 700 + m * 90, 0.15 + r() * 0.8, 1 / (1 + m * 0.3), fs);
  burst(o, lp, 0, 0, 9000, 1.3, 0.12, fs, false, 20); burst(o, hp, 0, 0, 5000, 0.9, 0.025, fs); ring(o, 0, 46, 0.18, 1.4, fs);
  return { rate: fs, ch: norm([o], 0.9) };
}));
task('groan', false, () => [0, 1].map((i) => {
  // Timber under load: stick-slip pulse train with a wandering fundamental, run through vowel-ish resonances.
  const fs = 11025, N = fs * 3 | 0, o = F(N), r = makeRng(90 + i), w = unit(filt(white(N, r), 'lp', 2.2, 0.7, fs)); let ph = 0;
  for (let n = 0; n < N; n++) {
    const t = n / N, f = 38 + 22 * (0.5 + 0.5 * w[n]) + 30 * Math.sin(t * 5 + i); ph += f / fs; const sp = ph - Math.floor(ph), e = Math.sin(Math.PI * t) ** 0.7;
    o[n] = (sp < 0.15 ? 1 - sp / 0.15 * 2 : (sp - 0.15) * 0.4) * e;
  }
  const a = o.slice(), b = o.slice(); filt(a, 'bp', 310 + 80 * i, 5, fs); filt(b, 'bp', 760 + 150 * i, 6, fs);
  for (let n = 0; n < N; n++) o[n] = a[n] * 1.4 + b[n] * 0.9 + o[n] * 0.2; return { rate: fs, ch: norm([o], 0.9) };
}));
task('tear', false, () => [0, 1].map((i) => {
  const fs = 22050, N = fs * 1.3 | 0, o = F(N), r = makeRng(94 + i), nz = pink(N, r); let ph = 0;
  for (let n = 0; n < N; n++) {
    const t = n / N; ph += (75 + 90 * t + 20 * r()) / fs; const rip = Math.pow(Math.max(0, Math.sin(PI2 * ph)), 1.5), e = Math.min(1, t * 10) * (1 - t * 0.7); o[n] = nz[n] * (0.3 + rip) * e;
  }
  filt(o, 'bp', 2600 + 700 * i, 0.7, fs); filt(o, 'hp', 600, 0.7, fs); return { rate: fs, ch: norm([o], 0.9) };
}));
task('splinter', false, () => [0, 1].map((i) => {
  const fs = 22050, N = fs * 0.9 | 0, o = F(N), r = makeRng(98 + i), hp = pool('hp', 1000, 0.7, fs, 4096, r);
  burst(o, hp, 0, 0, 1800, 1.2, 0.004, fs); ring(o, 0, 900, 0.02, 0.8, fs);
  for (let k = 0; k < 46; k++) { const t = Math.pow(r(), 1.6), pos = (t * N * 0.9) | 0, a = (1 - t) * (0.2 + r() * 0.6); ring(o, pos, 600 + r() * 3600, 0.003 + r() * 0.01, a, fs); }
  return { rate: fs, ch: norm([o], 0.9) };
}));
task('metalGroan', false, () => {
  const fs = 11025, N = fs * 4 | 0, o = F(N), r = makeRng(102), w = unit(filt(white(N, r), 'lp', 1.6, 0.7, fs)); let ph = 0;
  for (let n = 0; n < N; n++) { const t = n / N; ph += (28 + 24 * (0.5 + 0.5 * w[n]) + 40 * t) / fs; const sp = ph - Math.floor(ph); o[n] = (sp < 0.2 ? 1 - sp * 10 : (sp - 0.2) * 0.5) * Math.sin(Math.PI * t) ** 0.6; }
  const a = o.slice(), b = o.slice(), c = o.slice(); filt(a, 'bp', 420, 7, fs); filt(b, 'bp', 910, 9, fs); filt(c, 'bp', 1650, 10, fs);
  for (let n = 0; n < N; n++) o[n] = a[n] * 1.3 + b[n] * 1.0 + c[n] * 0.7; return { rate: fs, ch: norm([o], 0.9) };
});
task('sheetFlap', false, () => {
  const fs = 16000, N = fs * 2, o = F(N), r = makeRng(104), p = pool('bp', 1500, 1.2, fs, 8192, r);
  const tpl = F(1400); ring(tpl, 0, 1150, 0.05, 1, fs); ring(tpl, 0, 1780, 0.04, 0.8, fs); ring(tpl, 0, 2700, 0.025, 0.5, fs); burst(tpl, p, 0, 0, 500, 0.9, 0.006, fs);
  for (let t = 0; t < N - 1400; t += Math.round(fs * (0.035 + 0.03 * r()))) stamp(o, tpl, t, 0.5 + 0.5 * r(), false);
  const nz = F(N); burst(nz, p, 0, 0, N, 0.3, 4, fs); for (let i = 0; i < N; i++) o[i] += nz[i] * Math.abs(Math.sin(PI2 * 17 * i / fs + 3 * Math.sin(i * 0.0009)));
  return { rate: fs, ch: norm([o], 0.9) };
});
task('glassShatter', false, () => {
  const fs = 22050, N = fs * 2.4 | 0, o = F(N), r = makeRng(106), hp = pool('hp', 2500, 0.7, fs, 8192, r);
  burst(o, hp, 0, 0, 3000, 1.2, 0.012, fs); ring(o, 0, 220, 0.04, 0.9, fs);
  const shard = [0, 1, 2, 3, 4, 5].map((k) => { const t = F(700); ring(t, 0, 3000 + r() * 6500, 0.004 + r() * 0.012, 1, fs); return t; });
  for (let k = 0; k < 420; k++) { const t = -Math.log(1 - r() * 0.985) * 0.45, pos = (t * fs) | 0; if (pos < N - 700) stamp(o, shard[(r() * 6) | 0], pos, Math.exp(-t / 0.7) * (0.2 + 0.6 * r()), false); }
  return { rate: fs, ch: norm([o], 0.9) };
});
task('glassCrack', false, () => [0, 1].map((i) => {
  const fs = 22050, N = fs * 0.7 | 0, o = F(N), r = makeRng(108 + i), hp = pool('hp', 3000, 0.7, fs, 4096, r);
  burst(o, hp, 0, 0, 500, 1, 0.0025, fs); ring(o, 0, 2400, 0.012, 0.9, fs); ring(o, 0, 5200, 0.008, 0.6, fs);
  for (let k = 0; k < 9; k++) { const pos = (0.02 + r() * 0.4) * fs | 0; ring(o, pos, 2500 + r() * 4500, 0.004 + r() * 0.01, 0.15 + 0.4 * r(), fs); }
  return { rate: fs, ch: norm([o], 0.9) };
}));

// ---------------------------------------------------------------- electrical, probe, radio, UI
task('arcBuzz', false, () => {
  // 120 Hz (rectified mains) buzz: 60 whole periods at 24 kHz so it loops without a seam, plus crackle.
  const fs = 24000, N = 12000, o = F(N), r = makeRng(110);
  for (let k = 1; k <= 58; k++) { const a = 1 / Math.pow(k, 0.3), p = r() * PI2; for (let i = 0; i < N; i++) o[i] += Math.sin(PI2 * 120 * k * i / fs + p) * a; }
  const c = F(N + 3000), hp = pool('hp', 2000, 0.7, fs, 4096, r); for (let k = 0; k < 90; k++) burst(c, hp, (r() * 3000) | 0, (r() * (N + 3000)) | 0, 90, r() * 0.9, 0.0007, fs);
  const cl = loopify(c, 3000); for (let i = 0; i < N; i++) o[i] = o[i] * 0.5 + cl[i] * 0.8; return { rate: fs, ch: norm([o], 0.9) };
});
task('arcSnap', false, () => {
  const fs = 24000, N = fs * 0.8 | 0, o = F(N), r = makeRng(111), hp = pool('hp', 1800, 0.7, fs, 8192, r);
  burst(o, hp, 0, 0, 4000, 1.4, 0.006, fs); ring(o, 0, 3600, 0.01, 0.9, fs); ring(o, 0, 150, 0.05, 1.1, fs); ring(o, 0, 960, 0.02, 0.5, fs);
  for (let k = 0; k < 28; k++) { const t = Math.pow(r(), 1.7); burst(o, hp, (r() * 6000) | 0, (t * N * 0.8) | 0, 120, (1 - t) * r() * 0.8, 0.0009, fs); }
  return { rate: fs, ch: norm([o], 0.9) };
});
task('probeThud', false, () => {
  const fs = 22050, N = fs * 1.9 | 0, o = F(N), r = makeRng(112), lp = pool('lp', 300, 0.7, fs, 4096, r), hp = pool('hp', 1500, 0.7, fs, 2048, r);
  ring(o, 0, 58, 0.14, 1.5, fs); burst(o, lp, 0, 0, 5000, 1.2, 0.04, fs, false, 20);
  [[205, 0.9, 1], [470, 0.75, 0.7], [813, 0.5, 0.55], [1390, 0.4, 0.35], [2230, 0.25, 0.2]].forEach(([f, t, a]) => ring(o, 0, f, t, a, fs));
  burst(o, hp, 0, 0, 300, 0.8, 0.0015, fs); return { rate: fs, ch: norm([o], 0.9) };
});
task('chirps', false, () => {
  // Telemetry: quick digital warbles, as heard from a data modem.
  const fs = 22050, N = fs * 0.9 | 0, o = F(N); let ph = 0; const seq = [[2200, 2600], [2900, 2300], [2300, 3300], [3400, 2400], [2600, 3000]];
  seq.forEach(([a, b], k) => { const s0 = Math.round((0.02 + k * 0.1) * fs), len = Math.round(0.07 * fs); for (let i = 0; i < len; i++) { const t = i / len, f = a + (b - a) * t + 90 * Math.sin(i * 0.9); ph += PI2 * f / fs; o[s0 + i] += Math.sign(Math.sin(ph)) * 0.35 * Math.sin(Math.PI * t) ** 0.5 + Math.sin(ph) * 0.4 * Math.sin(Math.PI * t); } });
  filt(o, 'bp', 2800, 0.9, fs); return { rate: fs, ch: norm([o], 0.9) };
});
task('confirm', false, () => {
  const fs = 22050, o = F(fs * 0.7 | 0); ring(o, 0, 880, 0.12, 1, fs); ring(o, 4000, 1320, 0.2, 0.9, fs); ring(o, 4000, 2640, 0.05, 0.2, fs); return { rate: fs, ch: norm([o], 0.8) };
});
task('tick', false, () => { const fs = 22050, o = F(fs * 0.06 | 0); ring(o, 0, 1100, 0.006, 1, fs); ring(o, 0, 330, 0.012, 0.6, fs); return { rate: fs, ch: norm([o], 0.8) }; });
task('cbVoice', false, () => [0, 1].map((v) => {
  // Unintelligible radio chatter: buzzy glottal pulses through moving vowel formants, warbled, band-limited and clipped.
  const fs = 16000, N = fs * 3 | 0, o = F(N), r = makeRng(120 + v), V = [[730, 1090, 2440], [270, 2290, 3010], [570, 840, 2410], [440, 1020, 2240], [530, 1840, 2480], [660, 1700, 2400]];
  const src = F(N); let ph = 0, t = 0.12, f0 = 105 + 40 * r();
  const env = F(N), syl = []; while (t < 2.55) { const len = 0.11 + 0.14 * r(); syl.push([t, len, V[(r() * V.length) | 0], f0 * (0.85 + 0.35 * r())]); t += len + (r() < 0.2 ? 0.2 + 0.2 * r() : 0.025); }
  for (const [s, l, , f] of syl) for (let i = (s * fs) | 0, e = Math.min(N, ((s + l) * fs) | 0); i < e; i++) { const u = (i / fs - s) / l; env[i] = Math.max(0, Math.sin(Math.PI * u)) ** 0.6; }
  const fm = F(N), w1 = F(N), w2 = F(N); let si = 0;
  for (let i = 0; i < N; i++) {
    while (si < syl.length - 1 && i / fs > syl[si][0] + syl[si][1]) si++;
    const s = syl[si]; f0 = s[3] * (1 + 0.05 * Math.sin(PI2 * 6.5 * i / fs)); ph += f0 / fs; const sp = ph - Math.floor(ph); src[i] = (1 - sp * 2 + (sp < 0.1 ? 1 : 0)) * env[i];
    fm[i] = s[2][0]; w1[i] = s[2][1]; w2[i] = s[2][2];
  }
  // time-varying formant filters, coefficients refreshed every 48 samples
  const run = (arr, fa, Q, g) => { let x1 = 0, x2 = 0, y1 = 0, y2 = 0, c = coef('bp', 500, Q, fs); for (let i = 0; i < N; i++) { if ((i & 47) === 0) c = coef('bp', fa[i], Q, fs); const x = arr[i], y = c[0] * x + c[1] * x1 + c[2] * x2 - c[3] * y1 - c[4] * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; o[i] += y * g; } };
  run(src, fm, 6, 1); run(src, w1, 8, 0.7); run(src, w2, 9, 0.35);
  const nz = white(N, r); for (let i = 0; i < N; i++) o[i] += nz[i] * 0.04 * (env[i] + 0.3);
  filt(o, 'hp', 330, 0.7, fs); filt(o, 'lp', 2800, 0.7, fs); sh(o, 3.2); filt(o, 'lp', 3000, 0.7, fs);
  const hp = pool('hp', 1500, 0.7, fs, 2048, r), sq = F(N); burst(sq, hp, 0, 0, 1100, 0.9, 0.03, fs); burst(sq, hp, 0, Math.round(2.62 * fs), 2500, 1.1, 0.05, fs);
  norm([o], 0.7); for (let i = 0; i < N; i++) o[i] += sq[i] * 0.5; return { rate: fs, ch: norm([o], 0.85) };
}));
task('pressureThump', false, () => {
  const fs = 8000, N = fs * 1.2 | 0, o = F(N), r = makeRng(130), lp = pool('lp', 70, 0.7, fs, 4096, r);
  ring(o, 0, 34, 0.25, 1.4, fs); ring(o, 0, 52, 0.18, 0.8, fs); burst(o, lp, 0, 0, 5000, 0.9, 0.15, fs, false, 80); return { rate: fs, ch: norm([o], 0.95) };
});

// ---------------------------------------------------------------- thunder (stereo, three distance classes x two variants)
function lobes(fsC, dur, n, r, o) {
  const env = F(Math.ceil(dur * fsC) + 2);
  for (let k = 0; k < n; k++) {
    const t = o.t0 + (o.t1 - o.t0) * Math.pow(r(), o.skew || 1.3), a = Math.exp(-t / o.decay) * (0.3 + 0.7 * r()), w = o.w0 + (o.w1 - o.w0) * r(), i0 = Math.floor(t * fsC), len = Math.ceil(w * fsC);
    for (let i = 0; i < len && i0 + i < env.length; i++) { const u = i / len, g = u < 0.22 ? u / 0.22 : Math.pow((1 - u) / 0.78, 1.5); env[i0 + i] = Math.max(env[i0 + i], a * g); }
  }
  return env;
}
const THUNDER = {
  near: { fs: 22050, dur: 6.5, lp: 210, hp: 650, hpA: 0.7, hpT: 1.1, lobes: [26, { t0: 0.15, t1: 4.6, decay: 1.9, w0: 0.12, w1: 0.55 }] },
  mid: { fs: 16000, dur: 9, lp: 140, hp: 420, hpA: 0.45, hpT: 0.8, lobes: [22, { t0: 0.3, t1: 7, decay: 3.2, w0: 0.25, w1: 1.0 }] },
  far: { fs: 8000, dur: 14, lp: 85, hp: 180, hpA: 0.25, hpT: 0.5, lobes: [16, { t0: 0, t1: 11, decay: 5, w0: 0.6, w1: 2.0, skew: 1.1 }] },
};
function thunderCh(kind, v, c) {
  const P = THUNDER[kind], fs = P.fs, N = Math.round(fs * P.dur), seed = (kind.length * 31 + v * 977) | 0;
  {
    const r = makeRng(seed + c * 131 + 5), o = F(N), lo = unit(filt(filt(white(N, r), 'lp', P.lp, 0.7, fs), 'lp', P.lp, 0.7, fs)), hi = unit(filt(white(N, r), 'bp', P.hp, 0.5, fs));
    const envC = 100, env = lobes(envC, P.dur, P.lobes[0], r, P.lobes[1]), ratio = fs / envC;
    const tailTau = kind === 'far' ? 6 : 2.4, tailAtt = kind === 'far' ? 0.8 : 0.1, kt = Math.exp(-1 / (tailTau * fs)), kh = Math.exp(-1 / (P.hpT * fs)); let te = 0.3, he = P.hpA;
    for (let i = 0; i < N; i++) {
      const x = i / ratio, i0 = x | 0, e = env[i0] + (env[i0 + 1] - env[i0]) * (x - i0), t = i / fs;
      o[i] = (e + te * Math.min(1, t / tailAtt)) * (lo[i] + hi[i] * he); te *= kt; he *= kh;
    }
    if (kind !== 'far') {
      const boomAt = kind === 'near' ? 0.02 : 0.15, bp = Math.round(boomAt * fs), bl = unit(filt(white(N, r), 'lp', kind === 'near' ? 95 : 80, 0.7, fs));
      burst(o, bl, 0, bp, Math.round(1.6 * fs), kind === 'near' ? 5 : 3, kind === 'near' ? 0.45 : 0.6, fs, false, Math.round(0.03 * fs)); ring(o, bp, kind === 'near' ? 52 : 44, 0.5, kind === 'near' ? 2.8 : 1.6, fs);
      // tearing crack: clustered sub-bursts, bright when near, dull when distant
      const cp = pool('bp', kind === 'near' ? 2600 : 900, 0.55, fs, 8192, r), sub = kind === 'near' ? 11 : 6;
      for (let k = 0; k < sub; k++) { const tt = (kind === 'near' ? 0.14 : 0.45) * Math.pow(r(), 1.2), a = (kind === 'near' ? 5.5 : 1.8) * (1 - 0.7 * tt / 0.45) * (0.5 + 0.5 * r()); burst(o, cp, (r() * 6000) | 0, Math.round(tt * fs), Math.round(0.09 * fs), a, (kind === 'near' ? 0.006 : 0.03) * (0.6 + r()), fs); }
      if (kind === 'near') { ring(o, 0, 1900, 0.014, 1.4, fs); const tc = pool('hp', 1200, 0.7, fs, 4096, r), tn = F(N); burst(tn, tc, 0, 0, Math.round(0.16 * fs), 3, 0.05, fs); for (let i = 0, M = Math.round(0.16 * fs); i < M; i++) o[i] += tn[i] * (0.5 + 0.5 * Math.sin(i * 0.19 + r())); }
      const rp = pool('bp', kind === 'near' ? 700 : 420, 0.6, fs, 8192, r); for (let k = 0; k < 14; k++) { const t = P.lobes[1].t0 + (P.lobes[1].t1 - P.lobes[1].t0) * Math.pow(r(), 1.4); burst(o, rp, (r() * 6000) | 0, Math.round(t * fs), Math.round(0.12 * fs), (kind === 'near' ? 1.3 : 0.9) * Math.exp(-t / P.lobes[1].decay), 0.03, fs); }
    }
    return o;
  }
}
const TMP = {};
for (const kind of ['near', 'mid', 'far']) for (const v of [0, 1]) {
  for (const c of [0, 1]) task(`_thunder_${kind}_${v}_${c}`, false, () => { TMP[`${kind}${v}${c}`] = thunderCh(kind, v, c); return null; });
  task(`thunder_${kind}_${v}`, false, () => { const k = `${kind}${v}`, ch = [TMP[k + 0], TMP[k + 1]]; delete TMP[k + 0]; delete TMP[k + 1]; return { rate: THUNDER[kind].fs, ch: norm(ch, 0.95) }; });
}
task('irThunder', true, () => {
  // Prairie reverb tail: highs die fast, lows linger; a few distant reflections (treelines, a grain elevator).
  const fs = 16000, N = Math.round(fs * 2.6), chs = [];
  for (let c = 0; c < 2; c++) {
    const r = makeRng(140 + c), o = F(N), bands = [[200, 1.3], [900, 0.8], [3200, 0.35]];
    for (const [f, tau] of bands) { const nz = filt(white(N, r), 'bp', f, 0.5, fs); for (let i = 0; i < N; i++) o[i] += nz[i] * ex(i / fs, tau) * (f < 500 ? 1 : 0.7); }
    for (let k = 0; k < 7; k++) { const t = 0.06 + r() * 0.5; o[Math.round(t * fs)] += (r() < 0.5 ? -1 : 1) * 0.5 * ex(t, 0.4) * 6; }
    chs.push(o);
  }
  return { rate: fs, ch: norm(chs, 0.9) };
});

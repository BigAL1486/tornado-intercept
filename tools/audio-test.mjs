// Verify the soundscape without ears: run the live graph in headless Chrome, tap the master output, and report
// RMS / peak / spectral centroid / band energies per scenario, assert the mix rules, and render spectrograms.
//   node tools/audio-test.mjs [--url http://localhost:5183/] [--leak 60] [--only a,b] [--out shots/audio] [--synth]
// --synth only times the offline synthesis in Node (no browser). Needs the dev server (npm run dev) otherwise.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const a = process.argv.slice(2), o = { url: 'http://localhost:5183/', leak: 60, out: 'shots/audio', only: '' };
for (let i = 0; i < a.length; i++) { const k = a[i].replace(/^--/, ''); if (k === 'synth') o.synth = true; else o[k] = a[++i]; }

if (o.synth) {
  const { TASKS } = await import('../src/audio/synth.js'); let tot = 0, mx = 0, bad = 0;
  for (const t of TASKS) { const s = performance.now(), r = t.fn(); const ms = performance.now() - s; tot += ms; mx = Math.max(mx, ms); for (const v of [r].flat().filter(Boolean)) for (const c of v.ch) for (const x of c) if (!Number.isFinite(x)) bad++; }
  console.log(`synth: ${TASKS.length} tasks, ${tot.toFixed(0)} ms total, slowest task ${mx.toFixed(1)} ms, non-finite samples ${bad}`); process.exit(bad ? 1 : 0);
}

fs.mkdirSync(o.out, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 600000,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--window-size=640,360'],
});
const page = await browser.newPage(); await page.setViewport({ width: 640, height: 360 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`${o.url}?manual=1&fixed=1&only=audio`, { waitUntil: 'load', timeout: 120000 });
await page.evaluate(() => window.__TI.ready);

// ------------------------------------------------------------------ in-page harness
await page.evaluate(() => {
  const ctx = window.__ctx, W = window.__AT = { rec: null, peak: 0, S: {}, log: [] };
  const THREE = window.__TI.THREE, tmp = new THREE.Vector3();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  W.sleep = sleep;
  // radix-2 FFT, in place
  const fft = (re, im) => {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
    for (let len = 2; len <= n; len <<= 1) { const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang); for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) { const ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr; re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } } }
  };
  W.stft = (x, N = 4096, hop = 2048) => {
    const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    const frames = []; const re = new Float32Array(N), im = new Float32Array(N);
    for (let s = 0; s + N <= x.length; s += hop) { for (let i = 0; i < N; i++) { re[i] = x[s + i] * win[i]; im[i] = 0; } fft(re, im); const m = new Float32Array(N / 2); for (let k = 0; k < N / 2; k++) m[k] = (re[k] * re[k] + im[k] * im[k]) / (N * N * 0.375); frames.push(m); }
    return frames;
  };
  W.analyse = (x, sr) => {
    let s2 = 0, pk = 0, ms = 0; for (let i = 0; i < x.length; i++) { s2 += x[i] * x[i]; pk = Math.max(pk, Math.abs(x[i])); if (i) ms = Math.max(ms, Math.abs(x[i] - x[i - 1])); }
    const N = 4096, fr = W.stft(x, N, 2048), ps = new Float64Array(N / 2); for (const f of fr) for (let k = 0; k < N / 2; k++) ps[k] += f[k] / Math.max(1, fr.length);
    let sw = 0, tot = 0; const bands = [[20, 100], [100, 500], [500, 2000], [2000, 6000], [6000, 20000]], be = bands.map(() => 0), hz = sr / N;
    for (let k = 2; k < N / 2; k++) { const f = k * hz; sw += f * ps[k]; tot += ps[k]; bands.forEach(([lo, hi], b) => { if (f >= lo && f < hi) be[b] += ps[k]; }); }
    const db = (v) => +(10 * Math.log10(v + 1e-12)).toFixed(1);
    return { step: +(ms / Math.sqrt(s2 / Math.max(1, x.length) + 1e-12)).toFixed(1), rmsDb: db(s2 / Math.max(1, x.length)), peakDb: db(pk * pk), peak: +pk.toFixed(4), centroid: Math.round(sw / (tot + 1e-12)), bandsDb: be.map(db), bandsPct: be.map((v) => Math.round(100 * v / (tot + 1e-12))) };
  };
  // inferno-ish colour ramp
  const ramp = (t) => { t = Math.max(0, Math.min(1, t)); const r = Math.min(255, 255 * Math.pow(t, 0.7) * 1.25), g = 255 * Math.pow(Math.max(0, t - 0.25) / 0.75, 1.6), b = 255 * (0.5 * Math.sin(Math.min(1, t * 2) * Math.PI) * (1 - t) + Math.max(0, t - 0.85) * 4); return [r, g, Math.min(255, b)]; };
  W.spec = (x, sr, fmax = 6000, label = '', N = 2048, hop = 512, range = 6.5) => {
    const fr = W.stft(x, N, hop), bins = Math.min(N / 2, Math.floor(fmax / (sr / N))), w = Math.max(700, Math.min(1400, fr.length)), h = 360, c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'), img = g.createImageData(w, h); let mx = 1e-12; for (const f of fr) for (let k = 1; k < bins; k++) mx = Math.max(mx, f[k]);
    for (let xx = 0; xx < w; xx++) { const f = fr[Math.floor(xx * fr.length / w)]; for (let yy = 0; yy < h; yy++) { const k = Math.floor((1 - yy / h) * bins), v = Math.max(0, 1 + Math.log10(f[k] / mx + 1e-12) / range), [r, gg, b] = ramp(v), p = (yy * w + xx) * 4; img.data[p] = r; img.data[p + 1] = gg; img.data[p + 2] = b; img.data[p + 3] = 255; } }
    g.putImageData(img, 0, 0); g.fillStyle = '#fff'; g.font = '12px monospace'; g.fillText(`${label}  0-${fmax} Hz, ${(x.length / sr).toFixed(1)} s`, 6, 14);
    for (let f = 0; f <= fmax; f += fmax / 6) { const yy = h - f / fmax * h; g.fillRect(0, yy, 6, 1); g.fillText(`${Math.round(f)}`, 8, Math.max(24, yy - 2)); }
    return c.toDataURL('image/png');
  };

  // ---- audio start + tap (ScriptProcessor sees every sample, so peaks are exact)
  W.start = async () => {
    ctx.events.emit('drive'); dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    for (let i = 0; i < 200 && !ctx.audio.isBuilt(); i++) await sleep(100);
    if (!ctx.audio.isBuilt()) throw new Error('audio graph never built: ' + JSON.stringify(ctx.audio.stats()));
    const ac = ctx.audio.ctx(); await ac.resume(); W.ac = ac; W.sr = ac.sampleRate;
    const sp = ac.createScriptProcessor(2048, 2, 2), z = ac.createGain(); z.gain.value = 0;
    ctx.audio.tap().connect(sp); sp.connect(z); z.connect(ac.destination);
    sp.onaudioprocess = (e) => {
      const l = e.inputBuffer.getChannelData(0), r = e.inputBuffer.getChannelData(1);
      for (let i = 0; i < l.length; i++) { const m = Math.max(Math.abs(l[i]), Math.abs(r[i])); if (m > W.peak) W.peak = m; if (!(m <= 10)) W.nan = (W.nan || 0) + 1; }
      if (W.rec) { const m = new Float32Array(l.length); for (let i = 0; i < l.length; i++) m[i] = 0.5 * (l[i] + r[i]); W.rec.push(m); }
    };
    W.sp = sp; return ac.state;
  };
  // ---- scenario state, re-applied every tick so the (physics-less) game objects stay coherent
  const S = W.S, st = ctx.storm, tr = ctx.truck, gm = ctx.game, cam = ctx.camera;
  Object.assign(S, { d: 3000, cockpit: false, theta: 2.4, quiet: 0, rpm: 750, load: 0, speed: 0, surface: 'road', gear: 1, throttle: 0, rain: null, hail: null, pos: null, wetOverride: null, loft: false, slip: 0, braking: 0, ramp: null, timeScale: 1 });
  W.apply = () => {
    if (S.ramp) { const u = Math.min(1, (performance.now() - S.ramp.t0) / 1000 / S.ramp.dur); S[S.ramp.key] = S.ramp.a + (S.ramp.b - S.ramp.a) * u; }
    ctx.time.scale = S.timeScale ?? 1;
    const y0 = ctx.layout.terrainHeight(st.x, st.z);
    const x = S.pos ? S.pos[0] : st.x + Math.cos(S.theta) * S.d, z = S.pos ? S.pos[1] : st.z + Math.sin(S.theta) * S.d, y = ctx.layout.terrainHeight(x, z);
    tr.pos.set(x, y, z); tr.yaw = 0; tr.vel.set(0, 0, -S.speed); tr.speed = S.speed; tr.fwd = S.speed; tr.surface = S.surface; tr.rpm = S.rpm; tr.load = S.load; tr.throttle = S.throttle; tr.gear = S.gear; tr.slip = S.slip; tr.braking = S.braking;
    tr.state = S.loft ? 'loft' : 'drive'; st.gustyWindAt(x, y + 1.4, z, tr.wind); tr.windSpeed = tr.wind.length(); tr.airRel.copy(tr.wind).sub(tr.vel);
    tr.pressure = S.pressure ?? st.pressureAt(x, z); tr.rain = S.rain ?? st.rainAt(x, z); tr.hail = S.hail ?? st.hailAt(x, z);
    gm.state = S.loft ? 'lofted' : 'drive'; gm.quiet = S.quiet; ctx.rig.mode = S.cockpit ? 'cockpit' : 'chase';
    cam.position.set(x, y + 1.7, z + (S.cockpit ? 0 : 7)); cam.up.set(0, 1, 0); cam.lookAt(st.x, y0 + 80, st.z); cam.updateMatrixWorld(true);
    tr.wheels.forEach((w, i) => { w.pos.set(x, y, z); w.comp = S.comp ? S.comp[i] : 0; });
  };
  W.timer = setInterval(() => { W.apply(); ctx.audio.update(0.016, 0.016); }, 16);
  W.record = async (sec) => { W.rec = []; W.peak = 0; await sleep(sec * 1000); const ch = W.rec; W.rec = null; const x = new Float32Array(ch.length * 2048); ch.forEach((c, i) => x.set(c, i * 2048)); return x; };
  W.scenario = async (set, settle, sec, spec) => {
    if (set.ramp) set.ramp.t0 = performance.now(); if (!set.ramp) S.ramp = null;
    Object.assign(S, set); await sleep(settle * 1000); const x = await W.record(sec); const r = W.analyse(x, W.sr); r.peakLin = W.peak;
    if (spec) r.png = W.spec(x, W.sr, spec.fmax, spec.label, spec.N, spec.N ? spec.N / 4 : undefined, spec.range); W.last = x; return r;
  };
});

const pre = await page.evaluate(() => ({ ctxBeforeGesture: window.__ctx.audio.ctx() === null, stats: window.__ctx.audio.stats() }));
console.log('before any gesture: AudioContext', pre.ctxBeforeGesture ? 'not created (good)' : 'CREATED (bad)');
// every event must be harmless before audio has started
await page.evaluate(() => { const e = window.__ctx.events, p = { x: 5, y: 2, z: 5 }; for (const [n, d] of [['wiper', { dir: 1 }], ['hailHit', { pos: p }], ['glassCrack', { x: 0.5, y: 0.5, severity: 1 }], ['debrisPass', { dist: 5, speed: 40, pos: p, size: 2 }], ['debrisHit', {}], ['thunder', { pos: p, dist: 500, kind: 'cg', intensity: 1 }], ['arc', { pos: p, intensity: 1, duration: 0.5 }], ['crash', { x: 1, z: 1, speed: 10, collider: {} }], ['truckSlam', { pos: p, speed: 9 }], ['structureHit', { pos: p, size: 5, kind: 'barn' }], ['probeDeploy', { x: 1, y: 0, z: 1 }], ['probeHit', {}], ['probeDone', {}], ['award', {}], ['message', { kind: 'warn' }], ['lofted', { pos: p }], ['camera', { mode: 'cockpit' }], ['toggleMute'], ['toggleMute'], ['restart']]) e.emit(n, d); window.__ctx.audio.update(0.016, 0.016); });
console.log('events before audio start: fired, errors so far:', errors.length);
const started = await page.evaluate(() => window.__AT.start()).catch((e) => { console.log('page errors:', errors.join('\n')); throw e; });
console.log('audio context:', started);
const res = {}, shots = [];
const run = async (name, set, settle, sec, spec) => {
  if (o.only && !o.only.split(',').some((k) => name.startsWith(k))) return null;
  const r = await page.evaluate((s, st, sc, sp) => window.__AT.scenario(s, st, sc, sp), set, settle, sec, spec);
  if (r.png) { const f = path.join(o.out, `${name}.png`); fs.writeFileSync(f, Buffer.from(r.png.split(',')[1], 'base64')); shots.push(f); delete r.png; }
  res[name] = r; console.log(name.padEnd(22), `rms ${String(r.rmsDb).padStart(6)} dB  peak ${String(r.peakDb).padStart(6)} dBFS  centroid ${String(r.centroid).padStart(5)} Hz  bands%(sub,low,mid,hi,air) ${r.bandsPct.join('/')}`); return r;
};
const ev = (name, data) => page.evaluate((n, d) => window.__ctx.events.emit(n, d), name, data);
const setMix = (m) => page.evaluate((m) => Object.assign(window.__ctx.audio.mix, m), m);
const stormAt = (x) => page.evaluate((x) => { window.__ctx.storm.reset(x); }, x);
const base = { ramp: null, timeScale: 1, pressure: 972, pos: null, speed: 0, rpm: 750, load: 0, throttle: 0, quiet: 0, rain: 0, hail: 0, cockpit: false, loft: false, surface: 'road' };

await stormAt(1500);
if (o.explore) {
  // per-layer loudness by distance (others muted): the table used to balance the mix
  const all = ['roar', 'shriek', 'grind', 'clatter', 'sub', 'wind', 'whistle', 'engine', 'tyre', 'rain', 'hail', 'siren', 'thunder', 'cab'];
  for (const comp of (o.explore === 'all' ? ['roar', 'shriek', 'grind', 'clatter', 'sub', 'wind', 'whistle'] : o.explore.split(','))) {
    await setMix({ vortex: 1, ...Object.fromEntries(all.map((k) => [k, k === comp ? 1 : 0])) }); const row = [];
    for (const d of [2400, 1200, 600, 250, 120]) { const r = await page.evaluate((s) => window.__AT.scenario(s, 1.5, 1.5), { ...base, d }); row.push(`${d}m:${r.rmsDb}`); }
    console.log(comp.padEnd(8), row.join('  '));
  }
  await browser.close(); process.exit(0);
}
console.log(await page.evaluate(() => { const s = window.__ctx.storm; return `storm at x=${s.x} R=${s.R.toFixed(0)} I=${s.I.toFixed(2)} Vmax=${s.Vmax.toFixed(0)}`; }));

// 1. vortex approach, exterior, truck silent so the vortex and its wind are what we measure
await setMix({ engine: 0, tyre: 0, siren: 0 });
for (const d of [2400, 1200, 600, 250, 120]) await run(`vortex_${d}m`, { ...base, d }, 2.2, 3.5, [250, 120].includes(d) || d === 1200 ? { fmax: 6000, label: `vortex ${d} m exterior` } : null);
for (const d of [250]) await run(`vortex_${d}m_cockpit`, { ...base, d, cockpit: true }, 2, 3);
// 2. the lull: same place, clear slot at 380 m
await run('lull_before', { ...base, d: 380, quiet: 0 }, 2.5, 3);
await run('lull_inside', { ...base, d: 380, quiet: 0.9 }, 3.5, 3, { fmax: 8000, label: 'inside the lull' });
await page.evaluate(() => { window.__AT.S.quiet = 0; });
const slam = await run('lull_slam_back', { ...base, d: 380, quiet: 0 }, 0.05, 1.2);
await setMix({ engine: 1, tyre: 1 });
// 3. engine, vortex far away, cockpit view then exterior; three rpm points for spectrograms
await setMix({ vortex: 0, sub: 0, wind: 0, whistle: 0, rain: 0, siren: 0, cab: 1 });
const eng = (rpm, load, extra = {}) => ({ ...base, d: 6000, cockpit: true, rpm, load, throttle: load, speed: rpm > 1500 ? 18 : 0, gear: 2, ...extra });
await run('engine_idle', eng(750, 0, { speed: 0 }), 1.5, 3, { fmax: 800, N: 8192, range: 4.2, label: 'engine idle 750 rpm (cockpit)' });
await run('engine_2000', eng(2000, 0.5), 1.5, 3, { fmax: 1600, N: 8192, range: 4.2, label: 'engine 2000 rpm' });
await run('engine_full', eng(3400, 1), 1.5, 3, { fmax: 2400, N: 8192, range: 4.2, label: 'engine 3400 rpm full load' });
await run('engine_full_exterior', eng(3400, 1, { cockpit: false }), 1.5, 3);
await run('engine_sweep', { ...eng(750, 0.5), speed: 10, ramp: { key: 'rpm', a: 750, b: 3500, dur: 8 } }, 0, 8, { fmax: 2400, N: 8192, range: 4.2, label: 'engine rpm sweep 750-3500 (crossfaded loops)' });
await run('truck_gravel_exterior', { ...eng(1800, 0.4), speed: 24, cockpit: false }, 1.5, 3);
await run('truck_gravel_cockpit', { ...eng(1800, 0.4), speed: 24, cockpit: true }, 1.5, 3);
// slow motion: same scene, time scale 0.2
await setMix({ vortex: 1, sub: 1, wind: 1, whistle: 1, engine: 0, tyre: 0 });
await run('slowmo_normal', { ...base, d: 250 }, 2, 3);
await run('slowmo_0.2', { ...base, d: 250, timeScale: 0.2 }, 3, 3);
await run('slowmo_recovered', { ...base, d: 250 }, 3, 3);
// mute, then un-mute
await ev('toggleMute'); const muteR = await run('muted', { ...base, d: 250 }, 1.2, 1.5); await ev('toggleMute'); await run('unmuted', { ...base, d: 250 }, 2.5, 1.5);
// ear pops: pressure falling fast must produce pops
const popsBefore = await page.evaluate(() => window.__ctx.audio.stats().started);
await page.evaluate(async () => { const W = window.__AT, t0 = performance.now(); while (performance.now() - t0 < 4000) { W.S.pressure = 972 - 24 * (performance.now() - t0) / 4000; await W.sleep(16); } });
const popsAfter = await page.evaluate(() => window.__ctx.audio.stats().started); await page.evaluate(() => { window.__AT.S.pressure = 972; });
// restart: voices must be cut at once
await page.evaluate(() => { const c = window.__ctx.camera.position; for (let i = 0; i < 6; i++) window.__ctx.events.emit('thunder', { pos: { x: c.x + 200, y: 200, z: c.z }, dist: 250, kind: 'cg', intensity: 1 }); });
await page.evaluate(() => window.__AT.sleep(600));
const restartVoices = { before: await page.evaluate(() => window.__ctx.audio.stats().voices) };
await ev('restart'); await page.evaluate(() => window.__AT.sleep(300)); restartVoices.after = await page.evaluate(() => window.__ctx.audio.stats().voices);
// 4. one-shots
await setMix({ vortex: 0, sub: 0, wind: 0, engine: 0, tyre: 0 });
const oneShot = async (name, fire, sec, spec, set = {}) => { if (o.only && !o.only.split(',').some((k) => name.startsWith(k))) return; await page.evaluate((s) => Object.assign(window.__AT.S, s), { ...base, d: 6000, ...set }); await page.evaluate(() => window.__AT.sleep(900)); await page.evaluate(() => { window.__AT.rec = []; window.__AT.peak = 0; }); await fire(); await page.evaluate((s) => window.__AT.sleep(s * 1000), sec); const r = await page.evaluate(() => { const W = window.__AT, ch = W.rec; W.rec = null; const x = new Float32Array(ch.length * 2048); ch.forEach((c, i) => x.set(c, i * 2048)); W.last = x; const r = W.analyse(x, W.sr); r.peakLin = W.peak; return r; }); if (spec) { const png = await page.evaluate((s) => window.__AT.spec(window.__AT.last, window.__AT.sr || window.__AT.ac.sampleRate, s.fmax, s.label, s.N, s.N ? s.N / 4 : undefined, s.range), spec); const f = path.join(o.out, `${name}.png`); fs.writeFileSync(f, Buffer.from(png.split(',')[1], 'base64')); shots.push(f); } res[name] = r; console.log(name.padEnd(22), `rms ${String(r.rmsDb).padStart(6)} dB  peak ${String(r.peakDb).padStart(6)} dBFS  centroid ${String(r.centroid).padStart(5)} Hz  bands% ${r.bandsPct.join('/')}`); };
const camPos = () => page.evaluate(() => { const c = window.__ctx.camera.position; return { x: c.x, y: c.y, z: c.z }; });
await oneShot('thunder_near', async () => { const c = await camPos(); await ev('thunder', { pos: { x: c.x + 200, y: 300, z: c.z - 200 }, dist: 300, kind: 'cg', intensity: 1 }); }, 7, { fmax: 6000, label: 'thunder near (300 m)' });
await oneShot('thunder_mid', async () => { const c = await camPos(); await ev('thunder', { pos: { x: c.x + 1500, y: 600, z: c.z - 1500 }, dist: 2000, kind: 'cg', intensity: 0.8 }); }, 9, { fmax: 3000, label: 'thunder mid (2 km)' });
await oneShot('thunder_far', async () => { const c = await camPos(); await ev('thunder', { pos: { x: c.x + 5000, y: 800, z: c.z - 3000 }, dist: 6000, kind: 'ic', intensity: 0.7 }); }, 12, { fmax: 1500, label: 'thunder far (6 km)' });
await oneShot('arc', async () => { const c = await camPos(); await ev('arc', { pos: { x: c.x + 30, y: c.y + 6, z: c.z - 20 }, intensity: 1, duration: 0.7 }); }, 2.5, { fmax: 8000, label: 'power-line arc 36 m' });
await oneShot('hail_hits', async () => { for (let i = 0; i < 12; i++) { await ev('hailHit', {}); await page.evaluate(() => window.__AT.sleep(60)); } }, 1.5, null, { cockpit: true });
await oneShot('debris_pass', async () => { const c = await camPos(); await ev('debrisPass', { dist: 5, speed: 50, pos: { x: c.x + 5, y: c.y, z: c.z }, size: 2.5 }); }, 2, { fmax: 6000, label: 'debris pass' });
await oneShot('structure_hit', async () => { const c = await camPos(); await ev('structureHit', { pos: { x: c.x + 90, y: c.y, z: c.z - 60 }, size: 14, kind: 'barn' }); }, 4);
await oneShot('glass_shatter', async () => { await ev('lofted', { pos: {} }); }, 3.5, null, { cockpit: false });
await oneShot('probe_deploy', async () => { const c = await camPos(); await ev('probeDeploy', { x: c.x, y: c.y - 1, z: c.z + 4 }); }, 2.2);
// 5. siren, recorded from the start of its wail: rising partials, then a held two-tone chord
await setMix({ siren: 1 });
await page.evaluate(() => { window.__ctx.audio.test.setSirenT(0); });
await stormAt(-430);
await run('siren', { ...base, pos: [1.9, 520] }, 0.1, 30, { fmax: 1500, N: 8192, label: 'town siren (rise, hold)' });
// 6. loud worst case: lofted in the core, near thunder on top, hail, everything on
await setMix({ vortex: 1, sub: 1, wind: 1, whistle: 1, engine: 1, tyre: 1, rain: 1, siren: 1, thunder: 1 });
await stormAt(1500);
const worst = [];
for (const [lbl, set] of (o.only && !o.only.split(',').includes('worst') ? [] : [['core_exterior', { ...base, d: 100, hail: 1, rain: 1, speed: 20, rpm: 3300, load: 1 }], ['core_cockpit', { ...base, d: 100, cockpit: true, hail: 1, rain: 1, speed: 20, rpm: 3300, load: 1 }], ['lofted', { ...base, d: 60, loft: true, rpm: 3300, load: 0.2, hail: 1 }]])) {
  await page.evaluate((s) => Object.assign(window.__AT.S, s), set); await page.evaluate(() => window.__AT.sleep(1500));
  await page.evaluate(() => { window.__AT.peak = 0; window.__AT.rec = []; });
  const c = await camPos(); for (let i = 0; i < 4; i++) { await ev('thunder', { pos: { x: c.x + 100, y: 200, z: c.z }, dist: 150, kind: 'core', intensity: 1 }); await ev('crash', { x: c.x + 3, z: c.z, speed: 25, collider: {} }); await ev('lofted', { pos: {} }); await ev('hailHit', {}); await ev('arc', { pos: { x: c.x + 10, y: c.y, z: c.z }, intensity: 1, duration: 1 }); await page.evaluate(() => window.__AT.sleep(500)); }
  const r = await page.evaluate(() => { const W = window.__AT, ch = W.rec; W.rec = null; const x = new Float32Array(ch.length * 2048); ch.forEach((c, i) => x.set(c, i * 2048)); const r = W.analyse(x, W.sr); r.peakLin = W.peak; return r; });
  worst.push([lbl, r]); res[`worst_${lbl}`] = r; console.log(`worst_${lbl}`.padEnd(22), `rms ${String(r.rmsDb).padStart(6)} dB  peak ${r.peak} (${r.peakDb} dBFS)  centroid ${r.centroid} Hz`);
}
let cpu = null;
cpu = await page.evaluate(async () => {
  const W = window.__AT, ctx = window.__ctx, ac = W.ac, loads = []; Object.assign(W.S, { d: 150, hail: 1, rain: 1, speed: 20, rpm: 3000, load: 1, cockpit: false, loft: false });
  const rc = ac.renderCapacity; if (rc) { rc.addEventListener('update', (e) => loads.push([e.averageLoad, e.peakLoad])); rc.start({ updateInterval: 0.5 }); }
  const t = []; for (let i = 0; i < 400; i++) { W.apply(); const s = performance.now(); ctx.audio.update(0.016, 0.016); t.push(performance.now() - s); await new Promise((r) => setTimeout(r, 8)); }
  if (rc) rc.stop(); t.sort((a, b) => a - b);
  return { updateMsMedian: +t[200].toFixed(3), updateMsP95: +t[380].toFixed(3), updateMsMax: +t[399].toFixed(3), renderLoadAvg: loads.length ? +(loads.reduce((a, b) => a + b[0], 0) / loads.length).toFixed(3) : null, renderLoadPeak: loads.length ? +Math.max(...loads.map((l) => l[1])).toFixed(3) : null, baseLatencyMs: +(ac.baseLatency * 1000).toFixed(1) };
});
console.log('cpu:', JSON.stringify(cpu));
// roar far vs close spectrograms (exterior, vortex only)
await setMix({ engine: 0, tyre: 0, siren: 0, rain: 0 });
await page.evaluate(() => window.__AT.sleep(14000));
await run('spec_roar_far', { ...base, d: 1800 }, 2, 6, { fmax: 3000, label: 'roar far (1.8 km)' });
await run('spec_roar_close', { ...base, d: 110 }, 2, 6, { fmax: 8000, label: 'roar / shriek close (110 m)' });

// 7. leak and stress test: random events for --leak seconds, node count must come back down
let leak = null;
if (+o.leak > 0 && !o.only) {
  await setMix({ engine: 1, tyre: 1, vortex: 1, sub: 1, wind: 1, rain: 1, hail: 1 });
  leak = await page.evaluate(async (secs) => {
    const W = window.__AT, ctx = window.__ctx, S = W.S, c = ctx.camera.position; Object.assign(S, { d: 400, hail: 0.8, rain: 0.8, speed: 20, rpm: 2400, load: 0.6, cockpit: false, loft: false, quiet: 0, surface: 'road', comp: [0, 0, 0, 0] }); S.loft = false;
    await W.sleep(1500); const s0 = ctx.audio.stats(); let maxV = 0, t0 = performance.now(), n = 0;
    while ((performance.now() - t0) / 1000 < secs) {
      const e = ctx.events, p = (dx, dz) => ({ x: c.x + dx, y: c.y, z: c.z + dz }); n++;
      for (let i = 0; i < 3; i++) e.emit('hailHit', {});
      if (n % 8 === 0) e.emit('thunder', { pos: p(300, -300), dist: 300 + Math.random() * 5000, kind: 'cg', intensity: Math.random() });
      if (n % 5 === 0) e.emit('debrisPass', { dist: 6, speed: 40, pos: p(5, 0), size: 2 });
      if (n % 9 === 0) e.emit('structureHit', { pos: p(100, -50), size: 10, kind: n % 2 ? 'barn' : 'roof' });
      if (n % 7 === 0) e.emit('arc', { pos: p(40, 20), intensity: 1, duration: 0.5 });
      if (n % 11 === 0) e.emit('crash', { x: c.x + 3, z: c.z, speed: 15, collider: {} });
      if (n % 6 === 0) e.emit('wiper', { dir: n % 2 ? 1 : -1 });
      S.comp = [0.05 * (n % 3), 0, 0.04 * (n % 2), 0]; S.surface = ['road', 'ditch', 'field'][(n >> 3) % 3]; S.speed = 10 + 15 * Math.abs(Math.sin(n / 30));
      S.quiet = (n % 160) > 100 ? 0.8 : 0; S.rpm = 800 + 2500 * Math.abs(Math.sin(n / 40)); S.gear = 1 + ((n / 20) | 0) % 5;
      maxV = Math.max(maxV, ctx.audio.stats().voices); await W.sleep(90);
    }
    const mid = ctx.audio.stats(); S.comp = null; await W.sleep(17000); const s1 = ctx.audio.stats(); return { start: s0, mid, end: s1, maxVoices: maxV, events: n, peak: W.peak };
  }, +o.leak);
  console.log('leak test:', JSON.stringify({ liveNodesStart: leak.start.live, liveNodesMid: leak.mid.live, liveNodesEnd: leak.end.live, voicesEnd: leak.end.voices, maxVoices: leak.maxVoices, started: leak.end.started, ended: leak.end.ended, peak: leak.peak }));
}

// ------------------------------------------------------------------ report + assertions
const fin = await page.evaluate(() => ({ peak: window.__AT.peak, nan: window.__AT.nan || 0, stats: window.__ctx.audio.stats() }));
const g = (n) => res[n], chk = []; const ok = (name, pass, info) => { chk.push([name, pass, info]); };
const rr = [2400, 1200, 600, 250, 120].map((d) => g(`vortex_${d}m`)?.rmsDb);
if (rr.every((v) => v !== undefined)) {
  ok('roar loudness rises monotonically with proximity (2.4 km..120 m)', rr.every((v, i) => i === 0 || v > rr[i - 1]), rr.join(' < '));
  const c = [1200, 600, 250, 120].map((d) => g(`vortex_${d}m`).centroid); ok('spectral centroid rises from rumble to shriek', c.every((v, i) => i === 0 || v > c[i - 1]) && c[3] > 1.6 * c[0], c.join(' < '));
  ok('120 m is at least 12 dB louder than 1.2 km', rr[4] - rr[1] >= 12, `${(rr[4] - rr[1]).toFixed(1)} dB`);
}
if (g('lull_before') && g('lull_inside')) ok('lull is >= 8 dB quieter than just before it', g('lull_before').rmsDb - g('lull_inside').rmsDb >= 8, `${(g('lull_before').rmsDb - g('lull_inside').rmsDb).toFixed(1)} dB`);
if (slam) ok('slam back: level returns within 3 dB of pre-lull', slam.rmsDb >= g('lull_before').rmsDb - 3, `${slam.rmsDb} vs ${g('lull_before').rmsDb} dB`);
if (g('engine_idle') && g('engine_full')) ok('engine full load louder and brighter than idle', g('engine_full').rmsDb > g('engine_idle').rmsDb + 2 && g('engine_full').centroid > g('engine_idle').centroid, `${g('engine_idle').rmsDb}->${g('engine_full').rmsDb} dB, ${g('engine_idle').centroid}->${g('engine_full').centroid} Hz`);
if (g('vortex_250m') && g('vortex_250m_cockpit')) ok('cockpit view is darker than exterior (closed cab)', g('vortex_250m_cockpit').centroid < g('vortex_250m').centroid, `${g('vortex_250m_cockpit').centroid} < ${g('vortex_250m').centroid} Hz`);
if (g('thunder_near') && g('thunder_far')) ok('near thunder louder and brighter than far', g('thunder_near').peakDb > g('thunder_far').peakDb && g('thunder_near').centroid > g('thunder_far').centroid, `${g('thunder_near').peakDb}/${g('thunder_near').centroid} vs ${g('thunder_far').peakDb}/${g('thunder_far').centroid}`);
if (g('arc')) ok('arc is audible and bright', g('arc').peakDb > -40 && g('arc').centroid > 600, `${g('arc').peakDb} dBFS, ${g('arc').centroid} Hz`);
if (g('siren')) ok('siren is faint but present at 2.5 km (never loud)', g('siren').peakDb < -16 && g('siren').rmsDb > -52, `rms ${g('siren').rmsDb} dB peak ${g('siren').peakDb} dBFS`);
if (g('slowmo_normal') && g('slowmo_0.2')) ok('slow motion drops pitch/brightness (centroid -25% or more) and recovers', g('slowmo_0.2').centroid < 0.75 * g('slowmo_normal').centroid && g('slowmo_recovered').centroid > 0.78 * g('slowmo_normal').centroid, `${g('slowmo_normal').centroid} -> ${g('slowmo_0.2').centroid} -> ${g('slowmo_recovered').centroid} Hz`);
if (muteR) ok('mute silences the output, unmute restores it', muteR.rmsDb < -70 && g('unmuted').rmsDb > -30, `${muteR.rmsDb} / ${g('unmuted').rmsDb} dB`);
if (!o.only) { ok('falling pressure triggers ear pops', popsAfter - popsBefore >= 1, `${popsAfter - popsBefore} voices started`); ok('restart cuts one-shot voices at once', restartVoices.before >= 3 && restartVoices.after <= 1, `${restartVoices.before} voices -> ${restartVoices.after} 0.3 s after restart`); }
ok('AudioContext is not created before a user gesture / drive event', pre.ctxBeforeGesture, String(pre.ctxBeforeGesture));
ok('peaks never exceed 0 dBFS (all scenarios + worst cases)', fin.peak < 1 && Object.values(res).every((r) => r.peakLin < 1), `session peak ${fin.peak.toFixed(4)} (${(20 * Math.log10(fin.peak)).toFixed(2)} dBFS)`);
ok('no NaN/absurd samples at the output', fin.nan === 0, `${fin.nan}`);
if (leak) ok('no node leak after stress (live nodes return to baseline, voices end)', leak.end.live <= leak.start.live + 6 && leak.end.voices <= 2 && leak.maxVoices <= 46, `start ${leak.start.live}, end ${leak.end.live}, voices end ${leak.end.voices}, max ${leak.maxVoices}`);
ok('no console errors or page exceptions', errors.length === 0, errors.slice(0, 3).join(' | ') || 'none');
ok('synthesis budget (<600 ms total, no task >30 ms)', fin.stats.synthMs < 600 && fin.stats.maxTaskMs < 30 && Math.max(...fin.stats.stages.slice(1)) < 30, `${fin.stats.synthMs.toFixed(0)} ms total, slowest ${fin.stats.maxTaskMs.toFixed(1)} ms, ${fin.stats.tasks} tasks; graph build ${fin.stats.buildMs?.toFixed(1)} ms in ${'5'} stages, stages ms ${fin.stats.stages} (first = AudioContext constructor, device open, unavoidable)`);
console.log('\nASSERTIONS'); let fail = 0; for (const [n, p, i] of chk) { console.log(`${p ? 'PASS' : 'FAIL'}  ${n}  [${i}]`); if (!p) fail++; }
console.log('\nspectrograms:', shots.join(' '));
fs.writeFileSync(path.join(o.out, 'audio-test.json'), JSON.stringify({ res, leak, cpu, final: fin, checks: chk }, null, 1));
await browser.close(); process.exit(fail ? 1 : 0);

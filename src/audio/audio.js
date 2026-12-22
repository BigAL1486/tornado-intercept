// The whole soundscape, synthesised: buffers come from synth.js (rendered in small idle slices), shaped live with native nodes.
// Graph:  vortex / wind / truck / rain / siren ... -> world bus (cab filter, lull duck) | cabin bus | head bus
//         -> slow-motion low-pass -> limiter -> soft clip -> master fade -> destination.
// Layout of the file: tunables, helpers, graph build, one-shot voices, events, per-frame update.
import { clamp, damp, noise1 } from '../core/math.js';
import { TASKS, ENGINE_RPM } from './synth.js';

/** Mix tunables (live: ctx.audio.mix.vortex = 0.8 etc). Linear gain multipliers. */
export const MIX = { master: 0.9, vortex: 1, roar: 1, shriek: 1, grind: 1, clatter: 1, sub: 1, wind: 1, whistle: 1, engine: 1, tyre: 1, rain: 1, hail: 1, thunder: 1, debris: 1, siren: 1, cab: 1, ui: 1, lull: 1 };

const SIREN = { x: 1770, z: -1250, y: 14 };   // a town ~2.5 km north-east of the opening position
const LOGR = Math.log(2600 / 90);
const MAXV = 36;
const s01 = (a, b, x) => clamp((x - a) / (b - a));
const fin = (v, d = 0) => (Number.isFinite(v) ? v : d);
const norm01 = (x) => (x > 3 ? clamp(0.35 + Math.log10(x) / 2.6, 0.3, 1) : clamp(fin(x, 0.6), 0.25, 1));

export async function create(ctx) {
  const bufs = {}, loops = [], active = new Set();
  const stat = { synthMs: 0, maxTaskMs: 0, tasks: 0, nodes: 0, voices: 0, started: 0, ended: 0, live: 0 };
  let ac = null, built = false, wantStart = false, queue = TASKS.slice(), essentialLeft = TASKS.filter((t) => t.essential).length;
  let muted = false, hid = false, startT = 0, now = 0, snap = 0, frame = 0, T = 0, sk = 1, lastSk = 1, cm = 0, dead = false;
  let n = null;                     // node table, filled by build()

  // ------------------------------------------------------------ synthesis scheduler
  const toBuf = (r) => {
    const b = new AudioBuffer({ numberOfChannels: r.ch.length, length: r.ch[0].length, sampleRate: r.rate });
    r.ch.forEach((c, i) => b.copyToChannel(c, i)); return b;
  };
  function pump() {
    const t0 = performance.now();
    while (queue.length && performance.now() - t0 < 6) {
      const t = queue.shift(), s = performance.now(); let res = null;
      try { res = t.fn(); } catch (e) { console.error('[audio synth]', t.name, e); }
      if (res) bufs[t.name] = Array.isArray(res) ? res.map(toBuf) : toBuf(res);
      const ms = performance.now() - s; stat.synthMs += ms; stat.maxTaskMs = Math.max(stat.maxTaskMs, ms); stat.tasks++;
      if (t.essential) essentialLeft--;
    }
    if (essentialLeft <= 0 && wantStart && !built) build();
    if (queue.length) setTimeout(pump, 0);
  }
  setTimeout(pump, 30);
  const one = (name) => { const b = bufs[name]; return Array.isArray(b) ? b[(Math.random() * b.length) | 0] : b; };

  // ------------------------------------------------------------ node helpers
  const mk = (node) => { stat.nodes++; stat.live++; return node; };
  const gain = (v = 0) => { const g = mk(ac.createGain()); g.gain.value = v; return g; };
  const biq = (type, f, Q = 0.7, g = 0) => { const b = mk(ac.createBiquadFilter()); b.type = type; b.frequency.value = f; b.Q.value = Q; b.gain.value = g; return b; };
  const osc = (type, f) => { const o = mk(ac.createOscillator()); o.type = type; o.frequency.value = f; o.start(); return o; };
  const panner = (x = 0, y = 0, z = 0) => mk(new PannerNode(ac, { panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 1, rolloffFactor: 0, positionX: x, positionY: y, positionZ: z }));
  const chain = (...a) => { for (let i = 0; i < a.length - 1; i++) a[i].connect(a[i + 1]); return a[a.length - 1]; };
  const loop = (name, off = 0, rate = 1) => {
    const b = one(name), s = mk(ac.createBufferSource()); s.buffer = b; s.loop = true; s.playbackRate.value = rate; s.start(0, off % b.duration);
    const rec = { s, base: rate, static: true }; loops.push(rec); s._rec = rec; return s;
  };
  const shaperCurve = (fn, N = 1025) => { const c = new Float32Array(N); for (let i = 0; i < N; i++) c[i] = fn(i / (N - 1) * 2 - 1); return c; };
  const P = (p, v, tc = 0.08) => p.setTargetAtTime(fin(v), now, snap > 0 ? 0.003 : tc);
  const PF = (p, hz, tc = 0.08, lo = 20, hi = 21000) => P(p, clamp(fin(hz, 1000), lo, hi), tc);
  // Perspective path for sounds that live on the truck: heard inside the cab, or positioned in the open.
  const dual = (cabCut, shelf = 0) => {
    const d = { in: gain(1), lp: biq('lowpass', cabCut, 0.6), sh: biq('lowshelf', 170, 0.7, shelf), cabG: gain(0), worldG: gain(1), pan: panner(0, 1, 0) };
    chain(d.in, d.lp, d.sh, d.cabG, n.cabIn); chain(d.in, d.worldG, d.pan, n.worldIn); return d;
  };

  // ConvolverNode insists on the context's own sample rate.
  function resample(b) {
    const len = Math.round(b.length * ac.sampleRate / b.sampleRate), o = ac.createBuffer(b.numberOfChannels, len, ac.sampleRate), k = b.sampleRate / ac.sampleRate;
    for (let c = 0; c < b.numberOfChannels; c++) { const x = b.getChannelData(c), y = o.getChannelData(c); for (let i = 0; i < len; i++) { const f = i * k, j = f | 0, t = f - j; y[i] = x[j] + ((x[Math.min(j + 1, x.length - 1)] - x[j]) * t); } }
    return o;
  }

  // ------------------------------------------------------------ graph
  // Built in stages, one per timer tick, so no single task is long. The context itself is created
  // synchronously (we are inside a user-gesture handler); update() ignores the graph until it is complete.
  let building = false;
  function build() {
    if (built || dead || building) return; building = true;
    const stages = [stageCore, stageVortex, stageWind, stageTruck, stageTail]; let i = 0; stat.buildMs = 0; stat.maxStageMs = 0;
    const step = () => {
      const s = performance.now();
      try { stages[i++](); } catch (e) { dead = true; console.error('[audio] build failed', e); return; }
      if (dead) return; const ms = performance.now() - s; stat.buildMs += ms; stat.maxStageMs = Math.max(stat.maxStageMs, ms); (stat.stages ||= []).push(+ms.toFixed(1));
      if (i < stages.length) setTimeout(step, 0); else finish();
    };
    step();
  }
  function stageCore() {
    try { ac = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }); } catch (e) { dead = true; console.error('[audio]', e); return; }
    n = {}; now = ac.currentTime; startT = now;
    n.pre = gain(1); n.cine = biq('lowpass', 22000, 0.5);
    n.comp = mk(ac.createDynamicsCompressor()); n.comp.threshold.value = -6; n.comp.knee.value = 6; n.comp.ratio.value = 12; n.comp.attack.value = 0.002; n.comp.release.value = 0.16;
    n.clip = mk(ac.createWaveShaper()); n.clip.curve = shaperCurve((x) => 0.96 * Math.tanh(1.25 * x) / Math.tanh(1.25), 2049);
    n.master = gain(0); n.tap = gain(1);
    chain(n.pre, n.cine, n.comp, n.clip, n.master, n.tap, ac.destination);
    n.worldIn = gain(1); n.cabLP = biq('lowpass', 22000, 0.6); n.lullLP = biq('lowpass', 22000, 0.5); n.worldG = gain(1); chain(n.worldIn, n.cabLP, n.lullLP, n.worldG, n.pre);
    n.cabIn = gain(1); n.cabLull = biq('lowpass', 22000, 0.5); n.cabG = gain(1); chain(n.cabIn, n.cabLull, n.cabG, n.pre);
    n.headIn = gain(1); n.headG = gain(1); chain(n.headIn, n.headG, n.pre);

  }
  function stageVortex() {
    // ---- vortex: five decorrelated sources across its width + non-directional sub-bass
    n.vBus = gain(1); n.vBus.connect(n.worldIn); n.V = [];
    for (let i = 0; i < 5; i++) {
      const v = { sum: gain(1), pan: panner(0, 50, -300), bg: [], bp: [] };
      chain(v.sum, v.pan, n.vBus);
      v.roar = loop('roar', i * 1.55, 1 + (i - 2) * 0.012); v.roarLP = biq('lowpass', 900, 0.5); v.roarG = gain(0); chain(v.roar, v.roarLP, v.roarG, v.sum);
      v.shrG = gain(0); v.shrG.connect(v.sum); const w = loop('white', i * 0.61 + 0.2);
      [[15, 0.9], [20, 0.75], [26, 0.35]].forEach(([q, g], k) => { const b = biq('bandpass', 500 + k * 700, q), bg = gain(g); chain(w, b, bg, v.shrG); v.bp.push(b); v.bg.push(bg); });
      v.crG = gain(0); v.crHP = biq('highpass', 1100, 0.7); chain(loop('crackle', i * 0.9), v.crHP, v.crG, v.sum);
      v.cl = loop('clatter', i * 0.73); v.clLP = biq('lowpass', 3500, 0.5); v.clG = gain(0); chain(v.cl, v.clLP, v.clG, v.sum);
      v.roar._rec.static = false; v.cl._rec.static = false; n.V.push(v);
    }
    n.subMod = gain(0.6); n.subLP = biq('lowpass', 80, 0.7); n.subG = gain(0); chain(loop('rumble', 0), n.subMod); chain(loop('rumble', 4.7, 1.03), n.subMod); chain(n.subMod, n.subLP, n.subG, n.worldIn);
    n.lfo = [0.31, 0.5, 0.11].map((f, k) => { const o = osc('sine', f), g = gain([0.26, 0.17, 0.12][k]); chain(o, g, n.subMod.gain); return o; });
    chain(loop('ctlA', 1.3, 0.5), (n.subCtl = gain(0.16)), n.subMod.gain);
    n.subOsc = osc('sine', 31); n.subOscG = gain(0); chain(n.subOsc, n.subOscG, n.worldIn);

  }
  function stageWind() {
    // ---- wind on the cab and the microphone
    n.windMod = gain(0.55); n.windLP = biq('lowpass', 800, 0.6); n.windG = gain(0); chain(loop('wind', 0), n.windLP, n.windMod, n.windG, n.worldIn);
    n.w2BP = biq('bandpass', 900, 0.6); n.w2G = gain(0); chain(loop('wind', 3.1, 0.87), n.w2BP, n.w2G, n.worldIn);
    n.ctlG = [gain(0.3), gain(0.15)]; chain(loop('ctlA', 0), n.ctlG[0], n.windMod.gain); chain(loop('ctlB', 2), n.ctlG[1], n.windMod.gain);
    const wh = loop('white', 1.1); n.whBP = [biq('bandpass', 700, 24), biq('bandpass', 1500, 20)]; n.whG = gain(0); n.whBP.forEach((b) => chain(wh, b, n.whG)); n.whG.connect(n.worldIn);
    n.grassG = gain(0); chain(loop('white', 0.4, 0.8), biq('highpass', 3500, 0.7), biq('lowpass', 9500, 0.6), n.grassG, n.worldIn);
    n.micDrive = mk(ac.createWaveShaper()); n.micDrive.curve = shaperCurve((x) => Math.tanh(4 * x)); n.micMod = gain(0.5); n.micG = gain(0);
    chain(loop('rumble', 6.1, 2.2), biq('lowpass', 150, 0.8), n.micDrive, n.micMod, n.micG, n.headIn); chain(loop('ctlB', 0.7), gain(0.5), n.micMod.gain);

  }
  function stageTruck() {
    // ---- truck: engine, turbo, tyres, roof (each heard inside the cab or positioned outside)
    n.eng = dual(2400, 5); n.engLP = biq('lowpass', 5000, 0.6); n.engPre = gain(0); chain(n.engLP, n.engPre, n.eng.in);
    n.e = ENGINE_RPM.map((_, k) => { const g = gain(0), s = loop(`engine${k}`, 0); s._rec.static = false; chain(s, g, n.engLP); return { s, g }; });
    n.tbO = osc('sine', 3000); n.tbG = gain(0); chain(n.tbO, n.tbG, n.eng.in);
    n.tbN = biq('bandpass', 3400, 1.5); n.tbNG = gain(0); chain(loop('white', 0.3), n.tbN, n.tbNG, n.eng.in);
    n.ty = dual(3000, 2); n.tyLP = biq('lowpass', 9000, 0.5); n.tyLP.connect(n.ty.in);
    const tyre = (name, off, rate, tail) => { const g = gain(0), s = loop(name, off, rate); s._rec.static = false; chain(s, ...tail, g, n.tyLP); return { s, g }; };
    n.gravel = tyre('gravel', 0, 1, []); n.hiss = tyre('white', 0.9, 1, [biq('highpass', 2400, 0.7)]); n.mud = tyre('mud', 0, 1, []); n.swish = tyre('swish', 0, 1, []);
    n.scrub = tyre('white', 1.7, 1, [(n.scrubBP = biq('bandpass', 1500, 3.5))]); n.brake = tyre('brake', 0, 1, []);
    n.roof = dual(7000, 3); n.rrG = gain(0); n.rrHP = biq('highpass', 1400, 0.7); n.rrG2 = gain(0); chain(loop('rainRoof', 0), n.rrG, n.roof.in); chain(loop('rainRoof', 2.1, 1.31), n.rrHP, n.rrG2, n.roof.in);
    n.hb1 = gain(0); n.hb2 = gain(0); chain(loop('hailBed', 0), n.hb1, n.roof.in); chain(loop('hailBed', 2.5, 1.27), n.hb2, n.roof.in);
    n.ratLP = biq('bandpass', 700, 0.5); n.ratG = gain(0); const ratMod = gain(0.5); chain(loop('rattle', 0), n.ratLP, ratMod, n.ratG, n.cabIn); chain(loop('ctlB', 3), gain(0.5), ratMod.gain);
    n.rfG = gain(0); chain(loop('rainField', 0), n.rfG, n.worldIn); n.rhG = gain(0); chain(loop('white', 2.3), biq('bandpass', 5500, 0.4), n.rhG, n.worldIn);

  }
  function stageTail() {
    // ---- town siren: two sawtooth horns a minor third apart, each with its own rotation (AM) and Doppler, prairie echo
    n.sirO = [osc('sawtooth', 300), osc('sawtooth', 357), osc('sawtooth', 600)]; n.sirG = n.sirO.map((o, k) => { const g = gain(0); o.connect(g); return g; });
    n.sirLP = biq('lowpass', 1100, 0.7); n.sirOut = gain(0); n.sirPan = panner(SIREN.x, SIREN.y, SIREN.z); n.sirG.forEach((g) => g.connect(n.sirLP)); chain(n.sirLP, n.sirOut, n.sirPan, n.worldIn);
    n.sirDly = mk(ac.createDelay(2)); n.sirDly.delayTime.value = 1.12; n.sirFb = gain(0.34); n.sirEcho = gain(0.55); n.sirELP = biq('lowpass', 950, 0.6);
    chain(n.sirLP, n.sirDly, n.sirELP, n.sirEcho, n.sirOut); chain(n.sirELP, n.sirFb, n.sirDly);

    // ---- lull: faint tinnitus, hollow pressure room-tone
    n.tin = [osc('sine', 5870), osc('sine', 6410)]; n.tinG = gain(0); n.tin.forEach((o) => chain(o, n.tinG)); n.tinG.connect(n.headIn);
    n.hollowG = gain(0); chain(loop('white', 3.3), biq('lowpass', 240, 0.7), biq('lowpass', 240, 0.7), n.hollowG, n.headIn);
    n.hollowO = osc('sine', 41); n.hollowOG = gain(0); chain(n.hollowO, n.hollowOG, n.headIn);

    // ---- thunder tail
    n.conv = mk(ac.createConvolver()); n.conv.buffer = resample(one('irThunder')); n.convG = gain(1); chain(n.conv, n.convG, n.worldIn);

  }
  function finish() {
    now = startT = ac.currentTime; n.master.gain.setValueAtTime(0, now); n.master.gain.setTargetAtTime(MIX.master, now + 0.08, 0.45);
    built = true; snap = 0.3; if (document.hidden) hide(true);
    scheduleCb(8 + Math.random() * 10);
  }

  // ------------------------------------------------------------ voices (one-shots)
  const cam3 = { x: 0, y: 0, z: 0 };
  const dist3 = (p) => Math.hypot(fin(p.x) - cam3.x, fin(p.y, cam3.y) - cam3.y, fin(p.z) - cam3.z);
  const airLP = (d) => 500 + 17000 / (1 + d / 240);
  function voice(name, o = {}) {
    if (!built || hid || (stat.voices >= MAXV && !o.prio) || stat.voices >= MAXV + 10) return null;
    const buf = o.buf || one(name); if (!buf) return null;
    const t0 = ac.currentTime + 0.012 + (o.delay || 0), mine = [];
    const add = (x) => { mine.push(x); return mk(x); };
    const s = add(new AudioBufferSourceNode(ac, { buffer: buf, playbackRate: clamp((o.rate || 1) * sk, 0.15, 4), loop: !!o.dur }));
    let last = s;
    if (o.lp) { const f = add(new BiquadFilterNode(ac, { type: 'lowpass', frequency: clamp(o.lp * (0.4 + 0.6 * sk * sk), 150, 22000), Q: 0.6 })); last.connect(f); last = f; }
    if (o.hp) { const f = add(new BiquadFilterNode(ac, { type: 'highpass', frequency: o.hp, Q: 0.6 })); last.connect(f); last = f; }
    const g = add(new GainNode(ac, { gain: 0 })), gv = fin(o.gain, 1) * (o.mix || 1);
    g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gv, t0 + 0.004);
    last.connect(g); last = g;
    if (o.dur) { g.gain.setValueAtTime(gv, t0 + o.dur - 0.03); g.gain.linearRampToValueAtTime(0, t0 + o.dur); }
    if (o.pos) { const p = add(new PannerNode(ac, { panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 1, rolloffFactor: 0, positionX: o.pos.x, positionY: o.pos.y, positionZ: o.pos.z })); last.connect(p); last = p; o.node = p; }
    else if (o.pan !== undefined) { const p = add(new StereoPannerNode(ac, { pan: clamp(o.pan, -1, 1) })); last.connect(p); last = p; }
    last.connect(o.out || n.worldIn);
    const rec = { s, g, mine }; active.add(rec); stat.voices++; stat.started++;
    s.onended = () => { stat.voices--; stat.ended++; stat.live -= mine.length; active.delete(rec); for (const x of mine) { try { x.disconnect(); } catch { /* already gone */ } } };
    s.start(t0, o.offset || 0); if (o.dur) s.stop(t0 + o.dur + 0.02);
    return { rec, t0, node: o.node };
  }
  const pt = (x, y, z) => ({ x: fin(x), y: fin(y, cam3.y), z: fin(z) });
  const truckPos = (dy = 1) => { const p = ctx.truck?.pos; return p ? pt(p.x, p.y + dy, p.z) : pt(cam3.x, cam3.y, cam3.z); };
  const evPos = (e, dy) => (e?.pos && Number.isFinite(e.pos.x) ? pt(e.pos.x, e.pos.y, e.pos.z) : truckPos(dy));
  const bearingPan = (p, k = 0.6) => { // stereo placement for wide sources such as thunder
    const dx = p.x - cam3.x, dz = p.z - cam3.z, l = Math.hypot(dx, dz) || 1, rx = lis.rx, rz = lis.rz;
    return clamp((dx * rx + dz * rz) / l, -1, 1) * k;
  };
  const lis = { fx: 0, fy: 0, fz: -1, rx: 1, rz: 0 };
  const cockpitNow = () => ctx.rig?.mode === 'cockpit';

  // ------------------------------------------------------------ events
  // Handlers other than drive/mute/restart run only once the graph exists (n is null before the first gesture).
  const evRaw = ctx.events, ev = { on: (name, fn) => evRaw.on(name, (e) => { if (built && n) fn(e); }) };
  const shatterNow = (gain = 1) => { voice('glassShatter', { gain: 0.85 * gain * MIX.debris, out: n.headIn, prio: true }); };
  const groanNow = (gain = 0.7, delay = 0) => { voice('metalGroan', { gain: gain * MIX.debris, delay, rate: 0.85 + Math.random() * 0.3, out: n.headIn, prio: true }); };
  evRaw.on('drive', () => ensureStarted());
  evRaw.on('toggleMute', () => { muted = !muted; });
  evRaw.on('restart', () => reset());
  ev.on('lofted', () => {
    if (!built) return; lofted = true; loftT = 0; lastGroan = 0.4;
    shatterNow(1); shatterNow(0.5); groanNow(0.8, 0.2); voice('metalHeavy', { gain: 0.8, out: n.headIn, prio: true });
  });
  ev.on('truckSlam', (e) => { if (built) voice('metalHeavy', { gain: clamp(0.35 + fin(e.speed) / 14, 0, 1) * MIX.debris, pos: evPos(e, 0.5), rate: 0.9 + Math.random() * 0.2, prio: true }); });
  ev.on('crash', (e) => {
    if (!built) return; const p = pt(e.x, (ctx.truck?.pos.y || 0) + 1, e.z), sp = clamp(fin(e.speed) / 18, 0.15, 1);
    if (e.collider?.soft) voice('splinter', { gain: (0.4 + 0.5 * sp) * MIX.debris, pos: p, prio: true });
    else { voice(sp > 0.55 ? 'metalHeavy' : 'metalHit', { gain: (0.35 + 0.65 * sp) * MIX.debris, pos: p, rate: 0.9 + Math.random() * 0.25, prio: true }); if (sp > 0.4) voice('thudSusp', { gain: sp, pos: p, rate: 0.7 }); }
  });
  ev.on('debrisHit', (e) => { if (built) { const sp = clamp(fin(e?.speed, 12) / 22, 0.2, 1); voice('metalHit', { gain: (0.3 + 0.6 * sp) * MIX.debris, pos: evPos(e), rate: 0.85 + Math.random() * 0.4, prio: true }); } });
  ev.on('debrisPass', (e) => {
    if (!built) return; const p = evPos(e), sz = clamp(fin(e.size, 1) / 3, 0.1, 1), sp = clamp(fin(e.speed, 30) / 70, 0.2, 1), d = Math.max(2, fin(e.dist, 6)), g = clamp(1.1 - d / 20, 0.2, 1) * MIX.debris;
    // Doppler: the pitch falls as it goes by, so sweep playback rate and a band-pass down together
    const v = voice('white', { gain: 0.5 * g * (0.4 + sp), pos: p, rate: 1.0, dur: 0.9, hp: 150, prio: true }); if (!v) return;
    const f = new BiquadFilterNode(ac, { type: 'bandpass', frequency: 3000 - 1800 * sz, Q: 1.4 }); mk(f); v.rec.mine.push(f);
    v.rec.s.playbackRate.setValueAtTime((1.35 + 0.3 * sp) * sk, v.t0); v.rec.s.playbackRate.exponentialRampToValueAtTime(0.7 * sk, v.t0 + 0.9);
    // splice the filter in after the source
    try { v.rec.s.disconnect(); v.rec.s.connect(f); f.connect(v.rec.g); f.frequency.setValueAtTime((2600 - 1500 * sz) * (1 + 0.4 * sp), v.t0); f.frequency.exponentialRampToValueAtTime((900 - 500 * sz) / (1 + 0.2 * sp), v.t0 + 0.9); } catch { /* source ended */ }
    if (sz > 0.3) voice('sheetFlap', { gain: 0.5 * g * sz, pos: p, rate: 1.2, dur: 0.9, prio: true });
  });
  ev.on('structureHit', (e) => {
    if (!built) return; const p = evPos(e), d = dist3(p), dl = Math.min(d / 343, 6), sz = clamp(fin(e.size, 1) / 12, 0.25, 1), g = sz * MIX.debris * clamp(1.15 / (1 + d / 220), 0.04, 1);
    const metal = /roof|metal|shed|silo|tower|barn|steel|tank/i.test(String(e.kind || ''));
    const o = { pos: p, lp: airLP(d), delay: dl, prio: true };
    voice('groan', { ...o, gain: 0.8 * g, rate: 0.8 + 0.3 * (1 - sz) }); voice(metal ? 'tear' : 'splinter', { ...o, gain: 0.9 * g, delay: dl + 0.18 });
    if (sz > 0.45) { voice('splinter', { ...o, gain: 0.7 * g, delay: dl + 0.5 }); voice('metalHit', { ...o, gain: 0.5 * g, delay: dl + 0.7, rate: 0.7 }); }
  });
  ev.on('arc', (e) => {
    if (!built) return; const p = evPos(e), d = dist3(p), dl = Math.min(d / 343, 5), g = norm01(e.intensity) * MIX.debris * clamp(1.4 / (1 + d / 90), 0.05, 1.2), dur = clamp(fin(e.duration, 0.4), 0.15, 1.8);
    voice('arcSnap', { pos: p, gain: g, delay: dl, lp: airLP(d) + 2000, prio: true }); voice('arcBuzz', { pos: p, gain: 0.55 * g, delay: dl, dur, lp: airLP(d), prio: true });
  });
  ev.on('thunder', (e) => {
    if (!built) return; const d = Math.max(50, fin(e.dist, 2000)), kind = d < 900 ? 'near' : d < 2800 ? 'mid' : 'far', ic = e.kind === 'ic', nm = norm01(e.intensity);
    const b = bufs[`thunder_${ic && kind === 'near' ? 'mid' : kind}_${(Math.random() * 2) | 0}`]; if (!b) return; const pos = evPos(e);
    const g = nm * MIX.thunder * (kind === 'near' ? 1.0 : kind === 'mid' ? 0.9 : 0.8) * (ic ? 0.75 : 1);
    const lp = 12000 / (1 + d / 600) + 450, sendG = 0.08 + 0.5 * s01(250, 3500, d), rate = 0.93 + Math.random() * 0.14;
    const v = voice('', { buf: b, gain: g, rate, lp, pan: bearingPan(pos, 0.55), prio: true, out: n.worldIn }); if (!v) return;
    // reverb send taps the same source through its own filter
    const send = new GainNode(ac, { gain: sendG * g }); mk(send); v.rec.mine.push(send); v.rec.s.connect(send); send.connect(n.conv);
    if (d < 800) voice('pressureThump', { gain: (1 - d / 800) * 1.1 * nm * MIX.thunder, out: n.headIn, prio: true });
    thunderDuck = Math.max(thunderDuck, kind === 'far' ? 0.15 : kind === 'mid' ? 0.35 : 0.6);
  });
  ev.on('hailHit', (e) => {
    if (!built || hailBudget < 1) return; hailBudget--; const p = e?.pos ? evPos(e) : truckPos(1.7), glass = cockpitNow() && Math.random() < 0.3;
    voice(glass ? 'hailGlass' : 'hailMetal', { gain: (0.3 + 0.5 * Math.random()) * MIX.hail, pos: p, rate: 0.9 + Math.random() * 0.25, out: cockpitNow() ? n.cabIn : n.worldIn });
  });
  ev.on('glassCrack', (e) => { if (built) voice('glassCrack', { gain: (0.5 + 0.5 * clamp(fin(e?.severity, 0.5))) * MIX.debris, out: n.headIn, rate: 0.9 + Math.random() * 0.2, prio: true }); });
  ev.on('wiper', (e) => { evWiper = ac ? ac.currentTime : 0; wipeCue(fin(e?.dir, 1), 0.55); });
  ev.on('probeDeploy', (p) => { if (built) voice('probeThud', { gain: 0.95 * MIX.ui, pos: pt(p.x, (p.y || 0) + 0.5, p.z), prio: true }); });
  ev.on('probeHit', () => { if (built) { voice('chirps', { gain: 0.5 * MIX.ui, out: n.cabIn }); voice('chirps', { gain: 0.2 * MIX.ui, out: n.worldIn, delay: 0.05 }); } });
  ev.on('probeDone', () => { if (built) voice('confirm', { gain: 0.45 * MIX.ui, out: n.headIn }); });
  ev.on('award', () => { if (built) voice('tick', { gain: 0.28 * MIX.ui, out: n.headIn, rate: 1.2 }); });
  ev.on('message', (m) => { if (built && m?.kind === 'warn') { voice('tick', { gain: 0.3 * MIX.ui, out: n.headIn, rate: 0.6 }); voice('tick', { gain: 0.3 * MIX.ui, out: n.headIn, rate: 0.5, delay: 0.13 }); } });
  ev.on('camera', () => { /* cockpit mix follows rig.mode in update(), smoothed */ });

  let releasing = false, lofted = false, loftT = 0, lastGroan = 0, thunderDuck = 0, hailBudget = 0, evWiper = -9, slam = 0, lullS = 0, earDuck = 0, popFall = 0, popRise = 0, popCool = 0, lastP = null;
  let sirenT = 0, stoneAcc = 0, hailAcc = 0, cbT = 0, shiftDuck = 0, lastGear = 1, lastThr = 0, boost = 0, wipeA = 0, wipeDir = 0, wipeT = 0, wipeDur = 0.6, flutCool = 0, lastTh = 0;
  const comp = [0, 0, 0, 0], thudCool = [0, 0, 0, 0];

  function wipeCue(dir, dur) {
    if (!built || !n) return;
    voice('wiperSqueak', { gain: 0.5 * MIX.cab, out: cockpitNow() ? n.cabIn : n.worldIn, rate: clamp(0.7 / Math.max(0.25, dur), 0.5, 2.2), mix: cockpitNow() ? 1 : 0.2 });
    voice('wiperThump', { gain: 0.5 * MIX.cab, out: cockpitNow() ? n.cabIn : n.worldIn, mix: cockpitNow() ? 1 : 0.2, rate: dir > 0 ? 1 : 0.88 });
  }
  function scheduleCb(sec) { cbT = sec; }

  function hide(h) {
    hid = h; if (!ac) return;
    if (h) { n.master.gain.cancelScheduledValues(ac.currentTime); n.master.gain.setTargetAtTime(0, ac.currentTime, 0.04); setTimeout(() => { if (hid && ac.state === 'running') ac.suspend().catch(() => {}); }, 260); }
    else { ac.resume().catch(() => {}); snap = 0.2; }
  }
  document.addEventListener('visibilitychange', () => hide(document.hidden));
  function ensureStarted() {
    if (dead) return;
    if (!ac) { wantStart = true; if (essentialLeft <= 0) build(); return; }
    if (ac.state !== 'running' && !hid) ac.resume().catch(() => {});
  }
  for (const k of ['pointerdown', 'keydown', 'touchend', 'click']) addEventListener(k, ensureStarted, { passive: true, capture: true });

  /** Restart: everything silent and zeroed at once, then values snap to the new state. */
  function reset() {
    releasing = false; lofted = false; loftT = 0; slam = 0; lullS = 0; earDuck = 0; popFall = popRise = 0; lastP = null; thunderDuck = 0; boost = 0; shiftDuck = 0; sk = 1; snap = 0.3; wipeDir = 0; stoneAcc = 0;
    if (!built) return; const t = ac.currentTime;
    for (const r of active) { try { r.g.gain.cancelScheduledValues(t); r.g.gain.setTargetAtTime(0, t, 0.008); r.s.stop(t + 0.05); } catch { /* ended */ } }
  }

  // ------------------------------------------------------------ per frame
  const _wind = { x: -5.5, z: -6.5 };
  function update(dt, rdt) {
    if (!built || hid || dead) return;
    now = ac.currentTime; frame++; T += rdt; snap = Math.max(0, snap - rdt); const heavy = (frame & 1) === 0;
    const st = ctx.storm, tr = ctx.truck, gm = ctx.game, cam = ctx.camera, U = ctx.U;
    // listener follows the camera
    const me = cam.matrixWorld.elements, L = ac.listener;
    cam3.x = fin(me[12]); cam3.y = fin(me[13]); cam3.z = fin(me[14]);
    lis.fx = -me[8]; lis.fy = -me[9]; lis.fz = -me[10]; const rl = Math.hypot(me[0], me[2]) || 1; lis.rx = me[0] / rl; lis.rz = me[2] / rl;
    if (L.positionX) {
      P(L.positionX, cam3.x, 0.03); P(L.positionY, cam3.y, 0.03); P(L.positionZ, cam3.z, 0.03);
      P(L.forwardX, lis.fx, 0.03); P(L.forwardY, lis.fy, 0.03); P(L.forwardZ, lis.fz, 0.03); P(L.upX, me[4], 0.03); P(L.upY, me[5], 0.03); P(L.upZ, me[6], 0.03);
    }
    // slow motion: pitch and brightness fall together, then recover
    const sc = clamp(fin(ctx.time?.scale, 1), 0.1, 1), skT = 0.55 + 0.45 * sc; sk = snap > 0 ? skT : damp(sk, skT, 6, rdt);
    PF(n.cine.frequency, sc > 0.97 ? 22000 : 600 + 15000 * Math.pow(s01(0.2, 1, sc), 2), 0.12);
    if (Math.abs(sk - lastSk) > 0.002) { lastSk = sk; for (const l of loops) if (l.static) l.s.playbackRate.setTargetAtTime(l.base * sk, now, 0.1); }
    // perspective
    const cockpit = cockpitNow(); cm = snap > 0 ? (cockpit ? 1 : 0) : damp(cm, cockpit ? 1 : 0, 8, rdt);
    // lull and slam: duck slowly, return violently
    const q = clamp(fin(gm?.quiet, 0));
    if (q < lullS - 0.02 && lullS > 0.3 && !releasing) { releasing = true; slam = 1; voice('pressureThump', { gain: 0.9 * MIX.lull, out: n.headIn, rate: 1.3, prio: true }); }
    if (releasing && (q > lullS + 0.05 || lullS < 0.03)) releasing = false;
    lullS = releasing ? damp(lullS, 0, 12, rdt) : damp(lullS, q, q > lullS ? 1.4 : 6, rdt);
    slam = Math.max(0, slam - rdt / 0.9);
    earDuck = Math.max(0, earDuck - rdt / 1.4); thunderDuck = Math.max(0, thunderDuck - rdt / 1.1);
    const lull = clamp(lullS * MIX.lull + 0.0), duck = Math.max(lull, earDuck * 0.45);
    // master
    const mt = muted || hid ? 0 : MIX.master; P(n.master.gain, mt, now - startT < 1.6 ? 0.45 : 0.07);

    const vx = cam3.x - fin(st.x), vz = cam3.z - fin(st.z), d = Math.max(10, Math.hypot(vx, vz));
    const p = clamp(1 - Math.log(d / 90) / LOGR), I = clamp(fin(st.I, 0.5)), R = Math.max(40, fin(st.R, 100)), rope = clamp(fin(st.rope, 0));
    const wsp = fin(tr.windSpeed), air = Math.max(fin(tr.airRel?.length?.()), fin(tr.speed) * 0.9), sp = fin(tr.speed), rpm = clamp(fin(tr.rpm, 800), 700, 3500), load = clamp(fin(tr.load)), thr = clamp(fin(tr.throttle));
    const inten = 0.55 + 0.6 * I, grounded = tr.state !== 'loft' ? 1 : 0, loft = lofted || tr.state === 'loft';
    const rain = clamp(fin(tr.rain)), hail = clamp(fin(tr.hail)), wet = clamp((fin(U?.uWet?.value, 0.3) - 0.35) / 0.9 + fin(tr.mud) * 0.3);
    if (loft && !lofted) { lofted = true; loftT = 0; }
    if (lofted) loftT += rdt; if (lofted && tr.state === 'drive' && gm?.state === 'drive') lofted = false;

    // world bus: cab filter, lull duck
    PF(n.cabLP.frequency, 22000 * Math.pow(2600 / 22000, cm), 0.08);
    PF(n.lullLP.frequency, 22000 * Math.pow(420 / 22000, duck), duck > lullS ? 0.05 : 0.12);
    P(n.worldG.gain, (1 - 0.32 * cm) * (1 - 0.9 * duck), 0.05);
    PF(n.cabLull.frequency, 22000 * Math.pow(330 / 22000, lull), 0.25); P(n.cabG.gain, 1 - 0.5 * lull, 0.2);
    P(n.headG.gain, 1, 0.1);

    // ---- vortex
    const close = loft ? 1 : 1 - s01(R * 0.7, R * 2.4 + 120, d), boom = 1 + 0.55 * slam;
    const hw = clamp(R * 1.1 + fin(st.Rt, 200) * 0.35, 60, 700), ux = -vx / d, uz = -vz / d, px = -uz, pz = ux;
    const sub = (0.04 + 0.45 * Math.pow(p, 1.6)) * inten, roar = Math.pow(s01(0.1, 0.98, p), 1.7) * inten * (loft ? 1.2 : 1), clat = s01(0.12, 0.5, p) * (1 - 0.8 * s01(0.58, 0.9, p)) * (0.5 + I * 0.7);
    const shr = Math.pow(s01(0.58, 0.96, p), 1.2) * (0.5 + 0.7 * I) * (loft ? 1.25 : 1), grind = Math.pow(s01(0.62, 1, p), 1.5) * (0.4 + I) * (loft ? 1.2 : 1);
    const vm = MIX.vortex * boom;
    n.V.forEach((v, i) => {
      const off = (i - 2) / 2 * hw, ang = i * 1.2566 + T * 0.4, ty = fin(st.y) + 30 + 45 * Math.abs(off) / hw;
      const x = (fin(st.x) + px * off) * (1 - close) + (cam3.x + Math.cos(ang) * 45) * close, y = ty * (1 - close) + (cam3.y + (i % 2 ? 8 : -3)) * close, z = (fin(st.z) + pz * off) * (1 - close) + (cam3.z + Math.sin(ang) * 45) * close;
      P(v.pan.positionX, x, 0.06); P(v.pan.positionY, y, 0.06); P(v.pan.positionZ, z, 0.06);
      if (!heavy) return;
      const vv = [1, 0.92, 1.06, 0.9, 1.02][i];
      PF(v.roarLP.frequency, (130 + 11000 * Math.pow(p, 1.6)) * (0.8 + 0.1 * i), 0.12); P(v.roarG.gain, 1.1 * roar * vv * vm * MIX.roar, 0.1);
      P(v.shrG.gain, 6 * shr * vv * vm * MIX.shriek, 0.12); P(v.crG.gain, 1.1 * grind * vv * vm * MIX.grind, 0.12); P(v.clG.gain, 0.14 * clat * vv * vm * MIX.clatter, 0.12); PF(v.clLP.frequency, 900 + 3500 * p, 0.2);
      const bs = [330, 980, 2500], spn = [380, 1100, 1500], qm = [15, 20, 26];
      for (let k = 0; k < 3; k++) {
        const f = (bs[k] + spn[k] * (0.5 + 0.5 * noise1(T * 0.17 * (1 + k * 0.5) + i * 7.3 + k * 3.1, 11 + k))) * (1 + 0.35 * rope) * (0.92 + 0.2 * I);
        PF(v.bp[k].frequency, f * sk, 0.09, 80, 6000); P(v.bp[k].Q, qm[k] * (0.7 + 0.6 * (0.5 + 0.5 * noise1(T * 0.3 + i * 2 + k, 31))), 0.2);
      }
      v.roar.playbackRate.setTargetAtTime((1.12 - 0.35 * s01(40, 400, R) + (i - 2) * 0.012) * sk, now, 0.4);
      v.cl.playbackRate.setTargetAtTime((0.55 + 0.95 * s01(0.2, 0.7, p)) * sk, now, 0.3);
    });
    if (heavy) {
      const fr = clamp(3 * fin(st.Vmax, 80) / Math.max(R * 1.12, 30) / 6.283, 0.2, 1.5);
      n.lfo[0].frequency.setTargetAtTime(fr, now, 0.5); n.lfo[1].frequency.setTargetAtTime(fr * 1.618, now, 0.5); n.lfo[2].frequency.setTargetAtTime(fr * 0.37, now, 0.5);
      P(n.subG.gain, 0.9 * sub * MIX.sub * vm, 0.15); PF(n.subLP.frequency, 55 + 70 * p, 0.3); P(n.subOscG.gain, 0.12 * Math.pow(p, 1.5) * MIX.sub, 0.2); P(n.subOsc.frequency, (28 + 10 * I + 3 * noise1(T * 0.2, 3)) * sk, 0.3);
    }

    // ---- wind (cab / microphone)
    if (heavy) {
      const wv = s01(3, 90, air), gust = 1 + slam * 0.5;
      P(n.windG.gain, (0.03 + 0.5 * Math.pow(wv, 1.5)) * MIX.wind * gust, 0.1); PF(n.windLP.frequency, 260 + 90 * air, 0.15, 100, 9000); P(n.w2G.gain, 0.3 * Math.pow(s01(20, 100, air), 1.5) * MIX.wind * gust, 0.12); PF(n.w2BP.frequency, 700 + 25 * air, 0.2);
      P(n.ctlG[0].gain, 0.22 + 0.3 * wv, 0.2); P(n.ctlG[1].gain, 0.1 + 0.3 * wv, 0.2);
      const wl = Math.pow(s01(14, 70, air), 1.5) * MIX.whistle * (1 - 0.6 * lull);
      P(n.whG.gain, 1.1 * wl * (0.8 + 0.4 * (0.5 + 0.5 * noise1(T * 0.9, 5))), 0.1); PF(n.whBP[0].frequency, (520 + 22 * air) * (1 + 0.02 * noise1(T * 2, 6)) * sk, 0.08, 200, 2600); PF(n.whBP[1].frequency, (1320 + 33 * air) * (1 + 0.025 * noise1(T * 1.7, 7)) * sk, 0.08, 400, 4200);
      P(n.grassG.gain, 0.2 * clamp(sp / 28 + wsp / 70) * (tr.surface === 'road' ? 0.55 : 1) * MIX.wind, 0.2);
      P(n.micG.gain, (1 - cm) * 0.4 * Math.pow(s01(18, 85, wsp), 1.8) * (1 - 0.7 * lull) * MIX.wind, 0.1);
    }

    // ---- truck
    if (heavy) {
      const eR = rpm, idx = Math.min(ENGINE_RPM.length - 2, Math.max(0, ENGINE_RPM.findIndex((r, k) => k === ENGINE_RPM.length - 1 || eR < ENGINE_RPM[k + 1])));
      const a = ENGINE_RPM[idx], b = ENGINE_RPM[idx + 1], fr = clamp(Math.log(eR / a) / Math.log(b / a)), w0 = Math.cos(fr * Math.PI / 2), w1 = Math.sin(fr * Math.PI / 2);
      n.e.forEach((e, k) => { const w = k === idx ? w0 : k === idx + 1 ? w1 : 0; P(e.g.gain, w, 0.04); if (w > 0) e.s.playbackRate.setTargetAtTime(eR / ENGINE_RPM[k] * sk, now, 0.05); });
      if (tr.gear !== lastGear) { if (tr.gear > 0 && lastGear > 0) { shiftDuck = 1; voice('clunk', { gain: 0.35 * MIX.engine, pos: truckPos(0.6), out: cm > 0.5 ? n.cabIn : n.worldIn, mix: cm > 0.5 ? 0.6 : 1 }); } lastGear = tr.gear; }
      shiftDuck = Math.max(0, shiftDuck - rdt * 2 * 1.2);
      const eg = (0.5 + 0.5 * s01(700, 3200, eR)) * (0.65 + 0.45 * load) * (1 - 0.45 * shiftDuck) * MIX.engine * (loft ? 1.15 : 1);
      P(n.engPre.gain, eg, 0.06); PF(n.engLP.frequency, 1300 + 6000 * load + 800 * s01(700, 3500, eR), 0.1);
      boost += (clamp(load * s01(1000, 3000, eR) * grounded + (loft ? 0.3 : 0)) - boost) * Math.min(1, rdt / 0.38);
      if (lastTh - thr > 0.5 && boost > 0.35 && flutCool <= 0) { flutCool = 0.7; voice('flutter', { gain: 0.6 * boost * MIX.engine, pos: truckPos(1), out: cm > 0.5 ? n.cabIn : n.worldIn, mix: cm > 0.5 ? 0.8 : 1 }); }
      lastTh = thr; flutCool -= rdt * 2;
      PF(n.tbO.frequency, (1500 + 5200 * boost + 3 * (eR - 700) * 0.4) * sk, 0.1, 400, 12000); P(n.tbG.gain, 0.035 * Math.pow(boost, 1.3) * MIX.engine, 0.1); P(n.tbNG.gain, 0.05 * boost * MIX.engine, 0.1); PF(n.tbN.frequency, 2200 + 3200 * boost, 0.1);
      P(n.eng.cabG.gain, cm * MIX.cab, 0.05); P(n.eng.worldG.gain, 1 - cm, 0.05); P(n.ty.cabG.gain, cm * MIX.cab, 0.05); P(n.ty.worldG.gain, 1 - cm, 0.05); P(n.roof.cabG.gain, cm * MIX.cab, 0.05); P(n.roof.worldG.gain, (1 - cm) * 0.35, 0.05);
      const tp = truckPos(0.9), yaw = fin(tr.yaw), fx = Math.sin(yaw), fz = -Math.cos(yaw);
      for (const [pn, k, h] of [[n.eng.pan, 1.8, 0.9], [n.ty.pan, -0.2, 0.3], [n.roof.pan, 0, 1.9]]) { P(pn.positionX, tp.x + fx * k, 0.04); P(pn.positionY, tp.y - 0.9 + h, 0.04); P(pn.positionZ, tp.z + fz * k, 0.04); }
      // tyres by surface, speed and slip
      const road = tr.surface === 'road', field = tr.surface === 'field', slip = clamp(fin(tr.slip)), tm = MIX.tyre * grounded;
      const gs = s01(0.5, 25, sp), gv = Math.pow(gs, 0.8) * (road ? 1 - 0.5 * wet : field ? 0.12 : 0.45);
      P(n.gravel.g.gain, 0.5 * gv * tm, 0.1); n.gravel.s.playbackRate.setTargetAtTime((0.75 + sp / 38) * sk, now, 0.1);
      P(n.hiss.g.gain, 0.12 * s01(2, 35, sp) * (road ? 1 : 0.35) * tm, 0.1);
      P(n.mud.g.gain, 0.55 * s01(1, 16, sp) * wet * (road ? 0.65 : 1) * tm, 0.12); n.mud.s.playbackRate.setTargetAtTime((0.8 + sp / 45) * sk, now, 0.1);
      P(n.swish.g.gain, 0.5 * s01(1, 22, sp) * (field ? 1 : road ? 0.05 : 0.8) * tm, 0.12); n.swish.s.playbackRate.setTargetAtTime((0.8 + sp / 50) * sk, now, 0.12);
      P(n.scrub.g.gain, 0.4 * Math.pow(s01(0.35, 0.9, slip), 2) * s01(3, 15, sp) * tm, 0.06); PF(n.scrubBP.frequency, (1400 + 700 * slip + 150 * noise1(T * 5, 2)) * sk, 0.06);
      P(n.brake.g.gain, 0.45 * s01(1, 9, sp) * clamp(fin(tr.braking)) * (clamp(fin(tr.braking) - 0.4) > 0 ? 1 : 0) * tm, 0.06); n.brake.s.playbackRate.setTargetAtTime((0.9 + 0.9 * s01(18, 2, sp)) * sk, now, 0.1);
      P(n.ratG.gain, 0.75 * cm * (s01(3, 28, sp) * (road ? 0.45 : 0.95) + 0.25 * s01(30, 80, wsp)) * (grounded ? 1 : 0.2) * MIX.cab, 0.1);
      // stones off the tyres and suspension thuds
      if (grounded && !field) { stoneAcc += rdt * 2 * Math.max(0, sp - 5) * 0.16 * (1 - 0.5 * wet); while (stoneAcc > 1) { stoneAcc--; const w = tr.wheels?.[(Math.random() * 4) | 0]; voice('pingStone', { gain: (0.25 + 0.5 * Math.random()) * MIX.tyre, pos: w ? pt(w.pos.x, w.pos.y + 0.5, w.pos.z) : truckPos(0.5), rate: 0.85 + Math.random() * 0.4, out: cm > 0.5 ? n.cabIn : n.worldIn, mix: cm > 0.5 ? 0.7 : 1 }); } }
      tr.wheels?.forEach((w, k) => { const v = (fin(w.comp) - comp[k]) / Math.max(rdt * 2, 0.008); comp[k] = fin(w.comp); thudCool[k] -= rdt * 2; if (grounded && v > 2.1 && thudCool[k] <= 0 && sp > 2) { thudCool[k] = 0.2; voice('thudSusp', { gain: clamp(v / 7) * 0.8 * MIX.tyre, pos: pt(w.pos.x, w.pos.y + 0.3, w.pos.z), rate: 0.85 + Math.random() * 0.3, out: cm > 0.5 ? n.cabIn : n.worldIn, mix: cm > 0.5 ? 0.8 : 1 }); } });
    }

    // ---- precipitation
    if (heavy) {
      P(n.rfG.gain, 0.6 * Math.pow(rain, 0.9) * (1 - 0.2 * cm) * MIX.rain, 0.25); P(n.rhG.gain, 0.2 * rain * MIX.rain, 0.25);
      P(n.rrG.gain, 0.8 * Math.pow(rain, 1.1) * MIX.rain, 0.25); P(n.rrG2.gain, 0.4 * Math.pow(rain, 1.3) * MIX.rain, 0.25);
      P(n.hb1.gain, 0.8 * Math.pow(hail, 1.4) * MIX.hail, 0.2); P(n.hb2.gain, 0.65 * Math.pow(hail, 2.4) * MIX.hail, 0.2);
      hailBudget = Math.min(10, hailBudget + rdt * 40); hailAcc += rdt * 11 * hail * hail;
      while (hailAcc > 1 && hail > 0.05) { hailAcc--; const a = Math.random() * 6.28; voice(cockpitNow() && Math.random() < 0.3 ? 'hailGlass' : 'hailMetal', { gain: (0.3 + 0.5 * Math.random()) * MIX.hail * hail, pos: truckPos(1.2 + 0.7 * Math.random() + Math.sin(a) * 0.1), rate: 0.9 + Math.random() * 0.3, out: cm > 0.5 ? n.cabIn : n.worldIn, mix: cm > 0.5 ? 1 : 0.5 }); }
    }

    // ---- ear pressure pops as the barometer swings
    const pr = fin(tr.pressure, 970); if (lastP === null) lastP = pr; const dp = pr - lastP; lastP = pr; popCool -= rdt;
    if (dp < 0) popFall += -dp; else popRise += dp; if (rdt > 0 && Math.abs(dp / rdt) < 0.5) { popFall *= 0.98; popRise *= 0.98; }
    if (popCool <= 0 && (popFall > 2.6 || popRise > 3.6) && Math.abs(dp / Math.max(rdt, 1e-3)) > 0.6) { voice('earPop', { gain: 0.8 * MIX.lull, out: n.headIn, rate: popFall > popRise ? 0.95 : 1.15, prio: true }); popFall = popRise = 0; popCool = 1.1; earDuck = 1; }

    // ---- lull tones
    if (heavy) {
      P(n.tinG.gain, 0.0045 * Math.pow(lull, 1.4) * (0.85 + 0.15 * Math.sin(T * 1.7)), 0.3); n.tin[0].frequency.setTargetAtTime(5870 * (1 + 0.003 * noise1(T * 0.3, 1)), now, 0.4); n.tin[1].frequency.setTargetAtTime(6410 * (1 + 0.003 * noise1(T * 0.25, 2)), now, 0.4);
      P(n.hollowG.gain, 0.05 * lull, 0.4); P(n.hollowOG.gain, 0.03 * Math.pow(lull, 1.3), 0.4);
    }

    // ---- siren (cycle: rise, hold, fall, rest), downwind better than upwind, drifting on the breeze
    if (heavy) {
      sirenT += rdt; const C = 12 + 40 + 14 + 6, ph = sirenT % C; let f0 = 250, env = 0;
      if (ph < 12) { const u = ph / 12; f0 = 250 + 215 * (u * u * (3 - 2 * u)); env = s01(0, 5, ph); } else if (ph < 52) { f0 = 465 + 4 * Math.sin(ph * 0.4); env = 1; } else if (ph < 66) { const u = (ph - 52) / 14; f0 = 465 - 215 * u * u; env = 1 - s01(8, 14, ph - 52); }
      const sd = Math.hypot(cam3.x - SIREN.x, cam3.z - SIREN.z), sx = (cam3.x - SIREN.x) / Math.max(sd, 1), sz = (cam3.z - SIREN.z) / Math.max(sd, 1);
      const wa = noise1(T * 0.02, 41) * 1.1, wx = _wind.x * Math.cos(wa) - _wind.z * Math.sin(wa), wz = _wind.x * Math.sin(wa) + _wind.z * Math.cos(wa), down = (wx * sx + wz * sz) / Math.hypot(wx, wz);
      const drift = 0.3 + 0.9 * (0.5 + 0.5 * down), fl = 0.6 + 0.4 * (0.5 + 0.5 * noise1(T * 0.23, 9)) * (0.7 + 0.3 * noise1(T * 0.9, 10));
      const mask = (1 - 0.85 * s01(0.2, 0.7, p)) * (1 - 0.7 * s01(15, 55, air)), lv = 0.14 * drift * fl * mask * Math.pow(2500 / Math.max(sd, 700), 0.8) * MIX.siren * env;
      const rotA = T * 1.04, rotB = T * 1.075 + 1.3, amA = 0.55 + 0.45 * Math.cos(rotA), amB = 0.55 + 0.45 * Math.cos(rotB), skf = sk;
      P(n.sirOut.gain, lv, 0.3); PF(n.sirLP.frequency, (700 + 1300 * clamp(1 - sd / 6000)) * (0.6 + 0.4 * sk), 0.3);
      n.sirO[0].frequency.setTargetAtTime(f0 * skf, now, 0.06); n.sirO[1].frequency.setTargetAtTime(f0 * 1.1892 * skf, now, 0.06); n.sirO[2].frequency.setTargetAtTime(f0 * 2 * skf, now, 0.06);
      n.sirO[0].detune.setTargetAtTime(11 * Math.sin(rotA), now, 0.05); n.sirO[1].detune.setTargetAtTime(11 * Math.sin(rotB), now, 0.05);
      P(n.sirG[0].gain, 0.5 * amA, 0.05); P(n.sirG[1].gain, 0.45 * amB, 0.05); P(n.sirG[2].gain, 0.12 * amA, 0.05);
    }

    // ---- wipers (cab): derive from ctx.wiper unless events are driving them
    const wp = ctx.wiper;
    if (wp && wp.on && now - evWiper > 1.5) {
      const da = fin(wp.angle) - wipeA; wipeA = fin(wp.angle); wipeT += rdt;
      if (Math.abs(da) > 1e-4) { const dir = Math.sign(da); if (dir !== wipeDir) { if (wipeDir !== 0) { wipeDur = clamp(wipeT, 0.25, 1.6); wipeCue(dir, wipeDur); } wipeDir = dir; wipeT = 0; } }
    }
    // ---- CB radio murmur, now and then, only when the cab is quiet enough to hear it
    cbT -= rdt; if (cbT <= 0) { scheduleCb(20 + Math.random() * 35); if (cm > 0.7 && gm?.state === 'drive' && wsp < 40 && lull < 0.3) voice('cbVoice', { gain: 0.16 * MIX.cab, out: n.cabIn, rate: 0.97 + Math.random() * 0.06 }); }
    // ---- metal groans while tumbling
    if (lofted) { lastGroan -= rdt; if (lastGroan <= 0) { lastGroan = 1 + Math.random() * 1.4; groanNow(0.5 + Math.random() * 0.3); if (Math.random() < 0.5) voice('metalHit', { gain: 0.5 * MIX.debris, out: n.headIn, rate: 0.6 + Math.random() * 0.3, prio: true }); } }
  }

  const api = {
    update, reset, mix: MIX, tap: () => n?.tap, ctx: () => ac, nodes: () => n, stats: () => ({ ...stat, state: ac?.state, built, buffers: Object.keys(bufs).length, queue: queue.length }),
    start: ensureStarted, voice, bufs, get cm() { return cm; }, get lullS() { return lullS; },
    // Direct level read-out for tests: the instantaneous computed vortex proximity and drive values.
    isBuilt: () => built, test: { setSirenT: (v) => { sirenT = v; } },
  };
  return api;
}

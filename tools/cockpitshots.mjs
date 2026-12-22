// Cockpit study shots: node tools/cockpitshots.mjs <outDir> [names|all] [--url ...] [--q high] [--seq n] [--dt 0.0167] [--js "..."] [--steps n]
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
const a = process.argv.slice(2), o = { q: 'high', url: 'http://localhost:5183/', seq: 12, js: '', w: 1920, h: 1080 }, pos = [];
for (let i = 0; i < a.length; i++) a[i].startsWith('--') ? (o[a[i].slice(2)] = a[++i]) : pos.push(a[i]);
const [out = 'shots/cockpit/x', names = 'dry,light,heavy,accept'] = pos; mkdirSync(out, { recursive: true });
// place the truck where the storm rains this hard, on the side the camera looks toward the vortex from
const PRE = () => { globalThis.__at = (want, yawOff = 0.25, speed = 24, steps = 220) => { const { ctx } = __TI, s = ctx.storm; ctx.game.drive(); let best = null;
  for (let x = -1400; x <= 900; x += 20) for (let z = -2200; z <= 1200; z += 20) { const d = Math.hypot(x, z); if (d < 620 || d > 1500) continue; const r = s.rainAt(s.x + x, s.z + z), e = Math.abs(r - want) * 4 + Math.abs(d - 900) / 3000; if (!best || e < best.e) best = { e, x: s.x + x, z: s.z + z, r }; }
  const yaw = Math.atan2(s.x - best.x, -(s.z - best.z)) + yawOff; __TI.truck(best.x, best.z, yaw, speed); ctx.rig.set('cockpit'); ctx.input.virtual = { t: 0.5, b: 0, s: 0, h: 0, d: 0 }; __TI.step(steps); return best; }; };
const S = {
  dry: () => { const { ctx } = __TI; ctx.game.drive(); ctx.rig.set('cockpit'); ctx.input.virtual = { t: 0.5, b: 0, s: 0, h: 0, d: 0 }; __TI.step(120); },
  sun: () => { const { ctx } = __TI; ctx.game.drive(); __TI.truck(1.9, 430, -1.15, 6); ctx.rig.set('cockpit'); ctx.input.virtual = { t: 0.2, b: 0, s: 0, h: 0, d: 0 }; __TI.step(60); },
  light: () => __at(0.18), medium: () => __at(0.4), heavy: () => __at(0.9),
  accept: () => { const { ctx } = __TI; ctx.game.drive(); const s = ctx.storm; __TI.truck(s.x - 380, s.z - 1080, 2.75, 24); ctx.rig.set('cockpit'); ctx.input.virtual = { t: 0.55, b: 0, s: 0, h: 0, d: 0 }; __TI.step(200); },
  seq: () => __at(0.6), seqlight: () => __at(0.12), seqheavy: () => __at(0.95),
  crack: () => { const r = __at(0.4); __ctx.events.emit('crash', { x: 0, z: 0, speed: 16 }); __ctx.events.emit('hailHit', {}); __TI.step(20); return r; },
  slam: () => { const r = __at(0.4); __ctx.events.emit('truckSlam', { pos: __ctx.truck.pos, speed: 12 }); __TI.step(40); return r; },
  down: () => { __at(0.18); __ctx.input.lookY = 0; __ctx.input.virtual = { t: 0.5, b: 0, s: 0, h: 0, d: 0 }; for (let i = 0; i < 30; i++) { __ctx.input.lookY = -0.42; __ctx.input.lookX = 0.1; __TI.step(1); } },
  up: () => { __at(0.18); for (let i = 0; i < 30; i++) { __ctx.input.lookY = 0.22; __ctx.input.lookX = 0.15; __TI.step(1); } },
  right: () => { __at(0.18); for (let i = 0; i < 30; i++) { __ctx.input.lookY = -0.16; __ctx.input.lookX = 0.55; __TI.step(1); } },
  left: () => { __at(0.18); for (let i = 0; i < 30; i++) { __ctx.input.lookY = -0.12; __ctx.input.lookX = -0.55; __TI.step(1); } },
  chase: () => { __at(0.6); __ctx.rig.set('chase'); __TI.step(60); }, orbit: () => { __at(0.6); __ctx.rig.toggleOrbit(); __TI.step(60); },
};
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 300000, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', `--window-size=${o.w},${o.h}`] });
for (const name of names === 'all' ? Object.keys(S) : names.split(',')) {
  const p = await b.newPage(); await p.setViewport({ width: +o.w, height: +o.h, deviceScaleFactor: 1 }); const errs = new Set();
  p.on('console', (m) => { if (m.type() === 'info') console.log(m.text()); if (m.type() === 'error') errs.add(m.text().slice(0, 1800)); }); p.on('pageerror', (e) => errs.add(String(e.stack || e).slice(0, 900)));
  await p.goto(`${o.url}?manual=1&fixed=1&q=${o.q}`, { waitUntil: 'load', timeout: 120000 }); await p.evaluate(() => __TI.ready); await p.evaluate(PRE);
  const n0 = await p.evaluate(() => __TI.stats().programs);
  if (o.js) await p.evaluate(o.js);
  const r = await p.evaluate(S[name]); if (o.hud !== '1') await p.evaluate(() => { document.getElementById('hud').style.display = 'none'; });
  if (name.startsWith('seq')) { // run on to the start of a stroke, then save every frame
    await p.evaluate(() => { let n = 0; while (!(__ctx.wiper.on && __ctx.wiper.phase > 0.02 && __ctx.wiper.phase < 0.06) && n++ < 600) __TI.step(1); });
    for (let i = 0; i < +o.seq; i++) { await p.screenshot({ path: `${out}/${name}_${String(i).padStart(2, '0')}.png` }); await p.evaluate((k) => __TI.step(k), +(o.every || 2)); }
  } else await p.screenshot({ path: `${out}/${name}.png` });
  console.log(name, JSON.stringify(await p.evaluate((n0) => ({ rain: +__ctx.truck.rain.toFixed(2), wiper: +__ctx.wiper.angle.toFixed(2), newPrograms: __TI.stats().programs - n0, ...__TI.stats() }), n0)), errs.size ? [...errs].join('\n') : 'no errors');
  await p.close();
}
await Promise.race([b.close(), new Promise((r) => setTimeout(r, 4000))]); process.exit(0);

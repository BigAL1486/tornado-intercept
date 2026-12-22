// The acceptance shots, rendered through the real game loop.
//   node tools/keyshots.mjs [outDir] [high|ultra] [url] [only,shot,names]
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
const [out = 'shots/key', q = 'high', url = 'http://localhost:5183/', pick = ''] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const SHOTS = {
  // 1: exactly what a player sees on load
  opening: () => { __TI.step(100); },
  // 2: first person in the rain core with the radar visible
  cockpit: () => { const { ctx } = __TI; ctx.game.drive(); const s = ctx.storm; __TI.truck(s.x - 380, s.z - 1080, 2.75, 24); ctx.rig.set('cockpit'); ctx.input.virtual = { t: 0.55, b: 0, s: 0, h: 0, d: 0 }; __TI.step(200); },
  // 3: the vortex edge taking the red barn beside the start road
  barn: () => { const { ctx } = __TI; ctx.game.drive(); const f = ctx.layout.FARMS[2]; __TI.storm(f.x - ctx.layout.trackR(f.x) * 3.4); ctx.freeze = false; __TI.truck(1.9, f.z + 420, 0, 0); ctx.input.virtual = { t: 0, b: 1, s: 0, h: 0, d: 0 };
    // let the vortex walk in naturally and stop the clock once the barn is this far gone
    let B = null; for (const S of ctx.farms.structs) if (S.kind === 'barn' && (!B || Math.hypot(S.x - f.x, S.z - f.z) < Math.hypot(B.x - f.x, B.z - f.z))) B = S;
    const want = globalThis.__barnFrac || 0.36; ctx.events.emit('toggleHud');
    __TI.free([B.x - 24, ctx.layout.terrainHeight(B.x - 24, B.z + 1) + 1.5, B.z + 1], [B.x + 6, B.gy + 9.5, B.z - 1.5], 62);
    let n = 0; while (B.failed / B.n < want && n < 4000) { __TI.sim(6); n += 6; } __TI.step(14); console.info('barn', n, B.failed / B.n, ctx.storm.dist(B.x, B.z) / ctx.storm.R); },
  // 4: a flash inside the funnel from close range
  core: () => { const { ctx } = __TI; ctx.game.drive(); const s = ctx.storm; const x = s.x + 330, z = s.z + 470; __TI.truck(x, z, -0.55, 0); ctx.input.virtual = { t: 0, b: 1, s: 0, h: 0, d: 0 }; __TI.step(90);
    if (ctx.lightning?.strike) ctx.lightning.strike({ x: s.x, z: s.z, kind: 'core' }); else ctx.U.uFlash.value[0].set(s.x, 260, s.z, 5); __TI.step(3); },
  chase: () => { const { ctx } = __TI; ctx.game.drive(); __TI.truck(1.9, 300, 0, 34); ctx.input.virtual = { t: 1, b: 0, s: 0, h: 0, d: 0 }; __TI.step(150); },
  orbit: () => { const { ctx } = __TI; ctx.game.drive(); __TI.truck(1.9, 60, 0, 30); ctx.input.virtual = { t: 0.8, b: 0, s: 0, h: 0, d: 0 }; __TI.step(60); ctx.rig.toggleOrbit(); __TI.step(120); },
  loft: () => { const { ctx } = __TI; ctx.game.drive(); const s = ctx.storm; __TI.truck(s.x + s.R * 1.32, s.z + 40, 0, 10); __TI.step(150); },
};
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 300000, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1920,1080'] });
for (const [name, fn] of Object.entries(SHOTS)) {
  if (pick && !pick.split(',').includes(name)) continue;
  const p = await b.newPage(); await p.setViewport({ width: 1920, height: 1080 }); const errs = new Set();
  p.on('console', (m) => { if (m.type() === 'info') console.log(m.text()); if (m.type() === 'error') errs.add(m.text().slice(0, 600)); }); p.on('pageerror', (e) => errs.add(String(e.stack || e).slice(0, 600)));
  await p.goto(`${url}?manual=1&fixed=1&q=${q}${process.env.SKIP ? `&skip=${process.env.SKIP}` : ''}`, { waitUntil: 'load', timeout: 120000 }); await p.evaluate(() => __TI.ready);
  if (process.env.BARN) await p.evaluate((n) => { globalThis.__barnFrac = n; }, +process.env.BARN);
  await p.evaluate(fn); await p.screenshot({ path: `${out}/${name}.png` });
  console.log(name, JSON.stringify(await p.evaluate(() => { const t = __ctx.truck; return { state: __ctx.game.state, rain: +t.rain.toFixed(2), windMph: Math.round(t.windSpeed * 2.237), dist: Math.round(__ctx.storm.dist(t.pos.x, t.pos.z)), ...__TI.stats() }; })), errs.size ? [...errs] : 'no errors');
  await p.close();
}
await b.close();

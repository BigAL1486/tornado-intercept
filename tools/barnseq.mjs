// The red barn by the start road through its whole destruction, seen from the acceptance camera or another one.
//   node tools/barnseq.mjs <outDir> [url] [--every 0.5] [--n 16] [--burst 8 --burstAt 4] [--cam key|side|front|lee|far] [--from 0.03] [--q high] [--extra 0]
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
const a = process.argv.slice(2), o = { every: 0.5, n: 16, burst: 0, burstAt: 4, cam: 'key', from: 0.03, q: 'high', extra: 0, p: '' }, pos = [];
for (let i = 0; i < a.length; i++) a[i].startsWith('--') ? (o[a[i].slice(2)] = a[++i]) : pos.push(a[i]);
const [out = 'shots/seq', url = 'http://localhost:5183/'] = pos; mkdirSync(out, { recursive: true });
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 600000, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1920,1080'] });
const p = await b.newPage(); await p.setViewport({ width: 1920, height: 1080 }); const errs = new Set();
p.on('console', (m) => { if (m.type() === 'info') console.log(m.text()); if (m.type() === 'error') errs.add(m.text().slice(0, 900)); }); p.on('pageerror', (e) => errs.add(String(e.stack || e).slice(0, 900)));
await p.goto(`${url}?manual=1&fixed=1&q=${o.q}&${o.p}`, { waitUntil: 'load', timeout: 120000 }); await p.evaluate(() => __TI.ready);
await p.evaluate((o) => { const { ctx } = __TI; ctx.game.drive(); const f = ctx.layout.FARMS[2];
  __TI.storm(f.x - ctx.layout.trackR(f.x) * 3.4); __TI.truck(1.9, f.z + 420, 0, 0); ctx.input.virtual = { t: 0, b: 1, s: 0, h: 0, d: 0 };
  let B = null; for (const S of ctx.farms.structs) if (S.kind === 'barn' && (!B || Math.hypot(S.x - f.x, S.z - f.z) < Math.hypot(B.x - f.x, B.z - f.z))) B = S;
  window.B = B; document.getElementById('hud').style.display = 'none'; const T = ctx.layout.terrainHeight, at = (x, z, h) => [x, T(x, z) + h, z];
  const C = { key: [at(B.x - 24, B.z + 1, 1.5), [B.x + 6, B.gy + 9.5, B.z - 1.5], 62], side: [at(B.x + 4, B.z + 30, 1.7), [B.x + 2, B.gy + 6, B.z], 58], front: [at(B.x - 34, B.z + 16, 2), [B.x, B.gy + 6, B.z], 50],
    lee: [at(B.x + 26, B.z + 22, 1.7), [B.x + 2, B.gy + 4.5, B.z - 2], 58], far: [at(1.9, B.z + 150, 2.4), [B.x, B.gy + 9, B.z], 30], close: [at(B.x - 15, B.z + 9, 1.6), [B.x - 2, B.gy + 5, B.z - 2], 60] }[o.cam];
  __TI.free(C[0], C[1], C[2]); let n = 0; while (B.failed / B.n < +o.from && n < 5000) { __TI.sim(3); n += 3; } window.T0 = ctx.time.now; __TI.step(4); }, o);
const info = () => p.evaluate(() => `t ${(__ctx.time.now - T0).toFixed(2)}  failed ${(B.failed / B.n).toFixed(3)}  dist/R ${(__ctx.storm.dist(B.x, B.z) / __ctx.storm.R).toFixed(2)}  bodies ${__ctx.debris.bodyCount()}  collapse ${B.lean?.toFixed?.(2) ?? '-'}`);
const every = +o.every, nB = +o.burst; let t = 0;
for (let i = 0; i < +o.n; i++) {
  await p.screenshot({ path: `${out}/s${String(i).padStart(2, '0')}.png` }); console.log(i, await info());
  if (nB && t >= +o.burstAt && t < +o.burstAt + every) for (let k = 0; k < nB; k++) { await p.evaluate(() => __TI.step(1)); await p.screenshot({ path: `${out}/b${k}.png` }); }
  // run up to the next sample without drawing, then a few drawn frames so temporal effects settle
  await p.evaluate((k) => { __TI.sim(Math.max(1, k - 4)); __TI.step(4); }, Math.round(every * 60)); t += every;
}
if (+o.extra) { await p.evaluate((k) => { __TI.sim(k); __TI.step(8); }, Math.round(+o.extra * 60)); await p.screenshot({ path: `${out}/after.png` }); console.log('after', await info()); }
if (errs.size) console.log('ERRORS\n' + [...errs].join('\n---\n')); await b.close();

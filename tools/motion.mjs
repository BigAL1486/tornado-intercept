// Moving-camera check: drives a free camera up the road while panning, and saves the last frames of the move.
//   node tools/motion.mjs <outDir> [--n 6] [--warm 30] [--pan 0.35 deg/frame] [--v 0.5 m/frame] [--q high] [--p "only=..."] [--url ...]
import puppeteer from 'puppeteer-core'; import { mkdirSync } from 'node:fs';
const a = process.argv.slice(2), o = { q: 'high', p: '', url: 'http://localhost:5183/', n: 6, warm: 30, pan: 0.35, v: 0.5, x: 1.9, up: 1.7 }, out = a[0]; for (let i = 1; i < a.length; i += 2) o[a[i].slice(2)] = a[i + 1];
mkdirSync(out, { recursive: true });
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 300000, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1920,1080'] });
const p = await b.newPage(); await p.setViewport({ width: 1920, height: 1080 });
await p.goto(`${o.url}?manual=1&fixed=1&q=${o.q}&${o.p}`, { waitUntil: 'load' }); await p.evaluate(() => __TI.ready);
await p.evaluate((o) => { document.getElementById('hud').style.display = 'none'; __TI.truck(1.9, 2700, 0, 0); let i = 0; const T = __TI.ctx.layout.terrainHeight, cam = [0, 0, 0], look = [0, 0, 0];
  __TI.free(cam, look, 58); window.__mv = () => { const z = 440 - i * +o.v, y = T(+o.x, z) + +o.up, an = (-62 + i * +o.pan) * Math.PI / 180; i++; cam[0] = +o.x; cam[1] = y; cam[2] = z; look[0] = +o.x + Math.sin(an) * 100; look[1] = y + 14; look[2] = z - Math.cos(an) * 100; __TI.step(1); }; }, o);
for (let i = 0; i < +o.warm; i++) await p.evaluate(() => __mv());
for (let i = 0; i < +o.n; i++) { await p.evaluate(() => __mv()); await p.screenshot({ path: `${out}/m${i}.png` }); }
await b.close();

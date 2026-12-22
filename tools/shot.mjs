// Render frames of the running dev server (npm run dev) in headless Chrome on the real GPU.
//   node tools/shot.mjs --out shots/a.png [--q "only=terrain,grass&q=high"] [--js "__TI.free([0,3,500],[0,40,-600])"]
//                       [--steps 60] [--w 1920 --h 1080] [--url http://localhost:5183/] [--time]
// --js runs before stepping; use several "--js" and "--out" pairs to take several shots from one page load:
//   --js A --steps 60 --out a.png --js B --steps 30 --out b.png
// --time prints GPU-bound frame time (gl.finish after each frame) over 60 frames.
import puppeteer from 'puppeteer-core';
const a = process.argv.slice(2), jobs = []; let cur = { js: '', steps: 30 }; const o = { w: 1920, h: 1080, q: '', url: 'http://localhost:5183/' };
for (let i = 0; i < a.length; i++) {
  const k = a[i].replace(/^--/, '');
  if (k === 'time') o.time = true; else if (k === 'js') cur.js += a[++i] + ';'; else if (k === 'steps') cur.steps = +a[++i];
  else if (k === 'out') { cur.out = a[++i]; jobs.push(cur); cur = { js: '', steps: cur.steps }; } else o[k] = a[++i];
}
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 240000, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', `--window-size=${o.w},${o.h}`] });
const p = await b.newPage(); await p.setViewport({ width: +o.w, height: +o.h, deviceScaleFactor: 1 });
const seen = new Map();
const log = (s) => { const n = (seen.get(s) || 0) + 1; seen.set(s, n); if (n === 1) console.log(s.slice(0, 2500)); };
p.on('console', (m) => { if (['error', 'warn', 'warning'].includes(m.type()) || m.text().startsWith('>')) log(`[${m.type()}] ${m.text()}`); });
p.on('pageerror', (e) => log(`[pageerror] ${e.message}\n${e.stack || ''}`));
await p.goto(`${o.url}?manual=1&fixed=1&${o.q}`, { waitUntil: 'load', timeout: 120000 });
await p.evaluate(() => window.__TI.ready);
for (const j of jobs) {
  const r = await p.evaluate(async (js, n) => { let v; if (js) v = await (0, eval)(`(async()=>{${js}})()`); window.__TI.step(n); return v; }, j.js, j.steps);
  if (r !== undefined) console.log('>', JSON.stringify(r));
  await p.screenshot({ path: j.out }); console.log('saved', j.out);
}
if (o.time) console.log('frame ms / stats', await p.evaluate(() => { const g = window.__ctx.renderer.getContext(), px = new Uint8Array(4), t = []; for (let i = 0; i < 60; i++) { const s = performance.now(); window.__TI.step(1); g.bindFramebuffer(g.READ_FRAMEBUFFER, null); g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px); t.push(performance.now() - s); } t.sort((x, y) => x - y); return { median: +t[30].toFixed(2), p95: +t[57].toFixed(2), ...window.__TI.stats() }; }));
await b.close();

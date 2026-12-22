// CPU cost per system and whole-frame GPU cost: node tools/profile.mjs [url] [q]
import puppeteer from 'puppeteer-core';
const [url = 'http://localhost:5183/', q = 'high'] = process.argv.slice(2);
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 300000, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1920,1080'] });
const p = await b.newPage(); await p.setViewport({ width: 1920, height: 1080 });
await p.goto(`${url}?manual=1&fixed=1&q=${q}`, { waitUntil: 'load' }); await p.evaluate(() => __TI.ready);
console.log(await p.evaluate(async () => {
  const { ctx } = __TI, T = {}; ctx.game.drive(); __TI.truck(1.9, 300, 0, 30); ctx.input.virtual = { t: 1, b: 0, s: 0, h: 0, d: 0 };
  const wrap = (o, k, n) => { const f = o[k].bind(o); o[k] = (...a) => { const t = performance.now(), r = f(...a); T[n] = (T[n] || 0) + performance.now() - t; return r; }; };
  for (const s of ctx.order) if (s.update) wrap(s, 'update', s._name); wrap(ctx.truck, 'update', 'physics'); wrap(ctx.pipeline, 'render', 'render(JS)'); wrap(ctx.volumetrics, 'renderEnv', 'env');
  const scenes = async (label) => { for (const k in T) delete T[k]; __TI.step(30); for (const k in T) delete T[k]; const gl = ctx.renderer.getContext(), px = new Uint8Array(4); const N = 120; let js = 0, all = [];
    for (let i = 0; i < N; i++) { const t = performance.now(); __TI.step(1); const m = performance.now(); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); js += m - t; all.push(performance.now() - t); if (i % 20 === 0) await new Promise((r) => setTimeout(r)); }
    all.sort((a, b) => a - b); return `${label}: js ${(js / N).toFixed(2)} ms, frame p10 ${all[12].toFixed(1)} p50 ${all[60].toFixed(1)} p95 ${all[114].toFixed(1)} ms | ` + Object.entries(T).sort((a, b) => b[1] - a[1]).slice(0, 9).map(([k, v]) => `${k} ${(v / N).toFixed(2)}`).join(', '); };
  const out = [await scenes('road')]; ctx.rig.set('cockpit'); out.push(await scenes('cockpit')); ctx.rig.set('chase');
  const s = ctx.storm; __TI.truck(s.x + s.R * 1.9, s.z + 60, 0, 8); out.push(await scenes('near vortex')); return out.join('\n');
}));
await b.close();

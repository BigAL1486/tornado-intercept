// Frame time with only sky and terrain, at several views (second fastest of 70 frames, waiting for the GPU each frame).
//   node tools/marchtime.mjs [high|ultra]
import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 300000, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1920,1080'] });
const p = await b.newPage(); await p.setViewport({ width: 1920, height: 1080 });
await p.goto(`http://localhost:5183/?manual=1&fixed=1&q=${process.argv[2] || 'high'}&only=volumetrics,terrain`, { waitUntil: 'load' }); await p.evaluate(() => __TI.ready);
console.log(JSON.stringify(await p.evaluate(() => { const { ctx } = __TI, T = ctx.layout.terrainHeight, g = ctx.renderer.getContext(), px = new Uint8Array(4), R = {}; 
  const views = { tor: [[1.9, 430], [-190, 95, -260], 52], skyW: [[1.9, 430], [-900, 170, 150], 62], skyE: [[1.9, 430], [700, 170, -100], 62], up: [[1.9, 430], [-260, 520, -60], 74], field: [[-15, 420], [-250, -10, 160], 50] };
  const fin = () => { g.bindFramebuffer(g.READ_FRAMEBUFFER, null); g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px); };
  for (const [n, [a, l, f]] of Object.entries(views)) { const y = T(a[0], a[1]) + 1.8; __TI.free([a[0], y, a[1]], [l[0], y + l[1], l[2]], f); __TI.step(4); fin(); const t = [];
    for (let i = 0; i < 70; i++) { const s = performance.now(); __TI.step(1); fin(); t.push(performance.now() - s); } t.sort((x, y) => x - y); R[n] = +t[1].toFixed(2); }
  return R; }))); await b.close();

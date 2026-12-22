// Finds geometry that is inside out: triangles whose corner order disagrees with their own vertex normals.
//   node tools/winding.mjs [url]     lists every front-sided mesh where more than 4% of the area is reversed
import puppeteer from 'puppeteer-core';
const url = process.argv[2] || 'http://localhost:5183/';
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 300000, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1280,720'] });
const p = await b.newPage(); await p.setViewport({ width: 1280, height: 720 });
await p.goto(`${url}?manual=1&fixed=1`, { waitUntil: 'load' }); await p.evaluate(() => __TI.ready);
const out = await p.evaluate(() => {
  const res = [], seen = new Set();
  __ctx.scene.traverse((o) => {
    if (!o.isMesh || seen.has(o.geometry)) return; seen.add(o.geometry);
    const g = o.geometry, P = g.attributes.position, N = g.attributes.normal, I = g.index; if (!P || !N || P.itemSize < 3) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material], n = I ? I.count : P.count; let bad = 0, all = 0;
    const v = (A, i) => [A.getX(i), A.getY(i), A.getZ(i)];
    for (let i = 0; i + 2 < n; i += 3) {
      const t = [0, 1, 2].map((k) => (I ? I.getX(i + k) : i + k)), a = v(P, t[0]), b = v(P, t[1]), c = v(P, t[2]);
      const e = b.map((x, k) => x - a[k]), f = c.map((x, k) => x - a[k]), cr = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], ar = Math.hypot(...cr); if (!(ar > 1e-12)) continue;
      const m = [0, 1, 2].map((k) => t.reduce((s, q) => s + (k === 0 ? N.getX(q) : k === 1 ? N.getY(q) : N.getZ(q)), 0)); all += ar; if (cr[0] * m[0] + cr[1] * m[1] + cr[2] * m[2] < 0) bad += ar;
    }
    const flip = o.matrixWorld.determinant() < 0 ? ' (mirrored matrix)' : '';
    if (all > 0 && bad / all > 0.04 && mats.some((m) => m.side === 0)) res.push(`${(100 * bad / all).toFixed(0)}%  ${o.name || o.parent?.name || '?'}  ${mats.map((m) => m.name || m.customProgramCacheKey?.().slice(0, 40)).join('/')}  tris ${n / 3}${flip}`);
  });
  return [...res, `${seen.size} geometries checked`];
});
console.log(out.join('\n')); await b.close();

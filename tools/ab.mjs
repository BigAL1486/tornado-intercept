// A/B frame cost: node tools/ab.mjs "<extra params for B>" [q] [url]. Same view, interleaved, so that other load on the GPU hits both alike.
import puppeteer from 'puppeteer-core';
const [extra = '', q = 'high', url = 'http://localhost:5183/'] = process.argv.slice(2);
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 300000, args: ['--use-angle=metal', '--enable-gpu'] });
const open = async (more) => { const p = await b.newPage(); await p.setViewport({ width: 1920, height: 1080 }); await p.goto(`${url}?manual=1&fixed=1&q=${q}&${more}`, { waitUntil: 'load' }); await p.evaluate(() => __TI.ready); return p; };
const A = await open(''), B = await open(extra);
const time = async (p) => { await p.bringToFront(); return p.evaluate(() => {
  const gl = __ctx.renderer.getContext(), px = new Uint8Array(4), o = []; __TI.step(10);
  for (let i = 0; i < 14; i++) { const t = performance.now(); __TI.step(8);   // eight at a time: waiting for each frame alone lets the GPU idle and reads 5 ms high
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); o.push((performance.now() - t) / 8); }
  return o.sort((x, y) => x - y)[4]; }); };
const a = [], c = []; for (let i = 0; i < 6; i++) { a.push(await time(A)); c.push(await time(B)); }
const f = (l) => l.map((x) => x.toFixed(1)).join(' ') + '  best ' + Math.min(...l).toFixed(1);
console.log(`now: ${f(a)}\nwith ${extra}: ${f(c)}`); await b.close();

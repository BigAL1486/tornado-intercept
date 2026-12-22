// Longest frames around each camera change, in real time: node tools/hitch.mjs [url] [high|ultra]
// A first-use shader compile shows up here as one long frame that later presses of the same key do not repeat.
import puppeteer from 'puppeteer-core';
const [url = 'http://localhost:5183/', q = 'high'] = process.argv.slice(2);
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 120000, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1920,1080'] });
const p = await b.newPage(); await p.setViewport({ width: 1920, height: 1080 });
await p.goto(`${url}?q=${q}&fixed=1`, { waitUntil: 'load' }); await p.evaluate(() => __TI.ready);
await p.evaluate(() => { window.F = []; let t = performance.now(); const f = (n) => { F.push(n - t); t = n; requestAnimationFrame(f); }; requestAnimationFrame(f); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), progs = () => p.evaluate(() => __ctx.renderer.info.programs.length);
const run = async (label, key) => { const p0 = await progs(); await p.evaluate(() => { F.length = 0; }); if (key) { await p.keyboard.down(key); await wait(50); await p.keyboard.up(key); } await wait(1500);
  const f = await p.evaluate(() => F.slice()), s = f.slice().sort((a, b) => b - a); console.log(label.padEnd(26), 'longest', s.slice(0, 3).map((x) => x.toFixed(0)).join(' '), 'ms   median', s[s.length >> 1].toFixed(1), '  new programs', (await progs()) - p0); };
await p.keyboard.down('KeyW'); await wait(2500);
await run('driving'); await run('C to cockpit, first time', 'KeyC'); await run('C to chase', 'KeyC'); await run('C to cockpit, again', 'KeyC'); await run('C to chase, again', 'KeyC'); await run('O to orbit, first time', 'KeyO'); await run('O back', 'KeyO');
await b.close();

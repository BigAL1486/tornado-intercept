// Fixed inspection views without the HUD, for comparing with reference photos and for spotting flicker.
//   node tools/views.mjs <outDir> [names|all] [--q high|ultra] [--p "only=terrain"] [--seq 6] [--steps 40] [--look "x,y,z,w"] [--url ...] [--w 1920 --h 1080]
// --seq n saves n consecutive frames (name_0.png ...) so frame-to-frame change can be measured.
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
const a = process.argv.slice(2), o = { q: 'high', p: '', url: 'http://localhost:5183/', steps: 40, seq: 0, w: 1920, h: 1080, js: '' }, pos = [];
for (let i = 0; i < a.length; i++) a[i].startsWith('--') ? (o[a[i].slice(2)] = a[++i]) : pos.push(a[i]);
const [out = 'shots/views', names = 'all'] = pos; mkdirSync(out, { recursive: true });
// eye height and look are relative to the ground under the camera; d = distance from the vortex along a bearing from it
const V = {
  tor: { at: [1.9, 430], up: 1.8, to: [-190, 95, -260], fov: 52 },
  skyW: { at: [1.9, 430], up: 1.8, to: [-900, 170, 150], fov: 62 },
  skyN: { at: [1.9, 430], up: 1.8, to: [60, 260, -400], fov: 70 },
  skyE: { at: [1.9, 430], up: 1.8, to: [700, 170, -100], fov: 62 },
  up: { at: [1.9, 430], up: 1.8, to: [-260, 520, -60], fov: 74 },
  wide: { at: [900, 1500], up: 14, to: [-300, 420, -200], fov: 60 },
  far: { at: [2600, 2300], up: 6, to: [-300, 560, -100], fov: 55 },
  close: { vort: [300, 330], up: 2, to: null, fov: 62 },
  mid: { vort: [760, 760], up: 2, to: null, fov: 58 },
  north: { vort: [500, -900], up: 2, to: null, fov: 62 },
  foot: { vort: [420, 420], up: 2, to: 'foot', fov: 38 },
  wheat: { at: [-14, 420], up: 1.5, to: [-300, 1, 60], fov: 50 },
  field: { at: [-15, 420], up: 5.5, to: [-250, -10, 160], fov: 50 },
  ditch: { at: [-3, 432], up: 1.6, to: [-16, -0.6, 412], fov: 55 },
  road: { at: [1.9, 460], up: 1.5, to: [1.9, -1.0, 380], fov: 50 },
  // vegetation study views
  corn: { at: [3, 430], up: 1.7, to: [60, -1.2, 395], fov: 50 },          // from the road at the corn wall
  cornEdge: { at: [10.5, 420], up: 1.5, to: [20, -0.4, 410], fov: 55 },   // two metres from the outer row
  cornIn: { at: [30.2, 400], up: 1.6, to: [30.4, -0.3, 360], fov: 60 },   // standing between two rows
  cornNear: { at: [11.4, 420], up: 1.25, to: [13.2, -0.35, 417.6], fov: 50 },  // a few plants, close
  cornRowN: { at: [9.6, 398], up: 1.3, to: [40, -0.7, 397.6], fov: 50 },        // square on to the ends of the rows
  cornSun: { at: [60, 420], up: 1.8, to: [-300, 4, 300], fov: 58 },             // inside the field, into the sun and the storm
  corn20: { at: [30.2, 400], up: 2.6, to: [40, -0.8, 380], fov: 30 },           // the changes of detail level at 7 and 21 m
  t60: { vort: [700, 900], up: 2, to: null, fov: 58 },                         // use with --js "__ctx.game.drive();while(__ctx.storm.t<60)__TI.sim(2)"
  t60low: { vort: [700, 900], up: 1.8, to: 'foot', fov: 40 },
  cornUp: { at: [10, 430], up: 25, to: [120, -30, 330], fov: 50 },        // 25 m up
  cornRow: { at: [1.9, 440], up: 1.6, to: [40, 0, 300], fov: 45 },        // rows in perspective from the road
  wheatEdge: { at: [-10.5, 425], up: 1.3, to: [-22, -0.5, 415], fov: 50 },// the straight-stalked edge wall
  wheatIn: { at: [-40, 400], up: 1.6, to: [-140, -4, 330], fov: 55 },     // standing in the wheat
  wheatSun: { at: [-30, 400], up: 1.5, to: [-300, 1, 285], fov: 45 },     // into the sun: awns glow
  wheatUp: { at: [-10, 430], up: 25, to: [-140, -30, 330], fov: 50 },
  drive: { at: [1.9, 430], up: 2.6, to: [1.9, 0.6, 300], fov: 58 },       // chase-camera height down the road
  gravel: { at: [1.2, 440], up: 1.3, to: [2.4, -1.3, 438.2], fov: 50 },   // looking down at the road surface
  verge: { at: [4.6, 436], up: 1.1, to: [8.5, -0.7, 432], fov: 50 },      // road edge breaking into the verge
  top: { at: [2.2, 441], up: 1.1, to: [2.25, -1.1, 440.8], fov: 55 },        // straight down at the road
  topV: { at: [6.4, 441], up: 1.1, to: [6.45, -1.1, 440.8], fov: 55 },      // straight down at the verge
  midW: { at: [1.9, 430], up: 3, to: [-300, -6, 100], fov: 30 },           // 80-600 m, long lens
  midE: { at: [1.9, 430], up: 3, to: [400, -6, 0], fov: 30 },
  pasture: { at: [2600, 2300], up: 1.6, to: [2300, 0, 2100], fov: 50 },
  // trees, farm and roadside
  tree15: { at: [35, 247], up: 1.7, to: [46, 7.5, 236], fov: 62 },
  tree60: { at: [2, 277], up: 1.7, to: [46, 8, 236], fov: 40 },
  tree200: { at: [-100, 372], up: 1.7, to: [46, 6, 236], fov: 24 },
  tree600: { at: [-380, 640], up: 1.7, to: [46, 4, 236], fov: 12 },
  treeback: { at: [100, 215], up: 1.7, to: [46, 9, 236], fov: 50 },
  yard: { at: [44, 262], up: 1.7, to: [80, 3.5, 268], fov: 62 },
  farm60: { at: [14, 290], up: 1.7, to: [78, 4, 266], fov: 50 },
  farm250: { at: [-150, 350], up: 1.7, to: [78, 6, 266], fov: 22 },
  fence: { at: [-7, 603.5], up: 1.3, to: [-11.4, -0.5, 609], fov: 50 },
  fenceline: { at: [-9.2, 470], up: 1.5, to: [-11.6, -0.6, 440], fov: 45 },
  poletop: { at: [3.5, 436], up: 6.5, to: [9.9, 3.6, 444.3], fov: 26 },
  poles: { at: [1.9, 470], up: 1.6, to: [9.9, 4, 300], fov: 30 },
  above: { at: [-10, 470], up: 22, to: [10, -22, 420], fov: 55 },
  belt: { at: [1.9, 150], up: 1.7, to: [300, 3, 40], fov: 30 },
  line: { at: [1.9, 430], up: 1.7, to: [800, 6, 250], fov: 14 },
  lineW: { at: [1.9, 430], up: 1.7, to: [-800, 6, 700], fov: 14 },
  postL: { at: [1.9, 398], up: 1.7, to: [-60, -2, 362], fov: 40 },
  vergeUp: { at: [-6, 420], up: 16, to: [30, -30, 340], fov: 60 },
  farTrees: { at: [1.9, 420], up: 3.2, to: [-1500, 4, -380], fov: 14 },
  small40: { at: [40, 150], up: 3, to: [70, 2, 122], fov: 30 },
  small120: { at: [3.2, 221], up: 2.5, to: [70, 4, 115], fov: 14 },
  wheatUp9: { at: [1, 262], up: 9, to: [-14, 0, 255], fov: 60 },
  wheatLow: { at: [2, 268], up: 1.7, to: [-20, .5, 256], fov: 50 },
  // farmstead study views (hero farm)
  house: { at: [46.5, 259.5], up: 1.7, to: [61, 2.2, 257.5], fov: 55 },        // the front from the drive
  porch: { at: [53.2, 254.4], up: 1.6, to: [58.5, 0.2, 257.6], fov: 50 },      // standing at the porch corner
  houseN: { at: [68.5, 242], up: 1.7, to: [62.5, 2, 254], fov: 55 },           // kitchen ell and gable from the north-east
  houseS: { at: [73, 269.5], up: 1.7, to: [62, 2.6, 259], fov: 55 },           // from the yard light
  eave: { at: [55.5, 263.6], up: 1.7, to: [58.2, 3.6, 261.2], fov: 40 },       // up at a corner: siding, casing, gutter
  barn: { at: [68, 275], up: 1.7, to: [89, 3.4, 272], fov: 55 },
  barnClose: { at: [78.5, 277.5], up: 1.6, to: [84.6, 1.2, 273.5], fov: 50 },
  barnSide: { at: [84, 292], up: 1.7, to: [91, 2.6, 277], fov: 55 },
  bins: { at: [72, 265], up: 1.7, to: [84, 3.5, 256], fov: 55 },
  pickup: { at: [63.5, 269.5], up: 1.5, to: [68.7, -0.7, 264.8], fov: 48 },
  yardUp: { at: [56, 288], up: 9, to: [78, -8, 268], fov: 55 },
  yardLow: { at: [60, 272], up: 1.2, to: [84, -1.2, 268], fov: 55 },
  tank: { at: [61.2, 283.4], up: 1.75, to: [64.6, -0.2, 280.2], fov: 60 },          // over the rim of the stock tank
  fuel: { at: [72.6, 279.4], up: 1.6, to: [76.6, 1.5, 276.2], fov: 50 },
  bales: { at: [97, 288.5], up: 1.6, to: [102, 1.5, 283.7], fov: 50 },
  corral: { at: [71.5, 293.5], up: 1.6, to: [78, 0.6, 288], fov: 50 },
  mill: { at: [62, 286], up: 1.7, to: [69, 2.5, 280], fov: 55 },
  vergeUp7: { at: [-9, 418], up: 7, to: [6, 0, 385], fov: 50 },
  creek2: { at: [1560, 1900], up: 1.8, to: [1800, 7, 1750], fov: 42 },
  creek4: { at: [1770, 1640], up: 1.7, to: [1860, 5, 1660], fov: 55 },
  creek3: { at: [1500, 1500], up: 45, to: [1850, 0, 1800], fov: 40 },
  creek: { at: [900, 1500], up: 3, to: [1700, 8, 1500], fov: 20 },
  // the truck, parked on the start road
  tRear: { at: [4.6, 437.5], up: 1.35, to: [1.7, 1.0, 430], fov: 40, truck: 1 },
  tSide: { at: [9.5, 429], up: 1.3, to: [1.9, 1.05, 430], fov: 48, truck: 1 },
  tFront: { at: [-1.6, 421.5], up: 1.2, to: [1.9, 1.0, 429.4], fov: 42, truck: 1 },
  skyS: { at: [1.9, 430], up: 1.8, to: [60, 130, 1400], fov: 62 },
  tWheel: { at: [4.2, 433.6], up: 0.75, to: [2.4, 0.5, 432], fov: 40, truck: 1 },
};
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 300000, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', `--window-size=${o.w},${o.h}`] });
const p = await b.newPage(); await p.setViewport({ width: +o.w, height: +o.h, deviceScaleFactor: 1 }); const errs = new Set();
p.on('console', (m) => { if (m.type() === 'info') console.log(m.text()); if (m.type() === 'error') errs.add(m.text().slice(0, 1800)); }); p.on('pageerror', (e) => errs.add(String(e.stack || e).slice(0, 900)));
await p.goto(`${o.url}?manual=1&fixed=1&q=${o.q}&${o.p}`, { waitUntil: 'load', timeout: 120000 });
await p.evaluate(() => __TI.ready);
// the truck is parked out of sight unless a view asks for it
await p.evaluate((js) => { document.getElementById('hud').style.display = 'none'; __TI.truck(1.9, 2700, 0, 0); if (js) (0, eval)(js); }, o.js);
for (const n of names === 'all' ? Object.keys(V) : names.split(',')) {
  const t0 = Date.now();
  await p.evaluate((v, steps) => { const { ctx } = __TI, T = ctx.layout.terrainHeight, s = ctx.storm;
    if (v.truck) __TI.truck(1.9, 430, 0, 0); else __TI.truck(1.9, 2700, 0, 0);
    const x = v.at ? v.at[0] : s.x + v.vort[0], z = v.at ? v.at[1] : s.z + v.vort[1], y = T(x, z) + v.up;
    const to = v.to === 'foot' ? [s.x, s.y + 70, s.z] : v.to ? [v.to[0], y + v.to[1], v.to[2]] : [s.x, s.y + 210, s.z];
    __TI.free([x, y, z], to, v.fov); __TI.step(+steps); }, V[n], o.steps);
  if (+o.seq) for (let i = 0; i < +o.seq; i++) { await p.evaluate(() => __TI.step(1)); await p.screenshot({ path: `${out}/${n}_${i}.png` }); }
  else await p.screenshot({ path: `${out}/${n}.png` });
  console.log(n, Date.now() - t0, 'ms');
}
if (errs.size) console.log('ERRORS\n' + [...errs].join('\n---\n')); await b.close();

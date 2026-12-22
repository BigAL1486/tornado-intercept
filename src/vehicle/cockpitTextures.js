// Procedural textures for the cab interior: baked surface grains and one canvas atlas holding every printed face
// (instrument cluster, pod gauges, radio, keyboard, road map, receipt, coffee cup, warning lamps, labels).
import * as THREE from 'three';
import { bakeSurface } from '../render/bake.js';
import { makeRng } from '../core/math.js';

const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const MONO = '"SF Mono", Menlo, Consolas, monospace';
export const ATLAS = 2048;
/** Atlas rectangles in pixels: x, y, w, h. */
export const RECT = {
  cluster: [0, 0, 1280, 512], lamps: [1280, 0, 768, 96], lcd: [1280, 96, 512, 160], labels: [1280, 256, 768, 256],
  anemo: [0, 512, 512, 512], baro: [512, 512, 512, 512], radio: [1024, 512, 1024, 256],
  keys: [1024, 768, 768, 528], cup: [1792, 768, 256, 512],
  map: [0, 1024, 768, 768], receipt: [768, 1296, 256, 512], mirror: [0, 1792, 768, 256], black: [1040, 1310, 16, 16],
  visor: [768, 1024, 256, 256], cam: [1024, 1808, 256, 160], hvac: [1280, 1296, 512, 512],
};
/** Dial centres inside the cluster rectangle as fractions (x right, y down) and radius as a fraction of its height. */
export const DIALS = { tach: [0.215, 0.53, 0.40], speedo: [0.785, 0.53, 0.40], fuel: [0.435, 0.36, 0.15], temp: [0.565, 0.36, 0.15] };
export const SWEEP = 270;

/** uv rectangle [u0, v0, u1, v1] of an atlas entry (v up). */
export const uvRect = (name, inset = 0) => { const [x, y, w, h] = RECT[name]; return [(x + inset) / ATLAS, 1 - (y + h - inset) / ATLAS, (x + w - inset) / ATLAS, 1 - (y + inset) / ATLAS]; };

function dial(c, cx, cy, R, o) {
  const { min, max, major, minor, every = 1, fg = '#e9ebe6', red, redFrom, font = 0.17, title, unit, bands = [], fmt = (v) => String(v) } = o;
  const ang = (v) => ((-SWEEP / 2 + SWEEP * (v - min) / (max - min)) * Math.PI) / 180;
  const pt = (v, r) => [cx + Math.sin(ang(v)) * r * R, cy - Math.cos(ang(v)) * r * R];
  c.lineCap = 'butt';
  for (const [a, b, col, w] of bands) { c.strokeStyle = col; c.lineWidth = R * (w || 0.07); c.beginPath(); c.arc(cx, cy, R * 0.86, ang(a) - Math.PI / 2, ang(b) - Math.PI / 2); c.stroke(); }
  for (let v = min, i = 0; v <= max + 1e-6; v += minor, i++) {
    const isMaj = Math.abs(v / major - Math.round(v / major)) < 1e-6;
    const hot = redFrom !== undefined && v >= redFrom;
    c.strokeStyle = hot ? red : fg; c.lineWidth = R * (isMaj ? 0.028 : 0.012);
    const a = pt(v, 0.93), b = pt(v, isMaj ? 0.78 : 0.85); c.beginPath(); c.moveTo(...a); c.lineTo(...b); c.stroke();
  }
  c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = `600 ${R * font}px ${FONT}`;
  for (let v = min, i = 0; v <= max + 1e-6; v += major, i++) {
    if (i % every) continue;
    c.fillStyle = redFrom !== undefined && v >= redFrom ? red : fg; const p = pt(v, 0.62); c.fillText(fmt(v), ...p);
  }
  c.fillStyle = fg;
  if (title) { c.font = `600 ${R * 0.085}px ${FONT}`; c.fillText(title, cx, cy + R * 0.36); }
  if (unit) { c.font = `500 ${R * 0.075}px ${FONT}`; c.fillText(unit, cx, cy + R * 0.5); }
}

function speckle(c, x, y, w, h, n, rng, col, a = 0.05, s = 2) {
  c.fillStyle = col;
  for (let i = 0; i < n; i++) { c.globalAlpha = a * rng(); c.fillRect(x + rng() * w, y + rng() * h, 1 + rng() * s, 1 + rng() * s); }
  c.globalAlpha = 1;
}

function drawCluster(c, [x, y, w, h], rng) {
  const g = c.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, '#050506'); g.addColorStop(1, '#0b0c0d'); c.fillStyle = g; c.fillRect(x, y, w, h);
  const D = (k) => [x + DIALS[k][0] * w, y + DIALS[k][1] * h, DIALS[k][2] * h];
  for (const k of ['tach', 'speedo', 'fuel', 'temp']) { const [cx, cy, R] = D(k); const r = c.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.08); r.addColorStop(0, '#0d0e10'); r.addColorStop(0.92, '#070708'); r.addColorStop(1, '#17181a'); c.fillStyle = r; c.beginPath(); c.arc(cx, cy, R * 1.08, 0, 7); c.fill(); }
  dial(c, ...D('tach'), { min: 0, max: 5, major: 1, minor: 0.2, redFrom: 3.6, red: '#e5261c', title: 'RPM x1000', font: 0.2 });
  dial(c, ...D('speedo'), { min: 0, max: 120, major: 10, minor: 2, every: 2, title: 'MPH', font: 0.17 });
  // inner km/h ring on the speedometer, like every North American cluster
  { const [cx, cy, R] = D('speedo'); c.font = `500 ${R * 0.075}px ${FONT}`; c.fillStyle = '#9fb0b8';
    for (let k = 20; k <= 180; k += 20) { const a = ((-135 + 270 * (k / 1.609) / 120) * Math.PI) / 180; c.fillText(String(k), cx + Math.sin(a) * R * 0.41, cy - Math.cos(a) * R * 0.41); } c.fillText('km/h', cx, cy + R * 0.2); }
  dial(c, ...D('fuel'), { min: 0, max: 1, major: 0.5, minor: 0.125, font: 0.34, fmt: (v) => (v === 0 ? 'E' : v === 1 ? 'F' : '') });
  dial(c, ...D('temp'), { min: 0, max: 1, major: 0.5, minor: 0.125, font: 0.34, fmt: (v) => (v === 0 ? 'C' : v === 1 ? 'H' : ''), bands: [[0.84, 1, '#e5261c', 0.09]] });
  c.fillStyle = '#e9ebe6'; c.font = `600 ${h * 0.034}px ${FONT}`; c.fillText('FUEL', x + 0.435 * w, y + 0.515 * h); c.fillText('TEMP', x + 0.565 * w, y + 0.515 * h);
  // trip computer
  const lx = x + 0.405 * w, ly = y + 0.60 * h, lw = 0.19 * w, lh = 0.27 * h;
  c.fillStyle = '#020405'; c.fillRect(lx, ly, lw, lh); c.strokeStyle = '#1c1f22'; c.lineWidth = 2; c.strokeRect(lx, ly, lw, lh);
  c.fillStyle = '#7fd4e6'; c.textAlign = 'left'; c.font = `500 ${h * 0.05}px ${MONO}`;
  c.fillText('ODO 187342 mi', lx + 10, ly + lh * 0.2); c.fillText('TRIP A  412.6', lx + 10, ly + lh * 0.44); c.fillText('DEF 58%   71°F', lx + 10, ly + lh * 0.68);
  c.font = `700 ${h * 0.075}px ${FONT}`; c.fillStyle = '#4a565c'; c.fillText('P R N', lx + 10, ly + lh * 0.9); c.fillStyle = '#ffffff'; c.fillText('D', lx + 10 + c.measureText('P R N ').width, ly + lh * 0.9); c.fillStyle = '#4a565c'; c.fillText(' M', lx + 10 + c.measureText('P R N D').width, ly + lh * 0.9);
  c.textAlign = 'center'; speckle(c, x, y, w, h, 2600, rng, '#c9c2b0', 0.08);
}

function drawPodGauge(c, [x, y, w, h], kind, rng) {
  const cx = x + w / 2, cy = y + h / 2, R = w * 0.485;
  c.fillStyle = '#0a0a0a'; c.fillRect(x, y, w, h);
  const g = c.createRadialGradient(cx - R * 0.2, cy - R * 0.25, R * 0.1, cx, cy, R); g.addColorStop(0, '#f1ecdc'); g.addColorStop(0.8, '#e4dcc6'); g.addColorStop(1, '#bcb39a');
  c.fillStyle = g; c.beginPath(); c.arc(cx, cy, R, 0, 7); c.fill();
  const ink = '#141414', red = '#c2140e';
  if (kind === 'anemo') {
    dial(c, cx, cy, R, { min: 0, max: 200, major: 20, minor: 5, fg: ink, red, redFrom: 110, font: 0.135, bands: [[110, 200, red, 0.06], [74, 110, '#d99a12', 0.06]] });
    c.fillStyle = ink; c.font = `700 ${R * 0.12}px ${FONT}`; c.fillText('WIND', cx, cy - R * 0.3); c.font = `600 ${R * 0.085}px ${FONT}`; c.fillText('MPH', cx, cy + R * 0.3);
    c.fillStyle = red; c.font = `700 ${R * 0.07}px ${FONT}`; c.fillText('EF2+', cx + R * 0.36, cy + R * 0.3);
  } else {
    dial(c, cx, cy, R, { min: 850, max: 1020, major: 10, minor: 2, every: 2, fg: ink, font: 0.115, bands: [[850, 915, red, 0.06], [915, 950, '#d99a12', 0.06], [950, 1020, '#3d6b46', 0.03]] });
    c.fillStyle = ink; c.font = `700 ${R * 0.1}px ${FONT}`; c.fillText('BAROMETER', cx, cy - R * 0.3); c.font = `600 ${R * 0.085}px ${FONT}`; c.fillText('hPa', cx, cy + R * 0.3);
  }
  c.fillStyle = '#4b463a'; c.font = `500 ${R * 0.055}px ${FONT}`; c.fillText('PLAINSMAN INSTRUMENT CO.', cx, cy + R * 0.66); c.fillText('WICHITA  KANS.', cx, cy + R * 0.74);
  // age: yellowed blotches and fine dust on the face
  for (let i = 0; i < 26; i++) { c.globalAlpha = 0.035; c.fillStyle = '#7a5a22'; c.beginPath(); c.arc(cx + (rng() - 0.5) * 2 * R, cy + (rng() - 0.5) * 2 * R, R * (0.05 + rng() * 0.2), 0, 7); c.fill(); }
  c.globalAlpha = 1; speckle(c, x, y, w, h, 1500, rng, '#2a2418', 0.12);
  // the bezel stands proud of the face and shades it from above
  const sh = c.createRadialGradient(cx + R * 0.03, cy + R * 0.09, R * 0.72, cx + R * 0.03, cy + R * 0.09, R * 1.06); sh.addColorStop(0, 'rgba(0,0,0,0)'); sh.addColorStop(0.7, 'rgba(10,8,4,.16)'); sh.addColorStop(1, 'rgba(6,5,3,.62)'); c.fillStyle = sh; c.beginPath(); c.arc(cx, cy, R, 0, 7); c.fill();
}

function drawLamps(c, [x, y, w, h]) {
  c.fillStyle = '#000'; c.fillRect(x, y, w, h);
  const L = [['#ffab1a', 'CHECK', 'ENG'], ['#ff2b1c', '+  −', 'BATT'], ['#ff2b1c', 'OIL', '▼'], ['#ffab1a', 'ABS', ''], ['#ffab1a', 'TCS', '≈≈'], ['#ff2b1c', 'BELT', ''], ['#3dff6a', '4WD', 'HI'], ['#ff2b1c', 'WIND', 'ALARM']];
  c.textAlign = 'center'; c.textBaseline = 'middle';
  L.forEach(([col, a, b], i) => {
    const cx = x + i * 96 + 48, cy = y + 48; c.fillStyle = col; c.strokeStyle = col; c.lineWidth = 5;
    c.beginPath(); c.roundRect(cx - 40, cy - 34, 80, 68, 12); c.stroke();
    c.font = `800 ${b ? 24 : 30}px ${FONT}`; c.fillText(a, cx, cy - (b ? 12 : 0)); if (b) c.fillText(b, cx, cy + 16);
  });
}

function seg(c, x, y, s, text, col) {
  // slanted LCD-style digits from a condensed bold face with a ghost of the unlit segments behind
  c.save(); c.transform(1, 0, -0.12, 1, x, y); c.font = `700 ${s}px ${MONO}`; c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  c.globalAlpha = 0.09; c.fillStyle = col; c.fillText(text.replace(/[0-9]/g, '8'), 0, 0); c.globalAlpha = 1; c.fillText(text, 0, 0); c.restore();
}

function drawRadio(c, [x, y, w, h], [lx, ly, lw, lh], rng) {
  const g = c.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, '#1b1c1d'); g.addColorStop(1, '#0c0d0d'); c.fillStyle = g; c.fillRect(x, y, w, h);
  c.fillStyle = '#030303'; c.fillRect(x + w * 0.2, y + h * 0.12, w * 0.5, h * 0.62);
  c.fillStyle = '#8a8d8c'; c.font = `600 ${h * 0.085}px ${FONT}`; c.textAlign = 'left'; c.textBaseline = 'middle';
  c.fillText('VHF/UHF FM TRANSCEIVER', x + w * 0.2, y + h * 0.87); c.textAlign = 'right'; c.fillText('PLAINSMAN  TM-271', x + w * 0.985, y + h * 0.87);
  const labs = ['VFO', 'MR', 'CALL', 'WX', 'REV', 'TONE', 'LOW', 'F'];
  labs.forEach((t, i) => { const bx = x + w * 0.725 + (i % 4) * w * 0.066, by = y + h * (0.16 + Math.floor(i / 4) * 0.33);
    const bg = c.createLinearGradient(0, by, 0, by + h * 0.2); bg.addColorStop(0, '#3a3c3d'); bg.addColorStop(1, '#1d1e1f'); c.fillStyle = bg; c.beginPath(); c.roundRect(bx, by, w * 0.054, h * 0.2, 6); c.fill();
    c.fillStyle = t === 'WX' ? '#ffb23a' : '#c9cbc8'; c.textAlign = 'center'; c.font = `700 ${h * 0.075}px ${FONT}`; c.fillText(t, bx + w * 0.027, by + h * 0.105); });
  c.fillStyle = '#8a8d8c'; c.font = `600 ${h * 0.07}px ${FONT}`; c.fillText('VOL', x + w * 0.055, y + h * 0.87); c.fillText('SQL', x + w * 0.145, y + h * 0.87);
  speckle(c, x, y, w, h, 2200, rng, '#cfc6b0', 0.09);
  // the lit display, drawn apart so it can glow and flicker on its own
  c.fillStyle = '#1a0d02'; c.fillRect(lx, ly, lw, lh);
  const og = c.createRadialGradient(lx + lw / 2, ly + lh / 2, 10, lx + lw / 2, ly + lh / 2, lw * 0.62); og.addColorStop(0, '#ff9a1f'); og.addColorStop(1, '#c75c06'); c.fillStyle = og; c.fillRect(lx + 4, ly + 4, lw - 8, lh - 8);
  seg(c, lx + lw * 0.13, ly + lh * 0.7, lh * 0.62, '146.520', '#160a02');
  c.fillStyle = '#160a02'; c.font = `700 ${lh * 0.15}px ${FONT}`; c.textAlign = 'left'; c.textBaseline = 'middle';
  c.fillText('CH 19', lx + 14, ly + lh * 0.2); c.fillText('SKYWARN', lx + lw * 0.3, ly + lh * 0.2); c.fillText('FM', lx + lw * 0.72, ly + lh * 0.2); c.fillText('H', lx + lw * 0.84, ly + lh * 0.2);
  c.fillText('S', lx + 14, ly + lh * 0.88); for (let i = 0; i < 9; i++) c.fillRect(lx + 34 + i * 16, ly + lh * 0.88 - 3 - i, 11, 6 + i * 2);
}

function drawKeys(c, [x, y, w, h], rng) {
  c.fillStyle = '#1a1b1c'; c.fillRect(x, y, w, h);
  speckle(c, x, y, w, h, 5000, rng, '#6b6a66', 0.1);
  const rows = ['`1234567890-=', 'QWERTYUIOP[]\\', "ASDFGHJKL;'", 'ZXCVBNM,./'], kw = w * 0.064, kh = h * 0.105, x0 = x + w * 0.035, y0 = y + h * 0.06;
  c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = `600 ${kh * 0.42}px ${FONT}`;
  const key = (kx, ky, ww, t) => { const g = c.createLinearGradient(0, ky, 0, ky + kh); g.addColorStop(0, '#2c2d2e'); g.addColorStop(1, '#161717'); c.fillStyle = '#050505'; c.fillRect(kx - 2, ky - 2, ww + 4, kh + 4); c.fillStyle = g; c.beginPath(); c.roundRect(kx, ky, ww, kh, 5); c.fill();
    c.globalAlpha = 0.5 + rng() * 0.4; c.fillStyle = '#d8d6cf'; if (t) c.fillText(t, kx + ww / 2, ky + kh / 2); c.globalAlpha = 1;
    if (rng() < 0.3) { c.globalAlpha = 0.07; c.fillStyle = '#fff'; c.beginPath(); c.ellipse(kx + ww / 2, ky + kh / 2, ww * 0.3, kh * 0.3, 0, 0, 7); c.fill(); c.globalAlpha = 1; } };
  for (let i = 0; i < 15; i++) key(x0 + i * (kw + 3) * 0.94, y0, kw * 0.88, '');
  rows.forEach((r, j) => { const off = [0, kw * 1.4, kw * 1.7, kw * 2.2][j]; if (off) key(x0, y0 + (j + 1) * (kh + 5), off - 4, ''); [...r].forEach((ch, i) => key(x0 + off + i * (kw + 4), y0 + (j + 1) * (kh + 5), kw, ch)); const end = x0 + off + r.length * (kw + 4); key(end, y0 + (j + 1) * (kh + 5), x + w * 0.965 - end, ''); });
  const sy = y0 + 5 * (kh + 5); key(x0, sy, kw * 1.3, ''); key(x0 + kw * 1.3 + 4, sy, kw, ''); key(x0 + kw * 2.3 + 8, sy, kw, ''); key(x0 + kw * 3.3 + 12, sy, kw * 6, ''); for (let i = 0; i < 4; i++) key(x0 + kw * 9.3 + 16 + i * (kw + 4), sy, kw, '');
  // touch pad and palm-rest wear
  c.fillStyle = '#101111'; c.beginPath(); c.roundRect(x + w * 0.34, y + h * 0.75, w * 0.3, h * 0.2, 8); c.fill(); c.strokeStyle = '#2d2e2e'; c.lineWidth = 2; c.stroke();
  for (const px of [0.18, 0.8]) { const g = c.createRadialGradient(x + w * px, y + h * 0.86, 5, x + w * px, y + h * 0.86, w * 0.14); g.addColorStop(0, 'rgba(120,118,110,.16)'); g.addColorStop(1, 'rgba(120,118,110,0)'); c.fillStyle = g; c.fillRect(x, y + h * 0.7, w, h * 0.3); }
  c.fillStyle = '#9b9a94'; c.font = `700 ${h * 0.035}px ${FONT}`; c.textAlign = 'left'; c.fillText('FIELDBOOK  G2', x + w * 0.04, y + h * 0.955);
}

function drawMap(c, [x, y, w, h], rng) {
  c.save(); c.beginPath(); c.rect(x, y, w, h); c.clip();
  c.fillStyle = '#e7e1cc'; c.fillRect(x, y, w, h);
  for (let i = 0; i < 16; i++) { c.fillStyle = ['#dfe3c2', '#ecdcb8', '#d9e0c9', '#efe6c6'][i % 4]; c.globalAlpha = 0.55; c.beginPath(); const px = x + rng() * w, py = y + rng() * h; c.ellipse(px, py, 60 + rng() * 150, 40 + rng() * 120, rng() * 3, 0, 7); c.fill(); }
  c.globalAlpha = 1;
  // section-line grid, the signature of a Kansas county map
  c.strokeStyle = 'rgba(110,104,90,.42)'; c.lineWidth = 1;
  for (let i = 0; i <= 32; i++) { c.beginPath(); c.moveTo(x + (i * w) / 32, y); c.lineTo(x + (i * w) / 32, y + h); c.moveTo(x, y + (i * h) / 32); c.lineTo(x + w, y + (i * h) / 32); c.stroke(); }
  const wig = (pts, col, lw, dash) => { c.strokeStyle = col; c.lineWidth = lw; c.setLineDash(dash || []); c.beginPath(); pts.forEach(([a, b], i) => (i ? c.lineTo(x + a * w, y + b * h) : c.moveTo(x + a * w, y + b * h))); c.stroke(); c.setLineDash([]); };
  const river = []; for (let i = 0; i <= 40; i++) river.push([i / 40, 0.62 + 0.09 * Math.sin(i * 0.45) + 0.03 * Math.sin(i * 1.7) - i * 0.004]);
  wig(river, '#6fa3c4', 4); wig(river.map(([a, b]) => [a, b * 0.5 + 0.02 * Math.sin(a * 30)]), '#8db6cf', 2);
  wig([[0, 0.44], [0.3, 0.42], [0.55, 0.47], [1, 0.45]], '#b5241c', 5); wig([[0, 0.44], [0.3, 0.42], [0.55, 0.47], [1, 0.45]], '#f3e9d2', 1.4);
  wig([[0.31, 0], [0.3, 0.42], [0.33, 0.7], [0.3, 1]], '#b5241c', 4); wig([[0.72, 0], [0.7, 0.5], [0.74, 1]], '#2b2b2b', 2.5);
  wig([[0, 0.14], [1, 0.11]], '#2c58a0', 7); wig([[0, 0.14], [1, 0.11]], '#f3e9d2', 2);
  wig([[0, 0.82], [0.45, 0.8], [1, 0.9]], '#2b2b2b', 2.2); wig([[0.52, 0.47], [0.9, 0.2]], '#2b2b2b', 1.6, [8, 5]);
  const towns = [['Great Bend', 0.3, 0.42, 1], ['Hoisington', 0.31, 0.27, 0], ['Larned', 0.13, 0.66, 0], ['Ellinwood', 0.47, 0.455, 0], ['Russell', 0.33, 0.13, 1], ['Lyons', 0.71, 0.5, 0], ['Claflin', 0.5, 0.3, 0], ['St. John', 0.33, 0.82, 0], ['Ellsworth', 0.72, 0.12, 0], ['Sterling', 0.74, 0.7, 0], ['Pawnee Rock', 0.2, 0.55, 0], ['Stafford', 0.5, 0.86, 0]];
  c.textAlign = 'left'; c.textBaseline = 'middle';
  for (const [n, a, b, big] of towns) { const px = x + a * w, py = y + b * h; c.fillStyle = big ? '#f2d94a' : '#fff'; c.strokeStyle = '#1c1c1c'; c.lineWidth = 1.5; c.beginPath(); c.arc(px, py, big ? 8 : 4.5, 0, 7); c.fill(); c.stroke(); c.fillStyle = '#1c1c1c'; c.font = `${big ? 700 : 500} ${big ? 19 : 14}px ${FONT}`; c.fillText(n, px + 11, py - 9); }
  c.fillStyle = 'rgba(60,70,60,.5)'; c.font = `italic 600 26px ${FONT}`; c.fillText('B A R T O N', x + w * 0.36, y + h * 0.35); c.fillText('R I C E', x + w * 0.76, y + h * 0.58); c.fillText('S T A F F O R D', x + w * 0.38, y + h * 0.93); c.fillText('P A W N E E', x + w * 0.03, y + h * 0.75);
  for (const [t, a, b] of [['56', 0.42, 0.435], ['281', 0.315, 0.58], ['70', 0.56, 0.125], ['156', 0.62, 0.37], ['14', 0.715, 0.3]]) { c.fillStyle = '#fff'; c.strokeStyle = '#111'; c.lineWidth = 2; c.beginPath(); c.roundRect(x + a * w - 15, y + b * h - 11, 30, 22, 6); c.fill(); c.stroke(); c.fillStyle = '#111'; c.font = `700 14px ${FONT}`; c.textAlign = 'center'; c.fillText(t, x + a * w, y + b * h + 1); }
  // marker scrawl from the chase: target box, track arrow, time
  c.strokeStyle = 'rgba(196,22,28,.82)'; c.lineWidth = 5; c.lineCap = 'round'; c.beginPath(); c.ellipse(x + w * 0.4, y + h * 0.36, 70, 46, -0.2, 0.2, 6.6); c.stroke();
  c.beginPath(); c.moveTo(x + w * 0.22, y + h * 0.5); c.lineTo(x + w * 0.52, y + h * 0.31); c.lineTo(x + w * 0.485, y + h * 0.36); c.moveTo(x + w * 0.52, y + h * 0.31); c.lineTo(x + w * 0.475, y + h * 0.305); c.stroke();
  c.fillStyle = 'rgba(196,22,28,.85)'; c.font = `italic 700 26px ${FONT}`; c.textAlign = 'left'; c.fillText('TOR 6:40', x + w * 0.46, y + h * 0.24);
  c.strokeStyle = 'rgba(120,78,30,.3)'; c.lineWidth = 7; c.beginPath(); c.arc(x + w * 0.8, y + h * 0.78, 52, 0, 7); c.stroke();
  // fold creases: one side of each fold catches light, the other sits in shade
  for (let i = 1; i < 4; i++) for (const v of [0, 1]) { const p = v ? y + (i * h) / 4 : x + (i * w) / 4; const g = v ? c.createLinearGradient(0, p - 14, 0, p + 14) : c.createLinearGradient(p - 14, 0, p + 14, 0);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.46, 'rgba(40,30,10,.22)'); g.addColorStop(0.5, 'rgba(255,255,255,.5)'); g.addColorStop(0.56, 'rgba(255,255,255,.12)'); g.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = g; if (v) c.fillRect(x, p - 14, w, 28); else c.fillRect(p - 14, y, 28, h); }
  speckle(c, x, y, w, h, 4000, rng, '#5a4a2a', 0.1); c.restore();
}

function drawReceipt(c, [x, y, w, h], rng) {
  c.fillStyle = '#efeee8'; c.fillRect(x, y, w, h);
  c.fillStyle = '#2d2c33'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = `700 20px ${MONO}`; c.fillText('KWIK STOP #114', x + w / 2, y + 34);
  c.font = `500 13px ${MONO}`; const L = ['1708 10TH ST', 'GREAT BEND KS 67530', '', 'PUMP 06   DIESEL #2', '24.318 GAL @ 3.779', 'FUEL TOTAL      91.90', '', 'COFFEE LG        1.99', 'BEEF JERKY       7.49', 'ICE 10LB         2.79', '', 'SUBTOTAL       104.17', 'TAX              0.98', 'TOTAL          105.15', '', 'VISA ....4471', 'AUTH 08213C', '', '05/24  16:52:07', 'THANK YOU', 'DRIVE SAFE'];
  L.forEach((t, i) => { c.globalAlpha = 0.55 + 0.4 * rng(); c.fillText(t, x + w / 2, y + 66 + i * 19); }); c.globalAlpha = 1;
  for (let i = 0; i < 22; i++) c.fillRect(x + 40 + i * 8, y + h - 44, i % 3 ? 3 : 5, 26);
  // crumple: random facets of light and shade
  for (let i = 0; i < 46; i++) { const px = x + rng() * w, py = y + rng() * h; c.fillStyle = rng() < 0.5 ? 'rgba(0,0,0,.09)' : 'rgba(255,255,255,.35)'; c.beginPath(); c.moveTo(px, py); c.lineTo(px + (rng() - 0.5) * 150, py + (rng() - 0.5) * 150); c.lineTo(px + (rng() - 0.5) * 150, py + (rng() - 0.5) * 150); c.fill(); }
}

function drawCup(c, [x, y, w, h], rng) {
  c.fillStyle = '#ece9e1'; c.fillRect(x, y, w, h);
  c.fillStyle = '#9a6a3c'; c.fillRect(x, y + h * 0.3, w, h * 0.42);
  for (let i = 0; i < 64; i++) { c.fillStyle = i % 2 ? 'rgba(60,34,12,.2)' : 'rgba(255,220,170,.1)'; c.fillRect(x + (i * w) / 64, y + h * 0.3, w / 128, h * 0.42); }
  c.fillStyle = '#3a2412'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = `800 38px ${FONT}`; c.fillText('KWIK', x + w * 0.5, y + h * 0.46); c.fillText('STOP', x + w * 0.5, y + h * 0.56); c.font = `600 15px ${FONT}`; c.fillText('CAUTION: HOT', x + w * 0.5, y + h * 0.66);
  for (let i = 0; i < 5; i++) { c.strokeStyle = 'rgba(92,52,20,.4)'; c.lineWidth = 3 + rng() * 5; const px = x + rng() * w; c.beginPath(); c.moveTo(px, y); c.lineTo(px + (rng() - 0.5) * 12, y + h * (0.1 + rng() * 0.25)); c.stroke(); }
  speckle(c, x, y, w, h, 900, rng, '#4a3520', 0.12);
}

function drawMisc(c, rng) {
  // visor airbag warning label
  { const [x, y, w, h] = RECT.visor; c.fillStyle = '#e8e4d6'; c.fillRect(x, y, w, h); c.fillStyle = '#f2c211'; c.fillRect(x + 6, y + 6, w - 12, 54); c.fillStyle = '#111'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = `800 30px ${FONT}`; c.fillText('⚠ WARNING', x + w / 2, y + 34);
    c.font = `500 12px ${FONT}`; ['EVEN WITH ADVANCED AIR BAGS', 'Children can be killed or seriously', 'injured by the air bag. The back seat', 'is the safest place for children.', 'Never put a rear-facing child seat', 'in the front. Always use seat belts', 'and child restraints.', 'See owner’s manual for more', 'information about air bags.'].forEach((t, i) => c.fillText(t, x + w / 2, y + 84 + i * 18)); }
  // back of the dash camera: a small live-view screen and legends
  { const [x, y, w, h] = RECT.cam; c.fillStyle = '#0c0c0d'; c.fillRect(x, y, w, h); c.fillStyle = '#000'; c.fillRect(x + 18, y + 14, w - 36, h - 44);
    c.fillStyle = '#e23'; c.beginPath(); c.arc(x + 34, y + 30, 6, 0, 7); c.fill(); c.fillStyle = '#eee'; c.font = `600 13px ${MONO}`; c.textAlign = 'left'; c.fillText('REC 00:41:17', x + 46, y + 31); c.fillStyle = '#777'; c.font = `600 12px ${FONT}`; c.fillText('ROADHAWK 4K', x + 18, y + h - 14); }
  // climate and 4WD legends, stickers
  { const [x, y, w, h] = RECT.hvac; c.fillStyle = '#101112'; c.fillRect(x, y, w, h); speckle(c, x, y, w, h, 2400, rng, '#b9b4a4', 0.08); c.textAlign = 'center'; c.textBaseline = 'middle';
    [['#3b77d8', '#d8452c', 'TEMP'], ['#cfd1cd', '#cfd1cd', 'FAN'], ['#cfd1cd', '#cfd1cd', 'MODE']].forEach(([a, b, t], i) => { const cx = x + w * (0.18 + i * 0.32), cy = y + h * 0.3, R = w * 0.12;
      for (let k = 0; k <= 12; k++) { const an = ((-135 + 22.5 * k) * Math.PI) / 180; c.strokeStyle = k < 6 ? a : b; c.lineWidth = 4; c.beginPath(); c.moveTo(cx + Math.sin(an) * R, cy - Math.cos(an) * R); c.lineTo(cx + Math.sin(an) * R * 1.16, cy - Math.cos(an) * R * 1.16); c.stroke(); }
      c.fillStyle = '#b9bbb7'; c.font = `600 17px ${FONT}`; c.fillText(t, cx, cy + R * 1.55); });
    ['A/C', 'MAX', '⟲', 'REAR', 'AUTO'].forEach((t, i) => { const bx = x + w * (0.06 + i * 0.18), by = y + h * 0.58; c.fillStyle = '#1e1f20'; c.beginPath(); c.roundRect(bx, by, w * 0.15, h * 0.11, 7); c.fill(); c.strokeStyle = '#000'; c.lineWidth = 3; c.stroke(); c.fillStyle = i === 0 ? '#ffb23a' : '#b9bbb7'; c.font = `700 18px ${FONT}`; c.fillText(t, bx + w * 0.075, by + h * 0.058); });
    c.fillStyle = '#b9bbb7'; c.font = `700 16px ${FONT}`; ['2WD', '4HI', 'N', '4LO'].forEach((t, i) => c.fillText(t, x + w * (0.16 + i * 0.1), y + h * 0.8)); c.fillText('12V  120W', x + w * 0.76, y + h * 0.8); c.fillText('USB', x + w * 0.76, y + h * 0.9); }
  { const [x, y, w, h] = RECT.labels; c.fillStyle = '#0b0b0b'; c.fillRect(x, y, w, h);
    // yellow Skywarn-style spotter sticker and a strip of masking tape with a frequency list
    c.fillStyle = '#f0c419'; c.beginPath(); c.roundRect(x + 10, y + 10, 300, 110, 10); c.fill(); c.fillStyle = '#111'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = `900 34px ${FONT}`; { const k = Math.min(1, 262 / c.measureText('STORM SPOTTER').width); c.font = `900 ${Math.floor(34 * k)}px ${FONT}`; } c.fillText('STORM SPOTTER', x + 160, y + 63); c.font = `700 19px ${FONT}`; { const k = Math.min(1, 262 / c.measureText('TRAINED  •  CENTRAL KANSAS').width); c.font = `700 ${Math.floor(19 * k)}px ${FONT}`; } c.fillText('TRAINED  •  CENTRAL KANSAS', x + 160, y + 100);
    c.fillStyle = '#d9cfa8'; c.fillRect(x + 330, y + 10, 420, 110); c.fillStyle = '#1b2a66'; c.font = `italic 600 25px ${FONT}`; c.textAlign = 'left'; c.fillText('WX 162.550   NWS ICT', x + 344, y + 40); c.fillText('SPOT 146.52 / 444.10', x + 344, y + 72); c.fillText('SHERIFF  911 → 620-793', x + 344, y + 102);
    c.fillStyle = '#d7d8d4'; c.font = `700 30px ${FONT}`; c.fillText('PASSENGER AIR BAG  OFF', x + 16, y + 170); c.font = `800 44px ${FONT}`; c.fillText('KODIAK 3500 HD', x + 16, y + 222); }
  { const [x, y, w, h] = RECT.black; c.fillStyle = '#060606'; c.fillRect(x - 8, y - 8, w + 16, h + 16); }
}

/** One sRGB atlas for everything printed, plus a small greyscale map of the dash top as the windshield sees it. */
export function makeAtlas(renderer) {
  const cv = document.createElement('canvas'); cv.width = cv.height = ATLAS; const c = cv.getContext('2d'), rng = makeRng(4117);
  c.fillStyle = '#000'; c.fillRect(0, 0, ATLAS, ATLAS);
  drawCluster(c, RECT.cluster, rng); drawLamps(c, RECT.lamps); drawPodGauge(c, RECT.anemo, 'anemo', rng); drawPodGauge(c, RECT.baro, 'baro', rng);
  drawRadio(c, RECT.radio, RECT.lcd, rng); drawKeys(c, RECT.keys, rng); drawMap(c, RECT.map, rng); drawReceipt(c, RECT.receipt, rng); drawCup(c, RECT.cup, rng); drawMisc(c, rng);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy()); t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

/** Stand-in laptop screen used until the radar module publishes its own texture. */
export function makeFallbackScreen() {
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 640; const c = cv.getContext('2d'), rng = makeRng(99);
  c.fillStyle = '#0a0f14'; c.fillRect(0, 0, 1024, 640);
  c.fillStyle = '#131b22'; c.fillRect(0, 0, 1024, 34); c.fillRect(760, 34, 264, 606);
  c.fillStyle = '#cfe3ea'; c.font = `600 17px ${FONT}`; c.textBaseline = 'middle'; c.fillText('KDDC  BASE REFLECTIVITY 0.5°   20:19 CDT', 12, 18);
  c.strokeStyle = 'rgba(120,150,160,.25)'; c.lineWidth = 1; for (let i = 0; i < 20; i++) { c.beginPath(); c.moveTo(i * 40, 34); c.lineTo(i * 40, 640); c.moveTo(0, 34 + i * 40); c.lineTo(760, 34 + i * 40); c.stroke(); }
  const cols = ['#0c5a1c', '#12902a', '#28c23a', '#f0e23a', '#f09a1c', '#e2261c', '#b0109a', '#f4f4f4'];
  // a hook echo: precipitation core to the north-east wrapping round the mesocyclone
  for (let i = 0; i < 2600; i++) { const a = rng() * 6.283, r = Math.sqrt(rng()); let px = 470 + Math.cos(a) * r * 250, py = 250 + Math.sin(a) * r * 150; const core = 1 - r; let k = Math.floor(core * 7 * (0.6 + rng() * 0.5));
    if (rng() < 0.3) { const th = 1.2 + rng() * 3.2; px = 330 + Math.cos(th) * (74 - th * 9) * 1.2; py = 400 - Math.sin(th) * (74 - th * 9); k = 3 + Math.floor(rng() * 4); }
    c.fillStyle = cols[Math.min(7, Math.max(0, k))]; c.fillRect(px | 0, py | 0, 7, 7); }
  c.strokeStyle = '#ff2a2a'; c.lineWidth = 3; c.beginPath(); c.moveTo(250, 470); c.lineTo(330, 330); c.lineTo(560, 300); c.lineTo(600, 430); c.closePath(); c.stroke();
  c.fillStyle = '#fff'; c.beginPath(); c.moveTo(300, 500); c.lineTo(292, 520); c.lineTo(308, 520); c.fill();
  c.fillStyle = '#ff5a4a'; c.font = `700 19px ${FONT}`; c.fillText('TORNADO WARNING', 776, 70); c.fillStyle = '#cfe3ea'; c.font = `500 15px ${MONO}`;
  ['BARTON CO. UNTIL 7:15 PM', 'TVS  SHEAR 112 KT', 'VIL 68   TOP 52 KFT', 'MOTION 265° 28 MPH', '', 'GPS 38.371N  98.812W', 'HDG 358°  SPD 0 MPH'].forEach((t, i) => c.fillText(t, 776, 104 + i * 26));
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/**
 * What the windshield mirrors of the dash top (x right, z toward the glass is up), out of focus. Tones are lifted well above
 * the real albedos: the eye reads a veil by its shapes, and a true charcoal pad would leave none.
 */
export function makeDashReflection() {
  const S = 256, cv = document.createElement('canvas'); cv.width = 512; cv.height = 128; const c = cv.getContext('2d'), rng = makeRng(61);
  // x -1..1 m -> 0..512, z -1.08..-0.58 -> 0..128 (glass side at the top)
  const px = (v) => (v + 1) * S, pz = (v) => (v + 1.08) * S;
  const box = (x, z, w, d, col, rot = 0, r = 0) => { c.save(); c.translate(px(x), pz(z)); c.rotate(rot); c.fillStyle = col; c.beginPath(); c.roundRect(-w * S / 2, -d * S / 2, w * S, d * S, r * S); c.fill(); c.restore(); };
  const g = c.createLinearGradient(0, 0, 0, 128); g.addColorStop(0, '#3b3b3b'); g.addColorStop(0.3, '#4c4c4b'); g.addColorStop(0.8, '#565654'); g.addColorStop(1, '#2c2c2c'); c.fillStyle = g; c.fillRect(0, 0, 512, 128);
  for (let i = 0; i < 260; i++) { c.globalAlpha = 0.05; c.fillStyle = rng() < 0.5 ? '#000' : '#fff'; c.beginPath(); c.ellipse(rng() * 512, rng() * 128, 4 + rng() * 26, 2 + rng() * 5, 0, 0, 7); c.fill(); } c.globalAlpha = 1;
  // demister grilles, centre speaker
  for (const s of [-1, 1]) { box(s * 0.4, -0.955, 0.46, 0.05, '#0c0c0c'); for (let i = 0; i < 22; i++) box(s * 0.4 - 0.21 + i * 0.02, -0.955, 0.006, 0.042, '#454545'); }
  box(0, -0.93, 0.12, 0.07, '#0e0e0e', 0, 0.01); box(0, -0.905, 0.7, 0.004, '#161616');
  // binnacle hood, pod and laptop
  box(-0.42, -0.79, 0.43, 0.26, '#151515', 0, 0.05); box(-0.42, -0.785, 0.41, 0.23, '#6a6a68', 0, 0.045);
  box(-0.12, -0.83, 0.25, 0.085, '#101010', 0.12); box(-0.125, -0.803, 0.245, 0.012, '#8a8a88', 0.12);
  box(0.118, -0.632, 0.31, 0.22, '#3e4042', 0.436, 0.01); box(0.07, -0.735, 0.30, 0.02, '#8e908f', 0.436);
  // paper: road map, receipt, cup, notebook
  box(-0.8, -0.845, 0.27, 0.235, '#e6e1d0', -0.3); box(-0.80, -0.845, 0.004, 0.235, '#8f8a7c', -0.3); box(-0.688, -0.745, 0.07, 0.14, '#f2f1ec', 0.5); box(0.6, -0.82, 0.15, 0.21, '#d8d5c8', 0.3);
  c.fillStyle = '#1c1c1c'; c.beginPath(); c.arc(px(-0.7), pz(-0.815), 0.045 * S, 0, 7); c.fill(); c.strokeStyle = '#c9c7c0'; c.lineWidth = 3; c.stroke();
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; return t;
}

const SURF = (body) => /* glsl */`void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float metal, out float ao){ ${body} albedo=vec3(height); rough=.7; metal=0.; ao=1.; }`;
/** Tiling grain normal maps (alpha = height): pebbled vinyl, moulded plastic stipple, knit headliner. */
export function bakeGrains(renderer) {
  const o = { size: 512, strength: 5, aniso: 8 };
  const vinyl = bakeSurface(renderer, SURF(/* glsl */`
    vec2 q=uv+.012*vec2(tnoise(uv,24.,1.),tnoise(uv,24.,2.));
    vec3 a=tworley(q,46.,3.), b=tworley(q,120.,5.);
    float cell=smoothstep(.02,.30,a.y-a.x);
    height=cell*(.72+.28*a.z)+.16*smoothstep(.0,.35,b.y-b.x)*cell+.10*tfbm(uv,48.,7.);`), o).normalMap;
  const plastic = bakeSurface(renderer, SURF(/* glsl */`
    vec3 a=tworley(uv,150.,2.); height=.55*smoothstep(.45,.05,a.x)+.3*tfbm(uv,96.,4.)+.15*tnoise(uv,256.,9.);`), { ...o, strength: 3.5 }).normalMap;
  const fabric = bakeSurface(renderer, SURF(/* glsl */`
    float wx=sin(uv.x*6.2832*96.), wy=sin(uv.y*6.2832*96.);
    float over=step(0.,sin(uv.x*6.2832*48.)*sin(uv.y*6.2832*48.));
    height=mix(.5+.5*wx,.5+.5*wy,over)*.6+.25*tfbm(uv,128.,3.)+.15*tnoise(uv,300.,5.);`), { ...o, strength: 4 }).normalMap;
  return { vinyl, plastic, fabric };
}

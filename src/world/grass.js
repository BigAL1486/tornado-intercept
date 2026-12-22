// Vegetation: wheat, pasture, stubble and roadside grasses as three rings of GPU-placed cards (row corn is real
// geometry, see corn.js, and is created and driven from here).
// JS only chooses which chunks to draw; every plant's position, species, size, colour and bend is hashed
// from its world cell in the vertex shader, so the same plant is there whenever you come back.
//   near  tufts of a few tillers or blades on curved four-segment cards, a millimetre per texel
//   mid   metre-wide cards of many stalks
//   far   wide cards that keep a fuzzy top edge against the sky
// From the mid ring outward the terrain itself is raised to just under the canopy top (shellLift in
// groundTextures.js) and the cards only stand on top of it as the fringe of heads.
import * as THREE from 'three';
import { FARMS, terrainHeight, roadDist } from './layout.js';
import { makeRng } from '../core/math.js';
import { patchGround } from './groundTextures.js';
import { createCorn, isCorn } from './corn.js';

const CELL = 0.19;               // drill-row spacing; every ring's cell is a multiple so rows line up
const RINGS = [
  { name: 'near', cell: CELL, cells: 32, cards: 3, segs: 4, r: [0, 0, 17, 27], max: 256 },
  { name: 'mid', cell: CELL * 4, cells: 32, cards: 2, segs: 2, r: [13, 25, 84, 118], max: 256 },
  { name: 'far', cell: CELL * 16, cells: 32, cards: 2, segs: 1, r: [80, 118, 270, 350], max: 128 },
];

// ---------------------------------------------------------------- sprite sheets
// Colour and coverage are drawn on separate canvases so the colour under transparent texels is the plant's
// own (no dark fringes in the mips). Row 0 of the data is the ground: y is drawn pointing up.
function makeSheet(w, h) {
  const mk = () => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c.getContext('2d', { willReadFrequently: true }); };
  const c = mk(), m = mk();
  m.fillStyle = '#000'; m.fillRect(0, 0, w, h); m.globalCompositeOperation = 'lighten';
  const css = (rgb, k = 1) => `rgb(${Math.min(255, rgb[0] * k) | 0},${Math.min(255, rgb[1] * k) | 0},${Math.min(255, rgb[2] * k) | 0})`;
  const both = (rgb, k, alpha, fn) => {
    c.fillStyle = c.strokeStyle = css(rgb, k); fn(c);
    const g = Math.round(255 * alpha); m.fillStyle = m.strokeStyle = `rgb(${g},${g},${g})`; fn(m);
  };
  const S = {
    /** Tapered quadratic stroke from (x0,y0) through control (cx,cy) to (x1,y1). */
    taper(x0, y0, cx, cy, x1, y1, w0, w1, rgb, k = 1, alpha = 1) {
      const n = 14, L = [], R = [];
      for (let i = 0; i <= n; i++) {
        const t = i / n, u = 1 - t, x = u * u * x0 + 2 * u * t * cx + t * t * x1, y = u * u * y0 + 2 * u * t * cy + t * t * y1;
        let dx = 2 * u * (cx - x0) + 2 * t * (x1 - cx), dy = 2 * u * (cy - y0) + 2 * t * (y1 - cy); const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
        const hw = (w0 + (w1 - w0) * t) * 0.5; L.push([x - dy * hw, y + dx * hw]); R.push([x + dy * hw, y - dx * hw]);
      }
      both(rgb, k, alpha, (g) => { g.beginPath(); g.moveTo(...L[0]); for (const p of L) g.lineTo(...p); for (let i = n; i >= 0; i--) g.lineTo(...R[i]); g.closePath(); g.fill(); });
    },
    line(x0, y0, x1, y1, wd, rgb, k = 1, alpha = 1) { both(rgb, k, alpha, (g) => { g.lineWidth = wd; g.lineCap = 'round'; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); }); },
    ell(x, y, rx, ry, rot, rgb, k = 1, alpha = 1) { both(rgb, k, alpha, (g) => { g.beginPath(); g.ellipse(x, y, rx, ry, rot, 0, 6.2832); g.fill(); }); },
    /** Draw one cell: clipped, origin at its bottom-left, filled with the plant's base colour, wrapped in x if asked. */
    cell(x0, y0, cw, ch, bg, fn, wrap = false) {
      for (const g of [c, m]) { g.save(); g.beginPath(); g.rect(x0, y0, cw, ch); g.clip(); }
      c.fillStyle = css(bg); c.fillRect(x0, y0, cw, ch);
      for (const dx of wrap ? [0, -cw, cw] : [0]) { for (const g of [c, m]) g.setTransform(1, 0, 0, 1, x0 + dx, y0); fn(); }
      for (const g of [c, m]) { g.setTransform(1, 0, 0, 1, 0, 0); g.restore(); }
      S.cells.push([x0, y0, cw, ch]);
    },
    cells: [],
    /** Combine into one RGBA texture. Each cell's colour is rescaled so its mean linear albedo is 0.4: the
     *  shader multiplies by canopyColor()/0.4, which keeps the cards and the terrain's far field in step. */
    finish(aniso) {
      const col = c.getImageData(0, 0, w, h).data, msk = m.getImageData(0, 0, w, h).data, out = new Uint8Array(w * h * 4);
      const lin = new Float32Array(256), enc = (v) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
      for (let i = 0; i < 256; i++) { const v = i / 255; lin[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
      for (let i = 0; i < w * h; i++) { out[i * 4] = col[i * 4]; out[i * 4 + 1] = col[i * 4 + 1]; out[i * 4 + 2] = col[i * 4 + 2]; out[i * 4 + 3] = msk[i * 4]; }
      for (const [x0, y0, cw, ch] of S.cells) {
        const sum = [0, 0, 0]; let n = 0;
        for (let y = y0; y < y0 + ch; y += 2) for (let x = x0; x < x0 + cw; x += 2) { const i = (y * w + x) * 4; if (out[i + 3] > 128) { sum[0] += lin[out[i]]; sum[1] += lin[out[i + 1]]; sum[2] += lin[out[i + 2]]; n++; } }
        const k = sum.map((s) => 0.4 * n / Math.max(s, 1e-6));
        for (let y = y0; y < y0 + ch; y++) for (let x = x0; x < x0 + cw; x++) { const i = (y * w + x) * 4; for (let j = 0; j < 3; j++) out[i + j] = enc(Math.min(1, lin[out[i + j]] * k[j])); }
      }
      const t = new THREE.DataTexture(out, w, h, THREE.RGBAFormat);
      t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
      t.anisotropy = aniso; t.needsUpdate = true; return t;
    },
  };
  return S;
}

const STRAW = [206, 188, 142], STEM = [182, 162, 112], HEAD = [198, 172, 114], HEADHI = [232, 214, 162], HEADLO = [146, 122, 74], AWN = [230, 216, 174], LEAFDRY = [188, 168, 122];
// A ripe wheat head: paired spikelets braided up a rachis that curves over under its own weight, in a fan of awns.
// (x,y) is the neck, a0 the stalk's direction there (radians from vertical), nod how far the tip turns over.
function wheatHead(S, r, x, y, a0, nod, len, s, d) {
  const n = 17, pts = []; let px = x, py = y;
  for (let i = 0; i < n; i++) { const t = i / (n - 1), a = a0 + nod * t * t; px += Math.sin(a) * len / n; py += Math.cos(a) * len / n; pts.push([px, py, a, i % 2 ? 1 : -1, Math.sin(Math.PI * Math.min(1, t * 1.2 + 0.1)) * 0.5 + 0.55]); }
  const aw = Math.max(0.95 * s, 0.7), al = r.range(0.8, 1.15);
  for (const [cx, cy, a, sd] of pts) { const l = r.range(46, 84) * s * al, aa = a + sd * r.range(0.1, 0.42); S.line(cx, cy, cx + Math.sin(aa) * l, cy + Math.cos(aa) * l, aw, AWN, d * r.range(0.85, 1.06), 0.72); }
  for (const [cx, cy, a, sd, f] of pts) {
    const nx = Math.cos(a), ny = -Math.sin(a), k = d * r.range(0.84, 1.06), ex = cx + sd * nx * 2.5 * s * f, ey = cy + sd * ny * 2.5 * s * f, rot = -a - sd * 0.28;
    S.ell(ex - Math.sin(a) * 1.2 * s, ey - Math.cos(a) * 1.2 * s, 3.7 * s * f, 7.6 * s, rot, HEADLO, k);
    S.ell(ex + sd * nx * 0.5 * s, ey + sd * ny * 0.5 * s, 3.1 * s * f, 6.9 * s, rot, HEAD, k);
    S.line(ex + sd * nx * 1.2 * s * f - Math.sin(a) * 3.5 * s, ey + sd * ny * 1.2 * s * f - Math.cos(a) * 3.5 * s, ex + sd * nx * 2 * s * f + Math.sin(a) * 5 * s, ey + sd * ny * 2 * s * f + Math.cos(a) * 5 * s, Math.max(0.85 * s, 0.6), HEADHI, k, 1);
  }
}
// One tiller: a thin straight stem, one or two dried leaves hanging from it, and the head.
function tiller(S, r, x, s, d, hMin = 700, hMax = 860) {
  const top = r.range(hMin, hMax) * s, lean = r.range(-55, 55) * s, nx = x + lean, a0 = Math.atan2(lean * 1.4, top);
  S.taper(x, 0, x + lean * 0.25, top * 0.5, nx, top, 3.3 * s, 2.0 * s, STEM, d * 0.92);
  S.taper(x - 0.6 * s, 0, x + lean * 0.25 - 0.6 * s, top * 0.5, nx - 0.4 * s, top, 1.4 * s, 0.9 * s, STRAW, d * 1.06);
  for (let i = 0, n = 1 + (r() * 2.2 | 0); i < n; i++) {
    const t = r.range(0.18, 0.7), y0 = top * t, x0 = x + lean * t * t, dir = r.sign(), len = r.range(110, 250) * s, drop = r.range(-0.5, 0.55);
    S.taper(x0, y0, x0 + dir * len * 0.35, y0 + len * 0.7, x0 + dir * len * r.range(0.5, 0.9), y0 + len * drop, 6 * s, 0.9 * s, LEAFDRY, d * r.range(0.6, 1.0));
  }
  wheatHead(S, r, nx, top - 2 * s, a0, r.sign() * r.range(0.25, 1.7) * (r() < 0.75 ? 1 : 0.3), r.range(82, 112) * s, s, d * r.range(0.9, 1.08));
}
// A stand of grass blades rooted anywhere between x0 and x1: thin, curved, some arching right over, the dead ones kinked.
function sward(S, r, x0, x1, hgt, s, pal, { n = 60, wid = 4.4, dead = 0.25, dim = 1, arch = 0.3 } = {}) {
  const bl = [];
  for (let i = 0; i < n; i++) bl.push([r.range(x0, x1), hgt * (0.3 + 0.7 * Math.pow(r(), 0.7)), r.range(-1, 1), r.range(0.5, 1.12), r(), r(), r()]);
  bl.sort((a, b) => a[3] - b[3]);
  for (const [x, h, lean, sh, pick, drop, kind] of bl) {
    const isDead = kind < dead, rgb = isDead ? pal[pal.length - 1 - ((pick * 2) | 0)] : pal[Math.min(pal.length - 3, (pick * (pal.length - 2)) | 0)], w0 = wid * s * r.range(0.6, 1.2);
    if (isDead && drop < 0.5) {                      // broken over part way up
      const kx = x + lean * h * 0.12, ky = h * r.range(0.3, 0.55), tx = kx + r.sign() * h * r.range(0.25, 0.5), ty = ky + h * r.range(-0.2, 0.15);
      S.taper(x, 0, x + lean * h * 0.03, ky * 0.5, kx, ky, w0, w0 * 0.8, rgb, sh * dim); S.taper(kx, ky, (kx + tx) / 2, ky + h * 0.06, tx, ty, w0 * 0.8, 0.7 * s, rgb, sh * dim * 1.05);
    } else if (drop < arch) {                        // arches over and hangs its tip
      const tx = x + lean * h * 0.75 + Math.sign(lean || 1) * h * 0.15, ty = h * r.range(0.45, 0.8);
      S.taper(x, 0, x + lean * h * 0.3, h * 1.15, tx, ty, w0, 0.7 * s, rgb, sh * dim);
    } else S.taper(x, 0, x + lean * h * 0.12, h * 0.7, x + lean * h * 0.42, h, w0, 0.7 * s, rgb, sh * dim);
  }
}
// Smooth brome: a fine stalk carrying a loose, one-sided, nodding panicle of slender spikelets.
function brome(S, r, x, hgt, s, rgb, dim = 1) {
  const lean = r.range(-0.12, 0.12) * hgt, top = hgt * r.range(0.86, 1), side = r.sign();
  S.taper(x, 0, x + lean * 0.3, top * 0.5, x + lean, top * 0.8, 2.2 * s, 1.3 * s, rgb, dim * 0.88);
  S.taper(x + lean, top * 0.8, x + lean + side * 8 * s, top * 0.95, x + lean + side * 40 * s, top, 1.3 * s, 0.8 * s, rgb, dim * 0.9);
  for (let i = 0; i < 11; i++) { const t = i / 10, bx = x + lean + side * 40 * s * t * t, by = top * (0.8 + 0.2 * (1 - (1 - t) * (1 - t))), l = r.range(28, 70) * s * (1.1 - 0.5 * t), sd = r() < 0.75 ? side : -side;
    const ex = bx + sd * l * r.range(0.5, 0.95), ey = by - l * r.range(0.05, 0.6);
    S.taper(bx, by, bx + sd * l * 0.5, by + l * 0.15, ex, ey, 0.9 * s, 0.7 * s, rgb, dim * 0.9, 0.8);
    S.ell(ex + sd * 1.5 * s, ey - 7 * s, 2.3 * s, 9.5 * s, sd * 0.25, rgb, dim * r.range(0.85, 1.15)); S.line(ex + sd * 1.5 * s, ey - 15 * s, ex + sd * 2.5 * s, ey - 24 * s, Math.max(0.7, 0.7 * s), rgb, dim, 0.6); }
}
// Foxtail barley: a short bristly spike that nods and catches the light.
function foxtail(S, r, x, hgt, s, rgb, dim = 1) {
  const lean = r.range(-0.25, 0.25) * hgt, top = hgt * r.range(0.7, 1);
  S.taper(x, 0, x + lean * 0.3, top * 0.5, x + lean, top, 2 * s, 1.1 * s, rgb, dim * 0.85);
  const a0 = Math.atan2(lean, top), nod = r.sign() * r.range(0.3, 1.2), len = r.range(46, 76) * s; let px = x + lean, py = top;
  for (let i = 0; i < 14; i++) { const t = i / 13, a = a0 + nod * t; px += Math.sin(a) * len / 14; py += Math.cos(a) * len / 14;
    for (const sd of [-1, 1]) { const aa = a + sd * r.range(0.25, 0.7), l = r.range(22, 46) * s; S.line(px, py, px + Math.sin(aa) * l, py + Math.cos(aa) * l, Math.max(0.7, 0.75 * s), rgb, dim * r.range(0.95, 1.2), 0.6); }
    S.ell(px, py, 2.6 * s, 4.4 * s, -a, rgb, dim * r.range(0.8, 1.05)); }
}
// Last year's big bluestem: stiff bleached culms, jointed, a few curled leaf remnants, the seed long gone.
function bluestem(S, r, x, hgt, s, rgb, dim = 1) {
  const lean = r.range(-0.2, 0.2) * hgt, top = hgt * r.range(0.6, 1);
  S.taper(x, 0, x + lean * 0.4, top * 0.5, x + lean, top, 3.4 * s, 1.5 * s, rgb, dim * r.range(0.8, 1.05));
  for (let i = 0; i < 4; i++) { const t = r.range(0.15, 0.85), px = x + lean * t * t * 0.9 + lean * t * 0.1, py = top * t, dir = r.sign(), l = r.range(50, 150) * s;
    S.ell(px, py, 2.6 * s, 3.2 * s, 0, rgb, dim * 0.7);
    S.taper(px, py, px + dir * l * 0.3, py + l * 0.5, px + dir * l * r.range(0.4, 0.9), py + l * r.range(-0.3, 0.3), 4 * s, 0.8 * s, rgb, dim * r.range(0.75, 1.1)); }
  for (let i = 0; i < 3; i++) { const a = r.range(-0.5, 0.5), l = r.range(40, 80) * s; S.taper(x + lean, top, x + lean + Math.sin(a) * l * 0.5, top + l * 0.5, x + lean + Math.sin(a) * l, top + Math.cos(a) * l, 2.2 * s, 0.9 * s, rgb, dim * 1.05, 0.8); }
}
function stubs(S, r, x0, x1, hgt, s, n, dim = 1) {
  for (let i = 0; i < n; i++) { const x = r.range(x0, x1), h = hgt * r.range(0.45, 1), lean = r.range(-0.18, 0.18) * h, d = dim * r.range(0.7, 1.1), wd = r.range(3.4, 5) * s;
    S.taper(x, 0, x + lean * 0.5, h * 0.5, x + lean, h, wd, wd * 0.9, [206, 186, 136], d); S.ell(x + lean, h, wd * 0.5, wd * 0.5, 0, [128, 110, 72], d); }
}
// A weedy roadside forb: a branching stem, narrow leaves, a few small ragged yellow flower heads.
function forb(S, r, x, hgt, s) {
  const lean = r.range(-40, 40) * s, G = [112, 128, 70];
  S.taper(x, 0, x + lean * 0.3, hgt * 0.5, x + lean, hgt * 0.9, 5.5 * s, 2 * s, [104, 116, 66], 0.9);
  const tips = [[x + lean, hgt * 0.9]];
  for (let i = 0; i < 5; i++) { const t = r.range(0.35, 0.8), dir = i % 2 ? 1 : -1, px = x + lean * t * t, py = hgt * 0.9 * t, len = r.range(90, 190) * s;
    const ex = px + dir * len * r.range(0.3, 0.6), ey = py + len * r.range(0.6, 0.9);
    S.taper(px, py, px + dir * len * 0.3, py + len * 0.3, ex, ey, 3 * s, 1.4 * s, [104, 116, 66], 0.85); tips.push([ex, ey]); }
  for (let i = 0; i < 26; i++) { const t = r.range(0.06, 0.88), dir = r.sign(), px = x + lean * t * t + r.range(-4, 4) * s, py = hgt * 0.9 * t, len = r.range(34, 80) * s * (1.2 - t * 0.6), drop = r.range(-0.5, 0.5);
    S.taper(px, py, px + dir * len * 0.5, py + len * (0.45 + drop * 0.3), px + dir * len, py + len * drop, 9 * s, 1 * s, G, r.range(0.6, 1.1)); }
  for (const [fx, fy] of tips) { if (r() < 0.25) continue; const rr = r.range(6, 11) * s, n = 7 + (r() * 5 | 0), squash = r.range(0.45, 1);
    for (let i = 0; i < n; i++) { const a = i / n * 6.283 + r.range(-0.25, 0.25), l = rr * r.range(0.7, 1.15); S.taper(fx, fy, fx + Math.cos(a) * l * 0.5, fy + Math.sin(a) * l * 0.5 * squash, fx + Math.cos(a) * l, fy + Math.sin(a) * l * squash, 3.2 * s, 1.2 * s, [208, 176, 70], r.range(0.75, 1.05)); }
    S.ell(fx, fy, rr * 0.3, rr * 0.3 * squash, 0, [96, 72, 36]); }
}
// Sand sagebrush: a low mound of many wiry stems feathered with fine silvery leaves.
function sage(S, r, x, wid, hgt, s) {
  const stems = []; for (let i = 0; i < 46; i++) stems.push([r.range(-1, 1), r.range(0.45, 1), r.range(0.55, 1.1)]);
  stems.sort((a, b) => a[2] - b[2]);
  for (const [dir, hh, sh] of stems) { const bx = x + dir * wid * 0.08, tx = x + dir * wid * 0.48 * hh + r.range(-12, 12) * s, ty = hgt * hh * (1 - 0.35 * dir * dir), cx = bx + (tx - bx) * 0.3, cy = ty * 0.75;
    S.taper(bx, 0, cx, cy, tx, ty, 2.6 * s, 1 * s, [120, 122, 96], sh * 0.8);
    for (let j = 0; j < 22; j++) { const t = r.range(0.25, 1), u = 1 - t, px = u * u * bx + 2 * u * t * cx + t * t * tx, py = 2 * u * t * cy + t * t * ty, a = r.range(-1.3, 1.3) + dir * 0.5, l = r.range(10, 24) * s;
      S.taper(px, py, px + Math.sin(a) * l * 0.5, py + Math.cos(a) * l * 0.6, px + Math.sin(a) * l, py + Math.cos(a) * l, 2.2 * s, 0.8 * s, [168, 178, 142], sh * r.range(0.8, 1.15)); } }
}
// living blades first, then the two dead tones the sward picks for cured ones
const GREEN = [[92, 124, 58], [112, 138, 68], [78, 104, 52], [132, 142, 78], [186, 170, 122], [206, 194, 150]];
const PASTURE = [[108, 124, 64], [138, 136, 80], [88, 100, 54], [160, 148, 96], [190, 172, 124], [208, 196, 152]];
const CURED = [[188, 170, 124], [206, 192, 148], [164, 146, 104]];

function buildSheets(aniso) {
  const r = makeRng(4242);
  // near sheet: 2048 x 2048 in cells 1024 tall, a millimetre per texel
  const A = makeSheet(2048, 2048);
  // ripe wheat: four tufts of a few tillers each
  for (let i = 0; i < 4; i++) A.cell(i * 256, 0, 256, 1024, STRAW, () => { const xs = []; for (let j = 0, n = 4 + (i % 2); j < n; j++) xs.push([r(), 128 + r.range(-78, 78)]); xs.sort((a, b) => a[0] - b[0]); for (const [d, x] of xs) tiller(A, r, x, 1, 0.72 + 0.34 * d); });
  // brome in seed over a base of blades, twice
  for (let i = 0; i < 2; i++) A.cell(1024 + i * 256, 0, 256, 1024, GREEN[3], () => { sward(A, r, 40, 216, 560, 1, GREEN, { n: 54, dead: 0.3 }); for (let j = 0; j < 4; j++) brome(A, r, 128 + r.range(-70, 70), r.range(760, 1000), 1.1, CURED[j % 3], r.range(0.85, 1.05)); });
  // foxtail barley
  A.cell(1536, 0, 256, 1024, GREEN[3], () => { sward(A, r, 50, 206, 620, 1.2, GREEN, { n: 34, dead: 0.2 }); for (let j = 0; j < 9; j++) foxtail(A, r, 128 + r.range(-80, 80), r.range(600, 940), 1.5, CURED[(j % 2) + 0], r.range(0.9, 1.1)); });
  // dead bluestem
  A.cell(1792, 0, 256, 1024, CURED[0], () => { for (let j = 0; j < 9; j++) bluestem(A, r, 128 + r.range(-70, 70), r.range(700, 990), 1, CURED[j % 3], r.range(0.75, 1.05)); sward(A, r, 60, 196, 420, 1, [CURED[0], CURED[2], CURED[0], CURED[1], CURED[0], CURED[1]], { n: 26, dead: 0.6 }); });
  // short living undergrowth, twice
  // (eight square cells, so a short card keeps the blades' true proportions)
  for (let i = 0; i < 8; i++) A.cell((i >> 2) * 256, 1024 + (i & 3) * 256, 256, 256, GREEN[0], () => {                       // rooted in a clump and kept inside the cell, or a lone tuft shows cut edges
    for (let j = 0; j < 34; j++) { const q = r.range(-1, 1), x = 128 + q * 72, h = 236 * (0.35 + 0.65 * Math.pow(r(), 0.7)) * (1 - 0.35 * q * q);
      sward(A, r, x, x + 0.5, Math.min(h, (118 - Math.abs(x - 128)) * 1.9), 1, GREEN, { n: 1, dead: 0.2 + 0.08 * (i & 3), wid: 3.1, arch: 0.45 }); } });
  // pasture bunch grass, twice
  for (let i = 0; i < 2; i++) A.cell(512 + i * 256, 1024, 256, 1024, PASTURE[1], () => sward(A, r, 70, 186, 980, 1.7, PASTURE, { n: 58, dead: 0.34, wid: 3.4, arch: 0.4 }));
  A.cell(1024, 1024, 256, 1024, [92, 116, 60], () => forb(A, r, 128, 1000, 1.25));
  A.cell(1280, 1024, 512, 1024, [150, 160, 126], () => sage(A, r, 256, 500, 980, 2));
  A.cell(1792, 1024, 128, 1024, [200, 180, 130], () => stubs(A, r, 22, 106, 980, 2.6, 7));
  // card sheet: 4 x 2 cells of 512, each a metre or so of plants that tiles sideways
  const B = makeSheet(2048, 1024);
  const many = (n, fn) => { const xs = []; for (let i = 0; i < n; i++) xs.push([r(), (i + r()) / n * 512]); xs.sort((a, b) => a[0] - b[0]); for (const [d, x] of xs) fn(x, 0.6 + 0.48 * d); };
  for (let i = 0; i < 2; i++) B.cell(i * 512, 0, 512, 512, STRAW, () => many(64, (x, d) => tiller(B, r, x, 0.5, d, 740, 860)), true);
  for (let i = 0; i < 2; i++) B.cell(1024 + i * 512, 0, 512, 512, PASTURE[1], () => { sward(B, r, 0, 512, 400, 0.8, PASTURE, { n: 230, dead: 0.34, wid: 3.6 }); many(5, (x, d) => bluestem(B, r, x, r.range(380, 505), 0.6, CURED[0], d)); }, true);
  B.cell(0, 512, 512, 512, [200, 180, 130], () => stubs(B, r, 0, 512, 470, 1.1, 60), true);
  B.cell(512, 512, 512, 512, CURED[0], () => { sward(B, r, 0, 512, 300, 0.8, GREEN, { n: 150, dead: 0.5, wid: 3.4 }); many(22, (x, d) => bluestem(B, r, x, r.range(360, 505), 0.62, CURED[(x | 0) % 3], d)); }, true);
  for (let i = 0; i < 2; i++) B.cell(1024 + i * 512, 512, 512, 512, GREEN[3], () => { sward(B, r, 0, 512, 330, 0.8, GREEN, { n: 240, dead: 0.3, wid: 3.4 });
    many(14, (x, d) => (r() < 0.6 ? brome(B, r, x, r.range(380, 505), 0.62, CURED[(x | 0) % 3], d) : foxtail(B, r, x, r.range(300, 440), 0.8, CURED[0], d))); if (i) forb(B, r, r.range(100, 400), r.range(380, 480), 0.6); }, true);
  return { near: A.finish(aniso), card: B.finish(aniso) };
}

// ---------------------------------------------------------------- geometry
// One chunk of cards. position = (across -0.5..0.5, up 0..1, card number in its cell); aCell = cell in the chunk.
function buildChunk(ring) {
  const { cells, cards, segs } = ring, vpc = (segs + 1) * 2, n = cells * cells * cards;
  const pos = new Float32Array(n * vpc * 3), cell = new Float32Array(n * vpc * 2), idx = new Uint32Array(n * segs * 6);
  let v = 0, o = 0;
  // card 0 of every cell first, so the thinned outer chunks can draw just the start of the index buffer
  for (let k = 0; k < cards; k++) for (let cz = 0; cz < cells; cz++) for (let cx = 0; cx < cells; cx++) {
    const b = v;
    for (let s = 0; s <= segs; s++) for (let e = 0; e < 2; e++) { pos[v * 3] = e - 0.5; pos[v * 3 + 1] = s / segs; pos[v * 3 + 2] = k; cell[v * 2] = cx; cell[v * 2 + 1] = cz; v++; }
    for (let s = 0; s < segs; s++) { const a = b + s * 2; idx[o++] = a; idx[o++] = a + 1; idx[o++] = a + 2; idx[o++] = a + 1; idx[o++] = a + 3; idx[o++] = a + 2; }
  }
  return { pos: new THREE.BufferAttribute(pos, 3), cell: new THREE.BufferAttribute(cell, 2), idx: new THREE.BufferAttribute(idx, 1), perCard: segs * 6 * cells * cells };
}

const VERT_PARS = /* glsl */`
attribute vec2 aCell; attribute vec3 aChunk;      // chunk origin x, z; 1 if a farmyard is close
uniform vec4 uLod;                                // fade in from..to, fade out from..to (metres)
uniform vec4 uTruckBox;                           // truck x, z, forward x, forward z
uniform float uCell, uSegs, uThin; uniform vec2 uSheet;
varying vec2 vGUv; varying vec4 vTint; varying vec3 vGN; varying vec4 vUp;   // vUp: height along the card, seen from above, sun reaching it
`;
// Everything about a plant is decided here, per vertex, from the hash of its world cell.
const VERT_POS = /* glsl */`
{
  float k=position.z;
  vec2 cw=aChunk.xy+(aCell+.5)*uCell, cid=floor(cw/uCell+.01);
  vec3 h1=hash32(cid+k*17.3+uCell*7.), h2=hash32(cid.yx+k*5.1+31.+uCell*3.);
  vec2 fq=cw+fieldWobble(cw); float rowDir=fieldRowDir(fq);
  // tight across the drill row, loose along it
  vec2 root=cw+(h1.xy-.5)*uCell*(uCell>.2?vec2(.98):rowDir>.5?vec2(.95,.34):vec2(.34,.95));
  float ra=roadDX(root.x), rb=roadDZ(root.y), rdm=min(ra,rb);
  float type=(rdm<14.&&rdm<fieldEdge(root))?4.:fieldTypeR(fq);
  float across=rowDir>.5?cid.y:cid.x, rowCell=step(mod(across,4.),.5);
  vec3 toCam=vec3(uCamPos.x-root.x,0.,uCamPos.z-root.y); float gy=terrainHeight(root); toCam.y=uCamPos.y-gy;
  float dist=length(toCam);
  float Hc=typeHeight(type,patchTone(root));
  // ---- species, size and sprite
  vec2 size=vec2(0.); vec4 rect=vec4(0.); float keep=1., stiff=1., along=0., dry=-1.;
  float dh=smoothstep(RHALF,RHALF+3.2,rdm);       // roadside grass is short by the road and rank in the ditch
#ifdef NEAR
  if(type<.5){ rect=vec4(floor(h1.z*3.999)*256.,0.,256.,1024.); size=vec2(.27,Hc*(1.08+.16*h2.x)); }
  else if(type<1.5){
    if(k<1.5){ rect=vec4(512.+256.*step(.5,h1.z),1024.,256.,1024.); size=vec2(.30,(.6+.6*h2.x)*Hc)*(.8+.4*h2.y); keep=step(h2.z,k<.5?.95:.7); }
    else { rect=vec4(h1.z<.5?1792.:1536.,0.,256.,1024.); size=vec2(.26,.45+.4*h2.x); keep=step(h2.z,.10); }
    stiff=.8; }
  else if(type<2.5){ keep=0.; }
  else if(type<3.5){ rect=vec4(1792.,1024.,128.,1024.); size=vec2(.15,.12+.07*h2.x); keep=step(k,1.5)*rowCell*step(h2.z,.8); stiff=.08; }
  else {
    float cl=vergeClump(root);
    if(k<.5){
      // seed grasses: brome mostly, foxtail by the road, old bluestem and the odd forb or sage in the rank patches
      float pick=h1.z+(cl-.5)*.5;
      if(h2.z<.012&&dh>.6){ rect=vec4(1024.,1024.,256.,1024.); size=vec2(.34,.5+.45*h2.x); dry=.25; }
      else if(h2.z<.02&&dh>.5){ rect=vec4(1280.,1024.,512.,1024.); size=vec2(.62,.36+.2*h2.x); dry=2.; }
      else if(pick>.72){ rect=vec4(1792.,0.,256.,1024.); size=vec2(.26,.55+.5*h2.x)*mix(.5,1.,dh); dry=1.; keep=step(.1,dh); }
      else if(pick<.22||dh<.35){ rect=vec4(1536.,0.,256.,1024.); size=vec2(.2,.3+.3*h2.x)*mix(.6,1.,dh); dry=.8; keep=step(h2.y,.7); }
      else { rect=vec4(1024.+256.*step(.5,h2.y),0.,256.,1024.); size=vec2(.24,.42+.42*h2.x)*mix(.5,1.,dh); dry=.5+.5*smoothstep(.35,.65,cl); keep=step(h2.z,.85); }
    } else {
      // living undergrowth
      rect=vec4(256.*step(.5,h1.z),1024.+256.*floor(h1.x*3.999),256.,256.); size=vec2(1.,.9)*(.17+.16*h2.x+.1*(1.-cl))*mix(.42,1.,dh); dry=.12+.35*smoothstep(.4,.7,cl)+.55*(1.-dh); keep=step(h2.z,(k<1.5?.95:.72)*mix(.85,1.,dh));
    }
    stiff=.85; }
#else
  float wide=uCell/.76;                            // far cards are stretched sideways rather than repeated
  if(type<.5){ rect=vec4(512.*step(.5,h1.z),0.,512.,512.); size=vec2(1.15,Hc*(1.1+.14*h2.x)); }
  else if(type<1.5){ rect=vec4(1024.+512.*step(.5,h1.z),0.,512.,512.); size=vec2(1.2,Hc*(1.2+.5*h2.x)); keep=step(h2.z,.85); stiff=.8; }
  else if(type<2.5){ keep=0.; }
  else if(type<3.5){ rect=vec4(0.,512.,512.,512.); size=vec2(1.25,.2); keep=step(k,.5)*step(h2.z,.7); stiff=.08; along=1.; }
  else { float cl=vergeClump(root), tall=step(.7,h1.z+(cl-.5)*.5);
    rect=tall>.5?vec4(512.,512.,512.,512.):vec4(1024.+512.*step(.5,h2.y),512.,512.,512.);
    size=vec2(1.2,(.5+.3*h2.x+.2*tall)*mix(.4,1.,dh)); dry=mix(.25+.5*smoothstep(.35,.65,cl),.9,tall); stiff=.85;
    keep=smoothstep(.5,.8,dh+(h2.z-.5)*.3); }     // (a wide card of the shoulder's short grass would read as a slab)
  size.x*=mix(1.,wide*.62,step(1.5,wide)); along*=step(wide,1.5);
#endif
  // ---- where nothing grows: the graded road (a few stragglers on its edge), yards, the scoured track
  // the verge thins out toward the gravel plant by plant: a few pioneers in the loose stone, then patches, then a full stand
  if(rdm<8.){ float q=fract(h2.y*13.7+h1.x*5.3), e=rdm+roadRag(root)*.9+(vnoise(root*1.4+17.)-.5)*1.3-(RHALF-.45+2.3*q*sqrt(q)); keep*=step(0.,e)*mix(.5,1.,smoothstep(0.,1.3,e+.5*(h1.y-.5))); }
  if(aChunk.z>.5) keep*=1.-smoothstep(.15,.5,yardMask(root)*(1.+(h1.y-.5)*.9));
  float dmg=damageAt(root); keep*=1.-smoothstep(.3,.62,dmg+(h1.z-.5)*.3);
  // ---- level of detail: stagger each card's range so rings dissolve into one another
  float el=toCam.y/max(dist,1.), fa=1.;            // fa: dissolves a tuft in place, at its full size
#ifdef NEAR
  // each plant has its own range, spread evenly from the start of the hand-over to its end, so the stand thins
  // one plant at a time over the canopy-coloured ground; looked down on, the hand-over starts much closer
  float T=mix(uLod.z*mix(1.,.4,smoothstep(.1,.45,el)),uLod.w,h2.z)*mix(1.,uThin,step(.5,k));
  float lod=1.-smoothstep(T*.82,T,dist);
#else
  float jit=mix(.72,1.,h2.z)*mix(1.,uThin,step(.5,k));
  float lod=(1.-smoothstep(uLod.z*jit,uLod.w*jit,dist))*smoothstep(uLod.x*jit,max(uLod.y*jit,uLod.x*jit+.01),dist+step(uLod.y,.001));
  // seen from well above, cards read as tiles; they bow out and the terrain's own canopy shading carries the field
  // (a gale lays them flat, which turns their broad side to the sky: then they go sooner still)
  float flatd=smoothstep(.7,1.3,windLean(length(windAt(vec3(root.x,gy+.6,root.y)).xz)));
  // (they go one whole card at a time: shrinking, they would end as squat slabs and scattered sticks)
  // (hurricane force: every card in the field is a pale plank seen on its face)
  float ec=mix(.11,.21,fract(h2.x*7.31+h1.y))*mix(1.,.8,flatd);
  if(type<3.5){ vec2 er=uCell>2.?mix(vec2(.017,.048),vec2(.006,.020),flatd):type>.5&&type<1.5?mix(vec2(.045,.13),vec2(.03,.09),flatd):mix(vec2(.12,.24),vec2(.07,.17),flatd); ec=mix(er.x*1.3,er.y,fract(h2.x*7.31+h1.y)); }
  fa=1.-smoothstep(ec*.72,ec,el);
#endif
  if(type>3.5&&keep<.42) keep=0.;                  // a stunted tuft squashed to a few centimetres looks like a scrap of green paper: leave it out
  float grow=keep*lod;
  float H=size.y*mix(.25,1.,grow)*step(.001,grow), W=size.x*step(.001,grow*fa)*mix(.55,1.,min(grow*1.4,1.));
  // the part of the card below the raised terrain shell is not drawn at all
  float v0=clamp((Hc*shellLift(type,dist)-.12)/max(H,.05),0.,.9); if(type>3.5&&v0>.6) W=0.;
  // ---- wind: steady lean, gust fronts rolling downwind, flutter that quickens with the wind
  vec3 wv=windAt(vec3(root.x,gy+.6,root.y)); float ws=length(wv.xz), g=gustAt(root);
  float lean=windLean(ws*(.4+1.25*g))*stiff*(.68+.64*h2.z);
  vec2 wd=wv.xz/max(ws,1e-3); { float wa=(h1.y-.5)*.6; wd=mat2(cos(wa),-sin(wa),sin(wa),cos(wa))*wd; }
  float fl=sin(uTime*(2.6+ws*.22)+h1.x*40.+dot(root,vec2(1.7,2.3)))+.5*sin(uTime*(5.3+ws*.41)+h1.y*40.);
  vec2 bend=wd*(lean*(1.+.11*fl*min(1.,ws*.08)))+vec2(-wd.y,wd.x)*fl*(.012+.0035*min(ws,40.))*stiff;
  bend+=(h2.xy-.5)*.2*stiff;                       // nothing stands dead straight
  bend+=wd*smoothstep(.05,.45,dmg)*1.25;           // combed flat at the edge of the track
  // the truck shoulders plants aside
  vec2 td=root-uTruckBox.xy, tf=uTruckBox.zw; vec2 tl=vec2(dot(td,vec2(-tf.y,tf.x)),dot(td,tf));
  vec2 tq=max(abs(tl)-vec2(1.02,3.05),0.); float push=1.-smoothstep(.1,1.3,length(tq));
  if(push>0.){ vec2 o=td/max(length(td),.01); bend=mix(bend,o*1.45,push); H*=mix(1.,.8,push); }
  float th=min(length(bend),1.5); vec2 bd=bend/max(length(bend),1e-4);
  // a card is a chain of equal segments, each tipped further over: the stalk bends but never stretches.
  // In a gale the bend moves down to the root and the crop lies flat.
  float pw=mix(1.,.16,smoothstep(.8,1.4,th)), y=0., x=0., yt=0., t=mix(v0,1.,position.y), sl=1./uSegs;
  for(int i=0;i<4;i++){ float fi=float(i); if(fi>=uSegs) break; float f=clamp((t-fi*sl)/sl,0.,1.); float a=th*pow((fi+.5)*sl,pw); x+=sin(a)*sl*f; y+=cos(a)*sl*f; yt+=cos(a)*sl; }
  // ---- face roughly toward the camera, with a twist per plant; stubble rows lie along their rows
  vec2 tc=normalize(toCam.xz+vec2(1e-4)), perp=vec2(-tc.y,tc.x);
  float tw=(h1.z-.5)*mix(1.7,2.4,step(.5,k)); perp=mat2(cos(tw),-sin(tw),sin(tw),cos(tw))*perp;
  perp=mix(perp,rowDir>.5?vec2(1.,0.):vec2(0.,1.),along);
  vec3 wp=vec3(root.x,gy-.02,root.y)+vec3(bd.x,0.,bd.y)*(x*H)+vec3(0.,y*H,0.)+vec3(perp.x,0.,perp.y)*(position.x*W);
  transformed=wp;
  vGUv=(rect.xy+vec2(position.x+.5,t)*rect.zw*vec2(1.,.985)+vec2(0.,2.))/uSheet;
  // colour: the field's canopy colour, the gust's sheen, and each plant its own shade
  vec3 tint=canopyColor(type,root);
  if(dry>-.5) tint=dry>1.5?vec3(.20,.225,.16):mix(tint,vergeTone(clamp(dry,0.,1.)),.75);
  tint*=gustTone(type,g)*(1.+(h1.x-.5)*(uCell<.2?.44:uCell<1.?.22:.05))*mix(vec3(1.05,1.,.92),vec3(.95,1.,1.07),h2.y);
  // the low sun only reaches the top of a stand, or its upwind edge
  // (heights are measured on the plant as it would stand upright and full grown: neither the wind that presses the field flat
  // nor the shrinking of a card on its way out puts it in the shade)
  float yv=y/max(yt,.2)*max(H,min(size.y,Hc*1.1)), sunV=type>.5&&type<1.5?smoothstep(.0,.16,yv):smoothstep(Hc-.34,Hc-.03,yv);     // bunch grass stands open to the sun
  if(rdm<45.) sunV=cropSun(vec3(wp.x,gy+yv*typeHeight(type,.5)/max(Hc,.05)+.03,wp.z),gy,aChunk.z);
  float bunch=type>.5&&type<1.5?1.:0., upF=mix(smoothstep(.04,.3,el)*(uCell>.2?1.:0.),smoothstep(.02,.13,el),bunch), topSun=1.;
  upF=max(upF,bunch*(1.-smoothstep(.35,.95,lod)));      // a tuft shrinking away at the ring's end must not sink into its neighbours' shade on the way
  if(upF>0.&&rdm<45.) topSun=cropSun(vec3(wp.x,gy+max(H*.8,Hc*.95),wp.z),gy,aChunk.z);      // from above a tuft shows its top, in whatever shade that stands
  vTint=vec4(tint*2.5*(type<.5&&uCell>.2?mix(1.,.76,smoothstep(.03,.22,toCam.y/max(dist,1.))):1.),smoothstep(0.,.3,grow)*fa); vUp=vec4(t,upF,max(.1+.9*sunV,upF*topSun*mix(.8,1.,bunch)),position.x+(type>3.5?2.:0.));     // (open bunch grass is lit to its foot from above)
  vec2 fn=vec2(-perp.y,perp.x); fn*=sign(dot(fn,tc)+1e-4);
  vGN=normalize(vec3(0.,1.,0.)+vec3(bd.x,0.,bd.y)*th*.35+vec3(fn.x,0.,fn.y)*.22);
}
`;
const FRAG_PARS = /* glsl */`
uniform sampler2D tSheet; uniform vec3 uShade; uniform vec2 uSheet;   // uShade: coverage gain per mip, unused, occlusion at the root
varying vec2 vGUv; varying vec4 vTint; varying vec3 vGN; varying vec4 vUp;
`;
const FRAG_COLOR = /* glsl */`
{ vec4 t=texture2D(tSheet,vGUv);
  // close up, edges are resolved to a pixel; minified, a blade thinner than a pixel must keep its share of
  // coverage or the stand thins out and sparkles with distance
  vec2 tx=vGUv*uSheet; float lod=max(0.,.5*log2(max(max(dot(dFdx(tx),dFdx(tx)),dot(dFdy(tx),dFdy(tx))),1e-8)));
  float sharp=clamp((t.a-.42)/max(fwidth(t.a),.06)+.5,0.,1.);
  float a=mix(sharp,clamp(t.a*(1.+uShade.x*lod),0.,1.),smoothstep(0.,1.5,lod))*vTint.a;
  // a clump stands on a round, ragged foot: a card cut off straight at the root draws a ledge across the ground
#ifndef NEAR
  if(vUp.w>1.){ float c=(vUp.w-2.)*2., k=vnoise(vec2(vUp.w*17.+vTint.x*91.,vTint.y*57.)); a*=smoothstep(0.,.14,vUp.x-.10*c*c-.22*k*k*vUp.y); }
#else
  { float c=(vUp.w>1.?vUp.w-2.:vUp.w)*2., k=vnoise(vec2(vUp.w*31.+vTint.x*91.,vTint.y*57.)); a*=smoothstep(0.,.10,vUp.x-.04*c*c-.10*k*k); }
#endif
  if(a<.05) discard;
  // deep in the stand only skylight arrives
  // (seen from above, the far cards show only their tops, so the gradient is flattened there)
  float lift=max(smoothstep(0.,.75,vUp.x),vUp.y*.9);
  diffuseColor=vec4(t.rgb*vTint.rgb*mix(uShade.z,1.,lift),a);
  tiSunMul=vUp.z; }
`;

export async function create(ctx) {
  const { U, scene, camera, renderer } = ctx;
  const sheets = buildSheets(Math.min(ctx.quality.aniso || 8, renderer.capabilities.getMaxAnisotropy()));
  const truckBox = { value: new THREE.Vector4(0, 1e6, 0, -1) };
  const rings = RINGS.map((ring) => {
    const chunk = buildChunk(ring), near = ring.name === 'near';
    const uniforms = {
      tSheet: { value: near ? sheets.near : sheets.card }, uLod: { value: new THREE.Vector4() }, uTruckBox: truckBox,
      uSheet: { value: new THREE.Vector2(2048, near ? 2048 : 1024) },
      uCell: { value: ring.cell }, uSegs: { value: ring.segs }, uThin: { value: ring.name === 'far' ? 1 : 0.62 },
      uShade: { value: new THREE.Vector3(near ? 0.14 : 0.45, 0, near ? 0.38 : 0.45) },
    };
    const mat = patchGround(new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0, side: THREE.DoubleSide, alphaToCoverage: true }), U, {
      vertPars: VERT_PARS, vertPos: VERT_POS, fragPars: FRAG_PARS, fragColor: FRAG_COLOR,
      fragRough: 'roughnessFactor=.86;', fragMetal: 'metalnessFactor=0.;',
      fragNormal: 'normal=normalize((viewMatrix*vec4(vGN,0.)).xyz);',
      // (no glassy highlight: at this sun angle a flat card would flash white from edge to edge, where a stand of round, matt stalks only glows)
      // (with the sun behind the camera a card tipped toward it would take the sun twice, as a lit sheet and as a lit stand, and outshine white paint)
      fragOut: '{ vec3 gv=normalize(uCamPos-vTiWorld); float fk=.5+.5*dot(normalize(gv.xz+vec2(1e-4)),normalize(uSunDir.xz)); fk*=fk; outgoingLight+=vegSun(diffuseColor.rgb,gv,uSunDir)*tiSun*(1.-.22*fk)-.85*fk*reflectedLight.directDiffuse-.94*reflectedLight.directSpecular-.7*reflectedLight.indirectSpecular; }',
    }, uniforms, `grass-${ring.name}`);
    if (near) mat.defines = { ...mat.defines, NEAR: 1 };
    // two draws per ring share the vertex data: every card close in, only card 0 of each cell further out
    const draws = [ring.cards, 1].map((cards, i) => {
      const geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute('position', chunk.pos); geo.setAttribute('aCell', chunk.cell); geo.setIndex(chunk.idx);
      const data = new Float32Array(ring.max * 3), attr = new THREE.InstancedBufferAttribute(data, 3); attr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aChunk', attr); geo.setDrawRange(0, chunk.perCard * cards); geo.instanceCount = 0;
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
      const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false;
      mesh.renderOrder = ring.name === 'near' ? 1 + i : ring.name === 'mid' ? 3 + i : 5 + i;   // front to back, the terrain last
      scene.add(mesh); return { geo, data, attr, mesh };
    });
    return { ...ring, uniforms, draws, size: ring.cell * ring.cells, keys: new Float32Array(ring.max), order: new Uint16Array(ring.max), ox: new Float32Array(ring.max), oz: new Float32Array(ring.max) };
  });
  const corn = await createCorn(ctx, truckBox);

  // wholly inside a corn field, clear of its ragged edge and of any road's verge
  const allCorn = (x, z, S) => isCorn(x - 2, z - 2) && isCorn(x + S + 2, z - 2) && isCorn(x - 2, z + S + 2) && isCorn(x + S + 2, z + S + 2) && roadDist(x + S / 2, z + S / 2) > 14 + S * 0.71;
  let scale = 1;
  const frustum = new THREE.Frustum(), pv = new THREE.Matrix4(), sphere = new THREE.Sphere();
  function setQuality(q) {
    scale = Math.sqrt(q.grass || 1);
    for (const r of rings) { const k = r.name === 'far' ? 1 : scale; r.uniforms.uLod.value.set(r.r[0] * (r.name === 'mid' ? scale : 1), r.r[1] * (r.name === 'mid' ? scale : 1), r.r[2] * k, r.r[3] * k); }
    rings[2].uniforms.uLod.value.x = rings[1].uniforms.uLod.value.z * 0.95; rings[2].uniforms.uLod.value.y = rings[1].uniforms.uLod.value.w;
    corn.setQuality(q);
  }
  setQuality(ctx.quality);

  function update() {
    const c = camera.position, t = ctx.truck;
    // (a truck in the air parts no grass)
    if (t) truckBox.value.set(t.pos.x, t.state === 'loft' && t.pos.y > terrainHeight(t.pos.x, t.pos.z) + 0.9 ? 1e6 : t.pos.z, Math.sin(t.yaw), -Math.cos(t.yaw));
    pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); frustum.setFromProjectionMatrix(pv);
    for (const r of rings) {
      const S = r.size, lod = r.uniforms.uLod.value, R = lod.w, n = Math.ceil(R / S) + 1, cx = Math.floor(c.x / S), cz = Math.floor(c.z / S);
      let count = 0;
      for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
        const x = (cx + i) * S, z = (cz + j) * S, mx = x + S / 2, mz = z + S / 2;
        const dx = Math.max(Math.abs(mx - c.x) - S / 2, 0), dz = Math.max(Math.abs(mz - c.z) - S / 2, 0), d = Math.hypot(dx, dz);
        if (d > R || count >= r.max) continue;
        if (lod.x > 0 && Math.hypot(Math.abs(mx - c.x) + S / 2, Math.abs(mz - c.z) + S / 2, c.y - 2) < lod.x * 0.7) continue;   // wholly inside the finer ring
        if (allCorn(x, z, S)) continue;                                                                       // corn.js draws those plants
        sphere.center.set(mx, terrainHeight(mx, mz) + 0.4, mz); sphere.radius = S * 0.72 + 1.6;
        if (!frustum.intersectsSphere(sphere)) continue;
        // insertion sort, nearest first, so close plants fill the depth buffer before distant ones are shaded
        let k = count++; while (k > 0 && r.keys[k - 1] > d) { r.keys[k] = r.keys[k - 1]; r.ox[k] = r.ox[k - 1]; r.oz[k] = r.oz[k - 1]; k--; }
        r.keys[k] = d; r.ox[k] = x; r.oz[k] = z;
      }
      const split = r.name === 'far' ? 1e9 : lod.w * 0.62;   // beyond this only card 0 survives
      let a = 0, b = 0; const [full, thin] = r.draws;
      for (let k = 0; k < count; k++) {
        const x = r.ox[k], z = r.oz[k]; let yard = 0;
        for (const f of FARMS) if (Math.abs(f.x - x - S / 2) < S / 2 + f.r + 420 && Math.abs(f.z - z - S / 2) < S / 2 + f.r + 420) { yard = 1; break; }
        const dst = r.keys[k] > split ? thin : full, o = (dst === thin ? b++ : a++) * 3;
        dst.data[o] = x; dst.data[o + 1] = z; dst.data[o + 2] = yard;
      }
      full.geo.instanceCount = a; thin.geo.instanceCount = b; full.mesh.visible = a > 0; thin.mesh.visible = b > 0;
      full.attr.needsUpdate = thin.attr.needsUpdate = true;
    }
    corn.update(frustum);
  }
  return { update, setQuality, sheets, rings, corn };
}

// Tree growth model. Each tree is grown limb by limb: a tapering trunk with a root flare, main limbs that fork, arch and
// sag under their own weight, three to five orders of branching, and foliage as many small sprig cards fanning out of the
// twigs. After growth the crown is voxelised and the light inside it is solved once on the CPU (sky occlusion plus the
// low sun from either side), so interiors are dark and the sunward rim is bright without any per-frame cost. The same
// vertex data feeds the near meshes and the impostor bake in scenery.js, which is why the two match.
import * as THREE from 'three';
import { makeRng } from '../core/math.js';
import { SUN_DIR } from '../core/config.js';
import { SPRITES, spriteRect } from './roadsideTextures.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const TWIG = 5;                 // aWind.w of wood that is dropped at range (thinner than a pixel there)
const SUN_TAN = SUN_DIR[1] / Math.hypot(SUN_DIR[0], SUN_DIR[2]);

// bark: tint, how pale and smooth the young limbs go, repeats of the bark sheet round the trunk
export const SPECIES = {
  cot: { H: 21, bark: [0.15, 0.135, 0.118], pale: [0.2, 0.19, 0.17], ppm: 11.5, bare: 2, variants: 4, strip: [24, 46], snapT: [62, 86], snapY: [2.2, 5.5], leafTint: [1, 1, 1] },
  elm: { H: 12.5, bark: [0.14, 0.125, 0.105], pale: [0.17, 0.155, 0.135], ppm: 14, bare: 1, variants: 3, strip: [26, 50], snapT: [64, 88], snapY: [1.6, 4], leafTint: [0.86, 0.9, 0.88] },
  cedar: { H: 8.5, bark: [0.20, 0.13, 0.095], pale: [0.2, 0.14, 0.11], ppm: 19, bare: 1, variants: 3, strip: [38, 66], snapT: [60, 84], snapY: [1.0, 3.2], leafTint: [1, 1, 1] },
  osage: { H: 7.5, bark: [0.24, 0.16, 0.085], pale: [0.2, 0.155, 0.11], ppm: 14, bare: 2, variants: 2, strip: [28, 52], snapT: [84, 110], snapY: [0.8, 2.2], leafTint: [1, 1, 1] },
  plum: { H: 2.3, bark: [0.13, 0.095, 0.08], pale: [0.16, 0.12, 0.1], ppm: 17, bare: 1, variants: 2, strip: [26, 48], snapT: [1e3, 1e3], snapY: [0.3, 0.6], leafTint: [1, 1, 1] },
};
export const SPECIES_KEYS = Object.keys(SPECIES);

class Builder {
  constructor() { this.pos = []; this.nor = []; this.uv = []; this.cen = []; this.dat = []; this.vis = []; this.wnd = []; this.col = []; this.idx = []; this.cards = []; this.wood = []; this.nLeafStart = -1; }
  get n() { return this.pos.length / 3; }
}

/** March a limb: smooth random wander, a pull toward the light, sag under its own weight. Returns its sample points. */
function grow(R, o) {
  const n = Math.max(2, Math.round(o.len / o.seg)), st = o.len / n;
  const pts = [o.p.clone()], rad = [o.r0], dirs = [o.d.clone().normalize()], d = dirs[0].clone(), p = o.p.clone(), w = V(0, 0, 0), r1 = o.r1 ?? o.r0 * 0.25;
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    w.x = w.x * 0.6 + (R() - 0.5) * o.wander; w.y = w.y * 0.6 + (R() - 0.5) * o.wander * 0.7; w.z = w.z * 0.6 + (R() - 0.5) * o.wander;
    d.addScaledVector(w, st); d.y += (o.up || 0) * st;
    // a limb is a chain of old leaders: every so often it sets off in a new direction where one died back
    if (o.kink && i < n && R() < 0.22) { d.x += (R() - 0.5) * o.kink; d.y += (R() - 0.35) * o.kink * 0.7; d.z += (R() - 0.5) * o.kink; }
    d.y -= (o.sag || 0) * st * Math.hypot(d.x, d.z) * (0.3 + t);
    if (o.bias) d.addScaledVector(o.bias, st);
    d.normalize(); p.addScaledVector(d, st);
    pts.push(p.clone()); dirs.push(d.clone()); rad.push(Math.max(0.004, o.r0 + (r1 - o.r0) * Math.pow(t, o.tp || 0.8)));
  }
  return { pts, rad, dirs, len: o.len, n, flex0: o.flex0 || 0, flexG: o.flexG || 0, phase: o.phase ?? R(), ord: o.ord, dead: !!o.dead };
}
const _a = V(0, 0, 0), _b = V(0, 0, 0);
/** Interpolated sample on a limb at fraction t. */
function at(L, t) {
  const f = Math.min(Math.max(t, 0), 1) * L.n, i = Math.min(L.n - 1, Math.floor(f)), k = f - i;
  return { p: L.pts[i].clone().lerp(L.pts[i + 1], k), d: L.dirs[i].clone().lerp(L.dirs[i + 1], k).normalize(), r: L.rad[i] + (L.rad[i + 1] - L.rad[i]) * k, flex: L.flex0 + L.flexG * Math.pow(t, 1.5) };
}
/** Direction leaving `d` at angle `ang`, turned `az` round it (az 0 = horizontal, pi/2 = the upper side). */
function splay(d, ang, az) {
  _a.set(-d.z, 0, d.x); if (_a.lengthSq() < 1e-4) _a.set(1, 0, 0); _a.normalize(); _b.crossVectors(_a, d).normalize(); if (_b.y < 0) _b.negate();
  return d.clone().multiplyScalar(Math.cos(ang)).addScaledVector(_a, Math.sin(ang) * Math.cos(az)).addScaledVector(_b, Math.sin(ang) * Math.sin(az)).normalize();
}

// Which great limb is being built (0 = the bole), so that a limb the wind tears off takes everything it carries with it.
let limbNo = 0;
/** Skin a limb with a tube. `o.flare` adds the buttressed root flare of a trunk. */
function tube(b, L, o = {}) {
  const r0 = L.rad[0], sides = o.sides || (r0 > 0.28 ? 12 : r0 > 0.11 ? 8 : r0 > 0.045 ? 6 : r0 > 0.016 ? 4 : 3);
  if (o.main) limbNo++; else if (L.ord === 0) limbNo = 0;
  const base = b.n, N = L.pts.length, u = V(0, 0, 0), v = V(0, 0, 0), t = V(0, 0, 0), nn = V(0, 0, 0);
  const rep = Math.max(1, Math.round((r0 * 6.283) / 0.75)); let vAcc = o.v0 || 0; const v00 = vAcc;
  const twig = L.ord >= (o.twigOrd ?? 9) ? TWIG : Math.min(L.ord, 4), paleK = o.pale ?? 1, deadK = L.dead ? 1 : 0;
  // parallel-transported frame so the bark does not twist along a curving limb
  t.copy(L.dirs[0]); u.set(Math.abs(t.y) > 0.9 ? 1 : 0, Math.abs(t.y) > 0.9 ? 0 : 1, 0).cross(t).normalize();
  for (let k = 0; k < N; k++) {
    t.copy(L.dirs[k]); u.addScaledVector(t, -u.dot(t)).normalize(); v.crossVectors(t, u);
    if (k > 0) vAcc += L.pts[k].distanceTo(L.pts[k - 1]);
    const p = L.pts[k], tt = k / (N - 1), flex = L.flex0 + L.flexG * Math.pow(tt, 1.5);
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a);
      let r = L.rad[k];
      if (o.flare) { const e = Math.exp(-p.y / (o.flare * 0.55)); r *= 1 + 0.75 * e * (1 + 0.32 * Math.cos(a * 5 + o.flareA) + 0.2 * Math.cos(a * 3 + 1.3 * o.flareA)) + 0.05 * Math.sin(a * 3 + p.y * 1.3 + o.flareA); }
      nn.set(u.x * c + v.x * sn, u.y * c + v.y * sn, u.z * c + v.z * sn);
      b.pos.push(p.x + nn.x * r, p.y + nn.y * r, p.z + nn.z * r); b.nor.push(nn.x, nn.y, nn.z);
      b.uv.push((s / sides) * rep, vAcc / 1.6); b.cen.push(p.x, p.y, p.z);
      b.dat.push(-1, 1); b.wnd.push(flex, L.phase, 0, twig); b.col.push(Math.min(1, Math.max(0, (0.11 - L.rad[k]) / 0.08)) * paleK, deadK, limbNo + (o.main ? Math.min(0.98, (vAcc - v00) / 100) : 0.99));   // wood: limb number . metres along it (/100)
    }
  }
  for (let k = 0; k < N - 1; k++) for (let s = 0; s < sides; s++) { const a = base + k * (sides + 1) + s, c = a + sides + 1; b.idx.push(a, c, a + 1, a + 1, c, c + 1); }
  for (let k = 0; k < N - 1; k++) if (L.rad[k] > 0.07) b.wood.push(L.pts[k].x, L.pts[k].y, L.pts[k].z, 2.4 * L.rad[k] * L.pts[k].distanceTo(L.pts[k + 1]));
  return vAcc;
}

/** One sprig card rooted at `p`, reaching along `axis`. `cc` is the centre of the clump it belongs to (for shading). */
function card(b, R, p, axis, size, sprite, cc, flex, phase, width = 1) {
  const ch = Math.sin(cc.x * 12.9898 + cc.y * 78.233 + cc.z * 37.719) * 43758.5453, clump = ch - Math.floor(ch);
  const n = V(R() - 0.5, R() - 0.2, R() - 0.5); n.addScaledVector(axis, -n.dot(axis)); if (n.lengthSq() < 1e-4) n.set(0, 1, 0).addScaledVector(axis, -axis.y); n.normalize();
  const side = V(0, 0, 0).crossVectors(axis, n), cx = p.x + axis.x * size * 0.5, cy = p.y + axis.y * size * 0.5, cz = p.z + axis.z * size * 0.5;
  // shading normal: mostly the clump's own outward direction so a spray of cards lights as one rounded mass
  const out = V(cx - cc.x, cy - cc.y, cz - cc.z); if (out.lengthSq() < 1e-4) out.copy(axis); out.normalize();
  if (n.dot(out) < 0) n.negate();
  const sn = out.multiplyScalar(0.72).addScaledVector(n, 0.28).normalize();
  const rc = spriteRect(sprite), base = b.n, rnd = 0.04 + 0.92 * R(), hw = size * 0.5 * width, flip = R() < 0.5;
  for (let k = 0; k < 4; k++) {
    const cu = k === 1 || k === 2 ? 1 : 0, cv = k >= 2 ? 1 : 0, sx = (cu * 2 - 1) * hw, sy = cv * size;
    b.pos.push(p.x + side.x * sx + axis.x * sy, p.y + side.y * sx + axis.y * sy, p.z + side.z * sx + axis.z * sy);
    b.nor.push(sn.x, sn.y, sn.z); const uu = flip ? 1 - cu : cu; b.uv.push(rc[0] + (rc[2] - rc[0]) * uu, rc[1] + (rc[3] - rc[1]) * cv);
    b.cen.push(cx, cy, cz); b.dat.push(rnd, 1); b.wnd.push(flex + 0.12 * cv, phase, 0.4 + 0.6 * cv, 0); b.col.push(rnd, 0, clump);
  }
  b.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  b.cards.push(cx, cy, cz, size * size * width * 0.42);
}
/** A fan of sprigs round a twig end. */
function spray(b, R, p, d, cc, o, flex, phase, n, cone, sprites) {
  for (let i = 0; i < n; i++) {
    const ax = splay(d, cone * Math.sqrt(R()) , R() * 6.283); ax.y -= o.droop * R(); ax.normalize();
    card(b, R, p, ax, o.card * (0.75 + 0.5 * R()), sprites[(R() * sprites.length) | 0], cc, flex, phase, o.cardW || 1);
  }
}

/**
 * Generic recursive branching. cfg.ord[k] describes the children a limb of order k throws:
 *   n: [min,max] children, t: [from,to] along the parent, ang: [min,max] rad, len: [min,max] as a share of the parent's
 *   length (scaled by `shape` over t), rr: radius ratio, seg/wander/up/sag: how the child grows, flexG: sway gain.
 */
function branchOut(b, R, cfg, L, order, ctx) {
  const c = cfg.ord[order], leafy = !L.dead;
  if (!c) {
    // terminal twig: sprigs along it and a fan at the tip
    if (leafy) { const e = at(L, 1), m = at(L, 0.55); spray(b, R, e.p, e.d, ctx.cc, cfg.leaf, e.flex, L.phase, cfg.leaf.tip, cfg.leaf.cone, cfg.leaf.sprites);
      if (cfg.leaf.mid) spray(b, R, m.p, m.d, ctx.cc, cfg.leaf, m.flex, L.phase, cfg.leaf.mid, 1.3, cfg.leaf.sprites);
      // a share of the outer twigs are bare beyond their leaves; they are what breaks the outline of a real crown
      if (R() < (cfg.leaf.bareTip || 0)) card(b, R, e.p, splay(e.d, 0.5 * R(), R() * 6.283), cfg.leaf.card * (1.1 + 0.6 * R()), SPRITES.dead[(R() * 3) | 0], ctx.cc, e.flex, L.phase, 0.8); }
    else if (R() < 0.5) { const e = at(L, 0.7); card(b, R, e.p, e.d, cfg.leaf.card * 1.1, SPRITES.dead[(R() * 3) | 0], ctx.cc, e.flex, L.phase); }
    return;
  }
  let n = Math.round(c.n[0] + R() * (c.n[1] - c.n[0])); if (L.dead) n = Math.ceil(n * 0.45);
  const az0 = R() * 6.283;
  for (let i = 0; i < n; i++) {
    const t = c.t[0] + (c.t[1] - c.t[0]) * ((i + 0.15 + 0.7 * R()) / n), s = at(L, t);
    const shape = c.shape ? c.shape(t) : 1 - 0.45 * t;
    const len = L.len * (c.len[0] + R() * (c.len[1] - c.len[0])) * shape;
    if (len < (c.minLen || 0.25)) continue;
    const az = c.planar ? (i % 2 ? 0.25 : Math.PI - 0.25) + (R() - 0.5) * 0.9 : az0 + i * 2.39996 + (R() - 0.5) * 0.8;
    const dir = splay(s.d, c.ang[0] + R() * (c.ang[1] - c.ang[0]), az);
    if (c.lift) { dir.y += c.lift; dir.normalize(); }
    const dead = L.dead || (c.dead && R() < c.dead);
    const r0 = Math.min(s.r * 0.92, Math.max(c.rMin || 0.006, s.r * c.rr * (0.8 + 0.4 * R())));
    const child = grow(R, { p: s.p, d: dir, len: dead && !L.dead ? len * 0.7 : len, r0, r1: c.r1 ?? Math.max(0.004, r0 * 0.22), seg: c.seg, wander: c.wander, kink: c.kink ?? 0.34, up: c.up, sag: c.sag, bias: cfg.bias, tp: c.tp,
      flex0: s.flex, flexG: c.flexG, phase: order >= 1 ? L.phase + (R() - 0.5) * 0.12 : R(), ord: order + 1, dead });
    tube(b, child, { twigOrd: cfg.twigOrd, pale: cfg.paleK });
    const cc = order + 1 === cfg.clumpOrd ? at(child, 0.6).p : ctx.cc;
    branchOut(b, R, cfg, child, order + 1, { cc });
    // foliage carried along the limb itself
    if (c.along && !dead) for (let k = 0; k < c.along; k++) { const q = at(child, 0.35 + 0.6 * (k + R()) / c.along); spray(b, R, q.p, splay(q.d, 0.9, R() * 6.283), cc, cfg.leaf, q.flex, child.phase, 2, 0.9, cfg.leaf.sprites); }
  }
  // a co-dominant fork: the limb splits in two nearly equal leaders part way out
  if (c.fork && !L.dead && R() < c.fork) {
    const t = 0.38 + R() * 0.25, s = at(L, t), dir = splay(s.d, 0.3 + R() * 0.25, R() * 6.283), r0 = s.r * 0.86;
    const child = grow(R, { p: s.p, d: dir, len: L.len * (1 - t) * (0.85 + 0.3 * R()), r0, r1: Math.max(0.004, r0 * 0.2), seg: c.seg, wander: c.wander, kink: 0.34, up: c.up, sag: c.sag, bias: cfg.bias, flex0: s.flex, flexG: c.flexG, phase: L.phase + (R() - 0.5) * 0.1, ord: order, dead: false });
    tube(b, child, { twigOrd: cfg.twigOrd, pale: cfg.paleK });
    branchOut(b, R, { ...cfg, ord: cfg.ord.map((q) => (q ? { ...q, fork: 0 } : q)) }, child, order, { cc: order >= cfg.clumpOrd ? ctx.cc : at(child, 0.7).p });
  }
  // the limb's own leader carries foliage too
  if (order >= 2 && leafy) { const e = at(L, 1); spray(b, R, e.p, e.d, ctx.cc, cfg.leaf, e.flex, L.phase, cfg.leaf.tip, cfg.leaf.cone, cfg.leaf.sprites); }
}

// ------------------------------------------------------------------ species
function cottonwood(b, R, vi) {
  // massive short bole that forks low into a few great limbs, each forking again and again; a broad crown of foliage
  // masses with the limb structure showing between them
  const hf = 2.2 + R() * 2.3, r0 = 0.5 + R() * 0.22, lean = V((R() - 0.5) * 0.12, 1, 0.05 + R() * 0.1).normalize();
  const trunk = grow(R, { p: V(0, -0.3, 0), d: lean, len: hf + 0.3, r0, r1: r0 * 0.86, seg: 0.5, wander: 0.05, ord: 0, tp: 1 });
  tube(b, trunk, { flare: r0 * 1.5, flareA: R() * 6, sides: 14, pale: 0 });
  const cfg = {
    twigOrd: 4, clumpOrd: 3, paleK: 1, bias: V(0, 0, 0.012),
    leaf: { card: 0.7, cardW: 0.95, tip: 3, mid: 2, cone: 1.3, droop: 0.55, bareTip: 0.3, sprites: SPRITES.cot },
    ord: [null,
      { n: [4, 6], t: [0.22, 0.95], ang: [0.5, 1.0], len: [0.45, 0.75], rr: 0.6, seg: 0.5, wander: 0.34, up: 0.04, sag: 0.07, flexG: 0.2, dead: 0.08, fork: 0.55, along: 3, shape: (t) => 1.15 - 0.65 * t },
      { n: [3, 5], t: [0.25, 0.97], ang: [0.5, 1.05], len: [0.42, 0.72], rr: 0.55, seg: 0.42, wander: 0.42, up: 0.02, sag: 0.16, flexG: 0.25, dead: 0.05, fork: 0.35, minLen: 0.8, along: 2 },
      { n: [4, 6], t: [0.2, 0.97], ang: [0.5, 1.0], len: [0.4, 0.68], rr: 0.5, seg: 0.4, wander: 0.45, up: 0.0, sag: 0.2, flexG: 0.3, rMin: 0.009, minLen: 0.5, along: 1 },
      { n: [3, 5], t: [0.25, 0.95], ang: [0.5, 1.0], len: [0.38, 0.62], rr: 0.5, seg: 0.55, wander: 0.4, up: -0.02, sag: 0.3, flexG: 0.3, rMin: 0.007, r1: 0.004, minLen: 0.3 },
    ],
  };
  const nL = 3 + ((R() * 2.4) | 0), top = at(trunk, 1), az0 = R() * 6.283;
  for (let i = 0; i < nL; i++) {
    const tilt = i === 0 ? 0.12 + R() * 0.25 : 0.5 + R() * 0.45, az = az0 + (i / nL) * 6.283 + (R() - 0.5) * 0.9;
    const d = V(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az));
    const len = (i === 0 ? 11.5 : 9.5) + R() * 3, lr = r0 * (i === 0 ? 0.72 : 0.5 + R() * 0.16);
    const limb = grow(R, { p: top.p.clone().addScaledVector(d, -0.25), d, len, r0: lr, r1: 0.035, seg: 0.6, wander: 0.24, kink: 0.26, up: 0.075, sag: 0.02, bias: cfg.bias, flexG: 0.14, ord: 1, tp: 0.6 });
    tube(b, limb, { v0: hf, twigOrd: 4, main: true });
    branchOut(b, R, cfg, limb, 1, { cc: at(limb, 0.8).p });
  }
  // a low heavy side limb, and now and then a dead one: both typical of old plains cottonwoods
  if (R() < 0.75) {
    const az = R() * 6.283, s = at(trunk, 0.7 + R() * 0.2), d = V(Math.cos(az), 0.5, Math.sin(az)).normalize(), dead = vi % 2 === 1 && R() < 0.7;
    const limb = grow(R, { p: s.p, d, len: 5 + R() * 2, r0: r0 * 0.34, r1: 0.03, seg: 0.7, wander: 0.22, up: 0.09, sag: 0.04, flexG: 0.22, ord: 1, dead });
    tube(b, limb, { twigOrd: 4, main: true }); branchOut(b, R, cfg, limb, 1, { cc: at(limb, 0.8).p });
  }
}

function elm(b, R, vi) {
  // Siberian elm / hackberry of the shelterbelts: forks at head height, limbs sweep up and out and the fine ends hang
  const hf = 1.5 + R() * 1.6, r0 = 0.2 + R() * 0.12, scraggly = vi === 1;
  const trunk = grow(R, { p: V(0, -0.2, 0), d: V((R() - 0.5) * 0.2, 1, 0.12).normalize(), len: hf + 0.2, r0, r1: r0 * 0.85, seg: 0.4, wander: 0.08, ord: 0, tp: 1 });
  tube(b, trunk, { flare: r0 * 1.3, flareA: R() * 6, sides: 10, pale: 0 });
  const cfg = {
    twigOrd: 3, clumpOrd: 2, paleK: 0.5, bias: V(0, 0, 0.02),
    leaf: { card: 0.56, cardW: 0.9, tip: 3, mid: 2, cone: 1.2, droop: 0.9, bareTip: 0.35, sprites: SPRITES.elm },
    ord: [null,
      { n: [5, 7], t: [0.25, 0.97], ang: [0.4, 0.95], len: [0.42, 0.7], rr: 0.55, seg: 0.45, wander: 0.3, up: 0.03, sag: 0.12, flexG: 0.25, dead: scraggly ? 0.2 : 0.06, shape: (t) => 1.1 - 0.55 * t },
      { n: [5, 7], t: [0.2, 0.97], ang: [0.5, 1.05], len: [0.4, 0.66], rr: 0.5, seg: 0.4, wander: 0.4, up: -0.02, sag: 0.3, flexG: 0.3, rMin: 0.008, minLen: 0.4, along: 1 },
      { n: [3, 5], t: [0.2, 0.95], ang: [0.5, 1.1], len: [0.4, 0.7], rr: 0.5, seg: 0.45, wander: 0.45, up: -0.08, sag: 0.5, flexG: 0.4, rMin: 0.006, r1: 0.004, minLen: 0.25, planar: true },
    ],
  };
  const nL = 3 + ((R() * 2.4) | 0), top = at(trunk, 1), az0 = R() * 6.283;
  for (let i = 0; i < nL; i++) {
    const tilt = i === 0 ? 0.1 + R() * 0.2 : 0.25 + R() * 0.45, az = az0 + (i / nL) * 6.283 + (R() - 0.5), d = V(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az));
    const limb = grow(R, { p: top.p.clone().addScaledVector(d, -0.15), d, len: (i === 0 ? 7.5 : 5.5) + R() * 2.5, r0: r0 * (0.5 + R() * 0.2), r1: 0.02, seg: 0.55, wander: 0.16, up: 0.05, sag: 0.05, bias: cfg.bias, flexG: 0.2, ord: 1, dead: scraggly && i === nL - 1 });
    tube(b, limb, { v0: hf, twigOrd: 3, pale: 0.5, main: true }); branchOut(b, R, cfg, limb, 1, { cc: at(limb, 0.75).p });
  }
}

function osage(b, R, vi) {
  // osage-orange hedge tree: several crooked stems from a short bole, arching and interlaced, dense glossy crown
  const r0 = 0.16 + R() * 0.08, trunk = grow(R, { p: V(0, -0.2, 0), d: V(0, 1, 0), len: 0.7 + R() * 0.6, r0: r0 * 1.3, r1: r0 * 1.2, seg: 0.3, wander: 0.1, ord: 0 });
  tube(b, trunk, { flare: r0 * 1.4, flareA: R() * 6, sides: 9, pale: 0 });
  const cfg = {
    twigOrd: 3, clumpOrd: 2, paleK: 0.2, bias: V(0, 0, 0.02),
    leaf: { card: 0.58, cardW: 0.95, tip: 3, mid: 2, cone: 1.3, droop: 0.4, bareTip: 0.3, sprites: SPRITES.osage },
    ord: [null,
      { n: [6, 9], t: [0.2, 0.98], ang: [0.5, 1.2], len: [0.36, 0.6], rr: 0.5, seg: 0.4, wander: 0.5, up: 0.0, sag: 0.22, flexG: 0.25, dead: 0.08 },
      { n: [4, 6], t: [0.2, 0.95], ang: [0.5, 1.1], len: [0.4, 0.65], rr: 0.5, seg: 0.4, wander: 0.5, up: 0.0, sag: 0.2, flexG: 0.3, rMin: 0.008, minLen: 0.3, along: 1 },
      { n: [3, 4], t: [0.25, 0.95], ang: [0.5, 1.1], len: [0.4, 0.7], rr: 0.5, seg: 0.4, wander: 0.5, up: 0.0, sag: 0.25, flexG: 0.35, rMin: 0.006, r1: 0.004, minLen: 0.2 },
    ],
  };
  // a leader, shoulders round it and low skirts: the crown closes as a rounded, lopsided dome (all stems at one slant made a box)
  const nS = 6 + ((R() * 3) | 0), top = at(trunk, 1), az0 = R() * 6.283;
  for (let i = 0; i < nS; i++) {
    const tier = i === 0 ? 0 : i < 4 ? 1 : 2, tilt = tier === 0 ? 0.06 + R() * 0.16 : tier === 1 ? 0.38 + R() * 0.3 : 0.85 + R() * 0.45, az = az0 + i * 2.3 + (R() - 0.5) * 0.9 + (vi ? 0.35 * Math.sin(i * 2.3) : 0), d = V(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az));
    const limb = grow(R, { p: top.p.clone().addScaledVector(d, -0.1), d, len: (tier === 0 ? 5.2 : tier === 1 ? 4.3 : 3.1) + R() * (vi ? 2.0 : 1.3), kink: 0.4, r0: r0 * (tier === 0 ? 0.75 : 0.45 + R() * 0.22), r1: 0.018, seg: 0.4, wander: 0.36, up: tier === 2 ? 0.0 : 0.05, sag: 0.12, bias: cfg.bias, flexG: 0.2, ord: 1 });
    tube(b, limb, { twigOrd: 3, pale: 0.2, main: true }); branchOut(b, R, cfg, limb, 1, { cc: at(limb, 0.75).p });
  }
}

function cedar(b, R, vi) {
  // eastern red cedar: one stem, foliage nearly to the ground, a ragged cone that leans away from the prevailing wind
  const H = 7.2 + R() * 2.6, bent = vi === 2 ? 0.05 : 0.012, r0 = 0.15 + R() * 0.06;
  const trunk = grow(R, { p: V(0, -0.2, 0), d: V(0, 1, 0.06).normalize(), len: H, r0, r1: 0.012, seg: 0.45, wander: 0.06, up: 0.05, bias: V(0, 0, bent), ord: 0, tp: 1, flexG: 0.25 });
  tube(b, trunk, { flare: r0, flareA: R() * 6, sides: 8, pale: 0 });
  const o = { card: 0.44, cardW: 0.85, droop: 0.15 }, nb = 80 + ((R() * 24) | 0), fat = 0.7 + R() * 0.3;
  for (let i = 0; i < nb; i++) {
    const f = 0.07 + 0.92 * Math.pow((i + R()) / nb, 0.9), s = at(trunk, f), az = i * 2.39996 + R() * 0.7;
    // ragged outline: every few branches one sticks out or is missing
    const rag = R() < 0.14 ? 1.45 : R() < 0.12 ? 0.45 : 0.8 + 0.4 * R();
    const len = (0.3 + 1.75 * fat * Math.pow(1 - f, 0.8) * (0.55 + 0.9 * Math.min(1, f * 5))) * rag;
    const d = V(Math.cos(az), 0.25 + 0.5 * f + (R() - 0.5) * 0.3, Math.sin(az)).normalize();
    const br = grow(R, { p: s.p, d, len, r0: Math.min(s.r * 0.5, 0.012 + 0.02 * (1 - f)), r1: 0.004, seg: 0.3, wander: 0.25, up: 0.5, sag: 0.3, bias: V(0, 0, bent * 4), flex0: s.flex, flexG: 0.4, ord: 2 });
    tube(b, br, { twigOrd: 2, sides: 3, main: true });
    const n = 3 + Math.round(len * 6), cc = at(br, 0.45).p; cc.y -= 0.1; cc.lerp(V(s.p.x, cc.y, s.p.z), 0.35);
    for (let k = 0; k < n; k++) {
      const q = at(br, 0.15 + 0.85 * (k + R()) / n), ax = splay(q.d, 0.3 + R() * 0.9, R() * 6.283); ax.y += 0.25; ax.normalize();
      card(b, R, q.p, ax, o.card * (0.7 + 0.6 * R()) * (0.8 + 0.4 * (1 - f)), SPRITES.cedar[(R() * 4) | 0], cc, q.flex, br.phase, o.cardW);
    }
  }
  for (let k = 0; k < 5; k++) { const q = at(trunk, 0.9 + 0.1 * R()); card(b, R, q.p, splay(q.d, 0.5 * R(), R() * 6.283), 0.4, SPRITES.cedar[k % 4], at(trunk, 0.85).p, q.flex, 0.3, 0.8); }
}

function plum(b, R, vi) {
  // sand plum and dogwood brush: a mound of many thin stems, leafy to the ground, tallest off-centre and ragged at the edge.
  // It is the skirt of every creek wood and shelterbelt, so it has to be dense enough to hide what stands behind it.
  const A = 3.0 + R() * 2.0, B = 2.0 + R() * 1.3, n = 84 + ((R() * 30) | 0), rot = R() * 3.14, o = { card: 0.58, cardW: 0.95, droop: 0.25 };
  const px = (R() - 0.5) * A * 0.7, pz = (R() - 0.5) * B * 0.7, hump = vi ? 0.55 : 0.2;
  for (let i = 0; i < n; i++) {
    const a = R() * 6.283, rr = Math.pow(R(), 0.6), lx = Math.cos(a) * rr * A, lz = Math.sin(a) * rr * B, x = lx * Math.cos(rot) - lz * Math.sin(rot), z = lx * Math.sin(rot) + lz * Math.cos(rot);
    const pk = Math.exp(-((lx - px) ** 2 + (lz - pz) ** 2) / 2.5);
    const h = (0.75 + 1.1 * (1 - rr * rr) + hump * 1.4 * pk) * (0.65 + 0.6 * R());
    const st = grow(R, { p: V(x, -0.1, z), d: V(Math.cos(a) * 0.45 * rr + (R() - 0.5) * 0.3, 1, Math.sin(a) * 0.45 * rr + (R() - 0.5) * 0.3).normalize(), len: h, r0: 0.012 + 0.012 * R(), r1: 0.004, seg: 0.3, wander: 0.5, kink: 0.3, up: 0.15, ord: 1, flexG: 0.6, dead: R() < 0.06 });
    tube(b, st, { twigOrd: 1, sides: 3 });
    const cc = V(x * 0.7, h * 0.45, z * 0.7), m = st.dead ? 1 : 4 + Math.round(h * 3.2);
    for (let k = 0; k < m; k++) { const q = at(st, 0.1 + 0.9 * (k + R()) / m), ax = splay(q.d, 0.5 + R() * 1.0, R() * 6.283); card(b, R, q.p, ax, o.card * (0.7 + 0.5 * R()), st.dead ? SPRITES.dead[k % 3] : SPRITES.plum[(R() * 2) | 0], cc, q.flex, st.phase, o.cardW); }
  }
}
const GROW = { cot: cottonwood, elm, osage, cedar, plum };

// ------------------------------------------------------------------ light inside the crown
/** Optical depth of the crown seen from each voxel toward direction (dx,dy,dz), by sweeping slabs away from the light. */
function sweep(rho, dim, g, dir, k) {
  const [nx, ny, nz] = dim, ax = Math.abs(dir[0]) >= Math.abs(dir[1]) && Math.abs(dir[0]) >= Math.abs(dir[2]) ? 0 : Math.abs(dir[1]) >= Math.abs(dir[2]) ? 1 : 2;
  const A = dim[ax], u = (ax + 1) % 3, w = (ax + 2) % 3, U = dim[u], W = dim[w], sg = dir[ax] > 0 ? 1 : -1;
  const du = dir[u] / Math.abs(dir[ax]), dw = dir[w] / Math.abs(dir[ax]), ds = g * Math.hypot(1, du, dw) * k;
  const tau = new Float32Array(nx * ny * nz), strd = [1, nx, nx * ny], sa = strd[ax], su = strd[u], sw = strd[w];
  for (let s = 1; s < A; s++) {
    const a = sg > 0 ? A - 1 - s : s, pa = a + sg;      // pa = the slab one step nearer the light
    for (let j = 0; j < W; j++) for (let i = 0; i < U; i++) {
      const fu = i + du, fw = j + dw, i0 = Math.floor(fu), j0 = Math.floor(fw), ku = fu - i0, kw = fw - j0;
      let acc = 0;
      for (let c = 0; c < 4; c++) {
        const ii = i0 + (c & 1), jj = j0 + (c >> 1); if (ii < 0 || jj < 0 || ii >= U || jj >= W) continue;
        const o = pa * sa + ii * su + jj * sw; acc += ((c & 1) ? ku : 1 - ku) * ((c >> 1) ? kw : 1 - kw) * (tau[o] + rho[o] * ds);
      }
      tau[a * sa + i * su + j * sw] = acc;
    }
  }
  return tau;
}

function solveLight(b) {
  const pos = b.pos, n = pos.length / 3; let x0 = 1e9, y0 = 0, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
  for (let i = 0; i < n; i++) { const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
  const g = Math.min(0.5, Math.max(0.16, y1 / 42)), m = 2;
  const dim = [Math.ceil((x1 - x0) / g) + 2 * m, Math.ceil((y1 - y0) / g) + 2 * m, Math.ceil((z1 - z0) / g) + 2 * m], [nx, ny, nz] = dim;
  const ox = x0 - m * g, oy = y0 - m * g, oz = z0 - m * g, rho = new Float32Array(nx * ny * nz), inv = 1 / (g * g * g);
  const splat = (a, st) => { for (let i = 0; i < a.length; i += st) {
    const fx = (a[i] - ox) / g - 0.5, fy = (a[i + 1] - oy) / g - 0.5, fz = (a[i + 2] - oz) / g - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz), kx = fx - ix, ky = fy - iy, kz = fz - iz;
    for (let c = 0; c < 8; c++) { const X = ix + (c & 1), Y = iy + ((c >> 1) & 1), Z = iz + (c >> 2); if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
      rho[X + Y * nx + Z * nx * ny] += a[i + 3] * inv * ((c & 1) ? kx : 1 - kx) * (((c >> 1) & 1) ? ky : 1 - ky) * ((c >> 2) ? kz : 1 - kz); } } };
  splat(b.cards, 4); splat(b.wood, 4);
  const K = 0.34, e = 0.62;
  // the tree may be planted at any yaw, so the low sun is solved from four sides and blended at run time
  const sun = [sweep(rho, dim, g, [1, SUN_TAN, 0], K), sweep(rho, dim, g, [-1, SUN_TAN, 0], K), sweep(rho, dim, g, [0, SUN_TAN, 1], K), sweep(rho, dim, g, [0, SUN_TAN, -1], K)];
  const sky = [sweep(rho, dim, g, [0, 1, 0], K), sweep(rho, dim, g, [1, e, 0], K), sweep(rho, dim, g, [-1, e, 0], K), sweep(rho, dim, g, [0, e, 1], K), sweep(rho, dim, g, [0, e, -1], K)];
  const tri = (f, x, y, z) => {
    const fx = Math.min(Math.max((x - ox) / g - 0.5, 0), nx - 1.001), fy = Math.min(Math.max((y - oy) / g - 0.5, 0), ny - 1.001), fz = Math.min(Math.max((z - oz) / g - 0.5, 0), nz - 1.001);
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz), kx = fx - ix, ky = fy - iy, kz = fz - iz, o = ix + iy * nx + iz * nx * ny, sy = nx, sz = nx * ny;
    const a = f[o] + (f[o + 1] - f[o]) * kx, c = f[o + sy] + (f[o + sy + 1] - f[o + sy]) * kx, d = f[o + sz] + (f[o + sz + 1] - f[o + sz]) * kx, h = f[o + sz + sy] + (f[o + sz + sy + 1] - f[o + sz + sy]) * kx;
    return (a + (c - a) * ky) + ((d + (h - d) * ky) - (a + (c - a) * ky)) * kz;
  };
  const nor = b.nor, dat = b.dat, vis = b.vis = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const wood = dat[i * 2] < 0, off = wood ? 0.35 : 0.12;
    const x = pos[i * 3] + nor[i * 3] * off, y = pos[i * 3 + 1] + nor[i * 3 + 1] * off, z = pos[i * 3 + 2] + nor[i * 3 + 2] * off;
    let ao = 0.36 * Math.exp(-tri(sky[0], x, y, z)); for (let k = 1; k < 5; k++) ao += 0.16 * Math.exp(-tri(sky[k], x, y, z));
    // the ground takes sky light from everything below about head height
    ao *= 0.55 + 0.45 * Math.min(1, y / 2.2);
    dat[i * 2 + 1] = Math.max(0.05, Math.pow(ao, 0.85));
    for (let k = 0; k < 4; k++) vis[i * 4 + k] = Math.exp(-tri(sun[k], x, y, z));
  }
}

/**
 * Build one tree. Returns { geo, hw, h, sp, key } where geo has position, normal, uv and
 *   aCen  (xyz) card centre for leaves, limb axis point for wood
 *   aDat  (x strip order 0..1 for leaves / -1 for wood, y sky occlusion)
 *   aVis  sun visibility with the sun on +x, -x, +z, -z
 *   aWind (x sway weight, y phase, z leaf flutter, w branch order; 5 = twig)
 *   aCol  (x leaf tint or bark smoothness, y dead wood, z tint of the clump a leaf belongs to)
 */
export function buildTree(key, vi) {
  const R = makeRng(7919 * (SPECIES_KEYS.indexOf(key) + 1) + vi * 104729 + 11), b = new Builder();
  GROW[key](b, R, vi);
  // Leaves face every way, so a sprig takes most of its shading from where it sits in the whole crown, a little from its
  // own clump: lit and shaded sides then grade across the tree instead of stepping from clump to clump.
  { let y1 = 0, sx = 0, sz = 0, n = 0; for (let i = 0; i < b.cards.length; i += 4) { sx += b.cards[i]; sz += b.cards[i + 2]; y1 = Math.max(y1, b.cards[i + 1]); n++; }
    const cx = sx / Math.max(n, 1), cz = sz / Math.max(n, 1), cy = y1 * 0.5;
    for (let i = 0; i < b.n; i++) if (b.dat[i * 2] >= 0) {
      let ox = b.cen[i * 3] - cx, oy = (b.cen[i * 3 + 1] - cy) * 0.8, oz = b.cen[i * 3 + 2] - cz; const l = Math.hypot(ox, oy, oz) || 1; ox /= l; oy /= l; oz /= l;
      const nx = b.nor[i * 3] * 0.42 + ox * 0.58, ny = b.nor[i * 3 + 1] * 0.42 + oy * 0.58, nz = b.nor[i * 3 + 2] * 0.42 + oz * 0.58, m = Math.hypot(nx, ny, nz) || 1;
      b.nor[i * 3] = nx / m; b.nor[i * 3 + 1] = ny / m; b.nor[i * 3 + 2] = nz / m;
    } }
  solveLight(b);
  const g = new THREE.BufferGeometry(), f = (a, n) => new THREE.Float32BufferAttribute(a, n);
  g.setAttribute('position', f(b.pos, 3)); g.setAttribute('normal', f(b.nor, 3)); g.setAttribute('uv', f(b.uv, 2));
  g.setAttribute('aCen', f(b.cen, 3)); g.setAttribute('aDat', f(b.dat, 2)); g.setAttribute('aVis', new THREE.BufferAttribute(b.vis, 4)); g.setAttribute('aWind', f(b.wnd, 4)); g.setAttribute('aCol', f(b.col, 3));
  g.setIndex(b.idx);
  let hw = 0, h = 0; for (let i = 0; i < b.pos.length; i += 3) { hw = Math.max(hw, Math.hypot(b.pos[i], b.pos[i + 2])); h = Math.max(h, b.pos[i + 1]); }
  return { geo: g, hw: hw * 1.03 + 0.15, h: h * 1.03 + 0.15, key, vi, tris: b.idx.length / 3, cards: b.cards.length / 4 };
}

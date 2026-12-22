// Procedural surfaces for roadside hardware and trees. GPU-baked PBR sets (timber, cedar, galvanised steel, bark)
// plus Canvas2D sheets (sign atlas, leaf clusters, tumbleweed). Everything is built once per renderer.
import * as THREE from 'three';
import { bakeSurface } from '../render/bake.js';
import { makeRng } from '../core/math.js';

// u runs round the object, v along its length. All surfaces tile in both directions.
const TIMBER = /* glsl */`
void surface(vec2 uv, out vec3 a, out float h, out float r, out float m, out float ao){
  vec2 w=vec2(tnoise(uv+vec2(0.,.3),3.,4.),tnoise(uv,2.,5.))*.045;
  vec2 q=uv+w;
  float grain=0.,amp=.5; vec2 per=vec2(36.,3.);
  for(int i=0;i<4;i++){ grain+=amp*tnoise2(q,per,float(i)); per*=2.; amp*=.5; }
  // long drying fissures: thin lines where a stretched noise crosses 0.5
  float f1=tnoise2(q,vec2(7.,1.),11.), f2=tnoise2(q+.37,vec2(13.,2.),12.);
  float fis=max(1.-smoothstep(0.,.03,abs(f1-.5)),(1.-smoothstep(0.,.022,abs(f2-.5)))*.8);
  float chk=1.-smoothstep(0.,.05,abs(tnoise2(q,vec2(3.,18.),13.)-.5)); // short cross checks
  float cr=clamp(fis+chk*.45,0.,1.);
  float weather=tnoise(q,3.,21.)*.6+tnoise2(q,vec2(5.,1.),22.)*.4;
  vec3 tar=vec3(.046,.039,.034), grey=vec3(.19,.176,.16);   // near neutral: under a gold sun any brown turns orange
  a=mix(tar,grey,smoothstep(.35,.85,weather)*.8+grain*.12);
  a*=.7+.5*grain;
  a=mix(a,vec3(.012,.008,.006),cr);
  // tar bleed shine in the lower part of each section
  h=.55+.35*grain-.55*cr;
  r=mix(.62,.9,smoothstep(.4,.8,weather))-.18*(1.-cr)*smoothstep(.3,.0,weather); m=0.;
  ao=1.-.8*cr;
}`;

const CEDAR = /* glsl */`
void surface(vec2 uv, out vec3 a, out float h, out float r, out float m, out float ao){
  vec2 q=uv+vec2(tnoise(uv,3.,2.),tnoise(uv+.5,2.,3.))*.05;
  float grain=0.,amp=.5; vec2 per=vec2(44.,2.);
  for(int i=0;i<4;i++){ grain+=amp*tnoise2(q,per,float(i)+7.); per*=2.; amp*=.5; }
  vec3 wc=tworley(q*vec2(1.,1.),3.,5.); // knots
  float knot=1.-smoothstep(.0,.16,wc.x)*step(.55,wc.z);
  float fis=1.-smoothstep(0.,.035,abs(tnoise2(q,vec2(6.,1.),9.)-.5));
  float silver=tnoise(q,4.,3.);
  // hedge posts left out for decades: silver-grey with brown still showing in the sheltered grain
  vec3 a1=vec3(.27,.245,.21), a2=vec3(.135,.11,.085), a3=vec3(.30,.30,.285);
  a=mix(a2,a1,grain); a=mix(a,a3,smoothstep(.35,.8,silver)*.75);
  a*=1.-.55*knot*.8; a=mix(a,vec3(.07,.05,.035),fis*.85);
  h=.5+.3*grain-.5*fis-.2*knot; r=.86; m=0.; ao=1.-.6*fis;
}`;

const GALV = /* glsl */`
void surface(vec2 uv, out vec3 a, out float h, out float r, out float m, out float ao){
  vec3 wc=tworley(uv,10.,3.);
  float sp=.55+.22*wc.z+.1*tnoise(uv,40.,5.);
  float scratch=0.;
  for(int i=0;i<3;i++){ float s=tnoise2(uv,vec2(2.+float(i)*3.,60.+float(i)*40.),float(i)+8.); scratch+=1.-smoothstep(0.,.02,abs(s-.5)); }
  float blot=tfbm(uv,5.,14.); float rust=smoothstep(.62,.8,blot+.12*tnoise(uv,50.,6.));
  float dirt=smoothstep(.5,.9,tfbm(uv,3.,19.));
  a=vec3(.60,.62,.64)*sp*(1.-.25*dirt)+scratch*.05;
  a=mix(a,vec3(.30,.13,.055)*(.6+.8*tnoise(uv,60.,2.)),rust);
  h=.5+.15*wc.z-.2*rust; r=mix(.34+.18*dirt,.85,rust); m=mix(.92,.15,rust); ao=1.-.3*rust;
}`;

// Old plains-tree bark: thick ridges that run up the trunk, part and rejoin round deep furrows, and break across in places.
// Two families of ridges leaning opposite ways are overlaid, so the pattern is a braid, not parallel stripes.
const BARK = /* glsl */`
void surface(vec2 uv, out vec3 a, out float h, out float r, out float m, out float ao){
  vec2 wp=vec2(tfbm(uv,3.,3.),tfbm(uv+.4,4.,5.))-.5;
  float wide=tnoise2(uv,vec2(2.,3.),17.);
  float x1=uv.x*7.+uv.y*2.+wp.x*2.6+.5*sin(uv.y*6.283*2.+wp.y*5.);
  float x2=uv.x*7.-uv.y*3.+wp.y*2.9+.4*sin(uv.y*6.283*3.+1.7);
  float t1=1.-abs(2.*fract(x1)-1.), t2=1.-abs(2.*fract(x2)-1.);
  float e0=mix(.2,.42,wide);
  float r1=smoothstep(e0,e0+.4,t1), r2=smoothstep(e0+.06,e0+.5,t2);
  float ridge=max(r1,r2*.92);
  float brk=tnoise2(uv+wp*.15,vec2(6.,17.),7.);    // cracks across a ridge
  float plate=ridge*smoothstep(.1,.3,brk);
  float fine=tnoise2(uv,vec2(70.,10.),2.), scale=tnoise2(uv,vec2(22.,9.),23.);
  plate*=.72+.28*scale;
  vec3 dark=vec3(.022,.018,.015), light=vec3(.21,.185,.155), lichen=vec3(.24,.26,.19);
  a=mix(dark,light,plate*(.55+.5*fine));
  a*=.8+.4*tfbm(uv,4.,31.);
  a=mix(a,lichen,smoothstep(.74,.92,tfbm(uv,5.,9.))*plate*.4);
  h=plate*.9+.1*fine; r=.94; m=0.; ao=.2+.8*plate;
}`;

const cache = new WeakMap();
/** Baked PBR sets {map, normalMap, ormMap}: timber, cedar, galv, bark. */
export function bakedSets(renderer, aniso = 8) {
  let c = cache.get(renderer);
  if (!c) {
    const o = { size: 512, aniso };
    c = {
      timber: bakeSurface(renderer, TIMBER, { ...o, strength: 7 }),
      cedar: bakeSurface(renderer, CEDAR, { ...o, strength: 6 }),
      galv: bakeSurface(renderer, GALV, { ...o, strength: 3 }),
      bark: bakeSurface(renderer, BARK, { size: 1024, aniso, strength: 11 }),
    };
    cache.set(renderer, c);
  }
  return c;
}

const canvasTex = (cv, { srgb = true, aniso = 8 } = {}) => {
  const t = new THREE.CanvasTexture(cv);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.needsUpdate = true;
  return t;
};

// --------------------------------------------------------------------------- signs
// Atlas cells in metres so the instanced quads keep real proportions.
export const SIGN_CELLS = { mile: [], stop: null, diamond: null, road: [] };
const W = 1024;
const SIGN_PLAN = [];
{
  // [kind, x, y, w, h, metresW, metresH]
  const nums = [143, 87, 212, 19, 301, 56];
  nums.forEach((n, i) => SIGN_PLAN.push(['mile', 8 + i * 124, 8, 116, 380, 0.30, 0.98, n]));
  SIGN_PLAN.push(['stop', 8, 400, 300, 300, 0.76, 0.76]);
  SIGN_PLAN.push(['diamond', 316, 400, 300, 300, 0.76, 0.76]);
  ['E 1700 AVE', 'N 340 RD', 'W 90 ST', 'S 1250 RD'].forEach((t, i) => SIGN_PLAN.push(['road', 8 + (i % 2) * 508, 710 + Math.floor(i / 2) * 150, 500, 140, 0.91, 0.23, t]));
}

/** Weathered retro-reflective sheeting: mile markers, stop, crossroad diamond, road name blades. */
export function makeSignAtlas() {
  const cv = document.createElement('canvas'); cv.width = cv.height = W;
  const g = cv.getContext('2d'), R = makeRng(404);
  g.clearRect(0, 0, W, W);
  const fillOcta = (x, y, s, inset) => {
    const c = s * 0.29 + inset; g.beginPath();
    g.moveTo(x + c, y + inset); g.lineTo(x + s - c, y + inset); g.lineTo(x + s - inset, y + c); g.lineTo(x + s - inset, y + s - c);
    g.lineTo(x + s - c, y + s - inset); g.lineTo(x + c, y + s - inset); g.lineTo(x + inset, y + s - c); g.lineTo(x + inset, y + c); g.closePath();
  };
  const cells = [];
  for (const [kind, x, y, w, h, mw, mh, label] of SIGN_PLAN) {
    g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
    if (kind === 'mile' || kind === 'road') {
      g.fillStyle = '#0c5a36'; g.fillRect(x, y, w, h);
      g.strokeStyle = '#e8ebe0'; g.lineWidth = kind === 'mile' ? 6 : 7; g.strokeRect(x + 7, y + 7, w - 14, h - 14);
      g.fillStyle = '#eef0e6'; g.textAlign = 'center'; g.textBaseline = 'middle';
      if (kind === 'mile') {
        g.font = 'bold 40px Arial'; g.fillText('MILE', x + w / 2, y + 62);
        g.font = 'bold 82px Arial Narrow, Arial'; g.save(); g.translate(x + w / 2, y + h * 0.58); g.scale(0.85, 1); g.fillText(String(label), 0, 0); g.restore();
      } else { g.font = 'bold 70px Arial'; g.fillText(label, x + w / 2, y + h / 2 + 3); }
    } else if (kind === 'stop') {
      g.fillStyle = '#f0f0ea'; fillOcta(x, y, w, 4); g.fill(); g.fillStyle = '#b3121a'; fillOcta(x, y, w, 15); g.fill();
      g.fillStyle = '#f2f0ea'; g.font = 'bold 92px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('STOP', x + w / 2, y + h / 2 + 4);
    } else {
      g.save(); g.translate(x + w / 2, y + h / 2); g.rotate(Math.PI / 4);
      const s = w * 0.7; g.fillStyle = '#1b1b18'; g.fillRect(-s / 2 - 0, -s / 2, s, s); g.fillStyle = '#f6c21a'; g.fillRect(-s / 2 + 8, -s / 2 + 8, s - 16, s - 16);
      g.restore();
      g.strokeStyle = '#111'; g.lineWidth = 18; g.beginPath(); g.moveTo(x + w / 2, y + 80); g.lineTo(x + w / 2, y + h - 80); g.moveTo(x + 80, y + h / 2); g.lineTo(x + w - 80, y + h / 2); g.stroke();
    }
    // grime: road dirt thrown from below, sun fade at the top, streaks and scuffs
    const gr = g.createLinearGradient(0, y, 0, y + h);
    gr.addColorStop(0, 'rgba(90,70,40,0.0)'); gr.addColorStop(0.55, 'rgba(90,70,40,0.0)'); gr.addColorStop(1, 'rgba(95,72,42,0.55)');
    g.fillStyle = gr; g.fillRect(x, y, w, h);
    for (let i = 0; i < 260; i++) {
      g.fillStyle = `rgba(${R() < 0.5 ? '70,55,35' : '200,200,190'},${R() * 0.12})`;
      const px = x + R() * w, py = y + R() * h; g.fillRect(px, py, R() * 3, R() * (R() < 0.2 ? 40 : 4));
    }
    g.restore();
    cells.push({ kind, label, x, y, w, h, mw, mh });
  }
  // shot holes and dents are cut into the alpha so you see sky through them
  g.globalCompositeOperation = 'destination-out';
  for (const c of cells) {
    const n = c.kind === 'mile' ? (R() < 0.6 ? 3 : 0) : c.kind === 'road' ? 2 : c.kind === 'stop' ? 4 : 2;
    for (let i = 0; i < n; i++) {
      const hx = c.x + 14 + R() * (c.w - 28), hy = c.y + 14 + R() * (c.h - 28), rr = 3.5 + R() * 5; g.beginPath(); g.arc(hx, hy, rr, 0, 7); g.fill();
    }
  }
  g.globalCompositeOperation = 'source-over';
  const tex = canvasTex(cv);
  const uvOf = (c) => ({ u0: c.x / W, v0: 1 - (c.y + c.h) / W, u1: (c.x + c.w) / W, v1: 1 - c.y / W, mw: c.mw, mh: c.mh, label: c.label });
  const out = { tex, mile: [], road: [], stop: null, diamond: null };
  for (const c of cells) { const u = uvOf(c); if (c.kind === 'mile' || c.kind === 'road') out[c.kind].push(u); else out[c.kind] = u; }
  return out;
}

// --------------------------------------------------------------------------- vegetation sheets
// Every leaf card on a tree shows one sprig: a twig with its own individually drawn leaves. The sheet has 8 x 3 cells of
// 256 px. A second sheet drawn in step with it stores each leaf's own tilt (RG) and a leaf/wood flag (B), so leaves on one
// card catch the sun differently, as real ones do.
export const LEAF_COLS = 8, LEAF_ROWS = 3;
export const SPRITES = { cot: [0, 1, 2, 3], elm: [4, 5, 6, 7], osage: [8, 9, 10], plum: [11, 12], dead: [13, 14, 15], cedar: [16, 17, 18, 19] };
/** uv rectangle [u0, v0, u1, v1] of a sprite cell (v up). */
export const spriteRect = (i) => { const c = i % LEAF_COLS, r = Math.floor(i / LEAF_COLS); return [c / LEAF_COLS, 1 - (r + 1) / LEAF_ROWS, (c + 1) / LEAF_COLS, 1 - r / LEAF_ROWS]; };

export function makeLeafAtlas(aniso = 8) {
  const CW = 256, W = CW * LEAF_COLS, H = CW * LEAF_ROWS;
  const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c.getContext('2d', { willReadFrequently: true }); };
  const g = mk(), gn = mk(), R = makeRng(2718);
  const hsl = (h, s, l) => `hsl(${h.toFixed(1)},${(s * 100).toFixed(1)}%,${(l * 100).toFixed(1)}%)`;
  const both = (fn) => { fn(g, false); fn(gn, true); };
  const stroke = (pts, w, col) => both((c, n) => {
    c.strokeStyle = n ? 'rgb(128,128,0)' : col; c.lineWidth = w; c.lineCap = 'round'; c.lineJoin = 'round'; c.beginPath(); c.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]); c.stroke();
  });
  // leaf outlines in a unit frame: base at the origin, tip at (0, 1), half-width w
  const SHAPES = {
    // plains cottonwood: broad triangle, flat base, drawn-out tip, coarse teeth
    delta: (c, w) => { c.moveTo(0, 0.03); c.quadraticCurveTo(w * 0.6, -0.02, w * 0.86, 0.1); c.quadraticCurveTo(w * 1.1, 0.24, w * 0.8, 0.42); c.lineTo(w * 0.72, 0.42); c.quadraticCurveTo(w * 0.62, 0.52, w * 0.5, 0.62); c.lineTo(w * 0.43, 0.62); c.quadraticCurveTo(w * 0.2, 0.84, 0, 1);
      c.quadraticCurveTo(-w * 0.2, 0.84, -w * 0.43, 0.62); c.lineTo(-w * 0.5, 0.62); c.quadraticCurveTo(-w * 0.62, 0.52, -w * 0.72, 0.42); c.lineTo(-w * 0.8, 0.42); c.quadraticCurveTo(-w * 1.1, 0.24, -w * 0.86, 0.1); c.quadraticCurveTo(-w * 0.6, -0.02, 0, 0.03); c.closePath(); },
    oval: (c, w) => { c.moveTo(0, 0); c.bezierCurveTo(w * 1.25, 0.18, w * 1.0, 0.74, 0, 1); c.bezierCurveTo(-w * 0.9, 0.7, -w * 1.1, 0.2, 0, 0); c.closePath(); },
    ovate: (c, w) => { c.moveTo(0, 0); c.bezierCurveTo(w * 1.5, 0.08, w * 0.9, 0.55, 0, 1); c.bezierCurveTo(-w * 0.9, 0.55, -w * 1.5, 0.08, 0, 0); c.closePath(); },
  };
  /** One leaf at (x, y) pointing along `ang`, with its own colour, shading and tilt. */
  const leaf = (x, y, ang, len, o) => {
    const dark = R() < o.shade, back = R() < o.back, sere = R() < o.sere, tx = x + Math.cos(ang) * len, ty = y + Math.sin(ang) * len;
    if (Math.min(x, y, tx, ty) < 7 || Math.max(x, y, tx, ty) > 249) { for (let k = 0; k < 7; k++) R(); return; }   // a leaf cut by the edge of its cell would show as a straight line
    let h = o.hue + (R() - 0.5) * o.hueVar, st = o.sat * (0.8 + 0.4 * R()), l = o.lum * (0.82 + 0.36 * R());
    if (back) { l *= 1.32; st *= 0.6; h += 10; } if (dark) l *= 0.8; if (sere) { h = 52 + R() * 12; st = 0.5; l = o.lum * 1.4; }
    const nx = (R() - 0.5) * 1.25, ny = (R() - 0.5) * 1.25, wid = o.wid * (0.85 + 0.3 * R()), curl = (R() - 0.5) * 0.5;
    both((c, n) => {
      c.save(); c.translate(x, y); c.rotate(ang - Math.PI / 2); c.scale(len, len); c.transform(1, 0, curl, 1, 0, 0);
      c.beginPath(); SHAPES[o.shape](c, wid);
      if (n) { c.fillStyle = `rgb(${Math.round(128 + 127 * Math.max(-1, Math.min(1, nx)))},${Math.round(128 + 127 * Math.max(-1, Math.min(1, ny)))},255)`; c.fill(); }
      else {
        const gr = c.createLinearGradient(-wid, 0, wid, 1); gr.addColorStop(0, hsl(h, st, l * 1.1)); gr.addColorStop(1, hsl(h - 4, st, l * 0.9));
        c.fillStyle = gr; c.fill();
        c.strokeStyle = hsl(h + 6, st * 0.7, Math.min(0.9, l * 1.5)); c.lineWidth = 0.035; c.beginPath(); c.moveTo(0, 0.02); c.lineTo(0, 0.86); c.stroke();
      }
      c.restore();
    });
  };
  /** A twig from (x0, y0) toward `ang`, leaves alternating along it, optional side twigs. */
  const twig = (x0, y0, ang, len, o, depth) => {
    const n = Math.max(3, Math.round(len / o.node)), pts = [[x0, y0]]; let a = ang, x = x0, y = y0; const bend = (R() - 0.5) * o.bend;
    const at = [];
    for (let i = 1; i <= n; i++) { a += bend / n + (R() - 0.5) * 0.16; x += Math.cos(a) * len / n; y += Math.sin(a) * len / n; pts.push([x, y]); at.push([x, y, a]); }
    stroke(pts, Math.max(1.1, o.stem - depth * 1.0), o.wood);
    at.forEach(([px, py, pa], i) => {
      if (depth < o.depth && i > 0 && i < n - 1 && R() < o.fork) {
        const sa = pa + (i % 2 ? 1 : -1) * (0.55 + R() * 0.5), sl = len * (0.3 + 0.3 * R()) * (1 - i / n * 0.4), ex = px + Math.cos(sa) * sl, ey = py + Math.sin(sa) * sl;
        if (ex > 30 && ex < 226 && ey > 30) twig(px, py, sa, sl, o, depth + 1);
      }
      for (let k = 0; k < o.per; k++) {
        if (R() < o.miss) continue;
        const side = (i + k) % 2 ? 1 : -1, la = pa + side * (o.spread + (R() - 0.5) * 0.7), pl = o.petiole * o.leaf * (0.6 + 0.8 * R());
        const lx = px + Math.cos(la) * pl, ly = py + Math.sin(la) * pl;
        if (pl > 2) stroke([[px, py], [lx, ly]], 1, o.petCol);
        leaf(lx, ly, la + (R() - 0.5) * o.dangle, o.leaf * (0.7 + 0.5 * R()), o);
      }
    });
    leaf(x, y, a + (R() - 0.5) * 0.4, o.leaf * (0.8 + 0.3 * R()), o);
  };
  const cell = (i, fn) => { const cx = (i % LEAF_COLS) * CW, cy = Math.floor(i / LEAF_COLS) * CW; both((c) => { c.save(); c.beginPath(); c.rect(cx + 2, cy + 2, CW - 4, CW - 4); c.clip(); c.translate(cx, cy); }); fn(); both((c) => c.restore()); };
  const up = -Math.PI / 2;
  const COT = { shape: 'delta', hue: 106, hueVar: 13, sat: 0.23, lum: 0.225, wid: 0.5, leaf: 29, node: 15, per: 1, miss: 0.06, spread: 0.9, petiole: 0.6, dangle: 1.5, bend: 0.5, stem: 3.0, depth: 1, fork: 0.55, wood: '#6a6253', petCol: '#8c9258', shade: 0.2, back: 0.3, sere: 0.008 };
  const ELM = { shape: 'oval', hue: 110, hueVar: 12, sat: 0.23, lum: 0.16, wid: 0.27, leaf: 21, node: 9.5, per: 1, miss: 0.1, spread: 1.0, petiole: 0.08, dangle: 0.5, bend: 0.8, stem: 2.4, depth: 2, fork: 0.42, wood: '#4a4238', petCol: '#4a4238', shade: 0.25, back: 0.1, sere: 0.008 };
  const OSA = { shape: 'ovate', hue: 104, hueVar: 12, sat: 0.3, lum: 0.19, wid: 0.3, leaf: 27, node: 11, per: 1, miss: 0.05, spread: 0.95, petiole: 0.2, dangle: 0.7, bend: 0.9, stem: 2.8, depth: 1, fork: 0.5, wood: '#5a4630', petCol: '#6c7a3c', shade: 0.22, back: 0.08, sere: 0.008 };
  const PLUM = { shape: 'oval', hue: 104, hueVar: 16, sat: 0.24, lum: 0.185, wid: 0.22, leaf: 17, node: 8, per: 1, miss: 0.12, spread: 0.9, petiole: 0.1, dangle: 0.6, bend: 0.7, stem: 2.2, depth: 2, fork: 0.5, wood: '#4c3a30', petCol: '#4c3a30', shade: 0.22, back: 0.1, sere: 0.008 };
  const fan = (o, n, sp, len) => { for (let t = 0; t < n; t++) twig(128 + (R() - 0.5) * 10, 253, up + (t - (n - 1) / 2) * sp + (R() - 0.5) * 0.2, len * (0.8 + 0.3 * R()), o, 0); };
  SPRITES.cot.forEach((i, k) => cell(i, () => fan(COT, 2 + (k % 2), 0.5, 165)));
  SPRITES.elm.forEach((i, k) => cell(i, () => fan(ELM, 2 + (k % 2), 0.5, 180)));
  SPRITES.osage.forEach((i) => cell(i, () => fan(OSA, 3, 0.45, 172)));
  SPRITES.plum.forEach((i) => cell(i, () => fan(PLUM, 4, 0.36, 180)));
  // bare twigs: what is left on a stripped or dead limb
  SPRITES.dead.forEach((i) => cell(i, () => {
    const tw = (x, y, a, len, d) => { const pts = [[x, y]]; let aa = a; const n = 5; for (let k = 1; k <= n; k++) { aa += (R() - 0.5) * 0.35; x += Math.cos(aa) * len / n; y += Math.sin(aa) * len / n; pts.push([x, y]);
      if (d < 2 && R() < 0.75 && x > 60 && x < 196) tw(x, y, aa + (R() < 0.5 ? 1 : -1) * (0.5 + R() * 0.5), len * (0.3 + 0.25 * R()), d + 1); }
      stroke(pts, Math.max(1.1, 3.4 - d * 1.1), d ? '#5c5448' : '#4e463b'); };
    for (let t = 0; t < 2; t++) tw(128 + (R() - 0.5) * 12, 253, up + (t - 0.5) * 0.45 + (R() - 0.5) * 0.2, 165 + R() * 30, 0);
  }));
  // eastern red cedar: flattened sprays of scale leaves, dark olive, bronzed in places
  SPRITES.cedar.forEach((i) => cell(i, () => {
    const spray = (x, y, a, len, d) => {
      const n = 6 + ((3 - d) * 2), pts = [[x, y]]; let aa = a;
      for (let k = 1; k <= n; k++) { aa += (R() - 0.5) * 0.22; x += Math.cos(aa) * len / n; y += Math.sin(aa) * len / n; pts.push([x, y]);
        if (d < 3 && R() < (d === 0 ? 0.95 : 0.8) && x > 44 && x < 212 && y > 50) spray(x, y, aa + (k % 2 ? 1 : -1) * (0.55 + R() * 0.35), len * (0.3 + 0.16 * R()) * (1 - 0.35 * k / n), d + 1); }
      if (d < 1) { stroke(pts, 2.6, '#4a372a'); return; }
      const bronze = R() < 0.14, hh = bronze ? 38 + R() * 14 : 104 + (R() - 0.5) * 26, l = (bronze ? 0.2 : 0.16) * (0.7 + 0.6 * R()), nx = (R() - 0.5) * 1.1, ny = (R() - 0.5) * 1.1;
      both((c, nm) => { c.strokeStyle = nm ? `rgb(${Math.round(128 + 127 * nx)},${Math.round(128 + 127 * ny)},255)` : hsl(hh, bronze ? 0.26 : 0.22, l); c.lineWidth = d === 3 ? 3.4 : 4.4; c.lineCap = 'round'; c.lineJoin = 'round';
        c.beginPath(); c.moveTo(pts[0][0], pts[0][1]); for (let k = 1; k < pts.length; k++) c.lineTo(pts[k][0], pts[k][1]); c.stroke(); });
    };
    for (let t = 0; t < 3; t++) spray(128 + (R() - 0.5) * 16, 253, up + (t - 1) * 0.42 + (R() - 0.5) * 0.15, 150 + R() * 30, 0);
  }));

  // Read both sheets back. Transparent texels take the mean leaf colour of their cell so no mip level ever mixes leaf with black,
  // which is what puts dark or pale fringes round foliage at a distance.
  const src = g.getImageData(0, 0, W, H).data, srn = gn.getImageData(0, 0, W, H).data, col = new Uint8Array(W * H * 4), nor = new Uint8Array(W * H * 4);
  for (let cy = 0; cy < LEAF_ROWS; cy++) for (let cx = 0; cx < LEAF_COLS; cx++) {
    let r = 0, gg = 0, b = 0, n = 0;
    for (let y = cy * CW; y < (cy + 1) * CW; y += 2) for (let x = cx * CW; x < (cx + 1) * CW; x += 2) { const o = (y * W + x) * 4; if (src[o + 3] > 200) { r += src[o]; gg += src[o + 1]; b += src[o + 2]; n++; } }
    n = Math.max(n, 1); r /= n; gg /= n; b /= n;
    for (let y = cy * CW; y < (cy + 1) * CW; y++) for (let x = cx * CW; x < (cx + 1) * CW; x++) {
      const o = (y * W + x) * 4, d = ((H - 1 - y) * W + x) * 4, a = src[o + 3];
      if (a < 8) { col[d] = r; col[d + 1] = gg; col[d + 2] = b; col[d + 3] = 0; nor[d] = 128; nor[d + 1] = 128; nor[d + 2] = 128; nor[d + 3] = 255; }
      else { col[d] = src[o]; col[d + 1] = src[o + 1]; col[d + 2] = src[o + 2]; col[d + 3] = a; nor[d] = srn[o]; nor[d + 1] = srn[o + 1]; nor[d + 2] = srn[o + 2]; nor[d + 3] = 255; }
    }
  }
  const tex = (data, srgb) => { const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType); if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = aniso; t.needsUpdate = true; return t; };
  return { map: tex(col, true), normal: tex(nor, false), size: [W, H] };
}

/** Tumbleweed: a tangle of dry stems on a transparent sheet, wrapped on a sphere. */
export function makeTumbleweedTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256; const g = cv.getContext('2d'), R = makeRng(88);
  for (let i = 0; i < 160; i++) {
    g.strokeStyle = `rgba(${150 + R() * 40},${118 + R() * 30},${72 + R() * 24},${0.65 + R() * 0.3})`; g.lineWidth = 1 + R() * 1.6;
    g.beginPath(); const x = R() * 256, y = R() * 256; g.moveTo(x, y); g.quadraticCurveTo(x + (R() - 0.5) * 120, y + (R() - 0.5) * 120, x + (R() - 0.5) * 100, y + (R() - 0.5) * 100); g.stroke();
  }
  return canvasTex(cv);
}

/** Mailbox skins, 4 variants stacked in 128 px rows (row = variant, u along the box, door end at u=1). */
export function makeMailboxTexture() {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 512; const g = cv.getContext('2d'), R = makeRng(515);
  const base = ['#8d9294', '#cfd0c6', '#4d6a55', '#232427'], dig = ['#161616', '#222', '#d8d8cc', '#e6e6dc'], txt = ['2147', '806', 'RR 2', '3391'];
  for (let vi = 0; vi < 4; vi++) {
    const y0 = (3 - vi) * 128; g.save(); g.beginPath(); g.rect(0, y0, 512, 128); g.clip();
    g.fillStyle = base[vi]; g.fillRect(0, y0, 512, 128);
    const sh = g.createLinearGradient(0, y0, 0, y0 + 128); sh.addColorStop(0, 'rgba(255,255,255,0.22)'); sh.addColorStop(0.45, 'rgba(0,0,0,0)'); sh.addColorStop(1, 'rgba(0,0,0,0.3)'); g.fillStyle = sh; g.fillRect(0, y0, 512, 128);
    for (let i = 0; i < 9; i++) { // dents: light and dark lobes
      const x = R() * 512, y = y0 + R() * 90, r = 12 + R() * 34, gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, R() < 0.5 ? 'rgba(255,255,255,0.20)' : 'rgba(0,0,0,0.22)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    for (let i = 0; i < 160; i++) { g.fillStyle = `rgba(${110 + R() * 40},${50 + R() * 20},20,${R() * 0.5})`; g.fillRect(R() * 512, y0 + R() * 128, 1 + R() * 3, 1 + R() * 3); }
    for (let i = 0; i < 40; i++) { g.fillStyle = `rgba(70,50,30,${R() * 0.14})`; g.fillRect(R() * 512, y0 + 60 + R() * 68, R() * 4, R() * 40); }
    g.fillStyle = dig[vi]; g.font = 'bold 12px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.save(); g.translate(250, y0 + 117); g.scale(2.4, 1); g.fillText(txt[vi], 0, 0); g.restore();
    g.save(); g.translate(250, y0 + 14); g.scale(2.4, 1); g.fillText(txt[vi], 0, 0); g.restore();
    g.fillStyle = 'rgba(20,20,20,0.5)'; g.fillRect(499, y0 + 20, 3, 72); // door seam
    g.restore();
  }
  return canvasTex(cv);
}

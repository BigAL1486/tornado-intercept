// The farmhouse: a two-storey side-gabled frame house of about 1915 with a hipped front porch and a one-storey kitchen
// ell at the back. Local frame: x along the front, y up, z toward the back; the front door faces -z.
// The skin (siding, shingles, sash) is detail geometry cut into parts that each have a hidden twin in the debris pools;
// the balloon frame behind it is made of real pool beams, so a house that is coming apart shows studs, joists and rafters.
const UP = [0, 1, 0];
const fr = (x) => x - Math.floor(x);

export function buildHouse(K, S, o) {
  const { DT } = K, rng = S.rng, R = (a, b) => a + rng() * (b - a);
  const W = 9, Dp = 7.2, FY = 0.4, Y0 = 0.52, He = 5.7, TP = 0.75, OH = 0.4, RK = 0.36;
  const roofY = (z) => He + 0.12 + (Dp / 2 - Math.abs(z)) * TP, Hr = roofY(0), SOF = He - 0.33;
  const tone = o.tone || [0.8, 0.79, 0.74], trimC = o.trim || [0.86, 0.85, 0.8], wear = o.wear ?? 0.4, e = o.ell || 1;
  const wood = () => [0, 0.15 + rng() * 0.3, rng(), rng()];
  const cTrim = (ao = 1, k = 1) => DT.col(trimC[0] * k, trimC[1] * k, trimC[2] * k, ao), cSide = (ao = 1) => DT.col(tone[0], tone[1], tone[2], ao);
  const WHITE = ['plank', 1, [1, 0.2], [0.7, 1, 0.6]];

  // yaw turns a box's local x onto the wall's ex; its local +z then points into the house
  const mkWall = (C, n, len) => ({ C, n, ex: [-n[2], 0, n[0]], len, yaw: Math.atan2(-n[0], -n[2]) });
  const P = (w, s, t, d = 0) => [w.C[0] + w.ex[0] * s + w.n[0] * d, t, w.C[2] + w.ex[2] * s + w.n[2] * d];
  const plane = (w, d = 0) => ({ O: [w.C[0] + w.n[0] * d, 0, w.C[2] + w.n[2] * d], ex: w.ex, ey: UP, n: w.n });
  // box aligned with a wall: size = [along, up, depth]
  const wbox = (mat, w, s, t, d, size, opt = {}) => DT.box(mat, P(w, s, t, d), size, { ...opt, yaw: w.yaw });

  // ------------------------------------------------------------------ siding with its hidden twins, and the studs behind it
  function siding(w, outline, holes, base, seedW) {
    const uo = [R(0, 7), -Y0]; let last = 0;
    DT.lod(0); cSide(1); DT.aux(seedW, wear);
    DT.panels('siding', plane(w), outline, 2.3, 1.2, holes, uo, (c) => {
      if (c.area < 0.14) { DT.part(last); return; }
      const k = Math.sqrt(c.area / (c.w * c.h));
      last = K.partTwin(S, 'wall', P(w, c.sc, c.tc, 0), w.ex, w.n, UP, c.w * k / 2.4, 1, c.h * k / 1.2, [0, wear * 0.4, fr(c.s0 + uo[0]), 0.01], K.T(S, base, 16), 'wall');
    });
  }
  function studs(w, y0, topFn, holes, thr) {
    const n = Math.round(w.len / 0.6);
    for (let i = 0; i <= n; i++) {
      const s = -w.len / 2 + 0.06 + (w.len - 0.12) * i / n, top = topFn(s);
      const hs = holes.filter((h) => s > h[0] - 0.03 && s < h[1] + 0.03).sort((a, b) => a[2] - b[2]);
      let y = y0;
      for (const h of hs) { if (h[2] - y > 0.25) K.member(S, 'beam', P(w, s, y, -0.08), P(w, s, h[2], -0.08), 0.045, 0.095, wood(), K.T(S, thr, 10), 'post'); y = h[3]; }
      if (top - y > 0.25) K.member(S, 'beam', P(w, s, y, -0.08), P(w, s, top, -0.08), 0.045, 0.095, wood(), K.T(S, thr, 10), 'post');
    }
    for (const h of holes) K.member(S, 'beam', P(w, h[0] - 0.05, h[3] + 0.07, -0.08), P(w, h[1] + 0.05, h[3] + 0.07, -0.08), 0.095, 0.14, wood(), K.T(S, thr, 8), 'beam');
  }
  const plates = (w, y, thr) => { for (let j = 0; j < 2; j++) K.member(S, 'beam', P(w, -w.len / 2 + j * w.len / 2, y, -0.08), P(w, -w.len / 2 + (j + 1) * w.len / 2, y, -0.08), 0.095, 0.09, wood(), K.T(S, thr, 8), 'plate'); };

  // ------------------------------------------------------------------ a double-hung window, one over one
  function windowUnit(w, s, y0, y1, ww, opt = {}) {
    const h = y1 - y0, sd = R(0, 100), mid = y0 + h * 0.5, dU = -0.05, dL = -0.082;
    // sash and glass fly as one unit
    DT.lod(0);
    K.partTwin(S, 'window', P(w, s, mid, dU), w.ex, w.n, UP, ww, 1, h / 1.4, [0, 0, rng(), rng()], K.T(S, 56, 12), 'window');
    DT.col(1, 1, 1, 1); DT.aux(ww, h, sd, opt.lit ? 1 : 0);
    DT.rect('glass', P(w, s - ww / 2, y0, dL), w.ex, UP, 0, ww, 0, h / 2, w.n);
    DT.rect('glass', P(w, s - ww / 2, y0, dU), w.ex, UP, 0, ww, h / 2, h, w.n);
    DT.aux(sd, wear * 0.7, 0.25);
    const sash = (d, a, b, lower) => {
      cTrim(0.75, 0.97);
      for (const sg of [-1, 1]) wbox('trim', w, s + sg * (ww / 2 - 0.024), (a + b) / 2, d + 0.012, [0.048, b - a, 0.034]);
      wbox('trim', w, s, b - (lower ? 0.02 : 0.026), d + 0.012, [ww - 0.09, lower ? 0.04 : 0.052, 0.034]);
      wbox('trim', w, s, a + (lower ? 0.035 : 0.02), d + 0.012, [ww - 0.09, lower ? 0.07 : 0.04, 0.034]);
      if (opt.two) wbox('trim', w, s, (a + b) / 2, d + 0.01, [0.022, b - a - 0.08, 0.026]);
    };
    DT.lod(1); sash(dU, mid - 0.02, y1, false); sash(dL, y0, mid + 0.02, true);
    // casing, drip cap, sill and apron
    DT.lod(0);
    K.part(S, P(w, s, mid, 0.05), K.T(S, 62, 12), 'trim', WHITE);
    cTrim(1); DT.aux(sd + 3, wear, 0.2);
    for (const sg of [-1, 1]) wbox('trim', w, s + sg * (ww / 2 + 0.055), mid, 0.013, [0.11, h, 0.026]);
    wbox('trim', w, s, y1 + 0.065, 0.015, [ww + 0.26, 0.13, 0.03]);
    wbox('trim', w, s, y1 + 0.142, 0.028, [ww + 0.32, 0.026, 0.056]);
    wbox('trim', w, s, y0 - 0.022, 0.0, [ww + 0.28, 0.044, 0.15]);
    wbox('trim', w, s, y0 - 0.092, 0.011, [ww + 0.2, 0.095, 0.022]);
    // jamb and head returns into the wall
    DT.lod(1); cTrim(0.55);
    for (const sg of [-1, 1]) { const a = s + sg * ww / 2; DT.poly('trim', [P(w, a, y0, 0.0), P(w, a, y0, dL - 0.01), P(w, a, y1, dL - 0.01), P(w, a, y1, 0.0)], [[0, 0], [0.09, 0], [0.09, h], [0, h]], [-sg * w.ex[0], 0, -sg * w.ex[2]]); }
    DT.poly('trim', [P(w, s - ww / 2, y1, 0), P(w, s + ww / 2, y1, 0), P(w, s + ww / 2, y1, dL), P(w, s - ww / 2, y1, dL)], [[0, 0], [0, ww], [0.09, ww], [0.09, 0]], [0, -1, 0]);
    DT.lod(0);
    if (opt.ac) {
      // a window unit propped in the lower sash, sagging outward, streaked with rust
      K.part(S, P(w, s, y0 + 0.2, 0.2), K.T(S, 50, 10), 'ac', ['scrap', 1, [0, 0.5], [0.6, 1, 0.6]]);
      DT.col(0.47, 0.46, 0.42, 0.9); DT.aux(0.55, 0.25, 0.5);
      DT.box('metal', P(w, s, y0 + 0.2, 0.16), [0.6, 0.38, 0.5], { rot: [-0.05, w.yaw, 0] });
      DT.lod(1); DT.col(0.03, 0.03, 0.032, 1); DT.aux(0.7, 0.1, 0.2);
      for (let k = 0; k < 7; k++) wbox('metal', w, s, y0 + 0.07 + k * 0.045, 0.415, [0.52, 0.012, 0.012]);
      DT.col(0.3, 0.27, 0.22, 1); DT.bar('board', P(w, s, y0 - 0.3, 0.03), P(w, s, y0 + 0.01, 0.36), 0.04, 0.04);
      DT.lod(0);
    }
    return [s - ww / 2, s + ww / 2, y0, y1];
  }

  // ------------------------------------------------------------------ doors
  function doorUnit(w, s, y0, ww, hh, opt = {}) {
    const y1 = y0 + hh, sd = R(0, 100), dD = -0.07;
    DT.lod(0);
    K.part(S, P(w, s, y0 + hh / 2, 0), K.T(S, 60, 12), 'door', ['plank', 3, [-0.6, 0.3], [1.2, 1, 0.8]]);
    // the door itself: four panels and a light, paint long gone flat
    const dc = opt.color || [0.17, 0.2, 0.17];
    DT.col(dc[0], dc[1], dc[2], 0.75); DT.aux(sd, 0.5, 0.1);
    wbox('trim', w, s, y0 + hh / 2, dD - 0.02, [ww, hh, 0.04]);
    DT.lod(1);
    for (const [px, py, pw, ph] of [[-0.21, 0.42, 0.3, 0.55], [0.21, 0.42, 0.3, 0.55]]) { DT.col(dc[0] * 0.85, dc[1] * 0.85, dc[2] * 0.85, 0.6); wbox('trim', w, s + px, y0 + py, dD + 0.004, [pw, ph, 0.012]); }
    DT.col(1, 1, 1, 1); DT.aux(0.6, 0.7, sd, opt.lit ? 0.7 : 0);
    DT.rect('glass', P(w, s - 0.3, y0 + 1.05, dD + 0.006), w.ex, UP, 0, 0.6, 0, 0.7, w.n);
    DT.col(0.32, 0.27, 0.16, 1); DT.aux(0.35, 0.9, 0.3); DT.lathe('metal', P(w, s + ww / 2 - 0.09, y0 + 0.98, dD), w.n, [[0.012, 0], [0.012, 0.04], [0.03, 0.05], [0.032, 0.07], [0.0, 0.085]], { seg: 8 });
    // screen door: a light frame, a kick board and dark mesh
    cTrim(0.9); DT.aux(sd + 1, wear + 0.2, 0.1);
    const d0 = -0.012;
    for (const sg of [-1, 1]) wbox('trim', w, s + sg * (ww / 2 - 0.04), y0 + hh / 2, d0, [0.08, hh - 0.02, 0.026]);
    wbox('trim', w, s, y1 - 0.06, d0, [ww - 0.16, 0.1, 0.026]); wbox('trim', w, s, y0 + 0.11, d0, [ww - 0.16, 0.2, 0.026]); wbox('trim', w, s, y0 + 0.95, d0, [ww - 0.16, 0.09, 0.026]);
    DT.col(0.05, 0.052, 0.055, 0.8); DT.aux(0.5, 0.6, 0.1);
    DT.rect('metal', P(w, s - ww / 2 + 0.08, y0 + 0.2, d0 - 0.005), w.ex, UP, 0, ww - 0.16, 0, hh - 0.3, w.n, [0, 0], 3);
    // casing and threshold
    DT.lod(0); cTrim(1); DT.aux(sd + 2, wear, 0.2);
    for (const sg of [-1, 1]) wbox('trim', w, s + sg * (ww / 2 + 0.06), y0 + hh / 2, 0.013, [0.12, hh, 0.026]);
    wbox('trim', w, s, y1 + 0.07, 0.015, [ww + 0.28, 0.14, 0.03]); wbox('trim', w, s, y1 + 0.152, 0.028, [ww + 0.34, 0.026, 0.056]);
    DT.col(0.3, 0.27, 0.23, 0.8); wbox('board', w, s, y0 - 0.02, 0.02, [ww + 0.1, 0.04, 0.2]);
    DT.lod(1); cTrim(0.5);
    for (const sg of [-1, 1]) { const a = s + sg * ww / 2; DT.poly('trim', [P(w, a, y0, 0.0), P(w, a, y0, dD), P(w, a, y1, dD), P(w, a, y1, 0.0)], [[0, 0], [0.09, 0], [0.09, hh], [0, hh]], [-sg * w.ex[0], 0, -sg * w.ex[2]]); }
    DT.poly('trim', [P(w, s - ww / 2, y1, 0), P(w, s + ww / 2, y1, 0), P(w, s + ww / 2, y1, dD), P(w, s - ww / 2, y1, dD)], [[0, 0], [0, ww], [0.09, ww], [0.09, 0]], [0, -1, 0]);
    DT.lod(0);
    return [s - ww / 2, s + ww / 2, y0 - 0.05, y1];
  }

  // ------------------------------------------------------------------ a shingled slope: parts with shingle twins
  // pl.ex runs along the eave, pl.ey up the slope
  function shingles(pl, outline, base, seedR, role) {
    const uo = [R(0, 5), 0]; let last = 0;
    DT.lod(0); DT.col(1, 1, 1, 1); DT.aux(seedR, o.roofAge ?? 0.5);
    DT.panels('roof', pl, outline, 2.4, 1.25, [], uo, (c) => {
      if (c.area < 0.2) { DT.part(last); return; }
      const k = Math.sqrt(c.area / (c.w * c.h)), cc = [pl.O[0] + pl.ex[0] * c.sc + pl.ey[0] * c.tc, pl.O[1] + pl.ex[1] * c.sc + pl.ey[1] * c.tc, pl.O[2] + pl.ex[2] * c.sc + pl.ey[2] * c.tc];
      const edge = c.r === 0 || c.c === 0;
      last = K.partTwin(S, 'shingle', cc, pl.ex, pl.n, pl.ey, c.w * k / 2.4, 1, c.h * k / 1.2, [0, 0.2, fr(c.s0 + uo[0]), 0.01], K.T(S, base, 12) - (edge ? 4 : 0), role);
    });
  }

  // ================================================================== MAIN BLOCK
  const wF = mkWall([0, 0, -Dp / 2], [0, 0, -1], W), wB = mkWall([0, 0, Dp / 2], [0, 0, 1], W), wR = mkWall([W / 2, 0, 0], [1, 0, 0], Dp), wL = mkWall([-W / 2, 0, 0], [-1, 0, 0], Dp);
  const G0 = 1.15, G1 = 2.85, U0 = 3.75, U1 = 5.05, WW = 0.86;        // ground and upper window sill/head
  const litN = o.lit || 0; let litLeft = litN;
  const lit = (p) => { if (litLeft > 0 && rng() < p) { litLeft--; return true; } return false; };

  // foundation: coursed limestone, carried well below grade so no corner ever floats
  DT.lod(0); DT.part(0); DT.col(1, 1, 1, 1); DT.aux(0, 0);
  for (const w of [wF, wB, wR, wL]) wbox('stone', w, 0, (FY - 0.7) / 2, -0.15, [w.len - (w.n[0] ? 0.5 : 0), FY + 0.7, 0.26], { grain: 1, uo: [R(0, 5), 0] });
  // ground floor deck stays on the foundation when everything else has gone
  DT.col(0.62, 0.55, 0.45, 1); DT.aux(R(0, 9), 1);
  DT.rect('board', [-W / 2 + 0.1, FY + 0.06, -Dp / 2 + 0.1], [1, 0, 0], [0, 0, 1], 0, W - 0.2, 0, Dp - 0.2, UP, [0, 0], [1 / 0.09, 1]);
  DT.col(0.05, 0.045, 0.04, 1); DT.rect('board', [-W / 2 + 0.1, FY + 0.04, -Dp / 2 + 0.1], [1, 0, 0], [0, 0, 1], 0, W - 0.2, 0, Dp - 0.2, [0, -1, 0]);

  // front
  const hF = [windowUnit(wF, -2.75, G0, G1, WW, { lit: lit(0.5) }), windowUnit(wF, 2.75, G0, G1, WW, { lit: lit(0.6) }), doorUnit(wF, 0, FY + 0.09, 0.92, 2.08, { lit: litN > 0 }),
    windowUnit(wF, -2.75, U0, U1, WW, {}), windowUnit(wF, 0, U0, U1, WW, { lit: lit(0.25) }), windowUnit(wF, 2.75, U0, U1, WW, {})];
  // back: the ell covers one half of the ground floor
  const hB = [windowUnit(wB, e * 2.5, G0, G1, WW, {}), windowUnit(wB, e * 2.5, U0, U1, WW, {}), windowUnit(wB, -e * 2.1, U0, U1, WW, {})];
  const side = (w, sg) => [windowUnit(w, -1.75, G0, G1, WW, { ac: sg === o.acSide, lit: sg === -e && lit(0.7) }), windowUnit(w, 1.75, G0, G1, WW, {}), windowUnit(w, -1.75, U0, U1, WW, {}), windowUnit(w, 1.75, U0, U1, WW, {}), windowUnit(w, 0, 6.55, 7.25, 0.56, {})];
  const hR = side(wR, 1), hL = side(wL, -1);
  const rectO = (w) => [[-w.len / 2, Y0], [w.len / 2, Y0], [w.len / 2, SOF], [-w.len / 2, SOF]];
  const gabO = (w) => [[-w.len / 2, Y0], [w.len / 2, Y0], [w.len / 2, roofY(w.len / 2) - 0.1], [0, Hr - 0.1], [-w.len / 2, roofY(w.len / 2) - 0.1]];
  siding(wF, rectO(wF), hF, 64, 1.3); siding(wB, rectO(wB), hB, 64, 2.7); siding(wR, gabO(wR), hR, 64, 4.1); siding(wL, gabO(wL), hL, 64, 5.9);
  studs(wF, FY + 0.1, () => He, hF, 80); studs(wB, FY + 0.1, () => He, hB, 80);
  studs(wR, FY + 0.1, (s) => roofY(s) - 0.25, hR, 80); studs(wL, FY + 0.1, (s) => roofY(s) - 0.25, hL, 80);
  for (const w of [wF, wB, wR, wL]) { plates(w, FY + 0.1, 84); if (w.n[2]) plates(w, He, 82); }

  // water table, corner boards, frieze
  DT.lod(0); DT.aux(R(0, 9), wear + 0.15, 0.15);
  for (const w of [wF, wB, wR, wL]) {
    K.part(S, P(w, 0, 0.45, 0), K.T(S, 66, 10), 'trim', WHITE); cTrim(1);
    wbox('trim', w, 0, Y0 - 0.075, 0.016, [w.len + 0.07, 0.15, 0.032], { grain: 0 }); wbox('trim', w, 0, Y0 + 0.008, 0.03, [w.len + 0.1, 0.022, 0.06], { grain: 0 });
    for (const sg of [-1, 1]) { K.part(S, P(w, sg * w.len / 2, 3, 0), K.T(S, 60, 12), 'trim', WHITE); cTrim(1); wbox('trim', w, sg * (w.len / 2 - 0.035), (Y0 + SOF) / 2, 0.014, [0.12, SOF - Y0, 0.028]); }
    if (w.n[2]) { K.part(S, P(w, 0, SOF - 0.1, 0), K.T(S, 58, 10), 'trim', WHITE); cTrim(0.8); wbox('trim', w, 0, SOF - 0.085, 0.012, [w.len - 0.1, 0.17, 0.024], { grain: 0 }); }
  }

  // floors, partitions, a staircase of light through the frame when the skin goes
  for (let i = 0; i <= 15; i++) {
    const x = -W / 2 + 0.1 + (W - 0.2) * i / 15;
    K.member(S, 'beam', [x, 3.0, -Dp / 2 + 0.1], [x, 3.0, Dp / 2 - 0.1], 0.045, 0.19, wood(), K.T(S, 82, 8), 'joist');
    K.member(S, 'beam', [x, He + 0.06, -Dp / 2], [x, He + 0.06, Dp / 2], 0.045, 0.14, wood(), K.T(S, 80, 8), 'joist');
    for (const sg of [-1, 1]) K.member(S, 'beam', [x, He - 0.03 - OH * TP * 0.8, sg * (Dp / 2 + OH * 0.8)], [x, Hr - 0.24, sg * 0.03], 0.045, 0.14, wood(), K.T(S, 78, 10), 'rafter');
  }
  for (let j = 0; j < 2; j++) K.member(S, 'beam', [-W / 2 + j * W / 2, Hr - 0.26, 0], [-W / 2 + (j + 1) * W / 2, Hr - 0.26, 0], 0.04, 0.2, wood(), K.T(S, 80, 8), 'ridge');
  DT.lod(0);
  for (const [y, thr] of [[3.11, 80], [He + 0.14, 76]]) {
    DT.col(0.5, 0.43, 0.34, 0.7); DT.aux(R(0, 9), 1);
    DT.panels('board', { O: [0, y, 0], ex: [1, 0, 0], ey: [0, 0, 1], n: UP }, [[-W / 2 + 0.1, -Dp / 2 + 0.1], [W / 2 - 0.1, -Dp / 2 + 0.1], [W / 2 - 0.1, Dp / 2 - 0.1], [-W / 2 + 0.1, Dp / 2 - 0.1]], 2.25, 2.4, [], [0, 0],
      (c) => K.part(S, [c.sc, y, c.tc], K.T(S, thr, 8), 'floor', ['plank', 2, [0, 0.4], [1, 1, 0.9]]), [1 / 0.09, 1]);
  }
  const paper = [[0.42, 0.40, 0.33], [0.33, 0.37, 0.33], [0.43, 0.36, 0.30], [0.36, 0.36, 0.40]];
  const partition = (a, b, y0, y1) => {
    const c = paper[(rng() * paper.length) | 0]; K.part(S, [(a[0] + b[0]) / 2, (y0 + y1) / 2, (a[1] + b[1]) / 2], K.T(S, 74, 10), 'wall', ['scrap', 2, [0, 0.1], [0.9, 1, 0.9]]);
    DT.col(c[0], c[1], c[2], 0.55); DT.aux(R(0, 9), 0.1, 0);
    DT.poly('trim', [[a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]]], [[0, 0], [3, 0], [3, 2.5], [0, 2.5]]);
  };
  for (const [y0, y1] of [[FY + 0.08, 2.9], [3.13, He]]) { partition([-0.8, -Dp / 2 + 0.15], [-0.8, Dp / 2 - 0.15], y0, y1); partition([-0.8, 0.5], [W / 2 - 0.15, 0.5], y0, y1); partition([-W / 2 + 0.15, -0.6], [-0.8, -0.6], y0, y1); }

  // ---- roof
  const RL = W + 2 * RK, slope = Math.hypot(Dp / 2 + OH, (Dp / 2 + OH) * TP), cs = (Dp / 2 + OH) / slope, sn = (Dp / 2 + OH) * TP / slope;
  for (const sg of [-1, 1]) {
    const pl = { O: [0, roofY(Dp / 2 + OH), sg * (Dp / 2 + OH)], ex: [-sg, 0, 0], ey: [0, sn, -sg * cs], n: [0, cs, sg * sn] };
    shingles(pl, [[-RL / 2, 0], [RL / 2, 0], [RL / 2, slope], [-RL / 2, slope]], 50, 3 + sg, 'roof');
    // fascia, soffit and the half-round gutter with its downpipes
    const zE = sg * (Dp / 2 + OH), yE = roofY(Dp / 2 + OH);
    K.part(S, [0, yE, zE], K.T(S, 54, 10), 'trim', WHITE); cTrim(1); DT.aux(R(0, 9), wear + 0.2, 0.15);
    DT.box('trim', [0, yE - 0.1, zE - sg * 0.012], [RL, 0.18, 0.024], { grain: 0 });
    cTrim(0.6); DT.rect('trim', [-W / 2 - RK, yE - 0.17, sg * Dp / 2], [1, 0, 0], [0, 0, sg], 0, RL, 0, OH, [0, -1, 0]);
    DT.lod(1);
    K.part(S, [0, yE, zE], K.T(S, 44, 10), 'gutter', ['strut', 2, [0, 0.4], [1.4, 1.4, 2.5]]);
    DT.col(0.36, 0.37, 0.37, 1); DT.aux(0.5, 0.85, 0.35);
    const gy = yE - 0.05, gz = zE + sg * 0.062;
    DT.tube('metal', [-RL / 2, gy, gz], [RL / 2, gy - 0.03, gz], 0.058, { seg: 6, arc: [Math.PI, Math.PI * 2], up: [0, 1, 0], caps: [true, true] });
    for (const sx of [-1, 1]) {
      const x = sx * (W / 2 + 0.2), wx = sx * (W / 2 + 0.05), wz = sg * (Dp / 2 + 0.07);
      DT.tube('metal', [x, gy - 0.05, gz], [wx, gy - 0.42, wz], 0.036, { seg: 6 }); DT.tube('metal', [wx, gy - 0.42, wz], [wx, 0.72, wz], 0.036, { seg: 6 }); DT.tube('metal', [wx, 0.72, wz], [wx + sx * 0.02, 0.5, wz + sg * 0.22], 0.036, { seg: 6 });
    }
    DT.lod(0);
  }
  // rake boards and their soffits on the gable ends, ridge cap
  for (const sx of [-1, 1]) for (const sg of [-1, 1]) {
    const x = sx * (W / 2 + RK), a = [x, roofY(Dp / 2 + OH) - 0.09, sg * (Dp / 2 + OH)], b = [x, Hr - 0.09, 0];
    K.part(S, [x, (a[1] + b[1]) / 2, sg * Dp / 4], K.T(S, 52, 10), 'trim', WHITE); cTrim(1); DT.aux(R(0, 9), wear + 0.2, 0.15);
    DT.bar('trim', a, b, 0.024, 0.18, { ext: 0.05 });
    cTrim(0.6); DT.poly('trim', [[sx * W / 2, a[1] - 0.06, a[2]], [x, a[1] - 0.06, a[2]], [x, b[1] - 0.06, 0], [sx * W / 2, b[1] - 0.06, 0]], [[0, 0], [RK, 0], [RK, slope], [0, slope]], [0, -1, 0]);
  }
  K.part(S, [0, Hr, 0], K.T(S, 46, 8), 'roof', ['shingle', 3, [0, 0.2], [0.25, 1, 0.5]]);
  DT.col(0.86, 0.86, 0.86, 1); DT.aux(7.7, o.roofAge ?? 0.5);
  for (const sg of [-1, 1]) DT.rect('roof', [-RL / 2, Hr + 0.012, 0], [1, 0, 0], [0, -sn, sg * cs], 0, RL, 0, 0.16, [0, cs, sg * sn], [0, 0.03], [1, 0.6]);

  // ---- chimney: brick, corbelled cap, clay flue; it goes a few courses at a time
  const cx = o.chimX ?? 1.7, cz = 0.25, cb = roofY(cz + 0.3) - 0.2, ct = Hr + 0.95;
  DT.aux(R(0, 9), 0.6);
  for (let k = 0; k < 3; k++) {
    const y0 = cb + (ct - cb) * k / 3, y1 = cb + (ct - cb) * (k + 1) / 3;
    K.part(S, [cx, (y0 + y1) / 2, cz], K.T(S, 72 - k * 7, 6), 'chimney', ['scrap', 4, [1, 0.3], [0.22, 1, 0.22]]);
    DT.col(0.82, 0.8, 0.78, 1); DT.box('brick', [cx, (y0 + y1) / 2, cz], [0.6, y1 - y0, 0.6], { grain: 1, skip: k < 2 ? 'y+' : '' });
    if (k === 2) {
      DT.col(0.74, 0.72, 0.7, 1); DT.box('brick', [cx, ct - 0.19, cz], [0.66, 0.075, 0.66], { grain: 1 }); DT.box('brick', [cx, ct - 0.09, cz], [0.72, 0.075, 0.72], { grain: 1 });
      DT.col(0.75, 0.74, 0.7, 1); DT.box('concrete', [cx, ct - 0.02, cz], [0.76, 0.07, 0.76]);
      DT.col(0.3, 0.17, 0.11, 1); DT.aux(0.9, 0, 0.3); DT.tube('metal', [cx, ct, cz], [cx, ct + 0.22, cz], 0.13, { seg: 8 }); DT.col(0.02, 0.02, 0.02, 1); DT.tube('metal', [cx, ct + 0.21, cz], [cx, ct + 0.211, cz], 0.12, { seg: 8, caps: [false, true], r1: 0.001 });
      DT.aux(R(0, 9), 0.6);
    }
  }
  DT.part(0); DT.lod(1); DT.col(0.2, 0.2, 0.2, 1); DT.aux(0.6, 0.6, 0.3);
  for (const sg of [-1, 1]) DT.box('metal', [cx, roofY(cz + sg * 0.32) + 0.03, cz + sg * 0.32], [0.7, 0.18, 0.02], { rot: [sg * 0.3, 0, 0] });
  DT.lod(0);

  // ================================================================== FRONT PORCH
  const PD = 1.9, PX = 3.6, pz = -Dp / 2 - PD, DY = FY + 0.02, PT = 0.22, YA = 3.5, PO = 0.3, YB = YA - (PD + PO) * PT, BY = YB + PO * PT - 0.02;
  const posts = [[-PX + 0.1, pz + 0.08], [-1.15, pz + 0.08], [1.15, pz + 0.08], [PX - 0.1, pz + 0.08]];
  DT.aux(R(0, 9), wear + 0.1, 0.2);
  const post = (x, z, half) => {
    K.part(S, [x, 1.6, z], K.T(S, 70, 12), 'porch', ['beam', 1, [1, 0.2], [0.8, 0.6, 0.55]]); cTrim(1);
    const d = half ? 0.07 : 0.13;
    DT.box('trim', [x, (DY + BY - 0.22) / 2, z], [0.13, BY - 0.22 - DY, d]);
    DT.lod(1); DT.box('trim', [x, DY + 0.12, z], [0.17, 0.24, d + 0.04]); DT.box('trim', [x, DY + 0.26, z], [0.15, 0.03, d + 0.02]); DT.box('trim', [x, BY - 0.26, z], [0.18, 0.07, d + 0.05]); DT.box('trim', [x, BY - 0.33, z], [0.15, 0.03, d + 0.02]); DT.lod(0);
  };
  for (const [x, z] of posts) post(x, z, false);
  for (const sx of [-1, 1]) post(sx * (PX - 0.1), -Dp / 2 - 0.05, true);
  // beam, ceiling, deck, skirt and piers
  K.part(S, [0, BY, pz], K.T(S, 68, 10), 'porch', ['beam', 2, [1, 0.2], [0.9, 0.9, 0.8]]); cTrim(0.9);
  DT.box('trim', [0, BY - 0.11, pz + 0.08], [2 * PX, 0.22, 0.15], { grain: 0 });
  for (const sx of [-1, 1]) DT.box('trim', [sx * (PX - 0.1), BY - 0.11, (pz - Dp / 2) / 2 + 0.04], [0.15, 0.22, PD - 0.08], { grain: 2 });
  K.part(S, [0, BY, pz + 1], K.T(S, 60, 10), 'porch', ['plank', 3, [1, 0.2], [1, 1, 0.9]]);
  DT.col(0.78, 0.84, 0.83, 0.55); DT.aux(R(0, 9), 0.2, 0.1); DT.rect('trim', [-PX, BY - 0.005, pz], [1, 0, 0], [0, 0, 1], 0, 2 * PX, 0, PD, [0, -1, 0], [0, 0], [1, 1]);
  DT.col(0.47, 0.44, 0.4, 1); DT.aux(R(0, 9), 1);
  DT.panels('board', { O: [0, DY, pz], ex: [1, 0, 0], ey: [0, 0, 1], n: UP }, [[-PX, -0.06], [PX, -0.06], [PX, PD], [-PX, PD]], 2.4, 2, [], [0, 0],
    (c) => K.part(S, [c.sc, DY, pz + c.tc], K.T(S, 74, 10), 'deck', ['plank', 3, [0, 0.4], [0.8, 1, 0.8]]), [1 / 0.095, 1]);
  K.part(S, [0, DY - 0.1, pz], K.T(S, 76, 8), 'deck', ['plank', 2, [0, 0.4], [1, 1, 1]]);
  DT.col(0.42, 0.4, 0.37, 0.9); DT.aux(R(0, 9), 0);
  DT.box('board', [0, DY - 0.11, pz - 0.05], [2 * PX + 0.04, 0.2, 0.03], { grain: 0 });
  for (const sx of [-1, 1]) DT.box('board', [sx * (PX + 0.005), DY - 0.11, pz + PD / 2 - 0.03], [0.03, 0.2, PD + 0.05], { grain: 2 });
  DT.part(0); DT.col(0.03, 0.028, 0.025, 1);
  DT.rect('board', [-PX + 0.05, -0.5, pz + 0.12], [1, 0, 0], UP, 0, 2 * PX - 0.1, 0, DY + 0.38, [0, 0, -1]);
  for (const sx of [-1, 1]) DT.rect('board', [sx * (PX - 0.12), -0.5, pz + 0.12], [0, 0, 1], UP, 0, PD - 0.1, 0, DY + 0.38, [sx, 0, 0]);
  DT.col(1, 1, 1, 1); DT.aux(0, 0);
  for (const [x, z] of posts) DT.box('stone', [x, (DY - 0.2 - 0.6) / 2, z], [0.34, DY - 0.2 + 0.6, 0.34], { grain: 1, uo: [R(0, 5), R(0, 5)] });
  // steps
  K.part(S, [0, 0.2, pz - 0.4], K.T(S, 72, 8), 'steps', ['plank', 3, [0, 0.4], [0.9, 1.2, 0.6]]);
  DT.col(0.45, 0.42, 0.38, 1); DT.aux(R(0, 9), 0);
  for (let k = 0; k < 2; k++) DT.box('board', [0, DY - 0.155 * (k + 1), pz - 0.2 - 0.29 * k], [1.7, 0.04, 0.31], { grain: 0 });
  // three notched stringers carry the treads down to a flat stone; a toe board closes the back of each step
  for (const sx of [-0.78, 0, 0.78]) for (let k = 0; k < 2; k++) { const top = DY - 0.155 * (k + 1) - 0.02, z1 = pz - 0.03, z0 = pz - 0.33 - 0.29 * k; DT.box('board', [sx, (top - 0.3) / 2, (z0 + z1) / 2], [0.045, top + 0.3, z1 - z0], { grain: 2, uo: [R(0, 5), R(0, 5)] }); }
  DT.col(0.36, 0.34, 0.31, 0.75); for (let k = 0; k < 2; k++) DT.box('board', [0, DY - 0.155 * (k + 1) - 0.09, pz - 0.075 - 0.29 * k], [1.6, 0.13, 0.02], { grain: 0 });
  DT.col(0.75, 0.73, 0.68, 0.9); DT.aux(0, 0); DT.box('concrete', [0.03, -0.24, pz - 0.62], [1.9, 0.56, 0.5], { yaw: 0.03 }); DT.col(0.45, 0.42, 0.38, 1); DT.aux(R(0, 9), 0);
  // railing with square balusters, open at the steps
  const rail = (a, b) => {
    K.part(S, [(a[0] + b[0]) / 2, 0.9, (a[1] + b[1]) / 2], K.T(S, 52, 12), 'rail', ['plank', 2, [1, 0.2], [0.5, 1, 0.8]]); cTrim(1); DT.aux(R(0, 9), wear + 0.2, 0.2);
    DT.bar('trim', [a[0], DY + 0.86, a[1]], [b[0], DY + 0.86, b[1]], 0.07, 0.045); DT.bar('trim', [a[0], DY + 0.13, a[1]], [b[0], DY + 0.13, b[1]], 0.05, 0.04);
    DT.lod(1);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.round(len / 0.125);
    for (let i = 1; i < n; i++) { const t = i / n, x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t; DT.box('trim', [x, DY + 0.495, z], [0.03, 0.69, 0.03], { skip: 'y+y-' }); }
    DT.lod(0);
  };
  rail(posts[0], posts[1]); rail(posts[2], posts[3]);
  for (const sx of [-1, 1]) rail([sx * (PX - 0.1), pz + 0.08], [sx * (PX - 0.1), -Dp / 2 - 0.05]);
  // hipped porch roof
  { const sl = Math.hypot(PD + PO, (PD + PO) * PT), c2 = (PD + PO) / sl, s2 = (PD + PO) * PT / sl, EX = PX + PO, zE = pz - PO;
    shingles({ O: [0, YB, zE], ex: [1, 0, 0], ey: [0, s2, c2], n: [0, c2, -s2] }, [[-EX, 0], [EX, 0], [EX - (PD + PO), sl], [-EX + (PD + PO), sl]], 48, 11, 'porch');
    for (const sx of [-1, 1]) shingles({ O: [sx * EX, YB, zE], ex: [0, 0, sx], ey: [-sx * c2, s2, 0], n: [sx * s2, c2, 0] }, sx > 0 ? [[0, 0], [PD + PO, 0], [PD + PO, sl]] : [[-(PD + PO), 0], [0, 0], [-(PD + PO), sl]], 48, 12 + sx, 'porch');
    K.part(S, [0, YB, zE], K.T(S, 50, 10), 'trim', WHITE); cTrim(1); DT.aux(R(0, 9), wear + 0.2, 0.15);
    DT.box('trim', [0, YB - 0.08, zE + 0.012], [2 * EX, 0.15, 0.024], { grain: 0 });
    for (const sx of [-1, 1]) DT.box('trim', [sx * (EX - 0.012), YB - 0.08, (zE - Dp / 2) / 2], [0.024, 0.15, PD + PO], { grain: 2 });
    cTrim(0.6); DT.rect('trim', [-EX, YB - 0.15, zE], [1, 0, 0], [0, 0, 1], 0, 2 * EX, 0, PO + 0.02, [0, -1, 0]);
    for (const sx of [-1, 1]) DT.rect('trim', [sx * EX, YB - 0.15, zE], [-sx, 0, 0], [0, 0, 1], 0, PO + 0.02, 0, PD + PO, [0, -1, 0]);
  }
  // porch light by the door, mailbox-sized true things
  DT.lod(1); DT.part(0); DT.col(0.05, 0.05, 0.05, 1); DT.aux(0.5, 0.6, 0.3);
  wbox('metal', wF, 0.78, 2.1, 0.05, [0.09, 0.14, 0.1]);
  DT.col(1.0, 0.72, 0.38, 1); DT.aux(0.3, 0, 0, litN > 0 ? 2.2 : 0); DT.lathe('metal', P(wF, 0.78, 1.93, 0.07), [0, 1, 0], [[0.0, 0], [0.04, 0.02], [0.05, 0.07], [0.04, 0.11]], { seg: 8 });
  DT.lod(0);

  // ================================================================== REAR ELL (kitchen), one storey, gable to the back
  const EW = 3.7, ED = 3.9, ecx = e * (W / 2 - 0.45 - EW / 2), EH = 3.05, eRoof = (dx) => EH + 0.1 + (EW / 2 - Math.abs(dx)) * TP, EHr = eRoof(0), ESOF = EH - 0.28, z0 = Dp / 2, z1 = Dp / 2 + ED;
  const wEb = mkWall([ecx, 0, z1], [0, 0, 1], EW), wEo = mkWall([ecx + e * EW / 2, 0, (z0 + z1) / 2], [e, 0, 0], ED), wEi = mkWall([ecx - e * EW / 2, 0, (z0 + z1) / 2], [-e, 0, 0], ED);
  DT.part(0); DT.col(1, 1, 1, 1); DT.aux(0, 0);
  for (const w of [wEb, wEo, wEi]) wbox('stone', w, 0, (FY - 0.7) / 2, -0.15, [w.len - (w.n[0] ? 0.3 : 0), FY + 0.7, 0.26], { grain: 1, uo: [R(0, 5), 0] });
  DT.col(0.6, 0.53, 0.44, 1); DT.aux(R(0, 9), 1);
  DT.rect('board', [ecx - EW / 2 + 0.1, FY + 0.06, z0], [1, 0, 0], [0, 0, 1], 0, EW - 0.2, 0, ED - 0.1, UP, [0, 0], [1 / 0.09, 1]);
  const hEb = [doorUnit(wEb, e * 0.8, FY + 0.09, 0.86, 2.04, { color: [0.3, 0.29, 0.26] }), windowUnit(wEb, -e * 0.95, 1.5, 2.5, 0.7, { lit: lit(1) })];
  const hEo = [windowUnit(wEo, 0, 1.3, 2.6, 0.8, { two: true, lit: lit(1) })], hEi = [windowUnit(wEi, 0.3, 1.3, 2.6, 0.8, {})];
  const eGab = [[-EW / 2, Y0], [EW / 2, Y0], [EW / 2, eRoof(EW / 2) - 0.1], [0, EHr - 0.1], [-EW / 2, eRoof(EW / 2) - 0.1]], eRect = [[-ED / 2, Y0], [ED / 2, Y0], [ED / 2, ESOF], [-ED / 2, ESOF]];
  siding(wEb, eGab, hEb, 62, 7.3); siding(wEo, eRect, hEo, 62, 8.1); siding(wEi, eRect, hEi, 62, 9.4);
  studs(wEb, FY + 0.1, (s) => eRoof(s) - 0.25, hEb, 78); studs(wEo, FY + 0.1, () => EH, hEo, 78); studs(wEi, FY + 0.1, () => EH, hEi, 78);
  DT.lod(0); DT.aux(R(0, 9), wear + 0.15, 0.15);
  for (const w of [wEb, wEo, wEi]) {
    K.part(S, P(w, 0, 0.45, 0), K.T(S, 64, 10), 'trim', WHITE); cTrim(1);
    wbox('trim', w, 0, Y0 - 0.075, 0.016, [w.len + 0.07, 0.15, 0.032], { grain: 0 }); wbox('trim', w, 0, Y0 + 0.008, 0.03, [w.len + 0.1, 0.022, 0.06], { grain: 0 });
    const top = w.n[0] ? ESOF : eRoof(EW / 2) - 0.12;
    for (const sg of [-1, 1]) { if (w.n[0] && sg * w.ex[2] < 0) continue; wbox('trim', w, sg * (w.len / 2 - 0.035), (Y0 + top) / 2, 0.014, [0.12, top - Y0, 0.028]); }
    if (w.n[0]) { cTrim(0.8); wbox('trim', w, 0, ESOF - 0.07, 0.012, [w.len - 0.1, 0.14, 0.024], { grain: 0 }); }
  }
  for (let i = 0; i <= 6; i++) {
    const z = z0 + 0.1 + (ED + 0.1) * i / 6;
    K.member(S, 'beam', [ecx - EW / 2, EH + 0.05, z], [ecx + EW / 2, EH + 0.05, z], 0.045, 0.14, wood(), K.T(S, 78, 8), 'joist');
    for (const sg of [-1, 1]) K.member(S, 'beam', [ecx + sg * (EW / 2 + 0.25), eRoof(EW / 2 + 0.25) - 0.14, z], [ecx + sg * 0.03, EHr - 0.24, z], 0.045, 0.13, wood(), K.T(S, 76, 10), 'rafter');
  }
  { const eo = 0.3, sl = Math.hypot(EW / 2 + eo, (EW / 2 + eo) * TP), c2 = (EW / 2 + eo) / sl, s2 = (EW / 2 + eo) * TP / sl, len = ED + RK;
    for (const sg of [-1, 1]) {
      const xE = ecx + sg * (EW / 2 + eo), yE = eRoof(EW / 2 + eo);
      shingles({ O: [xE, yE, z0 + len / 2], ex: [0, 0, sg], ey: [-sg * c2, s2, 0], n: [sg * s2, c2, 0] }, [[-len / 2, 0], [len / 2, 0], [len / 2, sl], [-len / 2, sl]], 50, 20 + sg, 'roof');
      K.part(S, [xE, yE, z0 + len / 2], K.T(S, 54, 10), 'trim', WHITE); cTrim(1); DT.aux(R(0, 9), wear + 0.2, 0.15);
      DT.box('trim', [xE - sg * 0.012, yE - 0.09, z0 + len / 2], [0.024, 0.16, len], { grain: 2 });
      cTrim(0.6); DT.rect('trim', [ecx + sg * EW / 2, yE - 0.15, z0], [sg, 0, 0], [0, 0, 1], 0, eo, 0, len, [0, -1, 0]);
      // rake at the back gable
      K.part(S, [ecx + sg * EW / 4, EHr - 0.5, z1 + RK], K.T(S, 52, 10), 'trim', WHITE); cTrim(1);
      DT.bar('trim', [xE, yE - 0.08, z1 + RK], [ecx, EHr - 0.08, z1 + RK], 0.024, 0.16, { ext: 0.04 });
      cTrim(0.6); DT.poly('trim', [[xE, yE - 0.14, z1], [xE, yE - 0.14, z1 + RK], [ecx, EHr - 0.14, z1 + RK], [ecx, EHr - 0.14, z1]], [[0, 0], [RK, 0], [RK, sl], [0, sl]], [0, -1, 0]);
    }
    K.part(S, [ecx, EHr, z0 + len / 2], K.T(S, 46, 8), 'roof', ['shingle', 2, [0, 0.2], [0.25, 1, 0.5]]);
    DT.col(0.86, 0.86, 0.86, 1); DT.aux(3.3, o.roofAge ?? 0.5);
    for (const sg of [-1, 1]) DT.rect('roof', [ecx, EHr + 0.012, z0], [0, 0, 1], [sg * c2, -s2, 0], 0, len, 0, 0.16, [sg * s2, c2, 0], [0, 0.03], [1, 0.6]);
  }
  // back stoop: two concrete steps, cracked and tilted a little
  DT.part(0); DT.col(0.95, 0.94, 0.9, 1); DT.aux(0, 0);
  { const sx0 = hEb[0][0] + (hEb[0][1] - hEb[0][0]) / 2, p0 = P(wEb, sx0, 0, 0);
    DT.box('concrete', [p0[0], FY / 2 - 0.2, z1 + 0.5], [1.5, FY + 0.4, 1.0], { rot: [0.012, 0, 0.01] }); DT.box('concrete', [p0[0], FY / 4 - 0.25, z1 + 1.15], [1.5, FY / 2 + 0.5, 0.36], { rot: [0.02, 0, -0.01] }); }

  // ================================================================== SMALL TRUE THINGS
  // electric meter and service mast on the gable wall nearest the yard pole
  const wM = e > 0 ? wL : wR, ms = e > 0 ? 2.9 : -2.9;
  DT.lod(1);
  K.part(S, P(wM, ms, 3, 0.1), K.T(S, 48, 10), 'mast', ['strut', 2, [0, 0.4], [1, 1, 2]]);
  DT.col(0.33, 0.34, 0.34, 1); DT.aux(0.55, 0.7, 0.3);
  wbox('metal', wM, ms, 1.55, 0.06, [0.24, 0.36, 0.11]); DT.tube('metal', P(wM, ms, 1.73, 0.05), P(wM, ms, He + 1.3, 0.05), 0.022, { seg: 6 }); DT.tube('metal', P(wM, ms, 1.37, 0.05), P(wM, ms, 0.4, 0.05), 0.016, { seg: 5 });
  DT.col(0.5, 0.52, 0.52, 1); DT.aux(0.12, 0.2, 0.05); DT.lathe('metal', P(wM, ms, 1.58, 0.115), wM.n, [[0.085, 0], [0.085, 0.05], [0.06, 0.09], [0.0, 0.1]], { seg: 10 });
  DT.col(0.3, 0.31, 0.31, 1); DT.aux(0.55, 0.7, 0.3); DT.lathe('metal', P(wM, ms, He + 1.3, 0.05), [wM.ex[0] * 0.2, 1, wM.ex[2] * 0.2], [[0.022, 0], [0.05, 0.03], [0.05, 0.1], [0.0, 0.13]], { seg: 6 });
  o.mast = DT.world(P(wM, ms, He + 1.33, 0.05));
  // rooftop aerial strapped to the gable, bent by twenty winters
  const ax = -e * (W / 2 - 0.25), ay = Hr + 0.02;
  K.part(S, [ax, ay + 1.5, 0.05], K.T(S, 40, 8), 'aerial', ['strut', 4, [0, 0.5], [0.6, 0.6, 1.6]]);
  DT.col(0.42, 0.43, 0.43, 1); DT.aux(0.45, 0.85, 0.3);
  DT.tube('metal', [ax, ay - 0.8, 0.02], [ax + 0.05, ay + 2.5, 0.06], 0.016, { seg: 5 });
  { const by = ay + 2.3, tilt = 0.12, yaw = R(0, 3.1), cyw = Math.cos(yaw), syw = Math.sin(yaw);
    DT.bar('metal', [ax - cyw * 0.9, by - tilt * 0.9, -syw * 0.9 + 0.06], [ax + cyw * 0.9, by + tilt * 0.9, syw * 0.9 + 0.06], 0.02, 0.02);
    for (let k = 0; k < 8; k++) { const t = -0.82 + k * 0.23, hl = 0.52 - k * 0.035 + (k === 0 ? 0.12 : 0); DT.bar('metal', [ax + cyw * t + syw * hl, by + tilt * t, syw * t - cyw * hl + 0.06], [ax + cyw * t - syw * hl, by + tilt * t + R(-0.03, 0.03), syw * t + cyw * hl + 0.06], 0.008, 0.008); } }
  // satellite dish on the fascia corner
  if (o.dish) {
    const dx = e * (W / 2 - 0.5), dz = Dp / 2 + OH - 0.05, dy = roofY(Dp / 2 + OH) + 0.25;
    K.part(S, [dx, dy, dz], K.T(S, 44, 8), 'dish', ['scrap', 1, [0, 0.1], [0.5, 1, 0.5]]);
    DT.col(0.36, 0.37, 0.38, 1); DT.aux(0.5, 0.3, 0.15);
    const dir = [0.25 * e, 0.62, 0.74], prof = []; for (let k = 0; k <= 5; k++) { const r = 0.27 * k / 5; prof.push([r, r * r * 0.9]); }
    DT.lathe('metal', [dx, dy + 0.25, dz], dir, prof, { seg: 12, flip: true });
    DT.tube('metal', [dx, dy - 0.3, dz - 0.05], [dx, dy + 0.22, dz], 0.018, { seg: 5 }); DT.tube('metal', [dx, dy + 0.02, dz + 0.1], [dx + dir[0] * 0.3, dy + 0.25 + dir[1] * 0.3, dz + dir[2] * 0.3], 0.01, { seg: 4 });
    DT.box('metal', [dx + dir[0] * 0.3, dy + 0.25 + dir[1] * 0.3, dz + dir[2] * 0.3], [0.05, 0.05, 0.08]);
  }
  DT.lod(0); DT.part(0);
  return { ell: { x: ecx, z: (z0 + z1) / 2, r: 2.5, hx: EW / 2, hz: ED / 2 }, porch: { z: -Dp / 2 - PD / 2, hx: PX + 0.25, hz: PD / 2 }, W, Dp };
}

// Broadcast-style chase overlay: data burned into the footage, not a game UI. All DOM, text updated at ~10 Hz and only on change.
import '@fontsource/overpass/latin-400.css';
import '@fontsource/overpass/latin-600.css';
import '@fontsource/overpass/latin-700.css';
import '@fontsource/overpass-mono/latin-500.css';
import '@fontsource/overpass-mono/latin-700.css';
import './hud.css';
import * as THREE from 'three';
import { clamp } from '../core/math.js';

const MPH = 2.23694, MI = 1 / 1609.344, FT = 3.28084;
const CARD = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const KEYS = [['W A S D', 'Drive'], ['Space', 'Handbrake'], ['E', 'Hold to drop probe'], ['C', 'Camera'], ['O', 'Slow-motion orbit'], ['H', 'Hide HUD'], ['G', 'Graphics High / Ultra'], ['M', 'Mute'], ['R', 'Restart'], ['Drag', 'Look']];
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const clock = (s) => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
/** US chaser distances: feet inside a fifth of a mile, then tenths of a mile. */
function dist(m) { const mi = m * MI; return mi < 0.2 ? `${fmt(Math.round(m * FT / 10) * 10)} ft` : mi < 10 ? `${mi.toFixed(1)} mi` : `${Math.round(mi)} mi`; }
const set = (el, v) => { if (el._v !== v) { el._v = v; el.textContent = v; } };
const flag = (el, cls, on) => { if (el._c !== on) { el._c = on; el.classList.toggle(cls, on); } };

export async function create(ctx) {
  const root = document.createElement('div'); root.className = 'ti-hud is-intro';
  root.innerHTML = `
  <div class="util" role="toolbar" aria-label="Display options">
    <button type="button" data-a="keys" aria-expanded="false">Keys<kbd>?</kbd></button>
    <button type="button" data-a="gfx" aria-label="Graphics quality"></button>
    <button type="button" data-a="snd"></button>
  </div>
  <div class="keys" role="region" aria-label="Keys"><span class="lbl">Keys</span>${KEYS.map(([k, d]) => `<div><b>${k}</b><span>${d}</span></div>`).join('')}</div>
  <div class="intro">
    <div class="cap"><b>Tornado Intercept</b><span>Central Kansas. June 14. 8:19 pm.</span></div>
    <div class="go"><button type="button" data-a="drive">Drive</button><i></i><span>W or up arrow</span></div>
  </div>
  <div class="score drv"><span class="lbl">Score</span><span class="num big" data-r="score">0</span><span class="best lbl">Best <span class="num" data-r="best">0</span></span>
    <div class="probes" aria-label="Probes left"><span class="lbl">Probes</span><i></i><i></i><i></i></div></div>
  <div class="awards drv"></div>
  <div class="mapw drv"><div data-r="mapslot"></div>
    <div class="ro"><span class="lbl">Vortex</span><span class="num d" data-r="dist">--</span><span class="b" data-r="brg">--</span><span class="c">Crosses<span class="num" data-r="eta">--</span></span></div></div>
  <div class="gauges drv">
    <div class="spd"><span class="num" data-r="spd">0</span><span class="unit">mph</span></div>
    <div class="gr">
      <div class="row"><span class="lbl">Wind</span><span><span class="num" data-r="wind">0</span><span class="unit">mph</span></span></div><div class="gauge" data-g="wind"><b></b><i></i></div>
      <div class="row" style="margin-top:0.5em"><span class="lbl">Pressure</span><span><span class="num" data-r="pres">0</span><span class="unit">mb</span></span></div><div class="gauge" data-g="pres"><b></b><i></i></div>
    </div></div>
  <div class="warn drv" data-r="warn" aria-live="assertive"></div>
  <div class="hint drv"><svg viewBox="0 0 20 20" aria-hidden="true"><circle class="t" cx="10" cy="10" r="8" pathLength="100"/><circle class="f" cx="10" cy="10" r="8" pathLength="100"/></svg><span data-r="ha"></span><span class="num amber" data-r="hn"></span><span class="k" data-r="hk"></span></div>
  <div class="msg drv" data-r="msg" role="status" aria-live="polite"></div>
  <div class="off drv"><svg viewBox="-10 -10 20 20" aria-hidden="true"><path d="M-6 -7 L7 0 L-6 7 L-2.5 0 Z" fill="#ffb23d" stroke="rgba(0,0,0,0.7)" stroke-width="1"/></svg><span class="lab" data-r="offl"></span></div>
  <div class="slow" aria-hidden="true">0.2x</div>
  <div class="sum" role="dialog" aria-label="Results">
    <h2 data-r="sh">Truck lost</h2><span class="num tot" data-r="st">0</span>
    <div class="bst">Best<span class="num" data-r="sb">0</span><b data-r="sn" hidden>New best</b></div>
    <dl>
      <div class="r"><dt>Proximity</dt><dd class="m" data-r="m0"></dd><dd class="p" data-r="p0"></dd></div>
      <div class="r"><dt>Peak wind</dt><dd class="m" data-r="m1"></dd><dd class="p" data-r="p1"></dd></div>
      <div class="r"><dt>Pressure drop</dt><dd class="m" data-r="m2"></dd><dd class="p" data-r="p2"></dd></div>
      <div class="r"><dt>Probe data</dt><dd class="m" data-r="m3"></dd><dd class="p" data-r="p3"></dd></div>
      <div class="r" data-r="bonus"><dt>Near misses</dt><dd class="m"></dd><dd class="p" data-r="p4"></dd></div>
    </dl>
    <div class="act"><button type="button" data-a="again">Run again</button><span>R or Enter</span></div>
  </div>`;
  ctx.hudRoot.appendChild(root);
  const q = (s) => root.querySelector(s), R = {}; for (const e of root.querySelectorAll('[data-r]')) R[e.dataset.r] = e;
  const intro = q('.intro'), keys = q('.keys'), keysBtn = q('[data-a=keys]'), gfx = q('[data-a=gfx]'), snd = q('[data-a=snd]'), hint = q('.hint'), msg = R.msg, warn = R.warn,
    off = q('.off'), offSvg = q('.off svg'), sum = q('.sum'), awards = q('.awards'), ring = q('.hint .f'), marks = [...root.querySelectorAll('.probes i')];
  const gauge = { wind: [q('[data-g=wind] b'), q('[data-g=wind] i')], pres: [q('[data-g=pres] b'), q('[data-g=pres] i')] };
  const rm = matchMedia('(prefers-reduced-motion: reduce)');
  let fontPx = 13, muted = false, hidden = false, introState = 'shown', msgTill = 0, acc = 1, sumShown = false;

  // ---- map canvas, drawn by the radar module
  const mapCanvas = ctx.radar?.mapCanvas; if (mapCanvas) R.mapslot.appendChild(mapCanvas);
  const measure = () => { fontPx = parseFloat(getComputedStyle(root).fontSize) || 13; };
  measure(); addEventListener('resize', measure);

  // ---- controls
  const labels = () => { set(gfx, `Graphics ${ctx.quality?.name || 'HIGH'}`); set(snd, muted ? 'Sound off' : 'Sound on'); };
  const setKeys = (on) => { keys.classList.toggle('on', on); keysBtn.setAttribute('aria-expanded', String(on)); };
  const startDrive = () => ctx.game?.drive?.();
  root.addEventListener('click', (e) => {
    const b = e.target.closest?.('button[data-a]'); if (!b) return;
    const a = b.dataset.a;
    if (a === 'drive') startDrive();
    else if (a === 'keys') setKeys(!keys.classList.contains('on'));
    else if (a === 'gfx') ctx.setQuality?.(ctx.quality?.name === 'HIGH' ? 'ultra' : 'high');
    else if (a === 'snd') ctx.events.emit('toggleMute');
    else if (a === 'again') ctx.restart?.();
    b.blur(); // keep Space, Enter and the arrows for driving
  });
  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(e.target?.tagName || '')) return;
    if (e.key === '?' || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); if (!e.repeat) setKeys(!keys.classList.contains('on')); }
    else if (e.key === 'Escape') setKeys(false);
  });

  // ---- events
  const ev = ctx.events;
  const leaveIntro = () => {
    if (introState !== 'shown') return; introState = 'leaving'; intro.classList.add('leaving');
    setTimeout(() => { introState = 'gone'; intro.classList.add('gone'); }, rm.matches ? 20 : 650);
  };
  const state = () => { const s = ctx.game?.state, c = root.classList; c.toggle('is-intro', s === 'intro'); c.toggle('is-drive', s === 'drive' || s === 'lofted'); c.toggle('is-over', s === 'over' || s === 'done'); c.toggle('is-orbit', ctx.rig?.mode === 'orbit'); };
  ev.on('drive', () => { leaveIntro(); state(); });
  ev.on('restart', () => { leaveIntro(); sumShown = false; sum.classList.remove('on'); msg.classList.remove('on'); state(); acc = 1; });
  ev.on('quality', labels);
  ev.on('camera', state);
  ev.on('toggleMute', () => queueMicrotask(() => { muted = typeof ctx.audio?.muted === 'boolean' ? ctx.audio.muted : !muted; labels(); }));
  ev.on('toggleHud', () => { hidden = !hidden; root.classList.toggle('is-hidden', hidden); document.documentElement.classList.toggle('ti-nocursor', hidden); });
  ev.on('message', (m) => {
    set(msg, String(m.text || '').replace(/!/g, '.')); msg.className = `msg drv on ${m.kind === 'warn' ? 'k-warn' : ''}`; msgTill = performance.now() + Math.max(1.5, Math.min(8, (m.until - (ctx.game?.t || 0)) || 3)) * 1000;
  });
  ev.on('lofted', () => { msgTill = 0; }); // driving advice is no use in the air
  ev.on('award', (a) => {
    const el = document.createElement('div'); el.className = 'award'; el.innerHTML = `<b>+${fmt(a.points)}</b>${String(a.label).replace(/!/g, '').replace(/</g, '&lt;')}`;
    awards.prepend(el); while (awards.children.length > 4) awards.lastChild.remove();
    const a1 = el.animate([{ opacity: 0, transform: 'translateY(0.5em)' }, { opacity: 1, transform: 'translateY(0)', offset: 0.1 }, { opacity: 1, offset: 0.72 }, { opacity: 0, transform: `translateY(${rm.matches ? 0 : -0.8}em)` }], { duration: rm.matches ? 1800 : 2600, easing: 'linear' });
    a1.onfinish = () => el.remove();
  });
  ev.on('summary', (s) => { fillSummary(s?.state || ctx.game?.state); sumShown = true; sum.classList.add('on'); state(); });

  function fillSummary(st) {
    const g = ctx.game; if (!g) return;
    set(R.sh, st === 'done' ? 'Storm roped out' : 'Truck lost'); set(R.st, fmt(g.score)); set(R.sb, fmt(g.best)); R.sn.hidden = !g.newBest;
    const n = g.probes.length, data = n ? Math.round(g.probes.reduce((a, p) => a + p.data, 0) / n * 100) : 0;
    set(R.m0, g.closest < 9000 ? `${dist(g.closest)} closest` : '--'); set(R.p0, fmt(g.proximity));
    set(R.m1, `${Math.round(g.peakWind * MPH)} mph`); set(R.p1, fmt(g.windScore));
    set(R.m2, `${Math.round(Math.max(0, 1013 - g.minPressure))} mb`); set(R.p2, fmt(g.presScore));
    set(R.m3, n ? `${n} down, ${data}% core` : 'none dropped'); set(R.p3, fmt(g.probeScore));
    R.bonus.hidden = !(g.bonus > 0); set(R.p4, fmt(g.bonus));
  }

  // ---- off-screen vortex pointer (transform only, every frame)
  const v = new THREE.Vector3(); let lx = -1, ly = -1, la = 0, lax = 0, lay = 0;
  function pointer() {
    const { storm, camera, game } = ctx; let on = false;
    if (game?.state === 'drive' || game?.state === 'lofted') {
      v.set(storm.x, storm.y + 240, storm.z).applyMatrix4(camera.matrixWorldInverse);
      const e = camera.projectionMatrix.elements, behind = v.z > -0.5; let nx, ny;
      if (!behind) { nx = (v.x * e[0]) / -v.z; ny = (v.y * e[5]) / -v.z; } else { nx = v.x; ny = v.y; if (Math.abs(nx) + Math.abs(ny) < 1e-3) nx = 1; }
      if (behind || Math.abs(nx) > 1.02 || Math.abs(ny) > 1.02) {
        on = true; const W = innerWidth, H = innerHeight, m = fontPx * 3.4; let dx = nx, dy = -ny; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
        const my = dy < 0 ? fontPx * 5.2 : m, s = Math.min((W / 2 - m) / (Math.abs(dx) || 1e-4), (H / 2 - my) / (Math.abs(dy) || 1e-4)), px = Math.round(W / 2 + dx * s), py = Math.round(H / 2 + dy * s), a = Math.round(Math.atan2(dy, dx) * 573) / 10;
        if (px !== lx || py !== ly) { lx = px; ly = py; off.style.transform = `translate(${px}px,${py}px)`; }
        if (a !== la) { la = a; offSvg.style.transform = `rotate(${a}deg)`; }
        const ox = Math.round(-dx * fontPx * 2.6), oy = Math.round(-dy * fontPx * 1.7);
        if (ox !== lax || oy !== lay) { lax = ox; lay = oy; R.offl.style.marginLeft = `${ox}px`; R.offl.style.marginTop = `${oy}px`; }
      }
    }
    flag(off, 'on', on);
  }

  const pos = (el, x, w) => { const t = `translateX(${(clamp(x) * w).toFixed(2)}em)`; if (el._x !== t) { el._x = t; el.style.transform = t; } };
  function tick() {
    const { game, storm, truck, rig } = ctx; if (!game) return; state(); labels();
    if (game.state === 'intro') return;
    set(R.score, fmt(game.score)); set(R.best, fmt(Math.max(game.best, game.newBest ? game.score : 0)));
    for (let i = 0; i < 3; i++) flag(marks[i], 'used', i >= game.probesLeft);
    // vortex readout and the time until it crosses this road
    const dx = storm.x - truck.pos.x, dz = storm.z - truck.pos.z, d = Math.hypot(dx, dz), brg = ((Math.atan2(dx, -dz) * 180 / Math.PI) + 360) % 360;
    set(R.dist, dist(d)); set(R.brg, `${CARD[Math.round(brg / 22.5) % 16]} ${String(Math.round(brg) % 360).padStart(3, '0')}\u00B0`);
    const ap = game.approach(truck.pos.x, truck.pos.z); set(R.eta, ap.eta < 0 ? 'passed' : clock(ap.eta));
    const spd = Math.abs(truck.speed) * MPH, wind = truck.windSpeed * MPH;
    set(R.spd, String(Math.round(spd))); set(R.wind, String(Math.round(wind))); set(R.pres, String(Math.round(truck.pressure)));
    const W = 12.5; pos(gauge.wind[0], wind / 260, W); pos(gauge.wind[1], game.peakWind * MPH / 260, W);
    pos(gauge.pres[0], (1005 - truck.pressure) / 165, W); pos(gauge.pres[1], (1005 - game.minPressure) / 165, W);
    // traction warnings, red only when the truck is about to leave the ground
    const lt = game.state === 'drive' ? truck.light : 0, w = lt >= 0.7 ? 2 : lt >= 0.35 ? 1 : 0;
    set(warn, w === 2 ? 'Get out' : w === 1 ? 'Losing traction' : warn._v || ''); if (warn._w !== w) { warn._w = w; warn.className = `warn drv ${w ? `on w${w}` : ''}`; }
    // intercept hint: a drop here would be in the vortex path
    const inPath = game.state === 'drive' && game.probesLeft > 0 && ap.miss < storm.R && ap.eta >= 4 && ap.eta <= 60, dep = game.state === 'drive' && game.deployT > 0.02;
    flag(hint, 'on', inPath || dep);
    if (dep) { set(R.ha, 'Dropping probe'); set(R.hn, ''); set(R.hk, ''); } else { set(R.ha, 'In the path'); set(R.hn, clock(ap.eta)); set(R.hk, 'Hold E to drop'); }
    if (msg.classList.contains('on') && performance.now() > msgTill) msg.classList.remove('on');
    set(R.offl, dist(d)); flag(root.querySelector('.slow'), 'x', rig?.mode === 'orbit'); flag(root, 'is-cab', rig?.mode === 'cockpit');
    if (sumShown) fillSummary(game.state);
  }

  return {
    update(dt, rdt) {
      pointer();
      const dep = ctx.game?.deployT || 0; const o = clamp(1 - dep / 0.9) * 100; if (ring._o !== o) { ring._o = o; ring.style.strokeDashoffset = o.toFixed(1); }
      acc += rdt; if (acc < 0.1) return; acc = 0; tick();
    },
    reset() { acc = 1; },
  };
}

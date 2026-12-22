// First-person cab interior: dash, binnacle, wheel, chase instruments, laptop and clutter. The glass and wipers live
// in windshield.js. Everything is body-space geometry parented to the truck group and shown only in cockpit view.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { patchStandard, withCommon, GLSL_COMMON } from '../shaders/common.js';
import { clamp, damp, lerp, noise1, smoothstep, makeRng } from '../core/math.js';
import { makeAtlas, makeFallbackScreen, makeDashReflection, bakeGrains, uvRect, RECT, DIALS } from './cockpitTextures.js';
import { createWindshield, glassPoint } from './windshield.js';

const V3 = THREE.Vector3, M4 = THREE.Matrix4;
const EYE = new V3(-0.42, 1.62, 0.02);
const DEG = Math.PI / 180;

// ------------------------------------------------------------------ shared cab lighting (GLSL)
// The cab is a dark box lit through its openings. Sun and lightning only arrive along rays that leave through
// a window; ambient light is the sky seen through each opening treated as a soft area light.
export const CAB_GLSL = /* glsl */`
uniform mat4 uCabInv; uniform mat3 uCabRot; uniform vec3 uSunB, uCamB, uLapPos, uLapN, uLapCol; uniform vec4 uCabFx;
float cabWin(vec2 p, vec2 lo, vec2 hi){ vec2 a=smoothstep(lo-.012,lo+.012,p)*(1.-smoothstep(hi-.012,hi+.012,p)); return a.x*a.y; }
float cabVis(vec3 p, vec3 L){
  float v=0.;
  const vec3 WN=vec3(0.,.7607,-.6490), W0=vec3(0.,1.32,-1.0), WU=vec3(0.,.6490,.7607);
  float dn=dot(L,WN);
  if(dn>1e-3){ float t=dot(W0-p,WN)/dn; if(t>0.){ vec3 h=p+L*t-W0; float s=dot(h,WU)/.894; float hw=mix(.80,.67,clamp(s,0.,1.));
    v=max(v,smoothstep(0.,.03,s)*(1.-smoothstep(.96,1.,s))*(1.-smoothstep(hw-.03,hw,abs(h.x)))); } }
  if(abs(L.x)>1e-3){ float t=(sign(L.x)*.95-p.x)/L.x; if(t>0.){ vec3 h=p+L*t; float zf=-1.0+(h.y-1.32)*1.172+.13;
    v=max(v,max(cabWin(h.zy,vec2(zf,1.335),vec2(.40,1.845)),cabWin(h.zy,vec2(.58,1.335),vec2(1.08,1.845)))); } }
  if(L.z>1e-3){ float t=(1.2-p.z)/L.z; if(t>0.){ vec3 h=p+L*t; v=max(v,cabWin(h.xy,vec2(-.72,1.37),vec2(.72,1.84))); } }
  return v;
}
float cabBox(vec3 p, vec3 c, vec3 h, float e){ vec3 d=abs(p-c)-h; return 1.-smoothstep(0.,e,max(d.x,max(d.y,d.z))); }
// Light that has bounced round a charcoal cab arrives well short of the horizon's saturation, and the eye is adapted to
// the storm outside, so the windows are knee-compressed before they are allowed to light the trim.
vec3 cabSky(vec3 db){ vec3 c=hazeColor(uCabRot*db); float l=dot(c,vec3(.2126,.7152,.0722));
  c=mix(vec3(l),c,.38)*vec3(.95,1.,1.04)*(1.6/(1.6+l)); return c+vec3(.55,.62,.80)*uFlashAmb*.25; }
float cabOcc(vec3 p){
  // the footwells and everything under the dash see almost no window
  float occ=.10+.90*smoothstep(.62,1.30,p.y+.25*clamp(p.z+.62,0.,.5));
  // pockets the windows cannot see into: the cluster recess under its brow, the shelf below the laptop tray, behind the pod
  occ*=1.-.62*cabBox(p,vec3(-.42,1.235,-.77),vec3(.19,.075,.09),.035);
  occ*=1.-.6*cabBox(p,vec3(.15,1.225,-.63),vec3(.19,.05,.14),.05);
  occ*=1.-.45*cabBox(p,vec3(-.118,1.30,-.80),vec3(.13,.02,.06),.03);
  // things standing on the pad darken it where they touch
  vec2 c=p.xz-vec2(-.70,-.815); occ*=1.-.55*exp(-max(dot(c,c)-.0010,0.)*900.)*step(p.y,1.312);
  return occ;
}
vec3 cabAmb(vec3 p, vec3 n){
  vec3 a=vec3(0.), c=vec3(0.,1.60,-.74)-p; float d=length(c); c/=d;
  a+=cabSky(vec3(0.,.10,-1.))*clamp(dot(n,c)*.64+.36,0.,1.)*(1.25/(1.+d*d*1.15));
  c=vec3(-.97,1.58,-.05)-p; d=length(c); c/=d;
  a+=cabSky(vec3(-1.,.10,0.))*clamp(dot(n,c)*.64+.36,0.,1.)*(.6/(1.+d*d*1.7));
  c=vec3(.97,1.58,-.05)-p; d=length(c); c/=d;
  a+=cabSky(vec3(1.,.10,0.))*clamp(dot(n,c)*.64+.36,0.,1.)*(.6/(1.+d*d*1.7));
  return a*cabOcc(p)*uCabFx.w;
}
// The windows mirrored in the trim: a soft-edged picture of each opening, wider and fainter the rougher the surface.
float softBox(vec2 p, vec2 lo, vec2 hi, vec2 e){ vec2 a=smoothstep(lo-e,lo+e,p)*(1.-smoothstep(hi-e,hi+e,p)); return a.x*a.y; }
vec3 cabSpec(vec3 p, vec3 r, float rough){
  float k=.015+rough*rough*1.1; vec3 a=vec3(0.);
  float dn=dot(r,vec3(0.,.7607,-.6490));
  if(dn>.03){ float t=dot(vec3(0.,1.32,-1.0)-p,vec3(0.,.7607,-.6490))/dn; if(t>0.){ vec3 h=p+r*t-vec3(0.,1.32,-1.0); float s=dot(h,vec3(0.,.6490,.7607)), e=k*(.12+t);
    a+=cabSky(normalize(vec3(r.x,.12,min(r.z,-.2))))*mix(.95,.55,clamp(r.y*1.4,0.,1.))*softBox(vec2(h.x,s),vec2(-.76,.03),vec2(.76,.86),vec2(e)); } }
  float sx=r.x<0.?-1.:1.;
  if(abs(r.x)>.03){ float t=(sx*.95-p.x)/r.x; if(t>0.){ vec3 h=p+r*t; float e=k*(.12+t); a+=cabSky(vec3(sx,.1,clamp(r.z,-.8,.8)))*.8*softBox(h.zy,vec2(-.80+max(h.y-1.335,0.)*1.1,1.335),vec2(1.08,1.845),vec2(e)); } }
  if(r.z>.05){ float t=(1.2-p.z)/r.z; if(t>0.){ vec3 h=p+r*t; float e=k*(.12+t); a+=cabSky(vec3(r.x,.1,1.))*.7*softBox(h.xy,vec2(-.72,1.37),vec2(.72,1.84),vec2(e)); } }
  return a;
}
// Glow of the laptop screen on whatever is near and facing it.
vec3 cabGlow(vec3 p, vec3 n){ vec3 l=uLapPos-p; float d2=dot(l,l)+.004; l*=inversesqrt(d2);
  return uLapCol*max(dot(n,l),0.)*max(dot(-l,uLapN)*.85+.15,0.)*(.0185/d2); }
`;

const HOOKS = {
  vertPars: /* glsl */`varying vec3 vObjP, vObjN; varying mat3 vNM; varying vec2 vCabUv;`,
  vertPos: /* glsl */`vObjP=position; vObjN=normal; vNM=normalMatrix; vCabUv=uv;`,
  fragPars: CAB_GLSL + /* glsl */`
    uniform sampler2D uGrain; uniform vec4 uGrainK, uCabOpt;   // scale, bump, dust, gloss | stitch, dash panels, edge wear, -
    varying vec3 vObjP, vObjN; varying mat3 vNM; varying vec2 vCabUv;
    vec4 tiGr; vec3 tiPb; float tiDust, tiRough, tiBump, tiGap;
    float panelGap(float d, float w){ return 1.-smoothstep(w,w+max(fwidth(d),.0006),abs(d)); }`,
  fragColor: /* glsl */`{
    vec3 w=pow(abs(vObjN),vec3(4.)); w/=(w.x+w.y+w.z+1e-5);
    vec4 gx=texture2D(uGrain,vObjP.zy*uGrainK.x), gy=texture2D(uGrain,vObjP.xz*uGrainK.x), gz=texture2D(uGrain,vObjP.xy*uGrainK.x);
    tiGr=vec4((vec3(0.,gx.y,gx.x)*2.-vec3(0.,1.,1.))*w.x+(vec3(gy.x,0.,gy.y)*2.-vec3(1.,0.,1.))*w.y+(vec3(gz.x,gz.y,0.)*2.-vec3(1.,1.,0.))*w.z, gx.a*w.x+gy.a*w.y+gz.a*w.z);
    tiPb=(uCabInv*vec4(vTiWorld,1.)).xyz;
    tiRough=0.; tiBump=1.; tiGap=0.;
    if(uCabOpt.y>.5&&vCabUv.x>5.){ // the dash: uv = x + 10, profile station. Pad, binnacle hood, demister strip and lower fascia are separate mouldings
      float x=vCabUv.x-10., k=vCabUv.y, hood=1.-smoothstep(.213,.217,abs(x+.42)), low=step(8.45,k), strip=step(k,1.55)*(1.-hood);
      vec2 bg=abs(vec2(x-.52,(k-4.35)*.055))-vec2(.225,.105); float bag=length(max(bg,0.))+min(max(bg.x,bg.y),0.)-.012;
      vec2 gb=abs(vec2(x-.56,tiPb.y-1.0))-vec2(.25,.125); float glove=length(max(gb,0.))+min(max(gb.x,gb.y),0.)-.014;
      tiGap=panelGap((k-8.45)*.026,.0011)*(1.-hood);
      tiGap=max(tiGap,panelGap((k-1.55)*.09,.0010)*(1.-hood));
      tiGap=max(tiGap,panelGap(abs(x+.42)-.215,.0010)*step(1.,k)*step(k,14.));
      tiGap=max(tiGap,max(panelGap(x+.196,.0009),panelGap(x-.286,.0009))*low);
      tiGap=max(tiGap,panelGap(bag,.0006)*.8*step(1.6,k)*(1.-low));
      tiGap=max(tiGap,panelGap(glove,.0012)*low);
      vec3 tone=vec3(1.); tone=mix(tone,vec3(.62,.63,.65),strip); tone=mix(tone,vec3(1.35,1.36,1.38),low*(1.-hood)); tone=mix(tone,vec3(.82,.83,.85),hood); diffuseColor.rgb*=tone;
      tiRough=strip*.10-low*(1.-hood)*.10-hood*.05; tiBump=mix(1.,.45,max(low,strip));
      // sleeves and rags have polished the roll of the pad
      float lip=smoothstep(4.6,6.2,k)*(1.-smoothstep(7.2,8.2,k)); if(lip>.01) lip*=smoothstep(.30,.65,vnoise(vec2(x*9.,k*1.3+3.))*.65+vnoise(vec2(x*23.,k*3.1))*.35);
      tiRough-=.13*lip; diffuseColor.rgb+=.006*lip;
    }
    if(uCabOpt.x>.5){ // stitching round the inside of the rim, dulled by hands
      float sv=abs(vCabUv.y-.36), d=fract(vCabUv.x*190.);
      float thread=(1.-smoothstep(.007,.014,sv))*smoothstep(.12,.2,d)*(1.-smoothstep(.72,.80,d));
      float seam=1.-smoothstep(.0,.014,sv);
      diffuseColor.rgb=mix(diffuseColor.rgb*(1.-.6*seam),vec3(.105,.10,.09),thread*.85);
      // palms polish the leather at ten and two
      float worn=smoothstep(.35,1.,sin(vCabUv.x*6.2832*2.+.9))*smoothstep(.25,.7,fbm2(vCabUv*vec2(60.,6.)));
      tiRough=-worn*.17+thread*.25;
    }
    if(uCabOpt.z>.01){ // moulded and painted edges wear pale: find them by curvature
      float cv=length(fwidth(vObjN))/max(length(fwidth(vObjP)),1e-5), e=smoothstep(70.,190.,cv); if(e>.01) e*=smoothstep(.42,.72,vnoise(tiPb.xy*70.+tiPb.z*31.)*.6+vnoise(tiPb.yz*420.)*.4);
      diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*1.6+vec3(.035,.035,.034),e*uCabOpt.z); tiRough-=.08*e;
    }
    diffuseColor.rgb*=1.-.88*tiGap;
    // fine dust on whatever faces up and nobody wipes: a thin even film, thicker deep under the glass, with loose specks
    float up=smoothstep(.45,.92,vObjN.y), dn=0.; if(up>.01) dn=(vnoise(tiPb.xz*vec2(7.,16.))*.6+vnoise(tiPb.xz*vec2(19.,37.))*.4)*.7+vnoise(tiPb.xz*160.)*.3;
    vec2 sc=tiPb.xz*330., si=floor(sc); float sh=hash12(si), speck=step(.984,sh)*(1.-smoothstep(.05,.10+.3*fract(sh*977.),length(sc-si-.5)));
    tiDust=uGrainK.z*uCabFx.z*up*(.05+.16*smoothstep(.35,.8,dn+.35*smoothstep(-.80,-1.02,tiPb.z)))*(.6+.6*(1.-tiGr.a));
    diffuseColor.rgb=mix(diffuseColor.rgb*(.82+.36*tiGr.a),vec3(.27,.255,.235),clamp(tiDust*.42+speck*up*uGrainK.z*.24,0.,.6));
  }`,
  fragRough: /* glsl */`roughnessFactor=clamp(vColor.a+tiRough-(tiGr.a-.5)*.14*uGrainK.w+tiDust*.5+tiGap*.4,.07,1.);`,
  fragNormal: /* glsl */`normal=normalize(normal+vNM*tiGr.xyz*(uGrainK.y*tiBump*(1.-tiGap)));`,
  fragOut: /* glsl */`{
    vec3 nB=normalize(mat3(uCabInv)*inverseTransformDirection(normal,viewMatrix));
    vec3 vB=normalize(tiPb-uCamB);
    vec3 amb=cabAmb(tiPb,nB)+cabGlow(tiPb,nB);
    // the windows' sheen: strongest at a glancing view, broad on vinyl and sharp on gloss
    float nv=max(dot(-vB,nB),0.), ro=roughnessFactor, fr=.04+.96*pow(1.-nv,5.)*(1.-.72*ro);
    vec3 rB=normalize(mix(reflect(vB,nB),nB,ro*ro*.35));
    vec3 spec=(cabSpec(tiPb,rB,ro)*uCabFx.w+cabGlow(tiPb,rB)*1.5)*cabOcc(tiPb)*(1.-.85*tiGap)*mix(vec3(fr),diffuseColor.rgb,metalnessFactor);
    outgoingLight+=diffuseColor.rgb*amb*(1.-metalnessFactor)+spec;
  }`,
};

/** Standard material carrying the cab light model. All of them share one program. */
function cabMaterial(ctx, cab, grain, k, opt = [0, 0, 0, 0], params = {}) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, ...params });
  patchStandard(m, ctx.U, HOOKS, { ...cab.uniforms, uGrain: { value: grain }, uGrainK: { value: new THREE.Vector4(...k) }, uCabOpt: { value: new THREE.Vector4(...opt) } }, 'cab');
  const base = m.onBeforeCompile;
  m.onBeforeCompile = (s, r) => { base(s, r);
    // sun and lightning reach a surface only along a ray that leaves through a window
    s.fragmentShader = s.fragmentShader.replace('directLight.color *= sunVis(vTiWorld);\n#endif', 'directLight.color *= sunVis(vTiWorld);\n#endif\n directLight.color *= cabVis(tiPb, mat3(uCabInv)*inverseTransformDirection(directLight.direction, viewMatrix));');
    // Likewise every lamp: the cab's steel is in the way unless a window is not. A lamp steeply overhead is the roof
    // beacon, whose lens throws its light outward and not down through the top of the windscreen.
    s.fragmentShader = s.fragmentShader.replace(/get(Point|Spot)LightInfo\( (point|spot)Light, geometryPosition, directLight \);/g,
      (m) => m + ' { vec3 lB=mat3(uCabInv)*inverseTransformDirection(directLight.direction, viewMatrix); directLight.color *= cabVis(tiPb, lB)*(1.-.9*smoothstep(.35,.65,lB.y)); }');
    // The scene's environment probe is taken out in the open with the sun in it (and three ignores a material's own
    // envMapIntensity for it); inside the cab it would paint every surface sunset orange, so image light is dropped
    // here and comes only from cabAmb's window model.
    s.fragmentShader = s.fragmentShader.replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse = vec3(0.); reflectedLight.indirectSpecular = vec3(0.);\n#include <aomap_fragment>'); };
  return m;
}

// ------------------------------------------------------------------ geometry helpers
const _col = new THREE.Color();
const T = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => new M4().compose(new V3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new V3(sx, sy, sz));
/** Matrix whose +z is `n`, +y as close to `up` as it can be, placed at c. */
function basis(c, n, up = new V3(0, 1, 0)) { const z = n.clone().normalize(), x = new V3().crossVectors(up, z).normalize(), y = new V3().crossVectors(z, x); return new M4().makeBasis(x, y, z).setPosition(c); }
/** Matrix taking a unit +y segment onto a..b (for boxes and cylinders built along y). */
function along(a, b, roll = 0) { const d = b.clone().sub(a), l = d.length(); const q = new THREE.Quaternion().setFromUnitVectors(new V3(0, 1, 0), d.clone().divideScalar(l)); if (roll) q.multiply(new THREE.Quaternion().setFromAxisAngle(new V3(0, 1, 0), roll)); return new M4().compose(a.clone().add(b).multiplyScalar(0.5), q, new V3(1, 1, 1)); }
/** Like `along`, with the local +z face turned toward `zHint`. */
function beam(a, b, zHint) { const y = b.clone().sub(a).normalize(), x = new V3().crossVectors(y, zHint).normalize(), z = new V3().crossVectors(x, y); return new M4().makeBasis(x, y, z).setPosition(a.clone().add(b).multiplyScalar(0.5)); }
const rbox = (w, h, d, r = 0.006, s = 3) => new RoundedBoxGeometry(w, h, d, s, Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4));
const cyl = (r0, r1, h, s = 20) => new THREE.CylinderGeometry(r0, r1, h, s);
const tube = (pts, r, seg = 0, rad = 6) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new V3(...p))), seg || pts.length * 8, r, rad);
const lathe = (prof, seg = 28) => new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), seg);
function flip(g) { for (const a of Object.values(g.attributes)) { const n = a.itemSize, d = a.array; for (let i = 0; i < a.count; i += 3) for (let k = 0; k < n; k++) { const t = d[(i + 1) * n + k]; d[(i + 1) * n + k] = d[(i + 2) * n + k]; d[(i + 2) * n + k] = t; } } }
function prep(geo, m) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  if (!g.attributes.normal) g.computeVertexNormals();
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
  if (m) { g.applyMatrix4(m); if (m.determinant() < 0) flip(g); }
  return g;
}
const fill = (g, name, size, v) => { const a = new Float32Array(g.attributes.position.count * size); for (let i = 0; i < a.length; i++) a[i] = v[i % size]; g.setAttribute(name, new THREE.BufferAttribute(a, size)); };

/** Collects parts into per-material buckets; each bucket becomes one mesh. */
class Kit {
  constructor() { this.b = {}; this.d = []; }
  /** Lit part: colour is sRGB albedo, rough goes in the vertex alpha. */
  add(bucket, geo, m, color, rough = 0.6) { const g = prep(geo, m); _col.set(color); fill(g, 'color', 4, [_col.r, _col.g, _col.b, rough]); (this.b[bucket] ||= []).push(g); return this; }
  /** Printed or glowing part for the decal shader. kind: 0 atlas, 1 flat colour, 2 mirror, 3 screen. */
  decal(geo, m, { rect, color = '#ffffff', needle = -1, lamp = -1, emis = 0, kind = 0, pivot = [0, 0, 0], axis = [0, 0, 1] } = {}) {
    const g = prep(geo, m);
    if (rect) { const [u0, v0, u1, v1] = rect, uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, lerp(u0, u1, uv.getX(i)), lerp(v0, v1, uv.getY(i))); }
    _col.set(color); fill(g, 'aCol', 3, [_col.r, _col.g, _col.b]); fill(g, 'aDyn', 4, [needle, lamp, emis, kind]);
    const p = new V3(...pivot), a = new V3(...axis); if (m) { p.applyMatrix4(m); a.transformDirection(m); }
    fill(g, 'aPivot', 3, [p.x, p.y, p.z]); fill(g, 'aAxis', 3, [a.x, a.y, a.z]); this.d.push(g); return this;
  }
  mesh(bucket, mat) { const m = new THREE.Mesh(mergeGeometries(this.b[bucket]), mat); for (const g of this.b[bucket]) g.dispose(); this.b[bucket] = null; return m; }
  decals(mat, list = this.d) { const m = new THREE.Mesh(mergeGeometries(list), mat); for (const g of list) g.dispose(); list.length = 0; return m; }
}

// Dash cross-sections as [z, y] from under the glass, over the pad and down the face to the floor.
const DASH_Y = (x) => 1.298 - 0.014 * (x / 0.95) ** 2;
function dashProfile(x) {
  const y = DASH_Y(x);
  const base = [[-1.12, y - 0.012], [-1.0, y], [-0.9, y + 0.006], [-0.8, y + 0.008], [-0.73, y + 0.006], [-0.685, y + 0.001], [-0.652, y - 0.008], [-0.628, y - 0.024], [-0.614, y - 0.05], [-0.611, y - 0.085],
    [-0.618, y - 0.14], [-0.63, y - 0.22], [-0.646, y - 0.31], [-0.672, y - 0.40], [-0.71, y - 0.47], [-0.77, y - 0.55], [-0.87, y - 0.63], [-1.0, y - 0.7]];
  // binnacle: a raised brow with the cluster recessed beneath it
  const bin = [[-1.12, y - 0.012], [-1.0, y + 0.002], [-0.92, y + 0.024], [-0.83, y + 0.062], [-0.75, y + 0.079], [-0.695, y + 0.077], [-0.668, y + 0.066], [-0.662, y + 0.052], [-0.70, y + 0.043], [-0.80, y + 0.034],
    [-0.848, y + 0.024], [-0.83, 1.235], [-0.782, 1.156], [-0.72, 1.150], [-0.645, 1.138], [-0.622, 1.09], [-0.74, 0.78], [-1.0, 0.6]];
  const w = smoothstep(0.222, 0.19, Math.abs(x + 0.42));
  // the centre stack stands proud of the face
  const c = 0.034 * smoothstep(-0.215, -0.185, x) * (1 - smoothstep(0.275, 0.305, x));
  return base.map((p, i) => [lerp(p[0], bin[i][0], w) + (i >= 7 && i <= 14 ? c * (1 - w) : 0), lerp(p[1], bin[i][1], w)]);
}
function dashGeometry() {
  const xs = []; for (let x = -0.97; x <= 0.9701; x += 0.02) xs.push(x);
  for (const e of [-0.64, -0.2, -0.2, 0.29]) for (let k = -4; k <= 4; k++) xs.push(e + k * 0.006);
  xs.sort((a, b) => a - b);
  const K = dashProfile(0).length, pos = [], idx = [];
  // subdivide each profile with a Catmull-Rom so the lip rolls over instead of faceting
  const S = 4, curve = (x) => new THREE.CatmullRomCurve3(dashProfile(x).map(([z, y]) => new V3(x, y, z)), false, 'centripetal').getPoints((K - 1) * S);
  const rows = xs.map(curve), n = rows[0].length;
  const uv = []; rows.forEach((r) => r.forEach((p, j) => { pos.push(p.x, p.y, p.z); uv.push(p.x + 10, j / S); }));
  for (let i = 0; i < rows.length - 1; i++) for (let j = 0; j < n - 1; j++) { const a = i * n + j, b = a + n; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

/** Helix wound round a sagging path: the microphone cord. */
class Coil extends THREE.Curve {
  constructor(path, turns, r) { super(); this.path = path; this.turns = turns; this.r = r; }
  getPoint(t, out = new V3()) {
    const p = this.path.getPoint(t), tg = this.path.getTangent(t), a = new V3(0.3, 1, 0.2).cross(tg).normalize(), b = new V3().crossVectors(tg, a);
    const k = this.r * smoothstep(0, 0.06, t) * smoothstep(1, 0.94, t), an = t * this.turns * Math.PI * 2;
    return out.copy(p).addScaledVector(a, Math.cos(an) * k).addScaledVector(b, Math.sin(an) * k);
  }
}

// ------------------------------------------------------------------ module
export async function create(ctx) {
  const { U, renderer, truck } = ctx;
  const grains = bakeGrains(renderer), atlas = makeAtlas(renderer), fallback = makeFallbackScreen();
  const cab = {
    glsl: CAB_GLSL,
    uniforms: {
      uCabInv: { value: new M4() }, uCabRot: { value: new THREE.Matrix3() }, uSunB: { value: new V3(0, 1, 0) }, uCamB: { value: new V3() },
      uLapPos: { value: new V3() }, uLapN: { value: new V3(0, 0, 1) }, uLapCol: { value: new V3(0.5, 0.7, 0.8) },
      uCabFx: { value: new THREE.Vector4(1, 0, 1, 0.72) },   // backlight, flicker, dust, ambient gain
    },
  };
  const root = new THREE.Group(); root.name = 'cockpit'; root.visible = false; truck.group.add(root);

  const mats = {
    vinyl: cabMaterial(ctx, cab, grains.vinyl, [11, 0.42, 1, 1], [0, 1, 0, 0]),
    plastic: cabMaterial(ctx, cab, grains.plastic, [14, 0.26, 0.8, 0.6], [0, 0, 0.5, 0]),
    fabric: cabMaterial(ctx, cab, grains.fabric, [7, 0.13, 0.1, 0.12]),
    metal: cabMaterial(ctx, cab, grains.plastic, [22, 0.12, 0.5, 0.5], [0, 0, 1, 0], { metalness: 1 }),
    leather: cabMaterial(ctx, cab, grains.vinyl, [21, 0.5, 0, 1.3], [1, 0, 0, 0]),
  };

  // decal / instrument shader: atlas prints, needles, lamps, the mirror and the screens
  const decalMat = (map) => new THREE.ShaderMaterial({
    // prints sit a fraction of a millimetre proud of their panels, closer than the depth buffer resolves at arm's length
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6,
    glslVersion: THREE.GLSL3, uniforms: withCommon(U, { ...cab.uniforms, uMap: { value: map }, uAng: { value: new Float32Array(8) }, uLamp: { value: new Float32Array(12) } }),
    vertexShader: /* glsl */`
      in vec3 aCol, aPivot, aAxis; in vec4 aDyn; uniform float uAng[8];
      out vec3 vW, vN, vCol; out vec2 vUv; out vec4 vDyn;
      vec3 rotAx(vec3 v, vec3 k, float a){ float c=cos(a), s=sin(a); return v*c+cross(k,v)*s+k*dot(k,v)*(1.-c); }
      void main(){ vec3 p=position, n=normal;
        if(aDyn.x>-.5){ float a=uAng[int(aDyn.x+.5)]; p=aPivot+rotAx(p-aPivot,aAxis,a); n=rotAx(n,aAxis,a); }
        vec4 w=modelMatrix*vec4(p,1.); vW=w.xyz; vN=mat3(modelMatrix)*n; vCol=aCol; vUv=uv; vDyn=aDyn;
        // Project through modelView (composed in doubles on the CPU): a world position kilometres from the origin has
        // lost a tenth of a millimetre in float, which is the whole gap between a print and its panel.
        gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.); }`,
    fragmentShader: /* glsl */`precision highp float;
      ${GLSL_COMMON} ${CAB_GLSL}
      in vec3 vW, vN, vCol; in vec2 vUv; in vec4 vDyn; out vec4 o;
      uniform sampler2D uMap, uSceneColor; uniform float uLamp[12];
      void main(){
        vec3 pb=(uCabInv*vec4(vW,1.)).xyz, nb=normalize(mat3(uCabInv)*vN); if(!gl_FrontFacing) nb=-nb;
        vec3 vb=normalize(pb-uCamB);
        float kind=vDyn.w, lamp=vDyn.y>-.5?uLamp[int(vDyn.y+.5)]:1.;
        vec3 sun=uSunCol*sunVis(vW)*cabVis(pb,uSunB);
        vec3 light=cabAmb(pb,nb)+cabGlow(pb,nb)+sun*max(dot(nb,uSunB),0.)*.3183;
        vec3 tex=kind<.5||kind>2.5?texture(uMap,vUv).rgb:vec3(1.);
        vec3 alb=tex*vCol, col;
        float dust=smoothstep(.35,.8,fbm2(pb.xy*31.+pb.z*17.))*.7+.3*vnoise(pb.xy*600.);
        vec3 rf=reflect(vb,nb); float nv=max(dot(-vb,nb),0.), fr=.045+.9*pow(1.-nv,5.);
        if(kind>2.5){ // LCD panel behind a cover glass: it washes out off axis, and carries dust, finger marks and a dim picture of the cab
          vec2 e=min(vUv,1.-vUv)*vec2(1.6,1.); float rim=smoothstep(0.,.012,min(e.x,e.y));
          vec2 fq=vUv*vec2(9.,6.); fq+=1.5*vnoise(vUv*4.); float smudge=smoothstep(.56,.80,fbm2(fq*.5+3.))*(.45+.55*vnoise(vec2(dot(vUv,vec2(.8,.6))*230.,dot(vUv,vec2(-.6,.8))*30.)));
          for(int i=0;i<4;i++){ vec4 h=vec4(hash22(vec2(float(i),7.)),hash22(vec2(float(i),19.))); vec2 d=(vUv-vec2(.12+.76*h.x,.10+.62*h.y))*vec2(1.6,1.); float a=h.z*2.-1.; d=mat2(cos(a),-sin(a),sin(a),cos(a))*d/vec2(.020,.028); float q=length(d); smudge=max(smudge,(1.-smoothstep(.7,1.05,q))*(.35+.65*smoothstep(.2,.8,.5+.5*sin(q*17.+2.*vnoise(d*2.)))));}
          float t=(.15-pb.z)/max(rf.z,.05); vec3 hd=pb+rf*t; float man=1.-smoothstep(.17,.30,abs(hd.x+.42)); // the driver blocks the middle of the reflection
          vec3 pane=cabSpec(pb,rf,.10)*mix(1.,.22,man)+cabAmb(pb,rf)*.10;
          col=(tex*mix(.72,1.,nv)+vec3(.010,.012,.015))*.66*uCabFx.x*lamp*rim*vec3(.95,1.,1.05);
          col+=pane*fr*(1.+1.2*smudge)+light*(.004+.012*dust+.030*smudge)+min(sun*(pow(max(dot(rf,uSunB),0.),700.)*.5+pow(max(dot(rf,uSunB),0.),24.)*.0013*(1.+2.*smudge)+.0006),vec3(.55));
        } else if(kind>1.5){ // rear-view mirror: the back window, headrests and bed seen in dark glass
          vec2 q=(vUv-.5)*vec2(4.2,1.);
          float win=(1.-smoothstep(.31,.43,abs(q.y+.03)))*(1.-smoothstep(1.58,1.78,abs(q.x)));
          vec2 hq=vec2(abs(q.x)-.92,q.y+.36); float head=1.-smoothstep(-.05,.06,length(max(abs(hq)-vec2(.20,.10),0.))-.12);
          // the road falling away behind: sky, a dark treeline, fields, and the pale track between its ditches
          float v=.02-q.y; vec3 rdB=uCabRot*normalize(vec3(-q.x*.42,.03+max(-v,0.)*.75,1.));
          float cl=fbm3o(vec2(q.x*1.3,q.y*3.4)+vec2(uTime*.004,3.)); vec3 back=hazeColor(rdB)*mix(.95,.42,smoothstep(0.,.36,-v))*(.72+.56*cl);
          if(v>0.){ float z=.16/max(v,.004), lx=q.x*z*2.6; float rd=1.-smoothstep(3.,3.9,abs(lx)), rut=exp(-pow((abs(lx)-1.1)*2.2,2.));
            vec3 gr=mix(vec3(.30,.255,.14),vec3(.12,.14,.06),smoothstep(3.6,5.5,abs(lx))*(1.-smoothstep(7.,11.,abs(lx))))*(.7+.6*vnoise(vec2(lx*.6,z*3.)));
            gr=mix(gr,vec3(.44,.38,.29)*(1.-.22*rut),rd); back=mix(gr*(sun*.10+hazeColor(vec3(0.,.3,1.))*.30),back,1.-exp(-z*.035)); }
          back*=1.-.8*(1.-smoothstep(.0,.012,abs(v+.008)-.006-.020*vnoise(vec2(q.x*19.,1.))))*smoothstep(.30,.55,vnoise(vec2(q.x*4.,5.)));
          // headache rack bars across the rear glass
          float bar=max(1.-smoothstep(.0,.045,abs(abs(q.x)-.42)),1.-smoothstep(.0,.05,abs(q.y-.20))); back*=1.-.7*bar; back=mix(vec3(dot(back,vec3(.2126,.7152,.0722))),back,.6);
          back+=vec3(.55,.62,.80)*uFlashAmb*.15;
          col=back*win*(1.-head)*.46+cabAmb(pb,nb)*.012+light*.008*dust;
        } else {
          col=alb*light;
          // backlit prints glow through their light inks; lamps and needles glow outright
          col+=(kind>.5?vCol:tex*tex*vCol)*vDyn.z*lamp*(vDyn.y>-.5?1.:uCabFx.x);
          // instrument lenses and glossy paper pick up the window
          // dials and the radio sit behind lenses; paper and keys are matt
          float ro=vUv.y>.625||(vUv.x<.5&&vUv.y>.5)?.14:.75; col+=(cabSpec(pb,normalize(mix(rf,nb,ro*ro*.4)),ro)*mix(fr,.03+.05*(1.-nv),smoothstep(.2,.6,ro))+light*.016*dust)*(1.-kind);
          // back of the dash camera: a live picture of the road, a frame late, under its printed legends
          vec2 cp=vec2(vUv.x*2048.-1024.,(1.-vUv.y)*2048.-1808.)-vec2(18.,14.); cp/=vec2(220.,116.);
          if(kind<.5&&cp.x>0.&&cp.y>0.&&cp.x<1.&&cp.y<1.&&vUv.x>.5&&vUv.x<.625&&vUv.y<.12&&vUv.y>.035){ vec3 lv=min(texture(uSceneColor,vec2(.33+.34*cp.x,.88-.42*cp.y)).rgb,vec3(2.)); col=(lv*.55+tex*.5+.004)*uCabFx.x*lamp+cabSpec(pb,rf,.10)*fr; }
        }
        o=vec4(col,1.);
      }`,
  });
  const dMat = decalMat(atlas), sMat = decalMat(fallback);
  sMat.uniforms.uAng = dMat.uniforms.uAng; sMat.uniforms.uLamp = dMat.uniforms.uLamp;
  const ang = dMat.uniforms.uAng.value, lamps = dMat.uniforms.uLamp.value;

  const kit = new Kit(), C = { dash: '#26272a', dash2: '#292a2d', trim: '#18191b', black: '#0d0e0f', liner: '#4b4b49', pillar: '#363739', steel: '#8d9094', chrome: '#d9dcdc', seat: '#2b2a29', carpet: '#1a1917', rubber: '#0a0a0a' };

  // ---- dash, door tops, cowl panel
  kit.add('vinyl', dashGeometry(), null, C.dash, 0.56);
  // speaker / defrost grilles let into the pad under the glass
  for (const sx of [-1, 1]) {
    kit.add('plastic', rbox(0.46, 0.006, 0.05, 0.002), T(sx * 0.4, DASH_Y(0.4) + 0.001, -0.955), '#070707', 0.75);
    for (let i = 0; i < 22; i++) kit.add('plastic', rbox(0.004, 0.007, 0.042, 0.0015, 1), T(sx * 0.4 - 0.21 + i * 0.02, DASH_Y(0.4) + 0.004, -0.955, 0.25), '#101010', 0.55);
  }
  kit.add('plastic', rbox(0.12, 0.006, 0.07, 0.002), T(0, DASH_Y(0) + 0.008, -0.93), '#080808', 0.7);  // centre speaker
  for (let i = 0; i < 9; i++) kit.add('plastic', rbox(0.11, 0.004, 0.003, 0.001, 1), T(0, DASH_Y(0) + 0.012, -0.96 + i * 0.0075), '#111111', 0.5);
  // light sensor dome
  kit.add('plastic', new THREE.SphereGeometry(0.011, 16, 8, 0, 7, 0, 1.4), T(0.3, DASH_Y(0.3) + 0.002, -0.97), '#170808', 0.15);

  /** An air vent: satin frame, dark throat, tilted blades with a thumb tab, vanes behind. */
  const vent = (M, w, h, n = 5) => { const at = (x, y, z, rx = 0) => M.clone().multiply(T(x, y, z, rx));
    kit.add('plastic', rbox(w, h, 0.004, 0.002, 1), at(0, 0, 0.001), '#030303', 0.8);
    for (const s of [-1, 1]) { kit.add('plastic', rbox(0.008, h + 0.008, 0.016, 0.0035), at(s * w / 2, 0, 0.004), '#1d1e20', 0.34); kit.add('plastic', rbox(w + 0.008, 0.008, 0.016, 0.0035), at(0, s * h / 2, 0.004), '#1d1e20', 0.34); }
    for (let i = 0; i < 6; i++) kit.add('plastic', rbox(0.0016, h * 0.94, 0.006, 0.0006, 1), at((i - 2.5) * w * 0.15, 0, 0.003), '#0b0b0c', 0.5);
    for (let i = 0; i < n; i++) kit.add('plastic', rbox(w * 0.93, 0.0022, 0.013, 0.001, 1), at(0, ((i + 0.5) / n - 0.5) * h * 0.94, 0.008, 0.42), '#141516', 0.36);
    kit.add('plastic', rbox(0.013, 0.011, 0.007, 0.0025, 2), at(w * 0.12, 0, 0.0155, 0.42), '#222325', 0.45); };
  /** A cross-head screw set into a panel. */
  const screw = (M, x, y, r = 0.0036) => { kit.add('metal', cyl(r, r * 1.15, 0.0016, 14), M.clone().multiply(T(x, y, 0.0006, Math.PI / 2)), '#3a3b3d', 0.5); for (const a of [0, Math.PI / 2]) kit.add('plastic', rbox(r * 1.25, r * 0.26, 0.0006, 0.0001, 1), M.clone().multiply(T(x, y, 0.0015, 0, 0, a + 0.4 + x * 90)), '#020202', 0.9); };

  // ---- instrument cluster
  const CN = new V3(0, Math.sin(24 * DEG), Math.cos(24 * DEG)), CC = new V3(-0.42, 1.236, -0.802), CW = 0.36, CH = 0.144;
  const cM = basis(CC, CN);
  kit.decal(new THREE.PlaneGeometry(CW, CH), cM, { rect: uvRect('cluster'), emis: 1.5 });
  kit.add('plastic', rbox(CW + 0.03, CH + 0.03, 0.012, 0.004), cM.clone().multiply(T(0, 0, -0.008)), C.black, 0.5);
  const dialAt = (k) => [(DIALS[k][0] - 0.5) * CW, (0.5 - DIALS[k][1]) * CH, DIALS[k][2] * CH];
  const needle = (M, x, y, len, w, idx, col = '#ff4a12', e = 2.4) => {
    const g = new THREE.BoxGeometry(w, len * 1.22, 0.0012); g.translate(0, len * 0.39, 0);
    // taper to the tip
    const p = g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) p.setX(i, p.getX(i) * 0.3);
    kit.decal(g, M.clone().multiply(T(x, y, 0.0035)), { color: col, needle: idx, kind: 1, emis: e });
    kit.decal(cyl(w * 2.6, w * 3, 0.004, 20), M.clone().multiply(T(x, y, 0.003, Math.PI / 2)), { color: '#050505', kind: 1 });
  };
  ['speedo', 'tach', 'fuel', 'temp'].forEach((k, i) => { const [x, y, R] = dialAt(k); needle(cM, x, y, R * 0.86, i < 2 ? 0.0026 : 0.0016, i);
    if (i < 2) kit.add('metal', new THREE.TorusGeometry(R * 1.09, 0.0022, 8, 56), cM.clone().multiply(T(x, y, 0.004)), C.chrome, 0.22); });
  // warning lamps in the top centre of the cluster
  for (let i = 0; i < 7; i++) kit.decal(new THREE.PlaneGeometry(0.0125, 0.0092), cM.clone().multiply(T(-0.045 + (i % 4) * 0.03 + (i > 3 ? 0.015 : 0), 0.064 - (i > 3 ? 0.0125 : 0), 0.001)),
    { rect: [(RECT.lamps[0] + i * 96 + 4) / 2048, 1 - (RECT.lamps[1] + 92) / 2048, (RECT.lamps[0] + i * 96 + 92) / 2048, 1 - (RECT.lamps[1] + 4) / 2048], lamp: i, emis: 5 });

  // ---- steering column, stalks, shifter
  const WC = new V3(-0.42, 1.15, -0.46), WT = 22 * DEG, WAX = new V3(0, Math.sin(WT), Math.cos(WT));
  kit.add('plastic', cyl(0.05, 0.058, 0.25, 24), along(WC.clone().addScaledVector(WAX, -0.045), WC.clone().addScaledVector(WAX, -0.295)), C.trim, 0.55);
  kit.add('plastic', rbox(0.13, 0.11, 0.2, 0.03, 4), basis(WC.clone().addScaledVector(WAX, -0.22).add(new V3(0, -0.012, 0)), WAX), C.trim, 0.55);
  const stalk = (sx, lift, len, knob) => { const a = WC.clone().addScaledVector(WAX, -0.11).add(new V3(sx * 0.05, 0, 0)), b = a.clone().add(new V3(sx * len, lift, 0.035));
    kit.add('plastic', cyl(0.0085, 0.011, a.distanceTo(b), 12), along(a, b), C.black, 0.42);
    kit.add('plastic', rbox(0.022, knob, 0.026, 0.008), along(b, b.clone().add(b.clone().sub(a).setLength(knob))), '#161616', 0.38); };
  stalk(-1, 0.012, 0.15, 0.05); stalk(1, 0.02, 0.13, 0.045);
  { // column shifter with its worn knob
    const a = WC.clone().addScaledVector(WAX, -0.15).add(new V3(0.05, 0.02, 0)), b = new V3(-0.2, 1.262, -0.5);
    kit.add('metal', cyl(0.006, 0.007, a.distanceTo(b), 10), along(a, b), '#55585a', 0.35);
    kit.add('plastic', rbox(0.03, 0.062, 0.034, 0.013, 4), along(b, b.clone().add(b.clone().sub(a).setLength(0.062))), '#131313', 0.3);
  }
  // ---- steering wheel (turns)
  const wheel = new THREE.Group(), wheelSpin = new THREE.Group(); wheel.position.copy(WC); wheel.rotation.x = -WT; wheel.add(wheelSpin); root.add(wheel);
  { const wk = new Kit(), R = 0.188;
    const rim = new THREE.TorusGeometry(R, 0.0168, 16, 96);
    // thumb rests fatten the rim either side of the upper spokes
    { const p = rim.attributes.position, v = new V3(); for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const a = Math.atan2(v.y, v.x), rr = Math.hypot(v.x, v.y); const fat = 1 + 0.16 * (Math.exp(-(((Math.abs(a) - 0.33) / 0.2) ** 2)) + Math.exp(-(((Math.abs(a) - 2.81) / 0.2) ** 2))); const k = (rr - R) * fat + R; p.setXYZ(i, (v.x / rr) * k, (v.y / rr) * k, v.z * fat); } rim.computeVertexNormals(); }
    wk.add('leather', rim, null, '#161514', 0.46);
    const spoke = (a, w, drop) => { const dir = new V3(Math.cos(a), Math.sin(a), 0), p0 = dir.clone().multiplyScalar(0.062).setZ(-0.034), p1 = dir.clone().multiplyScalar(R - 0.006).setZ(-0.004);
      wk.add('plastic', rbox(w, p0.distanceTo(p1), 0.02, 0.009, 3), along(p0, p1, drop), '#191919', 0.5); };
    spoke(-0.08, 0.05, 0); spoke(Math.PI + 0.08, 0.05, 0); spoke(-Math.PI / 2 - 0.42, 0.034, 0); spoke(-Math.PI / 2 + 0.42, 0.034, 0);
    wk.add('plastic', rbox(0.168, 0.118, 0.05, 0.03, 5), T(0, -0.008, -0.034), '#1a1a19', 0.58);       // air-bag boss
    wk.add('plastic', rbox(0.13, 0.085, 0.012, 0.03, 4), T(0, -0.008, -0.006), '#1f1f1e', 0.66);
    wk.add('metal', new THREE.TorusGeometry(0.019, 0.0028, 8, 28), T(0, -0.008, 0.0005, 0, 0, 0, 1.5, 1, 1), C.chrome, 0.2);  // badge
    wk.add('metal', rbox(0.03, 0.006, 0.003, 0.001, 1), T(0, -0.008, 0.001), C.chrome, 0.2);
    for (const sx of [-1, 1]) for (let i = 0; i < 3; i++) wk.add('plastic', rbox(0.016, 0.011, 0.006, 0.003, 2), T(sx * (0.098 + i * 0.019), -0.006 - i * 0.0015, 0.004 - i * 0.001), i === 1 ? '#2a2a2a' : '#101010', 0.4);
    wheelSpin.add(wk.mesh('leather', mats.leather), wk.mesh('plastic', mats.plastic), wk.mesh('metal', mats.metal));
  }

  // ---- centre stack (seen when the driver glances down)
  { const zf = -0.572, M = T(0.045, 1.02, zf, -0.1);
    kit.add('plastic', rbox(0.40, 0.36, 0.02, 0.012), M, '#141414', 0.5);
    kit.decal(new THREE.PlaneGeometry(0.34, 0.34), M.clone().multiply(T(0, -0.02, 0.0105)), { rect: uvRect('hvac', 2), emis: 0.5 });
    for (let i = 0; i < 3; i++) { const K = M.clone().multiply(T(-0.109 + i * 0.109, 0.048, 0.012, Math.PI / 2)); kit.add('plastic', cyl(0.024, 0.027, 0.022, 28), K, '#1b1b1b', 0.42); kit.add('metal', new THREE.TorusGeometry(0.0245, 0.002, 6, 32), M.clone().multiply(T(-0.109 + i * 0.109, 0.048, 0.022)), C.chrome, 0.25); }
    // head unit: a dark glossy screen above the climate panel, vents either side
    kit.add('plastic', rbox(0.22, 0.125, 0.012, 0.006), T(0.045, 1.225, -0.566, -0.16), '#050506', 0.12);
    for (const sx of [-1, 1]) { vent(T(0.045 + sx * 0.158, 1.222, -0.562, -0.16), 0.07, 0.11); screw(M, sx * 0.188, 0.166); screw(M, sx * 0.188, -0.166); }
    vent(T(-0.79, 1.185, -0.612, -0.1), 0.115, 0.082); vent(T(0.85, 1.185, -0.612, -0.1), 0.115, 0.082);
    // headlamp switch and dimmer below the driver's vent
    { const K = T(-0.79, 1.075, -0.632, -0.06); kit.add('plastic', rbox(0.115, 0.075, 0.008, 0.004), K, '#141517', 0.42); kit.add('plastic', cyl(0.015, 0.017, 0.02, 24), K.clone().multiply(T(-0.022, 0, 0.012, Math.PI / 2)), '#1c1d1f', 0.4); kit.add('plastic', rbox(0.004, 0.024, 0.006, 0.0015, 1), K.clone().multiply(T(-0.022, 0, 0.024)), '#c9cac6', 0.5); kit.add('plastic', rbox(0.008, 0.032, 0.008, 0.0025, 2), K.clone().multiply(T(0.028, 0, 0.004)), '#0a0a0b', 0.6); screw(K, 0.05, 0.03, 0.0028); screw(K, -0.05, -0.03, 0.0028); }
    kit.decal(new THREE.PlaneGeometry(0.22, 0.03), T(0.52, 1.215, -0.6075, -0.1), { rect: [1296 / 2048, 1 - 452 / 2048, 1800 / 2048, 1 - 412 / 2048], color: '#9a9a9a' });
    kit.decal(new THREE.PlaneGeometry(0.2, 0.02), T(0.52, 1.14, -0.6165, -0.08), { rect: [1296 / 2048, 1 - 500 / 2048, 1900 / 2048, 1 - 456 / 2048], color: '#777777' });
  }

  // ---- chase pod: anemometer, barometer, radio head
  const PC = new V3(-0.118, 1.386, -0.806), PN = EYE.clone().sub(PC).normalize(), pM = basis(PC, PN);
  { const PW = 0.238, PH = 0.172;
    kit.add('metal', rbox(PW, PH, 0.06, 0.008), pM.clone().multiply(T(0, 0, -0.032)), '#1c1d1e', 0.62);   // powder-coated steel box
    kit.add('metal', rbox(PW + 0.012, 0.004, 0.09, 0.0015, 1), pM.clone().multiply(T(0, -PH / 2 - 0.001, -0.03)), '#3a3c3e', 0.5);
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) kit.add('metal', cyl(0.0042, 0.0042, 0.004, 6), pM.clone().multiply(T(sx * (PW / 2 - 0.009), sy * (PH / 2 - 0.009), 0, Math.PI / 2)), '#2c2d2f', 0.55);
    [['anemo', -0.06, 4], ['baro', 0.06, 5]].forEach(([name, x, idx]) => {
      const G = pM.clone().multiply(T(x, 0.029, 0));
      kit.decal(new THREE.CircleGeometry(0.0465, 48), G.clone().multiply(T(0, 0, 0.0015)), { rect: uvRect(name, 6), emis: 0.16 });
      kit.add('metal', lathe([[0.0465, 0.0], [0.0475, 0.006], [0.051, 0.0085], [0.0545, 0.007], [0.0555, 0.0]], 48), G.clone().multiply(T(0, 0, 0, Math.PI / 2)), C.chrome, 0.2);
      // long black pointer with a counterweight
      const g = new THREE.BoxGeometry(0.0021, 0.054, 0.001); g.translate(0, 0.015, 0); const p = g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) p.setX(i, p.getX(i) * 0.25);
      kit.decal(g, G.clone().multiply(T(0, 0, 0.005)), { color: name === 'anemo' ? '#d0180c' : '#0b0b0b', needle: idx, kind: 1, emis: name === 'anemo' ? 0.25 : 0 });
      kit.decal(cyl(0.0052, 0.006, 0.004, 20), G.clone().multiply(T(0, 0, 0.0045, Math.PI / 2)), { color: '#bfc2c2', kind: 1 });
    });
    for (let i = 0; i < 3; i++) kit.decal(new THREE.SphereGeometry(0.0042, 12, 8), pM.clone().multiply(T(0, 0.064 - i * 0.022, 0.002)), { color: ['#ff2a16', '#ffb01e', '#35ff5c'][i], kind: 1, lamp: 7 + i, emis: 9 });
    // radio head under the gauges
    const RM = pM.clone().multiply(T(0, -0.052, 0.001)), rw = 0.226, rh = 0.0565;
    kit.decal(new THREE.PlaneGeometry(rw, rh), RM, { rect: uvRect('radio') });
    kit.decal(new THREE.PlaneGeometry(rw * 0.49, rh * 0.6), RM.clone().multiply(T(rw * -0.05, rh * 0.07, 0.0008)), { rect: uvRect('lcd', 3), lamp: 10, emis: 2.6 });
    for (const fx of [0.055, 0.145]) kit.add('plastic', lathe([[0, 0.012], [0.0075, 0.012], [0.0085, 0.0105], [0.0092, 0], [0.011, 0]], 20), RM.clone().multiply(T((fx - 0.5) * rw, rh * 0.1, 0, Math.PI / 2)), '#1a1a1a', 0.35);
    kit.decal(new THREE.PlaneGeometry(0.105, 0.036), pM.clone().multiply(T(0.055, 0.0, 0.001).multiply(T(0, 0, 0, 0, 0, 0.03))).multiply(T(0, -0.11, 0)), { rect: [(1280 + 330) / 2048, 1 - 376 / 2048, (1280 + 750) / 2048, 1 - 266 / 2048] });
  }

  // ---- microphone on its clip with the coiled cord drooping over the lip
  const mic = new THREE.Group(); mic.position.set(0.012, 1.352, -0.776); root.add(mic);
  { const mk = new Kit();
    mk.add('plastic', rbox(0.05, 0.072, 0.03, 0.011, 4), T(0, 0, 0, -0.25, -0.35), '#121212', 0.45);
    mk.add('plastic', rbox(0.036, 0.03, 0.006, 0.003, 2), T(-0.004, 0.012, 0.016, -0.25, -0.35), '#070707', 0.75);
    mk.add('plastic', rbox(0.012, 0.03, 0.008, 0.003, 2), T(-0.031, -0.004, 0.004, -0.25, -0.35), '#2a2a2a', 0.35);
    const path = new THREE.CatmullRomCurve3([[0, -0.034, 0.008], [0.004, -0.041, 0.035], [-0.012, -0.043, 0.066], [-0.052, -0.042, 0.078], [-0.098, -0.042, 0.066], [-0.126, -0.036, 0.022]].map((p) => new V3(...p)));
    mk.add('plastic', new THREE.TubeGeometry(new Coil(path, 26, 0.0048), 26 * 10, 0.0016, 5), null, C.rubber, 0.4);
    mic.add(mk.mesh('plastic', mats.plastic));
  }

  // ---- laptop on a steel RAM mount
  const lap = new THREE.Group(); lap.position.set(0.118, 1.276, -0.632); lap.rotation.y = -25 * DEG; root.add(lap);
  const LW = 0.296, LD = 0.21, LH = 0.2, LEAN = 10 * DEG, lidM = T(0, 0.019, -LD / 2 + 0.006, -LEAN).multiply(T(0, LH / 2, 0));
  let screenMesh;
  { const lk = new Kit(), body = '#2b2d2c';
    lk.add('plastic', rbox(LW, 0.022, LD, 0.007, 3), T(0, 0.011, 0), body, 0.55);
    lk.add('plastic', rbox(LW, LH, 0.014, 0.007, 3), lidM, body, 0.55);
    // rubber corner bumpers and the carry handle of a rugged machine
    for (const sx of [-1, 1]) { for (const sy of [-1, 1]) lk.add('plastic', rbox(0.03, 0.03, 0.02, 0.008), lidM.clone().multiply(T(sx * (LW / 2 - 0.011), sy * (LH / 2 - 0.011), 0)), '#0d0d0d', 0.7);
      for (const sz of [-1, 1]) lk.add('plastic', rbox(0.03, 0.027, 0.03, 0.008), T(sx * (LW / 2 - 0.011), 0.011, sz * (LD / 2 - 0.011)), '#0d0d0d', 0.7); }
    lk.add('plastic', rbox(0.14, 0.016, 0.022, 0.007), T(0, 0.011, LD / 2 + 0.012), '#0d0d0d', 0.65);
    for (const sx of [-1, 1]) lk.add('plastic', cyl(0.009, 0.009, 0.03, 12), T(sx * 0.11, 0.02, -LD / 2 + 0.006, 0, 0, Math.PI / 2), '#0a0a0a', 0.5);
    lk.add('plastic', rbox(LW - 0.022, LH - 0.03, 0.004, 0.002, 1), lidM.clone().multiply(T(0, 0.002, 0.0062)), '#050505', 0.25);       // bezel
    lk.decal(new THREE.PlaneGeometry(LW - 0.024, LD - 0.018), T(0, 0.0224, -0.002, -Math.PI / 2), { rect: uvRect('keys', 2) });
    lk.decal(new THREE.PlaneGeometry(0.075, 0.0265), lidM.clone().multiply(T(-0.085, -LH / 2 + 0.0135, 0.0075)), { rect: [1296 / 2048, 1 - 372 / 2048, 1580 / 2048, 1 - 270 / 2048] });
    // tray, clamps and the double-socket arm
    lk.add('metal', rbox(LW + 0.03, 0.004, LD + 0.02, 0.0015, 1), T(0, -0.002, 0), '#17181a', 0.55);
    for (const sx of [-1, 1]) { lk.add('metal', rbox(0.004, 0.03, 0.05, 0.0015, 1), T(sx * (LW / 2 + 0.013), 0.012, 0.02), '#17181a', 0.5); lk.add('plastic', rbox(0.012, 0.014, 0.05, 0.004), T(sx * (LW / 2 + 0.008), 0.027, 0.02), '#0b0b0b', 0.7); }
    lk.add('metal', new THREE.SphereGeometry(0.019, 20, 14), T(0.02, -0.03, 0.02), '#0f0f10', 0.6);
    lk.add('metal', cyl(0.008, 0.012, 0.02, 12), T(0.02, -0.012, 0.02), '#1b1c1d', 0.5);
    // leads: USB from the pod's receiver, power from the dash socket, held to the tray with a tie
    lk.add('plastic', rbox(0.026, 0.009, 0.014, 0.003), T(-LW / 2 - 0.013, 0.012, -0.045), '#0b0b0b', 0.5); lk.add('plastic', rbox(0.022, 0.010, 0.012, 0.003), T(-LW / 2 - 0.011, 0.012, -0.012), '#0b0b0b', 0.5);
    lk.add('plastic', tube([[-LW / 2 - 0.024, 0.012, -0.045], [-LW / 2 - 0.055, 0.010, -0.052], [-LW / 2 - 0.085, 0.018, -0.09], [-LW / 2 - 0.082, 0.026, -0.15]], 0.0022, 40, 6), null, C.rubber, 0.45);
    lk.add('plastic', tube([[-LW / 2 - 0.02, 0.012, -0.012], [-LW / 2 - 0.042, 0.007, -0.002], [-LW / 2 - 0.05, -0.012, 0.03], [-LW / 2 - 0.034, -0.05, 0.055], [-LW / 2 - 0.02, -0.12, 0.05], [-LW / 2 + 0.02, -0.21, 0.02]], 0.0030, 50, 7), null, '#0d0d0d', 0.42);
    lap.add(lk.mesh('plastic', mats.plastic), lk.mesh('metal', mats.metal), lk.decals(dMat));
    const sg = new Kit(); sg.decal(new THREE.PlaneGeometry(0.2624, 0.164), lidM.clone().multiply(T(0, 0.004, 0.0086)), { kind: 3, lamp: 11 });
    screenMesh = sg.decals(sMat); lap.add(screenMesh);
  }
  { // arm from the tray ball down to a floor pedestal on the passenger side
    const top = new V3(0.02, -0.03, 0.02).applyMatrix4(new M4().makeRotationY(lap.rotation.y)).add(lap.position), mid = new V3(0.30, 1.07, -0.52), foot = new V3(0.33, 0.6, -0.46);
    kit.add('metal', rbox(0.034, top.distanceTo(mid) + 0.03, 0.026, 0.008), along(top, mid, 0.5), '#141516', 0.5);
    kit.add('metal', cyl(0.006, 0.006, 0.07, 8), along(top.clone().lerp(mid, 0.5).add(new V3(0.045, 0, 0.02)), top.clone().lerp(mid, 0.5).add(new V3(-0.02, 0, -0.01))), '#4b4d50', 0.4);
    kit.add('plastic', rbox(0.03, 0.022, 0.05, 0.008), T(...top.clone().lerp(mid, 0.5).add(new V3(0.055, 0, 0.024)).toArray(), 0, 0.5), '#0b0b0b', 0.6);
    kit.add('metal', new THREE.SphereGeometry(0.019, 20, 14), T(...mid.toArray()), '#0f0f10', 0.6);
    kit.add('metal', cyl(0.014, 0.016, mid.distanceTo(foot), 14), along(mid, foot), '#232527', 0.45);
  }

  // ---- pillars, header, visors, mirror, dash camera
  for (const sx of [-1, 1]) {
    const a = new V3(sx * 0.862, 1.24, -1.085), b = new V3(sx * 0.752, 1.935, -0.27);
    kit.add('fabric', rbox(0.105, a.distanceTo(b), 0.1, 0.032, 4), beam(a, b, new V3(-sx * 0.75, 0, 0.66)), C.pillar, 0.8);
    // grab handle
    kit.add('plastic', tube([[sx * 0.79, 1.50, -0.735], [sx * 0.765, 1.515, -0.685], [sx * 0.745, 1.60, -0.585], [sx * 0.74, 1.69, -0.48], [sx * 0.755, 1.715, -0.485], [sx * 0.78, 1.72, -0.5]], 0.0125, 40, 10), null, '#262523', 0.5);
    for (const p of [[0.788, 1.505, -0.732], [0.776, 1.722, -0.497]]) kit.add('plastic', cyl(0.015, 0.018, 0.02, 18), T(sx * p[0], p[1], p[2], 0.9, -sx * 0.7, 0), '#1c1d1e', 0.45);
    // door: top roll, panel, arm rest, window frame, B pillar and the rear door
    kit.add('vinyl', rbox(0.085, 0.075, 1.95, 0.03, 4), T(sx * 0.945, 1.285, 0.22), C.dash2, 0.6);
    kit.add('vinyl', rbox(0.03, 0.75, 1.95, 0.01), T(sx * 0.975, 0.91, 0.22), C.dash2, 0.65);
    kit.add('plastic', rbox(0.1, 0.07, 0.62, 0.03, 4), T(sx * 0.925, 1.06, -0.12), '#191919', 0.55);
    kit.add('plastic', rbox(0.06, 0.02, 0.2, 0.008), T(sx * 0.92, 1.1, -0.3), '#0b0b0b', 0.35);    // window switches
    kit.add('metal', rbox(0.012, 0.03, 0.11, 0.006), T(sx * 0.94, 1.19, -0.42), '#5d5f61', 0.4);  // door release
    kit.add('fabric', rbox(0.07, 0.07, 1.6, 0.025), T(sx * 0.9, 1.895, 0.45), C.pillar, 0.8);     // cant rail
    kit.add('fabric', rbox(0.065, 0.62, 0.17, 0.025), T(sx * 0.945, 1.58, 0.49), C.pillar, 0.8);   // B pillar
    kit.add('fabric', rbox(0.065, 0.62, 0.14, 0.025), T(sx * 0.945, 1.58, 1.15), C.pillar, 0.8);   // C pillar
    kit.add('fabric', rbox(0.5, 0.66, 0.06, 0.02), T(sx * 0.97 - sx * 0.25, 1.57, 1.23), C.pillar, 0.8);   // rear wall beside the back glass
    // seat and headrest
    kit.add('fabric', rbox(0.5, 0.15, 0.52, 0.05, 4), T(sx * 0.42, 0.93, 0.14, 0.06), C.seat, 0.9);
    kit.add('fabric', rbox(0.5, 0.68, 0.13, 0.05, 4), T(sx * 0.42, 1.24, 0.43, -0.2), C.seat, 0.9);
    kit.add('fabric', rbox(0.25, 0.19, 0.1, 0.04, 4), T(sx * 0.42, 1.66, 0.5, -0.1), C.seat, 0.9);
    for (const r of [-0.07, 0.07]) kit.add('metal', cyl(0.006, 0.006, 0.12, 8), T(sx * 0.42 + r, 1.56, 0.5, -0.15), C.chrome, 0.25);
  }
  kit.add('fabric', rbox(1.62, 0.07, 0.2, 0.03, 4), T(0, 1.928, -0.24, 0.35), C.liner, 0.85);                 // header
  { // garnish that closes the gap from the top edge of the glass to the headliner
    const N = 24, pos = [], uv = [], idx = [], q = new V3();
    for (let j = 0; j < 4; j++) for (let i = 0; i <= N; i++) { const u = (i / N) * 2 - 1;
      if (j < 2) glassPoint(u * 0.672, j ? 0.893 : 0.876, q).add(new V3(0, -0.010, 0.018)); else q.set(u * 0.705, j === 2 ? 1.915 : 1.905, j === 2 ? -0.30 : -0.24);
      pos.push(q.x, q.y, q.z); uv.push(i / N, j / 3); }
    for (let j = 0; j < 3; j++) for (let i = 0; i < N; i++) { const a = j * (N + 1) + i, b = a + N + 1; idx.push(a, a + 1, b, b, a + 1, b + 1); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    kit.add('plastic', g, null, '#1a1b1d', 0.6); }
  kit.add('fabric', rbox(1.9, 0.04, 1.55, 0.015), T(0, 1.965, 0.48), C.liner, 0.85);                            // headliner
  kit.add('fabric', rbox(1.5, 0.3, 0.06, 0.02), T(0, 1.2, 1.24), C.seat, 0.9); kit.add('fabric', rbox(1.5, 0.14, 0.06, 0.02), T(0, 1.91, 1.24), C.liner, 0.85);
  kit.add('fabric', rbox(1.5, 0.62, 0.14, 0.05, 4), T(0, 1.2, 1.1, -0.12), C.seat, 0.9); kit.add('fabric', rbox(1.5, 0.15, 0.5, 0.05, 4), T(0, 0.92, 0.9), C.seat, 0.9);
  kit.add('fabric', new THREE.PlaneGeometry(2, 2.4), T(0, 0.56, 0.1, -Math.PI / 2), C.carpet, 0.95);          // floor
  kit.add('plastic', rbox(0.3, 0.36, 1.0, 0.04, 4), T(0, 0.83, 0.28), '#171717', 0.55);                        // console
  kit.add('vinyl', rbox(0.28, 0.06, 0.42, 0.03, 4), T(0, 1.03, 0.42), C.dash2, 0.6);
  for (const sx of [-1, 1]) {
    kit.add('fabric', rbox(0.4, 0.02, 0.16, 0.009), T(sx * 0.42, 1.912, -0.165, 0.12), '#45433f', 0.85);       // visors
    kit.add('plastic', cyl(0.006, 0.006, 0.44, 8), T(sx * 0.42, 1.92, -0.24, 0, 0, Math.PI / 2), '#5b5852', 0.6);
  }
  kit.decal(new THREE.PlaneGeometry(0.11, 0.11), T(0.44, 1.9, -0.165, Math.PI / 2 + 0.12), { rect: uvRect('visor') });
  kit.add('plastic', rbox(0.22, 0.03, 0.2, 0.012), T(0, 1.935, -0.02), '#4c4a45', 0.6);                        // overhead console
  // mirror
  const MC = new V3(0.0, 1.795, -0.395), mM = basis(MC, new V3(-0.36, -0.1, 0.93));
  kit.add('plastic', rbox(0.25, 0.07, 0.028, 0.013, 4), mM.clone().multiply(T(0, 0, -0.014)), '#0e0e0e', 0.45);
  kit.decal(new THREE.PlaneGeometry(0.236, 0.056), mM.clone().multiply(T(0, 0, 0.0006)), { kind: 2 });
  { const q = glassPoint(0, 0.856, new V3()).add(new V3(0, -0.0038, 0.0032)); kit.add('plastic', rbox(0.035, 0.007, 0.045, 0.003), T(q.x, q.y, q.z, -0.706), '#0a0a0a', 0.6);
    kit.add('plastic', cyl(0.007, 0.009, 0.075, 12), along(new V3(0.008, 1.80, -0.419), q.clone()), '#0c0c0c', 0.5); }
  // dash camera hanging from the glass left of the mirror
  { const D = T(-0.165, 1.795, -0.448, 0.0, 0.12);
    kit.add('plastic', rbox(0.075, 0.046, 0.034, 0.008), D, '#0d0d0d', 0.42);
    kit.add('plastic', cyl(0.014, 0.016, 0.02, 20), D.clone().multiply(T(0.012, 0, -0.024, Math.PI / 2)), '#070707', 0.25);
    kit.decal(new THREE.PlaneGeometry(0.066, 0.04), D.clone().multiply(T(0, 0, 0.0175)), { rect: uvRect('cam', 2), emis: 0.9, lamp: 10 });
    const q = glassPoint(-0.165, 0.826, new V3()).add(new V3(0, -0.0042, 0.0036));
    kit.add('plastic', cyl(0.0055, 0.0065, 0.05, 12), along(new V3(-0.165, 1.812, -0.446), q.clone()), '#0a0a0a', 0.5);
    kit.add('plastic', cyl(0.021, 0.023, 0.007, 28), T(q.x, q.y, q.z, -0.706), '#101010', 0.3);
    // its power lead: up to the header, across to the pillar and down
    kit.add('plastic', tube([[-0.13, 1.795, -0.446], [-0.112, 1.835, -0.425], [-0.14, 1.886, -0.36], [-0.4, 1.9, -0.335], [-0.68, 1.895, -0.34], [-0.752, 1.82, -0.42], [-0.79, 1.6, -0.68], [-0.83, 1.42, -0.9], [-0.86, 1.31, -1.0]], 0.0022, 90, 5), null, C.rubber, 0.45);
  }

  // ---- cables on the dash
  kit.add('plastic', tube([[-0.235, 1.33, -0.845], [-0.3, 1.302, -0.9], [-0.42, 1.31, -0.965], [-0.6, 1.3, -0.985], [-0.76, 1.3, -1.0], [-0.84, 1.33, -1.0], [-0.85, 1.5, -0.83], [-0.8, 1.86, -0.38]], 0.003, 90, 6), null, C.rubber, 0.4); // antenna coax
  kit.add('plastic', tube([[0.3, 1.3, -0.62], [0.36, 1.302, -0.64], [0.45, 1.3, -0.72], [0.5, 1.297, -0.66], [0.49, 1.27, -0.61], [0.48, 1.1, -0.6]], 0.0028, 60, 6), null, '#141414', 0.4);         // laptop power
  kit.add('plastic', rbox(0.045, 0.022, 0.09, 0.006), T(0.45, 1.309, -0.74, 0, 0.5), '#0e0e0e', 0.5);             // its brick
  // notebook and pen on the passenger side
  kit.add('plastic', rbox(0.15, 0.012, 0.21, 0.003), T(0.6, 1.3, -0.82, 0, -0.3), '#243047', 0.6);
  kit.add('plastic', rbox(0.143, 0.01, 0.203, 0.002, 1), T(0.602, 1.3015, -0.82, 0, -0.3), '#d8d4c6', 0.8);
  kit.add('plastic', cyl(0.0042, 0.0042, 0.14, 8), T(0.6, 1.312, -0.8, 0, 0.9, Math.PI / 2), '#1b3a8a', 0.3);

  // ---- loose things on the driver's side of the pad: folded map, coffee, receipt
  const loose = [];
  const item = (x, y, z, ry, w) => { const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; g.userData = { x, y, z, ry, w, s: loose.length * 7.1 }; root.add(g); loose.push(g); return g; };
  { const g = new THREE.PlaneGeometry(0.27, 0.235, 12, 12), p = g.attributes.position;   // map: folded once, corners lifting
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); p.setZ(i, 0.004 + 0.007 * Math.abs(Math.sin(x * 23)) * (0.4 + Math.abs(y) * 4) + 0.012 * smoothstep(0.08, 0.135, x) * smoothstep(0.03, 0.117, y) + 0.004 * Math.sin(y * 40 + x * 9)); }
    g.computeVertexNormals(); const k = new Kit(); k.decal(g, T(0, 0, 0, -Math.PI / 2), { rect: uvRect('map', 2) });
    item(-0.8, DASH_Y(0.8) + 0.0085, -0.845, 0.3, 0.6).add(k.decals(dMat)); }
  { const k = new Kit(), r = uvRect('cup', 2), bk = uvRect('black');   // paper cup with a sleeve and a black lid
    const body = new THREE.CylinderGeometry(0.042, 0.03, 0.118, 28, 1, true); k.decal(body, T(0, 0.059, 0, 0, 2.2), { rect: r });
    k.decal(lathe([[0, 0.128], [0.03, 0.128], [0.036, 0.124], [0.04, 0.119], [0.0445, 0.118], [0.0455, 0.113], [0.0435, 0.111]], 28), null, { rect: bk, color: '#3a3a3a' });
    k.decal(new THREE.CircleGeometry(0.03, 20), T(0, 0.0005, 0, Math.PI / 2), { rect: bk, color: '#bbbbbb' });
    item(-0.70, DASH_Y(0.7) + 0.0085, -0.815, 0, 1).add(k.decals(dMat)); }
  { const g = new THREE.PlaneGeometry(0.07, 0.14, 10, 20), p = g.attributes.position, r2 = makeRng(5);   // crumpled receipt
    for (let i = 0; i < p.count; i++) p.setZ(i, 0.006 + 0.012 * noise1(p.getX(i) * 60 + 3, 1) * noise1(p.getY(i) * 45, 2) + 0.01 * Math.abs(noise1(p.getY(i) * 22 + p.getX(i) * 30, 3)) + 0.018 * smoothstep(0.03, 0.07, p.getY(i)) + r2() * 0.0015);
    g.computeVertexNormals(); const k = new Kit(); k.decal(g, T(0, 0, 0, -Math.PI / 2), { rect: uvRect('receipt', 2) });
    item(-0.688, DASH_Y(0.69) + 0.004, -0.745, -0.5, 1.6).add(k.decals(dMat)); }

  // ---- assemble the static buckets
  const meshes = ['vinyl', 'plastic', 'fabric', 'metal'].map((b) => kit.mesh(b, mats[b]));
  const decals = kit.decals(dMat);
  root.add(...meshes, decals);
  root.traverse((o) => { if (o.isMesh) { o.frustumCulled = false; o.castShadow = false; o.receiveShadow = false; } });

  const glass = createWindshield(ctx, cab, root, makeDashReflection());

  // ---- state
  const S = { speed: 0, rpm: 0.7, fuel: 0.63, temp: 0.46, wind: 0, windV: 0, pres: 972, presV: 0, t: 0, flick: 1, loftT: 0, lapCol: new V3(0.45, 0.7, 0.75) };
  const _inv = new M4(), _m3 = new THREE.Matrix3();
  const frac = (v, a, b) => clamp((v - a) / (b - a));
  const dialAng = (f) => (135 - 270 * f) * DEG;
  // laptop glow source in body space
  { const m = new M4().makeRotationY(lap.rotation.y).setPosition(lap.position).multiply(lidM); cab.uniforms.uLapPos.value.set(0, 0.002, 0.01).applyMatrix4(m); cab.uniforms.uLapN.value.set(0, 0, 1).transformDirection(m); }

  function reset() { Object.assign(S, { speed: 0, wind: 0, windV: 0, pres: truck.pressure || 972, presV: 0, flick: 1, loftT: 0, fuel: 0.63, temp: 0.46 }); glass.reset(); }
  reset();
  ctx.events.on('truckSlam', () => { S.loftT = Math.max(S.loftT, 1.2); });
  ctx.events.on('crash', (e) => { if (e.speed > 7 && !e.collider?.soft) S.loftT = Math.max(S.loftT, 0.5); });

  function update(dt, rdt) {
    const on = ctx.rig.mode === 'cockpit';
    root.visible = on; glass.setVisible(on);
    if (!on) { glass.idle(dt); return; }
    S.t += dt; const t = S.t, g = truck.group;
    _inv.copy(g.matrixWorld).invert(); cab.uniforms.uCabInv.value.copy(_inv);
    _m3.setFromMatrix4(g.matrixWorld); cab.uniforms.uCabRot.value.copy(_m3);
    cab.uniforms.uSunB.value.copy(U.uSunDir.value).transformDirection(_inv);
    cab.uniforms.uCamB.value.copy(ctx.camera.position).applyMatrix4(_inv);

    // ---- electrics: flicker through the loft and after hard hits
    const loft = truck.state === 'loft'; S.loftT = loft ? S.loftT + dt : Math.max(0, S.loftT - dt);
    const bad = loft || S.loftT > 0;
    const fl = bad ? (noise1(t * 31, 3) > -0.15 ? 0.45 + 0.55 * Math.abs(noise1(t * 53, 4)) : 0.04) * (truck.damage >= 1 && !loft ? 0.55 : 1) : 1;
    S.flick = fl; const fx = cab.uniforms.uCabFx.value; fx.x = fl; fx.y = bad ? 1 : 0;
    const blink = (hz, ph = 0) => (Math.sin(t * hz * 6.283 + ph) > 0 ? 1 : 0);
    const rnd = (i) => (bad ? (noise1(t * 17 + i * 9.1, 20 + i) > 0.1 ? 1 : 0) : 0);
    const windMph = truck.windSpeed * 2.237;
    lamps[0] = Math.max(truck.damage > 0.25 ? 1 : 0, rnd(0)) * fl;                           // check engine
    lamps[1] = rnd(1) * fl; lamps[2] = rnd(2) * fl; lamps[3] = Math.max(rnd(3), truck.braking > 0.5 && truck.slip > 0.5 ? blink(7) : 0) * fl;
    lamps[4] = Math.max(rnd(4), truck.slip > 0.35 || truck.light > 0.45 ? blink(4) : 0) * fl; // traction
    lamps[5] = rnd(5) * fl; lamps[6] = (truck.surface !== 'road' ? 1 : 0.0) * fl;
    lamps[7] = (windMph > 110 ? blink(3.2) : 0) * (bad ? fl : 1);                             // wind alarm
    lamps[8] = (truck.pressure < 940 ? blink(1.6, 1) : 0) * (bad ? fl : 1);                   // pressure drop
    lamps[9] = (bad ? rnd(9) : blink(0.9) * 0.9 + 0.1);                                       // data link heartbeat
    lamps[10] = fl * (0.93 + 0.07 * noise1(t * 9, 6)); lamps[11] = bad ? (noise1(t * 23, 8) > -0.3 ? fl : 0.02) : 1;

    // ---- needles
    S.speed = damp(S.speed, Math.abs(truck.fwd ?? truck.speed) * 2.237, 9, dt);
    S.rpm = damp(S.rpm, truck.rpm / 1000, 12, dt);
    S.fuel = Math.max(0.05, S.fuel - dt * (0.00004 + truck.throttle * 0.00012)); S.temp = damp(S.temp, 0.46 + truck.load * 0.08 + truck.damage * 0.3, 0.05, dt);
    // anemometer: a light cup wheel, quick and nervous; barometer: an aneroid capsule that lags and overshoots a little
    const gust = truck.windSpeed * (0.035 * noise1(t * 13, 11) + 0.02 * noise1(t * 37, 12));
    const n = Math.max(1, Math.ceil(dt / 0.008)), h = dt / n;
    for (let i = 0; i < n; i++) {
      S.windV += ((windMph + gust * 2.237 - S.wind) * 190 - S.windV * 11) * h; S.wind += S.windV * h;
      S.presV += ((truck.pressure - S.pres) * 46 - S.presV * 8.5) * h; S.pres += S.presV * h;
    }
    const jit = bad ? noise1(t * 40, 30) * 0.12 : 0;
    ang[0] = dialAng(frac(S.speed, 0, 120) + jit * 0.3); ang[1] = dialAng(frac(S.rpm + (bad ? jit * 4 : noise1(t * 21, 31) * 0.012), 0, 5));
    ang[2] = dialAng(frac(S.fuel + noise1(t * 0.7, 32) * 0.006 * clamp(truck.speed / 10), 0, 1) * (bad ? fl : 1)); ang[3] = dialAng(frac(S.temp, 0, 1) * (bad ? fl : 1));
    ang[4] = dialAng(frac(S.wind, 0, 200)); ang[5] = dialAng(frac(S.pres, 850, 1020));

    // ---- wheel
    wheelSpin.rotation.z = -clamp(truck.steerAngle * 14, -8.6, 8.6) + noise1(t * 6, 40) * 0.01 * clamp(truck.speed / 12);

    // ---- vibration: engine idle, road surface, wind buffet
    const rough = truck.surface === 'road' ? 0.5 : 1.25, sp = clamp(truck.speed / 30);
    const vib = 0.12 + sp * rough + clamp(truck.windSpeed / 55) * 0.9 + (loft ? 2 : 0);
    S.vib = vib;
    for (const o of loose) { const u = o.userData, a = vib * u.w;
      o.position.set(u.x + noise1(t * 19 + u.s, 50) * 0.0006 * a, u.y + Math.abs(noise1(t * 27 + u.s, 51)) * 0.0011 * a, u.z + noise1(t * 21 + u.s, 52) * 0.0006 * a);
      o.rotation.set(noise1(t * 23 + u.s, 53) * 0.008 * a, u.ry + noise1(t * 3.1 + u.s, 54) * 0.01 * a, noise1(t * 25 + u.s, 55) * 0.008 * a); }
    // the laptop nods on its arm; the mic swings on its clip
    lap.rotation.x = (noise1(t * 11, 60) * 0.7 + noise1(t * 29, 61) * 0.3) * 0.006 * vib - clamp(truck.ax, -9, 9) * 0.0009;
    lap.rotation.z = noise1(t * 13, 62) * 0.004 * vib + clamp(truck.ay, -9, 9) * 0.0008;
    lap.position.y = 1.276 + noise1(t * 17, 63) * 0.0012 * vib;
    mic.rotation.z = noise1(t * 4.3, 64) * 0.02 * vib + clamp(truck.ay, -9, 9) * 0.006; mic.rotation.x = noise1(t * 5.1, 65) * 0.015 * vib - clamp(truck.ax, -9, 9) * 0.004;

    // ---- laptop image and its spill
    const lt = ctx.radar?.laptopTexture || fallback; if (sMat.uniforms.uMap.value !== lt) sMat.uniforms.uMap.value = lt;
    cab.uniforms.uLapCol.value.copy(S.lapCol).multiplyScalar(lamps[11] * 0.9);

    glass.update(dt);
  }

  return {
    update, reset, group: root,
    setQuality(q) { atlas.anisotropy = Math.min(q.aniso, renderer.capabilities.getMaxAnisotropy()); atlas.needsUpdate = true; },
  };
}

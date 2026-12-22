// Particles: pooled soft billboards (dust, smoke, spray mist) lit by the low sun, velocity-stretched streaks (sparks, spray,
// clods, chaff, hail), tyre roostertails driven from the truck, wind-borne ground streamers, and a GPU-animated volume of
// small flecks whipping past the camera. Three draw calls.
import * as THREE from 'three';
import { GLSL_COMMON, GLSL_DEPTH, withCommon } from '../shaders/common.js';
import { terrainHeight } from '../world/layout.js';
import { clamp, makeRng, smoothstep } from '../core/math.js';
import { FXU, GLSL_FX, GLSL_PIXEL, PREMUL, getPuffAtlas, quadGeometry, updateFxCommon, resetFxCommon } from './fxTextures.js';

const MAXP = 2900, MAXS = 3800, MAXF = 4600;   // pool sizes at ULTRA; QUALITY.particles scales what is live
// puff record offsets
const X = 0, Y = 1, Z = 2, VX = 3, VY = 4, VZ = 5, AGE = 6, LIFE = 7, S0 = 8, S1 = 9, ROT = 10, ROTV = 11, AL = 12, ATL = 13, WC = 14, GR = 15,
  CR = 16, CG = 17, CB = 18, TYPE = 19, WX = 20, WY = 21, WZ = 22, GH = 23, DRAG = 24, GND = 25, PST = 26;
// streak record offsets
const sX = 0, sY = 1, sZ = 2, sVX = 3, sVY = 4, sVZ = 5, sAGE = 6, sLIFE = 7, sW = 8, sMINL = 9, sCR = 10, sCG = 11, sCB = 12, sKIND = 13, sBOUNCE = 14,
  sGR = 15, sWC = 16, sA = 17, sWX = 18, sWY = 19, sWZ = 20, sGH = 21, SST = 22;
const K_SPARK = 0, K_STRAW = 1, K_CLOD = 2, K_DROP = 3, K_SPLINT = 4, K_HAIL = 5;


// Particles are drawn over the finished storm, so the dust between the eye and a particle has to be allowed for here:
// the share of light that gets through it (the same falloffs as marchAir and dustRho in storm.js, without their noise).
const GLSL_SEE = /* glsl */`
float dustSee(vec3 p){
  float R0=max(uTor.z,60.), tau=0.; vec3 d=p-uCamPos; float L=length(d);
  for(int i=0;i<5;i++){ float s=(float(i)+.5)*.2; vec3 q=uCamPos+d*s; float r=distance(q.xz,uTor.xy), h=max(q.y-uTor3.w,0.);
    float f=(1.-smoothstep(1.3*R0,7.*R0,r))*uTor.w;
    tau+=f*f*.5/1500.*exp(-h/mix(60.,14.,clamp(r/(4.5*R0),0.,1.)))*mix(.25,1.,smoothstep(25.,360.,L*s));
    tau+=max(exp(-h/(30.+.62*R0)-max(r-R0*1.1,0.)/(R0*.46))-.05,0.)*.022*mix(.25,1.,smoothstep(25.,320.,L*s)); }
  return exp(-tau*L*.2); }
`;

const PUFF_VS = /* glsl */`
${GLSL_COMMON}
${GLSL_FX}
${GLSL_SEE}
in vec4 aP; in vec4 aQ; in vec4 aC; out float vSee;
out vec2 vUv; out vec2 vRot; out vec4 vQ; out vec4 vC; out vec3 vW; out float vDist; out float vSize;
void main(){
  vSize=aP.w;
  vec3 right=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]), up=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  float c=cos(aQ.x), s=sin(aQ.x); vec2 q=vec2(c*position.x-s*position.y, s*position.x+c*position.y)*aP.w;
  vec3 w=aP.xyz+right*q.x+up*q.y; vW=w; vDist=distance(aP.xyz,uCamPos);
  float cell=aQ.y; vec2 org=vec2(mod(cell,4.),floor(cell/4.)); vUv=(org+(position.xy*.5+.5)*.964+.018)*.25;
  vRot=vec2(c,s); vQ=aQ; vC=aC;
  vSee=dustSee(aP.xyz); gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);
}`;
const PUFF_FS = /* glsl */`
precision highp float;
${GLSL_COMMON}
${GLSL_DEPTH}
${GLSL_FX}
uniform sampler2D tAtlas;
in float vSee; in vec2 vUv; in vec2 vRot; in vec4 vQ; in vec4 vC; in vec3 vW; in float vDist; in float vSize;
out vec4 o;
void main(){
  vec4 t=texture(tAtlas,vUv); float a=t.a*vQ.z; if(vQ.w<.5) a*=mix(1.,t.a,.65)*smoothstep(0.,.55,t.a); if(a<.004){ discard; }
  vec2 nxy=t.rg*2.-1.; float nz=sqrt(max(0.,1.-dot(nxy,nxy)));
  vec2 nr=vec2(vRot.x*nxy.x-vRot.y*nxy.y, vRot.y*nxy.x+vRot.x*nxy.y);
  vec3 right=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]), up=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]), tc=vec3(viewMatrix[0][2],viewMatrix[1][2],viewMatrix[2][2]);
  vec3 n=normalize(right*nr.x+up*nr.y+tc*nz);
  vec3 vd=normalize(vW-uCamPos); float ty=vQ.w;
  float sv=sunVis(vW); vec3 sunC=uSunCol*sv/3.14159;
  float dif=clamp(dot(n,uSunDir)*(ty<.5?.3:.45)+.55,0.,1.); dif=dif*dif*(1.1-.1*dif);
  float fs=pow(max(dot(vd,uSunDir),0.),ty>1.5?2.2:3.2);                   // forward scatter when the puff is backlit
  float trans=fs*(1.-t.b*.55)*(ty>1.5?3.2:1.15);
  vec3 alb=vC.rgb;
  vec3 amb=hazeColor(normalize(vec3(n.x,.35,n.z)))*.8+vec3(.028,.036,.046);
  amb*=.6+.4*n.y;
  float in_=uTor.w*(1.-smoothstep(1.4*max(uTor.z,60.),4.5*max(uTor.z,60.),distance(vW.xz,uTor.xy)));
  alb=mix(alb,vec3(dot(alb,vec3(.36,.44,.20)))*vec3(1.16,1.,.78),in_*.75); amb+=vec3(.30,.27,.23)*in_; // dirt all round scatters light into the shaded side, and dulls every colour to its own
  vec3 col=alb*(sunC*(dif*.95+trans)+amb+fxFlash(vW,n))+vC.w*vec3(1.,.6,.3);
  a*=softFade(gl_FragCoord,max(.5,vSize*.7))*smoothstep(.45,1.4+vSize*.6,vDist)*vSee;
  float hz=vDist>150.?hazeAmount(vDist):0.;
  o=vec4((col*(1.-hz)+hazeColor(vd)*hz)*a,a);
}`;

const STREAK_VS = /* glsl */`
${GLSL_COMMON}
${GLSL_FX}
${GLSL_PIXEL}
${GLSL_SEE}
in vec4 aP; in vec4 aV; in vec4 aC;
out float vSee; out vec2 vE; out vec4 vC; out vec3 vW; out float vK; out float vDist; out float vCover;
void main(){
  float kind=aV.w; vK=kind;
  vec3 rel=aV.xyz-uCamVel*.85; float sp=length(rel); vec3 ax=sp>1e-3?rel/sp:vec3(0,1,0);
  float shut=kind<.5?.030:kind<3.5?.020:.016;
  vec3 toCam=uCamPos-aP.xyz; float d=length(toCam); vDist=d; toCam/=max(d,1e-3);
  float px=pixelAt(d); float w=max(aP.w,px*1.1); vCover=clamp(aP.w/w,0.,1.); vCover=sqrt(vCover);
  // A still camera sees a droplet from a passing truck at full road speed: uncapped, its smear turns into a metre-long laser.
  float cap=kind<.5?1.2:kind<1.5?.24:kind<2.5?aP.w*2.6:kind<3.5?.1+aP.w*7.:kind<4.5?.5:.3;
  float len=max(min(sp*shut,cap),max(aP.w*1.6,px*1.6)); if(kind>.5&&kind<1.5) len=max(len,.09); if(kind>1.5&&kind<2.5) len=max(len,aP.w*1.1);
  vec3 side=cross(ax,toCam); float sl=length(side); side=sl>1e-3?side/sl:vec3(1,0,0);
  float t=position.x*.5+.5; vec3 wp=aP.xyz-ax*len*(1.-t)+side*position.y*w*.5; vW=wp; vE=vec2(t,position.y);
  vSee=dustSee(aP.xyz); vC=aC; gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
}`;
const STREAK_FS = /* glsl */`
precision highp float;
${GLSL_COMMON}
${GLSL_DEPTH}
${GLSL_FX}
in float vSee; in vec2 vE; in vec4 vC; in vec3 vW; in float vK; in float vDist; in float vCover;
out vec4 o;
void main(){
  vec3 vd=normalize(vW-uCamPos); float sv=sunVis(vW); vec3 sunC=uSunCol*sv/3.14159; vec3 up=vec3(0,1,0);
  vec3 amb=hazeColor(vec3(0,.4,1)*0.+normalize(vec3(vd.x,.3,vd.z)))*.8+vec3(.03,.038,.05);
  float k=vK, s=vE.y, u=vE.x, fl=fxFlash(vW,up).b;
  vec3 col; float a;
  if(k<.5){ // spark: hot streak, tail cools to orange, additive
    float core=exp(-s*s*5.)*pow(u,.8); col=mix(vec3(1.,.38,.08),vec3(1.,.92,.7),core*core)*vC.a*70.*core*(.35+.65*u)*vCover*vCover*exp(-vDist/260.); a=0.;
  } else if(k<1.5){ // straw / chaff: thin lit stalk
    float prof=1.-s*s; vec3 alb=mix(vC.rgb,vec3(.42,.36,.24),.45)*.62; col=alb*(sunC*(.45+.35*abs(sin(vC.a*40.)))+amb+fxFlash(vW,up)); a=prof*vCover*.8;
  } else if(k<2.5){ // clod: lumpy dark chunk
    float prof=smoothstep(1.,.45,length(vec2(s,(u-.5)*1.5))); vec3 alb=vC.rgb; col=alb*(sunC*(.35+.5*u)+amb+fxFlash(vW,up)); a=prof*.96;
  } else if(k<3.5){ // water droplet streak: refracts the bright slot, catches the sun forward
    float prof=1.-s*s; float fs=pow(max(dot(vd,uSunDir),0.),4.5);
    col=(amb*.9+sunC*(.12+2.4*fs)+fxFlash(vW,up)*.8+vec3(.1))*vC.rgb; a=prof*vCover*.5*(.4+.6*u);
  } else if(k<4.5){ // splinter: pale wood
    float prof=1.-s*s; vec3 alb=vC.rgb; col=alb*(sunC*.9+amb+fxFlash(vW,up)); a=prof*vCover*.95;
  } else { // hail stone: bright translucent ice
    float prof=smoothstep(1.,.3,length(vec2(s,(u-.5)*1.4))); float fs=pow(max(dot(vd,uSunDir),0.),3.);
    col=(amb*1.2+sunC*(.45+2.*fs)+fxFlash(vW,up))*vec3(.9,.95,1.); a=prof*.7;
  }
  float sf=softFade(gl_FragCoord,.25); float nf=smoothstep(.3,1.,vDist)*vSee; a*=sf*nf; col*=sf*nf;
  float hz=vDist>150.?hazeAmount(vDist):0.;
  if(k<.5) o=vec4(col*(1.-hz),0.);                       // sparks add light
  else o=vec4((col*(1.-hz)+hazeColor(vd)*hz)*a,a);
}`;

const FLECK_VS = /* glsl */`
${GLSL_COMMON}
${GLSL_FX}
${GLSL_PIXEL}
in vec4 aS; in vec2 aT;
uniform float uBox, uGroundY, uDensity;
out vec4 vC; out vec3 vE;
void main(){
  vec3 seed=aS.xyz; float tm=uTime;
  float spd=length(uWindCam.xz);
  vec3 vel=uWindCam*(.45+.85*aT.x)+vec3(sin(tm*(1.3+aT.y*2.)+seed.x*30.),cos(tm*(1.7+aT.x)+seed.z*40.)*.5,sin(tm*2.1+seed.y*50.))*(.08*spd+.6)*aT.y;
  vel.y+=.5+2.2*aT.y*smoothstep(8.,40.,spd);
  vec3 P0=(seed-.5)*uBox; vec3 P=P0+vel*tm;
  vec2 xz=uCamPos.xz+mod(P.xz-uCamPos.xz+uBox*.5,uBox)-uBox*.5;
  float Hb=16.; float hy=mod(seed.y*Hb+vel.y*tm,Hb)/Hb;
  vec3 p=vec3(xz.x,uGroundY+.1+hy*hy*Hb,xz.y);
  float g=terrainHeight(p.xz); p.y=max(p.y-uGroundY+g,g+.05);
  float vis=step(aS.w,uDensity);
  vec3 toCam=uCamPos-p; float d=length(toCam); toCam/=max(d,1e-3);
  vec3 rel=vel-uCamVel*.85; float sp=length(rel); vec3 ax=sp>1e-3?rel/sp:vec3(0,1,0);
  bool straw=aT.x<.5, leaf=aT.x>=.5&&aT.x<.78;
  // most of it is crumbs, a little of it is whole stalks and torn leaves; it comes in gusts with clear air between
  float r0=fract(aS.w*17.31+aT.y*5.7), big=mix(.35,2.1,r0*r0*r0);
  float gustK=smoothstep(.34,.66,vnoise((p.xz-uWindCam.xz*tm*.8)*.055)*.65+vnoise((p.xz-uWindCam.xz*tm*.8)*.19+7.)*.35);
  float objL=(straw?.10:leaf?.045:.012)*big, objW=(straw?.0045:leaf?.030:.012)*mix(1.,big,leaf?1.:.4);
  float px=pixelAt(d); float w=min(max(objW*(.6+.4*abs(sin(tm*3.+seed.x*60.))),px*1.05),px*3.2); float cover=clamp(objW/w,.12,1.);
  // tumbling end over end while the shutter is open: the streak is the flight during the exposure plus the way the stalk lay
  float ta=tm*(4.+9.*aT.y)+seed.x*60.; vec3 tum=normalize(vec3(cos(ta),sin(ta*.83+seed.y*9.),sin(ta))+1e-3)*objL, mv=ax*min(sp*.006,d*.03);
  vec3 tot=mv+tum*(dot(mv,tum)<0.?-1.:1.); float len=max(length(tot),objL*.4); ax=tot/max(length(tot),1e-4);
  cover*=mix(1.,.45,clamp((len-objL)/.25,0.,1.));   // motion blur spreads a stalk thin
  vec3 side=cross(ax,toCam); float sl=length(side); side=sl>1e-3?side/sl:vec3(1,0,0);
  float t=position.x*.5+.5; vec3 wp=p-ax*len*(1.-t)+side*position.y*w;
  vec3 alb=(straw?mix(vec3(.30,.255,.16),vec3(.15,.11,.065),fract(aS.w*41.)):leaf?mix(vec3(.15,.13,.05),vec3(.07,.075,.035),fract(aS.w*23.)):vec3(.3,.25,.2));
  float sv=sunVis(p); vec3 sunC=uSunCol*sv/3.14159;
  vec3 amb=hazeColor(vec3(0,.4,1))*.5+vec3(.03,.038,.05);
  vec3 col=alb*(sunC*(.55+.45*abs(sin(tm*5.+seed.z*40.)))+amb+fxFlash(p,vec3(0,1,0)));
  float hz=hazeAmount(d);
  float fade=smoothstep(.8,3.2,d)*(1.-smoothstep(uBox*.3,uBox*.5,d))*cover*(straw?.6:leaf?.7:.5)*mix(.06,1.,gustK);
  vC=vec4(col*(1.-hz)+hazeColor(-toCam)*hz,fade);
  if(vis<.5||inCab(p)) gl_Position=vec4(2.,2.,2.,1.); else gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
  vE=vec3(t,position.y,(fract(aS.w*71.)-.5)*1.5);
}`;
// a bowed stalk with soft ends
const FLECK_FS = /* glsl */`
precision highp float; in vec4 vC; in vec3 vE; out vec4 o;
void main(){ float c=vE.x-.5, y=vE.y*2.-vE.z*(c*c*4.-.5); float a=vC.a*max(1.-y*y,0.)*smoothstep(0.,.16,vE.x)*smoothstep(1.,.84,vE.x); o=vec4(vC.rgb*a,a); }`;

export async function create(ctx) {
  const { U, events, fxScene } = ctx, rnd = makeRng(913), storm = ctx.storm;
  const atlas = getPuffAtlas();
  const q0 = ctx.quality;
  let limP = Math.round(q0.particles * 2.6), limS = Math.round(q0.particles * 3.4), limF = Math.round(q0.particles * 4.2);

  // ---------------------------------------------------------------- pools
  const P = new Float32Array(MAXP * PST), S = new Float32Array(MAXS * SST);
  let headP = 0, headS = 0, frame = 0;
  const inst = (n, sz) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(n * sz), sz); a.setUsage(THREE.DynamicDrawUsage); return a; };

  const pGeo = quadGeometry(), pAP = inst(MAXP, 4), pAQ = inst(MAXP, 4), pAC = inst(MAXP, 4);
  pGeo.setAttribute('aP', pAP); pGeo.setAttribute('aQ', pAQ); pGeo.setAttribute('aC', pAC); pGeo.instanceCount = 0;
  const puffMat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, ...PREMUL, uniforms: withCommon(U, { tAtlas: { value: atlas }, ...FXU }), vertexShader: PUFF_VS, fragmentShader: PUFF_FS });
  const puffMesh = new THREE.Mesh(pGeo, puffMat); puffMesh.frustumCulled = false; puffMesh.renderOrder = 2; fxScene.add(puffMesh);

  const sGeo = quadGeometry(), sAP = inst(MAXS, 4), sAV = inst(MAXS, 4), sAC = inst(MAXS, 4);
  sGeo.setAttribute('aP', sAP); sGeo.setAttribute('aV', sAV); sGeo.setAttribute('aC', sAC); sGeo.instanceCount = 0;
  const streakMat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, ...PREMUL, uniforms: withCommon(U, { ...FXU }), vertexShader: STREAK_VS, fragmentShader: STREAK_FS });
  const streakMesh = new THREE.Mesh(sGeo, streakMat); streakMesh.frustumCulled = false; streakMesh.renderOrder = 3; fxScene.add(streakMesh);

  const fGeo = quadGeometry(), fS = new Float32Array(MAXF * 4), fT = new Float32Array(MAXF * 2), fr = makeRng(5);
  for (let i = 0; i < MAXF; i++) { fS[i * 4] = fr(); fS[i * 4 + 1] = fr(); fS[i * 4 + 2] = fr(); fS[i * 4 + 3] = fr(); fT[i * 2] = fr(); fT[i * 2 + 1] = fr(); }
  fGeo.setAttribute('aS', new THREE.InstancedBufferAttribute(fS, 4)); fGeo.setAttribute('aT', new THREE.InstancedBufferAttribute(fT, 2)); fGeo.instanceCount = limF;
  const fleckU = { uBox: { value: 64 }, uGroundY: { value: 0 }, uDensity: { value: 0 } };
  const fleckMat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, ...PREMUL, uniforms: withCommon(U, { ...FXU, ...fleckU }), vertexShader: FLECK_VS, fragmentShader: FLECK_FS });
  const fleckMesh = new THREE.Mesh(fGeo, fleckMat); fleckMesh.frustumCulled = false; fleckMesh.renderOrder = 4; fxScene.add(fleckMesh);

  // ---------------------------------------------------------------- spawning
  const _w = new THREE.Vector3();
  /** Soft billboard. type 0 dust, 1 smoke, 2 water mist. */
  function puff(x, y, z, vx, vy, vz, s0, s1, life, alpha, type, cr, cg, cb, wc, gr, ground = 1, wisp = 0.5, drag = 0.3) {
    const i = headP; headP = (headP + 1) % MAXP; const o = i * PST;
    P[o + X] = x; P[o + Y] = y; P[o + Z] = z; P[o + VX] = vx; P[o + VY] = vy; P[o + VZ] = vz; P[o + AGE] = 0; P[o + LIFE] = life;
    P[o + S0] = s0; P[o + S1] = s1; P[o + ROT] = rnd() * 6.283; P[o + ROTV] = (rnd() - 0.5) * 0.9; P[o + AL] = alpha;
    P[o + ATL] = rnd() < wisp ? 8 + Math.floor(rnd() * 8) : Math.floor(rnd() * 8); P[o + WC] = wc; P[o + GR] = gr;
    P[o + CR] = cr; P[o + CG] = cg; P[o + CB] = cb; P[o + TYPE] = type; P[o + WX] = vx; P[o + WY] = 0; P[o + WZ] = vz; P[o + GH] = terrainHeight(x, z);
    P[o + DRAG] = drag; P[o + GND] = ground;
  }
  function streak(kind, x, y, z, vx, vy, vz, w, life, cr, cg, cb, a = 1, bounce = 0, gr = -9.8, wc = 0) {
    const i = headS; headS = (headS + 1) % MAXS; const o = i * SST;
    S[o + sX] = x; S[o + sY] = y; S[o + sZ] = z; S[o + sVX] = vx; S[o + sVY] = vy; S[o + sVZ] = vz; S[o + sAGE] = 0; S[o + sLIFE] = life; S[o + sW] = w;
    S[o + sCR] = cr; S[o + sCG] = cg; S[o + sCB] = cb; S[o + sKIND] = kind; S[o + sBOUNCE] = bounce; S[o + sGR] = gr; S[o + sWC] = wc; S[o + sA] = a;
    S[o + sWX] = 0; S[o + sWY] = 0; S[o + sWZ] = 0; S[o + sGH] = terrainHeight(x, z);
  }
  const jit = (a) => (rnd() - 0.5) * 2 * a;

  const KINDS = {
    dust: (p, v, n, s, o) => { for (let k = 0; k < n; k++) { const sz = (o.size || 1.2) * (0.7 + rnd() * 0.7); puff(p.x + jit(s * 0.1), p.y, p.z + jit(s * 0.1), v.x + jit(s), v.y + jit(s) * 0.6 + 0.5, v.z + jit(s), sz * 0.45, sz * 2.4, (o.life || 3.2) * (0.7 + rnd() * 0.6), (o.alpha ?? 0.3), 0, 0.34, 0.26, 0.17, 1.6, 0.25, 1, 0.8); } },
    soil: (p, v, n, s, o) => { for (let k = 0; k < n; k++) {
      if (k % 3 === 0) { const sz = (o.size || 0.9) * (0.7 + rnd() * 0.6); puff(p.x, p.y, p.z, v.x + jit(s), v.y + jit(s) * 0.6 + 1, v.z + jit(s), sz * 0.4, sz * 2, (o.life || 2.4) * (0.7 + rnd() * 0.6), o.alpha ?? 0.34, 0, 0.27, 0.17, 0.1, 0.6, -0.8, 1, 0.4); }
      else streak(K_CLOD, p.x, p.y, p.z, v.x + jit(s), v.y + Math.abs(jit(s)) + 1, v.z + jit(s), 0.05 + rnd() * 0.08, 1.4 + rnd(), 0.2, 0.12, 0.07, 1, 0.3); } },
    mud: (p, v, n, s, o) => { for (let k = 0; k < n; k++) streak(K_CLOD, p.x, p.y, p.z, v.x + jit(s), v.y + Math.abs(jit(s)) + 1, v.z + jit(s), 0.05 + rnd() * 0.09, 1.2 + rnd(), 0.11, 0.075, 0.05, 1, 0.25); },
    water: (p, v, n, s, o) => { for (let k = 0; k < n; k++) streak(K_DROP, p.x, p.y, p.z, v.x + jit(s), v.y + jit(s) * 0.6, v.z + jit(s), 0.012 + rnd() * 0.02, 0.5 + rnd() * 0.6, 0.9, 0.93, 1, 1); },
    smoke: (p, v, n, s, o) => { for (let k = 0; k < n; k++) { const sz = (o.size || 0.7) * (0.7 + rnd() * 0.6); puff(p.x, p.y, p.z, v.x + jit(s), v.y + jit(s) * 0.5, v.z + jit(s), sz * 0.35, sz * 2.8, (o.life || 2.6) * (0.7 + rnd() * 0.6), o.alpha ?? 0.4, 1, 0.055, 0.055, 0.06, 0.9, 0.55, 0, 0.1, 0.5); } },
    spark: (p, v, n, s, o) => { for (let k = 0; k < n; k++) { const l = 0.45 + rnd() * 0.9; streak(K_SPARK, p.x, p.y, p.z, v.x + jit(s), v.y + Math.abs(jit(s)) * 0.8 + 1, v.z + jit(s), 0.012 + rnd() * 0.012, (o.life || l), 1, 1, 1, 0.6 + rnd() * 0.5, 0.45); } },
    straw: (p, v, n, s, o) => { for (let k = 0; k < n; k++) streak(K_STRAW, p.x, p.y, p.z, v.x + jit(s), v.y + jit(s) * 0.7 + 1, v.z + jit(s), 0.006 + rnd() * 0.006, (o.life || 1.6) * (0.6 + rnd() * 0.8), 0.66, 0.47, 0.17, rnd(), 0, -2.2, 1.2); },
    splinters: (p, v, n, s, o) => { const w = o.scatter || 0.3; for (let k = 0; k < n; k++) streak(K_SPLINT, p.x + jit(w), p.y + jit(w * 0.6), p.z + jit(w), v.x * (0.4 + rnd() * 0.9) + jit(s), v.y + Math.abs(jit(s)) + 1, v.z * (0.4 + rnd() * 0.9) + jit(s), 0.008 + rnd() * rnd() * 0.05, 1 + rnd() * 1.2, 0.62, 0.5, 0.33, 1, 0.3, -9.8, 0.2); },
    hail: (p, v, n, s, o) => { for (let k = 0; k < n; k++) streak(K_HAIL, p.x, p.y, p.z, v.x + jit(s), v.y + Math.abs(jit(s)) + 1, v.z + jit(s), 0.012 + rnd() * 0.02, (o.life || 0.9) * (0.6 + rnd() * 0.6), 1, 1, 1, 1, 0.55); },
  };
  const _p = new THREE.Vector3(), _v = new THREE.Vector3();
  function emit(kind, pos, vel, opts = {}) {
    const f = KINDS[kind]; if (!f) return;
    _p.set(pos.x, pos.y, pos.z); if (vel) _v.set(vel.x, vel.y, vel.z); else _v.set(0, 0, 0);
    f(_p, _v, opts.count || 1, opts.spread ?? 1, opts);
  }

  // ---------------------------------------------------------------- bursts for game events
  function burst(x, y, z, power, dirx = 0, dirz = 0, debris = 0) {
    const n = Math.round(6 + power * 7);
    for (let k = 0; k < n; k++) {
      const a = rnd() * 6.283, r = rnd();
      puff(x + Math.cos(a) * r, y + 0.2, z + Math.sin(a) * r, Math.cos(a) * (2 + power * 3 * rnd()) + dirx * 0.25, 0.8 + rnd() * 2.2, Math.sin(a) * (2 + power * 3 * rnd()) + dirz * 0.25,
        0.8, 3 + power * 2.2, 2.6 + rnd() * 2, 0.34, 0, 0.4, 0.31, 0.2, 0.7, 0.25, 1, 0.55);
    }
    KINDS.soil({ x, y: y + 0.3, z }, { x: dirx * 0.2, y: 0, z: dirz * 0.2 }, Math.round(4 + power * 6), 3 + power * 2.5, {});
    if (debris) KINDS.splinters({ x, y: y + 0.5, z }, { x: dirx * 0.3, y: 0, z: dirz * 0.3 }, Math.round(power * 6), 5 + power * 3, {});
  }
  const gy = (x, z) => terrainHeight(x, z);
  events.on('truckSlam', (e) => burst(e.pos.x, gy(e.pos.x, e.pos.z), e.pos.z, clamp(e.speed / 8, 0.5, 3), 0, 0, 0));
  events.on('crash', (e) => {
    const y = gy(e.x, e.z), pw = clamp(e.speed / 8, 0.4, 3), d = e.dir || [0, 0];
    burst(e.x, y + 0.6, e.z, pw, d[0], d[1], 1);
    if (e.speed > 7) KINDS.spark({ x: e.x, y: y + 0.8, z: e.z }, { x: 0, y: 1, z: 0 }, Math.round(8 + e.speed * 1.5), 5 + pw * 2, {});
  });
  events.on('probeDeploy', (p) => {
    const pos = p?.pos || p?.position || { x: p?.x ?? ctx.truck.pos.x, z: p?.z ?? ctx.truck.pos.z };
    burst(pos.x, gy(pos.x, pos.z), pos.z, 1.1, 0, 0, 0);
  });

  // ---------------------------------------------------------------- tyres, exhaust, ground streamers
  const truck = ctx.truck, acc = { stone: [0, 0, 0, 0], dust: [0, 0, 0, 0], drop: [0, 0, 0, 0], mist: [0, 0, 0, 0], clod: [0, 0, 0, 0], chaff: [0, 0, 0, 0], exh: 0, str: 0 };
  let prevThr = 0, burstT = 0;
  const WGT = [0.55, 0.55, 1, 1];

  function tyres(dt) {
    if (truck.state !== 'drive' || dt <= 0) return;
    const spd = truck.speed, sy = Math.sin(truck.yaw), cy = Math.cos(truck.yaw), bx = -sy, bz = cy;     // back vector
    const wet = smoothstep(0.52, 0.85, U.uWet.value), surf = truck.surface, road = surf === 'road';
    const field = surf === 'field', sx = cy, sz = sy;                                                       // right vector
    for (let i = 0; i < 4; i++) {
      const w = truck.wheels[i], wg = WGT[i]; if (w.contact === false) continue;
      const slip = clamp(w.slip), vb = truck.vel, gh = w.pos.y, side = (i & 1 ? 1 : -1);
      const fast = Math.max(spd - 1.5, 0);
      const mov = clamp(fast / 6);                                                                           // fade the effect in with speed
      // ---- dust plume
      const dryAmt = road ? 1 - wet : 1 - wet * 0.6;
      const dustRate = (fast * (road ? 1.0 : 0.6) * (0.6 + slip * 1.4) + slip * 14 * mov) * wg * dryAmt * (road ? 1 : 1.5);
      acc.dust[i] += dustRate * 1.25 * dt; let n = Math.floor(acc.dust[i]); acc.dust[i] -= n;
      while (n-- > 0) {
        const up = 1 + rnd() * 2.6, back = spd * 0.1 + 1 + rnd() * 1.5;
        const rr = road ? [0.56, 0.49, 0.39] : field ? [0.32, 0.23, 0.14] : [0.36, 0.27, 0.17];
        puff(w.pos.x + jit(0.3), gh + 0.15 + rnd() * 0.3, w.pos.z + jit(0.3), vb.x * 0.2 + bx * back + sx * side * rnd() * 1.5 + jit(0.8), up, vb.z * 0.2 + bz * back + sz * side * rnd() * 1.5 + jit(0.8),
          0.55 + rnd() * 0.5, 3 + spd * 0.09 + rnd() * 2.2, 3.4 + rnd() * 2.8, (road ? 0.25 : 0.27) * (0.65 + rnd() * 0.7), 0, rr[0], rr[1], rr[2], 0.7, 0.2, 1, 0.65);
      }
      // ---- loose stone flung off the tread: a low spray at a steady cruise, a fan when the wheels spin
      if (road || surf === 'ditch') {
        acc.stone[i] += (fast * 0.55 + slip * 34 * mov) * (1 - wet * 0.5) * wg * dt; n = Math.floor(acc.stone[i]); acc.stone[i] -= n;
        while (n-- > 0) {
          const k = spd * (0.3 + rnd() * 0.45) + slip * 6 * rnd(), g = 0.7 + rnd() * 0.5;
          streak(K_CLOD, w.pos.x + jit(0.16), gh + 0.1, w.pos.z + jit(0.16), vb.x * 0.55 + bx * k + sx * side * rnd() * 1.6 + jit(0.7), 1.2 + rnd() * rnd() * 5.5, vb.z * 0.55 + bz * k + sz * side * rnd() * 1.6 + jit(0.7),
            0.009 + rnd() * rnd() * 0.028, 0.7 + rnd() * 0.6, 0.42 * g, 0.36 * g, 0.28 * g, 1, 0.35);
        }
      }
      // ---- wet road: spray droplets, mist, mud clods
      if (wet > 0.05 && (road || surf === 'ditch')) {
        acc.drop[i] += fast * 4.2 * wet * wg * mov * dt; n = Math.floor(acc.drop[i]); acc.drop[i] -= n;
        while (n-- > 0) {
          const k = spd * (0.4 + rnd() * 0.5);
          streak(K_DROP, w.pos.x + jit(0.25), gh + 0.12, w.pos.z + jit(0.25), vb.x + bx * k + sx * side * rnd() * 3, 2 + rnd() * 4.5, vb.z + bz * k + sz * side * rnd() * 3,
            0.006 + rnd() * rnd() * 0.02, 0.45 + rnd() * 0.5, 0.9, 0.93, 1, 1);
        }
        acc.mist[i] += fast * 2.2 * wet * wg * dt; n = Math.floor(acc.mist[i]); acc.mist[i] -= n;
        while (n-- > 0) {
          puff(w.pos.x + jit(0.3), gh + 0.2, w.pos.z + jit(0.3), vb.x * (0.25 + rnd() * 0.4) + jit(1.2), 0.5 + rnd() * 2.2, vb.z * (0.25 + rnd() * 0.4) + jit(1.2),
            0.3 + rnd() * 0.5, 1.4 + rnd() * 2.4, 0.7 + rnd() * 1.1, 0.085, 2, 0.62, 0.64, 0.68, 1.2, 0.2, 1, 1);
        }
        acc.clod[i] += (fast * 0.12 + slip * 9) * wet * wg * dt; n = Math.floor(acc.clod[i]); acc.clod[i] -= n;
        while (n-- > 0) {
          const k = spd * (0.25 + rnd() * 0.4) + 2;
          streak(K_CLOD, w.pos.x + jit(0.2), gh + 0.15, w.pos.z + jit(0.2), vb.x * 0.3 + bx * k + jit(1.4), 2.5 + rnd() * 4, vb.z * 0.3 + bz * k + jit(1.4), 0.03 + rnd() * 0.05, 1 + rnd() * 0.6, 0.15, 0.1, 0.065, 1, 0.22);
        }
      }
      // ---- ditch and field: chaff and dirt
      if (!road) {
        acc.chaff[i] += fast * 0.9 * wg * mov * dt; n = Math.floor(acc.chaff[i]); acc.chaff[i] -= n;
        while (n-- > 0) {
          const k = spd * (0.12 + rnd() * 0.3);
          streak(K_STRAW, w.pos.x + jit(0.3), gh + 0.25, w.pos.z + jit(0.3), vb.x * 0.4 + bx * k + jit(1.8), 2.5 + rnd() * 4, vb.z * 0.4 + bz * k + jit(1.8), 0.006 + rnd() * 0.007, 1 + rnd() * 1.2,
            field ? 0.62 : 0.45, field ? 0.5 : 0.4, 0.19, rnd(), 0, -3, 1.2);
        }
      }
    }
  }

  function exhaust(dt) {
    if (truck.state !== 'drive' || dt <= 0) return;
    const sy = Math.sin(truck.yaw), cy = Math.cos(truck.yaw), thr = truck.throttle, rise = thr - prevThr; prevThr = thr;
    if (rise > 0.12 && burstT <= 0) burstT = 0.55 * (0.5 + thr * 0.5);
    burstT -= dt;
    if (truck.state === 'loft') { burstT = 0; return; }
    const rate = 4 + thr * 8 + (burstT > 0 ? 70 * clamp(burstT / 0.4) : 0), black = burstT > 0 ? 1 : 0.35;
    acc.exh += rate * dt; let n = Math.floor(acc.exh); acc.exh -= n;
    // tailpipe: right rear under the bumper, body (0.62, 0.42, 3.05)
    const lx = 0.62, lz = 3.05, ex = truck.pos.x + cy * lx - sy * lz, ez = truck.pos.z + sy * lx + cy * lz, ey = truck.pos.y + 0.42;
    while (n-- > 0) {
      const sz = 0.35 + rnd() * 0.25;
      puff(ex + jit(0.04), ey, ez + jit(0.04), truck.vel.x * 0.5 - sy * (0.6 + rnd()) + jit(0.3), 0.5 + rnd() * 0.5, truck.vel.z * 0.5 + cy * (0.6 + rnd()) + jit(0.3),
        sz * 0.5, sz * 3.4 + black * 0.6, 1.6 + rnd() * 1.4, (0.18 + black * 0.26) * (0.7 + rnd() * 0.5), 1, 0.06, 0.06, 0.065, 0.9, 0.5, 0, 0.1, 0.4);
    }
  }

  // Long sinuous dust-and-chaff streamers: a few heads wander on the local wind at ground level and shed puffs,
  // so each trail follows the actual streamline toward the vortex.
  const heads = Array.from({ length: 6 }, () => ({ on: false, x: 0, z: 0, age: 0, life: 0, ph: 0, rate: 0, acc: 0 }));
  let nextHead = 0, windNear = 0;
  function streamers(dt) {
    if (dt <= 0) return;
    const cam = ctx.camera.position, px = truck.pos.x, pz = truck.pos.z;
    storm.windAt(px, terrainHeight(px, pz) + 1.2, pz, _w); windNear = Math.hypot(_w.x, _w.z);
    const strength = smoothstep(7, 30, windNear) * (1 - 0.6 * clamp(U.uRain.value * 1.5));
    nextHead -= dt;
    if (strength > 0.02 && nextHead <= 0) {
      nextHead = (0.9 + rnd() * 1.2) / (0.3 + strength);
      const h = heads.find((q) => !q.on);
      if (h) {
        const wl = Math.max(windNear, 1), ux = _w.x / wl, uz = _w.z / wl, back = 40 + rnd() * 260, side = jit(170);
        h.on = true; h.x = px - ux * back - uz * side; h.z = pz - uz * back + ux * side; h.age = 0; h.life = 3 + rnd() * 4; h.ph = rnd() * 6.283; h.rate = 10 + rnd() * 12; h.acc = 0;
        if (Math.hypot(h.x - cam.x, h.z - cam.z) < 14) h.on = false;
      }
    }
    for (const h of heads) {
      if (!h.on) continue;
      h.age += dt; if (h.age > h.life) { h.on = false; continue; }
      const y0 = terrainHeight(h.x, h.z); storm.windAt(h.x, y0 + 0.8, h.z, _w);
      const sp = Math.hypot(_w.x, _w.z) + 1e-3, nx = -_w.z / sp, nz = _w.x / sp, sw = Math.sin(h.age * 1.9 + h.ph) * sp * 0.35;
      h.x += (_w.x * 0.85 + nx * sw) * dt; h.z += (_w.z * 0.85 + nz * sw) * dt;
      const env = smoothstep(0, 0.6, h.age) * (1 - smoothstep(h.life - 1, h.life, h.age)), sc = smoothstep(7, 30, sp);
      h.acc += h.rate * env * sc * dt; let n = Math.floor(h.acc); h.acc -= n;
      while (n-- > 0) {
        const sz = 1.3 + rnd() * 2.2;
        puff(h.x + jit(1.5), terrainHeight(h.x, h.z) + 0.3 + rnd() * 1.2, h.z + jit(1.5), _w.x * 0.8, 0.2 + rnd() * 0.5, _w.z * 0.8, sz * 0.6, sz * 2.4, 2.8 + rnd() * 2, 0.16 * (0.5 + sc * 0.5), 0, 0.4, 0.31, 0.2, 1.4, 0.1, 1, 0.9, 0.6);
        if (rnd() < 0.3) streak(K_STRAW, h.x + jit(2), terrainHeight(h.x, h.z) + 0.3 + rnd() * 1.5, h.z + jit(2), _w.x * 0.9, 1 + rnd() * 2, _w.z * 0.9, 0.007, 1.8 + rnd(), 0.66, 0.47, 0.17, rnd(), 0, -1, 1.4);
      }
    }
  }

  // Close to the vortex the air itself is dirt: torn sheets of it stream past the truck, between it and the camera.
  let sheetAcc = 0;
  function sheets(dt) {
    const cam = ctx.camera.position, t = truck.pos; storm.windAt(t.x, t.y + 1, t.z, _w);
    const sp = Math.hypot(_w.x, _w.z), k = smoothstep(38, 75, sp); if (k < 0.02 || dt <= 0) return;
    sheetAcc += 34 * k * dt; let n = Math.floor(sheetAcc); sheetAcc -= n;
    const ux = _w.x / sp, uz = _w.z / sp;
    while (n-- > 0) {
      const f = rnd() * 1.25 - 0.25, side = jit(13), back = 14 + rnd() * 16, sz = 3 + rnd() * 4; // f: 0 at the camera, 1 at the truck
      const x = cam.x + (t.x - cam.x) * f - ux * back - uz * side, z = cam.z + (t.z - cam.z) * f - uz * back + ux * side, y = Math.max(terrainHeight(x, z) + 0.8, cam.y + (t.y - cam.y) * f + jit(5));
      puff(x, y, z, _w.x * 0.8, 1 + rnd() * 3, _w.z * 0.8, sz, sz * 2.6, 1 + rnd() * 0.9, (0.22 + rnd() * 0.3) * k, 0, 0.46, 0.38, 0.27, 1.2, 0.05, 0, 0.9, 0.2);
    }
  }

  // ---------------------------------------------------------------- update
  const cnt = new Uint16Array(4097), order = new Uint16Array(MAXP), key = new Uint16Array(MAXP);
  let liveP = 0, liveS = 0;
  const camFwd = new THREE.Vector3();

  function stepPuffs(dt) {
    const stag = frame % 3, gst = frame % 4, cam = ctx.camera.position;
    let n = 0;
    for (let i = 0; i < MAXP; i++) {
      const o = i * PST, life = P[o + LIFE]; if (life <= 0) continue;
      const age = P[o + AGE] += dt; if (age >= life) { P[o + LIFE] = 0; continue; }
      if (P[o + WC] > 0 && (i % 3) === stag) { storm.windAt(P[o + X], P[o + Y], P[o + Z], _w); P[o + WX] = _w.x; P[o + WY] = _w.y * 0.3; P[o + WZ] = _w.z; }
      const k = 1 - Math.exp(-P[o + WC] * dt), dr = Math.exp(-P[o + DRAG] * dt);
      P[o + VX] += (P[o + WX] - P[o + VX]) * k; P[o + VZ] += (P[o + WZ] - P[o + VZ]) * k; P[o + VY] += (P[o + WY] - P[o + VY]) * k * 0.5 + P[o + GR] * dt;
      P[o + VX] *= dr; P[o + VY] *= dr; P[o + VZ] *= dr;
      P[o + X] += P[o + VX] * dt; P[o + Y] += P[o + VY] * dt; P[o + Z] += P[o + VZ] * dt; P[o + ROT] += P[o + ROTV] * dt;
      if ((i % 4) === gst) P[o + GH] = terrainHeight(P[o + X], P[o + Z]);
      if (P[o + GND] && P[o + Y] < P[o + GH] + 0.15) { P[o + Y] = P[o + GH] + 0.15; if (P[o + VY] < 0) P[o + VY] *= -0.2; }
      n++;
    }
    liveP = n;
    // counting sort by view depth (far first); sqrt-spaced buckets keep precision near the camera
    camFwd.set(0, 0, -1).applyQuaternion(ctx.camera.quaternion);
    cnt.fill(0); let m = 0;
    for (let i = 0; i < MAXP; i++) {
      const o = i * PST; if (P[o + LIFE] <= 0) continue;
      const d = (P[o + X] - cam.x) * camFwd.x + (P[o + Y] - cam.y) * camFwd.y + (P[o + Z] - cam.z) * camFwd.z;
      const b = Math.min(4095, Math.floor(Math.sqrt(Math.max(d, 0) / 1800) * 4095)); key[m] = b; order[m] = i; cnt[b + 1]++; m++;
    }
    // far first: bucket index descending
    let a = 0; const start = new Int32Array(4097); for (let b = 4095; b >= 0; b--) { start[b] = a; a += cnt[b + 1]; }
    const ap = pAP.array, aq = pAQ.array, ac = pAC.array; let w = 0;
    const out = new Uint16Array(m); for (let j = 0; j < m; j++) out[start[key[j]]++] = order[j];
    for (let j = 0; j < m && w < limP; j++, w++) {
      const i = out[j], o = i * PST, t = P[o + AGE] / P[o + LIFE], g = Math.pow(t, 0.62); // bursts open, then hangs
      const size = P[o + S0] + (P[o + S1] - P[o + S0]) * g, env = smoothstep(0, 0.07, P[o + AGE]) * (1 - smoothstep(0.12, 1, t));
      const b = w * 4; ap[b] = P[o + X]; ap[b + 1] = P[o + Y]; ap[b + 2] = P[o + Z]; ap[b + 3] = size;
      aq[b] = P[o + ROT]; aq[b + 1] = P[o + ATL]; aq[b + 2] = P[o + AL] * env; aq[b + 3] = P[o + TYPE];
      ac[b] = P[o + CR]; ac[b + 1] = P[o + CG]; ac[b + 2] = P[o + CB]; ac[b + 3] = 0;
    }
    pGeo.instanceCount = w;
    for (const at of [pAP, pAQ, pAC]) { at.clearUpdateRanges(); at.addUpdateRange(0, w * 4); at.needsUpdate = true; }
  }

  function stepStreaks(dt) {
    const stag = frame % 3, gst = frame % 2, sp = sAP.array, sv = sAV.array, sc = sAC.array; let w = 0;
    for (let i = 0; i < MAXS; i++) {
      const o = i * SST, life = S[o + sLIFE]; if (life <= 0) continue;
      const age = S[o + sAGE] += dt; if (age >= life) { S[o + sLIFE] = 0; continue; }
      if (S[o + sWC] > 0 && (i % 3) === stag) { storm.windAt(S[o + sX], S[o + sY], S[o + sZ], _w); S[o + sWX] = _w.x; S[o + sWY] = _w.y * 0.4; S[o + sWZ] = _w.z; }
      const kind = S[o + sKIND], k = 1 - Math.exp(-S[o + sWC] * dt);
      S[o + sVX] += (S[o + sWX] - S[o + sVX]) * k; S[o + sVZ] += (S[o + sWZ] - S[o + sVZ]) * k; S[o + sVY] += (S[o + sWY] - S[o + sVY]) * k + S[o + sGR] * dt;
      S[o + sX] += S[o + sVX] * dt; S[o + sY] += S[o + sVY] * dt; S[o + sZ] += S[o + sVZ] * dt;
      if ((i % 2) === gst) S[o + sGH] = terrainHeight(S[o + sX], S[o + sZ]);
      if (S[o + sY] < S[o + sGH] + 0.02) {
        const bn = S[o + sBOUNCE];
        if (bn > 0 && S[o + sVY] < 0) { S[o + sY] = S[o + sGH] + 0.02; S[o + sVY] *= -bn; S[o + sVX] *= 0.7; S[o + sVZ] *= 0.7; if (Math.abs(S[o + sVY]) < 0.6) S[o + sVY] = 0; }
        else if (kind === K_DROP || kind === K_STRAW || kind === K_SPLINT) { S[o + sLIFE] = 0; continue; }
      }
      if (w >= limS) continue;
      const t = age / life, b = w * 4; w++;
      sp[b] = S[o + sX]; sp[b + 1] = S[o + sY]; sp[b + 2] = S[o + sZ]; sp[b + 3] = S[o + sW];
      sv[b] = S[o + sVX]; sv[b + 1] = S[o + sVY]; sv[b + 2] = S[o + sVZ]; sv[b + 3] = kind;
      sc[b] = S[o + sCR]; sc[b + 1] = S[o + sCG]; sc[b + 2] = S[o + sCB];
      sc[b + 3] = kind === K_SPARK ? S[o + sA] * (1 - smoothstep(0.4, 1, t)) : kind === K_STRAW ? S[o + sA] : 1;
    }
    liveS = w; sGeo.instanceCount = w;
    for (const at of [sAP, sAV, sAC]) { at.clearUpdateRanges(); at.addUpdateRange(0, w * 4); at.needsUpdate = true; }
  }

    const self = {
    emit,
    stats: () => ({ puffs: liveP, streaks: liveS }),
    reset() { P.fill(0); S.fill(0); headP = headS = 0; heads.forEach((h) => { h.on = false; }); burstT = 0; resetFxCommon(); },
    setQuality(q) {
      limP = Math.round(q.particles * 2.6); limS = Math.round(q.particles * 3.4); limF = Math.round(q.particles * 4.2); fGeo.instanceCount = Math.min(limF, MAXF);
    },
    update(dt) {
      frame++;
      const cam = ctx.camera.position;
      updateFxCommon(ctx, dt, terrainHeight);
      const gg = terrainHeight(cam.x, cam.z), wc = FXU.uWindCam.value;
      fleckU.uGroundY.value = gg;
      fleckU.uDensity.value = (0.05 + 0.95 * smoothstep(5, 30, Math.hypot(wc.x, wc.z))) * (limF / MAXF) * (1 - clamp(U.uRain.value * 3.5));
      if (dt > 0) { tyres(dt); exhaust(dt); streamers(dt); sheets(dt); stepPuffs(dt); stepStreaks(dt); }
    },
  };
  return self;
}

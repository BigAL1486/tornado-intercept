// Windshield: refracting glass with simulated water, wipers that really clear it, dirt, and impact damage.
// Water lives in a small ping-pong target in glass space (metres): R = bead height, G = runner/trail height,
// B = water landed since the blade last came by (0..1), A = mud. Runners are simulated on the CPU and stamped in as
// sprites. The fine spray between the beads is far too much to simulate: the glass shader scatters it, drop by drop, from B.
import * as THREE from 'three';
import { blit, fsMaterial } from '../render/bake.js';
import { GLSL_COMMON, GLSL_DEPTH, GLSL_NOISE, withCommon, patchStandard } from '../shaders/common.js';
import { clamp, damp, lerp, noise1, smoothstep, makeRng } from '../core/math.js';

const GL = 0.894, RX = 0.83, RS = 0.90;          // slope length of the glass; half width and height of the water map
const DEG = Math.PI / 180, V3 = THREE.Vector3;
const WIPERS = [
  { px: -0.60, ps: -0.06, L: 0.50, b: 0.56, park: 2 * DEG, top: 96 * DEG },
  { px: 0.10, ps: -0.06, L: 0.45, b: 0.48, park: 2 * DEG, top: 100 * DEG },
];
const N_RUN = 150, N_NEW = 72, N_IMP = 10;

/** Point on the glass for metric glass coordinates (x across, s up the slope). */
export function glassPoint(x, s, out) {
  const v = s / GL, hw = lerp(0.80, 0.67, clamp(v)), u = clamp(x / hw, -1.2, 1.2);
  return out.set(x, 1.32 + 0.58 * v, -1.0 + 0.68 * v - 0.07 * (1 - u * u));
}
const _a = new V3(), _b = new V3(), _c = new V3(), _n = new V3(), _x = new V3(), _y = new V3(), _m = new THREE.Matrix4(), _g1 = new V3(), _g2 = new V3(), _g3 = new V3();
function glassNormal(x, s, out) { glassPoint(x - 0.01, s, _g1); glassPoint(x + 0.01, s, _g2); _g2.sub(_g1); glassPoint(x, s - 0.01, _g1); glassPoint(x, s + 0.01, _g3); _g3.sub(_g1); return out.crossVectors(_g3, _g2).normalize(); }

const GLSL_WIPE = /* glsl */`
uniform vec4 uWip[2], uWipS[2], uWipF[2];   // pivot x,s  r0 r1 | park, top, current, angle covered while the shutter is open | phase, period, rest, stroke
// Seconds since blade i last crossed this angle, and the number of that pass
vec2 lastPass(int i, float th){ vec4 f=uWipF[i]; float a=clamp((th-uWipS[i].x)/(uWipS[i].y-uWipS[i].x),0.,1.), c=acos(1.-2.*a)*.159155;
  return f.x>=1.-c?vec2((f.x-1.+c)*f.y,2.*f.w+1.):f.x>=c?vec2((f.x-c)*f.y,2.*f.w):vec2((f.x+c)*f.y+f.z,2.*f.w-1.); }
float sweep(vec2 g, int i, out float r, out float th){ vec2 d=g-uWip[i].xy; r=length(d); th=atan(d.y,d.x); float e=.014/max(r,.08);
  // the blade never leaves a ruled edge: the film gives way in streaks a few millimetres to a few centimetres long, drawn along the arc
  float rn=r+(vnoise(vec2(th*r*38.,float(i)*4.1+r*20.))-.5)*.030+(vnoise(vec2(th*r*190.,float(i)*8.7))-.5)*.010;
  return smoothstep(uWip[i].z-.014,uWip[i].z+.012,rn)*(1.-smoothstep(uWip[i].w-.016,uWip[i].w+.016,rn))*smoothstep(uWipS[i].x-e*1.6,uWipS[i].x-e*.6,th)*(1.-smoothstep(uWipS[i].y+e*.6,uWipS[i].y+e*1.6,th)); }
`;

export function createWindshield(ctx, cab, root, dashTex) {
  const { U, renderer, truck } = ctx, rng = makeRng(77);

  // ---------------------------------------------------------------- water map
  const SW = 2048, SH = Math.round(SW * RS / (2 * RX));
  const mk = () => { const t = new THREE.WebGLRenderTarget(SW, SH, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }); t.texture.wrapS = t.texture.wrapT = THREE.ClampToEdgeWrapping; return t; };
  const wet = [mk(), mk()]; let wi = 0;
  const wipU = { uWip: { value: WIPERS.map((w) => new THREE.Vector4(w.px, w.ps, w.L - w.b / 2, w.L + w.b / 2)) }, uWipS: { value: WIPERS.map((w) => new THREE.Vector4(w.park, w.top, w.park, 0)) }, uWipF: { value: WIPERS.map(() => new THREE.Vector4(0, 1, 99, 0)) } };
  const simMat = fsMaterial(/* glsl */`precision highp float; in vec2 vUv; out vec4 o;
    ${GLSL_NOISE}
    uniform sampler2D tPrev; uniform vec4 uWip[2], uWipA[2], uEnv; uniform vec2 uLand;   // uWipA: previous angle, angle, contact, ridge height | uEnv: dt, rain, bead evaporation, t | uLand: spray landing, spray drying (1/s)
    void main(){
      vec4 p=texture(tPrev,vUv); vec2 g=vec2(vUv.x*${(2 * RX).toFixed(3)}-${RX.toFixed(3)},vUv.y*${RS.toFixed(3)}), fc=gl_FragCoord.xy; float dt=uEnv.x;
      float hn=vnoise(fc*.19)*.62+vnoise(fc*.071+31.)*.38;
      // beads shrink as they dry, and in steady rain the crowded ones run together and leave
      p.r=max(0.,p.r-dt*uEnv.z*(.4+1.2*hn))*exp(-dt*uEnv.y*.30);
      // a fresh trail is a sheet that drains in a moment; what stays are beads where the glass holds water
      float hold=smoothstep(.55,.66,hn), thick=smoothstep(.00015,.0007,p.g);
      p.g=max(0.,p.g-dt*mix(mix(.0024,.00004+uEnv.z,hold),.0080,thick))*exp(-dt*mix(13.,.15,hold*(1.-thick)));
      // a runner swallows the drops in its path
      p.r*=1.-.9*thick; p.b*=1.-.55*thick;
      p.b=clamp(p.b+dt*(uLand.x*(.4+1.2*hash12(fc+uEnv.w*61.))-uLand.y),0.,1.);
      for(int i=0;i<2;i++){
        vec2 d=g-uWip[i].xy; float r=length(d), th=atan(d.y,d.x), e=.007/max(r,.08);
        float a0=min(uWipA[i].x,uWipA[i].y), a1=max(uWipA[i].x,uWipA[i].y), inA=step(a0-e,th)*step(th,a1+e), inR=step(uWip[i].z,r)*step(r,uWip[i].w);
        if(inA*inR>.5){
          // a worn or lifting blade leaves arcs of water at fixed radii
          float q=vnoise(vec2(r*430.,float(i)*7.3))*.7+vnoise(vec2(r*90.,float(i)*3.1+floor(uEnv.w*.7)))*.3, cut=mix(.42,.80,uWipA[i].z);
          float eff=1.-smoothstep(cut-.03,cut+.03,q);
          float moist=clamp(uEnv.y*5.+(p.r+p.g)*1800.+p.b,0.,1.);
          p.r*=1.-eff; p.g*=1.-eff*.985; p.b*=1.-eff; p.a*=1.-.6*eff*moist;
        }
        // what the blade pushes ahead of it, and the bank it leaves past its tip and at its heel
        float dir=sign(uWipA[i].y-uWipA[i].x), lead=(th-uWipA[i].y)*dir;
        float ridge=inR*smoothstep(e*.6,e*1.,lead)*(1.-smoothstep(e*1.2,e*2.,lead)), rn=vnoise(vec2(r*70.,uEnv.w*3.+float(i)*5.));
        p.g=max(p.g,ridge*uWipA[i].w*(.15+1.3*rn*rn));
        float bank=inA*max(smoothstep(-.001,.0015,r-uWip[i].w)*(1.-smoothstep(.0025,.0065,r-uWip[i].w)),.6*smoothstep(-.004,-.0015,r-uWip[i].z)*(1.-smoothstep(-.001,.001,r-uWip[i].z)));
        p.g=max(p.g,bank*uWipA[i].w*(.2+1.3*vnoise(vec2(th*r*110.,floor(uEnv.w*1.3)+float(i)*9.)))*abs(sign(uWipA[i].y-uWipA[i].x)));
      }
      o=p;
    }`, { tPrev: { value: null }, uWip: wipU.uWip, uWipA: { value: [new THREE.Vector4(), new THREE.Vector4()] }, uEnv: { value: new THREE.Vector4() }, uLand: { value: new THREE.Vector2() } });

  // sprites stamped into the map: x, s, radius, kind (0 bead, 1 runner, 2 mud) | seed, height scale, irregularity, -
  const NI = N_RUN + N_NEW, iA = new THREE.InstancedBufferAttribute(new Float32Array(NI * 4), 4), iB = new THREE.InstancedBufferAttribute(new Float32Array(NI * 4), 4);
  iA.setUsage(THREE.DynamicDrawUsage); iB.setUsage(THREE.DynamicDrawUsage);
  const sg = new THREE.InstancedBufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); sg.setAttribute('iA', iA); sg.setAttribute('iB', iB); sg.instanceCount = 0;
  const stamp = new THREE.Mesh(sg, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    vertexShader: /* glsl */`in vec4 iA, iB; out vec2 vP; out vec4 vA, vB;
      void main(){ vP=position.xy*1.3; vA=iA; vB=iB; vec2 g=iA.xy+vP*iA.z; gl_Position=vec4(g.x/${RX.toFixed(3)},g.y/${RS.toFixed(3)}*2.-1.,0.,1.); }`,
    fragmentShader: /* glsl */`precision highp float; in vec2 vP; in vec4 vA, vB; out vec4 o;
      void main(){ float a=atan(vP.y,vP.x), rr=length(vP)*(1.+vB.z*(.11*sin(a*2.+vB.x*40.)+.07*sin(a*3.+vB.x*91.)+.03*sin(a*5.+vB.x*17.)));
        float h=.5*max(0.,1.-rr*rr); if(h<=0.) discard;   // a shallow cap: water wets glass, it does not stand on it as a ball
        o=vA.w<.5?vec4(h*vA.z*vB.y,0.,0.,0.):vA.w<1.5?vec4(0.,h*vA.z*vB.y,0.,0.):vec4(0.,0.,0.,smoothstep(0.,.3,h)*vB.y); }`,
  }));
  stamp.frustumCulled = false; const stampScene = new THREE.Scene(); stampScene.add(stamp); const stampCam = new THREE.Camera();

  // ---------------------------------------------------------------- glass mesh
  const NXg = 36, NYg = 18, pos = [], nor = [], ag = [], idx = [];
  for (let j = 0; j <= NYg; j++) for (let i = 0; i <= NXg; i++) {
    const s = lerp(-0.03, GL + 0.02, j / NYg), hw = lerp(0.80, 0.67, clamp(s / GL)) + 0.03, x = lerp(-hw, hw, i / NXg);
    glassPoint(x, s, _a); pos.push(_a.x, _a.y, _a.z); glassNormal(x, s, _n); nor.push(_n.x, _n.y, _n.z); ag.push(x, s);
  }
  for (let j = 0; j < NYg; j++) for (let i = 0; i < NXg; i++) { const a = j * (NXg + 1) + i, b = a + NXg + 1; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); gg.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); gg.setAttribute('aG', new THREE.Float32BufferAttribute(ag, 2)); gg.setIndex(idx);

  const imp = Array.from({ length: N_IMP }, () => new THREE.Vector4(0, 0, 0, 0));
  // A small mipmapped copy of the view outside, with the cab, the wipers and everything else nearer than the hood left out
  // (alpha = share of the texel that is outside). It is what the drops image, out of focus.
  const envRT = new THREE.WebGLRenderTarget(512, 288, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const envMat = fsMaterial(/* glsl */`precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D uSceneColor; uniform vec2 uNearFar, uRes;
    ${GLSL_DEPTH}
    void main(){ vec4 a=vec4(0.); for(int k=0;k<4;k++){ vec2 u=vUv+(vec2(k&1,k>>1)-.5)*vec2(1./1024.,1./576.); a+=vec4(min(texture(uSceneColor,u).rgb,vec3(60.)),1.)*step(1.3,sceneViewZ(u)); } o=a*.25; }`,
    { uSceneColor: U.uSceneColor, uSceneDepth: U.uSceneDepth, uNearFar: U.uNearFar, uRes: U.uRes });
  const gU = withCommon(U, { ...cab.uniforms, ...wipU, tEnv: { value: envRT.texture }, uAir: { value: new THREE.Vector3(0, 1, 0) }, tWet: { value: wet[0].texture }, tDash: { value: dashTex }, uImp: { value: imp }, uImpN: { value: 0 }, uShatter: { value: 0 },
    uGl: { value: new THREE.Vector4(1, 3.4, 0, 0) }, uFlow: { value: new THREE.Vector4() } });   // uGl: dust, strength of the dash's reflection | uFlow: sheet drift x,s, sheet strength, rain
  const glassMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, uniforms: gU, depthTest: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: /* glsl */`in vec2 aG; out vec2 vG; out vec3 vW, vPb, vNb;
      void main(){ vG=aG; vPb=position; vNb=normal; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: /* glsl */`precision highp float;
      ${GLSL_COMMON} ${GLSL_DEPTH} ${cab.glsl} ${GLSL_WIPE}
      uniform sampler2D uSceneColor, tWet, tDash, tEnv; uniform vec3 uAir; uniform vec4 uImp[${N_IMP}], uGl, uFlow; uniform float uImpN, uShatter;
      in vec2 vG; in vec3 vW, vPb, vNb; out vec4 o;
      const mat2 R1=mat2(.829,.559,-.559,.829), R2=mat2(.454,-.891,.891,.454);   // each layer of drops on a grid of its own bearing
      float gz;
      // What touches the glass (the blades) is not shifted by the water on it, and what stands inside is not behind it at all.
      vec3 scene(vec2 uv, vec2 base){ uv=clamp(uv,vec2(.002),vec2(.998)); if(sceneViewZ(uv)<gz+.13) uv=base; return min(texture(uSceneColor,uv).rgb,vec3(300.)); }
      vec4 hash42(vec2 p){ vec4 q=fract(vec4(p.xyxy)*vec4(.1031,.1030,.0973,.1099)); q+=dot(q,q.wzxy+33.33); return fract((q.xxyz+q.yzzw)*q.zywx); }
      // A drop is a lens a few millimetres across: it shows the whole view upside down, ground on top and sky below.
      vec3 lens(vec2 uv, vec2 sl, float lod){ uv=clamp(uv+sl*vec2(uRes.y/uRes.x,1.)*.44,vec2(.02),vec2(.98)); vec4 e=textureLod(tEnv,uv,lod)+textureLod(tEnv,uv,lod+2.5)*.03+1e-4*vec4(.2,.2,.2,1.); return e.rgb/e.a; }
      // One layer of fine drops, at most one to a cell, each waiting for its own share of water. xy = slope, z = cover.
      // The eye is on the road, so every drop is spread over a disc (soft, metres) and pales as it spreads.
      vec3 spray(vec2 g, float cell, float W, float seed, float soft, vec2 ax){
        vec2 p=g/cell, i=floor(p); vec4 h=hash42(i+seed*7.31); float grow=clamp((W-h.w*1.5)*5.,0.,1.); if(grow<=0.) return vec3(0.);
        float r=(.09+.31*h.z*h.z)*(.55+.45*grow), R=min(sqrt(r*r+soft*soft/(cell*cell)),.5);
        vec2 d=p-i-.5-(h.xy-.5)*(1.-2.*R); d-=ax*dot(d,ax)*uAir.z*.45; d/=R; float q=dot(d,d); if(q>=1.) return vec3(0.);
        return vec3(-d*(r/R),(1.-q*q)*min(1.,1.5*r*r/(R*R))); }
      // The blade while the shutter is open: average what is just outside the glass along its path, and lay it over the still background.
      vec3 bladeBlur(vec2 uv, vec2 mv, vec3 c0){ vec3 a=vec3(0.), b=vec3(0.); float n=0., m=0., j=hash12(gl_FragCoord.xy+uFrame*3.1)-.5; bool on=sceneViewZ(uv)<gz+.13;
        for(int k=0;k<8;k++){ vec2 u=clamp(uv+mv*((float(k)+.5+j*.9)*.125-.5),vec2(.001),vec2(.999)); float z=sceneViewZ(u), w=step(z,gz+.13)*step(gz-.03,z), v=step(gz+.13,z); vec3 c=min(texture(uSceneColor,u).rgb,vec3(300.)); a+=c*w; n+=w; b+=c*v; m+=v; }
        if(n<.5) return c0; vec3 bg=on?(m>.5?b/m:c0):c0; return mix(bg,a/n,n/max(n+m,1.)); }
      // One impact: wandering radial fractures, broken rings spanning ray to ray, crushed centre. xy = facet refraction, z = crack line, w = crush.
      vec4 crack(vec2 g, vec4 im){
        vec2 d=g-im.xy; float R=im.z, r=length(d); if(r>R*1.12||R<=0.) return vec4(0.);
        float seed=im.w, small=1.-smoothstep(.02,.09,R), n=floor(mix(mix(8.,17.,hash11(seed*3.7))*clamp(.55+R*4.,.55,1.2),mix(3.,6.,hash11(seed*3.7)),small));   // a stone chip has a few ragged cracks, not a starburst
        float sec=atan(d.y,d.x)/6.2832*n+hash11(seed)*7.;
        // fractures run nearly straight and kink now and then: a few millimetres of sideways wander, whatever the radius
        sec+=(.011*(vnoise(vec2(r*26.,seed*9.))-.5)+.0022*(vnoise(vec2(r*150.,seed*5.))-.5))*n/(6.2832*max(r,.012));
        float id=floor(sec), f=fract(sec);
        float pA=.5+(hash11(id*1.31+seed*17.)-.5)*.6, lenA=R*mix(.3,1.1,hash11(id*2.17+seed*5.));
        { float h=hash11(id*2.17+seed*5.); lenA=mix(lenA,R*mix(.08,1.15,h*h*h),small); }
        float w=(.0007+.0005*hash11(id+seed))*mix(.32,1.,smoothstep(.012,.09,R))*mix(1.,.3+.7*(1.-clamp(r/max(lenA,1e-4),0.,1.)),small);
        float lat=abs(f-pA)/n*6.2832*r;
        float ray=(1.-smoothstep(w*.5,w*1.7,lat))*step(r,lenA)*smoothstep(0.,.003,r);
        // the cell between this ray and the next one round
        float cell=f<pA?id-1.:id; float p0=.5+(hash11(cell*1.31+seed*17.)-.5)*.6, p1=.5+(hash11((cell+1.)*1.31+seed*17.)-.5)*.6;
        float span=1.+p1-p0, t=(sec-(cell+p0))/span, hf=span/n*3.14159;
        float rc=r*cos((t-.5)*2.*hf)/max(cos(hf),.2);
        float lenC=R*min(mix(.3,1.1,hash11(cell*2.17+seed*5.)),mix(.3,1.1,hash11((cell+1.)*2.17+seed*5.)));
        float ring=0., band=0.;
        for(int k=0;k<3;k++){ float fk=float(k), rr=R*(.12+.27*fk+.2*hash11(cell*7.3+fk*3.1+seed));
          ring=max(ring,(1.-smoothstep(w*.5,w*1.6,abs(rc-rr)))*step(.38,hash11(cell*5.1+fk+seed*2.))*step(rr,lenC)); band+=step(rr,rc); }
        float cr=(R*.13+min(.004,R*.12))*(1.+small*(.3+.6*vnoise(vec2(atan(d.y,d.x)*2.4+seed,seed))));
        float crush=smoothstep(cr,R*.02,r)*(.55+.45*vnoise(g*1300.+seed));
        vec2 fo=(hash22(vec2(cell+seed*3.,band+seed))-.5)*.02*smoothstep(R*1.05,R*.15,r);
        return vec4(fo,max(ray,ring*smoothstep(.025,.06,R)),crush);
      }
      // Crazed sheet after a roll: Voronoi shards. x = edge, yz = shard tilt
      vec3 shards(vec2 g, float sc){ vec2 p=g*sc, i=floor(p), f=fract(p); float a=9., b=9.; vec2 c=vec2(0.);
        for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){ vec2 q=vec2(x,y), h=hash22(i+q); float d=length(q+h-f); if(d<a){ b=a; a=d; c=i+q; } else if(d<b) b=d; }
        return vec3(1.-smoothstep(0.,.07,b-a),hash22(c+3.7)-.5); }
      void main(){
        vec2 suv=gl_FragCoord.xy/uRes; gz=viewDist(gl_FragCoord.z);
        vec3 nb=normalize(vNb); vec3 vb=normalize(vPb-uCamB), vw=uCabRot*vb; if(dot(nb,vb)>0.) nb=-nb;   // nb faces the eye
        float asp=uRes.y/uRes.x, sv=vG.y/${GL.toFixed(3)};
        // ---- where the blades reach, and what they have just done there
        float r0, r1, t0, t1, s0=sweep(vG,0,r0,t0), s1=sweep(vG,1,r1,t1), swept=max(s0,s1);
        vec2 l0=s0>.01?lastPass(0,t0):vec2(99.,0.), l1=s1>.01?lastPass(1,t1):vec2(99.,0.); bool second=l1.x<l0.x; vec2 lp=second?l1:l0;
        float rr=second?r1:r0, rainy=clamp(uFlow.w*4.,0.,1.), film=swept*rainy*exp(-lp.x*3.2);
        vec2 rad=normalize(vG-(second?uWip[1].xy:uWip[0].xy)+1e-5);
        // ---- water. The glass never wets evenly: a small fixed wander of the lookup takes the circles out of the drops
        vec2 wg=vG+(vec2(vnoise(vG*270.),vnoise(vG*270.+41.))-.5)*.0021;
        vec2 wuv=vec2((wg.x+${RX.toFixed(3)})/${(2 * RX).toFixed(3)},wg.y/${RS.toFixed(3)}), px=2./vec2(${SW}.,${SH}.);
        vec4 w0=texture(tWet,wuv);
        vec4 wl=texture(tWet,wuv-vec2(px.x,0.)), wr=texture(tWet,wuv+vec2(px.x,0.)), wd=texture(tWet,wuv-vec2(0.,px.y)), wu=texture(tWet,wuv+vec2(0.,px.y));
        float hl=wl.r+wl.g, hr=wr.r+wr.g, hd=wd.r+wd.g, hu=wu.r+wu.g, h=((w0.r+w0.g)*2.+hl+hr+hd+hu)/6., mud=w0.a;
        vec2 slope=vec2(hr-hl,hu-hd)/(2.*px*vec2(${(2 * RX).toFixed(3)},${RS.toFixed(3)}));
        float sl=length(slope); slope*=min(1.,1.1/max(sl,1e-4)); sl=min(sl,1.1);
        float bead=smoothstep(.00004,.00042,h), drop=bead;
        // spray, thicker in some places than others, scattered afresh by every pass
        float W=w0.b*(.45+1.1*vnoise(vG*21.+lp.y*3.7)), seed=swept>.5?mod(lp.y,61.):0.;
        if(W>.004&&bead<.98){ vec3 a=spray(vG,.0036,W,seed,.0010,uAir.xy), b=spray(R1*vG,.0066,W,seed+3.,.0011,R1*uAir.xy), c=spray(R2*vG,.0125,W*.9,seed+5.,.0012,R2*uAir.xy); b.xy=b.xy*R1; c.xy=c.xy*R2;
          vec3 f=c.z>b.z?c:b; f=f.z>a.z?f:a; slope=mix(f.xy,slope,bead); drop=max(bead,f.z*.9); }
        // ---- damage
        float arcs=0.;
        if(swept>.01){ arcs=s0*(vnoise(vec2(r0*260.,1.))*.6+vnoise(vec2(r0*900.,2.))*.4)+s1*(vnoise(vec2(r1*260.,5.))*.6+vnoise(vec2(r1*900.,6.))*.4);
        arcs=arcs*arcs*arcs; if(arcs>.004) arcs*=smoothstep(.3,.8,fbm2(vG*vec2(4.,7.))); }
        vec4 ck=vec4(0.);
        for(int i=0;i<${N_IMP};i++){ if(float(i)>=uImpN) break; vec4 c=crack(vG,uImp[i]); ck.xy+=c.xy; ck.zw=max(ck.zw,c.zw); }
        float web=0.;
        if(uShatter>.001){ vec3 a=shards(vG+.004*vec2(vnoise(vG*40.),vnoise(vG*40.+9.)),26.), b=shards(vG,71.);
          float grow=smoothstep(0.,1.,uShatter*1.6-.6*vnoise(vG*2.3+4.));
          web=max(a.x,b.x*.75)*grow; ck.xy+=(a.yz*.045+b.yz*.022)*grow; ck.z=max(ck.z,web); ck.w=max(ck.w,grow*.16*vnoise(vG*600.)); }
        vec2 off=ck.xy;
        // ---- the scene through it all. Behind the blade the last of the water lies in fine rings that close up within half a second
        float ring=0.;
        if(film>.01){ float n0=vnoise(vec2(rr*170.,lp.y)), n1=vnoise(vec2(rr*170.+.4,lp.y)); ring=(vnoise(vec2(rr*520.,lp.y+3.))-.5)*film; off+=rad*(n1-n0)*film*.0024; }
        off.x*=asp; float nearZ=sceneViewZ(suv); if(nearZ>gz-.03&&nearZ<gz+.13) off=ck.xy*vec2(asp,1.);
        // in a downpour the glass runs with a rippling sheet until the blade next comes by
        float sheet=uFlow.z*smoothstep(.12,.75,w0.b)*(1.-.8*film)*smoothstep(.0,.09,mix(.80,.67,clamp(sv,0.,1.))-abs(vG.x)), blur=clamp(mud*.5+ck.w*2.+web*.3+film*.22,0.,1.);
        if(sheet>.01){ vec2 q=(vG+uFlow.xy)*vec2(13.,8.); float n0=fbm3o(q), nx=fbm3o(q+vec2(.3,0.)), ny=fbm3o(q+vec2(0.,.3));
          vec2 rip=vec2(nx-n0,ny-n0); off+=rip*vec2(asp,1.)*sheet*.050; blur=clamp(blur+sheet*(.6+2.*length(rip)),0.,1.); }
        vec3 col=scene(suv+off,suv);
        // ---- the moving blades smear along their arc
        for(int i=0;i<2;i++){ float ri=i==0?r0:r1, dt=abs((i==0?t0:t1)-uWipS[i].z)*ri, wv=uWipS[i].w; if(abs(wv)*ri>.002&&ri<uWip[i].w+.03&&dt<.05+abs(wv)*ri){
          vec2 dir=vG-uWip[i].xy; mat2 J=mat2(dFdx(vG),dFdy(vG)); float D=J[0].x*J[1].y-J[1].x*J[0].y; if(abs(D)>1e-12){ vec2 q=vec2(-dir.y,dir.x)*wv; col=bladeBlur(suv,clamp(vec2(J[1].y*q.x-J[1].x*q.y,-J[0].y*q.x+J[0].x*q.y)/D,vec2(-90.),vec2(90.))/uRes,col); } break; } }
        if(blur>.01){ vec2 b=vec2(asp,1.)*.0044*blur; vec3 m=(scene(suv+off+vec2(b.x,b.y*.4),suv)+scene(suv+off-vec2(b.x,b.y*.4),suv)+scene(suv+off+vec2(-b.x*.4,b.y),suv)+scene(suv+off+vec2(b.x*.4,-b.y),suv))*.25;
          col=mix(col,m,.8*clamp(blur*3.,0.,1.)); }
        // rain streaks close by are thinner than a wet pane can resolve: nothing outside stands far above its surroundings
        if(rainy>.01&&!(nearZ>gz-.03&&nearZ<gz+.13)){ vec4 e=textureLod(tEnv,suv,3.); if(e.a>.5){ const vec3 Y=vec3(.2126,.7152,.0722); float l=dot(col,Y), m=dot(e.rgb,Y)/e.a*1.22; if(l>m) col*=mix(1.,(m+(l-m)*.18)/l,rainy*(.85+.15*clamp(sheet*3.,0.,1.))); } }
        // the drops lie over all of that; one that has the wiper close behind it is filled with the wiper
        drop*=1.-.80*step(gz-.03,nearZ)*step(nearZ,gz+.13);
        vec3 ds=normalize(vb+(vec3(1.,0.,0.)*slope.x+vec3(0.,.649,.761)*slope.y)*.62);
        // a film of fine spray only veils: it may take at most ~40% of the view, only a bead with real curvature may stand in for it
        if(drop>.004) col=mix(col,lens(suv,slope,mix(4.6,3.2,bead))*(1.-.16*bead*smoothstep(.55,1.05,sl)),min(drop*mix(.68,.84,bead),mix(.36,1.,bead*smoothstep(.12,.5,sl))));
        col*=1.+ring*.22*smoothstep(.2,.8,vnoise(vec2(rr*38.,lp.y+7.)));
        // tinted laminate with a shade band along the top
        col*=mix(vec3(.95,.975,.955),vec3(.30,.50,.56),smoothstep(.80,.97,sv));
        // ---- light on the glass
        vec3 sun=uSunCol*sunVis(vW);
        float cs=max(dot(vw,uSunDir),0.), fwd=.035+.45*pow(cs,5.)+4.*pow(cs,48.);
        // under the wall cloud or inside the debris the glass has far less to scatter than the open-sky model says
        vec3 sky=cabSky(vec3(0.,.25,-1.))*mix(.22,1.,sunVis(vW));
        // the sun imaged by a drop: only where the lens really bends the view onto it
        float gd=max(dot(ds,uSunB),0.); gd*=gd; gd*=gd; gd*=gd; gd*=gd; gd*=gd; gd*=gd; col+=drop*sun*gd*.9;
        // dried mud flecks
        vec3 dirt=vec3(.30,.235,.16)*(sky*1.1+sun*(.05+fwd*.3));
        col=mix(col,dirt,clamp(mud*1.05,0.,.9));
        // dust everywhere the blades do not reach, wiper smear that flares toward the sun, the fresh film's sheen
        float dn=fbm2(vG*6.+3.)*.7+vnoise(vG*90.)*.3;
        float edge=smoothstep(.10,.0,sv)+smoothstep(.72,.80,abs(vG.x)/mix(.80,.67,clamp(sv,0.,1.)))*.7;
        float strk=(vnoise(vec2(rr*150.,7.))-.5)*.8+(vnoise(vec2(rr*26.,vG.y*40.))-.5)*.5, sw=smoothstep(.08,.9,swept+(dn-.5)*.45+strk*smoothstep(.02,.6,swept)*smoothstep(1.,.5,swept)*2.2);
        float dust=uGl.x*(.35+.65*dn)*mix(1.,.30,sw)*(1.+1.6*edge)*(1.-.5*clamp(film*2.+drop,0.,1.))*(1.-.6*rainy);
        float smear=uGl.x*arcs*(.5+film*1.5)*(1.-.5*rainy);
        // a film only veils: whatever it adds to the view is bounded by a share of that view, so cloud structure always survives
        vec3 veil=vec3(.62,.55,.45)*(sky*.35+sun*fwd)*(dust*.13+smear*.05);
        col=col*(1.-.10*dust)+min(veil,col*.42+.012)+sun*fwd*film*.03;
        // the black enamel border breaks up into dots toward the clear glass
        { float hw=mix(.80,.67,clamp(sv,0.,1.)), e=min(min((vG.y-.022)/.018,(.894-.010-vG.y)/.018),(hw+.020-abs(vG.x))/.016);
          if(e<1.){ vec2 q=vG*430.; q.x+=.5*floor(mod(q.y,2.)); float aa=clamp(length(fwidth(q)),.12,1.), d=length(fract(q)-.5), rd=.72*sqrt(clamp(1.-e,0.,1.));
            float f=e<0.?1.:mix(1.-smoothstep(rd-aa*.6,rd+aa*.6,d),(1.-e)*(1.-e),max(.62,smoothstep(.3,.7,aa))); col=mix(col,sky*.012+sun*fwd*.004,f); } }
        // ---- the dash reflected in the glass: pale things on it ghost over the road
        vec3 rb=reflect(vb,nb);
        if(rb.y<-.02){ float t=(1.30-vPb.y)/rb.y; vec3 hp=vPb+rb*t; vec2 duv=vec2(hp.x*.5+.5,1.-(hp.z+1.08)*2.);
          float inb=(1.-smoothstep(.43,.5,abs(duv.x-.5)))*smoothstep(0.,.3,duv.y)*(1.-smoothstep(.93,1.,duv.y));
          vec3 alb=texture(tDash,duv,2.2).rgb; float fr=.08+.92*pow(1.-max(dot(-vb,nb),0.),5.);   // both faces of the pane
          vec3 lit=sky*.55+sun*cabVis(hp+vec3(0.,.01,0.),uSunB)*max(uSunB.y,.02)*.3183;
          vec2 g0=hp.xz-uLapPos.xz-uLapN.xz*.10, g1=hp.xz-vec2(-.105,-.755);
          vec3 glow=uLapCol*exp(-dot(g0,g0)*70.)*.20+vec3(1.,.40,.09)*uCabFx.x*exp(-dot(g1,g1)*260.)*.07;
          // the pane adds this to what is outside, so it only tells where the outside is dark
          col+=(alb*lit+glow)*fr*inb*uGl.y/(1.+1.2*dot(col,vec3(.3333))); }
        // ---- cracks: milky fracture faces that blaze where the sun finds them
        if(ck.z+ck.w>.001){
          float gl=pow(hash12(floor(vG*260.)),7.)*(.4+3.*cs)+pow(vnoise(vG*130.+uCamB.xy*40.),5.)*2.;
          vec3 fl=(sky*.8+sun*(.04+fwd*.6+gl*.35));
          col=mix(col,fl*vec3(.86,.93,.90),clamp(ck.z*(.38+.5*vnoise(vG*210.+uImp[0].w)),0.,1.));
          col=mix(col,sky*.95+sun*(.07+fwd),clamp(ck.w*1.5,0.,.93));
        }
        o=vec4(col,1.);
      }`,
  });
  const glass = new THREE.Mesh(gg, glassMat); glass.frustumCulled = false; glass.matrixAutoUpdate = false; glass.visible = false; ctx.glassScene.add(glass);
  // the frame to refract exists only from here on, so the drops' view of it is made in the middle of the glass pass
  glass.onBeforeRender = () => blit(renderer, envMat, envRT);

  // ---------------------------------------------------------------- wiper arms and blades
  // Seen from the driver's seat: the rubber lip on the glass, the claws that hold it, and standing off behind them the sprung
  // frame and the arm. Vertex colour carries the paint, alpha its roughness; road film kills most of the sun's glint on it.
  const wMat = patchStandard(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }), U, { fragRough: 'roughnessFactor=vColor.a; diffuseColor.a=1.;', fragOut: 'outgoingLight-=reflectedLight.directSpecular*.78;' }, {}, 'wiper');
  const PAINT = [0.010, 0.0105, 0.011, 0.50], RUBBER = [0.005, 0.005, 0.0055, 0.72], STEEL = [0.055, 0.057, 0.06, 0.46];
  const wip = WIPERS.map((w, i) => {
    const arm = new THREE.Group(), blade = new THREE.Group(), L = w.b, h = L / 2;
    const at = (g, x, y, z, c = PAINT, ry = 0, rz = 0) => { g.applyMatrix4(new THREE.Matrix4().makeRotationY(ry).multiply(new THREE.Matrix4().makeRotationZ(rz)).setPosition(x, y, z)); g.userData.c = c; return g; };
    const bar = (x0, z0, x1, z1, wy, tz, c) => { const l = Math.hypot(x1 - x0, z1 - z0); return at(new THREE.BoxGeometry(l + tz * 0.6, wy, tz), (x0 + x1) / 2, 0, (z0 + z1) / 2, c, -Math.atan2(z1 - z0, x1 - x0)); };
    const bladeG = [
      at(new THREE.BoxGeometry(L, 0.0016, 0.006), 0, 0, -0.0118, RUBBER), at(new THREE.BoxGeometry(L, 0.0062, 0.0032), 0, 0, -0.0075, RUBBER),
      at(new THREE.BoxGeometry(L * 0.99, 0.0009, 0.0018), 0, 0.0031, -0.0052, STEEL), at(new THREE.BoxGeometry(L * 0.99, 0.0009, 0.0018), 0, -0.0031, -0.0052, STEEL),
      at(new THREE.BoxGeometry(0.03, 0.013, 0.010), 0, 0, 0.0125), at(new THREE.CylinderGeometry(0.0032, 0.0032, 0.016, 10), 0, 0, 0.0125, STEEL),
    ];
    for (const sx of [-1, 1]) {
      // the main bow, then a yoke that hangs from its end and carries two claws
      bladeG.push(bar(sx * 0.008, 0.013, sx * h * 0.36, 0.0095, 0.0085, 0.0045), bar(sx * h * 0.34, 0.0098, sx * h * 0.68, 0.003, 0.007, 0.004));
      for (const [a, b] of [[0.40, 0.66], [0.66, 0.95]]) bladeG.push(bar(sx * h * a, a < 0.5 ? -0.0035 : 0.0028, sx * h * b, a < 0.5 ? 0.0028 : -0.0035, 0.0062, 0.0032));
      for (const c of [0.40, 0.95]) bladeG.push(at(new THREE.BoxGeometry(0.011, 0.0105, 0.0055), sx * h * c, 0, -0.0048));
      bladeG.push(at(new THREE.CylinderGeometry(0.002, 0.002, 0.0115, 8), sx * h * 0.67, 0, 0.0028, STEEL), at(new THREE.BoxGeometry(0.007, 0.0085, 0.0072), sx * h, 0, -0.0068, RUBBER));
    }
    for (const c of [-0.13, 0.13]) bladeG.push(at(new THREE.BoxGeometry(0.010, 0.0105, 0.0055), c * L * 0.5, 0, -0.0048));
    const l1 = 0.17, l2 = w.L - l1, armG = [
      at(new THREE.CylinderGeometry(0.0135, 0.0165, 0.022, 18).rotateX(Math.PI / 2), 0, 0, 0.004), at(new THREE.CylinderGeometry(0.0065, 0.0065, 0.028, 6).rotateX(Math.PI / 2), 0, 0, 0.004, STEEL),
      at(new THREE.CylinderGeometry(0.0115, 0.0165, l1, 4, 1).rotateY(Math.PI / 4).rotateZ(-Math.PI / 2).scale(1, 1, 0.55), l1 / 2, 0, 0.012),
      at(new THREE.CylinderGeometry(0.0035, 0.0035, 0.024, 10), l1 - 0.012, 0, 0.012, STEEL),
      at(new THREE.BoxGeometry(l2, 0.0085, 0.0036), l1 + l2 / 2, 0, 0.0125, PAINT), at(new THREE.BoxGeometry(0.03, 0.0075, 0.009), w.L - 0.005, 0, 0.0085),
      at(new THREE.CylinderGeometry(0.0034, 0.0034, 0.10, 8).rotateZ(Math.PI / 2), 0.098, 0, 0.0015, STEEL),   // the return spring under the arm
    ];
    for (const [grp, list] of [[arm, armG], [blade, bladeG]]) { const m = new THREE.Mesh(mergeParts(list), wMat); m.frustumCulled = false; m.castShadow = false; grp.add(m); grp.matrixAutoUpdate = false; root.add(grp); }
    return { ...w, arm, blade, th: w.park, prev: w.park, i };
  });
  function mergeParts(list) { const g = new THREE.BufferGeometry(), P = [], N = [], Cc = []; for (const b of list) { const n = b.index ? b.toNonIndexed() : b; P.push(...n.attributes.position.array); N.push(...n.attributes.normal.array); for (let k = 0; k < n.attributes.position.count; k++) Cc.push(...b.userData.c); b.dispose(); if (n !== b) n.dispose(); }
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(Cc, 4)); return g; }
  function placeWiper(w, lift, chatter) {
    const c = Math.cos(w.th), s = Math.sin(w.th), bx = w.px + c * w.L, bs = w.ps + s * w.L;
    glassPoint(bx, bs, _a); glassNormal(bx, bs, _n);
    glassPoint(w.px + c * (w.L - w.b / 2), w.ps + s * (w.L - w.b / 2), _b); glassPoint(w.px + c * (w.L + w.b / 2), w.ps + s * (w.L + w.b / 2), _c);
    _x.copy(_c).sub(_b).normalize(); _y.crossVectors(_n, _x).normalize(); _c.crossVectors(_x, _y);
    _a.addScaledVector(_n, 0.0150 + lift); w.blade.matrix.makeBasis(_x, _y, _c).setPosition(_a);
    if (chatter) w.blade.matrix.multiply(_m.makeRotationX(chatter));
    // arm from the pivot on the cowl to the blade saddle
    glassPoint(w.px, w.ps, _b); glassNormal(w.px, Math.max(0, w.ps), _n); _b.addScaledVector(_n, 0.012);
    _x.copy(_a).sub(_b).normalize(); _y.crossVectors(_n, _x).normalize(); _c.crossVectors(_x, _y);
    w.arm.matrix.makeBasis(_x, _y, _c).setPosition(_b);
    w.arm.matrixWorldNeedsUpdate = w.blade.matrixWorldNeedsUpdate = true;
  }

  // ---------------------------------------------------------------- state
  const run = { x: new Float32Array(N_RUN), s: new Float32Array(N_RUN), r: new Float32Array(N_RUN), seed: new Float32Array(N_RUN), wait: new Float32Array(N_RUN), vx: new Float32Array(N_RUN), vs: new Float32Array(N_RUN) };
  const st = { t: 0, phase: 0, on: false, pause: 0, stroke: 0, rest: 99, period: 1, rain: 0, wetT: 0, shatter: 0, shatterTo: 0, nImp: 0, seedMud: 0, half: false, clear: true, hailAcc: 0, crashT: -9 };
  const wiper = ctx.wiper = { angle: 0, on: false, phase: 0 };
  const air = new V3(), _q = new THREE.Quaternion();

  function addImpact(x, s, R, { grow = true } = {}) {
    x = clamp(x, -0.74, 0.74); s = clamp(s, 0.05, GL - 0.05);
    let slot = -1, best = 1e9;
    for (let i = 0; i < st.nImp; i++) { const d = Math.hypot(imp[i].x - x, imp[i].y - s); if (grow && d < Math.max(0.05, imp[i].z * 0.5)) { slot = i; break; } }
    if (slot >= 0) { imp[slot].z = Math.min(0.55, imp[slot].z + R * 0.6); R = imp[slot].z; x = imp[slot].x; s = imp[slot].y; }
    else {
      if (st.nImp < N_IMP) slot = st.nImp++; else { for (let i = 0; i < N_IMP; i++) if (imp[i].z < best) { best = imp[i].z; slot = i; } if (best > R) return; }
      imp[slot].set(x, s, R, 1 + rng() * 40);
    }
    gU.uImpN.value = st.nImp;
    ctx.events.emit('glassCrack', { x: x / 1.6 + 0.5, y: s / GL, severity: clamp(R / 0.4) });
  }
  const rs = () => 0.08 + rng() * (GL - 0.2), rx = () => (rng() * 2 - 1) * 0.68;
  ctx.events.on('hailHit', (e) => {
    if (ctx.rig.mode !== 'cockpit') return;
    let x = rx(), s = rs(), onGlass = false;
    if (e?.pos) { _a.copy(e.pos); truck.group.worldToLocal(_a); if (_a.z < -0.25 && _a.z > -1.1 && Math.abs(_a.x) < 0.8 && _a.y > 1.2) { x = _a.x; s = clamp((_a.y - 1.32) / 0.58, 0, 1) * GL; onGlass = true; } }
    // every stone leaves a splash; one in several chips the glass, and chips grow into stars
    queueBead(x, s, 0.005 + rng() * 0.004, 0.8);
    st.hailAcc += onGlass ? 0.5 : 0.14;
    if (st.hailAcc > 1) { st.hailAcc -= 1; addImpact(x, s, 0.007 + rng() * rng() * 0.020 * (0.5 + truck.hail)); }
  });
  ctx.events.on('crash', (e) => { if (e.speed > 4.5 && st.t - st.crashT > 0.4) { st.crashT = st.t; addImpact(rx(), 0.1 + rng() * 0.4, clamp(e.speed * 0.014, 0.05, 0.36)); } });
  ctx.events.on('debrisPass', (e) => { if (e.dist < 3) addImpact(rx(), rs(), clamp(0.05 + (e.size || 0.5) * 0.07 + (e.speed || 20) * 0.002, 0.05, 0.34), { grow: false }); });
  ctx.events.on('lofted', () => { addImpact(-0.3 + rng() * 0.2, 0.35 + rng() * 0.2, 0.34, { grow: false }); addImpact(0.25 + rng() * 0.3, rs(), 0.22, { grow: false }); });
  ctx.events.on('truckSlam', () => { st.shatterTo = Math.min(1, st.shatterTo + 0.7); addImpact(rx(), rs(), 0.3, { grow: false }); addImpact(rx(), rs(), 0.2, { grow: false }); });

  const queue = [];
  function queueBead(x, s, r, irr = 0.5, kind = 0, amp = 1) { if (queue.length < 7 * 140) queue.push(x, s, r, kind, rng(), amp, irr); }

  function spawnRunner(i, rain) {
    run.x[i] = (rng() * 2 - 1) * 0.8; run.s[i] = rng() * GL; run.r[i] = 0.0020 + rng() * rng() * 0.0030 * (0.6 + rain); run.seed[i] = rng() * 100; run.vx[i] = run.vs[i] = 0; run.wait[i] = 0;
  }
  function clearMap() {
    const prev = renderer.getRenderTarget(); for (const t of wet) { renderer.setRenderTarget(t); renderer.setClearColor(0x000000, 0); renderer.clear(true, false, false); } renderer.setRenderTarget(prev);
  }
  function reset() {
    clearMap(); st.phase = 0; st.on = false; st.pause = 0; st.stroke = 0; st.rest = 99; st.shatter = st.shatterTo = 0; st.nImp = 0; st.hailAcc = 0; gU.uImpN.value = 0; gU.uShatter.value = 0; queue.length = 0;
    for (const v of imp) v.set(0, 0, 0, 0);
    for (let i = 0; i < N_RUN; i++) { run.r[i] = 0; run.wait[i] = rng() * 3; }
    for (const w of wip) { w.th = w.prev = w.park; }
    // dried road film: old mud specks thrown up by trucks ahead, thickest low and at the edges
    const r2 = makeRng(31);
    for (let i = 0; i < 70; i++) { const low = r2() < 0.6; queueBead((r2() * 2 - 1) * 0.8, low ? r2() * r2() * 0.3 : r2() * GL, 0.0012 + r2() * r2() * 0.0045, 1, 2, 0.35 + r2() * 0.6); }
    Object.assign(wiper, { angle: 0, on: false, phase: 0 });
  }

  function update(dt) {
    st.t += dt; const t = st.t, rain = truck.rain, wind = truck.windSpeed;
    glass.matrix.copy(truck.group.matrixWorld); glass.matrixWorldNeedsUpdate = true;
    st.rain = damp(st.rain, rain, 1.2, dt);
    // air over the glass in glass coordinates: head-on flow climbs it, crosswind shears along it
    air.copy(truck.airRel).applyQuaternion(_q.copy(truck.group.quaternion).invert());
    const head = Math.max(0, air.z), ax = air.x * 0.9, as = air.z * 0.761 + air.y * 0.649;

    // ---- wipers
    const want = st.rain > 0.035 && truck.damage < 1 && st.shatterTo < 0.5;
    const struggle = clamp((wind - 45) / 30);
    if (!st.on && want) { st.pause -= dt; if (st.pause <= 0) { st.on = true; st.phase = 0; st.half = false; } }
    let contact = 1, lift = 0, chatter = 0; if (!st.on) st.rest += dt;
    if (st.on) {
      const period = st.rain > 0.5 ? 0.92 : st.rain > 0.2 ? 1.35 : 1.6;
      // against a tornadic wind the motor labours on the upstroke, the blades lift and slap
      const up = st.phase < 0.5 ? 1 : 0, lab = 1 + struggle * (up * 1.6 + 0.5 * noise1(t * 5, 3) + 0.4);
      st.phase += dt / (period * lab); st.period = period * lab;
      contact = 1 - struggle * clamp(0.35 + 0.6 * noise1(t * 7, 4)); lift = (1 - contact) * 0.02 * (0.6 + 0.4 * noise1(t * 23, 5)); chatter = struggle * noise1(t * 41, 6) * 0.25 + (st.rain < 0.08 ? noise1(t * 60, 7) * 0.03 : 0);
      if (!st.half && st.phase >= 0.5) { st.half = true; ctx.events.emit('wiper', { dir: 1 }); }
      if (st.phase >= 1) { st.phase = 0; st.half = false; st.stroke++; st.rest = 0; ctx.events.emit('wiper', { dir: -1 });
        if (!want) { st.on = false; st.pause = 0.4; } else if (st.rain < 0.2) { st.on = false; st.pause = lerp(2.6, 0.5, clamp((st.rain - 0.035) / 0.165)); } }
    }
    const a01 = 0.5 - 0.5 * Math.cos(st.phase * Math.PI * 2) + (st.on ? struggle * noise1(t * 17, 8) * 0.015 : 0);
    Object.assign(wiper, { angle: clamp(a01), on: st.on, phase: st.phase });
    const sa = simMat.uniforms.uWipA.value, wetGlass = clamp(st.rain * 3);
    for (const w of wip) {
      // the passenger blade trails the driver's by a few degrees, as a linkage does
      const a = clamp(a01 - (w.i ? 0.02 * Math.sin(st.phase * Math.PI * 2) : 0));
      w.prev = w.th; w.th = lerp(w.park, w.top, a);
      placeWiper(w, lift * (w.i ? 0.7 : 1), chatter);
      sa[w.i].set(w.prev, w.th, contact, 0.00115 * wetGlass * (0.4 + 0.6 * contact));
      // shutter open for 1/240 s
      wipU.uWipS.value[w.i].z = w.th; wipU.uWipS.value[w.i].w = dt > 0 ? (w.th - w.prev) / dt * Math.min(dt * 0.6, 0.0042) : 0;
      const c = Math.acos(1 - 2 * a) / (2 * Math.PI); wipU.uWipF.value[w.i].set(st.phase < 0.5 ? c : 1 - c, st.period, st.rest, st.stroke % 1000);
    }

    // ---- runners: gravity pulls them down, airflow drives them up and sideways, they stick and let go
    let n = 0; const A = iA.array, B = iB.array;
    const active = Math.round(N_RUN * clamp(st.rain * 1.5 + (st.rain > 0.02 ? 0.08 : 0)));
    const fx = ax * Math.abs(ax) * 0.0011, fs = as * Math.abs(as) * 0.0011, spread = head * 0.012;
    for (let i = 0; i < N_RUN; i++) {
      if (run.r[i] <= 0) { if (i < active) { run.wait[i] -= dt; if (run.wait[i] <= 0) spawnRunner(i, st.rain); } continue; }
      const m = (run.r[i] / 0.004) ** 2, sd = run.seed[i];
      let tx = fx * m + spread * run.x[i] * m, ts = fs * m - 0.11 * m;
      const f = Math.hypot(tx, ts);
      // stick-slip: a drop sits until the pull beats the glass, then runs in bursts
      const go = smoothstep(0.02, 0.07, f) * smoothstep(-0.35, 0.25, noise1(t * 0.9 + sd, 1) + f * 2.5);
      const wob = noise1(t * 2.1 + sd * 3, 2) * 0.55 + noise1(t * 6.3 + sd, 3) * 0.25;
      tx = (tx - ts * wob) * go; ts = (ts + tx * wob) * go;
      run.vx[i] = damp(run.vx[i], tx, 6, dt); run.vs[i] = damp(run.vs[i], ts, 6, dt);
      run.x[i] += run.vx[i] * dt; run.s[i] += run.vs[i] * dt;
      run.r[i] += dt * 0.0005 * st.rain * (1 + Math.hypot(run.vx[i], run.vs[i]) * 6);   // sweeping up beads as it goes
      let dead = run.s[i] < -0.04 || run.s[i] > GL + 0.04 || Math.abs(run.x[i]) > 0.84 || run.r[i] > 0.0085 || i >= active + 8;
      for (const w of wip) { // the blade takes any drop it crosses
        const dx = run.x[i] - w.px, ds = run.s[i] - w.ps, r = Math.hypot(dx, ds), th = Math.atan2(ds, dx);
        if (r > w.L - w.b / 2 && r < w.L + w.b / 2 && th > Math.min(w.prev, w.th) - 0.02 && th < Math.max(w.prev, w.th) + 0.02 && w.prev !== w.th && contact > 0.5) dead = true;
      }
      if (dead) { run.r[i] = 0; run.wait[i] = rng() * (0.3 + 1.5 * (1 - st.rain)); continue; }
      A[n * 4] = run.x[i]; A[n * 4 + 1] = run.s[i]; A[n * 4 + 2] = run.r[i]; A[n * 4 + 3] = 1;
      B[n * 4] = sd; B[n * 4 + 1] = 1; B[n * 4 + 2] = 0.35; B[n * 4 + 3] = 0; n++;
    }
    // ---- new impacts: rain beads, bigger and more ragged as it gets heavy and fast
    const rate = (st.rain > 0.01 ? st.rain * (0.25 + st.rain) * 560 * (1 + head / 14) : 0) * dt;
    let k = Math.floor(rate) + (rng() < rate % 1 ? 1 : 0); k = Math.min(k, N_NEW - 8);
    for (let j = 0; j < k; j++) queueBead((rng() * 2 - 1) * 0.82, rng() * (GL + 0.02), 0.0009 + 0.0042 * rng() ** 5 * (0.6 + 0.6 * st.rain) + 0.0008 * rng(), 0.4 + rng() * 0.8, 0, 0.7 + rng() * 0.5);
    // mud thrown up from a wet dirt road
    const mudRate = truck.speed * truck.mud * clamp(U.uWet.value * 1.4 - 0.3) * (truck.surface === 'road' ? 0.012 : 0.05) * dt;
    if (rng() < mudRate) queueBead((rng() * 2 - 1) * 0.8, rng() * rng() * GL, 0.0015 + rng() * rng() * 0.005, 1, 2, 0.4 + rng() * 0.5);
    while (queue.length && n < NI) { const o = queue.length - 7; A[n * 4] = queue[o]; A[n * 4 + 1] = queue[o + 1]; A[n * 4 + 2] = queue[o + 2]; A[n * 4 + 3] = queue[o + 3]; B[n * 4] = queue[o + 4]; B[n * 4 + 1] = queue[o + 5]; B[n * 4 + 2] = queue[o + 6]; B[n * 4 + 3] = 0; queue.length = o; n++; }
    sg.instanceCount = n; iA.needsUpdate = true; iB.needsUpdate = true;

    // ---- advance the water map
    const src = wet[wi], dst = wet[1 - wi]; wi = 1 - wi;
    simMat.uniforms.tPrev.value = src.texture;
    // beads last while it rains and dry off in half a minute once it stops, quicker in the slipstream
    simMat.uniforms.uEnv.value.set(dt, st.rain, lerp(0.00006, 0.000008, clamp(st.rain * 3)) * (1 + head / 20), t);
    // spray builds up over a second or two of heavy rain, and faster at speed; it is gone twenty seconds after the last of it
    simMat.uniforms.uLand.value.set(st.rain > 0.01 ? st.rain * (0.25 + st.rain) * 0.62 * (1 + head / 18) : 0, 0.05 * (1 - clamp(st.rain * 6)) * (1 + head / 20));
    { const l = Math.hypot(ax, as) + 1e-3; gU.uAir.value.set(ax / l, as / l, clamp((l - 8) / 40)); }
    blit(renderer, simMat, dst);
    if (n) { const prev = renderer.getRenderTarget(), ac = renderer.autoClear; renderer.autoClear = false; renderer.setRenderTarget(dst); renderer.render(stampScene, stampCam); renderer.setRenderTarget(prev); renderer.autoClear = ac; }
    gU.tWet.value = dst.texture;

    const fl = gU.uFlow.value; fl.x = (fl.x - (fx + spread * 0.3) * dt) % 64; fl.y = (fl.y - (fs - 0.11) * dt) % 64; fl.z = smoothstep(0.22, 0.85, st.rain); fl.w = st.rain;
    st.shatter = damp(st.shatter, st.shatterTo, 9, dt); gU.uShatter.value = st.shatter;
  }

  return {
    update, reset, addImpact, mesh: glass,
    setVisible(v) { glass.visible = v; },
    /** Outside the cab only the published stroke keeps going, so the exterior model's blades still sweep in the rain. */
    idle(dt) {
      st.rain = damp(st.rain, truck.rain, 1.2, dt);
      const want = st.rain > 0.035 && truck.damage < 1 && st.shatterTo < 0.5;
      if (want || st.phase > 0) { st.phase += dt / (st.rain > 0.5 ? 0.92 : st.rain > 0.2 ? 1.35 : 1.6); if (st.phase >= 1) st.phase = want ? st.phase - 1 : 0; }
      st.on = want || st.phase > 0; st.half = st.phase >= 0.5;
      wiper.angle = 0.5 - 0.5 * Math.cos(st.phase * Math.PI * 2); wiper.on = st.on; wiper.phase = st.phase;
    },
  };
}

// Frame graph:
//   1 opaque scene (MSAA, HDR, depth), background = last frame's sky reprojected
//   2 volumetrics at reduced resolution, reading that depth (sky, storm, vortex, rain, haze)
//   3 composite with depth-aware upsampling, writing depth again for step 4
//   4 fx scene: transparent particles, bolts, rain streaks (hardware depth test + soft fade)
//   5 glass scene: cockpit windshield, refracting a copy of the frame
//   6 bloom, auto exposure, tone map and lens, then FXAA + grain to the canvas
import { FXU } from '../fx/fxTextures.js';
import * as THREE from 'three';
import { blit, fsMaterial } from './bake.js';
import { GLSL_UNIFORMS, GLSL_NOISE, GLSL_LIGHT, withCommon } from '../shaders/common.js';
import { clamp } from '../core/math.js';

const HF = THREE.HalfFloatType;
const rt = (w, h, o = {}) => new THREE.WebGLRenderTarget(Math.max(1, w | 0), Math.max(1, h | 0), { type: HF, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, ...o });

export class Pipeline {
  constructor(ctx) {
    this.ctx = ctx; this.r = ctx.renderer; const U = ctx.U;
    this.scale = 1;                       // dynamic resolution multiplier
    this.prevVP = new THREE.Matrix4(); this.invVP = new THREE.Matrix4(); this.curVP = new THREE.Matrix4();
    this.lens = { value: new THREE.Vector4(0, 0, 0, 0) }; // x: water on lens 0..1, y: dirt, z: damage flash, w: desaturate
    this.grade = { value: new THREE.Vector4(1, 0.13, 0.0, 1) }; // x: exposure bias, y: vignette, z: chroma aberration boost, w: grain
    this.fade = { value: 0 };             // 1 = black
    this.expo = [rt(1, 1), rt(1, 1)]; this.ei = 0;
    this.lum = rt(64, 64, { generateMipmaps: true, minFilter: THREE.LinearMipmapNearestFilter });

    // Background quad inside the main scene so MSAA/alpha-to-coverage edges blend with real sky.
    const bg = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false,
      uniforms: withCommon(U, { tVol: { value: null }, tInfo: { value: null }, uVolPx: { value: new THREE.Vector2() }, uSkyFull: { value: 0 }, invVP: { value: this.invVP }, prevVP: { value: this.prevVP } }),
      vertexShader: `out vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,1.,1.); }`,
      fragmentShader: /* glsl */`precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D tVol, tInfo; uniform vec2 uVolPx; uniform float uSkyFull; uniform mat4 invVP, prevVP;
        // Low-res texels that landed on foreground objects hold only haze, not sky. Skip them, widening the search near silhouettes.
        void main(){ vec4 w=invVP*vec4(vUv*2.-1.,1.,1.); vec3 d=normalize(w.xyz/w.w); vec4 q=prevVP*vec4(d*5000.,1.); vec2 u=q.w>0.?clamp(q.xy/q.w*.5+.5,.0,1.):vUv;
          if(uSkyFull>.5){ vec3 c=texture(tVol,u).rgb; o=vec4(c/max(1.-max(c.r,max(c.g,c.b)),1e-3),1.); return; }   // full-resolution sky, stored compressed
          vec2 p=u/uVolPx-.5, i=floor(p), f=p-i; vec4 a=vec4(0.);
          for(int k=0;k<4;k++){ vec2 g=vec2(k&1,k>>1), t=(i+g+.5)*uVolPx; if(texture(tInfo,t).g>1.2e4) a+=vec4(texture(tVol,t).rgb,1.)*(mix(1.-f.x,f.x,g.x)*mix(1.-f.y,f.y,g.y)+1e-3); }
          if(a.a<.02) for(float r=2.;r<40.&&a.a<.5;r*=1.8) for(int k=0;k<8;k++){ float an=float(k)*.7854; vec2 t=clamp(u+vec2(cos(an),sin(an))*r*uVolPx,.002,.998); if(texture(tInfo,t).g>1.2e4) a+=vec4(texture(tVol,t).rgb,1.); }
          o=vec4(a.a>0.?a.rgb/a.a:texture(tVol,u).rgb,1.); }`,
    }));
    bg.frustumCulled = false; bg.renderOrder = -1e6; this.bg = bg; ctx.scene.add(bg);

    this.mComp = fsMaterial(/* glsl */`precision highp float; in vec2 vUv; out vec4 o;
      uniform sampler2D tMain, tDepth, tVol, tInfo, tSky; uniform vec2 uNF, uVolPx;
      float vz(float z){ return uNF.x*uNF.y/(uNF.y-z*(uNF.y-uNF.x)); }
      vec4 hazeFor(float d){
        vec2 p=vUv/uVolPx-.5, i=floor(p), f=p-i; vec4 acc=vec4(0.); float ws=0., ws2=0., best=9.;
        for(int k=0;k<4;k++){ vec2 q=vec2(k&1,k>>1); vec2 uv=(i+q+.5)*uVolPx; vec4 v=texture(tVol,uv); float sd=texture(tInfo,uv).g;
          float w=mix(1.-f.x,f.x,q.x)*mix(1.-f.y,f.y,q.y)+.001; float e=abs(sd-d)/(d+1.); best=min(best,e); w*=1./(1e-3+e); acc+=v*w; ws+=w; }
        // ground seen between branches or past the truck's edge: every neighbour belongs to the foreground, so look further out
        // (along the same row first: near the horizon the ground's distance changes with every line but hardly along one)
        if(best>.25){ vec4 a2=vec4(0.);
          for(float r=2.;r<70.;r*=1.65) for(int k=0;k<6;k++){ vec2 uv=clamp(vUv+vec2((k&1)==0?r:-r,float(k/2)-1.)*uVolPx,.002,.998);
            float g=texture(tInfo,uv).g; if(g>d*.5&&g<5.9e4){ float w=1./(r*(.03+abs(g-d)/(d+1.))); a2+=texture(tVol,uv)*w; ws2+=w; } }
          if(ws2>0.){ acc=a2; ws=ws2; } }
        return acc/ws; }
      void main(){
        float z=texture(tDepth,vUv).r; vec3 c=texture(tMain,vUv).rgb; gl_FragDepth=z; bool isSky=z>=1.;
        // An antialiased edge pixel mixes near and far colour but keeps one depth. With coverage a over sky S the right answer is
        // C*T + a*H + (1-a)*S*(1-T); a comes from the neighbours. Without this, things deep in dust show up as bare outlines.
        vec2 px=1./vec2(textureSize(tDepth,0)); float d=isSky?1e9:vz(z), n=0., sky=0., df=0., dn0=1e9;
        for(int k=0;k<4;k++){ vec2 q=k==0?vec2(1,0):k==1?vec2(-1,0):k==2?vec2(0,1):vec2(0,-1); float zn=texture(tDepth,vUv+q*px).r; if(zn>=1.) sky+=1.; else { float dn=vz(zn); dn0=min(dn0,dn); if(dn>d*1.6+2.){ n+=1.; df=max(df,dn); } } }
        if(isSky&&dn0>1e8){ o=vec4(c,1.); return; }
        vec4 h=hazeFor(isSky?dn0:d); if(n>0.) h=mix(h,hazeFor(df),n*.25);
        // How much of the pixel is sky? Depth neighbours only answer that along an outline. A gap inside a far crown has none, and
        // would get the haze twice: once in the sky seen through it and once as the tree's. So where the sky is clearly brighter
        // than what stands before it, read the share off the colour.
        if(sky>0.||d>70.){ vec3 s=texture(tSky,vUv).rgb; s/=max(1.-max(s.r,max(s.g,s.b)),1e-3); float k=isSky?.72:sky*.2;
          const vec3 W=vec3(.2126,.7152,.0722); float lS=dot(s,W), lo=dot(c,W), lc=lo;
          for(int j=0;j<4;j++){ vec2 q=j==0?vec2(1,0):j==1?vec2(-1,0):j==2?vec2(0,1):vec2(0,-1); lo=min(lo,dot(texture(tMain,vUv+q*px).rgb,W)); }
          k=mix(k,clamp((lc-lo)/max(lS-lo,1e-4),0.,1.),smoothstep(.75,.5,lo/max(lS,1e-4)));
          h.rgb=mix(h.rgb,s*(1.-h.a),k); }
        o=vec4(c*h.a+h.rgb,1.);
      }`, { tMain: { value: null }, tDepth: { value: null }, tVol: { value: null }, tInfo: { value: null }, tSky: { value: null }, uNF: U.uNearFar, uVolPx: { value: new THREE.Vector2() } }, { depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth });
    // Shutter blur. Two things move: the world past the camera, and the truck, which the camera rides with or chases; a depth-only blur
    // would smear the truck too. Pixels inside the truck's own box follow the truck's last pose, all others stood still.
    // Gathering after McGuire et al. 2012: a sample counts if it could have swept over this pixel, or this pixel uncovers it.
    this.camPrev = new THREE.Matrix4(); this.truckPrev = new THREE.Matrix4(); this.blurOK = false;
    this.mBlur = fsMaterial(/* glsl */`precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D t, tDepth; uniform mat4 invVP, prevVP, toTruck, truckBack; uniform vec3 uCam; uniform vec2 uRes2, uNF; uniform float uK, uFrame;
      float ign(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715)))); }
      vec2 vel(vec2 uv,out float d){ float z=texture(tDepth,uv).r; d=z>=1.?6e4:uNF.x*uNF.y/(uNF.y-z*(uNF.y-uNF.x));
        vec4 w=invVP*vec4(uv*2.-1.,z*2.-1.,1.); vec3 p=w.xyz/w.w; if(z>=1.) p=uCam+normalize(p-uCam)*2e4;
        vec3 l=(toTruck*vec4(p,1.)).xyz; vec3 q=p; if(abs(l.x)<1.45&&abs(l.z)<3.75&&l.y>.10&&l.y<5.2) q=(truckBack*vec4(p,1.)).xyz;
        vec4 c=prevVP*vec4(q,1.); if(c.w<.05) return vec2(0.); vec2 v=(uv-(c.xy/c.w*.5+.5))*uRes2*uK; float m=length(v), cap=uRes2.y*.045; return m>cap?v*(cap/m):v; }
      void main(){
        float d, dn, j=ign(gl_FragCoord.xy+mod(uFrame,32.)*5.588); vec2 v=vel(vUv,d), vm=v; vec3 c=texture(t,vUv).rgb;
        // the fastest thing near enough to have crossed this pixel
        for(int i=0;i<6;i++){ float a=(float(i)+j)*1.0472, r=(i&1)==0?.012:.030; vec2 u=vUv+vec2(cos(a),sin(a))*r*vec2(uRes2.y/uRes2.x,1.); if(any(lessThan(u,vec2(0.)))||any(greaterThan(u,vec2(1.)))) continue; vec2 vn=vel(u,dn); if(dn<d*.97&&dot(vn,vn)>dot(vm,vm)) vm=vn; }
        float mv=length(vm), lv=length(v); if(mv<.8){ o=vec4(c,1.); return; }
        float ws=1./max(lv,.8); vec3 acc=c*ws;
        for(int i=0;i<11;i++){ if(i==5) continue; float k=(float(i)+j-.5)/10.-.5; vec2 u=vUv+vm*k/uRes2; if(any(lessThan(u,vec2(0.)))||any(greaterThan(u,vec2(1.)))) continue;
          float ds, x=abs(k)*mv; vec2 vs=vel(u,ds); float ls=length(vs)*.5+.4, lp=lv*.5+.4;
          float front=clamp(1.-(ds-d)/(.04*d+.02),0.,1.), back=clamp(1.-(d-ds)/(.04*d+.02),0.,1.);
          float w=front*clamp(1.-x/ls,0.,1.)/ls+back*clamp(1.-x/lp,0.,1.)/lp+2.*(1.-smoothstep(.95*ls,1.05*ls,x))*(1.-smoothstep(.95*lp,1.05*lp,x))/max(ls,lp);
          vec3 s=texture(t,u).rgb; acc+=min(s,vec3(60.))*w; ws+=w; }
        o=vec4(acc/ws,1.); }`, { t: { value: null }, tDepth: { value: null }, invVP: { value: new THREE.Matrix4() }, prevVP: { value: this.camPrev }, toTruck: { value: new THREE.Matrix4() }, truckBack: { value: new THREE.Matrix4() },
      uCam: U.uCamPos, uRes2: U.uRes, uNF: U.uNearFar, uK: { value: 0 }, uFrame: U.uFrame });
    this.mCopy = fsMaterial(`precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D t; void main(){ o=texture(t,vUv); }`, { t: { value: null } });

    this.mDown = fsMaterial(/* glsl */`precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D t; uniform vec2 px; uniform float first;
      vec3 S(vec2 d){ vec3 c=min(texture(t,vUv+d*px).rgb,vec3(400.)); return c; }
      float kw(vec3 c){ return first>.5?1./(1.+max(c.r,max(c.g,c.b))*.25):1.; }
      void main(){ // 13-tap filter; Karis weights on the first level stop fireflies
        vec3 a=S(vec2(-2,2)),b=S(vec2(0,2)),c=S(vec2(2,2)),d=S(vec2(-2,0)),e=S(vec2(0)),f=S(vec2(2,0)),g=S(vec2(-2,-2)),h=S(vec2(0,-2)),i=S(vec2(2,-2));
        vec3 j=S(vec2(-1,1)),k=S(vec2(1,1)),l=S(vec2(-1,-1)),m=S(vec2(1,-1));
        vec3 g0=(j+k+l+m)*.25,g1=(a+b+d+e)*.25,g2=(b+c+e+f)*.25,g3=(d+e+g+h)*.25,g4=(e+f+h+i)*.25;
        float w0=.5*kw(g0),w1=.125*kw(g1),w2=.125*kw(g2),w3=.125*kw(g3),w4=.125*kw(g4);
        o=vec4((g0*w0+g1*w1+g2*w2+g3*w3+g4*w4)/(w0+w1+w2+w3+w4),1.); }`, { t: { value: null }, px: { value: new THREE.Vector2() }, first: { value: 0 } });
    this.mUp = fsMaterial(/* glsl */`precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D t; uniform vec2 px; uniform float k;
      vec3 S(vec2 d){ return texture(t,vUv+d*px).rgb; }
      void main(){ vec3 c=S(vec2(0))*4.+(S(vec2(1,0))+S(vec2(-1,0))+S(vec2(0,1))+S(vec2(0,-1)))*2.+S(vec2(1,1))+S(vec2(-1,1))+S(vec2(1,-1))+S(vec2(-1,-1)); o=vec4(c/16.*k,1.); }`,
      { t: { value: null }, px: { value: new THREE.Vector2() }, k: { value: 1 } }, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation });
    this.mLum = fsMaterial(/* glsl */`precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D t;
      void main(){ vec3 c=texture(t,vUv).rgb; float l=dot(c,vec3(.2126,.7152,.0722)); float w=.35+.65*(1.-smoothstep(.2,.75,distance(vUv,vec2(.5,.45)))); o=vec4(log2(clamp(l,.004,24.))*w,w,0,1); }`, { t: { value: null } });
    this.mAdapt = fsMaterial(/* glsl */`precision highp float; out vec4 o; uniform sampler2D tL, tP; uniform float dt, snap;
      void main(){ vec2 a=textureLod(tL,vec2(.5),6.).rg; float cur=exp2(a.x/max(a.y,1e-3)); float p=texture(tP,vec2(.5)).r;
        float k=cur>p?2.6:1.1; float v=mix(p,cur,1.-exp(-dt*k)); if(snap>.5||!(p>0.)) v=cur; o=vec4(clamp(v,.004,20.),0,0,1); }`, { tL: { value: null }, tP: { value: null }, dt: { value: 0.016 }, snap: { value: 1 } });

    this.mTone = fsMaterial(/* glsl */`precision highp float; in vec2 vUv; out vec4 o;
      ${GLSL_UNIFORMS} ${GLSL_NOISE}
      uniform sampler2D tHdr, tBloom, tExp; uniform vec4 uLens, uGrade; uniform float uFade, uAspect;
      // AgX (Troy Sobotka; polynomial fit by Benjamin Wrensch). Bright warm light washes out to white as it does on a sensor,
      // where a filmic curve per channel would push it to orange. Returns display-encoded colour.
      vec3 agx(vec3 v){ const mat3 A=mat3(.842479062253094,.0423282422610123,.0423756549057051,.0784335999999992,.878468636469772,.0784336,.0792237451477643,.0791661274605434,.879142973793104);
        const mat3 B=mat3(1.19687900512017,-.0528968517574562,-.0529716355144438,-.0980208811401368,1.15190312990417,-.0980434501171241,-.0990297440797205,-.0989611768448433,1.15107367264116);
        v=A*v; v=(clamp(log2(max(v,1e-10)),-12.47393,4.026069)+12.47393)/16.5; vec3 x2=v*v, x4=x2*x2;
        v=15.5*x4*x2-40.14*x4*v+31.96*x4-6.868*x2*v+.4298*x2+.1191*v-.00232;
        float l=dot(v,vec3(.2126,.7152,.0722)); v=pow(max(v,0.),vec3(1.50)); float l2=dot(v,vec3(.2126,.7152,.0722)); v=mix(vec3(l2),v,1.24);
        return clamp(B*v,0.,1.); }
      // Water on the lens: static beads plus slow runs, returned as a uv offset; z = coverage
      vec3 bead(vec2 uv,float n,float t){ vec2 g=uv*n, i=floor(g), f=fract(g)-.5; float h0=hash12(i+n), cyc=t*(.035+.05*h0)+h0*9.; vec3 h=hash32(i+n+floor(cyc)*7.7); float life=fract(cyc);
        float on=step(1.-uLens.x*uLens.x*.6-uLens.x*.06,h.y)*smoothstep(0.,.03,life)*(1.-smoothstep(.45,1.,life)); if(on<=0.) return vec3(0.);
        vec2 c=(h.xz-.5)*.6; c.y-=life*life*.25; vec2 d=f-c; d.y*=mix(.72,.95,h.x); d.x+=.05*sin(d.y*19.+h.z*6.); float r=mix(.035,.15,h.z*h.z*h.z); float q=length(d)/r, m=1.-smoothstep(.45,1.,q); return vec3(d/r*q*m,m)*on; }
      void main(){
        vec2 uv=vUv, cc=(vUv-.5); vec3 dr=vec3(0.);
        if(uLens.x>.005){ vec2 p=vec2(uv.x*uAspect,uv.y); dr=bead(p,5.,uTime)+bead(p+3.3,11.,uTime*1.2)*.8; uv-=dr.xy*.05; }
        float r2=dot(cc,cc); vec2 ca=cc*r2*(.0006+.012*uGrade.z);
        vec3 c=vec3(texture(tHdr,uv+ca).r,texture(tHdr,uv).g,texture(tHdr,uv-ca).b);
        vec3 b=texture(tBloom,uv).rgb; b/=6.; c=mix(c,b,.085)+b*.02;
        c*=mix(1.,.86,dr.z);
        float e=texture(tExp,vec2(.5)).r; float key=.155*pow(clamp(e/.18,.12,6.),.22); // keep dark scenes dark, bright scenes bright
        c*=uGrade.x*key/e;
        c*=1.-uGrade.y*smoothstep(.12,.62,r2*1.35);
        c=agx(c*1.75);
        float l=dot(c,vec3(.2126,.7152,.0722)); c=mix(vec3(l),c,1.-uLens.w*.7);
        c=mix(c,vec3(.72,.22,.14),uLens.z*.25*smoothstep(.1,.6,r2*1.6));
        o=vec4(c*(1.-uFade),1.);
      }`, withCommon(U, { tHdr: { value: null }, tBloom: { value: null }, tExp: { value: null }, uLens: this.lens, uGrade: this.grade, uFade: this.fade, uAspect: { value: 1.78 } }));
    this.mFinal = fsMaterial(/* glsl */`precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D t; uniform vec2 px; uniform float uFrame, uGrain;
      float L(vec3 c){ return dot(c,vec3(.299,.587,.114)); }
      float h(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
      void main(){ // FXAA, light sharpen, sensor grain
        vec3 m=texture(t,vUv).rgb, a=texture(t,vUv+px*vec2(-1,-1)).rgb,b=texture(t,vUv+px*vec2(1,-1)).rgb,c=texture(t,vUv+px*vec2(-1,1)).rgb,d=texture(t,vUv+px*vec2(1,1)).rgb;
        // coverage dithering of the grass and leaf cards leaves a one-pixel checkerboard: take out that single
        // frequency (the diagonal Nyquist) and nothing else, so wires, posts and stalks keep their edge
        vec3 e=texture(t,vUv+vec2(px.x,0.)).rgb,f=texture(t,vUv-vec2(px.x,0.)).rgb,i=texture(t,vUv+vec2(0.,px.y)).rgb,j=texture(t,vUv-vec2(0.,px.y)).rgb;
        vec3 lo=min(min(min(a,b),min(c,d)),min(min(e,f),min(i,j))), hi=max(max(max(a,b),max(c,d)),max(max(e,f),max(i,j)));
        // a pixel outside the range of all eight neighbours is a gap the coverage dither punched in a leaf, not a thing: a wire or
        // a stalk always has a neighbour of its own tone. Pull it most of the way in, and never let sharpening push past the range.
        m=mix(m,clamp(m,lo,hi),.85);
        vec3 chk=(4.*m-2.*(e+f+i+j)+a+b+c+d)/16.; m-=clamp(chk,-.06,.06);
        float lm=L(m),la=L(a),lb=L(b),lc=L(c),ld=L(d); float mn=min(lm,min(min(la,lb),min(lc,ld))),mx=max(lm,max(max(la,lb),max(lc,ld)));
        vec3 col=m;
        if(mx-mn>max(.05,mx*.14)){ vec2 dir=vec2(-((la+lb)-(lc+ld)),(la+lc)-(lb+ld)); float rd=max((la+lb+lc+ld)*.03125,.0078); float rc=1./(min(abs(dir.x),abs(dir.y))+rd); dir=clamp(dir*rc,-6.,6.)*px;
          vec3 A=.5*(texture(t,vUv+dir*(1./3.-.5)).rgb+texture(t,vUv+dir*(2./3.-.5)).rgb); vec3 B=A*.5+.25*(texture(t,vUv-dir*.5).rgb+texture(t,vUv+dir*.5).rgb); float lB=L(B); col=(lB<mn||lB>mx)?A:B; }
        else col=clamp(m+(m-(a+b+c+d)*.25)*.14,min(lo,m),max(hi,m));
        float g=h(gl_FragCoord.xy+mod(uFrame,64.)*vec2(17.3,29.7))+h(gl_FragCoord.xy*1.37+mod(uFrame,61.)*vec2(11.1,7.7))-1.;
        col+=g*.017*uGrain*(1.-.55*L(col)); o=vec4(col,1.); }`, { t: { value: null }, px: { value: new THREE.Vector2() }, uFrame: U.uFrame, uGrain: { value: 1 } });
    this.resize();
  }

  resize() {
    const { ctx } = this, q = ctx.quality, cw = innerWidth, ch = innerHeight;
    let dpr = Math.min(devicePixelRatio || 1, q.maxDpr);
    dpr = Math.min(dpr, Math.sqrt(q.maxPixels / (cw * ch)));
    if (ctx.params?.dpr) dpr = +ctx.params.dpr;
    this.outW = Math.max(2, Math.round(cw * dpr)); this.outH = Math.max(2, Math.round(ch * dpr));
    this.r.setPixelRatio(1); this.r.setSize(this.outW, this.outH, false);
    this._alloc();
  }
  setScale(s) { s = clamp(Math.round(s * 20) / 20, 0.5, 1); if (s !== this.scale) { this.scale = s; this._alloc(); } }

  _alloc() {
    const { ctx } = this, q = ctx.quality;
    const w = this.w = Math.round(this.outW * this.scale), h = this.h = Math.round(this.outH * this.scale);
    for (const k of ['main', 'hdr', 'glass', 'ldr']) this[k]?.dispose();
    this.bloom?.forEach((b) => b.dispose());
    const depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType); depthTexture.minFilter = depthTexture.magFilter = THREE.NearestFilter;
    this.main = rt(w, h, { samples: q.msaa, depthBuffer: true, depthTexture });
    this.hdr = rt(w, h, { depthBuffer: true });
    this.glass = rt(w, h);
    this.ldr = rt(w, h, { type: THREE.UnsignedByteType });
    this.bloom = []; let bw = w >> 1, bh = h >> 1;
    for (let i = 0; i < 7 && bw > 6 && bh > 6; i++) { this.bloom.push(rt(bw, bh)); bw >>= 1; bh >>= 1; }
    ctx.U.uRes.value.set(w, h); ctx.U.uSceneDepth.value = depthTexture; ctx.U.uSceneColor.value = this.glass.texture;
    ctx.volumetrics?.resize(w, h);
    ctx.camera.aspect = this.outW / this.outH; ctx.camera.updateProjectionMatrix();
    this.snap = 'full';
  }

  /** Call after a camera cut so exposure and history do not smear. near: the new camera stands by the old one, so the sky it
   *  has gathered is still good and only what was out of frame starts afresh. A full cut marches the sky sixteen times (a 150 ms frame). */
  cut(near = false) { this.snap = near && this.snap !== 'full' ? 'near' : 'full'; }

  /** Has the camera or the truck moved enough since the last frame to blur anything? */
  moved() {
    const a = this.curVP.elements, b = this.camPrev.elements; let d = 0;
    for (let i = 0; i < 16; i++) d = Math.max(d, Math.abs(a[i] - b[i]) / (1 + Math.abs(b[i]) * 1e-3));
    return d > 4e-4;
  }

  render(dt) {
    const { ctx, r } = this, { U, scene, camera, fxScene, glassScene, volumetrics: vol } = ctx;
    camera.updateMatrixWorld();
    U.uCamPos.value.setFromMatrixPosition(camera.matrixWorld); U.uNearFar.value.set(camera.near, camera.far);
    this.curVP.copy(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
    // rotation-only view-projection for the sky background
    const rot = _m.extractRotation(camera.matrixWorld).invert(); this._rotVP = (this._rotVP || new THREE.Matrix4()).copy(camera.projectionMatrix).multiply(rot);
    this.invVP.copy(this._rotVP).invert();
    if (this.snap === 'full') this.prevVP.copy(this._rotVP);
    const passes = this.snap ? 2 : 1;
    for (let p = 0; p < passes; p++) {
      const bu = this.bg.material.uniforms; bu.tVol.value = vol.sky || vol.texture; bu.uSkyFull.value = vol.sky ? 1 : 0; bu.tInfo.value = vol.info; bu.uVolPx.value.set(1 / vol.w, 1 / vol.h);
      r.setRenderTarget(this.main); r.autoClear = true; r.render(scene, camera);
      vol.render(r, camera, this.snap === 'full', this.snap === 'near' ? 2 - p : 0);
      this.prevVP.copy(this._rotVP);
      r.shadowMap.autoUpdate = false;
    }
    r.shadowMap.autoUpdate = true;
    const cu = this.mComp.uniforms; cu.tMain.value = this.main.texture; cu.tDepth.value = this.main.depthTexture; cu.tVol.value = vol.texture; cu.tInfo.value = vol.info; cu.tSky.value = vol.sky;
    cu.uVolPx.value.set(1 / vol.w, 1 / vol.h);
    blit(r, this.mComp, this.hdr);
    r.autoClear = false;
    FXU.uInfo.value = vol.info || null;
    if (fxScene.children.length) { r.setRenderTarget(this.hdr); r.render(fxScene, camera); }
    const behindGlass = glassScene.visible && glassScene.children.length > 0, truckM = ctx.truck?.group?.matrixWorld;
    let done = this.hdr;
    if (this.blurOK && !this.snap && dt > 0 && !ctx.params?.noblur && this.moved()) {
      const b = this.mBlur.uniforms; b.t.value = this.hdr.texture; b.tDepth.value = this.main.depthTexture; b.invVP.value.copy(this.curVP).invert();
      if (truckM) { b.toTruck.value.copy(truckM).invert(); b.truckBack.value.multiplyMatrices(this.truckPrev, b.toTruck.value); }
      b.uK.value = Math.min(SHUTTER / dt, 1);
      blit(r, this.mBlur, this.glass); done = this.glass;
      if (behindGlass) { this.mCopy.uniforms.t.value = this.glass.texture; blit(r, this.mCopy, this.hdr); }
    } else if (behindGlass) { this.mCopy.uniforms.t.value = this.hdr.texture; blit(r, this.mCopy, this.glass); }
    if (behindGlass) { r.setRenderTarget(this.hdr); r.render(glassScene, camera); done = this.hdr; }   // drops on the windshield ride with the camera: never blurred
    this.camPrev.copy(this.curVP); if (truckM) this.truckPrev.copy(truckM); this.blurOK = true;
    r.autoClear = true;
    // exposure
    this.mLum.uniforms.t.value = this.bloom.length > 1 ? this.bloom[1].texture : done.texture;
    let src = done.texture, sw = this.w, sh = this.h;
    this.bloom.forEach((b, i) => { const u = this.mDown.uniforms; u.t.value = src; u.px.value.set(1 / sw, 1 / sh); u.first.value = i === 0 ? 1 : 0; blit(r, this.mDown, b); src = b.texture; sw = b.width; sh = b.height; });
    blit(r, this.mLum, this.lum);
    const a = this.mAdapt.uniforms; a.tL.value = this.lum.texture; a.tP.value = this.expo[this.ei].texture; a.dt.value = dt; a.snap.value = this.snap ? 1 : 0;
    blit(r, this.mAdapt, this.expo[1 - this.ei]); this.ei = 1 - this.ei;
    for (let i = this.bloom.length - 1; i > 0; i--) { const u = this.mUp.uniforms, b = this.bloom[i]; u.t.value = b.texture; u.px.value.set(1 / b.width, 1 / b.height); u.k.value = 0.92; blit(r, this.mUp, this.bloom[i - 1]); }
    const t = this.mTone.uniforms; t.tHdr.value = done.texture; t.tBloom.value = this.bloom[0]?.texture; t.tExp.value = this.expo[this.ei].texture; t.uAspect.value = this.w / this.h;
    // bloom[0] holds the sum of all levels; normalise in-shader via its small mix weight
    blit(r, this.mTone, this.ldr);
    const f = this.mFinal.uniforms; f.t.value = this.ldr.texture; f.px.value.set(1 / this.w, 1 / this.h); f.uGrain.value = this.grade.value.w;
    blit(r, this.mFinal, null);
    this.snap = false;
  }
}
const _m = new THREE.Matrix4();
const SHUTTER = 1 / 90;   // seconds the shutter stays open, whatever the frame rate

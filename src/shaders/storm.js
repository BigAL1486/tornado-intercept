// The storm march: supercell deck, wedge tornado, dust, rain and aerial perspective along one view ray.
// The deck and the funnel are ONE density field (a smooth union of two distance fields), so the funnel grows out of the cloud base.
// Included after GLSL_COMMON and MAP_COMMON. Defines expected: CLOUD_STEPS, RAIN_STEPS, optionally ENV.
export const STORM_GLSL = /* glsl */`
uniform sampler2D tMapA, tMapB;
uniform highp sampler3D tN, tD;
uniform vec4 uRot;         // x vortex angle, y mesocyclone angle (rad), z updraft scroll (texture units), w slow boil
uniform vec4 uSub[5];      // sub-vortices: angle at the ground, orbit radius / R, strength 0..1, helical twist
uniform vec4 uLook;        // x cloud light, y direct sun on cloud, z rain density, w dust density (tunables, 1 = default)

const vec3 GLOW=vec3(1.30,1.10,.86);        // the bright low sky beyond the storm's rear edge, seen by the cloud as an area light
const vec3 SLATE=vec3(.050,.061,.074);      // light that has filtered down through the anvil
const vec3 HAILC=vec3(.044,.078,.066);      // the same light through a deep core of ice and rain: the green cast
const vec3 DUST_ALB=vec3(.41,.36,.30);
const vec3 FLASH_COL=vec3(.66,.75,1.);
const float HAZE_HS=1500., SIG=.060, SIGD=.034;

// Nothing is extruded past the border: a repeated last texel draws every edge as a ruled line. The deck thins out there and the anvil takes over.
vec2 mapUV(vec2 xz){ return clamp((xz-uTor.xy)/MAPSZ+.5,.002,.998); }
vec4 mapA(vec2 xz){
  vec4 m=textureLod(tMapA,mapUV(xz),0.); vec2 q=xz-uTor.xy; float o=length(q*vec2(1.,.92))-5600.;
  if(o>0.){ vec4 n=textureLod(tN,vec3(q/9400.,.77),0.); o+=((n.a-.5)*4200.+(n.g-.5)*1700.)*min(o/1500.,1.); m.g*=1.-smoothstep(500.,3300.,o); }
  return m;
}
// The map is flat, so its edges would stand up as curtains: the cloud reads it a little to one side, and to another at every height.
vec4 mapC(vec3 p){ float h=p.y-uTor3.w, k=smoothstep(560.,1100.,h);
  return mapA(p.xz+k*(vec2(sin(h*.0093+p.z*.0031),cos(h*.0079+p.x*.0027))*120.+vec2(sin(h*.027+p.x*.0083+2.),cos(h*.024-p.z*.0091))*52.)); }
vec4 mapB(vec2 xz){ return textureLod(tMapB,mapUV(xz),0.); }
float smin(float a,float b,float k){ float h=max(k-abs(a-b),0.)/k; return min(a,b)-h*h*k*.25; }
// Haze thins with height so the deck is not veiled like the ground. At eye level this equals hazeAmount().
float hazeAt(float d,float ry){ float a=max(ry,2e-3)/HAZE_HS; return 1.-exp(-HAZE_K*(1.-exp(-a*d))/a); }

// ------------------------------------------------------------------ open sky beyond the rear edge
// Distant cumulus: vertical slices at fixed ranges. At 16 to 60 km a cloud line really is a flat, hazy silhouette.
// Noise on the sky is read on a cylinder, not along that angle, so it has no seam: k is the noise repeats per radian.
vec3 skyCyl(vec3 rd,float k,float y,float o){ vec2 h=normalize(rd.xz+1e-5)*k; return vec3(h.x+o,y,h.y+o*1.7); }
vec4 farClouds(vec3 rd,float cs,float mu){
  vec4 acc=vec4(0,0,0,1); if(rd.y<.002||rd.y>.26) return acc;
  float D=15000., glare=pow(max(mu,0.),70.);      // thin edges near the sun burn through
  for(int i=0;i<4;i++){
    float h=rd.y*D, s=float(i);
    float base=1350.+140.*s;
    if(h>base-250.&&h<7000.){
      vec4 big=textureLod(tN,skyCyl(rd,D/52000.,.13+s*.21,.37),1.);
      vec4 n=textureLod(tN,skyCyl(rd,D/7600.,h/7600.,s*.317),max(0.,s*.35-.3));
      float top=smoothstep(.40,.86,big.a+(n.a-.5)*.22)*4300.;                   // most of the line is low, a few towers climb
      float f=top-(h-base)+((n.a-.5)*1150.+(n.g-.5)*520.+(n.r-.5)*500.)*smoothstep(-100.,900.,h-base)*smoothstep(60.,1500.,top)-140.;
      vec4 e=textureLod(tD,skyCyl(rd,D/1500.,h/1500.,s*.4),max(0.,s*.4-.2)); f+=((e.a-.5)*230.+(.5-e.r)*170.)*(1.-.3*s);
      f=max(f,(top*.80-(h-base))*.9*smoothstep(150.,900.,top));                // and it is solid below that, not a lace
      f-=max(h-base-top-60.,0.)*3.5;                                           // above its own top a cloud may billow, not shed islands
      float a=smoothstep(0.,mix(330.,480.,glare)*(1.+.55*s),f)*smoothstep(base-90.,base+120.,h+(n.b-.5)*160.)*(1.-.24*s)*(1.-.94*pow(max(mu,0.),620.));     // the farthest are half lost in the air, and nothing thin survives in front of the disc
      if(a>.002){
        float up=clamp((h-base)/2600.,0.,1.);
        float rim=exp(-f/520.), bil=clamp(.5+(n.g-.5)*1.1+(e.r-.5)*.5,0.,1.);
        vec3 L=mix(vec3(.40,.405,.42),vec3(.74,.71,.67),up)*(.55+.62*bil)+vec3(1.25,1.07,.85)*rim*(.12+.75*pow(cs,6.))+vec3(1.,.86,.66)*glare*(.35+1.9*exp(-f/800.));
        float hz=1.-exp(-D/24000.); L=mix(L,hazeColor(rd)*(.92+.09*s)+vec3(.02,.028,.038)*s*up,hz*(1.-.45*up));
        acc.rgb+=acc.a*a*L; acc.a*=1.-a;
      }
    }
    D*=1.5;
  }
  return acc;
}
vec3 skyClear(vec3 rd){
  vec3 hz=hazeColor(rd); float y=max(rd.y,0.);
  vec2 h=normalize(rd.xz+1e-5), s=normalize(uSunDir.xz); float c=.5+.5*dot(h,s), mu=dot(rd,uSunDir), c3=max(mu,0.);
  vec3 up=mix(vec3(.20,.26,.34),vec3(1.08,.78,.48),pow(c,3.2));
  vec3 zen=mix(vec3(.10,.15,.24),vec3(.34,.42,.52),c);
  vec3 col=mix(mix(zen,up,exp(-y*3.2)),hz,exp(-y*13.));
  float cir=smoothstep(.40,.85,textureLod(tN,skyCyl(rd,1.1,y*9.,.71),0.).a);
  col*=1.+.16*cir*smoothstep(.04,.16,y);
  // aureole of a hazy sun: a camera exposing for the storm sees a burnt-out patch, not a disc
  float g=.86, hg=(1.-g*g)/pow(1.+g*g-2.*g*mu,1.5);
  col+=vec3(1.,.50,.14)*(hg*.036+pow(c3,220.)*.9)+vec3(1.,.66,.30)*(pow(c3,1400.)*3.+pow(c3,9000.)*60.);
  vec4 fc=farClouds(rd,c,mu); col=col*fc.a+fc.rgb+vec3(1.,.60,.26)*(1.-fc.a)*(hg*.016+pow(c3,420.)*.7);
  return col;
}
// The storm's own upper cloud, seen through gaps in the low deck: pale, soft, faintly pouched.
vec4 anvil(vec3 ro,vec3 rd){
  float t=(uTor3.w+4300.-ro.y)/max(rd.y,1e-3); vec3 p=ro+rd*t; vec2 q=p.xz-uTor.xy;
  float lodA=clamp(log2(t*.000022/max(rd.y,.01)),0.,5.); vec4 n=textureLod(tN,vec3(p.xz/6400.,.31),lodA), n2=textureLod(tN,vec3(p.xz/2300.,.63),lodA+1.), n0=textureLod(tN,vec3(p.xz/31000.,.47),0.);
  // glaciated edge: long feathered lobes, never a line
  // (near the horizon a kilometre of it is a hair's breadth high: fine lobes there would comb the edge into dashes, so only the broad ones stay)
  float lowk=1.-smoothstep(.10,.30,rd.y); vec4 bk=textureLod(tN,skyCyl(rd,.62,rd.y*2.6,.19),1.);
  float wob=mix((n0.a-.5)*9000.+(n.a-.5)*2600.+420.*sin(q.y*.0011+1.3),(bk.a-.5)*11000.+(bk.g-.5)*2500.,lowk);
  float se=dot(q,vec2(-.972,.235))+wob; se=5000.+length(max(vec2(se,q.y-2500.+wob*.8)-5000.,0.))-max(5000.-se,0.);
  float cov=(1.-smoothstep(6200.-2600.*lowk,11500.+9000.*lowk,se))*step(1e-3,rd.y);
  // low down the pouches are too foreshortened to see; what remains is long flat banks lying one behind another
  vec4 bf=textureLod(tN,skyCyl(rd,2.6,rd.y*6.5+bk.g*.5,.57),1.);
  float mam=mix(n.a*.5+n.g*.2+n2.g*.3,clamp(.5+(bk.a-.5)*1.5+(bf.a-.5)*.42,0.,1.),lowk), west=exp(-max(4600.-se,0.)/4200.)*(1.-.62*lowk);
  vec3 c=mix(vec3(.12,.137,.155),vec3(.62,.59,.55),west)*(.70+.60*mam);
  c+=FLASH_COL*uFlashAmb*.05;
  return vec4(c,cov);
}

// ------------------------------------------------------------------ the cloud body
vec2 torAxis(float u){
  float rope=uTor3.z, w=9.+48.*rope, k=min(u,1.)*(1.4-.4*min(u,1.));
  // a dying rope bends in long slow loops and kinks before it breaks up
  return uTor2.zw*pow(max(u,0.),1.3)+w*u*vec2(sin(u*4.1+uTime*.32),cos(u*3.3-uTime*.27))
    +rope*k*(62.*vec2(sin(u*6.3-uTime*.33+1.),cos(u*5.2+uTime*.29))+20.*vec2(sin(u*14.-uTime*.9),cos(u*12.+uTime*.7)));
}
float torRad(float u){
  float R0=uTor.z, Rt=uTor2.y, uc=clamp(u,0.,1.3);
  float R=R0+(Rt-R0)*pow(uc,1.65)+Rt*1.6*pow(max(u-.90,0.),2.);
  return R*(1.+.022*sin(u*7.-uTime*.7)+.014*sin(u*15.+uTime*.5));
}
// Signed distance (m) to the smooth cloud body, negative inside. g: x 1 = funnel .. 0 = deck, y height / cloud base, z distance from the axis, w turbulence
float body(vec3 p,vec4 m,out vec4 g){
  float H=uTor2.x, h=p.y-uTor3.w, u=h/H, lift=1.-m.g;
  // where the deck thins, its underside climbs steeply into the sides of the towers instead of ending in a paper edge
  float dk=(m.r+lift*lift*1500.+smoothstep(.66,1.,lift)*2600.-h)*mix(.84,.36,smoothstep(.05,.6,lift));
  vec2 rel=p.xz-uTor.xy-torAxis(u); float rr=length(rel), R0=uTor.z;
  float df=(rr-torRad(u))*.84+max(u-1.15,0.)*400.-22.*exp(-max(u,0.)*9.)*min(R0/90.,1.);
  float tap=(1.-smoothstep(.04,.5,u))*clamp(1.-uTor3.z*1.6,0.,1.);
  if(tap>.01&&rr<R0*1.9){ float ds=1e4;
    for(int i=0;i<5;i++){ vec4 s=uSub[i]; float a=s.x+s.w*u, k=s.z*tap;
      vec2 c=s.y*R0*(1.+.42*u)*vec2(cos(a),sin(a));
      ds=min(ds,length(rel-c)-R0*.21*k*(1.+.16*sin(u*13.-uTime*2.1+float(i)*1.7))+(1.-k)*70.); }
    df=smin(df,ds,46.); }
  // the flared top belongs to the wall cloud: left to the funnel's own noise it is a turned saucer, seen through the clear slot
  g=vec4(smoothstep(-90.,130.,dk-df)*(1.-smoothstep(.80,1.08,u)),u,rr,m.a);
  return smin(dk,df,210.);
}
// Displacement of that surface by noise. Inside the storm the pattern turns rigidly with the mesocyclone; near the funnel it spins with the vortex.
// Regions are blended by radius, never by time, so nothing pulses.
vec4 deckNoise(vec3 p,float lod){
  vec2 q=p.xz-uTor.xy; float r=length(q), k=smoothstep(1500.,2900.,r), y=(p.y*1.35+uRot.w*2300.)/2300.;
  vec4 a=vec4(0.);
  if(k<1.){ vec2 r1=rot(q,uRot.y)/2300.; a+=(1.-k)*textureLod(tN,vec3(r1.x,y,r1.y),lod); }
  if(k>0.) a+=k*textureLod(tN,vec3(q.x,p.y*1.35+uRot.w*2300.,q.y)/2300.,lod);
  return mix(vec4(.5),a,1./sqrt(k*k+(1.-k)*(1.-k)));
}
vec4 torNoise(vec3 p,float h,float rr,float lod,out vec2 r1){
  vec2 rel=p.xz-uTor.xy-torAxis(h/uTor2.x);
  r1=rot(rel,uRot.x+h*.0022);
  return textureLod(tN,vec3(r1.x/600.,h/760.-uRot.z,r1.y/600.),lod);
}
float puff(vec4 n,vec3 w){ return dot(vec3(.5)-vec3(n.a,n.g,n.b),w); }
// rough = the one-fetch version used for light taps
float rough(vec3 p,vec4 m,vec4 g,float lod){
  float a=0., T=.28+.72*g.w+1.1*(1.-m.g); vec2 r1;
  if(g.x<.98) a+=(1.-g.x)*puff(deckNoise(p,lod),vec3(190.,74.,24.))*T;
  if(g.x>.02) a+=g.x*puff(torNoise(p,p.y-uTor3.w,g.z,lod,r1),vec3(58.,26.,10.))*mix(1.,.62,smoothstep(.3,.95,g.y));
  return a;
}
float detail(vec3 p,vec4 m,vec4 g,float lod,out float crest){
  float h=p.y-uTor3.w, a=0., T=.28+.72*g.w+1.1*(1.-m.g); crest=0.;
  if(g.x<.98){
    vec4 n=deckNoise(p,lod); float d=puff(n,vec3(190.,74.,24.)*mix(.72,1.,g.w))*T;
    vec2 q=p.xz-uTor.xy; float r=length(q)+1., th=atan(q.y,q.x)/TAU, lam=smoothstep(4200.,1500.,r)*(1.-.6*g.w)*smoothstep(.6,.96,m.g);
    if(lam>.02){ // laminar bands drawn out along the rotation: the striations of a mature mesocyclone
      vec4 s=textureLod(tN,vec3(th*4.+uRot.y*4./TAU,log(r)*1.45+th,h/2600.),lod+.5); d+=lam*((.5-s.a)*120.+(.5-s.g)*34.); }
    // wisps: detail read through a warp of the larger noise, so it curls instead of speckling
    vec3 w=p+(n.gba-.5)*vec3(150.,90.,150.);
    vec4 e=textureLod(tD,w/vec3(250.,190.,250.)+vec3(0.,uRot.w*7.,0.),max(lod-.4,0.));
    d+=((e.a-.5)*34.+(.5-e.r)*22.+(e.g-.5)*10.)*(.35+.65*T);
    crest+=(1.-g.x)*d/95.; a+=(1.-g.x)*d;
  }
  if(g.x>.02){
    vec2 r1; vec4 n=torNoise(p,h,g.z,lod,r1); float sm=mix(1.,.62,smoothstep(.3,.95,g.y));
    float d=puff(n,vec3(58.,26.,10.))*sm;
    vec2 q=p.xz-uTor.xy-torAxis(g.y); float th=atan(q.y,q.x)/TAU;
    vec4 s=textureLod(tN,vec3(th*3.+uRot.x*3./TAU+h*.0009,h/1500.-uRot.z*.5+th,.4),lod+.6); d+=(.5-s.a)*34.+(.5-s.g)*10.;   // helical streaks
    vec3 w=vec3(r1.x,h-uRot.z*760.,r1.y)+(n.gba-.5)*vec3(60.,46.,60.);
    vec4 e=textureLod(tD,w/vec3(118.,150.,118.),max(lod-.3,0.));
    d+=((e.a-.5)*20.+(.5-e.r)*12.+(e.g-.5)*6.)*mix(1.,.7,g.y);
    if(lod<.9){ vec4 f=textureLod(tD,w.zxy/39.+(e.gba-.5)*.25,lod); d+=((f.a-.5)*8.+(.5-f.r)*5.)*(1.-lod); }
    crest+=g.x*d/34.; a+=g.x*d;
  }
  return a;
}
float rhoTap(vec3 p,float lod){ vec4 m=mapC(p), g; float d=body(p,m,g); if(d>120.) return 0.; if(d<-190.) return 1.; return clamp(.12-(d+rough(p,m,g,lod))/46.,0.,1.); }
float insideness(vec3 p){ vec4 g; return -body(p,mapA(p.xz),g); }

// Dust and topsoil lofted round the foot of the vortex. No surface at all: it thins out in every direction.
float dustRho(vec3 q,float h,float lod,bool fine){
  float R0=max(uTor.z,26.), rg=length(q.xz), x=(rg-R0*1.05)/(R0*.8);
  float rope=uTor3.z, top=(30.+.62*R0)*(.35+.65*exp(-x*x*.7))*(.55+.45*uTor.w)*(1.-.58*rope);
  float v=exp(-max(h,0.)/top)*exp(-max(rg-R0*1.1,0.)/(R0*.46+34.*rope));
  v=max(v-.05,0.)*1.05; if(v<=0.) return 0.;                                      // reaches zero inside the marched cylinder, so its wall never shows
  float w=clamp(40./max(rg,60.),.05,.5); vec2 r1=rot(q.xz,uRot.x*1.);
  float lr=log(rg+20.), th=atan(q.z,q.x)/TAU;
  vec4 s=textureLod(tN,vec3(th*5.+uRot.x*5./TAU+lr*.9,h/330.-uRot.z*1.4+lr*.8,lr*1.7),lod+.4);         // sheets drawn into the inflow spiral
  float k=s.a*.55+s.g*.45;
  if(fine){ vec4 e=textureLod(tN,vec3(r1.x,h-uRot.z*700.,r1.y)/260.,lod); vec4 f=textureLod(tD,vec3(r1.x,h-uRot.z*760.,r1.y)/92.+(e.gba-.5)*.5,lod);
    k=k*.50+(e.a*.55+e.g*.45)*.34+(f.a*.5+f.g*.5)*.16; }
  return v*smoothstep(.40,.66,k+mix(.24,.46,rope)*(v-mix(.42,.50,rope)))*mix(1.9,.80,rope);
}

float ms(float tau){ return .60*exp(-tau)+.29*exp(-tau*.24)+.11*exp(-tau*.055); }   // multiple scattering as three softer octaves
vec3 flashLight(vec3 p,float ins0){ vec3 L=vec3(0.);
  for(int k=0;k<4;k++){ if(uFlash[k].w>.01){ vec3 dv=uFlash[k].xyz-p; float l2=dot(dv,dv), l=sqrt(l2)+1e-3; vec3 dir=dv/l;
    // a bolt inside the funnel is a lamp in fog: a hot heart, a glow that dies within the column, everything nearer the eye in silhouette
    float ins=clamp(insideness(uFlash[k].xyz)/45.,0.,1.), K=mix(4.2e5,4.5e4,ins);
    float th=clamp(insideness(p+dir*min(l*.45,60.))/60.,0.,1.)*min(l,120.)+clamp(insideness(p+dir*min(l*.85,230.))/60.,0.,1.)*clamp(l-120.,0.,260.);
    L+=FLASH_COL*uFlash[k].w*(K/(l2+K))*(exp(-th*mix(.013,.0085,ins))+.05*(1.-ins))*(.55+ins*11.*(6e3/(l2+6e3))); } }
  return L; }

// Two layers come back, because rain and haze belong between them: N = the vortex and its dust, D = cloud beyond it. tn, td are their distances.
void marchCloud(vec3 ro,vec3 rd,float tmax,float jit,out vec4 N,out vec4 D,out float tn,out float td,out float torW){
  vec4 acc=vec4(0,0,0,1); N=D=acc; tn=td=6e4; torW=0.;
  float gy=uTor3.w, R0=uTor.z;
  float tEnd=min(tmax,24000.); if(rd.y>1e-4) tEnd=min(tEnd,(gy+3100.-ro.y)/rd.y);
  if(tEnd<=0.) return;
  float cs=dot(rd,uSunDir), fw=pow(max(cs,0.),5.);
  float ph=.62+1.9*fw+2.2*pow(max(cs,0.),40.);
  float t=jit*9., prev=0., ts=0., ws=0., tLit=-1e5; bool in_=false, lc=false; vec3 E=vec3(0.), Ed=vec3(0.); float amb0=1.;
  float dW=max(R0,26.), dT=30.+.62*dW, dF=.46*dW+34.*uTor3.z, dS=min(dT,dF)*.7, tS=distance(ro.xz,uTor.xy)/max(length(rd.xz),.05)+dW*2.6, nT=0., nW=0.; bool cut=false;      // the dust's own falloff, as a cheap bound on the distance to it
  for(int i=0;i<CLOUD_STEPS;i++){
    if(t>tEnd||acc.a<.02) break;
    if(!cut&&t>tS){ cut=true; N=acc; nT=ts; nW=ws; }
    vec3 p=ro+rd*t; float h=p.y-gy; vec4 m=mapC(p), g; float d=body(p,m,g);
    vec3 q=vec3(p.x-uTor.x,h,p.z-uTor.y); if(uTor3.z>.01) q.xz-=torAxis(clamp(g.y,0.,.4))*uTor3.z; float rg=length(q.xz), dOut=(max(h,0.)/dT+max(rg-dW*1.1,0.)/dF-3.)*dS;
    // a ray that has spent most of its steps strides out, so it always reaches the cloud behind instead of ending in mid-air
    float late=float(i)/float(CLOUD_STEPS), fs=max(6.,t*.0088)*(acc.a<.35?1.7:1.)*(1.+5.*late*late*late), amp=mix(118.*(.28+.72*m.a+1.1*(1.-m.g))+34.,58.,g.x);
    if(d>amp&&dOut>0.){ float st=max(fs,min(d-amp*.8,dOut+8.)); prev=st; in_=false; t+=st*(.94+.06*jit); continue; }
    float lod=clamp(log2(t/1900.),0.,3.5), crest=0., rho=0., du=0.;
    float dd=d; if(d<amp){ if(d<-amp-60.) dd=d; else dd=d+detail(p,m,g,lod,crest); rho=smoothstep(0.,mix(54.,mix(12.,30.,g.y),g.x),-dd); }
    if(dOut<0.&&h>-8.){ du=dustRho(q,h,lod,true)*mix(.25,1.,smoothstep(25.,320.,t)); }
    if(rho+du<.004){ float st=max(fs*1.25,min(max(dd,0.)*mix(.8,.55,g.x),dOut<0.?fs*3.:1e5)); prev=st; in_=false; t+=st; continue; }
    // arriving in one long stride: step back and walk in, or the edge is sampled at random depths
    if(!in_&&prev>fs*1.6&&rho>.02){ in_=true; t-=prev-fs*.5; prev=fs; continue; }
    in_=true;
    if(t-tLit>(rho>.01?max(28.,t*.022):110.)||t<tLit||(rho>.01&&!lc)){ tLit=t; lc=rho>.01;
      vec4 b=mapB(p.xz);
      float s0=lc?rhoTap(p+uSunDir*24.,lod):0., s1=rhoTap(p+uSunDir*82.,lod+.7), s2=rhoTap(p+uSunDir*270.,lod+1.7);
      float tau=SIG*(s0*40.+s1*95.+s2*330.);
      float lit=1.-smoothstep(b.r-230.,b.r+60.,h), sv=lit*mix(1.,sunVis(p),.0);
      float below=lc?rhoTap(p-vec3(0.,52.,0.),lod+.6):0., edge=b.b;
      float A=ms(tau), Aw=ms(tau*.55);
      E=uSunCol*sv*A*ph*.135*uLook.y;                                        // the sun, raking in under the rear edge
      E+=GLOW*Aw*(.045+.50*edge*edge+.12*edge)*mix(1.,.75,g.x);                 // the whole bright band of open sky below it
      vec3 sl=mix(SLATE,HAILC,b.g*.6)*(.72+.75*edge);
      E+=sl*(.30+.90*(1.-below));                                             // soft light from under the deck, lost in the folds
      E+=vec3(.024,.020,.013)*(1.-below)*exp(-h/420.);
      E*=uLook.x;
      Ed=uSunCol*lit*(.35+.65*A)*(.10+.42*fw)+GLOW*(.10+.42*edge)*Aw+SLATE*1.1;
      if(uFlashAmb>.004){ vec3 F=flashLight(p,0.); E+=F+FLASH_COL*uFlashAmb*.035*(.4+.6*(1.-below)); Ed+=F*.8+FLASH_COL*uFlashAmb*.05; }
    }
    float c2=clamp(.5-crest*.5,0.,1.);                                          // 1 on the crest of a billow, 0 deep in a fold
    float dep=clamp(1.+dd/mix(170.,70.,g.x),0.,1.);
    vec3 Lc=E*(.62+.62*c2)*(.72+.28*dep);
    // soil carried up the funnel stains its lower half
    float soil=(1.-smoothstep(.02,.42,g.y))*g.x*.55; Lc*=mix(vec3(1.),vec3(.78,.71,.62),soil);
    // Far off, the deck is seen edge-on and a ray that so much as grazes its rim would run through a kilometre of solid cloud: a cut-out line.
    // Real decks end in thinning veil, so the rim carries little water and opacity gathers slowly along the ray.
    float rim=smoothstep(0.,.62,1.-m.g+(c2-.5)*.22*smoothstep(0.,.12,1.-m.g))*(1.-g.x)*smoothstep(2000.,4200.,t);
    float sc=rho*SIG*exp(-6.*rim)*mix(1.,smoothstep(.35,.8,m.g+(c2-.5)*.2),smoothstep(3500.,7500.,t)*(1.-g.x)), sd=du*SIGD*uLook.w, sig=max(sc+sd,1e-6), dt=min(rho>.004?fs*(rho<.25?.8:1.):clamp(dd*.4,fs,fs*3.),tEnd-t+1.);
    float a=1.-exp(-sig*dt);
    acc.rgb+=acc.a*a*(Lc*sc+Ed*DUST_ALB*sd)/sig; ts+=acc.a*a*t; ws+=acc.a*a; torW+=acc.a*a*max(g.x,sd/sig); acc.a*=1.-a;
    prev=fs; t+=dt;
  }
  acc.a=clamp((acc.a-.02)/.98,0.,1.);
  if(!cut){ N=acc; nT=ts; nW=ws; }
  else D=vec4((acc.rgb-N.rgb)/max(N.a,.02),clamp(acc.a/max(N.a,.02),0.,1.));
  tn=nW>1e-3?nT/nW:min(tS,6e4); td=ws-nW>1e-3?(ts-nT)/(ws-nW):6e4; td=max(td,tn); if(ws>1e-3) torW/=ws;
}

// ------------------------------------------------------------------ rain curtains and ground-hugging dust
// Rainbow: drops send the sun back at 42 degrees round the point opposite it, red outside; again at 51, reversed and fainter; the sky
// between the two is darker, the sky inside the first a little brighter. How strong it is depends on how much sunlit rain the ray crosses.
float gBow=0.;
vec3 bowLight(vec3 rd){
  float a=degrees(acos(clamp(-dot(rd,uSunDir),-1.,1.))); if(a>58.) return vec3(0.);
  vec3 d1=(a-vec3(42.25,41.45,40.65))/vec3(.80,.74,.78), d2=(a-vec3(50.6,51.6,52.9))/vec3(1.25,1.25,1.4);
  return exp(-d1*d1)*vec3(1.,.93,.80)+.26*exp(-d2*d2)*vec3(1.,.93,.80)+vec3(.15,.15,.16)*(1.-smoothstep(39.,42.,a)); }
// Split at two distances (the two cloud layers): F in front of both, M between them, B behind.
void marchAir(vec3 ro,vec3 rd,float tmax,vec2 tSplit,float jit,out vec4 F,out vec4 M,out vec4 B,out vec3 dist){
  F=vec4(0,0,0,1); M=F; B=F; dist=vec3(0.,tSplit); gBow=0.;
  float gy=uTor3.w, tEnd=min(tmax,12000.);
  if(rd.y>1e-4) tEnd=min(tEnd,(gy+1150.-ro.y)/rd.y);
  if(tEnd<=1.) return;
  float cs=max(dot(rd,uSunDir),0.), R0=max(uTor.z,60.);
  float phR=.012+.038*smoothstep(.0,.5,cs)+.55*pow(cs,4.)+.6*pow(cs,24.), toSun=mix(.10,1.,smoothstep(.0,.75,cs));   // the amber comes through the rain, not back from it
  vec3 ws=vec3(0.);
  // Curtains. Averaged along kilometres of ray any 3D pattern cancels out; what the eye reads is the front face of the core.
  // So the shafts live on that face: anchored in the world, leaning with the inflow, drifting with the rain.
  vec2 rh=normalize(rd.xz+1e-6); float tc=clamp(dot(uTor.xy+vec2(1500.,-2300.)-ro.xz,rh)-1500.,900.,6500.); vec3 pc=ro+rd*tc/max(length(rd.xz),.2);
  vec2 cx=pc.xz-vec2(.62,-.44)*(pc.y-gy)+vec2(-9.,5.)*uTime; float wide=textureLod(tN,vec3(cx/3300.,.83),0.).a, fine=textureLod(tN,vec3(cx/900.,.27),0.).a;
  float curt=smoothstep(.30,.72,wide*.62+fine*.38);
  // short rays over nearby ground need only a few samples
  int ns=clamp(int(tEnd/260.)+3,3,RAIN_STEPS); float fn=float(ns);
  for(int i=0;i<ns;i++){
    float f0=float(i)/fn, f1=float(i+1)/fn;
    float tA=tEnd*f0*f0, tB=tEnd*f1*f1, dt=tB-tA, t=mix(tA,tB,jit);
    vec3 p=ro+rd*t; vec4 m=mapA(p.xz); float h=p.y-gy;
    vec2 q=p.xz-uTor.xy; float r=length(q)+1.;
    float under=1.-smoothstep(m.r-170.,m.r+30.,h);
    float fall=(1.-smoothstep(1.3*R0,7.*R0,r))*uTor.w, rain=m.b*under;
    if(rain<.004&&fall<.004) continue;
    vec4 b=mapB(p.xz);
    // shafts lean with the inflow; long in the fall direction, fine across it
    vec2 sx=p.xz-vec2(.42,-.30)*h;
    // one sample stands for the whole step, so it may only read noise coarser than the step
    vec4 sn=textureLod(tN,vec3(sx/1150.+vec2(uTime*.003,0.),.37+uTime*.002),clamp(log2(dt/26.),0.,4.));
    float sh=clamp(.30*smoothstep(.36,.70,sn.a*.75+sn.g*.25)+.80*curt,0.,1.); rain*=(.10+1.7*sh)*uLook.z;
    float sr=rain/760.;
    float lit=1.-smoothstep(b.r-150.,b.r+60.,h);
    vec3 Lr=mix(vec3(.050,.062,.072),vec3(.043,.067,.063),b.g)*(1.38-.52*sh)*(1.+.9*b.b)+GLOW*b.b*b.b*.42*toSun+uSunCol*lit*phR*.17+FLASH_COL*uFlashAmb*.06;
    // inflow dust: spiral streamers hugging the ground, integrated analytically through each step
    float sg=0.; vec3 Ld=vec3(0.);
    if(fall>.004){
      float th=atan(q.y,q.x)/TAU, lr=log(r);
      float st=textureLod(tN,vec3(th*6.+lr*1.5+uRot.x*1.2/TAU*5.,lr*2.6+uTime*.05,.5),2.).a;
      float h0=mix(60.,14.,clamp(r/(4.5*R0),0.,1.));
      float g0=terrainHeight(p.xz), hA=max(ro.y+rd.y*tA-g0,0.), hB=max(ro.y+rd.y*tB-g0,0.);
      float avg=abs(hB-hA)>.05?(exp(-hA/h0)-exp(-hB/h0))*h0/(hB-hA):exp(-hA/h0);
      sg=fall*fall*(.12+.88*smoothstep(.40,.66,st))*avg/1500.*uLook.w*mix(.25,1.,smoothstep(25.,360.,t));
      Ld=DUST_ALB*(uSunCol*lit*sunVis(p)*(.09+.40*pow(cs,3.))+GLOW*b.b*.32+SLATE*1.2+FLASH_COL*uFlashAmb*.05);
    }
    float sig=sr+sg; if(sig<1e-7) continue;
    // a step that straddles the vortex is shared between the near and far layers by length; choosing by the
    // jittered sample would flicker the whole step in front of and behind the opaque column
    vec3 Lc=(Lr*sr+Ld*sg)/sig; vec2 fr=clamp((tSplit-tA)/max(dt,1e-3),0.,1.);
    float aF=1.-exp(-sig*dt*fr.x), aM=1.-exp(-sig*dt*(fr.y-fr.x)), aB=1.-exp(-sig*dt*(1.-fr.y));
    gBow+=F.a*M.a*(1.-exp(-sr*dt))*lit;
    F.rgb+=F.a*aF*Lc; dist.x+=F.a*aF*min(t,tSplit.x); ws.x+=F.a*aF; F.a*=1.-aF;
    M.rgb+=M.a*aM*Lc; dist.y+=M.a*aM*clamp(t,tSplit.x,tSplit.y); ws.y+=M.a*aM; M.a*=1.-aM;
    B.rgb+=B.a*aB*Lc; dist.z+=B.a*aB*max(t,tSplit.y); ws.z+=B.a*aB; B.a*=1.-aB;
  }
  dist.x=ws.x>1e-4?dist.x/ws.x:0.;
  dist.y=ws.y>1e-4?clamp((dist.y-tSplit.x)/ws.y,tSplit.x,tSplit.y):tSplit.x;
  dist.z=ws.z>1e-4?max((dist.z-tSplit.y)/ws.z,tSplit.y):tSplit.y;
}

// Stand-in ground for sky pixels below the horizon (beyond the terrain mesh, or when no terrain is loaded).
vec3 farGround(vec3 p){
  float n=vnoise(floor(p.xz/402.)+.5), n2=fbm3o(p.xz/900.);
  vec3 alb=mix(vec3(.27,.225,.13),vec3(.11,.14,.065),step(.6,n))*(.75+.5*n2);
  return alb*(uSunCol*sunVis(p)*.05+vec3(.058,.064,.070)+FLASH_COL*uFlashAmb*.05);
}

/**
 * One view ray. tScene < 0 marks a sky pixel. Returns rgb = light to add, a = transmittance for the scene behind
 * (0 for sky pixels, whose rgb is complete). info: x representative distance, y how it moves: 0 fixed, 1 with the deck, 2 with the vortex.
 */
vec4 stormRay(vec3 ro,vec3 rd,float tScene,float jit,out vec2 info){
  bool sky=tScene<0.; float tmax=sky?1e5:tScene; bool ground=false;
  if(sky&&rd.y<-1e-4){ float tg=(ro.y+7.)/(-rd.y); if(tg>0.){ tmax=min(tg,6e4); ground=true; } }
  float tN1, tD1, tw; vec4 N, D, F, M, B; vec3 da;
  marchCloud(ro,rd,tmax,jit,N,D,tN1,tD1,tw);
  float Ca=N.a*D.a, tC=N.a<.5?tN1:tD1;
  marchAir(ro,rd,min(tmax,Ca<.03?tC+900.:1e5),vec2(tN1,tD1),fract(jit+.71),F,M,B,da);

  vec3 bow=gBow>.002?bowLight(rd)*uSunCol*gBow*.021:vec3(0.);
  // the bright haze in hazeColor() belongs to the horizon; overhead the air under the deck is dim
  float hup=smoothstep(.005,.13,rd.y);
  vec3 hc=hazeColor(rd); hc=mix(hc,dot(hc,vec3(.33,.5,.17))*vec3(.92,1.,1.12),.72*hup)*mix(1.,.16,hup)+SLATE*.8*hup;   // and it is lit by grey cloud, not by the sunset: amber there stains every gap in the deck brown
  vec3 col=vec3(0.); float T=1., hz=0., hp=0., ha;
  // A layer brings its own depth of haze only as far as it is there to be seen. Given its full distance, the faintest trace of far
  // cloud would switch the air in front of it on and off along a crisp line.
  float hb=sky&&!ground?hazeAt(1e6,rd.y)*.55:1.;
  #define OVER(E,d) ha=hazeAt(min(d,tmax),rd.y); ha=max(mix(min(ha,hb),ha,smoothstep(0.,.85,1.-E.a)),hp); hz+=T*(ha-hp); hp=ha; col+=T*(1.-ha)*E.rgb; T*=E.a;
  OVER(F,da.x) OVER(N,tN1) OVER(M,da.y) OVER(D,tD1) OVER(B,da.z)
  // thin dust is half moving, half still: say so by degrees, or neighbouring samples follow different motions and print their own grid
  float th=smoothstep(.92,.45,Ca), rep=1./mix(1./(sky&&!ground?5e4:max(tmax,1.)),1./max(tC,1.),th);
  info=vec2(min(rep,6e4),th*(1.+smoothstep(.25,.75,tw)));
  if(sky){
    vec3 bg;
    if(ground){ bg=farGround(ro+rd*tmax); ha=max(hazeAt(tmax,rd.y),hp); }
    else { vec4 an=anvil(ro,rd); bg=an.a<.999?mix(skyClear(rd),an.rgb,an.a):an.rgb; ha=max(hb,hp); }
    hz+=T*(ha-hp); col+=T*(1.-ha)*bg+hc*hz;
    return vec4(col+bow*(1.-.5*hz),0.);
  }
  ha=max(hazeAmount(tScene),hp); hz+=T*(ha-hp);
  return vec4(col+hc*hz+bow*(1.-.5*hz),T*(1.-ha));
}
`;

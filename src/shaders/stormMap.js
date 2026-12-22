// Storm-relative structure map, 16 km square centred on the vortex, recomputed every frame.
//   A: r cloud-base height above ground (m), g low-deck coverage, b rain 0..1, a turbulence (0 laminar .. 1 ragged)
//   B: r height below which the low sun reaches (m above ground), g hail, b distance-to-rear-edge glow 0..1, a unused
// Storm coordinates: X east, N north, origin at the vortex. World z = -N.
export const MAP_SIZE = 16000;

export const MAP_COMMON = /* glsl */`
#define MAPSZ ${MAP_SIZE}.
#define TAU 6.2831853
vec2 rot(vec2 p,float a){ float c=cos(a),s=sin(a); return vec2(c*p.x-s*p.y,s*p.x+c*p.y); }
// angular speed (rad/s) of the cloud pattern: the inner storm turns as one piece, the outer deck stands still, blended by radius
const float OM_TOR=.36, OM_DECK=.040;
float mesoOmega(float r2){ return OM_DECK*(1.-smoothstep(1500.,2900.,sqrt(r2))); }
`;

export const MAP_A = /* glsl */`
uniform vec4 uRot; uniform float uMapT;
float flowFbm(vec2 P,float sc,float off){ return mix(fbm2(rot(P,uRot.y)/sc+off),fbm2(P/sc+off),smoothstep(1500.,2900.,length(P))); }
void main(){
  vec2 P=(vUv-.5)*MAPSZ; float X=P.x, N=-P.y, r=length(P)+1e-3, th=atan(N,X);
  float R0=max(uTor.z,150.), I=uTor.w;
  float n1=fbm3o(P/2600.+3.1+uMapT*.0006), nf=flowFbm(P,620.,1.7), nf2=flowFbm(P,240.,9.2);

  // rain-free base rising outward, mid-level terraces spiralling round the mesocyclone
  float base=740.+320.*pow(clamp(r/7000.,0.,1.),1.2)+(n1-.5)*150.;
  float sp=(r-900.)/540.-th/TAU-uMapT*.006+(nf-.5)*1.5+(nf2-.5)*.5, st=floor(sp)+smoothstep(.5,.92,fract(sp));
  float meso=smoothstep(700.,1150.,r)*(1.-smoothstep(2500.,3900.,r));

  // wall cloud: lowered, two-tiered, ragged, centred a little toward the inflow side
  vec2 cw=P-vec2(90.,-120.); float rw=length(cw)*(1.+.22*(nf-.5)+.12*(nf2-.5));
  float wall=1.-smoothstep(600.,900.,rw);
  base-=165.*wall+55.*(1.-smoothstep(260.,470.,rw));
  // tail cloud reaching north-east toward the rain, and the long inflow band from the east-south-east
  vec2 e1=vec2(cos(.95),sin(.95)); float a1=dot(vec2(X,N),e1), s1=dot(vec2(X,N),vec2(-e1.y,e1.x))+a1*a1*.00009;
  float tail=smoothstep(450.,900.,a1)*(1.-smoothstep(2000.,3300.,a1))*exp(-pow(s1/max(250.-a1*.05,90.),2.));
  base-=tail*max(130.-a1*.03,30.)*(.7+.6*nf2);
  vec2 e2=vec2(cos(-.38),sin(-.38)); float a2=dot(vec2(X,N),e2), s2=dot(vec2(X,N),vec2(-e2.y,e2.x))-a2*a2*.00004+(n1-.5)*1100.+(nf-.5)*520.;
  float band=smoothstep(800.,1500.,a2)*(1.-smoothstep(5200.,7600.,a2))*exp(-pow(s2/950.,2.));
  base-=band*(20.+50.*nf2);

  // rear edge of the storm to the west / south-west, scalloped
  float se=dot(vec2(X,N),vec2(-.972,-.235))+(n1-.5)*1700.+(nf-.5)*380.;
  // the flank ends to the south too, well inside this map: past its border the last texel repeats and any edge turns into a ruled line
  // seen end-on from the road it is foreshortened thirty to one, so it takes bays kilometres deep to read as ragged at all
  float bay=clamp((fbm3o(vec2(X/4600.+7.,N/5200.+2.))-.5)*5200.,-1300.,1300.)+(n1-.5)*1900.+(nf-.5)*620.+(nf2-.5)*260.;
  float so=dot(vec2(X,N),vec2(.12,-.993))-900.+bay;
  // to the west the edge stands up as a sunlit wall; to the south it stays level and frays out over two miles, because a rim that
  // climbs while it thins is squeezed by the low viewing angle into a cut-out line
  vec2 ed=max(vec2(se,so)-3000.,0.); float wS=ed.y/(ed.x+ed.y+1.);
  float cov=1.-smoothstep(mix(4300.,3300.,wS),mix(5900.,6900.,wS),3000.+length(ed));
  { float lf=min(1.-cov,.66); base-=lf*lf*1500.*wS; }
  // rear-flank clear slot: the same hook as Storm.rfdAt, continued as a channel curling out to the rear edge
  float rr=r/R0*(1.+(nf-.5)*.85+(nf2-.5)*.45+(n1-.5)*.5); vec2 dn=P/r;
  float hook=smoothstep(.10,.90,dot(dn,vec2(-.62,.78))+(nf-.5)*.60+(nf2-.5)*.16)*smoothstep(1.5,2.3,rr)*(1.-smoothstep(4.2,6.5,rr));
  vec2 cd=normalize(mix(vec2(-.62,.78),vec2(-.96,.28),smoothstep(700.,3600.,r)));
  float chan=smoothstep(.78,1.,dot(dn,cd)+(nf-.5)*.30+(nf2-.5)*.08+(n1-.5)*.24)*smoothstep(2.6*R0,5.5*R0,r);
  float sm=max(hook,chan), slot=clamp(max(hook*.95,chan*.9)+(nf2-.5)*.30*sm,0.,1.);
  cov*=1.-.66*slot;
  // the terraces end where the dry slot has eaten the deck: on a rim seen edge-on they would read as grooves
  base+=54.*(st-sp+.3)*(.35+1.3*nf2)*meso*(1.-smoothstep(.02,.35,slot));

  // precipitation: Storm.rainAt()
  float ex=(X-1500.)/2600., en=(N-2300.)/1700.;
  float core=exp(-(ex*ex+en*en)*1.15)*1.25;
  float hookR=1180.-260.*clamp((th-1.2)/2.6,0.,1.), hw=(r-hookR)/330.;
  float hk=exp(-hw*hw)*smoothstep(.55,1.3,th)*.95;
  float wr=(r-hookR*.92)/250.; float wrap=exp(-wr*wr)*(1.-smoothstep(-2.9,-2.,th))*.55;
  float fr=(r-900.)/800.; float fringe=.055*exp(-fr*fr);
  float rain=clamp(max(max(core,hk),max(wrap,fringe))*(.55+.45*I),0.,1.);

  float edge=smoothstep(0.,.5,slot)*(1.-smoothstep(.5,1.,slot));
  float turb=clamp(.62+.5*edge+.3*rain-.45*band-.3*meso*(1.-wall)+.25*wall+(nf-.5)*.5+(fbm2(P/1900.+17.3)-.5)*1.7*(1.-wall),.06,1.);
  o=vec4(base,cov,rain,turb);
}`;

export const MAP_B = /* glsl */`
uniform sampler2D tMapA;
void main(){
  vec4 m=texture(tMapA,vUv);
  vec2 sd=normalize(uSunDir.xz)/MAPSZ; float tanEl=uSunDir.y/length(uSunDir.xz);
  // walk toward the sun: light reaches this column only below every cloud base on the way, less the sun's climb
  float h=4000., s=45., edge=0.;
  for(int i=0;i<44;i++){
    vec2 uv=vUv+sd*s; if(uv.x<0.||uv.x>1.||uv.y<0.||uv.y>1.) break;
    vec4 a=texture(tMapA,uv);
    h=min(h,mix(4000.,a.r-s*tanEl,smoothstep(.12,.5,a.g)));
    edge+=a.g*s*.1; s*=1.1;
  }
  // the walk covers 3 km; further downstream there is still more storm between this column and the sun
  h-=520.*smoothstep(1500.,4600.,-dot((vUv-.5)*MAPSZ,normalize(uSunDir.xz)));
  float hail=smoothstep(.55,.95,m.b);
  o=vec4(h,hail,exp(-edge/2600.),1.);
}`;

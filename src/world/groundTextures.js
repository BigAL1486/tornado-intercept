// Shared by terrain.js, grass.js and corn.js: baked ground materials, the GLSL that decides what grows where,
// how tall it stands and what colour it is, and the hook that lets every vegetal shader light a stand of
// plants the same way. The terrain's far field and the plant geometry must agree exactly or the hand-off shows.
import { bakeSurface } from '../render/bake.js';
import { patchStandard } from '../shaders/common.js';

// ---------------------------------------------------------------- baked ground surfaces
const SEGS = /* glsl */`
// Nearest of the random fibres scattered on a tiling lattice; the lattice is bent first so no fibre is ruler straight.
// Returns distance in lattice units; t = position along the fibre -1..1, id = which fibre.
float fibres(vec2 uv, float per, float seed, float len, float curl, out float id, out float t){
  uv+=curl/per*vec2(tnoise(uv,per*.5,seed+40.)-.5,tnoise(uv,per*.5,seed+41.)-.5);
  vec2 p=uv*per, i=floor(p), f=fract(p); float best=9.; id=0.; t=0.;
  for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){ vec2 o=vec2(x,y), c=mod(i+o,per); vec3 h=hash32(c+seed*7.7);
    float a=h.z*6.2832; vec2 d=vec2(cos(a),sin(a)), q=f-o-h.xy; float tt=clamp(dot(q,d),-len,len), dd=length(q-d*tt);
    if(dd<best){ best=dd; id=hash12(c+seed*3.3+.5); t=tt/len; } }
  return best; }
`;

// Loose road gravel thrown off the wheel paths: crushed limestone and chert, 4 to 30 mm, lying in pale fines
// that bury most of each stone. The tile is 2.4 m, so a texel is about a millimetre. 1.0 of height is ~3 cm.
const GRAVEL = /* glsl */`
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float metal, out float ao){
  float n1=tfbm(uv,5.,1.), n2=tfbm(uv,24.,5.), n3=tnoise(uv,512.,3.), n4=tnoise(uv,190.,4.);
  vec3 fines=mix(vec3(.41,.365,.29),vec3(.58,.53,.44),n1*.6+n2*.4)*(.90+.2*n3);
  // how deep the fines lie: where they are deep only the biggest stones show
  float fill=.20+.30*tfbm(uv,9.,7.)+.10*n2;
  float h=fill*.55+.03*n4+.02*n3, shade=1.;
  albedo=fines; rough=.96;
  for(int k=0;k<4;k++){
    float per=k==0?34.:k==1?64.:k==2?128.:288., amp=k==0?.52:k==1?.40:k==2?.25:.12, keep=k==0?.09:k==1?.42:k==2?.78:.92, fk=float(k);
    vec2 wp=uv+.35/per*vec2(tnoise(uv,per*2.,7.+fk),tnoise(uv,per*2.,9.+fk));
    vec3 w=tworley(wp,per,11.+fk*3.);
    float id2=fract(w.z*17.31), r=mix(.2,.58,id2*id2);            // most stones are small for their size class
    // a stone is a dome cut by its neighbours' faces, so shapes are angular and no two alike
    float dome=sqrt(max(1.-(w.x/r)*(w.x/r),0.))*smoothstep(.02,.16,w.y-w.x);
    float top=amp*(.45+.55*id2)*dome*(.92+.08*sin(w.z*91.+dot(wp*per,vec2(cos(w.z*40.),sin(w.z*40.)))*3.1));
    float m=step(1.-keep,fract(w.z*5.13))*smoothstep(0.,.035,top-fill*amp*1.25);
    float s=fract(w.z*7.77);
    vec3 st=s<.4?vec3(.50,.475,.41):s<.68?vec3(.45,.395,.30):s<.86?vec3(.36,.345,.32):s<.95?vec3(.33,.28,.22):vec3(.16,.15,.14);
    st*=(.80+.4*tnoise(uv,min(per*5.,420.),2.+fk))*(.86+.28*dome);
    // dust sits on the flat tops
    st=mix(st,fines*1.04,.35*smoothstep(.55,.95,dome)*step(s,.85));
    albedo=mix(albedo,st,m); h=mix(h,fill*.55+top,m); rough=mix(rough,.78-.14*s,m);
    shade*=1.-.35*smoothstep(.0,.05,top-fill*amp*1.25)*(1.-m);     // a dark line of shadow where a stone meets the fines
  }
  albedo*=shade;
  height=clamp(h,0.,1.); metal=0.; ao=mix(.7,1.,smoothstep(.12,.45,h))*shade;
}`;

// The packed wheel path: caliche fines rolled hard and nearly flat, grit standing a millimetre proud, a few stones
// pressed flush, hairline crazing where it dried. 1.0 of height is about 1.5 cm; the tile is 1.9 m.
const PACKED = /* glsl */`
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float metal, out float ao){
  float n=tfbm(uv,4.,2.), mid=tfbm(uv,22.,4.), fine=tfbm(uv,90.,6.);
  // sand grains: scattered, never on a lattice
  vec3 s1=tworley(uv,330.,41.), s2=tworley(uv,170.,43.);
  float grit=step(.55,s1.z)*(1.-smoothstep(.15,.42,s1.x))+step(.7,s2.z)*(1.-smoothstep(.15,.4,s2.x));
  albedo=mix(vec3(.42,.375,.30),vec3(.58,.53,.44),n*.55+mid*.45)*(.93+.14*fine)*(1.+.12*grit*(fract(s1.z*9.1)-.4));
  float h=.5+.16*(tfbm(uv,7.,6.)-.5)+.07*(mid-.5)+.035*(fine-.5)+.035*grit;
  rough=mix(.80,.93,fine);
  // polished, slightly darker skins where tyres have burnished the damp fines
  float skin=smoothstep(.52,.7,tfbm(uv,11.,14.)); albedo*=1.-.09*skin; rough-=.12*skin; h+=.012*skin;
  for(int k=0;k<3;k++){ float per=k==0?26.:k==1?58.:140., fk=float(k);
    vec3 w=tworley(uv+.3/per*vec2(tnoise(uv,per*2.,3.+fk),tnoise(uv,per*2.,5.+fk)),per,31.+fk*5.);
    float keep=k==0?.07:k==1?.16:.3, r=mix(.25,.5,fract(w.z*17.3));
    float m=step(1.-keep,fract(w.z*5.13))*(1.-smoothstep(r*.72,r,w.x))*smoothstep(.02,.12,w.y-w.x);
    float s=fract(w.z*7.77);
    vec3 st=s<.5?vec3(.58,.555,.49):s<.72?vec3(.47,.385,.27):s<.9?vec3(.36,.35,.335):vec3(.19,.17,.15);
    albedo=mix(albedo,st*(.85+.3*tnoise(uv,per*6.,2.)),m*.85); h+=m*(.05+.07*fract(w.z*3.1))*(1.-.5*w.x/r); rough=mix(rough,.74,m);
    albedo*=1.-.18*(1.-smoothstep(r,r*1.25,w.x))*(1.-m)*step(1.-keep,fract(w.z*5.13));
  }
  vec3 c=tworley(uv+.03*vec2(tnoise(uv,14.,12.),tnoise(uv,14.,13.)),9.,21.);
  float crack=(1.-smoothstep(0.,.018,c.y-c.x))*smoothstep(.55,.8,tnoise(uv,3.,30.));
  h-=crack*.022; albedo*=1.-crack*.30;
  height=clamp(h,0.,1.); metal=0.; ao=1.-crack*.5;
}`;

// Field soil: silt loam in clods and crumbs with a litter of old straw. 1.0 of height is about 4 cm.
const SOIL = SEGS + /* glsl */`
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float metal, out float ao){
  float n=tfbm(uv,4.,3.), fine=tfbm(uv,40.,6.), grit=tnoise(uv,380.,9.);
  vec3 w=tworley(uv+.02*vec2(tnoise(uv,30.,1.),tnoise(uv,30.,2.)),18.,5.), w2=tworley(uv,50.,8.), w3=tworley(uv,120.,4.);
  float clod=(1.-smoothstep(0.,.62,w.x))*(.5+.5*w.z), clod2=(1.-smoothstep(0.,.6,w2.x))*(.4+.6*w2.z), clod3=(1.-smoothstep(0.,.6,w3.x))*w3.z;
  float h=.12+.32*clod+.16*clod2+.07*clod3+.09*fine;
  albedo=mix(vec3(.105,.074,.050),vec3(.215,.160,.112),n*.55+clod*.45)*(.8+.4*fine)*(.92+.16*grit);
  rough=.93; ao=mix(.55,1.,smoothstep(.1,.45,h));
  for(int k=0;k<7;k++){ float fk=float(k), per=k==0?6.:k==1?9.:k==2?12.:k==3?16.:k==4?21.:k==5?27.:34., id, t;
    float d=fibres(uv+.013*fk,per,3.+fk,.46,.22,id,t); float wd=per*(.00055+.00065*id);      // broken straw is 2 to 4 mm across whatever its length, and stiff
    float m=(1.-smoothstep(wd*.5,wd,d))*step(.34,id);
    vec3 straw=mix(vec3(.46,.38,.22),vec3(.27,.21,.125),fract(id*5.3))*(.75+.5*fract(id*11.7));
    albedo=mix(albedo,straw,m); h=mix(h,max(h,.33+.06*fk)+.03*(1.-d/wd),m); rough=mix(rough,.74,m); albedo*=1.-.30*(1.-smoothstep(wd,wd*2.6,d))*(1.-m)*step(.34,id); ao=mix(ao,1.,m);
  }
  height=clamp(h,0.,1.); metal=0.;
}`;

// What lies under roadside grass: a felt of dead blades, grey-buff and bleached, every one bent, over dark damp
// earth, with new green shoots coming through. 1.0 of height is about 3 cm; the tile is 1.3 m.
const THATCH = SEGS + /* glsl */`
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float metal, out float ao){
  float n=tfbm(uv,5.,4.), fine=tfbm(uv,64.,2.);
  albedo=mix(vec3(.040,.032,.022),vec3(.085,.068,.045),n)*(.8+.4*fine); float h=.08+.1*fine; rough=.95; ao=.5;
  for(int k=0;k<11;k++){ float fk=float(k), per=5.+fk*4.3, id, t;
    float d=fibres(uv+.019*fk,per,5.+fk,.62,.22+.05*fk,id,t);          // cured blades lie flat and nearly straight
    float wd=(.0075+.010*id)*(1.-.75*t*t)*(.75+.03*per);              // tapered, and finer in the upper layers
    float m=1.-smoothstep(wd*.45,wd,d);
    float g=step(.80,fract(id*3.7))*step(4.5,fk);                      // only the youngest layers are alive
    vec3 dry=mix(mix(vec3(.37,.325,.225),vec3(.215,.175,.115),fract(id*7.1)),vec3(.50,.47,.385),step(.82,fract(id*9.3)));
    vec3 blade=mix(dry,mix(vec3(.105,.150,.050),vec3(.17,.21,.075),fract(id*5.9)),g)*(.72+.56*fract(id*13.3));
    blade*=(.62+.38*fk/10.)*(1.-.35*smoothstep(.5,1.,d/wd));          // rounded: darker at the edges
    albedo=mix(albedo,blade,m); h=mix(h,.16+.075*fk+.07*(1.-d/wd),m); rough=mix(rough,.7,m); ao=mix(ao,.55+.45*fk/10.,m);
  }
  height=clamp(h,0.,1.); metal=0.;
}`;

// Not a material but three grey-scale pictures of a canopy seen from above, one per channel, used to give the
// far-field shading the grain of the real thing: R ripe wheat heads, G mixed grass sward, B four rows of corn
// (tile = 3.04 m across the rows). Height (alpha) is a soft clump mask.
const CANOPY = SEGS + /* glsl */`
float leafSeg(vec2 q, vec2 a, vec2 b, float w0, out float t){ vec2 d=b-a; t=clamp(dot(q-a,d)/dot(d,d),0.,1.); return length(q-a-d*t)/max(w0*(1.-t*t*.9)*smoothstep(0.,.12,t+.03),1e-4); }
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float metal, out float ao){
  // wheat: nodding heads lie every way but mostly downwind, bright on dark gaps
  float wv=.16, gv=.10, id, t;
  for(int k=0;k<7;k++){ float fk=float(k), per=17.+fk*6.;
    float d=fibres(uv+.031*fk,per,2.+fk,.42,.5,id,t); float wd=.085*(1.-.5*t*t);
    float m=1.-smoothstep(wd*.4,wd,d); wv=mix(wv,(.36+.64*fract(id*7.3))*(.55+.45*fk/6.),m); }
  // sward: long fine blades, strongly curled, a few seed heads as pale dots
  for(int k=0;k<9;k++){ float fk=float(k), per=7.+fk*5.;
    float d=fibres(uv+.017*fk,per,31.+fk,.5,2.2,id,t); float wd=(.02+.02*id)*(1.-.8*t*t)*(.7+.03*per);
    float m=1.-smoothstep(wd*.4,wd,d); gv=mix(gv,(.3+.7*fract(id*5.1))*(.45+.55*fk/8.),m); }
  { vec3 w=tworley(uv,70.,3.); gv=mix(gv,1.,step(.93,w.z)*(1.-smoothstep(.1,.22,w.x))); }
  // corn: plants every 19 cm along rows 76 cm apart, each with arched leaves reaching across the row
  vec2 q=uv*vec2(4.,16.); vec2 ci=floor(q); float cv=.07, top=-1.;
  for(int y=-3;y<=3;y++) for(int x=-1;x<=1;x++){ vec2 o=vec2(x,y), c=mod(ci+o,vec2(4.,16.)); vec3 hh=hash32(c+3.7);
    vec2 root=ci+o+vec2(.5+(hh.x-.5)*.08,.5+(hh.y-.5)*.5);
    for(int l=0;l<5;l++){ vec3 lh=hash32(c*7.3+float(l)*3.1+9.);
      float side=mod(float(l),2.)<.5?1.:-1., ang=(lh.x-.5)*1.5+(hh.z-.5)*.9, len=mix(.28,.66,lh.y)*(1.-.09*float(l));
      vec2 dir=vec2(cos(ang)*side,sin(ang)*4.)*len;                        // in lattice units (x 0.76 m, y 0.19 m)
      float tt; vec2 pq=(q-root); float d=leafSeg(pq*vec2(1.,.25),vec2(0.),dir*vec2(1.,.25),.062,tt);
      float lvl=4.-float(l)+lh.z;                                            // the youngest leaves lie over the older ones
      if(d<1.&&lvl>top){ float rib=1.-smoothstep(0.,.18,d), lum=(.40+.45*lh.z)*(.6+.4*tt)*(1.-.4*d*d)+rib*.2;
        cv=mix(cv,lum,1.-smoothstep(.8,1.,d)); top=lvl; } } }
  albedo=vec3(wv,gv,cv);
  // mottling for the far canopy: scattered soft blobs at three sizes, even across the tile so that it can repeat
  // unseen (one octave of lattice noise shows as a grid from the air, and any broad tone shows the tile itself)
  height=clamp(.5+1.5*((.36-tworley(uv,5.,31.).x)*.45+(.36-tworley(uv,11.,33.).x)*.33+(.36-tworley(uv,23.,35.).x)*.22)+.25*(tfbm(uv,37.,12.)-.5),0.,1.);
  rough=1.; metal=0.; ao=1.;
}`;

/** Bake the ground materials. Returns `{gravel, packed, soil, thatch, canopy}`, each `{map, normalMap, ormMap}`. */
export function bakeGround(renderer, quality) {
  const aniso = quality.aniso || 8;
  return {
    gravel: bakeSurface(renderer, GRAVEL, { size: 2048, strength: 11, aniso }),
    packed: bakeSurface(renderer, PACKED, { size: 2048, strength: 5, aniso }),
    soil: bakeSurface(renderer, SOIL, { size: 1024, strength: 9, aniso }),
    thatch: bakeSurface(renderer, THATCH, { size: 1024, strength: 7, aniso }),
    canopy: bakeSurface(renderer, CANOPY, { size: 1024, strength: 1, aniso }),
  };
}

// ---------------------------------------------------------------- what grows where, how tall, what colour
// Needs GLSL_COMMON (patchStandard supplies it). Crop types: 0 ripe wheat, 1 native pasture, 2 row corn,
// 3 stubble, 4 roadside verge and ditch.
export const ROW = 0.76;          // corn row spacing, metres; four wheat drill rows
export const GLSL_GROUND = /* glsl */`
#ifndef TI_GROUND
#define TI_GROUND
const float ROWW=${ROW.toFixed(3)};
// Ragged edges, so nothing in the landscape ends on a ruler line: broad scallops where traffic cuts the corner
// or grass creeps in, finer teeth on top.
float roadRag(vec2 p){ return (vnoise(p*.11+5.)-.5)*1.5+(vnoise(p*.43)-.5)*.9+(vnoise(p*2.3)-.5)*.3; }
// A drill or planter runs nearly straight, so field edges only wander a little.
float fieldEdge(vec2 p){ return REDGE+(vnoise(p*.045+3.7)-.5)*.9+(vnoise(p*.31)-.5)*.2; }
vec2 fieldWobble(vec2 p){ return vec2(vnoise(p*.05+11.),vnoise(p*.05+27.))*.8-.4; }
// Field type and row direction (0 rows run north-south, 1 east-west) at q = p + fieldWobble(p).
float fieldTypeR(vec2 q){ return fieldType(q); }
// Corn is planted across the slope here, which is east-west: from a north-south road you look down the rows.
float fieldRowDir(vec2 q){ vec2 c=floor((q-vec2(RNS,REW))/(RL*.5)); float t=fieldType(q); return t>1.5&&t<2.5?1.:step(.5,hash12(c+3.1)); }
// What grows at p, including the verge; rdm = distance to the nearest road centreline.
float cropType(vec2 p,float rdm){ return (rdm<14.&&rdm<fieldEdge(p))?4.:fieldTypeR(p+fieldWobble(p)); }
// Gust fronts roll downwind as broad bands with finer cat's-paws riding on them. 0..1
float gustAt(vec2 p){
  const vec2 d=vec2(-.646,-.763);     // ambient inflow direction (matches windAt far from the vortex)
  vec2 q=vec2(dot(p,d),dot(p,vec2(-d.y,d.x))); float t=uTime*9.5;
  return .62*vnoise(vec2((q.x-t)*.038,q.y*.016))+.38*vnoise(vec2((q.x-t*1.25)*.115,q.y*.052+5.));
}
// Lean of a stalk in radians for a horizontal wind speed; near-flat lodging in tornadic wind.
float windLean(float s){ return 1.5*s*s/(s*s+400.); }
// Slow colour drift across a field: soil moisture, ripeness, old terraces.
float patchTone(vec2 p){ return .55*vnoise(p*.011+4.)+.30*vnoise(p*.037)+.15*vnoise(p*.14+9.); }
// Height of the standing canopy for a type, before damage; pt = patchTone.
float typeHeight(float type,float pt){ return type<.5?.74+.10*pt:type<1.5?.30+.16*pt:type<2.5?1.24+.34*pt:type<3.5?.11:.26; }
// Canopy height at p, for shadows and the far shell. Cheap: no yards, no fine detail.
float cropHeight(vec2 p){
  float rdm=roadDist(p), fe=fieldEdge(p);
  if(rdm<fe-1.) return .2*smoothstep(RHALF+.5,RHALF+3.,rdm);
  float type=fieldTypeR(p+fieldWobble(p));
  return mix(.26,typeHeight(type,patchTone(p)),smoothstep(fe-.15,fe+.25,rdm))*(1.-damageAt(p));
}
// The same without the slow height drift or the edge's fine wander, for shadow probes.
float cropHeightFast(vec2 p){
  float rdm=roadDist(p), fe=REDGE+(vnoise(p*.045+3.7)-.5)*.9;
  if(rdm<fe-1.) return .2*smoothstep(RHALF+.5,RHALF+3.,rdm);
  return mix(.26,typeHeight(fieldTypeR(p),.5),smoothstep(fe-.15,fe+.25,rdm))*(1.-damageAt(p));
}
// Beyond the range where single plants can be told apart, the ground itself is drawn raised to just under the
// canopy top (a shell), and the plant cards only add the fringe above it. That gives distant fields their real
// height: they hide what stands behind them and have a wall at the edge. Returns the raised fraction of the height.
float shellLift(float type,float d){
  return type<.5?.84*smoothstep(15.,40.,d):type<1.5?.55*smoothstep(25.,70.,d):type<2.5?.93*smoothstep(60.,135.,d):0.; }
// How much of the low sun reaches P through the crops upwind of it: 1 open, 0 in the stand's shadow.
// A few probes along the ray are enough because a field is either in the way or it is not.
// yard: this piece of ground has a driveway or farmyard on it, where nothing stands to cast a shadow.
float cropSun(vec3 P,float ground,float yard){
  vec2 s=normalize(uSunDir.xz); float tanE=uSunDir.y/max(length(uSunDir.xz),1e-3), vis=1., rag=yard>.5?(vnoise(P.xz*1.7)*.6+vnoise(P.xz*4.9+7.)*.4-.5)*.62:0.;   // the edge of a stand's shadow is as ragged as its ears
  // (the plains are level enough over 12 m that the ground under the probes is taken as the ground here)
  for(int i=0;i<5;i++){ float d=i==0?1.2:i==1?3.2:i==2?5.4:i==3?7.4:12.5; vec2 q=P.xz+s*d; float h=cropHeightFast(q);
    if(yard>.5) h*=1.-smoothstep(.15,.5,yardMask(q));
    vis=min(vis,1.-smoothstep(-.1,.14,ground+h+rag-(P.y+d*tanE))); }
  return vis;
}
// Roadside grass is a patchwork of living green and last year's cured growth.
float vergeClump(vec2 p){ return vnoise(p*.55+5.)*.6+vnoise(p*2.1)*.4; }
vec3 vergeTone(float dry){ return mix(vec3(.082,.118,.042),vec3(.325,.29,.20),dry); }
// Mean colour of the standing canopy seen from a distance (linear albedo).
vec3 canopyColor(float type, vec2 p){
  // (two turned octaves: one octave of value noise shows its square lattice across a whole field from the air)
  float t=patchTone(p), f=.5*vnoise(p*.6+2.)+.5*vnoise(mat2(.8,.6,-.6,.8)*p*.87+9.);
  if(type<.5){
    // pale straw; greener-gold where it ripened late in the swales, grey-tan on the thin ground
    vec3 c=mix(vec3(.44,.345,.178),vec3(.54,.438,.238),t);
    c=mix(c,vec3(.40,.385,.20),.55*smoothstep(.52,.74,vnoise(p*.0075+31.)+.25*vnoise(p*.05+3.)));
    c=mix(c,vec3(.46,.40,.265),.5*smoothstep(.55,.8,vnoise(p*.019+57.)));
    return c*(.93+.14*f);
  }
  if(type<1.5) return mix(mix(vec3(.105,.125,.052),vec3(.285,.245,.150),smoothstep(.3,.7,t+.25*(f-.5))),vec3(.19,.19,.09),.25);
  if(type<2.5) return mix(vec3(.052,.100,.054),vec3(.074,.130,.062),t)*(.9+.2*f);
  if(type<3.5) return mix(vec3(.36,.30,.19),vec3(.46,.39,.255),t);
  // verge: olive brome with cured seed heads in clumps a pace or two across
  return mix(vergeTone(smoothstep(.35,.65,vergeClump(p))),mix(vec3(.105,.140,.050),vec3(.300,.265,.165),smoothstep(.3,.72,t*.55+f*.5)),.5);
}
// Gust fronts show as moving bands of sheen (honami); plants and terrain must apply the same factor.
float gustTone(float type,float g){ return type<.5?.86+.28*g:(type>2.5&&type<3.5)?1.:.93+.14*g; }
// Fraction of the ground hidden by the crop when seen from standing height.
float canopyCover(float type){ return type<.5?1.:type<1.5?.86:type<2.5?.9:type<3.5?.32:.9; }
// Light from the low sun on a stand of thin upright stalks. V points at the viewer, L at the sun.
// Faces toward the sun are lit; looking into the sun the stand glows with transmitted light.
vec3 vegSun(vec3 alb, vec3 V, vec3 L){
  float c=dot(normalize(V.xz+vec2(1e-4)),normalize(L.xz+vec2(1e-4)));
  float front=.5+.5*c, back=1.-front;
  vec3 thru=alb*vec3(1.16,1.06,.84);
  return (alb*(.15+.42*front*front)+thru*back*back*.40)*.3183;
}
#endif
`;

/**
 * patchStandard plus two fragment globals for vegetation-style lighting:
 *   tiSunMul  write before lighting to scale the direct sun (micro-shadowing, standing water)
 *   tiSun     read in fragOut: the sun's radiance after the shadow map and the vortex's shadow
 */
export function patchGround(mat, U, hooks, uniforms, key) {
  patchStandard(mat, U, { ...hooks, fragPars: `${GLSL_GROUND}\nvec3 tiSun=vec3(0.); float tiSunMul=1.;\n${hooks.fragPars || ''}`, vertPars: `${GLSL_GROUND}\n${hooks.vertPars || ''}` }, uniforms, key);
  const base = mat.onBeforeCompile;
  mat.onBeforeCompile = (s, r) => {
    base(s, r);
    const f = s.fragmentShader, at = f.indexOf('getDirectionalLightInfo( directionalLight, directLight );'), call = f.indexOf('RE_Direct(', at);
    if (at < 0 || call < 0) return;
    s.fragmentShader = `${f.slice(0, call)}\n#if UNROLLED_LOOP_INDEX == 0\n directLight.color*=tiSunMul; tiSun=directLight.color;\n#endif\n${f.slice(call)}`;
  };
  return mat;
}

// Baked PBR surfaces for the farmsteads and the debris that comes off them. Everything tiles at 1 m per uv unit
// unless noted (timber: 0.16 m wide boards), so geometry UVs are simply metres. Corrugation itself is real geometry; these
// surfaces only carry paint, rust, dirt, dents and fasteners.
import { bakeSurface } from '../render/bake.js';

const HEAD = /* glsl */`
float ridge(float x,float w){ return smoothstep(w,0.,abs(x)); }
float lum3(vec3 c){ return dot(c,vec3(.299,.587,.114)); }
`;

// Faded barn-red painted corrugated iron: 9 ridges per metre across u, v runs down the sheet.
const RED_IRON = HEAD + /* glsl */`
void surface(vec2 uv,out vec3 a,out float h,out float r,out float m,out float ao){
  float crest=.5+.5*cos(uv.x*9.*6.28318);
  float big=tfbm(uv,5.,1.), mid=tfbm(uv,13.,2.);
  float streak=tnoise2(uv,vec2(61.,3.),3.), streak2=tnoise2(uv,vec2(17.,2.),4.);
  vec3 red=vec3(.118,.046,.040)*(.78+.40*big);
  // sun-chalked, faded crests and patchy bleaching
  float chalk=(.22+.5*smoothstep(.3,.8,mid))*(.45+.55*crest);
  vec3 c=mix(red,vec3(.215,.145,.13),chalk);
  c*=1.-.40*smoothstep(.55,.92,streak)*(1.-.4*crest);
  c*=1.-.22*smoothstep(.5,.9,streak2);
  // chips and rust, worst on crests where hail and handling hit
  float chip=tfbm(uv,23.,5.)*.62+tnoise(uv,71.,6.)*.38;
  float rust=smoothstep(.57,.76,chip+.05*crest+.10*(streak-.5));
  float bare=smoothstep(.76,.86,chip+.06*crest);
  vec3 rustC=mix(vec3(.075,.04,.026),vec3(.17,.085,.045),tnoise(uv,47.,7.));
  c=mix(c,rustC,rust);
  c=mix(c,vec3(.22,.19,.17),bare*.55);
  // screw heads on every crest, rust tears running down from them
  vec2 q=vec2((fract(uv.x*9.+.5)-.5)/9.,uv.y-.5);
  float sd=length(q);
  float head=(1.-smoothstep(.009,.013,sd)), ring=(1.-smoothstep(.012,.016,sd))-head;
  float drip=(1.-smoothstep(.0,.006,abs(q.x)-.0015*tnoise(uv,40.,8.)))*step(q.y,0.)*exp(q.y*5.)*(.5+.5*tnoise(uv,90.,9.));
  c=mix(c,vec3(.085,.04,.024),drip*.6);
  c=mix(c,vec3(.10,.10,.10),head); c=mix(c,vec3(.05,.015,.01),ring*.7);
  // dents: soft low-frequency craters
  vec3 w=tworley(uv,3.,11.); float dent=(1.-smoothstep(.0,.36,w.x))*step(.55,w.z);
  c*=1.-.16*dent;
  a=c;
  h=.5+.12*(big-.5)-.22*rust+.12*dent*-1.+.1*head+.06*ring-.08*bare;
  r=mix(mix(.50,.78,chalk),.92,rust); r=mix(r,.4,bare);
  m=bare*.8; ao=.88+.12*crest-.1*rust;
}`;

// Galvanised corrugated: dull zinc, big spangle crystals, white oxide bloom, rust at laps and fasteners.
const GALV = HEAD + /* glsl */`
void surface(vec2 uv,out vec3 a,out float h,out float r,out float m,out float ao){
  float crest=.5+.5*cos(uv.x*9.*6.28318);
  vec3 w=tworley(uv,9.,3.);
  float spang=w.z, edge=smoothstep(.0,.06,w.y-w.x);
  float big=tfbm(uv,6.,4.), mid=tfbm(uv,17.,5.);
  vec3 zinc=vec3(.40,.415,.415)*(.74+.34*spang)*(.88+.2*big);
  zinc=mix(zinc,vec3(.42,.43,.42),smoothstep(.62,.88,mid)*.45);               // white zinc oxide bloom
  float dirt=smoothstep(.5,.92,tnoise2(uv,vec2(53.,3.),6.))*.5+smoothstep(.55,.95,tnoise2(uv,vec2(15.,2.),7.))*.35;
  zinc*=1.-dirt*.5; zinc=mix(zinc,zinc*vec3(.9,.8,.62),dirt*.5);
  float rustN=tfbm(uv,19.,8.)*.6+tnoise(uv,63.,9.)*.4;
  float rust=smoothstep(.74,.9,rustN)*.8;
  vec2 q=vec2((fract(uv.x*9.+.5)-.5)/9.,uv.y-.5); float sd=length(q);
  float head=(1.-smoothstep(.009,.013,sd));
  float drip=(1.-smoothstep(.0,.006,abs(q.x)))*step(q.y,0.)*exp(q.y*5.)*(.5+.5*tnoise(uv,90.,10.));
  vec3 rustC=mix(vec3(.070,.036,.022),vec3(.145,.078,.042),tnoise(uv,43.,11.));
  vec3 c=mix(zinc,rustC,max(rust,drip*.7));
  c=mix(c,vec3(.14),head*.7);
  a=c; h=.5+.1*(spang-.5)*edge-.2*rust+.1*head;
  r=mix(.42+.25*dirt,.92,max(rust,drip*.7)); m=mix(.88,0.,max(rust,drip*.7)); ao=.9+.1*crest;
}`;

// Weathered grey-brown timber. u across a 0.16 m face, v along 1 m of length.
const TIMBER = HEAD + /* glsl */`
void surface(vec2 uv,out vec3 a,out float h,out float r,out float m,out float ao){
  float warp=tnoise2(uv,vec2(3.,3.),1.)*1.3+tnoise2(uv,vec2(7.,9.),2.)*.4;
  float rings=.5+.5*sin((uv.x*7.+warp)*6.28318);
  float fine=tnoise2(uv,vec2(40.,6.),3.);
  float big=tfbm(uv,4.,4.);
  vec3 silver=vec3(.30,.265,.225), brown=vec3(.19,.135,.095);
  vec3 c=mix(brown,silver,smoothstep(.15,.85,big*.7+fine*.5-.1+.08*rings));
  c*=.82+.3*fine-.12*rings;
  // checks: long drying cracks along the grain
  float ck=tnoise2(uv,vec2(11.,3.),5.), crack=(1.-smoothstep(.0,.035,abs(ck-.5)))*smoothstep(.3,.7,tnoise2(uv,vec2(5.,5.),6.));
  c*=1.-.65*crack;
  // knots
  vec3 w=tworley(uv*vec2(1.,.16),2.,7.); float knot=(1.-smoothstep(.0,.2,w.x))*step(.72,w.z);
  c=mix(c,vec3(.07,.045,.03),knot*.8);
  // nail heads with rust-black stains running down the board
  vec2 n1=vec2(.24,.5), n2=vec2(.76,.5);
  vec2 d1=uv-n1, d2=uv-n2;
  float stain=0.; for(int i=0;i<2;i++){ vec2 d=i==0?d1:d2; stain+=(1.-smoothstep(.0,.07,abs(d.x)))*step(d.y,0.)*exp(d.y*3.5)*(.4+.6*tnoise(uv,30.,8.+float(i))); }
  c=mix(c,vec3(.06,.05,.045),clamp(stain,0.,1.)*.6);
  float nail=(1.-smoothstep(.008,.012,min(length(d1*vec2(1.,.16)),length(d2*vec2(1.,.16)))*2.));
  c=mix(c,vec3(.03),nail);
  a=c; h=.5+.1*(rings-.5)+.08*fine-.35*crack-.12*knot;
  r=.86+.1*fine; m=0.; ao=1.-.55*crack-.2*knot;
}`;

// Lap siding at 100 mm exposure, v upward: each board's thick butt is at the bottom of its course and its top is tucked
// under the board above. Only what may repeat every metre lives here; butt joints, board tone and the large wear patches
// are added per wall in the material so nothing distinctive tiles.
const CLAP = HEAD + /* glsl */`
void surface(vec2 uv,out vec3 a,out float h,out float r,out float m,out float ao){
  float vc=uv.y*10., ci=floor(vc), f=fract(vc);
  float under=smoothstep(.80,.99,f);
  float grain=tnoise2(uv,vec2(5.,230.),2.), fine=tnoise2(uv,vec2(40.,400.),3.), big=tfbm(uv,4.,3.), mid=tfbm(uv,11.,7.);
  vec3 paint=vec3(.60,.59,.545)*(.95+.07*grain)*(.94+.12*big);
  // alligatored film where the paint is old and thick
  vec3 w=tworley(uv*vec2(1.,2.2),38.,5.); float crk=(1.-smoothstep(.0,.06,w.y-w.x))*smoothstep(.45,.7,mid);
  paint*=1.-.26*crk;
  // bare silvered wood along the butt edge and in small flakes
  float flake=smoothstep(.68,.80,tfbm(uv,9.,4.)*.7+.24*(1.-f)*(1.-f)+.12*(fine-.5));
  vec3 wood=mix(vec3(.17,.155,.135),vec3(.30,.28,.25),grain)*(.85+.3*fine);
  vec3 c=mix(paint,wood,flake);
  // grime settles on the top of each lap and washes a little way down the board below
  float st=tnoise2(uv,vec2(70.,3.),6.);
  c*=1.-.16*smoothstep(.55,1.,f)*(.5+.5*st)-.08*smoothstep(.6,.95,st)*(1.-f);
  vec2 nq=vec2((fract(uv.x*2.5+.5)-.5)/2.5,(f-.2)*.1);
  float nail=(1.-smoothstep(.002,.0034,length(nq))), weep=(1.-smoothstep(.0,.0035,abs(nq.x)))*step(nq.y,0.)*smoothstep(-.02,0.,nq.y)*step(.45,hash12(vec2(floor(uv.x*2.5+.5),ci)));
  c=mix(c,vec3(.16,.09,.05),weep*.3); c=mix(c,vec3(.10,.085,.075),nail*.8);
  c*=1.-.5*under*under;
  a=c;
  h=.12+.74*(1.-f)+.02*grain*(1.-flake)-.05*flake+.02*crk;
  r=mix(.64,.9,flake); r=mix(r,.8,crk); m=0.; ao=1.-.6*under*under;
}`;

// Smooth painted boards for trim, grain along v.
const TRIM = HEAD + /* glsl */`
void surface(vec2 uv,out vec3 a,out float h,out float r,out float m,out float ao){
  float grain=tnoise2(uv,vec2(180.,4.),1.), fine=tnoise2(uv,vec2(300.,30.),2.), big=tfbm(uv,4.,3.), mid=tfbm(uv,13.,4.);
  vec3 paint=vec3(.62,.61,.57)*(.94+.08*grain)*(.93+.14*big);
  vec3 w=tworley(uv*vec2(2.,1.),30.,5.); float crk=(1.-smoothstep(.0,.07,w.y-w.x))*smoothstep(.5,.72,mid);
  paint*=1.-.26*crk;
  float flake=smoothstep(.72,.83,tfbm(uv,8.,6.)*.75+.2*(fine-.5)+.1*grain);
  vec3 wood=mix(vec3(.17,.15,.13),vec3(.3,.275,.24),grain)*(.85+.3*fine);
  vec3 c=mix(paint,wood,flake);
  float st=tnoise2(uv,vec2(50.,2.),7.); c*=1.-.12*smoothstep(.55,.95,st);
  a=c; h=.5+.06*grain*(1.-flake)-.12*flake+.05*crk; r=mix(.58,.9,flake); m=0.; ao=1.;
}`;

// Three-tab asphalt shingles, 125 mm exposure, v up the slope. Tab tone and missing tabs are added in the material.
const SHINGLE = HEAD + /* glsl */`
void surface(vec2 uv,out vec3 a,out float h,out float r,out float m,out float ao){
  float vc=uv.y*8., ci=floor(vc), f=fract(vc);
  float tx=uv.x*3.+.5*mod(ci,2.), ti=mod(floor(tx),3.), tf=fract(tx);
  float dx=min(tf,1.-tf)/3.;
  float slot=(1.-smoothstep(.0035,.0075,dx));
  float under=smoothstep(.84,1.,f), butt=(1.-smoothstep(.0,.06,f));
  float tabv=hash12(vec2(ti,ci)+4.);
  float gran=tnoise(uv,170.,1.)*.55+tnoise(uv,340.,2.)*.45;
  float big=tfbm(uv,5.,3.), mid=tfbm(uv,14.,6.);
  vec3 c=vec3(.105,.098,.088)*(.9+.2*tabv)*(.62+.76*gran);
  // granules washed off in patches leave the dull mat; the lower edge of each tab weathers first
  float bald=smoothstep(.62,.82,mid+.22*(1.-f)*(1.-f));
  c=mix(c,vec3(.062,.060,.058)*(.8+.4*gran),bald*.7);
  c=mix(c,vec3(.15,.145,.13)*(.7+.6*gran),smoothstep(.6,.9,big)*.35);
  c*=1.-.72*slot; c*=1.-.6*under*under;
  // corners curl as the mat dries out
  float curl=(1.-smoothstep(.0,.07,dx))*(1.-smoothstep(.0,.35,f))*(.4+.6*tabv);
  a=c; h=.2+.5*(1.-f)+.06*gran-.3*slot+.16*curl; r=mix(.96,.88,bald); m=0.; ao=1.-.5*max(slot,under*under);
}`;

// Coursed quarry-faced limestone, 0.2 m courses.
const STONE = HEAD + /* glsl */`
void surface(vec2 uv,out vec3 a,out float h,out float r,out float m,out float ao){
  float rows=5., ri=floor(uv.y*rows), rf=fract(uv.y*rows);
  float nb=2.+floor(hash11(ri*3.1+1.)*2.);
  float bx=uv.x*nb+hash11(ri*7.7), bi=mod(floor(bx),nb), bf=fract(bx);
  float e=min(min(bf,1.-bf)/nb,min(rf,1.-rf)/rows);
  float mortar=(1.-smoothstep(.005,.013,e+.005*(tnoise(uv,60.,1.)-.5)));
  float v=hash12(vec2(bi,ri)+9.), v2=hash12(vec2(bi,ri)+41.);
  float pil=smoothstep(.0,.045,e);
  float rough=tfbm(uv,12.,2.), pit=tnoise(uv,90.,3.), tool=tnoise2(uv,vec2(14.,90.),4.);
  vec3 c=mix(vec3(.33,.30,.235),vec3(.46,.43,.355),v)*(.78+.4*rough)*(.93+.14*tool);
  c=mix(c,vec3(.27,.27,.25),smoothstep(.5,.8,tfbm(uv,5.,5.))*.55);
  c*=1.-.2*smoothstep(.6,.9,pit);
  vec3 mc=vec3(.30,.29,.26)*(.8+.3*tnoise(uv,140.,8.));
  c=mix(c,mc,mortar);
  a=c; h=.25+.5*pil*(.55+.45*rough)+.12*(v2-.5)*pil-.2*mortar+.05*pit; r=.93; m=0.; ao=1.-.5*mortar-.15*(1.-pil);
}`;

// Neutral sheet metal under paint or zinc: orange peel, shallow dents, scuffs. Tinted per vertex.
const METAL = HEAD + /* glsl */`
void surface(vec2 uv,out vec3 a,out float h,out float r,out float m,out float ao){
  float big=tfbm(uv,4.,1.), mid=tfbm(uv,14.,2.), fine=tnoise(uv,220.,3.);
  vec3 w=tworley(uv,5.,4.); float dent=(1.-smoothstep(.0,.3,w.x))*step(.6,w.z);
  float scr=(1.-smoothstep(.0,.02,abs(tnoise2(uv,vec2(3.,40.),5.)-.5)))*smoothstep(.55,.8,tnoise(uv,6.,6.));
  float chip=smoothstep(.74,.8,tfbm(uv,30.,7.));
  vec3 c=vec3(.86)*(.9+.2*big)*(.96+.08*mid); c*=1.-.22*scr; c=mix(c,vec3(.35,.3,.27),chip*.6);
  a=c; h=.5+.04*fine+.1*(mid-.5)-.25*dent-.05*chip; r=.5+.3*mid+.2*chip; m=0.; ao=1.;
}`;

// Round-bale hay: strands run along u (around the bale), faded net wrap on top.
const HAY = HEAD + /* glsl */`
void surface(vec2 uv,out vec3 a,out float h,out float r,out float m,out float ao){
  float s1=tnoise2(uv,vec2(8.,140.),1.), s2=tnoise2(uv,vec2(19.,260.),2.), s3=tnoise2(uv,vec2(4.,50.),3.);
  float big=tfbm(uv,4.,4.);
  vec3 straw=mix(vec3(.17,.12,.055),vec3(.40,.30,.13),s1*.6+s2*.4);
  straw=mix(straw,vec3(.22,.20,.10),smoothstep(.55,.85,big)*.5);
  straw*=.75+.4*s3;
  vec2 g=vec2(uv.x+uv.y,uv.x-uv.y)*11.;
  vec2 gd=abs(fract(g)-.5);
  float net=(1.-smoothstep(.02,.07,min(gd.x,gd.y)));
  float netBreak=smoothstep(.55,.75,tfbm(uv,6.,5.));
  net*=1.-netBreak;
  vec3 c=mix(straw,vec3(.42,.40,.34),net*.6);
  a=c; h=.5+.25*s1+.18*s2+.2*net; r=.95; m=0.; ao=.7+.3*s3;
}`;

const CONCRETE = HEAD + /* glsl */`
void surface(vec2 uv,out vec3 a,out float h,out float r,out float m,out float ao){
  float big=tfbm(uv,4.,1.), mid=tfbm(uv,16.,2.), gran=tnoise(uv,140.,3.)*.6+tnoise(uv,300.,4.)*.4;
  vec3 c=vec3(.27,.265,.245)*(.7+.5*big)*(.85+.3*gran);
  float stain=smoothstep(.55,.85,tnoise2(uv,vec2(20.,3.),5.)); c*=1.-.4*stain;
  float moss=smoothstep(.65,.85,mid)*(1.-smoothstep(.2,.55,uv.y)); c=mix(c,vec3(.07,.09,.04),moss*.5);
  float ck=(1.-smoothstep(.0,.012,abs(tnoise(uv,7.,6.)-.5))); c*=1.-.6*ck;
  a=c; h=.5+.3*gran+.1*mid-.4*ck; r=.9; m=0.; ao=1.-.5*ck;
}`;

const BRICK = HEAD + /* glsl */`
void surface(vec2 uv,out vec3 a,out float h,out float r,out float m,out float ao){
  float rows=16., ri=floor(uv.y*rows), rf=fract(uv.y*rows);
  float bx=(uv.x*5.+.5*mod(ri,2.)), bi=floor(bx), bf=fract(bx);
  float mortar=max((1.-smoothstep(.0,.08,rf))+smoothstep(.92,1.,rf),(1.-smoothstep(.0,.04,bf))+smoothstep(.96,1.,bf));
  mortar=clamp(mortar,0.,1.);
  float v=hash12(vec2(bi,ri)+9.);
  vec3 b=mix(vec3(.20,.060,.042),vec3(.33,.12,.08),v)*(.8+.3*tnoise(uv,90.,1.));
  b=mix(b,vec3(.12,.05,.04),smoothstep(.8,1.,hash12(vec2(bi,ri)+31.))*.7);
  vec3 c=mix(b,vec3(.30,.28,.25)*(.8+.3*tnoise(uv,120.,2.)),mortar);
  c*=1.-.35*smoothstep(.5,.95,tnoise2(uv,vec2(18.,2.),3.));
  a=c; h=.5-.35*mortar+.08*tnoise(uv,100.,4.); r=.92; m=0.; ao=1.-.5*mortar;
}`;

// A whole double-hung sash unit as it flies: uv 0..1 over the piece, one light over one.
const WINDOW = HEAD + /* glsl */`
void surface(vec2 uv,out vec3 a,out float h,out float r,out float m,out float ao){
  vec2 p=uv;
  float fr=max(max((1.-smoothstep(.075,.085,p.x)),smoothstep(.915,.925,p.x)),max((1.-smoothstep(.052,.06,p.y)),smoothstep(.955,.962,p.y)));
  float rail=(1.-smoothstep(.02,.026,abs(p.y-.5)));
  float frame=clamp(max(fr,rail),0.,1.);
  float peel=smoothstep(.55,.75,tfbm(uv,12.,3.));
  vec3 paint=vec3(.56,.55,.51)*(1.-.25*peel);
  vec3 wood=vec3(.2,.17,.14);
  vec3 glass=vec3(.012,.014,.017)*(.7+.6*tnoise(uv,9.,4.));
  glass=mix(glass,vec3(.05,.052,.05),smoothstep(.6,.9,tnoise2(uv,vec2(4.,14.),5.))*.4);
  a=mix(glass,mix(paint,wood,peel*.5),frame); h=.12+.8*frame;
  r=mix(.06,.75,frame); m=0.; ao=mix(1.,.85,frame);
}`;

/** Bake every farm surface. Returns { name: {map, normalMap, ormMap} }. */
export function bakeFarmTextures(renderer, aniso = 8) {
  const mk = (glsl, size, strength) => bakeSurface(renderer, glsl, { size, strength, aniso });
  return {
    red: mk(RED_IRON, 1024, 5), galv: mk(GALV, 1024, 4), timber: mk(TIMBER, 1024, 7), clap: mk(CLAP, 1024, 12),
    shingle: mk(SHINGLE, 1024, 6), hay: mk(HAY, 1024, 6), concrete: mk(CONCRETE, 1024, 6), brick: mk(BRICK, 1024, 8),
    window: mk(WINDOW, 512, 6), trim: mk(TRIM, 1024, 6), stone: mk(STONE, 1024, 10), metal: mk(METAL, 512, 5),
  };
}

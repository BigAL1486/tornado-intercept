// The ground: an endless camera-following clipmap displaced by terrainHeight(), shaded per pixel into
// caliche roads, ditches, farmyards, four kinds of field and the tornado's scoured track.
// Beyond the range of the plant geometry the mesh is also raised to just under the canopy top (see shellLift),
// so distant wheat and corn have their real height, a wall at the field edge, and hide what is behind them.
// Only the drawn surface is raised: terrainHeight(), which the physics uses, is untouched.
import * as THREE from 'three';
import { FARMS } from './layout.js';
import { ROAD } from '../core/config.js';
import { bakeGround, patchGround } from './groundTextures.js';

const LEVELS = 9, CELL0 = 0.5;   // nine rings, each twice as coarse: 0.5 m cells at the camera, 128 m at 9 km

// One mesh holds every ring. position = (column, level, row); the vertex shader places it from uClip[level].
// A ring's hole is one cell smaller than the finer ring that fills it, and the finer ring morphs onto the
// coarser grid before it ends, so the overlap is the same surface drawn twice and there is nothing to crack.
function buildGeometry(G) {
  const n = G + 1, half = G / 2, hole = G / 4 - 1, pos = new Float32Array(LEVELS * n * n * 3), idx = [];
  for (let L = 0, o = 0; L < LEVELS; L++) {
    for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) { pos[o++] = x - half; pos[o++] = L; pos[o++] = z - half; }
    const base = L * n * n;
    for (let z = 0; z < G; z++) for (let x = 0; x < G; x++) {
      if (L > 0 && x >= half - hole && x < half + hole && z >= half - hole && z < half + hole) continue;
      const a = base + z * n + x, b = a + 1, c = a + n, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  return g;
}

const VERT_PARS = /* glsl */`
uniform vec3 uClip[${LEVELS}];   // centre x, centre z, cell size
uniform vec2 uMorph;             // start and end of the morph band, in cells from the camera
uniform float uYard;
varying vec2 vSlope;             // gradient of the rolling ground; the road's own relief is added per pixel
varying float vLift;             // metres this vertex is raised into the canopy
`;
const VERT_POS = /* glsl */`
{ vec3 cl=uClip[int(position.y+.5)]; vec2 w=cl.xy+position.xz*cl.z;
  float d=max(abs(w.x-uCamPos.x),abs(w.y-uCamPos.z))/cl.z;
  // odd vertices slide onto the next ring's grid as the ring's edge approaches
  float mo=smoothstep(uMorph.x,uMorph.y,d); w-=fract(w/(cl.z*2.))*2.*cl.z*mo;
  // the row of vertices nearest a field's edge moves onto it, and the next row stands just inside, so the side of the stand is steep
  // and follows its edge: cut along the grid it would come out as a saw
  float rdm=roadDist(w), fe=fieldEdge(w), cz=cl.z*(1.+mo);
  float eo=(rdm-fe)/cz;
  if(eo>-.5&&eo<2.5){ float ax=roadDX(w.x), az=roadDZ(w.y), to=eo<.5?fe:fe+min(.4,.6*cz)+(eo<1.5?0.:.15*cz);
    if(ax<=az) w.x+=(to-rdm)*sign(roadDX(w.x+.02)-ax); else w.y+=(to-rdm)*sign(roadDZ(w.y+.02)-az);
    rdm=to; }
  float gh=terrainHeight(w), lift=0.;
  if(rdm>fe){
    float type=fieldTypeR(w+fieldWobble(w)), k=shellLift(type,distance(vec3(w.x,gh,w.y),uCamPos));
    if(k>0.){
      // the wall at a field's edge is one grid cell wide and always inside the field, so verge and fence stay clear
      lift=typeHeight(type,patchTone(w))*k*clamp((rdm-fe)/min(.4,.6*cz),0.,1.)*(1.-damageAt(w));
      if(uYard>.5) lift*=1.-smoothstep(.1,.5,yardMask(w));
    }
  }
  vLift=lift;
  transformed=vec3(w.x,gh+lift,w.y);
  vSlope=vec2(baseHeight(w+vec2(4.,0.))-baseHeight(w-vec2(4.,0.)),baseHeight(w+vec2(0.,4.))-baseHeight(w-vec2(0.,4.)))/8.; }
`;

const FRAG_PARS = /* glsl */`
uniform sampler2D tGrA,tGrN,tPkA,tPkN,tSoA,tSoN,tThA,tThN,tCan;
uniform float uYard;
varying vec2 vSlope; varying float vLift;
// Crown and ditch, the part of terrainHeight() that is not rolling ground (mirrors layout.js).
float roadRelief(vec2 p){ float a=roadDX(p.x), b=roadDZ(p.y);
  return .16*(1.-smoothstep(0.,RHALF+1.2,min(a,b)))-${ROAD.ditchDepth.toFixed(3)}*max(ditchBump(a)*smoothstep(4.5,8.,b),ditchBump(b)*smoothstep(4.5,8.,a)); }
vec3 gN; float gRough, gCanopy, gWall; vec3 gCanAlb, gView;
vec3 dec(vec3 c){ return c*(c*(c*.305306+.682171)+.012523); }
struct Surf{ vec3 alb; vec2 n; float h, rough, ao; };
const mat2 DT=mat2(.8,.6,-.6,.8);
// A baked material at two scales, the second rotated; a patchy weight picks one or the other so the tiling
// never lines up and neither scale is blurred by the blend. Only 16 texture units exist, so roughness and
// occlusion come from the height in the albedo's alpha instead of a third map.
Surf surf(sampler2D tA,sampler2D tN,vec2 p,float tile,float w,vec2 gx,vec2 gy){
  float k1=1./tile, k2=1./(tile*1.63); vec2 u1=p*k1, u2=DT*p*k2+.37;
  vec4 a1=textureGrad(tA,u1,gx*k1,gy*k1), a2=textureGrad(tA,u2,DT*gx*k2,DT*gy*k2);
  vec4 n1=textureGrad(tN,u1,gx*k1,gy*k1), n2=textureGrad(tN,u2,DT*gx*k2,DT*gy*k2);
  // the higher of the two wins near the changeover, so stones and blades stay whole instead of cross-fading
  w=clamp(((w-.5)*3.+(a2.a-a1.a))*5.+.5,0.,1.);
  Surf s; s.alb=mix(dec(a1.rgb),dec(a2.rgb),w); s.h=mix(a1.a,a2.a,w);
  s.n=mix(n1.xy*2.-1.,((n2.xy*2.-1.)*DT)*.8,w); s.rough=.93-.14*s.h; s.ao=smoothstep(.05,.5,s.h)*.5+.5; return s; }
// Grain at a constant size on screen: the atlas is read at the octave of scale whose heads are a few pixels long
// here, cross-faded with the next. Close by that is the true scale; further off the same marks stand for clumps
// of heads, so a field never smooths out with distance or height. About 1 on average.
float speck(int ch,vec2 p,vec2 gx,vec2 gy,float px){
  float lx=length(gx), ly=length(gy), f=min(sqrt(lx*ly),3.*min(lx,ly));
  float l=max(log2(f*px),0.), n=floor(l), k1=exp2(-n)/1.7, k2=k1*.5; vec2 u2=DT*p*k2+.21;
  float a=dec(textureGrad(tCan,p*k1,gx*k1,gy*k1).rgb)[ch], b=dec(textureGrad(tCan,u2,DT*gx*k2,DT*gy*k2).rgb)[ch];
  return mix(a,b,l-n)/max(dec(textureLod(tCan,vec2(.5),12.).rgb)[ch],.02); }
// Even, isotropic mottling from the atlas's fbm channel: the clumps and drifts of a stand. Filtered by the sampler,
// so it carries a field's grain out to wherever it finally falls below a pixel. About 1 on average.
float clump(vec2 p,float tile,vec2 gx,vec2 gy){
  float k=1./tile; vec2 u=DT*(p.yx*k)+.61;
  return 1.+(textureGrad(tCan,u,DT*(gx.yx*k),DT*(gy.yx*k)).a-.5)*2.6; }
float gFar=0.;                      // 0 near .. 1 where a drift is foreshortened to a bar across the road
// One straight road. lat: signed metres from the centreline, s: metres along, crossD: distance to the crossing road.
// Returns x wheel-path mask, y relief in metres, z loose gravel, w signed distance to the wheel-path centre.
vec4 roadProfile(float lat,float s,float seed,float crossD){
  float al=abs(lat), side=lat<0.?-1.:1.;
  float c=2.02+(vnoise(vec2(s*.028,seed+side*3.))-.5)*.75+(vnoise(vec2(s*.12,seed+side*5.))-.5)*.22;
  float d1=abs(al-c)-.87, rw=.26+.2*vnoise(vec2(s*.06,seed+11.));
  float r=exp(-d1*d1/(rw*rw))*mix(.45+.55*vnoise(vec2(s*.045,seed+2.+side+step(al,c)*9.)),.72,gFar);
  // now and then traffic runs down the middle and wears a third pair
  float c0=(vnoise(vec2(s*.02,seed+20.))-.5)*.9, d0=abs(lat-c0)-.87, m3=smoothstep(.48,.7,vnoise(vec2(s*.008,seed+31.)));
  float r0=m3*exp(-d0*d0/(rw*rw)), dw=r0>r?d0:d1; r=max(r,r0);
  float h=-.022*r;
  // windrows: loose gravel thrown to the edges and left between the wheel paths; elsewhere it lies in drifts
  float edge=smoothstep(2.9,3.5,al)*smoothstep(RHALF,RHALF+2.5,crossD);
  float mid=exp(-(al-c)*(al-c)*4.)*.6+exp(-lat*lat*2.5)*.7*(1.-m3);
  // drifts are drawn out along the road by the traffic. Wandered and turned octave by octave: a stretched lattice cut at a level draws bricks
  vec2 dq=vec2(s*.031,lat*.72+seed)+vec2(vnoise(vec2(s*.055,lat*.9+seed+7.))-.5,(vnoise(vec2(s*.043+9.,lat*.35-seed))-.5)*1.7);
  vec2 dr=DT*(dq*vec2(2.7,2.1))+3.7, dt=DT*(dr*vec2(2.6,2.2))+1.9;
  float drift=smoothstep(.30,.72,vnoise(dq)*.50+vnoise(dr)*.31+vnoise(dt)*.19); drift=mix(drift,.45,gFar);
  float loose=clamp(.42+.5*drift+edge*.5+mid*.4,0.,1.)*(1.-r*.94);
  h+=.034*edge*(.35+.65*vnoise(vec2(s*.35,seed+50.)))*(1.-smoothstep(RHALF-.7,RHALF+1.,al))+.012*mid;
  // washboard builds up in patches and on the approach to a junction, worst in the wheel paths
  float wa=smoothstep(.5,.78,vnoise(vec2(s*.011,seed+40.)))+.8*(1.-smoothstep(12.,45.,crossD))*smoothstep(6.,11.,crossD);
  h+=.0055*min(wa,1.)*sin(s*10.5+lat*.5+3.*vnoise(vec2(s*.3,lat*.4)))*(.35+.65*r);
  vec2 q=vec2(lat,s)/2.7+seed, ci=floor(q), cf=fract(q)-.5; vec3 hh=hash32(ci);
  // potholes: shallow, drawn out along the road, with ragged edges the tyres have broken down
  vec2 dv=(cf-(hh.xy-.5)*.34)*vec2(1.2,.85); float pr=mix(.08,.19,hh.z), pd=length(dv)/pr+(vnoise(q*7.)-.5)*.75+(vnoise(q*19.)-.5)*.34;
  float hole=step(.92,hash12(ci+7.))*(1.-smoothstep(.15,1.15,pd))*smoothstep(.1,.5,r+.25);
  h-=mix(.014,.030,hash12(ci+3.))*hole;
  return vec4(max(r,hole*.6),h,loose,dw);
}
void tiGround(inout vec3 albOut){
  vec3 P=vTiWorld; vec2 p=P.xz; vec3 Vv=uCamPos-P; float dist=length(Vv)+1e-3; vec3 V=Vv/dist; gView=V;
  float distC=dist*(1.+3.*smoothstep(.1,.3,V.y));   // from above the crop closes over sooner, as the cards bow out
  vec2 gx=dFdx(p), gy=dFdy(p); float fw=max(length(gx),length(gy));
  float a=roadDX(p.x), b=roadDZ(p.y), rdm=min(a,b);
  vec2 slope=vSlope;
  if(rdm<12.){ float e=clamp(fw*.7,.1,2.); slope+=vec2(roadRelief(p+vec2(e,0.))-roadRelief(p-vec2(e,0.)),roadRelief(p+vec2(0.,e))-roadRelief(p-vec2(0.,e)))/(2.*e); }
  vec3 N0=normalize(vec3(-slope.x,1.,-slope.y));
  float mixw=smoothstep(.38,.62,vnoise(p*.19+13.));
  float topLit=1., hB=0., rough=.95, sunMul=1., water=0., cMix=0., wall=0.; vec2 nT=vec2(0.); vec3 alb=vec3(.2), can=vec3(0.);
  float rag=rdm<8.?roadRag(p):0.;
  float wRoad=rdm<8.?1.-smoothstep(RHALF-.5,RHALF+.7,rdm+rag):0.;
  // the grader throws stones and the traffic throws dust well past the edge: both thin out over the shoulder
  float wOut=rdm<9.?1.-smoothstep(RHALF-.2,RHALF+3.1,rdm+rag*1.15):0.;
  float yard=0.;
  if(uYard>.5&&dist<1500.){ yard=yardMask(p); yard=smoothstep(.25,.75,yard*(1.+(vnoise(p*.43)-.5)*.9)); }
  float wGr=max(wRoad,yard);
  float dmg=damageAt(p); dmg=smoothstep(.12,.62,dmg+(vnoise(p*.07)-.5)*.3*step(.001,dmg));
  float ditch=max(ditchBump(a)*smoothstep(4.5,8.,b),ditchBump(b)*smoothstep(4.5,8.,a));
  float type=4., Hc=0.;

  // ---- everything that grows
  if(wGr<.999){
    float verge=0.; if(rdm<14.){ float fe=fieldEdge(p); verge=1.-smoothstep(fe-.5,fe+.3,rdm); }
    vec2 fq=p+fieldWobble(p);
    type=verge>.5?4.:fieldTypeR(fq);
    float rowDir=fieldRowDir(fq), ru=rowDir>.5?p.y:p.x, rv=rowDir>.5?p.x:p.y;
    vec2 gu=rowDir>.5?gx.yx:gx, gv=rowDir>.5?gy.yx:gy;        // derivatives in (across, along) row space
    float fwu=max(abs(gu.x),abs(gv.x));                       // footprint across the rows
    float pt=patchTone(p); Hc=typeHeight(type,pt);
    can=canopyColor(type,p); float cover=canopyCover(type);
    Surf s=Surf(vec3(.12,.09,.06),vec2(0.),.4,.9,.8);
    // (beyond the range where the ground can be seen through the crop, its textures are not fetched at all)
    if(dist<70.||cover<.99||dmg>.002){ if(type<.5||(type>1.5&&type<3.5)) s=surf(tSoA,tSoN,p,1.5,mixw,gx,gy); else s=surf(tThA,tThN,p,1.3,mixw,gx,gy); }
    alb=s.alb; nT=s.n; rough=s.rough; float occ=s.ao;
    float g=gustAt(p);
    if(type<.5){
      // drilled wheat: bare soil shows between the rows up close; the canopy is a fine even sheet of heads with
      // soft blotches where it lodged or came up thin, and a faint pair of sprayer tracks every 27 m
      float row=.5-.5*cos(ru*33.07), rowVis=1.-smoothstep(.03,.1,fw);
      alb*=mix(1.,mix(.6,1.1,row),rowVis)*vec3(1.,.95,.88);
      // (the wheelings are box-filtered across the rows, so they stay crisp lines until they are thinner than a pixel)
      float tl=(1.-smoothstep(.12,.26+fwu,abs(abs(mod(ru+3.,27.36)-13.68)-.95)))*(.38/(.38+fwu))*smoothstep(.3,.6,vnoise(vec2(ru*.02,rv*.004)+5.));
      float up=smoothstep(.12,.4,V.y), gr=speck(0,p,gx,gy,mix(110.,52.,up));   // from the air the heads are grains, not straws
      float lodge=smoothstep(.62,.8,vnoise(p*.045+71.)*.7+vnoise(p*.21+3.)*.3);
      float thin=smoothstep(.6,.85,vnoise(p*.028+17.)*.75+vnoise(p*.33)*.25);
      // heads, then drifts of heads, then patches: the same even mottling at every distance, never streaks
      can*=mix(.5+.5*gr,.62+.38*gr,up)*mix(.72+.28*clump(p,8.9,gx,gy),.88+.12*clump(p,3.1,gx,gy),up)*(.8+.2*clump(p,37.,gx,gy))*(.9+.2*vnoise(p*.9+9.));
      // drill passes and overlaps show as faint stripes down the field, most of all from above
      can*=1.+(.05+.09*up)*(vnoise(vec2(ru*.62,rv*.011))+vnoise(vec2(ru*.17+9.,rv*.006))-1.);
      can*=(1.-.45*tl)*(1.+.10*lodge)*(1.-.13*thin)*(1.-mix(.2,.07,up)*(row-.5)*(.25+1.1*vnoise(vec2(floor(ru*5.263)*7.3,rv*.9)))*(1.-smoothstep(.03,.085,fwu)));
      can=mix(can,can.ggg*vec3(1.08,1.,.8),.18*lodge);     // lodged straw shows its paler stems
      // where it went down it lies combed in whorls
      float la=6.2832*vnoise(p*.023+40.); vec2 ld=vec2(cos(la),sin(la));
      can*=1.+.6*lodge*(vnoise(vec2(dot(p,ld)*1.2,dot(p,vec2(-ld.y,ld.x))*9.))-.5)*(1.-smoothstep(.05,.22,fw));
      can*=gustTone(type,g);
      cMix=cover*smoothstep(4.,26.,distC);
    } else if(type<1.5){
      alb*=mix(vec3(.66,.64,.52),vec3(.56,.62,.42),vnoise(p*.8));    // old thatch under grazed bunch grass, greened by new growth
      float gr=speck(0,p,gx,gy,110.), up=smoothstep(.03,.16,V.y);     // (looked down on, the shade between the bunches is broken up by the bunches)
      can*=vec3(.98,.95,.74)*(.86+.28*vnoise(p*1.3+2.))*mix(.2+.8*gr,.45+.65*gr,up)*mix(.5+.5*clump(p,2.9,gx,gy),.8+.35*clump(p,2.9,gx,gy),up)*mix(.62+.38*clump(p,11.,gx,gy),.95+.13*clump(p,11.,gx,gy),up)*(.76+.24*clump(p,41.,gx,gy))*gustTone(type,g);
      cMix=cover*smoothstep(8.,45.,distC);
    } else if(type<2.5){
      // corn: a shaded lane of bare, wheel-packed soil between the rows; from far off, rows of arched leaves
      float lane=.5+.5*cos(ru*6.28318/ROWW), rowVis=1.-smoothstep(.1,.38,fw);    // 0 on the row, 1 mid-lane
      hB+=-.03*lane*rowVis; alb*=vec3(1.05,.97,.9)*mix(1.,.8+.3*lane,rowVis);
      // (each row takes one of the atlas's four rows at its own offset, so no weave repeats across the field)
      float rid=floor(ru/ROWW), rh=hash11(rid*1.37+.5);
      vec2 cu=vec2((floor(rh*4.)+fract(ru/ROWW))*.25,(rv+rh*37.)/(4.*ROWW));
      // the plant-by-plant picture is used only while a pixel is smaller than a plant both ways (stretched along the
      // view it repeats as a weave); past that the rows are a plain stripe, gone before it can beat against the pixels
      float rowF=1.-smoothstep(.1,.3,max(fwu,max(abs(gu.y),abs(gv.y)))), stripe=(1.-smoothstep(.09,.26,fwu))*(1.-.6*rowF);
      float cg=1.; if(rowF>.001) cg=dec(textureGrad(tCan,cu,gu/(4.*ROWW),gv/(4.*ROWW)).rgb).b/max(dec(textureLod(tCan,vec2(.5),12.).rgb).b,.02);
      float up=smoothstep(.1,.3,V.y); can*=mix(mix(.45+.55*speck(0,p,gx,gy,110.),1.25*speck(1,p,gx,gy,150.)*speck(0,p,gx,gy,70.)-.2,up*.8)*(1.+.6*stripe*(.5-lane)),.35+.65*cg,.9*rowF)*(.66+.34*clump(p,14.,gx,gy))*(.78+.22*clump(p,53.,gx,gy))*gustTone(type,g);
      can*=mix(vec3(1.),vec3(1.12,1.02,.86),up); topLit=1.+up*mix(.05,.52,smoothstep(-.95,-.4,dot(-V,uSunDir)));   // from the air the lit upper leaves fill the view, not the shade between
      // near, the plants themselves are geometry and the ground shows as ground
      cMix=cover*smoothstep(55.,120.,distC);
    } else if(type<3.5){
      float rc=cos((ru-.095)*8.267), rowVis=1.-smoothstep(.12,.42,fw);
      hB+=.05*rc*rowVis+.02*(vnoise(p*2.1)-.5); alb*=vec3(1.1,.95,.85)*mix(1.,.8+.3*rc,rowVis);
      float band=mix(cover,smoothstep(.45,.95,rc)*smoothstep(.3,.6,vnoise(vec2(ru*.4,rv*.7)))*cover*2.4,rowVis);
      cMix=clamp(band,0.,1.)*smoothstep(4.,30.,distC);
    } else {
      // roadside: scraped and dusty by the road, thin trampled grass on the shoulder, rank in the ditch,
      // mud and standing water at the bottom
      float sh=1.-smoothstep(RHALF-.1,RHALF+1.5,rdm+rag*.8+(s.h-.5)*.8);
      Surf e=surf(tPkA,tPkN,p,1.9,mixw,gx,gy);
      vec3 bare=e.alb*vec3(.80,.74,.66)*(.8+.4*vnoise(p*.9+3.));
      float bald=sh*smoothstep(.22,.55,vnoise(p*.83+31.)*.6+vnoise(p*2.9)*.4+sh*.42-.12);     // old thatch still lies in patches between the bald spots
      bare=mix(bare,vec3(.40,.345,.27)*(.72+.5*e.h),.62*wOut*(.6+.6*vnoise(p*1.7+4.)));         // pale road dust over the soil
      alb=mix(alb*mix(1.,.86,sh),bare,bald*.9); nT=mix(nT,e.n,bald*.9); rough=1.; occ=mix(occ,1.,sh);
      cover*=1.-.8*sh;
      // the first tufts stand in their own shade: without it the ground glows behind them
      float foot=smoothstep(RHALF+.1,RHALF+1.3,rdm+rag+(vnoise(p*3.1)-.5)*.7); // (only on the side whose grass stands between it and the sun: the other bank is lit to its foot)
      vec2 aw=a<b?vec2(roadDX(p.x+.2)-a,0.):vec2(0.,roadDZ(p.y+.2)-b); foot*=mix(.25,1.,smoothstep(-.4,.4,dot(normalize(aw+1e-6),normalize(uSunDir.xz)))); sunMul*=1.-.7*foot; alb*=1.-.34*foot;
      float mud=smoothstep(.72,.97,ditch+(vnoise(p*.6)-.5)*.2);
      nT=mix(nT,e.n*.6,mud*.9);                     // settled silt lies smooth; the thatch's ridges end at its edge
      alb=mix(alb,vec3(.075,.056,.040)*(.75+.5*e.h),mud*.85); rough=mix(rough,mix(.8,.3,uWet),mud); cover*=1.-.75*mud;
      water=mud*smoothstep(.93,.99,ditch)*smoothstep(.55,.9,uWet*(.6+.8*vnoise(p*.05+9.)))*smoothstep(.3,.5,s.h+.2);
      // the far verge keeps the grain and the green-and-buff clumping of the real sward
      // from above the sward is tufts with shade between them, not a blur of colour
      float up=smoothstep(.12,.4,V.y), gr=speck(0,p,gx,gy,110.); gr=mix(gr,1.45*speck(0,p,gx,gy,46.)*speck(1,p,gx,gy,90.)-.12,up*.85);
      can*=max(.3+.7*gr,.05)*(.55+.45*clump(p,mix(3.7,1.6,up),gx,gy))*(.7+.3*clump(p,13.,gx,gy))*gustTone(type,g)*mix(vec3(1.),vec3(.78,1.05,.72),smoothstep(.3,.9,ditch+(vnoise(p*.7+21.)-.5)*.5)*(1.-.45*up));
      cMix=cover*smoothstep(7.,34.,distC)*mix(1.,smoothstep(RHALF+1.2,RHALF+3.2,rdm+rag),1.-smoothstep(45.,110.,dist));   // (its glow against the sun must not show in front of the first tufts)
    }
    // the tornado's track: scoured earth, crop combed flat in streaks, looping suction marks
    if(dmg>.002){
      vec4 tk=trackAt(p.x); float off=p.y-tk.x, sp=tk.y*.5, ring=1e3;
      for(int i=-1;i<=1;i++){ float cx=(floor(p.x/sp+.5)+float(i))*sp, cz=trackAt(cx).x+tk.y*.16*sin(cx*.05);
        ring=min(ring,abs(length(p-vec2(cx,cz))-tk.y*.42)); }
      float mark=(1.-smoothstep(1.2,5.5,ring))*(.5+.5*vnoise(p*.06+3.));
      Surf e=surf(tSoA,tSoN,p,1.6,mixw,gx,gy);
      // the vortex sweeps forward as a ring, so it lays earth and crop down in nested arcs that turn along the track at its sides
      float ow=off+9.*(vnoise(p*.045+13.)-.5)+2.2*(vnoise(p*.23+4.)-.5), W=tk.y*1.15;
      float u=p.x+sqrt(max(W*W-off*off,0.))+16.*(vnoise(p*.021+31.)-.5)+5.*(vnoise(p*.09+7.)-.5);
      float arc=vnoise(vec2(u*.055,ow*.012))*.6+vnoise(vec2(u*.21,ow*.03+9.))*.4, drag=vnoise(vec2(p.x*.03,ow*.16))*.6+vnoise(vec2(p.x*.11,ow*.6))*.4;
      float streak=mix(arc,drag,.35+.4*smoothstep(.5,.95,abs(off)/W));
      // broken up at every scale: clods, dropped straw, bare scuffs
      streak=mix(streak,vnoise(p*.13+21.)*.40+vnoise(p*.55+3.)*.33+vnoise(p*2.1+8.)*.27,.34);
      // what is left of the crop lies pressed flat: a mat of real straw, not a pattern
      Surf mt=surf(tThA,tThN,p,1.55,mixw,gx,gy); float comb=clamp(dot(mt.alb,vec3(1.6,1.6,1.2)),0.,1.);
      // the ground itself: subsoil planed smooth and smeared by the wind, with clods and buried straw showing in places
      Surf sm=surf(tPkA,tPkN,p,3.1,mixw,gx,gy); float clod=smoothstep(.40,.66,vnoise(p*.19+61.)*.45+vnoise(p*.83+4.)*.35+vnoise(p*3.7+2.)*.20);
      vec3 silt=vec3(.200,.142,.094)*(.62+.8*sm.h)*(.72+.56*vnoise(p*.41+19.))*(.88+.24*vnoise(p*7.3)); vec2 eN=mix(sm.n*.8,e.n*.8,clod);
      vec3 earth=mix(silt,e.alb*vec3(1.1,1.,.88),clod)*mix(vec3(1.),vec3(.78,.72,.66),mark)*(.7+.6*vnoise(p*.23))*(.85+.3*vnoise(p*2.7));
      vec3 flat_=mix(vec3(.36,.30,.18),vec3(.48,.41,.26),pt)*(.42+.72*comb)*(type>.5&&type<2.5?vec3(.55,.68,.45):vec3(1.));
      float lw=.05+.16*smoothstep(.01,.12,fw), lay=smoothstep(.55-lw,.55+lw,streak+(comb-.5)*.30+.34*(vnoise(p*.045+50.)-.5)+.16*(vnoise(p*1.7+33.)-.5))*(1.-mark*.6)*(type>2.5&&type<3.5?.3:1.);
      vec3 sc=mix(earth,flat_,lay);
      alb=mix(alb,sc,dmg); nT=mix(nT,mix(eN,mt.n*.38,lay),dmg); rough=mix(rough,mix(mix(max(e.rough,.9),.6,uWet*.4),.92,lay),dmg); occ=mix(occ,1.,dmg);
      hB+=dmg*(-.06*mark+.05*(streak-.5)+.03*(vnoise(p*1.3)-.5)); cMix*=1.-dmg; cover*=1.-dmg;
    }
    alb*=mix(1.,.8,uWet*.7);
    // where the wind has laid the crop flat, the ground between the plants is a mat of straw, not bare soil
    if(dist<70.&&cover>.3&&type<1.5){ float lodge=smoothstep(.95,1.35,windLean(length(windAt(P+vec3(0.,.6,0.)).xz)));
      alb=mix(alb,can*(.45+.3*vnoise(p*vec2(9.,2.))),lodge*cover*.85); cover*=1.-.6*lodge; }
    // the raised shell: its top is the canopy; its sloping edge is the side of the stand, stalks seen end on
    if(vLift>.01){
      vec3 dpx=dFdx(P), dpy=dFdy(P); float lx=dFdx(vLift), ly=dFdy(vLift);
      vec3 r1=cross(dpy,vec3(0.,1.,0.)), r2=cross(vec3(0.,1.,0.),dpx); float det=dot(dpx,r1);
      vec2 gl=((lx*r1+ly*r2)*sign(det)/max(abs(det),1e-7)).xz;          // world gradient of the lift, metres per metre
      wall=smoothstep(.1,.35,length(gl));
      float streak=vnoise(vec2(dot(p,vec2(gl.y,-gl.x))/max(length(gl),1e-3)*(type>1.5?5.:14.),P.y*2.));
      vec3 side=can*(type<.5?vec3(.80,.78,.74):vec3(.62,.72,.6))*(.7+.6*streak);
      // the wall faces down its own slope: lit if that is toward the sun, in the stand's own shade if not
      float facing=clamp(dot(-normalize(gl+1e-5),normalize(uSunDir.xz))*.5+.5,0.,1.);
      can=mix(can,side*(.35+1.1*facing*facing),wall);
      cMix=max(cMix,smoothstep(.01,.12,vLift));
    }
    // inside the plant geometry's range the shell is seen between the heads, where it is the shaded depth of the stand
    // looked down on, a stand shows its shaded depth between the heads and leaves; at a grazing angle only the lit tops
    float el=smoothstep(.03,.22,(uCamPos.y-P.y)/max(dist,1.))*(1.-wall);
    if(type<.5) can*=mix(1.,.72,el); else if(type<1.5) can*=mix(1.,.82,el); else if(type>1.5&&type<2.5) can*=mix(vec3(1.),vec3(1.12,1.1,.84)*mix(.5,.24,smoothstep(.0,.6,el)),1.-wall)*(.88+.24*vnoise(p*.11+7.));
    // the sun never reaches the soil under a standing crop
    sunMul=mix(mix(1.,.10,cover),topLit,cMix); alb*=mix(1.,.5+.5*occ,cover);
    nT*=1.-cMix; hB*=1.-cMix;
  }

  // ---- graded caliche: roads, driveways and yards
  if(wGr>.001||(wOut>.001&&fw<.09)){
    Surf g=surf(tGrA,tGrN,p,2.4,mixw,gx,gy), k=surf(tPkA,tPkN,p,1.9,1.-mixw,gx,gy);
    gFar=smoothstep(22.,95.,dist*clamp(3.4/max(Vv.y,.6),.12,1.6));
    vec4 rp=vec4(0.,0.,.45,9.); float s=0., seed=0., lat=0.;
    if(wRoad>.001){
      float sx=mod(p.x-RNS+RL*.5,RL)-RL*.5, sz=mod(p.y-REW+RL*.5,RL)-RL*.5;
      float ix=floor((p.x-RNS)/RL+.5), iz=floor((p.y-REW)/RL+.5);
      if(a<b||b<7.){ seed=fract(ix*.37)*40.; s=p.y; lat=sx; rp=roadProfile(sx,s,seed,b); }
      if(b<=a||a<7.){ float sd=fract(iz*.37)*40.+70.; vec4 r2=roadProfile(sz,p.x,sd,a);
        if(a<b){ rp=vec4(max(rp.x,r2.x),min(rp.y,r2.y)+max(rp.y,0.),min(rp.z,r2.z),rp.w); }
        else if(a<7.){ rp=vec4(max(rp.x,r2.x),min(rp.y,r2.y)+max(r2.y,0.),min(rp.z,r2.z),r2.w); s=p.x; seed=sd; lat=sz; }
        else { rp=r2; s=p.x; seed=sd; lat=sz; } }
      rp.y*=wRoad;
    } else rp.z=.25+.5*smoothstep(.4,.7,vnoise(p*.2+3.));
    float r=rp.x*wRoad;
    float near=1.-smoothstep(14.,34.,dist);
    // loose stone lies where the profile says, but it thins out one stone at a time, the tallest last
    // (further off, where stones are lost in the pixel, so is that raggedness, and the edge has to soften to match)
    float lw=clamp(fw*5.,0.,.30), loose=smoothstep(.34-lw,.56+lw,rp.z+(g.h-.42)*1.1+(vnoise(DT*p*1.9)-.5)*.2);
    // the packed path: pale and dusty when dry, darker where it holds the damp; tyres leave long fine streaks
    float dampN=vnoise(vec2(s*.035,seed+60.))*.6+vnoise(vec2(s*.21,lat*.8+seed))*.4;
    dampN=mix(dampN,.5,gFar*.8); float damp=r*(1.-smoothstep(.25,.62,dampN-uWet*.75+.18));
    float streak=(vnoise(vec2(lat*23.,s*.09+seed))-.5)*.6+(vnoise(vec2(lat*61.,s*.21-seed))-.5)*.4;
    vec3 palb=k.alb*(1.+.07*(1.-damp))*(1.+.16*streak*r)*mix(1.,.80,uWet*.5);
    palb*=mix(vec3(1.),vec3(.60,.565,.52),damp);
    float prough=mix(k.rough,.5,damp*.8);
    vec3 galb=g.alb*mix(1.,.78,uWet*.7);
    vec3 ralb=mix(palb,galb,loose); float rrough=mix(prough,mix(g.rough,.7,uWet*.4),loose); vec2 rn=mix(k.n*.9,g.n*1.15,loose);
    float rh=mix(k.h*.012,g.h*.028,loose);
    ralb*=mix(.86+.28*vnoise(p*.06+3.),1.,gFar*.8);
    // a faint tread print survives only in damp fines, and only now and then
    if(near>0.&&fw<.02){
      float tm=(1.-smoothstep(.07,.12,abs(rp.w)))*damp*smoothstep(.55,.75,vnoise(vec2(s*.11,seed+rp.w)))*near*(1.-loose);
      float tr=smoothstep(-.4,.4,sin((s+abs(rp.w)*1.3)*70.))-.5; rp.y-=.0012*tr*tm; ralb*=1.-.07*tr*tm;
    }
    ralb=mix(ralb,ralb*vec3(.8,.72,.63),yard*(1.-wRoad)*smoothstep(.45,.75,vnoise(p*.13+7.)+.3*vnoise(p*.9)));
    // long shadows of the stones: at six degrees every pebble throws one
    float sh=0.;
    if(near>0.&&loose>.01){ vec2 l=normalize(uSunDir.xz), u1=p/2.4;
      float h1=textureGrad(tGrA,u1+l*.004,gx/2.4,gy/2.4).a, h2=textureGrad(tGrA,u1+l*.013,gx/2.4,gy/2.4).a;
      sh=max(smoothstep(.02,.12,h1-g.h-.03),smoothstep(.05,.22,h2-g.h-.1))*near*loose; }
    // water finds the low places in the wheel paths; the shoreline is ragged with stones standing out of it
    float wet=clamp(uWet*(.5+1.*vnoise(vec2(s*.017,seed+60.))),0.,1.);
    float bed=r*(.55+.9*vnoise(p*vec2(.9,.9)+seed)+.35*vnoise(p*3.1))*.03+max(-rp.y-.03,0.);
    float lvl=bed-mix(.085,.014,wet)-(mix(k.h,g.h,loose)-.4)*.012;
    float pud=smoothstep(0.,.005,lvl)*wRoad, dmp=smoothstep(-.012,.002,lvl)*wRoad;
    ralb*=1.-.35*dmp; rrough=mix(rrough,.35,dmp*.7);
    // at its edge the road breaks up into single stones lying on the shoulder
    float k0=smoothstep(.0,.9,wGr), kk=smoothstep(.34,.66,wGr+(g.h-.5)*.75*step(wGr,.985));
    // past the edge they lie one by one, fewer and fewer
    float lone=(1.-smoothstep(.02,.09,fw))*smoothstep(.0,.07,g.h+(vnoise(p*2.6+17.)-.5)*.34-mix(.96,.34,wOut))*step(.02,wOut);
    ralb=mix(ralb,galb,lone*(1.-kk)); rn=mix(rn,g.n*.9,lone*(1.-kk)); kk=max(kk,lone);
    // (the stones' own shape is in their normal map; taken from screen derivatives it would come out in two-pixel blocks)
    alb=mix(alb,ralb,kk); rough=mix(rough,rrough,kk); nT=mix(nT,rn,kk); hB=mix(hB,rp.y,k0);
    sunMul=mix(sunMul,(1.-.8*sh)*mix(mix(2.1,1.5,near),1.2,loose),kk); cMix*=1.-kk; water=max(water*(1.-kk),pud*kk);
  }
  // the low sun is cut off by any crop standing upwind: the wall's long shadow lies over verge, ditch and road
  if(dist<420.&&rdm<60.&&wall<.5){ float top=mix(.06,Hc+.1-vLift,cMix);
    sunMul*=mix(1.,cropSun(P+vec3(0.,top,0.),P.y-vLift,uYard),1.-smoothstep(300.,420.,dist)); }

  // ---- standing water lies level and mirrors the sky
  if(water>.001){
    alb=mix(alb,alb*.32+vec3(.006,.007,.007),water*.9); rough=mix(rough,.035,water); nT*=1.-water; hB*=1.-water;
    N0=normalize(mix(N0,vec3(0.,1.,0.),water));
    nT+=water*uRain*.05*(vec2(vnoise(p*31.+uTime*vec2(7.,5.)),vnoise(p*29.-uTime*vec2(6.,8.)))-.5);
  }
  // relief to normal, faded out before it turns to noise at grazing distance
  vec3 dpx=dFdx(P), dpy=dFdy(P); float hx=dFdx(hB), hy=dFdy(hB);
  vec3 r1=cross(dpy,N0), r2=cross(N0,dpx); float det=dot(dpx,r1);
  vec3 grad=(hx*r1+hy*r2)*sign(det)/max(abs(det),1e-7);
  float bk=1.-smoothstep(.04,.2,fw);
  vec3 N=N0+vec3(nT.x,0.,nT.y)*1.1-clamp(grad,-2.,2.)*bk;
  gN=normalize(N); gRough=clamp(rough,.03,1.); gCanopy=cMix*(1.-.6*wall); gWall=wall*cMix; gCanAlb=can; tiSunMul=sunMul;
  albOut=mix(alb,can,cMix);
}
`;

export async function create(ctx) {
  const { U, renderer, scene, camera } = ctx;
  const baked = bakeGround(renderer, ctx.quality);
  const clip = Array.from({ length: LEVELS }, (_, i) => new THREE.Vector3(0, 0, CELL0 * 2 ** i));
  const uniforms = {
    uClip: { value: clip }, uMorph: { value: new THREE.Vector2(1, 2) }, uYard: { value: 0 },
    tGrA: { value: baked.gravel.map }, tGrN: { value: baked.gravel.normalMap },
    tPkA: { value: baked.packed.map }, tPkN: { value: baked.packed.normalMap },
    tSoA: { value: baked.soil.map }, tSoN: { value: baked.soil.normalMap },
    tThA: { value: baked.thatch.map }, tThN: { value: baked.thatch.normalMap },
    tCan: { value: baked.canopy.map },
  };
  const mat = patchGround(new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 }), U, {
    vertPars: VERT_PARS, vertPos: VERT_POS, vertNormal: 'objectNormal=vec3(0.,1.,0.);',
    fragPars: FRAG_PARS,
    fragColor: 'tiGround(diffuseColor.rgb);',
    fragRough: 'roughnessFactor=gRough;', fragMetal: 'metalnessFactor=0.;',
    fragNormal: 'normal=normalize((viewMatrix*vec4(gN,0.)).xyz);',
    // (a canopy is not a sheet: without most of the flat surface's glint the shell keeps the colour of the plants in front of it)
    fragOut: 'outgoingLight+=gCanopy*(vegSun(gCanAlb,gView,uSunDir)*tiSun-.65*reflectedLight.directSpecular)-gWall*(.6*reflectedLight.directSpecular+reflectedLight.indirectSpecular);',
  }, uniforms, 'terrain');

  let mesh = null, G = 0;
  function build(q) {
    const g = Math.round((q.terrainN || 96) * 1.5 / 4) * 4;
    if (g === G) return;
    G = g; mesh?.geometry.dispose();
    const geo = buildGeometry(G);
    if (!mesh) {
      mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.renderOrder = 20;   // after the vegetation, which hides most of it
      scene.add(mesh);
    } else mesh.geometry = geo;
    uniforms.uMorph.value.set(G / 2 * 0.72, G / 2 - 6);
  }
  build(ctx.quality);

  return {
    baked, mesh,
    update() {
      const c = camera.position;
      for (let i = 0; i < LEVELS; i++) { const s = clip[i].z * 2; clip[i].x = Math.round(c.x / s) * s; clip[i].y = Math.round(c.z / s) * s; }
      let near = 0;
      for (const f of FARMS) if (Math.abs(f.x - c.x) < 1600 && Math.abs(f.z - c.z) < 1600) near = 1;
      uniforms.uYard.value = near;
    },
    setQuality(q) { build(q); },
  };
}

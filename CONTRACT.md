# TORNADO INTERCEPT: module contract

Playable, photoreal Kansas storm chase. Vite + three.js r188 + custom GLSL + procedural Web Audio. No external URLs,
no downloaded assets: every texture, model and sound is generated in code. Desktop browsers, WebGL2.

**Look target: raw 4K storm-chaser footage from central Kansas in mid-June, golden hour.** Low sun (WNW, 6 deg up)
breaks under the storm's rear edge and rakes amber light across everything, against a bruised emerald / slate-blue supercell.
Never toy-like, plastic, flat-shaded, cartoon-coloured or untextured. Real things are dirty, dented, uneven, slightly wrong.

## Rules
- Only create/edit the files you own. Never edit `src/core/*`, `src/main.js`, `src/render/pipeline.js`, `src/render/bake.js`,
  `src/shaders/common.js`, `src/world/layout.js`, `src/world/storm.js` or another module's file. If one of them has a bug or blocks you,
  work around it and say so in your report.
- Read `src/shaders/common.js`, `src/world/layout.js`, `src/world/storm.js`, `src/core/config.js`, `src/render/bake.js`, `src/main.js` first.
- Every module: `export async function create(ctx)` returning an object with any of `update(dt, rdt)` (dt is slow-mo scaled sim time,
  rdt is wall time), `reset()` (instant restart, must be cheap: no rebuilds), `setQuality(q)`. The object becomes `ctx[moduleName]`.
- Other modules may be missing or stubbed while you work: always `ctx.other?.method?.()`. Look them up at use time, not at create time
  (load order is the SYSTEMS list in main.js).
- No per-frame allocations in hot paths. Use instancing. Set `frustumCulled=false` only when you do your own culling.
- GLSL: never call smoothstep with edge0 >= edge1 (undefined). Guard pow/normalize/division. No NaNs: one NaN pixel poisons bloom.
- Comments explain why, briefly. No TODOs, no dead code, no debug output left behind.
- Do not use git. Do not stop the dev server or kill processes you did not start. Put screenshots in `shots/<yourmodule>/`, and scratch scripts nowhere else in the repo.

## Units and axes
Metres, seconds. +x east, -z north, +y up. Truck body space: origin on the ground midway between the axles, forward **-z**, right **+x**.
`yaw` 0 = north, clockwise positive: forward = (sin yaw, 0, -cos yaw); Object3D rotation.y = -yaw.
Ground height: `ctx.layout.terrainHeight(x,z)` (JS) == `terrainHeight(vec2)` (GLSL).

## Rendering
The pipeline is linear HDR (half float): sky haze ~0.05-0.15 in the dark parts, ~1.5 at the glowing slot, sunlit wheat ~0.5-1, taillights ~4-8,
sparks/bolts 20-200. Auto exposure, bloom, AgX, grain and FXAA are done for you. Never tone map or gamma encode in a material.
- `ctx.scene`: opaque pass, 4x MSAA with depth. Use `patchStandard(material, ctx.U, hooks, uniforms, uniqueKey)` from `shaders/common.js` for every
  Standard/Physical material so sun visibility (the vortex's shadow) applies. **uniqueKey must be unique per distinct shader.** `material.alphaToCoverage=true` works well
  for cards. Distance haze is added by the volumetric pass afterwards, so do NOT add fog here. IBL comes from `scene.environment` automatically.
  Sun is a shadow-mapped DirectionalLight (index 0) covering ~100 m either side of a point ahead of the camera; set castShadow/receiveShadow.
  If you displace vertices, supply a matching `customDepthMaterial`.
- `ctx.fxScene`: transparent pass after the volumetrics (particles, bolts, rain). Hardware depth test works (keep depthTest on, depthWrite off).
  Add `GLSL_DEPTH` and use `softFade(gl_FragCoord, metres)`. Things here get no automatic haze: multiply by `1.-hazeAmount(dist)` and add `hazeColor(rd)*hazeAmount(dist)*alpha` when > 150 m away.
- `ctx.farShadow` (`render/farShadow.js`): long shadows beyond the sun's shadow box, read by `farShade(p)` inside `sunVis(p)`. Casters come from `ctx.farms.structs` and `ctx.scenery.treeShadowCasters()` (x, z, height, crown radius per tree).
- The sun's shadow box moves in steps of four texels. A shadow material may stipple partial cover with a 4x4 Bayer pattern on `gl_FragCoord` without crawling.
- `ctx.volumetrics` writes, per pixel, the distance to the visible cloud (r), the scene depth (g) and which kind of cloud it is (b); `FXU.uInfo` gives it to effects, so a bolt can fade into the cloud it enters.
- In `storm.js`, haze over cloud follows the cloud's opacity. Applied at full strength to a nearly clear layer it draws a hard dark outline.
- Relief from `dFdx` of a height read from a texture comes out in 2-pixel blocks: take slopes from the baked normal, and use derivatives only for smooth analytic heights.
- `ctx.glassScene`: cockpit glass only; `uSceneColor` holds the finished HDR frame to refract.
- Custom ShaderMaterials: `glslVersion: THREE.GLSL3`, `uniforms: withCommon(ctx.U, {...})`, include `GLSL_UNIFORMS + GLSL_NOISE + ...`.
- `bakeSurface(renderer, glsl, {size, strength})` turns one GLSL `surface()` function into tiling mipmapped PBR maps (albedo, normal, AO/rough/metal).
  Use with `new MeshStandardMaterial(bakedParams(baked))` and hook `fragColor: BAKED_DECODE` (plus your own code). Canvas2D textures are fine too: set `colorSpace = THREE.SRGBColorSpace`, mipmaps, anisotropy.
- Global uniforms are in `createUniforms()`; `uTor` (x, z, radius, intensity), `uTor3` (Rc, Vmax, rope, groundY), `uFlash[4]` (xyz, intensity), `uFlashAmb`, `uWet`, `uRain`, `uTruckPos`...
- GLSL helpers: `windAt(p)`, `terrainHeight(xz)`, `terrainNormal(xz,e)`, `roadDist/roadDX/roadDZ`, `fieldType(xz)`, `damageAt(xz)`, `yardMask(xz)`, `trackAt(x)`, `hazeColor(rd)`, `hazeAmount(d)`, `sunVis(p)`, noise.

## Shared state
- `ctx.storm`: `x z R Rt H I Rc Vmax rope vx vz y t`, `windAt(x,y,z,out)`, `gustyWindAt`, `pressureAt(x,z)` hPa, `rainAt(x,z)`, `hailAt`, `rfdAt`, `dist(x,z)`, `hit(x,z,margin)` (already swept).
- `ctx.truck`: `pos vel yaw speed fwd lat steerAngle throttle braking reverse rpm(700-3500) gear load slip surface('road'|'ditch'|'field') windSpeed wind(Vector3) airRel(Vector3) pressure rain hail light(0..1+ share of weight lifted) mud damage state('drive'|'loft') loftT ax ay roll pitch`,
  `group` (Object3D, body transform), `wheels[4]` = `{spin steer comp slip pos omega}` in order FL FR RL RR; `comp` is suspension travel in metres (+ = compressed).
- `ctx.game`: `state` ('intro'|'drive'|'lofted'|'over'|'done'), `score best newBest peakWind minPressure closest distance probesLeft deployT probes[] message quiet(0..1 eerie lull) t endT proximity windScore presScore probeScore bonus`, `approach(x,z)` -> `{miss, eta}`, `drive()`.
- `ctx.rig.mode` ('chase'|'cockpit'|'orbit'), `ctx.time` `{dt rdt now scale}`, `ctx.input`, `ctx.camera`, `ctx.quality` (see QUALITY in config.js), `ctx.colliders` (push `{x,z,r,h,kind,soft?,dead?}`; soft ones break when driven through).

## Events (`ctx.events.on/emit`)
| event | data | emitted by |
|---|---|---|
| drive, restart, ready, camera{mode}, quality, toggleHud, toggleMute | | core |
| lofted{pos}, truckSlam{pos,speed}, crash{x,z,speed,collider,dir} | | core |
| probeDeploy(p), probeHit(p), probeDone(p), message{text,kind}, award{points,label}, summary{state} | | core |
| lightning{pos,dist,kind:'cg'\|'ic'\|'core',intensity} | at the flash | lightning |
| thunder{pos,dist,kind,intensity} | after dist/343 s | lightning |
| arc{pos:Vector3,intensity,duration} | power-line flash | roadside |
| structureHit{pos,size,kind} | a building starts to fail | farms |
| debrisPass{dist,speed,pos,size} | debris passes within 14 m of the camera/truck | debris |
| hailHit{pos}, glassCrack{x,y,severity} | hail on the truck; crack on the windshield (uv 0..1) | rain, cockpit |

## Cross-module APIs
- `ctx.debris.spawn(type, pos, vel, opts?)` flying piece. Each piece has its own ceiling (`bceil`), most of them low, so the swarm thins with height. types: `panel` (red corrugated roof sheet), `steel` (galvanised curved sheet), `plank`, `beam`, `post`, `pole`, `bale`, `shingle`, `branch`, `sign`, `scrap`. opts `{scale, quat, angVel, color}`.
- `ctx.particles.emit(kind, pos, vel, opts?)` kinds: `dust` (tan-brown), `soil` (rust-brown), `mud`, `water`, `smoke` (diesel black/grey), `spark`, `straw`, `splinters`. opts `{size, life, count, spread, alpha}`.
- `ctx.lightning.strike({x,z,kind})`, `ctx.lightning.flash(pos,intensity,duration)`.
- `ctx.radar.canvas/.texture` (square velocity radar), `ctx.radar.laptopCanvas/.laptopTexture` (1024x640 full laptop screen), `ctx.radar.mapCanvas` (HUD storm map).
- `ctx.truckModel`: `{group, anchors:{eye:Vector3,...}, setView(mode)}`. `ctx.wiper` = `{angle 0..1, on, phase}` owned by cockpit.

## Truck dimensions (exterior and cockpit must agree)
Wheel centres x +-0.87, z +-1.975, radius 0.445. Body z -3.05 (bumper) to +3.05, |x| <= 1.02. Hood top y 1.20 (nose) to 1.29 (cowl, z -0.98). Belt line y 1.30.
Windshield: base y 1.32 z -1.00 half-width 0.80; top y 1.90 z -0.32 half-width 0.67, slight horizontal curve bulging forward 0.07.
Cab z -1.0 to +1.2, roof top y 1.98. Bed z 1.25 to 2.95, rails y 1.34, floor y 0.86. Driver eye (-0.42, 1.62, 0.02) (left-hand drive).

## Working method
Dev server: http://localhost:5183 (already running; `npx vite` if not). Take real GPU screenshots and LOOK at them with the Read tool:
`node tools/shot.mjs --q "only=terrain,grass" --js "__TI.free([x,y,z],[lx,ly,lz],50)" --steps 60 --out shots/terrain/a.png --time`
`only=`/`skip=` choose systems, `q=high|ultra`, `basic=1` uses the simple sky. `__TI` offers `free(cam,look,fov,near)`, `free(null)`, `truck(x,z,yaw,speed)`, `storm(x)`, `step(n,dt)`, `sim(n,dt)`, `ctx`.
Shader errors and exceptions are printed. Iterate until it would pass as footage: check near, far, against the sun and away from it. Compare honestly with photographs you know, and fix the worst thing each round.
Opening view: truck at (1.9, 430) facing north on a dirt road, vortex starts at x -620 (TRACK.x0), z about -640, moving east at ~7 m/s at first, ~13 m/s later. Read these from layout/storm, do not hard-code them.
Total budget at 1080p HIGH is 16 ms on a mid-range desktop GPU; this Mac is roughly 4x faster, so keep the whole frame under ~4-5 ms here.

# Tornado Intercept

A playable Kansas storm chase in the browser. A multi-vortex EF5 wedge is already on the ground. Get ahead of it on dirt
roads, drop a titanium probe in its path, and be gone before it lifts the truck.

**Play it: https://bigal1486.github.io/tornado-intercept/** (desktop, a recent GPU, sound on)

![The opening: the wedge crossing the wheat ahead of the chase truck](docs/shots/opening.jpg)

| | |
|---|---|
| ![From the cab, in rain](docs/shots/cockpit.jpg) | ![A barn coming apart](docs/shots/barn.jpg) |
| ![Slow motion on the caliche road](docs/shots/orbit.jpg) | ![Lightning ahead at 79 mph](docs/shots/chase.jpg) |

WebGL2, three.js, custom GLSL and synthesised Web Audio. Every texture, model and sound is generated in code; the build is one HTML file with no external requests.

## Run

```bash
npm install
npm run dev
```

Open http://localhost:5183.

## Build and host

```bash
npm run build
```

`dist/index.html` is the whole game. Put it on any static host (GitHub Pages, Cloudflare Pages, Netlify, S3), or run `npm run preview`.

## Controls

| Key | Action |
|---|---|
| W A S D / arrows | Drive |
| Space | Handbrake |
| E (hold, under 20 mph) | Drop a probe |
| C | Chase / cockpit camera |
| O | Slow-motion orbit camera |
| H | Hide the HUD completely, for recording |
| G | Graphics: High / Ultra |
| M | Mute |
| R | Restart |
| Drag, wheel | Look, zoom |

A gamepad works too: triggers, left stick, X to drop, Y camera, B orbit.

## How it fits together

- `src/world/storm.js` is the simulation: a Rankine-type vortex with inflow, updraft and a rear-flank slot, plus pressure and rain. The same wind field exists in GLSL (`src/shaders/common.js`) and bends grass, rain, dust and wires.
- `src/world/layout.js` places roads, fields, farms and the tornado track. The track is a function of x, so any point can tell whether it has been hit without stored state.
- `src/render/pipeline.js` is the frame graph: opaque HDR, volumetrics, depth-aware composite, particles, shutter blur, glass, bloom, exposure, AgX. `?noblur=1` turns the shutter blur off.
- `src/shaders/storm.js` holds the storm as one density field, so the wall cloud lowers into the funnel without a seam. `src/render/volumetrics.js` marches it at half resolution and rebuilds a full-resolution sky over successive frames. Cloud comes back in two layers (vortex and dust, then the deck behind) with rain and haze split around them.
- `src/render/farShadow.js` draws a second, wide shadow map for trees and buildings, so an evening shadow runs its full 200 m across the fields. The sun's own map covers only the ground near the camera.
- `src/world/treeModel.js` grows the trees (cottonwood, elm, osage orange, cedar, plum); `src/world/scenery.js` plants them and swaps distant ones for rendered cards. `src/world/grass.js` and `corn.js` draw the crops as real plants close in and hand over to shading on the ground further out.
- `src/world/farms.js` builds the barns, bins and house as separate boards and sheets, so a barn fails the way a real one does: roof first, then walls, then a heap. `farmYard.js`, `farmProps.js` and `house.js` hold the rest of the yard; `debris.js` flies the pieces.
- `src/vehicle/windshield.js` keeps a small water map of the glass: beads, runners, what the wipers push and leave, and the cracks.
- `src/main.js` loads each system as an independent module. `CONTRACT.md` documents the interfaces.

## Checks

```bash
node tools/sim.mjs
```

plays scripted runs against the real physics and scoring. With the dev server running,

```bash
node tools/keyshots.mjs shots/key ultra
```

renders the acceptance shots on the GPU, and

```bash
npm run test:play
```

plays a run in Chrome with real key presses (macOS Chrome path; edit it in `tools/play.mjs` for other systems). `tools/audio-test.mjs` measures the sound and `tools/profile.mjs` the frame cost. `tools/views.mjs` renders fixed review views, `tools/motion.mjs` renders consecutive frames from a moving camera, and `tools/marchtime.mjs` times the sky. `tools/cockpitshots.mjs` renders the cockpit in several kinds of weather, `tools/barnseq.mjs` a barn coming apart. `tools/ab.mjs` compares the frame cost of two URL settings by alternating them, and `tools/winding.mjs` lists any mesh whose triangles face inwards. URL options: `?q=ultra`, `?only=terrain,grass`, `?skip=rain`, `?basic=1`, `?fixed=1` (no dynamic resolution).

## Tested on

Chrome on an Apple M5 Max: about 12 ms a frame at 1920x1080 on High. Safari, Firefox, phones and weaker graphics chips have not been tested.

`docs/` holds the built page that GitHub Pages serves; after a change, run `npm run build` and copy `dist/index.html` over `docs/index.html`.

## Credits

[three.js](https://threejs.org) (MIT) and the [Overpass](https://github.com/RedHatOfficial/Overpass) typeface (SIL Open Font License 1.1).

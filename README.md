# Scorched Reborn

A modern, polished turn-based artillery battle game for the browser, inspired by
Scorched Earth and Worms. Play the classic 2D side-view game, or take the fight
to a fully 3D battlefield. Vanilla JavaScript, no build step, no external assets
(all audio is synthesized live via the Web Audio API). The 3D mode ships a
vendored, prebuilt copy of three.js, so it needs no install either.

## Play

Open `index.html` (classic 2D) or `3d.html` (3D) in any modern browser, or
serve the folder:

```sh
python3 -m http.server 8000
# then visit http://localhost:8000
```

### Controls

| Key | Action |
| --- | --- |
| ← / → | Aim turret (0°–180°) |
| ↑ / ↓ | Set fire power (1–100) |
| SPACE | Fire (hold to charge power, release to launch) |
| A / D | Drive left / right (costs fuel, limited by slope) |
| Q / E / Tab | Cycle weapons |
| X | Activate shield generator |
| ESC | Pause (controls reference, wrap/sound toggles, volume sliders, save & quit) |

## 3D mode

`3d.html` (or **PLAY IN 3D** on the 2D menu) plays the same game on a 3D
battlefield: a 1536×1536 deformable heightfield with spherical craters,
dirt mounds, fissures and landslides; aiming in bearing *and* elevation; a 2D
wind vector that pushes shells sideways; and all 18 weapons rebuilt in 3D
(MIRV fans, vortex pulls, orbital MASER and rod strikes, mushroom clouds,
the map-wide neutron pulse). It reuses the 2D game's items, shop, XP, sayings,
audio and AI profiles; the bots search bearing, elevation and power and correct
for crosswind. Saves are kept separate from the 2D game's.

The renderer uses WebGL with shadows, bloom, a per-theme sky, a surrounding
sea, lava or grid, GPU particles and weather. The HUD shows a
camera-relative wind compass, a tactical minimap and, with the Target Computer,
a predicted trajectory. **Graphics quality** (menu or pause screen) trades
resolution, shadows and bloom for speed.

| Key | Action |
| --- | --- |
| ← / → | Turn the turret (bearing) |
| ↑ / ↓ | Raise / lower the barrel (elevation 0°–90°) |
| R / F (or PgUp / PgDn, = / −) | Power up / down |
| Shift + any of the above | Fine adjustment |
| SPACE | Fire (hold to charge power) |
| W / S | Drive forward / back (costs fuel) |
| A / D | Turn the hull |
| Q / E / Tab | Cycle weapons |
| X | Activate shield |
| C | Cycle camera: aim, orbit, overview |
| Mouse drag / wheel | Orbit / zoom the camera |
| ESC | Pause |

## Features

- **Physics** — gravity + per-turn randomized wind, optional screen wrap-around,
  deformable heightmap terrain with smooth craters, dirt mounds that bury tanks,
  bedrock-deep fissures, and organic landslide slope relaxation. Fall damage with
  auto-deploying parachutes. A central flagpole wind vane flutters downwind and
  changes color with wind strength (green / yellow / red).
- **6 environment themes** cycling per round — Classic Hills, Alpine Peaks,
  Canyon Sandstone, Volcanic Wasteland (procedural branching lava veins),
  Cyberpunk Grid (scrolling binary rain, perspective grid), and Toxic Badlands —
  each with its own sky, celestial bodies, weather particles, soil fills and
  procedural textures.
- **18 weapons** — missiles, baby/tactical/thermonuclear nukes (full white-out
  flash + camera shake), the **Neutron Bomb** (the granddaddy: a fire
  confirmation prompt, then a battlefield-wide radiation pulse that pierces
  energy shields), MIRVs that split into three at apex, orbital MASER strikes
  (marker shell + space beam), rolling napalm droplets
  that melt terrain, singularity vortices, kinetic rods from orbit, wind-immune
  railguns, dirt bombs, bouncers, rollers, homing missiles, leapfrogs, fissure
  charges — plus shields, parachutes, fuel packs, magnetic deflector shields,
  engine/tread upgrades, target computers and tank skins.
- **Progression** — persistent XP & levels (damage, direct hits, kills, survival)
  with level-gated shop items (Lv 1–5). Bots earn XP and respect the same gates.
  Full match state (scores, levels, inventories, terrain) is saved to
  localStorage for save / resume.
- **Speech bubbles** — context-appropriate launch quotes with a dramatic beat
  before firing, and programmer-themed last words on destruction.
- **Procedural audio** — synthesized explosions, launches, shield hums, purchase
  arpeggios, and a looping synthwave soundtrack (kick, snare, A-minor arpeggio
  bassline), all generated in real time with the Web Audio API.
- **4 AI difficulty profiles** — Novice (wild error, ignores wind), Amateur
  (wind-corrected power), Professional (fine-grained ballistic search, smart
  shopping), and John Wick (multi-stage perfect ballistic simulation, maxed
  upgrades, heavy ordnance).

## Architecture

```
index.html        shell + menu/shop/pause/game-over overlays
css/style.css     UI styling
js/
  utils.js        constants, math helpers, seeded RNG, level curve
  audio.js        Web Audio synthesis engine (SFX + music sequencer)
  sayings.js      speech-bubble quote banks
  items.js        armory catalog & level gates
  terrain.js      deformable heightmap (craters/mounds/fissures/landslides)
  themes.js       6 environment themes, sky & terrain texture rendering
  effects.js      particles, weather, camera shake, flash, speech bubbles
  tank.js         tank entity: physics, driving, shields, skins, rendering
  projectile.js   ballistic shells + special behaviors, hazards (napalm,
                  vortex, orbital MASER strike, rod strikes)
  ai.js           4 AI profiles, ballistic search, bot shopping
  persistence.js  localStorage match saves + XP profiles
  shop.js         intermission shop UI
  game.js         round/turn state machine, combat resolution, HUD, render
  main.js         bootstrap, input, menus, fixed-step game loop
tests/smoke.js    headless smoke test (node tests/smoke.js)

3d.html           3D shell (loads the shared js/ modules, then js3d/)
css/style3d.css   3D overlay styling
js3d/
  core3d.js       world constants, vector helpers, per-theme 3D lighting
  terrain3d.js    2D heightfield: craters, mounds, fissures, landslides, saves
  fx3d.js         renderer-agnostic particles, rings, fireballs, mushroom clouds
  tank3d.js       Tank subclass: heading, bearing, driving, 3D muzzle
  projectile3d.js 3D shells and hazards for every weapon
  ai3d.js         bearing/elevation/power search with crosswind correction
  game3d.js       round/turn state machine, combat, simulation for aim guides
  render3d.js     three.js scene: terrain, sky, sea, tanks, FX, cameras
  hud3d.js        2D overlay: panels, wind compass, minimap, name tags
  main3d.js       bootstrap, input, menus, fixed-step loop
vendor/three.bundle.min.js  prebuilt three.js r187 (MIT, see LICENSE-three.txt)
tools/three-entry.js        entry for rebuilding it: npm run vendor:three
tests/smoke3d.js  headless 3D smoke test (node tests/smoke3d.js)
```

## Testing

```sh
npm test          # both suites; or node tests/smoke.js / node tests/smoke3d.js
```

The 2D test runs a full bot-vs-bot match (all four AI profiles), a save/restore round-trip,
and fires every weapon in the catalog through a stubbed canvas, asserting the
match reaches completion without runtime errors.

The 3D test checks the heightfield, a full four-bot match, John Wick's aim in calm
and crosswind, six-player spawns, save/restore, every weapon, burying, fall damage,
nukes, magnetic shields, MIRVs, the neutron pulse and driving, all without a GPU.

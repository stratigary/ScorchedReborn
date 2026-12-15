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

### Android app and touch screens

There's an Android app with both the 2D and 3D games in it:
**[download ScorchedReborn.apk](https://github.com/stratigary/ScorchedReborn/releases/download/android-latest/ScorchedReborn.apk)**.
Open the link on your phone, open the download, and allow installing from your
browser if Android asks. New versions install over the old one and keep your
saves.

The app (`android/`) is a full-screen, landscape WebView that carries its own
copy of the game and serves it from a local https address, so it plays offline
and WebGL, Web Audio and saved matches work as on the web. The back button
pauses (or closes a dialog, or goes back from 3D to the 2D menu), and the game
pauses and goes quiet when you switch away. GitHub Actions
(`.github/workflows/android.yml`) builds it on every change to the game; pushes
to `main` update the download. To build it yourself, open `android/` in Android
Studio, or run `./gradlew assembleRelease` there with the Android SDK installed.
It's signed with `android/sideload.keystore`, a key that ships with the source
on purpose so every build installs over the last one: fine for sideloading, but
use your own private key before publishing to a store.

On phones and tablets (in the app or a mobile browser) the game shows on-screen
controls, and in 3D you drag with one finger to orbit and pinch to zoom:

| Button | 2D | 3D |
| --- | --- | --- |
| left pad | ◀ ▶ drive | ▲ ▼ drive, ⟲ ⟳ steer |
| right pad | ◀ ▶ aim, PWR+ / PWR− power | ◀ ▶ turret, ▲ ▼ elevation; PWR+ / PWR− beside it |
| FIRE | tap to fire, hold to charge power | same |
| WPN ▲ / WPN ▼, 🛡 | cycle weapons, shield (again: battery) | same |
| FINE | small, precise aim steps while it's lit | same |
| ⏸ / 🎥 / ⟲ REPLAY | pause | pause, camera mode, replay the last shot |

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
wind vector that pushes shells sideways; and every weapon rebuilt in 3D
(MIRV fans, vortex pulls, orbital MASER and rod strikes, mushroom clouds,
the map-wide neutron pulse, and the newer arsenal described below). The 3D
game has its own take on the EMP, the **EMP Shell** ($3,500, level 2), in
place of the 2D game's EMP Burst. It does no damage and digs no crater, but every tank within
130 units (yours too, if you're that close) loses its shield, its magnetic
field goes dead, and its next turn is *shorted*: no driving, no shield, no
trajectory preview or reticle, the bearing and elevation readouts drift, the
range-finder blanks and the wind readout shows a confident wrong value. Shorted
bots aim three times worse; serious bots buy EMPs and use them on enemies
hiding behind shields. It reuses the 2D game's items, shop, XP, sayings,
audio and AI profiles; the bots search bearing, elevation and power and correct
for crosswind. Saves are kept separate from the 2D game's.

The newer weapons work like this in 3D:

- **Decoy Tank**: an inflatable tank in your colours pops up where the shell
  lands. Homing missiles prefer it, bots can't tell it from the real thing
  (they shoot at it and put up their own off to one side), and any solid hit
  or nearby blast bursts it. It stays up between turns.
- **Grappling Shot**: a small blast; cables shoot out to every other tank
  within 150 units and reel them toward the hook.
- **Glacier Bomb**: a small blast, then a disc of ground freezes for the rest
  of the round. Ice can't be cratered and doesn't slide, tanks on an icy slope
  slip downhill and can barely climb it.
- **Quake Charge**: a small blast, then a shockwave rolls out 260 units,
  heaving the ground into rings, toppling trees and throwing tanks into the air.
- **Teleporter Round**: you reappear where the shell lands (beside a tank it
  hits, at the arena's edge if it lands outside).
- **Acid Rain Shell**: a sickly green cloud drifts downwind for four seconds,
  raining drops that eat the ground and chip at any tank underneath.
- **Napalm MIRV**: splits at the apex into three warheads that each splash napalm.
- **Carpet Bomb**: a bomber flies in along your line of fire and lays eight
  bombs across the mark.
- **Meteor Shower**: ten meteors streak down anywhere on the map.
- **The Refund**: a coin flip: a triple-damage jackpot round, or it goes off in
  the barrel.
- **Shield Battery** (utility): press X with a shield up to recharge it by 50.

The camera pulls back for the bomber, the acid cloud and the meteor shower
instead of chasing single bombs. The newer weapons have their own sounds too,
built in `js3d/weaponsfx3d.js` from `sfx.js`'s own building blocks (sfx.js
itself is unchanged).

The arena sits inside a much larger world: the ground carries on past the
battlefield edge into themed landscapes (forested ranges and a coastline,
snow peaks, mesas, a smoking volcano on the skyline, neon hills, sludge bays)
that run out to the horizon. Tanks stay inside the arena, which is marked by
a line of beacon pylons, but shells that fly out still land and explode on the
land or splash into the sea beyond it.

Each theme scatters destructible scenery across the arena: pines, oaks, rocks,
ruins, cacti, burnt trees, glowing crystals, neon pylons, giant fungi and toxic
barrels. Blasts shatter what they hit and topple the trees around them, tanks
flatten trees, cacti and barrels they drive into (rocks and ruins stop them),
napalm sets them alight, craters drop them and dirt buries them, and toxic
barrels go up in chain reactions. All of it is saved with the match.

- **Kill cam** — when a shot is about to destroy a tank, time slows to a crawl
  and the camera swoops in beside the victim, with letterbox bars, depth of
  field and muffled sound, then speeds back up.
- **Last-shot trail** — the path of your previous shot stays on the battlefield
  as a dashed amber line, and the HUD shows the bearing, elevation and power
  you used, so you can correct without buying the Target Computer.
- **Instant replay** — press **V** on any turn to rewatch the last volley from
  a cinematic side angle in slow motion, with the terrain, scenery and tanks
  as they were before it landed.

The renderer uses WebGL with shadows, ambient occlusion, bloom, anti-aliasing,
colour grading, reflections from a sky environment map, a per-theme sky,
shallow-water colour and surf, GPU particles and weather. Tanks are detailed
models with tracks, road wheels, a faceted turret and a muzzle brake; firing
kicks the barrel back with a muzzle flash and rocks the hull, and driving
scrolls the treads and throws up dust. The HUD shows a camera-relative wind
compass, a tactical minimap and, with the Target Computer, a predicted
trajectory. **Graphics quality** (menu or pause screen) trades resolution,
shadows, ambient occlusion, bloom and scenery density for speed.

Sound is fully 3D and heard from the camera. Every battlefield sound has a
place in the world: explosions arrive after their flash when they are far
away, lose their crack and keep their rumble with distance, and echo off the
landscape through a reverb built for each theme (slap-back off the canyon
walls, a long ring in the alpine valley, a metallic hall on the grid). Big
blasts are layered (crack, fireball, boom, sub thump, rolling thunder,
falling debris); a close one ducks the mix, muffles your hearing and leaves a
ringing in your ears. Shells whistle past with Doppler, tanks idle, rev,
clatter their tracks and whine their turrets, shields hum, wrecks and trees
burn, surf, lava or sludge laps at the nearest shore, the wind follows the
battle wind, and birds, hawks, creaking ice or data blips fill the quiet
(birds go silent for a while after a blast). Slow motion pitches everything
down. **3D audio** (menu or pause screen) picks *Headphones*, which uses HRTF
so sounds come from above, behind and around you, or *Speakers*, plain stereo.

Weapons are voiced by `sfx.js`, a hybrid sample + procedural engine: each of
its 18 weapons has its own launch, special moment (bouncer bounces, leapfrog
hops, the MIRV split, homing lock-on, orbital strikes and rods being called
in, the singularity opening) and impact, and the newer weapons get voices in
the same style (the grapple's winch, the quake's rumble, the bomber's drone,
the sky tearing open for the meteors, the Refund's ka-ching or sad trombone). Shells whistle as they rise and fall,
the roller rumbles with its speed, and an air-raid siren sounds while a nuke is
in the air, cut off right before it lands. Firing a nuke starts a launch
countdown first (2–3.5 s, longer for bigger bombs): the siren winds up, the
camera creeps in on the launcher, the world slows to a crawl and all but
freezes for a breath, then the gun fires and the shell carries the siren up. Blasts arrive after their flash: up
to about a third of a second from across the map. In the kill cam and replays
they slow down, drop in pitch and muffle along with everything else. Its
optional `.mp3` samples go in [`audio/`](audio/README.md).

The pause menu has three volume sliders: **Music**, **Effects** and
**Weather**. Weather covers the wind and whatever is falling in that
location: snow's hush, a sandstorm's grit, volcanic ash pattering down, acid
rain sizzling, the data rain's ticking, and the Windstorm's roaring gale.

When every human tank is out, a bar offers **Fast forward** (G: 3× or 6×, no
kill cam or nuke countdown) and **Skip to round end** (N: the rest of the
round plays out silently in a few seconds; if the computers still haven't
finished each other after three minutes of game time, the healthiest tank
wins on points).

Every sound is synthesized, but you can also drop your own recordings into
[`sounds/`](sounds/README.md) for the rest of the mix: `tank-destroyed…` and
`splash…` (plus the explosion and cannon slots, which only apply to blasts
that aren't a weapon's, such as barrels, or to weapons when `sfx.js` is
missing). Both folders need the game served over http (see Play).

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
| X | Activate shield (again with a shield up: recharge it from a Shield Battery) |
| C | Cycle camera: aim, orbit, overview |
| V | Instant replay of the last shot (V, Space or Esc to skip) |
| G | Once every human is out: fast forward the computers (1× → 3× → 6×) |
| N | Once every human is out: skip to the end of the round |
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
- **30 weapons** — missiles, Heavy Missiles, baby/tactical/thermonuclear nukes (full white-out
  flash + camera shake), the **Neutron Bomb** (the granddaddy: a fire
  confirmation prompt, then a battlefield-wide radiation pulse that pierces
  energy shields), MIRVs that split into three at apex, orbital MASER strikes
  (marker shell + space beam), rolling napalm droplets
  that melt terrain, singularity vortices, kinetic rods from orbit, wind-immune
  railguns, dirt bombs, bouncers, rollers, homing missiles, leapfrogs, fissure
  charges, and the newer arsenal: Decoy Tank, Grappling Shot, Glacier Bomb,
  Quake Charge, Teleporter Round, Acid Rain Shell, Napalm MIRV, EMP Burst,
  Carpet Bomb, Meteor Shower and The Refund — plus shields, shield batteries, parachutes, fuel packs, magnetic deflector shields,
  engine/tread upgrades, target computers and tank skins.
- **Progression** — persistent XP & levels (damage, direct hits, kills, survival)
  with level-gated shop items (Lv 1–5). Bots earn XP and respect the same gates.
- **Economy** — every hit pays $20 per point of damage, shields included, and
  shells do 1.5× damage to shields, so early shield walls go down in a few
  missiles instead of a dozen. Survival ($2,000) and win ($2,500) pay grow by
  $1,000 a round, unspent cash earns 5% interest between rounds, and each
  level-up pays $1,500 × the new level. Pre-Deploy Shield unlocks at level 3,
  and the cheap **Heavy Missile** ($600 for 5, 45 damage) fills the gap between
  the Missile and the Baby Nuke (now 3 to a crate).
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
  mobile.js       phones: stage fit, bigger menus, on-screen controls, app back button
tests/smoke.js    headless smoke test (node tests/smoke.js)

3d.html           3D shell (loads the shared js/ modules, then js3d/)
css/style3d.css   3D overlay styling
js3d/
  core3d.js       world constants, vector helpers, value noise, per-theme 3D lighting
  terrain3d.js    arena heightfield (craters, mounds, fissures, landslides, saves),
                  the far landscape beyond it, and destructible scenery
  fx3d.js         renderer-agnostic particles, rings, fireballs, mushroom clouds
  sounds3d.js     finds and loads optional recordings dropped into sounds/
  weaponsfx3d.js  bridge to sfx.js: weapon ids -> sound keys, world scale, flight loops
  audio3d.js      spatial audio: HRTF panning, distance delay & absorption, themed
                  reverb, engines, fires, ambience, ducking; blasts and whistles
                  when sfx.js is missing
  tank3d.js       Tank subclass: heading, bearing, driving, 3D muzzle
  projectile3d.js 3D shells and hazards for every weapon
  ai3d.js         bearing/elevation/power search with crosswind correction
  game3d.js       round/turn state machine, combat, kill cam, aim simulation
  replay3d.js     records each volley and plays it back (instant replay)
  render3d.js     three.js scene: terrain, sky, sea, shells, FX, cameras, post
  render3d-world.js  far landscape mesh, water depth, boundary, scenery, env map
  render3d-tank.js   tank models, recoil, muzzle flash, treads
  hud3d.js        2D overlay: panels, wind compass, minimap, name tags
  main3d.js       bootstrap, input, menus, fixed-step loop
vendor/three.bundle.min.js  prebuilt three.js r187 (MIT, see LICENSE-three.txt)
tools/three-entry.js        entry for rebuilding it: npm run vendor:three
tests/smoke3d.js  headless 3D smoke test (node tests/smoke3d.js)
sfx.js            weapon sound engine (HybridTankSFX): launch/special/impact per weapon,
                  whistles, roller rumble, nuke sirens; loaded by 3d.html
audio/            optional .mp3 samples for sfx.js (see its README)
sounds/           optional recorded sound effects for the 3D mode (see its README)
android/          the Android app: a WebView that bundles the game (built by
                  .github/workflows/android.yml, or Android Studio)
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
nukes, magnetic shields, MIRVs, the neutron pulse, driving, the landscape beyond
the arena, scenery destruction and saving, the kill cam's slow motion, the
last-shot trail and that an instant replay leaves the battlefield untouched, all
without a GPU.

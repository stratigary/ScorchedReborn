# audio/ — samples for the weapon sound engine (sfx.js)

The 3D game's weapon sounds come from `sfx.js` (HybridTankSFX). Every sound is
synthesized, so this folder can stay empty. Drop in any of these files and
the engine layers the recording into the sounds that use it:

| File               | Used for                                          |
|--------------------|---------------------------------------------------|
| `cannon.mp3`       | the gun firing (shells and bombs)                 |
| `blast_crack.mp3`  | the sharp crack of missiles and nukes going off   |
| `blast_deep.mp3`   | the deep boom of nukes, rods, roller, singularity |
| `dirt_hit.mp3`     | dirt bombs landing                                |
| `gravel_slide.mp3` | dirt bombs and the fissure charge                 |
| `fire_whoosh.mp3`  | napalm igniting, rocket motors (MIRV, homing...)  |
| `fire_crackle.mp3` | napalm burning, the orbital MASER                 |
| `metal_clang.mp3`  | bouncer, roller, railgun and other metal hits     |
| `rock_crack.mp3`   | fissure charge, kinetic rods, railgun             |
| `nuke_siren.mp3`   | the air-raid siren while a nuke is in the air     |

- The names must match exactly (lower case, `.mp3`).
- Short, dry, mono clips work best: the engine adds the distance, echo and
  direction itself.
- Files are only loaded when the game is served over http
  (`python3 -m http.server`, `npx http-server`, ...). The game reads the
  folder listing and fetches only the files that are actually here, so an
  empty folder costs nothing. Opened as a `file://` page, the browser blocks
  the loading and everything stays synthesized.
- They load on your first click or key press; reload the page after adding
  files.

The other sounds (ambience, tank engines, trees, the sea, wrecked tanks)
come from `js3d/audio3d.js`; its optional recordings go in `sounds/`.

# Custom sound effects (3D mode)

Drop audio files in this folder and the 3D mode (`3d.html`) plays them instead
of its built-in synthesized sounds. They are still placed in the 3D world:
distant blasts arrive late and muffled, echo off the landscape, and slow down
in the kill cam and replays.

Weapon sounds (every weapon's firing, flight and explosion) come from
`sfx.js`, whose own samples go in [`../audio/`](../audio/README.md). The
explosion and cannon slots below are used for blasts that aren't a weapon's
(exploding barrels, wrecks) and for weapons only if `sfx.js` is missing.

The start of the file name decides what a file is used for:

| File name starts with | Used for |
| --- | --- |
| `explosion-small` | small blasts (dirt bombs, napalm, small warheads) |
| `explosion-medium` | ordinary missiles and shells |
| `explosion-large` | heavy warheads |
| `explosion` | any size, when the matching size above has no file |
| `nuke` | nuclear and neutron blasts |
| `cannon` | the tank gun firing |
| `tank-destroyed` | a tank being destroyed |
| `splash` | shells landing in the sea |

Examples: `explosion-large.wav`, `explosion-large-2.ogg`, `explosion_03.mp3`,
`cannon (heavy).wav`. Put several files in one slot and the game picks one at
random each time, which sounds more natural. If a size is missing, the game
uses the nearest one and pitches it up or down to fit.

- Formats: WAV, OGG, MP3, M4A/AAC, FLAC, WebM/Opus (whatever your browser plays).
- Loudness doesn't matter much: every file is levelled to the same peak.
- Short files work best: about 1–4 seconds for explosions, under 1 second for
  the cannon. Trim silence from the start so the sound lines up with the flash.
- The menu and pause screen show how many files were picked up.

**The game must be served over http to read this folder** (opening `3d.html`
straight from disk won't work, browsers block that). From the game folder run
`python3 -m http.server 8000` or `npm run dev`, then open the address it
prints. Both servers list the folder, so new files are found just by
reloading the page. On a host without folder listings (e.g. GitHub Pages),
also add a `sounds.json` here listing the file names:

```json
["explosion-large.wav", "explosion-medium-1.ogg", "cannon.wav"]
```

Check the licence of every sound you add (CC0 or "royalty free" for games is
easiest) and note where it came from, especially if you share the game.

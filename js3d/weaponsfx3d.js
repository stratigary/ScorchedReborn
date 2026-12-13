'use strict';
/* ===== Weapon sounds: bridge to the hybrid sample + procedural engine (sfx.js) =====
 * sfx.js (HybridTankSFX) voices every weapon: launch, the special moments
 * (bounces, hops, MIRV split, homing lock, orbital strikes, vortex) and the
 * impact, plus flight loops (whistle, nuclear siren, roller rumble). It loads
 * optional .mp3 samples from audio/ and synthesizes whatever is missing.
 *
 * This bridge
 *   - maps the catalog's weapon ids to HybridTankSFX keys: its own 18, plus
 *     voices for the newer weapons (decoy, grapple, glacier, quake, teleport,
 *     acid rain, carpet bomb, meteor shower, the Refund) built here from
 *     sfx.js's own primitives and added to its table, so sfx.js stays as is
 *   - converts world positions: sfx.js is tuned for a small world (panner
 *     reference 25, max 400, air absorption per unit), so game units are
 *     scaled by K before they reach it, the listener included
 *   - runs the flight loops from the live shell list every frame, so a loop
 *     can't outlive its shell (impacts, splits, shells leaving the map, round
 *     ends, replays)
 *   - returns whether it handled a sound, so the caller falls back to Audio3D
 *     only when sfx.js isn't there
 *   - slows it down with the game (kill cam, replays), like the rest of the
 *     mix: every source it creates is detuned, every one-shot's timing is
 *     stretched and its output runs through a muffling low-pass, all from
 *     outside, so sfx.js itself stays untouched
 * Everything that isn't a weapon (ambience, engines, scenery, shields, tank
 * wrecks, sea splashes) stays with Audio3D.
 */

/**
 * Voices for the weapons sfx.js doesn't know, in its own format: each phase
 * is called with `this` = the HybridTankSFX instance, so they use its buses,
 * samples (with synthesized fallbacks) and primitives, and slow motion
 * stretches them like the rest.
 */
const EXTRA_VOICES3D = {
  decoyTank: {
    launch(pos) {
      const bus = this._createBus(pos, 0.2);
      this._playSample('cannon', { bus, rate: 1.25, gain: 0.5, fallback: () => this._subDrop(bus, 180, 60, 0.14, 0.4) });
    },
    impact(pos) {
      // a soft thump and the hiss of a big balloon filling
      const bus = this._createBus(pos, 0.25);
      this._subDrop(bus, 90, 40, 0.18, 0.35);
      this._noise(bus, { filter: 'bandpass', f0: 900, f1: 2600, q: 2, dur: 0.9, gain: 0.3, attack: 0.05, delay: 0.05 });
      this._tone(bus, { type: 'sine', f0: 160, f1: 260, dur: 0.6, gain: 0.08, delay: 0.1 });
    },
  },
  grappleShot: {
    launch(pos) {
      const bus = this._createBus(pos, 0.2);
      this._playSample('cannon', { bus, rate: 1.1, gain: 0.6, fallback: () => this._subDrop(bus, 160, 50, 0.16, 0.45) });
      this._fmMetal(bus, { carrier: 900, ratio: 1.5, modDepth: 400, dur: 0.12, gain: 0.12, delay: 0.03 });
    },
    special(pos, n = 1) {
      // cables firing out, then the winch reeling in
      const bus = this._createBus(pos, 0.3);
      for (let i = 0; i < Math.min(3, Math.max(1, n)); i++) this._noise(bus, { filter: 'highpass', f0: 3000, f1: 1200, dur: 0.12, gain: 0.25, delay: i * 0.05 });
      this._tone(bus, { type: 'sawtooth', f0: 70, f1: 140, dur: 0.5, gain: 0.12, delay: 0.08 });
      this._fmMetal(bus, { carrier: 520, ratio: 2.1, modDepth: 300, dur: 0.25, gain: 0.14, delay: 0.5 });
    },
    impact(pos) {
      const bus = this._createBus(pos, 0.3);
      this._subDrop(bus, 110, 36, 0.25, 0.4);
      this._fmMetal(bus, { carrier: 700, ratio: 2.76, modDepth: 700, dur: 0.3, gain: 0.25 });
      this._noise(bus, { f0: 1800, f1: 200, dur: 0.25, gain: 0.35 });
    },
  },
  glacierBomb: {
    launch(pos) {
      const bus = this._createBus(pos, 0.25);
      this._playSample('cannon', { bus, rate: 0.95, gain: 0.65, fallback: () => this._subDrop(bus, 150, 45, 0.18, 0.5) });
    },
    impact(pos) {
      // a crack, then the crackle of ground freezing over
      const bus = this._createBus(pos, 0.55);
      this._subDrop(bus, 100, 30, 0.3, 0.4);
      this._playSample('rockCrack', { bus, rate: 1.4, gain: 0.6, fallback: () => this._noise(bus, { filter: 'highpass', f0: 2500, f1: 900, dur: 0.2, gain: 0.45 }) });
      for (let i = 0; i < 9; i++) this._fmMetal(bus, { carrier: 2200 + Math.random() * 1800, ratio: 1.41, modDepth: 900, dur: 0.12, gain: 0.07, delay: 0.12 + i * 0.07 + Math.random() * 0.04 });
      this._noise(bus, { filter: 'highpass', f0: 6000, f1: 3000, dur: 1.0, gain: 0.12, attack: 0.2, delay: 0.1 });
    },
  },
  quakeCharge: {
    launch(pos) {
      const bus = this._createBus(pos, 0.2);
      this._playSample('cannon', { bus, rate: 0.82, gain: 0.7, fallback: () => this._subDrop(bus, 130, 40, 0.2, 0.55) });
    },
    special(pos) {
      // the shockwave: a long sub rumble with gravel rattling through it
      const bus = this._createBus(pos, 0.5);
      this._subDrop(bus, 48, 22, 1.4, 0.75);
      this._noise(bus, { brown: true, f0: 260, f1: 60, dur: 1.5, gain: 0.55, attack: 0.08, distort: true });
      this._playSample('gravelSlide', { bus, rate: 0.8, gain: 0.6, delay: 0.2, dur: 1.2,
        fallback: () => this._noise(bus, { brown: true, f0: 700, f1: 140, dur: 1.0, gain: 0.3, delay: 0.2 }) });
      this._duck(0.06);
    },
    impact(pos) {
      const bus = this._createBus(pos, 0.35);
      this._subDrop(bus, 90, 28, 0.35, 0.55);
      this._playSample('dirtHit', { bus, rate: 0.85, gain: 0.8, fallback: () => this._noise(bus, { brown: true, f0: 500, f1: 90, dur: 0.4, gain: 0.55 }) });
    },
  },
  teleporter: {
    launch(pos) {
      const bus = this._createBus(pos, 0.3);
      this._playSample('cannon', { bus, rate: 1.15, gain: 0.5, fallback: () => this._subDrop(bus, 170, 60, 0.14, 0.4) });
      this._tone(bus, { type: 'sine', f0: 400, f1: 1400, dur: 0.35, gain: 0.1 });
    },
    impact(pos) {
      // shimmering up-sweep: in one place, out the other
      const bus = this._createBus(pos, 0.6);
      this._tone(bus, { type: 'sine', f0: 220, f1: 1760, dur: 0.45, gain: 0.22 });
      this._tone(bus, { type: 'triangle', f0: 330, f1: 2640, dur: 0.45, gain: 0.12, delay: 0.03 });
      this._fmMetal(bus, { carrier: 1600, ratio: 1.5, modDepth: 1200, dur: 0.5, gain: 0.1, delay: 0.1 });
      this._noise(bus, { filter: 'bandpass', f0: 1200, f1: 6000, q: 3, dur: 0.5, gain: 0.15 });
    },
  },
  acidRain: {
    launch(pos) {
      const bus = this._createBus(pos, 0.25);
      this._playSample('cannon', { bus, rate: 1.0, gain: 0.65, fallback: () => this._subDrop(bus, 150, 45, 0.16, 0.45) });
    },
    impact(pos) {
      // a wet burst, then the sizzle of the downpour starting
      const bus = this._createBus(pos, 0.4);
      this._subDrop(bus, 110, 34, 0.25, 0.4);
      this._noise(bus, { f0: 1600, f1: 300, dur: 0.3, gain: 0.4 });
      this._playSample('fireCrackle', { bus, rate: 1.6, gain: 0.35, delay: 0.25, dur: 3.2,
        fallback: () => this._noise(bus, { filter: 'highpass', f0: 4000, f1: 2500, dur: 3.4, gain: 0.16, attack: 0.5, delay: 0.25 }) });
    },
  },
  carpetBomb: {
    launch(pos) {
      const bus = this._createBus(pos, 0.25);
      this._playSample('cannon', { bus, rate: 0.92, gain: 0.7, fallback: () => this._subDrop(bus, 150, 45, 0.18, 0.5) });
    },
    special(pos) {
      // the bomber passing over: a droning engine swelling and fading
      const bus = this._createBus(pos, 0.5);
      this._tone(bus, { type: 'sawtooth', f0: 62, f1: 54, dur: 3.2, gain: 0.12 });
      this._tone(bus, { type: 'sawtooth', f0: 93, f1: 81, dur: 3.2, gain: 0.07 });
      this._noise(bus, { brown: true, f0: 500, f1: 260, dur: 3.2, gain: 0.3, attack: 1.2 });
    },
    impact(pos) {
      const bus = this._createBus(pos, 0.4);
      this._subDrop(bus, 110, 30, 0.32, 0.55);
      this._playSample('blastCrack', { bus, rate: 0.95, gain: 0.7, fallback: () => this._noise(bus, { f0: 1800, f1: 140, dur: 0.38, gain: 0.55 }) });
    },
  },
  meteorShower: {
    launch(pos) {
      const bus = this._createBus(pos, 0.3);
      this._playSample('cannon', { bus, rate: 0.85, gain: 0.7, fallback: () => this._subDrop(bus, 140, 40, 0.2, 0.55) });
    },
    special(pos) {
      // the sky tearing open
      const bus = this._createBus(null, 0.8);
      this._noise(bus, { filter: 'bandpass', f0: 300, f1: 2400, q: 1.5, dur: 2.2, gain: 0.28, attack: 0.6 });
      this._tone(bus, { type: 'sine', f0: 60, f1: 35, dur: 2.4, gain: 0.25 });
    },
    impact(pos) {
      const bus = this._createBus(pos, 0.45);
      this._subDrop(bus, 100, 26, 0.45, 0.65);
      this._playSample('blastDeep', { bus, rate: 1.1, gain: 0.7, fallback: () => this._noise(bus, { brown: true, f0: 1200, f1: 90, dur: 0.6, gain: 0.6, distort: true }) });
      this._playSample('rockCrack', { bus, rate: 0.9, gain: 0.5, delay: 0.04, fallback: () => this._noise(bus, { filter: 'highpass', f0: 2600, f1: 900, dur: 0.18, gain: 0.3, delay: 0.04 }) });
    },
  },
  theRefund: {
    launch(pos) {
      const bus = this._createBus(pos, 0.25);
      this._playSample('cannon', { bus, rate: 1.0, gain: 0.7, fallback: () => this._subDrop(bus, 160, 45, 0.16, 0.45) });
    },
    special(pos, jackpot = 1) {
      const bus = this._createBus(pos, 0.3);
      if (jackpot) {
        // ka-ching
        this._fmMetal(bus, { carrier: 1320, ratio: 3.5, modDepth: 500, dur: 0.5, gain: 0.18 });
        this._fmMetal(bus, { carrier: 1760, ratio: 3.5, modDepth: 500, dur: 0.6, gain: 0.16, delay: 0.09 });
        this._tone(bus, { type: 'triangle', f0: 2640, f1: 2640, dur: 0.4, gain: 0.08, delay: 0.09 });
      } else {
        // the sad trombone of a jammed breech
        this._tone(bus, { type: 'sawtooth', f0: 330, f1: 300, dur: 0.22, gain: 0.08 });
        this._tone(bus, { type: 'sawtooth', f0: 300, f1: 270, dur: 0.22, gain: 0.08, delay: 0.24 });
        this._tone(bus, { type: 'sawtooth', f0: 270, f1: 200, dur: 0.6, gain: 0.08, delay: 0.48 });
      }
    },
    impact(pos) {
      const bus = this._createBus(pos, 0.35);
      this._subDrop(bus, 120, 30, 0.32, 0.5);
      this._playSample('blastCrack', { bus, rate: 1.05, gain: 0.8, fallback: () => this._noise(bus, { f0: 2000, f1: 160, dur: 0.35, gain: 0.55 }) });
      this._fmMetal(bus, { carrier: 980, ratio: 2.76, modDepth: 500, dur: 0.18, gain: 0.08, delay: 0.05 });
    },
  },
};

const WeaponSFX3D = {
  K: 0.2,                 // game units -> sfx.js units
  sfx: null,
  unlocked: false,
  dir: 'audio/',

  KEYS: {
    missile: 'basicMissile', heavymissile: 'basicMissile', dirt: 'dirtBomb', bouncer: 'bouncer', babynuke: 'babyNuke',
    roller: 'roller', megadirt: 'megaDirtBomb', napalm: 'napalm', tacnuke: 'tacticalNuke',
    leapfrog: 'leapFrog', fissure: 'fissureCharge', mirv: 'mirv', laser: 'orbitalMaser',
    homing: 'homingMissile', railgun: 'railgun', kinetic: 'kineticRods', singularity: 'singularity',
    thermo: 'thermonuclear', neutron: 'neutronBomb',
    decoy: 'decoyTank', grapple: 'grappleShot', glacier: 'glacierBomb', quake: 'quakeCharge',
    teleport: 'teleporter', acidrain: 'acidRain', napalmmirv: 'mirv', carpet: 'carpetBomb',
    meteor: 'meteorShower', refund: 'theRefund',
  },
  SIRENS: { babynuke: 'baby', tacnuke: 'tactical', thermo: 'thermo', neutron: 'neutron' },

  _whistles: new Map(),   // shell -> whistle handle
  _rollers: new Map(),    // shell -> roller handle
  _sirens: new Map(),     // tier -> siren handle
  _armed: null,           // tier whose siren winds up before its nuke is fired
  _sirenHeld: new Set(),  // tiers that just detonated: silent until none of that tier is in flight
  _camProxy: null,
  rate: 1,                // < 1 in slow motion: lower and longer
  _live: new Set(),       // sources still sounding (their pitch follows the rate)
  _slowLP: null,

  get available() { return typeof HybridTankSFX === 'function'; },

  _engine() {
    if (!this.sfx && this.available) {
      this.sfx = new HybridTankSFX();
      // ~2.5 map widths per second: across the arena a blast is heard ~0.3 s after its flash
      this.sfx.speedOfSound = MAP3D * this.K * 2.5;
      if (!this.sfx.weapons) this.sfx.weapons = {};
      for (const [k, v] of Object.entries(EXTRA_VOICES3D)) if (!this.sfx.weapons[k]) this.sfx.weapons[k] = v;
    }
    return this.sfx;
  },

  /**
   * First user gesture: create / resume the AudioContext and load whatever
   * samples are in audio/. Only files the folder listing shows are fetched,
   * so missing ones don't fill the console with 404s.
   */
  unlock() {
    const s = this._engine();
    if (!s) return;
    if (this.unlocked) { s.init(); return; }
    this.unlocked = true;
    s.init();
    this._installSlowMo(s);
    const local = typeof location !== 'undefined' && location.protocol === 'file:';
    if (local || typeof fetch === 'undefined') return;
    (async () => {
      let listed = null;
      try {
        const r = await fetch(this.dir, { cache: 'no-store' });
        if (r.ok) listed = new Set(SoundBank3D._parseListing(await r.text()).map(n => n.toLowerCase()));
      } catch (e) { /* no listing */ }
      if (listed && typeof SAMPLE_FILES !== 'undefined') {
        for (const [k, f] of Object.entries(SAMPLE_FILES)) if (!listed.has(f.toLowerCase())) delete SAMPLE_FILES[k];
        if (!Object.keys(SAMPLE_FILES).length) return;
      }
      await s.loadSamples('./' + this.dir);
      this.loaded = Object.keys(s.samples);
    })();
  },

  setMuted(on) {
    const s = this._engine();
    if (!s) return;
    s.setMuted(on);
    if (on) this._forgetLoops();    // sfx.js stopped them all
  },

  /** Pause menu: freeze the weapon mix with the game. */
  setPaused(on) {
    const c = this.sfx && this.sfx.ctx;
    if (!c) return;
    if (on) c.suspend(); else c.resume();
  },

  setVolume(v) { const s = this._engine(); if (s) s.setVolume(v); },

  /* ---- slow motion ---- */

  _cents() { return 1200 * Math.log2(this.rate); },

  /**
   * Hook sfx.js's context and primitives once:
   *  - every oscillator / buffer source it makes is detuned by the current
   *    rate and tracked while it sounds, so loops already playing (whistles,
   *    sirens, the roller) glide down too when the kill cam kicks in
   *  - tones, noise bursts, sub drops, FM clangs and samples have their
   *    durations, delays and attacks stretched by 1 / rate
   *  - master -> low-pass -> compressor -> speakers, the low-pass closing in
   *    slow motion like the main mix's
   */
  _installSlowMo(s) {
    const c = s.ctx;
    if (!c || this._slowLP || typeof c.createOscillator !== 'function') return;
    const W = this;
    const track = (node) => {
      if (W.rate !== 1) node.detune.value = W._cents();
      W._live.add(node);
      node.addEventListener('ended', () => W._live.delete(node));
      return node;
    };
    const mkOsc = c.createOscillator.bind(c), mkSrc = c.createBufferSource.bind(c);
    c.createOscillator = () => track(mkOsc());
    c.createBufferSource = () => track(mkSrc());

    const stretch = (name, fn) => {
      const orig = s[name];
      if (typeof orig !== 'function') return;
      s[name] = function (...args) { return orig.apply(this, W.rate < 1 ? fn(W.rate, ...args) : args); };
    };
    const opts = (o, defs) => {
      return (r) => {
        const out = Object.assign({}, o);
        for (const [k, d] of Object.entries(defs)) {
          const v = o[k] !== undefined ? o[k] : d;
          if (v !== null) out[k] = k === 'f0' || k === 'f1' ? v * r : v / r;
        }
        return out;
      };
    };
    stretch('_tone', (r, bus, o = {}) => [bus, opts(o, { dur: 0.2, delay: 0 })(r)]);
    // the noise's own pitch drops with its detune; its filter sweep follows
    stretch('_noise', (r, bus, o = {}) => [bus, opts(o, { dur: 0.35, delay: 0, attack: 0.004, f0: 1400, f1: 150 })(r)]);
    stretch('_fmMetal', (r, bus, o = {}) => [bus, opts(o, { dur: 0.3, delay: 0 })(r)]);
    stretch('_playSample', (r, key, o = {}) => [key, opts(o, { delay: 0, dur: null })(r)]);
    stretch('_subDrop', (r, bus, f0 = 95, f1 = 24, dur = 0.6, gain = 0.65, delay = 0) => [bus, f0, f1, dur / r, gain, delay / r]);
    stretch('_duck', (r, dur = 0.1, delay = 0) => [dur / r, delay]);

    try {
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 20000;
      lp.Q.value = 0.7;
      // sfx.js's own bus compressor, rebuilt behind the filter
      const comp = c.createDynamicsCompressor();
      comp.threshold.value = -10; comp.knee.value = 16; comp.ratio.value = 6;
      comp.attack.value = 0.003; comp.release.value = 0.22;
      s.master.disconnect();
      s.master.connect(lp);
      lp.connect(comp);
      comp.connect(c.destination);
      this._slowLP = lp;
    } catch (e) { this._slowLP = null; }
  },

  /**
   * timeScale: the game's (kill cam < 1); replay: an instant replay is
   * playing. Same curves as Audio3D's rate and the main mix's low-pass.
   */
  _setSlowMo(timeScale, replay) {
    const c = this.sfx && this.sfx.ctx;
    if (!c) return;
    const slow = replay ? 0.5 : (timeScale || 1);
    const rate = replay ? 0.62 : Utils.clamp(Math.sqrt(slow), 0.4, 1);
    if (Math.abs(rate - this.rate) > 1e-3) {
      this.rate = rate;
      const cents = this._cents(), t = c.currentTime;
      for (const n of this._live) n.detune.setTargetAtTime(cents, t, 0.06);
    }
    if (this._slowLP) this._slowLP.frequency.setTargetAtTime(slow < 0.95 ? 700 + slow * 2400 : 20000, c.currentTime, 0.08);
  },

  keyFor(def) {
    if (!def) return null;
    const id = typeof def === 'string' ? def : def.id;
    return this.KEYS[id] || null;
  },

  _P(x, y, z) { const k = this.K; return { x: x * k, y: y * k, z: z * k }; },
  quiet: false,           // a round being skipped: say nothing
  _ready() { return this.available && this.unlocked && !this.quiet && this.sfx && this.sfx.ctx; },

  /* ---- one-shots (Replay3D records these) ---- */

  /** The gun firing. Returns true when sfx.js handled it. */
  launch(def, x, y, z) {
    const key = this.keyFor(def);
    if (!key || !this.available) return false;
    if (this._ready()) this.sfx.play(key, 'launch', { pos: this._P(x, y, z) });
    return true;
  },

  /** A weapon-specific moment: bounce / hop number, MIRV split, homing lock, strike called in, vortex opening. */
  special(def, x, y, z, meta = 1) {
    const key = this.keyFor(def);
    if (!key || !this.available) return false;
    if (this._ready()) this.sfx.play(key, 'special', { pos: this._P(x, y, z), meta });
    return true;
  },

  /** Detonation. size ≈ blast radius / 110 (drives the ambience duck in Audio3D). */
  impact(def, x, y, z, size = 0.5) {
    const key = this.keyFor(def);
    if (!key || !this.available) return false;
    if (this._ready()) {
      // the siren cuts out right before the blast (and stays off while that shell is cleared away)
      const id = typeof def === 'string' ? def : def.id;
      const tier = this.SIRENS[id];
      if (tier) {
        const h = this._sirens.get(tier);
        if (h) { h.stop(); this._sirens.delete(tier); }
        this._sirenHeld.add(tier);
      }
      this.sfx.play(key, 'impact', { pos: this._P(x, y, z) });
    }
    if (typeof Audio3D !== 'undefined') Audio3D.impactFeel(x, y, z, size);
    return true;
  },

  /**
   * A nuke's launch countdown: start its siren now, before there's a shell,
   * and keep it going until the shell takes over (armSiren(null) at launch).
   */
  armSiren(def) {
    const tier = def ? this.SIRENS[typeof def === 'string' ? def : def.id] || null : null;
    this._armed = tier;
    if (!tier || !this._ready() || this.sfx.muted) return;
    this._sirenHeld.delete(tier);
    if (!this._sirens.has(tier)) this._sirens.set(tier, this.sfx.startNukeSiren(tier));
  },

  /* ---- per frame: listener + flight loops ---- */

  /**
   * shells: the live projectiles (or the replay's proxies). Each ballistic
   * shell whistles, rolling ones rumble, and a nuclear tier in flight sounds
   * its siren; anything that disappeared since last frame is stopped.
   */
  update(shells, camera, timeScale = 1, replay = false) {
    if (!this._ready()) return;
    const s = this.sfx, k = this.K;
    this._setSlowMo(timeScale, replay);
    if (camera) {
      const p = this._camProxy || (this._camProxy = {
        position: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, _cam: null,
        getWorldDirection(v) { return this._cam.getWorldDirection(v); },
      });
      p._cam = camera;
      p.position.x = camera.position.x * k; p.position.y = camera.position.y * k; p.position.z = camera.position.z * k;
      p.up = camera.up;
      s.updateListener(p);
    }
    if (s.muted) return;
    const seenW = new Set(), seenR = new Set(), tiers = new Set();
    if (this._armed && !replay) tiers.add(this._armed);
    for (const p of shells || []) {
      if (p.dead || !p.def) continue;
      const id = p.def.id, sp = p.def.special;
      if (this.SIRENS[id]) tiers.add(this.SIRENS[id]);
      if (p.rolling) {
        let h = this._rollers.get(p);
        if (!h) { h = s.startRollerLoop(); this._rollers.set(p, h); }
        const vx = p.rvx !== undefined ? p.rvx : p.vx, vz = p.rvz !== undefined ? p.rvz : p.vz;
        h.setSpeed(Math.hypot(vx, vz) * k);
        seenR.add(p);
        continue;
      }
      if (sp === 'railgun') continue;            // too fast to whistle
      let w = this._whistles.get(p);
      if (!w) { w = s.createWhistle(); this._whistles.set(p, w); }
      w.update((p.vy || 0) * k);
      seenW.add(p);
    }
    for (const [p, h] of this._whistles) if (!seenW.has(p)) { h.stop(); this._whistles.delete(p); }
    for (const [p, h] of this._rollers) if (!seenR.has(p)) { h.stop(); this._rollers.delete(p); }
    for (const tier of this._sirenHeld) if (!tiers.has(tier)) this._sirenHeld.delete(tier);
    for (const tier of tiers) {
      if (this._sirens.has(tier) || this._sirenHeld.has(tier)) continue;
      this._sirens.set(tier, s.startNukeSiren(tier));
    }
    for (const [tier, h] of this._sirens) if (!tiers.has(tier)) { h.stop(); this._sirens.delete(tier); }
  },

  /** A shell is gone (detonated, lost, out of the map): stop its loops now. */
  release(p) {
    const w = this._whistles.get(p);
    if (w) { w.stop(); this._whistles.delete(p); }
    const r = this._rollers.get(p);
    if (r) { r.stop(); this._rollers.delete(p); }
  },

  _forgetLoops() {
    this._whistles.clear();
    this._rollers.clear();
    this._sirens.clear();
  },

  /** Round end, new match, back to menu, replay start / stop. */
  stopAll() {
    if (this.sfx && this.sfx.ctx) this.sfx.stopAllLoops();
    this._forgetLoops();
    this._sirenHeld.clear();
    this._armed = null;
  },
};

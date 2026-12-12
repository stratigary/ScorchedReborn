'use strict';
/* ===== Weapon sounds: bridge to the hybrid sample + procedural engine (sfx.js) =====
 * sfx.js (HybridTankSFX) voices every weapon: launch, the special moments
 * (bounces, hops, MIRV split, homing lock, orbital strikes, vortex) and the
 * impact, plus flight loops (whistle, nuclear siren, roller rumble). It loads
 * optional .mp3 samples from audio/ and synthesizes whatever is missing.
 *
 * This bridge
 *   - maps the catalog's 18 weapon ids to HybridTankSFX keys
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

const WeaponSFX3D = {
  K: 0.2,                 // game units -> sfx.js units
  sfx: null,
  unlocked: false,
  dir: 'audio/',

  KEYS: {
    missile: 'basicMissile', dirt: 'dirtBomb', bouncer: 'bouncer', babynuke: 'babyNuke',
    roller: 'roller', megadirt: 'megaDirtBomb', napalm: 'napalm', tacnuke: 'tacticalNuke',
    leapfrog: 'leapFrog', fissure: 'fissureCharge', mirv: 'mirv', laser: 'orbitalMaser',
    homing: 'homingMissile', railgun: 'railgun', kinetic: 'kineticRods', singularity: 'singularity',
    thermo: 'thermonuclear', neutron: 'neutronBomb',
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

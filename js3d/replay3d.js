'use strict';
/* ===== Shot recording & instant replay =====
 * Replay3D.begin() is called when a volley leaves the barrel. Every sim tick
 * until the battlefield settles we keep a light snapshot of shells, hazards
 * and tanks, plus every effect / sound the simulation asked for (wrapped
 * FX3D / AudioEngine calls). ReplayPlayer3D re-stages that volley later:
 * it swaps in the pre-shot terrain, drives proxy shells along the recorded
 * paths and re-fires the recorded effects, then puts everything back.
 * Nothing here touches the renderer, so the headless test can run it too.
 */

const Replay3D = {
  rec: null,          // recording in progress
  last: null,         // last complete recording
  recording: false,   // true only while Game3D.update is running
  _depth: 0,
  _installed: false,
  _nextHz: 1,

  FX_CALLS: ['spawn', 'ring', 'light', 'beam', 'explosion', 'mushroom', 'dirtBurst', 'sparkTrail',
    'smokePuff', 'splash', 'addBubble', 'addShake', 'flash', 'nukeDim', 'sceneryDebris', 'waterSplash'],
  AUDIO_CALLS: ['explosion', 'launch', 'bounce', 'laser', 'maserCharge', 'click', '_tone', '_noise', 'shieldOn'],
  WEAPON_CALLS: ['launch', 'special', 'impact'],
  SPATIAL_CALLS: ['explosion', 'launch', 'bounce', 'pop', 'laser', 'maser', 'vortex', 'dirt', 'splash', 'scenery', 'tankDeath', 'shieldUp', 'emp', 'zap'],

  /** Wrap the effect & sound entry points once so sim-side calls get logged. */
  install() {
    if (this._installed) return;
    this._installed = true;
    const wrap = (obj, src, name) => {
      const orig = obj[name];
      if (typeof orig !== 'function') return;
      const R = this;
      obj[name] = function (...args) {
        if (R.rec && R.recording && R._depth === 0) R.rec.calls.push([R.rec.tick, src, name, args.map(R._cloneArg)]);
        R._depth++;
        try { return orig.apply(this, args); } finally { R._depth--; }
      };
    };
    for (const n of this.FX_CALLS) wrap(FX3D, 0, n);
    if (typeof AudioEngine !== 'undefined') for (const n of this.AUDIO_CALLS) wrap(AudioEngine, 1, n);
    if (typeof Audio3D !== 'undefined') for (const n of this.SPATIAL_CALLS) wrap(Audio3D, 2, n);
    if (typeof WeaponSFX3D !== 'undefined') for (const n of this.WEAPON_CALLS) wrap(WeaponSFX3D, 3, n);
  },

  _cloneArg(a) {
    return (a && typeof a === 'object' && Object.getPrototypeOf(a) === Object.prototype) ? Object.assign({}, a) : a;
  },

  begin(game, shooter, def) {
    this.install();
    const ter = game.terrain;
    this.rec = {
      tick: 0,
      frames: [],
      calls: [],
      shooter,
      weapon: def ? def.name : '',
      terrain: ter,
      before: { h: Float32Array.from(ter.h), soot: Float32Array.from(ter.soot) },
      sceneryBefore: ter.scenery.map(o => [o.y, o.st, o.tx, o.tz]),
      firstBlast: -1,
      kills: [],
      tanks: game.tanks.slice(),
    };
  },

  noteBlast() { if (this.rec && this.rec.firstBlast < 0) this.rec.firstBlast = this.rec.tick; },
  noteKill(tank) { if (this.rec) this.rec.kills.push(tank); },

  /** Snapshot at the end of a sim tick. */
  frame(game) {
    const r = this.rec;
    if (!r) return;
    const shells = [];
    for (const p of game.projectiles) {
      if (p.dead) continue;
      shells.push([p.id, p.x, p.y, p.z, p.rolling ? p.rvx : p.vx, p.rolling ? 0 : p.vy, p.rolling ? p.rvz : p.vz, p.rolling ? 1 : 0, p.def, p.isSub ? 1 : 0]);
    }
    const hazards = [];
    for (const hz of game.hazards) {
      if (!hz._rid) hz._rid = this._nextHz++;
      const snap = {};
      for (const k in hz) {
        const v = hz[k];
        if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') snap[k] = v;
      }
      hazards.push(snap);
    }
    const tanks = r.tanks.map(t => [t.x, t.y, t.z, t.alive ? 1 : 0, t.health, t.heading, t.tilt.x, t.tilt.z,
      t.chuteActive ? 1 : 0, t.shield ? t.shield.hp : -1, t.shield ? t.shield.max : 0]);
    r.frames.push({ shells, hazards, tanks });
    r.tick++;
    // a pathological volley should never eat memory
    if (r.frames.length > 60 * 40) this.end(game);
  },

  end(game) {
    const r = this.rec;
    if (!r) return;
    this.rec = null;
    if (r.frames.length < 2 || r.terrain !== game.terrain) return;
    this.last = r;
  },

  /** Forget everything (new round / restored game). */
  clear() { this.rec = null; this.last = null; },

  canPlay(game) {
    return !!(this.last && this.last.terrain === game.terrain && game.phase === 'aim' &&
      !game.awaitingConfirm && !game.killcam);
  },
};

class ReplayPlayer3D {
  constructor(rec, game) {
    this.rec = rec;
    this.game = game;
    this.t = 0;                  // playback position in recorded ticks
    this.nextCall = 0;
    this.shellProxies = new Map();
    this.hazardProxies = new Map();
    this.shells = [];
    this.hazards = [];
    this.done = false;
    this.swapped = false;
    this.focus = null;           // proxy the camera should follow
    this.impact = null;          // first blast point for the camera
    this.kill = rec.kills.length > 0;
  }

  start() {
    const g = this.game, ter = g.terrain, r = this.rec;
    this._bubbles = FX3D.bubbles.slice();
    this._fxSaved = { shake: FX3D.shakeMag, flash: FX3D.flashAlpha, dim: FX3D.dimAlpha, tint: FX3D.tintAlpha };
    FX3D.reset();
    // stage the battlefield as it was before the shot
    this._after = { h: ter.h, soot: ter.soot };
    this._sceneryAfter = ter.scenery.map(o => [o.y, o.st, o.tx, o.tz, o.fire]);
    ter.h = Float32Array.from(r.before.h);
    ter.soot = Float32Array.from(r.before.soot);
    this._applyScenery(r.sceneryBefore);
    ter._markDirty(0, 0, GRID3D, GRID3D);
    ter._relaxRect = null;
    // tanks: remember the live state so it can be restored after each frame
    this._tankLive = r.tanks.map(t => this._tankState(t));
  }

  _tankState(t) {
    return { x: t.x, y: t.y, z: t.z, alive: t.alive, health: t.health, heading: t.heading,
      tx: t.tilt.x, tz: t.tilt.z, chute: t.chuteActive, shield: t.shield ? { hp: t.shield.hp, max: t.shield.max } : null };
  }

  _applyScenery(states) {
    const sc = this.game.terrain.scenery;
    for (let i = 0; i < sc.length && i < states.length; i++) {
      const s = states[i];
      sc[i].y = s[0]; sc[i].st = s[1]; sc[i].tx = s[2]; sc[i].tz = s[3];
      sc[i].fire = s[4] || 0;
    }
    this.game.terrain.sceneryVersion++;
  }

  /** Speed curve: ease into slow motion around the first impact. */
  _speed() {
    const fb = this.rec.firstBlast;
    if (fb < 0) return 0.7;
    const d = this.t - fb;
    if (d > -22 && d < 50) return 0.28;
    return 0.75;
  }

  update(dt) {
    if (this.done) return;
    const r = this.rec, g = this.game;
    const sp = this._speed();
    const prev = this.t;
    this.t += dt * 60 * sp;
    const tick = Math.floor(this.t);
    // re-fire recorded effects & sounds up to the current tick
    Replay3D.recording = false;
    while (this.nextCall < r.calls.length && r.calls[this.nextCall][0] <= tick) {
      const [, src, name, args] = r.calls[this.nextCall++];
      const target = src === 0 ? FX3D : src === 1 ? AudioEngine : src === 2 ? Audio3D : WeaponSFX3D;
      try { target[name].apply(target, args.map(a => Replay3D._cloneArg(a))); } catch (e) { /* audio may be locked */ }
    }
    if (!this.swapped && r.firstBlast >= 0 && tick >= r.firstBlast) this._swapToAfter();
    FX3D.update(dt * sp, g);

    const fi = Math.min(tick, r.frames.length - 1);
    const f = r.frames[fi];
    this._syncProxies(f);
    if (prev < r.frames.length + 90 && this.t >= r.frames.length + 90) this.done = true;
  }

  _swapToAfter() {
    const ter = this.game.terrain;
    this.swapped = true;
    ter.h = this._after.h;
    ter.soot = this._after.soot;
    ter._markDirty(0, 0, GRID3D, GRID3D);
    ter._relaxRect = null;
    this._applyScenery(this._sceneryAfter);
    const b = this.rec.calls.find(c => c[2] === 'explosion' && c[1] === 0 && c[0] >= this.rec.firstBlast);
    if (b) this.impact = { x: b[3][0], y: b[3][1], z: b[3][2], r: b[3][3] };
  }

  _syncProxies(f) {
    const seen = new Set();
    this.shells.length = 0;
    for (const s of f.shells) {
      const [id, x, y, z, vx, vy, vz, rolling, def, isSub] = s;
      let p = this.shellProxies.get(id);
      if (!p) {
        p = { id, def, trail: [], dead: false, isSub: !!isSub, rolling: false, rvx: 0, rvz: 0, owner: this.rec.shooter, replay: true };
        this.shellProxies.set(id, p);
      }
      p.x = x; p.y = y; p.z = z; p.vx = vx; p.vy = vy; p.vz = vz;
      p.rolling = !!rolling; p.rvx = vx; p.rvz = vz;
      const last = p.trail[p.trail.length - 1];
      if (!last || V3.dist(x, y, z, last.x, last.y, last.z) > 10) {
        p.trail.push({ x, y, z });
        if (p.trail.length > 40) p.trail.shift();
      }
      seen.add(id);
      this.shells.push(p);
    }
    for (const [id, p] of this.shellProxies) if (!seen.has(id)) { p.dead = true; this.shellProxies.delete(id); }
    if (!this.focus || this.focus.dead) this.focus = this.shells.find(p => !p.isSub) || this.shells[0] || null;

    const hseen = new Set();
    this.hazards.length = 0;
    for (const snap of f.hazards) {
      let p = this.hazardProxies.get(snap._rid);
      if (!p) { p = {}; this.hazardProxies.set(snap._rid, p); }
      Object.assign(p, snap);
      hseen.add(snap._rid);
      this.hazards.push(p);
    }
    for (const id of [...this.hazardProxies.keys()]) if (!hseen.has(id)) this.hazardProxies.delete(id);
    this._frame = f;
  }

  /** Pose the tanks as recorded (call before drawing, then restoreTanks). */
  applyTanks() {
    const f = this._frame;
    if (!f) return;
    this.rec.tanks.forEach((t, i) => {
      const s = f.tanks[i];
      if (!s) return;
      t.x = s[0]; t.y = s[1]; t.z = s[2]; t.alive = !!s[3]; t.health = s[4]; t.heading = s[5];
      t.tilt.x = s[6]; t.tilt.z = s[7]; t.chuteActive = !!s[8];
      t.shield = s[9] >= 0 ? { hp: s[9], max: s[10] } : null;
    });
  }

  restoreTanks() {
    this.rec.tanks.forEach((t, i) => {
      const s = this._tankLive[i];
      t.x = s.x; t.y = s.y; t.z = s.z; t.alive = s.alive; t.health = s.health; t.heading = s.heading;
      t.tilt.x = s.tx; t.tilt.z = s.tz; t.chuteActive = s.chute;
      t.shield = s.shield ? { hp: s.shield.hp, max: s.shield.max } : null;
    });
  }

  stop() {
    const ter = this.game.terrain;
    this.restoreTanks();
    if (!this.swapped) this._swapToAfter();
    else this._applyScenery(this._sceneryAfter);
    ter._markDirty(0, 0, GRID3D, GRID3D);
    ter._relaxRect = null;
    FX3D.reset();
    FX3D.bubbles.push(...this._bubbles);
    FX3D.dimAlpha = 0;
    this.shells.length = 0;
    this.hazards.length = 0;
    this.done = true;
  }
}

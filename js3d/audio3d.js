'use strict';
/* ===== Spatial audio for the 3D battlefield =====
 * Sits on top of the shared AudioEngine (same context, same volume sliders and
 * mute switch) and puts every battlefield sound somewhere in the world:
 *
 *   - the listener is the camera; sources go through HRTF panners (or plain
 *     stereo panning for speakers) with inverse distance roll-off
 *   - distance also delays sounds (light first, boom later), dulls their highs
 *     (air absorption) and leaves more of them in the reverb
 *   - every theme has its own synthesized impulse response: canyon walls throw
 *     slap-back echoes, the alpine valley rings for seconds, the grid is metallic
 *   - explosions are layered (crack, fireball, boom, sub thump, rolling thunder,
 *     falling debris); big ones nearby duck the mix, muffle it and leave a ring
 *   - continuous sources: whistling shells with Doppler, tank engines, tracks and
 *     turret servos, shield hum, burning wrecks and trees, napalm, the vortex,
 *     surf / lava / sludge on the nearest shore, wind and per-theme wildlife
 *
 * Sim code calls the one-shot methods with world positions; Replay3D records
 * those calls so instant replays sound the same. The renderer calls update()
 * once per frame for the continuous sounds. Without Web Audio (the headless
 * tests) every method is a no-op.
 */

const SOUND_SPEED3D = 1400;       // world units / s, for arrival delay and Doppler
const SOUND_MAX_DELAY3D = 0.85;   // cap so far-off blasts don't feel laggy

const REVERB3D = {
  //          tail length, decay rate, damping (darker tail), early echoes [time, gain], wet level
  hills:   { len: 2.2, decay: 2.7, damp: 0.62, echoes: [[0.42, 0.22], [0.95, 0.1]], wet: 0.7 },
  alpine:  { len: 4.4, decay: 1.5, damp: 0.38, echoes: [[0.62, 0.3], [1.25, 0.2], [2.05, 0.12]], wet: 1.0 },
  canyon:  { len: 3.4, decay: 2.1, damp: 0.45, echoes: [[0.27, 0.42], [0.55, 0.3], [0.88, 0.22], [1.36, 0.14]], wet: 1.0 },
  volcano: { len: 3.0, decay: 2.0, damp: 0.8, echoes: [[0.78, 0.2]], wet: 0.85 },
  matrix:  { len: 2.6, decay: 2.3, damp: 0.15, comb: 0.0113, echoes: [[0.33, 0.22], [0.66, 0.12]], wet: 0.9 },
  toxic:   { len: 2.4, decay: 2.8, damp: 0.72, echoes: [[0.5, 0.15]], wet: 0.75 },
};

const WEATHER_VOL_KEY3D = 'scorched_reborn_3d_weather_vol';

class SpatialAudio3D {
  /** auto: attach to AudioEngine's context on first use (the game's instance). */
  constructor(auto = false) {
    this.auto = auto;
    this.ctx = null;
    this.mode = 'hrtf';                 // 'hrtf' (headphones) | 'stereo' (speakers)
    this.L = { x: MAP3D / 2, y: 300, z: MAP3D / 2 };
    this.rate = 1;                      // < 1 in slow motion: everything plays lower and longer
    this.quiet = false;                 // a round being skipped: one-shots and battle loops stay silent
    this.weatherVol = 1;                // wind, sand, snow, rain...: their own volume slider (0..1)
    try {
      const v = parseFloat(localStorage.getItem(WEATHER_VOL_KEY3D));
      if (isFinite(v)) this.weatherVol = Utils.clamp(v, 0, 1);
    } catch (e) { /* no storage */ }
    this.loops = new Map();             // key -> continuous voice
    this._seen = new Set();
    this._tankState = new Map();
    this._themeId = null;
    this._revWet = 0.8;
    this._amb = null;
    this._shore = null;
    this._shoreT = 0;
    this._t = 0;
    this._ev = {};
    this._birdQuiet = 0;
    this._paused = false;
    this._lastReplay = null;
    this.stats = { oneShots: 0, loops: 0 };
  }

  /* ================= setup ================= */

  ensure() {
    if (!this.ctx && this.auto && typeof AudioEngine !== 'undefined' && AudioEngine.ctx) {
      this.attach(AudioEngine.ctx, AudioEngine.sfxGain, AudioEngine.musicGain, AudioEngine.master);
    }
    return !!this.ctx;
  }

  /**
   * Build the bus: voices -> compressor -> shell-shock filter -> makeup -> dest.
   * Reverb, ambience and loops feed the compressor too; the tinnitus ring skips
   * the shell-shock filter. If a music node is given it is re-routed through a
   * ducking gain so big blasts push the music down.
   */
  attach(ctx, dest, music = null, musicDest = null) {
    if (this.ctx || !ctx) return;
    this.ctx = ctx;
    const c = ctx;
    this.out = c.createGain();
    this.out.gain.value = 1.4;
    this.out.connect(dest);
    this.shock = c.createBiquadFilter();
    this.shock.type = 'lowpass';
    this.shock.frequency.value = 20000;
    this.shock.Q.value = 0.5;
    this.shock.connect(this.out);
    this.comp = c.createDynamicsCompressor();
    this.comp.threshold.value = -18;
    this.comp.knee.value = 12;
    this.comp.ratio.value = 5;
    this.comp.attack.value = 0.004;
    this.comp.release.value = 0.3;
    this.comp.connect(this.shock);
    this.in = c.createGain();
    this.in.connect(this.comp);
    this.conv = c.createConvolver();
    this.revOut = c.createGain();
    this.revOut.gain.value = 0.9;
    this.conv.connect(this.revOut);
    this.revOut.connect(this.comp);
    this.revSend = c.createGain();
    this.revSend.connect(this.conv);
    this.duck = c.createGain();
    this.duck.connect(this.comp);
    this.amb = c.createGain();
    this.amb.gain.value = 0.7;
    this.amb.connect(this.duck);
    this.loopBus = c.createGain();
    this.loopBus.connect(this.in);
    this.ring = c.createGain();
    this.ring.connect(this.out);
    this.musicDuck = c.createGain();
    if (music && musicDest) {
      try {
        music.disconnect();
        music.connect(this.musicDuck);
        this.musicDuck.connect(musicDest);
      } catch (e) { /* leave music alone */ }
    }
    this._makeBuffers();
    this._setReverb('hills');
    if (this.auto && typeof SoundBank3D !== 'undefined') SoundBank3D.decode(ctx);
  }

  _live() {
    if (!this.ctx && !this.ensure()) return false;
    if (typeof AudioEngine !== 'undefined' && this.auto && !AudioEngine.enabled) return false;
    return this.ctx.state !== 'closed';
  }

  setMode(mode) {
    this.mode = mode === 'stereo' ? 'stereo' : 'hrtf';
    const m = this.mode === 'hrtf' ? 'HRTF' : 'equalpower';
    for (const lv of this.loops.values()) lv.pan.panningModel = m;
  }

  setPaused(on) {
    this._paused = on;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.loopBus.gain.setTargetAtTime(on ? 0 : 1, t, 0.08);
    this.amb.gain.setTargetAtTime(on ? 0.2 : 0.7, t, 0.15);
  }

  /** Silence every continuous sound (back to menu, new match). */
  reset() {
    for (const lv of [...this.loops.values()]) this._kill(lv);
    this._tankState.clear();
  }

  _makeBuffers() {
    const c = this.ctx, sr = c.sampleRate, n = sr * 2;
    const white = c.createBuffer(1, n, sr), brown = c.createBuffer(1, n, sr), crackle = c.createBuffer(1, sr * 3, sr);
    const w = white.getChannelData(0), b = brown.getChannelData(0), k = crackle.getChannelData(0);
    let last = 0, peak = 0;
    for (let i = 0; i < n; i++) {
      w[i] = Math.random() * 2 - 1;
      last = (last + 0.02 * w[i]) / 1.02;
      b[i] = last;
      peak = Math.max(peak, Math.abs(last));
    }
    for (let i = 0; i < n; i++) b[i] *= 0.9 / peak;
    // fire crackle: sparse snapping pops over a faint hiss
    for (let i = 0; i < k.length; i++) k[i] = (Math.random() * 2 - 1) * 0.02;
    for (let p = 0; p < 300; p++) {
      const s = Math.floor(Math.random() * (k.length - 600));
      const amp = 0.15 + Math.pow(Math.random(), 3) * 0.85;
      const len = 15 + Math.floor(Math.random() * 380);
      for (let j = 0; j < len; j++) k[s + j] += (Math.random() * 2 - 1) * amp * Math.exp(-j / (len * 0.22));
    }
    this.buf = { white, brown, crackle };
  }

  _setReverb(id) {
    const P = REVERB3D[id] || REVERB3D.hills;
    const c = this.ctx, sr = c.sampleRate, n = Math.floor(P.len * sr);
    const ir = c.createBuffer(2, n, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        const a = Math.min(0.97, P.damp * (0.25 + t / P.len));
        lp = lp * a + (Math.random() * 2 - 1) * (1 - a);
        d[i] = lp * Math.exp(-t * P.decay) * Math.min(1, t / 0.015);
      }
      // discrete reflections off the landscape, slightly different per ear
      for (const [et, eg] of P.echoes) {
        const s = Math.floor((et + (ch ? 0.011 : 0) + Math.random() * 0.004) * sr);
        const len = Math.floor(0.035 * sr);
        let e = 0;
        for (let j = 0; j < len && s + j < n; j++) {
          e = e * 0.6 + (Math.random() * 2 - 1) * 0.4;
          d[s + j] += e * eg * 3 * Math.exp(-j / (len * 0.3));
        }
      }
      if (P.comb) {   // short regular reflections ring like a metal hall
        const step = Math.floor(P.comb * sr);
        for (let i = step; i < n; i += step) d[i] += (ch ? -1 : 1) * 0.5 * Math.exp(-(i / sr) * P.decay * 1.4);
      }
    }
    this.conv.buffer = ir;
    this._revWet = P.wet;
  }

  /* ================= positioning ================= */

  /** Follow the camera: position plus forward / up axes from its world matrix. */
  setListener(cam) {
    if (!this.ctx || !cam) return;
    const e = cam.matrixWorld.elements;
    const x = e[12], y = e[13], z = e[14];
    const fx = -e[8], fy = -e[9], fz = -e[10], ux = e[4], uy = e[5], uz = e[6];
    this.L.x = x; this.L.y = y; this.L.z = z;
    const l = this.ctx.listener, t = this.ctx.currentTime;
    if (l.positionX) {
      l.positionX.setTargetAtTime(x, t, 0.015); l.positionY.setTargetAtTime(y, t, 0.015); l.positionZ.setTargetAtTime(z, t, 0.015);
      l.forwardX.setTargetAtTime(fx, t, 0.015); l.forwardY.setTargetAtTime(fy, t, 0.015); l.forwardZ.setTargetAtTime(fz, t, 0.015);
      l.upX.setTargetAtTime(ux, t, 0.015); l.upY.setTargetAtTime(uy, t, 0.015); l.upZ.setTargetAtTime(uz, t, 0.015);
    } else {
      l.setPosition(x, y, z);
      l.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  /** Point the listener directly (tests). */
  setListenerPose(x, y, z, fx = 0, fy = 0, fz = -1) {
    this.L.x = x; this.L.y = y; this.L.z = z;
    const l = this.ctx.listener;
    if (l.positionX) {
      l.positionX.value = x; l.positionY.value = y; l.positionZ.value = z;
      l.forwardX.value = fx; l.forwardY.value = fy; l.forwardZ.value = fz;
      l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
    } else {
      l.setPosition(x, y, z);
      l.setOrientation(fx, fy, fz, 0, 1, 0);
    }
  }

  _dist(x, y, z) { return Math.hypot(x - this.L.x, y - this.L.y, z - this.L.z); }
  /** Air absorption: highs fade first with distance. */
  _air(d) { return Utils.clamp(20000 * Math.exp(-d / 1100), 280, 20000); }
  /** Reverb send: stays roughly constant while the direct sound falls off. */
  _wet(d, ref) { return this._revWet * 0.32 * Utils.clamp((ref * 4) / (d + ref), 0.08, 1); }

  _panner(x, y, z, ref, rolloff = 1) {
    const p = this.ctx.createPanner();
    p.panningModel = this.mode === 'hrtf' ? 'HRTF' : 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = ref;
    p.maxDistance = 40000;
    p.rolloffFactor = rolloff;
    this._pos(p, x, y, z, true);
    return p;
  }

  _pos(p, x, y, z, now) {
    if (p.positionX) {
      if (now) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; }
      else {
        const t = this.ctx.currentTime;
        p.positionX.setTargetAtTime(x, t, 0.02); p.positionY.setTargetAtTime(y, t, 0.02); p.positionZ.setTargetAtTime(z, t, 0.02);
      }
    } else p.setPosition(x, y, z);
  }

  /* ================= one-shot voices ================= */

  /** A positioned voice: layers connect to v.input; it starts after the sound's travel time. */
  _voice(x, y, z, { ref = 120, life = 2, delay = true, wet = 1, rolloff = 1 } = {}) {
    if (!this._live() || this.quiet) return null;
    const c = this.ctx, d = this._dist(x, y, z);
    if (d > 18000) return null;
    const r = this.rate;
    const dl = delay ? Math.min(SOUND_MAX_DELAY3D, d / SOUND_SPEED3D) : 0;
    const input = c.createGain();
    const air = c.createBiquadFilter();
    air.type = 'lowpass';
    air.frequency.value = this._air(d);
    air.Q.value = 0.4;
    const pan = this._panner(x, y, z, ref, rolloff);
    const send = c.createGain();
    send.gain.value = this._wet(d, ref) * wet;
    input.connect(air);
    air.connect(pan);
    pan.connect(this.in);
    air.connect(send);
    send.connect(this.revSend);
    this.stats.oneShots++;
    const ttl = (life / r + dl + 0.6) * 1000;
    setTimeout(() => { for (const nd of [input, air, pan, send]) { try { nd.disconnect(); } catch (e) { /* gone */ } } }, ttl);
    return { input, d, r, ref, t0: c.currentTime + 0.01 + dl, near: Utils.clamp(1 - d / 1000, 0, 1) };
  }

  _env(g, t, peak, attack, dur) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + dur);
  }

  /** Filtered noise burst. */
  _nz(v, { buf = 'white', dur = 0.3, type = 'lowpass', f0 = 1000, f1 = null, q = 0.7, g = 0.5, at = 0, attack = 0.004 }) {
    const c = this.ctx, r = v.r, t = v.t0 + at / r, D = dur / r, A = attack / r;
    const s = c.createBufferSource();
    s.buffer = this.buf[buf];
    s.loop = true;
    s.playbackRate.value = r;
    const f = c.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(Math.min(20000, f0 * r), t);
    if (f1 !== null) f.frequency.exponentialRampToValueAtTime(Math.max(20, f1 * r), t + A + D);
    const gn = c.createGain();
    this._env(gn, t, g, A, D);
    s.connect(f);
    f.connect(gn);
    gn.connect(v.input);
    s.start(t, Math.random() * 1.5);
    s.stop(t + A + D + 0.05);
  }

  /** Oscillator sweep, optionally through a filter. */
  _osc(v, { type = 'sine', f0 = 100, f1 = null, dur = 0.3, g = 0.3, at = 0, attack = 0.004, filter = null }) {
    const c = this.ctx, r = v.r, t = v.t0 + at / r, D = dur / r, A = attack / r;
    const nyq = c.sampleRate / 2 - 200;
    if (f0 * r > nyq) return;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0 * r, t);
    if (f1 !== null) o.frequency.exponentialRampToValueAtTime(Utils.clamp(f1 * r, 10, nyq), t + A + D);
    const gn = c.createGain();
    this._env(gn, t, g, A, D);
    if (filter) {
      const f = c.createBiquadFilter();
      f.type = filter.type || 'bandpass';
      f.frequency.value = filter.f * r;
      f.Q.value = filter.q || 1;
      o.connect(f);
      f.connect(gn);
    } else o.connect(gn);
    gn.connect(v.input);
    o.start(t);
    o.stop(t + A + D + 0.05);
  }

  /** Struck metal: inharmonic partials ringing down. */
  _metal(v, { at = 0, g = 0.2, f = 600, dur = 0.5 } = {}) {
    const parts = [[1, 1], [2.76, 0.6], [5.4, 0.35], [8.93, 0.2]];
    for (const [m, a] of parts) this._osc(v, { f0: f * m, dur: dur / Math.sqrt(m), g: g * a, at, attack: 0.001 });
  }

  /* ================= battlefield one-shots ================= */

  /**
   * An explosion of relative size 0..1.3 (≈ radius / 110).
   * opt.kind: 'he' (default), 'nuke', 'neutron', 'napalm', 'quake', 'energy'.
   */
  explosion(x, y, z, size = 0.5, opt = {}) {
    const kind = opt.kind || (opt.nuclear ? 'nuke' : 'he');
    size = Utils.clamp(size, 0.05, 1.3);
    const smp = this._sampleFor(kind, size);
    const v = this._voice(x, y, z, { ref: 70 + size * 260, life: Math.max(2 + size * 5, smp ? smp.buf.duration / smp.rate + 0.3 : 0) });
    if (!v) return;
    const n = v.near, far = 1 - n;
    // sub thump: low frequencies carry, so it loses less with distance
    const sub = { f0: 62 + (1 - Math.min(1, size)) * 50, f1: 22, dur: 0.35 + size * 1.2, g: (0.55 + size * 0.6) * (1 + far * 1.6), attack: 0.004 };
    if (smp) {
      // a recorded blast from sounds/, with a touch of synthesized sub under it
      this._playSample(v, smp, 0.8 + size * 0.45);
      sub.g *= 0.4;
      this._osc(v, sub);
    } else {
      // supersonic crack: mostly an up-close thing
      this._nz(v, { dur: 0.05 + size * 0.06, type: 'highpass', f0: 1800, g: (0.35 + size * 0.5) * (0.25 + n * 0.75), attack: 0.001 });
      // fireball body sweeping down
      this._nz(v, { dur: 0.45 + size * 1.2, type: 'bandpass', f0: 1400 - size * 700, f1: 90, q: 0.55, g: 0.8 + size * 0.6, attack: 0.003 });
      // low boom
      this._nz(v, { buf: 'brown', dur: 0.7 + size * 2.2, type: 'lowpass', f0: 500, f1: 45, q: 0.8, g: 1.0 + size * 0.9, attack: 0.006 });
      this._osc(v, sub);
    }
    if (size > 0.35 && !smp) {
      // rolling thunder echoing back off the landscape
      const k = 2 + Math.round(size * 4);
      for (let i = 0; i < k; i++) {
        this._nz(v, {
          buf: 'brown', at: 0.25 + i * (0.22 + Math.random() * 0.35), dur: 0.6 + Math.random() * 0.9 + size,
          type: 'lowpass', f0: 260, f1: 50, g: (0.35 + size * 0.3) * (1 - i / (k + 1)) * (0.5 + far * 0.6), attack: 0.08,
        });
      }
    }
    if (n > 0.2 && kind !== 'energy') {
      // dirt and stones pattering back down
      const m = Math.round(6 + size * 22);
      for (let i = 0; i < m; i++) {
        this._nz(v, {
          at: 0.35 + Math.random() * (0.6 + size * 1.4), dur: 0.02 + Math.random() * 0.05, type: 'bandpass',
          f0: 1500 + Math.random() * 3500, q: 2, g: (0.06 + Math.random() * 0.12) * n, attack: 0.001,
        });
      }
    }
    if ((kind === 'nuke' || kind === 'neutron') && !(smp && smp.slot === 'nuke')) {
      this._nz(v, { buf: 'brown', dur: 5 + size * 2, type: 'lowpass', f0: 320, f1: 30, g: 1.3, attack: 0.35 });
      this._nz(v, { dur: 4, type: 'bandpass', f0: 650, f1: 110, q: 0.4, g: 0.55, attack: 0.5 });
    }
    if (kind === 'neutron') {
      this._osc(v, { f0: 70, f1: 20, dur: 3.6, g: 0.6 });
      this._nz(v, { dur: 3.4, type: 'bandpass', f0: 2600, f1: 700, q: 3, g: 0.3 });
    }
    if (kind === 'napalm' && !smp) this._nz(v, { dur: 1.6, type: 'bandpass', f0: 280, f1: 1800, q: 0.8, g: 0.7, attack: 0.22 });
    if (kind === 'quake') {
      this._nz(v, { buf: 'brown', dur: 2.6, type: 'lowpass', f0: 160, f1: 60, g: 1.3, attack: 0.15 });
      for (let i = 0; i < 10; i++) this._nz(v, { at: Math.random() * 1.6, dur: 0.05, type: 'bandpass', f0: 700 + Math.random() * 900, q: 3, g: 0.25 });
    }
    this._impactFeel(v, size);
  }

  /** A recorded explosion from sounds/ for this blast, pitched to fit its size. */
  _sampleFor(kind, size) {
    if (typeof SoundBank3D === 'undefined' || SoundBank3D.status !== 'ready' || kind === 'quake') return null;
    let order;
    if (kind === 'nuke' || kind === 'neutron') order = ['nuke', 'explosion-large', 'explosion'];
    else if (size < 0.3) order = ['explosion-small', 'explosion', 'explosion-medium', 'explosion-large'];
    else if (size < 0.75) order = ['explosion-medium', 'explosion', 'explosion-large', 'explosion-small'];
    else order = ['explosion-large', 'explosion', 'explosion-medium'];
    const s = SoundBank3D.find(order);
    if (!s) return null;
    // a file from a neighbouring slot (or the any-size one) plays higher or lower to fit
    const made = { 'explosion-small': 0.2, 'explosion-medium': 0.5, 'explosion-large': 0.9, nuke: 1.2 }[s.slot];
    s.rate = Utils.clamp(1 + ((made === undefined ? 0.55 : made) - size) * 0.35, 0.75, 1.3) * (0.95 + Math.random() * 0.1);
    return s;
  }

  _playSample(v, s, g) {
    const c = this.ctx, src = c.createBufferSource();
    src.buffer = s.buf;
    src.playbackRate.value = (s.rate || 1) * v.r;
    const gn = c.createGain();
    gn.gain.value = s.gain * g;
    src.connect(gn);
    gn.connect(v.input);
    src.start(v.t0);
  }

  _sample(slots) {
    if (typeof SoundBank3D === 'undefined' || SoundBank3D.status !== 'ready') return null;
    const s = SoundBank3D.find(slots);
    if (s) s.rate = 0.95 + Math.random() * 0.1;
    return s;
  }

  /**
   * A weapon blast voiced elsewhere (sfx.js): no sound of its own, just what
   * a blast does to the rest of the mix: ambience and music duck, birds go
   * quiet, ears ring when it's close. Timed with sfx.js's speed of sound.
   */
  impactFeel(x, y, z, size = 0.5) {
    if (!this._live() || this.quiet) return;
    const d = this._dist(x, y, z);
    const dl = Math.min(0.35, d / (MAP3D * 2.5));
    this._impactFeel({ d, ref: 70 + size * 260, t0: this.ctx.currentTime + 0.01 + dl }, size);
  }

  /** Something terrible is coming (a nuke's countdown): the mix holds its breath, the birds fall silent. */
  brace(hold = 2.5) {
    if (!this._live()) return;
    this._duck(0.55, this.ctx.currentTime + 0.05, hold);
    this._birdQuiet = Math.max(this._birdQuiet, hold + 8);
  }

  /** Big blasts close by duck the mix, quieten the birds and can stun the ears. */
  _impactFeel(v, size) {
    const loud = size * Math.min(1, v.ref / Math.max(1, v.d));
    this._birdQuiet = Math.max(this._birdQuiet, 6 + size * 18);
    if (loud > 0.16) this._duck(Math.min(0.7, loud * 0.9), v.t0, 0.3 + size * 1.2);
    if (size >= 0.35 && v.d < 60 + size * 200) this._shellShock(size, v.t0);
  }

  _duck(amt, t, hold) {
    for (const p of [this.duck.gain, this.musicDuck.gain]) {
      p.cancelScheduledValues(t);
      p.setTargetAtTime(1 - amt, t, 0.02);
      p.setTargetAtTime(1, t + hold, 0.8);
    }
  }

  _shellShock(size, t) {
    const f = this.shock.frequency;
    f.cancelScheduledValues(t);
    f.setTargetAtTime(500 + (1 - Math.min(1, size)) * 900, t, 0.02);
    f.setTargetAtTime(20000, t + 0.5 + size, 0.9);
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.frequency.value = 3500 + Math.random() * 800;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.03 * Math.min(1, size), t + 0.25);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.6);
    o.connect(g);
    g.connect(this.ring);
    o.start(t);
    o.stop(t + 3.7);
  }

  /** Cannon report at the muzzle. kind: 'cannon' | 'rail' | 'rod' (sonic crack from orbit). */
  launch(x, y, z, size = 0.5, kind = 'cannon') {
    const smp = kind === 'rod' ? null : this._sample(['cannon']);
    const v = this._voice(x, y, z, { ref: 60 + size * 140, life: Math.max(2.4, smp ? smp.buf.duration / smp.rate + 0.3 : 0) });
    if (!v) return;
    v.input.gain.value = 1.6;
    if (kind === 'rod') {
      this._nz(v, { dur: 0.08, type: 'highpass', f0: 2500, g: 0.8, attack: 0.001 });
      this._osc(v, { f0: 3200, f1: 500, dur: 0.9, g: 0.12 });
      this._nz(v, { dur: 0.9, type: 'bandpass', f0: 4000, f1: 600, q: 1.5, g: 0.3 });
      return;
    }
    if (smp) this._playSample(v, smp, 0.42 + size * 0.25);
    else {
      this._nz(v, { dur: 0.06, type: 'highpass', f0: 2200, g: 0.55 + size * 0.3, attack: 0.001 });
      this._nz(v, { dur: 0.32 + size * 0.2, type: 'bandpass', f0: 950, f1: 150, q: 0.7, g: 0.75 });
      this._nz(v, { buf: 'brown', dur: 0.55 + size * 0.5, type: 'lowpass', f0: 320, f1: 50, g: 0.9 + size * 0.4 });
      this._osc(v, { f0: 95, f1: 34, dur: 0.3 + size * 0.2, g: 0.55 + size * 0.3 });
    }
    if (kind === 'rail') {
      this._osc(v, { type: 'sawtooth', f0: 2400, f1: 300, dur: 0.5, g: 0.12, filter: { type: 'bandpass', f: 1800, q: 2 } });
      this._nz(v, { dur: 0.5, type: 'bandpass', f0: 6000, f1: 1500, q: 2, g: 0.2 });
    }
    if (v.near > 0.3) {
      // breech clank and the spent case ringing on the deck
      this._metal(v, { at: 0.3, g: 0.22 * v.near, f: 430, dur: 0.35 });
      this._metal(v, { at: 0.55, g: 0.08 * v.near, f: 2300, dur: 0.25 });
      this._metal(v, { at: 0.68, g: 0.05 * v.near, f: 2500, dur: 0.2 });
    }
    this._birdQuiet = Math.max(this._birdQuiet, 8);
  }

  bounce(x, y, z) {
    const v = this._voice(x, y, z, { ref: 60, life: 1 });
    if (!v) return;
    this._nz(v, { buf: 'brown', dur: 0.16, type: 'lowpass', f0: 300, f1: 80, g: 0.9 });
    this._nz(v, { dur: 0.05, type: 'bandpass', f0: 1800, q: 1.5, g: 0.25 });
    this._metal(v, { g: 0.06, f: 900, dur: 0.2 });
  }

  /** Small mechanical pop: MIRV bus splitting, MASER beacon landing. */
  pop(x, y, z) {
    const v = this._voice(x, y, z, { ref: 70, life: 1 });
    if (!v) return;
    this._nz(v, { dur: 0.06, type: 'bandpass', f0: 2200, q: 1.2, g: 0.5, attack: 0.001 });
    this._metal(v, { g: 0.1, f: 1300, dur: 0.18 });
  }

  laser(x, y, z) {
    const v = this._voice(x, y, z, { ref: 160, life: 1.5, delay: false });
    if (!v) return;
    this._osc(v, { type: 'square', f0: 1900, f1: 240, dur: 0.32, g: 0.18 });
    this._osc(v, { f0: 2800, f1: 700, dur: 0.28, g: 0.14 });
    this._nz(v, { dur: 0.5, type: 'highpass', f0: 3000, g: 0.2 });
  }

  /** EMP burst: a capacitor-dump crack, a falling zap and a field of crackle, no boom. */
  emp(x, y, z) {
    const v = this._voice(x, y, z, { ref: 180, life: 2.2 });
    if (!v) return;
    this._osc(v, { type: 'square', f0: 2600, f1: 70, dur: 0.55, g: 0.12, filter: { type: 'lowpass', f: 5000 } });
    this._osc(v, { type: 'sawtooth', f0: 900, f1: 40, dur: 0.7, g: 0.08 });
    this._osc(v, { f0: 62, f1: 38, dur: 0.6, g: 0.45, attack: 0.01 });
    this._nz(v, { dur: 0.08, type: 'highpass', f0: 2500, g: 0.6, attack: 0.001 });
    this._nz(v, { buf: 'crackle', dur: 1.4, type: 'bandpass', f0: 3200, f1: 1400, q: 0.9, g: 1.1, attack: 0.02 });
    this._osc(v, { f0: 7200, f1: 12500, dur: 0.35, g: 0.025, at: 0.05 });
    this._birdQuiet = Math.max(this._birdQuiet, 8);
  }

  /** One tank's electronics frying (and its shield popping, if it had one). */
  zap(x, y, z, shield = false) {
    const v = this._voice(x, y, z, { ref: 90, life: 1.2 });
    if (!v) return;
    this._nz(v, { buf: 'crackle', dur: 0.7, type: 'bandpass', f0: 4200, f1: 2000, q: 1.2, g: 0.9, at: 0.04 });
    this._osc(v, { type: 'square', f0: 1400, f1: 220, dur: 0.18, g: 0.06, at: 0.04 });
    if (shield) {
      this._osc(v, { f0: 880, f1: 120, dur: 0.45, g: 0.18, at: 0.02 });
      this._nz(v, { dur: 0.35, type: 'bandpass', f0: 1800, f1: 400, q: 2, g: 0.35, at: 0.02 });
    }
  }

  /** Orbital MASER locking on: charge whine above the target. */
  maser(x, y, z) {
    const v = this._voice(x, y + 260, z, { ref: 260, life: 1.6, delay: false });
    if (!v) return;
    this._osc(v, { f0: 70, f1: 980, dur: 1.05, g: 0.3 });
    this._osc(v, { type: 'sawtooth', f0: 140, f1: 1960, dur: 1.05, g: 0.06 });
    this._nz(v, { dur: 0.2, type: 'bandpass', f0: 3200, q: 2, g: 0.35, attack: 0.9 });
  }

  /** Singularity opening: a swelling inward rush and a falling drone. */
  vortex(x, y, z) {
    const v = this._voice(x, y, z, { ref: 200, life: 3.2 });
    if (!v) return;
    this._osc(v, { f0: 320, f1: 36, dur: 2.6, g: 0.45 });
    this._nz(v, { dur: 0.35, type: 'bandpass', f0: 220, f1: 2400, q: 1.2, g: 0.7, attack: 1.4 });
    this._nz(v, { buf: 'brown', dur: 2.2, type: 'lowpass', f0: 200, f1: 40, g: 0.8, attack: 0.3 });
    this._birdQuiet = Math.max(this._birdQuiet, 12);
  }

  /** Dirt thrown up or landing: a dull whump and stones. */
  dirt(x, y, z, size = 0.4) {
    size = Utils.clamp(size, 0.1, 1);
    const v = this._voice(x, y, z, { ref: 70 + size * 120, life: 2 });
    if (!v) return;
    this._nz(v, { buf: 'brown', dur: 0.4 + size * 0.5, type: 'lowpass', f0: 420, f1: 60, g: 1.1 });
    this._osc(v, { f0: 70, f1: 30, dur: 0.3, g: 0.4 });
    const m = Math.round(8 + size * 16);
    for (let i = 0; i < m; i++) {
      this._nz(v, { at: 0.15 + Math.random() * (0.5 + size), dur: 0.03 + Math.random() * 0.05, type: 'bandpass', f0: 500 + Math.random() * 1500, q: 1.5, g: 0.08 + Math.random() * 0.1 });
    }
  }

  /** Something hitting the sea around the arena. surround: ocean | ice | desert | lava | grid | sludge */
  splash(x, y, z, size = 0.3, surround = 'ocean') {
    size = Utils.clamp(size, 0.1, 1);
    const v = this._voice(x, y, z, { ref: 90 + size * 150, life: 3 });
    if (!v) return;
    v.input.gain.value = 0.6;
    if (surround === 'lava') {
      this._nz(v, { dur: 2.2, type: 'highpass', f0: 2500, g: 0.45, attack: 0.02 });
      this._nz(v, { buf: 'brown', dur: 0.8, type: 'lowpass', f0: 300, f1: 60, g: 0.9 });
      for (let i = 0; i < 8; i++) this._osc(v, { f0: 90 + Math.random() * 60, f1: 260, dur: 0.08, g: 0.25, at: 0.3 + Math.random() * 1.6 });
      return;
    }
    if (surround === 'desert' || surround === 'grid') { this.dirt(x, y, z, size); return; }
    const thick = surround === 'sludge' ? 0.55 : 1;
    const smp = this._sample(['splash']);
    if (smp) {
      smp.rate *= thick === 1 ? 1 : 0.8;
      this._playSample(v, smp, 0.6 + size * 0.4);
      return;
    }
    this._nz(v, { dur: 0.25 + size * 0.4, type: 'bandpass', f0: 1100 * thick, f1: 250, q: 0.6, g: 0.9, attack: 0.003 });
    this._nz(v, { buf: 'brown', dur: 0.6 + size * 0.6, type: 'lowpass', f0: 500 * thick, f1: 70, g: 0.8 });
    this._osc(v, { f0: 160 * thick, f1: 60, dur: 0.18, g: 0.35 });
    // water falling back down
    this._nz(v, { at: 0.35, dur: 0.9 + size, type: 'bandpass', f0: 2600 * thick, f1: 900, q: 0.5, g: 0.3, attack: 0.15 });
    for (let i = 0; i < 10; i++) this._osc(v, { f0: (900 + Math.random() * 1400) * thick, f1: 2400 * thick, dur: 0.04, g: 0.06, at: 0.4 + Math.random() * 1.0 });
  }

  /** Scenery smashed or knocked over: one voice per kind, at the group's centre. */
  scenery(destroyed = [], knocked = []) {
    if (!this._live()) return;
    const groups = new Map();
    const add = (o, kn) => {
      let g = groups.get(o.k);
      if (!g) { g = { k: o.k, x: 0, y: 0, z: 0, n: 0, kn: 0 }; groups.set(o.k, g); }
      g.x += o.x; g.y += o.y; g.z += o.z; g.n++; if (kn) g.kn++;
    };
    for (const o of destroyed) add(o, false);
    for (const o of knocked) add(o, true);
    for (const g of groups.values()) this._propBreak(g.k, g.x / g.n, g.y / g.n + 8, g.z / g.n, g.n, g.kn);
  }

  _propBreak(k, x, y, z, n, knocked) {
    const v = this._voice(x, y, z, { ref: 70, life: 2.5 });
    if (!v) return;
    const m = Math.min(2.6, 1.3 + n * 0.3);
    switch (k) {
      case 'pine': case 'oak': case 'deadtree': case 'cactus': {
        const soft = k === 'cactus' ? 0.6 : 1;
        for (let i = 0; i < 5; i++) this._nz(v, { at: i * 0.03 + Math.random() * 0.03, dur: 0.04, type: 'bandpass', f0: (1200 + Math.random() * 1800) * soft, q: 2, g: 0.35 * m });
        this._osc(v, { type: 'sawtooth', f0: 110, f1: 70, dur: 0.5, g: 0.12 * m, filter: { f: 400, q: 6 } });
        if (knocked) {
          // creak, then the trunk hitting the ground and the branches rustling
          this._osc(v, { type: 'sawtooth', f0: 75, f1: 52, dur: 0.6, g: 0.1, at: 0.15, attack: 0.2, filter: { f: 320, q: 8 } });
          this._nz(v, { buf: 'brown', at: 0.75, dur: 0.4, type: 'lowpass', f0: 260, f1: 60, g: 0.8 * m });
          this._nz(v, { at: 0.72, dur: 0.6, type: 'highpass', f0: 2500, g: 0.12 * m, attack: 0.03 });
        }
        break;
      }
      case 'crystal':
        for (let i = 0; i < 14; i++) this._osc(v, { f0: 2800 + Math.random() * 4500, dur: 0.25 + Math.random() * 0.4, g: 0.05 * m, at: Math.random() * 0.25, attack: 0.001 });
        this._nz(v, { dur: 0.3, type: 'highpass', f0: 4000, g: 0.3 * m });
        break;
      case 'pylon':
        this._nz(v, { dur: 0.4, type: 'bandpass', f0: 3000, q: 4, g: 0.35 * m });
        this._osc(v, { type: 'square', f0: 120, f1: 40, dur: 0.6, g: 0.12 * m });
        this._metal(v, { at: 0.2, g: 0.25 * m, f: 240, dur: 0.9 });
        break;
      case 'barrel':
        this._metal(v, { g: 0.3 * m, f: 330, dur: 0.6 });
        this._nz(v, { dur: 0.6, type: 'highpass', f0: 1800, g: 0.15, at: 0.05 });
        break;
      case 'fungus':
        this._nz(v, { buf: 'brown', dur: 0.3, type: 'lowpass', f0: 500, f1: 120, g: 0.8 * m });
        this._osc(v, { f0: 300, f1: 90, dur: 0.2, g: 0.25 * m });
        break;
      default: // rock, ruin
        for (let i = 0; i < 6; i++) this._nz(v, { buf: 'brown', at: Math.random() * 0.25, dur: 0.12, type: 'lowpass', f0: 700, f1: 150, g: 0.5 * m });
        this._nz(v, { dur: 0.2, type: 'bandpass', f0: 1600, q: 1, g: 0.2 * m });
    }
  }

  /** A tank brewing up: the blast, the turret clanging away, ammo cooking off. */
  tankDeath(x, y, z) {
    const smp = this._sample(['tank-destroyed']);
    if (smp) {
      const sv = this._voice(x, y, z, { ref: 260, life: smp.buf.duration / smp.rate + 0.3 });
      if (!sv) return;
      this._playSample(sv, smp, 1.1);
      this._impactFeel(sv, 0.75);
      return;
    }
    this.explosion(x, y, z, 0.75);
    const v = this._voice(x, y, z, { ref: 120, life: 4 });
    if (!v) return;
    this._metal(v, { at: 0.05, g: 0.35, f: 180, dur: 1.4 });
    this._metal(v, { at: 0.9, g: 0.2, f: 260, dur: 0.8 });
    for (let i = 0; i < 7; i++) {
      const at = 0.6 + Math.random() * 2.4;
      this._nz(v, { at, dur: 0.12, type: 'bandpass', f0: 900 + Math.random() * 600, q: 0.8, g: 0.35 });
      this._nz(v, { buf: 'brown', at, dur: 0.3, type: 'lowpass', f0: 300, f1: 60, g: 0.4 });
    }
  }

  /** Armour struck (detected from health drops, so replays get it too). */
  metalHit(x, y, z, amount) {
    const v = this._voice(x, y, z, { ref: 70, life: 1.5 });
    if (!v) return;
    const a = Utils.clamp(amount / 40, 0.25, 1);
    this._metal(v, { g: 0.28 * a, f: 250 + Math.random() * 120, dur: 0.9 });
    this._nz(v, { dur: 0.08, type: 'bandpass', f0: 2600, q: 1, g: 0.25 * a });
  }

  shieldHit(x, y, z) {
    const v = this._voice(x, y, z, { ref: 80, life: 1 });
    if (!v) return;
    this._osc(v, { type: 'sawtooth', f0: 900, f1: 180, dur: 0.35, g: 0.12, filter: { f: 1200, q: 3 } });
    this._nz(v, { dur: 0.25, type: 'bandpass', f0: 4200, q: 3, g: 0.2 });
    this._osc(v, { f0: 220, f1: 440, dur: 0.4, g: 0.1 });
  }

  shieldUp(x, y, z) {
    const v = this._voice(x, y, z, { ref: 80, life: 1, delay: false });
    if (!v) return;
    this._osc(v, { f0: 220, f1: 880, dur: 0.4, g: 0.25 });
    this._osc(v, { type: 'triangle', f0: 330, f1: 1320, dur: 0.45, g: 0.08 });
  }

  /* ================= continuous sources ================= */

  /** Get (or create with build) the looping voice for key, placed at x,y,z. */
  _loop(key, x, y, z, ref, build) {
    let lv = this.loops.get(key);
    const c = this.ctx, t = c.currentTime;
    if (!lv) {
      const input = c.createGain();
      input.gain.value = 0;
      const air = c.createBiquadFilter();
      air.type = 'lowpass';
      air.Q.value = 0.4;
      const pan = this._panner(x, y, z, ref);
      const send = c.createGain();
      input.connect(air);
      air.connect(pan);
      pan.connect(this.loopBus);
      air.connect(send);
      send.connect(this.revSend);
      lv = { key, input, air, pan, send, ref, nodes: [], p: {} };
      build(lv);
      this.loops.set(key, lv);
    } else this._pos(lv.pan, x, y, z, false);
    this._seen.add(key);
    const d = this._dist(x, y, z);
    lv.d = d;
    lv.air.frequency.setTargetAtTime(this._air(d), t, 0.05);
    lv.send.gain.setTargetAtTime(this._wet(d, ref) * 0.7, t, 0.1);
    return lv;
  }

  _level(lv, g, tc = 0.06) { lv.input.gain.setTargetAtTime(g, this.ctx.currentTime, tc); }
  _set(param, v, tc = 0.05) { param.setTargetAtTime(v, this.ctx.currentTime, tc); }

  _kill(lv) {
    this.loops.delete(lv.key);
    const t = this.ctx.currentTime;
    lv.input.gain.cancelScheduledValues(t);
    lv.input.gain.setTargetAtTime(0, t, 0.06);
    for (const nd of lv.nodes) { try { nd.stop(t + 0.5); } catch (e) { /* stopped */ } }
    setTimeout(() => {
      for (const nd of [lv.input, lv.air, lv.pan, lv.send]) { try { nd.disconnect(); } catch (e) { /* gone */ } }
    }, 800);
  }

  _lsrc(lv, buf, rate = 1) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.buf[buf];
    s.loop = true;
    s.playbackRate.value = rate;
    s.start(this.ctx.currentTime, Math.random() * 1.5);
    lv.nodes.push(s);
    return s;
  }

  _losc(lv, type, f) {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.value = f;
    o.start();
    lv.nodes.push(o);
    return o;
  }

  _chain(...nodes) { for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]); return nodes[nodes.length - 1]; }
  _filt(type, f, q = 0.7) { const b = this.ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }
  _gain(v) { const g = this.ctx.createGain(); g.gain.value = v; return g; }

  /* ---- shells in flight: whistle, air rush and Doppler ---- */

  _shellLoops(list) {
    const L = this.L;
    for (const p of list) {
      if (p.dead) continue;
      const sp = p.def ? p.def.special : null;
      const rolling = !!p.rolling;
      const vx = rolling && p.rvx !== undefined ? p.rvx : p.vx, vz = rolling && p.rvz !== undefined ? p.rvz : p.vz;
      const vy = rolling ? 0 : (p.vy || 0);
      const speed = Math.hypot(vx, vy, vz);
      const kind = rolling ? 'roll' : sp === 'homing' ? 'rocket' : 'whistle';
      const lv = this._loop(p, p.x, p.y, p.z, rolling ? 50 : 90, (lv) => {
        lv.kind = kind;
        if (kind === 'roll') {
          lv.p.src = this._lsrc(lv, 'brown');
          this._chain(lv.p.src, this._filt('lowpass', 260, 1.5), this._gain(1.2), lv.input);
          return;
        }
        lv.p.osc = this._losc(lv, 'triangle', 800);
        this._chain(lv.p.osc, this._gain(0.22), lv.input);
        lv.p.src = this._lsrc(lv, 'white');
        lv.p.bp = this._filt('bandpass', 1500, 5);
        this._chain(lv.p.src, lv.p.bp, this._gain(0.5), lv.input);
        lv.p.rush = this._lsrc(lv, 'white');
        this._chain(lv.p.rush, this._filt('lowpass', 900), this._gain(0.3), lv.input);
        if (kind === 'rocket') {
          lv.p.motor = this._losc(lv, 'sawtooth', 70);
          this._chain(lv.p.motor, this._filt('lowpass', 500, 2), this._gain(0.25), lv.input);
          const roar = this._lsrc(lv, 'brown');
          this._chain(roar, this._filt('lowpass', 700), this._gain(0.8), lv.input);
        }
      });
      if (kind === 'roll') {
        this._set(lv.p.src.playbackRate, Utils.clamp(0.5 + speed / 120, 0.5, 1.6) * this.rate);
        this._level(lv, Utils.clamp(speed / 80, 0, 1) * 0.6);
        continue;
      }
      // Doppler from the radial velocity toward the listener
      const dx = L.x - p.x, dy = L.y - p.y, dz = L.z - p.z;
      const dl = Math.hypot(dx, dy, dz) || 1;
      const radial = (vx * dx + vy * dy + vz * dz) / dl;
      const dop = Utils.clamp(SOUND_SPEED3D / Math.max(200, SOUND_SPEED3D - radial), 0.55, 1.9);
      const big = p.def && (p.def.radius || 20) > 55;
      const base = (big ? 340 : 520) + speed * (sp === 'kinetic_rod' ? 0.9 : 0.35);
      const f = base * dop * this.rate;
      this._set(lv.p.osc.frequency, f, 0.03);
      this._set(lv.p.bp.frequency, Math.min(9000, f * 1.9), 0.03);
      this._set(lv.p.src.playbackRate, this.rate, 0.1);
      this._set(lv.p.rush.playbackRate, Utils.clamp(0.6 + speed / 1500, 0.6, 1.6) * this.rate, 0.1);
      if (lv.p.motor) this._set(lv.p.motor.frequency, 70 * dop * this.rate, 0.05);
      const lvl = Utils.clamp(speed / 700, 0.25, 1) * (p.isSub ? 0.25 : 0.4) * (big ? 1.3 : 1);
      this._level(lv, lvl, 0.04);
    }
  }

  /* ---- tanks: engine, tracks, turret servo, shield hum, burning wreck ---- */

  _tankLoops(dt, game) {
    if (this._tankState.size > game.tanks.length * 3 + 4) this._tankState.clear();
    for (const t of game.tanks) {
      let s = this._tankState.get(t);
      if (!s) {
        s = { x: t.x, z: t.z, hd: t.heading, az: t.azimuth, el: t.angle, hp: t.health, sh: t.shield ? t.shield.hp : -1,
          alive: t.alive, spd: 0, rot: 0, deadT: t.alive ? -1 : 60, kE: {}, kH: {}, kW: {} };
        this._tankState.set(t, s);
      }
      if (dt > 0) {
        const moved = Math.hypot(t.x - s.x, t.z - s.z);
        const mv = moved > 60 ? 0 : moved / dt;
        const turn = Math.abs(((t.heading - s.hd) * 180 / Math.PI + 540) % 360 - 180);
        s.spd += (Math.min(70, mv + turn / dt * 0.3) - s.spd) * Math.min(1, dt * 6);
        const daz = Math.abs(((t.azimuth - s.az) + 540) % 360 - 180) + Math.abs(t.angle - s.el);
        s.rot += (Math.min(200, daz / dt) - s.rot) * Math.min(1, dt * 12);
      }
      if (s.alive && t.alive && t.health < s.hp - 0.5) this.metalHit(t.x, t.cy, t.z, s.hp - t.health);
      const sh = t.shield ? t.shield.hp : -1;
      if (sh >= 0 && s.sh < 0 && t.alive) this.shieldUp(t.x, t.cy, t.z);
      else if (sh >= 0 && s.sh > sh + 0.5) this.shieldHit(t.x, t.cy, t.z);
      if (!t.alive && s.alive) s.deadT = 0;
      s.x = t.x; s.z = t.z; s.hd = t.heading; s.az = t.azimuth; s.el = t.angle; s.hp = t.health; s.sh = sh; s.alive = t.alive;

      if (t.alive) {
        const lv = this._loop(s.kE, t.x, t.y + 6, t.z, 45, (lv) => {
          lv.p.o1 = this._losc(lv, 'sawtooth', 30);
          lv.p.o2 = this._losc(lv, 'square', 60);
          lv.p.lp = this._filt('lowpass', 180, 2);
          lv.p.o1.connect(lv.p.lp);
          this._chain(lv.p.o2, this._gain(0.3), lv.p.lp);
          lv.p.eg = this._gain(0.5);
          this._chain(lv.p.lp, lv.p.eg, lv.input);
          const rum = this._lsrc(lv, 'brown');
          lv.p.rg = this._gain(0.3);
          this._chain(rum, this._filt('lowpass', 150), lv.p.rg, lv.input);
          // track clatter: noise chopped by a square LFO
          const tr = this._lsrc(lv, 'white');
          lv.p.tg = this._gain(0);
          this._chain(tr, this._filt('bandpass', 1700, 1.4), lv.p.tg, lv.input);
          lv.p.lfo = this._losc(lv, 'square', 6);
          lv.p.lfoG = this._gain(0);
          this._chain(lv.p.lfo, lv.p.lfoG, lv.p.tg.gain);
          // turret traverse servo
          lv.p.so = this._losc(lv, 'sawtooth', 150);
          lv.p.sg = this._gain(0);
          this._chain(lv.p.so, this._filt('bandpass', 700, 3), lv.p.sg, lv.input);
        });
        const rev = Utils.clamp(s.spd / 40, 0, 1), r = this.rate;
        this._set(lv.p.o1.frequency, (28 + rev * 24) * r, 0.12);
        this._set(lv.p.o2.frequency, (56 + rev * 48) * r, 0.12);
        this._set(lv.p.lp.frequency, (160 + rev * 520) * r, 0.12);
        this._set(lv.p.eg.gain, 0.35 + rev * 0.6, 0.12);
        this._set(lv.p.rg.gain, 0.25 + rev * 0.5, 0.12);
        this._set(lv.p.tg.gain, rev * 0.16, 0.08);
        this._set(lv.p.lfoG.gain, rev * 0.16, 0.08);
        this._set(lv.p.lfo.frequency, (3 + rev * 10) * r, 0.1);
        const servo = Utils.clamp(s.rot / 50, 0, 1);
        this._set(lv.p.sg.gain, servo * 0.1, 0.04);
        this._set(lv.p.so.frequency, (120 + servo * 90) * r, 0.05);
        this._level(lv, (0.11 + rev * 0.22) * (t.isBoss ? 1.5 : 1), 0.2);
        if (t.shield) {
          const hv = this._loop(s.kH, t.x, t.cy, t.z, 50, (lv) => {
            const a = this._losc(lv, 'sine', 112), b = this._losc(lv, 'sine', 224.6);
            const g = this._gain(0.5);
            a.connect(g); this._chain(b, this._gain(0.4), g);
            g.connect(lv.input);
            const lfo = this._losc(lv, 'sine', 5.5);
            this._chain(lfo, this._gain(0.3), g.gain);
          });
          this._level(hv, 0.3, 0.2);
        }
      } else if (s.deadT >= 0 && s.deadT < 90) {
        s.deadT += dt;
        const wv = this._loop(s.kW, t.x, t.y + 10, t.z, 60, (lv) => this._buildFire(lv, 1));
        this._level(wv, 0.7 * Math.exp(-s.deadT / 35), 0.3);
      }
    }
  }

  _buildFire(lv, size) {
    const k = this._lsrc(lv, 'crackle', 0.85 + Math.random() * 0.3);
    this._chain(k, this._filt('highpass', 350), this._gain(0.3), lv.input);
    const roar = this._lsrc(lv, 'brown');
    this._chain(roar, this._filt('lowpass', 260), this._gain(0.16 * size), lv.input);
  }

  _hazardLoops(list) {
    let nx = 0, ny = 0, nz = 0, nn = 0;
    for (const h of list) {
      if (h.dead) continue;
      if (h.kind === 'napalm') { nx += h.x; ny += h.y; nz += h.z; nn++; continue; }
      if (h.kind === 'vortex') {
        const lv = this._loop(h, h.x, h.y, h.z, 160, (lv) => {
          const n = this._lsrc(lv, 'white');
          const bp = this._filt('bandpass', 900, 4);
          this._chain(n, bp, this._gain(0.9), lv.input);
          const lfo = this._losc(lv, 'sine', 0.8);
          this._chain(lfo, this._gain(500), bp.frequency);
          const drone = this._losc(lv, 'sine', 45);
          this._chain(drone, this._gain(0.6), lv.input);
        });
        this._level(lv, 0.8, 0.2);
      } else if (h.kind === 'maser') {
        const lv = this._loop(h, h.x, h.y + 120, h.z, 220, (lv) => {
          const a = this._losc(lv, 'sawtooth', 110), b = this._losc(lv, 'sawtooth', 221);
          const lp = this._filt('lowpass', 1400, 3);
          a.connect(lp); b.connect(lp);
          this._chain(lp, this._gain(0.25), lv.input);
          const k = this._lsrc(lv, 'crackle', 2);
          this._chain(k, this._filt('highpass', 2000), this._gain(0.6), lv.input);
        });
        this._level(lv, h.fired ? 0.9 : 0.15, 0.05);
      }
    }
    if (nn) {
      const lv = this._loop('napalm', nx / nn, ny / nn, nz / nn, 90, (lv) => {
        this._buildFire(lv, 1.2);
        const hiss = this._lsrc(lv, 'white');
        this._chain(hiss, this._filt('highpass', 3500), this._gain(0.12), lv.input);
      });
      this._level(lv, Utils.clamp(0.25 + Math.sqrt(nn) * 0.14, 0, 1), 0.2);
    }
  }

  /** The nearest few burning trees. */
  _fireLoops(game) {
    const ter = game.terrain;
    if (!ter || !ter.scenery) return;
    const burning = [];
    for (const o of ter.scenery) if (o.fire > 0) burning.push(o);
    if (!burning.length) return;
    burning.sort((a, b) => this._dist(a.x, a.y, a.z) - this._dist(b.x, b.y, b.z));
    for (const o of burning.slice(0, 5)) {
      const lv = this._loop(o, o.x, o.y + 12, o.z, 55, (lv) => this._buildFire(lv, 0.8));
      this._level(lv, Utils.clamp(o.fire / 4, 0.2, 0.6), 0.3);
    }
  }

  /* ================= ambience ================= */

  /** The weather slider: wind and whatever is falling from the sky, on their own. */
  setWeatherVolume(v) {
    this.weatherVol = Utils.clamp(v, 0, 1);
    try { localStorage.setItem(WEATHER_VOL_KEY3D, String(this.weatherVol)); } catch (e) { /* no storage */ }
    if (this._amb && this._amb.wx) this._set(this._amb.wx.gain, this.weatherVol, 0.05);
  }

  /** What's falling: the theme's weather, or the Windstorm's chaos. */
  _weatherOf(game) {
    return game.settings && game.settings.weather === 'wtf' ? 'wtf' : (game.theme && game.theme.weather) || null;
  }

  _buildAmbience(id, surround, weather = null) {
    const c = this.ctx;
    if (this._amb) {
      const old = this._amb;
      old.g.gain.setTargetAtTime(0, c.currentTime, 0.4);
      setTimeout(() => { for (const nd of old.nodes) { try { nd.stop(); } catch (e) { /* stopped */ } } try { old.g.disconnect(); } catch (e) { /* gone */ } }, 2000);
    }
    this._themeId = id;
    this._ambWeather = weather;
    this._setReverb(id);
    const g = c.createGain();
    g.gain.value = 0;
    g.gain.setTargetAtTime(1, c.currentTime, 1.2);
    g.connect(this.amb);
    const amb = { g, nodes: [], wind: [], surround, id, weather };
    // weather (wind + precipitation) has its own volume
    const wx = this._gain(this.weatherVol);
    wx.connect(g);
    amb.wx = wx;
    const src = (buf) => { const s = c.createBufferSource(); s.buffer = this.buf[buf]; s.loop = true; s.start(c.currentTime, Math.random()); amb.nodes.push(s); return s; };
    const osc = (type, f) => { const o = c.createOscillator(); o.type = type; o.frequency.value = f; o.start(); amb.nodes.push(o); return o; };
    // two wind bands spread left / right, plus a whistling howl in the mountains
    for (let i = 0; i < 2; i++) {
      const bp = this._filt('bandpass', 400 + i * 300, 0.8);
      const wg = this._gain(0);
      const sp = c.createStereoPanner ? c.createStereoPanner() : this._gain(1);
      if (sp.pan) sp.pan.value = i ? 0.7 : -0.7;
      this._chain(src('white'), bp, wg, sp, wx);
      amb.wind.push({ bp, g: wg, base: 400 + i * 300 });
    }
    if (id === 'alpine' || id === 'canyon') {
      const bp = this._filt('bandpass', 650, 14);
      const wg = this._gain(0);
      this._chain(src('white'), bp, wg, wx);
      amb.howl = { bp, g: wg };
    }
    // what's falling from the sky; bed.g's level follows the wind each frame
    if (weather) {
      const bed = { g: this._gain(0), kind: weather };
      bed.g.connect(wx);
      if (weather === 'snow') {
        // snow hushes: a faint soft hiss
        this._chain(src('white'), this._filt('highpass', 4500), this._filt('lowpass', 9000), this._gain(0.05), bed.g);
      } else if (weather === 'sand') {
        // a sandstorm: grit hissing past, grains ticking off the armour
        this._chain(src('white'), this._filt('bandpass', 2400, 0.7), this._gain(0.45), bed.g);
        this._chain(src('crackle'), this._filt('highpass', 3200), this._gain(0.5), bed.g);
      } else if (weather === 'ash') {
        // ash: a dry patter of cinders and the far-off grumble of the mountain
        this._chain(src('crackle'), this._filt('bandpass', 1500, 0.8), this._gain(0.45), bed.g);
        this._chain(src('brown'), this._filt('lowpass', 90), this._gain(0.4), bed.g);
      } else if (weather === 'acid') {
        // acid rain: steady rain and the sizzle where it lands
        this._chain(src('white'), this._filt('highpass', 700), this._filt('lowpass', 6500), this._gain(0.5), bed.g);
        this._chain(src('crackle'), this._filt('bandpass', 4200, 1.5), this._gain(0.6), bed.g);
      } else if (weather === 'matrix') {
        // data rain: glassy ticks of falling code
        this._chain(src('crackle'), this._filt('bandpass', 5200, 8), this._gain(1.4), bed.g);
        const lfo = osc('square', 6.5);
        this._chain(lfo, this._gain(0.25), bed.g.gain);
      } else if (weather === 'wtf') {
        // the Windstorm: a roaring, surging gale under everything
        this._chain(src('brown'), this._filt('lowpass', 380, 0.8), this._gain(0.9), bed.g);
        this._chain(src('white'), this._filt('bandpass', 900, 0.5), this._gain(0.25), bed.g);
      }
      amb.bed = bed;
    }
    // a low bed per theme
    if (id === 'volcano') this._chain(src('brown'), this._filt('lowpass', 70, 1.2), this._gain(0.16), g);
    if (id === 'toxic') this._chain(src('brown'), this._filt('lowpass', 110), this._gain(0.25), g);
    if (id === 'matrix') {
      const lp = this._filt('lowpass', 420, 2);
      const dg = this._gain(0.022);
      osc('sine', 55).connect(lp); osc('sine', 110.6).connect(lp); osc('sawtooth', 220.3).connect(lp);
      this._chain(lp, dg, g);
    }
    if (id === 'hills' || id === 'canyon') {
      // insects / cicadas: high band of noise pulsing
      const bp = this._filt('bandpass', id === 'canyon' ? 5200 : 4300, 9);
      const ig = this._gain(0.015);
      this._chain(src('white'), bp, ig, g);
      const lfo = osc('sine', id === 'canyon' ? 7 : 3.3);
      this._chain(lfo, this._gain(0.012), ig.gain);
    }
    this._amb = amb;
    this._shore = null;
    this._shoreT = 0;
  }

  /** Nearest point of sea / lava / sludge to the listener, searched on a coarse fan. */
  _findShore(game) {
    const ter = game.terrain, L = this.L;
    let best = null, bd = 1e9;
    for (let a = 0; a < 16; a++) {
      const ang = a / 16 * Math.PI * 2, cx = Math.cos(ang), cz = Math.sin(ang);
      for (const r of [60, 140, 260, 420, 650, 950, 1400, 2000]) {
        const x = L.x + cx * r, z = L.z + cz * r;
        if (ter.worldHeightAt(x, z) <= SEA3D) {
          if (r < bd) { bd = r; best = { x, z }; }
          break;
        }
      }
    }
    return best;
  }

  _ambience(dt, game) {
    const th = game.theme;
    if (!th) return;
    const surround = theme3dExtra(th).surround;
    const weather = this._weatherOf(game);
    if (th.id !== this._themeId || weather !== this._ambWeather) this._buildAmbience(th.id, surround, weather);
    const amb = this._amb, L = this.L, t = (this._t += dt);
    // wind follows the battle wind, gusts, and blows harder up high
    const ws = Utils.clamp((game.windSpeed || 0) / Math.max(1, th.windMax || 10), 0, 1);
    const height = Utils.clamp((L.y - 100) / 1400, 0, 1);
    const gust = 0.75 + 0.25 * Math.sin(t * 0.37) * Math.sin(t * 0.13 + 1.3) + 0.15 * Math.sin(t * 1.1);
    const w = (0.14 + ws * 0.5 + height * 0.3) * gust * (th.id === 'alpine' ? 1.4 : th.id === 'matrix' ? 0.4 : 1);
    amb.wind.forEach((b, i) => {
      this._set(b.bp.frequency, b.base * (0.7 + w * 0.9 + 0.2 * Math.sin(t * 0.29 + i * 2)), 0.4);
      this._set(b.g.gain, w * (i ? 0.5 : 0.6), 0.4);
    });
    if (amb.bed) {
      // precipitation: steady for snow, rain and code, driven by the wind for sand and the Windstorm
      const k = amb.bed.kind;
      const lvl = k === 'sand' ? 0.05 + ws * 0.16 * gust
        : k === 'wtf' ? (0.08 + Math.min(1, ws) * 0.14) * (0.6 + 0.6 * gust)
        : k === 'acid' ? 0.07 : k === 'ash' ? 0.06 : k === 'matrix' ? 0.035 : 0.05;
      this._set(amb.bed.g.gain, lvl, 0.5);
    }
    if (amb.howl) {
      this._set(amb.howl.bp.frequency, 520 + 260 * Math.sin(t * 0.21) + w * 200, 0.5);
      this._set(amb.howl.g.gain, Math.max(0, w - 0.3) * 0.5, 0.5);
    }

    // surf / lava / sludge on the nearest shore
    if (surround === 'ocean' || surround === 'lava' || surround === 'sludge') {
      this._shoreT -= dt;
      if (this._shoreT <= 0) { this._shoreT = 0.6; this._shore = this._findShore(game); }
      if (this._shore) {
        const s = this._shore;
        const lv = this._loop('shore', s.x, SEA3D + 4, s.z, 70, (lv) => {
          if (surround === 'ocean') {
            const n = this._lsrc(lv, 'brown');
            const sg = this._gain(0.5);
            this._chain(n, this._filt('lowpass', 700), sg, lv.input);
            const h = this._lsrc(lv, 'white');
            const hg = this._gain(0.06);
            this._chain(h, this._filt('bandpass', 1400, 0.6), hg, lv.input);
            const swell = this._losc(lv, 'sine', 0.09);
            this._chain(swell, this._gain(0.4), sg.gain);
            this._chain(swell, this._gain(0.05), hg.gain);
          } else if (surround === 'lava') {
            this._chain(this._lsrc(lv, 'brown'), this._filt('lowpass', 160), this._gain(0.9), lv.input);
            this._chain(this._lsrc(lv, 'crackle', 0.5), this._filt('lowpass', 900), this._gain(0.6), lv.input);
          } else {
            this._chain(this._lsrc(lv, 'brown'), this._filt('lowpass', 240), this._gain(0.6), lv.input);
          }
        });
        this._level(lv, surround === 'ocean' ? 0.22 : 0.3, 0.5);
      }
    }

    // wildlife and incidental sounds
    if (this._birdQuiet > 0) this._birdQuiet -= dt;
    const due = (name, lo, hi) => {
      const e = this._ev;
      if (e[name] === undefined) e[name] = Utils.rand(lo, hi) * 0.5;
      e[name] -= dt;
      if (e[name] > 0) return false;
      e[name] = Utils.rand(lo, hi);
      return true;
    };
    const around = (r0, r1, h0 = 10, h1 = 60) => {
      const a = Math.random() * Math.PI * 2, r = Utils.rand(r0, r1);
      const x = L.x + Math.cos(a) * r, z = L.z + Math.sin(a) * r;
      return { x, y: Math.max(SEA3D, game.terrain.worldHeightAt(x, z)) + Utils.rand(h0, h1), z };
    };
    const id = th.id;
    if ((id === 'hills' || id === 'toxic') && this._birdQuiet <= 0 && due('bird', id === 'toxic' ? 6 : 1.4, id === 'toxic' ? 14 : 4.5)) {
      const p = around(120, 700, 20, 70);
      this._bird(p.x, p.y, p.z, id === 'toxic');
    }
    if (id === 'canyon' && this._birdQuiet <= 0 && due('hawk', 14, 32)) { const p = around(500, 1300, 200, 400); this._hawk(p.x, p.y, p.z); }
    if (id === 'alpine' && due('creak', 7, 16)) { const p = around(300, 1100, 0, 20); this._creak(p.x, p.y, p.z); }
    if (id === 'volcano') {
      if (due('pop', 0.5, 1.8)) { const s = this._shore || around(200, 800, 0, 5); this._lavaPop(s.x + Utils.rand(-80, 80), SEA3D + 2, s.z + Utils.rand(-80, 80)); }
      if (due('erupt', 18, 40)) { const p = around(2500, 4500, 200, 600); this.explosion(p.x, p.y, p.z, 0.9, { kind: 'quake' }); }
    }
    if (id === 'toxic' && this._shore && due('gloop', 0.5, 1.6)) {
      const s = this._shore;
      this._gloop(s.x + Utils.rand(-90, 90), SEA3D + 2, s.z + Utils.rand(-90, 90));
    }
    if (id === 'matrix' && due('blip', 0.25, 1.1)) {
      const ter = game.terrain;
      const pyl = ter && ter.scenery ? ter.scenery.filter(o => o.k === 'pylon' && o.st === 0) : [];
      const o = pyl.length ? pyl[Math.floor(Math.random() * pyl.length)] : null;
      const p = o ? { x: o.x, y: o.y + 40, z: o.z } : around(100, 600, 20, 60);
      this._blip(p.x, p.y, p.z);
    }
  }

  _bird(x, y, z, crow) {
    const v = this._voice(x, y, z, { ref: 50, life: 1.5, wet: 0.6 });
    if (!v) return;
    if (crow) {
      for (let i = 0; i < 2; i++) this._osc(v, { type: 'sawtooth', f0: 520, f1: 380, dur: 0.22, g: 0.08, at: i * 0.32, filter: { f: 1200, q: 2 } });
      return;
    }
    const n = 3 + Math.floor(Math.random() * 5), f = 2600 + Math.random() * 1800;
    for (let i = 0; i < n; i++) this._osc(v, { f0: f * (0.9 + Math.random() * 0.2), f1: f * (1.25 + Math.random() * 0.3), dur: 0.05 + Math.random() * 0.05, g: 0.1, at: i * (0.08 + Math.random() * 0.05) });
  }

  _hawk(x, y, z) {
    const v = this._voice(x, y, z, { ref: 300, life: 2, wet: 1.4 });
    if (!v) return;
    this._osc(v, { f0: 2300, f1: 1500, dur: 1.2, g: 0.16, attack: 0.08 });
    this._osc(v, { f0: 4600, f1: 3000, dur: 1.0, g: 0.04, attack: 0.08 });
  }

  _creak(x, y, z) {
    const v = this._voice(x, y, z, { ref: 200, life: 2.5, wet: 1.3 });
    if (!v) return;
    this._osc(v, { type: 'sawtooth', f0: 70, f1: 46, dur: 1.4, g: 0.12, attack: 0.3, filter: { f: 260, q: 9 } });
    this._nz(v, { buf: 'brown', at: 1.1, dur: 0.8, type: 'lowpass', f0: 200, f1: 60, g: 0.4, attack: 0.1 });
  }

  _lavaPop(x, y, z) {
    const v = this._voice(x, y, z, { ref: 80, life: 1 });
    if (!v) return;
    this._osc(v, { f0: 80 + Math.random() * 60, f1: 280, dur: 0.09, g: 0.35 });
    this._nz(v, { dur: 0.12, type: 'lowpass', f0: 900, f1: 200, g: 0.3 });
  }

  _gloop(x, y, z) {
    const v = this._voice(x, y, z, { ref: 80, life: 1 });
    if (!v) return;
    this._osc(v, { f0: 80 + Math.random() * 40, f1: 240, dur: 0.16, g: 0.4 });
    this._osc(v, { f0: 420, f1: 900, dur: 0.05, g: 0.1, at: 0.12 });
  }

  _blip(x, y, z) {
    const v = this._voice(x, y, z, { ref: 90, life: 1, wet: 1.2 });
    if (!v) return;
    const notes = [880, 1320, 1760, 2640, 1174.7];
    const f = notes[Math.floor(Math.random() * notes.length)];
    this._osc(v, { type: 'square', f0: f, dur: 0.05, g: 0.05, filter: { type: 'lowpass', f: 3000 } });
    if (Math.random() < 0.5) this._osc(v, { type: 'square', f0: f * 1.5, dur: 0.05, g: 0.04, at: 0.07, filter: { type: 'lowpass', f: 3000 } });
  }

  /* ================= per-frame ================= */

  /**
   * Called by the renderer once a frame, after the camera has moved.
   * replay: the ReplayPlayer3D while an instant replay runs (its proxies stand
   * in for the live shells and hazards).
   */
  update(dt, game, replay, camera) {
    if (!this._live() || !game) return;
    if (camera) this.setListener(camera);
    const ts = game.audioTimeScale !== undefined ? game.audioTimeScale : game.timeScale;
    this.rate = replay ? 0.62 : Utils.clamp(Math.sqrt(ts || 1), 0.4, 1);
    if (replay !== this._lastReplay) {
      // tank states jump when a replay starts or ends: don't read that as hits
      this._lastReplay = replay;
      this._tankState.clear();
    }
    this._seen.clear();
    const battle = game.phase !== 'idle' && game.phase !== 'over';
    if (this.quiet) {
      // a round being skipped: no shells, engines or hits, and tank states will jump
      this._tankState.clear();
      this._fireLoops(game);
    } else if (battle && !this._paused) {
      // weapon flight loops (whistles, rumble, sirens) belong to sfx.js when it's loaded
      if (typeof WeaponSFX3D === 'undefined' || !WeaponSFX3D.available) this._shellLoops(replay ? replay.shells : game.projectiles);
      this._hazardLoops(replay ? replay.hazards : game.hazards);
      this._tankLoops(dt, game);
      this._fireLoops(game);
    } else if (this._paused) {
      for (const k of this.loops.keys()) this._seen.add(k);
    }
    if (game.terrain) this._ambience(dt, game);
    for (const lv of [...this.loops.values()]) if (!this._seen.has(lv.key)) this._kill(lv);
    this.stats.loops = this.loops.size;
  }
}

const Audio3D = new SpatialAudio3D(true);

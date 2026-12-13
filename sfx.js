// sfx.js — Hybrid Sample + Procedural Web Audio Engine for Three.js Tank Games
// No build step required. Exposes `HybridTankSFX` globally.

const SAMPLE_FILES = {
  cannon:       'cannon.mp3',
  blastCrack:   'blast_crack.mp3',
  blastDeep:    'blast_deep.mp3',
  dirtHit:      'dirt_hit.mp3',
  gravelSlide:  'gravel_slide.mp3',
  fireWhoosh:   'fire_whoosh.mp3',
  fireCrackle:  'fire_crackle.mp3',
  metalClang:   'metal_clang.mp3',
  rockCrack:    'rock_crack.mp3',
  nukeSiren:    'nuke_siren.mp3'
};

class HybridTankSFX {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.reverbSend = null;
    this.samples = {};
    this.whiteBuffer = null;
    this.brownBuffer = null;
    this.distCurve = null;
    this.listenerPos = { x: 0, y: 0, z: 0 };
    this.volume = 0.85;
    this.muted = false;
    this.speedOfSound = 343; // Three.js world units/sec (adjust to match map scale)
    this._activeLoops = new Set();
    this._forwardVec = null; // lazily allocated THREE.Vector3
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx();

    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;

    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 16;
    comp.ratio.value = 6;
    comp.attack.value = 0.003;
    comp.release.value = 0.22;

    this.master.connect(comp);
    comp.connect(this.ctx.destination);

    // Outdoor valley convolution reverb bus
    this.reverbSend = this.ctx.createGain();
    this.reverbSend.gain.value = 0.32;
    const convolver = this.ctx.createConvolver();
    convolver.buffer = this._createOutdoorIR(2.2, 2.8);
    this.reverbSend.connect(convolver);
    convolver.connect(this.master);

    this._initNoiseBuffers();
    this.distCurve = this._makeDistortionCurve(45);
  }

  async loadSamples(basePath = './audio/') {
    this.init();
    const entries = Object.entries(SAMPLE_FILES);
    await Promise.all(entries.map(async ([key, filename]) => {
      try {
        const res = await fetch(basePath + filename);
        if (!res.ok) return;
        const arr = await res.arrayBuffer();
        this.samples[key] = await this.ctx.decodeAudioData(arr);
      } catch {
        // Missing file silently falls back to procedural synthesis
      }
    }));
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master && !this.muted) {
      this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.master) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.02);
    }
    if (this.muted) this.stopAllLoops();
  }

  stopAllLoops() {
    for (const handle of this._activeLoops) {
      try { handle.stop(); } catch {}
    }
    this._activeLoops.clear();
  }

  // Call once per frame inside your Three.js animation loop
  updateListener(camera) {
    if (!this.ctx || !camera) return;
    const pos = camera.position;
    this.listenerPos = { x: pos.x, y: pos.y, z: pos.z };

    const L = this.ctx.listener;
    let fx = 0, fy = 0, fz = -1;
    if (camera.getWorldDirection && typeof THREE !== 'undefined') {
      if (!this._forwardVec) this._forwardVec = new THREE.Vector3();
      camera.getWorldDirection(this._forwardVec);
      fx = this._forwardVec.x;
      fy = this._forwardVec.y;
      fz = this._forwardVec.z;
    }

    const up = camera.up || { x: 0, y: 1, z: 0 };
    const t = this.ctx.currentTime;

    if (L.positionX) {
      L.positionX.setValueAtTime(pos.x, t);
      L.positionY.setValueAtTime(pos.y, t);
      L.positionZ.setValueAtTime(pos.z, t);
      L.forwardX.setValueAtTime(fx, t);
      L.forwardY.setValueAtTime(fy, t);
      L.forwardZ.setValueAtTime(fz, t);
      L.upX.setValueAtTime(up.x, t);
      L.upY.setValueAtTime(up.y, t);
      L.upZ.setValueAtTime(up.z, t);
    } else {
      L.setPosition(pos.x, pos.y, pos.z);
      L.setOrientation(fx, fy, fz, up.x, up.y, up.z);
    }
  }

  // --- Spatial Bus (3D HRTF Panning + Air Absorption + Speed-of-Sound Delay) ---

  _createBus(pos = null, reverbAmt = 0.35) {
    const airFilter = this.ctx.createBiquadFilter();
    airFilter.type = 'lowpass';

    let distDelay = 0;
    let outputNode = airFilter;

    if (pos) {
      const dx = pos.x - this.listenerPos.x;
      const dy = pos.y - this.listenerPos.y;
      const dz = pos.z - this.listenerPos.z;
      const dist = Math.hypot(dx, dy, dz);

      airFilter.frequency.value = Math.max(900, 16000 * Math.exp(-dist * 0.008));
      distDelay = Math.min(0.35, dist / this.speedOfSound);

      const panner = this.ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 25;
      panner.maxDistance = 400;
      panner.rolloffFactor = 0.7;
      panner.positionX.value = pos.x;
      panner.positionY.value = pos.y;
      panner.positionZ.value = pos.z;

      airFilter.connect(panner);
      outputNode = panner;
    } else {
      airFilter.frequency.value = 18000;
    }

    outputNode.connect(this.master);

    if (reverbAmt > 0) {
      const revGain = this.ctx.createGain();
      revGain.gain.value = reverbAmt;
      outputNode.connect(revGain);
      revGain.connect(this.reverbSend);
    }

    return { input: airFilter, distDelay };
  }

  _playSample(key, {
    bus, rate = 1.0, jitter = 0.06, gain = 0.8,
    delay = 0, offset = 0, dur = null, filter = null, fallback = null
  }) {
    const buf = this.samples[key];
    if (!buf) {
      if (fallback) fallback();
      return;
    }
    const t = this.ctx.currentTime + bus.distDelay + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate * (1 + (Math.random() * 2 - 1) * jitter);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    if (dur) {
      g.gain.setValueAtTime(gain, t + Math.max(0.01, dur - 0.12));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    }

    if (filter) {
      const flt = this.ctx.createBiquadFilter();
      flt.type = filter.type || 'lowpass';
      flt.frequency.value = filter.freq || 2000;
      src.connect(flt);
      flt.connect(g);
    } else {
      src.connect(g);
    }
    g.connect(bus.input);
    src.start(t, offset, dur || undefined);
  }

  // --- Procedural Primitives ---

  _initNoiseBuffers() {
    const sr = this.ctx.sampleRate;
    const len = sr * 3;
    this.whiteBuffer = this.ctx.createBuffer(1, len, sr);
    this.brownBuffer = this.ctx.createBuffer(1, len, sr);
    const w = this.whiteBuffer.getChannelData(0);
    const b = this.brownBuffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const r = Math.random() * 2 - 1;
      w[i] = r;
      b[i] = (last + 0.035 * r) / 1.035;
      last = b[i];
      b[i] *= 3.4;
    }
  }

  _createOutdoorIR(duration = 2.2, decay = 2.8) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * duration);
    const ir = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const env = Math.pow(1 - i / len, decay);
        const noise = (Math.random() * 2 - 1) * env;
        lp = lp * 0.72 + noise * 0.28;
        data[i] = lp;
      }
    }
    return ir;
  }

  _makeDistortionCurve(amount) {
    const n = 256;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = ((3 + amount) * x * 20 * (Math.PI / 180)) / (Math.PI + amount * Math.abs(x));
    }
    return curve;
  }

  _subDrop(bus, f0 = 95, f1 = 24, dur = 0.6, gain = 0.65, delay = 0) {
    const t = this.ctx.currentTime + bus.distDelay + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(15, f1), t + dur);

    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    osc.connect(g);
    g.connect(bus.input);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  _tone(bus, { type = 'sine', f0 = 300, f1 = 100, dur = 0.2, gain = 0.3, delay = 0 }) {
    const t = this.ctx.currentTime + bus.distDelay + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(1, f0), t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);

    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + Math.min(0.01, dur * 0.1));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    osc.connect(g);
    g.connect(bus.input);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  _noise(bus, {
    brown = false, filter = 'lowpass', f0 = 1400, f1 = 150,
    q = 1, dur = 0.35, gain = 0.4, delay = 0, attack = 0.004, distort = false
  }) {
    const t = this.ctx.currentTime + bus.distDelay + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = brown ? this.brownBuffer : this.whiteBuffer;
    src.loop = true;

    const flt = this.ctx.createBiquadFilter();
    flt.type = filter;
    flt.Q.value = q;
    flt.frequency.setValueAtTime(Math.max(20, f0), t);
    flt.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    src.connect(flt);
    if (distort) {
      const shaper = this.ctx.createWaveShaper();
      shaper.curve = this.distCurve;
      flt.connect(shaper);
      shaper.connect(g);
    } else {
      flt.connect(g);
    }
    g.connect(bus.input);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.02);
  }

  _fmMetal(bus, { carrier = 420, ratio = 2.76, modDepth = 650, dur = 0.3, gain = 0.3, delay = 0 }) {
    const t = this.ctx.currentTime + bus.distDelay + delay;
    const car = this.ctx.createOscillator();
    const mod = this.ctx.createOscillator();
    const modGain = this.ctx.createGain();
    const g = this.ctx.createGain();

    car.frequency.value = carrier;
    mod.frequency.value = carrier * ratio;
    modGain.gain.setValueAtTime(modDepth, t);
    modGain.gain.exponentialRampToValueAtTime(10, t + dur);

    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    mod.connect(modGain);
    modGain.connect(car.frequency);
    car.connect(g);
    g.connect(bus.input);

    car.start(t); mod.start(t);
    car.stop(t + dur + 0.02); mod.stop(t + dur + 0.02);
  }

  _duck(dur = 0.1, delay = 0) {
    if (this.muted) return;
    const t = this.ctx.currentTime + delay;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(0.0001, t);
    this.master.gain.setValueAtTime(this.volume, t + dur);
  }

  // --- Continuous Loop Helpers ---

  // Velocity-linked projectile whistle (update with projectile.velocity.y)
  createWhistle() {
    if (this.muted) return { update: () => {}, stop: () => {} };
    this.init();
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = 500;
    g.gain.value = 0.0001;
    osc.connect(g);
    g.connect(this.master);
    osc.start();

    let stopped = false;
    const handle = {
      update: (vy) => {
        if (stopped || this.muted) return;
        const speed = Math.abs(vy);
        const targetGain = Math.min(0.08, speed * 0.0035);
        const targetFreq = Math.max(180, Math.min(1100, 480 + vy * 14));
        const t = this.ctx.currentTime;
        g.gain.setTargetAtTime(targetGain, t, 0.04);
        osc.frequency.setTargetAtTime(targetFreq, t, 0.04);
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        this._activeLoops.delete(handle);
        const t = this.ctx.currentTime;
        g.gain.setTargetAtTime(0.0001, t, 0.03);
        osc.stop(t + 0.1);
      }
    };
    this._activeLoops.add(handle);
    return handle;
  }

  // Ground-rolling rumble for the Roller weapon
  startRollerLoop() {
    if (this.muted) return { setSpeed: () => {}, stop: () => {} };
    this.init();
    const src = this.ctx.createBufferSource();
    src.buffer = this.samples.gravelSlide || this.brownBuffer;
    src.loop = true;

    const flt = this.ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.value = 280;

    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfo.frequency.value = 10;
    lfoGain.gain.value = 0.1;

    const g = this.ctx.createGain();
    g.gain.value = 0.25;

    lfo.connect(lfoGain);
    lfoGain.connect(g.gain);
    src.connect(flt);
    flt.connect(g);
    g.connect(this.master);

    src.start();
    lfo.start();

    let stopped = false;
    const handle = {
      setSpeed: (speed) => {
        if (stopped) return;
        const t = this.ctx.currentTime;
        lfo.frequency.setTargetAtTime(Math.max(4, Math.min(22, speed * 1.5)), t, 0.05);
        flt.frequency.setTargetAtTime(Math.max(150, Math.min(700, 180 + speed * 25)), t, 0.05);
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        this._activeLoops.delete(handle);
        const t = this.ctx.currentTime;
        g.gain.setTargetAtTime(0.0001, t, 0.03);
        src.stop(t + 0.08);
        lfo.stop(t + 0.08);
      }
    };
    this._activeLoops.add(handle);
    return handle;
  }

  // Nuclear flight siren: tier = 'baby' | 'tactical' | 'thermo' | 'neutron'
  startNukeSiren(tier = 'tactical') {
    if (this.muted) return { stop: () => {} };
    this.init();

    const presets = {
      baby:     { f0: 460, f1: 780, ramp: 0.6, gain: 0.16, rev: 0.45, rate: 1.35, dual: false },
      tactical: { f0: 300, f1: 660, ramp: 1.6, gain: 0.22, rev: 0.65, rate: 1.00, dual: false },
      thermo:   { f0: 210, f1: 500, ramp: 2.4, gain: 0.28, rev: 0.85, rate: 0.78, dual: false },
      neutron:  { f0: 220, f1: 520, ramp: 2.2, gain: 0.30, rev: 0.90, rate: 0.72, dual: true  }
    };
    const cfg = presets[tier] || presets.tactical;

    const bus = this._createBus(null, cfg.rev);
    const t = this.ctx.currentTime;
    const masterG = this.ctx.createGain();
    masterG.gain.setValueAtTime(0.0001, t);
    masterG.gain.linearRampToValueAtTime(cfg.gain, t + 0.12);
    masterG.connect(bus.input);

    let stopped = false;

    if (this.samples.nukeSiren) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.samples.nukeSiren;
      src.loop = true;
      src.playbackRate.value = cfg.rate;
      src.connect(masterG);
      src.start(t);

      let src2 = null;
      if (cfg.dual) {
        src2 = this.ctx.createBufferSource();
        src2.buffer = this.samples.nukeSiren;
        src2.loop = true;
        src2.playbackRate.value = cfg.rate * 1.414;
        src2.connect(masterG);
        src2.start(t);
      }

      const handle = {
        stop: () => {
          if (stopped) return;
          stopped = true;
          this._activeLoops.delete(handle);
          const now = this.ctx.currentTime;
          masterG.gain.cancelScheduledValues(now);
          masterG.gain.setTargetAtTime(0.0001, now, 0.025);
          src.stop(now + 0.09);
          if (src2) src2.stop(now + 0.09);
        }
      };
      this._activeLoops.add(handle);
      return handle;
    }

    // Procedural mechanical rotor horn fallback
    const hornFilter = this.ctx.createBiquadFilter();
    hornFilter.type = 'bandpass';
    hornFilter.frequency.setValueAtTime(cfg.f0 * 1.6, t);
    hornFilter.frequency.exponentialRampToValueAtTime(cfg.f1 * 1.6, t + cfg.ramp);
    hornFilter.Q.value = 2.2;
    hornFilter.connect(masterG);

    const oscs = [];
    const ratios = cfg.dual ? [1, 1.006, 1.414] : [1, 1.006];
    ratios.forEach((r, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = idx === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(cfg.f0 * r, t);
      osc.frequency.exponentialRampToValueAtTime(cfg.f1 * r, t + cfg.ramp);
      osc.connect(hornFilter);
      osc.start(t);
      oscs.push(osc);
    });

    const lfo = this.ctx.createOscillator();
    const lfoG = this.ctx.createGain();
    lfo.frequency.value = 7.5;
    lfoG.gain.value = cfg.gain * 0.12;
    lfo.connect(lfoG);
    lfoG.connect(masterG.gain);
    lfo.start(t);

    const handle = {
      stop: () => {
        if (stopped) return;
        stopped = true;
        this._activeLoops.delete(handle);
        const now = this.ctx.currentTime;
        masterG.gain.cancelScheduledValues(now);
        masterG.gain.setTargetAtTime(0.0001, now, 0.025);
        oscs.forEach(o => o.stop(now + 0.09));
        lfo.stop(now + 0.09);
      }
    };
    this._activeLoops.add(handle);
    return handle;
  }

  // --- Public Trigger API ---

  play(weapon, phase = 'impact', { pos = null, meta = 1 } = {}) {
    if (this.muted) return;
    this.init();
    const fn = this.weapons[weapon]?.[phase];
    if (fn) fn.call(this, pos, meta);
  }

  // --- All 18 Weapons ---

  weapons = {
    basicMissile: {
      launch(pos) {
        const bus = this._createBus(pos, 0.25);
        this._playSample('cannon', { bus, rate: 1.05, gain: 0.75,
          fallback: () => { this._subDrop(bus, 160, 45, 0.16, 0.45); this._noise(bus, { brown: true, f0: 900, f1: 120, dur: 0.18, gain: 0.45 }); }
        });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.35);
        this._subDrop(bus, 120, 32, 0.3, 0.45);
        this._playSample('blastCrack', { bus, rate: 1.0, gain: 0.8,
          fallback: () => this._noise(bus, { f0: 2000, f1: 160, dur: 0.35, gain: 0.55 })
        });
      }
    },

    dirtBomb: {
      launch(pos) {
        const bus = this._createBus(pos, 0.2);
        this._playSample('cannon', { bus, rate: 0.78, gain: 0.65, filter: { type: 'lowpass', freq: 500 },
          fallback: () => this._subDrop(bus, 120, 42, 0.2, 0.5)
        });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.25);
        this._subDrop(bus, 85, 30, 0.28, 0.55);
        this._playSample('dirtHit', { bus, rate: 1.0, gain: 0.9,
          fallback: () => this._noise(bus, { brown: true, f0: 450, f1: 90, dur: 0.35, gain: 0.6 })
        });
        this._playSample('gravelSlide', { bus, rate: 1.05, gain: 0.65, delay: 0.08, dur: 0.9,
          fallback: () => this._noise(bus, { brown: true, f0: 700, f1: 140, dur: 0.6, gain: 0.35, delay: 0.1 })
        });
      }
    },

    bouncer: {
      launch(pos) {
        const bus = this._createBus(pos, 0.2);
        this._playSample('cannon', { bus, rate: 1.3, gain: 0.55,
          fallback: () => this._subDrop(bus, 200, 70, 0.12, 0.35)
        });
        this._fmMetal(bus, { carrier: 380, ratio: 1.414, modDepth: 300, dur: 0.14, gain: 0.18 });
      },
      special(pos, bounce = 1) {
        const bus = this._createBus(pos, 0.25);
        const rate = 0.95 + (bounce - 1) * 0.16;
        this._playSample('metalClang', { bus, rate, gain: 0.75,
          fallback: () => this._fmMetal(bus, { carrier: 340 * rate, ratio: 2.32, modDepth: 550, dur: 0.22, gain: 0.35 })
        });
        this._tone(bus, { type: 'sine', f0: 190 * rate, f1: 420 * rate, dur: 0.09, gain: 0.18 });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.35);
        this._subDrop(bus, 130, 36, 0.3, 0.48);
        this._playSample('blastCrack', { bus, rate: 1.1, gain: 0.8,
          fallback: () => this._noise(bus, { f0: 2200, f1: 180, dur: 0.35, gain: 0.5 })
        });
      }
    },

    babyNuke: {
      launch(pos) {
        const bus = this._createBus(pos, 0.3);
        this._playSample('cannon', { bus, rate: 0.85, gain: 0.85,
          fallback: () => this._subDrop(bus, 140, 38, 0.22, 0.55)
        });
        this._noise(bus, { filter: 'highpass', f0: 4500, f1: 4000, dur: 0.012, gain: 0.22, delay: 0.14 });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.5);
        this._duck(0.08, bus.distDelay);
        this._subDrop(bus, 90, 24, 0.85, 0.75, 0.08);
        this._playSample('blastCrack', { bus, rate: 0.82, gain: 0.9, delay: 0.08,
          fallback: () => this._noise(bus, { f0: 3500, f1: 120, dur: 0.8, gain: 0.65, delay: 0.08, distort: true })
        });
        this._playSample('blastDeep', { bus, rate: 1.15, gain: 0.75, delay: 0.1, dur: 1.4 });
      }
    },

    roller: {
      launch(pos) {
        const bus = this._createBus(pos, 0.2);
        this._playSample('metalClang', { bus, rate: 0.72, gain: 0.55,
          fallback: () => this._fmMetal(bus, { carrier: 210, ratio: 1.73, modDepth: 350, dur: 0.15, gain: 0.28 })
        });
        this._subDrop(bus, 110, 45, 0.14, 0.4);
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.35);
        this._subDrop(bus, 100, 28, 0.4, 0.55);
        this._playSample('blastDeep', { bus, rate: 1.25, gain: 0.8, dur: 0.9,
          fallback: () => this._noise(bus, { brown: true, f0: 750, f1: 85, dur: 0.5, gain: 0.55 })
        });
      }
    },

    megaDirtBomb: {
      launch(pos) {
        const bus = this._createBus(pos, 0.25);
        this._playSample('cannon', { bus, rate: 0.62, gain: 0.85, filter: { type: 'lowpass', freq: 420 },
          fallback: () => this._subDrop(bus, 90, 28, 0.28, 0.6)
        });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.35);
        this._subDrop(bus, 70, 22, 0.65, 0.75);
        this._playSample('dirtHit', { bus, rate: 0.72, gain: 1.0,
          fallback: () => this._noise(bus, { brown: true, f0: 380, f1: 60, dur: 0.8, gain: 0.7 })
        });
        this._playSample('gravelSlide', { bus, rate: 0.78, gain: 0.85, delay: 0.1, dur: 1.8,
          fallback: () => this._noise(bus, { brown: true, f0: 550, f1: 90, dur: 1.4, gain: 0.5, delay: 0.12 })
        });
      }
    },

    napalm: {
      launch(pos) {
        const bus = this._createBus(pos, 0.25);
        this._playSample('fireWhoosh', { bus, rate: 1.2, gain: 0.7, dur: 0.4,
          fallback: () => this._noise(bus, { filter: 'bandpass', f0: 1000, f1: 2400, dur: 0.28, gain: 0.4 })
        });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.35);
        this._playSample('fireWhoosh', { bus, rate: 0.85, gain: 0.9,
          fallback: () => this._noise(bus, { filter: 'bandpass', f0: 800, f1: 1800, dur: 0.6, gain: 0.55 })
        });
        this._playSample('fireCrackle', { bus, rate: 1.0, gain: 0.75, delay: 0.1, dur: 2.0,
          fallback: () => this._noise(bus, { filter: 'highpass', f0: 2400, f1: 1600, dur: 1.6, gain: 0.28, delay: 0.1 })
        });
      }
    },

    tacticalNuke: {
      launch(pos) {
        const bus = this._createBus(pos, 0.35);
        this._playSample('cannon', { bus, rate: 0.68, gain: 0.95,
          fallback: () => this._subDrop(bus, 120, 32, 0.28, 0.65)
        });
        this._playSample('metalClang', { bus, rate: 0.65, gain: 0.35, delay: 0.05 });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.6);
        this._duck(0.1, bus.distDelay);
        this._subDrop(bus, 75, 20, 1.5, 0.85, 0.1);
        this._playSample('blastCrack', { bus, rate: 0.75, gain: 0.95, delay: 0.1,
          fallback: () => this._noise(bus, { f0: 4500, f1: 200, dur: 0.3, gain: 0.75, delay: 0.1, distort: true })
        });
        this._playSample('blastDeep', { bus, rate: 0.88, gain: 0.95, delay: 0.12,
          fallback: () => this._noise(bus, { brown: true, f0: 1100, f1: 65, dur: 2.0, gain: 0.7, delay: 0.12, distort: true })
        });
      }
    },

    leapFrog: {
      launch(pos) {
        const bus = this._createBus(pos, 0.25);
        this._playSample('cannon', { bus, rate: 1.15, gain: 0.7,
          fallback: () => this._subDrop(bus, 180, 55, 0.15, 0.4)
        });
      },
      special(pos, hop = 1) {
        const bus = this._createBus(pos, 0.3);
        this._playSample('blastCrack', { bus, rate: 1.15 + hop * 0.08, gain: 0.7, dur: 0.45,
          fallback: () => this._noise(bus, { f0: 1800, f1: 220, dur: 0.25, gain: 0.45 })
        });
        this._playSample('fireWhoosh', { bus, rate: 1.35, gain: 0.45, delay: 0.04, dur: 0.25 });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.4);
        this._subDrop(bus, 110, 28, 0.45, 0.6);
        this._playSample('blastCrack', { bus, rate: 0.9, gain: 0.85,
          fallback: () => this._noise(bus, { f0: 2200, f1: 120, dur: 0.55, gain: 0.6 })
        });
      }
    },

    fissureCharge: {
      launch(pos) {
        const bus = this._createBus(pos, 0.25);
        this._playSample('cannon', { bus, rate: 0.75, gain: 0.8,
          fallback: () => this._subDrop(bus, 130, 38, 0.2, 0.5)
        });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.45);
        this._playSample('metalClang', { bus, rate: 0.85, gain: 0.65,
          fallback: () => this._fmMetal(bus, { carrier: 300, ratio: 2.1, modDepth: 480, dur: 0.15, gain: 0.32 })
        });
        this._subDrop(bus, 85, 22, 1.2, 0.75, 0.08);
        this._playSample('rockCrack', { bus, rate: 0.82, gain: 0.95, delay: 0.08,
          fallback: () => this._noise(bus, { brown: true, f0: 1600, f1: 70, dur: 1.1, gain: 0.65, delay: 0.08, distort: true })
        });
        this._playSample('gravelSlide', { bus, rate: 0.85, gain: 0.7, delay: 0.22, dur: 1.4 });
      }
    },

    mirv: {
      launch(pos) {
        const bus = this._createBus(pos, 0.3);
        this._playSample('fireWhoosh', { bus, rate: 1.05, gain: 0.75, dur: 0.55,
          fallback: () => this._noise(bus, { filter: 'bandpass', f0: 900, f1: 2200, dur: 0.35, gain: 0.45 })
        });
      },
      special(pos) {
        const bus = this._createBus(pos, 0.3);
        for (let i = 0; i < 3; i++) {
          this._fmMetal(bus, { carrier: 520 + i * 70, ratio: 1.9, modDepth: 320, dur: 0.07, gain: 0.25, delay: i * 0.045 });
          this._noise(bus, { filter: 'highpass', f0: 2000, f1: 900, dur: 0.06, gain: 0.25, delay: i * 0.045 });
        }
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.35);
        this._subDrop(bus, 125, 34, 0.28, 0.48);
        this._playSample('blastCrack', { bus, rate: 1.08, gain: 0.75,
          fallback: () => this._noise(bus, { f0: 2000, f1: 180, dur: 0.3, gain: 0.5 })
        });
      }
    },

    orbitalMaser: {
      launch(pos) {
        const bus = this._createBus(pos, 0.2);
        this._tone(bus, { type: 'sine', f0: 420, f1: 170, dur: 0.1, gain: 0.28 });
        this._noise(bus, { filter: 'bandpass', f0: 1400, f1: 600, dur: 0.08, gain: 0.18 });
      },
      special(pos) {
        const bus = this._createBus(pos, 0.35);
        for (let i = 0; i < 3; i++) {
          this._tone(bus, { type: 'sine', f0: 1320, f1: 1320, dur: 0.06, gain: 0.22, delay: i * 0.12 });
        }
        this._tone(bus, { type: 'sawtooth', f0: 1900, f1: 210, dur: 0.48, gain: 0.2, delay: 0.38 });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.55);
        const t = this.ctx.currentTime + bus.distDelay;
        const osc1 = this.ctx.createOscillator();
        const osc2 = this.ctx.createOscillator();
        const lfo = this.ctx.createOscillator();
        const lfoGain = this.ctx.createGain();
        const g = this.ctx.createGain();

        osc1.type = 'sawtooth'; osc2.type = 'triangle';
        osc1.frequency.value = 105; osc2.frequency.value = 315;
        lfo.frequency.value = 26; lfoGain.gain.value = 16;

        lfo.connect(lfoGain);
        lfoGain.connect(osc1.frequency);
        lfoGain.connect(osc2.frequency);

        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.32, t + 0.06);
        g.gain.setValueAtTime(0.32, t + 0.95);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 1.45);

        osc1.connect(g); osc2.connect(g); g.connect(bus.input);
        osc1.start(t); osc2.start(t); lfo.start(t);
        osc1.stop(t + 1.5); osc2.stop(t + 1.5); lfo.stop(t + 1.5);

        this._playSample('fireCrackle', { bus, rate: 1.25, gain: 0.65, dur: 1.4,
          fallback: () => this._noise(bus, { filter: 'highpass', f0: 2600, f1: 1200, dur: 1.3, gain: 0.25 })
        });
      }
    },

    homingMissile: {
      launch(pos) {
        const bus = this._createBus(pos, 0.25);
        this._playSample('fireWhoosh', { bus, rate: 1.3, gain: 0.7, dur: 0.4,
          fallback: () => this._noise(bus, { filter: 'bandpass', f0: 1400, f1: 2800, dur: 0.3, gain: 0.4 })
        });
      },
      special(pos) {
        const bus = this._createBus(pos, 0.2);
        this._tone(bus, { type: 'sine', f0: 1100, f1: 1650, dur: 0.055, gain: 0.22 });
        this._tone(bus, { type: 'sine', f0: 1100, f1: 1650, dur: 0.055, gain: 0.22, delay: 0.085 });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.35);
        this._subDrop(bus, 130, 35, 0.28, 0.5);
        this._playSample('blastCrack', { bus, rate: 1.15, gain: 0.85,
          fallback: () => this._noise(bus, { f0: 2600, f1: 200, dur: 0.32, gain: 0.55 })
        });
      }
    },

    railgun: {
      launch(pos) {
        const bus = this._createBus(pos, 0.45);
        this._tone(bus, { type: 'sawtooth', f0: 300, f1: 2800, dur: 0.15, gain: 0.18 });
        this._noise(bus, { f0: 7000, f1: 450, dur: 0.16, gain: 0.7, delay: 0.15, attack: 0.001, distort: true });
        this._playSample('blastCrack', { bus, rate: 1.45, gain: 0.75, delay: 0.15, dur: 0.35 });
        this._playSample('metalClang', { bus, rate: 1.35, gain: 0.5, delay: 0.15,
          fallback: () => this._fmMetal(bus, { carrier: 920, ratio: 2.76, modDepth: 900, dur: 0.28, gain: 0.25, delay: 0.15 })
        });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.4);
        this._subDrop(bus, 120, 30, 0.3, 0.6);
        this._playSample('metalClang', { bus, rate: 0.9, gain: 0.8,
          fallback: () => this._fmMetal(bus, { carrier: 640, ratio: 2.41, modDepth: 750, dur: 0.35, gain: 0.35 })
        });
        this._playSample('rockCrack', { bus, rate: 1.25, gain: 0.7, dur: 0.5 });
      }
    },

    kineticRods: {
      launch(pos) {
        const bus = this._createBus(pos, 0.2);
        this._tone(bus, { type: 'sine', f0: 360, f1: 150, dur: 0.1, gain: 0.25 });
      },
      special(pos) {
        const bus = this._createBus(pos, 0.45);
        this._tone(bus, { type: 'sine', f0: 1760, f1: 1760, dur: 0.1, gain: 0.22 });
        this._noise(bus, { filter: 'bandpass', f0: 4200, f1: 360, q: 2.2, dur: 0.6, gain: 0.55, delay: 0.35 });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.6);
        this._duck(0.09, bus.distDelay);
        this._subDrop(bus, 80, 18, 1.3, 0.9, 0.09);
        this._playSample('rockCrack', { bus, rate: 0.68, gain: 0.95, delay: 0.09 });
        this._playSample('blastDeep', { bus, rate: 0.78, gain: 0.9, delay: 0.1, filter: { type: 'lowpass', freq: 650 },
          fallback: () => this._noise(bus, { brown: true, f0: 450, f1: 50, dur: 1.4, gain: 0.8, delay: 0.09, distort: true })
        });
      }
    },

    singularity: {
      launch(pos) {
        const bus = this._createBus(pos, 0.35);
        this._noise(bus, { filter: 'bandpass', f0: 220, f1: 1600, dur: 0.32, gain: 0.35, attack: 0.28 });
        this._tone(bus, { type: 'sine', f0: 70, f1: 240, dur: 0.32, gain: 0.28 });
      },
      special(pos) {
        const bus = this._createBus(pos, 0.5);
        this._tone(bus, { type: 'sine', f0: 50, f1: 260, dur: 1.25, gain: 0.45 });
        this._tone(bus, { type: 'triangle', f0: 103, f1: 510, dur: 1.25, gain: 0.2 });
        this._noise(bus, { filter: 'bandpass', f0: 180, f1: 1500, q: 4.5, dur: 1.25, gain: 0.45, attack: 1.05 });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.65);
        this._duck(0.14, bus.distDelay);
        this._subDrop(bus, 180, 20, 1.0, 0.85, 0.14);
        this._playSample('blastDeep', { bus, rate: 0.72, gain: 0.9, delay: 0.14,
          fallback: () => this._noise(bus, { f0: 3000, f1: 80, dur: 1.0, gain: 0.7, delay: 0.14, distort: true })
        });
      }
    },

    thermonuclear: {
      launch(pos) {
        const bus = this._createBus(pos, 0.4);
        this._playSample('cannon', { bus, rate: 0.55, gain: 1.0,
          fallback: () => this._subDrop(bus, 95, 26, 0.35, 0.7)
        });
        this._tone(bus, { type: 'sawtooth', f0: 640, f1: 420, dur: 0.24, gain: 0.15, delay: 0.2 });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.75);
        this._duck(0.14, bus.distDelay);
        this._subDrop(bus, 65, 16, 2.5, 0.95, 0.15);
        this._playSample('blastCrack', { bus, rate: 0.65, gain: 1.0, delay: 0.14 });
        this._playSample('blastDeep', { bus, rate: 0.7, gain: 1.0, delay: 0.16,
          fallback: () => this._noise(bus, { brown: true, f0: 1500, f1: 50, dur: 3.0, gain: 0.8, delay: 0.16, distort: true })
        });
      }
    },

    neutronBomb: {
      launch(pos) {
        const bus = this._createBus(pos, 0.4);
        this._playSample('metalClang', { bus, rate: 0.55, gain: 0.7,
          fallback: () => this._fmMetal(bus, { carrier: 180, ratio: 1.6, modDepth: 300, dur: 0.25, gain: 0.35 })
        });
        this._playSample('fireWhoosh', { bus, rate: 0.65, gain: 0.85, delay: 0.1,
          fallback: () => this._noise(bus, { brown: true, f0: 600, f1: 120, dur: 0.6, gain: 0.55, delay: 0.1 })
        });
      },
      impact(pos) {
        const bus = this._createBus(pos, 0.8);
        this._duck(0.16, bus.distDelay);

        this._subDrop(bus, 60, 15, 2.8, 0.95, 0.17);
        this._playSample('blastCrack', { bus, rate: 0.6, gain: 1.0, delay: 0.16 });
        this._playSample('blastDeep', { bus, rate: 0.65, gain: 1.0, delay: 0.18,
          fallback: () => this._noise(bus, { brown: true, f0: 1600, f1: 45, dur: 3.2, gain: 0.8, delay: 0.18, distort: true })
        });

        // Map-wide shield-shatter ping + Geiger radiation decay
        const globalBus = this._createBus(null, 0.5);
        this._fmMetal(globalBus, { carrier: 3200, ratio: 1.414, modDepth: 1100, dur: 1.0, gain: 0.22, delay: 0.45 });

        let clickTime = 0.55;
        for (let i = 0; i < 36; i++) {
          this._noise(globalBus, {
            filter: 'highpass', f0: 4200, f1: 3000,
            dur: 0.007, gain: Math.max(0.05, 0.28 - i * 0.006),
            delay: clickTime, attack: 0.001
          });
          clickTime += 0.025 + Math.random() * (0.04 + i * 0.006);
        }
      }
    }
  };
}

window.HybridTankSFX = HybridTankSFX;

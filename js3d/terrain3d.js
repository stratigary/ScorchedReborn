'use strict';
/* ===== 3D deformable heightfield =====
 * h[j * VERTS3D + i] is the ground height (y-up) at world (i*CELL3D, j*CELL3D).
 * floor[] is the indestructible minimum (bedrock, or tower tops in challenges).
 * Every edit records a dirty rectangle so the renderer can patch just that
 * part of the mesh, and so landslide relaxation only scans active regions.
 */

/* ---- the landscape beyond the arena ---- */
const OUTER_STEP3D = 12;          // vertex spacing along the arena edge
const OUTER_GROWTH3D = 1.13;      // each ring outward is this much wider
const OUTER_EXTENT3D = 14000;     // how far the world runs past the arena
const OUTER_BLEND3D = 520;        // distance over which the arena rim blends into the far land

/* ---- destructible scenery ---- */
const SCENERY_KINDS3D = ['pine', 'oak', 'rock', 'cactus', 'deadtree', 'crystal', 'pylon', 'barrel', 'fungus', 'ruin'];
// unscaled height and footprint radius of each kind
const SCENERY_DIMS3D = {
  pine: [36, 7], oak: [30, 9], rock: [9, 8], cactus: [26, 5], deadtree: [26, 6],
  crystal: [22, 6], pylon: [46, 5], barrel: [9, 4], fungus: [24, 9], ruin: [20, 12],
};
const SCENERY_FELLED3D = 1.5;   // tilt (radians) of something lying flat
const SCENERY_TREES3D = new Set(['pine', 'oak', 'cactus', 'deadtree', 'fungus', 'pylon']);
const SCENERY_SETS3D = {
  hills:   [['pine', 0.42], ['oak', 0.36], ['rock', 0.16], ['ruin', 0.06]],
  alpine:  [['pine', 0.72], ['rock', 0.28]],
  canyon:  [['cactus', 0.46], ['rock', 0.38], ['deadtree', 0.16]],
  volcano: [['deadtree', 0.42], ['crystal', 0.26], ['rock', 0.32]],
  matrix:  [['pylon', 0.55], ['crystal', 0.45]],
  toxic:   [['fungus', 0.4], ['deadtree', 0.28], ['barrel', 0.32]],
};
const SCENERY_COUNT3D = { hills: 230, alpine: 200, canyon: 150, volcano: 140, matrix: 120, toxic: 170 };

class Terrain3D {
  constructor(seed) {
    this.seed = seed === undefined ? Math.floor(Math.random() * 1e9) : seed;
    const n = VERTS3D * VERTS3D;
    this.h = new Float32Array(n);
    this.soot = new Float32Array(n);
    this.floor = new Float32Array(n).fill(BEDROCK3D);
    this.ice = new Uint8Array(n);   // Glacier Bomb: frozen samples are slick and blast-proof
    this.version = 0;          // bumps on every edit (renderer / minimap cache key)
    this.dirtyRect = null;     // {i0,j0,i1,j1} pending for the renderer
    this._relaxRect = null;    // region where landslides may still be active
    this._relaxAcc = 0;
    this.style = null;
    this.outer = null;         // far landscape grid (see setStyle)
    this.scenery = [];         // trees, rocks, ruins... inside the arena
    this.sceneryVersion = 0;
    this.crushed = [];          // [item, destroyed?] pushed over by tanks, drained by the game
    this.generate();
  }

  /* ---------- generation: diamond-square on the 257x257 grid ---------- */

  generate() {
    const rng = Utils.mulberry32(this.seed);
    const N = VERTS3D, S = GRID3D;
    const h = this.h;
    const at = (i, j) => h[j * N + i];
    const set = (i, j, v) => { h[j * N + i] = v; };
    const base = 210;
    set(0, 0, base + (rng() - 0.5) * 160);
    set(S, 0, base + (rng() - 0.5) * 160);
    set(0, S, base + (rng() - 0.5) * 160);
    set(S, S, base + (rng() - 0.5) * 160);
    let step = S, amp = 300;
    while (step > 1) {
      const half = step / 2;
      // diamond
      for (let j = half; j < S; j += step) {
        for (let i = half; i < S; i += step) {
          const avg = (at(i - half, j - half) + at(i + half, j - half) + at(i - half, j + half) + at(i + half, j + half)) / 4;
          set(i, j, avg + (rng() - 0.5) * amp);
        }
      }
      // square
      for (let j = 0; j <= S; j += half) {
        for (let i = (j / half) % 2 === 0 ? half : 0; i <= S; i += step) {
          let sum = 0, cnt = 0;
          if (i - half >= 0) { sum += at(i - half, j); cnt++; }
          if (i + half <= S) { sum += at(i + half, j); cnt++; }
          if (j - half >= 0) { sum += at(i, j - half); cnt++; }
          if (j + half <= S) { sum += at(i, j + half); cnt++; }
          set(i, j, sum / cnt + (rng() - 0.5) * amp);
        }
      }
      step = half;
      amp *= 0.52;
    }
    // light smoothing pass so the surface reads as rolling hills, not static
    const tmp = new Float32Array(h);
    for (let j = 1; j < S; j++) {
      for (let i = 1; i < S; i++) {
        const k = j * N + i;
        tmp[k] = (h[k] * 4 + h[k - 1] + h[k + 1] + h[k - N] + h[k + N]) / 8;
      }
    }
    // normalize into a playable band, gently lowering the rim
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < tmp.length; k++) { if (tmp[k] < lo) lo = tmp[k]; if (tmp[k] > hi) hi = tmp[k]; }
    const span = Math.max(1, hi - lo);
    for (let j = 0; j <= S; j++) {
      for (let i = 0; i <= S; i++) {
        const k = j * N + i;
        const t = (tmp[k] - lo) / span;
        const ex = Math.min(i, S - i, j, S - j) / S; // 0 at edge, 0.5 at centre
        const rim = Utils.smoothstep(Utils.clamp(ex / 0.12, 0, 1));
        h[k] = 70 + Math.pow(t, 1.15) * 300 * (0.55 + 0.45 * rim);
      }
    }
    this.soot.fill(0);
    this._markDirty(0, 0, S, S);
    this._relaxRect = null; // freshly generated ground is already stable
  }

  /** Raise indestructible towers for the Wind Storm challenge. */
  generateStructures(challengeType) {
    if (challengeType !== 'windstorm') return;
    const N = VERTS3D;
    const tower = (cx, cz, half, top) => {
      const i0 = Math.max(0, Math.floor((cx - half) / CELL3D)), i1 = Math.min(GRID3D, Math.ceil((cx + half) / CELL3D));
      const j0 = Math.max(0, Math.floor((cz - half) / CELL3D)), j1 = Math.min(GRID3D, Math.ceil((cz + half) / CELL3D));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const k = j * N + i;
          this.floor[k] = top;
          this.h[k] = Math.max(this.h[k], top);
          this.soot[k] = 0;
        }
      }
      this._markDirty(i0, j0, i1, j1);
    };
    const c = MAP3D / 2;
    tower(c - 300, c - 60, 54, 470);
    tower(c + 300, c + 60, 54, 470);
    tower(c - 40, c + 320, 42, 430);
    tower(c + 40, c - 320, 42, 430);
  }

  /* ---------- sampling ---------- */

  inBounds(x, z) { return x >= 0 && z >= 0 && x <= MAP3D && z <= MAP3D; }

  /** Bilinear ground height at a world position (clamped to the map). */
  heightAt(x, z) {
    const fx = Utils.clamp(x / CELL3D, 0, GRID3D - 1e-4);
    const fz = Utils.clamp(z / CELL3D, 0, GRID3D - 1e-4);
    const i = fx | 0, j = fz | 0;
    const tx = fx - i, tz = fz - j;
    const N = VERTS3D, k = j * N + i, h = this.h;
    const a = h[k] + (h[k + 1] - h[k]) * tx;
    const b = h[k + N] + (h[k + N + 1] - h[k + N]) * tx;
    return a + (b - a) * tz;
  }

  /** Ground gradient (dh/dx, dh/dz) over a small footprint. */
  gradientAt(x, z, e = 4) {
    return {
      x: (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e),
      z: (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e),
    };
  }

  /** Unit surface normal pointing out of the ground. */
  normalAt(x, z) {
    const g = this.gradientAt(x, z);
    const len = Math.sqrt(g.x * g.x + 1 + g.z * g.z);
    return { x: -g.x / len, y: 1 / len, z: -g.z / len };
  }

  isSolid(x, y, z) {
    if (!this.inBounds(x, z)) return y <= Math.max(SEA3D, this.worldHeightAt(x, z));
    return y <= this.heightAt(x, z);
  }

  /* ---------- the landscape beyond the arena (never deforms) ----------
   * A separable grid whose columns match the arena edge (every 12 units)
   * and grow geometrically outward to ~14 km. Heights blend from the
   * arena's own rim into a themed far landscape, so the battlefield reads
   * as part of a much larger world. Shells that leave the arena hit it.
   */

  setStyle(style) {
    if (this.style === style && this.outer) return;
    this.style = style;
    this._buildOuter();
  }

  _buildOuter() {
    const inner = [];
    for (let x = 0; x <= MAP3D + 1e-6; x += OUTER_STEP3D) inner.push(x);
    const out = [];
    let step = OUTER_STEP3D, d = 0;
    while (d < OUTER_EXTENT3D) { step *= OUTER_GROWTH3D; d += step; out.push(d); }
    const all = out.map(v => -v).reverse().concat(inner, out.map(v => MAP3D + v));
    const G = all.length;
    const o = {
      xs: Float64Array.from(all), G,
      i0: out.length, i1: out.length + inner.length - 1,   // arena edge indices
      far: new Float32Array(G * G), dist: new Float32Array(G * G),
    };
    for (let j = 0; j < G; j++) {
      const z = o.xs[j];
      const dz = Math.max(0, -z, z - MAP3D);
      for (let i = 0; i < G; i++) {
        const x = o.xs[i];
        const dx = Math.max(0, -x, x - MAP3D);
        const k = j * G + i;
        const dd = Math.hypot(dx, dz);
        o.dist[k] = dd;
        o.far[k] = dd > 0 ? this.farHeight(x, z, dd) : 0;
      }
    }
    this.outer = o;
  }

  /** Themed far-landscape height at a world point `d` units outside the arena. */
  farHeight(x, z, d) {
    const s = (this.seed % 1000003) | 0;
    const c = MAP3D / 2;
    const N = Noise3D;
    const n = N.fbm(x * 0.0011, z * 0.0011, s, 5);
    const ridge = N.ridged(x * 0.00042, z * 0.00042, s + 7, 5);
    const ang = Math.atan2(z - c, x - c);
    // smooth function of direction: some sides become coast, others ranges
    const sector = N.fbm(Math.cos(ang) * 1.6 + 11, Math.sin(ang) * 1.6 + 11, s + 3, 3);
    const ramp = Utils.smoothstep(Utils.clamp(d / 2800, 0, 1));
    const near = Utils.smoothstep(Utils.clamp(d / 1000, 0, 1));
    const lowSide = Utils.smoothstep(Utils.clamp((0.5 - sector) / 0.14, 0, 1));
    let h;
    switch (this.style) {
      case 'alpine':
        h = 170 + n * 240 + Math.pow(ridge, 1.25) * 2300 * ramp;
        h = Utils.lerp(h, 30 + n * 90, lowSide * near * 0.8);   // frozen lake basins
        break;
      case 'canyon': {
        let v = 110 + n * 280 + ridge * 700 * ramp;
        const st = 120, t = v / st, f = t - Math.floor(t);
        v = Math.floor(t) * st + Utils.smoothstep(Utils.clamp((f - 0.72) / 0.28, 0, 1)) * st;   // mesas
        h = Utils.lerp(v, 25 + n * 40, lowSide * near * 0.9);   // dry basin
        break;
      }
      case 'volcano': {
        h = 40 + n * 230 + ridge * 650 * ramp;
        h = Utils.lerp(h, -90 + n * 120, lowSide * near);        // lava plains
        // one great volcano on the skyline
        const va = (s % 628) / 100;
        const vx = c + Math.cos(va) * 4200, vz = c + Math.sin(va) * 4200;
        const dv = Math.hypot(x - vx, z - vz);
        let cone = Math.pow(Math.max(0, 1 - dv / 2600), 1.35) * 2200;
        if (dv < 300) cone -= (1 - dv / 300) * 420;
        h = Math.max(h, cone);
        break;
      }
      case 'matrix':
        h = 70 + n * 260 + ridge * 900 * ramp;
        break;
      case 'toxic':
        h = 60 + n * 260 + ridge * 520 * ramp;
        h = Utils.lerp(h, -120 + n * 110, lowSide * near);       // sludge bay
        break;
      default:   // hills: forests and ranges on one side, a coastline on the other
        h = 120 + n * 260 + Math.pow(ridge, 1.4) * 1600 * ramp;
        h = Utils.lerp(h, -170 + n * 130, lowSide * near);
    }
    return h;
  }

  /** Height of outer-grid vertex (i, j) = flat index k, blending in the live arena rim. */
  outerVertexHeight(k, i, j) {
    const o = this.outer;
    const d = o.dist[k];
    const ex = Utils.clamp(o.xs[i], 0, MAP3D), ez = Utils.clamp(o.xs[j], 0, MAP3D);
    const e = this.heightAt(ex, ez);
    if (d <= 0) return e;
    const w = Utils.smoothstep(Utils.clamp(d / OUTER_BLEND3D, 0, 1));
    return e + (o.far[k] - e) * w;
  }

  _outerCell(v) {
    const xs = this.outer.xs;
    let lo = 0, hi = this.outer.G - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (xs[mid] <= v) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  /** Ground height anywhere in the world (arena or the land around it). */
  worldHeightAt(x, z) {
    if (this.inBounds(x, z)) return this.heightAt(x, z);
    const o = this.outer;
    if (!o) return SEA3D - 60;
    const xs = o.xs, G = o.G;
    if (x <= xs[0] || x >= xs[G - 1] || z <= xs[0] || z >= xs[G - 1]) return SEA3D - 200;
    const i = this._outerCell(x), j = this._outerCell(z);
    const tx = (x - xs[i]) / (xs[i + 1] - xs[i]), tz = (z - xs[j]) / (xs[j + 1] - xs[j]);
    const k = j * G + i;
    const a = this.outerVertexHeight(k, i, j), b = this.outerVertexHeight(k + 1, i + 1, j);
    const c = this.outerVertexHeight(k + G, i, j + 1), e = this.outerVertexHeight(k + G + 1, i + 1, j + 1);
    const top = a + (b - a) * tx, bot = c + (e - c) * tx;
    return top + (bot - top) * tz;
  }

  /* ---------- destructible scenery ---------- */

  generateScenery() {
    const style = this.style || 'hills';
    const set = SCENERY_SETS3D[style] || SCENERY_SETS3D.hills;
    const want = SCENERY_COUNT3D[style] || 160;
    const rng = Utils.mulberry32(this.seed + 911);
    const s = (this.seed % 1000003) | 0;
    const pick = () => {
      let r = rng();
      for (const [k, w] of set) { if ((r -= w) <= 0) return k; }
      return set[0][0];
    };
    this.scenery = [];
    let guard = want * 14;
    while (this.scenery.length < want && guard-- > 0) {
      const x = 40 + rng() * (MAP3D - 80), z = 40 + rng() * (MAP3D - 80);
      const kind = pick();
      // trees grow in groves, rocks and props are scattered
      if (SCENERY_TREES3D.has(kind) && Noise3D.fbm(x * 0.0045, z * 0.0045, s + 99, 3) < 0.5 && rng() < 0.85) continue;
      const nrm = this.normalAt(x, z);
      if (nrm.y < (kind === 'rock' ? 0.7 : 0.84)) continue;
      const y = this.heightAt(x, z);
      if (y < SEA3D + 20) continue;
      let crowded = false;
      for (const o of this.scenery) {
        const dx = o.x - x, dz = o.z - z;
        if (dx * dx + dz * dz < 196) { crowded = true; break; }
      }
      if (crowded) continue;
      this.scenery.push({
        k: kind, x, z, y, s: 0.75 + rng() * 0.6, r: rng() * TAU,
        st: 0, tx: 0, tz: 0, fire: 0,
      });
    }
    this.sceneryVersion++;
  }

  clearSceneryNear(x, z, r) {
    const before = this.scenery.length;
    this.scenery = this.scenery.filter(o => Math.hypot(o.x - x, o.z - z) > r + SCENERY_DIMS3D[o.k][1] * o.s);
    if (this.scenery.length !== before) this.sceneryVersion++;
  }

  /**
   * An explosion at (x,y,z) of radius r: close items are destroyed, the ring
   * around them is knocked over away from the blast. Returns what broke.
   */
  blastScenery(x, y, z, r) {
    const destroyed = [], knocked = [];
    for (const o of this.scenery) {
      if (o.st === 2 || o.st === 4) continue;
      const dim = SCENERY_DIMS3D[o.k];
      const cy = o.y + dim[0] * o.s * 0.35;
      const dx = o.x - x, dz = o.z - z;
      const d = Math.max(0, Math.sqrt(dx * dx + (cy - y) * (cy - y) * 0.6 + dz * dz) - dim[1] * o.s * 0.6);
      if (d < r * 0.8) { o.st = 2; o.fire = 0; destroyed.push(o); continue; }
      if (d < r * 2.2 && (SCENERY_TREES3D.has(o.k) || o.k === 'barrel')) {
        const hl = Math.hypot(dx, dz) || 1;
        // the inner ring is flattened outright, the outer ring left leaning
        const ang = d < r * 1.5 ? SCENERY_FELLED3D : (1 - (d - r * 1.5) / (r * 0.7)) * 0.9 + 0.15;
        o.tx += dx / hl * ang; o.tz += dz / hl * ang;
        const m = Math.hypot(o.tx, o.tz);
        if (m > SCENERY_FELLED3D) { o.tx *= SCENERY_FELLED3D / m; o.tz *= SCENERY_FELLED3D / m; }
        if (o.st === 0) o.st = 1;
        knocked.push(o);
      }
    }
    if (destroyed.length || knocked.length) this.sceneryVersion++;
    return { destroyed, knocked };
  }

  /**
   * A tank of hit-radius tr moving to (x,z) along (dx,dz). Trees, cacti, fungi,
   * pylons and barrels in the way are pushed over in the direction of travel,
   * crystals shatter; rocks and ruins stop the tank. Returns
   * { blocked, knocked, destroyed } and queues what broke in this.crushed so
   * the game can play sounds / effects for it.
   */
  crushScenery(x, z, dx, dz, tr, fromX, fromZ) {
    const knocked = [], destroyed = [];
    const near = [];
    for (const o of this.scenery) {
      if (o.st === 2 || o.st === 4) continue;
      const rr = tr + SCENERY_DIMS3D[o.k][1] * o.s * 0.55;
      const d = Math.hypot(o.x - x, o.z - z);
      if (d > rr) continue;
      if (o.k === 'rock' || o.k === 'ruin') {
        // solid: only block if this step gets closer (lets a stuck tank back away)
        if (d < Math.hypot(o.x - fromX, o.z - fromZ) - 1e-6) return { blocked: true, knocked, destroyed };
        continue;
      }
      near.push([o, rr]);
    }
    for (const [o, rr] of near) {
      if (o.k === 'crystal') { o.st = 2; destroyed.push(o); continue; }
      if (Math.hypot(o.tx, o.tz) > SCENERY_FELLED3D * 0.9) continue;   // already flat
      const hl = Math.hypot(dx, dz) || 1;
      // fall along the direction of travel, splayed a little to the side it was hit on
      const side = ((o.x - x) * -dz + (o.z - z) * dx) / hl;
      const sx = dx / hl - dz / hl * Utils.clamp(side / rr, -0.5, 0.5), sz = dz / hl + dx / hl * Utils.clamp(side / rr, -0.5, 0.5);
      const sl = Math.hypot(sx, sz) || 1;
      o.tx = sx / sl * SCENERY_FELLED3D; o.tz = sz / sl * SCENERY_FELLED3D;
      if (o.st === 0) o.st = 1;
      knocked.push(o);
    }
    if (knocked.length || destroyed.length) {
      this.sceneryVersion++;
      this.crushed.push(...knocked.map(o => [o, 0]), ...destroyed.map(o => [o, 1]));
    }
    return { blocked: false, knocked, destroyed };
  }

  /** Napalm: set flammable things alight. */
  burnScenery(x, z, r) {
    const burnt = [];
    for (const o of this.scenery) {
      if (o.st >= 2 || !SCENERY_TREES3D.has(o.k) || o.k === 'pylon') continue;
      if (Math.hypot(o.x - x, o.z - z) < r + SCENERY_DIMS3D[o.k][1] * o.s) {
        o.st = 3; o.fire = 4 + Math.random() * 3;
        burnt.push(o);
      }
    }
    if (burnt.length) this.sceneryVersion++;
    return burnt;
  }

  /** Things follow the ground when it moves: fall into craters, get buried. */
  settleScenery() {
    let changed = false;
    for (const o of this.scenery) {
      if (o.st === 2 || o.st === 4) continue;
      const g = this.heightAt(o.x, o.z);
      const H = SCENERY_DIMS3D[o.k][0] * o.s;
      if (g < o.y - 2) {
        const drop = o.y - g;
        o.y = g;
        if (drop > 10 && SCENERY_TREES3D.has(o.k)) {
          const a = this.gradientAt(o.x, o.z);
          o.tx -= a.x * 0.8; o.tz -= a.z * 0.8;
          if (o.st === 0) o.st = 1;
        }
        changed = true;
      } else if (g > o.y + H * 0.8) {
        o.st = 4; changed = true;           // buried
      }
    }
    if (changed) this.sceneryVersion++;
    return changed;
  }

  /* ---------- deformation ---------- */

  _markDirty(i0, j0, i1, j1) {
    i0 = Math.max(0, i0); j0 = Math.max(0, j0);
    i1 = Math.min(GRID3D, i1); j1 = Math.min(GRID3D, j1);
    const grow = (r) => r ? { i0: Math.min(r.i0, i0), j0: Math.min(r.j0, j0), i1: Math.max(r.i1, i1), j1: Math.max(r.j1, j1) }
      : { i0, j0, i1, j1 };
    this.dirtyRect = grow(this.dirtyRect);
    this._relaxRect = grow(this._relaxRect);
    this.version++;
  }

  /** Renderer hook: take (and clear) the pending dirty rectangle. */
  takeDirtyRect() {
    const r = this.dirtyRect;
    this.dirtyRect = null;
    return r;
  }

  _cellRange(cx, cz, r) {
    return {
      i0: Math.max(0, Math.floor((cx - r) / CELL3D)), i1: Math.min(GRID3D, Math.ceil((cx + r) / CELL3D)),
      j0: Math.max(0, Math.floor((cz - r) / CELL3D)), j1: Math.min(GRID3D, Math.ceil((cz + r) / CELL3D)),
    };
  }

  /** Carve a spherical crater; ground above an underground void collapses. */
  crater(cx, cy, cz, r) {
    const N = VERTS3D, h = this.h, fl = this.floor;
    const R = this._cellRange(cx, cz, r);
    for (let j = R.j0; j <= R.j1; j++) {
      const dz = j * CELL3D - cz;
      for (let i = R.i0; i <= R.i1; i++) {
        const dx = i * CELL3D - cx;
        const d2 = r * r - dx * dx - dz * dz;
        if (d2 <= 0) continue;
        const d = Math.sqrt(d2);
        const top = cy + d, bot = cy - d;
        const k = j * N + i;
        const surf = h[k];
        if (surf <= bot) continue;               // sphere entirely above this column
        if (surf <= top) h[k] = Math.max(fl[k], bot);
        else h[k] = Math.max(fl[k], surf - (top - bot));
      }
    }
    // scorch marks slightly wider than the crater
    const sr = r * 1.4;
    const S = this._cellRange(cx, cz, sr);
    for (let j = S.j0; j <= S.j1; j++) {
      const dz = j * CELL3D - cz;
      for (let i = S.i0; i <= S.i1; i++) {
        const dx = i * CELL3D - cx;
        const f = 1 - Math.sqrt(dx * dx + dz * dz) / sr;
        if (f > 0) { const k = j * N + i; this.soot[k] = Math.min(1, this.soot[k] + f * 0.95); }
      }
    }
    this._markDirty(S.i0, S.j0, S.i1, S.j1);
  }

  /** Deposit a dome of soil (dirt bombs). */
  mound(cx, cz, r) {
    const N = VERTS3D, h = this.h;
    const R = this._cellRange(cx, cz, r);
    for (let j = R.j0; j <= R.j1; j++) {
      const dz = j * CELL3D - cz;
      for (let i = R.i0; i <= R.i1; i++) {
        const dx = i * CELL3D - cx;
        const d2 = r * r - dx * dx - dz * dz;
        if (d2 <= 0) continue;
        const k = j * N + i;
        h[k] = Math.min(MAX_HEIGHT3D, h[k] + Math.sqrt(d2) * 0.85);
        this.soot[k] *= 0.3; // fresh soil covers scorch marks
      }
    }
    this._markDirty(R.i0, R.j0, R.i1, R.j1);
  }

  /** Split the earth down to bedrock along a horizontal direction. */
  fissure(cx, cz, dirX, dirZ, halfWidth, halfLength) {
    const N = VERTS3D, h = this.h, fl = this.floor;
    const len = Math.hypot(dirX, dirZ) || 1;
    const ux = dirX / len, uz = dirZ / len;
    const rng = Utils.mulberry32(Math.floor(cx * 7 + cz * 13) + this.seed);
    const reach = halfLength + halfWidth;
    const R = this._cellRange(cx, cz, reach);
    for (let j = R.j0; j <= R.j1; j++) {
      const dz = j * CELL3D - cz;
      for (let i = R.i0; i <= R.i1; i++) {
        const dx = i * CELL3D - cx;
        const along = dx * ux + dz * uz;
        const across = Math.abs(-dx * uz + dz * ux);
        if (Math.abs(along) > halfLength || across > halfWidth) continue;
        // jagged edges, narrowing at both tips
        const tip = 1 - Math.pow(Math.abs(along) / halfLength, 3);
        const w = halfWidth * (0.35 + 0.65 * tip);
        if (across > w) continue;
        const edge = across / w;
        const k = j * N + i;
        const depth = fl[k] + edge * edge * 60 + rng() * 8;
        if (depth < h[k]) h[k] = depth;
        this.soot[k] = Math.min(1, this.soot[k] + 0.4);
      }
    }
    this._markDirty(R.i0, R.j0, R.i1, R.j1);
  }

  /** Napalm: melt away `amount` units around a point. */
  melt(x, z, amount) {
    const N = VERTS3D;
    const ci = Math.round(x / CELL3D), cj = Math.round(z / CELL3D);
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const i = ci + di, j = cj + dj;
        if (i < 0 || j < 0 || i > GRID3D || j > GRID3D) continue;
        const k = j * N + i;
        const w = (di === 0 && dj === 0) ? 1 : 0.45;
        this.h[k] = Math.max(this.floor[k], this.h[k] - amount * w);
        this.soot[k] = Math.min(1, this.soot[k] + 0.6 * w);
      }
    }
    this._markDirty(ci - 1, cj - 1, ci + 1, cj + 1);
  }

  /** Glacier Bomb: freeze a disc of ground. Frozen samples can't be cratered or slide, and tanks lose their grip. */
  freeze(cx, cz, r) {
    const N = VERTS3D;
    const R = this._cellRange(cx, cz, r);
    for (let j = R.j0; j <= R.j1; j++) {
      const dz = j * CELL3D - cz;
      for (let i = R.i0; i <= R.i1; i++) {
        const dx = i * CELL3D - cx;
        // a slightly ragged rim, not a perfect circle
        const edge = r * (0.9 + 0.1 * Math.sin(Math.atan2(dz, dx) * 7 + cx));
        if (dx * dx + dz * dz > edge * edge) continue;
        const k = j * N + i;
        this.ice[k] = 1;
        this.floor[k] = Math.max(this.floor[k], this.h[k]);
        this.soot[k] *= 0.2;
      }
    }
    this._markDirty(R.i0, R.j0, R.i1, R.j1);
  }

  isIce(x, z) {
    const i = Math.round(x / CELL3D), j = Math.round(z / CELL3D);
    if (i < 0 || j < 0 || i > GRID3D || j > GRID3D) return false;
    return this.ice[j * VERTS3D + i] === 1;
  }

  /**
   * Quake Charge: the shockwave front passing from radius r0 to r1 heaves
   * the ground into rings that fade out toward `range`. Frozen ground holds.
   */
  quakeRing(cx, cz, r0, r1, range) {
    const N = VERTS3D, h = this.h, fl = this.floor;
    const R = this._cellRange(cx, cz, r1);
    let any = false;
    for (let j = R.j0; j <= R.j1; j++) {
      const dz = j * CELL3D - cz;
      for (let i = R.i0; i <= R.i1; i++) {
        const dx = i * CELL3D - cx;
        const d = Math.sqrt(dx * dx + dz * dz);
        if (d < r0 || d >= r1 || d > range) continue;
        const k = j * N + i;
        if (this.ice[k]) continue;
        const wave = Math.sin(d * 0.055) * 22 * (1 - d / range);
        h[k] = Utils.clamp(h[k] + wave, fl[k], MAX_HEIGHT3D);
        any = true;
      }
    }
    if (any) this._markDirty(R.i0, R.j0, R.i1, R.j1);
  }

  /** Trees and barrels caught by a quake front topple at random, away from the epicentre. */
  quakeScenery(cx, cz, r0, r1, range) {
    const knocked = [];
    for (const o of this.scenery) {
      if (o.st === 2 || o.st === 4 || !(SCENERY_TREES3D.has(o.k) || o.k === 'barrel')) continue;
      const dx = o.x - cx, dz = o.z - cz, d = Math.hypot(dx, dz);
      if (d < r0 || d >= r1 || d > range) continue;
      if (Math.random() > 0.2 + 0.6 * (1 - d / range)) continue;
      const a = Math.atan2(dz, dx) + Utils.rand(-0.6, 0.6);
      const amt = Utils.rand(0.5, 1) * SCENERY_FELLED3D;
      o.tx = Math.cos(a) * amt; o.tz = Math.sin(a) * amt;
      if (o.st === 0) o.st = 1;
      knocked.push(o);
    }
    if (knocked.length) this.sceneryVersion++;
    return knocked;
  }

  /**
   * Landslides: neighbouring samples steeper than MAX_DIFF shed soil downhill
   * a little each tick, only inside the region that recently changed.
   * Returns true while anything is still sliding.
   */
  relax(dt) {
    if (!this._relaxRect) return false;
    this._relaxAcc += dt;
    if (this._relaxAcc < 0.03) return true;
    this._relaxAcc = 0;

    const MAX_DIFF = 15;   // ~68 degree slope between 6-unit cells
    const RATE = 0.45;
    const EPS = 0.05;
    const N = VERTS3D, h = this.h, fl = this.floor;
    const r = this._relaxRect;
    const i0 = Math.max(0, r.i0 - 2), i1 = Math.min(GRID3D, r.i1 + 2);
    const j0 = Math.max(0, r.j0 - 2), j1 = Math.min(GRID3D, r.j1 + 2);
    let mi0 = Infinity, mj0 = Infinity, mi1 = -1, mj1 = -1;

    const ice = this.ice;
    const pair = (ka, kb, ia, ja) => {
      if (ice[ka] || ice[kb]) return;   // frozen ground neither sheds nor takes soil
      const diff = h[ka] - h[kb];
      let t = 0, from = -1, to = -1;
      if (diff > MAX_DIFF) { t = (diff - MAX_DIFF) * RATE * 0.5; from = ka; to = kb; }
      else if (-diff > MAX_DIFF) { t = (-diff - MAX_DIFF) * RATE * 0.5; from = kb; to = ka; }
      if (t <= EPS) return;
      // indestructible floors / towers don't shed below their floor
      t = Math.min(t, h[from] - fl[from]);
      if (t <= EPS) return;
      h[from] -= t; h[to] += t;
      if (ia < mi0) mi0 = ia; if (ia + 1 > mi1) mi1 = ia + 1;
      if (ja < mj0) mj0 = ja; if (ja + 1 > mj1) mj1 = ja + 1;
    };

    for (let pass = 0; pass < 2; pass++) {
      const flip = Math.random() < 0.5;
      for (let jj = j0; jj <= j1; jj++) {
        const j = flip ? j1 - (jj - j0) : jj;
        for (let ii = i0; ii <= i1; ii++) {
          const i = flip ? i1 - (ii - i0) : ii;
          const k = j * N + i;
          if (i < GRID3D) pair(k, k + 1, i, j);
          if (j < GRID3D) pair(k, k + N, i, j);
        }
      }
    }

    if (mi1 < 0) { this._relaxRect = null; return false; }
    this._markDirty(mi0 - 1, mj0 - 1, mi1 + 1, mj1 + 1);
    // the active region shrinks to just what moved this tick
    this._relaxRect = { i0: mi0 - 1, j0: mj0 - 1, i1: mi1 + 1, j1: mj1 + 1 };
    return true;
  }

  /* ---------- persistence: int16 heights + uint8 soot, base64 ---------- */

  serialize() {
    const n = this.h.length;
    const hq = new Int16Array(n), sq = new Uint8Array(n);
    for (let k = 0; k < n; k++) { hq[k] = Math.round(this.h[k] * 8); sq[k] = Math.round(this.soot[k] * 255); }
    let floorB64 = null;
    for (let k = 0; k < n; k++) {
      if (this.floor[k] !== BEDROCK3D) {
        const fq = new Int16Array(n);
        for (let q = 0; q < n; q++) fq[q] = Math.round(this.floor[q] * 8);
        floorB64 = Bin3D.toB64(new Uint8Array(fq.buffer));
        break;
      }
    }
    let iceB64 = null;
    if (this.ice.some(v => v)) iceB64 = Bin3D.toB64(this.ice);
    return {
      seed: this.seed, grid: GRID3D,
      ice: iceB64,
      h: Bin3D.toB64(new Uint8Array(hq.buffer)),
      soot: Bin3D.toB64(sq),
      floor: floorB64,
      style: this.style,
      scenery: this.scenery.map(o => [SCENERY_KINDS3D.indexOf(o.k), Math.round(o.x * 10) / 10, Math.round(o.z * 10) / 10,
        Math.round(o.y * 10) / 10, Math.round(o.s * 100) / 100, Math.round(o.r * 100) / 100, o.st,
        Math.round(o.tx * 100) / 100, Math.round(o.tz * 100) / 100]),
    };
  }

  static deserialize(data) {
    const t = new Terrain3D(data.seed);
    if (data.grid !== GRID3D || !data.h) return t;
    const n = t.h.length;
    const hb = Bin3D.fromB64(data.h);
    const hq = new Int16Array(hb.buffer.slice(hb.byteOffset, hb.byteOffset + n * 2));
    for (let k = 0; k < n; k++) t.h[k] = hq[k] / 8;
    if (data.soot) {
      const sq = Bin3D.fromB64(data.soot);
      for (let k = 0; k < n && k < sq.length; k++) t.soot[k] = sq[k] / 255;
    }
    if (data.floor) {
      const fb = Bin3D.fromB64(data.floor);
      const fq = new Int16Array(fb.buffer.slice(fb.byteOffset, fb.byteOffset + n * 2));
      for (let k = 0; k < n; k++) t.floor[k] = fq[k] / 8;
    }
    if (data.ice) {
      const ib = Bin3D.fromB64(data.ice);
      for (let k = 0; k < n && k < ib.length; k++) t.ice[k] = ib[k] ? 1 : 0;
    }
    if (Array.isArray(data.scenery)) {
      t.scenery = data.scenery.filter(a => SCENERY_KINDS3D[a[0]]).map(a => ({
        k: SCENERY_KINDS3D[a[0]], x: a[1], z: a[2], y: a[3], s: a[4], r: a[5], st: a[6] === 3 ? 3 : a[6], tx: a[7] || 0, tz: a[8] || 0, fire: 0,
      }));
      t._hasSavedScenery = true;
    }
    if (data.style) t.setStyle(data.style);
    t._relaxRect = null;
    t._markDirty(0, 0, GRID3D, GRID3D);
    t._relaxRect = null;
    return t;
  }
}

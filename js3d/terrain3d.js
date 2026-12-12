'use strict';
/* ===== 3D deformable heightfield =====
 * h[j * VERTS3D + i] is the ground height (y-up) at world (i*CELL3D, j*CELL3D).
 * floor[] is the indestructible minimum (bedrock, or tower tops in challenges).
 * Every edit records a dirty rectangle so the renderer can patch just that
 * part of the mesh, and so landslide relaxation only scans active regions.
 */

class Terrain3D {
  constructor(seed) {
    this.seed = seed === undefined ? Math.floor(Math.random() * 1e9) : seed;
    const n = VERTS3D * VERTS3D;
    this.h = new Float32Array(n);
    this.soot = new Float32Array(n);
    this.floor = new Float32Array(n).fill(BEDROCK3D);
    this.version = 0;          // bumps on every edit (renderer / minimap cache key)
    this.dirtyRect = null;     // {i0,j0,i1,j1} pending for the renderer
    this._relaxRect = null;    // region where landslides may still be active
    this._relaxAcc = 0;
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
    if (!this.inBounds(x, z)) return y <= SEA3D;
    return y <= this.heightAt(x, z);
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

    const pair = (ka, kb, ia, ja) => {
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
    return {
      seed: this.seed, grid: GRID3D,
      h: Bin3D.toB64(new Uint8Array(hq.buffer)),
      soot: Bin3D.toB64(sq),
      floor: floorB64,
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
    t._relaxRect = null;
    t._markDirty(0, 0, GRID3D, GRID3D);
    t._relaxRect = null;
    return t;
  }
}

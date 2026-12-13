'use strict';
/* ===== 3D mode: shared constants & vector helpers =====
 * World units match the classic 2D game's pixels, so weapon radii, gravity,
 * muzzle speeds and wind strength from items.js carry over unchanged.
 * Axes: x/z span the ground plane, y points UP (unlike the 2D y-down canvas).
 */

const MAP3D = 1536;               // square battlefield edge length
const GRID3D = 256;               // heightfield cells per side
const CELL3D = MAP3D / GRID3D;    // 6 units per cell
const VERTS3D = GRID3D + 1;       // 257 height samples per side
const BEDROCK3D = 12;             // indestructible floor height
const SEA3D = 0;                  // surrounding sea / void plane height
const MAX_HEIGHT3D = 640;

const SPEED_PER_POWER3D = 9;      // muzzle speed = power * this (same as 2D)
const WIND_ACCEL3D = 8;           // horizontal accel per wind unit (same as 2D)

const V3 = {
  len(x, y, z) { return Math.sqrt(x * x + y * y + z * z); },
  dist(ax, ay, az, bx, by, bz) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  },
  dist2D(ax, az, bx, bz) { const dx = bx - ax, dz = bz - az; return Math.sqrt(dx * dx + dz * dz); },
  /** Direction for azimuth (deg, 0 = +x, 90 = +z) and elevation (deg above horizon). */
  aimDir(azDeg, elDeg) {
    const az = Utils.deg2rad(azDeg), el = Utils.deg2rad(elDeg);
    const c = Math.cos(el);
    return { x: Math.cos(az) * c, y: Math.sin(el), z: Math.sin(az) * c };
  },
  /** Compass bearing (deg 0..360) from a to b on the ground plane, matching aimDir. */
  bearing(ax, az, bx, bz) {
    let d = Utils.rad2deg(Math.atan2(bz - az, bx - ax));
    if (d < 0) d += 360;
    return d;
  },
  wrapDeg(d) { return ((d % 360) + 360) % 360; },
  /** Signed smallest difference b - a in degrees, in (-180, 180]. */
  angleDiff(a, b) {
    let d = ((b - a) % 360 + 540) % 360 - 180;
    return d === -180 ? 180 : d;
  },
};

/* ---- compact binary <-> base64 helpers for saves (browser + node) ---- */
const Bin3D = {
  toB64(u8) {
    if (typeof Buffer !== 'undefined') return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64');
    let s = '';
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  },
  fromB64(str) {
    if (typeof Buffer !== 'undefined') {
      const b = Buffer.from(str, 'base64');
      return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    }
    const s = atob(str);
    const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
  },
};

/* ---- 3D-specific theme dressing, keyed by the shared THEMES ids ---- */
const THEME3D = {
  hills:   { surround: 'ocean',  sea: '#2a7fb8', fog: '#bfe3ff', fogDensity: 0.00022, sunColor: '#fff4dc', sunI: 3.4, hemiSky: '#cfeeff', hemiGround: '#5a4630', hemiI: 0.55, exposure: 1.0 },
  alpine:  { surround: 'ice',    sea: '#9fb6d6', fog: '#1c2747', fogDensity: 0.00030, sunColor: '#c9d6ff', sunI: 2.2, hemiSky: '#4a5a8a', hemiGround: '#1a1f2c', hemiI: 0.6, exposure: 1.05 },
  canyon:  { surround: 'desert', sea: '#c98a4a', fog: '#ffcf96', fogDensity: 0.00026, sunColor: '#ffd6a0', sunI: 3.2, hemiSky: '#ffd9a0', hemiGround: '#6a2c18', hemiI: 0.55, exposure: 1.0 },
  volcano: { surround: 'lava',   sea: '#ff5a10', fog: '#3a1410', fogDensity: 0.00034, sunColor: '#ff9a6a', sunI: 2.6, hemiSky: '#8a3a2a', hemiGround: '#301010', hemiI: 0.8, exposure: 1.25 },
  matrix:  { surround: 'grid',   sea: '#001a06', fog: '#000a02', fogDensity: 0.00030, sunColor: '#9affb8', sunI: 1.4, hemiSky: '#0a3a18', hemiGround: '#000000', hemiI: 0.55, exposure: 1.15 },
  toxic:   { surround: 'sludge', sea: '#6bd42a', fog: '#6a5a7a', fogDensity: 0.00028, sunColor: '#efffd8', sunI: 2.7, hemiSky: '#c8a8e8', hemiGround: '#241038', hemiI: 0.55, exposure: 1.0 },
};
function theme3dExtra(theme) { return THEME3D[theme.id] || THEME3D.hills; }

/* ---- seeded 2D value noise for the landscape beyond the arena ---- */
const Noise3D = {
  // fixed permutation table; the seed offsets lookups into it
  _p: (() => {
    const p = new Uint16Array(512), v = new Float32Array(512);
    const rng = Utils.mulberry32(1337);
    const base = [];
    for (let i = 0; i < 256; i++) base.push(i);
    for (let i = 255; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [base[i], base[j]] = [base[j], base[i]]; }
    for (let i = 0; i < 512; i++) { p[i] = base[i & 255]; v[i] = rng(); }
    return { p, v };
  })(),
  hash(i, j, s) {
    const P = this._p.p;
    return this._p.v[P[(P[(i + s) & 255] + j) & 255] + ((s >> 8) & 255)];
  },
  /** Smooth value noise in 0..1. */
  value(x, z, s) {
    const P = this._p.p, V = this._p.v;
    const fi = Math.floor(x), fj = Math.floor(z);
    const fx = x - fi, fz = z - fj;
    const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
    const so = (s >> 8) & 255;
    const i0 = (fi + s) & 255, i1 = (fi + 1 + s) & 255, j0 = fj & 255, j1 = (fj + 1) & 255;
    const a = V[P[(P[i0] + j0) & 255] + so], b = V[P[(P[i1] + j0) & 255] + so];
    const c = V[P[(P[i0] + j1) & 255] + so], d = V[P[(P[i1] + j1) & 255] + so];
    const top = a + (b - a) * ux;
    return top + ((c + (d - c) * ux) - top) * uz;
  },
  fbm(x, z, s, oct = 5) {
    let sum = 0, amp = 0.5, norm = 0;
    for (let o = 0; o < oct; o++) {
      sum += this.value(x, z, s + o * 31) * amp;
      norm += amp; amp *= 0.5; x *= 2.03; z *= 2.03;
    }
    return sum / norm;
  },
  /** Ridged multifractal: sharp crests, good for mountain ranges. 0..1 */
  ridged(x, z, s, oct = 5) {
    let sum = 0, amp = 0.5, norm = 0, prev = 1;
    for (let o = 0; o < oct; o++) {
      let n = 1 - Math.abs(this.value(x, z, s + o * 17) * 2 - 1);
      n *= n;
      sum += n * amp * prev;
      prev = n;
      norm += amp; amp *= 0.5; x *= 2.1; z *= 2.1;
    }
    return sum / norm;
  },
};

'use strict';
/* ===== 3D effects state (render-agnostic) =====
 * The simulation only records what should be seen; render3d.js turns this
 * data into GPU particles, fireballs, shockwaves, lights and camera shake.
 * Keeping it pure data lets the headless test run the full game in node.
 */

const FX3D = {
  particles: [],
  rings: [],        // shockwaves {x,y,z,maxR,life,age,color,ground}
  fireballs: [],    // {x,y,z,r,life,age,color,nuclear}
  mushrooms: [],    // nuclear mushroom clouds {x,y,z,r,life,age}
  lights: [],       // transient point lights {x,y,z,color,intensity,range,life,age}
  beams: [],        // vertical sky beams {x,y,z,width,color,life,age}
  bubbles: [],      // speech bubbles {x,y,z,text,ttl,age,color,follow}
  splashes: [],
  shakeMag: 0,
  flashAlpha: 0,
  dimAlpha: 0,
  tintAlpha: 0,     // neutron green wash
  MAX_PARTICLES: 2400,
  _colorCache: {},

  reset() {
    this.particles.length = 0;
    this.rings.length = 0;
    this.fireballs.length = 0;
    this.mushrooms.length = 0;
    this.lights.length = 0;
    this.beams.length = 0;
    this.bubbles.length = 0;
    this.shakeMag = 0;
    this.flashAlpha = 0;
    this.dimAlpha = 0;
    this.tintAlpha = 0;
  },

  /** '#rrggbb' or 'rgba(r,g,b,a)' -> [r,g,b,a] in 0..1, cached. */
  rgb(color) {
    const c = this._colorCache[color];
    if (c) return c;
    let out = [1, 1, 1, 1];
    if (color[0] === '#') {
      const n = parseInt(color.slice(1), 16);
      out = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
    } else {
      const m = color.match(/[\d.]+/g);
      if (m) out = [m[0] / 255, m[1] / 255, m[2] / 255, m[3] !== undefined ? +m[3] : 1];
    }
    this._colorCache[color] = out;
    return out;
  },

  addShake(m) { this.shakeMag = Math.min(40, this.shakeMag + m); },
  flash(intensity) { this.flashAlpha = Math.min(1, this.flashAlpha + intensity); },
  nukeDim(intensity) { this.dimAlpha = Math.max(this.dimAlpha, Utils.clamp(intensity, 0, 0.85)); },

  spawn(p) {
    if (this.particles.length >= this.MAX_PARTICLES) this.particles.shift();
    p.age = 0;
    if (p.vz === undefined) p.vz = 0;
    if (p.z === undefined) p.z = 0;
    p.rgb = this.rgb(p.color || '#ffffff');
    this.particles.push(p);
  },

  ring(x, y, z, maxR, life, color, ground = true) {
    this.rings.push({ x, y, z, maxR, life, age: 0, color: color || '#ffd9a0', ground });
  },

  light(x, y, z, color, intensity, range, life) {
    this.lights.push({ x, y, z, color, intensity, range, life, age: 0 });
  },

  beam(x, y, z, width, color, life) {
    this.beams.push({ x, y, z, width, color, life, age: 0 });
  },

  /* ---------- composite effects ---------- */

  explosion(x, y, z, r, soilColor, opts = {}) {
    const sCol = soilColor || '#8a5a33';
    this.fireballs.push({ x, y, z, r, life: 0.55 + r * 0.004, age: 0, color: opts.color || '#ffb347', nuclear: !!opts.nuclear });
    this.ring(x, y, z, r * 2.2, 0.5, '#ffd9a0', true);
    if (r > 45) this.ring(x, y, z, r * 3.2, 0.8, 'rgba(255,255,255,0.8)', false);
    this.light(x, y + r * 0.4, z, opts.color || '#ffaa55', 6 + r * 0.12, r * 7, 0.35 + r * 0.004);

    const glowN = Math.min(18, 6 + r * 0.14);
    for (let i = 0; i < glowN; i++) {
      this.spawn({
        x: x + Utils.rand(-r, r) * 0.25, y: y + Utils.rand(0, r * 0.4), z: z + Utils.rand(-r, r) * 0.25,
        vx: Utils.rand(-30, 30), vy: Utils.rand(10, 60), vz: Utils.rand(-30, 30),
        life: Utils.rand(0.2, 0.5), size: Utils.rand(r * 0.35, r * 0.75),
        color: Utils.choice(['#fff3c0', '#ffc24a', '#ff8a2a']), grav: -0.05, kind: 'glow',
      });
    }
    const n = Math.min(110, 24 + r * 1.3);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU;
      const up = Utils.rand(0.1, 1);
      const sp = Utils.rand(50, 100 + r * 3);
      this.spawn({
        x, y: y + 2, z,
        vx: Math.cos(a) * sp * (1 - up * 0.5), vy: up * sp + 40, vz: Math.sin(a) * sp * (1 - up * 0.5),
        life: Utils.rand(0.4, 1.1), size: Utils.rand(2.5, 6),
        color: Utils.choice(['#ffb444', '#ff7022', '#ffe9a0', '#ffffff']), grav: 0.55, kind: 'spark',
      });
    }
    for (let i = 0; i < 14; i++) {
      this.spawn({
        x: x + Utils.rand(-r, r) * 0.4, y: y + Utils.rand(0, r * 0.5), z: z + Utils.rand(-r, r) * 0.4,
        vx: Utils.rand(-20, 20), vy: Utils.rand(15, 60), vz: Utils.rand(-20, 20),
        life: Utils.rand(1.2, 2.6), size: Utils.rand(14, 26) + r * 0.25,
        color: 'rgba(80,78,76,0.55)', grav: -0.04, kind: 'smoke',
      });
    }
    const debris = Math.min(46, 12 + Math.floor(r * 0.45));
    for (let i = 0; i < debris; i++) {
      const a = Math.random() * TAU;
      const sp = Utils.rand(70, 240);
      const up = Utils.rand(0.4, 1);
      this.spawn({
        x, y: y + 2, z,
        vx: Math.cos(a) * sp * (1 - up * 0.6), vy: up * sp + 60, vz: Math.sin(a) * sp * (1 - up * 0.6),
        life: Utils.rand(1.0, 2.2), size: Utils.rand(3, 6.5),
        color: sCol, grav: 0.9, kind: 'debris',
      });
    }
  },

  /** Rising nuclear mushroom cloud (fireball + stem + cap + ground ring). */
  mushroom(x, y, z, r) {
    this.mushrooms.push({ x, y, z, r, life: 3.6 + r * 0.012, age: 0 });
  },

  dirtBurst(x, y, z, r, color) {
    for (let i = 0; i < 60; i++) {
      const a = Math.random() * TAU;
      const sp = Utils.rand(60, 200);
      const up = Utils.rand(0.3, 1);
      this.spawn({
        x, y, z, vx: Math.cos(a) * sp * (1 - up * 0.5), vy: up * sp + 30, vz: Math.sin(a) * sp * (1 - up * 0.5),
        life: Utils.rand(0.6, 1.4), size: Utils.rand(3, 6), color: color || '#8a5a33', grav: 1, kind: 'debris',
      });
    }
    for (let i = 0; i < 8; i++) {
      this.spawn({
        x: x + Utils.rand(-r, r) * 0.4, y: y + 4, z: z + Utils.rand(-r, r) * 0.4,
        vx: Utils.rand(-15, 15), vy: Utils.rand(10, 40), vz: Utils.rand(-15, 15),
        life: Utils.rand(1, 2), size: Utils.rand(16, 30), color: 'rgba(150,120,90,0.45)', grav: -0.02, kind: 'smoke',
      });
    }
  },

  sparkTrail(x, y, z, color) {
    this.spawn({
      x, y, z, vx: Utils.rand(-12, 12), vy: Utils.rand(-12, 12), vz: Utils.rand(-12, 12),
      life: 0.4, size: 3, color: color || '#ffd080', grav: 0, kind: 'spark',
    });
  },

  smokePuff(x, y, z, color, size) {
    this.spawn({
      x, y, z, vx: Utils.rand(-6, 6), vy: Utils.rand(4, 14), vz: Utils.rand(-6, 6),
      life: Utils.rand(0.7, 1.2), size: size || Utils.rand(5, 9), color: color || 'rgba(200,200,200,0.35)',
      grav: -0.01, kind: 'smoke',
    });
  },

  splash(x, z, color) {
    for (let i = 0; i < 40; i++) {
      const a = Math.random() * TAU, sp = Utils.rand(20, 90);
      this.spawn({
        x, y: SEA3D + 1, z, vx: Math.cos(a) * sp, vy: Utils.rand(120, 300), vz: Math.sin(a) * sp,
        life: Utils.rand(0.6, 1.3), size: Utils.rand(3, 6), color: color || '#cfeaff', grav: 1, kind: 'spark',
      });
    }
    this.ring(x, SEA3D + 0.5, z, 60, 0.9, '#e0f4ff', true);
  },

  /* ---------- speech bubbles ---------- */

  addBubble(x, y, z, text, ttl, opts = {}) {
    this.bubbles.push({ x, y, z, text, ttl, age: 0, color: opts.color || '#ffffff', follow: opts.follow || null, damage: !!opts.damage });
  },

  /* ---------- per-tick update ---------- */

  update(dt, game) {
    this.shakeMag *= Math.pow(0.04, dt);
    this.flashAlpha = Math.max(0, this.flashAlpha - dt * 1.4);
    this.dimAlpha = Math.max(0, this.dimAlpha - dt * 0.55);
    this.tintAlpha = Math.max(0, this.tintAlpha - dt * 0.12);

    const terrain = game ? game.terrain : null;
    const wind = game ? game.wind : { x: 0, z: 0 };
    const vortices = game ? game.hazards.filter(h => h.kind === 'vortex') : [];

    const ps = this.particles;
    let w = 0;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      p.age += dt;
      if (p.age >= p.life) continue;
      for (const v of vortices) {
        const dx = v.x - p.x, dy = v.y - p.y, dz = v.z - p.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < v.r * v.r * 4 && d2 > 25) {
          const d = Math.sqrt(d2);
          const f = v.pull * 3 / Math.max(40, d) * dt * 60;
          p.vx += dx / d * f; p.vy += dy / d * f; p.vz += dz / d * f;
        }
      }
      p.vy -= GRAV * (p.grav || 0) * dt;
      if (p.kind === 'spark' || p.kind === 'smoke') {
        const wa = p.kind === 'smoke' ? 1.4 : 0.7;
        p.vx += wind.x * wa * dt;
        p.vz += wind.z * wa * dt;
      }
      if (p.kind === 'smoke') { p.vx *= (1 - 0.6 * dt); p.vz *= (1 - 0.6 * dt); }
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;

      if (terrain && (p.kind === 'debris' || p.kind === 'spark') && terrain.isSolid(p.x, p.y, p.z)) {
        if (p.kind === 'debris') {
          const nrm = terrain.normalAt(p.x, p.z);
          const dot = p.vx * nrm.x + p.vy * nrm.y + p.vz * nrm.z;
          if (dot < 0) {
            const e = 1.38;
            p.vx = (p.vx - e * dot * nrm.x) * 0.6;
            p.vy = (p.vy - e * dot * nrm.y) * 0.6;
            p.vz = (p.vz - e * dot * nrm.z) * 0.6;
          }
          p.y = (terrain.inBounds(p.x, p.z) ? terrain.heightAt(p.x, p.z) : SEA3D) + 1;
          if (V3.len(p.vx, p.vy, p.vz) < 14) {
            p.vx = p.vy = p.vz = 0;
            p.grav = 0;
            p.life = Math.min(p.life, p.age + 0.6);
          }
        } else {
          p.vy = Math.abs(p.vy) * 0.3;
          p.vx *= 0.5; p.vz *= 0.5;
          p.life = Math.min(p.life, p.age + 0.25);
        }
      }
      ps[w++] = p;
    }
    ps.length = w;

    const age = (arr) => {
      let k = 0;
      for (let i = 0; i < arr.length; i++) {
        const o = arr[i];
        o.age += dt;
        if (o.age < (o.life !== undefined ? o.life : o.ttl)) arr[k++] = o;
      }
      arr.length = k;
    };
    age(this.rings);
    age(this.fireballs);
    age(this.mushrooms);
    age(this.lights);
    age(this.beams);
    age(this.bubbles);
  },
};

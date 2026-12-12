'use strict';

/* ===== 3D-only weapons =====
 * Registered from here, not js/items.js, so the classic 2D game (which shares
 * the catalog) never offers a weapon it can't fire.
 */
const EMP_DEF3D = {
  id: 'emp', name: 'EMP Shell', price: 3500, level: 2, qty: 2, special: 'emp',
  dmg: 0, radius: 130, bubble: 'emp',
  desc: 'No blast. Knocks out shields and fries every tank nearby: no driving, shields or targeting on their next turn.',
};
if (!ItemCatalog.byId.emp) {
  const at = WEAPONS.findIndex(w => w.price > EMP_DEF3D.price);
  WEAPONS.splice(at < 0 ? WEAPONS.length : at, 0, EMP_DEF3D);
  ItemCatalog.byId.emp = EMP_DEF3D;
}
if (typeof SAYINGS !== 'undefined' && !SAYINGS.fire.emp) {
  SAYINGS.fire.emp = [
    'Lights out.', 'Have you tried turning it off and on again?', 'Your warranty is now void.',
    'Bzzzt.', 'Hope you saved your work.', 'Unplugging you.', 'Shields? What shields?',
  ];
}
/* ===== 3D projectiles & lingering hazards =====
 * Shell3D drives every ballistic weapon from its catalog def, in full 3D:
 * gravity pulls -y, wind pushes in the x/z plane. Hazards (napalm, vortex,
 * orbital MASER, kinetic rods, neutron pulse) live in game.hazards.
 */

class Shell3D {
  constructor(def, x, y, z, vx, vy, vz, owner, game) {
    this.def = def;
    this.x = x; this.y = y; this.z = z;
    this.vx = vx; this.vy = vy; this.vz = vz;
    this.owner = owner;
    this.game = game;
    this.dead = false;
    this.age = 0;
    this.trail = [];
    this.bounces = 0;
    this.hops = def.special === 'leapfrog' ? 3 : 0;
    this.split = false;
    this.rolling = false;
    this.rvx = 0; this.rvz = 0;
    this.restTimer = 0;
    this.isSub = false;
    this.escapedOwner = false;
    this.id = Shell3D._nextId++;
  }

  get windImmune() {
    return this.def.special === 'railgun' || this.def.special === 'kinetic_rod';
  }

  update(dt) {
    if (this.dead) return;
    const g = this.game;
    this.age += dt;
    if (this.rolling) { this._updateRolling(dt); return; }

    const speed = V3.len(this.vx, this.vy, this.vz);
    const steps = Math.max(1, Math.ceil(speed * dt / 3));
    const sdt = dt / steps;

    for (let s = 0; s < steps && !this.dead; s++) {
      const vyStart = this.vy;
      if (!this.windImmune) {
        const w = g.windAt(this.x, this.y, this.z);
        this.vx += w.x * WIND_ACCEL3D * sdt;
        this.vz += w.z * WIND_ACCEL3D * sdt;
      }
      this.vy -= GRAV * sdt;

      if (this.def.special === 'homing' && this.age > 0.55) {
        if (!this._locked) { this._locked = true; WeaponSFX3D.special(this.def, this.x, this.y, this.z); }
        this._steer(sdt);
      }

      for (const hz of g.hazards) {
        if (hz.kind !== 'vortex') continue;
        const dx = hz.x - this.x, dy = hz.y - this.y, dz = hz.z - this.z;
        const d = V3.len(dx, dy, dz);
        if (d < hz.r * 3 && d > 6) {
          const f = hz.pull * 90 / Math.max(30, d);
          this.vx += dx / d * f * sdt; this.vy += dy / d * f * sdt; this.vz += dz / d * f * sdt;
        }
      }

      // magnetic shields deflect enemy shells (never the owner's own)
      for (const t of g.tanks) {
        if (!t.alive || t === this.owner || !t.hasUpgrade('magshield') || t.empd) continue;   // an EMP'd field is down
        const dx = this.x - t.x, dy = this.y - (t.y + 10), dz = this.z - t.z;
        const d = V3.len(dx, dy, dz);
        if (d < 150 && d > 1) {
          const f = 5.5e6 / Math.max(450, d * d);
          this.vx += dx / d * f * sdt; this.vy += dy / d * f * sdt; this.vz += dz / d * f * sdt;
          if (Math.random() < 0.25) FX3D.sparkTrail(this.x, this.y, this.z, '#cc88ff');
        }
      }

      this.x += this.vx * sdt;
      this.y += this.vy * sdt;
      this.z += this.vz * sdt;

      // MIRV splits at apex: vertical velocity crosses from rising to falling
      if (this.def.special === 'mirv' && !this.split && vyStart > 0 && this.vy <= 0) {
        this._mirvSplit();
        return;
      }

      const half = MAP3D / 2;
      if (Math.abs(this.x - half) > half + 9000 || Math.abs(this.z - half) > half + 9000 || this.y < SEA3D - 300) {
        this.dead = true;
        return;
      }

      const hitTank = this._checkTankHit();
      if (hitTank) { this._impact(hitTank); return; }

      if (!g.terrain.inBounds(this.x, this.z)) {
        // beyond the arena: the far landscape or the sea around it
        const gh = g.terrain.worldHeightAt(this.x, this.z);
        if (gh <= SEA3D && this.y <= SEA3D) {
          FX3D.waterSplash(this.x, this.z, g.theme3d.surround, this.def.radius || 20);
          Audio3D.splash(this.x, SEA3D, this.z, (this.def.radius || 20) / 80, g.theme3d.surround);
          if (!this.isSub && this.owner) this.owner.lastImpact = { x: this.x, y: SEA3D, z: this.z };
          this.dead = true;
          return;
        }
        if (gh > SEA3D && this.y <= gh) { this._impactOutside(); return; }
      } else if (this.y <= g.terrain.heightAt(this.x, this.z)) {
        this._impact(null);
        return;
      }
    }

    const last = this.trail[this.trail.length - 1];
    if (!last || V3.dist(this.x, this.y, this.z, last.x, last.y, last.z) > 10) {
      this.trail.push({ x: this.x, y: this.y, z: this.z });
      if (this.trail.length > 40) this.trail.shift();
    }
  }

  _steer(sdt) {
    const g = this.game;
    let best = null, bd = 1e9;
    for (const t of g.tanks) {
      if (!t.alive || t === this.owner) continue;
      const d = V3.dist(this.x, this.y, this.z, t.x, t.cy, t.z);
      if (d < bd) { bd = d; best = t; }
    }
    if (!best) return;
    const sp = V3.len(this.vx, this.vy, this.vz) || 1;
    const vx = this.vx / sp, vy = this.vy / sp, vz = this.vz / sp;
    let tx = best.x - this.x, ty = best.cy - this.y, tz = best.z - this.z;
    const tl = V3.len(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    const dot = Utils.clamp(vx * tx + vy * ty + vz * tz, -1, 1);
    const ang = Math.acos(dot);
    if (ang < 1e-4) return;
    const k = Math.min(1, (2.6 * sdt) / ang);   // max turn rate 2.6 rad/s
    let nx = vx + (tx - vx) * k, ny = vy + (ty - vy) * k, nz = vz + (tz - vz) * k;
    const nl = V3.len(nx, ny, nz) || 1;
    this.vx = nx / nl * sp; this.vy = ny / nl * sp; this.vz = nz / nl * sp;
    if (Math.random() < 0.5) FX3D.sparkTrail(this.x, this.y, this.z, '#7fd4ff');
  }

  _checkTankHit() {
    for (const t of this.game.tanks) {
      if (!t.alive) continue;
      const r = t.shield ? t.shieldRadius() : t.radius;
      const d = V3.dist(this.x, this.y, this.z, t.x, t.cy, t.z);
      if (t === this.owner && !this.escapedOwner) {
        if (d > r + 8) this.escapedOwner = true;
        continue;
      }
      if (d <= r) return t;
    }
    return null;
  }

  _mirvSplit() {
    const g = this.game;
    this.split = true;
    if (!WeaponSFX3D.special(this.def, this.x, this.y, this.z)) Audio3D.pop(this.x, this.y, this.z);
    FX3D.ring(this.x, this.y, this.z, 30, 0.3, '#ffe9a0', false);
    const n = this.def.splitCount || 3;
    const subDef = Object.assign({}, this.def, { special: null });
    // fan the warheads out sideways, perpendicular to the flight path
    const hl = Math.hypot(this.vx, this.vz) || 1;
    const px = -this.vz / hl, pz = this.vx / hl;
    const halfN = (n - 1) / 2;
    for (let i = 0; i < n; i++) {
      const off = i - halfN;
      const p = new Shell3D(subDef, this.x, this.y, this.z,
        this.vx + px * off * 72, this.vy + Math.abs(off) * 28, this.vz + pz * off * 72, this.owner, g);
      p.isSub = true;
      g.projectiles.push(p);
    }
    this.dead = true;
  }

  _impact(hitTank) {
    const g = this.game;
    const sp = this.def.special;
    if (!this.isSub && this.owner && !hitTank) this.owner.lastImpact = { x: this.x, y: this.y, z: this.z };
    if (hitTank && !this.isSub && this.owner) this.owner.lastImpact = { x: this.x, y: this.y, z: this.z };

    if (sp === 'bouncer' && !hitTank && this.bounces < 3) { this._bounce(); return; }
    if (sp === 'roller' && !hitTank) { this._startRolling(); return; }
    if (sp === 'leapfrog') {
      // hops 1 and 2 are the weapon's 'special' sound, the last landing its impact
      const final = this.hops <= 1 || hitTank;
      g.applyExplosion(this.x, this.y, this.z, this.def, this.owner, { direct: hitTank, sfx: final ? 'impact' : 'special', sfxMeta: 4 - this.hops });
      this.hops--;
      if (this.hops > 0 && !hitTank) {
        const hl = Math.hypot(this.vx, this.vz) || 1;
        const hs = Math.max(90, hl * 0.7);
        const hop = new Shell3D(this.def, this.x, this.y + 6, this.z, this.vx / hl * hs, 330, this.vz / hl * hs, this.owner, g);
        hop.hops = this.hops;
        hop.isSub = true;
        hop.escapedOwner = true;
        g.projectiles.push(hop);
      }
      this.dead = true;
      return;
    }

    switch (sp) {
      case 'dirt': g.applyDirt(this.x, this.y, this.z, this.def); break;
      case 'fissure': g.applyFissure(this.x, this.y, this.z, this.vx, this.vz, this.def, this.owner); break;
      case 'napalm': g.applyNapalm(this.x, this.y, this.z, this.owner); break;
      case 'maser':
        g.scheduleMaser(this.x, this.y, this.z, this.def, this.owner);
        FX3D.ring(this.x, this.y + 1, this.z, 26, 0.35, '#9fdcff', true);
        if (!WeaponSFX3D.available) Audio3D.pop(this.x, this.y, this.z);
        break;
      case 'singularity': g.spawnVortex(this.x, this.y + 22, this.z, this.def, this.owner); break;
      case 'neutron': g.applyNeutron(this.x, this.y, this.z, this.def, this.owner); break;
      case 'emp': g.applyEmp(this.x, this.y, this.z, this.def, this.owner); break;
      case 'kinetic':
        g.scheduleKineticRods(this.x, this.z, this.def, this.owner);
        g.applyExplosion(this.x, this.y, this.z, { dmg: 12, radius: 14 }, this.owner, { silent: WeaponSFX3D.available });
        break;
      default:
        g.applyExplosion(this.x, this.y, this.z, this.def, this.owner, { direct: hitTank, isSub: this.isSub });
    }
    this.dead = true;
  }

  /** Hit the land outside the arena: it never deforms, but it still blows up. */
  _impactOutside() {
    const g = this.game;
    if (!this.isSub && this.owner) this.owner.lastImpact = { x: this.x, y: this.y, z: this.z };
    if (this.def.special === 'neutron') g.applyNeutron(this.x, this.y, this.z, this.def, this.owner);
    else if (this.def.special === 'emp') g.applyEmp(this.x, this.y, this.z, this.def, this.owner);
    else {
      const def = this.def.radius ? this.def : Object.assign({}, this.def, { radius: 24, dmg: this.def.dmg || 20 });
      g.applyExplosion(this.x, this.y, this.z, def, this.owner, { isSub: this.isSub });
    }
    this.dead = true;
  }

  _bounce() {
    const g = this.game;
    this.bounces++;
    if (!WeaponSFX3D.special(this.def, this.x, this.y, this.z, this.bounces)) Audio3D.bounce(this.x, this.y, this.z);
    let guard = 40;
    while (guard-- && g.terrain.isSolid(this.x, this.y, this.z)) {
      this.x -= this.vx * 0.002; this.y -= this.vy * 0.002; this.z -= this.vz * 0.002;
    }
    const n = g.terrain.normalAt(this.x, this.z);
    const dot = this.vx * n.x + this.vy * n.y + this.vz * n.z;
    this.vx = (this.vx - 2 * dot * n.x) * 0.6;
    this.vy = (this.vy - 2 * dot * n.y) * 0.6;
    this.vz = (this.vz - 2 * dot * n.z) * 0.6;
    this.y += 1.5;
    FX3D.ring(this.x, this.y, this.z, 18, 0.25, '#ffe2a0', true);
  }

  _startRolling() {
    const g = this.game;
    this.rolling = true;
    this.y = g.terrain.heightAt(this.x, this.z) + 4;
    const hl = Math.hypot(this.vx, this.vz) || 1;
    const s = Math.min(160, hl * 0.45);
    this.rvx = this.vx / hl * s;
    this.rvz = this.vz / hl * s;
    this.restTimer = 0;
  }

  _updateRolling(dt) {
    const g = this.game;
    const grad = g.terrain.gradientAt(this.x, this.z);
    this.rvx -= grad.x * 540 * dt;
    this.rvz -= grad.z * 540 * dt;
    const fr = 1 - 0.55 * dt;
    this.rvx *= fr; this.rvz *= fr;
    for (const t of g.tanks) {
      if (!t.alive || t === this.owner || !t.hasUpgrade('magshield') || t.empd) continue;
      const dx = this.x - t.x, dz = this.z - t.z;
      const d = Math.hypot(dx, dz);
      if (d < 100 && d > 0.5) {
        const f = 420 * (1 - d / 100) * dt;
        this.rvx += dx / d * f; this.rvz += dz / d * f;
      }
    }
    this.x += this.rvx * dt;
    this.z += this.rvz * dt;
    if (!g.terrain.inBounds(this.x, this.z)) {
      // rolled off the edge of the world: tumble into the sea
      this.rolling = false;
      this.vx = this.rvx; this.vz = this.rvz; this.vy = 0;
      return;
    }
    this.y = g.terrain.heightAt(this.x, this.z) + 4;

    for (const t of g.tanks) {
      if (!t.alive || t === this.owner) continue;
      if (V3.dist(this.x, this.y, this.z, t.x, t.cy, t.z) < t.radius + 6) { this._detonateRoll(); return; }
    }
    if (Math.hypot(this.rvx, this.rvz) < 7) {
      this.restTimer += dt;
      if (this.restTimer > 0.5) { this._detonateRoll(); return; }
    } else this.restTimer = 0;
    if (this.age > 10) { this._detonateRoll(); return; }
    if (Math.random() < 0.3) FX3D.sparkTrail(this.x, this.y, this.z, '#ffd080');
    const last = this.trail[this.trail.length - 1];
    if (!last || V3.dist(this.x, this.y, this.z, last.x, last.y, last.z) > 10) {
      this.trail.push({ x: this.x, y: this.y, z: this.z });
      if (this.trail.length > 40) this.trail.shift();
    }
  }

  _detonateRoll() {
    if (this.owner) this.owner.lastImpact = { x: this.x, y: this.y, z: this.z };
    this.game.applyExplosion(this.x, this.y, this.z, this.def, this.owner, {});
    this.dead = true;
  }
}
Shell3D._nextId = 1;

/* ===== Hazards ===== */

class NapalmDrop3D {
  constructor(x, y, z, vx, vy, vz, owner) {
    this.kind = 'napalm';
    this.x = x; this.y = y; this.z = z;
    this.vx = vx; this.vy = vy; this.vz = vz;
    this.owner = owner;
    this.life = Utils.rand(2.8, 4.4);
    this.age = 0;
    this.grounded = false;
    this.dead = false;
    this._dmgAcc = 0;
  }

  update(dt, game) {
    this.life -= dt;
    this.age += dt;
    if (this.life <= 0) { this.dead = true; return; }
    const ter = game.terrain;
    if (!this.grounded) {
      this.vy -= GRAV * dt;
      this.vx += game.wind.x * 3 * dt;
      this.vz += game.wind.z * 3 * dt;
      this.x += this.vx * dt; this.y += this.vy * dt; this.z += this.vz * dt;
      if (!ter.inBounds(this.x, this.z)) { if (this.y < Math.max(SEA3D, ter.worldHeightAt(this.x, this.z))) this.dead = true; return; }
      if (this.y <= ter.heightAt(this.x, this.z)) {
        this.grounded = true;
        this.y = ter.heightAt(this.x, this.z);
        ter.burnScenery(this.x, this.z, 10);
        const hl = Math.hypot(this.vx, this.vz) || 1, s = Math.min(60, hl * 0.3);
        this.vx = this.vx / hl * s; this.vz = this.vz / hl * s;
      }
    } else {
      const g = ter.gradientAt(this.x, this.z);
      this.vx -= g.x * 320 * dt; this.vz -= g.z * 320 * dt;
      const fr = 1 - 0.8 * dt;
      this.vx *= fr; this.vz *= fr;
      this.x += this.vx * dt; this.z += this.vz * dt;
      if (!ter.inBounds(this.x, this.z)) { this.dead = true; return; }
      this.y = ter.heightAt(this.x, this.z);
      ter.melt(this.x, this.z, 7 * dt);
      if (Math.random() < dt * 3) ter.burnScenery(this.x, this.z, 8);
    }
    for (const t of game.tanks) {
      if (!t.alive) continue;
      if (V3.dist(this.x, this.y, this.z, t.x, t.y + 6, t.z) < 20 * t.scale) {
        this._dmgAcc += 13 * dt;
        if (this._dmgAcc >= 2) { game.damageTank(t, this._dmgAcc, this.owner, false, true); this._dmgAcc = 0; }
        break;
      }
    }
    if (Math.random() < 0.4) {
      FX3D.spawn({
        x: this.x, y: this.y + 2, z: this.z, vx: Utils.rand(-8, 8), vy: Utils.rand(15, 45), vz: Utils.rand(-8, 8),
        life: 0.45, size: Utils.rand(3, 6), color: Utils.choice(['#ff9a2a', '#ffd040', '#ff5a1a']), grav: -0.1, kind: 'glow',
      });
    }
    if (Math.random() < 0.08) FX3D.smokePuff(this.x, this.y + 6, this.z, 'rgba(40,36,34,0.5)', Utils.rand(8, 14));
  }
}

class Vortex3D {
  constructor(x, y, z, def, owner) {
    this.kind = 'vortex';
    this.x = x; this.y = y; this.z = z;
    this.def = def;
    this.owner = owner;
    this.r = 120;
    this.pull = 95;
    this.life = 2.8;
    this.age = 0;
    this.dead = false;
  }

  update(dt, game) {
    this.age += dt;
    this.life -= dt;
    for (const t of game.tanks) {
      if (!t.alive) continue;
      const dx = this.x - t.x, dz = this.z - t.z;
      const d = Math.hypot(dx, dz);
      if (d < this.r * 1.6 && d > 4) {
        const step = Math.min(60 * dt * (this.r / Math.max(50, d)), d);
        t.x += dx / d * step; t.z += dz / d * step;
        const m = 20;
        t.x = Utils.clamp(t.x, m, MAP3D - m); t.z = Utils.clamp(t.z, m, MAP3D - m);
        const ground = game.terrain.heightAt(t.x, t.z);
        if (ground < t.y) t.falling = true;
        else if (ground <= t.y + 1.5) t.y = ground;
        t._updateBuried(game.terrain);
      }
    }
    for (let i = 0; i < 3; i++) {
      const a = Math.random() * TAU, rr = Utils.rand(this.r * 0.5, this.r * 1.3), yy = Utils.rand(-40, 40);
      FX3D.spawn({
        x: this.x + Math.cos(a) * rr, y: this.y + yy, z: this.z + Math.sin(a) * rr,
        vx: -Math.sin(a) * 140, vy: -yy * 0.5, vz: Math.cos(a) * 140,
        life: 0.6, size: 3.5, color: Utils.choice(['#bf7fff', '#7f9fff', '#ffffff']), grav: 0, kind: 'spark',
      });
    }
    if (this.life <= 0) {
      this.dead = true;
      game.applyExplosion(this.x, this.y, this.z, this.def, this.owner, {});
      FX3D.addShake(14);
    }
  }
}

class MaserStrike3D {
  constructor(x, y, z, def, owner) {
    this.kind = 'maser';
    this.x = Utils.clamp(x, 8, MAP3D - 8);
    this.z = Utils.clamp(z, 8, MAP3D - 8);
    this.y = y;
    this.def = def;
    this.owner = owner;
    this.CONVERGE = 1.05;
    this.FIRE = 0.5;
    this.t = 0;
    this.fired = false;
    this.dead = false;
  }

  update(dt, game) {
    this.t += dt;
    if (!this.fired && this.t >= this.CONVERGE) {
      this.fired = true;
      if (!WeaponSFX3D.available) Audio3D.laser(this.x, this.y, this.z);
      game.applyExplosion(this.x, this.y, this.z, this.def, this.owner, {});
      game.terrain.crater(this.x, this.y - 14, this.z, 11);
      FX3D.ring(this.x, this.y + 1, this.z, 80, 0.45, '#9fdcff', true);
      FX3D.light(this.x, this.y + 40, this.z, '#9fdcff', 12, 700, 0.6);
      FX3D.addShake(7);
      for (let i = 0; i < 24; i++) {
        FX3D.spawn({
          x: this.x + Utils.rand(-6, 6), y: this.y + Utils.rand(0, 400), z: this.z + Utils.rand(-6, 6),
          vx: Utils.rand(-70, 70), vy: Utils.rand(-30, 40), vz: Utils.rand(-70, 70),
          life: Utils.rand(0.2, 0.5), size: 4, color: '#bfe8ff', grav: 0, kind: 'spark',
        });
      }
    }
    if (this.t >= this.CONVERGE + this.FIRE) this.dead = true;
  }
}

class RodStrike3D {
  constructor(x, z, def, owner) {
    this.kind = 'rods';
    this.x = x; this.z = z;
    this.def = def;
    this.owner = owner;
    this.timer = 0.5;
    this.spawned = 0;
    this.age = 0;
    this.dead = false;
  }

  update(dt, game) {
    this.age += dt;
    this.timer -= dt;
    if (this.timer <= 0 && this.spawned < 3) {
      const a = this.spawned * TAU / 3 + 0.4;
      const ox = this.spawned === 0 ? 0 : Math.cos(a) * 38, oz = this.spawned === 0 ? 0 : Math.sin(a) * 38;
      const rodDef = Object.assign({}, this.def, { special: 'kinetic_rod' });
      const px = Utils.clamp(this.x + ox, 5, MAP3D - 5), pz = Utils.clamp(this.z + oz, 5, MAP3D - 5);
      const p = new Shell3D(rodDef, px, 1500, pz, 0, -1250, 0, this.owner, game);
      p.isSub = true;
      p.escapedOwner = true;
      game.projectiles.push(p);
      if (!WeaponSFX3D.available) Audio3D.launch(px, 1500, pz, 0.6, 'rod');
      this.spawned++;
      this.timer = 0.18;
    }
    if (this.spawned >= 3) this.dead = true;
  }
}

class NeutronPulse3D {
  /** Cosmetic aftermath of the Neutron Bomb: roiling fireballs, fallout, green wash. */
  constructor(x, y, z, game) {
    this.kind = 'neutron';
    this.x = x; this.y = y; this.z = z;
    this.life = 4.2;
    this.age = 0;
    this.dead = false;
    this._motes = 0;
    this._burst = 0;
  }

  update(dt, game) {
    this.age += dt;
    this._burst += dt;
    while (this._burst > 0.09 && this.age < 1.3) {
      this._burst -= 0.09;
      const a = Math.random() * TAU, rr = Utils.rand(20, 170);
      FX3D.explosion(this.x + Math.cos(a) * rr, this.y + Utils.rand(0, 120), this.z + Math.sin(a) * rr,
        Utils.rand(40, 95), game.theme.soilTop, { color: '#b8ff9a' });
      FX3D.addShake(10);
    }
    this._motes += dt;
    while (this._motes > 0.012 && this.age < 2.8) {
      this._motes -= 0.012;
      FX3D.spawn({
        x: Utils.rand(0, MAP3D), y: Utils.rand(200, 700), z: Utils.rand(0, MAP3D),
        vx: Utils.rand(-14, 14), vy: Utils.rand(-65, -18), vz: Utils.rand(-14, 14),
        life: Utils.rand(1.2, 2.4), size: Utils.rand(4, 9),
        color: Utils.choice(['#7dff5a', '#aaff7a', '#def0a0']), grav: 0.02, kind: 'glow',
      });
    }
    if (this.age < 1.1) FX3D.nukeDim(0.85);
    if (this.age >= this.life) this.dead = true;
  }
}

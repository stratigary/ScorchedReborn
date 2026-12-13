'use strict';

/* ===== The 3D EMP =====
 * The shared catalog (js/items.js) has an 'emp' for the classic game, the
 * EMP Burst. The 3D game keeps its own tuning of it, the EMP Shell (no blast,
 * shields knocked out, a whole shorted turn), by retuning this page's copy
 * of the entry; the 2D page never loads this file, so it keeps the Burst.
 */
const EMP_DEF3D = {
  id: 'emp', name: 'EMP Shell', price: 3500, level: 2, qty: 2, special: 'emp',
  dmg: 0, radius: 130, bubble: 'emp',
  desc: 'No blast. Knocks out shields and fries every tank nearby: no driving, shields or targeting on their next turn.',
};
if (ItemCatalog.byId.emp) {
  const shared = ItemCatalog.byId.emp;
  for (const k of Object.keys(shared)) if (!(k in EMP_DEF3D)) delete shared[k];
  Object.assign(shared, EMP_DEF3D);
} else {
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
      // decoys are inflatables: shells burst on them
      if (this._checkDecoyHit()) { this._impact(null); return; }

      if (!g.terrain.inBounds(this.x, this.z)) {
        // beyond the arena: the far landscape or the sea around it
        const gh = g.terrain.worldHeightAt(this.x, this.z);
        if (gh <= SEA3D && this.y <= SEA3D) {
          FX3D.waterSplash(this.x, this.z, g.theme3d.surround, this.def.radius || 20);
          Audio3D.splash(this.x, SEA3D, this.z, (this.def.radius || 20) / 80, g.theme3d.surround);
          if (!this.isSub && this.owner) this.owner.lastImpact = { x: this.x, y: SEA3D, z: this.z };
          this._specialOffArena();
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
    // a decoy smells like a tank to a seeker head, better even
    for (const hz of g.hazards) {
      if (hz.kind !== 'decoy' || hz.dead || hz.owner === this.owner) continue;
      const d = V3.dist(this.x, this.y, this.z, hz.x, hz.cy, hz.z) * 0.7;
      if (d < bd) { bd = d; best = hz; }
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

  _checkDecoyHit() {
    for (const hz of this.game.hazards) {
      if (hz.kind !== 'decoy' || hz.dead) continue;
      if (V3.dist(this.x, this.y, this.z, hz.x, hz.cy, hz.z) <= 15) return true;
    }
    return false;
  }

  _mirvSplit() {
    const g = this.game;
    this.split = true;
    if (!WeaponSFX3D.special(this.def, this.x, this.y, this.z)) Audio3D.pop(this.x, this.y, this.z);
    FX3D.ring(this.x, this.y, this.z, 30, 0.3, '#ffe9a0', false);
    const n = this.def.splitCount || 3;
    // a Napalm MIRV's warheads keep their payload; a plain MIRV's are dumb shells
    const subDef = Object.assign({}, this.def, { special: this.def.subSpecial || null });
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
      case 'napalm': g.applyNapalm(this.x, this.y, this.z, this.owner, this.def.napalmCount, this.def); break;
      case 'glacier': g.applyGlacier(this.x, this.y, this.z, this.def, this.owner, hitTank); break;
      case 'quake': g.applyQuake(this.x, this.y, this.z, this.def, this.owner, hitTank); break;
      case 'teleport': g.applyTeleport(this.x, this.y, this.z, this.def, this.owner, hitTank, this.vx, this.vz); break;
      case 'acid': g.applyAcidRain(this.x, this.y, this.z, this.def, this.owner, hitTank); break;
      case 'grapple': g.applyGrapple(this.x, this.y, this.z, this.def, this.owner, hitTank); break;
      case 'carpet':
        g.applyExplosion(this.x, this.y, this.z, this.def, this.owner, { direct: hitTank });
        g.scheduleCarpet(this.x, this.z, this.vx, this.vz, this.def, this.owner);
        break;
      case 'meteor':
        g.applyExplosion(this.x, this.y, this.z, this.def, this.owner, { direct: hitTank });
        g.scheduleMeteors(this.def, this.owner);
        break;
      case 'decoy': g.spawnDecoy(this.x, this.z, this.def, this.owner); break;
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
      this._specialOffArena();
    }
    this.dead = true;
  }

  /**
   * Landed in the far country or the sea: weapons that put something on the
   * battlefield do it at the nearest point of the arena instead; the meteor
   * shower and the acid cloud don't care where the marker shell fell.
   */
  _specialOffArena() {
    const g = this.game, sp = this.def.special;
    const m = 30;
    const cx = Utils.clamp(this.x, m, MAP3D - m), cz = Utils.clamp(this.z, m, MAP3D - m);
    if (sp === 'teleport') g.applyTeleport(cx, g.terrain.heightAt(cx, cz), cz, this.def, this.owner, null, this.vx, this.vz);
    else if (sp === 'decoy') g.spawnDecoy(cx, cz, this.def, this.owner);
    else if (sp === 'meteor') g.scheduleMeteors(this.def, this.owner);
    else if (sp === 'acid') g.hazards.push(new AcidStorm3D(this.x, Math.max(this.y, SEA3D), this.z, this.def, this.owner));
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

/* ===== Hazards for the weapons shared with the classic game =====
 * Decoy Tank, Grappling Shot, Quake Charge, Acid Rain, Carpet Bomb and
 * Meteor Shower. Anything a replay needs to draw them is kept in plain
 * number / string fields (Replay3D snapshots only those).
 */

class Decoy3D {
  /** An inflatable tank: draws homing missiles and bot fire until something pops it. */
  constructor(x, z, owner, game) {
    this.kind = 'decoy';
    this.owner = owner;
    this.color = owner ? owner.color : '#b8ac7e';
    this.x = Utils.clamp(x, 24, MAP3D - 24);
    this.z = Utils.clamp(z, 24, MAP3D - 24);
    this.y = game.terrain.heightAt(this.x, this.z);
    this.cy = this.y + 8;
    // turned to face a random way, turret pointing somewhere menacing
    this.heading = Math.random() * TAU;
    this.azimuth = Math.random() * 360;
    this.hp = 22;   // pops on almost any solid hit, survives a graze
    this.age = 0;
    this.dead = false;
    this.persistent = true;   // stays between turns: doesn't hold the turn up
  }

  update(dt, game) {
    this.age += dt;
    // settles into craters, rides on whatever the ground does
    this.y = game.terrain.heightAt(this.x, this.z);
    this.cy = this.y + 8;
  }

  hit(dmg, game) {
    if (this.dead) return;
    this.hp -= dmg;
    if (this.hp > 0) return;
    this.dead = true;
    Audio3D.pop(this.x, this.cy, this.z);
    FX3D.ring(this.x, this.cy, this.z, 34, 0.35, '#e8d9a0', false);
    for (let i = 0; i < 22; i++) {
      const a = Math.random() * TAU, s = Utils.rand(60, 200);
      FX3D.spawn({
        x: this.x, y: this.cy, z: this.z, vx: Math.cos(a) * s, vy: Utils.rand(40, 220), vz: Math.sin(a) * s,
        life: Utils.rand(0.5, 1.1), size: Utils.rand(3, 6), grav: 0.6, kind: 'debris',
        color: Utils.choice([this.color, '#d8c890', '#b8ac7e']),
      });
    }
    if (game) FX3D.addBubble(this.x, this.y + 40, this.z, Utils.choice(['*pfffft*', 'It was a balloon!', 'Decoy popped!']), 2, { color: '#e8d9a0' });
  }
}

class GrappleTug3D {
  /** Grappling Shot: cables shoot out to every tank in reach and reel them in. */
  constructor(x, y, z, def, owner, game) {
    this.kind = 'grapple';
    this.x = x; this.y = y; this.z = z;
    this.owner = owner;
    this.age = 0;
    this.DUR = 0.55;
    this.dead = false;
    const R = def.pullRadius || 150;
    this.pulls = [];
    for (const t of game.tanks) {
      if (!t.alive || t === owner) continue;
      const dx = t.x - x, dz = t.z - z, d = Math.hypot(dx, dz);
      if (d > R || d < 2) continue;
      const pull = Math.min((1 - d / R) * 100, d - 6 * t.scale);
      if (pull <= 0) continue;
      this.pulls.push({ t, ux: -dx / d, uz: -dz / d, left: pull, total: pull });
    }
    this.count = this.pulls.length;
  }

  update(dt, game) {
    this.age += dt;
    for (const p of this.pulls) {
      const t = p.t;
      if (!t.alive || p.left <= 0) continue;
      // reeled in over the first ~60% of the tug, the cable lingering a moment after
      const step = Math.min(p.left, p.total * dt / (this.DUR * 0.6));
      p.left -= step;
      const m = 20;
      const nx = Utils.clamp(t.x + p.ux * step, m, MAP3D - m), nz = Utils.clamp(t.z + p.uz * step, m, MAP3D - m);
      game.terrain.crushScenery(nx, nz, nx - t.x, nz - t.z, t.radius * 0.8, t.x, t.z);
      t.x = nx; t.z = nz;
      const ground = game.terrain.heightAt(t.x, t.z);
      if (ground < t.y - 1.5) t.falling = true;
      else t.y = ground;
      t._updateBuried(game.terrain);
      // the cable: a taut line of sparks from the hook to the hull
      const n = 7;
      for (let i = 0; i < n; i++) {
        const f = (i + Math.random()) / n;
        FX3D.spawn({
          x: this.x + (t.x - this.x) * f, y: this.y + 4 + (t.cy - this.y - 4) * f, z: this.z + (t.z - this.z) * f,
          vx: 0, vy: 0, vz: 0, life: 0.07, size: 2.4, grav: 0, kind: 'spark', color: i % 2 ? '#ffd54f' : '#fff3c0',
        });
      }
    }
    if (this.age >= this.DUR) this.dead = true;
  }
}

class QuakeWave3D {
  /** Quake Charge: a shockwave front rolls out, heaving the ground into rings and throwing tanks up. */
  constructor(x, y, z, def, owner) {
    this.kind = 'quake';
    this.x = x; this.y = y; this.z = z;
    this.owner = owner;
    this.range = def.quakeRange || 260;
    this.front = 0;
    this.SPEED = 420;
    this.dead = false;
    this.tossed = new Set();
  }

  update(dt, game) {
    const r0 = this.front;
    const r1 = Math.min(this.range, r0 + this.SPEED * dt);
    this.front = r1;
    const ter = game.terrain;
    ter.quakeRing(this.x, this.z, r0, r1, this.range);
    const knocked = ter.quakeScenery(this.x, this.z, r0, r1, this.range);
    if (knocked.length) {
      Audio3D.scenery([], knocked);
      for (const o of knocked) if (SCENERY_TREES3D.has(o.k)) FX3D.leafFall(o, game.theme);
    }
    // dust thrown up along the front
    const n = Math.ceil(r1 / 22);
    for (let i = 0; i < n; i++) {
      if (Math.random() > 0.35) continue;
      const a = Math.random() * TAU, px = this.x + Math.cos(a) * r1, pz = this.z + Math.sin(a) * r1;
      if (!ter.inBounds(px, pz)) continue;
      FX3D.smokePuff(px, ter.heightAt(px, pz) + 3, pz, 'rgba(150,130,100,0.45)', Utils.rand(10, 18) * (1 - r1 / this.range * 0.6));
    }
    for (const t of game.tanks) {
      if (!t.alive || this.tossed.has(t)) continue;
      const d = Math.hypot(t.x - this.x, t.z - this.z);
      if (d > r1 || d > this.range) continue;
      this.tossed.add(t);
      // thrown up off the heaving ground: they come down hard (or on a chute)
      const lift = 30 * (1 - d / this.range) + 4;
      t.y = Math.max(t.y, ter.heightAt(t.x, t.z)) + lift;
      t.falling = true;
      t.vy = 0;
      t.heading += Utils.rand(-0.5, 0.5);
      FX3D.dirtBurst(t.x, t.y - lift, t.z, 14, game.theme.soilTop);
    }
    FX3D.addShake(6 * (1 - r1 / this.range));
    if (r1 >= this.range) {
      this.dead = true;
      ter.settleScenery();
      for (const t of game.tanks) if (t.alive) t._updateBuried(ter);
    }
  }
}

class AcidDrop3D {
  constructor(x, y, z, owner) {
    this.kind = 'aciddrop';
    this.x = x; this.y = y; this.z = z;
    this.vy = -Utils.rand(220, 330);
    this.owner = owner;
    this.dead = false;
  }

  update(dt, game) {
    this.y += this.vy * dt;
    this.x += game.wind.x * 4 * dt;
    this.z += game.wind.z * 4 * dt;
    const ter = game.terrain;
    if (!ter.inBounds(this.x, this.z)) { if (this.y < SEA3D) this.dead = true; return; }
    for (const t of game.tanks) {
      if (!t.alive) continue;
      const r = t.shield ? t.shieldRadius() : 20 * t.scale;
      if (V3.dist(this.x, this.y, this.z, t.x, t.cy, t.z) < r) {
        game.damageTank(t, 3, this.owner, false, true);
        this.dead = true;
        FX3D.sparkTrail(this.x, this.y, this.z, '#aaff5a');
        return;
      }
    }
    const gy = ter.heightAt(this.x, this.z);
    if (this.y <= gy) {
      ter.melt(this.x, this.z, 1.2);
      this.dead = true;
      if (Math.random() < 0.4) {
        FX3D.spawn({
          x: this.x, y: gy + 1, z: this.z, vx: Utils.rand(-10, 10), vy: Utils.rand(10, 30), vz: Utils.rand(-10, 10),
          life: 0.5, size: Utils.rand(4, 7), grav: -0.05, kind: 'smoke', color: 'rgba(170,230,110,0.35)',
        });
      }
    }
  }
}

class AcidStorm3D {
  /** Acid Rain: a sickly cloud that drifts downwind for a few seconds, raining corrosive drops. */
  constructor(x, y, z, def, owner) {
    this.kind = 'acidstorm';
    this.x = x; this.z = z;
    this.y = y + 170;
    this.owner = owner;
    this.life = 4;
    this.age = 0;
    this.R = 85;      // tighter than the classic game's band: a disc spreads the same rain much thinner
    this.dead = false;
    this._acc = 0;
  }

  update(dt, game) {
    this.age += dt;
    if (this.age >= this.life) { this.dead = true; return; }
    this.x += game.wind.x * 6 * dt;
    this.z += game.wind.z * 6 * dt;
    this._acc += dt;
    let alive = 0;
    for (const h of game.hazards) if (h.kind === 'aciddrop' && !h.dead) alive++;
    const fade = this.age > this.life - 0.6 ? 0 : 1;   // the cloud stops raining just before it dissolves
    while (this._acc > 0.02 && alive < 90) {
      this._acc -= 0.02;
      if (!fade) continue;
      const a = Math.random() * TAU, rr = Math.sqrt(Math.random()) * this.R;
      game.hazards.push(new AcidDrop3D(this.x + Math.cos(a) * rr, this.y - 10, this.z + Math.sin(a) * rr, this.owner));
      alive++;
    }
  }
}

class CarpetPlane3D {
  /** Carpet Bomb: a bomber flies in along the line of fire and lays a stick of bombs across the mark. */
  constructor(x, z, dirX, dirZ, def, owner, game) {
    this.kind = 'carpet';
    this.def = def;
    this.owner = owner;
    const l = Math.hypot(dirX, dirZ) || 1;
    this.dx = dirX / l; this.dz = dirZ / l;
    this.heading = Math.atan2(this.dz, this.dx);
    this.tx = x; this.tz = z;
    this.band = 250;           // half-length of the bombing run
    this.lead = 650;           // flies in from this far before the run starts
    this.s = -(this.band + this.lead);
    this.speed = 520;
    this.y = Math.max(game.terrain.heightAt(Utils.clamp(x, 0, MAP3D), Utils.clamp(z, 0, MAP3D)), SEA3D) + 210;
    this.bombs = def.bombs || 8;
    this.dropped = 0;
    this.dead = false;
    this._pos();
  }

  _pos() { this.x = this.tx + this.dx * this.s; this.z = this.tz + this.dz * this.s; }

  update(dt, game) {
    this.s += this.speed * dt;
    this._pos();
    const spacing = this.band * 2 / this.bombs;
    while (this.dropped < this.bombs && this.s >= -this.band + this.dropped * spacing) {
      const bombDef = { id: 'carpet', name: 'Carpet Bomb', dmg: this.def.subDmg || 22, radius: this.def.subRadius || 22 };
      const p = new Shell3D(bombDef, this.x, this.y - 6, this.z, this.dx * this.speed * 0.35, -40, this.dz * this.speed * 0.35, this.owner, game);
      p.isSub = true;
      p.escapedOwner = true;
      p.noChase = true;
      game.projectiles.push(p);
      if (this.dropped === 0) WeaponSFX3D.special(this.def, this.x, this.y, this.z, 2);
      this.dropped++;
    }
    if (this.s > this.band + this.lead) this.dead = true;
  }
}

class MeteorStorm3D {
  /** Meteor Shower: ten meteors over a few seconds, anywhere and everywhere. */
  constructor(def, owner) {
    this.kind = 'meteors';
    this.def = def;
    this.owner = owner;
    this.remaining = def.count || 10;
    this.timer = 0.4;
    this.dead = false;
  }

  update(dt, game) {
    this.timer -= dt;
    if (this.timer <= 0 && this.remaining > 0) {
      this.remaining--;
      this.timer = Utils.rand(0.15, 0.35);
      const mDef = { id: 'meteor', name: 'Meteor Shower', special: 'meteorite', dmg: this.def.subDmg || 20, radius: this.def.subRadius || 26 };
      const x = Utils.rand(40, MAP3D - 40), z = Utils.rand(40, MAP3D - 40);
      const vy = -Utils.rand(550, 850);
      // started high and upwind-ish so it streaks in at an angle
      const vx = Utils.rand(-90, 90) + game.wind.x * 6, vz = Utils.rand(-90, 90) + game.wind.z * 6;
      const T = 1.6;
      const p = new Shell3D(mDef, x - vx * T, 1500, z - vz * T, vx, vy, vz, this.owner, game);
      p.isSub = true;
      p.escapedOwner = true;
      p.noChase = true;
      game.projectiles.push(p);
      if (this.remaining === (this.def.count || 10) - 1) WeaponSFX3D.special(this.def, x, 1200, z, 1);
    }
    if (this.remaining <= 0) this.dead = true;
  }
}

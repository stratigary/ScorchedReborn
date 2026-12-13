'use strict';
/* ===== 3D tank: reuses the classic Tank's inventory / XP / damage / shield
 * logic and replaces position, physics, driving and aiming with 3D versions.
 *   x, z     ground position          y        ground contact height (y-up)
 *   heading  hull yaw (radians)       azimuth  turret yaw (deg, world frame)
 *   angle    barrel elevation (deg 0..90) — kept in `angle` so the base
 *            class's bookkeeping and the HUD stay meaningful.
 */

const TANK3D_HEIGHT = 13;      // turret pivot height above ground contact
const TANK3D_BARREL = 24;
const TANK3D_SPEED = 46;       // units / s
const TANK3D_TURN = 1.7;       // rad / s

class Tank3D extends Tank {
  constructor(cfg) {
    super(cfg);
    this.z = cfg.z || 0;
    this.heading = cfg.heading || 0;
    this.azimuth = 0;
    this.angle = 45;           // elevation
    this.power = 55;
    this.lastImpact = null;    // {x,y,z} of this tank's previous shot (aiming aid)
    this.tilt = { x: 0, z: 0 }; // smoothed ground normal for rendering
  }

  get scale() { return this.isBoss ? 1.6 : 1.0; }

  /** Centre of the hull hit-sphere. */
  get cy() { return this.y + 8 * this.scale; }

  /** EMP'd: hit (shorted) or living through the shorted turn. Magnetic fields are down meanwhile. */
  get empd() { return !!(this.shorted || this.shortedTurn); }

  activateShield() {
    if (this.shortedTurn) return false;   // the EMP fried the projector for this turn
    return super.activateShield();
  }

  shieldRadius() {
    if (!this.shield) return 0;
    return (26 + 16 * this.shield.hp / this.shield.max) * this.scale;
  }

  /* ---------- physics: settle on / fall toward the heightfield ---------- */

  updatePhysics(dt, terrain) {
    const m = 20;
    this.x = Utils.clamp(this.x, m, MAP3D - m);
    this.z = Utils.clamp(this.z, m, MAP3D - m);
    const ground = terrain.heightAt(this.x, this.z);

    if (ground < this.y - 1.5) {
      if (!this.falling) { this.falling = true; this.vy = Math.max(0, this.vy); }
      if (this.alive && !this.chuteActive && this.vy > CHUTE_DEPLOY_SPEED && this.ammo('parachute') > 0) {
        this.chuteActive = true;
      }
      if (this.chuteActive) this.vy = Math.min(this.vy + GRAV * dt, CHUTE_FALL_SPEED);
      else this.vy += GRAV * dt;
      this.y = Math.max(ground, this.y - this.vy * dt);
      if (this.y <= ground) return this._land(terrain);
    } else {
      // soil piled above us (dirt bombs, landslides) buries rather than lifts
      if (ground <= this.y + 1.5) this.y = ground;
      // a fall that ends inside the tolerance (a parachute sinks only ~1.3 a
      // tick) is still a landing: it packs the chute away
      if (this.falling || this.chuteActive) return this._land(terrain, false);
      this.vy = 0;
      // Glacier Bomb ice: no grip, so a tank on a slope slides downhill
      if (this.alive && !this.buried && terrain.isIce && terrain.isIce(this.x, this.z)) {
        const g = terrain.gradientAt(this.x, this.z);
        const s = Math.hypot(g.x, g.z);
        if (s > 0.12) {
          const step = Math.min(70, 130 * s) * dt;
          this.x = Utils.clamp(this.x - g.x / s * step, m, MAP3D - m);
          this.z = Utils.clamp(this.z - g.z / s * step, m, MAP3D - m);
          const ng = terrain.heightAt(this.x, this.z);
          if (ng < this.y - 1.5) this.falling = true; else this.y = ng;
          this.sliding = true;
        } else this.sliding = false;
      } else this.sliding = false;
    }
    this._updateBuried(terrain);
    return null;
  }

  _land(terrain, snap = true) {
    const impact = this.vy;
    this.falling = false;
    this.vy = 0;
    if (snap) this.y = terrain.heightAt(this.x, this.z);
    let result = null;
    if (this.chuteActive) {
      this.consumeAmmo('parachute');
      this.chuteActive = false;
      result = { kind: 'chute' };
    } else if (impact > SAFE_FALL_SPEED) {
      result = { kind: 'fall', dmg: Math.round((impact - SAFE_FALL_SPEED) * 0.18) };
    }
    this._updateBuried(terrain);
    return result;
  }

  _updateBuried(terrain) {
    this.buried = terrain.heightAt(this.x, this.z) > this.y + 4;
  }

  /* ---------- driving ---------- */

  get fuelPerUnit() { return this.hasUpgrade('engine') ? 0.09 : 0.18; }

  /** Drive along the hull heading (dir +1 forward, -1 reverse). */
  drive(dir, dt, terrain) {
    if (!this.alive || this.falling || this.buried || this.fuel <= 0 || this.shortedTurn) return false;
    const step = dir * TANK3D_SPEED * dt;
    const m = 24;
    const nx = Utils.clamp(this.x + Math.cos(this.heading) * step, m, MAP3D - m);
    const nz = Utils.clamp(this.z + Math.sin(this.heading) * step, m, MAP3D - m);
    const moved = Math.hypot(nx - this.x, nz - this.z);
    if (moved < 1e-4) return false;
    const dh = terrain.heightAt(nx, nz) - terrain.heightAt(this.x, this.z);
    let maxClimb = this.hasUpgrade('treads') ? 4.4 : 2.2;
    if (terrain.isIce && (terrain.isIce(this.x, this.z) || terrain.isIce(nx, nz))) maxClimb = 0.6;   // no grip on ice
    if (dh > moved * maxClimb) return false;           // too steep
    const cost = moved * this.fuelPerUnit;
    if (this.fuel < cost) return false;
    // trees and barrels go down under the tracks; rocks and ruins stop us
    if (terrain.crushScenery && terrain.crushScenery(nx, nz, nx - this.x, nz - this.z, this.radius * 0.8, this.x, this.z).blocked) return false;
    this.fuel -= cost;
    this.x = nx; this.z = nz;
    this.y = terrain.heightAt(this.x, this.z);
    this._updateBuried(terrain);
    return true;
  }

  /** Rotate the hull in place (free — tracks only burn fuel moving). */
  turn(dir, dt) {
    if (!this.alive || this.falling || this.buried || this.shortedTurn) return;
    this.heading += dir * TANK3D_TURN * dt;
    if (this.heading > Math.PI) this.heading -= TAU;
    if (this.heading < -Math.PI) this.heading += TAU;
  }

  /** Turret pivot, muzzle tip and unit launch direction. */
  muzzle(azOffset = 0) {
    const s = this.scale;
    const d = V3.aimDir(this.azimuth + azOffset, this.angle);
    const px = this.x, py = this.y + TANK3D_HEIGHT * s, pz = this.z;
    const len = (this.isBoss ? 38 : TANK3D_BARREL) * s;
    return { x: px + d.x * len, y: py + d.y * len, z: pz + d.z * len, dx: d.x, dy: d.y, dz: d.z, px, py, pz };
  }

  /** Smooth the visual hull tilt toward the local ground normal. */
  updateTilt(dt, terrain) {
    const n = terrain.normalAt(this.x, this.z);
    const k = Math.min(1, dt * 6);
    this.tilt.x += (n.x - this.tilt.x) * k;
    this.tilt.z += (n.z - this.tilt.z) * k;
  }

  /* ---------- persistence ---------- */

  serialize() {
    const d = super.serialize();
    d.x = Math.round(this.x * 10) / 10;
    d.z = Math.round(this.z * 10) / 10;
    d.heading = Math.round(this.heading * 1000) / 1000;
    d.azimuth = Math.round(this.azimuth * 10) / 10;
    return d;
  }

  static deserialize(d) {
    const base = Tank.deserialize(d);
    const t = new Tank3D({ name: d.name, color: d.color, type: d.type, x: d.x, z: d.z, heading: d.heading, cash: base.cash, xp: d.xp });
    for (const k of ['health', 'alive', 'angle', 'power', 'fuel', 'maxFuel', 'score', 'inventory', 'upgrades',
      'ownedSkins', 'skin', 'selectedWeapon', 'shield', 'predeployShield']) t[k] = base[k];
    t.azimuth = d.azimuth || 0;
    t.angle = Utils.clamp(t.angle, 0, 90);
    return t;
  }
}

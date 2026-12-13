'use strict';
/* ===== 3D AI opponents =====
 * Same five profiles as the classic game (AI_PROFILES from ai.js). Aiming is
 * now a three-axis search — turret azimuth, barrel elevation and power — run
 * against the real ballistic simulation: a coarse elevation/power sweep along
 * the bearing, a crosswind azimuth correction, then a pattern search whose
 * precision depends on the profile. Bots shop with the classic botShop().
 */

class AIController3D {
  constructor(tank) {
    this.tank = tank;
    this.profile = AI_PROFILES[tank.type] || AI_PROFILES.novice;
    this.state = 'idle';
    this.timer = 0;
    this.targetAz = 0;
    this.targetEl = 45;
    this.targetPower = 50;
    this.drivePoint = null;
    this._driveStuck = 0;
  }

  beginTurn(game) {
    const t = this.tank;
    if (!t.shield && t.ammo('shield') > 0 && Math.random() < this.profile.shieldChance) t.activateShield();
    else if (t.shield && t.shield.hp < 45 && t.ammo('battery') > 0) t.activateShield();   // top it off from a battery
    this._decoyPoint = null;
    this._pickWeapon();
    this._considerEmp(game);
    this._considerDecoy(game);

    if (t.type !== 'novice' && !t.shortedTurn && t.fuel > 0 && !t.buried && !t.falling) {
      const cur = this._evaluatePosition(game, t.x, t.z);
      const maxDist = t.fuel / t.fuelPerUnit;
      let best = { x: t.x, z: t.z, score: cur };
      for (const d of [40, 80, 120, 160]) {
        if (d > maxDist) break;
        for (let k = 0; k < 8; k++) {
          const a = k * TAU / 8;
          const x = Utils.clamp(t.x + Math.cos(a) * d, 30, MAP3D - 30);
          const z = Utils.clamp(t.z + Math.sin(a) * d, 30, MAP3D - 30);
          const s = this._evaluatePosition(game, x, z);
          if (s > best.score) best = { x, z, score: s };
        }
      }
      if ((best.x !== t.x || best.z !== t.z) && best.score > cur + 15) {
        this.drivePoint = { x: best.x, z: best.z };
        this._driveStuck = 0;
        this._driveTime = 0;
        this.state = 'drive';
        return;
      }
    }
    this._startThinking(game, Utils.rand(0.5, 1.0));
  }

  _startThinking(game, delay) {
    this.state = 'think';
    this.timer = delay;
    this._plan(game);
  }

  update(dt, game) {
    const t = this.tank;
    if (this.state === 'drive') {
      const p = this.drivePoint;
      const dx = p.x - t.x, dz = p.z - t.z;
      const dist = Math.hypot(dx, dz);
      this._driveTime += dt;
      if (dist < 4 || t.fuel <= 0 || t.buried || t.falling || this._driveTime > 8) {
        this._startThinking(game, Utils.rand(0.4, 0.8));
        return;
      }
      const want = Math.atan2(dz, dx);
      let diff = want - t.heading;
      while (diff > Math.PI) diff -= TAU;
      while (diff < -Math.PI) diff += TAU;
      if (Math.abs(diff) > 0.06) {
        t.turn(Math.sign(diff), Math.min(dt, Math.abs(diff) / TANK3D_TURN));
      } else if (!t.drive(1, dt, game.terrain)) {
        if (++this._driveStuck > 10) this._startThinking(game, Utils.rand(0.4, 0.8));
      }
      return;
    }
    if (this.state === 'think') {
      this.timer -= dt;
      if (this.timer <= 0) this.state = 'aim';
      return;
    }
    if (this.state === 'aim') {
      const daz = V3.angleDiff(t.azimuth, this.targetAz);
      const del = this.targetEl - t.angle;
      const dp = this.targetPower - t.power;
      t.azimuth = V3.wrapDeg(t.azimuth + Utils.clamp(daz, -90 * dt, 90 * dt));
      t.angle += Utils.clamp(del, -50 * dt, 50 * dt);
      t.power += Utils.clamp(dp, -55 * dt, 55 * dt);
      if (Math.abs(daz) < 0.4 && Math.abs(del) < 0.4 && Math.abs(dp) < 0.6) {
        t.azimuth = this.targetAz;
        t.angle = this.targetEl;
        t.power = this.targetPower;
        this.state = 'done';
        game.fire(t);
      }
    }
  }

  _evaluatePosition(game, x, z) {
    const ter = game.terrain;
    if (x < 60 || x > MAP3D - 60 || z < 60 || z > MAP3D - 60) return -1000;
    const y = ter.heightAt(x, z);
    let score = y * 0.45;
    const g = ter.gradientAt(x, z, 12);
    score -= Math.hypot(g.x, g.z) * 24 * 3.5;
    for (const h of game.hazards) {
      if (h.dead || h.x === undefined) continue;
      const d = V3.dist2D(x, z, h.x, h.z);
      if (d < 120) score -= (120 - d) * 4.5;
    }
    for (const t of game.tanks) {
      if (t === this.tank || !t.alive) continue;
      const d = V3.dist2D(x, z, t.x, t.z);
      if (d < 110) score -= (110 - d) * 2.5;
    }
    return score;
  }

  /* ---------- weapon selection (mirrors the classic bots) ---------- */

  /** EMP the enemy hiding behind a shield or magnetic field (when it's far enough not to fry ourselves). */
  _considerEmp(game) {
    const t = this.tank;
    if (t.ammo('emp') <= 0 || t.buried) return;
    const guarded = game.tanks.filter(o => o.alive && o !== t && (o.shield || o.hasUpgrade('magshield')) && !o.empd &&
      V3.dist2D(t.x, t.z, o.x, o.z) > EMP_DEF3D.radius + 60);
    if (guarded.length && Math.random() < 0.55) t.selectedWeapon = 'emp';
  }

  /** Put an inflatable decoy up off to one side, if there isn't one of ours standing already. */
  _considerDecoy(game) {
    const t = this.tank;
    if (t.type === 'novice' || t.ammo('decoy') <= 0 || t.buried || t.selectedWeapon === 'emp') return;
    if (game.hazards.some(h => h.kind === 'decoy' && !h.dead && h.owner === t)) return;
    const enemies = game.tanks.filter(o => o.alive && o !== t);
    if (!enemies.length || Math.random() > 0.35) return;
    enemies.sort((a, b) => V3.dist2D(t.x, t.z, a.x, a.z) - V3.dist2D(t.x, t.z, b.x, b.z));
    const e = enemies[0];
    const b = Math.atan2(e.z - t.z, e.x - t.x) + (Math.random() < 0.5 ? 1 : -1) * Utils.rand(1.1, 1.9);
    const d = Utils.rand(120, 170);
    const x = Utils.clamp(t.x + Math.cos(b) * d, 50, MAP3D - 50), z = Utils.clamp(t.z + Math.sin(b) * d, 50, MAP3D - 50);
    this._decoyPoint = { x, z, cy: game.terrain.heightAt(x, z) + 2 };
    t.selectedWeapon = 'decoy';
  }

  _pickWeapon() {
    const t = this.tank;
    let owned = t.ownedWeapons();
    // tools rather than weapons: only a deliberate choice (see _considerDecoy) fires these
    if (t.type !== 'novice') {
      const tools = owned.filter(w => w.id !== 'decoy' && w.id !== 'teleport');
      if (tools.length) owned = tools;
    }
    if (t.buried) {
      owned = owned.filter(w => w.id !== 'dirt' && w.id !== 'megadirt');
      const safe = owned.filter(w => w.id === 'missile' || w.id === 'railgun' || w.id === 'laser');
      if (safe.length) { t.selectedWeapon = safe[0].id; return; }
    }
    const pick = this.profile.weaponPick;
    const score = w => (w.dmg || 0) * (1 + (w.radius || 0) / 60);
    let chosen = owned[0];
    if (pick === 'random') chosen = Utils.choice(owned);
    else if (pick === 'mid') {
      const real = owned.filter(w => (w.dmg || 0) > 0).sort((a, b) => score(b) - score(a));
      chosen = real[Math.min(real.length - 1, Utils.randInt(0, 1))] || owned[0];
    } else {
      const pref = pick === 'heavy'
        ? ['neutron', 'thermo', 'meteor', 'singularity', 'carpet', 'kinetic', 'tacnuke', 'napalmmirv', 'railgun', 'mirv', 'babynuke', 'homing', 'laser']
        : ['tacnuke', 'railgun', 'mirv', 'napalmmirv', 'homing', 'babynuke', 'laser', 'thermo', 'singularity'];
      chosen = null;
      for (const id of pref) { const w = owned.find(o => o.id === id); if (w) { chosen = w; break; } }
      if (!chosen) chosen = owned.filter(w => (w.dmg || 0) > 0).sort((a, b) => score(b) - score(a))[0] || owned[0];
    }
    t.selectedWeapon = (chosen || owned[0]).id;
  }

  /* ---------- three-axis ballistic planning ---------- */

  _plan(game) {
    const t = this.tank;
    const enemies = game.tanks.filter(o => o.alive && o !== t);
    if (!enemies.length) { this.targetAz = t.azimuth; this.targetEl = 45; this.targetPower = 50; return; }
    // enemy decoys read as real contacts on the targeting scope
    const contacts = enemies.concat(game.hazards.filter(h => h.kind === 'decoy' && !h.dead && h.owner !== t));
    let target;
    const emp = t.selectedWeapon === 'emp';
    const guarded = emp ? enemies.filter(o => o.shield || o.hasUpgrade('magshield')) : [];
    if (t.selectedWeapon === 'decoy' && this._decoyPoint) target = this._decoyPoint;
    else if (guarded.length) {
      guarded.sort((a, b) => V3.dist2D(t.x, t.z, a.x, a.z) - V3.dist2D(t.x, t.z, b.x, b.z));
      target = guarded[0];
    } else if (t.type === 'novice') target = Utils.choice(contacts);
    else {
      contacts.sort((a, b) => V3.dist2D(t.x, t.z, a.x, a.z) - V3.dist2D(t.x, t.z, b.x, b.z));
      target = contacts[0];
    }
    const p = this.profile;
    const useWind = p.wind === 'sim';
    const def = ItemCatalog.weapon(t.selectedWeapon);
    const tx = target.x, ty = target.cy, tz = target.z;
    const bearing = V3.bearing(t.x, t.z, tx, tz);

    let best = { err: 1e9, az: bearing, el: 45, pw: 60, hit: null };
    const evaluate = (az, el, pw) => {
      el = Utils.clamp(el, 2, 88);
      pw = Utils.clamp(pw, 10, 100);
      const hit = game.simulateShot(t, az, el, pw, useWind, def);
      if (!hit) return 1e9;
      if (V3.dist(hit.x, hit.y, hit.z, t.x, t.y, t.z) < (emp ? EMP_DEF3D.radius + 40 : 55)) return 1e9;
      const err = V3.dist(hit.x, hit.y, hit.z, tx, ty, tz);
      if (err < best.err) best = { err, az: V3.wrapDeg(az), el, pw, hit };
      return err;
    };

    // coarse elevation x power sweep along the bearing
    for (let el = 6; el <= 84; el += 6) for (let pw = 22; pw <= 100; pw += 9) evaluate(bearing, el, pw);

    // crosswind correction: steer the azimuth against the observed drift
    if (useWind) {
      for (let pass = 0; pass < 2 && best.hit; pass++) {
        const hb = V3.bearing(t.x, t.z, best.hit.x, best.hit.z);
        const corr = V3.angleDiff(hb, bearing);
        if (Math.abs(corr) < 0.5) break;
        const az = V3.wrapDeg(best.az + corr);
        const b0 = { ...best };
        for (let el = b0.el - 12; el <= b0.el + 12; el += 4) {
          for (let pw = b0.pw - 18; pw <= b0.pw + 18; pw += 6) evaluate(az, el, pw);
        }
      }
    }

    // pattern search over (azimuth, elevation, power)
    if (p.refine >= 1) {
      let s = { az: 4, el: 4, pw: 5 };
      const minAz = p.refine >= 2 ? 0.08 : 0.6;
      let guard = 80;
      while (guard-- > 0 && s.az >= minAz) {
        const c = { ...best };
        const before = best.err;
        evaluate(c.az + s.az, c.el, c.pw); evaluate(c.az - s.az, c.el, c.pw);
        evaluate(c.az, c.el + s.el, c.pw); evaluate(c.az, c.el - s.el, c.pw);
        evaluate(c.az, c.el, c.pw + s.pw); evaluate(c.az, c.el, c.pw - s.pw);
        if (best.err >= before - 1e-6) { s = { az: s.az / 2, el: s.el / 2, pw: s.pw / 2 }; }
        if (best.err < 3) break;
      }
    }

    let az = best.az, el = best.el, pw = best.pw;

    // amateur: one rough look at the wind instead of a full search —
    // eyeball the drift of the calm-air solution and correct most of it
    if (p.wind === 'power') {
      const h = game.simulateShot(t, az, el, pw, true, def);
      if (h) {
        const corr = V3.angleDiff(V3.bearing(t.x, t.z, h.x, h.z), bearing);
        az += corr * 0.75;
        const want = V3.dist2D(t.x, t.z, tx, tz), got = Math.max(30, V3.dist2D(t.x, t.z, h.x, h.z));
        pw *= 1 + (Math.sqrt(want / got) - 1) * 0.75;
      }
    }

    // azimuth error scales lateral misses with range, so it's kept tighter
    // shorted by an EMP: aiming by eye, three times the error
    const fried = t.shortedTurn ? 3 : 1;
    az += Utils.rand(-p.errAngle, p.errAngle) * 0.35 * fried;
    el += Utils.rand(-p.errAngle, p.errAngle) * 0.6 * fried;
    pw += Utils.rand(-p.errPower, p.errPower) * fried;
    this.targetAz = V3.wrapDeg(az);
    this.targetEl = Utils.clamp(el, 1, 89);
    this.targetPower = Utils.clamp(pw, 10, 100);
  }
}

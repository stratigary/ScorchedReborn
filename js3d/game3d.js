'use strict';
/* ===== 3D game conductor: rounds, turns, physics, combat resolution =====
 * Mirrors the classic Game's state machine (shop -> rounds -> turns ->
 * fire beat -> simulation -> settle) on a 3D heightfield. Rendering lives
 * in render3d.js / hud3d.js; this file is pure simulation and runs headless.
 */

const FIRE_BEAT3D = 0.42;
// nuclear launch countdown (real seconds): the siren winds up while the world slows and holds its breath
const SKIP_LIMIT3D = 60 * 60 * 3;   // ticks: a skipped round that hasn't ended by now is decided on points
const NUKE_WINDUP3D = { babynuke: 2.2, tacnuke: 2.6, neutron: 3.0, thermo: 3.4 };

class Game3D {
  constructor() {
    this.settings = { sound: true };
    this.tanks = [];
    this.projectiles = [];
    this.hazards = [];
    this.terrain = null;
    this.theme = THEMES[0];
    this.theme3d = theme3dExtra(this.theme);
    this.round = 1;
    this.totalRounds = 6;
    this.turnIdx = 0;
    this.wind = { x: 0, z: 0 };
    this.phase = 'idle';   // aim | delay | sim | roundend | shop | over
    this.delayTimer = 0;
    this.settleTimer = 0;
    this.terrainWait = 0;
    this.banner = null;
    this.time = 0;
    this.ai = new Map();
    this.events = [];      // camera / renderer cues, drained by the renderer
    this._pendingShooter = null;
    this.awaitingConfirm = false;
    // audio listener (updated by the renderer from the camera)
    this.listener = { x: MAP3D / 2, z: MAP3D / 2, rx: 1, rz: 0 };

    this.onShop = null;
    this.onGameOver = null;
    this.onConfirm = null;

    this.timeScale = 1;      // < 1 during the kill cam's slow motion and a nuke's countdown
    this.nukeWindup = null;  // {tank, def, t, dur}: a nuclear launch counting down
    this.fastForward = 1;    // 1, 3 or 6 while only the computers are left fighting
    this.skipping = false;   // resolving the rest of the round off-screen
    this.killcam = null;     // {victim, killer, weapon, x,y,z, stage: 'pre'|'post', t}
    this._pendingBlasts = []; // chain reactions (toxic barrels) {t, x, y, z}
    this._sceneryVer = -1;
    this._sceneryAcc = 0;
    this._trail = null;      // last-shot path being recorded {tank, shell, points}
  }

  /** Map a world point to the classic 0..1600 stereo-pan coordinate. */
  panX(x, z) {
    const L = this.listener;
    const side = (x - L.x) * L.rx + (z - L.z) * L.rz;
    return Utils.clamp(800 + side * 1.1, 0, 1600);
  }

  _event(type, data = {}) {
    data.type = type;
    this.events.push(data);
    if (this.events.length > 64) this.events.shift();
  }

  /* ================= match / round lifecycle ================= */

  newMatch(config) {
    this.settings.sound = config.sound !== false;
    this.settings.noLevels = !!config.noLevels;
    this.settings.weather = config.weather || 'random';
    this.settings.mode = config.mode || 'standard';
    if (this.settings.mode === 'windstorm') this.settings.weather = 'wtf';
    this.totalRounds = config.rounds || 6;
    this.round = 1;
    this.tanks = config.players.map((p, i) => {
      const t = new Tank3D({
        name: p.name,
        color: p.type === 'behemoth' ? '#ff1100' : PLAYER_COLORS[i % PLAYER_COLORS.length],
        type: p.type,
        cash: config.startCash !== undefined ? config.startCash : 10000,
      });
      t.gatesOff = this.settings.noLevels;
      if (!this.settings.noLevels) {
        const prof = SaveSystem.getProfile(t.name);
        if (prof) { t.xp = prof.xp; t.level = levelForXP(t.xp); }
      }
      return t;
    });
    this.ai.clear();
    for (const t of this.tanks) if (t.isBot) this.ai.set(t, new AIController3D(t));
    FX3D.reset();
    this._matchStarted = false;
    this.phase = 'shop';
    for (const t of this.tanks) if (t.isBot) { botShop(t, this); botShopEmp3D(t); }
    if (this.onShop) this.onShop(); else this.nextRound();
  }

  nextRound() {
    if (this._matchStarted) this.round++;
    else this._matchStarted = true;
    this.startRound();
  }

  upcomingRound() { return this._matchStarted ? this.round + 1 : this.round; }

  startRound() {
    this.theme = themeForRound(this.round);
    this.theme3d = theme3dExtra(this.theme);
    this.terrain = new Terrain3D();
    if (this.settings.mode === 'windstorm') {
      this.settings.weather = 'wtf';
      this.terrain.generateStructures('windstorm');
    }
    this.terrain.setStyle(this.theme.id);
    this.terrain.generateScenery();
    this.projectiles = [];
    this.hazards = [];
    this._pendingBlasts = [];
    this.killcam = null;
    this.nukeWindup = null;
    this.fastForward = 1;
    this._endSkip();
    this.timeScale = 1;
    Replay3D.clear();
    FX3D.reset();
    AudioEngine.humReset();
    WeaponSFX3D.stopAll();

    // tanks on a jittered ring around the centre, in shuffled order
    const n = this.tanks.length;
    const c = MAP3D / 2;
    const start = Math.random() * TAU;
    const order = this.tanks.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = Utils.randInt(0, i); [order[i], order[j]] = [order[j], order[i]]; }
    order.forEach((ti, slot) => {
      const t = this.tanks[ti];
      const a = start + slot * TAU / n + Utils.rand(-0.25, 0.25) * (TAU / n);
      const rad = MAP3D * Utils.rand(0.27, 0.38);
      t.x = Utils.clamp(c + Math.cos(a) * rad, 90, MAP3D - 90);
      t.z = Utils.clamp(c + Math.sin(a) * rad, 90, MAP3D - 90);
      this._flattenPad(t.x, t.z, t.isBoss ? 30 : 20);
      this.terrain.clearSceneryNear(t.x, t.z, t.isBoss ? 70 : 56);
      t.y = this.terrain.heightAt(t.x, t.z);
      t.lastShot = null;
      t.health = t.isBoss ? 600 : 100; t.alive = true;
      t.vy = 0; t.falling = false; t.buried = false; t.chuteActive = false;
      t.shorted = false; t.shortedTurn = false;
      t.azimuth = V3.bearing(t.x, t.z, c, c);
      t.heading = Utils.deg2rad(t.azimuth);
      t.angle = 45;
      t.lastImpact = null;
      const nrm = this.terrain.normalAt(t.x, t.z);
      t.tilt.x = nrm.x; t.tilt.z = nrm.z;
      t.roundDamage = 0; t.roundKills = 0;
      t.fuel = 100;
      if (t.ammo('superfuel') > 0) { t.consumeAmmo('superfuel'); t.fuel += 100; }
      t.maxFuel = t.fuel;
      t.shield = null;
      if (t.isBoss) t.shield = { hp: 300, max: 300 };
      else if (t.predeployShield) { t.shield = { hp: 100, max: 100 }; t.predeployShield = false; }
    });

    this.turnIdx = Utils.randInt(0, n - 1);
    this.banner = { text: `ROUND ${this.round} / ${this.totalRounds}`, sub: this.theme.name, timer: 2.6 };
    this.randomizeWind();
    this._event('round');
    this.startTurn();
  }

  _flattenPad(x, z, r) {
    const ter = this.terrain;
    const ground = ter.heightAt(x, z);
    const R = ter._cellRange(x, z, r);
    for (let j = R.j0; j <= R.j1; j++) {
      for (let i = R.i0; i <= R.i1; i++) {
        const d = Math.hypot(i * CELL3D - x, j * CELL3D - z);
        if (d > r) continue;
        const k = j * VERTS3D + i;
        const w = 0.85 * (1 - Utils.smoothstep(d / r) * 0.6);
        ter.h[k] = Math.max(ter.floor[k], Utils.lerp(ter.h[k], ground, w));
      }
    }
    ter._markDirty(R.i0, R.j0, R.i1, R.j1);
    ter._relaxRect = null;
  }

  randomizeWind() {
    const mode = this.settings.weather || 'random';
    const max = this.theme.windMax;
    let mag;
    if (mode === 'calm') mag = 0;
    else if (mode === 'windy') mag = Utils.rand(0.6, 1.0) * max;
    else if (mode === 'wtf') mag = Utils.rand(0.5, 3.0) * max;
    else { mag = Math.random() * max; if (mag < 0.4) mag = 0; }
    const a = Math.random() * TAU;
    this.wind = { x: Math.cos(a) * mag, z: Math.sin(a) * mag };
  }

  get windSpeed() { return Math.hypot(this.wind.x, this.wind.z); }

  /** Wind at a point; WTF weather adds travelling gust waves. */
  windAt(x, y, z) {
    if (this.settings.weather !== 'wtf') return this.wind;
    const t = this.time;
    const s = this.windSpeed || 1;
    const ux = this.wind.x / s || 1, uz = this.wind.z / s || 0;
    const gust = Math.sin(x * 0.004 + t * 3.5) * 11;
    const cross = Math.sin(z * 0.004 + t * 2.7) * 6;
    return { x: this.wind.x + ux * gust - uz * cross, z: this.wind.z + uz * gust + ux * cross };
  }

  get activeTank() { return this.tanks[this.turnIdx]; }

  startTurn() {
    this.phase = 'aim';
    this.settleTimer = 0;
    const t = this.activeTank;
    // an EMP hit lasts for the victim's next turn: no driving, shields or targeting
    for (const o of this.tanks) o.shortedTurn = false;
    if (t.shorted && t.alive) {
      t.shorted = false;
      t.shortedTurn = true;
      const a = Math.random() * TAU, m = Math.random() * (this.theme.windMax || 10);
      t.fakeWind = { x: Math.cos(a) * m, z: Math.sin(a) * m };   // what the fried sensors claim
      FX3D.addBubble(t.x, t.y + 50, t.z, Utils.choice(['Systems down!', 'Everything is beeping!', 'Nothing works!', 'Rebooting...']), 2.6, { follow: t, color: '#9fe8ff' });
    }
    if (t.isBoss && t.alive) {
      if (!t.shield) t.shield = { hp: 50, max: 300 };
      else { t.shield.max = 300; t.shield.hp = Math.min(300, t.shield.hp + 50); Audio3D.shieldUp(t.x, t.cy, t.z); }
    }
    this._event('turn', { tank: t });
    if (t.isBot) this.ai.get(t).beginTurn(this);
    SaveSystem.saveMatch(this);
  }

  nextTurn() {
    if (this.checkRoundEnd()) return;
    this.randomizeWind();
    for (let i = 1; i <= this.tanks.length; i++) {
      const idx = (this.turnIdx + i) % this.tanks.length;
      if (this.tanks[idx].alive) { this.turnIdx = idx; break; }
    }
    this.startTurn();
  }

  checkRoundEnd() {
    const alive = this.tanks.filter(t => t.alive);
    if (alive.length > 1) return false;
    this.phase = 'roundend';
    this.delayTimer = 2.8;
    const winner = alive[0] || null;
    this.banner = {
      text: winner ? `${winner.name} WINS ROUND ${this.round}!` : `ROUND ${this.round}: MUTUAL DESTRUCTION`,
      sub: '', timer: 2.8,
    };
    for (const t of this.tanks) {
      // interest on the war chest, then survival / win pay that grows every round
      if (isFinite(t.cash) && t.cash > 0) t.cash += Math.round(t.cash * BALANCE.interest);
      if (t.alive) { this._award(t, 50, BALANCE.survival + roundBonus(this.round)); t.score += 100; }
      if (t === winner) { this._award(t, 100, BALANCE.win + roundBonus(this.round)); t.score += 150; }
      if (!this.settings.noLevels) SaveSystem.saveProfile(t.name, t.xp);
    }
    this._event('roundend', { winner });
    return true;
  }

  _afterRoundEnd() {
    if (this.round >= this.totalRounds) { this.endMatch(); return; }
    WeaponSFX3D.stopAll();
    this.phase = 'shop';
    for (const t of this.tanks) if (t.isBot) { botShop(t, this); botShopEmp3D(t); }
    SaveSystem.saveMatch(this);
    if (this.onShop) this.onShop();
  }

  endMatch() {
    this.phase = 'over';
    SaveSystem.clearMatch();
    WeaponSFX3D.stopAll();
    if (!this.settings.noLevels) for (const t of this.tanks) SaveSystem.saveProfile(t.name, t.xp);
    const standings = [...this.tanks].sort((a, b) => b.score - a.score)
      .map(t => ({ name: t.name, score: t.score, level: t.level, color: t.color, type: t.type }));
    if (this.onGameOver) this.onGameOver(standings);
  }

  /* ================= firing pipeline ================= */

  fire(tank) {
    if (this.phase !== 'aim' || tank !== this.activeTank || !tank.alive || this.awaitingConfirm) return;
    const def = ItemCatalog.weapon(tank.selectedWeapon);
    if (!def || tank.ammo(def.id) <= 0) { AudioEngine.error(); return; }
    if (def.confirm && !tank.isBot && this.onConfirm) {
      this.awaitingConfirm = true;
      this.onConfirm(pickConfirmMessage(), def,
        () => { this.awaitingConfirm = false; this._beginFire(tank, def); },
        () => { this.awaitingConfirm = false; AudioEngine.click(); });
      return;
    }
    this._beginFire(tank, def);
  }

  _beginFire(tank, def) {
    if (this.phase !== 'aim' || tank !== this.activeTank || !tank.alive) return;
    this.phase = 'delay';
    this.delayTimer = FIRE_BEAT3D;
    this._pendingShooter = tank;
    if (def.nuclear && this.fastForward === 1 && !this.skipping) this._beginNukeWindup(tank, def);
    FX3D.addBubble(tank.x, tank.y + 50, tank.z, pickFireSaying(def.bubble), (this.nukeWindup ? this.nukeWindup.dur * 0.3 : FIRE_BEAT3D) + 1.1, { follow: tank });   // game time: the countdown runs at ~0.3x
  }

  /**
   * A nuke doesn't just go: the air-raid siren starts wailing, the world
   * slows to a crawl and holds still for a breath, then the gun fires and the
   * shell carries the siren up with it.
   */
  _beginNukeWindup(tank, def) {
    const dur = NUKE_WINDUP3D[def.id] || 2.6;
    this.nukeWindup = { tank, def, t: 0, dur };
    this.banner = { text: '\u2622 NUCLEAR LAUNCH \u2622', sub: def.name.toUpperCase() + '  \u00b7  ' + tank.name, timer: dur + 0.6, nuke: true };
    WeaponSFX3D.armSiren(def);
    Audio3D.brace(dur);
    this._event('nukeWindup', { tank, def, dur });
  }

  /** Countdown slow motion: ease down to a crawl, then all but freeze just before launch. */
  _windupScale(w) {
    const ss = (a, b, x) => { const u = Utils.clamp((x - a) / (b - a), 0, 1); return u * u * (3 - 2 * u); };
    const crawl = Utils.lerp(1, 0.35, ss(0, 0.5, w.t));
    return Utils.lerp(crawl, 0.12, ss(w.dur - 0.75, w.dur - 0.3, w.t));
  }

  /** Slow motion that should be heard: the kill cam's, not the countdown's (the siren stays true). */
  get audioTimeScale() { return this.nukeWindup ? 1 : this.timeScale; }

  _spawnShot() {
    const tank = this._pendingShooter;
    this._pendingShooter = null;
    if (this.nukeWindup) {
      this.nukeWindup = null;
      this.timeScale = 1;
      if (this.banner && this.banner.nuke) this.banner.timer = Math.min(this.banner.timer, 0.5);
    }
    if (!tank || !tank.alive) { WeaponSFX3D.armSiren(null); this.phase = 'sim'; return; }
    const def = ItemCatalog.weapon(tank.selectedWeapon);
    tank.consumeAmmo(def.id);
    Replay3D.begin(this, tank, def);
    // from here the shell in flight keeps the siren going
    WeaponSFX3D.armSiren(null);

    if (tank.buried) {
      this.terrain.crater(tank.x, tank.y + 10, tank.z, 24);
      FX3D.dirtBurst(tank.x, tank.y + 10, tank.z, 24, this.theme.soilTop);
      tank._updateBuried(this.terrain);
    }

    this.phase = 'sim';
    this.settleTimer = 0;
    this.terrainWait = 0;
    // The Refund: a coin flip between a jackpot round and a shell that goes off in the breech
    let firedDef = def;
    if (def.gamble) {
      const m0 = tank.muzzle(0);
      if (Math.random() < 0.5) {
        FX3D.addBubble(tank.x, tank.y + 56, tank.z, 'Refund DENIED.', 2.2, { follow: tank, color: '#ff9090' });
        WeaponSFX3D.special(def, m0.x, m0.y, m0.z, 0);
        this.applyExplosion(m0.x, m0.y, m0.z, { id: def.id, name: def.name, dmg: def.selfDmg || 45, radius: def.radius }, tank, { direct: tank });
        this._event('shot', { shell: null, tank });
        return;
      }
      firedDef = Object.assign({}, def, { dmg: def.jackpotDmg || 90, jackpot: true });
      FX3D.addBubble(tank.x, tank.y + 56, tank.z, 'JACKPOT ROUND!', 2.2, { follow: tank, color: '#7dff9a' });
      WeaponSFX3D.special(def, m0.x, m0.y, m0.z, 1);
    }
    {
      const m0 = tank.muzzle(0);
      if (!WeaponSFX3D.launch(def, m0.x, m0.y, m0.z)) {
        Audio3D.launch(m0.x, m0.y, m0.z, Utils.clamp((def.radius || 24) / 80, 0.3, 1) * (tank.isBoss ? 1.3 : 1), def.special === 'railgun' ? 'rail' : 'cannon');
      }
    }

    let speed = tank.power * SPEED_PER_POWER3D;
    if (def.special === 'railgun') speed = Math.max(speed * 2.6, 1600);
    const offsets = tank.isBoss ? [-5, 0, 5] : [0];
    let first = null;
    for (const off of offsets) {
      const m = tank.muzzle(off);
      const p = new Shell3D(firedDef, m.x, m.y, m.z, m.dx * speed, m.dy * speed, m.dz * speed, tank, this);
      this.projectiles.push(p);
      if (!first) first = p;
      FX3D.ring(m.x, m.y, m.z, 20, 0.22, '#ffe9a0', false);
      FX3D.light(m.x, m.y, m.z, '#ffd27a', 4, 160, 0.15);
      for (let i = 0; i < 10; i++) {
        const s = Utils.rand(60, 220);
        FX3D.spawn({
          x: m.x, y: m.y, z: m.z,
          vx: m.dx * s + Utils.rand(-40, 40), vy: m.dy * s + Utils.rand(-40, 40), vz: m.dz * s + Utils.rand(-40, 40),
          life: Utils.rand(0.12, 0.3), size: Utils.rand(3, 6),
          color: Utils.choice(['#fff3c0', '#ffc24a', '#ffffff']), grav: 0, kind: 'spark',
        });
      }
      for (let i = 0; i < 5; i++) FX3D.smokePuff(m.x, m.y, m.z, 'rgba(210,210,210,0.4)', Utils.rand(8, 14));
    }
    FX3D.addShake(3);
    this._event('shot', { shell: first, tank });
    // remember this shot's path so the shooter sees it next turn
    tank.lastShot = { az: tank.azimuth, el: tank.angle, power: tank.power, weapon: def.name, points: [] };
    this._trail = { tank, shell: first, acc: 0 };
  }

  /* ================= combat resolution ================= */

  applyExplosion(x, y, z, def, owner, { direct = null, isSub = false, sfx = 'impact', sfxMeta = 1, silent = false } = {}) {
    const r = def.radius || 24;
    this.terrain.crater(x, y, z, r * 0.92);
    FX3D.explosion(x, y, z, r, this.theme.soilTop, { nuclear: !!def.nuclear });
    this._blastScenery(x, y, z, r);
    Replay3D.noteBlast();
    FX3D.addShake(def.shake || r * 0.12);
    if (!silent) {
      // weapons are voiced by sfx.js (via WeaponSFX3D); anything else, or no sfx.js, by Audio3D
      const size = Utils.clamp(r / 110, 0.15, 1.2);
      const handled = sfx === 'special' ? WeaponSFX3D.special(def, x, y, z, sfxMeta) : WeaponSFX3D.impact(def, x, y, z, size);
      if (!handled) Audio3D.explosion(x, y, z, size, { nuclear: !!def.nuclear });
    }
    if (def.flash) { FX3D.flash(1.4); FX3D.addShake(30); }
    if (def.nuclear) {
      FX3D.nukeDim(r >= 100 ? 0.8 : r >= 55 ? 0.68 : 0.55);
      FX3D.ring(x, y, z, r * 3.6, 1.0, 'rgba(255,240,200,0.9)', true);
      FX3D.mushroom(x, y, z, r);
      FX3D.light(x, y + r, z, '#ffd9a0', 30 + r * 0.3, r * 14, 1.6);
    }
    for (const t of this.tanks) {
      if (!t.alive) continue;
      const d = V3.dist(x, y, z, t.x, t.cy, t.z);
      const reach = r + t.radius;
      if (d > reach) continue;
      const falloff = 1 - Math.max(0, d - r * 0.3) / (reach - r * 0.3);
      const dmg = (def.dmg || 0) * Utils.clamp(falloff, 0.08, 1);
      const isDirect = (direct === t) || d < r * 0.35;
      if (dmg > 0) this.damageTank(t, dmg, owner, isDirect);
    }
    this._popDecoys(x, y, z, r, def.dmg || 0);
    this._checkDeaths(owner);
    this._event('explosion', { x, y, z, r, nuclear: !!def.nuclear, isSub });
  }

  /** Decoys are physical: a blast close enough bursts them. */
  _popDecoys(x, y, z, r, dmg) {
    for (const hz of this.hazards) {
      if (hz.kind !== 'decoy' || hz.dead) continue;
      const d = V3.dist(x, y, z, hz.x, hz.cy, hz.z);
      if (d < r + 16) hz.hit(Math.max(dmg, 10) * Utils.clamp(1 - d / (r + 16), 0.2, 1), this);
    }
  }

  /**
   * EMP: no blast, no crater. Every tank in reach loses its shield, its
   * magnetic field goes dead and it is shorted for its next turn.
   */
  applyEmp(x, y, z, def, owner) {
    const r = def.radius || 130;
    Replay3D.noteBlast();
    FX3D.ring(x, y + 2, z, r, 0.55, '#bfe8ff', true);
    FX3D.ring(x, y + 18, z, r * 0.55, 0.35, '#ffffff', false);
    FX3D.light(x, y + 25, z, '#8fd0ff', 9, r * 4, 0.45);
    FX3D.flash(0.18);
    FX3D.addShake(3);
    for (let i = 0; i < 70; i++) {
      const a = Math.random() * TAU, s = Utils.rand(180, 520);
      FX3D.spawn({
        x, y: y + 6, z, vx: Math.cos(a) * s, vy: Utils.rand(10, 170), vz: Math.sin(a) * s,
        life: Utils.rand(0.25, 0.7), size: Utils.rand(2.5, 5), grav: 0.3, kind: 'spark',
        color: Utils.choice(['#ffffff', '#bfe8ff', '#7fb8ff', '#d6c8ff']),
      });
    }
    Audio3D.emp(x, y, z);
    for (const t of this.tanks) {
      if (!t.alive) continue;
      if (V3.dist(x, y, z, t.x, t.cy, t.z) > r + t.radius) continue;
      const hadShield = !!t.shield;
      const sr = hadShield ? t.shieldRadius() : 22 * t.scale;
      t.shield = null;
      t.shorted = true;
      FX3D.ring(t.x, t.cy, t.z, sr * 1.3, 0.4, hadShield ? '#9fe8ff' : '#d6c8ff', false);
      for (let i = 0; i < 24; i++) {
        const a = Math.random() * TAU, e = Utils.rand(-0.4, 1), s = Utils.rand(60, 220);
        FX3D.spawn({
          x: t.x + Math.cos(a) * sr * 0.6, y: t.cy + e * sr * 0.5, z: t.z + Math.sin(a) * sr * 0.6,
          vx: Math.cos(a) * s, vy: Utils.rand(-40, 120), vz: Math.sin(a) * s,
          life: Utils.rand(0.2, 0.55), size: Utils.rand(2, 4), grav: 0.2, kind: 'spark', color: Utils.choice(['#e8f7ff', '#59c2ff', '#7fb8ff']),
        });
      }
      Audio3D.zap(t.x, t.cy, t.z, hadShield);
      FX3D.addBubble(t.x, t.y + 50, t.z, hadShield ? 'Shields down!' : 'Bzzt!', 2.2, { follow: t, color: '#9fe8ff' });
      if (owner && t !== owner) { owner.score += hadShield ? 20 : 10; this._award(owner, hadShield ? 25 : 12, hadShield ? 400 : 150); }
    }
    this._event('explosion', { x, y, z, r: r * 0.35, nuclear: false, isSub: false });
  }

  applyNeutron(x, y, z, def, owner) {
    const r = def.radius || 195;
    this.terrain.crater(x, y, z, r * 0.92);
    this._blastScenery(x, y, z, r);
    Replay3D.noteBlast();
    FX3D.explosion(x, y, z, r, this.theme.soilTop, { nuclear: true, color: '#d8ffb0' });
    FX3D.explosion(x, y, z, r * 0.6, this.theme.soilTop, { nuclear: true, color: '#d8ffb0' });
    FX3D.mushroom(x, y, z, r);
    FX3D.addShake(def.shake || 64);
    FX3D.flash(2.4);
    FX3D.nukeDim(0.9);
    FX3D.tintAlpha = 0.5;
    FX3D.ring(x, y, z, r * 3.2, 1.1, 'rgba(255,255,255,0.95)', true);
    FX3D.ring(x, y, z, MAP3D * 1.2, 2.6, 'rgba(120,255,120,0.9)', true);
    FX3D.ring(x, y, z, MAP3D * 1.5, 3.4, 'rgba(190,255,170,0.8)', false);
    FX3D.light(x, y + r, z, '#c8ffb0', 60, MAP3D * 2, 2.4);
    if (!WeaponSFX3D.impact(def, x, y, z, 1.2)) Audio3D.explosion(x, y, z, 1.2, { kind: 'neutron' });
    this.hazards.push(new NeutronPulse3D(x, y, z, this));

    const mapDiag = MAP3D * Math.SQRT2;
    const radNear = def.radNear || 90, radFar = def.radFar || 40;
    for (const t of this.tanks) {
      if (!t.alive) continue;
      const d = V3.dist(x, y, z, t.x, t.cy, t.z);
      const reach = r + t.radius;
      if (d <= reach) {
        const falloff = 1 - Math.max(0, d - r * 0.3) / (reach - r * 0.3);
        const blast = (def.dmg || 0) * Utils.clamp(falloff, 0.1, 1);
        if (blast > 0) this.damageTank(t, blast, owner, d < r * 0.35);
      }
      if (t === owner) continue;
      const frac = Utils.clamp(1 - d / mapDiag, 0, 1);
      const rad = Utils.lerp(radFar, radNear, frac);
      if (rad > 0) this.damageTank(t, rad, owner, false, false, true);
    }
    this._popDecoys(x, y, z, r, def.dmg || 0);
    this._checkDeaths(owner);
    this._event('explosion', { x, y, z, r, nuclear: true });
  }

  applyDirt(x, y, z, def) {
    this.terrain.mound(x, z, def.radius);
    FX3D.dirtBurst(x, y, z, def.radius, this.theme.soilTop);
    this.terrain.settleScenery();
    Replay3D.noteBlast();
    if (!WeaponSFX3D.impact(def, x, y, z, (def.radius || 30) / 110)) Audio3D.dirt(x, y, z, (def.radius || 30) / 70);
    FX3D.addShake(4);
    for (const t of this.tanks) if (t.alive) t._updateBuried(this.terrain);
    this._event('explosion', { x, y, z, r: def.radius });
  }

  applyFissure(x, y, z, vx, vz, def, owner) {
    const hl = Math.hypot(vx, vz) || 1;
    const ux = vx / hl, uz = vz / hl;
    const halfLen = 130;
    this.terrain.fissure(x, z, ux, uz, 14, halfLen);
    this._blastScenery(x, y, z, 30);
    Replay3D.noteBlast();
    FX3D.dirtBurst(x, y, z, 34, this.theme.soilTop);
    for (let s = -1; s <= 1; s += 0.5) FX3D.dirtBurst(x + ux * halfLen * s * 0.8, y, z + uz * halfLen * s * 0.8, 20, this.theme.soilTop);
    FX3D.addShake(10);
    if (!WeaponSFX3D.impact(def, x, y, z, 0.5)) Audio3D.explosion(x, y, z, 0.5, { kind: 'quake' });
    for (const t of this.tanks) {
      if (!t.alive) continue;
      const dx = t.x - x, dz = t.z - z;
      const along = Utils.clamp(dx * ux + dz * uz, -halfLen, halfLen);
      const d = Math.hypot(dx - ux * along, dz - uz * along);
      if (d < 26) this.damageTank(t, def.dmg * (1 - d / 30), owner, d < 8);
    }
    this._checkDeaths(owner);
    this._event('explosion', { x, y, z, r: 40 });
  }

  applyNapalm(x, y, z, owner, count = 30) {
    Replay3D.noteBlast();
    if (!WeaponSFX3D.impact('napalm', x, y, z, 0.4)) Audio3D.explosion(x, y, z, 0.45, { kind: 'napalm' });
    FX3D.addShake(5);
    FX3D.light(x, y + 10, z, '#ff8a20', 8, 300, 1.2);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * TAU;
      const up = Utils.rand(0.25, 0.9);
      const sp = Utils.rand(40, 230);
      this.hazards.push(new NapalmDrop3D(x, y + 4, z, Math.cos(a) * sp * (1 - up * 0.5), up * sp, Math.sin(a) * sp * (1 - up * 0.5), owner));
    }
    this._event('explosion', { x, y, z, r: 30 });
  }

  spawnVortex(x, y, z, def, owner) {
    this.hazards.push(new Vortex3D(x, y, z, def, owner));
    if (!WeaponSFX3D.special(def, x, y, z)) Audio3D.vortex(x, y, z);
    this._event('explosion', { x, y, z, r: 60 });
  }

  scheduleKineticRods(x, z, def, owner) {
    this.hazards.push(new RodStrike3D(x, z, def, owner));
    WeaponSFX3D.special(def, x, this.terrain.heightAt(x, z), z);
  }

  scheduleMaser(x, y, z, def, owner) {
    this.hazards.push(new MaserStrike3D(x, y, z, def, owner));
    if (!WeaponSFX3D.special(def, x, y, z)) Audio3D.maser(x, y, z);
  }

  /* ---------- the weapons shared with the classic game ---------- */

  /** Glacier Bomb: a small blast, then the ground around it freezes solid and slick for the rest of the round. */
  applyGlacier(x, y, z, def, owner, direct) {
    this.applyExplosion(x, y, z, def, owner, { direct });
    const R = def.freezeHalf || 110;
    if (!this.terrain.inBounds(x, z)) return;
    this.terrain.freeze(x, z, R);
    FX3D.ring(x, y + 2, z, R, 0.7, '#bfe8ff', true);
    FX3D.ring(x, y + 10, z, R * 0.6, 0.45, '#ffffff', false);
    FX3D.light(x, y + 30, z, '#bfe8ff', 6, R * 4, 0.6);
    for (let i = 0; i < 60; i++) {
      const a = Math.random() * TAU, rr = Math.sqrt(Math.random()) * R;
      const px = x + Math.cos(a) * rr, pz = z + Math.sin(a) * rr;
      if (!this.terrain.inBounds(px, pz)) continue;
      FX3D.spawn({
        x: px, y: this.terrain.heightAt(px, pz) + Utils.rand(0, 6), z: pz,
        vx: Utils.rand(-20, 20), vy: Utils.rand(20, 90), vz: Utils.rand(-20, 20),
        life: Utils.rand(0.5, 1.2), size: Utils.rand(2, 4), color: Utils.choice(['#dff4ff', '#ffffff', '#a8dcff']), grav: 0.25, kind: 'spark',
      });
    }
    // frozen trees: their fires go out
    for (const o of this.terrain.scenery) if (o.fire > 0 && Math.hypot(o.x - x, o.z - z) < R) o.fire = 0;
    for (const t of this.tanks) {
      if (t.alive && this.terrain.isIce(t.x, t.z)) FX3D.addBubble(t.x, t.y + 50, t.z, Utils.choice(['Brrr!', 'Ice? Really?', 'No grip!']), 2, { follow: t, color: '#bfe8ff' });
    }
  }

  /** Quake Charge: a small blast, then a shockwave rolls out, heaving the ground and throwing tanks. */
  applyQuake(x, y, z, def, owner, direct) {
    this.applyExplosion(x, y, z, def, owner, { direct });
    if (!this.terrain.inBounds(x, z)) return;
    this.hazards.push(new QuakeWave3D(x, y, z, def, owner));
    FX3D.ring(x, y + 2, z, def.quakeRange || 260, 0.7, 'rgba(200,170,120,0.9)', true);
    FX3D.addShake(26);
    if (!WeaponSFX3D.special(def, x, y, z)) Audio3D.explosion(x, y, z, 0.8, { kind: 'quake' });
  }

  /** Teleporter Round: the shooter reappears where the shell landed. */
  applyTeleport(x, y, z, def, owner, direct, vx = 0, vz = 0) {
    Replay3D.noteBlast();
    if (!owner || !owner.alive) return;
    const m = 24;
    let nx = x, nz = z;
    if (direct) {
      // landed on a tank: step back out of it, along the way the shell came in
      const hl = Math.hypot(vx, vz) || 1;
      const back = direct.radius + owner.radius + 6;
      nx = direct.x - vx / hl * back; nz = direct.z - vz / hl * back;
    }
    nx = Utils.clamp(nx, m, MAP3D - m); nz = Utils.clamp(nz, m, MAP3D - m);
    const from = { x: owner.x, y: owner.cy, z: owner.z };
    this._teleportFx(from.x, from.y, from.z);
    owner.x = nx; owner.z = nz;
    owner.y = this.terrain.heightAt(nx, nz);
    owner.vy = 0; owner.falling = false; owner.chuteActive = false;
    owner._updateBuried(this.terrain);
    owner.lastImpact = { x: nx, y: owner.y, z: nz };
    // whatever stood where it arrives is shoved aside
    this._blastScenery(nx, owner.y + 8, nz, 12);
    this._teleportFx(nx, owner.cy, nz);
    if (!WeaponSFX3D.impact(def, nx, owner.cy, nz, 0.2)) Audio3D.laser(nx, owner.cy, nz);
    FX3D.addBubble(nx, owner.y + 50, nz, Utils.choice(['Ta-da!', 'Surprise!', 'Did I leave the stove on?', 'Beam me down.']), 2.2, { follow: owner, color: '#d9b8ff' });
    this._event('teleport', { tank: owner, from });
    this._event('explosion', { x: nx, y: owner.y, z: nz, r: 20 });
  }

  _teleportFx(x, y, z) {
    FX3D.ring(x, y, z, 34, 0.45, '#bf8fff', false);
    FX3D.ring(x, y - 6, z, 28, 0.5, '#e0c8ff', true);
    FX3D.light(x, y + 10, z, '#bf8fff', 7, 260, 0.5);
    for (let i = 0; i < 28; i++) {
      const a = Math.random() * TAU, rr = Utils.rand(2, 16);
      FX3D.spawn({
        x: x + Math.cos(a) * rr, y: y + Utils.rand(-10, 30), z: z + Math.sin(a) * rr,
        vx: Math.cos(a) * 20, vy: Utils.rand(30, 140), vz: Math.sin(a) * 20,
        life: Utils.rand(0.35, 0.8), size: Utils.rand(2, 4), color: Utils.choice(['#d9b8ff', '#ffffff', '#9f7fff']), grav: -0.1, kind: 'spark',
      });
    }
  }

  /** Acid Rain Shell: a small blast and a drifting cloud of corrosive rain. */
  applyAcidRain(x, y, z, def, owner, direct) {
    this.applyExplosion(x, y, z, def, owner, { direct });
    this.hazards.push(new AcidStorm3D(x, Math.max(y, SEA3D), z, def, owner));
    this._event('explosion', { x, y, z, r: 70, hold: 3.6, wide: true });
  }

  /** Grappling Shot: a small blast; every other tank in reach is reeled in toward it. */
  applyGrapple(x, y, z, def, owner, direct) {
    this.applyExplosion(x, y, z, def, owner, { direct });
    const tug = new GrappleTug3D(x, y, z, def, owner, this);
    if (tug.count) this.hazards.push(tug);
    FX3D.ring(x, y + 2, z, (def.pullRadius || 150) * 0.8, 0.4, '#ffd54f', true);
    WeaponSFX3D.special(def, x, y, z, tug.count);
  }

  scheduleCarpet(x, z, vx, vz, def, owner) {
    if (Math.hypot(vx, vz) < 1) { vx = x - MAP3D / 2 || 1; vz = z - MAP3D / 2; }
    this.hazards.push(new CarpetPlane3D(x, z, vx, vz, def, owner, this));
    this._event('explosion', { x, y: this.terrain.heightAt(Utils.clamp(x, 0, MAP3D), Utils.clamp(z, 0, MAP3D)), z, r: 110, hold: 3.4, wide: true });
  }

  scheduleMeteors(def, owner) {
    this.hazards.push(new MeteorStorm3D(def, owner));
    FX3D.addShake(4);
    this._event('explosion', { x: MAP3D / 2, y: 120, z: MAP3D / 2, r: 260, hold: 4.2, wide: true });
  }

  /** Decoy Tank: an inflatable lookalike pops up where the shell landed. */
  spawnDecoy(x, z, def, owner) {
    Replay3D.noteBlast();
    const d = new Decoy3D(x, z, owner, this);
    this.hazards.push(d);
    this.terrain.clearSceneryNear(d.x, d.z, 10);
    FX3D.ring(d.x, d.y + 2, d.z, 26, 0.4, '#e8d9a0', true);
    FX3D.smokePuff(d.x, d.y + 6, d.z, 'rgba(230,220,180,0.45)', 16);
    if (!WeaponSFX3D.impact(def, d.x, d.y, d.z, 0.1)) Audio3D.pop(d.x, d.y, d.z);
    this._event('explosion', { x: d.x, y: d.y, z: d.z, r: 12 });
  }

  /* ---------- scenery: blown apart, knocked over, chain reactions ---------- */

  _blastScenery(x, y, z, r) {
    const res = this.terrain.blastScenery(x, y, z, r);
    if (res.destroyed.length || res.knocked.length) Audio3D.scenery(res.destroyed, res.knocked);
    for (const o of res.destroyed) {
      FX3D.sceneryDebris(o, this.theme);
      if (o.k === 'barrel') this._pendingBlasts.push({ t: Utils.rand(0.12, 0.35), x: o.x, y: o.y + 5, z: o.z });
    }
    if (res.knocked.length) for (const o of res.knocked) {
      if (Math.random() < 0.4) FX3D.leafFall(o, this.theme);
    }
  }

  /** Burning trees: flames until they're charcoal. */
  _updateFires(dt) {
    for (const o of this.terrain.scenery) {
      if (o.fire <= 0) continue;
      o.fire -= dt;
      const H = SCENERY_DIMS3D[o.k][0] * o.s;
      if (Math.random() < dt * 22) {
        FX3D.spawn({
          x: o.x + Utils.rand(-4, 4), y: o.y + Utils.rand(0.2, 0.8) * H, z: o.z + Utils.rand(-4, 4),
          vx: Utils.rand(-6, 6), vy: Utils.rand(20, 50), vz: Utils.rand(-6, 6),
          life: Utils.rand(0.3, 0.7), size: Utils.rand(6, 12), color: Utils.choice(['#ffb030', '#ff7a1a', '#ffe08a']), grav: -0.03, kind: 'glow',
        });
      }
      if (Math.random() < dt * 5) FX3D.smokePuff(o.x, o.y + H, o.z, 'rgba(40,36,34,0.5)', Utils.rand(10, 18));
    }
  }

  /* ---------- kill cam: predict a lethal hit and slow time around it ---------- */

  /** Estimated blast damage `def` would do to tank t from an impact at (x,y,z). */
  _estimateDamage(def, x, y, z, t, direct) {
    const r = def.radius || 24;
    const d = direct === t ? 0 : V3.dist(x, y, z, t.x, t.cy, t.z);
    const reach = r + t.radius;
    if (d > reach) return 0;
    const falloff = 1 - Math.max(0, d - r * 0.3) / (reach - r * 0.3);
    let dmg = (def.dmg || 0) * Utils.clamp(falloff, 0.08, 1);
    if (t.buried) dmg *= 0.5;
    return dmg;
  }

  _predictKill(p) {
    const sp = p.def.special;
    const instant = !sp || sp === 'homing' || sp === 'railgun' || sp === 'leapfrog' || sp === 'neutron' || sp === 'mirv' || sp === 'meteorite';
    if (!instant || p.rolling || p.dead) return null;
    if (sp === 'mirv' && !p.split && !p.isSub && p.vy > 0) return null;
    const ter = this.terrain;
    let x = p.x, y = p.y, z = p.z, vx = p.vx, vy = p.vy, vz = p.vz;
    const dt = 1 / 60;
    let hit = null;
    outer:
    for (let i = 0; i < 20; i++) {
      if (!p.windImmune) { const w = this.windAt(x, y, z); vx += w.x * WIND_ACCEL3D * dt; vz += w.z * WIND_ACCEL3D * dt; }
      vy -= GRAV * dt;
      const steps = Math.max(1, Math.ceil(V3.len(vx, vy, vz) * dt / 4));
      const sdt = dt / steps;
      for (let s = 0; s < steps; s++) {
        x += vx * sdt; y += vy * sdt; z += vz * sdt;
        for (const t of this.tanks) {
          if (!t.alive || (t === p.owner && !p.escapedOwner)) continue;
          const r = t.shield ? t.shieldRadius() : t.radius;
          if (V3.dist(x, y, z, t.x, t.cy, t.z) <= r) { hit = { x, y, z, tank: t }; break outer; }
        }
        if (y <= ter.worldHeightAt(x, z) && (ter.inBounds(x, z) || y > SEA3D)) { hit = { x, y, z, tank: null }; break outer; }
      }
    }
    if (!hit) return null;
    let victim = null, best = 0;
    for (const t of this.tanks) {
      if (!t.alive) continue;
      const dmg = this._estimateDamage(p.def, hit.x, hit.y, hit.z, t, hit.tank);
      const hp = t.health + (t.shield && sp !== 'neutron' ? t.shield.hp : 0);
      if (dmg >= hp && dmg > best) { best = dmg; victim = t; }
    }
    return victim ? { victim, x: hit.x, y: hit.y, z: hit.z } : null;
  }

  _startKillcam(victim, killer, weapon, x, y, z, stage) {
    if (this.fastForward > 1 || this.skipping) return;   // no slow motion while hurrying the computers along
    this.killcam = { victim, killer, weapon, x, y, z, stage, t: 0, shell: null };
    this._event('killcam', { tank: victim });
  }

  _updateKillcam(dt) {
    const kc = this.killcam;
    if (!kc) {
      if (this.phase === 'sim') {
        for (const p of this.projectiles) {
          const k = this._predictKill(p);
          if (k) {
            this._startKillcam(k.victim, p.owner, p.def.name, k.x, k.y, k.z, 'pre');
            if (this.killcam) this.killcam.shell = p;
            break;
          }
        }
      }
    } else {
      kc.t += dt;
      if (kc.stage === 'pre') {
        // prediction missed (shield flare, gust): let time run normally again
        if (kc.victim.alive && (!kc.shell || kc.shell.dead) && kc.t > 0.25) kc.stage = 'out';
        if (kc.t > 1.2) kc.stage = 'out';
      }
      if (kc.stage === 'post' && kc.t > 0.6) { kc.stage = 'out'; kc.t = 0; }
      if (kc.stage === 'out' && kc.t > 0.3) this.killcam = null;
    }
    const k2 = this.killcam;
    let target = 1;
    if (k2) {
      if (k2.stage === 'pre') target = 0.2;
      else if (k2.stage === 'post') target = 0.26;
      else target = Utils.lerp(0.3, 1, Utils.clamp(k2.t / 0.3, 0, 1));
    }
    // ease (in real time the ramp feels like a camera dolly)
    this.timeScale += (target - this.timeScale) * Math.min(1, dt * (target < this.timeScale ? 40 : 10));
    if (!k2 && Math.abs(this.timeScale - 1) < 0.02) this.timeScale = 1;
  }

  damageTank(victim, amount, owner, direct = false, silent = false, pierceShield = false) {
    if (!victim.alive || amount <= 0) return 0;
    const shieldBefore = victim.shield ? victim.shield.hp : 0;
    const actual = victim.takeDamage(amount, pierceShield);
    const absorbed = shieldBefore - (victim.shield ? victim.shield.hp : 0);
    if (owner && owner !== victim) {
      victim.lastDamager = owner;
      if (actual > 0) {
        owner.cash += actual * BALANCE.dmgPay;
        owner.score += actual;
        owner.roundDamage += actual;
        this._award(owner, actual + (direct ? 30 : 0), 0);
      }
      // knocking down a shield pays like hull damage (score and XP at half rate)
      if (absorbed > 0) {
        owner.cash += Math.round(absorbed * BALANCE.dmgPay);
        owner.score += Math.round(absorbed * 0.5);
        this._award(owner, Math.round(absorbed * 0.5), 0);
      }
    }
    if (!silent && actual > 0) {
      for (let i = 0; i < 4; i++) FX3D.sparkTrail(victim.x, victim.y + 14, victim.z, '#ff7070');
      FX3D.addBubble(victim.x, victim.y + 30, victim.z, `-${actual}`, 1.2, { color: '#ff7070', damage: true });
    }
    return actual;
  }

  _award(tank, xp, cash) {
    tank.cash += cash;
    if (this.settings.noLevels) return;
    const ups = tank.addXP(xp);
    if (ups > 0) {
      const bonus = levelUpBonus(tank.level - ups, tank.level);
      tank.cash += bonus;
      AudioEngine.levelUp();
      FX3D.addBubble(tank.x, tank.y + 80, tank.z, `LEVEL UP! Lv ${tank.level}  +${Utils.money(bonus)}`, 2.4, { color: '#7dff9a' });
      SaveSystem.saveProfile(tank.name, tank.xp);
    }
  }

  _checkDeaths(killer) {
    for (const t of this.tanks) {
      if (!t.alive || t.health > 0) continue;
      t.alive = false;
      t.shield = null;
      FX3D.explosion(t.x, t.cy, t.z, 42, this.theme.soilTop);
      FX3D.addShake(10);
      Audio3D.tankDeath(t.x, t.cy, t.z);
      this.terrain.crater(t.x, t.y, t.z, 20);
      t.falling = true;
      FX3D.addBubble(t.x, t.y + 56, t.z, pickDeathSaying(), 3.8, { color: '#ff9090', follow: t });
      this._event('death', { tank: t });
      Replay3D.noteKill(t);
      if (this.phase === 'sim') {
        const kc = this.killcam;
        if (kc && kc.victim === t) { kc.stage = 'post'; kc.t = 0; }
        else if (!kc || kc.stage === 'out') {
          const by = (killer && killer !== t) ? killer : t.lastDamager;
          this._startKillcam(t, by || null, '', t.x, t.cy, t.z, 'post');
        }
      }
      const credit = (killer && killer !== t && killer.alive !== undefined) ? killer : t.lastDamager;
      if (credit && credit !== t) {
        credit.roundKills++;
        credit.score += 100;
        this._award(credit, 80, 3000);
      }
    }
  }

  _recordTrail(dt) {
    const tr = this._trail;
    if (!tr || !tr.tank.lastShot) return;
    let s = tr.shell;
    if (!s || s.dead) {
      // follow the volley on: MIRV warheads, leapfrog hops
      s = this.projectiles.find(p => !p.dead && p.owner === tr.tank) || null;
      tr.shell = s;
      if (!s) return;
    }
    tr.acc += dt;
    if (tr.acc < 1 / 30) return;
    tr.acc = 0;
    const pts = tr.tank.lastShot.points;
    if (pts.length < 600) pts.push({ x: s.x, y: s.y, z: s.z });
  }

  /* ================= simulation helpers (AI + trajectory preview) ================= */

  simulateShot(tank, azDeg, elDeg, power, useWind, def = null) {
    return this.simulatePath(tank, azDeg, elDeg, power, useWind, def, 1500, false).impact;
  }

  simulatePath(tank, azDeg, elDeg, power, useWind, def = null, maxSteps = 900, collect = true) {
    const saveAz = tank.azimuth, saveEl = tank.angle;
    tank.azimuth = azDeg; tank.angle = elDeg;
    const m = tank.muzzle();
    tank.azimuth = saveAz; tank.angle = saveEl;
    let x = m.x, y = m.y, z = m.z;
    let speed = power * SPEED_PER_POWER3D;
    if (def && def.special === 'railgun') speed = Math.max(speed * 2.6, 1600);
    let vx = m.dx * speed, vy = m.dy * speed, vz = m.dz * speed;
    const windImmune = def && def.special === 'railgun';
    const dt = 1 / 90;
    const points = [];
    const ter = this.terrain;
    const half = MAP3D / 2;
    let impact = null;

    outer:
    for (let i = 0; i < maxSteps; i++) {
      if (useWind && !windImmune) {
        const w = this.windAt(x, y, z);
        vx += w.x * WIND_ACCEL3D * dt;
        vz += w.z * WIND_ACCEL3D * dt;
      }
      vy -= GRAV * dt;
      const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const sub = Math.max(1, Math.ceil(sp * dt / 3));
      const sdt = dt / sub;
      for (let s = 0; s < sub; s++) {
        x += vx * sdt; y += vy * sdt; z += vz * sdt;
        if (Math.abs(x - half) > half + 9000 || Math.abs(z - half) > half + 9000 || y < SEA3D - 300) break outer;
        for (const t of this.tanks) {
          if (!t.alive || t === tank) continue;
          const dx = x - t.x, dy = y - t.cy, dz = z - t.z;
          if (dx * dx + dy * dy + dz * dz <= t.radius * t.radius) { impact = { x, y, z, tank: t }; break outer; }
        }
        if (ter.inBounds(x, z)) {
          if (y <= ter.heightAt(x, z)) { impact = { x, y, z }; break outer; }
        } else {
          const gh = ter.worldHeightAt(x, z);
          if (gh > SEA3D) { if (y <= gh) { impact = { x, y, z, outside: true }; break outer; } }
          else if (y <= SEA3D) { impact = { x, y: SEA3D, z, sea: true }; break outer; }
        }
      }
      if (collect && i % 2 === 0) points.push({ x, y, z });
    }
    if (collect) points.push({ x, y, z });
    if (impact && impact.sea) impact = collect ? impact : null;
    return { points, impact };
  }

  /* ================= spectating: fast forward / skip the computers ================= */

  /** Every human is out (or none is playing) and the computers are still fighting. */
  get spectating() {
    if (this.phase !== 'aim' && this.phase !== 'delay' && this.phase !== 'sim') return false;
    if (this.tanks.some(t => !t.isBot && t.alive)) return false;
    return this.tanks.filter(t => t.alive).length > 1;
  }

  /** 1x -> 3x -> 6x -> 1x. Returns the new speed. */
  cycleFastForward() {
    if (!this.spectating) return this.fastForward;
    this.fastForward = this.fastForward === 1 ? 3 : this.fastForward === 3 ? 6 : 1;
    if (this.fastForward > 1) { this.killcam = null; if (this.nukeWindup) this.nukeWindup.t = this.nukeWindup.dur; }
    return this.fastForward;
  }

  /** Resolve the rest of the round off-screen: runSkip() advances it a slice per frame. */
  skipRound() {
    if (!this.spectating || this.skipping) return false;
    this.skipping = true;
    this._skipTicks = 0;
    this.killcam = null;
    this.timeScale = 1;
    if (this.nukeWindup) this.nukeWindup.t = this.nukeWindup.dur;
    WeaponSFX3D.stopAll();
    WeaponSFX3D.quiet = true;
    Audio3D.quiet = true;
    this.banner = { text: 'SKIPPING TO THE END OF THE ROUND', sub: '', timer: 999 };
    return true;
  }

  /** Run fixed steps for up to budgetMs. Returns true once the round is over. */
  runSkip(budgetMs = 30, step = 1 / 60) {
    if (!this.skipping) return true;
    const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
    while (this.skipping) {
      this.update(step);
      this._skipTicks++;
      const over = this.phase !== 'aim' && this.phase !== 'delay' && this.phase !== 'sim';
      if (over) { this._endSkip(); break; }
      // computers that keep missing each other: after 3 game minutes the round is decided on points
      if (this._skipTicks > SKIP_LIMIT3D && this.phase !== 'delay') { this._decideOnPoints(); continue; }
      if ((typeof performance !== 'undefined' ? performance : Date).now() - t0 > budgetMs) break;
    }
    if (this.skipping && this.banner) {
      const left = this.tanks.filter(t => t.alive).length;
      this.banner.text = 'SKIPPING TO THE END OF THE ROUND';
      this.banner.sub = left + ' tanks still standing \u00b7 ' + Math.round(this._skipTicks / 60) + ' s of battle';
      this.banner.timer = 999;
    }
    return !this.skipping;
  }

  /** End a stalemate: the healthiest tank (shield counts) takes the round, the rest are knocked out. */
  _decideOnPoints() {
    const alive = this.tanks.filter(t => t.alive);
    const score = t => t.health + (t.shield ? t.shield.hp : 0);
    alive.sort((a, b) => score(b) - score(a));
    for (const t of alive.slice(1)) { t.health = 0; t.alive = false; }
    this.projectiles = [];
    this.hazards = [];
    this.killcam = null;
    this.timeScale = 1;
    this.checkRoundEnd();
    if (this.banner) this.banner.sub = 'decided on points: the computers were still missing after three minutes';
  }

  _endSkip() {
    if (!this.skipping) return;
    this.skipping = false;
    WeaponSFX3D.quiet = false;
    Audio3D.quiet = false;
    // the particles, bubbles and shake of a whole battle would land in one frame
    FX3D.reset();
    if (this.banner && this.banner.timer > 100) this.banner = null;
  }

  /* ================= input API (humans) ================= */

  get humanCanAct() {
    return this.phase === 'aim' && !this.awaitingConfirm &&
      this.activeTank && !this.activeTank.isBot && this.activeTank.alive;
  }

  adjustAzimuth(dir, dt, fine = false) {
    if (!this.humanCanAct) return;
    const t = this.activeTank;
    t.azimuth = V3.wrapDeg(t.azimuth + dir * (fine ? 8 : 45) * dt);
  }

  adjustElevation(dir, dt, fine = false) {
    if (!this.humanCanAct) return;
    const t = this.activeTank;
    t.angle = Utils.clamp(t.angle + dir * (fine ? 6 : 32) * dt, 0, 90);
  }

  adjustPower(dir, dt, fine = false) {
    if (!this.humanCanAct) return;
    const t = this.activeTank;
    t.power = Utils.clamp(t.power + dir * (fine ? 8 : 34) * dt, 1, 100);
  }

  drive(dir, dt) {
    if (!this.humanCanAct) return;
    this.activeTank.drive(dir, dt, this.terrain);
  }

  turnHull(dir, dt) {
    if (!this.humanCanAct) return;
    this.activeTank.turn(dir, dt);
  }

  cycleWeapon(dir) {
    if (!this.humanCanAct) return;
    this.activeTank.cycleWeapon(dir);
    AudioEngine.click();
  }

  tryActivateShield() {
    if (!this.humanCanAct) return;
    if (!this.activeTank.activateShield()) AudioEngine.error();
  }

  tryFire() {
    if (!this.humanCanAct) return;
    this.fire(this.activeTank);
  }

  /* ================= main update ================= */

  update(dt) {
    this.time += dt;
    if (this.phase === 'idle' || this.phase === 'over' || this.phase === 'shop') {
      AudioEngine.setIntensity(0);
      this.timeScale = 1;
      return;
    }
    Replay3D.recording = true;
    try { this._update(dt); } finally { Replay3D.recording = false; }
  }

  _update(dt) {

    const humans = this.tanks.filter(t => t.alive && t.type === 'human');
    const pool = humans.length ? humans : this.tanks.filter(t => t.alive);
    const minHp = pool.length ? pool.reduce((m, t) => Math.min(m, t.health), 100) : 100;
    const windI = this.windSpeed / Math.max(1, this.theme.windMax);
    AudioEngine.setIntensity(Math.max((100 - minHp) / 100, Math.min(1, windI * (this.settings.weather === 'wtf' ? 0.4 : 0.2))));

    const terrainMoving = this.terrain.relax(dt);
    // scenery follows the ground as it settles
    this._sceneryAcc += dt;
    if (this.terrain.version !== this._sceneryVer && this._sceneryAcc > 0.15) {
      this._sceneryVer = this.terrain.version;
      this._sceneryAcc = 0;
      this.terrain.settleScenery();
    }
    this._updateFires(dt);
    // trees and barrels flattened by tanks: sounds and debris
    const crushed = this.terrain.crushed;
    if (crushed && crushed.length) {
      const knocked = crushed.filter(c => !c[1]).map(c => c[0]), broken = crushed.filter(c => c[1]).map(c => c[0]);
      crushed.length = 0;
      Audio3D.scenery(broken, knocked);
      for (const o of broken) FX3D.sceneryDebris(o, this.theme);
      for (const o of knocked) if (SCENERY_TREES3D.has(o.k)) FX3D.leafFall(o, this.theme);
    }

    let anyFalling = false;
    for (const t of this.tanks) {
      const evt = t.updatePhysics(dt, this.terrain);
      t.updateTilt(dt, this.terrain);
      if (t.falling) anyFalling = true;
      if (evt && evt.kind === 'fall' && evt.dmg > 0) {
        if (t.alive) this.damageTank(t, evt.dmg, null);
        FX3D.dirtBurst(t.x, t.y, t.z, 16, this.theme.soilTop);
        Audio3D.dirt(t.x, t.y, t.z, 0.25);
      }
    }
    this._checkDeaths(null);

    FX3D.update(dt, this);

    switch (this.phase) {
      case 'aim': {
        const t = this.activeTank;
        if (!t.alive) { this.nextTurn(); break; }
        if (t.isBot) this.ai.get(t).update(dt, this);
        break;
      }
      case 'delay':
        if (this.nukeWindup) {
          // counted in real time: the slow motion mustn't stretch the countdown
          const w = this.nukeWindup;
          w.t += dt / Math.max(0.05, this.timeScale);
          if (w.t >= w.dur) this._spawnShot();
          break;
        }
        this.delayTimer -= dt;
        if (this.delayTimer <= 0) this._spawnShot();
        break;
      case 'sim': {
        for (const p of this.projectiles) p.update(dt);
        this.projectiles = this.projectiles.filter(p => {
          if (!p.dead && p.age < 25) return true;
          WeaponSFX3D.release(p);            // its whistle / rumble stops with it
          return false;
        });
        for (const hz of this.hazards) hz.update(dt, this);
        this.hazards = this.hazards.filter(h => !h.dead);
        for (const b of this._pendingBlasts) {
          b.t -= dt;
          if (b.t <= 0) this.applyExplosion(b.x, b.y, b.z, { dmg: 22, radius: 30, shake: 6 }, null, { isSub: true });
        }
        this._pendingBlasts = this._pendingBlasts.filter(b => b.t > 0);
        this._checkDeaths(null);
        this._recordTrail(dt);
        this._updateKillcam(dt);
        Replay3D.frame(this);
        // let a mushroom cloud bloom before the camera moves on
        const fxBusy = FX3D.mushrooms.some(m => m.age < m.life * 0.5);
        const liveHazards = this.hazards.some(h => !h.persistent);   // decoys stay up between turns
        const action = this.projectiles.length > 0 || liveHazards || anyFalling || fxBusy ||
          this._pendingBlasts.length > 0 || (this.killcam && this.killcam.stage !== 'out');
        if (action) { this.settleTimer = 0; this.terrainWait = 0; }
        else if (terrainMoving && (this.terrainWait += dt) < 3.5) this.settleTimer = 0;
        else {
          this.settleTimer += dt;
          if (this.settleTimer > 0.9) {
            Replay3D.end(this);
            this._trail = null;
            this.killcam = null;
            this.timeScale = 1;
            this.nextTurn();
          }
        }
        break;
      }
      case 'roundend':
        this.delayTimer -= dt;
        if (this.delayTimer <= 0) this._afterRoundEnd();
        break;
    }

    if (this.phase !== 'sim' && this.killcam) this._updateKillcam(dt);
    else if (this.nukeWindup && this.phase === 'delay') this.timeScale = this._windupScale(this.nukeWindup);
    else if (this.phase !== 'sim') this.timeScale = 1;

    if (this.banner) {
      this.banner.timer -= dt;
      if (this.banner.timer <= 0) this.banner = null;
    }
  }

  /* ================= save / restore ================= */

  restore(data) {
    this._matchStarted = true;
    this.settings = Object.assign({ sound: true }, data.settings);
    this.round = data.round;
    this.totalRounds = data.totalRounds;
    this.wind = (data.wind && typeof data.wind === 'object') ? data.wind : { x: 0, z: 0 };
    this.theme = themeForRound(this.round);
    this.theme3d = theme3dExtra(this.theme);
    this.terrain = Terrain3D.deserialize(data.terrain);
    this.terrain.setStyle(this.theme.id);
    if (!this.terrain._hasSavedScenery) this.terrain.generateScenery();
    Replay3D.clear();
    this.killcam = null;
    this.nukeWindup = null;
    this.fastForward = 1;
    this._endSkip();
    this.timeScale = 1;
    this._pendingBlasts = [];
    this.tanks = data.players.map(d => Tank3D.deserialize(d));
    for (const t of this.tanks) {
      t.gatesOff = !!this.settings.noLevels;
      t.y = this.terrain.heightAt(t.x, t.z);
      t._updateBuried(this.terrain);
      const nrm = this.terrain.normalAt(t.x, t.z);
      t.tilt.x = nrm.x; t.tilt.z = nrm.z;
    }
    this.ai.clear();
    for (const t of this.tanks) if (t.isBot) this.ai.set(t, new AIController3D(t));
    this.projectiles = [];
    this.hazards = [];
    FX3D.reset();
    WeaponSFX3D.stopAll();
    this.turnIdx = Utils.clamp(data.turnIdx || 0, 0, this.tanks.length - 1);
    this.banner = { text: `ROUND ${this.round} / ${this.totalRounds}`, sub: this.theme.name + ' — resumed', timer: 2.2 };
    this._event('round');
    const alive = this.tanks.filter(t => t.alive);
    if (alive.length <= 1) { this.phase = 'roundend'; this.delayTimer = 0.8; return; }
    if (!this.activeTank.alive) {
      for (let i = 0; i < this.tanks.length; i++) if (this.tanks[i].alive) { this.turnIdx = i; break; }
    }
    this.startTurn();
  }
}

/** Bots that shop seriously sometimes pick up EMP shells (the shared botShop only buys damage). */
function botShopEmp3D(t) {
  if (t.type === 'novice' || t.isBoss) return;
  const it = ItemCatalog.byId.emp;
  if (!it || t.ammo('emp') >= 2 || (!t.gatesOff && t.level < it.level)) return;
  if (t.cash >= it.price + 2500 && Math.random() < 0.4) { t.cash -= it.price; t.inventory.emp = (t.inventory.emp || 0) + it.qty; }
}

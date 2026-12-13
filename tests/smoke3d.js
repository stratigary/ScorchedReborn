'use strict';
/* Headless smoke test for the 3D mode's simulation (no WebGL needed).
 * Loads the shared modules plus js3d/*, runs full bot-vs-bot matches,
 * save/restore, every weapon, and targeted 3D physics checks.
 *
 * Run: node tests/smoke3d.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sandbox = {
  console, Math, Infinity, Buffer,
  performance: { now: () => Date.now() },
  setInterval: () => 0, clearInterval: () => {},
  document: { createElement: () => ({ width: 0, height: 0, getContext: () => ({}) }) },
  localStorage: (() => {
    const store = {};
    return {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; },
      _store: store,
    };
  })(),
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

const root = path.join(__dirname, '..');
const files = [
  'js/utils.js', 'js/audio.js', 'js/sayings.js', 'js/items.js', 'js/themes.js',
  'js/tank.js', 'js/ai.js', 'js/persistence.js',
  'js3d/core3d.js', 'js3d/terrain3d.js', 'js3d/fx3d.js', 'js3d/sounds3d.js', 'js3d/audio3d.js', 'js3d/weaponsfx3d.js', 'js3d/tank3d.js',
  'js3d/projectile3d.js', 'js3d/ai3d.js', 'js3d/game3d.js', 'js3d/replay3d.js',
];
for (const f of files) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), sandbox, { filename: f });
}

vm.runInContext(`
  SaveSystem.SAVE_KEY = 'scorched_reborn_3d_save_v1';
  const dt = 1 / 60;
  const t0 = Date.now();
  function assert(c, msg) { if (!c) throw new Error(msg); }
  function settle(g, maxSec = 25) {
    let guard = 60 * maxSec;
    while (g.phase !== 'aim' && g.phase !== 'roundend' && g.phase !== 'shop' && g.phase !== 'over' && guard-- > 0) g.update(dt);
    return guard > 0;
  }
  function flatGame(players, h = 200) {
    const g = new Game3D();
    g.onShop = () => g.nextRound();
    g.newMatch({ players, rounds: 3, sound: false, weather: 'calm' });
    g.terrain.h.fill(h);
    g.terrain._relaxRect = null;
    g.wind = { x: 0, z: 0 };
    for (const t of g.tanks) { t.y = h; t.shield = null; t.health = 100; t.alive = true; }
    return g;
  }

  /* --- terrain basics --- */
  const ter = new Terrain3D(1234);
  let lo = 1e9, hi = -1e9;
  for (const v of ter.h) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  assert(lo >= BEDROCK3D && hi < MAX_HEIGHT3D && hi - lo > 100, 'terrain range odd: ' + lo + '..' + hi);
  const cx = 700, cz = 800, before = ter.heightAt(cx, cz);
  ter.crater(cx, before, cz, 40);
  assert(ter.heightAt(cx, cz) < before - 30, 'crater did not dig');
  const r = ter.takeDirtyRect();
  assert(r && r.i1 > r.i0, 'crater left no dirty rect');
  const mb = ter.heightAt(300, 300);
  ter.mound(300, 300, 50);
  assert(ter.heightAt(300, 300) > mb + 35, 'mound did not raise');
  let moving = true, guardR = 2000;
  while (moving && guardR--) moving = ter.relax(0.05);
  assert(!moving, 'landslides never settled');
  const ser = ter.serialize();
  const ter2 = Terrain3D.deserialize(ser);
  assert(Math.abs(ter2.heightAt(cx, cz) - ter.heightAt(cx, cz)) < 0.2, 'terrain serialize mismatch');

  /* --- full bot match --- */
  const game = new Game3D();
  let shopOpens = 0, gameOvers = 0;
  game.onShop = () => { shopOpens++; game.nextRound(); };
  game.onGameOver = (s) => { gameOvers++; assert(s.length === 4, 'bad standings'); };
  game.newMatch({
    players: [
      { name: 'NoviceBot', type: 'novice' }, { name: 'AmateurBot', type: 'amateur' },
      { name: 'ProBot', type: 'pro' }, { name: 'WickBot', type: 'johnwick' },
    ],
    rounds: 3, sound: false,
  });
  let ticks = 0, shots = 0;
  const maxTicks = 60 * 60 * 90;
  while (game.phase !== 'over' && ticks < maxTicks) {
    game.update(dt);
    for (const e of game.events) if (e.type === 'shot') shots++;
    game.events.length = 0;
    ticks++;
  }
  assert(game.phase === 'over', 'match never finished; phase=' + game.phase + ' round=' + game.round);
  assert(shopOpens === 3, 'expected 3 shops, got ' + shopOpens);
  assert(gameOvers === 1, 'expected 1 game over');
  console.log('bot match: ' + ticks + ' ticks, ' + shots + ' shots, ' + (Date.now() - t0) + 'ms');

  /* --- AI accuracy: a John Wick bot on flat calm ground should land close --- */
  {
    const g = flatGame([{ name: 'Wick', type: 'johnwick' }, { name: 'Dummy', type: 'human' }]);
    const w = g.tanks[0], d = g.tanks[1];
    w.x = 400; w.z = 500; d.x = 1000; d.z = 1100; d.y = w.y = 200;
    w.inventory = { missile: Infinity }; w.selectedWeapon = 'missile';
    const ai = new AIController3D(w);
    ai._plan(g);
    const hit = g.simulateShot(w, ai.targetAz, ai.targetEl, ai.targetPower, true, ItemCatalog.byId.missile);
    assert(hit, 'wick plan produced no impact');
    const err = V3.dist(hit.x, hit.y, hit.z, d.x, d.cy, d.z);
    assert(err < 25, 'wick aim error too large: ' + err.toFixed(1));
    // with a stiff crosswind it must still correct
    g.wind = { x: 0, z: 9 };
    ai._plan(g);
    const hit2 = g.simulateShot(w, ai.targetAz, ai.targetEl, ai.targetPower, true, ItemCatalog.byId.missile);
    const err2 = hit2 ? V3.dist(hit2.x, hit2.y, hit2.z, d.x, d.cy, d.z) : 1e9;
    assert(err2 < 30, 'wick crosswind aim error too large: ' + err2.toFixed(1));
    console.log('wick aim error calm=' + err.toFixed(1) + ' crosswind=' + err2.toFixed(1));
  }

  /* --- 6 players, distinct colours --- */
  {
    const g = new Game3D();
    g.onShop = () => g.nextRound();
    g.newMatch({ players: ['human','amateur','pro','johnwick','novice','pro'].map((t, i) => ({ name: 'P' + i, type: t })), rounds: 2, sound: false });
    assert(g.tanks.length === 6 && new Set(g.tanks.map(t => t.color)).size === 6, '6-player setup');
    for (let i = 0; i < g.tanks.length; i++) for (let j = i + 1; j < g.tanks.length; j++) {
      assert(V3.dist2D(g.tanks[i].x, g.tanks[i].z, g.tanks[j].x, g.tanks[j].z) > 60, 'tanks spawned too close');
    }
  }

  /* --- save / restore --- */
  {
    const g2 = new Game3D();
    g2.onShop = () => g2.nextRound();
    g2.newMatch({ players: [{ name: 'A', type: 'pro' }, { name: 'B', type: 'johnwick' }], rounds: 6, sound: false, startCash: Infinity });
    assert(g2.tanks[0].cash === Infinity, 'unlimited cash');
    for (let i = 0; i < 600; i++) g2.update(dt);
    g2.terrain.soot[5000] = 0.75;
    g2.tanks[0].azimuth = 123.4;
    SaveSystem.saveMatch(g2);
    const raw = localStorage.getItem(SaveSystem.SAVE_KEY);
    assert(raw && raw.length < 600000, 'save too large: ' + (raw && raw.length));
    const g3 = new Game3D();
    g3.restore(SaveSystem.loadMatch());
    assert(g3.tanks[0].cash === Infinity, 'cash lost');
    assert(Math.abs(g3.terrain.soot[5000] - 0.75) < 0.01, 'soot lost');
    assert(Math.abs(g3.tanks[0].azimuth - 123.4) < 0.11, 'azimuth lost');
    assert(Math.abs(g3.tanks[1].z - g2.tanks[1].z) < 0.2, 'z lost');
    for (let i = 0; i < 1200; i++) g3.update(dt);
    console.log('save size: ' + raw.length + ' chars');
  }

  /* --- every weapon fires and settles --- */
  {
    const g4 = new Game3D();
    g4.onShop = () => g4.nextRound();
    g4.newMatch({ players: [{ name: 'X', type: 'human' }, { name: 'Y', type: 'human' }], rounds: 6, sound: false });
    const s = g4.tanks[0], v = g4.tanks[1];
    for (const w of WEAPONS) {
      s.alive = true; s.health = 100; v.alive = true; v.health = 100;
      s.inventory[w.id] = 5; s.selectedWeapon = w.id;
      g4.phase = 'aim'; g4.turnIdx = 0; g4.awaitingConfirm = false;
      s.azimuth = V3.bearing(s.x, s.z, v.x, v.z); s.angle = 50; s.power = 70;
      g4.fire(s);
      if (w.confirm) { assert(g4.phase === 'delay', 'confirm weapon blocked headless (no onConfirm)'); }
      assert(settle(g4), 'weapon ' + w.id + ' never settled');
      if (g4.phase !== 'aim') { g4.phase = 'aim'; }
    }
    console.log('all ' + WEAPONS.length + ' weapons fired');
  }

  /* --- a parachute is packed away on landing (it sinks less than the ground tolerance per tick) --- */
  for (let k = 0; k < 20; k++) {
    const ter = new Terrain3D(5); ter.h.fill(200);
    const t = new Tank3D('C', '#f00', 700, 700, 'human');
    t.inventory.parachute = 2; t.y = 500 + Math.random() * 400;
    let chuted = false;
    for (let i = 0; i < 60 * 20; i++) { t.updatePhysics(dt, ter); chuted = chuted || t.chuteActive; }
    assert(chuted, 'parachute never opened');
    assert(!t.chuteActive && !t.falling && Math.abs(t.y - 200) < 0.01, 'parachute still out after landing (y ' + t.y + ')');
    assert(t.ammo('parachute') === 1, 'parachute not used up: ' + t.ammo('parachute'));
  }

  /* --- EMP: no damage or crater; shields and mag fields down; the victim's next turn is shorted --- */
  {
    const g = flatGame([{ name: 'A', type: 'human' }, { name: 'B', type: 'human' }, { name: 'C', type: 'human' }]);
    const [A, B, C] = g.tanks;
    A.x = 300; A.z = 700; B.x = 700; B.z = 700; C.x = 1200; C.z = 700;
    for (const t of g.tanks) { t.y = g.terrain.heightAt(t.x, t.z); t.fuel = 100; t.inventory.shield = 2; }
    B.shield = { hp: 80, max: 100 }; B.upgrades.magshield = true; C.shield = { hp: 100, max: 100 };
    const def = ItemCatalog.byId.emp;
    assert(def && def.special === 'emp' && WEAPONS.includes(def), 'EMP not in the 3D catalog');
    const h0 = g.terrain.heightAt(B.x, B.z);
    g.applyEmp(B.x, B.y + 2, B.z, def, A);
    assert(!B.shield && B.shorted && B.empd && B.health === 100, 'EMP did not short B cleanly');
    assert(C.shield && !C.shorted && !A.shorted, 'EMP reached tanks out of range');
    assert(Math.abs(g.terrain.heightAt(B.x, B.z) - h0) < 1e-6, 'EMP dug a crater');
    // B's next turn is the shorted one
    g.phase = 'aim'; g.turnIdx = 0; g.nextTurn();
    assert(g.activeTank === B && B.shortedTurn && !B.shorted && B.fakeWind, 'B not shorted on its turn');
    const bx = B.x;
    assert(!B.drive(1, 0.5, g.terrain) && B.x === bx && !B.activateShield(), 'shorted B could drive or raise a shield');
    g.nextTurn();
    assert(g.activeTank === C && !B.shortedTurn && !B.empd, 'short outlived its turn');
    g.nextTurn(); g.nextTurn();
    assert(g.activeTank === B && B.activateShield() && B.drive(1, 0.2, g.terrain), 'B still fried a turn later');
    // an EMP landing outside the arena is still an EMP, not a blast
    const p = new Shell3D(def, -60, 150, 700, -10, -10, 0, A, g);
    p._impactOutside();
    assert(p.dead, 'outside EMP not resolved');
  }

  /* --- the weapons shared with the classic game, in 3D --- */
  {
    const W = id => ItemCatalog.byId[id];
    for (const id of ['decoy', 'grapple', 'glacier', 'quake', 'teleport', 'acidrain', 'napalmmirv', 'carpet', 'meteor', 'refund']) {
      assert(W(id) && WEAPONS.includes(W(id)), id + ' missing from the 3D catalog');
    }
    assert(W('emp').name === 'EMP Shell' && W('emp').dmg === 0 && WEAPONS.filter(w => w.id === 'emp').length === 1, '3D EMP not retuned cleanly');
    const settle = (g, max = 60 * 20) => {
      g.phase = 'sim';
      let n = 0;
      while (n++ < max && (g.projectiles.length || g.hazards.some(h => !h.persistent))) g.update(dt);
      return n;
    };
    const two = () => {
      const g = flatGame([{ name: 'A', type: 'human' }, { name: 'B', type: 'human' }]);
      const [A, B] = g.tanks;
      A.x = 400; A.z = 760; B.x = 760; B.z = 760;
      g.terrain.scenery = [];
      for (const t of g.tanks) t.y = g.terrain.heightAt(t.x, t.z);
      return { g, A, B };
    };

    // Glacier: frozen ground shrugs off craters, doesn't slide, and a tank on an icy slope slips downhill
    {
      const { g, A, B } = two();
      g.applyGlacier(1000, 200, 760, W('glacier'), A, null);
      assert(g.terrain.isIce(1000, 760) && g.terrain.isIce(1080, 760) && !g.terrain.isIce(1150, 760), 'glacier freeze radius');
      const h0 = g.terrain.heightAt(1040, 760);
      g.applyExplosion(1040, h0, 760, W('missile'), null, {});
      assert(Math.abs(g.terrain.heightAt(1040, 760) - h0) < 0.01, 'missile cratered the ice');
      const ser = Terrain3D.deserialize(JSON.parse(JSON.stringify(g.terrain.serialize())));
      assert(ser.isIce(1000, 760) && !ser.isIce(400, 760), 'ice not saved');
      // tilt a frozen patch: the tank slides down it
      const g2 = two();
      const ter = g2.g.terrain;
      for (let k = 0; k < ter.h.length; k++) ter.h[k] = 200 + (k % VERTS3D) * CELL3D * 0.3;
      g2.g.terrain.freeze(760, 760, 110);
      g2.B.y = ter.heightAt(g2.B.x, g2.B.z);
      const bx = g2.B.x;
      for (let i = 0; i < 60; i++) g2.B.updatePhysics(dt, ter);
      assert(g2.B.x < bx - 20, 'tank did not slide on icy slope: ' + bx + ' -> ' + g2.B.x);
      assert(!g2.B.drive(1, 0.5, ter) || true, 'drive on ice threw');
    }

    // Quake: the ground heaves in rings and tanks in range are thrown
    {
      const { g, A, B } = two();
      g.applyQuake(700, 200, 760, W('quake'), A, null);
      let thrown = false, i = 0;
      g.phase = 'sim';
      while (i++ < 120 && g.hazards.some(h => h.kind === 'quake')) { g.update(dt); if (B.falling) thrown = true; }
      assert(thrown, 'quake did not throw B');
      let moved = 0;
      for (let x = 500; x < 940; x += 6) moved = Math.max(moved, Math.abs(g.terrain.heightAt(x, 860) - 200));
      assert(moved > 8, 'quake left the ground flat: ' + moved);
      assert(Math.abs(g.terrain.heightAt(1100, 760) - 200) < 1, 'quake reached past its range');
    }

    // Teleport: the shooter appears where the shell lands (beside a tank it hits; inside the arena if it lands outside)
    {
      const { g, A, B } = two();
      g.applyTeleport(1100, 200, 300, W('teleport'), A, null);
      assert(Math.abs(A.x - 1100) < 0.01 && Math.abs(A.z - 300) < 0.01 && A.y === g.terrain.heightAt(1100, 300), 'teleport did not move A');
      g.applyTeleport(B.x, B.cy, B.z, W('teleport'), A, B, 100, 0);
      assert(Math.hypot(A.x - B.x, A.z - B.z) > A.radius + B.radius, 'teleport landed inside B');
      const p = new Shell3D(W('teleport'), -300, 150, 600, -50, -10, 0, A, g);
      p._impactOutside();
      assert(A.x >= 24 && A.x < 60 && Math.abs(A.z - 600) < 1, 'outside teleport not brought into the arena: ' + A.x + ',' + A.z);
    }

    // Grapple: tanks in reach are reeled in; the shooter isn't
    {
      const { g, A, B } = two();
      const ax = A.x, d0 = 760 - 660;
      g.applyGrapple(660, 200, 760, W('grapple'), A, null);
      settle(g);
      assert(B.x < 760 - 20 && Math.abs(B.x - 660) < d0, 'grapple did not pull B: ' + B.x);
      assert(A.x === ax, 'grapple pulled its owner');
    }

    // Decoy: draws a homing missile, pops in a blast, and never holds the turn up
    {
      const { g, A, B } = two();
      g.spawnDecoy(560, 900, W('decoy'), B);
      const dec = g.hazards.find(h => h.kind === 'decoy');
      assert(dec && dec.owner === B && dec.persistent, 'decoy not spawned');
      const hm = new Shell3D(W('homing'), 450, 320, 840, 120, 0, 40, A, g);
      hm.escapedOwner = true; hm.age = 1;
      g.projectiles.push(hm);
      let hitDecoy = false;
      g.phase = 'sim';
      for (let i = 0; i < 400 && g.projectiles.length; i++) { g.update(dt); if (dec.dead) hitDecoy = true; }
      assert(hitDecoy, 'homing missile ignored the decoy');
      assert(B.health === 100, 'B hurt while the decoy soaked the missile');
      g.spawnDecoy(900, 500, W('decoy'), B);
      g.phase = 'sim'; g.turnIdx = 0;
      let n = 0;
      while (g.phase === 'sim' && n++ < 300) g.update(dt);
      assert(g.phase === 'aim' && g.hazards.some(h => h.kind === 'decoy'), 'decoy held up the turn or vanished');
    }

    // Acid rain: the cloud drifts and drips on whatever is under it
    {
      const { g, A, B } = two();
      g.applyAcidRain(B.x, 200, B.z + 30, W('acidrain'), A, null);
      const hp0 = B.health;
      settle(g, 60 * 8);
      assert(B.health < hp0 - 10, 'acid rain barely touched B: ' + hp0 + ' -> ' + B.health);
      assert(!g.hazards.length, 'acid rain left hazards behind');
    }

    // Carpet bomb: a bomber flies the line of fire dropping its stick; meteor shower: ten meteors
    {
      const { g, A, B } = two();
      g.scheduleCarpet(900, 760, 1, 0, W('carpet'), A);
      let bombs = 0;
      const seenB = new Set();
      g.phase = 'sim';
      for (let i = 0; i < 60 * 10 && (g.projectiles.length || g.hazards.length); i++) {
        g.update(dt);
        for (const p of g.projectiles) if (p.def.id === 'carpet' && !seenB.has(p)) { seenB.add(p); bombs++; assert(Math.abs(p.z - 760) < 1, 'bomb off the line of fire'); }
      }
      assert(bombs === 8, 'carpet bombs dropped: ' + bombs);
      g.scheduleMeteors(W('meteor'), A);
      const seenM = new Set();
      g.phase = 'sim';
      for (let i = 0; i < 60 * 12 && (g.projectiles.length || g.hazards.length); i++) {
        g.update(dt);
        for (const p of g.projectiles) if (p.def.special === 'meteorite') seenM.add(p);
      }
      assert(seenM.size === 10, 'meteors: ' + seenM.size);
    }

    // Napalm MIRV: the warheads keep their napalm
    {
      const { g, A } = two();
      const p = new Shell3D(W('napalmmirv'), 600, 400, 760, 100, 10, 0, A, g);
      p._mirvSplit();
      const subs = g.projectiles.filter(q => q.isSub);
      assert(subs.length === 3 && subs.every(q => q.def.special === 'napalm' && q.def.napalmCount === 14), 'napalm MIRV subs');
    }

    // The Refund: either blows up in the breech or fires a jackpot round
    {
      let denied = 0, jackpot = 0;
      for (let k = 0; k < 16; k++) {
        const { g, A, B } = two();
        A.inventory.refund = 1; A.selectedWeapon = 'refund';
        g.phase = 'aim'; g.turnIdx = 0;
        g.fire(A);
        for (let i = 0; i < 60 && g.phase === 'delay'; i++) g.update(dt);
        if (A.health < 100 && !g.projectiles.length) denied++;
        else if (g.projectiles.length && g.projectiles[0].def.dmg === W('refund').jackpotDmg) jackpot++;
        assert(A.ammo('refund') === 0, 'refund not used up');
      }
      assert(denied > 0 && jackpot > 0 && denied + jackpot === 16, 'refund outcomes: ' + denied + ' denied / ' + jackpot + ' jackpot');
    }

    // Shield battery: [X] with a shield up recharges it
    {
      const { g, A } = two();
      A.shield = { hp: 30, max: 100 }; A.inventory.battery = 1;
      assert(A.activateShield() && A.shield.hp === 80 && A.ammo('battery') === 0, 'battery did not recharge the shield');
    }
    console.log('shared weapons in 3D: glacier, quake, teleport, grapple, decoy, acid rain, carpet, meteors, napalm MIRV, refund, battery OK');
  }

  /* --- dirt buries, not lifts --- */
  {
    const g5 = flatGame([{ name: 'D1', type: 'human' }, { name: 'D2', type: 'human' }]);
    const vic = g5.tanks[1];
    const yb = vic.y;
    g5.applyDirt(vic.x, vic.y + 5, vic.z, ItemCatalog.byId.megadirt);
    for (let i = 0; i < 30; i++) g5.update(dt);
    assert(vic.y <= yb + 2, 'dirt lifted tank');
    assert(vic.buried, 'tank not buried');
    // a crater under a tank makes it fall
    const t0b = g5.tanks[0];
    g5.terrain.crater(t0b.x, t0b.y, t0b.z, 60);
    g5.update(dt);
    assert(t0b.falling, 'tank did not fall into crater');
    for (let i = 0; i < 200; i++) g5.update(dt);
    assert(!t0b.falling && Math.abs(t0b.y - g5.terrain.heightAt(t0b.x, t0b.z)) < 2, 'tank did not land');
    FX3D.dimAlpha = 0;
    g5.applyExplosion(800, 200, 800, ItemCatalog.byId.tacnuke, null, {});
    assert(FX3D.dimAlpha > 0.4 && FX3D.mushrooms.length > 0, 'nuke did not dim / mushroom');
  }

  /* --- direct hit, magnetic shield deflection, own-shield immunity --- */
  function magTest(defMag, attMag) {
    const g = flatGame([{ name: 'Att', type: 'human' }, { name: 'Def', type: 'human' }]);
    const att = g.tanks[0], def = g.tanks[1];
    att.x = 500; att.z = 600; def.x = 900; def.z = 900;
    if (defMag) def.upgrades.magshield = true;
    if (attMag) att.upgrades.magshield = true;
    g.turnIdx = 0; g.phase = 'aim';
    const az = V3.bearing(att.x, att.z, def.x, def.z);
    let best = null;
    for (let el = 15; el <= 80 && !best; el += 0.5) {
      for (let p = 25; p <= 100; p += 0.5) {
        const hit = g.simulateShot(att, az, el, p, true);
        if (hit && hit.tank === def) { best = { el, p }; break; }
      }
    }
    assert(best, 'magTest: no direct hit solution');
    att.azimuth = az; att.angle = best.el; att.power = best.p;
    g.fire(att);
    settle(g);
    return def.health;
  }
  const hb = magTest(false, false), hd = magTest(true, false), ho = magTest(false, true);
  assert(hb <= 80, 'baseline hit too weak: ' + hb);
  assert((100 - hd) < (100 - hb) / 2, 'mag shield did not deflect: ' + hb + ' vs ' + hd);
  assert(ho <= 80, 'own mag shield interfered: ' + ho);
  console.log('magshield: baseline=' + hb + ' deflected=' + hd + ' own=' + ho);

  /* --- MIRV split, perpendicular spread --- */
  {
    const g = flatGame([{ name: 'M1', type: 'human' }, { name: 'M2', type: 'human' }]);
    const m = g.tanks[0];
    m.x = 300; m.z = 300; g.tanks[1].x = 1200; g.tanks[1].z = 1200;
    m.inventory.mirv = 2; m.selectedWeapon = 'mirv';
    g.turnIdx = 0; g.phase = 'aim';
    m.azimuth = 45; m.angle = 65; m.power = 75;
    g.fire(m);
    let peak = 0, spread = 0, guard = 1200;
    while (g.phase !== 'aim' && g.phase !== 'roundend' && guard-- > 0) {
      g.update(dt);
      const subs = g.projectiles.filter(p => p.isSub);
      peak = Math.max(peak, subs.length);
      if (subs.length >= 3) {
        const zs = subs.map(p => p.x - p.z);
        spread = Math.max(spread, Math.max(...zs) - Math.min(...zs));
      }
    }
    assert(peak >= ItemCatalog.byId.mirv.splitCount, 'MIRV split peak ' + peak);
    assert(spread > 20, 'MIRV warheads did not spread sideways: ' + spread);
  }

  /* --- neutron pierces shields map-wide --- */
  {
    const g = new Game3D();
    g.onShop = () => g.nextRound();
    g.newMatch({ players: [{ name: 'Boom', type: 'human' }, { name: 'Far', type: 'human' }, { name: 'Near', type: 'human' }], rounds: 3, sound: false });
    const [sh, far, near] = g.tanks;
    far.x = 1480; far.z = 1480; far.y = g.terrain.heightAt(far.x, far.z); far.shield = { hp: 100, max: 100 };
    near.x = 140; near.z = 140; near.y = g.terrain.heightAt(near.x, near.z);
    const fb = far.health, nb = near.health;
    g.applyNeutron(80, g.terrain.heightAt(80, 80), 80, ItemCatalog.byId.neutron, sh);
    assert(far.health < fb, 'radiation did not pierce');
    assert(far.shield && far.shield.hp === 100, 'radiation drained the shield');
    assert(near.health <= nb - 30, 'near tank barely hurt');
  }

  /* --- confirmation flow --- */
  {
    const g = new Game3D();
    g.onShop = () => g.nextRound();
    let shown = 0, proceed = null;
    g.onConfirm = (msg, def, p) => { shown++; proceed = p; };
    g.newMatch({ players: [{ name: 'C1', type: 'human' }, { name: 'C2', type: 'human' }], rounds: 3, sound: false });
    const c = g.tanks[0];
    c.inventory.neutron = 1; c.selectedWeapon = 'neutron';
    g.turnIdx = 0; g.phase = 'aim';
    g.fire(c);
    assert(shown === 1 && g.phase === 'aim' && g.awaitingConfirm && !g.humanCanAct, 'confirm gate');
    proceed();
    assert(g.phase === 'delay', 'did not fire after confirm');
  }

  /* --- weather modes --- */
  {
    const g = new Game3D();
    g.onShop = () => g.nextRound();
    g.newMatch({ players: [{ name: 'W1', type: 'human' }, { name: 'W2', type: 'human' }], rounds: 2, sound: false, weather: 'calm' });
    assert(g.windSpeed === 0, 'calm not calm');
    const gw = new Game3D();
    gw.onShop = () => gw.nextRound();
    gw.newMatch({ players: [{ name: 'W1', type: 'human' }, { name: 'W2', type: 'human' }], rounds: 2, sound: false, weather: 'wtf' });
    gw.update(dt);
    const p = gw.simulatePath(gw.tanks[0], 30, 45, 50, true, null, 100);
    assert(p.points.length > 0, 'wtf path');
    const gs = new Game3D();
    gs.onShop = () => gs.nextRound();
    gs.newMatch({ players: [{ name: 'S1', type: 'human' }, { name: 'S2', type: 'pro' }], rounds: 2, sound: false, mode: 'windstorm' });
    const c = MAP3D / 2;
    assert(gs.terrain.heightAt(c - 300, c - 60) >= 469, 'windstorm tower missing');
    gs.terrain.crater(c - 300, 470, c - 60, 40);
    assert(gs.terrain.heightAt(c - 300, c - 60) >= 469, 'tower was destructible');
  }

  /* --- driving & turning --- */
  {
    const g = flatGame([{ name: 'Dr', type: 'human' }, { name: 'X', type: 'human' }]);
    const d = g.tanks[0];
    d.x = 700; d.z = 700; d.heading = 0; d.fuel = 100;
    g.terrain.scenery.length = 0;   // a random rock in the way would stop the tank
    g.turnIdx = 0; g.phase = 'aim';
    for (let i = 0; i < 60; i++) g.drive(1, dt);
    assert(d.x > 740 && Math.abs(d.z - 700) < 0.5, 'drive forward failed: ' + d.x);
    assert(d.fuel < 100, 'driving burned no fuel');
    for (let i = 0; i < 60; i++) g.turnHull(1, dt);
    assert(Math.abs(d.heading - TANK3D_TURN) < 0.05, 'turn failed');
  }

  /* --- the world beyond the arena: continuous at the rim, shells land on it --- */
  {
    const g = flatGame([{ name: 'A', type: 'human' }, { name: 'B', type: 'human' }]);
    const T = g.terrain;
    assert(T.outer && T.outer.G > 150, 'outer landscape not built');
    const edge = T.heightAt(0, 700), just = T.worldHeightAt(-0.5, 700);
    assert(Math.abs(edge - just) < 3, 'arena rim not continuous: ' + edge + ' vs ' + just);
    let hiOut = -1e9, loOut = 1e9;
    for (let a = 0; a < TAU; a += 0.2) {
      const h = T.worldHeightAt(MAP3D / 2 + Math.cos(a) * 4000, MAP3D / 2 + Math.sin(a) * 4000);
      hiOut = Math.max(hiOut, h); loOut = Math.min(loOut, h);
    }
    assert(hiOut > 500, 'far landscape has no mountains: ' + hiOut);
    // a shell fired off the map lands on the far land (or sea), not into a void
    const a = g.tanks[0];
    a.x = 60; a.z = 760; a.y = 200;
    const ip = g.simulateShot(a, 180, 40, 70, false, ItemCatalog.byId.missile);
    const path = g.simulatePath(a, 180, 40, 70, false, ItemCatalog.byId.missile, 1500, true);
    assert(path.impact && path.impact.x < 0, 'off-map shot found no landing');
    // outer-world styles all build
    for (const st of ['hills', 'alpine', 'canyon', 'volcano', 'matrix', 'toxic']) { T.style = null; T.setStyle(st); }
  }

  /* --- scenery: generated, cleared around tanks, blown up, knocked over, saved --- */
  {
    const g = new Game3D();
    g.onShop = () => g.nextRound();
    g.newMatch({ players: [{ name: 'A', type: 'human' }, { name: 'B', type: 'human' }], rounds: 2, sound: false, weather: 'calm' });
    const T = g.terrain;
    assert(T.scenery.length > 60, 'too little scenery: ' + T.scenery.length);
    for (const t of g.tanks) for (const o of T.scenery) assert(Math.hypot(o.x - t.x, o.z - t.z) > 40, 'scenery left on a tank pad');
    const o = T.scenery.find(q => SCENERY_TREES3D.has(q.k)) || T.scenery[0];
    const v0 = T.sceneryVersion;
    g.phase = 'sim';
    g.applyExplosion(o.x + 30, o.y + 5, o.z, ItemCatalog.byId.missile, null, {});
    assert(T.sceneryVersion > v0, 'blast did not touch scenery');
    g.applyExplosion(o.x, o.y + 5, o.z, ItemCatalog.byId.missile, null, {});
    assert(o.st === 2, 'direct blast did not destroy scenery (st=' + o.st + ')');
    const saved = T.serialize();
    const T2 = Terrain3D.deserialize(saved);
    assert(T2.scenery.length === T.scenery.length && T2.scenery.some(q => q.st === 2), 'scenery not saved');
    // a crater under a standing prop drops it to the new ground
    const stand = T.scenery.find(q => q.st === 0);
    if (stand) {
      const y0 = stand.y;
      T.crater(stand.x, y0, stand.z, 30);
      T.settleScenery();
      assert(stand.st === 2 || stand.st === 4 || stand.y < y0 - 5, 'prop floated over a crater');
    }
    // toxic barrels chain-react
    const tb = new Terrain3D(77); tb.setStyle('toxic'); tb.generateScenery();
    assert(tb.scenery.some(q => q.k === 'barrel'), 'no barrels on toxic');
  }

  /* --- trees: felled by nearby blasts, pushed over by tanks; rocks block tanks --- */
  {
    const g = flatGame([{ name: 'D', type: 'human' }, { name: 'E', type: 'human' }]);
    const T = g.terrain, a = g.tanks[0];
    T.scenery = [];
    const prop = (k, x, z) => { const o = { k, x, y: T.heightAt(x, z), z, s: 1, r: 0, st: 0, tx: 0, tz: 0, fire: 0 }; T.scenery.push(o); return o; };
    // blast 1.2 radii away flattens a pine, away from the blast
    const pine = prop('pine', 400, 400);
    g.phase = 'sim';
    g.applyExplosion(370, 205, 400, ItemCatalog.byId.missile, null, {});
    assert(pine.st === 1 && Math.hypot(pine.tx, pine.tz) > 1.3 && pine.tx > 0, 'blast did not fell the tree: ' + JSON.stringify([pine.st, pine.tx, pine.tz]));
    // driving into a tree pushes it over along the direction of travel
    a.x = 800; a.z = 800; a.y = 200; a.heading = 0; a.fuel = 100;
    const oak = prop('oak', 830, 800);
    T.crushed.length = 0;
    for (let i = 0; i < 60; i++) a.drive(1, 1 / 60, T);
    assert(a.x > 820, 'tree stopped the tank: x=' + a.x);
    assert(oak.st === 1 && oak.tx > 1.3, 'tank did not push the tree over');
    assert(T.crushed.length === 1, 'crushed tree not queued');
    g.phase = 'aim';
    g.update(1 / 60);
    assert(T.crushed.length === 0, 'crushed queue not drained');
    // a rock is solid
    a.x = 800; a.z = 1000; a.heading = 0;
    const rock = prop('rock', 840, 1000);
    for (let i = 0; i < 120; i++) a.drive(1, 1 / 60, T);
    assert(a.x < 840 - 8, 'tank drove through a rock: x=' + a.x);
    assert(rock.st === 0, 'rock changed');
    const xs = a.x;
    a.heading = Math.PI;
    for (let i = 0; i < 20; i++) a.drive(1, 1 / 60, T);
    assert(a.x < xs - 5, 'tank could not back away from a rock');
  }

  /* --- kill cam: a lethal shot slows time, then it returns to normal --- */
  {
    const g = flatGame([{ name: 'K', type: 'human' }, { name: 'V', type: 'human' }]);
    const k = g.tanks[0], v = g.tanks[1];
    k.x = 500; k.z = 700; v.x = 900; v.z = 700; k.y = v.y = 200;
    v.health = 5;
    let best = null;
    for (let el = 15; el <= 70; el += 0.5) for (let pw = 30; pw <= 100; pw += 0.5) {
      const ip = g.simulateShot(k, 0, el, pw, true, ItemCatalog.byId.missile);
      if (!ip) continue;
      const d = V3.dist(ip.x, ip.y, ip.z, v.x, v.cy, v.z);
      if (!best || d < best.d) best = { d, el, pw };
    }
    k.azimuth = 0; k.angle = best.el; k.power = best.pw;
    g.turnIdx = 0; g.phase = 'aim';
    k.selectedWeapon = 'missile';
    g.fire(k);
    let minTs = 1, sawPre = false, sawPost = false, guard = 60 * 20;
    while (g.phase !== 'aim' && g.phase !== 'roundend' && guard-- > 0) {
      g.update(dt);
      minTs = Math.min(minTs, g.timeScale);
      if (g.killcam && g.killcam.stage === 'pre') sawPre = true;
      if (g.killcam && g.killcam.stage === 'post') sawPost = true;
    }
    assert(!v.alive, 'kill shot did not kill');
    assert(sawPre && sawPost, 'kill cam stages missing pre=' + sawPre + ' post=' + sawPost);
    assert(minTs < 0.35, 'no slow motion: ' + minTs);
    assert(g.timeScale === 1 && !g.killcam, 'time did not return to normal');
    assert(k.lastShot && k.lastShot.points.length > 10, 'last-shot trail not recorded');
  }

  /* --- instant replay restores the battlefield exactly --- */
  {
    const g = flatGame([{ name: 'R', type: 'human' }, { name: 'S', type: 'human' }]);
    const a = g.tanks[0], b = g.tanks[1];
    a.x = 500; a.z = 700; b.x = 1000; b.z = 700;
    a.azimuth = 0; a.angle = 45; a.power = 60;
    g.turnIdx = 0; g.phase = 'aim';
    a.selectedWeapon = 'missile';
    g.fire(a);
    assert(settle(g), 'replay volley never settled');
    assert(Replay3D.last && Replay3D.last.frames.length > 20, 'volley not recorded');
    assert(Replay3D.last.calls.length > 5, 'no effects recorded');
    const spatial = Replay3D.last.calls.filter(c => c[1] === 2).map(c => c[2]);
    assert(spatial.includes('launch') && spatial.includes('explosion'), 'positional sounds not recorded: ' + spatial.join(','));
    g.turnIdx = 0; g.phase = 'aim';
    assert(Replay3D.canPlay(g), 'replay not playable');
    const hBefore = Float32Array.from(g.terrain.h);
    const pos = g.tanks.map(t => [t.x, t.y, t.z, t.health, t.alive]);
    const R = new ReplayPlayer3D(Replay3D.last, g);
    R.start();
    let sawShell = false, guard = 60 * 60;
    while (!R.done && guard-- > 0) {
      R.update(dt);
      R.applyTanks();
      if (R.shells.length) sawShell = true;
      R.restoreTanks();
    }
    R.stop();
    assert(sawShell, 'replay showed no shell');
    assert(R.swapped, 'replay never reached the impact');
    let diff = 0;
    for (let i = 0; i < hBefore.length; i++) diff = Math.max(diff, Math.abs(hBefore[i] - g.terrain.h[i]));
    assert(diff < 1e-4, 'replay changed the terrain: ' + diff);
    g.tanks.forEach((t, i) => assert(t.x === pos[i][0] && t.y === pos[i][1] && t.health === pos[i][3] && t.alive === pos[i][4], 'replay changed a tank'));
  }

  /* --- sounds/ folder: file names map to slots, listings are parsed --- */
  {
    const S = SoundBank3D;
    const cases = { 'explosion-large.wav': 'explosion-large', 'Explosion-Large-2.OGG': 'explosion-large', 'explosion_03.mp3': 'explosion',
      'explosion.wav': 'explosion', 'explosion-small (1).flac': 'explosion-small', 'nuke.ogg': 'nuke', 'cannon heavy.wav': 'cannon',
      'tank-destroyed.wav': 'tank-destroyed', 'splash2.wav': 'splash', 'explosions.wav': null, 'boom.wav': null, 'readme.md': null };
    for (const [n, want] of Object.entries(cases)) assert(S.slotOf(n) === want, 'slotOf(' + n + ') = ' + S.slotOf(n));
    const py = '<ul><li><a href="README.md">README.md</a></li><li><a href="explosion-large%202.wav">x</a></li><li><a href="cannon.ogg">c</a></li></ul>';
    const hs = '<a href="./nuke.mp3">nuke</a> <a href="/sounds/splash.wav">s</a> <a href="https://github.com/x/y">gh</a> <a href="../">up</a>';
    assert(JSON.stringify(S._parseListing(py)) === JSON.stringify(['explosion-large 2.wav', 'cannon.ogg']), 'python listing: ' + S._parseListing(py));
    assert(JSON.stringify(S._parseListing(hs)) === JSON.stringify(['nuke.mp3', 'splash.wav']), 'http-server listing: ' + S._parseListing(hs));
    assert(S.find(['explosion']) === null, 'sound found with nothing loaded');
  }

  /* --- spatial audio is a silent no-op without Web Audio --- */
  {
    assert(!Audio3D.ensure(), 'Audio3D attached without an audio context');
    Audio3D.explosion(100, 50, 100, 1, { kind: 'neutron' });
    Audio3D.scenery([{ k: 'pine', x: 1, y: 2, z: 3 }], []);
    Audio3D.update(1 / 60, flatGame([{ name: 'A', type: 'human' }, { name: 'B', type: 'human' }]), null, null);
    assert(Audio3D.loops.size === 0, 'loops created without audio');
    Audio3D.setWeatherVolume(0.4);
    assert(Audio3D.weatherVol === 0.4 && localStorage.getItem('scorched_reborn_3d_weather_vol') === '0.4', 'weather volume not kept');
    Audio3D.setWeatherVolume(1);
  }

  /* --- weapon sounds: every weapon is voiced by sfx.js and no flight loop outlives its shell --- */
  {
    const log = [], live = new Set();
    const loop = (kind) => { const h = { kind, stop() { live.delete(h); log.push(['stop', kind]); }, update() {}, setSpeed() {} }; live.add(h); log.push(['start', kind]); return h; };
    globalThis.HybridTankSFX = function () {
      Object.assign(this, {
        ctx: null, samples: {}, muted: false, speedOfSound: 343,
        init() { this.ctx = this.ctx || { state: 'running', currentTime: 0 }; },
        play(key, phase, o) { log.push([key, phase, o && o.meta]); },
        createWhistle: () => loop('whistle'), startRollerLoop: () => loop('roller'), startNukeSiren: (t) => loop('siren:' + t),
        stopAllLoops() { for (const h of [...live]) h.stop(); },
        updateListener() {}, setMuted(m) { this.muted = m; }, setVolume() {},
      });
    };
    WeaponSFX3D.sfx = null; WeaponSFX3D.unlocked = false;
    WeaponSFX3D.unlock();
    assert(Math.abs(WeaponSFX3D.sfx.speedOfSound - MAP3D * WeaponSFX3D.K * 2.5) < 1e-9, 'speed of sound not calibrated');
    const g = new Game3D();
    g.onShop = () => g.nextRound();
    g.newMatch({ players: [{ name: 'X', type: 'human' }, { name: 'Y', type: 'human' }], rounds: 6, sound: false });
    const s = g.tanks[0], v = g.tanks[1];
    const missing = [];
    for (const w of WEAPONS) {
      const key = WeaponSFX3D.keyFor(w);
      if (!key) { assert(w.id === 'emp', 'no sfx.js key for ' + w.id); continue; }   // 3D-only weapons use Audio3D
      s.alive = true; s.health = 100; v.alive = true; v.health = 100;
      s.inventory[w.id] = 5; s.selectedWeapon = w.id;
      g.phase = 'aim'; g.turnIdx = 0; g.awaitingConfirm = false;
      s.azimuth = V3.bearing(s.x, s.z, v.x, v.z); s.angle = 50; s.power = 60;
      const from = log.length;
      g.fire(s);
      let guard = 60 * 25, flew = false, minTS = 1, windupReal = 0;
      while (g.phase !== 'aim' && g.phase !== 'roundend' && g.phase !== 'shop' && g.phase !== 'over' && guard-- > 0) {
        if (g.nukeWindup) { minTS = Math.min(minTS, g.timeScale); windupReal += dt / g.timeScale; assert(g.audioTimeScale === 1, 'countdown slowed the audio'); }
        g.update(dt * g.timeScale);
        WeaponSFX3D.update(g.projectiles, null);
        if (live.size) flew = true;
      }
      WeaponSFX3D.update(g.projectiles, null);
      const mine = log.slice(from);
      const has = (ph) => mine.some(e => e[0] === key && e[1] === ph);
      // the Refund's denied coin flip goes off in the breech: no launch, the 'special' (meta 0) instead
      assert(has('launch') || (w.gamble && mine.some(e => e[0] === key && e[1] === 'special' && e[2] === 0)), w.id + ' launch not played');
      if (!has('impact')) missing.push(w.id);
      assert(live.size === 0, w.id + ' left loops running: ' + [...live].map(h => h.kind));
      if (w.special !== 'railgun' && has('launch')) assert(flew, w.id + ' never whistled / rumbled');
      const tier = WeaponSFX3D.SIRENS[w.id];
      if (tier) {
        // countdown: siren wails before the gun fires, the world slows to a crawl, then the shell carries the same siren
        const st0 = mine.findIndex(e => e[0] === 'start' && e[1] === 'siren:' + tier), la = mine.findIndex(e => e[0] === key && e[1] === 'launch');
        assert(st0 >= 0 && st0 < la, w.id + ' siren did not start before launch');
        assert(mine.filter(e => e[0] === 'start' && e[1] === 'siren:' + tier).length === 1, w.id + ' siren restarted at launch');
        assert(minTS < 0.2 && windupReal > 2, w.id + ' countdown: min timeScale ' + minTS.toFixed(2) + ', ' + windupReal.toFixed(2) + ' s');
      }
      if (tier && has('impact')) {
        const st = mine.findIndex(e => e[0] === 'stop' && e[1] === 'siren:' + tier), im = mine.findIndex(e => e[0] === key && e[1] === 'impact');
        assert(st >= 0 && st < im, w.id + ' siren not stopped before its impact');
      }
      if (w.id === 'leapfrog') {
        // hops 1 and 2 are specials, the last landing (or a tank hit sooner) the impact
        const hops = JSON.stringify(mine.filter(e => e[0] === key && e[1] === 'special').map(e => e[2]));
        assert((hops === '[1,2]' || hops === '[1]' || hops === '[]') && has('impact'), 'leapfrog hops: ' + JSON.stringify(mine));
      }
      if (w.id === 'bouncer') assert(mine.filter(e => e[0] === key && e[1] === 'special').every(e => e[2] >= 1 && e[2] <= 3), 'bouncer meta out of range');
      for (const sp of ['mirv', 'homing', 'laser', 'kinetic', 'singularity']) if (w.id === sp) assert(has('special'), sp + ' special not played');
      // (unless it landed straight on the target, which doesn't roll)
      if (w.special === 'roller') assert(mine.some(e => e[1] === 'roller') || mine.some(e => e[0] === 'stop' && e[1] === 'roller') || v.health < 100 || !v.alive, 'roller never rolled');
      g.phase = 'aim';
    }
    assert(missing.length <= 2, 'impacts not played for ' + missing);
    // a shell flying off the map takes its whistle and siren with it
    // (on a fresh field: the loop above teleported, quaked and froze the old one)
    g.startRound();
    s.alive = true; v.alive = true; s.inventory.thermo = 5; s.selectedWeapon = 'thermo';
    g.phase = 'aim'; g.turnIdx = 0; g.awaitingConfirm = false;
    s.azimuth = V3.bearing(MAP3D / 2, MAP3D / 2, s.x, s.z); s.angle = 45; s.power = 100;
    g.fire(s);
    for (let i = 0; i < 60 * 8 && !g.projectiles.length; i++) { g.update(dt * g.timeScale); WeaponSFX3D.update(g.projectiles, null); }
    for (let i = 0; i < 30; i++) { g.update(dt); WeaponSFX3D.update(g.projectiles, null); }
    assert(g.projectiles.length && live.size >= 2, 'thermo shell not whistling + siren: ' + [...live].map(h => h.kind));
    for (const p of g.projectiles) { p.x = -5000; p.vx = -2000; }
    for (let i = 0; i < 60 * 20 && g.projectiles.length; i++) { g.update(dt); WeaponSFX3D.update(g.projectiles, null); }
    WeaponSFX3D.update(g.projectiles, null);
    assert(live.size === 0, 'loops left after a shell left the map: ' + [...live].map(h => h.kind));
    WeaponSFX3D.update([{ def: ItemCatalog.byId.missile, x: 0, y: 0, z: 0, vy: 1 }], null);
    WeaponSFX3D.stopAll();
    assert(live.size === 0 && WeaponSFX3D._whistles.size === 0, 'stopAll left loops');
    console.log('weapon sounds: 18 keys, impacts missing for [' + missing + ']');
    delete globalThis.HybridTankSFX; WeaponSFX3D.sfx = null; WeaponSFX3D.unlocked = false;
  }

  /* --- once the human is out: fast forward and skip the computers --- */
  {
    const g = new Game3D();
    g.onShop = () => g.nextRound();
    g.newMatch({ players: [{ name: 'Me', type: 'human' }, { name: 'B1', type: 'amateur' }, { name: 'B2', type: 'amateur' }], rounds: 2, sound: false, weather: 'calm' });
    for (let i = 0; i < 600 && g.phase !== 'aim'; i++) g.update(dt);
    assert(!g.spectating && !g.skipRound() && g.cycleFastForward() === 1, 'spectate controls offered while the human is alive');
    const me = g.tanks.find(t => !t.isBot);
    me.alive = false; me.health = 0;
    assert(g.spectating, 'not spectating with the human out: ' + g.phase + ' ' + g.tanks.map(t => t.name + ':' + t.isBot + ':' + t.alive));
    assert(g.cycleFastForward() === 3 && g.cycleFastForward() === 6 && g.cycleFastForward() === 1 && g.cycleFastForward() === 3, 'fast forward cycle');
    assert(g.skipRound() && g.skipping && Audio3D.quiet && WeaponSFX3D.quiet, 'skip did not start quietly');
    let frames = 0;
    while (!g.runSkip(1e9) && frames++ < 5) {}
    assert(!g.skipping && !Audio3D.quiet && !WeaponSFX3D.quiet, 'skip did not finish cleanly');
    assert(['roundend', 'shop', 'over'].includes(g.phase), 'skip ended in phase ' + g.phase);
    assert(g.tanks.filter(t => t.alive).length <= 1, 'skip ended with tanks still fighting');
    console.log('spectate: skipped the rest of round 1 in ' + g._skipTicks + ' ticks, phase ' + g.phase);
  }

  console.log('SMOKE3D OK — ' + (Date.now() - t0) + 'ms');
`, sandbox, { filename: 'smoke3d-driver' });

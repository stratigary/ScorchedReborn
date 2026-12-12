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
  'js3d/core3d.js', 'js3d/terrain3d.js', 'js3d/fx3d.js', 'js3d/tank3d.js',
  'js3d/projectile3d.js', 'js3d/ai3d.js', 'js3d/game3d.js',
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
    g.turnIdx = 0; g.phase = 'aim';
    for (let i = 0; i < 60; i++) g.drive(1, dt);
    assert(d.x > 740 && Math.abs(d.z - 700) < 0.5, 'drive forward failed: ' + d.x);
    assert(d.fuel < 100, 'driving burned no fuel');
    for (let i = 0; i < 60; i++) g.turnHull(1, dt);
    assert(Math.abs(d.heading - TANK3D_TURN) < 0.05, 'turn failed');
  }

  console.log('SMOKE3D OK — ' + (Date.now() - t0) + 'ms');
`, sandbox, { filename: 'smoke3d-driver' });

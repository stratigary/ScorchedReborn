'use strict';
/* ===== Bootstrap: menus, input, resize, fixed-step loop ===== */

(function () {
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');

  const game = new Game();
  const shop = new ShopUI();
  window.game = game; // console/debug access
  document.getElementById('game-version').textContent = GAME_VERSION;

  const elMenu = document.getElementById('menu');
  const elPause = document.getElementById('pause');
  const elGameOver = document.getElementById('gameover');
  const elSlots = document.getElementById('player-slots');
  const btnStart = document.getElementById('btn-start');
  const btnResume = document.getElementById('btn-resume');

  let paused = false;
  let inMenu = true;

  /* ---------- player setup slots ---------- */

  const TYPE_OPTIONS = [
    ['human', 'Human'],
    ['novice', 'Novice AI'],
    ['amateur', 'Amateur AI'],
    ['pro', 'Professional AI'],
    ['johnwick', 'John Wick AI'],
  ];
  const DEFAULT_SLOTS = [
    { on: true, name: 'Player 1', type: 'human' },
    { on: true, name: 'Sgt. Rust', type: 'amateur' },
    { on: false, name: 'Maj. Payne', type: 'pro' },
    { on: false, name: 'Baba Yaga', type: 'johnwick' },
    { on: false, name: 'T-800', type: 'johnwick' },
    { on: false, name: 'Dusty Hill', type: 'amateur' },
  ];

  function buildSlots() {
    elSlots.innerHTML = '';
    DEFAULT_SLOTS.forEach((slot, i) => {
      const row = document.createElement('div');
      row.className = 'player-slot';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = slot.on;
      cb.disabled = i < 2; // need at least two combatants
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = PLAYER_COLORS[i];
      const name = document.createElement('input');
      name.type = 'text';
      name.maxLength = 14;
      name.value = slot.name;
      const sel = document.createElement('select');
      for (const [val, label] of TYPE_OPTIONS) {
        const o = document.createElement('option');
        o.value = val; o.textContent = label;
        if (val === slot.type) o.selected = true;
        sel.appendChild(o);
      }
      const sync = () => {
        name.disabled = sel.disabled = !cb.checked;
        row.classList.toggle('slot-off', !cb.checked);
      };
      cb.addEventListener('change', sync);
      sync();
      row.append(cb, dot, name, sel);
      row._get = () => cb.checked ? { name: name.value.trim() || `Player ${i + 1}`, type: sel.value } : null;
      elSlots.appendChild(row);
    });
  }
  buildSlots();

  /* ---------- menu actions ---------- */

  function startMatch() {
    AudioEngine.init();
    AudioEngine.resume();
    let players = Array.from(elSlots.children).map(r => r._get()).filter(Boolean);
    if (players.length < 2) return;
    const sound = document.getElementById('opt-sound').checked;
    AudioEngine.setEnabled(sound);
    const cashOpt = document.getElementById('opt-cash').value;
    const mode = document.getElementById('opt-mode').value;

    if (mode === 'behemoth') {
      players.push({ name: 'THE BEHEMOTH', type: 'behemoth' });
    }

    game.newMatch({
      players,
      rounds: parseInt(document.getElementById('opt-rounds').value, 10),
      wrap: document.getElementById('opt-wrap').checked,
      noLevels: document.getElementById('opt-nolevels').checked,
      startCash: cashOpt === 'unlimited' ? Infinity : parseInt(cashOpt, 10),
      weather: document.getElementById('opt-weather').value,
      sound,
      mode,
    });
    game.settings.fastBots = document.getElementById('opt-fastbots').checked;
    if (sound) AudioEngine.startMusic();
    inMenu = false;
    elMenu.classList.add('hidden');
    elGameOver.classList.add('hidden');
    acquireWakeLock();
    armBackGuard();
  }

  function resumeMatch() {
    AudioEngine.init();
    AudioEngine.resume();
    const data = SaveSystem.loadMatch();
    if (!data) { btnResume.classList.add('hidden'); return; }
    game.restore(data);
    AudioEngine.setEnabled(game.settings.sound);
    if (game.settings.sound) AudioEngine.startMusic();
    inMenu = false;
    elMenu.classList.add('hidden');
    elGameOver.classList.add('hidden');
    acquireWakeLock();
    armBackGuard();
  }

  btnStart.addEventListener('click', startMatch);
  btnResume.addEventListener('click', resumeMatch);
  if (SaveSystem.hasSave()) btnResume.classList.remove('hidden');

  /* ---------- game callbacks ---------- */

  const elConfirm = document.getElementById('confirm');
  const elConfirmMsg = document.getElementById('confirm-msg');
  const elConfirmTitle = document.getElementById('confirm-title');
  const btnConfirmFire = document.getElementById('btn-confirm-fire');
  const btnConfirmCancel = document.getElementById('btn-confirm-cancel');
  let confirmProceed = null, confirmCancel = null;

  function closeConfirm() {
    elConfirm.classList.add('hidden');
    confirmProceed = confirmCancel = null;
  }

  game.onConfirm = (message, def, proceed, cancel) => {
    elConfirmTitle.textContent = `⚠ ${def.name.toUpperCase()} ⚠`;
    elConfirmMsg.textContent = message;
    confirmProceed = proceed;
    confirmCancel = cancel;
    elConfirm.classList.remove('hidden');
  };

  btnConfirmFire.addEventListener('click', () => {
    const go = confirmProceed; closeConfirm();
    AudioEngine.click();
    if (go) go();
  });
  btnConfirmCancel.addEventListener('click', () => {
    const stop = confirmCancel; closeConfirm();
    if (stop) stop();
  });

  game.onShop = () => shop.open(game, () => game.nextRound());

  game.onGameOver = (standings, awards) => {
    AudioEngine.humReset();
    const title = document.getElementById('go-title');
    const list = document.getElementById('go-standings');
    if (game.settings.mode === 'teams' && standings.length) {
      const totals = [0, 0];
      for (const s of standings) if (s.team !== undefined) totals[s.team] += s.score;
      title.textContent = `TEAM ${totals[0] >= totals[1] ? 'ALPHA' : 'BRAVO'} WINS THE WAR`;
    } else {
      title.textContent = standings.length ? `${standings[0].name} WINS THE WAR` : 'GAME OVER';
    }
    list.innerHTML = standings.map((s, i) =>
      `<div><span class="st-name" style="color:${s.color}">${i + 1}. ` +
      `${s.team !== undefined ? (s.team === 0 ? '[A] ' : '[B] ') : ''}${s.name}</span>` +
      `<span class="st-score">◆ ${s.score}</span>` +
      `${game.settings.noLevels ? '' : ' &nbsp; Lv' + s.level}</div>`).join('');
    const awardsEl = document.getElementById('go-awards');
    awardsEl.innerHTML = (awards || []).map(a =>
      `<div class="award"><span class="award-title">${a.title}:</span> ` +
      `<span style="color:${a.color}">${a.name}</span> <span class="award-val">(${a.value})</span></div>`).join('');
    elGameOver.classList.remove('hidden');
  };

  document.getElementById('btn-go-menu').addEventListener('click', () => {
    elGameOver.classList.add('hidden');
    elMenu.classList.remove('hidden');
    inMenu = true;
    game.phase = 'idle';
    AudioEngine.stopMusic();
    releaseWakeLock();
    if (SaveSystem.hasSave()) btnResume.classList.remove('hidden');
    else btnResume.classList.add('hidden');
  });

  /* ---------- pause ---------- */

  const sliderMusic = document.getElementById('pause-music');
  const sliderSfx = document.getElementById('pause-sfx');
  const sliderMusicVal = document.getElementById('pause-music-val');
  const sliderSfxVal = document.getElementById('pause-sfx-val');

  function syncVolumeSliders() {
    sliderMusic.value = Math.round(AudioEngine.musicVol * 100);
    sliderSfx.value = Math.round(AudioEngine.sfxVol * 100);
    sliderMusicVal.textContent = sliderMusic.value;
    sliderSfxVal.textContent = sliderSfx.value;
  }

  sliderMusic.addEventListener('input', () => {
    AudioEngine.setMusicVolume(sliderMusic.value / 100);
    sliderMusicVal.textContent = sliderMusic.value;
  });
  sliderSfx.addEventListener('input', () => {
    AudioEngine.setSfxVolume(sliderSfx.value / 100);
    sliderSfxVal.textContent = sliderSfx.value;
  });
  sliderSfx.addEventListener('change', () => AudioEngine.click()); // audible preview

  function setPaused(on) {
    if (inMenu || game.phase === 'over') return;
    paused = on;
    elPause.classList.toggle('hidden', !on);
    if (on) {
      document.getElementById('pause-wrap').checked = game.settings.wrap;
      document.getElementById('pause-fastbots').checked = !!game.settings.fastBots;
      document.getElementById('pause-sound').checked = game.settings.sound;
      syncVolumeSliders();
    }
  }

  document.getElementById('btn-pause-resume').addEventListener('click', () => setPaused(false));
  document.getElementById('pause-wrap').addEventListener('change', e => {
    game.settings.wrap = e.target.checked;
  });
  document.getElementById('pause-fastbots').addEventListener('change', e => {
    game.settings.fastBots = e.target.checked;
  });
  document.getElementById('pause-sound').addEventListener('change', e => {
    game.settings.sound = e.target.checked;
    AudioEngine.setEnabled(e.target.checked);
    if (e.target.checked) AudioEngine.startMusic(); else AudioEngine.stopMusic();
  });
  document.getElementById('btn-save-quit').addEventListener('click', () => {
    SaveSystem.saveMatch(game);
    setPaused(false);
    inMenu = true;
    game.phase = 'idle';
    AudioEngine.stopMusic();
    AudioEngine.humReset();
    releaseWakeLock();
    elMenu.classList.remove('hidden');
    if (SaveSystem.hasSave()) btnResume.classList.remove('hidden');
  });

  /* ---------- keyboard input ---------- */

  const keys = {};
  let charging = false;
  let chargeHeld = 0;

  window.addEventListener('keydown', (e) => {
    AudioEngine.init();
    AudioEngine.resume();
    if (e.code === 'Escape') {
      // ESC backs out of a pending fire confirmation rather than pausing
      if (!elConfirm.classList.contains('hidden')) {
        const stop = confirmCancel; closeConfirm();
        if (stop) stop();
      } else {
        setPaused(!paused);
      }
      e.preventDefault();
      return;
    }
    if (inMenu || paused) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'Tab'].includes(e.code)) e.preventDefault();
    if (keys[e.code]) return; // ignore key repeat
    keys[e.code] = true;

    switch (e.code) {
      case 'KeyQ': game.cycleWeapon(-1); break;
      case 'KeyE': case 'Tab': game.cycleWeapon(1); break;
      case 'KeyX': game.tryActivateShield(); break;
      case 'Space':
        if (game.humanCanAct) { charging = true; chargeHeld = 0; }
        break;
    }
  });

  window.addEventListener('keyup', (e) => {
    keys[e.code] = false;
    if (e.code === 'Space' && charging) {
      charging = false;
      if (!inMenu && !paused) game.tryFire();
    }
  });

  window.addEventListener('blur', () => {
    for (const k of Object.keys(keys)) keys[k] = false;
    charging = false;
  });

  /* ---------- touch controls ---------- */

  const touch = TouchControls.install({
    keys, game, canvas,
    startCharge() { charging = true; chargeHeld = 0; },
    releaseFire(launch) {
      if (!charging) return;
      charging = false;
      if (launch && !inMenu && !paused) game.tryFire();
    },
    pause() { setPaused(true); },
    onLayout() { resize(); },
  });

  function controlsLive() {
    return !inMenu && !paused && elConfirm.classList.contains('hidden') &&
      ['aim', 'delay', 'sim', 'roundend'].includes(game.phase);
  }

  /* ---------- app lifecycle (phone / installed PWA) ---------- */

  // leaving the app (home button, call, screen off) pauses the match
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      for (const k of Object.keys(keys)) keys[k] = false;
      charging = false;
      if (touch) touch.releaseAll();
      if (!inMenu && !paused && game.phase !== 'over') setPaused(true);
      AudioEngine.suspend();
    } else {
      AudioEngine.resume();
      acquireWakeLock();
    }
  });

  // Android back button / back gesture pauses instead of leaving the game
  function armBackGuard() {
    if (!(history.state && history.state.guard)) history.pushState({ guard: true }, '');
  }
  window.addEventListener('popstate', () => {
    if (!inMenu && game.phase !== 'over') {
      history.pushState({ guard: true }, '');
      setPaused(!paused);
    }
    // on the menu the guard entry is spent, so the next back leaves as normal
  });

  // keep the screen on during a match
  let wakeLock = null;
  async function acquireWakeLock() {
    if (inMenu || !navigator.wakeLock || document.hidden) return;
    try {
      if (!wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } catch (_) { /* not allowed right now */ }
  }
  function releaseWakeLock() {
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  }

  function applyHeldKeys(dt) {
    if (!game.humanCanAct) { charging = false; return; }
    // hold SHIFT for surgeon-grade aim adjustments
    const fine = (keys.ShiftLeft || keys.ShiftRight) ? 0.08 : 1;
    if (keys.ArrowLeft) game.adjustAngle(fine, dt);   // left arrow tilts barrel left (toward 180)
    if (keys.ArrowRight) game.adjustAngle(-fine, dt);
    if (keys.ArrowUp) game.adjustPower(fine, dt);
    if (keys.ArrowDown) game.adjustPower(-fine, dt);
    if (keys.KeyA) game.drive(-1, dt);
    if (keys.KeyD) game.drive(1, dt);
    if (charging) {
      // hold SPACE to charge power upward; release to fire
      chargeHeld += dt;
      if (chargeHeld > 0.18) game.adjustPower(1.6, dt);
    }
  }

  /* ---------- resize: scale the fixed 1600x900 stage ---------- */

  // Desktop: the whole 1600x900 stage (canvas + menus) is scaled to fit.
  // Compact (touch screens, or small windows): only the canvas is scaled; the
  // menus, shop and dialogs fill the real screen at their natural text size.
  // On touch screens a column is kept free on each side for the controls.
  function resize() {
    const wrap = document.getElementById('game-wrap');
    const vw = window.innerWidth, vh = window.innerHeight;
    const touchUI = document.body.classList.contains('touch-mode');
    const side = touchUI ? Math.round(Utils.clamp(vw * 0.13, 100, 136)) : 0;
    document.documentElement.style.setProperty('--tc-side', `${side}px`);
    const scale = Math.min((vw - 2 * side) / W, vh / H);
    const compact = touchUI || scale < 0.62;
    document.body.classList.toggle('compact', compact);
    if (compact) {
      wrap.style.transform = 'none';
      canvas.style.width = `${W * scale}px`;
      canvas.style.height = `${H * scale}px`;
      canvas.style.left = `${(vw - W * scale) / 2}px`;
      canvas.style.top = `${(vh - H * scale) / 2}px`;
    } else {
      wrap.style.transform = `translate(-50%, -50%) scale(${scale})`;
      canvas.style.width = canvas.style.height = canvas.style.left = canvas.style.top = '';
    }
  }
  window.addEventListener('resize', resize);
  resize();

  /* ---------- main loop (fixed timestep) ---------- */

  const STEP = 1 / 60;
  let acc = 0;
  let last = performance.now();

  function frame(now) {
    requestAnimationFrame(frame);
    let dt = (now - last) / 1000;
    last = now;
    if (dt > 0.1) dt = 0.1;
    if (touch) touch.update(controlsLive());
    if (paused) return;

    acc += dt;
    while (acc >= STEP) {
      if (!inMenu) {
        applyHeldKeys(STEP);
        game.update(STEP);
        // fast-forward bot turns: double-step while a bot holds the floor
        if (game.settings.fastBots && game.activeTank && game.activeTank.isBot &&
            (game.phase === 'aim' || game.phase === 'delay' || game.phase === 'sim')) {
          game.update(STEP);
        }
      } else {
        if (typeof updateSky !== 'undefined' && menuState) {
          updateSky(menuState, STEP, 0);
        }
      }
      acc -= STEP;
    }

    if (!inMenu && game.terrain) {
      game.render(ctx);
    } else {
      drawMenuBackdrop(ctx, now / 1000);
    }
  }

  /* animated synthwave backdrop behind the menu */
  let menuSeedTheme = THEMES[Utils.randInt(0, THEMES.length - 1)];
  let menuState = null;
  let menuTerrain = null;
  const menuCache = Utils.makeCanvas(W, H);

  function drawMenuBackdrop(c, t) {
    if (!menuTerrain) {
      menuTerrain = new Terrain();
      menuState = makeThemeState(menuSeedTheme, menuTerrain.seed);
      drawTerrainCache(menuCache.getContext('2d'), menuTerrain, menuSeedTheme);
    }
    drawSky(c, menuSeedTheme, menuState, t);
    c.drawImage(menuCache, 0, 0);
  }

  requestAnimationFrame(frame);

  /* offline / installable app support */
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => { /* offline mode unavailable */ });
    });
  }
})();

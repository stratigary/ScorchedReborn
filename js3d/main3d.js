'use strict';
/* ===== 3D bootstrap: menus, input, camera mouse controls, fixed-step loop ===== */

(function () {
  // 3D matches save separately from classic 2D ones (XP profiles are shared)
  SaveSystem.SAVE_KEY = 'scorched_reborn_3d_save_v1';
  AudioEngine.loadVolumes && AudioEngine.loadVolumes();
  AudioEngine.spatial = true;   // shield hum etc. come from Audio3D, positioned in the world

  const glCanvas = document.getElementById('gl');
  const hudCanvas = document.getElementById('hud');
  const game = new Game3D();
  const shop = new ShopUI();

  let renderer;
  try {
    renderer = new Renderer3D(glCanvas, game);
  } catch (e) {
    console.error(e);
    document.getElementById('webgl-error').classList.remove('hidden');
    document.getElementById('menu').classList.add('hidden');
    return;
  }
  const hud = new HUD3D(hudCanvas, game, renderer);
  window.__scorched3d = { game, renderer, hud }; // handy for debugging / tests

  const QUALITY_KEY = 'scorched_reborn_3d_quality';
  let quality = 'high';
  try { quality = localStorage.getItem(QUALITY_KEY) || (Mobile.touch ? 'medium' : 'high'); } catch (e) { /* ignore */ }
  document.getElementById('opt-quality').value = quality;
  renderer.setQuality(quality);

  const AUDIO_KEY = 'scorched_reborn_3d_audio';
  let audioMode = 'hrtf';
  try { audioMode = localStorage.getItem(AUDIO_KEY) || 'hrtf'; } catch (e) { /* ignore */ }
  function setAudioMode(m) {
    audioMode = m === 'stereo' ? 'stereo' : 'hrtf';
    Audio3D.setMode(audioMode);
    document.getElementById('opt-audio').value = audioMode;
    document.getElementById('pause-audio').value = audioMode;
    try { localStorage.setItem(AUDIO_KEY, audioMode); } catch (e) { /* ignore */ }
  }
  setAudioMode(audioMode);

  // recorded sounds dropped into sounds/ (found and decoded in the background)
  SoundBank3D.onChange = (bank) => {
    const text = bank.describe();
    for (const id of ['opt-snd-status', 'pause-snd-status']) {
      const el = document.getElementById(id);
      el.textContent = text;
      el.classList.toggle('hidden', !text);
    }
  };
  SoundBank3D.onChange(SoundBank3D);
  SoundBank3D.start();
  document.getElementById('opt-audio').addEventListener('change', e => setAudioMode(e.target.value));
  document.getElementById('pause-audio').addEventListener('change', e => setAudioMode(e.target.value));

  // menu backdrop: a live battlefield slowly orbiting behind the menu
  game.theme = THEMES[Utils.randInt(0, THEMES.length - 1)];
  game.theme3d = theme3dExtra(game.theme);
  game.terrain = new Terrain3D();
  game.terrain.setStyle(game.theme.id);
  game.terrain.generateScenery();
  Replay3D.install();

  const elMenu = document.getElementById('menu');
  const elPause = document.getElementById('pause');
  const elGameOver = document.getElementById('gameover');
  const elSlots = document.getElementById('player-slots');
  const btnStart = document.getElementById('btn-start');
  const btnResume = document.getElementById('btn-resume');
  let paused = false;
  let inMenu = true;

  /* ---------- player slots ---------- */

  const TYPE_OPTIONS = [
    ['human', 'Human'], ['novice', 'Novice AI'], ['amateur', 'Amateur AI'],
    ['pro', 'Professional AI'], ['johnwick', 'John Wick AI'],
  ];
  const DEFAULT_SLOTS = [
    { on: true, name: 'Player 1', type: 'human' },
    { on: true, name: 'Sgt. Rust', type: 'amateur' },
    { on: true, name: 'Maj. Payne', type: 'pro' },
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
      cb.type = 'checkbox'; cb.checked = slot.on; cb.disabled = i < 2;
      const dot = document.createElement('span');
      dot.className = 'dot'; dot.style.background = PLAYER_COLORS[i];
      const name = document.createElement('input');
      name.type = 'text'; name.maxLength = 14; name.value = slot.name;
      const sel = document.createElement('select');
      for (const [val, label] of TYPE_OPTIONS) {
        const o = document.createElement('option');
        o.value = val; o.textContent = label;
        if (val === slot.type) o.selected = true;
        sel.appendChild(o);
      }
      const sync = () => { name.disabled = sel.disabled = !cb.checked; row.classList.toggle('slot-off', !cb.checked); };
      cb.addEventListener('change', sync);
      sync();
      row.append(cb, dot, name, sel);
      row._get = () => cb.checked ? { name: name.value.trim() || `Player ${i + 1}`, type: sel.value } : null;
      elSlots.appendChild(row);
    });
  }
  buildSlots();

  /* ---------- weapon sounds (sfx.js) ---------- */

  // the EFFECTS slider drives both engines; 0.85 is sfx.js's own default level
  function weaponSfxVolume() { return 0.85 * AudioEngine.sfxVol; }
  // the first gesture creates its AudioContext and loads audio/ (once)
  function unlockWeaponSfx() {
    const first = !WeaponSFX3D.unlocked;
    WeaponSFX3D.unlock();
    if (first) {
      WeaponSFX3D.setVolume(weaponSfxVolume());
      WeaponSFX3D.setMuted(inMenu ? !document.getElementById('opt-sound').checked : !game.settings.sound);
    }
  }
  window.addEventListener('pointerdown', unlockWeaponSfx);

  /* ---------- menu actions ---------- */

  function startMatch() {
    AudioEngine.init();
    AudioEngine.resume();
    unlockWeaponSfx();
    const players = Array.from(elSlots.children).map(r => r._get()).filter(Boolean);
    if (players.length < 2) return;
    const sound = document.getElementById('opt-sound').checked;
    AudioEngine.setEnabled(sound);
    WeaponSFX3D.setMuted(!sound);
    const cashOpt = document.getElementById('opt-cash').value;
    const mode = document.getElementById('opt-mode').value;
    if (mode === 'behemoth') players.push({ name: 'THE BEHEMOTH', type: 'behemoth' });
    setQuality(document.getElementById('opt-quality').value);
    game.newMatch({
      players,
      rounds: parseInt(document.getElementById('opt-rounds').value, 10),
      noLevels: document.getElementById('opt-nolevels').checked,
      startCash: cashOpt === 'unlimited' ? Infinity : parseInt(cashOpt, 10),
      weather: document.getElementById('opt-weather').value,
      sound, mode,
    });
    if (sound) AudioEngine.startMusic();
    inMenu = false;
    hud.showHelp = 8;
    elMenu.classList.add('hidden');
    elGameOver.classList.add('hidden');
  }

  function resumeMatch() {
    AudioEngine.init();
    AudioEngine.resume();
    const data = SaveSystem.loadMatch();
    if (!data) { btnResume.classList.add('hidden'); return; }
    unlockWeaponSfx();
    game.restore(data);
    AudioEngine.setEnabled(game.settings.sound);
    WeaponSFX3D.setMuted(!game.settings.sound);
    if (game.settings.sound) AudioEngine.startMusic();
    inMenu = false;
    elMenu.classList.add('hidden');
    elGameOver.classList.add('hidden');
  }

  btnStart.addEventListener('click', startMatch);
  btnResume.addEventListener('click', resumeMatch);
  if (SaveSystem.hasSave()) btnResume.classList.remove('hidden');

  function setQuality(q) {
    quality = q;
    renderer.setQuality(q);
    try { localStorage.setItem(QUALITY_KEY, q); } catch (e) { /* ignore */ }
    resize();
  }

  /* ---------- game callbacks ---------- */

  const elConfirm = document.getElementById('confirm');
  const elConfirmMsg = document.getElementById('confirm-msg');
  const elConfirmTitle = document.getElementById('confirm-title');
  let confirmProceed = null, confirmCancel = null;
  function closeConfirm() { elConfirm.classList.add('hidden'); confirmProceed = confirmCancel = null; }

  game.onConfirm = (message, def, proceed, cancel) => {
    elConfirmTitle.textContent = `⚠ ${def.name.toUpperCase()} ⚠`;
    elConfirmMsg.textContent = message;
    confirmProceed = proceed; confirmCancel = cancel;
    elConfirm.classList.remove('hidden');
  };
  document.getElementById('btn-confirm-fire').addEventListener('click', () => {
    const go = confirmProceed; closeConfirm(); AudioEngine.click(); if (go) go();
  });
  document.getElementById('btn-confirm-cancel').addEventListener('click', () => {
    const stop = confirmCancel; closeConfirm(); if (stop) stop();
  });

  game.onShop = () => shop.open(game, () => game.nextRound());

  game.onGameOver = (standings) => {
    AudioEngine.humReset();
    WeaponSFX3D.stopAll();
    document.getElementById('go-title').textContent = standings.length ? `${standings[0].name} WINS THE WAR` : 'GAME OVER';
    document.getElementById('go-standings').innerHTML = standings.map((s, i) =>
      `<div><span class="st-name" style="color:${s.color}">${i + 1}. ${s.name}</span>` +
      `<span class="st-score">◆ ${s.score}</span>${game.settings.noLevels ? '' : ' &nbsp; Lv' + s.level}</div>`).join('');
    elGameOver.classList.remove('hidden');
  };

  function backToMenu() {
    inMenu = true;
    Audio3D.reset();
    WeaponSFX3D.stopAll();
    game.phase = 'idle';
    AudioEngine.stopMusic();
    AudioEngine.humReset();
    elMenu.classList.remove('hidden');
    btnResume.classList.toggle('hidden', !SaveSystem.hasSave());
  }
  document.getElementById('btn-go-menu').addEventListener('click', () => {
    elGameOver.classList.add('hidden');
    backToMenu();
  });

  /* ---------- pause ---------- */

  const sliderMusic = document.getElementById('pause-music');
  const sliderSfx = document.getElementById('pause-sfx');
  const sliderMusicVal = document.getElementById('pause-music-val');
  const sliderSfxVal = document.getElementById('pause-sfx-val');
  const sliderWeather = document.getElementById('pause-weather');
  const sliderWeatherVal = document.getElementById('pause-weather-val');
  function syncVolumeSliders() {
    sliderMusic.value = Math.round(AudioEngine.musicVol * 100);
    sliderSfx.value = Math.round(AudioEngine.sfxVol * 100);
    sliderMusicVal.textContent = sliderMusic.value;
    sliderSfxVal.textContent = sliderSfx.value;
    sliderWeather.value = Math.round(Audio3D.weatherVol * 100);
    sliderWeatherVal.textContent = sliderWeather.value;
  }
  sliderMusic.addEventListener('input', () => { AudioEngine.setMusicVolume(sliderMusic.value / 100); sliderMusicVal.textContent = sliderMusic.value; });
  sliderSfx.addEventListener('input', () => {
    AudioEngine.setSfxVolume(sliderSfx.value / 100);
    WeaponSFX3D.setVolume(weaponSfxVolume());
    sliderSfxVal.textContent = sliderSfx.value;
  });
  sliderSfx.addEventListener('change', () => AudioEngine.click());
  sliderWeather.addEventListener('input', () => { Audio3D.setWeatherVolume(sliderWeather.value / 100); sliderWeatherVal.textContent = sliderWeather.value; });

  function setPaused(on) {
    if (inMenu || game.phase === 'over') return;
    paused = on;
    elPause.classList.toggle('hidden', !on);
    Audio3D.setPaused(on);
    WeaponSFX3D.setPaused(on);
    if (on) {
      document.getElementById('pause-sound').checked = game.settings.sound;
      document.getElementById('pause-quality').value = quality;
      syncVolumeSliders();
    }
  }
  document.getElementById('btn-pause-resume').addEventListener('click', () => setPaused(false));
  document.getElementById('pause-sound').addEventListener('change', e => {
    game.settings.sound = e.target.checked;
    AudioEngine.setEnabled(e.target.checked);
    WeaponSFX3D.setMuted(!e.target.checked);
    if (e.target.checked) AudioEngine.startMusic(); else AudioEngine.stopMusic();
  });
  document.getElementById('pause-quality').addEventListener('change', e => setQuality(e.target.value));
  document.getElementById('btn-save-quit').addEventListener('click', () => {
    SaveSystem.saveMatch(game);
    setPaused(false);
    backToMenu();
  });

  /* ---------- spectating: fast forward / skip the computers ---------- */

  const elSpectate = document.getElementById('spectate');
  const btnFF = document.getElementById('btn-ff');
  const elFFSpeed = document.getElementById('ff-speed');
  function fastForward() {
    if (!game.spectating || game.skipping) return;
    const x = game.cycleFastForward();
    hud.flashToast(x > 1 ? `FAST FORWARD ${x}\u00d7` : 'NORMAL SPEED');
  }
  function skipRound() {
    if (!game.spectating || game.skipping) return;
    if (replay) stopReplay();
    game.skipRound();
  }
  btnFF.addEventListener('click', e => { fastForward(); e.currentTarget.blur(); });
  document.getElementById('btn-skip').addEventListener('click', e => { skipRound(); e.currentTarget.blur(); });
  let specShown = false, skipFrames = 0;
  function syncSpectate() {
    const show = !inMenu && !paused && !replay && game.spectating && !game.skipping;
    if (show !== specShown) { elSpectate.classList.toggle('hidden', !show); specShown = show; }
    if (show) {
      elFFSpeed.textContent = game.fastForward + '\u00d7';
      btnFF.classList.toggle('on', game.fastForward > 1);
    }
  }

  /* ---------- keyboard ---------- */

  const keys = {};
  let charging = false, chargeHeld = 0;

  /* ---------- instant replay ---------- */

  let replay = null;
  function startReplay() {
    if (replay || !Replay3D.canPlay(game)) { if (!replay) hud.flashToast('NO SHOT TO REPLAY YET'); return; }
    charging = false;
    WeaponSFX3D.stopAll();
    replay = new ReplayPlayer3D(Replay3D.last, game);
    replay.start();
    renderer.replay = replay;
    renderer.cam.replayYaw = renderer.camera.position.x * 0.001;
  }
  function stopReplay() {
    if (!replay) return;
    replay.stop();
    replay = null;
    WeaponSFX3D.stopAll();
    renderer.replay = null;
  }

  // test / debugging hooks (used by the headless browser checks)
  window.__scorched3d.debug = {
    leaveMenu() { inMenu = false; elMenu.classList.add('hidden'); },
    startReplay, stopReplay,
    get replay() { return replay; },
  };

  window.addEventListener('keydown', (e) => {
    AudioEngine.init();
    AudioEngine.resume();
    unlockWeaponSfx();
    ensureSlowMoFilter();
    if (replay && (e.code === 'Escape' || e.code === 'KeyV' || e.code === 'Space')) {
      stopReplay();
      e.preventDefault();
      return;
    }
    if (e.code === 'Escape') {
      if (!elConfirm.classList.contains('hidden')) { const stop = confirmCancel; closeConfirm(); if (stop) stop(); }
      else setPaused(!paused);
      e.preventDefault();
      return;
    }
    if (inMenu || paused) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'Tab', 'PageUp', 'PageDown'].includes(e.code)) e.preventDefault();
    if (keys[e.code]) return;
    keys[e.code] = true;
    switch (e.code) {
      case 'KeyQ': game.cycleWeapon(-1); break;
      case 'KeyE': case 'Tab': game.cycleWeapon(1); break;
      case 'KeyX': game.tryActivateShield(); break;
      case 'KeyC': {
        const m = renderer.cycleCamera();
        hud.flashToast(m === 'aim' ? 'CAMERA: AIM (behind turret)' : m === 'orbit' ? 'CAMERA: ORBIT (drag to rotate)' : 'CAMERA: TACTICAL OVERVIEW');
        break;
      }
      case 'Space': if (game.humanCanAct) { charging = true; chargeHeld = 0; } break;
      case 'KeyV': startReplay(); break;
      case 'KeyG': fastForward(); break;
      case 'KeyN': skipRound(); break;
    }
  });

  window.addEventListener('keyup', (e) => {
    keys[e.code] = false;
    if (e.code === 'Space' && charging) {
      charging = false;
      if (!inMenu && !paused) game.tryFire();
    }
  });

  window.addEventListener('blur', () => { for (const k of Object.keys(keys)) keys[k] = false; charging = false; });

  function applyHeldKeys(dt) {
    if (!game.humanCanAct) { charging = false; return; }
    const fine = keys.ShiftLeft || keys.ShiftRight;
    if (keys.ArrowLeft) game.adjustAzimuth(-1, dt, fine);
    if (keys.ArrowRight) game.adjustAzimuth(1, dt, fine);
    if (keys.ArrowUp) game.adjustElevation(1, dt, fine);
    if (keys.ArrowDown) game.adjustElevation(-1, dt, fine);
    if (keys.KeyR || keys.PageUp || keys.Equal || keys.NumpadAdd) game.adjustPower(1, dt, fine);
    if (keys.KeyF || keys.PageDown || keys.Minus || keys.NumpadSubtract) game.adjustPower(-1, dt, fine);
    if (keys.KeyW) game.drive(1, dt);
    if (keys.KeyS) game.drive(-1, dt);
    if (keys.KeyA) game.turnHull(-1, dt);
    if (keys.KeyD) game.turnHull(1, dt);
    if (charging) {
      chargeHeld += dt;
      if (chargeHeld > 0.18) game.adjustPower(1.6, dt);
    }
  }

  /* ---------- mouse: orbit / zoom ---------- */

  // one pointer orbits; two fingers pinch to zoom
  let dragging = false, lastX = 0, lastY = 0, pinchDist = 0;
  const pointers = new Map();
  const pinchSpan = () => { const [a, b] = Array.from(pointers.values()); return Math.hypot(a.x - b.x, a.y - b.y); };
  glCanvas.addEventListener('contextmenu', e => e.preventDefault());
  glCanvas.addEventListener('pointerdown', e => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragging = pointers.size === 1; lastX = e.clientX; lastY = e.clientY;
    if (pointers.size === 2) pinchDist = pinchSpan();
    glCanvas.setPointerCapture(e.pointerId);
  });
  glCanvas.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const d = pinchSpan();
      if (!inMenu && pinchDist > 0) renderer.zoomBy((pinchDist - d) * 2);
      pinchDist = d;
      return;
    }
    if (!dragging) return;
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    if (!inMenu) renderer.orbitBy(dx, dy);
  });
  const endDrag = (e) => {
    pointers.delete(e.pointerId);
    dragging = false; pinchDist = 0;
    try { glCanvas.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
  };
  glCanvas.addEventListener('pointerup', endDrag);
  glCanvas.addEventListener('pointercancel', endDrag);
  glCanvas.addEventListener('wheel', e => {
    e.preventDefault();
    if (!inMenu) renderer.zoomBy(e.deltaY);
  }, { passive: false });

  /* ---------- resize: scale the 1600x900 stage, render at device resolution ---------- */

  function resize() {
    const scale = Mobile.fitStage(document.getElementById('game-wrap'), W, H);
    const dpr = window.devicePixelRatio || 1;
    const cap = quality === 'high' ? 2 : quality === 'medium' ? 1.25 : 0.85;
    const pr = Utils.clamp(scale * dpr, 0.5, cap);
    renderer.setSize(1600, 900, pr);
    hud.setSize(Utils.clamp(scale * dpr, 1, 2));
  }
  window.addEventListener('resize', resize);
  resize();

  // on-screen controls for touch screens (they press the keys handled above)
  Mobile.controls({ mode: '3d', inMatch: () => !inMenu && !replay, canAct: () => game.humanCanAct });

  /* ---------- main loop ---------- */

  /* ---------- slow motion muffles the mix (low-pass on the master bus) ---------- */

  let slowFilter = null;
  function ensureSlowMoFilter() {
    const A = AudioEngine;
    if (slowFilter || !A.ctx || !A.master) return;
    try {
      slowFilter = A.ctx.createBiquadFilter();
      slowFilter.type = 'lowpass';
      slowFilter.frequency.value = 20000;
      slowFilter.Q.value = 0.7;
      A.master.disconnect();
      A.master.connect(slowFilter);
      slowFilter.connect(A.ctx.destination);
    } catch (e) { slowFilter = null; }
  }
  function updateSlowMoAudio() {
    if (!slowFilter) return;
    const slow = replay ? 0.5 : game.audioTimeScale;
    const target = slow < 0.95 ? 700 + slow * 2400 : 20000;
    slowFilter.frequency.setTargetAtTime(target, AudioEngine.ctx.currentTime, 0.08);
  }

  /* ---------- main loop ---------- */

  const STEP = 1 / 60;
  let acc = 0;
  let last = performance.now();

  function frame(now) {
    requestAnimationFrame(frame);
    let dt = (now - last) / 1000;
    last = now;
    if (dt > 0.1) dt = 0.1;
    if (paused) { renderer.render(0); return; }
    updateSlowMoAudio();
    if (replay) {
      // the match is frozen while the replay re-stages the last volley
      replay.update(dt);
      replay.applyTanks();
      renderer.render(dt);
      hud.draw(dt);
      replay.restoreTanks();
      if (replay.done) stopReplay();
      return;
    }
    syncSpectate();
    if (game.skipping && !inMenu) {
      // the rest of the round, a slice per frame, without the sim's sounds and effects
      // most of each frame goes to the sim; the 3D view only refreshes now and then
      game.runSkip(40);
      acc = 0;
      if (!game.skipping || ++skipFrames % 8 === 0) renderer.render(dt);
      hud.draw(dt);
      return;
    }
    // once only the computers are left, they can be hurried along
    const ff = !inMenu && game.spectating ? game.fastForward : 1;
    acc += dt * (inMenu ? 1 : game.timeScale) * ff;
    while (acc >= STEP) {
      if (!inMenu) { applyHeldKeys(STEP); game.update(STEP); }
      acc -= STEP;
    }
    renderer.render(dt);
    hud.draw(dt);
  }
  requestAnimationFrame(frame);
})();

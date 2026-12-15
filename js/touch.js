'use strict';
/* ===== Touch controls (2D) =====
 * Side columns with readable readouts (weapon, angle, power, wind, fuel) and
 * buttons. Hold buttons drive the same held-key map the keyboard uses, so their
 * rates match the keyboard exactly. Shown once a touch is seen, and only while
 * a match is live.
 *
 *   drag on battlefield   the turret points at your finger
 *   power slider          drag up / down, or tap a spot
 *   FINE toggle           battlefield and slider drags become slow and relative
 *   weapon name           opens a list of owned weapons
 *   FIRE                  tap to fire, hold to charge power, release to launch
 */

const TouchControls = {
  install(opts) {
    const { keys, game, canvas, startCharge, releaseFire, pause, onLayout } = opts;
    const root = document.getElementById('touch-controls');
    if (!root) return null;
    const $ = id => document.getElementById(id);

    let touchMode = false;
    let fine = false;

    const enterTouchMode = () => {
      if (touchMode) return;
      touchMode = true;
      document.body.classList.add('touch-mode');
      if (onLayout) onLayout();
    };
    window.addEventListener('pointerdown', e => {
      if (e.pointerType === 'touch' || e.pointerType === 'pen') enterTouchMode();
      AudioEngine.init();
      AudioEngine.resume();
    }, { capture: true });
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) enterTouchMode();

    const capture = (el, e) => { try { el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ } };

    /* ----- hold buttons mapped onto the keyboard's held-key map ----- */
    root.querySelectorAll('[data-key]').forEach(btn => {
      const code = btn.dataset.key;
      const press = (e) => {
        e.preventDefault();
        capture(btn, e);
        keys[code] = true;
        btn.classList.add('held');
      };
      const release = () => { keys[code] = false; btn.classList.remove('held'); };
      btn.addEventListener('pointerdown', press);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
    });

    /* ----- tap buttons ----- */
    const tap = (id, fn) => {
      const el = $(id);
      el.addEventListener('pointerdown', e => { e.preventDefault(); fn(el); });
    };
    tap('tc-wpn-prev', () => game.cycleWeapon(-1));
    tap('tc-wpn-next', () => game.cycleWeapon(1));
    tap('tc-shield', () => game.tryActivateShield());
    tap('tc-pause', () => { closePicker(); pause(); });
    tap('tc-fine', el => {
      fine = !fine;
      keys.ShiftLeft = fine;
      el.classList.toggle('on', fine);
    });

    /* ----- weapon picker ----- */
    const picker = $('tc-picker');
    const pickerList = $('tc-picker-list');
    function openPicker() {
      if (!game.humanCanAct) return;
      const t = game.activeTank;
      pickerList.innerHTML = '';
      for (const w of t.ownedWeapons()) {
        const b = document.createElement('button');
        b.className = 'tc-pick' + (w.id === t.selectedWeapon ? ' current' : '');
        const name = document.createElement('span');
        name.className = 'tc-pick-name';
        name.textContent = w.name;
        const ammo = document.createElement('span');
        ammo.className = 'tc-pick-ammo';
        const a = t.ammo(w.id);
        ammo.textContent = a === Infinity ? '∞' : `×${a}`;
        b.append(name, ammo);
        b.addEventListener('click', () => { game.selectWeapon(w.id); closePicker(); });
        pickerList.appendChild(b);
      }
      picker.hidden = false;
    }
    function closePicker() { picker.hidden = true; }
    // open on click (finger up), so the release doesn't land on the picker's backdrop and close it
    $('tc-weapon').addEventListener('click', openPicker);
    $('tc-picker-close').addEventListener('click', closePicker);
    picker.addEventListener('click', e => { if (e.target === picker) closePicker(); });

    /* ----- FIRE: hold to charge, release to launch ----- */
    const fireBtn = $('tc-fire');
    let firing = false;
    fireBtn.addEventListener('pointerdown', e => {
      e.preventDefault();
      capture(fireBtn, e);
      if (!game.humanCanAct) return;
      firing = true;
      fireBtn.classList.add('held');
      startCharge();
    });
    const fireUp = (e) => {
      if (!firing) return;
      firing = false;
      fireBtn.classList.remove('held');
      // releasing outside the button (or a cancelled touch) stands down
      const r = fireBtn.getBoundingClientRect();
      const inside = e.type === 'pointerup' && e.clientX >= r.left && e.clientX <= r.right &&
        e.clientY >= r.top && e.clientY <= r.bottom;
      releaseFire(inside);
    };
    fireBtn.addEventListener('pointerup', fireUp);
    fireBtn.addEventListener('pointercancel', fireUp);

    /* ----- battlefield: the turret follows your finger ----- */
    // screen point -> 1600x900 stage point; the canvas picture is letterboxed
    // inside its box (object-fit: contain), so find where the picture sits
    const toStage = (e) => {
      const r = canvas.getBoundingClientRect();
      const s = Math.min(r.width / W, r.height / H);
      const ox = r.left + (r.width - W * s) / 2, oy = r.top + (r.height - H * s) / 2;
      return { x: (e.clientX - ox) / s, y: (e.clientY - oy) / s };
    };
    function aimAt(e) {
      const t = game.activeTank;
      const p = toStage(e);
      const s = t.isBoss ? 1.6 : 1;
      const px = t.x, py = t.y - TANK_H * s;   // turret pivot (see Tank.muzzle)
      const dx = p.x - px, dy = py - p.y;
      if (Math.hypot(dx, dy) < 14) return;      // too close to the turret to read a direction
      let deg = Math.atan2(dy, dx) * 180 / Math.PI;
      if (deg < 0) deg = deg > -90 ? 0 : 180;  // finger below the turret: lie flat on that side
      game.setAngle(deg);
    }
    const PX_DEG_FINE = 0.05;   // FINE: degrees per screen px of sideways drag
    const PX_PWR_FINE = 0.05;   // FINE: power per screen px of vertical drag
    let drag = null;
    canvas.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse') return;
      if (!game.humanCanAct) return;
      e.preventDefault();
      capture(canvas, e);
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: null };
      if (!fine) aimAt(e);
    });
    canvas.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id || !game.humanCanAct) return;
      if (!fine) { aimAt(e); return; }
      // FINE: trackpad-style, locked to whichever axis moves first
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.axis) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        drag.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      }
      const t = game.activeTank;
      if (drag.axis === 'x') game.setAngle(t.angle - dx * PX_DEG_FINE);
      else game.setPower(t.power - dy * PX_PWR_FINE);
      drag.x = e.clientX; drag.y = e.clientY;
    });
    const endDrag = () => { drag = null; };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    /* ----- power slider ----- */
    const track = $('tc-power-track');
    let slide = null;
    const powerAt = (e) => {
      const r = track.getBoundingClientRect();
      return Utils.clamp((r.bottom - e.clientY) / r.height * 100, 1, 100);
    };
    track.addEventListener('pointerdown', e => {
      e.preventDefault();
      if (!game.humanCanAct) return;
      capture(track, e);
      slide = { id: e.pointerId, y: e.clientY };
      if (!fine) game.setPower(powerAt(e));
    });
    track.addEventListener('pointermove', e => {
      if (!slide || e.pointerId !== slide.id || !game.humanCanAct) return;
      if (fine) game.setPower(game.activeTank.power - (e.clientY - slide.y) * PX_PWR_FINE * 2);
      else game.setPower(powerAt(e));
      slide.y = e.clientY;
    });
    const endSlide = () => { slide = null; };
    track.addEventListener('pointerup', endSlide);
    track.addEventListener('pointercancel', endSlide);

    /* ----- readouts (written only when they change) ----- */
    const shown = {};
    const put = (id, value, prop = 'textContent') => {
      const k = id + ':' + prop;
      if (shown[k] === value) return;
      shown[k] = value;
      if (prop === 'height') $(id).style.height = value; else $(id)[prop] = value;
    };
    function updateReadouts() {
      const t = game.activeTank;
      if (!t) return;
      const def = ItemCatalog.weapon(t.selectedWeapon);
      const ammo = t.ammo(def.id);
      put('tc-wpn-name', def.name);
      put('tc-wpn-ammo', ammo === Infinity ? '∞' : `× ${ammo}`);
      put('tc-angle', `${Math.round(t.angle)}°`);
      put('tc-power', `${Math.round(t.power)}`);
      put('tc-power-fill', `${Utils.clamp(t.power, 0, 100)}%`, 'height');
      put('tc-fuel', `FUEL ${Math.round(t.fuel)}`);
      put('tc-shield-n', t.shield ? `${Math.round(t.shield.hp)}hp` : `×${t.ammo('shield')}`);
      const wind = game.wind || 0;
      const ratio = Math.abs(wind) / Math.max(1, (game.theme && game.theme.windMax) || 1);
      const arrows = (wind < 0 ? '◀' : '▶').repeat(1 + Math.floor(ratio * 2.99));
      const speed = Math.abs(wind).toFixed(1);
      put('tc-wind', wind === 0 ? 'calm' : (wind < 0 ? `${arrows} ${speed}` : `${speed} ${arrows}`));
      put('tc-wind', ratio < 0.34 ? 'tc-wind' : ratio < 0.67 ? 'tc-wind mid' : 'tc-wind high', 'className');
    }

    return {
      update(live) {
        const show = touchMode && live;
        root.hidden = !show; // the attribute hides it even if the stylesheet is stale
        root.classList.toggle('hidden', !show);
        const can = game.humanCanAct;
        root.classList.toggle('locked', !can);
        if (!can) {
          if (firing) { firing = false; fireBtn.classList.remove('held'); }
          if (!picker.hidden) closePicker();
          drag = slide = null;
        }
        if (show) updateReadouts();
      },
      releaseAll() {
        root.querySelectorAll('[data-key]').forEach(b => { keys[b.dataset.key] = false; b.classList.remove('held'); });
        keys.ShiftLeft = fine;
        drag = slide = null;
        closePicker();
      },
    };
  },
};

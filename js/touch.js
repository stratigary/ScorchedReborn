'use strict';
/* ===== Touch controls (2D) =====
 * On-screen buttons plus drag-to-aim on the battlefield. Buttons drive the same
 * held-key map the keyboard uses, so aim/power/drive rates match the keyboard
 * exactly. Shown only once a touch is seen, and only while a match is live.
 *
 *   drag on battlefield   horizontal = turret angle, vertical = power
 *   FINE toggle           slows both drag and hold buttons (like SHIFT)
 *   FIRE                  tap to fire, hold to charge power, release to launch
 */

const TouchControls = {
  install(opts) {
    const { keys, game, canvas, startCharge, releaseFire, pause } = opts;
    const root = document.getElementById('touch-controls');
    if (!root) return;

    let touchMode = false;
    let fine = false;

    const enterTouchMode = () => {
      if (touchMode) return;
      touchMode = true;
      document.body.classList.add('touch-mode');
    };
    window.addEventListener('pointerdown', e => {
      if (e.pointerType === 'touch' || e.pointerType === 'pen') enterTouchMode();
      AudioEngine.init();
      AudioEngine.resume();
    }, { capture: true });
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) enterTouchMode();

    /* ----- hold buttons mapped onto the keyboard's held-key map ----- */
    root.querySelectorAll('[data-key]').forEach(btn => {
      const code = btn.dataset.key;
      const press = (e) => {
        e.preventDefault();
        try { btn.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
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
      const el = document.getElementById(id);
      el.addEventListener('pointerdown', e => { e.preventDefault(); fn(el); });
    };
    tap('tc-wpn-prev', () => game.cycleWeapon(-1));
    tap('tc-wpn-next', () => game.cycleWeapon(1));
    tap('tc-shield', () => game.tryActivateShield());
    tap('tc-pause', () => pause());
    tap('tc-fine', el => {
      fine = !fine;
      keys.ShiftLeft = fine;
      el.classList.toggle('on', fine);
    });

    /* ----- FIRE: hold to charge, release to launch ----- */
    const fireBtn = document.getElementById('tc-fire');
    let firing = false;
    fireBtn.addEventListener('pointerdown', e => {
      e.preventDefault();
      try { fireBtn.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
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

    /* ----- drag on the battlefield: trackpad-style aim ----- */
    const DEG_PER_PX = 0.25;   // horizontal: screen px -> degrees
    const PWR_PER_PX = 0.2;    // vertical: screen px -> power points
    let drag = null;
    canvas.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse') return;
      if (!game.humanCanAct) return;
      e.preventDefault();
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: null };
    });
    canvas.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      // lock to whichever axis moves first, so aiming doesn't nudge power
      if (!drag.axis) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        drag.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      }
      const k = fine ? 0.2 : 1;
      // adjustAngle/adjustPower scale by a per-second rate; dt=1 makes `dir` a direct delta
      if (drag.axis === 'x') game.adjustAngle(-dx * DEG_PER_PX * k / 40, 1);
      else game.adjustPower(-dy * PWR_PER_PX * k / 34, 1);
      drag.x = e.clientX; drag.y = e.clientY;
    });
    const endDrag = () => { drag = null; };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    /* ----- per-frame visibility / enabled state ----- */
    return {
      update(live) {
        const show = touchMode && live;
        root.hidden = !show; // the attribute hides it even if the stylesheet is stale
        root.classList.toggle('hidden', !show);
        root.classList.toggle('locked', !game.humanCanAct);
        if (!game.humanCanAct && firing) {
          firing = false;
          fireBtn.classList.remove('held');
        }
      },
      releaseAll() {
        root.querySelectorAll('[data-key]').forEach(b => { keys[b.dataset.key] = false; b.classList.remove('held'); });
        keys.ShiftLeft = fine;
        drag = null;
      },
    };
  },
};

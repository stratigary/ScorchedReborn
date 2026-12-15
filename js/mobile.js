'use strict';
/* ===== Phones, tablets and the Android app =====
 * - fits the fixed 1600x900 stage to the real screen (on phones window.innerWidth can
 *   report a wider layout than the screen, which cropped the menus)
 * - scales the menus up when the stage is drawn small, so they stay readable
 * - on-screen controls for touch screens; they press the same keys the keyboard does,
 *   so the games' own input code handles them
 * - the Android app's back button, and pausing when the app goes to the background
 */
const Mobile = (() => {
  const params = new URLSearchParams(location.search);
  const app = /ScorchedRebornApp/.test(navigator.userAgent);
  const touch = params.get('touch') === '1' || app ||
    (params.get('touch') !== '0' && matchMedia('(pointer: coarse)').matches);   // a finger is the main pointer
  const root = document.documentElement;
  if (touch) root.classList.add('touch');
  if (app) root.classList.add('in-app');

  // every AudioContext the page makes, so the app can silence them in the background
  const audioContexts = [];
  if (app && window.AudioContext) {
    const Base = window.AudioContext;
    window.AudioContext = class extends Base {
      constructor(...args) { super(...args); audioContexts.push(this); }
    };
    if (window.webkitAudioContext) window.webkitAudioContext = window.AudioContext;
  }

  function viewport() {
    const vv = window.visualViewport;
    const w = root.clientWidth || (vv ? vv.width : innerWidth);
    const h = root.clientHeight || (vv ? vv.height : innerHeight);
    return { w, h };
  }

  // scale the stage to fit, and size the menus for what that scale leaves readable
  function fitStage(wrap, W, H) {
    const { w, h } = viewport();
    const scale = Math.min(w / W, h / H);
    wrap.style.transform = `translate(-50%, -50%) scale(${scale})`;
    const zoom = Math.min(2, Math.max(1, 0.8 / scale));
    root.style.setProperty('--ui-zoom', zoom.toFixed(3));
    root.style.setProperty('--ui-zoom-wide', Math.min(zoom, 1.55).toFixed(3));
    return scale;
  }

  /* ---------- synthetic keys ---------- */

  const held = new Set();
  function key(type, code) {
    if (type === 'keydown') { if (held.has(code)) return; held.add(code); } else held.delete(code);
    window.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true }));
  }
  function tapKey(code) { key('keydown', code); key('keyup', code); }
  function releaseAll() { for (const code of Array.from(held)) key('keyup', code); }

  /* ---------- on-screen controls ---------- */

  // [label, key, extra class]. Arrows are laid out as a cross; null leaves a gap.
  const LAYOUTS = {
    '2d': {
      left: { title: 'DRIVE', cross: [null, ['◀', 'KeyA'], ['▶', 'KeyD'], null] },
      right: { title: 'AIM', cross: [['PWR+', 'ArrowUp'], ['◀', 'ArrowLeft'], ['▶', 'ArrowRight'], ['PWR−', 'ArrowDown']] },
      power: null,
      top: [['⏸', 'Escape', 'pause']],
    },
    '3d': {
      left: { title: 'DRIVE', cross: [['▲', 'KeyW'], ['⟲', 'KeyA'], ['⟳', 'KeyD'], ['▼', 'KeyS']] },
      right: { title: 'AIM', cross: [['▲', 'ArrowUp'], ['◀', 'ArrowLeft'], ['▶', 'ArrowRight'], ['▼', 'ArrowDown']] },
      power: [['PWR+', 'KeyR'], ['PWR−', 'KeyF']],
      top: [['⏸', 'Escape', 'pause'], ['🎥', 'KeyC', 'cam'], ['⟲ REPLAY', 'KeyV', 'replay']],
    },
  };

  let ui = null, opts = null, fineOn = false, state = '';

  function button(label, code, cls, hold) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tc-btn' + (cls ? ' tc-' + cls : '');
    b.textContent = label;
    b.dataset.key = code;
    b.addEventListener('pointerdown', e => {
      e.preventDefault();
      e.stopPropagation();
      try { b.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      b.classList.add('down');
      if (hold) key('keydown', code); else tapKey(code);
    });
    const up = e => {
      if (!b.classList.contains('down')) return;
      b.classList.remove('down');
      if (hold) key('keyup', code);
      if (e) e.preventDefault();
    };
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('lostpointercapture', () => up());
    b.addEventListener('contextmenu', e => e.preventDefault());
    return b;
  }

  function cross(def) {
    const box = document.createElement('div');
    box.className = 'tc-cross';
    const slots = ['n', 'w', 'e', 's'];
    def.cross.forEach((d, i) => {
      if (!d) return;
      const b = button(d[0], d[1], 'dir', true);
      b.classList.add('tc-' + slots[i]);
      box.appendChild(b);
    });
    const t = document.createElement('div');
    t.className = 'tc-title';
    t.textContent = def.title;
    box.appendChild(t);
    return box;
  }

  // FINE latches SHIFT, the keyboard's fine-adjust key, while the controls are live
  function setFine(on) {
    fineOn = on;
    if (ui) ui.querySelector('.tc-fine').classList.toggle('on', on);
    if (state === 'active') key(on ? 'keydown' : 'keyup', 'ShiftLeft');
  }

  function buildControls(mode) {
    const L = LAYOUTS[mode];
    ui = document.createElement('div');
    ui.id = 'touch-ui';
    ui.className = 'tc-hidden tc-mode-' + mode;
    const box = cls => { const d = document.createElement('div'); d.className = cls; ui.appendChild(d); return d; };

    // the side columns sit in the letterbox bars that a wide phone leaves beside the stage
    const lcol = box('tc-lcol');
    for (const [label, code, cls] of L.top.slice(1)) lcol.appendChild(button(label, code, cls, false));

    const rcol = box('tc-rcol');
    const [pl, pk, pc] = L.top[0];
    rcol.appendChild(button(pl, pk, pc, false));
    rcol.appendChild(button('WPN ▲', 'KeyQ', 'wpn', false));
    rcol.appendChild(button('WPN ▼', 'KeyE', 'wpn', false));
    rcol.appendChild(button('🛡', 'KeyX', 'shield', false));
    const fine = document.createElement('button');
    fine.type = 'button';
    fine.className = 'tc-btn tc-fine';
    fine.textContent = 'FINE';
    fine.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); setFine(!fineOn); });
    fine.addEventListener('contextmenu', e => e.preventDefault());
    rcol.appendChild(fine);
    rcol.appendChild(button('FIRE', 'Space', 'fire', true));

    box('tc-left').appendChild(cross(L.left));
    const aim = box('tc-aim');
    if (L.power) {
      const pw = document.createElement('div');
      pw.className = 'tc-power';
      for (const [label, code] of L.power) pw.appendChild(button(label, code, 'pwr', true));
      aim.appendChild(pw);
    }
    aim.appendChild(cross(L.right));

    document.body.appendChild(ui);
    // a stray key-up (window blur) must not leave FINE looking on
    window.addEventListener('blur', () => { held.clear(); if (fineOn) { fineOn = false; ui.querySelector('.tc-fine').classList.remove('on'); } });
  }

  function overlayUp() {
    for (const el of document.querySelectorAll('#game-wrap .overlay')) {
      if (!el.classList.contains('hidden')) return true;
    }
    return false;
  }

  function sync() {
    if (!ui) return;
    let next = 'hidden';
    if (!overlayUp() && (!opts.inMatch || opts.inMatch())) next = opts.canAct && opts.canAct() ? 'active' : 'idle';
    if (next === state) return;
    state = next;
    if (next !== 'active') releaseAll();
    else if (fineOn) key('keydown', 'ShiftLeft');
    ui.className = 'tc-' + next + ' tc-mode-' + opts.mode;
  }

  // the games call this once their input handlers are listening
  function controls(o) {
    opts = o;
    if (!touch || ui) return;
    const hint = document.createElement('div');
    hint.id = 'rotate-hint';
    hint.innerHTML = '<div>⟳</div>Turn your phone sideways to play';
    document.body.appendChild(hint);
    buildControls(o.mode);
    setInterval(sync, 120);
    sync();
  }

  /* ---------- the Android app ---------- */

  function visible(id) { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden'); }

  // the back button: true when the page handled it (paused, closed a dialog)
  function back() {
    if (visible('confirm') || visible('pause')) { tapKey('Escape'); return true; }
    if (visible('menu') || visible('webgl-error')) return false;
    if (visible('gameover')) { const b = document.getElementById('btn-go-menu'); if (b) b.click(); return true; }
    if (visible('shop')) return true;    // DONE leaves the shop; back shouldn't drop the round
    tapKey('Escape');
    return true;
  }

  function appHidden() {
    releaseAll();
    if (!visible('menu') && !visible('pause') && !visible('shop') && !visible('gameover') && !visible('confirm') && !visible('webgl-error') &&
        (!opts || !opts.inMatch || opts.inMatch())) tapKey('Escape');
    for (const c of audioContexts) { try { if (c.state === 'running') { c.__appSuspended = true; c.suspend(); } } catch (_) { /* ignore */ } }
  }
  function appShown() {
    for (const c of audioContexts) { try { if (c.__appSuspended) { c.__appSuspended = false; c.resume(); } } catch (_) { /* ignore */ } }
  }

  return { touch, app, viewport, fitStage, controls, back, appHidden, appShown, tapKey };
})();

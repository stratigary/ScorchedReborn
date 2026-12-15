'use strict';
/* ===== 3D HUD: a 2D canvas layered over the WebGL view =====
 * Player panel, roster + wind compass, tactical minimap, name tags,
 * speech bubbles, banners and the controls strip. Coordinates are in the
 * fixed 1600x900 stage space (the canvas is supersampled for crispness).
 */

class HUD3D {
  constructor(canvas, game, renderer) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.game = game;
    this.r = renderer;
    this.pixelRatio = 1;
    this._mini = document.createElement('canvas');
    this._mini.width = this._mini.height = 256;
    this._miniVersion = -1;
    this._miniTimer = 0;
    this._miniTerrain = null;
    this.showHelp = 6;          // seconds the controls strip stays fully visible
    this.toast = null;
  }

  setSize(pixelRatio) {
    this.pixelRatio = pixelRatio;
    this.canvas.width = Math.round(1600 * pixelRatio);
    this.canvas.height = Math.round(900 * pixelRatio);
  }

  flashToast(text) { this.toast = { text, t: 1.6 }; }

  draw(dt) {
    const ctx = this.ctx;
    ctx.setTransform(this.pixelRatio, 0, 0, this.pixelRatio, 0, 0);
    ctx.clearRect(0, 0, 1600, 900);
    const g = this.game;
    if (!g.terrain || g.phase === 'idle') return;

    const cine = this.r._cine || 0;
    this._drawTags(ctx);
    this._drawBubbles(ctx);
    if (cine < 0.5) {
      ctx.save();
      ctx.globalAlpha = 1 - cine * 2;
      this._drawPanels(ctx);
      this._drawMinimap(ctx, dt);
      this._drawHelp(ctx, dt);
      ctx.restore();
    }
    if (cine > 0.01) this._drawCinematic(ctx, cine);

    if (FX3D.tintAlpha > 0.01) {
      ctx.fillStyle = `rgba(50,210,80,${Math.min(0.4, FX3D.tintAlpha * 0.7)})`;
      ctx.fillRect(0, 0, 1600, 900);
    }
    if (FX3D.flashAlpha > 0) {
      ctx.fillStyle = `rgba(255,255,255,${Utils.clamp(FX3D.flashAlpha, 0, 1)})`;
      ctx.fillRect(0, 0, 1600, 900);
    }
    if (g.nukeWindup) {
      // the screen edges pulse red with the siren
      const w = g.nukeWindup, pulse = 0.5 + 0.5 * Math.sin(w.t * Math.PI * 2 * 0.9);
      const vg = ctx.createRadialGradient(800, 450, 300, 800, 450, 980);
      vg.addColorStop(0, 'rgba(255,30,10,0)');
      vg.addColorStop(1, `rgba(255,30,10,${(0.12 + 0.16 * pulse).toFixed(3)})`);
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, 1600, 900);
    }
    if (g.banner && (cine < 0.3 || g.banner.nuke)) this._drawBanner(ctx);
    if (this.toast) {
      this.toast.t -= dt;
      ctx.save();
      ctx.globalAlpha = Utils.clamp(this.toast.t / 0.4, 0, 1);
      ctx.font = '15px "Lucida Console", Monaco, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(4,8,14,0.75)';
      const w = ctx.measureText(this.toast.text).width + 30;
      ctx.fillRect(800 - w / 2, 120, w, 30);
      ctx.fillStyle = '#9fe8ff';
      ctx.fillText(this.toast.text, 800, 140);
      ctx.restore();
      if (this.toast.t <= 0) this.toast = null;
    }
  }

  /* ---------- floating name tags + health bars ---------- */

  _drawTags(ctx) {
    const g = this.game;
    ctx.save();
    ctx.textAlign = 'center';
    for (const t of g.tanks) {
      const p = this.r.project(t.x, t.y + 40 * t.scale, t.z);
      if (!p) continue;
      const dist = this.r.camera.position.distanceTo(new THREE.Vector3(t.x, t.y, t.z));
      const s = Utils.clamp(320 / dist, 0.55, 1.15);
      const isActive = t === g.activeTank && g.phase !== 'over';
      ctx.globalAlpha = t.alive ? 1 : 0.55;
      ctx.font = `${t.isBoss ? 'bold ' : ''}${Math.round(12 * s + 2)}px "Lucida Console", Monaco, monospace`;
      const label = t.isBoss ? '★ THE BEHEMOTH ★' : t.name;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.strokeText(t.alive ? label : `${label} ✝`, p.x, p.y);
      ctx.fillStyle = isActive ? '#ffffff' : 'rgba(235,242,255,0.85)';
      ctx.fillText(t.alive ? label : `${label} ✝`, p.x, p.y);
      if (!t.alive) continue;
      const bw = 44 * s, bh = 5 * s;
      const maxHp = t.isBoss ? 600 : 100;
      const hpT = t.health / maxHp;
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(p.x - bw / 2 - 1, p.y + 5, bw + 2, bh + 2);
      ctx.fillStyle = hpT > 0.5 ? '#5cd65c' : hpT > 0.25 ? '#ffd54f' : '#ff5252';
      ctx.fillRect(p.x - bw / 2, p.y + 6, bw * hpT, bh);
      if (t.shield) {
        ctx.fillStyle = '#7fd4ff';
        ctx.fillRect(p.x - bw / 2, p.y + 6 + bh + 2, bw * t.shield.hp / t.shield.max, 2.5 * s);
      }
      ctx.fillStyle = t.color;
      ctx.fillRect(p.x - bw / 2 - 7 * s, p.y + 5, 4 * s, bh + 2);
      if (t.buried) {
        ctx.fillStyle = '#caa472';
        ctx.fillText('BURIED', p.x, p.y - 16 * s);
      }
      if (isActive) {
        const bob = Math.sin(g.time * 5) * 4;
        ctx.fillStyle = t.color;
        ctx.beginPath();
        const ty = p.y - 22 * s - bob;
        ctx.moveTo(p.x, ty + 8);
        ctx.lineTo(p.x - 7, ty - 4);
        ctx.lineTo(p.x + 7, ty - 4);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.6)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
    // off-screen enemy indicators for the active human
    const me = g.activeTank;
    if (g.humanCanAct && me) {
      for (const t of g.tanks) {
        if (t === me || !t.alive) continue;
        const p = this.r.project(t.x, t.y + 12, t.z);
        if (p && p.x > 20 && p.x < 1580 && p.y > 20 && p.y < 880) continue;
        // direction relative to the camera view
        const cam = this.r.camera;
        const v = new THREE.Vector3(t.x, t.y, t.z).applyMatrix4(cam.matrixWorldInverse);
        const ang = Math.atan2(-v.y, v.x);
        const ex = 800 + Math.cos(ang) * 700, ey = 450 + Math.sin(ang) * 380;
        ctx.save();
        ctx.translate(Utils.clamp(ex, 30, 1570), Utils.clamp(ey, 30, 870));
        ctx.rotate(ang);
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = t.color;
        ctx.beginPath();
        ctx.moveTo(12, 0); ctx.lineTo(-6, -8); ctx.lineTo(-6, 8); ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.restore();
  }

  _drawBubbles(ctx) {
    ctx.save();
    ctx.font = '13px "Lucida Console", Monaco, monospace';
    ctx.textAlign = 'center';
    ctx.lineWidth = 2;
    for (const b of FX3D.bubbles) {
      let x = b.x, y = b.y, z = b.z;
      if (b.follow) { x = b.follow.x; y = b.follow.y + 50 * b.follow.scale; z = b.follow.z; }
      if (b.damage) y += b.age * 30;
      const p = this.r.project(x, y, z);
      if (!p) continue;
      const fadeIn = Math.min(1, b.age * 6);
      const fadeOut = Math.min(1, (b.ttl - b.age) * 3);
      ctx.globalAlpha = Math.min(fadeIn, fadeOut);
      if (b.damage) {
        ctx.font = 'bold 18px "Lucida Console", Monaco, monospace';
        ctx.strokeStyle = 'rgba(0,0,0,0.8)';
        ctx.lineWidth = 4;
        ctx.strokeText(b.text, p.x, p.y);
        ctx.fillStyle = b.color;
        ctx.fillText(b.text, p.x, p.y);
        ctx.font = '13px "Lucida Console", Monaco, monospace';
        ctx.lineWidth = 2;
        continue;
      }
      const w = Math.max(60, ctx.measureText(b.text).width + 22);
      const h = 26;
      const x0 = Utils.clamp(p.x - w / 2, 6, 1600 - w - 6);
      const y0 = Utils.clamp(p.y - h - 14, 8, 860);
      ctx.fillStyle = 'rgba(8,12,20,0.92)';
      ctx.strokeStyle = b.color;
      ctx.beginPath(); ctx.rect(x0, y0, w, h); ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(Utils.clamp(p.x - 6, x0 + 8, x0 + w - 20), y0 + h);
      ctx.lineTo(Utils.clamp(p.x + 6, x0 + 20, x0 + w - 8), y0 + h);
      ctx.lineTo(Utils.clamp(p.x, x0 + 10, x0 + w - 10), y0 + h + 9);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = b.color;
      ctx.fillText(b.text, x0 + w / 2, y0 + h / 2 + 4.5);
    }
    ctx.restore();
  }

  /* ---------- panels ---------- */

  _panel(ctx, x, y, w, h) {
    const grad = ctx.createLinearGradient(0, y, 0, y + h);
    grad.addColorStop(0, 'rgba(18,26,44,0.82)');
    grad.addColorStop(1, 'rgba(4,7,13,0.82)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, 9); else ctx.rect(x, y, w, h);
    ctx.fill();
    ctx.strokeStyle = 'rgba(110,150,210,0.45)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  _drawPanels(ctx) {
    const g = this.game;
    const t = g.activeTank;
    if (!t) return;
    ctx.save();
    ctx.font = '13px "Lucida Console", Monaco, monospace';
    ctx.textAlign = 'left';
    const px = 14, py = 12;
    const ls = t.lastShot;
    this._panel(ctx, px - 4, py - 4, 340, ls ? 154 : 136);
    ctx.fillStyle = t.color;
    ctx.fillRect(px, py + 2, 10, 10);
    ctx.fillStyle = '#fff';
    ctx.fillText(`${t.name}${t.isBot ? ' [' + (AI_PROFILES[t.type] || {}).label + ']' : ''}`, px + 18, py + 11);

    const bar = (label, x, y, w, frac, color, text) => {
      ctx.fillStyle = '#9fb4d8';
      ctx.fillText(label, x, y + 9);
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(x + 58, y, w, 11);
      ctx.fillStyle = color;
      ctx.fillRect(x + 58, y, w * Utils.clamp(frac, 0, 1), 11);
      ctx.strokeStyle = 'rgba(120,140,180,0.4)';
      ctx.strokeRect(x + 58, y, w, 11);
      if (text) { ctx.fillStyle = '#fff'; ctx.fillText(text, x + 58 + w + 8, y + 10); }
    };
    const maxHp = t.isBoss ? 600 : 100;
    bar('HP', px, py + 22, 150, t.health / maxHp, t.health > maxHp / 2 ? '#5cd65c' : t.health > maxHp / 4 ? '#ffd54f' : '#ff5252', `${t.health}`);
    bar('FUEL', px, py + 38, 150, t.fuel / Math.max(1, t.maxFuel), '#e8a33c', `${Math.round(t.fuel)}`);
    bar('PWR', px, py + 54, 150, t.power / 100, '#7fd4ff', `${Math.round(t.power)}`);

    ctx.fillStyle = '#9fb4d8';
    // shorted by an EMP: the readouts flicker and drift
    const fried = t.shortedTurn && !t.isBot;
    const jit = (k) => fried ? Math.sin(g.time * 13 + k) * 4 + Math.sin(g.time * 31 + k * 2) * 2.5 : 0;
    ctx.fillText(`ELEV ${(t.angle + jit(1)).toFixed(1)}°`, px, py + 82);
    ctx.fillText(`BRG ${V3.wrapDeg(t.azimuth + jit(2)).toFixed(1)}°`, px + 118, py + 82);
    // nearest enemy range-finder (distance only — aiming is still your job)
    const enemies = g.tanks.filter(o => o.alive && o !== t);
    if (fried) {
      ctx.fillStyle = '#c8a8ff';
      ctx.fillText('RNG ---', px + 236, py + 82);
    } else if (enemies.length) {
      enemies.sort((a, b) => V3.dist2D(t.x, t.z, a.x, a.z) - V3.dist2D(t.x, t.z, b.x, b.z));
      const e = enemies[0];
      ctx.fillStyle = '#c8a8ff';
      ctx.fillText(`RNG ${Math.round(V3.dist2D(t.x, t.z, e.x, e.z))}`, px + 236, py + 82);
    }
    ctx.fillStyle = '#ffd54f';
    ctx.fillText(Utils.money(t.cash), px, py + 102);
    if (!g.settings.noLevels) {
      ctx.fillStyle = '#7dff9a';
      ctx.fillText(`Lv${t.level}`, px + 118, py + 102);
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(px + 152, py + 94, 70, 8);
      ctx.fillStyle = '#39ff6a';
      ctx.fillRect(px + 152, py + 94, 70 * t.xpProgress(), 8);
    }
    const def = ItemCatalog.weapon(t.selectedWeapon);
    const ammo = t.ammo(def.id);
    ctx.fillStyle = '#fff';
    ctx.fillText(`◈ ${def.name}  ${ammo === Infinity ? '∞' : 'x' + ammo}`, px, py + 122);
    if (t.shield) {
      ctx.fillStyle = '#9fe8ff';
      const bat = t.ammo('battery');
      ctx.fillText(`SHIELD ${Math.round(t.shield.hp)}${bat > 0 && t.shield.hp < t.shield.max ? '  [X] battery x' + bat : ''}`, px + 230, py + 122);
    }
    if (ls) {
      ctx.fillStyle = '#ffc14a';
      ctx.fillText(`LAST  BRG ${ls.az.toFixed(1)}°  EL ${ls.el.toFixed(1)}°  PWR ${Math.round(ls.power)}`, px, py + 141);
    }

    // right panel: round, wind compass, roster
    const rw = 250;
    const rx = 1600 - rw - 10, ry = 12;
    const rh = 92 + g.tanks.length * 16;
    this._panel(ctx, rx - 4, ry - 4, rw, rh);
    ctx.fillStyle = '#fff';
    ctx.fillText(`ROUND ${g.round}/${g.totalRounds}`, rx + 4, ry + 11);
    ctx.fillStyle = '#9fb4d8';
    ctx.fillText(g.theme.name, rx + 112, ry + 11);
    const W = this._shownWind();
    this._drawWindCompass(ctx, rx + 34, ry + 52, W);
    const ratio = W.speed / Math.max(1, g.theme.windMax);
    ctx.fillStyle = W.glitch ? '#9fe8ff' : ratio < 0.34 ? '#46d846' : ratio < 0.67 ? '#ffd54f' : '#ff5252';
    ctx.fillText(W.glitch ? 'WIND ERR' : `WIND ${W.speed.toFixed(1)}`, rx + 76, ry + 40);
    ctx.fillStyle = '#9fb4d8';
    const wb = W.speed > 0 ? V3.bearing(0, 0, W.x, W.z) : 0;
    ctx.fillText(W.glitch ? 'SENSOR FAULT' : W.speed > 0 ? `toward ${wb.toFixed(0)}°` : 'calm', rx + 76, ry + 58);
    if (g.settings.weather === 'wtf') { ctx.fillStyle = '#ff7ad9'; ctx.fillText('GUSTY!', rx + 176, ry + 40); }
    g.tanks.forEach((tk, i) => {
      const yy = ry + 96 + i * 16;
      ctx.fillStyle = tk.color;
      ctx.fillRect(rx + 4, yy - 8, 8, 8);
      ctx.fillStyle = tk.alive ? (tk === t ? '#ffffff' : '#dfe8ff') : '#5a6678';
      ctx.fillText(`${tk.name.slice(0, 12)} ${tk.alive ? tk.health : '✝'}  ◆${tk.score}`, rx + 18, yy);
    });

    if (t.isBot && g.phase === 'aim') {
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.fillText(`${t.name} is aiming${'.'.repeat(1 + Math.floor(g.time * 2) % 3)}`, 800, 30);
    } else if (g.humanCanAct) {
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillText(`${t.name}'s turn`, 800, 30);
    }
    if (t.shortedTurn && t.alive && (g.phase === 'aim' || g.phase === 'delay')) {
      ctx.textAlign = 'center';
      const msg = '\u26a1 EMP: SYSTEMS SHORTED \u2014 no driving, no shield, no targeting this turn';
      ctx.font = 'bold 14px "Lucida Console", Monaco, monospace';
      const mw = ctx.measureText(msg).width + 28;
      ctx.fillStyle = 'rgba(6,14,30,0.78)';
      ctx.fillRect(800 - mw / 2, 38, mw, 24);
      ctx.strokeStyle = 'rgba(127,200,255,0.55)';
      ctx.strokeRect(800 - mw / 2 + 0.5, 38.5, mw - 1, 23);
      ctx.fillStyle = `rgba(170,236,255,${(0.7 + 0.3 * Math.abs(Math.sin(g.time * 7))).toFixed(2)})`;
      ctx.fillText(msg, 800, 55);
    }
    ctx.restore();
  }

  /**
   * The wind as the active tank's instruments report it: the truth, or after
   * an EMP a confident wrong reading that now and then drops out entirely.
   */
  _shownWind() {
    const g = this.game, t = g.activeTank;
    if (t && t.shortedTurn && !t.isBot && t.fakeWind) {
      const w = t.fakeWind;
      return { x: w.x, z: w.z, speed: Math.hypot(w.x, w.z), glitch: (g.time * 1.7) % 1 < 0.14 };
    }
    return { x: g.wind.x, z: g.wind.z, speed: g.windSpeed, glitch: false };
  }

  /** Wind arrow drawn relative to the camera's view direction. */
  _drawWindCompass(ctx, cx, cy, W = this._shownWind()) {
    const g = this.game;
    const cam = this.r.camera;
    const fwd = new THREE.Vector3();
    cam.getWorldDirection(fwd);
    const camYaw = Math.atan2(fwd.z, fwd.x);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = 'rgba(160,190,230,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(0, 0, 24, 0, TAU); ctx.stroke();
    ctx.fillStyle = 'rgba(160,190,230,0.6)';
    ctx.font = '9px "Lucida Console", Monaco, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('VIEW', 0, -27);
    const ws = W.glitch ? 0 : W.speed;
    if (ws > 0) {
      const wa = Math.atan2(W.z, W.x) - camYaw; // 0 = blowing away from camera
      const ratio = Utils.clamp(ws / Math.max(1, g.theme.windMax), 0, 1.5);
      const len = 8 + 14 * Math.min(1, ratio);
      // the arrow is drawn pointing up (= away from the camera); a positive
      // relative angle swings it clockwise, toward the camera's right
      ctx.rotate(wa);
      ctx.strokeStyle = ratio < 0.34 ? '#46d846' : ratio < 0.67 ? '#ffd54f' : '#ff5252';
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(0, len); ctx.lineTo(0, -len + 6); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, -len - 2); ctx.lineTo(-6, -len + 8); ctx.lineTo(6, -len + 8); ctx.closePath(); ctx.fill();
    } else {
      ctx.fillStyle = '#46d846';
      ctx.beginPath(); ctx.arc(0, 0, 3, 0, TAU); ctx.fill();
    }
    ctx.restore();
  }

  /* ---------- tactical minimap ---------- */

  _rebuildMini() {
    const ter = this.game.terrain;
    const mc = this._mini.getContext('2d');
    const img = mc.createImageData(256, 256);
    const th = this.game.theme;
    const lo = FX3D.rgb(th.soilBottom), hi = FX3D.rgb(th.id === 'matrix' ? '#1f7a3c' : th.id === 'volcano' ? '#6a5a56' : th.cap);
    for (let j = 0; j < 256; j++) {
      for (let i = 0; i < 256; i++) {
        const x = (i + 0.5) * CELL3D, z = (j + 0.5) * CELL3D;
        const h = ter.heightAt(x, z);
        const t = Utils.clamp((h - 40) / 360, 0, 1);
        const gx = ter.heightAt(x + 6, z) - ter.heightAt(x - 6, z);
        const shade = Utils.clamp(1 - gx * 0.03, 0.55, 1.35);
        const k = (j * 256 + i) * 4;
        const soot = ter.soot[Math.round(j) * VERTS3D + Math.round(i)] * 0.6;
        img.data[k] = 255 * Utils.clamp((lo[0] + (hi[0] - lo[0]) * t) * shade * (1 - soot), 0, 1);
        img.data[k + 1] = 255 * Utils.clamp((lo[1] + (hi[1] - lo[1]) * t) * shade * (1 - soot), 0, 1);
        img.data[k + 2] = 255 * Utils.clamp((lo[2] + (hi[2] - lo[2]) * t) * shade * (1 - soot), 0, 1);
        img.data[k + 3] = 255;
      }
    }
    mc.putImageData(img, 0, 0);
    this._miniVersion = ter.version;
    this._miniTerrain = ter;
  }

  _drawMinimap(ctx, dt) {
    const g = this.game;
    this._miniTimer -= dt;
    if (g.terrain !== this._miniTerrain || (g.terrain.version !== this._miniVersion && this._miniTimer <= 0)) {
      this._rebuildMini();
      this._miniTimer = 0.4;
    }
    // touch screens: top-left under the player panel, clear of the on-screen aim pad
    const touch = typeof Mobile !== 'undefined' && Mobile.touch;
    const S = 196, x0 = touch ? 10 : 1600 - S - 14, y0 = touch ? 182 : 900 - S - 14;
    const k = S / MAP3D;
    ctx.save();
    this._panel(ctx, x0 - 6, y0 - 6, S + 12, S + 12);
    ctx.globalAlpha = 0.92;
    ctx.drawImage(this._mini, x0, y0, S, S);
    ctx.globalAlpha = 1;
    // camera view wedge
    const cam = this.r.camera;
    const fwd = new THREE.Vector3();
    cam.getWorldDirection(fwd);
    const cx = x0 + Utils.clamp(cam.position.x, 0, MAP3D) * k, cz = y0 + Utils.clamp(cam.position.z, 0, MAP3D) * k;
    const ya = Math.atan2(fwd.z, fwd.x);
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.beginPath();
    ctx.moveTo(cx, cz);
    ctx.arc(cx, cz, 70, ya - 0.5, ya + 0.5);
    ctx.closePath();
    ctx.fill();

    const me = g.activeTank;
    // last impact of the active tank
    if (me && me.lastImpact && !me.isBot) {
      ctx.strokeStyle = '#ffd54f';
      ctx.lineWidth = 1.5;
      const lx = x0 + me.lastImpact.x * k, lz = y0 + me.lastImpact.z * k;
      ctx.beginPath(); ctx.moveTo(lx - 4, lz - 4); ctx.lineTo(lx + 4, lz + 4); ctx.moveTo(lx + 4, lz - 4); ctx.lineTo(lx - 4, lz + 4); ctx.stroke();
    }
    // shells
    ctx.fillStyle = '#ffffff';
    for (const p of g.projectiles) {
      if (!g.terrain.inBounds(p.x, p.z)) continue;
      ctx.fillRect(x0 + p.x * k - 1.5, y0 + p.z * k - 1.5, 3, 3);
    }
    for (const t of g.tanks) {
      const tx = x0 + t.x * k, tz = y0 + t.z * k;
      if (t.alive && t === me) {
        // aim line along the turret bearing
        const d = V3.aimDir(t.azimuth, 0);
        ctx.strokeStyle = 'rgba(255,255,255,0.75)';
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(tx, tz); ctx.lineTo(tx + d.x * 70, tz + d.z * 70); ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.fillStyle = t.alive ? t.color : '#555';
      ctx.strokeStyle = t === me ? '#ffffff' : 'rgba(0,0,0,0.7)';
      ctx.lineWidth = t === me ? 2 : 1;
      ctx.beginPath(); ctx.arc(tx, tz, t.isBoss ? 5.5 : 4, 0, TAU); ctx.fill(); ctx.stroke();
    }
    // world wind arrow on the map corner
    const ws = g.windSpeed;
    if (ws > 0) {
      const ax = x0 + 18, az = y0 + 18;
      const ux = g.wind.x / ws, uz = g.wind.z / ws;
      const len = 6 + 8 * Math.min(1, ws / Math.max(1, g.theme.windMax));
      ctx.strokeStyle = '#ffffff';
      ctx.fillStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(ax - ux * len, az - uz * len); ctx.lineTo(ax + ux * len, az + uz * len); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(ax + ux * (len + 4), az + uz * (len + 4));
      ctx.lineTo(ax + ux * len - uz * 4, az + uz * len + ux * 4);
      ctx.lineTo(ax + ux * len + uz * 4, az + uz * len - ux * 4);
      ctx.closePath(); ctx.fill();
    }
    ctx.font = '10px "Lucida Console", Monaco, monospace';
    ctx.fillStyle = 'rgba(200,220,255,0.7)';
    ctx.textAlign = 'right';
    ctx.fillText('TACTICAL', x0 + S - 4, y0 + S - 5);
    ctx.restore();
  }

  _drawHelp(ctx, dt) {
    const g = this.game;
    if (!g.humanCanAct) return;
    if (typeof Mobile !== 'undefined' && Mobile.touch) return;   // the on-screen buttons say it
    this.showHelp = Math.max(0, this.showHelp - dt);
    const a = 0.35 + 0.65 * Utils.clamp(this.showHelp / 1.5, 0, 1);
    ctx.save();
    ctx.globalAlpha = a;
    ctx.font = '12px "Lucida Console", Monaco, monospace';
    ctx.textAlign = 'center';
    const text = '←/→ turret · ↑/↓ elevation · R/F power · SHIFT fine · SPACE fire · W/S drive · A/D steer · Q/E weapon · X shield/battery · C camera · V replay · ESC pause';
    const w = ctx.measureText(text).width + 24;
    ctx.fillStyle = 'rgba(4,8,14,0.7)';
    ctx.fillRect(800 - w / 2 - 110, 900 - 34, w, 24);
    ctx.fillStyle = '#cfe3ff';
    ctx.fillText(text, 800 - 110, 900 - 17);
    ctx.restore();
  }

  /* ---------- kill cam / replay: letterbox and titles ---------- */

  _drawCinematic(ctx, cine) {
    const g = this.game;
    const bar = 92 * Utils.smoothstep(cine);
    ctx.save();
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 1600, bar);
    ctx.fillRect(0, 900 - bar, 1600, bar);
    ctx.globalAlpha = Utils.clamp((cine - 0.4) / 0.6, 0, 1);
    const R = this.r.replay;
    const kc = g.killcam;
    ctx.textAlign = 'left';
    if (R) {
      const blink = Math.floor(performance.now() / 500) % 2 === 0;
      ctx.fillStyle = blink ? '#ff3030' : 'rgba(255,48,48,0.35)';
      ctx.beginPath(); ctx.arc(60, 52, 9, 0, TAU); ctx.fill();
      ctx.font = 'bold 26px "Lucida Console", Monaco, monospace';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(R.kill ? 'INSTANT REPLAY · KILL SHOT' : 'INSTANT REPLAY', 82, 61);
      ctx.font = '15px "Lucida Console", Monaco, monospace';
      ctx.fillStyle = '#9fe8ff';
      const sh = R.rec.shooter;
      ctx.fillText(`${sh ? sh.name : ''}${R.rec.weapon ? ' · ' + R.rec.weapon : ''}`, 82, 84);
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fillText('V / ESC  skip', 1560, 900 - 38);
      // progress line
      const prog = Utils.clamp(R.t / (R.rec.frames.length + 90), 0, 1);
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.fillRect(0, 900 - bar, 1600, 3);
      ctx.fillStyle = '#ff5050';
      ctx.fillRect(0, 900 - bar, 1600 * prog, 3);
    } else if (kc) {
      const dead = !kc.victim.alive;
      ctx.textAlign = 'center';
      ctx.font = 'bold 44px "Lucida Console", Monaco, monospace';
      ctx.shadowColor = dead ? '#ff3030' : '#ffffff';
      ctx.shadowBlur = 24;
      ctx.fillStyle = dead ? '#ff5a4a' : '#ffffff';
      ctx.fillText(dead ? 'ELIMINATED' : 'INCOMING', 800, 900 - bar + 56);
      ctx.shadowBlur = 0;
      ctx.font = '18px "Lucida Console", Monaco, monospace';
      ctx.fillStyle = '#e8eefc';
      const who = kc.victim.name;
      const by = kc.killer && kc.killer !== kc.victim ? ` by ${kc.killer.name}` : '';
      ctx.fillText(`${who}${dead ? by : ''}${kc.weapon && dead ? ' · ' + kc.weapon : ''}`, 800, 900 - bar + 82);
    }
    ctx.restore();
  }

  _drawBanner(ctx) {
    const b = this.game.banner;
    const a = Utils.clamp(b.timer / 0.4, 0, 1);
    ctx.save();
    ctx.globalAlpha = Math.min(1, a);
    ctx.textAlign = 'center';
    const grad = ctx.createLinearGradient(0, 0, 1600, 0);
    grad.addColorStop(0, 'rgba(4,6,12,0)');
    grad.addColorStop(0.2, 'rgba(4,6,12,0.6)');
    grad.addColorStop(0.8, 'rgba(4,6,12,0.6)');
    grad.addColorStop(1, 'rgba(4,6,12,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 250 - 64, 1600, 116);
    ctx.font = '40px "Lucida Console", Monaco, monospace';
    const w = b.nuke ? this.game.nukeWindup : null;
    ctx.fillStyle = b.nuke ? '#ffe14a' : '#ffffff';
    ctx.shadowColor = b.nuke ? '#ff3b2f' : '#39ff6a';
    ctx.shadowBlur = b.nuke && w ? 14 + 12 * Math.abs(Math.sin(w.t * Math.PI * 0.9)) : 18;
    ctx.fillText(b.text, 800, 240);
    let sub = b.sub;
    if (w) sub += '  \u00b7  T-' + Math.max(1, Math.ceil(w.dur - w.t));
    if (sub) {
      ctx.font = '19px "Lucida Console", Monaco, monospace';
      ctx.fillStyle = b.nuke ? '#ffb0a0' : '#9fe8ff';
      ctx.fillText(sub, 800, 278);
    }
    ctx.restore();
  }
}

'use strict';
/* ===== Optional recorded sound effects (sounds/ folder) =====
 * Drop audio files into sounds/ and the 3D mode plays them instead of its
 * synthesized versions, still placed in the world by Audio3D (distance delay,
 * air absorption, reverb, slow motion). The file name picks the slot:
 *
 *   explosion-small*   small blasts (dirt, napalm splashes, bouncing bombs)
 *   explosion-medium*  ordinary missiles and shells
 *   explosion-large*   heavy warheads
 *   explosion*         any size, when the sized slot is empty
 *   nuke*              nuclear / neutron blasts
 *   cannon*            the gun firing
 *   tank-destroyed*    a tank brewing up
 *   splash*            shells landing in the sea
 *
 * e.g. explosion-large.wav, explosion-large-2.ogg, explosion_03.mp3. Several
 * files in one slot are picked at random. Files are found from the folder
 * listing that local servers (python -m http.server, http-server) provide,
 * or from sounds/sounds.json (["file.wav", ...]) where there is no listing.
 * Opened straight from disk (file://) the browser won't let the page read
 * them, so the synthesized sounds play.
 */

const SOUND_SLOTS3D = ['explosion-small', 'explosion-medium', 'explosion-large', 'explosion', 'nuke', 'cannon', 'tank-destroyed', 'splash'];
const SOUND_EXT3D = /\.(wav|ogg|oga|mp3|m4a|aac|flac|webm|opus)$/i;

const SoundBank3D = {
  dir: 'sounds/',
  status: 'idle',      // idle | loading | ready | none | unavailable
  files: [],           // discovered file names
  slots: {},           // slot -> [{ name, buf, gain }]
  count: 0,            // decoded files
  errors: [],
  _raw: null,          // Promise of [{ name, slot, data }]
  _decoding: null,
  onChange: null,      // callback when status changes (menu text)

  /** Which slot a file name belongs to (longest matching prefix), or null. */
  slotOf(name) {
    const base = name.toLowerCase().replace(SOUND_EXT3D, '').trim();
    const slots = SOUND_SLOTS3D.slice().sort((a, b) => b.length - a.length);
    for (const s of slots) {
      if (base === s) return s;
      if (base.startsWith(s) && /[-_ .()0-9]/.test(base[s.length])) return s;
    }
    return null;
  },

  /** Audio file names in a directory listing page. */
  _parseListing(html) {
    const names = new Set();
    const re = /href\s*=\s*["']([^"'#?]+)["']/gi;
    let m;
    while ((m = re.exec(html))) {
      let h = m[1];
      if (/^[a-z]+:/i.test(h)) continue;          // external link
      h = h.split('/').filter(Boolean).pop() || '';
      try { h = decodeURIComponent(h); } catch (e) { /* keep raw */ }
      if (SOUND_EXT3D.test(h)) names.add(h);
    }
    return [...names];
  },

  async _discover() {
    let names = [], listed = false;
    try {
      const r = await fetch(this.dir, { cache: 'no-store' });
      if (r.ok) {
        const html = await r.text();
        listed = /<a\s[^>]*href=/i.test(html);     // the server lists folders: trust it, even if empty
        names = this._parseListing(html);
      }
    } catch (e) { /* no listing */ }
    // no folder listing (static hosts): fall back to a hand-written manifest
    if (!listed) {
      try {
        const r = await fetch(this.dir + 'sounds.json', { cache: 'no-store' });
        if (r.ok) {
          const list = await r.json();
          if (Array.isArray(list)) names = list.filter(n => typeof n === 'string' && SOUND_EXT3D.test(n));
        }
      } catch (e) { /* no manifest */ }
    }
    return names;
  },

  /** Find and download the files (no audio context needed yet). */
  start() {
    if (this._raw) return this._raw;
    if (typeof fetch === 'undefined' || (typeof location !== 'undefined' && location.protocol === 'file:')) {
      this._setStatus('unavailable');
      this._raw = Promise.resolve([]);
      return this._raw;
    }
    this._setStatus('loading');
    this._raw = (async () => {
      const names = await this._discover();
      this.files = names;
      const wanted = names.map(name => ({ name, slot: this.slotOf(name) })).filter(f => f.slot);
      const out = await Promise.all(wanted.map(async f => {
        try {
          const r = await fetch(this.dir + encodeURIComponent(f.name));
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return Object.assign(f, { data: await r.arrayBuffer() });
        } catch (e) { this.errors.push(f.name + ': ' + e.message); return null; }
      }));
      const got = out.filter(Boolean);
      // decode straight away: an offline context needs no click to start, and
      // its buffers play in the live one (resampled if the rates differ)
      const OAC = typeof OfflineAudioContext !== 'undefined' ? OfflineAudioContext : null;
      if (got.length && OAC) { try { this.decode(new OAC(1, 1, 48000), got); } catch (e) { /* decode later */ } }
      else if (!got.length) this._setStatus('none');
      return got;
    })();
    return this._raw;
  },

  /** Decode everything for this audio context; normalizes each file's peak level. */
  decode(ctx, files = null) {
    if (this._decoding) return this._decoding;
    this._decoding = (async () => {
      const raw = files || await this.start();
      for (const f of raw) {
        try {
          const buf = await new Promise((res, rej) => {
            const p = ctx.decodeAudioData(f.data.slice(0), res, rej);
            if (p && p.then) p.then(res, rej);
          });
          let peak = 0;
          for (let c = 0; c < buf.numberOfChannels; c++) {
            const d = buf.getChannelData(c);
            for (let i = 0; i < d.length; i += 4) peak = Math.max(peak, Math.abs(d[i]));
          }
          (this.slots[f.slot] || (this.slots[f.slot] = [])).push({ name: f.name, buf, gain: peak > 0 ? 0.9 / peak : 1 });
          this.count++;
        } catch (e) { this.errors.push(f.name + ': could not decode'); }
      }
      if (this.errors.length) console.warn('sounds/: skipped ' + this.errors.join('; '));
      this._setStatus(this.count ? 'ready' : 'none');
    })();
    return this._decoding;
  },

  _setStatus(s) {
    this.status = s;
    if (this.onChange) { try { this.onChange(this); } catch (e) { /* UI gone */ } }
  },

  /** First slot in the list that has a sound: { slot, buf, gain } with a random pick. */
  find(slots) {
    for (const s of slots) {
      const arr = this.slots[s];
      if (arr && arr.length) {
        const f = arr[Math.floor(Math.random() * arr.length)];
        return { slot: s, buf: f.buf, gain: f.gain, name: f.name };
      }
    }
    return null;
  },

  /** One-line summary for the menu. */
  describe() {
    switch (this.status) {
      case 'ready': {
        const used = SOUND_SLOTS3D.filter(s => this.slots[s] && this.slots[s].length).map(s => `${s} ×${this.slots[s].length}`);
        return `Custom sounds: ${this.count} file${this.count === 1 ? '' : 's'} (${used.join(', ')})`;
      }
      case 'loading': return this.files.length ? `Custom sounds: loading ${this.files.length}…` : 'Custom sounds: looking in sounds/…';
      case 'unavailable': return 'Custom sounds: serve the folder over http to use sounds/';
      case 'none': return this.files.length ? 'Custom sounds: none usable in sounds/ (check the names)' : 'Custom sounds: none (drop files in sounds/)';
      default: return '';
    }
  },
};

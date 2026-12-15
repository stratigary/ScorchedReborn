'use strict';
/* ===== Service worker: offline play + installable app =====
 * Precaches the game on install. Requests go to the network first (so a new
 * version shows up as soon as you're online) and fall back to the cache when
 * offline or when the network takes too long. Network requests always check
 * with the server instead of trusting the browser's HTTP cache: GitHub Pages
 * lets files be cached for 10 minutes, which otherwise mixes old and new files
 * right after a deploy.
 */
const CACHE = 'scorched-v2';
const PRECACHE = [
  './',
  'index.html',
  '3d.html',
  'manifest.webmanifest',
  'css/style.css',
  'css/style3d.css',
  'js/ai.js',
  'js/audio.js',
  'js/effects.js',
  'js/game.js',
  'js/items.js',
  'js/main.js',
  'js/persistence.js',
  'js/projectile.js',
  'js/sayings.js',
  'js/shop.js',
  'js/tank.js',
  'js/terrain.js',
  'js/themes.js',
  'js/touch.js',
  'js/utils.js',
  'js3d/ai3d.js',
  'js3d/audio3d.js',
  'js3d/core3d.js',
  'js3d/fx3d.js',
  'js3d/game3d.js',
  'js3d/hud3d.js',
  'js3d/main3d.js',
  'js3d/projectile3d.js',
  'js3d/render3d-tank.js',
  'js3d/render3d-world.js',
  'js3d/render3d.js',
  'js3d/replay3d.js',
  'js3d/sounds3d.js',
  'js3d/tank3d.js',
  'js3d/terrain3d.js',
  'js3d/weaponsfx3d.js',
  'sfx.js',
  'vendor/three.bundle.min.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c =>
    // add one by one so a single missing file can't block installation
    Promise.all(PRECACHE.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const network = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(res => {
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    });
    const cached = await cache.match(req, { ignoreSearch: true });
    if (!cached) return network;
    // a slow or dead connection shouldn't stall launch: use the cache after 3s
    const timeout = new Promise(r => setTimeout(() => r(cached), 3000));
    return Promise.race([network.catch(() => cached), timeout]);
  }));
});

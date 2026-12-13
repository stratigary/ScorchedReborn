'use strict';
/* ===== Renderer: the world around the arena =====
 * Mixed into Renderer3D. Builds and maintains:
 *   - the far landscape mesh (Terrain3D.outer) that continues the arena's
 *     ground out to the horizon, with its own themed colouring
 *   - a coarse water-depth texture so the sea gets shallows and surf
 *   - the arena boundary: beacon pylons + a glowing line in the terrain shader
 *   - destructible scenery (instanced, synced from Terrain3D.scenery) and a
 *     dense decorative scatter of the same props across the far landscape
 *   - a prefiltered environment map of the sky for reflections
 */

Object.assign(Renderer3D.prototype, {

  /* ---------------- ground colour shared by arena + far land ---------------- */

  /** Writes linear RGB for a ground sample into this._gc. */
  _groundColor(y, ny, soot, tower) {
    const pal = this._palette;
    const out = this._gc || (this._gc = [0, 0, 0]);
    const steep = Utils.clamp((0.93 - ny) / 0.22, 0, 1);
    const depthT = Utils.clamp((y - BEDROCK3D) / 260, 0, 1);
    let cr = pal.soilB[0] + (pal.soilT[0] - pal.soilB[0]) * depthT;
    let cg = pal.soilB[1] + (pal.soilT[1] - pal.soilB[1]) * depthT;
    let cb = pal.soilB[2] + (pal.soilT[2] - pal.soilB[2]) * depthT;
    const capC = y > pal.highAt ? pal.high : pal.cap;
    const capW = (1 - steep) * pal.capCover;
    cr += (capC[0] - cr) * capW; cg += (capC[1] - cg) * capW; cb += (capC[2] - cb) * capW;
    // mountain rock and snow on the far ranges
    if (pal.rockAt < 1e8 && y > pal.rockAt) {
      const w = Utils.clamp((y - pal.rockAt) / 260, 0, 1) * (0.55 + 0.45 * steep);
      cr += (pal.rock[0] - cr) * w; cg += (pal.rock[1] - cg) * w; cb += (pal.rock[2] - cb) * w;
    }
    if (pal.snowAt < 1e8 && y > pal.snowAt) {
      const w = Utils.clamp((y - pal.snowAt) / 180, 0, 1) * (1 - steep * 0.75);
      cr += (pal.snow[0] - cr) * w; cg += (pal.snow[1] - cg) * w; cb += (pal.snow[2] - cb) * w;
    }
    // beaches and mud flats at the waterline
    if (pal.shore && y < SEA3D + 14) {
      const w = Utils.clamp((SEA3D + 14 - y) / 14, 0, 1) * (1 - steep * 0.5);
      cr += (pal.shore[0] - cr) * w; cg += (pal.shore[1] - cg) * w; cb += (pal.shore[2] - cb) * w;
    }
    if (tower) { cr = 0.42; cg = 0.44; cb = 0.48; }
    const s = soot * 0.82;
    out[0] = cr * (1 - s); out[1] = cg * (1 - s); out[2] = cb * (1 - s);
    return out;
  },

  /* ---------------- far landscape mesh ---------------- */

  _buildOuterMesh() {
    const ter = this.game.terrain;
    if (!ter || !ter.outer) return;
    if (this.outerMesh) {
      this.scene.remove(this.outerMesh);
      this.outerMesh.geometry.dispose();
      this.outerMesh = null;
    }
    const o = ter.outer, G = o.G;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(G * G * 3);
    const col = new Float32Array(G * G * 3);
    const nrm = new Float32Array(G * G * 3);
    for (let j = 0; j < G; j++) {
      for (let i = 0; i < G; i++) {
        const k3 = (j * G + i) * 3;
        pos[k3] = o.xs[i]; pos[k3 + 2] = o.xs[j]; nrm[k3 + 1] = 1;
      }
    }
    const idx = [];
    const near = [];
    for (let j = 0; j < G - 1; j++) {
      for (let i = 0; i < G - 1; i++) {
        if (i >= o.i0 && i < o.i1 && j >= o.i0 && j < o.i1) continue;   // the arena itself
        const a = j * G + i, b = a + 1, c = a + G, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    for (let k = 0; k < G * G; k++) if (o.dist[k] < OUTER_BLEND3D + 40) near.push(k);
    this._outerNear = Int32Array.from(near);
    geo.setIndex(idx);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3).setUsage(THREE.DynamicDrawUsage));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(MAP3D / 2, 0, MAP3D / 2), OUTER_EXTENT3D * 1.6);
    const mesh = new THREE.Mesh(geo, this.terrainMat);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    this.scene.add(mesh);
    this.outerMesh = mesh;
    this._outerTerrain = ter;
    this._updateOuter(true);
  },

  /** Recompute heights/normals/colours: everything, or just the rim blend band. */
  _updateOuter(all) {
    const ter = this.game.terrain, o = ter.outer, G = o.G;
    const geo = this.outerMesh.geometry;
    const pos = geo.attributes.position.array, col = geo.attributes.color.array, nrm = geo.attributes.normal.array;
    const inArena = (i, j) => i > o.i0 && i < o.i1 && j > o.i0 && j < o.i1;
    const each = (fn) => {
      if (all) { for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) if (!inArena(i, j)) fn(j * G + i, i, j); }
      else for (const k of this._outerNear) { const i = k % G, j = (k / G) | 0; if (!inArena(i, j)) fn(k, i, j); }
    };
    each((k, i, j) => { pos[k * 3 + 1] = ter.outerVertexHeight(k, i, j); });
    const xs = o.xs;
    each((k, i, j) => {
      const il = Math.max(0, i - 1), ir = Math.min(G - 1, i + 1);
      const jd = Math.max(0, j - 1), ju = Math.min(G - 1, j + 1);
      const dhdx = (pos[(j * G + ir) * 3 + 1] - pos[(j * G + il) * 3 + 1]) / (xs[ir] - xs[il]);
      const dhdz = (pos[(ju * G + i) * 3 + 1] - pos[(jd * G + i) * 3 + 1]) / (xs[ju] - xs[jd]);
      const l = Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
      const ny = 1 / l;
      nrm[k * 3] = -dhdx / l; nrm[k * 3 + 1] = ny; nrm[k * 3 + 2] = -dhdz / l;
      const c = this._groundColor(pos[k * 3 + 1], ny, 0, false);
      col[k * 3] = c[0]; col[k * 3 + 1] = c[1]; col[k * 3 + 2] = c[2];
    });
    geo.attributes.position.needsUpdate = true;
    geo.attributes.normal.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
  },

  /* ---------------- water depth texture (shallows + surf) ---------------- */

  _buildDepthTexture() {
    const ter = this.game.terrain;
    if (!ter || !ter.outer) return;
    const N = 256, ext = 7000;
    const lo = -ext, span = MAP3D + ext * 2;
    const data = new Uint8Array(N * N);
    for (let j = 0; j < N; j++) {
      const z = lo + (j + 0.5) / N * span;
      for (let i = 0; i < N; i++) {
        const x = lo + (i + 0.5) / N * span;
        const h = ter.worldHeightAt(x, z);
        data[j * N + i] = Utils.clamp(Math.round((SEA3D - h) * 1.2), 0, 255);
      }
    }
    if (this.depthTex) this.depthTex.dispose();
    const t = new THREE.DataTexture(data, N, N, THREE.RedFormat, THREE.UnsignedByteType);
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.needsUpdate = true;
    this.depthTex = t;
    this.seaMat.uniforms.depthMap.value = t;
    this.seaMat.uniforms.depthRect.value.set(lo, lo, span, span);
  },

  /* ---------------- arena boundary pylons ---------------- */

  _buildBoundary() {
    const geo = new THREE.CylinderGeometry(1.2, 2.2, 26, 6);
    geo.translate(0, 13, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0x2a2f38, roughness: 0.5, metalness: 0.7 });
    const step = 96;
    const pts = [];
    for (let s = 0; s < MAP3D; s += step) {
      pts.push([s, 0], [MAP3D, s], [MAP3D - s, MAP3D], [0, MAP3D - s]);
    }
    this._boundaryPts = pts;
    const posts = new THREE.InstancedMesh(geo, mat, pts.length);
    posts.castShadow = true;
    const lampGeo = new THREE.SphereGeometry(1.8, 10, 8);
    const lampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffb040').multiplyScalar(3), toneMapped: false });
    const lamps = new THREE.InstancedMesh(lampGeo, lampMat, pts.length);
    this.scene.add(posts, lamps);
    this.boundaryPosts = posts;
    this.boundaryLamps = lamps;
    this._boundaryVer = -1;
  },

  _syncBoundary() {
    const ter = this.game.terrain;
    if (!ter || !this.boundaryPosts) return;
    if (this._boundaryVer !== ter.version || this._boundaryTer !== ter) {
      this._boundaryVer = ter.version;
      this._boundaryTer = ter;
      const m = new THREE.Matrix4();
      this._boundaryPts.forEach(([x, z], i) => {
        const y = ter.heightAt(x, z);
        m.makeTranslation(x, y - 2, z);
        this.boundaryPosts.setMatrixAt(i, m);
        m.makeTranslation(x, y + 25, z);
        this.boundaryLamps.setMatrixAt(i, m);
      });
      this.boundaryPosts.instanceMatrix.needsUpdate = true;
      this.boundaryLamps.instanceMatrix.needsUpdate = true;
      this.boundaryPosts.computeBoundingSphere();
      this.boundaryLamps.computeBoundingSphere();
    }
    // slow chase light along the fence
    const k = 0.55 + 0.45 * Math.sin(this.time * 2.4);
    this.boundaryLamps.material.color.copy(this._boundaryColor || new THREE.Color('#ffb040')).multiplyScalar(1.5 + 2 * k);
  },

  /* ---------------- scenery: geometry kit ---------------- */

  /** Merge simple parts {geo, color, glow, matrix} into one vertex-coloured geometry. */
  _mergeParts(parts) {
    let n = 0;
    const prepared = parts.map(p => {
      let g = p.geo.index ? p.geo.toNonIndexed() : p.geo;
      if (p.matrix) g.applyMatrix4(p.matrix);
      if (!g.attributes.normal) g.computeVertexNormals();
      n += g.attributes.position.count;
      return { g, p };
    });
    const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), col = new Float32Array(n * 3), glow = new Float32Array(n);
    let o = 0;
    for (const { g, p } of prepared) {
      const c = new THREE.Color(p.color);
      const cnt = g.attributes.position.count;
      pos.set(g.attributes.position.array, o * 3);
      nrm.set(g.attributes.normal.array, o * 3);
      for (let i = 0; i < cnt; i++) {
        // tiny per-vertex jitter keeps big faces from looking flat-painted
        const j = 0.9 + 0.2 * ((Math.sin((o + i) * 12.9898) * 43758.5453) % 1 + 1) % 1;
        col[(o + i) * 3] = c.r * j; col[(o + i) * 3 + 1] = c.g * j; col[(o + i) * 3 + 2] = c.b * j;
        glow[o + i] = p.glow || 0;
      }
      o += cnt;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    out.setAttribute('color', new THREE.BufferAttribute(col, 3));
    out.setAttribute('glow', new THREE.BufferAttribute(glow, 1));
    out.computeBoundingSphere();
    return out;
  },

  _blob(r, detail, seed, squash = 1) {
    const g = new THREE.IcosahedronGeometry(r, detail);
    const p = g.attributes.position;
    const rng = Utils.mulberry32(seed);
    const cache = new Map();
    for (let i = 0; i < p.count; i++) {
      const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
      let k = cache.get(key);
      if (k === undefined) { k = 0.78 + rng() * 0.36; cache.set(key, k); }
      p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * squash, p.getZ(i) * k);
    }
    g.computeVertexNormals();
    return g;
  },

  /** Build the prop geometries for a theme (colours baked per theme). */
  _sceneryKit(theme) {
    const M = (x, y, z, rx = 0, ry = 0, rz = 0, s = 1) => {
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(s, s, s));
      return m;
    };
    const id = theme.id;
    const leaf = { hills: '#3d7a2c', alpine: '#24503a', canyon: '#58803a', volcano: '#2a2220', matrix: '#0a3a18', toxic: '#7a3aa8' }[id] || '#3d7a2c';
    const leaf2 = { hills: '#2f6424', alpine: '#1c4030', canyon: '#4a6e30', volcano: '#221a18', matrix: '#082a12', toxic: '#5a2a80' }[id] || '#2f6424';
    const bark = id === 'volcano' ? '#1c1614' : id === 'toxic' ? '#3a3040' : '#5a3e26';
    const rock = { hills: '#7d776e', alpine: '#8a8f99', canyon: '#a8613a', volcano: '#3a3036', matrix: '#122a1a', toxic: '#5a5060' }[id] || '#7d776e';
    const snow = id === 'alpine';
    const kit = {};
    // pine: trunk + stacked cones (snow-dusted tips on alpine)
    {
      const parts = [{ geo: new THREE.CylinderGeometry(1.1, 1.7, 12, 6), color: bark, matrix: M(0, 6, 0) }];
      for (let i = 0; i < 4; i++) {
        const r = 8.5 - i * 1.8, y = 9 + i * 6.2;
        parts.push({ geo: new THREE.ConeGeometry(r, 11 - i, 8), color: i % 2 ? leaf : leaf2, matrix: M(0, y + 5, 0, 0, i * 0.7) });
        if (snow) parts.push({ geo: new THREE.ConeGeometry(r * 0.55, 4, 8), color: '#eef4ff', matrix: M(0, y + 8.2 - i * 0.2, 0, 0, i * 0.7) });
      }
      kit.pine = this._mergeParts(parts);
    }
    // oak / broadleaf: trunk, two limbs, lumpy canopy blobs
    {
      const parts = [
        { geo: new THREE.CylinderGeometry(1.4, 2.2, 14, 7), color: bark, matrix: M(0, 7, 0) },
        { geo: new THREE.CylinderGeometry(0.7, 1.1, 9, 5), color: bark, matrix: M(2.5, 14, 0, 0, 0, -0.7) },
        { geo: new THREE.CylinderGeometry(0.7, 1.1, 9, 5), color: bark, matrix: M(-2, 14, 1.5, 0.5, 0, 0.6) },
      ];
      const blobs = [[0, 22, 0, 8.5], [5, 19, 2, 6.5], [-5, 19.5, -1, 6.8], [1, 18, -5, 6.2], [-1.5, 18.5, 5, 6]];
      blobs.forEach(([x, y, z, r], i) => parts.push({ geo: this._blob(r, 1, 31 + i, 0.85), color: i % 2 ? leaf : leaf2, matrix: M(x, y, z) }));
      kit.oak = this._mergeParts(parts);
    }
    kit.rock = this._mergeParts([
      { geo: this._blob(7, 1, 7, 0.62), color: rock, matrix: M(0, 2.5, 0) },
      { geo: this._blob(4, 1, 8, 0.7), color: rock, matrix: M(5.5, 1.5, 3) },
      ...(snow ? [{ geo: this._blob(5.2, 1, 9, 0.25), color: '#eef4ff', matrix: M(0, 6.2, 0) }] : []),
    ]);
    // saguaro cactus
    {
      const green = '#4f7a34';
      kit.cactus = this._mergeParts([
        { geo: new THREE.CylinderGeometry(2.4, 2.8, 24, 9), color: green, matrix: M(0, 12, 0) },
        { geo: new THREE.SphereGeometry(2.4, 9, 6, 0, TAU, 0, Math.PI / 2), color: green, matrix: M(0, 24, 0) },
        { geo: new THREE.CylinderGeometry(1.6, 1.6, 6, 8), color: green, matrix: M(3.6, 10, 0, 0, 0, Math.PI / 2) },
        { geo: new THREE.CylinderGeometry(1.6, 1.6, 9, 8), color: green, matrix: M(6.2, 14, 0) },
        { geo: new THREE.CylinderGeometry(1.4, 1.4, 5, 8), color: green, matrix: M(-3.2, 13, 0, 0, 0, Math.PI / 2) },
        { geo: new THREE.CylinderGeometry(1.4, 1.4, 7, 8), color: green, matrix: M(-5.4, 16, 0) },
      ]);
    }
    // dead / burnt tree
    {
      const c = id === 'volcano' ? '#1a1412' : bark;
      kit.deadtree = this._mergeParts([
        { geo: new THREE.CylinderGeometry(0.9, 1.9, 20, 6), color: c, matrix: M(0, 10, 0, 0, 0, 0.06) },
        { geo: new THREE.CylinderGeometry(0.4, 0.8, 10, 5), color: c, matrix: M(3, 16, 0, 0, 0, -0.8) },
        { geo: new THREE.CylinderGeometry(0.4, 0.8, 9, 5), color: c, matrix: M(-2.5, 14, 1, 0.4, 0, 0.75) },
        { geo: new THREE.CylinderGeometry(0.3, 0.6, 7, 5), color: c, matrix: M(1, 21, -1.5, -0.6, 0, -0.2) },
      ]);
    }
    // glowing crystal cluster
    {
      const cc = id === 'matrix' ? '#39ff6a' : '#ff7a2a';
      const parts = [];
      [[0, 0, 0, 3.2, 20, 0], [4, 0, 2, 2.2, 13, 0.4], [-3.5, 0, 1.5, 2, 11, -0.45], [1, 0, -4, 1.8, 9, -0.3]].forEach(([x, y, z, r, h, t], i) => {
        const g = new THREE.OctahedronGeometry(1, 0);
        g.scale(r, h / 2, r);
        parts.push({ geo: g, color: cc, glow: 1.6, matrix: M(x, h / 2 - 1, z, t, i, t * 0.6) });
      });
      parts.push({ geo: this._blob(5, 0, 3, 0.4), color: id === 'matrix' ? '#0a1a10' : '#2a2226', matrix: M(0, 0.5, 0) });
      kit.crystal = this._mergeParts(parts);
    }
    // neon data pylon
    kit.pylon = this._mergeParts([
      { geo: new THREE.BoxGeometry(5, 44, 5), color: '#0a120d', matrix: M(0, 22, 0) },
      { geo: new THREE.BoxGeometry(5.3, 1, 5.3), color: '#39ff6a', glow: 2.2, matrix: M(0, 12, 0) },
      { geo: new THREE.BoxGeometry(5.3, 1, 5.3), color: '#39ff6a', glow: 2.2, matrix: M(0, 26, 0) },
      { geo: new THREE.BoxGeometry(5.3, 1, 5.3), color: '#39ff6a', glow: 2.2, matrix: M(0, 38, 0) },
      { geo: new THREE.OctahedronGeometry(2.6, 0), color: '#9affc0', glow: 3, matrix: M(0, 47, 0) },
    ]);
    // toxic waste barrel
    kit.barrel = this._mergeParts([
      { geo: new THREE.CylinderGeometry(3.2, 3.2, 8.5, 12), color: '#c8a020', matrix: M(0, 4.25, 0) },
      { geo: new THREE.CylinderGeometry(3.35, 3.35, 0.7, 12), color: '#5a4a10', matrix: M(0, 2.4, 0) },
      { geo: new THREE.CylinderGeometry(3.35, 3.35, 0.7, 12), color: '#5a4a10', matrix: M(0, 6.2, 0) },
      { geo: new THREE.CylinderGeometry(2.6, 2.6, 0.4, 12), color: '#9aff3a', glow: 2.4, matrix: M(0, 8.6, 0) },
    ]);
    // giant fungus with glowing spots
    {
      const cap = id === 'toxic' ? '#8a3ac0' : '#a04030';
      const parts = [
        { geo: new THREE.CylinderGeometry(1.8, 2.8, 16, 8), color: '#d8d0c0', matrix: M(0, 8, 0) },
        { geo: this._blob(9, 1, 41, 0.45), color: cap, matrix: M(0, 17, 0) },
      ];
      for (let i = 0; i < 6; i++) {
        const a = i * TAU / 6;
        parts.push({ geo: new THREE.SphereGeometry(1.1, 6, 4), color: '#d8ff7a', glow: 2.2, matrix: M(Math.cos(a) * 5.5, 19.2, Math.sin(a) * 5.5) });
      }
      kit.fungus = this._mergeParts(parts);
    }
    // ruined wall fragments
    kit.ruin = this._mergeParts([
      { geo: new THREE.BoxGeometry(16, 14, 3), color: '#8a8478', matrix: M(0, 7, 0) },
      { geo: new THREE.BoxGeometry(6, 6, 3), color: '#8a8478', matrix: M(-5, 17, 0) },
      { geo: new THREE.BoxGeometry(3, 18, 11), color: '#7a7468', matrix: M(8, 9, 4) },
      { geo: new THREE.BoxGeometry(4, 2, 4), color: '#6a6458', matrix: M(-9, 1, 5, 0.3, 0.6, 0.2) },
    ]);
    // stump left behind by a destroyed tree
    kit.stump = this._mergeParts([
      { geo: new THREE.CylinderGeometry(1.5, 2.2, 3.5, 7), color: '#3a2a1c', matrix: M(0, 1.75, 0) },
      { geo: new THREE.CylinderGeometry(1.2, 1.5, 0.6, 7), color: '#c8a070', matrix: M(0, 3.6, 0) },
    ]);
    kit.rubble = this._mergeParts([
      { geo: this._blob(3, 0, 5, 0.5), color: rock, matrix: M(-2, 0.8, 1) },
      { geo: this._blob(2.4, 0, 6, 0.5), color: rock, matrix: M(2.5, 0.6, -1) },
      { geo: this._blob(2, 0, 7, 0.5), color: rock, matrix: M(0, 0.6, -3) },
    ]);
    // charred version of any burnt plant
    kit.charred = this._mergeParts([
      { geo: new THREE.CylinderGeometry(0.9, 1.9, 18, 6), color: '#120e0c', matrix: M(0, 9, 0) },
      { geo: new THREE.CylinderGeometry(0.4, 0.8, 8, 5), color: '#120e0c', matrix: M(2.6, 14, 0, 0, 0, -0.8) },
      { geo: new THREE.CylinderGeometry(0.4, 0.7, 7, 5), color: '#1a1410', matrix: M(-2, 12, 1, 0.4, 0, 0.75) },
    ]);
    return kit;
  },

  _sceneryMaterial() {
    if (this._scnMat) return this._scnMat;
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.0, flatShading: true });
    this.sceneryUniforms = { uTime: { value: 0 }, uWind: { value: new THREE.Vector2(0, 0) }, uGlow: { value: 1 } };
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.sceneryUniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>
          attribute float glow;
          varying float vGlow;
          uniform float uTime;
          uniform float uGlow;
          uniform vec2 uWind;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vGlow = glow * uGlow;
          #ifdef USE_INSTANCING
            vec3 ip = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
            float sway = sin(uTime * 1.6 + ip.x * 0.05 + ip.z * 0.07) + 0.5 * sin(uTime * 3.1 + ip.z * 0.11);
            float hgt = max(position.y, 0.0) * 0.0045;
            transformed.x += sway * hgt * (0.6 + length(uWind) * 0.25) * hgt * 30.0;
            transformed.z += cos(uTime * 1.3 + ip.x * 0.09) * hgt * hgt * 18.0;
          #endif`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vGlow;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          totalEmissiveRadiance += diffuseColor.rgb * vGlow * 2.2;`);
    };
    this._scnMat = mat;
    return mat;
  },

  /* ---------------- scenery: interactive props in the arena ---------------- */

  _buildScenery(theme) {
    if (this.sceneryGroup) {
      this.scene.remove(this.sceneryGroup);
      this.sceneryGroup.traverse(o => { if (o.isInstancedMesh) o.dispose(); });
      if (this._kit) for (const g of Object.values(this._kit)) g.dispose();
    }
    this._kit = this._sceneryKit(theme);
    this.sceneryGroup = new THREE.Group();
    this.scene.add(this.sceneryGroup);
    this.sceneryMeshes = {};
    const ter = this.game.terrain;
    const cap = Math.max(16, (ter ? ter.scenery.length : 0) + 8);
    const mat = this._sceneryMaterial();
    // neon-heavy themes get a softer glow so bloom does not swamp the tanks
    this.sceneryUniforms.uGlow.value = theme.id === 'matrix' ? 0.4 : theme.id === 'volcano' ? 0.6 : 1;
    for (const k of [...SCENERY_KINDS3D, 'stump', 'rubble', 'charred']) {
      const m = new THREE.InstancedMesh(this._kit[k], mat, cap);
      m.count = 0;
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
      this.sceneryGroup.add(m);
      this.sceneryMeshes[k] = m;
    }
    this._sceneryVer = -1;
    this._buildOuterScenery(theme);
  },

  _syncScenery(dt = 0) {
    const ter = this.game.terrain;
    if (!ter || !this.sceneryMeshes) return;
    this.sceneryUniforms.uTime.value = this.time;
    const w = this.game.wind || { x: 0, z: 0 };
    this.sceneryUniforms.uWind.value.set(w.x, w.z);
    // a new battlefield or a replay starting / ending snaps everything into place
    if (this._sceneryTer !== ter || this._sceneryReplay !== this.replay || !this._sceneryTilt) {
      this._sceneryTilt = new WeakMap();
      this._sceneryReplay = this.replay;
      this._sceneryVer = -1;
    }
    if (ter.sceneryVersion === this._sceneryVer && this._sceneryTer === ter && !this._sceneryAnimating) return;
    this._sceneryVer = ter.sceneryVersion;
    this._sceneryTer = ter;
    const tilt = this._sceneryTilt;
    let animating = false;
    for (const m of Object.values(this.sceneryMeshes)) m.count = 0;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), qy = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), p = new THREE.Vector3(), sc = new THREE.Vector3();
    for (const o of ter.scenery) {
      if (o.st === 4) continue;
      let kind = o.k;
      if (o.st === 2) {
        if (SCENERY_TREES3D.has(o.k) && o.k !== 'pylon') kind = 'stump';
        else if (o.k === 'rock' || o.k === 'ruin') kind = 'rubble';
        else continue;
      } else if (o.st === 3) kind = 'charred';
      const mesh = this.sceneryMeshes[kind];
      if (!mesh || mesh.count >= mesh.instanceMatrix.count) continue;
      // shown tilt chases the real one like a toppling trunk: slow, then faster
      let cur = tilt.get(o);
      if (!cur) { cur = { x: o.tx, z: o.tz, w: 0 }; tilt.set(o, cur); }
      else if (cur.x !== o.tx || cur.z !== o.tz) {
        const ex = o.tx - cur.x, ez = o.tz - cur.z, el = Math.hypot(ex, ez);
        cur.w = Math.min(6, cur.w + dt * (2.5 + Math.hypot(cur.x, cur.z) * 9));
        const step = Math.max(cur.w * dt, 1e-4);
        if (step >= el) { cur.x = o.tx; cur.z = o.tz; cur.w = 0; }
        else { cur.x += ex / el * step; cur.z += ez / el * step; animating = true; }
      }
      const tl = Math.hypot(cur.x, cur.z);
      if (tl > 1e-3 && kind !== 'stump' && kind !== 'rubble') {
        dir.set(Math.sin(tl) * cur.x / tl, Math.cos(tl), Math.sin(tl) * cur.z / tl);
        q.setFromUnitVectors(up, dir);
      } else q.identity();
      qy.setFromAxisAngle(up, o.r);
      q.multiply(qy);
      p.set(o.x, o.y - 0.5, o.z);
      sc.setScalar(o.s);
      m4.compose(p, q, sc);
      mesh.setMatrixAt(mesh.count++, m4);
    }
    for (const m of Object.values(this.sceneryMeshes)) m.instanceMatrix.needsUpdate = true;
    this._sceneryAnimating = animating;
  },

  /* ---------------- scenery: dense decorative scatter beyond the arena ---------------- */

  _buildOuterScenery(theme) {
    if (this.outerScenery) {
      this.scene.remove(this.outerScenery);
      this.outerScenery.traverse(o => { if (o.isInstancedMesh) o.dispose(); });
      this.outerScenery = null;
    }
    const ter = this.game.terrain;
    if (!ter || !ter.outer) return;
    const set = SCENERY_SETS3D[theme.id] || SCENERY_SETS3D.hills;
    const total = this.quality === 'high' ? 3600 : this.quality === 'medium' ? 1800 : 600;
    const rng = Utils.mulberry32(ter.seed + 4242);
    const sd = (ter.seed % 1000003) | 0;
    const lists = {};
    let guard = total * 8;
    let placed = 0;
    while (placed < total && guard-- > 0) {
      // bias toward the near ring so density reads from the arena
      const ang = rng() * TAU;
      const rr = MAP3D * 0.72 + Math.pow(rng(), 1.7) * 3600;
      const x = MAP3D / 2 + Math.cos(ang) * rr, z = MAP3D / 2 + Math.sin(ang) * rr;
      if (ter.inBounds(x, z) || (x > -30 && x < MAP3D + 30 && z > -30 && z < MAP3D + 30)) continue;
      let r = rng(), kind = set[0][0];
      for (const [k, w] of set) { if ((r -= w) <= 0) { kind = k; break; } }
      if (kind === 'barrel' || kind === 'ruin') kind = set.find(e => e[0] !== 'barrel' && e[0] !== 'ruin')[0];
      if (SCENERY_TREES3D.has(kind) && Noise3D.fbm(x * 0.0022, z * 0.0022, sd + 5, 3) < 0.47) continue;
      const y = ter.worldHeightAt(x, z);
      if (y < SEA3D + 12) continue;
      const e = 10;
      const gx = (ter.worldHeightAt(x + e, z) - ter.worldHeightAt(x - e, z)) / (2 * e);
      const gz = (ter.worldHeightAt(x, z + e) - ter.worldHeightAt(x, z - e)) / (2 * e);
      if (gx * gx + gz * gz > 0.5) continue;
      if (theme.id === 'alpine' && y > 900) continue;
      if (theme.id === 'hills' && y > 700) continue;
      (lists[kind] || (lists[kind] = [])).push([x, y, z, 0.8 + rng() * 0.9, rng() * TAU]);
      placed++;
    }
    const grp = new THREE.Group();
    const mat = this._sceneryMaterial();
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    for (const [kind, arr] of Object.entries(lists)) {
      const mesh = new THREE.InstancedMesh(this._kit[kind], mat, arr.length);
      arr.forEach(([x, y, z, s, r], i) => {
        q.setFromAxisAngle(up, r);
        m4.compose(new THREE.Vector3(x, y - 0.6, z), q, new THREE.Vector3(s, s, s));
        mesh.setMatrixAt(i, m4);
      });
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      grp.add(mesh);
    }
    this.scene.add(grp);
    this.outerScenery = grp;
  },

  /* ---------------- environment map from the sky ---------------- */

  _buildEnvMap() {
    if (!this._pmrem) this._pmrem = new THREE.PMREMGenerator(this.renderer);
    const sc = new THREE.Scene();
    const sky = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), this.skyMat);
    sc.add(sky);
    // a dim ground disc so reflections have a horizon instead of sky below
    const gmat = new THREE.MeshBasicMaterial({ color: new THREE.Color(this._palette ? new THREE.Color().fromArray(this._palette.cap).multiplyScalar(0.5) : 0x333333), side: THREE.DoubleSide });
    const ground = new THREE.Mesh(new THREE.CircleGeometry(95, 32), gmat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -6;
    sc.add(ground);
    const rt = this._pmrem.fromScene(sc, 0.02, 0.1, 400);
    if (this._envRT) this._envRT.dispose();
    this._envRT = rt;
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = 0.55;
    sky.geometry.dispose();
    ground.geometry.dispose();
    gmat.dispose();
  },
});

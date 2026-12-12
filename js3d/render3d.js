'use strict';
/* ===== 3D renderer (Three.js) =====
 * Turns Game3D + FX3D state into a lit, shadowed, bloomed scene:
 *   - diorama terrain block (heightfield mesh + soil-strata side walls)
 *   - per-theme sky dome, sun/moon, stars, clouds, fog and surrounding sea
 *   - procedural low-poly tanks with skins, shields, mag fields, parachutes
 *   - GPU particle systems, fireballs, mushroom clouds, shockwaves, beams
 *   - camera rig: aim cam behind the active tank, shell chase cam, orbit
 *     (mouse drag / wheel) and a tactical overhead view
 */


class Renderer3D {
  constructor(canvas, game) {
    this.canvas = canvas;
    this.game = game;
    this.quality = 'high';
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(55, 16 / 9, 2, 14000);
    this.camera.position.set(MAP3D / 2, 900, MAP3D * 1.4);

    this._buildLights();
    this._buildSky();
    this._buildSurround();
    this._buildTerrainMeshes();
    this._buildParticles();
    this._buildWeather();
    this._buildAimGuides();

    this.tankViews = new Map();
    this.shellViews = new Map();
    this.hazardViews = new Map();
    this.fireballPool = [];
    this.ringPool = [];
    this.mushroomPool = [];
    this.beamPool = [];
    this.lightPool = [];
    for (let i = 0; i < 6; i++) {
      const l = new THREE.PointLight(0xffaa55, 0, 300, 1.6);
      l.visible = false;
      this.scene.add(l);
      this.lightPool.push(l);
    }

    this._setupComposer();

    // camera rig state
    this.cam = {
      mode: 'aim',           // aim | chase | orbit | overview | cinematic
      userMode: 'aim',       // what the player last picked (C cycles)
      yaw: 0, pitch: 0.38, dist: 170,
      target: new THREE.Vector3(MAP3D / 2, 200, MAP3D / 2),
      lookAt: new THREE.Vector3(MAP3D / 2, 200, MAP3D / 2),
      pos: new THREE.Vector3(MAP3D / 2, 900, MAP3D * 1.4),
      followShell: null,
      holdTimer: 0,
      holdPoint: null,
      orbitOffsetYaw: 0,
      menuT: 0,
    };
    this._themeId = null;
    this._terrainRef = null;
    this.time = 0;
    this._tmpV = new THREE.Vector3();
    this.setSize(1600, 900, 1);
  }

  /* ================= setup ================= */

  setSize(cssW, cssH, pixelRatio) {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(cssW, cssH, false);
    this.camera.aspect = cssW / cssH;
    this.camera.updateProjectionMatrix();
    if (this.composer) {
      this.composer.setPixelRatio(pixelRatio);
      this.composer.setSize(cssW, cssH);
    }
    this.viewW = cssW; this.viewH = cssH;
  }

  setQuality(q) {
    this.quality = q;
    const hi = q === 'high';
    this.renderer.shadowMap.enabled = q !== 'low';
    this.sun.castShadow = q !== 'low';
    this.sun.shadow.mapSize.set(hi ? 4096 : 2048, hi ? 4096 : 2048);
    if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    this.bloomPass.enabled = q !== 'low';
    this.terrainMat.needsUpdate = true;
  }

  _setupComposer() {
    this.composer = new THREE.EffectComposer(this.renderer);
    this.renderPass = new THREE.RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);
    this.bloomPass = new THREE.UnrealBloomPass(new THREE.Vector2(1600, 900), 0.55, 0.5, 0.82);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new THREE.OutputPass());
  }

  _buildLights() {
    this.hemi = new THREE.HemisphereLight(0xcfeeff, 0x5a4630, 0.9);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 2.5);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    const s = MAP3D * 0.78;
    Object.assign(this.sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 100, far: 4200 });
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 1.2;
    this.sun.target.position.set(MAP3D / 2, 0, MAP3D / 2);
    this.scene.add(this.sun, this.sun.target);
    this.scene.fog = new THREE.FogExp2(0xbfe3ff, 0.00022);
  }

  /* ---------- sky dome with gradient, sun glow and stars ---------- */

  _buildSky() {
    const geo = new THREE.SphereGeometry(9000, 48, 24);
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        top: { value: new THREE.Color('#6ec1ff') },
        bottom: { value: new THREE.Color('#cfeeff') },
        horizon: { value: new THREE.Color('#cfeeff') },
        sunDir: { value: new THREE.Vector3(0.4, 0.5, 0.3).normalize() },
        sunColor: { value: new THREE.Color('#fffbe8') },
        sunSize: { value: 0.9995 },
        glow: { value: 0.6 },
        time: { value: 0 },
        grid: { value: 0 },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * p;
          gl_Position.z = gl_Position.w; // pin to far plane
        }`,
      fragmentShader: `
        uniform vec3 top, bottom, horizon, sunDir, sunColor;
        uniform float sunSize, glow, time, grid;
        varying vec3 vDir;
        void main() {
          float h = vDir.y;
          vec3 col = mix(horizon, top, smoothstep(0.0, 0.65, h));
          col = mix(col, bottom, smoothstep(0.0, -0.25, h));
          float d = dot(normalize(vDir), normalize(sunDir));
          col += sunColor * pow(max(d, 0.0), 24.0) * glow * 0.6;
          col += sunColor * pow(max(d, 0.0), 300.0) * glow;
          col = mix(col, sunColor * 1.6, smoothstep(sunSize, sunSize + 0.0004, d));
          if (grid > 0.5) {
            // cyberpunk: faint scrolling scanlines in the sky
            float s = sin((h * 380.0) - time * 3.0);
            col += vec3(0.0, 0.18, 0.06) * smoothstep(0.96, 1.0, s) * smoothstep(0.0, 0.5, h);
          }
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    this.sky = new THREE.Mesh(geo, this.skyMat);
    this.sky.renderOrder = -10;
    this.scene.add(this.sky);

    // stars
    const n = 1400;
    const pos = new Float32Array(n * 3);
    const rng = Utils.mulberry32(77);
    for (let i = 0; i < n; i++) {
      const u = rng() * 2 - 1, th = rng() * TAU;
      const y = Math.abs(u) * 0.95 + 0.05;
      const r = Math.sqrt(1 - y * y);
      pos[i * 3] = Math.cos(th) * r * 8500; pos[i * 3 + 1] = y * 8500; pos[i * 3 + 2] = Math.sin(th) * r * 8500;
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.85, depthWrite: false }));
    this.stars.renderOrder = -9;
    this.scene.add(this.stars);

    // clouds: soft billboard puffs
    this.cloudTex = this._softTexture(128, [[0, 'rgba(255,255,255,1)'], [0.45, 'rgba(255,255,255,0.75)'], [1, 'rgba(255,255,255,0)']]);
    this.clouds = new THREE.Group();
    this.scene.add(this.clouds);

    // moon / big sun disc sprite
    this.sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this._softTexture(128, [[0, 'rgba(255,255,255,1)'], [0.32, 'rgba(255,255,255,1)'], [0.36, 'rgba(255,255,255,0.35)'], [1, 'rgba(255,255,255,0)']]),
      fog: false, depthWrite: false, transparent: true,
    }));
    this.sunSprite.renderOrder = -8;
    this.scene.add(this.sunSprite);
  }

  /** Cauliflower-ish smoke puff: overlapping soft blobs. */
  _puffTexture() {
    const size = 128;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    const rng = Utils.mulberry32(4242);
    for (let i = 0; i < 26; i++) {
      const a = rng() * TAU, d = rng() * size * 0.22;
      const x = size / 2 + Math.cos(a) * d, y = size / 2 + Math.sin(a) * d;
      const r = size * (0.14 + rng() * 0.16);
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, 'rgba(255,255,255,0.55)');
      grad.addColorStop(0.6, 'rgba(255,255,255,0.35)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad;
      g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  _softTexture(size, stops) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (const [o, col] of stops) grad.addColorStop(o, col);
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  /* ---------- the world around the battlefield block ---------- */

  _buildSurround() {
    const geo = new THREE.PlaneGeometry(20000, 20000, 1, 1);
    geo.rotateX(-Math.PI / 2);
    this.seaMat = new THREE.ShaderMaterial({
      transparent: false, fog: true,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
        color: { value: new THREE.Color('#2a7fb8') },
        color2: { value: new THREE.Color('#123a5a') },
        time: { value: 0 },
        kind: { value: 0 },         // 0 water 1 ice 2 sand 3 lava 4 grid 5 sludge
        sunDir: { value: new THREE.Vector3(0.4, 0.6, 0.3) },
        center: { value: new THREE.Vector2(MAP3D / 2, MAP3D / 2) },
      }]),
      vertexShader: `
        varying vec3 vW;
        #include <fog_pars_vertex>
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          vW = w.xyz;
          vec4 mvPosition = viewMatrix * w;
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: `
        uniform vec3 color, color2, sunDir;
        uniform float time, kind;
        uniform vec2 center;
        varying vec3 vW;
        #include <fog_pars_fragment>
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
        }
        float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * noise(p); p *= 2.03; a *= 0.5; } return s; }
        void main() {
          vec2 p = vW.xz;
          vec3 col = color;
          float dc = length(max(abs(p - center) - vec2(${(MAP3D / 2).toFixed(1)}), 0.0));
          if (kind < 0.5) {                       // ocean
            float w = fbm(p * 0.004 + vec2(time * 0.05, time * 0.03)) + 0.5 * fbm(p * 0.012 - time * 0.08);
            col = mix(color2, color, w);
            col += vec3(0.9, 0.95, 1.0) * smoothstep(0.92, 1.0, w) * 0.25;
            float foam = smoothstep(26.0, 0.0, dc) * (0.6 + 0.4 * sin(dc * 0.3 - time * 2.0));
            col = mix(col, vec3(0.92, 0.97, 1.0), foam * 0.7);
          } else if (kind < 1.5) {                // ice field
            float n = fbm(p * 0.006);
            col = mix(color2, color, n);
            col += smoothstep(0.0, 0.02, abs(fract(fbm(p * 0.002) * 6.0) - 0.5) - 0.48) * 0.15;
          } else if (kind < 2.5) {                // desert floor
            float dunes = sin(p.x * 0.01 + fbm(p * 0.003) * 6.0) * 0.5 + 0.5;
            col = mix(color2, color, dunes * 0.6 + fbm(p * 0.02) * 0.4);
          } else if (kind < 3.5) {                // lava sea
            float n = fbm(p * 0.006 + vec2(time * 0.04, -time * 0.03));
            float cracks = smoothstep(0.45, 0.55, fbm(p * 0.02 - time * 0.02));
            col = mix(vec3(0.08, 0.02, 0.01), color * 2.2, pow(n, 1.6));
            col = mix(col, vec3(0.05, 0.02, 0.02), cracks * 0.7);
            col += color * smoothstep(40.0, 0.0, dc) * 1.5;
          } else if (kind < 4.5) {                // neon grid
            vec2 g = abs(fract(p / 64.0) - 0.5);
            float line = smoothstep(0.47, 0.5, max(g.x, g.y));
            col = color2 * 0.6 + vec3(0.1, 1.0, 0.4) * line * (0.6 + 0.4 * sin(time * 2.0 + p.y * 0.01));
          } else {                                // toxic sludge
            float n = fbm(p * 0.008 + time * 0.05);
            col = mix(color2, color, n);
            float bub = smoothstep(0.82, 0.9, noise(p * 0.05 + time * 0.3));
            col += vec3(0.6, 1.0, 0.3) * bub * 0.4;
          }
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
          #include <fog_fragment>
        }`,
    });
    this.sea = new THREE.Mesh(geo, this.seaMat);
    this.sea.position.set(MAP3D / 2, SEA3D, MAP3D / 2);
    this.sea.receiveShadow = false;
    this.scene.add(this.sea);
  }

  /* ---------- terrain mesh (top surface) + side walls ---------- */

  _buildTerrainMeshes() {
    const N = VERTS3D;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(N * N * 3);
    const col = new Float32Array(N * N * 3);
    const nrm = new Float32Array(N * N * 3);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = (j * N + i) * 3;
        pos[k] = i * CELL3D; pos[k + 1] = 0; pos[k + 2] = j * CELL3D;
        nrm[k + 1] = 1;
      }
    }
    const idx = new Uint32Array(GRID3D * GRID3D * 6);
    let q = 0;
    for (let j = 0; j < GRID3D; j++) {
      for (let i = 0; i < GRID3D; i++) {
        const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
        idx[q++] = a; idx[q++] = c; idx[q++] = b;
        idx[q++] = b; idx[q++] = c; idx[q++] = d;
      }
    }
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3).setUsage(THREE.DynamicDrawUsage));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(MAP3D / 2, 200, MAP3D / 2), MAP3D);
    geo.boundingBox = new THREE.Box3(new THREE.Vector3(0, -100, 0), new THREE.Vector3(MAP3D, MAX_HEIGHT3D, MAP3D));

    this.terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.0 });
    this.terrainUniforms = { uTime: { value: 0 }, uDetail: { value: 1 }, uGlow: { value: new THREE.Color(0, 0, 0) }, uGrid: { value: 0 } };
    this.terrainMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.terrainUniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWorldP;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWorldP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 vWorldP;
          uniform float uTime, uDetail, uGrid;
          uniform vec3 uGlow;
          float th(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
          float tn(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
            return mix(mix(th(i), th(i + vec2(1,0)), u.x), mix(th(i + vec2(0,1)), th(i + vec2(1,1)), u.x), u.y); }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          float grain = tn(vWorldP.xz * 0.35) * 0.5 + tn(vWorldP.xz * 0.09) * 0.35 + tn(vWorldP.xz * 1.3) * 0.15;
          float macro = tn(vWorldP.xz * 0.006) * 0.6 + tn(vWorldP.xz * 0.019) * 0.4;
          diffuseColor.rgb *= mix(1.0, 0.8 + grain * 0.4, uDetail);
          // large-scale patchiness: dry/lush variation instead of flat paint
          diffuseColor.rgb *= 0.78 + macro * 0.42;
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.12, 1.02, 0.72), smoothstep(0.45, 0.8, macro) * 0.6);`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          if (uGrid > 0.5) {
            vec2 g = abs(fract(vWorldP.xz / 24.0) - 0.5);
            float line = smoothstep(0.46, 0.5, max(g.x, g.y));
            totalEmissiveRadiance += vec3(0.15, 1.0, 0.4) * line * 0.9;
          }
          // lava themes: low ground and deep craters glow
          totalEmissiveRadiance += uGlow * (smoothstep(120.0, 40.0, vWorldP.y) * (0.6 + 0.4 * sin(uTime * 1.5 + vWorldP.x * 0.02)));`);
    };
    this.terrainMesh = new THREE.Mesh(geo, this.terrainMat);
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.castShadow = true;
    this.scene.add(this.terrainMesh);

    // side walls: a vertical strip around the perimeter, top edge follows the terrain
    const P = GRID3D * 4;              // perimeter segments
    const wpos = new Float32Array((P + 1) * 2 * 3);
    const wuv = new Float32Array((P + 1) * 2 * 2);
    const widx = [];
    for (let s = 0; s < P; s++) {
      const a = s * 2, b = a + 1, c = a + 2, d = a + 3;
      widx.push(a, b, c, c, b, d);
    }
    const wg = new THREE.BufferGeometry();
    wg.setIndex(widx);
    wg.setAttribute('position', new THREE.BufferAttribute(wpos, 3).setUsage(THREE.DynamicDrawUsage));
    wg.setAttribute('uv', new THREE.BufferAttribute(wuv, 2));
    this.wallMat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, side: THREE.DoubleSide });
    this.wallMesh = new THREE.Mesh(wg, this.wallMat);
    this.wallMesh.receiveShadow = true;
    this.scene.add(this.wallMesh);
    this._perimeter = [];
    for (let s = 0; s <= P; s++) {
      const side = Math.floor(s / GRID3D) % 4, o = s % GRID3D;
      let i, j;
      if (s === P) { i = 0; j = 0; }
      else if (side === 0) { i = o; j = 0; }
      else if (side === 1) { i = GRID3D; j = o; }
      else if (side === 2) { i = GRID3D - o; j = GRID3D; }
      else { i = 0; j = GRID3D - o; }
      this._perimeter.push(j * VERTS3D + i);
    }

    // bedrock base slab under the block
    const base = new THREE.Mesh(new THREE.BoxGeometry(MAP3D + 2, 140, MAP3D + 2),
      new THREE.MeshStandardMaterial({ color: 0x1a1612, roughness: 1 }));
    base.position.set(MAP3D / 2, BEDROCK3D - 72, MAP3D / 2);
    this.scene.add(base);
    this.baseMesh = base;
  }

  _wallTexture(theme) {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 512;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, theme.cap);
    grad.addColorStop(0.035, theme.soilTop);
    grad.addColorStop(0.9, theme.soilBottom);
    grad.addColorStop(1, '#141210');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 512);
    const rng = Utils.mulberry32(theme.id.length * 991);
    // strata bands + pebbles
    for (let y = 30; y < 480; y += 14 + rng() * 26) {
      g.fillStyle = `rgba(0,0,0,${0.06 + rng() * 0.12})`;
      g.fillRect(0, y, 64, 2 + rng() * 5);
      g.fillStyle = `rgba(255,255,255,${0.03 + rng() * 0.05})`;
      g.fillRect(0, y + 6, 64, 1 + rng() * 2);
    }
    for (let k = 0; k < 220; k++) {
      g.fillStyle = `rgba(${rng() < 0.5 ? '0,0,0' : '255,255,255'},${0.08 + rng() * 0.12})`;
      g.beginPath();
      g.arc(rng() * 64, 20 + rng() * 480, 0.6 + rng() * 2.2, 0, TAU);
      g.fill();
    }
    if (theme.texture === 'lava') {
      g.strokeStyle = 'rgba(255,110,20,0.85)';
      g.lineWidth = 2;
      for (let k = 0; k < 6; k++) {
        g.beginPath();
        let x = rng() * 64, y = 40 + rng() * 300;
        g.moveTo(x, y);
        for (let s = 0; s < 8; s++) { x += (rng() - 0.5) * 18; y += 10 + rng() * 20; g.lineTo(x, y); }
        g.stroke();
      }
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.anisotropy = 4;
    return t;
  }

  /* ---------- terrain sync: patch the dirty rectangle each frame ---------- */

  _syncTerrain(force) {
    const ter = this.game.terrain;
    if (!ter) return;
    let r = ter.takeDirtyRect();
    if (force || ter !== this._terrainRef) { r = { i0: 0, j0: 0, i1: GRID3D, j1: GRID3D }; this._terrainRef = ter; }
    if (!r) return;
    const N = VERTS3D;
    const i0 = Math.max(0, r.i0 - 1), i1 = Math.min(GRID3D, r.i1 + 1);
    const j0 = Math.max(0, r.j0 - 1), j1 = Math.min(GRID3D, r.j1 + 1);
    const geo = this.terrainMesh.geometry;
    const pos = geo.attributes.position.array, col = geo.attributes.color.array, nrm = geo.attributes.normal.array;
    const h = ter.h, soot = ter.soot, fl = ter.floor;
    const pal = this._palette;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * N + i, k3 = k * 3;
        const y = h[k];
        pos[k3 + 1] = y;
        const hl = h[i > 0 ? k - 1 : k], hr = h[i < GRID3D ? k + 1 : k];
        const hd = h[j > 0 ? k - N : k], hu = h[j < GRID3D ? k + N : k];
        let nx = (hl - hr), ny = 2 * CELL3D, nz = (hd - hu);
        const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
        nx /= nl; ny /= nl; nz /= nl;
        nrm[k3] = nx; nrm[k3 + 1] = ny; nrm[k3 + 2] = nz;
        // colour: cap on gentle slopes, exposed soil on steep ones, darker deep down
        const steep = Utils.clamp((0.93 - ny) / 0.22, 0, 1);
        const depthT = Utils.clamp((y - BEDROCK3D) / 260, 0, 1);
        let cr = pal.soilB[0] + (pal.soilT[0] - pal.soilB[0]) * depthT;
        let cg = pal.soilB[1] + (pal.soilT[1] - pal.soilB[1]) * depthT;
        let cb = pal.soilB[2] + (pal.soilT[2] - pal.soilB[2]) * depthT;
        // altitude tint (e.g. snow caps on alpine, lighter sand ridges)
        const capC = y > pal.highAt ? pal.high : pal.cap;
        const capW = (1 - steep) * pal.capCover;
        cr += (capC[0] - cr) * capW; cg += (capC[1] - cg) * capW; cb += (capC[2] - cb) * capW;
        if (fl[k] > BEDROCK3D + 1 && y <= fl[k] + 0.5) { cr = 0.42; cg = 0.44; cb = 0.48; } // towers: concrete
        const s = soot[k] * 0.82;
        cr *= 1 - s; cg *= 1 - s; cb *= 1 - s;
        col[k3] = cr; col[k3 + 1] = cg; col[k3 + 2] = cb;
      }
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.attributes.normal.needsUpdate = true;

    // side walls only change when the perimeter does
    if (i0 === 0 || j0 === 0 || i1 === GRID3D || j1 === GRID3D) {
      const wp = this.wallMesh.geometry.attributes.position.array;
      const uv = this.wallMesh.geometry.attributes.uv.array;
      const per = this._perimeter;
      for (let s = 0; s < per.length; s++) {
        const k = per[s];
        const x = (k % N) * CELL3D, z = Math.floor(k / N) * CELL3D;
        const y = h[k];
        wp.set([x, y, z, x, BEDROCK3D - 2, z], s * 6);
        // v = 1 at the surface so the cap band follows the ground line,
        // falling through the soil strata toward bedrock
        const u = s * CELL3D / 160;
        uv[s * 4] = u; uv[s * 4 + 1] = 1;
        uv[s * 4 + 2] = u; uv[s * 4 + 3] = 1 - (y - BEDROCK3D) / 420;
      }
      this.wallMesh.geometry.attributes.position.needsUpdate = true;
      this.wallMesh.geometry.attributes.uv.needsUpdate = true;
      this.wallMesh.geometry.computeVertexNormals();
      this.wallMesh.geometry.computeBoundingSphere();
    }
  }

  /* ---------- theme application ---------- */

  applyTheme(theme) {
    this._themeId = theme.id;
    const x3 = theme3dExtra(theme);
    const c = (s) => new THREE.Color(s);
    const lin = (s) => { const k = c(s); return [k.r, k.g, k.b]; };
    this._palette = {
      cap: lin(theme.cap), soilT: lin(theme.soilTop), soilB: lin(theme.soilBottom),
      high: lin(theme.id === 'alpine' ? '#ffffff' : theme.id === 'canyon' ? '#f0d79a' : theme.cap),
      highAt: theme.id === 'alpine' ? 230 : theme.id === 'canyon' ? 300 : 1e9,
      capCover: theme.id === 'matrix' ? 0.35 : theme.id === 'volcano' ? 0.25 : 0.92,
    };
    // the cyberpunk cap colour is neon: darken it on the surface itself
    if (theme.id === 'matrix') this._palette.cap = lin('#063014');
    if (theme.id === 'volcano') {
      // basalt: the 2D soil colours are near-black, which reads as a void under 3D lighting
      this._palette.cap = lin('#6a4c42'); this._palette.high = this._palette.cap;
      this._palette.soilT = lin('#4a3c40'); this._palette.soilB = lin('#2a2228');
    }

    this.skyMat.uniforms.top.value.set(theme.sky[0]);
    this.skyMat.uniforms.horizon.value.set(theme.sky[1]);
    this.skyMat.uniforms.bottom.value.set(x3.fog);
    this.skyMat.uniforms.grid.value = theme.id === 'matrix' ? 1 : 0;
    const sun = theme.sun;
    const sunDir = new THREE.Vector3();
    if (sun) {
      const az = (sun.x - 0.5) * 2.2 + 0.6;
      const el = Utils.lerp(0.95, 0.08, sun.y);
      sunDir.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)).normalize();
      this.skyMat.uniforms.sunColor.value.set(sun.color);
      this.skyMat.uniforms.glow.value = sun.kind === 'moon' ? 0.25 : sun.kind === 'bigsun' ? 1.1 : 0.7;
      this.skyMat.uniforms.sunSize.value = sun.kind === 'bigsun' ? 0.9975 : 0.9993;
      const showSprite = sun.kind === 'moon' || sun.kind === 'bigsun';
      this.sunSprite.visible = showSprite;
      if (showSprite) {
        this.sunSprite.material.color.set(sun.color);
        const sz = sun.kind === 'bigsun' ? 1900 : 900;
        this.sunSprite.scale.set(sz, sz, 1);
      }
    } else {
      sunDir.set(0.3, 0.8, 0.2).normalize();
      this.skyMat.uniforms.glow.value = 0;
      this.skyMat.uniforms.sunSize.value = 2;
      this.sunSprite.visible = false;
    }
    this.skyMat.uniforms.sunDir.value.copy(sunDir);
    this._sunDir = sunDir;
    this.sunSprite.position.copy(sunDir).multiplyScalar(8000);
    // light comes from the sun (raised a little so night themes still read)
    const ld = sunDir.clone();
    ld.y = Math.max(ld.y, 0.45);
    ld.normalize();
    this.sun.position.set(MAP3D / 2 + ld.x * 2200, ld.y * 2200, MAP3D / 2 + ld.z * 2200);
    this.sun.color.set(x3.sunColor);
    this.sun.intensity = x3.sunI;
    this._sunBase = x3.sunI;
    this.hemi.color.set(x3.hemiSky);
    this.hemi.groundColor.set(x3.hemiGround);
    this.hemi.intensity = x3.hemiI;
    this._hemiBase = x3.hemiI;
    this.scene.fog.color.set(x3.fog);
    this.scene.fog.density = x3.fogDensity;
    this._fogBase = x3.fogDensity;
    this.renderer.toneMappingExposure = x3.exposure;
    this._exposureBase = x3.exposure;
    this.stars.visible = !!theme.stars || theme.id === 'matrix' || theme.id === 'volcano';
    this.stars.material.color.set(theme.id === 'matrix' ? '#39ff6a' : theme.id === 'volcano' ? '#ff9a6a' : '#ffffff');

    const kinds = { ocean: 0, ice: 1, desert: 2, lava: 3, grid: 4, sludge: 5 };
    this.seaMat.uniforms.kind.value = kinds[x3.surround] || 0;
    this.seaMat.uniforms.color.value.set(x3.sea);
    const dark = c(x3.sea).multiplyScalar(0.45);
    this.seaMat.uniforms.color2.value.copy(dark);
    this.terrainUniforms.uGrid.value = theme.id === 'matrix' ? 1 : 0;
    this.terrainUniforms.uGlow.value.set(theme.id === 'volcano' ? '#ff4a10' : theme.id === 'toxic' ? '#2a6a10' : '#000000');
    if (theme.id !== 'volcano' && theme.id !== 'toxic') this.terrainUniforms.uGlow.value.setRGB(0, 0, 0);
    this.terrainMat.roughness = theme.id === 'alpine' ? 0.7 : 0.92;

    if (this.wallMat.map) this.wallMat.map.dispose();
    this.wallMat.map = this._wallTexture(theme);
    this.wallMat.emissive = new THREE.Color(theme.id === 'matrix' ? '#06301a' : theme.id === 'volcano' ? '#2a0800' : '#000000');
    this.wallMat.needsUpdate = true;

    // clouds for themes that have them
    while (this.clouds.children.length) {
      const ch = this.clouds.children.pop();
      ch.material.dispose();
    }
    const rng = Utils.mulberry32((this.game.terrain ? this.game.terrain.seed : 1) + 5);
    if (theme.clouds) {
      const base = c(theme.clouds.color.replace(/rgba?\(([^)]+)\)/, (m, inner) => {
        const p = inner.split(',').map(s => s.trim());
        return `rgb(${p[0]},${p[1]},${p[2]})`;
      }));
      const alpha = parseFloat((theme.clouds.color.match(/,\s*([\d.]+)\)/) || [0, 0.8])[1]);
      for (let i = 0; i < theme.clouds.n * 3; i++) {
        const cx = rng() * 6000 - 2200, cz = rng() * 6000 - 2200, cy = 900 + rng() * 700;
        const puffs = 4 + Math.floor(rng() * 4);
        for (let p = 0; p < puffs; p++) {
          const m = new THREE.SpriteMaterial({ map: this.cloudTex, color: base, transparent: true, opacity: alpha * 0.85, depthWrite: false, fog: true });
          const s = new THREE.Sprite(m);
          const sz = 260 + rng() * 320;
          s.scale.set(sz * 1.6, sz, 1);
          s.position.set(cx + (p - puffs / 2) * 160 + rng() * 80, cy + rng() * 60, cz + rng() * 140);
          s.userData.speed = 0.6 + rng() * 0.6;
          this.clouds.add(s);
        }
      }
    }
    // weather particle look
    this._configureWeather(theme);
    // tank skins may depend on theme lighting: nothing to redo
    this._syncTerrain(true);
  }

  /* ================= tanks ================= */

  _skinMaterial(tank) {
    const base = new THREE.Color(tank.color);
    switch (tank.skin) {
      case 'chroma': return new THREE.MeshStandardMaterial({ color: base.clone().lerp(new THREE.Color('#ffffff'), 0.25), metalness: 0.95, roughness: 0.18, envMapIntensity: 1 });
      case 'carbon': return new THREE.MeshStandardMaterial({ color: 0x1a1c22, metalness: 0.4, roughness: 0.35, map: this._carbonTex() });
      case 'neon': return new THREE.MeshStandardMaterial({ color: 0x06130a, emissive: base, emissiveIntensity: 0.0, metalness: 0.2, roughness: 0.5 });
      default: return new THREE.MeshStandardMaterial({ color: base, metalness: 0.25, roughness: 0.55 });
    }
  }

  _carbonTex() {
    if (this._carbon) return this._carbon;
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#16181d'; g.fillRect(0, 0, 64, 64);
    for (let y = 0; y < 64; y += 8) for (let x = 0; x < 64; x += 8) {
      g.fillStyle = ((x + y) / 8) % 2 ? '#2a2e38' : '#1d2028';
      g.fillRect(x, y, 8, 4);
      g.fillStyle = ((x + y) / 8) % 2 ? '#1d2028' : '#2a2e38';
      g.fillRect(x, y + 4, 8, 4);
    }
    this._carbon = new THREE.CanvasTexture(c);
    this._carbon.wrapS = this._carbon.wrapT = THREE.RepeatWrapping;
    this._carbon.colorSpace = THREE.SRGBColorSpace;
    return this._carbon;
  }

  _buildTankView(tank) {
    const s = tank.scale;
    const root = new THREE.Group();
    const body = new THREE.Group();     // tilts with terrain, yaws with hull heading
    root.add(body);
    const paint = this._skinMaterial(tank);
    const dark = new THREE.MeshStandardMaterial({ color: 0x1a1d24, roughness: 0.8, metalness: 0.3 });
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x3a3f4d, roughness: 0.6, metalness: 0.5 });

    // tracks
    for (const side of [-1, 1]) {
      const track = new THREE.Mesh(new THREE.BoxGeometry(32, 7, 7), dark);
      track.position.set(0, 3.5, side * 10);
      track.castShadow = true;
      body.add(track);
      for (let w = -2; w <= 2; w++) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.6, 7.6, 10), wheelMat);
        wheel.rotation.x = Math.PI / 2;
        wheel.position.set(w * 6.2, 3.3, side * 10);
        body.add(wheel);
      }
    }
    // hull: bevelled wedge
    const hullShape = new THREE.Shape();
    hullShape.moveTo(-16, 0); hullShape.lineTo(16, 0); hullShape.lineTo(13, 6); hullShape.lineTo(-14, 6); hullShape.closePath();
    const hullGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 18, bevelEnabled: true, bevelThickness: 1.2, bevelSize: 1.2, bevelSegments: 2 });
    hullGeo.translate(0, 0, -9);
    const hull = new THREE.Mesh(hullGeo, paint);
    hull.position.y = 6;
    hull.castShadow = true;
    body.add(hull);

    // turret (world-frame yaw, so it lives on root, positioned by body tilt approx)
    const turret = new THREE.Group();
    turret.position.y = TANK3D_HEIGHT;
    body.add(turret);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(7, 16, 10, 0, TAU, 0, Math.PI / 2), paint);
    dome.scale.set(1.15, 0.8, 1);
    dome.castShadow = true;
    turret.add(dome);
    const pivot = new THREE.Group();
    turret.add(pivot);
    const barrels = [];
    const offsets = tank.isBoss ? [-5, 0, 5] : [0];
    const blen = tank.isBoss ? 38 : TANK3D_BARREL;
    for (const off of offsets) {
      const g = new THREE.Group();
      g.rotation.y = -Utils.deg2rad(off);
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.8, blen, 10), dark);
      barrel.rotation.z = -Math.PI / 2;
      barrel.position.x = blen / 2;
      barrel.castShadow = true;
      g.add(barrel);
      const tip = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 3, 10), paint);
      tip.rotation.z = -Math.PI / 2;
      tip.position.x = blen - 1;
      g.add(tip);
      pivot.add(g);
      barrels.push(g);
    }
    // antenna with team-colour light
    const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 14, 4), dark);
    ant.position.set(-4, 7, 4);
    turret.add(ant);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(1.4, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(tank.color).multiplyScalar(2.2) }));
    beacon.position.set(-4, 14.5, 4);
    turret.add(beacon);

    if (tank.skin === 'neon') {
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(hullGeo, 25),
        new THREE.LineBasicMaterial({ color: new THREE.Color(tank.color).multiplyScalar(2.5) }));
      edges.position.copy(hull.position);
      body.add(edges);
      const dEdges = new THREE.LineSegments(new THREE.EdgesGeometry(dome.geometry, 30),
        new THREE.LineBasicMaterial({ color: new THREE.Color('#39ff6a').multiplyScalar(2) }));
      dEdges.scale.copy(dome.scale);
      turret.add(dEdges);
    }

    // boss: armour skirts + spikes
    if (tank.isBoss) {
      const skirt = new THREE.Mesh(new THREE.BoxGeometry(38, 5, 26), dark);
      skirt.position.y = 9;
      skirt.castShadow = true;
      body.add(skirt);
      for (let k = 0; k < 6; k++) {
        const spike = new THREE.Mesh(new THREE.ConeGeometry(1.6, 7, 6), new THREE.MeshStandardMaterial({ color: 0xaa1100, metalness: 0.6, roughness: 0.3 }));
        spike.position.set(-14 + k * 5.6, 15, 0);
        body.add(spike);
      }
    }

    // shield dome (fresnel)
    const shield = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { color: { value: new THREE.Color('#58c8ff') }, strength: { value: 1 }, time: { value: 0 } },
      vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP;
        void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); vP = position;
        gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform vec3 color; uniform float strength, time; varying vec3 vN; varying vec3 vV; varying vec3 vP;
        void main(){ float f = pow(1.0 - abs(dot(vN, vV)), 2.4);
          float hex = 0.5 + 0.5 * sin(vP.y * 28.0 + time * 4.0) * sin(atan(vP.z, vP.x) * 14.0);
          float a = (f * 0.95 + 0.06 + hex * 0.06) * strength;
          gl_FragColor = vec4(color * (0.7 + f), a); }`,
    }));
    shield.visible = false;
    root.add(shield);

    // magnetic field rings
    const mag = new THREE.Group();
    for (let k = 0; k < 2; k++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(k ? 96 : 118, 0.9, 6, 96),
        new THREE.MeshBasicMaterial({ color: 0xcc88ff, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending }));
      ring.rotation.x = Math.PI / 2;
      mag.add(ring);
    }
    mag.visible = false;
    root.add(mag);

    // parachute
    const chute = new THREE.Group();
    const canopy = new THREE.Mesh(new THREE.SphereGeometry(16, 16, 8, 0, TAU, 0, Math.PI / 2.4),
      new THREE.MeshStandardMaterial({ color: 0xe35555, side: THREE.DoubleSide, roughness: 0.8 }));
    canopy.position.y = 52;
    chute.add(canopy);
    const lineMat = new THREE.LineBasicMaterial({ color: 0xdddddd });
    const lp = [];
    for (let k = 0; k < 6; k++) {
      const a = k * TAU / 6;
      lp.push(Math.cos(a) * 14, 50, Math.sin(a) * 14, 0, 14, 0);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    chute.add(new THREE.LineSegments(lg, lineMat));
    chute.visible = false;
    root.add(chute);

    // wreck version
    const wreck = new THREE.Group();
    const wmat = new THREE.MeshStandardMaterial({ color: 0x23262e, roughness: 0.95 });
    const wh = new THREE.Mesh(new THREE.BoxGeometry(28, 7, 18), wmat);
    wh.position.y = 3.5; wh.rotation.z = 0.12; wh.castShadow = true;
    wreck.add(wh);
    const wb = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 20, 6), wmat);
    wb.position.set(5, 10, 2); wb.rotation.z = -0.9; wb.rotation.x = 0.4;
    wreck.add(wb);
    wreck.visible = false;
    root.add(wreck);

    root.scale.setScalar(s);
    this.scene.add(root);
    return { root, body, turret, pivot, barrels, shield, mag, chute, wreck, beacon, paint, skin: tank.skin, smokeAcc: 0 };
  }

  _syncTanks(dt) {
    const g = this.game;
    const seen = new Set();
    for (const t of g.tanks) {
      seen.add(t);
      let v = this.tankViews.get(t);
      if (v && v.skin !== t.skin) { this._disposeObject(v.root); this.tankViews.delete(t); v = null; }
      if (!v) { v = this._buildTankView(t); this.tankViews.set(t, v); }
      v.root.position.set(t.x, t.y, t.z);
      const alive = t.alive;
      v.body.visible = alive;
      v.wreck.visible = !alive;
      // hull yaw + terrain tilt
      const up = new THREE.Vector3(t.tilt.x, 1, t.tilt.z).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
      const yawQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -t.heading);
      v.body.quaternion.copy(q).multiply(yawQ);
      v.wreck.quaternion.copy(v.body.quaternion);
      // turret yaw is world-frame: undo the hull yaw
      v.turret.rotation.y = -Utils.deg2rad(t.azimuth) + t.heading;
      v.pivot.rotation.z = Utils.deg2rad(t.angle);
      if (t.skin === 'neon') v.paint.emissiveIntensity = 0.35 + 0.15 * Math.sin(this.time * 3);
      v.beacon.visible = alive;
      const isActive = t === g.activeTank && g.phase !== 'over';
      v.beacon.scale.setScalar(isActive ? 1.3 + 0.4 * Math.sin(this.time * 8) : 1);
      // shield
      if (t.shield && alive) {
        v.shield.visible = true;
        const r = t.shieldRadius() / t.scale;
        v.shield.scale.setScalar(r);
        v.shield.position.y = 10;
        v.shield.material.uniforms.strength.value = (0.35 + 0.65 * t.shield.hp / t.shield.max) * (0.85 + 0.15 * Math.sin(this.time * 6));
        v.shield.material.uniforms.time.value = this.time;
      } else v.shield.visible = false;
      v.mag.visible = alive && t.hasUpgrade('magshield');
      if (v.mag.visible) {
        v.mag.position.y = 10;
        v.mag.children[0].rotation.z = this.time * 0.6;
        v.mag.children[1].rotation.z = -this.time * 0.8;
        v.mag.children[0].material.opacity = 0.22 + 0.08 * Math.sin(this.time * 3);
      }
      v.chute.visible = t.chuteActive;
      // damaged tanks smoke
      if (alive && t.health < 45) {
        v.smokeAcc += dt * (1 - t.health / 45) * 6;
        while (v.smokeAcc > 1) {
          v.smokeAcc -= 1;
          FX3D.smokePuff(t.x + Utils.rand(-4, 4), t.y + 16 * t.scale, t.z + Utils.rand(-4, 4), 'rgba(40,40,40,0.5)', Utils.rand(6, 10));
        }
      }
      if (!alive) {
        v.smokeAcc += dt * 2;
        while (v.smokeAcc > 1) {
          v.smokeAcc -= 1;
          FX3D.smokePuff(t.x, t.y + 8 * t.scale, t.z, 'rgba(30,30,30,0.5)', Utils.rand(8, 14));
        }
      }
    }
    for (const [t, v] of this.tankViews) {
      if (!seen.has(t)) { this._disposeObject(v.root); this.tankViews.delete(t); }
    }
  }

  _disposeObject(obj) {
    this.scene.remove(obj);
    obj.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.dispose());
    });
  }

  /* ================= shells & hazards ================= */

  _syncShells() {
    const g = this.game;
    const seen = new Set();
    for (const p of g.projectiles) {
      seen.add(p);
      let v = this.shellViews.get(p);
      if (!v) {
        const neutron = p.def.special === 'neutron';
        const big = neutron || (p.def.radius || 20) > 55;
        const color = neutron ? '#c8ff9a' : p.def.special === 'dirt' ? '#a87b46' : p.def.special === 'homing' ? '#9fe0ff' : big ? '#ffe7a0' : '#ffffff';
        const r = neutron ? 5 : big ? 4.2 : 2.8;
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(p.def.special === 'dirt' ? 1 : 3) }));
        const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.particleTex, color: new THREE.Color(color), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
        glow.scale.setScalar(r * 7);
        mesh.add(glow);
        const trailMax = 40;
        const tg = new THREE.BufferGeometry();
        tg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(trailMax * 3), 3));
        tg.setAttribute('alpha', new THREE.BufferAttribute(new Float32Array(trailMax), 1));
        const trailColor = neutron ? '#7dff5a' : p.def.special === 'homing' ? '#7fd4ff' : p.def.special === 'kinetic_rod' ? '#ff9a7a' : '#ffdca0';
        const trail = new THREE.Line(tg, new THREE.ShaderMaterial({
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
          uniforms: { color: { value: new THREE.Color(trailColor) } },
          vertexShader: 'attribute float alpha; varying float vA; void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
          fragmentShader: 'uniform vec3 color; varying float vA; void main(){ gl_FragColor = vec4(color * 1.5, vA); }',
        }));
        trail.frustumCulled = false;
        this.scene.add(mesh, trail);
        v = { mesh, trail, smokeAcc: 0 };
        this.shellViews.set(p, v);
      }
      v.mesh.position.set(p.x, p.y, p.z);
      const tr = p.trail;
      const pa = v.trail.geometry.attributes.position.array, aa = v.trail.geometry.attributes.alpha.array;
      const n = Math.min(tr.length, 39);
      for (let i = 0; i < n; i++) {
        const q = tr[tr.length - n + i];
        pa[i * 3] = q.x; pa[i * 3 + 1] = q.y; pa[i * 3 + 2] = q.z;
        aa[i] = 0.55 * (i / n);
      }
      pa[n * 3] = p.x; pa[n * 3 + 1] = p.y; pa[n * 3 + 2] = p.z; aa[n] = 0.6;
      v.trail.geometry.setDrawRange(0, n + 1);
      v.trail.geometry.attributes.position.needsUpdate = true;
      v.trail.geometry.attributes.alpha.needsUpdate = true;
      // exhaust smoke
      v.smokeAcc += 1;
      if (!p.rolling && v.smokeAcc % 2 === 0) FX3D.smokePuff(p.x, p.y, p.z, 'rgba(220,220,220,0.28)', Utils.rand(4, 7));
    }
    for (const [p, v] of this.shellViews) {
      if (!seen.has(p)) { this._disposeObject(v.mesh); this._disposeObject(v.trail); this.shellViews.delete(p); }
    }
  }

  _syncHazards() {
    const g = this.game;
    const seen = new Set();
    for (const hz of g.hazards) {
      seen.add(hz);
      let v = this.hazardViews.get(hz);
      if (!v) { v = this._buildHazardView(hz); this.hazardViews.set(hz, v); if (v.obj) this.scene.add(v.obj); }
      if (!v.obj) continue;
      switch (hz.kind) {
        case 'napalm':
          v.obj.position.set(hz.x, hz.y + 2, hz.z);
          v.obj.scale.setScalar(0.8 + 0.3 * Math.sin(this.time * 20 + hz.x));
          break;
        case 'vortex': {
          v.obj.position.set(hz.x, hz.y, hz.z);
          const wob = 1 + 0.06 * Math.sin(this.time * 9);
          const grow = Math.min(1, hz.age * 3);
          v.core.scale.setScalar(30 * wob * grow);
          v.disk.rotation.z = this.time * 3;
          v.disk.scale.setScalar(grow * wob);
          v.disk2.rotation.z = -this.time * 2.2;
          v.disk2.scale.setScalar(grow * 1.3);
          break;
        }
        case 'maser': {
          v.obj.position.set(hz.x, 0, hz.z);
          const cv = Utils.smoothstep(Math.min(1, hz.t / hz.CONVERGE));
          if (!hz.fired) {
            const topW = Utils.lerp(180, 16, cv), botW = Utils.lerp(64, 5, cv);
            v.cone.visible = true; v.core.visible = false; v.sheath.visible = false;
            v.cone.scale.set(1, 1, 1);
            this._setConeRadii(v.cone, botW / 2, topW / 2, hz.y);
            v.cone.material.opacity = (0.1 + 0.2 * cv) * (0.75 + 0.25 * Math.sin(this.time * 18));
            v.reticle.visible = true;
            v.reticle.position.y = hz.y + 1.5;
            v.reticle.scale.setScalar(Utils.lerp(36, 8, cv));
          } else {
            const ft = (hz.t - hz.CONVERGE) / hz.FIRE;
            const fade = ft < 0.7 ? 1 : 1 - (ft - 0.7) / 0.3;
            v.cone.visible = false; v.reticle.visible = false;
            v.core.visible = v.sheath.visible = true;
            const wob = 1 + 0.22 * Math.sin(this.time * 55);
            v.sheath.scale.set(9 * wob, 1, 9 * wob);
            v.sheath.material.opacity = 0.5 * fade;
            v.core.material.opacity = 0.95 * fade;
            v.sheath.position.y = v.core.position.y = hz.y + 1500;
          }
          break;
        }
        case 'rods':
          v.obj.position.set(hz.x, g.terrain.heightAt(hz.x, hz.z) + 1, hz.z);
          v.obj.material.opacity = 0.5 + 0.5 * Math.sin(this.time * 12);
          v.obj.rotation.z = this.time;
          break;
        default: break;
      }
    }
    for (const [hz, v] of this.hazardViews) {
      if (!seen.has(hz)) { if (v.obj) this._disposeObject(v.obj); this.hazardViews.delete(hz); }
    }
  }

  _setConeRadii(mesh, rBot, rTop, height) {
    // cone geometry is a unit cylinder; scale the vertices directly
    const base = mesh.userData.base;
    const pos = mesh.geometry.attributes.position.array;
    for (let i = 0; i < base.length; i += 3) {
      const t = base[i + 1];              // 0 bottom .. 1 top
      const r = rBot + (rTop - rBot) * t;
      pos[i] = base[i] * r; pos[i + 1] = t * (height + 1600); pos[i + 2] = base[i + 2] * r;
    }
    mesh.position.y = 0;
    mesh.geometry.attributes.position.needsUpdate = true;
  }

  _buildHazardView(hz) {
    switch (hz.kind) {
      case 'napalm': {
        const m = new THREE.Mesh(new THREE.SphereGeometry(3, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff8a20').multiplyScalar(3) }));
        return { obj: m };
      }
      case 'vortex': {
        const obj = new THREE.Group();
        const core = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshBasicMaterial({ color: 0x000000 }));
        obj.add(core);
        const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.particleTex, color: new THREE.Color('#9a50ff'), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.9 }));
        halo.scale.setScalar(150);
        obj.add(halo);
        const diskMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#c890ff').multiplyScalar(1.6), transparent: true, opacity: 0.55, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
        const disk = new THREE.Mesh(new THREE.RingGeometry(36, 60, 64, 1), diskMat);
        disk.rotation.x = -Math.PI / 2 + 0.35;
        obj.add(disk);
        const disk2 = new THREE.Mesh(new THREE.RingGeometry(70, 74, 64, 1), diskMat.clone());
        disk2.rotation.x = -Math.PI / 2 - 0.25;
        obj.add(disk2);
        return { obj, core, disk, disk2 };
      }
      case 'maser': {
        const obj = new THREE.Group();
        const cg = new THREE.CylinderGeometry(1, 1, 1, 32, 1, true);
        cg.translate(0, 0.5, 0);
        const cone = new THREE.Mesh(cg, new THREE.MeshBasicMaterial({ color: new THREE.Color('#9fd4ff').multiplyScalar(1.5), transparent: true, opacity: 0.2, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
        cone.userData.base = Float32Array.from(cg.attributes.position.array);
        cone.frustumCulled = false;
        obj.add(cone);
        const beamGeo = new THREE.CylinderGeometry(1, 1, 3000, 16, 1, true);
        const sheath = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color('#7fc4ff').multiplyScalar(2.5), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
        const core = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffffff').multiplyScalar(4), transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
        core.scale.set(3, 1, 3);
        sheath.frustumCulled = core.frustumCulled = false;
        obj.add(sheath, core);
        const reticle = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 48), new THREE.MeshBasicMaterial({ color: new THREE.Color('#9fdcff').multiplyScalar(2), transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
        reticle.rotation.x = -Math.PI / 2;
        obj.add(reticle);
        return { obj, cone, sheath, core, reticle };
      }
      case 'rods': {
        const m = new THREE.Mesh(new THREE.RingGeometry(30, 36, 4, 1), new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff4444').multiplyScalar(2), transparent: true, side: THREE.DoubleSide, depthWrite: false }));
        m.rotation.x = -Math.PI / 2;
        return { obj: m };
      }
      default: return { obj: null };
    }
  }

  /* ================= particles ================= */

  _buildParticles() {
    this.particleTex = this._softTexture(64, [[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,255,255,0.85)'], [1, 'rgba(255,255,255,0)']]);
    this.smokeTex = this._softTexture(64, [[0, 'rgba(255,255,255,0.9)'], [0.5, 'rgba(255,255,255,0.45)'], [1, 'rgba(255,255,255,0)']]);
    this.puffTex = this._puffTexture();
    const mk = (max, additive, tex) => this._makePointCloud(max, additive, tex);
    this.pAdd = mk(3000, true, this.particleTex);
    this.pNorm = mk(3000, false, this.puffTex);
    this.pNorm.pts.renderOrder = 1;
    this.pAdd.pts.renderOrder = 2;
  }

  _makePointCloud(max, additive, tex) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('size', new THREE.BufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { map: { value: tex }, scale: { value: 900 } },
      vertexShader: `attribute vec4 color; attribute float size; varying vec4 vC; uniform float scale;
        void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(size * scale / -mv.z, 1.0, 512.0); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D map; varying vec4 vC;
        void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vC.rgb, vC.a * t.a); if (gl_FragColor.a < 0.004) discard; }`,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    this.scene.add(pts);
    return { pts, geo, max };
  }

  _syncParticles() {
    let na = 0, nn = 0;
    const A = this.pAdd, B = this.pNorm;
    const ap = A.geo.attributes.position.array, ac = A.geo.attributes.color.array, as = A.geo.attributes.size.array;
    const bp = B.geo.attributes.position.array, bc = B.geo.attributes.color.array, bs = B.geo.attributes.size.array;
    for (const p of FX3D.particles) {
      const lifeT = 1 - p.age / p.life;
      const c = p.rgb;
      if (p.kind === 'smoke' || p.kind === 'debris') {
        if (nn >= B.max) continue;
        bp[nn * 3] = p.x; bp[nn * 3 + 1] = p.y; bp[nn * 3 + 2] = p.z;
        const a = p.kind === 'smoke' ? c[3] * Math.min(1, lifeT * 1.6) * Math.min(1, p.age * 6) : Math.min(1, lifeT * 3);
        bc[nn * 4] = c[0]; bc[nn * 4 + 1] = c[1]; bc[nn * 4 + 2] = c[2]; bc[nn * 4 + 3] = a;
        bs[nn] = p.kind === 'smoke' ? p.size * (1 + p.age * 0.9) : p.size;
        nn++;
      } else {
        if (na >= A.max) continue;
        ap[na * 3] = p.x; ap[na * 3 + 1] = p.y; ap[na * 3 + 2] = p.z;
        const boost = p.kind === 'glow' ? 2.2 : 3.0;
        const a = p.kind === 'glow' ? Math.min(1, lifeT) * 0.6 : Math.min(1, lifeT * 2);
        ac[na * 4] = c[0] * boost; ac[na * 4 + 1] = c[1] * boost; ac[na * 4 + 2] = c[2] * boost; ac[na * 4 + 3] = a;
        as[na] = p.kind === 'glow' ? p.size * (1 + p.age * 2) : p.size;
        na++;
      }
    }
    for (const [S, n] of [[A, na], [B, nn]]) {
      S.geo.setDrawRange(0, n);
      S.geo.attributes.position.needsUpdate = true;
      S.geo.attributes.color.needsUpdate = true;
      S.geo.attributes.size.needsUpdate = true;
      S.pts.material.uniforms.scale.value = this.viewH / (2 * Math.tan(Utils.deg2rad(this.camera.fov / 2)));
    }
  }

  /* ---------- fireballs, shockwaves, mushroom clouds, lights ---------- */

  _fireballMaterial() {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { t: { value: 0 }, color: { value: new THREE.Color('#ffb347') }, seed: { value: 0 } },
      vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP;
        void main(){ vP = position; vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform float t, seed; uniform vec3 color; varying vec3 vN; varying vec3 vV; varying vec3 vP;
        ${Renderer3D.NOISE_GLSL}
        void main(){
          float facing = abs(dot(vN, vV));
          float n = n3(vP * 2.6 + vec3(seed, -t * 3.0, 0.0)) * 0.65 + n3(vP * 6.0 - t * 2.0) * 0.35;
          // white-hot centre for an instant, then orange, then dull red
          float heat = clamp(facing * 1.2 + n * 0.4 - t * 1.6, 0.0, 1.0);
          vec3 col = mix(color * vec3(1.0, 0.45, 0.15), color, smoothstep(0.1, 0.6, heat));
          col = mix(col, vec3(1.0, 0.92, 0.7), smoothstep(0.75, 1.0, heat));
          float a = facing * (0.55 + n * 0.7) * (1.0 - smoothstep(0.25, 0.9, t));
          gl_FragColor = vec4(col * 1.15, a * 0.9);
        }`,
    });
  }

  _syncFireballs() {
    const fb = FX3D.fireballs;
    while (this.fireballPool.length < fb.length) {
      const m = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 3), this._fireballMaterial());
      m.renderOrder = 3;
      this.scene.add(m);
      this.fireballPool.push(m);
    }
    for (let i = 0; i < this.fireballPool.length; i++) {
      const m = this.fireballPool[i];
      const f = fb[i];
      m.visible = !!f;
      if (!f) continue;
      const t = f.age / f.life;
      const grow = 1 - Math.pow(1 - Math.min(1, t * 2.4), 3);
      m.position.set(f.x, f.y + f.r * 0.25 * t, f.z);
      m.scale.setScalar(Math.max(0.1, f.r * (0.35 + 0.85 * grow)));
      m.material.uniforms.t.value = t;
      m.material.uniforms.color.value.set(f.color);
      m.material.uniforms.seed.value = (f.x * 0.13 + f.z * 0.07) % 10;
    }

    const rings = FX3D.rings;
    while (this.ringPool.length < rings.length) {
      const flat = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 64, 1), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
      flat.rotation.x = -Math.PI / 2;
      const shell = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        uniforms: { color: { value: new THREE.Color() }, a: { value: 1 } },
        vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.0); vN=normalize(normalMatrix*normal); vV=normalize(-mv.xyz); gl_Position=projectionMatrix*mv; }',
        fragmentShader: 'uniform vec3 color; uniform float a; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0-abs(dot(vN,vV)), 3.0); gl_FragColor = vec4(color*1.6, f*a); }',
      }));
      const grp = new THREE.Group();
      grp.add(flat, shell);
      grp.renderOrder = 4;
      this.scene.add(grp);
      this.ringPool.push({ grp, flat, shell });
    }
    for (let i = 0; i < this.ringPool.length; i++) {
      const v = this.ringPool[i];
      const r = rings[i];
      v.grp.visible = !!r;
      if (!r) continue;
      const t = r.age / r.life;
      const ease = 1 - (1 - t) * (1 - t);
      const rad = Math.max(1, r.maxR * ease);
      const c = FX3D.rgb(r.color);
      v.grp.position.set(r.x, r.y + 1.5, r.z);
      v.flat.visible = r.ground;
      v.shell.visible = !r.ground;
      v.flat.scale.setScalar(rad);
      v.flat.material.color.setRGB(c[0] * 2, c[1] * 2, c[2] * 2);
      v.flat.material.opacity = (1 - t) * 0.85 * c[3];
      v.shell.scale.setScalar(rad);
      v.shell.material.uniforms.color.value.setRGB(c[0], c[1], c[2]);
      v.shell.material.uniforms.a.value = (1 - t) * c[3];
    }

    // mushroom clouds: ~300 billowing puffs per cloud (stem, rolling cap, base surge)
    const ms = FX3D.mushrooms;
    while (this.mushroomPool.length < ms.length) {
      const N = 320;
      const cloud = this._makePointCloud(N, false, this.puffTex);
      cloud.pts.renderOrder = 3;
      const glow = this._makePointCloud(60, true, this.particleTex);
      glow.pts.renderOrder = 4;
      const rng = Utils.mulberry32(this.mushroomPool.length * 7919 + 13);
      const puffs = [];
      for (let i = 0; i < N; i++) {
        const role = i < 90 ? 'stem' : i < 250 ? 'cap' : 'surge';
        puffs.push({ role, a: rng() * TAU, b: rng() * TAU, f: rng(), g: rng(), s: 0.7 + rng() * 0.6, shade: rng() });
      }
      this.mushroomPool.push({ cloud, glow, puffs });
    }
    const sunY = this._sunDir ? this._sunDir.y : 0.7;
    for (let i = 0; i < this.mushroomPool.length; i++) {
      const v = this.mushroomPool[i];
      const m = ms[i];
      v.cloud.pts.visible = v.glow.pts.visible = !!m;
      if (!m) continue;
      const t = m.age / m.life;
      const rise = 1 - Math.pow(1 - Math.min(1, t * 1.35), 2.4);
      const R = m.r;
      const capY = R * (0.6 + 3.1 * rise);
      const capR = R * (0.5 + 0.85 * rise);
      const fadeOut = 1 - Utils.smoothstep(Utils.clamp((t - 0.62) / 0.38, 0, 1));
      const fadeIn = Utils.clamp(t * 12, 0, 1);
      const P = v.cloud.geo.attributes.position.array, C = v.cloud.geo.attributes.color.array, S = v.cloud.geo.attributes.size.array;
      let n = 0;
      for (const q of v.puffs) {
        let x, y, z, size, heat, lit;
        if (q.role === 'stem') {
          // column of smoke sucked upward into the cap
          const h = (q.f + t * 0.9) % 1;
          const rr = R * (0.16 + 0.22 * (1 - h)) * (0.4 + q.g * 0.8);
          x = Math.cos(q.a + t * 2) * rr; z = Math.sin(q.a + t * 2) * rr;
          y = h * (capY - capR * 0.35);
          size = R * (0.55 + 0.35 * (1 - h)) * q.s;
          heat = Utils.clamp(1.25 - t * 1.6 - h * 0.25, 0, 1);
          lit = 0.35 + 0.3 * q.shade;
        } else if (q.role === 'cap') {
          // toroidal roll: puffs circulate around the ring's cross-section
          const ring = capR * 0.62;
          const minor = capR * (0.32 + 0.18 * q.g);
          const roll = q.b + t * 3.2;
          const rr = ring + Math.cos(roll) * minor;
          x = Math.cos(q.a) * rr; z = Math.sin(q.a) * rr;
          y = capY + Math.sin(roll) * minor * 0.75 + (q.f - 0.5) * capR * 0.25;
          // a few fill the dome above the ring
          if (q.f > 0.8) { const d = capR * 0.45 * q.g; x = Math.cos(q.a) * d; z = Math.sin(q.a) * d; y = capY + capR * 0.38; }
          size = capR * (0.62 + 0.3 * q.s);
          heat = Utils.clamp(1.15 - t * 1.4 - Math.sin(roll) * 0.35, 0, 1);
          lit = 0.4 + 0.6 * Utils.clamp((y - capY) / (capR * 0.6) * 0.5 + 0.5, 0, 1) * Math.max(0.35, sunY);
        } else {
          // base surge rolling outward along the ground
          const rr = R * (0.5 + 1.9 * rise) * (0.75 + 0.35 * q.g);
          x = Math.cos(q.a) * rr; z = Math.sin(q.a) * rr;
          y = R * 0.12 + q.f * R * 0.25;
          size = R * (0.5 + 0.35 * q.s) * (0.6 + rise * 0.6);
          heat = Utils.clamp(0.6 - t * 1.5, 0, 1);
          lit = 0.45 + 0.25 * q.shade;
        }
        P[n * 3] = m.x + x; P[n * 3 + 1] = m.y + y; P[n * 3 + 2] = m.z + z;
        // smoke: warm grey-brown, sun-lit on top; fire glow from within early on
        const sr = 0.16 + 0.44 * lit, sg = 0.13 + 0.38 * lit, sb = 0.12 + 0.32 * lit;
        const h2 = heat * heat;
        C[n * 4] = sr + (1.9 - sr) * h2;
        C[n * 4 + 1] = sg + (0.75 - sg) * h2 + 0.35 * h2 * heat;
        C[n * 4 + 2] = sb + (0.22 - sb) * h2;
        C[n * 4 + 3] = (0.55 + 0.3 * q.shade) * fadeIn * fadeOut;
        S[n] = size;
        n++;
      }
      v.cloud.geo.setDrawRange(0, n);
      for (const k of ['position', 'color', 'size']) v.cloud.geo.attributes[k].needsUpdate = true;
      // incandescent core glow early on
      const G = v.glow.geo.attributes;
      let gn = 0;
      const coreA = Utils.clamp(1 - t * 2.2, 0, 1);
      if (coreA > 0) {
        for (let k = 0; k < 40; k++) {
          const q = v.puffs[k + 100];
          const a = q.a, d = capR * 0.5 * q.g;
          G.position.array[gn * 3] = m.x + Math.cos(a) * d;
          G.position.array[gn * 3 + 1] = m.y + capY + (q.f - 0.5) * capR * 0.5;
          G.position.array[gn * 3 + 2] = m.z + Math.sin(a) * d;
          G.color.array[gn * 4] = 1.6; G.color.array[gn * 4 + 1] = 0.9; G.color.array[gn * 4 + 2] = 0.4;
          G.color.array[gn * 4 + 3] = 0.35 * coreA;
          G.size.array[gn] = capR * 0.9;
          gn++;
        }
      }
      v.glow.geo.setDrawRange(0, gn);
      for (const k of ['position', 'color', 'size']) G[k].needsUpdate = true;
      const sc = this.viewH / (2 * Math.tan(Utils.deg2rad(this.camera.fov / 2)));
      v.cloud.pts.material.uniforms.scale.value = sc;
      v.glow.pts.material.uniforms.scale.value = sc;
    }

    // transient lights: brightest few get the pooled point lights
    const lights = [...FX3D.lights].sort((a, b) => b.intensity * (1 - b.age / b.life) - a.intensity * (1 - a.age / a.life));
    for (let i = 0; i < this.lightPool.length; i++) {
      const L = this.lightPool[i], f = lights[i];
      L.visible = !!f;
      if (!f) { L.intensity = 0; continue; }
      const k = 1 - f.age / f.life;
      L.position.set(f.x, f.y, f.z);
      L.color.set(f.color);
      L.distance = f.range;
      L.intensity = f.intensity * k * k * 320;
    }
  }

  /* ================= weather ================= */

  _buildWeather() {
    const n = 2600;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(n * 3);
    const seed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = Math.random(); pos[i * 3 + 1] = Math.random(); pos[i * 3 + 2] = Math.random();
      seed[i] = Math.random();
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    this.weatherMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: {
        time: { value: 0 }, wind: { value: new THREE.Vector2() }, fall: { value: 60 },
        color: { value: new THREE.Color('#ffffff') }, color2: { value: new THREE.Color('#ffffff') },
        size: { value: 3 }, streak: { value: 0 }, box: { value: new THREE.Vector3(2400, 900, 2400) },
        origin: { value: new THREE.Vector3() }, scale: { value: 900 }, alpha: { value: 0.8 }, rainbow: { value: 0 },
      },
      vertexShader: `
        attribute float seed; uniform float time, fall, size, scale, rainbow; uniform vec2 wind; uniform vec3 box, origin;
        varying float vSeed;
        void main() {
          vSeed = seed;
          vec3 p = position * box;
          p.y -= time * fall * (0.7 + seed * 0.6);
          p.x += time * wind.x * (0.8 + seed * 0.4) + sin(time * 1.3 + seed * 40.0) * 12.0;
          p.z += time * wind.y * (0.8 + seed * 0.4) + cos(time * 1.1 + seed * 30.0) * 12.0;
          p = mod(p - origin, box) + origin - box * vec3(0.5, 0.0, 0.5);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp(size * scale / -mv.z, 1.0, 40.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform vec3 color, color2; uniform float streak, alpha, rainbow, time; varying float vSeed;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = streak > 0.5 ? (abs(c.x) * 6.0 + abs(c.y) * 0.9) : length(c) * 2.0;
          float a = smoothstep(1.0, 0.4, d) * alpha;
          vec3 col = mix(color, color2, fract(vSeed * 7.0));
          if (rainbow > 0.5) col = 0.5 + 0.5 * cos(6.2831 * (vSeed + time * 0.2 + vec3(0.0, 0.33, 0.67)));
          gl_FragColor = vec4(col, a);
          if (a < 0.01) discard;
        }`,
    });
    this.weather = new THREE.Points(geo, this.weatherMat);
    this.weather.frustumCulled = false;
    this.weather.renderOrder = 5;
    this.scene.add(this.weather);
  }

  _configureWeather(theme) {
    const u = this.weatherMat.uniforms;
    const wtf = this.game.settings.weather === 'wtf';
    let kind = theme.weather;
    if (wtf) kind = 'wtf';
    this.weather.visible = !!kind;
    u.streak.value = 0; u.rainbow.value = 0; u.alpha.value = 0.85;
    this.weatherMat.blending = THREE.NormalBlending;
    switch (kind) {
      case 'snow': u.color.value.set('#eef4ff'); u.color2.value.set('#ffffff'); u.size.value = 4; u.fall.value = 50; break;
      case 'sand': u.color.value.set('#e8c878'); u.color2.value.set('#c99a5a'); u.size.value = 2.4; u.fall.value = 8; u.alpha.value = 0.6; break;
      case 'ash': u.color.value.set('#776f6c'); u.color2.value.set('#ffb070'); u.size.value = 3.6; u.fall.value = 30; break;
      case 'matrix': u.color.value.set('#39ff6a'); u.color2.value.set('#b0ffc8'); u.size.value = 8; u.fall.value = 260; u.streak.value = 1; this.weatherMat.blending = THREE.AdditiveBlending; break;
      case 'acid': u.color.value.set('#a4ff3c'); u.color2.value.set('#d8ff8a'); u.size.value = 7; u.fall.value = 340; u.streak.value = 1; u.alpha.value = 0.6; break;
      case 'wtf': u.rainbow.value = 1; u.size.value = 5; u.fall.value = 140; this.weatherMat.blending = THREE.AdditiveBlending; break;
      default: break;
    }
    this.weatherMat.needsUpdate = true;
    this._weatherKind = kind;
  }

  /* ================= aim guides ================= */

  _buildAimGuides() {
    const max = 900;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.trajLine = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffffff, size: 4.5, sizeAttenuation: false, transparent: true, opacity: 0.9, depthWrite: false, fog: false }));
    this.trajLine.frustumCulled = false;
    this.trajLine.renderOrder = 6;
    this.scene.add(this.trajLine);

    const ret = new THREE.Group();
    const rmat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff5252').multiplyScalar(2), transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(9, 11, 40), rmat);
    ring.rotation.x = -Math.PI / 2;
    ret.add(ring);
    for (let k = 0; k < 4; k++) {
      const tick = new THREE.Mesh(new THREE.PlaneGeometry(10, 2), rmat);
      tick.rotation.x = -Math.PI / 2;
      tick.rotation.z = k * Math.PI / 2;
      tick.position.set(Math.cos(k * Math.PI / 2) * 17, 0, Math.sin(k * Math.PI / 2) * 17);
      ret.add(tick);
    }
    ret.renderOrder = 7;
    this.reticle = ret;
    this.scene.add(ret);

    // last-impact ghost marker
    const gm = new THREE.Mesh(new THREE.RingGeometry(6, 8, 32), new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffd54f').multiplyScalar(1.6), transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide }));
    gm.rotation.x = -Math.PI / 2;
    this.ghost = gm;
    this.scene.add(gm);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 40, 4), new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffd54f').multiplyScalar(1.6), transparent: true, opacity: 0.5, depthWrite: false }));
    pole.rotation.x = Math.PI / 2;
    pole.position.z = -20;
    gm.add(pole);

    // short aim ray from the barrel, always visible to players
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.aimRay = new THREE.Line(rg, new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 6, gapSize: 5, transparent: true, opacity: 0.55, depthWrite: false }));
    this.aimRay.frustumCulled = false;
    this.scene.add(this.aimRay);
  }

  _syncAimGuides() {
    const g = this.game;
    const t = g.activeTank;
    const show = g.humanCanAct && t;
    this.trajLine.visible = false;
    this.reticle.visible = false;
    this.aimRay.visible = !!show;
    this.ghost.visible = !!(show && t.lastImpact);
    if (!show) return;
    const m = t.muzzle();
    const rp = this.aimRay.geometry.attributes.position.array;
    rp[0] = m.x; rp[1] = m.y; rp[2] = m.z;
    const len = 30 + t.power * 1.2;
    rp[3] = m.x + m.dx * len; rp[4] = m.y + m.dy * len; rp[5] = m.z + m.dz * len;
    this.aimRay.geometry.attributes.position.needsUpdate = true;
    this.aimRay.computeLineDistances();
    if (t.lastImpact) {
      this.ghost.position.set(t.lastImpact.x, g.terrain.heightAt(t.lastImpact.x, t.lastImpact.z) + 1.5, t.lastImpact.z);
      this.ghost.rotation.z = this.time;
    }
    const basic = t.hasUpgrade('targetcomp'), rtc = t.hasUpgrade('reticle'), wx = t.hasUpgrade('weather');
    if (!basic && !rtc && !wx) return;
    const def = ItemCatalog.weapon(t.selectedWeapon);
    const path = g.simulatePath(t, t.azimuth, t.angle, t.power, wx, def, basic ? 520 : 300, true);
    if (basic || wx) {
      const arr = this.trajLine.geometry.attributes.position.array;
      const n = Math.min(path.points.length, 900);
      for (let i = 0; i < n; i++) { const p = path.points[i]; arr[i * 3] = p.x; arr[i * 3 + 1] = p.y; arr[i * 3 + 2] = p.z; }
      this.trajLine.geometry.setDrawRange(0, n);
      this.trajLine.geometry.attributes.position.needsUpdate = true;
      this.trajLine.material.color.set(wx ? '#7dff9a' : '#ffffff');
      this.trajLine.visible = true;
    }
    if (rtc && path.impact) {
      this.reticle.visible = true;
      const ip = path.impact;
      this.reticle.position.set(ip.x, ip.y + 1.5, ip.z);
      this.reticle.rotation.y = this.time * 0.8;
      this.reticle.scale.setScalar(1 + 0.08 * Math.sin(this.time * 6));
    }
  }

  /* ================= camera ================= */

  cycleCamera() {
    const order = ['aim', 'orbit', 'overview'];
    const i = order.indexOf(this.cam.userMode);
    this.cam.userMode = order[(i + 1) % order.length];
    return this.cam.userMode;
  }

  orbitBy(dx, dy) {
    const c = this.cam;
    if (c.userMode === 'aim' && this.game.humanCanAct) c.orbitOffsetYaw -= dx * 0.005;
    else { c.userMode = c.userMode === 'overview' ? 'overview' : 'orbit'; c.yaw -= dx * 0.005; }
    c.pitch = Utils.clamp(c.pitch + dy * 0.004, 0.08, 1.45);
  }

  zoomBy(delta) {
    const c = this.cam;
    c.dist = Utils.clamp(c.dist * Math.pow(1.0015, delta), 70, 2400);
  }

  _updateCamera(dt) {
    const g = this.game;
    const c = this.cam;
    for (const e of g.events) {
      if (e.type === 'shot' && e.shell) { c.followShell = e.shell; c.holdTimer = 0; c.holdPoint = null; }
      else if (e.type === 'explosion' && !e.isSub) {
        c.holdPoint = new THREE.Vector3(e.x, e.y, e.z);
        c.holdTimer = e.nuclear ? 3.2 : 1.4;
        c.holdR = e.r;
      } else if (e.type === 'turn') { c.orbitOffsetYaw = 0; }
    }
    g.events.length = 0;

    const t = g.activeTank;
    let mode = c.userMode;
    let target = c.target;
    let wantDist = c.dist, wantYaw = c.yaw, wantPitch = c.pitch;

    // track the live shell while it flies
    if (c.followShell && (c.followShell.dead || !g.projectiles.includes(c.followShell))) {
      const next = g.projectiles.find(p => !p.dead);
      c.followShell = next || null;
    }
    const busy = g.phase === 'sim' || g.phase === 'delay';
    if (g.phase === 'idle' || !t) mode = 'menu';
    else if (busy && c.followShell && c.userMode !== 'overview') mode = 'chase';
    else if (busy && c.holdPoint && c.holdTimer > 0 && c.userMode !== 'overview') mode = 'hold';
    else if (g.phase === 'roundend') mode = 'cinematic';

    const lookTarget = new THREE.Vector3();
    const camPos = new THREE.Vector3();
    switch (mode) {
      case 'menu': {
        c.menuT += dt * 0.06;
        lookTarget.set(MAP3D / 2, 160, MAP3D / 2);
        camPos.set(MAP3D / 2 + Math.cos(c.menuT) * MAP3D * 1.05, 760, MAP3D / 2 + Math.sin(c.menuT) * MAP3D * 1.05);
        break;
      }
      case 'aim': {
        // behind the turret, looking down the barrel's azimuth
        // over-the-shoulder: a slight yaw offset lets the firing arc read as a curve
        const az = Utils.deg2rad(t.azimuth) + c.orbitOffsetYaw - 0.32;
        const d = Utils.clamp(c.dist, 90, 700) * t.scale;
        const p = Utils.clamp(c.pitch, 0.12, 1.2);
        // tank sits in the lower third, the line of fire runs up the screen
        const fwd = Utils.deg2rad(t.azimuth);
        lookTarget.set(t.x + Math.cos(fwd) * d * 0.55, t.y + 12, t.z + Math.sin(fwd) * d * 0.55);
        camPos.set(t.x - Math.cos(az) * d * Math.cos(p), t.y + 20 + Math.sin(p) * d * 0.8, t.z - Math.sin(az) * d * Math.cos(p));
        break;
      }
      case 'orbit': {
        lookTarget.set(t.x, t.y + 14, t.z);
        const d = c.dist * 1.6;
        camPos.set(t.x + Math.cos(c.yaw) * Math.cos(c.pitch) * d, t.y + 14 + Math.sin(c.pitch) * d, t.z + Math.sin(c.yaw) * Math.cos(c.pitch) * d);
        break;
      }
      case 'overview': {
        lookTarget.set(MAP3D / 2, 120, MAP3D / 2);
        const d = MAP3D * 1.12;
        const pp = Math.max(c.pitch, 0.9);
        camPos.set(MAP3D / 2 + Math.cos(c.yaw) * Math.cos(pp) * d, 120 + Math.sin(pp) * d, MAP3D / 2 + Math.sin(c.yaw) * Math.cos(pp) * d);
        break;
      }
      case 'chase': {
        const s = c.followShell;
        const v = new THREE.Vector3(s.rolling ? s.rvx : s.vx, s.rolling ? 0 : s.vy, s.rolling ? s.rvz : s.vz);
        const hv = new THREE.Vector3(v.x, 0, v.z);
        if (hv.lengthSq() < 1) hv.set(1, 0, 0);
        hv.normalize();
        lookTarget.set(s.x + v.x * 0.25, s.y + v.y * 0.15, s.z + v.z * 0.25);
        const side = new THREE.Vector3(-hv.z, 0, hv.x);
        camPos.set(s.x - hv.x * 160 + side.x * 70, s.y + 70, s.z - hv.z * 160 + side.z * 70);
        const floor = (g.terrain.inBounds(camPos.x, camPos.z) ? g.terrain.heightAt(camPos.x, camPos.z) : SEA3D) + 25;
        if (camPos.y < floor) camPos.y = floor;
        break;
      }
      case 'hold': {
        c.holdTimer -= dt;
        const hp = c.holdPoint;
        const d = 260 + (c.holdR || 30) * 3.2;
        lookTarget.copy(hp).add(new THREE.Vector3(0, (c.holdR || 30) * 0.8, 0));
        // keep the current viewing direction, just frame the blast
        const dir = this.camera.position.clone().sub(hp).setY(0).normalize();
        if (!isFinite(dir.x) || dir.lengthSq() < 0.5) dir.set(1, 0, 0);
        camPos.set(hp.x + dir.x * d, hp.y + d * 0.55, hp.z + dir.z * d);
        break;
      }
      case 'cinematic': {
        c.menuT += dt * 0.25;
        const w = g.tanks.find(k => k.alive) || t;
        lookTarget.set(w.x, w.y + 14, w.z);
        camPos.set(w.x + Math.cos(c.menuT) * 260, w.y + 120, w.z + Math.sin(c.menuT) * 260);
        break;
      }
    }
    if (c.holdTimer > 0 && mode !== 'hold') c.holdTimer -= dt;
    if (!busy) { c.followShell = null; if (c.holdTimer <= 0) c.holdPoint = null; }

    // keep the camera out of the ground
    if (g.terrain && mode !== 'menu') {
      const gx = Utils.clamp(camPos.x, 0, MAP3D), gz = Utils.clamp(camPos.z, 0, MAP3D);
      const gh = (g.terrain.inBounds(camPos.x, camPos.z) ? g.terrain.heightAt(gx, gz) : SEA3D) + 18;
      if (camPos.y < gh) camPos.y = gh;
    }
    const k = 1 - Math.pow(mode === 'chase' ? 0.0005 : 0.004, dt);
    c.pos.lerp(camPos, k);
    c.lookAt.lerp(lookTarget, 1 - Math.pow(mode === 'chase' ? 0.0001 : 0.002, dt));
    this.camera.position.copy(c.pos);
    const sh = FX3D.shakeMag;
    if (sh > 0.2) this.camera.position.add(new THREE.Vector3((Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh));
    this.camera.lookAt(c.lookAt);
    this.camMode = mode;

    // audio listener follows the camera
    const right = new THREE.Vector3();
    this.camera.getWorldDirection(this._tmpV);
    right.crossVectors(this._tmpV, this.camera.up).normalize();
    g.listener.x = this.camera.position.x; g.listener.z = this.camera.position.z;
    g.listener.rx = right.x; g.listener.rz = right.z;
  }

  /* ================= frame ================= */

  render(dt) {
    const g = this.game;
    this.time += dt;
    if (g.terrain && g.theme.id !== this._themeId) this.applyTheme(g.theme);
    if (g.terrain && g.terrain !== this._terrainRef) this.applyTheme(g.theme);
    if (g.settings.weather === 'wtf' && this._weatherKind !== 'wtf') this._configureWeather(g.theme);

    this._syncTerrain(false);
    this._syncTanks(dt);
    this._syncShells();
    this._syncHazards();
    this._syncFireballs();
    this._syncParticles();
    this._syncAimGuides();
    this._updateCamera(dt);

    // animate world
    this.skyMat.uniforms.time.value = this.time;
    this.seaMat.uniforms.time.value = this.time;
    this.terrainUniforms.uTime.value = this.time;
    this.sky.position.copy(this.camera.position);
    this.stars.position.copy(this.camera.position);
    this.sunSprite.position.copy(this.camera.position).addScaledVector(this._sunDir || new THREE.Vector3(0, 1, 0), 8000);
    const w = g.wind || { x: 0, z: 0 };
    for (const s of this.clouds.children) {
      s.position.x += (w.x * 4 + 3) * s.userData.speed * dt;
      s.position.z += w.z * 4 * s.userData.speed * dt;
      if (s.position.x > MAP3D + 3200) s.position.x -= 6400;
      if (s.position.x < -3200) s.position.x += 6400;
      if (s.position.z > MAP3D + 3200) s.position.z -= 6400;
      if (s.position.z < -3200) s.position.z += 6400;
    }
    if (this.weather.visible) {
      const u = this.weatherMat.uniforms;
      u.time.value = this.time;
      const ws = this._weatherKind === 'sand' ? 40 : this._weatherKind === 'snow' || this._weatherKind === 'ash' ? 6 : 3;
      u.wind.value.set(w.x * ws + (this._weatherKind === 'sand' && Math.abs(w.x) < 1 ? 120 : 0), w.z * ws);
      u.origin.value.set(this.camera.position.x, Math.max(0, this.camera.position.y - 500), this.camera.position.z);
      u.box.value.set(2200, 1000, 2200);
      u.scale.value = this.viewH / (2 * Math.tan(Utils.deg2rad(this.camera.fov / 2)));
    }

    // nuclear dimming / neutron tint drive the lighting
    const dim = Utils.clamp(FX3D.dimAlpha, 0, 0.85);
    this.sun.intensity = (this._sunBase || 2) * (1 - dim * 0.9);
    this.hemi.intensity = (this._hemiBase || 1) * (1 - dim * 0.85);
    if (FX3D.tintAlpha > 0.01) this.hemi.color.lerp(new THREE.Color('#40ff70'), FX3D.tintAlpha * 0.05);
    this.renderer.toneMappingExposure = (this._exposureBase || 1) * (1 + FX3D.flashAlpha * 1.5);
    this.bloomPass.strength = 0.55 + FX3D.flashAlpha * 1.2 + dim * 0.4;

    if (this.quality === 'low') this.renderer.render(this.scene, this.camera);
    else this.composer.render(dt);
  }

  /** World -> 1600x900 HUD coordinates; null when behind the camera. */
  project(x, y, z) {
    const v = this._tmpV.set(x, y, z).project(this.camera);
    if (v.z > 1 || v.z < -1) return null;
    return { x: (v.x + 1) * 0.5 * 1600, y: (1 - v.y) * 0.5 * 900, depth: v.z };
  }
}

Renderer3D.NOISE_GLSL = `
  float h3(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,37.719))) * 43758.5453); }
  float n3(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
    return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
               mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); }`;

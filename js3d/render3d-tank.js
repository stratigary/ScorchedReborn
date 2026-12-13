'use strict';
/* ===== Renderer: tank models =====
 * Mixed into Renderer3D. A modern MBT silhouette built from procedural parts:
 * bevelled hull with sloped glacis, track loops with scrolling treads, road
 * wheels, side skirts, a faceted turret with mantlet, fume extractor and
 * muzzle brake, commander's cupola, roof MG, smoke launchers, stowage and
 * antenna. Paint gets a generated panel-line / grime texture so it reads as
 * metal under the environment map. Firing kicks the barrel back and rocks
 * the hull; driving scrolls the treads and throws up dust.
 */

Object.assign(Renderer3D.prototype, {

  /** Shared panel-line + grime texture (grey, multiplied into paint). */
  _panelTexture() {
    if (this._panelTex) return this._panelTex;
    const S = 256;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    g.fillStyle = '#d8d8d8';
    g.fillRect(0, 0, S, S);
    const rng = Utils.mulberry32(99);
    // mottled grime
    for (let i = 0; i < 900; i++) {
      g.fillStyle = `rgba(${rng() < 0.5 ? '60,55,50' : '255,255,255'},${0.03 + rng() * 0.06})`;
      const r = 2 + rng() * 14;
      g.beginPath(); g.arc(rng() * S, rng() * S, r, 0, TAU); g.fill();
    }
    // panel seams
    g.strokeStyle = 'rgba(30,30,30,0.55)';
    g.lineWidth = 1.2;
    for (let i = 0; i < 9; i++) {
      const x = Math.floor(rng() * S), y = Math.floor(rng() * S);
      g.strokeRect(x, y, 30 + rng() * 90, 24 + rng() * 70);
    }
    // rivets
    g.fillStyle = 'rgba(40,40,40,0.5)';
    for (let i = 0; i < 160; i++) { g.beginPath(); g.arc(rng() * S, rng() * S, 0.9, 0, TAU); g.fill(); }
    // chipped edges / scratches
    g.strokeStyle = 'rgba(255,255,255,0.18)';
    g.lineWidth = 0.8;
    for (let i = 0; i < 60; i++) {
      const x = rng() * S, y = rng() * S;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rng() - 0.5) * 14, y + (rng() - 0.5) * 6); g.stroke();
    }
    // streaks of dirt running down
    for (let i = 0; i < 40; i++) {
      const x = rng() * S, y = rng() * S;
      const grad = g.createLinearGradient(x, y, x, y + 40);
      grad.addColorStop(0, 'rgba(70,60,50,0.18)');
      grad.addColorStop(1, 'rgba(70,60,50,0)');
      g.fillStyle = grad;
      g.fillRect(x, y, 2 + rng() * 3, 40);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    this._panelTex = t;
    return t;
  },

  /** Rubber track with grousers; scrolls along the loop. */
  _treadTexture() {
    if (this._treadTex) return this._treadTex;
    const c = document.createElement('canvas');
    c.width = 128; c.height = 32;
    const g = c.getContext('2d');
    g.fillStyle = '#1b1c1f';
    g.fillRect(0, 0, 128, 32);
    for (let x = 0; x < 128; x += 8) {
      g.fillStyle = '#34363b';
      g.fillRect(x, 0, 4, 32);
      g.fillStyle = '#0e0f11';
      g.fillRect(x + 4, 0, 1, 32);
      g.fillStyle = '#4a4c52';
      g.fillRect(x + 1, 14, 2, 4);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(0.12, 0.3);
    this._treadTex = t;
    return t;
  },

  _skinMaterial(tank) {
    const base = new THREE.Color(tank.color);
    const panel = this._panelTexture();
    switch (tank.skin) {
      case 'chroma': return new THREE.MeshStandardMaterial({ color: base.clone().lerp(new THREE.Color('#ffffff'), 0.25), metalness: 0.95, roughness: 0.16, envMapIntensity: 1.6 });
      case 'carbon': return new THREE.MeshStandardMaterial({ color: 0x2a2c32, metalness: 0.5, roughness: 0.32, map: this._carbonTex(), envMapIntensity: 1.2 });
      case 'neon': return new THREE.MeshStandardMaterial({ color: 0x06130a, emissive: base, emissiveIntensity: 0.0, metalness: 0.3, roughness: 0.45 });
      default: {
        // military-ish: team colour, a touch desaturated, with panel lines and grime
        const hsl = {};
        base.getHSL(hsl);
        const c = new THREE.Color().setHSL(hsl.h, Math.min(1, hsl.s * 0.82), Utils.clamp(hsl.l * 0.92, 0.12, 0.6));
        return new THREE.MeshStandardMaterial({ color: c, map: panel, metalness: 0.38, roughness: 0.5, envMapIntensity: 0.9 });
      }
    }
  },

  _buildTankView(tank) {
    const s = tank.scale;
    const root = new THREE.Group();
    const body = new THREE.Group();      // tilts with terrain, yaws with hull heading
    const rock = new THREE.Group();      // recoil rock (pitch) inside the body
    root.add(body);
    body.add(rock);
    const paint = this._skinMaterial(tank);
    const metal = new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.55, metalness: 0.75, map: this._panelTexture() });
    const dark = new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.8, metalness: 0.3 });
    const rubber = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0.05, map: this._treadTexture().clone() });
    rubber.map.needsUpdate = true;
    const glass = new THREE.MeshStandardMaterial({ color: 0x1a2a3a, roughness: 0.08, metalness: 0.9, envMapIntensity: 2 });
    const lightMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#fff2c8').multiplyScalar(2.2) });
    const add = (parent, geo, mat, x, y, z, rx = 0, ry = 0, rz = 0, cast = true) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      m.castShadow = cast;
      m.receiveShadow = true;
      parent.add(m);
      return m;
    };

    // ---- running gear: track loops, wheels, sprockets, skirts ----
    const loop = new THREE.Shape();
    loop.absarc(14, 4, 4, -Math.PI / 2, Math.PI / 2, false);
    loop.lineTo(-13, 8);
    loop.absarc(-13, 4, 4, Math.PI / 2, Math.PI * 1.5, false);
    loop.lineTo(14, 0);
    const trackGeo = new THREE.ExtrudeGeometry(loop, { depth: 6.6, bevelEnabled: true, bevelThickness: 0.4, bevelSize: 0.4, bevelSegments: 1, curveSegments: 10 });
    trackGeo.translate(0, 0, -3.3);
    for (const side of [-1, 1]) {
      add(rock, trackGeo, rubber, 0, 0, side * 10.4);
      for (let w = 0; w < 6; w++) {
        const x = -10.5 + w * 4.6;
        add(rock, new THREE.CylinderGeometry(2.7, 2.7, 1.4, 14), metal, x, 3.2, side * 13.9, Math.PI / 2);
        add(rock, new THREE.CylinderGeometry(1.1, 1.1, 1.7, 8), dark, x, 3.2, side * 14.1, Math.PI / 2, 0, 0, false);
      }
      add(rock, new THREE.CylinderGeometry(3.4, 3.4, 1.6, 10), dark, 14, 4.2, side * 13.8, Math.PI / 2);   // drive sprocket
      add(rock, new THREE.CylinderGeometry(3.0, 3.0, 1.6, 10), metal, -13, 4.2, side * 13.8, Math.PI / 2); // idler
      // side skirt with a slight outward cant
      add(rock, new THREE.BoxGeometry(30, 4.2, 0.6), paint, -0.5, 7.2, side * 14.6, side * 0.08);
      add(rock, new THREE.BoxGeometry(34, 0.5, 7.6), paint, 0, 8.9, side * 11.4);   // fender
    }

    // ---- hull: sloped glacis + engine deck ----
    const hp = new THREE.Shape();
    hp.moveTo(-17.5, 0); hp.lineTo(15.5, 0); hp.lineTo(19, 2.6); hp.lineTo(12.5, 6.4); hp.lineTo(-16, 6.4); hp.lineTo(-17.8, 3.8); hp.closePath();
    const hullGeo = new THREE.ExtrudeGeometry(hp, { depth: 19, bevelEnabled: true, bevelThickness: 0.7, bevelSize: 0.7, bevelSegments: 2 });
    hullGeo.translate(0, 0, -9.5);
    const hull = add(rock, hullGeo, paint, 0, 3.6, 0);
    // engine deck grille + exhausts
    add(rock, new THREE.BoxGeometry(10, 0.5, 13), dark, -10.5, 10.25, 0);
    for (let k = -2; k <= 2; k++) add(rock, new THREE.BoxGeometry(9, 0.3, 0.5), metal, -10.5, 10.6, k * 2.4, 0, 0, 0, false);
    for (const side of [-1, 1]) add(rock, new THREE.CylinderGeometry(0.8, 0.9, 3, 8), dark, -18, 6, side * 6, 0, 0, Math.PI / 2);
    // driver's periscopes + headlights
    add(rock, new THREE.BoxGeometry(1.2, 0.8, 4), glass, 11.8, 10.2, -3, 0, 0, -0.3, false);
    for (const side of [-1, 1]) {
      add(rock, new THREE.BoxGeometry(0.8, 1.2, 1.8), lightMat, 18.6, 6.4, side * 8.2, 0, 0, 0, false);
      add(rock, new THREE.BoxGeometry(2.2, 2, 2.6), dark, 17.6, 6.4, side * 8.2, 0, 0, 0, false);
    }
    // tow hooks + tools on the glacis
    for (const side of [-1, 1]) add(rock, new THREE.TorusGeometry(1, 0.35, 6, 10), dark, 19.2, 2.2, side * 5, 0, Math.PI / 2, 0, false);
    add(rock, new THREE.CylinderGeometry(0.3, 0.3, 14, 5), metal, 2, 10.2, 9.2, 0, 0, Math.PI / 2, false);

    // ---- turret (world-frame yaw) ----
    const turret = new THREE.Group();
    turret.position.y = TANK3D_HEIGHT;
    rock.add(turret);
    const tp = new THREE.Shape();
    tp.moveTo(-10, -7.8); tp.lineTo(4, -9.2); tp.lineTo(11.5, -5.2); tp.lineTo(11.5, 5.2); tp.lineTo(4, 9.2); tp.lineTo(-10, 7.8); tp.lineTo(-12, 0); tp.closePath();
    const tGeo = new THREE.ExtrudeGeometry(tp, { depth: 5.4, bevelEnabled: true, bevelThickness: 0.9, bevelSize: 0.9, bevelSegments: 2 });
    tGeo.rotateX(-Math.PI / 2);   // extrude upward
    add(turret, tGeo, paint, 0, -2.6, 0);
    // turret ring
    add(turret, new THREE.CylinderGeometry(8, 8.6, 1.2, 20), dark, 0, -2.8, 0);
    // bustle rack / stowage basket
    const basket = add(turret, new THREE.BoxGeometry(5, 3.6, 14), metal, -13.4, 0.2, 0);
    basket.material = metal;
    add(turret, new THREE.BoxGeometry(3.6, 2.4, 5), new THREE.MeshStandardMaterial({ color: 0x4a4a32, roughness: 0.95 }), -13.2, 1.4, -3.5, 0, 0.1, 0);
    add(turret, new THREE.BoxGeometry(3.6, 2.2, 4.4), new THREE.MeshStandardMaterial({ color: 0x3a3e2a, roughness: 0.95 }), -13.4, 1.3, 2.6, 0, -0.08, 0);
    // commander's cupola + hatch, gunner's sight
    add(turret, new THREE.CylinderGeometry(2.6, 2.9, 2.2, 12), paint, -3.5, 4.6, 3.6);
    add(turret, new THREE.CylinderGeometry(2.5, 2.5, 0.5, 12), metal, -3.5, 5.9, 3.6, 0, 0, 0.12);
    add(turret, new THREE.BoxGeometry(3.2, 2.6, 2.4), paint, 4.5, 4.2, -4.6);
    add(turret, new THREE.BoxGeometry(0.4, 1.6, 1.8), glass, 6.2, 4.4, -4.6, 0, 0, 0, false);
    // roof machine gun
    add(turret, new THREE.CylinderGeometry(0.35, 0.35, 8, 6), dark, -0.2, 6.6, 3.6, 0, 0, Math.PI / 2 - 0.1);
    add(turret, new THREE.BoxGeometry(2.4, 1.4, 1.2), dark, -3.2, 6.4, 3.6);
    // smoke grenade launchers
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        add(turret, new THREE.CylinderGeometry(0.55, 0.55, 2.4, 6), dark, 6 + k * 1.3, 2.4, side * 8.8, 0.9 * side, 0, -0.5, false);
      }
    }
    // team colour stripe + number plate
    const stripeMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(tank.color), roughness: 0.4, metalness: 0.2, emissive: new THREE.Color(tank.color), emissiveIntensity: 0.18 });
    for (const side of [-1, 1]) add(turret, new THREE.BoxGeometry(11, 1.1, 0.25), stripeMat, -2, 1.6, side * 8.9, 0, side * 0.05, 0, false);

    // ---- gun: mantlet, barrel(s) with fume extractor and muzzle brake ----
    const pivot = new THREE.Group();
    turret.add(pivot);
    add(turret, new THREE.BoxGeometry(4.4, 5, 7.4), paint, 11.2, 0.4, 0);
    const barrels = [];
    const recoilers = [];
    const offsets = tank.isBoss ? [-5, 0, 5] : [0];
    const blen = tank.isBoss ? 38 : TANK3D_BARREL;
    for (const off of offsets) {
      const g = new THREE.Group();
      g.rotation.y = -Utils.deg2rad(off);
      const rec = new THREE.Group();      // slides back on recoil
      g.add(rec);
      const tube = add(rec, new THREE.CylinderGeometry(1.05, 1.45, blen - 9, 14), metal, 9 + (blen - 9) / 2, 0, 0, 0, 0, -Math.PI / 2);
      tube.material = metal;
      add(rec, new THREE.CylinderGeometry(1.85, 1.85, 4.2, 14), paint, 9 + (blen - 9) * 0.45, 0, 0, 0, 0, -Math.PI / 2);   // fume extractor
      add(rec, new THREE.CylinderGeometry(1.9, 2.1, 1.6, 14), dark, 12, 0, 0, 0, 0, -Math.PI / 2);                        // thermal sleeve band
      const brake = add(rec, new THREE.BoxGeometry(3.4, 2.6, 2.9), dark, blen - 1.4, 0, 0);
      for (const sd of [-1, 1]) add(rec, new THREE.BoxGeometry(2.2, 1.7, 0.4), metal, blen - 1.4, 0, sd * 1.5, 0, 0, 0, false);
      brake.castShadow = true;
      // muzzle flash: star sprite + flare, hidden until fired
      const flash = new THREE.Group();
      flash.position.x = blen + 1.5;
      const fl1 = new THREE.Sprite(new THREE.SpriteMaterial({ map: this._flashTexture(), color: new THREE.Color('#ffe6a0').multiplyScalar(3), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      fl1.scale.set(22, 22, 1);
      flash.add(fl1);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(4, 16, 10, 1, true), new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffb040').multiplyScalar(2.5), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      cone.rotation.z = -Math.PI / 2;
      cone.position.x = 6;
      flash.add(cone);
      flash.visible = false;
      rec.add(flash);
      pivot.add(g);
      barrels.push(g);
      recoilers.push({ rec, flash });
    }
    // antenna with team-colour beacon (sways)
    const antenna = new THREE.Group();
    antenna.position.set(-8, 3.2, -5.5);
    turret.add(antenna);
    add(antenna, new THREE.CylinderGeometry(0.18, 0.28, 16, 4), dark, 0, 8, 0, 0, 0, 0, false);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.75, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(tank.color).multiplyScalar(2.4) }));
    beacon.position.set(0, 16.4, 0);
    antenna.add(beacon);

    if (tank.skin === 'neon') {
      const edgeMat = new THREE.LineBasicMaterial({ color: new THREE.Color(tank.color).multiplyScalar(2.5) });
      const e1 = new THREE.LineSegments(new THREE.EdgesGeometry(hullGeo, 25), edgeMat);
      e1.position.copy(hull.position);
      rock.add(e1);
      const e2 = new THREE.LineSegments(new THREE.EdgesGeometry(tGeo, 25), new THREE.LineBasicMaterial({ color: new THREE.Color('#39ff6a').multiplyScalar(2) }));
      e2.position.y = -2.6;
      turret.add(e2);
    }

    // boss: armour skirts + spikes
    if (tank.isBoss) {
      const spikeMat = new THREE.MeshStandardMaterial({ color: 0xaa1100, metalness: 0.7, roughness: 0.3 });
      for (const side of [-1, 1]) add(rock, new THREE.BoxGeometry(38, 6, 1.2), dark, 0, 7.5, side * 15.6);
      for (let k = 0; k < 6; k++) {
        add(rock, new THREE.ConeGeometry(1.6, 7, 6), spikeMat, -14 + k * 5.6, 13, 0);
        for (const side of [-1, 1]) add(rock, new THREE.ConeGeometry(1.1, 4.5, 6), spikeMat, -14 + k * 5.6, 7.5, side * 16.6, side * Math.PI / 2);
      }
    }

    // shield dome (fresnel + hex shimmer)
    const shield = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { color: { value: new THREE.Color('#58c8ff') }, strength: { value: 1 }, time: { value: 0 }, hit: { value: 0 } },
      vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP;
        void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); vP = position;
        gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform vec3 color; uniform float strength, time, hit; varying vec3 vN; varying vec3 vV; varying vec3 vP;
        void main(){ float f = pow(1.0 - abs(dot(vN, vV)), 2.4);
          vec2 uv = vec2(atan(vP.z, vP.x) * 6.0, vP.y * 9.0);
          vec2 h = abs(fract(uv + vec2(0.5 * floor(uv.y), 0.0)) - 0.5);
          float hex = smoothstep(0.42, 0.5, max(h.x, h.y));
          float scan = smoothstep(0.97, 1.0, sin(vP.y * 10.0 - time * 3.0));
          float a = (f * 0.95 + 0.05 + hex * (0.12 + hit) + scan * 0.2) * strength;
          gl_FragColor = vec4(color * (0.7 + f + hit * 2.0), a); }`,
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
    const lp = [];
    for (let k = 0; k < 6; k++) {
      const a = k * TAU / 6;
      lp.push(Math.cos(a) * 14, 50, Math.sin(a) * 14, 0, 14, 0);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    chute.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0xdddddd })));
    chute.visible = false;
    root.add(chute);

    // wreck: burnt hull, turret blown off and lying beside it, bent barrel
    const wreck = new THREE.Group();
    const wmat = new THREE.MeshStandardMaterial({ color: 0x1d1f24, roughness: 0.95, metalness: 0.4, map: this._panelTexture() });
    const ember = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff6a1a').multiplyScalar(2) });
    add(wreck, trackGeo, wmat, 0, -1, 10.4, 0.05, 0, 0.04);
    add(wreck, trackGeo, wmat, 0, -1.5, -10.4, -0.06, 0, -0.02);
    add(wreck, hullGeo, wmat, 0, 2.6, 0, 0.04, 0, 0.1);
    const wt = add(wreck, tGeo, wmat, -6, 1, 18, 0.5, 1.2, 0.35);
    wt.scale.setScalar(0.95);
    add(wreck, new THREE.CylinderGeometry(1.1, 1.4, 18, 8), wmat, 4, 3, 24, 1.2, 0.4, 0.3);
    add(wreck, new THREE.BoxGeometry(6, 0.4, 6), ember, -4, 9.4, 0, 0, 0, 0, false);
    wreck.visible = false;
    root.add(wreck);

    root.scale.setScalar(s);
    this.scene.add(root);
    return {
      root, body, rock, turret, pivot, barrels, recoilers, shield, mag, chute, wreck, beacon, antenna, paint, rubber,
      skin: tank.skin, smokeAcc: 0, recoil: 0, lastX: tank.x, lastZ: tank.z, lastH: tank.heading, tread: 0, dustAcc: 0, hitFlash: 0, lastShield: 0,
    };
  },

  _flashTexture() {
    if (this._flashTex) return this._flashTex;
    const S = 128;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.2, 'rgba(255,230,160,0.8)');
    grad.addColorStop(1, 'rgba(255,160,40,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, S, S);
    g.globalCompositeOperation = 'lighter';
    g.translate(S / 2, S / 2);
    for (let i = 0; i < 6; i++) {
      g.rotate(TAU / 6);
      const sg = g.createLinearGradient(0, 0, S / 2, 0);
      sg.addColorStop(0, 'rgba(255,240,200,0.9)');
      sg.addColorStop(1, 'rgba(255,200,80,0)');
      g.fillStyle = sg;
      g.beginPath(); g.moveTo(0, -3); g.lineTo(S / 2, 0); g.lineTo(0, 3); g.fill();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    this._flashTex = t;
    return t;
  },

  /** Kick the barrel back, flash the muzzle, rock the hull. */
  _onTankFired(tank) {
    const v = this.tankViews.get(tank);
    if (v) v.recoil = 1;
  },

  _animateTank(t, v, dt) {
    // recoil: barrel slides back fast, returns slowly; hull rocks on its suspension
    if (v.recoil > 0) {
      v.recoil = Math.max(0, v.recoil - dt * 2.2);
      const r = v.recoil;
      const slide = r > 0.85 ? (1 - r) / 0.15 : r / 0.85;
      for (const rc of v.recoilers) {
        rc.rec.position.x = -5 * slide;
        rc.flash.visible = r > 0.86;
        if (rc.flash.visible) {
          const k = 0.8 + Math.random() * 0.5;
          rc.flash.scale.setScalar(k);
          rc.flash.rotation.x = Math.random() * TAU;
        }
      }
      // pitch away from the line of fire
      const rel = Utils.deg2rad(t.azimuth) - t.heading;
      const amp = 0.07 * Math.sin(r * Math.PI) * (t.isBoss ? 0.6 : 1);
      v.rock.rotation.z = -Math.cos(rel) * amp * Math.cos(Utils.deg2rad(t.angle));
      v.rock.rotation.x = Math.sin(rel) * amp;
    } else {
      for (const rc of v.recoilers) { rc.rec.position.x = 0; rc.flash.visible = false; }
      v.rock.rotation.x *= 0.8; v.rock.rotation.z *= 0.8;
    }
    // treads + dust while driving or pivoting
    const moved = Math.hypot(t.x - v.lastX, t.z - v.lastZ);
    const turned = Math.abs(t.heading - v.lastH);
    if (moved > 0.001 || turned > 0.0005) {
      const fwd = (t.x - v.lastX) * Math.cos(t.heading) + (t.z - v.lastZ) * Math.sin(t.heading);
      v.tread += (moved > 0.001 ? Math.sign(fwd) * moved : turned * 10) * 0.12;
      v.rubber.map.offset.x = -v.tread;
      v.dustAcc += (moved + turned * 20) * 0.6;
      const soil = this.game.theme ? this.game.theme.soilTop : '#8a6a4a';
      while (v.dustAcc > 1 && moved < 50) {
        v.dustAcc -= 1;
        for (const sd of [-1, 1]) {
          const bx = -14, bz = sd * 11;
          const c = Math.cos(t.heading), s2 = Math.sin(t.heading);
          FX3D.smokePuff(t.x + bx * c - bz * s2, t.y + 2, t.z + bx * s2 + bz * c, this._dustColor(soil), Utils.rand(6, 12));
        }
      }
    }
    v.lastX = t.x; v.lastZ = t.z; v.lastH = t.heading;
    // antenna whip
    v.antenna.rotation.z = Math.sin(this.time * 3.1 + t.x) * 0.06 + v.recoil * 0.25;
    v.antenna.rotation.x = Math.cos(this.time * 2.3 + t.z) * 0.05;
    // shield impact flare
    if (t.shield) {
      if (t.shield.hp < v.lastShield - 0.5) v.hitFlash = 1;
      v.lastShield = t.shield.hp;
    } else v.lastShield = 0;
    v.hitFlash = Math.max(0, v.hitFlash - dt * 2.5);
  },

  _dustColor(soil) {
    const c = new THREE.Color(soil).lerp(new THREE.Color('#c8b8a0'), 0.45);
    return `rgba(${(c.r * 255) | 0},${(c.g * 255) | 0},${(c.b * 255) | 0},0.35)`;
  },
});

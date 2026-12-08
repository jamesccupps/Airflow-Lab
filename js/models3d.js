// Airflow Lab: what the things you place look like in the 3D view.
//
// Each kind of equipment is put together here from simple solids (boxes, cylinders, rings), so a
// radiator reads as a radiator and a fan as a fan. Nothing here touches the simulation: the size and
// the place of every thing still come from the layout, and a model always fills the same box the
// simulation gives that thing.
//
// A model is drawn inside a box L x H x W centred on its group's origin: +x is the way the thing
// points (the way its air leaves), +y is up, z runs across it. The 3D view places and turns the group.
(function () {
  'use strict';
  const OFF = 0x6b727b;                 // switched-off things are greyed toward this
  const HOT = 0xff5a2a, COLD = 0x2f9bff, RUN = 0x39ff7a;
  const TAU = Math.PI * 2;

  // ---- pictures painted once and shared (a server's front, a perforated door) -------------------
  const shared = {};
  function texture(T, name, w, h, paint) {
    if (shared[name]) return shared[name];
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    paint(c.getContext('2d'), w, h);
    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace; tex.wrapS = tex.wrapT = T.RepeatWrapping; tex.anisotropy = 4;
    tex.userData = { keep: true };       // the 3D view leaves these alone when it clears a layout
    return (shared[name] = tex);
  }
  const serverFront = (T) => texture(T, 'servers', 128, 512, (g, w, h) => {
    g.fillStyle = '#121418'; g.fillRect(0, 0, w, h);
    const rows = 16, rh = h / rows;
    for (let r = 0; r < rows; r++) {
      const y = r * rh;
      g.fillStyle = r % 5 === 4 ? '#1b1e23' : '#2b3038'; g.fillRect(5, y + 2, w - 10, rh - 4);
      g.fillStyle = '#3b424c'; g.fillRect(5, y + 2, w - 10, 2);
      if (r % 5 === 4) continue;                                  // a blank panel
      g.fillStyle = '#0b0c0e';
      for (let i = 0; i < 9; i++) for (let j = 0; j < 3; j++) g.fillRect(30 + i * 8, y + 9 + j * 6, 5, 3);   // air holes
      g.fillStyle = (r * 7) % 3 === 0 ? '#6aa0ff' : '#4dff88'; g.fillRect(12, y + 10, 5, 5);
      g.fillStyle = (r * 5) % 4 === 0 ? '#ffb347' : '#4dff88'; g.fillRect(12, y + 19, 5, 5);
      g.fillStyle = '#596270'; g.fillRect(w - 20, y + 8, 8, rh - 16);
    }
  });
  const perforated = (T) => texture(T, 'holes', 64, 64, (g, w, h) => {
    g.fillStyle = '#7d8693'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#23272e';
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) { g.beginPath(); g.arc(4 + i * 8 + (j % 2) * 4, 4 + j * 8, 2.4, 0, TAU); g.fill(); }
  });

  // ---- what walls and roofs are made of -----------------------------------------------------------
  // Each is a small picture that repeats; tile: the size in metres of one repeat, across and up.
  // 'tint' pictures are shades of grey that take the colour of the material they are put on.
  function rnd(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
  function speckle(g, w, h, n, r, lo, hi, alpha) {
    for (let i = 0; i < n; i++) { const v = Math.round(lo + (hi - lo) * r()); g.fillStyle = 'rgba(' + v + ',' + v + ',' + v + ',' + alpha + ')'; g.fillRect(r() * w, r() * h, 1 + r() * 2, 1 + r() * 2); }
  }
  const SURFACES = {
    // lapped boards: each catches the light at the top and throws a shadow at its lower edge
    siding: { tile: [1.2, 0.6], size: [64, 128], paint(g, w, h) {
      const r = rnd(7), n = 4, bh = h / n;
      for (let i = 0; i < n; i++) {
        const grad = g.createLinearGradient(0, i * bh, 0, (i + 1) * bh);
        grad.addColorStop(0, '#ffffff'); grad.addColorStop(0.8, '#e2e2e2'); grad.addColorStop(0.93, '#9a9a9a'); grad.addColorStop(1, '#6f6f6f');
        g.fillStyle = grad; g.fillRect(0, i * bh, w, bh);
      }
      speckle(g, w, h, 300, r, 120, 255, 0.08);
    } },
    brick: { tile: [0.48, 0.3], size: [128, 80], paint(g, w, h) {
      const r = rnd(11), rows = 4, bh = h / rows, bw = w / 2;
      g.fillStyle = '#b9b2a6'; g.fillRect(0, 0, w, h);
      for (let j = 0; j < rows; j++) for (let i = -1; i < 2; i++) {
        const x = i * bw + (j % 2) * bw / 2, v = r();
        g.fillStyle = 'rgb(' + Math.round(150 + 40 * v) + ',' + Math.round(78 + 24 * v) + ',' + Math.round(60 + 18 * r()) + ')';
        g.fillRect(x + 2, j * bh + 2, bw - 4, bh - 4);
        if (x < 0) g.fillRect(x + w + 2, j * bh + 2, bw - 4, bh - 4);
      }
      speckle(g, w, h, 500, r, 40, 220, 0.1);
    } },
    block: { tile: [0.8, 0.4], size: [128, 64], paint(g, w, h) {
      const r = rnd(5), bh = h / 2, bw = w / 2;
      g.fillStyle = '#8f8d86'; g.fillRect(0, 0, w, h);
      for (let j = 0; j < 2; j++) for (let i = -1; i < 2; i++) {
        const x = i * bw + j * bw / 2, v = Math.round(176 + 26 * r());
        g.fillStyle = 'rgb(' + v + ',' + v + ',' + (v - 8) + ')';
        g.fillRect(x + 1.5, j * bh + 1.5, bw - 3, bh - 3);
        if (x < 0) g.fillRect(x + w + 1.5, j * bh + 1.5, bw - 3, bh - 3);
      }
      speckle(g, w, h, 900, r, 90, 230, 0.12);
    } },
    concrete: { tile: [1.2, 1.2], size: [128, 128], paint(g, w, h) {
      const r = rnd(3);
      g.fillStyle = '#b9bcc0'; g.fillRect(0, 0, w, h);
      speckle(g, w, h, 2600, r, 120, 235, 0.14);
      g.fillStyle = 'rgba(70,74,80,0.35)'; g.fillRect(0, h / 2 - 0.5, w, 1); g.fillRect(0, h - 1, w, 1);      // lines left by the forms
    } },
    wood: { tile: [2.4, 0.6], size: [128, 96], paint(g, w, h) {
      const r = rnd(9), n = 3, bh = h / n;
      for (let i = 0; i < n; i++) {
        const grad = g.createLinearGradient(0, i * bh, 0, (i + 1) * bh);
        grad.addColorStop(0, '#8d6a44'); grad.addColorStop(0.45, '#c79a62'); grad.addColorStop(0.9, '#8a643c'); grad.addColorStop(1, '#4b331c');
        g.fillStyle = grad; g.fillRect(0, i * bh, w, bh);
        for (let q = 0; q < 26; q++) { g.fillStyle = 'rgba(60,38,18,' + (0.08 + 0.14 * r()) + ')'; g.fillRect(r() * w, i * bh + r() * bh, 10 + r() * 50, 1); }
      }
    } },
    stucco: { tile: [1, 1], size: [128, 128], tint: true, paint(g, w, h) {
      const r = rnd(13);
      g.fillStyle = '#f2f2f2'; g.fillRect(0, 0, w, h);
      speckle(g, w, h, 3200, r, 150, 255, 0.2);
    } },
    // roofing: courses of tabs, each a little different, a shadow under every course
    shingle: { tile: [1.0, 0.44], size: [160, 96], tint: true, paint(g, w, h) {
      const r = rnd(17), rows = 2, bh = h / rows, tabs = 5, tw = w / tabs;
      for (let j = 0; j < rows; j++) for (let i = -1; i <= tabs; i++) {
        const x = i * tw + (j % 2) * tw / 2, v = Math.round(190 + 60 * r());
        g.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')'; g.fillRect(x, j * bh, tw - 1, bh);
      }
      for (let j = 0; j < rows; j++) { const grad = g.createLinearGradient(0, j * bh, 0, j * bh + bh * 0.3); grad.addColorStop(0, 'rgba(0,0,0,0.55)'); grad.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = grad; g.fillRect(0, j * bh, w, bh * 0.3); }
      speckle(g, w, h, 1800, r, 60, 255, 0.12);
    } },
  };
  SURFACES.siding.tint = true;
  function surface(T, name) {
    const def = SURFACES[name];
    if (!def) return null;
    const tex = texture(T, 'surface-' + name, def.size[0], def.size[1], def.paint);
    tex.userData.tile = def.tile; tex.userData.tint = !!def.tint;
    return tex;
  }
  // What each wall material looks like from outdoors and from a room: a surface above, or '' for plain paint.
  const WALL_LOOK = {
    insulated: ['siding', ''], stud2x4: ['siding', ''], studEmpty: ['siding', ''], sip: ['siding', ''], icf: ['stucco', ''],
    drywall: ['', ''], brick: ['brick', 'brick'], concrete: ['concrete', 'concrete'], block: ['block', 'block'], wood: ['wood', 'wood'],
  };

  // ---- the kit a model is built with -------------------------------------------------------------
  class Kit {
    constructor(T, g, c) {
      this.T = T; this.g = g; this.c = c;
      this.glow = [];       // materials that take the colour of heating or cooling
      this.run = [];        // little lamps that are lit while the thing is working
      this.spin = [];       // parts that turn
      this.flames = []; this.fire = []; this.mist = [];
    }
    mat(color, rough, metal, extra) {
      const col = new this.T.Color(color);
      if (this.c.off) col.lerp(new this.T.Color(OFF), 0.6);
      return new this.T.MeshStandardMaterial(Object.assign({ color: col, roughness: rough == null ? 0.75 : rough, metalness: metal || 0 }, extra || {}));
    }
    // a material that glows while the thing heats or cools; k: how strongly
    glowing(m, k) { this.glow.push({ m, base: m.color.clone(), k: k == null ? 1 : k }); return m; }
    add(mesh, x, y, z, parent) { mesh.position.set(x || 0, y || 0, z || 0); (parent || this.g).add(mesh); return mesh; }
    box(m, sx, sy, sz, x, y, z, parent) { return this.add(new this.T.Mesh(new this.T.BoxGeometry(sx, sy, sz), m), x, y, z, parent); }
    // a cylinder lying along 'x', 'y' or 'z'; r2: the radius at its far (+) end, when it tapers
    cyl(m, r, len, axis, x, y, z, parent, r2, seg) {
      const mesh = new this.T.Mesh(new this.T.CylinderGeometry(r2 == null ? r : r2, r, len, seg || 20), m);
      if (axis === 'x') mesh.rotation.z = -Math.PI / 2; else if (axis === 'z') mesh.rotation.x = Math.PI / 2;
      return this.add(mesh, x, y, z, parent);
    }
    ball(m, r, x, y, z, parent) { return this.add(new this.T.Mesh(new this.T.SphereGeometry(r, 16, 12), m), x, y, z, parent); }
    // a ring around the 'x', 'y' or 'z' axis
    ring(m, R, tube, axis, x, y, z, parent) {
      const mesh = new this.T.Mesh(new this.T.TorusGeometry(R, tube, 8, 32), m);
      if (axis === 'x') mesh.rotation.y = Math.PI / 2; else if (axis === 'y') mesh.rotation.x = Math.PI / 2;
      return this.add(mesh, x, y, z, parent);
    }
    // a flat picture on the +x or -x face, w across and h tall; rep: how many times the picture repeats across
    face(m, w, h, side, x, y, z, rep) {
      const geo = new this.T.PlaneGeometry(w, h);
      if (rep && rep !== 1) { const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * rep); }
      const mesh = new this.T.Mesh(geo, m);
      mesh.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      return this.add(mesh, x, y, z);
    }
    // a dark opening on the +x (side 1) or -x (side -1) face with slats across it
    grille(dark, slat, side, y, h, w, n, tilt) {
      const x = side * (this.c.L / 2 + 0.003);
      this.box(dark, 0.008, h, w, x, y, 0);
      for (let i = 0; i < n; i++) {
        const s = this.box(slat, 0.028, 0.01, w * 0.98, x + side * 0.012, y - h / 2 + (i + 0.5) * h / n, 0);
        s.rotation.z = -side * (tilt == null ? 0.5 : tilt);
      }
    }
  }

  // A fan's head: guard rings, hub and blades that turn around x.
  function fanHead(k, R, depth, x, y, z, wire, bladeMat, rate) {
    const g = new k.T.Group(); g.position.set(x, y, z); k.g.add(g);
    for (const s of [-1, 1]) k.ring(wire, R, 0.011, 'x', s * depth / 2, 0, 0, g);
    k.ring(wire, R * 0.62, 0.006, 'x', depth / 2, 0, 0, g);
    k.ring(wire, R * 0.3, 0.006, 'x', depth / 2, 0, 0, g);
    for (let i = 0; i < 4; i++) { const sp = k.box(wire, 0.008, 2 * R, 0.008, depth / 2, 0, 0, g); sp.rotation.x = i * Math.PI / 4; }
    for (let i = 0; i < 6; i++) { const a = i * TAU / 6; k.cyl(wire, 0.006, depth, 'x', 0, R * Math.cos(a), R * Math.sin(a), g, null, 6); }
    k.cyl(wire, R * 0.2, depth * 0.55, 'x', -depth * 0.3, 0, 0, g);            // the motor, behind
    const rotor = new k.T.Group(); g.add(rotor);
    k.cyl(wire, R * 0.16, depth * 0.3, 'x', 0.01, 0, 0, rotor);
    for (let i = 0; i < 3; i++) {
      const arm = new k.T.Group(); arm.rotation.x = i * TAU / 3; rotor.add(arm);
      const b = k.box(bladeMat, 0.01, R * 0.74, R * 0.4, 0, R * 0.5, 0, arm); b.rotation.y = 0.5;
    }
    k.spin.push({ obj: rotor, axis: 'x', rate });
    return g;
  }

  const BUILD = {
    // a column radiator: upright fins between two rails, on feet
    heater(k) {
      const { L, H, W } = k.c;
      const body = k.glowing(k.mat(0xece7dc, 0.5, 0.1)), dark = k.mat(0x3a3f47, 0.6, 0.3), acc = k.mat(0xff7a45, 0.5);
      const foot = H * 0.12, fh = H - foot, n = Math.max(4, Math.min(18, Math.round(W / 0.085))), pitch = W / n;
      for (let i = 0; i < n; i++) k.box(body, L * 0.78, fh, pitch * 0.6, 0, foot / 2, -W / 2 + (i + 0.5) * pitch);
      k.cyl(body, L * 0.17, W * 0.99, 'z', 0, H / 2 - fh * 0.09, 0);
      k.cyl(body, L * 0.17, W * 0.99, 'z', 0, -H / 2 + foot + fh * 0.09, 0);
      for (const s of [-1, 1]) k.box(dark, L * 0.95, foot, 0.03, 0, -H / 2 + foot / 2, s * W * 0.38);
      k.cyl(acc, Math.min(0.045, L * 0.24), 0.05, 'z', 0, -H / 2 + foot + fh * 0.09, W / 2 + 0.025);    // its valve
    },
    // a room air conditioner: a white case with a louvred front, on a stand
    cooler(k) {
      const { L, H, W } = k.c;
      const body = k.glowing(k.mat(0xeef1f4, 0.5), 0.5), dark = k.mat(0x20242a, 0.7), slat = k.glowing(k.mat(0xc9d6e2, 0.5));
      const acc = k.mat(0x4fb3ff, 0.4), leg = k.mat(0x59616b, 0.6, 0.3);
      k.box(body, L, H, W, 0, 0, 0);
      k.grille(dark, slat, 1, H * 0.14, H * 0.5, W * 0.86, 5);
      k.box(acc, 0.008, H * 0.045, W * 0.86, L / 2 + 0.003, -H * 0.2, 0);
      for (const s of [-1, 1]) k.cyl(dark, 0.022, 0.02, 'x', L / 2 + 0.01, -H * 0.34, s * W * 0.3);
      k.box(dark, L * 0.6, 0.006, W * 0.8, -L * 0.1, H / 2 + 0.002, 0);          // air in at the top
      if (k.c.plan && k.c.floor > 0.05) for (const s of [-1, 1]) for (const f of [-1, 1]) k.box(leg, 0.025, k.c.floor, 0.025, f * L * 0.38, -H / 2 - k.c.floor / 2, s * W * 0.42);
    },
    // a pedestal fan in a floor plan; in a slice (where a fan stands for a row of them) a frame of fans
    fan(k) {
      const { L, H, W, d } = k.c;
      const wire = k.mat(0x8f99a6, 0.4, 0.5), blade = k.mat(0xc3ccd8, 0.4, 0, { transparent: true, opacity: 0.85 }), dark = k.mat(0x30353c, 0.6, 0.3);
      const rate = Math.min(20, 5 + 3 * Math.abs(d.speed || 0)), depth = Math.max(0.1, L * 0.8);
      if (k.c.plan) {
        const R = Math.min(W, H) * 0.47, y = H / 2 - R - 0.01, floorY = -H / 2 - k.c.floor;
        fanHead(k, R, depth, 0, y, 0, wire, blade, rate);
        k.cyl(dark, 0.018, y - floorY, 'y', -depth * 0.45, (y + floorY) / 2, 0);
        k.cyl(dark, R * 0.8, 0.03, 'y', -depth * 0.2, floorY + 0.015, 0, null, R * 0.7, 28);
        k.box(dark, depth * 0.3, 0.05, 0.05, -depth * 0.35, y, 0);
      } else {
        const R = Math.min(H, W) * 0.45, n = Math.max(1, Math.min(4, Math.round(W / (2.2 * R)))), step = W / n;
        for (let i = 0; i < n; i++) fanHead(k, R, depth, 0, 0, -W / 2 + (i + 0.5) * step, wire, blade, rate);
        for (const s of [-1, 1]) { k.box(dark, L * 0.7, 0.03, W, 0, s * (H / 2 - 0.015), 0); k.box(dark, L * 0.7, H, 0.03, 0, 0, s * (W / 2 - 0.015)); }
      }
    },
    // a supply grille: a box with louvres on the side its air leaves, fed from above
    supply(k) {
      const { L, H, W } = k.c;
      const body = k.mat(0xe6ecef, 0.55), dark = k.mat(0x1d2126, 0.7), slat = k.glowing(k.mat(0xdfe8ea, 0.5)), acc = k.mat(0x5fd4c4, 0.5), galv = k.mat(0xb8c0c8, 0.4, 0.55);
      k.box(body, L, H, W, 0, 0, 0);
      k.grille(dark, slat, 1, 0, H * 0.74, W * 0.9, 4, 0.55);
      for (const s of [-1, 1]) k.box(acc, 0.012, H * 0.05, W * 0.94, L / 2 + 0.004, s * H * 0.43, 0);
      if (k.c.plan && k.c.ceil > 0.02) k.box(galv, L * 0.8, k.c.ceil, W * 0.6, 0, H / 2 + k.c.ceil / 2, 0);
    },
    // an exhaust fan: a housing with grilles, and a round duct up and away
    exhaust(k) {
      const { L, H, W } = k.c;
      const body = k.mat(0xd9dde2, 0.5, 0.2), dark = k.mat(0x1d2126, 0.7), slat = k.mat(0xc8ccd2, 0.5, 0.2), acc = k.mat(0xc78bff, 0.5), galv = k.mat(0xb8c0c8, 0.4, 0.55);
      k.box(body, L, H, W, 0, 0, 0);
      k.grille(dark, slat, 1, 0, H * 0.7, W * 0.86, 4, 0.4);
      k.grille(dark, slat, -1, 0, H * 0.7, W * 0.86, 4, 0.4);
      k.box(dark, L * 0.8, 0.008, W * 0.86, 0, -H / 2 - 0.003, 0);
      k.box(acc, L * 1.02, H * 0.06, W * 1.01, 0, H * 0.44, 0);
      if (k.c.plan && k.c.ceil > 0.02) k.cyl(galv, Math.min(L, W) * 0.4, k.c.ceil, 'y', 0, H / 2 + k.c.ceil / 2, 0);
    },
    // something cooking: a range with burners that glow (the floor plan draws the same cooktop); a low one is just the cooktop
    smoke(k) {
      const { L, H, W, d } = k.c;
      const lit = !k.c.off && ((d.power || 0) > 0 || (d.smoke || 0) > 0);
      const body = k.mat(0x2a2f36, 0.5, 0.4), trim = k.mat(0x3a414b, 0.45, 0.4), bar = k.mat(0x9aa2ab, 0.3, 0.7), glass = k.mat(0x14171b, 0.2, 0.3);
      const ring = k.mat(lit ? 0x40180a : 0x566170, 0.5, 0, lit ? { emissive: 0xff5a1e, emissiveIntensity: 1 } : null);
      if (lit) k.fire.push(ring);
      k.box(body, L, H, W, 0, 0, 0);
      // burners along the longer side
      const long = Math.max(L, W), short = Math.min(L, W), n = Math.max(1, Math.min(3, Math.round(long / Math.max(0.3, short)))), r = Math.min(short * 0.34, long / n * 0.4);
      for (let i = 0; i < n; i++) {
        const q = ((i + 0.5) / n - 0.5) * long, x = L >= W ? q : 0, z = L >= W ? 0 : q;
        k.ring(ring, r, Math.max(0.008, r * 0.12), 'y', x, H / 2 + 0.006, z).userData.noShadow = true;
        k.cyl(trim, r * 0.45, 0.006, 'y', x, H / 2 + 0.004, z);
      }
      if (H > 0.5 && k.c.upright) {
        // the oven door, its window and handle, and the knobs
        k.box(trim, 0.02, H * 0.55, W * 0.8, L / 2 + 0.008, -H * 0.12, 0);
        k.box(glass, 0.012, H * 0.3, W * 0.6, L / 2 + 0.02, -H * 0.12, 0);
        k.cyl(bar, 0.012, W * 0.72, 'z', L / 2 + 0.04, H * 0.2, 0);
        for (let i = 0; i < 3; i++) k.cyl(bar, 0.018, 0.02, 'x', L / 2 + 0.01, H * 0.37, (i - 1) * W * 0.25);
      }
    },
    // a server cabinet: equipment fronts on the side the air goes in, a perforated door where it comes out warm
    rack(k) {
      const { L, H, W } = k.c, T = k.T;
      const cab = k.mat(0x3d444e, 0.5, 0.35), bar = k.mat(0x9aa2ab, 0.3, 0.6), acc = k.mat(0x8d97ff, 0.4, 0, k.c.off ? null : { emissive: 0x8d97ff, emissiveIntensity: 0.5 });
      const rep = Math.max(1, Math.round(W / 0.6));
      k.box(cab, L, H, W, 0, 0, 0);
      const front = new T.MeshStandardMaterial({ map: serverFront(T), roughness: 0.6, metalness: 0.2, emissive: k.c.off ? 0x000000 : 0xffffff, emissiveMap: serverFront(T), emissiveIntensity: 0.55 });
      if (k.c.off) front.color.setHex(0x8a8f96);
      k.face(front, W * 0.9, H * 0.93, -1, -L / 2 - 0.004, -H * 0.005, 0, rep);
      const door = k.glowing(new T.MeshStandardMaterial({ map: perforated(T), roughness: 0.6, metalness: 0.3 }), 0.6);
      const dm = k.face(door, W * 0.9, H * 0.93, 1, L / 2 + 0.004, -H * 0.005, 0, 1);
      { const uv = dm.geometry.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * W * 0.9 / 0.2, uv.getY(i) * H * 0.93 / 0.2); }
      k.cyl(bar, 0.012, Math.min(0.3, H * 0.2), 'y', L / 2 + 0.03, 0, W * 0.36);                // the door's handle
      k.box(acc, 0.01, 0.02, W * 0.9, -L / 2 - 0.006, H / 2 - 0.02, 0);
      for (const s of [-1, 1]) for (const f of [-1, 1]) k.box(cab, 0.06, 0.03, 0.06, f * (L / 2 - 0.05), -H / 2 - 0.012, s * (W / 2 - 0.05));
    },
    // the indoor head of a ductless heat pump: a rounded white case high on the wall, air out of a flap underneath
    heatpump(k) {
      const { L, H, W } = k.c;
      const body = k.glowing(k.mat(0xf2f4f6, 0.45), 0.35), dark = k.mat(0x1d2126, 0.7), flap = k.glowing(k.mat(0xe2e7ea, 0.45)), acc = k.mat(0x35c9a5, 0.4);
      const lamp = k.mat(0x2a2f36, 0.4); k.run.push(lamp);
      k.box(body, L * 0.5, H, W, -L * 0.25, 0, 0);
      const nose = k.cyl(body, H / 2, W, 'z', 0, 0, 0, null, null, 28); nose.scale.x = (L * 0.5) / (H / 2);
      k.box(dark, L * 0.42, 0.006, W * 0.9, -L * 0.22, H / 2 + 0.002, 0);                       // air in at the top
      k.box(dark, L * 0.36, 0.012, W * 0.86, L * 0.14, -H / 2 + 0.03, 0);                       // the outlet underneath
      const f = k.box(flap, L * 0.4, 0.008, W * 0.84, L * 0.24, -H / 2 + 0.03, 0); f.rotation.z = k.c.off ? -0.1 : -0.7;
      k.box(acc, 0.006, 0.012, W * 0.4, L * 0.5, 0, 0);
      k.ball(lamp, 0.012, L * 0.47, -H * 0.17, W * 0.38);
    },
    // an air handler: a sheet-metal cabinet, supply opening at the front, filter grille at the back
    ahu(k) {
      const { L, H, W } = k.c;
      const cab = k.mat(0xaab4bf, 0.45, 0.35), panel = k.mat(0xbcc5cf, 0.45, 0.3), dark = k.mat(0x20242a, 0.7), slat = k.glowing(k.mat(0xc4ccd4, 0.45, 0.3));
      const acc = k.mat(0x4aa3df, 0.4), seam = k.mat(0x6c7681, 0.6, 0.3), filt = k.mat(0xf2f5f8, 0.9);
      k.box(seam, L * 0.97, H * 0.06, W * 0.98, 0, -H / 2 + H * 0.03, 0);
      k.box(cab, L, H * 0.94, W, 0, H * 0.03, 0);
      k.box(seam, L * 1.006, 0.01, W * 1.006, 0, H * 0.12, 0);
      k.grille(dark, slat, 1, H * 0.3, H * 0.24, W * 0.7, 4, 0.3);
      k.box(panel, 0.012, H * 0.42, W * 0.84, L / 2 + 0.004, -H * 0.15, 0);
      k.box(seam, 0.03, H * 0.1, 0.02, L / 2 + 0.022, -H * 0.12, W * 0.34);
      k.box(acc, 0.006, H * 0.035, W * 0.16, L / 2 + 0.012, -H * 0.0, -W * 0.3);
      k.grille(dark, k.mat(0x8f99a4, 0.5, 0.3), -1, -H * 0.16, H * 0.42, W * 0.8, 6, 0.3);
      k.box(filt, 0.012, H * 0.03, W * 0.82, -L / 2 - 0.004, H * 0.075, 0);      // the edge of its filter
      k.box(seam, L * 0.32, H * 0.14, 0.04, 0, H * 0.24, W / 2 + 0.02);
    },
    // a ceiling register: a frame with slats you can see through
    register(k) {
      const { L, H, W } = k.c;
      const m = k.glowing(k.mat(0xdfe5ea, 0.5, 0.15));
      for (const s of [-1, 1]) { k.box(m, 0.022, H, W, s * (L / 2 - 0.011), 0, 0); k.box(m, L, H, 0.022, 0, 0, s * (W / 2 - 0.011)); }
      const n = Math.max(3, Math.round((L - 0.04) / 0.035));
      for (let i = 0; i < n; i++) { const b = k.box(m, 0.005, H * 0.85, W - 0.04, -L / 2 + 0.022 + (i + 0.5) * (L - 0.044) / n, 0, 0); b.rotation.z = -0.55; }
    },
    // a baseboard heater: a long low cover with the fins showing at the top and bottom
    baseboard(k) {
      const { L, H, W } = k.c;
      const body = k.glowing(k.mat(0xe9e2d2, 0.55), 0.35), fins = k.glowing(k.mat(0x8a8f96, 0.5, 0.5));
      k.box(body, L * 0.16, H, W, -L * 0.42, 0, 0);
      k.box(fins, L * 0.5, H * 0.84, W * 0.95, -L * 0.06, -H * 0.02, 0);
      k.box(body, L * 0.1, H * 0.56, W, L * 0.24, 0, 0);
      k.box(body, L * 0.7, H * 0.07, W, -L * 0.07, H * 0.465, 0);
      for (const s of [-1, 1]) k.box(body, L * 0.78, H, 0.03, -L * 0.1, 0, s * (W / 2 + 0.01));
    },
    // a duct riser: a round duct from the floor it comes up through to the ceiling, where this storey's ducts run
    riser(k) {
      const { L, W, H } = k.c, r = Math.max(0.06, Math.min(L, W) * 0.4), metal = k.mat(0xb9c4cf, 0.45, 0.55);
      k.cyl(metal, r, H, 'y', 0, 0, 0);
      k.cyl(k.mat(0x8a96a3, 0.5, 0.5), r * 1.12, 0.03, 'y', 0, -H / 2 + 0.02, 0);      // (the collar at the floor)
    },
    // stairs or an open well: a rim round the hole in the floor and a flight of steps down to the storey below
    // (c.drop: how far down that floor is; none on the lowest storey, where it is only the outline)
    well(k) {
      const { L, W } = k.c, drop = k.c.drop || 0, alongX = L >= W, long = alongX ? L : W, short = alongX ? W : L;
      const rim = k.mat(0xe8edf2, 0.7), wood = k.mat(0xb99a72, 0.8), y = 0.03, e = 0.05;
      k.box(rim, L, 0.05, e, 0, y, -W / 2 + e / 2); k.box(rim, L, 0.05, e, 0, y, W / 2 - e / 2);
      k.box(rim, e, 0.05, W, -L / 2 + e / 2, y, 0); k.box(rim, e, 0.05, W, L / 2 - e / 2, y, 0);
      if (!(drop > 0.5)) { k.box(k.mat(0x20262e, 0.9, 0, { transparent: true, opacity: 0.45, depthWrite: false }), L - 2 * e, 0.01, W - 2 * e, 0, 0.01, 0).userData.noShadow = true; return; }
      const n = Math.max(3, Math.round(drop / 0.19)), rise = drop / n, going = (long - 2 * e) / (n - 1);
      for (let i = 0; i < n - 1; i++) {
        const s = -long / 2 + e + going * (i + 0.5), cy = -(i + 1) * rise - rise / 2;
        if (alongX) k.box(wood, going, rise, (short - 2 * e) * 0.96, s, cy, 0); else k.box(wood, (short - 2 * e) * 0.96, rise, going, 0, cy, s);
      }
    },
    // a heated floor: the tubing, laid back and forth
    radiant(k) {
      const { L, H, W } = k.c;
      const sheet = k.mat(0xe58a4a, 0.8, 0, { transparent: true, opacity: 0.22, depthWrite: false });
      k.box(sheet, L, H, W, 0, 0, 0).userData.noShadow = true;
      if (!k.c.plan) return;
      const tube = k.glowing(k.mat(0xd9603a, 0.5)), alongX = L >= W, long = alongX ? L : W, short = alongX ? W : L, r = 0.012, y = H / 2 + r;
      const n = Math.max(2, Math.min(16, Math.round((short - 0.12) / 0.22) + 1)), pitch = (short - 0.12) / (n - 1), run = long - 0.12;
      for (let i = 0; i < n; i++) {
        const s = -short / 2 + 0.06 + i * pitch;
        if (alongX) k.cyl(tube, r, run, 'x', 0, y, s, null, null, 8); else k.cyl(tube, r, run, 'z', s, y, 0, null, null, 8);
        if (i === n - 1) break;
        const e = (i % 2 ? -1 : 1) * run / 2, m = s + pitch / 2;
        if (alongX) k.cyl(tube, r, pitch, 'z', e, y, m, null, null, 8); else k.cyl(tube, r, pitch, 'x', m, y, e, null, null, 8);
      }
    },
    // a wood stove: a cast-iron box on legs, fire behind a window, flue to the ceiling
    stove(k) {
      const { L, H, W, d } = k.c;
      const lit = !k.c.off && (d.power || 0) > 0;
      const iron = k.glowing(k.mat(0x2b2e33, 0.6, 0.5), 0.1), trim = k.mat(0x41464d, 0.5, 0.6), steel = k.mat(0x9aa2ab, 0.3, 0.7);
      const fire = k.mat(lit ? 0x40180a : 0x15161a, 0.4, 0, lit ? { emissive: 0xff6a1e, emissiveIntensity: 1 } : null);
      if (lit) k.fire.push(fire);
      const leg = H * 0.14, bh = H * 0.56, y0 = -H / 2, top = y0 + leg + bh + H * 0.04;
      for (const s of [-1, 1]) for (const f of [-1, 1]) k.box(trim, 0.05, leg, 0.05, f * L * 0.34, y0 + leg / 2, s * W * 0.34);
      k.box(iron, L * 0.84, bh, W * 0.84, 0, y0 + leg + bh / 2, 0);
      k.box(trim, L * 0.94, H * 0.04, W * 0.94, 0, top - H * 0.02, 0);
      k.box(trim, 0.02, bh * 0.74, W * 0.62, L * 0.42 + 0.01, y0 + leg + bh * 0.52, 0);
      k.box(fire, 0.012, bh * 0.46, W * 0.44, L * 0.42 + 0.022, y0 + leg + bh * 0.56, 0);
      k.cyl(steel, 0.011, bh * 0.2, 'y', L * 0.42 + 0.035, y0 + leg + bh * 0.5, W * 0.27);
      k.box(trim, L * 0.12, 0.02, W * 0.7, L * 0.46, y0 + leg + 0.01, 0);
      const up = (H / 2 - top) + (k.c.plan ? k.c.ceil : 0.5);
      k.cyl(iron, Math.min(0.075, L * 0.16), up, 'y', -L * 0.18, top + up / 2, 0);
    },
    // a ceiling fan: a rod down from the ceiling, a motor, five blades that turn, a lamp
    // ---- shops, plants and laboratories ----
    // a make-up air unit: a casing with louvres on both faces, its burner section marked on top
    makeupair(k) {
      const { L, H, W } = k.c, n = Math.max(3, Math.round(H / 0.12));
      const cab = k.mat(0x8794a1, 0.5, 0.35), dark = k.mat(0x20242a, 0.7), slat = k.glowing(k.mat(0xc9d6e2, 0.45, 0.3)), acc = k.mat(0xff8a3d, 0.4);
      k.box(cab, L, H, W, 0, 0, 0);
      k.grille(dark, slat, 1, 0, H * 0.76, W * 0.84, n, 0.4);
      k.grille(dark, k.mat(0x8f99a4, 0.5, 0.3), -1, 0, H * 0.76, W * 0.84, n, 0.6);
      k.box(acc, L * 0.3, 0.02, W * 0.5, 0, H / 2 + 0.01, 0);
    },
    // a unit heater: a casing hung on two rods, louvres in front, its fan behind
    unitheater(k) {
      const { L, H, W } = k.c, up = k.c.plan ? k.c.ceil : 0.3;
      const cab = k.mat(0xc97a48, 0.5, 0.3), dark = k.mat(0x20242a, 0.7), slat = k.glowing(k.mat(0xe7c3a6, 0.45, 0.3)), rod = k.mat(0x59616d, 0.5, 0.5);
      k.box(cab, L, H, W, 0, 0, 0);
      k.grille(dark, slat, 1, 0, H * 0.8, W * 0.84, Math.max(3, Math.round(H / 0.1)), 0.5);
      fanHead(k, Math.min(H, W) * 0.36, 0.08, -L / 2 - 0.05, 0, 0, rod, k.mat(0x8d97a2, 0.4, 0.5), 14);
      if (up > 0.02) for (const s of [-1, 1]) k.cyl(rod, 0.012, up, 'y', 0, H / 2 + up / 2, s * W * 0.3);
    },
    // a machine: a bed, a motor, a wheel that turns, a control cabinet
    process(k) {
      const { L, H, W } = k.c;
      const bed = k.mat(0x6a7079, 0.6, 0.4), motor = k.mat(0xc9a36b, 0.5, 0.3), dark = k.mat(0x30353c, 0.6, 0.3), steel = k.glowing(k.mat(0xaab2bb, 0.35, 0.7), 0.25);
      k.box(bed, L, H * 0.5, W, 0, -H * 0.25, 0);
      k.cyl(motor, H * 0.16, W * 0.4, 'z', -L * 0.2, H * 0.16, -W * 0.18);
      const wheel = k.cyl(steel, Math.min(H * 0.22, L * 0.3), 0.06, 'z', L * 0.18, H * 0.22, W * 0.2, null, null, 24);
      k.spin.push({ obj: wheel, axis: 'y', rate: 3 });
      k.box(dark, L * 0.22, H * 0.42, W * 0.24, -L * 0.32, H * 0.21, W * 0.3);
      k.box(steel, L * 0.5, 0.03, W * 0.3, L * 0.15, H * 0.02, -W * 0.25);
    },
    // a process cooling unit: a tall cabinet, cold air out of a grille near the top, room air in low at the back
    processcool(k) {
      const { L, H, W } = k.c;
      const cab = k.mat(0xdfe8ef, 0.45, 0.25), dark = k.mat(0x20242a, 0.7), slat = k.glowing(k.mat(0xc4ccd4, 0.45, 0.3)), acc = k.mat(0x58b0e6, 0.4), seam = k.mat(0x8795a2, 0.6, 0.3);
      const lamp = k.mat(0x2a2f36, 0.4); k.run.push(lamp);
      k.box(seam, L * 0.97, H * 0.05, W * 0.98, 0, -H / 2 + H * 0.025, 0);
      k.box(cab, L, H * 0.95, W, 0, H * 0.025, 0);
      k.grille(dark, slat, 1, H * 0.29, H * 0.3, W * 0.8, 5, 0.3);
      k.box(acc, 0.006, H * 0.03, W * 0.2, L / 2 + 0.006, H * 0.04, -W * 0.28);
      k.ball(lamp, 0.014, L / 2 + 0.004, H * 0.04, W * 0.34);
      k.grille(dark, k.mat(0x8f99a4, 0.5, 0.3), -1, -H * 0.2, H * 0.42, W * 0.8, 7, 0.3);
    },
    // a fume hood: a cupboard, a bench, the work space behind a glass sash, and its duct up through the roof
    fumehood(k) {
      const { L, H, W, d } = k.c, T = k.T, up = k.c.plan ? k.c.ceil : 0.3;
      const cab = k.mat(0xc3ccd4, 0.5, 0.3), base = k.mat(0xaab4be, 0.6, 0.2), dark = k.mat(0x39424c, 0.8), top = k.mat(0x2b3036, 0.5, 0.2), duct = k.mat(0x9aa5b0, 0.4, 0.6);
      const glass = new T.MeshStandardMaterial({ color: 0xaad7fa, transparent: true, opacity: 0.35, roughness: 0.1, metalness: 0.1 });
      const sash = Math.max(10, Math.min(100, d.sash == null ? 100 : d.sash)) / 100, bench = -H / 2 + H * 0.38, roof = H / 2 - H * 0.12, tall = roof - bench;
      k.box(base, L, H * 0.38, W, 0, -H / 2 + H * 0.19, 0);                                   // the cupboard
      k.box(top, L * 1.02, 0.03, W * 1.01, 0, bench + 0.015, 0);                                // the bench top
      k.box(cab, 0.04, tall, W, -L / 2 + 0.02, bench + tall / 2, 0);                            // the back
      for (const s of [-1, 1]) k.box(cab, L, tall, 0.04, 0, bench + tall / 2, s * (W / 2 - 0.02));     // the sides
      k.box(cab, L, H * 0.12, W, 0, H / 2 - H * 0.06, 0);                                       // the top, with the fan's collar
      k.box(dark, L * 0.9, tall * 0.98, W * 0.9, -L * 0.02, bench + tall / 2, 0).userData.noShadow = true;   // (the dark of the work space)
      const pane = k.box(glass, 0.012, tall * (1 - sash) + 0.02, W * 0.9, L / 2 - 0.02, roof - tall * (1 - sash) / 2, 0); pane.userData.noShadow = true;
      if (up > 0.02) k.cyl(duct, Math.min(0.15, W * 0.12), up, 'y', -L * 0.1, H / 2 + up / 2, 0);
    },
    // a dust collector: the filter house on legs, the cone-shaped hopper under it, the bin, the fan on top
    dustcollector(k) {
      const { L, H, W } = k.c, R = Math.min(L, W) * 0.42;
      const steel = k.mat(0x8a96a2, 0.45, 0.5), dark = k.mat(0x4c545d, 0.6, 0.4), bin = k.mat(0x59626c, 0.6, 0.3), acc = k.mat(0xd9dee3, 0.5, 0.2);
      k.cyl(steel, R, H * 0.5, 'y', 0, H * 0.25, 0, null, null, 28);
      k.cyl(steel, R * 0.22, H * 0.3, 'y', 0, -H * 0.15, 0, null, R, 28);                       // the hopper (narrow at the bottom)
      k.cyl(bin, R * 0.34, H * 0.14, 'y', 0, -H * 0.37, 0);
      for (const a of [0.785, 2.356, 3.927, 5.498]) k.box(dark, 0.05, H * 0.56, 0.05, R * 0.9 * Math.cos(a), -H / 2 + H * 0.28, R * 0.9 * Math.sin(a));
      k.box(acc, 0.02, H * 0.2, W * 0.3, R + 0.01, H * 0.3, 0);                                  // the cleaned air's outlet
      k.cyl(dark, R * 0.3, 0.12, 'y', 0, H * 0.5 + 0.02, 0);
    },
    // an air curtain: a long casing over the door, its slot underneath, and the sheet of air it blows down
    aircurtain(k) {
      const { L, H, W } = k.c, T = k.T, down = k.c.plan ? k.c.floor : 0;
      const cab = k.mat(0xdbe4ea, 0.45, 0.3), dark = k.mat(0x20242a, 0.7);
      k.box(cab, L, H, W, 0, 0, 0);
      k.box(dark, L * 0.4, 0.008, W * 0.94, -L * 0.1, -H / 2 - 0.003, 0);
      if (!k.c.off && down > 0.05) {
        const air = new T.MeshBasicMaterial({ color: 0x78cdf0, transparent: true, opacity: 0.16, depthWrite: false, side: T.DoubleSide });
        const sheet = k.box(air, 0.02, down, W * 0.94, -L * 0.1, -H / 2 - down / 2, 0); sheet.userData.noShadow = true;
      }
    },
    // a VAV box: a sheet-metal casing in the duct, a round collar on each end, its control box on the side
    vav(k) {
      const { L, H, W } = k.c;
      const cab = k.glowing(k.mat(0x8fb0c6, 0.45, 0.45), 0.5), ctl = k.mat(0x3d4a55, 0.6, 0.2), collar = k.mat(0xb8c4ce, 0.35, 0.7);
      k.box(cab, L * 0.8, H * 0.85, W * 0.8, 0, 0, 0);
      for (const s of [-1, 1]) k.cyl(collar, Math.min(H, W) * 0.3, L * 0.14, 'x', s * L * 0.45, 0, 0);
      k.box(ctl, L * 0.4, H * 0.5, 0.08, -L * 0.1, 0, W * 0.4 + 0.04);
    },
    ceilfan(k) {
      const { L, H, W, d } = k.c;
      const metal = k.mat(0x8c8478, 0.4, 0.6), wood = k.mat(0x9c7a50, 0.6), lamp = k.mat(0xfff1d0, 0.4, 0, k.c.off ? null : { emissive: 0xffe2a8, emissiveIntensity: 0.6 });
      const R = Math.min(L, W) / 2, rod = H / 2 + (k.c.plan ? k.c.ceil : 0.25);
      k.cyl(metal, 0.014, rod, 'y', 0, rod / 2, 0);
      k.cyl(metal, 0.06, 0.05, 'y', 0, rod - 0.025, 0, null, 0.03);
      k.cyl(metal, 0.12, Math.max(0.08, H * 0.7), 'y', 0, 0, 0, null, 0.1, 24);
      const lampM = k.ball(lamp, 0.07, 0, -H * 0.45, 0); lampM.scale.y = 0.6;
      const rotor = new k.T.Group(); k.g.add(rotor);
      for (let i = 0; i < 5; i++) {
        const arm = new k.T.Group(); arm.rotation.y = i * TAU / 5; rotor.add(arm);
        k.box(metal, 0.16, 0.01, 0.03, 0.17, 0, 0, arm);
        const b = k.box(wood, R - 0.2, 0.012, Math.min(0.15, R * 0.26), 0.2 + (R - 0.2) / 2, 0, 0, arm); b.rotation.x = 0.2;
      }
      k.spin.push({ obj: rotor, axis: 'y', rate: Math.min(14, 2.5 + 5 * Math.abs(d.speed || 0)) });
    },
    // a dehumidifier: a case on castors with a grille and a water tank you can see into
    dehum(k) {
      const { L, H, W } = k.c;
      const body = k.mat(0xe8ecef, 0.5), dark = k.mat(0x20242a, 0.7), slat = k.mat(0xcdd5db, 0.5), acc = k.mat(0x7fa6c9, 0.5);
      const water = k.mat(0x4f9fe0, 0.2, 0, { transparent: true, opacity: 0.7 }), lamp = k.mat(0x2a2f36, 0.4); k.run.push(lamp);
      const lift = Math.min(0.04, H * 0.08);
      k.box(body, L, H - lift, W, 0, lift / 2, 0);
      for (const s of [-1, 1]) for (const f of [-1, 1]) k.ball(dark, lift * 0.7, f * (L / 2 - 0.04), -H / 2 + lift * 0.6, s * (W / 2 - 0.04));
      k.grille(dark, slat, 1, H * 0.2, H * 0.36, W * 0.8, 5, 0.4);
      k.box(water, 0.012, H * 0.2, W * 0.5, L / 2 + 0.004, -H * 0.24, 0).userData.noShadow = true;
      k.box(acc, L * 1.01, H * 0.03, W * 1.01, 0, -H * 0.04, 0);
      k.box(dark, L * 0.5, 0.006, W * 0.5, L * 0.1, H / 2 + 0.002, 0);
      k.box(dark, L * 0.12, 0.03, W * 0.5, -L * 0.34, H / 2 + 0.014, 0);
      k.ball(lamp, 0.012, L * 0.26, H / 2 + 0.008, W * 0.16);
    },
    // a humidifier: a base, a water tank, and mist from the spout while it works
    humid(k) {
      const { L, H, W } = k.c, T = k.T;
      const body = k.mat(0xeef2f5, 0.5), acc = k.mat(0x7fb9d9, 0.5), water = k.mat(0x9fd4f5, 0.15, 0, { transparent: true, opacity: 0.6 });
      const r = Math.min(L, W) / 2 * 0.85, y0 = -H / 2;
      k.cyl(body, r, H * 0.4, 'y', 0, y0 + H * 0.2, 0, null, r * 0.96, 28);
      k.cyl(water, r * 0.9, H * 0.4, 'y', 0, y0 + H * 0.6, 0, null, r * 0.76, 28).userData.noShadow = true;
      k.cyl(body, r * 0.55, H * 0.12, 'y', 0, y0 + H * 0.86, 0, null, r * 0.4, 24);
      const spout = k.cyl(body, 0.022, 0.07, 'y', r * 0.2, H / 2 - 0.02, 0); spout.rotation.z = -0.5;
      k.cyl(acc, 0.03, 0.012, 'x', r * 0.97, y0 + H * 0.2, 0);
      if (k.c.off) return;
      for (let i = 0; i < 5; i++) {
        const puff = k.ball(new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4, depthWrite: false }), 0.05, r * 0.25, H / 2, 0);
        puff.userData.noShadow = true; puff.visible = false; puff.renderOrder = 4;
        k.mist.push({ mesh: puff, phase: i / 5, x: r * 0.25, y: H / 2 });
      }
    },
    // anything that gives off steady heat, drawn as the commonest one: a refrigerator
    appliance(k) {
      const { L, H, W } = k.c;
      const steel = k.mat(0xcfd5db, 0.35, 0.5), door = k.mat(0xdbe0e5, 0.3, 0.5), dark = k.mat(0x30353c, 0.6, 0.3), bar = k.mat(0x8f98a2, 0.3, 0.7);
      const kick = Math.min(0.06, H * 0.08), low = (H - kick) * 0.62, up = H - kick - low - 0.012;
      k.box(steel, L * 0.94, H, W, -L * 0.03, 0, 0);
      k.box(dark, L * 0.9, kick, W * 0.92, 0, -H / 2 + kick / 2, 0);
      k.box(door, 0.04, low, W * 0.98, L / 2 - 0.02, -H / 2 + kick + low / 2, 0);
      k.box(door, 0.04, up, W * 0.98, L / 2 - 0.02, H / 2 - up / 2, 0);
      k.cyl(bar, 0.012, low * 0.5, 'y', L / 2 + 0.025, -H / 2 + kick + low * 0.68, W * 0.4);
      k.cyl(bar, 0.012, up * 0.6, 'y', L / 2 + 0.025, H / 2 - up * 0.55, W * 0.4);
    },
    // ---- everyday things by name (scene.js, NAMED): each fills the box its name gives it ----
    // a bath fan: a slotted face plate flush in the ceiling, its housing and duct above it
    bathfan(k) {
      const { L, H, W } = k.c;
      const white = k.mat(0xf2f4f6, 0.5), dark = k.mat(0x20242a, 0.7), galv = k.mat(0xb8c0c8, 0.4, 0.55);
      k.box(white, L, 0.02, W, 0, -H / 2 + 0.01, 0);
      for (let i = 0; i < 5; i++) k.box(dark, L * 0.78, 0.006, W * 0.07, 0, -H / 2 - 0.002, (i - 2) * W * 0.16);
      if (k.c.plan) {
        k.box(galv, L * 0.8, 0.17, W * 0.8, 0, H / 2 + 0.085, 0);
        k.cyl(galv, 0.05, 0.45, 'x', L * 0.4 + 0.2, H / 2 + 0.1, 0);
      }
    },
    // a fan set through a wall or in a window: a square sleeve with a grille on each face and the blades between them
    wallfan(k) {
      const { L, H, W, d } = k.c;
      const body = k.mat(0xe6eaee, 0.5), dark = k.mat(0x1d2126, 0.7), slat = k.mat(0xc8ccd2, 0.5, 0.2), blade = k.mat(0x9aa4ae, 0.4, 0.3);
      for (const s of [-1, 1]) { k.box(body, L, 0.03, W, 0, s * (H / 2 - 0.015), 0); k.box(body, L, H, 0.03, 0, 0, s * (W / 2 - 0.015)); }
      k.grille(dark, slat, 1, 0, H * 0.86, W * 0.86, 6, 0.4);
      k.grille(dark, slat, -1, 0, H * 0.86, W * 0.86, 6, 0.4);
      const rotor = new k.T.Group(); k.g.add(rotor);
      const R = Math.min(H, W) * 0.4;
      for (let i = 0; i < 4; i++) { const arm = new k.T.Group(); arm.rotation.x = i * TAU / 4; rotor.add(arm); const b = k.box(blade, 0.01, R * 0.8, R * 0.42, 0, R * 0.5, 0, arm); b.rotation.y = 0.5; }
      k.spin.push({ obj: rotor, axis: 'x', rate: Math.min(18, 6 + 40 * Math.abs(d.thru || 0)) });
    },
    // a dishwasher: a steel front with a handle and a strip of controls, under the counter
    dishwasher(k) {
      const { L, H, W } = k.c;
      const steel = k.glowing(k.mat(0xcfd5db, 0.35, 0.5), 0.1), dark = k.mat(0x2a2f36, 0.5), bar = k.mat(0x8f98a2, 0.3, 0.7), top = k.mat(0x6f6a62, 0.7);
      k.box(steel, L * 0.96, H * 0.96, W, -L * 0.02, -H * 0.02, 0);
      k.box(top, L, H * 0.04, W * 1.02, 0, H / 2 - H * 0.02, 0);
      k.box(dark, 0.012, H * 0.09, W * 0.94, L / 2 - 0.004, H * 0.36, 0);
      k.cyl(bar, 0.012, W * 0.7, 'z', L / 2 + 0.02, H * 0.24, 0);
      k.box(dark, L * 0.9, H * 0.07, W * 0.92, 0, -H / 2 + H * 0.035, 0);
    },
    // a range hood: a steel canopy with a filter and lamps underneath, and a chimney up the wall behind it
    hood(k) {
      const { L, H, W } = k.c;
      const steel = k.mat(0xc9d0d7, 0.3, 0.7), dark = k.mat(0x1d2126, 0.7);
      const lamp = k.mat(0xfff1d0, 0.4, 0, k.c.off ? null : { emissive: 0xffe2a8, emissiveIntensity: 0.6 });
      k.box(steel, L, H * 0.42, W, 0, -H / 2 + H * 0.21, 0);
      k.box(dark, L * 0.86, 0.008, W * 0.9, 0, -H / 2 - 0.003, 0);
      for (const s of [-1, 1]) k.box(lamp, 0.07, 0.006, 0.07, L * 0.3, -H / 2 - 0.007, s * W * 0.3);
      const up = H * 0.58 + (k.c.plan ? k.c.ceil : 0.3);
      k.box(steel, L * 0.45, up, W * 0.36, -L * 0.27, -H / 2 + H * 0.42 + up / 2, 0);
    },
    // a shower: a tray, two glass sides, the pipe and head, and steam while it runs
    shower(k) {
      const { L, H, W } = k.c, T = k.T;
      const tray = k.mat(0xe9edf0, 0.4), chrome = k.mat(0xb9c2cb, 0.2, 0.8);
      const glass = k.mat(0xbfe3f5, 0.1, 0, { transparent: true, opacity: 0.2, depthWrite: false });
      k.box(tray, L, 0.08, W, 0, -H / 2 + 0.04, 0);
      k.box(glass, 0.012, H - 0.1, W, L / 2 - 0.006, 0.04, 0).userData.noShadow = true;
      k.box(glass, L, H - 0.1, 0.012, 0, 0.04, W / 2 - 0.006).userData.noShadow = true;
      k.cyl(chrome, 0.012, H * 0.9, 'y', -L / 2 + 0.05, -H * 0.05, 0);
      k.cyl(chrome, 0.012, 0.26, 'x', -L / 2 + 0.17, H * 0.39, 0);
      k.cyl(chrome, 0.07, 0.02, 'y', -L / 2 + 0.3, H * 0.38, 0);
      if (k.c.off) return;
      for (let i = 0; i < 6; i++) {
        const puff = k.ball(new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false }), 0.1, 0, 0, 0);
        puff.userData.noShadow = true; puff.visible = false; puff.renderOrder = 4;
        k.mist.push({ mesh: puff, phase: i / 6, x: -L * 0.15, y: -H * 0.2 });
      }
    },
    // a portable electric heater: a dark case with a glowing grille, on feet
    spaceheater(k) {
      const { L, H, W } = k.c;
      const body = k.mat(0x2f343b, 0.5, 0.3), grille = k.glowing(k.mat(0x8a8f96, 0.5, 0.5), 1.2), acc = k.mat(0xff7a45, 0.5);
      k.box(body, L, H * 0.9, W, 0, H * 0.05, 0);
      k.box(grille, 0.01, H * 0.6, W * 0.8, L / 2 + 0.004, H * 0.08, 0);
      for (const s of [-1, 1]) k.box(body, L * 1.25, H * 0.1, 0.04, 0, -H / 2 + H * 0.05, s * W * 0.35);
      k.cyl(acc, 0.02, 0.012, 'y', 0, H / 2 + 0.004, W * 0.3);
    },
    // a window air conditioner: a case through the wall, louvres to the room, its coil outdoors
    windowac(k) {
      const { L, H, W } = k.c;
      const body = k.glowing(k.mat(0xeef1f4, 0.5), 0.4), dark = k.mat(0x20242a, 0.7), slat = k.glowing(k.mat(0xc9d6e2, 0.5)), fins = k.mat(0x8a929b, 0.5, 0.5);
      k.box(body, L, H, W, 0, 0, 0);
      k.grille(dark, slat, 1, H * 0.1, H * 0.55, W * 0.86, 5);
      k.box(dark, 0.008, H * 0.12, W * 0.5, L / 2 + 0.003, -H * 0.34, 0);
      k.box(fins, 0.008, H * 0.8, W * 0.9, -L / 2 - 0.003, 0, 0);
    },
    // a clothes dryer: a white box with a round door, a control panel, and its vent pipe out of the back
    dryer(k) {
      const { L, H, W } = k.c;
      const white = k.glowing(k.mat(0xf1f3f5, 0.4), 0.12), dark = k.mat(0x2a2f36, 0.5), glass = k.mat(0x39424d, 0.2, 0.3), bar = k.mat(0x9aa2ab, 0.3, 0.7), galv = k.mat(0xb8c0c8, 0.4, 0.55);
      const r = Math.min(H, W) * 0.3;
      k.box(white, L, H, W, 0, 0, 0);
      k.cyl(bar, r, 0.02, 'x', L / 2 + 0.01, -H * 0.06, 0, null, null, 28);
      k.cyl(glass, r * 0.78, 0.026, 'x', L / 2 + 0.012, -H * 0.06, 0, null, null, 28);
      k.box(dark, 0.012, H * 0.1, W * 0.8, L / 2 + 0.004, H * 0.4, 0);
      k.cyl(galv, 0.05, 0.22, 'x', -L / 2 - 0.1, -H * 0.3, 0);
    },
    // a television: a dark screen that is lit while it is on, on a low stand
    tv(k) {
      const { L, H, W } = k.c;
      const dark = k.mat(0x14171b, 0.3, 0.3), wood = k.mat(0x6f5a44, 0.6);
      const screen = k.mat(0x0c1016, 0.2, 0.1, k.c.off ? null : { emissive: 0x3a6ea8, emissiveIntensity: 0.6 });
      k.box(dark, 0.04, H * 0.86, W, -L * 0.2, H * 0.07, 0);
      k.box(screen, 0.006, H * 0.78, W * 0.96, -L * 0.2 + 0.024, H * 0.07, 0);
      k.box(dark, 0.06, H * 0.12, W * 0.1, -L * 0.2, -H / 2 + H * 0.07, 0);
      k.box(dark, L * 0.8, H * 0.03, W * 0.4, 0, -H / 2 + H * 0.015, 0);
      if (k.c.plan && k.c.floor > 0.05) k.box(wood, Math.max(L, 0.4), k.c.floor, W * 1.05, 0.05, -H / 2 - k.c.floor / 2, 0);
    },
    // a desk with a computer: the tower underneath, a screen and a keyboard on top
    computer(k) {
      const { L, H, W } = k.c;
      const wood = k.mat(0xb08a5a, 0.6), dark = k.mat(0x20242a, 0.5, 0.3);
      const screen = k.mat(0x0c1016, 0.2, 0.1, k.c.off ? null : { emissive: 0x4c86c6, emissiveIntensity: 0.55 });
      const top = -H / 2 + H * 0.63, legs = top + H / 2;
      k.box(wood, L, 0.03, W, 0, top, 0);
      for (const s of [-1, 1]) k.box(wood, L * 0.9, legs, 0.03, 0, -H / 2 + legs / 2, s * (W / 2 - 0.02));
      k.box(dark, L * 0.6, legs * 0.62, 0.18, 0, -H / 2 + legs * 0.31, -W * 0.3);
      k.box(dark, 0.03, H * 0.3, W * 0.45, -L * 0.2, top + 0.05 + H * 0.15, 0);
      k.box(screen, 0.004, H * 0.26, W * 0.42, -L * 0.2 + 0.018, top + 0.05 + H * 0.15, 0);
      k.box(dark, 0.05, 0.06, 0.1, -L * 0.2, top + 0.035, 0);
      k.box(dark, L * 0.22, 0.012, W * 0.36, L * 0.15, top + 0.022, 0);
    },
    // a ceiling light: a rim against the ceiling and a glowing glass bowl
    light(k) {
      const { L, H, W } = k.c;
      const rim = k.mat(0xdfe3e8, 0.4, 0.3), glass = k.mat(0xfff4d6, 0.4, 0, k.c.off ? null : { emissive: 0xffe6a8, emissiveIntensity: 0.9 });
      const r = Math.min(L, W) / 2;
      k.cyl(rim, r, H * 0.3, 'y', 0, H / 2 - H * 0.15, 0, null, null, 28);
      const bowl = k.ball(glass, r * 0.9, 0, H * 0.2, 0); bowl.scale.y = (H * 0.7) / (r * 0.9); bowl.userData.noShadow = true;
    },
    // a tank water heater: the tank on its base, the water pipes on top, a flue to the ceiling
    waterheater(k) {
      const { L, H, W } = k.c;
      const tank = k.glowing(k.mat(0xe4e7ea, 0.45, 0.1), 0.12), dark = k.mat(0x3a414b, 0.5, 0.4), cu = k.mat(0xb87333, 0.35, 0.7), galv = k.mat(0xb8c0c8, 0.4, 0.55);
      const r = Math.min(L, W) / 2 * 0.95, up = k.c.plan ? k.c.ceil : 0.3;
      k.cyl(tank, r, H * 0.9, 'y', 0, -H * 0.03, 0, null, null, 28);
      k.cyl(dark, r * 1.02, H * 0.05, 'y', 0, -H / 2 + H * 0.025, 0, null, null, 28);
      k.box(dark, 0.02, H * 0.12, r * 0.5, r, -H * 0.3, 0);
      for (const s of [-1, 1]) k.cyl(cu, 0.012, H * 0.12, 'y', 0, H / 2 - H * 0.03, s * r * 0.5);
      if (up > 0.02) k.cyl(galv, 0.04, up + H * 0.08, 'y', -r * 0.3, H / 2 + up / 2 - H * 0.04, 0);
    },
    // an open fireplace: brick with a mantel, the fire in its opening, a hearth, the chimney breast above
    fireplace(k) {
      const { L, H, W, d } = k.c;
      const lit = !k.c.off && (d.power || 0) > 0;
      const brick = k.mat(0x8a4b3a, 0.8), stone = k.mat(0xb9b2a6, 0.7), black = k.mat(0x15161a, 0.8);
      const fire = k.mat(lit ? 0x40180a : 0x15161a, 0.4, 0, lit ? { emissive: 0xff6a1e, emissiveIntensity: 1 } : null);
      if (lit) k.fire.push(fire);
      const up = k.c.plan ? k.c.ceil : 0.4;
      k.box(brick, L, H * 0.9, W, 0, -H * 0.05, 0);
      k.box(stone, L * 1.15, H * 0.08, W * 1.06, L * 0.05, H / 2 - H * 0.04, 0);
      k.box(black, 0.02, H * 0.5, W * 0.56, L / 2 + 0.002, -H / 2 + H * 0.27, 0);
      k.box(fire, 0.012, H * 0.22, W * 0.4, L / 2 + 0.012, -H / 2 + H * 0.13, 0);
      k.box(stone, L * 0.7, 0.03, W * 0.8, L / 2 + L * 0.35, -H / 2 + 0.015, 0);
      if (up > 0.02) k.box(brick, L * 0.9, up, W * 0.5, -L * 0.05, H / 2 + up / 2, 0);
    },
  };

  // Build the model of one device into group g. c: { L, H, W, plan, upright, floor, ceil, off, d }.
  function build(T, g, d, c) {
    const k = new Kit(T, g, Object.assign({ d, off: d.on === false }, c));
    // (by the name it goes by; a named thing with no shape of its own takes the shape of its plain kind)
    const S = window.AirScene, look = S.lookOf(d), def = S.DEVICES[look] || {}, fn = BUILD[look] || BUILD[def.like] || BUILD[S.baseOf(look)];
    if (fn) fn(k);
    else k.box(k.mat(0x9aa3ad), c.L, c.H, c.W, 0, 0, 0);
    g.traverse((o) => {
      if (!o.isMesh) return;
      const see = o.material.transparent || o.userData.noShadow;
      o.castShadow = !see; o.receiveShadow = !see && !o.material.isMeshBasicMaterial;
    });
    return k;
  }

  // Every frame: the colour of heating or cooling, turning blades, flames, mist.
  // mode: 'heat', 'cool', 'run' or null; t: seconds of animation; dt: seconds since the last frame.
  const tint = { heat: null, cool: null };
  function animate(k, d, mode, t, dt, playing) {
    const T = k.T;
    if (!tint.heat) { tint.heat = new T.Color(HOT); tint.cool = new T.Color(COLD); }
    const g = mode === 'heat' ? tint.heat : mode === 'cool' ? tint.cool : null, pulse = 0.5 + 0.5 * Math.sin(t * 3);
    for (const e of k.glow) {
      if (g) { e.m.emissive.copy(g).multiplyScalar(e.k * (0.26 + 0.14 * pulse)); e.m.color.copy(e.base).lerp(g, e.k * 0.32); }
      else { e.m.emissive.setHex(0); e.m.color.copy(e.base); }
    }
    for (const m of k.run) m.emissive.setHex(mode ? (mode === 'heat' ? HOT : mode === 'cool' ? COLD : RUN) : 0);
    if (playing && d.on !== false) for (const s of k.spin) s.obj.rotation[s.axis] += s.rate * dt;
    for (const f of k.flames) { f.mesh.scale.y = 0.8 + 0.25 * Math.sin(t * 9 + f.phase * 2.1) + 0.1 * Math.sin(t * 23 + f.phase); f.mesh.scale.x = f.mesh.scale.z = 0.9 + 0.12 * Math.sin(t * 13 + f.phase * 3); }
    for (const m of k.fire) m.emissiveIntensity = 0.85 + 0.2 * Math.sin(t * 8) + 0.1 * Math.sin(t * 21);
    for (const p of k.mist) {
      p.mesh.visible = mode === 'run';
      if (!p.mesh.visible) continue;
      const f = (t * 0.45 + p.phase) % 1;
      p.mesh.position.set(p.x + f * 0.22, p.y + f * 0.4, Math.sin((p.phase + f) * 9) * 0.03);
      p.mesh.scale.setScalar(0.4 + 1.6 * f); p.mesh.material.opacity = 0.45 * (1 - f);
    }
  }

  window.AirModels = { build, animate, surface, WALL_LOOK, kinds: Object.keys(BUILD) };
})();

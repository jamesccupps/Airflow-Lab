// Airflow Lab 3D view: the same layout shown as a building you can look around.
//
// A floor plan becomes rooms with walls standing at ceiling height, windows and doors cut in,
// equipment at its real height and ducts above the ceiling, with the air's colours on the floor.
// A side view becomes the same slice pushed back into the picture by the room depth, so roofs,
// snow and ice read as solid things. Nothing here changes the simulation; it only draws it.
//
// Drawn with three.js (lib/three, MIT licence), loaded as a module by index.html.
(function () {
  'use strict';
  const S = window.AirScene, M = window.AirModels;
  const ACCENT = 0x4cc2ff;
  const DUCT_TONE = { warm: 0xf2a070, cool: 0x7fbcf2, air: 0xc6ced6 };
  const NP = 2600, TRAIL = 7;         // flow streaks: how many, and how many points each keeps

  class View3D {
    constructor(canvas, labels, app) {
      this.canvas = canvas; this.labels = labels; this.lctx = labels.getContext('2d'); this.app = app;
      this.ready = false; this.dirty = true; this.selKey = '';
      this.cssW = 1; this.cssH = 1;
      this.cam = { yaw: -0.6, pitch: 0.85, dist: 20, tx: 0, ty: 0, tz: 0 };
      this.homeFor = '';
      this.t = 0;
      this.drag = null;
      canvas.addEventListener('pointerdown', (e) => this.onDown(e));
      canvas.addEventListener('pointermove', (e) => this.onMove(e));
      canvas.addEventListener('pointerup', (e) => this.onUp(e));
      canvas.addEventListener('pointercancel', () => { this.drag = null; });
      canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.0012)); }, { passive: false });
      canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    // three.js arrives a moment after the page (it is a module): true once it is there.
    init() {
      if (this.ready) return true;
      const T = window.THREE;
      if (!T) return false;
      this.T = T;
      this.gl = new T.WebGLRenderer({ canvas: this.canvas, antialias: true });
      this.gl.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      this.scene = new T.Scene();
      this.scene.background = new T.Color(0x0a0c10);
      this.camera = new T.PerspectiveCamera(32, 1, 0.1, 400);
      this.scene.add(new T.HemisphereLight(0xffffff, 0x3a4656, 2.1));
      const sun = new T.DirectionalLight(0xffffff, 1.9); sun.position.set(-6, 12, 7); this.scene.add(sun); this.scene.add(sun.target);
      // shadows: thrown by the key light, which stands where the sun is when the sun is out
      this.gl.shadowMap.enabled = true; this.gl.shadowMap.type = T.PCFSoftShadowMap;
      sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.025;
      this.sun = sun; this.lightDir = new T.Vector3(-6, 12, 7).normalize();
      this.root = new T.Group(); this.scene.add(this.root);            // the layout: rebuilt when it changes
      this.live = new T.Group(); this.scene.add(this.live);            // things that change every frame
      this.selGroup = new T.Group(); this.scene.add(this.selGroup);
      this.ray = new T.Raycaster();
      // stripes that run along a duct to show its air moving
      const c = document.createElement('canvas'); c.width = 4; c.height = 32;
      const g = c.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, 4, 32); g.fillStyle = '#8c949d'; g.fillRect(0, 0, 4, 11);
      this.stripe = new T.CanvasTexture(c); this.stripe.colorSpace = T.SRGBColorSpace;
      this.ready = true;
      this.resize(this.cssW, this.cssH);
      return true;
    }

    resize(w, h) {
      this.cssW = w; this.cssH = h;
      const dpr = window.devicePixelRatio || 1;
      this.labels.width = Math.max(1, Math.round(w * dpr)); this.labels.height = Math.max(1, Math.round(h * dpr));
      if (!this.ready) return;
      this.gl.setSize(w, h, false);
      this.camera.aspect = w / Math.max(1, h); this.camera.updateProjectionMatrix();
    }

    // ---- where things go ----------------------------------------------------------
    // A point of the flat picture (x, y) and a third measure t: height above the floor in a floor
    // plan, distance back into the picture in a side view.
    P(x, y, t) {
      const T = this.T;
      return this.section ? new T.Vector3(x, this.H - y, -t) : new T.Vector3(x, t, y);
    }
    // Bottom and top (floor plan) or front and back (side view) of a device.
    span(d) {
      const dp = this.depth;
      if (this.section) {
        const mid = dp / 2;
        switch (d.kind) {
          case 'person': return [mid - 0.25, mid + 0.25];
          case 'sensor': return [mid - 0.06, mid + 0.06];
          case 'register': return [mid - 0.3, mid + 0.3];
          case 'smoke': return [mid - 0.4, mid + 0.4];
          default: return [0.2 * dp, 0.8 * dp];
        }
      }
      return S.deviceSpan(d, dp);
    }
    // A box given the way the flat picture gives it: centre, the angle it points, its length
    // along that and width across it, and its span in the third direction.
    box(cx, cy, deg, len, wid, t0, t1, mat, tag, parent) {
      const T = this.T, a = deg * Math.PI / 180;
      const geo = this.section ? new T.BoxGeometry(len, wid, t1 - t0) : new T.BoxGeometry(len, t1 - t0, wid);
      const m = new T.Mesh(geo, mat);
      m.position.copy(this.P(cx, cy, (t0 + t1) / 2));
      if (this.section) m.rotation.z = -a; else m.rotation.y = -a;
      if (tag) m.userData = tag;
      const see = Array.isArray(mat) ? false : mat.transparent;
      m.castShadow = !see; m.receiveShadow = !see;
      (parent || this.root).add(m);
      return m;
    }
    // The looks of one wall: its cut top in the colour the floor plan gives the material, and its two
    // faces: cladding where a face looks outdoors, paint where it looks into a room.
    wallLook(w, m) {
      const T = this.T, base = new T.Color(m.color).multiplyScalar(1.55), look = M.WALL_LOOK[w.mat] || ['', ''];
      const face = (name, outdoors) => {
        const tex = name ? M.surface(T, name) : null;
        if (tex) return new T.MeshLambertMaterial({ map: tex, color: tex.userData.tint ? base.clone().lerp(new T.Color(0xffffff), 0.35) : new T.Color(0xffffff) });
        return this.lam(outdoors ? base : base.clone().lerp(new T.Color(0xdcdad3), 0.62));
      };
      return { top: this.lam(base), out: face(look[0], true), room: face(look[1], false), tile: (name) => { const t = name ? M.surface(T, name) : null; return t ? t.userData.tile : null; }, look };
    }
    // Lay a wall face's pattern at its real size, running on from one piece of the wall to the next.
    // face: 4 = the side facing (-uy, ux) of the wall's direction, 5 = the other, 0 and 1 = its two ends;
    // s0, t0: where the piece starts; len: how long the face is.
    wallUV(geo, face, tile, s0, t0, len, hgt) {
      if (!tile) return;
      const uv = geo.attributes.uv;
      for (let i = face * 4; i < face * 4 + 4; i++) {
        const u = uv.getX(i), v = uv.getY(i);
        uv.setXY(i, (s0 + (face === 5 ? 1 - u : u) * len) / tile[0], (t0 + v * hgt) / tile[1]);
      }
    }
    cyl(p0, p1, r, mat, tag, parent) {
      const T = this.T, dir = p1.clone().sub(p0), L = dir.length();
      if (L < 1e-6) return null;
      const m = new T.Mesh(new T.CylinderGeometry(r, r, L, 20, 1, false), mat);
      m.position.copy(p0).addScaledVector(dir, 0.5);
      m.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), dir.normalize());
      m.castShadow = m.receiveShadow = !mat.transparent;
      if (tag) m.userData = tag;
      (parent || this.root).add(m);
      return m;
    }
    // Where a device's model goes: the middle of its box, which way it is turned, and the box's size
    // the way the model wants it (L the way it points, H up, W across).
    frameOf(d, t0, t1) {
      const T = this.T, a = d.angle * Math.PI / 180, q = new T.Quaternion(), e = new T.Euler();
      if (!this.section) {
        q.setFromEuler(e.set(0, -a, 0));
        return { pos: this.P(d.x, d.y, (t0 + t1) / 2), q, L: d.w, H: t1 - t0, W: d.h, plan: true, upright: true, floor: t0, ceil: Math.max(0, this.depth - t1) };
      }
      const pos = this.P(d.x, d.y, (t0 + t1) / 2);
      if (d.kind === 'ceilfan' || d.kind === 'register') {
        // these blow out of their underside: in a slice, their underside faces the way they point
        q.setFromEuler(e.set(0, 0, Math.PI / 2 - a));
        return { pos, q, L: d.h, H: d.w, W: t1 - t0, plan: false, upright: Math.sin(a) > 0.9, floor: 0, ceil: 0 };
      }
      q.setFromEuler(e.set(0, 0, -a));
      if (Math.cos(a) < -1e-6) q.multiply(new T.Quaternion().setFromEuler(e.set(Math.PI, 0, 0)));     // pointing left: keep its top up
      return { pos, q, L: d.w, H: d.h, W: t1 - t0, plan: false, upright: Math.abs(Math.cos(a)) > 0.9, floor: 0, ceil: 0 };
    }
    // What a device is doing, for its looks: 'heat', 'cool', 'run' (working, neither) or null.
    doing(d) {
      const app = this.app;
      if (d.on === false) return null;
      if (d.kind === 'register') { const lk = app.registerLook(d); return lk === 'warm' ? 'heat' : lk === 'cool' ? 'cool' : null; }
      const st = app.unitState(d);
      if (st) return st === 'idle' ? null : st;
      switch (d.kind) {
        case 'heater': case 'baseboard': case 'stove': case 'smoke': return d.power > 0 ? 'heat' : null;
        case 'cooler': return 'cool';
        case 'supply': { const room = app.state.scene.env.tinit; return d.temp > room + 1.5 ? 'heat' : d.temp < room - 1.5 ? 'cool' : null; }
        case 'dehum': case 'humid': return app.humidWork(d) > 0 ? 'run' : null;
        default: return null;
      }
    }
    lam(color, extra) { return new this.T.MeshLambertMaterial(Object.assign({ color }, extra || {})); }
    // A person: legs, body, arms and head, standing on the floor. In a floor plan they face the way
    // the device points; in a side-view slice they stand in the middle of its depth, facing us.
    figure(d, t0, t1, tag) {
      const T = this.T, sec = this.section;
      let foot, h, sx, sz;                    // where the feet are, how tall, and which way the shoulders run
      if (sec) { foot = new T.Vector3(d.x, this.H - (d.y + d.h / 2), -(t0 + t1) / 2); h = d.h; sx = 1; sz = 0; }
      else { const a = d.angle * Math.PI / 180; foot = this.P(d.x, d.y, t0); h = (t1 - t0) + 0.25; sx = -Math.sin(a); sz = Math.cos(a); }
      const at = (side, up) => new T.Vector3(foot.x + side * sx * h, foot.y + up * h, foot.z + side * sz * h);
      const shirt = this.lam(0x3d7fd0), legs = this.lam(0x2c3e55), skin = this.lam(0xe9b996);
      for (const sd of [-1, 1]) {
        this.cyl(at(sd * 0.06, 0), at(sd * 0.065, 0.49), 0.052 * h, legs, tag);                 // legs
        this.cyl(at(sd * 0.165, 0.775), at(sd * 0.185, 0.47), 0.036 * h, shirt, tag);           // arms
        const hand = new T.Mesh(new T.SphereGeometry(0.04 * h, 10, 8), skin);
        hand.position.copy(at(sd * 0.187, 0.45)); hand.userData = tag; hand.castShadow = true; this.root.add(hand);
      }
      const body = this.cyl(at(0, 0.47), at(0, 0.81), 0.135 * h, shirt, tag);                   // body: wider across the shoulders than front to back
      body.rotation.y = Math.atan2(-sz, sx); body.scale.set(1, 1, 0.55);
      this.cyl(at(0, 0.8), at(0, 0.86), 0.04 * h, skin, tag);                                   // neck
      const head = new T.Mesh(new T.SphereGeometry(0.075 * h, 18, 14), skin);
      head.position.copy(at(0, 0.925)); head.userData = tag; head.castShadow = true; this.root.add(head);
      return body;
    }

    // ---- building the layout ---------------------------------------------------------
    dispose(group) {
      group.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        for (const m of o.material ? [].concat(o.material) : []) {
          if (m.map && m.map !== this.fieldTex && m.map !== this.stripe && !(m.map.userData && m.map.userData.keep)) m.map.dispose();
          m.dispose();
        }
      });
      group.clear();
    }

    rebuild() {
      const T = this.T, app = this.app, scene = app.state.scene, sim = app.state.sim, R2 = app.renderer;
      this.dispose(this.root); this.dispose(this.live);
      if (this.cloud) { this.cloud.dispose(); this.cloud = null; }
      if (this.floor3) { this.floor3.dispose(); this.floor3 = null; }
      this.section = scene.mode === 'section';
      this.W = S.sceneW(scene); this.H = S.sceneH(scene); this.depth = scene.depth;
      const W = this.W, H = this.H, dp = this.depth, sec = this.section;
      this.scene.background = new T.Color(sec ? 0x0c1320 : 0x0a0c10);

      // the air's colours: on the floor (floor plan), or on the back of the slice (side view)
      if (this.fieldTex) this.fieldTex.dispose();
      this.fieldTex = new T.CanvasTexture(R2.field);
      this.fieldTex.colorSpace = T.SRGBColorSpace; this.fieldTex.generateMipmaps = false;
      this.fieldTex.minFilter = T.LinearFilter; this.fieldTex.magFilter = T.LinearFilter;
      const plane = new T.Mesh(new T.PlaneGeometry(W, H), new T.MeshBasicMaterial({ map: this.fieldTex }));
      if (sec) plane.position.set(W / 2, H / 2, -dp);
      else { plane.rotation.x = -Math.PI / 2; plane.position.set(W / 2, 0, H / 2); }
      plane.userData = { type: 'field' };
      this.root.add(plane);
      this.fieldPlane = plane;
      // shadows fall on the air's colours through a clear sheet lying on them, so the colours stay as they are in the light
      const shade = new T.Mesh(new T.PlaneGeometry(W, H), new T.ShadowMaterial({ opacity: 0.3, depthWrite: false }));
      shade.rotation.copy(plane.rotation); shade.position.copy(plane.position);
      if (sec) shade.position.z += 0.004; else shade.position.y += 0.004;
      shade.receiveShadow = true; shade.renderOrder = 1;
      this.root.add(shade); this.shade = shade;
      // the ground around it
      const ground = new T.Mesh(new T.PlaneGeometry(W * 6, sec ? dp * 8 + 30 : H * 6), new T.MeshLambertMaterial({ color: sec ? 0x39452f : 0x0e1218 }));
      ground.rotation.x = -Math.PI / 2;
      ground.position.set(W / 2, -0.012, sec ? -dp / 2 : H / 2);
      ground.receiveShadow = true;
      this.root.add(ground);
      if (sec) {
        // the floor of the slice itself, so the rooms do not float
        const slab = new T.Mesh(new T.PlaneGeometry(W, dp), new T.MeshLambertMaterial({ color: 0x4a4338 }));
        slab.rotation.x = -Math.PI / 2; slab.position.set(W / 2, 0.002, -dp / 2); slab.receiveShadow = true; this.root.add(slab);
      }

      // walls, with their windows, doors and vents
      this.wallLooks = [];
      const glass = new T.MeshLambertMaterial({ color: 0x9fd4ff, transparent: true, opacity: 0.34, depthWrite: false });
      const doorMat = this.lam(0xb07f4e), ventMat = this.lam(0x59636f), frameMat = this.lam(0xe8edf2);
      const spanOf = (o) => S.openingSpan(o, dp);
      for (const w of scene.walls) {
        const L = S.wallLen(w);
        if (L < 1e-6) continue;
        const m = S.MATERIALS[w.mat] || S.MATERIALS.insulated, half = S.rasterHalf(w.t, scene.dx), th = 2 * half;
        const ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L, deg = Math.atan2(uy, ux) * 180 / Math.PI;
        const tag = { type: 'wall', id: w.id };
        // in a floor plan a wall has its two faces and its cut top; a slice shows the wall cut through
        const lk = sec ? null : this.wallLook(w, m), mat = sec ? this.lam(new T.Color(m.color).multiplyScalar(1.55)) : lk.top;
        if (lk) this.wallLooks.push({ tag, mats: [lk.top, lk.out, lk.room], x: (w.x1 + w.x2) / 2, y: (w.y1 + w.y2) / 2, nx: -uy, ny: ux });
        const piece = (s0, s1, t0, t1, material, tg, wid) => {
          if (s1 - s0 < 1e-4 || t1 - t0 < 1e-4) return null;
          const sm = (s0 + s1) / 2, cx = w.x1 + ux * sm, cy = w.y1 + uy * sm;
          if (material !== mat || sec) return this.box(cx, cy, deg, s1 - s0, wid || th, t0, t1, material, tg);
          // which way does each face look? a step off the wall on either side: a room, or outdoors
          // (looked for at a few places along the piece: where another wall meets this one there is no room to find)
          const off = half + 0.6 * scene.dx, side = (sg) => [0.1, 0.3, 0.5, 0.7, 0.9].some((f) => { const s = s0 + (s1 - s0) * f; return app.roomAt(w.x1 + ux * s - sg * uy * off, w.y1 + uy * s + sg * ux * off) >= 0; });
          const inA = side(1), inB = side(-1);
          const fa = inA ? lk.room : lk.out, fb = inB ? lk.room : lk.out;
          // its ends (a corner of the building, or the side of a doorway) look like its outdoor face when it has one
          const outdoors = !inA || !inB, fe = outdoors ? lk.out : lk.room;
          const mesh = this.box(cx, cy, deg, s1 - s0, th, t0, t1, [fe, fe, lk.top, lk.top, fa, fb], tg);
          this.wallUV(mesh.geometry, 4, lk.tile(lk.look[inA ? 1 : 0]), s0, t0, s1 - s0, t1 - t0);
          this.wallUV(mesh.geometry, 5, lk.tile(lk.look[inB ? 1 : 0]), s0, t0, s1 - s0, t1 - t0);
          for (const f of [0, 1]) this.wallUV(mesh.geometry, f, lk.tile(lk.look[outdoors ? 0 : 1]), 0, t0, th, t1 - t0);
          return mesh;
        };
        const ops = scene.openings.filter((o) => o.wall === w.id).sort((a, b) => a.pos - b.pos);
        let s = -half;
        for (const o of ops) {
          const a = o.pos - o.w / 2, b = o.pos + o.w / 2, otag = { type: 'opening', id: o.id };
          piece(s, a, 0, dp, mat, tag);
          s = b;
          if (sec) {
            // seen from the side an opening runs the whole depth of the slice
            if (!o.open) piece(a, b, 0, dp, o.kind === 'door' ? doorMat : o.kind === 'vent' ? ventMat : glass, otag, o.kind === 'window' ? 0.05 : th * 0.5);
            else { piece(a, a + 0.03, 0, dp, frameMat, otag); piece(b - 0.03, b, 0, dp, frameMat, otag); }
            continue;
          }
          const [sill, head] = spanOf(o), doorTop = head, vent0 = sill, vent1 = head;
          if (o.kind === 'door') {
            piece(a, b, 0, sill, mat, tag); piece(a, b, doorTop, dp, mat, tag);
            if (!o.open) {
              piece(a, b, sill, doorTop, doorMat, otag, 0.05);
              const kx = b - 0.09, kz = sill + Math.min(1, (doorTop - sill) * 0.48);
              for (const sd of [-1, 1]) { const knob = new T.Mesh(new T.SphereGeometry(0.035, 12, 10), this.lam(0xd8c27a)); knob.position.copy(this.P(w.x1 + ux * kx - uy * sd * 0.06, w.y1 + uy * kx + ux * sd * 0.06, kz)); knob.userData = otag; this.root.add(knob); }
            } else {
              // standing open on its hinge, as the flat picture draws it
              const lx = a + 0.025, ly = half + o.w / 2;
              this.box(w.x1 + ux * lx - uy * ly, w.y1 + uy * lx + ux * ly, deg + 90, o.w, 0.05, sill, doorTop, doorMat, otag);
            }
          } else if (o.kind === 'vent') {
            piece(a, b, 0, vent0, mat, tag); piece(a, b, vent1, dp, mat, tag);
            if (!o.open) piece(a, b, vent0, vent1, ventMat, otag, th * 0.6);
            else { piece(a, b, vent0, vent0 + 0.04, frameMat, otag); piece(a, b, vent1 - 0.04, vent1, frameMat, otag); }
          } else {
            piece(a, b, 0, sill, mat, tag); piece(a, b, head, dp, mat, tag);
            piece(a, b, sill - 0.03, sill, frameMat, otag, th + 0.06);
            // the frame all round, and the glass or the open hole
            piece(a, b, head, head + 0.03, frameMat, otag, th + 0.06);
            piece(a, a + 0.04, sill, head, frameMat, otag, th + 0.02); piece(b - 0.04, b, sill, head, frameMat, otag, th + 0.02);
            if (!o.open) { piece(a, b, sill, head, glass, otag, 0.04); if (b - a > 1.1) piece((a + b) / 2 - 0.015, (a + b) / 2 + 0.015, sill, head, frameMat, otag, 0.06); }
          }
        }
        piece(s, L + half, 0, dp, mat, tag);
      }

      // equipment and people
      this.devs = [];
      for (const d of scene.devices) {
        const def = S.DEVICES[d.kind]; if (!def) continue;
        const [t0, t1] = this.span(d), tag = { type: 'device', id: d.id };
        if (d.kind === 'sensor') {
          const mesh = new T.Mesh(new T.SphereGeometry(0.09, 16, 12), this.lam(new T.Color(window.AirChart.PALETTE[(d.slot || 0) % 8])));
          mesh.position.copy(this.P(d.x, d.y, (t0 + t1) / 2)); mesh.userData = tag; this.root.add(mesh);
          if (!sec) this.cyl(this.P(d.x, d.y, 0), this.P(d.x, d.y, t0), 0.012, this.lam(0xdfe5ea), tag);
        } else if (d.kind === 'person') {
          this.figure(d, t0, t1, tag);
        } else {
          // the thing itself, as it looks (models3d.js), filling the box the layout gives it
          const f = this.frameOf(d, t0, t1), g = new T.Group();
          g.position.copy(f.pos); g.quaternion.copy(f.q);
          g.userData = { type: 'device', id: d.id, box: [f.L, f.H, f.W] };
          this.root.add(g);
          this.devs.push({ d, kit: M.build(T, g, d, f) });
        }
      }

      // ducts: above the ceiling in a floor plan, in the plane of the slice in a side view
      this.ductMeshes = [];
      const net = sim.ductNet, ducts = scene.ducts || [];
      const lift = (D) => (sec ? dp / 2 : dp + 0.12 + D / 2);
      let top = sec ? 0 : dp;
      for (const k of ducts) {
        const look = app.ductLook(k), D = look.size, tag = { type: 'duct', id: k.id };
        const p0 = this.P(k.x1, k.y1, lift(D)), p1 = this.P(k.x2, k.y2, lift(D));
        const map = this.stripe.clone(); map.wrapT = T.RepeatWrapping; map.repeat.set(1, Math.max(1, S.ductLen(k) / 0.5)); map.needsUpdate = true;
        const mat = new T.MeshLambertMaterial({ color: DUCT_TONE.air, map, transparent: !look.side, opacity: look.side ? 1 : 0.55 });
        const mesh = this.cyl(p0, p1, D / 2, mat, tag);
        if (!mesh) continue;
        if (k.ins && k.ins !== 'none') {
          // the wrap: a dull sleeve you can see the duct through
          this.cyl(p0, p1, D / 2 + 0.035, new T.MeshLambertMaterial({ color: 0xb9a26a, transparent: true, opacity: 0.28, depthWrite: false }), tag);
        }
        this.ductMeshes.push({ k, mesh, map, D });
        if (!sec) top = Math.max(top, dp + 0.12 + D);
        // where a run ends on a register or an air handler, a short drop joins the two
        if (!sec) {
          for (const [x, y] of [[k.x1, k.y1], [k.x2, k.y2]]) {
            for (const dev of scene.devices) {
              if ((dev.kind !== 'register' && dev.kind !== 'ahu') || S.Ducts.inDevice(dev, x, y, 0.6 * scene.dx) == null) continue;
              const [, t1] = this.span(dev);
              this.cyl(this.P(x, y, t1), this.P(x, y, lift(D)), D / 2, this.lam(DUCT_TONE.air), tag);
              break;
            }
          }
        }
      }
      if (net) {
        for (const n of net.nodes) {
          if (n.edges.length < 2) continue;
          let D = 0; for (const e of n.edges) D = Math.max(D, e.D || e.duct.size || 0.2);
          const ball = new T.Mesh(new T.SphereGeometry(D / 2 * 1.08, 18, 12), this.lam(0xaab3bd));
          ball.position.copy(this.P(n.x, n.y, lift(D))); this.root.add(ball);
        }
      }
      this.top = top;

      // where the Side view cuts the building: a frame standing on the dashed line of the plan
      if (!sec) {
        const c = S.cutOf(scene), a = c.dir === 'x' ? [[0, c.at], [W, c.at]] : [[c.at, 0], [c.at, H]];
        const pts = [this.P(a[0][0], a[0][1], 0), this.P(a[1][0], a[1][1], 0), this.P(a[1][0], a[1][1], dp), this.P(a[0][0], a[0][1], dp)];
        const frame = new T.LineLoop(new T.BufferGeometry().setFromPoints(pts), new T.LineDashedMaterial({ color: ACCENT, dashSize: 0.25, gapSize: 0.15, transparent: true, opacity: 0.7 }));
        frame.computeLineDistances();
        this.root.add(frame);
      }
      // the roof, with its snow
      this.roofM = null;
      if (!sec && sim.planRoof && sim.planRoof.cells.length && app.state.roofShow !== 'off') this.buildRoof(sim.planRoof);
      // flow streaks
      { let m = 0; for (const r of sim.rooms || []) m += r.length; this.roomCells = new Int32Array(m); m = 0; for (const r of sim.rooms || []) { this.roomCells.set(r, m); m += r.length; } }
      // the middle of the rooms (walls between it and the eye are the ones in the way)
      this.middle = null;
      if (this.roomCells.length) { let sx = 0, sy = 0; for (const c of this.roomCells) { sx += c % sim.nx + 0.5; sy += ((c / sim.nx) | 0) + 0.5; } this.middle = [sx / this.roomCells.length * sim.dx, sy / this.roomCells.length * sim.dx]; }
      this.px = new Float32Array(NP * TRAIL * 3); this.pl = new Float32Array(NP); this.pt = new Float32Array(NP);
      this.p2 = new Float32Array(NP * 2);
      for (let i = 0; i < NP; i++) this.spawn(i, true);
      const segs = NP * (TRAIL - 1), pos = new Float32Array(segs * 6), colr = new Float32Array(segs * 8);
      for (let i = 0; i < NP; i++) for (let j = 0; j < TRAIL - 1; j++) {
        const o = (i * (TRAIL - 1) + j) * 8, a0 = 0.85 * (1 - j / (TRAIL - 1)), a1 = 0.85 * (1 - (j + 1) / (TRAIL - 1));
        colr[o] = colr[o + 1] = colr[o + 2] = 1; colr[o + 3] = a0; colr[o + 4] = colr[o + 5] = colr[o + 6] = 1; colr[o + 7] = a1;
      }
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(pos, 3));
      geo.setAttribute('color', new T.BufferAttribute(colr, 4));
      this.streaks = new T.LineSegments(geo, new T.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
      this.streaks.frustumCulled = false; this.streaks.renderOrder = 5;
      this.live.add(this.streaks);
      // with 3D air: the air itself, through the rooms (cloud3d.js)
      if (!sec && app.state.sim3 && window.AirCloud) {
        this.cloud = new window.AirCloud.Cloud(T, app.state.sim3, W, H); this.live.add(this.cloud.group);
        // and on the floor: the air at the floor (not the floor plan's slice, which is at a chosen height)
        this.floor3 = new window.AirCloud.Floor(T, app.state.sim3);
        this.fieldPlane.material.map = this.floor3.tex;
      }

      // snow, ice and meltwater on the roof (side view)
      this.snow = null;
      if (sec && sim.roof) {
        const n = sim.nx, mk = (color, opacity) => {
          const im = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), new T.MeshLambertMaterial({ color, transparent: opacity < 1, opacity }), n);
          im.frustumCulled = false; this.live.add(im); return im;
        };
        this.snow = { snow: mk(0xf4f8fc, 1), ice: mk(0xa9dcff, 0.9), water: mk(0x2f8fff, 0.85), m: new T.Matrix4() };
      }
      // the key light's shadow covers the whole layout
      {
        const c = sec ? new T.Vector3(W / 2, H / 2, -dp / 2) : new T.Vector3(W / 2, this.top / 2, H / 2);
        const r = (sec ? Math.hypot(W, H, dp) : Math.hypot(W, H, this.top)) / 2 * 1.05, cam = this.sun.shadow.camera;
        cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r; cam.near = 0.5; cam.far = 4 * r + 10; cam.updateProjectionMatrix();
        this.lightAt = { c, r };
      }
      this.dirty = false; this.selKey = '?';
      const key = scene.mode + '|' + W.toFixed(2) + '|' + H.toFixed(2) + '|' + (!sec && scene.roof && app.state.roofShow !== 'off' ? scene.roof.kind : '');
      if (key !== this.homeFor) { this.homeFor = key; this.home(); }
    }

    // The roof of a floor plan: one small panel for every cell of the plan it covers, at the height
    // the roof model gives, plus the upright end walls of the attic. Snow, ice and meltwater lie
    // on a second sheet just above it, redrawn as they change. "See-through" keeps the rooms in view.
    buildRoof(R) {
      const T = this.T, dp = this.depth, dx = R.dx, nx = R.nx, cells = R.cells, n = cells.length;
      const ghost = this.app.state.roofShow !== 'solid';
      const pos = new Float32Array(n * 12), idx = new Uint32Array(n * 6), base = new Float32Array(n * 4), uvs = new Float32Array(n * 8);
      const shingle = R.flat ? null : M.surface(T, 'shingle'), tile = shingle ? shingle.userData.tile : [1, 1];
      const wallPos = [];
      for (let k = 0; k < n; k++) {
        const c = cells[k], i = c % nx, j = (c / nx) | 0, x0 = i * dx, x1 = x0 + dx, y0 = j * dx, y1 = y0 + dx;
        const z = [R.zAt(c, x0, y0), R.zAt(c, x1, y0), R.zAt(c, x1, y1), R.zAt(c, x0, y1)], o = k * 12;
        const xs = [x0, x1, x1, x0], ys = [y0, y0, y1, y1];
        // shingle courses run level along the slope: across by the distance along the eave, up by the distance up the slope
        const gx = R.gx[c], gy = R.gy[c], gl = Math.hypot(gx, gy);
        for (let q = 0; q < 4; q++) {
          pos[o + 3 * q] = xs[q]; pos[o + 3 * q + 1] = dp + z[q]; pos[o + 3 * q + 2] = ys[q]; base[k * 4 + q] = dp + z[q];
          uvs[k * 8 + 2 * q] = (gl > 1e-6 ? (-xs[q] * gy + ys[q] * gx) / gl : xs[q]) / tile[0];
          uvs[k * 8 + 2 * q + 1] = (gl > 1e-6 ? z[q] * R.sec[c] / gl : ys[q]) / tile[1];
        }
        idx.set([k * 4, k * 4 + 2, k * 4 + 1, k * 4, k * 4 + 3, k * 4 + 2], k * 6);
        if (R.cover[c] !== 1) continue;
        // the attic's end walls: where the building stops and the roof stands above the ceiling
        const side = (q0, q1, nb) => {
          if (nb >= 0 && R.cover[nb] === 1) return;
          const za = Math.max(0, z[q0]), zb = Math.max(0, z[q1]);
          if (za + zb < 0.02) return;
          wallPos.push(xs[q0], dp, ys[q0], xs[q1], dp, ys[q1], xs[q1], dp + zb, ys[q1], xs[q0], dp, ys[q0], xs[q1], dp + zb, ys[q1], xs[q0], dp + za, ys[q0]);
        };
        side(0, 1, j > 0 ? c - nx : -1); side(1, 2, i < nx - 1 ? c + 1 : -1); side(2, 3, j < R.ny - 1 ? c + nx : -1); side(3, 0, i > 0 ? c - 1 : -1);
      }
      const tag = { type: 'roof', id: 0 };
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setAttribute('uv', new T.BufferAttribute(uvs, 2)); geo.setIndex(new T.BufferAttribute(idx, 1)); geo.computeVertexNormals();
      const mesh = new T.Mesh(geo, new T.MeshLambertMaterial({ color: shingle ? 0x8f7f73 : 0x77695f, map: shingle, side: T.DoubleSide, transparent: ghost, opacity: ghost ? 0.34 : 1, depthWrite: !ghost }));
      mesh.userData = tag; mesh.renderOrder = 2; mesh.castShadow = !ghost; this.root.add(mesh);
      if (wallPos.length) {
        const wg = new T.BufferGeometry();
        wg.setAttribute('position', new T.BufferAttribute(Float32Array.from(wallPos), 3)); wg.computeVertexNormals();
        const wm = new T.Mesh(wg, new T.MeshLambertMaterial({ color: 0xcfc6b4, side: T.DoubleSide, transparent: ghost, opacity: ghost ? 0.3 : 1, depthWrite: !ghost }));
        wm.userData = tag; wm.renderOrder = 2; wm.castShadow = !ghost; this.root.add(wm);
      }
      // the sheet of snow, ice and water: the same panels, lifted by what lies on each
      const sgeo = new T.BufferGeometry();
      sgeo.setAttribute('position', new T.BufferAttribute(new Float32Array(n * 12), 3));
      sgeo.setAttribute('color', new T.BufferAttribute(new Float32Array(n * 12), 3));
      sgeo.setIndex(new T.BufferAttribute(idx.slice(), 1));
      const smesh = new T.Mesh(sgeo, new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide, transparent: ghost, opacity: ghost ? 0.62 : 1, depthWrite: !ghost }));
      smesh.frustumCulled = false; smesh.renderOrder = 3; smesh.visible = false;
      this.live.add(smesh);
      this.roofM = { R, mesh, snow: smesh, base, pos, key: '', at: -1 };
      this.top = Math.max(this.top || 0, dp + Math.max(0, ...R.zones.map((z) => z.height)));
    }
    updateRoof() {
      const m = this.roofM;
      if (!m) return;
      const R = m.R, sim = this.app.state.sim, cells = R.cells, n = cells.length, rhoS = sim.snowDensity;
      // only when something on the roof has changed, and not more than a few times a second
      const key = (R.melted + R.frozen + R.fell + R.rained + R.runoff).toFixed(3) + '|' + R.swe[cells[0]].toFixed(4);
      if (key === m.key || this.t - m.at < 0.25 && m.at >= 0 && m.key) return;
      m.key = key; m.at = this.t;
      const pos = m.snow.geometry.attributes.position.array, col = m.snow.geometry.attributes.color.array, src = m.pos, base = m.base;
      let any = false;
      for (let k = 0; k < n; k++) {
        const c = cells[k], snow = R.swe[c] / rhoS, ice = R.ice[c] / 917, water = R.water[c] / 1000, d = snow + ice + water, o = k * 12;
        if (d < 0.0004) { for (let q = 0; q < 12; q++) pos[o + q] = q % 3 === 1 ? -60 : 0; continue; }
        any = true;
        // what shows on top: snow, or else ice, or else water
        const r = snow > 0.002 ? 0.96 : ice > 0.0003 ? 0.62 : 0.2, g = snow > 0.002 ? 0.98 : ice > 0.0003 ? 0.84 : 0.55, b = 1;
        for (let q = 0; q < 4; q++) {
          pos[o + 3 * q] = src[o + 3 * q]; pos[o + 3 * q + 1] = base[k * 4 + q] + d + 0.012; pos[o + 3 * q + 2] = src[o + 3 * q + 2];
          col[o + 3 * q] = r; col[o + 3 * q + 1] = g; col[o + 3 * q + 2] = b;
        }
      }
      m.snow.visible = any;
      if (any) { m.snow.geometry.attributes.position.needsUpdate = true; m.snow.geometry.attributes.color.needsUpdate = true; m.snow.geometry.computeVertexNormals(); }
    }

    // ---- camera -----------------------------------------------------------------------
    // Look at the whole building from a little above and to one side.
    home() {
      const c = this.cam, scene = this.app.state.scene;
      // what there is to look at: the walls and things, or the whole field while it is empty
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const add = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
      for (const w of scene.walls) { add(w.x1, w.y1); add(w.x2, w.y2); }
      for (const d of scene.devices) add(d.x, d.y);
      for (const k of scene.ducts || []) { add(k.x1, k.y1); add(k.x2, k.y2); }
      if (!(x1 > x0)) { x0 = 0; y0 = 0; x1 = this.W; y1 = this.H; }
      // a roof stands above the walls and reaches past them: leave room for it
      const R = !this.section && this.app.state.sim ? this.app.state.sim.planRoof : null, roofOn = R && R.cells.length && this.app.state.roofShow !== 'off';
      const rise = roofOn ? Math.max(R.heel, ...R.zones.map((z) => z.height)) : 0;
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, r = Math.hypot(x1 - x0, y1 - y0) / 2 + 0.8 + (roofOn ? R.overM + 0.35 * rise : 0);
      const vf = this.camera ? this.camera.fov * Math.PI / 180 : 0.56, hf = 2 * Math.atan(Math.tan(vf / 2) * this.cssW / Math.max(1, this.cssH));
      c.dist = Math.max(4, r / Math.sin(Math.min(vf, hf) / 2) * 0.92);
      if (this.section) { c.yaw = -0.42; c.pitch = 0.2; c.tx = cx; c.ty = Math.max(0.5, (this.H - cy) * 0.9); c.tz = -this.depth / 2; }
      else { c.yaw = -0.5; c.pitch = 0.8; c.tx = cx; c.ty = this.depth * 0.3 + 0.4 * rise; c.tz = cy; }
    }
    zoom(f) { this.cam.dist = Math.max(1.5, Math.min(120, this.cam.dist * f)); }
    place() {
      const c = this.cam, cp = Math.cos(c.pitch);
      this.camera.position.set(c.tx + c.dist * cp * Math.sin(c.yaw), c.ty + c.dist * Math.sin(c.pitch), c.tz + c.dist * cp * Math.cos(c.yaw));
      this.camera.lookAt(c.tx, c.ty, c.tz);
    }
    onDown(e) {
      this.canvas.setPointerCapture(e.pointerId);
      this.drag = { x: e.clientX, y: e.clientY, moved: false, pan: e.button !== 0 || e.shiftKey };
    }
    onMove(e) {
      const d = this.drag; if (!d) return;
      const mx = e.clientX - d.x, my = e.clientY - d.y;
      if (!d.moved && Math.abs(mx) + Math.abs(my) < 4) return;
      d.moved = true; d.x = e.clientX; d.y = e.clientY;
      const c = this.cam;
      if (d.pan) {
        // slide the point being looked at, in the plane of the screen
        const k = c.dist * 0.0011, sx = Math.cos(c.yaw), sz = -Math.sin(c.yaw);
        c.tx -= mx * k * sx; c.tz -= mx * k * sz;
        c.ty += my * k * Math.cos(c.pitch);
        c.tx -= my * k * Math.sin(c.pitch) * Math.sin(c.yaw); c.tz -= my * k * Math.sin(c.pitch) * Math.cos(c.yaw);
      } else {
        c.yaw -= mx * 0.006;
        c.pitch = Math.max(0.03, Math.min(1.53, c.pitch + my * 0.006));
      }
    }
    onUp(e) {
      const d = this.drag; this.drag = null;
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
      if (!d || d.moved || e.button !== 0 || !this.ready) return;
      // a plain click: what is under it?
      const r = this.canvas.getBoundingClientRect(), T = this.T;
      this.ray.setFromCamera(new T.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), this.camera);
      // (a model is a group of parts: a hit on a part counts for the thing it belongs to)
      const hits = this.ray.intersectObjects(this.root.children, true).map((h) => { let o = h.object; while (o && !(o.userData && o.userData.type) && o.parent && o.parent !== this.root) o = o.parent; return { point: h.point, object: o || h.object }; });
      const app = this.app, tool = app.state.tool, scene = app.state.scene;
      if (S.DEVICES[tool]) {
        // a device is picked on the left: put it where the click meets the floor (or the back of a slice)
        const f = hits.find((h) => h.object.userData && h.object.userData.type === 'field');
        if (!f) { app.toast('Click on the floor to place it.'); return; }
        if (tool === 'sensor' && !app.canAddSensor()) { app.setTool('select'); return; }
        const dx = scene.dx, sn = (v) => Math.round(Math.round(v / dx) * dx * 1e4) / 1e4;
        const d = S.addDevice(scene, tool, sn(f.point.x), sn(this.section ? this.H - f.point.y : f.point.z), app.state.toolOpts.angle);
        app.commit(); if (tool === 'sensor') app.onSensorPlaced();
        app.setTool('select'); app.select({ type: 'device', id: d.id });
        return;
      }
      if (tool === 'erase') {
        const h = hits.find((q) => q.object.userData && q.object.userData.type && q.object.userData.type !== 'field' && !q.object.userData.ghost);
        if (h) app.removeItem(h.object.userData.type, h.object.userData.id);
        return;
      }
      const through = app.state.roofShow !== 'solid';
      let roofHit = false, glassWall = null;
      for (const h of hits) {
        const u = h.object.userData;
        if (!u || !u.type) continue;
        // a wall that has turned to glass lets the click through to what is behind it
        if (u.ghost) { if (!glassWall) glassWall = u; continue; }
        if (u.type === 'roof' && through) { roofHit = true; continue; }
        // through a see-through roof you reach the rooms and the things in them; a wall behind it gives way to the roof
        if (u.type === 'wall' && roofHit) { app.select({ type: 'roof', id: 0 }); return; }
        if (u.type === 'field') {
          const x = h.point.x, y = this.section ? this.H - h.point.y : h.point.z;
          app.select(app.roomAt(x, y) >= 0 ? { type: 'room', x, y } : roofHit ? { type: 'roof', id: 0 } : null);
        } else app.select({ type: u.type, id: u.id });
        return;
      }
      app.select(roofHit ? { type: 'roof', id: 0 } : glassWall ? { type: glassWall.type, id: glassWall.id } : null);
    }

    // ---- every frame ------------------------------------------------------------------
    spawn(i, anywhere) {
      const sim = this.app.state.sim, dp = this.depth;
      let x = Math.random() * this.W, y = Math.random() * this.H;
      // most streaks start indoors, where there is something to see
      const rc = this.roomCells;
      if (rc && rc.length && Math.random() < 0.72) { const c = rc[(Math.random() * rc.length) | 0]; x = (c % sim.nx + Math.random()) * sim.dx; y = (((c / sim.nx) | 0) + Math.random()) * sim.dx; }
      this.p2[2 * i] = x; this.p2[2 * i + 1] = y;
      this.pt[i] = this.section ? (0.15 + 0.7 * Math.random()) * dp : 0.25 + Math.random() * Math.max(0.3, dp - 0.6);
      this.pl[i] = anywhere ? Math.random() * 6 : 2.5 + Math.random() * 5;
      const p = this.P(x, y, this.pt[i]), o = i * TRAIL * 3;
      for (let j = 0; j < TRAIL; j++) { this.px[o + 3 * j] = p.x; this.px[o + 3 * j + 1] = p.y; this.px[o + 3 * j + 2] = p.z; }
    }
    stepStreaks(dtFrame, dtVis) {
      const s3 = this.section ? null : this.app.state.sim3;
      if (s3) { this.stepStreaks3(s3, dtFrame, dtVis); return; }
      if (this.tinted) { this.tinted = false; const col = this.streaks.geometry.attributes.color; for (let q = 0; q < col.array.length; q += 4) col.array[q] = col.array[q + 1] = col.array[q + 2] = 1; col.needsUpdate = true; }
      const sim = this.app.state.sim, vel = this.vel || (this.vel = [0, 0]), px = this.px;
      this.acc = (this.acc || 0) + dtFrame;
      const shift = this.acc > 0.045;        // every so often each streak drops its oldest point
      if (shift) this.acc = 0;
      for (let i = 0; i < NP; i++) {
        let x = this.p2[2 * i], y = this.p2[2 * i + 1];
        sim.velAt(x, y, vel);
        x += vel[0] * dtVis; y += vel[1] * dtVis;
        this.pl[i] -= dtFrame;
        const c = sim.cellAt(x, y);
        if (this.pl[i] <= 0 || c < 0 || sim.solid[c]) { this.spawn(i, false); continue; }
        this.p2[2 * i] = x; this.p2[2 * i + 1] = y;
        const o = i * TRAIL * 3;
        if (shift) px.copyWithin(o + 3, o, o + 3 * (TRAIL - 1));
        if (this.section) { px[o] = x; px[o + 1] = this.H - y; px[o + 2] = -this.pt[i]; } else { px[o] = x; px[o + 1] = this.pt[i]; px[o + 2] = y; }
      }
      const pos = this.streaks.geometry.attributes.position.array;
      for (let i = 0; i < NP; i++) {
        const o = i * TRAIL * 3;
        for (let j = 0; j < TRAIL - 1; j++) {
          const q = (i * (TRAIL - 1) + j) * 6, a = o + 3 * j;
          pos[q] = px[a]; pos[q + 1] = px[a + 1]; pos[q + 2] = px[a + 2]; pos[q + 3] = px[a + 3]; pos[q + 4] = px[a + 4]; pos[q + 5] = px[a + 5];
        }
      }
      this.streaks.geometry.attributes.position.needsUpdate = true;
    }

    // With 3D air the streaks ride the real flow, up and down as well, in the colour of the air they are in.
    stepStreaks3(s3, dtFrame, dtVis) {
      const vel = this.vel3 || (this.vel3 = [0, 0, 0]), px = this.px, top = s3.nz * s3.h, R2 = this.app.renderer;
      const lut = window.AirRender.LUT.temp, lo = R2.range.temp.lo, kk = 255 / Math.max(0.5, R2.range.temp.hi - lo);
      const col = this.streaks.geometry.attributes.color.array, pos = this.streaks.geometry.attributes.position.array;
      this.acc = (this.acc || 0) + dtFrame;
      const shift = this.acc > 0.045;
      if (shift) this.acc = 0;
      this.tinted = true;
      for (let i = 0; i < NP; i++) {
        let x = this.p2[2 * i], y = this.p2[2 * i + 1], z = this.pt[i];
        s3.velAt(x, y, z, vel);
        x += vel[0] * dtVis; y += vel[1] * dtVis; z += vel[2] * dtVis;
        this.pl[i] -= dtFrame;
        if (this.pl[i] <= 0 || x < 0 || y < 0 || z < 0.02 || x > this.W || y > this.H || z > top - 0.02) {
          this.spawn(i, false);
          this.pt[i] = 0.05 + Math.random() * (top - 0.1);
          const o = i * TRAIL * 3;
          for (let j = 0; j < TRAIL; j++) px[o + 3 * j + 1] = this.pt[i];
          continue;
        }
        this.p2[2 * i] = x; this.p2[2 * i + 1] = y; this.pt[i] = z;
        const o = i * TRAIL * 3;
        if (shift) px.copyWithin(o + 3, o, o + 3 * (TRAIL - 1));
        px[o] = x; px[o + 1] = z; px[o + 2] = y;
        // its colour: the temperature scale, lightened so it shows against the floor
        const c = s3.cellAt(x, y, z);
        let idx = c >= 0 ? (s3.T[c] - lo) * kk : 128;
        idx = idx < 0 ? 0 : idx > 255 ? 255 : idx | 0;
        const v = lut[idx], r = 0.3 + 0.7 * (v & 255) / 255, g = 0.3 + 0.7 * ((v >> 8) & 255) / 255, b = 0.3 + 0.7 * ((v >> 16) & 255) / 255;
        for (let j = 0; j < TRAIL - 1; j++) {
          const q = (i * (TRAIL - 1) + j) * 8, w = (i * (TRAIL - 1) + j) * 6, a = o + 3 * j;
          col[q] = col[q + 4] = r; col[q + 1] = col[q + 5] = g; col[q + 2] = col[q + 6] = b;
          pos[w] = px[a]; pos[w + 1] = px[a + 1]; pos[w + 2] = px[a + 2]; pos[w + 3] = px[a + 3]; pos[w + 4] = px[a + 4]; pos[w + 5] = px[a + 5];
        }
      }
      this.streaks.geometry.attributes.position.needsUpdate = true;
      this.streaks.geometry.attributes.color.needsUpdate = true;
    }

    updateSnow() {
      const sn = this.snow, sim = this.app.state.sim, R = sim.roof;
      if (!sn || !R) return;
      const dx = sim.dx, dp = this.depth, m = sn.m, H = this.H;
      for (let i = 0; i < sim.nx; i++) {
        const on = R.top[i] >= 0;
        const ice = on ? R.ice[i] / 917 : 0, water = on ? R.water[i] / 1000 : 0, snow = on ? R.swe[i] / sim.snowDensity : 0;
        let y = on ? H - R.y[i] : 0;                 // height of the roof surface here
        const put = (im, h) => {
          if (h > 0.0008) { m.makeScale(dx * 1.02, h, dp); m.setPosition((i + 0.5) * dx, y + h / 2, -dp / 2); y += h; } else { m.makeScale(0, 0, 0); m.setPosition(0, -50, 0); }
          im.setMatrixAt(i, m);
        };
        put(sn.ice, ice); put(sn.water, water); put(sn.snow, snow);
      }
      sn.ice.instanceMatrix.needsUpdate = true; sn.water.instanceMatrix.needsUpdate = true; sn.snow.instanceMatrix.needsUpdate = true;
    }

    updateSelection() {
      const app = this.app, sel = app.state.sel, T = this.T;
      const key = sel && sel.type !== 'room' ? sel.type + sel.id : '';
      if (key === this.selKey) return;
      this.selKey = key;
      this.dispose(this.selGroup);
      if (!key) return;
      const mat = new T.LineBasicMaterial({ color: ACCENT });
      this.root.traverse((o) => {
        if (!o.userData || o.userData.type !== sel.type || o.userData.id !== sel.id) return;
        if (o.isGroup && o.userData.box) {
          // a model: one frame around the whole thing
          const b = o.userData.box, e = new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(b[0] + 0.04, b[1] + 0.04, b[2] + 0.04)), mat);
          e.position.copy(o.position); e.quaternion.copy(o.quaternion);
          this.selGroup.add(e);
          return;
        }
        if (!o.isMesh) return;
        const e = new T.LineSegments(new T.EdgesGeometry(o.geometry, 30), mat);
        e.position.copy(o.position); e.quaternion.copy(o.quaternion); e.scale.copy(o.scale).multiplyScalar(1.02);
        this.selGroup.add(e);
      });
    }

    // Looking from the side, the walls between the eye and the rooms are in the way: they turn to
    // glass, the more so the lower the eye is. From above, nothing is in the way and every wall is solid.
    fadeWalls() {
      const list = this.wallLooks || [], mid = this.middle, on = this.app.state.wallsFade !== false && !this.section && mid;
      const p = this.cam.pitch, k = Math.max(0, Math.min(1, (p - 0.52) / 0.16)), low = 0.13 + 0.87 * k * k * (3 - 2 * k);
      const ex = this.camera.position.x, ey = this.camera.position.z;
      for (const wl of list) {
        // is the eye on the other side of this wall from the middle of the rooms?
        const sm = on ? wl.nx * (mid[0] - wl.x) + wl.ny * (mid[1] - wl.y) : 0, se = wl.nx * (ex - wl.x) + wl.ny * (ey - wl.y);
        const between = on && Math.abs(sm) > 0.05 && sm * se < 0, o = between ? low : 1, ghost = o < 0.98;
        if (wl.o === o) continue;
        wl.o = o; wl.tag.ghost = ghost;
        for (const m of wl.mats) { if (m.transparent !== ghost) { m.transparent = ghost; m.depthWrite = !ghost; m.needsUpdate = true; } m.opacity = o; }
      }
    }

    // The key light stands where the sun is while the sun is out (never lower than a morning sun, or
    // every shadow would run right across the floor), and above one corner otherwise.
    placeLight() {
      const T = this.T, wx = this.app.state.sim.weather || {}, v = new T.Vector3(-6, 12, 7).normalize(), on = this.app.state.shadows !== false;
      if (wx.sun > 0) {
        let s = null;
        if (this.section) { const a = (wx.sunAcross == null ? 60 : wx.sunAcross) * Math.PI / 180; if (a > 0 && a < Math.PI) s = new T.Vector3(-Math.cos(a), Math.max(0.45, Math.sin(a)), 0.5); }
        else {
          const az = (wx.sunAz == null ? 180 : wx.sunAz) * Math.PI / 180, el = Math.max(28, wx.sunHeight == null ? 35 : wx.sunHeight) * Math.PI / 180;
          s = new T.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
        }
        if (s) v.lerp(s.normalize(), Math.min(1, wx.sun / 150)).normalize();
      }
      this.lightDir.copy(v);
      const at = this.lightAt;
      if (at) { this.sun.target.position.copy(at.c); this.sun.position.copy(at.c).addScaledVector(v, 2 * at.r + 5); }
      if (this.sun.castShadow !== on) this.sun.castShadow = on;
      if (this.shade) this.shade.visible = on;
    }

    // Draw one frame. dtFrame: real seconds since the last one; dtVis: how far the streaks move.
    frame(dtFrame, dtVis) {
      if (!this.init()) return false;
      const app = this.app, state = app.state, sim = state.sim, T = this.T;
      if (this.dirty || this.builtFor !== sim) { this.rebuild(); this.builtFor = sim; }
      this.t += state.playing ? dtFrame : 0;
      if (this.floor3 && state.sim3) this.floor3.update(app, state.sim3); else this.fieldTex.needsUpdate = true;
      // ducts: colour by what they carry, stripes moving with their air
      for (const m of this.ductMeshes) {
        const look = app.ductLook(m.k);
        m.mesh.material.color.setHex(DUCT_TONE[look.tone] || DUCT_TONE.air);
        if (look.q > 1e-6 && state.playing) m.map.offset.y -= look.dir * Math.max(0.25, Math.min(1.6, look.v * 0.25)) * dtFrame * 2;
      }
      // equipment: a glow while heating or cooling, blades that turn, flames, mist
      for (const m of this.devs) M.animate(m.kit, m.d, this.doing(m.d), this.t, dtFrame, state.playing);
      this.placeLight();
      this.streaks.visible = !!state.particles;
      if (state.particles && state.playing && dtVis > 0) this.stepStreaks(dtFrame, dtVis);
      this.updateSnow();
      this.updateRoof();
      this.updateSelection();
      this.place();
      if (this.cloud) {
        // (pressure is not a thing you would see hanging in the air: it stays on the floor)
        if (state.cloud !== false && state.sim3 && state.layer !== 'pressure') { this.cloud.update(app, state.sim3); this.cloud.aim(this.camera.position, new T.Vector3(this.cam.tx, this.cam.ty, this.cam.tz)); }
        else this.cloud.hide();
      }
      this.fadeWalls();
      this.gl.render(this.scene, this.camera);
      this.drawLabels();
      return true;
    }

    // Names over the picture, placed where their objects are on screen.
    drawLabels() {
      const app = this.app, state = app.state, scene = state.scene, ctx = this.lctx, T = this.T, R2 = app.renderer;
      const dpr = window.devicePixelRatio || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, this.cssW, this.cssH);
      R2.drawWind(ctx, app, 10, 10);
      // say why the air is flat when it is
      if (this.section) R2.label(ctx, 'This layout is a slice drawn from the side: its air is one flat sheet, the same all the way back. For air in real 3D, use a layout drawn from above.', 12, 46, 'left');
      else if (!state.sim3) R2.label(ctx, 'Flat air: one layer, shown on the floor. For air through the whole room, set "Air moves" to "In 3D" under Conditions.', 12, 46, 'left');
      if (!state.labels) return;
      const v = new T.Vector3(), taken = [[0, 0, 260, 40]];
      const at = (p) => { v.copy(p).project(this.camera); return v.z < 1 ? [(v.x + 1) / 2 * this.cssW, (1 - v.y) / 2 * this.cssH] : null; };
      const put = (text, p, bold) => {
        const s = at(p); if (!s) return;
        ctx.font = bold ? '600 12px "Segoe UI", system-ui, sans-serif' : '11px "Segoe UI", system-ui, sans-serif';
        const tw = ctx.measureText(text).width, r = [s[0] - tw / 2 - 5, s[1] - 10, tw + 10, 20];
        if (r[0] < 0 || r[1] < 0 || r[0] + r[2] > this.cssW || r[1] + r[3] > this.cssH) return;
        for (const q of taken) if (r[0] < q[0] + q[2] && r[0] + r[2] > q[0] && r[1] < q[1] + q[3] && r[1] + r[3] > q[1]) return;
        taken.push(r); R2.label(ctx, text, s[0], s[1], 'center', bold);
      };
      for (const r of R2.roomInfo(scene)) put('Room · ' + app.fmt.temp(r.t) + ' · ' + app.fmt.area(r.area), this.section ? this.P(r.x, r.y, this.depth * 0.5) : this.P(r.x, r.y, 0.05), true);
      if (this.roofM) { const R = this.roofM.R; for (let z = 0; z < R.zones.length; z++) put('Attic · ' + app.fmt.temp(R.zoneT[z]), this.P(R.zones[z].x, R.zones[z].y, this.depth + R.zones[z].height * 0.55), true); }
      for (const d of scene.devices) {
        const [t0, t1] = this.span(d);
        put(app.describe(d), this.section ? this.P(d.x, d.y - d.h / 2 - 0.25, (t0 + t1) / 2) : this.P(d.x, d.y, t1 + (d.kind === 'person' ? 0.45 : 0.25)));
      }
      if (state.dims) for (const k of scene.ducts || []) {
        const text = app.ductLabel(k); if (!text || S.ductLen(k) < 1) continue;
        const D = app.ductLook(k).size;
        put(text, this.P((k.x1 + k.x2) / 2, (k.y1 + k.y2) / 2, this.section ? this.depth / 2 : this.depth + 0.3 + D));
      }
    }
  }

  window.AirView3D = { View3D };
})();

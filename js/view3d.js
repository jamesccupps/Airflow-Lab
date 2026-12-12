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
      this.drag = null;         // turning or sliding the view
      this.edit = null;         // moving, turning or lifting a thing
      this.fwd = false;         // a tool of the editor has the pointer
      this.hover = null;        // the thing under the pointer
      canvas.addEventListener('pointerdown', (e) => this.onDown(e));
      canvas.addEventListener('pointermove', (e) => this.onMove(e));
      canvas.addEventListener('pointerup', (e) => this.onUp(e));
      canvas.addEventListener('pointercancel', () => { this.drag = null; this.fwd = false; if (this.edit) { this.edit = null; this.app.editor.endDrag(); } });
      canvas.addEventListener('pointerleave', () => this.onLeave());
      canvas.addEventListener('dblclick', (e) => this.onDbl(e));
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
      this.hoverGroup = new T.Group(); this.scene.add(this.hoverGroup);   // an outline round the thing under the pointer
      this.ghostGroup = new T.Group(); this.scene.add(this.ghostGroup);   // the preview of what a tool is about to make
      this.handles = new T.Group(); this.scene.add(this.handles);         // the turn and lift handles of the thing that is picked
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
      return S.seenSpan(d, this.hAt(d.x, d.y));      // (a rooftop unit is drawn on the roof; the ceiling is its own room's)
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
        return { pos: this.P(d.x, d.y, (t0 + t1) / 2), q, L: d.w, H: t1 - t0, W: d.h, plan: true, upright: true, floor: t0, ceil: Math.max(0, this.hAt(d.x, d.y) - t1) };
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
      if (d.as === 'shower') return 'run';                 // (steam, not a glow)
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
          if (m.alphaMap) m.alphaMap.dispose();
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
      // (depth: the tallest ceiling; hAt: the ceiling height at a point, where rooms have their own; openH: the height an opening's wall gives it)
      this.W = S.sceneW(scene); this.H = S.sceneH(scene); this.depth = S.topHeight(scene, sim);
      this.hAt = (x, y) => S.heightAt(scene, sim, x, y);
      this.openH = (o) => { const w = S.wallById(scene, o.wall); if (!w || !sim.tall) return scene.depth; const run = S.wallProfile(scene, sim, w).find((p) => o.pos >= p.s0 && o.pos <= p.s1); return run ? run.low : scene.depth; };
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
      // a blueprint picture lies on the floor, as in the floor plan
      {
        const b = scene.blueprint, pic = app.blueprint;
        if (!sec && b && b.show && pic && pic.img && pic.id === b.id) {
          const tex = new T.CanvasTexture(b.look === 'light' ? pic.light() : pic.img);
          tex.colorSpace = T.SRGBColorSpace;
          const mat = new T.MeshBasicMaterial({ map: tex, transparent: true, opacity: b.opacity, depthWrite: false });
          if (b.look === 'light') mat.blending = T.AdditiveBlending;
          const sheet = new T.Mesh(new T.PlaneGeometry(b.pw * b.mpp, b.ph * b.mpp), mat);
          sheet.rotation.set(-Math.PI / 2, 0, -b.rot * Math.PI / 180); sheet.position.set(b.cx, 0.002, b.cy);
          sheet.raycast = () => {};      // (pointing goes through it, to the floor)
          this.root.add(sheet);
        }
      }
      // the ground around it
      const ground = new T.Mesh(new T.PlaneGeometry(W * 6, sec ? dp * 8 + 30 : H * 6), new T.MeshLambertMaterial({ color: sec ? 0x39452f : 0x0e1218 }));
      ground.rotation.x = -Math.PI / 2;
      ground.position.set(W / 2, -0.012 + (sec ? 0 : Math.min(0, S.groundLevel(scene))), sec ? -dp / 2 : H / 2);      // (with a crawl space of its own the floor stands above the ground)
      ground.receiveShadow = true;
      this.root.add(ground); this.ground = ground;
      if (sec) {
        // the floor of the slice itself, so the rooms do not float
        const slab = new T.Mesh(new T.PlaneGeometry(W, dp), new T.MeshLambertMaterial({ color: 0x4a4338 }));
        slab.rotation.x = -Math.PI / 2; slab.position.set(W / 2, 0.002, -dp / 2); slab.receiveShadow = true; this.root.add(slab);
      }

      // walls, with their windows, doors and vents
      this.wallLooks = [];
      const glass = new T.MeshLambertMaterial({ color: 0x9fd4ff, transparent: true, opacity: 0.34, depthWrite: false });
      const doorMat = this.lam(0xb07f4e), ventMat = this.lam(0x59636f), frameMat = this.lam(0xe8edf2);
      const doorOf = (o) => (S.doorOf(o).sun ? glass : doorMat);      // (a glass door is drawn as glass)
      const spanOf = (o) => S.openingSpan(o, this.openH(o));
      for (const w0 of scene.walls) {
        // (on the big cells a wall stands where the grid has it: S.rasterLine)
        const w = S.isCoarse(scene) ? Object.assign({}, w0, S.rasterLine(w0, scene.dx)) : w0;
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
        // (the wall stands as high as the taller room beside it: one stretch, or several where the rooms along it differ)
        const runs = sec ? [{ s0: -half, s1: L + half, top: dp }] : S.wallProfile(scene, sim, w);
        const upTo = (s0, s1, t0, material, tg) => { for (const p of runs) piece(Math.max(s0, p.s0), Math.min(s1, p.s1), t0, p.top, material, tg); };
        let s = -half;
        for (const o of ops) {
          const a = o.pos - o.w / 2, b = o.pos + o.w / 2, otag = { type: 'opening', id: o.id };
          upTo(s, a, 0, mat, tag);
          s = b;
          if (sec) {
            // seen from the side an opening runs the whole depth of the slice
            if (!o.open) piece(a, b, 0, dp, o.kind === 'door' ? doorOf(o) : o.kind === 'vent' ? ventMat : glass, otag, o.kind === 'window' ? 0.05 : th * 0.5);
            else { piece(a, a + 0.03, 0, dp, frameMat, otag); piece(b - 0.03, b, 0, dp, frameMat, otag); }
            continue;
          }
          const [sill, head] = spanOf(o), doorTop = head, vent0 = sill, vent1 = head;
          if (o.kind === 'gap') {
            // a way through with nothing in it: the wall below and above, and a thin lining at each side and across the top
            piece(a, b, 0, sill, mat, tag); upTo(a, b, head, mat, tag);
            piece(a, a + 0.03, sill, head, frameMat, otag, th + 0.02); piece(b - 0.03, b, sill, head, frameMat, otag, th + 0.02); piece(a, b, head - 0.03, head, frameMat, otag, th + 0.02);
          } else if (o.kind === 'door') {
            piece(a, b, 0, sill, mat, tag); upTo(a, b, doorTop, mat, tag);
            if (!o.open) {
              piece(a, b, sill, doorTop, doorOf(o), otag, 0.05);
              const kx = b - 0.09, kz = sill + Math.min(1, (doorTop - sill) * 0.48);
              for (const sd of [-1, 1]) { const knob = new T.Mesh(new T.SphereGeometry(0.035, 12, 10), this.lam(0xd8c27a)); knob.position.copy(this.P(w.x1 + ux * kx - uy * sd * 0.06, w.y1 + uy * kx + ux * sd * 0.06, kz)); knob.userData = otag; this.root.add(knob); }
            } else {
              // standing open on its hinge, as the flat picture draws it
              const lx = a + 0.025, ly = half + o.w / 2;
              this.box(w.x1 + ux * lx - uy * ly, w.y1 + uy * lx + ux * ly, deg + 90, o.w, 0.05, sill, doorTop, doorOf(o), otag);
            }
          } else if (o.kind === 'vent') {
            piece(a, b, 0, vent0, mat, tag); upTo(a, b, vent1, mat, tag);
            if (!o.open) piece(a, b, vent0, vent1, ventMat, otag, th * 0.6);
            else { piece(a, b, vent0, vent0 + 0.04, frameMat, otag); piece(a, b, vent1 - 0.04, vent1, frameMat, otag); }
          } else {
            piece(a, b, 0, sill, mat, tag); upTo(a, b, head, mat, tag);
            piece(a, b, sill - 0.03, sill, frameMat, otag, th + 0.06);
            // the frame all round, and the glass or the open hole
            piece(a, b, head, head + 0.03, frameMat, otag, th + 0.06);
            piece(a, a + 0.04, sill, head, frameMat, otag, th + 0.02); piece(b - 0.04, b, sill, head, frameMat, otag, th + 0.02);
            if (!o.open) { piece(a, b, sill, head, glass, otag, 0.04); if (b - a > 1.1) piece((a + b) / 2 - 0.015, (a + b) / 2 + 0.015, sill, head, frameMat, otag, 0.06); }
          }
        }
        upTo(s, L + half, 0, mat, tag);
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
          if (d.kind === 'well' && !sec) { const k = S.storeyNow(scene); f.drop = d.on !== false && S.storeyCount(scene) > 1 && k > 0 ? S.storeyPlan(scene, k - 1).depth + S.FLOOR_T : 0; }
          g.position.copy(f.pos); g.quaternion.copy(f.q);
          g.userData = { type: 'device', id: d.id, box: [f.L, f.H, f.W] };
          this.root.add(g);
          this.devs.push({ d, kit: M.build(T, g, d, f) });
        }
      }

      // ducts: above the ceiling in a floor plan, in the plane of the slice in a side view
      this.ductMeshes = [];
      const net = sim.ductNet, ducts = scene.ducts || [];
      // (above the ceiling: in it, in the attic, or outside the heated space; hung under it when it runs in the open)
      const over = new Map(), overOf = (k) => {
        if (!sim.tall || k.x1 == null) return dp;
        let h = over.get(k);
        if (h == null) { h = 0; for (let q = 0; q <= 8; q++) { const x = k.x1 + (k.x2 - k.x1) * q / 8, y = k.y1 + (k.y2 - k.y1) * q / 8; if (app.roomAt(x, y) >= 0) h = Math.max(h, this.hAt(x, y)); } if (!h) h = dp; over.set(k, h); }
        return h;
      };
      this.ductOver = overOf;
      const lift = (D, k) => (sec ? dp / 2 : S.ductHeight(k, overOf(k), D));
      let top = sec ? 0 : dp;
      for (const k of ducts) {
        const look = app.ductLook(k), D = look.size, tag = { type: 'duct', id: k.id };
        const p0 = this.P(k.x1, k.y1, lift(D, k)), p1 = this.P(k.x2, k.y2, lift(D, k));
        const map = this.stripe.clone(); map.wrapT = T.RepeatWrapping; map.repeat.set(1, Math.max(1, S.ductLen(k) / 0.5)); map.needsUpdate = true;
        const mat = new T.MeshLambertMaterial({ color: DUCT_TONE.air, map, transparent: !look.side, opacity: look.side ? 1 : 0.55 });
        const mesh = this.cyl(p0, p1, D / 2, mat, tag);
        if (!mesh) continue;
        if (k.ins && k.ins !== 'none') {
          // the wrap: a dull sleeve you can see the duct through
          this.cyl(p0, p1, D / 2 + 0.035, new T.MeshLambertMaterial({ color: 0xb9a26a, transparent: true, opacity: 0.28, depthWrite: false }), tag);
        }
        this.ductMeshes.push({ k, mesh, map, D });
        if (!sec) top = Math.max(top, overOf(k) + 0.12 + D);
        // where a run ends on a register or an air handler, a short drop joins the two
        if (!sec) {
          for (const [x, y] of [[k.x1, k.y1], [k.x2, k.y2]]) {
            for (const dev of scene.devices) {
              if ((dev.kind !== 'register' && dev.kind !== 'ahu') || S.Ducts.inDevice(dev, x, y, 0.6 * scene.dx) == null) continue;
              const [, t1] = this.span(dev);
              this.cyl(this.P(x, y, t1), this.P(x, y, lift(D, k)), D / 2, this.lam(DUCT_TONE.air), tag);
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
          ball.position.copy(this.P(n.x, n.y, lift(D, n.edges[0].duct))); this.root.add(ball);
        }
      }
      this.top = top;

      // the ceiling over the rooms, as a clear sheet: it shows that there is one, and that the ducts run above it
      // (under a roof that is drawn, the roof says as much, and a second clear sheet would only dim the rooms)
      const roofDrawn = !sec && sim.planRoof && sim.planRoof.cells.length && app.state.roofShow !== 'off';
      if (!sec && !roofDrawn && app.state.ceilingShow !== false && sim.rooms && sim.rooms.length) {
        let n = 0; for (const r of sim.rooms) n += r.length;
        const pos = new Float32Array(n * 12), idx = new Uint32Array(n * 6), dx = sim.dx;
        let q = 0;
        for (let ri = 0; ri < sim.rooms.length; ri++) for (const c of sim.rooms[ri]) {
          const y = (sim.tall ? sim.roomHigh[ri] : dp) + 0.004;
          const x0 = (c % sim.nx) * dx, z0 = ((c / sim.nx) | 0) * dx, o = q * 12;
          pos.set([x0, y, z0, x0 + dx, y, z0, x0 + dx, y, z0 + dx, x0, y, z0 + dx], o);
          idx.set([q * 4, q * 4 + 2, q * 4 + 1, q * 4, q * 4 + 3, q * 4 + 2], q * 6); q++;
        }
        const geo = new T.BufferGeometry();
        geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setIndex(new T.BufferAttribute(idx, 1));
        const ceil = new T.Mesh(geo, new T.MeshBasicMaterial({ color: 0xe6edf5, transparent: true, opacity: 0.1, depthWrite: false, side: T.DoubleSide }));
        ceil.renderOrder = 6; ceil.raycast = () => {};          // (a click goes straight through it)
        this.root.add(ceil);
      }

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
      // the other storeys of the building
      this.buildStoreys();
      if (!sec) this.buildCrawl();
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
      this.dirty = false; this.selKey = '?'; this.hoverKey = '?';
      const key = scene.mode + '|' + W.toFixed(2) + '|' + H.toFixed(2) + '|' + (!sec && scene.roof && app.state.roofShow !== 'off' ? scene.roof.kind : '') + '|' + S.storeyNow(scene) + '/' + S.storeyCount(scene);
      if (key !== this.homeFor) { this.homeFor = key; this.home(); }
    }

    // The roof of a floor plan: one small panel for every cell of the plan it covers, at the height
    // the roof model gives, plus the upright end walls of the attic. Snow, ice and meltwater lie
    // on a second sheet just above it, redrawn as they change. "See-through" keeps the rooms in view.
    // (other: the roof of another storey of the building, { parent, depth, stepped, k }: drawn into its group, with no snow sheet)
    buildRoof(R, other) {
      const T = this.T, dp = other ? other.depth : this.depth, dx = R.dx, nx = R.nx, cells = R.cells, n = cells.length;
      const ghost = this.app.state.roofShow !== 'solid', stepped = other ? other.stepped : !!this.app.state.sim.tall, into = other ? other.parent : this.root;
      const pos = new Float32Array(n * 12), idx = new Uint32Array(n * 6), base = new Float32Array(n * 4), uvs = new Float32Array(n * 8);
      const shingle = R.flat ? null : M.surface(T, 'shingle'), tile = shingle ? shingle.userData.tile : [1, 1];
      const wallPos = [];
      for (let k = 0; k < n; k++) {
        const c = cells[k], i = c % nx, j = (c / nx) | 0, x0 = i * dx, x1 = x0 + dx, y0 = j * dx, y1 = y0 + dx;
        const z = [R.zAt(c, x0, y0), R.zAt(c, x1, y0), R.zAt(c, x1, y1), R.zAt(c, x0, y1)], o = k * 12;
        const xs = [x0, x1, x1, x0], ys = [y0, y0, y1, y1];
        const bz = stepped ? R.base[c] : dp, low = stepped ? bz - (R.flat ? 0 : R.drop[c]) : dp;      // (bz: where the roof's heights are counted from here; low: the ceiling under it)
        // shingle courses run level along the slope: across by the distance along the eave, up by the distance up the slope
        const gx = R.gx[c], gy = R.gy[c], gl = Math.hypot(gx, gy);
        for (let q = 0; q < 4; q++) {
          pos[o + 3 * q] = xs[q]; pos[o + 3 * q + 1] = bz + z[q]; pos[o + 3 * q + 2] = ys[q]; base[k * 4 + q] = bz + z[q];
          uvs[k * 8 + 2 * q] = (gl > 1e-6 ? (-xs[q] * gy + ys[q] * gx) / gl : xs[q]) / tile[0];
          uvs[k * 8 + 2 * q + 1] = (gl > 1e-6 ? z[q] * R.sec[c] / gl : ys[q]) / tile[1];
        }
        idx.set([k * 4, k * 4 + 2, k * 4 + 1, k * 4, k * 4 + 3, k * 4 + 2], k * 6);
        if (R.cover[c] !== 1) continue;
        // the attic's end walls: where the building stops and the roof stands above the ceiling
        const side = (q0, q1, nb) => {
          // (the building's end, or under a flat roof the step down to a lower room's roof)
          const step = stepped && R.flat && nb >= 0 && R.cover[nb] && R.base[nb] < bz - 1e-6;
          if (nb >= 0 && R.cover[nb] === 1 && !step) return;
          const za = Math.max(0, z[q0]), zb = Math.max(0, z[q1]), from = step ? R.base[nb] + R.heel : low;
          if (za + zb + (bz - from) < 0.02) return;
          wallPos.push(xs[q0], from, ys[q0], xs[q1], from, ys[q1], xs[q1], bz + zb, ys[q1], xs[q0], from, ys[q0], xs[q1], bz + zb, ys[q1], xs[q0], bz + za, ys[q0]);
        };
        side(0, 1, j > 0 ? c - nx : -1); side(1, 2, i < nx - 1 ? c + 1 : -1); side(2, 3, j < R.ny - 1 ? c + nx : -1); side(3, 0, i > 0 ? c - 1 : -1);
      }
      const tag = other ? { storey: other.k } : { type: 'roof', id: 0 };
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setAttribute('uv', new T.BufferAttribute(uvs, 2)); geo.setIndex(new T.BufferAttribute(idx, 1)); geo.computeVertexNormals();
      const mesh = new T.Mesh(geo, new T.MeshLambertMaterial({ color: shingle ? 0x8f7f73 : 0x77695f, map: shingle, side: T.DoubleSide, transparent: ghost, opacity: ghost ? 0.34 : 1, depthWrite: !ghost }));
      mesh.userData = tag; mesh.renderOrder = 2; mesh.castShadow = !ghost; into.add(mesh);
      if (wallPos.length) {
        const wg = new T.BufferGeometry();
        wg.setAttribute('position', new T.BufferAttribute(Float32Array.from(wallPos), 3)); wg.computeVertexNormals();
        const wm = new T.Mesh(wg, new T.MeshLambertMaterial({ color: 0xcfc6b4, side: T.DoubleSide, transparent: ghost, opacity: ghost ? 0.3 : 1, depthWrite: !ghost }));
        wm.userData = tag; wm.renderOrder = 2; wm.castShadow = !ghost; into.add(wm);
      }
      if (other) return;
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


    // The other storeys of a building of several: their walls, windows and doors, the floor each stands on and the
    // roof over what no storey covers, below and above the storey shown (whose floor stays at height 0). The storeys
    // above it go by the roof's setting: see-through, solid, or not shown. None of it can be clicked.
    // A crawl space of its own: its walls of block under the storey that stands on the ground, from the ground up to
    // that floor, with a vent about every 8 ft where it has vents.
    buildCrawl() {
      const app = this.app, scene = app.state.scene, sim = app.state.sim, K = S.crawlOf(scene);
      if (!K || scene.mode !== 'plan' || !(K.out > 0.02)) return;
      const gk = S.groundStorey(scene), now = S.storeyNow(scene), st = now === gk ? null : S.storeySims(scene, sim)[gk], sm = now === gk ? sim : st && st.sim, cr = sm && sm.crawl;
      if (!cr || !cr.uf) return;
      const { nx, ny, dx } = sm, z0 = (S.storeyCount(scene) > 1 ? S.storeyBase(scene, gk) : 0) - this.base, foot = new Uint8Array(nx * ny), r = Math.max(1, Math.ceil(0.35 / dx));
      // under its rooms and the walls round them
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const c = i + j * nx;
        if (cr.uf[c] > 0) { foot[c] = 1; continue; }
        if (!sm.solid[c]) continue;
        for (let b = Math.max(0, j - r); b <= Math.min(ny - 1, j + r) && !foot[c]; b++) for (let a = Math.max(0, i - r); a <= Math.min(nx - 1, i + r); a++) if (cr.uf[a + b * nx] > 0) { foot[c] = 1; break; }
      }
      const mat = this.lam(0x8b8a80);
      let open = new Map();
      for (let j = 0; j <= ny; j++) {
        const next = new Map();
        if (j < ny) for (let i = 0; i < nx; i++) {
          if (!foot[i + j * nx]) continue;
          let e = i; while (e + 1 < nx && foot[e + 1 + j * nx]) e++;
          const key = i + ':' + e, was = open.get(key);
          if (was) { was.j1 = j; next.set(key, was); open.delete(key); } else next.set(key, { i0: i, i1: e, j0: j, j1: j });
          i = e;
        }
        for (const q of open.values()) this.box((q.i0 + q.i1 + 1) / 2 * dx, (q.j0 + q.j1 + 1) / 2 * dx, 0, (q.i1 - q.i0 + 1) * dx, (q.j1 - q.j0 + 1) * dx, z0 - K.out, z0 - 0.004, mat);
        open = next;
      }
      if (K.per > 0 && cr.rim) {
        const high = Math.min(0.2, 0.6 * K.out), mid = z0 - (K.out - high) / 2 - high / 2, dark = this.lam(K.vents === 'open' ? 0x10141a : 0x4b545e);
        if (high > 0.05) for (const v of cr.rim) this.box(v.x + v.nx * 0.012, v.y + v.ny * 0.012, v.nx ? 90 : 0, 0.4, 0.03, mid - high / 2, mid + high / 2, dark);
      }
    }
    buildStoreys() {
      const T = this.T, app = this.app, scene = app.state.scene, sim = app.state.sim;
      this.base = 0;
      if (this.section || S.storeyCount(scene) < 2) return;
      const sts = S.storeySims(scene, sim), now = S.storeyNow(scene), base0 = sts[now].base, show = app.state.roofShow;
      this.base = base0;
      const gl = S.groundLevel(scene);
      this.ground.position.y = -0.012 - base0 + Math.min(0, gl);
      if (gl > 0) {
        // a basement: the ground lies round the building at its own height, with a pit where the basement stands
        const foot = sts[0].foot, nx = sim.nx, ny = sim.ny, dx = sim.dx, W = S.sceneW(scene), H = S.sceneH(scene);
        let i0 = nx, i1 = -1, j0 = ny, j1 = -1;
        if (foot) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (foot[i + j * nx]) { if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j; }
        const shape = new T.Shape();
        shape.moveTo(-2.5 * W, 2.5 * H); shape.lineTo(3.5 * W, 2.5 * H); shape.lineTo(3.5 * W, -3.5 * H); shape.lineTo(-2.5 * W, -3.5 * H); shape.closePath();
        if (i1 >= i0 && j1 >= j0) {
          // (the plane is turned to lie flat: its y runs the other way from the plan's)
          const x0 = i0 * dx, x1 = (i1 + 1) * dx, y0 = -j0 * dx, y1 = -(j1 + 1) * dx, hole = new T.Path();
          hole.moveTo(x0, y0); hole.lineTo(x0, y1); hole.lineTo(x1, y1); hole.lineTo(x1, y0); hole.closePath();
          shape.holes.push(hole);
        }
        this.ground.geometry.dispose();
        const gzs = sts[0].sim.below ? sts[0].sim.below.gz : null;
        if (gzs && foot) {
          // Walls that stand in the ground by different amounts (a walk-out side): the ground is a surface. Each cell
          // of it lies as high as its nearest outside wall says, smoothed over a few feet so that it slopes along the
          // walls between a high side and a low one; it runs on past the field at the height it has at the edge.
          const n = nx * ny, rad = Math.max(1, Math.round(1.2 / dx));
          const blur = (src) => {
            // (a box of 2 rad + 1 cells, along the rows and then along the columns)
            const tmp = new Float32Array(n), out = new Float32Array(n);
            for (let j = 0; j < ny; j++) { let s = 0; for (let i = -rad; i < nx; i++) { if (i + rad < nx) s += src[i + rad + j * nx]; if (i - rad - 1 >= 0) s -= src[i - rad - 1 + j * nx]; if (i >= 0) tmp[i + j * nx] = s; } }
            for (let i = 0; i < nx; i++) { let s = 0; for (let j = -rad; j < ny; j++) { if (j + rad < ny) s += tmp[i + (j + rad) * nx]; if (j - rad - 1 >= 0) s -= tmp[i + (j - rad - 1) * nx]; if (j >= 0) out[i + j * nx] = s; } }
            return out;
          };
          let num = new Float32Array(n), den = new Float32Array(n);
          for (let c = 0; c < n; c++) if (!foot[c]) { num[c] = gzs[c]; den[c] = 1; }
          for (let r = 0; r < 2; r++) { num = blur(num); den = blur(den); }
          const hgt = (c) => (den[c] > 1e-6 ? num[c] / den[c] : gl);
          const NX = nx + 3, NY = ny + 3, pos = new Float32Array(NX * NY * 3), idx = [];
          const vh = (i, j) => { let s = 0, k = 0; for (let b = j - 1; b <= j; b++) for (let a = i - 1; a <= i; a++) if (a >= 0 && b >= 0 && a < nx && b < ny && !foot[a + b * nx]) { s += hgt(a + b * nx); k++; } return k ? s / k : gl; };
          for (let J = 0; J < NY; J++) for (let I = 0; I < NX; I++) {
            const i = Math.max(0, Math.min(nx, I - 1)), j = Math.max(0, Math.min(ny, J - 1)), q = 3 * (I + J * NX);
            pos[q] = I === 0 ? -2.5 * W : I === NX - 1 ? 3.5 * W : i * dx; pos[q + 1] = -(J === 0 ? -2.5 * H : J === NY - 1 ? 3.5 * H : j * dx); pos[q + 2] = vh(i, j);
          }
          for (let J = 0; J < NY - 1; J++) for (let I = 0; I < NX - 1; I++) {
            const i = I - 1, j = J - 1;
            if (i >= 0 && j >= 0 && i < nx && j < ny && foot[i + j * nx]) continue;      // (the pit where the basement stands)
            const a = I + J * NX, b = a + 1, c = a + NX, d = c + 1;
            idx.push(c, d, b, c, b, a);
          }
          const geo = new T.BufferGeometry();
          geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setIndex(idx); geo.computeVertexNormals();
          this.ground.geometry = geo;
          this.ground.position.set(0, -0.012 - base0, 0);
        } else {
          this.ground.geometry = new T.ShapeGeometry(shape);
          this.ground.position.set(0, -0.012 - base0 + gl, 0);
        }
        this.ground.material.color.setHex(0x1d1711);      // (earth)
      }
      const glass = new T.MeshLambertMaterial({ color: 0x9fd4ff, transparent: true, opacity: 0.34, depthWrite: false });
      const doorMat = this.lam(0xb07f4e), ventMat = this.lam(0x59636f), slabMat = this.lam(0x8d8478);
      const faint = new T.MeshLambertMaterial({ color: 0xcfd6de, transparent: true, opacity: 0.18, depthWrite: false });
      const dx = sim.dx, nx = sim.nx, ny = sim.ny;
      // a plate under a footprint: one box for each run of cells, runs that repeat row after row joined
      const plate = (foot, g, t0, t1, mat) => {
        let open = new Map();
        for (let j = 0; j <= ny; j++) {
          const next = new Map();
          if (j < ny) for (let i = 0; i < nx; i++) {
            if (!foot[i + j * nx]) continue;
            let e = i; while (e + 1 < nx && foot[e + 1 + j * nx]) e++;
            const key = i + ':' + e, was = open.get(key);
            if (was) { was.j1 = j; next.set(key, was); open.delete(key); } else next.set(key, { i0: i, i1: e, j0: j, j1: j });
            i = e;
          }
          for (const r of open.values()) this.box((r.i0 + r.i1 + 1) / 2 * dx, (r.j0 + r.j1 + 1) / 2 * dx, 0, (r.i1 - r.i0 + 1) * dx, (r.j1 - r.j0 + 1) * dx, t0, t1, mat, null, g);
          open = next;
        }
      };
      // (a floor has a hole where stairs or an open well come through it)
      const holed = (st) => { const ws = st.k > 0 ? st.sim.wells || [] : []; if (!ws.length || !st.foot) return st.foot; const f = Uint8Array.from(st.foot); for (const w of ws) for (const c of w.cells) f[c] = 0; return f; };
      // the storey shown, where it is not the lowest: the floor it stands on, and the air's colours only where it is
      if (now > 0) {
        plate(holed(sts[now]), this.root, -S.FLOOR_T, -0.006, slabMat);
        const cv = document.createElement('canvas'); cv.width = nx; cv.height = ny;
        const c2 = cv.getContext('2d'), im = c2.createImageData(nx, ny), foot = holed(sts[now]);
        for (let c = 0; c < nx * ny; c++) { const v = foot[c] ? 255 : 0; im.data[4 * c] = v; im.data[4 * c + 1] = v; im.data[4 * c + 2] = v; im.data[4 * c + 3] = 255; }
        c2.putImageData(im, 0, 0);
        const tex = new T.CanvasTexture(cv); tex.magFilter = T.NearestFilter; tex.minFilter = T.NearestFilter; tex.generateMipmaps = false;
        const m = this.fieldPlane.material; m.alphaMap = tex; m.alphaTest = 0.5; m.needsUpdate = true;
        this.shade.visible = false;      // (shadows would lie on the air around the storey)
      }
      for (const st of sts) {
        if (st.live) continue;
        const above = st.k > now;
        if (above && show === 'off') continue;
        const thin = above && show !== 'solid', g = new T.Group();
        g.position.y = st.base - base0; g.userData = { storey: st.k };
        const sc = st.scene, sm = st.sim;
        for (const w0 of sc.walls) {
          const w = S.isCoarse(sc) ? Object.assign({}, w0, S.rasterLine(w0, sc.dx)) : w0, L = S.wallLen(w);
          if (L < 1e-6) continue;
          const m = S.MATERIALS[w.mat] || S.MATERIALS.insulated, half = S.rasterHalf(w.t, sc.dx), th = 2 * half;
          const ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L, deg = Math.atan2(uy, ux) * 180 / Math.PI;
          const mat = thin ? faint : this.wallLook(w, m).out;
          const piece = (s0, s1, t0, t1, material, wid) => { if (s1 - s0 < 1e-4 || t1 - t0 < 1e-4) return; const mid = (s0 + s1) / 2; this.box(w.x1 + ux * mid, w.y1 + uy * mid, deg, s1 - s0, wid || th, t0, t1, material, null, g); };
          const runs = S.wallProfile(sc, sm, w);
          const upTo = (s0, s1, t0) => { for (const p of runs) piece(Math.max(s0, p.s0), Math.min(s1, p.s1), t0, p.top, mat); };
          let s = -half;
          for (const o of sc.openings.filter((q) => q.wall === w.id).sort((a, b) => a.pos - b.pos)) {
            const a = o.pos - o.w / 2, b = o.pos + o.w / 2, run = runs.find((p) => o.pos >= p.s0 && o.pos <= p.s1);
            const [sill, head] = S.openingSpan(o, run ? run.low : sc.depth);
            upTo(s, a, 0); s = b;
            piece(a, b, 0, sill, mat); upTo(a, b, head);
            if (thin || o.open || o.kind === 'gap') continue;
            if (o.kind === 'window' || (o.kind === 'door' && S.doorOf(o).sun)) piece(a, b, sill, head, glass, 0.04);
            else if (o.kind === 'door') piece(a, b, sill, head, doorMat, 0.05);
            else if (o.kind === 'vent') piece(a, b, sill, head, ventMat, th * 0.6);
          }
          upTo(s, L + half, 0);
        }
        // the floor it stands on (the lowest: a thin one on the ground)
        if (st.foot) plate(holed(st), g, st.k > 0 ? -S.FLOOR_T : -0.03, st.k > 0 ? -0.006 : 0, thin ? faint : slabMat);
        // its stairs, down to the storey under it
        if (st.k > 0) for (const d of sc.devices) {
          if ((d.kind !== 'well' && d.kind !== 'riser') || d.on === false) continue;
          // (a riser: the duct up through this storey, from its floor to its ceiling)
          const f = this.frameOf(d, 0, d.kind === 'riser' ? sc.depth : 0.03), dg = new T.Group();
          if (d.kind === 'well') f.drop = sts[st.k - 1].scene.depth + S.FLOOR_T;
          dg.position.copy(f.pos); dg.quaternion.copy(f.q);
          g.add(dg);
          M.build(T, dg, d, f);
        }
        // its roof, over what no storey covers
        const Rf = sm.planRoof;
        if (Rf && Rf.cells.length && show !== 'off') this.buildRoof(Rf, { parent: g, depth: S.topHeight(sc, sm), stepped: !!sm.tall, k: st.k });
        g.traverse((o) => { o.raycast = () => {}; });      // (a click goes through to the storey shown)
        this.root.add(g);
      }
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
      else { c.yaw = -0.5; c.pitch = 0.8; c.tx = cx; c.ty = this.depth * 0.3 + 0.4 * rise - 0.5 * (this.base || 0); c.tz = cy; c.dist += 0.9 * (this.base || 0); }      // (the storeys below are in the picture too)
    }
    zoom(f) { this.cam.dist = Math.max(1.5, Math.min(120, this.cam.dist * f)); }
    place() {
      const c = this.cam, cp = Math.cos(c.pitch);
      this.camera.position.set(c.tx + c.dist * cp * Math.sin(c.yaw), c.ty + c.dist * Math.sin(c.pitch), c.tz + c.dist * cp * Math.cos(c.yaw));
      this.camera.lookAt(c.tx, c.ty, c.tz);
    }
    // ---- the pointer ------------------------------------------------------------------
    // In a building drawn from above, the 3D view is a place to work, like the floor plan:
    //   - with Select: press on a thing and drag to slide it over the floor (a wall or a duct once
    //     it is picked); drag its round handle to turn it and its arrow to raise or lower it
    //     (or hold Alt and drag the thing); drag anything else to turn the view
    //   - with a tool: the editor's tools (editor.js) work on the point where the pointer meets the
    //     floor or a wall, and what they are about to do is drawn here as a see-through preview
    //   - always: right-drag slides the view, Ctrl-drag or the middle button turns it, the wheel zooms
    // A slice drawn from the side keeps the simple way: drag to turn, click to pick or place.
    setRay(e) {
      const r = this.canvas.getBoundingClientRect();
      this.ray.setFromCamera(new this.T.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), this.camera);
      return { sx: e.clientX - r.left, sy: e.clientY - r.top };
    }
    // How many pixels a metre is at a place in the building (the editor's magnets are in pixels).
    pxPerM(x, h, y) {
      const dist = this.camera.position.distanceTo(new this.T.Vector3(x, h, y));
      return this.cssH / (2 * Math.tan(this.camera.fov * Math.PI / 360) * Math.max(0.5, dist));
    }
    // The point of the plan where the pointer's ray meets the level plane at this height.
    planeAt(e, h) {
      const s = this.setRay(e), o = this.ray.ray.origin, d = this.ray.ray.direction;
      if (Math.abs(d.y) < 1e-6) return null;
      const t = (h - o.y) / d.y;
      if (!(t > 0) || t > 600) return null;
      const x = o.x + t * d.x, y = o.z + t * d.z;
      if (x < -3 || y < -3 || x > this.W + 3 || y > this.H + 3) return null;
      return { x, y, sx: s.sx, sy: s.sy, sc: this.pxPerM(x, h, y) };
    }
    // The point of a wall's line the pointer is over (its ray against the wall's upright plane).
    onWall(e, w) {
      const s = this.setRay(e), o = this.ray.ray.origin, d = this.ray.ray.direction, L = S.wallLen(w);
      if (L < 1e-6) return null;
      const nx = (w.y2 - w.y1) / L, nz = -(w.x2 - w.x1) / L, den = d.x * nx + d.z * nz;
      if (Math.abs(den) < 1e-6) return null;
      const t = ((w.x1 - o.x) * nx + (w.y1 - o.z) * nz) / den;
      if (!(t > 0)) return null;
      const x = o.x + t * d.x, y = o.z + t * d.z;
      return { x, y, sx: s.sx, sy: s.sy, sc: this.pxPerM(x, o.y + t * d.y, y) };
    }
    // Everything under the pointer, nearest first, each given as the thing it belongs to
    // (a model is a group of parts: a hit on a part counts for the whole thing).
    hitsAt(e) {
      this.setRay(e);
      return this.ray.intersectObjects(this.root.children, true).map((h) => {
        let o = h.object;
        while (o && !(o.userData && o.userData.type) && o.parent && o.parent !== this.root) o = o.parent;
        return { point: h.point, u: (o || h.object).userData || {} };
      }).filter((h) => h.u.type);
    }
    // The thing a click here is for. Walls that have turned to glass and a see-through roof let it
    // through to what is behind them, and are picked themselves only when nothing else is there.
    pick(e) {
      const through = this.app.state.roofShow !== 'solid';
      let roof = false, glass = null;
      for (const h of this.hitsAt(e)) {
        const u = h.u;
        if (u.ghost) { if (!glass) glass = h; continue; }
        if (u.type === 'roof' && through) { roof = true; continue; }
        // through a see-through roof you reach the rooms and the things in them; a wall behind it gives way to the roof
        if (u.type === 'wall' && roof) return { type: 'roof', id: 0, point: h.point };
        if (u.type === 'field') {
          const x = h.point.x, y = this.section ? this.H - h.point.y : h.point.z;
          return this.app.roomAt(x, y) >= 0 ? { type: 'room', x, y, point: h.point } : roof ? { type: 'roof', id: 0, point: h.point } : { type: 'field', point: h.point };
        }
        return { type: u.type, id: u.id, point: h.point };
      }
      return roof ? { type: 'roof', id: 0 } : glass ? { type: glass.u.type, id: glass.u.id, point: glass.point } : null;
    }
    // A handle of the thing that is picked ('turn' or 'lift'), if the pointer is on one.
    handleAt(e) {
      if (!this.handles || !this.handles.children.length) return null;
      this.setRay(e);
      const h = this.ray.intersectObjects(this.handles.children, true)[0];
      if (!h) return null;
      let o = h.object;
      while (o && !(o.userData && o.userData.handle) && o.parent) o = o.parent;
      return o && o.userData ? o.userData.handle || null : null;
    }
    // The point a tool works on: where the pointer meets the floor; for a window, a door, a vent and
    // the things that go on a wall, the wall it is pointing at.
    editPoint(e) {
      const app = this.app, tool = app.state.tool, ed = app.editor;
      const opening = !!S.OPENING_TOOLS[tool];
      if (opening && ed.opDrag) return this.onWall(e, ed.opDrag.wall);
      // a thing for the ceiling goes where the pointer is on the ceiling
      if (S.ON_CEILING[tool]) {
        // (the ceiling of the room under the pointer: found on the tallest ceiling first, then on that room's own)
        let pc = this.planeAt(e, this.depth);
        if (pc && this.app.state.sim.tall) { for (let q = 0; q < 3; q++) { const h = this.hAt(pc.x, pc.y), p2 = this.planeAt(e, h); if (!p2) break; pc = p2; } }
        if (pc) return pc;
      }
      if (opening || S.DEVICES[tool]) {
        const s = this.setRay(e);
        // the first solid thing the pointer is on: a wall (not one turned to glass) or the floor
        for (const h of this.hitsAt(e)) {
          const t = h.u.type;
          if (h.u.ghost || (t !== 'wall' && t !== 'opening' && t !== 'field')) continue;
          let x = h.point.x, y = h.point.z;
          if (t !== 'field' && !opening && !S.MOUNT[tool]) {
            // a thing that stands on the floor goes to the foot of the wall, on this side of it
            const c = this.camera.position, dl = Math.hypot(c.x - x, c.z - y) || 1;
            x += (c.x - x) / dl * 0.4; y += (c.z - y) / dl * 0.4;
          }
          return { x, y, sx: s.sx, sy: s.sy, sc: this.pxPerM(x, h.point.y, y) };
        }
      }
      return this.planeAt(e, 0);
    }

    orbitFrom(e, pan) { this.drag = { x: e.clientX, y: e.clientY, moved: false, pan }; return this.drag; }
    onDown(e) {
      this.canvas.setPointerCapture(e.pointerId);
      this.edit = null; this.fwd = false;
      this.app.state.viewHover = null;
      if (!this.ready) return;
      const app = this.app, ed = app.editor, tool = app.state.tool;
      if (e.button === 2 || (e.button === 0 && e.shiftKey && (this.section || tool === 'select'))) { this.orbitFrom(e, true); return; }
      if (!this.section && e.button === 0 && (e.ctrlKey || e.metaKey) && tool === 'select') {
        // Ctrl+click adds a thing to what is picked or takes it out (a drag still turns the view; Shift here slides it)
        const h = this.pick(e);
        const o = this.orbitFrom(e, false), cr = this.canvas.getBoundingClientRect();
        o.toggle = h && h.id != null && (h.type === 'device' || h.type === 'opening' || h.type === 'wall' || h.type === 'duct') ? h : null;
        o.box = { x0: e.clientX - cr.left, y0: e.clientY - cr.top, x1: e.clientX - cr.left, y1: e.clientY - cr.top };      // a drag draws a box around more
        return;
      }
      if (this.section || e.button !== 0 || e.ctrlKey || e.metaKey) { this.orbitFrom(e, false); return; }
      if (tool === 'select') {
        const hd = this.handleAt(e), sel = app.getSelected();
        if (hd && sel && app.state.sel.type === 'device') {
          const [t0, t1] = this.span(sel);
          if (hd === 'lift') { this.beginLift('device', sel, e); return; }
          const h = (t0 + t1) / 2, p = this.planeAt(e, h);
          if (p) { ed.scaleOverride = p.sc; ed.beginTurn(sel); this.edit = { kind: 'turn', h }; this.canvas.style.cursor = 'grabbing'; return; }
        }
        const hit = this.pick(e), cur = app.state.sel;
        const thing = hit && (hit.type === 'device' || hit.type === 'opening' || hit.type === 'wall' || hit.type === 'duct');
        const same = thing && (app.isPicked(hit.type, hit.id) || (cur && cur.type === hit.type && cur.id === hit.id));
        // a thing in the room moves as soon as it is dragged; a wall or a duct only once it is picked,
        // so that turning the view by dragging across the walls never shifts one by accident
        if (thing && (hit.type === 'device' || hit.type === 'opening' || same)) {
          if (!(app.state.multi && app.isPicked(hit.type, hit.id))) app.select({ type: hit.type, id: hit.id });      // (one of several stays one of several, so they can be dragged together)
          const obj = app.itemOf({ type: hit.type, id: hit.id });
          if (obj && e.altKey && (hit.type === 'device' || hit.type === 'opening')) { this.beginLift(hit.type, obj, e); return; }
          const wall = obj && hit.type === 'opening' ? S.wallById(app.state.scene, obj.wall) : null;
          const h = hit.point ? Math.max(0, hit.point.y) : 0, p = !obj ? null : wall ? this.onWall(e, wall) : this.planeAt(e, h);
          if (p) { ed.scaleOverride = p.sc; ed.beginMove(hit.type, obj, p); this.edit = { kind: 'move', h, wall }; this.canvas.style.cursor = 'grabbing'; return; }
        }
        this.orbitFrom(e, false).hit = hit || null;            // a plain click picks it; a drag turns the view
        return;
      }
      if (tool === 'erase') { this.orbitFrom(e, false).erase = true; return; }
      if (S.DEVICES[tool]) { this.orbitFrom(e, false).place = true; return; }        // a click places it; a drag turns the view
      const p = this.editPoint(e);
      if (p) ed.scaleOverride = p.sc;
      if (!p || (S.OPENING_TOOLS[tool] && !ed.nearestWall(p))) { this.orbitFrom(e, false); return; }
      this.fwd = true; this.lastP = p; ed.onDown(e, p);
    }
    // Raising or lowering a thing: the pointer's way up the screen, in the thing's own steps.
    beginLift(type, obj, e) {
      const dp = type === 'device' ? this.hAt(obj.x, obj.y) : this.openH(obj), sp = type === 'device' ? this.span(obj) : S.openingSpan(obj, dp);
      const w = type === 'opening' ? S.wallById(this.app.state.scene, obj.wall) : null;
      const x = w ? (w.x1 + w.x2) / 2 : obj.x, y = w ? (w.y1 + w.y2) / 2 : obj.y;
      this.edit = { kind: 'lift', type, obj, z0: sp[0], z1: sp[1], y0: e.clientY, k: 1 / this.pxPerM(x, (sp[0] + sp[1]) / 2, y), moved: false };
      this.canvas.style.cursor = 'ns-resize';
    }
    onMove(e) {
      const d = this.drag;
      if (d) {
        const mx = e.clientX - d.x, my = e.clientY - d.y;
        if (!d.moved && Math.abs(mx) + Math.abs(my) < 4) return;
        d.moved = true; d.x = e.clientX; d.y = e.clientY;
        if (d.box) { const cr = this.canvas.getBoundingClientRect(); d.box.x1 = e.clientX - cr.left; d.box.y1 = e.clientY - cr.top; this.boxSel = d.box; this.canvas.style.cursor = 'crosshair'; return; }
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
        this.canvas.style.cursor = d.pan ? 'move' : 'grabbing';
        return;
      }
      if (!this.ready || this.section) return;
      const app = this.app, ed = app.editor, tool = app.state.tool, scene = app.state.scene;
      const r4 = (v) => Math.round(v * 1e4) / 1e4;
      if (this.edit) {
        const m = this.edit;
        if (m.kind === 'lift') {
          const step = app.state.units === 'us' ? 0.0508 : 0.05, dz = Math.round((m.y0 - e.clientY) * m.k / step) * step, tall = m.z1 - m.z0;
          if (!m.moved && Math.abs(dz) < 1e-9) return;
          if (m.type === 'device') {
            const o = m.obj, nz = r4(Math.max(0, Math.min(S.deviceTop(scene, app.state.sim, o, o.x, o.y) - tall, m.z0 + dz)));
            if (o.z === nz) return;
            o.z = nz;
          } else {
            const o = m.obj, z0 = r4(Math.max(0, Math.min(this.hAt(o.x, o.y) - tall, m.z0 + dz)));
            if (o.z0 === z0) return;
            o.z0 = z0; o.z1 = r4(z0 + tall);
          }
          m.moved = true; app.markDirty();
          return;
        }
        const p = m.wall ? this.onWall(e, m.wall) : this.planeAt(e, m.h);
        if (p) { ed.scaleOverride = p.sc; ed.doDrag(p, e); }
        return;
      }
      if (this.fwd) {
        const p = this.editPoint(e);
        if (p) { this.lastP = p; ed.scaleOverride = p.sc; ed.onMove(e, p); }
        return;
      }
      // nothing held: show what a press here would do
      if (tool === 'select' || tool === 'erase') {
        const hd = tool === 'select' ? this.handleAt(e) : null, hit = hd ? null : this.pick(e);
        const thing = !!hit && hit.id != null && hit.type !== 'room' && hit.type !== 'field' && (tool === 'select' || hit.type !== 'roof');
        this.hover = thing ? { type: hit.type, id: hit.id } : null;
        app.state.cursor = null;              // (the floor plan's reading of the air under the pointer does not belong here)
        // what it is, in words, beside the pointer (the app draws the tip)
        const cr = this.canvas.getBoundingClientRect(), sx = e.clientX - cr.left, sy = e.clientY - cr.top;
        app.state.viewHover = hd ? { handle: hd, sx, sy } : thing && hit.type !== 'roof' ? { type: hit.type, id: hit.id, sx, sy } : null;
        const cur = app.state.sel, same = thing && cur && cur.type === hit.type && cur.id === hit.id;
        this.canvas.style.cursor = hd ? (hd === 'lift' ? 'ns-resize' : 'grab') : !thing ? 'default' : tool === 'erase' ? 'pointer' : (hit.type === 'device' || hit.type === 'opening' || (same && hit.type !== 'roof')) ? 'move' : 'pointer';
        ed.ghost = null;
      } else {
        this.hover = null; app.state.viewHover = null;
        const p = this.editPoint(e);
        if (p) { this.lastP = p; ed.scaleOverride = p.sc; ed.onMove(e, p); } else ed.ghost = null;
        this.canvas.style.cursor = p ? 'crosshair' : 'default';
      }
    }
    onUp(e) {
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
      const app = this.app, ed = app.editor;
      if (this.edit) {
        const m = this.edit; this.edit = null; this.canvas.style.cursor = 'default';
        if (m.kind === 'lift') { if (m.moved) { app.commit(); app.refreshSel(); } } else if (ed.endDrag()) app.refreshSel();
        return;
      }
      if (this.fwd) {
        this.fwd = false;
        const p = this.editPoint(e) || this.lastP;
        ed.scaleOverride = p.sc; ed.onUp(e, p);
        return;
      }
      const d = this.drag; this.drag = null;
      if (d && d.box && d.moved) { this.boxSel = null; this.pickInBox(d.box); this.canvas.style.cursor = 'default'; return; }
      if (!d || d.moved || e.button !== 0 || !this.ready) { this.canvas.style.cursor = 'default'; return; }
      if (this.section) { this.clickSlice(e); return; }
      if (d.toggle !== undefined) { if (d.toggle) app.togglePick({ type: d.toggle.type, id: d.toggle.id }); return; }
      // a plain click
      if (d.place) {
        const p = this.editPoint(e);
        if (!p) { app.toast('Point at the floor or a wall to place it.'); return; }
        ed.scaleOverride = p.sc; ed.onDown(e, p);
        return;
      }
      if (d.erase) {
        const h = this.pick(e);
        if (h && h.id != null && h.type !== 'roof' && h.type !== 'room' && h.type !== 'field') app.removeItem(h.type, h.id);
        this.hover = null;
        return;
      }
      const hit = d.hit !== undefined ? d.hit : this.pick(e);
      app.select(!hit || hit.type === 'field' ? null : hit.type === 'room' ? { type: 'room', x: hit.x, y: hit.y } : { type: hit.type, id: hit.id });
    }
    onDbl(e) {
      if (this.section || !this.ready) return;
      const app = this.app, ed = app.editor, tool = app.state.tool;
      if (tool === 'wall' || tool === 'duct') { ed.onDbl(e, null); return; }
      if (tool !== 'select') return;
      const hit = this.pick(e);
      if (!hit || (hit.type !== 'opening' && hit.type !== 'device')) return;
      app.select({ type: hit.type, id: hit.id });
      const obj = app.getSelected();
      if (obj) ed.onDbl(e, { type: hit.type, obj });
    }
    onLeave() {
      if (this.fwd || this.edit) return;
      this.hover = null; this.app.state.cursor = null; this.app.state.viewHover = null;
      const ed = this.app.editor;
      if (this.app.state.view3d && !ed.wall && !ed.duct && !ed.room && !ed.opDrag && !ed.measure) ed.ghost = null;
    }
    // A slice drawn from the side: a click picks the thing under it, or places the device picked on the left.
    clickSlice(e) {
      const hits = this.hitsAt(e).map((h) => ({ point: h.point, object: { userData: h.u } }));
      const app = this.app, tool = app.state.tool, scene = app.state.scene;
      if (S.DEVICES[tool]) {
        const f = hits.find((h) => h.object.userData.type === 'field');
        if (!f) { app.toast('Click on the back of the slice to place it.'); return; }
        if (tool === 'sensor' && !app.canAddSensor()) { app.setTool('select'); return; }
        const dx = S.editStep(scene), sn = (v) => Math.round(Math.round(v / dx) * dx * 1e4) / 1e4;
        const d = S.addDevice(scene, tool, sn(f.point.x), sn(this.H - f.point.y), app.state.toolOpts.angle);
        app.commit(); if (tool === 'sensor') app.onSensorPlaced();
        app.setTool('select'); app.select({ type: 'device', id: d.id });
        return;
      }
      if (tool === 'erase') {
        const h = hits.find((q) => q.object.userData.type !== 'field');
        if (h) app.removeItem(h.object.userData.type, h.object.userData.id);
        return;
      }
      const hit = this.pick(e);
      app.select(!hit || hit.type === 'field' ? null : hit.type === 'room' ? { type: 'room', x: hit.x, y: hit.y } : { type: hit.type, id: hit.id });
    }

    // ---- what the tools are about to do, drawn in 3D -------------------------------------------
    // An outline around every part of one thing.
    outlineOf(type, id, mat, group, grow) {
      const T = this.T;
      this.root.traverse((o) => {
        if (!o.userData || o.userData.type !== type || o.userData.id !== id) return;
        if (o.isGroup && o.userData.box) {
          // a model: one frame around the whole thing
          const b = o.userData.box, e = new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(b[0] + 0.04, b[1] + 0.04, b[2] + 0.04)), mat);
          e.position.copy(o.position); e.quaternion.copy(o.quaternion);
          group.add(e);
          return;
        }
        if (!o.isMesh) return;
        const e = new T.LineSegments(new T.EdgesGeometry(o.geometry, 30), mat);
        e.position.copy(o.position); e.quaternion.copy(o.quaternion); e.scale.copy(o.scale).multiplyScalar(grow || 1.02);
        group.add(e);
      });
    }
    updateEdit() {
      const T = this.T, app = this.app, ed = app.editor, dp = this.depth, scene = app.state.scene;
      const on = !this.section && app.state.view3d;
      // the thing under the pointer
      const sel = app.state.sel, hv = on && this.hover && !(sel && sel.type === this.hover.type && sel.id === this.hover.id) ? this.hover : null;
      const hk = hv ? hv.type + hv.id : '';
      if (hk !== this.hoverKey) {
        this.hoverKey = hk;
        this.dispose(this.hoverGroup);
        if (hv) this.outlineOf(hv.type, hv.id, new T.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75 }), this.hoverGroup, 1.015);
      }
      // the preview of what a click will make
      const g = on ? ed.ghost : null;
      const key = g ? JSON.stringify(g, (k, v) => (k === 'wall' && v && v.id != null ? v.id : v)) : '';
      if (key === this.ghostKey) return;
      this.ghostKey = key;
      const GH = this.ghostGroup;
      // (a device's model is kept while the preview only moves; the rest is cheap to make again)
      const dk = g && g.type === 'device' ? [g.d.kind, g.d.w, g.d.h].join('|') : '';
      if (dk !== this.ghostDevKey) { if (this.ghostDev) { this.dispose(this.ghostDev); GH.remove(this.ghostDev); } this.ghostDev = null; this.ghostDevKey = dk; }
      if (this.ghostMisc) { this.dispose(this.ghostMisc); GH.remove(this.ghostMisc); }
      const misc = this.ghostMisc = new T.Group(); GH.add(misc);
      if (!g) return;
      const see = (color, o) => new T.MeshBasicMaterial({ color, transparent: true, opacity: o == null ? 0.45 : o, depthWrite: false });
      const GOOD = 0x7dffb0, BAD = 0xff6b6b;
      if (g.type === 'device') {
        const d = g.d, [t0, t1] = S.seenSpan(d, dp);
        if (!this.ghostDev) {
          const grp = new T.Group();
          if (d.kind === 'sensor') grp.add(new T.Mesh(new T.SphereGeometry(0.09, 16, 12), see(0xffffff, 0.85)));
          else if (d.kind === 'person') grp.add(new T.Mesh(new T.CapsuleGeometry(0.2, Math.max(0.2, t1 - t0 - 0.15), 6, 14), see(0x6aa6ee, 0.6)));
          else {
            M.build(T, grp, d, this.frameOf(d, t0, t1));
            grp.traverse((o) => {
              if (!o.material) return;
              const fade = (m) => { const c = m.clone(); c.transparent = true; c.opacity = Math.min(c.opacity == null ? 1 : c.opacity, 0.62); c.depthWrite = false; return c; };
              o.material = Array.isArray(o.material) ? o.material.map(fade) : fade(o.material);
              o.castShadow = false; o.receiveShadow = false;
            });
          }
          GH.add(grp); this.ghostDev = grp;
        }
        const f = this.frameOf(d, t0, t1);
        this.ghostDev.position.copy(f.pos); this.ghostDev.quaternion.copy(d.kind === 'sensor' || d.kind === 'person' ? new T.Quaternion() : f.q);
        // a frame round it, so it shows against any background
        // (drawn over everything, so it is not lost under a see-through roof or behind a wall)
        const edge = new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(f.L + 0.03, f.H + 0.03, f.W + 0.03)), new T.LineBasicMaterial({ color: d.mounted ? GOOD : ACCENT, depthTest: false, transparent: true }));
        edge.position.copy(f.pos); edge.quaternion.copy(f.q); edge.renderOrder = 18; misc.add(edge);
        // where it lands: its footprint on the floor, and a line down to it when it hangs above the floor
        this.box(d.x, d.y, d.angle, d.w, d.h, 0.006, 0.016, see(d.mounted ? GOOD : ACCENT, 0.5), null, misc);
        if (t0 > 0.3) this.cyl(this.P(d.x, d.y, 0), this.P(d.x, d.y, t0), 0.008, see(ACCENT, 0.8), null, misc);
      } else if (g.type === 'wall' || g.type === 'room') {
        const th = 2 * S.rasterHalf(g.t, scene.dx), x1 = g.x1, y1 = g.y1, x2 = g.x2, y2 = g.y2;
        const segs = g.type === 'wall' ? [[x1, y1, x2, y2]] : [[x1, y1, x2, y1], [x2, y1, x2, y2], [x2, y2, x1, y2], [x1, y2, x1, y1]];
        for (const [a, b, c, d2] of segs) {
          const L = Math.hypot(c - a, d2 - b);
          if (L < 1e-6) { this.cyl(this.P(a, b, 0), this.P(a, b, dp), 0.045, see(ACCENT, 0.75), null, misc); continue; }
          this.box((a + c) / 2, (b + d2) / 2, Math.atan2(d2 - b, c - a) * 180 / Math.PI, L + th, th, 0, dp, see(ACCENT, 0.42), null, misc);
        }
      } else if (g.type === 'duct') {
        const D = g.size, up = S.ductHeight({ where: app.ductPlace(app.state.toolOpts.duct.where) }, dp, D), col = g.magnet ? GOOD : ACCENT;
        this.cyl(this.P(g.x1, g.y1, up), this.P(g.x2, g.y2, up), D / 2, see(col, 0.55), null, misc);
        // where the end is over the floor, and what it has clicked onto
        this.cyl(this.P(g.x2, g.y2, 0), this.P(g.x2, g.y2, up), 0.01, see(col, 0.7), null, misc);
        const ball = new T.Mesh(new T.SphereGeometry(Math.max(0.09, D / 2 + 0.03), 16, 12), see(col, 0.8));
        ball.position.copy(this.P(g.x2, g.y2, up)); misc.add(ball);
      } else if (g.type === 'opening') {
        const w = g.wall, L = S.wallLen(w), ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L, [z0, z1] = S.openingSpan(g.dock ? { kind: 'door', dock: true } : g.kind, dp);
        const col = !g.valid ? BAD : g.kind === 'door' || g.kind === 'gap' ? 0xe0a35e : g.kind === 'vent' ? 0xb6c0cc : 0x8fd3ff;
        this.box(w.x1 + ux * g.pos, w.y1 + uy * g.pos, Math.atan2(uy, ux) * 180 / Math.PI, g.w, 2 * S.rasterHalf(w.t, scene.dx) + 0.08, z0, z1, see(col, 0.62), null, misc);
      } else if (g.type === 'measure') {
        this.cyl(this.P(g.x1, g.y1, 0.03), this.P(g.x2, g.y2, 0.03), 0.014, see(0xffffff, 0.9), null, misc);
        for (const [x, y] of [[g.x1, g.y1], [g.x2, g.y2]]) { const b = new T.Mesh(new T.SphereGeometry(0.05, 12, 10), see(0xffffff, 0.9)); b.position.copy(this.P(x, y, 0.03)); misc.add(b); }
      }
    }
    // The handles of the device that is picked: a ball out in front to turn it, an arrow above to raise or lower it.
    buildHandles() {
      const T = this.T, app = this.app, sel = app.state.sel;
      this.dispose(this.handles);
      if (this.section || app.state.multi || !sel || sel.type !== 'device') return;
      const d = app.getSelected(); if (!d) return;
      const [t0, t1] = this.span(d), mid = (t0 + t1) / 2;
      const mat = (color) => new T.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 });
      const add = (mesh, at, name) => { mesh.position.copy(at); mesh.userData = { handle: name, at: at.clone() }; mesh.renderOrder = 20; this.handles.add(mesh); return mesh; };
      if (d.kind !== 'sensor' && d.kind !== 'radiant') {
        const a = d.angle * Math.PI / 180, r = d.w / 2 + 0.42, c = this.P(d.x, d.y, mid), hp = this.P(d.x + Math.cos(a) * r, d.y + Math.sin(a) * r, mid);
        const arm = new T.Line(new T.BufferGeometry().setFromPoints([c, hp]), new T.LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true })); arm.renderOrder = 19; this.handles.add(arm);
        add(new T.Mesh(new T.SphereGeometry(0.085, 18, 14), mat(0xffffff)), hp, 'turn');
      }
      if (d.kind !== 'radiant' && d.kind !== 'register') {
        const top = this.P(d.x, d.y, t1 + 0.34), grp = new T.Group();
        const up = new T.Mesh(new T.ConeGeometry(0.075, 0.15, 16), mat(ACCENT)), dn = new T.Mesh(new T.ConeGeometry(0.075, 0.15, 16), mat(ACCENT));
        up.position.y = 0.09; dn.position.y = -0.09; dn.rotation.x = Math.PI;
        up.renderOrder = dn.renderOrder = 20; grp.add(up, dn);
        add(grp, top, 'lift');
      }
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
      const app = this.app, sel = app.state.sel, many = app.state.multi, T = this.T;
      const key = many ? many.map((r) => r.type + r.id).join(',') : sel && sel.type !== 'room' ? sel.type + sel.id : '';
      if (key === this.selKey) return;
      this.selKey = key;
      this.dispose(this.selGroup); this.dispose(this.handles);
      if (!key) return;
      if (many) { for (const r of many) this.outlineOf(r.type, r.id, new T.LineBasicMaterial({ color: ACCENT }), this.selGroup, 1.02); return; }      // several picked: each outlined, no handles
      this.outlineOf(sel.type, sel.id, new T.LineBasicMaterial({ color: ACCENT }), this.selGroup, 1.02);
      this.buildHandles();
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
      this.updateEdit();
      // the handles keep about the same size on screen however far away the thing is
      for (const h of this.handles.children) if (h.userData.handle) h.scale.setScalar(Math.max(0.7, Math.min(4, this.camera.position.distanceTo(h.userData.at) * 0.085)));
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

    // Everything whose middle shows inside a box drawn on the screen (walls and ducts: their middle or either end),
    // on top of what is picked already.
    pickInBox(b) {
      const app = this.app, sc = app.state.scene, T = this.T, v = new T.Vector3();
      const x0 = Math.min(b.x0, b.x1), x1 = Math.max(b.x0, b.x1), y0 = Math.min(b.y0, b.y1), y1 = Math.max(b.y0, b.y1);
      if (x1 - x0 + y1 - y0 < 6) return;
      const inside = (x, y, z) => { v.copy(this.P(x, y, z)).project(this.camera); if (!(v.z < 1)) return false; const sx = (v.x + 1) / 2 * this.cssW, sy = (1 - v.y) / 2 * this.cssH; return sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1; };
      const refs = app.state.multi ? app.state.multi.slice() : app.picked().map((x) => ({ type: x.type, id: x.obj.id })), mid = this.depth / 2;
      for (const w of sc.walls) if (inside((w.x1 + w.x2) / 2, (w.y1 + w.y2) / 2, mid) || inside(w.x1, w.y1, mid) || inside(w.x2, w.y2, mid)) refs.push({ type: 'wall', id: w.id });
      for (const k of sc.ducts || []) if (inside((k.x1 + k.x2) / 2, (k.y1 + k.y2) / 2, this.depth) || inside(k.x1, k.y1, this.depth) || inside(k.x2, k.y2, this.depth)) refs.push({ type: 'duct', id: k.id });
      for (const d of sc.devices) { const sp = this.span(d); if (inside(d.x, d.y, (sp[0] + sp[1]) / 2)) refs.push({ type: 'device', id: d.id }); }
      app.pickMany(refs);
    }

    // Names over the picture, placed where their objects are on screen.
    drawLabels() {
      const app = this.app, state = app.state, scene = state.scene, ctx = this.lctx, T = this.T, R2 = app.renderer;
      const dpr = window.devicePixelRatio || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, this.cssW, this.cssH);
      if (this.boxSel) {
        // the box being dragged around several things
        const b = this.boxSel, bx = Math.min(b.x0, b.x1), by = Math.min(b.y0, b.y1);
        ctx.save(); ctx.fillStyle = 'rgba(76,194,255,0.10)'; ctx.strokeStyle = '#4cc2ff'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
        ctx.fillRect(bx, by, Math.abs(b.x1 - b.x0), Math.abs(b.y1 - b.y0)); ctx.strokeRect(bx + 0.5, by + 0.5, Math.abs(b.x1 - b.x0), Math.abs(b.y1 - b.y0)); ctx.restore();
      }
      R2.drawWind(ctx, app, 10, 10);
      // say why the air is flat when it is
      if (this.section) R2.label(ctx, 'This layout is a slice drawn from the side: its air is one flat sheet, the same all the way back. For air in real 3D, use a layout drawn from above.', 12, 46, 'left');
      else if (!state.sim3) R2.label(ctx, 'Flat air: one layer, shown on the floor. For air through the whole room, set "Air moves" to "In 3D" under Conditions.', 12, 46, 'left');
      const v = new T.Vector3(), taken = [[0, 0, 260, 40]];
      const at = (p) => { v.copy(p).project(this.camera); return v.z < 1 ? [(v.x + 1) / 2 * this.cssW, (1 - v.y) / 2 * this.cssH] : null; };
      // what a tool is measuring or drawing, in numbers
      const gh = this.section ? null : app.editor.ghost;
      if (gh && (gh.type === 'measure' || gh.type === 'wall' || gh.type === 'duct' || gh.type === 'room')) {
        const len = Math.hypot(gh.x2 - gh.x1, gh.y2 - gh.y1);
        const text = gh.type === 'room' ? app.fmt.len(Math.abs(gh.x2 - gh.x1)) + ' × ' + app.fmt.len(Math.abs(gh.y2 - gh.y1)) : app.fmt.len(len);
        const sp = len > 1e-6 ? at(this.P((gh.x1 + gh.x2) / 2, (gh.y1 + gh.y2) / 2, gh.type === 'measure' ? 0.03 : gh.type === 'duct' ? this.depth + 0.4 : this.depth + 0.15)) : null;
        if (sp) { R2.label(ctx, text, sp[0], sp[1] - 14, 'center', true); taken.push([sp[0] - 60, sp[1] - 26, 120, 24]); }
      }
      if (!state.labels) return;
      const put = (text, p, bold) => {
        const s = at(p); if (!s) return;
        ctx.font = bold ? '600 12px "Segoe UI", system-ui, sans-serif' : '11px "Segoe UI", system-ui, sans-serif';
        const tw = ctx.measureText(text).width, r = [s[0] - tw / 2 - 5, s[1] - 10, tw + 10, 20];
        if (r[0] < 0 || r[1] < 0 || r[0] + r[2] > this.cssW || r[1] + r[3] > this.cssH) return;
        for (const q of taken) if (r[0] < q[0] + q[2] && r[0] + r[2] > q[0] && r[1] < q[1] + q[3] && r[1] + r[3] > q[1]) return;
        taken.push(r); R2.label(ctx, text, s[0], s[1], 'center', bold);
      };
      for (const r of R2.roomInfo(scene)) put((r.name || 'Room') + ' · ' + app.fmt.temp(r.t) + ' · ' + app.fmt.area(r.area), this.section ? this.P(r.x, r.y, this.depth * 0.5) : this.P(r.x, r.y, 0.05), true);
      if (this.roofM) { const R = this.roofM.R; for (let z = 0; z < R.zones.length; z++) put('Attic · ' + app.fmt.temp(R.zoneT[z]), this.P(R.zones[z].x, R.zones[z].y, this.depth + R.zones[z].height * 0.55), true); }
      const picked = !this.section && state.sel && state.sel.type === 'device' ? state.sel.id : -1;
      for (const d of scene.devices) {
        if (d.id === picked) continue;                 // (its handles are there, and its name is in the panel on the right)
        const [t0, t1] = this.span(d);
        put(app.describe(d), this.section ? this.P(d.x, d.y - d.h / 2 - 0.25, (t0 + t1) / 2) : this.P(d.x, d.y, t1 + (d.kind === 'person' ? 0.45 : 0.25)));
      }
      if (state.dims) for (const k of scene.ducts || []) {
        const text = app.ductLabel(k); if (!text || S.ductLen(k) < 1) continue;
        const D = app.ductLook(k).size;
        put(text, this.P((k.x1 + k.x2) / 2, (k.y1 + k.y2) / 2, this.section ? this.depth / 2 : S.ductHeight(k, this.depth, D) + 0.2 + D / 2));
      }
    }
  }

  window.AirView3D = { View3D };
})();

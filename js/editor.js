// Airflow Lab editing: mouse and keyboard tools that change the layout.
//
// The tools work on points of the floor plan. The floor plan's own canvas gives them straight from
// the mouse; the 3D view (view3d.js) hands in the point where the pointer meets the floor or a wall,
// with how many pixels a metre is there (scaleOverride), so the same tools, magnets and previews
// work in both. What a tool is about to do is in `ghost`, which each view draws its own way.
(function () {
  'use strict';
  const S = window.AirScene;

  const TOOL_KEYS = { v: 'select', w: 'wall', b: 'room', n: 'window', d: 'door', e: 'erase', q: 'measure', g: 'vent', j: 'duct', i: 'gap' };
  for (const k in S.DEVICES) if (S.DEVICES[k].key) TOOL_KEYS[S.DEVICES[k].key.toLowerCase()] = k;
  const r4 = (v) => Math.round(v * 1e4) / 1e4;

  class Editor {
    constructor(app, canvas) {
      this.app = app; this.canvas = canvas;
      this.ghost = null; this.hover = null; this.hoverHandle = false;
      this.drag = null; this.pan = null; this.wall = null; this.room = null; this.opDrag = null; this.measure = null; this.duct = null;
      this.box = null;                // a box being dragged around several things (Shift+drag over empty air)
      this.bpPts = null;              // the two points being clicked to set a blueprint's scale
      this.last = null;
      this.scaleOverride = 0;         // pixels per metre under the pointer, when another view is handing in the points
      canvas.addEventListener('pointerdown', (e) => this.onDown(e));
      canvas.addEventListener('pointermove', (e) => this.onMove(e));
      canvas.addEventListener('pointerup', (e) => this.onUp(e));
      canvas.addEventListener('pointercancel', (e) => this.onUp(e));
      canvas.addEventListener('pointerleave', () => {
        this.app.state.cursor = null;
        if (!this.drag && !this.wall && !this.room && !this.opDrag && !this.measure && !this.duct && !this.box) { this.ghost = null; this.hover = null; this.hoverHandle = false; }
      });
      canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
      canvas.addEventListener('dblclick', (e) => this.onDbl(e));
      canvas.addEventListener('contextmenu', (e) => e.preventDefault());
      window.addEventListener('keydown', (e) => this.onKey(e));
    }

    get scene() { return this.app.state.scene; }
    get tool() { return this.app.state.tool; }
    pos(e) {
      const r = this.canvas.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
      const w = this.app.toWorld(sx, sy);
      return { x: w.x, y: w.y, sx, sy };
    }
    sc() { return this.scaleOverride || this.app.state.view.scale; }
    px(m) { return m * this.sc(); }

    // --- snapping ------------------------------------------------------------
    // snap: a distance (how far something is dragged). snapAt: a place on the field, which on the big cells is the
    // middle of a cell unless Alt asks for the small step.
    snap(v, fine) { const st = S.snapSteps(this.scene), g = fine ? st.fine : st.coarse; return r4(Math.round(v / g) * g); }
    snapAt(v, fine) { const st = S.snapSteps(this.scene), g = fine ? st.fine : st.coarse, off = fine ? 0 : st.off; return r4(Math.round((v - off) / g) * g + off); }
    clampX(x) { return Math.max(0, Math.min(S.sceneW(this.scene), x)); }
    clampY(y) { return Math.max(0, Math.min(S.sceneH(this.scene), y)); }
    // Grid point near p; an existing wall end close by wins, so corners meet.
    snapPt(p, e, skipWall) {
      let best = null, bd = 10 / this.sc();
      for (const w of this.scene.walls) {
        if (w === skipWall) continue;
        for (const [x, y] of [[w.x1, w.y1], [w.x2, w.y2]]) {
          const d = Math.hypot(p.x - x, p.y - y);
          if (d < bd) { bd = d; best = { x, y, magnet: true }; }
        }
      }
      if (best) return best;
      const fine = e && e.altKey;
      return { x: this.clampX(this.snapAt(p.x, fine)), y: this.clampY(this.snapAt(p.y, fine)) };
    }
    // End point of a wall being drawn from `start`: locks to 0/45/90 degrees
    // when close to one of them (Shift frees the angle).
    wallEnd(start, p, e, skipWall) { return this.lockAngle(start, p, e, this.snapPt(p, e, skipWall)); }
    lockAngle(start, p, e, sp) {
      if (sp.magnet || (e && e.shiftKey)) return sp;
      const ddx = p.x - start.x, ddy = p.y - start.y;
      if (Math.hypot(ddx, ddy) < 1e-6) return sp;
      const deg = Math.atan2(ddy, ddx) * 180 / Math.PI, near = Math.round(deg / 45) * 45;
      if (Math.abs(deg - near) > 13) return sp;
      const fine = e && e.altKey, k = ((near % 360) + 360) % 360;
      if (k === 0 || k === 180) return { x: this.clampX(this.snapAt(p.x, fine)), y: start.y };
      if (k === 90 || k === 270) return { x: start.x, y: this.clampY(this.snapAt(p.y, fine)) };
      const W = S.sceneW(this.scene), H = S.sceneH(this.scene);
      const sx = Math.sign(ddx), sy = Math.sign(ddy);
      let d = this.snap((Math.abs(ddx) + Math.abs(ddy)) / 2, fine);
      d = Math.min(d, sx > 0 ? W - start.x : start.x, sy > 0 ? H - start.y : start.y);
      return { x: r4(start.x + sx * d), y: r4(start.y + sy * d) };
    }

    // Where an opening of width `width` would sit on `wall` near distance s.
    // drag = { s0 } stretches it between two points instead.
    openingAt(wall, s, width, drag, skipId) {
      const dx = this.scene.dx, st = S.editStep(this.scene), L = S.wallLen(wall), margin = dx;
      const sn = (v) => r4(Math.round(v / st) * st);
      let a, b;
      if (drag && Math.abs(s - drag.s0) >= 3 * st) { a = sn(Math.min(s, drag.s0)); b = sn(Math.max(s, drag.s0)); }
      else {
        const c = drag ? drag.s0 : s;
        const w = Math.min(width, Math.floor((L - 2 * margin) / st + 1e-6) * st);
        a = sn(c - w / 2); b = r4(a + w);
      }
      if (a < margin) { b = r4(b + margin - a); a = margin; }
      if (b > L - margin + 1e-6) { a = r4(a - (b - (L - margin))); b = r4(L - margin); }
      if (a < margin - 1e-6) a = margin;
      if (st === dx) a = sn(a);
      let valid = b - a >= 3 * st - 1e-6 && b <= L - margin + 1e-6;
      for (const o of this.scene.openings) {
        if (o.wall !== wall.id || o.id === skipId) continue;
        if (a < o.pos + o.w / 2 + dx - 1e-6 && b > o.pos - o.w / 2 - dx + 1e-6) valid = false;
      }
      return { wall, pos: r4((a + b) / 2), w: r4(b - a), valid };
    }

    // --- ducts ---------------------------------------------------------------
    // Where a duct end would go near p. It clicks onto an air handler (front half = supply side,
    // back half = return side), a register, the end of another duct, or a point along one; failing
    // those, the grid. `skip` lists ducts to leave out (the ones being dragged).
    ductSnap(p, e, skip, skipDev) {
      skip = skip || [];
      const scene = this.scene, sc = this.sc(), pad = 7 / sc;
      for (let i = scene.devices.length - 1; i >= 0; i--) {
        const d = scene.devices[i];
        if ((d.kind !== 'ahu' && d.kind !== 'register') || d === skipDev) continue;
        const lx = S.Ducts.inDevice(d, p.x, p.y, pad);
        if (lx == null) continue;
        const side = d.kind === 'ahu' ? (lx >= 0 ? 'S' : 'R') : 'T', pt = S.Ducts.portPoint(d, side);
        return { x: r4(pt.x), y: r4(pt.y), magnet: side === 'S' ? 'supply' : side === 'R' ? 'return' : 'register', dev: d };
      }
      // a riser of this storey, or the foot of one that comes down from the storey above
      for (const r of S.risersHere(scene)) {
        if (r.dev === skipDev || S.Ducts.inDevice(r.dev, p.x, p.y, pad) == null) continue;
        return { x: r4(r.dev.x), y: r4(r.dev.y), magnet: r.above ? 'riserUp' : 'riser', dev: r.dev };
      }
      let best = null, bd = 10 / sc;
      for (const k of scene.ducts || []) {
        if (skip.includes(k)) continue;
        for (const [x, y] of [[k.x1, k.y1], [k.x2, k.y2]]) {
          const d = Math.hypot(p.x - x, p.y - y);
          if (d < bd) { bd = d; best = { x, y, magnet: 'end', duct: k }; }
        }
      }
      if (best) return best;
      bd = 8 / sc;
      const dx = scene.dx;
      for (const k of scene.ducts || []) {
        if (skip.includes(k)) continue;
        const pr = S.projectOnDuct(k, p.x, p.y);
        if (pr.d >= bd) continue;
        // a whole number of cells along the duct, clear of its ends
        const L = S.ductLen(k), s = Math.max(2 * dx, Math.min(L - 2 * dx, Math.round(pr.t * L / dx) * dx));
        if (L < 4 * dx) continue;
        bd = pr.d; best = { x: r4(k.x1 + (k.x2 - k.x1) * s / L), y: r4(k.y1 + (k.y2 - k.y1) * s / L), magnet: 'tee', duct: k };
      }
      if (best) return best;
      const fine = e && e.altKey;
      return { x: this.clampX(this.snapAt(p.x, fine)), y: this.clampY(this.snapAt(p.y, fine)) };
    }
    ductEnd(start, p, e, skip, skipDev) { return this.lockAngle(start, p, e, this.ductSnap(p, e, skip, skipDev)); }
    // Add a run of duct between two points. An end that lands part-way along another duct cuts
    // that duct there, so the two join as a tee.
    addDuct(x1, y1, x2, y2) {
      const scene = this.scene, o = this.app.state.toolOpts.duct, tol = 0.6 * scene.dx;
      for (const [x, y] of [[x1, y1], [x2, y2]]) {
        for (const k of scene.ducts.slice()) {
          const pr = S.projectOnDuct(k, x, y), L = S.ductLen(k);
          if (pr.d < tol && pr.t * L > tol && (1 - pr.t) * L > tol) S.splitDuct(scene, k, x, y);
        }
      }
      return S.addDuct(scene, x1, y1, x2, y2, { size: o.size, kind: o.kind, ins: o.ins, where: this.app.ductPlace(o.where) });
    }
    // True when nothing is at this duct end: no unit, no register, no other duct.
    freeEnd(x, y, own) {
      const scene = this.scene, tol = 0.6 * scene.dx;
      for (const d of scene.devices) if ((d.kind === 'ahu' || d.kind === 'register') && S.Ducts.inDevice(d, x, y, tol) != null) return false;
      for (const r of S.risersHere(scene)) if (S.Ducts.inDevice(r.dev, x, y, tol) != null) return false;
      for (const k of scene.ducts) {
        if (k === own) continue;
        if (S.projectOnDuct(k, x, y).d < tol) return false;
      }
      return true;
    }
    // A run that stops in mid-air gets a register there, pointing the way the duct was going.
    finishDuct() {
      const d = this.duct;
      this.duct = null; this.ghost = null;
      if (!d || !d.lastDuct) return;
      const k = d.lastDuct, scene = this.scene;
      if (!scene.ducts.includes(k) || !this.freeEnd(k.x2, k.y2, k)) return;
      const deg = Math.round(Math.atan2(k.y2 - k.y1, k.x2 - k.x1) * 180 / Math.PI / 45) * 45;
      const reg = S.addDevice(scene, 'register', k.x2, k.y2, ((deg % 360) + 360) % 360);
      this.app.commit();
      this.app.select({ type: 'device', id: reg.id });
    }

    // On the dashed line of the side-view cut (floor-plan layouts)?
    nearCut(p) {
      const scene = this.scene;
      if (scene.mode !== 'plan') return false;
      const c = S.cutOf(scene), d = c.dir === 'x' ? p.y - c.at : p.x - c.at;
      return Math.abs(this.px(d)) < 6 && p.x >= 0 && p.y >= 0 && p.x <= S.sceneW(scene) && p.y <= S.sceneH(scene);
    }

    nearestWall(p) {
      let best = null, bd = Math.max(0.4, 16 / this.sc());
      for (const w of this.scene.walls) {
        const pr = S.projectOnWall(w, p.x, p.y);
        if (pr.d < bd) { bd = pr.d; best = { wall: w, s: pr.s }; }
      }
      return best;
    }

    hitTest(p) {
      const scene = this.scene, tol = 5 / this.sc();
      for (let i = scene.devices.length - 1; i >= 0; i--) {
        const d = scene.devices[i];
        // a heated floor covers a whole area: it is picked by its edge, so what lies on it can still be reached
        if (d.kind === 'radiant') { const m = 9 / this.sc(); if (S.pointInDevice(d, p.x, p.y, tol) && !S.pointInDevice(Object.assign({}, d, { w: d.w - 2 * m, h: d.h - 2 * m }), p.x, p.y, 0)) return { type: 'device', obj: d }; continue; }
        if (S.pointInDevice(d, p.x, p.y, tol)) return { type: 'device', obj: d };
      }
      for (let i = (scene.ducts || []).length - 1; i >= 0; i--) {
        const k = scene.ducts[i];
        if (S.projectOnDuct(k, p.x, p.y).d < this.app.ductWidth(k) / 2 + tol) return { type: 'duct', obj: k };
      }
      for (let i = scene.openings.length - 1; i >= 0; i--) {
        const o = scene.openings[i], w = S.wallById(scene, o.wall);
        if (!w) continue;
        const pr = S.projectOnWall(w, p.x, p.y);
        if (Math.abs(pr.perp) < S.rasterHalf(w.t, scene.dx) + tol && pr.sRaw > o.pos - o.w / 2 && pr.sRaw < o.pos + o.w / 2) return { type: 'opening', obj: o };
      }
      for (let i = scene.walls.length - 1; i >= 0; i--) {
        const w = scene.walls[i];
        if (S.projectOnWall(w, p.x, p.y).d < S.rasterHalf(w.t, scene.dx) + tol) return { type: 'wall', obj: w };
      }
      return null;
    }

    // The thing a device tool is about to place at p. One that belongs on a wall clicks to a wall
    // that is near, facing the room (Alt lets go of the wall).
    deviceGhost(p, e) {
      const kind = this.tool, def = S.DEVICES[kind], dx = S.editStep(this.scene), app = this.app;
      const sn = (v) => r4(Math.round(v / dx) * dx);
      const g = Object.assign({ kind, x: this.clampX(sn(p.x)), y: this.clampY(sn(p.y)), ...S.deviceSize(this.scene, kind), angle: app.state.toolOpts.angle, on: true }, def.defaults);
      const m = e && e.altKey ? null : S.mountAt(this.scene, kind, p.x, p.y, (x, y) => app.roomAt(x, y) >= 0);
      if (m) { g.x = m.x; g.y = m.y; g.angle = m.angle; g.mounted = m.how; if (m.over) { g.h = m.over.h; g.z = m.over.z; } }      // (an air curtain: as wide as its door, just above it)
      return g;
    }
    isRoom() { const app = this.app; return (x, y) => app.roomAt(x, y) >= 0; }

    // --- starting and ending a drag of something already picked (the 3D view uses these too) ---
    beginMove(type, obj, p) {
      const scene = this.scene;
      this.drag = { kind: 'move', type, obj, start: p, orig: Object.assign({}, obj), moved: false };
      const app = this.app, many = app.state.multi && app.isPicked(type, obj.id) ? app.picked().filter((x) => x.type !== 'opening') : [];
      if (many.length) {
        // one of several picked things: they all move together, by the same whole steps (a plain click picks just this one)
        const moving = new Set(many.filter((x) => x.type === 'duct').map((x) => x.obj));
        this.drag.group = many.map((x) => ({ type: x.type, obj: x.obj, orig: Object.assign({}, x.obj),
          ends: x.type === 'device' && (x.obj.kind === 'ahu' || x.obj.kind === 'register' || x.obj.kind === 'riser') ? S.ductEndsOn(scene, x.obj).filter((en) => !moving.has(en.duct)).map((en) => ({ en, x: en.x, y: en.y })) : [] }));
        this.drag.ref = { type, id: obj.id };
        return;
      }
      // duct ends on a unit or register go where it goes; the neighbours of a duct stay joined to it
      if (type === 'device' && (obj.kind === 'ahu' || obj.kind === 'register' || obj.kind === 'riser')) this.drag.ends = S.ductEndsOn(scene, obj);
      else if (type === 'duct') this.drag.ends = S.ductEndsAt(scene, obj.x1, obj.y1, obj).concat(S.ductEndsAt(scene, obj.x2, obj.y2, obj));
    }
    beginTurn(d) {
      const a = d.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
      // duct ends on an air handler turn with it: remember where they sit on the unit
      const ends = d.kind === 'ahu' ? S.ductEndsOn(this.scene, d).map((en) => Object.assign(en, { lx: (en.x - d.x) * c + (en.y - d.y) * s, ly: -(en.x - d.x) * s + (en.y - d.y) * c })) : [];
      this.drag = { kind: 'rotate', obj: d, moved: false, ends };
    }
    endDrag() {
      const dr = this.drag; this.drag = null;
      if (dr && dr.moved) this.app.commit();
      return !!(dr && dr.moved);
    }

    // The round handle that turns the selected device: where it is, and whether p is on it.
    turnHandle() {
      const app = this.app, sel = app.getSelected();
      if (!sel || app.state.multi || app.state.sel.type !== 'device' || sel.kind === 'sensor') return null;
      const a = sel.angle * Math.PI / 180, r = sel.w / 2 + 22 / this.sc();
      return { d: sel, x: sel.x + Math.cos(a) * r, y: sel.y + Math.sin(a) * r };
    }
    onTurnHandle(p) {
      const h = this.turnHandle();
      return h && Math.hypot(this.px(p.x - h.x), this.px(p.y - h.y)) < 11 ? h : null;
    }

    // --- pointer -------------------------------------------------------------
    // (at: the point, when another view is handing it in)
    onDown(e, at) {
      const p = at || this.pos(e);
      if (!at) this.canvas.setPointerCapture(e.pointerId);
      if (!at && (e.button === 1 || e.button === 2)) {
        const v = this.app.state.view;
        this.pan = { sx: p.sx, sy: p.sy, vx: v.x, vy: v.y, moved: false, button: e.button };
        return;
      }
      if (e.button !== 0) return;
      const app = this.app, scene = this.scene, tool = this.tool, opts = app.state.toolOpts;

      if (tool === 'select') {
        const sel = app.getSelected();
        const turn = this.onTurnHandle(p);
        if (turn) { this.beginTurn(turn.d); this.canvas.style.cursor = 'grabbing'; return; }
        if (sel && !app.state.multi && app.state.sel.type === 'wall') {
          for (const which of [1, 2]) {
            const ex = which === 1 ? sel.x1 : sel.x2, ey = which === 1 ? sel.y1 : sel.y2;
            if (Math.hypot(this.px(p.x - ex), this.px(p.y - ey)) < 9) { this.drag = { kind: 'end', wall: sel, which, moved: false }; return; }
          }
        }
        if (sel && !app.state.multi && app.state.sel.type === 'duct') {
          for (const which of [1, 2]) {
            const ex = which === 1 ? sel.x1 : sel.x2, ey = which === 1 ? sel.y1 : sel.y2;
            if (Math.hypot(this.px(p.x - ex), this.px(p.y - ey)) < 9) {
              // the register on this end comes along with it
              const reg = scene.devices.find((d) => d.kind === 'register' && S.Ducts.inDevice(d, ex, ey, 0.6 * scene.dx) != null) || null;
              this.drag = { kind: 'dend', duct: sel, which, mates: S.ductEndsAt(scene, ex, ey, sel), reg, moved: false }; return;
            }
          }
        }
        const hit = this.hitTest(p);
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          // Shift or Ctrl: add a thing to what is picked, or take it out; Shift over empty air drags a box around more
          if (hit) app.togglePick({ type: hit.type, id: hit.obj.id });
          else if (!at && e.shiftKey) this.box = { x1: p.x, y1: p.y, x2: p.x, y2: p.y };
          return;
        }
        if (hit) {
          if (!(app.state.multi && app.isPicked(hit.type, hit.obj.id))) app.select({ type: hit.type, id: hit.obj.id });
          this.beginMove(hit.type, hit.obj, p);
        } else if (this.nearCut(p)) this.drag = { kind: 'cut', moved: false };       // the dashed line the Side view looks along
        else {
          // empty air: dragging moves the view; a plain click picks the room it belongs to
          const v = app.state.view;
          this.pan = { sx: p.sx, sy: p.sy, vx: v.x, vy: v.y, moved: false, button: 0, world: p };
        }
      } else if (tool === 'erase') {
        const hit = this.hitTest(p);
        if (hit) { app.removeItem(hit.type, hit.obj.id); this.hover = null; }
      } else if (tool === 'wall') {
        if (!this.wall) {
          const sp = this.snapPt(p, e);
          this.wall = { x1: sp.x, y1: sp.y, x2: sp.x, y2: sp.y, chain: false, pressed: true };
        } else if (this.wall.chain) {
          const end = this.wallEnd({ x: this.wall.x1, y: this.wall.y1 }, p, e);
          if (Math.hypot(end.x - this.wall.x1, end.y - this.wall.y1) >= 2 * scene.dx - 1e-6) {
            S.addWall(scene, this.wall.x1, this.wall.y1, end.x, end.y, opts.wallMat, this.app.newWallT(), opts.wallR);
            app.commit();
            this.wall = { x1: end.x, y1: end.y, x2: end.x, y2: end.y, chain: true, pressed: false };
          }
        }
        this.updateGhost(p, e);
      } else if (tool === 'duct') {
        if (!this.duct) {
          const sp = this.ductSnap(p, e);
          this.duct = { x1: sp.x, y1: sp.y, x2: sp.x, y2: sp.y, chain: false, pressed: true, lastDuct: null };
        } else if (this.duct.chain) {
          const end = this.ductEnd({ x: this.duct.x1, y: this.duct.y1 }, p, e);
          if (Math.hypot(end.x - this.duct.x1, end.y - this.duct.y1) >= 2 * scene.dx - 1e-6) {
            const k = this.addDuct(this.duct.x1, this.duct.y1, end.x, end.y);
            app.commit();
            // arriving at a unit, a register or another duct ends the run; otherwise carry on from here
            if (end.magnet) { this.duct = null; this.ghost = null; }
            else this.duct = { x1: end.x, y1: end.y, x2: end.x, y2: end.y, chain: true, pressed: false, lastDuct: k };
          }
        }
        this.updateGhost(p, e);
      } else if (tool === 'room') {
        if (app.roomSize()) {
          // a room of a typed size: one click puts it down
          this.updateGhost(p, e);
          const g = this.ghost;
          if (g && g.type === 'room') { S.addRoom(scene, g.x1, g.y1, g.x2, g.y2, opts.wallMat, this.app.newWallT(), opts.wallR); app.commit(); }
          return;
        }
        const sp = this.snapPt(p, e);
        this.room = { x1: sp.x, y1: sp.y, x2: sp.x, y2: sp.y };
        this.updateGhost(p, e);
      } else if (tool === 'blueprint') {
        const b = scene.blueprint;
        if (app.state.bpScale && b) {
          // two clicks on the picture, on the ends of a length that is known (points are taken as clicked: no grid)
          if (!this.bpPts || this.bpPts.done) this.bpPts = { x1: p.x, y1: p.y, x2: p.x, y2: p.y, done: false };
          else if (Math.hypot(this.px(p.x - this.bpPts.x1), this.px(p.y - this.bpPts.y1)) > 6) { this.bpPts.x2 = p.x; this.bpPts.y2 = p.y; this.bpPts.done = true; app.askBlueprintScale(this.bpPts); }
          this.updateGhost(p, e);
        } else if (b && app.blueprintShown() && S.inBlueprint(b, p.x, p.y)) this.drag = { kind: 'bp', start: p, cx: b.cx, cy: b.cy, moved: false };
        else { const v = app.state.view; this.pan = { sx: p.sx, sy: p.sy, vx: v.x, vy: v.y, moved: false, button: 0 }; }
      } else if (S.OPENING_TOOLS[tool]) {
        const near = this.nearestWall(p);
        if (near) this.opDrag = { wall: near.wall, s0: near.s };
        this.updateGhost(p, e);
      } else if (tool === 'measure') {
        const sp = this.snapPt(p, { altKey: true });
        this.measure = { x1: sp.x, y1: sp.y, x2: sp.x, y2: sp.y, pressed: true };
        this.updateGhost(p, e);
      } else if (S.DEVICES[tool]) {
        if (tool === 'sensor' && !app.canAddSensor()) { app.setTool('select'); return; }
        const g = this.deviceGhost(p, e);
        const d = S.addDevice(scene, tool, g.x, g.y, g.angle, g.mounted === 'over' ? { h: g.h, z: g.z } : null);
        app.commit();
        if (tool === 'sensor') app.onSensorPlaced();
        app.setTool('select');
        app.select({ type: 'device', id: d.id });
        this.ghost = null;
      }
    }

    onMove(e, at) {
      const p = at || this.pos(e), app = this.app;
      this.last = { p, alt: e.altKey, shift: e.shiftKey };
      app.state.cursor = { x: p.x, y: p.y };
      if (this.pan) {
        const v = app.state.view, ddx = p.sx - this.pan.sx, ddy = p.sy - this.pan.sy;
        if (Math.abs(ddx) + Math.abs(ddy) > 3) this.pan.moved = true;
        if (this.pan.moved) { v.x = this.pan.vx - ddx / v.scale; v.y = this.pan.vy - ddy / v.scale; app.renderer.viewChanged(); }
        return;
      }
      if (this.box) { this.box.x2 = p.x; this.box.y2 = p.y; this.ghost = { type: 'box', x1: this.box.x1, y1: this.box.y1, x2: p.x, y2: p.y }; return; }
      if (this.drag) { this.doDrag(p, e); return; }
      this.updateGhost(p, e);
      if (this.tool === 'select' || this.tool === 'erase') {
        this.hoverHandle = this.tool === 'select' && !!this.onTurnHandle(p);
        this.hover = this.hoverHandle ? null : this.hitTest(p);
        this.hoverCut = this.tool === 'select' && !this.hover && !this.hoverHandle && this.nearCut(p);
        this.canvas.style.cursor = this.hoverHandle ? 'grab' : this.hover ? (this.tool === 'erase' ? 'pointer' : 'move') : this.hoverCut ? (S.cutOf(this.scene).dir === 'x' ? 'ns-resize' : 'ew-resize') : 'default';
      } else if (this.tool === 'blueprint') {
        const b = this.scene.blueprint;
        this.hover = null; this.hoverHandle = false;
        this.canvas.style.cursor = app.state.bpScale ? 'crosshair' : b && app.blueprintShown() && S.inBlueprint(b, p.x, p.y) ? 'move' : 'default';
      } else { this.hover = null; this.hoverHandle = false; this.canvas.style.cursor = 'crosshair'; }
    }

    updateGhost(p, e) {
      const tool = this.tool, opts = this.app.state.toolOpts;
      if (tool === 'wall') {
        if (this.wall) {
          const end = this.wallEnd({ x: this.wall.x1, y: this.wall.y1 }, p, e);
          this.wall.x2 = end.x; this.wall.y2 = end.y;
          this.ghost = { type: 'wall', x1: this.wall.x1, y1: this.wall.y1, x2: end.x, y2: end.y, t: this.app.newWallT() };
        } else {
          const sp = this.snapPt(p, e);
          this.ghost = { type: 'wall', x1: sp.x, y1: sp.y, x2: sp.x, y2: sp.y, t: this.app.newWallT() };
        }
      } else if (tool === 'duct') {
        const o = opts.duct, size = o.size || 0.2;
        if (this.duct) {
          const end = this.ductEnd({ x: this.duct.x1, y: this.duct.y1 }, p, e);
          this.duct.x2 = end.x; this.duct.y2 = end.y;
          this.ghost = { type: 'duct', x1: this.duct.x1, y1: this.duct.y1, x2: end.x, y2: end.y, size, magnet: end.magnet, drawing: true };
        } else {
          const sp = this.ductSnap(p, e);
          this.ghost = { type: 'duct', x1: sp.x, y1: sp.y, x2: sp.x, y2: sp.y, size, magnet: sp.magnet, drawing: false };
        }
      } else if (tool === 'room') {
        const sized = this.app.roomSize();
        if (this.room) {
          const sp = this.snapPt(p, e);
          this.room.x2 = sp.x; this.room.y2 = sp.y;
          this.ghost = { type: 'room', x1: this.room.x1, y1: this.room.y1, x2: sp.x, y2: sp.y, t: this.app.newWallT() };
        } else if (sized) {
          // a room of a typed size hangs from the pointer by its top left corner, kept inside the field
          const sp = this.snapPt(p, e), W = S.sceneW(this.scene), H = S.sceneH(this.scene);
          const x1 = r4(Math.max(0, Math.min(W - sized.w, sp.x))), y1 = r4(Math.max(0, Math.min(H - sized.h, sp.y)));
          this.ghost = { type: 'room', x1, y1, x2: r4(x1 + sized.w), y2: r4(y1 + sized.h), t: this.app.newWallT() };
        } else this.ghost = null;
      } else if (tool === 'blueprint') {
        const q = this.bpPts;
        this.ghost = q && this.app.state.bpScale ? { type: 'scale', x1: q.x1, y1: q.y1, x2: q.done ? q.x2 : p.x, y2: q.done ? q.y2 : p.y, done: q.done } : null;
      } else if (S.OPENING_TOOLS[tool]) {
        let wall, s;
        if (this.opDrag) { wall = this.opDrag.wall; s = S.projectOnWall(wall, p.x, p.y).s; }
        else { const near = this.nearestWall(p); if (near) { wall = near.wall; s = near.s; } }
        if (wall) {
          const g = this.openingAt(wall, s, S.openingDefault(this.scene, tool), this.opDrag);
          this.ghost = { type: 'opening', wall, pos: g.pos, w: g.w, kind: S.OPENING_TOOLS[tool], dock: tool === 'dock', valid: g.valid };
        } else this.ghost = null;
      } else if (tool === 'measure') {
        const m = this.measure;
        if (m && m.pressed) { const sp = this.snapPt(p, { altKey: true }); m.x2 = sp.x; m.y2 = sp.y; }
        this.ghost = m ? { type: 'measure', x1: m.x1, y1: m.y1, x2: m.x2, y2: m.y2 } : null;
      } else if (S.DEVICES[tool]) {
        this.ghost = { type: 'device', d: this.deviceGhost(p, e) };
      } else this.ghost = null;
    }

    doDrag(p, e) {
      const app = this.app, scene = this.scene, dr = this.drag, dx = scene.dx, st = S.editStep(scene);
      const sn = (v) => r4(Math.round(v / st) * st);
      if (dr.kind === 'rotate') {
        const d = dr.obj;
        if (Math.hypot(this.px(p.x - d.x), this.px(p.y - d.y)) < 6) return;
        let deg = Math.atan2(p.y - d.y, p.x - d.x) * 180 / Math.PI;
        deg = e.shiftKey ? Math.round(deg) : Math.round(deg / 15) * 15;
        deg = ((deg % 360) + 360) % 360;
        if (deg === d.angle) return;
        d.angle = deg; dr.moved = true;
        const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
        for (const en of dr.ends || []) S.setDuctEnd(en, r4(d.x + en.lx * c - en.ly * s), r4(d.y + en.lx * s + en.ly * c));
        app.markDirty();
        return;
      }
      if (dr.kind === 'bp') {
        // the blueprint picture slides freely: line a corner of its building up with the grid
        const b = scene.blueprint;
        if (!b || (!dr.moved && Math.hypot(this.px(p.x - dr.start.x), this.px(p.y - dr.start.y)) < 3)) return;
        b.cx = dr.cx + p.x - dr.start.x; b.cy = dr.cy + p.y - dr.start.y; dr.moved = true;
        return;
      }
      if (dr.kind === 'cut') {
        const c = S.cutOf(scene), at = S.snapCut(scene, c.dir === 'x' ? this.clampY(p.y) : this.clampX(p.x));
        if (scene.cut && at === c.at) return;
        scene.cut = { dir: c.dir, at }; dr.moved = true; app.cutChanged();
        return;
      }
      if (dr.kind === 'dend') {
        const k = dr.duct, other = dr.which === 1 ? { x: k.x2, y: k.y2 } : { x: k.x1, y: k.y1 };
        // (its neighbours at this end come along, so they are left out of the snapping)
        const end = this.ductEnd(other, p, e, [k].concat(dr.mates.map((m) => m.duct)), dr.reg);
        if (Math.hypot(end.x - other.x, end.y - other.y) < 2 * dx - 1e-6) return;
        const before = dr.which === 1 ? [k.x1, k.y1] : [k.x2, k.y2];
        if (before[0] === end.x && before[1] === end.y) return;
        S.setDuctEnd({ duct: k, which: dr.which }, end.x, end.y);
        for (const m of dr.mates) S.setDuctEnd(m, end.x, end.y);
        if (dr.reg && !end.magnet) { dr.reg.x = end.x; dr.reg.y = end.y; }
        dr.moved = true; app.markDirty();
        return;
      }
      if (dr.kind === 'end') {
        const w = dr.wall, other = dr.which === 1 ? { x: w.x2, y: w.y2 } : { x: w.x1, y: w.y1 };
        const end = this.wallEnd(other, p, e, w);
        if (Math.hypot(end.x - other.x, end.y - other.y) < 2 * dx - 1e-6) return;
        const before = dr.which === 1 ? [w.x1, w.y1] : [w.x2, w.y2];
        if (before[0] === end.x && before[1] === end.y) return;
        if (dr.which === 1) {
          // openings are measured from the start: keep them where they are in the room
          const shift = S.wallLen(w);
          w.x1 = end.x; w.y1 = end.y;
          const d = S.wallLen(w) - shift;
          for (const o of scene.openings) if (o.wall === w.id) o.pos = r4(o.pos + d);
        } else { w.x2 = end.x; w.y2 = end.y; }
        this.fitOpenings(w);
        dr.moved = true; app.markDirty();
        return;
      }
      const ddx = p.x - dr.start.x, ddy = p.y - dr.start.y;
      if (!dr.moved && Math.hypot(this.px(ddx), this.px(ddy)) < 4) return;
      if (dr.group) {
        // several things together: the same whole steps for each, and none of them out of the field
        const W = S.sceneW(scene), H = S.sceneH(scene);
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        const see = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
        for (const it of dr.group) { const q = it.orig; if (it.type === 'device') see(q.x, q.y); else { see(q.x1, q.y1); see(q.x2, q.y2); } }
        const mx = Math.max(-x0, Math.min(W - x1, this.snap(ddx, e.altKey))), my = Math.max(-y0, Math.min(H - y1, this.snap(ddy, e.altKey)));
        if (mx === dr.mx && my === dr.my) return;
        dr.mx = mx; dr.my = my;
        for (const it of dr.group) {
          const g = it.obj, q = it.orig;
          if (it.type === 'device') { g.x = r4(q.x + mx); g.y = r4(q.y + my); for (const z of it.ends) S.setDuctEnd(z.en, r4(z.x + mx), r4(z.y + my)); }
          else { g.x1 = r4(q.x1 + mx); g.y1 = r4(q.y1 + my); g.x2 = r4(q.x2 + mx); g.y2 = r4(q.y2 + my); }
        }
        dr.moved = true; app.markDirty();
        return;
      }
      const o = dr.obj, orig = dr.orig;
      if (dr.type === 'device') {
        let nx = this.clampX(sn(orig.x + ddx)), ny = this.clampY(sn(orig.y + ddy)), na = o.angle;
        // a thing that lives on a wall clicks to the wall it is dragged to (Alt lets go of the wall)
        const m = e.altKey ? null : S.mountAt(scene, S.lookOf(o), orig.x + ddx, orig.y + ddy, this.isRoom(), { w: o.w, h: o.h });
        if (m) { nx = m.x; ny = m.y; na = m.angle; }
        if (nx === o.x && ny === o.y && na === o.angle) return;
        o.x = nx; o.y = ny; o.angle = na;
        for (const en of dr.ends || []) S.setDuctEnd(en, r4(en.x + nx - orig.x), r4(en.y + ny - orig.y));
      } else if (dr.type === 'duct') {
        const W = S.sceneW(scene), H = S.sceneH(scene);
        let mx = sn(ddx), my = sn(ddy);
        mx = Math.max(-Math.min(orig.x1, orig.x2), Math.min(W - Math.max(orig.x1, orig.x2), mx));
        my = Math.max(-Math.min(orig.y1, orig.y2), Math.min(H - Math.max(orig.y1, orig.y2), my));
        const nx1 = r4(orig.x1 + mx), ny1 = r4(orig.y1 + my);
        if (nx1 === o.x1 && ny1 === o.y1) return;
        o.x1 = nx1; o.y1 = ny1; o.x2 = r4(orig.x2 + mx); o.y2 = r4(orig.y2 + my);
        for (const en of dr.ends || []) S.setDuctEnd(en, r4(en.x + mx), r4(en.y + my));
      } else if (dr.type === 'wall') {
        const W = S.sceneW(scene), H = S.sceneH(scene);
        let mx = this.snap(ddx, e.altKey), my = this.snap(ddy, e.altKey);
        mx = Math.max(-Math.min(orig.x1, orig.x2), Math.min(W - Math.max(orig.x1, orig.x2), mx));
        my = Math.max(-Math.min(orig.y1, orig.y2), Math.min(H - Math.max(orig.y1, orig.y2), my));
        const nx1 = r4(orig.x1 + mx), ny1 = r4(orig.y1 + my);
        if (nx1 === o.x1 && ny1 === o.y1) return;
        o.x1 = nx1; o.y1 = ny1; o.x2 = r4(orig.x2 + mx); o.y2 = r4(orig.y2 + my);
      } else {
        const w = S.wallById(scene, o.wall);
        if (!w) return;
        const g = this.openingAt(w, S.projectOnWall(w, p.x, p.y).s, o.w, null, o.id);
        if (!g.valid || g.w !== o.w || g.pos === o.pos) return;
        o.pos = g.pos;
      }
      dr.moved = true; app.markDirty();
    }

    // After a wall changes length, keep its openings on it (drop those that no longer fit).
    fitOpenings(w) {
      const scene = this.scene, L = S.wallLen(w), dx = scene.dx;
      scene.openings = scene.openings.filter((o) => {
        if (o.wall !== w.id) return true;
        if (o.w > L - 2 * dx + 1e-6) return false;
        o.pos = r4(Math.max(o.w / 2 + dx, Math.min(L - o.w / 2 - dx, o.pos)));
        return true;
      });
    }

    onUp(e, at) {
      const p = at || this.pos(e), app = this.app, scene = this.scene, opts = app.state.toolOpts;
      if (!at && this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
      if (this.box) {
        const bx = this.box; this.box = null; this.ghost = null;
        if (Math.hypot(this.px(bx.x2 - bx.x1), this.px(bx.y2 - bx.y1)) > 4) app.pickBox(bx.x1, bx.y1, bx.x2, bx.y2, true);
        return;
      }
      if (this.pan) {
        const pan = this.pan; this.pan = null;
        if (!pan.moved && pan.button === 2) this.cancel(true);
        else if (!pan.moved && pan.button === 0 && pan.world) app.select(app.roomAt(pan.world.x, pan.world.y) >= 0 ? { type: 'room', x: pan.world.x, y: pan.world.y } : null);
        return;
      }
      if (this.drag) {
        const dr = this.drag; this.drag = null;
        if (dr.kind === 'rotate') this.canvas.style.cursor = 'grab';
        // a plain click on the cut line is a click on the room under it
        if (dr.kind === 'cut' && !dr.moved) app.select(app.roomAt(p.x, p.y) >= 0 ? { type: 'room', x: p.x, y: p.y } : null);
        if (dr.group && !dr.moved) app.select(dr.ref);      // a plain click on one of several picks just that one
        if (dr.moved) app.commit();
        return;
      }
      if (this.wall && this.wall.pressed) {
        this.wall.pressed = false;
        const w = this.wall;
        if (Math.hypot(w.x2 - w.x1, w.y2 - w.y1) >= 2 * scene.dx - 1e-6) {
          S.addWall(scene, w.x1, w.y1, w.x2, w.y2, opts.wallMat, this.app.newWallT(), opts.wallR);
          app.commit();
          this.wall = null;
        } else w.chain = true;   // a plain click: keep going point to point
        this.updateGhost(p, e);
      }
      if (this.duct && this.duct.pressed) {
        this.duct.pressed = false;
        const d = this.duct;
        if (Math.hypot(d.x2 - d.x1, d.y2 - d.y1) >= 2 * scene.dx - 1e-6) {
          // dragged out in one go: a single run, with a register on a loose end
          d.lastDuct = this.addDuct(d.x1, d.y1, d.x2, d.y2);
          app.commit();
          this.finishDuct();
        } else d.chain = true;   // a plain click: keep going point to point
        this.updateGhost(p, e);
      }
      if (this.measure && this.measure.pressed) {
        this.measure.pressed = false;
        if (this.measure.x1 === this.measure.x2 && this.measure.y1 === this.measure.y2) { this.measure = null; this.ghost = null; }
      }
      if (this.room) {
        const r = this.room; this.room = null;
        const x1 = Math.min(r.x1, r.x2), x2 = Math.max(r.x1, r.x2), y1 = Math.min(r.y1, r.y2), y2 = Math.max(r.y1, r.y2);
        if (x2 - x1 >= 4 * scene.dx - 1e-6 && y2 - y1 >= 4 * scene.dx - 1e-6) { S.addRoom(scene, x1, y1, x2, y2, opts.wallMat, this.app.newWallT(), opts.wallR); app.commit(); }
        this.ghost = null;
      }
      if (this.opDrag) {
        const g = this.ghost; this.opDrag = null;
        if (g && g.type === 'opening' && g.valid) {
          const o = S.addOpening(scene, g.wall, g.pos, g.w, g.kind, g.kind === 'vent', opts.glazing, { u: opts.winU, shgc: opts.winShgc });      // a vent is there to let air through: a new one is open
          if (g.kind === 'window' && S.isBasement(scene) && !S.isWalkout(S.basementOf(scene), g.wall)) { o.z1 = Math.round((scene.depth - 0.15) * 100) / 100; o.z0 = Math.round((o.z1 - 0.45) * 100) / 100; }      // (a basement window: a low one, up under the ceiling; on a walk-out side a window like any other)
          if (g.dock) o.dock = true;
          app.commit();
          app.select({ type: 'opening', id: o.id });
        } else if (g && g.type === 'opening') app.toast('That spot is too tight for a ' + (g.dock ? 'dock door' : g.kind) + '.');
        this.updateGhost(p, e);
      }
    }

    // (hit: the thing under the pointer, when another view has already found it)
    onDbl(e, hit) {
      if (this.tool === 'wall') { this.wall = null; this.ghost = null; return; }
      if (this.tool === 'duct') { this.finishDuct(); return; }
      if (this.tool !== 'select') return;
      if (hit === undefined) hit = this.hitTest(this.pos(e));
      if (!hit) return;
      if (hit.type === 'opening') { if (hit.obj.kind !== 'gap') { hit.obj.open = !hit.obj.open; this.app.commit(); } }      // (an opening with no door has nothing to shut)
      else if (hit.type === 'device' && hit.obj.kind !== 'sensor') { hit.obj.on = !hit.obj.on; this.app.commit(); }
    }

    onWheel(e) {
      e.preventDefault();
      const p = this.pos(e);
      this.app.zoomAt(p.sx, p.sy, Math.exp(-e.deltaY * 0.0015));
    }

    // Stop whatever is half done. Returns true if there was something to stop.
    cancel(fromPointer) {
      const busy = this.wall || this.room || this.opDrag || this.measure || this.duct || this.bpPts || this.app.state.bpScale;
      if (this.duct) this.finishDuct();
      this.wall = null; this.room = null; this.opDrag = null; this.measure = null; this.ghost = null; this.box = null;
      if (this.bpPts || this.app.state.bpScale) { this.bpPts = null; this.app.endBlueprintScale(); }
      if (busy) return true;
      if (this.tool !== 'select') { this.app.setTool('select'); return true; }
      if (!fromPointer && this.app.state.sel) { this.app.select(null); return true; }
      return false;
    }

    // The wall being drawn gets a typed length: from its start, the way the pointer is leading it, to the nearest
    // cell. The next wall carries on from its end. Returns the length it got (false if it could not be made).
    wallTyped(len) {
      const w = this.wall, scene = this.scene, dx = scene.dx, app = this.app;
      if (!w || !(len > 0)) return false;
      let ux = w.x2 - w.x1, uy = w.y2 - w.y1;
      const L = Math.hypot(ux, uy);
      if (L < 1e-6) { ux = 1; uy = 0; } else { ux /= L; uy /= L; }
      const st = S.editStep(scene), sn = (v, from) => r4(from + Math.round((v - from) / st) * st);      // (the length is kept to the step, from the wall's start)
      const x2 = this.clampX(sn(w.x1 + ux * len, w.x1)), y2 = this.clampY(sn(w.y1 + uy * len, w.y1)), got = Math.hypot(x2 - w.x1, y2 - w.y1);
      if (got < 2 * dx - 1e-6) return false;
      S.addWall(scene, w.x1, w.y1, x2, y2, app.state.toolOpts.wallMat, app.newWallT(), app.state.toolOpts.wallR);
      app.commit();
      this.wall = { x1: x2, y1: y2, x2, y2, chain: true, pressed: false };
      if (this.last) this.updateGhost(this.last.p, { altKey: false, shiftKey: false });
      return got;
    }

    rotate(dir) {
      const app = this.app;
      if (app.rotateSelected(dir)) return;
      if (S.DEVICES[this.tool]) {
        const o = app.state.toolOpts; o.angle = (((o.angle + dir * 45) % 360) + 360) % 360;
        if (this.ghost && this.ghost.type === 'device') this.ghost.d.angle = o.angle;
      }
    }

    onKey(e) {
      const t = e.target, app = this.app;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) {
        if (e.key === 'Escape' || e.key === 'Enter') t.blur();
        return;
      }
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (e.ctrlKey || e.metaKey) {
        if (key === 'z') { e.preventDefault(); if (e.shiftKey) app.redo(); else app.undo(); }
        else if (key === 'y') { e.preventDefault(); app.redo(); }
        else if (key === 's') { e.preventDefault(); app.saveFile(); }
        else if (key === 'd') { e.preventDefault(); app.duplicateSelected(); }
        else if (key === 'a') { e.preventDefault(); app.selectAll(); }
        else if (key === 'c') { if (!String(window.getSelection ? window.getSelection() : '')) { e.preventDefault(); app.copySelected(); } }      // (words marked on the page are copied as words)
        else if (key === 'x') { e.preventDefault(); app.cutSelected(); }
        else if (key === 'v') { e.preventDefault(); app.pasteClip(); }
        return;
      }
      if (e.altKey) return;
      // a number typed while a wall is being drawn is its length
      if (this.tool === 'wall' && this.wall && /^[0-9.]$/.test(key)) { e.preventDefault(); app.typeWallLength(key); return; }
      if (key === ' ') { e.preventDefault(); app.setPlaying(!app.state.playing); }
      else if (key === 'Escape') this.cancel(false);
      else if (key === 'Enter') { if (this.wall) { this.wall = null; this.ghost = null; } if (this.duct) this.finishDuct(); }
      else if (key === 'Delete' || key === 'Backspace') { e.preventDefault(); app.removeSelected(); }
      else if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown') {
        const m = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
        if (app.nudgeSelected(m[0], m[1])) e.preventDefault();
      }
      else if (key === 'r') this.rotate(e.shiftKey ? -1 : 1);
      else if (key === 'o') app.toggleSelected();
      else if (key === 'l') app.cycleLayer();
      else if (key === '1' || key === '2' || key === '3') app.setShow(key === '1' ? 'plan' : key === '2' ? 'side' : '3d');
      else if (key === '0' || key === 'Home') app.fitAny();
      else if (TOOL_KEYS[key]) { this.cancel(true); app.toolPicked(TOOL_KEYS[key]); app.setTool(TOOL_KEYS[key]); if (this.last) this.updateGhost(this.last.p, { altKey: false, shiftKey: false }); }
    }
  }

  window.AirEditor = { Editor };
})();

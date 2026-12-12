// Airflow Lab side view of a floor-plan building: an upright cut through it.
//
// The cut is a straight line across the floor plan (drawn there as a dashed line). This view
// stands on that line and looks across it: left to right is the distance along the line, up is
// height above the floor. It shows the air in that plane (from the 3D air when that is on),
// the walls the line crosses with their windows and doors at their heights, the equipment on
// and beyond the line, and the ducts above the ceiling. It is the same building as the floor
// plan and the 3D view; things can be picked here, and dragged up and down to set their height.
(function () {
  'use strict';
  const S = window.AirScene;
  const ACCENT = '#4cc2ff', SMOKE_K = 6;
  const NP = 420, TRAIL = 6;

  class CutView {
    constructor(canvas, app) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.app = app;
      this.cssW = 1; this.cssH = 1; this.dpr = 1;
      this.cam = { s0: 0, zTop: 3, scale: 60 }; this.fitted = '';
      this.img = document.createElement('canvas'); this.ictx = this.img.getContext('2d');
      this.hits = []; this.drag = null; this.hover = null;
      this.ghost = null;          // the thing a device tool is about to place here
      this.ps = new Float32Array(NP * TRAIL * 2); this.pl = new Float32Array(NP);
      canvas.addEventListener('pointerdown', (e) => this.onDown(e));
      canvas.addEventListener('pointermove', (e) => this.onMove(e));
      canvas.addEventListener('pointerup', (e) => this.onUp(e));
      canvas.addEventListener('pointercancel', () => { this.drag = null; });
      canvas.addEventListener('pointerleave', () => { this.hover = null; this.ghost = null; this.app.state.viewHover = null; });
      canvas.addEventListener('wheel', (e) => { e.preventDefault(); const r = canvas.getBoundingClientRect(); this.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
      canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    resize(w, h) {
      this.cssW = w; this.cssH = h; this.dpr = window.devicePixelRatio || 1;
      this.canvas.width = Math.max(1, Math.round(w * this.dpr)); this.canvas.height = Math.max(1, Math.round(h * this.dpr));
      this.fitted = '';
    }

    // ---- the cut --------------------------------------------------------------------------
    geom() {
      const scene = this.app.state.scene, sim = this.app.state.sim, cut = S.cutOf(scene), alongX = cut.dir === 'x';
      return {
        // (depth: the tallest ceiling; hAt: the ceiling height at a point of the plan, where rooms have their own)
        cut, alongX, span: alongX ? S.sceneW(scene) : S.sceneH(scene), depth: S.topHeight(scene, sim), hAt: (x, y) => S.heightAt(scene, sim, x, y),
        A: alongX ? (x, y) => x : (x, y) => y,                 // distance along the cut of a point of the plan
        C: alongX ? (x, y) => y : (x, y) => x,                 // which side of the cut it is on
        pt: alongX ? (s) => [s, cut.at] : (s) => [cut.at, s],  // the point of the plan at a distance along the cut
        // we look toward the top of the plan (cut across the page), or toward its right (cut down the page)
        beyond: alongX ? (c) => cut.at - c : (c) => c - cut.at,
      };
    }
    fit() {
      const scene = this.app.state.scene, g = this.geom();
      let lo = Infinity, hi = -Infinity;
      for (const w of scene.walls) { lo = Math.min(lo, g.A(w.x1, w.y1), g.A(w.x2, w.y2)); hi = Math.max(hi, g.A(w.x1, w.y1), g.A(w.x2, w.y2)); }
      if (!(hi > lo)) { lo = 0; hi = g.span; } else { lo = Math.max(0, lo - 0.7); hi = Math.min(g.span, hi + 0.7); }
      const R = this.app.state.sim.planRoof, roofOn = R && R.cells.length && this.app.state.roofShow !== 'off';
      // (a building of several storeys: down to the ground under the lowest, up to the ceiling of the highest)
      let under = 0, upTo = g.depth;
      { const n = S.storeyCount(scene), now = S.storeyNow(scene); if (n > 1) { under = S.storeyBase(scene, now); upTo = Math.max(upTo, S.storeyBase(scene, n - 1) + S.storeyPlan(scene, n - 1).depth - under + (now < n - 1 ? 0.6 : 0)); } }
      const zLo = -0.35 - under, zHi = upTo + (roofOn ? Math.max(0.9, 1.0 + Math.max(0, ...R.zones.map((z) => z.height), R.heel)) : 0.9);
      const scale = Math.min(this.cssW / (hi - lo), (this.cssH - 30) / (zHi - zLo));
      this.cam.scale = scale;
      this.cam.s0 = (lo + hi) / 2 - this.cssW / scale / 2;
      this.cam.zTop = (zLo + zHi) / 2 + this.cssH / scale / 2;
    }
    zoomAt(sx, sy, f) {
      const c = this.cam, s = c.s0 + sx / c.scale, z = c.zTop - sy / c.scale;
      c.scale = Math.max(12, Math.min(600, c.scale * f));
      c.s0 = s - sx / c.scale; c.zTop = z + sy / c.scale;
    }
    zoom(f) { this.zoomAt(this.cssW / 2, this.cssH / 2, f); }
    home() { this.fit(); }
    toWorld(sx, sy) { return { s: this.cam.s0 + sx / this.cam.scale, z: this.cam.zTop - sy / this.cam.scale }; }

    // ---- the air in the plane of the cut ----------------------------------------------------
    drawField(g) {
      const app = this.app, state = app.state, sim = state.sim, s3 = state.sim3, R2 = app.renderer, layer = state.layer;
      const lut = window.AirRender.LUT[layer], psy = S.psy;
      let lo = 0, hi = 1;
      if (layer === 'temp') { lo = R2.range.temp.lo; hi = R2.range.temp.hi; } else if (layer === 'speed') hi = R2.range.speed.hi;
      else if (layer === 'co2') hi = window.AirRender.CO2_SPAN; else if (layer === 'rh') hi = 100;
      else if (layer === 'pressure') { lo = R2.range.pressure.lo; hi = R2.range.pressure.hi; }
      const k = 255 / (hi - lo);
      const value3 = (c) => (layer === 'temp' ? s3.T[c] : layer === 'speed' ? s3.spd[c] : layer === 'smoke' ? s3.smoke[c] : layer === 'co2' ? s3.co2[c] : layer === 'rh' ? 100 * psy.rhOf(s3.T[c], s3.hum[c]) : s3.p[c]);
      const value2 = (c) => (layer === 'temp' ? sim.T[c] : layer === 'speed' ? sim.spd[c] : layer === 'smoke' ? sim.smoke[c] : layer === 'co2' ? sim.co2[c] : layer === 'rh' ? 100 * psy.rhOf(sim.T[c], sim.hum[c]) : sim.p[c]);
      const colour = (val) => { let idx = layer === 'smoke' ? 255 * (1 - Math.exp(-SMOKE_K * val)) : (val - lo) * k; idx = idx < 0 ? 0 : idx > 255 ? 255 : idx | 0; return lut[idx]; };
      let ns, nz, top;
      if (s3) {
        ns = g.alongX ? s3.nx : s3.ny; nz = s3.nz; top = nz * s3.h;
        const fixed = Math.max(0, Math.min((g.alongX ? s3.ny : s3.nx) - 1, Math.floor(g.cut.at / s3.h)));
        if (this.img.width !== ns || this.img.height !== nz) { this.img.width = ns; this.img.height = nz; }
        const im = this.ictx.createImageData(ns, nz), px = new Uint32Array(im.data.buffer);
        for (let kz = 0; kz < nz; kz++) for (let i = 0; i < ns; i++) {
          const c = g.alongX ? i + s3.nx * fixed + s3.sz * kz : fixed + s3.nx * i + s3.sz * kz;
          px[i + ns * (nz - 1 - kz)] = colour(value3(c));
        }
        this.ictx.putImageData(im, 0, 0);
      } else {
        // flat air: one value from floor to ceiling
        ns = g.alongX ? sim.nx : sim.ny; nz = 1; top = g.depth;
        const fixed = Math.max(0, Math.min((g.alongX ? sim.ny : sim.nx) - 1, Math.floor(g.cut.at / sim.dx)));
        if (this.img.width !== ns || this.img.height !== 1) { this.img.width = ns; this.img.height = 1; }
        const im = this.ictx.createImageData(ns, 1), px = new Uint32Array(im.data.buffer);
        let last = 0xff141c20;
        for (let i = 0; i < ns; i++) {
          const c = g.alongX ? i + sim.nx * fixed : fixed + sim.nx * i;
          if (!sim.solid[c]) last = colour(value2(c));
          px[i] = last;
        }
        this.ictx.putImageData(im, 0, 0);
      }
      // (the picture of the air reaches as high as the air does: with an attic in the 3D air, up past the ridge; the ceiling stays where it is)
      this.top = g.depth;
      const ctx = this.ctx;
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.img, this.X(0), this.Y(top), g.span * this.cam.scale, top * this.cam.scale);
    }
    // The other storeys of a building of several, where the cut passes through them: each as a band below or above
    // the storey shown (whose floor stays at height 0), with its floor, its ceilings, the walls the cut goes through
    // with the window or door in the way, the walls that lie in the cut, and its roof as a line. Its air is not
    // worked out, so its rooms are one plain colour. Nothing of it can be clicked here.
    // Stairs and open wells that the cut passes through: a gap in the floor they come through, and the flight of
    // steps down to the storey below. Every storey's are drawn (the ones above go by the roof's setting, as their storey does).
    drawWells(g) {
      const state = this.app.state, scene = state.scene, ctx = this.ctx, sc = this.cam.scale, n = S.storeyCount(scene);
      if (n < 2) return;
      const now = S.storeyNow(scene), X = (s) => this.X(s);
      let base = 0;
      const bases = []; for (let k = 0; k < n; k++) { bases.push(base); base += S.storeyPlan(scene, k).depth + S.FLOOR_T; }
      for (let k = 1; k < n; k++) {
        if (k > now && state.roofShow === 'off') continue;
        const plan = S.storeyPlan(scene, k), z0 = bases[k] - bases[now], drop = S.storeyPlan(scene, k - 1).depth + S.FLOOR_T, Y = (z) => this.Y(z + z0);
        for (const d of plan.devices) {
          if (d.kind !== 'well') continue;
          const a = d.angle * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
          let s0 = Infinity, s1 = -Infinity, b0 = Infinity, b1 = -Infinity;
          for (const [px, py] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
            const x = d.x + px * d.w / 2 * ca - py * d.h / 2 * sa, y = d.y + px * d.w / 2 * sa + py * d.h / 2 * ca, s = g.A(x, y), b = g.beyond(g.C(x, y));
            s0 = Math.min(s0, s); s1 = Math.max(s1, s); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
          }
          if (b0 > 0 || b1 < 0 || s1 - s0 < 1e-6) continue;      // (the cut does not pass through it)
          ctx.save();
          ctx.globalAlpha = d.on === false ? 0.45 : 1;
          // the hole: the floor and the ceiling under it give way
          if (d.on !== false) { ctx.fillStyle = '#263243'; ctx.fillRect(X(s0), Y(0) - 1, (s1 - s0) * sc, S.FLOOR_T * sc + Math.max(4, 0.1 * sc) + 2); }
          // the flight
          const steps = Math.max(3, Math.round(drop / 0.19)), rise = drop / steps, going = (s1 - s0) / steps;
          ctx.strokeStyle = '#e8d5b0'; ctx.lineWidth = Math.max(1.5, 0.03 * sc); ctx.lineJoin = 'miter';
          ctx.beginPath(); ctx.moveTo(X(s0), Y(0));
          for (let i = 0; i < steps; i++) { ctx.lineTo(X(s0 + going * i), Y(-rise * (i + 1))); ctx.lineTo(X(s0 + going * (i + 1)), Y(-rise * (i + 1))); }
          ctx.stroke();
          ctx.restore();
        }
      }
    }
    // A crawl space of its own, under the storey that stands on the ground: the space under that floor along the
    // cut, in the colour of its temperature, between its low walls of block, with its earth floor and a vent in
    // each wall where it has vents.
    drawCrawl(g) {
      const app = this.app, state = app.state, scene = state.scene, ctx = this.ctx, sc = this.cam.scale, K = S.crawlOf(scene);
      if (!K || scene.mode !== 'plan') return;
      const gk = S.groundStorey(scene), now = S.storeyNow(scene), st0 = now === gk ? null : S.storeySims(scene, state.sim)[gk], sm = now === gk ? state.sim : st0 && st0.sim, cr = sm && sm.crawl;
      if (!cr || !cr.uf) return;
      const z0 = (S.storeyCount(scene) > 1 ? S.storeyBase(scene, gk) : 0) - this.base, X = (s) => this.X(s), Y = (z) => this.Y(z + z0);
      const R2 = app.renderer, lut = window.AirRender.LUT.temp, lo = R2.range.temp.lo, kk = 255 / Math.max(0.5, R2.range.temp.hi - lo);
      const tempCol = (t) => { let q = (t - lo) * kk; q = q < 0 ? 0 : q > 255 ? 255 : q | 0; const v = lut[q]; return `rgb(${v & 255},${(v >> 8) & 255},${(v >> 16) & 255})`; };
      // the stretches of the cut that lie over it (a wall between two of its rooms does not part it)
      const over = (s) => { const p = g.pt(s), c = sm.cellAt(p[0], p[1]); return c >= 0 && cr.uf[c] > 0; }, step = sm.dx, runs = [];
      { let s0 = null; for (let s = step / 2; s < g.span + step; s += step) { const o = s < g.span && over(s); if (o && s0 == null) s0 = s - step / 2; else if (!o && s0 != null) { runs.push([s0, s - step / 2]); s0 = null; } } }
      for (let k = runs.length - 1; k > 0; k--) if (runs[k][0] - runs[k - 1][1] < 0.5) { runs[k - 1][1] = runs[k][1]; runs.splice(k, 1); }
      const now2 = S.crawlNow(sm), slab = Math.max(3, 0.1 * sc), wall = Math.max(3, 0.2 * sc), ventH = Math.min(0.2, 0.6 * K.out);
      for (const [a, b] of runs) {
        const x0 = X(a), x1 = X(b), yT = Y(0) + slab, yB = Y(-K.height);
        ctx.fillStyle = state.layer === 'temp' && now2 ? tempCol(now2.T) : '#222a36'; ctx.fillRect(x0, yT, x1 - x0, yB - yT);
        ctx.fillStyle = cr.damp ? '#35291f' : '#5a4d3f'; ctx.fillRect(x0, yB, x1 - x0, Math.max(2, 0.04 * sc));      // its earth floor (dark where it is damp)
        ctx.fillStyle = '#8b8a80'; ctx.fillRect(x0 - wall, Y(0), wall, yB - Y(0) + 2); ctx.fillRect(x1, Y(0), wall, yB - Y(0) + 2);      // its walls, under the building's
        if (K.per > 0 && ventH > 0.05) {
          // a vent in each wall, in the part above the ground
          const vy = Y(-(K.out - ventH) / 2);
          ctx.fillStyle = K.vents === 'open' ? '#0c1320' : '#4b545e';
          ctx.fillRect(x0 - wall, vy, wall, ventH * sc); ctx.fillRect(x1, vy, wall, ventH * sc);
        }
        if (now2 && x1 - x0 > 120) R2.label(ctx, 'Crawl space · ' + app.fmt.temp(now2.T, 0) + ' · ' + Math.round(now2.rh * 100) + '%', (x0 + x1) / 2, (yT + yB) / 2 - 8, 'center');
      }
    }
    drawStoreys(g) {
      const state = this.app.state, scene = state.scene, ctx = this.ctx, sc = this.cam.scale;
      this.base = 0;
      if (S.storeyCount(scene) < 2) return;
      const sts = S.storeySims(scene, state.sim), now = S.storeyNow(scene), base0 = sts[now].base;
      this.base = base0;
      const X = (s) => this.X(s);
      for (const st of sts) {
        if (st.live) continue;
        const z0 = st.base - base0, Y = (z) => this.Y(z + z0), ps = st.scene, sm = st.sim, coarse = S.isCoarse(ps);
        if (st.k > now && state.roofShow === 'off') continue;      // (the storeys above go by the roof's setting, as in 3D)
        // the rooms along the cut: plain air, a floor under them, a ceiling over them
        const roomAt = (s) => { const p = g.pt(s), c = sm.cellAt(p[0], p[1]); return c >= 0 ? sm.roomOf[c] : -1; };
        const runs = [];
        { let cur = -9, s0 = 0; const step = sm.dx; for (let s = step / 2; s < g.span + step; s += step) { const r = s < g.span ? roomAt(s) : -9; if (r !== cur) { if (cur >= 0) runs.push({ room: cur, s0, s1: s - step / 2 }); cur = r; s0 = s - step / 2; } } }
        const highOf = (room) => (sm.tall && room < sm.roomHigh.length ? sm.roomHigh[room] : ps.depth);
        for (const r of runs) {
          const h = highOf(r.room);
          ctx.fillStyle = '#263243'; ctx.fillRect(X(r.s0), Y(h), (r.s1 - r.s0) * sc, h * sc);
          ctx.fillStyle = '#4a4338'; ctx.fillRect(X(r.s0), Y(0), (r.s1 - r.s0) * sc, Math.max(3, 0.1 * sc));
          ctx.fillStyle = '#c9d1d9'; ctx.fillRect(X(r.s0), Y(h) - Math.max(2, 0.05 * sc), (r.s1 - r.s0) * sc, Math.max(2, 0.05 * sc));
        }
        // its walls
        for (const w0 of ps.walls) {
          const w = coarse ? Object.assign({}, w0, S.rasterLine(w0, ps.dx)) : w0, L = S.wallLen(w);
          if (L < 1e-6) continue;
          const half = S.rasterHalf(w.t, ps.dx), m = S.MATERIALS[w.mat] || S.MATERIALS.insulated;
          const a1 = g.A(w.x1, w.y1), a2 = g.A(w.x2, w.y2), c1 = g.C(w.x1, w.y1), c2 = g.C(w.x2, w.y2), prof = S.wallProfile(ps, sm, w);
          ctx.fillStyle = m.color;
          if (Math.abs(c2 - c1) < 1e-6) {
            if (Math.abs(g.beyond(c1)) > half + 1e-6) continue;
            for (const p of prof) { const sa = a1 + (a2 - a1) * p.s0 / L, sb = a1 + (a2 - a1) * p.s1 / L; ctx.fillRect(X(Math.min(sa, sb)), Y(p.top), Math.abs(sb - sa) * sc, p.top * sc); }
            continue;
          }
          const t = (g.cut.at - c1) / (c2 - c1);
          if (t < -half / L || t > 1 + half / L) continue;
          const s = a1 + t * (a2 - a1), sin = Math.abs(c2 - c1) / L, th = Math.min(4 * half, half / Math.max(0.25, sin)), pos = t * L;
          const o = ps.openings.find((q) => q.wall === w.id && pos >= q.pos - q.w / 2 && pos < q.pos + q.w / 2), run = prof.find((p) => pos >= p.s0 && pos <= p.s1), wt = run ? run.top : ps.depth;
          const x0 = X(s - th), x1 = X(s + th);
          if (!o) ctx.fillRect(x0, Y(wt), x1 - x0, wt * sc);
          else {
            const [q0, q1] = S.openingSpan(o, run ? run.low : ps.depth);
            ctx.fillRect(x0, Y(q0), x1 - x0, q0 * sc); ctx.fillRect(x0, Y(wt), x1 - x0, (wt - q1) * sc);
            if (!o.open && o.kind !== 'gap') { const tw = Math.max(2, 0.05 * sc); ctx.fillStyle = o.kind === 'door' && !S.doorOf(o).sun ? '#b07f4e' : o.kind === 'vent' ? '#59636f' : '#9fd4ff'; ctx.fillRect((x0 + x1) / 2 - tw / 2, Y(q1), tw, (q1 - q0) * sc); }
          }
        }
        // its roof, where it has one: the line of it along the cut
        const Rf = sm.planRoof;
        if (Rf && Rf.cells.length && state.roofShow !== 'off') {
          ctx.strokeStyle = '#a89684'; ctx.lineWidth = Math.max(2, 0.06 * sc); ctx.beginPath();
          let pen = false;
          for (let s = sm.dx / 2; s < g.span; s += sm.dx) {
            const p = g.pt(s), c = Rf.cellAt(p[0], p[1]);
            if (c < 0 || !Rf.cover[c]) { pen = false; continue; }
            const z = (sm.tall ? Rf.base[c] : ps.depth) + Rf.zAt(c, p[0], p[1]);
            if (pen) ctx.lineTo(X(s), Y(z)); else ctx.moveTo(X(s), Y(z));
            pen = true;
          }
          ctx.stroke();
        }
        // which storey this is
        if (runs.length) { ctx.fillStyle = 'rgba(232,237,242,0.75)'; ctx.font = '11px system-ui, sans-serif'; ctx.textBaseline = 'top'; ctx.textAlign = 'left'; ctx.fillText(st.name, X(runs[0].s0) + 6, Y(highOf(runs[0].room)) + 5); }
      }
    }
    // The stretches of a wall by the rooms beside it (S.wallProfile), and the height an opening's wall gives it.
    profile(w) { const st = this.app.state; return S.wallProfile(st.scene, st.sim, w); }
    openH(o) {
      const st = this.app.state, w = S.wallById(st.scene, o.wall);
      if (!w || !st.sim.tall) return st.scene.depth;
      const run = this.profile(w).find((p) => o.pos >= p.s0 && o.pos <= p.s1);
      return run ? run.low : st.scene.depth;
    }
    X(s) { return (s - this.cam.s0) * this.cam.scale; }
    Y(z) { return (this.cam.zTop - z) * this.cam.scale; }

    // Draw one frame.
    frame(dtFrame, dtVis) {
      const app = this.app, state = app.state, scene = state.scene, sim = state.sim, ctx = this.ctx, g = this.geom();
      this.t = (this.t || 0) + (state.playing ? dtFrame || 0 : 0);
      const key = scene.name + '|' + g.cut.dir + '|' + S.sceneW(scene).toFixed(2) + '|' + this.cssW + 'x' + this.cssH + '|' + scene.walls.length + '|' + (scene.roof ? scene.roof.kind + scene.roof.pitch : '') + state.roofShow + '|' + S.storeyNow(scene) + '/' + S.storeyCount(scene);
      if (key !== this.fitted) { this.fitted = key; this.fit(); }
      const sc = this.cam.scale, X = (s) => this.X(s), Y = (z) => this.Y(z), dp = g.depth;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#0c1320'; ctx.fillRect(0, 0, this.cssW, this.cssH);
      this.drawField(g);
      const top = this.top, hits = this.hits = [];
      const isSel = (type, id) => this.app.isPicked(type, id);
      const hit = (type, obj, x0, y0, x1, y1, drag) => !obj.ghost && hits.push({ type, obj, x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1), drag });
      const outline = (x0, y0, x1, y1) => { ctx.strokeStyle = ACCENT; ctx.lineWidth = 2; ctx.strokeRect(Math.min(x0, x1) - 3, Math.min(y0, y1) - 3, Math.abs(x1 - x0) + 6, Math.abs(y1 - y0) + 6); };

      // the ground, the floor, and the ceiling over the rooms
      // (the ground is under the lowest storey: this.base below the floor of the storey shown)
      this.base = S.storeyCount(scene) > 1 ? S.storeyBase(scene, S.storeyNow(scene)) : 0;
      // (with a basement the ground lies higher than the lowest floor: gz is its height above the floor of the storey shown)
      const gz = S.groundLevel(scene) - this.base;
      // (a basement whose walls stand in the ground by different amounts, a walk-out side: how high the ground lies at each cell, sim.below.gz)
      const bsim = S.hasBasement(scene) ? (S.isBasement(scene) ? sim : S.storeySims(scene, sim)[0].sim) : null, gzs = bsim && bsim.below ? bsim.below.gz : null;
      if (gzs) {
        // the ground along the cut: outside the basement at the height its nearest outside wall says, under it below its floor
        const step = sim.dx, low = -this.base, hs = [];
        for (let s = step / 2; s < g.span; s += step) { const p = g.pt(s), c = bsim.cellAt(p[0], p[1]); hs.push(c < 0 ? gz : bsim.roomOf[c] === -2 ? gzs[c] - this.base : null); }
        ctx.fillStyle = '#1f1a15'; ctx.fillRect(0, Y(low), this.cssW, this.cssH - Y(low));
        const col = (x0, x1, h) => { if (h == null || x1 <= x0) return; ctx.fillStyle = '#1f1a15'; ctx.fillRect(x0, Y(h), x1 - x0 + 0.6, (h - low) * sc + 1); ctx.fillStyle = '#5f8f4a'; ctx.fillRect(x0, Y(h), x1 - x0 + 0.6, 2); };
        for (let k = 0; k < hs.length; k++) col(X(k * step), X((k + 1) * step), hs[k]);
        const first = hs.find((h) => h != null), last = hs.slice().reverse().find((h) => h != null);
        col(0, X(0), hs[0] != null ? hs[0] : first == null ? gz : first); col(X(g.span), this.cssW, hs[hs.length - 1] != null ? hs[hs.length - 1] : last == null ? gz : last);
      } else {
      ctx.fillStyle = '#1f1a15'; ctx.fillRect(0, Y(Math.min(gz, 0)), this.cssW, this.cssH - Y(Math.min(gz, 0)));
      if (gz > 0) {
        // the basement is the storey shown: the ground stands round it, up its walls
        const step = sim.dx, isOut = (s) => { const p = g.pt(s), c = sim.cellAt(p[0], p[1]); return c < 0 || sim.roomOf[c] === -2; };
        const earth = (x0, x1) => { if (x1 > x0) { ctx.fillStyle = '#1f1a15'; ctx.fillRect(x0, Y(gz), x1 - x0, gz * sc + 1); ctx.fillStyle = '#5f8f4a'; ctx.fillRect(x0, Y(gz), x1 - x0, 2); } };
        let s0 = null;
        for (let s = step / 2; s < g.span + step; s += step) { const o = s < g.span && isOut(s); if (o && s0 == null) s0 = s - step / 2; else if (!o && s0 != null) { earth(X(s0), X(s - step / 2)); s0 = null; } }
        earth(0, X(0)); earth(X(g.span), this.cssW);
      } else { ctx.fillStyle = '#5f8f4a'; ctx.fillRect(0, Y(gz), this.cssW, 2); }
      }
      this.drawStoreys(g);
      this.drawCrawl(g);
      const roomAtS = (s) => { const p = g.pt(s), c = sim.cellAt(p[0], p[1]); return c >= 0 ? sim.roomOf[c] : -1; };
      const runs = [];                       // stretches of the cut that lie in one room
      { let cur = -9, s0 = 0; const step = sim.dx; for (let s = step / 2; s < g.span + step; s += step) { const r = s < g.span ? roomAtS(s) : -9; if (r !== cur) { if (cur >= 0) runs.push({ room: cur, s0, s1: s - step / 2 }); cur = r; s0 = s - step / 2; } } }
      ctx.fillStyle = '#4a4338';
      for (const r of runs) ctx.fillRect(X(r.s0), Y(0), (r.s1 - r.s0) * sc, Math.max(3, 0.1 * sc));
      const highOf = (room) => (sim.tall && room < sim.roomHigh.length ? sim.roomHigh[room] : top);
      // (flat air is one value from floor to ceiling: over a room lower than the tallest, the picture stops at its ceiling)
      if (sim.tall && !state.sim3) { ctx.fillStyle = '#0c1320'; for (const r of runs) if (highOf(r.room) < top - 1e-6) ctx.fillRect(X(r.s0), Y(top), (r.s1 - r.s0) * sc, (top - highOf(r.room)) * sc); }
      ctx.fillStyle = '#c9d1d9';
      for (const r of runs) ctx.fillRect(X(r.s0), Y(highOf(r.room)) - Math.max(2, 0.05 * sc), (r.s1 - r.s0) * sc, Math.max(2, 0.05 * sc));

      this.drawRoof(g, hit, isSel, outline);
      this.drawWells(g);

      // walls: crossed by the cut (upright bars), lying in it (seen face on), and the far wall of each room (its openings, faintly)
      const openingBox = (o, sA, sB, alpha, tagged) => {
        const [z0, z1] = S.openingSpan(o, this.openH(o)), x0 = X(sA), x1 = X(sB), y0 = Y(z1), y1 = Y(z0);
        ctx.globalAlpha = alpha;
        if (o.kind === 'gap') { ctx.fillStyle = 'rgba(224,185,140,0.10)'; ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.strokeStyle = '#e0b98c'; }      // nothing in it: the way through, lightly marked
        else if (o.kind === 'door' && !S.doorOf(o).sun) { ctx.fillStyle = o.open ? 'rgba(176,127,78,0.25)' : '#b07f4e'; ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.strokeStyle = '#5a3a18'; }      // (a glass door is drawn as glass, below)
        else if (o.kind === 'vent') { ctx.fillStyle = o.open ? 'rgba(90,100,112,0.3)' : '#59636f'; ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.strokeStyle = '#c9d1d9'; }
        else { ctx.fillStyle = o.open ? 'rgba(159,212,255,0.15)' : 'rgba(159,212,255,0.55)'; ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.strokeStyle = '#e8edf2'; }
        ctx.lineWidth = 1.5; ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
        if (o.kind === 'window' && !o.open && x1 - x0 > 14) { ctx.beginPath(); ctx.moveTo((x0 + x1) / 2, y0); ctx.lineTo((x0 + x1) / 2, y1); ctx.stroke(); }
        ctx.globalAlpha = 1;
        if (tagged) { hit('opening', o, x0, y0, x1, y1, 'opening'); if (isSel('opening', o.id)) outline(x0, y0, x1, y1); }
      };
      for (const w0 of scene.walls) {
        const w = S.isCoarse(scene) ? Object.assign({}, w0, S.rasterLine(w0, scene.dx)) : w0;      // (on the big cells: where the grid has it)
        const L = S.wallLen(w); if (L < 1e-6) continue;
        const half = S.rasterHalf(w.t, scene.dx), m = S.MATERIALS[w.mat] || S.MATERIALS.insulated;
        const a1 = g.A(w.x1, w.y1), a2 = g.A(w.x2, w.y2), c1 = g.C(w.x1, w.y1), c2 = g.C(w.x2, w.y2);
        const ops = scene.openings.filter((o) => o.wall === w.id);
        const sOf = (pos) => a1 + (a2 - a1) * pos / L;            // along-cut place of a point of the wall
        if (Math.abs(c2 - c1) < 1e-6) {
          // runs the same way as the cut
          const dist = g.beyond(c1);
          if (Math.abs(dist) <= half + 1e-6) {
            // the cut lies in this wall: its whole face
            const x0 = X(Math.min(a1, a2) - half), x1 = X(Math.max(a1, a2) + half);
            let hi = 0;
            for (const p of this.profile(w)) {
              const pa = X(Math.min(sOf(p.s0), sOf(p.s1))), pb = X(Math.max(sOf(p.s0), sOf(p.s1)));
              ctx.fillStyle = m.color; ctx.fillRect(pa, Y(p.top), pb - pa, p.top * sc);
              ctx.strokeStyle = 'rgba(8,11,16,0.7)'; ctx.lineWidth = 1; ctx.strokeRect(pa + 0.5, Y(p.top) + 0.5, pb - pa - 1, p.top * sc - 1);
              if (p.top > hi) hi = p.top;
            }
            hit('wall', w, x0, Y(hi), x1, Y(0));
            if (isSel('wall', w.id)) outline(x0, Y(hi), x1, Y(0));
            for (const o of ops) openingBox(o, Math.min(sOf(o.pos - o.w / 2), sOf(o.pos + o.w / 2)), Math.max(sOf(o.pos - o.w / 2), sOf(o.pos + o.w / 2)), 1, true);
          } else if (dist > 0) {
            // beyond the cut: show its openings where it is the back wall of the room being cut
            for (const o of ops) {
              const sm = sOf(o.pos), p = g.pt(sm), probe = g.alongX ? sim.cellAt(p[0], c1 + half + 0.6 * sim.dx) : sim.cellAt(c1 - half - 0.6 * sim.dx, p[1]);
              const here = sim.cellAt(p[0], p[1]);
              if (probe >= 0 && here >= 0 && sim.roomOf[probe] >= 0 && sim.roomOf[probe] === sim.roomOf[here]) openingBox(o, Math.min(sOf(o.pos - o.w / 2), sOf(o.pos + o.w / 2)), Math.max(sOf(o.pos - o.w / 2), sOf(o.pos + o.w / 2)), 0.5, true);
            }
          }
          continue;
        }
        // crosses the cut?
        const t = (g.cut.at - c1) / (c2 - c1);
        if (t < -half / L || t > 1 + half / L) continue;
        const s = a1 + t * (a2 - a1), sin = Math.abs(c2 - c1) / L, th = Math.min(4 * half, half / Math.max(0.25, sin));
        const x0 = X(s - th), x1 = X(s + th), pos = t * L;
        const o = ops.find((q) => pos >= q.pos - q.w / 2 && pos < q.pos + q.w / 2);
        // (wt: how high the wall stands here, the ceiling of the taller room beside it)
        const run = sim.tall ? this.profile(w).find((p) => pos >= p.s0 && pos <= p.s1) : null, wt = run ? run.top : dp;
        ctx.fillStyle = m.color;
        if (!o) ctx.fillRect(x0, Y(wt), x1 - x0, wt * sc);
        else {
          const [z0, z1] = S.openingSpan(o, run ? run.low : dp);
          ctx.fillRect(x0, Y(z0), x1 - x0, z0 * sc); ctx.fillRect(x0, Y(wt), x1 - x0, (wt - z1) * sc);
          // the window, door or vent seen edge on
          const mid = (x0 + x1) / 2, tw = Math.max(2, 0.05 * sc);
          if (!o.open) { ctx.fillStyle = o.kind === 'door' && !S.doorOf(o).sun ? '#b07f4e' : o.kind === 'vent' ? '#59636f' : '#9fd4ff'; ctx.fillRect(mid - tw / 2, Y(z1), tw, (z1 - z0) * sc); }
          else { ctx.strokeStyle = o.kind === 'door' || o.kind === 'gap' ? '#e0b98c' : '#bfe3ff'; ctx.setLineDash([4, 4]); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(mid, Y(z1)); ctx.lineTo(mid, Y(z0)); ctx.stroke(); ctx.setLineDash([]); }
          hit('opening', o, x0 - 3, Y(z1), x1 + 3, Y(z0), 'opening');
          if (isSel('opening', o.id)) outline(x0 - 3, Y(z1), x1 + 3, Y(z0));
        }
        ctx.strokeStyle = 'rgba(8,11,16,0.7)'; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, Y(wt) + 0.5, x1 - x0 - 1, wt * sc - 1);
        hits.splice(o ? hits.length - 1 : hits.length, 0, { type: 'wall', obj: w, x0, y0: Y(wt), x1, y1: Y(0) });
        if (isSel('wall', w.id)) outline(x0, Y(wt), x1, Y(0));
      }

      // ducts above the ceiling: a ring where one crosses the cut, a bar where one runs along it
      for (const k of scene.ducts || []) {
        const look = app.ductLook(k), D = look.size, zc = S.ductHeight(k, S.ductOver(scene, sim, k), D);
        const a1 = g.A(k.x1, k.y1), a2 = g.A(k.x2, k.y2), c1 = g.C(k.x1, k.y1), c2 = g.C(k.x2, k.y2), at = g.cut.at;
        const tone = look.tone === 'warm' ? '#f2a070' : look.tone === 'cool' ? '#7fbcf2' : '#c6ced6';
        let box = null;
        if ((c1 - at) * (c2 - at) < 0) {
          const s = a1 + (a2 - a1) * (at - c1) / (c2 - c1);
          ctx.fillStyle = tone; ctx.strokeStyle = 'rgba(8,11,16,0.8)'; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(X(s), Y(zc), Math.max(3, D / 2 * sc), 0, 7); ctx.fill(); ctx.stroke();
          box = [X(s - D / 2), Y(zc + D / 2), X(s + D / 2), Y(zc - D / 2)];
        } else if (Math.abs(c1 - at) < 0.3 && Math.abs(c2 - at) < 0.3) {
          ctx.fillStyle = tone; ctx.strokeStyle = 'rgba(8,11,16,0.8)'; ctx.lineWidth = 1;
          box = [X(Math.min(a1, a2)), Y(zc + D / 2), X(Math.max(a1, a2)), Y(zc - D / 2)];
          ctx.fillRect(box[0], box[1], box[2] - box[0], box[3] - box[1]); ctx.strokeRect(box[0] + 0.5, box[1] + 0.5, box[2] - box[0] - 1, box[3] - box[1] - 1);
        }
        if (box) { hit('duct', k, box[0], box[1], box[2], box[3]); if (isSel('duct', k.id)) outline(box[0], box[1], box[2], box[3]); }
      }

      // equipment and people: solid on the cut, faint when further back in the same room
      this.labels = [];
      if (this.ghost && !S.DEVICES[state.tool]) this.ghost = null;
      for (const d of this.ghost ? scene.devices.concat([this.ghost]) : scene.devices) {
        const def = S.DEVICES[d.kind]; if (!def) continue;
        const a = d.angle * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a), hw = d.w / 2, hh = d.h / 2;
        let aLo = Infinity, aHi = -Infinity, cLo = Infinity, cHi = -Infinity;
        for (const [lx, ly] of [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]) {
          const x = d.x + lx * ca - ly * sa, y = d.y + lx * sa + ly * ca, av = g.A(x, y), cv = g.C(x, y);
          if (av < aLo) aLo = av; if (av > aHi) aHi = av; if (cv < cLo) cLo = cv; if (cv > cHi) cHi = cv;
        }
        const onCut = g.cut.at >= cLo - 0.25 && g.cut.at <= cHi + 0.25, dist = g.beyond(g.C(d.x, d.y));
        if (!onCut) {
          if (dist <= 0) continue;                                   // behind us
          const p = g.pt(g.A(d.x, d.y)), here = sim.cellAt(p[0], p[1]), there = sim.cellAt(d.x, d.y);
          if (here < 0 || there < 0 || sim.roomOf[here] < 0 || sim.roomOf[here] !== sim.roomOf[there]) continue;   // in another room
        }
        const hd = g.hAt(d.x, d.y), [t0, t1] = S.seenSpan(d, hd), x0 = X(aLo), x1 = X(aHi), y0 = Y(t1), y1 = Y(t0);
        ctx.globalAlpha = (onCut ? 1 : 0.42) * (d.on === false ? 0.5 : 1) * (d.ghost ? 0.65 : 1);
        if (d.kind === 'sensor') {
          const r = Math.max(5, 0.08 * sc), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
          ctx.beginPath(); ctx.arc(cx, cy, r + 2, 0, 7); ctx.fillStyle = '#f4f6f8'; ctx.fill();
          ctx.beginPath(); ctx.arc(cx, cy, r, 0, 7); ctx.fillStyle = window.AirChart.PALETTE[(d.slot || 0) % 8]; ctx.fill();
          hit('device', d, cx - r - 3, cy - r - 3, cx + r + 3, cy + r + 3, onCut ? 'device' : null);
          if (isSel('device', d.id)) { ctx.globalAlpha = 1; outline(cx - r, cy - r, cx + r, cy + r); }
        } else {
          // the thing as it looks from here (elevation.js): from the front when it points at us, the
          // back when it points away, side on otherwise
          const fr = g.alongX ? ca : sa, toward = g.alongX ? sa : -ca;
          const look = d.kind === 'register' && !d.ghost ? app.registerLook(d) : null, mode = app.view3d && !d.ghost ? app.view3d.doing(d) : null;
          const drawn = window.AirElevation.draw(ctx, d, x0, y0, x1, y1, {
            view: Math.abs(toward) >= Math.abs(fr) ? (toward > 0 ? 'front' : 'back') : 'side', dir: fr >= 0 ? 1 : -1,
            t: this.t, mode, look, sc, yCeil: Y(hd), yFloor: Y(0),
          });
          if (!drawn) {
            // too small on screen to draw: a block in its colour
            ctx.fillStyle = d.kind === 'person' ? '#3d7fd0' : d.kind === 'ahu' ? '#aab4bf' : d.kind === 'register' ? (look === 'return' ? '#7b8590' : '#dfe5ea') : (S.defOf(d) || def).color;
            ctx.beginPath(); ctx.roundRect(x0, y0, Math.max(3, x1 - x0), Math.max(3, y1 - y0), 2); ctx.fill();
            if (mode === 'heat') { ctx.fillStyle = 'rgba(255,90,42,0.45)'; ctx.fill(); } else if (mode === 'cool') { ctx.fillStyle = 'rgba(47,155,255,0.45)'; ctx.fill(); }
            ctx.strokeStyle = 'rgba(8,11,16,0.75)'; ctx.lineWidth = 1; ctx.stroke();
          }
          hit('device', d, x0 - 2, y0 - 2, Math.max(x0 + 6, x1) + 2, Math.max(y0 + 6, y1) + 2, onCut ? 'device' : null);
          if (isSel('device', d.id)) { ctx.globalAlpha = 1; outline(x0, y0, Math.max(x0 + 3, x1), Math.max(y0 + 3, y1)); }
        }
        ctx.globalAlpha = 1;
        if (d.ghost) {
          // the preview of what a click will place: a dashed frame round it
          ctx.setLineDash([5, 4]); ctx.strokeStyle = d.mounted ? '#7dffb0' : ACCENT; ctx.lineWidth = 1.5;
          ctx.strokeRect(Math.min(x0, x1) - 4, y0 - 4, Math.max(8, Math.abs(x1 - x0)) + 8, Math.max(8, y1 - y0) + 8); ctx.setLineDash([]);
          continue;
        }
        if (onCut) this.labels.push({ text: app.describe(d), x: (x0 + x1) / 2, y: y0 - (d.kind === 'person' ? 0.3 * sc : 0) - 13 });
      }

      // the thing under the pointer
      if (this.hover && !this.drag) {
        const h = hits.find((q) => q.type === this.hover.type && q.obj.id === this.hover.id);
        if (h && !isSel(h.type, h.obj.id)) { ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 1.5; ctx.strokeRect(h.x0 - 2, h.y0 - 2, h.x1 - h.x0 + 4, h.y1 - h.y0 + 4); }
      }

      // the box being dragged around several things
      if (this.drag && this.drag.kind === 'box') {
        const b = this.drag, bx = Math.min(b.x0, b.x1), by = Math.min(b.y0, b.y1);
        ctx.save(); ctx.fillStyle = 'rgba(76,194,255,0.10)'; ctx.strokeStyle = ACCENT; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
        ctx.fillRect(bx, by, Math.abs(b.x1 - b.x0), Math.abs(b.y1 - b.y0)); ctx.strokeRect(bx + 0.5, by + 0.5, Math.abs(b.x1 - b.x0), Math.abs(b.y1 - b.y0)); ctx.restore();
      }

      // moving air in the plane of the cut (3D air only)
      const s3 = state.sim3;
      if (s3 && state.particles) this.streaks(g, s3, state.playing ? dtFrame : 0, dtVis);

      // names, heights and what this view is
      const R2 = app.renderer;
      if (state.labels) {
        const taken = [];
        const put = (text, x, y, bold) => {
          ctx.font = bold ? '600 12px "Segoe UI", system-ui, sans-serif' : '11px "Segoe UI", system-ui, sans-serif';
          const tw = ctx.measureText(text).width, r = [x - tw / 2 - 5, y - 10, tw + 10, 20];
          if (r[0] < 0 || r[1] < 34 || r[0] + r[2] > this.cssW || r[1] + r[3] > this.cssH) return;
          for (const q of taken) if (r[0] < q[0] + q[2] && r[0] + r[2] > q[0] && r[1] < q[1] + q[3] && r[1] + r[3] > q[1]) return;
          taken.push(r); R2.label(ctx, text, x, y, 'center', bold);
        };
        for (const l of this.labels) put(l.text, l.x, l.y, false);
        const Rf = sim.planRoof;
        if (Rf && Rf.zones.length && state.roofShow !== 'off') {
          // the attic the cut passes through
          const seen = new Set();
          for (let s = sim.dx / 2; s < g.span; s += sim.dx) { const p = g.pt(s), z = Rf.zoneAt(p[0], p[1]); if (z >= 0 && !seen.has(z)) { seen.add(z); const Z = Rf.zones[z], sm = g.alongX ? Z.x : Z.y; put('Attic · ' + app.fmt.temp(Rf.zoneT[z]), X(sm) - Math.min(110, 0.9 * sc), Y(dp + Math.max(0.22, Z.height * 0.22)), true); } }
        }
        for (const r of runs) {
          if ((r.s1 - r.s0) * sc < 90) continue;
          const st = app.roomStatsOf(r.room);
          put(st && st.tempFloor != null ? 'Floor ' + app.fmt.temp(st.tempFloor) + ' · ceiling ' + app.fmt.temp(st.tempCeil) : 'Room · ' + app.fmt.temp(st ? st.temp : NaN), X((r.s0 + r.s1) / 2), Y(highOf(r.room) * 0.5), true);
        }
      }
      // height scale at the left: the floor and the ceiling
      ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.lineWidth = 1; ctx.font = '11px "Segoe UI", system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      const us = state.units === 'us', stepZ = us ? 0.3048 : 0.5;
      ctx.beginPath(); ctx.moveTo(8.5, Y(0)); ctx.lineTo(8.5, Y(dp));
      for (let z = 0, n = 0; z <= dp + 1e-6; z += stepZ, n++) { ctx.moveTo(8.5, Math.round(Y(z)) + 0.5); ctx.lineTo(n % 2 ? 12.5 : 15.5, Math.round(Y(z)) + 0.5); }
      ctx.stroke();
      ctx.fillText('floor', 19, Y(0) - 7); ctx.fillText((sim.tall ? 'highest ceiling ' : 'ceiling ') + app.fmt.len(dp), 19, Y(dp) + 8);
      R2.label(ctx, 'Side view · looking ' + (g.alongX ? 'toward the top of the plan' : 'toward the right of the plan') + ' from the dashed line', 12, 20, 'left', true);
      if (!s3) R2.label(ctx, 'Flat air: the same from floor to ceiling. For air that rises, set "Air moves" to "In 3D" under Conditions.', 12, 44, 'left');
    }

    // The roof where the cut crosses it: the attic air in the colour of its temperature, the
    // insulation lying on the ceiling, the roof deck, and the snow, ice and meltwater on it (to scale).
    drawRoof(g, hit, isSel, outline) {
      const app = this.app, state = app.state, sim = state.sim, R = sim.planRoof, ctx = this.ctx;
      if (!R || !R.cells.length || state.roofShow === 'off') return;
      const dp = g.depth, dx = sim.dx, sc = this.cam.scale, X = (s) => this.X(s), Y = (z) => this.Y(z);
      const nAlong = g.alongX ? sim.nx : sim.ny, fixed = Math.max(0, Math.min((g.alongX ? sim.ny : sim.nx) - 1, Math.floor(g.cut.at / dx)));
      const cellOf = (i) => (g.alongX ? i + sim.nx * fixed : fixed + sim.nx * i);
      const stepped = !!sim.tall, lowOf = (c) => (stepped ? R.base[c] - (R.flat ? 0 : R.drop[c]) : dp);      // (the ceiling under a cell of the roof)
      const zAt = (c, s) => { const p = g.pt(s); return (stepped ? R.base[c] : dp) + R.zAt(c, p[0], p[1]); };
      const R2 = app.renderer, lut = window.AirRender.LUT.temp, lo = R2.range.temp.lo, kk = 255 / Math.max(0.5, R2.range.temp.hi - lo);
      const tempCol = (t) => { let q = (t - lo) * kk; q = q < 0 ? 0 : q > 255 ? 255 : q | 0; const v = lut[q]; return `rgb(${v & 255},${(v >> 8) & 255},${(v >> 16) & 255})`; };
      // stretches of the cut under the roof
      let i = 0, x0 = Infinity, x1 = -Infinity, zTop = dp;
      // the insulation on the ceiling is drawn as thick as its R-value: each room's own (a wall between rooms takes the room's before it)
      const shells = S.roomShells(state.scene, sim), thick = (r) => (r === Infinity ? 0 : Math.min(0.4, r * 0.045)), insul0 = thick(S.ceilingRsi(state.scene.env));
      const insulOf = (a, b) => {
        const out = [];
        let last = null;
        for (let q = a; q <= b; q++) { const r = sim.roomOf[cellOf(q)]; if (r >= 0 && r < shells.ceil.length) last = thick(shells.ceil[r]); out.push(last); }
        let next = insul0;
        for (let q = out.length - 1; q >= 0; q--) { if (out[q] == null) out[q] = next; else next = out[q]; }
        return out;
      };
      while (i < nAlong) {
        if (!R.cover[cellOf(i)]) { i++; continue; }
        let e = i; while (e + 1 < nAlong && R.cover[cellOf(e + 1)]) e++;
        // the air under it: the attic (over the building), in the colour of its temperature
        let a = i;
        while (a <= e) {
          if (R.cover[cellOf(a)] !== 1) { a++; continue; }
          let b = a; while (b + 1 <= e && R.cover[cellOf(b + 1)] === 1) b++;
          const c0 = cellOf(a);
          ctx.beginPath(); ctx.moveTo(X(a * dx), Y(lowOf(c0)));
          for (let q = a; q <= b; q++) { const c = cellOf(q), lw = lowOf(c); ctx.lineTo(X(q * dx), Y(Math.max(lw, zAt(c, q * dx)))); ctx.lineTo(X((q + 1) * dx), Y(Math.max(lw, zAt(c, (q + 1) * dx)))); }
          for (let q = b; q >= a; q--) { const lw = lowOf(cellOf(q)); ctx.lineTo(X((q + 1) * dx), Y(lw)); ctx.lineTo(X(q * dx), Y(lw)); }      // (back along the ceilings, which step where the rooms differ in height)
          ctx.closePath();
          // (an attic that is part of the 3D air is already in the picture of the air: nothing to paint over it)
          if (!R.airy) { ctx.fillStyle = state.layer === 'temp' ? tempCol(R.aboveT[c0]) : '#222a36'; ctx.fill(); }
          if (!R.flat) {
            // the insulation on the ceiling, as thick as its R-value
            const th = insulOf(a, b);
            ctx.save(); ctx.clip();
            ctx.fillStyle = 'rgba(243,205,120,0.85)';
            for (let q = 0; q < th.length;) { const lw = lowOf(cellOf(a + q)); let e2 = q; while (e2 + 1 < th.length && th[e2 + 1] === th[q] && lowOf(cellOf(a + e2 + 1)) === lw) e2++; if (th[q] > 0) ctx.fillRect(X((a + q) * dx), Y(lw + th[q]), (e2 + 1 - q) * dx * sc, th[q] * sc); q = e2 + 1; }
            ctx.restore();
          }
          a = b + 1;
        }
        // snow, ice and water lying on it, then the deck itself
        const rhoS = sim.snowDensity;
        for (let q = i; q <= e; q++) {
          const c = cellOf(q), zl = zAt(c, q * dx), zr = zAt(c, (q + 1) * dx);
          let h0 = 0;
          const layer = (thick, colour) => {
            if (thick < 0.0005) return;
            ctx.beginPath(); ctx.moveTo(X(q * dx), Y(zl + h0)); ctx.lineTo(X((q + 1) * dx) + 0.6, Y(zr + h0)); ctx.lineTo(X((q + 1) * dx) + 0.6, Y(zr + h0 + thick)); ctx.lineTo(X(q * dx), Y(zl + h0 + thick)); ctx.closePath();
            ctx.fillStyle = colour; ctx.fill(); h0 += thick;
          };
          layer(R.ice[c] / 917, '#8ecbff'); layer(R.water[c] / 1000, '#2f8fff'); layer(R.swe[c] / rhoS, '#f4f8fc');
          if (zl + h0 > zTop) zTop = zl + h0; if (zr + h0 > zTop) zTop = zr + h0;
        }
        ctx.beginPath();
        for (let q = i; q <= e; q++) { const c = cellOf(q), xa = X(q * dx), xb = X((q + 1) * dx); if (q === i) ctx.moveTo(xa, Y(zAt(c, q * dx))); else ctx.lineTo(xa, Y(zAt(c, q * dx))); ctx.lineTo(xb, Y(zAt(c, (q + 1) * dx))); }
        ctx.strokeStyle = '#8a7b70'; ctx.lineWidth = Math.max(2.5, 0.05 * sc); ctx.lineJoin = 'round'; ctx.stroke();
        if (i * dx < x0) x0 = i * dx; if ((e + 1) * dx > x1) x1 = (e + 1) * dx;
        i = e + 1;
      }
      if (!(x1 > x0)) return;
      hit('roof', { id: 0 }, X(x0), Y(zTop), X(x1), Y(dp + 0.02));
      if (isSel('roof', 0)) outline(X(x0), Y(zTop), X(x1), Y(dp));
      this.roofTop = zTop;
    }

    streaks(g, s3, dtFrame, dtVis) {
      const ps = this.ps, pl = this.pl, vel = this.vel || (this.vel = [0, 0, 0]), ctx = this.ctx, top = s3.nz * s3.h;
      const lo = Math.max(0, this.cam.s0), hi = Math.min(g.span, this.cam.s0 + this.cssW / this.cam.scale);
      this.acc = (this.acc || 0) + dtFrame;
      const shift = this.acc > 0.05; if (shift) this.acc = 0;
      ctx.lineWidth = 1.2; ctx.lineCap = 'round';
      for (let i = 0; i < NP; i++) {
        const o = i * TRAIL * 2;
        let s = ps[o], z = ps[o + 1];
        pl[i] -= dtFrame;
        if (!(pl[i] > 0) || s < lo || s > hi || z < 0.02 || z > top - 0.02) {
          s = lo + Math.random() * (hi - lo); z = 0.05 + Math.random() * (top - 0.1); pl[i] = 2 + Math.random() * 4;
          for (let j = 0; j < TRAIL; j++) { ps[o + 2 * j] = s; ps[o + 2 * j + 1] = z; }
          continue;
        }
        if (dtVis > 0) {
          const p = g.pt(s);
          s3.velAt(p[0], p[1], z, vel);
          if (shift) ps.copyWithin(o + 2, o, o + 2 * (TRAIL - 1));
          s += (g.alongX ? vel[0] : vel[1]) * dtVis; z += vel[2] * dtVis;
          ps[o] = s; ps[o + 1] = z;
        }
        ctx.beginPath(); ctx.moveTo(this.X(ps[o]), this.Y(ps[o + 1]));
        for (let j = 1; j < TRAIL; j++) ctx.lineTo(this.X(ps[o + 2 * j]), this.Y(ps[o + 2 * j + 1]));
        ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.stroke();
      }
    }

    // ---- pointer ----------------------------------------------------------------------------
    at(e) { const r = this.canvas.getBoundingClientRect(); return { sx: e.clientX - r.left, sy: e.clientY - r.top }; }
    hitAt(p) { for (let i = this.hits.length - 1; i >= 0; i--) { const h = this.hits[i]; if (p.sx >= h.x0 && p.sx <= h.x1 && p.sy >= h.y0 && p.sy <= h.y1) return h; } return null; }
    // The thing a device tool would place at this spot: on the line of the cut, at this height. One that
    // goes on a wall clicks to a wall the cut crosses, facing the room.
    candidate(p, tool) {
      const app = this.app, scene = app.state.scene, g = this.geom(), w = this.toWorld(p.sx, p.sy);
      const dx = S.editStep(scene), sn = (v) => Math.round(Math.round(v / dx) * dx * 1e4) / 1e4, pt = g.pt(sn(w.s));
      const d = Object.assign({ ghost: true, kind: tool, x: Math.max(0, Math.min(S.sceneW(scene), pt[0])), y: Math.max(0, Math.min(S.sceneH(scene), pt[1])), ...S.deviceSize(scene, tool), angle: app.state.toolOpts.angle, on: true }, S.DEVICES[tool].defaults);
      const raw = g.pt(w.s), m = S.mountAt(scene, tool, raw[0], raw[1], (x, y) => app.roomAt(x, y) >= 0);
      if (m && (g.C(m.wall.x1, m.wall.y1) - g.cut.at) * (g.C(m.wall.x2, m.wall.y2) - g.cut.at) < 0) { d.x = m.x; d.y = m.y; d.angle = m.angle; d.mounted = m.how; }
      const span = S.deviceSpan(tool, g.hAt(d.x, d.y)), tall = span[1] - span[0];
      d.z = Math.max(0, Math.min(S.deviceTop(scene, app.state.sim, d, d.x, d.y) - tall, Math.round((w.z - tall / 2) / 0.05) * 0.05));
      return d;
    }
    onDown(e) {
      const p = this.at(e), app = this.app, scene = app.state.scene, tool = app.state.tool, g = this.geom();
      app.state.viewHover = null;
      this.canvas.setPointerCapture(e.pointerId);
      if (e.button !== 0) { this.drag = { kind: 'pan', sx: p.sx, sy: p.sy, s0: this.cam.s0, zTop: this.cam.zTop, moved: false }; return; }
      const w = this.toWorld(p.sx, p.sy);
      if (S.DEVICES[tool]) {
        // place the thing here: on the line of the cut, at this height
        if (tool === 'sensor' && !app.canAddSensor()) { app.setTool('select'); return; }
        const c = this.candidate(p, tool), d = S.addDevice(scene, tool, c.x, c.y, c.angle);
        d.z = c.z; this.ghost = null;
        app.commit(); if (tool === 'sensor') app.onSensorPlaced();
        app.setTool('select'); app.select({ type: 'device', id: d.id });
        return;
      }
      const h = this.hitAt(p);
      if (tool === 'erase') { if (h) app.removeItem(h.type, h.obj.id); return; }
      if (tool === 'select' && (e.shiftKey || e.ctrlKey || e.metaKey)) {
        // Shift or Ctrl: add a thing to what is picked or take it out; Shift over empty air drags a box around more
        if (h) { app.togglePick({ type: h.type, id: h.obj.id }); this.drag = { kind: 'none' }; }
        else if (e.shiftKey) this.drag = { kind: 'box', x0: p.sx, y0: p.sy, x1: p.sx, y1: p.sy };
        else this.drag = { kind: 'pan', sx: p.sx, sy: p.sy, s0: this.cam.s0, zTop: this.cam.zTop, moved: false };
        return;
      }
      if (h) {
        if (!(app.state.multi && app.isPicked(h.type, h.obj.id))) app.select({ type: h.type, id: h.obj.id });
        if (h.drag === 'device') this.drag = { kind: 'device', obj: h.obj, start: w, x: h.obj.x, y: h.obj.y, z: S.deviceSpan(h.obj, g.hAt(h.obj.x, h.obj.y))[0], ends: (h.obj.kind === 'ahu' || h.obj.kind === 'register') ? S.ductEndsOn(scene, h.obj) : [], moved: false };
        else if (h.drag === 'opening') { const sp = S.openingSpan(h.obj, this.openH(h.obj)); this.drag = { kind: 'opening', obj: h.obj, start: w, z0: sp[0], z1: sp[1], moved: false }; }
        else this.drag = { kind: 'none' };
      } else this.drag = { kind: 'pan', sx: p.sx, sy: p.sy, s0: this.cam.s0, zTop: this.cam.zTop, moved: false, click: w };
    }
    onMove(e) {
      const p = this.at(e), dr = this.drag, app = this.app, scene = app.state.scene, g = this.geom();
      if (!dr) {
        const tool = app.state.tool;
        if (S.DEVICES[tool]) { this.ghost = this.candidate(p, tool); this.hover = null; app.state.viewHover = null; this.canvas.style.cursor = 'crosshair'; return; }
        const h = this.hitAt(p);
        this.ghost = null; this.hover = h ? { type: h.type, id: h.obj.id } : null;
        app.state.viewHover = h ? { type: h.type, id: h.obj.id, sx: p.sx, sy: p.sy } : null;
        this.canvas.style.cursor = h ? (tool === 'erase' ? 'pointer' : h.drag ? 'move' : 'pointer') : 'default';
        return;
      }
      if (dr.kind === 'box') { dr.x1 = p.sx; dr.y1 = p.sy; return; }
      if (dr.kind === 'pan') {
        const mx = p.sx - dr.sx, my = p.sy - dr.sy;
        if (!dr.moved && Math.abs(mx) + Math.abs(my) < 4) return;
        dr.moved = true; this.cam.s0 = dr.s0 - mx / this.cam.scale; this.cam.zTop = dr.zTop + my / this.cam.scale;
        return;
      }
      const w = this.toWorld(p.sx, p.sy), r4 = (v) => Math.round(v * 1e4) / 1e4;
      const stepZ = app.state.units === 'us' ? 0.0508 : 0.05;      // 2 in, or 5 cm
      if (dr.kind === 'device') {
        const d = dr.obj, dx = S.editStep(scene), ds = Math.round((w.s - dr.start.s) / dx) * dx, dz = Math.round((w.z - dr.start.z) / stepZ) * stepZ;
        if (!dr.moved && Math.abs(ds) < 1e-9 && Math.abs(dz) < 1e-9) return;
        const tall = S.deviceSpan(S.lookOf(d), g.hAt(d.x, d.y))[1] - S.deviceSpan(S.lookOf(d), g.hAt(d.x, d.y))[0];
        const nx = r4(g.alongX ? dr.x + ds : dr.x), ny = r4(g.alongX ? dr.y : dr.y + ds), nz = r4(Math.max(0, Math.min(S.deviceTop(scene, app.state.sim, d, nx, ny) - tall, dr.z + dz)));
        if (nx === d.x && ny === d.y && d.z === nz) return;
        for (const en of dr.ends) S.setDuctEnd(en, r4(en.x + nx - dr.x), r4(en.y + ny - dr.y));
        d.x = nx; d.y = ny;
        if (Math.abs(dz) > 1e-9 || d.z != null) d.z = nz;
        dr.moved = true; app.markDirty();
      } else if (dr.kind === 'opening') {
        const o = dr.obj, dz = Math.round((w.z - dr.start.z) / stepZ) * stepZ, tall = dr.z1 - dr.z0;
        const z0 = r4(Math.max(0, Math.min(this.openH(o) - tall, dr.z0 + dz)));
        if (o.z0 === z0 || (!dr.moved && Math.abs(dz) < 1e-9)) return;
        o.z0 = z0; o.z1 = r4(z0 + tall);
        dr.moved = true; app.markDirty();
      }
    }
    onUp(e) {
      const dr = this.drag, app = this.app, g = this.geom(); this.drag = null;
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
      if (!dr) return;
      if (dr.kind === 'box') {
        // everything drawn in this view that the box touches, on top of what is picked already
        const x0 = Math.min(dr.x0, dr.x1), x1 = Math.max(dr.x0, dr.x1), y0 = Math.min(dr.y0, dr.y1), y1 = Math.max(dr.y0, dr.y1);
        if (x1 - x0 + y1 - y0 > 6) {
          const cur = app.state.multi ? app.state.multi.slice() : app.picked().map((x) => ({ type: x.type, id: x.obj.id }));
          for (const q of this.hits) if (q.x0 < x1 && q.x1 > x0 && q.y0 < y1 && q.y1 > y0) cur.push({ type: q.type, id: q.obj.id });
          app.pickMany(cur);
        }
        return;
      }
      if (dr.kind === 'pan' && !dr.moved && dr.click) {
        // a plain click on the air: the room it belongs to
        const pt = g.pt(dr.click.s);
        app.select(dr.click.z > 0 && dr.click.z < g.hAt(pt[0], pt[1]) && app.roomAt(pt[0], pt[1]) >= 0 ? { type: 'room', x: pt[0], y: pt[1] } : null);
      } else if (dr.moved && dr.kind !== 'pan') { app.commit(); app.refreshSel(); }
    }
  }

  window.AirCutView = { CutView };
})();

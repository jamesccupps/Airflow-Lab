// Airflow Lab physics in three dimensions: air flow with buoyancy, heat and tracers on a box grid.
//
// The same method as the flat solver (sim.js), with height added:
//   - staggered grid: u, v, w on the faces of the cells, pressure and temperature at their centres;
//     x runs to the right, y down the page of the floor plan, z up
//   - walls have no thickness here. A wall is a set of cell faces that air cannot cross; each such
//     face carries the wall's resistance to heat and a lump of its heat capacity. That keeps rooms
//     their true size on a coarse grid. Windows, doors and vents are faces of a wall over their
//     own heights, which pass air when open.
//   - one step: move the velocity along itself (semi-Lagrangian, RK2 backtrace), add buoyancy,
//     project onto div(u) = sources (MIC(0) conjugate gradient), move temperature and tracers
//     with the flow (conservative, van Leer limited), then the heat through walls and from sources
//
// All SI. No DOM here: runs in the browser and in Node for the tests.
(function (root, factory) {
  const AirSim = (typeof module === 'object' && module.exports) ? require('./sim.js') : root.AirSim;
  const api = factory(AirSim);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AirSim3 = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (AirSim) {
  'use strict';
  const { AIR, GRAV, BC_CLOSED, BC_OPEN, BC_INFLOW, FILM_STILL, FILM_PER_SPEED, FILM_CONV, psy } = AirSim;
  const { wSat, L_VAP, L_SUB } = psy;
  const BLOCKED = 0, FREE = 1, FIXED = 2;       // what a face is to the air

  class Sim3 {
    constructor(nx, ny, nz, h) {
      this.nx = nx; this.ny = ny; this.nz = nz; this.h = h;
      const n = this.n = nx * ny * nz, sy = this.sy = nx, sz = this.sz = nx * ny;
      this.nu = (nx + 1) * ny * nz; this.nv = nx * (ny + 1) * nz; this.nw = nx * ny * (nz + 1);
      const F32 = (m) => new Float32Array(m), F64 = (m) => new Float64Array(m);
      this.u = F32(this.nu); this.v = F32(this.nv); this.w = F32(this.nw);
      this.u0 = F32(this.nu); this.v0 = F32(this.nv); this.w0 = F32(this.nw);
      this.uSet = F32(this.nu); this.vSet = F32(this.nv); this.wSet = F32(this.nw);     // speed of faces that are held
      this.fu = new Uint8Array(this.nu).fill(FREE); this.fv = new Uint8Array(this.nv).fill(FREE); this.fw = new Uint8Array(this.nw).fill(FREE);
      // for every cell: the index of its low-x face in u and its low-y face in v (its low-z face in w is the cell's own index)
      this.cu = new Int32Array(n); this.cv = new Int32Array(n);
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const c = i + sy * j + sz * k;
        this.cu[c] = i + (nx + 1) * (j + ny * k); this.cv[c] = i + nx * (j + (ny + 1) * k);
      }
      this.T = F64(n); this.Tm = F64(n);
      this.p = F64(n + sz); this.b = F64(n + sz); this.r = F64(n + sz); this.z = F64(n + sz); this.s = F64(n + sz); this.q = F64(n + sz);
      this.Ad = F32(n); this.Ax = F32(n + sz); this.Ay = F32(n + sz); this.Az = F32(n + sz); this.pre = F64(n + sz);
      this.res = F32(n); this.leak = F32(n); this.dq = F64(n); this.spd = F32(n);
      this.heat = F32(n); this.src = F32(n); this.srcT = F32(n); this.srcW = F32(n); this.srcS = F32(n); this.srcC = F32(n);
      this.smoke = F32(n); this.co2 = F32(n); this.hum = F64(n);
      this.smokeSrc = F32(n); this.co2Src = F32(n); this.humSrc = F32(n);
      this.massH = F32(n); this.massC = F32(n); this.massS = F32(n); this.massQ = F32(n);     // heat stores, as in the flat solver
      this.mk = F32(n); this.crk = F32(n);      // 1/s: outdoor air drawn into a cell through the cracks by fans, and the same with its sign (settleAir in scene.js)
      this.soakH = F32(n); this.soakC = F32(n); this.soak = F64(n); this.hasSoak = false;     // vapour held by materials, as in the flat solver
      this.topG = F32(nx * ny); this.botG = F32(nx * ny);                 // ceiling and floor: W/K from each column to what lies beyond
      // air leaking through the shell (as in the flat solver; set up by rasterize3)
      this.vent = F32(n); this.ventCells = new Int32Array(0); this.ventW = new Float32Array(0); this.indoorCells = new Int32Array(0);
      this.leakQ = 0; this.leakEla = 0;
      this.topT = F32(nx * ny); this.topJ = F64(nx * ny);                 // what is above each column's ceiling (C), and the heat (J) that has gone up since the roof model took it
      this.planRoof = null;
      // The floor between two storeys (S.slabHeat in scene.js sets these up and hands in the other storey's air
      // temperature before every step): for each column, W/K up through its ceiling to the air of the storey above
      // (from the cell upCell) and down through its floor to the air of the storey below (from its lowest cell),
      // that air's temperature, and the joules that have gone since slabHeat last took them.
      this.upG = F32(nx * ny); this.upT = F32(nx * ny); this.upJ = F64(nx * ny); this.upCell = new Int32Array(nx * ny); this.upCols = new Int32Array(0);
      this.dnG = F32(nx * ny); this.dnT = F32(nx * ny); this.dnJ = F64(nx * ny); this.dnCols = new Int32Array(0);
      // The levels from the floor to the ceiling. With an attic that is part of this air (set up by the
      // layout code) there are more levels above them: attic air under the roof, outdoor air over it.
      this.nzR = nz;
      // for each column: the cell that trades heat with what lies above it (topG, topT). The top of the
      // box by default; under a roof, the highest cell of air under the roof deck.
      this.topCell = new Int32Array(nx * ny); for (let q = 0; q < nx * ny; q++) this.topCell[q] = q + sz * (nz - 1);
      this.gain = F32(n);                                                // W/m3 of other heat given to the air (ducts that run through an attic)
      this.atticCells = [];                                              // the cells of each attic that is part of this air
      this.roomOf = new Int32Array(n).fill(-2); this.rooms = []; this.comp = new Int32Array(n); this.comps = []; this.closedComps = [];
      this.bc = { xm: BC_OPEN, xp: BC_OPEN, ym: BC_OPEN, yp: BC_OPEN, uxm: 0, uxp: 0, vym: 0, vyp: 0 };
      this.tout = 10; this.tAbove = 10; this.tBelow = 10; this.humOut = 0.004;
      this.tgnd = null;      // a basement: the temperature of the ground round it (the cells outside its walls are ground)
      this.gravity = true; this.time = 0; this.steps = 0;
      this.tolDiv = 2e-4; this.maxIter = 400;
      this.wallN = 0; this.wallA = new Int32Array(0); this.wallB = new Int32Array(0);
      this.wallGa = F32(0); this.wallGb = F32(0); this.wallC = F32(0); this.wallT = F64(0);
      this.wallArea = F32(0);                                            // m2 of each wall face
      this.wallWa = F32(0); this.wallWb = F32(0);                       // water or frost on each side of it, kg/m2
      this.wallSun = F32(0);                                             // W of sunlight its lump takes in
      this.solar = F32(n);                                               // W/m3 of sunlight warming air cells (through glass, onto what it lands on)
      this.sunPower = 0;                                                 // W of sunlight the building is absorbing
      this.portals = []; this.ducts = []; this.units = []; this.hunits = [];
      this.smokeActive = false; this.co2Active = false; this.humOn = true; this.hasMass = false;
      this.totalPower = 0;
      this.stats = { iters: 0, nsub: 1, maxSpeed: 0, wallLoss: 0, topLoss: 0, botLoss: 0, leakLoss: 0, condense: 0, longChange: 0, sweeps: 0 };
      this.setBoundary();
    }
    // the flat solver's names, so code written for it (thermostats, duct heat) works on this one
    get dx() { return this.h; }
    // what the cells outside the walls are held at: the outdoor air, or round a basement the ground
    get tFar() { return this.tgnd == null ? this.tout : this.tgnd; }
    get depth() { return this.h; }

    clearSources() {
      for (const a of [this.heat, this.src, this.srcT, this.srcW, this.srcS, this.srcC, this.smokeSrc, this.co2Src, this.humSrc, this.massQ]) a.fill(0);
      this.ducts = []; this.portals = [];
    }
    // Every face free to the air again (then walls are put in), with the edges of the box set by this.bc.
    clearFaces() {
      this.fu.fill(FREE); this.fv.fill(FREE); this.fw.fill(FREE);
      this.uSet.fill(0); this.vSet.fill(0); this.wSet.fill(0);
      this.setBoundary();
    }
    setBoundary() {
      const { nx, ny, nz, fu, fv, fw, uSet, vSet, bc } = this;
      const kind = (t) => (t === BC_CLOSED ? BLOCKED : t === BC_INFLOW ? FIXED : FREE);
      for (let k = 0; k < nz; k++) {
        for (let j = 0; j < ny; j++) {
          const f = (nx + 1) * (j + ny * k);
          fu[f] = kind(bc.xm); uSet[f] = bc.xm === BC_INFLOW ? bc.uxm : 0;
          fu[f + nx] = kind(bc.xp); uSet[f + nx] = bc.xp === BC_INFLOW ? bc.uxp : 0;
        }
        for (let i = 0; i < nx; i++) {
          const f = i + nx * (ny + 1) * k;
          fv[f] = kind(bc.ym); vSet[f] = bc.ym === BC_INFLOW ? bc.vym : 0;
          fv[f + nx * ny] = kind(bc.yp); vSet[f + nx * ny] = bc.yp === BC_INFLOW ? bc.vyp : 0;
        }
      }
      for (let c = 0; c < nx * ny; c++) { fw[c] = BLOCKED; fw[c + nx * ny * nz] = BLOCKED; }      // floor and ceiling
    }
    // Wall faces: between cell a and cell b (b = -1: nothing on the far side), each side's
    // conductance to the wall's own lump (W/K), and the lump's heat capacity (J/K).
    setWalls(list) {
      const n = this.wallN = list.length;
      this.wallA = new Int32Array(n); this.wallB = new Int32Array(n);
      this.wallGa = new Float32Array(n); this.wallGb = new Float32Array(n); this.wallC = new Float32Array(n); this.wallT = new Float64Array(n);
      this.wallArea = new Float32Array(n); this.wallWa = new Float32Array(n); this.wallWb = new Float32Array(n); this.wallSun = new Float32Array(n);
      this.wallKind = new Uint8Array(n);                 // 0 a wall, 1 a ceiling under an attic, 2 an end wall of an attic
      for (let m = 0; m < n; m++) {
        const f = list[m];
        this.wallKind[m] = f.kind || 0;
        this.wallA[m] = f.a; this.wallB[m] = f.b; this.wallGa[m] = f.ga; this.wallGb[m] = f.gb; this.wallC[m] = f.c;
        this.wallArea[m] = f.area > 0 ? f.area : this.h * this.h; this.wallWa[m] = f.wa || 0; this.wallWb[m] = f.wb || 0;
        this.wallT[m] = f.t != null ? f.t : f.b >= 0 ? 0.5 * (this.T[f.a] + this.T[f.b]) : this.T[f.a];
      }
    }

    // After faces change: the pressure equations, the regions of connected air, the preconditioner.
    rebuild() {
      const { nx, ny, nz, n, sy, sz, fu, fv, fw, cu, cv, Ad, Ax, Ay, Az, comp } = this;
      Ad.fill(0); Ax.fill(0); Ay.fill(0); Az.fill(0);
      const open = new Uint8Array(n);       // cells with a free face on the edge of the box
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const c = i + sy * j + sz * k;
        let d = 0;
        if (fu[cu[c]] === FREE) { d++; if (i === 0) open[c] = 1; }
        if (fu[cu[c] + 1] === FREE) { d++; if (i === nx - 1) open[c] = 1; else Ax[c] = -1; }
        if (fv[cv[c]] === FREE) { d++; if (j === 0) open[c] = 1; }
        if (fv[cv[c] + nx] === FREE) { d++; if (j === ny - 1) open[c] = 1; else Ay[c] = -1; }
        if (fw[c] === FREE) d++;
        if (fw[c + sz] === FREE) { d++; Az[c] = -1; }
        Ad[c] = d;
      }
      // regions of air joined by free faces
      comp.fill(-1);
      this.comps = []; this.closedComps = []; this.compOpen = [];
      const stack = new Int32Array(n);
      for (let c0 = 0; c0 < n; c0++) {
        if (comp[c0] !== -1) continue;
        const id = this.comps.length, cells = [];
        let sp = 0, isOpen = false;
        stack[sp++] = c0; comp[c0] = id;
        while (sp) {
          const c = stack[--sp]; cells.push(c);
          if (open[c]) isOpen = true;
          const i = c % nx, j = ((c / nx) | 0) % ny, k = (c / sz) | 0;
          if (i > 0 && Ax[c - 1] && comp[c - 1] === -1) { comp[c - 1] = id; stack[sp++] = c - 1; }
          if (i < nx - 1 && Ax[c] && comp[c + 1] === -1) { comp[c + 1] = id; stack[sp++] = c + 1; }
          if (j > 0 && Ay[c - sy] && comp[c - sy] === -1) { comp[c - sy] = id; stack[sp++] = c - sy; }
          if (j < ny - 1 && Ay[c] && comp[c + sy] === -1) { comp[c + sy] = id; stack[sp++] = c + sy; }
          if (k > 0 && Az[c - sz] && comp[c - sz] === -1) { comp[c - sz] = id; stack[sp++] = c - sz; }
          if (k < nz - 1 && Az[c] && comp[c + sz] === -1) { comp[c + sz] = id; stack[sp++] = c + sz; }
        }
        const arr = Int32Array.from(cells);
        this.comps.push(arr); this.compOpen.push(isOpen);
        if (!isOpen) this.closedComps.push(arr);
      }
      // modified incomplete Cholesky, level zero (Bridson's form)
      const pre = this.pre, tau = 0.97, sigma = 0.25;
      pre.fill(0);
      for (let c = 0; c < n; c++) {
        if (!Ad[c]) continue;
        let e = Ad[c];
        if (c >= 1) { const a = Ax[c - 1], pp = pre[c - 1]; if (a) e -= (a * pp) * (a * pp) + tau * a * (Ay[c - 1] + Az[c - 1]) * pp * pp; }
        if (c >= sy) { const a = Ay[c - sy], pp = pre[c - sy]; if (a) e -= (a * pp) * (a * pp) + tau * a * (Ax[c - sy] + Az[c - sy]) * pp * pp; }
        if (c >= sz) { const a = Az[c - sz], pp = pre[c - sz]; if (a) e -= (a * pp) * (a * pp) + tau * a * (Ax[c - sz] + Ay[c - sz]) * pp * pp; }
        if (e < sigma * Ad[c]) e = Ad[c];
        pre[c] = 1 / Math.sqrt(e);
      }
      this.enforce();
      this.gpuDirty = true;       // (the graphics-card solver must take the new faces and sources)
    }

    // Faces that are blocked or held keep their set speed.
    enforce() {
      const { fu, fv, fw, u, v, w, uSet, vSet, wSet } = this;
      for (let f = 0; f < u.length; f++) if (fu[f] !== FREE) u[f] = uSet[f];
      for (let f = 0; f < v.length; f++) if (fv[f] !== FREE) v[f] = vSet[f];
      for (let f = 0; f < w.length; f++) if (fw[f] !== FREE) w[f] = wSet[f];
    }

    // Velocity at a point (m), by trilinear interpolation of each component from its own faces.
    velAt(x, y, z, out) {
      const { nx, ny, nz, h, u, v, w } = this, sU = nx + 1, sUz = (nx + 1) * ny, sVz = nx * (ny + 1), sWz = nx * ny;
      const gx = x / h, gy = y / h, gz = z / h;
      let fx = gx, fy = gy - 0.5, fz = gz - 0.5;
      if (fx < 0) fx = 0; else if (fx > nx) fx = nx;
      if (fy < 0) fy = 0; else if (fy > ny - 1) fy = ny - 1;
      if (fz < 0) fz = 0; else if (fz > nz - 1) fz = nz - 1;
      let i = fx | 0, j = fy | 0, k = fz | 0;
      if (i > nx - 1) i = nx - 1; if (j > ny - 2) j = Math.max(0, ny - 2); if (k > nz - 2) k = Math.max(0, nz - 2);
      let a = fx - i, bb = fy - j, cc = fz - k, f = i + sU * j + sUz * k;
      const jy = ny > 1 ? sU : 0, kz = nz > 1 ? sUz : 0;
      out[0] = (1 - cc) * ((1 - bb) * ((1 - a) * u[f] + a * u[f + 1]) + bb * ((1 - a) * u[f + jy] + a * u[f + jy + 1]))
        + cc * ((1 - bb) * ((1 - a) * u[f + kz] + a * u[f + kz + 1]) + bb * ((1 - a) * u[f + kz + jy] + a * u[f + kz + jy + 1]));
      fx = gx - 0.5; fy = gy; fz = gz - 0.5;
      if (fx < 0) fx = 0; else if (fx > nx - 1) fx = nx - 1;
      if (fy < 0) fy = 0; else if (fy > ny) fy = ny;
      if (fz < 0) fz = 0; else if (fz > nz - 1) fz = nz - 1;
      i = fx | 0; j = fy | 0; k = fz | 0;
      if (i > nx - 2) i = Math.max(0, nx - 2); if (j > ny - 1) j = ny - 1; if (k > nz - 2) k = Math.max(0, nz - 2);
      a = fx - i; bb = fy - j; cc = fz - k; f = i + nx * j + sVz * k;
      const ix = nx > 1 ? 1 : 0, kv = nz > 1 ? sVz : 0;
      out[1] = (1 - cc) * ((1 - bb) * ((1 - a) * v[f] + a * v[f + ix]) + bb * ((1 - a) * v[f + nx] + a * v[f + nx + ix]))
        + cc * ((1 - bb) * ((1 - a) * v[f + kv] + a * v[f + kv + ix]) + bb * ((1 - a) * v[f + kv + nx] + a * v[f + kv + nx + ix]));
      fx = gx - 0.5; fy = gy - 0.5; fz = gz;
      if (fx < 0) fx = 0; else if (fx > nx - 1) fx = nx - 1;
      if (fy < 0) fy = 0; else if (fy > ny - 1) fy = ny - 1;
      if (fz < 0) fz = 0; else if (fz > nz) fz = nz;
      i = fx | 0; j = fy | 0; k = fz | 0;
      if (i > nx - 2) i = Math.max(0, nx - 2); if (j > ny - 2) j = Math.max(0, ny - 2); if (k > nz - 1) k = nz - 1;
      a = fx - i; bb = fy - j; cc = fz - k; f = i + nx * j + sWz * k;
      const jw = ny > 1 ? nx : 0;
      out[2] = (1 - cc) * ((1 - bb) * ((1 - a) * w[f] + a * w[f + ix]) + bb * ((1 - a) * w[f + jw] + a * w[f + jw + ix]))
        + cc * ((1 - bb) * ((1 - a) * w[f + sWz] + a * w[f + sWz + ix]) + bb * ((1 - a) * w[f + sWz + jw] + a * w[f + sWz + jw + ix]));
      return out;
    }

    // Move the velocity field along itself: each free face takes the value found where its air came from.
    advectVelocity(dt) {
      const { nx, ny, nz, h, u, v, w, u0, v0, w0, fu, fv, fw } = this;
      u0.set(u); v0.set(v); w0.set(w);
      // sample the old field: swap so velAt reads it
      this.u = u0; this.v = v0; this.w = w0;
      const o = this._vel || (this._vel = [0, 0, 0]), half = 0.5 * dt;
      const trace = (x, y, z, comp) => {
        this.velAt(x, y, z, o);
        const mx = x - half * o[0], my = y - half * o[1], mz = z - half * o[2];
        this.velAt(mx, my, mz, o);
        this.velAt(x - dt * o[0], y - dt * o[1], z - dt * o[2], o);
        return o[comp];
      };
      let f = 0;
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i <= nx; i++, f++) if (fu[f] === FREE) u[f] = trace(i * h, (j + 0.5) * h, (k + 0.5) * h, 0);
      f = 0;
      for (let k = 0; k < nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i < nx; i++, f++) if (fv[f] === FREE) v[f] = trace((i + 0.5) * h, j * h, (k + 0.5) * h, 1);
      f = 0;
      for (let k = 0; k <= nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, f++) if (fw[f] === FREE) w[f] = trace((i + 0.5) * h, (j + 0.5) * h, k * h, 2);
      this.u = u; this.v = v; this.w = w;
    }

    // Warm air is lighter: each upright face is pushed by how much warmer its air is than the
    // average of the region it belongs to (the rest of the weight is carried by the pressure).
    buoyancy(dt) {
      if (!this.gravity) return;
      const { nx, ny, nz, sz, T, w, fw, comp, comps } = this;
      const mean = this._mean && this._mean.length === comps.length ? this._mean : (this._mean = new Float64Array(comps.length));
      for (let m = 0; m < comps.length; m++) { const cells = comps[m]; let s = 0; for (let q = 0; q < cells.length; q++) s += T[cells[q]]; mean[m] = s / cells.length; }
      const kb = dt * GRAV * AIR.beta, top = nx * ny * nz;
      for (let c = sz; c < top; c++) {
        if (fw[c] !== FREE) continue;
        w[c] += kb * (0.5 * (T[c] + T[c - sz]) - mean[comp[c]]);
      }
    }

    applyA(x, y) {
      const { n, sy, sz, Ad, Ax, Ay, Az } = this;
      for (let c = 0; c < n; c++) {
        if (!Ad[c]) { y[c] = 0; continue; }
        let t = Ad[c] * x[c] + Ax[c] * x[c + 1] + Ay[c] * x[c + sy] + Az[c] * x[c + sz];
        if (c >= 1) t += Ax[c - 1] * x[c - 1];
        if (c >= sy) t += Ay[c - sy] * x[c - sy];
        if (c >= sz) t += Az[c - sz] * x[c - sz];
        y[c] = t;
      }
    }
    applyPrecon(r, z) {
      const { n, sy, sz, Ad, Ax, Ay, Az, pre, q } = this;
      for (let c = 0; c < n; c++) {
        if (!Ad[c]) { q[c] = 0; continue; }
        let t = r[c];
        if (c >= 1) t -= Ax[c - 1] * pre[c - 1] * q[c - 1];
        if (c >= sy) t -= Ay[c - sy] * pre[c - sy] * q[c - sy];
        if (c >= sz) t -= Az[c - sz] * pre[c - sz] * q[c - sz];
        q[c] = t * pre[c];
      }
      for (let c = n - 1; c >= 0; c--) {
        if (!Ad[c]) { z[c] = 0; continue; }
        const pc = pre[c];
        z[c] = (q[c] - Ax[c] * pc * z[c + 1] - Ay[c] * pc * z[c + sy] - Az[c] * pc * z[c + sz]) * pc;
      }
    }
    solvePressure(tol, maxIter) {
      const { n, p, b, r, z, s, Ad } = this, y = this.q2 || (this.q2 = new Float64Array(p.length));
      // start from the last pressure field
      this.applyA(p, y);
      let rmax = 0;
      for (let c = 0; c < n; c++) { const v = Ad[c] ? b[c] - y[c] : 0; r[c] = v; const a = v < 0 ? -v : v; if (a > rmax) rmax = a; }
      if (rmax <= tol) return 0;
      this.applyPrecon(r, z);
      let sigma = 0;
      for (let c = 0; c < n; c++) { s[c] = z[c]; sigma += z[c] * r[c]; }
      for (let it = 1; it <= maxIter; it++) {
        this.applyA(s, y);
        let sy2 = 0;
        for (let c = 0; c < n; c++) sy2 += s[c] * y[c];
        if (!(sy2 > 0)) return it;
        const alpha = sigma / sy2;
        rmax = 0;
        for (let c = 0; c < n; c++) { p[c] += alpha * s[c]; const v = r[c] - alpha * y[c]; r[c] = v; const a = v < 0 ? -v : v; if (a > rmax) rmax = a; }
        if (rmax <= tol) return it;
        this.applyPrecon(r, z);
        let sn = 0;
        for (let c = 0; c < n; c++) sn += z[c] * r[c];
        const beta = sn / sigma; sigma = sn;
        for (let c = 0; c < n; c++) s[c] = z[c] + beta * s[c];
      }
      return maxIter;
    }

    // Make the flow add up: what leaves each cell = what its sources supply.
    project(dt) {
      const { nx, ny, nz, n, h, sz, u, v, w, fu, fv, fw, cu, cv, b, p, src, leak, Ad } = this;
      const scale = AIR.rho * h / dt;
      for (let c = 0; c < n; c++) b[c] = Ad[c] ? scale * (h * src[c] - (u[cu[c] + 1] - u[cu[c]] + v[cv[c] + nx] - v[cv[c]] + w[c + sz] - w[c])) : 0;
      // sealed air cannot gain or lose volume: spread any imbalance as a leak through its shell
      leak.fill(0);
      for (const cells of this.closedComps) {
        let sum = 0;
        for (let q = 0; q < cells.length; q++) sum += b[cells[q]];
        const mean = sum / cells.length;
        if (mean !== 0) for (let q = 0; q < cells.length; q++) b[cells[q]] -= mean;
        const lk = -mean / (scale * h);
        for (let q = 0; q < cells.length; q++) leak[cells[q]] = lk;
      }
      this.stats.iters = this.solvePressure(scale * h * this.tolDiv, this.maxIter);
      for (const cells of this.closedComps) {
        let sum = 0;
        for (let q = 0; q < cells.length; q++) sum += p[cells[q]];
        const mean = sum / cells.length;
        for (let q = 0; q < cells.length; q++) p[cells[q]] -= mean;
      }
      const k1 = 1 / scale;
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const c = i + nx * j + sz * k;
        const f = cu[c];
        if (fu[f] === FREE) u[f] -= k1 * (p[c] - (i > 0 ? p[c - 1] : 0));
        if (i === nx - 1 && fu[f + 1] === FREE) u[f + 1] -= k1 * (0 - p[c]);
        const g = cv[c];
        if (fv[g] === FREE) v[g] -= k1 * (p[c] - (j > 0 ? p[c - nx] : 0));
        if (j === ny - 1 && fv[g + nx] === FREE) v[g + nx] -= k1 * (0 - p[c]);
        if (k > 0 && fw[c] === FREE) w[c] -= k1 * (p[c] - p[c - sz]);
      }
    }

    // Move one quantity with the flow. phiOut: its value in air entering from outside the box.
    // ref: a typical value of phi (its mean), used to cancel what little the flow fails to add up by.
    advectScalar(phi, phiOut, ref, supply, dts, nsub) {
      const { nx, ny, nz, n, h, sz, u, v, w, fu, fv, fw, cu, cv, src, res, leak, dq } = this;
      const cdt = dts / h;
      for (let step = 0; step < nsub; step++) {
        dq.fill(0);
        // x faces
        for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
          const row = nx * j + sz * k, f0 = (nx + 1) * (j + ny * k);
          for (let i = 0; i <= nx; i++) {
            const vel = u[f0 + i];
            if (vel === 0) continue;
            const R = row + i, L = R - 1;
            let face;
            if (vel > 0) {
              if (i === 0) face = phiOut;
              else {
                face = phi[L];
                if (i < nx && i >= 2 && fu[f0 + i - 1] !== BLOCKED) { const d = phi[R] - face; if (d !== 0) { const rr = (face - phi[L - 1]) / d; if (rr > 0) face += (rr / (1 + rr)) * (1 - vel * cdt) * d; } }
              }
            } else if (i === nx) face = phiOut;
            else {
              face = phi[R];
              if (i > 0 && i < nx - 1 && fu[f0 + i + 1] !== BLOCKED) { const d = phi[L] - face; if (d !== 0) { const rr = (face - phi[R + 1]) / d; if (rr > 0) face += (rr / (1 + rr)) * (1 + vel * cdt) * d; } }
            }
            const fl = vel * face;
            if (i > 0) dq[L] -= fl;
            if (i < nx) dq[R] += fl;
          }
        }
        // y faces
        for (let k = 0; k < nz; k++) for (let j = 0; j <= ny; j++) {
          const f0 = nx * (j + (ny + 1) * k), row = nx * j + sz * k;
          for (let i = 0; i < nx; i++) {
            const vel = v[f0 + i];
            if (vel === 0) continue;
            const R = row + i, L = R - nx;
            let face;
            if (vel > 0) {
              if (j === 0) face = phiOut;
              else {
                face = phi[L];
                if (j < ny && j >= 2 && fv[f0 + i - nx] !== BLOCKED) { const d = phi[R] - face; if (d !== 0) { const rr = (face - phi[L - nx]) / d; if (rr > 0) face += (rr / (1 + rr)) * (1 - vel * cdt) * d; } }
              }
            } else if (j === ny) face = phiOut;
            else {
              face = phi[R];
              if (j > 0 && j < ny - 1 && fv[f0 + i + nx] !== BLOCKED) { const d = phi[L] - face; if (d !== 0) { const rr = (face - phi[R + nx]) / d; if (rr > 0) face += (rr / (1 + rr)) * (1 + vel * cdt) * d; } }
            }
            const fl = vel * face;
            if (j > 0) dq[L] -= fl;
            if (j < ny) dq[R] += fl;
          }
        }
        // z faces (the floor and ceiling pass nothing)
        for (let c = sz; c < n; c++) {
          const vel = w[c];
          if (vel === 0) continue;
          const L = c - sz, k = (c / sz) | 0;
          let face;
          if (vel > 0) {
            face = phi[L];
            if (k >= 2 && fw[c - sz] !== BLOCKED) { const d = phi[c] - face; if (d !== 0) { const rr = (face - phi[L - sz]) / d; if (rr > 0) face += (rr / (1 + rr)) * (1 - vel * cdt) * d; } }
          } else {
            face = phi[c];
            if (k < nz - 1 && fw[c + sz] !== BLOCKED) { const d = phi[L] - face; if (d !== 0) { const rr = (face - phi[c + sz]) / d; if (rr > 0) face += (rr / (1 + rr)) * (1 + vel * cdt) * d; } }
          }
          const fl = vel * face;
          dq[L] -= fl; dq[c] += fl;
        }
        for (let c = 0; c < n; c++) {
          const s = src[c], lk = leak[c];
          let d = dq[c] / h + ref * (res[c] - lk) + lk * (lk < 0 ? phi[c] : phiOut);
          if (s > 0) d += s * (supply ? supply[c] : 0); else if (s < 0) d += s * phi[c];
          phi[c] += dts * d;
        }
      }
      void cu; void cv;
    }

    // Heat that does not ride on the air: through walls, the ceiling and the floor, from sources, into the heat stores.
    heatStep(dt) {
      const { n, nx, ny, nz, sz, h, T, heat, wallA, wallB, wallGa, wallGb, wallC, wallT, topG, botG, roomOf } = this;
      const cellC = AIR.rhoCp * h * h * h, k = dt / cellC;
      const solar = this.solar, wallSun = this.wallSun;
      const gain = this.gain, topCell = this.topCell;
      for (let c = 0; c < n; c++) { const q = heat[c] + solar[c] + gain[c]; if (q !== 0) T[c] += dt * q / AIR.rhoCp; }
      let loss = 0;
      for (let m = 0; m < this.wallN; m++) {
        const a = wallA[m], bq = wallB[m], tw = wallT[m];
        const qa = wallGa[m] * (T[a] - tw);
        let qb = 0;
        T[a] -= k * qa;
        if (bq >= 0) { qb = wallGb[m] * (T[bq] - tw); T[bq] -= k * qb; if (roomOf[bq] < 0 && roomOf[a] >= 0) loss -= qb; else if (roomOf[a] < 0 && roomOf[bq] >= 0) loss -= qa; }
        else { qb = wallGb[m] * (this.tout - tw); loss -= qb; }
        wallT[m] = tw + dt * (qa + qb + wallSun[m]) / wallC[m];
      }
      this.stats.wallLoss = loss;
      let top = 0, bot = 0;
      const lay = nx * ny;
      for (let q = 0; q < lay; q++) {
        const g = topG[q];
        if (g > 0) { const c = topCell[q], w = g * (T[c] - this.topT[q]); T[c] -= k * w; top += w; this.topJ[q] += w * dt; }
        const g2 = botG[q];
        if (g2 > 0) { const w = g2 * (T[q] - this.tBelow); T[q] -= k * w; bot += w; }
      }
      this.stats.topLoss = top; this.stats.botLoss = bot;
      // through the floor between two storeys
      { const cols = this.upCols, { upG, upT, upJ, upCell } = this; for (let m = 0; m < cols.length; m++) { const q = cols[m], c = upCell[q], w = upG[q] * (T[c] - upT[q]); T[c] -= k * w; upJ[q] += w * dt; } }
      { const cols = this.dnCols, { dnG, dnT, dnJ } = this; for (let m = 0; m < cols.length; m++) { const q = cols[m], w = dnG[q] * (T[q] - dnT[q]); T[q] -= k * w; dnJ[q] += w * dt; } }
      if (this.hasMass) {
        const { massH, massC, massS, Tm } = this;
        for (let c = 0; c < n; c++) {
          const hm = massH[c];
          if (hm <= 0) continue;
          const q = hm * (Tm[c] - T[c]);            // W/m3 from the store to the air
          T[c] += dt * q / AIR.rhoCp;
          Tm[c] += dt * (massS[c] + this.massQ[c] - q) / massC[c];
        }
      }
      // outdoor air is held near the weather's temperature and humidity
      const a = 1 - Math.exp(-dt / 120), hum = this.hum, wo = this.humOut;
      { const tf = this.tFar; for (let c = 0; c < n; c++) if (roomOf[c] === -2) { T[c] += (tf - T[c]) * a; hum[c] += (wo - hum[c]) * a; } }
      if (this.leakQ > 0) this.ventStep(dt);
    }

    // The leaks let in this much outdoor air (m3/s), shared out over the cells along the outside walls.
    setLeak(Q) {
      const { vent, ventCells, ventW } = this;
      for (let k = 0; k < ventCells.length; k++) vent[ventCells[k]] = Q * ventW[k];
      this.leakQ = Q;
    }
    // Air traded with outdoors through the leaks: the air of each cell along an outside wall is
    // replaced, bit by bit, with outdoor air (its temperature, its moisture, no CO2 or smoke).
    ventStep(dt) {
      const { vent, ventCells, T, h } = this, tout = this.tLeak == null ? this.tout : this.tLeak, wo = this.humLeak == null ? this.humOut : this.humLeak;      // (by way of damp ground, the leak air is damper: see GROUNDS in scene.js)
      const hum = this.humOn ? this.hum : null, co2 = this.co2Active ? this.co2 : null, smoke = this.smokeActive ? this.smoke : null;
      let loss = 0;
      for (let k = 0; k < ventCells.length; k++) {
        const c = ventCells[k], vn = vent[c], f = 1 - Math.exp(-vn * dt);
        loss += (vn + this.mk[c]) * (T[c] - tout);
        T[c] += (tout - T[c]) * f;
        if (hum) hum[c] += (wo - hum[c]) * f;
        if (co2) co2[c] -= co2[c] * f;
        if (smoke) smoke[c] -= smoke[c] * f;
      }
      this.stats.leakLoss = loss * AIR.rhoCp * h * h * h;
    }
    // Heat the leaks carry out of the building right now, W.
    leakHeat() {
      const { vent, ventCells, T, h } = this;
      let loss = 0;
      const tl = this.tLeak == null ? this.tout : this.tLeak, mk = this.mk;
      for (let k = 0; k < ventCells.length; k++) { const c = ventCells[k]; loss += (vent[c] + mk[c]) * (T[c] - tl); }
      return loss * AIR.rhoCp * h * h * h;
    }

    // Water vapour meets the surfaces of walls, windows and doors. Each side of a wall face has a
    // surface temperature between its air and the wall's own lump. Where the air next to it holds
    // more vapour than air at that temperature can, water (or frost, below freezing) comes out onto
    // the surface, at the rate convection brings it; a wet surface dries when the air can take it
    // back. The heat given up in condensing goes into the wall.
    surfaceMoisture(dt) {
      const { h, T, hum, spd, wallA, wallB, wallGa, wallGb, wallC, wallT, wallArea, wallWa, wallWb } = this;
      const rho = AIR.rho, cellM = rho * h * h * h;
      if (this.hasSoak) this.soakStep(dt);
      let net = 0;
      const side = (m, cell, g, wet) => {
        const A = wallArea[m], ta = T[cell], ts = ta - (ta - wallT[m]) * g / (FILM_STILL * A), ws = wSat(ts);
        let gm = rho * (FILM_CONV + FILM_PER_SPEED * spd[cell]) / AIR.rhoCp * (hum[cell] - ws) * A;      // kg/s onto the surface
        if (gm < 0) { const avail = wet[m] * A / dt; if (!(avail > 0)) return; if (-gm > avail) gm = -avail; }
        else { const lim = 0.5 * cellM * (hum[cell] - ws) / dt; if (gm > lim) gm = lim; }
        hum[cell] -= gm * dt / cellM;
        wet[m] += gm * dt / A; if (wet[m] < 0) wet[m] = 0;
        wallT[m] += gm * dt * (ts < 0 ? L_SUB : L_VAP) / wallC[m];
        net += gm;
      };
      for (let m = 0; m < this.wallN; m++) {
        side(m, wallA[m], wallGa[m], wallWa);
        if (wallB[m] >= 0) side(m, wallB[m], wallGb[m], wallWb);
      }
      this.stats.condense = net;
    }
    // Vapour traded with what the rooms' materials hold (see soakStep in the flat solver: the same rule).
    soakStep(dt) {
      const { n, hum, T, Tm, soak, soakH, soakC, massH, massC } = this, rho = AIR.rho;
      for (let c = 0; c < n; c++) {
        const g = soakH[c];
        if (!(g > 0)) continue;
        const st = massH[c] > 0, q = (hum[c] - wSat(st ? Tm[c] : T[c]) * soak[c]) * (1 - Math.exp(-g * dt));   // kg/kg out of the air
        hum[c] -= q;
        soak[c] += rho * q / soakC[c];
        if (st) Tm[c] += rho * q * L_VAP / massC[c];
      }
    }
    soakLong(Dt) {
      const { n, hum, T, Tm, soak, soakH, soakC, massH, massC } = this;
      for (let c = 0; c < n; c++) {
        const g = soakH[c];
        if (!(g > 0)) continue;
        const st = massH[c] > 0, s = wSat(st ? Tm[c] : T[c]), a = soakC[c] / (AIR.rho * Dt), was = soak[c];
        soak[c] = (a * was + g * hum[c]) / (a + g * s);
        if (st) Tm[c] += (soak[c] - was) * soakC[c] * L_VAP / massC[c];
      }
    }
    settleSoak() {
      const { n, hum, T, Tm, soak, soakH, massH } = this;
      for (let c = 0; c < n; c++) soak[c] = soakH[c] > 0 ? Math.min(1, hum[c] / wSat(massH[c] > 0 ? Tm[c] : T[c])) : 0;
    }
    // Water in the building, kg: vapour in the air, water or frost on surfaces, and what the materials hold.
    totalWater() {
      const { n, h, hum, wallArea, wallWa, wallWb, soak, soakC } = this;
      let vap = 0, surf = 0, held = 0;
      for (let c = 0; c < n; c++) { vap += hum[c]; if (soakC[c] > 0) held += soakC[c] * soak[c]; }
      for (let m = 0; m < this.wallN; m++) surf += (wallWa[m] + wallWb[m]) * wallArea[m];
      return { vapour: vap * AIR.rho * h * h * h, surface: surf, held: held * h * h * h };
    }

    transport(dt) {
      const { nx, n, h, sz, u, v, w, cu, cv, src, res, spd, T } = this;
      let maxOut = 0, maxSpd = 0;
      for (let c = 0; c < n; c++) {
        const uL = u[cu[c]], uR = u[cu[c] + 1], vF = v[cv[c]], vB = v[cv[c] + nx], wD = w[c], wU = w[c + sz];
        res[c] = (uR - uL + vB - vF + wU - wD) / h - src[c];
        const out = (uL < 0 ? -uL : 0) + (uR > 0 ? uR : 0) + (vF < 0 ? -vF : 0) + (vB > 0 ? vB : 0) + (wD < 0 ? -wD : 0) + (wU > 0 ? wU : 0);
        if (out > maxOut) maxOut = out;
        const cx = 0.5 * (uL + uR), cy = 0.5 * (vF + vB), cz = 0.5 * (wD + wU), sp = Math.sqrt(cx * cx + cy * cy + cz * cz);
        spd[c] = sp; if (sp > maxSpd) maxSpd = sp;
      }
      let nsub = Math.ceil(maxOut * dt / h / 0.5);
      if (!(nsub >= 1)) nsub = 1; else if (nsub > 60) nsub = 60;
      const dts = dt / nsub;
      this.stats.nsub = nsub; this.stats.maxSpeed = maxSpd;
      this.updatePortals(); this.updateDucts(); this.spreadAtticHeat();
      let tsum = 0;
      for (let c = 0; c < n; c++) tsum += T[c];
      this.advectScalar(T, this.tFar, tsum / n, this.srcT, dts, nsub);
      this.heatStep(dt);
      if (this.smokeActive) { this.advectScalar(this.smoke, 0, 0, this.srcS, dts, nsub); const a = this.smoke, s = this.smokeSrc; for (let c = 0; c < n; c++) a[c] += dt * s[c]; }
      if (this.co2Active) { this.advectScalar(this.co2, 0, 0, this.srcC, dts, nsub); const a = this.co2, s = this.co2Src; for (let c = 0; c < n; c++) a[c] += dt * s[c]; }
      if (this.humOn) { this.advectScalar(this.hum, this.humOut, 0, this.srcW, dts, nsub); const a = this.hum, s = this.humSrc; for (let c = 0; c < n; c++) a[c] += dt * s[c]; this.surfaceMoisture(dt); }
    }

    // Heat that ducts lose into an attic which is part of this air goes into that attic's cells.
    spreadAtticHeat() {
      const list = this.atticCells, R = this.planRoof;
      if (!list.length || !R) return;
      const vol = this.h * this.h * this.h, gain = this.gain;
      for (let z = 0; z < list.length; z++) {
        const cells = list[z], w = cells.length && z < R.ductW.length ? R.ductW[z] / (cells.length * vol) : 0;
        if (cells.length && gain[cells[0]] !== w) for (let q = 0; q < cells.length; q++) gain[cells[q]] = w;
      }
    }

    step(dt) {
      // with a graphics-card solver attached (gpu3.js), the work done on every cell runs there
      // (if the card's context is lost mid-run, it says so and the processor takes this step and the rest)
      if (this.gpu && !this.gpu.lost && this.gpu.step(this, dt) !== false) return;
      this.advectVelocity(dt);
      this.buoyancy(dt);
      this.enforce();
      this.project(dt);
      this.transport(dt);
      if (this.planRoof) this.planRoof.advance(this, dt);
      this.time += dt; this.steps++;
    }

    // ---- fast-forward ---------------------------------------------------------------------
    // As in the flat solver: the air is run for a moment while its mean flow is gathered, then
    // heat, moisture and tracers take one long step with that flow held. The long step is
    // implicit (each cell's new value depends on its neighbours' new values), so it is stable
    // however long it is; the equations are solved by sweeping back and forth until they settle.
    beginMean() {
      if (!this.um) { this.um = new Float64Array(this.nu); this.vm = new Float64Array(this.nv); this.wm = new Float64Array(this.nw); }
      this.um.fill(0); this.vm.fill(0); this.wm.fill(0); this.meanN = 0;
    }
    addMean() {
      const { u, v, w, um, vm, wm } = this;
      for (let i = 0; i < um.length; i++) um[i] += u[i];
      for (let i = 0; i < vm.length; i++) vm[i] += v[i];
      for (let i = 0; i < wm.length; i++) wm[i] += w[i];
      this.meanN++;
    }

    longStep(Dt) {
      const { n, nx, h, sz, cu, cv, src, res, spd, T, roomOf } = this;
      if (!this.lin) {
        const A = () => new Float64Array(n);
        this.lin = { xm: A(), xp: A(), ym: A(), yp: A(), zm: A(), zp: A(), aP: A(), bb: A(), old: A(), rec: [] };
      }
      let U = this.u, V = this.v, W = this.w;
      if (this.meanN > 0) {
        const k = 1 / this.meanN; U = this.um; V = this.vm; W = this.wm;
        for (let i = 0; i < U.length; i++) U[i] *= k;
        for (let i = 0; i < V.length; i++) V[i] *= k;
        for (let i = 0; i < W.length; i++) W[i] *= k;
        this.meanN = 0;
      }
      let tsum = 0;
      for (let c = 0; c < n; c++) {
        const uL = U[cu[c]], uR = U[cu[c] + 1], vF = V[cv[c]], vB = V[cv[c] + nx], wD = W[c], wU = W[c + sz];
        res[c] = (uR - uL + vB - vF + wU - wD) / h - src[c];
        const cx = 0.5 * (uL + uR), cy = 0.5 * (vF + vB), cz = 0.5 * (wD + wU);
        spd[c] = Math.sqrt(cx * cx + cy * cy + cz * cz);
        tsum += T[c];
      }
      const L = this.lin, old = L.old;
      old.set(T);
      this.updatePortals(); this.updateDucts(); this.spreadAtticHeat();
      this.assemble('heat', T, Dt, U, V, W, tsum / n, this.tFar, this.srcT, null);
      let sweeps = this.sweep(T, 2e-6, 200);
      if (this.ducts.length) {
        // ducts take in the air as it is at the end of the step: bring the supply air in line with it and solve again
        for (let pass = 0; pass < 4; pass++) {
          const before = [];
          for (const s of this.ducts) for (const t of s.supTerms) before.push(t.temp);
          this.updatePortals(); this.updateDucts(); this.spreadAtticHeat();
          let worst = 0, i = 0;
          for (const s of this.ducts) for (const t of s.supTerms) { const d = Math.abs(t.temp - before[i++]); if (d > worst) worst = d; }
          if (!(worst > 1e-3)) break;
          const keep = Float64Array.from(T);
          T.set(old);
          this.assemble('heat', T, Dt, U, V, W, tsum / n, this.tFar, this.srcT, null);
          T.set(keep);
          sweeps += this.sweep(T, 2e-6, 120);
        }
      }
      // the walls' own lumps, the heat stores, and the heat that went up through the ceilings
      const { wallA, wallB, wallGa, wallGb, wallC, wallT, wallSun, topG, topT, topJ } = this;
      for (let m = 0; m < this.wallN; m++) {
        const cw = wallC[m] / Dt, b = wallB[m], ga = wallGa[m], gb = wallGb[m];
        wallT[m] = (cw * wallT[m] + ga * T[wallA[m]] + gb * (b >= 0 ? T[b] : this.tout) + wallSun[m]) / (cw + ga + gb);
      }
      if (this.hasMass) {
        const { massH, massC, massS, massQ, Tm } = this;
        for (let c = 0; c < n; c++) { const hm = massH[c]; if (hm > 0) { const a = massC[c] / Dt; Tm[c] = (a * Tm[c] + hm * T[c] + massS[c] + massQ[c]) / (a + hm); } }
      }
      const topCell = this.topCell;
      for (let q = 0; q < sz; q++) if (topG[q] > 0) topJ[q] += topG[q] * (T[topCell[q]] - topT[q]) * Dt;
      { const cols = this.upCols, { upG, upT, upJ, upCell } = this; for (let m = 0; m < cols.length; m++) { const q = cols[m]; upJ[q] += upG[q] * (T[upCell[q]] - upT[q]) * Dt; } }
      { const cols = this.dnCols, { dnG, dnT, dnJ } = this; for (let m = 0; m < cols.length; m++) { const q = cols[m]; dnJ[q] += dnG[q] * (T[q] - dnT[q]) * Dt; } }
      // how far the rooms' air moved: sets the length of the next long step
      // (judged by where each room is heading, not by its flicker from one step to the next: see the flat solver)
      let ch = 0;
      if (!this.trend || this.trend.length !== this.rooms.length) this.trend = new Float64Array(this.rooms.length).fill(NaN);
      for (let r = 0; r < this.rooms.length; r++) {
        const cells = this.rooms[r];
        if (cells.length < 20) continue;
        let d = 0;
        for (let k = 0; k < cells.length; k++) d += T[cells[k]] - old[cells[k]];
        d /= cells.length;
        const tr = this.trend[r] === this.trend[r] ? 0.5 * this.trend[r] + 0.5 * d : d;
        this.trend[r] = tr;
        ch = Math.max(ch, Math.abs(tr));
      }
      this.stats.longChange = ch;
      if (this.smokeActive) { this.assemble('tracer', this.smoke, Dt, U, V, W, 0, 0, this.srcS, this.smokeSrc); sweeps += this.sweep(this.smoke, 1e-9, 120); }
      if (this.co2Active) { this.assemble('tracer', this.co2, Dt, U, V, W, 0, 0, this.srcC, this.co2Src); sweeps += this.sweep(this.co2, 1e-5, 120); }
      if (this.humOn) {
        this.assemble('hum', this.hum, Dt, U, V, W, 0, this.humOut, this.srcW, this.humSrc);
        sweeps += this.sweep(this.hum, 1e-10, 120);
        // what condensed or dried off in the step, and the heat that went with it
        const hum = this.hum, { wallWa, wallWb, wallArea } = this;
        let net = 0;
        for (const r of L.rec) {
          const wet = r.side ? wallWb : wallWa, A = wallArea[r.m];
          let dm = r.x >= 0 ? -r.x : AIR.rho * r.hmA * (hum[r.cell] - r.ws) * Dt;        // kg onto the surface
          if (wet[r.m] * A + dm < 0) dm = -wet[r.m] * A;
          wet[r.m] += dm / A; if (wet[r.m] < 1e-12) wet[r.m] = 0;
          wallT[r.m] += dm * (r.ts < 0 ? L_SUB : L_VAP) / wallC[r.m];
          net += dm;
        }
        this.stats.condense = net / Dt;
        if (this.hasSoak) this.soakLong(Dt);
      }
      this.stats.sweeps = sweeps;
      const k = 1 - Math.exp(-Dt / 120), hum = this.hum;
      { const tf = this.tFar; for (let c = 0; c < n; c++) if (roomOf[c] === -2) { T[c] += (tf - T[c]) * k; hum[c] += (this.humOut - hum[c]) * k; } }
      this.time += Dt;
      if (this.planRoof) this.planRoof.advance(this, Dt);
    }

    // The equations of one long step for phi. For every cell (everything per m2 of cell face):
    //   aP phi = xm phi[west] + xp phi[east] + ym phi[north] + yp phi[south] + zm phi[below] + zp phi[above] + bb
    assemble(kind, phi, Dt, U, V, W, ref, phiOut, supply, rate) {
      const { n, nx, ny, nz, h, sz, cu, cv, src, res, leak, topCell, gain } = this, L = this.lin, { xm, xp, ym, yp, zm, zp, aP, bb } = L;
      const isHeat = kind === 'heat', isHum = kind === 'hum', adv = isHeat ? AIR.rhoCp : 1, cap = adv * h / Dt, h2 = h * h;
      for (let c = 0; c < n; c++) {
        const i = c % nx, j = ((c / nx) | 0) % ny, k = (c / sz) | 0;
        let ap = cap, b = cap * phi[c], vel;
        vel = U[cu[c]];
        if (i > 0) { xm[c] = vel > 0 ? adv * vel : 0; if (vel < 0) ap -= adv * vel; } else { xm[c] = 0; if (vel > 0) b += adv * vel * phiOut; else ap -= adv * vel; }
        vel = U[cu[c] + 1];
        if (i < nx - 1) { xp[c] = vel < 0 ? -adv * vel : 0; if (vel > 0) ap += adv * vel; } else { xp[c] = 0; if (vel < 0) b -= adv * vel * phiOut; else ap += adv * vel; }
        vel = V[cv[c]];
        if (j > 0) { ym[c] = vel > 0 ? adv * vel : 0; if (vel < 0) ap -= adv * vel; } else { ym[c] = 0; if (vel > 0) b += adv * vel * phiOut; else ap -= adv * vel; }
        vel = V[cv[c] + nx];
        if (j < ny - 1) { yp[c] = vel < 0 ? -adv * vel : 0; if (vel > 0) ap += adv * vel; } else { yp[c] = 0; if (vel < 0) b -= adv * vel * phiOut; else ap += adv * vel; }
        vel = W[c];
        zm[c] = k > 0 && vel > 0 ? adv * vel : 0; if (k > 0 && vel < 0) ap -= adv * vel;
        vel = W[c + sz];
        zp[c] = k < nz - 1 && vel < 0 ? -adv * vel : 0; if (k < nz - 1 && vel > 0) ap += adv * vel;
        const sv = src[c], lk = leak[c];
        if (sv > 0) b += adv * h * sv * (supply ? supply[c] : 0); else if (sv < 0) ap -= adv * h * sv;
        b += adv * h * ref * (res[c] - lk);
        if (lk < 0) ap -= adv * h * lk; else b += adv * h * lk * phiOut;
        // leaks in the shell: this cell's air traded for outdoor air
        const vn = this.vent[c];
        if (vn > 0) { ap += adv * h * vn; b += adv * h * vn * (isHum && this.humLeak != null ? this.humLeak : isHeat && this.tLeak != null ? this.tLeak : phiOut); }
        if (isHeat) {
          b += (this.heat[c] + this.solar[c] + gain[c]) * h;
          const hm = this.massH[c];
          if (hm > 0) { const a = this.massC[c] / Dt; ap += h * hm * a / (a + hm); b += h * hm * (a * this.Tm[c] + this.massS[c] + this.massQ[c]) / (a + hm); }
          if (c === topCell[c - sz * k]) { const g = this.topG[c - sz * k]; if (g > 0) { ap += g / h2; b += g / h2 * this.topT[c - sz * k]; } }
          if (k === 0) { const g = this.botG[c]; if (g > 0) { ap += g / h2; b += g / h2 * this.tBelow; } }
          if (k === 0) { const g = this.dnG[c]; if (g > 0) { ap += g / h2; b += g / h2 * this.dnT[c]; } }
          { const q = c - sz * k, g = this.upG[q]; if (g > 0 && c === this.upCell[q]) { ap += g / h2; b += g / h2 * this.upT[q]; } }
        } else if (rate) b += h * rate[c];
        if (isHum && this.soakH[c] > 0) {
          // what the room's materials hold, solved together with the air cell they trade vapour with
          const sg = this.soakH[c], s = wSat(this.massH[c] > 0 ? this.Tm[c] : this.T[c]), a = this.soakC[c] / (AIR.rho * Dt), kk = h * sg * a / (a + sg * s);
          ap += kk; b += kk * s * this.soak[c];
        }
        aP[c] = ap; bb[c] = b;
      }
      const { wallA, wallB, wallGa, wallGb, wallC, wallT } = this;
      if (isHeat) {
        // walls: each face's lump is solved together with the air on its two sides
        const wallSun = this.wallSun;
        for (let m = 0; m < this.wallN; m++) {
          const a = wallA[m], bq = wallB[m], ga = wallGa[m], gb = wallGb[m], cw = wallC[m] / Dt, D = cw + ga + gb, held = (cw * wallT[m] + wallSun[m]) / D;
          aP[a] += (ga - ga * ga / D) / h2; bb[a] += ga * held / h2;
          if (bq >= 0) {
            aP[bq] += (gb - gb * gb / D) / h2; bb[bq] += gb * held / h2;
            const x = ga * gb / D / h2;
            if (bq - a === 1) { xp[a] += x; xm[bq] += x; } else if (bq - a === nx) { yp[a] += x; ym[bq] += x; } else if (bq - a === sz) { zp[a] += x; zm[bq] += x; }
            else { bb[a] += x * phi[bq]; bb[bq] += x * phi[a]; }
          } else bb[a] += ga * gb * this.tout / D / h2;
        }
      } else if (isHum) {
        // surfaces: vapour condenses where the air holds more than the surface can bear, and a wet surface dries
        const T = this.T, spd = this.spd, rec = L.rec, { wallWa, wallWb, wallArea } = this;
        rec.length = 0;
        const side = (m, cell, g, wet, sd) => {
          const A = wallArea[m], ta = T[cell], ts = ta - (ta - wallT[m]) * g / (FILM_STILL * A), ws = wSat(ts);
          const hmA = (FILM_CONV + FILM_PER_SPEED * spd[cell]) / AIR.rhoCp * A, here = phi[cell];
          if (here > ws) { aP[cell] += hmA / h2; bb[cell] += hmA / h2 * ws; rec.push({ m, cell, side: sd, hmA, ws, ts, x: -1 }); }
          else if (wet[m] > 0) {
            const avail = wet[m] * A, could = AIR.rho * hmA * (ws - here) * Dt;
            if (could >= avail) { bb[cell] += avail / AIR.rho / Dt / h2; rec.push({ m, cell, side: sd, hmA, ws, ts, x: avail }); }
            else { aP[cell] += hmA / h2; bb[cell] += hmA / h2 * ws; rec.push({ m, cell, side: sd, hmA, ws, ts, x: -1 }); }
          }
        };
        for (let m = 0; m < this.wallN; m++) { side(m, wallA[m], wallGa[m], wallWa, 0); if (wallB[m] >= 0) side(m, wallB[m], wallGb[m], wallWb, 1); }
      }
    }

    // Sweeping settles differences between neighbours quickly, but the level of a whole room only
    // slowly (in a long step a room's air is tied loosely to everything else). So now and then the
    // equations of each room are added up and every room, and the outdoors, is shifted as a whole
    // by what makes its sum come out right (a block correction).
    blockCorrect(phi) {
      const { n, sy, sz, roomOf } = this, L = this.lin, { xm, xp, ym, yp, zm, zp, aP, bb } = L, nb = this.rooms.length + 1, out = nb - 1;
      if (!L.M || L.M.length !== nb * nb) { L.M = new Float64Array(nb * nb); L.r = new Float64Array(nb); }
      const M = L.M, r = L.r, blk = (c) => (roomOf[c] >= 0 && roomOf[c] < out ? roomOf[c] : out);
      M.fill(0); r.fill(0);
      for (let c = 0; c < n; c++) {
        const B = blk(c), row = B * nb;
        let res = bb[c] - aP[c] * phi[c], a;
        M[row + B] += aP[c];
        if ((a = xm[c]) !== 0) { res += a * phi[c - 1]; M[row + blk(c - 1)] -= a; }
        if ((a = xp[c]) !== 0) { res += a * phi[c + 1]; M[row + blk(c + 1)] -= a; }
        if ((a = ym[c]) !== 0) { res += a * phi[c - sy]; M[row + blk(c - sy)] -= a; }
        if ((a = yp[c]) !== 0) { res += a * phi[c + sy]; M[row + blk(c + sy)] -= a; }
        if ((a = zm[c]) !== 0) { res += a * phi[c - sz]; M[row + blk(c - sz)] -= a; }
        if ((a = zp[c]) !== 0) { res += a * phi[c + sz]; M[row + blk(c + sz)] -= a; }
        r[B] += res;
      }
      // solve M d = r by elimination (a handful of unknowns)
      for (let i = 0; i < nb; i++) {
        let piv = i;
        for (let q = i + 1; q < nb; q++) if (Math.abs(M[q * nb + i]) > Math.abs(M[piv * nb + i])) piv = q;
        if (!(Math.abs(M[piv * nb + i]) > 1e-30)) { r[i] = 0; M[i * nb + i] = 1; continue; }
        if (piv !== i) { for (let q = 0; q < nb; q++) { const t = M[i * nb + q]; M[i * nb + q] = M[piv * nb + q]; M[piv * nb + q] = t; } const t = r[i]; r[i] = r[piv]; r[piv] = t; }
        for (let q = i + 1; q < nb; q++) {
          const f = M[q * nb + i] / M[i * nb + i];
          if (f === 0) continue;
          for (let k = i; k < nb; k++) M[q * nb + k] -= f * M[i * nb + k];
          r[q] -= f * r[i];
        }
      }
      for (let i = nb - 1; i >= 0; i--) { let v = r[i]; for (let k = i + 1; k < nb; k++) v -= M[i * nb + k] * r[k]; r[i] = v / M[i * nb + i]; }
      for (let c = 0; c < n; c++) phi[c] += r[blk(c)];
    }

    sweep(phi, tol, maxSweeps) {
      const { n, sy, sz } = this, { xm, xp, ym, yp, zm, zp, aP, bb } = this.lin;
      for (let it = 1; it <= maxSweeps; it++) {
        if (it % 6 === 1) this.blockCorrect(phi);
        let worst = 0;
        for (let pass = 0; pass < 2; pass++) {
          for (let q = 0; q < n; q++) {
            const c = pass ? n - 1 - q : q;
            let r = bb[c];
            if (xm[c] !== 0) r += xm[c] * phi[c - 1];
            if (xp[c] !== 0) r += xp[c] * phi[c + 1];
            if (ym[c] !== 0) r += ym[c] * phi[c - sy];
            if (yp[c] !== 0) r += yp[c] * phi[c + sy];
            if (zm[c] !== 0) r += zm[c] * phi[c - sz];
            if (zp[c] !== 0) r += zp[c] * phi[c + sz];
            const v = r / aP[c], d = v - phi[c];
            if (d > worst) worst = d; else if (-d > worst) worst = -d;
            phi[c] = v;
          }
        }
        if (worst < tol) return it;
      }
      return maxSweeps;
    }

    // ---- reading it ---------------------------------------------------------------------
    cellAt(x, y, z) {
      const h = this.h, i = Math.floor(x / h), j = Math.floor(y / h), k = Math.floor(z / h);
      if (i < 0 || j < 0 || k < 0 || i >= this.nx || j >= this.ny || k >= this.nz) return -1;
      return i + this.nx * j + this.sz * k;
    }
    // heat held by the air, the walls and the heat stores, J (against 0 C)
    totalEnergy() {
      const { n, h, T, wallC, wallT, massC, Tm } = this, vol = h * h * h;
      let e = 0;
      for (let c = 0; c < n; c++) e += AIR.rhoCp * vol * T[c];
      for (let m = 0; m < this.wallN; m++) e += wallC[m] * wallT[m];
      if (this.hasMass) for (let c = 0; c < n; c++) if (massC[c] > 0) e += massC[c] * vol * Tm[c];
      return e;
    }
    maxDivergenceError() {
      const { n, nx, h, sz, u, v, w, cu, cv, src, leak, Ad } = this;
      let m = 0;
      for (let c = 0; c < n; c++) {
        if (!Ad[c]) continue;
        const d = Math.abs((u[cu[c] + 1] - u[cu[c]] + v[cv[c] + nx] - v[cv[c]] + w[c + sz] - w[c]) / h - src[c] - leak[c]);
        if (d > m) m = d;
      }
      return m;
    }
    // mean temperature of each layer of a set of cells (or of everything), floor first
    layerTemps(cells) {
      const { nz, sz, T, n } = this, sum = new Float64Array(nz), cnt = new Float64Array(nz);
      if (cells) for (let q = 0; q < cells.length; q++) { const k = (cells[q] / sz) | 0; sum[k] += T[cells[q]]; cnt[k]++; }
      else for (let c = 0; c < n; c++) { const k = (c / sz) | 0; sum[k] += T[c]; cnt[k]++; }
      return Array.from(sum, (s, k) => (cnt[k] ? s / cnt[k] : NaN));
    }
  }
  // heat carried by ducts: the flat solver's routine works on any arrays of cells
  Sim3.prototype.updateDucts = AirSim.Sim.prototype.updateDucts;
  Sim3.prototype.updatePortals = AirSim.Sim.prototype.updatePortals;      // (a dust collector that hands its air back: the layout's portals)

  return { Sim3, BLOCKED, FREE, FIXED };
});

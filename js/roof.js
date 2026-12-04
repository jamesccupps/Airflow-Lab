// Airflow Lab: the roof and attic of a building drawn from above.
//
// The floor plan gives the outline of the building. Over it goes a roof of a chosen shape and
// pitch, with eaves that reach past the walls. The model lives on the cells of the floor plan:
//
//   rooms  --ceiling (its insulation)-->  attic air  --roof deck-->  snow, ice, water  --> outdoors
//
//   - Each closed-in part of the building has one attic: a volume of air at one temperature. It
//     gains heat through the ceiling and from ducts that run through it, trades heat with the
//     underside of the roof deck and the end walls, and is flushed by outdoor air through its
//     vents. That vent flow is driven by wind and by the attic being warmer than outdoors
//     (ASHRAE: Q = Cd A sqrt(2 g H dT / T) for the stack, Q = Cv A U for the wind, combined in
//     quadrature).
//   - Each cell of roof has a deck with its own temperature and heat capacity. Above it lie
//     snow, ice and liquid water (kg per m2). Snow and ice insulate. Where the deck under the
//     snow would be above freezing, the snow melts at its base; where the sun or warm air heats
//     the top, it melts from above. Meltwater runs down the slope. Over the eaves, which have
//     outdoor air under them, the deck is below freezing and the water freezes into ice; ice
//     raises the surface, so water pools behind it: an ice dam.
//   - The sun heats each slope by how squarely it faces the sun; a clear sky cools the roof.
//   - A flat roof has no attic: its deck sits on the ceiling's insulation.
//
// With no roof drawn, the ceiling loses heat to the outdoor temperature, as if a well-vented
// attic were above it. All SI. No DOM here: runs in the browser and in Node for the tests.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const AirSim = node ? require('./sim.js') : root.AirSim;
  const api = factory(AirSim);
  if (node) module.exports = api; else root.AirRoof = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (AirSim) {
  'use strict';
  const { AIR, GRAV, FILM_STILL, FILM_PER_SPEED, kSnow, L_FUS, RHO_ICE, RHO_WATER } = AirSim;
  const K_ICE = 2.2;

  const KINDS = {
    none: { label: 'None drawn (ceiling to outdoor air)' },
    gable: { label: 'Gable: two slopes', attic: true },
    hip: { label: 'Hip: four slopes', attic: true },
    shed: { label: 'Shed: one slope', attic: true },
    flat: { label: 'Flat' },
  };
  // Net free vent area as a share of the attic floor: the building-code minimum is 1/300.
  const VENTS = {
    sealed: { label: 'No vents (leaks only)', ratio: 6000 },
    code: { label: 'Vented: 1 sq ft per 300', ratio: 300 },
    open: { label: 'Well vented: 1 per 150', ratio: 150 },
  };
  // Asphalt shingles on plywood sheathing: resistance (m2.K/W), heat capacity (J/m2.K), share of sunlight absorbed.
  const DECK = { rsi: 0.17, cap: 1.8e4, sun: 0.85 };
  const SNOW_SUN = 0.25;                 // snow reflects most sunlight
  const HEEL = 0.1, HEEL_FLAT = 0.3;     // m, the roof above the top of the walls
  const FRAME_CAP = 8000;                // J/K per m2 of attic floor: rafters, joists and the top of the insulation
  const END_WALL_U = 1 / (0.35 + 2 / FILM_STILL);   // W/m2.K, uninsulated end walls of an attic
  const DEFAULTS = { kind: 'none', pitch: 6, ridge: 'auto', over: 0.4, vent: 'code' };

  // Grow a set of cells by k cells in every direction (a square reach, so eaves stay straight).
  function dilate(src, nx, ny, k) {
    if (k <= 0) return Uint8Array.from(src);
    const tmp = new Uint8Array(nx * ny), out = new Uint8Array(nx * ny);
    for (let j = 0; j < ny; j++) {
      let last = -1e9;
      for (let i = 0; i < nx; i++) { if (src[i + j * nx]) last = i; if (i - last <= k) tmp[i + j * nx] = 1; }
      last = 1e9;
      for (let i = nx - 1; i >= 0; i--) { if (src[i + j * nx]) last = i; if (last - i <= k) tmp[i + j * nx] = 1; }
    }
    for (let i = 0; i < nx; i++) {
      let last = -1e9;
      for (let j = 0; j < ny; j++) { if (tmp[i + j * nx]) last = j; if (j - last <= k) out[i + j * nx] = 1; }
      last = 1e9;
      for (let j = ny - 1; j >= 0; j--) { if (tmp[i + j * nx]) last = j; if (last - j <= k) out[i + j * nx] = 1; }
    }
    return out;
  }

  // The building as the roof sees it: its rooms, and the walls and openings that close them in. roomOf as the flat
  // solver has it (a room: 0 and up; a wall or an opening: -1; outdoor air: -2). -> 1 for every cell of the building.
  function footprint(roomOf, nx, ny, dx) {
    const n = nx * ny, inRoom = new Uint8Array(n);
    for (let c = 0; c < n; c++) inRoom[c] = roomOf[c] >= 0 ? 1 : 0;
    const near = dilate(inRoom, nx, ny, Math.max(2, Math.round(0.45 / dx))), foot = new Uint8Array(n);
    for (let c = 0; c < n; c++) foot[c] = inRoom[c] || (roomOf[c] === -1 && near[c]) ? 1 : 0;
    return foot;
  }

  class Roof {
    constructor(nx, ny, dx) {
      this.nx = nx; this.ny = ny; this.dx = dx;
      const n = this.n = nx * ny, F32 = () => new Float32Array(n), F64 = () => new Float64Array(n);
      this.kind = 'none'; this.attic = false; this.flat = false;
      // true while the attic's air is part of the 3D air (set by the 3D layout code): the attic then has
      // no temperature of its own here; each deck trades heat with the air cell under it
      this.airy = false;
      this.cover = new Uint8Array(n);          // 0 no roof, 1 roof over the building, 2 eave (outdoor air under it)
      this.foot = new Uint8Array(n);           // the building: rooms and their walls
      this.zs = F32(); this.gx = F32(); this.gy = F32(); this.sec = F32();   // height above the ceiling, slope, area per plan area
      this.xa = F32(); this.xb = F32(); this.ya = F32(); this.yb = F32();    // the stretch of roof each cell lies in, across and down the page
      this.zone = new Int16Array(n).fill(-1);
      this.Td = F64(); this.swe = F64(); this.ice = F64(); this.water = F64();
      this.canFreeze = F32(); this.share = F32();
      this.sunQ = F32();                        // W per m2 of plan that the sun brings to this cell
      this.ceilU = F32(); this.aboveT = F32();  // ceiling: W/m2.K to what is above, and its temperature
      this.cellCeil = F64();                    // W arriving through the ceiling under each cell (flat roofs)
      // ceiling heights (rooms can have their own): eave is the tallest ceiling; drop is how far below it the ceiling
      // under a cell is; base is the height the roof's own heights (zs, zAt) are counted from at a cell
      this.eave = 2.5; this.drop = F32(); this.base = F32();
      this.cells = new Int32Array(0); this.order = new Int32Array(0);
      this.zones = []; this.zoneT = new Float64Array(0); this.zoneCeil = new Float64Array(0); this.ductW = new Float64Array(0);
      this.acc = 0; this.every = 1; this.maxSub = 30;
      this.sim2 = null;
      this.clearCounts();
    }
    clearCounts() {
      this.fell = 0; this.rained = 0; this.melted = 0; this.frozen = 0; this.runoff = 0;      // kg since Restart
      this.E = { ceil: 0, duct: 0, out: 0 };                                                   // J since Restart: in through ceilings, in from ducts, net out to the weather
      this.sunW = 0; this.ceilW = 0;
    }

    // Work out the roof from the layout. sim: the flat solver after its rooms have been found.
    build(cfg, sim, opts) {
      const { nx, ny, dx, n } = this, c0 = Object.assign({}, DEFAULTS, cfg || {});
      const kind = KINDS[c0.kind] ? c0.kind : 'none';
      this.sim2 = sim; this.depth = opts.depth; this.airy = false;
      this.kind = kind; this.attic = !!KINDS[kind].attic; this.flat = kind === 'flat';
      this.tan = Math.max(0.5, Math.min(18, c0.pitch)) / 12;
      this.vent = VENTS[c0.vent] ? c0.vent : 'code';
      const overCells = kind === 'none' ? 0 : Math.max(0, Math.round(c0.over / dx));
      this.overM = overCells * dx;
      this.heel = this.flat ? HEEL_FLAT : HEEL;
      const roomCeil = opts.roomCeil || null;      // (the ceiling's R-value over each room, where the rooms do not all have the building's)

      // the building: its rooms, and the walls and openings that close them in
      const roomOf = sim.roomOf, inRoom = new Uint8Array(n);
      for (let c = 0; c < n; c++) inRoom[c] = roomOf[c] >= 0 ? 1 : 0;
      const near = dilate(inRoom, nx, ny, Math.max(2, Math.round(0.45 / dx))), foot = this.foot;
      let any = false;
      // (covered: the cells with a storey above them, in a building of several. No roof stands there, its eaves do not
      // reach over them, and the ceiling under them loses nothing)
      const covered = opts.covered || null;
      for (let c = 0; c < n; c++) { foot[c] = (inRoom[c] || (roomOf[c] === -1 && near[c])) && !(covered && covered[c]) ? 1 : 0; if (foot[c]) any = true; }
      const cov = kind === 'none' || !any ? new Uint8Array(n) : dilate(foot, nx, ny, overCells);
      if (covered) for (let c = 0; c < n; c++) if (covered[c]) cov[c] = 0;
      const { cover, zs, gx, gy, sec, xa, xb, ya, yb, zone } = this;
      const list = [];
      let bx0 = nx, bx1 = -1, by0 = ny, by1 = -1;
      for (let c = 0; c < n; c++) {
        const was = cover[c];
        cover[c] = cov[c] ? (foot[c] ? 1 : 2) : 0;
        if (cover[c]) { list.push(c); const i = c % nx, j = (c / nx) | 0; if (i < bx0) bx0 = i; if (i > bx1) bx1 = i; if (j < by0) by0 = j; if (j > by1) by1 = j; }
        if (cover[c] && !was) { this.Td[c] = sim.tout; this.swe[c] = 0; this.ice[c] = 0; this.water[c] = 0; }
        else if (!cover[c]) { this.swe[c] = 0; this.ice[c] = 0; this.water[c] = 0; }
        zone[c] = -1; this.canFreeze[c] = 0; this.ceilU[c] = 0; this.cellCeil[c] = 0;
      }
      // Ceiling heights. The eaves of a roof with an attic are at the tallest ceiling, and the attic reaches down to
      // each room's own ceiling. A flat roof lies on each room's own ceiling: it steps down over a lower room (over a
      // wall or an overhang it is as high as over the nearest room).
      {
        const high = opts.roomHigh || null, drop = this.drop, base = this.base;
        let eave = opts.depth, stepped = false;
        if (high && high.length) { eave = 0; for (const v of high) if (v > eave) eave = v; stepped = high.some((v) => v !== eave); }
        this.eave = eave;
        for (let c = 0; c < n; c++) { drop[c] = stepped && inRoom[c] && roomOf[c] < high.length ? Math.max(0, eave - high[roomOf[c]]) : 0; base[c] = eave; }
        if (stepped && this.flat) {
          const seen = new Uint8Array(n);
          let front = [];
          for (let c = 0; c < n; c++) if (inRoom[c]) { base[c] = eave - drop[c]; seen[c] = 1; front.push(c); }
          while (front.length) {
            const next = [];
            for (const c of front) {
              const i = c % nx, j = (c / nx) | 0;
              for (const q of [i > 0 ? c - 1 : -1, i < nx - 1 ? c + 1 : -1, j > 0 ? c - nx : -1, j < ny - 1 ? c + nx : -1]) if (q >= 0 && !seen[q] && cover[q]) { seen[q] = 1; base[q] = base[c]; next.push(q); }
            }
            front = next;
          }
        }
      }
      this.cells = Int32Array.from(list);
      this.ridge = c0.ridge === 'x' || c0.ridge === 'y' ? c0.ridge : (bx1 - bx0 >= by1 - by0 ? 'x' : 'y');
      // the stretch of roof each cell is part of, along its row and along its column
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          if (!cover[i + j * nx]) continue;
          let e = i; while (e + 1 < nx && cover[e + 1 + j * nx]) e++;
          for (let q = i; q <= e; q++) { xa[q + j * nx] = i * dx; xb[q + j * nx] = (e + 1) * dx; }
          i = e;
        }
      }
      for (let i = 0; i < nx; i++) {
        for (let j = 0; j < ny; j++) {
          if (!cover[i + j * nx]) continue;
          let e = j; while (e + 1 < ny && cover[i + (e + 1) * nx]) e++;
          for (let q = j; q <= e; q++) { ya[i + q * nx] = j * dx; yb[i + q * nx] = (e + 1) * dx; }
          j = e;
        }
      }
      const t = this.tan, eps = 1e-3;
      for (const c of list) {
        const x = (c % nx + 0.5) * dx, y = (((c / nx) | 0) + 0.5) * dx;
        zs[c] = this.zAt(c, x, y);
        gx[c] = (this.zAt(c, x + eps, y) - this.zAt(c, x - eps, y)) / (2 * eps);
        gy[c] = (this.zAt(c, x, y + eps) - this.zAt(c, x, y - eps)) / (2 * eps);
        if (Math.abs(gx[c]) < 0.5 * t) gx[c] = 0; if (Math.abs(gy[c]) < 0.5 * t) gy[c] = 0;      // the very ridge: flat
        sec[c] = Math.sqrt(1 + gx[c] * gx[c] + gy[c] * gy[c]);
      }
      this.order = Int32Array.from(list).sort((a, b) => zs[b] - zs[a]);      // highest first: water is passed downhill in one sweep

      // attics: one for each part of the building that hangs together
      const zones = [];
      if (this.attic) {
        const stack = new Int32Array(n);
        for (const c0c of list) {
          if (cover[c0c] !== 1 || zone[c0c] !== -1) continue;
          const id = zones.length, cells = [];
          let sp = 0; stack[sp++] = c0c; zone[c0c] = id;
          while (sp) {
            const c = stack[--sp]; cells.push(c);
            const i = c % nx, j = (c / nx) | 0;
            if (i > 0 && cover[c - 1] === 1 && zone[c - 1] === -1) { zone[c - 1] = id; stack[sp++] = c - 1; }
            if (i < nx - 1 && cover[c + 1] === 1 && zone[c + 1] === -1) { zone[c + 1] = id; stack[sp++] = c + 1; }
            if (j > 0 && cover[c - nx] === 1 && zone[c - nx] === -1) { zone[c - nx] = id; stack[sp++] = c - nx; }
            if (j < ny - 1 && cover[c + nx] === 1 && zone[c + nx] === -1) { zone[c + nx] = id; stack[sp++] = c + nx; }
          }
          let vol = 0, top = 0, ends = 0, sx = 0, sy = 0;
          for (const c of cells) {
            const z = Math.max(0, zs[c]) + this.drop[c], i = c % nx, j = (c / nx) | 0;      // (down to the ceiling of a lower room)
            vol += z * dx * dx; if (z > top) top = z; sx += i; sy += j;
            // upright walls of the attic: wherever the building ends and the roof stands above the ceiling
            if (i === 0 || cover[c - 1] !== 1) ends += z * dx;
            if (i === nx - 1 || cover[c + 1] !== 1) ends += z * dx;
            if (j === 0 || cover[c - nx] !== 1) ends += z * dx;
            if (j === ny - 1 || cover[c + nx] !== 1) ends += z * dx;
          }
          const area = cells.length * dx * dx;
          zones.push({
            cells: Int32Array.from(cells), area, volume: vol, height: top, endUA: END_WALL_U * ends,
            cap: AIR.rhoCp * vol + FRAME_CAP * area, ventArea: area / VENTS[this.vent].ratio,
            x: (sx / cells.length + 0.5) * dx, y: (sy / cells.length + 0.5) * dx, flow: 0, deckW: 0, ceilW: 0, ductW: 0, ventW: 0,
          });
        }
      }
      const keep = this.zones.length === zones.length ? this.zoneT : null;
      this.zones = zones;
      this.zoneT = new Float64Array(zones.length);
      for (let z = 0; z < zones.length; z++) this.zoneT[z] = keep ? keep[z] : sim.tout;
      this.zoneCeil = new Float64Array(zones.length); this.ductW = new Float64Array(zones.length);

      // the ceiling of every room cell: how well it passes heat to what is above it
      const film = 1 / FILM_STILL;
      for (let c = 0; c < n; c++) {
        if (!inRoom[c] || (covered && covered[c])) continue;
        const ceilRsi = roomCeil && roomOf[c] < roomCeil.length ? roomCeil[roomOf[c]] : opts.ceilRsi;
        if (!(ceilRsi < Infinity)) continue;
        if (kind === 'none' || !cover[c]) this.ceilU[c] = 1 / (ceilRsi + 2 * film);                 // to outdoor air
        else if (this.flat) this.ceilU[c] = 1 / (ceilRsi + film + DECK.rsi / 2);                  // to the roof deck
        else this.ceilU[c] = 1 / (ceilRsi + 2 * film);                                              // to the attic air
      }
      this.fillAbove();
      this.acc = 0;
    }

    // Height of the roof surface above the ceiling at a point, taken as part of cell c's slope.
    zAt(c, x, y) {
      if (this.flat) return this.heel;
      const dxr = Math.min(x - this.xa[c], this.xb[c] - x), dyr = Math.min(y - this.ya[c], this.yb[c] - y);
      let d;
      if (this.kind === 'hip') d = Math.min(dxr, dyr);
      else if (this.kind === 'gable') d = this.ridge === 'x' ? dyr : dxr;
      else d = this.ridge === 'x' ? this.yb[c] - y : this.xb[c] - x;         // shed: low along the bottom, or the right
      return this.heel + this.tan * (d - this.overM);
    }
    cellAt(x, y) {
      const i = Math.floor(x / this.dx), j = Math.floor(y / this.dx);
      return i < 0 || j < 0 || i >= this.nx || j >= this.ny ? -1 : i + j * this.nx;
    }
    // Which attic is over a point (-1: none).
    zoneAt(x, y) { const c = this.cellAt(x, y); return c >= 0 ? this.zone[c] : -1; }
    // Temperature above the ceiling at a point: the attic's air, a flat roof's deck, or outdoors.
    tempAbove(x, y) { const c = this.cellAt(x, y); return c >= 0 && this.cover[c] === 1 ? this.aboveT[c] : this.sim2 ? this.sim2.tout : NaN; }

    fillAbove() {
      const { n, aboveT, cover, zone, zoneT, Td } = this, tout = this.sim2 ? this.sim2.tout : 0;
      for (let c = 0; c < n; c++) aboveT[c] = cover[c] !== 1 ? tout : this.flat || this.airy ? Td[c] : zone[c] >= 0 ? zoneT[zone[c]] : tout;
    }

    // Start of a run: snow as set, the deck and attic at the steady temperatures between the rooms and the weather.
    reset(startSnowM, tRoom) {
      const sim = this.sim2, { cells, cover, swe, ice, water, Td } = this, start = (startSnowM || 0) * sim.snowDensity;
      for (const c of cells) { swe[c] = start; ice[c] = 0; water[c] = 0; Td[c] = sim.tout; this.canFreeze[c] = 0; }
      this.zoneT.fill(sim.tout);
      this.clearCounts();
      this.settle(tRoom);
      this.zoneCeil.fill(0); this.cellCeil.fill(0);
      this.clearCounts(); this.acc = 0;
      this.fillAbove();
    }

    // The steady temperatures of the decks and attics for rooms at tRoom and the weather as it is
    // (nothing melting). Each deck's balance is linear, so each attic can be solved in one go.
    settle(tRoom) {
      const sim = this.sim2, wx = sim.weather || {}, tout = sim.tout, wind = wx.wind || 0;
      const { cells, cover, zone, sec, Td, swe, ice, ceilU, zoneT, zones, dx } = this, dx2 = dx * dx;
      const hOut = FILM_STILL + FILM_PER_SPEED * wind, hIn = FILM_STILL, Rd2 = DECK.rsi / 2, rhoS = sim.snowDensity, ks = kSnow(rhoS), sky = sim.skyLoss || 0;
      const up = (c) => { const s = sec[c], Rs = swe[c] / s / (rhoS * ks) + ice[c] / s / (RHO_ICE * K_ICE), Gs = 1 / (Rd2 + Rs + 1 / hOut); return [Gs, -sky * Gs / hOut]; };
      const Gb = 1 / (Rd2 + 1 / hIn), Ge = 1 / (Rd2 + 1 / hOut);
      const K = new Float64Array(zones.length), KT = new Float64Array(zones.length), UA = new Float64Array(zones.length);
      for (const c of cells) {
        const [A, B] = up(c), s = sec[c];
        if (cover[c] === 2) { Td[c] = (Ge * tout + A * tout + B) / (Ge + A); continue; }
        if (this.flat) { const u = ceilU[c]; Td[c] = (u * tRoom + s * (A * tout + B)) / (u + s * A); continue; }
        const z = zone[c];
        if (z < 0) { Td[c] = tout; continue; }
        // heat from the attic to this deck = k (Tattic - tout) - k B / A
        const k = s * dx2 * Gb * A / (Gb + A);
        K[z] += k; KT[z] += k * (tout + B / A);
        if (ceilU[c] > 0) UA[z] += ceilU[c] * dx2;
      }
      for (let z = 0; z < zones.length; z++) {
        const Z = zones[z];
        let T = tout;
        for (let it = 0; it < 12; it++) {
          const dT = Math.abs(T - tout), Qs = 0.6 * (Z.ventArea / 2 / Math.SQRT2) * Math.sqrt(2 * GRAV * Math.max(0.3, Z.height) * dT / (273.15 + 0.5 * (T + tout)));
          const G = AIR.rhoCp * Math.hypot(Qs, 0.3 * (Z.ventArea / 2) * wind) + Z.endUA;
          T = 0.5 * T + 0.5 * (KT[z] + UA[z] * tRoom + G * tout) / (K[z] + UA[z] + G);
        }
        zoneT[z] = T;
        for (const c of Z.cells) { const [A, B] = up(c); Td[c] = (Gb * T + A * tout + B) / (Gb + A); }
      }
    }

    // Called by the air solver after each of its steps (sim: the flat solver or the 3D one).
    advance(sim, dt) {
      this.acc += dt;
      if (this.acc < this.every) return;
      const Dt = this.acc; this.acc = 0;
      this.collect(sim, Dt);
      if (this.kind !== 'none' && this.cells.length) {
        const nsub = Math.max(1, Math.ceil(Dt / this.maxSub));
        for (let k = 0; k < nsub; k++) this.step(Dt / nsub);
      }
      this.fillAbove();
      this.publish(sim);
      if (this.airy && sim.atticSync) sim.atticSync(this, Dt);
    }

    // The heat that went up through the ceilings since last time, as watts for the steps ahead.
    collect(sim, Dt) {
      const { n, nx, cover, zone, zoneCeil, cellCeil, ceilU } = this;
      zoneCeil.fill(0);
      let total = 0;
      if (sim.nz) {
        // 3D air: one column of it lies over a block of plan cells
        const f = sim.f || 1, J = sim.topJ, nx3 = sim.nx, ny3 = sim.ny;
        const perCell = this.flat || this.airy;        // the heat goes straight into the decks over each column
        if (perCell) cellCeil.fill(0);
        for (let q = 0; q < nx3 * ny3; q++) {
          const e = J[q];
          if (e === 0) continue;
          J[q] = 0; total += e;
          const i0 = (q % nx3) * f, j0 = ((q / nx3) | 0) * f;
          let cnt = 0, z = -1;
          for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) { const c = i0 + a + nx * (j0 + b); if (cover[c] === 1) { cnt++; if (zone[c] >= 0) z = zone[c]; } }
          if (perCell) { if (cnt) for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) { const c = i0 + a + nx * (j0 + b); if (cover[c] === 1) cellCeil[c] += e / cnt / Dt; } }
          else if (z >= 0) zoneCeil[z] += e / Dt;
        }
      } else {
        const J = sim.topJ, vol = this.dx * this.dx * sim.depth;
        for (let c = 0; c < n; c++) {
          if (!(ceilU[c] > 0)) continue;
          const e = J[c] * vol; J[c] = 0; total += e;
          if (cover[c] !== 1) continue;
          if (this.flat) cellCeil[c] = e / Dt; else if (zone[c] >= 0) zoneCeil[zone[c]] += e / Dt;
        }
      }
      this.E.ceil += total; this.ceilW = total / Dt;
    }

    // Hand the temperatures above the ceilings back to the air solver.
    publish(sim) {
      const { nx, cover, aboveT } = this, tout = this.sim2.tout;
      if (sim.nz) {
        const f = sim.f || 1, nx3 = sim.nx, ny3 = sim.ny, T = sim.topT;
        for (let q = 0; q < nx3 * ny3; q++) {
          const i0 = (q % nx3) * f, j0 = ((q / nx3) | 0) * f;
          let s = 0, cnt = 0;
          for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) { const c = i0 + a + nx * (j0 + b); if (cover[c] === 1) { s += aboveT[c]; cnt++; } }
          T[q] = cnt ? s / cnt : tout;
        }
      } else {
        const T = sim.topT, list = sim.topCells;
        for (let k = 0; k < list.length; k++) T[list[k]] = aboveT[list[k]];
      }
    }

    // One step of the roof: decks, snow and ice, meltwater, attics.
    step(dt) {
      const sim = this.sim2, wx = sim.weather || {}, tout = sim.tout, wind = wx.wind || 0;
      const { nx, ny, dx, cells, cover, zone, sec, gx, gy, Td, swe, ice, water, canFreeze, share, zoneT, sunQ } = this, dx2 = dx * dx;
      const hOut = FILM_STILL + FILM_PER_SPEED * wind, hUnder = hOut, hIn = FILM_STILL, Rd2 = DECK.rsi / 2, Cd = DECK.cap, a = Cd / dt;
      const rhoS = sim.snowDensity, ks = kSnow(rhoS), sky = sim.skyLoss || 0;
      const snowfall = sim.snowfall || 0, rain = sim.rain || 0;
      // where the sun is: az from north through east, seen on the page with north at the top
      let Sx = 0, Sy = 0, Sz = 0, I = wx.sun > 0 ? wx.sun : 0;
      if (I > 0) { const az = (wx.sunAz == null ? 180 : wx.sunAz) * Math.PI / 180, el = (wx.sunHeight == null ? 35 : wx.sunHeight) * Math.PI / 180; Sx = Math.sin(az) * Math.cos(el); Sy = -Math.cos(az) * Math.cos(el); Sz = Math.sin(el); if (!(Sz > 0)) I = 0; }
      const zQ = this._zQ && this._zQ.length === this.zones.length ? this._zQ : (this._zQ = new Float64Array(this.zones.length));
      zQ.fill(0);
      let out = 0, sunTot = 0, any = false;
      for (let k = 0; k < cells.length; k++) {
        const c = cells[k], s = sec[c], eave = cover[c] === 2, z = zone[c];
        if (snowfall > 0) { const m = snowfall * dt; swe[c] += m; this.fell += m * dx2; }
        if (rain > 0) { const m = rain * dt; water[c] += m; this.rained += m * dx2; }
        const sw = swe[c] / s, ic = ice[c] / s, frozen = sw + ic > 0, wet = water[c] > 0;
        if (frozen || wet) any = true;
        const Rs = sw / (rhoS * ks) + ic / (RHO_ICE * K_ICE);
        const sunP = I > 0 ? I * Math.max(0, -gx[c] * Sx - gy[c] * Sy + Sz) : 0;      // W per m2 of plan
        sunQ[c] = sunP;
        const absorbed = (frozen ? SNOW_SUN : DECK.sun) * sunP / s;
        sunTot += absorbed * s;
        const qrad = absorbed - sky;                                                   // W per m2 of slope, at the top surface
        const direct = this.flat || this.airy;      // heat from below arrives as watts (from the ceiling, or from the 3D air under the deck)
        const below = eave ? tout : !direct && z >= 0 ? zoneT[z] : 0;
        const Gb = eave ? 1 / (Rd2 + 1 / hUnder) : direct ? 0 : 1 / (Rd2 + 1 / hIn);
        const src = direct && !eave ? this.cellCeil[c] / dx2 / s : 0;
        const T0 = Td[c];
        // A bare roof baked by the sun runs far hotter than the air. Its surface then sheds heat
        // faster than the usual still-air film allows: it radiates more (as T^3) and the air over
        // it rises off it (a hot plate facing up, 1.52 dT^(1/3)). Without this a dark roof in
        // still air would be shown tens of degrees too hot.
        let hO = hOut;
        if (!frozen && T0 - tout > 5) {
          const dT = T0 - tout, tm = 273.15 + 0.5 * (T0 + tout), ta = 273.15 + tout;
          hO += Math.max(0, 3.6 * 5.67e-8 * (tm * tm * tm - ta * ta * ta)) + Math.max(0, 1.52 * Math.cbrt(dT) - 3.2);
        }
        // the way up, as the deck sees it: a conductance A to a temperature Tx, plus a steady flow B
        const Gs = 1 / (Rd2 + Rs + 1 / hO);
        let A = Gs, Tx = tout, B = qrad * Gs / hO, state = 0;     // 0 conducting, 1 base at 0 C, 2 top at 0 C over a dry cold base
        let topMelts = false;
        const Gup = frozen ? 1 / (Rs + 1 / hO) : hO;
        if (frozen || wet) {
          const Fup = Gs * (T0 - tout) - qrad * Gs / hO, Tbase = T0 - Rd2 * Fup, Tsurf = tout + (Fup + qrad) / hO;
          topMelts = frozen && Tsurf > 0;
          if (frozen) {
            let base0 = wet || Tbase > 0;
            if (base0) {
              const up = topMelts ? 0 : Gup * (0 - tout) - qrad * Gup / hO;
              if (T0 / Rd2 - up < 0 && !wet) base0 = false;          // nothing here to freeze: the layer just conducts
            }
            if (base0) { A = 1 / Rd2; Tx = 0; B = 0; state = 1; }
            else if (topMelts) {
              const Gsd = 1 / (Rd2 + Rs);
              if (hO * tout + qrad - Gsd * (0 - T0) > 0) { A = Gsd; Tx = 0; B = 0; state = 2; } else topMelts = false;
            }
          } else if (T0 / Rd2 + hO * tout + qrad < 0) { A = 1 / Rd2; Tx = 0; B = 0; state = 1; }   // water on a bare roof that takes its heat: it freezes
        }
        let Tn = (a * T0 + Gb * below + src + A * Tx + B) / (a + Gb + A);
        // heat handed down: to the attic, or (eaves) to the outdoor air under them
        const down = Gb * (Tn - below) * s * dx2;
        if (!eave && z >= 0) zQ[z] += down; else out += down * dt;
        canFreeze[c] = 0; share[c] = 0;
        if (state === 0) {
          out += (A * (Tn - tout) - B) * s * dx2 * dt;
          // dry and conducting. If meltwater comes by, how much of it would freeze here in this step?
          const toDeck = Math.max(0, -Tn / Rd2), toAir = Gup * (0 - tout) - qrad * Gup / hO, rate = toDeck + toAir;
          if (rate > 0 && Tn < 0) {
            const deckJ = Math.min(toDeck * dt, Cd * -Tn), airJ = Math.max(0, toAir * dt), tot = deckJ + airJ;
            if (tot > 0) { canFreeze[c] = tot / L_FUS * s; share[c] = deckJ / tot; }
          }
        } else {
          // a surface at the melting point: the heat that reaches it melts ice, or (if it leaves) freezes water
          let e;      // J per m2 of slope
          if (state === 1) {
            const up = topMelts ? 0 : (frozen ? Gup * (0 - tout) - qrad * Gup / hO : hO * (0 - tout) - qrad);
            const eTop = topMelts ? hO * tout + qrad : 0;
            e = (Tn / Rd2 - up + eTop) * dt;
            out += (up - eTop) * s * dx2 * dt;
          } else {
            e = (hO * tout + qrad - (0 - Tn) / (Rd2 + Rs)) * dt;
            out -= (hO * tout + qrad) * s * dx2 * dt;
          }
          if (e > 0) {
            let m = e / L_FUS * s;                                   // kg per m2 of plan
            const first = state === 1 && !topMelts ? ice : swe, second = first === ice ? swe : ice;
            let f1 = Math.min(m, first[c]); first[c] -= f1; m -= f1;
            let f2 = Math.min(m, second[c]); second[c] -= f2; m -= f2;
            water[c] += f1 + f2; this.melted += (f1 + f2) * dx2;
            if (m > 0) Tn += m / s * L_FUS / Cd;                     // nothing left to melt: the deck keeps that heat
          } else if (e < 0) {
            const can = -e / L_FUS * s, m = Math.min(can, water[c]);
            water[c] -= m; ice[c] += m; this.frozen += m * dx2;
            if (can > m) { canFreeze[c] = can - m; share[c] = -1; }   // heat already taken: water that arrives can still freeze on it
          }
        }
        Td[c] = Tn;
      }
      this.sunW = sunTot * dx2;
      if (any) this.route(dt);
      // a surface that took heat for freezing but got no water gives that heat up itself
      for (let k = 0; k < cells.length; k++) { const c = cells[k]; if (share[c] < 0 && canFreeze[c] > 0) { Td[c] -= canFreeze[c] / sec[c] * L_FUS / Cd; canFreeze[c] = 0; share[c] = 0; } }
      // the attics
      for (let z = 0; z < this.zones.length; z++) {
        if (this.airy) break;                        // the attics are in the 3D air, which works out their temperature and vent flow
        const Z = this.zones[z], T0 = zoneT[z];
        const dT = Math.abs(T0 - tout), Qs = 0.6 * (Z.ventArea / 2 / Math.SQRT2) * Math.sqrt(2 * GRAV * Math.max(0.3, Z.height) * dT / (273.15 + 0.5 * (T0 + tout)));
        const Qw = 0.3 * (Z.ventArea / 2) * wind, Q = Math.hypot(Qs, Qw), Gv = AIR.rhoCp * Q, G = Gv + Z.endUA, az = Z.cap / dt;
        const Tn = (az * T0 + zQ[z] + this.zoneCeil[z] + this.ductW[z] + G * tout) / (az + G);
        zoneT[z] = Tn;
        out += G * (Tn - tout) * dt;
        Z.flow = Q; Z.deckW = zQ[z]; Z.ceilW = this.zoneCeil[z]; Z.ductW = this.ductW[z]; Z.ventW = -Gv * (Tn - tout);
        this.E.duct += this.ductW[z] * dt;
      }
      this.E.out += out;
      void ny; void nx;
    }

    // Meltwater moves to a lower neighbour while its surface is higher. On the way it freezes
    // wherever the roof can take its heat. Ice counts toward the height of the surface, so water
    // pools behind an ice dam until it overtops it. At a downhill edge of the roof it drips off.
    route(dt) {
      const { nx, ny, dx, order, cover, zs, gx, gy, sec, ice, water, canFreeze, share, Td } = this, dx2 = dx * dx, Cd = DECK.cap;
      const mob = Math.min(1, 0.02 * dt / dx);          // it creeps through the base of the snow at about 2 cm/s
      for (let k = 0; k < order.length; k++) {
        const c = order[k];
        let w = water[c];
        if (w <= 0) continue;
        if (canFreeze[c] > 0) {
          const m = Math.min(w, canFreeze[c]);
          water[c] -= m; ice[c] += m; canFreeze[c] -= m; this.frozen += m * dx2;
          // where that heat has not been taken yet, the deck gets its share and the outdoor air the rest
          if (share[c] >= 0) { Td[c] += m / sec[c] * share[c] * L_FUS / Cd; this.E.out += m * (1 - share[c]) * L_FUS * dx2; }
        }
        const i = c % nx, j = (c / nx) | 0;
        for (let q = 0; q < 4; q++) {
          w = water[c];
          if (w <= 0) break;
          const ex = q === 0 ? -1 : q === 1 ? 1 : 0, ey = q === 2 ? -1 : q === 3 ? 1 : 0, ii = i + ex, jj = j + ey;
          const nb = ii < 0 || jj < 0 || ii >= nx || jj >= ny ? -1 : ii + jj * nx;
          let d;
          if (nb < 0 || !cover[nb]) {
            // the edge of the roof: water leaves only where the roof slopes down toward it (any edge of a flat roof)
            const fall = -(gx[c] * ex + gy[c] * ey);
            if (!(fall > 1e-6) && (gx[c] !== 0 || gy[c] !== 0)) continue;
            d = w * mob; this.runoff += d * dx2;
          } else {
            const zi = zs[c] + ice[c] / RHO_ICE + w / RHO_WATER, zn = zs[nb] + ice[nb] / RHO_ICE + water[nb] / RHO_WATER;
            if (zi <= zn) continue;
            d = Math.min(w * mob, 0.5 * RHO_WATER * (zi - zn));
            water[nb] += d;
          }
          water[c] -= d;
        }
        if (water[c] < 1e-9) water[c] = 0;
      }
    }

    // Heat held by the decks and the attics (J against 0 C), and the heat it would take to melt what is frozen.
    energy() {
      const { cells, Td, sec, swe, ice, zones, zoneT, dx } = this, dx2 = dx * dx;
      let e = 0, latent = 0;
      for (let k = 0; k < cells.length; k++) { const c = cells[k]; e += DECK.cap * sec[c] * dx2 * Td[c]; latent -= (swe[c] + ice[c]) * dx2 * L_FUS; }
      if (!this.airy) for (let z = 0; z < zones.length; z++) e += zones[z].cap * zoneT[z];
      return { heat: e, latent };
    }

    // Totals for the readouts: kg lying on the roof and gone from it, depths in metres.
    totals() {
      const { cells, cover, swe, ice, water, Td, dx } = this, dx2 = dx * dx, rhoS = this.sim2 ? this.sim2.snowDensity : 150;
      let s = 0, ic = 0, w = 0, maxIce = 0, maxIceAt = -1, maxWater = 0, eaveIce = 0, tMin = Infinity, tMax = -Infinity;
      for (let k = 0; k < cells.length; k++) {
        const c = cells[k];
        s += swe[c]; ic += ice[c]; w += water[c];
        if (ice[c] > maxIce) { maxIce = ice[c]; maxIceAt = c; }
        if (water[c] > maxWater) maxWater = water[c];
        if (cover[c] === 2) eaveIce += ice[c];
        if (Td[c] < tMin) tMin = Td[c]; if (Td[c] > tMax) tMax = Td[c];
      }
      const n = cells.length;
      return {
        cells: n, area: n * dx2, snow: s * dx2, ice: ic * dx2, water: w * dx2, eaveIce: eaveIce * dx2,
        runoff: this.runoff, melted: this.melted, frozen: this.frozen, fell: this.fell, rained: this.rained,
        snowDepth: n ? s / n / rhoS : 0, maxIce: maxIce / RHO_ICE, maxIceAt, pooled: maxWater / RHO_WATER,
        deckMin: tMin, deckMax: tMax, sunW: this.sunW, ceilW: this.ceilW,
      };
    }
  }

  return { Roof, KINDS, VENTS, DECK, DEFAULTS, HEEL, SNOW_SUN, dilate, footprint };
});

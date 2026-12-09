// Airflow Lab physics: 2D incompressible air flow with buoyancy, heat and tracers.
//
// Grid: staggered (MAC). u lives on vertical cell faces, v on horizontal faces,
// pressure / temperature / smoke / CO2 at cell centres. y grows downward (screen).
// All quantities are SI: metres, seconds, kg, watts, degrees C.
//
// One step:
//   1. move the velocity field along itself (semi-Lagrangian with a MacCormack
//      correction, RK2 backtrace)
//   2. add forces: buoyancy (Boussinesq), fans; then viscosity: air's own plus a
//      Smagorinsky eddy viscosity for the turbulence the grid cannot resolve
//   3. pressure projection so that div(u) = volume sources (MIC(0) conjugate gradient)
//   4. move temperature, smoke and CO2 with the flow (conservative finite volume,
//      van Leer limited), then heat sources and conduction through air and solids
//
// No DOM here: the same file runs in the browser and in Node for the tests.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AirSim = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const AIR = {
    rho: 1.2,            // kg/m3
    cp: 1005,            // J/kg.K
    k: 0.026,            // W/m.K
    beta: 1 / 293.15,    // 1/K, thermal expansion of an ideal gas near 20 C
    rhoCp: 1.2 * 1005,   // J/m3.K
  };
  // An economizer cools with outdoor air while that air is this much cooler than the air coming back to the unit
  // (2 F) and no warmer than the high limit (75 F: the usual fixed dry-bulb limit). It goes by temperature alone.
  // An economizer that goes by enthalpy also wants the outdoor air to hold less heat in all (its warmth and its
  // moisture together) than the air coming back, by 1 BTU/lb: cool damp air can cost more to dry than it saves.
  const ECON = { margin: 2 / 1.8, high: (75 - 32) / 1.8, hMargin: 2326 };
  // Outdoor air by CO2: an air handler told to go by the CO2 in the air coming back brings in all of its outdoor air
  // setting at the CO2 setting and above, a quarter of it 200 ppm lower and below, and in between by the CO2.
  const DCV = { band: 200, least: 0.25, outdoors: 420 };
  // the heat a kg of dry air holds with its moisture, J/kg (0 at 0 C, dry)
  const enthalpy = (t, w) => 1005 * t + w * (2.501e6 + 1860 * t);
  const GRAV = 9.81;
  const BC_CLOSED = 0, BC_OPEN = 1, BC_INFLOW = 2;

  // Surface film coefficient between a solid face and the air next to it, W/m2.K.
  // 8.3 is the usual still-air value (convection + radiation); the speed term
  // follows the usual wind-exposed surface values (about 34 at 6.7 m/s).
  const FILM_STILL = 8.3, FILM_PER_SPEED = 3.8;
  // The part of the still-air film that is convection (the rest is radiation). Moisture
  // reaches a surface by convection only, at the matching rate (heat and mass analogy).
  const FILM_CONV = 3.0;
  const L_VAP = 2.501e6, L_SUB = 2.834e6;   // J/kg released when vapour turns to water / to frost
  // snow and ice on roofs
  const L_FUS = 334000;                     // J/kg to melt ice
  const RHO_ICE = 917, K_ICE = 2.2, RHO_WATER = 1000, CP_WATER = 4186;
  // conductivity of snow from its density (Sturm et al. 1997, kg/m3 -> W/m.K)
  const kSnow = (rho) => (rho < 156 ? 0.023 + 0.234e-3 * rho : 0.138 - 1.01e-3 * rho + 3.233e-6 * rho * rho);

  // --- moist air (temperatures in C, humidity ratio w in kg of water per kg of dry air) ---
  const P_ATM = 101325;
  const pSatWater = (t) => 610.94 * Math.exp(17.625 * t / (t + 243.04));
  // saturation pressure over the surface that actually forms: water above freezing, ice below
  const pSat = (t) => (t >= 0 ? pSatWater(t > 80 ? 80 : t) : 611.21 * Math.exp(22.587 * t / (t + 273.86)));
  const wSat = (t) => { const pv = pSat(t); return 0.622 * pv / (P_ATM - pv); };
  const wFromRh = (t, rh) => { const pv = rh * pSatWater(t); return 0.622 * pv / (P_ATM - pv); };
  const rhOf = (t, w) => (w * P_ATM / (0.622 + w)) / pSatWater(t);
  const dewPoint = (w) => { const a = Math.log(Math.max(1e-9, w * P_ATM / (0.622 + w)) / 610.94); return 243.04 * a / (17.625 - a); };
  const psy = { P_ATM, pSatWater, pSat, wSat, wFromRh, rhOf, dewPoint, L_VAP, L_SUB };

  class Sim {
    constructor(nx, ny, dx) {
      this.nx = nx; this.ny = ny; this.dx = dx;
      const n = this.n = nx * ny;
      const nu = this.nu = (nx + 1) * ny;
      const nv = this.nv = nx * (ny + 1);

      this.depth = 2.5;        // m, thickness of the slice (turns watts into W/m3)
      // The rooms of a floor plan can have ceilings of different heights. wz is how tall each cell is, as a share of
      // `depth` (1 everywhere unless the layout says otherwise: roomHeights in scene.js). The flow stays the air that
      // crosses a face for each metre of `depth`, and every amount for each m3 stays for each m3 of a cell `depth` tall:
      // so what goes through a doorway leaves one room and enters the next whole, whatever their heights. A taller
      // cell holds more air (its heat, vapour, smoke and CO2 change more slowly) and has taller walls: aU and aV
      // are the height of each face that heat is conducted through, the lower of the two cells beside it.
      this.wz = new Float64Array(n).fill(1);
      this.aU = new Float64Array(nu).fill(1); this.aV = new Float64Array(nv).fill(1);
      this.gravity = false;    // true in section view
      this.tout = 0;           // outdoor temperature, also the buoyancy reference
      this.tgnd = null;        // a basement: the temperature of the ground round it and under it (the cells outside its walls are ground, and its floor lies on it)
      this.mixing = 0;         // m2/s, extra scalar diffusivity in air (unresolved mixing)
      this.time = 0;
      this.steps = 0;
      this.bc = { l: BC_OPEN, r: BC_OPEN, t: BC_OPEN, b: BC_OPEN, ul: 0, ur: 0, vt: 0, vb: 0 };

      // cells
      this.solid = new Uint8Array(n);
      this.tag = new Uint8Array(n);                 // material id for the probe
      this.kCond = new Float32Array(n).fill(AIR.k);
      this.rhoCp = new Float32Array(n).fill(AIR.rhoCp);
      this.T = new Float64Array(n);
      this.smoke = new Float64Array(n);             // g/m3
      this.co2 = new Float64Array(n);               // ppm above outdoor
      this.p = new Float64Array(n);                 // Pa (relative)
      this.spd = new Float32Array(n);               // cell-centre speed, m/s
      this.res = new Float64Array(n);               // div(u) - source after projection

      // faces
      this.u = new Float64Array(nu); this.u2 = new Float64Array(nu);
      this.v = new Float64Array(nv); this.v2 = new Float64Array(nv);
      this.uFix = new Uint8Array(nu); this.uFixVal = new Float64Array(nu);
      this.vFix = new Uint8Array(nv); this.vFixVal = new Float64Array(nv);
      this.FU = new Float64Array(nu); this.FV = new Float64Array(nv);
      this.u3 = new Float64Array(nu); this.v3 = new Float64Array(nv);
      this.mmU = new Float64Array(nu); this.mmV = new Float64Array(nv);
      this.okU = new Uint8Array(nu); this.okV = new Uint8Array(nv);
      this.uc = new Float32Array(n); this.vc = new Float32Array(n);   // cell-centre velocity
      this.nuC = new Float32Array(n);                                 // total viscosity, m2/s
      this.nut = new Float32Array(n);                                 // eddy part of it
      // moisture
      this.hum = new Float64Array(n);          // humidity ratio of the air, kg/kg
      this.humSrc = new Float32Array(n);       // kg/kg per second
      this.srcW = new Float32Array(n);         // humidity ratio of supplied air
      this.srcS = new Float32Array(n);         // smoke in supplied air
      this.srcC = new Float32Array(n);         // CO2 in supplied air
      this.leak = new Float32Array(n);         // 1/s, air a sealed room gains (+) or loses (-) through its shell
      this.portals = [];                       // air moved from one set of cells to another
      this.ducts = [];                         // ducted air handlers (see updateDucts)
      this.wet = new Float32Array(n);          // water or frost sitting on a solid cell, kg per m2 of surface
      this.humOut = 0.004;                     // outdoor humidity ratio
      this.humOn = true;
      // fast-forward: mean flow since beginMean(), and the linear system of a long step
      this.um = new Float64Array(nu); this.vm = new Float64Array(nv); this.meanN = 0;
      // snow, ice and meltwater on roof surfaces (side view). See snowStep().
      this.roof = null;                        // set by the layout: where the roof surfaces are
      this.snowR = new Float32Array(nv);       // m2.K/W of snow and ice lying on a surface
      this.snowRU = new Float32Array(nu);      // the same for the upright faces of a sloped roof's stair-steps
      this.pin = new Uint8Array(nv);           // 1 where that layer is melting or water is freezing: the surface sits at 0 C
      this.pinE = new Float64Array(nv);        // J/m2 of heat that has reached such a surface since the last snow step
      this.snowfall = 0; this.rain = 0;        // kg/m2.s of water falling as snow / as rain
      this.snowDensity = 150;                  // kg/m3, settled new snow
      // sunlight and the night sky. See castSun().
      this.solar = new Float32Array(n);        // W/m3 of sunlight absorbed in each cell (minus sky cooling)
      this.roofSun = new Float32Array(nx);     // W/m2 of sunlight absorbed by snow or ice on each roof column
      this.absorb = new Float32Array(n).fill(0.6);   // share of sunlight a solid cell absorbs
      this.trans = new Float32Array(n);        // share of sunlight a glass cell lets through (0: not glass)
      this.snowAbsorb = 0.25;                  // snow reflects most sunlight
      this.skyLoss = 0;                        // W/m2 a surface facing a clear sky radiates away, beyond what the air film carries
      this.sunNow = { I: 0, dx: 0, dy: 1 };
      // Heat stored by what the picture does not draw: floors, ceilings and furnishings seen from
      // above; the floor seen from the side. Each such air cell is tied to a store of heat with
      // its own temperature Tm, through a surface film. See the layout model for the amounts.
      this.massH = new Float32Array(n);        // W/m3.K between the air cell and its store
      this.massC = new Float32Array(n);        // J/m3.K the store holds
      this.massS = new Float32Array(n);        // W/m3 of sunlight landing on the store
      this.massQ = new Float32Array(n);        // W/m3 put into the store by equipment (a heated floor)
      this.Tm = new Float64Array(n);
      this.hasMass = false;
      // Water vapour held by the same things (wood, plaster, fabric, paper): they are in balance with air at
      // a relative humidity `soak`, and trade vapour with the air of their cell as that air turns damper or drier.
      this.soakH = new Float32Array(n);        // 1/s: how fast the cell's air moves toward balance with them
      this.soakC = new Float32Array(n);        // kg/m3 of water they hold for each unit of relative humidity
      this.soak = new Float64Array(n);         // the relative humidity (0 to 1) they are in balance with
      this.hasSoak = false;
      // The ceiling over the rooms of a floor plan, which the picture does not draw: each room cell
      // passes heat up to whatever is above it (an attic, a roof deck, the outdoor air).
      this.topH = new Float32Array(n);         // W/m3.K between the air cell and what is above its ceiling
      this.topT = new Float32Array(n);         // temperature there
      this.topJ = new Float64Array(n);         // J/m3 that has gone up since the roof model last took it
      this.topCells = new Int32Array(0);       // the cells that have such a ceiling
      // Two more things the picture does not draw (set up by the layout, shellLosses in scene.js):
      // air leaking through the shell of the building, and heat going down through the floor.
      this.vent = new Float32Array(n);         // 1/s: how fast a cell's air is traded for outdoor air
      this.ventCells = new Int32Array(0);      // the cells along the outside walls, where the leaks are
      this.ventW = new Float32Array(0);        // for each of those, its rate when the leaks pass 1 m3/s
      this.indoorCells = new Int32Array(0);    // every cell of indoor air (the leaks go by its temperature)
      this.leakQ = 0; this.leakEla = 0;        // outdoor air coming in now, m3/s; the size of the leaks, cm2
      this.botH = new Float32Array(n);         // W/m3.K between the air cell and what is under its floor
      this.botCells = new Int32Array(0);       // the cells that lose heat through the floor
      // the part of a taller room's wall that stands above a lower room beside it: an outside wall the picture does not draw
      this.sideH = new Float32Array(n);        // W/m3.K between the air cell and the outdoor air through that part
      this.sideCells = new Int32Array(0);
      // The floor between two storeys (set up by slabHeat in scene.js, which also hands each storey the other's air
      // temperature before every step): up through the ceiling to the air of the storey above, down through the floor
      // to the air of the storey below.
      this.upH = new Float32Array(n);          // W/m3.K between the air cell and the air of the storey above it
      this.upT = new Float32Array(n);          // that air's temperature
      this.upJ = new Float64Array(n);          // J/m3 that has gone up since slabHeat last took it
      this.upCells = new Int32Array(0);
      this.dnH = new Float32Array(n);          // and the same down through the floor
      this.dnT = new Float32Array(n);
      this.dnJ = new Float64Array(n);
      this.dnCells = new Int32Array(0);
      this.planRoof = null;                   // the roof and attic of a floor plan (roof.js), stepped along with the air
      this.lin = null;
      this.gU = new Float32Array(nu); this.gV = new Float32Array(nv);
      this.filmU = new Uint8Array(nu); this.filmV = new Uint8Array(nv);

      // sources (filled by the scene rasteriser)
      this.heat = new Float32Array(n);      // W/m3
      this.src = new Float32Array(n);       // 1/s volume source (+ supply, - exhaust)
      this.srcT = new Float32Array(n);      // temperature of supplied air
      this.smokeSrc = new Float32Array(n);  // g/m3/s
      this.co2Src = new Float32Array(n);    // ppm/s
      this.fanUIdx = new Int32Array(0); this.fanUVal = new Float32Array(0);
      this.fanVIdx = new Int32Array(0); this.fanVVal = new Float32Array(0);
      this.hasSmokeSrc = false; this.hasCo2Src = false;
      this.smokeActive = false; this.co2Active = false;

      // pressure solve
      this.Adiag = new Float64Array(n);
      this.Ax = new Float64Array(n);        // coupling to cell i+1 (0 or -1)
      this.Ay = new Float64Array(n);        // coupling to cell j+1 (0 or -1)
      this.precon = new Float64Array(n);
      this.b = new Float64Array(n); this.r = new Float64Array(n);
      this.z = new Float64Array(n); this.s = new Float64Array(n);
      this.q = new Float64Array(n);
      this.Q = new Float64Array(n);
      this.fluid = new Int32Array(n);       // indices of fluid cells, row-major
      this.fluidUL = new Int32Array(n);     // left u-face index of each fluid cell
      this.nf = 0;
      this.comp = new Int32Array(n);
      this.compOpen = [];
      this.closedComps = [];
      // faces inside the air held at a set speed (a fan set through a wall holds the faces across its hole), and
      // (what such a fan really moves is settled with the room pressures: settleAir in the layout model)
      this.heldU = new Map(); this.heldV = new Map();
      this.mk = new Float32Array(n);           // 1/s: outdoor air drawn into a cell through the cracks by fans (settleAir in the layout model)
      this.crk = new Float32Array(n);          // 1/s: the same with its sign: in (positive) or pushed out through the cracks
      this.stack = new Int32Array(n);

      this.stats = { iters: 0, nsub: 1, maxSpeed: 0, condense: 0, longChange: 0, sweeps: 0 };
      this.tolDiv = 1e-3;     // 1/s, allowed divergence error
      this.maxIter = 300;
      this.advection = 'maccormack';   // or 'semi-lagrangian'
      this.nu0 = 1.5e-5;               // m2/s, kinematic viscosity of air
      this.cs = 0.17;                  // Smagorinsky constant (0 switches the eddy viscosity off)
      this.prt = 0.85;                 // turbulent Prandtl / Schmidt number
      this.sLo = 0; this.sHi = 0; this.sOk = 0;
    }

    clearSources() {
      this.heat.fill(0); this.src.fill(0); this.srcT.fill(0);
      this.smokeSrc.fill(0); this.co2Src.fill(0); this.humSrc.fill(0); this.srcW.fill(0); this.srcS.fill(0); this.srcC.fill(0);
      this.portals = []; this.ducts = []; this.massQ.fill(0);
      this.fanUIdx = new Int32Array(0); this.fanUVal = new Float32Array(0);
      this.fanVIdx = new Int32Array(0); this.fanVVal = new Float32Array(0);
      this.heldU.clear(); this.heldV.clear();
      this.hasSmokeSrc = false; this.hasCo2Src = false;
    }

    // Call after solid / kCond / rhoCp / bc change.
    rebuild() {
      const { nx, ny, n, solid, bc, uFix, uFixVal, vFix, vFixVal, u, v } = this;
      const NU = nx + 1, dx = this.dx;

      // which faces carry a prescribed velocity
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i <= nx; i++) {
          const f = i + j * NU;
          let fix = 0, val = 0;
          if (i === 0) {
            if (solid[j * nx] || bc.l === BC_CLOSED) fix = 1;
            else if (bc.l === BC_INFLOW) { fix = 1; val = bc.ul; }
          } else if (i === nx) {
            if (solid[nx - 1 + j * nx] || bc.r === BC_CLOSED) fix = 1;
            else if (bc.r === BC_INFLOW) { fix = 1; val = bc.ur; }
          } else if (solid[i - 1 + j * nx] || solid[i + j * nx]) fix = 1;
          else if (this.heldU.size && this.heldU.has(f)) { fix = 1; val = this.heldU.get(f); }
          uFix[f] = fix; uFixVal[f] = val;
          if (fix) u[f] = val;
        }
      }
      for (let j = 0; j <= ny; j++) {
        for (let i = 0; i < nx; i++) {
          const f = i + j * nx;
          let fix = 0, val = 0;
          if (j === 0) {
            if (solid[i] || bc.t === BC_CLOSED) fix = 1;
            else if (bc.t === BC_INFLOW) { fix = 1; val = bc.vt; }
          } else if (j === ny) {
            if (solid[i + (ny - 1) * nx] || bc.b === BC_CLOSED) fix = 1;
            else if (bc.b === BC_INFLOW) { fix = 1; val = bc.vb; }
          } else if (solid[f - nx] || solid[f]) fix = 1;
          else if (this.heldV.size && this.heldV.has(f)) { fix = 1; val = this.heldV.get(f); }
          vFix[f] = fix; vFixVal[f] = val;
          if (fix) v[f] = val;
        }
      }

      // pressure matrix (5-point Laplacian over fluid cells)
      const { Adiag, Ax, Ay, precon, fluid, fluidUL } = this;
      let nf = 0;
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const c = i + j * nx;
          Adiag[c] = 0; Ax[c] = 0; Ay[c] = 0; precon[c] = 0;
          if (solid[c]) {
            this.p[c] = 0; this.smoke[c] = 0; this.co2[c] = 0; this.spd[c] = 0; this.res[c] = 0; this.nut[c] = 0; this.hum[c] = 0;
            continue;
          }
          fluid[nf] = c; fluidUL[nf] = i + j * NU; nf++;
          if (this.hum[c] === 0) this.hum[c] = this.humOut;   // air where a wall used to be
          this.wet[c] = 0;
          let d = 0;
          if (!uFix[i + j * NU]) d++;
          if (!uFix[i + 1 + j * NU]) { d++; if (i + 1 < nx) Ax[c] = -1; }
          if (!vFix[c]) d++;
          if (!vFix[c + nx]) { d++; if (j + 1 < ny) Ay[c] = -1; }
          Adiag[c] = d;
        }
      }
      this.nf = nf;

      // modified incomplete Cholesky, level 0
      const tau = 0.97, sigma = 0.25;
      for (let k = 0; k < nf; k++) {
        const c = fluid[k];
        let e = Adiag[c];
        if (e === 0) { precon[c] = 0; continue; }
        if (c > 0) {
          const w = c - 1, pw = precon[w], a = Ax[w] * pw;
          e -= a * a + tau * (Ax[w] * Ay[w] * pw * pw);
        }
        if (c >= nx) {
          const s = c - nx, ps = precon[s], a = Ay[s] * ps;
          e -= a * a + tau * (Ay[s] * Ax[s] * ps * ps);
        }
        if (e < sigma * Adiag[c]) e = Adiag[c];
        precon[c] = 1 / Math.sqrt(e);
      }

      // connected air regions; a region with no open boundary is "closed"
      const comp = this.comp, stack = this.stack;
      comp.fill(-1); this.leak.fill(0);
      this.compOpen = []; this.closedComps = [];
      let nc = 0;
      for (let k = 0; k < nf; k++) {
        const c0 = fluid[k];
        if (comp[c0] !== -1) continue;
        let sp = 0, open = false;
        const cells = [];
        stack[sp++] = c0; comp[c0] = nc;
        while (sp) {
          const c = stack[--sp];
          cells.push(c);
          const i = c % nx, j = (c / nx) | 0, fL = i + j * NU;
          if (!uFix[fL]) { if (i === 0) open = true; else if (comp[c - 1] === -1) { comp[c - 1] = nc; stack[sp++] = c - 1; } }
          if (!uFix[fL + 1]) { if (i === nx - 1) open = true; else if (comp[c + 1] === -1) { comp[c + 1] = nc; stack[sp++] = c + 1; } }
          if (!vFix[c]) { if (j === 0) open = true; else if (comp[c - nx] === -1) { comp[c - nx] = nc; stack[sp++] = c - nx; } }
          if (!vFix[c + nx]) { if (j === ny - 1) open = true; else if (comp[c + nx] === -1) { comp[c + nx] = nc; stack[sp++] = c + nx; } }
        }
        this.compOpen.push(open);
        if (!open) this.closedComps.push(Int32Array.from(cells));
        nc++;
      }

      // conduction: conductance per face, W/m2.K. For a solid/air face the
      // array holds the solid half-cell resistance and the film is added live.
      const { gU, gV, filmU, filmV, kCond, wz, aU, aV } = this;
      const gAir = (AIR.k + AIR.rhoCp * this.mixing) / dx;
      gU.fill(0); gV.fill(0); filmU.fill(0); filmV.fill(0); aU.fill(1); aV.fill(1);
      for (let j = 0; j < ny; j++) {
        for (let i = 1; i < nx; i++) {
          const f = i + j * NU, c = i + j * nx, a = c - 1;
          const sa = solid[a], sc = solid[c];
          aU[f] = wz[a] < wz[c] ? wz[a] : wz[c];
          if (!sa && !sc) gU[f] = gAir;
          else if (sa && sc) gU[f] = 1 / (0.5 * dx / kCond[a] + 0.5 * dx / kCond[c]);
          else { filmU[f] = 1; gU[f] = 0.5 * dx / kCond[sa ? a : c]; }
        }
      }
      for (let j = 1; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const f = i + j * nx, a = f - nx;
          const sa = solid[a], sc = solid[f];
          aV[f] = wz[a] < wz[f] ? wz[a] : wz[f];
          if (!sa && !sc) gV[f] = gAir;
          else if (sa && sc) gV[f] = 1 / (0.5 * dx / kCond[a] + 0.5 * dx / kCond[f]);
          else { filmV[f] = 1; gV[f] = 0.5 * dx / kCond[sa ? a : f]; }
        }
      }
    }

    // --- velocity sampling (positions in cell units) ---------------------------
    sampleUA(a, x, y) {
      const nx = this.nx, ny = this.ny, NU = nx + 1;
      let fx = x; if (fx < 0) fx = 0; else if (fx > nx) fx = nx;
      let fy = y - 0.5; if (fy < 0) fy = 0; else if (fy > ny - 1) fy = ny - 1;
      let i0 = fx | 0; if (i0 > nx - 1) i0 = nx - 1;
      let j0 = fy | 0; if (j0 > ny - 2) j0 = ny - 2;
      const tx = fx - i0, ty = fy - j0, f = i0 + j0 * NU;
      return (1 - ty) * ((1 - tx) * a[f] + tx * a[f + 1]) + ty * ((1 - tx) * a[f + NU] + tx * a[f + NU + 1]);
    }
    sampleVA(a, x, y) {
      const nx = this.nx, ny = this.ny;
      let fx = x - 0.5; if (fx < 0) fx = 0; else if (fx > nx - 1) fx = nx - 1;
      let fy = y; if (fy < 0) fy = 0; else if (fy > ny) fy = ny;
      let i0 = fx | 0; if (i0 > nx - 2) i0 = nx - 2;
      let j0 = fy | 0; if (j0 > ny - 1) j0 = ny - 1;
      const tx = fx - i0, ty = fy - j0, f = i0 + j0 * nx;
      return (1 - ty) * ((1 - tx) * a[f] + tx * a[f + 1]) + ty * ((1 - tx) * a[f + nx] + tx * a[f + nx + 1]);
    }
    sampleU(x, y) { return this.sampleUA(this.u, x, y); }
    sampleV(x, y) { return this.sampleVA(this.v, x, y); }

    // Same samples of the current velocity, also noting the smallest and largest
    // of the four values used (sLo, sHi) and whether all four are free faces
    // inside the field (sOk). The MacCormack correction needs these.
    sampleULimits(x, y) {
      const nx = this.nx, ny = this.ny, NU = nx + 1, a = this.u, fix = this.uFix;
      const fy0 = y - 0.5;
      let ok = x >= 0 && x <= nx && fy0 >= 0 && fy0 <= ny - 1 ? 1 : 0;
      let fx = x; if (fx < 0) fx = 0; else if (fx > nx) fx = nx;
      let fy = fy0; if (fy < 0) fy = 0; else if (fy > ny - 1) fy = ny - 1;
      let i0 = fx | 0; if (i0 > nx - 1) i0 = nx - 1;
      let j0 = fy | 0; if (j0 > ny - 2) j0 = ny - 2;
      const tx = fx - i0, ty = fy - j0, f = i0 + j0 * NU;
      const a00 = a[f], a10 = a[f + 1], a01 = a[f + NU], a11 = a[f + NU + 1];
      if (fix[f] | fix[f + 1] | fix[f + NU] | fix[f + NU + 1]) ok = 0;
      let lo = a00, hi = a00;
      if (a10 < lo) lo = a10; else if (a10 > hi) hi = a10;
      if (a01 < lo) lo = a01; else if (a01 > hi) hi = a01;
      if (a11 < lo) lo = a11; else if (a11 > hi) hi = a11;
      this.sLo = lo; this.sHi = hi; this.sOk = ok;
      return (1 - ty) * ((1 - tx) * a00 + tx * a10) + ty * ((1 - tx) * a01 + tx * a11);
    }
    sampleVLimits(x, y) {
      const nx = this.nx, ny = this.ny, a = this.v, fix = this.vFix;
      const fx0 = x - 0.5;
      let ok = fx0 >= 0 && fx0 <= nx - 1 && y >= 0 && y <= ny ? 1 : 0;
      let fx = fx0; if (fx < 0) fx = 0; else if (fx > nx - 1) fx = nx - 1;
      let fy = y; if (fy < 0) fy = 0; else if (fy > ny) fy = ny;
      let i0 = fx | 0; if (i0 > nx - 2) i0 = nx - 2;
      let j0 = fy | 0; if (j0 > ny - 1) j0 = ny - 1;
      const tx = fx - i0, ty = fy - j0, f = i0 + j0 * nx;
      const a00 = a[f], a10 = a[f + 1], a01 = a[f + nx], a11 = a[f + nx + 1];
      if (fix[f] | fix[f + 1] | fix[f + nx] | fix[f + nx + 1]) ok = 0;
      let lo = a00, hi = a00;
      if (a10 < lo) lo = a10; else if (a10 > hi) hi = a10;
      if (a01 < lo) lo = a01; else if (a01 > hi) hi = a01;
      if (a11 < lo) lo = a11; else if (a11 > hi) hi = a11;
      this.sLo = lo; this.sHi = hi; this.sOk = ok;
      return (1 - ty) * ((1 - tx) * a00 + tx * a10) + ty * ((1 - tx) * a01 + tx * a11);
    }

    // Carry the velocity field along itself. Semi-Lagrangian, plus a MacCormack
    // correction (Selle et al. 2008): step forward, step that result back, and
    // take half of what failed to return as the error. The corrected value is
    // kept within the range of the values it was interpolated from, and the
    // correction is left out next to solids and field edges.
    advectVelocity(dt) {
      const { nx, ny, u, v, u2, v2, uFix, uFixVal, vFix, vFixVal } = this;
      const NU = nx + 1, h = dt / this.dx, mc = this.advection === 'maccormack';
      const loU = this.FU, hiU = this.mmU, okU = this.okU, loV = this.FV, hiV = this.mmV, okV = this.okV;
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i <= nx; i++) {
          const f = i + j * NU;
          if (uFix[f]) { u2[f] = uFixVal[f]; okU[f] = 0; continue; }
          const x = i, y = j + 0.5;
          const u0 = u[f], v0 = this.sampleVA(v, x, y);
          const xm = x - 0.5 * h * u0, ym = y - 0.5 * h * v0;
          const xb = x - h * this.sampleUA(u, xm, ym), yb = y - h * this.sampleVA(v, xm, ym);
          if (mc) { u2[f] = this.sampleULimits(xb, yb); loU[f] = this.sLo; hiU[f] = this.sHi; okU[f] = this.sOk; }
          else u2[f] = this.sampleUA(u, xb, yb);
        }
      }
      for (let j = 0; j <= ny; j++) {
        for (let i = 0; i < nx; i++) {
          const f = i + j * nx;
          if (vFix[f]) { v2[f] = vFixVal[f]; okV[f] = 0; continue; }
          const x = i + 0.5, y = j;
          const u0 = this.sampleUA(u, x, y), v0 = v[f];
          const xm = x - 0.5 * h * u0, ym = y - 0.5 * h * v0;
          const xb = x - h * this.sampleUA(u, xm, ym), yb = y - h * this.sampleVA(v, xm, ym);
          if (mc) { v2[f] = this.sampleVLimits(xb, yb); loV[f] = this.sLo; hiV[f] = this.sHi; okV[f] = this.sOk; }
          else v2[f] = this.sampleVA(v, xb, yb);
        }
      }
      if (!mc) { this.u = u2; this.u2 = u; this.v = v2; this.v2 = v; return; }

      const u3 = this.u3, v3 = this.v3;
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i <= nx; i++) {
          const f = i + j * NU;
          if (!okU[f]) { u3[f] = u2[f]; continue; }
          const x = i, y = j + 0.5;
          const u0 = u[f], v0 = this.sampleVA(v, x, y);
          const xm = x + 0.5 * h * u0, ym = y + 0.5 * h * v0;
          const xf = x + h * this.sampleUA(u, xm, ym), yf = y + h * this.sampleVA(v, xm, ym);
          let val = u2[f] + 0.5 * (u0 - this.sampleUA(u2, xf, yf));
          if (val < loU[f]) val = loU[f]; else if (val > hiU[f]) val = hiU[f];
          u3[f] = val;
        }
      }
      for (let j = 0; j <= ny; j++) {
        for (let i = 0; i < nx; i++) {
          const f = i + j * nx;
          if (!okV[f]) { v3[f] = v2[f]; continue; }
          const x = i + 0.5, y = j;
          const u0 = this.sampleUA(u, x, y), v0 = v[f];
          const xm = x + 0.5 * h * u0, ym = y + 0.5 * h * v0;
          const xf = x + h * this.sampleUA(u, xm, ym), yf = y + h * this.sampleVA(v, xm, ym);
          let val = v2[f] + 0.5 * (v0 - this.sampleVA(v2, xf, yf));
          if (val < loV[f]) val = loV[f]; else if (val > hiV[f]) val = hiV[f];
          v3[f] = val;
        }
      }
      this.u = u3; this.u3 = u; this.v = v3; this.v3 = v;
    }

    // Viscous friction. The viscosity is air's own plus a Smagorinsky eddy
    // viscosity, nu_t = (Cs dx)^2 |S|, which stands for the mixing done by eddies
    // smaller than a cell. Solid surfaces are no-slip: the air touching them is at rest.
    viscosity(dt) {
      const { nx, ny, dx, u, v, uFix, vFix, uFixVal, vFixVal, solid, uc, vc, nuC, nut, bc, n } = this;
      const NU = nx + 1, nu0 = this.nu0;
      if (!(nu0 > 0) && !(this.cs > 0)) { nut.fill(0); return; }
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const c = i + j * nx, f = i + j * NU;
          uc[c] = 0.5 * (u[f] + u[f + 1]); vc[c] = 0.5 * (v[c] + v[c + nx]);
        }
      }
      const cs2 = this.cs * this.cs * dx * dx, nutMax = 0.15 * dx * dx / dt, inv = 1 / dx;
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const c = i + j * nx;
          if (solid[c] || cs2 === 0) { nut[c] = 0; nuC[c] = nu0; continue; }
          const f = i + j * NU;
          const cl = i > 0 ? c - 1 : c, cr = i < nx - 1 ? c + 1 : c, ca = j > 0 ? c - nx : c, cb = j < ny - 1 ? c + nx : c;
          const dudx = (u[f + 1] - u[f]) * inv, dvdy = (v[c + nx] - v[c]) * inv;
          const dudy = cb !== ca ? (uc[cb] - uc[ca]) * inv / ((cb - ca) / nx) : 0;
          const dvdx = cr !== cl ? (vc[cr] - vc[cl]) * inv / (cr - cl) : 0;
          const sh = dudy + dvdx;
          let t = cs2 * Math.sqrt(2 * (dudx * dudx + dvdy * dvdy) + sh * sh);
          if (t > nutMax) t = nutMax;
          nut[c] = t; nuC[c] = nu0 + t;
        }
      }
      const k = dt / (dx * dx), du = this.u2, dv = this.v2;   // u2, v2 are free between advection steps
      for (let j = 0; j < ny; j++) {
        for (let i = 1; i < nx; i++) {
          const f = i + j * NU;
          if (uFix[f]) { du[f] = 0; continue; }
          const cR = i + j * nx, cL = cR - 1, uf = u[f];
          let acc = nuC[cR] * (u[f + 1] - uf) - nuC[cL] * (uf - u[f - 1]);
          if (j > 0) {
            const nuT = 0.25 * (nuC[cL] + nuC[cR] + nuC[cL - nx] + nuC[cR - nx]), fT = f - NU;
            acc += nuT * (uFix[fT] ? 2 * (uFixVal[fT] - uf) : u[fT] - uf);
          } else if (bc.t === BC_CLOSED) acc -= (nuC[cL] + nuC[cR]) * uf;
          if (j < ny - 1) {
            const nuB = 0.25 * (nuC[cL] + nuC[cR] + nuC[cL + nx] + nuC[cR + nx]), fB = f + NU;
            acc += nuB * (uFix[fB] ? 2 * (uFixVal[fB] - uf) : u[fB] - uf);
          } else if (bc.b === BC_CLOSED) acc -= (nuC[cL] + nuC[cR]) * uf;
          du[f] = k * acc;
        }
      }
      for (let j = 1; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const f = i + j * nx;
          if (vFix[f]) { dv[f] = 0; continue; }
          const cB = f, cA = f - nx, vf = v[f];
          let acc = nuC[cB] * (v[f + nx] - vf) - nuC[cA] * (vf - v[f - nx]);
          if (i > 0) {
            const nuL = 0.25 * (nuC[cA] + nuC[cB] + nuC[cA - 1] + nuC[cB - 1]), fL = f - 1;
            acc += nuL * (vFix[fL] ? 2 * (vFixVal[fL] - vf) : v[fL] - vf);
          } else if (bc.l === BC_CLOSED) acc -= (nuC[cA] + nuC[cB]) * vf;
          if (i < nx - 1) {
            const nuR = 0.25 * (nuC[cA] + nuC[cB] + nuC[cA + 1] + nuC[cB + 1]), fR = f + 1;
            acc += nuR * (vFix[fR] ? 2 * (vFixVal[fR] - vf) : v[fR] - vf);
          } else if (bc.r === BC_CLOSED) acc -= (nuC[cA] + nuC[cB]) * vf;
          dv[f] = k * acc;
        }
      }
      for (let j = 0; j < ny; j++) for (let i = 1; i < nx; i++) { const f = i + j * NU; u[f] += du[f]; }
      for (let j = 1; j < ny; j++) for (let i = 0; i < nx; i++) { const f = i + j * nx; v[f] += dv[f]; }
    }

    applyForces(dt) {
      const { nx, ny, u, v, uFix, vFix, T } = this;
      if (this.gravity) {
        // warm air (relative to outdoors) accelerates upward, which is -y
        const gb = GRAV * AIR.beta * dt, tref = this.tout;
        for (let j = 1; j < ny; j++) {
          for (let i = 0; i < nx; i++) {
            const f = i + j * nx;
            if (vFix[f]) continue;
            v[f] -= gb * (0.5 * (T[f - nx] + T[f]) - tref);
          }
        }
      }
      // fans pull the air in their footprint toward a target velocity
      const a = 1 - Math.exp(-dt / 0.15);
      const ui = this.fanUIdx, uv = this.fanUVal;
      for (let k = 0; k < ui.length; k++) { const f = ui[k]; if (!uFix[f]) u[f] += (uv[k] - u[f]) * a; }
      const vi = this.fanVIdx, vv = this.fanVVal;
      for (let k = 0; k < vi.length; k++) { const f = vi[k]; if (!vFix[f]) v[f] += (vv[k] - v[f]) * a; }
    }

    // --- pressure projection -------------------------------------------------
    applyPrecon() {
      const { nf, fluid, Ax, Ay, precon, r, z, q, nx, n } = this;
      for (let k = 0; k < nf; k++) {
        const c = fluid[k], pc = precon[c];
        if (pc === 0) { q[c] = 0; continue; }
        let t = r[c];
        if (c > 0) t -= Ax[c - 1] * precon[c - 1] * q[c - 1];
        if (c >= nx) t -= Ay[c - nx] * precon[c - nx] * q[c - nx];
        q[c] = t * pc;
      }
      for (let k = nf - 1; k >= 0; k--) {
        const c = fluid[k], pc = precon[c];
        if (pc === 0) { z[c] = 0; continue; }
        let t = q[c];
        if (c + 1 < n) t -= Ax[c] * pc * z[c + 1];
        if (c + nx < n) t -= Ay[c] * pc * z[c + nx];
        z[c] = t * pc;
      }
    }

    solvePressure(tol, maxIter) {
      const { nf, fluid, Adiag, Ax, Ay, p, b, r, z, s, nx, n } = this;
      let rmax = 0;
      for (let k = 0; k < nf; k++) {
        const c = fluid[k];
        let ap = Adiag[c] * p[c];
        if (c > 0) ap += Ax[c - 1] * p[c - 1];
        if (c + 1 < n) ap += Ax[c] * p[c + 1];
        if (c >= nx) ap += Ay[c - nx] * p[c - nx];
        if (c + nx < n) ap += Ay[c] * p[c + nx];
        const rv = b[c] - ap; r[c] = rv;
        const a = rv < 0 ? -rv : rv; if (a > rmax) rmax = a;
      }
      if (!(rmax > tol)) return 0;
      this.applyPrecon();
      let sigma = 0;
      for (let k = 0; k < nf; k++) { const c = fluid[k]; s[c] = z[c]; sigma += z[c] * r[c]; }
      for (let it = 1; it <= maxIter; it++) {
        let sAs = 0;
        for (let k = 0; k < nf; k++) {
          const c = fluid[k];
          let as = Adiag[c] * s[c];
          if (c > 0) as += Ax[c - 1] * s[c - 1];
          if (c + 1 < n) as += Ax[c] * s[c + 1];
          if (c >= nx) as += Ay[c - nx] * s[c - nx];
          if (c + nx < n) as += Ay[c] * s[c + nx];
          z[c] = as; sAs += as * s[c];
        }
        if (!(sAs > 0)) return it;
        const alpha = sigma / sAs;
        rmax = 0;
        for (let k = 0; k < nf; k++) {
          const c = fluid[k];
          p[c] += alpha * s[c];
          const rv = r[c] - alpha * z[c]; r[c] = rv;
          const a = rv < 0 ? -rv : rv; if (a > rmax) rmax = a;
        }
        if (rmax <= tol) return it;
        this.applyPrecon();
        let sigmaNew = 0;
        for (let k = 0; k < nf; k++) { const c = fluid[k]; sigmaNew += z[c] * r[c]; }
        const beta = sigmaNew / sigma;
        for (let k = 0; k < nf; k++) { const c = fluid[k]; s[c] = z[c] + beta * s[c]; }
        sigma = sigmaNew;
      }
      return maxIter;
    }

    project(dt) {
      const { nx, ny, dx, nf, fluid, fluidUL, u, v, b, p, src, uFix, vFix, leak } = this;
      const NU = nx + 1, scale = AIR.rho * dx / dt;
      for (let k = 0; k < nf; k++) {
        const c = fluid[k], f = fluidUL[k];
        b[c] = scale * (dx * src[c] - (u[f + 1] - u[f] + v[c + nx] - v[c]));
      }
      // A sealed region cannot gain or lose air. Any net source there is spread
      // out evenly as a leak so the system stays solvable.
      const cc = this.closedComps;
      for (let m = 0; m < cc.length; m++) {
        const cells = cc[m]; let sum = 0;
        for (let k = 0; k < cells.length; k++) sum += b[cells[k]];
        const mean = sum / cells.length;
        if (mean !== 0) for (let k = 0; k < cells.length; k++) b[cells[k]] -= mean;
        const lk = -mean / (scale * dx);
        for (let k = 0; k < cells.length; k++) leak[cells[k]] = lk;
      }
      this.stats.iters = this.solvePressure(scale * dx * this.tolDiv, this.maxIter);
      for (let m = 0; m < cc.length; m++) {
        const cells = cc[m]; let sum = 0;
        for (let k = 0; k < cells.length; k++) sum += p[cells[k]];
        const mean = sum / cells.length;
        for (let k = 0; k < cells.length; k++) p[cells[k]] -= mean;
      }
      const kk = dt / (AIR.rho * dx);
      for (let j = 0; j < ny; j++) {
        const row = j * nx;
        for (let i = 0; i <= nx; i++) {
          const f = i + j * NU;
          if (uFix[f]) continue;
          const pr = i < nx ? p[row + i] : 0, pl = i > 0 ? p[row + i - 1] : 0;
          u[f] -= kk * (pr - pl);
        }
      }
      for (let j = 0; j <= ny; j++) {
        for (let i = 0; i < nx; i++) {
          const f = i + j * nx;
          if (vFix[f]) continue;
          const pb = j < ny ? p[f] : 0, pt = j > 0 ? p[f - nx] : 0;
          v[f] -= kk * (pb - pt);
        }
      }
    }

    // --- scalars -------------------------------------------------------------
    // d(phi)/dt = -div(u phi) + (s > 0 ? s*supply : s*phi) + leak + ref*(what is left of div u)
    // Conservative: what leaves one cell enters its neighbour. A sealed room that is given
    // more air than it loses leaks the excess out at its own value; one that loses more
    // draws outdoor air in through its shell.
    advectScalar(phi, phiOut, ref, supply, dts, nsub) {
      const { nx, ny, dx, u, v, FU, FV, solid, nf, fluid, fluidUL, res, src, leak, wz } = this;
      const NU = nx + 1, cdt = dts / dx;
      for (let sub = 0; sub < nsub; sub++) {
        for (let j = 0; j < ny; j++) {
          const row = j * nx;
          for (let i = 0; i <= nx; i++) {
            const f = i + j * NU, vel = u[f];
            if (vel === 0) { FU[f] = 0; continue; }
            const c = row + i;   // cell on the right of this face
            let face;
            if (vel > 0) {
              if (i === 0) face = phiOut;
              else {
                face = phi[c - 1];
                if (i < nx && i >= 2 && !solid[c - 2]) {
                  const d = phi[c] - face;
                  if (d !== 0) { const rr = (face - phi[c - 2]) / d; if (rr > 0) face += (rr / (1 + rr)) * (1 - vel * cdt / wz[c - 1]) * d; }
                }
              }
            } else {
              if (i === nx) face = phiOut;
              else {
                face = phi[c];
                if (i > 0 && i + 1 < nx && !solid[c + 1]) {
                  const d = phi[c - 1] - face;
                  if (d !== 0) { const rr = (face - phi[c + 1]) / d; if (rr > 0) face += (rr / (1 + rr)) * (1 + vel * cdt / wz[c]) * d; }
                }
              }
            }
            FU[f] = vel * face;
          }
        }
        for (let j = 0; j <= ny; j++) {
          for (let i = 0; i < nx; i++) {
            const f = i + j * nx, vel = v[f];   // f is also the cell below this face
            if (vel === 0) { FV[f] = 0; continue; }
            let face;
            if (vel > 0) {
              if (j === 0) face = phiOut;
              else {
                face = phi[f - nx];
                if (j < ny && j >= 2 && !solid[f - 2 * nx]) {
                  const d = phi[f] - face;
                  if (d !== 0) { const rr = (face - phi[f - 2 * nx]) / d; if (rr > 0) face += (rr / (1 + rr)) * (1 - vel * cdt / wz[f - nx]) * d; }
                }
              }
            } else {
              if (j === ny) face = phiOut;
              else {
                face = phi[f];
                if (j > 0 && j + 1 < ny && !solid[f + nx]) {
                  const d = phi[f - nx] - face;
                  if (d !== 0) { const rr = (face - phi[f + nx]) / d; if (rr > 0) face += (rr / (1 + rr)) * (1 + vel * cdt / wz[f]) * d; }
                }
              }
            }
            FV[f] = vel * face;
          }
        }
        for (let k = 0; k < nf; k++) {
          const c = fluid[k], f = fluidUL[k], s = src[c];
          const lk = leak[c];
          let d = (FU[f] - FU[f + 1] + FV[c] - FV[c + nx]) / dx + ref * (res[c] - lk) + lk * (lk < 0 ? phi[c] : phiOut);
          if (s > 0) d += s * (supply ? supply[c] : 0);
          else if (s < 0) d += s * phi[c];
          phi[c] += dts * d / wz[c];      // (a taller cell holds more: wz)
        }
      }
    }

    // Spreading of a tracer in air: background mixing D plus the eddy diffusivity.
    diffuseScalar(phi, D, dt) {
      const { nx, ny, dx, Q, solid, n, nut, wz, aU, aV } = this;
      const kt = 0.5 / this.prt;
      Q.fill(0);
      for (let j = 0; j < ny; j++) {
        for (let i = 1; i < nx; i++) {
          const c = i + j * nx, a = c - 1;
          if (solid[a] || solid[c]) continue;
          const q = (D + kt * (nut[a] + nut[c])) * (phi[c] - phi[a]) * aU[c + j]; Q[a] += q; Q[c] -= q;
        }
      }
      for (let j = 1; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const c = i + j * nx, a = c - nx;
          if (solid[a] || solid[c]) continue;
          const q = (D + kt * (nut[a] + nut[c])) * (phi[c] - phi[a]) * aV[c]; Q[a] += q; Q[c] -= q;
        }
      }
      const kk = dt / (dx * dx);
      for (let c = 0; c < n; c++) phi[c] += kk * Q[c] / wz[c];
    }

    conduct(dt) {
      const { nx, ny, dx, T, Q, gU, gV, filmU, filmV, solid, spd, rhoCp, heat, n, wz, aU, aV } = this;
      const NU = nx + 1;
      // heat carried by unresolved eddies, per unit of eddy viscosity on a face
      const nut = this.nut, kt = AIR.rhoCp / (2 * this.prt * dx);
      const pin = this.pin, snowR = this.snowR, pinE = this.pinE, snowRU = this.snowRU;
      Q.fill(0);
      for (let j = 0; j < ny; j++) {
        for (let i = 1; i < nx; i++) {
          const f = i + j * NU, c = i + j * nx, a = c - 1;
          let g = gU[f];
          if (filmU[f]) g = 1 / (1 / (FILM_STILL + FILM_PER_SPEED * (solid[a] ? spd[c] : spd[a])) + g + snowRU[f]);
          else g += kt * (nut[a] + nut[c]);
          const q = g * (T[c] - T[a]) * aU[f]; Q[a] += q; Q[c] -= q;
        }
      }
      for (let j = 1; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const f = i + j * nx, a = f - nx;
          let g = gV[f];
          if (filmV[f]) {
            const air = solid[a] ? f : a, hh = FILM_STILL + FILM_PER_SPEED * spd[air];
            if (pin[f]) {
              // snow or ice is melting here, or water freezing: both sides lose heat to a surface at 0 C
              const sc = solid[a] ? a : f, qs = T[sc] / g, qa = T[air] / (1 / hh + snowR[f]);
              Q[sc] -= qs; Q[air] -= qa; pinE[f] += (qs + qa) * dt;
              continue;
            }
            g = 1 / (1 / hh + g + snowR[f]);
          } else g += kt * (nut[a] + nut[f]);
          const q = g * (T[f] - T[a]) * aV[f]; Q[a] += q; Q[f] -= q;
        }
      }
      const solar = this.solar;
      for (let c = 0; c < n; c++) T[c] += dt * (Q[c] / dx + heat[c] + solar[c]) / rhoCp[c] / wz[c];
      if (this.hasMass) {
        const { massH, massC, massS, Tm } = this;
        for (let c = 0; c < n; c++) {
          const hm = massH[c];
          if (hm <= 0) continue;
          const q = hm * (Tm[c] - T[c]);            // W/m3 from the store to the air
          T[c] += dt * q / rhoCp[c] / wz[c];
          Tm[c] += dt * (massS[c] + this.massQ[c] - q) / massC[c];
        }
      }
      const tc = this.topCells;
      if (tc.length) {
        const { topH, topT, topJ } = this;
        for (let k = 0; k < tc.length; k++) { const c = tc[k], q = topH[c] * (T[c] - topT[c]); T[c] -= dt * q / rhoCp[c] / wz[c]; topJ[c] += q * dt; }
      }
      // down through the floor, to what is under it (taken at the outdoor temperature; see FLOORS in scene.js)
      const bc = this.botCells;
      if (bc.length) {
        const botH = this.botH, tb = this.tFar;
        for (let k = 0; k < bc.length; k++) { const c = bc[k]; T[c] -= dt * botH[c] * (T[c] - tb) / rhoCp[c] / wz[c]; }
      }
      // out through the part of a taller room's wall that stands above a lower room (see sideH)
      const sc = this.sideCells;
      if (sc.length) {
        const sideH = this.sideH, tb = this.tout;
        for (let k = 0; k < sc.length; k++) { const c = sc[k]; T[c] -= dt * sideH[c] * (T[c] - tb) / rhoCp[c] / wz[c]; }
      }
      // through the floor between two storeys, to the air of the storey above and of the storey below
      const uc = this.upCells, dc = this.dnCells;
      if (uc.length) {
        const { upH, upT, upJ } = this;
        for (let k = 0; k < uc.length; k++) { const c = uc[k], q = upH[c] * (T[c] - upT[c]); T[c] -= dt * q / rhoCp[c] / wz[c]; upJ[c] += q * dt; }
      }
      if (dc.length) {
        const { dnH, dnT, dnJ } = this;
        for (let k = 0; k < dc.length; k++) { const c = dc[k], q = dnH[c] * (T[c] - dnT[c]); T[c] -= dt * q / rhoCp[c] / wz[c]; dnJ[c] += q * dt; }
      }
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
      const { vent, ventCells, T } = this, tout = this.tLeak == null ? this.tout : this.tLeak, wo = this.humLeak == null ? this.humOut : this.humLeak;      // (by way of damp ground, the leak air is damper: see GROUNDS in scene.js)
      const hum = this.humOn ? this.hum : null, co2 = this.co2Active ? this.co2 : null, smoke = this.smokeActive ? this.smoke : null;
      for (let k = 0; k < ventCells.length; k++) {
        const c = ventCells[k], f = 1 - Math.exp(-vent[c] * dt / this.wz[c]);
        T[c] += (tout - T[c]) * f;
        if (hum) hum[c] += (wo - hum[c]) * f;
        if (co2) co2[c] -= co2[c] * f;
        if (smoke) smoke[c] -= smoke[c] * f;
      }
    }
    // Heat the leaks carry into a set of cells right now, W (negative: the rooms are losing it), and the same through the floor.
    leakHeat(cells) {
      const { vent, T } = this, vol = this.dx * this.dx * this.depth;
      let w = 0;
      const tl = this.tLeak == null ? this.tout : this.tLeak, mk = this.mk;      // (the air the cracks let in: the two-way trade, and what fans draw in)
      for (let k = 0; k < cells.length; k++) { const c = cells[k], vn = vent[c] + mk[c]; if (vn > 0) w += vn * (tl - T[c]); }
      return w * AIR.rhoCp * vol;
    }
    // what lies beyond the walls and under the floor: the outdoor air, or round a basement the ground
    get tFar() { return this.tgnd == null ? this.tout : this.tgnd; }
    floorHeat(cells) {
      const { botH, T } = this, vol = this.dx * this.dx * this.depth;
      let w = 0;
      for (let k = 0; k < cells.length; k++) { const c = cells[k]; if (botH[c] > 0) w += botH[c] * (this.tFar - T[c]); }
      return w * vol;
    }
    // and through the part of a taller room's wall that stands above a lower room beside it
    sideHeat(cells) {
      const { sideH, T } = this, vol = this.dx * this.dx * this.depth;
      let w = 0;
      for (let k = 0; k < cells.length; k++) { const c = cells[k]; if (sideH[c] > 0) w += sideH[c] * (this.tout - T[c]); }
      return w * vol;
    }

    // Heat through the floor between two storeys into a set of cells right now, W (negative: the rooms are losing it):
    // from the storey above, and from the storey below.
    storeyHeat(cells) {
      const { upH, upT, dnH, dnT, T } = this, vol = this.dx * this.dx * this.depth;
      let up = 0, down = 0;
      for (let k = 0; k < cells.length; k++) { const c = cells[k]; if (upH[c] > 0) up += upH[c] * (upT[c] - T[c]); if (dnH[c] > 0) down += dnH[c] * (dnT[c] - T[c]); }
      return { up: up * vol, down: down * vol };
    }

    // Heat going up through the ceilings of a set of cells right now, W (negative: the rooms are losing it).
    ceilingHeat(cells) {
      const { topH, topT, T } = this, vol = this.dx * this.dx * this.depth;
      let w = 0;
      for (let k = 0; k < cells.length; k++) { const c = cells[k]; if (topH[c] > 0) w += topH[c] * (topT[c] - T[c]); }
      return w * vol;
    }

    transport(dt) {
      const { nx, dx, nf, fluid, fluidUL, u, v, src, res, spd, T, wz } = this;
      let maxOut = 0, maxSpd = 0, tsum = 0;
      for (let k = 0; k < nf; k++) {
        const c = fluid[k], f = fluidUL[k];
        const uL = u[f], uR = u[f + 1], vT = v[c], vB = v[c + nx];
        res[c] = (uR - uL + vB - vT) / dx - src[c];
        const out = ((uL < 0 ? -uL : 0) + (uR > 0 ? uR : 0) + (vT < 0 ? -vT : 0) + (vB > 0 ? vB : 0)) / wz[c];
        if (out > maxOut) maxOut = out;
        const cu = 0.5 * (uL + uR), cv = 0.5 * (vT + vB);
        const sp = Math.sqrt(cu * cu + cv * cv) / wz[c];      // (the air's own speed: the flow over the cell's height)
        spd[c] = sp; if (sp > maxSpd) maxSpd = sp;
        tsum += T[c];
      }
      let nsub = Math.ceil(maxOut * dt / dx / 0.5);
      if (!(nsub >= 1)) nsub = 1; else if (nsub > 100) nsub = 100;
      const dts = dt / nsub;
      this.stats.nsub = nsub; this.stats.maxSpeed = maxSpd;

      this.updatePortals();
      this.updateDucts();
      this.advectScalar(T, this.tFar, nf ? tsum / nf : 0, this.srcT, dts, nsub);
      this.conduct(dt);
      this.relaxOutdoor(dt);

      if (this.smokeActive) {
        this.advectScalar(this.smoke, 0, 0, this.srcS, dts, nsub);
        this.diffuseScalar(this.smoke, this.mixing, dt);
        const a = this.smoke, s = this.smokeSrc;
        if (this.hasSmokeSrc) for (let k = 0; k < nf; k++) { const c = fluid[k]; a[c] += dt * s[c] / wz[c]; }
      }
      if (this.co2Active) {
        this.advectScalar(this.co2, 0, 0, this.srcC, dts, nsub);
        this.diffuseScalar(this.co2, this.mixing, dt);
        const a = this.co2, s = this.co2Src;
        if (this.hasCo2Src) for (let k = 0; k < nf; k++) { const c = fluid[k]; a[c] += dt * s[c] / wz[c]; }
      }
      if (this.humOn) {
        const a = this.hum, s = this.humSrc;
        this.advectScalar(a, this.humOut, 0, this.srcW, dts, nsub);
        this.diffuseScalar(a, this.mixing, dt);
        for (let k = 0; k < nf; k++) { const c = fluid[k]; a[c] += dt * s[c] / wz[c]; }
        this.surfaceMoisture(dt);
      }
      if (this.leakQ > 0) this.ventStep(dt);
    }

    // Air moved from one place to another, such as an exhaust fan blowing outdoors:
    // what comes out has the temperature, moisture and smoke of what went in.
    updatePortals() {
      const { T, hum, smoke, co2, srcT, srcW, srcS, srcC } = this;
      for (const p of this.portals) {
        let t = 0, w = 0, sm = 0, cc = 0;
        const from = p.from, n = from.length;
        for (let k = 0; k < n; k++) { const c = from[k]; t += T[c]; w += hum[c]; sm += smoke[c]; cc += co2[c]; }
        const ks = p.keep == null ? 1 : p.keep;      // (a dust collector's filters: the share of the smoke that gets through)
        p.caught = p.q > 0 ? p.q * (1 - ks) * sm / n : 0;      // g/s it is catching now
        for (let k = 0; k < p.to.length; k++) { const c = p.to[k]; srcT[c] = t / n; srcW[c] = w / n; srcS[c] = ks * sm / n; srcC[c] = cc / n; }
      }
    }

    // Ducted air handlers. The air taken in at the return grilles is mixed (by flow), warmed or
    // cooled by the coil and the blower's own heat, and sent to the supply registers. On the way,
    // every run of duct trades heat with what it passes through: the air of the picture along
    // its path (which receives that heat), or the outdoors when the run is marked as outside.
    //   T leaving a run = T around + (T entering - T around) * exp(-UA / (rho cp Q))
    // Moisture, smoke and CO2 ride along unchanged.
    // Outdoor air (s.oa, a share of the unit's air): that share of the air coming back is let out at the unit and
    // as much outdoor air taken in its place, so nothing changes in the room's pressure. The air that reaches the
    // coil is the mix: T = T back + share x (T outdoors - T back), and so for moisture, smoke and CO2.
    // An economizer (s.econ) is the first step of cooling: while the unit is asked to cool and the outdoor air is
    // cool enough (ECON), it opens to more outdoor air, up to all of it, and the coil only does what is left
    // (s.free, W: the cooling the outdoor air did, which the compressor is spared).
    // A system whose ducts reach other storeys (s.tall, see "ducts between storeys" in scene.js): each storey's
    // solver holds its share. Supply air that leaves this share at a riser has its temperature written where the
    // other share reads it (supOut, supIn); return air likewise, with the moisture, smoke and CO2 it carries (retOut,
    // retIn), which are followed node by node here (tall.W, S, C). A share with no unit (s.far) only passes air on.
    updateDucts() {
      const list = this.ducts;
      if (!list || !list.length) return;
      const { T, hum, smoke, co2, srcT, srcW, srcS, srcC, heat } = this;
      const cellVol = this.dx * this.dx * this.depth, rc = AIR.rhoCp;
      const roof = this.planRoof;
      const around = (e) => {
        const cells = e.cells;
        if (!cells) return e.attic >= 0 && roof && e.attic < roof.zoneT.length ? roof.zoneT[e.attic] : this.tout;
        let s = 0;
        for (let k = 0; k < cells.length; k++) s += T[cells[k]];
        return s / cells.length;
      };
      const give = (e, w, sys) => {
        if (e.cells) {
          const d = (w - e.heatW) / (e.cells.length * cellVol);
          if (d !== 0) for (let k = 0; k < e.cells.length; k++) heat[e.cells[k]] += d;
          sys.lossIn += w;
        } else if (e.attic >= 0 && roof && e.attic < roof.ductW.length) { roof.ductW[e.attic] += w - e.heatW; sys.lossAttic += w; }
        else sys.lossOut += w;
        e.heatW = w;
      };
      for (const s of list) {
        s.lossIn = 0; s.lossOut = 0; s.lossAttic = 0;
        if (!(s.Q > 1e-9)) {
          for (const e of s.retEdges) give(e, 0, s);
          for (const e of s.supEdges) give(e, 0, s);
          s.lossIn = 0; s.lossOut = 0; s.lossAttic = 0; s.tReturn = NaN; s.tSupply = NaN;
          s.oaFrac = 0; s.oaW = 0; s.free = 0; s.tMixed = NaN; if (s.unit) s.unit.free = 0;
          continue;
        }
        const H = s.nodeH, M = s.nodeM, Tn = s.nodeT, tall = s.tall || null;
        H.fill(0); M.fill(0);
        if (tall) { tall.W.fill(0); tall.S.fill(0); tall.C.fill(0); }
        let w = 0, sm = 0, cc = 0, q = 0;
        for (const t of s.retTerms) {
          const cells = t.cells, n = cells.length;
          let a = 0, b = 0, c2 = 0, d = 0;
          for (let k = 0; k < n; k++) { const c = cells[k]; a += T[c]; b += hum[c]; c2 += smoke[c]; d += co2[c]; }
          t.temp = a / n;
          H[t.node] += t.q * t.temp; M[t.node] += t.q;
          w += t.q * b / n; sm += t.q * c2 / n; cc += t.q * d / n; q += t.q;
          if (tall) { tall.W[t.node] += t.q * b / n; tall.S[t.node] += t.q * c2 / n; tall.C[t.node] += t.q * d / n; }
        }
        if (tall) for (const p of tall.retIn) {          // return air arriving from another storey's share
          if (!(p.q > 1e-9)) continue;
          const a = p.pub;
          H[p.node] += p.q * a.t; M[p.node] += p.q;
          tall.W[p.node] += p.q * a.w; tall.S[p.node] += p.q * a.s; tall.C[p.node] += p.q * a.c;
          w += p.q * a.w; sm += p.q * a.s; cc += p.q * a.c; q += p.q;
        }
        for (const e of s.retEdges) {          // farthest from the unit first
          if (!(e.q > 1e-9) || !(M[e.down] > 0)) { give(e, 0, s); e.tin = NaN; e.tout = NaN; continue; }
          const tin = H[e.down] / M[e.down], ta = around(e), tout = ta + (tin - ta) * e.keep;
          give(e, rc * e.q * (tin - tout), s);
          e.tin = tin; e.tout = tout; e.ta = ta;
          H[e.up] += e.q * tout; M[e.up] += e.q;
          if (tall) { const k = e.q / M[e.down]; tall.W[e.up] += k * tall.W[e.down]; tall.S[e.up] += k * tall.S[e.down]; tall.C[e.up] += k * tall.C[e.down]; }
        }
        if (tall) for (const p of tall.retOut) {          // return air going on to another storey's share
          const mp = M[p.node], a = p.pub;
          if (mp > 0) { a.t = H[p.node] / mp; a.w = tall.W[p.node] / mp; a.s = tall.S[p.node] / mp; a.c = tall.C[p.node] / mp; }
        }
        if (s.far) {
          // its unit is on another storey: the supply air comes in at the risers as that storey's share sent it
          let a = 0, b = 0;
          for (const p of tall.supIn) { Tn[p.node] = p.pub.t; a += p.q * p.pub.t; b += p.q; }
          for (const e of s.supEdges) {          // nearest the unit first
            const tin = Tn[e.up];
            if (!(e.q > 1e-9)) { give(e, 0, s); Tn[e.down] = tin; e.tin = NaN; e.tout = NaN; continue; }
            const ta = around(e), tout = ta + (tin - ta) * e.keep;
            give(e, rc * e.q * (tin - tout), s);
            e.tin = tin; e.tout = tout; e.ta = ta;
            Tn[e.down] = tout;
          }
          for (const p of tall.supOut) p.pub.t = Tn[p.node];
          const mix = tall.mix;
          for (const t of s.supTerms) {
            const cells = t.cells, tt = Tn[t.node] + (t.box && t.box.reheat > 0 && t.box.qNow > 1e-9 ? t.box.reheat / (rc * t.box.qNow) : 0);
            t.temp = tt;
            for (let k = 0; k < cells.length; k++) { const c = cells[k]; srcT[c] = tt; srcW[c] = mix.w; srcS[c] = mix.s; srcC[c] = mix.c; }
          }
          s.tReturn = NaN; s.tSupply = b > 0 ? a / b : NaN; s.wMix = mix.w;
          continue;
        }
        let h = 0, m = 0;
        for (const r of s.retRoots) { h += H[r]; m += M[r]; }
        const tMix = m > 0 ? h / m : this.tout;
        let out = s.unit ? s.unit.out : 0;
        const wBack = q > 0 ? w / q : this.humOut, cBack = q > 0 ? cc / q : 0;
        let f = s.oa > 0 ? Math.min(1, s.oa) : 0, free = 0;
        if (s.dcv > 0 && f > 0) { const k = Math.max(0, Math.min(1, (DCV.outdoors + cBack - (s.dcv - DCV.band)) / DCV.band)); f *= DCV.least + (1 - DCV.least) * k; }
        s.oaLeast = f; s.co2Back = DCV.outdoors + cBack;
        if (s.sat != null && s.unit) {
          // a unit that holds its supply air at a setting (it feeds VAV boxes): the coil does just what brings the
          // mixed air there, within what it can give
          const u = s.unit, capH = u.capH == null ? u.cap : u.capH, capC = u.capC == null ? u.cap : u.capC;
          let need = rc * s.Q * (s.sat - (tMix + f * (this.tout - tMix))) - s.fanW;
          if (need > capH) need = capH; else if (need < -capC) need = -capC;
          if (u.mode === 'heat' && need < 0) need = 0; else if (u.mode === 'cool' && need > 0) need = 0;
          this.totalPower += need - u.out; u.out = need; out = need;
        }
        if (s.econ && out < 0 && f < 1) {
          const dT = tMix - this.tout;
          if (dT > ECON.margin && this.tout <= ECON.high && (s.econ !== 'enthalpy' || enthalpy(this.tout, this.humOut) < enthalpy(tMix, wBack) - ECON.hMargin)) {
            const can = rc * s.Q * (1 - f) * dT;          // W of cooling in going all the way to outdoor air
            free = Math.min(-out, can); f += (1 - f) * free / can;
          }
        }
        const tIn = tMix + f * (this.tout - tMix);
        s.oaFrac = f; s.oaW = rc * s.Q * f * (this.tout - tMix); s.free = free; s.tMixed = tIn; if (s.unit) s.unit.free = free;
        const tSup = tIn + (out + free + s.fanW) / (rc * s.Q);
        for (const r of s.supRoots) Tn[r] = tSup;
        if (tall) for (const p of tall.supIn) Tn[p.node] = p.pub.t;      // (supply air that comes back to this storey from another)
        for (const e of s.supEdges) {          // nearest the unit first
          const tin = Tn[e.up];
          if (!(e.q > 1e-9)) { give(e, 0, s); Tn[e.down] = tin; e.tin = NaN; e.tout = NaN; continue; }
          const ta = around(e), tout = ta + (tin - ta) * e.keep;
          give(e, rc * e.q * (tin - tout), s);
          e.tin = tin; e.tout = tout; e.ta = ta;
          Tn[e.down] = tout;
        }
        let wm = q > 0 ? w / q : this.humOut, smm = q > 0 ? sm / q : 0, ccm = q > 0 ? cc / q : 0;
        if (f > 0) { wm += f * (this.humOut - wm); smm *= 1 - f; ccm *= 1 - f; }      // (CO2 is counted above outdoors: outdoor air brings none)
        if (tall) { for (const p of tall.supOut) p.pub.t = Tn[p.node]; tall.mix.w = wm; tall.mix.s = smm; tall.mix.c = ccm; }
        for (const t of s.supTerms) {
          // (behind a VAV box with reheat: its coil warms the air the box passes)
          const cells = t.cells, tt = Tn[t.node] + (t.box && t.box.reheat > 0 && t.box.qNow > 1e-9 ? t.box.reheat / (rc * t.box.qNow) : 0);
          t.temp = tt;
          for (let k = 0; k < cells.length; k++) { const c = cells[k]; srcT[c] = tt; srcW[c] = wm; srcS[c] = smm; srcC[c] = ccm; }
        }
        s.tReturn = tMix; s.tSupply = tSup; s.wMix = wm;
      }
    }

    fluidMean(a) {
      const { nf, fluid } = this;
      let sum = 0;
      for (let k = 0; k < nf; k++) sum += a[fluid[k]];
      return nf ? sum / nf : 0;
    }

    // Water moving between the air and solid surfaces. Where the air next to a surface
    // holds more vapour than air at the surface temperature can, the excess condenses
    // (frost below freezing) and gives its latent heat to the surface; where the surface
    // is wet and the air is drier, it evaporates again and cools the surface.
    surfaceMoisture(dt) {
      const { nx, ny, dx, T, hum, wet, solid, spd, rhoCp, filmU, filmV, wz, aU, aV } = this;
      const NU = nx + 1, rho = AIR.rho;
      if (this.hasSoak) this.soakStep(dt);
      let net = 0;
      // (af: how tall the face is, as a share of `depth`)
      const face = (a, sc, af) => {
        const ts = T[sc], ws = wSat(ts);
        let g = rho * (FILM_CONV + FILM_PER_SPEED * spd[a]) / AIR.rhoCp * (hum[a] - ws);   // kg/m2.s onto the surface
        if (g < 0) { const avail = wet[sc] / dt; if (!(avail > 0)) return; if (-g > avail) g = -avail; }
        else { const lim = 0.5 * rho * dx * (hum[a] - ws) / dt * wz[a] / af; if (g > lim) g = lim; }
        hum[a] -= g * dt / (rho * dx) * af / wz[a];
        wet[sc] += g * dt; if (wet[sc] < 0) wet[sc] = 0;
        T[sc] += g * dt * (ts < 0 ? L_SUB : L_VAP) / (rhoCp[sc] * dx) * af / wz[sc];
        net += g * af;
      };
      for (let j = 0; j < ny; j++) {
        for (let i = 1; i < nx; i++) {
          if (!filmU[i + j * NU]) continue;
          const c = i + j * nx, a = c - 1;
          if (solid[a]) face(c, a, aU[i + j * NU]); else face(a, c, aU[i + j * NU]);
        }
      }
      for (let j = 1; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const f = i + j * nx;
          if (!filmV[f]) continue;
          const a = f - nx;
          if (solid[a]) face(f, a, aV[f]); else face(a, f, aV[f]);
        }
      }
      this.stats.condense = net * dx * this.depth;   // kg/s onto surfaces (negative: drying)
    }

    // Vapour traded with what the rooms' materials hold. At their own temperature, materials in balance
    // with a relative humidity `soak` sit level with air holding wSat x soak; the cell's air moves toward
    // that at the rate soakH, and the materials gain or lose the same water. Taking vapour up gives off
    // its latent heat into the heat store, as condensing would; giving it back takes that heat.
    soakStep(dt) {
      const { n, hum, T, Tm, soak, soakH, soakC, massH, massC, wz } = this, rho = AIR.rho;
      for (let c = 0; c < n; c++) {
        const g = soakH[c];
        if (!(g > 0)) continue;
        const st = massH[c] > 0, q = (hum[c] - wSat(st ? Tm[c] : T[c]) * soak[c]) * (1 - Math.exp(-g * dt / wz[c]));   // kg/kg out of the air
        hum[c] -= q;
        soak[c] += rho * q * wz[c] / soakC[c];
        if (st) Tm[c] += rho * q * wz[c] * L_VAP / massC[c];
      }
    }
    // The same after a long step of the air's humidity (the pair was solved together in assemble).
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
    // The materials start in balance with the air they sit in.
    settleSoak() {
      const { n, hum, T, Tm, soak, soakH, massH } = this;
      for (let c = 0; c < n; c++) soak[c] = soakH[c] > 0 ? Math.min(1, hum[c] / wSat(massH[c] > 0 ? Tm[c] : T[c])) : 0;
    }

    // ---- fast-forward -------------------------------------------------------------
    // Air settles in under a minute; walls, roofs and snow change over hours. To cover
    // hours quickly the air is run normally for a moment (gathering its mean flow), then
    // heat, moisture and tracers take one long step with that flow held. The long step is
    // implicit (upwind, Gauss-Seidel), so it is stable and conserving whatever its length;
    // it gives up fine detail in the air, not the heat balance.
    beginMean() { this.um.fill(0); this.vm.fill(0); this.meanN = 0; }
    addMean() {
      const { u, v, um, vm } = this;
      for (let i = 0; i < um.length; i++) um[i] += u[i];
      for (let i = 0; i < vm.length; i++) vm[i] += v[i];
      this.meanN++;
    }

    longStep(Dt) {
      const { nx, n, dx, nf, fluid, fluidUL, src, res, spd, T } = this;
      if (!this.lin) {
        const A = () => new Float64Array(n);
        this.lin = { aW: A(), aE: A(), aN: A(), aS: A(), aP: A(), bb: A(), old: A(), recA: new Int32Array(4 * n), recS: new Int32Array(4 * n), recH: A(), recW: A(), recX: new Float64Array(4 * n), recN: 0, avail: new Float32Array(n) };
      }
      let U = this.u, V = this.v;
      if (this.meanN > 0) {
        const k = 1 / this.meanN; U = this.um; V = this.vm;
        for (let i = 0; i < U.length; i++) U[i] *= k;
        for (let i = 0; i < V.length; i++) V[i] *= k;
        this.meanN = 0;
      }
      // what is left of the divergence in that flow, and speeds for the surface films
      let tsum = 0;
      for (let k = 0; k < nf; k++) {
        const c = fluid[k], f = fluidUL[k];
        const uL = U[f], uR = U[f + 1], vT = V[c], vB = V[c + nx];
        res[c] = (uR - uL + vB - vT) / dx - src[c];
        const cu = 0.5 * (uL + uR), cv = 0.5 * (vT + vB);
        spd[c] = Math.sqrt(cu * cu + cv * cv) / this.wz[c];
        tsum += T[c];
      }
      this.updatePortals();
      this.updateDucts();
      const old = this.lin.old;
      old.set(T);
      this.assemble('heat', T, Dt, U, V, nf ? tsum / nf : 0, this.tFar, this.srcT, null);
      let sweeps = this.sweep(T, 2e-6, 200);
      if (this.ducts.length) {
        // Ducts take in the air as it is at the end of the step, not the start. Bring the supply
        // temperatures and the heat the runs give off in line with the new return air, and solve
        // again, until they agree; otherwise heat would go missing while a house warms up.
        const bb = this.lin.bb, kk = AIR.rhoCp * dx, cellVol = dx * dx * this.depth, before = [];
        for (let pass = 0; pass < 5; pass++) {
          before.length = 0;
          for (const s of this.ducts) { for (const t of s.supTerms) before.push(t.temp); for (const e of s.supEdges) before.push(e.heatW); for (const e of s.retEdges) before.push(e.heatW); }
          this.updateDucts();
          let i = 0, worst = 0;
          const patchRun = (e) => {
            const d = e.heatW - before[i++];
            if (d !== 0 && e.cells) { const h = d / (e.cells.length * cellVol) * dx; for (let q = 0; q < e.cells.length; q++) bb[e.cells[q]] += h; }
          };
          for (const s of this.ducts) {
            for (const t of s.supTerms) {
              const d = t.temp - before[i++];
              if (d > worst) worst = d; else if (-d > worst) worst = -d;
              if (d !== 0) for (let q = 0; q < t.cells.length; q++) { const c = t.cells[q]; if (src[c] > 0) bb[c] += kk * src[c] * d; }
            }
            for (const e of s.supEdges) patchRun(e);
            for (const e of s.retEdges) patchRun(e);
          }
          if (!(worst > 1e-4)) break;
          sweeps += this.sweep(T, 2e-6, 100);
        }
      }
      if (this.hasMass) {
        const { massH, massC, massS, Tm } = this;
        for (let c = 0; c < n; c++) {
          const hm = massH[c];
          if (hm > 0) { const a = massC[c] / Dt; Tm[c] = (a * Tm[c] + hm * T[c] + massS[c] + this.massQ[c]) / (a + hm); }
        }
      }
      { const tc = this.topCells, { topH, topT, topJ } = this; for (let k = 0; k < tc.length; k++) { const c = tc[k]; topJ[c] += topH[c] * (T[c] - topT[c]) * Dt; } }
      { const uc = this.upCells, { upH, upT, upJ } = this; for (let k = 0; k < uc.length; k++) { const c = uc[k]; upJ[c] += upH[c] * (T[c] - upT[c]) * Dt; } }
      { const dc = this.dnCells, { dnH, dnT, dnJ } = this; for (let k = 0; k < dc.length; k++) { const c = dc[k]; dnJ[c] += dnH[c] * (T[c] - dnT[c]) * Dt; } }
      // How far the air temperature moved in this step, judged by the average of each room (of all
      // the air when nothing is walled in). Churning air that is not warming or cooling overall
      // does not count, so a room with a strong plume can still be stepped a long way.
      // (A small room whose air comes now from one side and now from the other can flicker a few tenths of a degree
      // from one long step to the next without going anywhere. Chasing that with shorter steps gains nothing, so
      // each room is judged by where it is heading: its change averaged with its recent changes, sign and all.)
      let ch = 0;
      const rooms = this.rooms;
      if (rooms && rooms.length) {
        if (!this.trend || this.trend.length !== rooms.length) this.trend = new Float64Array(rooms.length).fill(NaN);
        for (let r = 0; r < rooms.length; r++) {
          const cells = rooms[r];
          if (cells.length < 20) continue;
          let d = 0;
          for (let k = 0; k < cells.length; k++) d += T[cells[k]] - old[cells[k]];
          d /= cells.length;
          const tr = this.trend[r] === this.trend[r] ? 0.5 * this.trend[r] + 0.5 * d : d;
          this.trend[r] = tr;
          ch = Math.max(ch, Math.abs(tr));
        }
      } else {
        let d = 0;
        for (let k = 0; k < nf; k++) { const c = fluid[k]; d += T[c] - old[c]; }
        ch = nf ? Math.abs(d / nf) : 0;
      }
      this.stats.longChange = ch;
      if (this.roof) {
        // heat that reached melting or freezing roof surfaces during this step
        const top = this.roof.top, { pin: pn, pinE, snowR: sr, gV, solid } = this;
        for (let i = 0; i < top.length; i++) {
          const f = top[i];
          if (f < 0 || !pn[f]) continue;
          const air = f - nx;
          pinE[f] += (T[f] / gV[f] + T[air] / (1 / (FILM_STILL + FILM_PER_SPEED * spd[air]) + sr[f])) * Dt;
        }
      }
      if (this.smokeActive) { this.assemble('tracer', this.smoke, Dt, U, V, 0, 0, this.srcS, this.hasSmokeSrc ? this.smokeSrc : null); sweeps += this.sweep(this.smoke, 1e-9, 120); }
      if (this.co2Active) { this.assemble('tracer', this.co2, Dt, U, V, 0, 0, this.srcC, this.hasCo2Src ? this.co2Src : null); sweeps += this.sweep(this.co2, 1e-5, 120); }
      if (this.humOn) {
        this.assemble('hum', this.hum, Dt, U, V, 0, this.humOut, this.srcW, this.humSrc);
        sweeps += this.sweep(this.hum, 1e-10, 120);
        this.finishMoisture(Dt);
        if (this.hasSoak) this.soakLong(Dt);
      }
      this.stats.sweeps = sweeps;
      this.relaxOutdoor(Dt);
      this.time += Dt;
      this.snowStep(Dt);
      if (this.planRoof) this.planRoof.advance(this, Dt);
    }

    // Build the equations of one long step for phi: for every cell,
    //   aP phi = aW phi[west] + aE phi[east] + aN phi[north] + aS phi[south] + bb
    assemble(kind, phi, Dt, U, V, ref, phiOut, supply, rate) {
      const { nx, ny, dx, solid, rhoCp, gU, gV, filmU, filmV, spd, nut, src, res, heat, T, wet } = this;
      const NU = nx + 1, isHeat = kind === 'heat', isHum = kind === 'hum';
      const adv = isHeat ? AIR.rhoCp : 1;
      const kt = isHeat ? AIR.rhoCp / (2 * this.prt * dx) : 0.5 / (this.prt * dx), D = this.mixing / dx;
      const L = this.lin, { aW, aE, aN, aS, aP, bb } = L, { wz, aU, aV } = this;
      if (isHum) { L.recN = 0; L.avail.set(wet); if (!L.recF) L.recF = new Float64Array(4 * this.n); }
      // conductance of the face between cells a and c (f is its index in g / film)
      const G = (film, g, a, c) => {
        if (isHeat) return film ? 1 / (1 / (FILM_STILL + FILM_PER_SPEED * spd[solid[a] ? c : a]) + g) : g + kt * (nut[a] + nut[c]);
        return solid[a] || solid[c] ? 0 : D + kt * (nut[a] + nut[c]);
      };
      // A face between a cell and the one below it can carry snow: extra resistance, or, while
      // the layer melts or water freezes, a surface at 0 C that both cells lose heat to
      // (returned in toZero; the two cells are then not joined directly).
      const pin = this.pin, snowR = this.snowR, snowRU = this.snowRU;
      // faces between a cell and the one beside it: the upright faces of a snow-covered roof carry the snow's resistance too
      const GU = (f, a, c) => (isHeat && filmU[f] && snowRU[f] > 0 ? 1 / (1 / (FILM_STILL + FILM_PER_SPEED * spd[solid[a] ? c : a]) + gU[f] + snowRU[f]) : G(filmU[f], gU[f], a, c));
      let toZero = 0;
      const GV = (f, a, c, me) => {
        toZero = 0;
        if (!isHeat || !filmV[f]) return G(filmV[f], gV[f], a, c);
        const air = solid[a] ? c : a, hh = FILM_STILL + FILM_PER_SPEED * spd[air];
        if (pin[f]) { toZero = me === air ? 1 / (1 / hh + snowR[f]) : 1 / gV[f]; return 0; }
        return 1 / (1 / hh + gV[f] + snowR[f]);
      };
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const c = i + j * nx, sc = solid[c];
          if (sc && !isHeat) { aW[c] = 0; aE[c] = 0; aN[c] = 0; aS[c] = 0; aP[c] = 0; bb[c] = 0; continue; }
          const cap = (isHeat ? rhoCp[c] : 1) * dx / Dt * wz[c];
          let ap = cap, b = cap * phi[c], w = 0, e = 0, nn = 0, ss = 0;
          const fW = i + j * NU;
          let vel = U[fW];
          if (i > 0) { const g = GU(fW, c - 1, c) * aU[fW]; w = g + (vel > 0 ? adv * vel : 0); ap += g + (vel < 0 ? -adv * vel : 0); }
          else if (vel > 0) b += adv * vel * phiOut; else ap -= adv * vel;
          vel = U[fW + 1];
          if (i < nx - 1) { const g = GU(fW + 1, c, c + 1) * aU[fW + 1]; e = g + (vel < 0 ? -adv * vel : 0); ap += g + (vel > 0 ? adv * vel : 0); }
          else if (vel < 0) b -= adv * vel * phiOut; else ap += adv * vel;
          vel = V[c];
          if (j > 0) { const g = GV(c, c - nx, c, c) * aV[c]; nn = g + (vel > 0 ? adv * vel : 0); ap += g + toZero + (vel < 0 ? -adv * vel : 0); }
          else if (vel > 0) b += adv * vel * phiOut; else ap -= adv * vel;
          vel = V[c + nx];
          if (j < ny - 1) { const g = GV(c + nx, c, c + nx, c) * aV[c + nx]; ss = g + (vel < 0 ? -adv * vel : 0); ap += g + toZero + (vel > 0 ? adv * vel : 0); }
          else if (vel < 0) b -= adv * vel * phiOut; else ap += adv * vel;
          if (!sc) {
            const sv = src[c];
            if (sv > 0) b += adv * dx * sv * (supply ? supply[c] : 0); else if (sv < 0) ap -= adv * dx * sv;
            const lk = this.leak[c];
            b += adv * dx * ref * (res[c] - lk);
            if (lk < 0) ap -= adv * dx * lk; else b += adv * dx * lk * phiOut;
            // leaks in the shell: this cell's air traded for outdoor air
            const vn = this.vent[c];
            if (vn > 0) { ap += adv * dx * vn; b += adv * dx * vn * (isHum && this.humLeak != null ? this.humLeak : isHeat && this.tLeak != null ? this.tLeak : phiOut); }
          }
          if (isHeat) {
            b += (heat[c] + this.solar[c]) * dx;
            const hm = this.massH[c];
            if (hm > 0) {
              // the heat store, solved together with the air cell it is tied to
              const a = this.massC[c] / Dt;
              ap += dx * hm * a / (a + hm);
              b += dx * hm * (a * this.Tm[c] + this.massS[c] + this.massQ[c]) / (a + hm);
            }
            const th = this.topH[c];
            if (th > 0 && !sc) { ap += dx * th; b += dx * th * this.topT[c]; }
            const bh = this.botH[c];
            if (bh > 0 && !sc) { ap += dx * bh; b += dx * bh * this.tFar; }
            const sh = this.sideH[c];
            if (sh > 0 && !sc) { ap += dx * sh; b += dx * sh * this.tout; }
            const uh = this.upH[c];
            if (uh > 0 && !sc) { ap += dx * uh; b += dx * uh * this.upT[c]; }
            const dh = this.dnH[c];
            if (dh > 0 && !sc) { ap += dx * dh; b += dx * dh * this.dnT[c]; }
          }
          else if (rate) b += dx * rate[c];
          if (isHum && this.soakH[c] > 0) {
            // what the room's materials hold, solved together with the air cell they trade vapour with
            const sg = this.soakH[c], s = wSat(this.massH[c] > 0 ? this.Tm[c] : T[c]), a = this.soakC[c] / (AIR.rho * Dt), k = dx * sg * a / (a + sg * s);
            ap += k; b += k * s * this.soak[c];
          }
          if (isHum) {
            // surfaces this air cell touches: condensing or drying, see surfaceMoisture()
            const hm = (FILM_CONV + FILM_PER_SPEED * spd[c]) / AIR.rhoCp, here = phi[c];
            for (let q = 0; q < 4; q++) {
              const sdx = q === 0 ? (i > 0 ? c - 1 : -1) : q === 1 ? (i < nx - 1 ? c + 1 : -1) : q === 2 ? (j > 0 ? c - nx : -1) : (j < ny - 1 ? c + nx : -1);
              if (sdx < 0 || !solid[sdx]) continue;
              const ws = wSat(T[sdx]), r = L.recN, af = q === 0 ? aU[fW] : q === 1 ? aU[fW + 1] : q === 2 ? aV[c] : aV[c + nx];
              if (here > ws) { ap += hm * af; b += hm * af * ws; L.recX[r] = -1; }
              else if (L.avail[sdx] > 0) {
                const could = AIR.rho * hm * (ws - here) * Dt;   // most that could dry off in this step, kg/m2
                if (could >= L.avail[sdx]) { b += L.avail[sdx] / AIR.rho / Dt * af; L.recX[r] = L.avail[sdx]; L.avail[sdx] = 0; }
                else { ap += hm * af; b += hm * af * ws; L.recX[r] = -1; L.avail[sdx] -= could; }
              } else continue;
              L.recA[r] = c; L.recS[r] = sdx; L.recH[r] = hm; L.recW[r] = ws; L.recF[r] = af; L.recN++;
            }
          }
          aW[c] = w; aE[c] = e; aN[c] = nn; aS[c] = ss; aP[c] = ap; bb[c] = b;
        }
      }
    }

    // Solve the long-step equations by sweeping forward and back until nothing changes.
    // Sweeping settles differences between neighbours quickly, but a whole room drifting together
    // (its air traded for outdoor air through leaks, say, while it stays well mixed) only very slowly.
    // So every few sweeps each room is shifted as one block by what its cells still lack in total:
    // one unknown per room. (The 3D solver does the same.) Everything else, the walls and the outdoor
    // air, is left to the sweeps: the outdoor air is held to the weather after the step, not inside
    // these equations, and shifting it and the walls together as a block would warm them both.
    blockCorrect(phi) {
      const { nx, n, roomOf } = this, L = this.lin, { aW, aE, aN, aS, aP, bb } = L, nb = (this.rooms ? this.rooms.length : 0) + 1, out = nb - 1;
      if (!roomOf || nb < 2) return;
      if (!L.M || L.M.length !== nb * nb) { L.M = new Float64Array(nb * nb); L.r = new Float64Array(nb); }
      const M = L.M, r = L.r, blk = (c) => (roomOf[c] >= 0 && roomOf[c] < out ? roomOf[c] : out);
      M.fill(0); r.fill(0);
      for (let c = 0; c < n; c++) {
        if (aP[c] === 0) continue;
        const B = blk(c), row = B * nb;
        let res = bb[c] - aP[c] * phi[c], a;
        M[row + B] += aP[c];
        if ((a = aW[c]) !== 0) { res += a * phi[c - 1]; M[row + blk(c - 1)] -= a; }
        if ((a = aE[c]) !== 0) { res += a * phi[c + 1]; M[row + blk(c + 1)] -= a; }
        if ((a = aN[c]) !== 0) { res += a * phi[c - nx]; M[row + blk(c - nx)] -= a; }
        if ((a = aS[c]) !== 0) { res += a * phi[c + nx]; M[row + blk(c + nx)] -= a; }
        r[B] += res;
      }
      for (let k = 0; k < nb; k++) M[out * nb + k] = 0;       // everything that is not a room stays as it is
      M[out * nb + out] = 1; r[out] = 0;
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
      for (let c = 0; c < n; c++) if (aP[c] !== 0 && roomOf[c] >= 0) phi[c] += r[blk(c)];
    }

    sweep(phi, tol, maxSweeps) {
      const { nx, n } = this, { aW, aE, aN, aS, aP, bb } = this.lin;
      for (let it = 1; it <= maxSweeps; it++) {
        if (it % 6 === 1) this.blockCorrect(phi);
        let worst = 0;
        for (let pass = 0; pass < 2; pass++) {
          for (let k = 0; k < n; k++) {
            const c = pass ? n - 1 - k : k, ap = aP[c];
            if (ap === 0) continue;
            let r = bb[c];
            if (aW[c] !== 0) r += aW[c] * phi[c - 1];
            if (aE[c] !== 0) r += aE[c] * phi[c + 1];
            if (aN[c] !== 0) r += aN[c] * phi[c - nx];
            if (aS[c] !== 0) r += aS[c] * phi[c + nx];
            const v = r / ap, d = v - phi[c];
            if (d > worst) worst = d; else if (-d > worst) worst = -d;
            phi[c] = v;
          }
        }
        if (worst < tol) return it;
      }
      return maxSweeps;
    }

    // After the humidity long step: put the water that left or entered the air onto the surfaces.
    finishMoisture(Dt) {
      const { T, hum, wet, rhoCp, dx } = this, L = this.lin;
      let net = 0;
      for (let r = 0; r < L.recN; r++) {
        const a = L.recA[r], sc = L.recS[r];
        let dm = L.recX[r] >= 0 ? -L.recX[r] : AIR.rho * L.recH[r] * (hum[a] - L.recW[r]) * Dt;   // kg/m2 onto the surface
        if (wet[sc] + dm < 0) dm = -wet[sc];
        wet[sc] += dm;
        T[sc] += dm * (T[sc] < 0 ? L_SUB : L_VAP) / (rhoCp[sc] * dx) * L.recF[r] / this.wz[sc];
        net += dm * L.recF[r];
      }
      this.stats.condense = net / Dt * dx * this.depth;
    }

    // ---- weather: outdoor air, wind, sun ------------------------------------------------
    // The outdoor air is part of a whole atmosphere: it stays close to the weather's
    // temperature and humidity however the building warms it (within a couple of minutes).
    relaxOutdoor(dt) {
      const ro = this.roomOf;
      if (!ro) return;
      const { nf, fluid, T, hum } = this, k = 1 - Math.exp(-dt / 120), tout = this.tFar, wout = this.humOut;
      for (let q = 0; q < nf; q++) {
        const c = fluid[q];
        if (ro[c] !== -2) continue;
        T[c] += (tout - T[c]) * k; hum[c] += (wout - hum[c]) * k;
      }
    }

    // Change the wind speed without rebuilding the solver: only the values on the inflow edges change.
    setInflow(ul, ur, vt, vb) {
      const { nx, ny, bc, u, v, uFix, uFixVal, vFix, vFixVal, solid } = this, NU = nx + 1;
      bc.ul = ul; bc.ur = ur; bc.vt = vt; bc.vb = vb;
      for (let j = 0; j < ny; j++) {
        if (bc.l === BC_INFLOW && !solid[j * nx]) { const f = j * NU; uFixVal[f] = ul; u[f] = ul; }
        if (bc.r === BC_INFLOW && !solid[nx - 1 + j * nx]) { const f = nx + j * NU; uFixVal[f] = ur; u[f] = ur; }
      }
      for (let i = 0; i < nx; i++) {
        if (bc.t === BC_INFLOW && !solid[i]) { vFixVal[i] = vt; v[i] = vt; }
        if (bc.b === BC_INFLOW && !solid[i + (ny - 1) * nx]) { const f = i + ny * nx; vFixVal[f] = vb; v[f] = vb; }
      }
    }

    // Sunlight. Parallel rays cross the picture in direction (dirX, dirY), carrying I watts for
    // every m2 of area that faces them, so a surface at a slant gets less (the cosine law comes
    // from the spacing of the rays). Each ray stops at the first solid it meets:
    //  - a wall or roof absorbs its share (the rest is reflected away) and is warmed by it;
    //  - snow or ice on a roof absorbs a small share at its own surface (see snowStep);
    //  - glass lets part through, and the ray goes on to warm what it lands on inside.
    //    Seen from the side that is the floor or a wall. Seen from above, the light slants down
    //    onto the floor over a reach behind the window (o.reach metres).
    // Roof surfaces also lose heat to a clear sky (skyLoss). Returns the watts absorbed per metre of depth.
    castSun(dirX, dirY, I, o) {
      const { nx, ny, dx, solid, solar, roofSun, trans, absorb, roomOf, kCond, spd, massH, massS } = this, R = this.roof;
      solar.fill(0); roofSun.fill(0); massS.fill(0);
      // Heat absorbed at a surface goes two ways: into the solid through half a cell of it, and off
      // into the air through the surface film. In a good insulator nearly all of it leaves to the air.
      const into = (c, air) => { const g = 2 * kCond[c] / dx; return air < 0 ? 1 : g / (g + FILM_STILL + FILM_PER_SPEED * spd[air]); };
      this.sunNow = { I, dx: dirX, dy: dirY };
      let total = 0;
      if (I > 0) {
        const W = nx * dx, H = ny * dx, sp = dx / 2, ds = dx / 2, half = Math.hypot(W, H) / 2 + dx;
        const px = -dirY, py = dirX, plan = !!(o && o.plan), reach = o && o.reach > 0 ? o.reach : 1;
        const cell = dx * dx;
        for (let off = -half + sp / 2; off < half; off += sp) {
          let x = W / 2 + px * off - dirX * half, y = H / 2 + py * off - dirY * half;
          let power = I * sp, entered = false, inGlass = false, last = -1, p0 = 0;
          for (let t = 0; t < 2 * half; t += ds, x += dirX * ds, y += dirY * ds) {
            const i = Math.floor(x / dx), j = Math.floor(y / dx);
            if (i < 0 || j < 0 || i >= nx || j >= ny) {
              if (!entered) continue;
              // out through the floor of a room (side view): the floor takes it and warms the air on it
              if (j >= ny && last >= 0 && roomOf && roomOf[last] >= 0) { (massH[last] > 0 ? massS : solar)[last] += power / cell; total += power; }
              break;
            }
            entered = true;
            const c = i + j * nx;
            if (solid[c]) {
              if (trans[c] > 0) { if (!inGlass) { power *= trans[c]; inGlass = true; } continue; }
              if (R && R.top[i] >= 0 && R.swe[i] + R.ice[i] > 0 && c >= R.top[i] && c - R.top[i] <= 2 * nx) { roofSun[i] += this.snowAbsorb * power / dx; total += this.snowAbsorb * power; }
              else {
                // (a wall as tall as its room takes that much more of the sun: wz)
                const q = absorb[c] * power / cell * this.wz[c], f = into(c, last);
                solar[c] += q * f;
                if (last >= 0) solar[last] += q * (1 - f);
                total += absorb[c] * power * this.wz[c];
              }
              break;
            }
            inGlass = false; last = c;
            if (plan && roomOf && roomOf[c] >= 0) {
              if (p0 === 0) p0 = power;
              const part = Math.min(power, p0 * ds / reach);
              (massH[c] > 0 ? massS : solar)[c] += part / cell; total += part; power -= part;
              if (power < 1e-9) break;
            }
          }
        }
      }
      // roofs under a clear sky radiate heat away (bare ones here; snow-covered ones in snowStep)
      if (R && this.skyLoss > 0) {
        for (let i = 0; i < nx; i++) {
          const f = R.top[i];
          if (f < 0 || R.swe[i] + R.ice[i] > 0) continue;
          const share = into(f, f - nx);            // the surface cools; the solid and the air above both feel it
          solar[f] -= this.skyLoss / dx * share; solar[f - nx] -= this.skyLoss / dx * (1 - share);
        }
      }
      return total;
    }

    // ---- snow, ice and meltwater on roofs -----------------------------------------
    // Each column of the picture has at most one roof surface (this.roof.top, the solid
    // cell whose top faces the sky). On it lie three layers, each in kg per m2: snow, ice
    // and liquid water. They can be thinner than a grid cell.
    //  - Snow and ice insulate: their resistance is added to that surface (snowR).
    //  - Where the roof under the snow would be above freezing, the snow melts at its base.
    //    While snow or ice and water are together, the surface is at 0 C (pin): the roof
    //    cell and the air above both exchange heat with a 0 C surface, and the net heat that
    //    arrives melts ice (or, if negative, freezes water) at 334 kJ per kg.
    //  - Meltwater runs downhill along the true roof line. Where the roof is below freezing
    //    (an eave past the heated wall) it freezes into ice. Ice raises the surface, so
    //    water behind it pools until it is deep enough to spill over: an ice dam.
    snowStep(dt) {
      const R = this.roof;
      if (!R) return;
      const { nx, dx, T, spd, gV, snowR, pin, pinE, rhoCp } = this;
      const { top, swe, ice, water, lastE, canFreeze, roofShare } = R;
      const rhoS = this.snowDensity, ks = kSnow(rhoS);
      let active = false;
      for (let i = 0; i < nx; i++) {
        const f = top[i];
        canFreeze[i] = 0; roofShare[i] = -1;
        if (f < 0) continue;
        const a = f - nx, Ta = T[a], hh = FILM_STILL + FILM_PER_SPEED * spd[a];
        if (dt > 0) {
          if (this.snowfall > 0) { const m = this.snowfall * dt; swe[i] += m; R.fell += m; }
          if (this.rain > 0) { const m = this.rain * dt; water[i] += m; R.rained += m; }
          // The top of the layer: sunlight it absorbs, less what the cold air and the clear sky take
          // away (or plus what warm air and rain bring). Whatever is left over melts it from above.
          const qTop = hh * Ta + (Ta > 0 ? this.rain * CP_WATER * Ta : 0) + this.roofSun[i] - this.skyLoss;
          if (qTop > 0 && swe[i] + ice[i] > 0) {
            let m = qTop * dt / L_FUS;
            const fs = Math.min(m, swe[i]); swe[i] -= fs; m -= fs;
            const fi = Math.min(m, ice[i]); ice[i] -= fi;
            water[i] += fs + fi; R.melted += fs + fi;
          }
          const E = pinE[f], C = rhoCp[f] * dx;
          pinE[f] = 0; lastE[i] = E;
          if (pin[f]) {
            // this surface sat at 0 C during the step: E is the heat that reached it
            if (E > 0) {
              let m = E / L_FUS;
              const fi = Math.min(m, ice[i]); ice[i] -= fi; m -= fi;
              const fs = Math.min(m, swe[i]); swe[i] -= fs; m -= fs;
              water[i] += fi + fs; R.melted += fi + fs;
              if (m > 0) T[f] += m * L_FUS / C;         // nothing left to melt: the roof keeps that heat
            } else if (E < 0) canFreeze[i] = -E / L_FUS;   // heat already taken from it: that much water can freeze
          } else {
            // No water sat here during the step. If some passes through now, how much of it would
            // freeze? Water at 0 C loses heat up through the snow to cold air and down into a cold
            // roof, and gains it from a warm roof; only a net loss freezes any.
            const roofJ = T[f] < 0 ? Math.min(-T[f] / gV[f] * dt, -T[f] * C) : -T[f] / gV[f] * dt;
            const airJ = -Ta / (1 / hh + snowR[f]) * dt;
            if (roofJ + airJ > 0) {
              canFreeze[i] = (roofJ + airJ) / L_FUS;
              roofShare[i] = Math.max(0, roofJ) / (roofJ + airJ);
            }
          }
        }
        if (swe[i] + ice[i] + water[i] > 0) active = true;
      }
      if (dt > 0 && active) this.routeMeltwater(dt);
      // A sloped roof is drawn as stair-steps. The snow covers the upright face of each step as
      // well as its top; the resistance there is scaled by the slope so that the whole stair
      // passes the heat a smooth slope of the same pitch would.
      const { riserFace, riserCol, slope } = R, snowRU = this.snowRU;
      for (let k = 0; k < riserFace.length; k++) {
        const i = riserCol[k];
        snowRU[riserFace[k]] = (swe[i] / rhoS / ks + ice[i] / RHO_ICE / K_ICE) / Math.max(0.33, Math.min(3, slope[i]));
      }
      // resistance of the layers, and whether each surface is at the melting point
      for (let i = 0; i < nx; i++) {
        const f = top[i];
        if (f < 0) continue;
        if (dt > 0 && roofShare[i] < 0 && canFreeze[i] > 0) T[f] -= canFreeze[i] * L_FUS / (rhoCp[f] * dx);   // no water came to freeze: the roof gives up that heat instead
        if (swe[i] < 1e-9) swe[i] = 0;
        if (ice[i] < 1e-9) ice[i] = 0;
        if (water[i] < 1e-9) water[i] = 0;
        const frozen = swe[i] + ice[i], wet = water[i], a = f - nx;
        const rs = swe[i] / rhoS / ks + ice[i] / RHO_ICE / K_ICE;
        snowR[f] = rs;
        let p = 0;
        if (frozen > 0 || wet > 0) {
          const hh = FILM_STILL + FILM_PER_SPEED * spd[a];
          // the surface temperature if it were simply conducting through the layer
          const tSurf = T[f] - (T[f] - T[a]) * gV[f] / (gV[f] + rs + 1 / hh);
          if (frozen > 0 && wet > 0) p = 1;                                   // ice and water together
          else if (frozen > 0) p = pin[f] ? (lastE[i] > 0 ? 1 : 0) : (tSurf > 0 ? 1 : 0);   // snow on a roof warm enough to melt it
          else p = pin[f] ? (lastE[i] < 0 ? 1 : 0) : (tSurf < 0 ? 1 : 0);     // water on a freezing roof
        }
        pin[f] = p;
      }
    }

    // Meltwater moves to the lower neighbour while its surface is higher. On the way it
    // freezes wherever the roof is cold enough to take its heat. Ice counts toward the
    // height of the surface, so water pools behind an ice dam until it overtops it. Water
    // that reaches the edge of a roof falls off (runoff).
    routeMeltwater(dt) {
      const R = this.roof, { top, y, ice, water, order, canFreeze, roofShare } = R, nx = this.nx;
      const { T, rhoCp, dx } = this;
      // meltwater creeps through the base of the snow at about 2 cm/s
      const mob = Math.min(1, 0.02 * dt / dx), passes = dt > 1 ? 6 : 1;
      for (let pass = 0; pass < passes; pass++) {
        let moved = 0;
        for (let k = 0; k < order.length; k++) {
          const i = order[k];
          if (water[i] <= 0) continue;
          if (canFreeze[i] > 0) {
            const m = Math.min(water[i], canFreeze[i]);
            water[i] -= m; ice[i] += m; canFreeze[i] -= m; R.frozen += m;
            // where the grid has not yet paid for this freezing, the roof cell takes its share of the heat
            if (roofShare[i] >= 0) T[top[i]] += m * roofShare[i] * L_FUS / (rhoCp[top[i]] * dx);
          }
          for (let side = -1; side <= 1; side += 2) {
            const w = water[i];
            if (w <= 0) break;
            const n = i + side, edge = n < 0 || n >= nx || top[n] < 0;
            let d;
            if (edge) d = w * mob;                                           // the edge of the roof: it drips off
            else {
              const zi = -y[i] + ice[i] / RHO_ICE + w / RHO_WATER, zn = -y[n] + ice[n] / RHO_ICE + water[n] / RHO_WATER;
              if (zi <= zn) continue;
              d = Math.min(w * mob, 0.5 * RHO_WATER * (zi - zn));
            }
            water[i] -= d; moved += d;
            if (edge) R.runoff += d; else water[n] += d;
          }
        }
        if (moved < 1e-9) break;
      }
    }

    // Totals for the roof: kg of snow (as water), ice and liquid water lying on it, kg that has
    // run off, the mean snow depth and the thickest ice (m), and the deepest pooled water (m).
    roofTotals() {
      const R = this.roof;
      if (!R) return null;
      const { top, swe, ice, water, y } = R, k = this.dx * this.depth;
      let s = 0, ic = 0, w = 0, n = 0, maxIce = 0, maxIceAt = -1, maxWater = 0;
      for (let i = 0; i < top.length; i++) {
        if (top[i] < 0) continue;
        n++; s += swe[i]; ic += ice[i]; w += water[i];
        if (ice[i] > maxIce) { maxIce = ice[i]; maxIceAt = i; }
        if (water[i] > maxWater) maxWater = water[i];
      }
      return {
        columns: n, snow: s * k, ice: ic * k, water: w * k, runoff: R.runoff * k, melted: R.melted * k, frozen: R.frozen * k,
        fell: R.fell * k, rained: R.rained * k,
        snowDepth: n ? s / n / this.snowDensity : 0, maxIce: maxIce / RHO_ICE, maxIceAt, pooled: maxWater / RHO_WATER,
      };
    }

    // Water in the building, kg: vapour in the air, and water or frost on surfaces.
    totalWater() {
      const { nf, fluid, hum, wet, solid, n, dx, depth, soak, soakC, wz } = this;
      let vap = 0, onSurf = 0, held = 0;
      for (let k = 0; k < nf; k++) vap += hum[fluid[k]] * wz[fluid[k]];
      for (let c = 0; c < n; c++) { if (solid[c]) onSurf += wet[c] * wz[c]; else if (soakC[c] > 0) held += soakC[c] * soak[c]; }
      return { vapour: vap * AIR.rho * dx * dx * depth, surface: onSurf * dx * depth, held: held * dx * dx * depth };
    }

    updateActivity() {
      const { nf, fluid } = this;
      let ms = 0, mc = 0;
      if (!this.hasSmokeSrc) { const a = this.smoke; for (let k = 0; k < nf; k++) { const x = a[fluid[k]]; if (x > ms) ms = x; } }
      if (!this.hasCo2Src) { const a = this.co2; for (let k = 0; k < nf; k++) { const x = a[fluid[k]]; if (x > mc) mc = x; } }
      this.smokeActive = this.hasSmokeSrc || ms > 1e-7;
      this.co2Active = this.hasCo2Src || mc > 1e-4;
    }

    step(dt) {
      if ((this.steps & 31) === 0) this.updateActivity();
      this.advectVelocity(dt);
      this.applyForces(dt);
      this.viscosity(dt);
      this.project(dt);
      this.transport(dt);
      this.snowStep(dt);
      if (this.planRoof) this.planRoof.advance(this, dt);
      this.time += dt;
      this.steps++;
    }

    // --- helpers -------------------------------------------------------------
    // Steady temperature profile inside solids for the current air temperatures.
    relaxSolids(iters) {
      const { nx, ny, T, solid, gU, gV, filmU, filmV, aU, aV } = this;
      const NU = nx + 1, film = (r) => 1 / (1 / FILM_STILL + r);
      for (let it = 0; it < iters; it++) {
        for (let j = 0; j < ny; j++) {
          for (let i = 0; i < nx; i++) {
            const c = i + j * nx;
            if (!solid[c]) continue;
            let sg = 0, st = 0, g;
            if (i > 0) { const f = i + j * NU; g = (filmU[f] ? film(gU[f]) : gU[f]) * aU[f]; sg += g; st += g * T[c - 1]; }
            if (i < nx - 1) { const f = i + 1 + j * NU; g = (filmU[f] ? film(gU[f]) : gU[f]) * aU[f]; sg += g; st += g * T[c + 1]; }
            if (j > 0) { g = (filmV[c] ? film(gV[c]) : gV[c]) * aV[c]; sg += g; st += g * T[c - nx]; }
            if (j < ny - 1) { const f = c + nx; g = (filmV[f] ? film(gV[f]) : gV[f]) * aV[f]; sg += g; st += g * T[c + nx]; }
            if (sg > 0) T[c] = st / sg;
          }
        }
      }
    }

    velAt(xm, ym, out) {
      const x = xm / this.dx, y = ym / this.dx;
      out[0] = this.sampleU(x, y); out[1] = this.sampleV(x, y);
      return out;
    }

    cellAt(xm, ym) {
      const i = Math.floor(xm / this.dx), j = Math.floor(ym / this.dx);
      if (i < 0 || j < 0 || i >= this.nx || j >= this.ny) return -1;
      return i + j * this.nx;
    }

    // Mean air temperature of sealed regions (rooms); all air if there are none.
    meanAirTemp() {
      const { T, nf, fluid } = this;
      let sum = 0, cnt = 0;
      for (const cells of this.closedComps) {
        if (cells.length < 40) continue;
        for (let k = 0; k < cells.length; k++) sum += T[cells[k]];
        cnt += cells.length;
      }
      if (cnt) return { value: sum / cnt, enclosed: true };
      for (let k = 0; k < nf; k++) sum += T[fluid[k]];
      return { value: nf ? sum / nf : this.tout, enclosed: false };
    }

    // Heat content in joules relative to 0 C.
    totalEnergy(airOnly) {
      const { T, rhoCp, solid, n, dx, depth, wz } = this;
      let e = 0;
      for (let c = 0; c < n; c++) if (!airOnly || !solid[c]) e += rhoCp[c] * T[c] * wz[c];
      if (this.hasMass && !airOnly) for (let c = 0; c < n; c++) if (this.massH[c] > 0) e += this.massC[c] * this.Tm[c];
      return e * dx * dx * depth;
    }

    // Heat flowing right now from solid surfaces into the air cells picked by
    // inRoom(cell), in watts. Negative means the air is losing heat to the walls.
    surfaceHeat(inRoom) {
      const { nx, ny, dx, T, gU, gV, filmU, filmV, solid, spd } = this;
      const NU = nx + 1;
      let w = 0;
      for (let j = 0; j < ny; j++) {
        for (let i = 1; i < nx; i++) {
          const f = i + j * NU;
          if (!filmU[f]) continue;
          const c = i + j * nx, a = c - 1, air = solid[a] ? c : a, wall = solid[a] ? a : c;
          if (!inRoom(air)) continue;
          w += (T[wall] - T[air]) / (1 / (FILM_STILL + FILM_PER_SPEED * spd[air]) + gU[f]) * this.aU[f];
        }
      }
      for (let j = 1; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const f = i + j * nx;
          if (!filmV[f]) continue;
          const a = f - nx, air = solid[a] ? f : a, wall = solid[a] ? a : f;
          if (!inRoom(air)) continue;
          w += (T[wall] - T[air]) / (1 / (FILM_STILL + FILM_PER_SPEED * spd[air]) + gV[f]) * this.aV[f];
        }
      }
      return w * dx * this.depth;
    }

    // Kinetic energy of the air, joules.
    kineticEnergy() {
      const { nf, fluid, fluidUL, u, v, nx, dx } = this;
      let e = 0;
      for (let k = 0; k < nf; k++) {
        const c = fluid[k], f = fluidUL[k];
        e += 0.25 * (u[f] * u[f] + u[f + 1] * u[f + 1] + v[c] * v[c] + v[c + nx] * v[c + nx]);
      }
      return e * AIR.rho * dx * dx * this.depth;
    }

    maxDivergenceError() {
      const { nx, dx, nf, fluid, fluidUL, u, v, src } = this;
      let m = 0;
      for (let k = 0; k < nf; k++) {
        const c = fluid[k], f = fluidUL[k];
        const d = Math.abs((u[f + 1] - u[f] + v[c + nx] - v[c]) / dx - src[c]);
        if (d > m) m = d;
      }
      return m;
    }
  }

  return { Sim, AIR, ECON, DCV, enthalpy, GRAV, BC_CLOSED, BC_OPEN, BC_INFLOW, FILM_STILL, FILM_PER_SPEED, FILM_CONV, psy, kSnow, L_FUS, RHO_ICE, RHO_WATER };
});

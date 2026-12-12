// Airflow Lab layout model: walls, openings and devices as plain shapes in metres,
// and the step that turns them into the simulation grid.
// No DOM here: runs in the browser and in Node for the tests.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const AirSim = node ? require('./sim.js') : root.AirSim, AirDucts = node ? require('./ducts.js') : root.AirDucts, AirRoof = node ? require('./roof.js') : root.AirRoof;
  const api = factory(AirSim, AirDucts, AirRoof);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AirScene = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (AirSim, Ducts, Roof) {
  'use strict';
  const { Sim, AIR, BC_CLOSED, BC_OPEN, BC_INFLOW, FILM_STILL, FILM_PER_SPEED, psy } = AirSim;

  const SIM_DT = 0.05;   // s, one simulation step
  const EPS = 1e-6;      // m, keeps cells that sit exactly on a shape's edge out, every time
  const FT = 0.3048, IN = 0.0254;
  // Two drawing grids. Every designed size is a whole number of "units" (one normal cell):
  // 10 cm on the metre grid, 4 in on the feet grid. Both use the same 128 x 80 cells, so a
  // layout keeps its cells when it changes grid (a 3 m wall becomes a 10 ft wall).
  const GRID_UNIT = { m: 0.1, ft: 0.1016 };
  const r4 = (v) => Math.round(v * 1e4) / 1e4;

  // Wall constructions, with typical handbook values.
  //  - built-up walls ("rsi"): a whole-wall thermal resistance in m2.K/W, framing included
  //    and surface air films left out, that does not depend on how thick the wall is
  //    drawn; "cap" is the heat the wall stores per m2 of wall, J/m2.K.
  //  - solid materials ("k"): conductivity W/m.K, density kg/m3, specific heat J/kg.K;
  //    a thicker wall insulates more.
  const MATERIALS = {
    insulated: { label: '2×6 studs, R-19 batts', rsi: 2.8, cap: 3.6e4, color: '#465363' },
    stud2x4: { label: '2×4 studs, R-13 batts', rsi: 2.0, cap: 3.2e4, color: '#56606c' },
    studEmpty: { label: 'Stud wall, no insulation', rsi: 0.65, cap: 2.6e4, color: '#74685a' },
    drywall: { label: 'Interior partition (drywall)', rsi: 0.32, cap: 2.0e4, color: '#6a7482' },
    sip: { label: 'Insulated panel (SIP), R-24', rsi: 3.8, cap: 2.2e4, color: '#3d5a52' },
    icf: { label: 'Insulated concrete form, R-22', rsi: 3.9, cap: 3.0e5, color: '#54617a' },
    roof38: { label: 'Roof or ceiling, R-38', rsi: 6.3, cap: 2.6e4, color: '#4b4763', sun: 0.85 },
    roofDeck: { label: 'Roof deck and shingles', rsi: 0.2, cap: 1.6e4, color: '#5c5047', sun: 0.9 },
    brick: { label: 'Solid brick', k: 0.72, rho: 1920, cp: 790, color: '#8a5644', sun: 0.7 },
    concrete: { label: 'Poured concrete', k: 1.4, rho: 2240, cp: 880, color: '#7b8088' },
    block: { label: 'Concrete block', k: 0.8, rho: 1300, cp: 880, color: '#8b8a80' },
    wood: { label: 'Solid wood (log, timber)', k: 0.12, rho: 510, cp: 1380, color: '#9a7446' },
    metal: { label: 'Sheet metal (bare duct)', rsi: 0.002, cap: 2400, color: '#a7b1bd', sun: 0.35 },
  };
  Object.keys(MATERIALS).forEach((k, i) => { MATERIALS[k].tag = i + 1; });
  const TAG_WINDOW = Object.keys(MATERIALS).length + 1, TAG_DOOR = TAG_WINDOW + 1, TAG_VENT = TAG_DOOR + 1;
  const TAGS = ['Air'].concat(Object.keys(MATERIALS).map((k) => MATERIALS[k].label), ['Window', 'Door', 'Vent']);
  // Openings in a wall: window, door, or a louvred vent (attic, soffit, ridge, crawl space).
  // (a 'gap' is a doorway, archway or pass-through with nothing in it: always open, with a door's size until its heights are set)
  const OPENING_LABEL = { window: 'Window', door: 'Door', vent: 'Vent', gap: 'Opening' };
  // A dock door is a door (kind 'door') with `dock` set: 9 ft wide and 10 ft high to begin with, an insulated
  // sectional door that rolls up (about R-4 as it hangs, with its tracks and seals), drawn dashed, with no swing.
  const DOCK = { c: 1.4, rhoCp: 1.5e5, z1: 3.048 };
  const openingLabel = (o) => (o.kind === 'door' && o.dock ? 'Dock door' : OPENING_LABEL[o.kind] || 'Window');
  // the tools that put an opening in a wall, and the kind each makes
  const OPENING_TOOLS = { window: 'window', door: 'door', vent: 'vent', gap: 'gap', dock: 'door' };
  // Heat stored by floors, ceilings and furnishings, J per m2 of floor per K (the usual
  // building-energy classes). The picture does not draw these, so each room air cell is tied
  // to a store of this size. 'none' leaves the rooms as bare air.
  const MASS = {
    none: { label: 'Nothing (bare air)', c: 0 },
    light: { label: 'Light: wood frame, carpet', c: 80e3 },
    medium: { label: 'Medium: wood floors, plaster', c: 165e3 },
    heavy: { label: 'Heavy: concrete, tile, masonry', c: 260e3 },
  };
  // How much surface that store shows the room's air. Each m2 of it trades heat with the air through a
  // still-air film, which holds a room's air close to what is in the room: when the heating stops the air
  // sags a degree or two at once and then follows the building down slowly. The surface is the room's own:
  // its floor, its ceiling and its walls as drawn (their length round the room times the ceiling height),
  // and the furnishings standing on the floor, taken as one more floor's worth (the one figure here that is
  // not measured off the drawing). A small room has more wall for its floor than a large one, and is held tighter.
  const STORE_AREA = { floor: 2, ceiling: 1 };          // m2 for every m2 of floor: floor + furnishings; ceiling. The walls come from the drawing.
  // The same things hold water vapour: wood, plaster, fabric and paper take it up when the air turns damp
  // and give it back when it dries, which is why a room's humidity moves over hours and days and not
  // minutes. For every m2 of floor: `cap` kg of water for each unit of relative humidity (0.6 is 6 g for
  // every 1 %RH, about fifteen times what the room's own air holds; building-energy programs use ten to
  // twenty-five), traded with the air at `g` kg of air a second, which fills about half of the store in
  // eight hours (about 1.3 g per m2 of surface and %RH, the measured "moisture buffer value" of such things).
  const SOAK = { cap: 0.6, g: 1.0e-3 };
  // Thermal resistance of a wall of this material and thickness, m2.K/W, without air films.
  const wallRsi = (mat, t) => { const m = MATERIALS[mat] || MATERIALS.insulated; return m.rsi != null ? m.rsi : t / m.k; };
  // A wall whose R-value has been typed keeps it in `r` (m2.K/W: the whole wall, framing and all, without its air
  // films), whatever it is built from and however thick it is drawn; what it is built from still says how much
  // heat it stores and how it looks. TYPED holds the range of each figure that can be typed.
  const TYPED = { r: [0.05, 17.6], u: [0.5, 5.8], shgc: [0.05, 0.9], ceilingR: [0.1, 17.6], height: [1.8, 20], floorR: [0.1, 17.6] };
  const typed = (k, v) => (v !== null && v !== '' && Number.isFinite(+v) && +v > 0 ? Math.max(TYPED[k][0], Math.min(TYPED[k][1], +v)) : null);
  // (a wall built up from layers, `layers`, goes by them: see layersR)
  const wallR = (w) => (w.layers ? layersR(w.layers).r : w.r > 0 ? w.r : wallRsi(w.mat, w.t));
  // the heat a wall stores for each m2 of it, J/m2.K
  const wallCap = (w) => { if (w.layers) return layersR(w.layers).cap; const m = MATERIALS[w.mat] || MATERIALS.insulated; return m.rsi != null ? m.cap : m.rho * m.cp * w.t; };
  // Conductance of a closed window without its surface films, W/m2.K, and the share of sunlight it lets through
  // (from whole-window U-factors of about 5.8, 2.8, 1.7 and 1.0 W/m2.K).
  const GLAZING = {
    single: { label: 'Single pane', c: 55, sun: 0.85 },
    double: { label: 'Double pane', c: 4.9, sun: 0.7 },
    lowe: { label: 'Double pane, low-e', c: 2.3, sun: 0.4 },
    triple: { label: 'Triple pane', c: 1.2, sun: 0.5 },
  };
  // A window by the figures on its label: the U-factor (`u`, W/m2.K: the whole window, frame and all, with the air
  // films of the rating, still air indoors and a wind of 5.5 m/s outdoors) and the solar heat gain coefficient
  // (`shgc`, the share of the sun on it that ends up indoors). Each is used when it has been typed; the kind of
  // glass gives the rest. glassOf gives what the sums need: the conductance without the films, and the share of sun.
  const LABEL_FILMS = 1 / FILM_STILL + 1 / (FILM_STILL + FILM_PER_SPEED * 5.5);      // m2.K/W
  const labelU = (c) => 1 / (1 / c + LABEL_FILMS);
  const glassOf = (o) => { const g = GLAZING[o.glazing] || GLAZING.double; return { c: o.u > 0 ? 1 / (1 / o.u - LABEL_FILMS) : g.c, sun: o.shgc > 0 ? o.shgc : g.sun }; };
  const DOOR = { c: 3.0, rhoCp: 3.0e5 };
  // A door by its kind (`door` on the opening; without it a hinged door is solid wood and a dock door an insulated
  // one, as before). c: its conductance shut, W/m2.K, without the air films (from the handbooks' whole-door
  // U-factors: solid wood about 0.36 BTU/h.ft2.F, an insulated steel or fiberglass door about 0.21, a hollow-core
  // door about 0.47, glass doors as the same glass in a window, bare sheet steel little more than its two air
  // films). sun: the share of the sun on a glass door that ends up indoors. over: a door that rolls up overhead
  // (`dock` on the opening); the kinds of the two sorts do not mix.
  const DOORS = {
    wood: { label: 'Solid wood', c: DOOR.c, rhoCp: DOOR.rhoCp },
    steel: { label: 'Insulated steel or fiberglass', c: 1.45, rhoCp: 1.2e5 },
    hollow: { label: 'Hollow core (an inside door)', c: 4.4, rhoCp: 1.0e5 },
    glass: { label: 'Glass, double pane', c: GLAZING.double.c, rhoCp: 1.0e5, sun: 0.6 },
    glassLowe: { label: 'Glass, double pane, low-e', c: GLAZING.lowe.c, rhoCp: 1.0e5, sun: 0.35 },
    over: { label: 'Insulated sections', c: DOCK.c, rhoCp: DOCK.rhoCp, over: true },
    overBare: { label: 'Bare steel, not insulated', c: 55, rhoCp: 0.6e5, over: true },
    overGlass: { label: 'Glass in aluminium frames', c: GLAZING.double.c, rhoCp: 1.0e5, sun: 0.6, over: true },
  };
  const doorOf = (o) => { const d = o && own(DOORS, o.door) ? DOORS[o.door] : null; return d && !d.over === !o.dock ? d : o && o.dock ? DOORS.over : DOORS.wood; };
  // what a shut window, door or vent passes: { c: W/m2.K without the films, sun: the share of the sun on it that
  // ends up indoors, rhoCp }
  const shutOf = (o) => (o.kind === 'door' ? { c: doorOf(o).c, sun: doorOf(o).sun || 0, rhoCp: doorOf(o).rhoCp } : o.kind === 'vent' ? { c: GLAZING.single.c, sun: 0, rhoCp: 1.0e5 } : { c: glassOf(o).c, sun: glassOf(o).sun, rhoCp: 1.0e5 });

  // A wall, a ceiling or a roof built up layer by layer. Each layer is { m: a key of LAYER_MATS, t: its thickness
  // in metres, fr: a key of FRAMING where the layer lies between framing }, listed from the outside in (a
  // ceiling: from the top down).
  //  - a material with `k` (W/m.K), `rho` (kg/m3) and `cp` (J/kg.K) insulates and stores heat by its thickness;
  //    one with `rsi` (m2.K/W) and `cap` (J/m2.K) is what it is at any thickness (a siding, an air space, a membrane)
  //  - `t` is the thickness a new layer of it begins with; `fill` says it can lie between framing; `look` is the
  //    wall material (MATERIALS) a wall with this layer outermost is drawn as
  // (handbook figures: batts R-3.7 an inch, blown cellulose R-3.6, closed-cell foam R-6, EPS R-3.9, XPS R-5,
  //  polyiso R-5.7, softwood R-1.25, an air space about R-1)
  const LAYER_MATS = {
    vinyl: { label: 'Vinyl or aluminium siding', rsi: 0.11, cap: 4.0e3, t: 0.012, look: 'insulated' },
    woodSiding: { label: 'Wood or fiber-cement siding', k: 0.14, rho: 700, cp: 1300, t: 0.0159, look: 'insulated' },
    stucco: { label: 'Stucco', k: 0.72, rho: 1860, cp: 840, t: 0.0222, look: 'insulated' },
    brick: { label: 'Brick', k: MATERIALS.brick.k, rho: MATERIALS.brick.rho, cp: MATERIALS.brick.cp, t: 0.0921, look: 'brick' },
    metalSkin: { label: 'Metal panel, sheet or deck', rsi: 0.001, cap: 3.5e3, t: 0.001, look: 'metal' },
    membrane: { label: 'Roofing: membrane or shingles', rsi: 0.06, cap: 1.2e4, t: 0.006, look: 'roofDeck' },
    air: { label: 'Air space', rsi: 0.17, cap: 0, t: 0.0191, fill: true },
    osb: { label: 'Plywood, OSB or boards', k: 0.115, rho: 550, cp: 1300, t: 0.0111 },
    batt: { label: 'Batts: fiberglass or mineral wool', k: 0.0389, rho: 14, cp: 840, t: 0.1397, fill: true },
    cellulose: { label: 'Blown cellulose or fiberglass', k: 0.040, rho: 45, cp: 1380, t: 0.2667, fill: true },
    sprayOpen: { label: 'Spray foam, open cell', k: 0.038, rho: 8, cp: 1500, t: 0.1397, fill: true },
    sprayClosed: { label: 'Spray foam, closed cell', k: 0.024, rho: 32, cp: 1500, t: 0.0508, fill: true },
    eps: { label: 'Foam board, white (EPS)', k: 0.037, rho: 20, cp: 1300, t: 0.0508, fill: true },
    xps: { label: 'Foam board, pink or blue (XPS)', k: 0.029, rho: 30, cp: 1300, t: 0.0508, fill: true },
    polyiso: { label: 'Foam board, foil faced (polyiso)', k: 0.025, rho: 32, cp: 1400, t: 0.0508, fill: true },
    mineralBoard: { label: 'Mineral wool board', k: 0.035, rho: 120, cp: 840, t: 0.0508, fill: true },
    concrete: { label: 'Poured concrete', k: MATERIALS.concrete.k, rho: MATERIALS.concrete.rho, cp: MATERIALS.concrete.cp, t: 0.2032, look: 'concrete' },
    block: { label: 'Concrete block', k: MATERIALS.block.k, rho: MATERIALS.block.rho, cp: MATERIALS.block.cp, t: 0.2032, look: 'block' },
    wood: { label: 'Solid wood (timber, log, CLT)', k: MATERIALS.wood.k, rho: MATERIALS.wood.rho, cp: MATERIALS.wood.cp, t: 0.1397, look: 'wood' },
    drywall: { label: 'Drywall', k: 0.16, rho: 800, cp: 1090, t: 0.0127 },
    plaster: { label: 'Plaster on lath', k: 0.5, rho: 1400, cp: 840, t: 0.0191 },
  };
  // Framing that an insulating layer lies between. Wood: `share` of the wall's face is wood (studs, plates and
  // headers: a quarter at 16 in apart, 22% at 24 in; ceiling joists and trusses a tenth and 7%), and the heat
  // takes both ways side by side, each through the whole build-up and its air films (the parallel-path sum of
  // the handbooks). Steel studs carry far more: the layer is worth what ASHRAE 90.1 lists for it (R-13 batts
  // between steel studs 16 in apart are worth R-6.0, R-19 are worth R-7.1; at 24 in, R-7.2 and R-8.6), which is
  // the filling side by side with a path of `rs` m2.K/W, to within 3%.
  const FRAMING = {
    studs16: { label: 'Between wood studs, 16 in (400 mm) apart', share: 0.25, wall: true },
    studs24: { label: 'Between wood studs, 24 in (600 mm) apart', share: 0.22, wall: true },
    steel16: { label: 'Between steel studs, 16 in (400 mm) apart', rs: 11 * 0.1761, wall: true },
    steel24: { label: 'Between steel studs, 24 in (600 mm) apart', rs: 16.5 * 0.1761, wall: true },
    joists16: { label: 'Between wood joists or rafters, 16 in (400 mm) apart', share: 0.10 },
    joists24: { label: 'Between wood joists or trusses, 24 in (600 mm) apart', share: 0.07 },
  };
  const FRAME_WOOD = { k: 0.115, rho: 510, cp: 1380 };
  const LAYERS_MOST = 8, LAYER_T = [0.001, 1];
  const cleanLayers = (list) => {
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const l of list) {
      if (out.length >= LAYERS_MOST || !l || typeof l !== 'object' || !own(LAYER_MATS, l.m)) continue;
      const m = LAYER_MATS[l.m], t = Number(l.t), o = { m: l.m, t: r4(Number.isFinite(t) && t > 0 ? Math.max(LAYER_T[0], Math.min(LAYER_T[1], t)) : m.t) };
      if (m.fill && own(FRAMING, l.fr)) o.fr = l.fr;
      out.push(o);
    }
    return out.length ? out : null;
  };
  // What one layer is by itself: { r: m2.K/W, cap: J/m2.K, t: m } (between framing: the filling alone)
  const layerOf = (l) => { const m = LAYER_MATS[l.m] || LAYER_MATS.drywall, t = l.t > 0 ? l.t : m.t; return m.rsi != null ? { r: m.rsi, cap: m.cap, t } : { r: t / m.k, cap: m.rho * m.cp * t, t }; };
  // The whole build-up: { r: its R-value, framing and all, without the air films (m2.K/W); cap: the heat it stores
  // (J/m2.K); t: how thick it is (m); parts: for each layer { r: what it is worth in the build-up's sum (between
  // wood framing: the filling alone), t } }.
  function layersR(layers) {
    let series = 0, cap = 0, t = 0;
    const wood = [], parts = [];
    for (const l of layers || []) {
      const x = layerOf(l), f = own(FRAMING, l.fr) && (LAYER_MATS[l.m] || {}).fill ? FRAMING[l.fr] : null;
      t += x.t;
      if (f && f.rs) { const r = 1 / (1 / x.r + 1 / f.rs); series += r; cap += x.cap; parts.push({ r, t: x.t }); }
      else if (f) { wood.push({ share: f.share, fill: x.r, wood: x.t / FRAME_WOOD.k }); cap += (1 - f.share) * x.cap + f.share * FRAME_WOOD.rho * FRAME_WOOD.cp * x.t; parts.push({ r: x.r, t: x.t }); }
      else { series += x.r; cap += x.cap; parts.push({ r: x.r, t: x.t }); }
    }
    // every way through the wood-framed layers (filling or wood in each), side by side
    let u = 0;
    for (let mask = 0; mask < (1 << wood.length); mask++) {
      let share = 1, r = LABEL_FILMS + series;
      wood.forEach((w, i) => { const viaWood = (mask >> i) & 1; share *= viaWood ? w.share : 1 - w.share; r += viaWood ? w.wood : w.fill; });
      u += share / r;
    }
    // (with no wood framing the layers simply add up)
    return { r: Math.max(0.002, Math.min(TYPED.r[1], wood.length ? 1 / u - LABEL_FILMS : series)), cap, t, parts };
  }
  // The layers a wall of a material from the list is usually built up from: where "Layers I choose" begins.
  function layersFor(mat, t) {
    const L = (m, th, fr) => (fr ? { m, t: th, fr } : { m, t: th });
    const th = t > 0 ? t : 0.2;
    const sets = {
      insulated: [L('vinyl', 0.012), L('osb', 0.0111), L('batt', 0.1397, 'studs16'), L('drywall', 0.0127)],
      stud2x4: [L('vinyl', 0.012), L('osb', 0.0111), L('batt', 0.0889, 'studs16'), L('drywall', 0.0127)],
      studEmpty: [L('woodSiding', 0.0159), L('osb', 0.0191), L('air', 0.0889, 'studs16'), L('plaster', 0.0191)],
      drywall: [L('drywall', 0.0127), L('air', 0.0889, 'studs16'), L('drywall', 0.0127)],
      sip: [L('osb', 0.0111), L('eps', 0.1397), L('osb', 0.0111)],
      icf: [L('stucco', 0.0222), L('eps', 0.0635), L('concrete', 0.1524), L('eps', 0.0635), L('drywall', 0.0127)],
      roof38: [L('membrane', 0.006), L('osb', 0.0159), L('cellulose', 0.2667, 'joists24'), L('drywall', 0.0127)],
      roofDeck: [L('membrane', 0.006), L('osb', 0.0159)],
      brick: [L('brick', th)], concrete: [L('concrete', th)], block: [L('block', th)], wood: [L('wood', th)],
      metal: [L('metalSkin', 0.001)],
    };
    return cleanLayers(sets[mat] || sets.insulated);
  }
  // ... and a ceiling of a kind from the list (insulation blown over the joists buries them: the part above them is whole)
  function ceilingLayersFor(kind, r) {
    const sets = {
      r38: [{ m: 'cellulose', t: 0.1778 }, { m: 'cellulose', t: 0.0889, fr: 'joists24' }, { m: 'drywall', t: 0.0127 }],
      r19: [{ m: 'batt', t: 0.1397, fr: 'joists24' }, { m: 'drywall', t: 0.0127 }],
      bare: [{ m: 'air', t: 0.0889, fr: 'joists24' }, { m: 'drywall', t: 0.0127 }],
    };
    if (kind === 'set' && r > 0) return cleanLayers([{ m: 'cellulose', t: Math.max(0.02, Math.min(1, (r - 0.08) * LAYER_MATS.cellulose.k)) }, { m: 'drywall', t: 0.0127 }]);
    return cleanLayers(sets[kind] || sets.r38);
  }
  // the wall material a build-up is drawn as: by its outermost layer that has a look
  const layersLook = (layers) => { for (const l of layers || []) { const m = LAYER_MATS[l.m]; if (m && m.look) return m.look; } return 'insulated'; };
  const gridOf =(s) => (s.grid === 'ft' ? 'ft' : 'm');
  const unitOf = (s) => GRID_UNIT[gridOf(s)];
  const isFine = (s) => s.dx < unitOf(s) * 0.75;
  // The field a layout is drawn on: 128 by 80 units (12.8 by 8 m, or 42 ft 8 in by 26 ft 8 in), or the large
  // one, twice that each way (25.6 by 16 m, or 85 ft 4 in by 53 ft 4 in), for a whole house or a shop.
  const FIELD = { normal: [128, 80], large: [256, 160] };
  const isLarge = (s) => s.nx * s.dx > 129 * unitOf(s);
  // Bigger cells, for big buildings: the large field's 256 by 160 cells, each 2, 3 or 6 drawing units across
  // (8 in, 1 ft, 2 ft; or 20, 30, 60 cm), so the field is up to 512 ft by 320 ft (153.6 by 96 m). Everything
  // drawn keeps its real size (a wall its thickness, a door its width, a unit its outline); the grid takes
  // each thing as the whole cells nearest to it, and never as none (see rasterHalf, rasterLine, rasterize).
  // Floor plans only.
  const FIELDS = [
    { key: 'normal', n: FIELD.normal, k: 1 }, { key: 'large', n: FIELD.large, k: 1 },
    { key: 'x2', n: FIELD.large, k: 2 }, { key: 'x3', n: FIELD.large, k: 3 }, { key: 'x6', n: FIELD.large, k: 6 },
  ];
  const COARSE = 0.15;                                   // m: a cell bigger than this is one of the big ones
  const isCoarse = (s) => s.dx > COARSE;
  const fieldOf = (s) => { const k = Math.round(s.dx / unitOf(s)); return k >= 2 ? (k >= 5 ? 'x6' : k === 3 ? 'x3' : 'x2') : isLarge(s) ? 'large' : 'normal'; };
  const fieldSize = (s, key) => { const f = FIELDS.find((x) => x.key === key) || FIELDS[0], u = unitOf(s); return [r4(f.n[0] * f.k * u), r4(f.n[1] * f.k * u)]; };
  // The step things are placed and sized by: a cell, but never more than one drawing unit (4 in or 10 cm).
  const editStep = (s) => Math.min(s.dx, unitOf(s));
  // Steps the editor snaps to: the small step (Alt), and a coarse step (half a metre, or a foot). On the big
  // cells the coarse step is one cell, and points land in the middle of a cell (`off`), so a wall drawn
  // there is the cell it runs through and a room is a whole number of cells.
  const snapSteps = (s) => (isCoarse(s) ? { fine: unitOf(s), coarse: s.dx, off: r4(s.dx / 2) } : { fine: s.dx, coarse: gridOf(s) === 'ft' ? FT : r4(5 * s.dx), off: 0 });
  const wallThicknesses = (s) => { const u = unitOf(s); return [r4(u), r4(2 * u), r4(3 * u)]; };
  // (a ceiling fan seen from the side is a thin, wide thing; seen from above, a disc)
  const deviceSize = (s, kind) => { const u = unitOf(s), def = DEVICES[kind]; return { w: r4((kind === 'ceilfan' && s.mode === 'section' ? 2 : def.w) * u), h: r4(def.h * u) }; };
  // 1.2 m / 4 ft window, 1 m / 3 ft door
  const openingDefault = (s, kind) => r4((kind === 'dock' ? 27 : kind === 'door' || kind === 'gap' ? (gridOf(s) === 'ft' ? 9 : 10) : kind === 'vent' ? 4 : 12) * unitOf(s));
  const nearest = (list, v, dflt) => { let best = list[dflt], bd = Infinity; for (const x of list) { const d = Math.abs(x - v); if (d < bd) { bd = d; best = x; } } return best; };

  // w is the size along the device's direction (angle), h the size across it, both in grid units.
  const DEVICES = {
    heater: { label: 'Heater', color: '#ff7a45', w: 2, h: 8, fields: ['power', 'tstat'], defaults: { power: 1500, tstat: false, setpoint: 21.111 }, what: 'Adds heat to the air around it.' },
    cooler: { label: 'Portable air conditioner', short: 'Portable AC', key: 'C', color: '#4fb3ff', w: 2, h: 8, fields: ['cooling', 'tstat'], defaults: { power: -1758, tstat: false, setpoint: 23.889 }, what: 'A room air conditioner on a stand. It takes heat out of the air around it and sends that heat outdoors.' },
    fan: { label: 'Fan', key: 'F', color: '#c3ccd8', w: 2, h: 6, fields: ['speed', 'cfm'], directional: true, defaults: { speed: 3.048 }, what: 'Pushes air the way its arrow points.' },
    supply: { label: 'Supply vent', key: 'S', color: '#5fd4c4', w: 2, h: 6, fields: ['flow', 'temp', 'rh', 'throw'], directional: true, defaults: { flow: 0.09439, temp: 12.778, speed: 1.524, rh: 50 }, what: 'Blows fresh air into the room at a set temperature.' },
    exhaust: { label: 'Wall exhaust fan', key: 'X', color: '#c78bff', w: 2, h: 6, fields: ['exflow'], defaults: { flow: -0.09439 }, what: 'A fan that pulls air out of the room. Set in an outside wall it blows outdoors. Outdoor air has to come in elsewhere to replace it: by an open window or vent, or through the cracks of a building that leaks. With no way in, it moves nothing.' },
    smoke: { label: 'Smoke source', key: 'M', color: '#a9b1bb', w: 4, h: 4, fields: ['smoke', 'power', 'moist'], defaults: { smoke: 0.2, power: 500, moist: 0 }, what: 'Gives off smoke and some heat, like a stove or a fire.' },
    person: { label: 'Person', key: 'P', color: '#ffd166', w: 4, h: 6, fields: ['power', 'co2', 'moist'], defaults: { power: 75, co2: 0.0052, moist: 1.4e-5 }, what: 'Gives off body heat, moisture and CO₂.' },
    rack: { label: 'Server rack', key: 'K', color: '#8d97ff', w: 10, h: 6, fields: ['power', 'speed', 'cfm'], directional: true, defaults: { power: 2000, speed: 1.524 }, what: 'Gives off heat and blows air through itself the way its arrow points.' },
    heatpump: { label: 'Heat pump', key: 'U', color: '#35c9a5', w: 2, h: 8, fields: ['capacity', 'setpoint', 'mode', 'thru', 'jet'], directional: true, thermostat: true, defaults: { capacity: 3517, setpoint: 21.111, mode: 'auto', thru: 0.18878, jet: 3.556 }, what: 'Ductless heat pump head. Heats or cools the air it blows out to hold its room at the set temperature.' },
    ahu: { label: 'Air handler', key: 'A', color: '#4aa3df', w: 6, h: 12, fields: ['capacity', 'setpoint', 'mode', 'thru', 'jet', 'oa'], directional: true, thermostat: true, defaults: { capacity: 10551, setpoint: 21.111, mode: 'auto', thru: 0.56634, jet: 4.064, fan: 100, filter: 'm8', sense: -1, oa: 0 }, what: 'Blower and coil. Pulls air in at the back, heats or cools it, and blows it out the front to hold the set temperature. Run ducts from its front to supply registers and from its back to return grilles, or leave it bare to work on the room it stands in.' },
    register: { label: 'Register', key: 'Y', color: '#7fd0c2', w: 2, h: 4, fields: [], directional: true, defaults: {}, what: 'The end of a duct. On the supply side of an air handler it blows air into the room the way its arrow points; on the return side it draws room air back to the unit.' },
    baseboard: { label: 'Electric baseboard', color: '#f2a35e', w: 2, h: 14, fields: ['power', 'tstat'], defaults: { power: 1000, tstat: true, setpoint: 21.111 }, what: 'An electric baseboard heater along the foot of a wall, on its own thermostat. About 250 W for every foot of length.' },
    radiant: { label: 'Heated floor', color: '#e58a4a', w: 20, h: 20, fields: ['capacity', 'setpoint'], thermostat: true, store: true, defaults: { capacity: 2000, setpoint: 21.111, mode: 'heat' }, what: 'Tubing or cable in the floor. It warms the floor, and the floor warms the room, slowly and evenly. Set its size with Depth and Width.' },
    stove: { label: 'Wood stove', color: '#3a3f47', w: 6, h: 6, fields: ['power', 'exflow'], defaults: { power: 4000, flow: -0.01416 }, what: 'Gives off a lot of heat and sends room air up its chimney, which pulls outdoor air into the house to replace it.' },
    ceilfan: { label: 'Ceiling fan', color: '#d9c9a8', w: 12, h: 12, fields: ['speed'], directional: true, defaults: { speed: 1.0 }, what: 'Pushes air down from the ceiling and so stirs warm air back to the floor. It needs air that can move up and down: 3D air in a floor plan, or a side view (turn it to point down).' },
    dehum: { label: 'Dehumidifier', color: '#7fa6c9', w: 4, h: 6, fields: ['hset', 'water'], directional: true, humid: 'dry', defaults: { hset: 50, water: 2.74e-4, speed: 0.6 }, what: 'Takes water out of the air while the room is damper than its setting. The heat of that water, and its own electricity, warm the room.' },
    humid: { label: 'Humidifier', color: '#cfe6f2', w: 4, h: 4, fields: ['hset', 'water'], directional: true, humid: 'wet', defaults: { hset: 40, water: 2.6e-4, speed: 0.5 }, what: 'Evaporates water into the air while the room is drier than its setting. Evaporating it cools the air a little.' },
    appliance: { label: 'Appliance', color: '#e3e8ee', w: 6, h: 6, fields: ['power'], defaults: { power: 150 }, what: 'Anything that gives off steady heat: a refrigerator, a television, a computer, lights.' },
    well: { label: 'Stairs or open well', short: 'Stairs', color: '#8fa0b5', w: 10, h: 30, fields: [], passive: true, well: true, defaults: {}, what: 'A hole in the floor of this storey, down to the storey below: a stairwell, or a well left open between two storeys. Air passes through it: in the cold, the building draws outdoor air in low down, sends it up the stairs and lets it out high up, and warm air from below trades places with colder air above. Set its size with Depth and Width. Switched off, it is shut (a door at the stairs, a hatch).' },
    riser: { label: 'Duct riser', short: 'Riser', color: '#9db4c9', w: 3, h: 3, fields: [], passive: true, riser: true, defaults: {}, what: 'A duct through the floor of this storey, down to the storey below. Draw a duct to it on this storey, and a duct to the same spot on the storey below: the two are then one duct, so one air handler can serve registers upstairs and down. Switched off, it is blocked.' },
    sensor: { label: 'Sensor', key: 'T', color: '#f0efec', w: 2, h: 2, fields: [], passive: true, defaults: {}, what: 'Measures the air where it sits. Its readings are charted over time.' },
    vav: { label: 'VAV box', color: '#7fb6d9', w: 6, h: 6, big: true, fields: ['qmax', 'qmin', 'coolto', 'heatto', 'reheat'], defaults: { qmax: 0.18878, qmin: 30, coolTo: 23.8889, heatTo: 21.1111, reheat: 0 }, what: 'A box on a supply duct with its own thermostat, for one room or zone. It lets through more of the air handler\'s cool air as its rooms warm up, down to a least amount when they need none, and a reheat coil in it can warm that air when the rooms get cold. Put it on the duct that feeds the zone\'s registers. The air handler then holds its supply air at a set temperature and its blower slows as the boxes close.' },
  };
  const MAX_SENSORS = 8;
  // What a sensor's temperature is. 'air': the air where it sits, at once (a fast bare probe). 'room': what a real
  // room sensor on a wall or a shelf shows. Such a sensor is warmed and cooled about as much by the surfaces it
  // sees as by the air around it (the usual figure for still room air: half and half), and its own body takes
  // minutes to follow: so a room whose air jumps several degrees each time a heat pump starts shows a swing a
  // third as big on it, a few minutes late. The surfaces are the room's heat store (its mean temperature).
  const SENSOR_READS = { air: 'The air itself, at once', room: 'Like a room sensor: air and surfaces, minutes behind' };
  const SENSOR_ROOM = { air: 0.5, tau: 300 };      // the air's share of the reading; seconds its body takes to follow
  // the next reading of a room sensor that showed `prev` (null: none yet), dt seconds on, in air at `air` with surfaces at `surf`
  function sensorFollow(prev, air, surf, dt) {
    const target = surf == null || surf !== surf ? air : SENSOR_ROOM.air * air + (1 - SENSOR_ROOM.air) * surf;
    return prev == null || prev !== prev ? target : prev + (target - prev) * (1 - Math.exp(-Math.max(0, dt) / SENSOR_ROOM.tau));
  }
  // the mean temperature of the surfaces (the heat store) of the room that cell c is in; null where the room stores nothing
  function roomSurfaceT(sim, c) {
    const r = c >= 0 && sim.roomOf ? sim.roomOf[c] : -1, cells = r >= 0 && sim.rooms ? sim.rooms[r] : null;
    if (!cells || !sim.massH || !sim.Tm) return null;
    let s = 0, n = 0;
    for (let k = 0; k < cells.length; k++) { const q = cells[k]; if (sim.massH[q] > 0) { s += sim.Tm[q]; n++; } }
    return n ? s / n : null;
  }

  // Everyday things by name. Each is one of the kinds above with its own size, settings, height and
  // looks: a bath fan is an exhaust in the ceiling, a range hood an exhaust over the range, a shower a
  // source of steam. A thing placed from one of these keeps the plain kind (the physics goes by that)
  // and carries its name in `as`; the tool, the label, the picture and the height go by the name.
  const NAMED = {
    // heating
    radiator: { base: 'heater', key: 'H', label: 'Radiator', w: 2, h: 8, defaults: { power: 1500, tstat: true }, what: 'A hot-water or steam radiator on a thermostat. The air it warms rises, which is why radiators stand under windows. The boiler and its pipes are not drawn.' },
    spaceheater: { base: 'heater', label: 'Space heater', w: 2, h: 4, defaults: { power: 1500, tstat: false }, what: 'A portable electric heater: 1,500 W on high.' },
    hwbaseboard: { base: 'baseboard', label: 'Hot-water baseboard', w: 2, h: 18, defaults: { power: 1000, tstat: true }, what: 'A hot-water (hydronic) baseboard: fin tube along the foot of a wall, fed by a boiler. About 550 BTU/h for every foot of length. The boiler and its pipes are not drawn.' },
    fireplace: { base: 'stove', label: 'Fireplace', w: 4, h: 12, defaults: { power: 2500, flow: -0.118 }, what: 'An open fireplace. It warms the room some and sends a lot of room air up the chimney, which pulls outdoor air into the house.' },
    // cooling
    windowac: { base: 'cooler', label: 'Window air conditioner', short: 'Window AC', w: 4, h: 6, defaults: { power: -2345, tstat: true }, what: 'A window air conditioner, 8,000 BTU/h, set in a wall or window. Its heat goes outdoors.' },
    // fans and vents
    bathfan: { base: 'exhaust', label: 'Bath fan', color: '#b9a6ef', w: 4, h: 4, defaults: { flow: -0.03776 }, what: 'A ceiling exhaust fan, as in a bathroom: 80 CFM out through a duct to outdoors. Outdoor air comes in elsewhere to replace it.' },
    windowfan: { base: 'fan', like: 'wallfan', label: 'Window fan', w: 4, h: 6, fields: ['thru'], through: true, defaults: { thru: 0.2832, speed: 0 }, what: 'A fan in a window or an outside wall: 600 CFM. Pointing into the room it brings outdoor air in; turned round it blows room air out. The same amount of air leaves or comes in somewhere else.' },
    wallfan: { base: 'fan', label: 'Through-wall fan', w: 4, h: 4, fields: ['thru'], through: true, defaults: { thru: 0.0708, speed: 0 }, what: 'A fan set through a wall between two rooms: 150 CFM from the room behind it into the room it points at. The air needs a way back: an open door, or a Vent in the same wall.' },
    housefan: { base: 'exhaust', like: 'bathfan', label: 'Whole-house fan', color: '#b9a6ef', w: 8, h: 8, defaults: { flow: -0.9439 }, what: 'A big fan in the ceiling that pulls house air up and out: 2,000 CFM. Open windows let outdoor air in to replace it. For cool evenings.' },
    hood: { base: 'exhaust', label: 'Range hood', color: '#aeb7c0', w: 6, h: 8, defaults: { flow: -0.1416 }, what: 'A kitchen exhaust hood: 300 CFM to outdoors. Put it over a Range to catch its heat, steam and smoke.' },
    // water in the air
    shower: { base: 'smoke', label: 'Shower', color: '#9fd0ea', w: 8, h: 8, defaults: { smoke: 0, power: 600, moist: 4e-4 }, what: 'A hot shower running: a lot of steam and some heat. A bath fan carries the steam out, given a way for house air to come in (an open door).' },
    // in the room
    range: { base: 'smoke', label: 'Range', w: 6, h: 8, defaults: { smoke: 0.02, power: 1500, moist: 2e-4 }, what: 'A kitchen range with something cooking: heat, steam and a little smoke.' },
    fridge: { base: 'appliance', label: 'Refrigerator', w: 8, h: 8, defaults: { power: 150 }, what: 'A refrigerator: the heat it takes out of the food, and its own electricity, end up in the room.' },
    dryer: { base: 'stove', label: 'Clothes dryer', color: '#e3e8ee', w: 6, h: 6, defaults: { power: 500, flow: -0.0708 }, what: 'A vented clothes dryer. It warms the room a little and blows 150 CFM of room air outdoors, which outdoor air replaces.' },
    tv: { base: 'appliance', label: 'Television', color: '#3a414b', w: 2, h: 12, defaults: { power: 120 }, what: 'A television: its electricity ends up as heat in the room.' },
    computer: { base: 'appliance', label: 'Computer', color: '#b08a5a', w: 6, h: 12, defaults: { power: 200 }, what: 'A desk with a computer and screen: about 200 W of heat.' },
    light: { base: 'appliance', label: 'Ceiling light', color: '#fff1c9', w: 4, h: 4, defaults: { power: 60 }, what: 'A ceiling light: its electricity ends up as heat in the room.' },
    washer: { base: 'appliance', like: 'dryer', label: 'Washing machine', w: 6, h: 6, defaults: { power: 250 }, what: 'A washing machine running: its electricity ends up as heat in the room.' },
    dishwasher: { base: 'smoke', like: 'appliance', label: 'Dishwasher', color: '#dfe4e9', w: 6, h: 6, defaults: { smoke: 0, power: 400, moist: 1e-4 }, what: 'A dishwasher running: heat and some steam.' },
    waterheater: { base: 'appliance', label: 'Water heater', w: 6, h: 6, defaults: { power: 120 }, what: 'A tank water heater: the heat its tank and pipes lose to the room.' },
    // shops, stores and warehouses (big: their sliders reach commercial sizes)
    rtu: { base: 'ahu', label: 'Rooftop unit', color: '#8fa3b8', w: 15, h: 21, big: true, defaults: { capacity: 35168.5, thru: 1.88779, oa: 15, econ: true }, what: 'A packaged unit on the roof: 10 tons (120,000 BTU/h) and 4,000 CFM to begin with. It heats and cools as a heat pump, brings in outdoor air, and with its economizer cools with outdoor air when that is cool enough. Run ducts from its front to supply registers and from its back to return grilles: the outdoor air comes in once it has a duct.' },
    makeupair: { base: 'supply', label: 'Make-up air unit', color: '#6fc3d8', w: 4, h: 12, big: true, fuels: true, defaults: { flow: 1.41584, temp: 18.3333, speed: 2.54 }, what: 'Brings in outdoor air to replace what exhaust fans and hoods take out: 3,000 CFM to begin with, warmed to its set temperature when outdoors is colder (it does not cool or dry the air). Without it a big exhaust fan pulls its air in through doors and cracks, or moves little.' },
    unitheater: { base: 'rack', label: 'Unit heater', color: '#e0864f', w: 4, h: 6, big: true, fuels: true, fields: ['heatout', 'tstat', 'cfm'], defaults: { power: 17584.3, speed: 2.54, tstat: true, setpoint: 15.5556 }, what: 'A heater with a fan, hung under the roof of a shop or a warehouse: 60,000 BTU/h on a thermostat, blowing the way its arrow points. It burns natural gas to begin with (four fifths of the gas\'s heat reaches the room, the rest goes up its flue), or it can be electric.' },
    roofexhaust: { base: 'exhaust', like: 'bathfan', label: 'Roof exhaust fan', color: '#b9a6ef', w: 9, h: 9, big: true, defaults: { flow: -2.35974 }, what: 'A fan on the roof that pulls air out of the space below: 5,000 CFM. As much outdoor air has to come in: through a make-up air unit, open doors, or the cracks of the building.' },
    bigfan: { base: 'ceilfan', label: 'Big ceiling fan', w: 48, h: 48, defaults: { speed: 1.2 }, what: 'A slow fan 16 ft across under a high roof. It pushes the warm air that gathers up there back down to the floor. It needs air that can move up and down: 3D air in a floor plan.' },
    // plants and laboratories
    process: { base: 'smoke', like: 'appliance', label: 'Machine or process', color: '#c9a36b', w: 12, h: 18, big: true, fields: ['heatout', 'moist', 'smoke'], defaults: { smoke: 0, power: 10000, moist: 0 }, what: 'A machine, an oven, a row of motors: anything in a plant that gives off steady heat, 34,000 BTU/h (10 kW) to begin with, and steam or smoke if you set them. Nearly all the electricity a machine draws ends up as heat in the room.' },
    processcool: { base: 'cooler', label: 'Process cooling unit', color: '#58b0e6', w: 9, h: 18, big: true, defaults: { power: -35168.5, tstat: true, setpoint: 23.889 }, what: 'A cooling unit for a room full of machines or computers: 10 tons (120,000 BTU/h) on its own thermostat. The heat it takes out of the room goes outdoors.' },
    fumehood: { base: 'exhaust', like: 'hood', label: 'Fume hood', color: '#b7c2cc', w: 9, h: 18, big: true, fields: ['facev', 'sash'], defaults: { flow: -0.5506, sash: 100 }, what: 'A laboratory fume hood, 6 ft wide. It pulls room air in at its open front at a set speed (100 ft a minute is usual) and sends it outdoors: about 1,170 CFM with the sash fully up, less as the sash comes down. As much outdoor air has to come in.' },
    dustcollector: { base: 'exhaust', label: 'Dust collector', color: '#9aa7b5', w: 12, h: 12, big: true, fields: ['exflow', 'catch', 'motor'], defaults: { flow: -0.9439, back: true, catch: 99, power: 3700 }, what: 'Pulls dusty or smoky air through its filters: 2,000 CFM. The cleaned air goes back into the room (no outdoor air is needed, and its motor\'s heat stays indoors), or outdoors, and then as much outdoor air has to come in. Smoke stands for the dust.' },
    aircurtain: { base: 'appliance', label: 'Air curtain', color: '#8fd0e8', w: 3, h: 9, big: true, fields: ['stops', 'power'], defaults: { power: 500, stops: 70 }, what: 'A fan over a doorway that blows a sheet of air down across it. While the door stands open it stops a good part of the air that would pass (70% is a usual figure): put it on the wall over a door, a dock door or an opening, as wide as the door. Its motor\'s electricity ends up as heat indoors.' },
  };
  for (const id of Object.keys(NAMED)) {
    const v = NAMED[id], b = DEVICES[v.base];
    DEVICES[id] = Object.assign({}, b, v, { key: v.key, short: v.short, like: v.like, through: !!v.through, defaults: Object.assign({}, b.defaults, v.defaults) });
  }
  DEVICES.smoke.what = 'Gives off smoke and some heat: a candle, a fire, a test of where the air goes.';
  DEVICES.appliance.label = 'Other heat source';
  // The name a thing goes by (for its label, picture, height and the way it is placed), its definition
  // under that name, and the plain kind behind a name.
  const lookOf = (d) => (typeof d === 'string' ? d : d.as && DEVICES[d.as] ? d.as : d.kind);
  const defOf = (d) => DEVICES[lookOf(d)];
  const baseOf = (kind) => (DEVICES[kind] && DEVICES[kind].base) || kind;
  // Things that go on the ceiling.
  const ON_CEILING = { ceilfan: 1, bathfan: 1, housefan: 1, light: 1, register: 1, rtu: 1, roofexhaust: 1, bigfan: 1, unitheater: 1 };
  // Natural gas. A vented burner (a unit heater, the furnace of an air handler or rooftop unit) sends about a fifth
  // of the gas's heat up its flue: 80% reaches the air. A make-up air unit burns it in the air stream itself
  // (direct-fired): all the heat that can be felt stays in the air, 92% of the gas's full heat (the rest is in the
  // steam the flame makes), and so do the flame's steam and CO2: for every joule of gas (methane, 55.5 MJ/kg),
  // 2.25 kg of water and 2.74 kg of CO2 (1.8 kg/m3) for each kg burned. therm: the joules in a therm.
  const GAS = { eff: 0.8, direct: 0.92, therm: 105.5056e6, water: 2.25 / 55.5e6, co2: 2.74 / 55.5e6 / 1.8 };
  // Does this thing burn gas for its heat? (A thing with a choice of fuel burns gas unless set to electricity; an
  // air handler or rooftop unit heats as a heat pump unless set to a gas furnace.)
  const burnsGas = (d) => { const def = DEVICES[lookOf(d)]; return def && def.fuels ? d.fuel !== 'elec' : d.kind === 'ahu' && d.heatBy === 'gas'; };
  // The gas a make-up air unit burns to warm q m3/s of outdoor air from tout to its setting, W of gas.
  const makeupGas = (q, temp, tout) => AIR.rhoCp * Math.max(0, q) * Math.max(0, temp - tout) / GAS.direct;
  // The gas a thing is burning now, W (0 for anything that burns none). u: its thermostat unit, when it has one;
  // sim: for a make-up air unit, the weather and how much of its set air it really moves.
  function gasUse(d, u, sim) {
    if (!d.on || !burnsGas(d)) return 0;
    if (lookOf(d) === 'makeupair') { const f = sim && sim.flowFac ? sim.flowFac.get(d.id) : null; return makeupGas((d.flow || 0) * (f == null ? 1 : f), d.temp == null ? 18 : d.temp, sim ? sim.tout : 0); }
    return Math.max(0, u ? u.out : d.tstat ? 0 : d.power || 0) / GAS.eff;
  }
  // A fume hood's open front, m2: its width less the frame, by 28 in of sash height, by how far the sash is up.
  const hoodArea = (d) => Math.max(0.3, d.h - 0.3048) * 0.7112 * Math.max(10, Math.min(100, d.sash == null ? 100 : d.sash)) / 100;
  // An air curtain over a doorway: the share of the doorway that still passes air while the door stands open
  // (1: all of it). A curtain that stops 70% leaves the doorway passing what a door 30% as wide would. It counts
  // for the part of the door's width it covers; it has to be on the door's wall (within 0.6 m of it) and switched on.
  function openShare(scene, o) {
    const w = scene.walls.find((x) => x.id === o.wall);
    if (!w) return 1;
    let best = 0;
    for (const d of scene.devices) {
      if (d.as !== 'aircurtain' || d.on === false) continue;
      const pr = projectOnWall(w, d.x, d.y);
      if (Math.abs(pr.perp) > rasterHalf(w.t, scene.dx) + 0.6) continue;
      const cover = Math.min(pr.sRaw + d.h / 2, o.pos + o.w / 2) - Math.max(pr.sRaw - d.h / 2, o.pos - o.w / 2);
      if (cover > 0) best = Math.max(best, Math.max(0, Math.min(90, d.stops == null ? 70 : d.stops)) / 100 * Math.min(1, cover / o.w));
    }
    return 1 - best;
  }
  // The opening an air curtain at this spot would hang over, if any (for the editor's magnet and the panel).
  function curtainDoor(scene, d) {
    let best = null, bd = Infinity;
    for (const o of scene.openings) {
      if (o.kind !== 'door' && o.kind !== 'gap') continue;
      const w = scene.walls.find((x) => x.id === o.wall);
      if (!w) continue;
      const pr = projectOnWall(w, d.x, d.y);
      if (Math.abs(pr.perp) > rasterHalf(w.t, scene.dx) + 0.6 || Math.abs(pr.sRaw - o.pos) > o.w / 2 + d.h / 2) continue;
      if (Math.abs(pr.sRaw - o.pos) < bd) { bd = Math.abs(pr.sRaw - o.pos); best = o; }
    }
    return best;
  }
  // A fan set through a wall has its own hole. For the air it is an open vent of the fan's size, where
  // the fan is, through the wall it sits in. (Switched off, it is still a hole: air can drift through.)
  // (depth: the ceiling height the solver works with, when it is not the layout's own; or a function that gives it for a device)
  function throughOpenings(scene, depth) {
    const out = [];
    for (const d of scene.devices) {
      const def = defOf(d);
      if (!def || !def.through) continue;
      let best = null, bd = Infinity;
      for (const w of scene.walls) {
        const pr = projectOnWall(w, d.x, d.y);
        if (pr.d < rasterHalf(w.t, scene.dx) + 1e-6 && pr.d < bd && pr.sRaw > 0 && pr.sRaw < pr.L) { bd = pr.d; best = { w, s: pr.sRaw }; }
      }
      if (!best) continue;                    // standing free: just a fan
      const sp = deviceSpan(d, depth == null ? scene.depth : typeof depth === 'function' ? depth(d) : depth);
      out.push({ id: -d.id, wall: best.w.id, pos: best.s, w: d.h, kind: 'vent', open: true, z0: sp[0], z1: sp[1], glazing: 'double', through: true });
    }
    return out;
  }
  // How a thing likes to be placed: the magnet the editor uses, in every view.
  //   'on'  flat against a wall, facing the room: a heat pump head, a baseboard heater
  //   'in'  set into a wall, facing the room: a supply or exhaust grille
  //   'by'  usually stood against a wall, so it clicks to one that is close: a radiator, a range
  const MOUNT = { heatpump: 'on', baseboard: 'on', hwbaseboard: 'on', fireplace: 'on', hood: 'on', supply: 'in', exhaust: 'in', windowac: 'in', windowfan: 'in', wallfan: 'in', washer: 'by', dishwasher: 'by',
    makeupair: 'in', aircurtain: 'over', fumehood: 'by', processcool: 'by', dustcollector: 'by', heater: 'by', radiator: 'by', spaceheater: 'by', cooler: 'by', smoke: 'by', range: 'by', appliance: 'by', fridge: 'by', dryer: 'by', tv: 'by', computer: 'by', waterheater: 'by', shower: 'by' };
  // Where a thing of this kind would sit against the wall nearest (x, y): its centre and the way it
  // faces, which is away from the wall on the side the point is on. null when no wall is close
  // enough or the spot is a doorway. isRoom(x, y) says which side is indoors, for a point on the
  // wall itself; size is the thing's own { w, h } when it is not the usual one.
  function mountAt(scene, kind, x, y, isRoom, size) {
    const how = MOUNT[kind];
    if (!how) return null;
    const sz = size || deviceSize(scene, kind), dx = scene.dx, reach = how === 'by' ? 0.45 : 0.9, over = how === 'over';
    let best = null, bd = Infinity;
    for (const w of scene.walls) {
      const pr = projectOnWall(w, x, y), half = rasterHalf(w.t, dx);
      if (pr.L < sz.h + 2 * dx) continue;                               // too short a wall to carry it
      if (pr.sRaw < -reach || pr.sRaw > pr.L + reach) continue;
      const off = Math.max(0, Math.abs(pr.perp) - half);
      if (off > reach || off >= bd) continue;
      bd = off; best = { w, pr, half };
    }
    if (!best) return null;
    const { w, pr, half } = best, L = pr.L, ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L;
    // along the wall: a whole number of cells from its start, clear of the corners
    const lo = sz.h / 2 + half, hi = L - lo;
    const st = editStep(scene);
    let s = hi > lo ? Math.max(lo, Math.min(hi, Math.round(pr.sRaw / st) * st)) : L / 2, overDoor = null;
    if (over) {
      // an air curtain goes over a doorway: the nearest door or opening in this wall, and its middle
      let door = null, dd = Infinity;
      for (const o of scene.openings) if (o.wall === w.id && (o.kind === 'door' || o.kind === 'gap') && Math.abs(o.pos - pr.sRaw) < Math.min(dd, o.w / 2 + 0.9)) { dd = Math.abs(o.pos - pr.sRaw); door = o; }
      if (!door) return null;
      s = door.pos; overDoor = door;
    }
    for (const o of over ? [] : scene.openings) {
      // a doorway is no place for anything; a grille cannot go where a window is, but a window unit can
      if (o.wall !== w.id || (o.kind !== 'door' && o.kind !== 'gap' && (how !== 'in' || kind === 'windowac' || kind === 'windowfan'))) continue;
      if (s - sz.h / 2 < o.pos + o.w / 2 && s + sz.h / 2 > o.pos - o.w / 2) return null;
    }
    // which side: the one the point is on; for a point on the wall itself, the indoor side
    let sg = pr.perp >= 0 ? 1 : -1;
    if (Math.abs(pr.perp) < half + 1e-6 && isRoom) {
      const cx = w.x1 + ux * s, cy = w.y1 + uy * s, off = half + 1.5 * dx;
      const a = isRoom(cx + uy * off, cy - ux * off), b = isRoom(cx - uy * off, cy + ux * off);
      if (a !== b) sg = a ? 1 : -1;
    }
    const nx = sg * uy, ny = -sg * ux, out = how === 'in' ? 0 : half + sz.w / 2;
    let angle = Math.atan2(ny, nx) * 180 / Math.PI;
    angle = Math.round((((angle % 360) + 360) % 360) * 100) / 100;
    if (angle >= 360) angle = 0;
    // (over a door: as wide as the door, its bottom just above the door's top, as far as the ceiling lets it)
    const top = overDoor ? openingSpan(overDoor, scene.depth)[1] : 0;
    return { x: r4(w.x1 + ux * s + nx * out), y: r4(w.y1 + uy * s + ny * out), angle, wall: w, how, over: overDoor ? { h: overDoor.w, z: Math.max(0, Math.min(top + 0.02, scene.depth - 0.32)) } : null };
  }

  function newScene(mode) {
    return {
      version: 1, name: 'Untitled', note: '', mode: mode || 'plan',
      grid: 'm', dx: 0.1, nx: 128, ny: 80, depth: 2.5,
      env: { tout: 5, tinit: 20, wind: 0, windFrom: 'W', rhOut: 60, rhIn: 40, snowStart: 0, snowfall: 0, rain: 0, sun: 0, sunAngle: 60, sunFrom: 'S', sunHeight: 35, clearSky: false, mass: 'medium', ceiling: 'r38', leak: 'none', floor: 'none', ground: 'dry', tground: 10, weather: { mode: 'steady', startHour: 8, swing: 5 } },
      walls: [], openings: [], devices: [], ducts: [], seq: 1,
      // names given to rooms: each is a point with a name, and names the room it lies in
      roomTags: [],
      // the roof over a building drawn from above (roof.js): shape, pitch (rise in 12), which way the ridge runs, eaves, attic vents
      roof: Object.assign({}, Roof.DEFAULTS),
    };
  }
  const sceneW = (s) => s.nx * s.dx, sceneH = (s) => s.ny * s.dx;
  // The name a room has been given ('' if none). sim is the flat solver object: it knows which cells are which room.
  function roomName(scene, sim, r) {
    for (const t of scene.roomTags || []) { const c = sim.cellAt(t.x, t.y); if (c >= 0 && sim.roomOf[c] === r && t.name) return t.name; }
    return '';
  }
  // What a room is used for, when it has a use of its own (null when it goes by the building's): { kind, people,
  // lights, plugs }. kind is a key of the loads report's uses; the three figures are null for the usual ones of
  // that use (people for each 1000 sq ft, lights and plugs in W per sq ft). loads.js checks the values.
  function roomUse(scene, sim, r) {
    for (const t of scene.roomTags || []) { const c = sim.cellAt(t.x, t.y); if (c >= 0 && sim.roomOf[c] === r && t.use) return t.use; }
    return null;
  }
  const cleanRoomUse = (u) => {
    if (!u || typeof u !== 'object' || typeof u.kind !== 'string' || !/^[a-z]{1,12}$/.test(u.kind)) return null;
    const n = (v, hi) => (v !== null && v !== '' && Number.isFinite(+v) ? Math.max(0, Math.min(hi, +v)) : null);
    return { kind: u.kind, people: n(u.people, 500), lights: n(u.lights, 20), plugs: n(u.plugs, 50) };
  };
  // A room's own ceiling and floor, where it has them (null where it goes by the building's, under Conditions):
  // { ceiling, ceilingR, ceilingLayers, floor, floorR, height }. ceiling is a key of CEILINGS (with 'set', ceilingR is the
  // R-value typed, m2.K/W; with 'layers', ceilingLayers is its build-up), floor a key of FLOORS (floorR: its R-value where
  // one is typed), height the room's own ceiling height in metres; any may be missing. They are kept on the
  // room's tag, beside its name and its use.
  const own = (table, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(table, k);
  const cleanRoomShell = (o) => {
    if (!o || typeof o !== 'object') return null;
    const out = {};
    if (own(CEILINGS, o.ceiling)) {
      out.ceiling = o.ceiling;
      if (o.ceiling === 'set') out.ceilingR = typed('ceilingR', o.ceilingR) || CEILINGS.set.rsi;
      if (o.ceiling === 'layers') out.ceilingLayers = cleanLayers(o.ceilingLayers) || ceilingLayersFor('r38');
    }
    if (own(FLOORS, o.floor)) { out.floor = o.floor; if (FLOORS[o.floor].rsi != null && typed('floorR', o.floorR)) out.floorR = typed('floorR', o.floorR); }
    const h = typed('height', o.height);
    if (h) out.height = h;
    return out.ceiling || out.floor || out.height ? out : null;
  };
  function roomShell(scene, sim, r) {
    const out = {};
    for (const t of scene.roomTags || []) {
      if (!t.ceiling && !t.floor && !t.height) continue;
      const c = sim.cellAt(t.x, t.y);
      if (!(c >= 0 && sim.roomOf[c] === r)) continue;
      if (!out.ceiling && own(CEILINGS, t.ceiling)) { out.ceiling = t.ceiling; if (t.ceiling === 'set') out.ceilingR = t.ceilingR > 0 ? t.ceilingR : CEILINGS.set.rsi; if (t.ceiling === 'layers') out.ceilingLayers = cleanLayers(t.ceilingLayers) || ceilingLayersFor('r38'); }
      if (!out.floor && own(FLOORS, t.floor)) { out.floor = t.floor; if (FLOORS[t.floor].rsi != null && t.floorR > 0) out.floorR = t.floorR; }
      if (!out.height && t.height > 0) out.height = t.height;
    }
    return out.ceiling || out.floor || out.height ? out : null;
  }
  // The ceiling and the floor of every room of a floor plan at once, for the solvers and the sums: ceil[r] is the
  // R-value of the ceiling over room r (m2.K/W; Infinity: a heated room above), floor[r] what is under it (an entry
  // of FLOORS), high[r] its ceiling height (m), each the room's own or the building's; ownCeil, ownFloor and ownHigh
  // count the rooms that have their own.
  function roomShells(scene, sim) {
    const n = sim.rooms ? sim.rooms.length : 0, env = scene.env || {};
    // (an upper storey stands on the storey below: what is under the building is under the lowest one that stands on
    //  the ground. A basement's floor lies on the ground itself: basementShell.)
    const upper = storeyNow(scene) > groundStorey(scene) || isBasement(scene);
    const ceil = new Array(n).fill(ceilingRsi(env)), floor = new Array(n).fill(upper ? FLOORS.none : floorOf(env)), hasC = new Uint8Array(n), hasF = new Uint8Array(n);
    const high = new Array(n).fill(scene.depth), hasH = new Uint8Array(n);
    for (const t of scene.roomTags || []) {
      if (!t.ceiling && !t.floor && !t.height) continue;
      const c = sim.cellAt(t.x, t.y), r = c >= 0 ? sim.roomOf[c] : -1;
      if (!(r >= 0 && r < n)) continue;
      if (!hasC[r] && own(CEILINGS, t.ceiling)) { hasC[r] = 1; ceil[r] = ceilingRsi(t); }
      if (!hasF[r] && !upper && own(FLOORS, t.floor)) { hasF[r] = 1; floor[r] = floorOf(t); }
      if (!hasH[r] && scene.mode === 'plan' && t.height > 0) { hasH[r] = 1; high[r] = t.height; }
    }
    // over a basement: a room that stands mostly over it has the basement under its floor, and nothing else
    if (!upper && hasBasement(scene) && sim.under && sim.under.length === sim.n) {
      for (let r = 0; r < n; r++) { const cells = sim.rooms[r]; let u = 0; for (let k = 0; k < cells.length; k++) if (sim.under[cells[k]]) u++; if (2 * u > cells.length) { floor[r] = FLOORS.none; hasF[r] = 0; } }
    }
    return { ceil, floor, high, ownCeil: hasC.reduce((a, v) => a + v, 0), ownFloor: hasF.reduce((a, v) => a + v, 0), ownHigh: hasH.reduce((a, v) => a + v, 0) };
  }
  // The air that comes up through the floor of a building whose rooms stand over different things: each room counts
  // by its floor area. floors: an entry of FLOORS for each room; areas: each room's floor area (any unit).
  // -> { air: the share of the leak air that comes up through the floor, share: how far toward outdoors the space
  // under it sits }, or null where none comes up. (With one kind of floor these are that floor's own figures.)
  function floorAir(floors, areas) {
    if (new Set(floors).size <= 1) { const f = floors[0]; return f && f.air ? { air: f.air, share: f.share } : null; }
    let all = 0, air = 0, cold = 0;
    floors.forEach((f, r) => { all += areas[r]; if (f.air) { air += areas[r] * f.air; cold += areas[r] * f.air * f.share; } });
    return air > 0 && all > 0 ? { air: air / all, share: cold / air } : null;
  }
  // Give room r a use of its own (or take it away with null): it is kept with the room's name, on the same tag.
  function setRoomUse(scene, sim, r, use) { return tagRoom(scene, sim, r, { use: cleanRoomUse(use) }); }
  // Give room r a name (or take it away with ''): the tag goes on the cell of the room nearest its middle.
  function nameRoom(scene, sim, r, name) { return tagRoom(scene, sim, r, { name }); }
  // Give room r a ceiling, a floor or a ceiling height of its own: { ceiling, ceilingR, floor, height } (a missing one goes by the building's; null: all do).
  function setRoomShell(scene, sim, r, shell) { return tagRoom(scene, sim, r, { shell: cleanRoomShell(shell) }); }
  function tagRoom(scene, sim, r, change) {
    const cells = sim.rooms && sim.rooms[r];
    if (!cells || !cells.length) return false;
    const now = Object.assign({ name: roomName(scene, sim, r), use: roomUse(scene, sim, r), shell: roomShell(scene, sim, r) }, change);
    const use = now.use, shell = now.shell;
    let name = now.name;
    scene.roomTags = (scene.roomTags || []).filter((t) => { const c = sim.cellAt(t.x, t.y); return !(c >= 0 && sim.roomOf[c] === r); });
    name = String(name || '').trim().slice(0, 24);
    if (!name && !use && !shell) return true;
    const { nx, dx } = sim;
    let mx = 0, my = 0;
    for (let k = 0; k < cells.length; k++) { mx += cells[k] % nx; my += (cells[k] / nx) | 0; }
    mx /= cells.length; my /= cells.length;
    let best = cells[0], bd = Infinity;
    for (let k = 0; k < cells.length; k++) { const i = cells[k] % nx, j = (cells[k] / nx) | 0, d = (i - mx) * (i - mx) + (j - my) * (j - my); if (d < bd) { bd = d; best = cells[k]; } }
    const tag = { x: r4((best % nx + 0.5) * dx), y: r4((((best / nx) | 0) + 0.5) * dx), name };
    if (use) tag.use = use;
    if (shell) Object.assign(tag, shell);
    scene.roomTags.push(tag);
    return true;
  }

  // --- more than one storey ------------------------------------------------------
  // A building of several storeys is several plans on the same grid, one above the other: scene.storeys, from the
  // bottom up, and scene.storey, the one shown. The plan of the storey shown is the scene's own (walls, openings,
  // devices, ducts, roomTags, depth, seq), exactly as in a building of one storey, and its place in the list holds
  // only its name; the others keep their plan there. The weather, the conditions, the roof, the design days and the
  // cut belong to the building. A layout of one storey has no list at all, and nothing here touches it.
  //   - A ceiling with a storey above it and a floor with a storey below it lose nothing to outdoors: heat passes
  //     through that floor between the air of the two storeys (BETWEENS, slabHeat). The part of a storey that
  //     nothing covers has the roof and the ceiling's insulation; a floor that sticks out over outdoor air is
  //     FLOOR_OVER. What is under the floor (Conditions) is under the lowest storey only.
  //   - Every storey's air runs (storeySims, stepStoreys): the one shown by the caller's own solver, the others as
  //     flat air beside it.
  //   - The air leaks go by how many storeys the building has (leakFlow), each storey's cracks by its own volume.
  const STOREYS_MOST = 8, FLOOR_T = 0.3048;      // (FLOOR_T: the floor between two storeys, 1 ft: a storey's floor is that far above the ceiling below)
  const PLAN_KEYS = ['depth', 'walls', 'openings', 'devices', 'ducts', 'roomTags', 'seq'];
  const FLOOR_OVER = { label: 'A floor over outdoor air (R-19)', short: 'Over outdoor air', rsi: 3.3, share: 1, over: true };
  // The floor between two storeys (env.between, for every such floor of the building): what it is built of, from the
  // top down, which gives its R-value the way a ceiling's layers do (layersR), or an R-value that is typed
  // (env.betweenR, m2.K/W: the floor and the ceiling under it, without their air films). Heat passes through it
  // between the air of the room above and the air of the room below, with a film of still air on each face.
  const BETWEENS = {
    framed: { label: 'Wood joists, a subfloor and a drywall ceiling', layers: [{ m: 'osb', t: 0.0191 }, { m: 'air', t: 0.235, fr: 'joists16' }, { m: 'drywall', t: 0.0127 }] },
    batts: { label: 'Wood joists filled with batts (for sound or heat)', layers: [{ m: 'osb', t: 0.0191 }, { m: 'batt', t: 0.235, fr: 'joists16' }, { m: 'drywall', t: 0.0127 }] },
    concrete: { label: 'A concrete slab, 6 in (150 mm)', layers: [{ m: 'concrete', t: 0.1524 }] },
    set: { label: 'An R-value I type' },
  };
  const betweenKey = (env) => (env && own(BETWEENS, env.between) ? env.between : 'framed');
  const betweenRsi = (env) => { const k = betweenKey(env); return k === 'set' ? typed('floorR', env.betweenR) || layersR(BETWEENS.framed.layers).r : layersR(BETWEENS[k].layers).r; };
  const betweenU = (env) => 1 / (betweenRsi(env) + 2 / FILM_STILL);      // W/m2.K, air to air
  // --- a basement: the lowest storey, in the ground ------------------------------------
  // scene.basement = { out, floorR }: the lowest storey of a building of several is a basement. out: how far its walls
  // stand out of the ground, m; floorR: the insulation under its slab, m2.K/W (missing: a bare slab). Its walls and
  // its floor lose their heat to the ground by the handbook's sums (ASHRAE Handbook of Fundamentals, heat loss below
  // grade, after Latta and Boileau): heat leaves a point of the wall z under the ground along a quarter circle of
  // soil up to the surface, pi z / 2 long, and a point of the floor x from the outside wall along an arc
  // pi (x + zf / 2) long, zf being how deep the floor lies; each path is the soil's resistance in line with the
  // wall's or the floor's own and the still air on its inside face. Every path ends at the ground near the surface
  // (groundNear). The part of a wall that stands out of the ground, and a window or a door in it, lose to the
  // outdoor air. A basement exists only under another storey: a layout of one storey has none.
  const SOIL_K = 1.4;                                              // W/m.K, the handbook's soil
  const BASEMENT = { out: 0.3048, slab: 0.1016, least: 0.3, all: 99 };      // (slab: 4 in of concrete; least: its floor is at least this far under the ground; all: a wall's `out` that means all of it)
  const hasBasement = (s) => storeyCount(s) > 1 && !!s.basement && typeof s.basement === 'object';
  const isBasement = (s) => hasBasement(s) && storeyNow(s) === 0;      // (this scene object's own plan is the basement)
  const groundStorey = (s) => (hasBasement(s) ? 1 : 0);                // the lowest storey that stands on the ground
  const storeysAbove = (s) => storeyCount(s) - groundStorey(s);        // how many storeys stand above the ground
  // -> { depth: its ceiling height, out, zf: how deep its floor lies, floorR, rf: the slab, what is under it and the
  //      still air on it, m2.K/W }, or null where there is no basement
  function basementOf(s) {
    if (!hasBasement(s)) return null;
    const depth = storeyPlan(s, 0).depth, o = +s.basement.out, out = Math.max(0, Math.min(depth - BASEMENT.least, o >= 0 ? o : BASEMENT.out)), fr = typed('floorR', s.basement.floorR) || 0;
    return { depth, out, zf: depth - out, floorR: fr, rf: BASEMENT.slab / MATERIALS.concrete.k + fr + 1 / FILM_STILL };
  }
  const cleanBasement = (b) => { const o = { out: r4(num(b && b.out, BASEMENT.out, 0, 3)) }, fr = typed('floorR', b && b.floorR); if (fr) o.floorR = fr; return o; };
  // A wall of the basement can stand out of the ground by its own amount: w.out, m, typed (where the ground slopes
  // along the wall, the average along it); BASEMENT.all means all of it, a walk-out side, with the ground at the
  // level of the basement's floor there. B: what basementOf gives. wallOut: how far wall w stands out of the ground;
  // wallZf: how deep the floor lies under the ground at that wall; isWalkout: the whole wall is above the ground.
  const wallOut = (B, w) => (w && w.out >= 0 ? Math.min(B.depth, +w.out) : B.out);
  const wallZf = (B, w) => (w && w.out >= 0 ? Math.max(0, B.depth - w.out) : B.zf);
  const isWalkout = (B, w) => wallZf(B, w) <= 1e-9;
  const ownOuts = (walls) => (walls || []).some((w) => w.out >= 0);      // (some wall of this plan has its own)
  // W/m2.K of a wall between z1 and z2 under the ground (m), on the average; r: the wall's own R-value and the still
  // air on its inside face. (At depth z it is 1 / (r + pi z / (2 k)); this is that, summed from z1 to z2.)
  const wallBelowU = (r, z1, z2) => { const a = 2 * SOIL_K / Math.PI; return z2 > z1 + 1e-9 ? a / (z2 - z1) * Math.log((z2 + a * r) / (z1 + a * r)) : 1 / (r + z1 / a); };
  const wallBelowOf = (w, zf) => wallBelowU(wallR(w) + 1 / FILM_STILL, 0, zf);      // (a wall of the layout, from the ground's surface down to zf)
  // W/m2.K of a basement floor x from the outside wall; r: the slab, what is under it and the still air on it; zf: how deep it lies
  const floorBelowU = (r, zf, x) => 1 / (r + Math.PI * (x + zf / 2) / SOIL_K);
  // (the same over a cell of floor w wide whose middle has e = x + zf / 2: the sum across the cell, which next to a
  // walk-out side, where the figure falls steeply, is a good deal more than the middle's own)
  const floorBelowCell = (r, e, w) => SOIL_K / (Math.PI * w) * Math.log((r + Math.PI * (e + w / 2) / SOIL_K) / (r + Math.PI * Math.max(0, e - w / 2) / SOIL_K));
  // (the handbook's average for a floor wb wide, its shorter side: the same paths, summed across half the width)
  const floorBelowAvg = (r, zf, wb) => { const c = zf / 2 + SOIL_K * r / Math.PI; return 2 * SOIL_K / (Math.PI * wb) * Math.log((wb / 2 + c) / c); };
  // The ground near the surface, where those paths end. It follows the weather of the past weeks, not of the hour:
  // it is taken halfway between the deep ground (env.tground, near the year's average) and the outdoor temperature
  // of the day, which on a design day comes out near the coldest month's average, the handbook's design figure.
  const groundNear = (env) => ((env && env.tground != null ? env.tground : 10) + (env ? env.tout : 10)) / 2;
  // --- a crawl space as a space of its own -------------------------------------------------
  // scene.crawl = { height, out, wallR, vents }: the crawl space under the rooms whose floor is a crawl space's (the
  // FLOORS marked `crawl`, the building's or a room's own) is worked out as a body of air of its own, in place of the
  // rule that puts it part of the way from the rooms to outdoors. One body of air under all those rooms:
  //   - heat comes down through the floor from the rooms over it (the floor's own R-value, still air on both faces);
  //   - it leaves through the part of its walls that stands out of the ground (8 in of concrete block, with what
  //     insulation is typed, to the outdoor air), through the part under the ground and through its earth floor (the
  //     handbook's sums for walls and floors below the ground, to the ground near the surface: wallBelowU,
  //     floorBelowCell, groundNear), and with the outdoor air that passes through its vents (crawlVentFlow);
  //   - the part of the building's leak air that comes up through the floor (FLOORS' `air`) is the crawl space's own
  //     air: it leaves the crawl space at its temperature and with its moisture, and outdoor air takes its place;
  //   - moisture: the outdoor air brings its own, and damp bare earth (env.ground) gives off water, or takes it up,
  //     by how far the air is from what air at the earth's surface temperature can hold; over dry or covered ground
  //     water only comes out of the air, where the ground is colder than the air's dew point.
  // height: floor of the crawl space to the underside of the floor over it, m; out: how far the floor over it
  // stands above the ground outdoors, m (under a building with a basement: as the basement has it); wallR: the
  // insulation on its walls, m2.K/W; vents: a key of CRAWL_VENTS. Only the storey that stands on the ground has one.
  const CRAWL = { height: 0.9144, out: 0.4572, wall: 0.2, store: 1.0e5, film: 2.0, ventHigh: 0.2 };
  //   (wall: the R-value of 8 in of hollow concrete block; store: J/K held by each m2 of its earth and framing as its
  //    air swings through a day; film: W/m2.K, the moving part of a still film, which is what carries water vapour
  //    between the earth and the air; ventHigh: how tall a vent is, m)
  const CRAWL_VENTS = {
    open: { label: 'Open vents (1 sq ft for each 150 sq ft of floor)', short: 'open vents', per: 1 / 150 },
    shut: { label: 'Vents shut (they leak a tenth of that)', short: 'vents shut', per: 1 / 1500 },
    none: { label: 'No vents: a sealed crawl space', short: 'no vents', per: 0 },
  };
  const hasCrawl = (s) => !!s && s.mode === 'plan' && !!s.crawl && typeof s.crawl === 'object';
  // -> { height, out, zb: how deep its earth floor lies under the ground outdoors, wallR, rw: its wall, vents, per:
  //      m2 of vent for each m2 of floor }, or null where the crawl space goes by the simple rule
  function crawlOf(s) {
    if (!hasCrawl(s)) return null;
    const c = s.crawl, B = basementOf(s), height = num(c.height, CRAWL.height, 0.3, 2.4);
    const out = Math.max(0, Math.min(height, B ? B.out + FLOOR_T : num(c.out, CRAWL.out, 0, 2.4))), wallR = typed('floorR', c.wallR) || 0, vents = own(CRAWL_VENTS, c.vents) ? c.vents : 'open';
    return { height, out, zb: height - out, wallR, rw: CRAWL.wall + wallR, vents, per: CRAWL_VENTS[vents].per };
  }
  const cleanCrawl = (c) => { const o = { height: r4(num(c && c.height, CRAWL.height, 0.3, 2.4)), out: r4(num(c && c.out, CRAWL.out, 0, 2.4)), vents: own(CRAWL_VENTS, c && c.vents) ? c.vents : 'open' }, r = typed('floorR', c && c.wallR); if (o.out > o.height) o.out = o.height; if (r) o.wallR = r; return o; };
  // Say that the crawl space is a space of its own (c: { height, out, wallR, vents }, or true for the usual), or that it goes by the simple rule (null).
  function setCrawl(scene, c) {
    if (!c) { const had = !!scene.crawl; delete scene.crawl; return had; }
    if (scene.mode !== 'plan') return false;
    scene.crawl = cleanCrawl(c === true ? {} : Object.assign({}, scene.crawl, c));
    return true;
  }
  // Outdoor air through a crawl space's vents, m3/s. av: their net free area, m2; wind: the weather's, m/s; dT: K
  // between the crawl space's air and outdoors. Wind: the handbook's Q = Cv A U for wind on openings in a wall, with
  // Cv 0.3 (between its 0.25 for a wind at a slant and 0.35), half the vents letting air in, and the wind at the
  // vents' height: the weather's (10 m up over open country) brought down to 0.3 m among houses by the handbook's
  // power law, a third of it. Still air: the two-way trade through an opening between air at two temperatures,
  // Cd A / 3 x sqrt(g h dT / T), h being the height of a vent. Together: the root of the sum of their squares.
  const CRAWL_WIND = Math.pow(270 / 10, 0.14) * Math.pow(0.3 / 370, 0.22);
  const crawlVentFlow = (av, wind, dT) => { const qw = 0.3 * (av / 2) * CRAWL_WIND * Math.max(0, wind || 0), qs = 0.6 * av / 3 * Math.sqrt(9.81 * CRAWL.ventHigh * Math.abs(dT || 0) / 283); return Math.sqrt(qw * qw + qs * qs); };
  // The crawl space at rest. cr: its parts (crawlShell: uaFloor, per, out, rw, uaBuried, uaGround, vent, area);
  // o: { tin: the air over its floor, tout, tnear: the ground near the surface, wind, qUp: m3/s of its air that goes
  // up into the building, wOut: what the outdoor air holds, kg/kg, damp: bare damp earth }.
  // -> { T, w, rh, ts: its earth's surface, flow: m3/s through the vents, ach, gA, gV, gE: W/K to the outdoor air
  //      through its walls, with its air, and to the ground; floor: W coming down from the rooms }
  function crawlBalance(cr, o) {
    const ho = FILM_STILL + FILM_PER_SPEED * (o.wind || 0), gA = cr.per * cr.out / (1 / FILM_STILL + cr.rw + 1 / ho), gE = cr.uaBuried + cr.uaGround, qUp = Math.max(0, o.qUp || 0);
    let T = o.tin, flow = 0, gV = 0;
    for (let k = 0; k < 60; k++) {
      flow = crawlVentFlow(cr.vent, o.wind, T - o.tout); gV = AIR.rhoCp * (flow + qUp);
      const sum = cr.uaFloor + gA + gV + gE, t = sum > 0 ? (cr.uaFloor * o.tin + (gA + gV) * o.tout + gE * o.tnear) / sum : o.tin;
      if (Math.abs(t - T) < 1e-9) { T = t; break; }
      T = 0.5 * (T + t);
    }
    const ts = crawlEarthT(cr, T, o.tnear), wOut = o.wOut == null ? 0 : o.wOut, m = AIR.rho * (flow + qUp), kg = CRAWL.film / AIR.cp * cr.area, ws = psy.wSat(ts);
    const w = o.damp || wOut > ws ? (m + kg > 0 ? (m * wOut + kg * ws) / (m + kg) : ws) : wOut;
    return { T, w, rh: Math.min(1, psy.rhOf(T, w)), ts, flow, ach: cr.volume > 0 ? flow * 3600 / cr.volume : 0, gA, gV, gE, floor: cr.uaFloor * (o.tin - T) };
  }
  // the surface of its earth floor: between the crawl space's air and the ground, by the film of still air on it
  const crawlEarthT = (cr, T, tnear) => (cr.area > 0 ? T - Math.min(1, cr.uaGround / (FILM_STILL * cr.area)) * (T - tnear) : T);
  // How high the ground lies above the floor of the lowest storey, m: round a basement, up its walls; with a crawl
  // space of its own and no basement, below the floor (a negative height); else level with the floor.
  const groundLevel = (s) => { const b = basementOf(s); if (b) return b.zf; const c = crawlOf(s); return c ? -c.out : 0; };
  const STOREY_NAMES = ['First floor', 'Second floor', 'Third floor', 'Fourth floor', 'Fifth floor', 'Sixth floor', 'Seventh floor', 'Eighth floor'];
  const storeyCount = (s) => (s && s.mode === 'plan' && Array.isArray(s.storeys) && s.storeys.length > 1 ? s.storeys.length : 1);
  const storeyNow = (s) => (storeyCount(s) > 1 ? Math.max(0, Math.min(s.storeys.length - 1, s.storey | 0)) : 0);
  const storeyName = (s, k) => { const p = storeyCount(s) > 1 ? s.storeys[k] : null, g = groundStorey(s); return (p && p.name) || (g && k === 0 ? 'Basement' : STOREY_NAMES[k - g]) || 'Floor ' + (k - g + 1); };
  const planOf = (s) => { const p = {}; for (const k of PLAN_KEYS) p[k] = s[k]; return p; };
  // The plan of storey k: the scene's own lists for the one shown.
  const storeyPlan = (scene, k) => (storeyCount(scene) < 2 || k === storeyNow(scene) ? planOf(scene) : scene.storeys[k]);
  // every plan of the building that holds coordinates: the scene itself (the storey shown) and the stored ones
  const everyPlan = (scene) => [scene].concat(storeyCount(scene) > 1 ? scene.storeys.filter((p) => p && Array.isArray(p.walls)) : []);
  // (after stored plans were changed in place: new objects, so nothing remembered about the old ones is used)
  const freshPlans = (scene) => { if (storeyCount(scene) > 1) scene.storeys = scene.storeys.map((p) => Object.assign({}, p)); };
  // A scene object for storey k: the building's settings with that storey's plan (the scene itself for the one shown).
  // It is for reading: a change to its lists is a change to the storey, but a list that is replaced is not put back.
  function storeyScene(scene, k) {
    const n = storeyCount(scene), now = storeyNow(scene);
    if (n < 2 || k === now || !(k >= 0 && k < n)) return scene;
    const sc = Object.assign({}, scene, planOf(scene.storeys[k]));
    sc.storeys = scene.storeys.map((p, j) => (j === now ? Object.assign({ name: p.name || '' }, planOf(scene)) : p));
    sc.storey = k;
    return sc;
  }
  // Show storey k: its plan becomes the scene's own, and the plan that was shown goes into the list.
  function showStorey(scene, k) {
    const n = storeyCount(scene), now = storeyNow(scene);
    if (n < 2 || k === now || !(k >= 0 && k < n)) return false;
    const there = scene.storeys[k];
    scene.storeys[now] = Object.assign({ name: scene.storeys[now].name || '' }, planOf(scene));
    for (const key of PLAN_KEYS) scene[key] = there[key];
    scene.storeys[k] = { name: there.name || '' };
    scene.storey = k;
    return true;
  }
  // Add a storey on top and show it. walls: walls to begin it with (copies are made: the outside walls of the storey
  // below, as a rule). It has the ceiling height of the storey under it. false when there are STOREYS_MOST already.
  function addStorey(scene, walls) {
    if (scene.mode !== 'plan') return false;
    const many = storeyCount(scene) > 1, list = many ? scene.storeys : [{ name: '' }], now = many ? storeyNow(scene) : 0;
    if (list.length >= STOREYS_MOST) return false;
    const top = list.length - 1, depth = top === now ? scene.depth : list[top].depth;
    let seq = 1;
    const copies = (walls || []).map((w) => { const c = JSON.parse(JSON.stringify(w)); c.id = seq++; delete c.out; return c; });
    list.push({ name: '', depth, walls: copies, openings: [], devices: [], ducts: [], roomTags: [], seq });
    scene.storeys = list; scene.storey = now;
    showStorey(scene, list.length - 1);
    return true;
  }
  // Put a basement under the building and show it: a new lowest storey, in the ground. walls: walls to begin it with
  // (copies are made, in poured concrete: the outside walls of the storey that was the lowest, as a rule).
  // false when the building has one already, or STOREYS_MOST storeys.
  function addBasement(scene, walls) {
    if (scene.mode !== 'plan' || hasBasement(scene)) return false;
    const many = storeyCount(scene) > 1, list = many ? scene.storeys : [{ name: '' }], now = many ? storeyNow(scene) : 0;
    if (list.length >= STOREYS_MOST) return false;
    const depth = now === 0 ? scene.depth : list[0].depth;
    let seq = 1;
    const copies = (walls || []).map((w) => { const c = JSON.parse(JSON.stringify(w)); c.id = seq++; c.mat = 'concrete'; delete c.r; delete c.layers; delete c.out; return c; });
    list.unshift({ name: '', depth, walls: copies, openings: [], devices: [], ducts: [], roomTags: [], seq });
    scene.storeys = list; scene.storey = now + 1;
    scene.basement = { out: BASEMENT.out };
    showStorey(scene, 0);
    return true;
  }
  // Say that the lowest storey is a basement (b: { out, floorR }, or true for the usual), or that it is not (null).
  function setBasement(scene, b) {
    if (!b) { const had = !!scene.basement; delete scene.basement; return had; }
    if (storeyCount(scene) < 2) return false;
    scene.basement = cleanBasement(b === true ? {} : Object.assign({}, scene.basement, b));
    return true;
  }
  // Take storey k away, with everything on it (another one is shown first if it was the one shown). With one storey
  // left the layout is a building of one storey again.
  function removeStorey(scene, k) {
    const n = storeyCount(scene);
    if (n < 2 || !(k >= 0 && k < n)) return false;
    if (k === storeyNow(scene)) showStorey(scene, k > 0 ? k - 1 : 1);
    const now = storeyNow(scene);
    scene.storeys.splice(k, 1);
    scene.storey = now > k ? now - 1 : now;
    if (k === 0) delete scene.basement;      // (the basement itself went)
    if (scene.storeys.length < 2) { delete scene.storeys; delete scene.storey; delete scene.basement; }
    return true;
  }
  function nameStorey(scene, k, name) {
    if (storeyCount(scene) < 2 || !scene.storeys[k]) return false;
    scene.storeys[k].name = String(name || '').trim().slice(0, 24);
    return true;
  }
  // How high the floor of storey k is above the floor of the lowest one, m.
  function storeyBase(scene, k) {
    let z = 0;
    for (let j = 0, n = storeyCount(scene); j < k && j < n; j++) z += storeyPlan(scene, j).depth + FLOOR_T;
    return z;
  }
  // The cells of a plan that are inside the building (its rooms and the walls round them), with every window and
  // door taken as shut. sc: a scene object with that plan's walls.
  function planFoot(sc) {
    const nx = sc.nx, ny = sc.ny, dx = sc.dx, n = nx * ny, solid = new Uint8Array(n);
    const clampI = (v) => Math.max(0, Math.min(nx - 1, v)), clampJ = (v) => Math.max(0, Math.min(ny - 1, v));
    for (const w0 of sc.walls || []) {
      // (the cells a wall takes, as rasterize finds them)
      const w = rasterLine(w0, dx), half = rasterHalf(w.t, dx), h2 = (half - EPS) * (half - EPS);
      const i0 = clampI(Math.floor((Math.min(w.x1, w.x2) - half) / dx)), i1 = clampI(Math.ceil((Math.max(w.x1, w.x2) + half) / dx));
      const j0 = clampJ(Math.floor((Math.min(w.y1, w.y2) - half) / dx)), j1 = clampJ(Math.ceil((Math.max(w.y1, w.y2) + half) / dx));
      const ex = w.x2 - w.x1, ey = w.y2 - w.y1, L2 = ex * ex + ey * ey;
      for (let j = j0; j <= j1; j++) {
        const py = (j + 0.5) * dx;
        for (let i = i0; i <= i1; i++) {
          const px = (i + 0.5) * dx;
          let t = L2 > 0 ? ((px - w.x1) * ex + (py - w.y1) * ey) / L2 : 0;
          if (t < 0) t = 0; else if (t > 1) t = 1;
          const qx = px - (w.x1 + t * ex), qy = py - (w.y1 + t * ey);
          if (qx * qx + qy * qy < h2) solid[i + j * nx] = 1;
        }
      }
    }
    // outdoors: what the air reaches from the edge of the field
    const roomOf = new Int8Array(n), stack = new Int32Array(n);
    let sp = 0;
    for (let c = 0; c < n; c++) if (solid[c]) roomOf[c] = -1;
    const reach = (c) => { if (roomOf[c] === 0) { roomOf[c] = -2; stack[sp++] = c; } };
    for (let i = 0; i < nx; i++) { reach(i); reach(i + (ny - 1) * nx); }
    for (let j = 0; j < ny; j++) { reach(j * nx); reach(nx - 1 + j * nx); }
    while (sp) {
      const c = stack[--sp], i = c % nx, j = (c / nx) | 0;
      if (i > 0) reach(c - 1); if (i < nx - 1) reach(c + 1); if (j > 0) reach(c - nx); if (j < ny - 1) reach(c + nx);
    }
    return Roof.footprint(roomOf, nx, ny, dx);
  }
  // (the footprint of a stored storey is kept with its plan; the storey shown is worked out each time)
  const footCache = new WeakMap();
  function footOfPlan(scene, j) {
    const p = scene.storeys[j];
    if (!p || !Array.isArray(p.walls)) return planFoot(scene);
    const key = scene.nx + '|' + scene.ny + '|' + scene.dx;
    let got = footCache.get(p);
    if (!got || got.key !== key) { got = { key, foot: planFoot(Object.assign({}, scene, planOf(p))) }; footCache.set(p, got); }
    return got.foot;
  }
  // What stands over and under the storey shown: n storeys, this is storey k, over[c] / under[c]: cell c has a storey
  // right above / right below it (null: there is no such storey).
  function storeyMasks(scene) {
    const n = storeyCount(scene), k = storeyNow(scene);
    if (n < 2) return { n: 1, k: 0, over: null, under: null };
    return { n, k, over: k < n - 1 ? footOfPlan(scene, k + 1) : null, under: k > 0 ? footOfPlan(scene, k - 1) : null };
  }
  // A solver object for every storey, from the bottom up: [{ k, live, scene, sim, foot, base, name }]. The storey shown
  // has the one given. The others have their own, kept with the one given (sim.fleet: [{ plan, json, sig, sim }]) and
  // found again by their plan, by what the plan says, or by their place in the building; when a plan, the building's
  // settings or the footprint of the storey above or below has changed, the layout is put into the same solver object
  // again, so the air it holds stays. Every storey's air runs (stepStoreys); the page shows one at a time
  // (switchStorey hands the fleet to the solver object of the storey that is shown next). foot: the storey's cells
  // inside the building (null in a building of one storey); base: the height of its floor.
  const hashOf = (a) => { let h = 2166136261; if (a) for (let i = 0; i < a.length; i++) { h ^= a[i]; h = Math.imul(h, 16777619); } return h >>> 0; };
  // (what the building's settings say: everything of the layout that is not a plan, a name or a picture)
  const SETTINGS_SKIP = new Set(PLAN_KEYS.concat(['storeys', 'storey', 'name', 'note', 'blueprint', 'cut', 'version']));
  const settingsOf = (scene) => JSON.stringify(Object.keys(scene).filter((k) => !SETTINGS_SKIP.has(k)).sort().map((k) => [k, scene[k]]));
  function storeySims(scene, sim) {
    const n = storeyCount(scene), now = storeyNow(scene);
    if (n < 2) { if (sim && (sim.fleet || sim.stackOne)) { sim.fleet = null; unjoin(sim); sim.stackOne = 0; sim.joined = null; } if (sim && (sim.slabUp || sim.slabDn)) dropSlabs(sim); return [{ k: 0, live: true, scene, sim, foot: null, base: 0, name: '' }]; }
    const head = sim.fleetOf && sim.fleetOf.fleet ? sim.fleetOf : null;
    if (head && head !== sim) {
      // (asked with the solver object of a storey that is not the one shown, and its scene object: the same fleet, as it is)
      return scene.storeys.map((p, j) => {
        const e = j === now ? null : head.fleet.find((x) => x.plan === p);
        return { k: j, live: j === now, scene: j === now ? scene : storeyScene(scene, j), sim: j === now ? sim : e ? e.sim : head, foot: j === now ? Roof.footprint(sim.roomOf, sim.nx, sim.ny, sim.dx) : footOfPlan(scene, j), base: storeyBase(scene, j), name: storeyName(scene, j) };
      });
    }
    const foots = [];
    for (let j = 0; j < n; j++) foots.push(j === now ? Roof.footprint(sim.roomOf, sim.nx, sim.ny, sim.dx) : footOfPlan(scene, j));
    const common = settingsOf(scene), old = sim.fleet || [], fleet = [], out = [];
    const fits = (e) => e && !e.used && e.sim.nx === sim.nx && e.sim.ny === sim.ny;
    for (const e of old) e.used = false;
    // (whose is whose: first the plans that are the very same objects, then the ones that say the same, then by place)
    const plans = scene.storeys.map((p, j) => (j === now ? null : { p, json: JSON.stringify(p), e: null }));
    for (const q of plans) if (q) { const e = old.find((x) => fits(x) && x.plan === q.p); if (e) { q.e = e; e.used = true; } }
    for (const q of plans) if (q && !q.e) { const e = old.find((x) => fits(x) && x.json === q.json); if (e) { q.e = e; e.used = true; } }
    if (old.count === n) for (let j = 0; j < n; j++) { const q = plans[j]; if (q && !q.e) { const e = old.find((x) => fits(x) && x.at === j); if (e) { q.e = e; e.used = true; } } }
    for (let j = 0; j < n; j++) {
      const base = storeyBase(scene, j), name = storeyName(scene, j);
      if (j === now) { out.push({ k: j, live: true, scene, sim, foot: foots[j], base, name }); continue; }
      const q = plans[j], sig = common + '|' + hashOf(foots[j - 1]) + '|' + hashOf(foots[j + 1]), sc = storeyScene(scene, j);
      let e = q.e;
      if (!e) { e = { sim: createSim(sc) }; e.sim.time = sim.time; }
      else if (e.json !== q.json || e.sig !== sig) { e.sim.dx = sim.dx; rasterize(sc, e.sim); }
      e.plan = q.p; e.json = q.json; e.sig = sig; e.at = j; e.sim.fleetOf = sim;
      fleet.push(e);
      out.push({ k: j, live: false, scene: sc, sim: e.sim, foot: foots[j], base, name });
    }
    fleet.count = n;
    sim.fleet = fleet; sim.fleetOf = sim; sim.fleetAt = now;
    if (hasRiser(scene)) {
      // ducts that pass between storeys: every storey's solver object has to have seen the same of the others
      const peers = peersOf(scene, sim), says = tallSig(scene);
      for (let pass = 0; pass < 3; pass++) {
        let again = false;
        for (const st of out) if (!st.live && st.sim.tallIn !== tallWant(scene, peers, st.k, says)) { st.sim.dx = sim.dx; rasterize(st.scene, st.sim); again = true; }
        if (!again) break;
      }
      if ((sim.tallIn || '') !== tallWant(scene, peers, now, says)) sim.redo = true;      // (the storey shown is the caller's to put in again)
    } else {
      // (the last riser has gone: a storey that still holds a share of ducts that reached it is put in again)
      for (const st of out) if (!st.live && st.sim.tallIn) { st.sim.dx = sim.dx; rasterize(st.scene, st.sim); }
      if (sim.tallIn) sim.redo = true;
    }
    return out;
  }
  // Show storey k, and keep every storey's air: the solver object of the storey shown next is returned (the one given
  // goes into the fleet, for the storey that was shown). The same one is returned when nothing changes.
  function switchStorey(scene, sim, k) {
    const n = storeyCount(scene), now = storeyNow(scene);
    if (n < 2 || k === now || !(k >= 0 && k < n)) return sim;
    const sts = storeySims(scene, sim), next = sts[k].sim, fleet = sim.fleet.filter((e) => e.sim !== next);
    showStorey(scene, k);
    const p = scene.storeys[now];
    fleet.push({ plan: p, json: JSON.stringify(p), sig: '', at: now, sim });      // (no sig: it is put in again at the next look, for what is now over and under it)
    fleet.count = n;
    sim.fleet = null; sim.fleetOf = next;
    next.fleet = fleet; next.fleetOf = next; next.fleetAt = k; next.tallPubs = sim.tallPubs;
    for (const e of fleet) e.sim.fleetOf = next;
    next.time = sim.time;
    rasterize(scene, next);
    return next;
  }
  // The layout was replaced by another state of itself (an undo step): the solver object for the storey that `next`
  // shows, with the others in its fleet, each found by what its plan says or, with as many storeys as before, by its
  // place; a storey that was not there before gets a new one. null: the two do not share a grid (make a new solver).
  function adoptScene(prev, sim, next) {
    const nP = storeyCount(prev), nN = storeyCount(next);
    if (prev.nx !== next.nx || prev.ny !== next.ny || prev.dx !== next.dx || prev.mode !== next.mode) return null;
    if (nP < 2 && nN < 2) return sim;
    const says = (sc, j) => JSON.stringify(PLAN_KEYS.map((key) => storeyPlan(sc, j)[key]));
    const had = storeySims(prev, sim).map((st) => ({ sim: st.sim, says: says(prev, st.k), at: st.k, used: false }));
    const got = [];
    for (let j = 0; j < nN; j++) { const w = says(next, j), e = had.find((x) => !x.used && x.says === w); if (e) e.used = true; got.push(e || null); }
    if (nP === nN) for (let j = 0; j < nN; j++) if (!got[j] && !had[j].used) { got[j] = had[j]; had[j].used = true; }
    const now = storeyNow(next);
    let live = got[now] ? got[now].sim : null;
    if (!live) { live = createSim(next); live.time = sim.time; }
    const fleet = [];
    for (let j = 0; j < nN; j++) if (j !== now && got[j] && nN > 1) fleet.push({ plan: next.storeys[j], json: JSON.stringify(next.storeys[j]), sig: '', at: j, sim: got[j].sim });
    fleet.count = nN;
    for (const e of had) { e.sim.fleet = null; e.sim.fleetOf = live; }
    live.fleet = nN > 1 ? fleet : null; live.fleetOf = live; live.fleetAt = now; live.tallPubs = sim.tallPubs;
    live.time = sim.time;
    return live;
  }
  // The storeys that are not shown, run alongside: call after the solver of the storey shown has taken a step of dt.
  // Each runs its own weather, thermostats and flat air (in steps of SIM_DT, however long dt is).
  function stepStoreys(scene, sim, dt, opts) {
    if (storeyCount(scene) < 2) return;
    const m = Math.max(1, Math.round(dt / SIM_DT)), h = dt / m;
    for (const st of storeySims(scene, sim)) {
      if (st.live) continue;
      const o = st.sim;
      o.time = sim.time - dt;
      applyWeather(st.scene, o);
      for (let i = 0; i < m; i++) { control(o, h); o.step(h); }
      if (o.redo) rasterize(st.scene, o);
      o.time = sim.time;
    }
    joinStoreys(scene, sim, opts);      // (the air through the wells, for the step to come)
  }
  // Fast-forward for the storeys that are not shown, in step with the one shown: begin with its cycle, spin with each
  // of its spinning steps, end with its long step. end returns the shortest length any of them asks for next
  // (Infinity when there are no others).
  const ffStoreys = {
    begin(scene, sim, Dt, opts) {
      if (storeyCount(scene) < 2) return;
      for (const st of storeySims(scene, sim)) if (!st.live) { st.sim.time = sim.time; ffBegin(st.sim, Dt, st.scene); st.sim.ffSpun = 0; }
      joinStoreys(scene, sim, opts);
    },
    spin(scene, sim) {
      if (storeyCount(scene) < 2) return;
      for (const st of storeySims(scene, sim)) if (!st.live && st.sim.ffSpun < FF_SPIN) { st.sim.step(SIM_DT); st.sim.addMean(); st.sim.ffSpun++; }
    },
    end(scene, sim, Dt) {
      let next = Infinity;
      if (storeyCount(scene) < 2) return next;
      for (const st of storeySims(scene, sim)) {
        if (st.live) continue;
        const o = st.sim;
        if (o.ffSpun == null) { ffBegin(o, Dt, st.scene); o.ffSpun = 0; }
        while (o.ffSpun < FF_SPIN) { o.step(SIM_DT); o.addMean(); o.ffSpun++; }
        next = Math.min(next, ffEnd(o, Dt));
        o.ffSpun = null; o.time = sim.time;
      }
      return next;
    },
  };
  // --- air between storeys ----------------------------------------------------------
  // A well (the thing `well`: stairs, or a well left open) is a hole in the floor of the storey it is drawn on, down
  // to the storey below. Bodies of air that wells join stand as one column, and the cold outside pulls air through
  // it: in through the cracks low down, up the wells, out through the cracks high up (the other way round when it
  // is hotter outside).
  //   - stackNetwork is the sum for it. Each body of air (a member: a shut region of a storey, or the part of a
  //     storey that is open to outdoors) has its cracks, which pass leak4 x (P / 4 Pa)^0.65 as everywhere here, and
  //     its open windows and doors, which pass 0.6 x area x sqrt(2 P / rho). P is the pressure of its air against
  //     the outdoors at the middle of its storey's height. A well passes air freely, so the members of a column
  //     differ only by the weight of the air between them: indoor air against outdoor air over the height from one
  //     middle to the next (each storey at its own temperature). One pressure for the column makes what comes in
  //     and what goes out add up to nothing; it is found by halving.
  //   - The building's leaks stay the leak model's (leakFlow, by the number of storeys). The column only moves
  //     them: a storey that the sum gives N of net air in through its cracks takes in natural + N/2 and lets out
  //     natural - N/2. Of that, |N| is one-way and the rest is the two-way trade the leaks always were
  //     (sim.stackOne, updateLeak). N is scaled down, a column at a time, so that no storey's one-way air is more
  //     than twice its natural trade: the total stays what the leak model says.
  //   - Where the air above a well is colder than the air below it, the two also trade places through it, as much
  //     up as down: Cooper's sum for a hole in a floor (NISTIR 89-4052, as EnergyPlus has it for a horizontal
  //     opening): 0.055 x sqrt(g x (drho / rho) x D^5) with D the hole's hydraulic diameter, falling in a straight
  //     line to nothing as the one-way air through the hole nears the pressure that sweeps it clear,
  //     C^2 x g x drho x D^5 / (2 A^2). C is 0.942, the figure for a square, for every rectangle here.
  //   - joinStoreys puts it into the solvers, every step: the cracks' one-way air at the cells along the outside
  //     walls, and each well as two halves, one carrying what goes up and the other what comes down, on both
  //     storeys. What comes out of a well has the temperature, moisture, smoke and CO2 of the air that went in on
  //     the other side.
  //   - Fans and ducts. What a shut region is given by its fans and duct registers, less what they take from it,
  //     has to pass through its cracks: each storey's layout settles that for itself (settleAir: sim.compForced,
  //     sim.compCrack). Joined by wells it does not have to: air blown into the upper storey by a duct from below
  //     goes back down the stairs, and a fan upstairs draws through the cracks of the whole column. So the sum is
  //     done once more with what each body of air is given (forced): the difference between the two answers is the
  //     fans' part. It replaces what each storey had settled for itself, in the cracks (the solvers' sources,
  //     sim.crk, sim.mechLeak, sim.compP) and it passes through the wells on top of the rest. The one-way air of
  //     the weights alone is still held to twice the natural trade; the fans' part is what it is.
  const WELL_CD = 0.6, WELL_TRADE = 0.055, WELL_SHAPE = 0.942, GRAVITY = 9.81;
  const rhoOf = (t) => AIR.rho * 293.15 / (t + 273.15);
  // members: [{ h, leak4, open, t }] (h: the height of its storey, m; leak4: m3/s through its cracks at 4 Pa; open:
  // m2 open to outdoors; t: its air, C). links: [{ lo, up }] (a well from member lo up to member up).
  // forced: m3/s that each member is given by fans and ducts, net (none when left out).
  // Returns N (m3/s of outdoor air in through its cracks and openings, net, for each member), P (Pa, each member
  // against outdoors), up (m3/s up through each link), col (the column each member stands in) and done (the columns
  // the sum was made for: those with a well, and somewhere for the air to pass or nothing left over to pass).
  function stackNetwork(members, links, tout, forced) {
    const n = members.length, rhoO = rhoOf(tout), rho = members.map((m) => rhoOf(m.t));
    const N = new Float64Array(n), P = new Float64Array(n), S = new Float64Array(n), up = links.map(() => 0), col = new Int32Array(n).fill(-1), done = new Set();
    const given = (i) => (forced ? forced[i] || 0 : 0);
    const adj = members.map(() => []);
    links.forEach((L, e) => { adj[L.lo].push({ to: L.up, e, rise: true }); adj[L.up].push({ to: L.lo, e, rise: false }); });
    // the weight of indoor air against outdoor air from the middle of the lower storey to the middle of the upper one
    const head = (lo, hi) => GRAVITY * ((rhoO - rho[lo]) * (members[lo].h + FLOOR_T) / 2 + (rhoO - rho[hi]) * (FLOOR_T + members[hi].h) / 2);
    const inflow = (i, p) => { const a = Math.abs(p); return a === 0 ? 0 : -Math.sign(p) * (members[i].leak4 * Math.pow(a / 4, CRACK_N) + WELL_CD * members[i].open * Math.sqrt(2 * a / rhoO)); };
    for (let r = 0; r < n; r++) {
      if (col[r] >= 0) continue;
      col[r] = r;
      if (!adj[r].length) continue;
      const order = [r], from = new Map();
      for (let q = 0; q < order.length; q++) {
        const a = order[q];
        for (const x of adj[a]) if (col[x.to] < 0) { col[x.to] = r; S[x.to] = S[a] + (x.rise ? head(a, x.to) : -head(x.to, a)); from.set(x.to, { a, e: x.e, rise: x.rise }); order.push(x.to); }
      }
      let tot = 0;
      for (const i of order) tot += given(i);
      if (!order.some((i) => members[i].leak4 > 0 || members[i].open > 0)) {
        // (an airtight column: only what its fans and ducts give, when that adds up to nothing, passes through its wells)
        if (!forced || Math.abs(tot) > 1e-9) continue;
        for (const i of order) P[i] = NaN;
      } else {
        let lo = Infinity, hi = -Infinity;
        for (const i of order) { lo = Math.min(lo, -S[i] - 1); hi = Math.max(hi, -S[i] + 1); }
        if (tot !== 0) {
          // (with fans, the pressure can lie well outside what the weights alone span)
          const at = (p) => { let s = tot; for (const i of order) s += inflow(i, p + S[i]); return s; };
          for (let k = 0; k < 40 && at(lo) < 0; k++) lo -= 2 * (hi - lo);
          for (let k = 0; k < 40 && at(hi) > 0; k++) hi += 2 * (hi - lo);
        }
        for (let it = 0; it < 90; it++) { const mid = (lo + hi) / 2; let s = tot; for (const i of order) s += inflow(i, mid + S[i]); if (s > 0) lo = mid; else hi = mid; }
        const p0 = (lo + hi) / 2;
        let sum = tot, big = order[0];
        for (const i of order) { P[i] = p0 + S[i]; N[i] = inflow(i, P[i]); sum += N[i]; if (Math.abs(N[i]) > Math.abs(N[big])) big = i; }
        N[big] -= sum;      // (what the halving left over, a hair: the column adds up to nothing exactly)
      }
      done.add(r);
      // through the wells: what a branch of the column takes in from outdoors, and is given, leaves it through the well it hangs by
      const sub = new Map(order.map((i) => [i, N[i] + given(i)]));
      for (let q = order.length - 1; q > 0; q--) {
        const i = order[q], f = from.get(i), into = -sub.get(i);      // (from the member it hangs by, into it)
        sub.set(f.a, sub.get(f.a) + sub.get(i));
        up[f.e] += f.rise ? into : -into;
      }
    }
    // (two wells between the same two bodies of air share what passes, by their size)
    const pairs = new Map();
    links.forEach((L, e) => { const key = L.lo + '|' + L.up; if (!pairs.has(key)) pairs.set(key, []); pairs.get(key).push(e); });
    for (const list of pairs.values()) {
      if (list.length < 2) continue;
      const all = list.reduce((a, e) => a + up[e], 0), area = list.reduce((a, e) => a + (links[e].area || 1), 0);
      for (const e of list) up[e] = all * (links[e].area || 1) / area;
    }
    return { N, P, up, col, done };
  }
  // The two-way trade through a well, m3/s each way: tLo, tUp the air below and above it (C), w and d its sides (m),
  // area what of it is open (m2), through the one-way air passing through it (m3/s).
  function wellTrade(tLo, tUp, w, d, area, through) {
    const rL = rhoOf(tLo), rU = rhoOf(tUp), drho = rU - rL;
    if (!(drho > 0) || !(area > 0)) return 0;
    const D = 2 * w * d / (w + d), rho = (rL + rU) / 2, most = WELL_TRADE * Math.sqrt(GRAVITY * drho * Math.pow(D, 5) / rho);
    const dp = rho / 2 * Math.pow(Math.abs(through || 0) / (WELL_CD * area), 2), clear = WELL_SHAPE * WELL_SHAPE * GRAVITY * drho * Math.pow(D, 5) / (2 * area * area);
    return dp < clear ? most * (1 - dp / clear) : 0;
  }
  // How much of a storey is open to outdoors, m2: its open windows, doors and openings in outside walls.
  function openToOutdoors(scene, sim) {
    let area = 0;
    for (const o of scene.openings || []) {
      if (!(o.open || o.kind === 'gap')) continue;
      const w = wallById(scene, o.wall);
      if (!w) continue;
      const L = wallLen(w);
      if (!(L > 1e-9)) continue;
      const ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L, reach = rasterHalf(w.t, scene.dx) + 0.6 * sim.dx;
      const side = (sg) => { const c = sim.cellAt(w.x1 + ux * o.pos - sg * uy * reach, w.y1 + uy * o.pos + sg * ux * reach); return c < 0 ? -2 : sim.roomOf[c]; };
      const a = side(1), b = side(-1);
      if ((a === -2) === (b === -2)) continue;      // (a door between two rooms, or a wall out in the open)
      const sp = openingSpan(o, scene.depth);
      area += o.w * Math.max(0, sp[1] - sp[0]) * openShare(scene, o);
    }
    return area;
  }
  // The air of every storey, joined through the wells: call when every storey's layout is in its solver object and
  // before they step (stepStoreys and ffStoreys do). opts.view(st): for a storey whose air is not its flat solver
  // (3D air): { o: the solver object, vol: the volume of one of its cells, floor(cells), ceil(cells): its cells at
  // the floor and under the ceiling over these cells of the plan }. Returns what it found (for the panels and the checks).
  function joinStoreys(scene, sim, opts) {
    const sts = storeySims(scene, sim), n = sts.length;
    if (n < 2) return null;
    const same = (c) => c;
    const views = sts.map((st) => (opts && opts.view && opts.view(st)) || { o: st.sim, vol: st.sim.dx * st.sim.dx * st.sim.depth, floor: same, ceil: same });
    // (first: every solver as its layout left it)
    for (const v of views) unjoin(v.o);
    const members = [], closed = [], openAt = new Array(n).fill(-1), share = [];
    const meanT = (o, cells) => { let s = 0; for (let i = 0; i < cells.length; i++) s += o.T[cells[i]]; return cells.length ? s / cells.length : o.tout; };
    for (let j = 0; j < n; j++) {
      const o = views[j].o, vol = views[j].vol, comp = o.comp, vc = o.ventCells, vw = o.ventW, sh = new Float64Array(o.compOpen.length);
      for (let i = 0; i < vc.length; i++) if (comp[vc[i]] >= 0) sh[comp[vc[i]]] += vw[i] * vol;
      const q4 = (o.leakEla || 0) * 1e-4 * Math.sqrt(8 / AIR.rho), map = new Map();
      for (const cells of o.closedComps) { const k = comp[cells[0]]; map.set(k, members.length); members.push({ j, k, h: sts[j].scene.depth, leak4: sh[k] * q4, open: 0, t: meanT(o, cells), given: o.compForced ? o.compForced[k] || 0 : 0, crack: o.compCrack ? o.compCrack[k] || 0 : 0 }); }
      closed.push(map); share.push(sh);
    }
    const memberAt = (j, c3) => {
      const o = views[j].o, k = o.comp[c3];
      if (k >= 0 && !o.compOpen[k]) return closed[j].has(k) ? closed[j].get(k) : -1;
      if (openAt[j] < 0) { openAt[j] = members.length; members.push({ j, k: -1, h: sts[j].scene.depth, leak4: 0, open: openToOutdoors(sts[j].scene, sts[j].sim), t: meanT(o, o.indoorCells) }); }
      return openAt[j];
    };
    // the wells that join two storeys: the cells of the hole that are room on both
    const links = [];
    for (let j = 1; j < n; j++) {
      const U = sts[j].sim, L = sts[j - 1].sim;
      for (const W of U.wells || []) {
        const cells = W.cells.filter((c) => U.roomOf[c] >= 0 && L.roomOf[c] >= 0);
        if (!cells.length) continue;
        const cu = views[j].floor(cells), cl = views[j - 1].ceil(cells);
        if (!cu.length || !cl.length) continue;
        const up = memberAt(j, cu[0]), lo = memberAt(j - 1, cl[0]);
        if (up < 0 || lo < 0) continue;
        links.push({ lo, up, j, id: W.id, w: W.w, d: W.d, area: Math.min(W.w * W.d, cells.length * U.dx * U.dx), cu, cl });
      }
    }
    const tout = sim.tout, net = stackNetwork(members, links, tout);
    // what the fans and ducts add: the same sum with what each body of air is given, less the sum without
    const forced = members.map((m) => (m.k >= 0 ? m.given : 0)), rawN = Float64Array.from(net.N), rawUp = net.up.slice(), rawP = Float64Array.from(net.P);
    const fan = links.length && forced.some((f) => Math.abs(f) > 1e-9) ? stackNetwork(members, links, tout, forced) : null;
    const pooled = (i) => !!fan && fan.done.has(fan.col[i]) && members[i].k >= 0 && members.some((m, q) => fan.col[q] === fan.col[i] && Math.abs(forced[q]) > 1e-9);
    const fanN = members.map((m, i) => (pooled(i) ? fan.N[i] - rawN[i] : 0));
    // the leak model's total stays: no storey's one-way air is more than twice its natural trade
    const natural = views.map((v, j) => leakFlow(v.o.leakEla || 0, meanT(v.o, v.o.indoorCells) - v.o.tout, v.o.windSpeed || 0, storeysAbove(scene)));
    const oneWay = () => { const one = new Float64Array(n); members.forEach((m, i) => { if (m.k >= 0) one[m.j] += Math.abs(net.N[i]); }); return one; };
    {
      const one = oneWay(), fac = new Map(), opened = new Set();
      members.forEach((m, i) => { if (m.k < 0) opened.add(net.col[i]); });
      members.forEach((m, i) => { if (m.k >= 0 && one[m.j] > 2 * natural[m.j]) fac.set(net.col[i], Math.min(fac.has(net.col[i]) ? fac.get(net.col[i]) : 1, 2 * natural[m.j] / one[m.j])); });
      for (const [c, f] of fac) {
        if (opened.has(c)) continue;      // (a column with a window open: the open window passes what the weights ask for)
        members.forEach((m, i) => { if (net.col[i] === c) net.N[i] *= f; });
        links.forEach((L, e) => { if (net.col[L.lo] === c) net.up[e] *= f; });
      }
    }
    const one = oneWay();
    // into the solvers
    const touch = views.map(() => new Map());      // cell -> what is added to its source, 1/s
    const crackAdd = views.map(() => new Map());   // cell -> what the fans' part changes of its crack air, 1/s
    const add = (j, c, r) => { const m = touch[j]; m.set(c, (m.get(c) || 0) + r); };
    const fill = [];                                // the air that comes out of the wells: { o, cells, from: { o, cells } }
    for (let j = 0; j < n; j++) {
      const o = views[j].o, comp = o.comp, vc = o.ventCells, vw = o.ventW;
      o.stackOne = one[j];
      for (let i = 0; i < vc.length; i++) {
        const k = comp[vc[i]];
        if (k < 0 || o.compOpen[k] || !closed[j].has(k) || !(share[j][k] > 0)) continue;
        const i2 = closed[j].get(k), N = net.N[i2];
        // (the fans' part: what the column passes through these cracks, in place of what the storey had settled for itself)
        const F = pooled(i2) ? fanN[i2] - members[i2].crack : 0;
        if (N !== 0) add(j, vc[i], N * vw[i] / share[j][k]);
        if (F !== 0) { const r = F * vw[i] / share[j][k]; add(j, vc[i], r); crackAdd[j].set(vc[i], r); }
      }
    }
    const halves = (o, cells) => {
      // (along its longer side: one half for the air going up, the other for the air coming down)
      if (cells.length < 2) return [cells, cells];
      const nx = o.nx, xs = cells.map((c) => c % nx), ys = cells.map((c) => ((c / nx) | 0) % o.ny);
      const alongX = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys);
      const sorted = cells.map((c, i) => [alongX ? xs[i] : ys[i], c]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((p) => p[1]), h = sorted.length >> 1;
      return [sorted.slice(0, h), sorted.slice(h)];
    };
    const wells = [];
    links.forEach((L, e) => {
      const lo = views[L.j - 1], hi = views[L.j], through = net.up[e] + (fan && fan.done.has(fan.col[L.lo]) ? fan.up[e] - rawUp[e] : 0);
      const trade = wellTrade(meanT(lo.o, L.cl), meanT(hi.o, L.cu), L.w, L.d, L.area, through);
      const [dnL, upL] = halves(lo.o, L.cl), [dnU, upU] = halves(hi.o, L.cu), solo = L.cl.length < 2 || L.cu.length < 2;
      const rise = Math.max(0, through) + (solo ? 0 : trade), fall = Math.max(0, -through) + (solo ? 0 : trade);
      if (rise > 0) { for (const c of upL) add(L.j - 1, c, -rise / (upL.length * lo.vol)); for (const c of upU) add(L.j, c, rise / (upU.length * hi.vol)); fill.push({ o: hi.o, cells: upU, from: { o: lo.o, cells: upL } }); }
      if (fall > 0) { for (const c of dnU) add(L.j, c, -fall / (dnU.length * hi.vol)); for (const c of dnL) add(L.j - 1, c, fall / (dnL.length * lo.vol)); fill.push({ o: lo.o, cells: dnL, from: { o: hi.o, cells: dnU } }); }
      wells.push({ id: L.id, storey: L.j, through, trade: solo ? 0 : trade, area: L.area });
    });
    for (let j = 0; j < n; j++) {
      const o = views[j].o, m = touch[j], here = [];
      members.forEach((mb, i) => { if (mb.j === j && pooled(i)) here.push(i); });
      if (!m.size && !here.length) continue;
      const cells = Int32Array.from(m.keys()), base = new Float32Array(cells.length), tL = o.tLeak == null ? o.tout : o.tLeak;
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i], r = m.get(c);
        base[i] = o.src[c];
        o.src[c] = base[i] + r;
        if (r > 0 && !(base[i] > 0)) { o.srcT[c] = tL; o.srcW[c] = o.humLeak == null ? o.humOut : o.humLeak; o.srcS[c] = 0; o.srcC[c] = 0; }      // (outdoor air through the cracks; a well's own cells are filled in below)
      }
      o.join = { cells, base }; o.srcDirty = true;      // (srcDirty: the graphics card's copy of the sources is behind)
      if (here.length) {
        // the fans' part: the storey's read-outs of its cracks, of what its fans push through them, and of its rooms' pressures
        const J = o.join, cm = crackAdd[j];
        J.crkCells = Int32Array.from(cm.keys()); J.crkBase = Float32Array.from(J.crkCells, (c) => o.crk[c]);
        for (const [c, r] of cm) o.crk[c] += r;
        J.mech = o.mechLeak || 0; J.compP = o.compP;
        let mech = 0;
        const seen = new Set(), cp = Float64Array.from(o.compP || new Float64Array(o.compOpen.length));
        for (const i of here) { mech += Math.abs(fanN[i]); seen.add(members[i].k); cp[members[i].k] = fan.P[i] - rawP[i]; }
        for (let k = 0; k < o.compOpen.length; k++) if (!o.compOpen[k] && !seen.has(k) && o.compCrack) mech += Math.abs(o.compCrack[k] || 0);
        o.mechLeak = mech; o.compP = cp;
      }
    }
    for (const f of fill) {
      const a = f.from.o, cs = f.from.cells;
      let t = 0, w = 0, s = 0, cc = 0;
      for (const c of cs) { t += a.T[c]; w += a.hum[c]; s += a.smoke[c]; cc += a.co2[c]; }
      for (const c of f.cells) { f.o.srcT[c] = t / cs.length; f.o.srcW[c] = w / cs.length; f.o.srcS[c] = s / cs.length; f.o.srcC[c] = cc / cs.length; }
      if (s > 0) f.o.smokeActive = true;      // (smoke and CO2 that come up the stairs are carried on from there)
      if (cc > 0) f.o.co2Active = true;
    }
    const out = { members, links, N: net.N, P: net.P, up: net.up, natural, oneWay: one, wells, net: new Float64Array(n), fanN, pooled: members.map((m, i) => pooled(i)) };
    members.forEach((m, i) => { out.net[m.j] += net.N[i]; });
    out.slabs = slabHeat(scene, sts, views);      // (and the heat through the floors between them)
    sim.joined = out;
    return out;
  }
  // Take what joinStoreys added out of a solver again (its sources are then as its layout left them).
  function unjoin(o) {
    const J = o && o.join;
    if (!J) return;
    for (let i = 0; i < J.cells.length; i++) o.src[J.cells[i]] = J.base[i];
    if (J.crkCells) { for (let i = 0; i < J.crkCells.length; i++) o.crk[J.crkCells[i]] = J.crkBase[i]; o.mechLeak = J.mech; o.compP = J.compP; }
    o.join = null; o.srcDirty = true;
  }
  // What the wells do to the leak air of each storey, at conditions that are given (the loads report): every storey
  // at tin. Returns N for each storey: m3/s of net outdoor air in through its cracks (the storey's leak air is then
  // its natural flow + N/2), scaled as joinStoreys scales it. natural: each storey's natural flow, m3/s.
  function stackShift(scene, sim, tin, tout, natural) {
    const sts = storeySims(scene, sim), n = sts.length, out = new Float64Array(n);
    if (n < 2) return out;
    const { members, links } = columnAt(sts, tin);
    if (!links.length) return out;
    const net = stackNetwork(members, links, tout), one = new Float64Array(n), fac = new Map(), opened = new Set();
    members.forEach((m, i) => { if (m.k >= 0) one[m.j] += Math.abs(net.N[i]); else opened.add(net.col[i]); });
    members.forEach((m, i) => { if (m.k >= 0 && one[m.j] > 2 * natural[m.j]) fac.set(net.col[i], Math.min(fac.has(net.col[i]) ? fac.get(net.col[i]) : 1, 2 * natural[m.j] / one[m.j])); });
    members.forEach((m, i) => { if (m.k >= 0) out[m.j] += net.N[i] * (fac.has(net.col[i]) && !opened.has(net.col[i]) ? fac.get(net.col[i]) : 1); });
    return out;
  }
  // What the fans and ducts push through each storey's cracks, m3/s, at conditions that are given (the loads report):
  // storeys joined by wells share it, as joinStoreys has them do, with no weights (every storey as warm as outdoors).
  // A storey that no well joins has what its own layout settled.
  function fanLeak(scene, sim) {
    const sts = storeySims(scene, sim), n = sts.length, out = new Float64Array(n);
    for (let j = 0; j < n; j++) { const o = sts[j].sim; out[j] = (o.join && o.join.crkCells ? o.join.mech : o.mechLeak) || 0; }
    if (n < 2) return out;
    const { members, links } = columnAt(sts, 20), forced = members.map((m) => (m.k >= 0 ? m.given : 0));
    if (!links.length || !forced.some((f) => Math.abs(f) > 1e-9)) return out;
    const fan = stackNetwork(members, links, 20, forced), cols = new Set();
    members.forEach((m, i) => { if (Math.abs(forced[i]) > 1e-9 && fan.done.has(fan.col[i])) cols.add(fan.col[i]); });
    for (let j = 0; j < n; j++) {
      let mech = 0;
      members.forEach((m, i) => { if (m.j === j && m.k >= 0) mech += cols.has(fan.col[i]) ? Math.abs(fan.N[i]) : Math.abs(m.crack); });
      out[j] = mech;
    }
    return out;
  }
  // The bodies of air of every storey and the wells that join them, with every one at tin (stackShift, fanLeak).
  function columnAt(sts, tin) {
    const n = sts.length, members = [], closed = [], openAt = new Array(n).fill(-1);
    for (let j = 0; j < n; j++) {
      const o = sts[j].sim, vol = o.dx * o.dx * o.depth, comp = o.comp, vc = o.ventCells, vw = o.ventW, sh = new Float64Array(o.compOpen.length);
      for (let i = 0; i < vc.length; i++) if (comp[vc[i]] >= 0) sh[comp[vc[i]]] += vw[i] * vol;
      const q4 = (o.leakEla || 0) * 1e-4 * Math.sqrt(8 / AIR.rho), map = new Map();
      for (const cells of o.closedComps) { const k = comp[cells[0]]; map.set(k, members.length); members.push({ j, k, h: sts[j].scene.depth, leak4: sh[k] * q4, open: 0, t: tin, given: o.compForced ? o.compForced[k] || 0 : 0, crack: o.compCrack ? o.compCrack[k] || 0 : 0 }); }
      closed.push(map);
    }
    const memberAt = (j, c) => {
      const o = sts[j].sim, k = o.comp[c];
      if (k >= 0 && !o.compOpen[k]) return closed[j].has(k) ? closed[j].get(k) : -1;
      if (openAt[j] < 0) { openAt[j] = members.length; members.push({ j, k: -1, h: sts[j].scene.depth, leak4: 0, open: openToOutdoors(sts[j].scene, o), t: tin }); }
      return openAt[j];
    };
    const links = [];
    for (let j = 1; j < n; j++) {
      const U = sts[j].sim, L = sts[j - 1].sim;
      for (const W of U.wells || []) {
        const cells = W.cells.filter((c) => U.roomOf[c] >= 0 && L.roomOf[c] >= 0);
        if (!cells.length) continue;
        const up = memberAt(j, cells[0]), lo = memberAt(j - 1, cells[0]);
        if (up >= 0 && lo >= 0) links.push({ lo, up, area: Math.min(W.w * W.d, cells.length * U.dx * U.dx) });
      }
    }
    return { members, links };
  }

  // --- heat through the floor between two storeys -------------------------------------
  // Where a room stands over a room, heat passes through the floor between them: U (betweenU) for each m2, from the
  // air of the one to the air of the other. Each storey's solver has the term for itself (flat air: upH / upT / upJ
  // for its ceiling and dnH / dnT / dnJ for its floor, cell by cell; 3D air: upG, dnG and so on, column by column) and
  // holds the other storey's air temperature as it was handed in before the step, so each can be stepped by itself,
  // by a short step or a long one. slabHeat runs before every step (joinStoreys calls it):
  //   - it sets the terms up for each pair of storeys, one over the other (a `link`, kept on both solver objects as
  //     slabUp and slabDn; both rasterizers drop it, and it is made again here): the cells that are room on both
  //     storeys, less the cells of an open well. 3D air (the storey shown) trades column by column with the flat
  //     cells of the other storey that lie over or under each column;
  //   - it makes the books balance: each side has counted the joules it gave up through the floor, with the other
  //     side's temperature held still, so the two do not quite agree while both are moving. What one gave and the
  //     other did not get is handed back as the same small change of air temperature on both sides, so each gets
  //     it by the heat its air holds (for a short step a millionth of a degree). By halves it would not do: one
  //     cell of 3D air holds a tenth of what the flat cells over it hold, and half of a long step's leftover
  //     would move it by more than the step did;
  //   - it hands each side the other's air temperature for the step to come.
  // Returns [{ j: the lower storey, u, area: m2 of floor that passes heat, up: W going up through it right now }].
  function dropSlabs(o) {
    if (!o) return;
    if (o.upH) { o.upH.fill(0); o.upJ.fill(0); o.upCells = new Int32Array(0); o.dnH.fill(0); o.dnJ.fill(0); o.dnCells = new Int32Array(0); }
    if (o.upG) { o.upG.fill(0); o.upJ.fill(0); o.upCols = new Int32Array(0); o.dnG.fill(0); o.dnJ.fill(0); o.dnCols = new Int32Array(0); }
    o.slabUp = null; o.slabDn = null;
  }
  function slabHeat(scene, sts, views) {
    const n = sts.length, out = [];
    if (n < 2) return out;
    const u = betweenU(scene.env);
    for (let j = 0; j + 1 < n; j++) {
      const lo = views[j].o, hi = views[j + 1].o, sl = sts[j].sim, sh = sts[j + 1].sim, a = sl.dx * sl.dx;
      let L = lo.slabUp;
      if (!L || L !== hi.slabDn || L.lo !== lo || L.hi !== hi || L.u !== u) {
        // (set up again: one side's half first, so nothing of an older link is left on either)
        if (lo.upH) { lo.upH.fill(0); lo.upJ.fill(0); } else { lo.upG.fill(0); lo.upJ.fill(0); }
        if (hi.dnH) { hi.dnH.fill(0); hi.dnJ.fill(0); } else { hi.dnG.fill(0); hi.dnJ.fill(0); }
        const hole = new Set();
        for (const W of sh.wells || []) for (const c of W.cells) hole.add(c);
        const v3 = views[j].col ? views[j] : views[j + 1].col ? views[j + 1] : null, low3 = v3 && v3 === views[j];
        const cells = [], cols = [], colAt = new Map(), of = [];
        for (let c = 0; c < sl.n; c++) {
          if (!(sl.roomOf[c] >= 0 && sh.roomOf[c] >= 0) || hole.has(c)) continue;
          if (v3) {
            const q = v3.col(c), c3 = low3 ? v3.top(q) : q;
            if (!(v3.o.roomOf[c3] >= 0)) continue;
            if (!colAt.has(q)) { colAt.set(q, cols.length); cols.push(q); }
            of.push(colAt.get(q));
          }
          cells.push(c);
        }
        L = { lo, hi, u, j, cells: Int32Array.from(cells), cols: v3 ? Int32Array.from(cols) : null, of: v3 ? Int32Array.from(of) : null, low3, area: cells.length * a };
        const flat = (o, H, name) => { for (const c of cells) H[c] = u / o.depth; o[name] = L.cells; };
        if (v3 && low3) { for (const i of of) lo.upG[cols[i]] += u * a; for (const q of cols) lo.upCell[q] = v3.top(q); lo.upCols = L.cols; } else flat(lo, lo.upH, 'upCells');
        if (v3 && !low3) { for (const i of of) hi.dnG[cols[i]] += u * a; hi.dnCols = L.cols; } else flat(hi, hi.dnH, 'dnCells');
        lo.slabUp = L; hi.slabDn = L;
      }
      const { cells, cols, of } = L, vl = a * lo.depth, vh = a * hi.depth;
      let up = 0;
      if (!cols) {
        // flat air on both sides: cell over cell
        for (let i = 0; i < cells.length; i++) {
          const c = cells[i], e = lo.upJ[c] * vl + hi.dnJ[c] * vh;
          if (e !== 0) { const d = e / (lo.rhoCp[c] * vl * lo.wz[c] + hi.rhoCp[c] * vh * hi.wz[c]); lo.T[c] += d; hi.T[c] += d; }
          lo.upJ[c] = 0; hi.dnJ[c] = 0;
          lo.upT[c] = hi.T[c]; hi.dnT[c] = lo.T[c];
          up += u * a * (lo.T[c] - hi.T[c]);
        }
      } else {
        // 3D air on one side: each of its columns with the flat cells over or under it
        const three = L.low3 ? lo : hi, two = L.low3 ? hi : lo, J3 = L.low3 ? lo.upJ : hi.dnJ, J2 = L.low3 ? hi.dnJ : lo.upJ, v2 = L.low3 ? vh : vl;
        const T3 = L.low3 ? lo.upT : hi.dnT, T2 = L.low3 ? hi.dnT : lo.upT, cell3 = (q) => (L.low3 ? three.upCell[q] : q), c3 = AIR.rhoCp * three.h * three.h * three.h;
        const e = new Float64Array(cols.length), m = new Int32Array(cols.length), t = new Float64Array(cols.length), cap = new Float64Array(cols.length).fill(c3);
        for (let i = 0; i < cells.length; i++) { const c = cells[i], k = of[i]; e[k] += J2[c] * v2; m[k]++; J2[c] = 0; cap[k] += two.rhoCp[c] * v2 * two.wz[c]; }
        for (let k = 0; k < cols.length; k++) { const q = cols[k]; e[k] += J3[q]; J3[q] = 0; e[k] /= cap[k]; if (e[k] !== 0) three.T[cell3(q)] += e[k]; }      // (e: now the change of temperature)
        for (let i = 0; i < cells.length; i++) { const c = cells[i], k = of[i]; if (e[k] !== 0) two.T[c] += e[k]; t[k] += two.T[c]; }
        for (let k = 0; k < cols.length; k++) T3[cols[k]] = t[k] / m[k];
        for (let i = 0; i < cells.length; i++) { const c = cells[i], t3 = three.T[cell3(cols[of[i]])]; T2[c] = t3; up += u * a * (L.low3 ? t3 - two.T[c] : two.T[c] - t3); }
      }
      out.push({ j, u, area: L.area, up });
    }
    return out;
  }

  // --- ducts between storeys ---------------------------------------------------------
  // A riser (the thing `riser`) is a duct through the floor of the storey it is drawn on, down to the storey below:
  // a duct end on it joins the duct end under it. An air handler whose ducts reach another storey that way is one
  // system for the whole building: Ducts.build is given every storey's ducts (ductsOf), and every storey's solver
  // object solves that same system when its layout is put in. Each then holds its own storey's share: the runs and
  // registers on it, and the unit where it stands (the others hold a share with no unit, `far`).
  //   - The shares hand the air on at the risers (sim.updateDucts): the temperature of supply air where it leaves a
  //     storey, and of return air with what it carries (moisture, smoke, CO2). Each is a small object that both
  //     shares hold (tallPart), kept with the solver object that keeps the fleet (tallPubs); a share reads what the
  //     other wrote at its last step.
  //   - For the solve to be the same everywhere, each solver object tells the others which of its registers have
  //     air to work on and what its VAV boxes ask for (tallTell, tallOutOf), and notes what it had seen of the
  //     others (sim.tallIn). storeySims puts a storey's layout in again when that is out of date, and asks the
  //     caller to do so for the storey shown (sim.redo).
  //   - A storey that is given more air than is taken from it pushes the rest out through its cracks, as with any
  //     fan; where stairs or an open well join the storeys, it goes back through them (joinStoreys).
  // The risers a duct end on the storey shown can join: its own, and those of the storey above, which come down to it.
  function risersHere(scene) {
    const out = [], n = storeyCount(scene), k = storeyNow(scene);
    for (const d of scene.devices || []) if (d.kind === 'riser') out.push({ dev: d, above: false });
    if (k < n - 1) for (const d of storeyPlan(scene, k + 1).devices || []) if (d.kind === 'riser') out.push({ dev: d, above: true });
    return out;
  }
  const FAR = Object.freeze([-1]);      // (the cells of a register on another storey: none here, but it is not buried)
  const TALL_KINDS = new Set(['ahu', 'register', 'vav', 'riser']);
  function hasRiser(scene) {
    for (let j = 1, n = storeyCount(scene); j < n; j++) if ((storeyPlan(scene, j).devices || []).some((d) => d.kind === 'riser' && d.on !== false)) return true;
    return false;
  }
  // The solver objects of the building's storeys as the one given knows them (null where it knows none), and the
  // one that keeps the fleet.
  function peersOf(scene, sim) {
    const n = storeyCount(scene), here = storeyNow(scene), head = sim.fleetOf && sim.fleetOf.fleet ? sim.fleetOf : sim, list = new Array(n).fill(null);
    list[here] = sim;
    if (head !== sim && head.fleetAt != null && head.fleetAt !== here && head.fleetAt < n) list[head.fleetAt] = head;
    for (const e of head.fleet || []) if (e.at >= 0 && e.at < n && !list[e.at]) list[e.at] = e.sim;
    return { head, list };
  }
  // what the building's ducts say, every storey's; what one storey's solver object tells the others; and what the
  // solver object of storey `here` should have seen
  const tallSig = (scene) => { const out = []; for (let j = 0, n = storeyCount(scene); j < n; j++) { const p = storeyPlan(scene, j); out.push([p.depth, p.ducts || [], (p.devices || []).filter((d) => TALL_KINDS.has(d.kind))]); } return JSON.stringify(out); };
  const tallOutOf = (o) => (o.tallOpen || '') + '#' + (o.units || []).filter((u) => u.box && u.tall).map((u) => u.id + ':' + u.q).join(',');
  const tallWant = (scene, peers, here, sig) => (sig == null ? tallSig(scene) : sig) + '|' + peers.list.map((o, j) => (j === here ? '' : o ? tallOutOf(o) : '?')).join('|');
  // The duct network for a layout's solver object (the flat one of the storey; 3D air passes the flat one too).
  function ductsOf(scene, sim) {
    if (!hasRiser(scene)) { if (sim) { sim.tallIn = ''; sim.tallOpen = ''; sim.tallOpenAt = null; } return Ducts.build(scene); }
    const n = storeyCount(scene), here = storeyNow(scene), storeys = [];
    for (let j = 0; j < n; j++) { const p = storeyPlan(scene, j); storeys.push({ ducts: Array.isArray(p.ducts) ? p.ducts : [], devices: p.devices || [], z: storeyBase(scene, j), depth: p.depth }); }
    const net = Ducts.build(scene, { here, floor: FLOOR_T, storeys });
    const peers = peersOf(scene, sim), head = peers.head;
    if (!head.tallPubs) head.tallPubs = new Map();
    net.tall = { here, peers, pubs: head.tallPubs, want: tallWant(scene, peers, here), t0: scene.env.tinit, w0: sim.humOut };
    return net;
  }
  const termKey = (sys, t) => sys.st + ':' + sys.unit.id + t.tree.side + (t.own ? 'own' : t.dev ? 'd' + t.dev.id : 'n' + Math.round(t.node.x * 1000) + ',' + Math.round(t.node.y * 1000));
  // Before a system is solved: its registers on other storeys. Each is open unless its own storey's solver object
  // has said that it has no air to work on.
  function tallFar(net, sys) {
    if (!net.tall || !sys.tall) return;
    for (const tree of [sys.sup, sys.ret]) for (const t of tree.terms) {
      if (t.here) continue;
      const o = net.tall.peers.list[t.st], at = o && o.tallOpenAt;
      t.cells = FAR;
      if (at && at.get(termKey(sys, t)) === 0) t.open = false;
    }
  }
  // When every system has been worked out: what this storey tells the others, and what it had seen of them.
  function tallTell(net, sim) {
    const T = net.tall;
    if (!T) return;
    const at = new Map();
    for (const sys of net.systems) if (sys.tall) for (const tree of [sys.sup, sys.ret]) for (const t of tree.terms) if (t.here) at.set(termKey(sys, t), t.open ? 1 : 0);
    sim.tallOpenAt = at; sim.tallOpen = Array.from(at).map((p) => p[0] + '=' + p[1]).join(';'); sim.tallIn = T.want;
  }
  // This storey's share of a system that reaches other storeys: where its air comes in from, or goes on to, another
  // share. A riser's run belongs to the storey the riser stands on; the node at its foot, on the storey below, is
  // where the two shares meet. at(node): the node's place in this share's arrays. null for an ordinary system.
  //   supIn / supOut: supply air arriving at a node / leaving at one (the share that sends writes its temperature)
  //   retIn / retOut: return air arriving / leaving, with its temperature and what it carries
  //   mix: what the unit's supply air carries (moisture, smoke, CO2), the same in every share
  function tallPart(net, sys, at) {
    const T = net.tall;
    if (!T || !sys.tall) return null;
    const key = sys.st + ':' + sys.unit.id, pubs = T.pubs;
    const pub = (k, make) => { let p = pubs.get(k); if (!p) { p = make(); pubs.set(k, p); } return p; };
    const out = { far: !sys.home, supIn: [], supOut: [], retIn: [], retOut: [], mix: pub(key + '|mix', () => ({ w: T.w0, s: 0, c: 0 })), W: null, S: null, C: null };
    for (const tree of [sys.sup, sys.ret]) for (const e of tree.edges) {
      if (!e.riser) continue;
      const foot = e.a.st === e.st ? e.b : e.a;
      if (T.here !== e.st && T.here !== foot.st) continue;
      const port = { node: at(foot), q: e.Q, pub: pub(key + '|' + tree.side + '|' + e.duct.id, () => ({ t: T.t0, w: T.w0, s: 0, c: 0 })) };
      const sends = (T.here === e.st) === (e.down === foot);      // (supply: this share's air leaves at the foot; return: the other's arrives there)
      if (tree.side === 'S') (sends ? out.supOut : out.supIn).push(port); else (sends ? out.retIn : out.retOut).push(port);
    }
    return out;
  }
  const tallSize = (tall, n) => { if (tall) { tall.W = new Float64Array(n); tall.S = new Float64Array(n); tall.C = new Float64Array(n); } };
  // The air that a system's supply registers on other storeys look after, m3 (each room once).
  function tallFarAir(net, sys) {
    const T = net.tall, seen = new Set();
    let vol = 0;
    if (!T || !sys.tall) return 0;
    for (const t of sys.sup.terms) {
      if (t.here || !(t.Q > 0)) continue;
      const o = T.peers.list[t.st];
      if (!o || !o.roomOf || !o.rooms) continue;
      const p = t.dev || t.node, c = o.cellAt(p.x, p.y), r = c >= 0 ? o.roomOf[c] : -1;
      if (r < 0 || !o.rooms[r] || seen.has(t.st + ':' + r)) continue;
      seen.add(t.st + ':' + r);
      vol += o.tall ? airVolume(o, o.rooms[r]) : o.rooms[r].length * o.dx * o.dx * o.depth;
    }
    return vol;
  }
  // A share of a system whose unit is on another storey, as an entry of sim.ducts (see the rasterizers).
  function farShare(sys, tall, parts) {
    return Object.assign({ id: 'far' + sys.st + ':' + sys.unit.id, unit: null, far: true, Q: sys.Q, fanW: 0, supRoots: [], retRoots: [], tReturn: NaN, tSupply: NaN, lossIn: 0, lossOut: 0, wMix: 0,
      oa: 0, econ: false, dcv: 0, sat: null, oaFrac: 0, oaW: 0, free: 0, tMixed: NaN, tall }, parts);
  }

  // Every storey's air back to the start (the storey shown is the caller's to reset).
  function resetStoreys(scene, sim) {
    if (storeyCount(scene) < 2) return;
    for (const st of storeySims(scene, sim)) if (!st.live) { resetState(st.scene, st.sim); st.sim.time = sim.time; }
  }

  // --- typed sizes -------------------------------------------------------------
  // A length as a person types it, in metres (NaN if it cannot be read). In US units a bare number is feet:
  // 12, 12.5, 12' 6", 12ft 6in, 12 6, 12-6, 6", 150in. In metric a bare number is metres: 3.8, 3.8m, 380cm, 3800mm.
  // A unit that is written always wins, whichever units are on screen.
  function parseLen(text, us) {
    const s = String(text == null ? '' : text).trim().toLowerCase().replace(/[′’‘`]/g, "'").replace(/[″“”]|''/g, '"').replace(/,/g, '.').replace(/\s+/g, ' ');
    if (!s) return NaN;
    const N = '(\\d+(?:\\.\\d*)?|\\.\\d+)';
    let m = s.match(new RegExp('^' + N + ' ?(mm|cm|m|meters?|metres?)$'));
    if (m) return +m[1] * (m[2] === 'mm' ? 0.001 : m[2] === 'cm' ? 0.01 : 1);
    m = s.match(new RegExp('^' + N + " ?(?:'|ft|feet|foot)\\.?(?: ?-? ?" + N + ' ?(?:"|in|inch|inches)?\\.?)?$'));
    if (m) return +m[1] * FT + (m[2] ? +m[2] * IN : 0);
    m = s.match(new RegExp('^' + N + ' ?(?:"|in|inch|inches)\\.?$'));
    if (m) return +m[1] * IN;
    m = s.match(new RegExp('^' + N + '$'));
    if (m) return +m[1] * (us ? FT : 1);
    m = us ? s.match(new RegExp('^' + N + '(?: | ?- ?)' + N + '$')) : null;      // 12 6 and 12-6: feet and inches
    if (m) return +m[1] * FT + +m[2] * IN;
    return NaN;
  }
  // After a wall changes length, keep its openings on it (those that no longer fit are dropped).
  function fitOpenings(scene, w) {
    const L = wallLen(w), dx = scene.dx;
    scene.openings = scene.openings.filter((o) => {
      if (o.wall !== w.id) return true;
      if (o.w > L - 2 * dx + 1e-6) return false;
      o.pos = r4(Math.max(o.w / 2 + dx, Math.min(L - o.w / 2 - dx, o.pos)));
      return true;
    });
  }
  // Give a wall a length, to the nearest cell. Its left-hand or upper end stays where it is; the other end moves.
  // Where that end is a corner of a wall square to the grid, everything from the corner on moves with it (walls,
  // equipment, ducts, room names), so the rooms beyond keep their shape and the building grows or shrinks there.
  // A loose end just moves. Returns the length it now has, or false when that is too short or would leave the field.
  function setWallLength(scene, w, len) {
    const dx = scene.dx, L = wallLen(w), W = sceneW(scene), H = sceneH(scene);
    if (!(L > 0) || !(len > 0)) return false;
    const horiz = Math.abs(w.y2 - w.y1) < 1e-9, vert = Math.abs(w.x2 - w.x1) < 1e-9;
    const far = (vert ? w.y2 > w.y1 : w.x2 > w.x1) ? 2 : 1;
    const ax = far === 2 ? w.x1 : w.x2, ay = far === 2 ? w.y1 : w.y2, bx = far === 2 ? w.x2 : w.x1, by = far === 2 ? w.y2 : w.y1;
    const st = editStep(scene), ux = (bx - ax) / L, uy = (by - ay) / L, sn = (v, from) => r4(from + Math.round((v - from) / st) * st);
    const nx = sn(ax + ux * len, ax), ny = sn(ay + uy * len, ay);      // (the length is kept to the step, from the end that stays)
    if (nx < -1e-9 || ny < -1e-9 || nx > W + 1e-9 || ny > H + 1e-9) return false;
    if (Math.hypot(nx - ax, ny - ay) < 2 * dx - 1e-6) return false;
    const mx = r4(nx - bx), my = r4(ny - by);
    if (!mx && !my) return wallLen(w);
    const at = (x, y) => Math.abs(x - bx) < 1e-6 && Math.abs(y - by) < 1e-6;
    const mates = scene.walls.filter((o) => o !== w && (at(o.x1, o.y1) || at(o.x2, o.y2)));
    const lens = new Map(scene.walls.map((o) => [o, wallLen(o)])), ends1 = new Set();
    if ((horiz || vert) && mates.length) {
      const s0 = (horiz ? bx : by) - 1e-6, d = horiz ? mx : my, lim = horiz ? W : H;
      const on = (x, y) => (horiz ? x : y) >= s0;
      // nothing may be pushed out of the field
      let hi = -Infinity;
      const see = (x, y) => { if (on(x, y)) hi = Math.max(hi, horiz ? x : y); };
      for (const o of scene.walls) { see(o.x1, o.y1); see(o.x2, o.y2); }
      for (const o of scene.devices) see(o.x, o.y);
      for (const o of scene.ducts || []) { see(o.x1, o.y1); see(o.x2, o.y2); }
      if (hi + d > lim + 1e-9) return false;
      const mv = (o, kx, ky) => { if (on(o[kx], o[ky])) { if (horiz) o[kx] = r4(o[kx] + d); else o[ky] = r4(o[ky] + d); return true; } return false; };
      for (const o of scene.walls) { const a = mv(o, 'x1', 'y1'), b = mv(o, 'x2', 'y2'); if (a && !b) ends1.add(o); }
      for (const o of scene.devices) mv(o, 'x', 'y');
      for (const o of scene.ducts || []) { mv(o, 'x1', 'y1'); mv(o, 'x2', 'y2'); }
      for (const o of scene.roomTags || []) mv(o, 'x', 'y');
      if (scene.cut && (scene.cut.dir === 'x') !== horiz && scene.cut.at >= s0) scene.cut.at = r4(scene.cut.at + d);
    } else {
      // a loose end, or a slanted wall: the end moves, and the ends of other walls that met it there come along
      for (const o of mates) { if (at(o.x1, o.y1)) { o.x1 = nx; o.y1 = ny; ends1.add(o); } else { o.x2 = nx; o.y2 = ny; } }
      if (far === 2) { w.x2 = nx; w.y2 = ny; } else { w.x1 = nx; w.y1 = ny; ends1.add(w); }
    }
    // openings are measured from a wall's first end: where that end moved, keep them where they are in the room
    for (const o of scene.walls) {
      const now = wallLen(o), was = lens.get(o);
      if (Math.abs(now - was) < 1e-9) continue;
      if (ends1.has(o)) for (const q of scene.openings) if (q.wall === o.id) q.pos = r4(q.pos + now - was);
      fitOpenings(scene, o);
    }
    return wallLen(w);
  }

  // --- a blueprint under the drawing ---------------------------------------------
  // scene.blueprint places a picture of a floor plan on the field: its middle (cx, cy), how many metres one of its
  // pixels is (mpp), its size in pixels (pw, ph), a turn in quarter turns (rot, degrees), how strongly it shows and
  // how it is drawn. The picture itself is not part of the layout's numbers: the app keeps it beside them (`id`
  // says which picture this is).
  const BLUEPRINT_LOOKS = { picture: 'The picture as it is', dark: 'Its dark lines only', light: 'Its lines, drawn light' };
  // A picture of pw by ph pixels, placed to fill most of the field.
  function placeBlueprint(scene, id, pw, ph) {
    const W = sceneW(scene), H = sceneH(scene), mpp = Math.min(0.9 * W / pw, 0.9 * H / ph);
    scene.blueprint = { id: String(id), cx: r4(W / 2), cy: r4(H / 2), mpp, pw, ph, rot: 0, opacity: 0.6, look: 'picture', show: true };
    return scene.blueprint;
  }
  // Two points on the field (x1, y1) and (x2, y2) are really `real` metres apart: resize the picture so they are.
  // The first point stays where it is. Returns the factor it grew by, or 0 if the points are too close together.
  function scaleBlueprint(scene, x1, y1, x2, y2, real) {
    const b = scene.blueprint, d = Math.hypot(x2 - x1, y2 - y1);
    if (!b || !(d > 1e-6) || !(real > 0)) return 0;
    const f = real / d;
    if (!(b.mpp * f > 1e-6 && b.mpp * f < 10)) return 0;
    b.mpp *= f; b.cx = x1 + (b.cx - x1) * f; b.cy = y1 + (b.cy - y1) * f;
    return f;
  }
  // The four corners of the picture on the field, in order round it.
  function blueprintCorners(b) {
    const a = b.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), hw = b.pw * b.mpp / 2, hh = b.ph * b.mpp / 2;
    return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => [b.cx + x * c - y * s, b.cy + x * s + y * c]);
  }
  function inBlueprint(b, x, y) {
    const a = -b.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), lx = (x - b.cx) * c - (y - b.cy) * s, ly = (x - b.cx) * s + (y - b.cy) * c;
    return Math.abs(lx) <= b.pw * b.mpp / 2 && Math.abs(ly) <= b.ph * b.mpp / 2;
  }

  // (r: an R-value typed, or the layers the wall is built up from)
  function addWall(scene, x1, y1, x2, y2, mat, t, r) {
    const w = { id: scene.seq++, x1, y1, x2, y2, mat: mat || 'insulated', t: t || 0.2 };
    if (Array.isArray(r)) { const l = cleanLayers(r); if (l) w.layers = l; }
    else if (typed('r', r)) w.r = typed('r', r);
    scene.walls.push(w); return w;
  }
  function addRoom(scene, x1, y1, x2, y2, mat, t, r) {
    return [
      addWall(scene, x1, y1, x2, y1, mat, t, r), addWall(scene, x2, y1, x2, y2, mat, t, r),
      addWall(scene, x2, y2, x1, y2, mat, t, r), addWall(scene, x1, y2, x1, y1, mat, t, r),
    ];
  }
  // (label: a window's typed figures, { u, shgc }; a door's kind, { door, dock })
  function addOpening(scene, wall, pos, w, kind, open, glazing, label) {
    const o = { id: scene.seq++, wall: wall.id, pos, w, kind: kind || 'window', open: kind === 'gap' ? true : !!open, glazing: glazing || 'double' };
    if (label && o.kind === 'window') { if (typed('u', label.u)) o.u = typed('u', label.u); if (typed('shgc', label.shgc)) o.shgc = typed('shgc', label.shgc); }
    if (label && o.kind === 'door') { if (label.dock) o.dock = true; if (own(DOORS, label.door) && !DOORS[label.door].over === !o.dock) o.door = label.door; }
    scene.openings.push(o); return o;
  }
  function addDevice(scene, kind, x, y, angle, over) {
    const def = DEVICES[kind];
    if (kind === 'ceilfan' && scene.mode === 'section' && !angle) angle = 90;      // it blows down
    // (placed under a name: the plain kind, with the name in `as`)
    const d = Object.assign({ id: scene.seq++, kind: def.base || kind, x, y, ...deviceSize(scene, kind), angle: angle || 0, on: true }, def.defaults, over || {});
    if (def.base) d.as = kind;
    if (kind === 'sensor') {
      const others = scene.devices.filter((x) => x.kind === 'sensor');
      let slot = 0; while (others.some((x) => x.slot === slot)) slot++;
      let n = 1; while (others.some((x) => x.name === 'S' + n)) n++;
      if (d.slot == null) d.slot = slot;
      if (!d.name) d.name = 'S' + n;
    }
    scene.devices.push(d); return d;
  }
  // A straight run of duct. size 0 = sized by the program for the air it has to carry.
  const DUCT_DEFAULTS = { size: 0, kind: 'metal', ins: 'r6', where: 'in', damper: 100 };
  // Where a duct runs ('where'): 'in' the ceiling over the rooms, in the 'attic', 'out' of the heated
  // space, or through the room in the 'open' (a warehouse). In the ceiling and in the open the heat it
  // loses goes to the rooms under it; the difference is where it is drawn.
  // How high its centre runs: above the ceiling, or hung below it when it is in the open.
  const ductHeight = (k, depth, D) => (k && k.where === 'open' ? Math.max(D / 2 + 0.3, depth - 0.3 - D / 2) : depth + 0.12 + D / 2);
  function addDuct(scene, x1, y1, x2, y2, over) {
    const d = Object.assign({ id: scene.seq++, x1, y1, x2, y2 }, DUCT_DEFAULTS, over || {});
    if (!scene.ducts) scene.ducts = [];
    scene.ducts.push(d); return d;
  }
  // Ducts from point to point: addRun(scene, [[x, y], [x, y], ...])
  function addRun(scene, pts, over) {
    const out = [];
    for (let k = 1; k < pts.length; k++) out.push(addDuct(scene, pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1], over));
    return out;
  }
  const ductLen = (d) => Math.hypot(d.x2 - d.x1, d.y2 - d.y1);
  // Duct ends that sit on a device (they move and turn with it), or at a point.
  function ductEndsOn(scene, dev) {
    const out = [], pad = 0.6 * scene.dx;
    for (const k of scene.ducts || []) for (const which of [1, 2]) {
      const x = which === 1 ? k.x1 : k.x2, y = which === 1 ? k.y1 : k.y2;
      if (Ducts.inDevice(dev, x, y, pad) != null) out.push({ duct: k, which, x, y });
    }
    return out;
  }
  function ductEndsAt(scene, x, y, skip) {
    const out = [], tol = 0.6 * scene.dx;
    for (const k of scene.ducts || []) {
      if (k === skip) continue;
      for (const which of [1, 2]) {
        const ex = which === 1 ? k.x1 : k.x2, ey = which === 1 ? k.y1 : k.y2;
        if (Math.hypot(ex - x, ey - y) < tol) out.push({ duct: k, which, x: ex, y: ey });
      }
    }
    return out;
  }
  function setDuctEnd(e, x, y) { if (e.which === 1) { e.duct.x1 = x; e.duct.y1 = y; } else { e.duct.x2 = x; e.duct.y2 = y; } }
  // Closest point on a duct: t = 0..1 along it, d = distance from it.
  function projectOnDuct(k, x, y) {
    const ex = k.x2 - k.x1, ey = k.y2 - k.y1, L2 = ex * ex + ey * ey;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - k.x1) * ex + (y - k.y1) * ey) / L2)) : 0;
    const px = k.x1 + t * ex, py = k.y1 + t * ey;
    return { t, x: px, y: py, d: Math.hypot(x - px, y - py) };
  }
  // Cut a duct in two at a point along it, so another run can branch off there. The damper
  // stays with the first piece.
  function splitDuct(scene, k, x, y) {
    const rest = Object.assign({}, k, { id: scene.seq++, x1: x, y1: y, damper: 100 });
    k.x2 = x; k.y2 = y;
    scene.ducts.push(rest);
    return rest;
  }
  // Heights above the floor, m, for the 3D view and 3D air: where a window, door or vent sits
  // in its wall, and the bottom and top of each kind of device (depth = ceiling height).
  // Give either the thing itself (its own heights are used if it has been given any) or just its kind.
  function openingSpan(o, depth) {
    const kind = typeof o === 'string' ? o : o.kind;
    let z0, z1;
    if (kind === 'door' || kind === 'gap') { z0 = 0; z1 = Math.min(typeof o !== 'string' && o.dock ? DOCK.z1 : 2.03, depth - 0.15); }
    else if (kind === 'vent') { z0 = 0.15; z1 = 0.5; }
    else { z0 = Math.min(0.9, depth * 0.36); z1 = Math.max(z0 + 0.4, Math.min(2.1, depth - 0.3)); }
    if (typeof o !== 'string' && o.z0 != null && o.z1 != null) {
      z0 = Math.max(0, Math.min(depth - 0.1, o.z0)); z1 = Math.max(z0 + 0.1, Math.min(depth, o.z1));
    }
    return [z0, z1];
  }
  function deviceSpan(d, depth) {
    const kind = lookOf(d), span = deviceSpanOf(kind, depth);
    if (typeof d !== 'string' && d.z != null) {
      // set by hand: the same height of thing, with its bottom where it was put
      // (a sensor may be put above the ceiling, to read the attic)
      const tall = span[1] - span[0], z = Math.max(0, Math.min(Math.max(0, (kind === 'sensor' ? depth + 8 : depth) - tall), d.z));
      return [z, z + tall];
    }
    return span;
  }
  // The highest the top of a thing may be put: the ceiling. A sensor may go on up into an attic, to just under the roof.
  function deviceTop(scene, sim, d, x, y) {
    const R = sim && sim.planRoof, top = heightAt(scene, sim, x, y);      // (the ceiling of the room it is in)
    if (d.kind === 'sensor' && R && R.attic) { const c = R.cellAt(x, y); if (c >= 0 && R.cover[c] === 1) return Math.max(top, (sim.tall ? R.base[c] : scene.depth) + R.zAt(c, x, y) - 0.1); }
    return top;
  }
  // The ceiling a run of duct passes over: the tallest of the rooms along it (a run above the ceiling lies over that one).
  function ductOver(scene, sim, k) {
    if (!sim || !sim.tall) return scene.depth;
    let h = 0;
    for (let q = 0; q <= 8; q++) { const x = k.x1 + (k.x2 - k.x1) * q / 8, y = k.y1 + (k.y2 - k.y1) * q / 8, c = sim.cellAt(x, y); if (c >= 0 && sim.roomOf[c] >= 0 && sim.roomHigh[sim.roomOf[c]] > h) h = sim.roomHigh[sim.roomOf[c]]; }
    return h || topHeight(scene, sim);
  }
  // Is this sensor above the ceiling (reading the attic, not a room)?
  // (sim: the flat solver object, where rooms can have ceiling heights of their own: the ceiling is the one of the room it is over)
  const inAttic = (scene, d, sim) => d.kind === 'sensor' && d.z != null && d.z + 0.08 >= (sim ? heightAt(scene, sim, d.x, d.y) : scene.depth);
  // Where a thing is drawn, floor to top, when that is not where it meets the room's air: a rooftop unit stands on the roof.
  const seenSpan = (d, depth) => (lookOf(d) === 'rtu' ? [depth + 0.3, depth + 1.5] : deviceSpan(d, depth));
  function deviceSpanOf(kind, depth) {
    switch (kind) {
      case 'heater': case 'radiator': return [0.05, 0.65];
      case 'spaceheater': return [0, 0.45];
      case 'hwbaseboard': return [0.03, 0.25];
      case 'fireplace': return [0, 1.2];
      case 'windowac': return [0.9, 1.3];
      case 'bathfan': case 'housefan': case 'roofexhaust': return [depth - 0.06, depth + 0.02];
      case 'rtu': return [depth - 0.35, depth - 0.03];              // (for the air: the opening under it. Drawn on the roof: seenSpan)
      case 'unitheater': return [Math.max(0.4, depth - 0.95), depth - 0.35];
      case 'makeupair': return [Math.max(0.3, depth - 1.0), depth - 0.2];
      case 'bigfan': return [depth - 0.6, depth - 0.4];
      case 'process': return [0, Math.min(1.8, depth - 0.2)];
      case 'processcool': return [0, Math.min(1.9, depth - 0.2)];
      case 'fumehood': return [0, Math.min(2.35, depth - 0.1)];
      case 'dustcollector': return [0, Math.min(2.7, depth - 0.1)];
      case 'aircurtain': return [Math.min(2.1, depth - 0.45), Math.min(2.4, depth - 0.15)];
      case 'vav': return [depth + 0.06, depth + 0.46];
      case 'wallfan': return [depth - 0.6, depth - 0.2];
      case 'windowfan': return [0.95, 1.45];
      case 'washer': return [0, 1.0];
      case 'dishwasher': return [0, 0.86];
      case 'hood': return [1.6, Math.min(1.9, depth - 0.2)];
      case 'shower': return [0, Math.min(2.1, depth - 0.15)];
      case 'range': return [0, 0.92];
      case 'fridge': return [0, Math.min(1.75, depth - 0.2)];
      case 'dryer': return [0, 1.0];
      case 'tv': return [0.5, 1.2];
      case 'computer': return [0, 1.15];
      case 'light': return [depth - 0.12, depth - 0.02];
      case 'waterheater': return [0, Math.min(1.5, depth - 0.3)];
      case 'cooler': return [0.8, 1.4];
      case 'fan': return [0.2, 1.4];
      case 'supply': case 'exhaust': return [depth - 0.5, depth - 0.15];
      case 'smoke': return [0, 0.9];
      case 'person': return [0, 1.45];
      case 'rack': return [0, Math.min(2, depth - 0.2)];
      case 'heatpump': return [depth - 0.6, depth - 0.28];
      case 'ahu': return [0, Math.min(1.5, depth - 0.35)];
      case 'register': return [depth - 0.05, depth + 0.02];
      case 'sensor': return [1.42, 1.58];
      case 'baseboard': return [0.03, 0.25];
      case 'radiant': case 'well': return [0, 0.03];
      case 'riser': return [0, depth];
      case 'stove': return [0, 0.8];
      case 'ceilfan': return [depth - 0.45, depth - 0.3];
      case 'dehum': return [0, 0.6];
      case 'humid': return [0, 0.35];
      case 'appliance': return [0, Math.min(1.7, depth - 0.2)];
      default: return [0, 1];
    }
  }
  // The side view of a floor-plan building is an upright cut along a straight line across the
  // plan: dir 'x' = across the page at y = at (looking toward the top of the plan), 'y' = down
  // the page at x = at (looking toward the right). It sits on cell centres, clear of wall lines.
  const snapCut = (scene, v) => r4((Math.floor(v / scene.dx) + 0.5) * scene.dx);
  function cutOf(scene) {
    const c = scene.cut;
    if (c && (c.dir === 'x' || c.dir === 'y') && Number.isFinite(c.at)) return c;
    return defaultCut(scene, 'x');
  }
  function defaultCut(scene, dir) {
    let lo = Infinity, hi = -Infinity;
    for (const w of scene.walls) { const a = dir === 'x' ? [w.y1, w.y2] : [w.x1, w.x2]; lo = Math.min(lo, a[0], a[1]); hi = Math.max(hi, a[0], a[1]); }
    // a little past the middle of the building, which usually runs through its main rooms
    const span = dir === 'x' ? sceneH(scene) : sceneW(scene);
    return { dir, at: snapCut(scene, hi > lo ? lo + (hi - lo) * 0.62 : span / 2) };
  }
  // The ceiling over the rooms of a floor plan: its insulation value (m2.K/W). What is above it
  // is the attic or roof (roof.js), or the outdoor temperature when no roof is drawn.
  const CEILINGS = {
    r38: { label: 'R-38 insulation', rsi: 6.7 },
    r19: { label: 'R-19 insulation', rsi: 3.3 },
    bare: { label: 'No insulation (bare drywall)', rsi: 0.35 },
    set: { label: 'An R-value I type', rsi: 6.7 },
    layers: { label: 'Layers I choose', rsi: 6.7 },
    none: { label: 'A heated room above (loses nothing)', rsi: Infinity },
  };
  // (with 'set', the R-value typed is env.ceilingR, m2.K/W; with 'layers', env.ceilingLayers is the build-up, from the top down: see layersR)
  const ceilingRsi = (env) => {
    const k = env && CEILINGS[env.ceiling] ? env.ceiling : 'r38';
    if (k === 'layers' && env.ceilingLayers) return Math.max(TYPED.ceilingR[0], layersR(env.ceilingLayers).r);
    return k === 'set' && env.ceilingR > 0 ? env.ceilingR : CEILINGS[k].rsi;
  };
  // How leaky the shell of the building is. Leaks are sized the way a blower-door test sizes them:
  // the air changes an hour it takes to hold the building 50 Pa below outdoors (ACH50). That gives a
  // leakage area (at 4 Pa, with the usual flow exponent of 0.65), and the air that really passes
  // follows from the weather, by the LBL model for a one-storey house with some shelter around it:
  //   L/s = area in cm2 x sqrt(0.000145 x |indoors - outdoors, K| + 0.000174 x (wind, m/s)^2)
  // In ordinary winter weather that is about ACH50 / 20 air changes an hour.
  const LEAKS = {
    none: { label: 'Airtight: no leaks', ach50: 0 },
    tight: { label: 'Tight: new and air-sealed', ach50: 3 },
    average: { label: 'Average', ach50: 7 },
    leaky: { label: 'Leaky: older, never sealed', ach50: 12 },
    drafty: { label: 'Very leaky: old and drafty', ach50: 20 },
  };
  const leakArea = (ach50, volume) => ach50 * volume / 3600 * Math.pow(4 / 50, 0.65) / Math.sqrt(2 * 4 / AIR.rho) * 1e4;      // cm2
  // (storeys: how many the building has. The model's own figures for one, two and three storeys, in a street of
  // buildings about as tall (its shelter class 3); beyond three the first figure goes on by the height and the second
  // by the height to the power 0.4, which is how the table's three figures run)
  const LEAK_STACK = [0.000145, 0.000290, 0.000435], LEAK_WIND = [0.000174, 0.000231, 0.000271];
  const leakCoef = (storeys) => { const n = Math.max(1, Math.round(storeys || 1)); return n <= 3 ? [LEAK_STACK[n - 1], LEAK_WIND[n - 1]] : [LEAK_STACK[0] * n, LEAK_WIND[0] * Math.pow(n, 0.4)]; };
  const leakFlow = (area, dT, wind, storeys) => { const k = leakCoef(storeys); return area * Math.sqrt(k[0] * Math.abs(dT) + k[1] * wind * wind) / 1000; };           // m3/s
  // What is under the floor of a floor plan, and the heat that goes down through it. The space below
  // is not drawn: it is taken to sit part of the way (`share`) from the rooms to the outdoor
  // temperature, which gives a loss per m2 of floor to outdoors. A slab on the ground loses its heat
  // around its edge instead: so many watts per metre of outside wall and kelvin (the F-factor of the
  // heat-loss handbooks), taken from the strip of floor along those walls.
  const FLOORS = {
    none: { label: 'A heated room below (loses nothing)' },
    crawl19: { label: 'Crawl space, floor insulated (R-19)', rsi: 3.3, share: 0.9, air: 0.5, bare: 'crawl', short: 'Crawl space', crawl: true },
    crawl: { label: 'Crawl space, floor not insulated', rsi: 0.35, share: 0.75, air: 0.5, short: 'Crawl space', crawl: true },
    basement: { label: 'Unheated basement, floor not insulated', rsi: 0.35, share: 0.5, air: 0.5, short: 'Unheated basement' },
    slabIns: { label: 'Slab on the ground, edge insulated', edge: 0.85 },
    slab: { label: 'Slab on the ground, not insulated', edge: 1.26 },
  };
  // The ground under a crawl space or basement. In winter a building draws its air in low and lets it out high,
  // so about half of the air that leaks in comes up through the floor (`air` above; building-science field work puts
  // it at 40 to 60%). Over damp bare earth that air has taken up the ground's moisture: it arrives holding what
  // air at the ground's temperature can hold, whatever the outdoor air holds. (The deep ground sits near the
  // year's average outdoor temperature.) So such a home stays damp through a dry winter, and in a humid summer
  // the cool ground takes water out of the incoming air. Only the moisture is changed: the air's heat is still
  // reckoned from the outdoor temperature.
  const GROUNDS = { dry: { label: 'Dry or covered ground' }, damp: { label: 'Damp bare earth' } };
  // the air a leak brings in holds this much water (kg/kg): outdoor air, or part of it by way of the damp ground
  const leakHumidity = (wOut, ground) => (ground ? wOut + ground.share * (psy.wSat(ground.t) - wOut) : wOut);
  // A floor over a crawl space or a basement by its R-value (`floorR` beside `floor`, on the building's conditions or
  // on a room's tag; m2.K/W, the floor alone, framing and all, without its air films). The space under a better
  // floor gets less of the building's heat and sits nearer to outdoors: its share goes by the square root of what
  // the floor passes, from the bare floor's figure (which puts R-19 over a crawl space at 0.90, as listed).
  // floorOf({ floor, floorR }) gives the entry the sums use: one of FLOORS, or one made for that R-value (the same
  // object every time, so floors can be told apart by it).
  const floorsTyped = new Map();
  function floorOf(o) {
    const key = o && own(FLOORS, o.floor) ? o.floor : 'none', f = FLOORS[key], r = o ? typed('floorR', o.floorR) : null;
    if (!r || f.rsi == null) return f;
    const id = key + '|' + r.toFixed(4);
    let got = floorsTyped.get(id);
    if (!got) {
      const b = FLOORS[f.bare || key], u0 = 1 / (b.rsi + 2 / FILM_STILL), u = 1 / (r + 2 / FILM_STILL);
      got = { label: f.short + ', floor of a typed R-value', short: f.short, rsi: r, share: Math.min(0.98, 1 - (1 - b.share) * Math.sqrt(u / u0)), air: f.air, typed: true, kind: key, crawl: !!f.crawl };
      floorsTyped.set(id, got);
    }
    return got;
  }
  // Constructions in words: the page, the report to print and two versions side by side say them the same way.
  // (us: feet and inches on screen; rv: writes an R-value in the units on screen)
  const thinLen = (t, us) => {
    if (!us) return (t < 0.0095 ? Math.round(t * 1e4) / 10 : Math.round(t * 1000)) + ' mm';
    const s = Math.max(1, Math.round(t / IN * 16)), whole = Math.floor(s / 16);
    let f = s % 16, d = 16;
    while (f && f % 2 === 0) { f /= 2; d /= 2; }
    return (whole ? whole + (f ? ' ' : '') : '') + (f ? f + '/' + d : '') + ' in';
  };
  const layersText = (layers, us) => (layers || []).map((l) => {
    const m = LAYER_MATS[l.m] || LAYER_MATS.drywall, f = m.fill && own(FRAMING, l.fr) ? FRAMING[l.fr] : null;
    return m.label + (m.rsi != null && !m.fill ? '' : ', ' + thinLen(l.t, us)) + (f ? ', ' + f.label.charAt(0).toLowerCase() + f.label.slice(1) : '');
  }).join('; ');
  const ceilingText = (o, rv, us) => (o.ceiling === 'set' ? 'Insulation of ' + rv(ceilingRsi(o)) + ' (typed)'
    : o.ceiling === 'layers' ? rv(ceilingRsi(o)) + ', from its layers: ' + layersText(o.ceilingLayers, us) : (CEILINGS[o.ceiling] || CEILINGS.r38).label);
  const floorText = (o, rv) => { const f = floorOf(o); return f.typed ? f.short + ', floor of ' + rv(f.rsi) + ' (typed)' : f.label; };
  const FLOOR_STRIP = 1.0;      // m of floor along the outside walls that a slab's edge loss is taken from
  const floorU = (f) => (f && f.rsi != null ? f.share / (f.rsi + 2 / FILM_STILL) : 0);      // W/m2.K, to the outdoor temperature
  const wallById = (scene, id) => scene.walls.find((w) => w.id === id);
  const wallLen = (w) => Math.hypot(w.x2 - w.x1, w.y2 - w.y1);

  // Thickness as drawn on the grid: an even number of cells, at least two, so a
  // wall centred on a grid line is symmetric and diagonal walls stay airtight.
  // On the big cells (see FIELDS) a wall is whole cells nearest its thickness, at least one: a wall
  // of 8 in on cells of 1 ft is one cell.
  function rasterHalf(t, dx) {
    const n = dx > COARSE ? Math.max(1, Math.round(t / dx - 1e-6)) : Math.max(2, 2 * Math.round(t / (2 * dx) + 1e-6));
    return n * dx / 2;
  }
  // The line a wall is put on the grid by. A wall square to the grid is moved sideways, by half a cell at
  // most, to where its cells are evenly about it: through the middle of the cell it runs in when it is an
  // odd number of cells thick, onto the nearest line between cells when even. So it always comes out as
  // thick as rasterHalf says, wherever it was drawn. A slanted wall stays where it is.
  function rasterLine(w, dx) {
    const horiz = Math.abs(w.y2 - w.y1) < 1e-9, vert = Math.abs(w.x2 - w.x1) < 1e-9;
    if (horiz === vert) return w;
    const odd = Math.round(2 * rasterHalf(w.t, dx) / dx) % 2 === 1;
    const to = (v) => (odd ? (Math.floor(v / dx + 1e-6) + 0.5) * dx : Math.round(v / dx) * dx);
    return horiz ? { x1: w.x1, y1: to(w.y1), x2: w.x2, y2: to(w.y1), t: w.t } : { x1: to(w.x1), y1: w.y1, x2: to(w.x1), y2: w.y2, t: w.t };
  }

  // Closest point on a wall's centre line: s = distance along, d = distance from.
  function projectOnWall(w, x, y) {
    const L = wallLen(w);
    if (L < 1e-9) return { s: 0, d: Math.hypot(x - w.x1, y - w.y1), perp: 0, L };
    const ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L;
    const rx = x - w.x1, ry = y - w.y1;
    const sRaw = rx * ux + ry * uy, perp = rx * uy - ry * ux;
    const s = Math.max(0, Math.min(L, sRaw));
    return { s, sRaw, perp, d: Math.hypot(rx - s * ux, ry - s * uy), L };
  }
  function pointInDevice(d, x, y, pad) {
    const a = d.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const rx = x - d.x, ry = y - d.y;
    const lx = rx * c + ry * s, ly = -rx * s + ry * c;
    pad = pad || 0;
    return Math.abs(lx) < d.w / 2 + pad && Math.abs(ly) < d.h / 2 + pad;
  }

  // ---- weather ---------------------------------------------------------------------
  // Steady, a day-and-night cycle, or recorded readings. weatherAt gives the weather at
  // t seconds after Restart: outdoor temperature and humidity, wind, snowfall, rain, sun.
  const COMPASS = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
  function normWeather(w) {
    const out = { mode: 'steady', startHour: 8, swing: 5 };
    if (!w || typeof w !== 'object') return out;
    if (w.mode === 'daily' || w.mode === 'recorded') out.mode = w.mode;
    out.startHour = num(w.startHour, 8, 0, 24); out.swing = num(w.swing, 5, 0, 25);
    if (Array.isArray(w.series)) {
      // recorded readings: seconds from the start, then whatever was measured
      out.series = w.series.slice(0, 20000).map((r) => {
        const q = { t: num(r.t, 0, 0, 1e9), tout: num(r.tout, 0, -60, 60) };
        for (const k of ['rh', 'wind', 'sun']) if (r[k] != null && Number.isFinite(Number(r[k]))) q[k] = Number(r[k]);
        return q;
      }).sort((a, b) => a.t - b.t);
    }
    if (out.mode === 'recorded' && !(out.series && out.series.length)) out.mode = 'steady';
    return out;
  }
  function weatherAt(scene, t) {
    const env = scene.env, wx = env.weather || {}, mode = wx.mode || 'steady', section = scene.mode === 'section';
    const clock = (wx.startHour == null ? 8 : wx.startHour) + t / 3600, hour = ((clock % 24) + 24) % 24;
    const w = {
      mode, hour, day: Math.floor(clock / 24) + 1, tout: env.tout, rhOut: env.rhOut == null ? 60 : env.rhOut, wind: env.wind || 0, windFrom: env.windFrom || 'W',
      snowfall: env.snowfall || 0, rain: env.rain || 0, sun: env.sun || 0, skyLoss: env.clearSky ? 70 : 0,
    };
    let across = env.sunAngle == null ? 60 : env.sunAngle;         // side view: 0 low on the left, 90 overhead, 180 low on the right
    let az = COMPASS[env.sunFrom] == null ? 180 : COMPASS[env.sunFrom], height = env.sunHeight == null ? 35 : env.sunHeight;
    const byClock = () => {
      // the sun rises at 6 and sets at 18, strongest and highest at noon
      const up = hour > 6 && hour < 18, f = up ? Math.sin(Math.PI * (hour - 6) / 12) : 0;
      across = 180 * (hour - 6) / 12; az = 90 + 180 * (hour - 6) / 12; height = Math.max(3, height * f);
      return up ? Math.pow(f, 0.35) : 0;
    };
    if (mode === 'daily') {
      w.tout = env.tout + (wx.swing || 0) * Math.cos(2 * Math.PI * (hour - 15) / 24);   // warmest mid-afternoon, coldest before dawn
      w.sun = (env.sun || 0) * byClock();
    } else if (mode === 'recorded' && wx.series && wx.series.length) {
      const sr = wx.series;
      let b = 0;
      while (b < sr.length - 1 && sr[b + 1].t <= t) b++;
      const p0 = sr[b], p1 = sr[Math.min(sr.length - 1, b + 1)], f = p1.t > p0.t ? Math.max(0, Math.min(1, (t - p0.t) / (p1.t - p0.t))) : 0;
      const mix = (k, d) => (p0[k] == null ? d : p0[k] + ((p1[k] == null ? p0[k] : p1[k]) - p0[k]) * f);
      w.tout = mix('tout', env.tout); w.rhOut = mix('rh', w.rhOut); w.wind = Math.max(0, mix('wind', w.wind));
      const day = byClock();
      w.sun = p0.sun == null ? (env.sun || 0) * day : Math.max(0, mix('sun', 0)) * (day > 0 ? 1 : 0);
    }
    // which way the light travels across the picture, and how strong it is there
    if (section) {
      const a = across * Math.PI / 180;
      w.sunDx = Math.cos(a); w.sunDy = Math.sin(a); w.sunPlane = across > 0 && across < 180 ? w.sun : 0; w.sunAcross = across;
    } else {
      const a = az * Math.PI / 180, e = height * Math.PI / 180;
      w.sunDx = -Math.sin(a); w.sunDy = Math.cos(a); w.sunPlane = w.sun * Math.cos(e); w.reach = 1.2 / Math.tan(e); w.sunAz = az; w.sunHeight = height;
    }
    if (!(w.sunPlane > 0)) w.sunPlane = 0;
    return w;
  }

  function windBc(scene, ws, from) {
    const section = scene.mode === 'section';
    const bc = { l: BC_OPEN, r: BC_OPEN, t: BC_OPEN, b: section ? BC_CLOSED : BC_OPEN, ul: 0, ur: 0, vt: 0, vb: 0 };
    if (ws > 0) {
      if (from === 'E') { bc.r = BC_INFLOW; bc.ur = -ws; }
      else if (from === 'N' && !section) { bc.t = BC_INFLOW; bc.vt = ws; }
      else if (from === 'S' && !section) { bc.b = BC_INFLOW; bc.vb = -ws; }
      else { bc.l = BC_INFLOW; bc.ul = ws; }
    }
    return bc;
  }
  function weatherScalars(sim, w) {
    sim.weather = w;
    sim.tout = w.tout;
    sim.humOut = psy.wFromRh(w.tout, w.rhOut / 100);
    sim.snowfall = w.snowfall * sim.snowDensity / 3600;   // kg of water per m2 per second
    sim.rain = w.rain / 3600;
    sim.skyLoss = w.skyLoss;
  }

  function applyEnv(scene, sim) {
    const section = scene.mode === 'section';
    sim.gravity = section;
    sim.depth = scene.depth;
    // In plan view the vertical convection that mixes a real room is not
    // resolved, so heat and tracers get a background diffusivity instead.
    // Seen from above there is no up and down, so the slow overturning that mixes the air of a real
    // room is missing. A background mixing stands in for it. 0.04 m2/s is what room air does by
    // itself (speeds of 0.1 m/s over a metre or so); with it, a still room loses heat within about
    // 5% of the hand sum of its walls and windows (with the earlier 0.006 it lost 20% too little,
    // because the air by the walls stayed cooler than the room). Capped where the fine grid needs it.
    sim.mixing = section ? 0 : Math.min(0.04, 0.2 * sim.dx * sim.dx / SIM_DT);
    const w = weatherAt(scene, sim.time);
    weatherScalars(sim, w);
    // (a basement: what lies outside its walls is ground, at the ground's temperature, and no wind blows there)
    const below = isBasement(scene);
    sim.tgnd = below ? groundNear(scene.env) : null;
    sim.fieldWind = below ? 0 : w.wind;
    sim.bc = windBc(scene, sim.fieldWind, w.windFrom);
    sim.windSpeed = w.wind; sim.windFrom = w.windFrom;
  }

  // Bring the weather up to date for the current time. Cheap enough to call every frame:
  // the wind and the sun are only redone when they have changed.
  function applyWeather(scene, sim, force) {
    const w = weatherAt(scene, sim.time);
    weatherScalars(sim, w);
    const below = isBasement(scene), wind = below ? 0 : w.wind, was = sim.fieldWind == null ? sim.windSpeed : sim.fieldWind;      // (the wind over the field: none round a basement)
    sim.tgnd = below ? groundNear(scene.env) : null;
    if (w.windFrom !== sim.windFrom || (wind > 0) !== (was > 0)) {
      sim.bc = windBc(scene, wind, w.windFrom); sim.rebuild();   // the wind turned, started or stopped
    } else if (Math.abs(wind - was) > 0.01) {
      const b = windBc(scene, wind, w.windFrom);
      sim.setInflow(b.ul, b.ur, b.vt, b.vb);
    }
    sim.fieldWind = wind;
    sim.windSpeed = w.wind; sim.windFrom = w.windFrom;
    // the sun: again when it has moved or changed, when the layout has, and every two minutes (snow comes and goes)
    const key = Math.round(w.sunPlane / 5) + '|' + Math.round(Math.atan2(w.sunDy, w.sunDx) * 60) + '|' + w.skyLoss;
    if (force || key !== sim.sunKey || Math.abs(sim.time - (sim.sunAt || 0)) > 120) {
      sim.sunPower = sim.castSun(w.sunDx, w.sunDy, below ? 0 : w.sunPlane, { plan: scene.mode !== 'section', reach: w.reach });      // (no sun reaches a basement's walls)
      sim.sunKey = key; sim.sunAt = sim.time;
    }
    return w;
  }

  // The cells of a wall that an opening in it takes. w: the wall's raster line (rasterLine); half: rasterHalf.
  // On the ordinary cells: every cell of the wall whose middle is within the opening's width. On the big
  // cells an opening can be narrower than a cell, or fall between two middles: there it takes the whole
  // cells along the wall nearest its width (at least one), nearest its middle, and `share` is its real
  // width over the width it was given (1 on the ordinary cells).
  function openingCells(sim, w, o, half) {
    const { nx, ny, dx } = sim, L = wallLen(w), ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L;
    const a = o.pos - o.w / 2, b = o.pos + o.w / 2, pad = dx > COARSE ? dx : 0;
    const ax = w.x1 + ux * a, ay = w.y1 + uy * a, bx = w.x1 + ux * b, by = w.y1 + uy * b;
    const ci = (v) => Math.max(0, Math.min(nx - 1, v)), cj = (v) => Math.max(0, Math.min(ny - 1, v));
    const i0 = ci(Math.floor((Math.min(ax, bx) - half - pad) / dx)), i1 = ci(Math.ceil((Math.max(ax, bx) + half + pad) / dx));
    const j0 = cj(Math.floor((Math.min(ay, by) - half - pad) / dx)), j1 = cj(Math.ceil((Math.max(ay, by) + half + pad) / dx));
    const cells = [], near = [];
    for (let j = j0; j <= j1; j++) {
      const py = (j + 0.5) * dx;
      for (let i = i0; i <= i1; i++) {
        const rx = (i + 0.5) * dx - w.x1, ry = py - w.y1;
        const s = rx * ux + ry * uy, perp = Math.abs(rx * uy - ry * ux);
        if (!(perp < half - EPS)) continue;
        if (pad) { if (s > dx / 2 - EPS && s < L - dx / 2 + EPS) near.push({ c: i + j * nx, s }); }      // (never the cell at a wall's end: that is the corner)
        else if (s > a + EPS && s < b - EPS) cells.push(i + j * nx);
      }
    }
    if (!pad) return { cells, share: 1 };
    const square = Math.abs(ux) > 0.999 || Math.abs(uy) > 0.999;
    if (!square) {
      // a slanted wall's cells are not in rows along it: those within the width, or else the nearest one
      for (const q of near) if (q.s > a + EPS && q.s < b - EPS) cells.push(q.c);
      if (!cells.length && near.length) cells.push(near.reduce((m, q) => (Math.abs(q.s - o.pos) < Math.abs(m.s - o.pos) ? q : m)).c);
      return { cells, share: 1 };
    }
    // rows of cells along the wall (one row for each cell of its thickness), by how far along they are
    const rows = new Map();
    for (const q of near) { const k = Math.round(q.s / dx * 2); if (!rows.has(k)) rows.set(k, { s: q.s, cells: [] }); rows.get(k).cells.push(q.c); }
    // (nearest the middle first; two rows equally near, to a millionth of a cell: the one nearer the wall's start,
    //  so the same layout in feet and in metres takes the same cells)
    const far = (r) => Math.round(Math.abs(r.s - o.pos) / dx * 1e6);
    const order = Array.from(rows.values()).sort((p, q) => far(p) - far(q) || p.s - q.s);
    const want = Math.max(1, Math.round(o.w / dx - 1e-6)), take = order.slice(0, want);
    for (const r of take) for (const c of r.cells) cells.push(c);
    return { cells, share: take.length ? o.w / (take.length * dx) : 1 };
  }

  // Turn the layout into grid cells and sources, then rebuild the solver.
  // opts.forceClosed treats every opening as closed (used to find the rooms).
  function rasterize(scene, sim, opts) {
    opts = opts || {};
    sim.redo = false;
    const { nx, ny, dx, n } = sim;
    const { solid, tag, kCond, rhoCp } = sim;
    solid.fill(0); tag.fill(0); kCond.fill(AIR.k); rhoCp.fill(AIR.rhoCp);
    sim.absorb.fill(0.6); sim.trans.fill(0);
    const gap = new Uint8Array(n);   // cells of open windows and doors
    const shut = [];                 // cells of shut ones, with what each passes (for rooms taller or lower than the building's ceiling: setHeights)
    const owner = new Int16Array(n).fill(-1);   // which wall each solid cell came from
    const clampI = (v) => Math.max(0, Math.min(nx - 1, v));
    const clampJ = (v) => Math.max(0, Math.min(ny - 1, v));

    for (let wi = 0; wi < scene.walls.length; wi++) {
      const w0 = scene.walls[wi], w = rasterLine(w0, dx);
      const m = MATERIALS[w0.mat] || MATERIALS.insulated;
      const half = rasterHalf(w.t, dx), h2 = (half - EPS) * (half - EPS);
      // the grid may draw the wall thicker than it is: keep its R-value and heat capacity
      const drawn = 2 * half;
      const rcEff = Math.max(wallCap(w0), 2.0e3) / drawn;
      // (the cap keeps the explicit conduction step stable for thin, very conductive walls)
      const kEff = Math.min(drawn / wallR(w0), 0.1 * rcEff * dx * dx / SIM_DT);
      const i0 = clampI(Math.floor((Math.min(w.x1, w.x2) - half) / dx)), i1 = clampI(Math.ceil((Math.max(w.x1, w.x2) + half) / dx));
      const j0 = clampJ(Math.floor((Math.min(w.y1, w.y2) - half) / dx)), j1 = clampJ(Math.ceil((Math.max(w.y1, w.y2) + half) / dx));
      const ex = w.x2 - w.x1, ey = w.y2 - w.y1, L2 = ex * ex + ey * ey;
      for (let j = j0; j <= j1; j++) {
        const py = (j + 0.5) * dx;
        for (let i = i0; i <= i1; i++) {
          const px = (i + 0.5) * dx;
          let t = L2 > 0 ? ((px - w.x1) * ex + (py - w.y1) * ey) / L2 : 0;
          if (t < 0) t = 0; else if (t > 1) t = 1;
          const qx = px - (w.x1 + t * ex), qy = py - (w.y1 + t * ey);
          if (qx * qx + qy * qy < h2) {
            const c = i + j * nx;
            solid[c] = 1; tag[c] = m.tag; kCond[c] = kEff; rhoCp[c] = rcEff; owner[c] = wi;
            sim.absorb[c] = m.sun == null ? 0.6 : m.sun; sim.trans[c] = 0;
          }
        }
      }
    }

    // a basement: a window or a door in one of its outside walls is in the part that stands out of the ground (or in
    // a well dug for it). The grid leaves the wall whole there, and what the opening passes goes to the outdoor air
    // (basementShell); it stays shut.
    const belowB = isBasement(scene) ? basementOf(scene) : null, belowFoot = belowB ? planFoot(scene) : null, belowOpens = [];
    const byGround = (c) => { const i = c % nx, j = (c / nx) | 0; return i === 0 || j === 0 || i === nx - 1 || j === ny - 1 || !belowFoot[c - 1] || !belowFoot[c + 1] || !belowFoot[c - nx] || !belowFoot[c + nx]; };
    for (const o of scene.openings.concat(throughOpenings(scene))) {
      const w0 = wallById(scene, o.wall);
      if (!w0) continue;
      const w = rasterLine(w0, dx), L = wallLen(w);
      if (L < 1e-9) continue;
      const half = rasterHalf(w.t, dx);
      if (belowB && !o.through) { const cs = openingCells(sim, w, o, half).cells; if (cs.some(byGround)) { if (o.kind !== 'gap') belowOpens.push({ o, cells: cs, w0 }); continue; } }
      const isOpen = o.open && !opts.forceClosed;
      // a shut vent is a thin louvre: it stops air but hardly insulates
      const pass = shutOf(o), cond = pass.c;
      // (share: on the big cells an opening is whole cells; shut, it passes the heat and the sun of its real width)
      const { cells, share } = openingCells(sim, w, o, half);
      // an air curtain over an open doorway: only the middle part of it passes air (openShare), at least one cell
      const part = isOpen && !o.through ? openShare(scene, o) : 1;
      let through = null;
      if (part < 1 && cells.length > 1) {
        through = new Set(openingCells(sim, w, Object.assign({}, o, { w: o.w * part }), half).cells.filter((c) => cells.includes(c)));
        if (!through.size) { let best = cells[0], bd = Infinity; for (const c of cells) { const q = Math.hypot(((c % nx) + 0.5) * dx - (w.x1 + (w.x2 - w.x1) * o.pos / L), (((c / nx) | 0) + 0.5) * dx - (w.y1 + (w.y2 - w.y1) * o.pos / L)); if (q < bd) { bd = q; best = c; } } through.add(best); }
      }
      for (const c of cells) {
        if (isOpen && (!through || through.has(c))) { solid[c] = 0; tag[c] = 0; kCond[c] = AIR.k; rhoCp[c] = AIR.rhoCp; gap[c] = 1; }
        else {
          solid[c] = 1; tag[c] = o.kind === 'door' ? TAG_DOOR : o.kind === 'vent' ? TAG_VENT : TAG_WINDOW;
          kCond[c] = cond * 2 * half * share;
          rhoCp[c] = pass.rhoCp;
          sim.absorb[c] = 0.6; sim.trans[c] = pass.sun > 0 ? Math.min(1, pass.sun * share) : 0;
          shut.push({ c, cond: cond * share, wall: 1 / wallR(w0), thick: 2 * half });
        }
      }
    }

    // devices -> sources
    applyEnv(scene, sim);
    findRooms(sim, gap);
    const roomOf = sim.roomOf;
    sim.clearSources();
    sim.join = null;      // (what joinStoreys added went with the sources)
    dropSlabs(sim);       // (and the heat through the floor between storeys: slabHeat sets it up again)
    setHeights(scene, sim, gap, owner, shut);
    // the ceiling over the rooms, and the roof and attic above it (floor plans)
    { const st = storeyMasks(scene); sim.storeys = st.n; sim.storey = st.k; sim.over = st.over; sim.under = st.under; sim.above = storeysAbove(scene); }      // (a building of several storeys: what is right above and below this one)
    if (scene.mode === 'plan') {
      let R = sim.planRoof;
      if (!R || R.nx !== nx || R.ny !== ny || R.dx !== dx) R = sim.planRoof = new Roof.Roof(nx, ny, dx);
      // (a basement has no roof: what sticks out past the storey above it is taken as under a terrace)
      R.build(scene.roof, sim, { ceilRsi: ceilingRsi(scene.env), roomCeil: roomShells(scene, sim).ceil, depth: scene.depth, roomHigh: sim.tall ? sim.roomHigh : null, covered: belowB ? new Uint8Array(n).fill(1) : sim.over });
      const list = [];
      for (let c = 0; c < n; c++) { const u = R.ceilU[c]; sim.topH[c] = u > 0 ? u / sim.depth : 0; if (u > 0) list.push(c); }
      sim.topCells = Int32Array.from(list);
      R.publish(sim);
    } else { sim.planRoof = null; sim.topH.fill(0); sim.topCells = new Int32Array(0); }
    shellLosses(scene, sim);
    sim.below = null;
    if (belowB) basementShell(scene, sim, owner, belowB, belowOpens);
    const portals = [];
    const NU = nx + 1;
    const fu = [], fuv = [], fv = [], fvv = [];
    const uSeen = new Uint8Array(sim.nu), vSeen = new Uint8Array(sim.nv);
    let totalPower = 0;
    // thermostat units keep the output they had, so an edit does not kick them
    const prevOut = new Map((sim.units || []).map((u) => [u.id, u.out])), units = [], hunits = [];
    // The air cells a device covers. A vent or register set in or against a wall works on the
    // room side of that wall; an exhaust there blows what it takes out onto the other side.
    const cellsOf = (d) => {
      const ang = d.angle * Math.PI / 180, ca = Math.cos(ang), sa = Math.sin(ang);
      const rad = Math.hypot(d.w, d.h) / 2;
      const i0 = clampI(Math.floor((d.x - rad) / dx)), i1 = clampI(Math.ceil((d.x + rad) / dx));
      const j0 = clampJ(Math.floor((d.y - rad) / dx)), j1 = clampJ(Math.ceil((d.y + rad) / dx));
      let cells = [];
      const inWall = [];
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const c = i + j * nx;
          const rx = (i + 0.5) * dx - d.x, ry = (j + 0.5) * dx - d.y;
          if (Math.abs(rx * ca + ry * sa) < d.w / 2 - EPS && Math.abs(-rx * sa + ry * ca) < d.h / 2 - EPS) (solid[c] ? inWall : cells).push(c);
        }
      }
      // (on the big cells a thing can be smaller than a cell and cover no cell's middle: it has the cell it stands in)
      if (!cells.length && !inWall.length) { const c = sim.cellAt(d.x, d.y); if (c >= 0) (solid[c] ? inWall : cells).push(c); }
      let outlet = null;
      if (dx > COARSE && !cells.length && inWall.length && d.kind !== 'exhaust' && d.kind !== 'supply' && d.kind !== 'register') {
        // (the wall's cell can reach half a cell past the wall as drawn, under a thing hung on it: the nearest air cell beside it)
        let best = -1, bd = Infinity;
        for (const wc of inWall) {
          const i = wc % nx, j = (wc / nx) | 0;
          for (const [a, b] of [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]) {
            if (a < 0 || b < 0 || a >= nx || b >= ny || solid[a + b * nx]) continue;
            const q = Math.hypot((a + 0.5) * dx - d.x, (b + 0.5) * dx - d.y);
            if (q < bd) { bd = q; best = a + b * nx; }
          }
        }
        if (best >= 0) cells = [best];
      }
      if ((d.kind === 'exhaust' || d.kind === 'supply' || d.kind === 'register') && inWall.length) {
        const near = new Set(cells);
        for (const wc of inWall) {
          const i = wc % nx, j = (wc / nx) | 0;
          if (i > 0 && !solid[wc - 1]) near.add(wc - 1);
          if (i < nx - 1 && !solid[wc + 1]) near.add(wc + 1);
          if (j > 0 && !solid[wc - nx]) near.add(wc - nx);
          if (j < ny - 1 && !solid[wc + nx]) near.add(wc + nx);
        }
        const inside = [], outside = [];
        for (const c of near) { if (roomOf[c] >= 0) inside.push(c); else if (roomOf[c] === -2) outside.push(c); }
        if (inside.length) {
          cells = inside;
          if (d.kind === 'exhaust' && outside.length) outlet = outside;
        } else if (!cells.length) cells = outside;
      }
      return { cells, outlet };
    };
    // How wide the air a thing blows is, across the way it blows: its own width, or on the big cells the
    // width of the cells it has there, which can be more. The speed it is given carries the same push.
    const acrossOf = (cells, deg, h) => {
      if (!(dx > COARSE) || !cells.length) return h;
      const a = deg * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
      let lo = Infinity, hi = -Infinity;
      for (const c of cells) { const t = -((c % nx) + 0.5) * dx * sa + (((c / nx) | 0) + 0.5) * dx * ca; if (t < lo) lo = t; if (t > hi) hi = t; }
      return Math.max(h, hi - lo + dx * Math.max(Math.abs(ca), Math.abs(sa)));
    };
    // air pushed along at a set speed through these cells (fans, and the throw of vents)
    const blow = (cells, tu, tv) => {
      for (const c of cells) {
        const i = c % nx, j = (c / nx) | 0;
        for (const f of [i + j * NU, i + 1 + j * NU]) if (!uSeen[f]) { uSeen[f] = 1; fu.push(f); fuv.push(tu); }
        for (const f of [c, c + nx]) if (!vSeen[f]) { vSeen[f] = 1; fv.push(f); fvv.push(tv); }
      }
    };
    // A fan set through a wall: one row of faces across its hole is held at the speed that carries its set flow
    // (so it moves that flow whatever the hole's size on the grid), as 3D air holds the faces of its hole. Where
    // its air has no way round, the pressures stall it (airNetwork). In a slanted wall the fan only pushes the air, as before.
    const holes = new Map(throughOpenings(scene).map((o) => [-o.id, o])), heldFans = [], airFlows = [];
    const holdThrough = (d, ang) => {
      const o = holes.get(d.id), w0 = o && wallById(scene, o.wall);
      if (!w0 || !(d.thru > 0)) return false;
      const w = rasterLine(w0, dx), L = wallLen(w), ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L;
      // (on the big cells the hole is the cells openingCells gave it: the faces across those)
      const big = dx > COARSE, hole = big ? openingCells(sim, w, o, rasterHalf(w.t, dx)).cells : null;
      const alongX = Math.abs(ux) > 0.999, alongY = Math.abs(uy) > 0.999;
      if (!alongX && !alongY) return false;
      const sgn = Math.sign(alongX ? Math.sin(ang) : Math.cos(ang));
      if (!sgn || Math.abs(alongX ? Math.sin(ang) : Math.cos(ang)) < 0.5) return false;
      const a = o.pos - o.w / 2, b = o.pos + o.w / 2, faces = [];
      if (alongX) {
        const x0 = Math.min(w.x1 + ux * a, w.x1 + ux * b), x1 = Math.max(w.x1 + ux * a, w.x1 + ux * b), j0 = Math.round(w.y1 / dx);
        const cols = big ? new Set(hole.map((c) => c % nx)) : null, ia = big ? Math.min(...cols) : Math.round(x0 / dx), ib = big ? Math.max(...cols) + 1 : Math.round(x1 / dx);
        for (const j of [j0, j0 - 1, j0 + 1]) {
          faces.length = 0;
          if (j < 1 || j >= ny) continue;
          for (let i = ia; i < ib; i++) if ((!cols || cols.has(i)) && i >= 0 && i < nx && !solid[i + (j - 1) * nx] && !solid[i + j * nx]) faces.push(i + j * nx);
          if (faces.length) break;
        }
        if (!faces.length) return false;
        for (const f of faces) sim.heldV.set(f, sgn * d.thru / (faces.length * dx * sim.depth));
        heldFans.push({ id: d.id, q: d.thru, pmax: fanPmax(d), v: faces.slice(), sgn });
      } else {
        const y0 = Math.min(w.y1 + uy * a, w.y1 + uy * b), y1 = Math.max(w.y1 + uy * a, w.y1 + uy * b), i0 = Math.round(w.x1 / dx);
        const rws = big ? new Set(hole.map((c) => (c / nx) | 0)) : null, ja = big ? Math.min(...rws) : Math.round(y0 / dx), jb = big ? Math.max(...rws) + 1 : Math.round(y1 / dx);
        for (const i of [i0, i0 - 1, i0 + 1]) {
          faces.length = 0;
          if (i < 1 || i >= nx) continue;
          for (let j = ja; j < jb; j++) if ((!rws || rws.has(j)) && j >= 0 && j < ny && !solid[i - 1 + j * nx] && !solid[i + j * nx]) faces.push(i + j * NU);
          if (faces.length) break;
        }
        if (!faces.length) return false;
        for (const f of faces) sim.heldU.set(f, sgn * d.thru / (faces.length * dx * sim.depth));
        heldFans.push({ id: d.id, q: d.thru, pmax: fanPmax(d), u: faces.slice(), sgn });
      }
      return true;
    };
    const net = ductsOf(scene, sim), warmed = [];      // (warmed: make-up air units, see updateLeak)
    // the wells in this storey's floor (joinStoreys): the room cells each takes
    sim.wells = [];
    for (const d of scene.devices) if (d.kind === 'well' && d.on !== false) { const cells = cellsOf(d).cells.filter((c) => roomOf[c] >= 0); if (cells.length) sim.wells.push({ id: d.id, cells, w: Math.min(d.w, d.h), d: Math.max(d.w, d.h) }); }
    for (const d of scene.devices) {
      const def = DEVICES[d.kind];
      if (!d.on || !def || def.passive) continue;
      if (d.kind === 'register' || d.kind === 'vav' || (d.kind === 'ahu' && net.byDev.has(d.id))) continue;   // worked out with the ducts, below
      const ang = d.angle * Math.PI / 180, ca = Math.cos(ang), sa = Math.sin(ang);
      const { cells, outlet } = cellsOf(d);
      if (!cells.length) continue;
      const vol = cells.length * dx * dx * sim.depth;   // m3
      // A dust collector that hands its cleaned air back to the room moves no air in or out of the building: it
      // takes its air in at its back half and lets it out at its front, with the share of the smoke it does not catch.
      let recirc = null;
      if (d.back && d.flow < 0 && lookOf(d) === 'dustcollector') {
        const front = [], rear = [];
        for (const c of cells) (((c % nx) + 0.5) * dx - d.x) * ca + ((((c / nx) | 0) + 0.5) * dx - d.y) * sa >= 0 ? front.push(c) : rear.push(c);
        if (!front.length || !rear.length) {
          // (smaller than two cells: the air comes out in the cell ahead of it)
          const c = sim.cellAt(d.x + ca * (d.w / 2 + dx), d.y + sa * (d.w / 2 + dx));
          rear.length = 0; front.length = 0;
          if (c >= 0 && !solid[c] && !cells.includes(c)) { for (const q of cells) rear.push(q); front.push(c); }
        }
        if (front.length && rear.length) recirc = { from: rear, to: front, q: -d.flow };
      }
      const flow = recirc ? 0 : d.flow || 0, smoke = d.smoke || 0, co2 = d.co2 || 0, moist = d.moist || 0;
      // A unit given by its airflow and outlet speed. Its real outlet is small and fast; here it
      // spans the whole slice, so it blows at the speed that gives the same push (momentum
      // flux, flow x outlet speed). That push is what stirs the room.
      // (a ceiling fan blows down: seen from above there is nowhere for that to go, so it does nothing here)
      // (a fan through a wall moves its rated air through its hole, which here is the full height of the room)
      // (in a room with a ceiling height of its own the push is spread over that height: the flow for each metre of the building's is sqrt(wz) of it)
      const speed = d.kind === 'ceilfan' && scene.mode === 'plan' ? 0 : defOf(d).through ? (d.thru || 0) / (d.h * sim.depth) : d.thru ? Math.sqrt(d.thru * (d.jet || 3.5) / (acrossOf(cells, d.angle, d.h) * sim.depth)) * Math.sqrt(sim.wz[cells[0]]) : (d.speed || 0);
      let power = d.power || 0;
      if (def.thermostat || d.tstat) {
        const hp = heatPumpSpec(d);      // (a heat pump: what it can give goes by the weather when it has a data sheet)
        const gas = burnsGas(d);
        const cap = hp ? Math.max(heatMost(hp, gas, sim.tout), heatPumpMost(hp, false, sim.tout), 1e-3) : def.thermostat ? d.capacity : Math.abs(d.power);
        const mode = def.thermostat ? d.mode : (d.power < 0 ? 'cool' : 'heat');
        power = Math.max(-cap, Math.min(cap, prevOut.get(d.id) || 0));
        units.push({ id: d.id, cells: Int32Array.from(cells), vol, out: power, cap, mode, setpoint: d.setpoint, x: d.x, y: d.y, room: -1, sense: NaN, heatCap: AIR.rhoCp * vol, store: !!def.store, hp, gas });
      }
      if (def.humid) {
        // takes water out of the air, or adds it, on a humidity setting (see control)
        const old = (sim.hunits || []).find((x) => x.id === d.id);
        hunits.push({ id: d.id, cells: Int32Array.from(cells), vol, dry: def.humid === 'dry', rate: d.water, target: d.hset, x: d.x, y: d.y, room: -1,
          watts: def.humid === 'dry' ? d.water * 3600 / 1.8 * 1000 : 30,      // a dehumidifier uses about 1 kWh for every 1.8 L
          frac: 0, dm: 0, q: 0, rh: NaN, total: old ? old.total : 0 });
      }
      totalPower += power;
      for (const c of cells) {
        if (power && !def.store) sim.heat[c] += power / vol;
        if (flow) {
          // (how much air: settleAir puts it in, once the pressures say what the fan really moves)
          if (flow > 0) { sim.srcT[c] = d.temp == null ? scene.env.tinit : d.temp; sim.srcW[c] = psy.wFromRh(sim.srcT[c], (d.rh == null ? 50 : d.rh) / 100); }
        }
        if (moist) sim.humSrc[c] += moist / (AIR.rho * vol);
        if (smoke) sim.smokeSrc[c] += smoke / vol;
        if (co2) sim.co2Src[c] += co2 * 1000 / vol;   // L/s of CO2 -> ppm/s
      }
      if (speed && !(defOf(d).through && holdThrough(d, ang))) blow(cells, speed * ca, speed * sa);
      if (smoke) sim.hasSmokeSrc = true;
      if (co2) sim.hasCo2Src = true;
      const out = outlet && flow < 0 ? outlet : null, vo = out ? out.length * dx * dx * sim.depth : 0;
      if (out) {
        for (const c of out) sim.srcT[c] = scene.env.tinit;
        portals.push({ from: Int32Array.from(cells), to: Int32Array.from(out) });
      }
      if (flow) airFlows.push({ id: d.id, q: flow, cells, per: flow / vol, pmax: fanPmax(d), outlet: out, perOut: out ? -flow / vo : 0 });
      if (flow > 0 && lookOf(d) === 'makeupair') { const gas = burnsGas(d); warmed.push({ cells: Int32Array.from(cells), temp: d.temp == null ? scene.env.tinit : d.temp, gas }); if (gas) sim.hasCo2Src = true; }
      if (recirc) {
        const cv = dx * dx * sim.depth;
        for (const c of recirc.from) sim.src[c] -= recirc.q / (recirc.from.length * cv);
        for (const c of recirc.to) { sim.src[c] += recirc.q / (recirc.to.length * cv); sim.srcT[c] = scene.env.tinit; sim.srcW[c] = sim.humOut; }
        portals.push({ id: d.id, from: Int32Array.from(recirc.from), to: Int32Array.from(recirc.to), keep: 1 - Math.max(0, Math.min(100, d.catch == null ? 99 : d.catch)) / 100, q: recirc.q });
      }
    }
    sim.portals = portals; sim.warmed = warmed;

    // Ducted air handlers: where every register meets the air, the flow the blower settles at
    // in every run (ducts.js), and from that the air each register gives or takes.
    {
      const cellVol = dx * dx * sim.depth, runtime = [];
      const endCells = (nd) => {
        const i0 = Math.round(nd.x / dx) - 1, j0 = Math.round(nd.y / dx) - 1, out = [];
        for (let j = j0; j <= j0 + 1; j++) for (let i = i0; i <= i0 + 1; i++) if (i >= 0 && j >= 0 && i < nx && j < ny && !solid[i + j * nx]) out.push(i + j * nx);
        return out;
      };
      // the air a run passes through, with which it trades heat
      const pathCells = (e) => {
        const steps = Math.max(1, Math.ceil(2 * e.len / dx)), seen = new Set();
        for (let k = 0; k <= steps; k++) {
          const c = sim.cellAt(e.a.x + (e.b.x - e.a.x) * k / steps, e.a.y + (e.b.y - e.a.y) * k / steps);
          if (c >= 0 && !solid[c]) seen.add(c);
        }
        return Int32Array.from(seen);
      };
      for (const sys of net.systems) {
        const d = sys.unit, own = sys.home ? cellsOf(d).cells : [];      // (not home: a unit on another storey, whose ducts come to this one)
        const trees = [sys.sup, sys.ret];
        for (const tree of trees) for (const t of tree.terms) {
          if (!t.here) continue;      // (a register on another storey: tallFar)
          t.cells = t.own ? own : t.dev ? cellsOf(t.dev).cells : endCells(t.node);
          if (!t.cells.length) t.open = false;
        }
        tallFar(net, sys);
        boxTargets(sys, sim.units, net);
        Ducts.solve(sys);
        const index = new Map(), at = (nd) => { let k = index.get(nd); if (k == null) { k = index.size; index.set(nd, k); } return k; };
        const run = (e) => {
          const where = e.duct.where, attic = where === 'attic' && sim.planRoof ? sim.planRoof.zoneAt((e.a.x + e.b.x) / 2, (e.a.y + e.b.y) / 2) : -1;
          const cells = where === 'out' || where === 'attic' ? null : pathCells(e);
          // a run with no air around it (inside a wall) keeps its heat
          const r = { up: at(e.up), down: at(e.down), q: e.Q, keep: cells && !cells.length ? 1 : e.keep, cells: cells && cells.length ? cells : null, attic, heatW: 0, tin: NaN, tout: NaN };
          e.rt = r; return r;
        };
        const term = (t) => { const r = { node: at(t.node), q: t.Q, cells: Int32Array.from(t.cells), temp: NaN }; t.rt = r; return r; };
        const supEdges = sys.sup.edges.filter((e) => e.here).map(run), retEdges = sys.ret.edges.filter((e) => e.here).map(run).reverse();
        const supTerms = sys.sup.terms.filter((t) => t.Q > 0 && t.here).map(term), retTerms = sys.ret.terms.filter((t) => t.Q > 0 && t.here).map(term);
        const boxes = boxUnits(sys, sim.units, roomOf, sim.rooms, cellVol);
        for (const t of sys.sup.terms) {
          if (!(t.Q > 0) || !t.here) continue;
          const vol = t.cells.length * cellVol;
          for (const c of t.cells) { sim.src[c] += t.Q / vol; sim.srcT[c] = scene.env.tinit; sim.srcW[c] = sim.humOut; }
          // The throw. A register blows the way it points, an open end along its duct; as with the
          // other units, the slice gets the speed that carries the same push (flow x face speed).
          let deg, across, jet;
          if (t.own) { deg = d.angle; across = acrossOf(t.cells, deg, d.h); jet = d.jet || 3.5; }
          else if (t.dev) { deg = t.dev.angle; across = acrossOf(t.cells, deg, t.dev.h); jet = Math.min(t.Q / t.face, 4); }
          else { const pe = t.node.parent; deg = Math.atan2(pe.down.y - pe.up.y, pe.down.x - pe.up.x) * 180 / Math.PI; across = 2 * dx; jet = Math.min(pe.v, 4); }
          const sp = Math.sqrt(t.Q * jet / (across * sim.depth)) * Math.sqrt(sim.wz[t.cells[0]]), a = deg * Math.PI / 180;
          t.throwSpeed = sp;
          blow(t.cells, sp * Math.cos(a), sp * Math.sin(a));
        }
        for (const t of sys.ret.terms) {
          if (!(t.Q > 0) || !t.here) continue;
          const vol = t.cells.length * cellVol;
          for (const c of t.cells) sim.src[c] -= t.Q / vol;
        }
        const tall = tallPart(net, sys, at);
        if (!sys.home) {
          // its unit is on another storey: this storey's share of its ducts
          runtime.push(farShare(sys, tall, { supEdges, retEdges, supTerms, retTerms, boxes, nodeH: new Float64Array(index.size), nodeM: new Float64Array(index.size), nodeT: new Float64Array(index.size) }));
          sys.rt = runtime[runtime.length - 1]; tallSize(tall, index.size);
          for (const b of boxes) { b.rt = sys.rt; units.push(b); totalPower += b.reheat; }
          continue;
        }
        // its thermostat: output kept from before, held to what this much air can carry
        const hp = heatPumpSpec(d), gas = burnsGas(d), mostH = heatMost(hp, gas, sim.tout), mostC = heatPumpMost(hp, false, sim.tout);
        const capH = Math.min(mostH, sys.capH), capC = Math.min(mostC, sys.capC);
        const out = Math.max(-capC, Math.min(capH, prevOut.get(d.id) || 0));
        const u = { id: d.id, cells: Int32Array.from(own), vol: own.length * cellVol, out, cap: Math.max(mostH, mostC, 1e-3), capH, capC, airH: sys.capH, airC: sys.capC, mostH, mostC, hp, gas, mode: d.mode, setpoint: d.setpoint, x: d.x, y: d.y, room: -1, sense: NaN, heatCap: 0, ducted: true, senseCells: null };
        // what it reads: a chosen sensor, or else the air coming back at the returns
        const sensor = d.sense >= 0 ? scene.devices.find((x) => x.kind === 'sensor' && x.slot === d.sense) : null;
        const sc = sensor ? sim.cellAt(sensor.x, sensor.y) : -1;
        if (sc >= 0 && !solid[sc]) u.senseCells = Int32Array.of(sc);
        else { const all = []; for (const t of retTerms) for (const c of t.cells) all.push(c); if (all.length) u.senseCells = Int32Array.from(all); }
        // the air it conditions: every room with one of its supply registers
        const served = new Set();
        for (const t of supTerms) { const r = roomOf[t.cells[0]]; if (r >= 0) served.add(r); }
        let cellsServed = 0, volServed = 0;
        for (const r of served) { cellsServed += sim.rooms[r].length; volServed += airVolume(sim, sim.rooms[r]); }
        u.heatCap = sim.tall && cellsServed ? AIR.rhoCp * volServed : AIR.rhoCp * (cellsServed || own.length || 1) * cellVol;
        if (tall) u.heatCap = AIR.rhoCp * ((cellsServed ? u.heatCap / AIR.rhoCp : 0) + tallFarAir(net, sys)) || u.heatCap;      // (with the rooms it serves on other storeys)
        u.served = Array.from(served);
        u.sat = supplySetting(sys);
        units.push(u);
        totalPower += out + sys.fanW;
        runtime.push({
          id: d.id, unit: u, Q: sys.Q, fanW: sys.fanW, supEdges, retEdges, supTerms, retTerms,
          supRoots: sys.sup.roots.map(at), retRoots: sys.ret.roots.map(at),
          nodeH: new Float64Array(index.size), nodeM: new Float64Array(index.size), nodeT: new Float64Array(index.size),
          tReturn: NaN, tSupply: NaN, lossIn: 0, lossOut: 0, wMix: 0,
          oa: outdoorShare(d), econ: econOf(d), dcv: d.dcv > 0 ? d.dcv : 0, sat: u.sat, boxes, oaFrac: 0, oaW: 0, free: 0, tMixed: NaN, tall,
        });
        sys.rt = runtime[runtime.length - 1]; tallSize(tall, index.size);
        if (tall && !sensor && !retTerms.length) u.viaReturn = sys.rt;      // (all its return air comes from other storeys: it reads the air as it arrives)
        for (const b of boxes) { b.rt = sys.rt; units.push(b); totalPower += b.reheat; }
      }
      tallTell(net, sim);
      sim.ducts = runtime; sim.ductNet = net;
    }
    sim.fanUIdx = Int32Array.from(fu); sim.fanUVal = Float32Array.from(fuv);
    sim.fanVIdx = Int32Array.from(fv); sim.fanVVal = Float32Array.from(fvv);
    sim.totalPower = totalPower;
    if (sim.hasSmokeSrc) sim.smokeActive = true;
    if (sim.hasCo2Src) sim.co2Active = true;

    sim.rebuild();
    // what each fan really moves, and the pressure each shut room settles at (airNetwork, above)
    {
      const comp = sim.comp;
      for (const h of heldFans) {
        // the air goes from the cell behind the first held face to the cell ahead of it
        if (h.v) { const f = h.v[0]; h.a = comp[h.sgn > 0 ? f - nx : f]; h.b = comp[h.sgn > 0 ? f : f - nx]; h.scale = (k) => { for (const q of h.v) { const val = sim.heldV.get(q) * k; sim.heldV.set(q, val); sim.vFixVal[q] = val; sim.v[q] = val; } }; }
        else { const f = h.u[0], c = (f % NU) + ((f / NU) | 0) * nx; h.a = comp[h.sgn > 0 ? c - 1 : c]; h.b = comp[h.sgn > 0 ? c : c - 1]; h.scale = (k) => { for (const q of h.u) { const val = sim.heldU.get(q) * k; sim.heldU.set(q, val); sim.uFixVal[q] = val; sim.u[q] = val; } }; }
      }
      settleAir(sim, airFlows, heldFans, dx * dx * sim.depth);
      updateLeak(sim);
    }
    for (const u of units) {
      if (u.ducted) continue;
      const c = sim.cellAt(u.x, u.y); u.room = c >= 0 && roomOf[c] >= 0 ? roomOf[c] : -1;
      if (u.room >= 0) u.heatCap = sim.tall ? AIR.rhoCp * airVolume(sim, sim.rooms[u.room]) : AIR.rhoCp * sim.rooms[u.room].length * dx * dx * sim.depth;   // J/K of the air it conditions
    }
    // carry over what each thermostat has learned about its room
    for (const u of units) { const old = (sim.units || []).find((x) => x.id === u.id); if (old) { u.loss = old.loss; u.tPrev = old.tPrev; u.sensePrev = old.sensePrev; u.tmPrev = old.tmPrev; u.ease = old.ease; u.errPrev = old.errPrev; u.run = old.run; u.startAt = old.startAt; u.stopAt = old.stopAt; u.level = old.level; u.lag = old.lag; u.lag1 = old.lag1; } }
    sim.units = units;
    for (const hu of hunits) { const c = sim.cellAt(hu.x, hu.y); hu.room = c >= 0 && roomOf[c] >= 0 ? roomOf[c] : -1; }
    sim.hunits = hunits;
    findRoof(scene, sim, owner);
    // heat stores: seen from above, the floor and ceiling of every room cell (and what stands on
    // them); seen from the side, the floor along the bottom of each room (about half the class,
    // since the walls and ceiling are drawn and store their own heat)
    {
      const cls = MASS[scene.env.mass] || MASS.medium, section = scene.mode === 'section';
      const { massH, massC, Tm, T, soakH, soakC, soak, hum } = sim;
      // each room's wall, m2 for every m2 of its floor: the sides of its cells that are wall, floor to ceiling
      const wallPer = (sim.rooms || []).map((cells, r) => {
        let sides = 0;
        for (let k = 0; k < cells.length; k++) { const c = cells[k], i = c % nx, j = (c / nx) | 0; if (i === 0 || solid[c - 1]) sides++; if (i === nx - 1 || solid[c + 1]) sides++; if (j === 0 || solid[c - nx]) sides++; if (j === ny - 1 || solid[c + nx]) sides++; }
        return cells.length ? sides * (sim.tall ? sim.roomHigh[r] : sim.depth) / (cells.length * dx) : 0;
      });
      sim.roomSurface = wallPer.map((w) => STORE_AREA.floor + STORE_AREA.ceiling + w);      // m2 of surface for every m2 of floor, room by room
      let any = false;
      for (let c = 0; c < n; c++) {
        let h = 0, cap = 0, sh = 0, sc = 0;
        if (cls.c > 0 && !solid[c] && roomOf[c] >= 0) {
          if (!section) { h = (sim.roomSurface[roomOf[c]] || STORE_AREA.floor + STORE_AREA.ceiling) * FILM_STILL / sim.depth; cap = cls.c / sim.depth; sh = SOAK.g / (AIR.rho * sim.depth); sc = SOAK.cap / sim.depth; }
          else if (c >= n - nx) { h = STORE_AREA.floor * FILM_STILL / dx; cap = 0.5 * cls.c / dx; sh = 0.5 * SOAK.g / (AIR.rho * dx); sc = 0.5 * SOAK.cap / dx; }
        }
        // a store that has just appeared starts at the air's temperature, and in balance with its humidity
        if (h > 0 && !(massH[c] > 0)) { Tm[c] = T[c]; soak[c] = Math.min(1, hum[c] / psy.wSat(T[c])); }
        massH[c] = h; massC[c] = cap; soakH[c] = sh; soakC[c] = sc;
        if (h > 0) any = true;
      }
      sim.hasMass = any; sim.hasSoak = any;
      // how fast the air each thermostat looks after hands heat to those stores, W/K
      // a heated floor puts its heat into the floor's store; where there is none, into the air above it
      for (const u of units) {
        if (!u.store) continue;
        const sc = Array.from(u.cells).filter((c) => massH[c] > 0);
        if (sc.length) { u.cells = Int32Array.from(sc); u.vol = sc.length * dx * dx * sim.depth; for (const c of sc) sim.massQ[c] += u.out / u.vol; }
        else { u.store = false; for (let k = 0; k < u.cells.length; k++) sim.heat[u.cells[k]] += u.out / u.vol; }
      }
      for (const u of units) {
        let g = 0, cap = 0;
        const list = [];
        for (const r of u.served || (u.room >= 0 ? [u.room] : [])) {
          const cells = sim.rooms[r];
          for (let k = 0; k < cells.length; k++) { const c = cells[k]; if (massH[c] > 0) { g += massH[c]; cap += massC[c]; list.push(c); } }
        }
        u.massG = g * dx * dx * sim.depth; u.massCap = cap * dx * dx * sim.depth; u.massCells = Int32Array.from(list);
      }
    }
    applyWeather(scene, sim, true);
  }

  // Roof surfaces, for snow and ice (side view only): in each column of the picture, the first
  // solid cell from the top whose upper face is open to the outdoor air. The height of the
  // surface there follows the wall's real line, not the grid's stair-steps, so meltwater
  // runs down the true slope.
  function findRoof(scene, sim, owner) {
    const { nx, ny, dx, solid, roomOf } = sim;
    sim.pin.fill(0); sim.snowR.fill(0); sim.pinE.fill(0); sim.snowRU.fill(0);
    if (scene.mode !== 'section') { sim.roof = null; return; }
    let R = sim.roof;
    if (!R || R.top.length !== nx) {
      R = sim.roof = {
        top: new Int32Array(nx).fill(-1), y: new Float64Array(nx), swe: new Float64Array(nx), ice: new Float64Array(nx),
        water: new Float64Array(nx), lastE: new Float64Array(nx), canFreeze: new Float64Array(nx), roofShare: new Float64Array(nx),
        slope: new Float64Array(nx), riserFace: [], riserCol: [],
        order: [], runoff: 0, melted: 0, frozen: 0, fell: 0, rained: 0,
      };
    }
    const cols = [];
    for (let i = 0; i < nx; i++) {
      let top = -1;
      for (let j = 1; j < ny; j++) {
        const c = i + j * nx;
        if (!solid[c]) continue;
        if (roomOf[c - nx] === -2) top = c;
        break;
      }
      R.top[i] = top;
      if (top < 0) { R.swe[i] = 0; R.ice[i] = 0; R.water[i] = 0; continue; }
      const j = (top / nx) | 0, x = (i + 0.5) * dx;
      let ys = j * dx;
      const w = scene.walls[owner[top]];
      if (w && Math.abs(w.x2 - w.x1) > dx) {
        const t = Math.max(0, Math.min(1, (x - w.x1) / (w.x2 - w.x1))), L = wallLen(w);
        const line = w.y1 + t * (w.y2 - w.y1) - rasterHalf(w.t, dx) * L / Math.abs(w.x2 - w.x1);   // upper edge of the wall at this x
        ys = Math.max(j * dx - dx, Math.min(j * dx + dx, line));
      }
      R.y[i] = ys;
      R.slope[i] = w && Math.abs(w.x2 - w.x1) > dx ? Math.abs((w.y2 - w.y1) / (w.x2 - w.x1)) : 0;
      cols.push(i);
    }
    // the upright faces of the stair-steps: where this column's surface stands above its neighbour's
    R.riserFace = []; R.riserCol = [];
    for (const i of cols) {
      const ji = (R.top[i] / nx) | 0;
      for (const n of [i - 1, i + 1]) {
        if (n < 0 || n >= nx || R.top[n] < 0) continue;
        const jn = (R.top[n] / nx) | 0;
        for (let j = ji; j < jn; j++) {
          const c = i + j * nx, cn = n + j * nx;
          if (!solid[c] || solid[cn] || roomOf[cn] !== -2) continue;
          R.riserFace.push(Math.max(i, n) + j * (nx + 1)); R.riserCol.push(i);
        }
      }
    }
    R.order = cols.sort((a, b) => R.y[a] - R.y[b]);   // highest first: water is passed downhill in one sweep
    sim.snowStep(0);
  }

  // Thermostats. Each unit senses the air of its room (or the air inside itself when it
  // is not in a room) and moves its output toward what holds the set temperature:
  // full output one degree C away, ramping over about five seconds.
  // In a long (fast-forward) step the output is nudged toward what holds the set point (see below).
  // ---- leaks in the shell, and the floor ------------------------------------------------------
  // ---- fans against a closed building -------------------------------------------------------------
  // A fan does not move its rated air no matter what: it moves what the building lets through. Every body of air
  // that is shut off from the outdoors (a region) sits at some pressure against the outdoors. A fan pushing air
  // into it raises that pressure, one pulling air out lowers it; the pressure drives air through the cracks of
  // the region's shell (the leakage of Air leaks, shared out by its length of outside wall):
  //   crack flow = flow at 4 Pa x (pressure / 4 Pa)^0.65          (the blower-door law the leakage is sized by)
  // and the pressure a fan works against cuts what it moves, in a straight line down to nothing at the most
  // pressure it can make (PMAX: a window fan gives up at a few tens of pascals, a bath fan at about 125):
  //   fan flow = free flow x (1 - pressure against it / its most), between 0 and its free flow
  // Each region settles at the pressure where what its fans, registers and cracks bring in and take out add up
  // to nothing. In an airtight region with nowhere for air to come from a fan therefore moves nothing; in a
  // leaky house a bath fan loses a few percent. links: [{ a, b, q, pmax }], air from region a to region b
  // (-1: the outdoors, or a region open to it); fixed[k]: other air given to region k, m3/s (duct registers).
  const PMAX = { fan: 50, exhaust: 125, supply: 125, stove: 15, windowfan: 40, wallfan: 50, bathfan: 125, hood: 175, housefan: 60, fireplace: 8, dryer: 250, roofexhaust: 250, makeupair: 250, fumehood: 375, dustcollector: 2000 };
  // the share of an air handler's air that is outdoor air (its setting is in percent)
  const outdoorShare = (d) => Math.max(0, Math.min(1, (d.oa || 0) / 100));
  // its economizer: none, by temperature (true), or by enthalpy
  const econOf = (d) => (d.econ === 'enthalpy' ? 'enthalpy' : !!d.econ);
  // VAV boxes (the flat rasterizer and the 3D one share these).
  // An air handler with VAV boxes on its ducts holds its supply air at a setting (55 F unless set): this is it, or null.
  const SAT_USUAL = 12.7778, BOX_STEP = 0.05, BOX_WAIT = 20;
  const supplySetting = (sys) => (sys.boxes && sys.boxes.length ? (sys.unit.sat == null ? SAT_USUAL : sys.unit.sat) : null);
  // The air each box is asked to pass when the ducts are solved: what its thermostat last asked for (kept by its
  // unit from before), or its most to begin with. Between its least and its most.
  function boxTargets(sys, oldUnits, net) {
    for (const b of sys.boxes || []) {
      // (a box on another storey: what its own storey's solver object holds for it)
      const d = b.dev, from = b.here === false ? ((net && net.tall && net.tall.peers.list[b.st]) || {}).units : oldUnits, old = (from || []).find((u) => u.box && u.id === d.id);
      b.qMax = Math.max(0.002, d.qmax || 0.1); b.qMin = b.qMax * Math.max(5, Math.min(100, d.qmin == null ? 30 : d.qmin)) / 100;
      b.target = Math.max(b.qMin, Math.min(b.qMax, old && old.q > 0 ? old.q : b.qMax));
    }
  }
  // Each box's thermostat, as a unit for S.control, once the ducts are solved and every supply terminal has its
  // runtime entry (t.rt): the terminals behind the box, the rooms they are in (its zone), the air it passes now.
  function boxUnits(sys, oldUnits, roomOf, rooms, cellVol) {
    const list = [];
    const boxOf = (t) => { for (let n = t.node; n && n.parent; n = n.parent.up) if (n.parent.box) return n.parent.box; return null; };
    for (const b of sys.boxes || []) {
      if (b.here === false) continue;      // (a box on another storey is that storey's)
      const d = b.dev, old = (oldUnits || []).find((u) => u.box && u.id === d.id), served = new Set(), all = [];
      let qNow = 0;
      const u = { id: d.id, box: true, tall: !!sys.tall, ducted: true, cells: new Int32Array(0), vol: 1, out: old ? old.out : 0, reheat: old ? Math.min(old.reheat, Math.max(0, d.reheat || 0)) : 0,
        cap: 1, capH: Math.max(0, d.reheat || 0), capC: 0, mode: 'cool', setpoint: d.coolTo, lo: Math.min(d.heatTo, d.coolTo - 0.5), hi: d.coolTo, x: d.x, y: d.y, room: -1, sense: old ? old.sense : NaN,
        heatCap: 1, senseCells: null, served: [], q: b.target, qAt: old ? old.qAt : -1e9, qNow: 0, qMax: b.qMax, qMin: b.qMin, short: b.short, dT: 0, rt: null };
      for (const t of sys.sup.terms) {
        if (!(t.Q > 0) || boxOf(t) !== b) continue;
        qNow += t.Q;
        if (!t.rt || t.here === false) continue;      // (a register of its on another storey)
        t.rt.box = u;
        const r = roomOf[t.cells[0]];
        if (r >= 0) served.add(r);
      }
      for (const r of served) for (const c of rooms[r]) all.push(c);
      u.qNow = qNow; u.served = Array.from(served); u.senseCells = all.length ? Int32Array.from(all) : null; u.cells = u.senseCells || u.cells;
      u.heatCap = AIR.rhoCp * Math.max(1, all.length) * cellVol;
      list.push(u);
    }
    return list;
  }
  // A VAV box in S.control. What the thermostat rules there call its output is what the box adds on top of its
  // least air: above nothing it is reheat, W; below nothing it is the extra cooling of passing more of the supply
  // air than the least, (q - q least) x rho cp x (T zone - T supply). Between its two settings it does neither:
  // below the middle of them the rule heats up to the lower one, above it the rule cools down to the upper one.
  function boxLimits(sim, u, cells) {
    let sum = 0;
    for (let k = 0; k < cells.length; k++) sum += sim.T[cells[k]];
    const t = sum / cells.length, s = u.rt, ts = s && s.tSupply === s.tSupply ? s.tSupply : NaN, dT = t - ts;
    u.dT = dT > 0.5 ? dT : 0;
    u.capC = u.dT ? AIR.rhoCp * (u.qMax - u.qMin) * u.dT : 0; u.cap = Math.max(u.capH, u.capC, 1);
    if (t < (u.lo + u.hi) / 2) { u.setpoint = u.lo; u.mode = 'heat'; } else { u.setpoint = u.hi; u.mode = 'cool'; }
  }
  // The air the box now asks for. The ducts are solved again (sim.redo: the layout is rasterized afresh) only when
  // that has moved by a twentieth of its range, or reached an end of it, and not more often than every 20 s.
  function boxFlow(sim, u, long) {
    const want = Math.max(u.qMin, Math.min(u.qMax, u.qMin + (u.out < 0 && u.dT ? -u.out / (AIR.rhoCp * u.dT) : 0)));
    u.want = want;
    const end = (want <= u.qMin + 1e-12 || want >= u.qMax - 1e-12) && Math.abs(want - u.q) > 1e-9;
    if ((Math.abs(want - u.q) >= BOX_STEP * (u.qMax - u.qMin) || end) && (long || !(sim.time - u.qAt < BOX_WAIT))) { u.q = want; u.qAt = sim.time; sim.redo = true; }
  }
  const fanPmax = (d) => PMAX[lookOf(d)] || PMAX[d.kind] || 100;
  const CRACK_N = 0.65;
  function airNetwork(nRegion, isOpen, leak4, links, fixed) {
    const p = new Float64Array(nRegion);
    const at = (k) => (k < 0 || isOpen[k] ? 0 : p[k]);
    const fac = (L) => { const against = at(L.b) - at(L.a); return against <= 0 ? 1 : Math.max(0, 1 - against / L.pmax); };
    const crack = (k) => (leak4[k] > 0 && p[k] !== 0 ? -Math.sign(p[k]) * leak4[k] * Math.pow(Math.abs(p[k]) / 4, CRACK_N) : 0);      // into the region
    const net = (k) => { let s = crack(k) + (fixed ? fixed[k] : 0); for (const L of links) { if (L.a === k) s -= L.q * fac(L); if (L.b === k) s += L.q * fac(L); } return s; };
    const busy = [];
    for (let k = 0; k < nRegion; k++) if (!isOpen[k] && ((fixed && Math.abs(fixed[k]) > 1e-12) || links.some((L) => L.a === k || L.b === k))) busy.push(k);
    const B = 8 * Math.max(50, ...links.map((L) => L.pmax)) * Math.max(1, busy.length);
    for (let sweep = 0; sweep < 200 && busy.length; sweep++) {
      let moved = 0;
      for (const k of busy) {
        const was = p[k];
        // what comes into a region falls as its pressure rises: halve to the pressure where it is nothing. Where every
        // fan is stalled, any pressure beyond its limit would do: take the one nearest to nothing, which is that limit.
        let lo = -B, hi = B;
        for (let it = 0; it < 60; it++) { p[k] = (lo + hi) / 2; if (net(k) >= -1e-13) lo = p[k]; else hi = p[k]; }
        const up = (lo + hi) / 2;
        lo = -B; hi = B;
        for (let it = 0; it < 60; it++) { p[k] = (lo + hi) / 2; if (net(k) > 1e-13) lo = p[k]; else hi = p[k]; }
        const down = (lo + hi) / 2;
        p[k] = Math.abs(up) < Math.abs(down) ? up : down;
        moved = Math.max(moved, Math.abs(p[k] - was));
      }
      if (moved < 1e-7) break;
    }
    // (a fan at its limit comes out a hair short of stopped: call that stopped)
    // (left: what a region is still given with no way for it to go: a duct blowing into a shut airtight room. Its pressure then means nothing.)
    return { p, factor: links.map((L) => { const f = fac(L); return f < 1e-7 ? 0 : f > 1 - 1e-7 ? 1 : f; }), crack: Array.from(p, (v, k) => (isOpen[k] ? 0 : crack(k))), left: Array.from(p, (v, k) => (isOpen[k] ? 0 : net(k))) };
  }
  // Put the network's answer into a solver (the flat one or the 3D one: the same fields). flows: the fans that add
  // or take air in their cells ({ id, q, cells, per, pmax, outlet, perOut }); held: the fans that hold faces
  // ({ id, q, a, b, pmax, scale(f) }: region a to region b). vol: the volume of a cell.
  function settleAir(sim, flows, held, vol) {
    const comp = sim.comp, open = sim.compOpen, nR = open.length, src = sim.src;
    const share = new Float64Array(nR), vc = sim.ventCells, vw = sim.ventW;
    for (let i = 0; i < vc.length; i++) if (comp[vc[i]] >= 0) share[comp[vc[i]]] += vw[i] * vol;
    const q4 = (sim.leakEla || 0) * 1e-4 * Math.sqrt(8 / AIR.rho), leak4 = Array.from(share, (s) => s * q4);
    const links = [];
    for (const f of flows) { const k = comp[f.cells[0]]; f.link = links.length; links.push(f.q < 0 ? { a: k, b: -1, q: -f.q, pmax: f.pmax } : { a: -1, b: k, q: f.q, pmax: f.pmax }); }
    for (const h of held) { h.link = links.length; links.push({ a: h.a, b: h.b, q: h.q, pmax: h.pmax }); }
    // what else each shut region is given (duct registers): everything in its cells so far (the fans' own air is put in below)
    const fixed = new Float64Array(nR);
    for (const cells of sim.closedComps) { const k = comp[cells[0]]; let s = 0; for (let i = 0; i < cells.length; i++) s += src[cells[i]]; fixed[k] = s * vol; }
    for (let k = 0; k < nR; k++) if (Math.abs(fixed[k]) < 1e-9) fixed[k] = 0;
    const res = airNetwork(nR, open, leak4, links, fixed);
    sim.flowFac = new Map(); sim.starved = new Set();
    const note = (id, f) => { sim.flowFac.set(id, f); if (f < 0.4) sim.starved.add(id); };
    for (const f of flows) {
      const k = res.factor[f.link];
      if (k > 0) { for (const c of f.cells) src[c] += k * f.per; if (f.outlet) for (const c of f.outlet) src[c] += k * f.perOut; }      // its air goes in here, at what it really moves
      note(f.id, k);
    }
    for (const h of held) { const k = res.factor[h.link]; if (k !== 1) h.scale(k); note(h.id, k); }
    // the cracks: the air each shut region draws in or pushes out through its shell, at the cells along its outside walls
    const mk = sim.mk, crk = sim.crk; mk.fill(0); crk.fill(0);
    let through = 0;
    const list = [];
    for (let i = 0; i < vc.length; i++) {
      const c = vc[i], k = comp[c];
      if (k < 0 || open[k] || !(share[k] > 0) || res.crack[k] === 0) continue;
      const rate = res.crack[k] * vw[i] / share[k];          // 1/s of the cell's volume: in (positive) or out
      src[c] += rate; crk[c] = rate;
      if (rate > 0) { mk[c] = rate; list.push(c); }
    }
    for (let k = 0; k < nR; k++) through += Math.abs(res.crack[k]);
    sim.makeupCells = Int32Array.from(list); sim.mechLeak = through; sim.compP = Float64Array.from(res.p, (v, k) => (Math.abs(res.left[k]) > 1e-6 ? NaN : v));
    // (for the storeys joined by wells, joinStoreys: what each shut region's cracks pass, and what its fans and ducts give it)
    sim.compCrack = Float64Array.from(res.crack); sim.compForced = Float64Array.from(res.crack, (c, k) => (open[k] ? 0 : res.left[k] - c));
  }
  // Pressure of the air at a cell against the outdoors, Pa (nothing where it is open to the outdoors).
  const pressureAt = (sim, c) => (sim.compP && c >= 0 && sim.comp[c] >= 0 && !sim.compOpen[sim.comp[c]] ? sim.compP[sim.comp[c]] : 0);

  // The ceiling height at a point of a floor plan, m: the room's there (its own or the building's); in a wall, the
  // lower of the rooms it stands between; outdoors, the building's. sim: the flat solver object of the layout.
  function heightAt(scene, sim, x, y) {
    if (!sim || !sim.tall) return scene.depth;
    const c = sim.cellAt(x, y);
    if (c < 0) return scene.depth;
    const r = sim.roomOf[c];
    return r >= 0 ? sim.roomHigh[r] : r === -2 ? scene.depth : sim.wz[c] * scene.depth;
  }
  // The tallest ceiling of the layout, m.
  function topHeight(scene, sim) {
    if (!sim || !sim.tall) return scene.depth;
    let top = 0;
    for (const v of sim.roomHigh) if (v > top) top = v;
    return top;
  }
  // A wall as the rooms beside it make it: stretches along it (s from its start, in metres), each with how high it
  // stands (top: the ceiling of the taller room beside it) and the height its windows and doors go by (low: the
  // lower room's). One stretch at the building's height where the rooms do not differ.
  function wallProfile(scene, sim, w) {
    const L = wallLen(w), half = rasterHalf(w.t, scene.dx);
    if (!sim || !sim.tall || !(L > 1e-9)) return [{ s0: -half, s1: L + half, top: scene.depth, low: scene.depth }];
    const ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L, reach = half + 0.6 * sim.dx, step = sim.dx / 2;
    const at = (s, sg) => { const c = sim.cellAt(w.x1 + ux * s - sg * uy * reach, w.y1 + uy * s + sg * ux * reach); return c >= 0 && sim.roomOf[c] >= 0 ? sim.roomHigh[sim.roomOf[c]] : 0; };
    let out = [];
    for (let s = step / 2; s < L; s += step) {
      const a = at(s, 1), b = at(s, -1), top = a || b ? Math.max(a, b) : -1, low = a && b ? Math.min(a, b) : a || b || -1, last = out[out.length - 1];
      if (last && last.top === top && last.low === low) last.s1 = s + step / 2; else out.push({ s0: s - step / 2, s1: s + step / 2, top, low });
    }
    // (no room on either side: at a corner, or where another wall meets this one, it is as its neighbour; a wall with no room at all, the building's height)
    for (let k = 1; k < out.length; k++) if (out[k].top < 0 && out[k - 1].top >= 0) { out[k].top = out[k - 1].top; out[k].low = out[k - 1].low; }
    for (let k = out.length - 2; k >= 0; k--) if (out[k].top < 0 && out[k + 1].top >= 0) { out[k].top = out[k + 1].top; out[k].low = out[k + 1].low; }
    if (!out.length || out[0].top < 0) return [{ s0: -half, s1: L + half, top: scene.depth, low: scene.depth }];
    const merged = [out[0]];
    for (let k = 1; k < out.length; k++) { const m = merged[merged.length - 1]; if (m.top === out[k].top && m.low === out[k].low) m.s1 = out[k].s1; else merged.push(out[k]); }
    merged[0].s0 = -half; merged[merged.length - 1].s1 = L + half;
    return merged;
  }
  // The R-value of the part of wall w that stands above a lower room, as an outside wall of the taller room `tall`
  // (m2.K/W, without the air films): that of the room's other outside walls, or the wall's own where that is more.
  const upperR = (sim, w, tall) => Math.max(wallR(w), (sim && sim.shellR && sim.shellR[tall]) || 0);
  // The air in a set of cells, m3 (a room's cells are as tall as the room: sim.wz).
  function airVolume(sim, cells) {
    const cellVol = sim.dx * sim.dx * sim.depth;
    if (!sim.tall) return cells.length * cellVol;
    let s = 0;
    for (let k = 0; k < cells.length; k++) s += sim.wz[cells[k]];
    return s * cellVol;
  }
  // A ceiling height for each room (floor plans). sim.wz is how tall each cell is, as a share of the building's
  // ceiling height: a room's cells by the room's own height (roomShells), the outdoor air as tall as the tallest
  // room, and a wall (or the doorway in it) as tall as the lower of the two rooms it stands between. The part of that
  // wall above the lower room is an outside wall of the taller room that the picture does not draw: the taller
  // room's cells beside it lose heat through it to the outdoor air (sim.sideH). That part is taken to be built like
  // the taller room's other outside walls (upperR: their R-value, or the wall's own as drawn where that is more, or
  // where the room has no outside wall and no other room has one either).
  // The flat air draws a window or a door the full height of the wall. In a room taller than the building's
  // ceiling it is that tall and no more, with wall above it; in a lower room it is as tall as the room.
  function setHeights(scene, sim, gap, owner, shut) {
    const { nx, ny, n, dx, solid, roomOf, wz } = sim;
    wz.fill(1); sim.sideH.fill(0); sim.sideCells = new Int32Array(0); sim.tall = false; sim.roomHigh = null; sim.shellR = null;
    if (scene.mode !== 'plan' || !sim.rooms || !sim.rooms.length) return;
    const high = roomShells(scene, sim).high, H = scene.depth;
    sim.roomHigh = high;
    if (!high.some((h) => h !== H)) return;
    sim.tall = true;
    const wr = high.map((h) => h / H);
    let top = 1;
    for (const w of wr) if (w > top) top = w;
    for (let c = 0; c < n; c++) wz[c] = roomOf[c] >= 0 ? wr[roomOf[c]] : top;
    // walls: across the wall's thickness (the shorter way through it), the lower of the rooms at its two faces
    const REACH = 8, wall = (c) => solid[c] || gap[c];
    const run = (i, j, di, dj) => {
      // how many wall cells lie that way, and the room beyond them (-1: outdoors, the field's edge, or too far)
      for (let s = 1; s <= REACH + 1; s++) {
        const a = i + di * s, b = j + dj * s;
        if (a < 0 || b < 0 || a >= nx || b >= ny) return [s - 1, -1];
        const c = a + b * nx;
        if (!wall(c)) return [s - 1, roomOf[c]];
      }
      return [Infinity, -1];
    };
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = i + j * nx;
      if (!wall(c)) continue;
      const l = run(i, j, -1, 0), r = run(i, j, 1, 0), u = run(i, j, 0, -1), d = run(i, j, 0, 1), rx = l[0] + r[0], ry = u[0] + d[0];
      let w = Infinity;
      const take = (e) => { if (e[1] >= 0 && wr[e[1]] < w) w = wr[e[1]]; };
      if (rx <= ry && rx < REACH) { take(l); take(r); }
      if (ry <= rx && ry < REACH) { take(u); take(d); }
      wz[c] = w < Infinity ? w : top;
    }
    // each room's outside walls: their R-value, side by side of its cells (a room with none: the building's)
    {
      const n1 = new Float64Array(sim.rooms.length), g1 = new Float64Array(sim.rooms.length);
      let nAll = 0, gAll = 0;
      for (let r = 0; r < sim.rooms.length; r++) {
        const cells = sim.rooms[r];
        for (let k = 0; k < cells.length; k++) {
          const c = cells[k], i = c % nx, j = (c / nx) | 0;
          for (const [di, dj] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
            const a = i + di, b = j + dj, s = a + b * nx;
            if (a < 0 || b < 0 || a >= nx || b >= ny || !solid[s] || owner[s] < 0) continue;
            const e = run(i, j, di, dj);
            if (e[1] !== -2 || !(e[0] < REACH)) continue;
            n1[r]++; g1[r] += 1 / wallR(scene.walls[owner[s]]);
          }
        }
        nAll += n1[r]; gAll += g1[r];
      }
      sim.shellR = Array.from(n1, (v, r) => (v > 0 ? v / g1[r] : nAll > 0 ? nAll / gAll : 0));
    }
    // the part of a wall above the lower room: an outside wall of the taller room's cells beside it
    const ho = FILM_STILL + FILM_PER_SPEED * (sim.windSpeed || 0), list = [];
    for (let r = 0; r < sim.rooms.length; r++) {
      const cells = sim.rooms[r], w = wr[r];
      for (let k = 0; k < cells.length; k++) {
        const c = cells[k], i = c % nx, j = (c / nx) | 0;
        let g = 0;
        for (const s of [i > 0 ? c - 1 : -1, i < nx - 1 ? c + 1 : -1, j > 0 ? c - nx : -1, j < ny - 1 ? c + nx : -1]) {
          if (s < 0 || !wall(s) || !(wz[s] < w - 1e-9) || owner[s] < 0) continue;
          g += (w - wz[s]) / (1 / FILM_STILL + upperR(sim, scene.walls[owner[s]], r) + 1 / ho);
        }
        if (g > 0) { sim.sideH[c] = g / dx; list.push(c); }
      }
    }
    sim.sideCells = Int32Array.from(list);
    // shut windows and doors
    for (const o of shut) {
      const w = wz[o.c];
      if (w > 1) sim.kCond[o.c] = (o.cond + (w - 1) * o.wall) / w * o.thick;
      else if (w < 1) sim.trans[o.c] *= w;
    }
  }

  // Where the leaks are: the indoor cells along an outside wall (a window or door counts), each by
  // how many of its sides are such a wall. Which floor cells lose heat downward, and how much.
  function shellLosses(scene, sim) {
    const { nx, ny, dx, solid, roomOf } = sim, plan = scene.mode === 'plan';
    const leak = LEAKS[scene.env.leak] || LEAKS.none;
    // what is under each room's floor (its own, or the building's); a side view has no floor to lose through
    const floors = plan ? roomShells(scene, sim).floor : (sim.rooms || []).map(() => FLOORS.none), kinds = floors.length ? [...new Set(floors)] : [FLOORS.none];
    sim.vent.fill(0); sim.botH.fill(0);
    // (a crawl space of its own: under the storey that stands on the ground. Its floors lose to its air (crawlShell), and the leak air that comes up through them is its air)
    const crawlK = plan && !isBasement(scene) && (sim.storey || 0) === groundStorey(scene) && floors.some((f) => f.crawl) ? crawlOf(scene) : null, areas = (sim.rooms || []).map((cells) => cells.length);
    const ruled = crawlK ? floors.map((f) => (f.crawl ? FLOORS.none : f)) : floors;
    sim.crawlAir = 0;
    if (crawlK) { let all = 0, air = 0; floors.forEach((f, r) => { all += areas[r]; if (f.crawl) air += areas[r] * f.air; }); sim.crawlAir = all > 0 ? air / all : 0; }
    sim.leakAir = floorAir(ruled, areas);      // (the air that comes up through the floor, and how cold the space under it is)
    sim.leakGround = sim.leakAir && scene.env.ground === 'damp' ? { share: sim.leakAir.air, t: scene.env.tground == null ? 10 : scene.env.tground } : null;
    // is the wall on this side of cell (i, j) an outside wall: solid, with outdoor air beyond it?
    const outside = (i, j, di, dj) => {
      for (let s = 1; s <= 12; s++) {
        const a = i + di * s, b = j + dj * s;
        if (a < 0 || b < 0 || a >= nx || b >= ny) return s > 1;       // a wall that runs to the edge of the field
        const c = a + b * nx;
        if (!solid[c]) return s > 1 && roomOf[c] === -2;
      }
      return false;
    };
    const indoor = [], edge = [], faces = [], lw = [];      // (lw: what each edge cell's leaks go by: its sides of outside wall, times its height where rooms differ)
    let total = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = i + j * nx;
      if (!(roomOf[c] >= 0)) continue;
      indoor.push(c);
      const f = (outside(i, j, 1, 0) ? 1 : 0) + (outside(i, j, -1, 0) ? 1 : 0) + (outside(i, j, 0, 1) ? 1 : 0) + (outside(i, j, 0, -1) ? 1 : 0);
      if (f) { const w = sim.tall ? f * sim.wz[c] : f; edge.push(c); faces.push(f); lw.push(w); total += w; }
    }
    const cellVol = dx * dx * sim.depth;
    sim.indoorCells = Int32Array.from(indoor);
    // (a basement leaks only through the part of its walls that stands out of the ground: that share of what a storey of its size would)
    const bsm = plan && isBasement(scene) ? basementOf(scene) : null, tight = bsm ? bsm.out / bsm.depth : 1;
    if (leak.ach50 > 0 && total > 0 && tight > 0) {
      sim.ventCells = Int32Array.from(edge); sim.ventW = Float32Array.from(lw, (f) => f / total / cellVol);
      sim.leakEla = leakArea(leak.ach50, airVolume(sim, indoor)) * tight;
    } else { sim.ventCells = new Int32Array(0); sim.ventW = new Float32Array(0); sim.leakEla = 0; sim.leakQ = 0; }
    updateLeak(sim);
    // the floor: the rooms over each kind of floor in turn (one kind, where no room has a floor of its own)
    const list = [];
    let dist = null;
    for (const floor of kinds) {
      const mine = kinds.length > 1 ? (c) => floors[roomOf[c]] === floor : () => true;
      if (floor.edge) {
        // a slab: the strip of floor within FLOOR_STRIP of an outside wall carries the edge loss
        if (!dist) {
          dist = new Int16Array(nx * ny).fill(-1);
          const reach = Math.max(1, Math.round(FLOOR_STRIP / dx));
          let front = edge.slice();
          for (const c of front) dist[c] = 1;
          for (let d = 2; d <= reach && front.length; d++) {
            const next = [];
            for (const c of front) for (const q of [c - 1, c + 1, c - nx, c + nx]) if (q >= 0 && q < nx * ny && roomOf[q] >= 0 && dist[q] < 0) { dist[q] = d; next.push(q); }
            front = next;
          }
        }
        const strip = [];
        let sides = 0;      // (the outside wall of these rooms, in cell sides)
        for (const c of indoor) if (dist[c] > 0 && mine(c)) strip.push(c);
        for (let k = 0; k < edge.length; k++) if (mine(edge[k])) sides += faces[k];
        const u = strip.length ? floor.edge * (sides * dx) / (strip.length * dx * dx) : 0;
        for (const c of strip) { sim.botH[c] = u / sim.depth; list.push(c); }
      } else {
        const u = crawlK && floor.crawl ? 0 : floorU(floor);
        if (u > 0) for (const c of indoor) if (mine(c)) { sim.botH[c] = u / sim.depth; list.push(c); }
      }
    }
    sim.botCells = kinds.length > 1 ? Int32Array.from(list).sort() : Int32Array.from(list);
    if (crawlK) crawlShell(scene, sim, crawlK, floors, edge, faces); else sim.crawl = null;
    if (sim.under && sim.storey > groundStorey(scene)) {
      // an upper storey: over the storey below its floor loses nothing; where it sticks out, it is a floor over outdoor air
      const u = floorU(FLOOR_OVER), over = [];
      sim.botH.fill(0);
      for (const c of indoor) if (!sim.under[c]) { sim.botH[c] = u / sim.depth; over.push(c); }
      sim.botCells = Int32Array.from(over);
    } else if (sim.under) {
      // the storey that stands on the ground, over a basement: over the basement its floor loses nothing downward
      // (heat passes through that floor to the basement's air); the rest keeps what is under the building
      const keep = [];
      for (let k = 0; k < sim.botCells.length; k++) { const c = sim.botCells[k]; if (sim.under[c]) sim.botH[c] = 0; else keep.push(c); }
      sim.botCells = Int32Array.from(keep);
    }
  }
  // The way over the grid from the cells that begin with a figure (d: 1e9 where nothing is known): after it each
  // cell has the least of a beginning plus the way to it, in cells, by straight and diagonal steps.
  // from: for each cell the cell its figure came from, where that is asked for.
  function gridSpread(nx, ny, d, from) {
    const R2 = Math.SQRT2, take = (c, q, step, v) => { if (d[q] + step < v) { if (from) from[c] = from[q]; return d[q] + step; } return v; };
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = i + j * nx; let v = d[c];
      if (i > 0) v = take(c, c - 1, 1, v);
      if (j > 0) { v = take(c, c - nx, 1, v); if (i > 0) v = take(c, c - nx - 1, R2, v); if (i < nx - 1) v = take(c, c - nx + 1, R2, v); }
      d[c] = v;
    }
    for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
      const c = i + j * nx; let v = d[c];
      if (i < nx - 1) v = take(c, c + 1, 1, v);
      if (j < ny - 1) { v = take(c, c + nx, 1, v); if (i < nx - 1) v = take(c, c + nx + 1, R2, v); if (i > 0) v = take(c, c + nx - 1, R2, v); }
      d[c] = v;
    }
    return d;
  }
  // A crawl space of its own under this storey (shellLosses calls it): the cells of floor over it and what each
  // passes (uf, W/m2.K), its walls under the outside walls of those rooms, its earth floor by how far each cell is
  // from those walls, its vents and its volume. Kept in sim.crawl; its air's temperature and moisture are
  // sim.crawl.state ({ T, w, last }), which goes on from one layout to the next and is shared with 3D air.
  // K: crawlOf's answer; floors: each room's floor; edge, faces: the cells along the outside walls and how many sides of each are such a wall.
  function crawlShell(scene, sim, K, floors, edge, faces) {
    const { nx, ny, n, dx, roomOf } = sim, old = sim.crawl, cells = [], uf = new Float32Array(n);
    let uaFloor = 0;
    for (let c = 0; c < n; c++) {
      const r = roomOf[c];
      if (!(r >= 0) || !floors[r] || !floors[r].crawl || (sim.under && sim.under[c])) continue;
      const u = 1 / (floors[r].rsi + 2 / FILM_STILL);
      uf[c] = u; uaFloor += u * dx * dx; cells.push(c);
    }
    if (!cells.length) { sim.crawl = null; return; }
    const d = new Float32Array(n).fill(1e9), area = cells.length * dx * dx;
    let per = 0;
    for (let k = 0; k < edge.length; k++) if (uf[edge[k]] > 0) { per += faces[k] * dx; d[edge[k]] = 1; }
    gridSpread(nx, ny, d, null);
    let uaGround = 0;
    for (const c of cells) if (d[c] < 1e8) uaGround += floorBelowCell(1 / FILM_STILL, Math.max(0.5, d[c] - 0.5) * dx + K.zb / 2, dx) * dx * dx;
    const env = scene.env, volume = area * K.height;
    // where its vents are, for the views: in its walls, one about every 8 ft (the place on the wall's outer face, and which way is out)
    const rim = [];
    if (K.per > 0) {
      const every = Math.max(2, Math.round(2.4 / dx));
      for (let k = 0; k < edge.length; k++) {
        const c = edge[k], i = c % nx, j = (c / nx) | 0;
        if (!(uf[c] > 0)) continue;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if ((di ? j : i) % every !== (every >> 1)) continue;
          let s = 1;
          while (s <= 12) { const a = i + di * s, b = j + dj * s; if (a < 0 || b < 0 || a >= nx || b >= ny || !sim.solid[a + b * nx]) break; s++; }
          const a = i + di * s, b = j + dj * s, off = a < 0 || b < 0 || a >= nx || b >= ny;
          if (s === 1 || s > 12 || (!off && roomOf[a + b * nx] !== -2)) continue;
          rim.push({ x: (i + 0.5 + di * (s - 0.5)) * dx, y: (j + 0.5 + dj * (s - 0.5)) * dx, nx: di, ny: dj });
        }
      }
    }
    sim.crawl = {
      rim,
      K, cells: Int32Array.from(cells), cols: null, uf, uaFloor, area, per, out: K.out, zb: K.zb, rw: K.rw, height: K.height,
      uaBuried: K.zb > 0 ? per * K.zb * wallBelowU(K.rw + 1 / FILM_STILL, 0, K.zb) : 0, uaGround, vent: area * K.per, volume,
      cap: AIR.rhoCp * volume + (env.mass === 'none' ? 0 : CRAWL.store * area), damp: env.ground === 'damp', tground: env.tground == null ? 10 : env.tground,
      air: sim.crawlAir || 0, state: old && old.state ? old.state : { T: null, w: null, last: sim.time || 0 }, wired: null, flow: 0, qUp: 0, parts: null,
    };
    if (sim.crawl.state.T == null) crawlSettle(sim);
    crawlWire(sim);
  }
  // m3/s of outdoor air that comes in through the cracks right now: the two-way trade and what the fans draw in
  const leakInflow = (sim) => { const mc = sim.makeupCells, mk = sim.mk; let q = 0; if (mc && mk) for (let i = 0; i < mc.length; i++) q += mk[mc[i]]; return (sim.leakQ || 0) + q * (sim.h ? sim.h * sim.h * sim.h : sim.dx * sim.dx * sim.depth); };
  // the air over the crawl space's floor right now: the rooms' air, each cell (or column of 3D air) by what its floor passes
  function crawlAbove(sim) {
    const cr = sim.crawl, T = sim.T;
    let tw = 0, g = 0;
    if (cr.cols) for (let k = 0; k < cr.cols.length; k++) { tw += cr.g[k] * T[cr.cols[k]]; g += cr.g[k]; }
    else for (let k = 0; k < cr.cells.length; k++) { const c = cr.cells[k]; tw += cr.uf[c] * T[c]; g += cr.uf[c]; }
    return g > 0 ? tw / g : sim.tout;
  }
  // Put the crawl space where it would come to rest with the rooms and the weather as they are now.
  function crawlSettle(sim) {
    const cr = sim.crawl;
    if (!cr) return;
    const b = crawlBalance(cr, { tin: crawlAbove(sim), tout: sim.tout, tnear: (cr.tground + sim.tout) / 2, wind: sim.windSpeed || 0, qUp: cr.air * leakInflow(sim), wOut: sim.humOut, damp: cr.damp });
    cr.state.T = b.T; cr.state.w = b.w; cr.state.last = sim.time || 0; cr.flow = b.flow;
    crawlWire(sim, true);
  }
  // The solver's side of it: the cells (or columns) over the crawl space lose heat down through their floor to the
  // crawl space's air, by the term the solvers have for the floor between two storeys (dnH / dnG, dnT, dnJ: see
  // slabHeat, which uses it for the cells over a basement; the two lists are kept together here).
  function crawlWire(sim, again) {
    const cr = sim.crawl, st = cr.state;
    if (cr.cols) {
      if (sim.dnCols !== cr.wired) {
        const set = new Set(sim.dnCols);
        for (let k = 0; k < cr.cols.length; k++) { const q = cr.cols[k]; sim.dnG[q] = cr.g[k]; sim.dnJ[q] = 0; set.add(q); }
        cr.wired = sim.dnCols = Int32Array.from(set).sort();
        again = true;
      }
      if (again) for (let k = 0; k < cr.cols.length; k++) sim.dnT[cr.cols[k]] = st.T;
    } else {
      if (sim.dnCells !== cr.wired) {
        const set = new Set(sim.dnCells);
        for (let k = 0; k < cr.cells.length; k++) { const c = cr.cells[k]; sim.dnH[c] = cr.uf[c] / sim.depth; sim.dnJ[c] = 0; set.add(c); }
        cr.wired = sim.dnCells = Int32Array.from(set).sort();
        again = true;
      }
      if (again) for (let k = 0; k < cr.cells.length; k++) sim.dnT[cr.cells[k]] = st.T;
    }
  }
  // Move the crawl space's air on to the solver's time (control calls it before every step): the joules that came
  // down through the floor since the last call, what its walls, its earth and its vents trade over that time, and
  // its moisture. Then the rooms are handed its new temperature. (The joules are the ones the solver counted, so
  // the books balance; only where a long step is too long for the heat the crawl space holds, which is a layout set
  // to store no heat, is the floor's share worked out from the rooms' air instead.)
  function crawlStep(sim) {
    const cr = sim.crawl;
    if (!cr) return;
    const st = cr.state, dt = (sim.time || 0) - st.last;
    crawlWire(sim);
    let J = 0;
    if (cr.cols) for (let k = 0; k < cr.cols.length; k++) { const q = cr.cols[k]; J += sim.dnJ[q]; sim.dnJ[q] = 0; }
    else { const vol = sim.dx * sim.dx * sim.depth; for (let k = 0; k < cr.cells.length; k++) { const c = cr.cells[k]; J += sim.dnJ[c] * vol; sim.dnJ[c] = 0; } }
    if (!(dt > 0)) { st.last = sim.time || 0; return; }
    st.last = sim.time;
    const tout = sim.tout, tnear = (cr.tground + tout) / 2, wind = sim.windSpeed || 0, ho = FILM_STILL + FILM_PER_SPEED * wind, tin = crawlAbove(sim);
    const qUp = cr.air * leakInflow(sim), flow = crawlVentFlow(cr.vent, wind, st.T - tout);
    const gA = cr.per * cr.out / (1 / FILM_STILL + cr.rw + 1 / ho), gV = AIR.rhoCp * (flow + qUp), gE = cr.uaBuried + cr.uaGround, T0 = st.T;
    const counted = dt * cr.uaFloor <= 0.5 * cr.cap;
    st.T = counted ? (cr.cap * T0 + J + dt * ((gA + gV) * tout + gE * tnear)) / (cr.cap + dt * (gA + gV + gE))
      : (cr.cap * T0 + dt * (cr.uaFloor * tin + (gA + gV) * tout + gE * tnear)) / (cr.cap + dt * (cr.uaFloor + gA + gV + gE));
    // moisture: the outdoor air through the vents and in place of what went up into the building, and the earth
    const ts = crawlEarthT(cr, st.T, tnear), ws = psy.wSat(ts), mAir = AIR.rho * cr.volume, m = AIR.rho * (flow + qUp), kg = cr.damp || st.w > ws ? CRAWL.film / AIR.cp * cr.area : 0, w0 = st.w;
    st.w = (mAir * w0 + dt * (m * sim.humOut + kg * ws)) / (mAir + dt * (m + kg));
    cr.flow = flow; cr.qUp = qUp;
    // (W into the crawl space's air, as they were over this stretch, and the water its earth gave off, kg/s)
    cr.parts = { floor: counted ? J / dt : cr.uaFloor * (tin - st.T), air: gA * (tout - st.T), vents: AIR.rhoCp * flow * (tout - st.T), up: AIR.rhoCp * qUp * (tout - st.T), ground: gE * (tnear - st.T), stored: cr.cap * (st.T - T0) / dt, earthWater: kg * (ws - st.w), ts };
    crawlWire(sim, true);
  }
  // A crawl space's readings for the page: { T, w, rh, ach, flow, ts, parts }, or null
  const crawlNow = (sim) => { const cr = sim && sim.crawl, st = cr && cr.state; return st && st.T != null ? { T: st.T, w: st.w, rh: Math.min(1, psy.rhOf(st.T, st.w)), flow: cr.flow, ach: cr.volume > 0 ? cr.flow * 3600 / cr.volume : 0, ts: crawlEarthT(cr, st.T, (cr.tground + sim.tout) / 2), parts: cr.parts } : null; };
  // A basement's shell (rasterize calls it after shellLosses). Its outside walls pass to the ground what the
  // handbook's sum gives for the part under the ground (their cells get the conductivity that makes it so: the cells
  // outside them are ground, held at sim.tgnd). The part that stands out of the ground, and the windows and doors in
  // those walls, lose to the outdoor air (sim.sideH, on the room cells beside them). Its floor loses to the ground,
  // less the further a cell is from the outside walls (sim.botH). owner: which wall each solid cell came from;
  // opens: the openings in its outside walls ({ o, cells, w0 }), which the grid left as wall. What it found is kept
  // in sim.below (floorU: W/m2.K for each cell of floor; mark: the cells of the outside walls; the sums in W/K).
  // A wall with its own `out` (wallOut, wallZf) goes by its own depth in the ground: a walk-out side is all above the
  // ground and loses to the outdoor air over its whole height, the floor beside it is the edge of a slab on the
  // ground, and the leaks go by how much of each wall stands out (sim.below.tight: that share of all the outside
  // wall; sim.below.gz: for each cell, how high the ground lies above the basement's floor by the nearest outside
  // wall, which is how the views draw the ground; null where every wall has the basement's own).
  function basementShell(scene, sim, owner, B, opens) {
    const { nx, ny, n, dx, solid, roomOf, kCond, rhoCp, wz } = sim, H = sim.depth, high = sim.roomHigh || [];
    const mark = new Uint8Array(n), thickOf = new Map();
    const varied = ownOuts(scene.walls), zfOf = (wi) => wallZf(B, scene.walls[wi]);
    const thick = (wi) => { let v = thickOf.get(wi); if (v == null) { v = 2 * rasterHalf(rasterLine(scene.walls[wi], dx).t, dx); thickOf.set(wi, v); } return v; };
    // the cells of the outside walls: a wall's cells with ground within the wall's own thickness of them
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = i + j * nx;
      if (!solid[c] || owner[c] < 0) continue;
      const D = thick(owner[c]), r = Math.max(1, Math.round(D / dx));
      let out = false;
      for (let b = Math.max(0, j - r); b <= Math.min(ny - 1, j + r) && !out; b++) for (let a = Math.max(0, i - r); a <= Math.min(nx - 1, i + r); a++) if (roomOf[a + b * nx] === -2) { out = true; break; }
      if (!out) continue;
      mark[c] = 1;
      const zf = zfOf(owner[c]);
      if (zf > 0) {
        // (the solver puts a film of still air on each face of the wall; the handbook's sum has the inside one in it and none outside)
        const u = wallBelowU(wallR(scene.walls[owner[c]]) + 1 / FILM_STILL, 0, zf) * zf / ((wz[c] || 1) * H);
        kCond[c] = Math.min(D / Math.max(0.02, 1 / u - 2 / FILM_STILL), 0.1 * rhoCp[c] * dx * dx / SIM_DT);
      } else kCond[c] = Math.min(kCond[c], D / 1000);      // (a walk-out side: nothing of it is in the ground; all it loses goes to the outdoor air, below)
    }
    const ho = FILM_STILL + FILM_PER_SPEED * (sim.windSpeed || 0), add = new Map();      // (add: W/K to the outdoor air, by room cell)
    const put = (c, g) => add.set(c, (add.get(c) || 0) + g);
    const around = (c) => { const i = c % nx, j = (c / nx) | 0; return [i > 0 ? c - 1 : -1, i < nx - 1 ? c + 1 : -1, j > 0 ? c - nx : -1, j < ny - 1 ? c + nx : -1]; };
    const outOf = (r, zf) => Math.max(0, (high[r] > 0 ? high[r] : H) - zf);      // how far room r's wall stands out of the ground, where the floor lies zf under it
    let wallUA = 0, aboveUA = 0, openUA = 0, floorUA = 0, sides = 0, outSum = 0;
    const lk = new Map();      // (what each room cell's leaks go by: the height of wall above the ground beside it)
    for (let c = 0; c < n; c++) {
      if (!(roomOf[c] >= 0)) continue;
      for (const q of around(c)) {
        if (q < 0 || !mark[q]) continue;
        const r = wallR(scene.walls[owner[q]]), zf = zfOf(owner[q]), up = outOf(roomOf[c], zf);
        if (up > 0) { const g = up * dx / (1 / FILM_STILL + r + 1 / ho); put(c, g); aboveUA += g; }
        if (zf > 0) wallUA += wallBelowU(r + 1 / FILM_STILL, 0, zf) * zf * dx;
        sides++; outSum += B.depth - zf; lk.set(c, (lk.get(c) || 0) + B.depth - zf);
      }
    }
    for (const e of opens) {
      const near = new Set();
      for (const c of e.cells) for (const q of around(c)) if (q >= 0 && roomOf[q] >= 0) near.add(q);
      if (!near.size) continue;
      const span = openingSpan(e.o, H), hO = span[1] - span[0], up = outOf(roomOf[near.values().next().value], wallZf(B, e.w0));
      const gO = e.o.w * hO / (1 / shutOf(e.o).c + 1 / FILM_STILL + 1 / ho), gW = e.o.w * Math.min(hO, up) / (1 / FILM_STILL + wallR(e.w0) + 1 / ho);      // (what it passes, and the wall it takes the place of)
      for (const c of near) put(c, (gO - gW) / near.size);
      openUA += gO; aboveUA -= gW;
    }
    {
      const cellVol = dx * dx * H, list = new Set(sim.sideCells);
      for (const [c, g] of add) { const v = Math.max(0, g) / cellVol; if (v > 0) { sim.sideH[c] += v; list.add(c); } }
      sim.sideCells = Int32Array.from(list).sort();
    }
    // the floor: every cell of it by how far it is from the outside walls (straight and diagonal steps over the grid)
    const fu = new Float32Array(n), bot = [], spread = (d, from) => gridSpread(nx, ny, d, from);
    const d = new Float32Array(n).fill(1e9);
    let gz = null, tight = B.out / B.depth;
    sim.botH.fill(0);
    if (!varied) {
      for (let c = 0; c < n; c++) if (mark[c] || roomOf[c] === -2) d[c] = 0;
      spread(d, null);
      for (let c = 0; c < n; c++) {
        if (!(roomOf[c] >= 0)) continue;
        const u = floorBelowU(B.rf, B.zf, Math.max(0.5, d[c] - 0.5) * dx);
        fu[c] = u; sim.botH[c] = u / H; bot.push(c); floorUA += u * dx * dx;
      }
    } else {
      // Walls at different depths: heat from a point of the floor takes the easiest way out, the arc to the wall for
      // which x + zf / 2 is least (x: how far the wall is, zf: how deep the floor lies under the ground there). Each
      // wall's cells begin at their own zf / 2, in cells, and the way over the grid is added to it.
      for (let c = 0; c < n; c++) if (mark[c]) d[c] = zfOf(owner[c]) / (2 * dx);
      spread(d, null);
      for (let c = 0; c < n; c++) {
        if (!(roomOf[c] >= 0)) continue;
        const u = floorBelowCell(B.rf, Math.max(0.5, d[c] - 0.5) * dx, dx);
        fu[c] = u; sim.botH[c] = u / H; bot.push(c); floorUA += u * dx * dx;
      }
      // how high the ground lies round the basement, for the views: at each cell of ground, what the nearest outside wall says
      const d2 = new Float32Array(n).fill(1e9), from = new Int32Array(n).fill(-1);
      for (let c = 0; c < n; c++) if (mark[c]) { d2[c] = 0; from[c] = c; }
      spread(d2, from);
      // (where two walls meet, their cells say the mean of the two, so the ground beyond a corner lies between the two sides)
      const meet = new Float32Array(n);
      for (let c = 0; c < n; c++) if (mark[c]) {
        const i = c % nx, j = (c / nx) | 0, z0 = zfOf(owner[c]), r = Math.max(1, Math.round(thick(owner[c]) / dx));
        let other = 0, k = 0;
        for (let b = Math.max(0, j - r); b <= Math.min(ny - 1, j + r); b++) for (let a = Math.max(0, i - r); a <= Math.min(nx - 1, i + r); a++) { const q = a + b * nx; if (mark[q] && owner[q] !== owner[c]) { other += zfOf(owner[q]); k++; } }
        meet[c] = k ? (z0 + other / k) / 2 : z0;
      }
      gz = new Float32Array(n).fill(B.zf);
      for (let c = 0; c < n; c++) if (from[c] >= 0) gz[c] = meet[from[c]];
      // the leaks: a basement leaks through what stands out of the ground, each stretch of wall by its own height above it
      const leak = LEAKS[scene.env.leak] || LEAKS.none, cellVol = dx * dx * H, cells = [...lk.keys()].filter((c) => lk.get(c) > 0);
      tight = sides ? outSum / (sides * B.depth) : 0;
      if (leak.ach50 > 0 && cells.length && tight > 0) {
        sim.ventCells = Int32Array.from(cells); sim.ventW = Float32Array.from(cells, (c) => lk.get(c) / outSum / cellVol);
        sim.leakEla = leakArea(leak.ach50, airVolume(sim, sim.indoorCells)) * tight;
      } else { sim.ventCells = new Int32Array(0); sim.ventW = new Float32Array(0); sim.leakEla = 0; sim.leakQ = 0; }
      sim.vent.fill(0);
      updateLeak(sim);
    }
    sim.botCells = Int32Array.from(bot);
    sim.below = { out: B.out, zf: B.zf, mark, floorU: fu, wallUA, aboveUA, openUA, floorUA, tight, gz, varied };
  }
  // The outdoor air the leaks pass right now: by how much warmer or colder the rooms are than outdoors, and the wind.
  // (works for the flat solver and for 3D air alike)
  function updateLeak(sim) {
    const crawlSt = sim.crawl && sim.crawlAir > 0 && sim.crawl.state.T != null ? sim.crawl.state : null;
    sim.humLeak = leakHumidity(sim.humOut, sim.leakGround);
    if (crawlSt) sim.humLeak += sim.crawlAir * (crawlSt.w - sim.humOut);      // (a crawl space of its own: that share of the leak air is its air, with its moisture)
    {
      // Half of the air that leaks into a building over a crawl space or basement comes up through the floor (leakAir),
      // and that half arrives at the temperature of the space under the floor, which sits part of the way between
      // indoors and outdoors (the same share the floor's own heat loss goes by). The rest comes in at the outdoor temperature.
      const ic = sim.indoorCells, la = sim.leakAir;
      let tin = sim.tout;
      if (la && ic && ic.length) { let s = 0; for (let k = 0; k < ic.length; k++) s += sim.T[ic[k]]; tin = s / ic.length; }
      sim.tLeak = la ? sim.tout + la.air * (1 - la.share) * (tin - sim.tout) : sim.tout;
      if (crawlSt) sim.tLeak += sim.crawlAir * (crawlSt.T - sim.tout);      // (and at its temperature)
    }
    // the air the fans draw in through the cracks comes in as outdoor air is right now
    const mc = sim.makeupCells;
    if (mc && mc.length) { const t = sim.tLeak == null ? sim.tout : sim.tLeak; for (let i = 0; i < mc.length; i++) { sim.srcT[mc[i]] = t; sim.srcW[mc[i]] = sim.humLeak; } }
    // a make-up air unit hands in the outdoor air as it is right now, warmed to its setting when outdoors is colder
    // (where the cracks let air into the same cells, the two are mixed by how much each brings)
    const wu = sim.warmed;
    if (wu && wu.length) {
      const tC = sim.tLeak == null ? sim.tout : sim.tLeak, src = sim.src, crk = sim.crk;
      for (const m of wu) {
        const tM = Math.max(m.temp, sim.tout);
        for (let i = 0; i < m.cells.length; i++) {
          const c = m.cells[i], own = crk ? Math.max(0, src[c] - crk[c]) : 1, cracks = crk ? Math.max(0, crk[c]) : 0, k = own + cracks > 0 ? own / (own + cracks) : 1;
          sim.srcT[c] = k * tM + (1 - k) * tC; sim.srcW[c] = k * sim.humOut + (1 - k) * sim.humLeak;
          if (m.gas && sim.srcC) {
            // (per m3 of its air: the gas burned to warm it, and what that flame leaves in the air)
            const g = makeupGas(1, m.temp, sim.tout);
            sim.srcW[c] += k * g * GAS.water / AIR.rho; sim.srcC[c] = k * g * GAS.co2 * 1e6;
          }
        }
      }
    }
    if (!(sim.leakEla > 0)) { if (sim.leakQ) sim.setLeak(0); return; }
    const cells = sim.indoorCells, T = sim.T;
    let s = 0;
    for (let k = 0; k < cells.length; k++) s += T[cells[k]];
    // Wind and warmth move air through the cracks both ways; a fan that is not matched by another pushes air through
    // them one way. The two do not add: together they come to the root of the sum of their squares (the usual rule
    // for an unbalanced fan), so the two-way trade is what is left of that once the fan's own air is taken off.
    // (storeys joined by wells: half of the one-way air the column draws through this storey's cracks comes off the trade, see joinStoreys)
    const natural = Math.max(0, leakFlow(sim.leakEla, cells.length ? s / cells.length - sim.tout : 0, sim.windSpeed || 0, sim.above || sim.storeys) - (sim.stackOne || 0) / 2), fans = sim.mechLeak || 0;
    sim.setLeak(Math.max(0, Math.sqrt(natural * natural + fans * fans) - fans));
  }

  function control(sim, dt, long) {
    crawlStep(sim);
    updateLeak(sim);
    humidityControl(sim, dt, long);
    const units = sim.units;
    if (!units || !units.length) return;
    const T = sim.T, heat = sim.heat;
    for (const u of units) {
      const cells = u.senseCells || (u.room >= 0 && sim.rooms[u.room] ? sim.rooms[u.room] : u.cells);
      const back = u.viaReturn && u.viaReturn.tReturn === u.viaReturn.tReturn ? u.viaReturn.tReturn : null;      // (its return air, all from other storeys)
      if (!cells.length && back == null) continue;
      if (u.box) boxLimits(sim, u, cells);
      // most it can give: its size, and for a ducted unit what the air passing through can carry
      const hp = u.hp;
      if (hp) {
        // a heat pump: the most it can give in this weather (its data sheet, or its size), within what its air can carry
        u.mostH = heatMost(hp, u.gas, sim.tout); u.mostC = heatPumpMost(hp, false, sim.tout);
        u.capH = Math.min(u.airH == null ? Infinity : u.airH, u.mostH); u.capC = Math.min(u.airC == null ? Infinity : u.airC, u.mostC);
        u.cap = Math.max(u.mostH, u.mostC, 1e-3);
      }
      const capH = u.capH == null ? u.cap : u.capH, capC = u.capC == null ? u.cap : u.capC;
      let sum = 0;
      for (let k = 0; k < cells.length; k++) sum += T[cells[k]];
      u.sense = back != null ? back : sum / cells.length;
      if (u.sat != null) continue;      // it holds its supply air at a setting: its coil is set where the air passes it (sim.updateDucts)
      let out;
      if (hp && hp.cycle && !long) {
        // On and off, start by start (see HP_CPH above). The thermostat goes by a reading that follows the room
        // slowly, so that the room's swing with every run does not chop the turns short: the air it senses is
        // smoothed twice over, each time over one turn's length (u.lag1, then u.lag). Smoothed once, a room whose
        // air jumps several degrees when a big unit starts still moved the reading within each turn, and the
        // turns came out a third shorter than the rule's; twice, a turn's swing reaches it forty times smaller.
        // What the room asks for is reckoned from it as the plain rule below does: all the unit has at 1 K from
        // the set point. That, over what it gives while running, is the share X of the time it is needed; a run
        // then lasts 900 / (N (1 - X)) seconds and a rest 900 / (N X).
        const now = sim.time, was = u.run || 0, follow = 1 - Math.exp(-dt * hp.cph / 3600);
        u.lag1 = u.lag1 == null || u.lag1 !== u.lag1 ? u.sense : u.lag1 + (u.sense - u.lag1) * follow;
        u.lag = u.lag == null || u.lag !== u.lag ? u.lag1 : u.lag + (u.lag1 - u.lag) * follow;
        let f = u.setpoint - u.lag;
        if (f > 1) f = 1; else if (f < -1) f = -1;
        if (f > 0 ? u.mode === 'cool' : u.mode === 'heat') f = 0;
        const dir = f >= 0 ? 1 : -1, most = dir > 0 ? capH : capC, want = Math.abs(f) * most, on = Math.min(most, heatPumpOn(hp, dir > 0, sim.tout)), X = on > 0 ? want / on : 0;
        let run = 0, level = on;                                // run: +1 heating, -1 cooling, 0 stopped
        if (X >= 1) { run = dir; level = want; }                // asked for all it gives while running, or more: it runs on, and gives what is asked
        else if (X >= HP_IDLE) {
          if (was === dir) run = now - u.startAt < 900 / (hp.cph * (1 - X)) ? dir : 0;
          else run = now - u.stopAt < 900 / (hp.cph * X) ? 0 : dir;
        }
        if (run && was !== run && (was || now - u.stopAt < HP_REST)) run = 0;      // its rest before any start (and it stops before it turns from heating to cooling)
        if (run && !was) u.startAt = now; else if (!run && was) u.stopAt = now;
        u.run = run; u.level = run * level;
        out = run ? u.level * (1 - Math.exp(-(now + dt - u.startAt) / HP_START)) : 0;
      } else if (u.store) {
        // a heated floor answers over hours: a plain proportional rule, full output 1.5 K below the set point
        let frac = (u.setpoint - u.sense) / 1.5;
        if (frac > 1) frac = 1; else if (frac < 0) frac = 0;
        out = frac * capH;
        if (!long) { const maxStep = u.cap * dt / 5; out = u.out + Math.max(-maxStep, Math.min(maxStep, out - u.out)); }
      } else if (long) {
        // Long steps. The air of the room is taken as one store of heat C (J/K) that hands heat on
        // to floors and furnishings at g (W/K): with the output held for a step dt, it moves from T to
        //   T' = a T + (1 - a) (output + everything else) / g,   a = exp(-dt g / C)
        // "Everything else" (losses, the sun) is read off the step just taken, and the output that
        // would land exactly on the set point follows:
        //   change = g / (1 - a) x [(set point - T) - a (T - T before)]
        // (for bare air, C / dt x [gap - how far it moved]). 60% of that change is made, which
        // stays steady when the room answers more strongly than this picture of it says.
        const g = u.massG || 0, x = dt * g / u.heatCap, a = Math.exp(-x);
        const k = 0.6 * (x > 1e-6 ? g / (1 - a) : u.heatCap / dt), err = u.setpoint - u.sense;
        const first = u.tPrev == null, moved = first ? 0 : u.sense - u.sensePrev;
        u.sensePrev = u.sense; u.tPrev = sim.time;
        // Where the room answers more sharply than this picture of it (in 3D air the thermostat sits in
        // warm air that the floor's stores hardly touch), the reading would swing to and fro across the
        // set point. Each such swing of more than 0.1 K eases the rule off; it firms up again while
        // the reading stays on one side.
        if (!first && u.errPrev != null) {
          if (err * u.errPrev < 0 && Math.abs(err - u.errPrev) > 0.1) u.ease = Math.max(0.12, (u.ease || 1) * 0.6);
          else if (err * u.errPrev > 0) u.ease = Math.min(1, (u.ease || 1) * 1.1);
        }
        u.errPrev = err;
        out = u.out + (u.ease || 1) * k * (err - a * moved);
        if (g > 0 && u.massCells.length) {
          // The floors and furnishings are still warming (or cooling) toward the room, and take
          // less from the air as they do. Allow for how far they moved in the last step and how
          // far they will move in this one with the air at its set point. (What a store heads for
          // is the air it touches. In 3D air that is the air at the floor, which stays cooler than
          // the air the thermostat reads; that gap is taken to stay as it is.)
          const Tm = sim.Tm, mc = u.massCells;
          let tm = 0, ta = 0;
          for (let q = 0; q < mc.length; q++) { tm += Tm[mc[q]]; ta += T[mc[q]]; }
          tm /= mc.length; ta /= mc.length;
          const ahead = (ta + err - tm) * (1 - Math.exp(-dt * g / u.massCap));
          if (!first && u.tmPrev != null) out -= g * 0.5 * ((tm - u.tmPrev) + ahead);
          u.tmPrev = tm;
        }
        if (out > capH) out = capH; else if (out < -capC) out = -capC;
        if (u.mode === 'heat' && out < 0) out = 0; else if (u.mode === 'cool' && out > 0) out = 0;
        u.level = null; u.run = 0; u.lag = null; u.lag1 = null;       // (an on-and-off unit: over a long step its starts are not followed one by one)
      } else {
        let frac = u.setpoint - u.sense;
        if (frac > 1) frac = 1; else if (frac < -1) frac = -1;
        if (u.mode === 'heat' && frac < 0) frac = 0; else if (u.mode === 'cool' && frac > 0) frac = 0;
        const maxStep = u.cap * dt / 5;
        out = u.out + Math.max(-maxStep, Math.min(maxStep, frac * (frac > 0 ? capH : capC) - u.out));
      }
      if (u.box) {
        // (a box: only its reheat is heat of its own, and that goes into the air it passes: sim.updateDucts)
        const rh = Math.max(0, out);
        sim.totalPower += rh - u.reheat; u.reheat = rh; u.out = out;
        boxFlow(sim, u, long);
      } else if (out !== u.out) {
        // a ducted unit's heat goes into its supply air (sim.updateDucts), not the air around it
        if (!u.ducted) {
          const d = (out - u.out) / u.vol, into = u.store ? sim.massQ : heat;
          for (let k = 0; k < u.cells.length; k++) into[u.cells[k]] += d;
        }
        sim.totalPower += out - u.out; u.out = out;
      }
    }
  }

  // Dehumidifiers and humidifiers: run by how far the room's humidity is from the setting (full
  // rate 5% of relative humidity away). Water taken out of the air gives up its latent heat to
  // the room, and the machine's electricity ends up there too; water evaporated takes that heat.
  function humidityControl(sim, dt, long) {
    const list = sim.hunits;
    if (!list || !list.length || !sim.humOn || !sim.humSrc) return;
    const { T, hum, heat, humSrc } = sim, cellVol = sim.dx * sim.dx * sim.depth;
    for (const hu of list) {
      const cells = hu.room >= 0 && sim.rooms[hu.room] ? sim.rooms[hu.room] : hu.cells;
      let t = 0, w = 0;
      for (let k = 0; k < cells.length; k++) { t += T[cells[k]]; w += hum[cells[k]]; }
      t /= cells.length; w /= cells.length;
      const rh = 100 * psy.rhOf(t, w);
      let frac = (hu.dry ? rh - hu.target : hu.target - rh) / 5;
      if (frac > 1) frac = 1; else if (frac < 0) frac = 0;
      if (long && frac > 0) {
        // over a long step, no more than half of what separates the room from the setting
        const gap = Math.abs(w - psy.wFromRh(t, hu.target / 100)) * AIR.rho * cells.length * cellVol;
        frac = Math.min(frac, 0.5 * gap / (hu.rate * dt));
      }
      const dm = (hu.dry ? -1 : 1) * frac * hu.rate / (AIR.rho * hu.vol);
      const q = frac * ((hu.dry ? 1 : -1) * psy.L_VAP * hu.rate + hu.watts) / hu.vol;
      if (dm !== hu.dm || q !== hu.q) {
        for (let k = 0; k < hu.cells.length; k++) { const c = hu.cells[k]; humSrc[c] += dm - hu.dm; heat[c] += q - hu.q; }
        sim.totalPower += (q - hu.q) * hu.vol;
        hu.dm = dm; hu.q = q;
      }
      hu.frac = frac; hu.rh = rh; hu.total += frac * hu.rate * dt;
    }
  }

  // Fast-forward, one cycle: set the thermostats for the stretch ahead, let the air run
  // for a moment while its mean flow is gathered, then take one long step of heat, moisture
  // and tracers with that flow. ffEnd returns the length to use for the next long step: longer
  // while little is changing, shorter when the air temperature is moving quickly.
  const FF_SPIN = 12, FF_MIN = 2, FF_MAX = 600;
  function ffBegin(sim, Dt, scene) { if (scene) applyWeather(scene, sim); control(sim, Dt + FF_SPIN * SIM_DT, true); if (sim.redo && scene) rasterize(scene, sim); sim.beginMean(); }
  // A VAV box has asked for a different amount of air (sim.redo): solve the ducts again, with everything else as it is.
  const redo = (scene, sim) => { if (!sim.redo) return false; rasterize(scene, sim); return true; };
  function ffEnd(sim, Dt) {
    sim.longStep(Dt);
    const ch = sim.stats.longChange, k = ch > 1e-9 ? Math.max(0.5, Math.min(1.5, 0.2 / ch)) : 1.5;
    return Math.max(FF_MIN, Math.min(FF_MAX, Dt * k));
  }
  function fastForward(sim, Dt, scene) {
    ffBegin(sim, Dt, scene);
    for (let k = 0; k < FF_SPIN; k++) { sim.step(SIM_DT); sim.addMean(); }
    return ffEnd(sim, Dt);
  }

  // Rough efficiency of a heat pump (heat moved per unit of electricity): 45% of the ideal
  // (Carnot) value between coil temperatures about 10 K beyond the air on each side.
  function heatPumpCop(heating, tin, tout) {
    const hot = (heating ? tin : tout) + 273.15 + 10, cold = (heating ? tout : tin) + 273.15 - 10;
    return Math.max(1, Math.min(7, 0.45 * (heating ? hot : cold) / Math.max(5, hot - cold)));
  }
  // The electricity a heat pump draws to move `out` W of heat (negative: cooling), W. A variable-speed
  // unit turns down to about 30% of its size; asked for less, it runs on and off, and every start costs
  // it. The rating standards' rule for that (AHRI 210/240) is used: efficiency falls in a straight line,
  // by a quarter as the load nears nothing. So in mild weather a unit much too big for its load does
  // worse than its rated efficiency says, which is what field studies of ductless units find.
  const HP_TURNDOWN = 0.3, HP_CYCLING = 0.25;

  // A heat pump set from its maker's data sheet. A sheet gives, at a few outdoor temperatures, the heat the
  // unit gives (or takes) and the electricity it draws: at the most it can do, at its rated point and at the
  // least it turns down to.
  //   d.sheet = { heat: [{ t, least: [q, p], rated: [q, p], most: [q, p] }, ...], cool: [...] }
  //   t: outdoor temperature, C; q: W of heat (or of cooling); p: W of electricity. Any pair, or its p, may be missing.
  // How it is read (the sheet gives points; these join them):
  //   - at a sheet temperature the electricity runs in straight lines between the published points; below the
  //     lowest point that has a draw, that point's efficiency holds
  //   - a temperature with one such point takes the shape of the nearest temperature with more, through its own point
  //   - between sheet temperatures: straight lines, at the same share of the most the unit can give
  //   - beyond them: toward harsher weather the most it can give keeps falling as between the last two, toward
  //     milder it stays; the efficiency changes as the ideal cycle's does
  //   - a room warmer or cooler than the rating's (70 F heating, 80 F cooling): the efficiency changes as the
  //     ideal cycle's does; the most it can give is left as published
  // Not in it: defrosting, the draw while resting.
  const SHEET_ROOM = { heat: 21.111, cool: 26.667 };
  const idealCop = (heating, tin, tout) => { const hot = (heating ? tin : tout) + 283.15, cold = (heating ? tout : tin) + 263.15; return (heating ? hot : cold) / Math.max(5, hot - cold); };
  function sheetSide(list, heating) {
    const pair = (a) => (Array.isArray(a) && a[0] > 0 ? [+a[0], a[1] > 0 ? +a[1] : 0] : null);
    const rows = [];
    for (const r of Array.isArray(list) ? list : []) {
      if (!r || !Number.isFinite(r.t)) continue;
      const least = pair(r.least), pts = [least, pair(r.rated), pair(r.most)].filter(Boolean);
      if (!pts.length) continue;
      const most = Math.max(...pts.map((p) => p[0])), pw = [];
      for (const p of pts.filter((x) => x[1] > 0).sort((a, b) => a[0] - b[0])) { if (pw.length && p[0] - pw[pw.length - 1][0] < 1e-6) pw.pop(); pw.push(p); }
      rows.push({ t: +r.t, most, least: least ? Math.min(1, least[0] / most) : null, pw, donor: null });
    }
    rows.sort((a, b) => a.t - b.t);
    const cr = rows.filter((r) => r.pw.length);
    if (!cr.length) return null;
    for (const r of cr) {
      if (r.pw.length > 1) continue;
      for (const o of cr) if (o.pw.length > 1 && (!r.donor || Math.abs(o.t - r.t) < Math.abs(r.donor.t - r.t))) r.donor = o;
    }
    return { heating, rows, cr, lr: rows.filter((r) => r.least != null), room: heating ? SHEET_ROOM.heat : SHEET_ROOM.cool };
  }
  // heat per watt on one row of a sheet, at a share f of the most that row gives
  const sheetOwn = (r, f) => {
    const q = f * r.most, pw = r.pw;
    if (q <= pw[0][0]) return pw[0][0] / pw[0][1];
    for (let i = 1; i < pw.length; i++) if (q <= pw[i][0]) { const a = pw[i - 1], b = pw[i]; return q / (a[1] + (b[1] - a[1]) * (q - a[0]) / (b[0] - a[0])); }
    return pw[pw.length - 1][0] / pw[pw.length - 1][1];
  };
  const sheetRow = (r, f) => { if (!r.donor) return sheetOwn(r, f); const f0 = r.pw[0][0] / r.most; return sheetOwn(r.donor, f) * sheetOwn(r, f0) / sheetOwn(r.donor, f0); };
  // the most a sheet's unit can give at an outdoor temperature, W
  function sheetMost(side, tout) {
    const R = side.rows, n = R.length;
    if (n === 1) return R[0].most;
    if (tout <= R[0].t || tout >= R[n - 1].t) {
      const cold = tout <= R[0].t, a = cold ? R[0] : R[n - 1], b = cold ? R[1] : R[n - 2];
      if (cold !== side.heating) return a.most;                                        // milder than the sheet goes
      return Math.max(0, Math.min(a.most, a.most + (a.most - b.most) / (a.t - b.t) * (tout - a.t)));
    }
    for (let i = 1; i < n; i++) if (tout <= R[i].t) return R[i - 1].most + (R[i].most - R[i - 1].most) * (tout - R[i - 1].t) / (R[i].t - R[i - 1].t);
    return R[n - 1].most;
  }
  // the least it turns down to, W: the share of its most that the nearest sheet temperature gives (30% where the sheet does not say)
  function sheetLeast(side, tout) {
    let near = null;
    for (const r of side.lr) if (!near || Math.abs(r.t - tout) < Math.abs(near.t - tout)) near = r;
    return (near ? near.least : HP_TURNDOWN) * sheetMost(side, tout);
  }
  // heat per watt of a sheet's unit running steadily at q W
  function sheetCop(side, q, tin, tout) {
    const most = sheetMost(side, tout), f = most > 0 ? Math.min(1, q / most) : 1, C = side.cr, n = C.length, h = side.heating;
    let c, at = tout;
    if (tout <= C[0].t) { c = sheetRow(C[0], f); at = C[0].t; }
    else if (tout >= C[n - 1].t) { c = sheetRow(C[n - 1], f); at = C[n - 1].t; }
    else for (let i = 1; i < n; i++) if (tout <= C[i].t) { const a = sheetRow(C[i - 1], f); c = a + (sheetRow(C[i], f) - a) * (tout - C[i - 1].t) / (C[i].t - C[i - 1].t); break; }
    return Math.max(h ? 1 : 0.5, c * idealCop(h, tin, tout) / idealCop(h, side.room, at));
  }
  // A data sheet as it is kept in a layout: only numbers that make sense, at most a dozen temperatures a side.
  // (a row may hold a temperature and nothing else yet: it is being filled in)
  function cleanSheet(sh) {
    if (!sh || typeof sh !== 'object') return null;
    const ok = (v) => Number.isFinite(+v) && +v > 0 && +v < 1e6;
    const side = (list) => (Array.isArray(list) ? list : []).slice(0, 12).map((r) => {
      if (!r || !Number.isFinite(+r.t) || Math.abs(+r.t) > 80) return null;
      const o = { t: +r.t };
      for (const k of ['least', 'rated', 'most']) if (Array.isArray(r[k]) && ok(r[k][0])) o[k] = ok(r[k][1]) ? [+r[k][0], +r[k][1]] : [+r[k][0]];
      return o;
    }).filter(Boolean);
    const out = { heat: side(sh.heat), cool: side(sh.cool) };
    if (typeof sh.name === 'string' && sh.name.trim()) out.name = sh.name.trim().slice(0, 60);
    return out;
  }
  // The usual temperatures of a North American data sheet (47, 17 and 5 F heating; 95 and 82 F cooling), empty.
  const blankSheet = () => ({ heat: [{ t: 8.3333 }, { t: -8.3333 }, { t: -15 }], cool: [{ t: 35 }, { t: 27.7778 }] });
  // An example to fill a sheet in with: a 15,000 BTU/h cold-climate ductless unit, the figures of one maker's
  // data sheet (2021). Where the sheet gives the heat per watt and not the draw (5 F and colder: 2.01), the draw is worked from it.
  const SHEET_EXAMPLE = () => {
    const B = 0.29307107, q = (btu) => Math.round(btu * B), at = (f) => Math.round((f - 32) / 1.8 * 1e4) / 1e4;
    return {
      name: 'A 15,000 BTU/h cold-climate ductless unit',
      heat: [
        { t: at(47), least: [q(5150)], rated: [q(16000), 1155], most: [q(24000), 3360] },
        { t: at(17), rated: [q(10000), 830], most: [q(22730), 3090] },
        { t: at(5), most: [q(19360), Math.round(q(19360) / 2.01)] },
        { t: at(-5), most: [q(16000), Math.round(q(16000) / 2.01)] },
        { t: at(-13), most: [q(14400), Math.round(q(14400) / 2.01)] },
      ],
      cool: [{ t: at(95), least: [q(6450)], rated: [q(14000), 1000], most: [q(19000), 2010] }],
    };
  };
  // What a heat pump is, for the sums below: its size, how it runs, and its data sheet when it has one.
  // (run 'cycle': on and off, giving `onShare` of the most it can when on, at most `cph` starts an hour; otherwise it varies its speed)
  function heatPumpSpec(d) {
    if (!d || (d.kind !== 'heatpump' && d.kind !== 'ahu')) return null;
    const sh = d.sheet && typeof d.sheet === 'object' ? d.sheet : null;
    return { size: d.capacity, cycle: d.run === 'cycle', share: Math.max(0.2, Math.min(1, d.onShare > 0 ? d.onShare : 1)), cph: Math.max(1, Math.min(8, d.cph > 0 ? d.cph : HP_CPH)), heat: sh ? sheetSide(sh.heat, true) : null, cool: sh ? sheetSide(sh.cool, false) : null };
  }
  const hpSide = (hp, heating) => (hp ? (heating ? hp.heat : hp.cool) : null);
  // the most it can give in this weather, W (its size, where no sheet says)
  const heatPumpMost = (hp, heating, tout) => { const s = hpSide(hp, heating); return s ? sheetMost(s, tout) : hp.size; };
  // the most heat a unit gives: a gas furnace gives its size in any weather, a heat pump what the weather leaves it
  const heatMost = (hp, gas, tout) => (gas ? hp.size : heatPumpMost(hp, true, tout));
  // the heat it gives while it runs, when asked for less: the least a variable-speed unit turns down to,
  // or the level an on-and-off unit runs at. Asked for less than this, it runs part of the time.
  function heatPumpOn(hp, heating, tout) {
    const s = hpSide(hp, heating), most = s ? sheetMost(s, tout) : hp.size, least = s ? sheetLeast(s, tout) : HP_TURNDOWN * hp.size;
    return hp.cycle ? Math.max(least, hp.share * most) : least;
  }
  // electricity while it runs steadily at q W, W
  const heatPumpSteady = (hp, q, heating, tin, tout) => { const s = hpSide(hp, heating); return q / (s ? sheetCop(s, q, tin, tout) : heatPumpCop(heating, tin, tout)); };
  const plainPump = (size) => ({ size, cycle: false, share: 1, cph: HP_CPH, heat: null, cool: null });
  // how far below that level it is asked to run: 0 running steadily, toward 1 as it runs less and less of the time
  const heatPumpCycling = (out, size, tout, hp) => { const q = Math.abs(out), low = heatPumpOn(hp || plainPump(size), out >= 0, tout); return q > 0 && q < low ? 1 - q / low : 0; };
  // An on-and-off unit (run 'cycle'). The same physics at every speed:
  //   - It runs in turns, as the thermostat of the rating standards does (the NEMA thermostat behind AHRI
  //     210/240's on-and-off figures): needed a share X of the time, it starts 4 N X (1 - X) times an hour,
  //     where N is the most starts an hour (at half the time; 3 for a heat pump, the usual thermostat setting).
  //     So a run lasts 900 / (N (1 - X)) seconds and a rest 900 / (N X): five minutes on when it is hardly
  //     needed, ten on and ten off at half the time, long runs with five-minute rests when it is needed nearly always.
  //   - It rests at least three minutes before any start (these units' own protection).
  //   - After a start the heat reaching the air climbs to its level as 1 - exp(-t / HP_START), while the
  //     electricity is drawn in full from the first moment. HP_START is the time that gives the standards'
  //     loss in their own on-and-off test (six minutes on in every thirty, a quarter loss coefficient: a
  //     fifth less heat per watt than running steadily): 72.5 s. With N = 3 these two rules together give
  //     the standards' straight line to within 3% at every load (check group D12).
  // At normal speed every start is followed (control, below), by a thermostat reading smoothed enough that
  // the room's own swing with each run hardly reaches it, so the turns keep to the rule. Over a stretch of
  // time (fast-forward) the same two rules give the share of the time it runs and so its electricity: heatPumpPower.
  const HP_CPH = 3, HP_REST = 180, HP_START = 72.5, HP_IDLE = 0.02;
  // of the heat a run would give at its level, the share that reaches the air: a run of t seconds
  const startShare = (t) => 1 - HP_START / t * (1 - Math.exp(-t / HP_START));
  // the share of the time an on-and-off unit must run to give a share r of its running level
  function cycleShare(r, cph) {
    if (!(r > 0)) return 0;
    if (r >= 1) return 1;
    let lo = r, hi = 1;
    for (let k = 0; k < 40; k++) { const X = (lo + hi) / 2; if (X * startShare(900 / (cph * (1 - X))) < r) lo = X; else hi = X; }
    return (lo + hi) / 2;
  }
  // The electricity a heat pump draws to move `out` W of heat (negative: cooling) over a stretch of time, W.
  // At or above the level it runs at, it runs steadily. Below, it runs at that level for part of the time:
  // an on-and-off unit by the rules above; a variable-speed one at its least output, by the standards' straight line.
  function heatPumpPower(out, size, tin, tout, hp) {
    const q = Math.abs(out);
    if (!(q > 0)) return 0;
    hp = hp || plainPump(size);
    const heating = out >= 0, low = heatPumpOn(hp, heating, tout);
    if (q >= low) return heatPumpSteady(hp, q, heating, tin, tout);
    if (hp.cycle) return cycleShare(q / low, hp.cph) * heatPumpSteady(hp, low, heating, tin, tout);
    return (q / low) * heatPumpSteady(hp, low, heating, tin, tout) / (1 - HP_CYCLING * (1 - q / low));
  }
  // electricity a thermostat unit's heat pump draws now, W (compressor only)
  function heatPumpDraw(u, tin, tout) {
    if (u.gas && u.out > 0) return 0;      // (heating with gas: no compressor runs. The gas is S.gasUse)
    const hp = u.hp, free = u.free > 0 && u.out < 0 ? Math.min(u.free, -u.out) : 0;      // (cooling an economizer's outdoor air did: the compressor is spared it)
    if (hp && hp.cycle && u.level != null) return u.level ? heatPumpSteady(hp, Math.abs(u.level), u.level > 0, tin, tout) * (free ? 1 + free / u.out : 1) : 0;
    return heatPumpPower(u.out + free, u.cap, tin, tout, hp);
  }
  // the share of the time it runs, giving what it gives now (1: steadily)
  function heatPumpRunShare(u, tout) {
    const hp = u.hp || plainPump(u.cap), low = heatPumpOn(hp, u.out >= 0, tout), q = Math.abs(u.out);
    if (!(q > 0) || q >= low) return 1;
    return hp.cycle ? cycleShare(q / low, hp.cph) : (q / low) / (1 - HP_CYCLING * (1 - q / low));
  }

  // Size and state of a room: floor area (m2), air volume (m3), mean temperature and CO2,
  // mechanical supply and exhaust (m3/s), heat from devices and from surfaces (W).
  function roomStats(scene, sim, r) {
    const cells = sim.rooms && sim.rooms[r];
    if (!cells) return null;
    const { nx, dx, T, co2, src, heat, roomOf } = sim, cellVol = dx * dx * sim.depth, n = cells.length;
    let minI = nx, maxI = 0, minJ = sim.ny, maxJ = 0, t = 0, c2 = 0, sup = 0, exh = 0, q = 0, hw = 0;
    for (let k = 0; k < n; k++) {
      const c = cells[k], i = c % nx, j = (c / nx) | 0;
      if (i < minI) minI = i; if (i > maxI) maxI = i; if (j < minJ) minJ = j; if (j > maxJ) maxJ = j;
      t += T[c]; c2 += co2[c]; q += heat[c]; hw += sim.hum[c];
      const sv = src[c] - sim.crk[c]; if (sv > 0) sup += sv; else exh -= sv;      // (what fans and vents give and take; the air through the cracks has its own line)
    }
    const volume = airVolume(sim, cells), ceil = sim.ceilingHeat(cells), side = sim.sideHeat(cells), other = sim.storeyHeat(cells);
    // (down to a crawl space of its own: the solver has it with the floors between storeys; here it is the room's floor)
    let crawlW = 0;
    if (sim.crawl && sim.crawl.cells && sim.crawl.state.T != null) { const uf = sim.crawl.uf, { dnH, dnT } = sim; for (let k = 0; k < n; k++) { const c = cells[k]; if (uf[c] > 0 && dnH[c] > 0) crawlW += dnH[c] * (dnT[c] - T[c]); } crawlW *= cellVol; }
    let lf = 0;
    for (let k = 0; k < n; k++) lf += sim.vent[cells[k]] + sim.mk[cells[k]];
    return {
      index: r, cells: n, volume, height: sim.roomHigh ? sim.roomHigh[r] : sim.depth,
      // (sideLoss: out through the part of its walls that stands above a lower room beside it)
      sideLoss: side,
      // seen from the side, the floor is the room's width times its depth into the picture
      area: scene.mode === 'section' ? (maxI - minI + 1) * dx * sim.depth : n * dx * dx,
      box: [minI * dx, minJ * dx, (maxI + 1) * dx, (maxJ + 1) * dx],
      temp: t / n, hum: hw / n, co2: 420 + c2 / n, supply: sup * cellVol, exhaust: exh * cellVol, heat: q * cellVol,
      surface: sim.surfaceHeat((c) => roomOf[c] === r) + ceil + side, ceilingLoss: ceil, ach: sup * cellVol * 3600 / volume,
      // down through the floor and out with the air that leaks (W, negative: losing), and the outdoor air the leaks bring in (m3/s)
      floorLoss: sim.floorHeat(cells) + crawlW, crawlLoss: crawlW, leakLoss: sim.leakHeat(cells), leakFlow: lf * cellVol,
      // through the floor between two storeys, W into the room: from the storey above and from the storey below
      storeyUp: other.up, storeyDown: other.down - crawlW,
      // how far the room's air sits above (or below) the outdoor air's pressure, Pa: what its fans and its cracks settle at
      pressure: pressureAt(sim, cells[0]), crack: (() => { let s = 0; for (let k = 0; k < n; k++) s += sim.crk[cells[k]]; return s * cellVol; })(),
    };
  }

  // Air passing through an open window or door right now, m3/s each way, and what is on
  // each side (a room number, or -2 for outdoors).
  function openingFlow(scene, sim, o) {
    const w0 = wallById(scene, o.wall);
    if (!w0 || !o.open) return null;
    const { nx, dx, u, v, solid } = sim, NU = nx + 1;
    const w = rasterLine(w0, dx), L = wallLen(w);
    if (!(L > 0)) return null;
    const half = rasterHalf(w.t, dx), ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L, nxn = -uy, nyn = ux;
    let fwd = 0, back = 0;
    for (const c of openingCells(sim, w, o, half).cells) {
      if (solid[c]) continue;
      const i = c % nx, j = (c / nx) | 0;
      const f = i + j * NU, vn = 0.5 * (u[f] + u[f + 1]) * nxn + 0.5 * (v[c] + v[c + nx]) * nyn;
      if (vn > 0) fwd += vn; else back -= vn;
    }
    // every layer of cells across the wall carries the same air, so average over them
    const k = dx * dx * sim.depth / (2 * half);
    const mx = w.x1 + ux * o.pos, my = w.y1 + uy * o.pos, reach = half + 0.6 * dx;
    const side = (sg) => { const c = sim.cellAt(mx + sg * nxn * reach, my + sg * nyn * reach); return c < 0 ? -2 : sim.roomOf[c]; };
    return { fwd: fwd * k, back: back * k, sideFwd: side(1), sideBack: side(-1) };
  }

  // Rooms: air that is cut off from outdoors when every window and door is shut.
  // sim.roomOf[cell] is the room number, -2 for outdoor air, -1 for solids and open gaps.
  function findRooms(sim, gap) {
    const { nx, ny, n, solid, bc } = sim;
    const id = new Int32Array(n).fill(-1), stack = new Int32Array(n), rooms = [];
    for (let c0 = 0; c0 < n; c0++) {
      if (id[c0] !== -1 || solid[c0] || gap[c0]) continue;
      const cells = [];
      let sp = 0, outside = false;
      stack[sp++] = c0; id[c0] = -3;
      while (sp) {
        const c = stack[--sp];
        cells.push(c);
        const i = c % nx, j = (c / nx) | 0;
        if ((i === 0 && bc.l !== BC_CLOSED) || (i === nx - 1 && bc.r !== BC_CLOSED) || (j === 0 && bc.t !== BC_CLOSED) || (j === ny - 1 && bc.b !== BC_CLOSED)) outside = true;
        if (i > 0) { const d = c - 1; if (id[d] === -1 && !solid[d] && !gap[d]) { id[d] = -3; stack[sp++] = d; } }
        if (i < nx - 1) { const d = c + 1; if (id[d] === -1 && !solid[d] && !gap[d]) { id[d] = -3; stack[sp++] = d; } }
        if (j > 0) { const d = c - nx; if (id[d] === -1 && !solid[d] && !gap[d]) { id[d] = -3; stack[sp++] = d; } }
        if (j < ny - 1) { const d = c + nx; if (id[d] === -1 && !solid[d] && !gap[d]) { id[d] = -3; stack[sp++] = d; } }
      }
      const mark = outside ? -2 : rooms.length;
      for (let k = 0; k < cells.length; k++) id[cells[k]] = mark;
      if (!outside) rooms.push(Int32Array.from(cells));
    }
    sim.roomOf = id; sim.rooms = rooms;
  }

  // Start state: rooms at the indoor temperature, everything else at outdoor,
  // walls at the steady profile between the two, air at rest.
  function resetState(scene, sim) {
    sim.units = null;   // thermostats start from rest
    sim.time = 0;       // the weather is that of the start
    rasterize(scene, sim, { forceClosed: true });
    const n = sim.n, indoor = new Uint8Array(n);
    for (const cells of sim.closedComps) for (let k = 0; k < cells.length; k++) indoor[cells[k]] = 1;
    const shut = Uint8Array.from(sim.solid);
    rasterize(scene, sim);
    // The air in an open doorway between two rooms is indoor air too. (With every opening shut its cells were the
    // shut door, so they are in no room: left alone they would start at the outdoor temperature.) An opening that
    // has outdoor air on one side stays as it was.
    {
      const nx = sim.nx, ny = sim.ny, solid = sim.solid, seen = new Uint8Array(n), stack = [];
      for (let c0 = 0; c0 < n; c0++) {
        if (seen[c0] || !shut[c0] || solid[c0] || indoor[c0]) continue;
        const cells = [];
        let inside = 0, outside = 0;
        seen[c0] = 1; stack.push(c0);
        while (stack.length) {
          const c = stack.pop(), i = c % nx, j = (c / nx) | 0;
          cells.push(c);
          for (const d of [i > 0 ? c - 1 : -1, i < nx - 1 ? c + 1 : -1, j > 0 ? c - nx : -1, j < ny - 1 ? c + nx : -1]) {
            if (d < 0 || solid[d]) continue;
            if (shut[d] && !indoor[d]) { if (!seen[d]) { seen[d] = 1; stack.push(d); } }
            else if (indoor[d]) inside++;
            else outside++;
          }
        }
        if (inside && !outside) for (const c of cells) indoor[c] = 1;
      }
    }
    const T = sim.T, env = scene.env;
    const tout0 = weatherAt(scene, 0).tout;
    const tfar = sim.tgnd == null ? tout0 : sim.tgnd;      // (round a basement: the ground)
    for (let c = 0; c < n; c++) T[c] = indoor[c] ? env.tinit : tfar;
    const wIn = psy.wFromRh(env.tinit, (env.rhIn == null ? 40 : env.rhIn) / 100);
    for (let c = 0; c < n; c++) sim.hum[c] = sim.solid[c] ? 0 : indoor[c] ? wIn : sim.humOut;
    sim.wet.fill(0);
    sim.Tm.set(T);   // floors and furnishings start at the room's temperature
    if (sim.crawl) { sim.crawl.state.T = null; crawlSettle(sim); updateLeak(sim); }      // (a crawl space of its own starts where it would rest)
    sim.settleSoak();   // and holding the water that goes with the room's humidity
    sim.relaxSolids(200);
    sim.u.fill(0); sim.v.fill(0); sim.p.fill(0); sim.smoke.fill(0); sim.co2.fill(0); sim.spd.fill(0);
    sim.time = 0; sim.steps = 0;
    sim.smokeActive = sim.hasSmokeSrc; sim.co2Active = sim.hasCo2Src;
    sim.rebuild();   // puts the prescribed boundary velocities back
    if (sim.roof) {
      // the snow lying on the roof at the start
      const R = sim.roof, start = (env.snowStart || 0) * sim.snowDensity;
      for (let i = 0; i < sim.nx; i++) { R.swe[i] = R.top[i] >= 0 ? start : 0; R.ice[i] = 0; R.water[i] = 0; R.lastE[i] = 0; }
      R.runoff = 0; R.melted = 0; R.frozen = 0; R.fell = 0; R.rained = 0;
      sim.pin.fill(0); sim.pinE.fill(0);
      sim.snowStep(0);
    }
    applyWeather(scene, sim, true);
    updateLeak(sim);
    if (sim.planRoof) { sim.planRoof.reset(env.snowStart || 0, env.tinit); sim.planRoof.publish(sim); sim.topJ.fill(0); }
    // the wind is already blowing outdoors; the first step bends it around the building
    if (env.wind > 0) {
      const from = env.windFrom, section = scene.mode === 'section', ws = env.wind;
      let wx = ws, wy = 0;
      if (from === 'E') wx = -ws;
      else if (from === 'N' && !section) { wx = 0; wy = ws; }
      else if (from === 'S' && !section) { wx = 0; wy = -ws; }
      const { nx, ny, comp, compOpen, uFix, vFix, u, v } = sim, NU = nx + 1;
      const isOpen = (c) => comp[c] >= 0 && compOpen[comp[c]];
      for (let j = 0; j < ny; j++) for (let i = 0; i <= nx; i++) {
        const f = i + j * NU;
        if (!uFix[f] && isOpen(Math.min(i, nx - 1) + j * nx)) u[f] = wx;
      }
      for (let j = 0; j <= ny; j++) for (let i = 0; i < nx; i++) {
        const f = i + j * nx;
        if (!vFix[f] && isOpen(i + Math.min(j, ny - 1) * nx)) v[f] = wy;
      }
    }
  }

  // Cell size: one unit (10 cm or 4 in) is the everyday setting; half of that shows finer detail but is slow.
  // (the large field has normal cells only: at half-size cells it would be sixteen times the work)
  function setDetail(scene, fine) {
    if (isCoarse(scene)) return;                         // (the big cells are what they are)
    const u = unitOf(scene), large = isLarge(scene), span = large ? FIELD.large : FIELD.normal;
    if (large) fine = false;
    scene.dx = r4(fine ? u / 2 : u);
    scene.nx = span[0] * (fine ? 2 : 1); scene.ny = span[1] * (fine ? 2 : 1);
  }
  // Give the layout another field (a key of FIELDS; true and false stand for the large and the normal one). What
  // is drawn keeps its sizes and its place about the middle of the field, so there is room to add on every side.
  // A field too small for the building is refused (false). The big cells are for floor plans.
  function setField(scene, which) {
    const key = which === true ? 'large' : which === false || which == null ? 'normal' : which, to = FIELDS.find((f) => f.key === key);
    if (!to || (to.k > 1 && scene.mode === 'section')) return false;
    if (key === fieldOf(scene)) return true;
    const u = unitOf(scene), W0 = sceneW(scene), H0 = sceneH(scene), W = to.n[0] * to.k * u, H = to.n[1] * to.k * u, cell = to.k * u;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const see = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
    for (const p of everyPlan(scene)) {      // (every storey)
      for (const w of p.walls) { see(w.x1, w.y1); see(w.x2, w.y2); }
      for (const d of p.devices) see(d.x, d.y);
      for (const d of p.ducts || []) { see(d.x1, d.y1); see(d.x2, d.y2); }
    }
    // from the middle of the old field to the middle of the new one, in whole drawing units; into a smaller
    // field, as near to that as keeps everything a cell clear of its edge
    let sx = (W - W0) / 2, sy = (H - H0) / 2;
    if (x1 >= x0) {
      if (x1 - x0 > W - 2 * cell || y1 - y0 > H - 2 * cell) return false;
      const fit = (lo, hi, span, want) => Math.max(cell - lo, Math.min(span - cell - hi, want));
      sx = fit(x0, x1, W, sx); sy = fit(y0, y1, H, sy);
    }
    sx = r4(Math.round(sx / u) * u); sy = r4(Math.round(sy / u) * u);
    for (const p of everyPlan(scene)) {
      for (const w of p.walls) { w.x1 = r4(w.x1 + sx); w.y1 = r4(w.y1 + sy); w.x2 = r4(w.x2 + sx); w.y2 = r4(w.y2 + sy); }
      for (const d of p.devices) { d.x = r4(d.x + sx); d.y = r4(d.y + sy); }
      for (const d of p.ducts || []) { d.x1 = r4(d.x1 + sx); d.y1 = r4(d.y1 + sy); d.x2 = r4(d.x2 + sx); d.y2 = r4(d.y2 + sy); }
      for (const t of p.roomTags || []) { t.x = r4(t.x + sx); t.y = r4(t.y + sy); }
    }
    freshPlans(scene);
    if (scene.blueprint) { scene.blueprint.cx += sx; scene.blueprint.cy += sy; }
    if (scene.cut) scene.cut.at = r4(scene.cut.at + (scene.cut.dir === 'x' ? sy : sx));
    scene.dx = r4(cell); scene.nx = to.n[0]; scene.ny = to.n[1];
    if (key !== 'normal') scene.air3dFine = false;
    if (scene.cut) scene.cut.at = snapCut(scene, Math.max(0, Math.min((scene.cut.dir === 'x' ? H : W) - 1e-6, scene.cut.at)));
    return true;
  }

  // Move a layout to the other grid, cell for cell. Returns how much it grew (1 if nothing changed).
  function convertGrid(scene, grid) {
    const from = unitOf(scene);
    scene.grid = grid === 'ft' ? 'ft' : 'm';
    const to = unitOf(scene);
    if (from === to) return 1;
    const k = (v) => r4(Math.round(v / from * 1e4) / 1e4 * to);
    scene.dx = k(scene.dx);
    for (const p of everyPlan(scene)) {      // (every storey)
      for (const w of p.walls) { w.x1 = k(w.x1); w.y1 = k(w.y1); w.x2 = k(w.x2); w.y2 = k(w.y2); w.t = k(w.t); if (w.out >= 0 && w.out < BASEMENT.all) w.out = r4(scene.grid === 'ft' ? Math.round(w.out / IN) * IN : Math.round(w.out * 100) / 100); }
      for (const o of p.openings) { o.pos = k(o.pos); o.w = k(o.w); }
      for (const d of p.devices) { d.x = k(d.x); d.y = k(d.y); d.w = k(d.w); d.h = k(d.h); }
      for (const d of p.ducts || []) { d.x1 = k(d.x1); d.y1 = k(d.y1); d.x2 = k(d.x2); d.y2 = k(d.y2); }
      for (const t of p.roomTags || []) { t.x = k(t.x); t.y = k(t.y); if (t.height > 0) t.height = scene.grid === 'ft' ? Math.round(t.height / FT * 2) / 2 * FT : Math.round(t.height * 10) / 10; }
    }
    if (scene.blueprint) { const b = scene.blueprint, f = to / from; b.cx *= f; b.cy *= f; b.mpp *= f; }
    if (scene.cut) scene.cut.at = k(scene.cut.at);
    if (scene.roof) scene.roof.over = k(scene.roof.over);
    if (scene.basement) scene.basement.out = r4(scene.grid === 'ft' ? Math.round(scene.basement.out / IN) * IN : Math.round(scene.basement.out * 100) / 100);      // (to the nearest inch or centimetre)
    if (scene.crawl) for (const k of ['height', 'out']) scene.crawl[k] = r4(scene.grid === 'ft' ? Math.round(scene.crawl[k] / IN) * IN : Math.round(scene.crawl[k] * 100) / 100);
    // ceiling height / room depth: to the nearest half foot, or the nearest 10 cm
    for (const p of everyPlan(scene)) p.depth = scene.grid === 'ft' ? Math.round(p.depth / FT * 2) / 2 * FT : Math.round(p.depth * 10) / 10;
    freshPlans(scene);
    return to / from;
  }

  function createSim(scene) {
    const sim = new Sim(scene.nx, scene.ny, scene.dx);
    resetState(scene, sim);
    return sim;
  }

  // Keep a loaded file from breaking the app: fill in anything missing.
  function normalize(s) {
    const base = newScene(s && s.mode === 'section' ? 'section' : 'plan');
    if (!s || typeof s !== 'object') return base;
    base.grid = s.grid === 'ft' ? 'ft' : 'm';
    {
      // fine cells (half a unit), or the large field (twice as many normal cells each way)
      const u = unitOf(base), fine = s.dx > 0 ? s.dx < 0.75 * u : s.nx > 128, k = s.dx > 0 ? Math.round(s.dx / u) : 1;
      if (k >= 2 && base.mode !== 'section') { const f = FIELDS.find((x) => x.key === (k >= 5 ? 'x6' : k === 3 ? 'x3' : 'x2')); base.dx = r4(f.k * u); base.nx = f.n[0]; base.ny = f.n[1]; }      // the big cells
      else if (!fine && s.dx > 0 && s.nx * s.dx > 129 * u) { base.dx = r4(u); base.nx = FIELD.large[0]; base.ny = FIELD.large[1]; }
      else setDetail(base, fine);
    }
    const out = Object.assign(base, {
      name: String(s.name || 'Untitled'),
      note: typeof s.note === 'string' ? s.note.slice(0, 1200) : '',      // (the longest of the examples' notes is under 900)
      depth: num(s.depth, 2.5, 0.2, 50),
    });
    out.env = {
      tout: num(s.env && s.env.tout, 5, -60, 60), tinit: num(s.env && s.env.tinit, 20, -60, 60),
      wind: num(s.env && s.env.wind, 0, 0, 15),
      windFrom: ['W', 'E', 'N', 'S'].includes(s.env && s.env.windFrom) ? s.env.windFrom : 'W',
      rhOut: num(s.env && s.env.rhOut, 60, 1, 100), rhIn: num(s.env && s.env.rhIn, 40, 1, 100),
      // snow lying on the roof at the start (m deep), snowfall (m of snow per hour), rain (mm per hour)
      snowStart: num(s.env && s.env.snowStart, 0, 0, 2), snowfall: num(s.env && s.env.snowfall, 0, 0, 0.3), rain: num(s.env && s.env.rain, 0, 0, 200),
      // sun: strength (W/m2 facing it), where it is, and whether roofs also lose heat to a clear sky
      sun: num(s.env && s.env.sun, 0, 0, 1200), sunAngle: num(s.env && s.env.sunAngle, 60, 0, 180),
      sunFrom: COMPASS[s.env && s.env.sunFrom] != null ? s.env.sunFrom : 'S', sunHeight: num(s.env && s.env.sunHeight, 35, 3, 87),
      clearSky: !!(s.env && s.env.clearSky),
      mass: MASS[s.env && s.env.mass] ? s.env.mass : 'medium',
      ceiling: CEILINGS[s.env && s.env.ceiling] ? s.env.ceiling : 'r38',
      leak: LEAKS[s.env && s.env.leak] ? s.env.leak : 'none', floor: FLOORS[s.env && s.env.floor] ? s.env.floor : 'none',
      ground: GROUNDS[s.env && s.env.ground] ? s.env.ground : 'dry', tground: num(s.env && s.env.tground, 10, -5, 30),
      weather: normWeather(s.env && s.env.weather),
    };
    if (out.env.ceiling === 'set') out.env.ceilingR = typed('ceilingR', s.env.ceilingR) || CEILINGS.set.rsi;
    if (out.env.ceiling === 'layers') out.env.ceilingLayers = cleanLayers(s.env.ceilingLayers) || ceilingLayersFor('r38');
    if (FLOORS[out.env.floor].rsi != null && typed('floorR', s.env.floorR)) out.env.floorR = typed('floorR', s.env.floorR);
    // (the floor between two storeys: written down only when it is not the usual one)
    if (s.env && own(BETWEENS, s.env.between) && s.env.between !== 'framed') { out.env.between = s.env.between; if (s.env.between === 'set') out.env.betweenR = typed('floorR', s.env.betweenR) || r4(layersR(BETWEENS.framed.layers).r); }
    let seq = 1;
    const W = sceneW(out), H = sceneH(out), ids = new Map();
    for (const w of Array.isArray(s.walls) ? s.walls : []) {
      const nw = {
        id: seq++, x1: num(w.x1, 0, -5, W + 5), y1: num(w.y1, 0, -5, H + 5), x2: num(w.x2, 0, -5, W + 5), y2: num(w.y2, 0, -5, H + 5),
        mat: MATERIALS[w.mat] ? w.mat : 'insulated', t: nearest(wallThicknesses(out), Number(w.t), 1),
      };
      const lay = cleanLayers(w.layers);
      if (lay) nw.layers = lay; else if (typed('r', w.r)) nw.r = typed('r', w.r);
      if (w.out >= 0 && isFinite(+w.out)) nw.out = r4(Math.min(BASEMENT.all, +w.out));      // (a basement wall's own height out of the ground)
      ids.set(w.id, nw.id); out.walls.push(nw);
    }
    for (const o of Array.isArray(s.openings) ? s.openings : []) {
      if (!ids.has(o.wall)) continue;
      const no = {
        id: seq++, wall: ids.get(o.wall), pos: num(o.pos, 0.5, 0, 100), w: num(o.w, 1, 0.1, 20),
        kind: OPENING_LABEL[o.kind] ? o.kind : 'window', open: o.kind === 'gap' ? true : !!o.open, glazing: GLAZING[o.glazing] ? o.glazing : 'double',
      };
      if (o.dock && no.kind === 'door') no.dock = true;
      if (no.kind === 'door' && own(DOORS, o.door) && !DOORS[o.door].over === !no.dock) no.door = o.door;
      if (no.kind === 'window') { if (typed('u', o.u)) no.u = typed('u', o.u); if (typed('shgc', o.shgc)) no.shgc = typed('shgc', o.shgc); }
      // its bottom and top above the floor, when they have been set by hand
      if (Number.isFinite(o.z0) && Number.isFinite(o.z1) && o.z1 > o.z0) { no.z0 = num(o.z0, 0, 0, 50); no.z1 = num(o.z1, 1, 0, 50); }
      out.openings.push(no);
    }
    for (const d of Array.isArray(s.devices) ? s.devices : []) {
      const def = DEVICES[d.kind];
      if (!def) continue;
      const as = d.as && DEVICES[d.as] && DEVICES[d.as].base === d.kind ? d.as : null, sz = deviceSize(out, as || d.kind);
      const nd = { id: seq++, kind: d.kind, x: num(d.x, 1, 0, W), y: num(d.y, 1, 0, H), w: num(d.w, sz.w, 0.1, 10), h: num(d.h, sz.h, 0.1, 10), angle: num(d.angle, 0, -360, 360), on: d.on !== false };
      if (as) nd.as = as;
      for (const k of ['power', 'speed', 'flow', 'temp', 'smoke', 'co2', 'capacity', 'setpoint', 'thru', 'jet', 'moist', 'rh', 'fan', 'sense', 'hset', 'water', 'oa', 'sash', 'catch', 'stops', 'qmax', 'qmin', 'coolTo', 'heatTo', 'reheat']) {
        const dv = (as ? DEVICES[as] : def).defaults[k];       // (a named thing may have a setting its plain kind does not)
        if (dv != null) nd[k] = num(d[k], dv, -1e6, 1e6);
      }
      if (Number.isFinite(d.z)) nd.z = num(d.z, 0, 0, 50);       // its bottom above the floor, when set by hand
      if ('tstat' in (as ? DEVICES[as] : def).defaults) nd.tstat = !!d.tstat;
      if (def.defaults.mode) nd.mode = ['auto', 'heat', 'cool'].includes(d.mode) ? d.mode : def.defaults.mode;
      if ((as ? DEVICES[as] : def).fuels && d.fuel === 'elec') nd.fuel = 'elec';      // (gas unless it says electricity)
      if ('back' in (as ? DEVICES[as] : def).defaults) nd.back = d.back !== false;
      if (as === 'fumehood') nd.sash = Math.max(10, Math.min(100, Math.round(nd.sash)));
      if (d.kind === 'ahu' && d.heatBy === 'gas') nd.heatBy = 'gas';
      if (def.defaults.filter) nd.filter = Ducts.FILTERS[d.filter] ? d.filter : def.defaults.filter;
      if (d.kind === 'ahu') { nd.fan = Math.max(30, Math.min(100, Math.round(nd.fan))); nd.sense = Math.max(-1, Math.min(MAX_SENSORS - 1, Math.round(nd.sense))); nd.oa = Math.max(0, Math.min(100, nd.oa)); if (d.econ) nd.econ = d.econ === 'enthalpy' ? 'enthalpy' : true; if (d.dcv > 0) nd.dcv = num(d.dcv, 1000, 500, 2500); if (Number.isFinite(d.sat)) nd.sat = num(d.sat, SAT_USUAL, 7, 20); }
      if (d.kind === 'vav') { nd.qmax = Math.max(0.005, Math.min(20, nd.qmax)); nd.qmin = Math.max(5, Math.min(100, nd.qmin)); nd.reheat = Math.max(0, nd.reheat); nd.coolTo = Math.max(10, Math.min(35, nd.coolTo)); nd.heatTo = Math.max(5, Math.min(nd.coolTo - 0.5, nd.heatTo)); }
      if (d.kind === 'heatpump' || d.kind === 'ahu') {
        // how it runs, and its data sheet when it has one
        if (d.run === 'cycle') { nd.run = 'cycle'; nd.onShare = num(d.onShare, 1, 0.2, 1); nd.cph = num(d.cph, HP_CPH, 1, 8); }
        const sh = cleanSheet(d.sheet);
        if (sh) nd.sheet = sh;
      }
      if (d.kind === 'riser') { nd.size = Number(d.size) > 0 ? nearest(Ducts.SIZES, Number(d.size), 2) : 0; nd.ins = Ducts.INSULATION[d.ins] ? d.ins : 'r6'; }      // (size 0: sized by the program)
      if (d.kind === 'sensor') {
        if (out.devices.filter((x) => x.kind === 'sensor').length >= MAX_SENSORS) continue;
        nd.name = String(d.name || 'S').slice(0, 16); nd.slot = num(d.slot, 0, 0, MAX_SENSORS - 1) | 0;
        if (d.reads === 'room') nd.reads = 'room';      // (see SENSOR_READS)
      }
      out.devices.push(nd);
    }
    for (const d of Array.isArray(s.ducts) ? s.ducts : []) {
      const nd = {
        id: seq++, x1: num(d.x1, 0, 0, W), y1: num(d.y1, 0, 0, H), x2: num(d.x2, 0, 0, W), y2: num(d.y2, 0, 0, H),
        size: Number(d.size) > 0 ? nearest(Ducts.SIZES, Number(d.size), 2) : 0,   // 0 = sized by the program
        kind: Ducts.DUCT_KINDS[d.kind] ? d.kind : 'metal', ins: Ducts.INSULATION[d.ins] ? d.ins : 'r6',
        where: d.where === 'out' || d.where === 'attic' || d.where === 'open' ? d.where : 'in', damper: Math.round(num(d.damper, 100, 0, 100)),
      };
      if (Math.hypot(nd.x2 - nd.x1, nd.y2 - nd.y1) > 1e-6) out.ducts.push(nd);
    }
    if (s.cut && (s.cut.dir === 'x' || s.cut.dir === 'y') && Number.isFinite(s.cut.at) && out.mode === 'plan') out.cut = { dir: s.cut.dir, at: snapCut(out, num(s.cut.at, 1, 0, s.cut.dir === 'x' ? H : W)) };
    out.air3d = !!s.air3d && out.mode === 'plan';   // air that also moves up and down (floor plans only)
    out.air3dFine = out.air3d && !!s.air3dFine && !isLarge(out);     // ... on cells of one drawing unit (4 in) instead of two
    {
      const r = s.roof || {}, d = Roof.DEFAULTS, u = unitOf(out);
      out.roof = {
        kind: out.mode === 'plan' && Roof.KINDS[r.kind] ? r.kind : 'none', pitch: Math.round(num(r.pitch, d.pitch, 1, 16)),
        ridge: r.ridge === 'x' || r.ridge === 'y' ? r.ridge : 'auto', over: r4(Math.round(num(r.over, d.over, 0, 1.3) / u) * u), vent: Roof.VENTS[r.vent] ? r.vent : d.vent, air: r.air === 'still' ? 'still' : 'moves',
      };
    }
    // room names, and the design days of the load report (loads.js checks their values when it uses them)
    // (a tag holds a room's name, its use where it has one of its own, or both)
    out.roomTags = (Array.isArray(s.roomTags) ? s.roomTags : []).slice(0, 200)
      .filter((t) => t && Number.isFinite(+t.x) && Number.isFinite(+t.y))
      .map((t) => { const o = { x: num(t.x, 0, 0, W), y: num(t.y, 0, 0, H), name: typeof t.name === 'string' ? t.name.trim().slice(0, 24) : '' }, u = cleanRoomUse(t.use), sh = out.mode === 'plan' ? cleanRoomShell(t) : null; if (u) o.use = u; if (sh) Object.assign(o, sh); return o; })
      .filter((t) => t.name || t.use || t.ceiling || t.floor || t.height);
    {
      // the place of a blueprint picture (the picture itself is kept by the app)
      const b = s.blueprint;
      if (out.mode === 'plan' && b && typeof b === 'object' && +b.pw >= 1 && +b.ph >= 1 && +b.mpp > 0 && Number.isFinite(+b.cx) && Number.isFinite(+b.cy)) {
        out.blueprint = {
          id: String(b.id || '').slice(0, 40), cx: num(b.cx, 0, -1e4, 1e4), cy: num(b.cy, 0, -1e4, 1e4), mpp: num(b.mpp, 0.01, 1e-6, 10),
          pw: Math.round(num(b.pw, 1, 1, 20000)), ph: Math.round(num(b.ph, 1, 1, 20000)), rot: ((Math.round(num(b.rot, 0, -3600, 3600) / 90) * 90) % 360 + 360) % 360,
          opacity: num(b.opacity, 0.6, 0.05, 1), look: BLUEPRINT_LOOKS[b.look] ? b.look : 'picture', show: b.show !== false,
        };
      }
    }
    if (s.design && typeof s.design === 'object') {
      const pick = (o, keys) => { const r = {}; for (const k of keys) if (o && Number.isFinite(+o[k]) && o[k] !== null && o[k] !== '') r[k] = num(o[k], 0, -100, 2000); return r; };
      out.design = { heat: pick(s.design.heat, ['tout', 'tin', 'wind']), cool: pick(s.design.cool, ['tout', 'tin', 'rhOut', 'rhIn', 'wind', 'sun', 'sunHeight']) };
      if (s.design.cool && COMPASS[s.design.cool.sunFrom] != null) out.design.cool.sunFrom = s.design.cool.sunFrom;
      // ventilation air (loads.js checks the names) and the place a weather file gave the design days for
      const v = s.design.vent;
      if (v && typeof v === 'object') { out.design.vent = pick(v, ['people', 'flow', 'keep']); for (const k of ['kind', 'via']) if (typeof v[k] === 'string' && /^[a-z]{1,12}$/.test(v[k])) out.design.vent[k] = v[k]; }
      if (typeof s.design.place === 'string' && s.design.place) out.design.place = s.design.place.slice(0, 80);
      if (Number.isFinite(s.design.price) && s.design.price >= 0) out.design.price = s.design.price;
      if (Number.isFinite(s.design.gasPrice) && s.design.gasPrice >= 0) out.design.gasPrice = s.design.gasPrice;
      if (s.design.mild === 'shut') out.design.mild = 'shut';
      // people, lights and plugs by the floor area, and the hours the building is occupied (loads.js checks the names and the ranges)
      const u = s.design.use;
      if (u && typeof u === 'object') {
        out.design.use = pick(u, ['people', 'lights', 'plugs', 'from', 'to', 'days', 'idle', 'backHeat', 'backCool']);
        for (const k of ['kind', 'drawn', 'hours', 'air']) if (typeof u[k] === 'string' && /^[a-z]{1,12}$/.test(u[k])) out.design.use[k] = u[k];
        if (u.back === true) out.design.use.back = true;
      }
    }
    out.seq = seq;
    // the other storeys of a building of several: each is checked like the plan above, on the same grid
    if (out.mode === 'plan' && Array.isArray(s.storeys) && s.storeys.length > 1) {
      const list = s.storeys.slice(0, STOREYS_MOST), now = Math.max(0, Math.min(list.length - 1, s.storey | 0));
      out.storeys = list.map((p, j) => {
        const name = p && typeof p.name === 'string' ? p.name.trim().slice(0, 24) : '';
        if (j === now) return { name };
        const src = p && typeof p === 'object' ? p : {};
        const q = normalize({ mode: 'plan', grid: s.grid, dx: s.dx, nx: s.nx, ny: s.ny, depth: src.depth, walls: src.walls, openings: src.openings, devices: src.devices, ducts: src.ducts, roomTags: src.roomTags });
        return Object.assign({ name }, planOf(q));
      });
      out.storey = now;
      if (s.basement && typeof s.basement === 'object') out.basement = cleanBasement(s.basement);      // (the lowest storey is a basement)
    }
    if (out.mode === 'plan' && s.crawl && typeof s.crawl === 'object') out.crawl = cleanCrawl(s.crawl);      // (the crawl space is a space of its own)
    return out;
  }
  function num(v, dflt, lo, hi) {
    v = Number(v);
    if (!Number.isFinite(v)) return dflt;
    return Math.max(lo, Math.min(hi, v));
  }

  // --- starter layouts ---------------------------------------------------------
  const EXAMPLES = [
    {
      // (opens in the 3D view when picked from the Examples list: its air moves in all three directions)
      id: 'radiator', label: 'Radiator under a cold window (3D air)', view: '3d',
      build() {
        const s = newScene('plan'); s.name = 'Radiator under a cold window';
        s.note = 'A room on a cold, windy day, with air that moves in all three directions. A radiator sits under the window on the left and a person stands in the room. In 3D, warm air rises off the radiator as a plume, spreads under the ceiling and sinks along the cold window and walls. One sensor reads near the ceiling and one near the floor. Turn the room to look at the plume from the side; "Air through the room" under Show hides it.';
        s.env = { tout: -5, tinit: 20, wind: 2, windFrom: 'W' };
        s.air3d = true;
        const walls = addRoom(s, 4, 2, 8.8, 6, 'insulated', 0.2), left = walls[3];
        addOpening(s, left, 2, 1.2, 'window', false, 'double');
        addOpening(s, walls[1], 3, 1.0, 'door', false);
        addDevice(s, 'heater', 4.4, 4, 0, { power: 1500, tstat: true });
        addDevice(s, 'person', 7, 4.6, 180);
        addDevice(s, 'sensor', 6.2, 3.2, 0, { name: 'Ceiling', z: 2.2 });
        addDevice(s, 'sensor', 6.6, 3.2, 0, { name: 'Floor', z: 0.1 });
        return s;
      },
    },
    {
      id: 'heatpump', label: 'Heat pump warming a cold room (floor plan)',
      build() {
        const s = newScene('plan'); s.name = 'Heat pump warming a cold room';
        s.note = 'A room on a cold, windy day that starts out chilly. The heat pump on the left wall runs flat out until the room nears its set temperature, then eases back to just cover what leaks out through the walls and the window. The sensor chart at the bottom shows both sensors climbing. Click inside the room for its size and heat loss.';
        s.env = { tout: -5, tinit: 12.778, wind: 2, windFrom: 'W' };
        const [top, right] = addRoom(s, 3, 2, 9.5, 6, 'stud2x4', 0.2);
        addOpening(s, top, 3.2, 1.2, 'window', false, 'double');
        addOpening(s, right, 2.0, 1.0, 'door', false);
        addDevice(s, 'heatpump', 3.4, 4.0, 0);
        addDevice(s, 'sensor', 5.2, 4.0, 0, { name: 'Near' });
        addDevice(s, 'sensor', 8.8, 5.4, 0, { name: 'Far corner' });
        return s;
      },
    },
    {
      // (kept for the physics checks of a roof drawn as a slice; not in the Examples list: "House under snow" is the same thing as a real building)
      id: 'icedam', hidden: true, label: 'Snow on a roof and an ice dam (side view)',
      build() {
        const s = newScene('section'); s.name = 'Snow on a roof and an ice dam';
        s.note = 'A heated house in winter with ten inches of snow on the roof. The ceiling has no insulation and the attic vents are shut, so the attic warms up, the snow melts from underneath, and the water runs down to the eaves. The eaves stick out past the heated walls and stay below freezing, so the water freezes there into a ridge of ice and more water pools behind it. Press Fast to watch hours go by. Then try the cures: click the ceiling and build it from "Roof or ceiling, R-38", or double-click the vents by the eaves and the ridge to open them, and press Restart.';
        s.env = { tout: -6.667, tinit: 21.111, wind: 2, windFrom: 'W', rhOut: 70, rhIn: 35, snowStart: 0.254, snowfall: 0, rain: 0 };
        const left = addWall(s, 4, 8, 4, 5.2, 'insulated', 0.2);    // walls stop just inside the roof, so nothing pokes through it
        const right = addWall(s, 9, 8, 9, 5.2, 'insulated', 0.2);
        addWall(s, 4, 5.7, 9, 5.7, 'drywall', 0.1);                 // the ceiling
        addWall(s, 2.9, 5.8, 6.5, 3.4, 'roofDeck', 0.1);                // roof, left slope, with its eave past the wall
        const roofR = addWall(s, 6.5, 3.4, 10.1, 5.8, 'roofDeck', 0.1); // roof, right slope
        addOpening(s, left, 2.55, 0.3, 'vent', false);    // vents under the eaves, shut
        addOpening(s, right, 2.55, 0.3, 'vent', false);
        addOpening(s, roofR, 0.45, 0.3, 'vent', false);   // ridge vent, shut
        addDevice(s, 'heater', 4.4, 7.5, 0, { power: 3000, tstat: true });
        addDevice(s, 'person', 6.5, 7.2, 0, { w: 0.4, h: 1.6 });
        addDevice(s, 'sensor', 7.6, 6.8, 0, { name: 'Room' });
        addDevice(s, 'sensor', 6.5, 4.8, 0, { name: 'Attic' });
        return s;
      },
    },
    {
      id: 'icehouse', label: 'House under snow: warm attic, ice dams (3D air)', view: '3d',
      build() {
        const s = newScene('plan'); s.name = 'House under snow';
        s.note = 'A heated house in winter with ten inches of snow on its roof. The air moves in all three directions, in the attic as well. The ceiling has no insulation and the attic has no vents, so the attic warms up (most under the ridge, where its warm air gathers), the snow melts from underneath and the water runs down to the eaves. The eaves reach past the heated walls and stay below freezing, so the water freezes there into ice. Press Fast, and turn the house or open the Side view to see the attic air. The cures: under Conditions set "Ceiling insulation" to R-38 and "Attic vents" to vented, then press Restart.';
        s.env = { tout: -6.667, tinit: 21.111, wind: 2, windFrom: 'W', rhOut: 70, rhIn: 35, snowStart: 0.254, ceiling: 'bare' };
        s.roof = { kind: 'gable', pitch: 6, ridge: 'auto', over: 0.4, vent: 'sealed' };
        s.air3d = true;
        const [top, , bottom] = addRoom(s, 3, 2, 10, 6.4, 'insulated', 0.2);
        const part = addWall(s, 6.6, 2, 6.6, 6.4, 'drywall', 0.1);
        addOpening(s, part, 2.2, 0.9, 'door', true);
        addOpening(s, top, 1.8, 1.2, 'window', false, 'double');
        addOpening(s, top, 5.2, 1.2, 'window', false, 'double');
        addOpening(s, bottom, 1.8, 1.4, 'window', false, 'double');
        addOpening(s, bottom, 5.4, 1.0, 'door', false);
        addDevice(s, 'heatpump', 3.4, 4.2, 0, { setpoint: 21.111, mode: 'heat' });
        addDevice(s, 'baseboard', 9.7, 4.2, 90, { setpoint: 21.111 });
        addDevice(s, 'person', 5.0, 3.2, 0);
        addDevice(s, 'sensor', 5.0, 5.0, 0, { name: 'Living room' });
        const up = addDevice(s, 'sensor', 6.0, 4.2, 0, { name: 'Attic' });
        up.z = s.depth + 0.45;                                        // above the ceiling: it reads the attic
        s.cut = { dir: 'y', at: 5.05 };                               // the Side view cuts across the ridge, eave to eave
        return s;
      },
    },
    {
      id: 'hotattic', label: 'Summer sun on the roof: a hot attic (floor plan)',
      build() {
        const s = newScene('plan'); s.name = 'Summer sun on the roof';
        s.note = 'A house through a hot summer day. Press Fast. The sun climbs from the east, the dark roof soaks it up and the attic gets far hotter than the air outdoors; that heat comes down through the ceiling and the heat pump has to take it out. Watch the Attic line on the chart. Then try the cures under Conditions: more attic vents, or R-38 in the ceiling, and press Restart.';
        s.env = { tout: 29, tinit: 24, wind: 1.5, windFrom: 'W', rhOut: 55, rhIn: 50, sun: 900, sunFrom: 'S', sunHeight: 65, ceiling: 'r19', weather: { mode: 'daily', startHour: 6, swing: 6 } };
        s.roof = { kind: 'hip', pitch: 5, ridge: 'auto', over: 0.5, vent: 'code' };
        const [top, , bottom] = addRoom(s, 3, 2, 10, 6.4, 'insulated', 0.2);
        addOpening(s, top, 2.0, 1.2, 'window', false, 'lowe');
        addOpening(s, bottom, 2.0, 1.6, 'window', false, 'lowe');
        addOpening(s, bottom, 5.2, 1.0, 'door', false);
        addDevice(s, 'heatpump', 3.4, 4.2, 0, { setpoint: 24, mode: 'cool' });
        addDevice(s, 'person', 6.5, 3.4, 0);
        addDevice(s, 'sensor', 6.5, 5.0, 0, { name: 'Room' });
        const up = addDevice(s, 'sensor', 6.5, 4.2, 0, { name: 'Attic' });
        up.z = s.depth + 0.4;
        s.cut = { dir: 'y', at: 6.55 };
        return s;
      },
    },
    {
      id: 'sunnyday', label: 'Sun through a window, day and night (3D air)', view: '3d',
      build() {
        const s = newScene('plan'); s.name = 'Sun through a window, day and night';
        s.note = 'A room with a big south window through two winter days, with air that moves in all three directions. Press Fast. The sun rises in the east, crosses the south and sets in the west; in 3D the light and the shadows follow it. While the sun shines in, it warms the floor where it lands and the heater eases off. At night the room loses heat through the glass, cold air slides down the window, and the heater works harder. The chart shows the room and the spot by the window.';
        s.env = { tout: -3, tinit: 21.111, wind: 1.5, windFrom: 'W', rhOut: 60, rhIn: 35, snowStart: 0, snowfall: 0, rain: 0, sun: 750, sunAngle: 60, sunFrom: 'S', sunHeight: 35, clearSky: true, weather: { mode: 'daily', startHour: 6, swing: 5 } };
        s.air3d = true;
        const walls = addRoom(s, 4, 2, 9, 6, 'insulated', 0.2);
        addOpening(s, walls[2], 2.5, 2.4, 'window', false, 'double');     // the south wall
        addOpening(s, walls[1], 1.2, 1.0, 'door', false);
        addDevice(s, 'heater', 6.5, 2.4, 90, { power: 2000, tstat: true });
        addDevice(s, 'person', 7.6, 3.6, 90);
        addDevice(s, 'sensor', 5.2, 3.4, 0, { name: 'Room' });
        addDevice(s, 'sensor', 6.5, 5.4, 0, { name: 'By window', z: 0.1 });
        return s;
      }
    },
    {
      id: 'ducted', label: 'House with a ducted air handler (floor plan)',
      build() {
        const s = newScene('plan'); s.name = 'House with a ducted air handler';
        s.note = 'A small house on a cold day, seen from above. The air handler in the middle closet blows warm air down the supply ducts to five registers and draws room air back through the return grille in the living room. The ducts run above the ceiling, so they are drawn over the rooms. Click the air handler for its air flow and static pressure, a duct for its size, CFM and speed, or a room for the CFM it gets. The left bedroom door is shut; the open vent beside it lets its air get back to the return. Try a damper, a smaller duct, or a clogged filter and watch the CFM change.';
        s.env = { tout: -5, tinit: 16, wind: 1.5, windFrom: 'W', rhOut: 60, rhIn: 35 };
        s.roof = { kind: 'gable', pitch: 6, ridge: 'auto', over: 0.4, vent: 'code' };
        const [top, , bottom] = addRoom(s, 2, 1, 11, 7, 'insulated', 0.2);
        const part = addWall(s, 2, 3.6, 11, 3.6, 'drywall', 0.1);      // bedrooms and closet above, living room below
        addWall(s, 5.6, 1, 5.6, 3.6, 'drywall', 0.1);
        addWall(s, 7.4, 1, 7.4, 3.6, 'drywall', 0.1);
        addOpening(s, top, 1.7, 1.2, 'window', false, 'double');
        addOpening(s, top, 7.3, 1.2, 'window', false, 'double');
        addOpening(s, bottom, 2.2, 1.6, 'window', false, 'double');
        addOpening(s, bottom, 6.6, 1.6, 'window', false, 'double');
        addOpening(s, bottom, 4.4, 1.0, 'door', false);
        addOpening(s, part, 2.9, 0.9, 'door', false);                  // left bedroom: door shut ...
        addOpening(s, part, 1.7, 0.6, 'vent', true);                   // ... with a transfer vent beside it
        addOpening(s, part, 4.5, 0.9, 'door', false);                  // closet
        addOpening(s, part, 6.2, 0.9, 'door', true);                   // right bedroom: door open
        const unit = addDevice(s, 'ahu', 6.5, 2.0, 0, { capacity: 5275, thru: 0.28317, setpoint: 21.111, mode: 'heat', sense: 0 });
        addDevice(s, 'sensor', 6.0, 5.6, 0, { name: 'Living room' });
        addDevice(s, 'sensor', 4.4, 2.6, 0, { name: 'Left bedroom' });
        addDevice(s, 'sensor', 8.8, 2.6, 0, { name: 'Right bedroom' });
        const sp = Ducts.portPoint(unit, 'S'), rp = Ducts.portPoint(unit, 'R');
        // supply: out of the closet, then a trunk along the living room with a branch to every register
        addRun(s, [[sp.x, sp.y], [7.1, 2.0], [7.1, 4.5]]);
        addRun(s, [[7.1, 4.5], [3.0, 4.5]]);
        addRun(s, [[7.1, 4.5], [10.0, 4.5]]);
        addRun(s, [[7.1, 4.5], [7.1, 6.4]]);
        addRun(s, [[3.0, 4.5], [3.0, 1.6]]);
        addRun(s, [[3.0, 4.5], [3.0, 6.4]]);
        addRun(s, [[10.0, 4.5], [10.0, 1.6]]);
        addRun(s, [[10.0, 4.5], [10.0, 6.4]]);
        for (const [x, y, a] of [[3.0, 1.6, 90], [10.0, 1.6, 90], [3.0, 6.4, 270], [7.1, 6.4, 270], [10.0, 6.4, 270]]) addDevice(s, 'register', x, y, a);
        // return: one grille in the living room ceiling
        addRun(s, [[rp.x, rp.y], [5.9, 2.0], [5.9, 4.0]]);
        addDevice(s, 'register', 5.9, 4.0, 90);
        return s;
      },
    },
    {
      // A house on two storeys with one air handler: a duct riser takes supply air up to the bedrooms, the only
      // return grille is downstairs, and the air sent up comes back down the stairs.
      id: 'twostorey', label: 'A house on two storeys, one air handler (floor plan)',
      build() {
        const s = newScene('plan'); s.name = 'A house on two storeys';
        s.note = 'A small house on a cold day, seen from above, one storey at a time: pick the storey in the list at the top. One air handler, in the closet beside the stairs, heats both storeys. Its supply duct goes up through the floor at the duct riser (a round duct with a cross upstairs, a dashed ring down here) to the registers of two bedrooms and a bathroom. The only return grille is downstairs, at the foot of the stairs, so the air sent up has to come back down the stairs: show the second floor and click the stairs to see how much. Press Fast and give it half a day: the bedrooms end up about 2 °F warmer than the living room, where the thermostat is. The cure is upstairs: click the duct that leaves the riser and set "Damper open" to 65%, and the two storeys stay within about 1 °F of each other. Then shut the stairs (click them and untick Open): now the air sent up is pushed out through the cracks upstairs, the first floor draws as much cold air in from outdoors, and the house cannot be kept warm.';
        s.env = Object.assign(s.env, { tout: -5, tinit: 20, wind: 1.5, windFrom: 'W', rhOut: 60, rhIn: 35, ceiling: 'r38', leak: 'average', floor: 'slabIns' });
        s.roof = { kind: 'gable', pitch: 6, ridge: 'auto', over: 0.4, vent: 'code' };
        const X = { left: 2.6, stair: 5.4, mid: 7.6, right: 10.6 }, Y = { top: 1.4, bottom: 6.8 };
        // --- the first floor: a living room with the stairs in it, a kitchen, and a closet for the air handler
        const [top, right, bottom, left] = addRoom(s, X.left, Y.top, X.right, Y.bottom, 'insulated', 0.2);
        const part = addWall(s, X.mid, Y.top, X.mid, Y.bottom, 'drywall', 0.1);      // living room | kitchen (its top end is the closet's side)
        addWall(s, 6.4, Y.top, 6.4, 3.0, 'drywall', 0.1);                            // the closet beside the stairs
        const closet = addWall(s, 6.4, 3.0, X.mid, 3.0, 'drywall', 0.1);
        addOpening(s, closet, 0.6, 0.8, 'door', false);
        addOpening(s, part, 3.6, 1.8, 'gap', true);                                  // the way through to the kitchen
        addOpening(s, top, 1.6, 1.6, 'window', false, 'double');
        addOpening(s, top, 6.6, 1.2, 'window', false, 'double');                     // kitchen
        addOpening(s, right, 3.4, 1.2, 'window', false, 'double');                   // kitchen
        addOpening(s, bottom, 6.2, 1.6, 'window', false, 'double');                  // (the bottom wall runs from right to left) living room
        addOpening(s, bottom, 3.9, 1.0, 'door', false);                              // the front door
        addOpening(s, bottom, 1.4, 1.2, 'window', false, 'double');                  // kitchen
        addOpening(s, left, 2.7, 1.6, 'window', false, 'double');
        const unit = addDevice(s, 'ahu', 7.0, 2.2, 0, { capacity: 5275, thru: 0.28317, setpoint: 21.111, mode: 'heat', sense: 0 });
        addDevice(s, 'sensor', 4.8, 3.6, 0, { name: 'Living room' });
        addDevice(s, 'sensor', 9.4, 3.2, 0, { name: 'Kitchen' });
        addDevice(s, 'person', 3.6, 3.4, 0);
        addDevice(s, 'person', 9.6, 5.2, 180);
        const sp = Ducts.portPoint(unit, 'S'), rp = Ducts.portPoint(unit, 'R');
        // supply: a short duct to the foot of the riser, and from there on to the registers of this storey
        addRun(s, [[sp.x, sp.y], [7.4, 2.2]]);
        addRun(s, [[7.4, 2.2], [8.8, 2.2], [8.8, 4.4]]);
        addRun(s, [[8.8, 4.4], [8.8, 5.8]]);
        addRun(s, [[8.8, 4.4], [4.0, 4.4]]);
        addRun(s, [[4.0, 4.4], [4.0, 2.4]]);
        addRun(s, [[4.0, 4.4], [4.0, 6.0]]);
        for (const [x, y, a] of [[8.8, 5.8, 270], [4.0, 2.4, 90], [4.0, 6.0, 270]]) addDevice(s, 'register', x, y, a);
        // return: the one grille of the house, in the ceiling at the foot of the stairs
        addRun(s, [[rp.x, rp.y], [6.6, 2.2], [6.6, 3.7]]);
        addDevice(s, 'register', 6.6, 3.7, 90);
        s.roomTags = [{ x: 4.0, y: 5.0, name: 'Living room' }, { x: 9.2, y: 4.4, name: 'Kitchen' }, { x: 7.0, y: 2.6, name: 'Closet' }];
        // --- the second floor: two bedrooms and a bathroom around the landing
        addStorey(s, [top, right, bottom, left]);
        const [top2, right2, bottom2, left2] = s.walls;
        const bedL = addWall(s, X.stair, Y.top, X.stair, Y.bottom, 'drywall', 0.1);  // bedroom 1 | landing and bathroom
        const bedR = addWall(s, X.mid, Y.top, X.mid, Y.bottom, 'drywall', 0.1);      // landing and bathroom | bedroom 2
        const bath = addWall(s, X.stair, 4.8, X.mid, 4.8, 'drywall', 0.1);           // landing | bathroom
        addOpening(s, bedL, 2.9, 0.8, 'door', true);
        addOpening(s, bedR, 2.2, 0.8, 'door', true);
        addOpening(s, bath, 1.5, 0.8, 'door', true);
        addOpening(s, top2, 1.4, 1.2, 'window', false, 'double');                    // bedroom 1
        addOpening(s, left2, 2.0, 1.2, 'window', false, 'double');
        addOpening(s, top2, 6.6, 1.2, 'window', false, 'double');                    // bedroom 2
        addOpening(s, right2, 3.4, 1.2, 'window', false, 'double');
        addOpening(s, bottom2, 4.1, 0.6, 'window', false, 'double');                 // bathroom
        addDevice(s, 'well', 5.9, 2.7, 0, { w: 0.8, h: 2.4 });                       // the stairs, down into the living room
        addDevice(s, 'riser', 7.4, 2.2, 0);                                          // the supply duct comes up here, over the closet
        addRun(s, [[7.4, 2.2], [7.4, 4.3]]);
        addRun(s, [[7.4, 4.3], [9.6, 4.3]]);
        addRun(s, [[7.4, 4.3], [6.6, 4.3]]);
        addRun(s, [[6.6, 4.3], [3.6, 4.3]]);
        addRun(s, [[6.6, 4.3], [6.6, 5.8]], { size: Ducts.SIZES[0] });               // the bathroom needs little: a 4 in duct
        for (const [x, y, a] of [[9.6, 4.3, 0], [3.6, 4.3, 180], [6.6, 5.8, 270]]) addDevice(s, 'register', x, y, a);
        addDevice(s, 'sensor', 4.0, 3.0, 0, { name: 'Bedroom 1' });
        addDevice(s, 'sensor', 9.2, 3.0, 0, { name: 'Bedroom 2' });
        addDevice(s, 'sensor', 7.0, 3.4, 0, { name: 'Landing' });
        s.roomTags = [{ x: 4.0, y: 5.4, name: 'Bedroom 1' }, { x: 9.2, y: 5.4, name: 'Bedroom 2' }, { x: 7.0, y: 4.5, name: 'Landing' }, { x: 6.0, y: 6.2, name: 'Bathroom' }];
        s.cut = { dir: 'x', at: 2.2 };                                               // the Side view cuts through the stairs, the air handler and the riser
        showStorey(s, 0);                                                            // it opens on the storey with the air handler
        return s;
      },
    },
    {
      id: 'atticduct', label: 'Bare duct through a cold attic (3D air)', view: '3d',
      build() {
        const s = newScene('plan'); s.name = 'Bare duct through a cold attic';
        s.note = 'A heated house under ten inches of snow, with air that moves in all three directions, in the attic as well. The air handler on the left sends warm air through a bare metal duct that crosses the attic to a register in the ceiling on the right. On the way the duct warms the attic air, which rises to the ridge; the snow above melts from underneath and the water freezes again at the cold eaves. Press Fast and watch the attic sensor. Then click each duct, set its insulation to R-8, and press Restart: the attic stays colder, less snow melts, and the register gets warmer air.';
        s.env = { tout: -8, tinit: 21.111, wind: 1.5, windFrom: 'W', rhOut: 70, rhIn: 35, snowStart: 0.254, ceiling: 'r38' };
        s.roof = { kind: 'gable', pitch: 6, ridge: 'auto', over: 0.4, vent: 'sealed' };
        s.air3d = true;
        const [top, , bottom] = addRoom(s, 3, 2, 10, 6.4, 'insulated', 0.2);
        addOpening(s, top, 3.5, 1.2, 'window', false, 'double');
        addOpening(s, bottom, 4.5, 1.0, 'door', false);
        const unit = addDevice(s, 'ahu', 3.9, 4.2, 0, { capacity: 3500, thru: 0.12, setpoint: 21.111, mode: 'heat' });
        const sp = Ducts.portPoint(unit, 'S');
        addRun(s, [[sp.x, sp.y], [5.0, 4.2], [9.0, 4.2]], { ins: 'none', where: 'attic' });      // through the attic, with no insulation on it
        addDevice(s, 'register', 9.0, 4.2, 180);
        addDevice(s, 'person', 6.8, 5.4, 0);
        addDevice(s, 'sensor', 6.0, 3.0, 0, { name: 'Room' });
        const up = addDevice(s, 'sensor', 6.5, 4.2, 0, { name: 'Attic' });
        up.z = s.depth + 0.45;                                        // above the ceiling: it reads the attic air there
        s.cut = { dir: 'y', at: 6.55 };                               // the Side view cuts across the ridge, eave to eave
        return s;
      }
    },
    {
      id: 'kitchen', layer: 'smoke', label: 'Smoky kitchen, low and high vents (3D air)', view: '3d',
      build() {
        const s = newScene('plan'); s.name = 'Smoky kitchen';
        s.note = 'A kitchen with air that moves in all three directions. The range in the middle gives off heat and smoke. A low opening in the left wall lets fresh air in along the floor, and a high one in the right wall lets the smoke out under the ceiling. In 3D the smoke rises as a plume, spreads under the ceiling and leaves through the high opening. Double-click an opening to close it and watch the room fill up.';
        s.env = { tout: 10, tinit: 21.111, wind: 0, windFrom: 'W' };
        s.air3d = true;
        const walls = addRoom(s, 4, 2.2, 8.6, 5.8, 'brick', 0.2);
        const low = addOpening(s, walls[3], 1.8, 0.8, 'window', true, 'double'); low.z0 = 0.1; low.z1 = 0.6;      // the left wall, by the floor
        const high = addOpening(s, walls[1], 1.8, 0.8, 'window', true, 'double'); high.z0 = 1.8; high.z1 = 2.3;   // the right wall, under the ceiling
        addDevice(s, 'smoke', 6.3, 4, 0, { smoke: 0.03, power: 2000 });
        addDevice(s, 'person', 7.4, 4.8, 180);
        return s;
      }
    },
    {
      id: 'home', label: 'A small home with the everyday things (3D air)', view: '3d',
      build() {
        const s = newScene('plan'); s.name = 'A small home';
        s.note = 'A kitchen and living room with a bathroom in the corner, on a cold day, with the things a home usually has. Someone is cooking and the shower is running. The range hood takes the heat and steam off the range; the bath fan in the ceiling carries the steam of the shower out, and house air comes in through the open bathroom door to replace it. Switch the fan off and press Fast, and the steam spreads through the house instead; shut the bathroom door as well and the bathroom fogs up (Show, Humidity). A radiator under the window and a hot-water baseboard hold the rooms at 70 °F, and the ceiling fan pushes the warm air under the ceiling back down. Whatever the two exhaust fans send out, outdoor air replaces: the house runs a little cooler and drier for it.';
        s.env = { tout: -2, tinit: 20, wind: 1, windFrom: 'W', ceiling: 'r38', leak: 'average' };      // (an ordinary house leaks: that is where the air its fans send out comes back in)
        s.air3d = true;
        const w = addRoom(s, 2.6, 1.6, 10.2, 6.4, 'insulated', 0.2);         // top, right, bottom, left
        addOpening(s, w[0], 4.0, 1.2, 'window', false, 'double');
        addOpening(s, w[2], 5.0, 1.2, 'window', false, 'double');
        addOpening(s, w[1], 3.7, 0.9, 'door', false);
        // the bathroom, in the top right corner
        const b1 = addWall(s, 8.0, 1.6, 8.0, 3.8, 'drywall', 0.1); addWall(s, 8.0, 3.8, 10.2, 3.8, 'drywall', 0.1);
        addOpening(s, b1, 1.5, 0.8, 'door', true);                           // (open: the fan needs house air to come in by)
        addDevice(s, 'shower', 9.7, 2.1, 180);
        addDevice(s, 'bathfan', 8.8, 2.9, 0);
        addDevice(s, 'sensor', 8.6, 2.2, 0, { name: 'Bathroom' });
        // the kitchen, along the top wall
        addDevice(s, 'range', 3.8, 2.0, 90);
        addDevice(s, 'hood', 3.8, 2.0, 90);
        addDevice(s, 'fridge', 5.0, 2.1, 90);
        // the living room
        addDevice(s, 'radiator', 5.2, 6.2, 270);
        addDevice(s, 'hwbaseboard', 2.8, 4.4, 0);
        addDevice(s, 'ceilfan', 5.6, 4.4, 0);
        addDevice(s, 'light', 7.0, 3.0, 0);
        addDevice(s, 'tv', 9.0, 3.95, 90);                                   // against the bathroom wall
        addDevice(s, 'person', 4.6, 3.0, 270);
        addDevice(s, 'person', 6.4, 5.0, 0);
        addDevice(s, 'sensor', 6.2, 4.0, 0, { name: 'Living room' });
        // the corner with the laundry
        addDevice(s, 'waterheater', 9.7, 5.9, 180);
        addDevice(s, 'dryer', 8.9, 6.0, 270, { on: false });
        return s;
      }
    },
    {
      // A real one-bedroom apartment, drawn from its floor plan on the 4 inch grid, and set up as it was on a
      // night its room sensors were read: 43 F outdoors, everyone asleep, the bath fan left running. The
      // settings that are not known for sure (how leaky, how the head is controlled) were picked so that the
      // model's heat pump drew about what the real one is estimated to have (it has no meter of its own); the room
      // temperatures then follow by themselves. Since then the head has been given the real unit's data sheet and
      // its real on-and-off running, and with those it draws about a fifth more than the estimate (886 W for 720 to 750 W).
      id: 'apartment', label: 'A real apartment, checked against its sensors (3D air)', view: '3d',
      build() {
        const s = newScene('plan'); s.name = 'A real apartment';
        s.grid = 'ft'; s.dx = GRID_UNIT.ft; s.depth = 7.5 * FT;
        s.note = 'A one-bedroom apartment drawn from its real floor plan, on a 43 °F night. No doors inside, only openings. One heat pump head in the kitchen holds 78 °F there: it is set from the data sheet of the unit that is really there and runs on and off the way that one does, about four starts an hour (click it to see); the bath fan was left running; the walls are older and leaky, and the floor is bare over a crawl space. The rooms far from the head run cooler: the living room, two openings away, is the coldest. Press Fast and give it a day (about a minute): the six rooms then read within 1 to 3 °F of what the real room sensors read on such a night (kitchen 78, living room 70), and the heat pump draws about a fifth more than the real one is estimated to have used. Try the bath fan off, Tight under Air leaks, an insulated floor, or the head on another wall.';
        s.env = Object.assign(s.env, { tout: 6.111, tinit: 22.778, wind: 0.67, windFrom: 'W', rhOut: 97, rhIn: 49, mass: 'medium', ceiling: 'r19', leak: 'leaky', floor: 'crawl' });
        s.air3d = true;
        const U = GRID_UNIT.ft, m = (cells) => r4(cells * U);
        // wall lines, in cells from the corner of the field: left, the three partitions that run down the page, right; and top to bottom
        const X = { left: 10, v1: 48, v2: 85, v3: 92, right: 117 }, Y = { top: 8, bath: 23, bed: 45, entry: 54, bottom: 72 };
        const wall = (x1, y1, x2, y2, mat, t) => addWall(s, m(x1), m(y1), m(x2), m(y2), mat, m(t));
        const open = (w, at, width, kind, isOpen, glazing) => addOpening(s, w, m(at), m(width), kind, isOpen, glazing);
        wall(X.left, Y.top, X.right, Y.top, 'stud2x4', 2);
        const right = wall(X.right, Y.top, X.right, Y.bottom, 'stud2x4', 2), bottom = wall(X.left, Y.bottom, X.right, Y.bottom, 'stud2x4', 2), left = wall(X.left, Y.top, X.left, Y.bottom, 'stud2x4', 2);
        const v1 = wall(X.v1, Y.top, X.v1, Y.bottom, 'drywall', 1);              // living room and entry | bathroom and kitchen
        const entry = wall(X.left, Y.entry, X.v1, Y.entry, 'drywall', 1);        // living room | entry
        const bath = wall(X.v1, Y.bath, X.v2, Y.bath, 'drywall', 1);             // bathroom | kitchen
        const v2 = wall(X.v2, Y.top, X.v2, Y.bed, 'drywall', 1);                 // bathroom and kitchen | bedroom
        const bed = wall(X.v2, Y.bed, X.right, Y.bed, 'drywall', 1);             // bedroom | small bedroom
        wall(X.v3, Y.bed, X.v3, Y.bottom, 'drywall', 1);                         // kitchen | small bedroom
        // windows, 2 ft wide: single pane in the entry and the kitchen, double in the rest
        open(left, 23, 6, 'window', false, 'double'); open(right, 15, 6, 'window', false, 'double'); open(right, 49, 6, 'window', false, 'double');
        open(bottom, 15, 6, 'window', false, 'single'); open(bottom, 58, 6, 'window', false, 'single');
        open(bottom, 30.5, 9, 'door', false);                                    // the front door, the only door there is
        // (inside there are no doors at all: every way through is an opening)
        open(entry, 26, 16, 'gap'); open(v1, 52, 8, 'gap'); open(bath, 19, 8, 'gap'); open(v2, 22, 8, 'gap'); open(bed, 24, 8, 'gap');
        const dev = (kind, x, y, angle, over) => addDevice(s, kind, m(x), m(y), angle, over);
        const onWall = (kind, x, y, over) => { const at = mountAt(s, kind, m(x), m(y)); return addDevice(s, kind, at.x, at.y, at.angle, over); };
        const mid = (a, b) => (a + b) / 2;
        // the kitchen: the heat pump head on the outside wall (18,000 BTU/h), range, refrigerator, a TV, the plugs
        // the head: set from the data sheet of the unit that is really there, and run the way its recordings show
        // (it starts about four times an hour all night, each time climbing to about 1,550 W, which by its sheet is 70% of what it can give)
        onWall('heatpump', X.v3 - 12, Y.bottom - 2, { setpoint: 25.556, mode: 'heat', sheet: SHEET_EXAMPLE(), run: 'cycle', onShare: 0.7, cph: 4 });
        onWall('range', X.v1 + 2, Y.bath + 10, { on: false });
        dev('fridge', X.v3 - 4, Y.bed + 8.5, 180, { power: 60 });                 // in the nook past the bedroom corner
        dev('appliance', X.v3 - 5, Y.bottom - 5, 180, { power: 150 });
        // the entry: washer and dryer beside the front door, off for the night
        dev('washer', X.left + 15, Y.bottom - 4, 270, { on: false }); dev('dryer', X.left + 21, Y.bottom - 4, 270, { on: false });
        // the bathroom: water heater, shower, the fan in the ceiling, a dehumidifier
        dev('waterheater', X.v1 + 5, Y.top + 5, 0, { power: 60 });
        dev('shower', X.v2 - 6, Y.top + 6, 180, { on: false });
        dev('bathfan', mid(X.v1, X.v2), mid(Y.top, Y.bath), 0);
        dev('dehum', X.v2 - 14, Y.bath - 4, 180, { hset: 55 });
        // the bedroom: a desk with its computers, two people asleep, two dogs on the floor
        onWall('computer', X.right - 2, Y.bed - 12, { power: 170 });
        onWall('tv', X.v2 + 12, Y.top + 2, { on: false });
        dev('person', mid(X.v2, X.right) - 3, Y.bed - 10, 270, { power: 70 }); dev('person', mid(X.v2, X.right) + 3, Y.bed - 10, 270, { power: 70 });
        for (const dx of [-9, 9]) dev('person', mid(X.v2, X.right) + dx, Y.bed - 4, 270, { power: 40, co2: 0.002, moist: 0.8e-5, w: m(3), h: m(4), z: 0 });
        // the small bedroom: a child asleep
        dev('person', X.right - 8, Y.bottom - 8, 180, { power: 45, co2: 0.0025, moist: 0.8e-5 });
        // a sensor in every room, as the real apartment has
        const sensor = (name, x, y) => dev('sensor', x, y, 0, { name });
        sensor('Living room', mid(X.left, X.v1), mid(Y.top, Y.entry)); sensor('Entry', mid(X.left, X.v1) - 4, mid(Y.entry, Y.bottom));
        sensor('Kitchen', mid(X.v1, X.v2), mid(Y.bath, Y.bottom)); sensor('Bathroom', mid(X.v1, X.v2) + 8, mid(Y.top, Y.bath));
        sensor('Bedroom', mid(X.v2, X.right), mid(Y.top, Y.bed) + 4); sensor('Small bedroom', mid(X.v3, X.right), mid(Y.bed, Y.bottom));
        return s;
      },
    },
    {
      id: 'breeze', layer: 'smoke', label: 'Cross-breeze through two rooms (floor plan)',
      build() {
        const s = newScene('plan'); s.name = 'Cross-breeze';
        s.note = 'Two rooms seen from above on a warm evening. Wind from the left blows in through one open window, through the door between the rooms, and out the other window, carrying the smoke with it. Double-click a window to close it and the breeze stops.';
        s.env = { tout: 18.333, tinit: 26.667, wind: 3, windFrom: 'W' };
        const [, right, bottom, left] = addRoom(s, 2.5, 1.5, 10.5, 6.5, 'insulated', 0.2);
        const part = addWall(s, 6.5, 1.5, 6.5, 6.5, 'drywall', 0.1);
        addOpening(s, part, 3.5, 1.0, 'door', true);
        addOpening(s, left, 2.0, 1.2, 'window', true, 'double');
        addOpening(s, right, 1.5, 1.2, 'window', true, 'double');
        addOpening(s, bottom, 2.0, 1.4, 'window', false, 'double');
        addDevice(s, 'smoke', 8.5, 5.0, 0, { smoke: 0.15, power: 300 });
        addDevice(s, 'person', 4.5, 3.0, 0);
        return s;
      },
    },
    {
      id: 'servers', label: 'Server room with supply and exhaust (floor plan)',
      build() {
        const s = newScene('plan'); s.name = 'Server room';
        s.note = 'A server room seen from above. Cold air comes in from the supply vent on the left, five racks blow it through themselves and heat it, and the exhaust on the right pulls it out. Watch hot air leak back around both ends of the row.';
        s.env = { tout: 30, tinit: 23.889, wind: 0, windFrom: 'W' };
        addRoom(s, 2, 1.5, 10.8, 6.5, 'concrete', 0.2);
        for (const y of [2.6, 3.3, 4.0, 4.7, 5.4]) addDevice(s, 'rack', 6.4, y, 0, { power: 1600, speed: 1.2 });
        addDevice(s, 'supply', 2.3, 4.0, 0, { h: 2.0, flow: 0.8023, temp: 12.778, speed: 1.016 });
        addDevice(s, 'exhaust', 10.5, 4.0, 0, { h: 2.0, flow: -0.8023 });
        return s;
      },
    },
    {
      id: 'shop', label: 'A shop with a rooftop unit (floor plan)',
      build() {
        const s = newScene('plan'); s.name = 'A shop with a rooftop unit';
        setField(s, true);
        s.note = 'A shop on a mild, sunny day, seen from above: 59 ft by 33 ft under a flat roof, with 12 ft ceilings, glass along the front and a stock room at the back. The rooftop unit (the big grey box: it stands on the roof) blows through a trunk duct to five ceiling registers and draws the air back at the grille beside it. A sixth of its air is outdoor air, for the people. The sun through the glass, the lights and eight people make the shop need cooling though it is only 57 °F outdoors, so the unit\'s economizer opens to more outdoor air and the compressor rests. Click the unit and read "Outdoor air" under Right now. Then make the day warmer than 75 °F under Conditions: the economizer goes back to its least, and the compressor takes over.';
        s.env = Object.assign(s.env, { tout: 13.889, tinit: 23.889, wind: 2, windFrom: 'W', rhOut: 55, rhIn: 45, sun: 650, sunFrom: 'S', sunHeight: 45, ceiling: 'r19', leak: 'average', mass: 'medium' });
        s.depth = 3.6576;
        s.roof = { kind: 'flat' };
        s.design = { vent: { kind: 'units' } };
        const [, right, front] = addRoom(s, 3, 2.5, 21, 12.5, 'insulated', 0.2);
        const part = addWall(s, 17, 2.5, 17, 12.5, 'drywall', 0.1);      // the stock room behind it
        for (const pos of [2.6, 6.6, 15.2]) addOpening(s, front, pos, 3.0, 'window', false, 'double');      // the shop front
        addOpening(s, front, 10.9, 1.8, 'door', false);
        addOpening(s, right, 7.5, 1.0, 'door', false);
        addOpening(s, part, 5.0, 1.2, 'gap', true);
        const unit = addDevice(s, 'rtu', 7.5, 7.5, 0, { setpoint: 23.333, mode: 'cool', sense: 0 });      // (cooling only: with one setting for both, it would heat and cool by turns around it)
        addDevice(s, 'sensor', 12.0, 8.6, 0, { name: 'Shop floor' });
        addDevice(s, 'sensor', 19.0, 4.5, 0, { name: 'Stock room' });
        const sp = Ducts.portPoint(unit, 'S'), rp = Ducts.portPoint(unit, 'R');
        // supply: a trunk down the middle, a branch to each side twice, and on into the stock room
        addRun(s, [[sp.x, sp.y], [10.0, 7.5], [14.0, 7.5], [19.0, 7.5]]);
        addRun(s, [[10.0, 7.5], [10.0, 4.5]]);
        addRun(s, [[10.0, 7.5], [10.0, 10.5]]);
        addRun(s, [[14.0, 7.5], [14.0, 4.5]]);
        addRun(s, [[14.0, 7.5], [14.0, 10.5]]);
        for (const [x, y, a] of [[10.0, 4.5, 270], [10.0, 10.5, 90], [14.0, 4.5, 270], [14.0, 10.5, 90], [19.0, 7.5, 0]]) addDevice(s, 'register', x, y, a);
        // return: a grille in the ceiling beside the unit
        addRun(s, [[rp.x, rp.y], [5.0, 7.5]]);
        addDevice(s, 'register', 5.0, 7.5, 180);
        for (const [x, y] of [[5.5, 4.5], [9.0, 5.8], [12.5, 4.0], [15.5, 6.0], [6.0, 10.5], [9.5, 9.0], [13.0, 10.8], [15.0, 9.4]]) addDevice(s, 'person', x, y, 0);
        for (const [x, y] of [[6.0, 5.0], [11.0, 5.0], [15.5, 5.0], [6.0, 10.0], [11.0, 10.0], [15.5, 10.0], [19.0, 5.0], [19.0, 10.0]]) addDevice(s, 'light', x, y, 0, { power: 200 });
        return s;
      },
    },
    {
      id: 'warehouse', label: 'A warehouse, 200 ft long (floor plan)',
      build() {
        const s = newScene('plan'); s.name = 'A warehouse';
        s.grid = 'ft'; s.dx = GRID_UNIT.ft;
        setField(s, 'x6');                 // 512 ft by 320 ft, on cells of 2 ft
        s.note = 'A warehouse on a 20 °F day, seen from above: 200 ft by 120 ft under a 24 ft roof, with an office in one corner and two dock doors along the bottom wall, one standing open. Four gas unit heaters hold 60 °F. A roof fan takes out 5,000 CFM, and with the make-up air unit switched off that air has to come in somewhere: watch it pour in at the open dock door, at 20 °F. Then click the make-up air unit in the right-hand wall and switch it on: the air for the fan now comes in there, warmed, and the door goes quiet. This field is 512 ft by 320 ft. The air is worked out in cells of 2 ft, so a wall is one cell and small things are rough (see Field under Conditions).';
        s.env = Object.assign(s.env, { tout: -6.667, tinit: 15.556, wind: 3, windFrom: 'W', rhOut: 60, rhIn: 35, sun: 0, ceiling: 'r19', leak: 'average', mass: 'medium', floor: 'slab' });
        s.depth = 24 * FT;
        s.roof = { kind: 'flat' };
        const f = (v) => r4(v * FT);       // (walls at odd feet: the middle of a cell)
        const [top, right, bottom, left] = addRoom(s, f(101), f(81), f(301), f(201), 'insulated', r4(8 * IN));
        // the office: 40 ft by 30 ft in the top left corner, with a door to the floor
        const side = addWall(s, f(141), f(81), f(141), f(111), 'drywall', r4(4 * IN)), under = addWall(s, f(101), f(111), f(141), f(111), 'drywall', r4(4 * IN));
        addOpening(s, side, f(16), f(3), 'door', true);
        for (const pos of [10, 28]) addOpening(s, top, f(pos), f(4), 'window', false, 'double');
        void under;
        // (the bottom wall runs from right to left) two dock doors, one open; a man door in the left wall
        addOpening(s, bottom, f(60), f(9), 'door', true).dock = true;
        addOpening(s, bottom, f(90), f(9), 'door', false).dock = true;
        addOpening(s, left, f(40), f(3), 'door', false);
        const heat = { power: 58614.2, setpoint: 15.556, tstat: true };       // 200,000 BTU/h each
        addDevice(s, 'unitheater', f(109), f(155), 0, heat);
        addDevice(s, 'unitheater', f(293), f(115), 180, heat);
        addDevice(s, 'unitheater', f(215), f(89), 90, heat);
        addDevice(s, 'unitheater', f(160), f(193), 270, heat);
        addDevice(s, 'baseboard', f(121), f(82.6), 90, { power: 3000, setpoint: 20 });      // the office's own heat
        addDevice(s, 'roofexhaust', f(251), f(141), 0);
        addDevice(s, 'makeupair', f(301), f(161), 180, { flow: 2.35974, temp: 18.3333, on: false });
        addDevice(s, 'bigfan', f(181), f(151), 0);
        addDevice(s, 'bigfan', f(245), f(151), 0);
        addDevice(s, 'sensor', f(201), f(141), 0, { name: 'Floor' });
        addDevice(s, 'sensor', f(241), f(195), 0, { name: 'Dock door' });
        addDevice(s, 'sensor', f(121), f(97), 0, { name: 'Office' });
        for (const [x, y] of [[115, 93], [129, 101], [171, 131], [221, 171], [271, 121], [235, 185]]) addDevice(s, 'person', f(x), f(y), 0);
        for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) addDevice(s, 'light', f(171 + 34 * i), f(101 + 40 * j), 0, { power: 400 });
        return s;
      },
    },
    { id: 'empty-plan', label: 'Empty floor plan', build() { const s = newScene('plan'); s.name = 'Floor plan'; s.env.wind = 1.5; s.note = 'An empty field seen from above, with a light wind. Pick Room on the left and drag a box to make four walls, then add a window, a door and a heater.'; return s; } },
    { id: 'empty-section', label: 'Empty side view', build() { const s = newScene('section'); s.name = 'Side view'; s.note = 'An empty slice seen from the side. The bottom edge is the ground. Draw walls up from it and a roof across the top, then add a heater and watch the warm air rise.'; return s; } },
  ];

  return {
    SIM_DT, MATERIALS, GLAZING, TYPED, typed, wallR, wallCap, glassOf, DOORS, doorOf, shutOf, LAYER_MATS, FRAMING, LAYERS_MOST, LAYER_T, cleanLayers, layerOf, layersR, layersFor, ceilingLayersFor, layersLook, floorOf, thinLen, layersText, ceilingText, floorText, labelU, LABEL_FILMS, ceilingRsi, DEVICES, TAGS, EXAMPLES, OPENING_LABEL, MASS, STORE_AREA, SOAK, GROUNDS, leakHumidity, airNetwork, settleAir, pressureAt, fanPmax, PMAX,
    newScene, sceneW, sceneH, roomName, nameRoom, roomUse, setRoomUse, roomShell, setRoomShell, roomShells, floorAir, airVolume, heightAt, topHeight, wallProfile, ductOver, upperR, addWall, addRoom, addOpening, addDevice, addDuct, addRun, DUCT_DEFAULTS, Ducts, Roof,
    ductLen, ductEndsOn, ductEndsAt, setDuctEnd, projectOnDuct, splitDuct, openingSpan, deviceSpan, seenSpan, outdoorShare, econOf, supplySetting, boxTargets, boxUnits, redo, SAT_USUAL, GAS, burnsGas, makeupGas, gasUse, hoodArea, openShare, curtainDoor, DOCK, openingLabel, OPENING_TOOLS, heatMost, deviceTop, inAttic, CEILINGS, LEAKS, FLOORS, FLOOR_STRIP, floorU, leakArea, leakFlow, updateLeak, DOOR, cutOf, defaultCut, snapCut,
    wallById, wallLen, rasterHalf, projectOnWall, pointInDevice,
    applyEnv, rasterize, resetState, createSim, normalize, setDetail, convertGrid,
    weatherAt, applyWeather, COMPASS,
    SENSOR_READS, SENSOR_ROOM, sensorFollow, roomSurfaceT,
    control, ffBegin, ffEnd, fastForward, FF_SPIN, FF_MIN, FF_MAX, heatPumpCop, heatPumpPower, heatPumpCycling, HP_TURNDOWN, HP_CYCLING, HP_CPH, HP_REST, HP_START, HP_IDLE, cycleShare, heatPumpSpec, heatPumpMost, heatPumpOn, heatPumpSteady, heatPumpDraw, heatPumpRunShare, sheetSide, sheetMost, sheetLeast, sheetCop, cleanSheet, blankSheet, SHEET_EXAMPLE,roomStats, openingFlow, wallRsi, MAX_SENSORS, MOUNT, mountAt, ductHeight, lookOf, defOf, baseOf, ON_CEILING, throughOpenings, psy,
    gridOf, unitOf, isFine, isLarge, setField, FIELD, FIELDS, fieldOf, fieldSize, isCoarse, COARSE, editStep, rasterLine, openingCells, snapSteps, wallThicknesses, deviceSize, openingDefault, FT, IN,
    parseLen, setWallLength, fitOpenings, BLUEPRINT_LOOKS, placeBlueprint, scaleBlueprint, blueprintCorners, inBlueprint,
    STOREYS_MOST, FLOOR_T, FLOOR_OVER, BETWEENS, betweenKey, betweenRsi, betweenU, slabHeat, dropSlabs, SOIL_K, BASEMENT, hasBasement, isBasement, groundStorey, storeysAbove, basementOf, groundLevel, CRAWL, CRAWL_VENTS, hasCrawl, crawlOf, setCrawl, crawlVentFlow, crawlBalance, crawlEarthT, crawlStep, crawlSettle, crawlNow, leakInflow, gridSpread, wallOut, wallZf, isWalkout, wallBelowU, wallBelowOf, floorBelowU, floorBelowCell, floorBelowAvg, groundNear, addBasement, setBasement, PLAN_KEYS, storeyCount, storeyNow, storeyName, storeyPlan, storeyScene, showStorey, addStorey, removeStorey, nameStorey, storeyBase, planFoot, storeyMasks, storeySims, switchStorey, adoptScene, stepStoreys, ffStoreys, resetStoreys, stackNetwork, wellTrade, joinStoreys, unjoin, stackShift, fanLeak, leakCoef, hasRiser, risersHere, ductsOf, tallFar, tallTell, tallPart, tallSize, tallFarAir, farShare,
  };
});

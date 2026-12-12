// Airflow Lab report: what goes on paper. The building drawn to a standard scale as a line drawing (SVG), the
// equipment with a tag each (the tag is on the drawing and in the schedule), the people and things that give off
// heat, and what the building is made of. No DOM: runs in the browser and in Node. The page lays these out with
// the loads report on a sheet and prints it (app.js).
//
// The drawing is the layout as it was drawn: a wall at its own thickness on its own line, a door at its own
// width. (The model works on a grid, so its floor areas are a little different from the drawing's on big cells;
// the areas printed are the model's, the ones the loads are worked out from.)
//   - Paper is in millimetres. The scale is the biggest standard one at which the drawing fits the sheet:
//     architect's and engineer's scales in US units (1/4 in = 1 ft, 1 in = 20 ft), 1 : 50 and the like in metric.
//   - The SVG's size is given in mm, so printed at 100% a length on paper is the real length over the scale's
//     ratio. The scale bar is drawn with it and stays right at any size.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./sim.js') : root.AirSim, node ? require('./scene.js') : root.AirScene, node ? require('./loads.js') : root.AirLoads, node ? require('./roof.js') : root.AirRoof);
  if (node) module.exports = api; else root.AirReport = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (AirSim, S, Loads, AirRoof) {
  'use strict';
  const { FILM_STILL, FILM_PER_SPEED } = AirSim;

  // Paper, mm. A sheet is used upright or sideways; MARGIN is left clear all round, HEAD is the room the title
  // takes above the drawing on the first page, PAD the room round the building inside the drawing (sizes along
  // the walls, the north arrow, the scale bar).
  const SHEETS = {
    letter: { label: 'Letter, 8.5 × 11 in', w: 215.9, h: 279.4 },
    tabloid: { label: 'Tabloid, 11 × 17 in', w: 279.4, h: 431.8 },
    a4: { label: 'A4, 210 × 297 mm', w: 210, h: 297 },
    a3: { label: 'A3, 297 × 420 mm', w: 297, h: 420 },
  };
  const MARGIN = 12.7, HEAD = 26, PAD = { l: 13, t: 13, r: 13, b: 17 };
  function sheetBox(key, sideways) {
    const s = SHEETS[key] || SHEETS.letter, w = sideways ? s.h : s.w, h = sideways ? s.w : s.h;
    return { w, h, margin: MARGIN, drawW: w - 2 * MARGIN, drawH: h - 2 * MARGIN - HEAD };
  }
  // The scales, biggest drawing first. ratio: real length over length on paper.
  const SCALES = {
    us: [[12, '1 in = 1 ft'], [16, '3/4 in = 1 ft'], [24, '1/2 in = 1 ft'], [32, '3/8 in = 1 ft'], [48, '1/4 in = 1 ft'], [64, '3/16 in = 1 ft'], [96, '1/8 in = 1 ft'], [120, '1 in = 10 ft'],
      [192, '1/16 in = 1 ft'], [240, '1 in = 20 ft'], [360, '1 in = 30 ft'], [480, '1 in = 40 ft'], [600, '1 in = 50 ft'], [720, '1 in = 60 ft'], [960, '1 in = 80 ft'], [1200, '1 in = 100 ft'], [2400, '1 in = 200 ft']],
    m: [10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000, 2000].map((r) => [r, '1 : ' + r]),
  };
  for (const key of Object.keys(SCALES)) SCALES[key] = SCALES[key].map(([ratio, label]) => ({ ratio, label }));

  // Numbers as they are written on the sheet, in US units or metric.
  function formats(us) {
    const commas = (n) => Math.round(n).toLocaleString('en-US');
    return {
      us: !!us, commas,
      len(m) {
        if (!us) return (Math.round(m * 100) / 100) + ' m';
        const tot = Math.round(Math.abs(m) / 0.0254), ft = Math.floor(tot / 12), inch = tot % 12;
        return (ft ? ft + '′' : '') + (inch || !ft ? (ft ? ' ' : '') + inch + '″' : '');
      },
      thick: (m) => (us ? Math.round(m / 0.0254) + ' in' : Math.round(m * 100) + ' cm'),
      area: (m2) => (us ? commas(m2 * 10.7639) + ' sq ft' : (m2 < 100 ? m2.toFixed(1) : commas(m2)) + ' m²'),
      volume: (m3) => (us ? commas(m3 * 35.3147) + ' cu ft' : commas(m3) + ' m³'),
      heatUnit: us ? 'BTU/h' : 'W', flowUnit: us ? 'CFM' : 'L/s',
      heat: (w) => (us ? commas(Math.round(w * 3.412142 / 10) * 10) : commas(w)),
      flow: (q) => commas(q * (us ? 2118.88 : 1000)),
      temp: (c) => (us ? Math.round(c * 1.8 + 32) + ' °F' : +c.toFixed(1) + ' °C'),
      speed: (v) => (us ? commas(v * 196.85) + ' fpm' : v.toFixed(1) + ' m/s'),
      rvalue: (rsi) => (us ? 'R-' + (rsi * 5.678 < 9.95 ? (rsi * 5.678).toFixed(1) : Math.round(rsi * 5.678)) : rsi.toFixed(2) + ' m²K/W'),
      uvalue: (u) => (us ? 'U-' + (u / 5.678).toFixed(2) : u.toFixed(2) + ' W/m²K'),
      duct: (m) => (us ? Math.round(m / 0.0254) + ' in' : Math.round(m * 200) * 5 + ' mm'),
      water: (kgs) => (us ? commas(kgs * 86400 / 0.4732) + ' pints a day' : (kgs * 86400).toFixed(1) + ' L a day'),
      power: (w) => commas(w) + ' W',
    };
  }

  // --- what is drawn, and what gets a tag ------------------------------------------------
  // People and the things that only give off heat are part of the loads, not equipment: they are drawn faintly
  // and listed by room. A sensor belongs to the model, not to the building. Everything else is equipment.
  const isGain = (d) => d.kind === 'person' || (d.kind === 'appliance' && d.as !== 'aircurtain') || d.kind === 'smoke' || (d.kind === 'rack' && !d.tstat);
  const isEquipment = (d) => d.kind !== 'sensor' && d.kind !== 'well' && d.kind !== 'riser' && !isGain(d);
  // The letters a tag starts with, by what the thing is; the schedule lists them in ORDER.
  const PREFIX = { rtu: 'RTU', ahu: 'AHU', heatpump: 'HP', makeupair: 'MAU', unitheater: 'UH', rack: 'UH', heater: 'H', radiator: 'RAD', baseboard: 'BB', hwbaseboard: 'BB', spaceheater: 'SH', radiant: 'RF',
    stove: 'WS', fireplace: 'FP', cooler: 'AC', windowac: 'AC', supply: 'SA', exhaust: 'EF', bathfan: 'EF', roofexhaust: 'EF', hood: 'KH', housefan: 'WHF', dryer: 'DR', fan: 'F', windowfan: 'F', wallfan: 'TF',
    ceilfan: 'CF', bigfan: 'CF', dehum: 'DH', humid: 'HUM', vav: 'VAV', processcool: 'PCU', fumehood: 'FH', dustcollector: 'DC', aircurtain: 'CUR' };
  const ORDER = ['RTU', 'AHU', 'VAV', 'HP', 'PCU', 'MAU', 'UH', 'H', 'RAD', 'BB', 'SH', 'RF', 'WS', 'FP', 'AC', 'SA', 'EF', 'FH', 'DC', 'KH', 'WHF', 'DR', 'F', 'TF', 'CF', 'CUR', 'DH', 'HUM', 'SR', 'RG', 'R'];
  const orderOf = (p) => { const i = ORDER.indexOf(p); return i < 0 ? ORDER.length : i; };

  // The room a thing is in: where it stands, or (set in a wall) the room it faces, or one right beside it. -1: none.
  function roomAt(sim, d) {
    const at = (x, y) => { const c = sim.cellAt(x, y); return c >= 0 && sim.roomOf && sim.roomOf[c] >= 0 ? sim.roomOf[c] : -1; };
    let r = at(d.x, d.y);
    if (r >= 0) return r;
    const a = (d.angle || 0) * Math.PI / 180, dirs = [[Math.cos(a), Math.sin(a)], [-Math.cos(a), -Math.sin(a)], [1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const q of [1.5, 3, 4.5]) for (const [ux, uy] of dirs) { r = at(d.x + ux * q * sim.dx, d.y + uy * q * sim.dx); if (r >= 0) return r; }
    return -1;
  }
  const ductEnd = (sim, d) => { const net = sim && sim.ductNet, t = net && d.kind === 'register' ? net.byDev.get(d.id) : null; return t && t.tree ? t : null; };

  // Every piece of equipment with its tag (RTU-1, UH-3): numbered within its letters, room by room, top to bottom.
  // In a building of several storeys: the equipment of every storey, numbered through the building from the bottom
  // up; each entry says which storey it is on (storey, storeyName) and carries that storey's scene and solver object.
  function tagged(scene, sim) {
    const list = [], sts = S.storeySims(scene, sim), many = sts.length > 1;
    for (const st of sts) for (const d of st.scene.devices) {
      const sim = st.sim;
      if (!isEquipment(d)) continue;
      let prefix = PREFIX[S.lookOf(d)] || PREFIX[d.kind] || 'EQ', what = (S.defOf(d) || {}).label || d.kind;
      if (d.kind === 'register') { const t = ductEnd(sim, d), side = t ? t.tree.side : ''; prefix = side === 'S' ? 'SR' : side === 'R' ? 'RG' : 'R'; what = side === 'S' ? 'Supply register' : side === 'R' ? 'Return grille' : 'Register, no duct'; }
      list.push({ d, prefix, what, room: roomAt(sim, d), storey: st.k, storeyName: many ? st.name : '', scene: st.scene, sim });
    }
    list.sort((a, b) => orderOf(a.prefix) - orderOf(b.prefix) || a.storey - b.storey || (a.room < 0) - (b.room < 0) || a.room - b.room || a.d.y - b.d.y || a.d.x - b.d.x || a.d.id - b.d.id);
    const count = {};
    for (const e of list) { count[e.prefix] = (count[e.prefix] || 0) + 1; e.tag = e.prefix + '-' + count[e.prefix]; }
    return list;
  }

  // The equipment schedule: one row for each tag. heat and cool (W) are the most the thing can give on the two
  // design days, switched on (the loads report's own figures: Loads.unitMost); flow is the air it moves, m3/s.
  function equipment(scene, sim, design, us) {
    const F = formats(us), D = Loads.cleanDesign(design);
    return tagged(scene, sim).map((e) => {
      const scene = e.scene, sim = e.sim, net = sim && sim.ductNet, H = scene.depth;      // (the storey the thing is on)
      // the air a fan standing in the room moves: its speed over its own face (its width, and its own height off the floor)
      const face = (d) => { const z = S.deviceSpan(d, H); return (d.speed || 0) * d.h * Math.max(0, z[1] - z[0]); };
      const d = e.d, on = Object.assign({}, d, { on: true }), def = S.defOf(d) || {}, notes = [];
      let heat = 0, cool = 0, flow = 0, set = '';
      const stat = () => { if (d.setpoint != null) set = F.temp(d.setpoint); };
      switch (d.kind) {
        case 'heatpump': case 'ahu': {
          const m = Loads.unitMost(on, D), sys = d.kind === 'ahu' && net ? net.byDev.get(d.id) : null, ducted = !!(sys && ((sys.sup && sys.sup.ducted) || (sys.ret && sys.ret.ducted)));
          heat = m[0]; cool = m[1]; stat();
          flow = sys && sys.Q > 0 ? sys.Q : d.thru || 0;
          if (d.mode === 'heat') notes.push('heating only'); else if (d.mode === 'cool') notes.push('cooling only');
          if (d.sheet) notes.push('sized from its data sheet');
          if (d.run === 'cycle') notes.push('runs on and off');
          if (S.burnsGas(d)) notes.push('heats with a gas furnace');
          if (sys && sys.boxes && sys.boxes.length) { set = 'supply air ' + F.temp(S.supplySetting(sys)); notes.push('feeds ' + sys.boxes.length + (sys.boxes.length === 1 ? ' VAV box' : ' VAV boxes')); }
          if (d.kind === 'ahu') { if (!ducted) notes.push('no ducts'); else if (d.oa > 0) notes.push('outdoor air ' + Math.round(d.oa) + '% of its air' + (d.dcv > 0 ? ', less by CO₂' : '') + (d.econ ? ', with an economizer' + (d.econ === 'enthalpy' ? ' (by enthalpy)' : '') : '')); }
          break;
        }
        case 'heater': case 'baseboard': case 'stove':
          heat = Math.max(0, d.power || 0); if (d.tstat) stat();
          if (d.kind === 'stove' && d.flow) { flow = Math.abs(d.flow); notes.push('that air goes outdoors'); }
          break;
        case 'radiant': heat = d.capacity || 0; stat(); break;
        case 'rack': heat = Math.max(0, d.power || 0); flow = face(d); if (d.tstat) stat(); if (def.fuels) notes.push(S.burnsGas(d) ? 'gas' : 'electric'); break;
        case 'vav': { const b = net ? net.byDev.get(d.id) : null; heat = Math.max(0, d.reheat || 0); flow = d.qmax || 0; set = F.temp(d.heatTo) + ' to ' + F.temp(d.coolTo); notes.push('least air ' + Math.round(d.qmin) + '% of its most'); if (!(d.reheat > 0)) notes.push('no reheat'); if (!b || !b.box) notes.push('not on a supply duct'); break; }
        case 'appliance': heat = Math.max(0, d.power || 0); { const o = S.curtainDoor(scene, d); notes.push(o ? 'over a ' + S.openingLabel(o).toLowerCase() + ', stops ' + Math.round(d.stops == null ? 70 : d.stops) + '% of the air through it' : 'not over a door'); } break;
        case 'cooler': cool = Math.abs(d.power || 0); if (d.tstat) stat(); break;
        case 'fan': flow = def.through ? d.thru || 0 : face(d); break;
        case 'supply': flow = d.flow || 0; notes.push(S.lookOf(d) === 'makeupair' ? 'outdoor air, warmed to ' + F.temp(d.temp) + (S.burnsGas(d) ? ' with gas' : ' with electricity') : 'air at ' + F.temp(d.temp)); break;
        case 'exhaust': flow = Math.abs(d.flow || 0);
          if (d.as === 'dustcollector') notes.push((d.back === false ? 'its air goes outdoors' : 'its cleaned air goes back to the room') + '; catches ' + Math.round(d.catch == null ? 99 : d.catch) + '%');
          else if (d.as === 'fumehood') notes.push('to outdoors; ' + F.speed(flow / S.hoodArea(d)) + ' at its front, sash ' + Math.round(d.sash == null ? 100 : d.sash) + '% open');
          else notes.push('to outdoors');
          break;
        case 'ceilfan': notes.push('moves air at ' + F.speed(d.speed || 0)); break;
        case 'register': { const t = ductEnd(sim, d); if (t) flow = t.Q > 0 ? t.Q : t.design || 0; break; }
        case 'dehum': case 'humid': set = Math.round(d.hset) + '% humidity'; notes.push((d.kind === 'dehum' ? 'takes out ' : 'adds ') + F.water(d.water || 0)); break;
        default: break;
      }
      if (!d.on) notes.push(d.kind === 'register' ? 'shut' : 'switched off');
      return { id: d.id, tag: e.tag, what: e.what, room: e.room, storey: e.storey, storeyName: e.storeyName, roomName: (e.room >= 0 ? Loads.roomName(scene, sim, e.room) : '') + (e.storeyName ? (e.room >= 0 ? ', ' : '') + e.storeyName : ''), heat, cool, flow, set, notes: notes.join('; '), on: !!d.on };
    });
  }

  // The people and the things that give off heat, counted by room: so many of each, the watts of one.
  function gains(scene, sim) {
    const groups = new Map(), sts = S.storeySims(scene, sim), many = sts.length > 1;
    for (const st of sts) for (const d of st.scene.devices) {      // (every storey)
      if (!isGain(d)) continue;
      const room = roomAt(st.sim, d), what = (S.defOf(d) || {}).label || d.kind, each = Math.max(0, d.power || 0), key = st.k + '|' + room + '|' + what + '|' + Math.round(each) + '|' + (d.on ? 1 : 0);
      let g = groups.get(key);
      if (!g) groups.set(key, g = { room, storey: st.k, roomName: (room >= 0 ? Loads.roomName(st.scene, st.sim, room) : '') + (many ? (room >= 0 ? ', ' : '') + st.name : ''), what, each, count: 0, on: !!d.on, person: d.kind === 'person' });
      g.count++;
    }
    return Array.from(groups.values()).sort((a, b) => a.storey - b.storey || (a.room < 0) - (b.room < 0) || a.room - b.room || (b.person - a.person) || b.each * b.count - a.each * a.count || (a.what < b.what ? -1 : 1));
  }

  // What the building is made of: each kind of wall with its length and how much of it is outside wall, each
  // kind and size of window, door, vent and opening, and the settings the drawing does not show.
  function constructions(scene, sim, design, us) {
    const F = formats(us), D = Loads.cleanDesign(design), plan = scene.mode === 'plan', H = scene.depth, env = scene.env || {};
    const rooms = Loads.takeoff(scene, sim), keyOf = (mat, t, r) => (S.MATERIALS[mat] ? mat : 'insulated') + '|' + Math.round(t * 1e4) + '|' + Math.round(r * 1e3);
    const wallKey = (w, r) => keyOf(w.mat, w.t, r) + (w.layers ? '|' + JSON.stringify(w.layers) : '');      // (a wall built up from layers is a kind of its own)
    const U = (r) => 1 / (1 / FILM_STILL + r + 1 / (FILM_STILL + FILM_PER_SPEED * D.heat.wind));      // with the winter design day's wind
    const walls = new Map(), sts = S.storeySims(scene, sim);      // (every storey's walls and openings)
    for (const st of sts) for (const w of st.scene.walls) {
      const L = S.wallLen(w);
      if (!(L > 1e-6)) continue;
      // (a wall with a typed R-value is a kind of its own)
      const rsi = S.wallR(w), k = wallKey(w, rsi), mat = k.split('|')[0];
      if (!walls.has(k)) walls.set(k, { mat, what: w.layers ? 'Layers, from the outside in: ' + S.layersText(w.layers, us) : S.MATERIALS[mat].label + (w.r > 0 ? ' (its R-value typed)' : ''), t: w.t, rsi, typed: w.r > 0 && !w.layers, layers: !!w.layers, length: 0, outside: 0 });
      walls.get(k).length += L;
    }
    let glass = 0, doors = 0;
    for (const rm of rooms) for (const p of rm.pieces) {
      const pw = p.above ? null : S.wallById(sts[rm.storey || 0].scene, p.wall), g = walls.get(pw ? wallKey(pw, p.r) : keyOf(p.mat, p.t, p.r));
      if (g) g.outside += p.wallArea;
      for (const q of Object.keys(p.windows)) glass += p.windows[q];
      doors += p.doorArea;
    }
    const openings = new Map();
    for (const st of sts) for (const o of st.scene.openings) {
      const z = S.openingSpan(o, st.scene.depth), glazing = o.kind === 'window' ? (S.GLAZING[o.glazing] ? o.glazing : 'double') : '';
      const lab = glazing && (o.u > 0 || o.shgc > 0), gl = glazing ? S.glassOf(o) : null;
      const dk = o.kind === 'door' && S.DOORS[o.door] ? S.doorOf(o) : null, pass = S.shutOf(o);      // (a door whose kind was chosen says it)
      const k = [o.kind + (o.dock ? '*' : ''), Math.round(o.w * 1e4), Math.round(z[0] * 1e3), Math.round(z[1] * 1e3), glazing, lab ? (o.u || '') + '/' + (o.shgc || '') : '', dk ? dk.label : ''].join('|');
      if (!openings.has(k)) {
        // (a window with figures typed from its label says so: the U-factor of the label, and the share of the sun)
        openings.set(k, { kind: o.kind, what: S.openingLabel(o) + (glazing ? ', ' + S.GLAZING[glazing].label.toLowerCase() : '') + (dk ? ', ' + dk.label.charAt(0).toLowerCase() + dk.label.slice(1) : '')
          + (lab ? ' (from its label: ' + [o.u > 0 ? 'U-factor ' + (us ? (o.u / 5.678).toFixed(2) : o.u.toFixed(2) + ' W/m²K') : '', o.shgc > 0 ? 'solar heat gain ' + o.shgc.toFixed(2) : ''].filter(Boolean).join(', ') + ')' : ''), w: o.w, h: z[1] - z[0], sill: z[0],
          typed: !!lab, shgc: gl ? gl.sun : o.kind === 'door' && pass.sun > 0 ? pass.sun : null,
          u: o.kind === 'window' || o.kind === 'door' ? U(1 / pass.c) : null, count: 0 });
      }
      openings.get(k).count++;
    }
    const kinds = ['window', 'door', 'gap', 'vent'];
    const facts = [];
    const area = rooms.reduce((a, r) => a + r.area, 0), volume = rooms.reduce((a, r) => a + r.volume, 0);
    if (plan) {
      const leak = S.LEAKS[env.leak] || S.LEAKS.none, mass = S.MASS[env.mass] || S.MASS.medium;
      // the ceiling and what is under the floor: the building's, and the rooms that have their own, named together under what they have
      const ceilLab = (o) => S.ceilingText(o, F.rvalue, us);
      const floorLab = (o) => { const f = S.floorOf(o); return S.floorText(o, F.rvalue) + (f.air && S.GROUNDS[env.ground] ? ', over ' + S.GROUNDS[env.ground].label.toLowerCase() : ''); };
      const part = (key, name, each, lab) => {
        const by = new Map();
        for (const rm of rooms) if (rm.own && rm.own[key]) { const l = lab(rm.own); if (!by.has(l)) by.set(l, []); by.get(l).push(rm.name); }
        const others = rooms.length - [...by.values()].reduce((a, l) => a + l.length, 0);
        if (others > 0 || !by.size) facts.push([name, lab(env) + (by.size ? ', where a room has no other' : '')]);
        for (const [l, names] of by) facts.push([each + names.join(', '), l]);
      };
      const roof = scene.roof && AirRoof && AirRoof.KINDS && AirRoof.KINDS[scene.roof.kind] ? scene.roof : null;
      if (sts.length > 1) facts.push(['Storeys', sts.length + ': ' + sts.map((st) => st.name + ' (ceiling at ' + F.len(st.scene.depth) + ')').join(', ') + '. A ceiling under a storey above and a floor over a storey below lose nothing to outdoors']);
      if (S.hasBasement(scene)) { const B = S.basementOf(scene); facts.push(['Basement', 'The lowest storey is in the ground: its floor lies ' + F.len(B.zf) + ' under it and its walls stand ' + (B.out > 0 ? F.len(B.out) : 'no way') + ' out of it; ' + (B.floorR > 0 ? F.rvalue(B.floorR) + ' under its slab' : 'a bare slab') + (() => { const ws = (S.storeyPlan(scene, 0).walls || []).filter((w) => w.out >= 0), k = ws.filter((w) => S.isWalkout(B, w)).length; return (k ? '; ' + (k === 1 ? 'one side is a walk-out' : k + ' sides are walk-outs') + ', all above the ground' : '') + (ws.length > k ? '; ' + (ws.length - k === 1 ? 'one wall has' : (ws.length - k) + ' walls have') + ' a height out of the ground of ' + (ws.length - k === 1 ? 'its' : 'their') + ' own' : ''); })() + '. Its walls and floor lose to the ground, taken at ' + F.temp(S.groundNear({ tground: env.tground, tout: D.heat.tout })) + ' on the winter day']); }
      if (S.hasCrawl(scene) && sts.some((st) => st.sim.crawl)) { const K = S.crawlOf(scene); facts.push(['Crawl space', 'Worked out as a space of its own: ' + F.len(K.height) + ' high, the floor over it ' + (K.out > 0 ? F.len(K.out) : 'no way') + ' above the ground, walls of 8 in concrete block' + (K.wallR > 0 ? ' with ' + F.rvalue(K.wallR) + ' on them' : ', bare') + ', ' + S.CRAWL_VENTS[K.vents].short]); }
      if (sts.length > 1) facts.push(['Floor between storeys', (S.betweenKey(env) === 'set' ? 'An R-value that was typed' : S.BETWEENS[S.betweenKey(env)].label) + ', ' + F.rvalue(S.betweenRsi(env)) + ': heat passes through it only while the storeys differ in temperature, and these loads take them at the same one']);
      facts.push(['Floor area', F.area(area)]);
      part('height', 'Ceiling height', 'Ceiling height of ', (o) => F.len(o.height || H));
      facts.push(['Volume of the rooms', F.volume(volume)]);
      part('ceiling', 'Ceiling', 'Ceiling over ', ceilLab);
      if (roof && roof.kind !== 'none') facts.push(['Roof', AirRoof.KINDS[roof.kind].label + (AirRoof.KINDS[roof.kind].attic ? ', ' + roof.pitch + ' in 12' : '')]);
      part('floor', 'Under the floor', 'Under the floor of ', floorLab);
      facts.push(['Air leaks', leak.label + (leak.ach50 > 0 ? ' (' + leak.ach50 + ' air changes an hour at 50 Pa in a blower-door test)' : '')]);
      facts.push(['What the rooms hold', mass.label]);
      facts.push(['Glass in the outside walls', F.area(glass)], ['Doors in the outside walls', F.area(doors)]);
    } else facts.push(['Depth into the picture', F.len(H)]);
    facts.push(['The model', 'Cells of ' + (us ? (Math.round(scene.dx / 0.0254) % 12 === 0 ? Math.round(scene.dx / 0.3048) + ' ft' : Math.round(scene.dx / 0.0254) + ' in') : Math.round(scene.dx * 100) + ' cm')
      + '. Floor areas are measured on that grid' + (S.isCoarse(scene) ? ', where a wall takes a whole cell: a room measures a little smaller than it is drawn.' : '.')]);
    return {
      walls: Array.from(walls.values()).sort((a, b) => b.outside - a.outside || b.length - a.length),
      openings: Array.from(openings.values()).sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || b.w * b.h - a.w * a.h),
      facts, glass, doors, area, volume,
    };
  }

  // --- the drawing ------------------------------------------------------------------------
  // The corners of a thing on the floor (w along the way it points, h across).
  function corners(d) {
    const a = (d.angle || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), out = [];
    for (const [px, py] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) out.push([d.x + (px * d.w * c - py * d.h * s) / 2, d.y + (px * d.w * s + py * d.h * c) / 2]);
    return out;
  }
  // The box everything drawn fits in, m. null when nothing is drawn.
  function extent(scene) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
    for (const w of scene.walls) { const h = w.t / 2; add(Math.min(w.x1, w.x2) - h, Math.min(w.y1, w.y2) - h); add(Math.max(w.x1, w.x2) + h, Math.max(w.y1, w.y2) + h); }
    for (const d of scene.devices) if (d.kind !== 'sensor') for (const [x, y] of corners(d)) add(x, y);
    for (const k of scene.ducts || []) { add(k.x1, k.y1); add(k.x2, k.y2); }
    return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 } : null;
  }

  // The sheet, which way up, and the scale. o: { us, sheet (a key of SHEETS; the usual one for the units when
  // not given), sideways (true, false; when not given, sideways for a building wider than it is deep), ratio (a
  // scale that is wanted: used if the drawing fits the sheet at it) }.
  function fit(scene, o) {
    o = o || {};
    const us = o.us !== false, e = extent(scene), key = SHEETS[o.sheet] ? o.sheet : us ? 'letter' : 'a4';
    const sideways = o.sideways == null ? !e || e.w >= e.h : !!o.sideways, box = sheetBox(key, sideways), list = SCALES[us ? 'us' : 'm'];
    const fits = (r) => !e || (e.w * 1000 / r + PAD.l + PAD.r <= box.drawW + 1e-6 && e.h * 1000 / r + PAD.t + PAD.b <= box.drawH + 1e-6);
    const ok = list.filter((s) => fits(s.ratio)), auto = ok[0] || list[list.length - 1];
    return { us, sheet: key, sideways, box, extent: e, auto, scales: ok.length ? ok : [auto], scale: ok.find((s) => s.ratio === o.ratio) || auto };
  }

  const FONT = 'Helvetica, Arial, sans-serif';
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const n2 = (v) => String(Math.round(v * 100) / 100);
  const textW = (s, size, bold) => String(s).length * size * (bold ? 0.6 : 0.54);      // (near enough for keeping labels apart)

  // The drawing as SVG text. sim is the flat solver object of the layout (rooms, ducts). o as for fit().
  // Returns { svg, w, h (mm on paper), k (mm for each metre), scale, fit, tags: [{ id, tag, box }], rooms: [{ index, name, box }], sizes, counts }.
  function drawing(scene, sim, o) {
    o = o || {};
    const f = fit(scene, o), e = f.extent, us = f.us, F = formats(us), plan = scene.mode === 'plan';
    if (!e) return { svg: '', empty: true, w: 0, h: 0, k: 0, scale: f.scale, fit: f, tags: [], rooms: [], sizes: 0, counts: { walls: 0, openings: 0, equipment: 0, gains: 0, ducts: 0 } };
    const k = 1000 / f.scale.ratio, W = e.w * k + PAD.l + PAD.r, Hh = e.h * k + PAD.t + PAD.b;
    const X = (x) => PAD.l + (x - e.x0) * k, Y = (y) => PAD.t + (y - e.y0) * k;
    const THIN = 0.18, INK = '#111';
    const line = (x1, y1, x2, y2, more) => `<line x1="${n2(x1)}" y1="${n2(y1)}" x2="${n2(x2)}" y2="${n2(y2)}"${more || ''}/>`;
    const text = (s, x, y, size, more) => `<text x="${n2(x)}" y="${n2(y + size * 0.35)}" font-size="${size}"${more || ''}>${esc(s)}</text>`;
    const halo = ' stroke="#fff" stroke-width="0.8" stroke-linejoin="round" paint-order="stroke"';
    // boxes of the words already placed, [x0, y0, x1, y1] on paper, so later ones keep clear
    const boxes = [];
    const hits = (b, list) => (list || boxes).some((q) => b[0] < q[2] && b[2] > q[0] && b[1] < q[3] && b[3] > q[1]);
    const inSheet = (b) => b[0] >= 0.5 && b[1] >= 0.5 && b[2] <= W - 0.5 && b[3] <= Hh - 0.5;
    const boxAt = (cx, cy, w, h) => [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
    // is this point of the paper on a wall?
    const wallsP = scene.walls.map((w) => ({ x1: X(w.x1), y1: Y(w.y1), x2: X(w.x2), y2: Y(w.y2), half: Math.max(w.t * k / 2, THIN) }));
    const onWall = (px, py) => wallsP.some((w) => {
      const dx = w.x2 - w.x1, dy = w.y2 - w.y1, L2 = dx * dx + dy * dy, t = L2 > 0 ? Math.max(0, Math.min(1, ((px - w.x1) * dx + (py - w.y1) * dy) / L2)) : 0;
      return Math.hypot(px - w.x1 - t * dx, py - w.y1 - t * dy) < w.half + 0.3;
    });
    const boxOnWall = (b) => { for (const fx of [0, 0.5, 1]) for (const fy of [0, 0.5, 1]) if (onWall(b[0] + (b[2] - b[0]) * fx, b[1] + (b[3] - b[1]) * fy)) return true; return false; };
    // the boxes ducts and the faint things cover, for a room's name to keep off where it can
    const soft = [], net = sim.ductNet;
    // a duct's piece that carries the most air (it is cut where others branch off), and its size across, m
    const ductMain = (dk) => { let main = null; for (const ed of (net && net.byDuct.get(dk.id)) || []) if (ed.tree && (!main || ed.Q > main.Q)) main = ed; return main; };
    const ductSize = (dk, main) => (main ? main.D : dk.size > 0 ? dk.size : 0.2);
    for (const dk of scene.ducts || []) {
      const n = Math.max(1, Math.ceil(S.ductLen(dk) * k / 3)), h = Math.max(1.6, ductSize(dk, ductMain(dk)) * k / 2 + 0.8);
      for (let q = 0; q <= n; q++) { const x = X(dk.x1 + (dk.x2 - dk.x1) * q / n), y = Y(dk.y1 + (dk.y2 - dk.y1) * q / n); soft.push([x - h, y - h, x + h, y + h]); }
    }
    const side = (x, y) => { const c = sim.cellAt(x, y); return c >= 0 && sim.roomOf ? sim.roomOf[c] : -2; };

    const L = { gains: [], floor: [], walls: [], openings: [], ducts: [], equipment: [], sizes: [], names: [], tags: [], marks: [] };
    const list = (o && o.tags) || tagged(scene, sim).filter((q) => q.storey === S.storeyNow(scene)), tagOf = new Map(list.map((q) => [q.d.id, q]));      // (o.tags: the tags of this storey, where the building's were worked out already)
    // the boxes the equipment covers on paper: names and tags keep off them
    const bboxOf = (d) => { const c = corners(d).map(([x, y]) => [X(x), Y(y)]); return [Math.min(...c.map((p) => p[0])), Math.min(...c.map((p) => p[1])), Math.max(...c.map((p) => p[0])), Math.max(...c.map((p) => p[1]))]; };
    const devBoxes = list.map((q) => ({ id: q.d.id, b: bboxOf(q.d) }));

    // -- the people and the things that give off heat, faintly; then the equipment --
    let nGain = 0;
    for (const d of scene.devices) {
      if (d.kind === 'sensor') continue;
      const w = d.w * k, h = d.h * k, look = S.lookOf(d), def = S.defOf(d) || {}, t = `<g transform="translate(${n2(X(d.x))} ${n2(Y(d.y))}) rotate(${n2(d.angle || 0)})"`;
      if (isGain(d)) {
        nGain++; soft.push(bboxOf(d));
        L.gains.push(d.kind === 'person' ? `<circle cx="${n2(X(d.x))}" cy="${n2(Y(d.y))}" r="${n2(Math.max(0.35, Math.min(w, h) / 2))}" class="gain"/>` : `${t} class="gain"><rect x="${n2(-w / 2)}" y="${n2(-h / 2)}" width="${n2(w)}" height="${n2(h)}"/></g>`);
        continue;
      }
      const g = [`${t} class="eq" data-id="${esc(d.id)}">`], box = `x="${n2(-w / 2)}" y="${n2(-h / 2)}" width="${n2(w)}" height="${n2(h)}"`;
      if (d.kind === 'well') {
        // stairs or an open well: its outline, and treads across its length
        const long = Math.max(w, h), alongX = w >= h, steps = Math.max(2, Math.min(16, Math.round(Math.max(d.w, d.h) / 0.28))), gl = [`${t} class="eq infloor" data-id="${esc(d.id)}"><rect ${box}/>`];
        for (let i = 1; i < steps; i++) { const q = -long / 2 + long * i / steps; gl.push(alongX ? line(q, -h / 2, q, h / 2) : line(-w / 2, q, w / 2, q)); }
        L.floor.push(gl.join('') + '</g>'); continue;
      }
      if (d.kind === 'radiant') { L.floor.push(`${t} class="eq infloor" data-id="${esc(d.id)}"><rect ${box}/></g>`); continue; }      // (tubing in the floor: a dashed outline under everything)
      if (d.kind === 'ceilfan') {
        const r = Math.max(w, h) / 2;
        g.push(`<circle r="${n2(r)}" class="above"/>`, line(-r, 0, r, 0), line(0, -r, 0, r));
      } else {
        g.push(`<rect ${box}${look === 'rtu' || look === 'roofexhaust' ? ' class="above"' : ''}/>`);
        if (d.kind === 'register') { g.push(line(-w / 2, -h / 2, w / 2, h / 2)); if (tagOf.get(d.id).prefix !== 'RG') g.push(line(-w / 2, h / 2, w / 2, -h / 2)); }
        else if (d.kind === 'exhaust') g.push(line(-w / 2, h / 2, w / 2, -h / 2));
        else if (def.directional) {
          // which way it blows: a small arrowhead at its front
          const s = Math.min(1.5, 0.6 * w, 0.6 * h);
          if (s >= 0.45) g.push(`<path d="M${n2(w / 2 - 0.15)} 0 L${n2(w / 2 - 0.15 - s)} ${n2(-s / 2)} L${n2(w / 2 - 0.15 - s)} ${n2(s / 2)} Z" class="ink"/>`);
        }
      }
      g.push('</g>');
      L.equipment.push(g.join(''));
    }

    // -- walls: each at its own thickness; an end that meets another wall runs on to that wall's far face, so corners are whole --
    for (const w of scene.walls) {
      const len = S.wallLen(w);
      if (!(len > 1e-6)) continue;
      const ux = (w.x2 - w.x1) / len, uy = (w.y2 - w.y1) / len, half = Math.max(w.t * k / 2, THIN);
      const reach = (px, py) => {
        let ext = 0;
        for (const q of scene.walls) {
          if (q === w) continue;
          const lq = S.wallLen(q);
          if (!(lq > 1e-6) || Math.abs(((q.x2 - q.x1) * ux + (q.y2 - q.y1) * uy) / lq) > 0.95) continue;      // (a wall that carries straight on needs nothing)
          const pr = S.projectOnWall(q, px, py);
          if (pr.d < q.t / 2 + 1e-6) ext = Math.max(ext, q.t / 2);
        }
        return ext * k;
      };
      const a = -reach(w.x1, w.y1), b = len * k + reach(w.x2, w.y2);
      L.walls.push(`<rect transform="translate(${n2(X(w.x1))} ${n2(Y(w.y1))}) rotate(${n2(Math.atan2(uy, ux) * 180 / Math.PI)})" x="${n2(a)}" y="${n2(-half)}" width="${n2(b - a)}" height="${n2(2 * half)}" class="wall" data-id="${esc(w.id)}"/>`);
    }

    // -- windows, doors, vents and openings: the wall cut away, and the usual sign for each --
    let nOpen = 0;
    for (const op of scene.openings) {
      const w = S.wallById(scene, op.wall), len = w ? S.wallLen(w) : 0;
      if (!(len > 1e-6)) continue;
      nOpen++;
      const ux = (w.x2 - w.x1) / len, uy = (w.y2 - w.y1) / len, half = Math.max(w.t * k / 2, THIN), a = (op.pos - op.w / 2) * k, b = (op.pos + op.w / 2) * k, wd = b - a;
      const g = [`<g transform="translate(${n2(X(w.x1))} ${n2(Y(w.y1))}) rotate(${n2(Math.atan2(uy, ux) * 180 / Math.PI)})" class="op ${op.kind}" data-id="${esc(op.id)}">`];
      g.push(`<rect x="${n2(a)}" y="${n2(-half - 0.15)}" width="${n2(wd)}" height="${n2(2 * half + 0.3)}" class="cut"/>`, line(a, -half, a, half), line(b, -half, b, half));
      if (op.kind === 'window') {
        g.push(line(a, -half, b, -half), line(a, half, b, half));
        if (op.glazing === 'single' || half < 0.5) g.push(line(a, 0, b, 0)); else g.push(line(a, -half * 0.3, b, -half * 0.3), line(a, half * 0.3, b, half * 0.3));
      } else if (op.kind === 'door' && !op.dock && op.w <= 1.6) {
        // a door on hinges: the leaf standing open and the arc it swings through, into the room (indoors, for an outside door)
        const mx = w.x1 + ux * op.pos, my = w.y1 + uy * op.pos, off = w.t / 2 + 1.6 * sim.dx;
        const plus = side(mx - uy * off, my + ux * off) >= 0, minus = side(mx + uy * off, my - ux * off) >= 0, s = minus && !plus ? -1 : 1;
        g.push(line(a, s * half, a, s * (half + wd)), `<path d="M${n2(a)} ${n2(s * (half + wd))} A${n2(wd)} ${n2(wd)} 0 0 ${s > 0 ? 0 : 1} ${n2(b)} ${n2(s * half)}" class="swing"/>`);
      } else if (op.kind === 'door') {
        // a wide door (a dock or garage door): it goes up overhead
        g.push(`<rect x="${n2(a)}" y="${n2(-half)}" width="${n2(wd)}" height="${n2(2 * half)}" class="dash"/>`);
      } else if (op.kind === 'vent') {
        g.push(line(a, -half, b, -half), line(a, half, b, half));
        const step = Math.max(0.7, wd / 12);
        for (let x = a + step; x < b - 0.2; x += step) g.push(line(x, -half, x, half));
      } else g.push(line(a, -half, b, -half, ' class="dash"'), line(a, half, b, half, ' class="dash"'));
      g.push('</g>');
      L.openings.push(g.join(''));
    }

    // -- room names, with the floor area the loads are worked out from --
    const rooms = [], nx = sim.nx, cellRoom = (px, py) => side(e.x0 + (px - PAD.l) / k, e.y0 + (py - PAD.t) / k);
    const hard = devBoxes.map((q) => q.b), spots = [];
    for (let oy = -36; oy <= 36; oy += 3) for (let ox = -36; ox <= 36; ox += 3) spots.push([ox, oy]);
    spots.sort((a, b) => a[0] * a[0] + a[1] * a[1] - b[0] * b[0] - b[1] * b[1]);
    (sim.rooms || []).forEach((cells, r) => {
      if (!cells.length) return;
      let px, py;
      const tag = (scene.roomTags || []).find((t) => { const c = sim.cellAt(t.x, t.y); return c >= 0 && sim.roomOf[c] === r; });
      if (tag) { px = X(tag.x); py = Y(tag.y); }
      else {
        let mx = 0, my = 0;
        for (let q = 0; q < cells.length; q++) { mx += cells[q] % nx; my += (cells[q] / nx) | 0; }
        mx /= cells.length; my /= cells.length;
        let best = cells[0], bd = Infinity;
        for (let q = 0; q < cells.length; q++) { const i = cells[q] % nx, j = (cells[q] / nx) | 0, d2 = (i - mx) * (i - mx) + (j - my) * (j - my); if (d2 < bd) { bd = d2; best = cells[q]; } }
        px = X((best % nx + 0.5) * sim.dx); py = Y((((best / nx) | 0) + 0.5) * sim.dx);
      }
      const name = Loads.roomName(scene, sim, r), area = plan ? F.area(cells.length * sim.dx * sim.dx) : '';
      const s1 = 2.9, s2 = 2.3, bw = Math.max(textW(name, s1, true), textW(area, s2)) + 1, bh = area ? s1 + s2 + 1.4 : s1 + 0.8;
      // where it reads best: its own spot, or the nearest one to it that is wholly in the room and clear of the
      // equipment, the ducts and the things standing there; failing that, clear of the equipment; failing that, its own spot
      let at = null;
      const within = (b) => cellRoom(b[0], b[1]) === r && cellRoom(b[2], b[1]) === r && cellRoom(b[0], b[3]) === r && cellRoom(b[2], b[3]) === r;
      for (const strict of [true, false]) {
        for (const [ox, oy] of spots) {
          const b = boxAt(px + ox, py + oy, bw, bh);
          if (cellRoom(px + ox, py + oy) !== r || !inSheet(b) || hits(b) || hits(b, hard)) continue;
          if (strict && (!within(b) || hits(b, soft))) continue;
          at = [px + ox, py + oy]; break;
        }
        if (at) break;
      }
      if (!at) at = [px, py];
      const b = boxAt(at[0], at[1], bw, bh);
      boxes.push(b); rooms.push({ index: r, name, box: b });
      L.names.push(text(name, at[0], at[1] - (area ? s2 / 2 + 0.3 : 0), s1, ' class="name"' + halo) + (area ? text(area, at[0], at[1] + s1 / 2 + 0.4, s2, ' class="area"' + halo) : ''));
    });

    // -- the length of each outside wall, beside it outdoors (between wall centres, as the sizes on the screen are). --
    // (Sizes along the walls between rooms would run through the rooms: they are left to the scale. With no closed room yet, every wall has its size.)
    let nSizes = 0;
    if (scene.walls.length) {
      let cx = 0, cy = 0;
      for (const w of scene.walls) { cx += w.x1 + w.x2; cy += w.y1 + w.y2; }
      cx /= 2 * scene.walls.length; cy /= 2 * scene.walls.length;
      const size = 2.2;
      // which way is outdoors from a wall: +1 or -1 along its left-hand normal, 0 for a wall between rooms or standing free
      const outward = (w, len) => {
        const ux = (w.x2 - w.x1) / len, uy = (w.y2 - w.y1) / len, off = w.t / 2 + 1.6 * sim.dx;
        let plus = 0, minus = 0;
        for (const fr of [0.1, 0.3, 0.5, 0.7, 0.9]) {
          const x = w.x1 + ux * len * fr, y = w.y1 + uy * len * fr, a = side(x - uy * off, y + ux * off), b = side(x + uy * off, y - ux * off);
          if (a === -2 && b >= 0) plus++; else if (b === -2 && a >= 0) minus++;
        }
        return plus >= 2 && plus > minus ? 1 : minus >= 2 ? -1 : 0;
      };
      const outs = scene.walls.map((w) => { const len = S.wallLen(w); return len > 1e-6 ? outward(w, len) : 0; }), any = outs.some((v) => v !== 0);
      for (let wi = 0; wi < scene.walls.length; wi++) {
        const w = scene.walls[wi], len = S.wallLen(w);
        if (len * k < 12 || (any && !outs[wi])) continue;                      // too short on paper to carry a size, or a wall between rooms
        const ux = (w.x2 - w.x1) / len, uy = (w.y2 - w.y1) / len;
        let px = -uy, py = ux;
        if (any ? outs[wi] < 0 : ((w.x1 + w.x2) / 2 - cx) * px + ((w.y1 + w.y2) / 2 - cy) * py < 0) { px = -px; py = -py; }
        const off = Math.max(w.t * k / 2, THIN) + 2.6, ax = X(w.x1) + px * off, ay = Y(w.y1) + py * off, bx = X(w.x2) + px * off, by = Y(w.y2) + py * off;
        const label = F.len(len), tw = textW(label, size) + 0.8, tx = (ax + bx) / 2 + px * (size / 2 + 0.7), ty = (ay + by) / 2 + py * (size / 2 + 0.7);
        const flat = Math.abs(ux) >= Math.abs(uy), b = flat ? boxAt(tx, ty, tw, size + 0.6) : boxAt(tx, ty, size + 0.6, tw);
        if (!inSheet(b) || hits(b) || hits(b, devBoxes.map((q) => q.b)) || boxOnWall(b)) continue;      // (a size inside a room gives way to what is there)
        boxes.push(b); nSizes++;
        let deg = Math.atan2(uy, ux) * 180 / Math.PI;
        if (deg > 89.99) deg -= 180; else if (deg < -90.01) deg += 180;      // (read from the bottom, or from the right-hand side of the sheet)
        const tick = (x, y) => line(x - (ux + px) * 0.75, y - (uy + py) * 0.75, x + (ux + px) * 0.75, y + (uy + py) * 0.75, ' class="tick"');
        L.sizes.push(line(ax, ay, bx, by), tick(ax, ay), tick(bx, by),
          line(X(w.x1) + px * (off - 1.6), Y(w.y1) + py * (off - 1.6), ax + px * 0.9, ay + py * 0.9), line(X(w.x2) + px * (off - 1.6), Y(w.y2) + py * (off - 1.6), bx + px * 0.9, by + py * 0.9),
          `<text transform="translate(${n2(tx)} ${n2(ty)}) rotate(${n2(deg)})" y="${n2(size * 0.35)}" font-size="${size}" class="size"${halo}>${esc(label)}</text>`);
      }
    }

    // -- ducts: at their worked-out size; the return side dashed --
    let nDuct = 0;
    for (const dk of scene.ducts || []) {
      const len = S.ductLen(dk);
      if (!(len > 1e-6)) continue;
      nDuct++;
      const main = ductMain(dk), size = ductSize(dk, main), back = main && main.tree.side === 'R', wd = size * k, deg = Math.atan2(dk.y2 - dk.y1, dk.x2 - dk.x1) * 180 / Math.PI;
      const t = `transform="translate(${n2(X(dk.x1))} ${n2(Y(dk.y1))}) rotate(${n2(deg)})"`, cls = 'duct' + (back ? ' back' : '');
      L.ducts.push(wd >= 0.7 ? `<rect ${t} x="0" y="${n2(-wd / 2)}" width="${n2(len * k)}" height="${n2(wd)}" class="${cls}"/>` : `<line ${t} x1="0" y1="0" x2="${n2(len * k)}" y2="0" class="${cls} thin"/>`);
      if (main && len * k >= 14) {
        const label = F.duct(size), s = 1.9, mx = X((dk.x1 + dk.x2) / 2), my = Y((dk.y1 + dk.y2) / 2), flat = Math.abs(dk.x2 - dk.x1) >= Math.abs(dk.y2 - dk.y1), tw = textW(label, s) + 0.6;
        const b = flat ? boxAt(mx, my, tw, s + 0.4) : boxAt(mx, my, s + 0.4, tw);
        if (!hits(b)) {
          boxes.push(b);
          let d2 = deg; if (d2 > 89.99) d2 -= 180; else if (d2 < -90.01) d2 += 180;
          L.marks.push(`<text transform="translate(${n2(mx)} ${n2(my)}) rotate(${n2(d2)})" y="${n2(s * 0.35)}" font-size="${s}" class="ductsize"${halo}>${esc(label)}</text>`);
        }
      }
    }

    // -- the tags: on the thing where it is big enough on paper, or beside it with a line to it --
    const tags = [], ts = 2.3;
    for (const q of list) {
      const d = q.d, own = devBoxes.find((v) => v.id === d.id).b, cx = X(d.x), cy = Y(d.y), bw = own[2] - own[0], bh = own[3] - own[1];
      const tw = textW(q.tag, ts, true) + 1.4, th = ts + 1.1, others = devBoxes.filter((v) => v.id !== d.id).map((v) => v.b);
      const cands = [];
      if (bw >= tw + 0.8 && bh >= th + 0.8 && d.kind !== 'register' && d.kind !== 'ceilfan') cands.push([cx, cy, true]);
      for (const far of [1, 4.5, 9]) for (const [ox, oy] of [[1, 0], [0, -1], [0, 1], [-1, 0], [1, -1], [1, 1], [-1, -1], [-1, 1]]) cands.push([cx + ox * (bw / 2 + far + tw / 2), cy + oy * (bh / 2 + far + th / 2), false]);
      let at = null;
      for (const c of cands) {
        const b = boxAt(c[0], c[1], tw, th);
        if (!inSheet(b) || hits(b) || hits(b, others) || (!c[2] && (hits(b, [own]) || boxOnWall(b)))) continue;
        at = c; break;
      }
      if (!at) at = cands.find((c) => inSheet(boxAt(c[0], c[1], tw, th))) || cands[0];
      const b = boxAt(at[0], at[1], tw, th);
      boxes.push(b); tags.push({ id: d.id, tag: q.tag, box: b, on: !!at[2] });
      L.tags.push((at[2] ? '' : line(cx, cy, at[0], at[1], ' class="lead"')) + `<rect x="${n2(b[0])}" y="${n2(b[1])}" width="${n2(tw)}" height="${n2(th)}" rx="0.6" class="tagbox"/>` + text(q.tag, at[0], at[1], ts, ' class="tag"'));
    }

    // -- north, and the scale bar --
    if (plan) {
      const x = W - 6.5, y = 7;
      L.marks.push(`<g class="north"><circle cx="${n2(x)}" cy="${n2(y)}" r="3.6"/><path d="M${n2(x)} ${n2(y - 3.2)} L${n2(x + 1.5)} ${n2(y + 2.2)} L${n2(x)} ${n2(y + 1.2)} L${n2(x - 1.5)} ${n2(y + 2.2)} Z" class="ink"/></g>` + text('N', x, y - 5.2, 2.3, ' class="tag"'));
    }
    const nice = us ? [2, 4, 8, 10, 16, 20, 40, 50, 80, 100, 200, 400].map((v) => v * 0.3048) : [1, 2, 4, 10, 20, 40, 100, 200];      // (lengths whose half is a round number too)
    let bar = nice[0];
    for (const v of nice) if (v * k <= 45) bar = v;
    {
      const x = PAD.l, y = Hh - 6.5, w = bar * k, hgt = 1.3, word = (m) => (us ? Math.round(m / 0.3048) + '′' : +m.toFixed(1) + ' m');
      L.marks.push(`<g class="bar" data-m="${n2(bar)}"><rect x="${n2(x)}" y="${n2(y)}" width="${n2(w)}" height="${hgt}" class="hollow"/><rect x="${n2(x)}" y="${n2(y)}" width="${n2(w / 2)}" height="${hgt}" class="ink"/></g>`
        + text('0', x, y + hgt + 1.9, 2.1, ' class="size"') + text(word(bar / 2), x + w / 2, y + hgt + 1.9, 2.1, ' class="size"') + text(word(bar), x + w, y + hgt + 1.9, 2.1, ' class="size"')
        + text(f.scale.label, x + w + 7, y + hgt / 2, 2.4, ' class="scale"'));
    }

    const style = `<style>.rp-svg{font-family:${FONT}}.rp-svg text{fill:${INK};text-anchor:middle}.rp-svg text.scale{text-anchor:start}.rp-svg line,.rp-svg path,.rp-svg rect,.rp-svg circle{fill:none;stroke:${INK};stroke-width:${THIN}}`
      + '.rp-svg .wall{fill:#3b3b3b;stroke:none}.rp-svg .cut{fill:#fff;stroke:none}.rp-svg .ink{fill:#111;stroke:none}.rp-svg .dash{stroke-dasharray:1 0.7}.rp-svg .swing{stroke-width:0.13}'
      + '.rp-svg .gain *,.rp-svg circle.gain{stroke:#8c8c8c;stroke-width:0.13}.rp-svg .eq rect,.rp-svg .eq circle{fill:#fff;stroke-width:0.25}.rp-svg .eq .above{fill:none;stroke-dasharray:1.2 0.7}.rp-svg .infloor rect{fill:none;stroke-dasharray:0.5 0.8}'
      + '.rp-svg .duct{fill:#ececec;stroke:#444;stroke-width:0.15}.rp-svg .duct.thin{stroke-width:0.3}.rp-svg .duct.back{stroke-dasharray:1.6 0.8}.rp-svg .tick{stroke-width:0.3}.rp-svg .lead{stroke-width:0.13;stroke:#444}'
      + '.rp-svg .tagbox{fill:#fff;stroke-width:0.2}.rp-svg .tag,.rp-svg .name{font-weight:700}.rp-svg .area,.rp-svg .ductsize{fill:#333}.rp-svg .north circle{stroke-width:0.2}.rp-svg .hollow{fill:#fff;stroke-width:0.2}</style>';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="rp-svg" width="${n2(W)}mm" height="${n2(Hh)}mm" viewBox="0 0 ${n2(W)} ${n2(Hh)}" role="img" aria-label="${esc((plan ? 'Floor plan' : 'Side view') + ', ' + f.scale.label)}">`
      + style + L.floor.join('') + L.gains.join('') + L.walls.join('') + L.openings.join('') + L.ducts.join('') + L.equipment.join('') + L.sizes.join('') + L.marks.join('') + L.names.join('') + L.tags.join('') + '</svg>';
    return { svg, w: W, h: Hh, k, bar, scale: f.scale, fit: f, tags, rooms, sizes: nSizes, counts: { walls: L.walls.length, openings: nOpen, equipment: list.length, gains: nGain, ducts: nDuct } };
  }

  return { SHEETS, SCALES, MARGIN, HEAD, PAD, sheetBox, formats, isGain, isEquipment, roomAt, tagged, equipment, gains, constructions, extent, fit, drawing };
});

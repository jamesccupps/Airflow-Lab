// Airflow Lab, two versions side by side: a layout that was kept, set against the layout as it is now.
// No DOM: runs in the browser and in Node.
//
//   - A version's figures (`figures`, `sheet`): the loads report's two design days, part by part, what the heating
//     and cooling in the layout can give, and the year's energy and cost when a year of weather is held for it.
//     Each version is worked out with its own design days, prices and weather, so "here or there" compares too.
//   - The two set against each other (`rows`, `change`, `verdict`): each figure in both, the difference and the
//     difference in percent of the kept one; the money saved in a year and the years it takes to pay back what the
//     change costs (cost / saving a year: simple payback, no interest and no change in prices).
//   - What is different between the two layouts, in plain words (`differences`): walls and their make-up, windows
//     and glass, ceiling, floor, leaks, equipment and its settings, the design days and the place.
//   - A kept version as it is stored (`cleanKept`): its name, the name given to the layout it is set against, when
//     it was kept, the layout, its year of weather and what the change costs.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./scene.js') : root.AirScene, node ? require('./loads.js') : root.AirLoads, node ? require('./season.js') : root.AirSeason);
  if (node) module.exports = api; else root.AirCompare = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (S, Loads, Season) {
  'use strict';

  // --- one version's figures ---------------------------------------------------------------------------------
  // rep: Loads.report of the layout; year: Season.season of it, or null when no year of weather counts for it.
  // Power in W, energy in kWh, gas in therms, money in dollars, as those two give them.
  function sheet(rep, year) {
    const H = rep.heat, C = rep.cool, D = rep.design;
    const out = {
      place: D.place || '', area: rep.area, rooms: rep.rooms.length,
      days: { heat: Object.assign({}, D.heat), cool: Object.assign({}, D.cool) }, price: D.price, gasPrice: D.gasPrice,
      heat: { walls: H.walls, windows: H.windows, doors: H.doors, ceiling: H.ceiling, floor: H.floor, leaks: H.leaks, vent: H.vent, total: H.total, can: rep.canHeat },
      cool: {
        shell: C.walls + C.windows + C.doors + C.ceiling + C.floor, air: C.leaks + C.vent, sun: C.sunGlass + C.sunWalls, inside: C.people + (C.lights || 0) + C.equipment,
        sensible: C.total, latent: C.latent, total: C.total + C.latent, can: rep.canCool,
      },
      year: null,
    };
    if (year) {
      const Y = year;
      out.year = {
        place: Y.place, hours: Y.hours, heatNeed: Y.heat.need, coolNeed: Y.cool.need + Y.cool.needWet, elecHeat: Y.heat.elec, elecCool: Y.cool.elec, elec: Y.heat.elec + Y.cool.elec,
        therms: Y.heat.therms, cost: Y.cost.both, costHeat: Y.cost.heat, costCool: Y.cost.cool, shortHeat: Y.heat.short, shortCool: Y.cool.short,
      };
    }
    return out;
  }
  // The same, from a layout and the solver object made for it (S.createSim). wx: its year of weather, or null.
  function figures(scene, sim, wx, opts) {
    const D = Loads.cleanDesign(scene.design), rep = Loads.report(scene, sim, D);
    const year = wx && scene.mode === 'plan' && sim.rooms.length ? Season.season(scene, sim, D, wx, opts || {}) : null;
    return sheet(rep, year);
  }

  // --- the two set against each other ------------------------------------------------------------------------
  // b against a: the difference, and it in percent of a (null where a is nothing).
  function change(a, b) {
    const diff = b - a;
    return { a, b, diff, pct: Math.abs(a) > 1e-9 ? 100 * diff / Math.abs(a) : null };
  }
  // Every figure of the two, in the order the page shows them. kind says what the number is: 'power' (W),
  // 'energy' (kWh of heat), 'kwh' (electricity), 'therms', 'money', 'hours'. `all` marks a sum of the rows above it;
  // `have` marks what the equipment can give (more is better there; everywhere else less is).
  function rows(A, B) {
    const row = (label, kind, a, b, more) => Object.assign({ label, kind }, change(a, b), more || {});
    const out = [];
    {
      const a = A.heat, b = B.heat;
      out.push({
        key: 'heat', title: 'Winter design day: what the building loses', rows: [
          row('Walls', 'power', a.walls, b.walls), row('Windows', 'power', a.windows, b.windows), row('Doors', 'power', a.doors, b.doors), row('Ceiling', 'power', a.ceiling, b.ceiling),
          row('Floor', 'power', a.floor, b.floor), row('Air leaks', 'power', a.leaks, b.leaks), row('Ventilation air', 'power', a.vent, b.vent),
          row('Loss in all', 'power', a.total, b.total, { all: true }), row('The heating in the layout can give', 'power', a.can, b.can, { have: true }),
        ],
      });
    }
    {
      const a = A.cool, b = B.cool;
      out.push({
        key: 'cool', title: 'Summer design day: what the building gains', rows: [
          row('Through walls, windows, doors, ceiling and floor', 'power', a.shell, b.shell), row('Air leaks and ventilation air', 'power', a.air, b.air), row('Sun', 'power', a.sun, b.sun),
          row('People, lights and equipment', 'power', a.inside, b.inside), row('Moisture to take out', 'power', a.latent, b.latent),
          row('Gain in all', 'power', a.total, b.total, { all: true }), row('The cooling in the layout can give', 'power', a.can, b.can, { have: true }),
        ],
      });
    }
    if (A.year && B.year) {
      const a = A.year, b = B.year, list = [
        row('Heating needed', 'energy', a.heatNeed, b.heatNeed), row('Cooling needed', 'energy', a.coolNeed, b.coolNeed),
        row('Electricity for heating', 'kwh', a.elecHeat, b.elecHeat), row('Electricity for cooling', 'kwh', a.elecCool, b.elecCool),
      ];
      if (a.therms > 0.5 || b.therms > 0.5) list.push(row('Gas burned', 'therms', a.therms, b.therms));
      list.push(row('Cost of heating and cooling', 'money', a.cost, b.cost, { all: true }));
      if (a.shortHeat >= 0.5 || b.shortHeat >= 0.5) list.push(row('Hours the heating falls short', 'hours', a.shortHeat, b.shortHeat));
      if (a.shortCool >= 0.5 || b.shortCool >= 0.5) list.push(row('Hours the cooling falls short', 'hours', a.shortCool, b.shortCool));
      out.push({ key: 'year', title: 'A year of weather', rows: list });
    }
    return out;
  }
  // What it comes to. cost: what the change costs, dollars (0 or nothing: no payback worked out).
  //   year: null unless both versions have a year; saving is dollars a year less with b (negative: b costs more).
  //   payback: years, cost / saving, when there is a cost and a saving.
  //   fair: false when the two were worked out for different weather or prices, with why in `unlike`.
  function verdict(A, B, cost) {
    const unlike = [], same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
    if (A.place !== B.place) unlike.push('place');
    else if (!same(A.days, B.days)) unlike.push('days');
    if (A.price !== B.price || A.gasPrice !== B.gasPrice) unlike.push('prices');
    const out = { heat: change(A.heat.total, B.heat.total), cool: change(A.cool.total, B.cool.total), year: null, payback: null, cost: cost > 0 ? cost : 0, unlike, fair: unlike.length === 0 };
    if (A.year && B.year) {
      const saving = A.year.cost - B.year.cost;
      out.year = { saving, elec: change(A.year.elec, B.year.elec), therms: change(A.year.therms, B.year.therms), cost: change(A.year.cost, B.year.cost) };
      if (out.cost > 0 && saving > 1e-9) out.payback = out.cost / saving;
    } else out.year = null;
    out.lacks = A.year && !B.year ? 'b' : !A.year && B.year ? 'a' : !A.year && !B.year ? 'both' : '';
    return out;
  }

  // --- what is different between two layouts ------------------------------------------------------------------
  // The lines are for people: "6 walls: 2x4 studs, R-13 batts -> 2x6 studs, R-19 batts". a is the kept layout,
  // b the layout now. opts.fmt gives the numbers their units (temp, heat, flow, len, wind, money); without it they
  // are written in SI. Only what the loads and the year's sums go by is spelled out; the rest is counted.
  const SI = {
    temp: (c) => +c.toFixed(1) + ' °C', heat: (w) => Math.round(w) + ' W', flow: (q) => +q.toFixed(3) + ' m³/s', len: (m) => +m.toFixed(2) + ' m', wind: (v) => +v.toFixed(1) + ' m/s',
    money: (v) => '$' + v.toFixed(2), rvalue: (r) => 'R ' + r.toFixed(2) + ' m²K/W', uvalue: (u) => u.toFixed(2) + ' W/m²K',
  };
  const ARROW = ' → ';
  const near = (x, y) => Math.abs(x - y) < 1e-6 * Math.max(1, Math.abs(x), Math.abs(y));
  const count = (n, one, many) => (n === 1 ? '1 ' + one : n + ' ' + many);
  // "x -> y", or nothing where the two read the same in the units they are written in
  const pair = (x, y, write) => { const p = write(x), q = write(y); return p === q ? '' : p + ARROW + q; };
  const label = (table, key) => (table[key] && table[key].label) || String(key);
  // the settings of a piece of equipment worth naming, and how to write each
  const FIELD = {
    capacity: ['size', 'heat'], power: ['heat', 'heat'], flow: ['air', 'flowAbs'], setpoint: ['setting', 'temp'], temp: ['its air', 'temp'], oa: ['outdoor air', 'pct'], qmax: ['air, at most', 'flowAbs'],
    reheat: ['reheat', 'heat'], sat: ['supply air', 'temp'], coolTo: ['cools to', 'temp'], heatTo: ['heats to', 'temp'],
  };
  const WORD = { on: 'switched on or off', sheet: 'its data sheet', fuel: 'its fuel', heatBy: 'what it heats with', econ: 'its economizer', dcv: 'outdoor air by CO₂', mode: 'heating or cooling', run: 'how it runs', tstat: 'its thermostat', back: 'where its air goes', sash: 'its sash', stops: 'the share it stops', catch: 'the share it catches', qmin: 'its least air', fan: 'its fan', thru: 'its air' };
  const PLACE = new Set(['x', 'y', 'angle', 'z', 'w', 'h']);
  function differences(a, b, opts) {
    const fmt = Object.assign({}, SI, (opts && opts.fmt) || {}), lines = [], us = !!(opts && opts.us);
    const add = (what, text) => lines.push({ what, text });
    // on the same grid, so the same place has the same numbers (switching units moves a layout cell for cell)
    if (S.gridOf(a) !== S.gridOf(b)) { a = JSON.parse(JSON.stringify(a)); S.convertGrid(a, S.gridOf(b)); }
    {
      // several storeys: what the building's settings differ in once, then each storey's plan under its name
      const na = S.storeyCount(a), nb = S.storeyCount(b);
      if (na > 1 || nb > 1) {
        const one = (s, k) => { const p = Object.assign({}, s, k < 0 ? { walls: [], openings: [], devices: [], ducts: [], roomTags: [], depth: 2.5 } : S.storeyPlan(s, k)); delete p.storeys; delete p.storey; return p; };
        const all = differences(one(a, -1), one(b, -1), opts), seen = new Set(all.map((l) => l.text));
        if (na !== nb) all.unshift({ what: 'storeys', text: 'Storeys: ' + na + ARROW + nb });
        {
          // a basement: whether the lowest storey is one, how far its walls stand out of the ground, what is under its slab
          // (and its walls that have their own: the walk-out sides, and the others by their length and height)
          const own = (sc, B) => { const ws = (S.storeyPlan(sc, 0).walls || []).filter((w) => w.out >= 0), walk = ws.filter((w) => S.isWalkout(B, w)), rest = ws.filter((w) => !S.isWalkout(B, w));
            return (walk.length ? ', ' + (walk.length === 1 ? 'a walk-out side ' : walk.length + ' walk-out sides, ') + fmt.len(walk.reduce((s, w) => s + S.wallLen(w), 0)) + ' long' : '') + rest.map((w) => ', a wall ' + fmt.len(S.wallOut(B, w)) + ' out').join(''); };
          const Ba = S.basementOf(a), Bb = S.basementOf(b), say = (B, sc) => (B ? 'walls ' + (B.out > 0 ? fmt.len(B.out) : 'no way') + ' out of the ground, ' + (B.floorR > 0 ? fmt.rvalue(B.floorR) + ' under the slab' : 'a bare slab') + own(sc, B) : 'none');
          if (say(Ba, a) !== say(Bb, b)) all.push({ what: 'basement', text: 'Basement: ' + say(Ba, a) + ARROW + say(Bb, b) });
        }
        for (let k = 0; k < Math.min(na, nb); k++) for (const l of differences(one(a, k), one(b, k), opts)) if (!seen.has(l.text)) all.push({ what: l.what, text: S.storeyName(b, k) + ': ' + l.text.charAt(0).toLowerCase() + l.text.slice(1) });
        return all;
      }
    }
    const byId = (list) => new Map((list || []).map((x) => [x.id, x]));
    // the place and the design days
    const Da = Loads.cleanDesign(a.design), Db = Loads.cleanDesign(b.design);
    if (Da.place !== Db.place) add('place', 'The place: ' + (Da.place || 'design days set by hand') + ARROW + (Db.place || 'design days set by hand'));
    {
      const h = [], c = [];
      const say = (list, x, y, write, before, after) => { const t = pair(x, y, write); if (t) list.push(before + t + after); };
      const pctOf = (v) => Math.round(v) + '%';
      say(h, Da.heat.tout, Db.heat.tout, fmt.temp, '', ' outdoors'); say(h, Da.heat.tin, Db.heat.tin, fmt.temp, '', ' indoors'); say(h, Da.heat.wind, Db.heat.wind, fmt.wind, 'wind ', '');
      if (h.length) add('days', 'Winter design day: ' + h.join(', '));
      say(c, Da.cool.tout, Db.cool.tout, fmt.temp, '', ' outdoors'); say(c, Da.cool.tin, Db.cool.tin, fmt.temp, '', ' indoors');
      say(c, Da.cool.rhOut, Db.cool.rhOut, pctOf, 'outdoor humidity ', ''); say(c, Da.cool.rhIn, Db.cool.rhIn, pctOf, 'indoor humidity ', '');
      if (!near(Da.cool.sun, Db.cool.sun) || Da.cool.sunFrom !== Db.cool.sunFrom || !near(Da.cool.sunHeight, Db.cool.sunHeight) || !near(Da.cool.wind, Db.cool.wind)) c.push('its sun or wind');
      if (c.length) add('days', 'Summer design day: ' + c.join(', '));
      else if (!h.length && JSON.stringify([Da.heat, Da.cool]) !== JSON.stringify([Db.heat, Db.cool])) add('days', 'The design days, by a little');
    }
    if (JSON.stringify(Da.vent) !== JSON.stringify(Db.vent)) add('vent', 'Ventilation air: ' + (Da.vent.kind !== Db.vent.kind ? label(Loads.VENT, Da.vent.kind) + ARROW + label(Loads.VENT, Db.vent.kind) : 'how much, or how it is brought in'));
    if (!near(Da.price, Db.price)) add('price', 'Electricity: ' + fmt.money(Da.price) + ARROW + fmt.money(Db.price) + ' a kWh');
    if (!near(Da.gasPrice, Db.gasPrice)) add('price', 'Gas: ' + fmt.money(Da.gasPrice) + ARROW + fmt.money(Db.gasPrice) + ' a therm');
    if (Da.mild !== Db.mild) add('mild', 'On a mild day: ' + (Db.mild === 'open' ? 'the windows are now opened' : 'everything now stays shut'));
    // people, lights and plugs by the floor area, and the hours the building is occupied
    {
      const ua = Da.use, ub = Db.use, gains = (u) => JSON.stringify([u.kind, u.people, u.lights, u.plugs, u.kind === 'drawn' ? '' : u.drawn]), hours = (u) => JSON.stringify(u.hours === 'set' ? [u.hours, u.from, u.to, u.days] : [u.hours]);
      if (ua.kind !== ub.kind) add('use', 'People, lights and plugs: ' + label(Loads.USE, ua.kind) + ARROW + label(Loads.USE, ub.kind));
      else if (gains(ua) !== gains(ub)) add('use', 'People, lights and plugs by the floor area: the figures');
      if (hours(ua) !== hours(ub)) add('use', 'Occupied: ' + label(Loads.HOURS, ua.hours) + ARROW + label(Loads.HOURS, ub.hours));
      const quiet = (u) => (u.hours === 'always' ? '' : JSON.stringify([u.idle, u.back, u.back ? u.backHeat : 0, u.back ? u.backCool : 0, u.air]));
      if (hours(ua) === hours(ub) && quiet(ua) !== quiet(ub)) add('use', ua.back !== ub.back ? (ub.back ? 'The temperatures are now set back while it is empty' : 'The temperatures are no longer set back while it is empty') : 'What runs while it is empty: lights and plugs, the setback or the ventilation air');
    }
    // the rooms with a use of their own: by the room's name where it has one
    {
      const uses = (s) => (s.roomTags || []).filter((t) => t.use && Loads.USE[t.use.kind]).map((t) => ({ name: t.name || '', kind: t.use.kind, key: JSON.stringify([t.use.kind, t.use.people, t.use.lights, t.use.plugs]) }));
      const A = uses(a), B = uses(b), named = (l) => new Map(l.filter((x) => x.name).map((x) => [x.name, x])), na = named(A), nb = named(B);
      const what = (x) => (x ? label(Loads.USE, x.kind) : 'as the building');
      for (const name of new Set([...na.keys(), ...nb.keys()])) {
        const x = na.get(name), y = nb.get(name);
        if ((x && x.key) === (y && y.key)) continue;
        add('use', name + ', used as: ' + (x && y && x.kind === y.kind ? what(y) + ', with other figures' : what(x) + ARROW + what(y)));
      }
      const bare = (l) => l.filter((x) => !x.name).map((x) => x.key).sort().join(';');
      if (bare(A) !== bare(B)) add('use', 'What a room without a name is used as');
    }
    // the rooms with a ceiling or a floor of their own: by the room's name where it has one
    {
      const ceil = (t) => (!S.CEILINGS[t.ceiling] ? '' : S.ceilingText(t, fmt.rvalue, us)), floor = (t) => (S.FLOORS[t.floor] ? S.floorText(t, fmt.rvalue) : '');
      const own = (s) => (s.roomTags || []).filter((t) => t.ceiling || t.floor || t.height > 0).map((t) => ({ name: t.name || '', ceil: ceil(t), floor: floor(t), high: t.height > 0 ? fmt.len(t.height) : '' }));
      const A = own(a), B = own(b), named = (l) => new Map(l.filter((x) => x.name).map((x) => [x.name, x])), na = named(A), nb = named(B), none = { ceil: '', floor: '', high: '' }, said = (v) => v || 'as the building';
      for (const name of new Set([...na.keys(), ...nb.keys()])) {
        const x = na.get(name) || none, y = nb.get(name) || none;
        if (x.ceil !== y.ceil) add('env', name + ', ceiling: ' + said(x.ceil) + ARROW + said(y.ceil));
        if (x.floor !== y.floor) add('env', name + ', under the floor: ' + said(x.floor) + ARROW + said(y.floor));
        if (x.high !== y.high) add('env', name + ', ceiling height: ' + said(x.high) + ARROW + said(y.high));
      }
      const bare = (l) => l.filter((x) => !x.name).map((x) => x.ceil + '/' + x.floor).sort().join(';');
      if (bare(A) !== bare(B)) add('env', 'The ceiling or the floor of a room without a name');
      const bareHigh = (l) => l.filter((x) => !x.name).map((x) => x.high).sort().join(';');
      if (bareHigh(A) !== bareHigh(B)) add('env', 'The ceiling height of a room without a name');
    }
    // the settings that are not drawn
    const ea = a.env || {}, eb = b.env || {};
    for (const [key, name, table] of [['ceiling', 'Ceiling', S.CEILINGS], ['leak', 'Air leaks', S.LEAKS], ['floor', 'Under the floor', S.FLOORS], ['ground', 'The ground under it', S.GROUNDS], ['mass', 'What is in the rooms', S.MASS]]) {
      const lab = (e) => (key === 'ceiling' && S.CEILINGS[e.ceiling] ? S.ceilingText(e, fmt.rvalue, us) : key === 'floor' && S.FLOORS[e.floor] ? S.floorText(e, fmt.rvalue) : label(table, e[key]));
      // (the same kind on both sides with other layers, or another R-value typed for the floor, is a change too)
      if (ea[key] !== eb[key] || ((key === 'ceiling' && ea.ceiling === 'layers') || key === 'floor') && lab(ea) !== lab(eb)) add('env', name + ': ' + lab(ea) + ARROW + lab(eb));
    }
    {
      // a crawl space of its own: its height, how far the floor over it stands above the ground, its walls and its vents
      const Ka = S.crawlOf(a), Kb = S.crawlOf(b), sayK = (K) => (K ? 'a space of its own, ' + fmt.len(K.height) + ' high, the floor ' + (K.out > 0 ? fmt.len(K.out) : 'no way') + ' above the ground, ' + (K.wallR > 0 ? fmt.rvalue(K.wallR) + ' on its walls' : 'bare walls') + ', ' + S.CRAWL_VENTS[K.vents].short : 'by the simple rule');
      if (sayK(Ka) !== sayK(Kb)) add('env', 'Crawl space: ' + sayK(Ka) + ARROW + sayK(Kb));
    }
    if (ea.ceiling === 'set' && eb.ceiling === 'set' && pair(S.ceilingRsi(ea), S.ceilingRsi(eb), fmt.rvalue)) add('env', 'Ceiling, R-value: ' + pair(S.ceilingRsi(ea), S.ceilingRsi(eb), fmt.rvalue));
    if (!near(a.depth, b.depth)) add('env', 'Ceiling height: ' + fmt.len(a.depth) + ARROW + fmt.len(b.depth));
    if (a.mode !== b.mode || !near(S.sceneW(a), S.sceneW(b)) || !near(S.sceneH(a), S.sceneH(b)) || !near(a.dx, b.dx)) add('field', 'The field the layout is drawn on');
    if (JSON.stringify(a.roof || null) !== JSON.stringify(b.roof || null)) add('roof', 'The roof');
    // walls
    {
      const A = byId(a.walls), B = byId(b.walls), mats = new Map(), rs = new Map(), layers = new Map();
      let added = 0, gone = 0, moved = 0;
      for (const [id, w] of B) {
        const o = A.get(id);
        if (!o) { added++; continue; }
        // (a wall built up from layers on either side says what its layers come to: its look follows its layers)
        const lay = o.layers || w.layers;
        if (o.mat !== w.mat && !lay) { const k = o.mat + '|' + w.mat; mats.set(k, (mats.get(k) || 0) + 1); }
        if (lay && JSON.stringify(o.layers || null) !== JSON.stringify(w.layers || null)) { const say = (x) => (x.layers ? 'layers of ' : '') + fmt.rvalue(S.wallR(x)), k = say(o) + ARROW + say(w); layers.set(k, (layers.get(k) || 0) + 1); }
        // an R-value typed, changed or taken back (a wall built another way says so above, unless its R-value was typed)
        if (!lay && (o.r > 0 || w.r > 0) && !near(S.wallR(o), S.wallR(w))) { const k = pair(S.wallR(o), S.wallR(w), fmt.rvalue); if (k) rs.set(k, (rs.get(k) || 0) + 1); }
        if (!(near(o.x1, w.x1) && near(o.y1, w.y1) && near(o.x2, w.x2) && near(o.y2, w.y2) && near(o.t, w.t))) moved++;
      }
      for (const id of A.keys()) if (!B.has(id)) gone++;
      for (const [k, n] of mats) { const [from, to] = k.split('|'); add('walls', count(n, 'wall', 'walls') + ': ' + label(S.MATERIALS, from) + ARROW + label(S.MATERIALS, to)); }
      for (const [k, n] of rs) add('walls', count(n, 'wall', 'walls') + ', R-value: ' + k);
      for (const [k, n] of layers) add('walls', count(n, 'wall', 'walls') + ', built up another way: ' + k);
      if (moved) add('walls', count(moved, 'wall', 'walls') + ' moved or made thicker or thinner');
      if (added) add('walls', count(added, 'wall', 'walls') + ' added');
      if (gone) add('walls', count(gone, 'wall', 'walls') + ' taken out');
    }
    // windows, doors and other openings
    {
      const A = byId(a.openings), B = byId(b.openings), glass = new Map(), labels = new Map(), doors = new Map(), names = (list) => { const m = new Map(); for (const o of list) { const n = S.openingLabel(o).toLowerCase(); m.set(n, (m.get(n) || 0) + 1); } return [...m].map(([n, c]) => (c === 1 ? 'a ' + n : c + ' ' + n + 's')).join(', '); };
      const added = [], gone = [];
      let sized = 0, kind = 0;
      for (const [id, o] of B) {
        const p = A.get(id);
        if (!p) { added.push(o); continue; }
        if (p.kind !== o.kind || !!p.dock !== !!o.dock) { kind++; continue; }
        if (o.kind === 'window' && p.glazing !== o.glazing) { const k = p.glazing + '|' + o.glazing; glass.set(k, (glass.get(k) || 0) + 1); }
        if (o.kind === 'door' && S.doorOf(p) !== S.doorOf(o)) { const k = (o.dock ? 'dock door' : 'door') + '|' + S.doorOf(p).label.toLowerCase() + ARROW + S.doorOf(o).label.toLowerCase(); doors.set(k, (doors.get(k) || 0) + 1); }
        // the figures of its label, typed, changed or taken back
        if (o.kind === 'window' && (p.u > 0 || o.u > 0 || p.shgc > 0 || o.shgc > 0)) {
          const x = S.glassOf(p), y = S.glassOf(o), u = pair(S.labelU(x.c), S.labelU(y.c), fmt.uvalue), g = pair(x.sun, y.sun, (v) => v.toFixed(2));
          const k = [u ? 'U-factor ' + u : '', g ? 'solar heat gain ' + g : ''].filter(Boolean).join(', ');
          if (k) labels.set(k, (labels.get(k) || 0) + 1);
        }
        if (!(near(p.w, o.w) && near(p.pos, o.pos) && p.wall === o.wall && near(p.z0 == null ? -1 : p.z0, o.z0 == null ? -1 : o.z0) && near(p.z1 == null ? -1 : p.z1, o.z1 == null ? -1 : o.z1))) sized++;
      }
      for (const [id, o] of A) if (!B.has(id)) gone.push(o);
      for (const [k, n] of glass) { const [from, to] = k.split('|'); add('openings', count(n, 'window', 'windows') + ': ' + label(S.GLAZING, from).toLowerCase() + ARROW + label(S.GLAZING, to).toLowerCase()); }
      for (const [k, n] of labels) add('openings', count(n, 'window', 'windows') + ', ' + k);
      for (const [k, n] of doors) { const [what, how] = k.split('|'); add('openings', count(n, what, what + 's') + ': ' + how); }
      if (kind) add('openings', count(kind, 'opening', 'openings') + ' changed to another kind');
      if (sized) add('openings', count(sized, 'window or door', 'windows or doors') + ' moved or resized');
      if (added.length) add('openings', 'Added: ' + names(added));
      if (gone.length) add('openings', 'Taken out: ' + names(gone));
    }
    // equipment
    {
      const A = byId(a.devices), B = byId(b.devices), name = (d) => S.defOf(d).label, list = (ds) => { const m = new Map(); for (const d of ds) m.set(name(d), (m.get(name(d)) || 0) + 1); return [...m].map(([n, c]) => (c === 1 ? n : c + ' × ' + n)).join(', '); };
      const added = [], gone = [];
      let moved = 0;
      const write = (how, v) => (how === 'heat' ? fmt.heat(v) : how === 'temp' ? fmt.temp(v) : how === 'flowAbs' ? fmt.flow(Math.abs(v)) : how === 'pct' ? Math.round(v) + '%' : String(v));
      for (const [id, d] of B) {
        const o = A.get(id);
        if (!o) { added.push(d); continue; }
        if (S.lookOf(o) !== S.lookOf(d)) { gone.push(o); added.push(d); continue; }
        const said = [], keys = new Set(Object.keys(o).concat(Object.keys(d)));
        let other = false, shifted = false;
        for (const k of keys) {
          if (k === 'id' || k === 'kind' || k === 'as') continue;
          const x = o[k], y = d[k];
          if (JSON.stringify(x === undefined ? null : x) === JSON.stringify(y === undefined ? null : y)) continue;
          if (typeof x === 'number' && typeof y === 'number' && near(x, y)) continue;
          if (PLACE.has(k)) { shifted = true; continue; }
          if (FIELD[k] && typeof x === 'number' && typeof y === 'number') { const t = pair(x, y, (v) => write(FIELD[k][1], v)); if (t) said.push(FIELD[k][0] + ' ' + t); else other = true; }
          else if (WORD[k]) said.push(WORD[k]);
          else other = true;
        }
        if (shifted && !said.length && !other) moved++;
        if (said.length || other) add('devices', name(d) + ': ' + said.concat(other ? [said.length ? 'other settings' : 'its settings'] : []).join(', '));
      }
      for (const [id, d] of A) if (!B.has(id)) gone.push(d);
      if (added.length) add('devices', 'Added: ' + list(added));
      if (gone.length) add('devices', 'Taken out: ' + list(gone));
      if (moved) add('devices', count(moved, 'thing', 'things') + ' moved, turned or resized');
    }
    if (JSON.stringify(a.ducts || []) !== JSON.stringify(b.ducts || [])) {
      const A = byId(a.ducts), B = byId(b.ducts);
      let same = A.size === B.size;
      if (same) for (const [id, d] of B) { const o = A.get(id); if (!o || Object.keys(d).some((k) => (typeof d[k] === 'number' && typeof o[k] === 'number' ? !near(d[k], o[k]) : JSON.stringify(d[k]) !== JSON.stringify(o[k])))) { same = false; break; } }
      if (!same) add('ducts', 'The ducts');
    }
    return lines;
  }

  // --- a kept version, as it is stored -------------------------------------------------------------------------
  // Anything that is not one comes back as null. The layout inside is taken as it is (S.normalize it before use).
  function cleanKept(k) {
    if (!k || typeof k !== 'object' || !k.scene || typeof k.scene !== 'object' || !Array.isArray(k.scene.walls)) return null;
    const cost = +k.cost;
    return {
      name: typeof k.name === 'string' ? k.name.trim().slice(0, 60) : '',      // (the name it was given, if any)
      now: typeof k.now === 'string' ? k.now.trim().slice(0, 60) : '',        // (and the name given to the layout it is set against)
      at: Number.isFinite(+k.at) ? +k.at : 0,
      scene: k.scene,
      year: k.year && typeof k.year === 'object' ? k.year : null,
      cost: Number.isFinite(cost) && cost > 0 ? Math.min(cost, 1e9) : 0,
    };
  }

  return { sheet, figures, change, rows, verdict, differences, cleanKept };
});

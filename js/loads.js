// Airflow Lab design loads: what each room of a building drawn from above loses on a winter design day and gains
// on a summer one, worked out from the drawing by hand sums (areas times U-values times temperature differences),
// with the same numbers the simulation uses. No DOM: runs in the browser and in Node.
//
// What goes into it:
//   - Outside walls, windows and doors: found by walking along every wall and looking at what is on each side
//     (a room on one side and outdoor air on the other). A wall's length is its clear length inside the room;
//     its height is the ceiling height; a window or door has its own height. U = 1 / (1 / film indoors + R + 1 / film outdoors),
//     the indoor film still air (8.3 W/m2.K), the outdoor one rising with the design wind (8.3 + 3.8 x m/s).
//   - The ceiling: its insulation between two still-air films, to the outdoor temperature (an attic is taken to
//     be as cold as outdoors, which is the safe side); nothing with a heated room above.
//   - A building of several storeys: the rooms of every storey, each storey measured off its own plan. A ceiling
//     under a storey above and a floor over a storey below lose nothing (heat passes through the floor between
//     two storeys only while they differ in temperature, and here every storey is at the design temperature); the
//     part of a ceiling nothing covers is
//     under the roof, a floor that sticks out over outdoor air loses to it, and what is under the building is
//     under its lowest storey. The leaks go by how many storeys there are, each storey's cracks by its own volume.
//   - The floor: the simulation's own figures (a crawl space or basement part of the way to outdoors; a slab by
//     so much per metre of outside wall).
//   - Air leaks: the blower-door size of the building and the LBL model for the design temperatures and wind, shared
//     out to the rooms by their length of outside wall, as the simulation shares it; with a crawl space or
//     basement, the part that comes up through the floor arrives warmer. Fans that send air outdoors add by squares.
//   - Ventilation air: outdoor air brought in on purpose, by the people and the floor area (the figures of ASHRAE
//     62.2 for a home, 62.1 for the rest) or an amount that is set; shared out to the rooms by floor area and
//     counted on top of the leaks. A heat recovery ventilator hands over a share of its heat (an ERV, moisture too).
//     A room with a use of its own (offices beside a warehouse floor) gets the air of that use.
//   - Summer only: sun through each window and on each wall by which way it faces (the sun's strength, direction
//     and height as given), heat from the people and equipment that are switched on, and the moisture the leaks
//     and the people bring (the latent load).
// What it leaves out: the building's stored heat (a real summer peak is lower, because walls and furnishings soak
// up part of it), sun on the roof, shade, ducts, and windows or doors standing open.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./sim.js') : root.AirSim, node ? require('./scene.js') : root.AirScene);
  if (node) module.exports = api; else root.AirLoads = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (AirSim, S) {
  'use strict';
  const { AIR, FILM_STILL, FILM_PER_SPEED, psy } = AirSim;

  // The design days. Winter: 17 F outdoors with a 15 mph wind, 70 F indoors. Summer: 95 F at 50%, 75 F at 50%
  // indoors, a 7.5 mph wind, full sun from the west, 45 degrees up. Every one of them can be set.
  const DEFAULTS = {
    heat: { tout: -8.333, tin: 21.111, wind: 6.7 },
    cool: { tout: 35, tin: 23.889, rhOut: 50, rhIn: 50, wind: 3.35, sun: 850, sunFrom: 'W', sunHeight: 45 },
    supplyHeat: 16.667, supplyCool: 11.111,      // K between supply air and room air (30 F heating, 20 F cooling)
    price: 0.17,                                 // of a kWh of electricity (about what a US home paid in 2025)
    gasPrice: 1.2,                               // of a therm of natural gas (100,000 BTU; about what a US business paid in 2025)
  };
  // Outdoor air brought in on purpose, for the people (ventilation). How much, by what the building is used for:
  // so much a person plus so much for each bit of floor, the two figures of ASHRAE 62.2 (homes) and of the
  // breathing-zone rates of ASHRAE 62.1 (the rest), in the units the standards give them in: CFM a person, CFM per
  // sq ft, and where no head count is given, people per 1000 sq ft. A home's head count is its bedrooms plus one.
  const CFM = 4.719474e-4, FT2 = 0.09290304;      // m3/s in a CFM, m2 in a sq ft
  const VENT = {
    none: { label: 'None' },
    home: { label: 'A home (ASHRAE 62.2)', person: 7.5, area: 0.03 },
    office: { label: 'Offices (ASHRAE 62.1)', person: 5, area: 0.06, density: 5 },
    meeting: { label: 'Meeting rooms (ASHRAE 62.1)', person: 5, area: 0.06, density: 50 },
    classroom: { label: 'Classrooms (ASHRAE 62.1)', person: 10, area: 0.12, density: 35 },
    shop: { label: 'Shops (ASHRAE 62.1)', person: 7.5, area: 0.12, density: 15 },
    dining: { label: 'Dining rooms (ASHRAE 62.1)', person: 7.5, area: 0.18, density: 70 },
    warehouse: { label: 'Warehouses (ASHRAE 62.1)', person: 10, area: 0.06 },      // (the standard gives no head count for one)
    units: { label: 'What the equipment drawn brings in' },
    set: { label: 'An amount I set' },
  };
  // People, lights and plug-in equipment by the floor area, for a building whose people and lights are not drawn
  // one by one. In the units they are published in: people for each 1000 sq ft (the head counts of ASHRAE 62.1,
  // as for the ventilation air above; it gives none for a warehouse), lights in W per sq ft (the whole-building
  // allowances of ASHRAE 90.1-2019), plugs in W per sq ft (offices: the medium office of Wilkins and Hosni, the
  // long-used 1 W per sq ft; the others are round starting figures, not a standard's). Every one can be typed over.
  // A person gives what the Person in the drawing gives (S.DEVICES.person: heat, and moisture).
  // The building has one of these (design.use), and a room can have one of its own (S.roomUse: offices beside a
  // warehouse floor). vent: the ventilation figures (a key of VENT) that a room with this use of its own gets.
  const USE = {
    drawn: { label: 'As drawn: the people and equipment in the layout' },
    office: { label: 'Offices', people: 5, lights: 0.64, plugs: 1, vent: 'office' },
    classroom: { label: 'Classrooms', people: 35, lights: 0.72, plugs: 0.5, vent: 'classroom' },
    shop: { label: 'Shops', people: 15, lights: 0.84, plugs: 0.5, vent: 'shop' },
    warehouse: { label: 'A warehouse', people: 0, lights: 0.45, plugs: 0.2, vent: 'warehouse' },
    set: { label: 'Figures I set', people: 0, lights: 0, plugs: 0 },
  };
  // When the building is occupied, for the year's sum (the design days take it as full). from and to are hours of
  // the day; days: 5 is Monday to Friday, 6 adds Saturday, 7 is every day. away: the hours are when everyone is
  // out (a home). The year is taken to start on a Monday: a weather file's year is put together from months of
  // different years, so its own weekdays mean nothing.
  const HOURS = {
    always: { label: 'All the time' },
    home: { label: 'A home: everyone out on weekdays, 8 to 5', from: 8, to: 17, days: 5, away: true },
    office: { label: 'Offices: weekdays, 8 to 6', from: 8, to: 18, days: 5 },
    school: { label: 'A school: weekdays, 8 to 4', from: 8, to: 16, days: 5 },
    shop: { label: 'Shops: every day, 9 to 9', from: 9, to: 21, days: 7 },
    shifts: { label: 'Two shifts: weekdays, 6 in the morning to 10 at night', from: 6, to: 22, days: 5 },
    set: { label: 'Hours I set' },
  };
  const LEAD = 2;      // hours before people come that the temperatures go back from their setback
  // Is the building occupied? day: the day of the year, 1 to 365; hour: of the day, 0 to 24 (8.5 is half past eight).
  function occupied(use, day, hour) {
    const h = HOURS[use.hours] || HOURS.always;
    if (use.hours === 'always' || !HOURS[use.hours]) return true;
    const from = use.hours === 'set' ? use.from : h.from, to = use.hours === 'set' ? use.to : h.to, days = use.hours === 'set' ? use.days : h.days;
    const weekday = ((Math.round(day) - 1) % 7 + 7) % 7;      // 0 is Monday
    const within = weekday < days && (from < to ? hour >= from && hour < to : hour >= from || hour < to);      // (past midnight when it ends before it starts)
    return h.away ? !within : within;
  }
  // The temperatures held this hour: the two settings, or the setback ones while it is empty and will stay empty
  // for the next LEAD hours.
  function settings(use, Th, Tc, day, hour) {
    if (!use.back || use.hours === 'always') return { heat: Th, cool: Tc, back: false };
    for (let k = 0; k <= LEAD; k++) { const h = hour + k, d = day + Math.floor(h / 24); if (occupied(use, d > 365 ? d - 365 : d, h % 24)) return { heat: Th, cool: Tc, back: false }; }
    return { heat: Math.min(Th, use.backHeat), cool: Math.max(Tc, use.backCool), back: true };
  }
  // How it comes in: straight from outdoors, or past the air going out, which hands over part of its heat (HRV)
  // and, with an ERV, part of its moisture too.
  const VENT_VIA = {
    straight: { label: 'Straight from outdoors' },
    hrv: { label: 'Through a heat recovery ventilator (HRV)', heat: true },
    erv: { label: 'Through an energy recovery ventilator (ERV)', heat: true, moist: 0.5 },
  };
  const num = (v, d, lo, hi) => (Number.isFinite(+v) && v !== null && v !== '' ? Math.max(lo, Math.min(hi, +v)) : d);
  function cleanDesign(d) {
    d = d && typeof d === 'object' ? d : {};
    const h = d.heat || {}, c = d.cool || {}, v = d.vent || {}, u = d.use || {}, D = DEFAULTS;
    return {
      heat: { tout: num(h.tout, D.heat.tout, -60, 30), tin: num(h.tin, D.heat.tin, 0, 35), wind: num(h.wind, D.heat.wind, 0, 20) },
      cool: {
        tout: num(c.tout, D.cool.tout, 0, 60), tin: num(c.tin, D.cool.tin, 10, 35), rhOut: num(c.rhOut, D.cool.rhOut, 1, 100), rhIn: num(c.rhIn, D.cool.rhIn, 10, 90),
        wind: num(c.wind, D.cool.wind, 0, 20), sun: num(c.sun, D.cool.sun, 0, 1200), sunFrom: S.COMPASS[c.sunFrom] != null ? c.sunFrom : D.cool.sunFrom, sunHeight: num(c.sunHeight, D.cool.sunHeight, 3, 87),
      },
      // people: null means the usual number for that use; flow (m3/s) is for 'An amount I set'; keep: the share of the heat a recovery ventilator hands over
      vent: { kind: VENT[v.kind] ? v.kind : 'none', people: num(v.people, null, 0, 2000), flow: num(v.flow, 0, 0, 50), via: VENT_VIA[v.via] ? v.via : 'straight', keep: num(v.keep, 0.7, 0, 0.95) },
      place: typeof d.place === 'string' ? d.place.slice(0, 80) : '',      // where the design days were taken from, when a weather file gave them
      price: num(d.price, DEFAULTS.price, 0, 10),                            // of electricity, for each kWh (the season's sum)
      gasPrice: num(d.gasPrice, DEFAULTS.gasPrice, 0, 50),                   // of gas, for each therm
      mild: d.mild === 'shut' ? 'shut' : 'open',                             // on a mild day: windows opened (no cooling counted), or everything shut
      // People, lights and plugs by the floor area (kind: a key of USE; people for each 1000 sq ft, lights and plugs in W per sq ft: null is the usual
      // figure for that use; drawn: the people and equipment in the drawing are counted too, or left out), and when the building is occupied (hours: a
      // key of HOURS; from, to and days for hours that are set; idle: the share of lights and plugs left on when it is empty; back: the temperatures
      // are set back while it is empty, to backHeat and backCool; air: the ventilation air runs all the time, or only while it is occupied).
      use: {
        kind: USE[u.kind] ? u.kind : 'drawn', people: num(u.people, null, 0, 500), lights: num(u.lights, null, 0, 20), plugs: num(u.plugs, null, 0, 50), drawn: u.drawn === 'skip' ? 'skip' : 'add',
        hours: HOURS[u.hours] ? u.hours : 'always', from: num(u.from, 8, 0, 23), to: num(u.to, 18, 0, 24), days: +u.days === 6 || +u.days === 7 ? +u.days : 5,
        idle: num(u.idle, 0.2, 0, 1), back: u.back === true, backHeat: num(u.backHeat, 15.5556, 0, 30), backCool: num(u.backCool, 29.4444, 15, 45), air: u.air === 'occupied' ? 'occupied' : 'always',
      },
    };
  }

  // The outdoor air for ventilation: how much, for how many people, and what a recovery ventilator keeps.
  // rooms as takeoff gives them. sim (when given): its ducted air handlers' outdoor air, at the least they bring in.
  // ins: what inside() gave for the same rooms (worked out here when left out).
  // While the building's air goes by people and floor, the rooms with a use of their own that has ventilation
  // figures get those (uses: one entry for each such use, with its people, floor and air), and the building's
  // figures are for the rest of the floor (area, people, forPeople, forFloor). flow is all of it; rooms[i] is
  // room i's share: by floor area within the rooms that go by the same figures.
  function ventilation(rooms, D, sim, ins) {
    const v = D.vent, def = VENT[v.kind] || VENT.none, via = VENT_VIA[v.via] || VENT_VIA.straight;
    ins = ins || inside(rooms, D);
    const groupOf = (i) => { const g = ins.rooms[i].group; return def.person && g.ownUse && g.vent ? g : null; };      // the use whose ventilation figures room i gets (null: the building's)
    const rest = rooms.filter((r, i) => !groupOf(i)), none = rooms.length > 0 && !rest.length;                          // (none: every room has a use of its own)
    const area = rest.reduce((a, r) => a + r.area, 0), areaAll = rooms.reduce((a, r) => a + r.area, 0), bedrooms = rest.filter((r) => /bed/i.test(r.name)).length;
    const usual = none ? 0 : v.kind === 'home' ? Math.max(1, bedrooms) + 1 : def.density ? Math.max(1, Math.round(def.density * area / (1000 * FT2))) : 0;      // (whole people, and at least one)
    const people = none ? 0 : def.person && v.people != null ? v.people : usual;
    const forPeople = def.person ? def.person * CFM * people : 0, forFloor = def.area ? def.area * CFM * area / FT2 : 0;
    let units = 0;
    for (const one of rooms.levels ? rooms.levels.map((e) => e.sim) : [sim]) for (const s of (one && one.ducts) || []) if (s.oa > 0 && s.Q > 0) units += s.oa * s.Q;      // (every storey's)
    const baseFlow = v.kind === 'set' ? v.flow : v.kind === 'units' ? units : forPeople + forFloor;
    const uses = [];
    rooms.forEach((r, i) => {
      const g = groupOf(i);
      if (!g || uses.some((u) => u.group === g)) return;
      const d = VENT[g.vent];
      uses.push({ group: g, kind: g.kind, label: USE[g.kind].label, person: d.person, perArea: d.area, people: g.count, area: g.area, flow: d.person * CFM * g.count + d.area * CFM * g.area / FT2 });
    });
    const flow = baseFlow + uses.reduce((a, u) => a + u.flow, 0);
    const share = rooms.map((r, i) => { const g = groupOf(i), u = g && uses.find((x) => x.group === g); return u ? (g.area > 0 ? u.flow * r.area / g.area : 0) : area > 0 ? baseFlow * r.area / area : 0; });
    return { units, kind: v.kind, label: def.label, person: def.person || 0, perArea: def.area || 0, people, usual, own: def.person ? v.people != null : false, bedrooms, area, areaAll,
      forPeople, forFloor, baseFlow, uses, rooms: share, flow, via: v.via, keepHeat: via.heat && flow > 0 ? v.keep : 0, keepMoist: via.moist && flow > 0 ? via.moist : 0 };
  }

  // The people, lights and plugs counted by the floor area: how many people (whole ones), the heat and moisture
  // they give, the watts of lights and plugs. rooms as takeoff gives them.
  // The rooms that go by the building's use are one group; the rooms with a use of their own are a group for each
  // use (the same kind and the same figures: five offices are "the offices", with one head count between them).
  // A group's people, lights and plugs are for its floor, shared out to its rooms by their floor area.
  //   kind, label, density, lightsBy, plugsBy, usual, own: the building's use (own: which figures were typed)
  //   base: the group that goes by the building's use; groups: the others; rooms[i]: room i's share and its group
  //   on: something is counted by the floor area; count, people, water, lights, plugs: all of it
  //   drawn: what the drawing itself has switched on; over: the part of it in rooms counted by the floor area
  //   (counted too, unless set to be left out: skip); kept: the part that is counted
  function inside(rooms, D) {
    const u = D.use, one = S.DEVICES.person.defaults, area = rooms.reduce((a, r) => a + r.area, 0);
    const group = (src, ownUse) => {
      const def = USE[src.kind] || USE.drawn, on = src.kind !== 'drawn' && !!USE[src.kind];
      return { ownUse, kind: on ? src.kind : 'drawn', label: def.label, on, vent: ownUse && on ? def.vent || null : null, area: 0, rooms: [],
        density: on ? (src.people != null ? src.people : def.people) : 0, lightsBy: on ? (src.lights != null ? src.lights : def.lights) : 0, plugsBy: on ? (src.plugs != null ? src.plugs : def.plugs) : 0,
        usual: { people: def.people || 0, lights: def.lights || 0, plugs: def.plugs || 0 }, typed: { people: on && src.people != null, lights: on && src.lights != null, plugs: on && src.plugs != null } };
    };
    const base = group(u, false), own = new Map();
    const of = rooms.map((rm, i) => {
      const mine = rm.use && USE[rm.use.kind] ? rm.use : null;
      let g = base;
      if (mine) { const key = [mine.kind, mine.people, mine.lights, mine.plugs].join('|'); g = own.get(key); if (!g) { g = group(mine, true); own.set(key, g); } }
      g.area += rm.area; g.rooms.push(i);
      return g;
    });
    const groups = Array.from(own.values());
    for (const g of [base].concat(groups)) {
      const ft2 = g.area / FT2;
      g.count = g.density > 0 && g.area > 0 ? Math.max(1, Math.round(g.density * ft2 / 1000)) : 0;
      g.people = g.count * one.power; g.water = g.count * one.moist; g.lights = g.lightsBy * ft2; g.plugs = g.plugsBy * ft2;
    }
    const skipAll = u.drawn === 'skip', all = [base].concat(groups), tot = (k) => all.reduce((a, g) => a + g[k], 0), on = all.some((g) => g.on && g.rooms.length > 0) || (base.on && !rooms.length);
    const per = rooms.map((rm, i) => { const g = of[i], part = g.area > 0 ? rm.area / g.area : 0; return { group: g, ownUse: g.ownUse, kind: g.kind, on: g.on, skip: g.on && skipAll, count: g.count * part, people: g.people * part, water: g.water * part, lights: g.lights * part, plugs: g.plugs * part }; });
    const drawn = { people: 0, water: 0, equipment: 0 }, kept = { people: 0, water: 0, equipment: 0 }, over = { people: 0, equipment: 0 };
    rooms.forEach((rm, i) => {
      drawn.people += rm.people; drawn.water += rm.peopleWater; drawn.equipment += rm.equipment;
      if (per[i].on) { over.people += rm.people; over.equipment += rm.equipment; }
      if (!per[i].skip) { kept.people += rm.people; kept.water += rm.peopleWater; kept.equipment += rm.equipment; }
    });
    return {
      kind: base.kind, label: base.label, on, area, density: base.density, lightsBy: base.lightsBy, plugsBy: base.plugsBy, usual: base.usual, own: base.typed,
      count: tot('count'), people: tot('people'), water: tot('water'), lights: tot('lights'), plugs: tot('plugs'),
      base, groups, rooms: per, mixed: groups.length > 0,
      drawn, over, kept, skip: on && skipAll,
    };
  }

  // a room's name, or its number where it has none
  const roomName = (scene, sim, r) => S.roomName(scene, sim, r) || 'Room ' + (r + 1);

  // What each room is made of, measured off the drawing: the rooms of every storey, from the bottom up. A room has
  // `storey` (0 in a building of one) and `index`, its number on its own storey; ceilArea is the part of its ceiling
  // with no storey over it and floorArea the part of its floor that loses heat (all of it on the lowest storey; on
  // an upper one only what sticks out over outdoor air, as S.FLOOR_OVER). With several storeys the list carries
  // `levels`: each storey's solver object and scene, for the sums that go by them.
  function takeoff(scene, sim) {
    const sts = S.storeySims(scene, sim);
    if (sts.length < 2) return takeoffOne(scene, sim, null);
    let all = [];
    for (const st of sts) all = all.concat(takeoffOne(st.scene, st.sim, { k: st.k, name: st.name, above: st.k + 1 < sts.length ? sts[st.k + 1].foot : null, below: st.k > 0 ? sts[st.k - 1].foot : null }));
    all.levels = sts.map((st) => ({ k: st.k, name: st.name, sim: st.sim, scene: st.scene, depth: st.scene.depth, live: st.live }));
    return all;
  }
  // (one storey's rooms. st: which storey it is and the cells that have a storey above and below, in a building of several)
  function takeoffOne(scene, sim, st) {
    const { dx, roomOf } = sim, H = scene.depth, plan = scene.mode === 'plan';
    // (ceilR: the R-value of the ceiling over the room; floor: what is under it, an entry of S.FLOORS; each the room's own or the
    // building's, and `own` says which the room has of its own. A side view has neither.)
    // (height: the room's ceiling height, its own or the building's; outsideArea: its outside wall, floor to its ceiling, openings and all)
    const shells = plan ? S.roomShells(scene, sim) : null, HH = (r) => (shells ? shells.high[r] : H);
    // (a basement: its walls reach B.zf into the ground and its floor lies on it. A piece of its outside wall has
    // `buried`, the length that is under the ground, and its wallArea is only the part that stands out of the ground;
    // a room has `ground`: { ua: W/K through its floor to the ground, zf }. S.basementShell has the model's side of it.)
    const B = plan && st && S.isBasement(scene) ? S.basementOf(scene) : null, ground = st ? S.groundStorey(scene) : 0;
    const rooms = sim.rooms.map((cells, r) => ({ index: r, storey: st ? st.k : 0, name: roomName(scene, sim, r), area: cells.length * dx * dx, ceilArea: cells.length * dx * dx, floorArea: cells.length * dx * dx, volume: cells.length * dx * dx * HH(r), height: HH(r), outside: 0, outsideArea: 0, pieces: [], openOut: 0, use: S.roomUse(scene, sim, r),
      ceilR: shells ? shells.ceil[r] : Infinity, floor: shells ? shells.floor[r] : S.FLOORS.none, own: plan ? S.roomShell(scene, sim, r) : null }));
    if (st) rooms.forEach((rm, r) => {
      const cells = sim.rooms[r];
      rm.storeyName = st.name;
      if (st.above) { let k = 0; for (let q = 0; q < cells.length; q++) if (!st.above[cells[q]]) k++; rm.ceilArea = k * dx * dx; }
      if (st.below) { let k = 0; for (let q = 0; q < cells.length; q++) if (!st.below[cells[q]]) k++; if (st.k > ground) rm.floor = S.FLOOR_OVER; rm.floorArea = k * dx * dx; }      // (over a basement: only the part that is not over it loses downward, to what is under the building)
      if (B) {
        let ua = 0;
        if (sim.below) for (let q = 0; q < cells.length; q++) ua += sim.below.floorU[cells[q]] * dx * dx;
        rm.ground = { ua, zf: B.zf, out: B.out }; rm.ceilArea = 0;      // (no roof over a basement)
      }
    });
    const side = (x, y) => { const c = sim.cellAt(x, y); return c < 0 ? -2 : roomOf[c]; };
    const claim = new Map();      // (two rooms drawn side by side each bring a wall on the same line: the part above the lower room is counted once)
    for (const w of scene.walls) {
      const L = S.wallLen(w);
      if (!(L > 1e-6)) continue;
      const ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L, nx = -uy, ny = ux, reach = S.rasterHalf(w.t, dx) + 0.6 * dx, ds = S.editStep(scene) / 2;      // (measured in steps of half a drawing unit at most, so a window counts by its real width on any cells)
      const ops = scene.openings.filter((o) => o.wall === w.id), g = S.rasterLine(w, dx);
      const found = new Map();      // room -> the piece of this wall that is that room's outside wall
      const above = new Map();      // room -> the part of this wall that stands above a lower room beside it: an outside wall of the taller room
      for (let s = ds / 2; s < L; s += ds) {
        const px = g.x1 + ux * s, py = g.y1 + uy * s;      // (along the line the wall has on the grid: S.rasterLine)
        const a = side(px + nx * reach, py + ny * reach), b = side(px - nx * reach, py - ny * reach);
        let r, ox, oy;      // the room, and which way is out
        if (a >= 0 && b === -2) { r = a; ox = -nx; oy = -ny; } else if (b >= 0 && a === -2) { r = b; ox = nx; oy = ny; }
        else {
          if (a >= 0 && b >= 0 && a !== b && HH(a) !== HH(b)) {
            const tall = HH(a) > HH(b) ? a : b, low = tall === a ? b : a, key = sim.cellAt(px + (tall === a ? nx : -nx) * reach, py + (tall === a ? ny : -ny) * reach);
            if (!claim.has(key)) claim.set(key, w.id); else if (claim.get(key) !== w.id) continue;
            let p = above.get(tall);
            if (!p) { p = { wall: w.id, mat: w.mat, t: w.t, r: S.upperR(sim, w, tall), ox: tall === a ? -nx : nx, oy: tall === a ? -ny : ny, length: 0, wallArea: 0, windows: {}, glass: {}, doorArea: 0, doorC: 0, doors: {}, above: true }; above.set(tall, p); rooms[tall].pieces.push(p); }
            p.length += ds; p.wallArea += ds * (HH(tall) - HH(low));
          }
          continue;
        }
        const Hr = HH(r);
        let p = found.get(r);
        const zfW = B ? S.wallZf(B, w) : 0;      // (a basement: how deep the floor lies under the ground at this wall; none on a walk-out side)
        // (r: the wall's R-value: its layers', typed, or its material's; windows: m2 of glass by kind, a kind with typed figures apart; glass: what each
        // kind passes; doors: by kind of door, { area, c: what it passes shut without the films, sun: the share of the sun a glass door lets in })
        if (!p) { p = { wall: w.id, mat: w.mat, t: w.t, r: S.wallR(w), ox, oy, length: 0, wallArea: 0, windows: {}, glass: {}, doorArea: 0, doorC: 0, doors: {} }; if (B) { p.below = true; p.buried = 0; p.zf = zfW; if (zfW <= 1e-9) p.walkout = true; } found.set(r, p); rooms[r].pieces.push(p); }
        p.length += ds; rooms[r].outside += ds; rooms[r].outsideArea += ds * Hr;
        // (up: how much of the wall's height meets the outdoor air: all of it, or in a basement the part out of the ground)
        const up = B ? Math.max(0, Hr - zfW) : Hr;
        if (B && zfW > 0) p.buried += ds;
        const o = ops.find((q) => Math.abs(s - q.pos) < q.w / 2);
        if (!o || (o.kind === 'vent' && !o.open) || (B && o.kind === 'gap')) { p.wallArea += ds * up; continue; }
        const z = S.openingSpan(o, Hr), tall = Math.max(0, Math.min(Hr, z[1]) - Math.max(0, z[0]));
        p.wallArea += ds * (up - (B ? Math.min(tall, up) : tall));
        if (o.kind === 'window') { const g = (S.GLAZING[o.glazing] ? o.glazing : 'double') + (o.u > 0 || o.shgc > 0 ? '|' + (o.u || '') + '|' + (o.shgc || '') : ''); p.windows[g] = (p.windows[g] || 0) + ds * tall; p.glass[g] = p.glass[g] || S.glassOf(o); if (o.open) rooms[r].openOut += ds * tall; }
        else if (o.kind === 'door') {
          const dk = S.doorOf(o), key = (o.dock ? 'over:' : 'door:') + dk.label, e = p.doors[key] || (p.doors[key] = { area: 0, c: dk.c, sun: dk.sun || 0, label: dk.label, over: !!o.dock });
          e.area += ds * tall; p.doorArea += ds * tall; p.doorC += ds * tall * dk.c; if (o.open) rooms[r].openOut += ds * tall;
        }
        else rooms[r].openOut += ds * tall;      // a vent standing open, or an opening with no door, to outdoors: a hole
      }
    }
    // what stands in each room: the people and equipment that give off heat, and what heats and cools it
    for (const rm of rooms) { rm.people = 0; rm.peopleWater = 0; rm.equipment = 0; rm.units = []; }
    for (const d of scene.devices) {
      const c = sim.cellAt(d.x, d.y), r = c >= 0 ? roomOf[c] : -1;
      if (!(r >= 0)) continue;
      const rm = rooms[r], def = S.DEVICES[d.kind] || {};
      if (def.thermostat || d.kind === 'heater' || d.kind === 'baseboard' || d.kind === 'cooler' || d.kind === 'stove' || (d.kind === 'rack' && d.tstat) || (d.kind === 'vav' && d.reheat > 0)) { rm.units.push(d); continue; }      // (a rack on a thermostat: a unit heater)
      if (!d.on) continue;
      if (d.kind === 'person') { rm.people += d.power || 0; rm.peopleWater += d.moist || 0; }
      else if ((d.kind === 'appliance' || d.kind === 'rack' || d.kind === 'smoke') && d.power > 0) rm.equipment += d.power;
    }
    return rooms;
  }

  // The most a heating or cooling device can give on a design day, W: [heating at the winter temperature, cooling at the summer one].
  function unitMost(d, D) {
    const def = S.DEVICES[d.kind] || {};
    if (!d.on) return [0, 0];
    if (d.kind === 'heatpump' || d.kind === 'ahu') {
      const hp = S.heatPumpSpec(d);
      return [d.mode === 'cool' ? 0 : S.heatMost(hp, S.burnsGas(d), D.heat.tout), d.mode === 'heat' ? 0 : S.heatPumpMost(hp, false, D.cool.tout)];
    }
    if (def.thermostat) return [d.capacity || 0, 0];                    // a heated floor
    if (d.kind === 'cooler') return [0, Math.abs(d.power || 0)];
    if (d.kind === 'vav') return [Math.max(0, d.reheat || 0), 0];      // (a box's reheat coil)
    return [Math.max(0, d.power || 0), 0];
  }

  // What a room's ceiling passes for each m2 and kelvin (W/m2.K, still air on both sides), and what its floor passes
  // for each kelvin to outdoors (W/K: a slab by the length of the room's outside wall, the rest by its floor area).
  const uCeilOf = (rm) => (rm.ceilR < Infinity ? 1 / (rm.ceilR + 2 / FILM_STILL) : 0);
  const floorOf = (rm) => (rm.floor.edge ? rm.floor.edge * rm.outside : S.floorU(rm.floor) * rm.floorArea);
  // The storeys of the building as the leaks see them: each storey's cracks by its own volume, its own fans, and (the
  // lowest) the air that comes up through its floor. One entry for a building of one storey.
  function levelsOf(rooms, scene, sim, leak) {
    // (what the fans and ducts push through the cracks: storeys joined by stairs share it, S.fanLeak)
    const fanQ = rooms.levels && rooms.levels.length > 1 ? S.fanLeak(scene, sim) : null, B = S.basementOf(scene);
    return (rooms.levels || [{ k: 0, sim, depth: scene.depth }]).map((e) => {
      const mine = rooms.filter((r) => (r.storey || 0) === e.k);
      const volume = mine.reduce((a, r) => a + r.volume, 0), outside = mine.reduce((a, r) => a + r.outside, 0);
      // (a basement leaks only through the part of its walls that stands out of the ground: that share of what a storey of its size would)
      const tight = B && e.k === 0 ? (e.sim && e.sim.below && e.sim.below.tight != null ? e.sim.below.tight : B.out / B.depth) : 1;
      const ela = leak.ach50 > 0 && outside > 0 ? S.leakArea(leak.ach50, volume) * tight : 0, fans = ela > 0 ? (fanQ ? fanQ[e.k] : e.sim.mechLeak || 0) : 0;
      // with a crawl space or basement, part of the leak air comes up through the floor, warmer than outdoors
      // (one figure for the storey, as in the moving air: where the rooms stand over different things, each by its floor area)
      // (a crawl space of its own under this storey, S.crawlShell: the leak air that comes up through its floors is its air, and is counted with it)
      const crawl = e.sim && e.sim.crawl ? e.sim.crawl : null;
      const under = S.floorAir(mine.map((r) => (crawl && r.floor.crawl ? S.FLOORS.none : r.floor)), mine.map((r) => r.area));
      // (where the rooms differ in height, the leak air is shared out by each room's outside wall area, not its length)
      return { k: e.k, name: e.name || '', sim: e.sim, depth: e.depth, volume, outside, outsideArea: mine.reduce((a, r) => a + r.outsideArea, 0), byArea: mine.some((r) => r.height !== e.depth),
        ela, fans, under, viaFloor: under ? 1 - under.air * (1 - under.share) : 1, area: mine.reduce((a, r) => a + r.area, 0), crawl, crawlAir: crawl ? e.sim.crawlAir || 0 : 0 };
    });
  }

  // The loads. `design` as cleanDesign gives it; sim is the flat solver object of the layout (it holds the rooms).
  function report(scene, sim, design) {
    const D = cleanDesign(design), env = scene.env, H = scene.depth, plan = scene.mode === 'plan';
    const rooms = takeoff(scene, sim), notes = [];
    const leak = S.LEAKS[env.leak] || S.LEAKS.none;
    const volume = rooms.reduce((a, r) => a + r.volume, 0), outside = rooms.reduce((a, r) => a + r.outside, 0);
    // the leaks, storey by storey (one, as a rule): lv[k], and which of them each room is on
    const lv = levelsOf(rooms, scene, sim, leak), levelOf = rooms.map((r) => lv.findIndex((e) => e.k === (r.storey || 0))), fans = lv.reduce((a, e) => Math.max(a, e.fans), 0);
    // outdoor air for ventilation: shared out to the rooms by their floor area, and counted on top of the leaks
    // people, lights and plugs by the floor area: shared out the same way, on top of what is drawn (or in its place);
    // a room with a use of its own has that use's figures, and that use's ventilation air
    const ins = inside(rooms, D), vent = ventilation(rooms, D, sim, ins);
    const stack = {};      // (heat, cool: m3/s of net outdoor air in for each storey, where wells join storeys)
    const crawlAt = {};    // (heat, cool: a crawl space of its own on each design day, as S.crawlBalance gives it)
    const one = (season) => {
      const heating = season === 'heat', d = D[season], dT = heating ? d.tin - d.tout : d.tout - d.tin;      // K, the way the heat flows
      const hi = FILM_STILL, ho = FILM_STILL + FILM_PER_SPEED * d.wind, U = (r) => 1 / (1 / hi + r + 1 / ho);
      // m3/s of outdoor air through the cracks of each storey
      // (storeys joined by stairs or an open well stand as one column: it moves the leak air between them, see S.joinStoreys.
      // A storey the column gives N of net air in takes in its natural flow + N/2; the building's total stays.)
      const naturals = lv.map((e) => S.leakFlow(e.ela, dT, d.wind, S.storeysAbove(scene)));
      // the ground round a basement: taken at S.groundNear on the winter day; in summer nothing is counted through the ground, as the handbooks have it
      const dTg = heating ? Math.max(0, d.tin - S.groundNear({ tground: env.tground, tout: d.tout })) : 0;
      const shift = lv.length > 1 ? S.stackShift(scene, sim, d.tin, d.tout, lv.map((e, j) => naturals[lv.findIndex((x) => x.k === j)] || 0)) : null;
      const flows = lv.map((e, j) => { const natural = Math.max(0, naturals[j] + (shift ? shift[e.k] / 2 : 0)); return Math.sqrt(natural * natural + e.fans * e.fans); });
      if (shift && shift.some((x) => Math.abs(x) > 1e-9)) stack[season] = lv.map((e) => shift[e.k]);
      // the sun, summer only: its strength on an upright face that looks toward (ox, oy)
      const a = (S.COMPASS[d.sunFrom] || 0) * Math.PI / 180, e = (d.sunHeight || 0) * Math.PI / 180, lx = -Math.sin(a), ly = Math.cos(a);
      const sunOn = (ox, oy) => (heating || !(d.sun > 0) ? 0 : d.sun * Math.cos(e) * Math.max(0, -(lx * ox + ly * oy)));
      const wOut = heating ? 0 : psy.wFromRh(d.tout, d.rhOut / 100), wIn = heating ? 0 : psy.wFromRh(d.tin, d.rhIn / 100);
      // a crawl space of its own: where it comes to rest on this day (S.crawlBalance), with the leak air that goes up through the floor over it
      const crawls = lv.map((e, j) => (e.crawl ? S.crawlBalance(e.crawl, { tin: d.tin, tout: d.tout, tnear: S.groundNear({ tground: env.tground, tout: d.tout }), wind: d.wind, qUp: flows[j] * e.crawlAir,
        wOut: psy.wFromRh(d.tout, (d.rhOut == null ? (env.rhOut == null ? 50 : env.rhOut) : d.rhOut) / 100), damp: env.ground === 'damp' }) : null));
      if (crawls.some(Boolean)) crawlAt[season] = crawls.find(Boolean);
      const grounds = lv.map((e) => (e.under && env.ground === 'damp' ? { share: e.under.air, t: env.tground == null ? 10 : env.tground } : null));
      return rooms.map((rm, i) => {
        const lev = lv[levelOf[i]], q = flows[levelOf[i]], ground = grounds[levelOf[i]], cb = crawls[levelOf[i]];      // (the room's storey)
        // (the leak air that comes up through a crawl space of its own comes in at that space's temperature)
        const viaFloor = lev.viaFloor - (cb && dT !== 0 ? lev.crawlAir * (heating ? cb.T - d.tout : d.tout - cb.T) / dT : 0);
        const L = { walls: 0, windows: 0, doors: 0, ceiling: uCeilOf(rm) * rm.ceilArea * dT, floor: 0, leaks: 0, vent: 0, sunGlass: 0, sunWalls: 0, people: 0, lights: 0, equipment: 0, latent: 0 };
        for (const p of rm.pieces) {
          const m = S.MATERIALS[p.mat] || S.MATERIALS.insulated, uw = U(p.r), sun = p.below && !p.walkout ? 0 : sunOn(p.ox, p.oy);      // (no sun on a basement's walls, but for a walk-out side)
          L.walls += uw * p.wallArea * dT;
          if (p.buried > 0) L.walls += S.wallBelowU(p.r + 1 / hi, 0, p.zf) * p.zf * p.buried * dTg;      // (the part under the ground, to the ground)
          let dark = 0;      // W/K through the doors that are not glass: the sun warms their faces
          for (const k of Object.keys(p.doors)) { const e = p.doors[k], ud = U(1 / e.c); L.doors += ud * e.area * dT; if (e.sun > 0) L.sunGlass += e.sun * e.area * sun; else dark += ud * e.area; }
          L.sunWalls += (uw * p.wallArea * (m.sun == null ? 0.6 : m.sun) + dark * 0.6) * sun / ho;      // what the sun-warmed face passes on indoors
          for (const g of Object.keys(p.windows)) { L.windows += U(1 / p.glass[g].c) * p.windows[g] * dT; L.sunGlass += p.glass[g].sun * p.windows[g] * sun; }
        }
        // (over a crawl space of its own: through the floor to that space's air; in summer nothing is taken off the load where it is cooler than the rooms)
        L.floor = rm.ground ? rm.ground.ua * dTg : cb && rm.floor.crawl ? Math.max(0, rm.floorArea / (rm.floor.rsi + 2 / FILM_STILL) * (heating ? d.tin - cb.T : cb.T - d.tin)) : floorOf(rm) * dT;
        const share = lev.byArea ? (lev.outsideArea > 0 ? rm.outsideArea / lev.outsideArea : 0) : lev.outside > 0 ? rm.outside / lev.outside : 0;
        L.leaks = AIR.rhoCp * q * share * dT * viaFloor;
        L.leakFlow = q * share;
        L.ventFlow = vent.rooms[i];
        L.vent = AIR.rhoCp * L.ventFlow * dT * (1 - vent.keepHeat);
        if (!heating) {
          const by = ins.rooms[i], keepDrawn = by.skip ? 0 : 1;
          L.people = rm.people * keepDrawn + by.people; L.lights = by.lights; L.equipment = rm.equipment * keepDrawn + by.plugs;
          L.latent = Math.max(0, AIR.rho * q * share * (S.leakHumidity(wOut, ground) + (cb ? lev.crawlAir * (cb.w - wOut) : 0) - wIn) * psy.L_VAP) + (rm.peopleWater * keepDrawn + by.water) * psy.L_VAP
            + Math.max(0, AIR.rho * L.ventFlow * (wOut - wIn) * psy.L_VAP) * (1 - vent.keepMoist);
        }
        L.total = L.walls + L.windows + L.doors + L.ceiling + L.floor + L.leaks + L.vent + L.sunGlass + L.sunWalls + L.people + L.lights + L.equipment;
        L.flow = L.total > 0 ? L.total / (AIR.rhoCp * (heating ? DEFAULTS.supplyHeat : DEFAULTS.supplyCool)) : 0;      // m3/s of supply air that would carry it
        return L;
      });
    };
    const heat = one('heat'), cool = one('cool');
    const KEYS = ['walls', 'windows', 'doors', 'ceiling', 'floor', 'leaks', 'vent', 'sunGlass', 'sunWalls', 'people', 'lights', 'equipment', 'latent', 'total', 'flow', 'leakFlow', 'ventFlow'];
    const sum = (list) => { const t = {}; for (const k of KEYS) t[k] = list.reduce((a, x) => a + (x[k] || 0), 0); return t; };
    const out = rooms.map((rm, i) => {
      const units = rm.units.map((d) => { const m = unitMost(d, D); return { id: d.id, label: S.defOf(d).label, heat: m[0], cool: m[1], ducted: d.kind === 'ahu' }; });
      return { index: rm.index, storey: rm.storey || 0, storeyName: rm.storeyName || '', label: rm.storeyName ? rm.name + ' (' + rm.storeyName + ')' : rm.name, name: rm.name, area: rm.area, ceilArea: rm.ceilArea, floorArea: rm.floorArea, volume: rm.volume, height: rm.height, outside: rm.outside, openOut: rm.openOut, heat: heat[i], cool: cool[i], units,
        canHeat: units.reduce((a, u) => a + u.heat, 0), canCool: units.reduce((a, u) => a + u.cool, 0) };
    });
    if (!plan) notes.push('This layout is a side view: the sums are for a building drawn from above.');
    if (!rooms.length) notes.push('There are no closed rooms yet. Draw walls all the way round.');
    if (lv.length > 1) notes.push('The building has ' + lv.length + ' storeys, and every one is in these sums. The storeys are taken to be at the same temperature, and nothing passes through the floors between them.'
      + (stack.heat || stack.cool ? ' Stairs or an open well join storeys into one tall column of air: in winter the cold outside draws the leak air in on the lower storeys and lets it out on the upper ones, and in summer the other way round. The building leaks as much as before; the storey where the air comes in carries more of that load.'
        : ' No stairs or open well join them, so each storey trades its own leak air with outdoors.'));
    if (rooms.some((rm) => rm.ground)) {
      notes.push('The basement loses heat to the ground through the part of its walls that is under the ground and through its floor (the handbook\'s sums for walls and floors below the ground), and to the outdoor air through the part of its walls that stands out of the ground. The ground near the surface is taken halfway between the deep ground (the ground temperature under Conditions) and the winter day\'s outdoor temperature. In summer nothing is counted through the ground.');
    }
    if (crawlAt.heat) notes.push('The crawl space is worked out as a space of its own (Conditions): on each design day it sits where the heat that comes down through the floor is what its walls, its earth floor and the air through its vents carry off. The floor over it loses to its air, and the part of the leak air that comes up through that floor comes in at its temperature. In summer nothing is taken off the load where the crawl space is cooler than the rooms.');
    if (out.some((r) => r.openOut > 0)) notes.push('A window, door, vent or opening to outdoors stands open. The sums take every one as shut.');
    if (leak.ach50 === 0) notes.push(vent.flow > 0 ? 'Air leaks are set to airtight (Conditions), so the only outdoor air counted is the ventilation air. A real building leaks as well.' : 'Air leaks are set to airtight (Conditions), so no outdoor air is counted. A real building leaks.');
    if (vent.flow > 0 && fans > 0) notes.push('A fan in the layout sends air outdoors. That air is already counted with the air leaks, and the ventilation air is added on top of it: if that fan is the ventilation, set the ventilation air to None.');
    if (ins.on && !ins.skip && (ins.over.people > 0 || ins.over.equipment > 0)) notes.push('People or equipment are drawn in the layout as well, and are counted on top of the figures by the floor area: set them to be left out (above) if those figures already cover them.');
    if (rooms.some((rm) => uCeilOf(rm) > 0) && scene.roof && scene.roof.kind && scene.roof.kind !== 'none') notes.push('The attic is taken to be as cold as outdoors in winter and no hotter than outdoors in summer: the sun on the roof is not in these sums.');
    return {
      design: D, rooms: out, heat: sum(heat), cool: sum(cool), area: rooms.reduce((a, r) => a + r.area, 0), volume, outside,
      canHeat: out.reduce((a, r) => a + r.canHeat, 0), canCool: out.reduce((a, r) => a + r.canCool, 0), notes, vent, inside: ins, stack,
      // (a basement: the ground's temperature on the winter day, and how far its walls reach into the ground)
      ground: rooms.some((rm) => rm.ground) ? { t: S.groundNear({ tground: env.tground, tout: D.heat.tout }), zf: rooms.find((rm) => rm.ground).ground.zf, out: rooms.find((rm) => rm.ground).ground.out } : null,
      // (a crawl space of its own: its temperature, humidity and air changes on the two design days)
      crawl: crawlAt.heat ? { heat: crawlAt.heat, cool: crawlAt.cool || null } : null,
      // (storeys: each storey's name, floor area and loads, from the bottom up; one entry for a building of one storey)
      storeys: lv.map((e) => { const mine = out.filter((r) => r.storey === e.k); return { k: e.k, name: e.name, area: e.area, rooms: mine.length, heat: mine.reduce((a, r) => a + r.heat.total, 0), cool: mine.reduce((a, r) => a + r.cool.total, 0), latent: mine.reduce((a, r) => a + r.cool.latent, 0) }; }),
      supplyHeat: DEFAULTS.supplyHeat, supplyCool: DEFAULTS.supplyCool,
    };
  }

  // The whole building's shell as a few sums, for working out what it loses or gains in any weather (the season's
  // sum goes through a year hour by hour with it: season.js). The same parts and figures as the report.
  //   faces: every piece of outside wall, glass and door: its resistance without the air films, its area, which
  //          way it looks, the share of the sun its glass lets through, the share a wall or door takes up
  //   still: W/K through the ceiling and the floor (no wind in them)
  //   store: J/K held by the rooms' air and by what is in them (floors, ceilings, linings, furnishings)
  function shell(scene, sim, design) {
    const D = cleanDesign(design), env = scene.env, plan = scene.mode === 'plan';
    const rooms = takeoff(scene, sim);
    const leak = S.LEAKS[env.leak] || S.LEAKS.none;
    const area = rooms.reduce((a, r) => a + r.area, 0), volume = rooms.reduce((a, r) => a + r.volume, 0), outside = rooms.reduce((a, r) => a + r.outside, 0);
    // the leaks, storey by storey (levelsOf); ela, fans, viaFloor: the building's, or the one storey's
    const lv = levelsOf(rooms, scene, sim, leak), one = lv.length === 1, under = lv[0].under;
    const crawlLv = lv.findIndex((e) => e.crawl), crawlK = crawlLv >= 0 ? lv[crawlLv].k : -1;      // (the storey over a crawl space of its own)
    const ela = one ? lv[0].ela : lv.reduce((a, e) => a + e.ela, 0);
    // storeys joined by wells (S.stackShift): what the column moves on the winter design day with no clip, storey by
    // storey; shellLoss carries it to another temperature difference by the cracks' own law
    const stackRef = one ? null : S.stackShift(scene, sim, D.heat.tin, D.heat.tout, lv.map(() => Infinity));
    const faces = [], units = [];
    let earth = 0;      // W/K to the ground: a basement's walls under the ground and its floor
    // by the floor area: kept apart from what is drawn, since the year's sum runs them by the hours the building is occupied
    const ins = inside(rooms, D);
    for (const rm of rooms) {
      for (const p of rm.pieces) {
        const m = S.MATERIALS[p.mat] || S.MATERIALS.insulated;
        // (a basement's walls, windows and doors get no sun, but for a walk-out side)
        const dark = p.below && !p.walkout;
        if (p.wallArea > 0) faces.push({ r: p.r, area: p.wallArea, ox: p.ox, oy: p.oy, glass: 0, takes: dark ? 0 : m.sun == null ? 0.6 : m.sun });
        for (const k of Object.keys(p.doors)) { const e = p.doors[k]; faces.push({ r: 1 / e.c, area: e.area, ox: p.ox, oy: p.oy, glass: dark ? 0 : e.sun, takes: dark || e.sun > 0 ? 0 : 0.6 }); }
        for (const g of Object.keys(p.windows)) faces.push({ r: 1 / p.glass[g].c, area: p.windows[g], ox: p.ox, oy: p.oy, glass: dark ? 0 : p.glass[g].sun, takes: 0 });
        if (p.buried > 0) earth += S.wallBelowU(p.r + 1 / FILM_STILL, 0, p.zf) * p.zf * p.buried;
      }
      if (rm.ground) earth += rm.ground.ua;
      for (const d of rm.units) units.push(d);
    }
    const people = ins.kept.people, peopleWater = ins.kept.water, equipment = ins.kept.equipment;      // (what is drawn, less what is set to be left out)
    let store = AIR.rhoCp * volume;
    for (const e of lv) { const sm = e.sim; if (sm.massC && sm.roomOf) { const cell = sm.dx * sm.dx * e.depth; for (let c = 0; c < sm.massC.length; c++) if (sm.roomOf[c] >= 0 && sm.massC[c] > 0) store += sm.massC[c] * cell; } }
    return {
      design: D, faces, still: rooms.reduce((a, rm) => a + uCeilOf(rm) * rm.ceilArea + (rm.ground || (crawlK >= 0 && (rm.storey || 0) === crawlK && rm.floor.crawl) ? 0 : floorOf(rm)), 0), earth,
      // (a crawl space of its own: its parts, the share of that storey's leak air that comes up through it, and which storey: crawlTerms)
      crawl: crawlLv >= 0 ? { parts: lv[crawlLv].crawl, air: lv[crawlLv].crawlAir, level: crawlLv, damp: env.ground === 'damp' } : null, tDeep: env.tground == null ? 10 : env.tground, ela, fans: one ? lv[0].fans : Math.sqrt(lv.reduce((a, e) => a + e.fans * e.fans, 0)),
      // (the damp ground's air is the lowest storey's: its share of all the leak air goes by that storey's part of the cracks)
      viaFloor: lv[0].viaFloor, ground: under && env.ground === 'damp' ? { share: under.air * (one || !(ela > 0) ? 1 : lv[0].ela / ela), t: env.tground == null ? 10 : env.tground } : null,
      levels: lv.map((e, j) => ({ ela: e.ela, fans: e.fans, viaFloor: e.viaFloor, stack: stackRef ? stackRef[e.k] : 0 })), storeys: S.storeysAbove(scene), stackAt: Math.abs(D.heat.tin - D.heat.tout),
      vent: ventilation(rooms, D, sim, ins), people, peopleWater, equipment, units, area, volume, outside, store, rooms: rooms.length,
      byArea: { people: ins.people, water: ins.water, lights: ins.lights, plugs: ins.plugs }, inside: ins,
    };
  }
  // What the shell passes for each degree between indoors and outdoors, W/K, with this wind and this many degrees
  // between them (the air leaks go by both). ua: through walls, glass, doors, ceiling and floor; leakFlow: m3/s.
  // ventShare: the share of the ventilation air that runs (1 when left out; 0 for an hour it is off).
  function shellLoss(sh, dT, wind, ventShare) {
    const ho = FILM_STILL + FILM_PER_SPEED * wind;
    let ua = sh.still;
    for (const f of sh.faces) ua += f.area / (1 / FILM_STILL + f.r + 1 / ho);
    let q = 0, leaks = 0;      // (storey by storey: each has its own cracks and fans, and the lowest the air that comes up through its floor)
    const levels = sh.levels || [{ ela: sh.ela, fans: sh.fans, viaFloor: sh.viaFloor }], naturals = levels.map((e) => S.leakFlow(e.ela, dT, wind, sh.storeys));
    // (storeys joined by wells: the column's air at this temperature difference, held so that no storey's one-way air is more than twice its natural flow)
    let stack = null;
    if (sh.stackAt > 0 && dT !== 0 && levels.some((e) => e.stack)) {
      const k = Math.sign(dT) * Math.pow(Math.abs(dT) / sh.stackAt, 0.65);
      let f = 1;
      levels.forEach((e, j) => { const N = Math.abs(e.stack * k); if (N > 2 * naturals[j]) f = Math.min(f, 2 * naturals[j] / N); });
      stack = levels.map((e) => e.stack * k * f);
    }
    const flows = [];      // (m3/s through each storey's cracks)
    levels.forEach((e, j) => { const natural = Math.max(0, naturals[j] + (stack ? stack[j] / 2 : 0)), f = Math.sqrt(natural * natural + e.fans * e.fans); q += f; flows.push(f); leaks += AIR.rhoCp * f * e.viaFloor; });
    const vent = AIR.rhoCp * sh.vent.flow * (1 - sh.vent.keepHeat) * (ventShare == null ? 1 : ventShare);
    return { ua, leakFlow: q, flows, leaks, vent, total: ua + leaks + vent };
  }
  // A crawl space of its own in the year's sum and the load line (sh.crawl). At these temperatures it comes to rest
  // (S.crawlBalance), and the rooms lose through the floor over it, less what the leak air that comes up through
  // that floor brings back: loss = k (tin - tout) - gain, W. k: W/K to the outdoor air (through the crawl space's
  // walls and with the air through its vents); gain: what the ground gives, W (it is warmer than outdoors in
  // winter). flow: m3/s through the cracks of the storey over it (shellLoss's flows[sh.crawl.level]).
  // -> { loss, k, gain, T, w, rh }, or null where there is none
  function crawlTerms(sh, tin, tout, wind, tDeep, flow, wOut) {
    const c = sh.crawl;
    if (!c) return null;
    const tnear = S.groundNear({ tground: tDeep == null ? sh.tDeep : tDeep, tout }), qUp = Math.max(0, flow || 0) * c.air;
    const b = S.crawlBalance(c.parts, { tin, tout, tnear, wind, qUp, wOut, damp: c.damp }), uaF = c.parts.uaFloor, up = AIR.rhoCp * qUp, sum = uaF + b.gA + b.gV + b.gE;
    if (!(sum > 0)) return { loss: 0, k: 0, gain: 0, T: b.T, w: b.w, rh: b.rh };
    const k = uaF * (b.gA + b.gV + b.gE - up) / sum, gain = b.gE * (uaF + up) / sum * (tnear - tout);
    return { loss: k * (tin - tout) - gain, k, gain, T: b.T, w: b.w, rh: b.rh };
  }
  // What a basement loses to the ground, W (sh.earth: W/K through its walls under the ground and its floor): the
  // ground near the surface is S.groundNear for this outdoor temperature and the deep ground's (sh.tDeep: the
  // layout's setting; the year's sum hands in the year's own average).
  function groundLoss(sh, tin, tout, tDeep) {
    return sh.earth > 0 ? sh.earth * (tin - S.groundNear({ tground: tDeep == null ? sh.tDeep : tDeep, tout })) : 0;
  }
  // The sun's heat that reaches indoors, W. direct: its strength on a face square to it, coming from `from`
  // (degrees round from north) at `height` degrees up; spread: light from the sky and the ground on an upright
  // face, the same on every side. Glass lets its share through; a wall or door passes on what its sun-warmed
  // face does not lose to the outdoor air.
  function shellSun(sh, direct, from, height, spread, wind) {
    const ho = FILM_STILL + FILM_PER_SPEED * wind, a = from * Math.PI / 180, e = height * Math.PI / 180, lx = -Math.sin(a), ly = Math.cos(a);
    const beam = direct > 0 && height > 0 ? direct * Math.cos(e) : 0;
    let g = 0;
    for (const f of sh.faces) {
      const on = beam * Math.max(0, -(lx * f.ox + ly * f.oy)) + (spread > 0 ? spread : 0);
      if (!(on > 0)) continue;
      g += f.glass ? f.glass * f.area * on : f.area / (1 / FILM_STILL + f.r + 1 / ho) * f.takes * on / ho;
    }
    return g;
  }

  // The report as a table of text, for a spreadsheet: one row a room, then the whole building. Heat in the units asked for.
  function csv(rep, us) {
    const k = us ? 3.412142 : 1, u = us ? 'BTU/h' : 'W', a = us ? 10.7639 : 1, au = us ? 'sq ft' : 'm2', f = us ? 2118.88 : 1000, fu = us ? 'CFM' : 'L/s';
    const cols = [['walls', 'Walls'], ['windows', 'Windows'], ['doors', 'Doors'], ['ceiling', 'Ceiling'], ['floor', 'Floor'], ['leaks', 'Air leaks'], ['vent', 'Ventilation air']];
    const extra = [['sunGlass', 'Sun through glass'], ['sunWalls', 'Sun on walls'], ['people', 'People'], ['lights', 'Lights'], ['equipment', 'Equipment']];
    const head = ['Room', 'Floor area, ' + au].concat(cols.map((c) => 'Heating: ' + c[1] + ', ' + u), ['Heating load, ' + u, 'Heating air, ' + fu],
      cols.concat(extra).map((c) => 'Cooling: ' + c[1] + ', ' + u), ['Cooling load (sensible), ' + u, 'Cooling moisture (latent), ' + u, 'Cooling air, ' + fu]);
    const row = (name, area, h, c) => [name, (area * a).toFixed(0)].concat(cols.map((x) => Math.round(h[x[0]] * k)), [Math.round(h.total * k), Math.round(h.flow * f)],
      cols.concat(extra).map((x) => Math.round(c[x[0]] * k)), [Math.round(c.total * k), Math.round(c.latent * k), Math.round(c.flow * f)]);
    const q = (v) => (/[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
    return [head].concat(rep.rooms.map((r) => row(r.label || r.name, r.area, r.heat, r.cool)), [row('Whole building', rep.area, rep.heat, rep.cool)]).map((r) => r.map(q).join(',')).join('\r\n') + '\r\n';
  }

  return { DEFAULTS, VENT, VENT_VIA, USE, HOURS, LEAD, cleanDesign, ventilation, inside, occupied, settings, roomName, takeoff, report, csv, unitMost, shell, shellLoss, shellSun, groundLoss, crawlTerms };
});

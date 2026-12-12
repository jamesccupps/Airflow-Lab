// Airflow Lab, choosing the equipment: the loads report's numbers set against what heats and cools the layout.
// No DOM: runs in the browser and in Node.
//
//   - The size to pick: the nearest standard size at or above each load (in tons of cooling, 12,000 BTU/h),
//     and how what is in the layout compares with it: short, about right, or much more than it needs.
//   - The heating load line: what the building needs at each outdoor temperature, from the same shell the
//     loads report measures (Loads.shell, with the winter design day's wind and indoor temperature), against what
//     the heat pumps can give at that temperature (their data sheets; a unit with no sheet gives its size in any
//     weather). Where the two cross is the balance point: colder than that the heat pumps alone fall short and
//     other heat (gas, electric) has to make up the difference.
//   - The air for each room: what carries its load at the usual supply temperatures (the loads report's own
//     figure), against what its registers and units move now.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./sim.js') : root.AirSim, node ? require('./scene.js') : root.AirScene, node ? require('./loads.js') : root.AirLoads, node ? require('./season.js') : root.AirSeason);
  if (node) module.exports = api; else root.AirSizing = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (AirSim, S, Loads, Season) {
  'use strict';
  const TON = 3516.85;      // W in a ton of cooling (12,000 BTU/h)
  // The sizes heating and cooling equipment comes in, tons: house sizes by the half ton, then the usual commercial steps.
  const SIZES = [0.5, 0.75, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7.5, 10, 12.5, 15, 20, 25, 30, 40, 50];
  // How much more than the load is "much more than it needs": cooling equipment that is far too big runs in short
  // turns and dries the air poorly; heating has more room.
  const OVER = { heat: 1.5, cool: 1.25 }, SHORT = 0.98;
  // The smallest standard size that gives at least w watts; past the biggest, the next 10 tons up.
  function pickSize(w) {
    if (!(w > 0)) return { tons: 0, w: 0 };
    for (const t of SIZES) if (t * TON >= w * (1 - 1e-9)) return { tons: t, w: t * TON };
    const t = 10 * Math.ceil(w / TON / 10 - 1e-9);
    return { tons: t, w: t * TON };
  }
  // 'short', 'right' or 'over': what is there against the load.
  const verdict = (have, load, over) => (!(load > 0) ? 'none' : have < SHORT * load ? 'short' : have > over * load ? 'over' : 'right');

  // The building's heating load line. need(t): W of heat to hold the winter indoor temperature with t outdoors,
  // with no credit for people, equipment or sun (as the winter design day has none). tfree: the outdoor temperature
  // at which the people and equipment switched on would hold it alone.
  function loadLine(scene, sim, design) {
    const sh = Loads.shell(scene, sim, design), D = sh.design, tin = D.heat.tin, wind = D.heat.wind;
    // (with what a basement loses to the ground, and what the floor over a crawl space of its own loses to it)
    const need = (t) => { if (!(t < tin)) return 0; const L = Loads.shellLoss(sh, tin - t, wind), ct = sh.crawl ? Loads.crawlTerms(sh, tin, t, wind, null, L.flows[sh.crawl.level]) : null; return L.total * (tin - t) + Math.max(0, Loads.groundLoss(sh, tin, t)) + (ct ? ct.loss : 0); };
    const gains = sh.people + sh.equipment + sh.byArea.people + sh.byArea.lights + sh.byArea.plugs;
    let tfree = tin;
    if (gains > 0) { let lo = tin - 60, hi = tin; for (let k = 0; k < 50; k++) { const m = (lo + hi) / 2; if (need(m) > gains) lo = m; else hi = m; } tfree = (lo + hi) / 2; }
    return { tin, tdesign: D.heat.tout, wind, need, gains, tfree, units: sh.units };
  }
  // What heats the layout, by outdoor temperature. pumps(t): the heat pumps alone, W; other: gas and electric heat,
  // which give the same in any weather.
  function heatPlant(units) {
    // (a unit set to cool only heats nothing)
    const P = Season.plant(units.filter((d) => !((d.kind === 'heatpump' || d.kind === 'ahu') && d.mode === 'cool'))), hot = P.pumps.filter((p) => p.heat);
    const pumps = (t) => hot.reduce((a, p) => a + S.heatPumpMost(p.hp, true, t), 0);
    return { n: hot.length, sheets: hot.filter((p) => p.hp.heat).length, gas: P.gas, electric: P.electric, other: P.gas + P.electric, wood: P.wood, pumps, all: (t) => pumps(t) + P.gas + P.electric };
  }
  // The outdoor temperature at which what the equipment gives is just what the building needs, between lo and hi
  // (cap and need are functions of the outdoor temperature). null: it gives enough all the way down to lo.
  // (Need falls to nothing at the indoor temperature, so with any capacity at all the two cross somewhere below it.)
  function balancePoint(need, cap, lo, hi) {
    if (cap(lo) >= need(lo)) return null;
    if (!(cap(hi) > need(hi))) return hi;
    let a = lo, b = hi;
    for (let k = 0; k < 60; k++) { const m = (a + b) / 2; if (cap(m) >= need(m)) b = m; else a = m; }
    return (a + b) / 2;
  }

  // Everything the Loads window's "Choosing the equipment" shows. rep: Loads.report of the same layout and design.
  // opts.us: the points of the line stand at every 5 F rather than every 2.5 C.
  function choose(scene, sim, design, rep, opts) {
    rep = rep || Loads.report(scene, sim, design);
    const D = rep.design, line = loadLine(scene, sim, D), plant = heatPlant(line.units);
    const heatLoad = rep.heat.total, coolSens = rep.cool.total, coolLat = rep.cool.latent, coolLoad = coolSens + coolLat;
    const td = line.tdesign, tin = line.tin, pumpsAt = plant.pumps(td);
    // the line, every 2.5 K from 5 K below the design temperature up to indoors, with the design temperature itself
    const pts = [];
    const add = (t) => pts.push({ t, need: line.need(t), pumps: plant.pumps(t), all: plant.all(t) });
    const usu = !!(opts && opts.us), toU = (t) => (usu ? t * 1.8 + 32 : t), fromU = (v) => (usu ? (v - 32) / 1.8 : v), step = usu ? 5 : 2.5;
    for (let v = Math.floor(toU(td - 5) / step) * step; fromU(v) < tin - 1e-9; v += step) if (Math.abs(fromU(v) - td) > 0.3) add(fromU(v));
    add(tin); add(td);
    pts.sort((a, b) => a.t - b.t);
    const balance = plant.n ? balancePoint(line.need, plant.pumps, pts[0].t, tin) : null;
    // the air for each room: what would carry its load, what its registers and its own units move now
    const gets = new Map();
    const give = (k, r, q) => { if (r >= 0 && q > 0) gets.set(k + ':' + r, (gets.get(k + ':' + r) || 0) + q); };
    for (const st of S.storeySims(scene, sim)) {      // (storey by storey: each has its own ducts and units)
      const sm = st.sim, net = sm.ductNet;
      // (by where each register is on the plan: with 3D air its cells are the 3D grid's, not this one's)
      const roomAt = (o) => { const c = sm.cellAt(o.x, o.y); return c >= 0 ? sm.roomOf[c] : -1; };
      for (const sys of (net && net.systems) || []) for (const t of sys.sup.terms) if (t.Q > 0 && t.here !== false) give(st.k, roomAt(t.own ? sys.unit : t.dev || t.node), t.Q);      // (a register on another storey is counted there)
      for (const d of st.scene.devices) {
        if (!d.on || (d.kind !== 'heatpump' && d.kind !== 'ahu') || (net && net.byDev.has(d.id))) continue;      // (a unit with ducts gives its air at its registers)
        give(st.k, roomAt(d), d.thru || 0);
      }
    }
    const rooms = rep.rooms.map((r) => {
      const air = Math.max(r.heat.flow || 0, r.cool.flow || 0), has = gets.get((r.storey || 0) + ':' + r.index) || 0, own = (r.units || []).some((u) => !u.ducted);      // (own: it has a heater or cooler of its own, which needs no supply air)
      return { index: r.index, storey: r.storey || 0, storeyName: r.storeyName || '', label: r.label || r.name, name: r.name, heat: r.heat.total, cool: r.cool.total + r.cool.latent, airHeat: r.heat.flow || 0, airCool: r.cool.flow || 0, air, gets: has,
        verdict: !(air > 0) ? 'none' : !(has > 0) ? (own ? 'own' : 'nothing') : has < 0.9 * air ? 'short' : has > 1.5 * air ? 'over' : 'right' };
    });
    return {
      heat: { load: heatLoad, size: pickSize(heatLoad), have: rep.canHeat, pumps: pumpsAt, other: plant.other, verdict: verdict(rep.canHeat, heatLoad, OVER.heat) },
      cool: { load: coolLoad, sensible: coolSens, latent: coolLat, size: pickSize(coolLoad), have: rep.canCool, verdict: verdict(rep.canCool, coolLoad, OVER.cool) },
      line: { tin, tdesign: td, tfree: line.tfree, gains: line.gains, points: pts, balance, pumps: plant.n, sheets: plant.sheets, pumpsAtDesign: pumpsAt, backup: Math.max(0, heatLoad - pumpsAt), other: plant.other,
        share: heatLoad > 0 ? Math.min(1, pumpsAt / heatLoad) : 0 },
      rooms, airIn: rooms.reduce((a, r) => a + r.gets, 0), airNeed: rooms.reduce((a, r) => a + r.air, 0),
    };
  }

  return { TON, SIZES, OVER, SHORT, pickSize, verdict, loadLine, heatPlant, balancePoint, choose };
});

// Headless checks of ceilings, attics and roofs on a building drawn from above: node test/roof.test.js
// (air and walls are in physics.test.js, 3D air in physics3d.test.js, equipment in devices.test.js)
'use strict';
const path = require('path');
const { AIR, FILM_STILL, GRAV, L_FUS } = require(path.join(__dirname, '..', 'js', 'sim.js'));
const S = require(path.join(__dirname, '..', 'js', 'scene.js'));
const S3 = require(path.join(__dirname, '..', 'js', 'scene3.js'));
const Roof = S.Roof;
const DT = S.SIM_DT;

let failed = 0;
function check(name, ok, detail) {
  console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail ? '  (' + detail + ')' : ''));
  if (!ok) failed++;
}
// A house of one room, 6 m by 4 m inside lines, heated by a thermostat heater.
const house = (env, roof, more) => {
  const s = S.newScene('plan');
  s.env = Object.assign(s.env, { tout: 0, tinit: 20, wind: 0, mass: 'none', ceiling: 'r38' }, env || {});
  s.roof = Object.assign({ kind: 'gable', pitch: 6, ridge: 'auto', over: 0.4, vent: 'code' }, roof || {});
  S.addRoom(s, 3, 2, 9, 6, 'insulated', 0.2);
  S.addDevice(s, 'heater', 3.4, 4, 0, { power: 4000, tstat: true, setpoint: 20 });
  if (more) more(s);
  return S.normalize(s);
};
const run = (scene, sim, seconds) => { let Dt = 5; const end = sim.time + seconds; while (sim.time < end) Dt = S.fastForward(sim, Math.min(Dt, 120), scene); };
const roomT = (sim) => { let t = 0; const c = sim.rooms[0]; for (let k = 0; k < c.length; k++) t += sim.T[c[k]]; return t / c.length; };

console.log('R1. a ceiling with no roof drawn loses heat to the outdoor air');
{
  const scene = house({ ceiling: 'r19' }, { kind: 'none' }), sim = S.createSim(scene);
  run(scene, sim, 6 * 3600);
  const st = S.roomStats(scene, sim, 0), R = sim.planRoof;
  const hand = st.area * (st.temp - 0) / (3.3 + 2 / FILM_STILL);
  check('heat up through it = area x temperature difference / (R + two air films)', Math.abs(-st.ceilingLoss / hand - 1) < 0.01, `${(-st.ceilingLoss).toFixed(1)} W, by hand ${hand.toFixed(1)} W over ${st.area.toFixed(1)} m2`);
  check('the roof model is handed exactly that heat', Math.abs(R.ceilW / -st.ceilingLoss - 1) < 0.03 && R.E.ceil > 0, `${R.ceilW.toFixed(1)} W arriving; ${(R.E.ceil / 3.6e6).toFixed(2)} kWh in 6 h`);
  const scene2 = house({ ceiling: 'none' }, { kind: 'none' }), sim2 = S.createSim(scene2);
  run(scene2, sim2, 3600);
  check('a heated room above: nothing is lost', S.roomStats(scene2, sim2, 0).ceilingLoss === 0 && sim2.topCells.length === 0);
}

console.log('R2. the shape of a roof');
{
  const scene = house({}, { kind: 'gable', pitch: 6, over: 0.4 }), sim = S.createSim(scene), R = sim.planRoof, Z = R.zones[0];
  // the building is 6.2 m by 4.2 m over its walls; the ridge runs the long way, over the 4.2 m span
  const rise = 0.5 * 2.1 + Roof.HEEL;
  check('a 6-in-12 gable rises half its run to the ridge', Math.abs(Z.height - rise) < 0.06 && R.ridge === 'x', `ridge ${Z.height.toFixed(2)} m above the ceiling, by hand ${rise.toFixed(2)} m`);
  const vol = 6.2 * (4.2 * 0.5 * 2.1 / 2 + 4.2 * Roof.HEEL);
  check('attic volume = triangle x length', Math.abs(Z.volume / vol - 1) < 0.04, `${Z.volume.toFixed(2)} m3, by hand ${vol.toFixed(2)} m3`);
  let eave = 0, area = 0;
  for (const c of R.cells) { if (R.cover[c] === 2) eave++; area += R.sec[c]; }
  const slope = 7.0 * 5.0 * Math.sqrt(1.25);
  check('eaves reach 0.4 m past the walls all round; slope area = plan area / cos(pitch)', Math.abs(eave * 0.01 - (7.0 * 5.0 - 6.2 * 4.2)) < 0.3 && Math.abs(area * 0.01 / slope - 1) < 0.02, `eaves ${(eave * 0.01).toFixed(2)} m2, roof ${(area * 0.01).toFixed(1)} m2 on the slope (by hand ${slope.toFixed(1)})`);
  const hip = S.createSim(house({}, { kind: 'hip', pitch: 6 })).planRoof, flat = S.createSim(house({}, { kind: 'flat' })).planRoof, shed = S.createSim(house({}, { kind: 'shed', pitch: 3 })).planRoof;
  check('hip, shed and flat roofs', Math.abs(hip.zones[0].height - rise) < 0.06 && hip.zones[0].volume < 0.9 * Z.volume && flat.zones.length === 0 && flat.cells.length === R.cells.length && Math.abs(shed.zones[0].height - (0.25 * 4.2 + Roof.HEEL)) < 0.06,
    `hip attic ${hip.zones[0].volume.toFixed(1)} m3 (gable ${Z.volume.toFixed(1)}); shed high side ${shed.zones[0].height.toFixed(2)} m; flat roof has no attic`);
  const back = S.normalize(JSON.parse(JSON.stringify(scene)));
  const ft = JSON.parse(JSON.stringify(scene)); S.convertGrid(ft, 'ft');
  check('roof settings survive saving, opening and a change of units', JSON.stringify(back.roof) === JSON.stringify(scene.roof) && Math.abs(ft.roof.over - 0.4064) < 1e-6, `eaves ${scene.roof.over} m -> ${ft.roof.over} m (16 in)`);
}

console.log('R3. a vented attic in winter settles where its heat flows balance');
{
  const scene = house({ ceiling: 'r19', wind: 0 }, { kind: 'gable', pitch: 6, over: 0.4, vent: 'code' }), sim = S.createSim(scene), R = sim.planRoof, Z = R.zones[0];
  run(scene, sim, 24 * 3600);
  const tr = roomT(sim), ta = R.zoneT[0];
  // by hand: ceiling in = deck out + vents out + end walls out
  const roomArea = sim.rooms[0].length * 0.01, UAceil = roomArea / (3.3 + 2 / FILM_STILL);
  const deckU = 1 / (1 / FILM_STILL + Roof.DECK.rsi + 1 / FILM_STILL), UAdeck = 6.2 * 4.2 * Math.sqrt(1.25) * deckU;
  const UAend = (2 * (4.2 * 1.05 / 2) + 2 * (6.2 + 4.2) * Roof.HEEL) / (0.35 + 2 / FILM_STILL);
  let hand = 5;
  for (let it = 0; it < 40; it++) {
    const q = 0.6 * (Z.ventArea / 2 / Math.SQRT2) * Math.sqrt(2 * GRAV * Z.height * hand / (273.15 + hand / 2));
    hand = 0.5 * hand + 0.5 * UAceil * tr / (UAceil + UAdeck + UAend + AIR.rhoCp * q);
  }
  check('attic temperature matches the hand balance', Math.abs(ta - hand) < 0.25, `${ta.toFixed(2)} C, by hand ${hand.toFixed(2)} C (room ${tr.toFixed(1)} C, outdoors 0 C)`);
  check('the stack effect moves air through the vents', Z.flow > 0.002 && Z.flow < 0.05, `${(Z.flow * 2118.88).toFixed(0)} CFM through ${(Z.ventArea * 1e4).toFixed(0)} cm2 of vent, ${(Z.flow * 3600 / Z.volume).toFixed(1)} air changes an hour`);
  // wind adds to it; shut vents nearly stop it
  const windy = house({ ceiling: 'r19', wind: 4 }, { vent: 'code' }), sw = S.createSim(windy); run(windy, sw, 12 * 3600);
  const shut = house({ ceiling: 'r19', wind: 0 }, { vent: 'sealed' }), ss = S.createSim(shut); run(shut, ss, 24 * 3600);
  check('wind flushes the attic harder; with no vents it runs warmer', sw.planRoof.zones[0].flow > 3 * Z.flow && ss.planRoof.zoneT[0] > ta + 0.05 && sw.planRoof.zoneT[0] < ta,
    `attic ${sw.planRoof.zoneT[0].toFixed(2)} C in a 9 mph wind (${(sw.planRoof.zones[0].flow * 2118.88).toFixed(0)} CFM), ${ta.toFixed(2)} C in still air, ${ss.planRoof.zoneT[0].toFixed(2)} C unvented`);
}

console.log('R4. the roof keeps its heat books');
{
  const scene = house({ tout: -7, ceiling: 'bare', wind: 2, snowStart: 0.25 }, { vent: 'sealed' }), sim = S.createSim(scene), R = sim.planRoof;
  const e0 = R.energy(), w0 = R.totals();
  run(scene, sim, 6 * 3600);
  const e1 = R.energy(), w1 = R.totals();
  const stored = (e1.heat - e0.heat) + (e1.latent - e0.latent), net = R.E.ceil + R.E.duct - R.E.out;
  check('heat in through the ceiling - heat out to the weather = heat stored + heat that melted snow', Math.abs(stored - net) < 1e-6 * Math.abs(R.E.ceil), `in ${(R.E.ceil / 1e6).toFixed(2)} MJ, out ${(R.E.out / 1e6).toFixed(2)} MJ, melting ${((e1.latent - e0.latent) / 1e6).toFixed(2)} MJ, stored ${((e1.heat - e0.heat) / 1e6).toFixed(2)} MJ`);
  const before = w0.snow + w0.ice + w0.water, after = w1.snow + w1.ice + w1.water + w1.runoff;
  check('water is neither made nor lost: snow at the start = snow + ice + water + run-off', Math.abs(after / before - 1) < 1e-9, `${before.toFixed(1)} kg at the start; now ${w1.snow.toFixed(1)} snow, ${w1.ice.toFixed(1)} ice, ${w1.water.toFixed(2)} water, ${w1.runoff.toFixed(1)} run off`);
}

console.log('R5. snow on a roof over a warm attic: melt, and ice at the eaves');
{
  const go = (ceiling, vent) => {
    const scene = house({ tout: -7, ceiling, wind: 2, snowStart: 0.25 }, { vent }), sim = S.createSim(scene), R = sim.planRoof;
    run(scene, sim, 8 * 3600);
    let iceEave = 0, iceHouse = 0;
    for (const c of R.cells) { if (R.cover[c] === 2) iceEave += R.ice[c]; else iceHouse += R.ice[c]; }
    return { t: R.totals(), attic: R.zoneT[0], iceEave: iceEave * 0.01, iceHouse: iceHouse * 0.01 };
  };
  const bad = go('bare', 'sealed'), good = go('r38', 'open');
  check('bare ceiling, no vents: the snow melts over the house and freezes again on the eaves', bad.t.melted > 20 && bad.iceEave > 5 && bad.iceHouse < 0.02 * bad.iceEave && bad.attic > -1,
    `attic ${bad.attic.toFixed(1)} C; ${bad.t.melted.toFixed(0)} kg melted in 8 h; ${bad.iceEave.toFixed(1)} kg of ice on the eaves, ${bad.iceHouse.toFixed(2)} kg over the house; ${bad.t.runoff.toFixed(0)} kg dripped off`);
  check('R-38 ceiling and a well-vented attic: a cold roof, no melt', good.t.melted < 0.01 * bad.t.melted && good.attic < -4, `attic ${good.attic.toFixed(1)} C; ${good.t.melted.toFixed(2)} kg melted`);
  // snow insulates: the deck under it is warmer than a bare deck
  const bare = house({ tout: -7, ceiling: 'bare', wind: 2, snowStart: 0 }, { vent: 'sealed' }), sb = S.createSim(bare);
  run(bare, sb, 8 * 3600);
  check('a bare roof sheds the attic heat that snow holds in', sb.planRoof.zoneT[0] < bad.attic - 3 && sb.planRoof.totals().deckMax < 0, `attic ${sb.planRoof.zoneT[0].toFixed(1)} C with a bare roof, ${bad.attic.toFixed(1)} C under ten inches of snow`);
}

console.log('R6. sun on the roof');
{
  // flat roof, sun straight overhead: it absorbs its share of what falls on its area
  const fl = house({ tout: 20, tinit: 20, sun: 800, sunHeight: 87, sunFrom: 'S' }, { kind: 'flat', over: 0 }), sf = S.createSim(fl);
  run(fl, sf, 1800);
  const Rf = sf.planRoof, hand = Roof.DECK.sun * 800 * Math.sin(87 * Math.PI / 180) * Rf.cells.length * 0.01;
  check('a flat roof under a high sun absorbs 85% of what lands on it', Math.abs(Rf.sunW / hand - 1) < 0.001, `${Rf.sunW.toFixed(0)} W, by hand ${hand.toFixed(0)} W on ${(Rf.cells.length * 0.01).toFixed(1)} m2`);
  // gable, low winter sun from the south: the south slope takes it, the north slope is in shade
  const gb = house({ tout: 0, sun: 700, sunHeight: 25, sunFrom: 'S' }, { kind: 'gable', pitch: 8, ridge: 'x' }), sg = S.createSim(gb);
  run(gb, sg, 4 * 3600);
  const R = sg.planRoof;
  let south = 0, north = 0, ns = 0, nn = 0, sunS = 0, sunN = 0;
  for (const c of R.cells) { if (R.gy[c] < 0) { south += R.Td[c]; sunS += R.sunQ[c]; ns++; } else if (R.gy[c] > 0) { north += R.Td[c]; sunN += R.sunQ[c]; nn++; } }
  const th = Math.atan(8 / 12), cosInc = Math.cos(th) * Math.sin(25 * Math.PI / 180) + Math.sin(th) * Math.cos(25 * Math.PI / 180);
  check('a south slope faces a low south sun squarely; the north slope gets none', Math.abs(sunS / ns / (700 * cosInc / Math.cos(th)) - 1) < 0.01 && sunN === 0 && south / ns > north / nn + 10,
    `south slope ${(sunS / ns).toFixed(0)} W per m2 of plan (by hand ${(700 * cosInc / Math.cos(th)).toFixed(0)}), deck ${(south / ns).toFixed(1)} C; north slope deck ${(north / nn).toFixed(1)} C`);
  // a summer day: the attic runs far hotter than outdoors, and vents cool it
  const day = (vent) => { const sc = house({ tout: 30, tinit: 24, sun: 900, sunHeight: 65, sunFrom: 'S', ceiling: 'r19' }, { kind: 'gable', pitch: 6, vent }, (s) => { s.devices[0].power = -3000; s.devices[0].setpoint = 24; }); const sm = S.createSim(sc); run(sc, sm, 5 * 3600); return sm.planRoof; };
  const tight = day('sealed'), airy = day('open');
  check('a sunlit attic is far hotter than outdoors, less so when well vented', tight.zoneT[0] > 45 && airy.zoneT[0] < tight.zoneT[0] - 4 && airy.zoneT[0] > 32, `${tight.zoneT[0].toFixed(1)} C unvented, ${airy.zoneT[0].toFixed(1)} C well vented, 30 C outdoors`);
  // sun melts snow from above even on a cold roof over a cold attic
  const sn = house({ tout: -1, sun: 800, sunHeight: 40, sunFrom: 'S', snowStart: 0.1, ceiling: 'r38' }, { kind: 'gable', pitch: 6, ridge: 'x', vent: 'open' }), ssn = S.createSim(sn);
  run(sn, ssn, 4 * 3600);
  const Rs = ssn.planRoof; let sS = 0, sN = 0;
  for (const c of Rs.cells) { if (Rs.gy[c] < 0) sS += Rs.swe[c]; else if (Rs.gy[c] > 0) sN += Rs.swe[c]; }
  check('sun melts the snow on the sunny slope first', Rs.melted > 5 && sS < 0.97 * sN, `${Rs.melted.toFixed(1)} kg melted in 4 h; ${(sS * 0.01).toFixed(0)} kg left on the south slope, ${(sN * 0.01).toFixed(0)} kg on the north`);
}

console.log('R7. a flat roof: the ceiling insulation and the deck in series');
{
  const scene = house({ tout: 0, ceiling: 'r19', wind: 0 }, { kind: 'flat', over: 0 }), sim = S.createSim(scene), R = sim.planRoof;
  run(scene, sim, 24 * 3600);
  const st = S.roomStats(scene, sim, 0), hand = st.area * st.temp / (3.3 + 1 / FILM_STILL + Roof.DECK.rsi + 1 / FILM_STILL);
  check('heat up through it = area x temperature difference / (ceiling + deck + two films)', Math.abs(-st.ceilingLoss / hand - 1) < 0.02, `${(-st.ceilingLoss).toFixed(1)} W, by hand ${hand.toFixed(1)} W`);
  check('and all of it leaves through the roof', Math.abs(R.ceilW / hand - 1) < 0.03, `${R.ceilW.toFixed(1)} W into the deck`);
}

console.log('R8. ducts run through the attic');
{
  const build = (ins, where) => {
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: -8, tinit: 20, wind: 1, mass: 'none', ceiling: 'r38' });
    s.roof = { kind: 'gable', pitch: 6, ridge: 'auto', over: 0.4, vent: 'code' };
    S.addRoom(s, 3, 2, 10, 6, 'insulated', 0.2);
    const unit = S.addDevice(s, 'ahu', 3.6, 4, 0, { capacity: 4000, thru: 0.12, setpoint: 20, mode: 'heat' });
    const sp = S.Ducts.portPoint(unit, 'S');
    S.addRun(s, [[sp.x, sp.y], [9, 4]], { ins, where });
    S.addDevice(s, 'register', 9, 4, 180);
    return S.normalize(s);
  };
  const go = (ins, where) => { const sc = build(ins, where), sm = S.createSim(sc); run(sc, sm, 3 * 3600); return { sim: sm, R: sm.planRoof, sys: sm.ducts[0], u: sm.units[0] }; };
  const bare = go('none', 'attic'), r8 = go('r8', 'attic'), inside = go('none', 'in');
  check('a bare duct warms the attic; R-8 wrap keeps most of that heat in the duct', bare.R.zoneT[0] > r8.R.zoneT[0] + 1 && bare.sys.lossAttic > 4 * r8.sys.lossAttic && r8.sys.lossAttic > 5,
    `bare: ${bare.sys.lossAttic.toFixed(0)} W to the attic, attic ${bare.R.zoneT[0].toFixed(1)} C; R-8: ${r8.sys.lossAttic.toFixed(0)} W, attic ${r8.R.zoneT[0].toFixed(1)} C`);
  check('the attic gets exactly what the duct gives up', Math.abs(bare.R.zones[0].ductW / bare.sys.lossAttic - 1) < 0.02 && inside.sys.lossAttic === 0 && inside.R.zones[0].ductW === 0, `${bare.R.zones[0].ductW.toFixed(0)} W arriving in the attic`);
  check('heat lost to the attic has to be made up by the unit', bare.u.out > inside.u.out + 0.5 * bare.sys.lossAttic, `unit gives ${bare.u.out.toFixed(0)} W with the bare attic duct, ${inside.u.out.toFixed(0)} W with the duct indoors`);
}

console.log('R9. the roof under 3D air, with the attic kept at one temperature');
{
  const scene = house({ tout: -5, ceiling: 'r19', wind: 0 }, { kind: 'gable', pitch: 6, vent: 'code', air: 'still' });
  scene.air3d = true;
  const sim2 = S.createSim(scene), air = S3.create3(scene, sim2), R = sim2.planRoof;
  check('3D air and the flat picture share one roof', air.planRoof === R && R.zones.length === 1 && !R.airy && air.nz === air.nzR);
  const top = air.sz * (air.nz - 1);
  let given = 0;
  for (let k = 0; k < 3000; k++) {
    S.control(air, S3.DT3);
    for (let q = 0; q < air.sz; q++) if (air.topG[q] > 0) given += air.topG[q] * (air.T[top + q] - air.topT[q]) * S3.DT3;
    air.step(S3.DT3);
  }
  check('every joule that leaves through the 3D ceilings arrives in the attic', Math.abs((R.E.ceil + air.topJ.reduce((a, b) => a + b, 0)) / given - 1) < 0.01, `${(given / 1000).toFixed(1)} kJ in 300 s`);
  const st = S3.roomStats3(scene, sim2, air, 0);
  check('the room reports its ceiling loss, to the attic temperature', st.ceilingLoss < 0 && Math.abs(air.topT[air.cellAt(6, 4, 0.1) % air.sz] - R.zoneT[0]) < 1e-6, `losing ${(-st.ceilingLoss).toFixed(0)} W up to an attic at ${R.zoneT[0].toFixed(1)} C; ceiling air ${st.tempCeil.toFixed(1)} C, floor ${st.tempFloor.toFixed(1)} C`);
}

console.log('R10. the attic as part of the 3D air');
{
  // a minute of ordinary steps (counting the joules the attic air hands the roof), then fast-forward to two hours
  const attic3 = (env, roof) => {
    const scene = house(Object.assign({ tout: -5, ceiling: 'r19', wind: 0 }, env), Object.assign({ kind: 'gable', pitch: 6, vent: 'sealed' }, roof));
    scene.air3d = true;
    const sim2 = S.createSim(scene), air = S3.create3(scene, sim2), R = sim2.planRoof, lumped = R.zoneT[0];
    let given = 0;
    for (let k = 0; k < 200; k++) {
      S.control(air, S3.DT3);
      for (let q = 0; q < air.sz; q++) if (air.topG[q] > 0) given += air.topG[q] * (air.T[air.topCell[q]] - air.topT[q]) * S3.DT3;
      air.step(S3.DT3);
    }
    const books = (R.E.ceil + air.topJ.reduce((a, b) => a + b, 0)) / given, div = air.maxDivergenceError();
    let Dt = 5;
    while (air.time < 7200) Dt = S3.fastForward3(scene, sim2, air, Math.min(Dt, 300));
    return { scene, sim2, air, R, Z: R.zones[0], lumped, books, div, st: S3.roomStats3(scene, sim2, air, 0) };
  };
  const a = attic3({}, {});
  check('the grid goes on above the ceiling, and the attic is a room of its own in it', a.R.airy && a.air.nz > a.air.nzR && a.air.atticCells[0].length > 500 && a.air.rooms.length === a.sim2.rooms.length + 1, `${a.air.nzR} levels to the ceiling, ${a.air.nz - a.air.nzR} above it, ${a.air.atticCells[0].length} attic cells`);
  check('every joule the attic air gives the roof arrives in the decks', Math.abs(a.books - 1) < 0.01, `ratio ${a.books.toFixed(4)}`);
  check('the flow adds up with the ceiling and the roof inside the air', a.div < 2e-3, `worst ${a.div.toExponential(1)} 1/s`);
  check('a sealed attic settles near where the one-temperature model puts it', Math.abs(a.R.zoneT[0] - a.lumped) < 1.5, `${a.R.zoneT[0].toFixed(2)} C as moving air, ${a.lumped.toFixed(2)} C as one temperature`);
  const net = a.Z.ceilW + a.Z.deckW;
  check('its heat comes in through the ceiling and leaves through the roof and the end walls', a.Z.ceilW > 50 && a.Z.deckW < 0 && net > 0 && net < 0.25 * a.Z.ceilW, `${a.Z.ceilW.toFixed(0)} W in through the ceiling, ${(-a.Z.deckW).toFixed(0)} W out through the roof, ${net.toFixed(0)} W through the end walls`);
  check('the room reports that heat as its ceiling loss', a.st.ceilingLoss < 0 && Math.abs(-a.st.ceilingLoss / a.Z.ceilW - 1) < 0.15, `room losing ${(-a.st.ceilingLoss).toFixed(0)} W up`);
  const b = attic3({}, { vent: 'code' });
  check('vents are real openings: air goes through them and cools the attic', b.air.atticVents[0].length >= 3 && b.Z.flow > 0.002 && b.Z.ventW < 0 && b.R.zoneT[0] < a.R.zoneT[0], `${b.air.atticVents[0].length} openings, ${(b.Z.flow * 2118.88).toFixed(0)} CFM, bringing ${b.Z.ventW.toFixed(0)} W; attic ${b.R.zoneT[0].toFixed(2)} C against ${a.R.zoneT[0].toFixed(2)} C sealed`);
  const c = attic3({ ceiling: 'bare', tout: -6.667, snowStart: 0.254 }, {});
  const tot = c.R.totals();
  check('over a bare ceiling the attic warms past freezing and the snow melts from underneath', c.R.zoneT[0] > 0.5 && tot.melted > 1, `attic ${c.R.zoneT[0].toFixed(1)} C, ${tot.melted.toFixed(1)} kg melted in two hours`);
  check('the meltwater freezes at the cold eaves', tot.eaveIce > 0.1, `${tot.eaveIce.toFixed(2)} kg of ice on the eaves`);
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

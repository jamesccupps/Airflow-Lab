// Headless checks of what makes the app a tool for sizing a real building: the loads report (js/loads.js), room
// names, the large field, sizes that are typed, a blueprint under the drawing, ventilation air and design days
// from a weather file (js/weatherfile.js). node test/loads.test.js
// The report is hand sums from the drawing. Here each sum is done again, by hand, from the sizes the
// layout was drawn with, and one building is set against the running model.
'use strict';
const path = require('path');
const { AIR, FILM_STILL, FILM_PER_SPEED, psy } = require(path.join(__dirname, '..', 'js', 'sim.js'));
const S = require(path.join(__dirname, '..', 'js', 'scene.js'));
const Loads = require(path.join(__dirname, '..', 'js', 'loads.js'));

let failed = 0;
function check(name, ok, detail) {
  console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail ? '  (' + detail + ')' : ''));
  if (!ok) failed++;
}
const near = (a, b, tol) => Math.abs(a / b - 1) < (tol || 0.01);

// Two rooms side by side, walls 20 cm thick on the 10 cm grid: room A is 4.8 by 3.8 m inside, room B 3.8 by 3.8 m,
// the ceiling 2.5 m up. A has a double-pane window in its north wall and a single-pane one in its west wall
// (each 1.2 m wide and 1.2 m tall), B a door (0.9 m by 2.03 m) in its east wall.
const build = (env, more) => {
  const s = S.newScene('plan');
  s.env = Object.assign(s.env, { tout: -8.333, tinit: 21.111, wind: 0, rhOut: 50, rhIn: 40, mass: 'none', ceiling: 'r19', leak: 'leaky', floor: 'crawl' }, env || {});
  const a = S.addRoom(s, 2, 2, 7, 6, 'stud2x4', 0.2), b = S.addRoom(s, 7, 2, 11, 6, 'stud2x4', 0.2);
  if (more) more(s, a, b);
  return S.normalize(s);
};
const openings = (s, a, b) => {
  S.addOpening(s, a[0], 2.5, 1.2, 'window', false, 'double');
  S.addOpening(s, a[3], 2.0, 1.2, 'window', false, 'single');
  S.addOpening(s, b[1], 2.0, 0.9, 'door', false);
};
const WINTER = { tout: -8.333, tin: 21.111, wind: 0 }, dT = 21.111 + 8.333;
const film2 = 2 / FILM_STILL, Uwall = 1 / (film2 + 2.0), Udouble = 1 / (film2 + 1 / 4.9), Usingle = 1 / (film2 + 1 / 55), Udoor = 1 / (film2 + 1 / 3.0);
const areaA = 4.8 * 3.8, areaB = 3.8 * 3.8, glass = 1.2 * 1.2, door = 0.9 * 2.03;

console.log('L1. what is measured off the drawing');
{
  const scene = build({}, openings), sim = S.createSim(scene), rooms = Loads.takeoff(scene, sim);
  const A = rooms[0], B = rooms[1];
  const sumP = (r, f) => r.pieces.reduce((t, p) => t + f(p), 0), win = (r) => sumP(r, (p) => Object.values(p.windows).reduce((x, y) => x + y, 0));
  check('floor areas and volumes, inside the walls', near(A.area, areaA, 1e-6) && near(B.area, areaB, 1e-6) && near(A.volume, areaA * 2.5, 1e-6), `${A.area.toFixed(2)} and ${B.area.toFixed(2)} m2 (by hand ${areaA.toFixed(2)} and ${areaB.toFixed(2)})`);
  check('outside wall: three sides of each room, the wall between them left out', near(A.outside, 4.8 + 3.8 + 4.8, 1e-6) && near(B.outside, 3.8 * 3, 1e-6), `${A.outside.toFixed(2)} and ${B.outside.toFixed(2)} m (by hand 13.40 and 11.40)`);
  check('windows and a door by their own width and height, the wall less by that much', near(win(A), 2 * glass, 1e-6) && near(sumP(B, (p) => p.doorArea), door, 1e-6) && near(sumP(A, (p) => p.wallArea), 13.4 * 2.5 - 2 * glass, 1e-6) && near(sumP(B, (p) => p.wallArea), 11.4 * 2.5 - door, 1e-6),
    `${win(A).toFixed(2)} m2 of glass, a ${sumP(B, (p) => p.doorArea).toFixed(3)} m2 door, ${sumP(A, (p) => p.wallArea).toFixed(2)} and ${sumP(B, (p) => p.wallArea).toFixed(2)} m2 of wall`);
  const west = A.pieces.find((p) => p.ox < -0.5), east = B.pieces.find((p) => p.ox > 0.5), north = A.pieces.find((p) => p.oy < -0.5);
  check('each piece of outside wall knows which way it faces', !!west && !!east && !!north && west.windows.single > 0 && north.windows.double > 0 && east.doorArea > 0);
}

console.log('L2. the winter sums, by hand');
{
  const scene = build({}, openings), sim = S.createSim(scene), rep = Loads.report(scene, sim, { heat: WINTER });
  const A = rep.rooms[0].heat, B = rep.rooms[1].heat;
  const wallsA = Uwall * (13.4 * 2.5 - 2 * glass) * dT, winA = (Udouble + Usingle) * glass * dT, doorB = Udoor * door * dT;
  check('walls, windows and a door: area x U x the difference, with still-air films', near(A.walls, wallsA) && near(A.windows, winA) && near(B.doors, doorB) && B.windows === 0,
    `room A: walls ${A.walls.toFixed(0)} W (by hand ${wallsA.toFixed(0)}), windows ${A.windows.toFixed(0)} W (${winA.toFixed(0)}); room B: door ${B.doors.toFixed(0)} W (${doorB.toFixed(0)})`);
  const ceilA = areaA * dT / (3.3 + film2), floorA = areaA * dT * 0.75 / (0.35 + film2);
  check('ceiling and floor: R-19 overhead, a bare floor over a crawl space three quarters of the way to outdoors', near(A.ceiling, ceilA) && near(A.floor, floorA), `ceiling ${A.ceiling.toFixed(0)} W (by hand ${ceilA.toFixed(0)}), floor ${A.floor.toFixed(0)} W (${floorA.toFixed(0)})`);
  // leaks: 12 air changes an hour at 50 Pa -> a leakage area at 4 Pa -> the LBL model's flow; shared by length of outside wall;
  // half of it comes up through the floor, a quarter of the way to indoors, so it carries off 87.5% of what all-outdoor air would
  const vol = (areaA + areaB) * 2.5, ela = 12 * vol / 3600 * Math.pow(4 / 50, 0.65) / Math.sqrt(2 * 4 / AIR.rho) * 1e4, q = ela * Math.sqrt(0.000145 * dT) / 1000;
  const leakA = AIR.rhoCp * q * (13.4 / 24.8) * dT * 0.875;
  check('air leaks: the blower-door size, the LBL flow, shared by outside wall, arriving warmer through the floor', near(A.leaks, leakA) && near(rep.heat.leakFlow, q),
    `${(rep.heat.leakFlow * 1000).toFixed(1)} L/s for the building (by hand ${(q * 1000).toFixed(1)}), ${(q * 3600 / vol).toFixed(2)} air changes an hour; room A ${A.leaks.toFixed(0)} W (by hand ${leakA.toFixed(0)})`);
  const totalA = wallsA + winA + ceilA + floorA + leakA;
  check('a room\'s load is their sum, and the air to carry it follows', near(A.total, totalA) && near(A.flow, totalA / (AIR.rhoCp * 16.667), 1e-3) && near(rep.heat.total, A.total + B.total, 1e-9),
    `room A ${A.total.toFixed(0)} W (by hand ${totalA.toFixed(0)}), ${(A.flow * 2118.88).toFixed(0)} CFM at 30 F above the room; the building ${rep.heat.total.toFixed(0)} W`);
  // wind: the outdoor film gets better, 8.3 + 3.8 x speed
  const windy = Loads.report(scene, sim, { heat: { tout: -8.333, tin: 21.111, wind: 6.7 } }).rooms[0].heat, ho = FILM_STILL + FILM_PER_SPEED * 6.7;
  check('wind thins the outdoor film: glass loses more', near(windy.windows, (1 / (1 / FILM_STILL + 1 / 4.9 + 1 / ho) + 1 / (1 / FILM_STILL + 1 / 55 + 1 / ho)) * glass * dT) && windy.windows > 1.2 * A.windows,
    `${windy.windows.toFixed(0)} W through the two windows at 15 mph, ${A.windows.toFixed(0)} W in still air`);
  // a slab: so many watts per metre of outside wall and kelvin
  const slab = build({ floor: 'slab' }, openings), rs = Loads.report(slab, S.createSim(slab), { heat: WINTER });
  check('a slab loses at its edge: 1.26 W for every metre of outside wall and kelvin', near(rs.rooms[0].heat.floor, 1.26 * 13.4 * dT) && near(rs.rooms[1].heat.floor, 1.26 * 11.4 * dT),
    `${rs.rooms[0].heat.floor.toFixed(0)} and ${rs.rooms[1].heat.floor.toFixed(0)} W (by hand ${(1.26 * 13.4 * dT).toFixed(0)} and ${(1.26 * 11.4 * dT).toFixed(0)})`);
  const tight = build({ leak: 'none', ceiling: 'none', floor: 'none' }, openings), rt = Loads.report(tight, S.createSim(tight), { heat: WINTER });
  check('a heated room above and below and an airtight shell lose nothing that way, and the report says the shell is airtight', rt.heat.ceiling === 0 && rt.heat.floor === 0 && rt.heat.leaks === 0 && rt.notes.some((n) => /airtight/.test(n)));
}

console.log('L3. the summer sums, by hand');
{
  const scene = build({}, (s, a, b) => {
    openings(s, a, b);
    S.addDevice(s, 'person', 4, 4, 0); S.addDevice(s, 'person', 5, 4, 0);
    S.addDevice(s, 'appliance', 9, 4, 0, { power: 150 });
    S.addDevice(s, 'appliance', 9, 5, 0, { power: 500, on: false });
  });
  const sim = S.createSim(scene), SUMMER = { tout: 35, tin: 24, rhOut: 50, rhIn: 50, wind: 0, sun: 800, sunFrom: 'W', sunHeight: 30 };
  const rep = Loads.report(scene, sim, { cool: SUMMER }), A = rep.rooms[0].cool, B = rep.rooms[1].cool, dC = 11;
  // the sun, from the west and 30 degrees up, on an upright face that looks west: 800 x cos 30
  const I = 800 * Math.cos(Math.PI / 6), glassSun = 0.85 * glass * I, wallSun = Uwall * (3.8 * 2.5 - glass) * 0.6 * I / FILM_STILL;
  check('sun through glass: only the window that faces it, by what the glass lets through', near(A.sunGlass, glassSun) && B.sunGlass === 0, `${A.sunGlass.toFixed(0)} W through the single-pane west window (by hand ${glassSun.toFixed(0)}); nothing through the north one`);
  check('sun on a wall: what its warmed face passes on indoors', near(A.sunWalls, wallSun) && B.sunWalls < 1e-6, `${A.sunWalls.toFixed(0)} W through the west wall (by hand ${wallSun.toFixed(0)}); the east door and wall are in shade`);
  check('heat through walls, glass, ceiling and floor the other way round', near(A.walls, Uwall * (13.4 * 2.5 - 2 * glass) * dC) && near(A.windows, (Udouble + Usingle) * glass * dC) && near(A.ceiling, areaA * dC / (3.3 + film2)));
  check('people and the equipment that is switched on', A.people === 150 && B.equipment === 150 && A.equipment === 0, `${A.people} W from two people in room A, ${B.equipment} W of equipment in room B (the 500 W one is off)`);
  // moisture: the leak air's extra water, and what two people give off (1.4e-5 kg/s each), times the heat of evaporation
  const vol = (areaA + areaB) * 2.5, ela = 12 * vol / 3600 * Math.pow(4 / 50, 0.65) / Math.sqrt(2 * 4 / AIR.rho) * 1e4, q = ela * Math.sqrt(0.000145 * dC) / 1000;
  const latentA = AIR.rho * q * (13.4 / 24.8) * (psy.wFromRh(35, 0.5) - psy.wFromRh(24, 0.5)) * psy.L_VAP + 2 * 1.4e-5 * psy.L_VAP;
  check('moisture to take out: what the leak air and the people bring', near(A.latent, latentA), `${A.latent.toFixed(0)} W in room A (by hand ${latentA.toFixed(0)})`);
  const sumA = A.walls + A.windows + A.doors + A.ceiling + A.floor + A.leaks + A.sunGlass + A.sunWalls + A.people + A.equipment;
  check('a room\'s cooling load is the sum of its heat gains; the moisture is its own line', near(A.total, sumA, 1e-9) && near(A.flow, A.total / (AIR.rhoCp * 11.111), 1e-3));
}

console.log('L4. what the equipment can give on the design days');
{
  const scene = build({}, (s) => {
    S.addDevice(s, 'heatpump', 10.6, 4, 180, { mode: 'auto', sheet: S.SHEET_EXAMPLE() });
    S.addDevice(s, 'baseboard', 2.4, 4, 0, { power: 1500 });
    S.addDevice(s, 'heater', 4, 3, 0, { power: 1200, on: false });
  });
  const sim = S.createSim(scene), rep = Loads.report(scene, sim, { heat: { tout: -15, tin: 21.111, wind: 0 }, cool: { tout: 35, tin: 24 } });
  const B = 0.29307107;
  check('a heat pump is counted at what its data sheet gives at the design temperature', near(rep.rooms[1].canHeat, 19360 * B, 1e-3) && near(rep.rooms[1].canCool, 19000 * B, 1e-3),
    `${(rep.rooms[1].canHeat / B).toFixed(0)} BTU/h of heat at 5 F (sheet 19,360), ${(rep.rooms[1].canCool / B).toFixed(0)} BTU/h of cooling at 95 F (sheet 19,000)`);
  check('a baseboard by its size; a heater that is switched off counts for nothing', rep.rooms[0].canHeat === 1500 && near(rep.canHeat, 1500 + 19360 * B, 1e-3));
}

console.log('L5. room names, and the report as a spreadsheet');
{
  const scene = build({}, openings), sim = S.createSim(scene);
  S.nameRoom(scene, sim, 0, 'Shop floor'); S.nameRoom(scene, sim, 1, 'Office');
  S.nameRoom(scene, sim, 1, 'Front office');
  check('a room takes a name, and a new name replaces the old one', S.roomName(scene, sim, 0) === 'Shop floor' && S.roomName(scene, sim, 1) === 'Front office' && scene.roomTags.length === 2);
  scene.design = { heat: { tout: -20, tin: 20, wind: 3 }, cool: { tout: 33, sunFrom: 'SW' } };
  const again = S.normalize(JSON.parse(JSON.stringify(scene))), sim2 = S.createSim(again), d = Loads.cleanDesign(again.design);
  check('names and design days are saved with the layout', S.roomName(again, sim2, 0) === 'Shop floor' && d.heat.tout === -20 && d.heat.wind === 3 && d.cool.tout === 33 && d.cool.sunFrom === 'SW' && d.cool.tin === Loads.DEFAULTS.cool.tin);
  S.convertGrid(again, 'ft'); const sim3 = S.createSim(again);
  check('on the feet grid the names stay with their rooms', S.roomName(again, sim3, 0) === 'Shop floor' && S.roomName(again, sim3, 1) === 'Front office');
  S.nameRoom(scene, sim, 0, '');
  const rep = Loads.report(scene, sim, {}), rows = Loads.csv(rep, true).trim().split('\r\n');
  check('a room with no name goes by its number; the spreadsheet has a row a room and one for the building', rep.rooms[0].name === 'Room 1' && rows.length === 4 && rows[1].startsWith('Room 1,') && rows[2].startsWith('Front office,') && rows[3].startsWith('Whole building,') && rows[0].split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).length === rows[3].split(',').length,
    `${rows.length - 1} rows of ${rows[3].split(',').length} columns`);
  const open = build({}, (s, a) => { S.addOpening(s, a[0], 2.5, 1.2, 'window', true, 'double'); }), ro = Loads.report(open, S.createSim(open), {});
  check('a window standing open is counted as shut, and the report says so', ro.notes.some((n) => /stands open/.test(n)) && ro.rooms[0].heat.windows > 0);
}

console.log('L6. the report against the running model');
{
  // The same two rooms without windows (flat air draws a window the full height of the room), each on its own
  // baseboard thermostat, run to rest. What each heater settles at is what its room loses.
  const scene = build({}, (s) => {
    S.addDevice(s, 'baseboard', 2.4, 4, 0, { power: 4000, setpoint: 21.111 });
    S.addDevice(s, 'baseboard', 10.6, 4, 180, { power: 4000, setpoint: 21.111 });
  });
  const sim = S.createSim(scene), rep = Loads.report(scene, sim, { heat: WINTER });
  let Dt = 5; while (sim.time < 12 * 3600) Dt = S.fastForward(sim, Math.min(Dt, 120), scene);
  const got = sim.units.map((u) => ({ r: sim.roomOf[sim.cellAt(u.x, u.y)], out: u.out, t: u.sense }));
  check('each room\'s heater settles within 3% of the load the report gives the room', got.length === 2 && got.every((g) => Math.abs(g.t - 21.111) < 0.1 && near(rep.rooms[g.r].heat.total, g.out, 0.03)),
    got.map((g) => `room ${g.r + 1}: the model ${g.out.toFixed(0)} W, the report ${rep.rooms[g.r].heat.total.toFixed(0)} W`).join('; '));
  const st = S.roomStats(scene, sim, 0), L = rep.rooms[0].heat;
  check('and part by part: walls, ceiling, floor, leaks', near(L.walls, -(st.surface - st.ceilingLoss), 0.05) && near(L.ceiling, -st.ceilingLoss, 0.02) && near(L.floor, -st.floorLoss, 0.02) && near(L.leaks, -st.leakLoss, 0.05),
    `walls ${L.walls.toFixed(0)} / ${(-(st.surface - st.ceilingLoss)).toFixed(0)} W, ceiling ${L.ceiling.toFixed(0)} / ${(-st.ceilingLoss).toFixed(0)}, floor ${L.floor.toFixed(0)} / ${(-st.floorLoss).toFixed(0)}, leaks ${L.leaks.toFixed(0)} / ${(-st.leakLoss).toFixed(0)} (report / model)`);
}

console.log('L7. the large field');
{
  // twice the normal field each way, on the same cells: a layout keeps its place about the middle
  const scene = build({}, (s) => { S.addDevice(s, 'baseboard', 2.4, 4, 0, { power: 4000, setpoint: 21.111 }); S.addDevice(s, 'baseboard', 10.6, 4, 180, { power: 4000, setpoint: 21.111 }); });
  const sim0 = S.createSim(scene);
  S.nameRoom(scene, sim0, 0, 'Left');
  const before = Loads.report(scene, sim0, { heat: WINTER }), w0 = [scene.walls[0].x1, scene.walls[0].y1];
  const ok = S.setField(scene, true);
  check('the field grows to 256 by 160 units and what is drawn moves half a normal field on, by whole cells', ok && S.isLarge(scene) && !S.isFine(scene) && scene.nx === 256 && scene.ny === 160 && scene.dx === 0.1 && near(scene.walls[0].x1 - w0[0], 6.4, 1e-9) && near(scene.walls[0].y1 - w0[1], 4.0, 1e-9),
    `${scene.nx} x ${scene.ny} cells of ${scene.dx} m: ${(scene.nx * scene.dx).toFixed(1)} by ${(scene.ny * scene.dx).toFixed(1)} m`);
  const large = S.normalize(JSON.parse(JSON.stringify(scene))), sim = S.createSim(large), rep = Loads.report(large, sim, { heat: WINTER });
  check('saved and opened again it is still the large field, with the same rooms, names and loads', S.isLarge(large) && sim.rooms.length === 2 && S.roomName(large, sim, 0) === 'Left' && near(rep.heat.total, before.heat.total, 1e-6) && near(rep.rooms[0].heat.total, before.rooms[0].heat.total, 1e-6),
    `${rep.heat.total.toFixed(0)} W on the large field, ${before.heat.total.toFixed(0)} W on the normal one`);
  let Dt = 5; while (sim.time < 8 * 3600) Dt = S.fastForward(sim, Math.min(Dt, 120), large);
  const got = sim.units.map((u) => ({ r: sim.roomOf[sim.cellAt(u.x, u.y)], out: u.out }));
  check('the running model on the large field: each room\'s heater within 3% of the report', got.length === 2 && got.every((g) => near(rep.rooms[g.r].heat.total, g.out, 0.03)), got.map((g) => `room ${g.r + 1}: the model ${g.out.toFixed(0)} W, the report ${rep.rooms[g.r].heat.total.toFixed(0)} W`).join('; '));
  const fine = build({}); S.setDetail(fine, true);
  const fineAgain = S.normalize(JSON.parse(JSON.stringify(fine)));
  check('fine cells are still fine cells on the normal field, not mistaken for the large one', S.isFine(fineAgain) && !S.isLarge(fineAgain) && fineAgain.nx === 256 && fineAgain.dx === 0.05);
  check('back to the normal field everything returns to where it was', S.setField(large, false) && !S.isLarge(large) && large.nx === 128 && near(large.walls[0].x1, w0[0], 1e-9) && near(large.walls[0].y1, w0[1], 1e-9));
  const big = S.newScene('plan'); S.setField(big, true); S.addRoom(big, 1, 1, 20, 12, 'insulated', 0.2);
  check('a building too big for the normal field stays on the large one', S.setField(big, false) === false && S.isLarge(big));
}

console.log('L8. sizes that are typed');
{
  const IN = 0.0254, FT = 0.3048, len = (t, us) => S.parseLen(t, us);
  const same = (a, b) => Math.abs(a - b) < 1e-9;
  check('US units: a bare number is feet; feet and inches the ways people write them', same(len('12', true), 12 * FT) && same(len('12.5', true), 12.5 * FT)
    && ["12' 6\"", '12ft 6in', '12 6', '12-6', "12'6", '12 ft 6', '12′ 6″', '150in', '150"'].every((t) => same(len(t, true), 150 * IN)) && same(len('6"', true), 6 * IN),
    `12' 6" is ${(len("12' 6\"", true) / IN).toFixed(1)} in`);
  check('metric: a bare number is metres; centimetres and millimetres when written', same(len('3.8', false), 3.8) && same(len('3,8', false), 3.8) && same(len('380 cm', false), 3.8) && same(len('3800mm', false), 3.8) && same(len('3.8 m', false), 3.8));
  check('a unit that is written wins over the units on screen', same(len('3.8m', true), 3.8) && same(len("10'", false), 10 * FT) && same(len('12 6', false) || 0, 0));
  check('what is not a length is not read as one', ['', 'abc', '12 ft 6 in 3', '-4', 'ten', "6' 2' 1"].every((t) => !(len(t, true) > 0)));

  // two rooms side by side on the feet grid, a window in the top wall of each and in the far end wall, a heater in the second
  const mk = () => {
    const s = S.newScene('plan'); S.convertGrid(s, 'ft');
    const u = s.dx, a = S.addRoom(s, 12 * u, 12 * u, 48 * u, 42 * u, 'stud2x4', 2 * u), b = S.addRoom(s, 48 * u, 12 * u, 84 * u, 42 * u, 'stud2x4', 2 * u);
    S.addOpening(s, a[0], 18 * u, 9 * u, 'window', false, 'double');       // top wall of the first room, drawn left to right
    S.addOpening(s, a[2], 9 * u, 9 * u, 'window', false, 'double');        // its bottom wall, drawn right to left: 9 units from its right-hand end
    S.addDevice(s, 'baseboard', 66 * u, 27 * u, 0);
    return { s, a, b, u };
  };
  {
    const { s, a, b, u } = mk(), dev = s.devices[0], x0 = dev.x, win = s.openings[1], wall = a[2];
    const spot = () => { const L = S.wallLen(wall), t = win.pos / L; return wall.x1 + (wall.x2 - wall.x1) * t; };
    const before = spot(), got = S.setWallLength(s, a[0], 13 * FT);       // 12 ft becomes 13 ft: three cells longer
    check('the top wall of the first room typed to 13 ft: it is 13 ft, and its left end stayed', same(got, 13 * FT) && same(S.wallLen(a[0]), 13 * FT) && same(a[0].x1, 12 * u), `${(S.wallLen(a[0]) / FT).toFixed(3)} ft`);
    check('its corner took the rest along: the shared wall and the whole second room moved 1 ft, the bottom wall grew to 13 ft', same(a[1].x1, 51 * u) && same(a[1].x2, 51 * u) && same(b[0].x1, 51 * u) && same(b[0].x2, 87 * u) && same(S.wallLen(b[0]), 12 * FT) && same(S.wallLen(a[2]), 13 * FT) && same(a[2].x2, 12 * u));
    check('what stood in the second room moved with it, and the window in the stretched bottom wall stayed where it was in the room', same(dev.x, x0 + 3 * u) && Math.abs(spot() - before) < 1e-9 && same(win.pos, 12 * u),
      `heater ${((dev.x - x0) / u).toFixed(0)} cells on; the window's middle moved ${((spot() - before) / u).toFixed(2)} cells`);
    const sim = S.createSim(S.normalize(JSON.parse(JSON.stringify(s))));
    check('still two closed rooms, of 13 by 10 ft and 12 by 10 ft between wall centres', sim.rooms.length === 2);
  }
  {
    const { s, a, u } = mk(), far = Math.max(...s.walls.map((w) => Math.max(w.x1, w.x2)));
    check('a length that would push the building off the field is refused, and nothing moves', S.setWallLength(s, a[0], 30 * FT) === false && same(S.wallLen(a[0]), 12 * FT) && same(Math.max(...s.walls.map((w) => Math.max(w.x1, w.x2))), far));
    check('a length under two cells is refused', S.setWallLength(s, a[0], 0.3 * FT) === false && same(S.wallLen(a[0]), 12 * FT));
    const loose = S.addWall(s, 30 * u, 12 * u, 30 * u, 30 * u, 'drywall', u), n = s.walls.map((w) => [w.x1, w.y1, w.x2, w.y2].join()).join(';');
    const got = S.setWallLength(s, loose, 4 * FT + 0.03);      // an inch and a bit over 4 ft: to the nearest cell
    check('a partition with a loose end: only that end moves, to the nearest cell', same(got, 4 * FT) && same(loose.y2, 24 * u) && same(loose.y1, 12 * u)
      && s.walls.filter((w) => w !== loose).map((w) => [w.x1, w.y1, w.x2, w.y2].join()).join(';') === n.split(';').slice(0, -1).join(';'), `${(got / FT).toFixed(3)} ft`);
    const up = S.addWall(s, 100 * u, 60 * u, 100 * u, 40 * u, 'drywall', u);      // drawn upward: its first end is the lower one
    S.addOpening(s, up, 6 * u, 6 * u, 'door', false);
    const doorY = () => up.y1 + (up.y2 - up.y1) * s.openings[s.openings.length - 1].pos / S.wallLen(up), y0 = doorY();
    S.setWallLength(s, up, 26 * u);
    check('a wall drawn upward: its upper end stays, the lower end moves, and its door stays where it was', same(up.y2, 40 * u) && same(up.y1, 66 * u) && Math.abs(doorY() - y0) < 1e-9);
  }
}

console.log('L9. a blueprint under the drawing');
{
  const s = S.newScene('plan'); S.convertGrid(s, 'ft');
  const W = S.sceneW(s), H = S.sceneH(s), b = S.placeBlueprint(s, 'pic1', 900, 640);
  check('a new picture is put in the middle of the field and fills most of it', near(b.cx, W / 2, 1e-9) && near(b.cy, H / 2, 1e-9) && b.pw * b.mpp <= 0.9 * W + 1e-9 && b.ph * b.mpp <= 0.9 * H + 1e-9 && (near(b.pw * b.mpp, 0.9 * W, 1e-9) || near(b.ph * b.mpp, 0.9 * H, 1e-9)));
  // the point of the picture at pixel (px, py), on the field
  const at = (px, py) => { const q = s.blueprint, a = q.rot * Math.PI / 180, lx = (px - q.pw / 2) * q.mpp, ly = (py - q.ph / 2) * q.mpp; return [q.cx + lx * Math.cos(a) - ly * Math.sin(a), q.cy + lx * Math.sin(a) + ly * Math.cos(a)]; };
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  // a wall drawn 720 pixels long on the picture is really 30 ft
  const A = at(90, 80), B = at(810, 80), f = S.scaleBlueprint(s, A[0], A[1], B[0], B[1], 30 * 0.3048);
  check('two points 720 pixels apart said to be 30 ft: one pixel is now 30 ft / 720, and the first point has not moved', near(s.blueprint.mpp, 30 * 0.3048 / 720, 1e-9) && near(dist(at(90, 80), at(810, 80)), 30 * 0.3048, 1e-9) && dist(at(90, 80), A) < 1e-9 && f > 0,
    `one pixel is ${(s.blueprint.mpp * 1000).toFixed(3)} mm; it grew ${f.toFixed(4)} times`);
  check('the other way on the picture comes out to scale too: 480 pixels are 20 ft', near(dist(at(90, 80), at(90, 560)), 20 * 0.3048, 1e-9));
  check('points on top of each other, or a length of nothing, change nothing', S.scaleBlueprint(s, 1, 1, 1, 1, 3) === 0 && S.scaleBlueprint(s, 1, 1, 2, 1, 0) === 0 && near(s.blueprint.mpp, 30 * 0.3048 / 720, 1e-9));
  check('inBlueprint knows the picture from the field around it', S.inBlueprint(s.blueprint, ...at(450, 320)) && S.inBlueprint(s.blueprint, ...at(5, 5)) && !S.inBlueprint(s.blueprint, ...at(-20, 320)) && !S.inBlueprint(s.blueprint, ...at(450, 700)));
  // a quarter turn: the same picture, lying on its side about its middle
  s.blueprint.rot = 90;
  const c = S.blueprintCorners(s.blueprint), w = Math.max(...c.map((p) => p[0])) - Math.min(...c.map((p) => p[0])), h = Math.max(...c.map((p) => p[1])) - Math.min(...c.map((p) => p[1]));
  check('turned a quarter turn it covers its height across and its width down, and a point on it is still on it', near(w, 640 * s.blueprint.mpp, 1e-9) && near(h, 900 * s.blueprint.mpp, 1e-9) && S.inBlueprint(s.blueprint, ...at(880, 20)) && near(dist(at(90, 80), at(810, 80)), 30 * 0.3048, 1e-9));
  s.blueprint.rot = 0;
  // walls traced over it keep their place against it when the layout changes grid or field
  const P = at(90, 80), wall = S.addWall(s, 12 * s.dx, 12 * s.dx, 102 * s.dx, 12 * s.dx, 'stud2x4', 2 * s.dx), off = () => [at(90, 80)[0] - wall.x1, at(90, 80)[1] - wall.y1], o0 = off();
  const k = S.convertGrid(s, 'm');
  check('to the metre grid: the picture is rescaled with the walls (a 30 ft wall becomes 9 m, and so does its picture)', near(k, 0.1 / 0.1016, 1e-9) && near(off()[0], o0[0] * k, 1e-6) && near(off()[1], o0[1] * k, 1e-6) && near(dist(at(90, 80), at(810, 80)), 9, 1e-6), `the drawn wall ${S.wallLen(wall).toFixed(3)} m, the wall on the picture ${dist(at(90, 80), at(810, 80)).toFixed(3)} m`);
  S.convertGrid(s, 'ft');
  check('and back to feet it is where it was', dist(at(90, 80), P) < 1e-6);
  S.setField(s, true);
  check('to the large field: the picture moves with what is drawn', near(off()[0], o0[0], 1e-6) && near(off()[1], o0[1], 1e-6) && S.isLarge(s));
  const again = S.normalize(JSON.parse(JSON.stringify(s)));
  check('saved and opened again: the same place, scale, turn and look', JSON.stringify(again.blueprint) === JSON.stringify(s.blueprint), JSON.stringify(again.blueprint).slice(0, 90));
  check('a broken placement is dropped, not kept', !S.normalize(Object.assign(JSON.parse(JSON.stringify(s)), { blueprint: { id: 'x', cx: 1, cy: 1, mpp: 0, pw: 10, ph: 10 } })).blueprint
    && !S.normalize(Object.assign(JSON.parse(JSON.stringify(s)), { blueprint: 'yes' })).blueprint && !S.normalize(Object.assign(S.newScene('section'), { blueprint: s.blueprint })).blueprint);
}

console.log('L10. outdoor air for ventilation, by hand');
{
  const CFM = 4.719474e-4, FT2 = 0.09290304, area = areaA + areaB, ft2 = area / FT2;
  const scene = build({ leak: 'none', floor: 'none' }, openings), sim = S.createSim(scene);
  const SUMMER = { tout: 35, tin: 24, rhOut: 60, rhIn: 50, wind: 0, sun: 0 }, dTc = 11;
  const rep = (vent) => Loads.report(scene, sim, { heat: WINTER, cool: SUMMER, vent });
  const none = rep({ kind: 'none' });
  check('none asked for: no ventilation air in the sums', none.heat.vent === 0 && none.cool.vent === 0 && none.vent.flow === 0 && none.heat.ventFlow === 0);
  // a home: 7.5 CFM a person and 0.03 CFM per sq ft; its people are its bedrooms plus one, and never fewer than two
  const home = rep({ kind: 'home' }), qHome = (7.5 * 2 + 0.03 * ft2) * CFM;
  check('a home with no room named as a bedroom: two people, 7.5 CFM each, and 0.03 CFM per sq ft', home.vent.people === 2 && near(home.vent.flow, qHome, 1e-9), `${(home.vent.flow / CFM).toFixed(1)} CFM for ${ft2.toFixed(0)} sq ft (by hand ${(qHome / CFM).toFixed(1)})`);
  S.nameRoom(scene, sim, 0, 'Bedroom 1'); S.nameRoom(scene, sim, 1, 'Main bedroom');
  const home2 = rep({ kind: 'home' }), q2 = (7.5 * 3 + 0.03 * ft2) * CFM;
  check('two rooms named as bedrooms: three people', home2.vent.bedrooms === 2 && home2.vent.people === 3 && near(home2.vent.flow, q2, 1e-9), `${(home2.vent.flow / CFM).toFixed(1)} CFM (by hand ${(q2 / CFM).toFixed(1)})`);
  const load = AIR.rhoCp * q2 * dT;
  check('its winter load: the flow x the heat a cubic metre of air holds x the difference', near(home2.heat.vent, load, 1e-9) && near(home2.heat.total - none.heat.total, load, 1e-9), `${home2.heat.vent.toFixed(0)} W (by hand ${load.toFixed(0)}), and the whole load is up by just that`);
  check('shared out to the rooms by their floor area', near(home2.rooms[0].heat.ventFlow, q2 * areaA / area, 1e-9) && near(home2.rooms[1].heat.vent, load * areaB / area, 1e-9) && near(home2.rooms[0].heat.vent + home2.rooms[1].heat.vent, load, 1e-9));
  // summer: the heat, and the moisture the outdoor air brings (35 C at 60% against 24 C at 50%)
  const wOut = psy.wFromRh(35, 0.6), wIn = psy.wFromRh(24, 0.5), sens = AIR.rhoCp * q2 * dTc, lat = AIR.rho * q2 * (wOut - wIn) * psy.L_VAP;
  check('its summer load: heat by the difference, moisture by how much wetter the outdoor air is', near(home2.cool.vent, sens, 1e-9) && near(home2.cool.latent - none.cool.latent, lat, 1e-9), `${home2.cool.vent.toFixed(0)} W of heat (by hand ${sens.toFixed(0)}), ${(home2.cool.latent - none.cool.latent).toFixed(0)} W as moisture (${lat.toFixed(0)})`);
  // a recovery ventilator hands over part of the heat; an ERV half the moisture too
  const hrv = rep({ kind: 'home', via: 'hrv', keep: 0.7 }), erv = rep({ kind: 'home', via: 'erv', keep: 0.6 });
  check('through an HRV that hands over 70%: 30% of the heat load is left, winter and summer, and all of the moisture', near(hrv.heat.vent, 0.3 * load, 1e-9) && near(hrv.cool.vent, 0.3 * sens, 1e-9) && near(hrv.cool.latent - none.cool.latent, lat, 1e-9) && near(hrv.vent.flow, q2, 1e-9));
  check('through an ERV that hands over 60%: 40% of the heat and half the moisture are left', near(erv.heat.vent, 0.4 * load, 1e-9) && near(erv.cool.latent - none.cool.latent, 0.5 * lat, 1e-9));
  // the other uses: so much a person and so much floor, the people by the usual number for the use where none is given
  const usual = (per1000) => Math.max(1, Math.round(per1000 * ft2 / 1000));      // whole people, and at least one
  const office = rep({ kind: 'office' }), pOff = usual(5), qOff = (5 * pOff + 0.06 * ft2) * CFM;
  check('offices: 5 people to 1,000 sq ft (whole people), 5 CFM each, and 0.06 CFM per sq ft', office.vent.people === pOff && pOff === 2 && near(office.vent.flow, qOff, 1e-9) && !office.vent.own, `${office.vent.people} people for ${ft2.toFixed(0)} sq ft, ${(office.vent.flow / CFM).toFixed(1)} CFM (by hand ${(qOff / CFM).toFixed(1)})`);
  const cls = rep({ kind: 'classroom', people: 30 }), qCls = (10 * 30 + 0.12 * ft2) * CFM;
  check('a classroom with 30 people typed: 10 CFM each and 0.12 CFM per sq ft', cls.vent.people === 30 && cls.vent.own && near(cls.vent.flow, qCls, 1e-9), `${(cls.vent.flow / CFM).toFixed(0)} CFM (by hand ${(qCls / CFM).toFixed(0)})`);
  const dine = rep({ kind: 'dining' }), shop = rep({ kind: 'shop' }), meet = rep({ kind: 'meeting' });
  check('dining rooms, shops and meeting rooms by their own figures', near(dine.vent.flow, (7.5 * usual(70) + 0.18 * ft2) * CFM, 1e-9) && near(shop.vent.flow, (7.5 * usual(15) + 0.12 * ft2) * CFM, 1e-9) && near(meet.vent.flow, (5 * usual(50) + 0.06 * ft2) * CFM, 1e-9) && dine.vent.people === 25 && shop.vent.people === 5 && meet.vent.people === 18,
    `${(dine.vent.flow / CFM).toFixed(0)}, ${(shop.vent.flow / CFM).toFixed(0)} and ${(meet.vent.flow / CFM).toFixed(0)} CFM for ${ft2.toFixed(0)} sq ft`);
  const set = rep({ kind: 'set', flow: 0.05, people: 9 });
  check('an amount that is set is used as it is', near(set.vent.flow, 0.05, 1e-12) && near(set.heat.vent, AIR.rhoCp * 0.05 * dT, 1e-9));
  // on top of the leaks, not in their place
  const leaky = build({ leak: 'leaky', floor: 'none' }, openings), ls = S.createSim(leaky);
  const a = Loads.report(leaky, ls, { heat: WINTER, vent: { kind: 'none' } }), b = Loads.report(leaky, ls, { heat: WINTER, vent: { kind: 'set', flow: 0.03 } });
  check('it is counted on top of the air leaks, which stay as they were', a.heat.leaks > 0 && b.heat.leaks === a.heat.leaks && near(b.heat.total - a.heat.total, AIR.rhoCp * 0.03 * dT, 1e-9));
  // kept with the layout, in the spreadsheet, and a wrong name is not kept
  const kept = S.normalize(Object.assign(JSON.parse(JSON.stringify(scene)), { design: { vent: { kind: 'office', people: 12, via: 'erv', keep: 0.65, flow: 0.02 }, place: 'Somewhere, XX, USA' } }));
  const back = Loads.cleanDesign(kept.design);
  check('saved and opened again: the same use, people, ventilator and place', back.vent.kind === 'office' && back.vent.people === 12 && back.vent.via === 'erv' && near(back.vent.keep, 0.65, 1e-12) && back.place === 'Somewhere, XX, USA', JSON.stringify(back.vent));
  const odd = Loads.cleanDesign({ vent: { kind: 'castle', via: 'chimney', keep: 7, people: -4 } });
  check('a use or a ventilator the app does not know falls back to none and straight in', odd.vent.kind === 'none' && odd.vent.via === 'straight' && odd.vent.keep === 0.95 && odd.vent.people === 0 && Loads.cleanDesign({}).vent.people === null);
  const cells = (l) => l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((x) => x.replace(/^"|"$/g, ''));
  const sheet = Loads.csv(home2, true).split('\r\n'), head = cells(sheet[0]), iv = head.indexOf('Heating: Ventilation air, BTU/h');
  check('the spreadsheet has a column for it', iv > 0 && head.includes('Cooling: Ventilation air, BTU/h') && +cells(sheet[3])[iv] === Math.round(load * 3.412142), head.filter((h) => /Ventilation/.test(h)).join(' | ') + ': ' + cells(sheet[3])[iv] + ' BTU/h for the whole building');
}

console.log('L11. design days from a weather file');
{
  const Wx = require(path.join(__dirname, '..', 'js', 'weatherfile.js'));
  // A made-up year in the EPW layout, for a place at 44 N, 100 W, seven hours behind Greenwich: the temperature a
  // yearly wave (coldest late in January) plus a daily one (warmest at 3 in the afternoon); the dew point 12 C
  // under it but never above 16 C; the wind 2 m/s by night and 5 by day; the sun 800 Wh/m2 on a face square to it
  // from 8 to 5, none at night.
  const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const rows = [], temps = [];
  let n = 0;
  for (let m = 1; m <= 12; m++) for (let d = 1; d <= DAYS[m - 1]; d++) {
    n++;
    for (let h = 1; h <= 24; h++) {
      const t = 8 - 16 * Math.cos(2 * Math.PI * (n - 25) / 365) + 5 * Math.cos(2 * Math.PI * (h - 0.5 - 15) / 24);
      const dew = Math.min(t - 12, 16), day = h >= 9 && h <= 17;
      temps.push(+t.toFixed(1));
      const f = new Array(35).fill('0');
      f[0] = '2005'; f[1] = m; f[2] = d; f[3] = h; f[4] = '0'; f[5] = '?9'; f[6] = t.toFixed(1); f[7] = dew.toFixed(1); f[8] = '50'; f[9] = '101325';
      f[13] = day ? '500' : '0'; f[14] = day ? '800' : '0'; f[15] = day ? '100' : '0'; f[20] = '270'; f[21] = day ? '5.0' : '2.0';
      rows.push(f.join(','));
    }
  }
  const sorted = temps.slice().sort((a, b) => a - b), k = Math.round(0.01 * temps.length), t99 = sorted[k], t1 = sorted[sorted.length - 1 - k];
  const head = (design) => ['LOCATION,Testville,XX,USA,Made up,999999,44.00,-100.00,-7.0,30.0', design || 'DESIGN CONDITIONS,0', 'TYPICAL/EXTREME PERIODS,0', 'GROUND TEMPERATURES,0', 'HOLIDAYS/DAYLIGHT SAVINGS,No,0,0,0', 'COMMENTS 1,made up', 'COMMENTS 2,', 'DATA PERIODS,1,1,Data,Sunday,1/1,12/31'];
  const file = (design, list) => head(design).concat(list || rows).join('\r\n') + '\r\n';
  const wx = Wx.parseEpw(file());
  check('the file is read: the place, where it is, and every hour of the year', !wx.error && wx.place === 'Testville, XX, USA' && wx.lat === 44 && wx.lon === -100 && wx.tz === -7 && wx.n === 8760 && wx.t[0] === temps[0] && wx.published === null, wx.error || `${wx.place}, ${wx.n} hours`);
  const dd = Wx.designDays(wx);
  check('winter: the temperature that 99% of the hours stay above, with the wind of the colder hours (night: 2 m/s)', dd.heat.tout === t99 && temps.filter((t) => t < t99).length <= k && near(dd.heat.wind, 2, 1e-9) && !dd.how.published, `${dd.heat.tout} C (${k} of ${temps.length} hours are colder)`);
  check('summer: the temperature only 1% of the hours go over, with the wind of those hours (day: 5 m/s)', dd.cool.tout === t1 && temps.filter((t) => t > t1).length <= k && near(dd.cool.wind, 5, 1e-9), `${dd.cool.tout} C`);
  const rh = 100 * psy.pSatWater(16) / psy.pSatWater(t1);
  check('its humidity: from the dew point of the hottest hours (16 C here)', near(dd.cool.rhOut, rh, 1e-6), `${dd.cool.rhOut.toFixed(1)}% (by hand ${rh.toFixed(1)}%)`);
  // the sun: the hottest hours fall about 3 in the afternoon late in July; at 44 N the sun then stands between
  // south-west and west, 37 to 48 degrees up (by the sun's own clock it is about a quarter of an hour later there)
  check('the sun: as strong as the file has it in those hours, and where it stands at their date and hour', dd.cool.sun === 800 && dd.how.month === 'July' && Math.abs(dd.how.clock - 14.5) <= 1 && (dd.cool.sunFrom === 'SW' || dd.cool.sunFrom === 'W') && dd.cool.sunHeight > 34 && dd.cool.sunHeight < 56,
    `${dd.cool.sun} W/m2 from the ${dd.cool.sunFrom}, ${dd.cool.sunHeight.toFixed(0)} degrees up (${dd.how.month}, ${dd.how.clock} o'clock; ${dd.how.sun.from.toFixed(0)} degrees round from north)`);
  // where the sun stands, against figures anyone can check: noon at the equinox and the solstices, sunrise due east
  const noon = (lat, day) => Wx.sunPlace(lat, 0, 0, day, 12), eq = noon(44, 80), su = noon(44, 172), wi = noon(44, 355), rise = Wx.sunPlace(0, 0, 0, 80, 6.13);
  check('the sun at noon: 90 less the latitude at the equinox, 23.45 more in June, 23.45 less in December, and due south', Math.abs(eq.height - 46) < 0.6 && Math.abs(su.height - 69.45) < 0.3 && Math.abs(wi.height - 22.55) < 0.3 && Math.abs(eq.from - 180) < 3 && Math.abs(su.from - 180) < 3,
    `${eq.height.toFixed(1)}, ${su.height.toFixed(1)} and ${wi.height.toFixed(1)} degrees up at 44 N (by hand 46, 69.45 and 22.55)`);
  const south = Wx.sunPlace(-35, 0, 0, 172, 12).from;
  check('at the equator at the equinox it comes up due east, and south of the equator it stands in the north at noon', Math.abs(rise.from - 90) < 2 && Math.abs(rise.height) < 2 && (south < 3 || south > 357),
    `${rise.from.toFixed(1)} degrees round from north, ${rise.height.toFixed(1)} up; at 35 S in June ${south.toFixed(0)} degrees round`);
  check('the compass point nearest a direction', Wx.compassOf(0) === 'N' && Wx.compassOf(350) === 'N' && Wx.compassOf(100) === 'E' && Wx.compassOf(200) === 'S' && Wx.compassOf(240) === 'SW' && Wx.compassOf(292) === 'W' && Wx.compassOf(293) === 'NW');
  // the figures published in the file are used when they agree with its hours, and left when they do not
  const line = (heat, cool) => `DESIGN CONDITIONS,1,Climate Design Data 2009 ASHRAE Handbook,,Heating,1,${(heat - 2.6).toFixed(1)},${heat.toFixed(1)},-25.1,0.4,-17.5,-22.6,0.5,-15,13.5,-5.6,12.1,-5.5,3.2,320,Cooling,7,10.6,${(cool + 1.5).toFixed(1)},21.7,${cool.toFixed(1)},20.9,27.6,20,23.2,28.4,22.3,26.9`;
  const pub = Wx.parseEpw(file(line(t99 - 1.4, t1 + 0.8))), ddPub = Wx.designDays(pub);
  check('published design temperatures in the file, close to its hours: those are used', !!pub.published && near(pub.published.heat, t99 - 1.4, 1e-9) && ddPub.how.published && near(ddPub.heat.tout, t99 - 1.4, 1e-9) && near(ddPub.cool.tout, t1 + 0.8, 1e-9), `${ddPub.heat.tout.toFixed(1)} and ${ddPub.cool.tout.toFixed(1)} C (the hours give ${t99} and ${t1})`);
  const far = Wx.designDays(Wx.parseEpw(file(line(t99 - 9, t1 + 0.8))));
  check('published ones far from its hours (a line in another layout): the hours are used', !far.how.published && far.heat.tout === t99 && far.cool.tout === t1);
  // readings marked as missing, and files that are not weather files
  const holes = rows.map((r, i) => { const f = r.split(','); if (i % 7 === 0) { f[21] = '999'; f[14] = '9999'; } if (i % 11 === 0) f[7] = '99.9'; if (i === 4000) f[6] = '99.9'; return f.join(','); });
  const hw = Wx.parseEpw(file(null, holes)), hd = Wx.designDays(hw);
  check('readings marked as missing are left out, not taken as numbers', hw.n === 8759 && near(hd.heat.wind, 2, 1e-9) && hd.cool.sun === 800 && Math.abs(hd.cool.tout - t1) < 0.11 && hd.cool.rhOut < 60, `${hw.n} hours, ${hd.cool.rhOut.toFixed(0)}% (a missing dew point is taken from the humidity)`);
  const dark = Wx.designDays(Wx.parseEpw(file(null, rows.map((r) => { const f = r.split(','); f[14] = '9999'; return f.join(','); }))));
  check('a file with no sun readings leaves the sun as it was set', dark.cool.sun === undefined && dark.cool.sunFrom === undefined && dark.cool.tout === t1);
  check('a file that is something else, or only part of a year, is turned down in words', /not an EPW/.test(Wx.parseEpw('{"walls": []}').error) && /not an EPW/.test(Wx.parseEpw('').error) && /only 2400 hours/.test(Wx.parseEpw(file(null, rows.slice(0, 2400))).error) && /No hourly/.test(Wx.parseEpw(head().join('\n')).error));
  // into the report: the outdoor side of both days is replaced, the indoor side and the ventilation are kept
  const d = Loads.cleanDesign({ heat: { tin: 20 }, cool: { tin: 25, rhIn: 45 }, vent: { kind: 'home' } });
  Object.assign(d.heat, dd.heat); Object.assign(d.cool, dd.cool); d.place = dd.place;
  const c = Loads.cleanDesign(d);
  check('put into the report: outdoors from the file, indoors and the ventilation as they were', c.heat.tout === t99 && c.heat.tin === 20 && c.cool.tout === t1 && c.cool.tin === 25 && c.cool.rhIn === 45 && c.cool.sunFrom === dd.cool.sunFrom && c.vent.kind === 'home' && c.place === 'Testville, XX, USA');
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

// Headless checks of what makes the app a tool for sizing a real building: the loads report (js/loads.js), room
// names, the large field, sizes that are typed, a blueprint under the drawing, ventilation air, design days
// from a weather file (js/weatherfile.js), a year's energy and cost (js/season.js) and the report to print
// (js/report.js). node test/loads.test.js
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

console.log('L12. a year: energy and cost from the hours of a weather file');
{
  const Wx = require(path.join(__dirname, '..', 'js', 'weatherfile.js')), Season = require(path.join(__dirname, '..', 'js', 'season.js'));
  const step = Season.hourStep, E = Math.exp(-0.1);
  // One hour of a body that holds 3.6 MJ/K and passes 100 W/K (so it follows the weather over 36,000 s: a tenth
  // of that in an hour), 10 C outdoors, 500 W coming in (it would settle at 15 C), heating to 20 C, cooling to 25 C.
  const a1 = step(22, 10, 100, 500, 3.6e6, 20, 25, 5000, 5000), a2 = step(20, 10, 100, 500, 3.6e6, 20, 25, 5000, 5000), a3 = step(20.3, 10, 100, 500, 3.6e6, 20, 25, 5000, 5000);
  const t3 = 36000 * Math.log(5.3 / 5);
  check('an hour of drifting, an hour held at the setting, and an hour that reaches the setting part of the way through: each by hand',
    Math.abs(a1.T - (15 + 7 * E)) < 1e-9 && a1.heat === 0 && a1.low === 0 && a2.T === 20 && Math.abs(a2.heat - 500 * 3600) < 1e-6 && a3.T === 20 && Math.abs(a3.heat - 500 * (3600 - t3)) < 1e-6,
    `from 22 C it drifts to ${a1.T.toFixed(3)} (by hand ${(15 + 7 * E).toFixed(3)}); held at 20 C it takes ${(a2.heat / 3600).toFixed(0)} W; from 20.3 C it gets there after ${(t3 / 60).toFixed(1)} minutes`);
  // heating that cannot keep up (300 W where 500 are needed): it runs flat out and the temperature slips toward 18 C;
  // the next hour, with 2,000 W, it climbs back (heading for 35 C) and then holds
  const b1 = step(20, 10, 100, 500, 3.6e6, 20, 25, 300, 5000), b2 = step(b1.T, 10, 100, 500, 3.6e6, 20, 25, 2000, 5000), tb = 36000 * Math.log((35 - b1.T) / 15);
  check('heating that cannot keep up runs flat out while the temperature slips, and the time below the setting is counted; with more it climbs back and holds',
    Math.abs(b1.T - (18 + 2 * E)) < 1e-9 && Math.abs(b1.heat - 300 * 3600) < 1e-6 && b1.low === 3600 && b2.T === 20 && Math.abs(b2.low - tb) < 1e-6 && Math.abs(b2.heat - (2000 * tb + 500 * (3600 - tb))) < 1e-6,
    `to ${b1.T.toFixed(3)} C in the hour (by hand ${(18 + 2 * E).toFixed(3)}); back at 20 C after ${(tb / 60).toFixed(1)} minutes`);
  // summer: 35 C outdoors, it would settle at 40 C; held at 25 C that takes 1,500 W; with 1,000 W it slips toward 30 C
  const c1 = step(25, 35, 100, 500, 3.6e6, 20, 25, 5000, 5000), c2 = step(25, 35, 100, 500, 3.6e6, 20, 25, 5000, 1000), c3 = step(19, 10, 100, 500, 3.6e6, 20, 25, Infinity, Infinity);
  check('cooling the same way round; and with all the heating it could want, a cold start is made up at once',
    c1.T === 25 && Math.abs(c1.cool - 1500 * 3600) < 1e-6 && c1.onC === 3600 && c1.high === 0 && Math.abs(c2.T - (30 - 5 * E)) < 1e-9 && Math.abs(c2.cool - 1000 * 3600) < 1e-6 && c2.high === 3600
    && c3.T === 20 && Math.abs(c3.heat - (3.6e6 + 500 * 3600)) < 1e-6);
  // a whole day, hour by hour, against the same thing stepped a twentieth of a second at a time
  {
    const brute = (T, tout, H, G, C, Th, Tc, Ph, Pc) => {
      const dt = 0.05; let heat = 0, cool = 0;
      for (let t = 0; t < 3600 - 1e-9; t += dt) { const free = T + dt * (G - H * (T - tout)) / C; let P = 0; if (free < Th) P = Math.min(Ph, (Th - free) * C / dt); else if (free > Tc) P = -Math.min(Pc, (free - Tc) * C / dt); T = free + P * dt / C; if (P > 0) heat += P * dt; else cool -= P * dt; }
      return { T, heat, cool };
    };
    let Ta = 22, Tb = 22, ha = 0, hb = 0, ca = 0, cb = 0, worst = 0;
    for (let h = 0; h < 24; h++) {
      const tout = 15 + 14 * Math.cos(2 * Math.PI * (h - 15) / 24), G = 300 + (h >= 9 && h < 17 ? 1500 : 0);
      const x = step(Ta, tout, 120, G, 2e6, 20, 25, 1500, 1200), y = brute(Tb, tout, 120, G, 2e6, 20, 25, 1500, 1200);
      Ta = x.T; Tb = y.T; ha += x.heat; hb += y.heat; ca += x.cool; cb += y.cool; worst = Math.max(worst, Math.abs(Ta - Tb));
    }
    check('a day of changing weather and sun, each hour solved in one go, against the same day stepped a twentieth of a second at a time', ha > 1e6 && ca > 1e6 && near(ha, hb, 0.002) && near(ca, cb, 0.002) && worst < 0.01,
      `heating ${(ha / 3.6e6).toFixed(3)} against ${(hb / 3.6e6).toFixed(3)} kWh, cooling ${(ca / 3.6e6).toFixed(3)} against ${(cb / 3.6e6).toFixed(3)} kWh; the temperatures never more than ${worst.toFixed(4)} K apart`);
  }

  // The shell in a few sums, against the report: the two-room building with its windows and door, a person and
  // a 300 W appliance, on the two design days as they come (a wind in both; in summer the sun from the west, 45 degrees up).
  const lived = (s, a, b) => { openings(s, a, b); S.addDevice(s, 'person', 4, 4, 0, {}); S.addDevice(s, 'appliance', 9, 4, 0, { power: 300 }); };
  {
    const scene = build({ mass: 'medium' }, lived), sim = S.createSim(scene), rep = Loads.report(scene, sim, {}), sh = Loads.shell(scene, sim, {}), D = rep.design;
    const dTh = D.heat.tin - D.heat.tout, dTc = D.cool.tout - D.cool.tin, Lh = Loads.shellLoss(sh, dTh, D.heat.wind), Lc = Loads.shellLoss(sh, dTc, D.cool.wind);
    const sun = Loads.shellSun(sh, D.cool.sun, S.COMPASS[D.cool.sunFrom], D.cool.sunHeight, 0, D.cool.wind);
    check('the shell as a few sums gives the report\'s own winter loss and summer gain, the sun and the people and equipment with it',
      near(Lh.total * dTh, rep.heat.total, 1e-9) && near(Lc.total * dTc + sun + sh.people + sh.equipment, rep.cool.total, 1e-9) && near(sun, rep.cool.sunGlass + rep.cool.sunWalls, 1e-9) && near(Lh.leakFlow, rep.heat.leakFlow, 1e-9) && sh.people === 75 && sh.equipment === 300,
      `winter ${(Lh.total * dTh).toFixed(0)} W (the report ${rep.heat.total.toFixed(0)}), summer ${(Lc.total * dTc + sun + sh.people + sh.equipment).toFixed(0)} W (${rep.cool.total.toFixed(0)}); ${Lh.total.toFixed(1)} W for each degree in the winter wind`);
    // light from the sky and the ground, the same on every side: 100 W/m2 on all the glass, walls and the door, by hand
    const ho = FILM_STILL + FILM_PER_SPEED * 2, U = (r) => 1 / (1 / FILM_STILL + r + 1 / ho), wallArea = (13.4 + 11.4) * 2.5 - 2 * glass - door, takes = S.MATERIALS.stud2x4.sun == null ? 0.6 : S.MATERIALS.stud2x4.sun;
    const hand = 100 * (0.7 * glass + 0.85 * glass + (U(2.0) * wallArea * takes + U(1 / 3.0) * door * 0.6) / ho), got = Loads.shellSun(sh, 0, 0, 0, 100, 2);
    check('light from the sky and the ground falls on every side alike: through the glass, and what the walls and the door pass on, by hand', near(got, hand, 0.01) && Loads.shellSun(sh, 800, 90, -5, 0, 2) === 0,
      `${got.toFixed(1)} W for 100 W/m2 (by hand ${hand.toFixed(1)})`);
    // what it holds: the air, and medium floors, ceilings and linings as the moving model has them
    let store = AIR.rhoCp * (areaA + areaB) * 2.5; const cell = sim.dx * sim.dx * scene.depth;
    for (let c = 0; c < sim.massC.length; c++) if (sim.roomOf[c] >= 0) store += sim.massC[c] * cell;
    check('it holds the heat of the rooms\' air and of the stores the moving model ties to them', near(sh.store, store, 1e-9) && sh.store > 3 * AIR.rhoCp * (areaA + areaB) * 2.5 && near(Loads.shell(build({}, lived), S.createSim(build({}, lived)), {}).store, AIR.rhoCp * (areaA + areaB) * 2.5, 0.01),
      `${(sh.store / 1e6).toFixed(2)} MJ for each degree; bare air ${(AIR.rhoCp * (areaA + areaB) * 2.5 / 1e6).toFixed(3)}`);
  }

  // A year made of hours: fn(day 1..365, hour 0..23) gives { t, dew, wind, sun, level, sky }
  const year = (fn) => {
    const wx = { place: 'Made up', lat: 44, lon: -100, tz: -7, n: 0, published: null, t: [], dew: [], wind: [], sun: [], level: [], sky: [], doy: [], hour: [] };
    for (let d = 1; d <= 365; d++) for (let h = 0; h < 24; h++) { const x = fn(d, h); wx.t.push(x.t); wx.dew.push(x.dew == null ? x.t - 30 : x.dew); wx.wind.push(x.wind == null ? 3 : x.wind); wx.sun.push(x.sun || 0); wx.level.push(x.level || 0); wx.sky.push(x.sky || 0); wx.doy.push(d); wx.hour.push(h + 0.5); wx.n++; }
    return wx;
  };
  // The same cold hour all year (the winter design day, no sun): what the report says the building loses, times the hours.
  {
    const cold = year(() => ({ t: -8.333, wind: 6.7 })), design = { price: 0.2 };
    const run = (more, env) => { const scene = build(Object.assign({ mass: 'medium' }, env || {}), (s, a, b) => { openings(s, a, b); if (more) more(s); }), sim = S.createSim(scene); return { r: Season.season(scene, sim, design, cold, {}), rep: Loads.report(scene, sim, design), scene }; };
    const base = run((s) => S.addDevice(s, 'baseboard', 4, 4, 0, { power: 9000 })), load = base.rep.heat.total, kWh = load * 8760 / 1000;
    check('the same cold hour all year: the heat needed is the report\'s winter loss times the hours; electric baseboards draw one for one; the cost is the kWh times the price',
      near(base.r.heat.need, kWh, 1e-6) && near(base.r.heat.given, kWh, 1e-6) && near(base.r.heat.elec, kWh, 1e-6) && near(base.r.heat.backup, kWh, 1e-6) && base.r.heat.cop === null && near(base.r.cost.heat, 0.2 * kWh, 1e-6) && base.r.heat.short === 0
      && base.r.cool.need === 0 && base.r.cool.elec === 0 && near(base.r.heat.peak, load, 1e-6) && base.r.hours === 8760 && base.r.price === 0.2,
      `${load.toFixed(0)} W all year: ${kWh.toFixed(0)} kWh, ${(0.2 * kWh).toFixed(0)} at 0.20 a kWh`);
    // a heat pump from the example data sheet: at 17 F it gives up to 22,730 BTU/h, more than this building loses
    const pump = (s) => S.addDevice(s, 'heatpump', 4, 4, 0, { capacity: 4690, mode: 'heat', sheet: S.SHEET_EXAMPLE() });
    const hp = run(pump), spec = S.heatPumpSpec(hp.scene.devices.find((d) => d.kind === 'heatpump')), draw = S.heatPumpPower(load, 4690, 21.111, -8.333, spec);
    check('a heat pump set from a data sheet: its electricity is what the sheet says it draws giving that much at that temperature, hour after hour',
      S.heatPumpMost(spec, true, -8.333) > load && near(hp.r.heat.elec, draw * 8.76, 1e-6) && near(hp.r.heat.cop, load / draw, 1e-6) && hp.r.heat.backup === 0 && hp.r.heat.short === 0 && hp.r.heat.cop > 2 && hp.r.heat.cop < 4 && hp.r.plant.sheets === 1,
      `${draw.toFixed(0)} W for ${load.toFixed(0)} W of heat: ${hp.r.heat.cop.toFixed(2)} for one, ${hp.r.heat.elec.toFixed(0)} kWh where baseboards take ${kWh.toFixed(0)}`);
    // a heat pump too small (1,500 W, no sheet) with baseboards behind it: the pump gives all it can, the baseboards the rest
    const small = (s) => S.addDevice(s, 'heatpump', 4, 4, 0, { capacity: 1500, mode: 'heat' });
    const both = run((s) => { small(s); S.addDevice(s, 'baseboard', 9, 4, 0, { power: 9000 }); }), sp = S.heatPumpSpec(both.scene.devices.find((d) => d.kind === 'heatpump')), d15 = S.heatPumpPower(1500, 1500, 21.111, -8.333, sp);
    check('a heat pump too small, with baseboards behind it: the pump gives all it can and the baseboards make up the rest, one for one',
      load > 1500 && near(both.r.heat.pumps, 1500 * 8.76, 1e-6) && near(both.r.heat.backup, (load - 1500) * 8.76, 1e-6) && near(both.r.heat.elec, (d15 + load - 1500) * 8.76, 1e-6) && near(both.r.heat.cop, 1500 / d15, 1e-6) && both.r.heat.short === 0,
      `${(1500 * 8.76).toFixed(0)} kWh from the pump for ${(d15 * 8.76).toFixed(0)}, ${((load - 1500) * 8.76).toFixed(0)} from the baseboards`);
    // the same small pump alone: the rooms slip to where 1,500 W is all the shell loses (the leaks ease as they cool)
    const alone = run(small), sh = Loads.shell(alone.scene, S.createSim(alone.scene), design), low = alone.r.heat.lowest, bal = Loads.shellLoss(sh, low + 8.333, 6.7).total * (low + 8.333);
    check('the same small pump alone: every hour is short, and the rooms settle where its 1,500 W is all the building loses',
      alone.r.heat.short === 8760 && low < 21.111 - 5 && near(bal, 1500, 1e-4) && near(alone.r.heat.given, 1500 * 8.76, 1e-6) && near(alone.r.heat.need, kWh, 1e-6) && alone.r.heat.backup === 0,
      `${low.toFixed(2)} C indoors, where the shell loses ${bal.toFixed(0)} W`);
    // what the building is made of makes no difference to steady weather; nothing that heats: nothing given, every hour short
    const bare = run((s) => S.addDevice(s, 'baseboard', 4, 4, 0, { power: 9000 }), { mass: 'none' }), none = run(null), wood = run((s) => S.addDevice(s, 'stove', 4, 4, 0, {}));
    check('in steady weather the stored heat changes nothing; with nothing that heats (a wood stove is not electricity) nothing is given and every hour is short',
      near(bare.r.heat.need, base.r.heat.need, 1e-6) && bare.r.store < 0.3 * base.r.store && none.r.heat.given === 0 && none.r.heat.elec === 0 && none.r.heat.short === 8760 && !none.r.plant.canHeat && wood.r.plant.wood === 1 && !wood.r.plant.canHeat && wood.r.heat.elec === 0 && near(none.r.heat.need, kWh, 1e-6));
  }
  // The same hot, damp hour all year (35 C with a 24 C dew point, a 3.35 m/s wind, no sun): the report's summer gain without
  // its sun, and its moisture; a room air conditioner goes by the rough rule
  {
    const wOut = psy.wFromRh(35, 0.5), dew = psy.dewPoint(wOut), hot = year(() => ({ t: 35, dew, wind: 3.35 })), design = { cool: { sun: 0 }, price: 0.15 };
    const scene = build({ mass: 'medium' }, (s, a, b) => { lived(s, a, b); S.addDevice(s, 'cooler', 4, 3, 0, { power: -6000 }); }), sim = S.createSim(scene);
    const r = Season.season(scene, sim, design, hot, {}), rep = Loads.report(scene, sim, design), all = rep.cool.total + rep.cool.latent, cop = S.heatPumpCop(false, rep.design.cool.tin, 35);
    check('the same hot, damp hour all year: the report\'s summer gain and its moisture, times the hours; a room air conditioner takes both out at the rough rule\'s efficiency',
      near(r.cool.need, rep.cool.total * 8.76, 1e-6) && near(r.cool.needWet, rep.cool.latent * 8.76, 1e-4) && near(r.cool.given + r.cool.wet, all * 8.76, 1e-4) && near(r.cool.elec, all / cop * 8.76, 1e-4) && r.cool.cop === null && r.heat.need === 0 && r.cool.short === 0
      && near(r.cost.cool, 0.15 * all / cop * 8.76, 1e-4) && near(r.equipment, 300 * 8.76, 1e-9) && near(r.cost.equipment, 0.15 * 300 * 8.76, 1e-9) && near(r.cost.both, r.cost.cool + r.cost.heat, 1e-9),
      `${rep.cool.total.toFixed(0)} W of heat and ${rep.cool.latent.toFixed(0)} W as moisture: ${r.cool.elec.toFixed(0)} kWh at ${cop.toFixed(2)} for one`);
    // cooling too small for the moisture alone takes no heat out: the rooms go above the setting
    const tiny = build({ mass: 'medium' }, (s, a, b) => { lived(s, a, b); S.addDevice(s, 'cooler', 4, 3, 0, { power: -200 }); }), rt = Season.season(tiny, S.createSim(tiny), design, hot, {});
    check('cooling that is too small leaves the rooms above the setting, and the hours are counted', rt.cool.short === 8760 && rt.cool.highest > rep.design.cool.tin + 3 && rt.cool.given < 0.2 * r.cool.given);
    // a heat pump that is set to heat at the moment still cools in summer: over a year it does both
    const hs = build({ mass: 'medium' }, (s, a, b) => { lived(s, a, b); S.addDevice(s, 'heatpump', 4, 3, 0, { capacity: 6000, mode: 'heat' }); }), rh = Season.season(hs, S.createSim(hs), design, hot, {});
    const spec = S.heatPumpSpec(hs.devices.find((d) => d.kind === 'heatpump')), drawC = S.heatPumpPower(-all, 6000, rep.design.cool.tin, 35, spec);
    check('a heat pump counts for cooling too, whichever it is set to at the moment: its electricity by the model\'s own rule', rh.plant.canCool && rh.cool.short === 0 && near(rh.cool.elec, drawC * 8.76, 1e-4) && near(rh.cool.cop, all / drawC, 1e-4),
      `${drawC.toFixed(0)} W for ${all.toFixed(0)} W of cooling`);
  }
  // Every day alike, 22.5 C in the middle (between the settings) and 12 K either way: a building that holds heat rides through more of it
  {
    const swing = year((d, h) => ({ t: 22.5 + 12 * Math.cos(2 * Math.PI * (h - 15) / 24) }));
    const run = (mass) => { const scene = build({ mass }, (s, a, b) => { openings(s, a, b); S.addDevice(s, 'heatpump', 4, 4, 0, { capacity: 6000, sheet: S.SHEET_EXAMPLE() }); }); return Season.season(scene, S.createSim(scene), {}, swing, {}); };
    const air = run('none'), light = run('light'), heavy = run('heavy');
    check('days that swing either side of the settings: the more heat a building holds, the less heating and cooling it needs', heavy.heat.need < light.heat.need && light.heat.need < air.heat.need && heavy.cool.need < light.cool.need && light.cool.need < air.cool.need && air.heat.need > 0 && heavy.holds > 3 * air.holds,
      `heating ${air.heat.need.toFixed(0)}, ${light.heat.need.toFixed(0)} and ${heavy.heat.need.toFixed(0)} kWh a year for bare air, a light and a heavy building (which holds its heat ${heavy.holds.toFixed(0)} hours)`);
  }
  // A year with seasons, days and sun (the made-up year of L11, as hours): the months and the bands add up; a window to the
  // south (the sun's side in winter at 44 N) saves heating that the same window to the north does not
  {
    let n = 0;
    const wx = year((d, h) => { const hr = h + 1, day = hr >= 9 && hr <= 17, t = 8 - 16 * Math.cos(2 * Math.PI * (d - 25) / 365) + 5 * Math.cos(2 * Math.PI * (hr - 0.5 - 15) / 24); n++; return { t, dew: Math.min(t - 12, 16), wind: day ? 5 : 2, sun: day ? 800 : 0, level: day ? 500 : 0, sky: day ? 100 : 0 }; });
    const house = (wall) => build({ mass: 'medium', leak: 'average' }, (s, a, b) => { S.addOpening(s, a[wall], 2.5, 2.4, 'window', false, 'double'); S.addDevice(s, 'heatpump', 4, 4, 0, { capacity: 4690, sheet: S.SHEET_EXAMPLE() }); S.addDevice(s, 'appliance', 9, 4, 0, { power: 200 }); });
    const north = house(0), south = house(2), rn = Season.season(north, S.createSim(north), {}, wx, { us: true }), rs = Season.season(south, S.createSim(south), {}, wx, { us: true }), rm = Season.season(south, S.createSim(south), {}, wx, {});
    const add = (list, k) => list.reduce((a, x) => a + x[k], 0);
    check('the twelve months and the bands of outdoor temperature each add up to the year: hours, heat needed and electricity',
      add(rs.months, 'hours') === 8760 && add(rs.bands, 'hours') === 8760 && near(add(rs.months, 'needHeat'), rs.heat.need, 1e-9) && near(add(rs.bands, 'needHeat'), rs.heat.need, 1e-9) && near(add(rs.months, 'elecHeat'), rs.heat.elec, 1e-9) && near(add(rs.bands, 'elecCool'), rs.cool.elec, 1e-9)
      && near(add(rs.bands, 'needCool'), rs.cool.need + rs.cool.needWet, 1e-9) && rs.months[0].hours === 744 && rs.months[1].hours === 672 && rs.months[0].needHeat > rs.months[3].needHeat && rs.months[6].needHeat === 0 && rs.months[6].needCool > 0,
      `${rs.heat.need.toFixed(0)} kWh of heat for ${rs.heat.elec.toFixed(0)} kWh (${rs.heat.cop.toFixed(2)} for one over the year), ${rs.cool.need.toFixed(0)} of cooling for ${rs.cool.elec.toFixed(0)}`);
    check('bands 5 F wide in US units and 2.5 C wide in metric, in order, every hour in its own',
      rs.bands.every((b, i) => near((b.hi - b.lo) * 1.8, 5, 1e-9) && Math.abs(((b.lo * 1.8 + 32) / 5) - Math.round((b.lo * 1.8 + 32) / 5)) < 1e-9 && b.tout >= b.lo && b.tout < b.hi && (i === 0 || b.lo > rs.bands[i - 1].lo))
      && rm.bands.every((b) => near(b.hi - b.lo, 2.5, 1e-9) && Math.abs(b.lo / 2.5 - Math.round(b.lo / 2.5)) < 1e-9 && b.tout >= b.lo && b.tout < b.hi) && near(rm.heat.elec, rs.heat.elec, 1e-9),
      `${rs.bands.length} bands from ${(rs.bands[0].lo * 1.8 + 32).toFixed(0)} to ${(rs.bands[rs.bands.length - 1].hi * 1.8 + 32).toFixed(0)} F`);
    check('a window to the south lets the winter sun in: less heating than the same window to the north, and more cooling', rs.heat.need < 0.97 * rn.heat.need && rs.cool.need > rn.cool.need && near(rs.loss, rn.loss, 1e-6),
      `heating ${rs.heat.need.toFixed(0)} against ${rn.heat.need.toFixed(0)} kWh, cooling ${rs.cool.need.toFixed(0)} against ${rn.cool.need.toFixed(0)}`);
    // over a year of real seasons the pump's heat for each kWh lies between what its sheet gives in the coldest and the mildest heating weather
    check('over the year a heat pump gives more for each kWh than in the coldest hour and less than in the mildest', rs.heat.cop > 2.0 && rs.heat.cop < 6 && rs.heat.short === 0 && rs.cool.short === 0 && rs.heat.peakAt < -5 && rs.cool.peakAt > 25);
    // the year as it is kept between visits: whole numbers, about a quarter of a megabyte, and the same answer
    const packed = Wx.packYear(wx), text = JSON.stringify(packed), back = Wx.unpackYear(JSON.parse(text)), rb = Season.season(south, S.createSim(south), {}, back, { us: true });
    check('the year kept between visits: small, and the same answer when it is read back; a damaged one is turned down',
      text.length < 400e3 && back.n === 8760 && back.place === 'Made up' && back.lat === 44 && near(rb.heat.elec, rs.heat.elec, 0.003) && near(rb.cool.elec, rs.cool.elec, 0.003)
      && Wx.unpackYear(null) === null && Wx.unpackYear({ v: 1, n: 8760 }) === null && Wx.unpackYear(Object.assign({}, packed, { t: packed.t.slice(0, 100) })) === null && Wx.unpackYear(Object.assign({}, packed, { v: 2 })) === null,
      `${(text.length / 1000).toFixed(0)} thousand characters; ${rb.heat.elec.toFixed(1)} against ${rs.heat.elec.toFixed(1)} kWh`);
  }
  // a mild day: 15 C outdoors, sun enough to settle it at 35 C. Shut, holding 25 C takes 1,000 W of cooling; with the
  // windows opened it stays at 25 C and nothing runs. Warmer than the setting to begin with, opening them brings it straight down.
  {
    const shut = step(25, 15, 100, 2000, 3.6e6, 20, 25, 5000, 5000), open = step(25, 15, 100, 2000, 3.6e6, 20, 25, 5000, 5000, 3600, true), hot = step(27, 15, 100, 2000, 3.6e6, 20, 25, 5000, 0, 3600, true);
    check('a mild, sunny hour: shut, the cooling runs; with the windows opened the rooms stay at the setting and nothing runs',
      Math.abs(shut.cool - 1000 * 3600) < 1e-6 && shut.aired === 0 && open.cool === 0 && open.onC === 0 && open.T === 25 && open.aired === 3600 && open.high === 0 && hot.T === 25 && hot.cool === 0 && hot.aired === 3600);
    // in a year: the made-up one, in the house with the window to the south, and the same with everything kept shut
    const wx = year((d, h) => { const hr = h + 1, day = hr >= 9 && hr <= 17, t = 8 - 16 * Math.cos(2 * Math.PI * (d - 25) / 365) + 5 * Math.cos(2 * Math.PI * (hr - 0.5 - 15) / 24); return { t, dew: Math.min(t - 12, 16), wind: day ? 5 : 2, sun: day ? 800 : 0, level: day ? 500 : 0, sky: day ? 100 : 0 }; });
    const scene = build({ mass: 'medium', leak: 'average' }, (s, a, b) => { S.addOpening(s, a[2], 2.5, 2.4, 'window', false, 'double'); S.addDevice(s, 'heatpump', 4, 4, 0, { capacity: 4690, sheet: S.SHEET_EXAMPLE() }); S.addDevice(s, 'appliance', 9, 4, 0, { power: 200 }); });
    const ro = Season.season(scene, S.createSim(scene), {}, wx, { us: true }), rs = Season.season(scene, S.createSim(scene), { mild: 'shut' }, wx, { us: true }), edge = ro.coolTo - Season.AIRING;
    check('over a year: no cooling is counted in any band that is 5 F or more under the cooling setting, the hours with the windows open are counted, and kept shut the cooling runs more',
      ro.mild && !rs.mild && ro.aired > 100 && rs.aired === 0 && ro.cool.elec < rs.cool.elec && ro.bands.every((b) => b.hi > edge + 1e-9 || (b.needCool === 0 && b.elecCool === 0)) && rs.bands.some((b) => b.hi <= edge && b.needCool > 0)
      && ro.bands.some((b) => b.needCool > 0) && near(ro.airingBelow, edge, 1e-12) && Loads.cleanDesign({}).mild === 'open' && Loads.cleanDesign({ mild: 'shut' }).mild === 'shut' && S.normalize(Object.assign(JSON.parse(JSON.stringify(scene)), { design: { mild: 'shut' } })).design.mild === 'shut',
      `windows open ${ro.aired.toFixed(0)} hours; cooling ${ro.cool.elec.toFixed(0)} kWh, or ${rs.cool.elec.toFixed(0)} with everything shut`);
  }
  // the price of a kWh is kept with the layout
  {
    const scene = build({}, openings), kept = S.normalize(Object.assign(JSON.parse(JSON.stringify(scene)), { design: { price: 0.31 } }));
    check('the price of a kWh: 17 cents until it is set, kept with the layout, never below nothing',
      Loads.cleanDesign({}).price === 0.17 && Loads.cleanDesign(kept.design).price === 0.31 && Loads.cleanDesign({ price: -1 }).price === 0 && Loads.cleanDesign({ price: 'x' }).price === 0.17 && S.normalize(Object.assign(JSON.parse(JSON.stringify(scene)), { design: { price: -2 } })).design.price === undefined);
  }
}

console.log('L13. cells of 8 in, 1 ft and 2 ft: fields for big buildings');
{
  const FT = 0.3048, IN = 0.0254, U = 4 * IN;
  const S3 = require(path.join(__dirname, '..', 'js', 'scene3.js'));
  const plan = () => { const s = S.newScene('plan'); S.convertGrid(s, 'ft'); s.env = Object.assign(s.env, { tout: -8.333, tinit: 21.111, wind: 0, rhOut: 50, rhIn: 40, mass: 'none', ceiling: 'r19', leak: 'none', floor: 'none' }); return s; };
  const on = (key) => { const s = plan(); S.setField(s, key); return s; };
  const mid = (s, ft) => (S.isCoarse(s) ? (Math.floor(ft * FT / s.dx) + 0.5) * s.dx : Math.round(ft * FT / s.dx) * s.dx);      // through the middle of a cell (on a line of the grid on the ordinary cells)
  const BIG = ['x2', 'x3', 'x6'];

  // ---- the fields
  {
    const got = BIG.map((key) => { const s = on(key); return { key, cell: s.dx / IN, w: s.nx * s.dx / FT, h: s.ny * s.dx / FT, n: s.nx + 'x' + s.ny, again: S.fieldOf(S.normalize(JSON.parse(JSON.stringify(s)))), big: S.isCoarse(s) && S.isLarge(s) && !S.isFine(s) }; });
    const m = S.newScene('plan'); S.setField(m, 'x6');
    check('three fields on bigger cells: 8 in, 1 ft and 2 ft (20, 30, 60 cm), 256 by 160 of them, up to 512 ft by 320 ft; a saved layout opens on the same field',
      got.every((g, i) => near(g.cell, [8, 12, 24][i], 1e-9) && near(g.w, [170 + 2 / 3, 256, 512][i], 1e-9) && near(g.h, [106 + 2 / 3, 160, 320][i], 1e-9) && g.n === '256x160' && g.again === g.key && g.big) && near(m.dx, 0.6, 1e-9) && near(m.nx * m.dx, 153.6, 1e-9),
      got.map((g) => `${g.cell.toFixed(0)} in: ${g.w.toFixed(1)} by ${g.h.toFixed(1)} ft`).join('; '));
    const sec = S.newScene('section'), secFile = S.normalize(Object.assign(JSON.parse(JSON.stringify(sec)), { dx: 0.3, nx: 256, ny: 160 }));
    check('they are for floor plans: a side view keeps the ordinary cells', S.setField(sec, 'x3') === false && !S.isCoarse(sec) && !S.isCoarse(secFile));
  }
  // ---- a layout keeps its sizes from field to field
  {
    const s = plan(), [top, right] = S.addRoom(s, 20 * U, 20 * U, 110 * U, 70 * U, 'insulated', 2 * U);
    const o = S.addOpening(s, top, 30 * U, 9 * U, 'door', false), d = S.addDevice(s, 'rtu', 60 * U, 40 * U, 0);
    const lens = () => s.walls.map((w) => S.wallLen(w)), l0 = lens(), at0 = [s.walls[0].x1, s.walls[0].y1, d.x, d.y];
    const off = () => [(s.walls[0].x1 + s.walls[1].x2) / 2 - s.nx * s.dx / 2, (s.walls[0].y1 + s.walls[1].y2) / 2 - s.ny * s.dx / 2], c0 = off();
    const ok = S.setField(s, 'x6'), l1 = lens(), c1 = off();
    check('to the 2 ft field: every wall, door and unit keeps its real size, and the building its place about the middle of the field',
      ok && S.fieldOf(s) === 'x6' && l1.every((l, i) => near(l, l0[i], 1e-9)) && near(o.w, 9 * U, 1e-9) && near(o.pos, 30 * U, 1e-9) && near(d.w, 15 * U, 1e-9) && Math.abs(c1[0] - c0[0]) < 1e-6 && Math.abs(c1[1] - c0[1]) < 1e-6 && near(s.walls[0].t, 2 * U, 1e-9),
      `walls ${l1.map((l) => (l / FT).toFixed(0)).join(', ')} ft; a ${(o.w / FT).toFixed(0)} ft door`);
    const back = S.setField(s, 'normal');
    check('and back to the normal field everything is where it was', back && S.fieldOf(s) === 'normal' && near(s.walls[0].x1, at0[0], 1e-9) && near(s.walls[0].y1, at0[1], 1e-9) && near(d.x, at0[2], 1e-9) && near(d.y, at0[3], 1e-9));
    const big = on('x3'); S.addRoom(big, mid(big, 20), mid(big, 20), mid(big, 220), mid(big, 100), 'insulated', 2 * U);
    check('a building 200 ft long stays on a field that holds it', S.setField(big, 'large') === false && S.setField(big, 'x2') === false && S.fieldOf(big) === 'x3' && S.setField(big, 'x6') === true);
    void right;
  }
  // ---- walls on the grid
  {
    // the same room drawn at eight places against the cells: through the middle of a cell, on the line between two, and between
    const tries = [];
    for (const key of BIG) for (const [fx, fy] of [[0.5, 0.5], [0, 0], [0.25, 0.8], [0.99, 0.01]]) {
      const s = on(key), dx = s.dx, x1 = (60 + fx) * dx, y1 = (40 + fy) * dx;
      S.addRoom(s, x1, y1, x1 + 100 * dx, y1 + 60 * dx, 'insulated', 2 * U);
      const sim = S.createSim(S.normalize(s)), j = 70, i = 110;
      let across = 0, down = 0;
      for (let q = 0; q < sim.nx; q++) if (sim.solid[q + j * sim.nx]) across++;
      for (let q = 0; q < sim.ny; q++) if (sim.solid[i + q * sim.nx]) down++;
      tries.push({ key, rooms: sim.rooms.length, across, down, cells: sim.rooms[0] ? sim.rooms[0].length : 0 });
    }
    check('a wall is one cell thick wherever it is drawn, the room is closed, and it is 99 by 59 cells inside (drawn 100 by 60 cells from wall middle to wall middle)',
      tries.every((t) => t.rooms === 1 && t.across === 2 && t.down === 2 && t.cells === 99 * 59), tries.filter((t) => !(t.rooms === 1 && t.across === 2 && t.down === 2 && t.cells === 99 * 59)).map((t) => JSON.stringify(t)).join(' ') || '12 placings');
    const s = on('x6'), cx = mid(s, 250), cy = mid(s, 160), r = 40 * FT;
    S.addWall(s, cx - r, cy, cx, cy - r, 'insulated', 2 * U); S.addWall(s, cx, cy - r, cx + r, cy, 'insulated', 2 * U); S.addWall(s, cx + r, cy, cx, cy + r, 'insulated', 2 * U); S.addWall(s, cx, cy + r, cx - r, cy, 'insulated', 2 * U);
    const sim = S.createSim(S.normalize(s)), area = sim.rooms.length === 1 ? sim.rooms[0].length * s.dx * s.dx / FT / FT : 0;
    check('slanted walls stay airtight on 2 ft cells: a diamond of 80 ft across is one room of about 3,200 sq ft', sim.rooms.length === 1 && near(area, 3200, 0.12), `${sim.rooms.length} room, ${area.toFixed(0)} sq ft`);
    const dims = BIG.map((key) => { const q = on(key); S.addRoom(q, mid(q, 40), mid(q, 40), mid(q, 40) + 96 * FT, mid(q, 40) + 60 * FT, 'insulated', 2 * U); const sm = S.createSim(S.normalize(q)); return Loads.takeoff(q, sm)[0].area / FT / FT; });
    const hand = [(96 - 8 / 12) * (60 - 8 / 12), 95 * 59, 94 * 58];
    check('a room 96 ft by 60 ft with 8 in walls: the size it is drawn on 8 in cells, 4 in narrower each way on 1 ft cells, 16 in on 2 ft cells', dims.every((a, i) => near(a, hand[i], 1e-6)),
      dims.map((a, i) => `${a.toFixed(0)} sq ft (by hand ${hand[i].toFixed(0)})`).join('; ') + `; as drawn ${hand[0].toFixed(0)}`);
  }
  // ---- doors and windows
  {
    const s = on('x6'), dx = s.dx, x1 = mid(s, 100), y1 = mid(s, 100);
    const [top, right, bottom] = S.addRoom(s, x1, y1, x1 + 100 * FT, y1 + 60 * FT, 'insulated', 2 * U);
    const part = S.addWall(s, x1 + 60 * FT, y1, x1 + 60 * FT, y1 + 60 * FT, 'drywall', U);
    const door = S.addOpening(s, part, 30 * FT, 3 * FT, 'door', true), dock = S.addOpening(s, bottom, 30 * FT, 9 * FT, 'door', false);
    const slit = S.addOpening(s, top, 21 * FT, 20 * IN, 'window', false, 'double'), wide = S.addOpening(s, top, 81 * FT, 5 * FT, 'window', false, 'double'), corner = S.addOpening(s, right, 2.5 * FT, 3 * FT, 'door', true);
    const scene = S.normalize(s), sim = S.createSim(scene);
    const cellsOf = (o) => { const w = S.rasterLine(scene.walls.find((q) => q.id === o.wall), dx); return S.openingCells(sim, w, o, S.rasterHalf(w.t, dx)); };
    const cd = cellsOf(door), ck = cellsOf(dock), cs = cellsOf(slit), cw = cellsOf(wide), cc = cellsOf(corner);
    check('on 2 ft cells a 3 ft door is one cell and stands open, a 9 ft dock door four cells; two rooms, joined by the open door',
      cd.cells.length === 1 && !sim.solid[cd.cells[0]] && ck.cells.length === 4 && ck.cells.every((c) => sim.solid[c]) && sim.rooms.length === 2, `${cd.cells.length} and ${ck.cells.length} cells; ${sim.rooms.length} rooms`);
    // shut, an opening passes the heat of its real width: conductance x cell width x share = conductance x real width
    const ua = (oc) => oc.cells.reduce((t, c) => t + sim.kCond[c] / (2 * S.rasterHalf(2 * U, dx)) * dx, 0);
    check('a window 20 in wide, narrower than a cell, is still there: one cell, passing the heat of 20 in of glass; a 5 ft one two cells, passing 5 ft; a 9 ft door 9 ft',
      cs.cells.length === 1 && near(cs.share, 20 / 24, 1e-9) && near(ua(cs), 4.9 * 20 * IN, 1e-6) && cw.cells.length === 2 && near(ua(cw), 4.9 * 5 * FT, 1e-6) && near(ua(ck), 3.0 * 9 * FT, 1e-6),
      `${(ua(cs) / 4.9 / IN).toFixed(1)} in and ${(ua(cw) / 4.9 / FT).toFixed(2)} ft of glass, ${(ua(ck) / 3.0 / FT).toFixed(2)} ft of door`);
    const cornerCell = sim.cellAt(x1 + 100 * FT, y1);
    check('a door drawn at the very end of a wall does not open the corner', cc.cells.length === 1 && !cc.cells.includes(cornerCell) && sim.solid[cornerCell] === 1);
    const rep = Loads.report(scene, sim, { heat: WINTER }), win = rep.rooms.reduce((t, r) => t + r.heat.windows, 0), z = S.openingSpan(scene.openings[2], scene.depth), tall = z[1] - z[0];
    const handWin = Udouble * (20 * IN + 5 * FT) * tall * dT;
    check('the loads report counts windows and doors by their real size on any cells', near(win, handWin, 1e-6), `windows ${win.toFixed(1)} W (by hand ${handWin.toFixed(1)})`);
  }
  // ---- the same building on every field
  {
    const one = (key) => {
      const s = on(key); s.env.leak = 'average'; s.depth = 8 * FT;
      const x1 = mid(s, 6), y1 = mid(s, 4), [top, right, bottom] = S.addRoom(s, x1, y1, x1 + 30 * FT, y1 + 18 * FT, 'insulated', 2 * U);
      S.addOpening(s, top, 10 * FT, 4 * FT, 'window', false, 'double'); S.addOpening(s, bottom, 12 * FT, 3 * FT, 'door', false);
      S.addDevice(s, 'exhaust', x1 + 30 * FT, y1 + 9 * FT, 0, { flow: -0.2 });
      const scene = S.normalize(s), sim = S.createSim(scene), h = Loads.report(scene, sim, { heat: WINTER }).rooms[0].heat;
      return { total: h.total, glass: h.windows, doors: h.doors, p: S.pressureAt(sim, sim.rooms[0][0]) };
    };
    const n = one('normal'), g = BIG.map(one);
    check('a house 30 ft by 18 ft: on 8 in cells the report is the same as on the normal field, on 1 ft cells within 2%, on 2 ft cells within 6%; its windows and doors the same on all',
      near(g[0].total, n.total, 1e-6) && near(g[1].total, n.total, 0.02) && near(g[2].total, n.total, 0.06) && g.every((x) => near(x.glass, n.glass, 1e-6) && near(x.doors, n.doors, 1e-6)),
      `${n.total.toFixed(0)} W; ${g.map((x) => x.total.toFixed(0)).join(', ')} W`);
    check('an exhaust fan pulls the house to the same pressure: the same on 8 in cells, within 5% on 1 ft cells', n.p < -5 && near(g[0].p, n.p, 0.005) && near(g[1].p, n.p, 0.05), `${n.p.toFixed(1)} Pa; ${g.map((x) => x.p.toFixed(1)).join(', ')} Pa`);
  }
  // ---- the running model against the report
  {
    const got = ['x3', 'x6'].map((key) => {
      const s = on(key), x1 = mid(s, 60), y1 = mid(s, 50);
      S.addRoom(s, x1, y1, x1 + 60 * FT, y1 + 32 * FT, 'stud2x4', 2 * U);
      S.addDevice(s, 'baseboard', x1 + 5 * FT, y1 + 16 * FT, 0, { power: 60000, setpoint: 21.111 });
      const scene = S.normalize(s), sim = S.createSim(scene), rep = Loads.report(scene, sim, { heat: WINTER });
      let Dt = 5; while (sim.time < 10 * 3600) Dt = S.fastForward(sim, Math.min(Dt, 120), scene);
      return { key, out: sim.units[0].out, t: sim.units[0].sense, rep: rep.heat.total };
    });
    check('a heated room 60 ft by 32 ft run to rest on 1 ft and on 2 ft cells: its heater settles within 3% of the report', got.every((g) => Math.abs(g.t - 21.111) < 0.1 && near(g.out, g.rep, 0.03)),
      got.map((g) => `${g.key === 'x3' ? '1 ft' : '2 ft'}: the model ${g.out.toFixed(0)} W, the report ${g.rep.toFixed(0)} W`).join('; '));
  }
  // ---- things smaller than a cell
  {
    const s = on('x6'), dx = s.dx, x1 = mid(s, 100), y1 = mid(s, 100);
    S.addRoom(s, x1, y1, x1 + 60 * FT, y1 + 40 * FT, 'insulated', 2 * U);
    S.addDevice(s, 'person', x1 + 20.3 * FT, y1 + 20.9 * FT, 0);
    // a heater whose own outline lies inside the cell of the wall it stands against
    const hx = x1 + 0.7 * dx, hy = y1 + 20 * FT;
    S.addDevice(s, 'heater', hx, hy, 0, { power: 1500, w: 2 * U, h: 6 * U });
    S.addDevice(s, 'wallfan', x1 + 60 * FT, y1 + 20 * FT, 0);
    S.addOpening(s, s.walls[0], 30 * FT, 6 * FT, 'window', true, 'double');
    const scene = S.normalize(s), sim = S.createSim(scene), vol = dx * dx * sim.depth;
    let watts = 0, cells = 0, inWall = 0;
    for (let c = 0; c < sim.n; c++) if (sim.heat[c]) { watts += sim.heat[c] * vol; cells++; if (sim.solid[c] || sim.roomOf[c] !== 0) inWall++; }
    check('a person and a small heater, each smaller than a 2 ft cell, have a cell of the room each and give all their heat (1,575 W)', cells === 2 && inWall === 0 && near(watts, 1575, 1e-4), `${watts.toFixed(0)} W in ${cells} cells`);
    const fan = scene.devices.find((d) => d.as === 'wallfan');
    let held = 0, faces = 0;
    for (const [, v] of sim.heldU) { held += Math.abs(v) * dx * sim.depth; faces++; }
    for (const [, v] of sim.heldV) { held += Math.abs(v) * dx * sim.depth; faces++; }
    check('a fan set through the wall has its hole, one cell, and moves its rated air through it', faces === 1 && near(held, fan.thru, 0.02), `${(held * 2118.88).toFixed(0)} CFM through ${faces} face (rated ${(fan.thru * 2118.88).toFixed(0)})`);
  }
  // ---- drawing on the big cells
  {
    const s = on('x6'), st = S.snapSteps(s), n = S.snapSteps(plan());
    check('drawing snaps to the middle of a cell, a cell at a time, and with Alt to 4 in; the normal field snaps as before', near(st.coarse, 2 * FT, 1e-9) && near(st.off, FT, 1e-9) && near(st.fine, U, 1e-9) && near(S.editStep(s), U, 1e-9) && n.off === 0 && near(n.coarse, FT, 1e-9) && near(n.fine, U, 1e-9));
    const w = S.addWall(s, mid(s, 101), mid(s, 101), mid(s, 201), mid(s, 101), 'insulated', 2 * U);
    const len = S.setWallLength(s, w, S.parseLen("37' 5\"", true));
    check('a typed length is kept to 4 in on any cells: 37 ft 5 in becomes 37 ft 4 in', near(len, 37 * FT + 4 * IN, 1e-6) && near(S.wallLen(w), 37 * FT + 4 * IN, 1e-6), `${(len / FT).toFixed(3)} ft`);
  }
  // ---- 3D air
  {
    const s = on('x6'); s.depth = 24 * FT; s.air3d = true;
    const x1 = mid(s, 100), y1 = mid(s, 100), [top] = S.addRoom(s, x1, y1, x1 + 100 * FT, y1 + 60 * FT, 'insulated', 2 * U);
    const part = S.addWall(s, x1 + 60 * FT, y1, x1 + 60 * FT, y1 + 60 * FT, 'drywall', U);
    S.addOpening(s, part, 30 * FT, 3 * FT, 'door', true); S.addOpening(s, top, 30 * FT, 3 * FT, 'window', false, 'double');
    S.addDevice(s, 'unitheater', x1 + 10 * FT, y1 + 30 * FT, 0, { setpoint: 25 });
    const scene = S.normalize(s), sim2 = S.createSim(scene), g = S3.grid3(scene, sim2), air = S3.create3(scene, sim2);
    const s3x = on('x3'); s3x.depth = 12 * FT; const g3 = S3.grid3(s3x, null);
    check('3D air on the big cells works on cells twice as big: 4 ft cubes on the 2 ft field (a 24 ft roof is 6 layers), 2 ft on the 1 ft field', g.nx === 128 && g.ny === 80 && near(g.h, 4 * FT, 1e-9) && g.nzR === 6 && near(g3.h, 2 * FT, 1e-9) && g3.nzR === 6,
      `${g.nx} x ${g.ny} x ${g.nz} cells of ${(g.h / FT).toFixed(0)} ft`);
    const z = S.openingSpan(scene.openings[1], scene.depth), glassA = 3 * FT * (z[1] - z[0]), rGlass = 1 / 4.9;
    let ga = 0, nGlass = 0;
    for (let m = 0; m < air.wallN; m++) if (Math.abs(air.sunWalls[m].rs - rGlass) < 1e-9) { ga += air.wallGa[m]; nGlass++; }
    const open = air.sunWin.filter((q) => q.trans === 1).length;
    check('there a 3 ft window, smaller than a face, is one face passing the heat of its real area, and a 3 ft door standing open is open: one face wide, two layers high',
      nGlass === 1 && near(ga, glassA / (rGlass / 2 + 1 / FILM_STILL), 1e-4) && open === 2 && air.rooms.length === 2, `${nGlass} face of glass, ${open} open faces; ${air.rooms.length} rooms`);
    let worst = 0;
    for (let k = 0; k < 150; k++) { S.control(air, S3.DT3); air.step(S3.DT3); if (k % 50 === 49) worst = Math.max(worst, air.maxDivergenceError()); }
    let bad = 0; for (let c = 0; c < air.n; c++) if (!Number.isFinite(air.T[c])) bad++;
    check('and it runs: the unit heater comes on, no air is made or lost', bad === 0 && worst < 1e-3 && air.units.length === 1 && air.units[0].out > 0, `divergence ${worst.toExponential(1)}, heater ${air.units[0].out.toFixed(0)} W`);
  }
  // ---- the example
  {
    const ex = S.EXAMPLES.find((e) => e.id === 'warehouse');
    const run = (mau) => {
      const sc = ex.build(); sc.devices.find((d) => d.as === 'makeupair').on = mau;
      const scene = S.normalize(sc), sim = S.createSim(scene), door = scene.openings.find((o) => o.kind === 'door' && o.open && o.w > 2);
      let Dt = 5; while (sim.time < 1500) Dt = S.fastForward(sim, Math.min(Dt, 60), scene);
      const f = S.openingFlow(scene, sim, door);
      return { field: S.fieldOf(scene), rooms: sim.rooms.length, net: (f.sideFwd === -2 ? f.back - f.fwd : f.fwd - f.back) * 2118.88, heat: sim.units.filter((u) => u.cap > 50000).reduce((t, u) => t + u.out, 0) };
    };
    const off = run(false), onn = run(true);
    check('the warehouse example, on 2 ft cells: with the make-up air unit off the roof fan\'s 5,000 CFM comes in at the open dock door; switched on, the door goes quiet and the heaters do less',
      off.field === 'x6' && off.rooms === 2 && near(off.net, 5000, 0.1) && Math.abs(onn.net) < 600 && onn.heat < 0.75 * off.heat,
      `${off.net.toFixed(0)} CFM in at the door and ${(off.heat * 3.412 / 1000).toFixed(0)}k BTU/h of heating; with make-up air ${onn.net.toFixed(0)} CFM and ${(onn.heat * 3.412 / 1000).toFixed(0)}k BTU/h`);
  }
}

console.log('L14. the report to print: the drawing to scale, the equipment by its tags, what the building is made of');
{
  const Report = require(path.join(__dirname, '..', 'js', 'report.js'));
  const attr = (el, name) => { const m = new RegExp('\\b' + name + '="([^"]*)"').exec(el); return m ? m[1] : null; };
  const els = (svg, re) => svg.match(re) || [];

  // (a) The two-room building (9.2 by 4.2 m over its walls) on A4. By hand: sideways the drawing has 271.6 by
  //     158.6 mm (the sheet less 12.7 mm all round and 26 mm for the title), and the building needs 26 and 30 mm
  //     round it. At 1:25 it would be 368 mm wide: too big. At 1:50 it is 184 + 26 = 210 by 84 + 30 = 114 mm.
  //     Upright there are 184.6 mm across: 1:50 no longer fits, 1:75 (122.7 + 26 mm) does.
  const scene = build({}, (s, a, b) => {
    openings(s, a, b);
    S.addDevice(s, 'heatpump', 2.3, 4, 0, { capacity: 3000 });
    S.addDevice(s, 'baseboard', 10.7, 4, 180, { power: 1000 });
    S.addDevice(s, 'bathfan', 9, 3, 0);
    S.addDevice(s, 'person', 4, 4, 0); S.addDevice(s, 'person', 5, 4, 0); S.addDevice(s, 'person', 5, 5, 0, { on: false });
    S.addDevice(s, 'fridge', 6.2, 5.2, 0);
    S.addDevice(s, 'sensor', 4, 3, 0);
  });
  const sim = S.createSim(scene), D = { heat: WINTER };
  const side = Report.fit(scene, { us: false }), up = Report.fit(scene, { us: false, sideways: false });
  check('the scale is the biggest standard one that fits the sheet: 1 : 50 on A4 sideways, 1 : 75 upright; the sheet turns sideways for a building wider than it is deep',
    side.sheet === 'a4' && side.sideways === true && side.scale.ratio === 50 && up.scale.ratio === 75 && Math.abs(side.box.drawW - 271.6) < 0.01 && Math.abs(side.box.drawH - 158.6) < 0.01,
    `${side.scale.label} sideways (${side.box.drawW.toFixed(1)} by ${side.box.drawH.toFixed(1)} mm for the drawing), ${up.scale.label} upright`);
  const want100 = Report.fit(scene, { us: false, ratio: 100 }), want25 = Report.fit(scene, { us: false, ratio: 25 });
  check('a scale that is asked for is used when the drawing fits at it (1 : 100), and not when it does not (1 : 25 gives 1 : 50); the list offers only those that fit',
    want100.scale.ratio === 100 && want25.scale.ratio === 50 && side.scales[0].ratio === 50 && side.scales.every((q) => q.ratio >= 50),
    `asked 1 : 100: ${want100.scale.label}; asked 1 : 25: ${want25.scale.label}; offered ${side.scales.map((q) => q.label).join(', ')}`);

  // (b) to scale: at 1:50 a metre is 20 mm. Room A's north wall is drawn 5 m long between wall centres and runs
  //     on to the far faces of the walls it meets (0.1 m at each end): 5.2 m is 104 mm, and 0.2 m thick is 4 mm.
  const d = Report.drawing(scene, sim, { us: false }), walls = els(d.svg, /<rect [^>]*class="wall"[^>]*>/g);
  const north = walls.find((w) => attr(w, 'data-id') === String(scene.walls[0].id));
  check('the drawing is to scale: the sheet of it 210 by 114 mm, a 5 m wall 104 mm long with its corners and 4 mm thick, 20 mm for each metre',
    Math.abs(d.w - 210) < 0.01 && Math.abs(d.h - 114) < 0.01 && attr(d.svg, 'width') === '210mm' && attr(d.svg, 'height') === '114mm' && attr(d.svg, 'viewBox') === '0 0 210 114'
    && north && Math.abs(+attr(north, 'width') - 104) < 0.02 && Math.abs(+attr(north, 'height') - 4) < 0.02 && Math.abs(d.k - 20) < 1e-9,
    `${attr(d.svg, 'width')} by ${attr(d.svg, 'height')}; the wall ${north ? attr(north, 'width') + ' by ' + attr(north, 'height') : '?'} mm`);
  const bar = els(d.svg, /<g class="bar"[^>]*>.*?<\/g>/g)[0] || '', barRect = els(bar, /<rect [^>]*>/g)[0] || '';
  check('the scale bar is 2 m long: 40 mm on the paper', Math.abs(d.bar - 2) < 1e-9 && Math.abs(+attr(barRect, 'width') - 40) < 0.02, `${d.bar} m, ${attr(barRect, 'width')} mm`);
  check('everything drawn is there: 8 walls, 3 openings (the door with the arc it swings through), 3 pieces of equipment, 4 faint things, and no sensor',
    walls.length === 8 && d.counts.walls === 8 && els(d.svg, /<g [^>]*class="op /g).length === 3 && els(d.svg, /class="swing"/g).length === 1 && els(d.svg, /class="eq"/g).length === 3 && d.counts.gains === 4
    && els(d.svg, /class="gain"/g).length === 4 && !/NaN|undefined|Infinity/.test(d.svg),
    `${walls.length} walls, ${els(d.svg, /<g [^>]*class="op /g).length} openings, ${els(d.svg, /class="eq"/g).length} equipment, ${d.counts.gains} faint`);
  // sizes: on the six outside walls (5 m twice, 4 m four times); the two walls between the rooms have none
  const sizes = els(d.svg, /<text [^>]*class="size"[^>]*>[^<]*<\/text>/g).map((t) => />([^<]*)</.exec(t)[1]).filter((t) => / m$/.test(t) && t !== '1 m' && t !== '2 m');
  check('each outside wall has its length beside it, and the walls between rooms do not', d.sizes === 6 && sizes.filter((t) => t === '5 m').length === 2 && sizes.filter((t) => t === '4 m').length === 4, `${d.sizes} sizes: ${sizes.join(', ')}`);

  // (c) tags and the schedule
  const eq = Report.equipment(scene, sim, D, false), rep = Loads.report(scene, sim, D);
  const hp = eq.find((r) => r.tag === 'HP-1'), bb = eq.find((r) => r.tag === 'BB-1'), ef = eq.find((r) => r.tag === 'EF-1');
  const hpDev = scene.devices.find((q) => q.kind === 'heatpump');
  check('the schedule has a row for each tag on the drawing, and no other: HP-1, BB-1, EF-1',
    eq.length === 3 && !!hp && !!bb && !!ef && d.tags.length === 3 && d.tags.map((t) => t.tag).sort().join() === eq.map((r) => r.tag).sort().join() && d.tags.every((t) => d.svg.includes('>' + t.tag + '</text>')),
    eq.map((r) => r.tag + ' ' + r.what + ' in ' + r.roomName).join('; '));
  check('its figures are the model\'s: the heat pump the most its size gives on the two design days, the baseboard its 1,000 W on a thermostat at 21.1 °C, the bath fan its 80 CFM',
    hp && near(hp.heat, S.heatPumpMost(S.heatPumpSpec(hpDev), true, WINTER.tout), 1e-9) && near(hp.cool, S.heatPumpMost(S.heatPumpSpec(hpDev), false, Loads.cleanDesign(D).cool.tout), 1e-9) && hp.heat > 0 && hp.cool > 0
    && bb.heat === 1000 && bb.set === '21.1 °C' && bb.cool === 0 && near(ef.flow, 0.03776, 1e-9) && ef.heat === 0 && /outdoors/.test(ef.notes),
    `HP-1 ${Math.round(hp.heat)} W of heat at ${WINTER.tout.toFixed(1)} °C and ${Math.round(hp.cool)} W of cooling; BB-1 ${bb.heat} W, set to ${bb.set}; EF-1 ${(ef.flow * 1000).toFixed(1)} L/s`);
  check('and they add up to what the loads report says the heating can give, room by room',
    rep.rooms.every((rm) => near(eq.filter((r) => r.room === rm.index).reduce((a, r) => a + r.heat, 0) || 1e-12, rm.canHeat || 1e-12, 1e-9)) && near(eq.reduce((a, r) => a + r.heat, 0), rep.canHeat, 1e-9),
    rep.rooms.map((rm) => `${rm.name}: ${Math.round(rm.canHeat)} W`).join(', '));
  const overlap = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  const clear = (dr) => { const b = dr.tags.map((t) => t.box).concat(dr.rooms.map((r) => r.box)); for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) if (overlap(b[i], b[j])) return false; return true; };
  const inside = (dr) => dr.tags.map((t) => t.box).concat(dr.rooms.map((r) => r.box)).every((b) => b[0] >= 0 && b[1] >= 0 && b[2] <= dr.w && b[3] <= dr.h);
  check('no tag or room name lies on another, and all are on the sheet', clear(d) && inside(d), `${d.tags.length} tags, ${d.rooms.length} names`);
  const g = Report.gains(scene, sim), ppl = g.find((q) => q.what === 'Person' && q.on), off = g.find((q) => q.what === 'Person' && !q.on), fr = g.find((q) => q.what === 'Refrigerator');
  check('the people and the things that give off heat are counted by room: two people at 75 W, one switched off set apart, a refrigerator at 150 W',
    g.length === 3 && ppl && ppl.count === 2 && ppl.each === 75 && off && off.count === 1 && fr && fr.each === 150 && fr.count === 1 && near(g.filter((q) => q.on).reduce((a, q) => a + q.each * q.count, 0), rep.cool.people + rep.cool.equipment, 1e-9),
    g.map((q) => `${q.count} × ${q.what} ${q.each} W${q.on ? '' : ' (off)'}`).join(', '));

  // (d) what it is made of. By hand: 34 m of wall (two rooms of 5 by 4 and 4 by 4 m); outside wall, clear inside:
  //     A 4.8 + 4.8 + 3.8 m and B 3.8 + 3.8 + 3.8 m, 2.5 m high, less 2.88 m2 of glass and 1.827 m2 of door.
  const made = Report.constructions(scene, sim, D, false), wall = made.walls[0];
  const byHand = (13.4 + 11.4) * 2.5 - 2 * glass - door;
  check('walls: one kind, 34 m of it, R 2.0, and the outside wall less its windows and door as the hand sum has it',
    made.walls.length === 1 && wall.mat === 'stud2x4' && near(wall.length, 34, 1e-9) && near(wall.rsi, 2.0, 1e-9) && near(wall.outside, byHand, 0.02) && near(made.glass, 2 * glass, 0.02) && near(made.doors, door, 0.02),
    `${wall.what}: ${wall.length} m, ${wall.outside.toFixed(2)} m2 outside (by hand ${byHand.toFixed(2)}); glass ${made.glass.toFixed(2)} m2, door ${made.doors.toFixed(2)} m2`);
  const wd = made.openings.find((o) => /double/.test(o.what)), ws = made.openings.find((o) => /single/.test(o.what)), dr = made.openings.find((o) => o.kind === 'door');
  check('windows and doors by kind and size, each with the heat it passes on the winter design day',
    made.openings.length === 3 && wd && ws && dr && wd.count === 1 && near(wd.w, 1.2, 1e-9) && near(wd.h, 1.2, 1e-9) && near(wd.u, Udouble, 1e-9) && near(ws.u, Usingle, 1e-9) && near(dr.u, Udoor, 1e-9) && near(dr.w, 0.9, 1e-9) && near(dr.h, 2.03, 1e-9),
    made.openings.map((o) => `${o.count} × ${o.what} ${o.w} by ${o.h.toFixed(2)} m, U ${o.u.toFixed(2)}`).join('; '));
  const fact = (k) => (made.facts.find((f) => f[0] === k) || [])[1] || '';
  check('and the settings the drawing does not show: ceiling, floor, air leaks, ceiling height',
    /R-19/.test(fact('Ceiling')) && /Crawl space/.test(fact('Under the floor')) && /12 air changes/.test(fact('Air leaks')) && fact('Ceiling height') === '2.5 m' && /10 cm/.test(fact('The model')),
    `${fact('Ceiling')}; ${fact('Under the floor')}; ${fact('Air leaks')}`);

  // (e) a name with signs in it is written out as text, not as markup
  S.nameRoom(scene, sim, 0, 'Shop <A> & "B"');
  const named = Report.drawing(scene, sim, { us: false });
  check('a room\'s name is written as plain text', named.svg.includes('Shop &lt;A&gt; &amp; &quot;B&quot;') && !named.svg.includes('<A>'), '');

  // (f) in feet: the warehouse, 200 ft 8 in by 120 ft 8 in over its walls. Letter sideways has 10 by 6.48 in for the
  //     drawing: at 1 in = 20 ft it would be 10.03 + 1.02 in wide (too big), at 1 in = 30 ft it is 6.69 + 1.02 by
  //     4.02 + 1.18 in. Tabloid sideways (16 by 8.98 in) takes 1/16 in = 1 ft: 12.54 + 1.02 by 7.54 + 1.18 in.
  const wh = S.normalize(S.EXAMPLES.find((x) => x.id === 'warehouse').build()), whSim = S.createSim(wh);
  const letter = Report.drawing(wh, whSim, { us: true }), tab = Report.fit(wh, { us: true, sheet: 'tabloid' });
  const whEq = Report.equipment(wh, whSim, wh.design, true);
  check('in feet: the 200 ft warehouse at 1 in = 30 ft on Letter and 1/16 in = 1 ft on Tabloid; a wall 200 ft long is 6.67 in on the paper',
    letter.fit.sheet === 'letter' && letter.fit.sideways && letter.scale.ratio === 360 && tab.scale.ratio === 192 && near(letter.k * 200 * 0.3048 / 25.4, 200 / 30, 1e-9) && letter.w <= letter.fit.box.drawW && letter.h <= letter.fit.box.drawH,
    `${letter.scale.label} on Letter (${(letter.w / 25.4).toFixed(2)} by ${(letter.h / 25.4).toFixed(2)} in), ${tab.scale.label} on Tabloid`);
  check('its equipment: four unit heaters UH-1 to UH-4 at 200,000 BTU/h, a make-up air unit, a roof exhaust fan at 5,000 CFM, two ceiling fans, a baseboard',
    whEq.filter((r) => /^UH-/.test(r.tag)).length === 4 && whEq.filter((r) => /^UH-/.test(r.tag)).every((r) => near(r.heat * 3.412142, 200000, 1e-4) && r.set === '60 °F') && whEq.some((r) => r.tag === 'MAU-1' && /switched off/.test(r.notes))
    && whEq.some((r) => r.tag === 'EF-1' && near(r.flow * 2118.88, 5000, 1e-3)) && whEq.filter((r) => /^CF-/.test(r.tag)).length === 2 && whEq.some((r) => r.tag === 'BB-1') && clear(letter) && inside(letter),
    whEq.map((r) => r.tag).join(', '));

  // (g) every example makes a drawing that fits its sheet, with its tags clear of each other
  const bad = [];
  let n = 0;
  for (const ex of S.EXAMPLES) {
    const s = S.normalize(ex.build()), us = s.grid === 'ft', sm = S.createSim(s), dr2 = Report.drawing(s, sm, { us });
    const any = s.walls.length + s.devices.length > 0;
    if (!any) { if (!dr2.empty || dr2.svg) bad.push(ex.id + ': not empty'); continue; }
    n++;
    const rows = Report.equipment(s, sm, s.design, us), mk = Report.constructions(s, sm, s.design, us), gn = Report.gains(s, sm);
    // (a building of several storeys: every storey's drawing, the others as the report to print makes them, on the same sheet with their own tags)
    const sts = S.storeySims(s, sm), tagsAll = sts.length > 1 ? Report.tagged(s, sm) : null;
    let things = 0, tagN = 0;
    for (const st of sts) {
      const d3 = st.live ? dr2 : Report.drawing(st.scene, st.sim, { us, sheet: dr2.fit.sheet, sideways: dr2.fit.sideways, tags: tagsAll.filter((q) => q.storey === st.k) });
      const at = sts.length > 1 ? ex.id + ' (' + st.name + ')' : ex.id;
      if (d3.empty || /NaN|undefined|Infinity/.test(d3.svg)) bad.push(at + ': a bad number');
      if (d3.w > d3.fit.box.drawW + 1e-6 || d3.h > d3.fit.box.drawH + 1e-6) bad.push(at + ': does not fit');
      if (d3.counts.walls !== st.scene.walls.filter((w) => S.wallLen(w) > 1e-6).length || d3.counts.openings !== st.scene.openings.length) bad.push(at + ': walls or openings missing');
      if (d3.tags.length !== rows.filter((r) => r.storey === st.k).length) bad.push(at + ': tags');
      if (!inside(d3)) bad.push(at + ': a label off the sheet');
      for (let i = 0; i < d3.tags.length; i++) for (let j = i + 1; j < d3.tags.length; j++) if (overlap(d3.tags[i].box, d3.tags[j].box)) bad.push(at + ': ' + d3.tags[i].tag + ' on ' + d3.tags[j].tag);
      things += st.scene.devices.filter((q) => q.kind !== 'sensor' && q.kind !== 'well' && q.kind !== 'riser').length; tagN += d3.tags.length;
    }
    if (rows.length !== tagN || new Set(rows.map((r) => r.tag)).size !== rows.length) bad.push(ex.id + ': tags');
    if (rows.length + gn.reduce((a, q) => a + q.count, 0) !== things) bad.push(ex.id + ': a thing is in neither list');
    if (s.mode === 'plan' && sm.rooms.length && !(mk.walls.length && mk.facts.length >= 8)) bad.push(ex.id + ': made of');
  }
  check('every example makes a drawing that fits its sheet, with each thing in one list or the other and no tag on another', bad.length === 0 && n >= 14, `${n} examples` + (bad.length ? ' | ' + bad.join('; ') : ''));
}

console.log('L15. choosing the equipment: sizes, the heat pumps against the load line, the air for each room, gas in the year');
{
  const Z = require(path.join(__dirname, '..', 'js', 'sizing.js')), Season = require(path.join(__dirname, '..', 'js', 'season.js')), Ducts = require(path.join(__dirname, '..', 'js', 'ducts.js'));
  const TON = 3516.85, B = 0.29307107;
  check('the size to pick is the nearest standard one at or above the load: 3.2 tons of load takes 3.5, 5 tons takes 5, 5.1 takes 6, 55 takes 60, nothing takes nothing',
    Z.pickSize(3.2 * TON).tons === 3.5 && Z.pickSize(5 * TON).tons === 5 && Z.pickSize(5.1 * TON).tons === 6 && Z.pickSize(55 * TON).tons === 60 && Z.pickSize(0).tons === 0 && near(Z.pickSize(3.2 * TON).w, 3.5 * TON, 1e-9) && Z.TON === TON);
  check('what is there against the load: short under 98% of it; much more than it needs past 150% for heating, 125% for cooling', Z.verdict(970, 1000, 1.5) === 'short' && Z.verdict(990, 1000, 1.5) === 'right' && Z.verdict(1499, 1000, 1.5) === 'right'
    && Z.verdict(1501, 1000, 1.5) === 'over' && Z.verdict(1260, 1000, Z.OVER.cool) === 'over' && Z.verdict(0, 1000, 1.5) === 'short' && Z.verdict(500, 0, 1.5) === 'none');

  // the two rooms of these checks with a heat pump from the example data sheet in room B and a baseboard in room A, in a cold place
  const cold = { heat: { tout: -25, tin: 21.111, wind: 4 }, cool: { tout: 35, tin: 24 } };
  const mk = (more) => { const scene = build({}, (s, a, b) => { openings(s, a, b); more(s); }); return { scene, sim: S.createSim(scene) }; };
  const one = mk((s) => { S.addDevice(s, 'heatpump', 10.6, 4, 180, { mode: 'auto', sheet: S.SHEET_EXAMPLE() }); S.addDevice(s, 'baseboard', 2.4, 4, 0, { power: 1500 }); S.addDevice(s, 'person', 4, 4, 0); S.addDevice(s, 'appliance', 5, 5, 0, { power: 400 }); });
  const rep = Loads.report(one.scene, one.sim, cold), C = Z.choose(one.scene, one.sim, cold, rep), L = C.line, line = Z.loadLine(one.scene, one.sim, cold);
  const hp = S.heatPumpSpec(one.scene.devices.find((d) => d.kind === 'heatpump'));
  // the load line against the loads report worked out for another outdoor temperature
  const at = (t) => Loads.report(one.scene, one.sim, { heat: { tout: t, tin: 21.111, wind: 4 }, cool: cold.cool }).heat.total;
  check('the load line is the loads report\'s winter loss at each outdoor temperature (the same shell, wind and indoor temperature), down to nothing at the indoor temperature',
    near(line.need(-25), rep.heat.total, 1e-6) && near(line.need(-10), at(-10), 1e-6) && near(line.need(5), at(5), 1e-6) && line.need(21.111) === 0 && line.need(30) === 0 && near(C.heat.load, rep.heat.total, 1e-12),
    `${rep.heat.total.toFixed(0)} W at -25 C, ${line.need(-10).toFixed(0)} W at -10 C, ${line.need(5).toFixed(0)} W at 5 C`);
  // the balance point, found here on its own
  let lo = -25, hi = 21.111;
  for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (S.heatPumpMost(hp, true, m) >= line.need(m)) hi = m; else lo = m; }
  const bal = (lo + hi) / 2, pumpsAt = S.heatPumpMost(hp, true, -25);
  check('the balance point is where what the heat pump\'s data sheet gives crosses what the building needs: warmer than that the heat pump covers it, colder it falls short',
    L.balance != null && Math.abs(L.balance - bal) < 1e-6 && near(S.heatPumpMost(hp, true, L.balance), line.need(L.balance), 1e-6) && L.balance > -25 && L.balance < 10 && S.heatPumpMost(hp, true, L.balance + 3) > line.need(L.balance + 3) && S.heatPumpMost(hp, true, L.balance - 3) < line.need(L.balance - 3),
    `${L.balance.toFixed(1)} C (${(L.balance * 1.8 + 32).toFixed(0)} F): the sheet gives ${(S.heatPumpMost(hp, true, L.balance) / B).toFixed(0)} BTU/h there`);
  check('on the design day the heat pump gives what its sheet says for that cold, the rest has to come from other heat, and the baseboard in the layout is counted as that', near(L.pumpsAtDesign, pumpsAt, 1e-9) && near(L.backup, rep.heat.total - pumpsAt, 1e-9) && L.other === 1500 && L.pumps === 1 && L.sheets === 1
    && near(L.share, pumpsAt / rep.heat.total, 1e-9) && near(C.heat.have, pumpsAt + 1500, 1e-9) && C.heat.verdict === (pumpsAt + 1500 < 0.98 * rep.heat.total ? 'short' : 'right') && C.heat.size.tons === Z.pickSize(rep.heat.total).tons,
    `${(pumpsAt / B).toFixed(0)} BTU/h from the heat pump at -13 F for the ${(rep.heat.total / B).toFixed(0)} needed; ${(L.backup / B).toFixed(0)} from other heat (${C.heat.verdict})`);
  check('the people and equipment switched on would hold the indoor temperature alone down to where the building loses just their heat', near(L.gains, 75 + 400, 1e-9) && near(line.need(L.tfree), 475, 1e-6) && L.tfree < 21.111 && L.tfree > 10, `${L.tfree.toFixed(1)} C`);
  check('the points of the line stand at round temperatures, with the design day among them, coldest first; in US units every 5 F', L.points.some((p) => Math.abs(p.t + 25) < 1e-9) && L.points.every((p, i) => !i || p.t > L.points[i - 1].t) && L.points[0].t <= -30 && Math.abs(L.points[L.points.length - 1].t - 21.111) < 1e-9
    && Z.choose(one.scene, one.sim, cold, rep, { us: true }).line.points.filter((p) => Math.abs(p.t + 25) > 1e-6 && Math.abs(p.t - 21.111) > 1e-6).every((p) => Math.abs((p.t * 1.8 + 32) / 5 - Math.round((p.t * 1.8 + 32) / 5)) < 1e-6));
  // mild weather: the same heat pump covers the design day, and there is no balance point
  const mild = { heat: { tout: 2, tin: 21.111, wind: 0 }, cool: cold.cool }, Cm = Z.choose(one.scene, one.sim, mild);
  check('where the design day is mild the heat pump covers all of it: no balance point, nothing asked of other heat', Cm.line.balance === null && Cm.line.backup === 0 && Cm.line.share === 1 && Cm.heat.verdict !== 'short');
  // a unit set to cool only heats nothing
  const coolOnly = mk((s) => S.addDevice(s, 'heatpump', 10.6, 4, 180, { mode: 'cool', capacity: 5000 })), Cc = Z.choose(coolOnly.scene, coolOnly.sim, cold);
  check('a heat pump set to cool only is no heating: none in the layout, and the cooling is set against the summer load with its moisture', Cc.line.pumps === 0 && Cc.heat.have === 0 && Cc.heat.verdict === 'short' && Cc.cool.have === 5000
    && near(Cc.cool.load, Loads.report(coolOnly.scene, coolOnly.sim, cold).cool.total + Loads.report(coolOnly.scene, coolOnly.sim, cold).cool.latent, 1e-12) && Cc.cool.verdict === Z.verdict(5000, Cc.cool.load, 1.25));

  // the air for each room: an air handler in room A with a register in each room
  const duct = mk((s) => {
    const u = S.addDevice(s, 'ahu', 3, 4, 0, { capacity: 8000, thru: 0.25, mode: 'auto' }), sp = Ducts.portPoint(u, 'S');
    S.addRun(s, [[sp.x, sp.y], [5, 4], [9, 4]]);
    S.addRun(s, [[5, 4], [5, 5]]);
    S.addDevice(s, 'register', 5, 5, 90);
    S.addDevice(s, 'register', 9, 4, 0);
  });
  const rd = Loads.report(duct.scene, duct.sim, cold), Cd = Z.choose(duct.scene, duct.sim, cold, rd), sys = duct.sim.ductNet.systems[0];
  const regs = sys.sup.terms.map((t) => ({ room: duct.sim.roomOf[t.cells[0]], q: t.Q }));
  const want = (r) => Math.max(rd.rooms[r].heat.total / (AIR.rhoCp * 16.667), rd.rooms[r].cool.total / (AIR.rhoCp * 11.111));
  check('the air a room needs is its load over rho cp and the usual supply temperature (30 F above the room heating, 20 F below it cooling), whichever is more', Cd.rooms.length === 2 && Cd.rooms.every((r, i) => near(r.air, want(i), 1e-4) && near(r.airHeat, rd.rooms[i].heat.total / (AIR.rhoCp * 16.667), 1e-4)),
    Cd.rooms.map((r) => `${r.name}: ${(r.air * 2118.88).toFixed(0)} CFM`).join(', '));
  check('what it gets is what its registers move now, as the ducts are solved; under 90% of the need is short, over 150% is more than it needs', Cd.rooms.every((r) => near(r.gets, regs.filter((g) => g.room === r.index).reduce((a, g) => a + g.q, 0), 1e-9))
    && near(Cd.airIn, sys.Q, 1e-9) && Cd.rooms.every((r) => r.verdict === (r.gets < 0.9 * r.air ? 'short' : r.gets > 1.5 * r.air ? 'over' : 'right')),
    Cd.rooms.map((r) => `${r.name} gets ${(r.gets * 2118.88).toFixed(0)} CFM (${r.verdict})`).join(', '));
  const none = mk((s) => S.addDevice(s, 'baseboard', 2.4, 4, 0, { power: 1500 })), Cn = Z.choose(none.scene, none.sim, cold);
  check('a room with a heater of its own needs no supply air; one with nothing is marked', Cn.rooms[0].verdict === 'own' && Cn.rooms[1].verdict === 'nothing' && Cn.airIn === 0);
  // a heat pump head with no ducts moves its own air in its own room
  check('a ductless head counts with the air it moves through itself', near(C.rooms[1].gets, one.scene.devices.find((d) => d.kind === 'heatpump').thru, 1e-12) && C.rooms[0].gets === 0);

  // gas in the year: the same cold hour all year, heated by a gas unit heater
  {
    const wx = { place: 'Made up', lat: 44, lon: -100, tz: -7, n: 0, published: null, t: [], dew: [], wind: [], sun: [], level: [], sky: [], doy: [], hour: [] };
    for (let d = 1; d <= 365; d++) for (let h = 0; h < 24; h++) { wx.t.push(-8.333); wx.dew.push(-30); wx.wind.push(6.7); wx.sun.push(0); wx.level.push(0); wx.sky.push(0); wx.doy.push(d); wx.hour.push(h); wx.n++; }
    const design = { price: 0.2, gasPrice: 1.5 };
    const gas = mk((s) => S.addDevice(s, 'unitheater', 4, 4, 0, { power: 9000 })), elec = mk((s) => S.addDevice(s, 'unitheater', 4, 4, 0, { power: 9000, fuel: 'elec' }));
    const rg = Season.season(gas.scene, gas.sim, design, wx, {}), re = Season.season(elec.scene, elec.sim, design, wx, {}), load = Loads.report(gas.scene, gas.sim, design).heat.total, kWh = load * 8760 / 1000;
    const therms = kWh / 0.8 * 3.6e6 / 105.5056e6;
    check('a gas unit heater through a year of the same cold hour: the gas burned is the heat over 0.8, counted in therms (105.5 MJ each) at the price of a therm, with no electricity for heat',
      near(rg.heat.given, kWh, 1e-6) && near(rg.heat.gas, kWh, 1e-6) && near(rg.heat.gasBurned, kWh / 0.8, 1e-6) && near(rg.heat.therms, therms, 1e-6) && rg.heat.elec === 0 && near(rg.cost.heat, 1.5 * therms, 1e-6) && near(rg.cost.both, 1.5 * therms, 1e-6)
      && rg.plant.gas === 9000 && rg.gasPrice === 1.5 && near(rg.months[0].gas, kWh / 0.8 * 744 / 8760, 1e-6), `${kWh.toFixed(0)} kWh of heat from ${therms.toFixed(0)} therms: ${(1.5 * therms).toFixed(0)} at 1.50 a therm`);
    check('the same heater set to electricity draws one for one and burns nothing', near(re.heat.elec, kWh, 1e-6) && re.heat.therms === 0 && re.heat.gas === 0 && near(re.cost.heat, 0.2 * kWh, 1e-6) && re.plant.gas === 0);
    const P = Season.plant([{ kind: 'ahu', on: true, capacity: 10000, heatBy: 'gas', mode: 'auto' }, { kind: 'ahu', on: true, capacity: 7000, mode: 'auto' }]);
    check('an air handler with a gas furnace heats with gas and cools with its compressor; one without is a heat pump both ways', P.gas === 10000 && P.pumps.length === 2 && P.pumps[0].heat === false && P.pumps[0].cool === true && P.pumps[1].heat === true
      && Loads.cleanDesign({}).gasPrice === 1.2 && Loads.cleanDesign({ gasPrice: 2 }).gasPrice === 2);
  }
}

console.log('L16. two versions side by side: the figures of each, the change, what is different, payback');
{
  const Cmp = require(path.join(__dirname, '..', 'js', 'compare.js')), Season = require(path.join(__dirname, '..', 'js', 'season.js')), Wx = require(path.join(__dirname, '..', 'js', 'weatherfile.js'));
  // (the winter design day of these checks, with no wind: the walls then go by the still-air films of the hand sums above)
  const mk = (env, more) => { const scene = build(env, (s, a, b) => { openings(s, a, b); if (more) more(s, a, b); }); scene.design = { heat: WINTER }; return { scene, sim: S.createSim(scene) }; };
  const base = mk({}), A = Cmp.figures(base.scene, base.sim, null), rep = Loads.report(base.scene, base.sim, { heat: WINTER });
  const rowOf = (list, key, label) => list.find((s) => s.key === key).rows.find((r) => r.label === label);

  // one version's figures are the loads report's, carried over part by part
  {
    const H = rep.heat, C = rep.cool;
    check('a version\'s figures are the loads report\'s own, part by part; the summer parts add up to the report\'s gain with its moisture',
      A.heat.walls === H.walls && A.heat.windows === H.windows && A.heat.doors === H.doors && A.heat.ceiling === H.ceiling && A.heat.floor === H.floor && A.heat.leaks === H.leaks && A.heat.vent === H.vent && A.heat.total === H.total
      && A.heat.can === rep.canHeat && A.cool.can === rep.canCool && near(A.cool.shell + A.cool.air + A.cool.sun + A.cool.inside, C.total, 1e-12) && A.cool.total === C.total + C.latent && A.cool.latent === C.latent
      && A.year === null && A.area === rep.area && A.rooms === 2 && A.price === Loads.DEFAULTS.price,
      `${H.total.toFixed(0)} W lost, ${(C.total + C.latent).toFixed(0)} W gained`);
  }
  // against itself
  {
    const rows = Cmp.rows(A, Cmp.figures(base.scene, base.sim, null)), all = rows.flatMap((s) => s.rows), V = Cmp.verdict(A, A, 0);
    check('a layout set against itself: two parts (no year of weather), sixteen rows, every difference nothing, nothing listed as different',
      rows.map((s) => s.key).join() === 'heat,cool' && all.length === 16 && all.every((r) => r.diff === 0 && (r.pct === 0 || r.pct === null) && r.a === r.b) && Cmp.differences(base.scene, JSON.parse(JSON.stringify(base.scene))).length === 0
      && V.fair && V.heat.diff === 0 && V.year === null && V.payback === null && V.lacks === 'both',
      `${all.length} rows`);
    const c = Cmp.change(200, 150), up = Cmp.change(0, 40), down = Cmp.change(-50, -25);
    check('the change is the second less the first, and it in percent of the first; from nothing there is no percent',
      c.diff === -50 && c.pct === -25 && up.diff === 40 && up.pct === null && down.diff === 25 && down.pct === 50);
  }
  // better walls: only the walls row moves, by the ratio of the two walls' U-values
  {
    const better = mk({}, (s) => { for (const w of s.walls) w.mat = 'insulated'; }), B = Cmp.figures(better.scene, better.sim, null), rows = Cmp.rows(A, B);
    const walls = rowOf(rows, 'heat', 'Walls'), all = rowOf(rows, 'heat', 'Loss in all'), U6 = 1 / (film2 + 2.8), others = rows[0].rows.filter((r) => !['Walls', 'Loss in all'].includes(r.label));
    check('the same rooms with 2x6 walls for 2x4: the walls row falls in the ratio of the two U-values, the loss in all by the same watts, and no other row moves',
      near(walls.b / walls.a, U6 / Uwall, 1e-9) && near(all.diff, walls.diff, 1e-9) && walls.diff < 0 && near(walls.pct, 100 * (U6 / Uwall - 1), 1e-9) && near(all.pct, 100 * walls.diff / A.heat.total, 1e-9) && others.every((r) => r.diff === 0)
      && all.all === true && rowOf(rows, 'heat', 'The heating in the layout can give').have === true,
      `walls ${walls.a.toFixed(0)} -> ${walls.b.toFixed(0)} W (${walls.pct.toFixed(1)}%; by hand ${(100 * (U6 / Uwall - 1)).toFixed(1)}%); in all ${all.pct.toFixed(1)}%`);
    const d = Cmp.differences(base.scene, better.scene);
    check('and what is different is said in words: how many walls, from what to what', d.length === 1 && d[0].what === 'walls' && d[0].text === '8 walls: 2×4 studs, R-13 batts → 2×6 studs, R-19 batts', d.map((x) => x.text).join(' | '));
  }
  // a year: the same cold hour all year, electric baseboards
  const year = (fn, place) => {
    const wx = { place: place || 'Made up', lat: 44, lon: -100, tz: -7, n: 0, published: null, t: [], dew: [], wind: [], sun: [], level: [], sky: [], doy: [], hour: [] };
    for (let d = 1; d <= 365; d++) for (let h = 0; h < 24; h++) { const x = fn(d, h); wx.t.push(x.t); wx.dew.push(x.dew == null ? x.t - 30 : x.dew); wx.wind.push(x.wind == null ? 3 : x.wind); wx.sun.push(0); wx.level.push(0); wx.sky.push(0); wx.doy.push(d); wx.hour.push(h + 0.5); wx.n++; }
    return wx;
  };
  {
    const cold = year(() => ({ t: -8.333, wind: 6.7 })), design = { price: 0.2, place: 'Made up' };
    const run = (env) => { const m = mk(Object.assign({ mass: 'medium' }, env), (s) => { S.addDevice(s, 'baseboard', 4, 4, 0, { power: 9000 }); }); m.scene.design = design; return m; };
    const a = run({ ceiling: 'bare' }), b = run({ ceiling: 'r38' }), FA = Cmp.figures(a.scene, a.sim, cold), FB = Cmp.figures(b.scene, b.sim, cold), rows = Cmp.rows(FA, FB), V = Cmp.verdict(FA, FB, 1500);
    const loadA = Loads.report(a.scene, a.sim, design).heat.total, loadB = Loads.report(b.scene, b.sim, design).heat.total, saving = (loadA - loadB) * 8760 / 1000 * 0.2;
    const cost = rowOf(rows, 'year', 'Cost of heating and cooling'), elec = rowOf(rows, 'year', 'Electricity for heating');
    check('a year, the same cold hour throughout, electric heat: an insulated ceiling saves (the loss it spares) x 8,760 h x the price, and the cost row shows it',
      rows.map((s) => s.key).join() === 'heat,cool,year' && near(V.year.saving, saving, 1e-6) && near(-cost.diff, saving, 1e-6) && near(-elec.diff, (loadA - loadB) * 8.76, 1e-6) && cost.kind === 'money' && elec.kind === 'kwh' && cost.all === true
      && !rows[2].rows.some((r) => /Gas|falls short/.test(r.label)) && V.fair && V.lacks === '',
      `${(loadA - loadB).toFixed(0)} W spared: ${(saving).toFixed(0)} a year at 0.20 a kWh`);
    check('payback is what the change costs over a year\'s saving; none without a cost, and none when it costs more to run',
      near(V.payback, 1500 / saving, 1e-6) && Cmp.verdict(FA, FB, 0).payback === null && Cmp.verdict(FB, FA, 1500).payback === null && Cmp.verdict(FB, FA, 1500).year.saving < 0 && Cmp.verdict(FA, FB, -5).cost === 0,
      `${(1500 / saving).toFixed(2)} years for 1,500`);
    // the rows that are only there when they have something to say
    const weak = mk({ mass: 'medium', ceiling: 'bare' }, (s) => { S.addDevice(s, 'baseboard', 4, 4, 0, { power: 500 }); S.addDevice(s, 'unitheater', 9, 4, 0, { power: 600 }); }); weak.scene.design = design;
    const FW = Cmp.figures(weak.scene, weak.sim, cold), rw = Cmp.rows(FA, FW).find((s) => s.key === 'year').rows, gas = rw.find((r) => r.label === 'Gas burned'), short = rw.find((r) => r.label === 'Hours the heating falls short');
    check('gas burned and the hours the heating falls short get a row only where there are some', !!gas && gas.a === 0 && gas.b > 1 && gas.kind === 'therms' && !!short && short.a === 0 && near(short.b, 8760, 1e-9) && short.kind === 'hours',
      `${gas ? gas.b.toFixed(0) : '-'} therms, ${short ? short.b.toFixed(0) : '-'} h short`);
    // the same through the sheet of a report and a year worked out apart
    const viaSheet = Cmp.sheet(Loads.report(b.scene, b.sim, Loads.cleanDesign(design)), Season.season(b.scene, b.sim, Loads.cleanDesign(design), cold, {}));
    check('the figures of a layout are those of its report and its year, however they are put together', JSON.stringify(viaSheet) === JSON.stringify(FB) && FB.year.hours === 8760 && FB.year.place === 'Made up');
    // here or there, and what makes a comparison uneven
    const there = run({ ceiling: 'bare' }); there.scene.design = { price: 0.2, place: 'Elsewhere', heat: { tout: -20 } };
    const FT = Cmp.figures(there.scene, there.sim, year(() => ({ t: -20, wind: 6.7 }), 'Elsewhere')), VT = Cmp.verdict(FA, FT, 0);
    const days = run({ ceiling: 'bare' }); days.scene.design = { price: 0.2, place: 'Made up', heat: { tout: -20 } };
    const dear = run({ ceiling: 'bare' }); dear.scene.design = { price: 0.3, place: 'Made up' };
    const FD = Cmp.figures(days.scene, days.sim, cold), FP = Cmp.figures(dear.scene, dear.sim, cold);
    check('here or there: each version is worked out with its own design days and year, and the comparison says the two differ in place, in design days or in prices',
      !VT.fair && VT.unlike.join() === 'place' && FT.heat.total > FA.heat.total && FT.year.heatNeed > FA.year.heatNeed && FT.place === 'Elsewhere' && Cmp.verdict(FA, FD, 0).unlike.join() === 'days' && Cmp.verdict(FA, FP, 0).unlike.join() === 'prices'
      && near(Cmp.verdict(FA, FP, 0).year.cost.pct, 50, 1e-6),
      `${FA.heat.total.toFixed(0)} W here, ${FT.heat.total.toFixed(0)} W there`);
    const none = Cmp.figures(a.scene, a.sim, null);
    check('with a year of weather for one version only there is no year part, and it says which one lacks it', Cmp.rows(none, FB).length === 2 && Cmp.verdict(none, FB, 1500).lacks === 'a' && Cmp.verdict(FB, none, 1500).lacks === 'b' && Cmp.verdict(none, FB, 1500).payback === null);
  }
  // what is different, in words
  {
    const a = mk({}, (s) => { S.addDevice(s, 'baseboard', 4, 4, 0, { power: 1500, setpoint: 20 }); S.addDevice(s, 'person', 9, 4, 0); S.addDevice(s, 'sensor', 5, 5, 0); }).scene, b = JSON.parse(JSON.stringify(a));
    b.env.ceiling = 'r38'; b.env.leak = 'tight'; b.env.floor = 'crawl19'; b.depth = 3;
    b.openings.find((o) => o.glazing === 'single').glazing = 'lowe';
    const heater = b.devices.find((d) => d.as === 'baseboard' || d.kind === 'baseboard'); heater.power = 2500; heater.setpoint = 21;
    b.devices.splice(b.devices.findIndex((d) => d.kind === 'person'), 1);
    S.addDevice(b, 'heatpump', 9, 4, 0); S.addDevice(b, 'heatpump', 9, 5, 0);
    b.devices.find((d) => d.kind === 'sensor').x += 0.5;
    S.addOpening(b, b.walls[0], 0.8, 0.9, 'door', false).dock = true;
    b.design = { place: 'Coldtown', heat: { tout: -25, tin: 21.111, wind: 0 }, price: 0.25 };      // (a's: the winter day of these checks, -8.333 C, no wind)
    // (none of these is a difference the sums go by)
    b.env.tout = 3; b.env.wind = 5; b.openings[0].open = true; b.roomTags = [{ x: 4, y: 4, name: 'Den' }]; b.name = 'Another name';
    const d = Cmp.differences(a, b).map((x) => x.text), has = (t) => d.includes(t);
    check('what is different is listed in words: the place and the design day, ceiling, leaks, floor and ceiling height, glass, equipment changed, added and taken out',
      has('The place: design days set by hand → Coldtown') && has('Winter design day: -8.3 °C → -25 °C outdoors') && has('Electricity: $0.16 → $0.25 a kWh'.replace('0.16', Loads.DEFAULTS.price.toFixed(2)))
      && has('Ceiling: R-19 insulation → R-38 insulation') && has('Air leaks: ' + S.LEAKS.leaky.label + ' → ' + S.LEAKS.tight.label) && has('Under the floor: ' + S.FLOORS.crawl.label + ' → ' + S.FLOORS.crawl19.label) && has('Ceiling height: 2.5 m → 3 m')
      && has('1 window: single pane → double pane, low-e') && has('Electric baseboard: heat 1500 W → 2500 W, setting 20 °C → 21 °C') && has('Added: 2 × Heat pump') && has('Taken out: Person') && has('Added: a dock door')
      && has('1 thing moved, turned or resized'),
      d.join(' | '));
    check('and what the sums do not go by is not: the weather of the moment, a window standing open, room names, the layout\'s name', d.length === 13 && !d.some((t) => /wall|roof|field|duct/i.test(t)), `${d.length} lines`);
    // in feet against in metres: the same layout has nothing different
    const ft = JSON.parse(JSON.stringify(a)); S.convertGrid(ft, 'ft');
    check('a layout kept on the grid in metres, set against the same layout moved to the grid in feet (the units switched): nothing is different', S.gridOf(a) !== S.gridOf(ft) && Math.abs(ft.walls[0].x1 - a.walls[0].x1) > 0.01 && Cmp.differences(a, ft).length === 0);
    // numbers go by the units they are written in
    const us = { temp: (c) => Math.round(c * 1.8 + 32) + ' °F', heat: (w) => Math.round(w * 3.412142 / 10) * 10 + ' BTU/h' };
    const c = JSON.parse(JSON.stringify(a)); c.design = { heat: { tout: -8.3, tin: 21.111, wind: 0 } };      // (a twentieth of a degree F from a's)
    const du = Cmp.differences(a, b, { fmt: us }).map((x) => x.text), dc = Cmp.differences(a, c, { fmt: us }).map((x) => x.text);
    check('numbers are written in the units handed in, and a change too small to show in them is not written as "17 -> 17"',
      du.includes('Winter design day: 17 °F → -13 °F outdoors') && du.includes('Electric baseboard: heat 5120 BTU/h → 8530 BTU/h, setting 68 °F → 70 °F') && dc.length === 1 && dc[0] === 'The design days, by a little', dc.join(' | '));
  }
  // a kept version as it is stored
  {
    const k = Cmp.cleanKept({ name: '  Before the new windows  ', now: 'x'.repeat(90), at: 1700000000000, scene: base.scene, year: Wx.packYear(year(() => ({ t: 5 }))), cost: '2500', junk: 1 });
    const back = Cmp.cleanKept(JSON.parse(JSON.stringify(k)));
    check('a kept version: its names trimmed and cut to 60 letters, its cost a number, its layout and its year carried through storage as they are',
      k.name === 'Before the new windows' && k.now.length === 60 && k.cost === 2500 && k.at === 1700000000000 && k.junk === undefined && JSON.stringify(back) === JSON.stringify(k) && Wx.unpackYear(back.year).n === 8760
      && JSON.stringify(S.normalize(back.scene)) === JSON.stringify(S.normalize(JSON.parse(JSON.stringify(base.scene)))) && back.scene.walls.length === 8);
    check('anything that is not a kept version is turned down; a missing name, cost or year is nothing',
      Cmp.cleanKept(null) === null && Cmp.cleanKept('x') === null && Cmp.cleanKept({ name: 'a' }) === null && Cmp.cleanKept({ scene: { walls: 3 } }) === null
      && Cmp.cleanKept({ scene: { walls: [] } }).name === '' && Cmp.cleanKept({ scene: { walls: [] }, cost: -4 }).cost === 0 && Cmp.cleanKept({ scene: { walls: [] }, cost: 'a lot' }).cost === 0 && Cmp.cleanKept({ scene: { walls: [] }, year: 'x' }).year === null);
  }
}

console.log('L17. people, lights and plugs by the floor area; the hours the building is occupied; setbacks');
{
  const Season = require(path.join(__dirname, '..', 'js', 'season.js')), Cmp = require(path.join(__dirname, '..', 'js', 'compare.js')), Z = require(path.join(__dirname, '..', 'js', 'sizing.js'));
  const FT2 = 0.09290304, one = S.DEVICES.person.defaults;
  const mk = (design, more, env) => { const scene = build(Object.assign({ mass: 'medium' }, env || {}), (s, a, b) => { openings(s, a, b); if (more) more(s, a, b); }); scene.design = design; return { scene, sim: S.createSim(scene) }; };
  const rep = (m) => Loads.report(m.scene, m.sim, m.scene.design);
  const ft2 = (areaA + areaB) / FT2;      // 351.8 sq ft: the two rooms of these checks

  // the settings as they are kept
  {
    const d = Loads.cleanDesign({}).use, j = Loads.cleanDesign({ use: { kind: 'bank', people: -3, lights: 'x', plugs: 99, drawn: 'maybe', hours: 'nights', from: 30, to: -2, days: 4, idle: 7, back: 'yes', backHeat: 90, backCool: 2, air: 'x' } }).use;
    check('nothing set: what is drawn, occupied all the time, no setback; anything that is not a setting falls back to that',
      d.kind === 'drawn' && d.people === null && d.lights === null && d.plugs === null && d.drawn === 'add' && d.hours === 'always' && d.back === false && d.air === 'always' && d.idle === 0.2 && d.days === 5
      && j.kind === 'drawn' && j.people === 0 && j.lights === null && j.plugs === 50 && j.drawn === 'add' && j.hours === 'always' && j.from === 23 && j.to === 0 && j.days === 5 && j.idle === 1 && j.back === false && j.backHeat === 30 && j.backCool === 15 && j.air === 'always');
  }
  // a layout that is saved and opened again keeps them (and the price of gas)
  {
    const m = mk(Loads.cleanDesign({ gasPrice: 2.5, price: 0.3, use: { kind: 'office', lights: 1.28, drawn: 'skip', hours: 'set', from: 6, to: 22, days: 7, idle: 0.35, back: true, backHeat: 12.7778, air: 'occupied', junk: 1 } }));
    const back = S.normalize(JSON.parse(JSON.stringify(m.scene))), again = S.normalize(JSON.parse(JSON.stringify(back))), bare = S.normalize(Object.assign(JSON.parse(JSON.stringify(m.scene)), { design: { use: { kind: 'DROP TABLE', hours: 7, back: 'yes' } } }));
    check('a layout saved and opened again keeps every one of these settings, and the price of gas; names that are not names are dropped',
      JSON.stringify(Loads.cleanDesign(back.design)) === JSON.stringify(Loads.cleanDesign(m.scene.design)) && back.design.use.kind === 'office' && back.design.use.back === true && back.design.use.junk === undefined && back.design.gasPrice === 2.5
      && JSON.stringify(again.design) === JSON.stringify(back.design) && bare.design.use.kind === undefined && bare.design.use.hours === undefined && bare.design.use.back === undefined && Loads.cleanDesign(bare.design).use.kind === 'drawn');
  }
  // by the floor area, by hand
  {
    const plain = mk({}), office = mk({ use: { kind: 'office' } }), R0 = rep(plain), R1 = rep(office), I = R1.inside;
    const lights = 0.64 * ft2, plugs = 1 * ft2, shareA = areaA / (areaA + areaB);
    check('offices over 352 sq ft: 5 people for each 1,000 sq ft is 1.76, so 2 whole people at a Person\'s heat; lights at 0.64 and plugs at 1 W per sq ft',
      I.on && I.count === 2 && I.people === 2 * one.power && near(I.water, 2 * one.moist, 1e-12) && near(I.lights, lights, 1e-9) && near(I.plugs, plugs, 1e-9) && near(I.area, areaA + areaB, 1e-9) && !I.own.people && I.usual.lights === 0.64,
      `${ft2.toFixed(1)} sq ft: ${I.count} people, ${I.lights.toFixed(0)} W of lights, ${I.plugs.toFixed(0)} W of plugs`);
    check('the summer design day gains them, shared out to the rooms by their floor area; the people\'s moisture is in the moisture to take out; the winter day is as it was',
      near(R1.cool.people, 150, 1e-9) && near(R1.cool.lights, lights, 1e-9) && near(R1.cool.equipment, plugs, 1e-9) && near(R1.rooms[0].cool.lights, lights * shareA, 1e-9) && near(R1.rooms[1].cool.people, 150 * (1 - shareA), 1e-9)
      && near(R1.cool.total - R0.cool.total, 150 + lights + plugs, 1e-9) && near(R1.cool.latent - R0.cool.latent, 2 * one.moist * psy.L_VAP, 1e-9) && R1.heat.total === R0.heat.total && R0.cool.lights === 0 && R0.inside.on === false
      && near(R1.rooms[0].cool.flow, R1.rooms[0].cool.total / (AIR.rhoCp * Loads.DEFAULTS.supplyCool), 1e-12),
      `${R0.cool.total.toFixed(0)} W -> ${R1.cool.total.toFixed(0)} W of heat, ${(R1.cool.latent - R0.cool.latent).toFixed(0)} W more as moisture`);
    const own = rep(mk({ use: { kind: 'office', people: 10, lights: 1.2, plugs: 0 } })).inside, set = rep(mk({ use: { kind: 'set' } })).inside, wh = rep(mk({ use: { kind: 'warehouse' } })).inside, cls = rep(mk({ use: { kind: 'classroom' } })).inside;
    check('figures typed over the usual ones are used; "figures I set" starts at nothing; a warehouse has no usual head count; classrooms take 35 for each 1,000 sq ft',
      own.count === 4 && near(own.lights, 1.2 * ft2, 1e-9) && own.plugs === 0 && own.own.people && own.own.plugs && set.count === 0 && set.lights === 0 && set.plugs === 0 && set.on
      && wh.count === 0 && near(wh.lights, 0.45 * ft2, 1e-9) && cls.count === 12 && near(cls.lights, 0.72 * ft2, 1e-9));
  }
  // what is drawn as well
  {
    const drawn = (s) => { S.addDevice(s, 'person', 4, 4, 0); S.addDevice(s, 'appliance', 9, 4, 0, { power: 400 }); };
    const d0 = rep(mk({}, drawn)), add = rep(mk({ use: { kind: 'office' } }, drawn)), skip = rep(mk({ use: { kind: 'office', drawn: 'skip' } }, drawn)), bare = rep(mk({ use: { kind: 'office' } }));
    check('people and equipment drawn in the layout are counted on top of the figures by the floor area, with a note saying so; set to be left out, only the figures count',
      near(d0.cool.people, one.power, 1e-9) && near(d0.cool.equipment, 400, 1e-9) && near(add.cool.people, one.power + 150, 1e-9) && near(add.cool.equipment, 400 + ft2, 1e-9) && add.notes.some((n) => /are drawn in the layout as well/.test(n))
      && near(skip.cool.people, 150, 1e-9) && near(skip.cool.equipment, ft2, 1e-9) && near(skip.cool.latent, bare.cool.latent, 1e-9) && !skip.notes.some((n) => /drawn in the layout as well/.test(n)) && skip.inside.skip && near(skip.inside.drawn.equipment, 400, 1e-9)
      && !d0.notes.some((n) => /drawn in the layout as well/.test(n)),
      `${d0.cool.people.toFixed(0)} + 150 W of people, ${add.cool.equipment.toFixed(0)} W of equipment`);
  }
  // the hours
  {
    const U = (o) => Loads.cleanDesign({ use: o }).use, week = (u) => { let n = 0; for (let d = 1; d <= 7; d++) for (let h = 0; h < 24; h++) if (Loads.occupied(u, d, h + 0.5)) n++; return n; };
    const off = U({ hours: 'office' }), home = U({ hours: 'home' }), night = U({ hours: 'set', from: 22, to: 6, days: 6 });
    check('offices: in at half past eight on a Monday, not at half past seven, not at half past six in the evening, not on a Saturday; the year starts on a Monday',
      Loads.occupied(off, 1, 8.5) && !Loads.occupied(off, 1, 7.5) && Loads.occupied(off, 1, 17.5) && !Loads.occupied(off, 1, 18.5) && Loads.occupied(off, 5, 12.5) && !Loads.occupied(off, 6, 12.5) && !Loads.occupied(off, 7, 12.5) && Loads.occupied(off, 8, 12.5) && Loads.occupied(off, 365, 12.5));
    check('hours in a week: offices 50, a school 40, shops 84, two shifts 80, all the time 168; a home is the other way round (everyone out for 45); hours that run past midnight',
      week(off) === 50 && week(U({ hours: 'school' })) === 40 && week(U({ hours: 'shop' })) === 84 && week(U({ hours: 'shifts' })) === 80 && week(U({})) === 168 && week(home) === 123 && !Loads.occupied(home, 2, 12.5) && Loads.occupied(home, 2, 20.5) && Loads.occupied(home, 6, 12.5)
      && week(night) === 48 && Loads.occupied(night, 1, 23.5) && Loads.occupied(night, 1, 2.5) && !Loads.occupied(night, 1, 12.5) && !Loads.occupied(night, 7, 23.5) && week(U({ hours: 'set', from: 9, to: 17, days: 7 })) === 56);
    const back = U({ hours: 'office', back: true }), s = (d, h) => Loads.settings(back, 21, 24, d, h);
    check('a setback: the two settings while people are in and for the two hours before they come; the setback temperatures the rest of the time; never with "all the time"',
      s(1, 12.5).heat === 21 && !s(1, 12.5).back && s(1, 5.5).back && s(1, 5.5).heat === 15.5556 && s(1, 5.5).cool === 29.4444 && !s(1, 6.5).back && !s(1, 7.5).back && s(1, 18.5).back && s(5, 23.5).back && s(7, 21.5).back && s(7, 23.5).back && s(365, 23.5).back
      && !Loads.settings(U({ hours: 'office' }), 21, 24, 1, 3.5).back && !Loads.settings(U({ back: true }), 21, 24, 1, 3.5).back && Loads.settings(U({ hours: 'office', back: true, backHeat: 25 }), 21, 24, 1, 3.5).heat === 21 && Loads.LEAD === 2);
  }
  // the year: the same cold hour throughout, electric heat that always keeps up
  const year = (fn) => {
    const wx = { place: 'Made up', lat: 44, lon: -100, tz: -7, n: 0, published: null, t: [], dew: [], wind: [], sun: [], level: [], sky: [], doy: [], hour: [] };
    for (let d = 1; d <= 365; d++) for (let h = 0; h < 24; h++) { const x = fn(d, h); wx.t.push(x.t); wx.dew.push(x.t - 30); wx.wind.push(3); wx.sun.push(0); wx.level.push(0); wx.sky.push(0); wx.doy.push(d); wx.hour.push(h + 0.5); wx.n++; }
    return wx;
  };
  {
    const cold = year(() => ({ t: 0 })), heater = (s) => S.addDevice(s, 'baseboard', 4, 4, 0, { power: 9000 });
    const run = (use, more, env, extra) => { const m = mk(Object.assign({ use, price: 0.2 }, extra || {}), (s) => { heater(s); if (more) more(s); }, env); return { r: Season.season(m.scene, m.sim, m.scene.design, cold, {}), m }; };
    const lights = 0.64 * ft2, plugs = ft2, all = 150 + lights + plugs, r0 = run({}).r, r1 = run({ kind: 'office' }).r, r2 = run({ kind: 'office', hours: 'office' }).r;
    const empty = 8760 - 2610, lit = (lights + plugs) * (2610 + 0.2 * empty) / 1000;
    check('offices all the time: the heat needed over the year falls by what the people, lights and plugs give, hour after hour',
      near(r0.heat.need - r1.heat.need, all * 8.76, 1e-6) && r1.use.occupied === 8760 && near(r1.use.lights, (lights + plugs) * 8.76, 1e-9) && near(r1.use.costLights, 0.2 * (lights + plugs) * 8.76, 1e-9) && r0.use.lights === 0 && r0.use.kind === 'drawn' && r1.heat.short === 0,
      `${r0.heat.need.toFixed(0)} -> ${r1.heat.need.toFixed(0)} kWh (${(all * 8.76).toFixed(0)} from ${all.toFixed(0)} W)`);
    check('on office hours: 261 weekdays of ten hours is 2,610 hours with the people in and everything on; a fifth of the lights and plugs stays on for the other 6,150',
      r2.use.occupied === 2610 && near(r2.use.lights, lit, 1e-9) && near(r0.heat.need - r2.heat.need, 150 * 2.61 + lit, 1e-6) && near(r2.use.people, 150 * 2.61, 1e-9) && near(r2.use.costLights, 0.2 * lit, 1e-9) && r2.use.setBack === 0 && !r2.use.back,
      `${r2.use.lights.toFixed(0)} kWh of lights and plugs; heat needed ${r2.heat.need.toFixed(0)} kWh`);
    const idle = run({ kind: 'office', hours: 'office', idle: 0.5 }).r;
    check('with half of them left on when it is empty, that share is the half', near(idle.use.lights, (lights + plugs) * (2610 + 0.5 * empty) / 1000, 1e-9));
    // people drawn follow the hours too; equipment drawn stays on
    const d1 = run({}, (s) => { S.addDevice(s, 'person', 4, 4, 0); S.addDevice(s, 'appliance', 9, 4, 0, { power: 400 }); }).r, d2 = run({ hours: 'office' }, (s) => { S.addDevice(s, 'person', 4, 4, 0); S.addDevice(s, 'appliance', 9, 4, 0, { power: 400 }); }).r;
    check('a person drawn in the layout is there for the occupied hours only; equipment drawn runs all the time',
      near(d2.heat.need - d1.heat.need, one.power * empty / 1000, 1e-6) && near(r0.heat.need - d1.heat.need, (one.power + 400) * 8.76, 1e-6) && near(d1.equipment, 400 * 8.76, 1e-9) && near(d2.equipment, 400 * 8.76, 1e-9),
      `${(d2.heat.need - d1.heat.need).toFixed(0)} kWh more to heat without the person for ${empty} hours`);
    // ventilation air that runs only while it is occupied
    const q = 0.05, vent = { kind: 'set', flow: q }, v1 = run({ hours: 'office' }, null, null, { vent }).r, v2 = run({ hours: 'office', air: 'occupied' }, null, null, { vent }).r, v3 = run({ air: 'occupied' }, null, null, { vent }).r;
    const dT = Loads.DEFAULTS.heat.tin - 0;
    check('ventilation air that runs only while the building is occupied: the heat to warm it is spared for the empty hours; with "all the time" there are none',
      near(v1.heat.need - v2.heat.need, AIR.rhoCp * q * dT * empty / 1000, 1e-6) && v2.use.ventOff && !v1.use.ventOff && !v3.use.ventOff && near(v3.heat.need, run({}, null, null, { vent }).r.heat.need, 1e-9),
      `${(v1.heat.need - v2.heat.need).toFixed(0)} kWh spared (${(AIR.rhoCp * q * dT).toFixed(0)} W for ${empty} h)`);
    // a setback, in a building that holds almost no heat: each hour is held at that hour's setting
    {
      const light = { mass: 'none' }, use = { kind: 'office', hours: 'office', back: true, backHeat: 12 }, sb = run(use, null, light), flat = run({ kind: 'office', hours: 'office' }, null, light).r;
      const sh = Loads.shell(sb.m.scene, sb.m.sim, sb.m.scene.design), Th = Loads.DEFAULTS.heat.tin, U = sh.design.use;
      let hand = 0, backHours = 0;
      for (let d = 1; d <= 365; d++) for (let h = 0; h < 24; h++) {
        const occ = Loads.occupied(U, d, h + 0.5), set = Loads.settings(U, Th, 99, d, h + 0.5), t = set.heat, G = occ ? all : 0.2 * (lights + plugs);
        hand += Math.max(0, Loads.shellLoss(sh, t - 0, 3).total * (t - 0) - G); if (set.back) backHours++;
      }
      check('a setback to 12 C in a building that holds almost no heat: the year\'s heating is each hour\'s loss at that hour\'s setting, less what is on (within 1%); the hours set back are all but the occupied ones and the two before',
        near(sb.r.heat.need, hand / 1000, 0.01) && sb.r.heat.need < 0.75 * flat.heat.need && sb.r.use.setBack === backHours && backHours === 8760 - 2610 - 2 * 261 && sb.r.use.back && sb.r.use.backHeat === 12 && sb.r.heatTo === Th,
        `${sb.r.heat.need.toFixed(0)} kWh (by hand ${(hand / 1000).toFixed(0)}); ${flat.heat.need.toFixed(0)} without the setback; ${backHours} hours set back`);
      const same = run({ kind: 'office', hours: 'office', back: true, backHeat: 30, backCool: 15 }, null, light).r;
      check('a setback no lower than the setting changes nothing', near(same.heat.need, flat.heat.need, 1e-9) && near(same.heat.elec, flat.heat.elec, 1e-9) && same.use.backHeat === Th);
    }
    // the hours it takes to come back are not hours it falls short; hours it is short while people are in are
    {
      const use = { kind: 'office', hours: 'office', back: true }, big = run(use).r;
      const small = (() => { const m = mk({ use, price: 0.2 }, (s) => S.addDevice(s, 'baseboard', 4, 4, 0, { power: 2300 })); return Season.season(m.scene, m.sim, m.scene.design, cold, {}); })();
      const steady = (() => { const m = mk({ use: { kind: 'office', hours: 'office' }, price: 0.2 }, (s) => S.addDevice(s, 'baseboard', 4, 4, 0, { power: 2300 })); return Season.season(m.scene, m.sim, m.scene.design, cold, {}); })();
      check('with a setback, heat that can hold the setting and climbs back in the two hours before people come is never short; heat that holds it but takes longer to climb back is short only for the hours people are in',
        big.heat.short === 0 && big.heat.lowest === Loads.DEFAULTS.heat.tin && big.heat.need < r2.heat.need && steady.heat.short === 0 && small.heat.short > 50 && small.heat.short < 2610 && small.heat.lowest < Loads.DEFAULTS.heat.tin && small.heat.lowest > 15.5,
        `9 kW: ${big.heat.short.toFixed(0)} h short; 2.3 kW: ${small.heat.short.toFixed(0)} h short while people are in, as low as ${small.heat.lowest.toFixed(1)} C (it holds the setting with no setback: ${steady.heat.short.toFixed(0)} h)`);
    }
  }
  // the other places that count them
  {
    const a = mk({}), b = mk({ use: { kind: 'office', hours: 'office', back: true } }), c = mk({ use: { kind: 'office', lights: 1, hours: 'office' } });
    const d = Cmp.differences(a.scene, b.scene).map((x) => x.text), d2 = Cmp.differences(b.scene, c.scene).map((x) => x.text);
    const A = Cmp.figures(a.scene, a.sim, null), B = Cmp.figures(b.scene, b.sim, null), row = Cmp.rows(A, B)[1].rows.find((r) => r.label === 'People, lights and equipment');
    check('two versions side by side: the people, lights and plugs are in the summer row, and what is different says the use, the hours and the setback',
      !!row && row.a === 0 && near(row.b, 150 + 0.64 * ft2 + ft2, 1e-9) && d.length === 2 && d[0] === 'People, lights and plugs: ' + Loads.USE.drawn.label + ' → Offices' && d[1] === 'Occupied: All the time → Offices: weekdays, 8 to 6'
      && d2.length === 2 && d2[0] === 'People, lights and plugs by the floor area: the figures' && d2[1] === 'The temperatures are no longer set back while it is empty', d.concat(d2).join(' | '));
    const line = Z.loadLine(b.scene, b.sim, b.scene.design), line0 = Z.loadLine(a.scene, a.sim, a.scene.design);
    const cells = (l) => l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((c) => c.replace(/^"|"$/g, '')), csv = Loads.csv(rep(b), false).split('\r\n'), head = cells(csv[0]);
    check('choosing the equipment counts them in the heat the building makes itself; the spreadsheet has a column for the lights',
      near(line.gains, 150 + 0.64 * ft2 + ft2, 1e-9) && line0.gains === 0 && line.tfree < line0.tfree && head.includes('Cooling: Lights, W') && csv.slice(0, 4).every((l) => cells(l).length === head.length)
      && +cells(csv[3])[head.indexOf('Cooling: Lights, W')] === Math.round(0.64 * ft2) && cells(csv[3])[0] === 'Whole building',
      `it holds itself down to ${line.tfree.toFixed(1)} C outdoors (${line0.tfree.toFixed(1)} C with nothing on)`);
  }
}

console.log('L18. a use for each room: its people, lights, plugs and ventilation air');
{
  const Season = require(path.join(__dirname, '..', 'js', 'season.js')), Cmp = require(path.join(__dirname, '..', 'js', 'compare.js'));
  const FT2 = 0.09290304, CFM = 4.719474e-4, one = S.DEVICES.person.defaults, ftA = areaA / FT2, ftB = areaB / FT2;      // 196.3 and 155.4 sq ft
  // the two rooms of these checks, with a use for room A, room B, or both (each null for none)
  const mk = (design, useA, useB, more) => {
    const scene = build({ mass: 'medium' }, (s, a, b) => { openings(s, a, b); if (more) more(s, a, b); }); scene.design = design;
    const sim = S.createSim(scene), t = Loads.takeoff(scene, sim), iA = t.findIndex((r) => near(r.area, areaA, 1e-9)), iB = 1 - iA;
    if (useA) S.setRoomUse(scene, sim, iA, useA);
    if (useB) S.setRoomUse(scene, sim, iB, useB);
    return { scene, sim, iA, iB };
  };
  const rep = (m) => Loads.report(m.scene, m.sim, m.scene.design);

  // where it is kept: on the room's tag, with its name
  {
    const m = mk({}), sc = m.scene, sim = m.sim;
    S.setRoomUse(sc, sim, m.iB, { kind: 'office', lights: 1.2, junk: 5 });
    const u1 = S.roomUse(sc, sim, m.iB), n1 = S.roomName(sc, sim, m.iB), none = S.roomUse(sc, sim, m.iA);
    S.nameRoom(sc, sim, m.iB, 'Front office');
    const u2 = S.roomUse(sc, sim, m.iB), n2 = S.roomName(sc, sim, m.iB);
    S.nameRoom(sc, sim, m.iB, '');
    const u3 = S.roomUse(sc, sim, m.iB), tags3 = sc.roomTags.length;
    S.setRoomUse(sc, sim, m.iB, null);
    const tags4 = sc.roomTags.length;
    S.nameRoom(sc, sim, m.iA, 'Floor'); S.setRoomUse(sc, sim, m.iA, { kind: 'warehouse' }); S.setRoomUse(sc, sim, m.iA, null);
    check('a room\'s use is kept with its name: given to a room without a name, kept when the room is named and when the name is taken away, gone when it is taken away; a name outlives its use',
      u1.kind === 'office' && u1.lights === 1.2 && u1.people === null && u1.plugs === null && u1.junk === undefined && n1 === '' && none === null && u2.kind === 'office' && u2.lights === 1.2 && n2 === 'Front office'
      && u3.kind === 'office' && tags3 === 1 && tags4 === 0 && S.roomName(sc, sim, m.iA) === 'Floor' && S.roomUse(sc, sim, m.iA) === null && sc.roomTags.length === 1);
  }
  // saved and opened again
  {
    const m = mk({ use: { kind: 'warehouse' } }, null, { kind: 'classroom', people: 60 });
    S.nameRoom(m.scene, m.sim, m.iA, 'Floor');
    const back = S.normalize(JSON.parse(JSON.stringify(m.scene))), again = S.normalize(JSON.parse(JSON.stringify(back))), simB = S.createSim(back), uB = S.roomUse(back, simB, m.iB);
    const odd = JSON.parse(JSON.stringify(m.scene));
    odd.roomTags.push({ x: 4, y: 4, name: '', use: { kind: 'DROP TABLE' } }, { x: 4.5, y: 4, name: '', use: 'office' }, { x: 5, y: 4, use: { kind: 'office', people: 'many', lights: -3, plugs: 900 } });
    const o = S.normalize(odd), last = o.roomTags[o.roomTags.length - 1];
    const bank = mk({}, null, { kind: 'bank' }), Rb = rep(bank), R0 = rep(mk({}));
    check('a layout saved and opened again keeps each room\'s use and figures; a use that is not one is dropped, or counts for nothing; figures out of range are brought in',
      uB && uB.kind === 'classroom' && uB.people === 60 && uB.lights === null && S.roomName(back, simB, m.iA) === 'Floor' && JSON.stringify(again.roomTags) === JSON.stringify(back.roomTags) && back.roomTags.length === 2
      && o.roomTags.length === 3 && last.use.kind === 'office' && last.use.people === null && last.use.lights === 0 && last.use.plugs === 50 && last.name === ''
      && !Rb.inside.mixed && Rb.cool.total === R0.cool.total && Rb.heat.total === R0.heat.total);
  }
  // names alone change nothing
  {
    const a = mk({ use: { kind: 'office' }, vent: { kind: 'office' } }), b = mk({ use: { kind: 'office' }, vent: { kind: 'office' } });
    S.nameRoom(b.scene, b.sim, b.iA, 'One'); S.nameRoom(b.scene, b.sim, b.iB, 'Two');
    const Ra = rep(a), Rb = rep(b);
    check('rooms with names and no use of their own: every figure as before',
      Ra.cool.total === Rb.cool.total && Ra.cool.latent === Rb.cool.latent && Ra.heat.total === Rb.heat.total && Ra.vent.flow === Rb.vent.flow && !Rb.inside.mixed && Rb.inside.groups.length === 0 && Rb.vent.uses.length === 0
      && near(Rb.vent.rooms[b.iA], Rb.vent.flow * areaA / (areaA + areaB), 1e-12) && Rb.inside.base.rooms.length === 2);
  }
  // offices beside a warehouse floor, by hand
  {
    const whole = rep(mk({ use: { kind: 'warehouse' } })), m = mk({ use: { kind: 'warehouse' } }, null, { kind: 'office' }), R = rep(m), I = R.inside, A = R.rooms[m.iA].cool, B = R.rooms[m.iB].cool;
    check('a warehouse with one room used as offices: the room has 5 people for each 1,000 sq ft of its own floor (0.78, so 1 whole person), lights at 0.64 and plugs at 1 W per sq ft; the rest of the floor stays a warehouse',
      I.mixed && I.groups.length === 1 && I.groups[0].kind === 'office' && near(I.groups[0].area, areaB, 1e-12) && near(I.base.area, areaA, 1e-12) && I.count === 1 && I.base.count === 0
      && near(B.people, one.power, 1e-12) && near(B.lights, 0.64 * ftB, 1e-9) && near(B.equipment, ftB, 1e-9) && A.people === 0 && near(A.lights, 0.45 * ftA, 1e-9) && near(A.equipment, 0.2 * ftA, 1e-9)
      && near(R.cool.lights, 0.64 * ftB + 0.45 * ftA, 1e-9) && near(R.cool.total - whole.cool.total, one.power + (0.64 - 0.45) * ftB + (1 - 0.2) * ftB, 1e-9) && near(R.cool.latent - whole.cool.latent, one.moist * psy.L_VAP, 1e-9) && R.heat.total === whole.heat.total
      && I.kind === 'warehouse' && I.density === 0 && near(I.lights, R.cool.lights, 1e-12),
      `the room: ${B.people.toFixed(0)} W of people, ${B.lights.toFixed(0)} W of lights, ${B.equipment.toFixed(0)} W of plugs; the floor: ${A.lights.toFixed(0)} W and ${A.equipment.toFixed(0)} W`);
    const typed = rep(mk({ use: { kind: 'warehouse' } }, null, { kind: 'office', people: 40, lights: 1.5, plugs: 0 })), T = typed.rooms[m.iB].cool, G = typed.inside.groups[0];
    check('the room\'s figures typed over: 40 people for each 1,000 sq ft is 6.2, so 6; lights at 1.5 W per sq ft and no plugs',
      G.count === 6 && G.typed.people && G.typed.lights && G.typed.plugs && G.usual.lights === 0.64 && near(T.people, 6 * one.power, 1e-12) && near(T.lights, 1.5 * ftB, 1e-9) && T.equipment === 0);
    const drawnOnly = rep(mk({ use: { kind: 'office' } }, null, { kind: 'drawn' })), set = rep(mk({ use: { kind: 'office' } }, null, { kind: 'set' }));
    check('a room set to only what is drawn in it, or to figures left at nothing, has nothing by the floor area; the offices\' head count is then for the other room alone',
      drawnOnly.rooms[m.iB].cool.people === 0 && drawnOnly.rooms[m.iB].cool.lights === 0 && drawnOnly.inside.count === 1 && near(drawnOnly.rooms[m.iA].cool.people, one.power, 1e-12) && near(drawnOnly.rooms[m.iA].cool.lights, 0.64 * ftA, 1e-9)
      && set.rooms[m.iB].cool.lights === 0 && set.inside.groups[0].on && !drawnOnly.inside.groups[0].on && drawnOnly.inside.on);
  }
  // rooms with the same use share one head count
  {
    const same = mk({}, { kind: 'office' }, { kind: 'office' }), R = rep(same), I = R.inside, other = rep(mk({}, { kind: 'office' }, { kind: 'office', lights: 1.2 })), J = other.inside;
    check('two rooms with the same use and figures are one group: 5 for each 1,000 sq ft of the two together is 1.76, so 2 people between them, shared by floor area; with different figures each room has its own whole person',
      I.groups.length === 1 && I.count === 2 && near(R.rooms[same.iA].cool.people, 2 * one.power * areaA / (areaA + areaB), 1e-12) && near(R.rooms[same.iB].cool.people, 2 * one.power * areaB / (areaA + areaB), 1e-12) && !I.base.on && I.on && I.kind === 'drawn'
      && J.groups.length === 2 && J.count === 2 && near(other.rooms[same.iA].cool.people, one.power, 1e-12) && near(other.rooms[same.iB].cool.people, one.power, 1e-12) && near(other.rooms[same.iB].cool.lights, 1.2 * ftB, 1e-9),
      `${(R.rooms[same.iA].cool.people).toFixed(1)} W and ${(R.rooms[same.iB].cool.people).toFixed(1)} W of people`);
  }
  // the ventilation air of a room with a use of its own
  {
    const off = { vent: { kind: 'office' } }, whole = rep(mk(off)), m = mk(off, null, { kind: 'warehouse' }), R = rep(m), V = R.vent;
    const qA = (5 * 1 + 0.06 * ftA) * CFM, qB = 0.06 * ftB * CFM, dT = Loads.cleanDesign({}).heat.tin - Loads.cleanDesign({}).heat.tout;
    check('offices with one room used as a warehouse: the room gets a warehouse\'s air (0.06 CFM per sq ft, and 10 CFM a person for nobody), the offices 5 CFM for their 1 person and 0.06 CFM per sq ft of their own floor',
      V.uses.length === 1 && V.uses[0].kind === 'warehouse' && V.uses[0].people === 0 && near(V.uses[0].flow, qB, 1e-9) && V.people === 1 && near(V.area, areaA, 1e-12) && near(V.baseFlow, qA, 1e-9) && near(V.flow, qA + qB, 1e-9)
      && near(V.rooms[m.iA], qA, 1e-9) && near(V.rooms[m.iB], qB, 1e-9) && near(R.rooms[m.iB].heat.ventFlow, qB, 1e-9) && near(R.rooms[m.iB].heat.vent, AIR.rhoCp * qB * dT, 1e-9) && near(R.heat.vent, AIR.rhoCp * (qA + qB) * dT, 1e-9)
      && whole.vent.people === 2 && near(whole.vent.flow, (5 * 2 + 0.06 * (ftA + ftB)) * CFM, 1e-9),
      `${(V.rooms[m.iA] / CFM).toFixed(1)} CFM and ${(V.rooms[m.iB] / CFM).toFixed(1)} CFM (by hand ${(qA / CFM).toFixed(1)} and ${(qB / CFM).toFixed(1)})`);
    const cls = rep(mk(off, null, { kind: 'classroom' })), typed = rep(mk(off, null, { kind: 'classroom', people: 60 }));
    check('a room used as a classroom: 35 for each 1,000 sq ft of its floor is 5.4, so 5 people at 10 CFM each and 0.12 CFM per sq ft; with 60 typed, 9 people, in the heat and in the air alike',
      cls.vent.uses[0].people === 5 && near(cls.vent.rooms[m.iB], (10 * 5 + 0.12 * ftB) * CFM, 1e-9) && near(cls.rooms[m.iB].cool.people, 5 * one.power, 1e-12)
      && typed.vent.uses[0].people === 9 && near(typed.vent.rooms[m.iB], (10 * 9 + 0.12 * ftB) * CFM, 1e-9) && near(typed.rooms[m.iB].cool.people, 9 * one.power, 1e-12));
    const amount = rep(mk({ vent: { kind: 'set', flow: 100 * CFM } }, null, { kind: 'classroom' })), none = rep(mk({}, null, { kind: 'classroom' })), setRoom = rep(mk(off, null, { kind: 'set', people: 30 })), all = rep(mk(off, { kind: 'shop' }, { kind: 'warehouse' }));
    check('an amount that is set is shared out by floor area whatever the rooms are used as; with no ventilation air there is none; a room with figures of its own stays with the building\'s air; with every room on a use of its own the building\'s figures are for no floor',
      amount.vent.uses.length === 0 && near(amount.vent.flow, 100 * CFM, 1e-12) && near(amount.vent.rooms[m.iB], 100 * CFM * areaB / (areaA + areaB), 1e-9) && none.vent.flow === 0 && none.vent.rooms[m.iB] === 0 && near(none.rooms[m.iB].cool.people, 5 * one.power, 1e-12)
      && setRoom.vent.uses.length === 0 && near(setRoom.vent.area, areaA + areaB, 1e-12) && setRoom.vent.people === 2
      && all.vent.uses.length === 2 && all.vent.people === 0 && all.vent.area === 0 && all.vent.baseFlow === 0 && near(all.vent.flow, (7.5 * 3 + 0.12 * ftA + 0.06 * ftB) * CFM, 1e-9),
      `every room on its own: ${(all.vent.flow / CFM).toFixed(1)} CFM`);
    const wh = rep(mk({ vent: { kind: 'warehouse' } })), wh4 = rep(mk({ vent: { kind: 'warehouse', people: 4 } }));
    check('a whole building ventilated as a warehouse: 0.06 CFM per sq ft and no usual head count; 10 CFM for each person typed',
      wh.vent.people === 0 && near(wh.vent.flow, 0.06 * (ftA + ftB) * CFM, 1e-9) && near(wh4.vent.flow, (10 * 4 + 0.06 * (ftA + ftB)) * CFM, 1e-9));
  }
  // what is drawn, room by room
  {
    const drawn = (s) => { S.addDevice(s, 'person', 4, 4, 0); S.addDevice(s, 'appliance', 9, 4, 0, { power: 400 }); };      // a person in room A, an appliance in room B
    const add = mk({}, null, { kind: 'office' }, drawn), skip = mk({ use: { drawn: 'skip' } }, null, { kind: 'office' }, drawn), Ra = rep(add), Rs = rep(skip);
    const sh = Loads.shell(skip.scene, skip.sim, skip.scene.design);
    check('set to be left out, what is drawn is left out only in the rooms counted by the floor area: the appliance in the office room goes, the person in the room that is as drawn stays',
      near(Ra.rooms[add.iB].cool.equipment, 400 + ftB, 1e-9) && near(Ra.rooms[add.iA].cool.people, one.power, 1e-12) && Ra.inside.over.equipment === 400 && Ra.inside.over.people === 0 && Ra.notes.some((n) => /are drawn in the layout as well/.test(n))
      && near(Rs.rooms[skip.iB].cool.equipment, ftB, 1e-9) && near(Rs.rooms[skip.iA].cool.people, one.power, 1e-12) && Rs.inside.kept.equipment === 0 && near(Rs.inside.kept.people, one.power, 1e-12) && !Rs.notes.some((n) => /are drawn in the layout as well/.test(n))
      && sh.equipment === 0 && near(sh.people, one.power, 1e-12));
  }
  // the year, choosing the equipment and two versions go by the same sums
  {
    const m = mk({ use: { kind: 'warehouse' }, vent: { kind: 'office' }, price: 0.2 }, null, { kind: 'office' }), R = rep(m), I = R.inside, sh = Loads.shell(m.scene, m.sim, m.scene.design);
    const wx = { place: 'Made up', lat: 44, lon: -100, tz: -7, n: 0, published: null, t: [], dew: [], wind: [], sun: [], level: [], sky: [], doy: [], hour: [] };
    for (let d = 1; d <= 365; d++) for (let h = 0; h < 24; h++) { wx.t.push(0); wx.dew.push(-30); wx.wind.push(3); wx.sun.push(0); wx.level.push(0); wx.sky.push(0); wx.doy.push(d); wx.hour.push(h + 0.5); wx.n++; }
    const r = Season.season(m.scene, m.sim, m.scene.design, wx, {}), kWh = (0.64 * ftB + ftB + 0.45 * ftA + 0.2 * ftA) * 8760 / 1000;
    check('the year counts the lights and plugs of every room\'s own use, and the ventilation air of each: the same sums as the report',
      near(sh.byArea.lights, I.lights, 1e-12) && near(sh.byArea.plugs, I.plugs, 1e-12) && near(sh.byArea.people, one.power, 1e-12) && near(sh.vent.flow, R.vent.flow, 1e-12) && near(r.use.lights, kWh, 1e-9) && near(r.use.costLights, kWh * 0.2, 1e-9),
      `${r.use.lights.toFixed(0)} kWh of lights and plugs a year (by hand ${kWh.toFixed(0)})`);
    const a = mk({}), b = mk({}, null, { kind: 'office' }), c = mk({}, null, { kind: 'office', lights: 1.2 }), d = mk({}, null, { kind: 'shop' });
    for (const x of [a, b, c, d]) S.nameRoom(x.scene, x.sim, x.iB, 'Front office');
    const e = mk({}, { kind: 'office' }), lines = (x, y) => Cmp.differences(x.scene, y.scene).map((l) => l.text);
    const ab = lines(a, b), bc = lines(b, c), bd = lines(b, d), ba = lines(b, a), ae = lines(a, e);
    check('two versions side by side: what is different names the room and its use; other figures for the same use; a room without a name',
      ab.length === 1 && /^Front office, used as: as the building → Offices$/.test(ab[0]) && bc.length === 1 && /^Front office, used as: Offices, with other figures$/.test(bc[0]) && bd.length === 1 && /Offices → Shops$/.test(bd[0])
      && ba.length === 1 && /Offices → as the building$/.test(ba[0]) && ae.some((l) => l === 'What a room without a name is used as') && lines(b, b).length === 0,
      ab.concat(bc, bd, ae).join(' | '));
  }
}

console.log('L19. constructions typed in: a wall by its R-value, a window by its label, a ceiling by its R-value');
{
  const Report = require(path.join(__dirname, '..', 'js', 'report.js')), Cmp = require(path.join(__dirname, '..', 'js', 'compare.js')), S3 = require(path.join(__dirname, '..', 'js', 'scene3.js'));
  const LF = 1 / FILM_STILL + 1 / (FILM_STILL + FILM_PER_SPEED * 5.5);      // the air films of a window's rating: still air indoors, a 5.5 m/s wind outdoors
  const cOf = (u) => 1 / (1 / u - LF), Ustill = (r) => 1 / (film2 + r);
  // the two rooms of these checks; `set` gives walls and windows their typed figures: (scene, walls of A, walls of B)
  const mk = (env, set) => { const scene = build(env || {}, (s, a, b) => { openings(s, a, b); if (set) set(s, a, b); }); return { scene, sim: S.createSim(scene) }; };
  const north = (s) => s.openings.find((o) => o.glazing === 'double'), west = (s) => s.openings.find((o) => o.glazing === 'single');

  // where the figures are kept, and what is let in
  {
    const s = S.newScene('plan');
    const w1 = S.addWall(s, 2, 2, 7, 2, 'stud2x4', 0.2, 3.7), w2 = S.addWall(s, 2, 6, 7, 6, 'brick', 0.2), w3 = S.addWall(s, 2, 2, 2, 6, 'brick', 0.2, 2.5), w4 = S.addWall(s, 7, 2, 7, 6, 'insulated', 0.2, -3);
    const o1 = S.addOpening(s, w1, 2.5, 1.2, 'window', false, 'lowe', { u: 1.5, shgc: 0.25 }), o2 = S.addOpening(s, w2, 2.5, 1.2, 'window', false, 'double', { u: 1.9 });
    const o3 = S.addOpening(s, w3, 2, 0.9, 'door', false, null, { u: 1.5, shgc: 0.25 }), o4 = S.addOpening(s, w4, 2, 1.2, 'window', false, 'triple');
    const thin = Object.assign({}, w3, { t: 0.1 }), g1 = S.glassOf(o1), g2 = S.glassOf(o2), g4 = S.glassOf(o4);
    check('a typed R-value is the wall\'s, whatever it is built from and however thick; without one, the material\'s; a window\'s label gives its U-factor and the share of the sun, each alone or both; a door takes none',
      S.wallR(w1) === 3.7 && near(S.wallR(w2), 0.2 / 0.72, 1e-9) && S.wallR(w3) === 2.5 && S.wallR(thin) === 2.5 && w4.r === undefined && S.wallR(w4) === 2.8
      && near(g1.c, cOf(1.5), 1e-9) && g1.sun === 0.25 && near(g2.c, cOf(1.9), 1e-9) && g2.sun === 0.7 && g4.c === 1.2 && g4.sun === 0.5 && o3.u === undefined && o3.shgc === undefined,
      `walls R ${[w1, w2, w3, w4].map((w) => S.wallR(w).toFixed(2)).join(', ')}; glass passes ${g1.c.toFixed(2)}, ${g2.c.toFixed(2)}, ${g4.c.toFixed(2)} W/m2.K without its films`);
    // saved and opened again; figures out of range, and junk
    s.env.ceiling = 'set'; s.env.ceilingR = 8.63;
    const back = S.normalize(JSON.parse(JSON.stringify(s)));
    const bad = JSON.parse(JSON.stringify(s));
    bad.walls[0].r = 999; bad.walls[1].r = 'thick'; bad.walls[2].r = 0.001; bad.openings[0].u = 40; bad.openings[0].shgc = 7; bad.openings[1].u = 0.01; bad.openings[1].shgc = 'dark'; bad.openings[2].u = 2; bad.env.ceilingR = -4;
    const fixed = S.normalize(bad), other = JSON.parse(JSON.stringify(s)); other.env.ceiling = 'r19';
    const plainCeil = S.normalize(other);
    check('saved and opened again the figures are there; ones out of range are brought into it, and what is not a figure is dropped; a ceiling by the list keeps no typed R-value',
      back.walls[0].r === 3.7 && back.walls[1].r === undefined && back.walls[2].r === 2.5 && back.openings[0].u === 1.5 && back.openings[0].shgc === 0.25 && back.openings[1].u === 1.9 && back.openings[1].shgc === undefined && back.env.ceilingR === 8.63 && S.ceilingRsi(back.env) === 8.63
      && fixed.walls[0].r === 17.6 && fixed.walls[1].r === undefined && fixed.walls[2].r === 0.05 && fixed.openings[0].u === 5.8 && fixed.openings[0].shgc === 0.9 && fixed.openings[1].u === 0.5 && fixed.openings[1].shgc === undefined && fixed.openings[2].u === undefined
      && fixed.env.ceilingR === 6.7 && plainCeil.env.ceilingR === undefined && S.ceilingRsi(plainCeil.env) === 3.3 && S.ceilingRsi({ ceiling: 'none', ceilingR: 5 }) === Infinity);
  }
  // the kinds of glass in the list, read as a label would give them
  {
    const got = ['single', 'double', 'lowe', 'triple'].map((k) => S.labelU(S.GLAZING[k].c)), want = [5.8, 2.8, 1.7, 1.0];
    check('the glass in the list, as its label would read: U-factors of about 5.8, 2.8, 1.7 and 1.0 W/m2.K (1.02, 0.49, 0.30 and 0.18 in US units)', got.every((u, i) => near(u, want[i], 0.015)), got.map((u) => u.toFixed(2) + ' (' + (u / 5.678).toFixed(2) + ')').join(', '));
  }
  // a wall: the west wall of room A at R-21 (3.7 m2.K/W)
  {
    const base = mk(), m = mk({}, (s, a) => { a[3].r = 3.7; });
    const A0 = Loads.report(base.scene, base.sim, { heat: WINTER }).rooms[0].heat, A = Loads.report(m.scene, m.sim, { heat: WINTER }).rooms[0].heat;
    const westArea = 3.8 * 2.5 - glass, restArea = (4.8 + 4.8) * 2.5 - glass, hand = (Ustill(3.7) * westArea + Uwall * restArea) * dT;
    check('a wall with a typed R-value loses heat by that: its area x U x the difference, the other walls as before', near(A.walls, hand, 0.002) && near(A0.walls, Uwall * (westArea + restArea) * dT, 0.002) && A.windows === A0.windows && A.ceiling === A0.ceiling,
      `room A's walls ${A.walls.toFixed(0)} W (by hand ${hand.toFixed(0)}); ${A0.walls.toFixed(0)} W with every wall at the list's R 2.0`);
  }
  // a window by its label: the north window of room A at U-0.30 (1.7 W/m2.K)
  {
    const m = mk({}, (s) => { north(s).u = 1.7; });
    const still = Loads.report(m.scene, m.sim, { heat: WINTER }).rooms[0].heat, rated = Loads.report(m.scene, m.sim, { heat: Object.assign({}, WINTER, { wind: 5.5 }) }).rooms[0].heat;
    const ho = FILM_STILL + FILM_PER_SPEED * 5.5, handStill = (1 / (film2 + 1 / cOf(1.7)) + Usingle) * glass * dT, handRated = (1.7 + 1 / (1 / FILM_STILL + 1 / 55 + 1 / ho)) * glass * dT;
    check('a window with a typed U-factor: in the wind of its rating it passes just that, area x U-factor x the difference; in still air a little less', near(rated.windows, handRated, 0.002) && near(still.windows, handStill, 0.002) && still.windows < rated.windows,
      `the two windows of room A: ${rated.windows.toFixed(1)} W in a 5.5 m/s wind (by hand ${handRated.toFixed(1)}, the typed one ${(1.7 * glass * dT).toFixed(1)} of it), ${still.windows.toFixed(1)} W in still air (${handStill.toFixed(1)})`);
  }
  // the sun through it: the west window at a solar heat gain of 0.25
  {
    const SUMMER = { tout: 35, tin: 24, rhOut: 50, rhIn: 50, wind: 0, sun: 800, sunFrom: 'W', sunHeight: 30 }, I = 800 * Math.cos(Math.PI / 6);
    const m = mk({}, (s) => { west(s).shgc = 0.25; }), both = mk({}, (s) => { west(s).shgc = 0.25; west(s).u = 2.0; });
    const A = Loads.report(m.scene, m.sim, { cool: SUMMER }).rooms[0].cool, B = Loads.report(both.scene, both.sim, { cool: SUMMER }).rooms[0].cool;
    check('a typed solar heat gain is the share of the sun on the glass that comes in; typed alone, the glass passes heat as its kind does; with a U-factor typed too, by that',
      near(A.sunGlass, 0.25 * glass * I, 0.002) && near(A.windows, (Udouble + Usingle) * glass * 11, 0.002) && near(B.sunGlass, A.sunGlass, 1e-9) && near(B.windows, (Udouble + 1 / (film2 + 1 / cOf(2.0))) * glass * 11, 0.002),
      `${A.sunGlass.toFixed(0)} W of sun through the west window (by hand ${(0.25 * glass * I).toFixed(0)}; ${(0.85 * glass * I).toFixed(0)} as single pane)`);
  }
  // the ceiling at R-49 (8.63 m2.K/W)
  {
    const m = mk({ ceiling: 'set', ceilingR: 8.63 }), usual = mk({ ceiling: 'set' }), list = mk({ ceiling: 'r38' });
    const A = Loads.report(m.scene, m.sim, { heat: WINTER }).rooms[0].heat, U0 = Loads.report(usual.scene, usual.sim, { heat: WINTER }).rooms[0].heat, L0 = Loads.report(list.scene, list.sim, { heat: WINTER }).rooms[0].heat;
    const hand = areaA * dT / (8.63 + film2);
    check('a ceiling with a typed R-value: its area x the difference, over that R-value and two still-air films; with nothing typed yet it is the R-38 of the list', near(A.ceiling, hand, 0.002) && U0.ceiling === L0.ceiling && A.walls === L0.walls,
      `room A's ceiling ${A.ceiling.toFixed(1)} W (by hand ${hand.toFixed(1)}); ${L0.ceiling.toFixed(1)} W at R-38`);
  }
  // all of it together: the year's sums go by the same shell
  {
    const set = (s, a) => { a[3].r = 3.7; north(s).u = 1.7; west(s).shgc = 0.25; };
    const m = mk({ ceiling: 'set', ceilingR: 8.63, mass: 'medium' }, set), rep = Loads.report(m.scene, m.sim, {}), sh = Loads.shell(m.scene, m.sim, {}), D = rep.design;
    const dTh = D.heat.tin - D.heat.tout, dTc = D.cool.tout - D.cool.tin, Lh = Loads.shellLoss(sh, dTh, D.heat.wind), Lc = Loads.shellLoss(sh, dTc, D.cool.wind);
    const sun = Loads.shellSun(sh, D.cool.sun, S.COMPASS[D.cool.sunFrom], D.cool.sunHeight, 0, D.cool.wind);
    const base = mk({ ceiling: 'r38', mass: 'medium' }), rep0 = Loads.report(base.scene, base.sim, {});
    check('the shell the year\'s sums use has the typed figures too: it gives the report\'s own winter loss and summer gain, both less than with the list\'s',
      near(Lh.total * dTh, rep.heat.total, 1e-9) && near(Lc.total * dTc + sun + sh.people + sh.equipment, rep.cool.total, 1e-9) && rep.heat.total < rep0.heat.total && rep.cool.total < rep0.cool.total,
      `winter ${rep.heat.total.toFixed(0)} W (${rep0.heat.total.toFixed(0)} with the list's), summer ${rep.cool.total.toFixed(0)} W (${rep0.cool.total.toFixed(0)})`);
  }
  // the moving air has them too: flat air (what the wall and the glass conduct, and the sun the glass lets by) and 3D air
  {
    const base = mk(), m = mk({}, (s, a) => { a[3].r = 3.7; west(s).u = 2.0; west(s).shgc = 0.25; });
    const wallCell = base.sim.cellAt(1.95, 2.75), glassCell = base.sim.cellAt(1.95, 4.05), other = base.sim.cellAt(4.05, 1.95);
    const kw = m.sim.kCond[wallCell] / base.sim.kCond[wallCell], kg = m.sim.kCond[glassCell] / base.sim.kCond[glassCell], tr = m.sim.trans[glassCell] / base.sim.trans[glassCell];
    check('flat air: the wall conducts by its typed R-value and the glass by its typed U-factor, and the glass lets by the typed share of the sun; other walls are as they were',
      base.sim.solid[wallCell] === 1 && base.sim.trans[glassCell] > 0 && near(kw, 2.0 / 3.7, 1e-4) && near(kg, cOf(2.0) / 55, 1e-4) && near(tr, 0.25 / 0.85, 1e-4) && m.sim.kCond[other] === base.sim.kCond[other],
      `the wall conducts ${kw.toFixed(3)} of what it did (by hand ${(2.0 / 3.7).toFixed(3)}), the glass ${kg.toFixed(4)} (${(cOf(2.0) / 55).toFixed(4)}), and lets by ${tr.toFixed(3)} of the sun it did (${(0.25 / 0.85).toFixed(3)})`);
    // 3D air: each face of wall trades heat through half the wall and a still-air film, g = area / (R / 2 + film). With the
    // same wall at two typed R-values, what all the faces together lose against the list's goes as g does.
    const sumG = (set) => { const x = mk({}, set), air = S3.create3(x.scene, x.sim); let t = 0; for (let k = 0; k < air.wallN; k++) t += air.wallGa[k]; return t; };
    const g = (r) => 1 / (r / 2 + 1 / FILM_STILL);
    const G0 = sumG(), G1 = sumG((s, a) => { a[3].r = 3.7; }), G2 = sumG((s, a) => { a[3].r = 8; }), W1 = sumG((s) => { west(s).u = 2.0; }), W2 = sumG((s) => { west(s).u = 1.0; });
    const wallHand = (g(2.0) - g(3.7)) / (g(2.0) - g(8)), glassHand = (g(1 / 55) - g(1 / cOf(2.0))) / (g(1 / 55) - g(1 / cOf(1.0)));
    check('3D air: the faces of a wall with a typed R-value, and of a window with a typed U-factor, trade heat by it', G1 < G0 && G2 < G1 && W2 < W1 && W1 < G0 && near((G0 - G1) / (G0 - G2), wallHand, 1e-3) && near((G0 - W1) / (G0 - W2), glassHand, 1e-3),
      `R 3.7 against R 8: ${((G0 - G1) / (G0 - G2)).toFixed(4)} of the saving (by hand ${wallHand.toFixed(4)}); U 2.0 against U 1.0: ${((G0 - W1) / (G0 - W2)).toFixed(4)} (${glassHand.toFixed(4)})`);
  }
  // what the building is made of, in the report to print
  {
    const m = mk({ ceiling: 'set', ceilingR: 8.63 }, (s, a) => { a[3].r = 3.7; north(s).u = 1.7; north(s).shgc = 0.3; });
    const made = Report.constructions(m.scene, m.sim, {}, false), us = Report.constructions(m.scene, m.sim, {}, true);
    const typedWall = made.walls.find((w) => w.typed), listWall = made.walls.find((w) => !w.typed), win = made.openings.find((o) => o.typed), single = made.openings.find((o) => /single/.test(o.what));
    const winUs = us.openings.find((o) => o.typed), ceil = made.facts.find((f) => f[0] === 'Ceiling'), ceilUs = us.facts.find((f) => f[0] === 'Ceiling');
    check('the list of what the building is made of has the typed wall as a kind of its own, with its length and outside area; the window says what its label says; the ceiling its R-value',
      made.walls.length === 2 && near(typedWall.rsi, 3.7, 1e-9) && near(typedWall.length, 4, 1e-9) && near(typedWall.outside, 3.8 * 2.5 - glass, 0.02) && /R-value typed/.test(typedWall.what) && near(listWall.rsi, 2.0, 1e-9) && near(listWall.length, 30, 1e-9)
      && /from its label: U-factor 1\.70 W\/m²K, solar heat gain 0\.30/.test(win.what) && win.shgc === 0.3 && /from its label: U-factor 0\.30, solar heat gain 0\.30/.test(winUs.what) && !single.typed && single.shgc === 0.85
      && /8\.63 m²K\/W \(typed\)/.test(ceil[1]) && /R-49 \(typed\)/.test(ceilUs[1]),
      `${typedWall.what}; ${win.what}; ${ceilUs[1]}`);
  }
  // two versions side by side: what is different
  {
    const a = mk({ ceiling: 'r19' }), lines = (x, y) => Cmp.differences(x.scene, y.scene).map((l) => l.text);
    const b = mk({ ceiling: 'set', ceilingR: 8.63 }, (s, w) => { w[3].r = 3.7; north(s).u = 1.7; north(s).shgc = 0.3; west(s).shgc = 0.25; });
    const c = mk({ ceiling: 'set', ceilingR: 5 }, (s, w) => { w[3].r = 3.7; north(s).u = 1.7; north(s).shgc = 0.3; west(s).shgc = 0.25; });
    const ab = lines(a, b), bc = lines(b, c), ba = lines(b, a);
    check('what is different between two versions names the typed figures: the wall\'s R-value, the window\'s U-factor and solar heat gain, the ceiling\'s R-value; the same figures say nothing',
      ab.includes('1 wall, R-value: R 2.00 m²K/W → R 3.70 m²K/W') && ab.includes('1 window, U-factor 2.79 W/m²K → 1.70 W/m²K, solar heat gain 0.70 → 0.30') && ab.includes('1 window, solar heat gain 0.85 → 0.25')
      && ab.includes('Ceiling: R-19 insulation → Insulation of R 8.63 m²K/W (typed)') && ab.length === 4 && bc.length === 1 && bc[0] === 'Ceiling, R-value: R 8.63 m²K/W → R 5.00 m²K/W'
      && ba.includes('1 wall, R-value: R 3.70 m²K/W → R 2.00 m²K/W') && ba.length === 4 && lines(b, b).length === 0,
      ab.join(' | ') + ' | ' + bc.join(' | '));
  }
}

console.log('L20. a ceiling and a floor for each room');
{
  const Report = require(path.join(__dirname, '..', 'js', 'report.js')), Cmp = require(path.join(__dirname, '..', 'js', 'compare.js')), S3 = require(path.join(__dirname, '..', 'js', 'scene3.js'));
  // The two rooms of these checks, on the building's R-19 ceiling over a crawl space with a bare floor. `own` gives
  // rooms a ceiling or a floor of their own: (scene, sim) once the rooms are known.
  const mk = (env, own, more) => {
    const scene = build(env || {}, more), sim0 = S.createSim(scene);
    if (own) own(scene, sim0);
    return { scene, sim: own ? S.createSim(scene) : sim0 };
  };
  const Uc = (r) => 1 / (r + film2), CRAWL = S.FLOORS.crawl, uCrawl = CRAWL.share / (CRAWL.rsi + film2);
  // room A: a bare ceiling (R 0.35) and a slab on the ground; room B as the building
  const mixed = (scene, sim) => { S.setRoomShell(scene, sim, 0, { ceiling: 'bare', floor: 'slab' }); };

  // where they are kept
  {
    const scene = build({}), sim = S.createSim(scene);
    S.nameRoom(scene, sim, 0, 'Shop'); S.setRoomUse(scene, sim, 0, { kind: 'warehouse' });
    S.setRoomShell(scene, sim, 0, { ceiling: 'set', ceilingR: 5, floor: 'slab' });
    S.setRoomShell(scene, sim, 1, { floor: 'basement' });
    const t0 = scene.roomTags.find((t) => t.name === 'Shop'), t1 = scene.roomTags.find((t) => !t.name), sh = S.roomShells(scene, sim);
    check('a room\'s own ceiling and floor are kept with its name and its use, on one tag; a room may have only one of the two, and the other is the building\'s',
      scene.roomTags.length === 2 && t0.use.kind === 'warehouse' && t0.ceiling === 'set' && t0.ceilingR === 5 && t0.floor === 'slab' && t1.floor === 'basement' && t1.ceiling === undefined
      && sh.ceil[0] === 5 && sh.ceil[1] === 3.3 && sh.floor[0] === S.FLOORS.slab && sh.floor[1] === S.FLOORS.basement && sh.ownCeil === 1 && sh.ownFloor === 2
      && JSON.stringify(S.roomShell(scene, sim, 0)) === JSON.stringify({ ceiling: 'set', ceilingR: 5, floor: 'slab' }) && S.roomShell(build({}), sim, 0) === null,
      JSON.stringify(scene.roomTags));
    S.nameRoom(scene, sim, 0, 'Bay'); S.setRoomUse(scene, sim, 0, null);
    const kept = S.roomShell(scene, sim, 0);
    S.setRoomShell(scene, sim, 1, null);
    check('a new name or another use leaves them alone; taken away from a room with no name and no use, its tag goes', S.roomName(scene, sim, 0) === 'Bay' && S.roomUse(scene, sim, 0) === null && kept.ceiling === 'set' && kept.ceilingR === 5 && kept.floor === 'slab'
      && scene.roomTags.length === 1 && S.roomShell(scene, sim, 1) === null);
    const back = S.normalize(JSON.parse(JSON.stringify(scene))), bad = JSON.parse(JSON.stringify(scene));
    bad.roomTags[0].ceilingR = 999; bad.roomTags.push({ x: 9, y: 4, name: '', ceiling: 'constructor', floor: 'mud' }, { x: 9, y: 4, name: 'B', ceiling: 'set', floor: 'toString' }, { x: 9, y: 4, name: 'C', ceiling: 'r38', ceilingR: 4 });
    const fixed = S.normalize(bad), side = S.normalize(Object.assign(JSON.parse(JSON.stringify(scene)), { mode: 'section' }));
    check('saved and opened again they are there; an R-value out of range is brought into it, a name that is not in the lists is dropped, and a side view keeps none',
      JSON.stringify(back.roomTags) === JSON.stringify(scene.roomTags) && fixed.roomTags.length === 3 && fixed.roomTags[0].ceilingR === 17.6 && fixed.roomTags[1].ceiling === 'set' && fixed.roomTags[1].ceilingR === 6.7 && fixed.roomTags[1].floor === undefined
      && fixed.roomTags[2].ceiling === 'r38' && fixed.roomTags[2].ceilingR === undefined && side.roomTags.length === 1 && side.roomTags[0].ceiling === undefined && side.roomTags[0].floor === undefined,
      JSON.stringify(fixed.roomTags));
  }
  // the loads by hand
  {
    const base = mk({}, null, openings), m = mk({}, mixed, openings);
    const r0 = Loads.report(base.scene, base.sim, { heat: WINTER }), r = Loads.report(m.scene, m.sim, { heat: WINTER }), A = r.rooms[0].heat, B = r.rooms[1].heat;
    check('each room\'s ceiling loses by its own R-value: area x the difference, over that R-value and two still-air films', near(A.ceiling, Uc(0.35) * areaA * dT, 0.002) && near(B.ceiling, Uc(3.3) * areaB * dT, 0.002) && B.ceiling === r0.rooms[1].heat.ceiling,
      `room A (bare) ${A.ceiling.toFixed(0)} W (by hand ${(Uc(0.35) * areaA * dT).toFixed(0)}), room B (R-19, the building's) ${B.ceiling.toFixed(0)} W (${(Uc(3.3) * areaB * dT).toFixed(0)})`);
    check('and its floor by what is under it: the slab 1.26 W for each metre of the room\'s outside wall and kelvin, the crawl space by the room\'s floor area', near(A.floor, 1.26 * 13.4 * dT, 0.002) && near(B.floor, uCrawl * areaB * dT, 0.002) && B.floor === r0.rooms[1].heat.floor,
      `room A (slab) ${A.floor.toFixed(0)} W (by hand ${(1.26 * 13.4 * dT).toFixed(0)}), room B (crawl space) ${B.floor.toFixed(0)} W (${(uCrawl * areaB * dT).toFixed(0)})`);
    // the air that comes up through the floor: only the room over the crawl space counts, by its share of the floor area
    const air = CRAWL.air * areaB / (areaA + areaB), via = 1 - air * (1 - CRAWL.share), via0 = 1 - CRAWL.air * (1 - CRAWL.share), got = S.floorAir([S.FLOORS.slab, CRAWL], [areaA, areaB]);
    check('the leak air that comes up through the floor is shared by the floor area over each kind of floor; walls and glass are as they were', near(got.air, air, 1e-9) && near(got.share, CRAWL.share, 1e-9) && near(r.heat.leaks / r0.heat.leaks, via / via0, 1e-6)
      && A.walls === r0.rooms[0].heat.walls && A.windows === r0.rooms[0].heat.windows && S.floorAir([CRAWL, CRAWL], [1, 2]).air === CRAWL.air && S.floorAir([S.FLOORS.slab, S.FLOORS.none], [1, 2]) === null,
      `${(air * 100).toFixed(1)}% of the leak air comes up through the floor (50% with a crawl space under all of it): the leaks cost ${r.heat.leaks.toFixed(0)} W (${r0.heat.leaks.toFixed(0)})`);
    // the year's sums go by the same shell
    const rep = Loads.report(m.scene, m.sim, {}), sh = Loads.shell(m.scene, m.sim, {}), D = rep.design, dTh = D.heat.tin - D.heat.tout, dTc = D.cool.tout - D.cool.tin;
    const Lh = Loads.shellLoss(sh, dTh, D.heat.wind), Lc = Loads.shellLoss(sh, dTc, D.cool.wind), sun = Loads.shellSun(sh, D.cool.sun, S.COMPASS[D.cool.sunFrom], D.cool.sunHeight, 0, D.cool.wind);
    check('the shell the year\'s sums use has each room\'s ceiling and floor: it gives the report\'s own winter loss and summer gain', near(Lh.total * dTh, rep.heat.total, 1e-9) && near(Lc.total * dTc + sun + sh.people + sh.equipment, rep.cool.total, 1e-9)
      && near(sh.still, Uc(0.35) * areaA + 1.26 * 13.4 + Uc(3.3) * areaB + uCrawl * areaB, 0.002), `through ceilings and floors ${sh.still.toFixed(1)} W/K (by hand ${(Uc(0.35) * areaA + 1.26 * 13.4 + Uc(3.3) * areaB + uCrawl * areaB).toFixed(1)})`);
    // a heated room above one room, a heated room below the other
    const n = mk({}, (scene, sim) => { S.setRoomShell(scene, sim, 0, { ceiling: 'none' }); S.setRoomShell(scene, sim, 1, { floor: 'none' }); }, openings), rn = Loads.report(n.scene, n.sim, { heat: WINTER });
    check('a room under a heated room loses nothing through its ceiling, and one over a heated room nothing through its floor', rn.rooms[0].heat.ceiling === 0 && rn.rooms[0].heat.floor > 0 && rn.rooms[1].heat.floor === 0 && rn.rooms[1].heat.ceiling > 0);
  }
  // the moving air, flat: what each cell passes up and down
  {
    const m = mk({}, mixed), sim = m.sim, cell = sim.dx * sim.dx * sim.depth;
    const cA = sim.cellAt(4.5, 4), cB = sim.cellAt(9, 4), edgeA = sim.cellAt(2.15, 4);
    let downA = 0, downB = 0, nB = 0;
    for (const c of sim.rooms[0]) downA += sim.botH[c] * cell;
    for (const c of sim.rooms[1]) { downB += sim.botH[c] * cell; if (sim.botH[c] > 0) nB++; }
    check('flat air: each room\'s cells pass heat up through its own ceiling', near(sim.topH[cA] * sim.depth, Uc(0.35), 1e-5) && near(sim.topH[cB] * sim.depth, Uc(3.3), 1e-5), `${(sim.topH[cA] * sim.depth).toFixed(3)} and ${(sim.topH[cB] * sim.depth).toFixed(3)} W/m2.K (by hand ${Uc(0.35).toFixed(3)} and ${Uc(3.3).toFixed(3)})`);
    check('and down through its own floor: the slab\'s loss sits in the strip of room A along its outside walls and adds up to 1.26 W/K for each metre of them; every cell of room B loses to the crawl space',
      sim.botH[cA] === 0 && sim.botH[edgeA] > 0 && near(downA, 1.26 * 13.4, 0.01) && nB === sim.rooms[1].length && near(downB, uCrawl * areaB, 0.01) && near(sim.leakAir.air, CRAWL.air * sim.rooms[1].length / (sim.rooms[0].length + sim.rooms[1].length), 1e-9) && sim.leakAir.share === CRAWL.share,
      `room A ${downA.toFixed(2)} W/K (by hand ${(1.26 * 13.4).toFixed(2)}), room B ${downB.toFixed(2)} W/K (${(uCrawl * areaB).toFixed(2)})`);
    // with nothing of a room's own, everything is as it was
    const plain = mk({}), again = mk({}, (scene, sim0) => { S.setRoomShell(scene, sim0, 0, { ceiling: 'r19', floor: 'crawl' }); });
    let same = plain.sim.botCells.length === again.sim.botCells.length;
    for (let c = 0; c < plain.sim.n && same; c++) same = plain.sim.topH[c] === again.sim.topH[c] && plain.sim.botH[c] === again.sim.botH[c];
    check('a room given what the building has anyway changes nothing', same && again.sim.leakAir.air === plain.sim.leakAir.air && again.sim.leakAir.share === plain.sim.leakAir.share);
  }
  // the report against the running model: each room on its own baseboard, run to rest
  {
    const heaters = (s) => { S.addDevice(s, 'baseboard', 2.4, 4, 0, { power: 4000, setpoint: 21.111 }); S.addDevice(s, 'baseboard', 10.6, 4, 180, { power: 4000, setpoint: 21.111 }); };
    const m = mk({}, mixed, heaters), scene = m.scene, sim = m.sim, rep = Loads.report(scene, sim, { heat: WINTER });
    let Dt = 5; while (sim.time < 12 * 3600) Dt = S.fastForward(sim, Math.min(Dt, 120), scene);
    const got = sim.units.map((u) => ({ r: sim.roomOf[sim.cellAt(u.x, u.y)], out: u.out, t: u.sense }));
    check('the running model: each room\'s heater settles within 3% of the load the report gives the room', got.length === 2 && got.every((g) => Math.abs(g.t - 21.111) < 0.1 && near(rep.rooms[g.r].heat.total, g.out, 0.03)),
      got.map((g) => `room ${g.r + 1}: the model ${g.out.toFixed(0)} W, the report ${rep.rooms[g.r].heat.total.toFixed(0)} W`).join('; '));
    const parts = [0, 1].map((i) => ({ st: S.roomStats(scene, sim, i), L: rep.rooms[i].heat }));
    check('and part by part in both rooms: ceiling and floor', parts.every((p) => near(p.L.ceiling, -p.st.ceilingLoss, 0.02) && near(p.L.floor, -p.st.floorLoss, 0.03)),
      parts.map((p, i) => `room ${i + 1}: ceiling ${p.L.ceiling.toFixed(0)} / ${(-p.st.ceilingLoss).toFixed(0)} W, floor ${p.L.floor.toFixed(0)} / ${(-p.st.floorLoss).toFixed(0)} W`).join('; ') + ' (report / model)');
  }
  // 3D air
  {
    const m = mk({}, mixed), air = S3.create3(m.scene, m.sim), h2 = air.h * air.h, sz = air.nx * air.ny;
    let upA = 0, upB = 0, nA = 0, nB = 0, downA = 0, downB = 0;
    for (let q = 0; q < sz; q++) {
      if (air.colRoom[q] === 0) { upA += air.topG[q]; downA += air.botG[q]; nA++; }
      else if (air.colRoom[q] === 1) { upB += air.topG[q]; downB += air.botG[q]; nB++; }
    }
    // (walls have no thickness in 3D air, so room A reaches to the middle of its walls there: 5 by 4 m, with 14 m of outside wall)
    check('3D air: each column passes heat up through its room\'s own ceiling and down through its room\'s own floor', nA > 0 && nB > 0 && near(upA / (nA * h2), Uc(0.35), 1e-4) && near(upB / (nB * h2), Uc(3.3), 1e-4)
      && near(downB / (nB * h2), uCrawl, 1e-4) && near(downA, 1.26 * 14, 0.005) && near(air.leakAir.air, CRAWL.air * nB / (nA + nB), 1e-9),
      `ceilings ${(upA / (nA * h2)).toFixed(3)} and ${(upB / (nB * h2)).toFixed(3)} W/m2.K; the slab of room A ${downA.toFixed(2)} W/K (by hand ${(1.26 * 14).toFixed(2)}), the floor of room B ${(downB / (nB * h2)).toFixed(3)} W/m2.K (${uCrawl.toFixed(3)})`);
    // under a roof whose attic is part of the air, the ceiling is a plate with its room's own R-value; a heated room above has none
    const roofed = (own) => { const x = mk({}, own, (s) => { s.roof = Object.assign({}, s.roof, { kind: 'gable', pitch: 6 }); }), a3 = S3.create3(x.scene, x.sim), by = new Map(); a3.wallKeys.forEach((k, i) => { if (k[0] === 'c') { const r = a3.colRoom[+k.slice(1)], rs = a3.sunWalls[i].rs; by.set(r + ':' + rs, (by.get(r + ':' + rs) || 0) + 1); } }); return { a3, by }; };
    const g = roofed(mixed), none = roofed((scene, sim) => { S.setRoomShell(scene, sim, 0, { ceiling: 'none' }); });
    check('3D air with the attic in it: the ceiling over each room is a plate of that room\'s R-value, and a room under a heated room has none', g.a3.airy !== false && g.by.size === 2 && g.by.get('0:0.35') > 20 && g.by.get('1:3.3') > 20
      && none.by.size === 1 && none.by.get('1:3.3') === g.by.get('1:3.3'), [...g.by].map(([k, v]) => `${v} plates of room ${+k.split(':')[0] + 1} at R ${k.split(':')[1]}`).join(', '));
  }
  // the roof model: what is over each room's ceiling
  {
    const m = mk({}, mixed, (s) => { s.roof = Object.assign({}, s.roof, { kind: 'flat' }); }), R = m.sim.planRoof, cA = m.sim.cellAt(4.5, 4), cB = m.sim.cellAt(9, 4), DK = S.Roof.DECK;
    check('under a flat roof each room\'s ceiling passes heat to the deck through its own insulation', near(R.ceilU[cA], 1 / (0.35 + 1 / FILM_STILL + DK.rsi / 2), 1e-6) && near(R.ceilU[cB], 1 / (3.3 + 1 / FILM_STILL + DK.rsi / 2), 1e-6),
      `${R.ceilU[cA].toFixed(3)} and ${R.ceilU[cB].toFixed(3)} W/m2.K`);
  }
  // what the building is made of, and what is different between two versions
  {
    const named = (scene, sim) => { S.nameRoom(scene, sim, 0, 'Shop'); S.nameRoom(scene, sim, 1, 'Office'); };
    const a = mk({}, named), b = mk({}, (scene, sim) => { named(scene, sim); S.setRoomShell(scene, sim, 0, { ceiling: 'set', ceilingR: 8.63, floor: 'slab' }); });
    const c = mk({}, (scene, sim) => { named(scene, sim); S.setRoomShell(scene, sim, 0, { ceiling: 'set', ceilingR: 8.63, floor: 'slab' }); S.setRoomShell(scene, sim, 1, { ceiling: 'bare' }); });
    const facts = (x) => Report.constructions(x.scene, x.sim, {}, true).facts, fa = facts(a), fb = facts(b), fc = facts(c), get = (f, k) => (f.find((x) => x[0] === k) || [])[1];
    check('the list of what the building is made of names the rooms with a ceiling or a floor of their own, and says what the others have',
      get(fa, 'Ceiling') === 'R-19 insulation' && get(fa, 'Under the floor') === 'Crawl space, floor not insulated, over dry or covered ground' && !fa.some((f) => /^Ceiling over|^Under the floor of/.test(f[0]))
      && get(fb, 'Ceiling') === 'R-19 insulation, where a room has no other' && get(fb, 'Ceiling over Shop') === 'Insulation of R-49 (typed)' && get(fb, 'Under the floor of Shop') === 'Slab on the ground, not insulated' && /^Crawl space.*where a room has no other$/.test(get(fb, 'Under the floor'))
      && get(fc, 'Ceiling') === undefined && get(fc, 'Ceiling over Office') === 'No insulation (bare drywall)' && get(fc, 'Under the floor') !== undefined,
      fb.filter((f) => /eiling|floor/.test(f[0])).map((f) => f[0] + ': ' + f[1]).join(' | '));
    const lines = (x, y) => Cmp.differences(x.scene, y.scene).map((l) => l.text), ab = lines(a, b), bc = lines(b, c), ba = lines(b, a);
    check('what is different between two versions names the room and what its ceiling or floor went from and to; the same says nothing',
      ab.length === 2 && ab.includes('Shop, ceiling: as the building → Insulation of R 8.63 m²K/W (typed)') && ab.includes('Shop, under the floor: as the building → Slab on the ground, not insulated')
      && bc.length === 1 && bc[0] === 'Office, ceiling: as the building → No insulation (bare drywall)' && ba.includes('Shop, under the floor: Slab on the ground, not insulated → as the building') && lines(b, b).length === 0,
      ab.concat(bc).join(' | '));
  }
}

console.log('L21. a ceiling height for each room');
{
  const Report = require(path.join(__dirname, '..', 'js', 'report.js')), Cmp = require(path.join(__dirname, '..', 'js', 'compare.js')), S3 = require(path.join(__dirname, '..', 'js', 'scene3.js')), { BLOCKED } = require(path.join(__dirname, '..', 'js', 'sim3.js'));
  // The two rooms of these checks under the building's 2.5 m ceiling: room A (4.8 by 3.8 m inside, 13.4 m of outside
  // wall) and room B (3.8 by 3.8 m, 11.4 m), with the wall between them 3.8 m long. `own` gives rooms a height of their own.
  const mk = (env, own, more) => {
    const scene = build(env || {}, more), sim0 = S.createSim(scene);
    if (own) own(scene, sim0);
    return { scene, sim: own ? S.createSim(scene) : sim0 };
  };
  const tallA = (scene, sim) => { S.setRoomShell(scene, sim, 0, { height: 4 }); };      // room A 4 m high: a wall 1.5 m high stands above room B
  const HA = 4, HB = 2.5, outA = 13.4, outB = 11.4, between = 3.8;

  // where it is kept
  {
    const scene = build({}), sim = S.createSim(scene);
    S.nameRoom(scene, sim, 0, 'Shop'); S.setRoomShell(scene, sim, 0, { ceiling: 'bare', height: 4 });
    const t0 = scene.roomTags.find((t) => t.name === 'Shop'), sh = S.roomShells(scene, sim);
    check('a room\'s own ceiling height is kept with its name and its ceiling, on one tag; the other room has the building\'s',
      scene.roomTags.length === 1 && t0.height === 4 && t0.ceiling === 'bare' && sh.high[0] === 4 && sh.high[1] === 2.5 && sh.ownHigh === 1 && S.roomShell(scene, sim, 1) === null && S.roomShell(scene, sim, 0).height === 4,
      JSON.stringify(t0));
    S.setRoomShell(scene, sim, 0, { ceiling: 'bare' });
    const back = S.roomShells(scene, sim);
    S.setRoomShell(scene, sim, 0, { height: 99 }); const hi = S.roomShell(scene, sim, 0).height;
    S.setRoomShell(scene, sim, 0, { height: 0.4 }); const lo = S.roomShell(scene, sim, 0).height;
    S.setRoomShell(scene, sim, 0, { height: 'tall' }); const junk = S.roomShell(scene, sim, 0);
    check('set without a height it goes by the building\'s again; a height out of range is brought into it, and one that is not a number is dropped',
      back.high[0] === 2.5 && back.ownHigh === 0 && hi === S.TYPED.height[1] && lo === S.TYPED.height[0] && junk === null, `${hi} m, ${lo} m`);
    S.setRoomShell(scene, sim, 0, { height: 4 });
    const again = S.normalize(JSON.parse(JSON.stringify(scene))), side = S.normalize(Object.assign(JSON.parse(JSON.stringify(scene)), { mode: 'section' }));
    check('a saved layout keeps it; a side view has none', again.roomTags.some((t) => t.height === 4) && !side.roomTags.some((t) => t.height), JSON.stringify(again.roomTags));
  }

  // the loads, by hand
  {
    const m = mk({}, tallA), rep = Loads.report(m.scene, m.sim, { heat: WINTER }), A = rep.rooms[0], B = rep.rooms[1], plain = Loads.report(mk({}).scene, mk({}).sim, { heat: WINTER });
    const wallsA = Uwall * (outA * HA + between * (HA - HB)) * dT, wallsB = Uwall * outB * HB * dT;
    check('the report: the taller room\'s air is its floor area x its own height, its outside walls reach its own ceiling, and the part of the wall that stands above the lower room is an outside wall of it too',
      near(A.volume, areaA * HA, 1e-9) && near(B.volume, areaB * HB, 1e-9) && A.height === HA && B.height === HB && near(A.heat.walls, wallsA, 0.005) && near(B.heat.walls, wallsB, 0.005) && near(rep.volume, areaA * HA + areaB * HB, 1e-9),
      `room A's walls ${A.heat.walls.toFixed(0)} W (by hand ${wallsA.toFixed(0)}: ${(Uwall * outA * HA * dT).toFixed(0)} for its own outside walls and ${(Uwall * between * (HA - HB) * dT).toFixed(0)} above room B); room B's ${B.heat.walls.toFixed(0)} W (${wallsB.toFixed(0)})`);
    check('the ceilings and the floors go by the floor area as before, and room B loses what it lost', A.heat.ceiling === plain.rooms[0].heat.ceiling && A.heat.floor === plain.rooms[0].heat.floor && B.heat.ceiling === plain.rooms[1].heat.ceiling && near(B.heat.walls, plain.rooms[1].heat.walls, 1e-9));
    // the leaks: sized by the real volume, shared out by each room's outside wall area
    const ela = S.leakArea(S.LEAKS.leaky.ach50, areaA * HA + areaB * HB), q = S.leakFlow(ela, dT, 0), via = 1 - S.FLOORS.crawl.air * (1 - S.FLOORS.crawl.share), shA = outA * HA / (outA * HA + outB * HB);
    check('the air leaks are sized by the real volume of the rooms and shared out by each room\'s outside wall area',
      near(A.heat.leaks, AIR.rhoCp * q * shA * dT * via, 0.005) && near(B.heat.leaks, AIR.rhoCp * q * (1 - shA) * dT * via, 0.005) && near(A.heat.leakFlow + B.heat.leakFlow, q, 1e-9),
      `${(1000 * q).toFixed(1)} L/s in all, ${(100 * shA).toFixed(0)}% of it room A's (by its length of outside wall alone it would be ${(100 * outA / (outA + outB)).toFixed(0)}%)`);
    // windows and a door keep their own sizes
    const w = mk({}, tallA, openings), wr = Loads.report(w.scene, w.sim, { heat: WINTER }).rooms[0];
    check('a window keeps its own size in the taller wall: the wall around it is the taller wall less the glass',
      near(wr.heat.windows, (Udouble + Usingle) * glass * dT, 0.01) && near(wr.heat.walls, Uwall * (outA * HA - 2 * glass + between * (HA - HB)) * dT, 0.01), `glass ${wr.heat.windows.toFixed(0)} W, walls ${wr.heat.walls.toFixed(0)} W`);
    // the year's sum has the same shell
    const sh = Loads.shell(m.scene, m.sim, { heat: WINTER }), ua = Loads.shellLoss(sh, dT, 0).ua;
    check('the shell the year\'s sum uses has the same walls and the same volume', near(sh.volume, areaA * HA + areaB * HB, 1e-9) && near(ua * dT, rep.heat.walls + rep.heat.ceiling + rep.heat.floor + rep.heat.windows + rep.heat.doors, 1e-6), `${ua.toFixed(1)} W/K`);
  }

  // the part of a wall above the lower room: built like the taller room's other outside walls
  {
    const thin = mk({}, tallA, (s, a, b) => { for (const id of [a[1], b[3]]) { const w = S.wallById(s, id.id == null ? id : id.id) || id; w.mat = 'drywall'; delete w.r; } });
    const sw = thin.scene.walls.find((w) => w.mat === 'drywall'), rep = Loads.report(thin.scene, thin.sim, { heat: WINTER });
    const thick = mk({}, tallA, (s, a, b) => { for (const id of [a[1], b[3]]) { const w = S.wallById(s, id.id == null ? id : id.id) || id; w.r = 5; } }), tw = thick.scene.walls.find((w) => w.r === 5);
    check('where the wall between the rooms is a thin partition, the part of it above the lower room is taken as built like the taller room\'s outside walls; a wall drawn better than those keeps its own',
      !!sw && near(thin.sim.shellR[0], 2.0, 1e-6) && near(S.upperR(thin.sim, sw, 0), 2.0, 1e-6) && near(rep.rooms[0].heat.walls, Uwall * (outA * HA + between * (HA - HB)) * dT, 0.005) && !!tw && S.upperR(thick.sim, tw, 0) === 5,
      `the partition R ${S.wallR(sw).toFixed(2)}, above room B R ${S.upperR(thin.sim, sw, 0).toFixed(2)} m2.K/W`);
  }

  // the flat air
  {
    const m = mk({}, tallA), sim = m.sim, cA = sim.cellAt(4.5, 4), cB = sim.cellAt(9, 4), cOut = sim.cellAt(0.5, 0.5), cMid = sim.cellAt(7, 4), cWest = sim.cellAt(2, 4), cEast = sim.cellAt(11, 4);
    check('the flat air: a cell of the taller room is that much taller, the outdoor air as tall as the tallest room, and a wall as tall as the lower of the rooms it stands between',
      sim.tall && near(sim.wz[cA], HA / HB, 1e-12) && sim.wz[cB] === 1 && near(sim.wz[cOut], HA / HB, 1e-12) && sim.wz[cMid] === 1 && near(sim.wz[cWest], HA / HB, 1e-12) && sim.wz[cEast] === 1,
      `room A ${sim.wz[cA].toFixed(2)}, room B ${sim.wz[cB]}, the wall between ${sim.wz[cMid]}, room A's outside wall ${sim.wz[cWest].toFixed(2)}`);
    let g = 0; for (const c of sim.sideCells) g += sim.sideH[c] * sim.dx * sim.dx * sim.depth;
    check('the cells of the taller room along the wall between lose through the part of it above the lower room: its length x 1.5 m x the wall\'s U-value',
      sim.sideCells.length === 38 && Array.from(sim.sideCells).every((c) => sim.roomOf[c] === 0) && near(g, Uwall * between * (HA - HB), 0.005), `${sim.sideCells.length} cells, ${g.toFixed(3)} W/K (by hand ${(Uwall * between * (HA - HB)).toFixed(3)})`);
    check('the room\'s readout has its real volume', near(S.roomStats(m.scene, sim, 0).volume, areaA * HA, 1e-9) && near(S.roomStats(m.scene, sim, 1).volume, areaB * HB, 1e-9) && S.roomStats(m.scene, sim, 0).height === HA);
    // a room given the building's height anyway: nothing changes, to the last bit
    const a = mk({}, null, (s) => { S.addDevice(s, 'baseboard', 2.4, 4, 0, { power: 1500, setpoint: 21.111 }); }), b = mk({}, (scene, s0) => { S.setRoomShell(scene, s0, 0, { height: 2.5 }); }, (s) => { S.addDevice(s, 'baseboard', 2.4, 4, 0, { power: 1500, setpoint: 21.111 }); });
    for (let k = 0; k < 200; k++) { S.control(a.sim, 0.05); a.sim.step(0.05); S.control(b.sim, 0.05); b.sim.step(0.05); }
    let same = !b.sim.tall && b.sim.sideCells.length === 0;
    for (let c = 0; c < a.sim.n && same; c++) same = a.sim.T[c] === b.sim.T[c] && a.sim.hum[c] === b.sim.hum[c] && b.sim.wz[c] === 1;
    check('a room given the height the building has anyway changes nothing in the moving air, to the last bit', same);
  }

  // air and what it carries through a doorway between a tall room and a low one: nothing is made or lost on the way
  {
    const door = (s, a, b) => {
      S.addOpening(s, a[1], 2.0, 0.9, 'gap', true); S.addOpening(s, b[3], 2.0, 0.9, 'gap', true);
      S.addDevice(s, 'person', 4, 3, 0); S.addDevice(s, 'person', 4, 5, 0);
      S.addDevice(s, 'fan', 6.2, 4, 0, { speed: 1.5 });
    };
    const m = mk({ leak: 'none', ceiling: 'none', floor: 'none' }, tallA, door), sim = m.sim, cell = sim.dx * sim.dx * sim.depth;
    const litres = () => { let s = 0; for (let k = 0; k < sim.nf; k++) { const c = sim.fluid[k]; s += sim.co2[c] * sim.wz[c]; } return s * cell / 1000; };      // ppm x m3 -> litres
    const mean = (r) => { let s = 0; for (const c of sim.rooms[r]) s += sim.co2[c]; return s / sim.rooms[r].length; };
    const rate = 2 * 0.0052;
    for (let k = 0; k < 2400; k++) sim.step(0.05);
    const t1 = sim.time, l1 = litres(), q = S.openingFlow(m.scene, sim, m.scene.openings[0]);
    check('two people in the tall room for two minutes: the CO2 in the air of both rooms, each cell counted by its own height, is what they gave off',
      near(l1, rate * t1, 0.01) && mean(1) > 1, `${l1.toFixed(3)} L in the air (${(rate * t1).toFixed(3)} L given off); room A ${mean(0).toFixed(0)} ppm, room B ${mean(1).toFixed(0)} ppm above outdoors`);
    check('the doorway passes as much air one way as the other', q && q.fwd > 0.02 && near(q.fwd, q.back, 0.03), q ? `${(1000 * q.fwd).toFixed(0)} L/s one way, ${(1000 * q.back).toFixed(0)} L/s the other` : '');
    let Dt = 5; while (sim.time < 4 * 3600) Dt = S.fastForward(sim, Math.min(Dt, 120), m.scene);
    const l2 = litres(), a2 = mean(0), b2 = mean(1);
    check('after four hours, fast-forward: still all of it, and the two rooms have come level, so the tall room holds its share by volume',
      near(l2, rate * sim.time, 0.01) && near(a2, b2, 0.08) && near(a2, 1000 * rate * sim.time / (areaA * HA + areaB * HB), 0.08),
      `${l2.toFixed(1)} L (${(rate * sim.time).toFixed(1)} L given off); room A ${a2.toFixed(0)} ppm, room B ${b2.toFixed(0)} ppm (level: ${(1000 * rate * sim.time / (areaA * HA + areaB * HB)).toFixed(0)} ppm)`);
  }

  // the report against the running model: each room on its own baseboard, run to rest
  {
    const heaters = (s) => { S.addDevice(s, 'baseboard', 2.4, 4, 0, { power: 6000, setpoint: 21.111 }); S.addDevice(s, 'baseboard', 10.6, 4, 180, { power: 6000, setpoint: 21.111 }); };
    const run = (own) => {
      const m = mk({}, own, heaters), scene = m.scene, sim = m.sim, rep = Loads.report(scene, sim, { heat: WINTER });
      let Dt = 5; while (sim.time < 12 * 3600) Dt = S.fastForward(sim, Math.min(Dt, 120), scene);
      return { rep, got: sim.units.map((u) => ({ r: sim.roomOf[sim.cellAt(u.x, u.y)], out: u.out, t: u.sense })), st: [0, 1].map((i) => S.roomStats(scene, sim, i)) };
    };
    const up = run(tallA), ok = (x) => x.got.length === 2 && x.got.every((g) => Math.abs(g.t - 21.111) < 0.1 && near(x.rep.rooms[g.r].heat.total, g.out, 0.03));
    const say = (x) => x.got.map((g) => `room ${g.r + 1}: the model ${g.out.toFixed(0)} W, the report ${x.rep.rooms[g.r].heat.total.toFixed(0)} W`).join('; ');
    check('the running model, room A 4 m high: each room\'s heater settles within 3% of the load the report gives the room', ok(up), say(up));
    // (the air along a wall is a little cooler than the room, so the wall above the lower room loses a little less than its hand sum)
    check('and part by part: the wall above the lower room, the ceilings, the floors, the leaks',
      near(-up.st[0].sideLoss, Uwall * between * (HA - HB) * dT, 0.08) && up.st[1].sideLoss === 0 && [0, 1].every((i) => near(up.rep.rooms[i].heat.ceiling, -up.st[i].ceilingLoss, 0.02) && near(up.rep.rooms[i].heat.floor, -up.st[i].floorLoss, 0.03) && near(up.rep.rooms[i].heat.leaks, -up.st[i].leakLoss, 0.05)),
      `above room B ${(-up.st[0].sideLoss).toFixed(0)} W (by hand ${(Uwall * between * (HA - HB) * dT).toFixed(0)}); leaks ${up.rep.rooms[0].heat.leaks.toFixed(0)} / ${(-up.st[0].leakLoss).toFixed(0)} and ${up.rep.rooms[1].heat.leaks.toFixed(0)} / ${(-up.st[1].leakLoss).toFixed(0)} W (report / model)`);
    const down = run((scene, sim) => { S.setRoomShell(scene, sim, 0, { height: 2 }); });
    check('room A lower than the building, 2 m: the same, and now room B has the wall above room A', ok(down) && near(-down.st[1].sideLoss, Uwall * between * 0.5 * dT, 0.08) && down.st[0].sideLoss === 0, say(down) + `; above room A ${(-down.st[1].sideLoss).toFixed(0)} W (by hand ${(Uwall * between * 0.5 * dT).toFixed(0)})`);
  }

  // 3D air
  {
    const m = mk({}, tallA), air = S3.create3(m.scene, m.sim), sz = air.sz, q1 = (air.cellAt(9, 4, 0.1)) % sz, q0 = (air.cellAt(4.5, 4, 0.1)) % sz;
    // (cells of 20 cm: room A has 20 levels, room B 13; walls have no thickness there, so room A is 5 by 4 m and room B 4 by 4 m)
    let up = 0, upR = true;
    for (let i = 0; i < air.wallN; i++) {
      const a = air.wallA[i], b = air.wallB[i];
      if (b < 0 || ((a / sz) | 0) < 13) continue;
      const ra = air.roomOf[a], rb = air.roomOf[b], inA = ra === 0 ? a : rb === 0 ? b : -1, other = inA === a ? b : a;
      if (inA >= 0 && air.roomOf[other] === -2 && air.colRoom[other % sz] === 1) { up++; if (!near(air.sunWalls[i].rs, 2.0, 1e-6)) upR = false; }
    }
    check('3D air: each room has its own number of levels; over the lower room\'s ceiling is outdoor air, and the wall above it is a wall of the taller room, as high as that room',
      air.nzR === 20 && air.roomLevels[0] === 20 && air.roomLevels[1] === 13 && air.rooms[0].length === 25 * 20 * 20 && air.rooms[1].length === 20 * 20 * 13
      && air.fw[q1 + sz * 13] === BLOCKED && air.roomOf[q1 + sz * 13] === -2 && air.roomOf[q1 + sz * 12] === 1 && air.roomOf[q0 + sz * 19] === 0 && air.topCell[q1] === q1 + sz * 12 && air.topCell[q0] === q0 + sz * 19 && up === 20 * 7 && upR,
      `${air.nzR} levels, rooms of ${air.roomLevels[0]} and ${air.roomLevels[1]}; ${up} faces of wall above room B`);
    // under a roof whose attic is part of the air: the attic reaches down to the lower room's ceiling
    const g = mk({}, tallA, (s) => { s.roof = Object.assign({}, s.roof, { kind: 'gable', pitch: 6 }); }), a3 = S3.create3(g.scene, g.sim), by = new Map();
    a3.wallKeys.forEach((k, i) => { if (k[0] === 'c') { const key = a3.colRoom[+k.slice(1)] + ':' + ((a3.wallA[i] / a3.sz) | 0); by.set(key, (by.get(key) || 0) + 1); } });
    const p1 = (a3.cellAt(9, 4, 0.1)) % a3.sz, p0 = (a3.cellAt(4.5, 4, 0.1)) % a3.sz;
    check('3D air under a roof with an attic: the attic comes down to each room\'s own ceiling, which is a plate at that room\'s own height',
      a3.airy !== false && by.size === 2 && by.get('0:19') === 500 && by.get('1:12') === 400 && a3.roomOf[p1 + a3.sz * 13] === a3.atticBase && a3.roomOf[p1 + a3.sz * 19] === a3.atticBase && a3.roomOf[p0 + a3.sz * 19] === 0 && a3.roomOf[p0 + a3.sz * 20] === a3.atticBase,
      [...by].map(([k, v]) => `${v} plates over room ${+k.split(':')[0] + 1} at level ${k.split(':')[1]}`).join(', '));
  }

  // the roof model
  {
    const roofed = (own, kind) => mk({}, own, (s) => { s.roof = Object.assign({}, s.roof, { kind, pitch: 6 }); }).sim.planRoof;
    const R1 = roofed(tallA, 'gable'), R0 = roofed(null, 'gable'), F1 = roofed(tallA, 'flat'), sim = mk({}, tallA).sim, cA = sim.cellAt(4.5, 4), cB = sim.cellAt(9, 4);
    let drop = 0; for (let c = 0; c < R1.drop.length; c++) drop += R1.drop[c] * sim.dx * sim.dx;
    check('a roof with an attic has its eaves at the tallest ceiling, and its attic holds the air down to the lower room\'s ceiling as well',
      R1.eave === HA && R0.eave === HB && near(drop, areaB * (HA - HB), 1e-6) && near(R1.zones[0].volume - R0.zones[0].volume, drop, 1e-6), `${(R1.zones[0].volume - R0.zones[0].volume).toFixed(2)} m3 more attic (${areaB.toFixed(2)} m2 x 1.5 m)`);
    check('a flat roof lies on each room\'s own ceiling: it steps down over the lower room', near(F1.base[cA], HA, 1e-6) && near(F1.base[cB], HB, 1e-6) && F1.eave === HA, `${F1.base[cA]} m over room A, ${F1.base[cB]} m over room B`);
  }

  // what the three views draw by
  {
    const m = mk({}, tallA, (s) => { S.addDevice(s, 'sensor', 9, 4, 0); }), sc = m.scene, sim = m.sim;
    const prof = sc.walls.map((w) => S.wallProfile(sc, sim, w)), mid = sc.walls.map((w, i) => ({ w, p: prof[i] })).filter((x) => Math.abs(x.w.x1 - 7) < 1e-6 && Math.abs(x.w.x2 - 7) < 1e-6);
    const outerA = sc.walls.map((w, i) => ({ w, p: prof[i] })).filter((x) => Math.max(x.w.x1, x.w.x2) <= 7 + 1e-6 && !(Math.abs(x.w.x1 - 7) < 1e-6 && Math.abs(x.w.x2 - 7) < 1e-6)), outerB = sc.walls.map((w, i) => ({ w, p: prof[i] })).filter((x) => Math.min(x.w.x1, x.w.x2) >= 7 - 1e-6 && !(Math.abs(x.w.x1 - 7) < 1e-6 && Math.abs(x.w.x2 - 7) < 1e-6));
    check('the views: the ceiling height at a point is its room\'s, a wall stands as high as the taller room beside it, and its windows and doors go by the lower room\'s height',
      S.heightAt(sc, sim, 4.5, 4) === HA && S.heightAt(sc, sim, 9, 4) === HB && S.topHeight(sc, sim) === HA && mid.length === 2 && mid.every((x) => x.p.length === 1 && x.p[0].top === HA && x.p[0].low === HB)
      && outerA.length === 3 && outerA.every((x) => x.p.length === 1 && x.p[0].top === HA && x.p[0].low === HA) && outerB.length === 3 && outerB.every((x) => x.p.length === 1 && x.p[0].top === HB && x.p[0].low === HB)
      && S.deviceTop(sc, sim, sc.devices[0], 9, 4) === HB && S.deviceTop(sc, sim, sc.devices[0], 4.5, 4) === HA);
    const flat = mk({}), one = S.wallProfile(flat.scene, flat.sim, flat.scene.walls[0]);
    check('with one height for the building a wall is one stretch at that height', one.length === 1 && one[0].top === HB && one[0].low === HB && S.heightAt(flat.scene, flat.sim, 4.5, 4) === HB && S.topHeight(flat.scene, flat.sim) === HB);
  }

  // what the building is made of, and what is different between two versions
  {
    const named = (scene, sim) => { S.nameRoom(scene, sim, 0, 'Shop'); S.nameRoom(scene, sim, 1, 'Office'); };
    const a = mk({}, named), b = mk({}, (scene, sim) => { named(scene, sim); S.setRoomShell(scene, sim, 0, { height: 4 }); });
    const facts = (x) => Report.constructions(x.scene, x.sim, {}, false).facts, fa = facts(a), fb = facts(b), get = (f, k) => (f.find((x) => x[0] === k) || [])[1];
    check('the list of what the building is made of gives the building\'s ceiling height and names the room that has its own',
      get(fa, 'Ceiling height') === '2.5 m' && get(fb, 'Ceiling height') === '2.5 m, where a room has no other' && get(fb, 'Ceiling height of Shop') === '4 m' && !fa.some((f) => /^Ceiling height of/.test(f[0])),
      fb.filter((f) => /height/.test(f[0])).map((f) => f[0] + ': ' + f[1]).join(' | '));
    const lines = (x, y) => Cmp.differences(x.scene, y.scene).map((l) => l.text), ab = lines(a, b), ba = lines(b, a);
    check('what is different between two versions names the room and what its ceiling height went from and to; the same says nothing',
      ab.length === 1 && /^Shop, ceiling height: as the building → /.test(ab[0]) && ba.length === 1 && / → as the building$/.test(ba[0]) && lines(b, b).length === 0, ab.concat(ba).join(' | '));
  }
}
console.log('L22. a wall and a ceiling by their layers, a floor by its R-value, a door by its kind');
{
  const Report = require(path.join(__dirname, '..', 'js', 'report.js')), Cmp = require(path.join(__dirname, '..', 'js', 'compare.js')), S3 = require(path.join(__dirname, '..', 'js', 'scene3.js'));
  // The two rooms of these checks: room A (4.8 by 3.8 m inside, 13.4 m of outside wall) and room B (3.8 by 3.8 m,
  // 11.4 m), 2.5 m high, walls of 2x4 studs (R 2.0). `more` changes the layout before it is cleaned; `own` gives
  // rooms a ceiling or a floor of their own.
  const mk = (env, more, own) => {
    const scene = build(env || {}, more), sim0 = S.createSim(scene);
    if (own) own(scene, sim0);
    return { scene, sim: own ? S.createSim(scene) : sim0 };
  };
  const LF = S.LABEL_FILMS, Uc = (r) => 1 / (r + film2), US = (r) => r * 5.678;
  const M = S.LAYER_MATS, WOOD = 0.115;
  // a 2x6 wall: siding, sheathing, batts between studs 16 in apart, drywall
  const X6 = () => S.layersFor('insulated'), X4 = () => S.layersFor('stud2x4');
  const series6 = M.vinyl.rsi + 0.0111 / M.osb.k + 0.0127 / M.drywall.k, fill6 = 0.1397 / M.batt.k, wood6 = 0.1397 / WOOD;
  const r6 = 1 / (0.75 / (LF + series6 + fill6) + 0.25 / (LF + series6 + wood6)) - LF;

  // --- the sum of the layers ---
  {
    const got = S.layersR(X6()), cap6 = M.vinyl.cap + 550 * 1300 * 0.0111 + 0.75 * 14 * 840 * 0.1397 + 0.25 * 510 * 1380 * 0.1397 + 800 * 1090 * 0.0127;
    check('a wall of layers, by hand: the heat takes the way through the batts and the way through the studs side by side, each through every layer and the air films; the wall stores what its layers hold',
      near(got.r, r6, 1e-12) && near(got.cap, cap6, 1e-12) && near(got.t, 0.012 + 0.0111 + 0.1397 + 0.0127, 1e-12) && got.parts.length === 4 && near(got.parts[2].r, fill6, 1e-12),
      `R ${got.r.toFixed(3)} m2K/W (R-${US(got.r).toFixed(1)}); the batts alone are R-${US(fill6).toFixed(1)}, the way through a stud R-${US(wood6).toFixed(1)}`);
    const got4 = S.layersR(X4());
    check('the usual build-up of a 2x6 wall and of a 2x4 wall come to what the list has for them, within 5%', near(got.r, S.MATERIALS.insulated.rsi, 0.05) && near(got4.r, S.MATERIALS.stud2x4.rsi, 0.05),
      `2x6: R-${US(got.r).toFixed(1)} against the list's R-${US(S.MATERIALS.insulated.rsi).toFixed(1)}; 2x4: R-${US(got4.r).toFixed(1)} against R-${US(S.MATERIALS.stud2x4.rsi).toFixed(1)}`);
    // steel studs: batts of R-13 and R-19 on the label (so thick), at 16 and 24 in
    const tOf = (R) => R * 0.1761 * M.batt.k, steel = (R, fr) => US(S.layersR([{ m: 'batt', t: tOf(R), fr }]).r);
    const s = [steel(13, 'steel16'), steel(19, 'steel16'), steel(13, 'steel24'), steel(19, 'steel24')];
    check('batts between steel studs are worth what ASHRAE 90.1 lists, within 3%: R-13 is R-6.0 and R-19 is R-7.1 at 16 in apart, R-7.2 and R-8.6 at 24 in',
      near(s[0], 6.0, 0.03) && near(s[1], 7.1, 0.03) && near(s[2], 7.2, 0.03) && near(s[3], 8.6, 0.03), s.map((v) => 'R-' + v.toFixed(2)).join(', '));
    const one = S.layersR([{ m: 'brick', t: 0.2 }]), three = S.layersR([{ m: 'brick', t: 0.0921 }, { m: 'air', t: 0.0191 }, { m: 'block', t: 0.2032 }]);
    check('layers with no framing simply add up: a layer of brick is its thickness over its conductivity, to the last bit', one.r === 0.2 / S.MATERIALS.brick.k && one.cap === S.MATERIALS.brick.rho * S.MATERIALS.brick.cp * 0.2
      && near(three.r, 0.0921 / 0.72 + 0.17 + 0.2032 / 0.8, 1e-12), `brick, an air space and block: R ${three.r.toFixed(3)} m2K/W`);
    // two framed layers (a double-stud wall): four ways through
    const two = S.layersR([{ m: 'batt', t: 0.0889, fr: 'studs16' }, { m: 'batt', t: 0.0889, fr: 'studs24' }]), f = 0.0889 / M.batt.k, w = 0.0889 / WOOD;
    const hand2 = 1 / (0.75 * 0.78 / (LF + 2 * f) + 0.75 * 0.22 / (LF + f + w) + 0.25 * 0.78 / (LF + w + f) + 0.25 * 0.22 / (LF + 2 * w)) - LF;
    check('two framed layers: every way through them (batts or wood in each) counts by its share of the wall', near(two.r, hand2, 1e-12), `R ${two.r.toFixed(3)} m2K/W`);
    const plus = S.layersR([X6()[0], { m: 'xps', t: 0.0254 }].concat(X6().slice(1)));
    check('an inch of foam board outside the studs adds its own R-5 and a little more, since it covers the studs too', plus.r - got.r > 0.0254 / M.xps.k && plus.r - got.r < 1.25 * 0.0254 / M.xps.k,
      `R-${US(got.r).toFixed(1)} becomes R-${US(plus.r).toFixed(1)}: ${US(plus.r - got.r).toFixed(2)} more for a board of R-${US(0.0254 / M.xps.k).toFixed(2)}`);
    // what is kept of a list that is typed or read from a file
    const junk = S.cleanLayers([{ m: 'batt', t: 0.1, fr: 'studs16' }, { m: 'drywall', t: 0.0127, fr: 'studs16' }, { m: 'unobtainium', t: 0.1 }, null, { m: 'osb', t: 99 }, { m: 'osb', t: -1 }, { m: 'brick', t: 'thick' }, { m: 'batt', t: 0.1, fr: 'nails' }]);
    const many = S.cleanLayers(new Array(20).fill({ m: 'drywall', t: 0.0127 }));
    check('a list of layers is cleaned: what is not a material is dropped, a thickness is brought into range (or is the usual one), framing stays only with a filling, and there are eight layers at most',
      junk.length === 6 && junk[0].fr === 'studs16' && junk[1].fr === undefined && junk[2].t === S.LAYER_T[1] && junk[3].t === M.osb.t && junk[4].t === M.brick.t && junk[5].fr === undefined
      && many.length === S.LAYERS_MOST && S.cleanLayers([]) === null && S.cleanLayers('walls') === null && S.cleanLayers([{ m: 'nothing' }]) === null, JSON.stringify(junk));
    check('layers in words, in inches and in millimetres',
      S.layersText(X6(), true) === 'Vinyl or aluminium siding; Plywood, OSB or boards, 7/16 in; Batts: fiberglass or mineral wool, 5 1/2 in, between wood studs, 16 in (400 mm) apart; Drywall, 1/2 in'
      && S.layersText(X6(), false) === 'Vinyl or aluminium siding; Plywood, OSB or boards, 11 mm; Batts: fiberglass or mineral wool, 140 mm, between wood studs, 16 in (400 mm) apart; Drywall, 13 mm'
      && S.thinLen(0.2032, true) === '8 in' && S.thinLen(0.0921, true) === '3 5/8 in' && S.thinLen(0.001, true) === '1/16 in' && S.thinLen(0.006, false) === '6 mm', S.layersText(X6(), true));
  }

  // --- a wall by its layers ---
  {
    const s = S.newScene('plan'), w = S.addWall(s, 2, 2, 7, 2, 'stud2x4', 0.2, X6()), w2 = S.addWall(s, 2, 6, 7, 6, 'stud2x4', 0.2, 3.7);
    const both = S.normalize(Object.assign(JSON.parse(JSON.stringify(s)), { walls: [Object.assign({}, w, { r: 5 }), Object.assign({}, w2, { layers: [{ m: 'cheese' }] }), Object.assign({}, w2, { layers: 'yes', r: undefined })] }));
    check('a wall keeps its layers, and goes by them: its R-value and the heat it stores are theirs; a saved layout keeps them, a typed R-value beside them is dropped, and layers that are junk leave the wall as it was',
      w.layers.length === 4 && w.r === undefined && S.wallR(w) === S.layersR(X6()).r && S.wallCap(w) === S.layersR(X6()).cap && w2.r === 3.7 && w2.layers === undefined && S.wallCap(w2) === S.MATERIALS.stud2x4.cap
      && JSON.stringify(both.walls[0].layers) === JSON.stringify(X6()) && both.walls[0].r === undefined && both.walls[1].layers === undefined && both.walls[1].r === 3.7 && both.walls[2].layers === undefined && S.wallR(both.walls[2]) === 2.0,
      `R ${S.wallR(w).toFixed(3)} m2K/W, ${Math.round(S.wallCap(w) / 1000)} kJ/m2K`);
    check('a build-up is drawn as its outermost layer says: brick outside is a brick wall, siding a stud wall',
      S.layersLook([{ m: 'brick', t: 0.09 }, { m: 'air', t: 0.02 }].concat(X6().slice(1))) === 'brick' && S.layersLook(X6()) === 'insulated' && S.layersLook([{ m: 'osb', t: 0.01 }]) === 'insulated' && S.layersLook(S.layersFor('concrete', 0.2)) === 'concrete');
    // every wall of the two rooms built up this way
    const all = (sc) => { for (const x of sc.walls) x.layers = X6(); };
    const m = mk({}, all), base = mk({}), rep = Loads.report(m.scene, m.sim, { heat: WINTER }), rep0 = Loads.report(base.scene, base.sim, { heat: WINTER });
    const hand = (13.4 + 11.4) * 2.5 * dT / (film2 + r6);
    check('the loads report: the outside walls lose their area x the difference, over the R-value of their layers and two still-air films; nothing else changes',
      near(rep.heat.walls, hand, 0.005) && near(rep.heat.walls / rep0.heat.walls, (film2 + 2.0) / (film2 + r6), 1e-9) && rep.heat.ceiling === rep0.heat.ceiling && rep.heat.floor === rep0.heat.floor && rep.heat.leaks === rep0.heat.leaks,
      `${rep.heat.walls.toFixed(0)} W through the walls (by hand ${hand.toFixed(0)}; ${rep0.heat.walls.toFixed(0)} W as 2x4 walls from the list)`);
    // flat air: what a cell of the wall conducts and stores
    const wallCell = base.sim.cellAt(1.95, 2.75), drawn = 2 * S.rasterHalf(0.2, base.scene.dx);
    check('flat air: a cell of the wall conducts by the R-value of its layers and stores what they hold',
      base.sim.solid[wallCell] === 1 && near(m.sim.kCond[wallCell], drawn / r6, 1e-6) && near(m.sim.rhoCp[wallCell], S.layersR(X6()).cap / drawn, 1e-6) && near(base.sim.kCond[wallCell], drawn / 2.0, 1e-6),
      `${m.sim.kCond[wallCell].toFixed(4)} W/m.K (${base.sim.kCond[wallCell].toFixed(4)} as the wall from the list), ${Math.round(m.sim.rhoCp[wallCell] / 1000)} kJ/m3K`);
    // one layer of brick as thick as the wall is drawn: the brick wall of the list
    const brick = mk({}, (sc) => { for (const x of sc.walls) x.mat = 'brick'; }), lay = mk({}, (sc) => { for (const x of sc.walls) { x.mat = 'brick'; x.layers = [{ m: 'brick', t: x.t }]; } });
    let same = true;
    for (let c = 0; c < brick.sim.n && same; c++) same = brick.sim.kCond[c] === lay.sim.kCond[c] && brick.sim.rhoCp[c] === lay.sim.rhoCp[c] && brick.sim.tag[c] === lay.sim.tag[c] && brick.sim.absorb[c] === lay.sim.absorb[c];
    const rb = Loads.report(brick.scene, brick.sim, { heat: WINTER }), rl = Loads.report(lay.scene, lay.sim, { heat: WINTER });
    check('a wall of one layer of brick, as thick as it is drawn, is the brick wall of the list: every cell of the moving air the same to the last bit, and the report the same', same && rl.heat.total === rb.heat.total && rl.heat.walls === rb.heat.walls);
    // 3D air: each face of wall trades heat through half the wall and a still-air film
    const sumG = (set) => { const x = mk({}, set), air = S3.create3(x.scene, x.sim); let t = 0; for (let k = 0; k < air.wallN; k++) t += air.wallGa[k]; return t; };
    const G0 = sumG(), GL = sumG((sc, a) => { a[3].layers = X6(); }), GR = sumG((sc, a) => { a[3].r = r6; });
    check('3D air: the faces of a wall built up from layers trade heat as those of a wall with that R-value typed', GL < G0 && near(GL, GR, 1e-12), `${GL.toFixed(3)} W/K over all the faces (${G0.toFixed(3)} as drawn from the list)`);
    // in words
    const one = mk({}, (sc, a) => { a[3].layers = X6(); a[3].mat = 'insulated'; }), made = Report.constructions(one.scene, one.sim, {}, true), row = made.walls.find((x) => x.layers), rest = made.walls.find((x) => !x.layers);
    check('the report to print lists the wall of layers as a kind of its own, with its layers in words, its R-value, its length and its outside area',
      made.walls.length === 2 && /^Layers, from the outside in: Vinyl or aluminium siding; .*5 1\/2 in, between wood studs, 16 in \(400 mm\) apart; Drywall, 1\/2 in$/.test(row.what) && near(row.rsi, r6, 1e-12) && !row.typed && near(row.length, 4, 1e-9) && near(row.outside, 3.8 * 2.5, 0.02) && near(rest.length, 30, 1e-9),
      row.what);
    const lines = (x, y) => Cmp.differences(x.scene, y.scene).map((l) => l.text), thicker = mk({}, (sc, a) => { a[3].layers = X6(); a[3].layers[2].t = 0.184; a[3].mat = 'insulated'; });
    const d1 = lines(base, one), d2 = lines(one, thicker), d3 = lines(one, base);
    check('what is different between two versions says a wall is built up another way and what it went from and to; the same layers say nothing',
      d1.length === 1 && d1[0] === `1 wall, built up another way: R 2.00 m²K/W → layers of R ${r6.toFixed(2)} m²K/W` && d2.length === 1 && /^1 wall, built up another way: layers of R 2\.\d\d m²K\/W → layers of R 3\.\d\d m²K\/W$/.test(d2[0])
      && d3.length === 1 && /layers of R .* → R 2\.00 m²K\/W$/.test(d3[0]) && lines(one, one).length === 0, d1.concat(d2).join(' | '));
  }

  // --- a ceiling by its layers ---
  {
    const LAY = () => [{ m: 'batt', t: 0.1397, fr: 'joists24' }, { m: 'drywall', t: 0.0127 }], d = 0.0127 / M.drywall.k;
    const rc = 1 / (0.93 / (LF + d + fill6) + 0.07 / (LF + d + wood6)) - LF;
    const m = mk({ ceiling: 'layers', ceilingLayers: LAY() }), rep = Loads.report(m.scene, m.sim, { heat: WINTER }), usual = mk({ ceiling: 'layers' }), junk = mk({ ceiling: 'layers', ceilingLayers: [{ m: 'cheese' }] });
    check('the building\'s ceiling by its layers: joists take a smaller share of it than studs do of a wall; the report loses its area x the difference, over that R-value and two still-air films',
      near(S.ceilingRsi(m.scene.env), rc, 1e-12) && near(rep.rooms[0].heat.ceiling, areaA * dT * Uc(rc), 0.002) && near(rep.rooms[1].heat.ceiling, areaB * dT * Uc(rc), 0.002),
      `R ${rc.toFixed(3)} m2K/W (R-${US(rc).toFixed(1)}); room A's ceiling ${rep.rooms[0].heat.ceiling.toFixed(1)} W (by hand ${(areaA * dT * Uc(rc)).toFixed(1)})`);
    const r38 = S.layersR(S.ceilingLayersFor('r38')).r;
    check('with no layers yet, or junk for layers, it is the usual build-up of an R-38 ceiling, which comes to what the list has within 3%; a ceiling of another kind keeps no layers',
      JSON.stringify(usual.scene.env.ceilingLayers) === JSON.stringify(S.ceilingLayersFor('r38')) && JSON.stringify(junk.scene.env.ceilingLayers) === JSON.stringify(S.ceilingLayersFor('r38')) && near(r38, S.CEILINGS.r38.rsi, 0.03)
      && near(S.layersR(S.ceilingLayersFor('r19')).r, S.CEILINGS.r19.rsi, 0.03) && mk({ ceiling: 'r19', ceilingLayers: LAY() }).scene.env.ceilingLayers === undefined,
      `R-${US(r38).toFixed(1)} against the list's R-${US(S.CEILINGS.r38.rsi).toFixed(1)}`);
    // a room's own
    const own = mk({}, null, (scene, sim) => { S.nameRoom(scene, sim, 0, 'Shop'); S.setRoomShell(scene, sim, 0, { ceiling: 'layers', ceilingLayers: LAY() }); }), sh = S.roomShells(own.scene, own.sim);
    const again = S.normalize(JSON.parse(JSON.stringify(own.scene))), side = S.normalize(Object.assign(JSON.parse(JSON.stringify(own.scene)), { mode: 'section' }));
    const cA = own.sim.cellAt(4.5, 4), cB = own.sim.cellAt(9, 4);
    check('a room\'s own ceiling by its layers is kept on its tag; the other room has the building\'s; a saved layout keeps it and a side view has none; flat air passes heat up through each by its own',
      near(sh.ceil[0], rc, 1e-12) && sh.ceil[1] === S.CEILINGS.r19.rsi && sh.ownCeil === 1 && JSON.stringify(again.roomTags[0].ceilingLayers) === JSON.stringify(LAY()) && again.roomTags[0].ceiling === 'layers' && !side.roomTags.some((t) => t.ceiling)
      && near(own.sim.topH[cA] * own.sim.depth, Uc(rc), 1e-5) && near(own.sim.topH[cB] * own.sim.depth, Uc(3.3), 1e-5), JSON.stringify(again.roomTags[0]));
    S.setRoomShell(own.scene, own.sim, 0, { ceiling: 'r38' });
    check('given a ceiling from the list again, the room keeps no layers', own.scene.roomTags[0].ceiling === 'r38' && own.scene.roomTags[0].ceilingLayers === undefined);
    const facts = (x, us) => Report.constructions(x.scene, x.sim, {}, us).facts, get = (f, k) => (f.find((x) => x[0] === k) || [])[1];
    const lines = (x, y) => Cmp.differences(x.scene, y.scene).map((l) => l.text), base = mk({}), more = mk({ ceiling: 'layers', ceilingLayers: [{ m: 'cellulose', t: 0.3 }].concat(LAY()) });
    const d1 = lines(base, m), d2 = lines(m, more);
    check('in words: the report to print says what the ceiling\'s layers come to and what they are; two versions say what the ceiling went from and to, also when only its layers changed',
      get(facts(m, true), 'Ceiling') === 'R-' + Math.round(US(rc)) + ', from its layers: Batts: fiberglass or mineral wool, 5 1/2 in, between wood joists or trusses, 24 in (600 mm) apart; Drywall, 1/2 in'
      && d1.length === 1 && d1[0] === `Ceiling: R-19 insulation → R ${rc.toFixed(2)} m²K/W, from its layers: Batts: fiberglass or mineral wool, 140 mm, between wood joists or trusses, 24 in (600 mm) apart; Drywall, 13 mm`
      && d2.length === 1 && /^Ceiling: R 3\.\d\d m²K\/W, from its layers: Batts.* → R 1\d\.\d\d m²K\/W, from its layers: Blown cellulose/.test(d2[0]) && lines(m, m).length === 0, get(facts(m, true), 'Ceiling'));
  }

  // --- a floor by its R-value ---
  {
    const CR = S.FLOORS.crawl, u0 = 1 / (CR.rsi + film2), shareOf = (r, b) => 1 - (1 - b.share) * Math.sqrt((1 / (r + film2)) / (1 / (b.rsi + film2)));
    const f19 = S.floorOf({ floor: 'crawl', floorR: 3.3 }), f19b = S.floorOf({ floor: 'crawl19', floorR: 3.3 }), f30 = S.floorOf({ floor: 'crawl', floorR: 5.3 }), bs = S.floorOf({ floor: 'basement', floorR: 3.3 });
    check('a floor over a crawl space by its R-value: the space under a better floor sits nearer to outdoors, by the square root of what the floor passes; R-19 typed loses what the list\'s R-19 floor does, within 0.5%',
      near(f19.share, shareOf(3.3, CR), 1e-12) && f19.rsi === 3.3 && f19.air === CR.air && f19.typed && near(S.floorU(f19), S.floorU(S.FLOORS.crawl19), 0.005) && f19b.share === f19.share && f19b.rsi === 3.3
      && near(f30.share, shareOf(5.3, CR), 1e-12) && f30.share > f19.share && S.floorU(f30) < S.floorU(f19) && near(bs.share, shareOf(3.3, S.FLOORS.basement), 1e-12) && u0 > 0,
      `R-19 typed: ${(S.floorU(f19) * 1000).toFixed(1)} mW/m2K to outdoors, the space under it ${(f19.share * 100).toFixed(1)}% of the way there (the list's: ${(S.floorU(S.FLOORS.crawl19) * 1000).toFixed(1)}, 90%); R-30: ${(S.floorU(f30) * 1000).toFixed(1)}`);
    check('the same floor is the same thing every time it is asked for; with nothing typed it is the list\'s; a slab or a heated room below takes no R-value',
      S.floorOf({ floor: 'crawl', floorR: 3.3 }) === f19 && f19 !== f30 && S.floorOf({ floor: 'crawl' }) === CR && S.floorOf({ floor: 'crawl', floorR: 'thick' }) === CR && S.floorOf({ floor: 'slab', floorR: 3.3 }) === S.FLOORS.slab
      && S.floorOf({ floor: 'none', floorR: 3.3 }) === S.FLOORS.none && S.floorOf({}) === S.FLOORS.none && S.floorOf({ floor: 'crawl', floorR: 99 }).rsi === S.TYPED.floorR[1]);
    // the building's floor at R-30 (5.3 m2.K/W), in the report
    const m = mk({ floorR: 5.3 }), base = mk({}), rep = Loads.report(m.scene, m.sim, { heat: WINTER }), rep0 = Loads.report(base.scene, base.sim, { heat: WINTER });
    const sh30 = shareOf(5.3, CR), handFloor = (areaA + areaB) * dT * sh30 / (5.3 + film2), via = (sh) => 1 - CR.air * (1 - sh);
    check('the loads report: the floor loses its area x the difference x that share, over the typed R-value and two still-air films; the leak air that comes up through the floor is colder with the space under it',
      near(rep.heat.floor, handFloor, 0.002) && rep.heat.floor < 0.2 * rep0.heat.floor && near(rep.heat.leaks / rep0.heat.leaks, via(sh30) / via(CR.share), 1e-9) && rep.heat.walls === rep0.heat.walls && rep.heat.ceiling === rep0.heat.ceiling,
      `${rep.heat.floor.toFixed(0)} W down through the floor (by hand ${handFloor.toFixed(0)}; ${rep0.heat.floor.toFixed(0)} W not insulated); the leaks ${rep.heat.leaks.toFixed(0)} W (${rep0.heat.leaks.toFixed(0)})`);
    const slab = S.normalize(Object.assign(JSON.parse(JSON.stringify(m.scene)), { env: Object.assign({}, m.scene.env, { floor: 'slab' }) }));
    check('a saved layout keeps the typed R-value with a crawl space, and drops it with a slab', S.normalize(JSON.parse(JSON.stringify(m.scene))).env.floorR === 5.3 && slab.env.floorR === undefined && m.scene.env.floorR === 5.3);
    // a room's own: room B over an unheated basement with an R-19 floor
    const own = mk({}, null, (scene, sim) => { S.nameRoom(scene, sim, 1, 'Office'); S.setRoomShell(scene, sim, 1, { floor: 'basement', floorR: 3.3 }); }), sh = S.roomShells(own.scene, own.sim), sim = own.sim, cell = sim.dx * sim.dx * sim.depth;
    let downB = 0; for (const c of sim.rooms[1]) downB += sim.botH[c] * cell;
    const ro = Loads.report(own.scene, own.sim, { heat: WINTER }), again = S.normalize(JSON.parse(JSON.stringify(own.scene)));
    check('a room\'s own floor by its R-value is kept on its tag; the other room has the building\'s; the report and the flat air take the room\'s floor by it; a saved layout keeps it',
      sh.floor[1] === bs && sh.floor[0] === CR && sh.ownFloor === 1 && own.scene.roomTags[0].floorR === 3.3 && near(ro.rooms[1].heat.floor, areaB * dT * S.floorU(bs), 0.002) && near(downB, S.floorU(bs) * areaB, 0.01)
      && ro.rooms[0].heat.floor === rep0.rooms[0].heat.floor && again.roomTags[0].floorR === 3.3 && again.roomTags[0].floor === 'basement',
      `room B's floor ${ro.rooms[1].heat.floor.toFixed(1)} W (by hand ${(areaB * dT * S.floorU(bs)).toFixed(1)}); the flat air passes ${downB.toFixed(2)} W/K down (${(S.floorU(bs) * areaB).toFixed(2)})`);
    S.setRoomShell(own.scene, own.sim, 1, { floor: 'slab', floorR: 3.3 });
    const facts = (x, us) => Report.constructions(x.scene, x.sim, {}, us).facts, get = (f, k) => (f.find((x) => x[0] === k) || [])[1], lines = (x, y) => Cmp.differences(x.scene, y.scene).map((l) => l.text);
    const d1 = lines(base, m), d2 = lines(m, mk({ floorR: 3.3 }));
    check('given a slab the room keeps no R-value; in words: the report to print and two versions say the floor\'s typed R-value',
      own.scene.roomTags[0].floor === 'slab' && own.scene.roomTags[0].floorR === undefined && get(facts(m, true), 'Under the floor') === 'Crawl space, floor of R-30 (typed), over dry or covered ground'
      && d1.length === 1 && d1[0] === 'Under the floor: Crawl space, floor not insulated → Crawl space, floor of R 5.30 m²K/W (typed)' && d2.length === 1 && d2[0] === 'Under the floor: Crawl space, floor of R 5.30 m²K/W (typed) → Crawl space, floor of R 3.30 m²K/W (typed)' && lines(m, m).length === 0,
      get(facts(m, true), 'Under the floor') + ' | ' + d1.concat(d2).join(' | '));
  }

  // --- a door by its kind ---
  {
    const door0 = (sc) => sc.openings.find((o) => o.kind === 'door'), as = (kind, dock) => (sc, a, b) => { openings(sc, a, b); const o = door0(sc); if (dock) o.dock = true; if (kind) o.door = kind; };
    const D = S.DOORS, Ud = (c) => 1 / (film2 + 1 / c);
    const kept = (kind, dock) => { const o = door0(mk({}, as(kind, dock)).scene); return [o.door, !!o.dock]; };
    const s = S.newScene('plan'), w = S.addWall(s, 2, 2, 7, 2, 'stud2x4', 0.2), copy = S.addOpening(s, w, 2.5, 0.9, 'door', false, 'double', { door: 'steel' }), copy2 = S.addOpening(s, w, 4, 0.9, 'door', false, 'double', { door: 'overBare', dock: true }), copy3 = S.addOpening(s, w, 1, 0.9, 'door', false, 'double', { door: 'overBare' });
    check('a door goes by its kind: without one a hinged door is solid wood and a dock door insulated sections, as before; the kinds of the two sorts do not mix; a saved layout keeps a kind that fits and drops one that does not',
      S.doorOf({}) === D.wood && S.doorOf({ dock: true }) === D.over && S.doorOf({ door: 'steel' }) === D.steel && S.doorOf({ door: 'steel', dock: true }) === D.over && S.doorOf({ door: 'overBare' }) === D.wood && S.doorOf({ door: 'overBare', dock: true }) === D.overBare
      && S.doorOf({ door: 'toString' }) === D.wood && D.wood.c === S.DOOR.c && D.over.c === S.DOCK.c
      && kept('steel')[0] === 'steel' && kept('steel', true)[0] === undefined && kept('steel', true)[1] === true && kept('overBare')[0] === undefined && kept('overGlass', true)[0] === 'overGlass' && kept('revolving')[0] === undefined
      && copy.door === 'steel' && copy2.door === 'overBare' && copy2.dock === true && copy3.door === undefined);
    // the report: a 0.9 m by 2.03 m door in room B's east wall
    const rep = (kind, dock, design) => { const m = mk({}, as(kind, dock)); return Loads.report(m.scene, m.sim, design || { heat: WINTER }); };
    const wood = rep(), steel = rep('steel'), glassD = rep('glass'), bare = rep('overBare', true), dockH = Math.min(S.DOCK.z1, 2.5 - 0.15);
    check('the loads report: a shut door loses its area x the difference, over what its kind passes and two still-air films',
      near(wood.rooms[1].heat.doors, Udoor * door * dT, 0.002) && near(steel.rooms[1].heat.doors, Ud(D.steel.c) * door * dT, 0.002) && near(glassD.rooms[1].heat.doors, Ud(D.glass.c) * door * dT, 0.002)
      && near(bare.rooms[1].heat.doors, Ud(D.overBare.c) * 0.9 * dockH * dT, 0.002) && steel.rooms[1].heat.walls === wood.rooms[1].heat.walls && steel.rooms[1].heat.windows === wood.rooms[1].heat.windows,
      `solid wood ${wood.rooms[1].heat.doors.toFixed(1)} W, insulated steel ${steel.rooms[1].heat.doors.toFixed(1)} W (by hand ${(Ud(D.steel.c) * door * dT).toFixed(1)}), glass ${glassD.rooms[1].heat.doors.toFixed(1)} W, a bare steel dock door ${bare.rooms[1].heat.doors.toFixed(1)} W`);
    // summer, the sun in the east
    const SUMMER = { tout: 35, tin: 24, rhOut: 50, rhIn: 50, wind: 0, sun: 800, sunFrom: 'E', sunHeight: 30 }, I = 800 * Math.cos(Math.PI / 6);
    const cw = rep(null, false, { cool: SUMMER }).rooms[1].cool, cg = rep('glass', false, { cool: SUMMER }).rooms[1].cool, cl = rep('glassLowe', false, { cool: SUMMER }).rooms[1].cool;
    check('a glass door lets the sun in as a window does: its share of the sun on it; a wood door passes on only what its sun-warmed face does not lose to the outdoor air',
      cw.sunGlass === 0 && near(cg.sunGlass, D.glass.sun * door * I, 0.002) && near(cl.sunGlass, D.glassLowe.sun * door * I, 0.002) && near(cw.sunWalls - cg.sunWalls, Udoor * door * 0.6 * I / FILM_STILL, 0.002),
      `${cg.sunGlass.toFixed(0)} W of sun through the glass door (by hand ${(D.glass.sun * door * I).toFixed(0)}), ${cl.sunGlass.toFixed(0)} W with low-e glass; the wood door passes on ${(cw.sunWalls - cg.sunWalls).toFixed(1)} W`);
    // the year's sums go by the same shell
    {
      const m = mk({ mass: 'medium' }, as('glass')), r = Loads.report(m.scene, m.sim, {}), sh = Loads.shell(m.scene, m.sim, {}), Dn = r.design;
      const dTh = Dn.heat.tin - Dn.heat.tout, dTc = Dn.cool.tout - Dn.cool.tin, Lh = Loads.shellLoss(sh, dTh, Dn.heat.wind), Lc = Loads.shellLoss(sh, dTc, Dn.cool.wind), sun = Loads.shellSun(sh, Dn.cool.sun, S.COMPASS[Dn.cool.sunFrom], Dn.cool.sunHeight, 0, Dn.cool.wind);
      check('the shell the year\'s sums use has the door by its kind, and a glass door as glass: it gives the report\'s own winter loss and summer gain',
        near(Lh.total * dTh, r.heat.total, 1e-9) && near(Lc.total * dTc + sun + sh.people + sh.equipment, r.cool.total, 1e-9) && sh.faces.some((f) => f.glass === D.glass.sun && near(f.area, door, 0.002) && f.takes === 0));
    }
    // the moving air
    const mw = mk({}, as()), ms = mk({}, as('steel')), mg = mk({}, as('glass')), doorCell = mw.sim.cellAt(10.95, 4.0), other = mw.sim.cellAt(4.05, 1.95);
    check('flat air: a shut door conducts and stores by its kind, and a glass door lets the sun by',
      mw.sim.solid[doorCell] === 1 && S.TAGS[mw.sim.tag[doorCell]] === 'Door' && near(ms.sim.kCond[doorCell] / mw.sim.kCond[doorCell], D.steel.c / D.wood.c, 1e-6) && near(ms.sim.rhoCp[doorCell], D.steel.rhoCp, 1e-6)
      && mw.sim.trans[doorCell] === 0 && ms.sim.trans[doorCell] === 0 && near(mg.sim.trans[doorCell], D.glass.sun, 1e-6) && ms.sim.kCond[other] === mw.sim.kCond[other],
      `insulated steel conducts ${(ms.sim.kCond[doorCell] / mw.sim.kCond[doorCell]).toFixed(3)} of what solid wood does; the glass door lets by ${mg.sim.trans[doorCell].toFixed(2)} of the sun`);
    const air = (set) => { const x = mk({}, set); return S3.create3(x.scene, x.sim); }, sumG = (a3) => { let t = 0; for (let k = 0; k < a3.wallN; k++) t += a3.wallGa[k]; return t; };
    const aw = air(as()), a1 = air(as('steel')), a2 = air(as('glassLowe')), ag = air(as('glass')), g = (r) => 1 / (r / 2 + 1 / FILM_STILL);
    const hand = (g(1 / D.wood.c) - g(1 / D.steel.c)) / (g(1 / D.wood.c) - g(1 / D.glassLowe.c));
    const sunny = (a3) => a3.sunWin.filter((q) => q.trans === D.glass.sun).length;
    check('3D air: the faces of a shut door trade heat by its kind, and the sun comes in through the faces of a glass door and not of a wood one',
      near((sumG(aw) - sumG(a1)) / (sumG(aw) - sumG(a2)), hand, 1e-3) && sunny(aw) === 0 && sunny(ag) > 0 && ag.sunWin.length === aw.sunWin.length + sunny(ag),
      `insulated steel against low-e glass: ${((sumG(aw) - sumG(a1)) / (sumG(aw) - sumG(a2))).toFixed(4)} of the saving (by hand ${hand.toFixed(4)}); ${sunny(ag)} faces of glass door let the sun in`);
    // in words
    const made = (kind, dock, us) => { const m = mk({}, as(kind, dock)); return Report.constructions(m.scene, m.sim, {}, us).openings.find((o) => o.kind === 'door'); };
    const hi = FILM_STILL, ho = FILM_STILL + FILM_PER_SPEED * Loads.cleanDesign({}).heat.wind, Uw = (c) => 1 / (1 / hi + 1 / c + 1 / ho);
    const p0 = made(), p1 = made('steel'), p2 = made('glass'), p3 = made('overBare', true);
    const lines = (x, y) => Cmp.differences(x.scene, y.scene).map((l) => l.text), d1 = lines(mw, ms), d2 = lines(mk({}, as(null, true)), mk({}, as('overBare', true))), d3 = lines(mw, mk({}, as(null, true)));
    check('in words: the report to print says the kind of a door that was chosen, with its U-factor and the sun a glass door lets in; two versions say what a door went from and to',
      p0.what === 'Door' && p0.shgc === null && near(p0.u, Uw(D.wood.c), 1e-9) && p1.what === 'Door, insulated steel or fiberglass' && near(p1.u, Uw(D.steel.c), 1e-9) && p2.what === 'Door, glass, double pane' && p2.shgc === D.glass.sun
      && p3.what === 'Dock door, bare steel, not insulated' && d1.length === 1 && d1[0] === '1 door: solid wood → insulated steel or fiberglass' && d2.length === 1 && d2[0] === '1 dock door: insulated sections → bare steel, not insulated'
      && d3.length === 1 && d3[0] === '1 opening changed to another kind' && lines(ms, ms).length === 0, [p1.what, p3.what].concat(d1, d2).join(' | '));
  }
}
console.log('L23. more than one storey');
{
  const Report = require(path.join(__dirname, '..', 'js', 'report.js')), Cmp = require(path.join(__dirname, '..', 'js', 'compare.js')), S3 = require(path.join(__dirname, '..', 'js', 'scene3.js')), Sizing = require(path.join(__dirname, '..', 'js', 'sizing.js'));
  // The two rooms of these checks (room A 4.8 by 3.8 m inside with 13.4 m of outside wall, room B 3.8 by 3.8 m with
  // 11.4 m, 2.5 m high, over a crawl space, R-19 over the ceiling, leaky), and a second storey over room A alone: one
  // room C, 4.8 by 3.8 m inside, with outdoors on all four sides (17.2 m of outside wall). Room B is a wing of one
  // storey. `upper` draws something else upstairs instead. The scene comes back showing the upper storey.
  const two = (env, more, upper) => {
    const scene = build(env || {}, more === undefined ? openings : more);
    S.addStorey(scene, upper ? [] : scene.walls.slice(0, 4));
    if (upper) upper(scene);
    return scene;
  };
  const at = (scene, k) => { S.showStorey(scene, k); return S.createSim(scene); };
  const Uc = (r) => 1 / (r + film2), uCrawl = 0.75 / (0.35 + film2), uOver = 1 / (3.3 + film2);
  const ela = (v) => 12 * v / 3600 * Math.pow(4 / 50, 0.65) / Math.sqrt(2 * 4 / AIR.rho) * 1e4;      // cm2, for 12 air changes at 50 Pa
  const sum = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; };

  // --- the layout itself
  {
    const one = build({}, openings), before = JSON.stringify(one), scene = two();
    const plans = scene.storeys.map((p) => (p.walls ? p.walls.length : 'shown'));
    check('a storey added on top: two plans on one grid, the new one shown, begun with the walls it was given; the plan below is kept as it was',
      S.storeyCount(one) === 1 && !('storeys' in one) && S.storeyCount(scene) === 2 && S.storeyNow(scene) === 1 && scene.walls.length === 4 && scene.openings.length === 0 && plans.join() === '8,shown'
      && JSON.stringify(scene.storeys[0].walls) === JSON.stringify(one.walls) && scene.storeys[0].openings.length === 3 && scene.depth === 2.5 && S.storeyName(scene, 0) === 'First floor' && S.storeyName(scene, 1) === 'Second floor',
      `${plans.join(' | ')}; ${S.storeyName(scene, 0)}, ${S.storeyName(scene, 1)}`);
    const shown1 = JSON.stringify(scene);
    S.showStorey(scene, 0);
    const lower = JSON.stringify({ walls: scene.walls, openings: scene.openings, depth: scene.depth });
    S.showStorey(scene, 1);
    check('showing the lower storey and the upper one again leaves the layout as it was, to the letter', JSON.stringify(scene) === shown1 && lower === JSON.stringify({ walls: one.walls, openings: one.openings, depth: one.depth }), shown1.length + ' characters');
    const back = S.normalize(JSON.parse(shown1)), again = S.normalize(JSON.parse(JSON.stringify(back)));
    check('a saved layout keeps its storeys, and reading it twice changes nothing', S.storeyCount(back) === 2 && S.storeyNow(back) === 1 && back.walls.length === 4 && back.storeys[0].walls.length === 8 && back.storeys[0].openings.length === 3 && JSON.stringify(back) === JSON.stringify(again),
      `${S.storeyCount(back)} storeys, ${back.storeys[0].walls.length} + ${back.walls.length} walls`);
    check('the floor of the second storey is one ceiling height and one foot of floor above the first', near(S.storeyBase(scene, 1), 2.5 + 0.3048, 1e-12) && S.storeyBase(scene, 0) === 0 && S.FLOOR_T === 0.3048, S.storeyBase(scene, 1).toFixed(4) + ' m');
    // the other grid and another field move every storey
    const ft = JSON.parse(shown1); S.convertGrid(ft, 'ft');
    const k = 0.1016 / 0.1;
    check('switching to feet moves every storey cell for cell', near(ft.walls[0].x2 - ft.walls[0].x1, 5 * k, 1e-9) && near(ft.storeys[0].walls[4].x2 - ft.storeys[0].walls[4].x1, 4 * k, 1e-9) && near(ft.storeys[0].openings[0].w, 1.2 * k, 1e-9) && near(ft.depth, 2.4384, 1e-9) && near(ft.storeys[0].depth, 2.4384, 1e-9),
      `a wall of 5 m is ${(ft.walls[0].x2 - ft.walls[0].x1).toFixed(3)} m; ceilings ${ft.depth.toFixed(4)} and ${ft.storeys[0].depth.toFixed(4)} m`);
    const big = JSON.parse(shown1), x0 = big.walls[0].x1, x0b = big.storeys[0].walls[0].x1;
    S.setField(big, 'large');
    check('the large field moves every storey by the same amount', big.walls[0].x1 - x0 > 1 && near(big.walls[0].x1 - x0, big.storeys[0].walls[0].x1 - x0b, 1e-12), `by ${(big.walls[0].x1 - x0).toFixed(2)} m`);
    const gone = JSON.parse(shown1); S.removeStorey(gone, 1);
    check('taking the upper storey away leaves the building of one storey that it was', JSON.stringify(gone) === before && S.storeyCount(gone) === 1, 'no list of storeys is left');
    const tall = build({}, openings); let n = 1; while (S.addStorey(tall, tall.walls.slice(0, 4))) n++;
    check('a building has eight storeys at most', n === 8 && S.storeyCount(tall) === 8 && S.STOREYS_MOST === 8 && near(S.storeyBase(tall, 7), 7 * 2.8048, 1e-12), `${n} storeys, the top floor ${S.storeyBase(tall, 7).toFixed(2)} m up`);
    S.nameStorey(scene, 1, '  Bedrooms  ');
    check('a storey can be named', S.storeyName(scene, 1) === 'Bedrooms' && S.storeyName(scene, 0) === 'First floor' && S.storeyName(S.normalize(JSON.parse(JSON.stringify(scene))), 1) === 'Bedrooms', S.storeyName(scene, 1));
  }

  // --- the leaks by the number of storeys
  {
    const f = (n) => S.leakFlow(100, 25, 4, n), by = (cs, cw) => 100 * Math.sqrt(cs * 25 + cw * 16) / 1000;
    check('the leak model\'s figures for one, two and three storeys, and on by the height beyond',
      S.leakFlow(100, 25, 4) === by(0.000145, 0.000174) && f(1) === by(0.000145, 0.000174) && f(2) === by(0.000290, 0.000231) && f(3) === by(0.000435, 0.000271) && near(f(5), by(5 * 0.000145, 0.000174 * Math.pow(5, 0.4)), 1e-12) && f(2) > f(1) && f(3) > f(2) && f(5) > f(3)
      && near(Math.pow(2, 0.4) * 0.000174, 0.000231, 0.01) && near(Math.pow(3, 0.4) * 0.000174, 0.000271, 0.01),
      `100 cm2, 25 K, 4 m/s: ${[1, 2, 3, 5].map((n) => (f(n) * 1000).toFixed(1)).join(', ')} L/s`);
  }

  // --- the loads report: a storey over room A, room B a wing of one storey
  {
    const scene = two(), sim = S.createSim(scene), rep = Loads.report(scene, sim, { heat: WINTER }), R = rep.rooms;
    const A = R[0], B = R[1], C = R[2];
    check('the rooms of both storeys are in the report, from the bottom up, each with its storey', R.length === 3 && A.storey === 0 && B.storey === 0 && C.storey === 1 && C.index === 0 && C.storeyName === 'Second floor' && C.label === 'Room 1 (Second floor)' && A.label === 'Room 1 (First floor)'
      && near(C.area, areaA, 1e-9) && near(rep.area, 2 * areaA + areaB, 1e-9) && rep.storeys.length === 2 && near(rep.storeys[1].area, areaA, 1e-9) && near(rep.storeys[0].heat + rep.storeys[1].heat, rep.heat.total, 1e-12),
      R.map((r) => r.label).join(', '));
    check('a ceiling under the storey above loses nothing; the wing\'s ceiling and the top storey\'s lose as before', A.heat.ceiling === 0 && A.ceilArea === 0 && near(B.heat.ceiling, Uc(3.3) * areaB * dT, 1e-9) && near(C.heat.ceiling, Uc(3.3) * areaA * dT, 1e-9) && near(B.ceilArea, areaB, 1e-9),
      `A ${A.heat.ceiling.toFixed(0)} W, B ${B.heat.ceiling.toFixed(1)} W (by hand ${(Uc(3.3) * areaB * dT).toFixed(1)}), C ${C.heat.ceiling.toFixed(1)} W (by hand ${(Uc(3.3) * areaA * dT).toFixed(1)})`);
    check('a floor over the storey below loses nothing; the lowest storey\'s floors lose to the crawl space as before', C.heat.floor === 0 && C.floorArea === 0 && near(A.heat.floor, uCrawl * areaA * dT, 1e-9) && near(B.heat.floor, uCrawl * areaB * dT, 1e-9),
      `C ${C.heat.floor.toFixed(0)} W, A ${A.heat.floor.toFixed(1)} W (by hand ${(uCrawl * areaA * dT).toFixed(1)})`);
    check('the upper room has outdoors on all four sides: 17.2 m of wall, 2.5 m high', near(C.outside, 17.2, 0.01) && near(C.heat.walls, Uwall * 17.2 * 2.5 * dT, 0.01) && C.heat.windows === 0 && near(A.heat.walls, Uwall * (13.4 * 2.5 - 2 * glass) * dT, 0.01),
      `${C.outside.toFixed(2)} m; ${C.heat.walls.toFixed(0)} W (by hand ${(Uwall * 17.2 * 2.5 * dT).toFixed(0)})`);
    // the leaks: each storey's cracks by its own volume, the two-storey figure, the lowest storey's air partly up through the floor
    const q0 = ela(2.5 * (areaA + areaB)) * Math.sqrt(0.000290 * dT) / 1000, q1 = ela(2.5 * areaA) * Math.sqrt(0.000290 * dT) / 1000, via = 1 - 0.5 * (1 - 0.75);
    check('the leaks go by the two-storey figure, each storey\'s cracks by its own volume, and only the lowest storey\'s air comes up through the floor',
      near(A.heat.leakFlow + B.heat.leakFlow, q0, 1e-9) && near(C.heat.leakFlow, q1, 1e-9) && near(A.heat.leakFlow / B.heat.leakFlow, 13.4 / 11.4, 0.01) && near(A.heat.leaks + B.heat.leaks, AIR.rhoCp * q0 * dT * via, 1e-9) && near(C.heat.leaks, AIR.rhoCp * q1 * dT, 1e-9),
      `first floor ${(q0 * 1000).toFixed(2)} L/s, second ${(q1 * 1000).toFixed(2)} L/s; with one storey the same cracks would pass ${(q1 * 1000 / Math.SQRT2).toFixed(2)}`);
    // the same building seen from the other storey gives the same report
    const simL = at(scene, 0), repL = Loads.report(scene, simL, { heat: WINTER });
    check('the report is the same whichever storey is shown', near(repL.heat.total, rep.heat.total, 1e-12) && repL.rooms.every((r, i) => near(r.heat.total, R[i].heat.total, 1e-12) && r.storey === R[i].storey) && near(repL.cool.total, rep.cool.total, 1e-12),
      `${rep.heat.total.toFixed(1)} W and ${repL.heat.total.toFixed(1)} W`);
    // the year's shell
    for (const wind of [0, 5]) {
      const d = { heat: { tout: -8.333, tin: 21.111, wind } }, r2 = Loads.report(scene, simL, d), sh = Loads.shell(scene, simL, d), L = Loads.shellLoss(sh, dT, wind);
      const left = r2.heat.total;
      check(`the year's shell gives the report's winter loss at a wind of ${wind} m/s`, near(L.total * dT, left, 1e-9) && sh.storeys === 2 && sh.levels.length === 2 && near(L.leakFlow, r2.heat.leakFlow, 1e-9),
        `${(L.total * dT).toFixed(1)} W and ${left.toFixed(1)} W`);
    }
    const sh = Loads.shell(scene, simL, { heat: WINTER });
    check('it holds the air of both storeys', near(sh.volume, 2.5 * (2 * areaA + areaB), 1e-9) && near(sh.store, AIR.rhoCp * sh.volume, 1e-9) && sh.rooms === 3, `${sh.volume.toFixed(1)} m3`);
    // (with stores: both storeys' stores are in it)
    const heavy = two({ mass: 'medium' }), simH = S.createSim(heavy), shH = Loads.shell(heavy, simH, { heat: WINTER }), oneH = build({ mass: 'medium' }, openings), sh1 = Loads.shell(oneH, S.createSim(oneH), { heat: WINTER });
    check('and what both storeys hold in their floors, ceilings and furnishings', shH.store > sh1.store * 1.5 && shH.store < sh1.store * 2 && sh1.store > 3 * AIR.rhoCp * sh1.volume,
      `${(shH.store / 1e6).toFixed(2)} MJ/K against ${(sh1.store / 1e6).toFixed(2)} for the lower storey alone`);
  }

  // --- the moving air of each storey: what stands over and under it
  {
    const scene = two({}, null), up = S.createSim(scene), cell = 0.1 * 0.1 * 2.5;
    const topUA = (sim) => { let s = 0; for (const c of sim.topCells) s += sim.topH[c]; return s * cell; }, botUA = (sim) => { let s = 0; for (const c of sim.botCells) s += sim.botH[c]; return s * cell; };
    check('the upper storey shown: it is storey 2 of 2, the storey below is under all of it, its ceiling loses to outdoors and its floor loses nothing',
      up.storeys === 2 && up.storey === 1 && up.over === null && up.rooms.length === 1 && up.rooms[0].every((c) => up.under[c] === 1) && near(topUA(up), Uc(3.3) * areaA, 1e-6) && up.botCells.length === 0 && sum(up.botH) === 0 && up.leakAir === null,
      `ceiling ${topUA(up).toFixed(3)} W/K (by hand ${(Uc(3.3) * areaA).toFixed(3)}), floor ${botUA(up).toFixed(3)}`);
    check('its cracks are sized by its own volume and pass the two-storey flow', near(up.leakEla, ela(2.5 * areaA), 1e-6) && near(up.leakQ, ela(2.5 * areaA) * Math.sqrt(0.000290 * dT) / 1000, 1e-4),
      `${up.leakEla.toFixed(1)} cm2, ${(up.leakQ * 1000).toFixed(2)} L/s`);
    const low = at(scene, 0), rA = low.roomOf[low.cellAt(4, 4)], rB = low.roomOf[low.cellAt(9, 4)];
    const overA = low.rooms[rA].every((c) => low.over[c] === 1), overB = low.rooms[rB].some((c) => low.over[c] === 1);
    check('the lower storey shown: the storey above covers room A and none of room B; only B\'s ceiling loses heat; both floors lose to the crawl space',
      low.storeys === 2 && low.storey === 0 && low.under === null && overA && !overB && near(topUA(low), Uc(3.3) * areaB, 1e-6) && low.topCells.length === low.rooms[rB].length && near(botUA(low), uCrawl * (areaA + areaB), 1e-6),
      `ceilings ${topUA(low).toFixed(3)} W/K (by hand ${(Uc(3.3) * areaB).toFixed(3)}), floors ${botUA(low).toFixed(3)} (by hand ${(uCrawl * (areaA + areaB)).toFixed(3)})`);
    // each storey's heaters settle at the report's loads
    const heated = two({}, (s) => { S.addDevice(s, 'baseboard', 2.4, 4, 0, { power: 4000, setpoint: 21.111 }); S.addDevice(s, 'baseboard', 10.6, 4, 180, { power: 4000, setpoint: 21.111 }); });
    S.addDevice(heated, 'baseboard', 2.4, 4, 0, { power: 4000, setpoint: 21.111 });
    const run = (sim) => { let Dt = 5; while (sim.time < 12 * 3600) Dt = S.fastForward(sim, Math.min(Dt, 120), heated); return sim.units.map((u) => ({ r: sim.roomOf[sim.cellAt(u.x, u.y)], out: u.out, t: u.sense })); };
    const simU = S.createSim(heated), rep = Loads.report(heated, simU, { heat: WINTER }), gotU = run(simU);
    const gotL = run(at(heated, 0));
    const pick = (k, r) => rep.rooms.find((x) => x.storey === k && x.index === r);
    check('run to rest, the heater of the upper room settles within 3% of the load the report gives that room', gotU.length === 1 && Math.abs(gotU[0].t - 21.111) < 0.1 && near(pick(1, gotU[0].r).heat.total, gotU[0].out, 0.03),
      `the model ${gotU[0].out.toFixed(0)} W, the report ${pick(1, gotU[0].r).heat.total.toFixed(0)} W`);
    check('and the two heaters of the lower storey within 3% of theirs: the covered room loses nothing upward', gotL.length === 2 && gotL.every((g) => Math.abs(g.t - 21.111) < 0.1 && near(pick(0, g.r).heat.total, g.out, 0.03)),
      gotL.map((g) => `room ${g.r + 1}: the model ${g.out.toFixed(0)} W, the report ${pick(0, g.r).heat.total.toFixed(0)} W`).join('; '));
    check('the heating of both storeys is counted', near(rep.canHeat, 12000, 1e-9) && rep.rooms.every((r) => near(r.canHeat, 4000, 1e-9)), `${rep.canHeat.toFixed(0)} W`);
  }

  // --- a storey that sticks out: its floor over outdoor air
  {
    // downstairs room A alone; upstairs rooms over A and over where B would be
    const scene = build({}, (s) => { s.walls.length = 4; });
    S.addStorey(scene, []);
    S.addRoom(scene, 2, 2, 7, 6, 'stud2x4', 0.2); S.addRoom(scene, 7, 2, 11, 6, 'stud2x4', 0.2);
    const up = S.createSim(scene), rep = Loads.report(scene, up, { heat: WINTER }), cell = 0.1 * 0.1 * 2.5;
    const overA = rep.rooms.find((r) => r.storey === 1 && near(r.area, areaA, 1e-6)), overB = rep.rooms.find((r) => r.storey === 1 && near(r.area, areaB, 1e-6)), A = rep.rooms.find((r) => r.storey === 0);
    let bot = 0; for (const c of up.botCells) bot += up.botH[c];
    const rB = up.roomOf[up.cellAt(9, 4)];
    check('the part of a storey that sticks out has a floor over outdoor air: R-19, straight to outdoors, in the report and in the moving air',
      rep.rooms.length === 3 && overA.heat.floor === 0 && near(overB.heat.floor, uOver * areaB * dT, 1e-9) && near(overB.floorArea, areaB, 1e-9) && A.heat.ceiling === 0 && near(A.heat.floor, uCrawl * areaA * dT, 1e-9)
      && near(bot * cell, uOver * areaB, 1e-6) && up.botCells.length === up.rooms[rB].length && S.FLOOR_OVER.rsi === 3.3,
      `the report ${overB.heat.floor.toFixed(1)} W (by hand ${(uOver * areaB * dT).toFixed(1)}); the moving air ${(bot * cell).toFixed(3)} W/K (by hand ${(uOver * areaB).toFixed(3)})`);
    check('what is under the building is under its lowest storey only: an upper room has no floor setting of its own', S.roomShells(scene, up).floor.every((f) => f === S.FLOORS.none) && S.roomShells(S.storeyScene(scene, 0), S.storeySims(scene, up)[0].sim).floor[0] === S.FLOORS.crawl, 'the upper storey: a storey below, or outdoor air');
  }

  // --- the roof, and 3D air
  {
    const scene = two({}, null); scene.roof.kind = 'gable';
    const low = at(scene, 0), R = low.planRoof, rA = low.roomOf[low.cellAt(4, 4)], rB = low.roomOf[low.cellAt(9, 4)];
    const cov = (cells) => { let k = 0; for (const c of cells) if (R.cover[c]) k++; return k; };
    const upSim = at(scene, 1), R2 = upSim.planRoof; let all = true; for (const c of upSim.rooms[0]) if (R2.cover[c] !== 1) all = false;
    check('a roof: the lower storey has it over the wing only, the upper storey over all of itself', cov(low.rooms[rA]) === 0 && cov(low.rooms[rB]) === low.rooms[rB].length && R.zones.length === 1 && low.rooms[rA].every((c) => R.ceilU[c] === 0) && all && R2.zones.length === 1,
      `${cov(low.rooms[rA])} of room A's cells and ${cov(low.rooms[rB])} of room B's ${low.rooms[rB].length} are under the lower storey's roof`);
    const sts = S.storeySims(scene, upSim), again = S.storeySims(scene, upSim);
    check('a solver object is kept for each other storey until something it depends on changes', sts.length === 2 && sts[1].live && sts[1].sim === upSim && sts[0].sim === again[0].sim && sts[0].sim.rooms.length === 2 && near(sts[1].base, 2.8048, 1e-12) && sts[0].sim.planRoof.zones.length === 1
      && (() => { S.addRoom(scene, 7, 2, 11, 6, 'stud2x4', 0.2); const s2 = S.createSim(scene), now = S.storeySims(scene, s2); return now[0].sim !== sts[0].sim && now[0].sim.planRoof.cells.length === 0; })(),
      'the lower storey\'s is made again, with no roof left, once the upper storey covers the wing too');
    // 3D air of each storey
    const sc3 = two({}, null); sc3.air3d = true;
    const up2 = S.createSim(sc3), s3u = S3.create3(sc3, up2), low2 = at(sc3, 0), s3l = S3.create3(sc3, low2);
    // (3D air has cells of 20 cm and walls with no thickness: its rooms are a little bigger, so the sums are set against its own columns)
    const cols = (s3, x, y) => { const r = s3.colRoom[Math.floor(x / s3.h) + s3.nx * Math.floor(y / s3.h)], list = []; for (let q = 0; q < s3.colRoom.length; q++) if (s3.colRoom[q] === r) list.push(q); return list; };
    const cU = cols(s3u, 4, 4), cA = cols(s3l, 4, 4), cB = cols(s3l, 9, 4), h2 = s3u.h * s3u.h, over = (s3, list) => { let g = 0; for (const q of list) g += s3.topG[q]; return g; };
    check('3D air: the upper storey\'s ceiling loses over all of it and its floor nothing; the lower storey\'s ceiling loses over the wing only, its floor under both rooms',
      s3u.storeys === 2 && near(sum(s3u.topG), Uc(3.3) * cU.length * h2, 1e-4) && sum(s3u.botG) === 0 && over(s3l, cA) === 0 && near(over(s3l, cB), Uc(3.3) * cB.length * h2, 1e-4) && near(sum(s3l.topG), over(s3l, cB), 1e-6)
      && near(sum(s3l.botG), uCrawl * (cA.length + cB.length) * h2, 1e-4) && near(cU.length * h2, areaA, 0.12) && near(cB.length * h2, areaB, 0.12) && near(s3u.leakEla, ela(s3u.indoorCells.length * h2 * s3u.h), 1e-6),
      `upper ${sum(s3u.topG).toFixed(2)} W/K over ${(cU.length * h2).toFixed(1)} m2; lower ${sum(s3l.topG).toFixed(2)} W/K over room B's ${(cB.length * h2).toFixed(1)} m2 and nothing over room A; floors ${sum(s3l.botG).toFixed(2)} W/K`);
  }

  // --- the lists of the whole building: equipment, sizes, the report to print, two versions
  {
    const scene = two({}, (s, a, b) => { openings(s, a, b); S.addDevice(s, 'baseboard', 2.4, 4, 0, { power: 3000, setpoint: 21.111 }); S.addDevice(s, 'person', 4, 4, 0); });
    S.addDevice(scene, 'baseboard', 2.4, 4, 0, { power: 2000, setpoint: 21.111 }); S.addDevice(scene, 'heatpump', 6.6, 4, 180); S.addOpening(scene, scene.walls[0], 2.5, 1.2, 'window', false, 'double');
    const sim = S.createSim(scene), rep = Loads.report(scene, sim, { heat: WINTER }), eq = Report.equipment(scene, sim, { heat: WINTER }, false), tags = eq.map((e) => e.tag + ' ' + e.roomName);
    check('the equipment of both storeys is listed, numbered through the building from the bottom up', eq.length === 3 && tags.includes('BB-1 Room 1, First floor') && tags.includes('BB-2 Room 1, Second floor') && tags.includes('HP-1 Room 1, Second floor') && near(eq.reduce((a, e) => a + e.heat, 0), rep.canHeat, 1e-9),
      tags.join(' | '));
    const g = Report.gains(scene, sim), made = Report.constructions(scene, sim, { heat: WINTER }, false), fact = made.facts.find((f) => f[0] === 'Storeys');
    check('so are the people, the walls and the windows', g.length === 1 && g[0].roomName === 'Room 1, First floor' && near(made.walls[0].length, 2 * (5 + 4) + 2 * (4 + 4) + 2 * (5 + 4), 1e-9) && made.openings.find((o) => o.kind === 'window' && /double/.test(o.what)).count === 2
      && near(made.glass, 3 * glass, 0.01) && near(made.area, 2 * areaA + areaB, 1e-9) && fact && /^2: First floor \(ceiling at 2\.5 m\), Second floor/.test(fact[1]),
      `${made.walls[0].length.toFixed(0)} m of wall, ${made.glass.toFixed(2)} m2 of glass; ${fact ? fact[1].slice(0, 60) : ''}`);
    const dU = Report.drawing(scene, sim, {}), sts = S.storeySims(scene, sim), all = Report.tagged(scene, sim), dL = Report.drawing(sts[0].scene, sts[0].sim, { tags: all.filter((q) => q.storey === 0) });
    check('the drawing of a storey shows that storey, with its own tags', />BB-2</.test(dU.svg) && />HP-1</.test(dU.svg) && !/>BB-1</.test(dU.svg) && />BB-1</.test(dL.svg) && !/>BB-2</.test(dL.svg) && dU.counts.walls === 4 && dL.counts.walls === 8,
      `upper: ${dU.counts.walls} walls, ${dU.counts.equipment} tags; lower: ${dL.counts.walls} walls, ${dL.counts.equipment} tag`);
    const C = Sizing.choose(scene, sim, { heat: WINTER }, rep, {});
    check('choosing the equipment takes the whole building: its load, its heating, each room with its storey', near(C.heat.load, rep.heat.total, 1e-12) && near(C.heat.have, rep.canHeat, 1e-12) && C.rooms.length === 3 && C.rooms[2].storey === 1 && C.rooms[2].label === 'Room 1 (Second floor)' && C.rooms[2].gets > 0 && C.rooms[0].gets === 0,
      `${C.heat.load.toFixed(0)} W to give, ${C.heat.have.toFixed(0)} W there; the heat pump's air goes to ${C.rooms[2].label}`);
    // a room's use on the storey that is not shown
    const st0 = S.storeySims(scene, sim)[0];
    S.setRoomUse(st0.scene, st0.sim, 1, { kind: 'office' }); scene.storeys[0].roomTags = st0.scene.roomTags;
    const D = { heat: WINTER, use: { kind: 'drawn' } }, r2 = Loads.report(scene, S.createSim(scene), D);
    check('a room of the storey that is not shown can have a use of its own', r2.inside.groups.length === 1 && r2.inside.groups[0].kind === 'office' && r2.rooms[1].cool.lights > 0 && r2.rooms[0].cool.lights === 0 && r2.rooms[2].cool.lights === 0 && S.normalize(JSON.parse(JSON.stringify(scene))).storeys[0].roomTags.length === 1,
      `lights in room B ${r2.rooms[1].cool.lights.toFixed(0)} W`);
    // two versions
    const one = build({}, openings), lines = (a, b) => Cmp.differences(a, b, {}).map((l) => l.text);
    const other = JSON.parse(JSON.stringify(scene)); S.showStorey(other, 0); other.depth = 2.7; S.showStorey(other, 1); S.addDevice(other, 'heater', 4, 4, 0);
    const d1 = lines(one, scene), d2 = lines(scene, other), d3 = lines(scene, JSON.parse(JSON.stringify(scene)));
    check('two versions: a storey more is said, and what differs on a storey is said under its name', d1[0] === 'Storeys: 1 → 2' && d2.length === 2 && d2[0] === 'First floor: ceiling height: 2.5 m → 2.7 m' && /^Second floor: added: /.test(d2[1]) && d3.length === 0,
      d1.slice(0, 1).concat(d2).join(' | '));
  }
}

console.log('L24. air between storeys');
{
  const S3 = require(path.join(__dirname, '..', 'js', 'scene3.js')), Report = require(path.join(__dirname, '..', 'js', 'report.js'));
  // A tower of these checks: one room, 4.8 by 3.8 m inside and 2.5 m high, on each of n storeys (leaky, over a crawl
  // space, R-19 over the top ceiling, -8.333 C outdoors, no wind), and on every storey but the lowest a well of 1 m by
  // 3 m in the floor (o.well === false: none). o.heat: a heater on a thermostat in the middle of every storey.
  // o.first(scene): more on the lowest storey. The scene comes back showing the top storey.
  const tower = (n, env, o) => {
    o = o || {};
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: -8.333, tinit: 21.111, wind: 0, rhOut: 50, rhIn: 40, mass: 'none', ceiling: 'r19', leak: 'leaky', floor: 'crawl' }, env || {});
    S.addRoom(s, 2, 2, 7, 6, 'stud2x4', 0.2);
    const sc = S.normalize(s);
    if (o.heat) S.addDevice(sc, 'heater', 5.5, 4, 0, { power: 3000, tstat: true, setpoint: 21.111 });
    if (o.first) o.first(sc);
    for (let k = 1; k < n; k++) {
      S.addStorey(sc, sc.walls.slice(0, 4));
      if (o.heat) S.addDevice(sc, 'heater', 5.5, 4, 0, { power: 3000, tstat: true, setpoint: 21.111 });
      if (o.well !== false) S.addDevice(sc, 'well', 3.2, 4, 0);
    }
    return sc;
  };
  const DT = S.SIM_DT, g = 9.81, tin = 21.111, tout = -8.333, H = 2.5, F = 0.3048;
  const rho = (t) => AIR.rho * 293.15 / (t + 273.15);
  const head = g * (rho(tout) - rho(tin)) * (H + F);          // Pa: indoor air against outdoor air from the middle of one storey to the middle of the next
  const q4of = (ela) => ela * 1e-4 * Math.sqrt(8 / AIR.rho);  // m3/s through cracks of that many cm2 at 4 Pa
  const meanT = (o) => { let t = 0; for (const c of o.indoorCells) t += o.T[c]; return t / o.indoorCells.length; };
  const same = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
  const tick = (scene, sim, n) => { for (let i = 0; i < n; i++) { S.applyWeather(scene, sim); S.control(sim, DT); sim.step(DT); S.stepStoreys(scene, sim, DT); } };
  const vol = 0.1 * 0.1 * H;

  // --- every storey's air runs
  {
    const scene = tower(2, {}, { heat: true, well: false }), sim = S.createSim(scene);
    const a = S.storeySims(scene, sim), b = S.storeySims(scene, sim), lower = a[0].sim;
    check('each storey has a solver object of its own, and it is the same one at every look', a.length === 2 && a[1].sim === sim && a[1].live && !a[0].live && lower !== sim && b[0].sim === lower && sim.fleet.length === 1, `${a.length} storeys, ${sim.fleet.length} beside the one shown`);
    tick(scene, sim, 200);
    check('the storey that is not shown runs alongside: its clock keeps step and its air has moved on', near(sim.time, 10, 1e-9) && near(lower.time, sim.time, 1e-12) && Math.abs(meanT(lower) - 21.111) > 1e-3 && Math.abs(meanT(sim) - 21.111) > 1e-3,
      `10 s on both; lower ${meanT(lower).toFixed(3)} C, upper ${meanT(sim).toFixed(3)} C`);
    const tU = Float64Array.from(sim.T), tL = Float64Array.from(lower.T);
    const live = S.switchStorey(scene, sim, 0);
    check('showing the other storey makes its solver object the one in use, and both keep their air to the last bit', live === lower && S.storeyNow(scene) === 0 && live.fleet.length === 1 && live.fleet[0].sim === sim && same(live.T, tL) && same(sim.T, tU) && S.storeySims(scene, live)[1].sim === sim && same(sim.T, tU));
    const next = JSON.parse(JSON.stringify(scene)), got = S.adoptScene(scene, live, next);
    check('a layout read again (an undo step) keeps every solver object, each found by what its plan says', got === live && S.storeySims(next, got)[1].sim === sim && same(sim.T, tU));
    const other = JSON.parse(JSON.stringify(next)); S.showStorey(other, 1);
    const got2 = S.adoptScene(next, got, other);
    check('an undo step that shows the other storey puts that storey\'s solver object in use', got2 === sim && S.storeySims(other, got2)[0].sim === lower && same(lower.T, tL));
    const more = JSON.parse(JSON.stringify(other)); S.addStorey(more, more.walls.slice(0, 4));
    const got3 = S.adoptScene(other, got2, more), st3 = S.storeySims(more, got3);
    check('a storey that was not there before gets a new solver object; the others keep theirs', st3.length === 3 && got3 !== sim && got3 !== lower && st3[0].sim === lower && st3[1].sim === sim && near(got3.time, sim.time, 1e-12));
    const single = JSON.parse(JSON.stringify(more)); S.removeStorey(single, 2); S.removeStorey(single, 1);
    const got4 = S.adoptScene(more, got3, single);
    check('with one storey left, that storey\'s solver object is the one in use and nothing is kept beside it', S.storeyCount(single) === 1 && got4 === lower && S.storeySims(single, got4).length === 1 && !got4.fleet);
  }
  {
    const scene = tower(2, {}, { heat: true, well: false }), sim = S.createSim(scene), lower = S.storeySims(scene, sim)[0].sim;
    tick(scene, sim, 60);
    const tL = Float64Array.from(lower.T), sig = sim.fleet[0].sig;
    scene.env.floor = 'slab';
    const again = S.storeySims(scene, sim)[0].sim;
    check('a setting of the building that changes: the other storey takes it into the same solver object, and keeps its air', again === lower && same(lower.T, tL) && sim.fleet[0].sig !== sig);
    // fast-forward, every storey in step
    let dt = 5;
    for (let i = 0; i < 4; i++) { S.ffBegin(sim, dt, scene); S.ffStoreys.begin(scene, sim, dt); for (let k = 0; k < S.FF_SPIN; k++) { sim.step(DT); sim.addMean(); S.ffStoreys.spin(scene, sim); } const used = dt; dt = Math.min(S.ffEnd(sim, used), S.ffStoreys.end(scene, sim, used)); }
    check('fast-forward takes every storey along: the same clock on both, and the next long step is the shortest any storey asks for', near(lower.time, sim.time, 1e-12) && sim.time > 20 && dt >= 2 && dt <= 600, `${sim.time.toFixed(1)} s, next step ${dt.toFixed(1)} s`);
    S.resetState(scene, sim); S.resetStoreys(scene, sim);
    check('Restart puts every storey\'s air back to the start', sim.time === 0 && lower.time === 0 && near(meanT(lower), 21.111, 1e-9) && near(meanT(sim), 21.111, 1e-9));
    const one = build({}, openings), s1 = S.createSim(one), s2 = S.createSim(build({}, openings));
    for (let i = 0; i < 40; i++) { S.control(s1, DT); s1.step(DT); S.stepStoreys(one, s1, DT); S.control(s2, DT); s2.step(DT); }
    check('a building of one storey: nothing is stepped or joined beside it, and its air is the same to the last bit', same(s1.T, s2.T) && same(s1.u, s2.u) && S.joinStoreys(one, s1) === null && !s1.fleet && !s1.stackOne && S.storeySims(one, s1).length === 1);
  }

  // --- the sum for a column of storeys, by hand
  {
    const m = (leak4, t, open) => ({ h: H, leak4, open: open || 0, t: t == null ? tin : t });
    const two = S.stackNetwork([m(0.03), m(0.03)], [{ lo: 0, up: 1 }], tout), N2 = 0.03 * Math.pow(head / 2 / 4, 0.65);
    check('two storeys alike: the middle of the column is between them, the lower one draws in what its cracks pass at half the head and the upper one lets the same out',
      near(two.N[0], N2, 1e-9) && near(two.N[1], -N2, 1e-9) && near(two.P[0], -head / 2, 1e-9) && near(two.P[1], head / 2, 1e-9) && near(two.up[0], N2, 1e-9),
      `head ${head.toFixed(3)} Pa; ${(two.N[0] * 1000).toFixed(2)} L/s in below, by hand ${(N2 * 1000).toFixed(2)}`);
    const three = S.stackNetwork([m(0.03), m(0.03), m(0.03)], [{ lo: 0, up: 1 }, { lo: 1, up: 2 }], tout), N3 = 0.03 * Math.pow(head / 4, 0.65);
    check('three storeys: the middle one stands at the middle and trades nothing one way; the bottom and the top by a whole head', near(three.N[0], N3, 1e-9) && Math.abs(three.N[1]) < 1e-12 && near(three.N[2], -N3, 1e-9) && near(three.up[0], N3, 1e-9) && near(three.up[1], N3, 1e-9),
      `${(three.N[0] * 1000).toFixed(2)} L/s, by hand ${(N3 * 1000).toFixed(2)}`);
    const un = S.stackNetwork([m(0.06), m(0.03)], [{ lo: 0, up: 1 }], tout), aL = head / (1 + Math.pow(2, 1 / 0.65)), Nu = 0.06 * Math.pow(aL / 4, 0.65);
    check('a leakier lower storey pulls the middle down toward itself', near(un.N[0], Nu, 1e-9) && near(un.P[0], -aL, 1e-9) && near(un.P[1], head - aL, 1e-9), `the lower storey ${(-un.P[0]).toFixed(3)} Pa under outdoors, by hand ${aL.toFixed(3)}`);
    const headT = g * ((rho(tout) - rho(15)) * (H + F) / 2 + (rho(tout) - rho(25)) * (F + H) / 2), warm = S.stackNetwork([m(0.03, 15), m(0.03, 25)], [{ lo: 0, up: 1 }], tout);
    check('each storey at its own temperature: the head is the weight of each storey\'s own air against the outdoor air', near(warm.P[1] - warm.P[0], headT, 1e-9) && near(warm.N[0], 0.03 * Math.pow(headT / 8, 0.65), 1e-9) && headT > head * 0.9 && headT < head * 1.1, `${headT.toFixed(3)} Pa`);
    const headS = g * (rho(35) - rho(24)) * (H + F), hot = S.stackNetwork([m(0.03, 24), m(0.03, 24)], [{ lo: 0, up: 1 }], 35);
    check('hotter outside than in: the other way round, in above and out below, down the well', headS < 0 && near(hot.N[1], 0.03 * Math.pow(-headS / 8, 0.65), 1e-9) && near(hot.N[0], -hot.N[1], 1e-9) && near(hot.up[0], -hot.N[1], 1e-9), `${(hot.up[0] * 1000).toFixed(2)} L/s up`);
    // a window of 1 m2 open on the lower storey: 0.6 x 1 x sqrt(2 a / rho) = 0.03 x ((head - a) / 4)^0.65, found by going round
    let a = 0; for (let i = 0; i < 200; i++) { const q = 0.03 * Math.pow((head - a) / 4, 0.65); a = rho(tout) / 2 * (q / 0.6) * (q / 0.6); }
    const op = S.stackNetwork([m(0, tin, 1), m(0.03)], [{ lo: 0, up: 1 }], tout);
    check('a window open below: the lower storey stands at the outdoor pressure but for the little its window takes, and the upper storey\'s cracks pass nearly a whole head', near(op.P[0], -a, 1e-6) && near(op.N[1], -0.03 * Math.pow((head - a) / 4, 0.65), 1e-9) && a < 0.01 * head,
      `${(-op.N[1] * 1000).toFixed(2)} L/s; the window takes ${a.toExponential(2)} Pa`);
    const par = S.stackNetwork([m(0.03), m(0.03)], [{ lo: 0, up: 1, area: 1 }, { lo: 0, up: 1, area: 3 }], tout);
    check('two wells between the same two storeys share the air by their size', near(par.up[0], N2 / 4, 1e-9) && near(par.up[1], 3 * N2 / 4, 1e-9));
    const lone = S.stackNetwork([m(0.03), m(0.03), m(0.03)], [{ lo: 0, up: 1 }], tout);
    check('a storey no well joins takes no part', lone.N[2] === 0 && lone.col[2] === 2 && lone.col[0] === lone.col[1] && near(lone.N[0], N2, 1e-9));
    // the two-way trade (Cooper): a well of 1 m by 3 m, 22 C below and 20 C above
    const D = 2 * 1 * 3 / 4, dr = rho(20) - rho(22), rm = (rho(20) + rho(22)) / 2, X0 = 0.055 * Math.sqrt(g * dr * Math.pow(D, 5) / rm);
    const clear = 0.942 * 0.942 * g * dr * Math.pow(D, 5) / (2 * 9), dp = (q) => rm / 2 * Math.pow(q / (0.6 * 3), 2);
    check('warmer below than above: the two trade places through the well, 0.055 x sqrt(g x drho / rho x D^5) each way', near(S.wellTrade(22, 20, 1, 3, 3, 0), X0, 1e-9) && X0 > 0.03 && X0 < 0.05, `${(X0 * 1000).toFixed(1)} L/s each way (${(X0 * 2118.88).toFixed(0)} CFM)`);
    check('colder below than above: nothing trades places', S.wellTrade(20, 22, 1, 3, 3, 0) === 0 && S.wellTrade(21, 21, 1, 3, 3, 0) === 0);
    check('air passing one way through the well thins the trade in a straight line with its pressure, down to nothing', near(S.wellTrade(22, 20, 1, 3, 3, 0.2), X0 * (1 - dp(0.2) / clear), 1e-9) && near(S.wellTrade(22, 20, 1, 3, 3, -0.2), X0 * (1 - dp(0.2) / clear), 1e-9) && S.wellTrade(22, 20, 1, 3, 3, 2) === 0 && dp(0.2) < clear && dp(2) > clear,
      `at 0.2 m3/s ${(100 * dp(0.2) / clear).toFixed(0)}% of the way to swept clear`);
  }

  // --- in the moving air
  {
    const scene = tower(2), sim = S.createSim(scene), J = S.joinStoreys(scene, sim), lower = S.storeySims(scene, sim)[0].sim;
    const ela = lower.leakEla, N = q4of(ela) * Math.pow(head / 2 / 4, 0.65), nat = S.leakFlow(ela, tin - tout, 0, 2);
    const W = sim.wells[0].cells, isW = new Set(W);
    check('a well is the cells of its storey\'s floor that are room on both storeys', sim.wells.length === 1 && W.length === 300 && J.links.length === 1 && near(J.links[0].area, 3, 1e-9) && near(sim.leakEla, ela, 1e-12), `${W.length} cells, ${J.links[0].area.toFixed(2)} m2`);
    check('two storeys joined by a well: the column draws air in below and lets it out above, as the sum by hand has it', near(J.N[0], N, 1e-6) && near(J.N[1], -N, 1e-6) && near(J.up[0], N, 1e-6) && near(J.net[0], N, 1e-6) && N < 2 * nat,
      `${(N * 1000).toFixed(2)} L/s (${(N * 2118.88).toFixed(0)} CFM); each storey's natural trade ${(nat * 1000).toFixed(2)} L/s`);
    const at = (o, cells) => { let s = 0; for (const c of cells) s += o.src[c]; return s * vol; };
    const rest = (o) => { let s = 0; for (let c = 0; c < o.n; c++) if (!isW.has(c)) s += o.src[c]; return s * vol; };
    const tLeak = lower.tLeak == null ? lower.tout : lower.tLeak, crack = Array.from(lower.ventCells).find((c) => lower.src[c] > 0);
    check('in the solvers: N comes in through the cracks of the lower storey as outdoor air, leaves it up the well, comes out of the well upstairs as the air it was, and leaves through the upper storey\'s cracks',
      near(at(sim, W), N, 1e-5) && near(at(lower, W), -N, 1e-5) && near(rest(lower), N, 1e-5) && near(rest(sim), -N, 1e-5) && crack >= 0 && lower.srcT[crack] === Math.fround(tLeak) && W.filter((c) => sim.src[c] > 0).every((c) => near(sim.srcT[c], 21.111, 1e-6)),
      `net of each storey ${(at(sim, W) + rest(sim)).toExponential(1)} and ${(at(lower, W) + rest(lower)).toExponential(1)} m3/s`);
    S.control(sim, DT); S.control(lower, DT);
    check('the leaks stay what the leak model says: of each storey\'s natural trade, N/2 has become one-way air and the rest still trades both ways', near(sim.stackOne, N, 1e-6) && near(lower.stackOne, N, 1e-6) && near(sim.leakQ, nat - N / 2, 1e-6) && near(lower.leakQ, nat - N / 2, 1e-6),
      `in below ${((nat + N / 2) * 1000).toFixed(2)} L/s, in above ${((nat - N / 2) * 1000).toFixed(2)} L/s, ${(2 * nat * 1000).toFixed(2)} L/s in all`);
    S.unjoin(sim); S.unjoin(lower);
    check('what was joined comes out again whole', at(sim, W) === 0 && rest(sim) === 0 && at(lower, W) === 0 && rest(lower) === 0);
    // shut
    scene.devices.find((d) => d.kind === 'well').on = false;
    S.rasterize(scene, sim);
    const J2 = S.joinStoreys(scene, sim);
    check('a well that is shut joins nothing: each storey trades its own leak air as before', sim.wells.length === 0 && J2.links.length === 0 && J2.N.every((x) => x === 0) && sim.stackOne === 0 && rest(lower) === 0);
  }
  {
    // on the lowest storey a well opens into nothing; and a storey that stands beside the one below, not over it
    const low = tower(2, {}, { first: (sc) => S.addDevice(sc, 'well', 5.5, 4, 0) }), sl = S.createSim(low), Jl = S.joinStoreys(low, sl);
    const side = tower(1); S.addStorey(side, []); S.addRoom(side, 7, 2, 11, 6, 'stud2x4', 0.2); S.addDevice(side, 'well', 9, 4, 0);
    const ss = S.createSim(side), Js = S.joinStoreys(side, ss);
    check('a well on the lowest storey, or one with no room under it, joins nothing', S.storeySims(low, sl)[0].sim.wells.length === 1 && Jl.links.length === 1 && Jl.links[0].j === 1 && ss.wells.length === 1 && Js.links.length === 0 && Js.N.every((x) => x === 0));
  }
  {
    // three storeys: the column asks for more one-way air at the bottom and the top than twice their natural trade
    const scene = tower(3), sim = S.createSim(scene), J = S.joinStoreys(scene, sim), sts = S.storeySims(scene, sim);
    const ela = sts[0].sim.leakEla, q = q4of(ela) * Math.pow(head / 4, 0.65), nat = S.leakFlow(ela, tin - tout, 0, 3);
    for (const st of sts) S.control(st.sim, DT);
    check('three storeys: the column is held to what the leak model allows, so the bottom takes in twice its natural trade one way, the top lets that out, and the total is unchanged',
      q > 2 * nat && near(J.N[0], 2 * nat, 1e-9) && Math.abs(J.N[1]) < 1e-12 && near(J.N[2], -2 * nat, 1e-9) && near(J.up[0], 2 * nat, 1e-9) && near(J.up[1], 2 * nat, 1e-9) && sts[0].sim.leakQ < 1e-9 && near(sts[1].sim.leakQ, nat, 1e-6) && sts[2].sim.leakQ < 1e-9,
      `the column alone would move ${(q * 1000).toFixed(2)} L/s; held to ${(2 * nat * 1000).toFixed(2)}`);
  }
  {
    // two rooms on each storey with no door between them, and a well in room A only
    const s = build({}, null); S.addStorey(s, s.walls.slice()); S.addDevice(s, 'well', 3.2, 4, 0);
    const sim = S.createSim(s), J = S.joinStoreys(s, sim), L = J.links[0];
    const out = J.members.map((m, i) => i).filter((i) => i !== L.lo && i !== L.up);
    check('rooms shut off from the well take no part: only the two rooms it joins trade one-way air, each by its own share of its storey\'s cracks', J.members.length === 4 && J.links.length === 1 && out.length === 2 && out.every((i) => J.N[i] === 0)
      && near(J.N[L.lo], J.members[L.lo].leak4 * Math.pow(head / 2 / 4, 0.65), 1e-6) && near(J.N[L.up], -J.N[L.lo], 1e-9) && J.members[L.lo].leak4 < q4of(S.storeySims(s, sim)[0].sim.leakEla),
      `${(J.N[L.lo] * 1000).toFixed(2)} L/s through room A's cracks`);
  }
  {
    // a window open on the lower storey
    const scene = tower(2, {}, { first: (sc) => S.addOpening(sc, sc.walls[0], 2.5, 1.2, 'window', true, 'double') }), sim = S.createSim(scene), J = S.joinStoreys(scene, sim);
    const cU = q4of(sim.leakEla), nat = S.leakFlow(sim.leakEla, tin - tout, 0, 2), open = J.members.find((m) => m.k < 0);
    let a = 0; for (let i = 0; i < 200; i++) { const q = cU * Math.pow((head - a) / 4, 0.65); a = rho(tout) / 2 * Math.pow(q / (0.6 * 1.44), 2); }
    const Nu = cU * Math.pow((head - a) / 4, 0.65);
    check('a window open below: the storey is one body of air open to outdoors, 1.44 m2 of it, and the upper storey\'s cracks let out what a whole head drives, more than the leak model alone would allow',
      !!open && near(open.open, 1.44, 1e-9) && near(J.net[1], -Nu, 1e-6) && near(J.up[0], Nu, 1e-6) && Nu > 2 * nat, `${(Nu * 1000).toFixed(2)} L/s up the well; twice the natural trade is ${(2 * nat * 1000).toFixed(2)}`);
  }
  {
    // smoke and CO2 from the lower storey come up the stairs
    const scene = tower(2, {}, { first: (sc) => { S.addDevice(sc, 'smoke', 3.2, 4, 0); S.addDevice(sc, 'person', 3.6, 4.6, 0); } }), sim = S.createSim(scene), lower = S.storeySims(scene, sim)[0].sim;
    tick(scene, sim, 600);
    let sm = 0, co = 0; for (const c of sim.indoorCells) { sm = Math.max(sm, sim.smoke[c]); co = Math.max(co, sim.co2[c]); }
    let sl = 0; for (const c of lower.indoorCells) sl = Math.max(sl, lower.smoke[c]);
    check('smoke and CO2 made on the lower storey come up the well into the upper one', sm > 1e-6 && co > 1e-3 && sl > sm && sim.smokeActive && sim.co2Active, `upstairs after 30 s: smoke up to ${sm.toExponential(2)} g/m3, CO2 up to ${co.toFixed(2)} ppm over outdoors`);
  }
  {
    // warm below, cool above: the trade both ways, on top of the one-way air
    const scene = tower(2), sim = S.createSim(scene), lower = S.storeySims(scene, sim)[0].sim;
    for (const c of lower.indoorCells) lower.T[c] = 24;
    for (const c of sim.indoorCells) sim.T[c] = 18;
    const J = S.joinStoreys(scene, sim), W = sim.wells[0].cells, X = S.wellTrade(24, 18, 1, 3, 3, J.up[0]);
    let upIn = 0, upOut = 0, loIn = 0, loOut = 0;
    for (const c of W) { if (sim.src[c] > 0) upIn += sim.src[c] * vol; else upOut -= sim.src[c] * vol; if (lower.src[c] > 0) loIn += lower.src[c] * vol; else loOut -= lower.src[c] * vol; }
    const down = W.filter((c) => lower.src[c] > 0), up = W.filter((c) => sim.src[c] > 0);
    check('warm below and cool above: the well carries the one-way air and the trade up on one half, and the trade down on the other; what comes down is the upper storey\'s air',
      X > 0 && near(J.wells[0].trade, X, 1e-9) && near(upIn, J.up[0] + X, 1e-5) && near(upOut, X, 1e-5) && near(loOut, J.up[0] + X, 1e-5) && near(loIn, X, 1e-5) && down.length === 150 && up.length === 150 && down.every((c) => !up.includes(c))
      && down.every((c) => near(lower.srcT[c], 18, 1e-6)) && up.every((c) => near(sim.srcT[c], 24, 1e-6)), `${(J.up[0] * 1000).toFixed(1)} L/s one way up, ${(X * 1000).toFixed(1)} L/s each way`);
  }

  // --- the loads report, and the moving air against it
  {
    const scene = tower(2), sim = S.createSim(scene), rep = Loads.report(scene, sim, { heat: WINTER, cool: { tout: 35, tin: 24, rhOut: 50, rhIn: 50, wind: 0, sun: 0 } });
    const plain = tower(2, {}, { well: false }), ps = S.createSim(plain), rep0 = Loads.report(plain, ps, { heat: WINTER, cool: { tout: 35, tin: 24, rhOut: 50, rhIn: 50, wind: 0, sun: 0 } });
    const ela = sim.leakEla, N = q4of(ela) * Math.pow(head / 2 / 4, 0.65), nat = S.leakFlow(ela, dT, 0, 2);
    const lo = rep.rooms.find((r) => r.storey === 0).heat, up = rep.rooms.find((r) => r.storey === 1).heat, lo0 = rep0.rooms.find((r) => r.storey === 0).heat, up0 = rep0.rooms.find((r) => r.storey === 1).heat;
    check('the report: the lower storey carries its natural leak air and half the column\'s, the upper storey its natural air less that half; the building leaks as much as before',
      near(lo.leakFlow, nat + N / 2, 1e-6) && near(up.leakFlow, nat - N / 2, 1e-5) && near(lo.leaks, lo0.leaks * (nat + N / 2) / nat, 1e-6) && near(up.leaks, up0.leaks * (nat - N / 2) / nat, 1e-5) && near(lo.leakFlow + up.leakFlow, lo0.leakFlow + up0.leakFlow, 1e-12)
      && near(up.leaks, AIR.rhoCp * (nat - N / 2) * dT, 1e-5), `leaks: ${lo0.leaks.toFixed(0)} -> ${lo.leaks.toFixed(0)} W below, ${up0.leaks.toFixed(0)} -> ${up.leaks.toFixed(0)} W above`);
    check('nothing else in the report moves, and it says in words what the stairs do', near(lo.walls, lo0.walls, 1e-12) && near(up.ceiling, up0.ceiling, 1e-12) && near(lo.floor, lo0.floor, 1e-12) && near(rep.stack.heat[0], N, 1e-6) && near(rep.stack.heat[1], -N, 1e-6) && !rep0.stack.heat
      && rep.notes.some((t) => /Stairs or an open well join storeys/.test(t)) && rep0.notes.some((t) => /No stairs or open well join them/.test(t)));
    const headS = g * (rho(35) - rho(24)) * (H + F), Ns = q4of(ela) * Math.pow(-headS / 8, 0.65), natS = S.leakFlow(ela, 11, 0, 2);
    const loC = rep.rooms.find((r) => r.storey === 0).cool, upC = rep.rooms.find((r) => r.storey === 1).cool;
    check('on the summer day the column runs the other way: the upper storey takes the outdoor air in', near(rep.stack.cool[1], Ns, 1e-6) && near(rep.stack.cool[0], -Ns, 1e-6) && near(upC.leakFlow, natS + Ns / 2, 1e-6) && near(loC.leakFlow, natS - Ns / 2, 1e-5),
      `${(upC.leakFlow * 1000).toFixed(2)} L/s above, ${(loC.leakFlow * 1000).toFixed(2)} L/s below`);
    // the year's shell
    const sh = Loads.shell(scene, sim, { heat: WINTER }), L1 = Loads.shellLoss(sh, dT, 0), half = Loads.shellLoss(sh, dT / 2, 0);
    const natH = S.leakFlow(ela, dT / 2, 0, 2), NH = N * Math.pow(0.5, 0.65), byHand = AIR.rhoCp * ((natH + NH / 2) * sh.levels[0].viaFloor + (natH - NH / 2) * sh.levels[1].viaFloor);
    check('the year\'s sums go by the same column: the winter design day gives the report\'s loss, and at half the difference the column moves 0.5^0.65 as much', near(L1.total * dT, rep.heat.total, 1e-9) && near(half.leaks, byHand, 1e-6) && near(half.leakFlow, 2 * natH, 1e-9) && sh.levels[0].viaFloor < 1 && sh.levels[1].viaFloor === 1,
      `${(L1.total * dT).toFixed(1)} W; at half the difference the leaks pass ${half.leaks.toFixed(2)} W/K`);
    // kept in a saved file; not equipment; on the drawing
    const back = S.normalize(JSON.parse(JSON.stringify(scene))), wd = back.devices.find((d) => d.kind === 'well');
    const dr = Report.drawing(scene, sim, {});
    check('a well is kept in a saved file with its size, is no piece of equipment in the schedule, and is on the drawing to print', !!wd && near(wd.w, 1, 1e-9) && near(wd.h, 3, 1e-9) && wd.on === true && S.storeyCount(back) === 2
      && !Report.tagged(scene, sim).some((q) => q.d.kind === 'well') && /class="eq infloor"/.test(dr.svg), `${wd.w} by ${wd.h} m`);
  }
  {
    // each storey's heater, run to rest, against the report with the well in it
    const scene = tower(2, {}, { heat: true }), sim = S.createSim(scene), lower = S.storeySims(scene, sim)[0].sim;
    let dt = 5;
    for (let i = 0; i < 150; i++) { S.ffBegin(sim, dt, scene); S.ffStoreys.begin(scene, sim, dt); for (let k = 0; k < S.FF_SPIN; k++) { sim.step(DT); sim.addMean(); S.ffStoreys.spin(scene, sim); } const used = dt; dt = Math.min(S.ffEnd(sim, used), S.ffStoreys.end(scene, sim, used)); }
    const rep = Loads.report(scene, sim, { heat: WINTER }), plain = tower(2, {}, { heat: true, well: false }), rep0 = Loads.report(plain, S.createSim(plain), { heat: WINTER });
    const wL = lower.units[0].out, wU = sim.units[0].out, rL = rep.storeys[0].heat, rU = rep.storeys[1].heat;
    check('run to rest, each storey\'s heater gives what the report says its storey loses, within 3%: more below and less above than without the well', near(meanT(sim), 21.111, 2e-3) && near(meanT(lower), 21.111, 2e-3) && near(wL, rL, 0.03) && near(wU, rU, 0.03) && rL > rep0.storeys[0].heat * 1.1 && rU < rep0.storeys[1].heat * 0.8,
      `below ${wL.toFixed(0)} W (report ${rL.toFixed(0)}, without the well ${rep0.storeys[0].heat.toFixed(0)}); above ${wU.toFixed(0)} W (report ${rU.toFixed(0)}, without ${rep0.storeys[1].heat.toFixed(0)})`);
  }

  // --- 3D air on the storey shown
  {
    const res = [1, 0].map((shown) => {
      const scene = tower(2); scene.air3d = true; S.showStorey(scene, shown);
      const sim = S.createSim(scene), s3 = S3.create3(scene, sim, {}), air3 = { view: (st) => (st.live ? S3.view3(s3) : null) };
      const J = S.joinStoreys(scene, sim, air3), other = S.storeySims(scene, sim)[1 - shown].sim;
      const cells = J.links[0][shown === 1 ? 'cu' : 'cl'], levels = [...new Set(cells.map((c) => (c / s3.sz) | 0))];
      const cL = q4of(shown === 1 ? other.leakEla : s3.leakEla), cU = q4of(shown === 1 ? s3.leakEla : other.leakEla), a = head / (1 + Math.pow(cL / cU, 1 / 0.65)), N = cL * Math.pow(a / 4, 0.65);
      let net3 = 0; for (const c of s3.indoorCells) net3 += s3.src[c]; net3 *= s3.h * s3.h * s3.h;
      let inWell = 0; for (const c of cells) inWell += s3.src[c]; inWell *= s3.h * s3.h * s3.h;
      const one = s3.stackOne;      // (before the air moves on)
      for (let i = 0; i < 20; i++) { S3.weather3(sim, s3); S.control(s3, S3.DT3); s3.step(S3.DT3); sim.time = s3.time; S.stepStoreys(scene, sim, S3.DT3, air3); }
      let ok = true; for (const c of s3.indoorCells) if (!(s3.T[c] > -40 && s3.T[c] < 60)) ok = false;
      return { shown, levels, top: s3.nzR - 1, n: cells.length, N, got: J.N[0], inWell, net3, ok, time: [s3.time, other.time], one };
    });
    const up = res[0], lo = res[1];
    check('with 3D air on the storey shown, a well in its floor is the lowest cells under it and a well in the floor above is the cells under its ceiling',
      up.levels.join() === '0' && lo.levels.join() === String(lo.top) && up.n > 0 && lo.n === up.n, `${up.n} cells at level ${up.levels.join()} / level ${lo.levels.join()} of 0 to ${lo.top}`);
    check('and the column is the same sum, with the 3D storey\'s own cracks: what comes up the well is in its cells, its sources add up to nothing, and both storeys run on',
      res.every((r) => near(r.got, r.N, 1e-5) && near(r.one, r.N, 1e-5) && Math.abs(r.net3) < 1e-6 && r.ok && near(r.time[0], r.time[1], 1e-12) && r.time[0] > 1) && near(up.inWell, up.N, 1e-4) && near(lo.inWell, -lo.N, 1e-4),
      `${(up.N * 1000).toFixed(2)} L/s with the upper storey in 3D, ${(lo.N * 1000).toFixed(2)} with the lower`);
  }
}

console.log('L25. ducts between storeys');
{
  const S3 = require(path.join(__dirname, '..', 'js', 'scene3.js')), Ducts = require(path.join(__dirname, '..', 'js', 'ducts.js'));
  // A house of these checks: one room, 4.8 by 3.8 m inside and 2.5 m high, on each of two storeys (leaky, over a crawl
  // space, R-19 over the top ceiling, -8.333 C outdoors, no wind). On one storey (the lower unless o.unitOn is 1) an
  // air handler with a supply register, a return grille and a supply duct to the riser's spot; on the other a duct
  // from there to a register. The riser stands on the upper storey. o.retBoth: a return grille on the other storey
  // too, by a second riser; o.retFar: only there. o.farEnd: where the far duct ends, with no register (an open end).
  // o.farNone: no duct on the other storey. o.more(scene, 'home' | 'far'): more on that storey. o.well: stairs.
  const house = (env, o) => {
    o = o || {};
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: -8.333, tinit: 21.111, wind: 0, rhOut: 50, rhIn: 40, mass: 'none', ceiling: 'r19', leak: 'leaky', floor: 'crawl' }, env || {});
    S.addRoom(s, 2, 2, 7, 6, 'stud2x4', 0.2);
    const sc = S.normalize(s), up = o.unitOn === 1;
    const home = () => {
      const unit = S.addDevice(sc, 'ahu', 3, 4, 0, o.unit || {}), sp = Ducts.portPoint(unit, 'S'), rp = Ducts.portPoint(unit, 'R');
      S.addDevice(sc, 'register', 5.5, 3, 0);
      S.addRun(sc, [[sp.x, sp.y], [4.5, 4], [5.5, 3]]);
      S.addRun(sc, [[4.5, 4], [4.6, 5.2]]);
      if (!o.retFar) { S.addDevice(sc, 'register', 2.6, 5.4, 0); S.addRun(sc, [[rp.x, rp.y], [2.6, 5.4]]); }
      if (o.retFar || o.retBoth) S.addRun(sc, [[rp.x, rp.y], [2.6, 3]]);
      if (o.more) o.more(sc, 'home');
    };
    const far = () => {
      if (!o.farNone) {
        if (o.farEnd) S.addRun(sc, [[4.6, 5.2], o.farEnd]);
        else { S.addDevice(sc, 'register', 4, 3, 0); S.addRun(sc, [[4.6, 5.2], [4, 5.2], [4, 3]]); }
      }
      if (o.retFar || o.retBoth) { S.addDevice(sc, 'register', 3.4, 2.6, 0); S.addRun(sc, [[2.6, 3], [3.4, 2.6]]); }
      if (o.more) o.more(sc, 'far');
    };
    (up ? far : home)();
    S.addStorey(sc, sc.walls.slice(0, 4));
    if (o.riser !== false) S.addDevice(sc, 'riser', 4.6, 5.2, 0, o.riserSet || {});
    if (o.retFar || o.retBoth) S.addDevice(sc, 'riser', 2.6, 3, 0);
    (up ? home : far)();
    if (o.well) S.addDevice(sc, 'well', 6.2, 4, 0);
    if (o.shown != null) S.showStorey(sc, o.shown);
    return sc;
  };
  const DT = S.SIM_DT, H = 2.5, F = 0.3048;
  // every storey's solver object, with what each has seen of the others up to date
  const start = (scene) => { const sim = S.createSim(scene); let sts = S.storeySims(scene, sim), passes = 0; while (sim.redo && passes++ < 4) { S.rasterize(scene, sim); sts = S.storeySims(scene, sim); } return { sim, sts, lo: sts[0].sim, up: sts.length > 1 ? sts[1].sim : null, passes }; };
  const tick = (scene, sim, n) => { for (let i = 0; i < n; i++) { S.applyWeather(scene, sim); S.control(sim, DT); sim.step(DT); if (sim.redo) S.rasterize(scene, sim); S.stepStoreys(scene, sim, DT); } };
  const flows = (sys) => sys.sup.terms.map((t) => t.Q).concat(sys.ret.terms.map((t) => t.Q), [sys.Q]);
  const same = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
  const netSrc = (o) => { let s = 0; for (let c = 0; c < o.src.length; c++) s += o.src[c]; return s * o.dx * o.dx * o.depth; };
  const q4of = (ela) => ela * 1e-4 * Math.sqrt(8 / AIR.rho);
  const pOf = (q, leak4) => 4 * Math.pow(q / leak4, 1 / 0.65);      // Pa across cracks that pass q
  const roomComp = (o) => o.comp[o.closedComps[0][0]];
  const cfm = (q) => (q * 2118.88).toFixed(0) + ' CFM';
  const far = (sys) => sys.sup.terms.find((t) => t.st !== sys.st);

  // --- one system for the building
  {
    const scene = house({}, { shown: 0 }), { sim, lo, up, passes } = start(scene);
    const nL = lo.ductNet, nU = up.ductNet, sL = nL.systems[0], sU = nU.systems[0];
    check('a riser makes the ducts of two storeys one system, and both storeys\' solver objects solve it the same to the last bit', nL.systems.length === 1 && nU.systems.length === 1 && sL.tall && sU.tall && sL.home && !sU.home && same(flows(sL), flows(sU))
      && sL.sup.terms.length === 2 && sL.sup.terms.map((t) => t.st).sort().join() === '0,1' && near(sL.sup.terms[0].Q + sL.sup.terms[1].Q, sL.Q, 1e-9) && near(sL.ret.terms[0].Q, sL.Q, 1e-9) && passes <= 1 && lo.tallIn.length > 0 && !sim.redo,
      `${cfm(sL.Q)} at the unit: ${cfm(sL.sup.terms.find((t) => t.st === 0).Q)} downstairs, ${cfm(far(sL).Q)} upstairs`);
    // the riser's own run: up through the upper storey to its ceiling, sized for its air, with the bend into it
    const e = nL.edges.find((x) => x.riser), A = Math.PI * e.D * e.D / 4, v = e.Q / A, f = Ducts.friction(v * e.D / Ducts.NU_AIR, Ducts.DUCT_KINDS.metal.rough / e.D);
    const Rhand = (f * (H + F) / e.D + Ducts.K.elbow90) * AIR.rho / 2 / (A * A);
    check('the riser is a run of its own: one storey and the floor long, sized for the air it is built for, with a quarter bend into it', near(e.len, H + F, 1e-12) && e.st === 1 && e.auto && e.D === Ducts.autoSize(e.dq, Ducts.DUCT_KINDS.metal.rough) && near(e.dq, sL.Qr / 2, 1e-12) && near(e.K, Ducts.K.elbow90, 1e-12) && near(e.R, Rhand, 1e-6),
      `${(e.len / 0.3048).toFixed(1)} ft of ${Math.round(e.D / 0.0254)} in duct, ${(e.R * e.Q * e.Q).toFixed(2)} Pa`);
    const drop = (t) => { let p = t.R * t.Q * t.Q; for (let n = t.node; n.parent; n = n.parent.up) p += n.parent.R * n.parent.Q * n.parent.Q; return p; };
    check('and the pressures balance through it: the path to the register upstairs drops as much as the path to the one downstairs', near(drop(far(sL)), sL.dpSupply, 1e-6) && near(drop(sL.sup.terms.find((t) => t.st === 0)), sL.dpSupply, 1e-6) && sL.dpSupply > 1,
      `${sL.dpSupply.toFixed(2)} Pa on the supply side`);
    const a = lo.ducts[0], b = up.ducts[0];
    check('each storey holds its share: the unit where it stands, the other storey a share with no unit, and the two meet at the riser\'s foot', lo.ducts.length === 1 && up.ducts.length === 1 && !a.far && a.unit && b.far && !b.unit && a.tall.supOut.length === 1 && b.tall.supIn.length === 1 && a.tall.supOut[0].pub === b.tall.supIn[0].pub
      && lo.units.length === 1 && up.units.length === 0 && a.supTerms.length === 1 && b.supTerms.length === 1 && b.supEdges.length === 3 && a.supEdges.length === 3 && near(b.supEdges[0].q, far(sL).Q, 1e-12),
      `${a.supEdges.length} runs and ${a.supTerms.length} register downstairs, ${b.supEdges.length} runs and ${b.supTerms.length} register upstairs`);
    // with no stairs, what the upper storey is given goes out through its cracks, and the lower draws as much in
    const Q2 = far(sL).Q, kL = roomComp(lo), kU = roomComp(up), leak4 = q4of(lo.leakEla);
    check('with no stairs, the air sent upstairs goes out through the upper storey\'s cracks and as much comes in through the lower storey\'s: each at the pressure its cracks need for that',
      near(lo.compCrack[kL], Q2, 1e-6) && near(up.compCrack[kU], -Q2, 1e-6) && near(lo.mechLeak, Q2, 1e-6) && near(up.mechLeak, Q2, 1e-6) && near(lo.compP[kL], -pOf(Q2, leak4), 1e-5) && near(up.compP[kU], pOf(Q2, q4of(up.leakEla)), 1e-5) && Math.abs(netSrc(lo)) < 1e-6 && Math.abs(netSrc(up)) < 1e-6,
      `${cfm(Q2)} through each storey's cracks, at ${lo.compP[kL].toFixed(1)} and +${up.compP[kU].toFixed(1)} Pa`);
    check('the loads report counts that air on both storeys', same(Array.from(S.fanLeak(scene, sim)).map((x) => near(x, Q2, 1e-6)), [true, true]));
    // the air on its way
    tick(scene, sim, 300);
    const pub = b.tall.supIn[0].pub, chain = b.supEdges.every((x) => Math.abs(x.tout - (x.ta + (x.tin - x.ta) * x.keep)) < 1e-12), t = b.supTerms[0];
    let srcOk = true; for (const c of t.cells) if (Math.abs(up.srcT[c] - t.temp) > 1e-4) srcOk = false;
    check('the supply air arrives upstairs as it left the storey below, loses a little on the way up the riser and along the duct, and comes out of the register at what is left',
      b.supEdges[0].tin === pub.t && chain && b.supEdges[1].tin === b.supEdges[0].tout && t.temp === b.supEdges[2].tout && srcOk && a.tSupply > pub.t && pub.t > t.temp && t.temp > 22 && near(b.tSupply, pub.t, 1e-12),
      `${a.tSupply.toFixed(2)} C at the unit, ${pub.t.toFixed(2)} C at the riser's foot, ${t.temp.toFixed(2)} C at the register`);
    const u = lo.units[0];
    check('and the unit goes on reading its return air on its own storey', u.senseCells && u.senseCells.length > 0 && !u.viaReturn && near(u.sense, a.tReturn, 0.02), `${u.sense.toFixed(2)} C`);
  }

  // --- return air through a riser, and what it carries
  {
    const scene = house({}, { shown: 0, retBoth: true, more: (sc, which) => { if (which === 'far') S.addDevice(sc, 'person', 5.5, 5, 0, { co2: 0.05 }); } }), { sim, lo, up } = start(scene);
    const a = lo.ducts[0], b = up.ducts[0], sL = lo.ductNet.systems[0];
    tick(scene, sim, 400);
    const mean = (o, cells, f) => { let s = 0; for (const c of cells) s += o[f][c]; return s / cells.length; };
    const tL = a.retTerms[0], tU = b.retTerms[0], pin = a.tall.retIn[0];
    const cL = mean(lo, tL.cells, 'co2'), cU = mean(up, tU.cells, 'co2'), want = (tL.q * cL + pin.q * pin.pub.c) / (tL.q + pin.q);
    let reach = true; for (const c of a.supTerms[0].cells) if (!(lo.srcC[c] > 0) || Math.abs(lo.srcC[c] - a.tall.mix.c) > 1e-3 * a.tall.mix.c) reach = false;
    for (const c of b.supTerms[0].cells) if (Math.abs(up.srcC[c] - a.tall.mix.c) > 1e-3 * a.tall.mix.c) reach = false;
    check('a return grille upstairs sends its air down a second riser: the unit takes the two returns in by their flows', sL.ret.terms.length === 2 && a.tall.retIn.length === 1 && b.tall.retOut.length === 1 && a.tall.retIn[0].pub === b.tall.retOut[0].pub && near(tL.q + pin.q, a.Q, 1e-9) && near(pin.q, tU.q, 1e-9),
      `${cfm(tL.q)} from downstairs, ${cfm(pin.q)} from upstairs`);
    check('what the return air carries comes with it: CO2 from a person upstairs reaches the unit, and goes out again at the registers of both storeys', cU > 1 && near(pin.pub.c, cU, 0.05) && near(a.tall.mix.c, want, 0.02) && reach && a.tall.mix.c > 1,
      `${cU.toFixed(0)} ppm over outdoors at the grille upstairs, ${cL.toFixed(0)} downstairs, ${a.tall.mix.c.toFixed(0)} in the supply air`);
  }
  {
    const scene = house({}, { shown: 0, retFar: true }), { sim, lo } = start(scene);
    tick(scene, sim, 200);
    const a = lo.ducts[0], u = lo.units[0];
    check('a unit whose return air all comes from another storey reads that air as it arrives', a.retTerms.length === 0 && a.tall.retIn.length === 1 && u.viaReturn === a && near(u.sense, a.tReturn, 1e-3) && a.tReturn > 15 && a.tReturn < 30, `${u.sense.toFixed(2)} C`);
  }

  // --- stairs: the air goes back through them
  {
    const scene = house({ tout: 21.111 }, { shown: 0, well: true }), { sim, lo, up } = start(scene);
    const Q2 = far(lo.ductNet.systems[0]).Q, kL = roomComp(lo), kU = roomComp(up), before = [lo.mechLeak, up.mechLeak, lo.compP[kL]];
    const J = S.joinStoreys(scene, sim);
    let crk = 0; for (const o of [lo, up]) for (let c = 0; c < o.crk.length; c++) crk += Math.abs(o.crk[c]);
    check('with stairs and no weather, what the duct sends upstairs comes back down the stairs: none of it through the cracks, and no pressure on either storey',
      near(J.wells[0].through, -Q2, 1e-6) && lo.mechLeak < 1e-9 && up.mechLeak < 1e-9 && Math.abs(lo.compP[kL]) < 1e-6 && Math.abs(up.compP[kU]) < 1e-6 && crk * lo.dx * lo.dx * lo.depth < 1e-7 && Math.abs(netSrc(lo)) < 1e-6 && Math.abs(netSrc(up)) < 1e-6 && near(before[0], Q2, 1e-6),
      `${cfm(-J.wells[0].through)} going down, of ${cfm(Q2)} sent up`);
    check('and the loads report leaves it out of both storeys\' leak air', S.fanLeak(scene, sim)[0] < 1e-9 && S.fanLeak(scene, sim)[1] < 1e-9);
    S.unjoin(lo); S.unjoin(up);
    check('taken out again, each storey is as its own layout settled it', near(lo.mechLeak, before[0], 1e-12) && near(up.mechLeak, before[1], 1e-12) && near(lo.compP[kL], before[2], 1e-12));
  }
  {
    const scene = house({}, { shown: 0, well: true }), { sim, lo, up } = start(scene);
    const Q2 = far(lo.ductNet.systems[0]).Q, J = S.joinStoreys(scene, sim);
    check('in the cold, the stairs carry both: the air the weights draw up, less what the duct sends up and must come back down', J.up[0] > 1e-3 && near(J.wells[0].through, J.up[0] - Q2, 1e-6) && lo.mechLeak < 1e-6 && up.mechLeak < 1e-6 && near(lo.stackOne, Math.abs(J.N[0]), 1e-9),
      `${cfm(J.up[0])} up by the weights, ${cfm(Q2)} down for the duct: ${cfm(-J.wells[0].through)} going down`);
    tick(scene, sim, 100);
    const T = (o) => { let s = 0; for (const c of o.indoorCells) s += o.T[c]; return s / o.indoorCells.length; };
    check('and both storeys run on with it', T(lo) > 10 && T(lo) < 35 && T(up) > 10 && T(up) < 35 && near(sts2time(scene, sim), sim.time, 1e-12), `${T(lo).toFixed(1)} C downstairs, ${T(up).toFixed(1)} C upstairs`);
    function sts2time(sc, sm) { return S.storeySims(sc, sm)[1].sim.time; }
  }
  {
    // a fan that only takes air out, upstairs, with stairs and no weather: both storeys' cracks feed it
    const scene = house({ tout: 21.111 }, { shown: 0, riser: false, farNone: true, well: true, more: (sc, which) => { if (which === 'far') S.addDevice(sc, 'exhaust', 6.6, 5.7, 0); } }), { sim, lo, up } = start(scene);
    const kU = roomComp(up), kL = roomComp(lo), given = up.compForced[kU], alone = up.mechLeak, J = S.joinStoreys(scene, sim), leak4 = q4of(lo.leakEla);
    check('a fan upstairs that only takes air out draws through the cracks of both storeys when stairs join them: half through each, the lower half coming up the stairs, at the pressure half of it needs',
      given < -0.01 && near(alone, -given, 1e-6) && near(J.fanN[0], -given / 2, 1e-5) && near(J.fanN[1], -given / 2, 1e-5) && near(J.wells[0].through, -given / 2, 1e-5) && near(lo.mechLeak, -given / 2, 1e-5) && near(up.mechLeak, -given / 2, 1e-5)
      && near(lo.compP[kL], -pOf(-given / 2, leak4), 1e-4) && near(up.compP[kU], -pOf(-given / 2, leak4), 1e-4),
      `${cfm(-given)} taken out: ${cfm(J.wells[0].through)} up the stairs, ${lo.compP[kL].toFixed(2)} Pa on both storeys`);
  }
  {
    const scene = house({ tout: 21.111, leak: 'none' }, { shown: 0, well: true }), { sim, lo, up } = start(scene);
    const Q2 = far(lo.ductNet.systems[0]).Q, J = S.joinStoreys(scene, sim);
    check('in an airtight building the stairs are the only way back, and all of it goes that way', near(J.wells[0].through, -Q2, 1e-6) && Math.abs(netSrc(lo)) < 1e-6 && Math.abs(netSrc(up)) < 1e-6, `${cfm(-J.wells[0].through)} going down`);
  }

  // --- a riser that is blocked, or has a duct on one storey only; a building with none
  {
    const one = (() => { const sc = house({}, { shown: 0, farNone: true, riser: false }); S.removeStorey(sc, 1); const sim = S.createSim(sc); return flows(sim.ductNet.systems[0]); })();
    const shut = house({}, { shown: 0, riserSet: { on: false } }), a = start(shut);
    check('a riser that is switched off is blocked: the storeys\' ducts are apart, and the unit\'s storey is as a building of one storey with the same ducts, to the last bit',
      a.lo.ductNet.systems.length === 1 && !a.lo.ductNet.systems[0].tall && !a.lo.ducts[0].tall && a.up.ductNet.systems.length === 0 && a.up.ducts.length === 0 && same(flows(a.lo.ductNet.systems[0]), one) && a.lo.tallIn === '' && !a.sim.redo);
    // blocked while the building runs: the storey that is not shown lets go of its share too
    const live = house({}, { shown: 1 }), d = start(live), had = !!d.lo.ducts[0].tall && d.up.ducts.length === 1;
    live.devices.find((x) => x.kind === 'riser').on = false;
    S.rasterize(live, d.sim); S.storeySims(live, d.sim);
    if (d.sim.redo) S.rasterize(live, d.sim);
    const lo2 = S.storeySims(live, d.sim)[0].sim;
    check('a riser blocked while the building runs: the storey below lets go of its share too, and is as one storey again', had && lo2 === d.lo && !lo2.ducts[0].tall && lo2.tallIn === '' && same(flows(lo2.ductNet.systems[0]), one) && d.sim.ducts.length === 0 && !d.sim.redo);
    const half = house({}, { shown: 0, farNone: true }), b = start(half);
    check('a riser with a duct on one storey only joins nothing, and says so', !b.lo.ductNet.systems[0].tall && same(flows(b.lo.ductNet.systems[0]), one) && b.lo.ductNet.warnings.some((w) => /riser has a duct on one storey only/.test(w)) && b.up.ductNet.warnings.some((w) => /riser has a duct on one storey only/.test(w)));
    const none = house({}, { shown: 0, riser: false }), c = start(none);
    check('with no riser, two storeys\' ducts have nothing to do with each other', c.lo.ductNet.tall === null && same(flows(c.lo.ductNet.systems[0]), one) && c.up.ductNet.systems.length === 0 && c.passes === 0);
  }

  // --- the storeys keep each other up to date
  {
    // the far duct ends in the middle of the outside wall, with no register: an open end with no air to work on
    const scene = house({}, { shown: 1, farEnd: [4.6, 6.0] }), { sim, lo, up, passes } = start(scene);
    const sL = lo.ductNet.systems[0], sU = up.ductNet.systems[0];
    check('a duct end that is buried in a wall upstairs passes no air, and the storey below knows it: the same answer on both', far(sU).open === false && far(sL).open === false && far(sL).Q === 0 && same(flows(sL), flows(sU)) && near(sL.sup.terms.find((t) => t.st === 0).Q, sL.Q, 1e-9) && !sim.redo,
      `${cfm(sL.Q)}, all of it downstairs; ${passes} more ${passes === 1 ? 'pass' : 'passes'} for the storey shown`);
    const open = house({}, { shown: 1, farEnd: [4.6, 5.6] }), o2 = start(open);
    check('the same end out in the room blows there', far(o2.lo.ductNet.systems[0]).Q > 0.01 && same(flows(o2.lo.ductNet.systems[0]), flows(o2.up.ductNet.systems[0])) && o2.up.ducts[0].supTerms.length === 1, cfm(far(o2.lo.ductNet.systems[0]).Q));
  }
  {
    // a VAV box on the duct upstairs: its thermostat is the upper storey's, the unit below holds its supply air
    const scene = house({}, { shown: 0, more: (sc, which) => { if (which === 'far') S.addDevice(sc, 'vav', 4.3, 5.2, 0, { qmax: 0.12 }); } }), { sim, lo, up } = start(scene);
    const box = up.units.find((x) => x.box), bL = lo.ductNet.systems[0].boxes[0], bU = up.ductNet.systems[0].boxes[0];
    check('a VAV box upstairs is the upper storey\'s: its thermostat runs there, the unit below holds its supply air at a setting, and both storeys solve for the air the box asks for',
      !!box && box.tall && lo.units.length === 1 && lo.units[0].sat != null && lo.ductNet.systems[0].boxes.length === 1 && !bL.here && bU.here && near(bL.target, 0.12, 1e-12) && near(bL.Q, 0.12, 2e-3) && bL.Q === bU.Q,
      `${cfm(bL.Q)} through the box`);
    box.q = 0.05; S.rasterize(S.storeySims(scene, sim)[1].scene, up);
    S.storeySims(scene, sim);
    const stale = sim.redo;
    if (sim.redo) S.rasterize(scene, sim);
    S.storeySims(scene, sim);
    const b2 = lo.ductNet.systems[0].boxes[0], b3 = up.ductNet.systems[0].boxes[0];
    check('when the box asks for less, the storey of the unit is told to solve again, and does: the same air on both', stale === true && !sim.redo && near(b2.target, 0.05, 1e-12) && near(b2.Q, 0.05, 2e-3) && b2.Q === b3.Q, `${cfm(b2.Q)} through the box`);
  }

  // --- the unit upstairs
  {
    const scene = house({}, { shown: 1, unitOn: 1 }), { sim, lo, up } = start(scene);
    const sU = up.ductNet.systems[0], a = up.ducts[0], b = lo.ducts[0];
    tick(scene, sim, 200);
    check('with the unit upstairs the air comes down the riser: the riser\'s run is the upper storey\'s, and the storey below takes the air in at its foot',
      sU.home && sU.tall && !a.far && b.far && a.supEdges.length === 4 && b.supEdges.length === 2 && a.tall.supOut.length === 1 && b.tall.supIn.length === 1 && b.supEdges[0].tin === a.tall.supOut[0].pub.t && b.supTerms[0].temp > 22 && same(flows(sU), flows(lo.ductNet.systems[0])),
      `${cfm(b.supTerms[0].q)} at ${b.supTerms[0].temp.toFixed(2)} C downstairs`);
  }

  // --- a saved file, and a riser of a chosen size
  {
    const scene = house({}, { shown: 0, riserSet: { size: 0.2032, ins: 'r8' } }), a = start(scene);
    const again = S.normalize(JSON.parse(JSON.stringify(scene))), b = start(again);
    const r = S.storeyPlan(again, 1).devices.find((d) => d.kind === 'riser'), e = b.lo.ductNet.edges.find((x) => x.riser);
    check('a riser keeps its size and its wrap in a saved file, and the building opens with the same air in every duct', !!r && r.size === 0.2032 && r.ins === 'r8' && !e.auto && e.D === 0.2032 && same(flows(a.lo.ductNet.systems[0]), flows(b.lo.ductNet.systems[0])) && S.hasRiser(again));
  }

  // --- 3D air on the storey shown
  {
    const res = [1, 0].map((shown) => {
      const scene = house({}, { shown });
      scene.air3d = true;
      const sim = S.createSim(scene);
      let s3 = S3.create3(scene, sim, {});
      S.storeySims(scene, sim);
      let passes = 0;
      while (sim.redo && passes++ < 4) { S.rasterize(scene, sim); s3 = S3.create3(scene, sim, {}); S.storeySims(scene, sim); }
      const other = S.storeySims(scene, sim)[1 - shown].sim, air3 = { view: (st) => (st.live ? S3.view3(s3) : null) };
      const sys = s3.ductNet.systems[0], sh = s3.ducts[0], oth = other.ducts[0], t3 = sh.supTerms[0];
      let into = 0; for (const c of t3.cells) into += s3.src[c]; into *= s3.h ** 3;
      const levels = [...new Set(Array.from(t3.cells).map((c) => (c / s3.sz) | 0))];
      for (let i = 0; i < 80; i++) { S3.weather3(sim, s3); S.control(s3, S3.DT3); s3.step(S3.DT3); sim.time = s3.time; S.stepStoreys(scene, sim, S3.DT3, air3); }
      const up = shown === 1 ? sh : oth;
      return { shown, far: sh.far, othFar: oth.far, same: same(flows(sys), flows(other.ductNet.systems[0])), q: t3.q, into, levels, top: s3.nzR - 1, temp: up.supTerms[0].temp, pubSame: (shown === 1 ? sh.tall.supIn[0].pub : sh.tall.supOut[0].pub) === (shown === 1 ? oth.tall.supOut[0].pub : oth.tall.supIn[0].pub), time: [s3.time, other.time], passes };
    });
    const a = res[0], b = res[1];
    check('with 3D air on the upper storey, its share of the ducts is in the 3D air: the register in the ceiling, with the air the building\'s one solve gives it', a.far && !a.othFar && a.same && a.pubSame && near(a.into, a.q, 1e-5) && a.levels.join() === String(a.top) && a.temp > 22 && near(a.time[0], a.time[1], 1e-12),
      `${cfm(a.q)} at ${a.temp.toFixed(1)} C from the ceiling`);
    check('with 3D air on the storey of the unit, the unit runs in the 3D air and the storey above gets its air as before', !b.far && b.othFar && b.same && b.pubSame && b.temp > 22 && near(b.time[0], b.time[1], 1e-12), `${b.temp.toFixed(1)} C at the register upstairs`);
  }
}




console.log('L26. the example of a house on two storeys');
{
  // The house of the Examples list: a living room, a kitchen and the air handler's closet below; two bedrooms, a
  // bathroom and the landing above; one air handler, a supply riser, stairs, and the only return grille downstairs.
  // What its note tells the reader to expect is held here: the air comes back down the stairs, the bedrooms run
  // warmer than the living room until the riser's duct is throttled, and with the stairs shut the air sent up goes
  // out through the cracks upstairs.
  const DT = S.SIM_DT, ex = S.EXAMPLES.find((e) => e.id === 'twostorey');
  const make = (change) => { const raw = ex.build(); if (change) change(raw, raw.storeys[1]); return S.normalize(raw); };
  const start = (scene) => { const sim = S.createSim(scene); let sts = S.storeySims(scene, sim), passes = 0; while (sim.redo && passes++ < 4) { S.rasterize(scene, sim); sts = S.storeySims(scene, sim); } return { sim, sts, lo: sts[0].sim, up: sts[1].sim }; };
  const cfm = (q) => (q * 2118.88).toFixed(0) + ' CFM', degF = (k) => (k * 1.8).toFixed(1) + ' F';
  const upOf = (sys) => sys.sup.terms.filter((t) => t.st === 1).reduce((a, t) => a + t.Q, 0);
  // the sensors of a storey, by name: the air where each sits
  const sensors = (st) => { const out = {}; for (const d of st.scene.devices) if (d.kind === 'sensor') out[d.name] = st.sim.T[st.sim.cellAt(d.x, d.y)]; return out; };
  const run = (scene, sim, hours) => {
    let dt = 5;
    while (sim.time < hours * 3600) {
      S.ffBegin(sim, dt, scene); S.ffStoreys.begin(scene, sim, dt);
      for (let k = 0; k < S.FF_SPIN; k++) { sim.step(DT); sim.addMean(); S.ffStoreys.spin(scene, sim); }
      const used = dt; dt = Math.min(S.ffEnd(sim, used), S.ffStoreys.end(scene, sim, used));
      if (sim.redo) S.rasterize(scene, sim);
    }
    const sts = S.storeySims(scene, sim);
    return Object.assign(sensors(sts[0]), sensors(sts[1]));
  };

  // --- as it opens
  const scene = make(), { sim, sts, lo, up } = start(scene);
  const names = (st) => st.sim.rooms.map((r, i) => S.roomName(st.scene, st.sim, i)).sort().join(', ');
  check('it opens on the first floor of two storeys, with every room named: three rooms below, four above',
    S.storeyCount(scene) === 2 && S.storeyNow(scene) === 0 && names(sts[0]) === 'Closet, Kitchen, Living room' && names(sts[1]) === 'Bathroom, Bedroom 1, Bedroom 2, Landing' && scene.note.length > 400 && scene.note.length <= 1200,
    `${names(sts[0])} | ${names(sts[1])}; a note of ${scene.note.length} characters`);
  {
    // the start: the air of an open doorway between two rooms is indoor air like the rooms' (the landing has three such doors)
    const inHouse = (o, c) => { const x = ((c % o.nx) + 0.5) * o.dx, y = (((c / o.nx) | 0) + 0.5) * o.dx; return x > 2.7 && x < 10.5 && y > 1.5 && y < 6.7; };
    let ways = 0, off = 0;
    for (const o of [lo, up]) for (let c = 0; c < o.n; c++) if (!o.solid[c] && inHouse(o, c)) { if (o.roomOf[c] < 0) ways++; if (o.T[c] !== scene.env.tinit) off++; }
    check('at the start all the air in the house is at the start temperature, in the open doorways between rooms too', ways >= 30 && off === 0, `${ways} cells of air in doorways, ${off} of all the air cells at another temperature`);
  }
  const sys = lo.ductNet.systems[0], sysU = up.ductNet.systems[0], flows = (y) => y.sup.terms.map((t) => t.Q).concat(y.ret.terms.map((t) => t.Q), [y.Q]);
  const Qup = upOf(sys), same = flows(sys).every((q, i) => q === flows(sysU)[i]);
  check('one air handler for both storeys: one system, no warning on either storey, three registers on each, every one with air, and both storeys work out the same air to the last bit',
    lo.ductNet.systems.length === 1 && up.ductNet.systems.length === 1 && sys.home && sys.tall && !sysU.home && sysU.tall && lo.ductNet.warnings.length === 0 && up.ductNet.warnings.length === 0
      && sys.sup.terms.filter((t) => t.st === 0).length === 3 && sys.sup.terms.filter((t) => t.st === 1).length === 3 && sys.ret.terms.length === 1 && sys.ret.terms[0].st === 0 && sys.sup.terms.every((t) => t.Q > 0.02) && same && near(sys.sup.terms.reduce((a, t) => a + t.Q, 0), sys.Q, 1e-9),
    `${cfm(sys.Q)} at the unit, ${cfm(Qup)} of it up the riser; registers ${sys.sup.terms.map((t) => (t.st === 1 ? 'up ' : '') + (t.Q * 2118.88).toFixed(0)).join(', ')}`);
  const J = S.joinStoreys(scene, sim), W = J.wells[0], stack = J.N[0];
  check('the air sent up comes back down the stairs, less what the cold draws up them: nothing of it through the cracks, and no pressure on either storey',
    J.wells.length === 1 && near(W.through, stack - Qup, 1e-6) && stack > 0 && W.through < -0.8 * Qup && lo.mechLeak < 1e-6 && up.mechLeak < 1e-6 && lo.compP.every((p) => Math.abs(p) < 1e-4) && up.compP.every((p) => Math.abs(p) < 1e-4),
    `${cfm(-W.through)} going down: ${cfm(Qup)} sent up, ${cfm(stack)} drawn up by the cold`);
  // the loads report sizes the unit of the example: its heating covers the winter day of the report
  const rep = Loads.report(scene, sim, {});
  check('the loads report has all seven rooms, and the air handler covers the heat the house loses on the report\'s winter day', rep.rooms.length === 7 && rep.heat.total > 3000 && rep.heat.total < 5275 && rep.rooms.filter((r) => r.storey === 1).length === 4,
    `${rep.heat.total.toFixed(0)} W lost, 5275 W of heating`);

  // --- what the note says happens
  const base = run(scene, sim, 10), warm = Math.min(base['Bedroom 1'], base['Bedroom 2']) - base['Living room'], warmest = Math.max(base['Bedroom 1'], base['Bedroom 2'], base.Landing) - base['Living room'];
  check('as built, after ten hours: the living room is at its setting and the bedrooms are about 2 F warmer', near(base['Living room'], 21.111, 0.01) && warm > 1.5 / 1.8 && warmest < 2.6 / 1.8 && sim.units[0].out < 5275 && sim.units[0].out > 3000,
    `living room ${(base['Living room'] * 1.8 + 32).toFixed(1)} F; bedrooms ${degF(warm)} to ${degF(warmest)} warmer; the unit gives ${sim.units[0].out.toFixed(0)} W`);
  {
    const sc2 = make((raw, upper) => { upper.ducts[0].damper = 65; }), s2 = start(sc2), Qup2 = upOf(s2.lo.ductNet.systems[0]);
    const t = run(sc2, s2.sim, 10), off = ['Bedroom 1', 'Bedroom 2', 'Landing'].map((k) => t[k] - t['Living room']);
    check('with the damper of the riser\'s duct at 65%, less air goes up and the two storeys stay within about 1 F of each other', Qup2 < 0.85 * Qup && Qup2 > 0.5 * Qup && near(t['Living room'], 21.111, 0.01) && off.every((d) => Math.abs(d) < 1.1 / 1.8),
      `${cfm(Qup2)} up the riser, against ${cfm(Qup)}; bedrooms and landing ${off.map((d) => (d * 1.8).toFixed(1)).join(', ')} F from the living room`);
  }
  {
    // the stairs shut: nothing has run yet, the pressures and the leak air say it all
    const sc3 = make((raw, upper) => { upper.devices.find((d) => d.kind === 'well').on = false; }), s3 = start(sc3), Q3 = upOf(s3.lo.ductNet.systems[0]);
    const J3 = S.joinStoreys(sc3, s3.sim), kL = s3.lo.compP.findIndex((p) => Math.abs(p) > 1), kU = s3.up.compP.findIndex((p) => Math.abs(p) > 1);
    const rep3 = Loads.report(sc3, s3.sim, {});
    check('with the stairs shut the air sent up is pushed out through the cracks upstairs and as much is drawn in downstairs: the first floor below outdoors, the second above, and the report\'s heat loss well up',
      J3.wells.length === 0 && near(s3.lo.mechLeak, Q3, 1e-6) && near(s3.up.mechLeak, Q3, 1e-6) && s3.lo.compP[kL] < -5 && s3.up.compP[kU] > 5 && rep3.heat.total > 1.5 * rep.heat.total,
      `${cfm(Q3)} through each storey's cracks; ${s3.lo.compP[kL].toFixed(0)} Pa below, +${s3.up.compP[kU].toFixed(0)} Pa above; the report's winter loss ${rep3.heat.total.toFixed(0)} W against ${rep.heat.total.toFixed(0)}`);
  }
}



console.log('L27. heat through the floor between two storeys');
{
  const S3 = require(path.join(__dirname, '..', 'js', 'scene3.js')), Report = require(path.join(__dirname, '..', 'js', 'report.js'));
  // One room, 4.8 by 3.8 m inside (18.24 m2) and 2.5 m high, on each of n storeys. Nothing leaks, nothing is under
  // the lowest floor, R-19 over the top ceiling with no roof drawn (it loses to the outdoor air), and no heat is
  // stored but in the air and the walls. o.heat: the storeys that have a heater on a thermostat; o.well: a well of
  // 1 m by 3 m in the floor of every storey but the lowest. The scene comes back showing the top storey.
  const tower = (n, env, o) => {
    o = o || {};
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: 20, tinit: 20, wind: 0, rhOut: 50, rhIn: 40, mass: 'none', ceiling: 'r19', leak: 'none', floor: 'none' }, env || {});
    s.roof = { kind: 'none' };
    S.addRoom(s, 2, 2, 7, 6, 'stud2x4', 0.2);
    const sc = S.normalize(s), heat = (k) => { if (o.heat && o.heat[k]) S.addDevice(sc, 'heater', 5.5, 4, 0, { power: 3000, tstat: true, setpoint: 21.111 }); };
    heat(0);
    for (let k = 1; k < n; k++) { S.addStorey(sc, sc.walls.slice(0, 4)); heat(k); if (o.well) S.addDevice(sc, 'well', 3.2, 4, 0); }
    return sc;
  };
  const DT = S.SIM_DT, A = 4.8 * 3.8, films = 2 / FILM_STILL, LABEL = 1 / FILM_STILL + 1 / (FILM_STILL + FILM_PER_SPEED * 5.5);
  const meanT = (o) => { let t = 0; for (const c of o.indoorCells) t += o.T[c]; return t / o.indoorCells.length; };
  const setT = (o, t) => { for (const c of o.indoorCells) o.T[c] = t; };

  // --- (a) the floors of the list, by hand: the layers add up, and between joists a tenth of the floor is wood
  const rSub = 0.0191 / 0.115, rDry = 0.0127 / 0.16, rAir = 0.17, rWood = 0.235 / 0.115, rBatt = 0.235 / 0.0389;
  const joists = (fill) => 1 / (0.9 / (LABEL + rSub + fill + rDry) + 0.1 / (LABEL + rSub + rWood + rDry)) - LABEL;
  const rFramed = joists(rAir), rBatts = joists(rBatt), rConc = 0.1524 / 1.4, U = 1 / (rFramed + films);
  check('the floors of the list by hand: joists with a subfloor and a drywall ceiling R-2.6, the same filled with batts R-31, a 6 in slab R-0.6; air to air with a still film on each face',
    near(S.betweenRsi({}), rFramed, 1e-9) && near(S.betweenRsi({ between: 'batts' }), rBatts, 1e-9) && near(S.betweenRsi({ between: 'concrete' }), rConc, 1e-9)
    && near(S.betweenU({}), U, 1e-9) && near(S.betweenU({ between: 'batts' }), 1 / (rBatts + films), 1e-9) && near(S.betweenU({ between: 'concrete' }), 1 / (rConc + films), 1e-9),
    `R ${rFramed.toFixed(3)}, ${rBatts.toFixed(3)}, ${rConc.toFixed(3)} m2K/W; U ${U.toFixed(3)}, ${(1 / (rBatts + films)).toFixed(3)}, ${(1 / (rConc + films)).toFixed(3)} W/m2K`);
  check('an R-value that is typed is used as it is, within its range; with none typed, or a kind that is not in the list, it is the joists',
    near(S.betweenU({ between: 'set', betweenR: 2 }), 1 / (2 + films), 1e-12) && near(S.betweenRsi({ between: 'set', betweenR: 100 }), 17.6, 1e-12) && near(S.betweenRsi({ between: 'set' }), rFramed, 1e-9)
    && near(S.betweenRsi({ between: 'marble' }), rFramed, 1e-9) && S.betweenKey({ between: 'marble' }) === 'framed' && S.betweenKey({}) === 'framed', '');

  // --- (b) what passes right now: U x the floor both storeys have x how much warmer the one is
  {
    const scene = tower(2), sim = S.createSim(scene), sts = S.storeySims(scene, sim), lo = sts[0].sim;
    setT(sim, 30);
    const J = S.joinStoreys(scene, sim), sl = J.slabs[0], rU = S.roomStats(scene, sim, 0), rL = S.roomStats(sts[0].scene, lo, 0);
    check('a room at 30 C over a room at 20 C, 18.24 m2 of floor between them: U x area x 10 K goes down through it',
      J.slabs.length === 1 && near(sl.area, A, 1e-9) && near(sl.up, -U * A * 10, 1e-6) && lo.upCells.length === 1824 && sim.dnCells.length === 1824 && lo.dnCells.length === 0 && sim.upCells.length === 0,
      `${(-sl.up).toFixed(1)} W down; by hand ${(U * A * 10).toFixed(1)} W`);
    check('and the rooms read it: the upper one losing that through its floor, the lower one gaining it through its ceiling',
      near(rU.storeyDown, -U * A * 10, 1e-6) && rU.storeyUp === 0 && near(rL.storeyUp, U * A * 10, 1e-6) && rL.storeyDown === 0, `${rU.storeyDown.toFixed(1)} W and ${rL.storeyUp.toFixed(1)} W`);
    // another floor: nothing has to be put in again
    scene.env.between = 'concrete';
    const J2 = S.joinStoreys(scene, sim);
    scene.env.between = 'set'; scene.env.betweenR = 2;
    const J3 = S.joinStoreys(scene, sim);
    check('a concrete slab passes twice as much, a floor of R 2 a third: the floor chosen is the one that counts at the next step',
      near(J2.slabs[0].up, -(1 / (rConc + films)) * A * 10, 1e-6) && near(J3.slabs[0].up, -(1 / (2 + films)) * A * 10, 1e-6), `${(-J2.slabs[0].up).toFixed(1)} W and ${(-J3.slabs[0].up).toFixed(1)} W`);
  }
  {
    // stairs: no floor where the well is open
    const scene = tower(2, {}, { well: true }), sim = S.createSim(scene);
    const open = S.joinStoreys(scene, sim).slabs[0].area;
    scene.devices.find((d) => d.kind === 'well').on = false; S.rasterize(scene, sim);
    const shut = S.joinStoreys(scene, sim).slabs[0].area;
    check('where a well of 1 m by 3 m is open there is no floor: 15.24 m2 pass heat; with the well shut, all 18.24 m2', near(open, A - 3, 1e-9) && near(shut, A, 1e-9), `${open.toFixed(2)} m2, ${shut.toFixed(2)} m2`);
  }
  {
    // an upper storey over a part of the one below
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: 20, tinit: 20, wind: 0, mass: 'none', leak: 'none', floor: 'none' });
    s.roof = { kind: 'none' };
    const a = S.addRoom(s, 2, 2, 7, 6, 'stud2x4', 0.2); S.addRoom(s, 7, 2, 11, 6, 'stud2x4', 0.2);
    const scene = S.normalize(s);
    S.addStorey(scene, scene.walls.slice(0, 4));
    const sim = S.createSim(scene), lo = S.storeySims(scene, sim)[0].sim;
    void a;
    setT(sim, 30);
    const J = S.joinStoreys(scene, sim), rB = lo.roomOf[lo.cellAt(9, 4)];
    let inB = 0; for (const c of lo.upCells) if (lo.roomOf[c] === rB) inB++;
    check('an upper storey over one of two rooms: only the room it stands on has it above its ceiling', lo.rooms.length === 2 && near(J.slabs[0].area, A, 1e-9) && inB === 0 && S.roomStats(S.storeySims(scene, sim)[0].scene, lo, rB).storeyUp === 0,
      `${J.slabs[0].area.toFixed(2)} m2 of ${(lo.indoorCells.length * 0.01).toFixed(2)} m2 below`);
  }
  {
    // three storeys: the middle one has a floor under it and a floor over it
    const scene = tower(3); S.showStorey(scene, 1);
    const sim = S.createSim(scene), sts = S.storeySims(scene, sim);
    setT(sts[0].sim, 20); setT(sim, 24); setT(sts[2].sim, 30);
    const J = S.joinStoreys(scene, sim), r = S.roomStats(scene, sim, 0);
    check('three storeys at 20, 24 and 30 C: the middle one gains through its ceiling what 6 K sends down and loses through its floor what 4 K does',
      J.slabs.length === 2 && near(J.slabs[0].up, -U * A * 4, 1e-6) && near(J.slabs[1].up, -U * A * 6, 1e-6) && near(r.storeyUp, U * A * 6, 1e-6) && near(r.storeyDown, -U * A * 4, 1e-6) && sim.upCells.length === 1824 && sim.dnCells.length === 1824,
      `${r.storeyUp.toFixed(1)} W in from above, ${(-r.storeyDown).toFixed(1)} W out below`);
  }

  // --- (c) the books: what one storey gives up through the floor is what the other gets, joule for joule
  // Each side counts what it gave with the other's temperature held still (upJ, dnJ); what does not agree is handed
  // back as the same small change of temperature on both sides. Here the storeys are stepped by hand, so the count
  // can be read before it is handed over.
  const vol = (o) => o.dx * o.dx * o.depth;
  const counted = (lo, hi) => { let a = 0, b = 0; for (const c of lo.upCells) a += lo.upJ[c]; for (const c of hi.dnCells) b += hi.dnJ[c]; return [a * vol(lo), b * vol(hi)]; };
  const airE = (o) => { let e = 0; for (const c of o.indoorCells) e += o.T[c] * o.rhoCp[c] * o.wz[c]; return e * vol(o); };
  // (hand the count over, and return [what the lower storey gave net of what it was handed back, what the upper got, how much was handed back])
  const handOver = (scene, sim, lo, hi) => {
    const [jl, jh] = counted(lo, hi), el = airE(lo), eh = airE(hi);
    S.joinStoreys(scene, sim);
    const bl = airE(lo) - el, bh = airE(hi) - eh;
    return [jl - bl, -jh + bh, Math.abs(bl) + Math.abs(bh)];
  };
  {
    // short steps: a cold day, the upper storey starts warm, both are moving
    const scene = tower(2, { tout: 0 }), sim = S.createSim(scene), sts = S.storeySims(scene, sim), lo = sts[0].sim;
    setT(sim, 30);
    S.joinStoreys(scene, sim);
    let gave = 0, got = 0, back = 0, byTemps = 0, w0 = U * A * (meanT(lo) - meanT(sim));
    for (let i = 0; i < 2000; i++) {
      S.applyWeather(scene, sim); S.control(sim, DT); sim.step(DT);
      lo.time = sim.time - DT; S.applyWeather(sts[0].scene, lo); S.control(lo, DT); lo.step(DT); lo.time = sim.time;
      const h = handOver(scene, sim, lo, sim);
      gave += h[0]; got += h[1]; back += h[2];
      const w1 = U * A * (meanT(lo) - meanT(sim)); byTemps += (w0 + w1) / 2 * DT; w0 = w1;
    }
    check('short steps, 100 s with both storeys cooling: what the lower storey gave is what the upper one got, to a part in a billion, and it is U x area x the difference, added up',
      near(gave, got, 1e-9) && near(gave, byTemps, 2e-3) && gave < -1e4 && back < 1e-3 * Math.abs(gave),
      `${(-gave / 1000).toFixed(2)} kJ down through the floor (by the temperatures ${(-byTemps / 1000).toFixed(2)} kJ); ${back.toFixed(2)} J handed back`);
  }
  {
    // long steps: fast-forward from a cold start, the lower storey heated, the upper one not
    const scene = tower(2, { tout: -8.333, tinit: 5 }, { heat: [true, false] }), sim = S.createSim(scene), sts = S.storeySims(scene, sim), lo = sts[0].sim;
    let dt = 5, gave = 0, got = 0, back = 0, worst = 0, longest = 0;
    S.joinStoreys(scene, sim);
    while (sim.time < 6 * 3600) {
      S.ffBegin(sim, dt, scene); S.ffStoreys.begin(scene, sim, dt);
      for (let k = 0; k < S.FF_SPIN; k++) { sim.step(DT); sim.addMean(); S.ffStoreys.spin(scene, sim); }
      // the long step alone: what each side counts is its term x the length of the step, with the other side as it was handed in
      const before = counted(lo, sim), used = dt;
      dt = Math.min(S.ffEnd(sim, used), S.ffStoreys.end(scene, sim, used));
      const after = counted(lo, sim);
      let fl = 0, fh = 0;
      for (const c of lo.upCells) fl += lo.upH[c] * (lo.T[c] - lo.upT[c]); for (const c of sim.dnCells) fh += sim.dnH[c] * (sim.T[c] - sim.dnT[c]);
      worst = Math.max(worst, Math.abs(after[0] - before[0] - fl * used * vol(lo)), Math.abs(after[1] - before[1] - fh * used * vol(sim)));
      longest = Math.max(longest, used);
      const h = handOver(scene, sim, lo, sim);
      gave += h[0]; got += h[1]; back += h[2];
    }
    const tl = meanT(lo), tu = meanT(sim), up = sim.joined.slabs[0].up, rU = S.roomStats(scene, sim, 0);
    check('long steps, six hours from a cold start with only the lower storey heated: each long step counts its term x its length, and the two storeys\' books agree to a part in a billion',
      worst < 1e-6 && near(gave, got, 1e-9) && gave > 1e6 && longest > 100 && back < 0.05 * gave, `${(gave / 1e6).toFixed(2)} MJ up through the floor in steps of up to ${longest.toFixed(0)} s; ${(back / 1000).toFixed(1)} kJ handed back`);
    // at rest: the unheated storey sits where what comes up through the floor is what it loses
    const loss = -(rU.surface);      // (W out through its walls and its ceiling)
    check('at rest the unheated upper storey sits between the lower one and outdoors, where what comes up through its floor is what goes out through its walls and ceiling',
      near(tl, 21.111, 5e-3) && tu > 5 && tu < tl - 3 && near(up, U * A * (tl - tu), 1e-3) && near(up, loss, 0.02) && near(rU.storeyDown, up, 1e-6),
      `lower ${tl.toFixed(2)} C, upper ${tu.toFixed(2)} C, outdoors -8.33 C; ${up.toFixed(0)} W up through the floor, ${loss.toFixed(0)} W out`);
    // by hand, with the report's own figures for the upper storey: its walls and ceiling for each kelvin
    const rep = Loads.report(scene, sim, { heat: WINTER }), K = rep.storeys[1].heat / dT, tHand = (U * A * tl + K * -8.333) / (U * A + K);
    // (the lower storey's heater: what goes out through its own walls, as the model has it, and what goes up)
    const heatL = lo.units[0].out, wallsL = -S.roomStats(sts[0].scene, lo, 0).surface;
    check('by hand with the report\'s figure for what the upper storey loses for each kelvin: its temperature within 0.5 K; and the lower storey\'s heater gives what goes out through its walls and what goes up, within 1%',
      Math.abs(tu - tHand) < 0.5 && near(heatL, wallsL + up, 0.01) && up > 0.3 * heatL, `upper ${tu.toFixed(2)} C, by hand ${tHand.toFixed(2)} C; heater ${heatL.toFixed(0)} W: ${wallsL.toFixed(0)} W through its walls and ${up.toFixed(0)} W up`);
    // the loads report takes every storey at the design temperature: the floor between them changes nothing in it
    const sc2 = tower(2, { tout: -8.333, tinit: 5, between: 'concrete' }, { heat: [true, false] }), rep2 = Loads.report(sc2, S.createSim(sc2), { heat: WINTER });
    check('the loads report takes every storey at the same temperature, so the floor between them changes nothing in it', rep2.heat.total === rep.heat.total && rep.heat.total > 0, `${rep.heat.total.toFixed(0)} W either way`);
  }

  // --- (d) 3D air on the storey shown: column by column with the flat cells over or under it
  {
    const res = [1, 0].map((shown) => {
      const scene = tower(2, { tout: 0 }); scene.air3d = true; S.showStorey(scene, shown);
      const sim = S.createSim(scene), s3 = S3.create3(scene, sim, {}), air3 = { view: (st) => (st.live ? S3.view3(s3) : null) };
      const other = S.storeySims(scene, sim)[1 - shown].sim, hot = shown === 1 ? s3 : other;
      for (const c of hot.indoorCells) hot.T[c] = 30;
      const J = S.joinStoreys(scene, sim, air3), first = J.slabs[0].up, st3 = S3.roomStats3(scene, sim, s3, 0);
      const cols = shown === 1 ? s3.dnCols : s3.upCols, G = shown === 1 ? s3.dnG : s3.upG, J3 = shown === 1 ? s3.dnJ : s3.upJ, J2 = shown === 1 ? other.upJ : other.dnJ, cells2 = shown === 1 ? other.upCells : other.dnCells;
      let g = 0; for (const q of cols) g += G[q];
      const levels = shown === 1 ? [0] : [...new Set(Array.from(cols, (q) => (s3.upCell[q] / s3.sz) | 0))];
      // stepped by hand, to read the count before it is handed over
      const c3 = AIR.rhoCp * s3.h * s3.h * s3.h, e3 = () => { let e = 0; for (const c of s3.indoorCells) e += s3.T[c]; return e * c3; };
      let gave3 = 0, got2 = 0, back = 0;
      for (let i = 0; i < 40; i++) {
        S3.weather3(sim, s3); S.control(s3, S3.DT3); s3.step(S3.DT3); sim.time = s3.time;
        const m = Math.round(S3.DT3 / DT);
        other.time = sim.time - S3.DT3; S.applyWeather(S.storeySims(scene, sim)[1 - shown].scene, other); for (let k = 0; k < m; k++) { S.control(other, DT); other.step(DT); } other.time = sim.time;
        let j3 = 0, j2 = 0; for (const q of cols) j3 += J3[q]; for (const c of cells2) j2 += J2[c]; j2 *= vol(other);
        const a3 = e3(), a2 = airE(other);
        S.joinStoreys(scene, sim, air3);
        const b3 = e3() - a3, b2 = airE(other) - a2;
        gave3 += j3 - b3; got2 += -j2 + b2; back += Math.abs(b3) + Math.abs(b2);
      }
      // long steps of the 3D air: each counts its term x its length, and the books still agree
      const T3 = shown === 1 ? s3.dnT : s3.upT, cell3 = (q) => (shown === 1 ? q : s3.upCell[q]);
      let dt = 20, worst = 0, gaveL = 0, gotL = 0;
      for (let n = 0; n < 4; n++) {
        S3.ffBegin3(scene, sim, s3, dt); S.ffStoreys.begin(scene, sim, dt, air3);
        for (let k = 0; k < S3.FF_SPIN3; k++) { s3.step(S3.DT3); s3.addMean(); sim.time = s3.time; S.ffStoreys.spin(scene, sim); }
        let before = 0; for (const q of cols) before += J3[q];
        const used = dt; dt = S3.ffEnd3(s3, used); sim.time = s3.time; dt = Math.min(dt, S.ffStoreys.end(scene, sim, used));
        let after = 0, term = 0; for (const q of cols) { after += J3[q]; term += G[q] * (s3.T[cell3(q)] - T3[q]); }
        worst = Math.max(worst, Math.abs(after - before - term * used) / Math.abs(term * used));
        let j3 = 0, j2 = 0; for (const q of cols) j3 += J3[q]; for (const c of cells2) j2 += J2[c]; j2 *= vol(other);
        const a3 = e3(), a2 = airE(other);
        S.joinStoreys(scene, sim, air3);
        gaveL += j3 - (e3() - a3); gotL += -j2 + (airE(other) - a2);
      }
      let ok = true; for (const c of s3.indoorCells) if (!(s3.T[c] > -40 && s3.T[c] < 60)) ok = false;
      return { shown, first, g, cols: cols.length, cells: cells2.length, levels, top: s3.nzR - 1, read: shown === 1 ? st3.storeyDown : st3.storeyUp, gave3, got2, back, ok, worst, gaveL, gotL };
    });
    const up = res[0], low = res[1];
    check('3D air on the upper storey: its lowest cells trade with the flat cells under them, the same U x area, and the same watts at the start',
      near(up.g, U * A, 1e-6) && up.cells === 1824 && up.cols === 25 * 20 && near(up.first, -U * A * 10, 1e-5) && near(up.read, -U * A * 10, 1e-5) && up.ok, `${up.cols} columns over ${up.cells} cells; ${(-up.first).toFixed(1)} W down`);
    check('3D air on the lower storey: the cells under its ceiling trade with the flat cells over them', near(low.g, U * A, 1e-6) && low.cols === 25 * 20 && low.levels.join() === String(low.top) && near(low.first, -U * A * 10, 1e-5) && near(low.read, U * A * 10, 1e-5) && low.ok,
      `level ${low.levels.join()} of 0 to ${low.top}; ${(-low.first).toFixed(1)} W down`);
    check('and the books of the two kinds of air agree, joule for joule, either way round', res.every((r) => near(r.gave3, r.got2, 1e-9) && Math.abs(r.gave3) > 1e3 && r.back < 0.01 * Math.abs(r.gave3)),
      res.map((r) => `${(r.gave3 / 1000).toFixed(2)} kJ out of the 3D storey, ${r.back.toFixed(2)} J handed back`).join('; '));
    check('the long steps of 3D air count their term x their length too, and the books agree over them', res.every((r) => r.worst < 1e-9 && near(r.gaveL, r.gotL, 1e-9) && Math.abs(r.gaveL) > 1e3 && r.ok),
      res.map((r) => `${(r.gaveL / 1000).toFixed(1)} kJ out of the 3D storey in four long steps`).join('; '));
  }

  // --- (e) 3D air through hours of long steps, with a concrete slab between: the case that once blew up
  // (one cell of 3D air holds a tenth of the heat of the flat cells over it: what the two sides' counts do not agree
  // on after a step of ten minutes must not be handed to it by halves)
  {
    const res = [0, 1].map((shown) => {
      const scene = tower(2, { tout: -8.333, tinit: 5, between: 'concrete' }, { heat: [true, false] }); scene.air3d = true; S.showStorey(scene, shown);
      const sim = S.createSim(scene), s3 = S3.create3(scene, sim, {}), air3 = { view: (st) => (st.live ? S3.view3(s3) : null) };
      const other = S.storeySims(scene, sim)[1 - shown].sim;
      const cols = shown === 1 ? s3.dnCols : s3.upCols, J3 = shown === 1 ? s3.dnJ : s3.upJ, J2 = shown === 1 ? other.upJ : other.dnJ;
      const c3 = AIR.rhoCp * s3.h * s3.h * s3.h, e3 = () => { let e = 0; for (const c of s3.indoorCells) e += s3.T[c]; return e * c3; };
      let dt = 5, longest = 0, lowest = 1e9, highest = -1e9, real = true, gave = 0, got = 0, moved = 0;
      S.joinStoreys(scene, sim, air3);
      while (s3.time < 3 * 3600 && real) {
        S3.ffBegin3(scene, sim, s3, dt); S.ffStoreys.begin(scene, sim, dt, air3);
        for (let k = 0; k < S3.FF_SPIN3; k++) { s3.step(S3.DT3); s3.addMean(); sim.time = s3.time; S.ffStoreys.spin(scene, sim); }
        const used = dt; dt = S3.ffEnd3(s3, used); sim.time = s3.time; dt = Math.min(dt, S.ffStoreys.end(scene, sim, used));
        longest = Math.max(longest, used);
        const cells2 = shown === 1 ? other.upCells : other.dnCells, cols3 = shown === 1 ? s3.dnCols : s3.upCols;
        let j3 = 0, j2 = 0; for (const q of cols3) j3 += J3[q]; for (const c of cells2) j2 += J2[c]; j2 *= vol(other);
        const a3 = e3(), a2 = airE(other);
        S.joinStoreys(scene, sim, air3);
        gave += j3 - (e3() - a3); got += -j2 + (airE(other) - a2); moved += Math.abs(j3);
        lowest = 1e9; highest = -1e9;      // (as it stands after this step: right at the heater the air is far hotter in the first minutes)
        for (const c of s3.indoorCells) { const t = s3.T[c]; if (!(t > -50 && t < 250)) real = false; if (t < lowest) lowest = t; if (t > highest) highest = t; }
      }
      void cols;
      return { shown, longest, lowest, highest, real, gave, got, moved, t3: s3.indoorCells.reduce((a, c) => a + s3.T[c], 0) / s3.indoorCells.length, t2: meanT(other) };
    });
    check('three hours of long steps with 3D air on either storey and a concrete slab between: steps of ten minutes, every temperature stays a real one, and the books agree',
      res.every((r) => r.real && r.longest >= 500 && r.lowest > -9 && r.highest < 60 && near(r.gave, r.got, 1e-9) && r.moved > 1e6) && res[0].t3 > res[0].t2 + 3 && res[1].t2 > res[1].t3 + 3,
      res.map((r) => `${r.shown ? 'upper' : 'lower'} storey in 3D: ${r.lowest.toFixed(1)} to ${r.highest.toFixed(1)} C in it, ${(Math.abs(r.gave) / 1e6).toFixed(2)} MJ through the floor`).join('; '));
  }

  // --- (f) kept, and gone with the storeys
  {
    const scene = tower(2); scene.env.between = 'set'; scene.env.betweenR = 1.5;
    const back = S.normalize(JSON.parse(JSON.stringify(scene)));
    const facts = Report.constructions(scene, S.createSim(scene), scene.design, false).facts.find((f) => f[0] === 'Floor between storeys');
    check('the floor between storeys is kept in a saved file, and the report to print names it', back.env.between === 'set' && near(back.env.betweenR, 1.5, 1e-12) && near(S.betweenU(back.env), 1 / (1.5 + films), 1e-12) && !!facts && /1\.50 m²K\/W/.test(facts[1]), facts ? facts[1].slice(0, 60) : 'no line');
    const one = tower(1), s1 = S.createSim(one);
    for (let i = 0; i < 20; i++) { S.applyWeather(one, s1); S.control(s1, DT); s1.step(DT); S.stepStoreys(one, s1, DT); }
    const two = tower(2), sim = S.createSim(two);
    S.joinStoreys(two, sim);
    const had = sim.dnCells.length;
    S.removeStorey(two, 0); S.rasterize(two, sim); S.storeySims(two, sim);
    check('a building of one storey has none of it, and a storey left alone when the other is taken away has none either', s1.upCells.length === 0 && s1.dnCells.length === 0 && !s1.slabUp && !s1.slabDn && had === 1824 && sim.dnCells.length === 0 && sim.upCells.length === 0 && !sim.slabDn,
      `${had} cells before, ${sim.dnCells.length} after`);
  }
}
console.log('L28. a basement as a storey of its own');
{
  const S3 = require(path.join(__dirname, '..', 'js', 'scene3.js')), Report = require(path.join(__dirname, '..', 'js', 'report.js')), Season = require(path.join(__dirname, '..', 'js', 'season.js'));
  const Sizing = require(path.join(__dirname, '..', 'js', 'sizing.js')), Compare = require(path.join(__dirname, '..', 'js', 'compare.js'));
  // One room, 4.8 by 3.8 m inside and 2.5 m high, on the ground, and the same room under it as a basement with walls
  // of 20 cm of poured concrete that stand 1 ft out of the ground. Nothing leaks, R-19 over the top ceiling with no
  // roof drawn, no heat stored but in the air and the walls. It is 20 C indoors, -10 C outdoors, and the deep ground
  // is at 10 C. o.heat: [basement, first floor] have a heater on a thermostat at 20 C. The scene comes back showing
  // the basement.
  const cellar = (env, o) => {
    o = o || {};
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: -10, tinit: 20, wind: 0, rhOut: 50, rhIn: 40, mass: 'none', ceiling: 'r19', leak: 'none', floor: 'none', tground: 10 }, env || {});
    s.roof = { kind: 'none' };
    S.addRoom(s, 2, 2, 7, 6, 'stud2x4', 0.2);
    const sc = S.normalize(s), heat = (k) => { if (!o.heat || o.heat[k]) S.addDevice(sc, 'heater', 5.5, 4, 0, { power: 4000, tstat: true, setpoint: 20 }); };
    heat(1);
    S.addBasement(sc, sc.walls.slice(0, 4));
    heat(0);
    if (o.basement) Object.assign(sc.basement, o.basement);
    if (o.light) for (const w of sc.walls) w.mat = 'stud2x4';
    if (o.more) o.more(sc);
    return sc;
  };
  const DT = S.SIM_DT, P = 2 * (4.8 + 3.8), A = 4.8 * 3.8, K = 1.4, hi = FILM_STILL, rConc = 0.2 / 1.4, OUT = 0.3048, ZF = 2.5 - OUT;
  const meanT = (o) => { let t = 0; for (const c of o.indoorCells) t += o.T[c]; return t / o.indoorCells.length; };
  // the handbook's sums, written out again
  const wallU = (r, z1, z2) => 2 * K / (Math.PI * (z2 - z1)) * (Math.log(z2 + 2 * K * r / Math.PI) - Math.log(z1 + 2 * K * r / Math.PI));
  const floorAvg = (r, zf, wb) => 2 * K / (Math.PI * wb) * (Math.log(wb / 2 + zf / 2 + K * r / Math.PI) - Math.log(zf / 2 + K * r / Math.PI));
  // a floor a by b (a the shorter side), every point of it by how far it is from the nearest wall: the strip at x from the walls is
  // 2 (a + b) - 8 x long, so the sum is (k / pi) x the integral of (2 (a + b) - 8 x) / (x + c) from 0 to a / 2
  const floorSum = (r, zf, a, b) => { const c = zf / 2 + K * r / Math.PI; return K / Math.PI * ((2 * (a + b) + 8 * c) * Math.log((a / 2 + c) / c) - 4 * a); };
  const rSlab = 0.1016 / 1.4 + 1 / hi, uBelow = wallU(rConc + 1 / hi, 0, ZF), uAbove = 1 / (2 / hi + rConc);
  const wallsHand = uBelow * ZF * P, aboveHand = uAbove * OUT * P, floorHand = floorSum(rSlab, ZF, 3.8, 4.8);
  const rest = (scene, sim, hours) => {
    let dt = 5;
    S.joinStoreys(scene, sim);
    while (sim.time < hours * 3600) {
      S.ffBegin(sim, dt, scene); S.ffStoreys.begin(scene, sim, dt);
      for (let k = 0; k < S.FF_SPIN; k++) { sim.step(DT); sim.addMean(); S.ffStoreys.spin(scene, sim); }
      const used = dt; dt = Math.min(S.ffEnd(sim, used), S.ffStoreys.end(scene, sim, used));
    }
  };

  // --- (a) the handbook's sums
  check('a wall under the ground by the handbook\'s sum: its own figures for a bare concrete wall come out, 2.468 W/m2K over the first foot down to 0.902 over eight feet',
    near(S.wallBelowU(0.26, 0, 0.3), 2.468, 5e-4) && near(S.wallBelowU(0.26, 0, 0.6), 1.898, 5e-4) && near(S.wallBelowU(0.26, 0, 0.9), 1.571, 5e-4) && near(S.wallBelowU(0.26, 0, 1.2), 1.353, 5e-4)
    && near(S.wallBelowU(0.26, 0, 1.5), 1.195, 5e-4) && near(S.wallBelowU(0.26, 0, 1.8), 1.075, 5e-4) && near(S.wallBelowU(0.26, 0, 2.1), 0.980, 5e-4) && near(S.wallBelowU(0.26, 0, 2.4), 0.902, 5e-4) && S.SOIL_K === 1.4,
    [0.3, 0.6, 0.9, 1.2, 1.5, 1.8, 2.1, 2.4].map((z) => S.wallBelowU(0.26, 0, z).toFixed(3)).join(', '));
  {
    // at one depth it is the wall in line with a quarter circle of soil; between two depths, that summed
    let s = 0; const n = 4000; for (let i = 0; i < n; i++) { const z = 0.5 + (i + 0.5) * 1.5 / n; s += 1 / (0.7 + Math.PI * z / (2 * K)); }
    let f = 0; for (let i = 0; i < n; i++) { const x = (i + 0.5) * 3 / n; f += 1 / (0.4 + Math.PI * (x + 1) / K); }
    check('at a depth z it is 1 / (the wall + pi z / 2k of soil), and between two depths that added up; a floor x from the wall is 1 / (the slab + pi (x + half its depth) / k), which across half the width is the handbook\'s average',
      near(S.wallBelowU(0.7, 1, 1), 1 / (0.7 + Math.PI / (2 * K)), 1e-12) && near(S.wallBelowU(0.7, 0.5, 2), s / n, 1e-6) && near(S.wallBelowU(0.7, 0.5, 2), wallU(0.7, 0.5, 2), 1e-12)
      && near(S.floorBelowU(0.4, 2, 1.5), 1 / (0.4 + Math.PI * 2.5 / K), 1e-12) && near(S.floorBelowAvg(0.4, 2, 6), f / n, 1e-6) && near(S.floorBelowAvg(0.4, 2, 6), floorAvg(0.4, 2, 6), 1e-12),
      `a wall of R 0.7 from 0.5 to 2 m down: ${S.wallBelowU(0.7, 0.5, 2).toFixed(4)} W/m2K; a floor 6 m wide, 2 m down: ${S.floorBelowAvg(0.4, 2, 6).toFixed(4)} W/m2K`);
    check('the ground near the surface is halfway between the deep ground and outdoors: 0 C for 10 C deep and -10 C outdoors', S.groundNear({ tground: 10, tout: -10 }) === 0 && S.groundNear({ tground: 12, tout: 30 }) === 21 && S.groundNear({ tout: 0 }) === 5, '');
  }

  // --- (b) the layout: names, heights, what is kept
  {
    const scene = cellar(), B = S.basementOf(scene);
    check('a basement is put under the building as its lowest storey and shown: walls of poured concrete where the storey over it has its outside walls, 1 ft out of the ground',
      S.storeyCount(scene) === 2 && S.storeyNow(scene) === 0 && S.hasBasement(scene) && S.isBasement(scene) && scene.walls.length === 4 && scene.walls.every((w) => w.mat === 'concrete' && w.r == null && !w.layers)
      && S.storeyName(scene, 0) === 'Basement' && S.storeyName(scene, 1) === 'First floor' && near(B.out, OUT, 1e-9) && near(B.zf, ZF, 1e-9) && near(S.groundLevel(scene), ZF, 1e-9) && S.groundStorey(scene) === 1 && S.storeysAbove(scene) === 1
      && !S.addBasement(scene, []), `${S.storeyName(scene, 0)}, ${S.storeyName(scene, 1)}; its floor ${B.zf.toFixed(3)} m under the ground`);
    const again = S.normalize(JSON.parse(JSON.stringify(Object.assign({}, scene, { basement: { out: 0.5, floorR: 1.76 } })))), lone = S.normalize(JSON.parse(JSON.stringify(Object.assign({}, scene, { storeys: undefined, storey: undefined }))));
    const up = S.normalize(JSON.parse(JSON.stringify(scene))); S.showStorey(up, 1);
    const ft = S.normalize(JSON.parse(JSON.stringify(scene))); S.convertGrid(ft, 'ft'); const back = JSON.parse(JSON.stringify(ft)); S.convertGrid(back, 'm');
    const gone = S.normalize(JSON.parse(JSON.stringify(scene))); S.removeStorey(gone, 0);
    const three = S.normalize(JSON.parse(JSON.stringify(scene))); S.showStorey(three, 1); S.addStorey(three, three.walls.slice(0, 4)); S.removeStorey(three, 2);
    check('a saved file keeps it; a layout of one storey has none; it goes with its storey when that is taken away, and stays when another is; on the other storey nothing is a basement',
      again.basement.out === 0.5 && again.basement.floorR === 1.76 && near(S.basementOf(again).rf, rSlab + 1.76, 1e-9) && !lone.basement && !S.hasBasement(lone) && S.groundLevel(lone) === 0
      && S.hasBasement(up) && !S.isBasement(up) && !gone.basement && S.storeyCount(gone) === 1 && S.hasBasement(three) && S.storeyCount(three) === 2
      && near(ft.basement.out, 0.3048, 1e-9) && near(back.basement.out, 0.3, 1e-9), `out ${again.basement.out} m, R ${again.basement.floorR} under the slab; in feet ${(ft.basement.out / 0.0254).toFixed(1)} in, back in metres ${back.basement.out} m`);
    // a basement under a building of two storeys: every storey moves one place up and keeps its air
    const two = cellarless(2), sim2 = S.createSim(two), before = S.storeySims(two, sim2).map((st) => st.sim);
    for (const c of sim2.indoorCells) sim2.T[c] = 23;
    const was = S.storeyNow(two);
    S.addBasement(two, S.storeyPlan(two, 0).walls.slice(0, 4)); S.showStorey(two, was + 1);
    const simB = S.switchStorey(two, sim2, 0), after = S.storeySims(two, simB);
    check('under a building of two storeys: three storeys, the basement lowest, and the two that were there keep their solver objects and their air',
      after.length === 3 && after[0].sim === simB && after[1].sim === before[0] && after[2].sim === before[1] && after[2].sim === sim2 && near(meanT(sim2), 23, 1e-9) && simB.tgnd === 0 && after[1].sim.tgnd == null && after[2].sim.tgnd == null
      && after.map((st) => st.name).join() === 'Basement,First floor,Second floor' && near(after[1].base, 2.5 + 0.3048, 1e-9) && S.storeysAbove(two) === 2, after.map((st) => st.name).join(', '));
  }
  function cellarless(n) {
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: -10, tinit: 20, wind: 0, rhOut: 50, rhIn: 40, mass: 'none', ceiling: 'r19', leak: 'none', floor: 'none', tground: 10 });
    s.roof = { kind: 'none' };
    S.addRoom(s, 2, 2, 7, 6, 'stud2x4', 0.2);
    const sc = S.normalize(s);
    for (let k = 1; k < n; k++) S.addStorey(sc, sc.walls.slice(0, 4));
    return sc;
  }

  // --- (c) what the model is given: the walls, the part of them out of the ground, the floor
  {
    const scene = cellar(), sim = S.createSim(scene), up = S.storeySims(scene, sim)[1].sim, bl = sim.below;
    let outT = 0, outN = 0; for (let c = 0; c < sim.n; c++) if (sim.roomOf[c] === -2) { outT += sim.T[c]; outN++; }
    check('round the basement the cells outside its walls are ground at 0 C, no wind blows there and no sun shines; the storey over it has the outdoor air as before',
      sim.tgnd === 0 && near(outT / outN + 100, 100, 1e-9) && sim.fieldWind === 0 && sim.tout === -10 && up.tgnd == null && up.tout === -10 && !up.below && sim.planRoof.cells.length === 0 && sim.topCells.length === 0,
      `${outN} cells of ground at ${(outT / outN).toFixed(2)} C`);
    check('the walls under the ground, 2.195 m of them round 17.2 m: the handbook\'s sum for a 20 cm concrete wall, 0.949 W/m2K on the average', near(bl.wallUA, wallsHand, 1e-9) && near(uBelow, 0.949, 1e-3), `${bl.wallUA.toFixed(2)} W/K; by hand ${wallsHand.toFixed(2)}`);
    let side = 0; for (const c of sim.sideCells) side += sim.sideH[c]; side *= sim.dx * sim.dx * sim.depth;
    check('the foot of wall that stands out of the ground loses to the outdoor air like any wall: its area over (the concrete and a film of still air on each face)', near(bl.aboveUA, aboveHand, 1e-9) && near(side, aboveHand, 1e-6) && sim.sideCells.length === 2 * (48 + 38) - 4, `${side.toFixed(2)} W/K on ${sim.sideCells.length} cells along the walls; by hand ${aboveHand.toFixed(2)}`);
    let fl = 0; for (const c of sim.botCells) fl += sim.botH[c]; fl *= sim.dx * sim.dx * sim.depth;
    const mid = sim.cellAt(4.5, 4), edge = sim.cellAt(2.15, 4);
    check('the floor, every cell by how far it is from the outside walls: the sum over the 4.8 by 3.8 m is the hand sum, the middle loses the least, and it comes to more than the handbook\'s average for a long basement of that width, which counts no end walls',
      near(fl, floorHand, 0.005) && near(bl.floorUA, fl, 1e-6) && sim.botCells.length === 1824 && near(bl.floorU[mid], S.floorBelowU(rSlab, ZF, 1.85), 1e-6) && near(bl.floorU[edge], S.floorBelowU(rSlab, ZF, 0.05), 1e-6) && bl.floorU[mid] < 0.7 * bl.floorU[edge]
      && fl > floorAvg(rSlab, ZF, 3.8) * A && fl < 1.2 * floorAvg(rSlab, ZF, 3.8) * A, `${fl.toFixed(3)} W/K; by hand ${floorHand.toFixed(3)}; the handbook's average x the area ${(floorAvg(rSlab, ZF, 3.8) * A).toFixed(3)}; ${bl.floorU[edge].toFixed(3)} W/m2K by the wall, ${bl.floorU[mid].toFixed(3)} in the middle`);
  }
  {
    // level with the ground, deeper, insulated
    const flush = cellar({}, { basement: { out: 0 } }), sf = S.createSim(flush);
    const ins = cellar({}, { basement: { out: 0.6, floorR: 1.76 } }), si = S.createSim(ins);
    for (const w of ins.walls) w.r = 1.9; S.rasterize(ins, si);
    const uI = wallU(1.9 + 1 / hi, 0, 1.9);
    check('level with the ground, nothing of the walls meets the outdoor air; walls insulated to R 1.9 and 0.6 m out of the ground, with R 1.76 under the slab: the sums again',
      sf.sideCells.length === 0 && sf.below.aboveUA === 0 && near(sf.below.wallUA, wallU(rConc + 1 / hi, 0, 2.5) * 2.5 * P, 1e-9)
      && near(si.below.wallUA, uI * 1.9 * P, 1e-9) && near(si.below.aboveUA, 0.6 * P / (2 / hi + 1.9), 1e-9) && near(si.below.floorUA, floorSum(rSlab + 1.76, 1.9, 3.8, 4.8), 0.005),
      `flush: ${sf.below.wallUA.toFixed(2)} W/K to the ground; insulated: ${si.below.wallUA.toFixed(2)} W/K to the ground, ${si.below.aboveUA.toFixed(2)} to the air, floor ${si.below.floorUA.toFixed(2)}`);
  }

  // --- (d) a window in a basement wall, and the leaks
  {
    const plain = cellar(), sp = S.createSim(plain);
    const scene = cellar({}, { more: (sc) => { const o = S.addOpening(sc, sc.walls[0], 2.5, 0.8, 'window', true, 'double'); o.z0 = 1.9; o.z1 = 2.35; } }), sim = S.createSim(scene);
    const hO = 0.45, gO = 0.8 * hO / (1 / 4.9 + 2 / hi), gW = 0.8 * Math.min(hO, OUT) * uAbove;
    let same = true; for (let c = 0; c < sim.n; c++) if (sim.solid[c] !== sp.solid[c] || sim.roomOf[c] !== sp.roomOf[c]) same = false;
    check('a window in a basement wall is in the part above the ground: the grid keeps the wall whole (it stays shut even when it is set open), and it loses to the outdoor air what its glass passes, in place of the wall it takes up',
      same && near(sim.below.openUA, gO, 1e-9) && near(sim.below.aboveUA, aboveHand - gW, 1e-9) && near(sim.below.wallUA, wallsHand, 1e-9) && sim.closedComps.length === sp.closedComps.length,
      `${sim.below.openUA.toFixed(3)} W/K through the glass, ${(aboveHand - sim.below.aboveUA).toFixed(3)} W/K less through the wall`);
    const leaky = cellar({ leak: 'leaky' }), sl = S.createSim(leaky), upL = S.storeySims(leaky, sl)[1].sim, ach = S.LEAKS.leaky.ach50, flush = cellar({ leak: 'leaky' }, { basement: { out: 0 } }), sfl = S.createSim(flush);
    check('a basement leaks only through the part of its walls out of the ground, that share of what a storey of its size would; level with the ground it does not leak; and the house over it leaks as a house of one storey',
      near(sl.leakEla, S.leakArea(ach, A * 2.5) * OUT / 2.5, 1e-9) && near(upL.leakEla, S.leakArea(ach, A * 2.5), 1e-9) && sl.above === 1 && upL.above === 1 && sl.ventCells.length > 0 && sfl.leakEla === 0 && sfl.ventCells.length === 0,
      `${sl.leakEla.toFixed(1)} cm2 for the basement, ${upL.leakEla.toFixed(1)} cm2 for the storey over it`);
  }

  // --- (e) at rest, and the loads report
  {
    const scene = cellar(), sim = S.createSim(scene), up = S.storeySims(scene, sim)[1].sim;
    rest(scene, sim, 30);
    const r = S.roomStats(scene, sim, 0), tin = meanT(sim), heat = sim.units[0].out, toGround = -(r.surface - r.sideLoss), hand = wallsHand * tin + aboveHand * (tin + 10) + floorHand * tin;
    check('at rest, both storeys held at 20 C: the basement\'s heater gives what goes out, and that is the hand sum: its walls and floor to the ground at 0 C, the foot of wall above it to the air at -10 C',
      near(tin, 20, 2e-3) && near(meanT(up), 20, 2e-3) && near(heat, -(r.surface + r.floorLoss) + (r.storeyUp || 0) * -1, 0.01) && near(heat, hand, 0.05) && near(-r.floorLoss, floorHand * tin, 0.01) && near(-r.sideLoss, aboveHand * (tin + 10), 0.04) && near(toGround, wallsHand * tin, 0.06),
      `heater ${heat.toFixed(0)} W; by hand ${hand.toFixed(0)} W (walls ${toGround.toFixed(0)} against ${(wallsHand * tin).toFixed(0)}, above the ground ${(-r.sideLoss).toFixed(0)} against ${(aboveHand * (tin + 10)).toFixed(0)}, floor ${(-r.floorLoss).toFixed(0)} against ${(floorHand * tin).toFixed(0)})`);
    const design = { heat: { tout: -10, tin: 20, wind: 0 }, cool: { tout: 33, tin: 24, wind: 0, sun: 0 } }, rep = Loads.report(scene, sim, design), b = rep.rooms.find((x) => x.storey === 0), f = rep.rooms.find((x) => x.storey === 1);
    check('the loads report has the same sums: the basement\'s walls to the ground and to the air, its floor to the ground, nothing through its ceiling; and it is the running model\'s figure',
      near(b.heat.walls, wallsHand * 20 + aboveHand * 30, 1e-3) && near(b.heat.floor, floorHand * 20, 0.005) && b.heat.ceiling === 0 && b.heat.windows === 0 && b.label === 'Room 1 (Basement)' && near(b.heat.total, heat, 0.05)
      && rep.ground && rep.ground.t === 0 && near(rep.ground.zf, ZF, 1e-9) && rep.notes.some((t) => /basement loses heat to the ground/.test(t)) && rep.storeys[0].name === 'Basement',
      `${b.heat.total.toFixed(0)} W: walls ${b.heat.walls.toFixed(0)}, floor ${b.heat.floor.toFixed(0)}; the model ${heat.toFixed(0)} W`);
    check('in summer the report counts nothing through the ground, only the foot of wall above it; and the floor of the storey over the basement loses nothing downward, whatever is set under the building',
      near(b.cool.walls, aboveHand * 9, 1e-3) && b.cool.floor === 0 && b.cool.sunWalls === 0 && f.heat.floor === 0 && up.botCells.length === 0, `${b.cool.walls.toFixed(1)} W through the walls in summer`);
    // a window in it, in the report
    const win = cellar({}, { more: (sc) => { const o = S.addOpening(sc, sc.walls[0], 2.5, 0.8, 'window', false, 'double'); o.z0 = 1.9; o.z1 = 2.35; } }), sw = S.createSim(win), rw = Loads.report(win, sw, design).rooms.find((x) => x.storey === 0);
    check('a basement window in the report: its glass to the outdoor air, and that much less wall above the ground, as the model has it',
      near(rw.heat.windows, sw.below.openUA * 30, 1e-3) && near(rw.heat.walls, wallsHand * 20 + sw.below.aboveUA * 30, 1e-3) && rw.cool.sunGlass === 0, `${rw.heat.windows.toFixed(1)} W through the glass, ${rw.heat.walls.toFixed(0)} W through the walls`);
    // the leaks in the report
    const leaky = cellar({ leak: 'leaky' }), sl = S.createSim(leaky), rl = Loads.report(leaky, sl, design), bl = rl.rooms.find((x) => x.storey === 0), fl = rl.rooms.find((x) => x.storey === 1), ach = S.LEAKS.leaky.ach50;
    const q0 = S.leakFlow(S.leakArea(ach, A * 2.5) * OUT / 2.5, 30, 0, 1), q1 = S.leakFlow(S.leakArea(ach, A * 2.5), 30, 0, 1);
    check('the leaks in the report: the basement\'s by its share of wall above the ground, the house over it by the figures for one storey', near(bl.heat.leakFlow, q0, 1e-6) && near(fl.heat.leakFlow, q1, 1e-6) && near(bl.heat.leaks, AIR.rhoCp * q0 * 30, 1e-6),
      `${(bl.heat.leakFlow * 1000).toFixed(2)} L/s into the basement, ${(fl.heat.leakFlow * 1000).toFixed(2)} L/s into the storey over it`);
  }
  {
    // an unheated basement under a heated house: it sits where what comes down through the floor is what goes out
    // (its walls framed and insulated to R 2, which hold little heat: concrete walls take days to settle)
    const scene = cellar({}, { heat: [false, true], light: true }), sim = S.createSim(scene), up = S.storeySims(scene, sim)[1].sim;
    rest(scene, sim, 48);
    const tb = meanT(sim), t1 = meanT(up), uF = S.betweenU(scene.env), r = S.roomStats(scene, sim, 0);
    const wallsL = wallU(2.0 + 1 / hi, 0, ZF) * ZF * P, aboveL = OUT * P / (2 / hi + 2.0);
    const tHand = (uF * A * t1 + aboveL * -10) / (uF * A + wallsL + floorHand + aboveL);
    check('an unheated basement under a house held at 20 C settles between the house and the ground, where what comes down through the floor between them is what its walls and floor lose',
      near(t1, 20, 3e-3) && tb > 5 && tb < 15 && Math.abs(tb - tHand) < 0.6 && near(r.storeyUp, uF * A * (t1 - tb), 0.01) && near(r.storeyUp, -(r.surface + r.floorLoss), 0.03),
      `${tb.toFixed(2)} C; by hand ${tHand.toFixed(2)} C; ${r.storeyUp.toFixed(0)} W down through the floor, ${(-(r.surface + r.floorLoss)).toFixed(0)} W out`);
  }

  // --- (f) a basement under part of the house
  {
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: -10, tinit: 20, wind: 0, mass: 'none', ceiling: 'r19', leak: 'none', floor: 'slab', tground: 10 });
    s.roof = { kind: 'none' };
    const a = S.addRoom(s, 2, 2, 7, 6, 'stud2x4', 0.2); S.addRoom(s, 7, 2, 11, 6, 'stud2x4', 0.2);
    const scene = S.normalize(s);
    S.addBasement(scene, scene.walls.slice(0, 4));      // (under the first room only)
    const sim = S.createSim(scene), st1 = S.storeySims(scene, sim)[1], up = st1.sim, sh = S.roomShells(st1.scene, up);
    let inB = 0; for (const c of up.botCells) if (up.roomOf[c] === 1) inB++;
    const rep = Loads.report(scene, sim, { heat: { tout: -10, tin: 20, wind: 0 } }), rooms1 = rep.rooms.filter((x) => x.storey === 1);
    check('a basement under one of two rooms: that room has the basement under its floor and loses nothing downward; the other keeps the slab the building stands on, in the model and in the report',
      sh.floor[0] === S.FLOORS.none && sh.floor[1] === S.FLOORS.slab && up.botCells.length > 0 && inB === up.botCells.length && rooms1[0].heat.floor === 0 && near(rooms1[1].heat.floor, S.FLOORS.slab.edge * (3.8 + 2 * 3.9) * 30, 0.03),
      `${up.botCells.length} cells of slab along the outside walls of the second room; ${rooms1[1].heat.floor.toFixed(0)} W through it in the report`);
    void a;
  }

  // --- (g) the year, the load line, two versions, the report to print
  {
    const scene = cellar(), sim = S.createSim(scene), design = { heat: { tout: -10, tin: 20, wind: 0 }, cool: { tin: 26 }, price: 0.2 };
    const sh = Loads.shell(scene, sim, design), outK = Loads.shellLoss(sh, 30, 3).total;
    const year = (fn) => {
      const wx = { place: 'Made up', lat: 44, lon: -100, tz: -7, n: 0, published: null, t: [], dew: [], wind: [], sun: [], level: [], sky: [], doy: [], hour: [] };
      for (let d = 1; d <= 365; d++) for (let h = 0; h < 24; h++) { const x = fn(d, h); wx.t.push(x.t); wx.dew.push(x.t - 30); wx.wind.push(3); wx.sun.push(0); wx.level.push(0); wx.sky.push(0); wx.doy.push(d); wx.hour.push(h + 0.5); wx.n++; }
      return wx;
    };
    check('the building\'s shell for the year: what goes to the ground is kept apart from what goes to the outdoor air, and the leak model counts one storey', near(sh.earth, wallsHand + floorHand, 0.002) && sh.storeys === 1 && sh.tDeep === 10 && near(Loads.groundLoss(sh, 20, -10), sh.earth * 20, 1e-9) && Loads.groundLoss(Loads.shell(cellarless(1), S.createSim(cellarless(1)), design), 20, -10) === 0,
      `${sh.earth.toFixed(2)} W/K to the ground; by hand ${(wallsHand + floorHand).toFixed(2)}`);
    // the same cold hour all year: the deep ground is then that cold too, and so is the ground near the surface
    const cold = Season.season(scene, sim, design, year(() => ({ t: -10 })), {});
    // half the year at -10 C, half at 10 C: the deep ground is at 0 C, the ground near the surface at -5 C and at 5 C
    const two = Season.season(scene, sim, design, year((d) => ({ t: d <= 182 ? -10 : 10 })), {}), k10 = Loads.shellLoss(sh, 10, 3).total;
    const byHand = (182 * 24 * (outK * 30 + sh.earth * 25) + 183 * 24 * (k10 * 10 + sh.earth * 15)) / 1000;
    check('a year of one cold hour: the deep ground is the year\'s own average, so every hour loses (what goes to the air + what goes to the ground) x 30 K; half a year at -10 C and half at 10 C: the ground near the surface at -5 C and 5 C',
      near(cold.heat.need, (outK + sh.earth) * 30 * 8760 / 1000, 1e-3) && cold.ground && near(cold.ground.deep, -10, 1e-9) && near(cold.ground.earth, sh.earth, 1e-12) && near(two.ground.deep, (182 * -10 + 183 * 10) / 365, 1e-9) && near(two.heat.need, byHand, 2e-3),
      `${cold.heat.need.toFixed(0)} kWh in the cold year; ${two.heat.need.toFixed(0)} kWh in the other, by hand ${byHand.toFixed(0)}`);
    const line = Sizing.loadLine(scene, sim, design), rep = Loads.report(scene, sim, design);
    check('the heating load line at the winter day is the report\'s loss there, the ground and all', near(line.need(-10), rep.heat.total, 2e-3) && near(line.need(5), Loads.shellLoss(sh, 15, 0).total * 15 + sh.earth * (20 - 7.5), 1e-6), `${line.need(-10).toFixed(0)} W at -10 C, the report ${rep.heat.total.toFixed(0)} W`);
    const other = JSON.parse(JSON.stringify(scene)); other.basement = { out: 0.6, floorR: 1.76 };
    const diffs = Compare.differences(scene, other, {}).map((l) => l.text), none = Compare.differences(scene, JSON.parse(JSON.stringify(scene)), {});
    const facts = Report.constructions(scene, sim, design, false), fact = (facts.facts || facts).find((x) => x[0] === 'Basement');
    check('two versions that differ in the basement say so, and the report to print names it', diffs.length === 1 && /^Basement: /.test(diffs[0]) && /0\.6/.test(diffs[0]) && none.length === 0 && !!fact && /in the ground/.test(fact[1]) && /bare slab/.test(fact[1]), diffs[0] + ' | ' + (fact ? fact[1] : 'no fact'));
  }

  // --- (h) 3D air in the basement
  {
    const scene = cellar({}, { light: true }); scene.air3d = true;
    const sim = S.createSim(scene), s3 = S3.create3(scene, sim, {}), air3 = { view: (st) => (st.live ? S3.view3(s3) : null) }, up = S.storeySims(scene, sim)[1].sim;
    const P3 = 2 * (5 + 4), rW = 2.0, levels = new Map();
    let gB = 0, gA = 0, nA = 0;
    for (let m = 0; m < s3.wallN; m++) {
      const a = s3.wallA[m], b = s3.wallB[m], G = s3.wallGa[m] / 2;
      if (!(s3.roomOf[a] >= 0)) continue;
      if (b < 0) { gA += G; nA++; } else { gB += G; const k = (a / s3.sz) | 0; levels.set(k, (levels.get(k) || 0) + G); }
    }
    let gF = 0; for (let q = 0; q < s3.nx * s3.ny; q++) gF += s3.botG[q];
    const lv = [...levels.keys()].sort((x, y) => x - y), deep = levels.get(lv[0]), shallow = levels.get(lv[lv.length - 1]);
    check('3D air: the walls level by level. The levels under the ground lose to the ground, the deepest the least, and together the handbook\'s sum; the two levels above it lose to the outdoor air what the foot of wall does',
      s3.tgnd === 0 && s3.tBelow === 0 && near(gB, wallU(rW + 1 / hi, 0, ZF) * ZF * P3, 1e-6) && near(gA, OUT * P3 / (2 / hi + rW), 1e-6) && lv.length === 11 && nA === 2 * 90 && deep < shallow
      && near(deep, wallU(rW + 1 / hi, ZF * 10 / 11, ZF) * (ZF / 11) * P3, 1e-6) && near(shallow, wallU(rW + 1 / hi, 0, ZF / 11) * (ZF / 11) * P3, 1e-6),
      `${gB.toFixed(2)} W/K to the ground over ${lv.length} levels (${deep.toFixed(2)} at the bottom, ${shallow.toFixed(2)} at the top), ${gA.toFixed(2)} W/K to the air`);
    check('3D air: the floor column by column from the same sum (over the 3D room\'s own 5 by 4 m), and the leaks only where the wall is above the ground', gF > floorSum(rSlab, ZF, 3.8, 4.8) && gF < 1.2 * floorSum(rSlab, ZF, 3.8, 4.8) && s3.ventCells.length === 0,
      `${gF.toFixed(2)} W/K; the flat picture's ${sim.below.floorUA.toFixed(2)}`);
    let dt = 20;
    S.joinStoreys(scene, sim, air3);
    while (s3.time < 8 * 3600) {
      S3.ffBegin3(scene, sim, s3, dt); S.ffStoreys.begin(scene, sim, dt, air3);
      for (let k = 0; k < S3.FF_SPIN3; k++) { s3.step(S3.DT3); s3.addMean(); sim.time = s3.time; S.ffStoreys.spin(scene, sim); }
      const used = dt; dt = S3.ffEnd3(s3, used); sim.time = s3.time; dt = Math.min(dt, S.ffStoreys.end(scene, sim, used));
    }
    const st = S3.roomStats3(scene, sim, s3, 0), tin = meanT(s3), heat = s3.units[0].out;
    let qa = 0, qb = 0, worst = 0;
    for (let m = 0; m < s3.wallN; m++) {
      const a = s3.wallA[m], b = s3.wallB[m], G = s3.wallGa[m] / 2;
      if (!(s3.roomOf[a] >= 0)) continue;
      if (b < 0) qa += G * (s3.T[a] + 10); else { qb += G * (s3.T[a] - s3.T[b]); worst = Math.max(worst, Math.abs(s3.T[b])); }
    }
    const hand = gB * tin + gA * (tin + 10) + gF * tin;
    check('3D air at rest: the heater gives what goes out through the walls, the floor and up to the storey above; the walls pass what their levels\' sums say for the air beside them; and it is near the hand sum for the room\'s average',
      near(tin, 20, 0.02) && near(heat, -(st.surface + st.floorLoss) - (st.storeyUp || 0), 0.02) && near(-st.surface, qa + qb, 0.03) && worst < 1.5 && near(heat, hand, 0.12) && isFinite(heat),
      `heater ${heat.toFixed(0)} W; walls ${(-st.surface).toFixed(0)} W (${qb.toFixed(0)} to the ground, ${qa.toFixed(0)} to the air), floor ${(-st.floorLoss).toFixed(0)} W, ${(-(st.storeyUp || 0)).toFixed(0)} W up; by hand for ${tin.toFixed(1)} C everywhere ${hand.toFixed(0)} W`);
    void up;
  }
  {
    // 3D air with a window in the basement wall, and with the walls level with the ground
    const scene = cellar({}, { light: true, more: (sc) => { const o = S.addOpening(sc, sc.walls[0], 2.5, 0.8, 'window', false, 'double'); o.z0 = 1.9; o.z1 = 2.35; } }); scene.air3d = true;
    const sim = S.createSim(scene), s3 = S3.create3(scene, sim, {});
    let gA = 0; for (let m = 0; m < s3.wallN; m++) if (s3.wallB[m] < 0 && s3.roomOf[s3.wallA[m]] >= 0) gA += s3.wallGa[m] / 2;
    const P3 = 2 * (5 + 4), uA = 1 / (2 / hi + 2.0), gO = 0.8 * 0.45 / (1 / 4.9 + 2 / hi), gW = 0.8 * OUT * uA;
    const flush = cellar({}, { light: true, basement: { out: 0 }, more: (sc) => { const o = S.addOpening(sc, sc.walls[0], 2.5, 0.8, 'window', false, 'double'); o.z0 = 1.9; o.z1 = 2.35; } }); flush.air3d = true;
    const sf = S.createSim(flush), f3 = S3.create3(flush, sf, {});
    let fA = 0, fB = 0; for (let m = 0; m < f3.wallN; m++) if (f3.roomOf[f3.wallA[m]] >= 0) { if (f3.wallB[m] < 0) fA += f3.wallGa[m] / 2; else fB += f3.wallGa[m] / 2; }
    check('3D air: a window in the basement wall adds what its glass passes to the faces above the ground, less the wall it takes up; with the walls level with the ground the window still has faces to lose through',
      near(gA, OUT * P3 * uA + gO - gW, 1e-6) && near(fA, 0.8 * 0.45 / (1 / 4.9 + 2 / hi), 1e-4) && near(fB, wallU(2.0 + 1 / hi, 0, 2.5) * 2.5 * P3, 1e-6),
      `${gA.toFixed(3)} W/K to the air with the window, ${(OUT * P3 * uA).toFixed(3)} without; level with the ground ${fA.toFixed(3)} W/K through the window alone`);
  }
}
console.log('L29. a walk-out side for a basement, and a wall with its own height out of the ground');
{
  const S3 = require(path.join(__dirname, '..', 'js', 'scene3.js')), Report = require(path.join(__dirname, '..', 'js', 'report.js')), Compare = require(path.join(__dirname, '..', 'js', 'compare.js'));
  // The room of group L28: 4.8 by 3.8 m inside and 2.5 m high, on the ground, and the same room under it as a
  // basement with walls of 20 cm of poured concrete that stand 1 ft out of the ground. 20 C indoors, -10 C outdoors,
  // the deep ground at 10 C. Its walls in order: the top of the plan, the right, the bottom, the left. Here the
  // bottom wall (4.8 m of the room) is a walk-out side, unless o.more says otherwise.
  const cellar = (env, o) => {
    o = o || {};
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: -10, tinit: 20, wind: 0, rhOut: 50, rhIn: 40, mass: 'none', ceiling: 'r19', leak: 'none', floor: 'none', tground: 10 }, env || {});
    s.roof = { kind: 'none' };
    S.addRoom(s, 2, 2, 7, 6, 'stud2x4', 0.2);
    const sc = S.normalize(s), heat = (k) => { if (!o.heat || o.heat[k]) S.addDevice(sc, 'heater', 5.5, 4, 0, { power: 4000, tstat: true, setpoint: 20 }); };
    heat(1);
    S.addBasement(sc, sc.walls.slice(0, 4));
    heat(0);
    if (o.light) for (const w of sc.walls) w.mat = 'stud2x4';
    if (o.more) o.more(sc); else if (!o.plain) sc.walls[2].out = S.BASEMENT.all;
    return sc;
  };
  const DT = S.SIM_DT, P = 2 * (4.8 + 3.8), LW = 4.8, K = 1.4, hi = FILM_STILL, rConc = 0.2 / 1.4, OUT = 0.3048, H = 2.5, ZF = H - OUT, rSlab = 0.1016 / 1.4 + 1 / hi;
  const meanT = (o) => { let t = 0; for (const c of o.indoorCells) t += o.T[c]; return t / o.indoorCells.length; };
  const wallU = (r, z1, z2) => 2 * K / (Math.PI * (z2 - z1)) * (Math.log(z2 + 2 * K * r / Math.PI) - Math.log(z1 + 2 * K * r / Math.PI));
  // a floor a by b by hand, on a fine grid: from each point the easiest way out is the wall for which (how far it is +
  // half the depth the floor lies under the ground there) is least. zs: that depth at the top, right, bottom and left wall
  const floorBy = (a, b, zs, r) => {
    const n = 480; let s = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const x = (i + 0.5) * a / n, y = (j + 0.5) * b / n; s += 1 / ((r || rSlab) + Math.PI * Math.min(y + zs[0] / 2, a - x + zs[1] / 2, b - y + zs[2] / 2, x + zs[3] / 2) / K); }
    return s * a * b / n / n;
  };
  const uBelow = wallU(rConc + 1 / hi, 0, ZF), uAbove = 1 / (2 / hi + rConc);
  const wallsHand = uBelow * ZF * (P - LW), aboveHand = uAbove * (OUT * (P - LW) + H * LW), floorHand = floorBy(4.8, 3.8, [ZF, ZF, 0, ZF]);
  const rest = (scene, sim, hours) => {
    let dt = 5;
    S.joinStoreys(scene, sim);
    while (sim.time < hours * 3600) {
      S.ffBegin(sim, dt, scene); S.ffStoreys.begin(scene, sim, dt);
      for (let k = 0; k < S.FF_SPIN; k++) { sim.step(DT); sim.addMean(); S.ffStoreys.spin(scene, sim); }
      const used = dt; dt = Math.min(S.ffEnd(sim, used), S.ffStoreys.end(scene, sim, used));
    }
  };

  // --- (a) what a wall says, and what is kept of it
  {
    const scene = cellar(), B = S.basementOf(scene), w = scene.walls;
    w[1].out = 1.2;
    check('a wall of the basement can stand out of the ground by its own amount: one that says nothing goes by the basement\'s 1 ft, one that says 1.2 m reaches 1.3 m into the ground, and a walk-out side is all above it',
      near(S.wallOut(B, w[0]), OUT, 1e-9) && near(S.wallZf(B, w[0]), ZF, 1e-9) && !S.isWalkout(B, w[0]) && S.wallOut(B, w[1]) === 1.2 && near(S.wallZf(B, w[1]), 1.3, 1e-9) && !S.isWalkout(B, w[1])
      && S.wallOut(B, w[2]) === 2.5 && S.wallZf(B, w[2]) === 0 && S.isWalkout(B, w[2]) && S.isWalkout(B, { out: 2.5 }) && !S.isWalkout(B, { out: 2.4 }) && S.wallZf(B, { out: 0 }) === 2.5,
      `${S.wallOut(B, w[0]).toFixed(3)} m, ${S.wallOut(B, w[1])} m and ${S.wallOut(B, w[2])} m out of the ground`);
    const again = S.normalize(JSON.parse(JSON.stringify(scene))), junk = JSON.parse(JSON.stringify(scene));
    junk.walls[0].out = 'high'; junk.walls[3].out = -1;
    const cleaned = S.normalize(junk);
    const ft = S.normalize(JSON.parse(JSON.stringify(scene))); S.convertGrid(ft, 'ft');
    const up = S.normalize(JSON.parse(JSON.stringify(scene))); S.showStorey(up, 1); S.addStorey(up, S.storeyPlan(up, 0).walls.slice(0, 4));
    check('a saved file keeps it and drops junk; in feet it goes to the nearest inch and a walk-out side stays one; a storey begun from the basement\'s walls does not take it along',
      again.walls[1].out === 1.2 && again.walls[2].out === S.BASEMENT.all && again.walls[0].out == null && cleaned.walls[0].out == null && cleaned.walls[3].out == null && cleaned.walls[2].out === S.BASEMENT.all
      && near(ft.walls[1].out, 47 * 0.0254, 1e-6) && ft.walls[2].out === S.BASEMENT.all && S.storeyPlan(up, 2).walls.every((x) => x.out == null) && S.storeyPlan(up, 0).walls[2].out === S.BASEMENT.all,
      `1.2 m is ${(ft.walls[1].out / 0.0254).toFixed(1)} in on the foot grid`);
  }

  // --- (b) what the model is given
  {
    const scene = cellar(), sim = S.createSim(scene), bl = sim.below;
    let side = 0; for (const c of sim.sideCells) side += sim.sideH[c]; side *= sim.dx * sim.dx * sim.depth;
    check('three walls in the ground and one out of it: the three by the handbook\'s sum over their 12.4 m, and to the outdoor air the foot of wall above the ground on those three and the whole height of the fourth',
      near(bl.wallUA, wallsHand, 1e-9) && near(bl.aboveUA, aboveHand, 1e-9) && near(side, aboveHand, 1e-6) && bl.varied === true, `${bl.wallUA.toFixed(2)} W/K to the ground, ${bl.aboveUA.toFixed(2)} W/K to the air; by hand ${wallsHand.toFixed(2)} and ${aboveHand.toFixed(2)}`);
    const plainHand = floorBy(4.8, 3.8, [ZF, ZF, ZF, ZF]);
    check('the floor: each point by the wall that is the easiest way out, how far it is and half the depth the floor lies under the ground there. Beside the walk-out side that depth is nothing, and the floor loses about twice what it does in a basement that is in the ground all round',
      near(bl.floorUA, floorHand, 0.003) && bl.floorUA > 1.8 * plainHand && bl.floorUA < 2.2 * plainHand, `${bl.floorUA.toFixed(3)} W/K; by hand ${floorHand.toFixed(3)}; in the ground all round ${plainHand.toFixed(3)}`);
    // the strip of floor along the walk-out side, for each metre of that wall, against the handbooks' figure for the edge of a slab on the ground
    const i = Math.round(4.5 / sim.dx), jw = Math.round(5.9 / sim.dx);
    let edge = 0; for (let j = jw - 1; j > jw - 1 - Math.round(2.4 / sim.dx); j--) edge += bl.floorU[i + j * sim.nx] * sim.dx;
    const perK = edge * (20 - 0) / (20 + 10);      // (the ground near the surface is at 0 C; the handbooks' figure is for each kelvin between indoors and outdoors)
    check('along the walk-out side the floor is the edge of a slab on the ground: for each metre of wall it loses within the range the handbooks give for a bare slab\'s edge (0.84 to 1.26 W/m.K of the difference between indoors and outdoors)',
      perK > 0.84 && perK < 1.26 && S.FLOORS.slab.edge === 1.26, `${edge.toFixed(3)} W/m.K to the ground at 0 C, which is ${perK.toFixed(2)} W/m.K of the 30 K between indoors and outdoors`);
    const plain = cellar({}, { plain: true }), sp = S.createSim(plain);
    check('a basement whose walls all say nothing is as it was: the same sums, and nothing kept for the views', sp.below.varied === false && sp.below.gz === null && sp.below.tight === OUT / 2.5
      && near(sp.below.wallUA, uBelow * ZF * P, 1e-9) && near(sp.below.aboveUA, uAbove * OUT * P, 1e-9) && near(sp.below.floorUA, plainHand, 0.003), `${sp.below.wallUA.toFixed(2)}, ${sp.below.aboveUA.toFixed(2)} and ${sp.below.floorUA.toFixed(3)} W/K`);
    // the ground for the views
    const gz = bl.gz, at = (x, y) => gz[sim.cellAt(x, y)];
    check('for the views, the ground lies at the floor beyond the walk-out side, 2.2 m up the other walls, and between the two beyond the corners', at(4.5, 7) === 0 && near(at(4.5, 1), ZF, 1e-6) && near(at(1, 4), ZF, 1e-6) && near(at(8, 4), ZF, 1e-6) && at(1, 7.5) > 0.3 && at(1, 7.5) < ZF - 0.3 && at(8, 7.5) > 0.3 && at(8, 7.5) < ZF - 0.3,
      `${at(4.5, 7)} m beyond it, ${at(4.5, 1).toFixed(2)} m on the far side, ${at(1, 7.5).toFixed(2)} and ${at(8, 7.5).toFixed(2)} m beyond its two corners`);
    // a wall half out of the ground, and R-10 under the slab
    const half = cellar({}, { more: (sc) => { sc.walls[1].out = 1.2; sc.basement.floorR = 1.76; } }), sh = S.createSim(half), z1 = 1.3;
    check('a wall 1.2 m out of the ground and 1.3 m in it, with R 1.76 under the slab: that wall by its own depth, the others by the basement\'s, and the floor by both',
      near(sh.below.wallUA, uBelow * ZF * (P - 3.8) + wallU(rConc + 1 / hi, 0, z1) * z1 * 3.8, 1e-9) && near(sh.below.aboveUA, uAbove * (OUT * (P - 3.8) + 1.2 * 3.8), 1e-9) && near(sh.below.floorUA, floorBy(4.8, 3.8, [ZF, z1, ZF, ZF], rSlab + 1.76), 0.003),
      `${sh.below.wallUA.toFixed(2)} W/K to the ground, ${sh.below.aboveUA.toFixed(2)} to the air, floor ${sh.below.floorUA.toFixed(3)}`);
  }

  // --- (c) a door in the walk-out side, and the leaks
  {
    const scene = cellar({}, { more: (sc) => { sc.walls[2].out = S.BASEMENT.all; S.addOpening(sc, sc.walls[2], 2.5, 0.9, 'door', true); } }), sim = S.createSim(scene);
    const span = S.openingSpan(scene.openings[0], 2.5), hO = span[1] - span[0], gO = 0.9 * hO / (1 / S.shutOf(scene.openings[0]).c + 2 / hi), gW = 0.9 * hO * uAbove;
    check('a door in the walk-out side is a full-size door: it loses to the outdoor air what a door of its size passes, in place of that much wall (it stays shut in the moving air, even when it is set open)',
      near(hO, 2.03, 0.01) && near(sim.below.openUA, gO, 1e-9) && near(sim.below.aboveUA, aboveHand - gW, 1e-9) && near(sim.below.wallUA, wallsHand, 1e-9), `${sim.below.openUA.toFixed(2)} W/K through the door, ${(aboveHand - sim.below.aboveUA).toFixed(2)} W/K less through the wall`);
    const leaky = cellar({ leak: 'leaky' }), sl = S.createSim(leaky), ach = S.LEAKS.leaky.ach50, share = (OUT * (P - LW) + H * LW) / (H * P);
    let by = 0, far = 0; for (let k = 0; k < sl.ventCells.length; k++) { const c = sl.ventCells[k], j = (c / sl.nx) | 0; if (j === Math.round(5.9 / sl.dx) - 1 && c % sl.nx > 30 && c % sl.nx < 60) by = sl.ventW[k]; if (j === Math.round(2.1 / sl.dx) && c % sl.nx > 30 && c % sl.nx < 60) far = sl.ventW[k]; }
    check('the leaks go by what stands out of the ground: the basement leaks as that share of all its outside wall says (0.37 here, against 0.12 with 1 ft all round), and a cell beside the walk-out side takes 2.5 m / 1 ft times what a cell on the far side does',
      near(sl.below.tight, share, 1e-9) && near(sl.leakEla, S.leakArea(ach, 4.8 * 3.8 * 2.5) * share, 1e-9) && near(by / far, 2.5 / OUT, 1e-6), `${sl.leakEla.toFixed(1)} cm2, the share ${sl.below.tight.toFixed(3)}; ${(by / far).toFixed(2)} times`);
    const design = { heat: { tout: -10, tin: 20, wind: 0 } }, rl = Loads.report(leaky, sl, design), bl = rl.rooms.find((x) => x.storey === 0);
    check('and the report has the basement\'s leak air by the same share', near(bl.heat.leakFlow, S.leakFlow(S.leakArea(ach, 4.8 * 3.8 * 2.5) * share, 30, 0, 1), 1e-6), `${(bl.heat.leakFlow * 1000).toFixed(2)} L/s`);
  }

  // --- (d) at rest, and the loads report
  {
    const scene = cellar(), sim = S.createSim(scene), up = S.storeySims(scene, sim)[1].sim;
    rest(scene, sim, 30);
    const r = S.roomStats(scene, sim, 0), tin = meanT(sim), heat = sim.units[0].out, toGround = -(r.surface - r.sideLoss), hand = wallsHand * tin + aboveHand * (tin + 10) + floorHand * tin;
    check('at rest, both storeys held at 20 C: the basement\'s heater gives what goes out, and that is near the hand sum for 20 C everywhere: three walls and the floor to the ground at 0 C, the walk-out side and the foot of the other walls to the air at -10 C (a little under it: the air along the cold walk-out wall is cooler than the room\'s average)',
      near(tin, 20, 3e-3) && near(meanT(up), 20, 3e-3) && near(heat, -(r.surface + r.floorLoss) - (r.storeyUp || 0), 0.01) && near(heat, hand, 0.07) && heat < hand && near(-r.floorLoss, floorHand * tin, 0.06) && near(-r.sideLoss, aboveHand * (tin + 10), 0.08) && near(toGround, wallsHand * tin, 0.08),
      `heater ${heat.toFixed(0)} W; by hand ${hand.toFixed(0)} W (to the ground through the walls ${toGround.toFixed(0)} against ${(wallsHand * tin).toFixed(0)}, to the air ${(-r.sideLoss).toFixed(0)} against ${(aboveHand * (tin + 10)).toFixed(0)}, floor ${(-r.floorLoss).toFixed(0)} against ${(floorHand * tin).toFixed(0)})`);
    const design = { heat: { tout: -10, tin: 20, wind: 0 }, cool: { tout: 33, tin: 24, wind: 0, sun: 600, sunFrom: 'S', sunHeight: 40 } }, rep = Loads.report(scene, sim, design), b = rep.rooms.find((x) => x.storey === 0);
    check('the loads report has the hand sums, and the running model\'s figure is within 7% of it', near(b.heat.walls, wallsHand * 20 + aboveHand * 30, 1e-3) && near(b.heat.floor, floorHand * 20, 0.005) && near(b.heat.total, heat, 0.07),
      `${b.heat.total.toFixed(0)} W: walls ${b.heat.walls.toFixed(0)}, floor ${b.heat.floor.toFixed(0)}; the model ${heat.toFixed(0)} W`);
    // summer: the sun on the walk-out side, and on a window in it; none on the walls in the ground
    const glassy = cellar({}, { more: (sc) => { sc.walls[2].out = S.BASEMENT.all; S.addOpening(sc, sc.walls[2], 2.5, 1.2, 'window', false, 'double'); S.addOpening(sc, sc.walls[0], 2.5, 0.8, 'window', false, 'double').z0 = 1.9; } }), sg = S.createSim(glassy);
    const rg = Loads.report(glassy, sg, design), bg = rg.rooms.find((x) => x.storey === 0), fg = rg.rooms.find((x) => x.storey === 1), pieces = Loads.takeoff(glassy, sg).find((x) => x.storey === 0).pieces;
    const walk = pieces.find((p) => p.walkout), dark = pieces.filter((p) => !p.walkout), facing = walk.ox * 0 + walk.oy;      // (the plan's lower side: which way that is, the report says)
    const firstSun = fg.cool.sunWalls, shGlass = Loads.shell(glassy, sg, design).faces.filter((f) => f.glass > 0).length, shPlain = Loads.shell(cellar({}, { plain: true }), S.createSim(cellar({}, { plain: true })), design).faces.filter((f) => f.takes > 0).length;
    check('in the report the sun counts on a walk-out side, its wall and its glass, as on any wall that faces that way, and not on the walls in the ground or a window in them; the year\'s shell has it the same way',
      !!walk && walk.buried === 0 && walk.zf === 0 && dark.length === 3 && dark.every((p) => p.buried > 0 && near(p.zf, ZF, 1e-9)) && bg.cool.sunGlass > 0 && bg.cool.sunWalls > 0 && b.cool.sunWalls > 0 && firstSun > 0
      && near(bg.cool.sunGlass, S.glassOf(glassy.openings[0]).sun * 1.2 * (S.openingSpan(glassy.openings[0], 2.5)[1] - S.openingSpan(glassy.openings[0], 2.5)[0]) * (bg.cool.sunWalls / (uAbove * (H * LW - 1.2 * (S.openingSpan(glassy.openings[0], 2.5)[1] - S.openingSpan(glassy.openings[0], 2.5)[0])) * 0.6 / (hi + 0))), 0.35)
      && shGlass >= 1 && shPlain === 4, `${bg.cool.sunGlass.toFixed(0)} W through the glass of the walk-out side, ${bg.cool.sunWalls.toFixed(0)} W through its sun-warmed wall; ${shGlass} sunlit pane in the year's shell`);
    void facing; void up;
  }

  // --- (e) 3D air
  {
    const scene = cellar({ leak: 'leaky' }, { light: true }); scene.air3d = true;
    const sim = S.createSim(scene), s3 = S3.create3(scene, sim, {});
    const rW = 2.0, P3 = 18, L3 = 5;
    let gB = 0, gA = 0, nWalk = 0, levels = new Set();
    for (let m = 0; m < s3.wallN; m++) {
      const a = s3.wallA[m], b = s3.wallB[m], G = s3.wallGa[m] / 2;
      if (!(s3.roomOf[a] >= 0)) continue;
      if (b < 0) { gA += G; const q = a % s3.sz, j = (q / s3.nx) | 0; if (j === Math.round(6 / s3.h) - 1) { nWalk++; levels.add((a / s3.sz) | 0); } } else gB += G;
    }
    let gF = 0; for (let q = 0; q < s3.nx * s3.ny; q++) gF += s3.botG[q];
    const floor3 = floorBy(5, 4, [ZF, ZF, 0, ZF]);
    check('3D air: the walk-out side loses to the outdoor air at every level, the three other walls level by level to the ground and their top to the air; the floor column by column, by the same sum over the 3D room\'s 5 by 4 m',
      near(gB, wallU(rW + 1 / hi, 0, ZF) * ZF * (P3 - L3), 1e-6) && near(gA, (OUT * (P3 - L3) + 2.5 * L3) / (2 / hi + rW), 1e-6) && levels.size === s3.nz && nWalk >= 25 * s3.nz && near(gF, floor3, 0.01),
      `${gB.toFixed(2)} W/K to the ground, ${gA.toFixed(2)} W/K to the air (${levels.size} levels on the walk-out side); floor ${gF.toFixed(3)} W/K, by hand ${floor3.toFixed(3)}`);
    check('3D air: the leaks by the same share of wall out of the ground', near(s3.leakEla / S.leakArea(S.LEAKS.leaky.ach50, s3.indoorCells.length * s3.h * s3.h * s3.h), sim.below.tight, 1e-6) && s3.ventCells.length > 0, `${s3.leakEla.toFixed(1)} cm2`);
    // a basement in the ground all round: the 3D floor by the hand sum now
    const plain = cellar({}, { plain: true, light: true }); plain.air3d = true;
    const sp = S.createSim(plain), p3 = S3.create3(plain, sp, {});
    let gP = 0; for (let q = 0; q < p3.nx * p3.ny; q++) gP += p3.botG[q];
    check('3D air: a basement in the ground all round has its floor by the hand sum over its own 5 by 4 m too', near(gP, floorBy(5, 4, [ZF, ZF, ZF, ZF]), 0.01), `${gP.toFixed(3)} W/K; by hand ${floorBy(5, 4, [ZF, ZF, ZF, ZF]).toFixed(3)}`);
  }
  {
    // 3D air at rest
    const scene = cellar({}, { light: true }); scene.air3d = true;
    const sim = S.createSim(scene), s3 = S3.create3(scene, sim, {}), air3 = { view: (st) => (st.live ? S3.view3(s3) : null) };
    let gB = 0, gA = 0; for (let m = 0; m < s3.wallN; m++) { const a = s3.wallA[m], b = s3.wallB[m], G = s3.wallGa[m] / 2; if (!(s3.roomOf[a] >= 0)) continue; if (b < 0) gA += G; else gB += G; }
    let gF = 0; for (let q = 0; q < s3.nx * s3.ny; q++) gF += s3.botG[q];
    let dt = 20;
    S.joinStoreys(scene, sim, air3);
    while (s3.time < 8 * 3600) {
      S3.ffBegin3(scene, sim, s3, dt); S.ffStoreys.begin(scene, sim, dt, air3);
      for (let k = 0; k < S3.FF_SPIN3; k++) { s3.step(S3.DT3); s3.addMean(); sim.time = s3.time; S.ffStoreys.spin(scene, sim); }
      const used = dt; dt = S3.ffEnd3(s3, used); sim.time = s3.time; dt = Math.min(dt, S.ffStoreys.end(scene, sim, used));
    }
    const st = S3.roomStats3(scene, sim, s3, 0), tin = meanT(s3), heat = s3.units[0].out, hand = gB * tin + gA * (tin + 10) + gF * tin;
    check('3D air at rest: the heater gives what goes out through the walls, the floor and up to the storey above, near the hand sum for the room\'s average temperature',
      near(tin, 20, 0.03) && near(heat, -(st.surface + st.floorLoss) - (st.storeyUp || 0), 0.03) && near(heat, hand, 0.15) && isFinite(heat), `heater ${heat.toFixed(0)} W; walls ${(-st.surface).toFixed(0)} W, floor ${(-st.floorLoss).toFixed(0)} W; by hand for ${tin.toFixed(1)} C everywhere ${hand.toFixed(0)} W`);
  }

  // --- (f) two versions, the report to print
  {
    const scene = cellar({}, { plain: true }), sim = S.createSim(scene), other = JSON.parse(JSON.stringify(scene)); other.walls[2].out = S.BASEMENT.all; other.walls[1].out = 1.2;
    const diffs = Compare.differences(scene, other, {}).map((l) => l.text), none = Compare.differences(other, JSON.parse(JSON.stringify(other)), {});
    const so = S.createSim(other), facts = Report.constructions(other, so, { heat: { tout: -10, tin: 20, wind: 0 } }, false), fact = (facts.facts || facts).find((x) => x[0] === 'Basement');
    check('two versions that differ in a walk-out side say so, and the report to print names it', diffs.some((t) => /^Basement: /.test(t) && /walk-out side/.test(t) && /a wall 1\.2/.test(t)) && none.length === 0 && !!fact && /one side is a walk-out/.test(fact[1]) && /one wall has a height out of the ground of its own/.test(fact[1]),
      (diffs.find((t) => /^Basement/.test(t)) || 'nothing') + ' | ' + (fact ? fact[1] : 'no fact'));
    void sim;
  }
}
console.log('L30. a crawl space as a space of its own');
{
  const S3 = require(path.join(__dirname, '..', 'js', 'scene3.js')), Report = require(path.join(__dirname, '..', 'js', 'report.js')), Season = require(path.join(__dirname, '..', 'js', 'season.js'));
  const Sizing = require(path.join(__dirname, '..', 'js', 'sizing.js')), Compare = require(path.join(__dirname, '..', 'js', 'compare.js'));
  // One room, 4.8 by 3.8 m inside and 2.5 m high, over a crawl space with a bare floor (R 0.35). Nothing leaks,
  // R-19 over the ceiling with no roof drawn, no heat stored but in the air and the walls, a heater on a thermostat
  // at 20 C. It is -10 C outdoors with no wind, and the deep ground is at 10 C, so the ground near the surface is at
  // 0 C. The crawl space: 3 ft high, the floor over it 18 in above the ground, walls of bare block, open vents.
  const house = (env, crawl, more) => {
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: -10, tinit: 20, wind: 0, rhOut: 50, rhIn: 40, mass: 'none', ceiling: 'r19', leak: 'none', floor: 'crawl', tground: 10 }, env || {});
    s.roof = { kind: 'none' };
    S.addRoom(s, 2, 2, 7, 6, 'stud2x4', 0.2);
    const sc = S.normalize(s);
    S.addDevice(sc, 'heater', 5.5, 4, 0, { power: 4000, tstat: true, setpoint: 20 });
    if (crawl !== null) S.setCrawl(sc, crawl || true);
    if (more) more(sc);
    return sc;
  };
  const DT = S.SIM_DT, K = 1.4, hi = FILM_STILL, A = 4.8 * 3.8, P = 2 * (4.8 + 3.8), HC = 0.9144, OUT = 0.4572, ZB = HC - OUT, RW = 0.2, uF = 1 / (0.35 + 2 / hi);
  const meanT = (o) => { let t = 0; for (const c of o.indoorCells) t += o.T[c]; return t / o.indoorCells.length; };
  const wallU = (r, z1, z2) => 2 * K / (Math.PI * (z2 - z1)) * (Math.log(z2 + 2 * K * r / Math.PI) - Math.log(z1 + 2 * K * r / Math.PI));
  // its earth floor a by b by hand, on a fine grid: from each point to the nearest wall, with half the depth it lies under the ground
  const earth = (a, b, zb) => { const n = 480; let s = 0; for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const x = (i + 0.5) * a / n, y = (j + 0.5) * b / n; s += 1 / (1 / hi + Math.PI * (Math.min(x, a - x, y, b - y) + zb / 2) / K); } return s * a * b / n / n; };
  const gA0 = P * OUT / (2 / hi + RW), gB0 = P * ZB * wallU(RW + 1 / hi, 0, ZB), gG0 = earth(4.8, 3.8, ZB), AV = A / 150;
  const windK = Math.pow(27, 0.14) * Math.pow(0.3 / 370, 0.22);
  const ventBy = (av, wind, dT) => Math.hypot(0.3 * av / 2 * windK * wind, 0.6 * av / 3 * Math.sqrt(9.81 * 0.2 * Math.abs(dT) / 283));
  // where it rests, by hand: the heat down through the floor is what its walls, the ground and its air carry off
  const restBy = (o) => {
    let T = o.tin, q = 0;
    for (let k = 0; k < 200; k++) { q = ventBy(o.av == null ? AV : o.av, o.wind || 0, T - o.tout); const gV = AIR.rhoCp * (q + (o.qUp || 0)), gA = (o.gA == null ? gA0 : o.gA); T = 0.5 * T + 0.5 * ((o.uaF == null ? uF * A : o.uaF) * o.tin + (gA + gV) * o.tout + (o.gE == null ? gB0 + gG0 : o.gE) * o.tnear) / ((o.uaF == null ? uF * A : o.uaF) + gA + gV + (o.gE == null ? gB0 + gG0 : o.gE)); }
    return { T, q };
  };
  const rest = (scene, sim, hours) => { let dt = 5; while (sim.time < hours * 3600) { S.ffBegin(sim, dt, scene); for (let k = 0; k < S.FF_SPIN; k++) { sim.step(DT); sim.addMean(); } dt = S.ffEnd(sim, dt); } };

  // --- (a) the setting, and what is kept of it
  {
    const scene = house(), Kc = S.crawlOf(scene), plain = house({}, null);
    check('a crawl space of its own: 3 ft high, the floor over it 18 in above the ground and its earth floor 18 in under it, walls of bare block, open vents, 1 sq ft of them for each 150 sq ft of floor; without the setting there is none, and the ground is level with the floor',
      S.hasCrawl(scene) && near(Kc.height, HC, 1e-9) && near(Kc.out, OUT, 1e-9) && near(Kc.zb, ZB, 1e-9) && Kc.wallR === 0 && Kc.rw === RW && Kc.vents === 'open' && near(Kc.per, 1 / 150, 1e-12) && near(S.groundLevel(scene), -OUT, 1e-9)
      && !S.hasCrawl(plain) && S.crawlOf(plain) === null && S.groundLevel(plain) === 0 && S.FLOORS.crawl.crawl && S.FLOORS.crawl19.crawl && !S.FLOORS.basement.crawl && !S.FLOORS.slab.crawl && S.floorOf({ floor: 'crawl', floorR: 2 }).crawl === true,
      `${Kc.height} m high, ${Kc.out} m above the ground, vents ${(Kc.per * 150).toFixed(2)} per 150`);
    const again = S.normalize(JSON.parse(JSON.stringify(Object.assign({}, scene, { crawl: { height: 1.2, out: 0.3, wallR: 1.76, vents: 'none' } }))));
    const junk = S.normalize(JSON.parse(JSON.stringify(Object.assign({}, scene, { crawl: { height: 'tall', out: 9, wallR: -3, vents: 'windows' } })))), side = S.normalize(Object.assign(S.newScene('section'), { crawl: { height: 1 } }));
    const ft = S.normalize(JSON.parse(JSON.stringify(Object.assign({}, scene, { crawl: { height: 1, out: 0.5 } })))); S.convertGrid(ft, 'ft');
    const off = JSON.parse(JSON.stringify(scene)), had = S.setCrawl(off, null);
    check('a saved file keeps it and brings junk into range; a side view has none; in feet its heights go to the nearest inch; and it can be taken away again',
      again.crawl.height === 1.2 && again.crawl.out === 0.3 && again.crawl.wallR === 1.76 && again.crawl.vents === 'none' && S.crawlOf(again).per === 0 && near(S.crawlOf(again).rw, RW + 1.76, 1e-9)
      && near(junk.crawl.height, HC, 1e-9) && junk.crawl.out === junk.crawl.height && junk.crawl.wallR == null && junk.crawl.vents === 'open' && !side.crawl
      && near(ft.crawl.height, 39 * 0.0254, 1e-6) && near(ft.crawl.out, 20 * 0.0254, 1e-6) && had === true && !off.crawl && !S.setCrawl(off, null),
      `1 m is ${(ft.crawl.height / 0.0254).toFixed(0)} in, 0.5 m is ${(ft.crawl.out / 0.0254).toFixed(0)} in on the foot grid`);
  }

  // --- (b) the air through its vents
  {
    const q = S.crawlVentFlow;
    check('the air through its vents: none in still air at one temperature; with wind, 0.3 x half the vents x the wind at their height (a third of the weather\'s, by the handbook\'s power law for a spot 0.3 m up among houses); in still air the two-way trade through an opening 0.2 m tall; together the root of the sum of their squares',
      q(0.12, 0, 0) === 0 && q(0, 5, 10) === 0 && near(windK, 0.331, 2e-3) && near(q(0.12, 4, 0), 0.3 * 0.06 * windK * 4, 1e-9) && near(q(0.12, 0, 9), 0.6 * 0.12 / 3 * Math.sqrt(9.81 * 0.2 * 9 / 283), 1e-9) && near(q(0.12, 0, -9), q(0.12, 0, 9), 1e-12)
      && near(q(0.12, 4, 9), Math.hypot(q(0.12, 4, 0), q(0.12, 0, 9)), 1e-9) && near(q(0.24, 4, 9), 2 * q(0.12, 4, 9), 1e-9),
      `${(q(0.12, 4, 0) * 1000).toFixed(1)} L/s through 0.12 m2 in a 4 m/s wind, ${(q(0.12, 0, 9) * 1000).toFixed(1)} L/s in still air 9 K apart`);
  }

  // --- (c) what the model is given
  {
    const scene = house(), sim = S.createSim(scene), cr = sim.crawl;
    let dn = 0; for (const c of sim.dnCells) dn += sim.dnH[c]; dn *= sim.dx * sim.dx * sim.depth;
    check('the floor over it: every cell of the room\'s floor passes to the crawl space\'s air what a bare floor does with still air on both faces, and nothing goes by the old rule; its walls run under the room\'s 17.2 m of outside wall',
      !!cr && cr.cells.length === 1824 && sim.dnCells.length === 1824 && near(cr.uaFloor, uF * A, 1e-6) && near(dn, uF * A, 1e-6) && sim.botCells.length === 0 && near(cr.area, A, 1e-9) && near(cr.per, P, 1e-9) && near(cr.volume, A * HC, 1e-9),
      `${cr.uaFloor.toFixed(2)} W/K through the floor; by hand ${(uF * A).toFixed(2)}`);
    check('its walls: 18 in above the ground to the outdoor air, 18 in under it to the ground by the handbook\'s sum; its earth floor to the ground too, every point by how far it is from those walls; its vents 1/150 of the floor',
      near(cr.per * cr.out / (2 / hi + cr.rw), gA0, 1e-9) && near(cr.uaBuried, gB0, 1e-9) && near(cr.uaGround, gG0, 0.004) && near(cr.vent, AV, 1e-9) && cr.rim.length >= 4 && cr.cap === AIR.rhoCp * cr.volume,
      `${gA0.toFixed(2)} W/K to the air, ${cr.uaBuried.toFixed(2)} W/K through the walls to the ground, ${cr.uaGround.toFixed(2)} W/K through its earth floor (by hand ${gG0.toFixed(2)}); ${(cr.vent * 1e4).toFixed(0)} cm2 of vents`);
    const by = restBy({ tin: 20, tout: -10, tnear: 0 }), b = S.crawlBalance(cr, { tin: 20, tout: -10, tnear: 0, wind: 0, qUp: 0, wOut: 0.0008 });
    check('where it rests on this day, by hand: the heat that comes down through the floor is what its walls, the ground and the air through its vents carry off', near(b.T + 100, by.T + 100, 1e-4) && near(b.flow, by.q, 1e-4) && near(sim.crawl.state.T + 100, b.T + 100, 1e-6) && b.T > 0 && b.T < 10
      && near(b.floor, uF * A * (20 - by.T), 1e-3) && near(b.ach, by.q * 3600 / (A * HC), 1e-3), `${b.T.toFixed(2)} C; by hand ${by.T.toFixed(2)} C; ${(b.flow * 1000).toFixed(1)} L/s through the vents, ${b.ach.toFixed(2)} changes an hour`);
    // it starts there
    check('the layout starts with the crawl space where it would rest, and the rooms\' floors are told its temperature', sim.crawl.state.T != null && near(sim.dnT[cr.cells[0]] + 100, sim.crawl.state.T + 100, 1e-6) && near(sim.dnT[cr.cells[900]] + 100, sim.crawl.state.T + 100, 1e-6), `${sim.crawl.state.T.toFixed(2)} C`);
  }

  // --- (d) at rest, against the hand sum and against the simple rule
  {
    const scene = house(), sim = S.createSim(scene);
    rest(scene, sim, 30);
    const r = S.roomStats(scene, sim, 0), now = S.crawlNow(sim), tin = meanT(sim), heat = sim.units[0].out, by = restBy({ tin, tout: -10, tnear: 0 }), p = now.parts;
    check('at rest the heater gives what goes out through the walls, the ceiling and the floor; the floor loses to the crawl space what its R-value says for the room at 20 C and the crawl space where the hand sum puts it',
      near(tin, 20, 2e-3) && near(heat, -(r.surface + r.floorLoss), 0.01) && near(-r.floorLoss, uF * A * (tin - by.T), 0.01) && near(r.crawlLoss, r.floorLoss, 1e-9) && Math.abs(r.storeyDown) < 1e-6 && Math.abs(now.T - by.T) < 0.05,
      `heater ${heat.toFixed(0)} W, ${(-r.floorLoss).toFixed(0)} W of it down through the floor; the crawl space at ${now.T.toFixed(2)} C, by hand ${by.T.toFixed(2)} C`);
    check('the crawl space\'s own books: what came down through the floor, as the solver counted it, is what left through its walls, into the ground and with the air through its vents',
      Math.abs(p.floor + p.air + p.vents + p.up + p.ground - p.stored) < 1e-6 * p.floor && Math.abs(p.stored) < 0.5 && near(p.floor, -r.floorLoss, 0.01) && near(-p.air, gA0 * (now.T + 10), 1e-3) && near(-p.ground, (gB0 + gG0) * now.T, 0.005) && p.up === 0,
      `${p.floor.toFixed(0)} W down; ${(-p.air).toFixed(0)} W through its walls to the air, ${(-p.ground).toFixed(0)} W to the ground, ${(-p.vents).toFixed(0)} W with the air through the vents`);
    const plain = house({}, null), sp = S.createSim(plain);
    rest(plain, sp, 30);
    const rp = S.roomStats(plain, sp, 0);
    check('by the simple rule the same floor loses to a space three quarters of the way to outdoors, at -2.5 C; worked out, this crawl space sits warmer, since the ground under it is at 0 C, and the floor loses less',
      !sp.crawl && sp.botCells.length === 1824 && near(-rp.floorLoss, uF * A * 0.75 * 30, 0.01) && -r.floorLoss < -rp.floorLoss && now.T > -2.5, `${(-rp.floorLoss).toFixed(0)} W by the rule, ${(-r.floorLoss).toFixed(0)} W worked out`);
    // vents shut, no vents, insulated walls, wind
    const at = (crawl, env) => { const sc = house(env, crawl), sm = S.createSim(sc); return sm.crawl.state.T; };
    const open = at(true), shut = at({ vents: 'shut' }), none = at({ vents: 'none' }), warm = at({ vents: 'none', wallR: 1.76 }), windy = at(true, { wind: 6 }), noneBy = restBy({ tin: 20, tout: -10, tnear: 0, av: 0 }).T;
    const gAw = P * OUT / (1 / hi + RW + 1.76 + 1 / hi), gBw = P * ZB * wallU(RW + 1.76 + 1 / hi, 0, ZB), warmBy = restBy({ tin: 20, tout: -10, tnear: 0, av: 0, gA: gAw, gE: gBw + gG0 }).T;
    check('wind through open vents cools it, shutting them warms it, a sealed one is warmer still, and insulation on its walls warmer again: each where the hand sum puts it',
      windy < open && open < shut && shut < none && none < warm && Math.abs(none - noneBy) < 0.02 && Math.abs(warm - warmBy) < 0.02 && Math.abs(shut - restBy({ tin: 20, tout: -10, tnear: 0, av: A / 1500 }).T) < 0.02,
      `${windy.toFixed(2)} C with a 6 m/s wind, ${open.toFixed(2)} C in still air, ${shut.toFixed(2)} C with the vents shut, ${none.toFixed(2)} C sealed, ${warm.toFixed(2)} C sealed with R 1.76 on its walls (by hand ${noneBy.toFixed(2)} and ${warmBy.toFixed(2)})`);
  }

  // --- (e) the leak air that comes up through the floor, and the report against the running model
  {
    const scene = house({ leak: 'leaky' }), sim = S.createSim(scene);
    rest(scene, sim, 30);
    const now = S.crawlNow(sim), r = S.roomStats(scene, sim, 0), tin = meanT(sim), heat = sim.units[0].out, qIn = S.leakInflow(sim), by = restBy({ tin, tout: -10, tnear: 0, qUp: 0.5 * qIn });
    check('with leaks: half of the leak air comes up through the floor, and it is the crawl space\'s own air. It comes in at the crawl space\'s temperature, and that much outdoor air takes its place down there, which cools it',
      sim.crawlAir === 0.5 && sim.leakAir === null && near(sim.tLeak + 100, -10 + 0.5 * (now.T + 10) + 100, 1e-6) && Math.abs(now.T - by.T) < 0.05 && near(now.parts.up, AIR.rhoCp * 0.5 * qIn * (-10 - now.T), 0.01) && qIn > 0 && now.T < restBy({ tin, tout: -10, tnear: 0 }).T,
      `${(qIn * 1000).toFixed(2)} L/s leaks in, half of it by way of the crawl space at ${now.T.toFixed(2)} C (by hand ${by.T.toFixed(2)} C): the leak air comes in at ${sim.tLeak.toFixed(2)} C on the average`);
    const design = { heat: { tout: -10, tin: 20, wind: 0 }, cool: { tout: 33, tin: 24, wind: 0, sun: 0, rhOut: 50, rhIn: 50 } }, rep = Loads.report(scene, sim, design), rm = rep.rooms[0];
    check('the loads report has it the same way, and is the running model\'s figure: the floor to the crawl space, the leaks with half their air at its temperature, and the crawl space itself where the model has it',
      !!rep.crawl && Math.abs(rep.crawl.heat.T - now.T) < 0.1 && near(rm.heat.floor, -r.floorLoss, 0.02) && near(rm.heat.leaks, -r.leakLoss, 0.04) && near(rm.heat.total, heat, 0.03) && near(rm.heat.floor, uF * A * (20 - rep.crawl.heat.T), 1e-6)
      && near(rm.heat.leaks, AIR.rhoCp * rm.heat.leakFlow * (30 - 0.5 * (rep.crawl.heat.T + 10)), 1e-6) && rep.notes.some((t) => /crawl space is worked out as a space of its own/.test(t)),
      `report ${rm.heat.total.toFixed(0)} W (floor ${rm.heat.floor.toFixed(0)}, leaks ${rm.heat.leaks.toFixed(0)}); the model ${heat.toFixed(0)} W (floor ${(-r.floorLoss).toFixed(0)}, leaks ${(-r.leakLoss).toFixed(0)})`);
    check('in summer the report takes nothing off the load where the crawl space is cooler than the rooms, and counts the floor where it is warmer', rm.cool.floor >= 0 && near(rm.cool.floor, Math.max(0, uF * A * (rep.crawl.cool.T - 24)), 1e-6) && rep.crawl.cool.T > 20 && rep.crawl.cool.T < 33,
      `the crawl space at ${rep.crawl.cool.T.toFixed(1)} C on the summer day, ${rm.cool.floor.toFixed(0)} W up through the floor`);
  }

  // --- (f) moisture
  {
    const scene = house(), sim = S.createSim(scene), cr = sim.crawl;
    // a humid summer day: 30 C and 70% outdoors, the deep ground at 12 C, the rooms at 24 C, a light wind
    const wOut = psy.wFromRh(30, 0.7), o = { tin: 24, tout: 30, tnear: 21, wind: 3, qUp: 0, wOut }, dry = S.crawlBalance(cr, o), damp = S.crawlBalance(cr, Object.assign({ damp: true }, o));
    const ts = dry.T - Math.min(1, cr.uaGround / (hi * A)) * (dry.T - 21), kg = 2.0 / AIR.cp * A, m = AIR.rho * dry.flow, ws = psy.wSat(ts);
    check('its moisture: over dry or covered ground its air holds what the outdoor air holds, and being cooler than outdoors it is nearer to saturation; over damp bare earth the earth gives off water as well, by how far the air is from what air at the earth\'s surface can hold',
      dry.w === wOut && dry.rh > 0.7 && near(dry.ts, ts, 1e-9) && ws > wOut && near(damp.w, (m * wOut + kg * ws) / (m + kg), 1e-9) && damp.w > dry.w && damp.rh > dry.rh && near(damp.T, dry.T, 1e-12),
      `${(dry.rh * 100).toFixed(0)}% over covered ground, ${(damp.rh * 100).toFixed(0)}% over damp earth, at ${dry.T.toFixed(1)} C with 70% at 30 C outdoors`);
    // muggy air over cold ground: water comes out of it
    const cold = S.crawlBalance(cr, { tin: 24, tout: 30, tnear: 12, wind: 0.5, qUp: 0, wOut: psy.wFromRh(30, 0.9) });
    check('muggy outdoor air over ground colder than its dew point: water comes out of the air onto the ground, even a covered one, and the air ends up between the two', psy.wSat(cold.ts) < psy.wFromRh(30, 0.9) && cold.w < psy.wFromRh(30, 0.9) && cold.w > psy.wSat(cold.ts) && cold.rh > 0.9,
      `${(cold.rh * 100).toFixed(0)}% in the crawl space, its earth at ${cold.ts.toFixed(1)} C`);
    // the running model gets there
    const wet = house({ tout: 30, tinit: 24, rhOut: 70, wind: 3, tground: 12, ground: 'damp' }, true, (sc) => { sc.devices.length = 0; S.addDevice(sc, 'cooler', 5.5, 4, 0, { power: -3000, tstat: true, setpoint: 24 }); });
    const sw = S.createSim(wet);
    sw.crawl.state.w = 0.004; sw.crawl.state.T = 15;      // (begun dry and cool, to see it move)
    rest(wet, sw, 40);
    const nw = S.crawlNow(sw), bw = S.crawlBalance(sw.crawl, { tin: meanT(sw), tout: 30, tnear: 21, wind: 3, qUp: 0, wOut: sw.humOut, damp: true });
    check('begun dry and cool, the running model\'s crawl space comes to the temperature and the moisture the balance gives', Math.abs(nw.T - bw.T) < 0.15 && near(nw.w, bw.w, 0.01) && nw.parts.earthWater > 0 && nw.rh > 0.7,
      `${nw.T.toFixed(2)} C and ${(nw.rh * 100).toFixed(0)}%; the balance ${bw.T.toFixed(2)} C and ${(bw.rh * 100).toFixed(0)}%`);
  }

  // --- (g) with heat stored: the books through a cold snap
  {
    const scene = house({ mass: 'medium' }), sim = S.createSim(scene), cr = sim.crawl;
    const t0 = cr.state.T;
    scene.env.tout = -20; S.applyWeather(scene, sim);
    let got = 0, lost = 0, worst = 0;
    for (let k = 0; k < 400; k++) {
      S.control(sim, DT);
      if (cr.parts && k > 0) { const p = cr.parts; got += p.floor * DT; worst = Math.max(worst, Math.abs(p.floor + p.air + p.vents + p.up + p.ground - p.stored)); }
      lost -= S.roomStats(scene, sim, 0).crawlLoss * DT;
      sim.step(DT);
    }
    check('with heat stored in its earth and framing (100 kJ/K for each m2) it moves slowly; through a cold snap every joule the rooms\' floors give up is a joule the crawl space gets, and its own sum closes at every step',
      near(cr.cap, AIR.rhoCp * A * HC + 1e5 * A, 1e-9) && cr.state.T < t0 && cr.state.T > t0 - 0.5 && near(got, lost, 0.01) && worst < 1e-6 * Math.abs(got / (400 * DT)) + 1e-9,
      `${(got / 1000).toFixed(1)} kJ down through the floor as the crawl space counted it, ${(lost / 1000).toFixed(1)} kJ as the rooms lost it; it cooled ${(t0 - cr.state.T).toFixed(3)} K in ${(400 * DT / 60).toFixed(0)} minutes`);
  }

  // --- (h) two rooms, one over a crawl space and one on a slab; and a house on two storeys
  {
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: -10, tinit: 20, wind: 0, mass: 'none', ceiling: 'r19', leak: 'leaky', floor: 'slab', tground: 10 });
    s.roof = { kind: 'none' };
    S.addRoom(s, 2, 2, 7, 6, 'stud2x4', 0.2); S.addRoom(s, 7, 2, 11, 6, 'stud2x4', 0.2);
    const scene = S.normalize(s), s0 = S.createSim(scene);
    S.setRoomShell(scene, s0, 0, { floor: 'crawl19' }); S.setCrawl(scene, true);
    const sim = S.createSim(scene), cr = sim.crawl, aA = 4.8 * 3.8, aB = 3.8 * 3.8;
    let slabCells = 0; for (const c of sim.botCells) if (sim.roomOf[c] === 1) slabCells++;
    check('one room over a crawl space and one on a slab: the crawl space is under the first room only, with walls under that room\'s own outside walls; the slab keeps its edge loss; and the leak air that comes up is that room\'s share of the floor',
      !!cr && near(cr.area, aA, 1e-9) && near(cr.per, 4.8 * 2 + 3.8, 0.03) && near(cr.uaFloor, aA / (3.3 + 2 / hi), 1e-6) && sim.botCells.length > 0 && slabCells === sim.botCells.length && near(sim.crawlAir, 0.5 * aA / (aA + aB), 1e-6) && sim.leakAir === null,
      `${cr.area.toFixed(2)} m2 of crawl space with ${cr.per.toFixed(1)} m of wall; ${(sim.crawlAir * 100).toFixed(1)}% of the leak air comes up through it`);
    // two storeys over a crawl space
    const two = house(); S.addStorey(two, two.walls.slice(0, 4)); S.showStorey(two, 0);
    const st = S.createSim(two), sts = S.storeySims(two, st);
    check('a house on two storeys: the crawl space is under the storey that stands on the ground, and the storey over that one has none', sts.length === 2 && !!sts[0].sim.crawl && !sts[1].sim.crawl && sts[1].sim.crawlAir === 0 && sts[1].sim.botCells.length === 0, `${sts.length} storeys`);
    // a basement under one room, a crawl space under the other
    const mix = S.normalize(Object.assign(S.newScene('plan'), {}));
    mix.env = Object.assign(mix.env, { tout: -10, tinit: 20, wind: 0, mass: 'none', ceiling: 'r19', leak: 'none', floor: 'crawl', tground: 10 }); mix.roof = { kind: 'none' };
    S.addRoom(mix, 2, 2, 7, 6, 'stud2x4', 0.2); S.addRoom(mix, 7, 2, 11, 6, 'stud2x4', 0.2);
    S.addDevice(mix, 'heater', 4.5, 4, 0, { power: 4000, tstat: true, setpoint: 20 }); S.addDevice(mix, 'heater', 9, 4, 0, { power: 4000, tstat: true, setpoint: 20 });
    S.addBasement(mix, mix.walls.slice(0, 4)); S.setCrawl(mix, true);
    const sb = S.createSim(mix), all = S.storeySims(mix, sb), up = all[1].sim, B = S.basementOf(mix), Km = S.crawlOf(mix);
    S.joinStoreys(mix, sb);
    let dt = 5; while (sb.time < 6 * 3600) { S.ffBegin(sb, dt, mix); S.ffStoreys.begin(mix, sb, dt); for (let k = 0; k < S.FF_SPIN; k++) { sb.step(DT); sb.addMean(); S.ffStoreys.spin(mix, sb); } const used = dt; dt = Math.min(S.ffEnd(sb, used), S.ffStoreys.end(mix, sb, used)); }
    const upScene = all[1].scene, rA = S.roomStats(upScene, up, 0), rB = S.roomStats(upScene, up, 1);
    check('a basement under one room and a crawl space under the other: the floor over the crawl space stands as far above the ground as the basement puts it, and the first floor loses through one floor to the basement\'s air and through the other to the crawl space\'s, each by its own term',
      !sb.crawl && !!up.crawl && near(Km.out, B.out + S.FLOOR_T, 1e-9) && near(up.crawl.area, aB, 0.01) && rA.crawlLoss === 0 && Math.abs(rA.storeyDown) > 1 && rB.crawlLoss < -50 && Math.abs(rB.storeyDown) < 1e-6 && near(rB.crawlLoss, -uF * aB * (rB.temp - up.crawl.state.T), 0.02),
      `the room over the basement trades ${rA.storeyDown.toFixed(0)} W with it; the room over the crawl space loses ${(-rB.crawlLoss).toFixed(0)} W to it, at ${up.crawl.state.T.toFixed(1)} C`);
  }

  // --- (i) the year, the load line, two versions, the report to print
  {
    const scene = house({ leak: 'leaky' }), sim = S.createSim(scene), design = { heat: { tout: -10, tin: 20, wind: 0 }, cool: { tin: 26 }, price: 0.2 };
    const sh = Loads.shell(scene, sim, design), L = Loads.shellLoss(sh, 30, 0), ct = Loads.crawlTerms(sh, 20, -10, 0, null, L.flows[sh.crawl.level]), rep = Loads.report(scene, sim, design);
    check('the building\'s shell for the year: the crawl space is kept apart, and at the winter day the shell with it loses what the report says; so does the heating load line',
      !!sh.crawl && sh.crawl.air === 0.5 && sh.crawl.level === 0 && near(ct.T + 100, rep.crawl.heat.T + 100, 1e-9) && near(L.total * 30 + ct.loss, rep.heat.total, 1e-6) && near(ct.loss, ct.k * 30 - ct.gain, 1e-9) && ct.gain > 0
      && near(Sizing.loadLine(scene, sim, design).need(-10), rep.heat.total, 1e-6), `${(L.total * 30 + ct.loss).toFixed(1)} W by the shell, ${rep.heat.total.toFixed(1)} W in the report; ${ct.k.toFixed(2)} W/K through the crawl space to outdoors, ${ct.gain.toFixed(0)} W back from the ground`);
    const year = (fn) => {
      const wx = { place: 'Made up', lat: 44, lon: -100, tz: -7, n: 0, published: null, t: [], dew: [], wind: [], sun: [], level: [], sky: [], doy: [], hour: [] };
      for (let d = 1; d <= 365; d++) for (let h = 0; h < 24; h++) { const x = fn(d, h); wx.t.push(x.t); wx.dew.push(x.t - 5); wx.wind.push(3); wx.sun.push(0); wx.level.push(0); wx.sky.push(0); wx.doy.push(d); wx.hour.push(h + 0.5); wx.n++; }
      return wx;
    };
    // the same cold hour all year: the deep ground is then that cold too
    const cold = Season.season(scene, sim, design, year(() => ({ t: -10 })), {}), L3 = Loads.shellLoss(sh, 30, 3), c3 = Loads.crawlTerms(sh, 20, -10, 3, -10, L3.flows[0]);
    check('a year of one cold hour: every hour loses what the shell and the crawl space lose in that weather, with the deep ground at the year\'s own average; and the year says how cold the crawl space ran',
      near(cold.heat.need, (L3.total * 30 + c3.loss) * 8760 / 1000, 2e-3) && !!cold.crawl && near(cold.crawl.low + 100, c3.T + 100, 1e-6) && near(cold.crawl.high + 100, c3.T + 100, 1e-6) && cold.crawl.hours === 8760 && cold.crawl.deep === -10,
      `${cold.heat.need.toFixed(0)} kWh; the crawl space at ${cold.crawl.low.toFixed(1)} C all year`);
    // a humid summer: hours at 80% or more
    const muggy = Season.season(scene, sim, design, year((d) => ({ t: d > 150 && d < 250 ? 27 : 5 })), {});
    check('a year with a muggy summer counts the hours the crawl space\'s air is at 80% humidity or more: outdoor air with a dew point 5 K under its temperature, cooled by the ground', muggy.crawl.damp > 1000 && muggy.crawl.damp < 8760 && muggy.crawl.high < 27 && muggy.crawl.low > 0,
      `${muggy.crawl.damp} hours at 80% or more; from ${muggy.crawl.low.toFixed(1)} to ${muggy.crawl.high.toFixed(1)} C through the year`);
    const other = JSON.parse(JSON.stringify(scene)); other.crawl = { height: 1.2, out: 0.3, wallR: 1.76, vents: 'none' };
    const ruled = JSON.parse(JSON.stringify(scene)); delete ruled.crawl;
    const diffs = Compare.differences(scene, other, {}).map((l) => l.text), back = Compare.differences(ruled, scene, {}).map((l) => l.text), none = Compare.differences(scene, JSON.parse(JSON.stringify(scene)), {});
    const facts = Report.constructions(scene, sim, design, false), fact = (facts.facts || facts).find((x) => x[0] === 'Crawl space');
    check('two versions that differ in the crawl space say so, and the report to print names it', diffs.length === 1 && /^Crawl space: /.test(diffs[0]) && /no vents/.test(diffs[0]) && back.length === 1 && /by the simple rule/.test(back[0]) && none.length === 0 && !!fact && /space of its own/.test(fact[1]) && /open vents/.test(fact[1]),
      diffs[0] + ' | ' + (fact ? fact[1] : 'no fact'));
    // taken away again: the rule, as it was
    const was = house({ leak: 'leaky' }, null), sw = S.createSim(was), off = house({ leak: 'leaky' }); S.setCrawl(off, null);
    const so = S.createSim(off);
    let same = so.botCells.length === sw.botCells.length && so.dnCells.length === 0 && so.crawl === null && so.tLeak === sw.tLeak && so.humLeak === sw.humLeak;
    for (let c = 0; c < so.n && same; c++) if (so.botH[c] !== sw.botH[c] || so.T[c] !== sw.T[c]) same = false;
    check('taken away again, the layout is as it was by the simple rule, to the last bit', same, `${so.botCells.length} cells of floor on the rule`);
  }

  // --- (j) 3D air
  {
    const scene = house(); scene.air3d = true;
    const sim = S.createSim(scene), s3 = S3.create3(scene, sim, {}), c3 = s3.crawl;
    let g = 0; for (const q of s3.dnCols) g += s3.dnG[q];
    let bot = 0; for (let q = 0; q < s3.nx * s3.ny; q++) bot += s3.botG[q];
    check('3D air: the columns over the crawl space pass down to its air what the floor of each does, over the 3D room\'s own 5 by 4 m; it is the same crawl space the flat picture has, air and all',
      !!c3 && c3.state === sim.crawl.state && c3.cols.length === 500 && s3.dnCols.length === 500 && near(g, 20 * uF, 1e-6) && near(c3.uaFloor, 20 * uF, 1e-6) && bot === 0 && s3.crawlAir === 0.5 && s3.leakAir === null, `${g.toFixed(2)} W/K through the floor of ${c3.cols.length} columns`);
    let dt = 20;
    while (s3.time < 8 * 3600) { S3.ffBegin3(scene, sim, s3, dt); for (let k = 0; k < S3.FF_SPIN3; k++) { s3.step(S3.DT3); s3.addMean(); } sim.time = s3.time; dt = S3.ffEnd3(s3, dt); }
    const st = S3.roomStats3(scene, sim, s3, 0), now = S.crawlNow(s3), heat = s3.units[0].out, b = S.crawlBalance(c3, { tin: st.tempFloor, tout: -10, tnear: 0, wind: 0, qUp: 0, wOut: s3.humOut });
    check('3D air at rest: the heater gives what goes out through the walls, the ceiling and the floor; the floor loses to the crawl space by the air at the floor, which is cooler than the room\'s average; and the crawl space rests where the balance puts it for that air',
      near(heat, -(st.surface + st.floorLoss), 0.03) && near(st.crawlLoss, st.floorLoss, 1e-9) && Math.abs(st.storeyDown) < 1e-6 && near(-st.floorLoss, c3.uaFloor * (st.tempFloor - now.T), 0.03) && Math.abs(now.T - b.T) < 0.15 && st.tempFloor < st.temp,
      `heater ${heat.toFixed(0)} W, ${(-st.floorLoss).toFixed(0)} W down through the floor; ${st.tempFloor.toFixed(1)} C at the floor, the crawl space at ${now.T.toFixed(2)} C, the balance ${b.T.toFixed(2)} C`);
  }
}
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

// Headless checks of what makes the app a tool for sizing a real building: the loads report (js/loads.js), room
// names and the large field. node test/loads.test.js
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

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

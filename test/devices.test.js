// Headless checks of the things you can place: node test/devices.test.js
// (the air and heat checks are in physics.test.js, the 3D air in physics3d.test.js)
'use strict';
const path = require('path');
const { AIR, ECON, psy } = require(path.join(__dirname, '..', 'js', 'sim.js'));
const Ducts = require(path.join(__dirname, '..', 'js', 'ducts.js'));
const Loads = require(path.join(__dirname, '..', 'js', 'loads.js'));
const S = require(path.join(__dirname, '..', 'js', 'scene.js'));
const S3 = require(path.join(__dirname, '..', 'js', 'scene3.js'));
const DT = S.SIM_DT;
// These checks are about walls, glass, air and equipment. Here every ceiling has a heated room
// above it and loses nothing; ceilings, attics and roofs have their own checks in roof.test.js.
for (const k of Object.keys(S.CEILINGS)) S.CEILINGS[k].rsi = Infinity;

let failed = 0;
function check(name, ok, detail) {
  console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail ? '  (' + detail + ')' : ''));
  if (!ok) failed++;
}
// one closed room, 6 m by 4 m, with whatever the test puts in it
const room = (env, add) => {
  const s = S.newScene('plan');
  s.env = Object.assign(s.env, { tout: 20, tinit: 20, wind: 0, rhOut: 50, rhIn: 50, mass: 'none' }, env || {});
  S.addRoom(s, 3, 2, 9, 6, 'insulated', 0.2);
  add(s);
  return S.normalize(s);
};
const run = (scene, sim, seconds) => { let Dt = 5; const end = sim.time + seconds; while (sim.time < end) Dt = S.fastForward(sim, Math.min(Dt, 120), scene); };
const roomWater = (sim) => { let w = 0; for (const c of sim.rooms[0]) w += sim.hum[c]; return w * AIR.rho * sim.dx * sim.dx * sim.depth; };
const roomRh = (sim) => { let t = 0, w = 0; const cells = sim.rooms[0]; for (const c of cells) { t += sim.T[c]; w += sim.hum[c]; } return 100 * psy.rhOf(t / cells.length, w / cells.length); };

console.log('D1. baseboard heater on its thermostat');
{
  const scene = room({ tout: 0 }, (s) => S.addDevice(s, 'baseboard', 3.3, 4, 0));
  const sim = S.createSim(scene);
  run(scene, sim, 12 * 3600);
  const u = sim.units[0];
  check('holds the room at its set point with part of its output', Math.abs(u.sense - u.setpoint) < 0.1 && u.out > 100 && u.out < 1000, `${u.sense.toFixed(2)} C, giving ${u.out.toFixed(0)} W of 1000 W`);
}

console.log('D2. wood stove: heat in, and room air up the chimney');
{
  // (a chimney draws what the room can replace: through the cracks of a leaky room; nothing in an airtight one)
  const scene = room({ tout: 0, leak: 'leaky' }, (s) => S.addDevice(s, 'stove', 6, 4, 0));
  const sim = S.createSim(scene);
  for (let k = 0; k < 400; k++) { S.control(sim, DT); sim.step(DT); }
  const cells = sim.rooms[0], cellVol = sim.dx * sim.dx * sim.depth;
  let drawn = 0; for (const c of cells) drawn += sim.crk[c] * cellVol;
  const byHand = (free, most, at4) => { let lo = 0, hi = most; for (let k = 0; k < 80; k++) { const p = (lo + hi) / 2; if (free * (1 - p / most) > at4 * Math.pow(p / 4, 0.65)) lo = p; else hi = p; } const p = (lo + hi) / 2; return { p, q: free * (1 - p / most) }; };
  const hand = byHand(0.01416, S.PMAX.stove, sim.leakEla * 1e-4 * Math.sqrt(8 / AIR.rho));
  const tight = S.createSim(room({ tout: 0 }, (s) => S.addDevice(s, 'stove', 6, 4, 0)));
  check('the air it sends up the chimney is drawn in through the cracks of the room; in an airtight room the chimney draws nothing', Math.abs(drawn / hand.q - 1) < 0.02 && hand.q > 0.9 * 0.01416 && tight.flowFac.get(tight.starved.values().next().value) === 0,
    `${(drawn * 2118.88).toFixed(1)} CFM of outdoor air drawn in for ${(hand.q * 2118.88).toFixed(1)} CFM up the chimney (set to ${(0.01416 * 2118.88).toFixed(0)}); the room ${hand.p.toFixed(2)} Pa below outdoors`);
  let t = 0; for (const c of cells) t += sim.T[c];
  check('and the room warms', t / cells.length > 20.5 && Math.abs(sim.totalPower - 4000) < 1, `${(t / cells.length).toFixed(1)} C after ${sim.time.toFixed(0)} s on 4000 W`);
}

console.log('D3. dehumidifier in a damp room');
{
  const scene = room({ rhIn: 75 }, (s) => S.addDevice(s, 'dehum', 6, 4, 0));
  const sim = S.createSim(scene), w0 = roomWater(sim), rh0 = roomRh(sim);
  for (let k = 0; k < 2400; k++) { S.control(sim, DT); sim.step(DT); }
  const hu = sim.hunits[0], gone = w0 - roomWater(sim);
  check('the water it takes out is the water the air loses', hu.total > 0.02 && Math.abs(gone / hu.total - 1) < 0.03, `${(hu.total * 1000).toFixed(0)} g taken out, the air lost ${(gone * 1000).toFixed(0)} g in ${sim.time.toFixed(0)} s`);
  run(scene, sim, 6 * 3600);
  const rh = roomRh(sim);
  check('it dries the room to its setting and then rests', rh0 > 70 && rh < 53 && rh > 47 && hu.frac < 0.6, `from ${rh0.toFixed(0)}% to ${rh.toFixed(1)}% (set to 50%), now running at ${(100 * hu.frac).toFixed(0)}%`);
  // (six hours on, most of that heat has gone into the walls and out through them: the room is still about half a degree up.
  //  Fast-forward gives the same at any step length since its sweep corrects each room as a block: 20.6 C; before, 22.4 C with long steps.)
  const tRoom = (() => { let t = 0; const cells = sim.rooms[0]; for (const c of cells) t += sim.T[c]; return t / cells.length; })();
  check('the heat of that water and its electricity warm the room', tRoom > 20.4 && tRoom < 21, `the room at ${tRoom.toFixed(2)} C, was 20 C`);
}

console.log('D4. humidifier in a dry room');
{
  const scene = room({ rhIn: 20 }, (s) => S.addDevice(s, 'humid', 6, 4, 0));
  const sim = S.createSim(scene), w0 = roomWater(sim);
  for (let k = 0; k < 2400; k++) { S.control(sim, DT); sim.step(DT); }
  const hu = sim.hunits[0], gained = roomWater(sim) - w0;
  check('the water it adds is the water the air gains', hu.total > 0.02 && Math.abs(gained / hu.total - 1) < 0.03, `${(hu.total * 1000).toFixed(0)} g added, the air gained ${(gained * 1000).toFixed(0)} g`);
  run(scene, sim, 6 * 3600);
  const rh = roomRh(sim);
  check('it brings the room up to its setting', rh > 37 && rh < 43, `${rh.toFixed(1)}% (set to 40%)`);
}

console.log('D5. heated floor');
{
  const scene = room({ tout: 0, mass: 'medium' }, (s) => S.addDevice(s, 'radiant', 6, 4, 0, { w: 5, h: 3, capacity: 2500 }));
  const sim = S.createSim(scene), u = sim.units[0];
  check('its heat goes into the floor, not the air', u.store === true && sim.heat.every((v) => v === 0), `${u.cells.length} cells of floor under it`);
  for (let k = 0; k < 600; k++) { S.control(sim, DT); sim.step(DT); }
  let tm = 0, ta = 0; for (const c of u.cells) { tm += sim.Tm[c]; ta += sim.T[c]; }
  check('the floor runs warmer than the air above it', tm > ta + 0.5 * u.cells.length * 0.01 && u.out > 0, `floor ${(tm / u.cells.length).toFixed(2)} C, air ${(ta / u.cells.length).toFixed(2)} C, giving ${u.out.toFixed(0)} W`);
  run(scene, sim, 24 * 3600);
  check('and holds the room near its set point', u.sense > u.setpoint - 1.5 && u.sense < u.setpoint + 0.3, `${u.sense.toFixed(2)} C, set to ${u.setpoint.toFixed(2)} C, giving ${u.out.toFixed(0)} W`);
}

console.log('D6. ceiling fan in 3D air');
{
  const mk = (fan) => {
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: 0, tinit: 15, wind: 0, mass: 'none', ceiling: 'none' });
    S.addRoom(s, 3, 2, 9, 6, 'insulated', 0.2);
    S.addDevice(s, 'heatpump', 3.4, 4, 0, { mode: 'cool', setpoint: 30, capacity: 0.001 });      // only there to be a room unit; gives nothing
    S.addDevice(s, 'heater', 8.5, 3, 0, { power: 0 });
    if (fan) S.addDevice(s, 'ceilfan', 6, 4, 0, { speed: 1.2 });
    const scene = S.normalize(s), sim2 = S.createSim(scene), air = S3.create3(scene, sim2);
    // start with warm air lying on cool air
    for (let c = 0; c < air.n; c++) if (air.roomOf[c] >= 0) air.T[c] = 14 + 0.9 * ((c / air.sz) | 0);
    for (let k = 0; k < 900; k++) air.step(S3.DT3);
    const l = air.layerTemps(air.rooms[0]);
    return { spread: l[air.nz - 1] - l[0], speed: air.stats.maxSpeed };
  };
  const still = mk(false), stirred = mk(true);
  check('it stirs the warm air under the ceiling back down', still.spread > 5 && stirred.spread < 0.3 * still.spread && stirred.speed > 0.5, `floor to ceiling: ${still.spread.toFixed(1)} K without it, ${stirred.spread.toFixed(1)} K with it after 90 s`);
}

console.log('D7. everyday things by name');
{
  // a bathroom with a shower and its fan, and a range with its hood, placed by their names
  const scene = room({ tout: 0, tinit: 20, leak: 'leaky' }, (s) => {
    S.addDevice(s, 'bathfan', 6, 4, 0); S.addDevice(s, 'shower', 8.4, 2.6, 180);
    S.addDevice(s, 'range', 4, 2.4, 90, { on: false }); S.addDevice(s, 'hood', 4, 2.4, 90, { on: false });
    S.addDevice(s, 'radiator', 5, 5.7, 270, { on: false });
  });
  const by = (as) => scene.devices.find((d) => d.as === as), dp = scene.depth;
  check('a named thing is its plain kind with a name, and keeps both through a save and open',
    by('bathfan').kind === 'exhaust' && by('hood').kind === 'exhaust' && by('radiator').kind === 'heater' && by('shower').kind === 'smoke' && by('range').kind === 'smoke'
    && S.defOf(by('bathfan')).label === 'Bath fan' && S.defOf(by('radiator')).label === 'Radiator',
    scene.devices.map((d) => d.as + ' = ' + d.kind).join(', '));
  const fan = S.deviceSpan(by('bathfan'), dp), hood = S.deviceSpan(by('hood'), dp), range = S.deviceSpan(by('range'), dp);
  check('the bath fan is in the ceiling, and the hood hangs over the range with room to cook under it', fan[0] > dp - 0.1 && hood[0] - range[1] > 0.5 && hood[1] < dp,
    `fan at ${fan[0].toFixed(2)} m under a ${dp.toFixed(2)} m ceiling; range top ${range[1].toFixed(2)} m, hood from ${hood[0].toFixed(2)} m`);
  check('they come with their own settings', Math.abs(by('bathfan').flow + 0.03776) < 1e-9 && Math.abs(by('hood').flow + 0.1416) < 1e-9 && by('radiator').tstat === true && by('shower').moist === 4e-4 && by('shower').smoke === 0);
  // the fan and the shower at work in the flat model
  const sim = S.createSim(scene);
  for (let k = 0; k < 400; k++) { S.control(sim, DT); sim.step(DT); }
  const cells = sim.rooms[0], cellVol = sim.dx * sim.dx * sim.depth, share = sim.flowFac.get(by('bathfan').id);
  let drawn = 0; for (const c of cells) drawn += sim.crk[c] * cellVol;
  check('what the bath fan takes out, outdoor air replaces through the cracks of the room', Math.abs(drawn / (share * 0.03776) - 1) < 0.02 && share > 0.9 && share < 1, `${(drawn * 2118.88).toFixed(1)} CFM drawn in for ${(share * 80).toFixed(0)} of its 80 CFM out`);
  const w0 = roomWater(sim), t0 = sim.time;
  run(scene, sim, 120);
  check('the shower puts water into the air', roomWater(sim) > w0 + 0.01, `${((roomWater(sim) - w0) * 1000).toFixed(0)} g more in the air after ${(sim.time - t0).toFixed(0)} s, with the fan running`);
  // a thing that belongs on a wall goes to the wall
  const m = S.mountAt(scene, 'hood', 5, 2.5, null), wm = S.mountAt(scene, 'windowac', 3.3, 4, null);
  check('a hood clicks flat onto the wall behind the range, a window unit into the wall', m && m.how === 'on' && Math.abs(m.y - (2 + 0.1 + 0.3)) < 1e-6 && m.angle === 90 && wm && wm.how === 'in' && Math.abs(wm.x - 3) < 1e-6,
    m && wm ? `hood centre ${m.y.toFixed(2)} m, facing ${m.angle}; window unit on the wall line at x = ${wm.x.toFixed(2)} m` : 'no wall found');
}

console.log('D8. fans set through a wall');
{
  // two rooms side by side; a fan through the wall between them, and a vent in the same wall for the air to come back by
  const two = (kind, x, y, air3d, leak) => {
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: 20, tinit: 20, wind: 0, mass: 'none', leak: leak || 'none' }); s.air3d = !!air3d;
    S.addRoom(s, 2, 2, 10, 6, 'insulated', 0.2);
    const mid = S.addWall(s, 6, 2, 6, 6, 'drywall', 0.2), back = S.addOpening(s, mid, 3.2, 0.8, 'vent', true); back.z0 = 0.2; back.z1 = 1.0;
    S.addDevice(s, kind, x, y, 0);
    return S.normalize(s);
  };
  const scene = two('wallfan', 6, 3), fan = scene.devices[0], hole = S.throughOpenings(scene);
  check('a fan in a wall has its own hole there, at its own height, and keeps its setting through a save', fan.kind === 'fan' && fan.as === 'wallfan' && fan.thru === 0.0708 && hole.length === 1 && hole[0].open && Math.abs(hole[0].pos - 1) < 1e-6 && hole[0].w === fan.h && hole[0].z0 > 1.5,
    hole.length ? `a hole ${hole[0].w.toFixed(2)} m wide, from ${hole[0].z0.toFixed(2)} to ${hole[0].z1.toFixed(2)} m up` : 'no hole');
  const sim = S.createSim(scene);
  for (let k = 0; k < 1200; k++) { S.control(sim, DT); sim.step(DT); }
  const through = S.openingFlow(scene, sim, hole[0]), ret = S.openingFlow(scene, sim, scene.openings[0]);
  const q = Math.max(through.fwd, through.back), r = Math.max(ret.fwd, ret.back);
  check('flat air: it moves its rated air from one room to the other, and the same comes back by the vent', Math.abs(q / fan.thru - 1) < 0.03 && Math.abs(r / q - 1) < 0.02,
    `${(q * 2118.88).toFixed(0)} CFM through the fan for ${(fan.thru * 2118.88).toFixed(0)} rated, ${(r * 2118.88).toFixed(0)} CFM back through the vent`);
  // the same in 3D air, where the hole is the fan's own size; and a window fan in an outside wall
  const across = (sc) => {
    const sim2 = S.createSim(sc), air = S3.create3(sc, sim2), d = sc.devices[0];
    for (let k = 0; k < 400; k++) { S.control(air, S3.DT3); air.step(S3.DT3); }
    const NU = air.nx + 1, i = Math.round(d.x / air.h);
    let fwd = 0, bk = 0;
    for (let k = 0; k < air.nzR; k++) for (let j = 0; j < air.ny; j++) { const u = air.u[i + NU * (j + air.ny * k)]; if (u > 0) fwd += u * air.h * air.h; else bk -= u * air.h * air.h; }
    return { fwd, bk, rated: d.thru };
  };
  const a = across(two('wallfan', 6, 3, true));
  check('3D air: the same, through a hole the size of the fan', Math.abs(a.fwd / a.rated - 1) < 0.02 && Math.abs(a.bk / a.fwd - 1) < 0.02, `${(a.fwd * 2118.88).toFixed(0)} CFM one way, ${(a.bk * 2118.88).toFixed(0)} CFM back`);
  // a window fan in an outside wall: in an airtight building it has nothing to move; in a leaky one it moves most of its air (hand sums in the physics files, group 41)
  const w0 = across(two('windowfan', 2, 4, true)), w = across(two('windowfan', 2, 4, true, 'drafty'));
  check('3D air: a window fan in an outside wall brings in nothing where the building is airtight, and most of its air where it leaks', w0.fwd < 1e-6 && w.fwd / w.rated > 0.5 && w.fwd / w.rated < 1, `${(w0.fwd * 2118.88).toFixed(0)} CFM airtight; ${(w.fwd * 2118.88).toFixed(0)} CFM of ${(w.rated * 2118.88).toFixed(0)} in a very leaky building`);
  const free = two('wallfan', 4, 4);
  check('standing free, it has no hole', S.throughOpenings(free).length === 0);
}

console.log('D9. a heat pump head hung flat on a wall, in 3D air');
{
  // The head's cells have the wall behind them and set air speeds in front and below. Each must still
  // be able to draw in the air it sends out, or air would come from nowhere, taking heat and water with it.
  const room = (z) => {
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: 5, tinit: 20, wind: 0, mass: 'none', ceiling: 'r19', rhOut: 90, rhIn: 50 }); s.air3d = true;
    S.addRoom(s, 3, 2, 9, 6, 'stud2x4', 0.2);
    const at = S.mountAt(s, 'heatpump', 3.3, 4.0);
    S.addDevice(s, 'heatpump', at.x, at.y, at.angle, Object.assign({ mode: 'heat', setpoint: 22 }, z == null ? {} : { z }));
    return { scene: S.normalize(s), at };
  };
  const settle = (scene) => {
    const sim2 = S.createSim(scene), air = S3.create3(scene, sim2);
    const water = () => { let w = 0, n = 0; for (let c = 0; c < air.n; c++) if (air.roomOf[c] >= 0) { w += air.hum[c]; n++; } return w / n; };
    const w0 = water();
    let Dt = 5; while (air.time < 4 * 3600) Dt = S3.fastForward3(scene, sim2, air, Dt);
    let worst = 0; for (let c = 0; c < air.n; c++) if (air.roomOf[c] >= 0) worst = Math.max(worst, Math.abs(air.res[c]));
    return { w0, w1: water(), u: air.units[0], lost: air.stats.wallLoss + air.stats.topLoss, worst };
  };
  const a = room(), r = settle(a.scene);
  check('the magnet puts it flat on the wall, facing the room', a.at && a.at.how === 'on' && a.at.angle === 0 && Math.abs(a.at.x - 3.2) < 1e-6, a.at ? `at x = ${a.at.x} m, facing ${a.at.angle}` : 'no place found');
  check('the room keeps its water', Math.abs(r.w1 / r.w0 - 1) < 0.01, `${(r.w0 * 1000).toFixed(2)} g/kg at the start, ${(r.w1 * 1000).toFixed(2)} g/kg after four hours`);
  check('it holds the room at its setting with the heat the walls and ceiling lose', Math.abs(r.u.sense - 22) < 0.3 && Math.abs(r.u.out / r.lost - 1) < 0.1 && r.u.out < 0.5 * r.u.cap,
    `${r.u.out.toFixed(0)} W in, ${r.lost.toFixed(0)} W out through walls and ceiling, the room at ${r.u.sense.toFixed(2)} C`);
  check('no cell is left sending out air it does not get', r.worst < 0.02, `largest leftover ${r.worst.toExponential(1)} per second`);
  // right under the ceiling there is no face above to draw through: it draws in at its sides
  const top = settle(room(2.5 - 0.32).scene);
  check('the same with the head right under the ceiling', Math.abs(top.w1 / top.w0 - 1) < 0.01 && Math.abs(top.u.out / top.lost - 1) < 0.1 && top.worst < 0.02,
    `${(top.w1 * 1000).toFixed(2)} g/kg of water kept, ${top.u.out.toFixed(0)} W in, ${top.lost.toFixed(0)} W out`);
}

console.log('D10. a heat pump asked for little');
{
  const size = 5000, cop = S.heatPumpCop(true, 21, 5), copC = S.heatPumpCop(false, 24, 32), P = (q, c) => S.heatPumpPower(q, size, c ? 24 : 21, c ? 32 : 5);
  check('down to 30% of its size it runs steadily, at its efficiency for the weather', Math.abs(P(5000) - 5000 / cop) < 1e-9 && Math.abs(P(1500) - 1500 / cop) < 1e-9 && S.heatPumpCycling(1500, size) === 0 && P(0) === 0,
    `${P(5000).toFixed(0)} W of electricity for 5000 W of heat, ${P(1500).toFixed(0)} W for 1500 W (COP ${cop.toFixed(2)})`);
  check('asked for less it runs on and off and pays for it: a seventh more electricity at half of that, a third more near nothing',
    Math.abs(P(750) / (750 / cop) - 1 / 0.875) < 1e-9 && Math.abs(P(15) / (15 / cop) - 1 / (1 - 0.25 * 0.99)) < 1e-9 && Math.abs(P(-750, true) / (750 / copC) - 1 / 0.875) < 1e-9 && S.heatPumpCycling(750, size) === 0.5,
    `${P(750).toFixed(0)} W for 750 W of heat where steady running would take ${(750 / cop).toFixed(0)} W; cooling the same way`);
}

console.log('D11. a heat pump set from its data sheet');
{
  // The example sheet: a real 15,000 BTU/h cold-climate unit. Its published points must come back as published,
  // and what lies between them must be the straight lines the hand sums below give.
  const B = 0.29307107, C = (f) => (f - 32) / 1.8, sheet = S.SHEET_EXAMPLE();
  const hp = S.heatPumpSpec({ kind: 'heatpump', capacity: 3000, sheet });
  const P = (btu, outF, inF) => S.heatPumpPower(Math.round(btu * B), 0, C(inF == null ? 70 : inF), C(outF), hp);
  const most = (outF) => S.heatPumpMost(hp, true, C(outF)) / B;
  const pts = [[24000, 47, 3360], [16000, 47, 1155], [22730, 17, 3090], [10000, 17, 830]];
  check('the sheet\'s own points come back: the watts it publishes for the heat it publishes', pts.every(([q, t, w]) => Math.abs(P(q, t) / w - 1) < 2e-3) && Math.abs(most(5) - 19360) < 2 && Math.abs(most(47) - 24000) < 2,
    pts.map(([q, t, w]) => `${q} BTU/h at ${t} F: ${P(q, t).toFixed(0)} W (sheet ${w})`).join(', '));
  // halfway between the rated point and the most at 47 F: halfway between their watts
  const mid = 1155 + 0.5 * (3360 - 1155), got = P(20000, 47);
  // halfway between 17 F and 47 F at full output: the mean of the two temperatures' heat per watt
  const most32 = (22730 + 24000) / 2, cop32 = (22730 * B / 3090 + 24000 * B / 3360) / 2, got32 = P(most32, 32);
  check('between its points: straight lines (between two outputs at one temperature, between two temperatures at full output)', Math.abs(got / mid - 1) < 2e-3 && Math.abs(most(32) / most32 - 1) < 1e-3 && Math.abs(got32 / (most32 * B / cop32) - 1) < 2e-3,
    `20,000 BTU/h at 47 F: ${got.toFixed(0)} W (by hand ${mid.toFixed(0)}); all it has at 32 F, ${most(32).toFixed(0)} BTU/h: ${got32.toFixed(0)} W (by hand ${(most32 * B / cop32).toFixed(0)})`);
  // a temperature with one published point (5 F: only its most) takes the 17 F curve's shape, through its own point
  const cop = (btu, outF) => btu * B / P(btu, outF), k5 = cop(19360, 5) / cop(22730, 17);
  check('a temperature with one point takes the shape of the nearest full one, through its own point', Math.abs(cop(19360, 5) - 2.01) < 0.01 && Math.abs(cop(19360 * 10000 / 22730, 5) / (k5 * cop(10000, 17)) - 1) < 2e-3,
    `at 5 F: ${cop(19360, 5).toFixed(2)} per watt flat out (sheet 2.01), ${cop(19360 * 10000 / 22730, 5).toFixed(2)} at the share of its most that is the 17 F rated point (${cop(10000, 17).toFixed(2)} there)`);
  // colder than a sheet goes, the most it gives keeps falling along its last two points. Tried on the sheet cut
  // off at 5 F: the line gives 14,305 BTU/h at -13 F, and the maker's own figure there is 14,400.
  const short = S.heatPumpSpec({ kind: 'heatpump', capacity: 3000, sheet: { heat: sheet.heat.slice(0, 3), cool: [] } });
  const m13 = S.heatPumpMost(short, true, C(-13)) / B, hand13 = 19360 - (22730 - 19360) / 12 * 18;
  check('colder than the sheet goes, its most keeps falling along the last two points (within 1% of the maker\'s own figure at -13 F); milder, it stays', Math.abs(m13 / hand13 - 1) < 1e-3 && Math.abs(m13 / 14400 - 1) < 0.01 && Math.abs(most(60) - 24000) < 2 && S.heatPumpMost(short, false, 30) === 3000,
    `${m13.toFixed(0)} BTU/h at -13 F by the line (by hand ${hand13.toFixed(0)}, the maker says 14,400); ${most(60).toFixed(0)} at 60 F; cooling, not on this sheet, goes by its capacity`);
  // below the least it turns down to (5,150 BTU/h at 47 F) it runs on and off: half of that is a seventh more electricity
  const least = P(5150, 47), half = P(2575, 47);
  check('down to the least on its sheet it runs steadily at the rated point\'s efficiency; asked for half of that, a seventh more electricity for the heat', Math.abs(least / (5150 * B / (16000 * B / 1155)) - 1) < 2e-3 && Math.abs(half / (0.5 * least / 0.875) - 1) < 2e-3 && Math.abs(S.heatPumpOn(hp, true, C(47)) / B - 5150) < 2,
    `${least.toFixed(0)} W for 5,150 BTU/h, ${half.toFixed(0)} W for 2,575 (steady running would take ${(0.5 * least).toFixed(0)})`);
  // a room warmer than the rating's 70 F: efficiency by the ideal cycle's ratio (coils 10 K beyond the air on each side)
  const ideal = (tin, tout) => (tin + 283.15) / (tin - tout + 20), r80 = ideal(C(80), C(47)) / ideal(C(70), C(47));
  check('a warmer room costs efficiency as the ideal cycle says; cooling reads its own side of the sheet', Math.abs(P(16000, 47) / P(16000, 47, 80) - r80) < 1e-3 && r80 < 0.9 && Math.abs(S.heatPumpPower(-Math.round(14000 * B), 0, C(80), C(95), hp) / 1000 - 1) < 2e-3,
    `16,000 BTU/h at 47 F: ${P(16000, 47).toFixed(0)} W with the room at 70 F, ${P(16000, 47, 80).toFixed(0)} W at 80 F (the ideal cycle: ${(100 * (1 - r80)).toFixed(0)}% less heat per watt); cooling 14,000 BTU/h at 95 F: ${S.heatPumpPower(-Math.round(14000 * B), 0, C(80), C(95), hp).toFixed(0)} W (sheet 1,000)`);
  // in a room: weather too cold for it. It gives all its sheet says it has at that temperature, and no more.
  const scene = room({ tout: C(-13) }, (s) => { s.walls.forEach((w) => { w.mat = 'metal'; }); S.addDevice(s, 'heatpump', 3.4, 4, 0, { mode: 'heat', setpoint: 30, sheet }); });
  const sim = S.createSim(scene);
  run(scene, sim, 6 * 3600);
  const u = sim.units[0];
  check('in a room it cannot keep up with, it gives what its sheet says it has in that weather and no more', Math.abs(u.out / (14400 * B) - 1) < 2e-3 && u.sense < 29 && Math.abs(S.heatPumpDraw(u, u.sense, sim.tout) / (u.out / (2.01 * ideal(u.sense, C(-13)) / ideal(C(70), C(-13)))) - 1) < 5e-3,
    `at -13 F: giving ${(u.out / B).toFixed(0)} BTU/h (sheet 14,400), the room at ${u.sense.toFixed(1)} C of the 30 asked for, drawing ${S.heatPumpDraw(u, u.sense, sim.tout).toFixed(0)} W`);
  // saved and opened again, the sheet is the same
  const again = S.normalize(JSON.parse(JSON.stringify(scene))).devices.find((d) => d.kind === 'heatpump');
  check('the sheet is saved with the layout', JSON.stringify(again.sheet.heat) === JSON.stringify(sheet.heat) && JSON.stringify(again.sheet.cool) === JSON.stringify(sheet.cool));
}

console.log('D12. a heat pump that runs on and off');
{
  // The sums (what fast-forward uses). It runs in turns, as the rating standards' thermostat does: needed a share
  // X of the time it starts 4 N X (1 - X) times an hour, so a run lasts 900 / (N (1 - X)) seconds; and of a run's
  // heat, what reaches the air is 1 - tau / t (1 - exp(-t / tau)) while the electricity is drawn in full.
  const size = 5000, cop = S.heatPumpCop(true, 21, 5), tau = S.HP_START;
  const one = S.heatPumpSpec({ kind: 'heatpump', capacity: size, run: 'cycle', onShare: 1 }), part = S.heatPumpSpec({ kind: 'heatpump', capacity: size, run: 'cycle', onShare: 0.6 });
  const P = (q, hp) => S.heatPumpPower(q, size, 21, 5, hp);
  // by hand: on half the time at 3 starts an hour is ten minutes on, of which 1 - 72.5 / 600 x (1 - exp(-600 / 72.5)) = 0.8792 reaches the air
  const reach = 1 - tau / 600 * (1 - Math.exp(-600 / tau)), X = S.cycleShare(0.5 * reach, 3);
  check('over a stretch of time: the share of the time it runs follows from its turns and its starts (by hand: half the time for 44% of its level); at or above its level it runs on',
    Math.abs(reach - 0.8792) < 1e-4 && Math.abs(X - 0.5) < 1e-6 && Math.abs(P(size * 0.5 * reach, one) - 0.5 * size / cop) < 1e-3 && Math.abs(P(5000, one) - 5000 / cop) < 1e-9 && Math.abs(P(3000 * 0.5 * reach, part) - 0.5 * 3000 / cop) < 1e-3 && Math.abs(P(4000, part) - 4000 / cop) < 1e-9 && S.heatPumpOn(part, true, 5) === 3000,
    `a 5000 W unit giving ${(size * 0.5 * reach).toFixed(0)} W on average runs ${(100 * X).toFixed(0)}% of the time and draws ${P(size * 0.5 * reach, one).toFixed(0)} W (running steadily at that heat would take ${(size * 0.5 * reach / cop).toFixed(0)})`);
  // the start: the time it takes the heat to come up is the one that gives the rating standards' on-and-off test
  // (six minutes on in every thirty, loss coefficient 0.25: a fifth less heat per watt than running steadily)
  const cyc = 1 - tau / 360 * (1 - Math.exp(-360 / tau));
  const line = [0.1, 0.3, 0.5, 0.8].map((r) => [r, S.cycleShare(r, 3) / r, 1 / (1 - 0.25 * (1 - r))]);
  check('its start gives the standards\' test loss, and turns and starts together give the standards\' straight line within 3% at every load', Math.abs(cyc - (1 - 0.25 * (1 - 0.2))) < 1e-3 && line.every(([, got, want]) => Math.abs(got / want - 1) < 0.03),
    `six minutes on: ${(100 * cyc).toFixed(1)}% of the steady heat per watt (the test: 80%); electricity over steady running at ${line.map(([r, got, want]) => `${100 * r}% load ${got.toFixed(3)} (line ${want.toFixed(3)})`).join(', ')}`);
  // In a room, at normal speed: every start and stop. A 700 W unit set for 8 starts an hour in a room that
  // needs about half of that. The room is first settled (fast-forward) where the thermostat will hold it.
  const scene = room({ tout: 0, tinit: 20.4, mass: 'medium' }, (s) => S.addDevice(s, 'heatpump', 3.4, 4, 0, { mode: 'heat', setpoint: 21, capacity: 700, run: 'cycle', onShare: 1, cph: 8 }));
  const sim = S.createSim(scene);
  S.control(sim, DT);
  const u = sim.units[0];
  u.setpoint = 20.4; run(scene, sim, 6 * 3600);
  const avg0 = u.out, t0 = u.sense;
  u.setpoint = 21;
  const turns = [];
  let was = 0, started = 0, stopped = NaN, heat = 0, el = 0, sumT = 0, n = 0;
  const end = sim.time + 40 * 60;
  while (sim.time < end) {
    S.control(sim, DT); sim.step(DT);
    const draw = S.heatPumpDraw(u, u.sense, sim.tout), now = sim.time - DT;
    if (u.run && !was) {
      if (turns.length) { const t = turns[turns.length - 1]; t.heat = heat; t.el = el; t.len = now - t.at; t.mean = sumT / n; t.rest = now - stopped; }
      turns.push({ at: now, level: u.level, pw: draw }); heat = 0; el = 0; sumT = 0; n = 0; started = now;
    }
    if (!u.run && was) { stopped = now; turns[turns.length - 1].run = now - started; }
    was = u.run; heat += u.out * DT; el += draw * DT; sumT += u.sense; n++;
  }
  const done = turns.filter((t) => t.len), T = done.reduce((a, t) => a + t.len, 0), H = done.reduce((a, t) => a + t.heat, 0) / T, E = done.reduce((a, t) => a + t.el, 0) / T, on = done.reduce((a, t) => a + t.run, 0) / T, mean = done.reduce((a, t) => a + t.mean * t.len, 0) / T;
  check('it runs in turns: never a start within three minutes of a stop, and about 4 N X (1 - X) starts an hour', done.length >= 3 && done.every((t) => t.rest >= S.HP_REST - 3 * DT) && Math.abs(done.length / (T / 3600) / (4 * 8 * on * (1 - on)) - 1) < 0.2,
    `${done.length} whole turns in ${(T / 60).toFixed(0)} minutes: on ${done.map((t) => (t.run / 60).toFixed(1)).join(', ')} min, off ${done.map((t) => (t.rest / 60).toFixed(1)).join(', ')} min; running ${(100 * on).toFixed(0)}% of the time, ${(done.length / (T / 3600)).toFixed(1)} starts an hour (the rule: ${(4 * 8 * on * (1 - on)).toFixed(1)})`);
  // each run by hand: heat = level x (time on - tau (1 - exp(-time on / tau))), electricity = the steady draw x time on
  const handH = done.reduce((a, t) => a + t.level * (t.run - tau * (1 - Math.exp(-t.run / tau))), 0) / T, handE = done.reduce((a, t) => a + t.pw * t.run, 0) / T;
  check('the heat and the electricity of those turns are what their starts add up to by hand', Math.abs(H / handH - 1) < 0.02 && Math.abs(E / handE - 1) < 0.02,
    `${H.toFixed(0)} W of heat and ${E.toFixed(0)} W of electricity on average (by hand ${handH.toFixed(0)} and ${handE.toFixed(0)}): ${(H / E).toFixed(2)} of heat per watt, where running steadily gives ${(done[0].level / done[0].pw).toFixed(2)}`);
  // the same heat by the sum fast-forward uses, and the room's books: the heat is what the room loses at the temperature it sits at
  const sumE = S.heatPumpPower(H, 0, mean, sim.tout, u.hp), lose = avg0 * (mean - sim.tout) / (t0 - sim.tout);
  check('fast-forward\'s sum gives the same electricity for that heat, and the heat is what the room loses', Math.abs(E / sumE - 1) < 0.06 && Math.abs(H / lose - 1) < 0.1,
    `start by start ${E.toFixed(0)} W for ${H.toFixed(0)} W of heat; the sum says ${sumE.toFixed(0)} W; the room, at ${mean.toFixed(2)} C, loses ${lose.toFixed(0)} W`);
  // The hard case for the turns: a unit several times too big for its room, whose every run lifts the air it
  // senses by degrees. The thermostat's reading is smoothed twice over so that swing hardly reaches it.
  {
    const sc = room({ tout: -20, tinit: 20.4, mass: 'medium' }, (s) => S.addDevice(s, 'heatpump', 3.4, 4, 0, { mode: 'heat', setpoint: 21, capacity: 3000, run: 'cycle', onShare: 1, cph: 8 }));
    const sm = S.createSim(sc);
    S.control(sm, DT);
    const v = sm.units[0];
    v.setpoint = 20.4; run(sc, sm, 6 * 3600); v.setpoint = 21;
    let ran = 0, on = 0, n = 0, lo = 99, hi = -99;
    const begun = [], stop = sm.time + 60 * 60, from = sm.time + 15 * 60;
    while (sm.time < stop) {
      S.control(sm, DT); sm.step(DT);
      if (sm.time > from) { if (v.run && !ran) begun.push(sm.time); if (v.run) on++; n++; if (v.sense < lo) lo = v.sense; if (v.sense > hi) hi = v.sense; }
      ran = v.run;
    }
    const X = on / n, perHour = begun.length > 1 ? (begun.length - 1) / ((begun[begun.length - 1] - begun[0]) / 3600) : 0, rule = 4 * 8 * X * (1 - X);
    check('a unit several times too big, whose every run lifts the air it senses by degrees, still starts as often as the rule says, within a tenth', hi - lo > 1.5 && begun.length >= 5 && Math.abs(perHour / rule - 1) < 0.1,
      `a ${3000} W unit: the air it senses swings ${(hi - lo).toFixed(1)} K; running ${(100 * X).toFixed(0)}% of the time, ${perHour.toFixed(1)} starts an hour (the rule: ${rule.toFixed(1)})`);
  }
}

console.log('D13. a sensor that reads like a room sensor');
{
  const R = S.SENSOR_ROOM;
  check('before any time has passed it shows half the air and half the surfaces; where a room stores nothing, the air', S.sensorFollow(null, 30, 20, 0) === 25 && S.sensorFollow(null, 30, null, 0) === 30 && S.sensorFollow(NaN, 30, 20, 60) === 25 && R.air === 0.5 && R.tau === 300);
  // a step: air and surfaces both go from 20 to 30
  const five = S.sensorFollow(20, 30, 30, 300), late = S.sensorFollow(20, 30, 30, 1e6);
  let many = 20; for (let i = 0; i < 3000; i++) many = S.sensorFollow(many, 30, 30, 0.1);
  check('it follows a change over minutes: 63% of it after five, all of it in the end, the same in one step or three thousand', Math.abs(five - (20 + 10 * (1 - Math.exp(-1)))) < 1e-12 && Math.abs(late - 30) < 1e-9 && Math.abs(many - five) < 1e-9,
    `${five.toFixed(3)} C after five minutes of a step from 20 to 30 (by hand ${(20 + 10 * (1 - Math.exp(-1))).toFixed(3)})`);
  // the air jumps 5 K for six minutes in every fifteen (a heat pump's turn), the surfaces stay put: by hand, a body
  // that follows over tau settles into a swing of (its half of the jump) x (1 - e^-on/tau) (1 - e^-off/tau) / (1 - e^-turn/tau)
  let y = null, lo = 99, hi = -99;
  for (let t = 0; t < 12 * 900; t += 1) { y = S.sensorFollow(y, t % 900 < 360 ? 26 : 21, 21, 1); if (t >= 11 * 900) { if (y < lo) lo = y; if (y > hi) hi = y; } }
  const hand = 0.5 * 5 * (1 - Math.exp(-360 / 300)) * (1 - Math.exp(-540 / 300)) / (1 - Math.exp(-900 / 300));
  check('air that jumps 5 K for six minutes in every fifteen moves it a third as far', Math.abs((hi - lo) / hand - 1) < 0.01 && hi - lo < 0.4 * 5, `${(hi - lo).toFixed(2)} K (by hand ${hand.toFixed(2)})`);
  // the surfaces are the room's heat store
  const scene = room({ tout: 0, mass: 'medium' }, (s) => S.addDevice(s, 'sensor', 6, 4, 0, { reads: 'room' })), sim = S.createSim(scene), cells = sim.rooms[0];
  for (let k = 0; k < cells.length; k++) sim.Tm[cells[k]] = 18 + (k % 2);      // half the store at 18, half at 19
  const bare = room({ tout: 0, mass: 'none' }, (s) => S.addDevice(s, 'sensor', 6, 4, 0, {})), bsim = S.createSim(bare);
  check('the surfaces are the mean of the room\'s heat store; a room that stores nothing has none, nor does outdoors', Math.abs(S.roomSurfaceT(sim, cells[0]) - 18.5) < 0.01 && S.roomSurfaceT(bsim, bsim.rooms[0][0]) === null && S.roomSurfaceT(sim, -1) === null && S.roomSurfaceT(sim, sim.cellAt(0.5, 0.5)) === null,
    `${S.roomSurfaceT(sim, cells[0]).toFixed(2)} C`);
  const kept = S.normalize(JSON.parse(JSON.stringify(scene))).devices[0], odd = S.normalize(Object.assign(JSON.parse(JSON.stringify(scene)), { devices: [Object.assign({}, scene.devices[0], { reads: 'fast' }), { kind: 'heater', x: 5, y: 4, reads: 'room' }] }));
  check('the choice is kept with the layout, only on a sensor, and only the one the app knows', kept.reads === 'room' && odd.devices.every((d) => d.reads === undefined) && bare.devices[0].reads === undefined);
}

console.log('D14. shops and warehouses: outdoor air and an economizer, make-up air, a unit heater, big sizes');
{
  const rc = AIR.rhoCp;
  // the room of these checks with an air handler in it: a supply duct to a register, the air coming back at the unit itself
  const ducted = (env, over, more) => room(env, (s) => {
    const u = S.addDevice(s, over && over.as ? over.as : 'ahu', 4, 4, 0, Object.assign({ capacity: 6000, thru: 0.3, setpoint: 21, mode: 'auto' }, over, { as: undefined }));
    const sp = Ducts.portPoint(u, 'S');
    S.addDuct(s, sp.x, sp.y, 8, 4);
    S.addDevice(s, 'register', 8, 4, 180);
    if (more) more(s);
  });
  const four = (s) => { for (let i = 0; i < 4; i++) S.addDevice(s, 'person', 5 + 0.6 * i, 5.2, 0); };
  // a fifth of the unit's air is outdoor air, on a cold day
  const scene = ducted({ tout: -5, tinit: 21 }, { oa: 20 }, four), sim = S.createSim(scene), rt = sim.ducts[0];
  for (let k = 0; k < 400; k++) { S.control(sim, DT); sim.step(DT); }
  let hin = 0, hout = 0;
  for (const t of rt.retTerms) hin += rc * t.q * t.temp;
  for (const t of rt.supTerms) hout += rc * t.q * t.temp;
  const mixHand = rt.tReturn + 0.2 * (-5 - rt.tReturn);
  check('a fifth of outdoor air: the air into the coil is four parts of the air coming back and one of outdoors; the coil and blower warm it from there',
    rt.oa === 0.2 && rt.oaFrac === 0.2 && Math.abs(rt.tMixed - mixHand) < 1e-9 && Math.abs(rt.tSupply - (mixHand + (rt.unit.out + rt.fanW) / (rc * rt.Q))) < 1e-9 && rt.tMixed < rt.tReturn - 4,
    `${rt.tReturn.toFixed(2)} C coming back, ${rt.tMixed.toFixed(2)} C into the coil (by hand ${mixHand.toFixed(2)}), ${rt.tSupply.toFixed(2)} C supplied`);
  check('the heat books of the unit with outdoor air in them: returns + outdoor air + coil + blower = registers + duct losses',
    Math.abs(hin + rt.oaW + rt.unit.out + rt.fanW - hout - rt.lossIn - rt.lossOut) < 1e-6 * Math.abs(hout) && Math.abs(rt.oaW - rc * rt.Q * 0.2 * (-5 - rt.tReturn)) < 1e-6 && rt.oaW < -1000,
    `the outdoor air brings ${rt.oaW.toFixed(0)} W`);
  sim.co2Active = true;
  run(scene, sim, 6 * 3600);
  const u = sim.units[0];
  let co2 = 0, wRet = 0, n = 0;
  for (const t of rt.retTerms) for (const q of t.cells) { co2 += sim.co2[q]; wRet += sim.hum[q]; n++; }
  co2 /= n; wRet /= n;
  const G = 4 * 0.0052, co2Hand = G * 1000 / (0.2 * rt.Q);      // litres a second of CO2 breathed out, into m3/s of outdoor air
  check('four people and that outdoor air: the CO2 of the air coming back settles where the outdoor air carries off what they breathe out',
    Math.abs(co2 / co2Hand - 1) < 0.01 && co2 > 200, `${co2.toFixed(0)} ppm above outdoors (by hand ${co2Hand.toFixed(0)})`);
  sim.updateDucts();
  check('moisture mixes the same way', Math.abs(rt.wMix - (wRet + 0.2 * (sim.humOut - wRet))) < 1e-9 && rt.wMix < wRet, `${(rt.wMix * 1000).toFixed(2)} g/kg supplied, ${(wRet * 1000).toFixed(2)} coming back, ${(sim.humOut * 1000).toFixed(2)} outdoors`);
  const s0 = ducted({ tout: -5, tinit: 21 }, { oa: 0 }, four), sim0 = S.createSim(s0);
  run(s0, sim0, 6 * 3600);
  const extra = u.out - sim0.units[0].out, extraHand = rc * rt.Q * 0.2 * (rt.tReturn + 5);
  check('holding the same room, the unit gives more heat by what it takes to warm the outdoor air', Math.abs(u.sense - 21) < 0.3 && Math.abs(sim0.units[0].sense - 21) < 0.3 && Math.abs(extra / extraHand - 1) < 0.06 && sim0.ducts[0].oaFrac === 0 && sim0.ducts[0].oaW === 0,
    `${extra.toFixed(0)} W more (by hand ${extraHand.toFixed(0)})`);
  // the economizer: a room with heat in it that needs cooling, in four kinds of weather
  const econ = (tout, load, on) => {
    const sc = ducted({ tout, tinit: 24 }, Object.assign({ oa: 10, setpoint: 24, mode: 'cool' }, on === false ? {} : { econ: true }), (s) => S.addDevice(s, 'appliance', 6, 5, 0, { power: load }));
    const sm = S.createSim(sc), r = sm.ducts[0], un = sm.units[0];
    run(sc, sm, 6 * 3600);
    const dT = r.tReturn - tout, can = rc * r.Q * 0.9 * dT, ok = on !== false && dT > ECON.margin && tout <= ECON.high, free = ok ? Math.min(-un.out, can) : 0;
    return { r, un, dT, can, free, frac: 0.1 + 0.9 * (free ? free / can : 0), draw: S.heatPumpDraw(un, un.sense, sm.tout), drawHand: S.heatPumpPower(un.out + free, un.cap, un.sense, tout, un.hp), drawNo: S.heatPumpPower(un.out, un.cap, un.sense, tout, un.hp),
      supHand: r.tReturn - 0.1 * dT + (un.out + r.fanW) / (rc * r.Q) };
  };
  const cool = econ(15, 1500), warm = econ(20, 5000), hot = econ(27, 1500), near = econ(23.5, 1500), off = econ(15, 1500, false);
  const same = (e) => Math.abs(e.r.free - e.free) < 1e-6 && Math.abs(e.r.oaFrac - e.frac) < 1e-9 && Math.abs(e.draw - e.drawHand) < 1e-6 && Math.abs(e.r.tSupply - e.supHand) < 1e-9;
  check('cool outdoors and a small load: the outdoor air does all the cooling, part way open, and the compressor draws nothing', same(cool) && Math.abs(cool.un.sense - 24) < 0.3 && cool.r.free > 500 && Math.abs(cool.r.free + cool.un.out) < 1e-6 && cool.r.oaFrac > 0.15 && cool.r.oaFrac < 0.95 && cool.draw === 0 && cool.drawNo > 50,
    `${cool.r.free.toFixed(0)} W of cooling from ${(100 * cool.r.oaFrac).toFixed(0)}% outdoor air (by hand ${(100 * cool.frac).toFixed(0)}%); without it the compressor would draw ${cool.drawNo.toFixed(0)} W`);
  check('a big load on a milder day: all outdoor air, and the compressor does only what is left', same(warm) && warm.r.oaFrac === 1 && Math.abs(warm.r.free - warm.can) < 1e-6 && warm.r.free < -warm.un.out && warm.draw > 0 && warm.draw < 0.85 * warm.drawNo,
    `${warm.r.free.toFixed(0)} W of the ${(-warm.un.out).toFixed(0)} W for free; ${warm.draw.toFixed(0)} W of electricity where ${warm.drawNo.toFixed(0)} W would be drawn without`);
  check('too warm outdoors (above 75 F), or not 2 F cooler than the air coming back: it stays at its least outdoor air', same(hot) && same(near) && hot.r.free === 0 && near.r.free === 0 && hot.r.oaFrac === 0.1 && near.r.oaFrac === 0.1 && near.dT > 0 && near.dT < ECON.margin && Math.abs(ECON.high - 23.889) < 1e-3 && Math.abs(ECON.margin - 1.1111) < 1e-4,
    `at 27 C and at 23.5 C outdoors: ${(100 * hot.r.oaFrac).toFixed(0)}% and ${(100 * near.r.oaFrac).toFixed(0)}%`);
  check('with the economizer switched off the same room is held by the compressor alone', same(off) && off.r.free === 0 && off.r.oaFrac === 0.1 && off.draw > 50 && Math.abs(off.un.sense - cool.un.sense) < 0.2 && Math.abs(off.un.out / cool.un.out - 1) < 0.05 && Math.abs(off.r.tSupply - cool.r.tSupply) < 0.3,
    `${off.draw.toFixed(0)} W drawn; the supply air is ${off.r.tSupply.toFixed(2)} C either way (${cool.r.tSupply.toFixed(2)} C with it)`);
  // 3D air mixes the same way; a unit with no duct takes in no outdoor air
  {
    const s3d = ducted({ tout: -5, tinit: 21 }, { oa: 20 }); s3d.air3d = true;
    const sc = S.normalize(s3d), s3 = S3.create3(sc, S.createSim(sc)), r3 = s3.ducts[0];
    for (let k = 0; k < 200; k++) { S.control(s3, S3.DT3); s3.step(S3.DT3); }
    const bare = room({ tout: -5, tinit: 21 }, (s) => S.addDevice(s, 'ahu', 4, 4, 0, { oa: 20, econ: true })), sb = S.createSim(bare);
    check('3D air mixes it the same way; a unit with no duct takes in no outdoor air', r3.oa === 0.2 && Math.abs(r3.tMixed - (r3.tReturn + 0.2 * (-5 - r3.tReturn))) < 1e-9 && r3.tMixed < r3.tReturn - 4 && sb.ducts.length === 0 && sb.units.length === 1,
      `in 3D: ${r3.tReturn.toFixed(2)} C coming back, ${r3.tMixed.toFixed(2)} C into the coil`);
  }
  // the loads report can count it as the ventilation air
  {
    const rep = Loads.report(scene, sim, { vent: { kind: 'units' } }), none = Loads.report(s0, sim0, { vent: { kind: 'units' } }), other = Loads.report(scene, sim, { vent: { kind: 'none' } });
    check('the loads report can take the equipment\'s outdoor air as the ventilation air', Math.abs(rep.vent.flow - 0.2 * rt.Q) < 1e-12 && rep.vent.units === rep.vent.flow && none.vent.flow === 0 && other.vent.flow === 0 && Math.abs(other.vent.units - 0.2 * rt.Q) < 1e-12 && rep.heat.total > other.heat.total,
      `${(rep.vent.flow * 2118.88).toFixed(0)} CFM`);
  }
  // a make-up air unit: outdoor air, warmed to its setting when outdoors is colder
  {
    const alone = room({ tout: -10, tinit: 18, leak: 'leaky', rhOut: 60 }, (s) => S.addDevice(s, 'makeupair', 3.3, 4, 0)), sa = S.createSim(alone), m = sa.warmed[0], c = m.cells[0];
    const cold = sa.srcT[c], coldW = sa.srcW[c];
    sa.tout = 30; S.control(sa, DT);
    check('a make-up air unit hands in outdoor air: warmed to its 65 F on a cold day, as it is on a hot one, with the outdoor air\'s own moisture', sa.warmed.length === 1 && Math.abs(cold - 18.3333) < 1e-5 && Math.abs(coldW - sa.humOut) < 1e-8 && sa.srcT[c] === 30 && alone.devices[0].kind === 'supply' && alone.devices[0].as === 'makeupair' && Math.abs(alone.devices[0].flow * 2118.88 - 3000) < 1,
      `${cold.toFixed(2)} C at -10 C outdoors, ${sa.srcT[c].toFixed(0)} C at 30 C`);
    const fac = (sm, sc, as) => sm.flowFac.get(sc.devices.find((d) => d.as === as).id);
    const only = room({ tout: -10, tinit: 18, leak: 'leaky' }, (s) => S.addDevice(s, 'roofexhaust', 6, 4, 0)), so = S.createSim(only);
    const both = room({ tout: -10, tinit: 18, leak: 'leaky' }, (s) => { S.addDevice(s, 'roofexhaust', 6, 4, 0); S.addDevice(s, 'makeupair', 3.3, 4, 0); }), sb = S.createSim(both);
    check('a big roof exhaust fan in a small leaky room moves a fraction of its air; with a make-up air unit beside it, far more', fac(so, only, 'roofexhaust') < 0.3 && fac(sb, both, 'roofexhaust') > 2 * fac(so, only, 'roofexhaust') && S.PMAX.roofexhaust === 250 && S.PMAX.makeupair === 250,
      `${(100 * fac(so, only, 'roofexhaust')).toFixed(0)}% of its 5,000 CFM alone, ${(100 * fac(sb, both, 'roofexhaust')).toFixed(0)}% with make-up air`);
  }
  // a unit heater: a heater with a fan, on a thermostat
  {
    const sc = room({ tout: 0, tinit: 15.5556 }, (s) => S.addDevice(s, 'unitheater', 8, 4, 180, { power: 3000 })), sm = S.createSim(sc), d = sc.devices[0];
    run(sc, sm, 5 * 3600);
    const un = sm.units[0], rep = Loads.report(sc, sm, {});
    check('a unit heater holds its room at its setting and counts as heating in the loads report, not as a heat gain', d.kind === 'rack' && d.as === 'unitheater' && d.tstat === true && Math.abs(un.sense - 15.5556) < 0.3 && un.out > 100 && un.out < 3000 && un.cap === 3000 && rep.rooms[0].units.length === 1 && rep.rooms[0].units[0].heat === 3000 && rep.canHeat === 3000,
      `${un.sense.toFixed(2)} C held with ${un.out.toFixed(0)} of its ${un.cap.toFixed(0)} W`);
  }
  // sizes
  {
    const sc = ducted({ tout: -5, tinit: 21 }, { as: 'rtu', capacity: undefined, thru: undefined, setpoint: undefined, mode: undefined }), d = sc.devices[0], sm = S.createSim(sc), sys = sm.ductNet.systems[0], r = sm.ducts[0];
    for (let k = 0; k < 200; k++) { S.control(sm, DT); sm.step(DT); }
    let hi = 0, ho = 0;
    for (const t of r.retTerms) hi += rc * t.q * t.temp;
    for (const t of r.supTerms) ho += rc * t.q * t.temp;
    check('a rooftop unit is an air handler of 10 tons and 4,000 CFM with 15% outdoor air and an economizer; its air moves and its books balance', d.kind === 'ahu' && d.as === 'rtu' && Math.abs(d.capacity * 3.412142 - 120000) < 20 && Math.abs(d.thru * 2118.88 - 4000) < 1 && d.oa === 15 && d.econ === true && r.oa === 0.15 && r.econ
      && sys.Q > 0.8 * d.thru && !sm.ductNet.warnings.length && Math.abs(hi + r.oaW + r.unit.out + r.fanW - ho - r.lossIn - r.lossOut) < 1e-6 * Math.abs(ho),
      `${(sys.Q * 2118.88).toFixed(0)} CFM through a ${(sys.sup.edges[0].D / 0.0254).toFixed(0)} in. duct at ${(sys.sup.edges[0].v * 196.85).toFixed(0)} fpm`);
    const span = S.deviceSpan(d, sc.depth), seen = S.seenSpan(d, sc.depth), other = S.seenSpan(sc.devices[1], sc.depth);
    check('it is drawn standing on the roof, and meets the room\'s air under the ceiling; other things are drawn where they are', span[1] < sc.depth && span[0] > sc.depth - 0.5 && seen[0] > sc.depth && seen[1] - seen[0] > 1 && other[0] === S.deviceSpan(sc.devices[1], sc.depth)[0]);
    const big = S.normalize(Object.assign(JSON.parse(JSON.stringify(sc)), { devices: [{ kind: 'ahu', x: 6, y: 4, capacity: 250000, thru: 15, oa: 140, econ: 1 }, { kind: 'heater', x: 5, y: 4, power: 120000, econ: true, oa: 30 }, { kind: 'exhaust', x: 7, y: 4, flow: -12 }] })).devices;
    check('sizes far past a house are kept: 250 kW, 15 m3/s; outdoor air stops at all of it, and belongs to air handlers only', big[0].capacity === 250000 && big[0].thru === 15 && big[0].oa === 100 && big[0].econ === true && big[1].power === 120000 && big[1].econ === undefined && big[1].oa === undefined && big[2].flow === -12);
    check('the named things: sizes, heights and where they go', ['rtu', 'makeupair', 'unitheater', 'roofexhaust', 'bigfan'].every((k) => S.DEVICES[k] && S.DEVICES[k].base && S.DEVICES[k].what.length > 40) && S.ON_CEILING.rtu && S.ON_CEILING.roofexhaust && S.ON_CEILING.bigfan && S.ON_CEILING.unitheater && S.MOUNT.makeupair === 'in'
      && S.DEVICES.bigfan.base === 'ceilfan' && S.DEVICES.bigfan.w === 48 && S.deviceSpan('unitheater', 4)[0] > 2.5 && S.deviceSpan('roofexhaust', 3)[1] > 3);
  }
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

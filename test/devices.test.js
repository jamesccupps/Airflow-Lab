// Headless checks of the things you can place: node test/devices.test.js
// (the air and heat checks are in physics.test.js, the 3D air in physics3d.test.js)
'use strict';
const path = require('path');
const { AIR, psy } = require(path.join(__dirname, '..', 'js', 'sim.js'));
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

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

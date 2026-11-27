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
  const scene = room({ tout: 0 }, (s) => S.addDevice(s, 'stove', 6, 4, 0));
  const sim = S.createSim(scene);
  for (let k = 0; k < 400; k++) { S.control(sim, DT); sim.step(DT); }
  const cells = sim.rooms[0], vol = cells.length * sim.dx * sim.dx * sim.depth, drawn = sim.leak[cells[0]] * vol;
  check('the air it sends up the chimney is drawn in through the walls', Math.abs(drawn / 0.01416 - 1) < 0.02, `${(drawn * 2118.88).toFixed(1)} CFM of outdoor air drawn in, ${(0.01416 * 2118.88).toFixed(1)} CFM up the chimney`);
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
  check('the heat of that water and its electricity warm the room', sim.fluidMean(sim.T) > 20.2, `air at ${sim.fluidMean(sim.T).toFixed(2)} C, was 20 C`);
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
  const scene = room({ tout: 0, tinit: 20 }, (s) => {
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
  const cells = sim.rooms[0], vol = cells.length * sim.dx * sim.dx * sim.depth, drawn = sim.leak[cells[0]] * vol;
  check('what the bath fan takes out, outdoor air replaces', Math.abs(drawn / 0.03776 - 1) < 0.02, `${(drawn * 2118.88).toFixed(1)} CFM drawn in for 80 CFM out`);
  const w0 = roomWater(sim), t0 = sim.time;
  run(scene, sim, 120);
  check('the shower puts water into the air', roomWater(sim) > w0 + 0.01, `${((roomWater(sim) - w0) * 1000).toFixed(0)} g more in the air after ${(sim.time - t0).toFixed(0)} s, with the fan running`);
  // a thing that belongs on a wall goes to the wall
  const m = S.mountAt(scene, 'hood', 5, 2.5, null), wm = S.mountAt(scene, 'windowac', 3.3, 4, null);
  check('a hood clicks flat onto the wall behind the range, a window unit into the wall', m && m.how === 'on' && Math.abs(m.y - (2 + 0.1 + 0.3)) < 1e-6 && m.angle === 90 && wm && wm.how === 'in' && Math.abs(wm.x - 3) < 1e-6,
    m && wm ? `hood centre ${m.y.toFixed(2)} m, facing ${m.angle}; window unit on the wall line at x = ${wm.x.toFixed(2)} m` : 'no wall found');
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

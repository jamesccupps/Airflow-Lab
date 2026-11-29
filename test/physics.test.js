// Headless physics checks: node test/physics.test.js
'use strict';
const path = require('path');
const { Sim, AIR, BC_CLOSED, BC_OPEN, BC_INFLOW, FILM_STILL, psy, kSnow, L_FUS } = require(path.join(__dirname, '..', 'js', 'sim.js'));
const S = require(path.join(__dirname, '..', 'js', 'scene.js'));
const DT = S.SIM_DT;
// These checks are about walls, glass, air and equipment. Here every ceiling has a heated room
// above it and loses nothing; ceilings, attics and roofs have their own checks in roof.test.js.
for (const k of Object.keys(S.CEILINGS)) S.CEILINGS[k].rsi = Infinity;

let failed = 0;
function check(name, ok, detail) {
  console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail ? '  (' + detail + ')' : ''));
  if (!ok) failed++;
}
function closedBox(nx, ny) {
  const sim = new Sim(nx, ny, 0.05);
  sim.bc = { l: BC_CLOSED, r: BC_CLOSED, t: BC_CLOSED, b: BC_CLOSED, ul: 0, ur: 0, vt: 0, vb: 0 };
  return sim;
}
const finite = (a) => { for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false; return true; };

console.log('1. heater in a sealed, perfectly insulated box');
{
  const sim = closedBox(64, 48);
  sim.gravity = true; sim.tout = 20; sim.T.fill(20);
  const P = 1000, cells = [];
  for (let j = 40; j < 46; j++) for (let i = 8; i < 14; i++) cells.push(i + j * sim.nx);
  const vol = cells.length * sim.dx * sim.dx * sim.depth;
  for (const c of cells) sim.heat[c] = P / vol;
  sim.rebuild();
  const e0 = sim.totalEnergy();
  const steps = 600;
  let worstDiv = 0;
  for (let k = 0; k < steps; k++) { sim.step(DT); if (k % 50 === 49) worstDiv = Math.max(worstDiv, sim.maxDivergenceError()); }
  const gained = sim.totalEnergy() - e0, expected = P * steps * DT;
  check('energy in = energy stored', Math.abs(gained / expected - 1) < 1e-6, `gained ${gained.toFixed(1)} J of ${expected} J`);
  check('flow stays divergence-free', worstDiv < 2e-3, `worst ${worstDiv.toExponential(2)} 1/s`);
  check('plume rises', sim.stats.maxSpeed > 0.05, `max speed ${sim.stats.maxSpeed.toFixed(2)} m/s`);
  let tTop = 0, tBot = 0;
  for (let i = 0; i < sim.nx; i++) { tTop += sim.T[i + 2 * sim.nx]; tBot += sim.T[i + 45 * sim.nx]; }
  check('warm air collects at the ceiling', tTop > tBot, `top ${(tTop / sim.nx).toFixed(2)} C, bottom ${(tBot / sim.nx).toFixed(2)} C`);
}

console.log('2. heat flow through a wall matches its U-value');
{
  const sim = closedBox(40, 20);
  const k = 0.06, t = 0.2;
  for (let j = 0; j < sim.ny; j++) for (let i = 18; i < 22; i++) { const c = i + j * sim.nx; sim.solid[c] = 1; sim.kCond[c] = k; sim.rhoCp[c] = 1.2e5; }
  for (let j = 0; j < sim.ny; j++) for (let i = 0; i < sim.nx; i++) sim.T[i + j * sim.nx] = i < 18 ? 20 : 0;
  sim.rebuild();
  sim.relaxSolids(3000);
  let e0 = 0;
  for (let j = 0; j < sim.ny; j++) for (let i = 0; i < 18; i++) e0 += sim.T[i + j * sim.nx];
  sim.step(DT);
  let e1 = 0;
  for (let j = 0; j < sim.ny; j++) for (let i = 0; i < 18; i++) e1 += sim.T[i + j * sim.nx];
  const area = sim.ny * sim.dx;   // per metre of depth
  const flux = -(e1 - e0) * AIR.rhoCp * sim.dx * sim.dx / DT / area;
  const U = 1 / (1 / FILM_STILL + t / k + 1 / FILM_STILL);
  check('flux = U x dT', Math.abs(flux / (U * 20) - 1) < 0.01, `${flux.toFixed(3)} W/m2, expected ${(U * 20).toFixed(3)}`);
}

console.log('3. smoke in a sealed room with a fan: nothing lost, nothing created');
{
  const s = S.newScene('plan');
  S.addRoom(s, 2, 2, 8, 6, 'insulated', 0.2);
  S.addDevice(s, 'fan', 4, 4, 0, { speed: 3 });
  S.addDevice(s, 'smoke', 6, 4.5, 0, { smoke: 0.2, power: 0 });
  const sim = S.createSim(s);
  const steps = 400;
  for (let k = 0; k < steps; k++) sim.step(DT);
  let mass = 0, outside = 0, minv = 0;
  for (let c = 0; c < sim.n; c++) {
    mass += sim.smoke[c];
    if (sim.smoke[c] < minv) minv = sim.smoke[c];
    if (!sim.solid[c] && sim.compOpen[sim.comp[c]]) outside += Math.abs(sim.smoke[c]);
  }
  mass *= sim.dx * sim.dx * sim.depth;
  const expected = 0.2 * steps * DT;
  check('smoke mass = emitted', Math.abs(mass / expected - 1) < 1e-6, `${mass.toFixed(5)} g of ${expected} g`);
  check('none outside the room', outside === 0);
  check('no negative smoke', minv > -1e-9, `min ${minv.toExponential(2)}`);
  check('fan moves air', sim.stats.maxSpeed > 1, `max ${sim.stats.maxSpeed.toFixed(2)} m/s`);
}

console.log('4. diagonal walls are airtight');
{
  const s = S.newScene('plan'); s.env.wind = 3;
  S.addWall(s, 6.4, 1.5, 9.5, 4, 'insulated', 0.1);
  S.addWall(s, 9.5, 4, 6.4, 6.5, 'insulated', 0.1);
  S.addWall(s, 6.4, 6.5, 3.3, 4, 'insulated', 0.1);
  S.addWall(s, 3.3, 4, 6.4, 1.5, 'insulated', 0.1);
  S.addDevice(s, 'fan', 6.4, 4, 45, { speed: 4 });
  S.addDevice(s, 'smoke', 6.4, 3, 0, { smoke: 0.3, power: 0 });
  const sim = S.createSim(s);
  check('the diamond is one sealed room', sim.closedComps.length === 1);
  for (let k = 0; k < 300; k++) sim.step(DT);
  let outside = 0;
  for (let c = 0; c < sim.n; c++) if (!sim.solid[c] && sim.compOpen[sim.comp[c]]) outside += Math.abs(sim.smoke[c]);
  check('no smoke leaks out', outside === 0);
}

console.log('5. wind fills an empty field');
{
  const s = S.newScene('plan'); s.env.wind = 2;
  const sim = S.createSim(s);
  for (let k = 0; k < 40; k++) sim.step(DT);
  const v = [0, 0]; sim.velAt(6, 4, v);
  check('uniform 2 m/s', Math.abs(v[0] - 2) < 0.01 && Math.abs(v[1]) < 0.01, `u ${v[0].toFixed(3)}, v ${v[1].toFixed(3)}`);
}

console.log('6. supply and exhaust in a sealed room');
{
  const s = S.EXAMPLES.find((e) => e.id === 'servers').build();
  const sim = S.createSim(s);
  for (let k = 0; k < 400; k++) sim.step(DT);
  check('mass balance holds', sim.maxDivergenceError() < 2e-3, `worst ${sim.maxDivergenceError().toExponential(2)} 1/s`);
  check('temperatures stay sane', finite(sim.T) && Math.min(...sim.T) > 5 && Math.max(...sim.T) < 90, `min ${Math.min(...sim.T).toFixed(1)}, max ${Math.max(...sim.T).toFixed(1)}`);
}

console.log('7. every starter layout runs; speed of the solver');
for (const ex of S.EXAMPLES) {
  const s = ex.build();
  const sim = S.createSim(s);
  const steps = 300;
  let iters = 0, nsub = 0;
  const t0 = process.hrtime.bigint();
  for (let k = 0; k < steps; k++) { sim.step(DT); iters += sim.stats.iters; nsub += sim.stats.nsub; }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / steps;
  const ok = finite(sim.T) && finite(sim.u) && finite(sim.v) && finite(sim.p) && finite(sim.smoke) && finite(sim.co2);
  check(ex.id, ok, `${ms.toFixed(2)} ms/step, ${(iters / steps).toFixed(1)} pressure iterations, ${(nsub / steps).toFixed(1)} substeps, max ${sim.stats.maxSpeed.toFixed(2)} m/s, div ${sim.maxDivergenceError().toExponential(1)}`);
}

console.log('8. the feet grid is the same layout, cell for cell');
for (const ex of S.EXAMPLES) {
  const a = S.normalize(ex.build()), b = S.normalize(ex.build());
  // (to the other grid and back: most examples are drawn in metres, the apartment on the 4 inch grid)
  const own = a.grid === 'ft' ? 'ft' : 'm', other = own === 'ft' ? 'm' : 'ft', grew = own === 'ft' ? 1 / 1.016 : 1.016;
  const k = S.convertGrid(b, other);
  const sa = S.createSim(a), sb = S.createSim(b);
  let same = sa.n === sb.n && sa.rooms.length === sb.rooms.length;
  for (let c = 0; same && c < sa.n; c++) {
    if (sa.solid[c] !== sb.solid[c] || (sa.heat[c] !== 0) !== (sb.heat[c] !== 0) || (sa.src[c] !== 0) !== (sb.src[c] !== 0) || sa.roomOf[c] !== sb.roomOf[c]) same = false;
  }
  for (let s = 0; s < 60; s++) sb.step(DT);
  const back = S.normalize(JSON.parse(JSON.stringify(b)));
  S.convertGrid(back, own);
  const round = JSON.stringify([back.walls, back.openings, back.devices]) === JSON.stringify([a.walls, a.openings, a.devices]);
  check(ex.id + (other === 'ft' ? ' in feet' : ' in metres'), same && Math.abs(k - grew) < 1e-9 && round && finite(sb.T) && finite(sb.u),
    `same cells ${same}, back to ${own === 'ft' ? 'feet' : 'metres'} unchanged ${round}, cell ${sb.dx} m`);
}

console.log('9. channel flow settles into the exact parabola (viscosity and no-slip walls)');
{
  const sim = new Sim(128, 40, 0.1);
  for (let j = 0; j < 40; j++) if (j < 10 || j >= 30) for (let i = 0; i < 128; i++) sim.solid[i + j * 128] = 1;
  sim.bc = { l: BC_INFLOW, r: BC_OPEN, t: BC_CLOSED, b: BC_CLOSED, ul: 0.5, ur: 0, vt: 0, vb: 0 };
  sim.nu0 = 0.05; sim.cs = 0;
  sim.rebuild();
  for (let k = 0; k < 3000; k++) sim.step(DT);
  let err = 0, peak = 0;
  for (let m = 0; m < 20; m++) {
    const y = (m + 0.5 - 10) / 10, uu = sim.u[100 + (10 + m) * 129];
    err = Math.max(err, Math.abs(uu - 0.75 * (1 - y * y))); peak = Math.max(peak, uu);
  }
  check('profile u = 1.5 U (1 - (2y/H)^2)', err < 0.01, `peak ${peak.toFixed(4)} m/s (0.75), worst error ${err.toFixed(4)} m/s`);
}

console.log('10. pressure where wind hits a wall follows Bernoulli');
{
  const s = S.newScene('plan'); s.env.wind = 3;
  S.addWall(s, 6, 2.5, 6, 5.5, 'brick', 0.2);
  const sim = S.createSim(s);
  let acc = 0, cnt = 0;
  for (let k = 0; k < 600; k++) {
    sim.step(DT);
    if (k >= 300) { const uin = sim.u[1 + 40 * 129]; acc += sim.p[58 + 40 * 128] - sim.p[1 + 40 * 128] - 0.5 * AIR.rho * uin * uin; cnt++; }
  }
  const off = acc / cnt, q = 0.5 * AIR.rho * 9;
  check('p_stagnation = p_upstream + 0.5 rho U^2', Math.abs(off) < 0.05 * q, `off by ${off.toFixed(3)} Pa of ${q.toFixed(2)} Pa`);
}

console.log('11. a sealed room with warm air above cool air stays at rest');
{
  const sim = closedBox(60, 40);
  sim.gravity = true; sim.tout = 10;
  for (let j = 0; j < 40; j++) for (let i = 0; i < 60; i++) sim.T[i + j * 60] = 26 - 0.2 * j;
  sim.rebuild();
  let m = 0;
  for (let k = 0; k < 200; k++) { sim.step(DT); m = Math.max(m, sim.stats.maxSpeed); }
  check('no motion appears', m < 0.005, `fastest air ${m.toExponential(2)} m/s`);
}

console.log('12. a spinning vortex keeps its energy (how little the solver smears)');
{
  const kept = {};
  for (const adv of ['semi-lagrangian', 'maccormack']) {
    const sim = closedBox(80, 80);
    sim.dx = 0.1; sim.advection = adv;
    sim.rebuild();
    const vel = (x, y) => { const rx = x - 4, ry = y - 4, r2 = rx * rx + ry * ry, g = (1 - Math.exp(-r2)) / (r2 + 1e-9) * 1.58; return [-ry * g, rx * g]; };
    for (let j = 0; j < 80; j++) for (let i = 1; i < 80; i++) sim.u[i + j * 81] = vel(i * 0.1, (j + 0.5) * 0.1)[0];
    for (let j = 1; j < 80; j++) for (let i = 0; i < 80; i++) sim.v[i + j * 80] = vel((i + 0.5) * 0.1, j * 0.1)[1];
    sim.step(DT);
    const e0 = sim.kineticEnergy();
    for (let k = 0; k < 200; k++) sim.step(DT);
    kept[adv] = sim.kineticEnergy() / e0;
  }
  check('energy kept after 10 s', kept.maccormack > 0.8 && kept.maccormack > kept['semi-lagrangian'] && kept.maccormack <= 1.001,
    `${(100 * kept.maccormack).toFixed(1)}% (plain semi-Lagrangian: ${(100 * kept['semi-lagrangian']).toFixed(1)}%)`);
}

console.log('13. fast-forward keeps the heat balance and agrees with normal stepping');
{
  const sim = closedBox(64, 48);
  sim.gravity = true; sim.tout = 20; sim.T.fill(20); sim.humOn = false;
  const cells = [];
  for (let j = 40; j < 46; j++) for (let i = 8; i < 14; i++) cells.push(i + j * sim.nx);
  for (const c of cells) sim.heat[c] = 1000 / (cells.length * sim.dx * sim.dx * sim.depth);
  sim.rebuild();
  const e0 = sim.totalEnergy();
  for (let k = 0; k < 12; k++) S.fastForward(sim, 30);
  const ratio = (sim.totalEnergy() - e0) / (1000 * sim.time);
  check('sealed box: energy in = energy stored', Math.abs(ratio - 1) < 1e-4, `ratio ${ratio.toFixed(6)} over ${sim.time.toFixed(0)} s`);

  const ex = S.EXAMPLES.find((e) => e.id === 'heatpump'), sc = ex.build();
  const a = S.createSim(ex.build()), b = S.createSim(ex.build());
  for (let k = 0; k < 18000; k++) { S.control(a, DT); a.step(DT); }
  let Dt = 5, cycles = 0;
  while (b.time < 900) { Dt = S.fastForward(b, Dt); cycles++; }
  const ra = S.roomStats(sc, a, 0), rb = S.roomStats(sc, b, 0);
  check('heat pump room after 15 minutes: same temperature', Math.abs(ra.temp - rb.temp) < 0.5, `normal ${ra.temp.toFixed(2)} C in 18000 steps, fast-forward ${rb.temp.toFixed(2)} C in ${cycles} cycles`);
  while (b.time < 36 * 3600) Dt = S.fastForward(b, Dt);
  const rc = S.roomStats(sc, b, 0), out = b.units[0].out;
  check('after a day and a half the unit gives just what the walls lose, at its set point', Math.abs(out + rc.surface) < 0.08 * out && Math.abs(rc.temp - 21.111) < 0.3, `output ${out.toFixed(0)} W, walls ${rc.surface.toFixed(0)} W, room ${rc.temp.toFixed(2)} C`);
}

console.log('14. moist air and condensation');
{
  const w = psy.wFromRh(20, 0.5);
  check('air at 20 C and 50% holds 7.3 g/kg, dew point 9.3 C', Math.abs(w - 0.00726) < 5e-5 && Math.abs(psy.dewPoint(w) - 9.27) < 0.1, `${(w * 1000).toFixed(2)} g/kg, ${psy.dewPoint(w).toFixed(2)} C`);
  for (const mode of ['normal', 'fast-forward']) {
    const s = S.newScene('section');
    s.env = { tout: -10, tinit: 21, wind: 0, windFrom: 'W', rhOut: 70, rhIn: 55 };
    const left = S.addWall(s, 3, 8, 3, 5.2, 'insulated', 0.2);
    S.addWall(s, 3, 5.2, 9, 5.2, 'roof38', 0.3);
    S.addWall(s, 9, 5.2, 9, 8, 'insulated', 0.2);
    S.addOpening(s, left, 1.4, 1.2, 'window', false, 'single');
    S.addDevice(s, 'person', 6, 7.2, 0, { w: 0.4, h: 1.6 });
    S.addDevice(s, 'heater', 8.6, 7.6, 0, { power: 800 });
    const sim = S.createSim(s);
    const vapour = () => { let v = 0; for (const c of sim.rooms[0]) v += sim.hum[c]; return v * AIR.rho * sim.dx * sim.dx * sim.depth; };
    const v0 = vapour(), held0 = sim.totalWater().held;      // (the floor of this slice takes up a little vapour too)
    if (mode === 'normal') for (let k = 0; k < 6000; k++) sim.step(DT);
    else { let Dt = 5; while (sim.time < 300) Dt = S.fastForward(sim, Dt); }
    const onSurf = sim.totalWater().surface, given = 1.4e-5 * sim.time, err = vapour() + onSurf + sim.totalWater().held - held0 - v0 - given;
    let glass = 0, other = 0;
    for (let c = 0; c < sim.n; c++) if (sim.wet[c] > 0) { if (sim.tag[c] === S.TAGS.indexOf('Window')) glass += sim.wet[c]; else other += sim.wet[c]; }
    check(mode + ': no water lost or made', Math.abs(err) < (mode === 'normal' ? 1e-7 : 2e-5), `${(onSurf * 1000).toFixed(2)} g on surfaces, balance off by ${(err * 1000).toFixed(5)} g`);
    check(mode + ': it condenses on the cold single-pane glass', glass > 0.01 && glass > 5 * other, `glass ${glass.toFixed(3)}, elsewhere ${other.toFixed(4)} (sum of kg/m2)`);
  }
}

console.log('15. an exhaust set in an outside wall');
{
  // (in a very leaky room: the air it sends out comes back in through the cracks. An airtight room gives it nothing to move.)
  const mk = (leak) => {
    const s = S.newScene('plan'); s.env = { tout: 0, tinit: 20, wind: 0, windFrom: 'W', leak };
    S.addRoom(s, 3, 2, 9, 6, 'insulated', 0.2);
    S.addDevice(s, 'exhaust', 9, 4, 0);
    S.addDevice(s, 'smoke', 5, 4, 0, { smoke: 0.2, power: 0 });
    return s;
  };
  const s = mk('drafty'), sim = S.createSim(s), p = sim.portals[0];
  check('pulls from the room side and blows outdoors', !!p && [...p.from].every((c) => sim.roomOf[c] >= 0) && [...p.to].every((c) => sim.roomOf[c] === -2));
  for (let k = 0; k < 2400; k++) sim.step(DT);
  const st = S.roomStats(s, sim, 0);
  let outdoors = 0;
  for (let c = 0; c < sim.n; c++) if (sim.roomOf[c] === -2) outdoors += sim.smoke[c];
  const share = sim.flowFac.get(s.devices[0].id);
  check('moves most of its set airflow against the room it pulls down, and the smoke comes out with it', Math.abs(st.exhaust - share * 0.09439) < 1e-4 && share > 0.85 && share < 1 && st.pressure < -1 && outdoors > 0.1,
    `${(st.exhaust * 2118.88).toFixed(0)} of its 200 CFM, the room ${(-st.pressure).toFixed(1)} Pa below outdoors, smoke outdoors ${outdoors.toFixed(2)}`);
  check('the room draws outdoor air in through its cracks to replace it and cools', st.temp < 19 && st.temp > 0 && Math.abs(st.crack / st.exhaust - 1) < 0.01, `room ${st.temp.toFixed(1)} C after 2 minutes; ${(st.crack * 2118.88).toFixed(0)} CFM in through the cracks`);
  {
    const s0 = mk('none'), sim0 = S.createSim(s0);
    for (let k = 0; k < 600; k++) sim0.step(DT);
    const st0 = S.roomStats(s0, sim0, 0);
    let out0 = 0, made = 0; for (let c = 0; c < sim0.n; c++) { if (sim0.roomOf[c] === -2) out0 += sim0.smoke[c]; made += Math.abs(sim0.leak[c]); }
    check('in an airtight room it has nothing to move: no air leaves, none is made up, and the room stays warm', st0.exhaust < 1e-9 && out0 < 1e-9 && made < 1e-9 && st0.temp > 19.5 && Math.abs(st0.pressure + S.PMAX.exhaust) < 1e-3,
      `${(st0.exhaust * 2118.88).toFixed(0)} CFM; the room ${(-st0.pressure).toFixed(0)} Pa below outdoors (all the fan can make), ${st0.temp.toFixed(1)} C`);
  }
}

console.log('16. snow on a warm roof melts at the rate the heat balance gives');
{
  // a flat roof slab between a room held at 20 C and outdoor air held at -5 C, under 0.2 m of snow
  const nx = 20, ny = 30, sim = closedBox(nx, ny);
  sim.dx = 0.1; sim.humOn = false;
  const k = 0.5, t = 0.4, depth = 0.2;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = i + j * nx;
    if (j < 10) { sim.T[c] = -5; sim.rhoCp[c] = 1e12; }
    else if (j < 14) { sim.solid[c] = 1; sim.kCond[c] = k; sim.rhoCp[c] = 1e5; sim.T[c] = 5; }
    else { sim.T[c] = 20; sim.rhoCp[c] = 1e12; }
  }
  sim.rebuild();
  const F64 = () => new Float64Array(nx);
  sim.roof = { top: new Int32Array(nx), y: F64().fill(1), swe: F64(), ice: F64(), water: F64(), lastE: F64(), canFreeze: F64(), roofShare: F64(), slope: F64(), riserFace: [], riserCol: [], order: [...Array(nx).keys()], runoff: 0, melted: 0, frozen: 0, fell: 0, rained: 0 };
  for (let i = 0; i < nx; i++) sim.roof.top[i] = i + 10 * nx;
  const keep = () => sim.roof.swe.fill(depth * sim.snowDensity);   // top the snow up so it stays 0.2 m deep
  keep(); sim.snowStep(0);
  for (let n = 0; n < 150; n++) { keep(); sim.longStep(600); }
  const m0 = sim.roof.melted, t0 = sim.time;
  for (let n = 0; n < 30; n++) { keep(); sim.longStep(600); }
  const rate = (sim.roof.melted - m0) / nx / (sim.time - t0);
  const qin = 20 / (1 / FILM_STILL + t / k), qout = 5 / (depth / kSnow(sim.snowDensity) + 1 / FILM_STILL), want = (qin - qout) / L_FUS;
  check('melt = (heat up through the roof - heat out through the snow) / latent heat', Math.abs(rate / want - 1) < 0.01, `${(rate * 3600).toFixed(4)} kg/m2 per hour, expected ${(want * 3600).toFixed(4)}`);
}

console.log('17. an ice dam: melt over the warm attic, ice at the cold eaves');
{
  const run = (fix) => {
    const s = S.EXAMPLES.find((e) => e.id === 'icedam').build();
    if (fix) { s.walls[2].mat = 'roof38'; s.walls[2].t = 0.3; for (const o of s.openings) o.open = true; }
    const sim = S.createSim(s), start = sim.roofTotals().snow;
    let Dt = 5;
    while (sim.time < 8 * 3600) Dt = S.fastForward(sim, Dt);
    const r = sim.roofTotals(), R = sim.roof;
    let eave = 0, house = 0;
    for (let i = 0; i < sim.nx; i++) { if (R.top[i] < 0) continue; const x = (i + 0.5) * sim.dx; if (x < 3.9 || x > 9.1) eave += R.ice[i]; else house += R.ice[i]; }
    return { r, eave, house, off: r.snow + r.ice + r.water + r.runoff - start - r.fell - r.rained };
  };
  const bad = run(false), good = run(true);
  check('no water lost or made', Math.abs(bad.off) < 1e-6 && Math.abs(good.off) < 1e-6, `off by ${bad.off.toExponential(1)} and ${good.off.toExponential(1)} kg`);
  check('bare ceiling, vents shut: snow melts and refreezes at the eaves', bad.r.melted > 10 && bad.eave > 5 && bad.eave > 20 * bad.house, `melted ${bad.r.melted.toFixed(1)} kg in 8 h, refrozen ${bad.r.frozen.toFixed(1)} kg, thickest ice ${(bad.r.maxIce * 1000).toFixed(1)} mm, over the heated part ${bad.house.toFixed(2)}`);
  check('R-38 ceiling and open vents: almost no melt', good.r.melted < 0.15 * bad.r.melted, `melted ${good.r.melted.toFixed(1)} kg in 8 h`);
}

console.log('18. sunlight: slanted surfaces get less, glass passes its share, insulation sheds it');
{
  const s = S.newScene('section');
  S.addWall(s, 4, 6, 8, 6, 'brick', 0.2);                    // a flat slab 4.2 m long with its round ends, absorbs 0.7
  const sim = S.createSim(s);
  const overhead = sim.castSun(0, 1, 600, {});
  check('sun overhead on a flat slab: all of it', Math.abs(overhead / (0.7 * 600 * 4.2) - 1) < 0.01, `${overhead.toFixed(0)} W per m, expected ${(0.7 * 600 * 4.2).toFixed(0)}`);
  const a = 30 * Math.PI / 180, low = sim.castSun(Math.cos(a), Math.sin(a), 600, {}), want = 0.7 * 600 * (4.2 * Math.sin(a) + 0.2 * Math.cos(a));
  check('sun 30 degrees up: the slanted share (cosine law)', Math.abs(low / want - 1) < 0.03, `${low.toFixed(0)} W per m, expected ${want.toFixed(0)}`);

  const r = S.newScene('section');
  const left = S.addWall(r, 4, 8, 4, 5, 'insulated', 0.2);
  S.addWall(r, 4, 5, 9, 5, 'roof38', 0.3);
  S.addWall(r, 9, 5, 9, 8, 'insulated', 0.2);
  S.addOpening(r, left, 1.5, 1.6, 'window', false, 'double');
  r.env.mass = 'none';
  const room = S.createSim(r);
  room.castSun(Math.cos(a), Math.sin(a), 600, {});
  let inside = 0;
  for (let c = 0; c < room.n; c++) if (!room.solid[c] && room.roomOf[c] >= 0) inside += room.solar[c];
  inside *= room.dx * room.dx;
  // a window 1.6 m tall in a wall 0.2 m thick: the wall's own depth shades part of it
  const through = 0.7 * 600 * (1.6 * Math.cos(a) - 0.2 * Math.sin(a));
  check('through double glass onto the floor: 70% of what the opening catches', Math.abs(inside / through - 1) < 0.04, `${inside.toFixed(0)} W per m, expected ${through.toFixed(0)}`);

  // sun on the outside of a wall: the share that goes into the wall is g / (g + h); the rest warms the air at its face.
  // Take the stretch of the left wall below the window, where nothing else is lit.
  let inWall = 0, toAir = 0, g = 0;
  for (let j = 66; j < 78; j++) for (let i = 30; i < 42; i++) {
    const c = i + j * room.nx;
    if (room.solid[c]) { inWall += room.solar[c]; if (room.solar[c] > 0) g = 2 * room.kCond[c] / room.dx; } else if (room.roomOf[c] === -2) toAir += room.solar[c];
  }
  const share = inWall / (inWall + toAir), wantShare = g / (g + FILM_STILL);
  check('an insulated wall keeps little of the sun that hits it', Math.abs(share - wantShare) < 0.01 && share < 0.3, `${(100 * share).toFixed(1)}% goes in (expected ${(100 * wantShare).toFixed(1)}%), the rest warms the air at its face`);
}

console.log('19. weather that changes: day and night, and recorded readings');
{
  const s = S.newScene('section');
  s.env.tout = 0; s.env.sun = 800; s.env.weather = { mode: 'daily', startHour: 0, swing: 6 };
  const at = (h) => S.weatherAt(s, h * 3600);
  check('coldest at 3 in the morning, warmest at 3 in the afternoon', Math.abs(at(3).tout + 6) < 1e-9 && Math.abs(at(15).tout - 6) < 1e-9 && Math.abs(at(9).tout) < 1e-9, `${at(3).tout.toFixed(1)} C, ${at(15).tout.toFixed(1)} C`);
  check('no sun at night, full sun at noon, and it crosses from left to right', at(2).sunPlane === 0 && at(22).sunPlane === 0 && Math.abs(at(12).sunPlane - 800) < 1e-6 && at(8).sunDx > 0 && at(16).sunDx < 0 && Math.abs(at(12).sunDx) < 1e-9, `noon ${at(12).sunPlane.toFixed(0)} W/m2`);
  s.env.weather = { mode: 'recorded', startHour: 0, swing: 0, series: [{ t: 0, tout: -4, rh: 80, wind: 1 }, { t: 3600, tout: 2, rh: 60, wind: 3 }, { t: 7200, tout: 2, rh: 60, wind: 0 }] };
  const n = S.normalize(s), half = S.weatherAt(n, 1800), end = S.weatherAt(n, 99999);
  check('recorded readings are followed, filling in between them', Math.abs(half.tout + 1) < 1e-9 && Math.abs(half.rhOut - 70) < 1e-9 && Math.abs(half.wind - 2) < 1e-9 && end.tout === 2 && end.wind === 0, `half way: ${half.tout} C, ${half.rhOut}%, ${half.wind} m/s`);
  const sim = S.createSim(n);
  for (let k = 0; k < 40; k++) { S.applyWeather(n, sim); sim.step(DT); }
  sim.time = 3600; S.applyWeather(n, sim);
  check('the solver takes on the new outdoor temperature and wind', sim.tout === 2 && Math.abs(sim.bc.ul - 3) < 1e-9 && Math.abs(sim.u[0] - 3) < 1e-9, `outdoors ${sim.tout} C, inflow ${sim.u[0]} m/s`);
}

console.log('20. heat stored by floors and furnishings');
{
  const sim = closedBox(40, 30);
  sim.dx = 0.1; sim.T.fill(15); sim.humOn = false;
  for (let c = 0; c < sim.n; c++) { sim.massH[c] = 6.8; sim.massC[c] = 66000; sim.Tm[c] = 15; }   // medium, 8 ft ceiling
  sim.hasMass = true;
  const cells = [];
  for (let j = 12; j < 18; j++) for (let i = 17; i < 23; i++) cells.push(i + j * sim.nx);
  for (const c of cells) sim.heat[c] = 1500 / (cells.length * sim.dx * sim.dx * sim.depth);
  sim.rebuild();
  const e0 = sim.totalEnergy();
  for (let k = 0; k < 2000; k++) sim.step(DT);
  const r1 = (sim.totalEnergy() - e0) / (1500 * sim.time);
  let Dt = 10; while (sim.time < 3 * 3600) { S.fastForward(sim, Dt); Dt = Math.min(300, Dt * 1.3); }
  const r2 = (sim.totalEnergy() - e0) / (1500 * sim.time);
  check('energy in = energy stored, air and store together', Math.abs(r1 - 1) < 1e-6 && Math.abs(r2 - 1) < 1e-4, `ratio ${r1.toFixed(7)} in normal steps, ${r2.toFixed(6)} with fast-forward`);
  let ta = 0, tm = 0;
  for (let c = 0; c < sim.n; c++) { ta += sim.T[c]; tm += sim.Tm[c]; }
  ta /= sim.n; tm /= sim.n;
  // all the heat is in the air and the store: their capacities fix how far the store has warmed,
  // and the film between them fixes how far the air runs ahead of it
  const vol = sim.n * sim.dx * sim.dx * sim.depth, bare = 1500 * sim.time / (AIR.rhoCp * vol);
  const gap = 1500 / (6.8 * vol), storeRise = (1500 * sim.time - AIR.rhoCp * vol * gap) / ((AIR.rhoCp + 66000) * vol);
  check('the store takes up the heat, and the air runs ahead of it by the film drop', Math.abs(tm - 15 - storeRise) < 0.05 * storeRise && Math.abs(ta - tm - gap) < 0.05 * gap,
    `store +${(tm - 15).toFixed(2)} C (expected ${storeRise.toFixed(2)}), air ${(ta - tm).toFixed(2)} C above it (expected ${gap.toFixed(2)}); bare air would be +${bare.toFixed(0)} C`);
}

console.log('21. sun on snow melts it from the top');
{
  const nx = 20, ny = 30, sim = closedBox(nx, ny);
  sim.dx = 0.1; sim.humOn = false;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = i + j * nx;
    sim.T[c] = -5; sim.rhoCp[c] = 1e12;                                  // everything held at -5 C
    if (j >= 10 && j < 14) { sim.solid[c] = 1; sim.kCond[c] = 0.5; sim.rhoCp[c] = 1e12; }
  }
  sim.rebuild();
  const F64 = () => new Float64Array(nx);
  sim.roof = { top: new Int32Array(nx), y: F64().fill(1), swe: F64().fill(30), ice: F64(), water: F64(), lastE: F64(), canFreeze: F64(), roofShare: F64(), slope: F64(), riserFace: [], riserCol: [], order: [...Array(nx).keys()], runoff: 0, melted: 0, frozen: 0, fell: 0, rained: 0 };
  for (let i = 0; i < nx; i++) sim.roof.top[i] = i + 10 * nx;
  sim.snowStep(0);
  sim.castSun(0, 1, 800, {});
  for (let k = 0; k < 20; k++) sim.longStep(60);
  const rate = sim.roof.melted / nx / sim.time, want = (0.25 * 800 + FILM_STILL * -5) / L_FUS;
  check('melt = (sun absorbed - heat lost to the cold air) / latent heat', Math.abs(rate / want - 1) < 0.01, `${(rate * 3600).toFixed(3)} kg/m2 per hour, expected ${(want * 3600).toFixed(3)}`);
  sim.castSun(0, 1, 100, {});
  const m0 = sim.roof.melted;
  for (let k = 0; k < 20; k++) sim.longStep(60);
  check('weak sun in cold air melts nothing', sim.roof.melted === m0, `sun absorbed ${0.25 * 100} W/m2, lost to the air ${(FILM_STILL * 5).toFixed(1)} W/m2`);
}

console.log('22. duct friction and fittings follow the handbook formulas');
const D = S.Ducts, CFM = 0.000471947, INWC = 249.089;
// the Colebrook equation solved by bisection, as a second opinion
const colebrookBisect = (Re, rel) => {
  let lo = 0.005, hi = 0.2;
  for (let k = 0; k < 200; k++) { const f = 0.5 * (lo + hi); if (1 / Math.sqrt(f) + 2 * Math.log10(rel / 3.7 + 2.51 / (Re * Math.sqrt(f))) > 0) lo = f; else hi = f; }
  return 0.5 * (lo + hi);
};
// a unit facing right at (2, 4) with whatever ducts and registers the test adds
const ductRig = (unitOver) => {
  const dx = 0.1016, scene = { dx, devices: [], ducts: [] };
  let id = 1;
  const unit = Object.assign({ id: id++, kind: 'ahu', x: 2, y: 4, w: 6 * dx, h: 12 * dx, angle: 0, on: true, thru: 1200 * CFM, capacity: 10551, fan: 100, filter: 'm8' }, unitOver || {});
  scene.devices.push(unit);
  const reg = (x, y) => { const r = { id: id++, kind: 'register', x, y, w: 2 * dx, h: 4 * dx, angle: 90, on: true }; scene.devices.push(r); return r; };
  const duct = (x1, y1, x2, y2, o) => { const d = Object.assign({ id: id++, x1, y1, x2, y2 }, S.DUCT_DEFAULTS, o || {}); scene.ducts.push(d); return d; };
  const solve = () => { const net = D.build(scene), sys = net.systems[0]; D.solve(sys); return { net, sys }; };
  return { scene, unit, reg, duct, solve, sp: D.portPoint(unit, 'S'), rp: D.portPoint(unit, 'R') };
};
{
  const f = D.friction(1e5, 0.001), fb = colebrookBisect(1e5, 0.001);
  check('friction factor matches the Colebrook equation', Math.abs(f - fb) < 1e-7 && Math.abs(f - 0.0222) < 3e-4 && D.friction(1000, 0.001) === 0.064, `f = ${f.toFixed(5)} at Re 100,000, roughness 0.001 (the Moody chart reads 0.0222)`);
  // 6 in round steel duct carrying 100 CFM: the duct calculators give about 0.08 in. of water per 100 ft
  const Q = 100 * CFM, dia = 6 * 0.0254, v = Q / (Math.PI * dia * dia / 4);
  const want = colebrookBisect(v * dia / D.NU_AIR, 0.09e-3 / dia) / dia * 0.6 * v * v, got = D.frictionRate(Q, dia, 0.09e-3);
  const per100 = got * 30.48 / INWC;
  check('6 in duct at 100 CFM: Darcy-Weisbach friction', Math.abs(got / want - 1) < 1e-6 && per100 > 0.075 && per100 < 0.09, `${per100.toFixed(3)} in. of water per 100 ft`);
  // one straight supply run of fixed size to a register, the return left bare
  const rig = ductRig();
  rig.duct(rig.sp.x, rig.sp.y, 8, 4, { size: 14 * 0.0254 }); rig.reg(8, 4);
  const { sys } = rig.solve(), e = sys.sup.edges[0], A = D.area(e.D), vel = sys.Q / A;
  const dpWant = (colebrookBisect(vel * e.D / D.NU_AIR, 0.09e-3 / e.D) * e.len / e.D + D.K.leavePlenum) * 0.6 * vel * vel;
  check('pressure drop of a run = (f L / D + fittings) x velocity pressure', Math.abs(e.dp / dpWant - 1) < 1e-6 && Math.abs(e.Q - sys.Q) < 1e-12, `${e.dp.toFixed(2)} Pa at ${(sys.Q / CFM).toFixed(0)} CFM, expected ${dpWant.toFixed(2)}`);
  const t = sys.sup.terms[0], regWant = D.K.register * 0.6 * Math.pow(t.Q / t.face, 2) + D.K.boot * 0.6 * vel * vel;
  check('register and boot take their share', Math.abs(t.node.p / regWant - 1) < 1e-6 && Math.abs(e.dp + t.node.p - sys.dpSupply) < 1e-9, `${t.node.p.toFixed(2)} Pa, expected ${regWant.toFixed(2)}`);
  check('a damper half shut costs about 18 velocity pressures; shut, it passes nothing', Math.abs(D.damperK(50) - 17.86) < 0.01 && D.damperK(100) === 0 && D.damperK(0) === Infinity, `K = ${D.damperK(50).toFixed(1)}`);
}

console.log('23. the blower and the ducts balance');
{
  const build = (over) => {
    const rig = ductRig();
    rig.duct(rig.sp.x, rig.sp.y, 4, 4); rig.duct(4, 4, 6, 4); rig.duct(6, 4, 8, 4);
    rig.branch = rig.duct(4, 4, 4, 2, over); rig.reg(4, 2);
    rig.duct(6, 4, 6, 6); rig.duct(6, 6, 9, 6); rig.reg(9, 6);
    rig.duct(8, 4, 8, 2); rig.reg(8, 2);
    rig.duct(rig.rp.x, rig.rp.y, 1, 4); rig.duct(1, 4, 1, 6); rig.reg(1, 6);
    return rig;
  };
  const rig = build(), { sys } = rig.solve();
  const fan = D.fanPressure(sys.Q, sys.Qr, 1);
  check('the blower runs where its curve meets the ducts', Math.abs(fan / sys.esp - 1) < 1e-8 && sys.Q > 0, `${(sys.Q / CFM).toFixed(0)} CFM against ${(sys.esp / INWC).toFixed(3)} in. of water (${(sys.dpSupply / INWC).toFixed(3)} supply, ${(sys.dpReturn / INWC).toFixed(3)} return, ${(sys.dpFilter / INWC).toFixed(3)} filter)`);
  // every path from the unit to a room drops the same pressure
  let worst = 0, flows = [];
  for (const t of sys.sup.terms) {
    let dp = t.R * t.Q * t.Q;
    for (let e = t.node.parent; e; e = e.up.parent) dp += e.dp;
    worst = Math.max(worst, Math.abs(dp / sys.dpSupply - 1));
    flows.push((t.Q / CFM).toFixed(0));
  }
  check('every path from the unit to a room drops the same pressure', worst < 1e-8, `three registers get ${flows.join(', ')} CFM; worst difference ${worst.toExponential(1)}`);
  let leakN = 0;
  for (const tree of [sys.sup, sys.ret]) for (const n of tree.nodes) {
    const inflow = n.parent ? n.parent.Q : null;
    let outflow = n.term ? n.term.Q : 0;
    for (const e of n.kids) outflow += e.Q;
    if (inflow != null) leakN = Math.max(leakN, Math.abs(inflow - outflow));
  }
  const sum = (tree) => tree.terms.reduce((a, t) => a + t.Q, 0);
  check('no air is lost at any joint; supply = return', leakN < 1e-10 && Math.abs(sum(sys.sup) - sys.Q) < 1e-10 && Math.abs(sum(sys.ret) - sys.Q) < 1e-10, `worst joint ${leakN.toExponential(1)} m3/s`);
  // sizes picked by the program: the smallest standard size at or under 0.08 in. per 100 ft
  let sized = true;
  for (const e of sys.sup.edges.concat(sys.ret.edges)) {
    const k = D.SIZES.indexOf(e.D), rough = D.DUCT_KINDS[e.duct.kind].rough;
    if (!(D.frictionRate(e.dq, e.D, rough) <= D.DESIGN_RATE) || (k > 0 && D.frictionRate(e.dq, D.SIZES[k - 1], rough) <= D.DESIGN_RATE)) sized = false;
  }
  check('ducts are sized for 0.08 in. of water per 100 ft at their share of the air', sized, `trunk ${(sys.sup.edges[0].D / 0.0254).toFixed(0)} in, branches ${(sys.sup.terms[0].node.parent.D / 0.0254).toFixed(0)} in`);
  // a damper in the first branch
  const half = build({ damper: 40 }).solve().sys, shut = build({ damper: 0 }).solve().sys;
  const first = (s2) => s2.sup.terms.find((t) => Math.abs(t.node.y - 2) < 0.01 && Math.abs(t.node.x - 4) < 0.01).Q;
  check('closing a damper starves its branch and feeds the others', first(half) < 0.6 * first(sys) && half.Q < sys.Q && half.sup.terms.every((t) => t.Q === first(half) || t.Q > sys.sup.terms.find((o) => o.dev.id === t.dev.id).Q) && first(shut) === 0 && Math.abs(sum(shut.sup) - shut.Q) < 1e-10,
    `open ${(first(sys) / CFM).toFixed(0)} CFM, 40% open ${(first(half) / CFM).toFixed(0)} CFM, shut ${first(shut)}; total ${(sys.Q / CFM).toFixed(0)} -> ${(half.Q / CFM).toFixed(0)} -> ${(shut.Q / CFM).toFixed(0)} CFM`);
  // fan laws: at 70% speed, about 70% of the flow against about half the pressure
  const slow = (() => { const r = build(); r.unit.fan = 70; return r.solve().sys; })();
  check('fan laws: 70% speed gives about 70% of the air at half the pressure', Math.abs(slow.Q / sys.Q - 0.7) < 0.02 && Math.abs(slow.esp / sys.esp - 0.49) < 0.03, `${(100 * slow.Q / sys.Q).toFixed(1)}% of the air, ${(100 * slow.esp / sys.esp).toFixed(1)}% of the pressure`);
  const dirty = (() => { const r = build(); r.unit.filter = 'dirty'; return r.solve().sys; })();
  check('a clogged filter cuts the air flow', dirty.Q < 0.93 * sys.Q && Math.abs(dirty.dpFilter - 125 * Math.pow(dirty.Q / dirty.Qr, 2)) < 1e-9, `${(sys.Q / CFM).toFixed(0)} -> ${(dirty.Q / CFM).toFixed(0)} CFM`);
}

console.log('24. heat carried by ducts: nothing lost, nothing created');
{
  // a sealed, insulated box with a hand-built duct system: one return, a coil, one supply run that
  // passes through the air of the box and trades heat with it
  const mk = () => {
    const sim = closedBox(60, 40);
    sim.dx = 0.1; sim.T.fill(18); sim.tout = 18; sim.humOn = false;
    for (let c = 0; c < sim.n; c++) if ((c % sim.nx) > 30) sim.T[c] = 24;       // warmer on the right
    const block = (i0, j0) => { const out = []; for (let j = j0; j < j0 + 2; j++) for (let i = i0; i < i0 + 4; i++) out.push(i + j * sim.nx); return Int32Array.from(out); };
    const Q = 0.12, ret = block(50, 30), sup = block(6, 6), path = [];
    for (let i = 12; i < 50; i++) path.push(i + 20 * sim.nx);
    const vol = (cells) => cells.length * sim.dx * sim.dx * sim.depth;
    for (const c of ret) sim.src[c] -= Q / vol(ret);
    for (const c of sup) sim.src[c] += Q / vol(sup);
    sim.rebuild();
    const unit = { out: 900 };
    const rt = { unit, Q, fanW: 60, retTerms: [{ node: 1, q: Q, cells: ret }], retEdges: [{ up: 0, down: 1, q: Q, keep: 1, cells: null, heatW: 0 }], retRoots: [0],
      supRoots: [2], supEdges: [{ up: 2, down: 3, q: Q, keep: 0.8, cells: Int32Array.from(path), heatW: 0 }], supTerms: [{ node: 3, q: Q, cells: sup }],
      nodeH: new Float64Array(4), nodeM: new Float64Array(4), nodeT: new Float64Array(4) };
    sim.ducts = [rt];
    return { sim, rt, Q };
  };
  const a = mk(), e0 = a.sim.totalEnergy();
  for (let k = 0; k < 1200; k++) a.sim.step(DT);
  const r1 = (a.sim.totalEnergy() - e0) / (960 * a.sim.time);
  check('energy in (coil + blower) = energy stored, with the duct warming the air it passes', Math.abs(r1 - 1) < 2e-3, `ratio ${r1.toFixed(5)} after ${a.sim.time.toFixed(0)} s`);
  const se = a.rt.supEdges[0], rc = AIR.rhoCp * a.Q;
  check('a run leaves at T around + (T in - T around) x exp(-UA / flow heat capacity)', Math.abs(se.tout - (se.ta + (se.tin - se.ta) * 0.8)) < 1e-9 && Math.abs(se.heatW - rc * (se.tin - se.tout)) < 1e-6 && Math.abs(a.rt.tSupply - a.rt.tReturn - 960 / rc) < 1e-9,
    `in ${se.tin.toFixed(2)} C, around ${se.ta.toFixed(2)} C, out ${se.tout.toFixed(2)} C; ${se.heatW.toFixed(0)} W given to the air on the way`);
  let Dt = 5; while (a.sim.time < 3600) { S.fastForward(a.sim, Dt); Dt = Math.min(120, Dt * 1.3); }
  const r2 = (a.sim.totalEnergy() - e0) / (960 * a.sim.time);
  check('and with fast-forward', Math.abs(r2 - 1) < 0.01, `ratio ${r2.toFixed(4)} after ${(a.sim.time / 3600).toFixed(1)} h`);
  // the same run outside the heated space, with the outdoors at 0 C: what it loses is gone
  const b = mk(); b.rt.supEdges[0].cells = null; b.sim.tout = 0;
  const e1 = b.sim.totalEnergy();
  let lost = 0;
  for (let k = 0; k < 1200; k++) { b.sim.step(DT); lost += b.rt.lossOut * DT; }
  const r3 = (b.sim.totalEnergy() - e1 + lost) / (960 * b.sim.time);
  check('a run through an attic loses its heat to the outdoors', Math.abs(r3 - 1) < 2e-3 && b.rt.lossOut > 100, `${b.rt.lossOut.toFixed(0)} W lost of ${(960).toFixed(0)} W put in; books balance to ${r3.toFixed(5)}`);
}

console.log('25. a house with a ducted air handler');
{
  const scene = S.normalize(S.EXAMPLES.find((e) => e.id === 'ducted').build());
  const sim = S.createSim(scene), net = sim.ductNet, sys = net.systems[0], rt = sim.ducts[0];
  const cellVol = sim.dx * sim.dx * sim.depth;
  const sup = sys.sup.terms.reduce((a, t) => a + t.Q, 0), ret = sys.ret.terms.reduce((a, t) => a + t.Q, 0);
  let netSrc = 0, rooms = 0;
  for (let c = 0; c < sim.n; c++) netSrc += sim.src[c] * cellVol;
  for (let r = 0; r < sim.rooms.length; r++) rooms += S.roomStats(scene, sim, r).supply;
  check('the registers give the rooms what the blower moves', sys.sup.terms.length === 5 && Math.abs(sup - sys.Q) < 1e-9 && Math.abs(ret - sys.Q) < 1e-9 && Math.abs(netSrc) < 1e-6 && Math.abs(rooms / sys.Q - 1) < 1e-5 && !net.warnings.length,
    `${(sys.Q / CFM).toFixed(0)} CFM through 5 registers (${sys.sup.terms.map((t) => (t.Q / CFM).toFixed(0)).join(', ')}) at ${(sys.esp / INWC).toFixed(2)} in. of water`);
  for (let k = 0; k < 400; k++) { S.control(sim, DT); sim.step(DT); }
  // inside film from Dittus-Boelter, the wrap, the outside film
  const e = sys.sup.edges[2], Re = e.v * e.D / D.NU_AIR, hIn = 0.023 * Math.pow(Re, 0.8) * Math.pow(0.71, 0.4) * AIR.k / e.D;
  const U = 1 / (1 / hIn + 1.06 + 1 / FILM_STILL), keep = Math.exp(-U * Math.PI * e.D * e.len / (AIR.rhoCp * e.Q));
  check('each run loses heat through its wrap at the textbook rate', Math.abs(e.U / U - 1) < 1e-9 && Math.abs(e.rt.tout - (e.rt.ta + (e.rt.tin - e.rt.ta) * keep)) < 1e-6 && e.rt.tin > e.rt.tout,
    `U = ${e.U.toFixed(2)} W/m2.K with R-6 wrap; ${e.rt.tin.toFixed(2)} C in, ${e.rt.tout.toFixed(2)} C out over ${e.len.toFixed(1)} m`);
  // the books of the duct system itself
  const rc = AIR.rhoCp;
  let hin = 0, hout = 0;
  for (const t of rt.retTerms) hin += rc * t.q * t.temp;
  for (const t of rt.supTerms) hout += rc * t.q * t.temp;
  const coil = rt.unit.out + rt.fanW;
  check('heat in at the returns + coil + blower = heat out at the registers + duct losses', Math.abs(hin + coil - hout - rt.lossIn - rt.lossOut) < 1e-6 * Math.abs(hout) && coil > 5000, `coil and blower ${coil.toFixed(0)} W, ducts gave ${rt.lossIn.toFixed(0)} W to the rooms on the way`);
  let Dt = 5; while (sim.time < 5 * 3600) Dt = S.fastForward(sim, Dt, scene);
  const u = sim.units[0];
  check('the thermostat holds its sensor at the set point', Math.abs(u.sense - u.setpoint) < 0.3 && u.out > 500 && u.out < 5000, `${u.sense.toFixed(2)} C at the sensor, set to ${u.setpoint.toFixed(2)} C, giving ${u.out.toFixed(0)} W`);
  // shut the transfer vent of the left bedroom: its supply air has no way back
  const pushed = (sm) => { let w = 0; for (const cells of sm.closedComps) { let nsum = 0; for (let k = 0; k < cells.length; k++) nsum += sm.src[cells[k]]; if (nsum > 0) w += nsum * cellVol; } return w; };
  const before = pushed(sim);
  scene.openings.find((o) => o.kind === 'vent').open = false;
  S.rasterize(scene, sim);
  const bed = sim.ductNet.systems[0].sup.terms.find((t) => t.node.x < 4 && t.node.y < 3);
  check('with the door and its vent shut, a bedroom\'s supply air is pushed out through the walls', before < 1e-9 && Math.abs(pushed(sim) / bed.Q - 1) < 1e-6, `${(pushed(sim) / CFM).toFixed(0)} CFM with no way back to the return`);
  // too little air for the coil: the output is held to what the air can carry
  for (const d of scene.ducts) d.damper = 12;
  S.rasterize(scene, sim);
  const s2 = sim.ductNet.systems[0], u2 = sim.units[0];
  check('with the dampers nearly shut, the coil is held to what the air can carry', s2.Q < 0.3 * sys.Q && Math.abs(u2.capH - AIR.rhoCp * s2.Q * D.MAX_RISE) < 1e-9 && u2.capH < 5275, `${(s2.Q / CFM).toFixed(0)} CFM, at most ${u2.capH.toFixed(0)} W`);
}

console.log('35. air leaks through the shell, and heat through the floor');
{
  // a room held at 20 C by a heater, 0 C outdoors, still air, nothing through the ceiling
  const mk = (over) => {
    const sc = S.newScene('plan');
    sc.env = Object.assign(sc.env, { tout: 0, tinit: 20, wind: 0, mass: 'none', ceiling: 'none', rhOut: 50, rhIn: 50 }, over);
    S.addRoom(sc, 3, 2, 9, 6, 'stud2x4', 0.2);
    S.addDevice(sc, 'heater', 6, 4, 0, { power: 4000, tstat: true, setpoint: 20 });
    return S.normalize(sc);
  };
  const settle = (over) => {
    const sc = mk(over), sim = S.createSim(sc);
    let Dt = 5; while (sim.time < 24 * 3600) Dt = S.fastForward(sim, Dt, sc);
    return { sc, sim, out: sim.units[0].out, st: S.roomStats(sc, sim, 0) };
  };
  // the handbook numbers: 10 air changes at 50 Pa in a 160 m3 house is 333 cm2 of leaks, and on a night 17 K colder
  // outdoors with a light wind those pass 16.8 L/s, 0.38 air changes an hour
  const ela = S.leakArea(10, 160), q = S.leakFlow(ela, 17, 0.67);
  check('the size of the leaks and the air they pass follow the blower-door number and the weather', Math.abs(ela - 333) < 2 && Math.abs(q * 1000 - 16.8) < 0.2 && S.leakFlow(ela, 0, 0) === 0 && S.leakFlow(ela, 17, 5) > 1.5 * q,
    `${ela.toFixed(0)} cm2, ${(q * 1000).toFixed(1)} L/s = ${(q * 3600 / 160).toFixed(2)} air changes an hour; ${(S.leakFlow(ela, 17, 5) * 1000).toFixed(1)} L/s in an 11 mph wind`);
  const base = settle({});
  check('a layout that asks for neither has neither', base.sim.leakQ === 0 && base.sim.ventCells.length === 0 && base.sim.botCells.length === 0 && base.st.leakLoss === 0 && base.st.floorLoss === 0 && S.normalize({ walls: [] }).env.leak === 'none' && S.normalize({ walls: [] }).env.floor === 'none');
  const vol = base.st.volume, area = base.st.area;
  const leaky = settle({ leak: 'leaky' }), Q = S.leakFlow(S.leakArea(12, vol), 20, 0), hand = Q * AIR.rhoCp * 20;
  check('a leaky room needs the heat its leaks carry off, on top of what its walls lose', Math.abs((leaky.out - base.out) / hand - 1) < 0.06 && Math.abs(leaky.st.leakLoss / -hand - 1) < 0.06 && Math.abs(leaky.st.leakFlow / Q - 1) < 0.01,
    `${(leaky.out - base.out).toFixed(0)} W more than the tight room's ${base.out.toFixed(0)} W; by hand ${hand.toFixed(0)} W for ${(Q * 1000).toFixed(1)} L/s, ${(Q * 3600 / vol).toFixed(2)} air changes an hour`);
  // the leaks are along the outside walls, and a room's air is traded for outdoor air at their rate
  {
    const sc = mk({ leak: 'leaky' }), sim = S.createSim(sc), cells = sim.rooms[0], nx = sim.nx;
    const W = () => { let w = 0; for (const c of cells) w += sim.hum[c]; return w / cells.length; };
    const w0 = W(), wo = sim.humOut, rate = sim.leakQ / vol;
    const inner = Array.from(sim.ventCells).every((c) => sim.solid[c - 1] || sim.solid[c + 1] || sim.solid[c - nx] || sim.solid[c + nx]);
    check('the leaks sit in the cells along the outside walls', inner && sim.ventCells.length > 100 && sim.ventCells.length < cells.length / 4, `${sim.ventCells.length} of ${cells.length} room cells`);
    for (let k = 0; k < 600 / DT; k++) { S.control(sim, DT); sim.step(DT); }
    const exp1 = wo + (w0 - wo) * Math.exp(-rate * sim.time);
    check('the room dries toward the outdoor air at the rate of the leaks', Math.abs((W() - wo) / (exp1 - wo) - 1) < 0.02, `${(W() * 1000).toFixed(2)} g/kg after ten minutes, ${(exp1 * 1000).toFixed(2)} by hand; outdoors ${(wo * 1000).toFixed(2)}`);
    let Dt = 5; while (sim.time < 6 * 3600) Dt = S.fastForward(sim, Dt, sc);
    const exp2 = wo + (w0 - wo) * Math.exp(-rate * sim.time);
    // (its long steps lag the true curve a little: what has left the air by now is compared, not the little that is still to go)
    check('fast-forward dries it at the same rate', Math.abs((w0 - W()) / (w0 - exp2) - 1) < 0.02, `${(W() * 1000).toFixed(2)} g/kg after six hours, ${(exp2 * 1000).toFixed(2)} by hand`);
  }
  // someone in the room: the CO2 they breathe out builds up until the leaks carry it off as fast
  {
    const sc = mk({ leak: 'leaky' }); S.addDevice(sc, 'person', 7.5, 4.6, 0);
    const sc2 = S.normalize(sc), sim = S.createSim(sc2);
    let Dt = 5; while (sim.time < 24 * 3600) Dt = S.fastForward(sim, Dt, sc2);
    const st = S.roomStats(sc2, sim, 0), rise = 5.2 / sim.leakQ;
    check('CO2 from a person settles where the leaks carry it off as fast as it is made', Math.abs((st.co2 - 420) / rise - 1) < 0.05, `${st.co2.toFixed(0)} ppm in the room; by hand ${(420 + rise).toFixed(0)} ppm`);
  }
  // floors
  const U = (k) => S.floorU(S.FLOORS[k]);
  const crawl = settle({ floor: 'crawl' }), crawl19 = settle({ floor: 'crawl19' }), bsmt = settle({ floor: 'basement' });
  check('a bare floor over a crawl space loses what its area and insulation value give', Math.abs((crawl.out - base.out) / (U('crawl') * area * 20) - 1) < 0.04 && Math.abs(crawl.st.floorLoss / -(U('crawl') * area * 20) - 1) < 0.04,
    `${(crawl.out - base.out).toFixed(0)} W more; by hand ${(U('crawl') * area * 20).toFixed(0)} W for ${area.toFixed(1)} m2 at ${U('crawl').toFixed(2)} W/m2.K`);
  check('insulated to R-19 it loses a fifth of that, and over a basement less than over a crawl space', Math.abs((crawl19.out - base.out) / (U('crawl19') * area * 20) - 1) < 0.04 && crawl19.out - base.out < 0.25 * (crawl.out - base.out) && bsmt.out < crawl.out && Math.abs((bsmt.out - base.out) / (U('basement') * area * 20) - 1) < 0.04,
    `R-19: ${(crawl19.out - base.out).toFixed(0)} W; basement: ${(bsmt.out - base.out).toFixed(0)} W`);
  const slab = settle({ floor: 'slab' }), slabIns = settle({ floor: 'slabIns' }), perim = 2 * (6 + 4);
  const strip = slab.sim.botCells.length * slab.sim.dx ** 2;
  check('a slab loses its heat around the edge: so much per foot of outside wall, from the floor along those walls', Math.abs((slab.out - base.out) / (1.26 * perim * 20) - 1) < 0.1 && strip < 0.75 * area && strip > 0.5 * perim * S.FLOOR_STRIP && slabIns.out - base.out < 0.72 * (slab.out - base.out),
    `${(slab.out - base.out).toFixed(0)} W more for ${perim} m of outside wall (by hand ${(1.26 * perim * 20).toFixed(0)} W), taken from ${strip.toFixed(1)} of ${area.toFixed(1)} m2 of floor; with edge insulation ${(slabIns.out - base.out).toFixed(0)} W`);
  const both = settle({ leak: 'leaky', floor: 'basement' });
  // (half of the air that leaks in comes up through the floor, at the basement's temperature, which is halfway to indoors: so the leaks carry off a quarter less)
  const viaFloor = 1 - S.FLOORS.basement.air * (1 - S.FLOORS.basement.share);
  check('leaks and a floor together add up, the air through the floor arriving warmer', Math.abs((both.out - base.out) / (hand * viaFloor + U('basement') * area * 20) - 1) < 0.05, `${(both.out - base.out).toFixed(0)} W more; by hand ${(hand * viaFloor + U('basement') * area * 20).toFixed(0)} W (${(hand * viaFloor).toFixed(0)} W by the leaks, ${(hand).toFixed(0)} W if all their air came in at the outdoor temperature)`);
}

console.log('37. what is in a room holds its air steady: heat, and water vapour');
{
  const mk = (over) => {
    const sc = S.newScene();
    S.addWall(sc, 2, 2, 8, 2); S.addWall(sc, 8, 2, 8, 6); S.addWall(sc, 8, 6, 2, 6); S.addWall(sc, 2, 6, 2, 2);
    sc.env = Object.assign(sc.env, { tout: 20, tinit: 20, wind: 0, mass: 'medium', ceiling: 'none', rhOut: 50, rhIn: 50 }, over);
    return sc;
  };
  const mean = (sim, a) => { const cells = sim.rooms[0]; let s = 0; for (const c of cells) s += a[c]; return s / cells.length; };
  // sizes
  const size = (cls) => {
    const scn = mk({ mass: cls }), sim = S.createSim(scn), cells = sim.rooms[0], vol = sim.dx * sim.dx * sim.depth, A = cells.length * sim.dx * sim.dx;
    let g = 0, cap = 0, sg = 0, sc = 0;
    for (const c of cells) { g += sim.massH[c] * vol; cap += sim.massC[c] * vol; sg += sim.soakH[c] * AIR.rho * vol; sc += sim.soakC[c] * vol; }
    // by hand, from the room as drawn: its floor twice over (the floor, and the furnishings on it), its ceiling, and its walls all the way round
    const box = S.roomStats(scn, sim, 0).box, lx = box[2] - box[0], ly = box[3] - box[1], hand = S.STORE_AREA.floor + S.STORE_AREA.ceiling + 2 * (lx + ly) * sim.depth / (lx * ly);
    return { g: g / A, cap: cap / A, sg: sg / A, sc: sc / A, any: sim.hasMass || sim.hasSoak, hand, lx, ly, said: sim.roomSurface[0] };
  };
  const med = size('medium'), none = size('none');
  check('a room shows its air its own floor, ceiling and walls as drawn, and a floor\'s worth of furnishings, each through a still-air film',
    Math.abs(med.g / (med.hand * FILM_STILL) - 1) < 1e-5 && Math.abs(med.said / med.hand - 1) < 1e-9 && Math.abs(med.cap / 165e3 - 1) < 1e-5 && !none.any && none.g === 0,
    `${med.g.toFixed(2)} W/K for every m2 of floor (${med.said.toFixed(2)} m2 of surface: a ${med.lx.toFixed(1)} by ${med.ly.toFixed(1)} m room has ${(med.hand - 3).toFixed(2)} m2 of wall for every m2 of floor), holding ${(med.cap / 1000).toFixed(0)} kJ/K; a bare room has none`);
  check('and those things hold water vapour: 6 g for every m2 of floor and 1 %RH', Math.abs(med.sc / 0.6 - 1) < 1e-5 && Math.abs(med.sg / 1e-3 - 1) < 1e-5 && none.sc === 0, `${(med.sc * 10).toFixed(2)} g per m2 and %RH, traded at ${(med.sg * 1000).toFixed(2)} g of air a second per m2`);
  // the heating stops: the air sags by what the heater gave, over what ties the air to the room's contents
  {
    const sc = mk({ tout: 15, tinit: 20 }); S.addDevice(sc, 'heater', 5, 4, 0, { power: 1000, tstat: false });
    const sim = S.createSim(sc), A = sim.rooms[0].length * sim.dx * sim.dx, G = sim.roomSurface[0] * FILM_STILL * A;
    let Dt = 5; while (sim.time < 3600) Dt = S.fastForward(sim, Math.min(Dt, 60), sc);
    const ta0 = mean(sim, sim.T), tm0 = mean(sim, sim.Tm);
    sc.devices[sc.devices.length - 1].on = false; S.rasterize(sc, sim);
    const t0 = sim.time; while (sim.time < t0 + 600) Dt = S.fastForward(sim, Math.min(Dt, 10), sc);
    const ta1 = mean(sim, sim.T), tm1 = mean(sim, sim.Tm), tau = AIR.rhoCp * sim.depth / (sim.roomSurface[0] * FILM_STILL), hand = 1000 / G * (1 - Math.exp(-600 / tau));
    check('when a 1000 W heater stops, the air sags by 1000 W over what ties it to the room, and no further', Math.abs((ta0 - ta1) / hand - 1) < 0.08 && Math.abs(tm0 - tm1) < 0.05 && ta0 - tm0 > 0.5 * hand,
      `the air fell ${(ta0 - ta1).toFixed(2)} K in ten minutes; by hand ${hand.toFixed(2)} K (1000 W over ${G.toFixed(0)} W/K). What is in the room moved ${(tm0 - tm1).toFixed(3)} K`);
  }
  // vapour: damp air in a sealed room with dry contents
  const damp = (hours, fast) => {
    const sc = mk({ rhIn: 80 }), sim = S.createSim(sc), cells = sim.rooms[0];
    for (const c of cells) sim.soak[c] = 0.4;
    const sum = () => { const w = sim.totalWater(); return w.vapour + w.surface + w.held; }, w0 = sum();
    const phi = () => { let s = 0; for (const c of cells) s += sim.hum[c] / psy.wSat(sim.T[c]); return s / cells.length; };
    if (fast) { let Dt = 5; while (sim.time < hours * 3600) Dt = S.fastForward(sim, Math.min(Dt, hours < 2 ? 30 : 600, hours * 3600 - sim.time), sc); }
    else for (let k = 0; k < hours * 3600 / DT; k++) sim.step(DT);
    const vol = cells.length * sim.dx * sim.dx * sim.depth, A = cells.length * sim.dx * sim.dx;
    return { air: phi(), store: mean(sim, sim.soak), drift: sum() - w0, held: sim.totalWater().held, airCap: AIR.rho * vol * psy.wSat(20), storeCap: 0.6 * A, depth: sim.depth, t: sim.time };
  };
  const plain = damp(0.05, false), day2 = damp(48, true);
  const end = (day2.airCap * 0.8 + day2.storeCap * 0.4) / (day2.airCap + day2.storeCap);
  check('damp air and dry furnishings in a sealed room: no water is made or lost', Math.abs(plain.drift) < 1e-6 && Math.abs(day2.drift) < 1e-5 && plain.air < 0.8 && plain.store > 0.4,
    `${(plain.drift * 1e6).toFixed(2)} mg off after three minutes of plain steps, ${(day2.drift * 1e6).toFixed(2)} mg after two days of fast-forward, of ${(day2.held).toFixed(2)} kg held`);
  check('they settle at the humidity their two shares of the water give', Math.abs(day2.store - end) < 0.003 && Math.abs(day2.air - end) < 0.012,
    `furnishings ${(100 * day2.store).toFixed(2)} %, air ${(100 * day2.air).toFixed(2)} %; by hand ${(100 * end).toFixed(2)} % (the air holds ${(day2.airCap * 1000).toFixed(0)} g for each unit of humidity, the furnishings ${(day2.storeCap * 1000).toFixed(0)} g)`);
  // how fast: the gap between the two closes at the sum of their two rates
  {
    const rate = 1e-3 / (AIR.rho * plain.depth) + 1e-3 * psy.wSat(20) / 0.6, tau = 1 / rate, r = damp(tau / 3600, true);
    const gap = (r.air - r.store) / 0.4, hand = Math.exp(-r.t / tau);
    check('and close their gap at the rate the surfaces pass vapour', Math.abs(gap / hand - 1) < 0.06, `after ${(r.t / 60).toFixed(0)} minutes ${(100 * gap).toFixed(1)} % of the gap is left; by hand ${(100 * hand).toFixed(1)} %`);
  }
}

console.log('39. damp ground under the floor wets the air that leaks in');
{
  const mk = (over) => {
    const sc = S.newScene();
    S.addWall(sc, 2, 2, 8, 2); S.addWall(sc, 8, 2, 8, 6); S.addWall(sc, 8, 6, 2, 6); S.addWall(sc, 2, 6, 2, 2);
    sc.env = Object.assign(sc.env, { tout: 0, tinit: 20, wind: 0, mass: 'none', ceiling: 'none', rhOut: 50, rhIn: 30, leak: 'leaky', floor: 'crawl' }, over);
    S.addDevice(sc, 'heater', 5, 4, 0, { power: 3000, tstat: true, setpoint: 20 });
    return S.normalize(sc);
  };
  const settle = (over) => {
    const sc = mk(over), sim = S.createSim(sc), cells = sim.rooms[0];
    let Dt = 5; while (sim.time < 14 * 3600) Dt = S.fastForward(sim, Dt, sc);
    let w = 0; for (const c of cells) w += sim.hum[c];
    return { w: w / cells.length, sim, st: S.roomStats(sc, sim, 0) };
  };
  const wOut = psy.wFromRh(0, 0.5), wGround = psy.wSat(10), hand = wOut + 0.5 * (wGround - wOut);
  const dry = settle({}), damp = settle({ ground: 'damp', tground: 10 }), slab = settle({ ground: 'damp', tground: 10, floor: 'slab' });
  check('over dry ground a leaky room ends up as dry as the outdoor air', Math.abs(dry.w / wOut - 1) < 0.02 && dry.sim.leakGround === null, `${(dry.w * 1000).toFixed(2)} g/kg in the room, ${(wOut * 1000).toFixed(2)} outdoors`);
  check('over damp earth half of the air that leaks in arrives holding what air at the temperature of the ground can', Math.abs(damp.w / hand - 1) < 0.02,
    `${(damp.w * 1000).toFixed(2)} g/kg in the room; by hand ${(hand * 1000).toFixed(2)} (outdoors ${(wOut * 1000).toFixed(2)}, air at the 10 C ground ${(wGround * 1000).toFixed(2)})`);
  check('only the moisture changes: the leaks carry off the same heat', Math.abs(damp.st.leakLoss / dry.st.leakLoss - 1) < 0.01 && Math.abs(damp.st.leakFlow / dry.st.leakFlow - 1) < 0.01, `${(-dry.st.leakLoss).toFixed(0)} W over dry ground, ${(-damp.st.leakLoss).toFixed(0)} W over damp`);
  check('a slab has no air coming up through it', Math.abs(slab.w / wOut - 1) < 0.02 && slab.sim.leakGround === null, `${(slab.w * 1000).toFixed(2)} g/kg`);
  // a humid summer day: the cool ground takes water out of the air that comes by way of it
  const wSummer = psy.wFromRh(28, 0.8), viaGround = S.leakHumidity(wSummer, { share: 0.5, t: 10 });
  check('in humid summer weather the cool ground dries that air instead', Math.abs(viaGround - (wSummer + wGround) / 2) < 1e-12 && viaGround < wSummer, `${(wSummer * 1000).toFixed(1)} g/kg outdoors, ${(viaGround * 1000).toFixed(1)} coming in`);
}

console.log('40. an opening with no door in it');
{
  // two rooms side by side with a way through the wall between them
  const mk = (kind, open, over) => {
    const sc = S.newScene();
    S.addWall(sc, 2, 2, 10, 2); S.addWall(sc, 10, 2, 10, 6); S.addWall(sc, 10, 6, 2, 6); S.addWall(sc, 2, 6, 2, 2);
    const mid = S.addWall(sc, 6, 2, 6, 6);
    const o = S.addOpening(sc, mid, 2, 1.0, kind, open); Object.assign(o, over);
    sc.env = Object.assign(sc.env, { tout: 20, tinit: 20, wind: 0, mass: 'none', ceiling: 'none' });
    return { sc: S.normalize(sc), o };
  };
  const gap = mk('gap', false), door = mk('door', true), shut = mk('door', false);
  const a = S.createSim(gap.sc), b = S.createSim(door.sc), c = S.createSim(shut.sc);
  let same = true, differs = false;
  for (let k = 0; k < a.n; k++) { if (a.solid[k] !== b.solid[k]) same = false; if (a.solid[k] !== c.solid[k]) differs = true; }
  check('it is always open, whatever it is told', gap.o.open === true && gap.sc.openings[0].open === true && S.normalize(Object.assign({}, gap.sc, { openings: [Object.assign({}, gap.sc.openings[0], { open: false })] })).openings[0].open === true);
  check('to the air it is an open door: the same cells are free, where a shut door has wall', same && differs);
  const d = 2.44, sg = S.openingSpan('gap', d), sd = S.openingSpan('door', d), hatch = S.openingSpan({ kind: 'gap', z0: 0.9, z1: 1.5 }, d);
  check('it has a door\'s size until its heights are set: then it is a pass-through', sg[0] === sd[0] && sg[1] === sd[1] && S.openingDefault(gap.sc, 'gap') === S.openingDefault(gap.sc, 'door') && hatch[0] === 0.9 && hatch[1] === 1.5 && S.OPENING_LABEL.gap === 'Opening',
    `floor to ${sg[1].toFixed(2)} m; set to 0.9 to 1.5 m it runs ${hatch[0]} to ${hatch[1]} m`);
}

console.log('41. fans against a closed building: what a fan moves is what the building lets through');
{
  // two rooms side by side with a fan set through the wall between them; or one room with a fan in its outside wall
  const mk = (how, env) => {
    const sc = S.newScene();
    S.addWall(sc, 2, 2, 10, 2); S.addWall(sc, 10, 2, 10, 6); S.addWall(sc, 10, 6, 2, 6); S.addWall(sc, 2, 6, 2, 2);
    const one = how === 'window' || how === 'bath';
    const mid = one ? null : S.addWall(sc, 6, 2, 6, 6);
    if (how === 'way back') S.addOpening(sc, mid, 3.2, 1.0, 'gap');
    sc.env = Object.assign(sc.env, { tout: 20, tinit: 20, wind: 0, mass: 'none', ceiling: 'none' }, env);
    if (how === 'bath') S.addDevice(sc, 'bathfan', 6, 4, 0);
    else { const kind = how === 'window' ? 'windowfan' : 'wallfan', at = how === 'window' ? S.mountAt(sc, kind, 2, 4, () => true) : S.mountAt(sc, kind, 6, 3, () => true); S.addDevice(sc, kind, at.x, at.y, how === 'window' ? 0 : at.angle, { thru: 0.2 }); }
    const n = S.normalize(sc), sim = S.createSim(n), d = n.devices[n.devices.length - 1];
    for (let k = 0; k < 1200; k++) { S.control(sim, DT); sim.step(DT); }
    const hole = S.throughOpenings(n)[0], f = hole ? S.openingFlow(n, sim, hole) : null, vol = sim.dx * sim.dx * sim.depth;
    let made = 0, cracks = 0; for (let c = 0; c < sim.n; c++) { made += Math.abs(sim.leak[c]) * vol; cracks += sim.crk[c] * vol; }
    const temps = sim.rooms.slice(0, 2).map((cells) => { let t = 0; for (const c of cells) t += sim.T[c]; return t / cells.length; });
    return { sim, n, d, share: sim.flowFac.has(d.id) ? sim.flowFac.get(d.id) : 1, net: f ? Math.abs(f.fwd - f.back) : 0, made, cracks, temps, p: S.pressureAt(sim, sim.rooms[0][0]), at4: sim.leakEla * 1e-4 * Math.sqrt(8 / AIR.rho) };
  };
  // by hand: the fan's flow falls in a straight line with the pressure against it; the cracks pass (pressure / 4 Pa)^0.65 of their flow at 4 Pa
  const byHand = (free, most, at4) => { let lo = 0, hi = most; for (let k = 0; k < 80; k++) { const p = (lo + hi) / 2; if (free * (1 - p / most) > at4 * Math.pow(p / 4, 0.65)) lo = p; else hi = p; } const p = (lo + hi) / 2; return { p, q: free * (1 - p / most) }; };
  const shut = mk('shut', { tout: 0 }), back = mk('way back', { tout: 0 });
  check('between two shut airtight rooms a fan moves nothing, and no air is made up to feed it', shut.sim.starved.has(shut.d.id) && shut.share === 0 && shut.net < 1e-4 && shut.made < 1e-9,
    `${(shut.net * 1000).toFixed(2)} L/s through it; ${(shut.made * 1000).toExponential(1)} L/s made up`);
  check('and the two rooms keep their air: no outdoor cold appears in them', Math.abs(shut.temps[0] - shut.temps[1]) < 0.2 && shut.temps[0] > 19, `rooms at ${shut.temps.map((t) => t.toFixed(2)).join(' and ')} C after a minute, outdoors 0 C`);
  let ret = 0;
  { const f = S.openingFlow(back.n, back.sim, back.n.openings[0]); ret = Math.abs(f.fwd - f.back); }
  check('with an opening in the same wall it moves just its set air, and the same comes back through the opening', !back.sim.starved.has(back.d.id) && Math.abs(back.net / 0.2 - 1) < 0.01 && Math.abs(ret / 0.2 - 1) < 0.02 && back.made < 1e-9,
    `${(back.net * 1000).toFixed(1)} L/s through the fan set to 200, ${(ret * 1000).toFixed(1)} L/s back through the opening`);
  // a fan in the outside wall of one shut room
  const tight = mk('window', {}), leaky = mk('window', { leak: 'leaky' }), most = S.PMAX.windowfan, hand = byHand(0.2, most, leaky.at4);
  check('in an airtight room a window fan moves nothing: the room sits at the most pressure the fan can make', tight.share === 0 && tight.net < 1e-4 && Math.abs(tight.p - most) < 1e-3 && tight.made < 1e-9,
    `${(tight.net * 1000).toFixed(2)} L/s; the room ${tight.p.toFixed(1)} Pa above outdoors (the fan gives up at ${most} Pa)`);
  check('in a leaky room it moves what its own limit and the cracks agree on, and the room is pressurised by that much', Math.abs(leaky.share * 0.2 / hand.q - 1) < 0.01 && Math.abs(leaky.net / hand.q - 1) < 0.02 && Math.abs(leaky.p / hand.p - 1) < 0.01 && hand.q < 0.2 && hand.q > 0.02,
    `${(leaky.net * 1000).toFixed(1)} L/s of its 200, the room ${leaky.p.toFixed(1)} Pa above outdoors; by hand ${(hand.q * 1000).toFixed(1)} L/s at ${hand.p.toFixed(1)} Pa`);
  check('the same air leaves through the cracks along the outside walls, and none is made up', Math.abs(-leaky.cracks / hand.q - 1) < 0.01 && leaky.made < 1e-6 && Math.abs(leaky.sim.mechLeak / hand.q - 1) < 0.01,
    `${(-leaky.cracks * 1000).toFixed(1)} L/s pushed out through the cracks; ${(leaky.made * 1000).toExponential(1)} L/s made up`);
  // a bath fan takes air out: the room runs below the outdoors, and the outdoor air it draws in through the cracks adds to the wind's and the warmth's by squares
  const bath = mk('bath', { leak: 'leaky', tout: 0 }), q0 = -bath.d.flow, hb = byHand(q0, S.PMAX.bathfan, bath.at4);
  const cells = bath.sim.indoorCells; let tin = 0; for (const c of cells) tin += bath.sim.T[c]; tin /= cells.length;
  const natural = S.leakFlow(bath.sim.leakEla, tin - bath.sim.tout, 0), both = Math.sqrt(natural * natural + hb.q * hb.q);
  check('a bath fan in a leaky room: nearly all of its air, the room a little below outdoors', Math.abs(bath.share * q0 / hb.q - 1) < 0.01 && bath.share > 0.9 && bath.p < 0 && Math.abs(bath.p / -hb.p - 1) < 0.01 && Math.abs(bath.cracks / hb.q - 1) < 0.01,
    `${(bath.share * q0 * 2118.88).toFixed(0)} of its ${(q0 * 2118.88).toFixed(0)} CFM, the room ${(-bath.p).toFixed(2)} Pa below outdoors; by hand ${(hb.q * 2118.88).toFixed(0)} CFM at ${hb.p.toFixed(2)} Pa`);
  check('the air its fan draws in and the air the weather trades do not simply add: together, the root of the sum of their squares', Math.abs((bath.sim.leakQ + hb.q) / both - 1) < 0.01,
    `${(natural * 1000).toFixed(1)} L/s by the weather alone, ${(hb.q * 1000).toFixed(1)} L/s by the fan, ${((bath.sim.leakQ + hb.q) * 1000).toFixed(1)} L/s together; by hand ${(both * 1000).toFixed(1)}`);
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

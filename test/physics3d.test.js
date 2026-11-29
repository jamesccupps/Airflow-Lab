// Headless checks of the 3D air: node test/physics3d.test.js   (the flat model's checks are in physics.test.js)
'use strict';
const path = require('path');
const { Sim, AIR, BC_CLOSED, BC_OPEN, BC_INFLOW, FILM_STILL, psy, kSnow, L_FUS } = require(path.join(__dirname, '..', 'js', 'sim.js'));
const S = require(path.join(__dirname, '..', 'js', 'scene.js'));
const DT = S.SIM_DT;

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

console.log('26. air in three dimensions: a heater in a sealed, insulated box');
const { Sim3 } = require(path.join(__dirname, '..', 'js', 'sim3.js'));
const S3 = require(path.join(__dirname, '..', 'js', 'scene3.js'));
const closedBox3 = (nx, ny, nz, h) => { const s3 = new Sim3(nx, ny, nz, h); s3.bc = { xm: BC_CLOSED, xp: BC_CLOSED, ym: BC_CLOSED, yp: BC_CLOSED, uxm: 0, uxp: 0, vym: 0, vyp: 0 }; s3.clearFaces(); s3.roomOf.fill(0); return s3; };
{
  const s3 = closedBox3(20, 16, 12, 0.2);
  s3.T.fill(20); s3.tout = 20;
  const cells = [];
  for (let k = 0; k < 2; k++) for (let j = 6; j < 9; j++) for (let i = 3; i < 5; i++) cells.push(i + s3.nx * j + s3.sz * k);
  for (const c of cells) s3.heat[c] = 1000 / (cells.length * 0.008);
  s3.rebuild();
  const e0 = s3.totalEnergy();
  let worst = 0;
  for (let k = 0; k < 600; k++) { s3.step(0.1); if (k % 50 === 49) worst = Math.max(worst, s3.maxDivergenceError()); }
  const ratio = (s3.totalEnergy() - e0) / (1000 * s3.time), lay = s3.layerTemps();
  check('energy in = energy stored', Math.abs(ratio - 1) < 1e-6, `ratio ${ratio.toFixed(8)} after ${s3.time.toFixed(0)} s`);
  check('flow stays divergence-free', worst < 4e-4, `worst ${worst.toExponential(2)} 1/s`);
  check('the plume rises and the warm air collects under the ceiling', s3.stats.maxSpeed > 0.2 && lay[11] > lay[0] + 2 && lay.every((t, k) => k === 0 || t > lay[k - 1] - 0.15), `floor ${lay[0].toFixed(2)} C, ceiling ${lay[11].toFixed(2)} C, fastest air ${s3.stats.maxSpeed.toFixed(2)} m/s`);
  // warm air lying over cool air has no reason to move
  const still = closedBox3(16, 12, 12, 0.2);
  for (let c = 0; c < still.n; c++) still.T[c] = 18 + 0.5 * ((c / still.sz) | 0);
  still.rebuild();
  for (let k = 0; k < 300; k++) still.step(0.1);
  const l2 = still.layerTemps();
  check('warm air over cool air stays at rest', still.stats.maxSpeed < 1e-3 && Math.abs(l2[0] - 18) < 1e-3 && Math.abs(l2[11] - 23.5) < 1e-3, `fastest air ${still.stats.maxSpeed.toExponential(1)} m/s after 30 s`);
}

console.log('27. walls in three dimensions: faces that stop air and pass heat');
{
  // a wall across a box with the air held at 20 C on one side and 0 C on the other
  const s3 = closedBox3(10, 6, 6, 0.2);
  s3.gravity = false;
  const R = 2.8, list = [], g = 0.04 / (R / 2 + 1 / FILM_STILL);
  for (let k = 0; k < 6; k++) for (let j = 0; j < 6; j++) { s3.fu[5 + 11 * (j + 6 * k)] = 0; list.push({ a: 4 + 10 * j + s3.sz * k, b: 5 + 10 * j + s3.sz * k, ga: g, gb: g, c: 3.6e4 * 0.04 }); }
  const hold = () => { for (let c = 0; c < s3.n; c++) s3.T[c] = c % 10 < 5 ? 20 : 0; };
  hold(); s3.setWalls(list); s3.rebuild();
  for (let k = 0; k < 30000; k++) { s3.heatStep(2); hold(); }
  let q = 0;
  for (let m = 0; m < s3.wallN; m++) q += s3.wallGa[m] * (20 - s3.wallT[m]);
  const want = 36 * 0.04 * 20 / (R + 2 / FILM_STILL);
  check('steady heat flow through a wall = area x temperature difference / (R + two air films)', Math.abs(q / want - 1) < 1e-4, `${q.toFixed(3)} W, expected ${want.toFixed(3)} W`);

  // a slanted wall between two rooms, drawn as steps: nothing gets through, and its area is the true one
  const sc = S.newScene('plan');
  sc.env = Object.assign(sc.env, { tout: 20, tinit: 20, wind: 0, mass: 'none', ceiling: 'none' });
  S.addRoom(sc, 2, 2, 10, 6, 'insulated', 0.2);
  S.addWall(sc, 4, 2, 8, 6, 'insulated', 0.2);
  S.addDevice(sc, 'smoke', 3.2, 4.8, 0, { smoke: 0.3, power: 400 });
  S.addDevice(sc, 'fan', 3.4, 3.6, 45, { speed: 2 });
  const scene = S.normalize(sc), sim2 = S.createSim(scene), air = S3.create3(scene, sim2);
  for (let k = 0; k < 400; k++) air.step(S3.DT3);
  const left = air.cellAt(3, 5, 1), right = air.cellAt(9, 3, 1);
  let sl = 0, sr = 0;
  for (let c = 0; c < air.n; c++) { if (air.roomOf[c] === air.roomOf[left]) sl += air.smoke[c]; else if (air.roomOf[c] === air.roomOf[right]) sr += air.smoke[c]; }
  check('a slanted wall is airtight', air.rooms.filter((r) => r.length).length === 2 && air.roomOf[left] !== air.roomOf[right] && sl > 1 && sr === 0, `smoke on the fan's side ${(sl * 0.008).toFixed(2)} g, on the other side ${sr}`);
  let areaG = 0;
  for (let m = 0; m < air.wallN; m++) if (air.roomOf[air.wallA[m]] >= 0 && air.roomOf[air.wallB[m]] >= 0) areaG += air.wallGa[m];
  const trueArea = Math.hypot(4, 4) * air.nz * air.h, wantG = trueArea / (2.8 / 2 + 1 / FILM_STILL);
  check('and passes heat as its true area, not its stepped one', Math.abs(areaG / wantG - 1) < 0.06, `${(areaG * (2.8 / 2 + 1 / FILM_STILL)).toFixed(1)} m2 counted, ${trueArea.toFixed(1)} m2 true`);
}

console.log('28. an open doorway between a warm room and a cool room');
{
  const sc = S.newScene('plan');
  sc.env = Object.assign(sc.env, { tout: 20, tinit: 20, wind: 0, mass: 'none', ceiling: 'none' });
  S.addRoom(sc, 2, 2, 10, 6, 'insulated', 0.2);
  const part = S.addWall(sc, 6, 2, 6, 6, 'insulated', 0.2);
  S.addOpening(sc, part, 2.0, 1.0, 'door', true);
  const scene = S.normalize(sc), sim2 = S.createSim(scene), air = S3.create3(scene, sim2), { nx, ny, nz, h } = air;
  for (let c = 0; c < air.n; c++) if (air.roomOf[c] >= 0) air.T[c] = (c % nx + 0.5) * h < 6 ? 25 : 15;
  const i = Math.round(6 / h), faces = [];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) { const f = i + (nx + 1) * (j + ny * k); if (air.fu[f] === 1 && (j + 0.5) * h > 2 && (j + 0.5) * h < 6) faces.push([f, k]); }
  const layers = [...new Set(faces.map((x) => x[1]))].length, W = faces.length / layers * h, H = layers * h;
  for (let k = 0; k < 150; k++) air.step(S3.DT3);
  let out = 0, back = 0;
  const prof = new Array(layers).fill(0);
  for (const [f, k] of faces) { const q = air.u[f] * h * h; if (q > 0) out += q; else back -= q; prof[k] += air.u[f]; }
  // the textbook flow each way (Brown and Solvason): Cd / 3 x W x H^1.5 x sqrt(g dT / T); measured Cd runs from about 0.4 to 0.8
  const cd = out / (W * Math.pow(H, 1.5) * Math.sqrt(9.81 * 10 / 293.15) / 3);
  check('a 1 m by 2 m door opens', Math.abs(W - 1) < 1e-6 && Math.abs(H - 2) < 1e-6, `${W.toFixed(1)} m wide, ${H.toFixed(1)} m high on the grid`);
  check('warm air leaves at the top, cool air returns at the bottom, in equal amounts', prof[layers - 1] > 0.3 && prof[0] < -0.3 && prof.every((v, k) => k === 0 || v > prof[k - 1]) && Math.abs(out - back) < 1e-3, `${out.toFixed(3)} m3/s each way; top of the door ${(prof[layers - 1] / (faces.length / layers)).toFixed(2)} m/s, bottom ${(prof[0] / (faces.length / layers)).toFixed(2)} m/s`);
  check('the flow matches the textbook doorway formula', cd > 0.45 && cd < 0.8, `discharge coefficient ${cd.toFixed(2)} (measured doorways give 0.4 to 0.8)`);
}

console.log('29. a house in three dimensions');
{
  const scene = S.normalize(S.EXAMPLES.find((e) => e.id === 'ducted').build());
  const sim2 = S.createSim(scene), air = S3.create3(scene, sim2), sys = air.ductNet.systems[0], flat = sim2.ductNet.systems[0];
  const vol = air.h ** 3;
  let net = 0;
  for (let c = 0; c < air.n; c++) net += air.src[c] * vol;
  const rooms3 = air.rooms.slice(0, air.atticBase);        // (the attic, which is part of this air, is numbered after the rooms)
  const flatArea = sim2.rooms.map((r) => r.length * sim2.dx * sim2.dx), airArea = rooms3.map((r) => r.length / air.nzR * air.h * air.h);
  check('the same rooms and the same duct flows as the flat model', rooms3.length === sim2.rooms.length && airArea.every((a, r) => a > flatArea[r] && a < 1.3 * flatArea[r]) && Math.abs(sys.Q / flat.Q - 1) < 1e-9 && Math.abs(net) < 1e-6,
    `${air.nx} x ${air.ny} x ${air.nz} cells; rooms ${airArea.map((a) => a.toFixed(1)).join(', ')} m2 (flat: ${flatArea.map((a) => a.toFixed(1)).join(', ')}); ${(sys.Q * 2118.88).toFixed(0)} CFM`);
  const e0 = Date.now();
  let worst = 0;
  for (let k = 0; k < 1500; k++) { S.control(air, S3.DT3); air.step(S3.DT3); if (k % 100 === 99) worst = Math.max(worst, air.maxDivergenceError()); }
  const ms = (Date.now() - e0) / 1500, living = rooms3.reduce((b, r, q) => (r.length > rooms3[b].length ? q : b), 0), lay = air.layerTemps(rooms3[living]);
  check('it runs steadily', finite(air.T) && worst < 4e-4 && air.stats.maxSpeed < 10, `${ms.toFixed(1)} ms per step of ${S3.DT3} s; fastest air ${air.stats.maxSpeed.toFixed(2)} m/s`);
  check('warm air from the ceiling registers leaves the floor cooler than the ceiling', lay[air.nzR - 1] > lay[0] + 1 && lay[0] > 15.5, `living room after ${air.time.toFixed(0)} s: floor ${lay[0].toFixed(1)} C, ceiling ${lay[air.nzR - 1].toFixed(1)} C`);
  const rt = air.ducts[0], rc = AIR.rhoCp;
  let hin = 0, hout = 0;
  for (const t of rt.retTerms) hin += rc * t.q * t.temp;
  for (const t of rt.supTerms) hout += rc * t.q * t.temp;
  check('the duct heat books balance in 3D too', Math.abs(hin + rt.unit.out + rt.fanW - hout - rt.lossIn - rt.lossOut) < 1e-6 * Math.abs(hout), `coil and blower ${(rt.unit.out + rt.fanW).toFixed(0)} W`);
  S3.mirror(air, sim2, 1.2);
  const st = S3.roomStats3(scene, sim2, air, living);
  check('the slice and the room readings follow the 3D air', Math.abs(sim2.T[sim2.cellAt(6.0, 5.6)] - air.T[air.cellAt(6.0, 5.6, 1.2)]) < 1e-9 && st.tempCeil > st.tempFloor && st.surface < 0 && sim2.units === air.units, `room ${st.temp.toFixed(1)} C, losing ${(-st.surface).toFixed(0)} W through walls and ceiling`);
}

console.log('30. one building: heights set by hand are what every view and the 3D air use');
{
  const sc = S.newScene('plan');
  sc.env = Object.assign(sc.env, { tout: 0, tinit: 20, wind: 0, mass: 'none', ceiling: 'none' });
  const [top] = S.addRoom(sc, 2, 2, 8, 6, 'insulated', 0.2);
  const win = S.addOpening(sc, top, 3.0, 1.2, 'window', true, 'double');
  const scene = S.normalize(sc), w2 = scene.openings[0];
  // an open window: which layers of its wall pass air?
  const openLayers = () => {
    const sim2 = S.createSim(scene), air = S3.create3(scene, sim2), j = Math.round(2 / air.h), i = Math.floor(5.0 / air.h), out = [];
    for (let k = 0; k < air.nz; k++) if (air.fv[i + air.nx * (j + (air.ny + 1) * k)] === 1) out.push(k);
    return { out, air };
  };
  const std = openLayers(), span0 = S.openingSpan(w2, scene.depth);
  check('a window sits between its sill and its head', std.out.length > 0 && std.out.every((k) => (k + 0.5) * std.air.h > span0[0] && (k + 0.5) * std.air.h < span0[1]) && std.out[0] > 0, `open layers ${std.out[0]} to ${std.out[std.out.length - 1]} of ${std.air.nz}; sill ${span0[0].toFixed(2)} m, head ${span0[1].toFixed(2)} m`);
  w2.z0 = 1.6; w2.z1 = 2.4;
  const high = openLayers();
  check('raise it and the opening moves up the wall', high.out[0] > std.out[0] && high.out.every((k) => (k + 0.5) * high.air.h > 1.6 && (k + 0.5) * high.air.h < 2.4), `now layers ${high.out[0]} to ${high.out[high.out.length - 1]}`);
  const back = S.normalize(JSON.parse(JSON.stringify(scene)));
  check('heights and the side-view cut survive saving and opening', back.openings[0].z0 === 1.6 && back.openings[0].z1 === 2.4 && S.cutOf(back).dir === 'x' && Math.abs(S.cutOf(back).at - S.cutOf(scene).at) < 1e-9 && S.deviceSpan({ kind: 'heater', z: 1 }, 2.5)[0] === 1 && S.deviceSpan('heater', 2.5)[0] === 0.05, `cut across the page at y = ${S.cutOf(back).at} m`);
  // a heater moved up the wall heats different cells
  const sc2 = S.newScene('plan');
  sc2.env = Object.assign(sc2.env, { tout: 20, tinit: 20, wind: 0, mass: 'none', ceiling: 'none' });
  S.addRoom(sc2, 2, 2, 8, 6, 'insulated', 0.2);
  const htr = S.addDevice(sc2, 'heater', 2.5, 4, 0, { power: 800 });
  const where = (z) => { const s2 = S.normalize(sc2); if (z != null) s2.devices[0].z = z; const sim2 = S.createSim(s2), air = S3.create3(s2, sim2); let lo = 99, hi = -1, w = 0; for (let c = 0; c < air.n; c++) if (air.heat[c] > 0) { const k = (c / air.sz) | 0; lo = Math.min(lo, k); hi = Math.max(hi, k); w += air.heat[c] * air.h ** 3; } return { lo, hi, w, h: air.h }; };
  const low = where(null), up = where(1.6);
  check('a device set higher gives its heat higher up, and all of it', low.lo === 0 && up.lo > low.hi && Math.abs(low.w - 800) < 1e-3 && Math.abs(up.w - 800) < 1e-3, `on the floor: layers ${low.lo} to ${low.hi}; set 1.6 m up: layers ${up.lo} to ${up.hi}; ${up.w.toFixed(0)} W either way`);
  void win; void htr;
}

console.log('31. a whole room loses the heat a hand sum of its walls and window gives');
{
  const mk = () => {
    const sc = S.newScene('plan');
    sc.env = Object.assign(sc.env, { tout: 0, tinit: 20, wind: 0, mass: 'none', ceiling: 'none' });
    const [top] = S.addRoom(sc, 3, 2, 9, 6, 'stud2x4', 0.2);
    S.addOpening(sc, top, 3.0, 1.2, 'window', false, 'double');
    S.addDevice(sc, 'heater', 6, 4, 0, { power: 3000, tstat: true, setpoint: 20 });
    return S.normalize(sc);
  };
  const Uw = 1 / (2.0 + 2 / FILM_STILL), Ug = 1 / (1 / 4.9 + 2 / FILM_STILL);
  // flat model: the window counts from floor to ceiling
  const sc = mk(), hand2 = (20 * sc.depth - 1.2 * sc.depth) * Uw * 20 + 1.2 * sc.depth * Ug * 20;
  const sim = S.createSim(sc);
  let Dt = 5; while (sim.time < 24 * 3600) Dt = S.fastForward(sim, Dt, sc);
  const u = sim.units[0];
  check('flat model, still air: the heater settles within 8% of the hand sum', Math.abs(u.sense - 20) < 0.05 && u.out / hand2 > 0.92 && u.out / hand2 < 1.04, `${u.out.toFixed(0)} W to hold 20 C; hand sum ${hand2.toFixed(0)} W`);
  // 3D air: the window has its own height, and the walls are as tall as the grid makes them
  const sc3 = mk(), sim2 = S.createSim(sc3), air = S3.create3(sc3, sim2), tall = air.nz * air.h, [z0, z1] = S.openingSpan('window', tall);
  for (let k = 0; k < 30000; k++) { air.heatStep(5); for (let c = 0; c < air.n; c++) air.T[c] = air.roomOf[c] >= 0 ? 20 : 0; }
  let loss = 0;
  for (let m = 0; m < air.wallN; m++) { const a = air.wallA[m], b = air.wallB[m]; if (air.roomOf[a] >= 0) loss += air.wallGa[m] * (air.T[a] - air.wallT[m]); if (b >= 0 && air.roomOf[b] >= 0) loss += air.wallGb[m] * (air.T[b] - air.wallT[m]); }
  const k0 = Math.round(z0 / air.h), k1 = Math.round(z1 / air.h), glass = 1.2 * (k1 - k0) * air.h, hand3 = (20 * tall - glass) * Uw * 20 + glass * Ug * 20;
  check('3D air: walls and window pass the hand sum within 2%', Math.abs(loss / hand3 - 1) < 0.02, `${loss.toFixed(0)} W; hand sum ${hand3.toFixed(0)} W`);
}

console.log('32. humidity in 3D air: vapour, condensation on cold glass, a dehumidifier');
{
  const mk = (env, add) => {
    const sc = S.newScene('plan');
    sc.env = Object.assign(sc.env, { tout: 20, tinit: 20, wind: 0, mass: 'none', ceiling: 'none', rhIn: 50, rhOut: 50 }, env);
    const walls = S.addRoom(sc, 3, 2, 9, 6, 'insulated', 0.2);
    add(sc, walls);
    sc.air3d = true;
    const scene = S.normalize(sc), sim2 = S.createSim(scene), air = S3.create3(scene, sim2);
    return { scene, sim2, air };
  };
  const roomVap = (air) => { let w = 0; for (const c of air.rooms[0]) w += air.hum[c]; return w * AIR.rho * air.h ** 3; };
  const roomRh = (air) => { let t = 0, w = 0; const cells = air.rooms[0]; for (const c of cells) { t += air.T[c]; w += air.hum[c]; } return 100 * psy.rhOf(t / cells.length, w / cells.length); };
  // a person breathing out moisture in a sealed room at the outdoor temperature: all of it stays in the air
  const a = mk({}, (sc) => { S.addDevice(sc, 'person', 6, 4, 0); });
  const rate = a.scene.devices[0].moist, v0 = roomVap(a.air);
  for (let k = 0; k < 1200; k++) a.air.step(S3.DT3);
  check('moisture a person gives off all ends up in the room air', rate > 0 && Math.abs((roomVap(a.air) - v0) / (rate * a.air.time) - 1) < 0.02, `${((roomVap(a.air) - v0) * 1000).toFixed(1)} g gained in ${a.air.time.toFixed(0)} s; given off ${(rate * a.air.time * 1000).toFixed(1)} g`);
  // a damp room behind a cold single-pane window: water comes out on the glass, and nowhere else
  const b = mk({ tout: -10, rhIn: 60 }, (sc, walls) => { S.addOpening(sc, walls[0], 3, 1.6, 'window', false, 'single'); });
  const w0 = b.air.totalWater();
  for (let k = 0; k < 1500; k++) b.air.step(S3.DT3);
  const w1 = b.air.totalWater();
  let onGlass = 0, elsewhere = 0, frost = false;
  for (let m = 0; m < b.air.wallN; m++) {
    const wet = (b.air.wallWa[m] + b.air.wallWb[m]) * b.air.wallArea[m];
    if (!(wet > 0)) continue;
    // window faces are the thin, light ones
    if (b.air.wallC[m] < 2e4 * b.air.wallArea[m]) { onGlass += wet; if (b.air.wallT[m] < 0) frost = true; } else elsewhere += wet;
  }
  check('vapour condenses on cold single-pane glass and not on the insulated walls', onGlass > 0.002 && elsewhere < 0.02 * onGlass, `${(onGlass * 1000).toFixed(1)} g on the glass after ${b.air.time.toFixed(0)} s, ${(elsewhere * 1000).toFixed(2)} g elsewhere${frost ? ' (as frost)' : ''}`);
  // sealed room, so what left the air is what sits on the surfaces (outdoor air also frosts the outside of the glass: count indoor vapour only)
  let inVap0 = 0; { const t = mk({ tout: -10, rhIn: 60 }, (sc, walls) => { S.addOpening(sc, walls[0], 3, 1.6, 'window', false, 'single'); }); inVap0 = roomVap(t.air); }
  let inside = 0;
  for (let m = 0; m < b.air.wallN; m++) { const A = b.air.wallArea[m]; if (b.air.roomOf[b.air.wallA[m]] >= 0) inside += b.air.wallWa[m] * A; if (b.air.wallB[m] >= 0 && b.air.roomOf[b.air.wallB[m]] >= 0) inside += b.air.wallWb[m] * A; }
  check('the water on the room side is the water the room air lost', Math.abs((inVap0 - roomVap(b.air)) / inside - 1) < 0.02, `air lost ${((inVap0 - roomVap(b.air)) * 1000).toFixed(2)} g, surfaces hold ${(inside * 1000).toFixed(2)} g`);
  void w0; void w1;
  // a dehumidifier in a damp room
  const c = mk({ rhIn: 75 }, (sc) => { S.addDevice(sc, 'dehum', 6, 4, 0); });
  const rh0 = roomRh(c.air), vap0 = roomVap(c.air);
  for (let k = 0; k < 1500; k++) { S.control(c.air, S3.DT3); c.air.step(S3.DT3); }
  const hu = c.air.hunits[0];
  check('a dehumidifier works in 3D air, and its water is the water the air lost', hu && hu.total > 0.01 && Math.abs((vap0 - roomVap(c.air)) / hu.total - 1) < 0.03 && roomRh(c.air) < rh0 - 1, `${(hu.total * 1000).toFixed(0)} g taken out in ${c.air.time.toFixed(0)} s; room from ${rh0.toFixed(0)}% to ${roomRh(c.air).toFixed(1)}%`);
}

console.log('33. sun in 3D air: through the glass onto the floor, and onto the outside walls');
{
  const sc = S.newScene('plan');
  sc.env = Object.assign(sc.env, { tout: 20, tinit: 20, wind: 0, mass: 'medium', ceiling: 'none', sun: 800, sunFrom: 'S', sunHeight: 40 });
  const walls = S.addRoom(sc, 3, 2, 9, 6, 'insulated', 0.2);       // walls[2] is the bottom (south) wall
  S.addOpening(sc, walls[2], 3, 1.6, 'window', false, 'double');
  sc.air3d = true;
  const scene = S.normalize(sc), sim2 = S.createSim(scene), air = S3.create3(scene, sim2);
  const el = 40 * Math.PI / 180, vol = air.h ** 3;
  // the glass: its area on the grid, 70% let through, on a wall that faces the sun's compass direction squarely
  let glassArea = 0; for (const f of air.sunWin) glassArea += f.area;
  let floorW = 0, airW = 0, jMin = 1e9, jMax = -1, far = 0;
  for (let q = 0; q < air.sz; q++) { if (air.massS[q] > 0) { floorW += air.massS[q] * vol; const j = (q / air.nx) | 0; jMin = Math.min(jMin, j); jMax = Math.max(jMax, j); } }
  for (let cq = 0; cq < air.n; cq++) airW += air.solar[cq] * vol;
  const hand = 0.7 * 800 * Math.cos(el) * glassArea;
  check('light through the window = glass area x its share let through x how squarely it faces the sun', Math.abs((floorW + airW) / hand - 1) < 1e-6 && glassArea > 1.5, `${(floorW + airW).toFixed(0)} W through ${glassArea.toFixed(2)} m2 of glass, by hand ${hand.toFixed(0)} W`);
  // where it lands: a window from z0 to z1 throws its light z / tan(height) into the room
  const [z0, z1] = S.openingSpan('window', air.nz * air.h), yWall = 6, reach0 = z0 / Math.tan(el), reach1 = z1 / Math.tan(el);
  far = yWall - (jMin + 0.5) * air.h;
  check('it lands on the floor as far in as the sun\'s height throws it', floorW > 0.9 * hand && Math.abs(far - reach1) < 0.45 && yWall - (jMax + 0.5) * air.h > reach0 - 0.45, `patch from ${(yWall - (jMax + 0.5) * air.h).toFixed(2)} to ${far.toFixed(2)} m from the wall; by hand ${reach0.toFixed(2)} to ${reach1.toFixed(2)} m`);
  let south = 0, other = 0;
  for (let m = 0; m < air.wallN; m++) { if (!(air.wallSun[m] > 0)) continue; const j = ((air.wallA[m] / air.nx) | 0) % air.ny; if ((j + 1) * air.h > 5.5) south += air.wallSun[m]; else other += air.wallSun[m]; }
  check('only the wall that faces the sun is warmed by it', south > 100 && other < 1e-6 && Math.abs(air.sunPower - (floorW + airW) - south * (2 / 2.8 + FILM_STILL) / (2 / 2.8)) < 0.02 * air.sunPower, `${south.toFixed(0)} W soaks into the south wall; ${air.sunPower.toFixed(0)} W absorbed by the building in all`);
  // and the room warms
  const t0 = air.rooms[0].reduce((a, c) => a + air.T[c], 0) / air.rooms[0].length;
  for (let k = 0; k < 3000; k++) air.step(S3.DT3);
  const t1 = air.rooms[0].reduce((a, c) => a + air.T[c], 0) / air.rooms[0].length;
  const sunny = air.Tm[air.cellAt(6, yWall - 0.5 * (reach0 + reach1), 0.1)], shady = air.Tm[air.cellAt(6, 2.6, 0.1)];
  check('the sunlit patch of floor warms, and warms the room', t1 > t0 + 0.01 && sunny > shady + 0.3, `floor in the sun ${sunny.toFixed(2)} C, in the shade ${shady.toFixed(2)} C; room ${t0.toFixed(2)} -> ${t1.toFixed(2)} C in 5 min`);
}

console.log('34. fast-forward in 3D air');
{
  // (steady: a heater of fixed output, so both runs are given the same heat; otherwise one on a thermostat)
  const mk = (steady) => {
    const sc = S.newScene('plan');
    sc.env = Object.assign(sc.env, { tout: 0, tinit: 12, wind: 0, mass: 'medium', ceiling: 'none' });
    const [top] = S.addRoom(sc, 3, 2, 9, 6, 'stud2x4', 0.2);
    S.addOpening(sc, top, 3.0, 1.2, 'window', false, 'double');
    S.addDevice(sc, 'heater', 6, 4, 0, steady ? { power: 1500 } : { power: 3000, tstat: true, setpoint: 20 });
    sc.air3d = true;
    return S.normalize(sc);
  };
  const roomMean = (air) => air.rooms[0].reduce((a, c) => a + air.T[c], 0) / air.rooms[0].length;
  // the same ten minutes by ordinary steps and by long steps
  const sA = mk(true), simA = S.createSim(sA), slow = S3.create3(sA, simA);
  for (let k = 0; k < 6000; k++) { S.control(slow, S3.DT3); slow.step(S3.DT3); }
  const sC = mk(true), simC = S.createSim(sC), quick = S3.create3(sC, simC);
  let Dt = 5, cycles = 0;
  const e0 = quick.totalEnergy();
  while (quick.time < 600) { Dt = S3.fastForward3(sC, simC, quick, Math.min(Dt, 60, 600 - quick.time)); cycles++; }
  const gained = quick.totalEnergy() - e0, eSlow = slow.totalEnergy() - e0;
  // (long steps mix the air a little more than ordinary ones, so during a fast warm-up more of the heat is already in the floor and less in the air)
  check('ten minutes of fast warming up: long steps land within 1.5 C of ordinary steps', Math.abs(roomMean(quick) - roomMean(slow)) < 1.5 && cycles < 60, `room ${roomMean(quick).toFixed(2)} C by ${cycles} long steps, ${roomMean(slow).toFixed(2)} C by 6000 ordinary ones (both from 12 C on 1500 W)`);
  check('and the building holds the same heat either way', Math.abs(gained / eSlow - 1) < 0.05, `${(gained / 1000).toFixed(0)} kJ gained by long steps, ${(eSlow / 1000).toFixed(0)} kJ by ordinary ones, of ${(1500 * 600 / 1000).toFixed(0)} kJ given`);
  // on to a steady state on a thermostat: the heater ends up giving what the walls and window lose
  const sB = mk(false), simB = S.createSim(sB), fast = S3.create3(sB, simB);
  Dt = 5;
  const late = [];
  while (fast.time < 30 * 3600) { Dt = S3.fastForward3(sB, simB, fast, Dt); if (fast.time > 26 * 3600) late.push(fast.units[0].sense); }
  const lateMean = late.reduce((a, b) => a + b, 0) / late.length, lateOff = Math.max(...late.map((v) => Math.abs(v - 20)));
  const u = fast.units[0], tall = fast.nz * fast.h, [z0, z1] = S.openingSpan('window', tall);
  const Uw = 1 / (2.0 + 2 / FILM_STILL), Ug = 1 / (1 / 4.9 + 2 / FILM_STILL), k0 = Math.round(z0 / fast.h), k1 = Math.round(z1 / fast.h), glass = 1.2 * (k1 - k0) * fast.h;
  let loss = 0;
  for (let m = 0; m < fast.wallN; m++) { const a = fast.wallA[m], b = fast.wallB[m]; if (fast.roomOf[a] >= 0) loss += fast.wallGa[m] * (fast.T[a] - fast.wallT[m]); if (b >= 0 && fast.roomOf[b] >= 0) loss += fast.wallGb[m] * (fast.T[b] - fast.wallT[m]); }
  const hand = (20 * tall - glass) * Uw * u.sense + glass * Ug * u.sense;
  check('after a day it holds its set point: within 0.2 C on average, never more than 0.6 C off', Math.abs(lateMean - 20) < 0.2 && lateOff < 0.6, `over the last four hours the thermostat read ${lateMean.toFixed(2)} C on average, at most ${lateOff.toFixed(2)} C from its 20 C; steps of ${Dt.toFixed(0)} s`);
  // (the floor's heat store started at 12 C and is still taking a little heat)
  let store = 0;
  for (let c = 0; c < fast.n; c++) if (fast.massH[c] > 0) store += fast.massH[c] * (fast.T[c] - fast.Tm[c]) * fast.h ** 3;
  check('the heater then gives what the walls, the window and the still-warming floor take', Math.abs(u.out / (loss + store) - 1) < 0.05 && loss / hand > 0.85 && loss / hand < 1.15, `heater ${u.out.toFixed(0)} W = walls and window ${loss.toFixed(0)} W + floor ${store.toFixed(0)} W; hand sum for still, evenly warm air ${hand.toFixed(0)} W`);
  const lay = fast.layerTemps(fast.rooms[0]);
  check('and the room is layered as real rooms are: warmer at the ceiling', lay[fast.nz - 1] > lay[0] + 0.3, `floor ${lay[0].toFixed(1)} C, ceiling ${lay[fast.nz - 1].toFixed(1)} C`);
}

console.log('36. air leaks and the floor in 3D air');
{
  const mk = (over) => {
    const sc = S.newScene('plan');
    sc.env = Object.assign(sc.env, { tout: 0, tinit: 20, wind: 0, mass: 'none', ceiling: 'none', rhOut: 50, rhIn: 50 }, over); sc.air3d = true;
    S.addRoom(sc, 3, 2, 9, 6, 'stud2x4', 0.2);
    S.addDevice(sc, 'heater', 6, 4, 0, { power: 4000, tstat: true, setpoint: 20 });
    return S.normalize(sc);
  };
  const settle = (over, hours) => {
    const sc = mk(over), sim2 = S.createSim(sc), air = S3.create3(sc, sim2);
    const W = () => { let w = 0; for (const c of air.indoorCells) w += air.hum[c]; return w / air.indoorCells.length; };
    const w0 = W();
    let Dt = 5; while (air.time < (hours || 24) * 3600) Dt = S3.fastForward3(sc, sim2, air, Dt);
    return { sc, air, out: air.units[0].out, st: S3.roomStats3(sc, sim2, air, 0), w0, w1: W() };
  };
  const base = settle({}), air0 = base.air, vol = air0.indoorCells.length * air0.h ** 3, floorArea = vol / (air0.nzR * air0.h);
  check('a layout that asks for neither has neither', air0.leakQ === 0 && air0.ventCells.length === 0 && base.st.leakLoss === 0 && base.st.floorLoss === 0);
  const leaky = settle({ leak: 'leaky' }), Q = S.leakFlow(S.leakArea(12, vol), 20, 0), hand = Q * AIR.rhoCp * 20;
  check('a leaky room needs the heat its leaks carry off', Math.abs((leaky.out - base.out) / hand - 1) < 0.06 && Math.abs(leaky.st.leakLoss / -hand - 1) < 0.08 && Math.abs(leaky.st.leakFlow / Q - 1) < 0.02,
    `${(leaky.out - base.out).toFixed(0)} W more than the tight room's ${base.out.toFixed(0)} W; by hand ${hand.toFixed(0)} W for ${(Q * 1000).toFixed(1)} L/s, ${(Q * 3600 / vol).toFixed(2)} air changes an hour`);
  check('with nothing wetting the air, the room ends up as dry as the outdoor air it trades with', Math.abs(leaky.w1 / leaky.air.humOut - 1) < 0.02 && Math.abs(base.w1 / base.w0 - 1) < 0.01,
    `${(leaky.w0 * 1000).toFixed(2)} g/kg at the start, ${(leaky.w1 * 1000).toFixed(2)} after a day; outdoors ${(leaky.air.humOut * 1000).toFixed(2)}. The tight room kept ${(base.w1 * 1000).toFixed(2)}`);
  // the leaks are in the cells against the outside walls, on every level
  {
    const a = leaky.air, levels = new Set(Array.from(a.ventCells, (c) => (c / a.sz) | 0));
    let wsum = 0; for (let k = 0; k < a.ventW.length; k++) wsum += a.ventW[k];
    check('the leaks are spread over the outside walls, floor to ceiling', levels.size === a.nzR && Math.abs(wsum * a.h ** 3 - 1) < 1e-4 && a.ventCells.length < a.indoorCells.length / 3, `${a.ventCells.length} of ${a.indoorCells.length} room cells, on ${levels.size} levels`);
  }
  // the floor: the air at the floor is cooler than the room, so the loss goes by that air
  const U = (k) => S.floorU(S.FLOORS[k]);
  const crawl = settle({ floor: 'crawl' });
  const handFloor = U('crawl') * floorArea * crawl.st.tempFloor;
  check('a bare floor over a crawl space: the heater makes up what goes down, and that follows the air at the floor', Math.abs((crawl.out - base.out) / -crawl.st.floorLoss - 1) < 0.06 && Math.abs(-crawl.st.floorLoss / handFloor - 1) < 0.05 && crawl.st.tempFloor < crawl.st.temp - 0.5,
    `${(crawl.out - base.out).toFixed(0)} W more; ${(-crawl.st.floorLoss).toFixed(0)} W through the floor, by hand ${handFloor.toFixed(0)} W with the air at the floor at ${crawl.st.tempFloor.toFixed(1)} C (the room ${crawl.st.temp.toFixed(1)} C)`);
  const slab = settle({ floor: 'slab' }), perim = 2 * (6 + 4);
  let cold = 0; for (let q = 0; q < slab.air.nx * slab.air.ny; q++) if (slab.air.botG[q] > 0) cold++;
  check('a slab loses its heat from the floor along the outside walls', cold * slab.air.h ** 2 < 0.8 * floorArea && cold > 0 && -slab.st.floorLoss > 0.6 * 1.26 * perim * slab.st.tempFloor && -slab.st.floorLoss < 1.15 * 1.26 * perim * 20,
    `${(-slab.st.floorLoss).toFixed(0)} W from ${(cold * slab.air.h ** 2).toFixed(1)} of ${floorArea.toFixed(1)} m2 of floor; by hand ${(1.26 * perim * 20).toFixed(0)} W if the floor air were as warm as the room`);
}

console.log('38. what is in a room, in 3D air: heat and water vapour held at the floor, up the walls and under the ceiling');
{
  const mk = (over) => {
    const sc = S.newScene();
    S.addWall(sc, 2, 2, 8, 2); S.addWall(sc, 8, 2, 8, 6); S.addWall(sc, 8, 6, 2, 6); S.addWall(sc, 2, 6, 2, 2);
    sc.env = Object.assign(sc.env, { tout: 20, tinit: 20, wind: 0, mass: 'medium', ceiling: 'none', rhOut: 50, rhIn: 50 }, over); sc.air3d = true;
    return sc;
  };
  // sizes, and where they sit
  {
    const sc = mk({}), sim2 = S.createSim(sc), air = S3.create3(sc, sim2), v = air.h ** 3, nz = air.nzR, SA = S.STORE_AREA;
    let g = 0, cap = 0, gFloor = 0, gTop = 0, wet = 0, cols = 0;
    for (let c = 0; c < air.n; c++) {
      if (!(air.massH[c] > 0)) continue;
      const k = (c / air.sz) | 0;
      g += air.massH[c] * v; cap += air.massC[c] * v; wet += air.soakC[c] * v;
      if (k === 0) { gFloor += air.massH[c] * v; cols++; } else if (k === nz - 1) gTop += air.massH[c] * v;
    }
    const A = cols * air.h * air.h, per = (x) => x / A / FILM_STILL;
    // by hand, from the room as it stands on this grid: so many cells one way and so many the other, walls all round, floor to ceiling
    let i0 = air.nx, i1 = -1, j0 = air.ny, j1 = -1;
    for (const c of air.rooms[0]) { if (c >= air.sz) continue; const i = c % air.nx, j = (c / air.nx) | 0; if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j; }
    const nxr = i1 - i0 + 1, nyr = j1 - j0 + 1, wall = 2 * (nxr + nyr) / (nxr * nyr), all = SA.floor + SA.ceiling + nz * wall;      // m2 of wall on one level, and of everything, for every m2 of floor
    check('a room shows its air its own floor, ceiling and walls, and a floor\'s worth of furnishings; it holds the same heat and water as in the flat model', Math.abs(per(g) / all - 1) < 1e-5 && Math.abs(air.roomSurface[0] / all - 1) < 1e-9 && Math.abs(cap / A / 165e3 - 1) < 1e-5 && Math.abs(wet / A / 0.6 - 1) < 1e-5,
      `${(g / A).toFixed(2)} W/K for every m2 of floor (${all.toFixed(2)} m2 of surface), ${(cap / A / 1000).toFixed(0)} kJ/K and ${(wet / A * 10).toFixed(2)} g per %RH`);
    check('the floor and furnishings in the air at the floor, the ceiling in the air under it, each wall in the air that touches it', Math.abs(per(gFloor) / (SA.floor + wall) - 1) < 1e-5 && Math.abs(per(gTop) / (SA.ceiling + wall) - 1) < 1e-5 && Math.abs(per(g - gFloor - gTop) / ((nz - 2) * wall) - 1) < 1e-5,
      `${per(gFloor).toFixed(2)} m2 at the floor, ${per(gTop).toFixed(2)} m2 under the ceiling, ${(per(g - gFloor - gTop) / (nz - 2)).toFixed(2)} m2 of wall on each of the ${nz - 2} levels between`);
  }
  // the heating stops
  {
    const sc = mk({ tout: 15, tinit: 20 }); S.addDevice(sc, 'heater', 5, 4, 0, { power: 1000, tstat: false });
    const sim2 = S.createSim(sc), air = S3.create3(sc, sim2), v = air.h ** 3, cells = air.rooms[0];
    let G = 0; for (const c of cells) G += air.massH[c] * v;
    // (the air is layered, and each level is tied to the room by its own share: the sag is weighed by those shares)
    const tied = () => { let s = 0; for (const c of cells) s += air.massH[c] * v * air.T[c]; return s / G; };
    const plainMean = () => cells.reduce((a, c) => a + air.T[c], 0) / cells.length;
    let Dt = 5; while (air.time < 3600) Dt = S3.fastForward3(sc, sim2, air, Math.min(Dt, 60));
    const t0 = tied(), m0 = plainMean();
    sc.devices[sc.devices.length - 1].on = false; S.rasterize(sc, sim2); S3.refresh3(sc, sim2, air);
    const start = air.time; while (air.time < start + 900) Dt = S3.fastForward3(sc, sim2, air, Math.min(Dt, 10));
    const sag = t0 - tied(), hand = 1000 / G;
    check('when a 1000 W heater stops, the air sags by 1000 W over what ties it to the room', Math.abs(sag / hand - 1) < 0.1 && m0 - plainMean() < 3 * hand,
      `${sag.toFixed(2)} K in fifteen minutes, by hand ${hand.toFixed(2)} K (1000 W over ${G.toFixed(0)} W/K); the plain average of the room's air fell ${(m0 - plainMean()).toFixed(2)} K`);
  }
  // vapour
  const damp = (hours, fast) => {
    const sc = mk({ rhIn: 80 }), sim2 = S.createSim(sc), air = S3.create3(sc, sim2), cells = air.rooms[0], v = air.h ** 3;
    for (const c of cells) air.soak[c] = 0.4;
    const sum = () => { const w = air.totalWater(); return w.vapour + w.surface + w.held; }, w0 = sum();
    if (fast) { let Dt = 5; while (air.time < hours * 3600) Dt = S3.fastForward3(sc, sim2, air, Math.min(Dt, 600, hours * 3600 - air.time)); }
    else for (let k = 0; k < hours * 3600 / S3.DT3; k++) air.step(S3.DT3);
    let phi = 0, st = 0, cap = 0;
    for (const c of cells) { phi += air.hum[c] / psy.wSat(air.T[c]); st += air.soak[c] * air.soakC[c]; cap += air.soakC[c]; }
    return { air: phi / cells.length, store: st / cap, drift: sum() - w0, airCap: AIR.rho * cells.length * v * psy.wSat(20), storeCap: cap * v };
  };
  const plain = damp(0.05, false), day2 = damp(48, true), end = (day2.airCap * 0.8 + day2.storeCap * 0.4) / (day2.airCap + day2.storeCap);
  check('damp air and dry furnishings in a sealed room: no water is made or lost', Math.abs(plain.drift) < 1e-6 && Math.abs(day2.drift) < 1e-5 && plain.air < 0.8 && plain.store > 0.4,
    `${(plain.drift * 1e6).toFixed(2)} mg off after three minutes of plain steps, ${(day2.drift * 1e6).toFixed(2)} mg after two days of fast-forward`);
  check('they settle at the humidity their two shares of the water give', Math.abs(day2.store - end) < 0.003 && Math.abs(day2.air - end) < 0.012, `furnishings ${(100 * day2.store).toFixed(2)} %, air ${(100 * day2.air).toFixed(2)} %; by hand ${(100 * end).toFixed(2)} %`);
}

console.log('39. damp ground under the floor, in 3D air');
{
  const mk = (over) => {
    const sc = S.newScene();
    S.addWall(sc, 2, 2, 8, 2); S.addWall(sc, 8, 2, 8, 6); S.addWall(sc, 8, 6, 2, 6); S.addWall(sc, 2, 6, 2, 2);
    sc.env = Object.assign(sc.env, { tout: 0, tinit: 20, wind: 0, mass: 'none', ceiling: 'none', rhOut: 50, rhIn: 30, leak: 'leaky', floor: 'crawl' }, over); sc.air3d = true;
    S.addDevice(sc, 'heater', 5, 4, 0, { power: 3000, tstat: true, setpoint: 20 });
    return S.normalize(sc);
  };
  const settle = (over) => {
    const sc = mk(over), sim2 = S.createSim(sc), air = S3.create3(sc, sim2), cells = air.rooms[0];
    let Dt = 5; while (air.time < 14 * 3600) Dt = S3.fastForward3(sc, sim2, air, Dt);
    let w = 0; for (const c of cells) w += air.hum[c];
    return { w: w / cells.length, air };
  };
  const wOut = psy.wFromRh(0, 0.5), wGround = psy.wSat(10), hand = wOut + 0.5 * (wGround - wOut);
  const dry = settle({}), damp = settle({ ground: 'damp', tground: 10 });
  check('over dry ground a leaky room ends up as dry as outdoors; over damp earth half of the leak air carries the moisture of the ground', Math.abs(dry.w / wOut - 1) < 0.02 && Math.abs(damp.w / hand - 1) < 0.02 && Math.abs(damp.air.leakQ / dry.air.leakQ - 1) < 0.01,
    `${(dry.w * 1000).toFixed(2)} g/kg over dry ground (outdoors ${(wOut * 1000).toFixed(2)}); ${(damp.w * 1000).toFixed(2)} over damp earth, by hand ${(hand * 1000).toFixed(2)}`);
}

console.log('40. an opening with no door in it, in 3D air');
{
  const mk = (kind, open, over) => {
    const sc = S.newScene();
    S.addWall(sc, 2, 2, 10, 2); S.addWall(sc, 10, 2, 10, 6); S.addWall(sc, 10, 6, 2, 6); S.addWall(sc, 2, 6, 2, 2);
    const mid = S.addWall(sc, 6, 2, 6, 6);
    const o = S.addOpening(sc, mid, 2, 1.0, kind, open); Object.assign(o, over || {});
    sc.env = Object.assign(sc.env, { tout: 20, tinit: 20, wind: 0, mass: 'none', ceiling: 'none' }); sc.air3d = true;
    const n = S.normalize(sc), sim2 = S.createSim(n);
    return S3.create3(n, sim2);
  };
  const free = (air) => { let u = 0, v = 0; for (let i = 0; i < air.fu.length; i++) if (air.fu[i] === 1) u++; for (let i = 0; i < air.fv.length; i++) if (air.fv[i] === 1) v++; return u + v; };
  const gap = mk('gap', false), door = mk('door', true), shut = mk('door', false), hatch = mk('gap', false, { z0: 0.8, z1: 1.6 });
  let same = gap.fu.length === door.fu.length;
  for (let i = 0; same && i < gap.fu.length; i++) if (gap.fu[i] !== door.fu[i]) same = false;
  for (let i = 0; same && i < gap.fv.length; i++) if (gap.fv[i] !== door.fv[i]) same = false;
  const faces = free(gap) - free(shut), high = free(hatch) - free(shut), h = gap.h;
  check('the same faces are free as with an open door of that size, floor to door height', same && faces === Math.round(1.0 / h) * Math.round(S.openingSpan('gap', gap.nzR * h)[1] / h), `${faces} faces of ${(h * 100).toFixed(0)} cm free where a shut door frees none`);
  check('with its bottom and top set it is a pass-through: only that band is free', high === Math.round(1.0 / h) * (Math.round(1.6 / h) - Math.round(0.8 / h)) && high < faces, `${high} faces free, from 0.8 to 1.6 m`);
}

console.log('41. fans against a closed building, in 3D air');
{
  const mk = (how, env) => {
    const sc = S.newScene();
    S.addWall(sc, 2, 2, 10, 2); S.addWall(sc, 10, 2, 10, 6); S.addWall(sc, 10, 6, 2, 6); S.addWall(sc, 2, 6, 2, 2);
    const one = how === 'window' || how === 'bath';
    const mid = one ? null : S.addWall(sc, 6, 2, 6, 6);
    if (how === 'way back') S.addOpening(sc, mid, 3.2, 1.0, 'gap');
    sc.env = Object.assign(sc.env, { tout: 20, tinit: 20, wind: 0, mass: 'none', ceiling: 'none' }, env); sc.air3d = true;
    if (how === 'bath') S.addDevice(sc, 'bathfan', 6, 4, 0);
    else { const kind = how === 'window' ? 'windowfan' : 'wallfan', at = how === 'window' ? S.mountAt(sc, kind, 2, 4, () => true) : S.mountAt(sc, kind, 6, 3, () => true); S.addDevice(sc, kind, at.x, at.y, how === 'window' ? 0 : at.angle, { thru: 0.2 }); }
    const n = S.normalize(sc), sim2 = S.createSim(n), air = S3.create3(n, sim2), d = n.devices[n.devices.length - 1], v = air.h ** 3;
    for (let k = 0; k < 600; k++) { S.control(air, S3.DT3); air.step(S3.DT3); }
    let made = 0, cracks = 0; for (let c = 0; c < air.n; c++) { made += Math.abs(air.leak[c]) * v; cracks += air.crk[c] * v; }
    const temps = air.rooms.slice(0, 2).map((cells) => cells.reduce((t, c) => t + air.T[c], 0) / cells.length);
    // the air crossing a plane across the page, each way, m3/s (x = 6 m: the wall between the two rooms; x = 2 m: the left outside wall)
    const cross = (x) => { const i0 = Math.round(x / air.h); let fwd = 0, back = 0; for (let k = 0; k < air.nzR; k++) for (let j = 0; j < air.ny; j++) { const y = (j + 0.5) * air.h; if (y < 2 || y > 6) continue; const c = i0 + air.sy * j + air.sz * k, q = air.u[air.cu[c]] * air.h * air.h; if (q > 0) fwd += q; else back -= q; } return { fwd, back }; };      // (only where the building is: the outdoor air beside it moves too)
    return { air, n, d, share: air.flowFac.has(d.id) ? air.flowFac.get(d.id) : 1, made, cracks, temps, cross, p: S.pressureAt(air, air.rooms[0][0]), at4: air.leakEla * 1e-4 * Math.sqrt(8 / AIR.rho) };
  };
  // by hand: the fan's flow falls in a straight line with the pressure against it; the cracks pass (pressure / 4 Pa)^0.65 of their flow at 4 Pa
  const byHand = (free, most, at4) => { let lo = 0, hi = most; for (let k = 0; k < 80; k++) { const p = (lo + hi) / 2; if (free * (1 - p / most) > at4 * Math.pow(p / 4, 0.65)) lo = p; else hi = p; } const p = (lo + hi) / 2; return { p, q: free * (1 - p / most) }; };
  const shut = mk('shut', { tout: 0 }), open = mk('way back', { tout: 0 });
  const sx = shut.cross(6), ox = open.cross(6);
  check('between two shut airtight rooms a fan moves nothing, and no air is made up to feed it', shut.air.starved.has(shut.d.id) && shut.share === 0 && shut.made < 1e-9 && sx.fwd + sx.back < 1e-6,
    `${((sx.fwd + sx.back) * 1000).toFixed(2)} L/s crossing the wall; ${(shut.made * 1000).toExponential(1)} L/s made up`);
  check('and the two rooms keep their air: no outdoor cold appears in them', Math.abs(shut.temps[0] - shut.temps[1]) < 0.2 && shut.temps[0] > 19, `rooms at ${shut.temps.map((t) => t.toFixed(2)).join(' and ')} C after a minute, outdoors 0 C`);
  check('with an opening in the same wall it moves its air, and the same air comes back through the opening', !open.air.starved.has(open.d.id) && Math.abs(ox.fwd - ox.back) < 0.03 * Math.max(ox.fwd, ox.back) && Math.abs(Math.max(ox.fwd, ox.back) / 0.2 - 1) < 0.25 && open.made < 1e-9,
    `${(ox.fwd * 1000).toFixed(0)} L/s one way and ${(ox.back * 1000).toFixed(0)} L/s the other across the wall, for a fan set to 200 L/s`);
  const tight = mk('window', {}), leaky = mk('window', { leak: 'leaky' }), most = S.PMAX.windowfan, hand = byHand(0.2, most, leaky.at4);
  const tx = tight.cross(2), lx = leaky.cross(2);
  check('in an airtight room a window fan moves nothing: the room sits at the most pressure the fan can make', tight.share === 0 && tx.fwd + tx.back < 1e-6 && Math.abs(tight.p - most) < 1e-3 && tight.made < 1e-9,
    `${((tx.fwd + tx.back) * 1000).toFixed(2)} L/s through the wall; the room ${tight.p.toFixed(1)} Pa above outdoors`);
  check('in a leaky room it moves what its own limit and the cracks agree on, and that air leaves through the cracks', Math.abs(leaky.share * 0.2 / hand.q - 1) < 0.01 && Math.abs((lx.fwd - lx.back) / hand.q - 1) < 0.03 && Math.abs(leaky.p / hand.p - 1) < 0.01 && Math.abs(-leaky.cracks / hand.q - 1) < 0.01 && leaky.made < 1e-6,
    `${((lx.fwd - lx.back) * 1000).toFixed(1)} L/s in through the fan of its 200, the room ${leaky.p.toFixed(1)} Pa above outdoors; by hand ${(hand.q * 1000).toFixed(1)} L/s at ${hand.p.toFixed(1)} Pa`);
  const bath = mk('bath', { leak: 'leaky' }), q0 = -bath.d.flow, hb = byHand(q0, S.PMAX.bathfan, bath.at4);
  check('a bath fan in a leaky room: nearly all of its air, drawn in through the cracks, the room a little below outdoors', Math.abs(bath.share * q0 / hb.q - 1) < 0.01 && bath.share > 0.9 && Math.abs(bath.p / -hb.p - 1) < 0.01 && Math.abs(bath.cracks / hb.q - 1) < 0.01 && bath.made < 1e-6,
    `${(bath.share * q0 * 2118.88).toFixed(0)} of its ${(q0 * 2118.88).toFixed(0)} CFM, the room ${(-bath.p).toFixed(2)} Pa below outdoors`);
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

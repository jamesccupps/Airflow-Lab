// Checks of the graphics-card solver for 3D air (js/gpu3.js) against the processor solver (js/sim3.js).
// WebGL does not exist in Node, so these run in the page: load the app, then in the console
//   const s = document.createElement('script'); s.src = 'test/gpu.browser.js'; document.head.append(s);
//   await gpuCheck.all()          // or gpuCheck.room(), gpuCheck.door(), gpuCheck.box(), gpuCheck.fine()
// Each returns numbers and a list of checks { name, ok, detail }.
(function () {
  'use strict';
  const S = window.AirScene, S3 = window.AirScene3, AIR = window.AirSim.AIR;
  const pair = (scene, fine) => {
    const sc = S.normalize(scene); sc.air3d = true; sc.air3dFine = !!fine;
    const a2 = S.createSim(sc), cpu = S3.create3(sc, a2), b2 = S.createSim(sc), gpu = S3.create3(sc, b2, { gpu: true });
    return { sc, cpu, gpu };
  };
  const stepBoth = (p, n, control) => {
    let tc = 0, tg = 0;
    for (let k = 0; k < n; k++) {
      let t = performance.now();
      if (control) S.control(p.cpu, S3.DT3);
      p.cpu.step(S3.DT3); tc += performance.now() - t;
      t = performance.now();
      if (control) S.control(p.gpu, S3.DT3);
      p.gpu.step(S3.DT3); tg += performance.now() - t;
    }
    return { msCpu: tc / n, msGpu: tg / n };
  };
  const diff = (a, b, cells) => {
    let worst = 0, sa = 0, sb = 0;
    const n = cells ? cells.length : a.length;
    for (let q = 0; q < n; q++) { const c = cells ? cells[q] : q, d = Math.abs(a[c] - b[c]); if (d > worst) worst = d; sa += a[c]; sb += b[c]; }
    return { worst, meanA: sa / n, meanB: sb / n };
  };
  const rms = (a, b) => { let s = 0, m = 0; for (let q = 0; q < a.length; q++) { s += (a[q] - b[q]) ** 2; m += a[q] * a[q]; } return Math.sqrt(s / Math.max(1e-30, m)); };
  const check = (list, name, ok, detail) => list.push({ name, ok: !!ok, detail });

  // a heated room with a window: the same air from both solvers
  function room(steps) {
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: -5, tinit: 14, wind: 2, mass: 'medium', ceiling: 'r38', rhIn: 50 });
    const [top] = S.addRoom(s, 3, 2, 9.4, 6, 'stud2x4', 0.2);
    S.addOpening(s, top, 3.2, 1.2, 'window', false, 'double');
    S.addDevice(s, 'heatpump', 3.4, 4, 0, { setpoint: 21, mode: 'heat' });
    S.addDevice(s, 'person', 7, 4.5, 0);
    S.addDevice(s, 'smoke', 8, 3, 0, { smoke: 0.05, power: 100 });
    const p = pair(s), out = [];
    if (!p.gpu.gpu) return { error: 'no graphics-card solver here' };
    const t = stepBoth(p, steps || 150, true), cells = p.cpu.rooms[0];
    const dT = diff(p.cpu.T, p.gpu.T, cells), dH = diff(p.cpu.hum, p.gpu.hum, cells), dS = diff(p.cpu.smoke, p.gpu.smoke, cells);
    const du = rms(p.cpu.u, p.gpu.u), dw = rms(p.cpu.w, p.gpu.w);
    check(out, 'room air temperature agrees', Math.abs(dT.meanA - dT.meanB) < 0.03 && dT.worst < 1.5, `mean ${dT.meanA.toFixed(3)} C (processor) / ${dT.meanB.toFixed(3)} C (graphics card); largest difference in one cell ${dT.worst.toFixed(3)} C`);
    check(out, 'humidity and smoke agree', Math.abs(dH.meanA / dH.meanB - 1) < 2e-3 && Math.abs(dS.meanA / dS.meanB - 1) < 0.02, `vapour ${(dH.meanA * 1000).toFixed(4)} / ${(dH.meanB * 1000).toFixed(4)} g/kg; smoke ${dS.meanA.toExponential(3)} / ${dS.meanB.toExponential(3)} g/m3`);
    check(out, 'the flow agrees', du < 0.25 && dw < 0.35, `difference in speed across the page ${(100 * du).toFixed(1)}%, up and down ${(100 * dw).toFixed(1)}% (of the root-mean-square)`);
    check(out, 'the graphics-card flow adds up', p.gpu.gpu.stats.divError < 2 * p.gpu.gpu.tol, `worst cell ${p.gpu.gpu.stats.divError.toExponential(2)} 1/s with ${p.gpu.gpu.stats.sweeps} sweeps (tolerance ${p.gpu.gpu.tol.toExponential(1)})`);
    return { cells: p.cpu.n, card: p.gpu.gpu.card, msCpu: +t.msCpu.toFixed(1), msGpu: +t.msGpu.toFixed(1), unitCpu: Math.round(p.cpu.units[0].out), unitGpu: Math.round(p.gpu.units[0].out), checks: out };
  }

  // a warm room and a cool room joined by an open door: the two-way flow through it
  function door(steps) {
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: 20, tinit: 20, wind: 0, mass: 'none', ceiling: 'none' });
    S.addRoom(s, 2, 2, 8, 6, 'insulated', 0.2);
    const part = S.addWall(s, 5, 2, 5, 6, 'drywall', 0.1);
    S.addOpening(s, part, 2, 1.0, 'door', true);
    const p = pair(s), out = [];
    if (!p.gpu.gpu) return { error: 'no graphics-card solver here' };
    for (const a of [p.cpu, p.gpu]) for (let c = 0; c < a.n; c++) if (a.roomOf[c] >= 0) a.T[c] = (c % a.nx) * a.h < 5 ? 25 : 15;
    const t = stepBoth(p, steps || 200, false);
    const flow = (a) => { const i = Math.round(5 / a.h); let f = 0; for (let k = 0; k < a.nz; k++) for (let j = 0; j < a.ny; j++) { const u = a.u[i + (a.nx + 1) * (j + a.ny * k)]; if (u > 0) f += u * a.h * a.h; } return f; };
    const fc = flow(p.cpu), fg = flow(p.gpu);
    check(out, 'the same two-way flow through the doorway', fc > 0.05 && Math.abs(fg / fc - 1) < 0.08, `${fc.toFixed(3)} m3/s each way (processor), ${fg.toFixed(3)} m3/s (graphics card)`);
    const e = (a) => { let s2 = 0; for (let c = 0; c < a.n; c++) if (a.roomOf[c] >= 0) s2 += a.T[c]; return s2; };
    check(out, 'heat is only moved, not made or lost', Math.abs(e(p.gpu) / e(p.cpu) - 1) < 2e-4, `sum of room temperatures ${e(p.cpu).toFixed(1)} / ${e(p.gpu).toFixed(1)}`);
    return { msCpu: +t.msCpu.toFixed(1), msGpu: +t.msGpu.toFixed(1), sweeps: p.gpu.gpu.stats.sweeps, checks: out };
  }

  // a heater in a sealed, insulated room: all its heat stays in the air (single precision keeps the books to a few parts in 100,000)
  function box(steps) {
    const s = S.newScene('plan');
    s.env = Object.assign(s.env, { tout: 20, tinit: 20, wind: 0, mass: 'none', ceiling: 'none' });
    S.addRoom(s, 3, 2, 8, 6, 'insulated', 0.2);
    S.addDevice(s, 'heater', 5, 4, 0, { power: 1000 });
    const p = pair(s), out = [], g = p.gpu;
    if (!g.gpu) return { error: 'no graphics-card solver here' };
    const e0 = g.totalEnergy();
    const n = steps || 300;
    for (let k = 0; k < n; k++) g.step(S3.DT3);
    // walls here pass heat to outdoor air at the same temperature, so count what the wall lumps took as well (totalEnergy does)
    let outW = 0; for (let c = 0; c < g.n; c++) if (g.roomOf[c] === -2) outW += AIR.rhoCp * g.h ** 3 * (g.T[c] - 20);
    const gained = g.totalEnergy() - e0, given = 1000 * n * S3.DT3;
    check(out, 'energy in = energy stored', Math.abs(gained / given - 1) < 0.003, `${(gained / 1000).toFixed(2)} kJ stored of ${(given / 1000).toFixed(2)} kJ given (ratio ${(gained / given).toFixed(5)}); outdoor air warmed by ${(outW / 1000).toFixed(3)} kJ of that`);
    const lay = g.layerTemps(g.rooms[0]);
    check(out, 'warm air collects under the ceiling', lay[g.nz - 1] > lay[0] + 1, `floor ${lay[0].toFixed(2)} C, ceiling ${lay[g.nz - 1].toFixed(2)} C; fastest air ${g.stats.maxSpeed.toFixed(2)} m/s`);
    return { checks: out, sweeps: g.gpu.stats.sweeps, divError: g.gpu.stats.divError };
  }

  // the fine grid (cells of one drawing unit): how long a step takes, and whether the flow adds up
  function fine(steps) {
    const sc0 = S.EXAMPLES.find((e) => e.id === 'heatpump').build();
    const sc = S.normalize(sc0); sc.air3d = true; sc.air3dFine = true;
    const sim2 = S.createSim(sc), g = S3.create3(sc, sim2, { gpu: true }), out = [];
    if (!g.gpu) return { error: 'no graphics-card solver here' };
    const n = steps || 60, t0 = performance.now();
    let worst = 0, gpuMs = 0;
    for (let k = 0; k < n; k++) { S.control(g, S3.DT3); g.step(S3.DT3); gpuMs += g.gpu.stats.msGpu; if (k > 10 && g.gpu.stats.divError > worst) worst = g.gpu.stats.divError; }
    const ms = (performance.now() - t0) / n;
    check(out, 'the flow adds up on the fine grid', worst < 2 * g.gpu.tol, `worst cell after the first steps ${worst.toExponential(2)} 1/s (tolerance ${g.gpu.tol.toExponential(1)}), ${g.gpu.stats.sweeps} sweeps a step`);
    let bad = 0; for (let c = 0; c < g.n; c++) if (!Number.isFinite(g.T[c])) bad++;
    check(out, 'no cell has gone wrong', bad === 0 && g.stats.maxSpeed < 20, `fastest air ${g.stats.maxSpeed.toFixed(2)} m/s`);
    return { grid: g.nx + ' x ' + g.ny + ' x ' + g.nz, cells: g.n, cell: g.h, msStep: +ms.toFixed(1), msOnCard: +(gpuMs / n).toFixed(1), checks: out };
  }

  // the floor-plan examples: both solvers side by side for a while
  function example(id, steps) {
    const p = pair(S.EXAMPLES.find((e) => e.id === id).build()), out = [];
    if (!p.gpu.gpu) return { error: 'no graphics-card solver here' };
    const t = stepBoth(p, steps || 80, true);
    let worst = 0, ma = 0, mb = 0, n = 0, sa = 0, sb = 0;
    for (let c = 0; c < p.cpu.n; c++) { if (p.cpu.roomOf[c] < 0) continue; const d = Math.abs(p.cpu.T[c] - p.gpu.T[c]); if (d > worst) worst = d; ma += p.cpu.T[c]; mb += p.gpu.T[c]; sa += p.cpu.smoke[c]; sb += p.gpu.smoke[c]; n++; }
    check(out, id + ': room air agrees', n === 0 || (Math.abs(ma - mb) / n < 0.01 && worst < 1.5), `mean ${(ma / n).toFixed(4)} / ${(mb / n).toFixed(4)} C; largest difference in one cell ${worst.toFixed(3)} C`);
    check(out, id + ': smoke agrees', sa === 0 ? sb === 0 : Math.abs(sb / sa - 1) < 0.02, `${(sa / Math.max(1, n)).toExponential(3)} / ${(sb / Math.max(1, n)).toExponential(3)} g/m3`);
    return { msCpu: +t.msCpu.toFixed(1), msGpu: +t.msGpu.toFixed(1), sweeps: p.gpu.gpu.stats.sweeps, checks: out };
  }

  window.gpuCheck = {
    room, door, box, fine, example,
    all: () => ({ room: room(), door: door(), box: box(), fine: fine(), ducted: example('ducted'), servers: example('servers'), breeze: example('breeze') }),
  };
})();

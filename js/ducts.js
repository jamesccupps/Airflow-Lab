// Airflow Lab ducts: the duct network of an air handler.
//
// Ducts are straight runs drawn over the picture. Where their ends meet they join; an end on
// the front half of an air handler is on its supply side, an end on the back half is on its
// return side. Every run ends in a register (or an open end) that blows into, or draws from,
// the air of the picture at that spot.
//
// The air flow in every run comes from a pressure balance, the way a duct designer does it:
//   - friction in straight duct: Darcy-Weisbach, with the Colebrook friction factor
//   - fittings (elbows, branch take-offs, dampers, boots and registers): loss coefficients
//     times the velocity pressure
//   - the filter, and the blower's own curve of pressure against flow
// The blower settles where its curve crosses the resistance of the whole network, and the air
// divides among the branches so that every path from the unit to a room drops the same pressure.
//
// No DOM here: runs in the browser and in Node for the tests.
(function (root, factory) {
  const AirSim = (typeof module === 'object' && module.exports) ? require('./sim.js') : root.AirSim;
  const api = factory(AirSim);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AirDucts = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (AirSim) {
  'use strict';
  const { AIR } = AirSim;
  const NU_AIR = 1.5e-5;          // m2/s, kinematic viscosity of air near 20 C
  const PR_AIR = 0.71;
  const IN = 0.0254;
  const HALF_RHO = AIR.rho / 2;

  // round duct sizes, inches across
  const SIZES = [4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 22, 24].map((i) => Math.round(i * IN * 1e4) / 1e4);
  // absolute roughness, m (ASHRAE duct roughness classes: galvanised steel with joints
  // "medium smooth"; flexible duct, fully stretched, "rough")
  const DUCT_KINDS = {
    metal: { label: 'Sheet metal', rough: 0.09e-3 },
    flex: { label: 'Flex duct', rough: 3.0e-3 },
  };
  // thermal resistance of the wrap, m2.K/W
  const INSULATION = {
    none: { label: 'Bare', rsi: 0 },
    r4: { label: 'R-4.2 wrap', rsi: 0.74 },
    r6: { label: 'R-6 wrap', rsi: 1.06 },
    r8: { label: 'R-8 wrap', rsi: 1.41 },
  };
  // pressure drop across the filter at the unit's rated air flow, Pa
  const FILTERS = {
    none: { label: 'No filter', dp: 0 },
    m8: { label: 'Pleated, MERV 8', dp: 30 },
    m11: { label: 'Pleated, MERV 11', dp: 50 },
    m13: { label: 'Pleated, MERV 13', dp: 70 },
    dirty: { label: 'Clogged with dust', dp: 125 },
  };
  // Blower: pressure it can hold against the ducts (external static pressure) falls with the
  // square of the flow, from `shutoff` at no flow through `rated` (0.5 in. of water) at the
  // unit's rated air flow. Slower speeds follow the fan laws: flow with speed, pressure with
  // its square. `coil` is the drop through the unit's own coil at rated flow, and `eff` the
  // share of the motor's electricity that ends up as air power (a typical PSC blower).
  const FAN = { shutoff: 300, rated: 125, coil: 75, eff: 0.3 };
  // Loss coefficients (typical handbook values; each multiplies the velocity pressure).
  const K = {
    leavePlenum: 0.5,     // supply duct leaving the unit's plenum
    enterPlenum: 1.0,     // return duct emptying into the unit
    elbow90: 0.3,         // a 90 degree elbow; smaller bends in proportion
    teeThrough: 0.1,      // straight on past a branch
    teeBranch: 0.8,       // turning 90 degrees into a branch
    boot: 0.5,            // the boot behind a register
    register: 2.0,        // register or grille, on the speed through its free area
    openEnd: 1.0,         // a bare duct end
  };
  const DESIGN_RATE = 0.65;       // Pa/m, the usual 0.08 in. of water per 100 ft
  const FACE_SPEED = 2.5;         // m/s (500 fpm): registers are sized for this at their share of the air
  const MIN_FACE = 0.019;         // m2, free area of a small floor register
  const MAX_RISE = 39, MAX_DROP = 20;   // K, most a coil may warm or cool the air passing through it

  // Darcy friction factor: laminar below Re 2000, Colebrook above 4000, a blend between.
  function colebrook(Re, rel) {
    let f = 0.25 / Math.pow(Math.log10(rel / 3.7 + 5.74 / Math.pow(Re, 0.9)), 2);
    for (let k = 0; k < 6; k++) f = 1 / Math.pow(-2 * Math.log10(rel / 3.7 + 2.51 / (Re * Math.sqrt(f))), 2);
    return f;
  }
  function friction(Re, rel) {
    if (!(Re > 1e-9)) return 0;
    if (Re <= 2000) return 64 / Re;
    if (Re >= 4000) return colebrook(Re, rel);
    const a = (Re - 2000) / 2000;
    return (1 - a) * 0.032 + a * colebrook(4000, rel);
  }
  const area = (D) => Math.PI * D * D / 4;
  // friction loss per metre of straight duct, Pa/m
  function frictionRate(Q, D, rough) {
    const v = Math.abs(Q) / area(D);
    return friction(v * D / NU_AIR, rough / D) / D * HALF_RHO * v * v;
  }
  // smallest standard size that carries Q at no more than the design friction rate
  function autoSize(Q, rough) {
    if (!(Q > 0)) return SIZES[2];
    for (const D of SIZES) if (frictionRate(Q, D, rough) <= DESIGN_RATE) return D;
    return SIZES[SIZES.length - 1];
  }
  // Round butterfly damper: loss coefficient against how far it is open (percent).
  const DAMPER_DEG = [0, 10, 20, 30, 40, 50, 60, 70], DAMPER_K = [0, 0.52, 1.5, 4.5, 11, 29, 108, 750];
  function damperK(open) {
    if (!(open < 100)) return 0;
    if (open <= 0) return Infinity;
    const deg = (100 - open) * 0.9;
    if (deg <= 10) return 0.52 * deg / 10;
    if (deg >= 70) return 750 * Math.exp((deg - 70) * Math.log(750 / 108) / 10);
    const i = Math.floor(deg / 10), a = deg / 10 - i;
    return Math.exp((1 - a) * Math.log(DAMPER_K[i]) + a * Math.log(DAMPER_K[i + 1]));
  }
  // What the blower can hold at flow Q (Pa), unit rated at Qr, speed s (0..1).
  const fanPressure = (Q, Qr, s) => s * s * FAN.shutoff - (FAN.shutoff - FAN.rated) * Q * Q / (Qr * Qr);

  function inDevice(d, x, y, pad) {
    const a = d.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const rx = x - d.x, ry = y - d.y, lx = rx * c + ry * s, ly = -rx * s + ry * c;
    return Math.abs(lx) < d.w / 2 + pad && Math.abs(ly) < d.h / 2 + pad ? lx : null;
  }
  // Where a duct end snaps to on a device: the middle of a register, or the middle of the
  // air handler's front (supply) or back (return) face.
  function portPoint(d, side) {
    if (d.kind !== 'ahu') return { x: d.x, y: d.y };
    const a = d.angle * Math.PI / 180, k = (side === 'R' ? -1 : 1) * d.w / 4;
    return { x: d.x + Math.cos(a) * k, y: d.y + Math.sin(a) * k };
  }

  // The network of a layout: nodes where duct ends meet, edges between them, and for every air
  // handler with ducts on it a supply tree and a return tree.
  //
  // A building of several storeys whose ducts pass from one storey to another (a riser) is given as
  // tall: { here, floor, storeys: [{ ducts, devices, z, depth }] } (here: the storey this network is
  // for; floor: how thick the floor between two storeys is; z: how high a storey's floor is). Every
  // storey's ducts are then one network: a node, a run, a register and a unit each know their storey
  // (`st`) and whether that is this one (`here`). A riser stands on the storey whose floor it passes
  // through: it joins the duct end on it there to the duct end under it on the storey below, and
  // the run between them (up through that storey, to its ceiling) is the upper storey's. A system
  // that reaches more than one storey is `tall`; one whose unit is on this storey is `home`; one
  // with nothing on this storey is `away` and is left out of `systems` (all of them are in `all`).
  // byDev and byDuct hold what is on this storey only (the ids of two storeys are not kept apart).
  function build(scene, tall) {
    const here = tall ? tall.here : 0;
    const levels = tall ? tall.storeys : [{ ducts: Array.isArray(scene.ducts) ? scene.ducts : [], devices: scene.devices, z: 0, depth: 0 }];
    const tol = 0.6 * scene.dx;
    const nodes = [], edges = [], warnings = [];
    const nodeAt = (x, y, st) => {
      for (const n of nodes) if (n.st === st && Math.hypot(n.x - x, n.y - y) < tol) return n;
      const n = { i: nodes.length, x, y, st, z: levels[st].z + levels[st].depth, edges: [], dev: null, port: '', seen: false, parent: null, kids: [], term: null, p: 0, g: 0, dq: 0 };
      nodes.push(n); return n;
    };
    levels.forEach((lv, st) => { for (const d of lv.ducts) { nodeAt(d.x1, d.y1, st); nodeAt(d.x2, d.y2, st); } });
    // a duct is cut wherever another duct's end lands on it (a tee)
    for (let st = 0; st < levels.length; st++) for (const d of levels[st].ducts) {
      const ex = d.x2 - d.x1, ey = d.y2 - d.y1, L = Math.hypot(ex, ey);
      if (L < tol) continue;
      const on = [];
      for (const n of nodes) {
        if (n.st !== st) continue;
        const t = ((n.x - d.x1) * ex + (n.y - d.y1) * ey) / (L * L);
        if (t < -tol / L || t > 1 + tol / L) continue;
        const tc = Math.max(0, Math.min(1, t));
        if (Math.hypot(n.x - (d.x1 + tc * ex), n.y - (d.y1 + tc * ey)) < tol) on.push({ t: tc, n });
      }
      on.sort((a, b) => a.t - b.t);
      let first = true;
      for (let k = 1; k < on.length; k++) {
        const a = on[k - 1], b = on[k];
        if (a.n === b.n) continue;
        const e = { i: edges.length, a: a.n, b: b.n, duct: d, len: (b.t - a.t) * L, first, st, here: st === here, riser: null, tree: null, bad: '', up: null, down: null, D: 0, K: 0, R: 0, Ri: 0, Q: 0, dq: 0, shut: false };
        first = false;
        edges.push(e); a.n.edges.push(e); b.n.edges.push(e);
      }
    }
    // risers: each joins the duct end on it to the duct end under it, on the storey below
    const risers = [];
    for (let st = 1; st < levels.length; st++) for (const r of levels[st].devices) {
      if (r.kind !== 'riser' || r.on === false) continue;
      const pick = (s) => {
        let best = null, bd = Infinity;
        for (const n of nodes) { if (n.st !== s || inDevice(r, n.x, n.y, tol) == null) continue; const q = Math.hypot(n.x - r.x, n.y - r.y); if (q < bd) { bd = q; best = n; } }
        return best;
      };
      const up = pick(st), lo = pick(st - 1), info = { riser: true, dev: r, st, here: st === here, edge: null, up: !!up, lo: !!lo };
      risers.push(info);
      if (!up || !lo) { if (up || lo) warnings.push('A riser has a duct on one storey only. Draw a duct to the same spot on the storey ' + (up ? 'below' : 'above') + ' it too.'); continue; }
      const duct = { id: 'riser' + st + ':' + r.id, size: r.size > 0 ? r.size : 0, kind: 'metal', ins: r.ins || 'r6', damper: 100, where: '', riser: true };
      const e = { i: edges.length, a: lo, b: up, duct, len: levels[st].depth + (tall.floor || 0), first: true, st, here: st === here, riser: r, tree: null, bad: '', up: null, down: null, D: 0, K: 0, R: 0, Ri: 0, Q: 0, dq: 0, shut: false };
      edges.push(e); lo.edges.push(e); up.edges.push(e); info.edge = e;
    }
    // which device each node sits on
    const taken = new Set();
    for (const n of nodes) {
      for (const dev of levels[n.st].devices) {
        if (dev.kind !== 'ahu' && dev.kind !== 'register') continue;
        const lx = inDevice(dev, n.x, n.y, tol);
        if (lx == null) continue;
        if (dev.kind === 'register') { if (taken.has(dev)) continue; taken.add(dev); n.port = 'T'; } else n.port = lx >= 0 ? 'S' : 'R';
        n.dev = dev; break;
      }
    }
    const systems = [], byDev = new Map(), byDuct = new Map();
    const virtual = (unit, st) => ({ i: -1, x: unit.x, y: unit.y, st, z: levels[st].z + levels[st].depth, edges: [], dev: unit, port: '', seen: true, parent: null, kids: [], term: null, p: 0, g: 0, dq: 0, virtual: true });
    const grow = (unit, side, ust) => {
      const roots = nodes.filter((n) => n.dev === unit && n.port === side);
      const tree = { side, roots, edges: [], terms: [], nodes: roots.slice(), ducted: roots.length > 0, R: Infinity };
      for (const r of roots) r.seen = true;
      const queue = roots.slice();
      while (queue.length) {
        const n = queue.shift();
        for (const e of n.edges) {
          if (e.tree || e.bad) continue;
          const o = e.a === n ? e.b : e.a;
          if (o.dev && o.dev.kind === 'ahu') {
            e.bad = o.dev !== unit ? 'other' : o.port === side ? 'same' : 'short';
            if (e.bad === 'short') warnings.push('A duct joins the supply side of an air handler straight to its return side. It is left out.');
            else if (e.bad === 'other') warnings.push('A duct joins two air handlers. It is left out.');
            continue;
          }
          if (o.seen) { e.bad = 'loop'; warnings.push('Some ducts form a ring. One run of the ring is left out.'); continue; }
          o.seen = true; e.tree = tree; e.up = n; e.down = o; o.parent = e; n.kids.push(e);
          tree.edges.push(e); tree.nodes.push(o); queue.push(o);
        }
      }
      for (const n of tree.nodes) {
        if (n.dev && n.dev.kind === 'register') n.term = { node: n, dev: n.dev, st: n.st, here: n.st === here, open: n.dev.on !== false, own: false, cells: null, Q: 0, R: Infinity, design: 0, face: MIN_FACE, tree };
        else if (n.parent && !n.kids.length) n.term = { node: n, dev: null, st: n.st, here: n.st === here, open: true, own: false, cells: null, Q: 0, R: Infinity, design: 0, face: MIN_FACE, tree };
        if (n.term) { tree.terms.push(n.term); if (n.dev && n.st === here) byDev.set(n.dev.id, n.term); }
      }
      if (!tree.ducted) {
        // no ducts on this side: the unit itself blows into, or draws from, the room it stands in
        const v = virtual(unit, ust);
        v.term = { node: v, dev: unit, st: ust, here: ust === here, open: true, own: true, cells: null, Q: 0, R: Infinity, design: 0, face: MIN_FACE, tree };
        tree.roots = [v]; tree.nodes = [v]; tree.terms = [v.term];
      }
      return tree;
    };
    for (let st = 0; st < levels.length; st++) for (const unit of levels[st].devices) {
      if (unit.kind !== 'ahu') continue;
      if (!nodes.some((n) => n.dev === unit)) continue;
      const sys = { unit, st, home: st === here, tall: false, away: false, sup: grow(unit, 'S', st), ret: grow(unit, 'R', st), rt: null, Q: 0, esp: 0, dpSupply: 0, dpReturn: 0, dpFilter: 0, fanW: 0, speed: 0, Qr: unit.thru, capH: 0, capC: 0, iters: 0 };
      sys.sup.sys = sys; sys.ret.sys = sys;
      // (which storeys it reaches)
      const reach = new Set([st]);
      for (const tree of [sys.sup, sys.ret]) for (const n of tree.nodes) reach.add(n.st);
      sys.tall = reach.size > 1; sys.away = !reach.has(here);
      systems.push(sys); if (sys.home) byDev.set(unit.id, sys);
    }
    for (const e of edges) { if (!e.here || e.riser) continue; if (!byDuct.has(e.duct.id)) byDuct.set(e.duct.id, []); byDuct.get(e.duct.id).push(e); }
    for (const r of risers) if (r.here) byDev.set(r.dev.id, r);
    // VAV boxes: each sits on the supply run nearest to it (within reach) and governs the air that run carries
    for (const sys of systems) sys.boxes = [];
    for (let st = 0; st < levels.length; st++) for (const dev of levels[st].devices) {
      if (dev.kind !== 'vav' || dev.on === false) continue;
      let best = null, bd = Math.max(0.5, 2.5 * scene.dx);
      for (const e of edges) {
        if (!e.tree || e.tree.side !== 'S' || e.box || e.st !== st || e.riser) continue;
        const ex = e.b.x - e.a.x, ey = e.b.y - e.a.y, L2 = ex * ex + ey * ey;
        const t = L2 > 0 ? Math.max(0, Math.min(1, ((dev.x - e.a.x) * ex + (dev.y - e.a.y) * ey) / L2)) : 0;
        const q = Math.hypot(dev.x - (e.a.x + t * ex), dev.y - (e.a.y + t * ey));
        if (q < bd) { bd = q; best = e; }
      }
      if (!best) continue;
      const box = { box: true, dev, st, here: st === here, edge: best, sys: best.tree.sys, target: 0, Q: 0, short: false };
      best.box = box; best.tree.sys.boxes.push(box); if (box.here) byDev.set(dev.id, box);
    }
    return { nodes, edges, systems: tall ? systems.filter((s) => !s.away) : systems, all: systems, risers, byDev, byDuct, warnings: Array.from(new Set(warnings)), tol, here, tall: null };
  }

  const roughOf = (duct) => (DUCT_KINDS[duct.kind] || DUCT_KINDS.metal).rough;
  // The pressure an edge drops at flow Q, as R in dp = R Q^2 (R itself still depends a little on Q).
  function edgeR(e, Q) {
    const A = area(e.D), v = Math.abs(Q) / A, f = friction(v * e.D / NU_AIR, roughOf(e.duct) / e.D);
    return Math.max(1e-9, (f * e.len / e.D + e.K) * HALF_RHO / (A * A));
  }

  // Sizes, fittings and the flow in every run of one air handler's ducts.
  // Terminals with `open` false (a shut register, or one buried in a wall) pass no air.
  // A VAV box (sys.boxes, each with a `target` flow, m3/s) throttles its run until just that much air passes: its
  // damper is a resistance Rbox with  P upstream = (R of the run + Rbox + R of all beyond it) x target^2, never
  // less than nothing (a box wide open that still gets too little is `short`). With boxes, the blower has a
  // variable-speed drive: it slows until the box that needs the most pressure has just enough, and no further than
  // 30% of full speed, which is what a duct-pressure setting that is reset to the neediest box comes to.
  function solve(sys) {
    const unit = sys.unit, Qr = unit.thru > 0 ? unit.thru : 0.1;
    const speed = unit.on === false ? 0 : Math.max(0, Math.min(1, (unit.fan == null ? 100 : unit.fan) / 100));
    sys.Qr = Qr; sys.speed = speed;
    const trees = [sys.sup, sys.ret];
    for (const tree of trees) {
      // Each register's share of the unit's rated air, and from that the flow every run is built
      // for. (Shutting a register or slowing the blower does not change what was installed.)
      const share = tree.terms.length ? Qr / tree.terms.length : 0;
      for (const n of tree.nodes) n.dq = 0;
      for (const t of tree.terms) { t.design = share; t.node.dq += t.design; t.face = Math.max(MIN_FACE, t.design / FACE_SPEED); }
      for (let k = tree.edges.length - 1; k >= 0; k--) { const e = tree.edges[k]; e.dq = e.down.dq; e.up.dq += e.dq; }
      for (const e of tree.edges) {
        const duct = e.duct;
        e.auto = !(duct.size > 0);
        e.D = e.auto ? autoSize(e.dq, roughOf(duct)) : duct.size;
        // fittings at the end nearer the unit
        let k = 0;
        if (!e.up.parent) k += tree.side === 'S' ? K.leavePlenum : K.enterPlenum;
        else {
          const p = e.up.parent, ax = p.down.x - p.up.x, ay = p.down.y - p.up.y, bx = e.down.x - e.up.x, by = e.down.y - e.up.y;
          // (a riser goes up or down: the bend into it and out of it)
          const az = p.riser ? p.down.z - p.up.z : 0, bz = e.riser ? e.down.z - e.up.z : 0;
          const cos = az || bz ? (ax * bx + ay * by + az * bz) / (Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz) || 1) : (ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by) || 1);
          const deg = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
          const ways = e.up.kids.length + (e.up.term && e.up.term.open ? 1 : 0);
          if (ways > 1) k += K.teeThrough + (K.teeBranch - K.teeThrough) * Math.min(deg, 90) / 90;
          else if (deg >= 5) k += K.elbow90 * deg / 90;
        }
        const dk = e.first ? damperK(duct.damper == null ? 100 : duct.damper) : 0;
        e.shut = dk === Infinity;
        e.K = k + (e.shut ? 0 : dk); e.Kdamper = e.shut ? Infinity : dk;
        e.Q = e.dq;
      }
      for (const t of tree.terms) {
        if (!t.open) { t.R = Infinity; continue; }
        if (t.own) { t.R = 7.5 / (Qr * Qr); continue; }
        const A = t.node.parent ? area(t.node.parent.D) : 0;
        t.R = t.dev ? K.register * HALF_RHO / (t.face * t.face) + (A ? K.boot * HALF_RHO / (A * A) : 0) : K.openEnd * HALF_RHO / (A * A);
      }
    }
    const kf = (FAN.shutoff - FAN.rated) / (Qr * Qr);
    const Rf = (FILTERS[unit.filter] || FILTERS.m8).dp / (Qr * Qr);
    const boxes = (sys.boxes || []).filter((b) => b.target > 0);
    for (const b of sys.boxes || []) b.edge.Rbox = 0;
    let Q = 0, it = 0;
    const flowAt = (speed) => {
    for (it = 0; it < (boxes.length ? 400 : 80); it++) {
      for (const tree of trees) {
        for (const n of tree.nodes) n.g = n.term && n.term.R < Infinity ? 1 / Math.sqrt(n.term.R) : 0;
        for (let k = tree.edges.length - 1; k >= 0; k--) {
          const e = tree.edges[k];
          e.R = edgeR(e, e.Q);
          e.Ri = e.shut || !(e.down.g > 0) ? Infinity : e.R + (e.Rbox || 0) + 1 / (e.down.g * e.down.g);
          if (e.Ri < Infinity) e.up.g += 1 / Math.sqrt(e.Ri);
        }
        let g = 0;
        for (const r of tree.roots) g += r.g;
        tree.R = g > 0 ? 1 / (g * g) : Infinity;
      }
      const Rs = sys.sup.R, Rr = sys.ret.R;
      Q = Rs < Infinity && Rr < Infinity ? speed * Math.sqrt(FAN.shutoff / (kf + Rs + Rr + Rf)) : 0;
      let change = 0;
      for (const tree of trees) {
        const p0 = Q > 0 ? tree.R * Q * Q : 0;
        for (const r of tree.roots) r.p = p0;
        for (const e of tree.edges) {
          const q = e.Ri < Infinity && e.up.p > 0 ? Math.sqrt(e.up.p / e.Ri) : 0;
          change = Math.max(change, Math.abs(q - e.Q));
          e.Q = q; e.down.p = q > 0 ? Math.max(0, e.up.p - (e.R + (e.Rbox || 0)) * q * q) : 0;
        }
        for (const t of tree.terms) t.Q = t.R < Infinity && t.node.p > 0 ? Math.sqrt(t.node.p / t.R) : 0;
      }
      // each box sets its damper for the air it is asked to pass, with the pressure it has
      let moved = 0;
      for (const b of boxes) {
        const e = b.edge;
        if (e.shut || !(e.down.g > 0)) continue;
        const want = e.up.p > 0 ? Math.max(0, e.up.p / (b.target * b.target) - e.R - 1 / (e.down.g * e.down.g)) : 0;
        moved = Math.max(moved, Math.abs(want - e.Rbox) * b.target * b.target / FAN.shutoff);
        e.Rbox = 0.3 * e.Rbox + 0.7 * want;
      }
      if (change <= 1e-10 * (Q + 1e-9) && moved <= 1e-9) break;
    }
    };
    if (!boxes.length) flowAt(speed);
    else {
      const shortAt = (s) => { flowAt(s); return boxes.some((b) => b.edge.Q < b.target * 0.999); };
      const slow = Math.min(speed, 0.3);
      let at = speed;
      if (!(speed > 0)) flowAt(0);
      else if (!shortAt(speed)) {
        if (!shortAt(slow)) at = slow;
        else { let lo = slow, hi = speed; for (let k = 0; k < 16; k++) { const mid = (lo + hi) / 2; if (shortAt(mid)) lo = mid; else hi = mid; } at = hi; flowAt(at); }
      }
      sys.speed = at;
    }
    for (const b of sys.boxes || []) { b.Q = b.edge.Q; b.short = b.target > 0 && b.edge.Q < b.target * 0.999; }
    sys.iters = it;
    sys.Q = Q;
    sys.dpSupply = Q > 0 ? sys.sup.R * Q * Q : 0; sys.dpReturn = Q > 0 ? sys.ret.R * Q * Q : 0; sys.dpFilter = Rf * Q * Q;
    sys.esp = sys.dpSupply + sys.dpReturn + sys.dpFilter;
    sys.fanW = Q * (sys.esp + FAN.coil * Q * Q / (Qr * Qr)) / FAN.eff;
    sys.capH = AIR.rhoCp * Q * MAX_RISE; sys.capC = AIR.rhoCp * Q * MAX_DROP;
    // what each run looks like at that flow, and how well it holds its heat
    for (const tree of trees) {
      for (const e of tree.edges) {
        const A = area(e.D), v = e.Q / A, Re = v * e.D / NU_AIR;
        e.v = v; e.dp = e.R * e.Q * e.Q; e.rate = frictionRate(e.Q, e.D, roughOf(e.duct));
        // inside film (Dittus-Boelter when turbulent), the wrap, and the still-air film outside
        const nu = Re > 3000 ? 0.023 * Math.pow(Re, 0.8) * Math.pow(PR_AIR, 0.4) : 3.66;
        const hIn = nu * AIR.k / e.D, rIns = (INSULATION[e.duct.ins] || INSULATION.none).rsi;
        e.U = 1 / (1 / hIn + rIns + 1 / AirSim.FILM_STILL);
        e.ua = e.U * Math.PI * e.D * e.len;
        e.keep = e.Q > 1e-9 ? Math.exp(-e.ua / (AIR.rhoCp * e.Q)) : 1;
      }
    }
    return sys;
  }

  return {
    SIZES, DUCT_KINDS, INSULATION, FILTERS, FAN, K, DESIGN_RATE, FACE_SPEED, MIN_FACE, MAX_RISE, MAX_DROP, NU_AIR,
    friction, colebrook, frictionRate, autoSize, damperK, fanPressure, area, portPoint, inDevice, build, solve, edgeR,
  };
});

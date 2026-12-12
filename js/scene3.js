// Airflow Lab: a floor plan turned into the 3D air grid (sim3.js).
//
// The 3D grid uses cells twice the size of the flat one (20 cm, or 8 in), from the floor to the
// ceiling height. Walls become the cell faces their centre lines cut through, from floor to
// ceiling; windows, doors and vents take their own stretch of wall and their own heights; devices
// sit at their real heights. Ducts, thermostats and the weather are the same as in the flat model.
//
// The flat solver object stays alongside as the "slice": after each step the 3D air at one
// height is copied into it, so the flat picture, the sensors and the panels keep working.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const AirSim = node ? require('./sim.js') : root.AirSim, AirSim3 = node ? require('./sim3.js') : root.AirSim3, S = node ? require('./scene.js') : root.AirScene;
  const api = factory(AirSim, AirSim3, S);
  if (node) module.exports = api; else root.AirScene3 = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (AirSim, AirSim3, S) {
  'use strict';
  const { AIR, FILM_STILL, FILM_PER_SPEED, BC_CLOSED, psy } = AirSim, { Sim3, BLOCKED, FREE, FIXED } = AirSim3, Ducts = S.Ducts;
  const DT3 = 0.1;               // s, one step of the 3D air
  const EPS = 1e-6;

  // Size of the 3D grid for a layout.
  // (cells of two drawing units, 8 in or 20 cm; or of one unit with scene.air3dFine, which wants the graphics-card solver;
  // on the big cells of a big building's field, S.FIELDS, cells of two of those: 16 in, 2 ft or 4 ft)
  // sim2: the flat solver of the layout, when there is one (it holds the roof). With a roof that has an
  // attic, the attic's air is part of the 3D air: the grid then goes on above the ceiling, up to the
  // ridge and two levels of outdoor air over it (unless the layout asks for an attic at one temperature).
  function grid3(scene, sim2) {
    const f = S.isCoarse(scene) ? 2 : Math.max(1, Math.round((scene.air3dFine ? 1 : 2) * S.unitOf(scene) / scene.dx)), h = scene.dx * f;
    // (floor to ceiling: to the ceiling of the tallest room, where rooms have ceiling heights of their own)
    let tall = scene.depth;
    if (sim2 && sim2.rooms && sim2.rooms.length && scene.mode === 'plan') { tall = 0; for (const v of S.roomShells(scene, sim2).high) if (v > tall) tall = v; }
    const nzR = Math.max(3, Math.round(tall / h)), R = sim2 && sim2.planRoof;
    const airy = !!(R && R.attic && R.zones.length && !(scene.roof && scene.roof.air === 'still'));
    let nzA = 0;
    if (airy) { let top = 0; for (const Z of R.zones) top = Math.max(top, Z.height); nzA = Math.min(30, Math.ceil(top / h) + 2); }
    return { f, h, nx: Math.round(scene.nx / f), ny: Math.round(scene.ny / f), nzR, nzA, nz: nzR + nzA, airy };
  }

  function rasterize3(scene, sim2, s3) {
    // (nz: the levels from floor to ceiling. nzAll: with the levels above the ceiling, when an attic is part of this air)
    s3.redo = false;
    const { nx, ny, h, sz } = s3, nzAll = s3.nz, nz = s3.nzR, f = s3.f, depth = nz * h, cellVol = h * h * h;
    const b2 = sim2.bc;
    s3.bc = { xm: b2.l, xp: b2.r, ym: b2.t, yp: b2.b, uxm: b2.ul, uxp: b2.ur, vym: b2.vt, vyp: b2.vb };
    s3.tout = sim2.tout; s3.humOut = sim2.humOut;
    s3.tgnd = sim2.tgnd == null ? null : sim2.tgnd;      // (a basement: the ground round it)
    // a basement (S.basementShell has the flat picture's side of it): its outside walls level by level, see addFaces
    const B3 = S.isBasement(scene) ? S.basementOf(scene) : null, belowOps = new Map();
    s3.clearFaces(); s3.clearSources();
    s3.join = null;      // (what S.joinStoreys added went with the sources)
    S.dropSlabs(s3);     // (and the heat through the floor between storeys: S.slabHeat sets it up again)

    // ---- walls: the faces their centre lines cut, seen from above --------------------------
    const NU = nx + 1, wu = new Int16Array(NU * ny).fill(-1), su = new Float32Array(NU * ny);
    const wv = new Int16Array(nx * (ny + 1)).fill(-1), sv = new Float32Array(nx * (ny + 1));
    // Every cell centre is on one side of a wall's line or the other (a centre exactly on the line
    // counts as one side, always the same one). A link between two neighbouring cells is cut when
    // they are on different sides and the line is crossed within the wall's length. Done this
    // way, a wall at any angle is airtight.
    scene.walls.forEach((w, wi) => {
      const ex = w.x2 - w.x1, ey = w.y2 - w.y1, L = Math.hypot(ex, ey);
      if (L < 1e-9) return;
      const ext = S.rasterHalf(w.t, scene.dx);          // a little past each end, so corners close
      const side = (i, j) => ((i + 0.5) * h - w.x1) * ey - ((j + 0.5) * h - w.y1) * ex >= 0;
      // where along the wall (m from its start) the link between two cell centres crosses its line
      const along = (ax, ay, bx, by) => {
        const da = (ax - w.x1) * ey - (ay - w.y1) * ex, db = (bx - w.x1) * ey - (by - w.y1) * ex, t = da / (da - db);
        return ((ax + t * (bx - ax) - w.x1) * ex + (ay + t * (by - ay) - w.y1) * ey) / L;
      };
      const i0 = Math.max(0, Math.floor((Math.min(w.x1, w.x2) - ext) / h) - 1), i1 = Math.min(nx - 1, Math.floor((Math.max(w.x1, w.x2) + ext) / h) + 1);
      const j0 = Math.max(0, Math.floor((Math.min(w.y1, w.y2) - ext) / h) - 1), j1 = Math.min(ny - 1, Math.floor((Math.max(w.y1, w.y2) + ext) / h) + 1);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const here = side(i, j);
        if (i < i1 && side(i + 1, j) !== here) {
          const s = along((i + 0.5) * h, (j + 0.5) * h, (i + 1.5) * h, (j + 0.5) * h), q = i + 1 + NU * j;
          if (s >= -ext && s <= L + ext && wu[q] < 0) { wu[q] = wi; su[q] = s; }
        }
        if (j < j1 && side(i, j + 1) !== here) {
          const s = along((i + 0.5) * h, (j + 0.5) * h, (i + 0.5) * h, (j + 1.5) * h), q = i + nx * (j + 1);
          if (s >= -ext && s <= L + ext && wv[q] < 0) { wv[q] = wi; sv[q] = s; }
        }
      }
    });

    // ---- rooms: columns of air closed in by walls (with every opening shut) ----------------
    const col = new Int32Array(nx * ny).fill(-1), stack = new Int32Array(nx * ny), regions = [];
    for (let c0 = 0; c0 < nx * ny; c0++) {
      if (col[c0] !== -1) continue;
      const id = regions.length, cells = [];
      let sp = 0, outside = false;
      stack[sp++] = c0; col[c0] = id;
      while (sp) {
        const c = stack[--sp]; cells.push(c);
        const i = c % nx, j = (c / nx) | 0;
        if ((i === 0 && b2.l !== BC_CLOSED) || (i === nx - 1 && b2.r !== BC_CLOSED) || (j === 0 && b2.t !== BC_CLOSED) || (j === ny - 1 && b2.b !== BC_CLOSED)) outside = true;
        if (i > 0 && wu[i + NU * j] < 0 && col[c - 1] === -1) { col[c - 1] = id; stack[sp++] = c - 1; }
        if (i < nx - 1 && wu[i + 1 + NU * j] < 0 && col[c + 1] === -1) { col[c + 1] = id; stack[sp++] = c + 1; }
        if (j > 0 && wv[c] < 0 && col[c - nx] === -1) { col[c - nx] = id; stack[sp++] = c - nx; }
        if (j < ny - 1 && wv[c + nx] < 0 && col[c + nx] === -1) { col[c + nx] = id; stack[sp++] = c + nx; }
      }
      regions.push({ cells, outside });
    }
    // number them as the flat picture numbers its rooms, so both speak of the same room
    const rooms2 = sim2.rooms || [], roomCols = rooms2.map(() => []), colRoom = new Int32Array(nx * ny).fill(-2);
    for (const reg of regions) {
      if (reg.outside) continue;
      const votes = new Map();
      for (const c of reg.cells) {
        const i = c % nx, j = (c / nx) | 0;
        for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) {
          const r = sim2.roomOf[(i * f + a) + sim2.nx * (j * f + b)];
          if (r >= 0) votes.set(r, (votes.get(r) || 0) + 1);
        }
      }
      let best = -1, bv = 0;
      for (const [r, v] of votes) if (v > bv) { bv = v; best = r; }
      if (best < 0) { best = roomCols.length; roomCols.push([]); }
      for (const c of reg.cells) { colRoom[c] = best; roomCols[best].push(c); }
    }
    // A ceiling height for each room: kr is the levels room r has from its floor to its own ceiling (at least three,
    // and no more than the grid has to the tallest ceiling), kc the same for each column (all the levels where it is
    // not a room). Above a lower room's ceiling the column is outdoor air, or attic where an attic is part of this air.
    const high = S.roomShells(scene, sim2).high;
    const kr = roomCols.map((_, r) => (r < high.length ? Math.max(3, Math.min(nz, Math.round(high[r] / h))) : nz)), stepped = kr.some((k) => k !== nz);
    const kc = new Int16Array(nx * ny).fill(nz);
    for (let c = 0; c < nx * ny; c++) if (colRoom[c] >= 0) kc[c] = kr[colRoom[c]];
    const depthAt = (x, y) => { const i = Math.floor(x / h), j = Math.floor(y / h); return i >= 0 && j >= 0 && i < nx && j < ny ? kc[i + nx * j] * h : depth; };
    const roomOf = s3.roomOf;
    for (let k = 0; k < nzAll; k++) for (let c = 0; c < nx * ny; c++) roomOf[c + sz * k] = k < kc[c] ? colRoom[c] : -2;
    s3.rooms = roomCols.map((cols, r) => { const out = new Int32Array(cols.length * kr[r]); let q = 0; for (let k = 0; k < kr[r]; k++) for (const c of cols) out[q++] = c + sz * k; return out; });
    s3.colRoom = colRoom; s3.colLevels = kc; s3.roomLevels = kr; s3.stepped = stepped;
    // the ceiling over each room and what is under its floor: the room's own, or the building's (S.roomShells)
    // (a room only the 3D air finds, numbered after the flat picture's, has the building's)
    const shells = ((got) => ({ ceil: roomCols.map((_, r) => (r < got.ceil.length ? got.ceil[r] : S.ceilingRsi(scene.env))), floor: roomCols.map((_, r) => (r < got.floor.length ? got.floor[r] : S.floorOf(scene.env))) }))(S.roomShells(scene, sim2));
    const ceilOf = (q) => (colRoom[q] >= 0 ? shells.ceil[colRoom[q]] : Infinity);

    // ---- an attic that is part of this air ---------------------------------------------------
    // Above the ceiling, a column of the building holds attic air up to the roof (as many whole cells
    // as fit under it at the column's middle), and outdoor air above that. Each attic is a room of its
    // own here, numbered after the real rooms.
    const R = sim2.planRoof, airy = nzAll > nz && !!(R && R.attic && R.zones.length);
    const nAt = new Int16Array(nx * ny), colZone = new Int16Array(nx * ny).fill(-1), colFoot = new Uint8Array(nx * ny);
    const ab = kc;      // the level a column's attic begins at: its room's ceiling (the top of the grid's room levels where it is not a room)
    const colSec = new Float32Array(nx * ny).fill(1), colZ = new Float32Array(nx * ny), colGx = new Float32Array(nx * ny), colGy = new Float32Array(nx * ny);
    s3.atticCells = []; s3.atticBase = s3.rooms.length; s3.atticVents = [];
    s3.gain.fill(0);
    if (R) R.airy = airy;
    if (airy) {
      const lists = R.zones.map(() => []);
      for (let q = 0; q < nx * ny; q++) {
        const i0 = (q % nx) * f, j0 = ((q / nx) | 0) * f;
        let cnt = 0, sz2 = 0, ss = 0, gx = 0, gy = 0, zn = -1;
        for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) {
          const c = i0 + a + sim2.nx * (j0 + b);
          if (R.cover[c] !== 1) continue;
          cnt++; sz2 += Math.max(0, R.zs[c]); ss += R.sec[c]; gx += R.gx[c]; gy += R.gy[c]; if (R.zone[c] >= 0) zn = R.zone[c];
        }
        if (!cnt || (2 * cnt <= f * f && colRoom[q] < 0)) continue;       // not (mostly) under the building's roof
        colFoot[q] = 1; colZone[q] = zn; colSec[q] = ss / cnt; colZ[q] = sz2 / cnt; colGx[q] = gx / cnt; colGy[q] = gy / cnt;
        nAt[q] = zn < 0 ? 0 : nz - ab[q] + Math.max(0, Math.min(nzAll - nz - 1, Math.floor(colZ[q] / h + 0.5)));
        for (let k = 0; k < nAt[q]; k++) { const c = q + sz * (ab[q] + k); roomOf[c] = s3.atticBase + zn; lists[zn].push(c); }
      }
      for (const l of lists) { const arr = Int32Array.from(l); s3.atticCells.push(arr); s3.rooms.push(arr); }
    }

    // ---- wall faces in 3D, with windows, doors and vents at their heights ------------------
    const prevT = s3.wallKeyT || new Map(), prevW = s3.wallKeyW || new Map(), keyT = new Map(), list = [], sunWin = [];
    // (the hole of a fan set through a wall comes first: it is open even where a shut window is)
    const holeDepth = (d) => {
      // (the lower of the rooms at the wall the fan is in)
      const i0 = Math.floor(d.x / h), j0 = Math.floor(d.y / h);
      let k = 0;
      for (let j = j0 - 1; j <= j0 + 1; j++) for (let i = i0 - 1; i <= i0 + 1; i++) if (i >= 0 && j >= 0 && i < nx && j < ny && colRoom[i + nx * j] >= 0 && (!k || kc[i + nx * j] < k)) k = kc[i + nx * j];
      return (k || nz) * h;
    };
    const holes = S.throughOpenings(scene, stepped ? holeDepth : depth).concat(scene.openings);
    const byWall = scene.walls.map((w) => holes.filter((o) => o.wall === w.id));
    const holeArea = new Map();           // how much open wall each through-wall fan really has on this grid (by its device's id)
    // On the big cells an opening can be smaller than a face, or fall between the middles of two: there it takes
    // the whole faces nearest its width along the wall (at least one), nearest its middle, and the layers its
    // height covers (at least one). Shut, it passes the heat and the sun of its real area (`share`).
    const coarse = S.isCoarse(scene), sKey = (v) => Math.round(v / h * 4);
    let pick = null;
    if (coarse) {
      pick = new Map();
      const places = scene.walls.map(() => new Map());      // for each wall: where along it it has faces
      for (let q = 0; q < wu.length; q++) if (wu[q] >= 0) places[wu[q]].set(sKey(su[q]), su[q]);
      for (let q = 0; q < wv.length; q++) if (wv[q] >= 0) places[wv[q]].set(sKey(sv[q]), sv[q]);
      scene.walls.forEach((w, wi) => {
        const L = S.wallLen(w), square = Math.abs(w.x2 - w.x1) < 1e-9 || Math.abs(w.y2 - w.y1) < 1e-9;
        const all = Array.from(places[wi].values()).filter((v) => v > 0 && v < L);
        for (const o of byWall[wi]) {
          const [z0, z1] = S.openingSpan(o, depth), ks = [];
          for (let k = 0; k < nz; k++) { const z = (k + 0.5) * h; if (z > z0 && z < z1) ks.push(k); }
          if (!ks.length) ks.push(Math.max(0, Math.min(nz - 1, Math.floor((z0 + z1) / 2 / h))));
          let at;
          // (two faces equally near, to a millionth of a cell: the one nearer the wall's start, in feet and in metres alike)
          const far = (v) => Math.round(Math.abs(v - o.pos) / h * 1e6);
          if (square) at = all.slice().sort((a, b) => far(a) - far(b) || a - b).slice(0, Math.max(1, Math.round(o.w / h - 1e-6)));
          else {
            at = all.filter((v) => v >= o.pos - o.w / 2 - EPS && v < o.pos + o.w / 2 - EPS);
            if (!at.length && all.length) at = [all.reduce((m, v) => (Math.abs(v - o.pos) < Math.abs(m - o.pos) ? v : m))];
          }
          const share = square && at.length ? o.w * Math.max(0, Math.min(z1, depth) - Math.max(z0, 0)) / (at.length * h * ks.length * h) : 1;
          for (const v of at) { const key = wi + ':' + sKey(v); if (!pick.has(key)) pick.set(key, []); pick.get(key).push({ o, ks: new Set(ks), share: share > 0 ? share : 1 }); }
        }
      });
    }
    // an air curtain over an open doorway: only the middle part of it passes air (S.openShare), at least one face
    const partOf = new Map(), part = (o) => { let p = partOf.get(o); if (p == null) { p = o.open && !o.through ? S.openShare(scene, o) : 1; partOf.set(o, p); } return p; };
    const addFaces = (isU, idx2, wi, s, a2, b2c) => {
      const w = scene.walls[wi], m = S.MATERIALS[w.mat] || S.MATERIALS.insulated, L = S.wallLen(w);
      const ux = Math.abs(w.x2 - w.x1) / L, uy = Math.abs(w.y2 - w.y1) / L;
      const A = h * h / (ux + uy);                 // a slanted wall is drawn as steps: scale its faces back to its true area
      const rWall = S.wallR(w), cWall = S.wallCap(w);
      // (ka, kb: the levels of room air on each side, none outdoors. The wall stands as high as the taller room; its
      // windows and doors go by its own height, which is the lower room's. A wall with no room beside it: every level.)
      const ka = colRoom[a2] >= 0 ? kc[a2] : 0, kb = colRoom[b2c] >= 0 ? kc[b2c] : 0, kTop = ka || kb ? Math.max(ka, kb) : nz;
      const wallH = stepped ? (ka && kb ? Math.min(ka, kb) : ka || kb || nz) * h : depth;
      if (B3 && (ka > 0) !== (kb > 0)) {
        // A basement's outside wall: a room on one side, the ground on the other. The levels under the ground lose
        // to the ground, each what the handbook's sum gives for its share of the depth (the deepest the least); the
        // levels above it lose to the outdoor air (nothing on their far side). The true heights count, not the
        // levels': the wall stands `up` out of the ground and reaches B3.zf into it. A window or a door in it is in
        // the part above the ground: its faces stay wall, and what it passes is added to them afterwards.
        // (zf: how deep the floor lies under the ground at this wall: the basement's, or the wall's own; none on a walk-out side)
        const zf = S.wallZf(B3, w);
        const kR = ka || kb, room = colRoom[ka ? a2 : b2c], up = Math.max(0, (room < high.length ? high[room] : depth) - zf), wide = A / h, rO = rWall + 1 / FILM_STILL;
        const ops = byWall[wi].filter((o) => !o.through && o.kind !== 'gap' && (pick ? (pick.get(wi + ':' + sKey(s)) || []).some((e) => e.o === o) : s >= o.pos - o.w / 2 - EPS && s < o.pos + o.w / 2 - EPS));
        let nB = up > 0 ? Math.max(0, Math.min(kR, Math.round(zf / h))) : kR;
        if (zf > 0 && nB < 1 && kR > 1) nB = 1;      // (and a wall that reaches into the ground has a level there)
        if ((up > 0 || ops.length) && nB >= kR && kR > 1) nB = kR - 1;      // (at least one level of it stands out of the ground)
        for (let k = 0; k < kR; k++) {
          const inner = (ka ? a2 : b2c) + sz * k, outer = (ka ? b2c : a2) + sz * k, key = (isU ? 'u' : 'v') + idx2 + '.' + k;
          if (isU) s3.fu[(idx2 % NU) + NU * (((idx2 / NU) | 0) + ny * k)] = BLOCKED;
          else s3.fv[(idx2 % nx) + nx * (((idx2 / nx) | 0) + (ny + 1) * k)] = BLOCKED;
          let G, far;
          if (k < nB) { const d2 = zf * (nB - k) / nB, d1 = zf * (nB - 1 - k) / nB; G = S.wallBelowU(rO, d1, d2) * (d2 - d1) * wide; far = outer; }
          else { G = wide * (up / (kR - nB)) / (2 / FILM_STILL + rWall); far = -1; }
          const t = prevT.has(key) ? prevT.get(key) : null, wt = prevW.get(key);
          // (a new face above the ground starts halfway between the room's air and the outdoor air, where it settles)
          const e = { a: inner, b: far, ga: 2 * G, gb: 2 * G, c: Math.max(200, cWall * A), t: t == null && far < 0 ? 0.5 * (s3.T[inner] + s3.tout) : t, key, area: A, wa: wt ? wt[0] : 0, wb: wt ? wt[1] : 0, isU, rs: rWall, absorb: 0, below: true, zf };
          list.push(e);
          if (far < 0) for (const o of ops) { if (!belowOps.has(o)) belowOps.set(o, { faces: [], up, r: rWall }); belowOps.get(o).faces.push(e); }
        }
        return;
      }
      for (let k = 0; k < kTop; k++) {
        const z = (k + 0.5) * h;
        let op = null, share = 1;
        if (pick) { for (const e of pick.get(wi + ':' + sKey(s)) || []) if (e.ks.has(k)) { op = e.o; share = e.share; break; } }
        else for (const o of byWall[wi]) {
          if (s < o.pos - o.w / 2 - EPS || s >= o.pos + o.w / 2 - EPS) continue;     // from its start up to, not including, its end
          const [z0, z1] = S.openingSpan(o, wallH);
          if (z > z0 && z < z1) { op = o; break; }
        }
        // glass, and anything standing open, lets the sun in (see sun3)
        const pass = op ? S.shutOf(op) : null;      // (what it passes shut: a window, a door by its kind, a vent)
        if (op && (op.open || pass.sun > 0)) sunWin.push({ a: a2 + sz * k, b: b2c + sz * k, isU, area: op.open ? A : A * share, trans: op.open ? 1 : pass.sun });
        const curtained = op && op.open && part(op) < 1 && Math.abs(s - op.pos) >= Math.max(part(op) * op.w / 2, 0.51 * h);
        if (op && op.open && !curtained) { if (op.through) holeArea.set(-op.id, (holeArea.get(-op.id) || 0) + A); continue; }      // air passes
        let r = rWall, cap = cWall;
        // (above the lower of two rooms the wall is an outside wall of the taller one, built like that room's other outside walls: S.upperR)
        if (stepped && ka && kb && k >= Math.min(ka, kb)) r = S.upperR(sim2, w, colRoom[ka > kb ? a2 : b2c]);
        if (op) {
          r = 1 / pass.c;
          cap = op.kind === 'door' ? 1.5e4 : 1.0e4;
        }
        const g = (op ? A * share : A) / (r / 2 + 1 / FILM_STILL), a = a2 + sz * k, b = b2c + sz * k, key = (isU ? 'u' : 'v') + idx2 + '.' + k;
        if (isU) s3.fu[(idx2 % NU) + NU * (((idx2 / NU) | 0) + ny * k)] = BLOCKED;
        else s3.fv[(idx2 % nx) + nx * (((idx2 / nx) | 0) + (ny + 1) * k)] = BLOCKED;
        const t = prevT.has(key) ? prevT.get(key) : null, wt = prevW.get(key);
        list.push({ a, b, ga: g, gb: g, c: Math.max(200, cap * A), t, key, area: A, wa: wt ? wt[0] : 0, wb: wt ? wt[1] : 0, isU, rs: r, absorb: op ? (pass.sun > 0 ? 0 : 0.6) : (m.sun == null ? 0.6 : m.sun) });
      }
    };
    for (let j = 0; j < ny; j++) for (let i = 1; i < nx; i++) { const q = i + NU * j; if (wu[q] >= 0) addFaces(true, q, wu[q], su[q], (i - 1) + nx * j, i + nx * j); }
    for (let j = 1; j < ny; j++) for (let i = 0; i < nx; i++) { const q = i + nx * j; if (wv[q] >= 0) addFaces(false, q, wv[q], sv[q], i + nx * (j - 1), i + nx * j); }
    if (stepped) for (let q = 0; q < nx * ny; q++) if (colRoom[q] >= 0 && kc[q] < nz) s3.fw[q + sz * kc[q]] = BLOCKED;      // the ceiling of a room lower than the tallest
    // a basement's windows and doors: what each passes to the outdoor air, less the wall it takes the place of, shared over its faces above the ground
    for (const [o, e] of belowOps) {
      const span = S.openingSpan(o, depth), hO = span[1] - span[0], gO = o.w * hO / (1 / S.shutOf(o).c + 2 / FILM_STILL), gW = o.w * Math.min(hO, e.up) / (2 / FILM_STILL + e.r);
      for (const fc of e.faces) { fc.ga += 2 * (gO - gW) / e.faces.length; fc.gb = fc.ga; }
    }
    for (const fc of list) if (fc.below && !(fc.ga > 1e-6)) { fc.ga = 1e-6; fc.gb = 1e-6; }
    if (airy) {
      const isAt = (i, j, k) => i >= 0 && j >= 0 && i < nx && j < ny && k >= ab[i + nx * j] && k - ab[i + nx * j] < nAt[i + nx * j];
      const foot = (i, j) => i >= 0 && j >= 0 && i < nx && j < ny && colFoot[i + nx * j] === 1;
      const uFace = (i, j, k) => i + NU * (j + ny * k), vFace = (i, j, k) => i + nx * (j + (ny + 1) * k);
      // vents first: low ones in the sides of the lowest attic cells where the roof comes down to the
      // eaves, high ones in the roof over the highest cells. Their free area is rounded to whole cell
      // faces (at least two low and one high where the attic is vented at all).
      const vent = new Set();
      R.zones.forEach((Z, z) => {
        const low = [], high = [];
        let most = 0;
        for (let q = 0; q < nx * ny; q++) if (colZone[q] === z && nAt[q] && ab[q] + nAt[q] > most) most = ab[q] + nAt[q];
        for (let q = 0; q < nx * ny; q++) {
          if (colZone[q] !== z || !nAt[q]) continue;
          const i = q % nx, j = (q / nx) | 0, c = q + sz * nz;
          if (!isAt(i, j, nz)) continue;      // (the low vents are at the eaves, which are at the tallest ceiling)
          const side = (ex, ey, key, fi, sign) => {
            // (beyond it: outdoor air, or the low edge of the roof where no attic cell fits and outdoor air stands in for the gap at the eave)
            if (isAt(i + ex, j + ey, nz) || !(-(colGx[q] * ex + colGy[q] * ey) > 1e-6)) return;
            const out = i + ex >= 0 && j + ey >= 0 && i + ex < nx && j + ey < ny ? c + ex + nx * ey : -1;
            if (out >= 0) low.push({ key: key + fi, arr: key, f: fi, sign, cell: c, out });
          };
          side(-1, 0, 'u', uFace(i, j, nz), 1); side(1, 0, 'u', uFace(i + 1, j, nz), -1);
          side(0, -1, 'v', vFace(i, j, nz), 1); side(0, 1, 'v', vFace(i, j + 1, nz), -1);
          if (ab[q] + nAt[q] === most) { const top = q + sz * (ab[q] + nAt[q] - 1); high.push({ key: 'w' + (top + sz), arr: 'w', f: top + sz, sign: -1, cell: top, out: top + sz }); }
        }
        const face = h * h, sealed = R.vent === 'sealed';
        const nLow = sealed || !low.length ? 0 : Math.min(low.length, Math.max(2, Math.round(Z.ventArea / 2 / face)));
        const nHigh = sealed || !high.length || !nLow ? 0 : Math.min(high.length, Math.max(1, Math.round(Z.ventArea / 2 / face)));
        const pick = (cand, n) => { const out = []; for (let q = 0; q < n; q++) out.push(cand[Math.floor((q + 0.5) * cand.length / n)]); return out; };
        const open = pick(low, nHigh ? nLow : 0).concat(pick(high, nHigh));
        for (const v of open) vent.add(v.key);
        s3.atticVents.push(open);
        Z.ventOpen = open.length * face;
      });
      for (let q = 0; q < nx * ny; q++) {
        if (!colFoot[q]) continue;
        const i = q % nx, j = (q / nx) | 0, low = q + sz * (ab[q] - 1);
        // the ceiling (or, where the roof comes right down, the roof itself): nothing passes
        s3.fw[q + sz * ab[q]] = BLOCKED;
        const ceilRsi = ceilOf(q);
        if (nAt[q] > 0 && colRoom[q] >= 0 && ceilRsi < Infinity) {
          const A = h * h, g = A / (ceilRsi / 2 + 1 / FILM_STILL), key = 'c' + q, wt = prevW.get(key);
          list.push({ a: low, b: low + sz, ga: g, gb: g, c: 1.2e4 * A, t: prevT.has(key) ? prevT.get(key) : null, key, area: A, wa: wt ? wt[0] : 0, wb: wt ? wt[1] : 0, isU: false, rs: ceilRsi, absorb: 0, kind: 1 });
        }
        for (let k = 0; k < nAt[q]; k++) {
          const kk = ab[q] + k, c = q + sz * kk;
          // an upright face of this cell that is not open to more attic: the roof coming down past it
          // (nothing through it here; the roof's heat goes through the tops of the columns), or, where
          // the building ends, an end wall of the attic
          const wall = (ex, ey, key, fi, isU) => {
            if (isAt(i + ex, j + ey, kk) || vent.has(key + fi)) return;
            if (isU) s3.fu[fi] = BLOCKED; else s3.fv[fi] = BLOCKED;
            if (foot(i + ex, j + ey)) return;
            const inBox = i + ex >= 0 && j + ey >= 0 && i + ex < nx && j + ey < ny, nb = inBox ? c + ex + nx * ey : -1;
            if (nb >= 0 && roomOf[nb] >= 0 && roomOf[nb] < s3.atticBase) return;      // (a taller room's air: its own wall is there already)
            const A = h * h * Math.max(0.15, Math.min(1, colZ[q] / h - (kk - nz))), rs = 0.35, g = A / (rs / 2 + 1 / FILM_STILL), kq = 'e' + key + fi, wt = prevW.get(kq);
            const a = nb >= 0 && nb < c ? nb : c, b = nb >= 0 && nb < c ? c : nb;
            list.push({ a, b, ga: g, gb: g, c: 1.0e4 * A, t: prevT.has(kq) ? prevT.get(kq) : null, key: kq, area: A, wa: wt ? wt[0] : 0, wb: wt ? wt[1] : 0, isU, rs, absorb: 0.6, kind: 2 });
          };
          wall(-1, 0, 'u', uFace(i, j, kk), true); wall(1, 0, 'u', uFace(i + 1, j, kk), true);
          wall(0, -1, 'v', vFace(i, j, kk), false); wall(0, 1, 'v', vFace(i, j + 1, kk), false);
          if (k === nAt[q] - 1 && !vent.has('w' + (c + sz))) s3.fw[c + sz] = BLOCKED;      // the roof deck over the column
        }
      }
    }
    s3.setWalls(list);
    for (let m = 0; m < list.length; m++) keyT.set(list[m].key, m);
    s3.wallKeys = list.map((x) => x.key);
    s3.sunWalls = list.map((x) => ({ isU: x.isU, rs: x.rs, absorb: x.absorb })); s3.sunWin = sunWin;

    // ---- ceiling, floor, heat stores --------------------------------------------------------
    // the ceiling passes heat to what the roof model says is above it (attic, roof deck or outdoor air)
    const cls = S.MASS[scene.env.mass] || S.MASS.medium;
    s3.tAbove = s3.tout; s3.tBelow = s3.tFar;      // (a basement's floor lies on the ground)
    s3.planRoof = R;
    // a building of several storeys: the columns with a storey right above them, and right below (more than half of the column's flat cells)
    const mask3 = (m) => { if (!m) return null; const out = new Uint8Array(nx * ny); for (let q = 0; q < nx * ny; q++) { const i0 = (q % nx) * f, j0 = ((q / nx) | 0) * f; let k = 0; for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) if (m[i0 + a + sim2.nx * (j0 + b)]) k++; out[q] = 2 * k > f * f ? 1 : 0; } return out; };
    const over3 = mask3(sim2.over), under3 = mask3(sim2.under);
    s3.storeys = sim2.storeys || 1; s3.above = sim2.above || 0;
    const uRoom = rooms2.map((cells) => { let u = 0, k = 0; if (R) for (const c of cells) if (R.ceilU[c] > 0) { u += R.ceilU[c]; k++; } return k ? u / k : 0; });
    let any = false;
    for (let c = 0; c < nx * ny; c++) {
      const inRoom = colRoom[c] >= 0;
      s3.topG[c] = inRoom && colRoom[c] < uRoom.length && !(over3 && over3[c]) ? h * h * uRoom[colRoom[c]] : 0;      // (nothing where a storey stands above)
      s3.topCell[c] = c + sz * (kc[c] - 1);
      if (airy && colFoot[c]) {
        // under a roof whose attic is part of this air: the highest attic cell of the column trades heat
        // with the roof deck over it; where no attic cell fits, the ceiling does, through its insulation
        const DK = S.Roof.DECK, ceilRsi = ceilOf(c);
        if (nAt[c] > 0) { s3.topCell[c] = c + sz * (ab[c] + nAt[c] - 1); s3.topG[c] = h * h * colSec[c] / (DK.rsi / 2 + 1 / FILM_STILL); }
        else s3.topG[c] = inRoom && ceilRsi < Infinity ? h * h / (ceilRsi + 1 / FILM_STILL + DK.rsi / 2) : 0;
      }
      if (inRoom && cls.c > 0) any = true;
    }
    // The heat store of each room (see MASS and STORE_AREA in scene.js). Its surface is where it really is: the
    // floor and the furnishings on it in the air at the floor, the ceiling in the air under it, and each wall
    // face in the air cell that touches it. Every m2 trades heat with its cell through a still-air film; the heat
    // and the water vapour the room holds for its floor area are shared out over that surface.
    {
      const sz2 = nx * ny, SA = S.STORE_AREA, h2 = h * h, h3 = h2 * h, nR = rooms2.length;
      const had = new Uint8Array(s3.n);
      for (let c = 0; c < s3.n; c++) had[c] = s3.massH[c] > 0 ? 1 : 0;
      for (const a of [s3.massH, s3.massC, s3.soakH, s3.soakC]) a.fill(0);
      const floorA = new Float64Array(nR), wallA = new Float64Array(nR), wallAt = new Map();      // per room: floor and wall, m2; per cell: the wall it touches, m2
      for (let c = 0; c < sz2; c++) if (colRoom[c] >= 0 && colRoom[c] < nR) floorA[colRoom[c]] += h2;
      for (const f of list) {
        if (f.kind) continue;                 // (ceilings and roof decks are not walls)
        for (const c of [f.a, f.b]) {
          if (!(c >= 0) || c >= sz * kc[c % sz]) continue;
          const r = colRoom[c % sz];
          if (r < 0 || r >= nR) continue;
          wallA[r] += f.area; wallAt.set(c, (wallAt.get(c) || 0) + f.area);
        }
      }
      s3.roomSurface = Array.from(floorA, (a, r) => (a > 0 ? SA.floor + SA.ceiling + wallA[r] / a : 0));      // m2 of surface for every m2 of floor
      if (cls.c > 0) for (let c = 0; c < sz2; c++) {
        const r = colRoom[c];
        if (r < 0 || r >= nR) continue;
        const per = floorA[r] / ((SA.floor + SA.ceiling) * floorA[r] + wallA[r]);      // m2 of floor that each m2 of surface stands for
        for (let k = 0; k < kc[c]; k++) {
          const q = c + sz * k, area = (k === 0 ? SA.floor * h2 : 0) + (k === kc[c] - 1 ? SA.ceiling * h2 : 0) + (wallAt.get(q) || 0);
          if (!(area > 0)) continue;
          if (!had[q]) { s3.Tm[q] = s3.T[q]; s3.soak[q] = Math.min(1, s3.hum[q] / psy.wSat(s3.T[q])); }
          s3.massH[q] = area * FILM_STILL / h3; s3.massC[q] = area * per * cls.c / h3;
          s3.soakH[q] = area * per * S.SOAK.g / (AIR.rho * h3); s3.soakC[q] = area * per * S.SOAK.cap / h3;
        }
      }
    }
    s3.hasMass = any; s3.hasSoak = any;

    // ---- leaks in the shell, and the floor (as in the flat model: shellLosses in scene.js) -------------
    {
      const leak = S.LEAKS[scene.env.leak] || S.LEAKS.none, atBase = s3.atticBase;
      const floors = shells.floor, kinds = floors.length ? [...new Set(floors)] : [S.FLOORS.none];
      // (a crawl space of its own, as the flat picture has it: its floors lose to its air, and the leak air that comes up through them is its air)
      const cr2 = sim2.crawl || null;
      s3.crawlAir = cr2 ? sim2.crawlAir || 0 : 0;
      s3.leakAir = S.floorAir(cr2 ? floors.map((fl) => (fl.crawl ? S.FLOORS.none : fl)) : floors, roomCols.map((cols) => cols.length));
      s3.leakGround = s3.leakAir && scene.env.ground === 'damp' ? { share: s3.leakAir.air, t: scene.env.tground == null ? 10 : scene.env.tground } : null;
      const isIn = (c) => c >= 0 && roomOf[c] >= 0 && roomOf[c] < atBase, isOut = (c) => c < 0 || roomOf[c] === -2;
      // the outside walls: faces with a room on one side and outdoor air on the other (windows and doors are such faces too)
      const area = new Map();
      let total = 0;
      for (const f of list) {
        if (f.kind) continue;                               // (not the ceiling under an attic, nor an attic's end wall)
        const c = isIn(f.a) && isOut(f.b) ? f.a : isIn(f.b) && isOut(f.a) ? f.b : -1;
        if (c < 0) continue;
        if (stepped) { const o = c === f.a ? f.b : f.a; if (o >= 0 && colRoom[o % sz] >= 0) continue; }      // (outdoor air over a lower room's roof)
        if (B3 && f.b >= 0) continue;      // (a basement leaks only through the part of its walls that stands out of the ground)
        area.set(c, (area.get(c) || 0) + f.area); total += f.area;
      }
      const indoor = [];
      for (let c = 0; c < s3.n; c++) if (isIn(c)) indoor.push(c);
      s3.indoorCells = Int32Array.from(indoor);
      s3.vent.fill(0);
      s3.windSpeed = sim2.windSpeed != null ? sim2.windSpeed : scene.env.wind || 0;
      const tight = B3 ? (sim2.below && sim2.below.tight != null ? sim2.below.tight : B3.out / B3.depth) : 1;      // (walls with their own depth: the share of all the outside wall that stands out)
      if (leak.ach50 > 0 && total > 0 && tight > 0) {
        s3.ventCells = Int32Array.from(area.keys()); s3.ventW = Float32Array.from(area.values(), (a) => a / total / cellVol);
        s3.leakEla = S.leakArea(leak.ach50, indoor.length * cellVol) * tight;
      } else { s3.ventCells = new Int32Array(0); s3.ventW = new Float32Array(0); s3.leakEla = 0; s3.leakQ = 0; }
      S.updateLeak(s3);
      // the floor: W/K from the bottom cell of each column to what is under it
      s3.botG.fill(0);
      const cols = [];
      for (let q = 0; q < nx * ny; q++) if (colRoom[q] >= 0) cols.push(q);
      // (the rooms over each kind of floor in turn: one kind, where no room has a floor of its own)
      let dist = null;
      for (const floor of kinds) {
        const mine = kinds.length > 1 ? (q) => floors[colRoom[q]] === floor : () => true;
        if (floor.edge) {
          // a slab: the strip of floor along the outside walls carries the edge loss
          if (!dist) {
            dist = new Int16Array(nx * ny).fill(-1);
            const reach = Math.max(1, Math.round(S.FLOOR_STRIP / h));
            let front = [];
            for (const c of area.keys()) { const q = c % sz; if (dist[q] < 0) { dist[q] = 1; front.push(q); } }
            for (let d = 2; d <= reach && front.length; d++) {
              const next = [];
              for (const q of front) for (const p of [q - 1, q + 1, q - nx, q + nx]) if (p >= 0 && p < nx * ny && colRoom[p] >= 0 && dist[p] < 0) { dist[p] = d; next.push(p); }
              front = next;
            }
          }
          let wall = 0;      // m2 of these rooms' outside wall
          if (kinds.length > 1) { for (const [c, a] of area) if (mine(c % sz)) wall += a; } else wall = total;
          // (its length: the area over the height; room by room where they differ in height)
          let along = wall / depth;
          if (stepped) { along = 0; for (const [c, a] of area) if (mine(c % sz)) along += a / (kc[c % sz] * h); }
          const strip = cols.filter((q) => dist[q] > 0 && mine(q)), u = strip.length ? floor.edge * along / (strip.length * h * h) : 0;
          for (const q of strip) s3.botG[q] = u * h * h;
        } else {
          const u = cr2 && floor.crawl ? 0 : S.floorU(floor);
          if (u > 0) for (const q of cols) if (mine(q)) s3.botG[q] = u * h * h;
        }
      }
      // the columns over the crawl space: what the floor of each passes to its air (the 3D room's own floor, which reaches to the middle of its walls)
      s3.crawl = null;
      if (cr2) {
        const qs = [], g = [];
        let ua = 0;
        for (const q of cols) { const fl = floors[colRoom[q]]; if (!fl || !fl.crawl || (under3 && under3[q])) continue; const u = h * h / (fl.rsi + 2 / FILM_STILL); qs.push(q); g.push(u); ua += u; }
        if (qs.length) {
          const over = new Uint8Array(nx * ny); for (const q of qs) over[q] = 1;
          s3.crawl = Object.assign({}, cr2, { cells: null, cols: Int32Array.from(qs), g: Float32Array.from(g), over, uaFloor: ua, wired: null, air: s3.crawlAir });      // (its state is the one object both pictures move on)
          S.crawlStep(s3);
        }
      }
      // an upper storey: nothing through the floor over the storey below; where it sticks out, a floor over outdoor air
      if (under3 && (sim2.storey || 0) > S.groundStorey(scene)) { const u = S.floorU(S.FLOOR_OVER); for (const q of cols) s3.botG[q] = under3[q] ? 0 : u * h * h; }
      else if (under3) { for (const q of cols) if (under3[q]) s3.botG[q] = 0; }      // (over a basement: nothing downward there; the rest keeps what is under the building)
      // A basement's floor: each column by how far it is from the outside walls, by the handbook's sum (as
      // S.basementShell does for the flat picture, here over the 3D room's own floor, which reaches to the middle of
      // its walls). A column beside a wall begins half a cell from it, and at half the depth the floor lies under
      // the ground at that wall (nothing on a walk-out side); the way over the columns is added, straight and
      // diagonal steps, and heat takes the wall for which the sum is least.
      if (B3) {
        const d = new Float32Array(nx * ny).fill(1e9), R2 = Math.SQRT2;
        for (const fc of list) if (fc.below && fc.a < sz) { const v = 0.5 + fc.zf / (2 * h); if (v < d[fc.a]) d[fc.a] = v; }
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
          const c = i + j * nx; let v = d[c];
          if (i > 0 && d[c - 1] + 1 < v) v = d[c - 1] + 1;
          if (j > 0) { if (d[c - nx] + 1 < v) v = d[c - nx] + 1; if (i > 0 && d[c - nx - 1] + R2 < v) v = d[c - nx - 1] + R2; if (i < nx - 1 && d[c - nx + 1] + R2 < v) v = d[c - nx + 1] + R2; }
          d[c] = v;
        }
        for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
          const c = i + j * nx; let v = d[c];
          if (i < nx - 1 && d[c + 1] + 1 < v) v = d[c + 1] + 1;
          if (j < ny - 1) { if (d[c + nx] + 1 < v) v = d[c + nx] + 1; if (i < nx - 1 && d[c + nx + 1] + R2 < v) v = d[c + nx + 1] + R2; if (i > 0 && d[c + nx - 1] + R2 < v) v = d[c + nx - 1] + R2; }
          d[c] = v;
        }
        for (const q of cols) s3.botG[q] = d[q] < 1e8 ? h * h * S.floorBelowCell(B3.rf, d[q] * h, h) : 0;
      }
    }
    if (R) { R.fillAbove(); R.publish(s3); } else s3.topT.fill(s3.tout);
    // what the roof model is told about each attic that is part of this air: its temperature, the air
    // through its vents, and where its heat comes from and goes (for the readouts and the ducts in it)
    s3.atticSync = !airy ? null : (roof) => {
      const T = s3.T, face = h * h;
      let ceilAll = 0;
      for (let z = 0; z < roof.zones.length; z++) {
        const Z = roof.zones[z], cells = s3.atticCells[z] || [];
        let sum = 0;
        for (let q = 0; q < cells.length; q++) sum += T[cells[q]];
        const mean = cells.length ? sum / cells.length : s3.tout;
        roof.zoneT[z] = mean;
        let flow = 0, vw = 0;
        for (const v of s3.atticVents[z] || []) {
          const vel = (v.arr === 'u' ? s3.u : v.arr === 'v' ? s3.v : s3.w)[v.f] * v.sign;       // m/s into the attic
          flow += Math.abs(vel) * face;
          if (vel > 0) vw += AIR.rhoCp * vel * face * (T[v.out] - mean);
        }
        Z.flow = flow / 2; Z.ventW = vw; Z.ductW = z < roof.ductW.length ? roof.ductW[z] : 0;
        let cw = 0, dw = 0;
        for (let m = 0; m < s3.wallN; m++) if (s3.wallKind[m] === 1 && roomOf[s3.wallB[m]] === s3.atticBase + z) cw += s3.wallGb[m] * (s3.wallT[m] - T[s3.wallB[m]]);
        for (let q = 0; q < nx * ny; q++) if (colZone[q] === z && nAt[q] > 0) dw -= s3.topG[q] * (T[s3.topCell[q]] - s3.topT[q]);
        Z.ceilW = cw; Z.deckW = dw; ceilAll += cw;
      }
      roof.ceilW = ceilAll;
    };

    // ---- devices ------------------------------------------------------------------------------
    // The cells a device fills: the columns under its outline, over its own heights. One that sits
    // across a wall keeps to the room side of it.
    const columnsOf = (d) => {
      const a = d.angle * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a), rad = Math.hypot(d.w, d.h) / 2;
      const i0 = Math.max(0, Math.floor((d.x - rad) / h)), i1 = Math.min(nx - 1, Math.ceil((d.x + rad) / h));
      const j0 = Math.max(0, Math.floor((d.y - rad) / h)), j1 = Math.min(ny - 1, Math.ceil((d.y + rad) / h));
      let cols = [];
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const rx = (i + 0.5) * h - d.x, ry = (j + 0.5) * h - d.y;
        if (Math.abs(rx * ca + ry * sa) < d.w / 2 + EPS && Math.abs(-rx * sa + ry * ca) < d.h / 2 + EPS) cols.push(i + nx * j);
      }
      if (!cols.length) { const i = Math.floor(d.x / h), j = Math.floor(d.y / h); if (i >= 0 && j >= 0 && i < nx && j < ny) cols.push(i + nx * j); }
      const groups = new Map();
      for (const c of cols) { const r = colRoom[c]; if (!groups.has(r)) groups.set(r, []); groups.get(r).push(c); }
      if (groups.size > 1) {
        let best = null;
        for (const [r, g] of groups) if (!best || (r >= 0 && best.r < 0) || ((r >= 0) === (best.r >= 0) && g.length > best.g.length)) best = { r, g };
        cols = best.g;
      }
      return cols;
    };
    const layersOf = (t0, t1) => {
      const ks = [];
      for (let k = 0; k < nz; k++) { const z = (k + 0.5) * h; if (z > t0 - EPS && z < t1 + EPS) ks.push(k); }
      if (!ks.length) ks.push(Math.max(0, Math.min(nz - 1, Math.floor((t0 + t1) / 2 / h))));
      return ks;
    };
    // the ceiling height where a device is: its own room's
    const depthOf = (d) => { if (!stepped) return depth; const cols = columnsOf(d); return cols.length ? kc[cols[0]] * h : depth; };
    const cellsOf = (d) => {
      const cols = columnsOf(d), [t0, t1] = S.deviceSpan(d, depthOf(d)), ks = layersOf(t0, t1), out = [];
      for (const k of ks) for (const c of cols) out.push(c + sz * k);
      return out;
    };
    // air pushed sideways through these cells at a set speed (fans and the outlets of units)
    // vz: also downward through the bottom of the cells (a heat pump aims its warm air at the floor)
    const blow = (cells, vx, vy, vz) => {
      const mine = new Set();          // the faces set here: 'u' + index, 'v' + index, 'w' + index
      for (const c of cells) {
        const fu = s3.cu[c], fv = s3.cv[c];
        for (const q of [fu, fu + 1]) if (s3.fu[q] === FREE) { s3.fu[q] = FIXED; s3.uSet[q] = vx; mine.add('u' + q); }
        for (const q of [fv, fv + nx]) if (s3.fv[q] === FREE) { s3.fv[q] = FIXED; s3.vSet[q] = vy; mine.add('v' + q); }
        if (vz && s3.fw[c] === FREE) { s3.fw[c] = FIXED; s3.wSet[c] = vz; mine.add('w' + c); }
      }
      // The cells must be able to take in the air they send out. A group of them boxed in by walls and
      // set faces (a heat pump head hung flat on a wall: wall behind, set speeds in front and below)
      // would send out air it never gets, and that air, with its heat and moisture, would come from
      // nowhere. Such a group gets a face back to draw through: one above it (a head draws in at its
      // top), or else one held still at its side, or else whatever it has.
      const inSet = new Set(cells);
      const facesOf = (c) => {
        const fu = s3.cu[c], fv = s3.cv[c];      // kind, state, set speed, index, sign of "out of the cell", the cell on the other side
        return [['u', s3.fu, s3.uSet, fu, -1, c - 1], ['u', s3.fu, s3.uSet, fu + 1, 1, c + 1], ['v', s3.fv, s3.vSet, fv, -1, c - nx], ['v', s3.fv, s3.vSet, fv + nx, 1, c + nx],
          ['w', s3.fw, s3.wSet, c, -1, c - sz], ['w', s3.fw, s3.wSet, c + sz, 1, c + sz]];
      };
      const own = (f) => f[1][f[3]] === FIXED && mine.has(f[0] + f[3]);
      for (let pass = 0; pass < 6 * cells.length; pass++) {
        // groups of these cells joined by free faces; a group is fine if a free face leads out of it, or if its set faces balance
        const seen = new Set();
        let pick = null;
        for (const c0 of cells) {
          if (seen.has(c0)) continue;
          const group = [c0]; seen.add(c0);
          let exit = false, out = 0;
          for (let n = 0; n < group.length; n++) for (const f of facesOf(group[n])) {
            if (f[1][f[3]] !== FREE) continue;
            if (!inSet.has(f[5])) exit = true;
            else if (!seen.has(f[5])) { seen.add(f[5]); group.push(f[5]); }
          }
          if (exit) continue;
          // (set faces between two cells of the group cancel: count the group's own border only)
          for (const c of group) for (const f of facesOf(c)) if (f[1][f[3]] === FIXED && !group.includes(f[5])) out += f[4] * f[2][f[3]];
          if (Math.abs(out) < 1e-9) continue;
          const all = group.flatMap(facesOf).filter(own);
          pick = all.find((f) => f[0] === 'w' && f[4] === 1) || all.find((f) => f[0] !== 'w' && f[2][f[3]] === 0 && !inSet.has(f[5])) || all.find((f) => f[0] !== 'w' && f[2][f[3]] === 0) || all.find((f) => f[0] === 'w') || all[0];
          if (pick) break;
        }
        if (!pick) break;
        pick[1][pick[3]] = FREE; mine.delete(pick[0] + pick[3]);
      }
      return mine;
    };
    s3.warmed = [];
    const blown = [], airFlows = []; // the faces each fan and outlet holds, and the air each fan adds or takes, by device: for the pressures (S.settleAir)
    const net = S.ductsOf(scene, sim2);      // (with the ducts of the other storeys, where risers join them)
    const prevOut = new Map((s3.units || []).map((u) => [u.id, u]));
    const units = [], hunits = [];
    let totalPower = 0;
    s3.hasSmokeSrc = false; s3.hasCo2Src = false;
    // what a thermostat reads: the air of its room at about head height
    const senseOf = (x, y) => {
      const c = s3.cellAt(x, y, 0.1), r = c >= 0 ? roomOf[c] : -1;
      if (r < 0 || !s3.rooms[r] || !s3.rooms[r].length) return { room: -1, cells: null };
      const k0 = Math.max(0, Math.min(nz - 1, Math.floor(1.2 / h))), k1 = Math.max(k0, Math.min(nz - 1, Math.floor(1.7 / h))), out = [];
      for (const c2 of s3.rooms[r]) { const k = (c2 / sz) | 0; if (k >= k0 && k <= k1) out.push(c2); }
      return { room: r, cells: Int32Array.from(out) };
    };
    for (const d of scene.devices) {
      const def = S.DEVICES[d.kind];
      if (!d.on || !def || def.passive) continue;
      if (d.kind === 'register' || d.kind === 'vav' || (d.kind === 'ahu' && net.byDev.has(d.id))) continue;
      const cells = cellsOf(d);
      if (!cells.length) continue;
      if (d.kind === 'ceilfan') {
        // pushes air straight down through the bottom of the cells under it
        for (const c of cells) { const k = (c / sz) | 0; if (k === Math.min(...cells.map((q) => (q / sz) | 0)) && s3.fw[c] === FREE) { s3.fw[c] = FIXED; s3.wSet[c] = -(d.speed || 0); } }
        continue;
      }
      if (def.humid) {
        // takes water out of the air, or adds it, on a humidity setting (see control in the layout code)
        const old = (s3.hunits || []).find((x) => x.id === d.id), r0 = roomOf[cells[0]];
        hunits.push({ id: d.id, cells: Int32Array.from(cells), vol: cells.length * cellVol, dry: def.humid === 'dry', rate: d.water, target: d.hset, x: d.x, y: d.y, room: r0 >= 0 ? r0 : -1,
          watts: def.humid === 'dry' ? d.water * 3600 / 1.8 * 1000 : 30, frac: 0, dm: 0, q: 0, rh: NaN, total: old ? old.total : 0 });
        continue;
      }
      if (def.store) {
        // a heated floor: its heat goes into the floor's store under its outline
        const floor = columnsOf(d).filter((c) => s3.massH[c] > 0), old = prevOut.get(d.id), cap = d.capacity;
        const fc = floor.length ? floor : columnsOf(d), sense = senseOf(d.x, d.y), out = Math.max(0, Math.min(cap, old ? old.out : 0)), vol2 = fc.length * cellVol;
        units.push({ id: d.id, cells: Int32Array.from(fc), vol: vol2, out, cap, mode: 'heat', setpoint: d.setpoint, x: d.x, y: d.y, room: sense.room, senseCells: sense.cells, sense: NaN,
          heatCap: AIR.rhoCp * (sense.room >= 0 ? s3.rooms[sense.room].length : fc.length) * cellVol, store: floor.length > 0 });
        const into = floor.length ? s3.massQ : s3.heat;
        for (const c of fc) into[c] += out / vol2;
        totalPower += out;
        continue;
      }
      const vol = cells.length * cellVol, a = d.angle * Math.PI / 180;
      // a dust collector that hands its cleaned air back to the room: in at its back half, out at its front (see the flat rasterizer)
      let recirc = null;
      if (d.back && d.flow < 0 && S.lookOf(d) === 'dustcollector') {
        const ca = Math.cos(a), sa = Math.sin(a), front = [], rear = [];
        for (const c of cells) { const i = c % nx, j = ((c % sz) / nx) | 0; (((i + 0.5) * h - d.x) * ca + ((j + 0.5) * h - d.y) * sa >= 0 ? front : rear).push(c); }
        if (!front.length || !rear.length) {
          rear.length = 0; front.length = 0;
          for (const q of cells) { const k = (q / sz) | 0, c = s3.cellAt(d.x + ca * (d.w / 2 + h), d.y + sa * (d.w / 2 + h), (k + 0.5) * h); if (c >= 0 && !cells.includes(c) && !front.includes(c)) front.push(c); }
          if (front.length) for (const q of cells) rear.push(q);
        }
        if (front.length && rear.length) recirc = { from: rear, to: front, q: -d.flow };
      }
      const flow = recirc ? 0 : d.flow || 0, smoke = d.smoke || 0, co2 = d.co2 || 0, moist = d.moist || 0;
      // a unit given by its air flow and outlet speed blows at the speed that carries the same push through the face it has here
      const [t0, t1] = S.deviceSpan(d, depthOf(d)), face = (coarse ? Math.max(d.h, h) : d.h) * Math.max(h, Math.min(t1, depthOf(d)) - t0);      // (on the big cells, no narrower than a cell)
      // (a fan through a wall moves its rated air through the hole it has on this grid)
      const speed = S.defOf(d).through ? (d.thru || 0) / (holeArea.get(d.id) || face) : d.thru ? Math.min(d.jet || 3.5, Math.sqrt(d.thru * (d.jet || 3.5) / face)) : (d.speed || 0);
      let power = d.power || 0;
      if (def.thermostat || d.tstat) {
        const hp = S.heatPumpSpec(d);      // (a heat pump: what it can give goes by the weather when it has a data sheet)
        const gas = S.burnsGas(d);
        const cap = hp ? Math.max(S.heatMost(hp, gas, s3.tout), S.heatPumpMost(hp, false, s3.tout), 1e-3) : def.thermostat ? d.capacity : Math.abs(d.power), mode = def.thermostat ? d.mode : (d.power < 0 ? 'cool' : 'heat');
        const old = prevOut.get(d.id);
        power = Math.max(-cap, Math.min(cap, old ? old.out : 0));
        const sense = senseOf(d.x, d.y);
        units.push({ id: d.id, cells: Int32Array.from(cells), vol, out: power, cap, mode, setpoint: d.setpoint, x: d.x, y: d.y, room: sense.room, senseCells: sense.cells, sense: NaN, hp, gas,
          heatCap: AIR.rhoCp * (sense.room >= 0 ? s3.rooms[sense.room].length : cells.length) * cellVol });
      }
      totalPower += power;
      for (const c of cells) {
        if (power) s3.heat[c] += power / vol;
        if (flow) {
          // (how much air: S.settleAir puts it in, once the pressures say what the fan really moves)
          if (flow > 0) { s3.srcT[c] = d.temp == null ? scene.env.tinit : d.temp; s3.srcW[c] = psy.wFromRh(s3.srcT[c], (d.rh == null ? 50 : d.rh) / 100); }
        }
        if (moist) s3.humSrc[c] += moist / (AIR.rho * vol);
        if (smoke) s3.smokeSrc[c] += smoke / vol;
        if (co2) s3.co2Src[c] += co2 * 1000 / vol;
      }
      if (flow) airFlows.push({ id: d.id, q: flow, cells, per: flow / vol, pmax: S.fanPmax(d), outlet: null, perOut: 0 });
      if (flow > 0 && S.lookOf(d) === 'makeupair') { const gas = S.burnsGas(d); s3.warmed.push({ cells: Int32Array.from(cells), temp: d.temp == null ? scene.env.tinit : d.temp, gas }); if (gas) s3.hasCo2Src = true; }      // (see S.updateLeak)
      if (recirc) {
        for (const c of recirc.from) s3.src[c] -= recirc.q / (recirc.from.length * cellVol);
        for (const c of recirc.to) { s3.src[c] += recirc.q / (recirc.to.length * cellVol); s3.srcT[c] = scene.env.tinit; s3.srcW[c] = s3.humOut; }
        s3.portals.push({ id: d.id, from: Int32Array.from(recirc.from), to: Int32Array.from(recirc.to), keep: 1 - Math.max(0, Math.min(100, d.catch == null ? 99 : d.catch)) / 100, q: recirc.q });
      }
      if (speed) {
        // a heat pump or air handler that may heat throws its air down at about 35 degrees, as its vane does
        const tilt = def.thermostat && d.mode !== 'cool' ? 35 * Math.PI / 180 : 0;
        blown.push({ id: d.id, faces: blow(cells, speed * Math.cos(tilt) * Math.cos(a), speed * Math.cos(tilt) * Math.sin(a), tilt ? -speed * Math.sin(tilt) : 0) });
      }
      if (smoke) s3.hasSmokeSrc = true;
      if (co2) s3.hasCo2Src = true;
    }

    // ---- ducted air handlers --------------------------------------------------------------------
    {
      const runtime = [], topK = sz * (nz - 1);
      const pathCells = (e) => {
        const steps = Math.max(1, Math.ceil(2 * e.len / h)), seen = new Set();
        for (let k = 0; k <= steps; k++) {
          const px = e.a.x + (e.b.x - e.a.x) * k / steps, py = e.a.y + (e.b.y - e.a.y) * k / steps, c = s3.cellAt(px, py, (stepped ? depthAt(px, py) : depth) - 0.5 * h);
          if (c >= 0) seen.add(c);
        }
        return Int32Array.from(seen);
      };
      for (const sys of net.systems) {
        const d = sys.unit, own = sys.home ? cellsOf(d) : [];      // (not home: a unit on another storey, whose ducts come to this one)
        for (const tree of [sys.sup, sys.ret]) for (const t of tree.terms) {
          if (!t.here) continue;      // (a register on another storey: S.tallFar)
          if (t.own) t.cells = own;
          else if (t.dev) {
            // a register or grille is in the ceiling unless it has been put at a height of its own
            const kz = t.dev.z == null ? topK : sz * Math.max(0, Math.min(nz - 1, Math.floor((t.dev.z + 0.03) / h)));
            t.cells = columnsOf(t.dev).map((c) => c + (stepped ? Math.min(kz, sz * (kc[c] - 1)) : kz));
          }
          else { const c = s3.cellAt(t.node.x, t.node.y, (stepped ? depthAt(t.node.x, t.node.y) : depth) - 0.5 * h); t.cells = c >= 0 ? [c] : []; }
          if (!t.cells.length) t.open = false;
        }
        S.tallFar(net, sys);
        S.boxTargets(sys, s3.units, net);
        Ducts.solve(sys);
        const index = new Map(), at = (nd) => { let k = index.get(nd); if (k == null) { k = index.size; index.set(nd, k); } return k; };
        const run = (e) => {
          const where = e.duct.where, attic = where === 'attic' && R ? R.zoneAt((e.a.x + e.b.x) / 2, (e.a.y + e.b.y) / 2) : -1;
          const cells = where === 'out' || where === 'attic' ? null : pathCells(e);
          const r = { up: at(e.up), down: at(e.down), q: e.Q, keep: cells && !cells.length ? 1 : e.keep, cells: cells && cells.length ? cells : null, attic, heatW: 0, tin: NaN, tout: NaN };
          e.rt = r; return r;
        };
        const term = (t) => { const r = { node: at(t.node), q: t.Q, cells: Int32Array.from(t.cells), temp: NaN }; t.rt = r; return r; };
        const supEdges = sys.sup.edges.filter((e) => e.here).map(run), retEdges = sys.ret.edges.filter((e) => e.here).map(run).reverse();
        const supTerms = sys.sup.terms.filter((t) => t.Q > 0 && t.here).map(term), retTerms = sys.ret.terms.filter((t) => t.Q > 0 && t.here).map(term);
        const boxes = S.boxUnits(sys, s3.units, roomOf, s3.rooms, cellVol);
        for (const t of sys.sup.terms) {
          if (!(t.Q > 0) || !t.here) continue;
          const vol = t.cells.length * cellVol;
          for (const c of t.cells) { s3.src[c] += t.Q / vol; s3.srcT[c] = scene.env.tinit; s3.srcW[c] = s3.humOut; }
          if (t.own) { const a = d.angle * Math.PI / 180, sp = Math.min(d.jet || 3.5, Math.sqrt(t.Q * (d.jet || 3.5) / ((coarse ? Math.max(d.h, h) : d.h) * Math.max(h, S.deviceSpan('ahu', depthOf(d))[1])))); blow(t.cells, sp * Math.cos(a), sp * Math.sin(a)); }
          else {
            // A ceiling register blows straight down. Its real opening is much smaller than the cells it
            // fills here, so its air leaves fast: the cells are given the speed that carries the same
            // push (flow x face speed), which also draws room air along with it, as a real jet does.
            const area = t.cells.length * h * h, jet = Math.min(t.Q / t.face, 4);
            const down = -Math.max(t.Q / area, Math.sqrt(t.Q * jet / area));
            // (one in the floor blows up instead)
            const floorReg = t.cells.length && t.cells[0] < sz;
            for (const c of t.cells) { const q = floorReg ? c + sz : c; if (s3.fw[q] === FREE) { s3.fw[q] = FIXED; s3.wSet[q] = floorReg ? -down : down; } }
          }
        }
        for (const t of sys.ret.terms) {
          if (!(t.Q > 0) || !t.here) continue;
          const vol = t.cells.length * cellVol;
          for (const c of t.cells) s3.src[c] -= t.Q / vol;
        }
        const tall = S.tallPart(net, sys, at);
        if (!sys.home) {
          // its unit is on another storey: this storey's share of its ducts
          runtime.push(S.farShare(sys, tall, { supEdges, retEdges, supTerms, retTerms, boxes, nodeH: new Float64Array(index.size), nodeM: new Float64Array(index.size), nodeT: new Float64Array(index.size) }));
          sys.rt = runtime[runtime.length - 1]; S.tallSize(tall, index.size);
          for (const b of boxes) { b.rt = sys.rt; units.push(b); totalPower += b.reheat; }
          continue;
        }
        const hp = S.heatPumpSpec(d), gas = S.burnsGas(d), mostH = S.heatMost(hp, gas, s3.tout), mostC = S.heatPumpMost(hp, false, s3.tout);
        const capH = Math.min(mostH, sys.capH), capC = Math.min(mostC, sys.capC), old = prevOut.get(d.id);
        const out = Math.max(-capC, Math.min(capH, old ? old.out : 0));
        const u = { id: d.id, cells: Int32Array.from(own), vol: own.length * cellVol, out, cap: Math.max(mostH, mostC, 1e-3), capH, capC, airH: sys.capH, airC: sys.capC, mostH, mostC, hp, gas, mode: d.mode, setpoint: d.setpoint, x: d.x, y: d.y, room: -1, sense: NaN, heatCap: 0, ducted: true, senseCells: null };
        const sensor = d.sense >= 0 ? scene.devices.find((x) => x.kind === 'sensor' && x.slot === d.sense) : null;
        const sc = sensor ? s3.cellAt(sensor.x, sensor.y, 0.5 * (S.deviceSpan(sensor, depthOf(sensor))[0] + S.deviceSpan(sensor, depthOf(sensor))[1])) : -1;
        if (sc >= 0) u.senseCells = Int32Array.of(sc);
        else { const all = []; for (const t of retTerms) for (const c of t.cells) all.push(c); if (all.length) u.senseCells = Int32Array.from(all); }
        const served = new Set();
        for (const t of supTerms) { const r = roomOf[t.cells[0]]; if (r >= 0) served.add(r); }
        let cellsServed = 0;
        for (const r of served) cellsServed += s3.rooms[r].length;
        u.heatCap = AIR.rhoCp * (cellsServed || own.length || 1) * cellVol;
        if (tall) u.heatCap = AIR.rhoCp * (cellsServed * cellVol + S.tallFarAir(net, sys)) || u.heatCap;      // (with the rooms it serves on other storeys)
        u.served = Array.from(served);
        u.sat = S.supplySetting(sys);
        units.push(u);
        totalPower += out + sys.fanW;
        runtime.push({
          id: d.id, unit: u, Q: sys.Q, fanW: sys.fanW, supEdges, retEdges, supTerms, retTerms,
          supRoots: sys.sup.roots.map(at), retRoots: sys.ret.roots.map(at),
          nodeH: new Float64Array(index.size), nodeM: new Float64Array(index.size), nodeT: new Float64Array(index.size),
          tReturn: NaN, tSupply: NaN, lossIn: 0, lossOut: 0, wMix: 0,
          oa: S.outdoorShare(d), econ: S.econOf(d), dcv: d.dcv > 0 ? d.dcv : 0, sat: u.sat, boxes, oaFrac: 0, oaW: 0, free: 0, tMixed: NaN, tall,
        });
        sys.rt = runtime[runtime.length - 1]; S.tallSize(tall, index.size);
        if (tall && !sensor && !retTerms.length) u.viaReturn = sys.rt;      // (all its return air comes from other storeys: it reads the air as it arrives)
        for (const b of boxes) { b.rt = sys.rt; units.push(b); totalPower += b.reheat; }
      }
      S.tallTell(net, sim2);
      s3.ducts = runtime; s3.ductNet = net;
    }
    // for the thermostats' fast-forward rule: how fast the air each one looks after hands heat to the floors' stores, and what it has learned so far
    for (const u of units) {
      let g = 0, cap = 0;
      const lst = [];
      for (const r of u.served || (u.room >= 0 ? [u.room] : [])) {
        const cells = s3.rooms[r] || [];
        for (let k = 0; k < cells.length; k++) { const c = cells[k]; if (s3.massH[c] > 0) { g += s3.massH[c]; cap += s3.massC[c]; lst.push(c); } }
      }
      u.massG = g * cellVol; u.massCap = cap * cellVol; u.massCells = Int32Array.from(lst);
      const old = prevOut.get(u.id);
      if (old) { u.loss = old.loss; u.tPrev = old.tPrev; u.sensePrev = old.sensePrev; u.tmPrev = old.tmPrev; u.ease = old.ease; u.errPrev = old.errPrev; u.run = old.run; u.startAt = old.startAt; u.stopAt = old.stopAt; u.level = old.level; u.lag = old.lag; u.lag1 = old.lag1; }
    }
    s3.units = units; s3.hunits = hunits; s3.totalPower = totalPower;
    if (s3.hasSmokeSrc) s3.smokeActive = true;
    if (s3.hasCo2Src) s3.co2Active = true;
    s3.wallKeyT = null; s3.wallKeyW = null;
    s3.rebuild();
    // what each fan really moves, and the pressure each shut room settles at (S.airNetwork)
    {
      const comp = s3.comp, NUX = nx + 1, held = [];
      for (const x of blown) {
        // A fan whose held faces lie between two bodies of air carries air from one to the other. (Its own cells can be
        // little bodies of air of their own, with as much held coming in as going out: they are passed through, so what
        // counts is which body ends up losing air and which gaining it. A heat pump head, which only stirs its room, has none.)
        const net = new Map(), arr = [];
        for (const name of x.faces) {
          const kind = name[0], f = Number(name.slice(1));
          let cHi, cLo, set;
          if (kind === 'u') { const i = f % NUX; if (i === 0 || i === nx) continue; cHi = i + nx * ((f / NUX) | 0); cLo = cHi - 1; set = s3.uSet; }
          else if (kind === 'v') { const r = (f / nx) | 0, j = r % (ny + 1), k = (r / (ny + 1)) | 0; if (j === 0 || j === ny) continue; cHi = (f % nx) + nx * j + sz * k; cLo = cHi - nx; set = s3.vSet; }
          else { if (f < sz) continue; cHi = f; cLo = f - sz; set = s3.wSet; }
          arr.push([set, f]);
          if (comp[cLo] === comp[cHi] || set[f] === 0) continue;
          const q = set[f] * h * h;
          net.set(comp[cLo], (net.get(comp[cLo]) || 0) - q); net.set(comp[cHi], (net.get(comp[cHi]) || 0) + q);
        }
        let from = -1, to = -1, most = 1e-9, least = -1e-9;
        for (const [k, q] of net) { if (q > most) { most = q; to = k; } if (q < least) { least = q; from = k; } }
        if (from < 0 || to < 0) continue;
        const d = scene.devices.find((q) => q.id === x.id);
        held.push({ id: x.id, q: Math.min(most, -least), a: from, b: to, pmax: d ? S.fanPmax(d) : 100, scale: (k) => { for (const [set, f] of arr) set[f] *= k; } });
      }
      S.settleAir(s3, airFlows, held, cellVol);
      s3.enforce(); s3.gpuDirty = true;
      S.updateLeak(s3);
    }
    s3.weather = sim2.weather || s3.weather; s3.sunKey = '';
    sun3(s3);
  }

  // Sunlight on the building in 3D. w.sun watts fall on every m2 that faces the sun squarely.
  //  - An outside wall takes its share (by how squarely it faces the sun, and how dark it is): part
  //    of that soaks into the wall, the rest goes back to the outdoor air.
  //  - Glass passes its share, and an open window or door all of it. That light carries on down
  //    into the room along the sun's direction to where it lands: the floor (it warms the floor's
  //    heat store, which then warms the air), or the air beside a wall it meets first.
  // The roof and attic get their sun in the roof model.
  function sun3(s3) {
    const w = s3.weather || {}, { nx, ny, nz, h, sz, roomOf } = s3, cellVol = h * h * h;
    s3.solar.fill(0); s3.wallSun.fill(0); s3.massS.fill(0);
    let total = 0;
    const I = w.sun > 0 && s3.tgnd == null ? w.sun : 0, el = (w.sunHeight == null ? 35 : w.sunHeight) * Math.PI / 180;      // (no sun reaches a basement)
    if (I > 0 && el > 0 && s3.sunWalls) {
      const az = (w.sunAz == null ? 180 : w.sunAz) * Math.PI / 180, Sx = Math.sin(az) * Math.cos(el), Sy = -Math.cos(az) * Math.cos(el), Sz = Math.sin(el);
      const hOut = FILM_STILL + FILM_PER_SPEED * (w.wind || 0);
      // which way a face looks out: +1 when the room is on its low side, -1 the other way, 0 when it is not an outside face
      const facing = (a, b) => { const ia = roomOf[a] >= 0, ib = b >= 0 && roomOf[b] >= 0; return ia && !ib ? 1 : ib && !ia ? -1 : 0; };
      for (let m = 0; m < s3.wallN; m++) {
        const f = s3.sunWalls[m], dir = facing(s3.wallA[m], s3.wallB[m]);
        if (!dir || !(f.absorb > 0)) continue;
        const cos = dir * (f.isU ? Sx : Sy);
        if (cos <= 1e-9) continue;
        const P = f.absorb * I * cos * s3.wallArea[m], g = 2 / f.rs;
        s3.wallSun[m] = P * g / (g + hOut); total += P;
      }
      const NU = nx + 1;
      const blocked = (c0, c1) => {
        const i0 = c0 % nx, j0 = ((c0 / nx) | 0) % ny, k0 = (c0 / sz) | 0, i1 = c1 % nx, j1 = ((c1 / nx) | 0) % ny;
        if (i1 !== i0 && s3.fu[Math.max(i0, i1) + NU * (j0 + ny * k0)] === BLOCKED) return true;
        if (j1 !== j0 && s3.fv[i1 + nx * (Math.max(j0, j1) + (ny + 1) * k0)] === BLOCKED) return true;
        return false;
      };
      for (const f of s3.sunWin) {
        const dir = facing(f.a, f.b);
        if (!dir) continue;
        const cos = dir * (f.isU ? Sx : Sy);
        if (cos <= 1e-9) continue;
        const P = f.trans * I * cos * f.area, inside = dir > 0 ? f.a : f.b, room = roomOf[inside];
        let x = (inside % nx + 0.5) * h, y = (((inside / nx) | 0) % ny + 0.5) * h, z = (((inside / sz) | 0) + 0.5) * h, last = inside, to = -1, floor = false;
        const st = 0.5 * h;
        for (let n = 0; n < 400; n++) {
          x -= Sx * st; y -= Sy * st; z -= Sz * st;
          if (z <= 0) { floor = true; to = last % sz; break; }
          const c = s3.cellAt(x, y, z);
          if (c < 0 || roomOf[c] !== room || (c !== last && blocked(last, c))) { to = last; break; }
          last = c;
        }
        if (to < 0) to = last;
        if (floor && s3.massH[to] > 0) s3.massS[to] += P / cellVol; else s3.solar[to] += P / cellVol;
        total += P;
      }
    }
    s3.sunPower = total;
    void nz;
  }
  // The weather of the moment, taken from the flat solver object (which the layout code keeps up to date).
  function weather3(sim2, s3) {
    const w = sim2.weather || {};
    s3.tout = sim2.tout; s3.tAbove = sim2.tout; s3.tgnd = sim2.tgnd == null ? null : sim2.tgnd; s3.tBelow = s3.tFar; s3.humOut = sim2.humOut; s3.weather = w;
    s3.windSpeed = w.wind != null ? w.wind : s3.windSpeed || 0;
    const key = Math.round((w.sun || 0) / 5) + '|' + Math.round(w.sunAz || 0) + '|' + Math.round(w.sunHeight || 0) + '|' + Math.round((w.wind || 0) * 2);
    if (key !== s3.sunKey) { s3.sunKey = key; sun3(s3); }
  }

  // Fast-forward for 3D air, one cycle (as S.fastForward does for the flat model): set the
  // thermostats for the stretch ahead, run the air briefly while its mean flow is gathered, then
  // one long step. Returns the length to use for the next long step.
  const FF_SPIN3 = 10;
  function ffBegin3(scene, sim2, s3, Dt) { sim2.time = s3.time; S.applyWeather(scene, sim2); weather3(sim2, s3); S.control(s3, Dt + FF_SPIN3 * DT3, true); if (s3.redo) refresh3(scene, sim2, s3); s3.beginMean(); }
  function ffEnd3(s3, Dt) {
    s3.longStep(Dt);
    const ch = s3.stats.longChange, k = ch > 1e-9 ? Math.max(0.5, Math.min(1.5, 0.2 / ch)) : 1.5;
    return Math.max(S.FF_MIN, Math.min(S.FF_MAX, Dt * k));
  }
  function fastForward3(scene, sim2, s3, Dt) {
    ffBegin3(scene, sim2, s3, Dt);
    for (let k = 0; k < FF_SPIN3; k++) { s3.step(DT3); s3.addMean(); }
    return ffEnd3(s3, Dt);
  }

  // Start state: rooms at the indoor temperature, outdoors at the weather's, air at rest.
  function reset3(scene, sim2, s3) {
    s3.units = []; s3.hunits = []; s3.wallKeyT = null; s3.wallKeyW = null; s3.time = 0; s3.steps = 0;
    s3.massH.fill(0);
    rasterize3(scene, sim2, s3);
    const env = scene.env, wIn = psy.wFromRh(env.tinit, (env.rhIn == null ? 40 : env.rhIn) / 100);
    for (let c = 0; c < s3.n; c++) { const inside = s3.roomOf[c] >= 0; s3.T[c] = inside ? env.tinit : s3.tFar; s3.hum[c] = inside ? wIn : s3.humOut; }
    // an attic that is part of this air starts at the temperature the roof model settled it at, with outdoor air's moisture
    for (let z = 0; z < s3.atticCells.length; z++) { const t = sim2.planRoof && z < sim2.planRoof.zoneT.length ? sim2.planRoof.zoneT[z] : s3.tout; for (const c of s3.atticCells[z]) { s3.T[c] = t; s3.hum[c] = s3.humOut; } }
    s3.Tm.set(s3.T); s3.settleSoak(); s3.topJ.fill(0);
    // walls start at the steady temperature between the air on their two sides
    // (a basement's faces above the ground have the outdoor air beyond them)
    for (let m = 0; m < s3.wallN; m++) { const a = s3.wallA[m], b = s3.wallB[m]; s3.wallT[m] = b >= 0 ? 0.5 * (s3.T[a] + s3.T[b]) : s3.tgnd != null ? 0.5 * (s3.T[a] + s3.tout) : s3.T[a]; }
    s3.u.fill(0); s3.v.fill(0); s3.w.fill(0); s3.p.fill(0); s3.smoke.fill(0); s3.co2.fill(0); s3.spd.fill(0);
    s3.smokeActive = !!s3.hasSmokeSrc; s3.co2Active = !!s3.hasCo2Src;
    s3.enforce();
    S.updateLeak(s3);          // the leaks go by the indoor temperature just set
    s3.gpuDirty = true;
  }
  // Keep what the walls hold when the layout is edited while it runs.
  function refresh3(scene, sim2, s3) {
    const keep = new Map(), wet = new Map();
    if (s3.wallKeys) for (let m = 0; m < s3.wallN; m++) { keep.set(s3.wallKeys[m], s3.wallT[m]); if (s3.wallWa[m] > 0 || s3.wallWb[m] > 0) wet.set(s3.wallKeys[m], [s3.wallWa[m], s3.wallWb[m]]); }
    s3.wallKeyT = keep; s3.wallKeyW = wet;
    rasterize3(scene, sim2, s3);
  }
  // opts.gpu: run the every-cell work on the graphics card when the page can (gpu3.js)
  function create3(scene, sim2, opts) {
    const g = grid3(scene, sim2), s3 = new Sim3(g.nx, g.ny, g.nz, g.h);
    s3.f = g.f; s3.nzR = g.nzR;
    const G = typeof globalThis !== 'undefined' ? globalThis.AirGpu3 : null;
    if (opts && opts.gpu && G) s3.gpu = G.Gpu3.attach(s3);
    reset3(scene, sim2, s3);
    return s3;
  }

  // Copy the 3D air at one height into the flat solver object, which the flat picture, the
  // sensors and the panels read. z: height of the slice above the floor, m.
  function mirror(s3, sim2, z) {
    const { nx, ny, sz, h, f } = s3, nz = s3.nzR, n2x = sim2.nx, n2y = sim2.ny, NU3 = nx + 1, NU2 = n2x + 1;
    const k = Math.max(0, Math.min(nz - 1, Math.floor(z / h))), base = sz * k;
    const { T, spd, p, smoke, co2, hum } = s3;
    for (let j2 = 0; j2 < n2y; j2++) {
      const row3 = base + nx * Math.min(ny - 1, (j2 / f) | 0), row2 = n2x * j2;
      for (let i2 = 0; i2 < n2x; i2++) {
        const c3 = row3 + Math.min(nx - 1, (i2 / f) | 0), c2 = row2 + i2;
        sim2.T[c2] = T[c3]; sim2.spd[c2] = spd[c3]; sim2.p[c2] = p[c3]; sim2.hum[c2] = hum[c3];
        sim2.smoke[c2] = smoke[c3]; sim2.co2[c2] = co2[c3];
      }
    }
    // the sideways air speed, for the flat picture's flow lines
    const uk = (nx + 1) * ny * k, vk = nx * (ny + 1) * k;
    for (let j2 = 0; j2 < n2y; j2++) {
      const j3 = Math.min(ny - 1, (j2 / f) | 0);
      for (let i2 = 0; i2 <= n2x; i2++) {
        const g = i2 / f, i3 = Math.min(nx - 1, g | 0), a = g - i3;
        sim2.u[i2 + NU2 * j2] = (1 - a) * s3.u[uk + i3 + NU3 * j3] + a * s3.u[uk + i3 + 1 + NU3 * j3];
      }
    }
    for (let j2 = 0; j2 <= n2y; j2++) {
      const g = j2 / f, j3 = Math.min(ny - 1, g | 0), a = g - j3;
      for (let i2 = 0; i2 < n2x; i2++) {
        const i3 = Math.min(nx - 1, (i2 / f) | 0);
        sim2.v[i2 + n2x * j2] = (1 - a) * s3.v[vk + i3 + nx * j3] + a * s3.v[vk + i3 + nx * (j3 + 1)];
      }
    }
    sim2.time = s3.time; sim2.steps = s3.steps;
    sim2.stats.maxSpeed = s3.stats.maxSpeed; sim2.stats.iters = s3.stats.iters; sim2.stats.nsub = s3.stats.nsub;
    sim2.totalPower = s3.totalPower;
    sim2.smokeActive = s3.smokeActive; sim2.co2Active = s3.co2Active;
    sim2.units = s3.units; sim2.ducts = s3.ducts; sim2.ductNet = s3.ductNet; sim2.hunits = s3.hunits;
    sim2.stats.condense = s3.stats.condense;
    // water and frost on walls and glass, so the flat picture can show it: the most at any height
    const wet = sim2.wet, solid = sim2.solid;
    wet.fill(0);
    for (let m = 0; m < s3.wallN; m++) {
      const v = Math.max(s3.wallWa[m], s3.wallWb[m]);
      if (!(v > 0)) continue;
      for (const c3 of [s3.wallA[m], s3.wallB[m]]) {
        if (c3 < 0) continue;
        const i0 = (c3 % nx) * f, j0 = (((c3 / nx) | 0) % ny) * f;
        for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) { const c2 = i0 + a + n2x * (j0 + b); if (solid[c2] && wet[c2] < v) wet[c2] = v; }
      }
    }
  }

  // A room in 3D air: the flat numbers for its size and air flows, with temperatures and heat from the 3D air.
  function roomStats3(scene, sim2, s3, r) {
    const st = S.roomStats(scene, sim2, r), cells = s3.rooms[r];
    if (!st || !cells || !cells.length) return st;
    const { T, heat, hum, h, sz, roomOf } = s3, nz = s3.nzR, vol = h * h * h;
    let t = 0, q = 0, w = 0;
    for (let m = 0; m < cells.length; m++) { const c = cells[m]; t += T[c]; q += heat[c]; w += hum[c]; }
    const top = s3.roomLevels && r < s3.roomLevels.length ? s3.roomLevels[r] : nz, lay = s3.layerTemps(cells).slice(0, top);
    // through its walls, and up through its ceiling (to an attic that is part of this air, or to what the roof model says is above)
    let surf = 0, up = 0;
    for (let m = 0; m < s3.wallN; m++) {
      const a = s3.wallA[m], b = s3.wallB[m], ceil = s3.wallKind[m] === 1;
      if (roomOf[a] === r) { const x = s3.wallGa[m] * (T[a] - s3.wallT[m]); if (ceil) up -= x; else surf -= x; }
      if (b >= 0 && roomOf[b] === r) surf -= s3.wallGb[m] * (T[b] - s3.wallT[m]);
    }
    // down through the floor, and out with the air that leaks
    let down = 0, lk = 0, lf = 0, sUp = 0, sDown = 0, crawlW = 0;      // (sUp, sDown: through the floor between storeys, from the storey above and from the one below)
    const crawlOver = s3.crawl ? s3.crawl.over : null;      // (down to a crawl space of its own: the room's floor, not a storey below)
    for (let m = 0; m < cells.length; m++) {
      const c = cells[m], col = c % sz;
      if (s3.topCell[col] === c && s3.topG[col] > 0) up -= s3.topG[col] * (T[c] - s3.topT[col]);
      if (c < sz && s3.botG[c] > 0) down -= s3.botG[c] * (T[c] - s3.tBelow);
      if (s3.upG[col] > 0 && s3.upCell[col] === c) sUp -= s3.upG[col] * (T[c] - s3.upT[col]);
      if (c < sz && s3.dnG[c] > 0) { const x = s3.dnG[c] * (T[c] - s3.dnT[c]); if (crawlOver && crawlOver[c]) crawlW -= x; else sDown -= x; }
      const vn = s3.vent[c] + s3.mk[c];
      if (vn > 0) { lk -= vn * (T[c] - (s3.tLeak == null ? s3.tout : s3.tLeak)); lf += vn; }
    }
    return Object.assign(st, { temp: t / cells.length, hum: w / cells.length, heat: q * vol, surface: surf + up, ceilingLoss: up, floorLoss: down + crawlW, crawlLoss: crawlW, leakLoss: lk * AIR.rhoCp * vol, leakFlow: lf * vol, pressure: S.pressureAt(s3, cells[0]), crack: (() => { let q = 0; for (let m = 0; m < cells.length; m++) q += s3.crk[cells[m]]; return q * vol; })(),
      tempFloor: lay[0], tempCeil: lay[top - 1], layers: lay, sideLoss: 0, storeyUp: sUp, storeyDown: sDown });
  }

  // 3D air as S.joinStoreys wants it (its opts.view, for the storey whose air this is): the cells of a well are the
  // lowest cells of the columns it stands on (a hole in this storey's floor) or the highest ones under the ceiling
  // (a hole in the floor of the storey above).
  function view3(s3) {
    const { nx, ny, sz, f, h } = s3, n2x = nx * f;
    const cols = (cells) => { const seen = new Set(); for (const c of cells) { const i = Math.min(nx - 1, ((c % n2x) / f) | 0), j = Math.min(ny - 1, (((c / n2x) | 0) / f) | 0); seen.add(i + nx * j); } return [...seen]; };
    const top = (q) => (s3.colLevels && s3.colLevels[q] > 0 ? s3.colLevels[q] : s3.nzR) - 1;
    // (col, top: the column a cell of the plan stands in, and the highest cell of a column under its ceiling: for S.slabHeat)
    const col = (c) => Math.min(nx - 1, ((c % n2x) / f) | 0) + nx * Math.min(ny - 1, (((c / n2x) | 0) / f) | 0);
    return { o: s3, vol: h * h * h, floor: (cells) => cols(cells).filter((q) => s3.roomOf[q] >= 0), ceil: (cells) => cols(cells).map((q) => q + sz * top(q)).filter((c) => s3.roomOf[c] >= 0), col, top: (q) => q + sz * top(q) };
  }
  return { DT3, grid3, create3, reset3, refresh3, rasterize3, mirror, roomStats3, sun3, weather3, ffBegin3, ffEnd3, fastForward3, FF_SPIN3, view3 };
});

// Airflow Lab: wires the simulation, the editor, the chart and the panels together.
(function () {
  'use strict';
  const S = window.AirScene, S3 = window.AirScene3, Loads = window.AirLoads, WxFile = window.AirWeatherFile, Season = window.AirSeason, DT = S.SIM_DT, PALETTE = window.AirChart.PALETTE;
  const $ = (id) => document.getElementById(id);
  const BUDGET_MS = 11;                 // simulation time allowed per frame
  const STORE_KEY = 'airflowlab.scene.v1', PREF_KEY = 'airflowlab.prefs.v2', GUIDE_KEY = 'airflowlab.guideSeen.v2';
  const LAYERS = ['temp', 'speed', 'rh', 'smoke', 'co2', 'pressure'];
  const LAYER_LABEL = { temp: 'Temperature', speed: 'Air speed', smoke: 'Smoke', co2: 'CO₂', pressure: 'Pressure', rh: 'Humidity' };
  const QS = ['temp', 'speed', 'rh', 'co2', 'smoke'];   // what a sensor measures
  const psy = S.psy;

  const state = {
    scene: null, sim: null, playing: true, speed: 1, tool: 'select', sel: null,
    layer: 'temp', particles: true, labels: true, units: 'us', noteHidden: false,
    view: { x: 0, y: 0, scale: 60 }, range: { auto: true, lo: 0, hi: 30 },
    toolOpts: { wallMat: 'insulated', wallTU: 2, wallR: null, angle: 0, glazing: 'double', winU: null, winShgc: null, duct: { size: 0, kind: 'metal', ins: 'r6', where: 'auto' } },
    cursor: null, dirty: false, chartQ: 'temp', dockOpen: false, dims: true, ff: false,
    show: 'plan', view3d: false, cutView: false,     // which view of the layout is on screen: 'plan', 'side' or '3d'
    sim3: null, slice: 1.5,     // 3D air (when the layout asks for it), and the height of the slice the flat picture shows, m
    roofShow: 'ghost',          // how a roof is drawn: 'ghost' (see-through), 'solid' or 'off'
    shadows: true,              // shadows in the 3D view
    cloud: true,                // 3D air drawn through the rooms in the 3D view
    ceilingShow: true,          // in the 3D view, a see-through ceiling over the rooms (ducts run above it)
    folded: {},                 // groups of the list of things on the left that are folded shut
    wallsFade: true,            // in the 3D view, walls between the eye and the rooms turn to glass when seen from the side
    gpu3: true,                 // run 3D air on the graphics card when the browser can
    level: 'advanced',          // how much of the page is shown: 'simple' (the basics) or 'advanced' (everything)
  };
  const undoStack = [], redoStack = [];
  let lastCommitted = '';
  let acc = 0, rateEma = 0, stepMsEma = 0, lastFrame = 0, lastReadout = 0, lastTotals = 0, lastFit = 0;
  let liveSel = null;        // refreshes the live numbers of the selection panel
  let elecW = 0, energyJ = 0;
  const ff = { dt: 5, spin: -1 };   // fast-forward: length of the next long step, and where the cycle is

  // --- units -----------------------------------------------------------------
  const us = () => state.units === 'us';
  const same = (v) => v;
  const CONV = {
    temp: () => us() ? { unit: '°F', to: (c) => c * 1.8 + 32, from: (f) => (f - 32) / 1.8, step: 1, d: 1 } : { unit: '°C', to: same, from: same, step: 0.5, d: 1 },
    speed: () => us() ? { unit: 'fpm', to: (v) => v * 196.85, from: (v) => v / 196.85, step: 10, d: 0 } : { unit: 'm/s', to: same, from: same, step: 0.1, d: 2 },
    wind: () => us() ? { unit: 'mph', to: (v) => v * 2.23694, from: (v) => v / 2.23694, step: 0.5, d: 1 } : { unit: 'm/s', to: same, from: same, step: 0.1, d: 1 },
    small: () => us() ? { unit: 'in', to: (m) => m / 0.0254, from: (v) => v * 0.0254, step: 4, d: 0 } : { unit: 'm', to: same, from: same, step: 0.1, d: 2 },
    height: () => us() ? { unit: 'ft', to: (m) => m / 0.3048, from: (v) => v * 0.3048, step: 0.5, d: 1 } : { unit: 'm', to: same, from: same, step: 0.1, d: 1 },
    flow: () => us() ? { unit: 'CFM', to: (q) => q * 2118.88, from: (v) => v / 2118.88, step: 10, d: 0 } : { unit: 'L/s', to: (q) => q * 1000, from: (v) => v / 1000, step: 10, d: 0 },
    heat: () => us() ? { unit: 'BTU/h', to: (w) => Math.round(w * 3.412142 / 10) * 10, from: (v) => v / 3.412142, step: 500, d: 0 } : { unit: 'W', to: same, from: same, step: 100, d: 0 },
    watts: () => ({ unit: 'W', to: same, from: same, step: 50, d: 0 }),
    moist: () => us() ? { unit: 'lb/h', to: (v) => v * 7936.64, from: (v) => v / 7936.64, step: 0.05, d: 2 } : { unit: 'g/h', to: (v) => v * 3.6e6, from: (v) => v / 3.6e6, step: 10, d: 0 },
    pct: () => ({ unit: '%', to: same, from: same, step: 5, d: 0 }),
    // water a dehumidifier or humidifier handles (stored in kg/s): pints a day, or litres a day
    waterDay: () => us() ? { unit: 'pints/day', to: (v) => v * 86400 / 0.4732, from: (v) => v * 0.4732 / 86400, step: 5, d: 0 } : { unit: 'L/day', to: (v) => v * 86400, from: (v) => v / 86400, step: 1, d: 1 },
    // snow depth (stored in metres), snowfall (metres of snow an hour), rain (mm an hour)
    snow: () => us() ? { unit: 'in', to: (m) => m / 0.0254, from: (v) => v * 0.0254, step: 1, d: 1 } : { unit: 'cm', to: (m) => m * 100, from: (v) => v / 100, step: 1, d: 0 },
    snowRate: () => us() ? { unit: 'in/h', to: (m) => m / 0.0254, from: (v) => v * 0.0254, step: 0.5, d: 1 } : { unit: 'cm/h', to: (m) => m * 100, from: (v) => v / 100, step: 1, d: 1 },
    // sunlight: BTU per hour per square foot, or watts per square metre
    sun: () => us() ? { unit: 'BTU/h·ft²', to: (w) => w * 0.317, from: (v) => v / 0.317, step: 10, d: 0 } : { unit: 'W/m²', to: same, from: same, step: 50, d: 0 },
    // a difference in temperature (a swing), not a temperature
    swing: () => us() ? { unit: '°F', to: (k) => k * 1.8, from: (v) => v / 1.8, step: 1, d: 0 } : { unit: '°C', to: same, from: same, step: 1, d: 1 },
    rainRate: () => us() ? { unit: 'in/h', to: (mm) => mm / 25.4, from: (v) => v * 25.4, step: 0.05, d: 2 } : { unit: 'mm/h', to: same, from: same, step: 1, d: 1 },
  };
  const plain = (unit, step, d) => ({ unit, to: same, from: same, step, d });
  // insulation: an R-value (ft2.F.h/BTU, or m2.K/W) and a U-factor (BTU/h.ft2.F, or W/m2.K)
  CONV.rvalue = () => (us() ? { unit: 'R', to: (r) => r * 5.678, from: (v) => v / 5.678, step: 1, d: 1 } : { unit: 'm²K/W', to: same, from: same, step: 0.1, d: 2 });
  CONV.uvalue = () => (us() ? { unit: '', to: (u) => u / 5.678, from: (v) => v * 5.678, step: 0.01, d: 2 } : { unit: 'W/m²K', to: same, from: same, step: 0.05, d: 2 });
  // A figure typed over the usual one: kept, unless it reads the same as the usual one in the box (then the usual one is used again).
  const typedOr = (k, v, usual) => (k.to(v).toFixed(k.d) === k.to(usual).toFixed(k.d) ? null : v);
  // Sizes of small things (inches or metres) that step by a given length on the grid.
  const smallConv = (stepM) => Object.assign(CONV.small(), { step: us() ? Math.max(1, Math.round(stepM / 0.0254)) : stepM });
  // The layout lives on the grid that matches the units: feet for US units, metres otherwise.
  const wantGrid = () => (us() ? 'ft' : 'm');
  const newWallT = () => S.wallThicknesses(state.scene)[state.toolOpts.wallTU - 1];
  // Devices are a whole, even number of cells wide so they sit squarely on the grid.
  const evenCells = (v) => { const g = 2 * state.scene.dx; return Math.round(Math.max(g, Math.round(v / g) * g) * 1e4) / 1e4; };
  const commas = (n) => Math.round(n).toLocaleString('en-US');
  const fmt = {
    temp(c, d) { const k = CONV.temp(); return k.to(c).toFixed(d == null ? 1 : d) + ' ' + k.unit; },
    speed(v) { const k = CONV.speed(); return k.to(v).toFixed(k.d) + ' ' + k.unit; },
    flow(q) { const k = CONV.flow(); return commas(k.to(q)) + ' ' + k.unit; },
    wind(v) { const k = CONV.wind(); return k.to(v).toFixed(k.d) + ' ' + k.unit; },
    power(w) { return Math.abs(w) >= 1000 ? (w / 1000).toFixed(2) + ' kW' : Math.round(w) + ' W'; },
    // heating or cooling rate: BTU/h in US units
    heat(w) { return us() ? commas(Math.round(w * 3.412142 / 10) * 10) + ' BTU/h' : fmt.power(w); },
    area(m2) { return us() ? commas(m2 * 10.7639) + ' sq ft' : m2.toFixed(1) + ' m²'; },
    volume(m3) { return us() ? commas(m3 * 35.3147) + ' cu ft' : m3.toFixed(1) + ' m³'; },
    rvalue(rsi) { return us() ? 'R-' + (rsi * 5.678).toFixed(1) : 'R ' + rsi.toFixed(2) + ' m²K/W'; },
    uvalue(u) { return us() ? 'U-' + (u / 5.678).toFixed(2) : u.toFixed(2) + ' W/m²K'; },
    // 3.25 m, or 10′ 8″
    len(m) {
      if (!us()) return (Math.round(m * 100) / 100) + ' m';
      const tot = Math.round(Math.abs(m) / 0.0254), ft = Math.floor(tot / 12), inch = tot % 12;
      return (m < 0 && tot ? '-' : '') + (ft ? ft + '′' : '') + (inch || !ft ? (ft ? ' ' : '') + inch + '″' : '');
    },
    thick(m) { return us() ? Math.round(m / 0.0254) + ' in' : Math.round(m * 100) + ' cm'; },
    // the size of a cell: whole feet where it is that (1 ft, 2 ft), else inches; or cm
    cell(m) { const inch = Math.round(m / 0.0254); return us() ? (inch >= 12 && inch % 12 === 0 ? inch / 12 + ' ft' : inch + ' in') : Math.round(m * 100) + ' cm'; },
    time(s) {
      const m = Math.floor(s / 60), h = Math.floor(m / 60), ss = String(Math.floor(s % 60)).padStart(2, '0'), mm = String(m % 60).padStart(2, '0');
      if (h >= 24) return Math.floor(h / 24) + 'd ' + String(h % 24).padStart(2, '0') + ':' + mm + ':' + ss;
      return h ? h + ':' + mm + ':' + ss : m + ':' + ss;
    },
    sun(w) { const k = CONV.sun(); return k.to(w).toFixed(0) + ' ' + k.unit; },
    // duct sizes, duct pressures (inches of water column, or pascals) and friction per length
    duct(m) { return us() ? Math.round(m / 0.0254) + ' in' : Math.round(m * 200) * 5 + ' mm'; },
    press(pa) { return us() ? (pa / 249.089).toFixed(Math.abs(pa) < 25 ? 3 : 2) + ' in. w.c.' : (Math.abs(pa) < 10 ? pa.toFixed(1) : Math.round(pa)) + ' Pa'; },
    frict(paPerM) { return us() ? (paPerM * 30.48 / 249.089).toFixed(3) + ' in. w.c. per 100 ft' : paPerM.toFixed(2) + ' Pa/m'; },
    // time of day in a day-and-night run
    clock(hour, day) { const h = Math.floor(hour), m = String(Math.floor((hour - h) * 60)).padStart(2, '0'); return (day > 1 ? 'day ' + day + ', ' : '') + ((h + 11) % 12 + 1) + ':' + m + (h < 12 ? ' am' : ' pm'); },
    // a thin layer: inches, or millimetres and centimetres
    depth(m) { return us() ? (m / 0.0254).toFixed(m < 0.0254 ? 2 : 1) + ' in' : (m < 0.01 ? (m * 1000).toFixed(1) + ' mm' : (m * 100).toFixed(1) + ' cm'); },
    // water: ounces and pounds, or grams and kilograms
    mass(kg) { return us() ? (kg < 0.4536 ? (kg * 35.274).toFixed(1) + ' oz' : (kg * 2.2046).toFixed(1) + ' lb') : (kg < 1 ? Math.round(kg * 1000) + ' g' : kg.toFixed(2) + ' kg'); },
    // a sensor quantity
    q(q, v) {
      if (v !== v) return '–';
      return q === 'temp' ? fmt.temp(v) : q === 'speed' ? fmt.speed(v) : q === 'rh' ? Math.round(v) + ' %' : q === 'co2' ? commas(v) + ' ppm' : v.toFixed(2) + ' g/m³';
    },
  };

  // --- view ------------------------------------------------------------------
  const canvas = $('view'), stage = $('stage');
  const renderer = new window.AirRender.Renderer(canvas);
  const chart = new window.AirChart.LineChart($('chart'), $('chartTip'));
  function toWorld(sx, sy) { const v = state.view; return { x: v.x + sx / v.scale, y: v.y + sy / v.scale }; }
  function fitScale() {
    const W = S.sceneW(state.scene), H = S.sceneH(state.scene);
    return Math.max(5, Math.min((renderer.cssW - 40) / W, (renderer.cssH - 56) / H));
  }
  function fitView() {
    const W = S.sceneW(state.scene), H = S.sceneH(state.scene), v = state.view;
    v.scale = fitScale();
    v.x = -(renderer.cssW / v.scale - W) / 2;
    v.y = -(renderer.cssH / v.scale - H) / 2;
    lastFit = v.scale;
    renderer.viewChanged();
  }
  function zoomAt(sx, sy, factor) {
    const v = state.view, p = toWorld(sx, sy), base = fitScale();
    v.scale = Math.max(base * 0.5, Math.min(base * 12, v.scale * factor));
    v.x = p.x - sx / v.scale; v.y = p.y - sy / v.scale;
    renderer.viewChanged();
  }
  // If the view still shows the whole field, keep it fitted when the window changes size.
  const userMovedView = () => Math.abs(state.view.scale - lastFit) > 1e-6;
  new ResizeObserver(() => {
    const r = stage.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const first = renderer.cssW <= 1;
    renderer.resize(r.width, r.height);
    if (view3d) view3d.resize(r.width, r.height);
    if (cutView) cutView.resize(r.width, r.height);
    $('legend').classList.toggle('compact', r.height < 440);
    if (state.scene) { if (first || !userMovedView()) fitView(); else renderer.viewChanged(); }
  }).observe(stage);
  new ResizeObserver(() => {
    const r = $('dockBody').getBoundingClientRect();
    if (r.width > 2 && r.height > 2) chart.resize(r.width, r.height);
  }).observe($('dockBody'));

  // --- recording sensor readings ----------------------------------------------
  // What the chart keeps. Each kept reading stands for a stretch of time (half a second at first, longer as a run
  // gets long): it is the AVERAGE over that stretch, with the lowest and highest in it kept beside it (e.tempLo,
  // e.tempHi and so on), so something that swings faster than the readings are kept (a heat pump turning on and
  // off) still shows as a band, not as whichever instants happened to be caught.
  const rec = { interval: 0.5, next: 0, t: [], data: new Map(), room: [], out: [], lastDraw: 0, acc: new Map(), accAt: null, slow: new Map() };
  function recReset() { rec.interval = 0.5; rec.next = 0; rec.t = []; rec.data = new Map(); rec.room = []; rec.out = []; rec.acc = new Map(); rec.accAt = null; rec.slow = new Map(); energyJ = 0; chartRefresh(true); }
  // every step: add what each sensor reads now to the stretch being gathered, weighted by the time since the last look
  function recGather() {
    const now = state.sim.time, w = rec.accAt == null ? 0 : Math.max(0, now - rec.accAt);
    rec.accAt = now;
    for (const d of sensors()) {
      // a room sensor's own temperature moves on by the time that has passed
      if (d.reads === 'room' && !S.inAttic(state.scene, d, state.sim)) rec.slow.set(d.id, S.sensorFollow(rec.slow.get(d.id), sensorNow(d, 'temp'), sensorSurface(d), w));
      let a = rec.acc.get(d.id);
      if (!a) { a = {}; for (const q of QS) a[q] = { s: 0, w: 0, lo: Infinity, hi: -Infinity }; rec.acc.set(d.id, a); }
      for (const q of QS) { const v = sensorRead(d, q); if (v !== v) continue; const g = a[q]; g.s += v * w; g.w += w; if (v < g.lo) g.lo = v; if (v > g.hi) g.hi = v; }
    }
  }
  const sensors = () => state.scene.devices.filter((d) => d.kind === 'sensor').sort((a, b) => a.slot - b.slot);
  // What a sensor shows: the air where it sits, or for one set to read like a room sensor, its slower temperature
  // (rec.slow, kept up to date while the model runs; see S.SENSOR_READS).
  function sensorRead(d, q) {
    if (q === 'temp' && d.reads === 'room' && !S.inAttic(state.scene, d, state.sim)) { const v = rec.slow.get(d.id); return v != null && v === v ? v : S.sensorFollow(null, sensorNow(d, q), sensorSurface(d), 0); }
    return sensorNow(d, q);
  }
  // the ceiling height the 3D air has where a thing stands: its own room's
  const depth3 = (s3, d) => { const i = Math.floor(d.x / s3.h), j = Math.floor(d.y / s3.h); return (s3.colLevels && i >= 0 && j >= 0 && i < s3.nx && j < s3.ny ? s3.colLevels[i + s3.nx * j] : s3.nzR) * s3.h; };
  // the height the wall an opening is in gives it: the ceiling of the lower room beside it
  const openHigh = (o) => { const sc = state.scene, w = S.wallById(sc, o.wall); if (!w || !state.sim.tall) return sc.depth; const run = S.wallProfile(sc, state.sim, w).find((p) => o.pos >= p.s0 && o.pos <= p.s1); return run ? run.low : sc.depth; };
  // the surfaces of the room a sensor is in (their mean temperature), or null
  function sensorSurface(d) {
    const sim = state.sim, s3 = state.sim3;
    if (s3) { const sp = S.deviceSpan(d, depth3(s3, d)); return S.roomSurfaceT(s3, s3.cellAt(d.x, d.y, (sp[0] + sp[1]) / 2)); }
    return S.roomSurfaceT(sim, sim.cellAt(d.x, d.y));
  }
  function sensorNow(d, q) {
    const sim = state.sim, s3 = state.sim3;
    const read3 = (c) => (q === 'temp' ? s3.T[c] : q === 'rh' ? 100 * psy.rhOf(s3.T[c], s3.hum[c]) : q === 'speed' ? s3.spd[c] : q === 'co2' ? 420 + s3.co2[c] : s3.smoke[c]);
    if (S.inAttic(state.scene, d, state.sim)) {
      const R = sim.planRoof;
      if (s3 && R && R.airy) {
        // the attic is part of the 3D air: the sensor reads the air where it sits
        const sp = S.deviceSpan(d, depth3(s3, d)), c = s3.cellAt(d.x, d.y, (sp[0] + sp[1]) / 2);
        if (c >= 0 && s3.roomOf[c] >= s3.atticBase) return read3(c);
      }
      // otherwise the attic's air has one temperature, which is all the roof model keeps
      const z = R ? R.zoneAt(d.x, d.y) : -1;
      return q === 'temp' && R ? (z >= 0 ? R.zoneT[z] : R.tempAbove(d.x, d.y)) : NaN;
    }
    if (s3) {
      // 3D air: at the sensor's own height
      const sp = S.deviceSpan(d, depth3(s3, d)), c = s3.cellAt(d.x, d.y, (sp[0] + sp[1]) / 2);
      if (c < 0) return NaN;
      return read3(c);
    }
    // A sensor sits where four cells meet: it reads the air of those cells (not a wall beside it).
    const h = sim.dx / 2;
    let n = 0, t = 0, w = 0, sp = 0, c2 = 0, sm = 0;
    for (const [ox, oy] of [[-h, -h], [h, -h], [-h, h], [h, h]]) {
      const c = sim.cellAt(d.x + ox, d.y + oy);
      if (c < 0 || sim.solid[c]) continue;
      n++; t += sim.T[c]; w += sim.hum[c]; sp += sim.spd[c]; c2 += sim.co2[c]; sm += sim.smoke[c];
    }
    if (!n) { const c = sim.cellAt(d.x, d.y); return q === 'temp' && c >= 0 ? sim.T[c] : NaN; }
    return q === 'temp' ? t / n : q === 'rh' ? 100 * psy.rhOf(t / n, w / n) : q === 'speed' ? sp / n : q === 'co2' ? 420 + c2 / n : sm / n;
  }
  function recSample() {
    const list = sensors();
    rec.t.push(state.sim.time);
    for (const d of list) {
      let e = rec.data.get(d.id);
      if (!e) { e = {}; for (const q of QS) for (const k of [q, q + 'Lo', q + 'Hi']) e[k] = new Array(rec.t.length - 1).fill(NaN); rec.data.set(d.id, e); }
      const a = rec.acc.get(d.id);
      for (const q of QS) {
        const now = sensorRead(d, q), g = a && a[q];
        if (g && g.hi >= g.lo) { e[q].push(g.w > 0 ? g.s / g.w : now); e[q + 'Lo'].push(g.lo); e[q + 'Hi'].push(g.hi); }
        else { e[q].push(now); e[q + 'Lo'].push(now); e[q + 'Hi'].push(now); }
      }
    }
    rec.acc = new Map();
    for (const id of rec.data.keys()) if (!list.some((d) => d.id === id)) rec.data.delete(id);
    const avg = roomAverage(state.sim);
    rec.room.push(avg.enclosed ? avg.value : NaN);
    rec.out.push(state.sim.tout);
    if (rec.t.length > 2400) {   // long run: two neighbouring readings become one that stands for both, and readings are kept half as often
      const half = (a) => a.filter((_, i) => i % 2 === 0);
      const pair = (a, how) => { const out = []; for (let i = 0; i < a.length; i += 2) { const x = a[i], y = i + 1 < a.length ? a[i + 1] : NaN; out.push(x !== x ? y : y !== y ? x : how(x, y)); } return out; };
      rec.t = half(rec.t); rec.room = half(rec.room); rec.out = half(rec.out);
      for (const e of rec.data.values()) for (const q of QS) { e[q] = pair(e[q], (x, y) => (x + y) / 2); e[q + 'Lo'] = pair(e[q + 'Lo'], Math.min); e[q + 'Hi'] = pair(e[q + 'Hi'], Math.max); }
      rec.interval *= 2;
    }
  }
  function chartSeries() {
    const q = state.chartQ, out = [];
    for (const d of sensors()) { const e = rec.data.get(d.id); if (e) out.push({ name: d.name, color: PALETTE[d.slot % PALETTE.length], values: e[q], lo: e[q + 'Lo'], hi: e[q + 'Hi'], id: d.id }); }
    if (q === 'temp' && out.length && rec.room.some((v) => v === v)) out.push({ name: 'Rooms', color: '#c3c2b7', values: rec.room, dash: true });
    // when the weather changes through the run, the outdoor air is worth seeing beside the rooms
    if (q === 'temp' && out.length && (state.scene.env.weather || {}).mode !== 'steady') out.push({ name: 'Outdoors', color: '#7f8c9b', values: rec.out, dash: true });
    return out;
  }
  function chartRefresh(force) {
    const now = performance.now();
    if (!force && now - rec.lastDraw < 300) return;
    rec.lastDraw = now;
    const list = state.scene ? sensors() : [], q = state.chartQ, series = state.scene ? chartSeries() : [];
    $('chartEmpty').hidden = list.length > 0;
    const k = q === 'temp' ? CONV.temp() : q === 'speed' ? CONV.speed() : plain(q === 'co2' ? 'ppm' : q === 'rh' ? '% humidity' : 'g/m³', 1, 2);
    if (state.dockOpen) {
      chart.setData({
        t: rec.t, series, toUser: k.to, fmt: (v) => fmt.q(q, v), fmtTime: fmt.time, unit: k.unit,
        floor: q === 'speed' || q === 'smoke' || q === 'rh' ? 0 : null,
        minSpan: q === 'temp' ? 2 : q === 'speed' ? k.to(0.1) : q === 'co2' ? 50 : q === 'rh' ? 5 : 0.05,
      });
    }
    // legend: every line by name with its latest reading
    const lg = $('chartLegend'); lg.textContent = '';
    for (const s of series) {
      const item = el('span'), key = el('i'); key.style.borderTopColor = s.color; if (s.dash) key.style.borderTopStyle = 'dashed';
      const v = s.values.length ? s.values[s.values.length - 1] : NaN;
      item.append(key, document.createTextNode(s.name + '  ' + fmt.q(q, v))); lg.append(item);
    }
  }
  function setDock(open) {
    state.dockOpen = open;
    $('dock').classList.toggle('closed', !open);
    $('dockToggle').setAttribute('aria-expanded', String(open));
    savePrefs(); chartRefresh(true);
  }
  function setChartQ(q) { state.chartQ = q; setSeg($('chartChips'), 'q', q); savePrefs(); chartRefresh(true); }
  function saveCsv() {
    const list = sensors();
    if (!list.length || !rec.t.length) { toast('There are no sensor readings to save yet.'); return; }
    const kt = CONV.temp(), ks = CONV.speed();
    const head = ['time_s'];
    for (const d of list) head.push(d.name + ' temperature ' + kt.unit, d.name + ' air speed ' + ks.unit, d.name + ' humidity %', d.name + ' CO2 ppm', d.name + ' smoke g/m3');
    const rows = [head.join(',')], num = (v, d) => (v === v ? v.toFixed(d) : '');
    for (let i = 0; i < rec.t.length; i++) {
      const row = [rec.t[i].toFixed(1)];
      for (const d of list) { const e = rec.data.get(d.id); if (!e) { row.push('', '', '', '', ''); continue; } row.push(num(kt.to(e.temp[i]), 2), num(ks.to(e.speed[i]), ks.d + 1), num(e.rh[i], 1), num(e.co2[i], 0), num(e.smoke[i], 3)); }
      rows.push(row.join(','));
    }
    download(rows.join('\r\n'), 'text/csv', fileBase() + '-sensors.csv');
  }

  // --- scene lifecycle -------------------------------------------------------
  // 3D air for a floor plan that asks for it. The flat solver object then only carries the slice.
  function make3() {
    const sc = state.scene;
    state.sim3 = sc.air3d && sc.mode === 'plan' ? S3.create3(sc, state.sim, { gpu: state.gpu3 }) : null;
    if (state.sim3) {
      state.slice = Math.min(state.slice, state.sim3.nzR * state.sim3.h - 0.05);
      S3.mirror(state.sim3, state.sim, state.slice);
    } else if (state.sim.planRoof) state.sim.planRoof.airy = false;      // (the attic goes back to one temperature, kept by the roof model)
    ff.spin = -1;        // (a fast-forward cycle that was under way belonged to the air that was just replaced)
    if (view3d) view3d.dirty = true;
  }
  function makeSim() {
    state.sim = S.createSim(state.scene);
    make3();
    renderer.setSim(state.sim);
    acc = 0; ff.dt = 5; ff.spin = -1; recReset();
  }
  function loadScene(scene) {
    const picture = scene && typeof scene.blueprintImage === 'string' && /^data:image\//.test(scene.blueprintImage) ? scene.blueprintImage : '';
    const year = scene && scene.weatherYear ? WxFile.unpackYear(scene.weatherYear) : null;      // (a saved file carries its year of weather)
    if (year) keepWeather(year);
    { const k = scene && scene.keptVersion ? Compare.cleanKept(scene.keptVersion) : null; if (k) { kept.v = k; kept.looked = true; storeKept(true); } }      // (and the version kept with it)
    state.scene = S.normalize(scene);
    S.convertGrid(state.scene, wantGrid());
    adoptBlueprint(picture);
    state.sel = null; state.multi = null; state.dirty = false; state.noteHidden = false;
    undoStack.length = 0; redoStack.length = 0;
    lastCommitted = JSON.stringify(state.scene);
    makeSim();
    if (renderer.cssW > 1) fitView();
    autosave();
    if (app.editor) setShow(state.show === '3d' ? '3d' : mainView());
    refreshAll();
    setDock(sensors().length > 0);   // the chart opens for layouts that have sensors
  }
  function resetSim() {
    S.resetState(state.scene, state.sim);
    S.resetStoreys(state.scene, state.sim);      // (every storey's air, not only the one shown)
    make3();
    state.dirty = false; acc = 0; ff.dt = 5; ff.spin = -1;
    renderer.clearTrails(); renderer.resetRanges(); renderer.wallsDirty = true;
    recReset();
  }
  let view3d = null, cutView = null;         // the 3D view and the side cut (made once the page is wired up)
  function markDirty() { state.dirty = true; renderer.wallsDirty = true; if (view3d) view3d.dirty = true; }
  function autosave() { try { localStorage.setItem(STORE_KEY, lastCommitted); } catch (e) { /* storage may be off */ } }
  function savePrefs() {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({ units: state.units, layer: state.layer, particles: state.particles, labels: state.labels, dims: state.dims, chartQ: state.chartQ, dockOpen: state.dockOpen, view3d: state.view3d, roofShow: state.roofShow, gpu3: state.gpu3, shadows: state.shadows, cloud: state.cloud, wallsFade: state.wallsFade, ceiling: state.ceilingShow, folded: state.folded, sheet: reportOpt.sheet, level: state.level }));
    } catch (e) { /* ignore */ }
  }
  // Call after any finished change to the layout.
  function commit() {
    const now = JSON.stringify(state.scene);
    if (now === lastCommitted) return;
    undoStack.push(lastCommitted); if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    lastCommitted = now;
    markDirty(); autosave(); refreshAll(); chartRefresh(true);
  }
  function restore(json) {
    const prev = state.scene;
    state.scene = JSON.parse(json);
    if (S.gridOf(state.scene) !== wantGrid()) { S.convertGrid(state.scene, wantGrid()); json = JSON.stringify(state.scene); }
    lastCommitted = json;
    const other = S.storeyNow(prev) !== S.storeyNow(state.scene) || S.storeyCount(prev) !== S.storeyCount(state.scene);
    const sim = prev.dx !== state.scene.dx || prev.nx !== state.scene.nx || prev.mode !== state.scene.mode ? null : S.adoptScene(prev, state.sim, state.scene);
    if (prev.dx !== state.scene.dx || prev.nx !== state.scene.nx || (!sim && prev.mode === state.scene.mode)) makeSim();
    else if (prev.mode !== state.scene.mode) { state.sel = null; state.multi = null; resetSim(); }
    else {
      // (every storey keeps the air it has; when another storey is shown, its own solver object is the one that is drawn)
      if (other) { state.sel = null; state.multi = null; if (app.editor) app.editor.cancel(true); }
      if (sim !== state.sim) liveSim(sim);
      markDirty();
    }
    if (state.multi) { state.multi = state.multi.filter(itemOf); if (state.multi.length < 2) state.multi = null; }
    if (state.sel && state.sel.type !== 'room' && !getSelected()) state.sel = state.multi ? state.multi[0] : null;
    if (state.show === 'plan' && state.scene.mode !== 'plan') setShow('side');
    autosave(); refreshAll(); chartRefresh(true);
  }
  // Switching units also moves the layout to the matching grid, cell for cell,
  // so the running air carries on undisturbed.
  function setUnits(u) {
    if (u === state.units) return;
    state.units = u;
    const k = S.convertGrid(state.scene, wantGrid());
    if (k !== 1) {
      state.sim.dx = state.scene.dx;
      lastCommitted = JSON.stringify(state.scene);
      const v = state.view;
      v.scale /= k; v.x *= k; v.y *= k; lastFit /= k;
      if (state.sel && state.sel.type === 'room') { state.sel.x *= k; state.sel.y *= k; }
      renderer.rescale(k);
      markDirty(); autosave();
    }
    savePrefs(); refreshAll(); renderToolOpts(); updateReadouts(true); chartRefresh(true);
  }
  function undo() { if (undoStack.length) { redoStack.push(lastCommitted); restore(undoStack.pop()); } }
  function redo() { if (redoStack.length) { undoStack.push(lastCommitted); restore(redoStack.pop()); } }

  // --- storeys ---------------------------------------------------------------------
  // Every storey's air runs all the time, each in a solver object of its own (S.storeySims); the page draws the one of
  // the storey shown. liveSim makes another solver object the one that is drawn and stepped here.
  function liveSim(sim) {
    if (!sim || sim === state.sim) return;
    state.sim = sim;
    make3();
    renderer.setSim(sim);
    acc = 0; ff.spin = -1; recReset();
    renderer.clearTrails(); renderer.resetRanges(); renderer.wallsDirty = true;
  }
  // The storey shown has changed (another one was picked, one was added or taken away): nothing stays picked. The
  // air of every storey carries on. Picking a storey is not an undo step of its own.
  function storeyChanged() {
    state.sel = null; state.multi = null;
    if (app.editor) app.editor.cancel(true);
    lastCommitted = JSON.stringify(state.scene);
    markDirty(); autosave(); refreshAll(); chartRefresh(true);
    setDock(state.dockOpen && sensors().length > 0);
    if (state.show === 'plan' && renderer.cssW > 1) renderer.wallsDirty = true;
  }
  function showStorey(k) {
    const sc = state.scene;
    if (S.storeyCount(sc) < 2 || k === S.storeyNow(sc) || !(k >= 0 && k < S.storeyCount(sc))) return;
    if (state.dirty) { S.rasterize(sc, state.sim); state.dirty = false; }
    liveSim(S.switchStorey(sc, state.sim, k));
    storeyChanged();
  }
  function addStorey() {
    const sc = state.scene;
    if (sc.mode !== 'plan') return;
    if (S.storeyCount(sc) >= S.STOREYS_MOST) { toast('A building here has ' + S.STOREYS_MOST + ' storeys at most.', 4000); return; }
    if (state.dirty) { S.rasterize(sc, state.sim); state.dirty = false; }
    // it starts with the outside walls of the top storey
    const sts = S.storeySims(sc, state.sim), top = sts[sts.length - 1], ids = new Set();
    for (const rm of Loads.takeoff(sc, state.sim)) if ((rm.storey || 0) === top.k) for (const q of rm.pieces) if (!q.above) ids.add(q.wall);
    const walls = top.scene.walls.filter((w) => ids.has(w.id));
    if (!walls.length) { toast('Draw the rooms of this storey first: a new storey starts with the outside walls of the one under it.', 5000); return; }
    undoStack.push(lastCommitted); if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    const was = S.storeyNow(sc);
    S.addStorey(sc, walls);
    // (the new storey gets a solver object of its own; the one that was shown keeps its air)
    const added = S.storeyNow(sc);
    S.showStorey(sc, was);
    liveSim(S.switchStorey(sc, state.sim, added));
    storeyChanged();
    toast(S.storeyName(sc, S.storeyNow(sc)) + ' added, with the outside walls of the storey under it. Draw its rooms, windows and equipment.', 6000);
  }
  // Put a basement under the building: a new lowest storey, in the ground, with the outside walls of the storey over
  // it in poured concrete. It gets a solver object of its own; every other storey keeps its air.
  function addBasement() {
    const sc = state.scene;
    if (sc.mode !== 'plan' || S.hasBasement(sc)) return;
    if (S.storeyCount(sc) >= S.STOREYS_MOST) { toast('A building here has ' + S.STOREYS_MOST + ' storeys at most.', 4000); return; }
    if (state.dirty) { S.rasterize(sc, state.sim); state.dirty = false; }
    const sts = S.storeySims(sc, state.sim), ids = new Set();
    for (const rm of Loads.takeoff(sc, state.sim)) if ((rm.storey || 0) === 0) for (const q of rm.pieces) if (!q.above) ids.add(q.wall);
    const walls = sts[0].scene.walls.filter((w) => ids.has(w.id));
    if (!walls.length) { toast('Draw the rooms of the building first: a basement starts with the outside walls of the storey over it.', 5000); return; }
    undoStack.push(lastCommitted); if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    const was = S.storeyNow(sc);
    S.addBasement(sc, walls);
    S.showStorey(sc, was + 1);      // (the storey that was shown, one place up now: its solver object is still the one drawn)
    liveSim(S.switchStorey(sc, state.sim, 0));
    storeyChanged();
    toast('Basement added under the building, with the outside walls of the storey over it in poured concrete. Draw its rooms and equipment; stairs and duct risers go on the storey above (Between storeys).', 8000);
  }
  // A basement under the building (Conditions): the button that adds one, or, with one, how far its walls stand out
  // of the ground, what is under its slab and the deep ground's temperature.
  function basementFields(body) {
    const sc = state.scene, env = sc.env;
    if (!S.hasBasement(sc)) {
      const row = el('div', 'field wide'), b = el('button', 'btn', 'Add a basement');
      b.type = 'button'; b.dataset.k = 'basementadd'; b.title = 'A new lowest storey, in the ground, with the outside walls of the storey over it in poured concrete';
      b.addEventListener('click', addBasement);
      row.append(b); body.append(row);
      if (S.storeyCount(sc) > 1) checkField(body, 'The lowest storey is a basement (in the ground)', false, () => { S.setBasement(sc, true); commit(); renderEnv(); }).querySelector('input').dataset.k = 'basementis';
      return;
    }
    const B = S.basementOf(sc), tg = S.groundNear(env), kr = CONV.rvalue();
    body.append(el('div', 'live-title', 'Basement'));
    const o = lenField(body, 'Its walls stand out of the ground', B.out, (v) => { sc.basement.out = Math.round(Math.max(0, Math.min(B.depth - S.BASEMENT.least, v || 0)) * 1e4) / 1e4; commit(); renderEnv(); }, 'level with it');
    o.querySelector('input').dataset.k = 'basementout'; o.title = 'How far the top of the basement\'s walls is above the ground. That part loses heat to the outdoor air; the rest of the wall is in the ground.';
    const f = numField(body, { label: 'Insulation under its floor', conv: kr, value: B.floorR, min: 0, max: S.TYPED.floorR[1], onChange: (v) => { const r = S.typed('floorR', v); if (r) sc.basement.floorR = r; else delete sc.basement.floorR; commit(); renderEnv(); } });
    f.querySelector('input').dataset.k = 'basementfloor'; f.title = 'Under its concrete slab. None: a bare slab on the ground.';
    const g = numField(body, { label: 'Ground temperature', conv: CONV.temp(), value: env.tground == null ? 10 : env.tground, min: -5, max: 30, onChange: (v) => { env.tground = v; commit(); renderEnv(); } });
    g.querySelector('input').dataset.k = 'tground'; g.title = 'The deep ground, which sits near the average outdoor temperature of the whole year.';
    const wall = sc.walls.length || S.storeyNow(sc) !== 0 ? S.storeyPlan(sc, 0).walls[0] : null, uw = wall && B.zf > 0 ? S.wallBelowOf(wall, B.zf) : 0;
    const per = (u) => (us() ? (u / 5.678).toFixed(2) + ' BTU/h for each sq ft and °F' : u.toFixed(2) + ' W for each m² and °C');
    body.append(el('p', 'hintline', 'The lowest storey is in the ground: its floor lies ' + fmt.len(B.zf) + ' under it. Its walls and its floor lose heat to the ground, less the deeper and the further in (the handbook\'s sums for walls and floors below the ground)'
      + (uw > 0 ? ': the part of its walls under the ground passes ' + per(uw) + ' on the average' : '') + '. The ground near the surface follows the weather of the past weeks, not of the hour: it is taken as ' + fmt.temp(tg, 0)
      + ', halfway between the deep ground and outdoors. The part of the walls that stands out of the ground loses to the outdoor air, and so does a window or a door in them, which stays shut. No sun reaches a basement.'));
    {
      // walls with their own height out of the ground
      const walls = S.storeyPlan(sc, 0).walls || [], walk = walls.filter((w) => w.out >= 0 && S.isWalkout(B, w)).length, own = walls.filter((w) => w.out >= 0 && !S.isWalkout(B, w)).length;
      const p = el('p', 'hintline', (walk || own ? [walk ? (walk === 1 ? 'One wall is a walk-out side' : walk + ' walls are walk-out sides') + ', all above the ground' : '', own ? (own === 1 ? 'one wall has' : own + ' walls have') + ' a height out of the ground of ' + (own === 1 ? 'its' : 'their') + ' own' : ''].filter(Boolean).join('; ').replace(/^o/, 'O')
        + '. The loads report and the year count the sun on a walk-out side; the moving air does not.' : 'A wall can have its own height out of the ground, or be a walk-out side with the ground level with the floor: click an outside wall of the basement.'));
      p.dataset.k = 'basementwalls'; body.append(p);
    }
    checkField(body, 'The lowest storey is a basement (in the ground)', true, () => { S.setBasement(sc, null); commit(); renderEnv(); }).querySelector('input').dataset.k = 'basementis';
  }
  // The solver object that holds the crawl space of its own (the storey that stands on the ground), or null
  function crawlSim() {
    const sc = state.scene;
    if (sc.mode !== 'plan' || !S.hasCrawl(sc)) return null;
    const g = S.groundStorey(sc);
    if (S.storeyNow(sc) === g) return state.sim3 && state.sim3.crawl ? state.sim3 : state.sim.crawl ? state.sim : null;
    const st = S.storeySims(sc, state.sim)[g];
    return st && st.sim.crawl ? st.sim : null;
  }
  // A crawl space under the building (Conditions): worked out as a space of its own, with its height, how far the
  // floor over it stands above the ground, the insulation on its walls and its vents; or by the simple rule.
  function crawlFields(body) {
    const sc = state.scene, env = sc.env, K = S.crawlOf(sc), kr = CONV.rvalue();
    checkField(body, 'Work the crawl space out as a space of its own', !!K, (v) => { S.setCrawl(sc, v ? (sc.grid === 'ft' ? true : { height: 0.9, out: 0.45 }) : null); commit(); renderEnv(); }).querySelector('input').dataset.k = 'crawlown';
    if (!K) { body.append(el('p', 'hintline', 'Ticked, the crawl space has its own temperature and humidity, from its walls, its earth floor, its vents and the weather, in place of the rule above.')); return; }
    body.append(el('div', 'live-title', 'Crawl space'));
    const hgt = lenField(body, 'Its height', K.height, (v) => { const h = Math.max(0.3, Math.min(2.4, v || S.CRAWL.height)); S.setCrawl(sc, { height: h, out: Math.min(sc.crawl.out, h) }); commit(); renderEnv(); });
    hgt.querySelector('input').dataset.k = 'crawlheight'; hgt.title = 'From its earth floor to the underside of the floor over it.';
    if (!S.hasBasement(sc)) {
      const o = lenField(body, 'The floor over it stands above the ground', K.out, (v) => { S.setCrawl(sc, { out: Math.max(0, Math.min(K.height, v || 0)) }); commit(); renderEnv(); }, 'level with it');
      o.querySelector('input').dataset.k = 'crawlout'; o.title = 'That much of the crawl space\'s walls meets the outdoor air; the rest is in the ground.';
    }
    const w = numField(body, { label: 'Insulation on its walls', conv: kr, value: K.wallR, min: 0, max: S.TYPED.floorR[1], onChange: (v) => { const r = S.typed('floorR', v); S.setCrawl(sc, { wallR: r || undefined }); commit(); renderEnv(); } });
    w.querySelector('input').dataset.k = 'crawlwall'; w.title = 'On its walls of concrete block. None: bare block.';
    selectField(body, { label: 'Its vents', wide: true, value: K.vents, options: Object.entries(S.CRAWL_VENTS).map(([k, m]) => [k, m.label]), onChange: (v) => { S.setCrawl(sc, { vents: v }); commit(); renderEnv(); } }).querySelector('select').dataset.k = 'crawlvents';
    if (!S.hasBasement(sc)) {
      const g = numField(body, { label: 'Ground temperature', conv: CONV.temp(), value: env.tground == null ? 10 : env.tground, min: -5, max: 30, onChange: (v) => { env.tground = v; commit(); renderEnv(); } });
      g.querySelector('input').dataset.k = 'tground'; g.title = 'The deep ground, which sits near the average outdoor temperature of the whole year.';
    }
    // (its vents' area: by the floor over it. Right after a change the layout has not been put in again: then from the rooms as they are)
    let area = 0;
    { const cs = crawlSim(); if (cs) area = cs.crawl.area; else if (S.storeyNow(sc) === S.groundStorey(sc) && state.sim.rooms) { const fl = S.roomShells(sc, state.sim).floor; state.sim.rooms.forEach((cells, r) => { if (fl[r] && fl[r].crawl) area += cells.length * state.sim.dx * state.sim.dx; }); } }
    const av = K.per * area;
    body.append(el('p', 'hintline', 'One body of air under the rooms that stand over a crawl space. Its walls are ' + fmt.thick(0.2032) + ' of concrete block' + (K.wallR > 0 ? ' with ' + fmt.rvalue(K.wallR) + ' on them' : '') + ', ' + (K.out > 0 ? fmt.len(K.out) : 'none')
      + ' of them above the ground and ' + (K.zb > 0 ? fmt.len(K.zb) : 'none') + ' under it; its floor is earth. Heat comes down through the floor over it and leaves through those walls, into the ground (taken as ' + fmt.temp(S.groundNear(env), 0) + ' near the surface, halfway between the deep ground and outdoors) and with the outdoor air through its vents'
      + (K.per > 0 ? ' (' + (av > 0 ? fmt.area(av) + ' of them: ' : '') + 'more air with more wind, and a little by the difference in temperature)' : ' (it has none)') + '. The half of the leak air that comes up through the floor is its air. Its temperature and humidity are in the readings on the right, and in the Side view.'));
  }
  function removeStorey(k) {
    const sc = state.scene, name = S.storeyName(sc, k);
    if (S.storeyCount(sc) < 2) return;
    undoStack.push(lastCommitted); if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    if (k === S.storeyNow(sc)) liveSim(S.switchStorey(sc, state.sim, k > 0 ? k - 1 : 1));      // (another one is shown first, with its air)
    S.removeStorey(sc, k);
    storeyChanged();
    toast(name + ' taken away, with everything on it. Undo brings it back.', 5000);
  }
  // The storeys under Conditions: each with its name, and a button to take it away.
  function storeyFields(body) {
    const sc = state.scene, n = S.storeyCount(sc), now = S.storeyNow(sc);
    if (n < 2) return;
    const box = el('div', 'storeys'); box.id = 'storeyList';
    box.append(el('div', 'live-title', 'Storeys, from the top down'));
    for (let k = n - 1; k >= 0; k--) {
      const row = el('div', 'storey-row' + (k === now ? ' on' : '')), inp = el('input'), go = el('button', 'btn mini wide', k === now ? 'Shown' : 'Show'), del = el('button', 'btn mini', '×');
      inp.type = 'text'; inp.maxLength = 24; inp.value = S.storeyName(sc, k); inp.dataset.k = 'storeyname' + k; inp.setAttribute('aria-label', 'Name of storey ' + (k + 1));
      inp.addEventListener('change', () => { S.nameStorey(sc, k, inp.value.trim() === S.storeyName(Object.assign({}, sc, { storeys: sc.storeys.map(() => ({})) }), k) ? '' : inp.value); commit(); });
      go.type = 'button'; go.disabled = k === now; go.dataset.k = 'storeyshow' + k; go.addEventListener('click', () => showStorey(k));
      del.type = 'button'; del.dataset.k = 'storeydel' + k; del.title = 'Take this storey away, with everything on it'; del.setAttribute('aria-label', 'Take ' + S.storeyName(sc, k) + ' away'); del.addEventListener('click', () => removeStorey(k));
      row.append(inp, go, del); box.append(row);
    }
    body.append(box);
    body.append(el('p', 'hintline', 'The drawing, the ceiling height and the room settings are those of the storey shown: ' + S.storeyName(sc, now) + '. A ceiling under a storey above and a floor over a storey below lose nothing to outdoors: heat passes through that floor between the two storeys (Floor between storeys, below). '
      + 'The roof and the ceiling insulation are over whatever no storey covers. Every storey\'s air runs, whichever is shown. Air passes between storeys only through stairs or an open well (Between storeys, in the list of things).'));
  }

  // --- selection ---------------------------------------------------------------
  // A room is selected by a point inside it, since rooms are whatever the walls enclose.
  function roomAt(x, y) {
    const sim = state.sim;
    if (!sim || !sim.roomOf) return -1;
    const c = sim.cellAt(x, y);
    return c >= 0 && sim.roomOf[c] >= 0 ? sim.roomOf[c] : -1;
  }
  function getSelected() {
    const sel = state.sel, sc = state.scene;
    if (!sel || !sc) return null;
    if (sel.type === 'room') { const r = roomAt(sel.x, sel.y); return r >= 0 ? { room: r } : null; }
    if (sel.type === 'roof') return roofOf() ? sc.roof : null;
    const list = sel.type === 'wall' ? sc.walls : sel.type === 'opening' ? sc.openings : sel.type === 'duct' ? sc.ducts || [] : sc.devices;
    return list.find((o) => o.id === sel.id) || null;
  }
  function select(sel) {
    const a = state.sel, many = !!state.multi;
    state.multi = null;
    const sameSel = (!sel && !a) || (sel && a && sel.type === a.type && (sel.type === 'room' ? roomAt(sel.x, sel.y) === roomAt(a.x, a.y) : sel.id === a.id));
    state.sel = sel;
    if (!sameSel || many) renderSel();
  }
  function removeItem(type, id) {
    const sc = state.scene;
    if (type === 'roof') { toast('To take the roof off, set Roof to "None drawn" under Conditions.', 4500); return; }
    if (type === 'wall') { sc.walls = sc.walls.filter((w) => w.id !== id); sc.openings = sc.openings.filter((o) => o.wall !== id); }
    else if (type === 'opening') sc.openings = sc.openings.filter((o) => o.id !== id);
    else if (type === 'device') sc.devices = sc.devices.filter((d) => d.id !== id);
    else if (type === 'duct') sc.ducts = sc.ducts.filter((d) => d.id !== id);
    if (state.sel && state.sel.type !== 'room' && !getSelected()) state.sel = null;
    commit();
  }
  function removeSelected() {
    if (state.multi) {
      // several at once, as one step to undo
      const sc = state.scene, gone = { wall: new Set(), opening: new Set(), device: new Set(), duct: new Set() };
      for (const r of state.multi) gone[r.type].add(r.id);
      sc.walls = sc.walls.filter((w) => !gone.wall.has(w.id)); sc.openings = sc.openings.filter((o) => !gone.opening.has(o.id) && !gone.wall.has(o.wall));
      sc.devices = sc.devices.filter((d) => !gone.device.has(d.id)); if (sc.ducts) sc.ducts = sc.ducts.filter((d) => !gone.duct.has(d.id));
      state.multi = null; state.sel = null;
      commit(); renderSel();
      return;
    }
    if (state.sel && state.sel.type !== 'room' && state.sel.type !== 'roof') removeItem(state.sel.type, state.sel.id);
  }
  function toggleSelected() {
    const o = getSelected(); if (!o) return;
    if (state.sel.type === 'opening') { if (o.kind !== 'gap') { o.open = !o.open; commit(); } }
    else if (state.sel.type === 'device' && o.kind !== 'sensor') { o.on = !o.on; commit(); }
  }
  function canAddSensor() {
    if (sensors().length < S.MAX_SENSORS) return true;
    toast('Eight sensors is the most the chart can show clearly. Remove one to add another.', 4000);
    return false;
  }
  // ---- more than one thing picked ---------------------------------------------------------------
  // state.multi lists every picked thing ({ type, id }) when there are two or more; state.sel is then the one
  // picked last. Walls, windows and doors, devices and ducts can be picked together (not rooms, not the roof).
  const MANY = { wall: 1, opening: 1, device: 1, duct: 1 };
  const listOf = (type) => { const sc = state.scene; return type === 'wall' ? sc.walls : type === 'opening' ? sc.openings : type === 'duct' ? sc.ducts || [] : type === 'device' ? sc.devices : []; };
  const itemOf = (r) => listOf(r.type).find((o) => o.id === r.id) || null;
  // everything picked, as { type, obj }
  function picked() {
    const refs = state.multi || (state.sel && MANY[state.sel.type] ? [state.sel] : []);
    return refs.map((r) => ({ type: r.type, obj: itemOf(r) })).filter((x) => x.obj);
  }
  const isPicked = (type, id) => (state.multi ? state.multi.some((r) => r.type === type && r.id === id) : !!(state.sel && state.sel.type === type && state.sel.id === id));
  function pickMany(refs, last) {
    const seen = new Set(), out = [];
    for (const r of refs) { const k = r.type + r.id; if (MANY[r.type] && !seen.has(k) && itemOf(r)) { seen.add(k); out.push({ type: r.type, id: r.id }); } }
    if (out.length < 2) { select(out[0] || null); return; }
    state.multi = out;
    state.sel = last && out.some((r) => r.type === last.type && r.id === last.id) ? { type: last.type, id: last.id } : out[out.length - 1];
    renderSel();
  }
  // Shift+click or Ctrl+click: add a thing to what is picked, or take it out
  function togglePick(ref) {
    const cur = state.multi ? state.multi.slice() : state.sel && MANY[state.sel.type] ? [state.sel] : [];
    const i = cur.findIndex((r) => r.type === ref.type && r.id === ref.id);
    if (i >= 0) cur.splice(i, 1); else cur.push(ref);
    pickMany(cur, i >= 0 ? null : ref);
  }
  function selectAll() {
    const sc = state.scene;
    pickMany(sc.walls.map((o) => ({ type: 'wall', id: o.id })).concat(sc.devices.map((o) => ({ type: 'device', id: o.id })), (sc.ducts || []).map((o) => ({ type: 'duct', id: o.id }))));
  }
  // What a box dragged over the floor plan takes in: the walls and ducts it touches, the things whose middle is in it
  // (windows and doors come with their walls). add: on top of what is picked already.
  function pickBox(ax, ay, bx, by, add) {
    const sc = state.scene, x0 = Math.min(ax, bx), x1 = Math.max(ax, bx), y0 = Math.min(ay, by), y1 = Math.max(ay, by);
    const inside = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
    const touches = (px, py, qx, qy) => {
      if (inside(px, py) || inside(qx, qy)) return true;
      const cross = (cx, cy, dx, dy) => {
        const den = (qx - px) * (dy - cy) - (qy - py) * (dx - cx);
        if (Math.abs(den) < 1e-12) return false;
        const t = ((cx - px) * (dy - cy) - (cy - py) * (dx - cx)) / den, u = ((cx - px) * (qy - py) - (cy - py) * (qx - px)) / den;
        return t >= 0 && t <= 1 && u >= 0 && u <= 1;
      };
      return cross(x0, y0, x1, y0) || cross(x1, y0, x1, y1) || cross(x1, y1, x0, y1) || cross(x0, y1, x0, y0);
    };
    const refs = add ? (state.multi ? state.multi.slice() : state.sel && MANY[state.sel.type] ? [state.sel] : []) : [];
    for (const w of sc.walls) if (touches(w.x1, w.y1, w.x2, w.y2)) refs.push({ type: 'wall', id: w.id });
    for (const k of sc.ducts || []) if (touches(k.x1, k.y1, k.x2, k.y2)) refs.push({ type: 'duct', id: k.id });
    for (const d of sc.devices) if (inside(d.x, d.y)) refs.push({ type: 'device', id: d.id });
    pickMany(refs);
  }
  // Move everything picked by whole steps (the arrow keys), kept inside the field. Duct ends on a moved unit or
  // register go with it unless their duct is moving anyway.
  function shiftPicked(mx, my) {
    const sc = state.scene, items = picked().filter((x) => x.type !== 'opening'), W = S.sceneW(sc), H = S.sceneH(sc), r4 = (v) => Math.round(v * 1e4) / 1e4;
    if (!items.length) return false;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const see = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
    for (const { type, obj: o } of items) { if (type === 'device') see(o.x, o.y); else { see(o.x1, o.y1); see(o.x2, o.y2); } }
    mx = Math.max(-x0, Math.min(W - x1, mx)); my = Math.max(-y0, Math.min(H - y1, my));
    if (!mx && !my) return false;
    const moving = new Set(items.filter((x) => x.type === 'duct').map((x) => x.obj));
    for (const { type, obj: o } of items) {
      if (type === 'device') {
        const ends = o.kind === 'ahu' || o.kind === 'register' || o.kind === 'riser' ? S.ductEndsOn(sc, o).filter((en) => !moving.has(en.duct)) : [];
        o.x = r4(o.x + mx); o.y = r4(o.y + my);
        for (const en of ends) S.setDuctEnd(en, r4(en.x + mx), r4(en.y + my));
      } else { o.x1 = r4(o.x1 + mx); o.y1 = r4(o.y1 + my); o.x2 = r4(o.x2 + mx); o.y2 = r4(o.y2 + my); }
    }
    commit();
    return true;
  }

  // Turn everything picked a quarter turn about the middle of the lot (the R key; Shift+R the other way). Walls keep
  // their windows and doors; each thing turns to face its new way; the lot is slid back if it would leave the field.
  function turnPicked(dir) {
    const sc = state.scene, items = picked().filter((x) => x.type !== 'opening'), g = sc.dx, W = S.sceneW(sc), H = S.sceneH(sc), r4 = (v) => Math.round(v * 1e4) / 1e4;
    if (!items.length) return false;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const see = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
    for (const { type, obj: o } of items) { if (type === 'device') see(o.x, o.y); else { see(o.x1, o.y1); see(o.x2, o.y2); } }
    const cx = Math.round((x0 + x1) / 2 / g) * g, cy = Math.round((y0 + y1) / 2 / g) * g;
    // (the picture's y runs down the page: clockwise on screen takes a step right to a step down)
    const rot = (x, y) => (dir > 0 ? [cx - (y - cy), cy + (x - cx)] : [cx + (y - cy), cy - (x - cx)]);
    const moving = new Set(items.filter((x) => x.type === 'duct').map((x) => x.obj)), pts = [], after = [];
    for (const { type, obj: o } of items) {
      if (type === 'device') {
        const ends = o.kind === 'ahu' || o.kind === 'register' || o.kind === 'riser' ? S.ductEndsOn(sc, o).filter((en) => !moving.has(en.duct)) : [];
        pts.push({ set: (x, y) => { o.x = x; o.y = y; }, at: rot(o.x, o.y) });
        for (const en of ends) pts.push({ set: (x, y) => S.setDuctEnd(en, x, y), at: rot(en.x, en.y) });
        after.push(() => { o.angle = (((o.angle + dir * 90) % 360) + 360) % 360; });
      } else {
        pts.push({ set: (x, y) => { o.x1 = x; o.y1 = y; }, at: rot(o.x1, o.y1) }, { set: (x, y) => { o.x2 = x; o.y2 = y; }, at: rot(o.x2, o.y2) });
      }
    }
    // slide the lot back inside the field if the turn took it out
    x0 = Infinity; x1 = -Infinity; y0 = Infinity; y1 = -Infinity;
    for (const p of pts) see(p.at[0], p.at[1]);
    if (x1 - x0 > W + 1e-9 || y1 - y0 > H + 1e-9) { toast('Turned, they would not fit in the field.', 3500); return true; }
    const mx = x0 < 0 ? -x0 : x1 > W ? W - x1 : 0, my = y0 < 0 ? -y0 : y1 > H ? H - y1 : 0;
    for (const p of pts) p.set(r4(p.at[0] + mx), r4(p.at[1] + my));
    for (const f of after) f();
    commit();
    return true;
  }

  // ---- copy, cut, paste ---------------------------------------------------------------------------
  // What is copied: the picked walls with their windows and doors, devices and ducts. The copy is kept in this
  // page and in the browser's own storage for it, so it can be pasted into another layout. Nothing leaves the browser.
  const CLIP_KEY = 'airflowlab.clipboard.v1';
  let clip = null, pasteN = 0;
  const bare = (o, drop) => { const c = JSON.parse(JSON.stringify(o)); delete c.id; for (const k of drop || []) delete c[k]; return c; };
  function grab(items) {
    const sc = state.scene, data = { v: 1, dx: sc.dx, mode: sc.mode, walls: [], devices: [], ducts: [], ops: [] };
    const walls = new Set(items.filter((x) => x.type === 'wall').map((x) => x.obj.id));
    for (const { type, obj } of items) {
      // (a window or door picked without its wall: kept with where it sits along that wall, to be put onto another)
      if (type === 'opening') { if (!walls.has(obj.wall)) data.ops.push(Object.assign(bare(obj), { from: obj.id })); continue; }
      if (type === 'wall') data.walls.push({ w: bare(obj), ops: sc.openings.filter((o) => o.wall === obj.id).map((o) => bare(o, ['wall'])) });
      else if (type === 'device') data.devices.push(bare(obj, ['name', 'slot']));
      else if (type === 'duct') data.ducts.push(bare(obj));
    }
    return data.walls.length + data.devices.length + data.ducts.length + data.ops.length ? data : null;
  }
  const countText = (d) => [[d.walls.length, 'wall'], [d.devices.length, 'thing'], [d.ducts.length, 'duct'], [(d.ops || []).length, 'window or door', 'windows and doors']].filter((x) => x[0]).map((x) => x[0] + ' ' + (x[0] === 1 ? x[1] : x[2] || x[1] + 's')).join(', ');
  function copySelected(quiet) {
    const items = picked(), data = grab(items);
    if (!data) { toast('Nothing is picked. Click a thing, Shift+click more, or Shift+drag a box around them.', 4500); return false; }
    clip = data; pasteN = 0;
    try { localStorage.setItem(CLIP_KEY, JSON.stringify(data)); } catch (e) { /* storage is off: it still pastes in this page */ }
    const onlyOps = data.ops.length && !(data.walls.length + data.devices.length + data.ducts.length);
    if (!quiet) toast('Copied ' + countText(data) + '. ' + (onlyOps ? 'Point at a wall on the floor plan and press Ctrl+V.' : 'Ctrl+V pastes ' + (state.show === 'plan' ? 'where the pointer is.' : 'beside where it came from.')), 3500);
    return true;
  }
  function cutSelected() {
    if (!copySelected(true)) return;
    const n = countText(clip);
    removeSelected();
    toast('Cut ' + n + '. Ctrl+V puts it back down.', 3500);
  }
  // Put a copy down. at: where its middle goes (the pointer over the floor plan); without it, `step` down and to
  // the right of where it came from. What was put down is then picked, ready to be dragged.
  // Windows and doors copied without their wall: onto the wall under the pointer, the first one where the pointer is and
  // the rest as far along from it as they were (near: the wall and the place along it; without it, beside where each came from).
  function dropOpenings(data, near) {
    const sc = state.scene, k = sc.dx / data.dx, r4 = (v) => Math.round(v * 1e4) / 1e4, made = [];
    let left = 0;
    const first = data.ops[0];
    for (const o of data.ops) {
      const src = sc.openings.find((x) => x.id === o.from), home = src ? S.wallById(sc, src.wall) : null;
      const wall = near ? near.wall : home;
      if (!wall) { left++; continue; }
      const wd = r4(o.w * k);
      let fit = null;
      if (near) fit = app.editor.openingAt(wall, near.s + (o.pos - first.pos) * k, wd, null);
      else for (const side of [1, -1, 2, -2, 3, -3]) { const g = app.editor.openingAt(wall, src.pos + side * (wd + 2 * sc.dx), wd, null); if (g.valid && Math.abs(g.w - wd) < 1e-6) { fit = g; break; } }
      if (!fit || !fit.valid || Math.abs(fit.w - wd) > 1e-6) { left++; continue; }
      const no = S.addOpening(sc, wall, fit.pos, fit.w, o.kind, o.open, o.glazing, o);
      if (o.z0 != null && o.z1 != null) { no.z0 = o.z0; no.z1 = o.z1; }
      if (o.dock) no.dock = true;
      made.push({ type: 'opening', id: no.id });
    }
    if (made.length) { commit(); pickMany(made); }
    if (left) toast(made.length ? left + ' did not fit on that wall.' : near ? 'It does not fit there: the wall is too short or something is in the way.' : 'There is no room beside it on its wall. Point at a wall on the floor plan and press Ctrl+V.', 4500);
    return made.length > 0;
  }
  function dropCopy(data, at, step) {
    const sc = state.scene;
    if (!data) return false;
    if (data.ops && data.ops.length && !(data.walls.length + data.devices.length + data.ducts.length)) {
      const near = at ? app.editor.nearestWall(at) : null;
      if (at && !near) { toast('Point at a wall, then press Ctrl+V: a window or door needs a wall to sit in.', 4500); return false; }
      return dropOpenings(data, near);
    }
    if (data.mode !== sc.mode) { toast('That was copied from a layout drawn ' + (data.mode === 'plan' ? 'from above' : 'from the side') + ': it cannot go into this one.', 4500); return false; }
    // (copied on the other grid: cell for cell, as switching units does)
    const k = sc.dx / data.dx, g = sc.dx, W = S.sceneW(sc), H = S.sceneH(sc), r4 = (v) => Math.round(v * 1e4) / 1e4;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const see = (x, y) => { x *= k; y *= k; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
    for (const { w } of data.walls) { see(w.x1, w.y1); see(w.x2, w.y2); }
    for (const d of data.devices) see(d.x, d.y);
    for (const d of data.ducts) { see(d.x1, d.y1); see(d.x2, d.y2); }
    let mx = at ? at.x - (x0 + x1) / 2 : step, my = at ? at.y - (y0 + y1) / 2 : step;
    mx = Math.round(Math.max(-x0, Math.min(W - x1, mx)) / g) * g; my = Math.round(Math.max(-y0, Math.min(H - y1, my)) / g) * g;
    const X = (v) => r4(v * k + mx), Y = (v) => r4(v * k + my), made = [], thick = S.wallThicknesses(sc);
    let left = 0;
    for (const { w, ops } of data.walls) {
      const t = thick.reduce((b, x) => (Math.abs(x - w.t * k) < Math.abs(b - w.t * k) ? x : b), thick[0]);
      const nw = S.addWall(sc, X(w.x1), Y(w.y1), X(w.x2), Y(w.y2), w.mat, t, w.layers || w.r);
      for (const o of ops) { const no = S.addOpening(sc, nw, r4(o.pos * k), r4(o.w * k), o.kind, o.open, o.glazing, o); if (o.z0 != null && o.z1 != null) { no.z0 = o.z0; no.z1 = o.z1; } if (o.dock) no.dock = true; }
      made.push({ type: 'wall', id: nw.id });
    }
    for (const d of data.devices) {
      if (d.kind === 'sensor' && sensors().length >= S.MAX_SENSORS) { left++; continue; }
      const nd = S.addDevice(sc, d.kind, X(d.x), Y(d.y), d.angle, Object.assign({}, d, { w: r4(d.w * k), h: r4(d.h * k) }));
      nd.x = X(d.x); nd.y = Y(d.y);
      made.push({ type: 'device', id: nd.id });
    }
    for (const d of data.ducts) {
      const rest = Object.assign({}, d); delete rest.x1; delete rest.y1; delete rest.x2; delete rest.y2;
      made.push({ type: 'duct', id: S.addDuct(sc, X(d.x1), Y(d.y1), X(d.x2), Y(d.y2), rest).id });
    }
    if (!made.length) { if (left) canAddSensor(); return false; }
    commit();
    pickMany(made);
    if (left) toast('Eight sensors is the most the chart can show clearly: ' + left + ' ' + (left === 1 ? 'was' : 'were') + ' left out.', 4500);
    return true;
  }
  function pasteClip() {
    let data = clip;
    if (!data) { try { data = JSON.parse(localStorage.getItem(CLIP_KEY) || 'null'); } catch (e) { data = null; } }
    if (!data || data.v !== 1) { toast('Nothing has been copied yet. Pick something and press Ctrl+C.', 3500); return false; }
    const at = state.show === 'plan' && state.cursor ? { x: state.cursor.x, y: state.cursor.y } : null;
    pasteN++;
    return dropCopy(data, at, pasteN * S.snapSteps(state.scene).coarse);
  }
  function duplicateSelected() {
    const data = grab(picked());
    if (data) dropCopy(data, null, 4 * state.scene.dx);
  }
  function nudgeSelected(ix, iy) {
    if (state.multi) return shiftPicked(ix * state.scene.dx, iy * state.scene.dx);
    const o = getSelected(), sc = state.scene; if (!o || state.sel.type === 'room' || state.sel.type === 'opening' || state.sel.type === 'roof') return false;
    const g = sc.dx, W = S.sceneW(sc), H = S.sceneH(sc), r4 = (v) => Math.round(v * 1e4) / 1e4;
    if (state.sel.type === 'device') {
      const ends = o.kind === 'ahu' || o.kind === 'register' || o.kind === 'riser' ? S.ductEndsOn(sc, o) : [], x0 = o.x, y0 = o.y;
      o.x = r4(Math.max(0, Math.min(W, o.x + ix * g))); o.y = r4(Math.max(0, Math.min(H, o.y + iy * g)));
      for (const en of ends) S.setDuctEnd(en, r4(en.x + o.x - x0), r4(en.y + o.y - y0));
    }
    else { o.x1 = r4(o.x1 + ix * g); o.x2 = r4(o.x2 + ix * g); o.y1 = r4(o.y1 + iy * g); o.y2 = r4(o.y2 + iy * g); }
    commit();
    return true;
  }
  function rotateSelected(dir) {
    if (state.multi) return turnPicked(dir);
    const o = getSelected();
    if (!o || state.sel.type !== 'device' || o.kind === 'sensor') return false;
    if (o.kind === 'ahu') {
      // duct ends on an air handler turn with it
      const turn = dir * Math.PI / 4, c = Math.cos(turn), s = Math.sin(turn), r4 = (v) => Math.round(v * 1e4) / 1e4;
      for (const en of S.ductEndsOn(state.scene, o)) S.setDuctEnd(en, r4(o.x + (en.x - o.x) * c - (en.y - o.y) * s), r4(o.y + (en.x - o.x) * s + (en.y - o.y) * c));
    }
    o.angle = (((o.angle + dir * 45) % 360) + 360) % 360;
    commit();
    return true;
  }

  // --- small DOM helpers -----------------------------------------------------
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  let fieldSeq = 0;
  // A labelled number box (in the user's units) with an optional slider.
  // onChange(valueInSI, final): final is false while a slider is being dragged.
  function numField(parent, o) {
    const k = o.conv || plain(o.unit || '', o.step || 1, o.digits == null ? 2 : o.digits);
    const id = 'f' + (++fieldSeq);
    const row = el('div', 'field');
    const lab = el('label', null, o.label); lab.htmlFor = id;
    const wrap = el('div', 'with-unit');
    const inp = el('input'); inp.type = 'number'; inp.id = id; inp.step = k.step;
    const show = (v) => { inp.value = String(+k.to(v).toFixed(k.d)); };
    show(o.value);
    wrap.append(inp, el('span', 'unit', k.unit));
    row.append(lab, wrap);
    const clamp = (v) => Math.max(o.min == null ? -Infinity : o.min, Math.min(o.max == null ? Infinity : o.max, v));
    let slider = null;
    if (o.slider) {
      slider = el('input'); slider.type = 'range'; slider.min = o.min; slider.max = o.sliderMax == null ? o.max : o.sliderMax; slider.step = o.sliderStep || (o.max - o.min) / 200;
      slider.value = o.value; slider.setAttribute('aria-label', o.label);
      slider.addEventListener('input', () => { const v = parseFloat(slider.value); show(v); o.onChange(v, false); });
      slider.addEventListener('change', () => o.onChange(parseFloat(slider.value), true));
      row.append(slider);
    }
    inp.addEventListener('change', () => {
      const raw = parseFloat(inp.value);
      if (!Number.isFinite(raw)) { show(o.value); return; }
      const v = clamp(k.from(raw));
      show(v); if (slider) slider.value = v;
      o.onChange(v, true);
    });
    parent.append(row);
    return row;
  }
  function selectField(parent, o) {
    const id = 'f' + (++fieldSeq);
    const row = el('div', 'field' + (o.wide ? ' wide' : ''));
    const lab = el('label', null, o.label); lab.htmlFor = id;
    const sel = el('select'); sel.id = id;
    for (const [v, text] of o.options) { const op = el('option', null, text); op.value = v; sel.append(op); }
    sel.value = String(o.value);
    sel.addEventListener('change', () => o.onChange(sel.value));
    row.append(lab, sel); parent.append(row);
    return row;
  }
  function textField(parent, label, value, onChange) {
    const id = 'f' + (++fieldSeq);
    const row = el('div', 'field');
    const lab = el('label', null, label); lab.htmlFor = id;
    const inp = el('input'); inp.type = 'text'; inp.id = id; inp.value = value; inp.maxLength = 16;
    inp.addEventListener('change', () => onChange(inp.value.trim()));
    row.append(lab, inp); parent.append(row);
  }
  function checkField(parent, label, value, onChange) {
    const lab = el('label', 'check'); const inp = el('input'); inp.type = 'checkbox'; inp.checked = value;
    inp.addEventListener('change', () => onChange(inp.checked));
    lab.append(inp, el('span', null, label)); parent.append(lab);
    return lab;
  }
  // The layers a wall or a ceiling is built up from: a block for each, from the outside in (a ceiling: from the top
  // down), with what it is, how thick it is, what it is worth, and the framing an insulating layer lies between.
  // onChange(list) is given the new list. forWall: studs are offered (else joists and rafters).
  function layersEditor(body, layers, forWall, onChange) {
    const sum = S.layersR(layers), box = el('div', 'layers'); box.dataset.k = 'layers';
    const tc = us() ? { unit: 'in', to: (m) => m / 0.0254, from: (v) => v * 0.0254, step: 0.25, d: 2 } : { unit: 'mm', to: (m) => m * 1000, from: (v) => v / 1000, step: 5, d: 0 };
    const change = (edit) => { const next = layers.map((l) => Object.assign({}, l)); edit(next); const clean = S.cleanLayers(next); if (clean) onChange(clean); };
    const lower = (t) => t.charAt(0).toLowerCase() + t.slice(1);
    layers.forEach((l, i) => {
      const m = S.LAYER_MATS[l.m] || S.LAYER_MATS.drywall, row = el('div', 'layer');
      const what = el('select', 'layer-what'); what.setAttribute('aria-label', 'Layer ' + (i + 1) + ': what it is'); what.dataset.k = 'layer' + i;
      for (const [k, x] of Object.entries(S.LAYER_MATS)) { const op = el('option', null, x.label); op.value = k; what.append(op); }
      what.value = l.m;
      what.addEventListener('change', () => change((n) => { const x = S.LAYER_MATS[what.value]; n[i] = { m: what.value, t: x.t }; if (x.fill && l.fr) n[i].fr = l.fr; }));
      const ln = el('div', 'layer-line');
      if (m.rsi == null || m.fill) {      // (a siding, a membrane or a metal skin is what it is at any thickness)
        const t = el('input'); t.type = 'number'; t.step = tc.step; t.min = 0; t.value = String(+tc.to(l.t).toFixed(tc.d)); t.setAttribute('aria-label', 'Layer ' + (i + 1) + ': how thick'); t.dataset.k = 'layert' + i;
        t.addEventListener('change', () => { const v = parseFloat(t.value); if (Number.isFinite(v) && v > 0) change((n) => { n[i].t = tc.from(v); }); else t.value = String(+tc.to(l.t).toFixed(tc.d)); });
        ln.append(t, el('span', 'unit', tc.unit));
      }
      ln.append(el('span', 'layer-r', fmt.rvalue(sum.parts[i].r)));
      const btn = (text, tip, fn, off) => { const b = el('button', 'btn mini', text); b.type = 'button'; b.dataset.tip = tip; b.setAttribute('aria-label', tip + ' (layer ' + (i + 1) + ')'); b.disabled = !!off; b.addEventListener('click', fn); return b; };
      ln.append(btn('\u2191', forWall ? 'Move it outward' : 'Move it up', () => change((n) => { const x = n[i - 1]; n[i - 1] = n[i]; n[i] = x; }), i === 0),
        btn('\u2193', forWall ? 'Move it inward' : 'Move it down', () => change((n) => { const x = n[i + 1]; n[i + 1] = n[i]; n[i] = x; }), i === layers.length - 1),
        btn('\u00d7', 'Take this layer out', () => change((n) => { n.splice(i, 1); }), layers.length < 2));
      row.append(what, ln);
      if (m.fill) {
        const fr = el('select', 'layer-fr'); fr.setAttribute('aria-label', 'Layer ' + (i + 1) + ': the framing it lies between'); fr.dataset.k = 'layerfr' + i;
        const list = [['', 'Not between framing']].concat(Object.entries(S.FRAMING).filter(([k, f]) => !!f.wall === !!forWall || k === l.fr).map(([k, f]) => [k, f.label]));
        for (const [k, text] of list) { const op = el('option', null, text); op.value = k; fr.append(op); }
        fr.value = l.fr || '';
        fr.addEventListener('change', () => change((n) => { if (fr.value) n[i].fr = fr.value; else delete n[i].fr; }));
        row.append(fr);
      }
      box.append(row);
    });
    const add = el('button', 'btn', 'Add a layer'); add.type = 'button'; add.dataset.k = 'layeradd'; add.disabled = layers.length >= S.LAYERS_MOST;
    add.addEventListener('click', () => change((n) => { n.push({ m: 'xps', t: S.LAYER_MATS.xps.t }); }));
    const foot = el('div', 'actions'); foot.append(add); box.append(foot);
    body.append(box);
    const framed = layers.some((l) => l.fr && (S.LAYER_MATS[l.m] || {}).fill);
    body.append(el('p', 'hintline', (forWall ? 'Listed from the outside in. ' : 'Listed from the top down. ') + 'Together they come to ' + fmt.rvalue(sum.r) + (framed ? ', framing and all' : '') + ', and ' + S.thinLen(sum.t, us()) + ' thick.'
      + (framed ? ' Beside a layer is what its filling is worth by itself: the framing it lies between takes the whole down.' : '')));
  }
  // The floor between two storeys (every such floor of the building): what it is built of, or an R-value that is typed.
  function betweenFields(body) {
    const env = state.scene.env, key = S.betweenKey(env), kr = CONV.rvalue(), usual = S.betweenRsi({});
    const row = selectField(body, {
      label: 'Floor between storeys', wide: true, value: key, options: Object.entries(S.BETWEENS).map(([k, m]) => [k, m.label]),
      onChange: (v) => { if (v === 'framed') delete env.between; else env.between = v; if (v === 'set') env.betweenR = env.betweenR > 0 ? env.betweenR : Math.round(usual * 1e4) / 1e4; else delete env.betweenR; commit(); renderEnv(); },
    });
    row.querySelector('select').dataset.k = 'between';
    if (key === 'set') {
      const r = numField(body, { label: 'Its R-value', conv: kr, value: S.betweenRsi(env), min: S.TYPED.floorR[0], max: S.TYPED.floorR[1], onChange: (v) => { env.betweenR = S.typed('floorR', v) || usual; commit(); renderEnv(); } });
      r.querySelector('input').dataset.k = 'betweenr'; r.title = 'The floor and the ceiling under it, framing and all, without the still air on its two faces.';
    }
    const u = S.betweenU(env);
    body.append(el('p', 'hintline', 'Heat passes through it between the room above and the room below when they differ in temperature: ' + fmt.rvalue(S.betweenRsi(env)) + ', which with the still air on its two faces passes '
      + (us() ? (u / 5.678).toFixed(2) + ' BTU/h for each sq ft and °F' : u.toFixed(2) + ' W for each m² and °C') + '. Where stairs or a well are open there is no floor.'));
  }
  // The R-value of a floor over a crawl space or a basement: the kind's own until another is typed.
  // (o: the building's conditions or a room's own, with `floor` and `floorR`)
  function floorRField(body, o, onSet) {
    const usual = S.FLOORS[o.floor].rsi, kr = CONV.rvalue();
    const row = numField(body, { label: 'R-value of the floor', conv: kr, value: o.floorR > 0 ? o.floorR : usual, min: S.TYPED.floorR[0], max: S.TYPED.floorR[1], onChange: (v) => onSet(typedOr(kr, v, usual)) });
    row.querySelector('input').dataset.k = 'floorr'; row.title = 'The floor over that space: its insulation, framing and all. The better the floor, the colder the space under it sits.';
    if (o.floorR > 0) body.append(el('p', 'hintline', 'Typed. This kind of floor is usually ' + fmt.rvalue(usual) + ': type that to go back to it.'));
  }
  // the walls with a room on one side and outdoors on the other (their ids)
  function outsideWalls() {
    const ids = new Set();
    const now = S.storeyNow(state.scene);      // (of the storey shown)
    for (const rm of Loads.takeoff(state.scene, state.sim)) if ((rm.storey || 0) === now) for (const q of rm.pieces) if (!q.above) ids.add(q.wall);
    return ids;
  }
  function actionRow(parent, buttons) {
    const row = el('div', 'actions');
    for (const [text, fn, cls, tip] of buttons) {
      const b = el('button', 'btn' + (cls ? ' ' + cls : ''), text); b.type = 'button';
      if (tip) b.dataset.tip = tip;
      b.addEventListener('click', fn); row.append(b);
    }
    parent.append(row);
  }
  // A box of numbers that keep changing while the simulation runs.
  // rows: [label, key]; returns set(key, text).
  function liveBox(parent, title, rows) {
    const box = el('div', 'live'), dl = el('dl', 'readings'), map = {};
    box.append(el('div', 'live-title', title));
    for (const [label, key] of rows) { const dd = el('dd', null, '–'); map[key] = dd; dl.append(el('dt', null, label), dd); }
    box.append(dl); parent.append(box);
    return (key, text) => { const dd = map[key]; if (dd && dd.textContent !== text) dd.textContent = text; };
  }
  function setSeg(container, attr, value) {
    for (const b of container.querySelectorAll('button')) b.classList.toggle('on', b.dataset[attr] === String(value));
  }
  let toastTimer = 0;
  function toast(msg, ms) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms || 2600);
  }
  function download(text, type, name) {
    const a = el('a'); a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const fileBase = () => (state.scene.name || 'layout').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'layout';

  // --- what devices are doing --------------------------------------------------
  const depth = () => state.scene.depth;
  // the roof over a floor plan, when one is drawn (roof.js)
  const roofOf = () => { const R = state.sim && state.sim.planRoof; return R && R.kind !== 'none' && R.cells.length ? R : null; };
  const RF = S.Roof;
  // The settings of the roof: shown under Conditions, and when the roof itself is clicked.
  function roofFields(body) {
    const sc = state.scene, rf = sc.roof, env = sc.env, on = rf.kind !== 'none', K = RF.KINDS[rf.kind] || RF.KINDS.none;
    const redo = () => { commit(); renderEnv(); if (state.sel && state.sel.type === 'roof') renderSel(); renderSlice(); };
    selectField(body, { label: 'Roof', wide: true, value: rf.kind, options: Object.entries(RF.KINDS).map(([k, m]) => [k, m.label]), onChange: (v) => { rf.kind = v; redo(); if (v !== 'none' && !roofOf()) toast('The roof goes over closed-in rooms. Draw a room and it will appear.', 4500); } });
    if (on && rf.kind !== 'flat') {
      selectField(body, { label: 'Pitch', value: rf.pitch, options: [2, 3, 4, 5, 6, 7, 8, 9, 10, 12].map((x) => [x, x + ' in 12']), onChange: (v) => { rf.pitch = parseInt(v, 10); redo(); } });
      if (rf.kind !== 'hip') selectField(body, { label: rf.kind === 'shed' ? 'Low edge' : 'Ridge runs', value: rf.ridge, options: rf.kind === 'shed' ? [['x', 'Along the bottom'], ['y', 'Along the right']] .concat(rf.ridge === 'auto' ? [['auto', 'Picked for you']] : []) : [['auto', 'Along the long side'], ['x', 'Left to right'], ['y', 'Top to bottom']], onChange: (v) => { rf.ridge = v; redo(); } });
    }
    if (on) numField(body, { label: 'Eaves past the walls', conv: smallConv(sc.dx), value: rf.over, min: 0, max: 1.3, onChange: (v) => { rf.over = Math.round(v / sc.dx) * sc.dx; redo(); } });
    selectField(body, { label: 'Ceiling insulation', wide: true, value: env.ceiling || 'r38', options: Object.entries(S.CEILINGS).map(([k, m]) => [k, m.label]), onChange: (v) => {
      // (an R-value to type begins at the one it had)
      // (and layers begin at what a ceiling of the kind it had is built up from)
      const was = S.ceilingRsi(env), had = env.ceiling;
      if (v === 'set') env.ceilingR = was < Infinity ? was : S.CEILINGS.set.rsi; else delete env.ceilingR;
      if (v === 'layers') { if (had !== 'layers') env.ceilingLayers = S.ceilingLayersFor(had, was < Infinity ? was : 0); } else delete env.ceilingLayers;
      env.ceiling = v; redo();
    } });
    if (env.ceiling === 'set') numField(body, { label: 'Its R-value', conv: CONV.rvalue(), value: S.ceilingRsi(env), min: S.TYPED.ceilingR[0], max: S.TYPED.ceilingR[1], onChange: (v) => { env.ceilingR = v; redo(); } });
    if (env.ceiling === 'layers') layersEditor(body, env.ceilingLayers, false, (list) => { env.ceilingLayers = list; redo(); });
    { const n = ownShells().ownCeil; if (n) body.append(el('p', 'hintline', (n === 1 ? 'One room has' : n + ' rooms have') + ' a ceiling of ' + (n === 1 ? 'its' : 'their') + ' own: click a room to see it or change it.')); }
    if (on && K.attic) selectField(body, { label: 'Attic vents', wide: true, value: rf.vent, options: Object.entries(RF.VENTS).map(([k, m]) => [k, m.label]), onChange: (v) => { rf.vent = v; redo(); } });
    // with 3D air, the attic's air is part of it (it moves, and is warmer at the ridge); or it can be kept at one temperature
    if (on && K.attic && sc.air3d) selectField(body, { label: 'Attic air', wide: true, value: rf.air === 'still' ? 'still' : 'moves', options: [['moves', 'Moves: part of the 3D air'], ['still', 'One temperature (fewer cells)']], onChange: (v) => { rf.air = v; redo(); } });
    if (on) {
      numField(body, { label: 'Snow on the roof at start', conv: CONV.snow(), value: env.snowStart || 0, min: 0, max: 2, onChange: (v) => { env.snowStart = v; commit(); toast('The starting snow applies when you press Restart.'); } });
      numField(body, { label: 'Snowfall', conv: CONV.snowRate(), value: env.snowfall || 0, min: 0, max: 0.3, onChange: (v) => { env.snowfall = v; commit(); } });
      numField(body, { label: 'Rain', conv: CONV.rainRate(), value: env.rain || 0, min: 0, max: 200, onChange: (v) => { env.rain = v; commit(); } });
      checkField(body, 'Clear sky (the roof loses heat to it)', !!env.clearSky, (v) => { env.clearSky = v; commit(); });
    }
  }
  // A room's numbers: from the 3D air when that is on (floor and ceiling temperatures too).
  const roomStats = (r) => (state.sim3 ? S3.roomStats3(state.scene, state.sim, state.sim3, r) : S.roomStats(state.scene, state.sim, r));
  const unitOf = (d) => (state.sim.units || []).find((u) => u.id === d.id) || null;
  const hunitOf = (d) => ((state.sim3 || state.sim).hunits || []).find((u) => u.id === d.id) || null;      // dehumidifier or humidifier at work
  // --- ducts -------------------------------------------------------------------
  const ductNet = () => (state.sim && state.sim.ductNet) || null;
  // where a duct can run: with an attic drawn, the attic is a place of its own
  const ductWhere = (cur) => {
    const R = roofOf(), attic = (R && R.attic) || cur === 'attic';
    if (state.scene.mode !== 'plan') return [['in', 'The air it is drawn through'], ['out', 'Outside the heated space (attic, crawl space)']];
    return [['in', 'The ceiling over the rooms']].concat(attic ? [['attic', 'The attic']] : [])
      .concat([['open', 'The room itself, in the open (a warehouse)'], ['out', attic ? 'Outdoors (or a crawl space)' : 'Outside the heated space (attic, crawl space)']]);
  };
  // Where a new duct goes while the choice is left alone: the attic when the building has one, or else the ceiling.
  const ductPlace = (w) => (w && w !== 'auto' ? w : state.scene.mode === 'plan' && roofOf() && roofOf().attic ? 'attic' : 'in');
  // The pieces of a duct in the network (it is cut where others branch off it), and the one carrying the most air.
  const ductEdges = (k) => { const n = ductNet(); return (n && n.byDuct.get(k.id)) || []; };
  function ductMain(k) { let best = null; for (const e of ductEdges(k)) if (e.tree && (!best || e.Q > best.Q)) best = e; return best; }
  // Its size across, m: worked out for a duct that is part of a system, a stand-in until then.
  function ductSize(k) { const e = ductMain(k); return e ? e.D : k.size > 0 ? k.size : 0.2; }
  const ductWidth = (k) => Math.max(ductSize(k), 5 / state.view.scale);
  const unitSys = (d) => { const n = ductNet(), s = n && d.kind === 'ahu' ? n.byDev.get(d.id) : null; return s && s.sup ? s : null; };
  const registerTerm = (d) => { const n = ductNet(), t = n && d.kind === 'register' ? n.byDev.get(d.id) : null; return t && t.tree ? t : null; };
  const suppliesByDuct = (d) => { const s = unitSys(d); return !!(s && s.sup.ducted); };
  const toneOf = (t, ref) => (t === t && ref === ref ? (t > ref + 1.5 ? 'warm' : t < ref - 1.5 ? 'cool' : 'air') : 'air');
  // How a duct should be drawn: which side it is on, its air flow and speed, which way the air runs
  // along it (1 = from its first point to its second), and whether it carries warmed or cooled air.
  function ductLook(k) {
    const e = ductMain(k), size = ductSize(k);
    if (!e) return { size, side: null, q: 0, v: 0, dir: 1, tone: 'air', bad: ductEdges(k).some((x) => x.bad && x.bad !== 'same') };
    const side = e.tree.side, away = (e.down.x - e.up.x) * (k.x2 - k.x1) + (e.down.y - e.up.y) * (k.y2 - k.y1) >= 0 ? 1 : -1;
    const rt = e.tree.sys.rt;
    return { size, side, q: e.Q, v: e.v || 0, dir: side === 'S' ? away : -away, tone: side === 'S' && e.rt && rt ? toneOf(e.rt.tin, rt.tReturn) : 'air', bad: false };
  }
  // On the picture a duct carries just its size; its air flow is in its pop-up and on its registers.
  function ductLabel(k) { const e = ductMain(k); return e ? fmt.duct(e.D) : ''; }
  // 'warm', 'cool' or 'air' for a supply register that is blowing, 'idle' for one that is not,
  // 'return' for a return grille, 'loose' for a register with no duct to an air handler.
  function registerLook(d) {
    const t = registerTerm(d);
    if (!t) return 'loose';
    if (t.tree.side === 'R') return 'return';
    if (!(t.Q > 0) || !t.rt) return 'idle';
    const rt = t.tree.sys.rt;
    return toneOf(t.rt.temp, rt ? rt.tReturn : NaN);
  }
  const registerName = (d) => { const t = registerTerm(d); return !t ? 'Register' : t.tree.side === 'R' ? 'Return grille' : 'Supply register'; };
  // Supply air that has no open way back to a return (a room behind a shut door): it is pushed
  // out through the walls, and the same amount of outdoor air is drawn in elsewhere.
  function airNoWayBack() {
    const sim = state.sim3 || state.sim, cellVol = sim.dx * sim.dx * sim.depth;
    let w = 0;
    for (const cells of sim.closedComps || []) { let n = 0; for (let k = 0; k < cells.length; k++) n += sim.src[cells[k]]; if (n > 0) w += n * cellVol; }
    return w;
  }

  // Air a fan-type device moves, m3/s: its speed over its whole face (width x height of the slice).
  function deviceFlow(d) {
    const sys = unitSys(d);
    if (sys) return sys.Q;
    if (d.thru) return d.thru;
    if (d.kind === 'fan' || d.kind === 'rack') return (d.speed || 0) * d.h * depth();
    return 0;
  }
  // Rough electrical draw in watts. Fan power uses typical watts per CFM.
  function electric(d) {
    if (!d.on) return 0;
    const env = state.scene.env, u = unitOf(d), cfm = deviceFlow(d) * 2118.88, sys = unitSys(d);
    // a ducted unit: the compressor, and a blower working against the measured duct pressure
    if (sys) return (u ? S.heatPumpDraw(u, u.sense === u.sense ? u.sense : env.tinit, state.sim.tout) : 0) + sys.fanW;
    const tin = u && u.sense === u.sense ? u.sense : env.tinit;
    switch (d.kind) {
      case 'heater': case 'baseboard': return u ? u.out : d.power;
      case 'radiant': return u ? u.out : 0;
      case 'rack': return S.burnsGas(d) ? cfm * 0.05 : d.tstat && u ? u.out : d.power;      // (a unit heater: on gas only its fan draws; electric, what it gives now)
      case 'exhaust': return d.as === 'dustcollector' ? d.power || 0 : 0;      // (its motor)
      case 'smoke': return d.as === 'process' ? d.power || 0 : 0;      // (a machine: nearly all it draws ends up as this heat)
      case 'vav': return u ? u.reheat : 0;      // (its reheat coil, taken as electric)
      case 'appliance': return d.power;
      case 'ceilfan': return 15 + 45 * (d.speed || 0);
      case 'dehum': case 'humid': { const hu = hunitOf(d); return hu ? hu.frac * hu.watts : 0; }
      case 'cooler': return (u ? -u.out : -d.power) / S.heatPumpCop(false, tin, state.sim.tout);
      case 'heatpump': case 'ahu': return u ? S.heatPumpDraw(u, tin, state.sim.tout) + cfm * (d.kind === 'ahu' ? 0.35 : 0.08) : 0;
      case 'fan': return cfm * 0.05;
      default: return 0;
    }
  }
  // 'heat', 'cool' or 'idle' for a thermostat unit; null for anything else.
  function unitState(d) {
    const u = d.on ? unitOf(d) : null;
    if (!u) return null;
    return u.out > u.cap * 0.02 ? 'heat' : u.out < -u.cap * 0.02 ? 'cool' : 'idle';
  }
  function unitText(u, d) {
    const pump = d && u.hp;
    if (pump && u.hp.cycle && u.level != null) {
      // an on-and-off unit at normal speed: every start and stop is followed (S.control)
      if (!u.run) return Math.abs(u.setpoint - u.lag) > S.HP_IDLE ? 'Stopped between runs' : 'Stopped until the room needs it';
      return (u.run > 0 ? 'Heating ' : 'Cooling ') + fmt.heat(Math.abs(u.out)) + (Math.abs(u.out) < 0.9 * Math.abs(u.level) ? ', just started' : '');
    }
    if (Math.abs(u.out) < u.cap * 0.02) return 'Resting';
    // a heat pump asked for less than it gives while it runs is on for part of the time (and pays for the starts: S.heatPumpPower)
    const share = pump ? S.heatPumpRunShare(u, state.sim.tout) : 1;
    return (u.out > 0 ? 'Heating ' : 'Cooling ') + fmt.heat(Math.abs(u.out)) + (share < 1 ? ', on ' + Math.max(1, Math.round(100 * share)) + '% of the time' : '');
  }
  // The air a fan set through a wall is really moving, m3/s (flat air; with 3D air the picture's one layer cannot say: null).
  // A fan pushes the air in its hole toward its rated speed, and the rest of the building has to let that air
  // come and go: with no vent, window or door open into the room it draws from, it moves next to nothing.
  // (the share of its set flow comes from the pressures the building settles at: S.airNetwork)
  const fanRated = (d) => (S.defOf(d).through ? d.thru || 0 : Math.abs(d.flow || 0));
  const fanShare = (d) => { const X = state.sim3 || state.sim, f = X && X.flowFac ? X.flowFac.get(d.id) : null; return f == null ? 1 : f; };
  const throughFlow = (d) => (d.on ? fanShare(d) * fanRated(d) : null);
  const fanStarved = (d) => !!d.on && fanRated(d) > 0 && fanShare(d) < 0.4;
  // Main number of a device, and its name with that number (for labels on the picture).
  function deviceValue(d) {
    const set = () => 'set ' + fmt.temp(d.setpoint, 0);
    switch (d.kind) {
      case 'heater': case 'baseboard': return d.tstat ? set() : fmt.power(d.power);
      case 'radiant': return set();
      case 'stove': return fmt.heat(d.power);
      case 'appliance': return fmt.power(d.power);
      case 'ceilfan': return fmt.speed(d.speed);
      case 'dehum': case 'humid': return 'to ' + Math.round(d.hset) + ' %';
      case 'cooler': return d.tstat ? set() : fmt.heat(-d.power);
      case 'heatpump': return set();
      case 'ahu': return unitSys(d) ? set() + ' · ' + fmt.flow(unitSys(d).Q) : set();
      case 'register': { const t = registerTerm(d); return t ? fmt.flow(t.Q) : 'no duct'; }
      case 'rack': return d.tstat ? set() : fmt.power(d.power);
      case 'fan': return fanStarved(d) ? 'no way for air to follow' : fmt.flow(S.defOf(d).through ? throughFlow(d) || 0 : deviceFlow(d));
      case 'supply': return fanStarved(d) ? 'no way for air to leave' : fmt.flow(d.flow * fanShare(d)) + ' at ' + fmt.temp(d.temp, 0);
      case 'exhaust': return fanStarved(d) ? 'no way for air to follow' : fmt.flow(-d.flow * fanShare(d));
      case 'smoke': return d.as === 'process' ? fmt.heat(d.power) : d.as === 'range' ? fmt.power(d.power) : d.smoke > 0 ? d.smoke + ' g/s' : '';
      case 'vav': { const u = unitOf(d); return u ? fmt.flow(u.qNow) : 'not on a duct'; }
      case 'sensor': return fmt.q(state.chartQ, sensorRead(d, state.chartQ));
      default: return '';
    }
  }
  function describe(d) {
    const v = deviceValue(d);
    if (d.kind === 'register') { const t = registerTerm(d); return (!t ? 'Register' : t.tree.side === 'R' ? 'Return' : 'Supply') + ' · ' + (d.on ? v : 'shut'); }
    return (d.kind === 'sensor' ? d.name : S.defOf(d).label) + (v ? ' · ' + v : '') + (d.on ? '' : ' (off)');
  }
  // Air through an open window or door, as "in / out" of the room where that makes sense.
  function openingAir(o) {
    const f = S.openingFlow(state.scene, state.sim, o);
    if (!f) return null;
    if (f.sideFwd >= 0 && f.sideBack === -2) return { a: ['Coming in', f.fwd], b: ['Going out', f.back] };
    if (f.sideBack >= 0 && f.sideFwd === -2) return { a: ['Coming in', f.back], b: ['Going out', f.fwd] };
    return { a: ['One way', f.fwd], b: ['The other way', f.back] };
  }
  // Mean air temperature of the rooms; of all the air if nothing is walled in.
  function roomAverage(sim) {
    let sum = 0, cnt = 0;
    const a3 = state.sim3;
    if (a3) {
      // 3D air: the whole volume of the rooms, not just the slice
      for (let r = 0; r < a3.rooms.length && r < a3.atticBase; r++) { const cells = a3.rooms[r]; for (let k = 0; k < cells.length; k++) sum += a3.T[cells[k]]; cnt += cells.length; }      // (attics that are part of the air come after the rooms: not counted)
      if (cnt) return { value: sum / cnt, enclosed: true };
    }
    for (const cells of sim.rooms || []) {
      if (cells.length < 40) continue;
      for (let k = 0; k < cells.length; k++) sum += sim.T[cells[k]];
      cnt += cells.length;
    }
    return cnt ? { value: sum / cnt, enclosed: true } : sim.meanAirTemp();
  }

  // --- panels ----------------------------------------------------------------
  // max: where the slider of an ordinary thing ends; bigMax: where a commercial thing's does (and anything typed past
  // max); hard: the most that can be typed.
  const DEVICE_FIELDS = {
    power: { label: 'Heat output', conv: CONV.watts, get: (d) => d.power, set: (d, v) => { d.power = v; }, min: 0, max: 10000, bigMax: 60000, hard: 150000, sliderStep: 50 },
    heatout: { label: 'Heat output', conv: CONV.heat, get: (d) => d.power, set: (d, v) => { d.power = v; }, min: 0, max: 10000, bigMax: 60000, hard: 150000, sliderStep: 50 },      // (the same in BTU/h, for a unit heater)
    cooling: { label: 'Cooling', conv: CONV.heat, get: (d) => -d.power, set: (d, v) => { d.power = -v; }, min: 0, max: 10000, bigMax: 60000, hard: 150000, sliderStep: 50 },
    speed: { label: 'Air speed', conv: CONV.speed, get: (d) => d.speed, set: (d, v) => { d.speed = v; }, min: 0, max: 8, sliderStep: 0.05 },
    cfm: { label: 'Airflow', conv: CONV.flow, get: (d) => d.speed * d.h * depth(), set: (d, v) => { d.speed = v / (d.h * depth()); }, min: 0, max: (d) => 8 * d.h * depth(), sliderStep: 0.01 },
    throw: { label: 'Throw speed', conv: CONV.speed, get: (d) => d.speed, set: (d, v) => { d.speed = v; }, min: 0, max: 8, sliderStep: 0.1 },
    flow: { label: 'Airflow', conv: CONV.flow, get: (d) => d.flow, set: (d, v) => { d.flow = v; }, min: 0, max: 2, bigMax: 8, hard: 15, sliderStep: 0.01 },
    exflow: { label: 'Airflow', conv: CONV.flow, get: (d) => -d.flow, set: (d, v) => { d.flow = -v; }, min: 0, max: 2, bigMax: 8, hard: 15, sliderStep: 0.01 },
    thru: { label: 'Airflow', conv: CONV.flow, get: (d) => d.thru, set: (d, v) => { d.thru = v; }, min: 0.02, max: 3, bigMax: 10, hard: 20, sliderStep: 0.01 },
    jet: { label: 'Outlet air speed', conv: CONV.speed, get: (d) => d.jet, set: (d, v) => { d.jet = v; }, min: 0.5, max: 10, sliderStep: 0.1 },
    temp: { label: 'Supply temperature', conv: CONV.temp, get: (d) => d.temp, set: (d, v) => { d.temp = v; }, min: -10, max: 60, sliderStep: 0.5 },
    capacity: { label: 'Capacity', conv: CONV.heat, get: (d) => d.capacity, set: (d, v) => { d.capacity = v; }, min: 500, max: 30000, bigMax: 180000, hard: 300000, sliderStep: 250 },
    oa: { label: 'Outdoor air, of its airflow', conv: CONV.pct, get: (d) => d.oa || 0, set: (d, v) => { d.oa = Math.round(v); }, min: 0, max: 100, sliderStep: 5 },
    facev: { label: 'Air speed at its open front', conv: CONV.speed, get: (d) => -d.flow / S.hoodArea(d), set: (d, v) => { d.flow = -v * S.hoodArea(d); }, min: 0.2, max: 1, sliderStep: 0.01 },
    sash: { label: 'Sash open', conv: CONV.pct, get: (d) => (d.sash == null ? 100 : d.sash), set: (d, v) => { const fv = -d.flow / S.hoodArea(d); d.sash = Math.round(v); d.flow = -fv * S.hoodArea(d); }, min: 10, max: 100, sliderStep: 5 },      // (the air speed at the front is kept: less air through a smaller opening)
    catch: { label: 'Of the dust, it catches', conv: CONV.pct, get: (d) => (d.catch == null ? 99 : d.catch), set: (d, v) => { d.catch = Math.round(v); }, min: 50, max: 100, sliderStep: 1 },
    motor: { label: 'Motor', conv: CONV.watts, get: (d) => d.power || 0, set: (d, v) => { d.power = v; }, min: 0, max: 15000, bigMax: 15000, hard: 75000, sliderStep: 50 },
    stops: { label: 'Of the air through the open door, it stops', conv: CONV.pct, get: (d) => (d.stops == null ? 70 : d.stops), set: (d, v) => { d.stops = Math.round(v); }, min: 0, max: 90, sliderStep: 5 },
    qmax: { label: 'Air, at most', conv: CONV.flow, get: (d) => d.qmax, set: (d, v) => { d.qmax = v; }, min: 0.02, max: 2, bigMax: 4, hard: 15, sliderStep: 0.01 },
    qmin: { label: 'Air, at least (of its most)', conv: CONV.pct, get: (d) => d.qmin, set: (d, v) => { d.qmin = Math.round(v); }, min: 10, max: 100, sliderStep: 5 },
    coolto: { label: 'Cool its rooms to', conv: CONV.temp, get: (d) => d.coolTo, set: (d, v) => { d.coolTo = v; if (d.heatTo > v - 0.5) d.heatTo = v - 0.5; }, min: 15, max: 32, sliderStep: 0.5 },
    heatto: { label: 'Heat its rooms to', conv: CONV.temp, get: (d) => d.heatTo, set: (d, v) => { d.heatTo = Math.min(v, d.coolTo - 0.5); }, min: 10, max: 30, sliderStep: 0.5 },
    reheat: { label: 'Reheat coil', conv: CONV.heat, get: (d) => d.reheat || 0, set: (d, v) => { d.reheat = v; }, min: 0, max: 10000, bigMax: 30000, hard: 150000, sliderStep: 50 },
    setpoint: { label: 'Hold room at', conv: CONV.temp, get: (d) => d.setpoint, set: (d, v) => { d.setpoint = v; }, min: 5, max: 35, sliderStep: 0.5 },
    smoke: { label: 'Smoke', conv: () => plain('g/s', 0.05, 2), get: (d) => d.smoke, set: (d, v) => { d.smoke = v; }, min: 0, max: 2, sliderStep: 0.01 },
    co2: { label: 'CO₂ breathed out', conv: () => plain('L/s', 0.001, 4), get: (d) => d.co2, set: (d, v) => { d.co2 = v; }, min: 0, max: 0.05, sliderStep: 0.0005 },
    moist: { label: 'Moisture given off', conv: CONV.moist, get: (d) => d.moist || 0, set: (d, v) => { d.moist = v; }, min: 0, max: 0.001, sliderStep: 0.000005 },
    fan: { label: 'Blower speed', conv: CONV.pct, get: (d) => (d.fan == null ? 100 : d.fan), set: (d, v) => { d.fan = Math.round(v); }, min: 30, max: 100, sliderStep: 5 },
    hset: { label: 'Hold humidity at', conv: CONV.pct, get: (d) => d.hset, set: (d, v) => { d.hset = Math.round(v); }, min: 20, max: 80, sliderStep: 1 },
    water: { label: 'Water, at most', conv: CONV.waterDay, get: (d) => d.water, set: (d, v) => { d.water = v; }, min: 2e-5, max: 2e-3, sliderStep: 2e-5 },
    rh: { label: 'Supply humidity', conv: CONV.pct, get: (d) => (d.rh == null ? 50 : d.rh), set: (d, v) => { d.rh = v; }, min: 5, max: 100, sliderStep: 1 },
  };
  const MODES = [['auto', 'Heat or cool'], ['heat', 'Heat only'], ['cool', 'Cool only']];
  const USES_POWER = { heater: 1, cooler: 1, heatpump: 1, ahu: 1, fan: 1, rack: 1, baseboard: 1, radiant: 1, appliance: 1, ceilfan: 1 };
  const materialOptions = () => Object.entries(S.MATERIALS).map(([k, m]) => [k, m.label]);

  // A heat pump's own settings: how it runs, and its maker's data sheet.
  function heatPumpFields(body, obj) {
    const cycle = obj.run === 'cycle';
    selectField(body, { label: 'Runs', wide: true, value: cycle ? 'cycle' : 'vary', options: [['vary', 'At varying speed'], ['cycle', 'On and off']], onChange: (v) => { if (v === 'cycle') { obj.run = 'cycle'; if (!(obj.onShare > 0)) obj.onShare = 1; if (!(obj.cph > 0)) obj.cph = S.HP_CPH; } else { delete obj.run; delete obj.onShare; delete obj.cph; } commit(); } });
    if (cycle) {
      numField(body, { label: 'While on, of its most', conv: CONV.pct(), value: Math.round(100 * (obj.onShare || 1)), min: 30, max: 100, slider: true, sliderStep: 5, onChange: (v, final) => { obj.onShare = Math.round(v) / 100; if (final) commit(); else markDirty(); } });
      numField(body, { label: 'Starts an hour, at most', unit: '', step: 1, digits: 0, value: obj.cph || S.HP_CPH, min: 1, max: 8, slider: true, sliderStep: 1, onChange: (v, final) => { obj.cph = Math.round(v); if (final) commit(); else markDirty(); } });
      body.append(el('p', 'hintline', 'It runs in turns, as on a thermostat set for so many starts an hour (3 is usual for a heat pump): that many when it is needed half the time, fewer when it is needed more or less. After each start the heat takes a minute or so to come up while the electricity is drawn in full, so short runs cost more. At 1× to Max you see every start; Fast-forward works with the average.'));
    } else body.append(el('p', 'hintline', 'It turns itself down to match the room, as far as ' + (obj.sheet ? 'the least its data sheet gives (30% of its most where the sheet does not say)' : '30% of its capacity') + '. Asked for less than that it runs on and off, and the starts cost it.'));
    checkField(body, 'Set from its data sheet', !!obj.sheet, (v) => { if (v) obj.sheet = S.blankSheet(); else delete obj.sheet; commit(); });
    if (obj.sheet) sheetFields(body, obj);
  }
  // The table a data sheet is typed into: for each outdoor temperature, the heat (or cooling) the unit gives and
  // the electricity it draws, at the least it turns down to, at its rated point and at its most.
  function sheetFields(body, obj) {
    const sh = obj.sheet, heat = CONV.heat(), temp = CONV.temp(), box = el('div', 'sheet');
    // (the panel is drawn again after every change: put the pointer back in the box it had moved to)
    const later = () => setTimeout(() => {
      const a = document.activeElement, k = a && a.dataset ? a.dataset.k : null;
      commit();
      const n = k ? $('selBody').querySelector('[data-k="' + k + '"]') : null;
      if (n) { n.focus(); n.select(); }
    }, 0);
    const input = (key, value, label) => { const i = el('input'); i.type = 'number'; i.dataset.k = key; i.value = value; i.setAttribute('aria-label', label); return i; };
    body.append(el('p', 'hintline', 'From the maker\'s data sheet (the submittal, or a listing of cold-climate heat pumps): for each outdoor temperature it gives, the ' + (us() ? 'BTU/h' : 'heat') + ' the unit gives and the watts of electricity it draws for that. Fill in what the sheet has and leave the rest empty.'));
    // which unit it is: for your own notes, kept with the layout
    const nm = el('input', 'sheet-name'); nm.type = 'text'; nm.maxLength = 60; nm.value = sh.name || ''; nm.placeholder = 'Make and model (for your notes)'; nm.dataset.k = 'name'; nm.setAttribute('aria-label', 'Make and model');
    nm.addEventListener('change', () => { const v = nm.value.trim(); if (v) sh.name = v; else delete sh.name; later(); });
    box.append(nm);
    for (const [side, title] of [['heat', 'Heating'], ['cool', 'Cooling']]) {
      box.append(el('div', 'sheet-title', title));
      sh[side].forEach((r, i) => {
        const at = el('div', 'sheet-at'), tIn = input(side + i + 't', String(+temp.to(r.t).toFixed(1)), title + ', outdoor temperature');
        tIn.addEventListener('change', () => { const v = parseFloat(tIn.value); if (Number.isFinite(v)) r.t = Math.max(-60, Math.min(60, Math.round(temp.from(v) * 1e4) / 1e4)); later(); });
        const rm = el('button', 'sheet-x', '×'); rm.type = 'button'; rm.title = 'Take this temperature off the sheet'; rm.setAttribute('aria-label', rm.title);
        rm.addEventListener('click', () => { sh[side].splice(i, 1); commit(); });
        at.append(el('span', null, 'Outdoors'), tIn, el('span', 'unit', temp.unit), rm);
        const grid = el('div', 'sheet-grid');
        grid.append(el('span'), el('span', 'col', 'Least'), el('span', 'col', 'Rated'), el('span', 'col', 'Most'));
        for (const n of [0, 1]) {
          grid.append(el('span', 'rowl', n ? (us() ? 'Watts' : 'Electricity, W') : us() ? heat.unit : side === 'heat' ? 'Heat, W' : 'Cooling, W'));
          for (const k of ['least', 'rated', 'most']) {
            const v = r[k] && r[k][n], inp = input(side + i + k + n, v > 0 ? String(n ? Math.round(v) : +heat.to(v).toFixed(0)) : '', title + ' at ' + fmt.temp(r.t, 0) + ', ' + k + ', ' + (n ? 'watts of electricity' : heat.unit));
            inp.min = 0;
            inp.addEventListener('change', () => {
              const raw = parseFloat(inp.value), ok = Number.isFinite(raw) && raw > 0;
              const q = ok ? Math.round(heat.from(raw) * 10) / 10 : 0;
              if (!n) { if (ok) r[k] = r[k] && r[k][1] > 0 ? [q, r[k][1]] : [q]; else delete r[k]; }
              else if (!r[k]) { inp.value = ''; if (ok) toast('Fill in the ' + (us() ? 'BTU/h' : 'heat') + ' above it first.'); return; }
              else r[k] = ok ? [r[k][0], raw] : [r[k][0]];
              later();
            });
            grid.append(inp);
          }
        }
        box.append(at, grid);
      });
      const add = el('button', 'btn sheet-add', '+ Another outdoor temperature'); add.type = 'button';
      add.addEventListener('click', () => { if (sh[side].length >= 12) { toast('A sheet holds up to twelve temperatures a side.'); return; } sh[side].push({ t: side === 'heat' ? 0 : 30 }); commit(); });
      box.append(add);
    }
    body.append(box);
    const pump = S.heatPumpSpec(obj), empty = !pump.heat && !pump.cool;
    if (empty) body.append(el('p', 'hintline warn', 'Nothing to go by yet: the sheet needs, at one temperature at least, a heat and the watts drawn for it. Until then the unit goes by its Capacity.'));
    else if (!pump.heat || !pump.cool) body.append(el('p', 'hintline', (pump.heat ? 'Cooling' : 'Heating') + ' is not on the sheet yet: for that it goes by the Capacity above and a typical efficiency.'));
    actionRow(body, [['Fill in an example', () => { obj.sheet = S.SHEET_EXAMPLE(); commit(); toast('Filled in: a 15,000 BTU/h cold-climate ductless unit, from its maker\'s data sheet.', 4500); }, '', 'Fill in an example|The figures of a real 15,000 BTU/h cold-climate ductless unit, to see how a sheet is filled in. It replaces what is in the table.']]);
    body.append(el('p', 'hintline', 'Between the sheet\'s points the app draws straight lines; a room warmer or cooler than the rating\'s changes the efficiency as the ideal cycle\'s would. Defrosting is not counted. A sheet\'s cooling includes drying the air; here all of it cools.'));
  }

  function deviceFields(body, obj, def) {
    for (let key of def.fields) {
      if (key === 'mode') { selectField(body, { label: 'Mode', wide: true, value: obj.mode, options: MODES, onChange: (v) => { obj.mode = v; commit(); } }); continue; }
      if (key === 'tstat') {
        checkField(body, 'Run on a thermostat', !!obj.tstat, (v) => { obj.tstat = v; commit(); });
        if (!obj.tstat) continue;
        key = 'setpoint';
      }
      const f = DEVICE_FIELDS[key];
      const max = typeof f.max === 'function' ? f.max(obj) : f.max, hard = f.hard || max;
      const sliderMax = f.bigMax && (def.big || f.get(obj) > max) ? Math.max(f.bigMax, Math.min(hard, f.get(obj))) : max;
      if (key === 'jet' && suppliesByDuct(obj)) continue;   // its air leaves at the registers
      // a heat pump with a data sheet: the sheet says what it can give, for the side (heating, cooling) it covers
      const pump = key === 'capacity' ? S.heatPumpSpec(obj) : null;
      if (pump && pump.heat && pump.cool) continue;
      numField(body, {
        label: pump && pump.heat ? 'Capacity, cooling' : pump && pump.cool ? 'Capacity, heating' : (key === 'power' || key === 'cooling' || key === 'heatout') && obj.tstat ? f.label + ', at most' : key === 'thru' && unitSys(obj) ? 'Rated airflow' : key === 'exflow' && obj.kind === 'stove' ? 'Air up the chimney' : f.label,
        conv: f.conv(), value: f.get(obj), min: f.min, max: hard, sliderMax, slider: true, sliderStep: f.sliderStep,
        onChange: (v, final) => { f.set(obj, v); if (final) commit(); else markDirty(); },
      });
      if (key === 'oa') {
        // an air handler's outdoor air, and its economizer
        selectField(body, { label: 'Economizer', wide: true, value: obj.econ === 'enthalpy' ? 'enthalpy' : obj.econ ? 'temp' : 'none', options: [['none', 'None'], ['temp', 'Cools with outdoor air, going by its temperature'], ['enthalpy', 'Cools with outdoor air, going by its heat and moisture']],
          onChange: (v) => { if (v === 'none') delete obj.econ; else obj.econ = v === 'enthalpy' ? 'enthalpy' : true; commit(); } });
        checkField(body, 'Outdoor air by CO₂: less of it while few people are in', obj.dcv > 0, (v) => { if (v) obj.dcv = 1000; else delete obj.dcv; commit(); });
        if (obj.dcv > 0) numField(body, { label: 'Hold CO₂ at', unit: 'ppm', step: 50, digits: 0, value: obj.dcv, min: 600, max: 2000, slider: true, sliderStep: 50, onChange: (v, final) => { obj.dcv = Math.round(v); if (final) commit(); else markDirty(); } });
        if ((obj.oa > 0 || obj.econ) && !unitSys(obj)) body.append(el('p', 'hintline warn', 'The outdoor air comes in once the unit has a duct: run one from its front to a room.'));
        else if (obj.oa > 0 || obj.econ) body.append(el('p', 'hintline', (obj.oa > 0 ? 'That share of the air the unit moves is let out at the unit and outdoor air taken in its place, so the pressure in the rooms does not change. ' : '')
          + (obj.econ ? 'While it is cooling, the economizer opens to more outdoor air, up to all of it, as long as outdoors is at least ' + (us() ? '2 °F' : '1 °C') + ' cooler than the air coming back and no warmer than ' + (us() ? '75 °F' : '24 °C')
            + (obj.econ === 'enthalpy' ? ', and holds less heat in all, its moisture counted (cool, damp air can cost more to dry than it saves)' : '') + '. The compressor only does what is left. ' : '')
          + (obj.dcv > 0 && obj.oa > 0 ? 'By CO₂: all of its outdoor air setting when the air coming back is at ' + commas(obj.dcv) + ' ppm or more, a quarter of it at ' + commas(obj.dcv - 200) + ' ppm or less.' : '')));
      }
    }
  }

  // Settings that are a choice, not a number: what a heater burns, where a dust collector's air goes; and what an
  // air curtain or a VAV box is on.
  function choiceFields(body, obj, def) {
    if (def.fuels) {
      const mau = obj.as === 'makeupair';
      selectField(body, { label: 'Its heat comes from', wide: true, value: obj.fuel === 'elec' ? 'elec' : 'gas', options: [['gas', mau ? 'Natural gas, burned in the air it brings in' : 'Natural gas'], ['elec', 'Electricity']], onChange: (v) => { if (v === 'elec') obj.fuel = 'elec'; else delete obj.fuel; commit(); } });
      if (obj.fuel !== 'elec') body.append(el('p', 'hintline', mau ? 'The flame burns in the air stream (direct-fired): all its warmth stays in the air, and so do the steam and the CO₂ it makes. The CO₂ layer shows how much that is.' : 'Four fifths of the gas\'s heat reaches the room; the rest goes up the flue.'));
    }
    if (obj.kind === 'ahu') selectField(body, { label: 'Heats with', wide: true, value: obj.heatBy === 'gas' ? 'gas' : 'pump', options: [['pump', 'A heat pump'], ['gas', 'A gas furnace']], onChange: (v) => { if (v === 'gas') obj.heatBy = 'gas'; else delete obj.heatBy; commit(); } });
    if (obj.as === 'dustcollector') {
      selectField(body, { label: 'Its cleaned air goes', wide: true, value: obj.back === false ? 'out' : 'back', options: [['back', 'Back into the room'], ['out', 'Outdoors']], onChange: (v) => { obj.back = v !== 'out'; commit(); } });
      body.append(el('p', 'hintline', obj.back === false ? 'It blows its air outdoors: as much outdoor air has to come in, and be heated in winter.' : 'It takes air in at its back and hands it back, cleaned, at its front. Turn it (R) to aim that air.'));
    }
    if (obj.as === 'aircurtain') {
      const door = S.curtainDoor(state.scene, obj), share = door ? S.openShare(state.scene, door) : 1;
      body.append(el('p', 'hintline' + (door ? '' : ' warn'), !door ? 'It is not over a door: drag it onto the wall over a door, a dock door or an opening.'
        : 'Over a ' + S.openingLabel(door).toLowerCase() + ' ' + fmt.len(door.w) + ' wide' + (obj.h < door.w - 1e-6 ? ', of which it covers ' + fmt.len(obj.h) + ' (set its Width to the door\'s)' : '') + '. While that stands open, it passes ' + Math.round(100 * share) + '% of the air it would. The model does this by letting air through only the middle of the doorway.'));
    }
    if (obj.kind === 'vav') {
      const n = ductNet(), b = n ? n.byDev.get(obj.id) : null;
      if (!b || !b.box) body.append(el('p', 'hintline warn', obj.on ? 'It is not on a supply duct yet: put it on the duct that feeds its rooms\' registers, on the air handler\'s supply side.' : 'Switched off, it leaves its duct open.'));
      else body.append(el('p', 'hintline', 'Its rooms are the ones the registers beyond it blow into. Between the two temperatures it passes its least air and adds no heat.' + (obj.reheat > 0 ? '' : ' With no reheat coil, a room that needs no cooling is still cooled by that least air.')));
    }
  }

  // What the selection panel shows depends on how the selected thing sits in the duct network
  // (joined or not, supply or return). This sums that up, so the panel is redrawn when it changes.
  let selShown = '';
  function selSignature() {
    if (state.multi) return 'many|' + state.multi.length + '|' + picked().length;
    const o = getSelected();
    if (!o || !state.sel) return '';
    if (state.sel.type === 'duct') { const e = ductMain(o), bad = ductEdges(o).find((x) => x.bad && x.bad !== 'same'); return 'duct|' + (e ? e.tree.side + (e.auto ? e.D : '') : '') + '|' + (bad ? bad.bad : ''); }
    if (state.sel.type === 'device' && o.kind === 'register') { const t = registerTerm(o); return 'reg|' + (t ? t.tree.side : ''); }
    if (state.sel.type === 'device' && o.kind === 'ahu') { const sy = unitSys(o); return 'ahu|' + (sy ? 'ducted|' + (sy.sup.ducted ? 'S' : '') + (ductNet().warnings.length) : ''); }
    return '';
  }
  // ---- Simple and Advanced: how much of the page is shown ----
  // Simple keeps to the basics. Everything else carries the class `adv`, which the style sheet hides while the page's
  // body has the class `simple`. Nothing in a layout changes with it, and a setting keeps working while it is hidden.
  // (kept short on purpose: Simple is for trying the page out. A thing a layout has and Simple does not list can still
  // be clicked, switched and moved.)
  const SIMPLE_TOOLS = new Set(['select', 'wall', 'room', 'window', 'door', 'erase',
    'radiator', 'spaceheater', 'heatpump', 'windowac', 'ceilfan', 'fan', 'person', 'smoke', 'sensor']);
  // the colours and the chart readings Simple offers
  const SIMPLE_LAYERS = ['temp', 'speed', 'smoke'];
  const keepOf = (exact, starts) => (label) => exact.has(label) || starts.some((s) => label.startsWith(s));
  // the settings Simple shows, by their label: of a thing that is picked or about to be made, and under Conditions
  const KEEP_SEL = keepOf(new Set(['Switched on', 'Open', 'Mode', 'Run on a thermostat', 'Hold room at', 'Air speed', 'Airflow', 'Smoke', 'Built from', 'Glass']), ['Heat output', 'Cooling', 'Capacity']);
  const KEEP_ENV = keepOf(new Set(['Outdoor temperature', 'Rooms start at', 'Wind', 'Sun', 'Sun at noon']), []);
  // readings of a room or a thing that Simple leaves out
  const LIVE_ADV = new Set(['Humidity', 'Dew point', 'CO₂', 'Through the ceiling', 'Through the floor', 'To the storey above', 'To the storey below', 'Air leaks', 'Fresh air supplied', 'Air pulled out', 'Through the cracks',
    'Pressure', 'Air changes per hour', 'Supply per square foot', 'Supply per m²', 'Working against', 'Room it senses']);
  // Mark what a panel holds as basic or advanced. A line of explanation goes with the setting above it. rest: whether
  // a block that is not a setting (readings, buttons) is basic. more: what to say where something was left out.
  function tagLevel(body, keep, rest, more) {
    let prev = true, hid = 0;
    for (const n of Array.from(body.children)) {
      if (n.classList.contains('simple-only')) continue;
      const hint = n.matches('p.hintline');
      let basic = prev;
      if (!hint) {
        if (n.matches('.field, label.check')) { const lab = n.querySelector(n.matches('label.check') ? 'span' : 'label'); basic = keep(lab ? lab.textContent : ''); }
        else basic = rest && !n.matches('.layers, .sheet, .sheet-add');
        prev = basic;
        if (basic && n.matches('.live')) {
          for (const dt of n.querySelectorAll('dt')) {
            if (!LIVE_ADV.has(dt.textContent)) continue;
            dt.classList.add('adv'); if (dt.nextElementSibling) dt.nextElementSibling.classList.add('adv');
            prev = false; hid++;
          }
        }
        if (!basic) hid++;
      }
      n.classList.toggle('adv', !basic);
    }
    if (hid) {
      const p = el('p', 'hintline simple-only'), b = el('button', 'linkish', 'Advanced'); b.type = 'button';
      b.addEventListener('click', () => setLevel('advanced'));
      p.append(more + ' ', b, '.'); body.append(p);
    }
  }
  // The examples Simple lists: the ones that need only what Simple shows. The rest are listed in Advanced.
  const SIMPLE_EXAMPLES = new Set(['radiator', 'heatpump', 'sunnyday', 'kitchen', 'breeze', 'empty-plan']);
  function fillExamples() {
    const sel = $('examples'), simple = state.level === 'simple';
    sel.textContent = '';
    { const o = el('option', null, 'Examples…'); o.value = ''; sel.append(o); }
    for (const ex of S.EXAMPLES) { if (ex.hidden || (simple && !SIMPLE_EXAMPLES.has(ex.id))) continue; const o = el('option', null, ex.label); o.value = ex.id; sel.append(o); }
    if (simple) { const o = el('option', null, 'More examples are in Advanced'); o.value = ''; o.disabled = true; sel.append(o); }
    sel.value = '';
  }
  function setLevel(v) {
    state.level = v === 'simple' ? 'simple' : 'advanced';
    document.body.classList.toggle('simple', state.level === 'simple');
    setSeg($('levelSeg'), 'level', state.level);
    if (state.level === 'simple') {
      if (!SIMPLE_TOOLS.has(state.tool)) setTool('select');
      // what is shown must be something Simple has a button for
      if (!SIMPLE_LAYERS.includes(state.layer)) setLayer('temp');
      if (!SIMPLE_LAYERS.includes(state.chartQ)) setChartQ('temp');
    }
    fillExamples(); savePrefs(); refreshTop();
    if (!$('guide').hidden) showTopic(guide.topic);
  }
  function renderSel() { renderSel0(); tagLevel($('selBody'), KEEP_SEL, true, 'More settings for this are in'); }
  function renderToolOpts() { renderToolOpts0(); tagLevel($('toolOptsBody'), KEEP_SEL, true, 'More settings for this are in'); }
  function renderEnv() { renderEnv0(); tagLevel($('envBody'), KEEP_ENV, false, 'Air leaks, the roof, what is under the floor and much more are in'); }
  function renderSel0() {
    const body = $('selBody'), title = $('selTitle'), obj = getSelected(), sc = state.scene, sim = state.sim;
    body.textContent = ''; liveSel = null; selShown = selSignature();
    if (state.multi) {
      const items = picked();
      if (items.length < 2) { state.multi = null; state.sel = items[0] ? { type: items[0].type, id: items[0].obj.id } : null; renderSel(); return; }
      const n = (t) => items.filter((x) => x.type === t).length;
      const parts = [[n('wall'), 'wall', 'walls'], [n('opening'), 'window or door', 'windows and doors'], [n('device'), 'thing', 'things'], [n('duct'), 'duct', 'ducts']].filter((p) => p[0]).map((p) => p[0] + ' ' + (p[0] === 1 ? p[1] : p[2]));
      title.textContent = items.length + ' things picked';
      body.append(el('p', 'hintline', parts.join(', ') + '. Drag any of them to move them all, or use the arrow keys. Shift+click adds one or takes it out; Shift+drag draws a box around more (in 3D: Ctrl+click and Ctrl+drag).'));
      body.append(el('p', 'hintline', 'R turns them a quarter turn (Shift+R the other way). Ctrl+C copies, Ctrl+X cuts, Ctrl+V pastes (into another layout too), Ctrl+D makes a copy beside them, Delete removes them, Ctrl+Z takes any of it back.'));
      actionRow(body, [['Copy', () => copySelected(), '', 'Copy|Ctrl+C'], ['Cut', cutSelected, '', 'Cut|Ctrl+X'], ['Duplicate', duplicateSelected, '', 'Duplicate|Ctrl+D'], ['Delete', removeSelected, 'danger', 'Delete|Delete key']]);
      return;
    }
    if (!obj) {
      if (state.sel) state.sel = null;
      title.textContent = 'Selection';
      body.append(el('p', 'hintline', 'Click a thing to change it. Click inside a room for its square feet, cubic feet and airflow. Double-click a window or door to open or close it.'.replace('square feet, cubic feet', us() ? 'square feet, cubic feet' : 'floor area, volume')));
      return;
    }
    const type = state.sel.type, plan = sc.mode === 'plan';

    if (type === 'room') {
      const st = roomStats(obj.room), named = S.roomName(sc, sim, obj.room);
      title.textContent = named || 'Room';
      {
        // its name: on the picture, and in the loads report
        const id = 'f' + (++fieldSeq), row = el('div', 'field wide'), lab = el('label', null, 'Name'), inp = el('input');
        lab.htmlFor = id; inp.type = 'text'; inp.id = id; inp.maxLength = 24; inp.value = named; inp.placeholder = 'Kitchen, Office 2, …';
        inp.addEventListener('change', () => { S.nameRoom(sc, state.sim, obj.room, inp.value); commit(); });
        row.append(lab, inp); body.append(row);
      }
      if (plan) {
        // what it is used as, where that is not what the building is used as: its people, lights, plugs and ventilation air in the loads report
        const use = S.roomUse(sc, sim, obj.room), kind = use && Loads.USE[use.kind] ? use.kind : '';
        const row = selectField(body, { label: 'Used as', wide: true, value: kind, options: roomUseOptions(), onChange: (v) => { S.setRoomUse(sc, state.sim, obj.room, v ? { kind: v } : null); commit(); } });
        row.querySelector('select').dataset.k = 'roomuse'; row.title = 'For the loads report (the Loads button): the room\'s people, lights and plugs by its floor area, and its ventilation air.';
      }
      const mine0 = (plan && S.roomShell(sc, sim, obj.room)) || {};
      if (plan) {
        // its own ceiling and what is under its own floor, where they are not the building's (which are under Conditions)
        const mine = mine0, env = sc.env;
        const set = (change) => { S.setRoomShell(sc, state.sim, obj.room, Object.assign({}, S.roomShell(sc, state.sim, obj.room), change)); commit(); };
        const asCeil = env.ceiling === 'set' ? fmt.rvalue(S.ceilingRsi(env)) + ', typed' : env.ceiling === 'layers' ? fmt.rvalue(S.ceilingRsi(env)) + ', from its layers' : (S.CEILINGS[env.ceiling] || S.CEILINGS.r38).label, asFloor = S.floorText(env, fmt.rvalue);
        const c = selectField(body, { label: 'Ceiling insulation', wide: true, value: mine.ceiling || '', options: [['', 'As the building: ' + asCeil]].concat(Object.entries(S.CEILINGS).map(([k, m]) => [k, m.label])), onChange: (v) => {
          // (an R-value to type begins at the one the room had)
          const was = S.roomShells(sc, state.sim).ceil[obj.room], had = mine.ceiling || env.ceiling;
          if (v === 'set') set({ ceiling: 'set', ceilingR: was < Infinity ? was : S.CEILINGS.set.rsi, ceilingLayers: undefined });
          else if (v === 'layers') set({ ceiling: 'layers', ceilingR: undefined, ceilingLayers: had === 'layers' ? (mine.ceilingLayers || env.ceilingLayers) : S.ceilingLayersFor(had, was < Infinity ? was : 0) });
          else set({ ceiling: v || undefined, ceilingR: undefined, ceilingLayers: undefined });
        } });
        c.querySelector('select').dataset.k = 'roomceiling'; c.title = 'The ceiling over this room, where it is not the one the building has (under Conditions).';
        if (mine.ceiling === 'set') numField(body, { label: 'Its R-value', conv: CONV.rvalue(), value: mine.ceilingR, min: S.TYPED.ceilingR[0], max: S.TYPED.ceilingR[1], onChange: (v) => set({ ceilingR: v }) });
        if (mine.ceiling === 'layers') layersEditor(body, mine.ceilingLayers, false, (list) => set({ ceilingLayers: list }));
        if (S.isBasement(sc)) body.append(el('p', 'hintline', 'This room is in the basement: its floor lies on the ground, ' + fmt.len(S.basementOf(sc).zf) + ' under it, and loses heat to it (Basement, under Conditions).'));
        else if (S.storeyNow(sc) > 0) body.append(el('p', 'hintline', 'This storey stands on the one below: through its floor heat passes only to and from that storey, except where it sticks out over outdoor air.'));
        else {
          const f = selectField(body, { label: 'Under the floor', wide: true, value: mine.floor || '', options: [['', 'As the building: ' + asFloor]].concat(Object.entries(S.FLOORS).map(([k, m]) => [k, m.label])), onChange: (v) => set({ floor: v || undefined, floorR: undefined }) });
          f.querySelector('select').dataset.k = 'roomfloor'; f.title = 'What is under this room\'s floor, where it is not what the building stands on (under Conditions).';
          if (mine.floor && S.FLOORS[mine.floor].rsi != null) floorRField(body, mine, (r) => set({ floorR: r || undefined }));
        }
        // its own ceiling height: typing the building's height back makes it the building's again
        const hc = CONV.height(), hf = numField(body, { label: 'Ceiling height', conv: hc, value: mine.height || sc.depth, min: S.TYPED.height[0], max: S.TYPED.height[1], onChange: (v) => set({ height: typedOr(hc, v, sc.depth) || undefined }) });
        hf.querySelector('input').dataset.k = 'roomheight'; hf.title = 'How high this room\'s ceiling is, where it is not the height the building has (under Conditions): a shop floor with a high bay beside offices.';
        body.append(el('p', 'hintline', mine.height ? 'This room has a ceiling height of its own. The building\'s is ' + fmt.len(sc.depth) + ' (under Conditions): type that to go by it again.' : 'As the building (under Conditions). Type another height to give this room its own.'));
      }
      body.append(el('p', 'hintline', 'The air closed in by these walls. ' + (plan ? (mine0.height ? 'Volume uses this room\'s own ceiling height.' : 'Volume uses the ceiling height under Conditions.') : 'Seen from the side: floor area and volume use the room depth under Conditions.')));
      const dl = el('dl', 'readings');
      dl.append(el('dt', null, 'Floor area'), el('dd', null, fmt.area(st.area)), el('dt', null, 'Air volume'), el('dd', null, fmt.volume(st.volume)));
      body.append(dl);
      const set = liveBox(body, 'Right now', [['Air temperature', 't']].concat(state.sim3 ? [['At the floor', 'tf'], ['At the ceiling', 'tc']] : []).concat([['Humidity', 'rh'], ['Dew point', 'dp'], ['CO₂', 'c'], ['Heat from devices', 'h'], ['Through walls and glass', 's'], ['Through the ceiling', 'ce'], ['Through the floor', 'fl'], ['Air leaks', 'lkh'], ['Fresh air supplied', 'sup'], ['Air pulled out', 'exh'], ['Through the cracks', 'lk'], ['Pressure', 'prs'], ['Air changes per hour', 'ach'], [us() ? 'Supply per square foot' : 'Supply per m²', 'per']]));
      liveSel = () => {
        const g = getSelected(); if (!g) return;
        const r = roomStats(g.room); if (!r) return;
        set('t', fmt.temp(r.temp)); set('c', commas(r.co2) + ' ppm');
        if (r.tempFloor != null) { set('tf', fmt.temp(r.tempFloor)); set('tc', fmt.temp(r.tempCeil)); }
        set('rh', Math.round(100 * psy.rhOf(r.temp, r.hum)) + ' %'); set('dp', fmt.temp(psy.dewPoint(r.hum)));
        set('h', fmt.heat(r.heat));
        const ce = r.ceilingLoss || 0, wl = r.surface - ce;
        set('s', Math.abs(wl) < 1 ? 'none' : (wl < 0 ? 'losing ' : 'gaining ') + fmt.heat(Math.abs(wl)));
        // (through the ceiling and the floor: to the roof and the ground, and to the storeys above and below)
        const both = (out, other, where) => {
          const all = out + other;
          if (Math.abs(other) < 1) return Math.abs(all) < 1 ? 'none' : (all < 0 ? 'losing ' : 'gaining ') + fmt.heat(Math.abs(all));
          const part = fmt.heat(Math.abs(other)) + (other < 0 ? ' to ' : ' from ') + where;
          return Math.abs(out) < 1 ? (other < 0 ? 'losing ' : 'gaining ') + part : (all < 0 ? 'losing ' : 'gaining ') + fmt.heat(Math.abs(all)) + ' · ' + part;
        };
        set('ce', both(ce, r.storeyUp || 0, 'the storey above'));
        const fl = r.floorLoss || 0, lh = r.leakLoss || 0;
        set('fl', both(fl, r.storeyDown || 0, 'the storey below'));
        set('lkh', !(r.leakFlow > 2e-5) ? 'none' : fmt.flow(r.leakFlow) + ' of outdoor air · ' + (lh < 0 ? 'losing ' : 'gaining ') + fmt.heat(Math.abs(lh)));
        set('sup', fmt.flow(r.supply)); set('exh', fmt.flow(r.exhaust));
        // a sealed room that is given more air than is taken out (or the other way round) trades the rest through its walls
        const a3 = state.sim3, c3 = a3 && a3.rooms[g.room] && a3.rooms[g.room].length ? a3.rooms[g.room] : null;
        const lk = c3 ? a3.leak[c3[0]] * c3.length * a3.h ** 3 : state.sim.leak[state.sim.rooms[g.room][0]] * r.volume;
        // (the cracks: what its fans draw in or push out through the shell; lk is air a duct gave a shut airtight room, which has no real way out)
        const ck = r.crack || 0, pr = r.pressure || 0;
        set('lk', (Math.abs(ck) < 2e-4 ? 'none' : fmt.flow(Math.abs(ck)) + (ck < 0 ? ' pushed out by fans' : ' drawn in by fans')) + (Math.abs(lk) < 2e-4 ? '' : ' · ' + fmt.flow(Math.abs(lk)) + ' from ducts with no way back'));
        set('prs', Math.abs(pr) < 0.05 ? 'the same as outdoors' : fmt.press(Math.abs(pr)) + (pr > 0 ? ' above outdoors' : ' below outdoors'));
        set('ach', r.supply > 0 ? r.ach.toFixed(1) : '0 (no supply vent)');
        set('per', us() ? (r.supply * 2118.88 / (r.area * 10.7639)).toFixed(2) + ' CFM' : (r.supply * 1000 / r.area).toFixed(1) + ' L/s');
      };
      liveSel();
      body.append(el('p', 'hintline', 'Air changes per hour is the supplied air in an hour divided by the room volume. Air coming through open windows is not counted here; select the window to see it.'));
      return;
    }

    if (type === 'roof') {
      const R = roofOf();
      title.textContent = R && R.attic ? 'Roof and attic' : 'Roof';
      body.append(el('p', 'hintline', R && R.attic ? 'The roof over the building, with the attic between it and the ceiling. Heat from the rooms rises through the ceiling into the attic; the vents flush it out. Snow melts where the roof is warm and freezes again over the cold eaves.' : 'A flat roof sits straight on the ceiling and its insulation: there is no attic.'));
      roofFields(body);
      const rows = [];
      if (R && R.attic) rows.push(['Attic air', 'ta'], ['Up through the ceiling', 'qc'], ['From ducts in the attic', 'qd'], ['Out through the vents', 'qv'], ['Vent air', 'fl']);
      else rows.push(['Up through the ceiling', 'qc']);
      rows.push(['Roof deck', 'td'], ['Sun on the roof', 'sun'], ['Snow', 'sn'], ['Ice', 'ic'], ['Ice on the eaves', 'ei'], ['Meltwater', 'mw'], ['Melted so far', 'ms'], ['Run off the edge', 'ro']);
      const set = liveBox(body, 'Right now', rows);
      liveSel = () => {
        const Q = roofOf(); if (!Q) return;
        const t = Q.totals();
        if (Q.attic && Q.zones.length) {
          let vol = 0, q = 0, tw = 0, qd = 0, qv = 0, a = 0;
          for (let z = 0; z < Q.zones.length; z++) { const Z = Q.zones[z]; vol += Z.volume; q += Z.flow; tw += Q.zoneT[z] * Z.area; a += Z.area; qd += Z.ductW; qv += Z.ventW; }
          set('ta', fmt.temp(tw / a) + (Q.zones.length > 1 ? ' (average of ' + Q.zones.length + ')' : ''));
          set('qd', Math.abs(qd) < 1 ? 'none' : fmt.heat(Math.abs(qd)) + (qd < 0 ? ' taken up' : ''));
          set('qv', Math.abs(qv) < 1 ? 'none' : fmt.heat(Math.abs(qv)) + (qv > 0 ? ' brought in' : ''));
          set('fl', fmt.flow(q) + ' · ' + (vol > 0 ? (q * 3600 / vol).toFixed(1) : '0') + ' changes/h');
        }
        set('qc', Math.abs(t.ceilW) < 1 ? 'none' : fmt.heat(Math.abs(t.ceilW)) + (t.ceilW < 0 ? ' coming down' : ''));
        set('td', t.cells ? fmt.temp(t.deckMin) + ' to ' + fmt.temp(t.deckMax) : '–');
        set('sun', t.sunW > 1 ? fmt.heat(t.sunW) + ' absorbed' : 'none');
        set('sn', t.snowDepth > 0.0005 ? fmt.depth(t.snowDepth) + ' deep · ' + fmt.mass(t.snow) : 'none');
        set('ic', t.maxIce > 0.0002 ? 'up to ' + fmt.depth(t.maxIce) + ' thick · ' + fmt.mass(t.ice) : 'none');
        set('ei', t.eaveIce > 0.005 ? fmt.mass(t.eaveIce) : 'none');
        set('mw', t.water > 0.005 ? fmt.mass(t.water) + ' on the roof' + (t.pooled > 0.001 ? ', pooled ' + fmt.depth(t.pooled) + ' deep' : '') : 'none');
        set('ms', t.melted > 0.005 ? fmt.mass(t.melted) : 'none'); set('ro', t.runoff > 0.005 ? fmt.mass(t.runoff) : 'none');
      };
      liveSel();
      if (R && R.attic) {
        const dl = el('dl', 'readings');
        let a = 0, v = 0, hgt = 0, va = 0; for (const Z of R.zones) { a += Z.area; v += Z.volume; hgt = Math.max(hgt, Z.height); va += Z.ventArea; }
        dl.append(el('dt', null, 'Attic floor'), el('dd', null, fmt.area(a)), el('dt', null, 'Attic volume'), el('dd', null, fmt.volume(v)), el('dt', null, 'Ridge above the ceiling'), el('dd', null, fmt.len(hgt)), el('dt', null, 'Vent opening'), el('dd', null, us() ? (va * 1550).toFixed(0) + ' sq in' : (va * 1e4).toFixed(0) + ' cm²'));
        body.append(dl);
        body.append(el('p', 'hintline', 'To read the attic on the chart, put a sensor in the Side view and drag it up above the ceiling. A duct can be set to run through the attic: select it and change "Runs through".'));
      }
      return;
    }

    if (type === 'wall') {
      title.textContent = 'Wall';
      const m = S.MATERIALS[obj.mat] || S.MATERIALS.insulated;
      const lay = obj.layers || null;
      selectField(body, { label: 'Built from', wide: true, value: lay ? '*layers' : obj.mat, options: materialOptions().concat([['*layers', 'Layers I choose']]), onChange: (v) => {
        // (what it is built from brings its own R-value; layers begin at what a wall of its material is usually built up from, and say how it looks)
        if (v === '*layers') { obj.layers = S.layersFor(obj.mat, obj.t); delete obj.r; obj.mat = S.layersLook(obj.layers); }
        else { obj.mat = v; delete obj.r; delete obj.layers; }
        commit(); renderSel();
      } }).querySelector('select').dataset.k = 'wallbuilt';
      selectField(body, { label: 'Thickness', value: obj.t, options: S.wallThicknesses(sc).map((t) => [t, fmt.thick(t)]), onChange: (v) => { obj.t = parseFloat(v); commit(); } });
      const drawn = 2 * S.rasterHalf(obj.t, sc.dx), usual = S.wallRsi(obj.mat, obj.t), kr = CONV.rvalue();
      if (lay) {
        layersEditor(body, lay, true, (list) => { obj.layers = list; obj.mat = S.layersLook(list); commit(); renderSel(); });
        const out = outsideWalls(), others = sc.walls.filter((w) => w !== obj && out.has(w.id) && JSON.stringify(w.layers || null) !== JSON.stringify(lay));
        if (out.has(obj.id) && others.length) actionRow(body, [['Use for all outside walls', () => {
          for (const w of others) { w.layers = lay.map((l) => Object.assign({}, l)); delete w.r; w.mat = obj.mat; }
          commit(); renderSel(); toast((others.length === 1 ? 'One more wall now has' : others.length + ' more walls now have') + ' these layers. Undo takes it back.', 4500);
        }, '', 'Use for all outside walls|Gives these layers to the other walls that have a room on one side and outdoors on the other']]);
      } else numField(body, { label: 'R-value', conv: kr, value: S.wallR(obj), min: S.TYPED.r[0], max: S.TYPED.r[1], onChange: (v) => { const r = typedOr(kr, v, usual); if (r) obj.r = r; else delete obj.r; commit(); renderSel(); } });
      lenField(body, 'Length', S.wallLen(obj), (v) => {
        const got = v > 0 ? S.setWallLength(sc, obj, v) : 0;
        if (!got) { toast('That length is too short, or it would push part of the building off the field.', 5000); renderSel(); return; }
        commit(); renderSel();
        if (Math.abs(got - v) > 0.004) toast('Walls sit on the ' + fmt.thick(S.editStep(sc)) + ' grid: it is ' + fmt.len(got) + ' long.', 4500);
      });
      body.append(el('p', 'hintline', 'Type a length to change it: the left or upper end stays, and what is joined to the other end moves with it.'));
      body.append(el('p', 'hintline', 'Stops air. ' + (lay ? 'Built up from the layers above: its R-value is theirs whatever thickness is drawn, and it stores the heat they hold. Pick something else under "Built from" to go back to a wall from the list.' : obj.r > 0 ? 'Its R-value is typed: it stays that whatever thickness is drawn. Built this way a wall is usually ' + fmt.rvalue(usual) + ': type that to go back to it.'
        : (m.rsi != null ? 'A built-up wall: its R-value is for the whole wall, framing and all, and does not change with the thickness drawn.' : 'A solid material: the thicker it is, the better it insulates and the more heat it stores.') + ' Another R-value can be typed over it, from the drawings or for a wall with more insulation.')
        + (drawn > obj.t + 1e-6 ? ' Drawn ' + fmt.thick(drawn) + ' thick on this grid; its insulation value is kept.' : '')));
      if (S.isBasement(sc) && outsideWalls().has(obj.id)) {
        // a basement's outside wall: how far this one stands out of the ground, or all of it (a walk-out side)
        const B = S.basementOf(sc), walk = S.isWalkout(B, obj);
        body.append(el('div', 'live-title', 'In the ground'));
        checkField(body, 'A walk-out side (this wall is all above the ground)', walk, (v) => { if (v) obj.out = S.BASEMENT.all; else delete obj.out; commit(); renderSel(); renderEnv(); }).querySelector('input').dataset.k = 'wallwalkout';
        if (!walk) {
          const f = lenField(body, 'Stands out of the ground', obj.out > 0 ? S.wallOut(B, obj) : 0, (v) => {
            if (v > 0) obj.out = v >= B.depth - 1e-6 ? S.BASEMENT.all : Math.round(v * 1e4) / 1e4; else delete obj.out;
            commit(); renderSel(); renderEnv();
          }, 'as the basement: ' + fmt.len(B.out));
          f.querySelector('input').dataset.k = 'wallout'; f.title = 'How far the top of this wall is above the ground. Empty: what the basement has (Conditions). Where the ground slopes along the wall, its average.';
        }
        body.append(el('p', 'hintline', walk ? 'The ground on this side is level with the basement\'s floor: the whole wall loses heat to the outdoor air, a window or a door in it is a full-size one, and the floor beside it loses heat like the edge of a slab on the ground.'
          : obj.out > 0 ? 'This wall stands ' + fmt.len(S.wallOut(B, obj)) + ' out of the ground and reaches ' + fmt.len(S.wallZf(B, obj)) + ' into it; the others go by the basement\'s own figure. Empty the box to go back to that.'
            : 'It stands ' + fmt.len(B.out) + ' out of the ground, as the basement does. Type another height for this wall alone (where the ground slopes along it, the average), or tick the box where the ground is level with the floor.'));
      }
      actionRow(body, [['Duplicate', duplicateSelected, '', 'Duplicate|Ctrl+D'], ['Delete', removeSelected, 'danger', 'Delete|Delete key']]);
      return;
    }

    if (type === 'opening') {
      title.textContent = S.openingLabel(obj);
      body.append(el('p', 'hintline', (obj.dock ? 'A dock door: a door that rolls up overhead. Shut, it loses heat faster than the wall. Open, a lot of air passes: an air curtain over it stops part of that.' : obj.kind === 'gap' ? 'A doorway, archway or pass-through with no door in it: air always flows through. Set its bottom above the floor for a pass-through or a serving hatch.' : obj.kind === 'vent' ? 'A louvred vent, such as one under the eaves or at the ridge of an attic. Shut, it stops air but hardly insulates. Open, air flows through.' : 'Closed, it stops air but lets heat through faster than the wall. Open, air flows through.') + (plan ? ' With flat air it counts for the whole height of the wall; the Side view, 3D and 3D air use the heights below.' : '')));
      if (obj.kind !== 'gap') checkField(body, 'Open', obj.open, (v) => { obj.open = v; commit(); });
      if (obj.kind === 'door') {
        // a door by its kind: the ones on hinges or sliding, and the ones that roll up overhead (dock doors)
        const dk = S.doorOf(obj), cur = Object.keys(S.DOORS).find((k) => S.DOORS[k] === dk);
        selectField(body, { label: 'Kind of door', wide: true, value: cur, options: Object.entries(S.DOORS).map(([k, d]) => [k, (d.over ? 'Dock door, rolling up: ' : 'Door: ') + d.label.charAt(0).toLowerCase() + d.label.slice(1)]), onChange: (v) => {
          const d = S.DOORS[v];
          if (d.over) obj.dock = true; else delete obj.dock;
          if (S.doorOf({ dock: obj.dock }) === d) delete obj.door; else obj.door = v;      // (the usual kind is not written down)
          commit(); renderSel();
        } }).querySelector('select').dataset.k = 'doorkind';
        body.append(el('p', 'hintline', 'Shut, its U-factor is about ' + fmt.uvalue(S.labelU(dk.c)).replace(/^U-/, '') + (dk.sun ? ', and it lets the sun in as a window does: about ' + Math.round(dk.sun * 100) + '% of the sun on it ends up indoors.' : '.')));
      }
      if ((obj.kind === 'door' || obj.kind === 'gap') && S.openShare(sc, obj) < 1) body.append(el('p', 'hintline', 'An air curtain hangs over it: while it stands open it passes ' + Math.round(100 * S.openShare(sc, obj)) + '% of the air it would.'));
      numField(body, {
        label: 'Width', conv: smallConv(sc.dx), value: obj.w, min: 3 * sc.dx, max: 20,
        onChange: (v) => {
          const w = S.wallById(sc, obj.wall); if (!w) return;
          const want = Math.round(v / sc.dx) * sc.dx;
          const g = app.editor.openingAt(w, obj.pos, want, null, obj.id);
          if (g.valid && Math.abs(g.w - want) < 1e-6) { obj.w = g.w; obj.pos = g.pos; commit(); }
          else { toast('That width does not fit there.'); renderSel(); }
        },
      });
      if (plan) {
        const oh = openHigh(obj), sp = S.openingSpan(obj, oh), hc = smallConv(0.0508);
        numField(body, { label: 'Bottom above the floor', conv: hc, value: sp[0], min: 0, max: oh - 0.1, onChange: (v) => { const cur = S.openingSpan(obj, oh); obj.z0 = Math.min(v, cur[1] - 0.1); obj.z1 = cur[1]; commit(); renderSel(); } });
        numField(body, { label: 'Top above the floor', conv: hc, value: sp[1], min: 0.1, max: oh, onChange: (v) => { const cur = S.openingSpan(obj, oh); obj.z0 = cur[0]; obj.z1 = Math.max(v, cur[0] + 0.1); commit(); renderSel(); } });
      }
      if (obj.kind === 'window') {
        selectField(body, { label: 'Glass', wide: true, value: obj.glazing, options: Object.entries(S.GLAZING).map(([k, g]) => [k, g.label]), onChange: (v) => { obj.glazing = v; delete obj.u; delete obj.shgc; commit(); renderSel(); } });      // (a kind of glass brings its own figures)
        labelFields(body, obj.glazing, obj.u, obj.shgc, (u, g) => { if (u) obj.u = u; else delete obj.u; if (g) obj.shgc = g; else delete obj.shgc; commit(); renderSel(); });
      }
      if (obj.open) {
        const air = openingAir(obj);
        if (air) {
          const set = liveBox(body, 'Air through it right now', [[air.a[0], 'a'], [air.b[0], 'b']]);
          liveSel = () => { const g = getSelected(); const x = g && g.open ? openingAir(g) : null; if (x) { set('a', fmt.flow(x.a[1])); set('b', fmt.flow(x.b[1])); } };
          liveSel();
        }
      }
      actionRow(body, [['Duplicate', duplicateSelected, '', 'Duplicate|Ctrl+D: another one beside it on the same wall'], ['Delete', removeSelected, 'danger', 'Delete|Delete key']]);
      return;
    }

    if (type === 'duct') {
      const D = S.Ducts, e0 = ductMain(obj), bad = ductEdges(obj).find((x) => x.bad && x.bad !== 'same');
      title.textContent = !e0 ? 'Duct' : e0.tree.side === 'S' ? 'Supply duct' : 'Return duct';
      body.append(el('p', 'hintline', bad ? (bad.bad === 'loop' ? 'This run closes a ring of ducts, which the program cannot work out. It is left out: remove it, or one other run of the ring.' : bad.bad === 'short' ? 'This run joins the supply side of the air handler straight to its return side. It is left out.' : 'This run joins two air handlers. It is left out.')
        : !e0 ? 'Not joined to an air handler yet. Drag one of its ends onto the front of an air handler (supply side), its back (return side), or a duct that is already joined.'
          : e0.tree.side === 'S' ? 'Carries air from the air handler to the rooms.' + (plan ? ' It runs above the ceiling, so it is drawn over the rooms.' : '') : 'Carries room air back to the air handler.' + (plan ? ' It runs above the ceiling, so it is drawn over the rooms.' : '')));
      selectField(body, { label: 'Size (round)', wide: true, value: obj.size || 0, options: [[0, 'Sized for its air' + (e0 && e0.auto ? ' (' + fmt.duct(e0.D) + ')' : '')]].concat(D.SIZES.map((x) => [x, fmt.duct(x)])), onChange: (v) => { obj.size = parseFloat(v) || 0; commit(); } });
      selectField(body, { label: 'Made of', value: obj.kind, options: Object.entries(D.DUCT_KINDS).map(([k, m]) => [k, m.label]), onChange: (v) => { obj.kind = v; commit(); } });
      selectField(body, { label: 'Insulation', value: obj.ins, options: Object.entries(D.INSULATION).map(([k, m]) => [k, m.label]), onChange: (v) => { obj.ins = v; commit(); } });
      selectField(body, { label: 'Runs through', wide: true, value: obj.where, options: ductWhere(obj.where), onChange: (v) => { obj.where = v; commit(); } });
      numField(body, { label: 'Damper open', conv: CONV.pct(), value: obj.damper == null ? 100 : obj.damper, min: 0, max: 100, slider: true, sliderStep: 5, onChange: (v, final) => { obj.damper = Math.round(v); if (final) commit(); else markDirty(); } });
      const dl = el('dl', 'readings');
      dl.append(el('dt', null, 'Length'), el('dd', null, fmt.len(S.ductLen(obj))));
      body.append(dl);
      if (e0) {
        const set = liveBox(body, 'Right now', [['Air flow', 'q'], ['Air speed', 'v'], ['Pressure drop', 'dp'], ['Friction', 'fr'], ['Air inside', 't'], ['Around it', 'ta'], ['Heat lost', 'h']]);
        liveSel = () => {
          const g = getSelected(), e = g && ductMain(g); if (!e) return;
          set('q', fmt.flow(e.Q) + (e.shut ? ' (damper shut)' : ''));
          set('v', fmt.speed(e.v || 0) + (e.v > 4.6 ? ' · fast enough to hear' : ''));
          set('dp', fmt.press(e.dp || 0)); set('fr', fmt.frict(e.rate || 0));
          const r = e.rt;
          set('t', r && r.tin === r.tin ? fmt.temp(r.tin) + ' → ' + fmt.temp(r.tout) : '–');
          set('ta', r && r.ta === r.ta && r.tin === r.tin ? fmt.temp(r.ta) + (g.where === 'out' ? ' (outdoors)' : g.where === 'attic' ? (r.attic >= 0 ? ' (attic)' : ' (outdoors: no attic over it)') : '') : '–');
          set('h', !r || Math.abs(r.heatW) < 0.5 ? 'none' : fmt.heat(Math.abs(r.heatW)) + (r.heatW > 0 ? (g.where === 'out' ? ' (gone)' : g.where === 'attic' ? (r.attic >= 0 ? ' (to the attic)' : ' (gone)') : ' (to the room)') : ' picked up'));
        };
        liveSel();
        body.append(el('p', 'hintline', 'Sized for its air means the smallest standard size that carries its share of the air handler\'s rated air at ' + fmt.frict(D.DESIGN_RATE) + ', the usual design rule. A bend or a branch at its start, and a damper, add to the pressure it loses.'));
      }
      actionRow(body, [['Delete', removeSelected, 'danger', 'Delete|Delete key']]);
      return;
    }

    // devices
    const def = S.defOf(obj);          // (under its own name: a named thing may show other settings than its plain kind)
    if (obj.kind === 'register') {
      const t0 = registerTerm(obj), supply = t0 && t0.tree.side === 'S';
      title.textContent = registerName(obj);
      body.append(el('p', 'hintline', !t0 ? 'The end of a duct, but no duct reaches it yet. Pick Duct and draw a run from an air handler to it: from the front of the unit it becomes a supply register, from the back a return grille.'
        : supply ? 'Blows air from the air handler into the room, the way its arrow points.' : 'Draws room air back to the air handler.'));
      checkField(body, 'Open', obj.on, (v) => { obj.on = v; commit(); });
      if (t0) {
        const set = liveBox(body, 'Right now', supply ? [['Air flow', 'q'], ['Air coming out', 't'], ['Room air here', 'r'], ['Heat it brings', 'h']] : [['Air flow', 'q'], ['Air going in', 't']]);
        liveSel = () => {
          const g = getSelected(), t = g && registerTerm(g); if (!t) return;
          const sim2 = state.sim, r = t.rt;
          set('q', fmt.flow(t.Q) + (g.on ? '' : ' (shut)'));
          set('t', r && r.temp === r.temp ? fmt.temp(r.temp) : '–');
          if (r && r.temp === r.temp && t.tree.side === 'S') {
            // against the air of the room it is in
            const room = sim2.roomOf[r.cells[0]], cells = room >= 0 ? sim2.rooms[room] : r.cells;
            let s = 0; for (let k = 0; k < cells.length; k++) s += sim2.T[cells[k]];
            const tr = s / cells.length, w = 1206 * t.Q * (r.temp - tr);
            set('r', fmt.temp(tr)); set('h', Math.abs(w) < 1 ? 'none' : fmt.heat(Math.abs(w)) + (w > 0 ? ' of heating' : ' of cooling'));
          } else { set('r', '–'); set('h', '–'); }
        };
        liveSel();
      }
      if (sc.mode === 'plan' && !S.ductEndsOn(sc, obj).length) actionRow(body, [['Run a duct from it', () => startDuct(obj, 'T'), 'primary', 'Run a duct from it|Starts a duct here. Click your way to the front of an air handler (supply) or its back (return).']]);
      actionRow(body, [['⟲ Turn left', () => rotateSelected(-1), '', 'Turn left|Shift+R'], ['⟳ Turn right', () => rotateSelected(1), '', 'Turn right|R, or drag the round handle on the picture']]);
      numField(body, { label: 'Points toward', unit: '°', step: 15, digits: 0, value: obj.angle, min: -360, max: 360, onChange: (v) => { obj.angle = ((v % 360) + 360) % 360; commit(); } });
      numField(body, { label: 'Depth (front to back)', conv: smallConv(2 * sc.dx), value: obj.w, min: 2 * sc.dx, max: 6, onChange: (v) => { obj.w = evenCells(v); commit(); renderSel(); } });
      numField(body, { label: 'Width (side to side)', conv: smallConv(2 * sc.dx), value: obj.h, min: 2 * sc.dx, max: 6, onChange: (v) => { obj.h = evenCells(v); commit(); renderSel(); } });
      if (plan) {
        selectField(body, { label: 'Set in', wide: true, value: obj.z != null && obj.z < 0.3 ? 'floor' : 'ceiling', options: [['ceiling', 'The ceiling'], ['floor', 'The floor']], onChange: (v) => { if (v === 'floor') obj.z = 0; else delete obj.z; commit(); renderSel(); } });
      }
      actionRow(body, [['Duplicate', duplicateSelected, '', 'Duplicate|Ctrl+D'], ['Delete', removeSelected, 'danger', 'Delete|Delete key']]);
      return;
    }
    title.textContent = S.defOf(obj).label;
    body.append(el('p', 'hintline', S.defOf(obj).what));
    // how high it sits (floor-plan layouts): shown by the Side view and 3D, and used by 3D air
    const heightField = () => {
      if (!plan) return;
      const sp = S.deviceSpan(obj, S.heightAt(sc, sim, obj.x, obj.y)), tall = sp[1] - sp[0], centre = obj.kind === 'sensor';
      const top = S.deviceTop(sc, sim, obj, obj.x, obj.y);
      numField(body, { label: centre ? 'Height above the floor' : 'Bottom above the floor', conv: smallConv(0.0508), value: centre ? (sp[0] + sp[1]) / 2 : sp[0], min: 0, max: top, onChange: (v) => { obj.z = Math.max(0, Math.min(top - tall, centre ? v - tall / 2 : v)); commit(); renderSel(); } });
      if (S.inAttic(sc, obj, state.sim)) body.append(el('p', 'hintline', sim.planRoof && sim.planRoof.airy ? 'Above the ceiling: it reads the attic air where it sits.' : 'Above the ceiling: it reads the attic air (temperature only).'));
    };
    if (obj.kind === 'sensor') {
      textField(body, 'Name', obj.name, (v) => { if (v) { obj.name = v; commit(); } else renderSel(); });
      heightField();
      selectField(body, { label: 'Its temperature is', wide: true, value: obj.reads === 'room' ? 'room' : 'air', options: Object.keys(S.SENSOR_READS).map((k) => [k, S.SENSOR_READS[k]]),
        onChange: (v) => { if (v === 'room') obj.reads = 'room'; else delete obj.reads; rec.slow.delete(obj.id); commit(); } });
      if (obj.reads === 'room') body.append(el('p', 'hintline', 'What a real sensor on a wall or a shelf shows: half the air around it and half the room\'s surfaces, about five minutes behind. Use it to set the model against recordings from real sensors; the air itself moves faster and further.'));
      const set = liveBox(body, 'Reading right now', [['Temperature', 'temp'], ['Air speed', 'speed'], ['Humidity', 'rh'], ['Dew point', 'dew'], ['CO₂', 'co2'], ['Smoke', 'smoke']]);
      liveSel = () => {
        const g = getSelected(); if (!g) return;
        for (const q of QS) set(q, fmt.q(q, sensorRead(g, q)));
        const c = state.sim.cellAt(g.x, g.y);
        set('dew', c >= 0 && !state.sim.solid[c] && !S.inAttic(state.scene, g, state.sim) ? fmt.temp(psy.dewPoint(state.sim.hum[c])) : '–');
      };
      liveSel();
      actionRow(body, [['Show chart', () => setDock(true)], ['Duplicate', duplicateSelected, '', 'Duplicate|Ctrl+D'], ['Delete', removeSelected, 'danger', 'Delete|Delete key']]);
      return;
    }
    if (obj.kind === 'riser') {
      // a duct through this storey's floor, down to the storey below
      const n = S.storeyCount(sc), now = S.storeyNow(sc), D = S.Ducts;
      const riserOf = (id) => { const net = ductNet(), x = net ? net.byDev.get(id) : null; return x && x.riser ? x : null; };
      if (n < 2) body.append(el('p', 'hintline warn', 'This building has one storey, so there is no storey for the duct to go down to. Add a storey with + Storey at the top.'));
      else if (now === 0) body.append(el('p', 'hintline warn', 'This is the lowest storey: there is nothing under its floor. A riser goes on the storey the duct comes up into.'));
      else body.append(el('p', 'hintline', 'A duct through the floor, down to ' + S.storeyName(sc, now - 1) + ' below. A duct that ends on it here and a duct that ends at the same spot on the storey below are one duct, so an air handler on either storey serves the registers on both. On the storey below it shows as a dashed ring.'));
      checkField(body, 'Open', obj.on, (v) => { obj.on = v; commit(); });
      const r0 = riserOf(obj.id), e0 = r0 && r0.edge && r0.edge.tree ? r0.edge : null;
      selectField(body, { label: 'Size (round)', wide: true, value: obj.size || 0, options: [[0, 'Sized for its air' + (e0 && e0.auto ? ' (' + fmt.duct(e0.D) + ')' : '')]].concat(D.SIZES.map((x) => [x, fmt.duct(x)])), onChange: (v) => { obj.size = parseFloat(v) || 0; commit(); } });
      selectField(body, { label: 'Insulation', value: obj.ins || 'r6', options: Object.entries(D.INSULATION).map(([k, m]) => [k, m.label]), onChange: (v) => { obj.ins = v; commit(); } });
      if (n > 1 && now > 0) {
        const set = liveBox(body, 'Right now', [['It carries', 'j'], ['Air through it', 'q'], ['Speed', 'v']]);
        liveSel = () => {
          const g = getSelected(); if (!g) return;
          const r = riserOf(g.id), e = r && r.edge, t = e && e.tree;
          set('j', g.on === false ? 'nothing: it is blocked' : !r ? '–' : !r.up && !r.lo ? 'nothing: no duct ends on it yet' : !r.lo ? 'nothing: no duct ends under it yet' : !r.up ? 'nothing: no duct ends on it on this storey yet' : !t ? 'nothing: its ducts reach no air handler'
            : (t.side === 'S' ? 'supply air' : 'return air') + ' of the air handler ' + (t.sys.home ? 'on this storey' : 'on ' + S.storeyName(state.scene, t.sys.st)));
          const up = t ? (t.side === 'S') === (e.down.st === e.st) : false;
          set('q', !t ? '–' : !(e.Q > 1e-6) ? 'none' : fmt.flow(e.Q) + (up ? ' going up' : ' coming down'));
          set('v', t && e.Q > 1e-6 ? fmt.speed(e.v) + ' in ' + fmt.duct(e.D) + ' duct' : '–');
        };
        liveSel();
      }
      for (const wmsg of (ductNet() || { warnings: [] }).warnings) if (/riser/i.test(wmsg)) body.append(el('p', 'hintline warn', wmsg));
      actionRow(body, [['Duplicate', duplicateSelected, '', 'Duplicate|Ctrl+D'], ['Delete', removeSelected, 'danger', 'Delete|Delete key']]);
      return;
    }
    if (obj.kind === 'well') {
      // stairs or an open well: a hole in this storey's floor, down to the storey below
      const n = S.storeyCount(sc), now = S.storeyNow(sc);
      if (n < 2) body.append(el('p', 'hintline warn', 'This building has one storey, so there is nothing for it to open into. Add a storey with + Storey at the top.'));
      else if (now === 0) body.append(el('p', 'hintline warn', 'This is the lowest storey: there is nothing under its floor. Stairs go on the storey they come up into.'));
      else body.append(el('p', 'hintline', 'It joins this storey to ' + S.storeyName(sc, now - 1) + ' below. Air passes through it: storeys joined this way stand as one tall column of air, and the cold outside draws air in low down and lets it out high up.'));
      checkField(body, 'Open', obj.on, (v) => { obj.on = v; commit(); });
      if (n > 1 && now > 0) {
        const set = liveBox(body, 'Right now', [['Air through it', 'q'], ['Trading places', 'x'], ['Under it', 'r']]);
        liveSel = () => {
          const g = getSelected(); if (!g) return;
          const J = state.sim.joined, W = J && J.wells.find((e) => e.id === g.id && e.storey === S.storeyNow(state.scene));
          const under = (state.sim.wells || []).some((e) => e.id === g.id);
          set('r', g.on === false ? 'shut' : !under ? 'no room of this storey here' : W ? 'a room of the storey below' : state.playing ? 'no room under it' : '–');
          set('q', !W || Math.abs(W.through) < 2e-5 ? (W ? 'none' : '–') : fmt.flow(Math.abs(W.through)) + (W.through > 0 ? ' coming up' : ' going down'));
          set('x', !W ? '–' : W.trade > 2e-5 ? fmt.flow(W.trade) + ' each way' : 'none');
        };
        liveSel();
        body.append(el('p', 'hintline', 'Trading places: where the air above the stairs is colder than the air below, the two change places through the opening, as much up as down.'));
      }
      actionRow(body, [['⟲ Turn left', () => rotateSelected(-1), '', 'Turn left|Shift+R'], ['⟳ Turn right', () => rotateSelected(1), '', 'Turn right|R, or drag the round handle on the picture']]);
      numField(body, { label: 'Depth (front to back)', conv: smallConv(2 * sc.dx), value: obj.w, min: 2 * sc.dx, max: 12, onChange: (v) => { obj.w = evenCells(v); commit(); renderSel(); } });
      numField(body, { label: 'Width (side to side)', conv: smallConv(2 * sc.dx), value: obj.h, min: 2 * sc.dx, max: 12, onChange: (v) => { obj.h = evenCells(v); commit(); renderSel(); } });
      actionRow(body, [['Duplicate', duplicateSelected, '', 'Duplicate|Ctrl+D'], ['Delete', removeSelected, 'danger', 'Delete|Delete key']]);
      return;
    }
    checkField(body, 'Switched on', obj.on, (v) => { obj.on = v; commit(); });
    deviceFields(body, obj, def);
    choiceFields(body, obj, def);
    if (obj.kind === 'heatpump' || obj.kind === 'ahu') heatPumpFields(body, obj);
    const sys0 = unitSys(obj);
    if (sys0) {
      // an air handler with ducts on it
      const f = DEVICE_FIELDS.fan;
      numField(body, { label: f.label, conv: f.conv(), value: f.get(obj), min: f.min, max: f.max, slider: true, sliderStep: f.sliderStep, onChange: (v, final) => { f.set(obj, v); if (final) commit(); else markDirty(); } });
      selectField(body, { label: 'Filter', wide: true, value: obj.filter || 'm8', options: Object.entries(S.Ducts.FILTERS).map(([k, m]) => [k, m.label]), onChange: (v) => { obj.filter = v; commit(); } });
      selectField(body, { label: 'Thermostat reads', wide: true, value: obj.sense == null ? -1 : obj.sense, options: [[-1, 'The air coming back (return)']].concat(sensors().map((s) => [s.slot, 'Sensor ' + s.name])), onChange: (v) => { obj.sense = parseInt(v, 10); commit(); } });
      if (sys0.boxes && sys0.boxes.length) {
        const tc = CONV.temp();
        numField(body, { label: 'Holds its supply air at', conv: tc, value: obj.sat == null ? S.SAT_USUAL : obj.sat, min: 7, max: 20, slider: true, sliderStep: 0.5, onChange: (v, final) => { obj.sat = v; if (final) commit(); else markDirty(); } });
        body.append(el('p', 'hintline', 'It has VAV boxes on its ducts, so it works the way such a system does: its coil holds the supply air at this temperature (its own room setting is not used), each box takes what its rooms need, and the blower slows until the box that needs the most pressure has just enough.'));
      }
      body.append(el('p', 'hintline', 'Rated airflow is what the blower moves against ' + fmt.press(125) + ' of duct pressure. Short, wide ducts let it move more; long, narrow ones, shut dampers or a clogged filter, less.'));
      body.append(el('p', 'hintline', '"Duct heat to rooms" is heat that leaves the ducts on the way and still ends up indoors; "Duct heat lost" leaves ducts marked as outside the heated space. "No way back" is supply air sent to a room whose door is shut and has no vent: it is pushed out through the walls.'));
      for (const wmsg of (ductNet() || { warnings: [] }).warnings) body.append(el('p', 'hintline warn', wmsg));
    } else if (obj.kind === 'ahu') body.append(el('p', 'hintline', 'To serve several rooms, pick Duct (J) and click the front of this unit to start a supply run, or its back for a return.'));
    if (def.through) body.append(el('p', 'hintline', S.throughOpenings(sc).some((o) => o.id === -obj.id) ? 'It has its own hole through the wall it sits in, and moves this much air through it.' + (obj.as === 'wallfan' ? ' The air comes back by an open door or a vent.' : '') : 'It is not in a wall, so it just stirs the air where it stands. Drag it onto a wall.'));
    else if (def.fields.includes('thru') && !sys0) body.append(el('p', 'hintline', 'Its outlet is drawn as a slot the full ' + (plan ? 'height' : 'depth') + ' of the room that pushes the air as hard as the real outlet would.'));
    else if (plan && def.fields.includes('cfm')) body.append(el('p', 'hintline', 'Seen from above, it reaches from floor to ceiling, so its airflow is for that whole height.'));
    if (obj.kind === 'ceilfan' && plan && !state.sim3) body.append(el('p', 'hintline warn', 'With flat air there is no up and down for it to push, so it does nothing yet. Set "Air moves" to "In 3D" under Conditions.'));
    if (def.humid) {
      const set = liveBox(body, 'Right now', [['Doing', 'o'], ['Room humidity', 'rh'], [def.humid === 'dry' ? 'Water taken out so far' : 'Water added so far', 'wt'], ['Electricity, about', 'e']]);
      liveSel = () => {
        const g = getSelected(); if (!g) return;
        const hu = hunitOf(g), k = CONV.waterDay();
        set('o', !g.on ? 'Switched off' : !hu ? '–' : hu.frac < 0.02 ? 'Resting' : (def.humid === 'dry' ? 'Drying, ' : 'Adding, ') + k.to(hu.frac * hu.rate).toFixed(k.d) + ' ' + k.unit);
        set('rh', hu && hu.rh === hu.rh ? Math.round(hu.rh) + ' %' : '–');
        set('wt', hu ? fmt.mass(hu.total) : '–');
        set('e', fmt.power(electric(g)));
      };
      liveSel();
    }
    if (obj.kind === 'vav') {
      const set = liveBox(body, 'Right now', [['Doing', 'o'], ['Its rooms are at', 't'], ['Air it passes', 'q'], ['Air into its rooms', 'ts'], ['Reheat', 'rh']]);
      liveSel = () => {
        const g = getSelected(); if (!g) return;
        const u = unitOf(g), tm = u && u.rt ? u.rt.supTerms.find((t) => t.box === u) : null;
        set('o', !g.on ? 'Switched off' : !u ? 'Not on a supply duct' : u.reheat > 1 ? 'Reheating' : u.qNow > u.qMin * 1.03 ? 'Cooling its rooms' : 'Passing its least air');
        set('t', u && u.sense === u.sense ? fmt.temp(u.sense) : '–');
        set('q', u ? fmt.flow(u.qNow) + (u.short ? ', all the ducts give it' : ' of ' + fmt.flow(u.qMax) + ' at most') : '–');
        set('ts', tm && tm.temp === tm.temp ? fmt.temp(tm.temp) : '–');
        set('rh', u ? (u.reheat > 1 ? fmt.heat(u.reheat) : 'none') : '–');
      };
      liveSel();
    }
    if ((def.through && S.throughOpenings(sc).some((o) => o.id === -obj.id)) || ((obj.kind === 'exhaust' || obj.kind === 'supply' || obj.kind === 'stove') && obj.flow)) {
      const set = liveBox(body, 'Right now', [['Moving', 'mv'], ['Working against', 'pa']].concat(S.burnsGas(obj) ? [['Gas burned, about', 'gs']] : [], obj.as === 'dustcollector' && obj.back !== false ? [['Catching now', 'ct']] : [])), warn = el('p', 'hintline warn', 'It is moving next to nothing: the air has no way to follow it. A room that air is taken from needs a way for air to come in, and a room it is blown into a way out: an open Vent, window, door or Opening, or a building that leaks (Air leaks, under Conditions). Click a vent and tick Open, or double-click it.');
      warn.hidden = true; body.append(warn);
      const also = liveSel;
      liveSel = () => {
        if (also) also();
        const g = getSelected(); if (!g) return;
        const q = throughFlow(g);
        const share = fanShare(g), most = S.fanPmax(g);
        set('mv', !g.on ? 'Switched off' : share > 0.995 ? 'The ' + fmt.flow(fanRated(g)) + ' it is set to' : fmt.flow(q || 0) + ' of the ' + fmt.flow(fanRated(g)) + ' it is set to');
        set('pa', !g.on ? '–' : share > 0.995 ? 'next to nothing' : share <= 0 ? 'all it can make, ' + fmt.press(most) : fmt.press((1 - share) * most) + ' of the ' + fmt.press(most) + ' it can make');
        const bad = fanStarved(g); if (warn.hidden === bad) warn.hidden = !bad;
        const X = state.sim3 || state.sim;
        if (S.burnsGas(g)) set('gs', fmt.heat(S.gasUse(g, null, X)));
        if (g.as === 'dustcollector') { const p = (X.portals || []).find((x) => x.id === g.id); set('ct', p && g.on ? (p.caught || 0).toFixed(3) + ' g/s of smoke' : '–'); }
      };
      liveSel();
    }
    if (USES_POWER[obj.kind]) {
      const thermo = def.thermostat || obj.tstat;
      const set = liveBox(body, 'Right now', sys0 ? [['Doing', 'o'], ['Thermostat reads', 't'], ['Air flow', 'q'], ['Static pressure', 'p'], ['Supply ducts', 'ps'], ['Return ducts', 'pr'], ['Filter', 'pf'], ['Return air', 'tr']].concat(obj.oa > 0 || obj.econ ? [['Outdoor air', 'oa'], ['Air into the coil', 'tm']] : [], [['Supply air', 'ts'], ['Duct heat to rooms', 'li'], ['Duct heat to the attic', 'la'], ['Duct heat lost', 'lo'], ['No way back', 'nb'], ['Blower', 'fw'], ['Most it can give now', 'm'], ['Heat moved per watt', 'c'], ['Electricity, about', 'e']], obj.dcv > 0 ? [['CO₂ coming back', 'cb']] : [], S.burnsGas(obj) ? [['Gas burned, about', 'gs']] : [])
        : thermo ? [['Doing', 'o'], ['Room it senses', 't']].concat(obj.kind === 'heatpump' || obj.kind === 'ahu' ? [['Most it can give now', 'm'], ['Heat moved per watt', 'c']] : [], [['Electricity, about', 'e']], S.burnsGas(obj) ? [['Gas burned, about', 'gs']] : []) : [['Electricity, about', 'e']].concat(S.burnsGas(obj) ? [['Gas burned, about', 'gs']] : []));
      const before = liveSel;      // (a fan through a wall has its own live line above)
      liveSel = () => {
        if (before) before();
        const g = getSelected(); if (!g) return;
        const u = unitOf(g);
        set('o', !g.on ? 'Switched off' : u ? unitText(u, g) + (u.ducted && u.capH < (u.mostH == null ? g.capacity : u.mostH) - 1 && u.out >= u.capH - 1 && u.out > 0 ? ' (all this little air can carry)' : '') : '–');
        set('t', u && u.sense === u.sense ? fmt.temp(u.sense) : '–');
        if (u && u.hp && g.on) {
          // a heat pump: what the weather lets it give (its data sheet), and the heat it moves for each watt its compressor draws
          const mh = u.capH == null ? u.cap : u.capH, mc = u.capC == null ? u.cap : u.capC;
          set('m', g.mode === 'heat' ? fmt.heat(mh) : g.mode === 'cool' ? fmt.heat(mc) : Math.abs(mh - mc) < 1 ? fmt.heat(mh) : fmt.heat(mh) + ' heating, ' + fmt.heat(mc) + ' cooling');
          const w = S.heatPumpDraw(u, u.sense === u.sense ? u.sense : state.scene.env.tinit, state.sim.tout);
          set('c', w > 1 && Math.abs(u.out) > 1 ? (Math.abs(u.out) / w).toFixed(1) : '–');
        } else { set('m', '–'); set('c', '–'); }
        set('e', fmt.power(electric(g)));
        if (S.burnsGas(g)) set('gs', fmt.heat(S.gasUse(g, u, state.sim3 || state.sim)));
        const sys = unitSys(g);
        if (!sys) return;
        const rt = sys.rt;
        if (g.dcv > 0) set('cb', rt && rt.co2Back > 0 ? commas(Math.round(rt.co2Back)) + ' ppm' : '–');
        set('q', fmt.flow(sys.Q) + ' · ' + Math.round(100 * sys.Q / sys.Qr) + '% of rated');
        set('p', fmt.press(sys.esp)); set('ps', fmt.press(sys.dpSupply)); set('pr', fmt.press(sys.dpReturn)); set('pf', fmt.press(sys.dpFilter));
        set('tr', rt && rt.tReturn === rt.tReturn ? fmt.temp(rt.tReturn) : '–');
        set('oa', rt && rt.oaFrac > 0 ? fmt.flow(rt.oaFrac * sys.Q) + ' · ' + Math.round(100 * rt.oaFrac) + '% of its air' + (rt.free > 0.5 ? ', cooling ' + fmt.heat(rt.free) + ' for free' : '') : 'none');
        set('tm', rt && rt.tMixed === rt.tMixed ? fmt.temp(rt.tMixed) : '–');
        set('ts', rt && rt.tSupply === rt.tSupply ? fmt.temp(rt.tSupply) + ' (' + (rt.tSupply >= rt.tReturn ? '+' : '−') + Math.abs((rt.tSupply - rt.tReturn) * (us() ? 1.8 : 1)).toFixed(1) + (us() ? ' °F)' : ' °C)') : '–');
        set('li', rt && Math.abs(rt.lossIn) >= 0.5 ? fmt.heat(Math.abs(rt.lossIn)) + (rt.lossIn < 0 ? ' of cooling' : '') : 'none');
        set('la', rt && Math.abs(rt.lossAttic || 0) >= 0.5 ? fmt.heat(Math.abs(rt.lossAttic)) : 'none');
        set('lo', rt && Math.abs(rt.lossOut) >= 0.5 ? fmt.heat(Math.abs(rt.lossOut)) : 'none');
        const nb = airNoWayBack();
        set('nb', nb > 2e-4 ? fmt.flow(nb) + ' out through walls' : 'none');
        set('fw', fmt.power(sys.fanW));
      };
      liveSel();
    }
    if (obj.kind === 'ceilfan' && sc.mode === 'plan' && !state.sim3) {
      body.append(el('p', 'hintline warn', 'With flat air it does nothing: a ceiling fan stirs the air up and down. Turn on 3D air to see it work.'));
      actionRow(body, [['Turn on 3D air', () => { sc.air3d = true; sc.air3dFine = false; commit(); makeSim(); state.dirty = false; refreshAll(); toast('3D air is on: warm air now rises, and the ceiling fan pushes it back down.', 5000); }, 'primary', 'Turn on 3D air|Air that also moves up and down. The same as "Air moves: In 3D" under Conditions.']]);
    }
    // what it connects to, and the quick way to connect it
    if (sc.mode === 'plan' && obj.kind === 'ahu') {
      const ends = S.ductEndsOn(sc, obj).length;
      body.append(el('p', 'hintline', ends ? 'Ducts are joined to it. Run more from its front (supply) or its back (return).' : 'No ducts yet, so it blows straight into the room it stands in. To serve other rooms, run ducts from it:'));
      actionRow(body, [['Run a supply duct', () => startDuct(obj, 'S'), ends ? '' : 'primary', 'Run a supply duct|Starts a duct at the front of the unit. Click your way to a room, then double-click.'], ['Run a return duct', () => startDuct(obj, 'R'), '', 'Run a return duct|Starts a duct at the back of the unit, to bring room air back to it.']]);
    }
    actionRow(body, [['⟲ Turn left', () => rotateSelected(-1), '', 'Turn left|Shift+R'], ['⟳ Turn right', () => rotateSelected(1), '', 'Turn right|R, or drag the round handle on the picture']]);
    numField(body, { label: def.directional ? 'Points toward' : 'Turned by', unit: '°', step: 15, digits: 0, value: obj.angle, min: -360, max: 360, onChange: (v) => { obj.angle = ((v % 360) + 360) % 360; commit(); } });
    numField(body, { label: 'Depth (front to back)', conv: smallConv(2 * sc.dx), value: obj.w, min: 2 * sc.dx, max: 6, onChange: (v) => { obj.w = evenCells(v); commit(); renderSel(); } });
    numField(body, { label: 'Width (side to side)', conv: smallConv(2 * sc.dx), value: obj.h, min: 2 * sc.dx, max: 6, onChange: (v) => { obj.h = evenCells(v); commit(); renderSel(); } });
    heightField();
    actionRow(body, [['Duplicate', duplicateSelected, '', 'Duplicate|Ctrl+D'], ['Delete', removeSelected, 'danger', 'Delete|Delete key']]);
  }

  // The two figures on a window's label, in boxes: the kind of glass gives the usual ones, and the label's can be
  // typed over them. set(u, shgc) gets what is typed (null: the usual one).
  function labelFields(body, glazing, u, shgc, set) {
    const g = S.GLAZING[glazing] || S.GLAZING.double, uUsual = S.labelU(g.c), ku = CONV.uvalue(), ks = plain('', 0.05, 2);
    numField(body, { label: 'U-factor', conv: ku, value: u || uUsual, min: S.TYPED.u[0], max: S.TYPED.u[1], onChange: (v) => set(typedOr(ku, v, uUsual), shgc || null) });
    numField(body, { label: 'Solar heat gain (SHGC)', conv: ks, value: shgc || g.sun, min: S.TYPED.shgc[0], max: S.TYPED.shgc[1], onChange: (v) => set(u || null, typedOr(ks, v, g.sun)) });
    body.append(el('p', 'hintline', u || shgc ? 'Typed from the label. ' + g.label + ' is usually U-factor ' + fmt.uvalue(uUsual).replace(/^U-/, '') + ' and solar heat gain ' + g.sun.toFixed(2) + ': type those to go back.'
      : 'The two figures on a window\'s label: how fast it passes heat' + (us() ? ' (BTU/h for each sq ft and °F)' : '') + ', and the share of the sun on it that comes indoors. The kind of glass gives the usual ones; the label\'s can be typed over them.'));
  }
  function renderToolOpts0() {
    const box = $('toolOpts'), body = $('toolOptsBody'), t = state.tool, o = state.toolOpts;
    body.textContent = '';
    if (t === 'wall' || t === 'room') {
      $('toolOptsTitle').textContent = t === 'wall' ? 'New walls' : 'New rooms';
      const list = S.wallThicknesses(state.scene);
      const usual = S.wallRsi(o.wallMat, list[o.wallTU - 1]), kr = CONV.rvalue();
      selectField(body, { label: 'Built from', wide: true, value: o.wallMat, options: materialOptions(), onChange: (v) => { o.wallMat = v; o.wallR = null; renderToolOpts(); } });
      selectField(body, { label: 'Thickness', value: o.wallTU, options: list.map((x, i) => [i + 1, fmt.thick(x)]), onChange: (v) => { o.wallTU = parseInt(v, 10); renderToolOpts(); } });
      numField(body, { label: 'R-value', conv: kr, value: o.wallR || usual, min: S.TYPED.r[0], max: S.TYPED.r[1], onChange: (v) => { o.wallR = typedOr(kr, v, usual); renderToolOpts(); } });
      if (o.wallR) body.append(el('p', 'hintline', 'A typed R-value: new walls get it. Built this way a wall is usually ' + fmt.rvalue(usual) + '.'));
      if (t === 'room') {
        const made = () => { const z = roomSize(); return z ? 'A click puts down a room ' + fmt.len(z.w - z.th) + ' by ' + fmt.len(z.h - z.th) + ' inside its walls. Empty both boxes to drag a box instead.' : 'Type both sizes and a click puts down a room that size inside its walls. Left empty, drag a box.'; };
        const say = el('p', 'hintline'), upd = () => { say.textContent = made(); if (app.editor.last) app.editor.updateGhost(app.editor.last.p, { altKey: false, shiftKey: false }); };
        lenField(body, 'Inside, across', o.roomW, (v) => { o.roomW = v; upd(); }, 'drag it');
        lenField(body, 'Inside, down the page', o.roomH, (v) => { o.roomH = v; upd(); }, 'drag it');
        say.textContent = made(); body.append(say);
      } else body.append(el('p', 'hintline', 'While drawing a wall, type its length (' + (us() ? '12\' 6"' : '3.8') + ') and press Enter: it goes the way the pointer is leading it.'));
      box.hidden = false;
    } else if (t === 'blueprint') {
      $('toolOptsTitle').textContent = 'Blueprint';
      const b = state.scene.blueprint;
      if (!blueprintShown()) {
        body.append(el('p', 'hintline', b ? 'This layout has a blueprint, but its picture is not in this browser. Choose it again: a picture of the same size goes back where it was.'
          : 'A picture of the floor plan to trace the walls over: a scan, a photo, or a screenshot of a PDF page. It stays on this computer.'));
        actionRow(body, [['Choose a picture', () => $('bpInput').click(), 'primary'], ['Paste one', pasteBlueprint, '', 'Paste one|A picture copied to the clipboard, such as a screenshot. Dropping a picture file on the drawing works too.']]);
        if (b) actionRow(body, [['Forget it', removeBlueprint, 'danger']]);
      } else {
        const w = b.pw * b.mpp, h = b.ph * b.mpp;
        actionRow(body, [[state.bpScale ? 'Click two points…' : 'Set its scale', () => { if (state.bpScale) endBlueprintScale(); else startBlueprintScale(); }, state.bpScale ? 'primary' : '', 'Set its scale|Click the two ends of a length you know on the picture, then type that length.'],
          ['Turn it', turnBlueprint, '', 'Turn it|A quarter turn.']]);
        const dl = el('dl', 'readings');
        dl.append(el('dt', null, 'The picture covers'), el('dd', null, fmt.len(b.rot % 180 ? h : w) + ' × ' + fmt.len(b.rot % 180 ? w : h)));
        body.append(dl);
        checkField(body, 'Show it', b.show, (v) => { b.show = v; commit(); });
        numField(body, { label: 'How strongly', conv: CONV.pct(), value: b.opacity * 100, min: 5, max: 100, slider: true, sliderStep: 5, onChange: (v, final) => { b.opacity = v / 100; if (final) commit(); } });
        selectField(body, { label: 'Drawn as', wide: true, value: b.look, options: Object.entries(S.BLUEPRINT_LOOKS), onChange: (v) => { b.look = v; commit(); } });
        body.append(el('p', 'hintline', state.bpScale ? 'Click the two ends of a length you know (a wall with its size written on it, a door), then type how long it really is.'
          : 'Drag the picture to move it: put a corner of the building on a grid line. Then pick Wall or Room and trace over it. It is saved with the layout.'));
        actionRow(body, [['Another picture', () => $('bpInput').click()], ['Remove', removeBlueprint, 'danger']]);
      }
      box.hidden = false;
    } else if (t === 'duct') {
      const D = S.Ducts, d = o.duct;
      $('toolOptsTitle').textContent = 'New ducts';
      selectField(body, { label: 'Size (round)', wide: true, value: d.size, options: [[0, 'Sized for its air']].concat(D.SIZES.map((x) => [x, fmt.duct(x)])), onChange: (v) => { d.size = parseFloat(v) || 0; } });
      selectField(body, { label: 'Made of', value: d.kind, options: Object.entries(D.DUCT_KINDS).map(([k, m]) => [k, m.label]), onChange: (v) => { d.kind = v; } });
      selectField(body, { label: 'Insulation', value: d.ins, options: Object.entries(D.INSULATION).map(([k, m]) => [k, m.label]), onChange: (v) => { d.ins = v; } });
      selectField(body, { label: 'Runs through', wide: true, value: ductPlace(d.where), options: ductWhere(ductPlace(d.where)), onChange: (v) => { d.where = v; } });
      body.append(el('p', 'hintline', 'Ducts usually run in the ceiling or the attic, so that is where new ones go. "In the open" hangs them in the room, as in a warehouse.'));
      box.hidden = false;
    } else if (t === 'window') {
      $('toolOptsTitle').textContent = 'New windows';
      selectField(body, { label: 'Glass', wide: true, value: o.glazing, options: Object.entries(S.GLAZING).map(([k, g]) => [k, g.label]), onChange: (v) => { o.glazing = v; o.winU = o.winShgc = null; renderToolOpts(); } });
      labelFields(body, o.glazing, o.winU, o.winShgc, (u, g) => { o.winU = u; o.winShgc = g; renderToolOpts(); });
      box.hidden = false;
    } else box.hidden = true;
  }

  function renderEnv0() {
    const body = $('envBody'), sc = state.scene, env = sc.env, section = sc.mode === 'section';
    body.textContent = '';
    if (!section) {
      storeyFields(body);
      const u3 = S.unitOf(sc);
      selectField(body, {
        label: 'Air moves', wide: true, value: !sc.air3d ? 'flat' : sc.air3dFine ? 'fine' : '3d',
        options: [['flat', 'Flat: one layer, floor to ceiling (fast)'], ['3d', 'In 3D: up and down too, ' + fmt.cell(2 * Math.max(u3, sc.dx)) + ' cells']].concat(S.isLarge(sc) ? [] : [['fine', 'In 3D, fine: ' + fmt.thick(u3) + ' cells (graphics card)']]),
        onChange: (v) => {
          const was = sc.air3d;
          sc.air3d = v !== 'flat'; sc.air3dFine = v === 'fine';
          commit(); makeSim(); state.dirty = false; refreshAll();
          const s3 = state.sim3;
          if (s3 && !s3.gpu && sc.air3dFine) toast('Fine 3D air has eight times the cells. Without the graphics card it will run very slowly here.', 7000);
          else if (s3 && !was) toast('3D air: warm air now rises and cold air pools. Open the 3D view to see it, or move the slice height under Show.', 6000);
        },
      });
      if (sc.air3d) {
        const g = S3.grid3(sc, state.sim), s3 = state.sim3, onCard = !!(s3 && s3.gpu && !s3.gpu.lost);
        selectField(body, { label: '3D air runs on', wide: true, value: state.gpu3 ? 'gpu' : 'cpu', options: [['gpu', 'The graphics card (fast)'], ['cpu', 'The processor']], onChange: (v) => { state.gpu3 = v === 'gpu'; savePrefs(); makeSim(); state.dirty = false; refreshAll(); } });
        body.append(el('p', 'hintline', '3D air uses ' + fmt.cell(g.h) + ' cells, ' + g.nzR + (state.sim.tall ? ' layers from floor to the highest ceiling (' : ' layers from floor to ceiling (') + fmt.len(g.nzR * g.h) + ')' + (g.nzA ? ' and ' + g.nzA + ' more above it for the attic and the air over the roof' : '') + ': ' + commas(g.nx * g.ny * g.nz) + ' cells. Windows, doors and devices sit at their real heights.'
          + (state.gpu3 && !onCard ? ' This browser cannot run it on the graphics card, so the processor does the work.' : '')));
      }
      roofFields(body);
      body.append(el('p', 'hintline', sc.roof.kind === 'none' ? 'With no roof drawn, the ceiling loses heat to the outdoor temperature, as under a well-aired attic.' : 'Click the roof in the Side view or 3D for the attic temperature, snow and ice.'));
      selectField(body, { label: 'Under the floor', wide: true, value: env.floor || 'none', options: Object.entries(S.FLOORS).map(([k, m]) => [k, m.label]), onChange: (v) => { env.floor = v; delete env.floorR; commit(); renderEnv(); } });
      const fl = S.floorOf(env), ownFl = ownShells();
      if (S.hasBasement(sc)) body.append(el('p', 'hintline', 'With a basement under the building, this is under the part of the ' + S.storeyName(sc, 1).toLowerCase() + ' that does not stand over the basement. An upper storey stands on the one below it; where it sticks out over outdoor air its floor is taken as insulated to ' + fmt.rvalue(S.FLOOR_OVER.rsi) + '.'));
      else if (S.storeyCount(sc) > 1) body.append(el('p', 'hintline', 'This is under the lowest storey. An upper storey stands on the one below it; where it sticks out over outdoor air its floor is taken as insulated to ' + fmt.rvalue(S.FLOOR_OVER.rsi) + '.'));
      if (fl.rsi != null) floorRField(body, env, (r) => { if (r) env.floorR = r; else delete env.floorR; commit(); renderEnv(); });
      if (S.storeyCount(sc) > 1) betweenFields(body);
      basementFields(body);
      if (ownFl.ownFloor) body.append(el('p', 'hintline', (ownFl.ownFloor === 1 ? 'One room has' : ownFl.ownFloor + ' rooms have') + ' a floor of ' + (ownFl.ownFloor === 1 ? 'its' : 'their') + ' own: click a room to see it or change it.'));
      if (fl.edge) body.append(el('p', 'hintline', 'A slab loses its heat around the edge: the floor within ' + fmt.len(S.FLOOR_STRIP) + ' of the outside walls is the cold part.'));
      else if (fl.rsi != null && !(fl.crawl && S.hasCrawl(sc))) body.append(el('p', 'hintline', 'The space under the floor is not drawn. It is taken to sit ' + (fl.share >= 0.85 ? 'close to' : fl.share >= 0.7 ? 'most of the way to' : 'halfway to') + ' the outdoor temperature.'));
      if (fl.crawl || ownFl.floor.some((x) => x.crawl)) crawlFields(body);
      if (fl.air || ownFl.floor.some((x) => x.air)) {
        // damp earth under the floor wets the air that leaks in through it (a room of its own over a crawl space counts)
        selectField(body, { label: 'Ground under it', wide: true, value: env.ground || 'dry', options: Object.entries(S.GROUNDS).map(([k, m]) => [k, m.label]), onChange: (v) => { env.ground = v; commit(); renderEnv(); } });
        if (env.ground === 'damp') {
          if (!S.hasBasement(sc) && !(S.hasCrawl(sc) && (fl.crawl || ownFl.floor.some((x) => x.crawl)))) numField(body, { label: 'Ground temperature', conv: CONV.temp(), value: env.tground == null ? 10 : env.tground, min: -5, max: 30, onChange: (v) => { env.tground = v; commit(); } });      // (with a basement or a crawl space of its own it is among that one's settings)
          body.append(el('p', 'hintline', (S.LEAKS[env.leak] || S.LEAKS.none).ach50 ? 'About half of the air that leaks in comes up through the floor, carrying the moisture of the damp ground: the rooms stay damp through a dry winter. The deep ground sits near the average outdoor temperature of the whole year.' : 'This matters once the building leaks: pick how leaky it is under Air leaks.'));
        }
      }
    }
    selectField(body, { label: 'Air leaks', wide: true, value: env.leak || 'none', options: Object.entries(S.LEAKS).map(([k, m]) => [k, m.label]), onChange: (v) => { env.leak = v; commit(); renderEnv(); } });
    {
      const lk = S.LEAKS[env.leak] || S.LEAKS.none;
      body.append(el('p', 'hintline', lk.ach50 ? 'Outdoor air comes in, and room air goes out, through cracks along the outside walls: more when it is colder or windier outdoors. A blower-door test of this building would read about ' + lk.ach50 + ' air changes an hour at 50 Pa.'
        : 'With no leaks, the only outdoor air is what open windows and fans bring in, and a fan in a shut room has nothing to move. Real buildings leak.'));
    }
    numField(body, { label: 'Outdoor temperature', conv: CONV.temp(), value: env.tout, min: -40, max: 50, onChange: (v) => { env.tout = v; commit(); } });
    numField(body, { label: 'Outdoor humidity', conv: CONV.pct(), value: env.rhOut, min: 1, max: 100, onChange: (v) => { env.rhOut = v; commit(); } });
    numField(body, { label: 'Rooms start at', conv: CONV.temp(), value: env.tinit, min: -40, max: 50, onChange: (v) => { env.tinit = v; commit(); toast('The new start temperature applies when you press Restart.'); } });
    numField(body, { label: 'Rooms start at humidity', conv: CONV.pct(), value: env.rhIn, min: 1, max: 100, onChange: (v) => { env.rhIn = v; commit(); toast('The new start humidity applies when you press Restart.'); } });
    numField(body, { label: 'Wind', conv: CONV.wind(), value: env.wind, min: 0, max: 10, slider: true, sliderStep: 0.25, onChange: (v, final) => { env.wind = v; if (final) commit(); else markDirty(); } });
    const dirs = section ? [['W', 'the left'], ['E', 'the right']] : [['W', 'the left (west)'], ['E', 'the right (east)'], ['N', 'the top (north)'], ['S', 'the bottom (south)']];
    selectField(body, { label: 'Wind from', wide: true, value: section && (env.windFrom === 'N' || env.windFrom === 'S') ? 'W' : env.windFrom, options: dirs, onChange: (v) => { env.windFrom = v; commit(); } });
    // weather through the run, and the sun
    const wx = env.weather || (env.weather = { mode: 'steady', startHour: 8, swing: 5 }), daily = wx.mode === 'daily', recorded = wx.mode === 'recorded';
    const modes = [['steady', 'Stays the same'], ['daily', 'Day and night']];
    if (wx.series && wx.series.length) modes.push(['recorded', 'Recorded readings']);
    selectField(body, { label: 'Weather', wide: true, value: wx.mode, options: modes, onChange: (v) => { wx.mode = v; commit(); resetSim(); } });
    if (daily || recorded) numField(body, { label: 'Clock at the start', unit: 'h', step: 1, digits: 0, value: wx.startHour, min: 0, max: 23, onChange: (v) => { wx.startHour = Math.round(v); commit(); resetSim(); } });
    if (daily) numField(body, { label: 'Warmer and colder by', conv: CONV.swing(), value: wx.swing, min: 0, max: 25, onChange: (v) => { wx.swing = v; commit(); } });
    if (recorded) body.append(el('p', 'hintline', wx.series.length + ' recorded readings over ' + fmt.time(wx.series[wx.series.length - 1].t) + '. The outdoor temperature above is not used.'));
    else if (daily) body.append(el('p', 'hintline', 'The outdoor temperature above is the day\'s average: coldest at 3 am, warmest at 3 pm. The sun rises at 6 and sets at 6.'));
    numField(body, { label: daily || recorded ? 'Sun at noon' : 'Sun', conv: CONV.sun(), value: env.sun || 0, min: 0, max: 1200, slider: true, sliderStep: 25, onChange: (v, final) => { env.sun = v; if (final) commit(); else markDirty(); } });
    if (section) {
      if (!daily && !recorded) numField(body, { label: 'Sun across the sky', unit: '°', step: 5, digits: 0, value: env.sunAngle, min: 0, max: 180, slider: true, sliderStep: 5, onChange: (v, final) => { env.sunAngle = v; if (final) commit(); else markDirty(); } });
      checkField(body, 'Clear sky (roofs lose heat to it)', !!env.clearSky, (v) => { env.clearSky = v; commit(); });
    } else {
      if (!daily && !recorded) selectField(body, { label: 'Sun from the', wide: true, value: env.sunFrom, options: [['N', 'north (top)'], ['NE', 'north-east'], ['E', 'east (right)'], ['SE', 'south-east'], ['S', 'south (bottom)'], ['SW', 'south-west'], ['W', 'west (left)'], ['NW', 'north-west']], onChange: (v) => { env.sunFrom = v; commit(); } });
      numField(body, { label: daily || recorded ? 'Sun height at noon' : 'Sun height', unit: '°', step: 5, digits: 0, value: env.sunHeight, min: 3, max: 87, onChange: (v) => { env.sunHeight = v; commit(); } });
    }
    selectField(body, { label: 'Rooms hold heat and moisture like', wide: true, value: env.mass || 'medium', options: Object.entries(S.MASS).map(([k, m]) => [k, m.label]), onChange: (v) => { env.mass = v; commit(); } });
    body.append(el('p', 'hintline', (env.mass || 'medium') === 'none' ? 'Bare air: temperature and humidity change in minutes.' : 'Floors, walls and furnishings hold heat and water vapour, so the air changes over hours, as in a lived-in room.'));
    numField(body, { label: section ? 'Room depth' : S.storeyCount(sc) > 1 ? 'Ceiling height of this storey' : 'Ceiling height', conv: CONV.height(), value: sc.depth, min: 0.5, max: 20, onChange: (v) => { sc.depth = v; commit(); } });
    { const n = ownShells().ownHigh; if (n) body.append(el('p', 'hintline', (n === 1 ? 'One room has' : n + ' rooms have') + ' a ceiling height of ' + (n === 1 ? 'its' : 'their') + ' own: click a room to see it or change it.')); }
    if (section) {
      // weather on a roof drawn in the slice (a building drawn from above has these with its roof settings)
      numField(body, { label: 'Snow on the roof at start', conv: CONV.snow(), value: env.snowStart || 0, min: 0, max: 2, onChange: (v) => { env.snowStart = v; commit(); toast('The starting snow applies when you press Restart.'); } });
      numField(body, { label: 'Snowfall', conv: CONV.snowRate(), value: env.snowfall || 0, min: 0, max: 0.3, onChange: (v) => { env.snowfall = v; commit(); } });
      numField(body, { label: 'Rain', conv: CONV.rainRate(), value: env.rain || 0, min: 0, max: 200, onChange: (v) => { env.rain = v; commit(); } });
    }
    if (!S.isCoarse(sc)) selectField(body, {
      label: 'Detail', wide: true, value: S.isFine(sc) ? 'fine' : 'normal', options: [['normal', 'Normal (' + fmt.thick(S.unitOf(sc)) + ' cells)']].concat(S.isLarge(sc) ? [] : [['fine', 'Fine (' + fmt.thick(S.unitOf(sc) / 2) + ', slow)']]),
      onChange: (v) => { S.setDetail(sc, v === 'fine'); commit(); makeSim(); state.dirty = false; },
    });
    {
      // how much room there is to draw in: the normal field, the large one, and (floor plans) the fields on bigger cells
      const u = S.unitOf(sc), size = (k) => { const z = S.fieldSize(sc, k); return fmt.len(z[0]) + ' × ' + fmt.len(z[1]); };
      const cellOf = (f) => fmt.cell(f.k * u) + ' cells', here = S.fieldOf(sc);
      const options = S.FIELDS.filter((f) => f.k === 1 || !section).map((f) => [f.key, size(f.key) + (f.key === 'normal' ? '' : f.k === 1 ? ' (slower)' : ', ' + cellOf(f))]);
      selectField(body, {
        label: 'Field', wide: true, value: here, options,
        onChange: (v) => {
          const f = S.FIELDS.find((x) => x.key === v);
          if (!S.setField(sc, v)) { toast('The building is too big for that field.', 4500); renderEnv(); return; }
          commit(); makeSim(); state.dirty = false; fitView(); refreshAll();
          if (v === 'large') toast('The field is now ' + size('large') + ': room for a whole house or a shop. It has four times the cells, so it runs slower.', 6000);
          else if (f && f.k > 1) toast('The field is now ' + size(v) + ', on ' + cellOf(f) + ': room for a big building. Everything keeps its real size; the air is worked out in whole cells, so a wall is a cell thick there and small things are rougher.', 9000);
        },
      });
      if (S.isCoarse(sc)) {
        const f = S.FIELDS.find((x) => x.key === here), wallT = (sc.walls[0] && sc.walls[0].t) || 2 * u, lost = Math.max(0, f.k * u - wallT);
        body.append(el('p', 'hintline', 'For a big building. The air is worked out in cells of ' + fmt.cell(f.k * u) + ': a wall is one cell there, so a room comes out '
          + (lost > 1e-6 ? 'about ' + fmt.thick(lost) + ' narrower each way than drawn' : 'the size it is drawn') + ', and a door or a unit is the whole cells nearest its size. Walls are drawn through the middle of a cell; hold Alt for small steps.'));
      }
    }
  }

  const HINTS = {
    select: 'Click to select, drag to move, drag the round handle to turn. Click inside a room for its size and airflow. Right-drag moves the view; the wheel zooms.',
    wall: 'Drag to draw a wall, or click point to point (Esc to stop). Hold Shift for any angle, Alt for fine steps.',
    room: 'Drag a box to make four walls. Hold Alt for fine steps.',
    window: 'Click a wall to place a window, or drag along the wall to set its width.',
    door: 'Click a wall to place a door, or drag along the wall to set its width.',
    gap: 'Click a wall to make an opening with no door in it, or drag along the wall to set its width.',
    dock: 'Click a wall to place a dock door, or drag along the wall to set its width.',
    vent: 'Click a wall or roof to place a vent, or drag along it to set its width. A new vent is open; double-click one to shut or open it.',
    erase: 'Click a wall, window, door, duct or device to remove it.',
    duct: 'Click the front of an air handler (supply) or its back (return), then click point to point. Double-click or Esc to finish: a loose end gets a register. Click on a duct to branch off it.',
    register: 'Click where a duct will end. Run a duct to it from an air handler: from the front it blows air in, from the back it draws air out. Press R first to turn its throw.',
    riser: 'Click where the duct comes up through this storey\'s floor. Then draw a duct to it here, and a duct to the same spot on the storey below.',
    sensor: 'Click where you want to measure. Its readings appear in the sensor chart at the bottom.',
    well: 'Click where the stairs come up through this storey\'s floor. It joins this storey to the one below.',
    measure: 'Drag between two points to see how far apart they are. It clicks to wall ends. Esc clears it.',
    blueprint: 'A picture of a floor plan under the drawing. Choose it and set its scale on the right; drag the picture to move it.',
  };
  // ---- the list of things to place, on the left: by what they are called, in groups that fold ----
  const ICON = {
    radiator: '<path d="M5 6v12M9 6v12M13 6v12M17 6v12M3 8h16M3 16h16M19 10h2"/>',
    spaceheater: '<rect x="6" y="5" width="12" height="13" rx="2"/><path d="M9 9h6M9 12h6M9 15h6M7 21h10"/>',
    baseboard: '<rect x="2" y="11" width="20" height="6" rx="1.5"/><path d="M6 11v6M10 11v6M14 11v6M18 11v6M13 2l-3 4h3l-2 3"/>',
    hwbaseboard: '<rect x="2" y="11" width="20" height="6" rx="1.5"/><path d="M6 11v6M10 11v6M14 11v6M18 11v6M12 2c1.6 2 2.4 3 2.4 4.2a2.4 2.4 0 0 1-4.8 0C9.6 5 10.4 4 12 2z"/>',
    radiant: '<path d="M4 6h16v4H4v4h16v4H4"/>',
    well: '<path d="M3 20h4v-4h4v-4h4V8h4V4h2"/><path d="M3 20h18"/>',
    stove: '<rect x="5" y="9" width="14" height="11" rx="1.5"/><path d="M9 9V3M9 13h6v4H9z"/>',
    fireplace: '<path d="M4 20V8h16v12M2 8h20M8 20v-6a4 4 0 0 1 8 0v6M12 19c-1.5-1-1.5-2.5 0-4 1.5 1.5 1.5 3 0 4z"/>',
    heatpump: '<rect x="3" y="5" width="18" height="8" rx="2"/><path d="M7 17c0 1.5-1 1.5-1 3M12 17c0 1.5-1 1.5-1 3M17 17c0 1.5-1 1.5-1 3M6 10h12"/>',
    windowac: '<rect x="3" y="6" width="18" height="12" rx="1.5"/><path d="M6 10h9M6 13h9M18 10v3M3 21h18"/>',
    cooler: '<path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9"/>',
    ahu: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="12" r="3.5"/><path d="M15 8v8M18 8v8"/>',
    duct: '<path d="M3 9h11a3 3 0 0 1 3 3v9M3 15h8v6"/><path d="M6 9v6M10 9v6" stroke-width="1"/>',
    register: '<rect x="4" y="7" width="16" height="10" rx="1.5"/><path d="M7 10l2 4M11 10l2 4M15 10l2 4"/>',
    ceilfan: '<circle cx="12" cy="12" r="2"/><path d="M12 10c-1-5 5-6 4-2M14 12c5-1 6 5 2 4M12 14c1 5-5 6-4 2M10 12c-5 1-6-5-2-4"/>',
    fan: '<path d="M3 7h12M3 12h17M3 17h12M16 8l4 4-4 4"/>',
    bathfan: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 12h8M8 15h8"/>',
    rtu: '<path d="M2 20h20"/><rect x="5" y="9" width="14" height="9" rx="1.5"/><circle cx="10" cy="13.5" r="2.6"/><path d="M15 11.5v4M17 11.5v4M8 9V6h8v3"/>',
    makeupair: '<rect x="3" y="7" width="9" height="10" rx="1.5"/><path d="M5.5 10h4M5.5 12h4M5.5 14h4M13 12h8M18 9l3 3-3 3"/>',
    unitheater: '<path d="M8 3v3M16 3v3"/><rect x="5" y="6" width="14" height="10" rx="1.5"/><path d="M8 9h8M8 11.5h8M8 14h8M9 19l-1 2M12 19v2M15 19l1 2"/>',
    roofexhaust: '<path d="M2 19h20M8 19v-4h8v4"/><path d="M5 15h14l-2-5H7z"/><path d="M12 8V3M9.5 5.5L12 3l2.5 2.5"/>',
    bigfan: '<circle cx="12" cy="12" r="1.6"/><path d="M12 10.4V2.5M13.5 12.8l6.8 3.9M10.5 12.8l-6.8 3.9"/><path d="M12 2.5c1.5 0 2 1 2 2M20.3 16.7c-.7 1.3-1.9 1.2-2.7.7M3.7 16.7c.7 1.3 1.9 1.2 2.7.7"/>',
    housefan: '<path d="M3 11l9-7 9 7M6 10v10h12V10"/><circle cx="12" cy="14" r="1.2"/><path d="M12 12.8c-.5-2.5 2.5-3 2-1M13.2 14c2.5-.5 3 2.5 1 2M12 15.2c.5 2.5-2.5 3-2 1M10.8 14c-2.5.5-3-2.5-1-2"/>',
    windowfan: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><circle cx="12" cy="12" r="1.5"/><path d="M12 10.5c-.7-3.5 3.5-4 3-1.5M13.5 12c3.5-.7 4 3.5 1.5 3M12 13.5c.7 3.5-3.5 4-3 1.5M10.5 12c-3.5.7-4-3.5-1.5-3"/>',
    wallfan: '<path d="M12 3v18" stroke-width="3.5"/><path d="M3 12h6M15 12h6M18 9l3 3-3 3"/>',
    washer: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><circle cx="12" cy="13" r="4.5"/><path d="M7 6h.01M10 6h4"/><path d="M9 13c1-1 2 1 3 0s2 1 3 0"/>',
    dishwasher: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M4 8h16M9 5.5h6M8 12h8M8 15h8"/>',
    hood: '<path d="M9 3h6v6l5 6v3H4v-3l5-6zM4 15h16"/>',
    exhaust: '<path d="M19 4v16" stroke-width="3.5"/><path d="M4 12h11M11 8l4 4-4 4"/>',
    supply: '<path d="M5 4v16" stroke-width="3.5"/><path d="M9 12h11M16 8l4 4-4 4"/>',
    shower: '<path d="M5 20V8a4 4 0 0 1 8 0M9 9h8M10 12v2M13 12v3M16 12v2M11.5 16v2M14.5 17v2"/>',
    humid: '<path d="M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11zM9 14h6M12 11v6"/>',
    dehum: '<path d="M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11zM9 14h6"/>',
    person: '<circle cx="12" cy="7.5" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    range: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M4 9h16M8 6h.01M12 6h.01M16 6h.01"/><rect x="7.5" y="12" width="9" height="6" rx="1"/>',
    fridge: '<rect x="6" y="3" width="12" height="18" rx="1.5"/><path d="M6 10h12M9 6v2M9 13v3"/>',
    dryer: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><circle cx="12" cy="13" r="4.5"/><path d="M7 6h3"/>',
    tv: '<rect x="3" y="5" width="18" height="12" rx="1.5"/><path d="M8 21h8M12 17v4"/>',
    computer: '<rect x="3" y="4" width="13" height="9" rx="1"/><path d="M2 17h16M9.5 13v4"/><rect x="18" y="8" width="4" height="12" rx="1"/>',
    light: '<path d="M8 14a6 6 0 1 1 8 0c-.8.8-1 1.5-1 2.5H9c0-1-.2-1.7-1-2.5zM9.5 20h5"/>',
    waterheater: '<rect x="7" y="5" width="10" height="16" rx="3"/><path d="M10 5V2M14 5V2M10 15h4"/>',
    rack: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M8 8h8M8 12h8M8 16h8"/>',
    appliance: '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>',
    smoke: '<path d="M7 18a4 4 0 0 1 .5-8A5 5 0 0 1 17 9.5a4.3 4.3 0 0 1 0 8.5z"/>',
    sensor: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8"/><path d="M12 1v3M12 20v3M1 12h3M20 12h3"/>',
    dock: '<path d="M2 20h20"/><rect x="5" y="5" width="14" height="15"/><path d="M5 9h14M5 13h14M5 17h14"/>',
    process: '<circle cx="9" cy="13" r="4.5"/><circle cx="9" cy="13" r="1.3"/><path d="M9 6.5v2M9 17.5v2M2.5 13h2M13.5 13h2M4.4 8.4l1.4 1.4M12.2 16.2l1.4 1.4M4.4 17.6l1.4-1.4M12.2 9.8l1.4-1.4"/><path d="M17 20V9l4-2v13M17 13h4"/>',
    processcool: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M12 7v10M8 9.5l8 5M16 9.5l-8 5"/>',
    fumehood: '<path d="M4 21V7l3-4h10l3 4v14"/><path d="M4 21h16M7 12h10v9M7 8h10"/>',
    dustcollector: '<path d="M7 3h10v9l-3 6h-4l-3-6z"/><path d="M10 18v3h4v-3M7 8h10M2 6h5M2 6l2-2M2 6l2 2"/>',
    aircurtain: '<rect x="3" y="3" width="18" height="5" rx="1.5"/><path d="M7 10v9M12 10v10M17 10v9M5.5 17.5L7 19l1.5-1.5M10.5 18.5L12 20l1.5-1.5M15.5 17.5L17 19l1.5-1.5"/>',
    riser: '<rect x="8.5" y="2.5" width="7" height="19" rx="1"/><path d="M12 16.5V8M9.8 10.2L12 8l2.2 2.2"/><path d="M2.5 12h6M15.5 12h6"/>',
    vav: '<path d="M2 9h5M2 15h5M17 9h5M17 15h5"/><rect x="7" y="6" width="10" height="12" rx="1.5"/><path d="M9.5 15.5l5-7"/><circle cx="12" cy="12" r="1"/>',
  };
  const THINGS = [
    ['Heating', ['radiator', 'spaceheater', 'baseboard', 'hwbaseboard', 'radiant', 'stove', 'fireplace']],
    ['Cooling', ['heatpump', 'windowac', 'cooler']],
    ['Ducted system', ['ahu', 'duct', 'register', 'vav']],
    ['Shops and warehouses', ['rtu', 'makeupair', 'unitheater', 'roofexhaust', 'bigfan', 'dock', 'aircurtain']],
    ['Plants and laboratories', ['process', 'processcool', 'fumehood', 'dustcollector']],
    ['Fans and vents', ['ceilfan', 'fan', 'windowfan', 'wallfan', 'bathfan', 'hood', 'housefan', 'exhaust', 'supply']],
    ['Moisture', ['shower', 'humid', 'dehum']],
    ['In the room', ['person', 'range', 'fridge', 'dishwasher', 'washer', 'dryer', 'tv', 'computer', 'light', 'waterheater', 'rack', 'appliance', 'smoke']],
    ['Between storeys', ['well', 'riser']],
    ['Measure', ['sensor']],
  ];
  const DUCT_TIP = 'Duct (J)|Click the front of an air handler (supply) or its back (return), then click point to point to a room. Double-click to finish: the run ends in a register.';
  // tools in the list of things that are not things: their name and tip
  const TOOL_ITEMS = { duct: ['Duct', DUCT_TIP], dock: ['Dock door', 'Dock door|A wide insulated door that rolls up, 9 ft by 10 ft to begin with, for a loading dock. Click a wall, or drag along it to size it. Double-click one later to open or close it.'] };
  function buildPalette() {
    const nav = $('tools');
    // (Simple: one short list under one heading; the groups and their headings are for Advanced)
    nav.append(el('div', 'cap simple-only', 'Put in the room'));
    for (const [cap, ids] of THINGS) {
      const head = el('button', 'cap fold adv', cap); head.type = 'button'; head.dataset.group = cap;
      head.setAttribute('aria-expanded', state.folded[cap] ? 'false' : 'true');
      nav.append(head);
      for (const id of ids) {
        const def = S.DEVICES[id], b = el('button', 'item'); b.type = 'button'; b.dataset.tool = id; b.dataset.group = cap;
        b.dataset.tip = TOOL_ITEMS[id] ? TOOL_ITEMS[id][1] : def.label + (def.key ? ' (' + def.key + ')' : '') + '|' + def.what;
        b.innerHTML = '<svg viewBox="0 0 24 24">' + (ICON[id] || ICON.appliance) + '</svg>';
        b.append(el('span', null, TOOL_ITEMS[id] ? TOOL_ITEMS[id][0] : def.short || def.label));
        b.hidden = !!state.folded[cap];
        if (!SIMPLE_TOOLS.has(id)) b.classList.add('adv');
        nav.append(b);
      }
    }
  }
  // Show each group folded or open, the way state.folded says.
  function applyFolds() {
    for (const n of $('tools').querySelectorAll('[data-group]')) {
      const shut = !!state.folded[n.dataset.group];
      if (n.classList.contains('cap')) n.setAttribute('aria-expanded', shut ? 'false' : 'true'); else n.hidden = shut;
    }
  }
  function foldGroup(cap) { state.folded[cap] = !state.folded[cap]; applyFolds(); savePrefs(); }

  // ---- the tool card: what the picked tool makes and how to use it, written over the picture ----
  const ON_WALL = ['Click a wall', 'or drag along the wall to set its width'];
  const MOUNT_STEPS = {
    over: ['Point at a door, a dock door or an opening: it clicks on over it', 'Click to place it, then set its Width to the door\'s'],
    on: ['Point at a wall: it clicks on, facing the room', 'Click to place it'],
    in: ['Point at a wall: it sets into the wall, facing the room', 'Click to place it'],
    by: ['Click where it goes. Near a wall, it stands against it'],
  };
  const TOOL_HELP = {
    wall: { title: 'Wall', what: 'Air closed in by walls is a room. What new walls are built from is on the right.', steps: ['Click point to point, or drag out one wall', 'Or point the way it goes and type its length', 'Double-click, or press Esc, to stop'], keys: 'Shift: any angle · Alt: fine steps' },
    room: { title: 'Room', what: 'Four walls in one go.', steps: ['Drag a box the size of the room', 'Or type its inside size on the right, then click'], keys: 'Alt: fine steps · Esc cancels' },
    blueprint: { title: 'Blueprint', what: 'A picture of a floor plan laid under the drawing, to trace the walls over.', steps: ['Choose a picture of the plan (on the right)', 'Set its scale: click the two ends of a length you know, type the length', 'Drag the picture so a corner of the building sits on a grid line', 'Pick Wall or Room and trace over it'], keys: 'Esc stops' },
    window: { title: 'Window', what: 'Glass in a wall. It lets the sun in, and heat out faster than the wall does.', steps: ON_WALL, then: 'Double-click one later to open or close it.' },
    door: { title: 'Door', what: 'A door in a wall. Open, it lets air through.', steps: ON_WALL, then: 'Double-click one later to open or close it.' },
    gap: { title: 'Opening', what: 'A way through a wall with no door in it: a doorway, an archway, a pass-through. Air always flows through.', steps: ON_WALL, then: 'Click one later to set its width and its height above the floor.' },
    dock: { title: 'Dock door', what: 'A wide insulated door that rolls up overhead, for a loading dock: 9 ft wide and 10 ft high to begin with. Open, it lets a lot of air through.', steps: ON_WALL, then: 'Double-click one later to open or close it. An Air curtain over it stops part of the air.' },
    vent: { title: 'Vent', what: 'A louvred hole in a wall or roof that lets air through by itself. It is not a fan: for a fan, use Exhaust or Supply.', steps: ON_WALL, then: 'A new vent is open. Double-click one later to shut or open it.' },
    erase: { title: 'Erase', what: 'Removes walls, windows, doors, ducts and things.', steps: ['Click the thing to remove'], keys: 'Ctrl+Z brings it back · Esc cancels' },
    measure: { title: 'Measure', what: 'A tape measure. It changes nothing.', steps: ['Drag from one point to another'], keys: 'It clicks to wall ends · Esc clears it' },
    duct: {
      title: 'Duct', what: 'Carries air between an air handler and the rooms. It runs in the ceiling or the attic.',
      steps: ['Click the front of an air handler (supply) or its back (return)', 'Click your way to a room', 'Double-click to finish: the loose end gets a register'],
      warn: () => (state.scene.devices.some((d) => d.kind === 'ahu') ? '' : 'There is no air handler yet. Place one first (Air handler, under Heat and cool): ducts carry its air.'),
      keys: 'Click on a duct to branch off it · Esc stops',
    },
    supply: { what: 'A grille that blows in air from a system that is not drawn, at the temperature you set. It needs no duct.' },
    exhaust: { what: 'A fan that pulls air out of the room, like a bath fan or a range hood. Set in an outside wall it blows outdoors, and outdoor air comes in elsewhere to replace it.' },
    register: { what: 'The grille at the end of a duct. It does nothing until a duct from an air handler reaches it.', then: 'Drawing a duct puts one at its loose end, so this tool is rarely needed.' },
    ahu: { then: 'Next: click it and use "Run a supply duct", or pick Duct.' },
    heatpump: { then: 'It needs no ducts.' },
    hood: { then: 'Place the Range first, then the hood on the wall over it.' },
    wallfan: { then: 'It blows into the room you point from. Give the air a way back: an open door, or a Vent in the same wall.' },
    windowfan: { then: 'Pointed at from indoors it blows outdoor air in. Turn it round (R, once placed) to blow room air out.' },
    housefan: { then: 'Open a window or two first: it needs a lot of outdoor air to pull in.' },
    rtu: { then: 'It stands on the roof over the spot you click. Next: click it and use "Run a supply duct", or pick Duct.' },
    makeupair: { then: 'Pair it with the exhaust fans: about as much air in as they take out.' },
    roofexhaust: { then: 'It needs as much outdoor air coming in: a Make-up air unit, an open door, or a leaky building.' },
    unitheater: { then: 'Turn it (R) to aim its air down the length of the space.' },
    vav: { then: 'Put one on the duct to each room or zone. The air handler then holds its supply air at a set temperature.', warn: () => ((state.scene.ducts || []).length ? '' : 'It goes on a supply duct: draw an Air handler and its ducts first.') },
    fumehood: { then: 'It takes a lot of air out of the building: give it a Make-up air unit, or see how the rooms\' pressure falls.' },
    dustcollector: { then: 'Add a Smoke source to stand for the dust, and switch to the Smoke layer.' },
    process: { then: 'Set its heat to the electricity the machines draw: nearly all of it ends up as heat.' },
    aircurtain: { then: 'Open the door under it and watch the air through it fall.' },
    bigfan: { warn: () => (state.sim3 ? '' : 'It stirs the air up and down, which flat air cannot show. Set "Air moves" to "In 3D" under Conditions.') },
    bathfan: { then: 'Add a Shower to see the steam it clears.' },
    ceilfan: { warn: () => (state.sim3 ? '' : 'It stirs the air up and down, which flat air cannot show. Set "Air moves" to "In 3D" under Conditions (or use the button in its settings once it is placed).') },
    sensor: { then: 'Its readings appear in the sensor chart at the bottom.' },
    radiant: { then: 'Set its size with Depth and Width once it is placed.' },
    riser: { then: 'Draw a duct to it on this storey, and a duct to the same spot on the storey below: it shows there as a dashed ring.', warn: () => (S.storeyCount(state.scene) < 2 ? 'This building has one storey. Add another with + Storey at the top, and put the riser on the upper one.' : S.storeyNow(state.scene) === 0 ? 'This is the lowest storey: there is nothing under its floor for a duct to go down to. Show the storey above and put the riser there.' : '') },
    well: { then: 'Set its size with Depth and Width once it is placed.', warn: () => (S.storeyCount(state.scene) < 2 ? 'This building has one storey. Add another with + Storey at the top, and put the stairs on the upper one.' : S.storeyNow(state.scene) === 0 ? 'This is the lowest storey: there is nothing under its floor to open into. Show the storey above and put the stairs there.' : '') },
  };
  function refreshToolCard() {
    const card = $('toolCard'), t = state.tool;
    if (t === 'select') { card.hidden = true; return; }
    const def = S.DEVICES[t], help = TOOL_HELP[t] || {}, slice3d = state.view3d && state.scene.mode !== 'plan';
    let steps = help.steps || [], keys = help.keys || 'Esc cancels';
    if (def) {
      const m = S.MOUNT[t];
      steps = state.cutView ? ['Click where it goes: on the line of the cut, at that height'] : slice3d ? ['Click the back of the slice where it goes']
        : S.ON_CEILING[t] ? [state.view3d ? 'Click the spot on the ceiling where it goes' : 'Click where it goes: it is put on the ceiling there'] : m ? MOUNT_STEPS[m] : ['Click where it goes'];
      keys = (state.cutView || slice3d ? '' : 'R turns it · ' + (m ? 'Alt frees it from the wall · ' : '')) + 'Esc cancels';
    }
    card.textContent = '';
    const head = el('div', 'tc-head'), btn = $('tools').querySelector('button[data-tool="' + t + '"]'), svg = btn && btn.querySelector('svg');
    if (svg) head.append(svg.cloneNode(true));
    head.append(el('b', null, def ? def.label : help.title || t));
    card.append(head);
    const what = help.what || (def && def.what);
    if (what) card.append(el('p', 'tc-what', what));
    const ol = el('ol', 'tc-steps');
    for (const s of steps) ol.append(el('li', null, s));
    card.append(ol);
    const warn = help.warn && help.warn();
    if (warn) card.append(el('p', 'tc-warn', warn));
    if (help.then) card.append(el('p', 'tc-then', help.then));
    card.append(el('p', 'tc-keys', keys + (state.view3d && !slice3d ? ' · right-drag slides the view, Ctrl-drag turns it' : '')));
    card.hidden = false;
  }
  // Start a duct at a unit's supply side ('S'), its return side ('R') or a register ('T'), ready to be clicked out to a room.
  function startDuct(d, side) {
    if (!drawsHere()) setShow(mainView());
    const r4 = (v) => Math.round(v * 1e4) / 1e4, pt = S.Ducts.portPoint(d, side), x = r4(pt.x), y = r4(pt.y);
    select(null); setTool('duct');
    app.editor.duct = { x1: x, y1: y, x2: x, y2: y, chain: true, pressed: false, lastDuct: null };
    toast(side === 'T' ? 'Click your way to an air handler: its front for supply, its back for return.' : 'Click your way to a room, then double-click: the loose end gets a register.', 5500);
  }
  function refreshTool() {
    refreshToolCard();
    for (const b of $('tools').querySelectorAll('button')) b.classList.toggle('on', b.dataset.tool === state.tool);
    const slice3d = state.view3d && state.scene.mode !== 'plan';
    $('hint').textContent = slice3d ? 'Drag to turn the slice, right-drag to slide it, roll the wheel to zoom. Click a thing for its settings. With a device picked on the left, click the back of the slice to place it.'
      : state.cutView ? (S.DEVICES[state.tool] ? 'Click to place the ' + S.DEVICES[state.tool].label.toLowerCase() + ' on the line of the cut, at that height. Esc cancels.' : 'The building cut along the dashed line of the floor plan. Drag a thing along the cut or up and down; drag a window or door up or down. Drag empty space to move the view, roll the wheel to zoom.')
        : state.view3d && state.tool === 'select' ? 'Drag a thing to slide it over the floor, its white ball to turn it, its blue arrow to raise or lower it. Drag anything else to turn the view; right-drag slides it, the wheel zooms.'
          : (HINTS[state.tool] || ('Click to place the ' + S.DEVICES[state.tool].label.toLowerCase() + '. Press R first to turn it.')) + (state.view3d ? ' Right-drag slides the view, Ctrl-drag turns it.' : '');
    renderToolOpts();
  }
  // What is on screen: the floor plan, the side view or the 3D view. All three show the same
  // layout. A layout drawn from above has all three (its side view is an upright cut along the
  // dashed line of the plan); one drawn as a side-view slice has the side view and 3D.
  const mainView = () => (state.scene.mode === 'plan' ? 'plan' : 'side');
  function setShow(v) {
    if (v === 'plan' && state.scene.mode !== 'plan') { toast('This layout is a slice drawn from the side, so it has no floor plan. For a building drawn from above, load "Empty floor plan" or a floor-plan example.', 6500); v = state.show === 'plan' ? 'side' : state.show; }
    if (v === '3d' && !window.THREE) { toast('The 3D view is still loading, or this page was opened straight from disk. Open it through "Start Airflow Lab" and try again.', 5000); v = mainView(); }
    state.show = v;
    state.view3d = v === '3d'; state.cutView = v === 'side' && state.scene.mode === 'plan';
    const flat = !state.view3d && !state.cutView;
    $('view').hidden = !flat; $('viewCut').hidden = !state.cutView; $('view3d').hidden = !state.view3d; $('view3dLabels').hidden = !state.view3d;
    {
      // whatever was half drawn in the other view is dropped; the tool stays picked where it can work
      const ed = app.editor;
      if (ed.duct) ed.finishDuct();
      ed.wall = ed.room = ed.opDrag = ed.measure = null; ed.ghost = null; ed.hover = null;
      closeTypeBox(true);
      if (!state.view3d) ed.scaleOverride = 0;
      if ((!drawsHere() && toolNeedsDrawing(state.tool)) || (state.tool === 'blueprint' && !flat)) setTool('select');      // (the blueprint is worked on in the floor plan)
      if (!flat) state.cursor = null;
      state.viewHover = null;
    }
    const r = stage.getBoundingClientRect();
    if (state.view3d) { view3d.dirty = true; view3d.resize(r.width, r.height); }
    if (state.cutView) cutView.resize(r.width, r.height);
    if (flat) renderer.viewChanged();
    refreshTop(); refreshTool(); renderSlice();
  }
  const set3d = (on) => setShow(on ? '3d' : mainView());
  // Walls, openings and ducts are drawn on the floor: in the floor plan or in 3D (a building drawn
  // from above), not in the upright cut of the Side view. Devices can be placed in any view.
  const toolNeedsDrawing = (t) => !(t === 'select' || t === 'erase' || S.DEVICES[t]);
  const drawsHere = () => !state.cutView && !(state.view3d && state.scene.mode !== 'plan');
  function toolPicked(t) {
    if (t === 'blueprint' && state.scene.mode === 'plan' && state.show !== 'plan') { setShow('plan'); return; }
    if (!drawsHere() && toolNeedsDrawing(t)) {
      setShow(mainView());
      toast(state.scene.mode === 'plan' ? 'Walls, windows, doors and ducts are drawn on the floor, so the floor plan is on screen now. (They can be drawn in 3D too.)' : 'Walls, windows and doors are drawn in the side view, so that is on screen now.', 5000);
    }
  }
  function cutChanged() { if (view3d) view3d.dirty = true; }
  function fitAny() { if (state.view3d) view3d.home(); else if (state.cutView) cutView.home(); else fitView(); }
  function setTool(t) {
    if (state.tool === t) return;
    if (t === 'sensor' && !canAddSensor()) return;
    if (t === 'blueprint' && state.scene.mode !== 'plan') { toast('A blueprint goes under a building drawn from above. Load "Empty floor plan" first.', 5000); return; }
    if (state.tool === 'blueprint') endBlueprintScale();
    closeTypeBox(true);
    state.tool = t;
    app.editor.ghost = null; app.editor.hover = null;
    canvas.style.cursor = t === 'select' || t === 'erase' || t === 'blueprint' ? 'default' : 'crosshair';
    refreshTool();
  }
  function setPlaying(p) {
    state.playing = p;
    $('playText').textContent = p ? 'Pause' : 'Play';
    $('btnPlay').classList.toggle('paused', !p);
  }
  const LAYER_HELP = {
    temp: 'Blue is cold, red is hot.',
    speed: 'Dark is still air, bright is fast air.',
    smoke: 'The darker, the thicker the smoke.',
    co2: 'Green is fresh air, red is stuffy.',
    pressure: 'Air is pushed from red (high) toward blue (low). A sealed room is shown against its own average.',
    rh: 'Brown is dry air, blue is damp. At 100% water comes out of the air: on surfaces it shows as blue (water) or white (frost).',
  };
  function refreshLegendHelp() {
    const dark = state.layer === 'smoke' || state.layer === 'pressure' || state.layer === 'rh';
    $('legendHelp').textContent = LAYER_HELP[state.layer] + (state.particles ? ' The ' + (dark ? 'dark' : 'white') + ' streaks are moving air: longer means faster.' : '');
  }
  function setLayer(l) {
    state.layer = l;
    setSeg($('layerChips'), 'layer', l);
    $('rangeRow').style.display = l === 'temp' ? '' : 'none';
    const bar = $('legendBar'), g = bar.getContext('2d'), img = g.createImageData(256, 1);
    new Uint32Array(img.data.buffer).set(window.AirRender.LUT[l]);
    g.putImageData(img, 0, 0);
    $('legendTitle').textContent = 'Colours show: ' + LAYER_LABEL[l].toLowerCase().replace('co₂', 'CO₂');
    refreshLegendHelp();
    renderer.clearTrails();
    savePrefs(); updateReadouts(true);
  }
  function cycleLayer() { const list = state.level === 'simple' ? SIMPLE_LAYERS : LAYERS; setLayer(list[(list.indexOf(state.layer) + 1) % list.length]); }
  function refreshRangeInputs() {
    const k = CONV.temp(), lo = $('rangeLo'), hi = $('rangeHi');
    $('chkAuto').checked = state.range.auto;
    lo.disabled = hi.disabled = state.range.auto;
    const r = state.range.auto ? renderer.range.temp : state.range;
    if (document.activeElement !== lo) lo.value = Math.round(k.to(r.lo));
    if (document.activeElement !== hi) hi.value = Math.round(k.to(r.hi));
  }
  function refreshTop() {
    setSeg($('viewSeg'), 'show', state.show);
    $('viewSeg').querySelector('[data-show="plan"]').disabled = state.scene.mode !== 'plan';
    setSeg($('speedSeg'), 'speed', state.speed);
    setSeg($('unitSeg'), 'units', state.units);
    $('btnUndo').disabled = !undoStack.length; $('btnRedo').disabled = !redoStack.length;
    document.title = state.scene.name + ' – Airflow Lab';
    {
      // the storey shown (floor plans): the storeys from the top down
      const sc = state.scene, box = $('storeyBox'), sel = $('storeySel'), n = S.storeyCount(sc), now = S.storeyNow(sc);
      box.hidden = sc.mode !== 'plan' || (state.level === 'simple' && n < 2);      // (Simple: only a building that has storeys shows which one)
      const want = Array.from({ length: n }, (_, i) => n - 1 - i).map((k) => k + ':' + (n > 1 ? S.storeyName(sc, k) : 'One storey')).join('|');
      if (sel.dataset.list !== want) {
        sel.dataset.list = want; sel.textContent = '';
        for (let k = n - 1; k >= 0; k--) { const o = el('option', null, n > 1 ? S.storeyName(sc, k) : 'One storey'); o.value = String(k); sel.append(o); }
      }
      sel.value = String(now); sel.disabled = n < 2;
      $('btnStorey').disabled = n >= S.STOREYS_MOST;
    }
    {
      // under the Simple / Advanced switch: what each shows, and what this layout has that Simple does not show
      const sc = state.scene, has = [];
      if (S.storeyCount(sc) > 1) has.push('more than one storey');
      if (sc.mode === 'plan' && sc.roof && sc.roof.kind !== 'none') has.push('a roof');
      if ((sc.ducts || []).length) has.push('ducts');
      const one = has.length === 1 && has[0] !== 'ducts';
      const text = state.level !== 'simple' ? 'Everything is shown. Simple keeps to the basics.'
        : 'Just the basics, to try it out. Advanced shows everything: a roof, ducts, storeys, the loads report.'
          + (has.length ? ' This layout has ' + (has.length > 1 ? has.slice(0, -1).join(', ') + ' and ' + has[has.length - 1] : has[0]) + ': switch to Advanced to change ' + (one ? 'it' : 'them') + '.' : '');
      if ($('levelText').textContent !== text) $('levelText').textContent = text;
    }
    fitTop();
  }
  // The top bar holds more in Advanced than in Simple, and a storey's name can be long: it is made tighter a step at
  // a time (the classes t1 to t5, in the style sheet) until nothing in it is cut off. Worked out again only when what
  // it holds or its width has changed.
  const TIGHT = ['t1', 't2', 't3', 't4', 't5'];
  let topKey = '';
  function fitTop() {
    const t = $('topbar');
    const key = [t.clientWidth, state.level, $('storeySel').dataset.list || '', $('storeyBox').hidden, $('clock').textContent.length + $('rate').textContent.length].join('|');
    if (key === topKey) return;
    topKey = key;
    t.classList.remove(...TIGHT);
    for (const c of TIGHT) { if (t.scrollWidth <= t.clientWidth) break; t.classList.add(c); }
  }
  function refreshNote() {
    const sc = state.scene, show = !!sc.note && !state.noteHidden;
    $('note').hidden = !show;
    if (show) { $('noteTitle').textContent = sc.name; $('noteText').textContent = sc.note; }
  }
  // Height of the slice of 3D air that the flat picture, the floor of the 3D view and the sensors show.
  function renderSlice() {
    const row = $('sliceRow'), s3 = state.sim3, sc = state.scene;
    row.textContent = '';
    if (s3) {
      const top = s3.nzR * s3.h;
      numField(row, { label: 'Slice height', conv: CONV.height(), value: Math.min(state.slice, top - 0.05), min: 0.05, max: top - 0.05, slider: true, sliderStep: s3.h / 2, onChange: (v) => { state.slice = v; S3.mirror(s3, state.sim, state.slice); } });
      row.append(el('p', 'hintline', 'With 3D air, the floor plan shows the air at this height. The floor of the 3D view shows the air at the floor. Sensors read at their own height.'));
    }
    if (roofOf()) selectField(row, { label: 'Roof', wide: true, value: state.roofShow, options: [['ghost', 'See-through'], ['solid', 'Shown'], ['off', 'Hidden']], onChange: (v) => { state.roofShow = v; savePrefs(); if (view3d) view3d.dirty = true; } });
    if (sc.mode === 'plan' && state.show !== 'plan') {
      // where the Side view cuts the building
      const c = S.cutOf(sc), span = c.dir === 'x' ? S.sceneH(sc) : S.sceneW(sc);
      selectField(row, { label: 'Side view cut runs', wide: true, value: c.dir, options: [['x', 'Across the page (looking up the plan)'], ['y', 'Down the page (looking right)']], onChange: (v) => { sc.cut = S.defaultCut(sc, v); commit(); cutChanged(); renderSlice(); } });
      numField(row, { label: c.dir === 'x' ? 'Cut, from the top' : 'Cut, from the left', conv: CONV.height(), value: c.at, min: sc.dx / 2, max: span - sc.dx / 2, slider: true, sliderStep: sc.dx, onChange: (v, final) => { sc.cut = { dir: c.dir, at: S.snapCut(sc, v) }; cutChanged(); if (final) commit(); } });
    }
  }
  // the ceiling and floor of every room as the layout has them now (S.roomShells), or nothing of their own before there are rooms
  const ownShells = () => (state.sim && state.sim.rooms && state.scene.mode === 'plan' ? S.roomShells(state.scene, state.sim) : { ceil: [], floor: [], high: [], ownCeil: 0, ownFloor: 0, ownHigh: 0 });
  function refreshAll() { refreshTop(); renderSel(); renderEnv(); refreshRangeInputs(); refreshNote(); renderSlice(); renderLoads(); if (state.tool === 'blueprint' || state.tool === 'room') renderToolOpts(); }

  // "Whole layout" numbers on the right
  const READ_ROWS = [
    ['Rooms', 'rdRooms'], ['Room air, average', 'rdAvg'], ['Heat from devices', 'rdPower'], ['Through walls and glass', 'rdSurf'], ['Through the ceiling', 'rdCeil'], ['Through the floor', 'rdFloor'], ['To the other storeys', 'rdStorey'], ['Air leaks', 'rdLeak'], ['Attic', 'rdAttic'], ['Crawl space', 'rdCrawl'],
    ['Sun on the building', 'rdSun'], ['Fresh air supplied', 'rdFresh'], ['Water on cold surfaces', 'rdWet'], ['Water held by furnishings', 'rdHeld'], ['Snow on the roof', 'rdSnow'], ['Ice on the roof', 'rdIce'], ['Meltwater', 'rdMelt'], ['Electricity, about', 'rdElec'], ['Used since Restart', 'rdKwh'], ['Fastest air', 'rdMax'], ['Time per step', 'rdSolver'],
  ];
  const readEl = {};
  const READ_ADV = ['rdRooms', 'rdCeil', 'rdFloor', 'rdStorey', 'rdLeak', 'rdAttic', 'rdCrawl', 'rdSun', 'rdFresh', 'rdWet', 'rdHeld', 'rdSnow', 'rdIce', 'rdMelt', 'rdKwh', 'rdMax', 'rdSolver'];      // readings Simple leaves out
  for (const [label, id] of READ_ROWS) { const dt = el('dt', null, label), dd = el('dd', null, '–'); readEl[id] = dd; readEl[id + 'L'] = dt; if (READ_ADV.includes(id)) { dt.classList.add('adv'); dd.classList.add('adv'); } $('readings').append(dt, dd); }
  const setRead = (id, text) => { if (readEl[id].textContent !== text) readEl[id].textContent = text; };
  function updateTotals() {
    const sim = state.sim, sc = state.scene;
    let area = 0, vol = 0, surf = 0, sup = 0, n = 0, ceil = 0, floorW = 0, leakW = 0, leakQ = 0, storeyW = 0;
    for (let r = 0; r < (sim.rooms || []).length; r++) {
      if (sim.rooms[r].length < 40) continue;
      const st = roomStats(r);
      area += st.area; vol += st.volume; surf += st.surface - (st.ceilingLoss || 0); ceil += st.ceilingLoss || 0; sup += st.supply; n++;
      floorW += st.floorLoss || 0; leakW += st.leakLoss || 0; leakQ += st.leakFlow || 0;
      storeyW += (st.storeyUp || 0) + (st.storeyDown || 0);
    }
    // through the floors between this storey and the ones above and below it (a building of several storeys)
    const showStorey = n > 0 && sc.mode === 'plan' && S.storeyCount(sc) > 1;
    readEl.rdStorey.hidden = readEl.rdStoreyL.hidden = !showStorey;
    if (showStorey) setRead('rdStorey', Math.abs(storeyW) < 1 ? 'none right now' : (storeyW < 0 ? 'losing ' : 'gaining ') + fmt.heat(Math.abs(storeyW)) + ' through the floors between');
    // through the floor, and the outdoor air that leaks in (shown when the layout has either)
    const showFloor = n > 0 && sc.env.floor && sc.env.floor !== 'none' && sc.mode === 'plan', showLeak = n > 0 && sc.env.leak && sc.env.leak !== 'none';
    readEl.rdFloor.hidden = readEl.rdFloorL.hidden = !showFloor;
    if (showFloor) setRead('rdFloor', Math.abs(floorW) < 1 ? 'none' : (floorW < 0 ? 'losing ' : 'gaining ') + fmt.heat(Math.abs(floorW)));
    readEl.rdLeak.hidden = readEl.rdLeakL.hidden = !showLeak;
    if (showLeak) setRead('rdLeak', !(leakQ > 2e-5) || !(vol > 0) ? 'none right now' : fmt.flow(leakQ) + ' · ' + (leakQ * 3600 / vol).toFixed(2) + ' changes/h · ' + (leakW < 0 ? 'losing ' : 'gaining ') + fmt.heat(Math.abs(leakW)));
    {
      // a crawl space of its own: its air right now
      const cs = crawlSim(), cn = cs ? S.crawlNow(cs) : null;
      readEl.rdCrawl.hidden = readEl.rdCrawlL.hidden = !cn;
      if (cn) setRead('rdCrawl', fmt.temp(cn.T) + ' · ' + Math.round(cn.rh * 100) + ' % humidity' + (cn.ach > 0.05 ? ' · its air changed ' + (cn.ach < 10 ? cn.ach.toFixed(1) : Math.round(cn.ach)) + ' times an hour' : ''));
    }
    const planR = roofOf(), showCeil = sc.mode === 'plan' && n > 0 && Math.abs(ceil) >= 1;
    readEl.rdCeil.hidden = readEl.rdCeilL.hidden = !showCeil;
    if (showCeil) setRead('rdCeil', (ceil < 0 ? 'losing ' : 'gaining ') + fmt.heat(Math.abs(ceil)));
    const atticOn = !!(planR && planR.attic && planR.zones.length);
    readEl.rdAttic.hidden = readEl.rdAtticL.hidden = !atticOn;
    if (atticOn) { let tw = 0, a = 0, q = 0; for (let z = 0; z < planR.zones.length; z++) { tw += planR.zoneT[z] * planR.zones[z].area; a += planR.zones[z].area; q += planR.zones[z].flow; } setRead('rdAttic', fmt.temp(tw / a) + ' · vents ' + fmt.flow(q)); }
    setRead('rdRooms', n ? n + (n === 1 ? ' room · ' : ' rooms · ') + fmt.area(area) + ' · ' + fmt.volume(vol) : 'none closed in yet');
    setRead('rdSurf', !n || Math.abs(surf) < 1 ? '–' : (surf < 0 ? 'losing ' : 'gaining ') + fmt.heat(Math.abs(surf)));
    setRead('rdFresh', sup > 0 && vol > 0 ? fmt.flow(sup) + ' · ' + (sup * 3600 / vol).toFixed(1) + ' changes/h' : n ? 'none' : '–');
    let w = 0;
    for (const d of sc.devices) w += electric(d);
    elecW = w;
    setRead('rdElec', w > 0.5 ? fmt.power(w) + ' · ' + (w / 240).toFixed(1) + ' A at 240 V' : 'nothing drawing power');
    setRead('rdKwh', (energyJ / 3.6e6).toFixed(energyJ > 3.6e7 ? 1 : 3) + ' kWh');
    const sunW = (state.sim3 ? state.sim3.sunPower : (sim.sunPower || 0) * sim.depth) + (planR ? planR.sunW : 0);
    readEl.rdSun.hidden = readEl.rdSunL.hidden = !(sunW > 1);
    if (sunW > 1) setRead('rdSun', fmt.heat(sunW) + ' absorbed');
    const water = (state.sim3 || sim).totalWater(), onSurf = water.surface;
    setRead('rdWet', onSurf > 0.0005 ? fmt.mass(onSurf) : 'none');
    readEl.rdHeld.hidden = readEl.rdHeldL.hidden = !(water.held > 0);
    if (water.held > 0) setRead('rdHeld', fmt.mass(water.held));
    // the roof: only shown where there is a roof with weather on it
    const pt = planR ? planR.totals() : null, env = sc.env;
    const rt = pt ? Object.assign(pt, { columns: pt.cells }) : sim.roofTotals();
    const roofOn = !!rt && rt.columns > 0 && (rt.snow + rt.ice + rt.water + rt.runoff > 0 || env.snowfall > 0 || env.rain > 0 || env.snowStart > 0);
    for (const id of ['rdSnow', 'rdIce', 'rdMelt']) { readEl[id].hidden = !roofOn; readEl[id + 'L'].hidden = !roofOn; }
    if (roofOn) {
      setRead('rdSnow', rt.snowDepth > 0.0005 ? fmt.depth(rt.snowDepth) + ' deep' : 'none');
      setRead('rdIce', rt.maxIce > 0.0002 ? 'up to ' + fmt.depth(rt.maxIce) + ' thick' : 'none');
      setRead('rdMelt', rt.pooled > 0.0005 ? 'pooled ' + fmt.depth(rt.pooled) + ' deep' : rt.runoff > 0.01 ? fmt.mass(rt.runoff) + ' run off so far' : 'none yet');
    }
  }

  // Pop-up beside the pointer: what is under it, what it does, what a click does.
  // (hov: the thing under the pointer, when the Side view or the 3D view has found it)
  function tipRows(c, hov) {
    const sim = state.sim, ed = app.editor, h = hov || ed.hover, erase = state.tool === 'erase';
    const cell = sim.cellAt(c.x, c.y);
    if (!hov && ed.hoverHandle) return [['tip-title', 'Turn it'], ['tip-line', 'Drag around to point it another way. It clicks to every 15°; hold Shift for any angle.']];
    if (h) {
      const o = h.obj;
      if (h.type === 'device') {
        if (o.kind === 'register') {
          const t = registerTerm(o), rows = [['tip-title', registerName(o) + (o.on ? '' : ' (shut)')]];
          if (!t) rows.push(['tip-line', 'No duct reaches it yet. Pick Duct and draw a run from an air handler to it.']);
          else rows.push(['tip-line', (t.tree.side === 'S' ? 'Blowing ' : 'Drawing in ') + fmt.flow(t.Q) + (t.rt && t.rt.temp === t.rt.temp ? ' at ' + fmt.temp(t.rt.temp) : '') + '.']);
          rows.push(['tip-hint', erase ? 'Click to remove it' : 'Click to change it · double-click to ' + (o.on ? 'shut' : 'open') + ' it']);
          return rows;
        }
        const def = S.defOf(o), rows = [['tip-title', (o.kind === 'sensor' ? 'Sensor ' + o.name : def.label) + (o.on ? '' : ' (switched off)')], ['tip-line', def.what]];
        if (o.kind === 'sensor') rows.push(['tip-line', QS.map((q) => fmt.q(q, sensorRead(o, q))).filter((t) => t !== '–').join(' · ')]);
        else {
          const u = o.on ? unitOf(o) : null, v = deviceValue(o);
          if (u) rows.push(['tip-line', unitText(u, o) + (u.sense === u.sense ? ' · room at ' + fmt.temp(u.sense) : '') + '.']);
          const sy = unitSys(o);
          if (sy) rows.push(['tip-line', 'Moving ' + fmt.flow(sy.Q) + ' through its ducts against ' + fmt.press(sy.esp) + '.']);
          else if (v) rows.push(['tip-line', 'Set to ' + v + '.']);
          const w = electric(o);
          if (w > 0.5) rows.push(['tip-line', 'Using about ' + fmt.power(w) + '.']);
        }
        rows.push(['tip-hint', erase ? 'Click to remove it' : o.kind === 'sensor' ? 'Click to rename it · drag to move it' : 'Click to change it · drag the round handle to turn it']);
        return rows;
      }
      if (h.type === 'duct') {
        const e = ductMain(o), kindName = (S.Ducts.DUCT_KINDS[o.kind] || S.Ducts.DUCT_KINDS.metal).label.toLowerCase();
        if (!e) return [['tip-title', 'Duct, not joined to an air handler'], ['tip-line', 'Drag one of its ends onto the front or back of an air handler, or onto a duct that is joined.'], ['tip-hint', erase ? 'Click to remove it' : 'Click to change it · drag an end to move it']];
        const rows = [['tip-title', (e.tree.side === 'S' ? 'Supply duct, ' : 'Return duct, ') + fmt.duct(e.D) + ' ' + kindName], ['tip-line', fmt.flow(e.Q) + ' at ' + fmt.speed(e.v || 0) + (o.damper < 100 ? ' · damper ' + o.damper + '% open' : '')]];
        if (e.rt && e.rt.tin === e.rt.tin) rows.push(['tip-line', 'Air inside ' + fmt.temp(e.rt.tin) + (Math.abs(e.rt.heatW) >= 1 ? ' · ' + fmt.heat(Math.abs(e.rt.heatW)) + (e.rt.heatW > 0 ? ' lost through its skin' : ' picked up') : '')]);
        rows.push(['tip-hint', erase ? 'Click to remove it' : 'Click to change it · drag an end to move it']);
        return rows;
      }
      if (h.type === 'opening') {
        const door = o.kind === 'door', vent = o.kind === 'vent', gap = o.kind === 'gap', rows = [['tip-title', S.openingLabel(o) + (gap ? ', no door' : o.open ? ', open' : vent ? ', shut' : ', closed')]];
        if (o.open) { const a = openingAir(o); rows.push(['tip-line', a ? a.a[0] + ' ' + fmt.flow(a.a[1]) + ' · ' + a.b[0].toLowerCase() + ' ' + fmt.flow(a.b[1]) : 'Air flows through it.']); }
        else rows.push(['tip-line', door ? 'Stops air. Lets a little heat through (' + S.doorOf(o).label.charAt(0).toLowerCase() + S.doorOf(o).label.slice(1) + ', U-factor ' + fmt.uvalue(S.labelU(S.doorOf(o).c)).replace(/^U-/, '') + ').' : vent ? 'Stops air but hardly insulates.' : 'Stops air. Lets heat through faster than the wall (' + (S.GLAZING[o.glazing] || S.GLAZING.double).label.toLowerCase() + (o.u > 0 || o.shgc > 0 ? ', U-factor ' + fmt.uvalue(S.labelU(S.glassOf(o).c)).replace(/^U-/, '') + ', solar heat gain ' + S.glassOf(o).sun.toFixed(2) : '') + ').']);
        rows.push(['tip-hint', erase ? 'Click to remove it' : gap ? 'Click to change its size' : 'Double-click to ' + (o.open ? 'close' : 'open') + ' it']);
        return rows;
      }
      return [['tip-title', (o.layers ? 'A wall built up from layers' : (S.MATERIALS[o.mat] || S.MATERIALS.insulated).label) + ', ' + fmt.thick(o.t)],
        ['tip-line', 'Stops air. Insulation value ' + fmt.rvalue(S.wallR(o)) + (o.layers ? ' (from its layers)' : o.r > 0 ? ' (typed)' : '') + '.' + (cell >= 0 && sim.solid[cell] ? ' Inside the wall here: ' + fmt.temp(sim.T[cell]) + '.' + (sim.wet[cell] > 0.0005 ? (sim.T[cell] < 0 ? ' Frost has formed on it here.' : ' Water has condensed on it here.') : '') : '')],
        ['tip-hint', erase ? 'Click to remove it' : 'Click to change it · drag to move it']];
    }
    if (cell < 0 || sim.solid[cell]) return null;
    // snow, ice or water on the roof under the pointer
    const R = sim.roof;
    if (R) {
      const i = Math.floor(c.x / sim.dx);
      if (i >= 0 && i < sim.nx && R.top[i] >= 0 && R.swe[i] + R.ice[i] + R.water[i] > 0.01) {
        const snowD = R.swe[i] / sim.snowDensity, iceD = R.ice[i] / 917, waterD = R.water[i] / 1000, f = R.top[i];
        if (c.y < R.y[i] + 0.05 && c.y > R.y[i] - (snowD + iceD + waterD) - 0.12) {
          const parts = [];
          if (snowD > 0.0005) parts.push('snow ' + fmt.depth(snowD));
          if (iceD > 0.0001) parts.push('ice ' + fmt.depth(iceD));
          if (waterD > 0.0001) parts.push('water ' + fmt.depth(waterD));
          const doing = sim.pin[f] ? (R.lastE[i] > 0 ? 'The roof under it is warm enough to melt it from below.' : 'Water is freezing onto the cold roof here.') : sim.T[f] < 0 ? 'The roof under it is below freezing (' + fmt.temp(sim.T[f]) + '): meltwater that reaches here freezes.' : 'The roof under it is at ' + fmt.temp(sim.T[f]) + '.';
          return [['tip-title', 'On the roof here'], ['tip-line', parts.join(' · ')], ['tip-line', doing]];
        }
      }
    }
    const where = sim.roomOf ? sim.roomOf[cell] : -1, sp = sim.spd[cell];
    const lawn = where === -2 && sim.tgnd != null && sim.below && sim.below.gz && sim.below.gz[cell] <= 1e-9;      // (beyond a basement's walk-out side: outdoors, level with the floor)
    const rows = [['tip-title', where >= 0 ? 'Room air' : where === -2 ? (lawn ? 'Outdoors, beyond the walk-out side' : sim.tgnd != null ? 'The ground round the basement' : 'Outdoor air') : 'Air in the opening'],
      ['tip-line', lawn ? fmt.temp(sim.tout) + ' outdoors' : fmt.temp(sim.T[cell]) + ' · ' + (sp < 0.03 ? 'still' : 'moving at ' + fmt.speed(sp))]];
    rows.push(['tip-line', 'Humidity ' + Math.round(100 * psy.rhOf(sim.T[cell], sim.hum[cell])) + ' % · dew point ' + fmt.temp(psy.dewPoint(sim.hum[cell]), 0)]);
    if (sim.co2Active) rows.push(['tip-line', 'CO₂ ' + commas(420 + sim.co2[cell]) + ' ppm']);
    if (sim.smokeActive && sim.smoke[cell] > 0.005) rows.push(['tip-line', 'Smoke ' + sim.smoke[cell].toFixed(2) + ' g/m³']);
    if (where >= 0 && !erase) rows.push(['tip-hint', 'Click for this room’s size and airflow']);
    return rows;
  }
  let tipKey = '';
  function updateTip() {
    const tip = $('tip'), ed = app.editor, c = state.cursor;
    let rows = null, at = ed.last && ed.last.p;
    const picking = (state.tool === 'select' || state.tool === 'erase') && $('guide').hidden && $('loads').hidden;
    if (state.view3d || state.cutView) {
      // the Side view and the 3D view say what the pointer is on; the tip is the same one the floor plan gives
      const vh = picking ? state.viewHover : null, sc = state.scene;
      if (vh && vh.handle) rows = vh.handle === 'lift' ? [['tip-title', 'Raise or lower it'], ['tip-line', 'Drag up or down. Its height above the floor is in the panel on the right.']] : [['tip-title', 'Turn it'], ['tip-line', 'Drag around to point it another way. It clicks to every 15°; hold Shift for any angle.']];
      else if (vh) {
        const list = vh.type === 'wall' ? sc.walls : vh.type === 'opening' ? sc.openings : vh.type === 'duct' ? sc.ducts || [] : vh.type === 'device' ? sc.devices : null;
        const obj = list && list.find((o) => o.id === vh.id);
        if (obj) rows = tipRows({ x: obj.x != null ? obj.x : obj.x1 != null ? (obj.x1 + obj.x2) / 2 : 0, y: obj.y != null ? obj.y : obj.y1 != null ? (obj.y1 + obj.y2) / 2 : 0 }, { type: vh.type, obj });
        // (what a drag does is its own in 3D)
        const hint3d = { device: 'Click to change it · drag to slide it over the floor', wall: 'Click to change it · once picked, drag to move it', duct: 'Click to change it · once picked, drag to move it' }[vh.type];
        if (rows && state.view3d && state.tool === 'select' && hint3d) rows = rows.map((r) => (r[0] === 'tip-hint' ? ['tip-hint', hint3d] : r));
      }
      at = vh;
    } else if (c && ed.last && !ed.drag && !ed.pan && picking) rows = tipRows(c);
    if (!rows || !at) { if (!tip.hidden) { tip.hidden = true; tipKey = ''; } return; }
    rows = rows.filter((r) => r && r[1]);
    const key = rows.map((r) => r[1]).join('|');
    if (key !== tipKey) {
      tipKey = key; tip.textContent = '';
      for (const [cls, text] of rows) tip.append(el('div', cls, text));
    }
    tip.hidden = false;
    const p = at, w = tip.offsetWidth, hgt = tip.offsetHeight;
    let x = p.sx + 16, y = p.sy + 18;
    if (x + w > renderer.cssW - 8) x = p.sx - 14 - w;
    if (y + hgt > renderer.cssH - 8) y = p.sy - 12 - hgt;
    tip.style.left = Math.max(4, x) + 'px'; tip.style.top = Math.max(4, y) + 'px';
  }

  // --- a year of weather: energy and cost (season.js) ---
  // The hours of the weather file that gave the design days are held here, not in the layout (an undo step would
  // copy all of them). They are kept between visits in this browser's storage and written into the layout's
  // file beside the numbers, and they count as this layout's year while its design days still name that place.
  const WX_KEY = 'airflowlab.weather.v1';
  const weather = { wx: null, looked: false }, seasonMemo = { key: '', r: null };
  function keepWeather(wx) {
    weather.wx = wx; weather.looked = true; seasonMemo.key = '';
    try { localStorage.setItem(WX_KEY, JSON.stringify(WxFile.packYear(wx))); } catch (e) { try { localStorage.removeItem(WX_KEY); } catch (e2) { /* storage is off */ } }
  }
  function yearFor(place) {
    if (!weather.looked) { weather.looked = true; try { weather.wx = WxFile.unpackYear(JSON.parse(localStorage.getItem(WX_KEY) || 'null')); } catch (e) { weather.wx = null; } }
    return weather.wx && place && weather.wx.place === place ? weather.wx : null;
  }
  // the year's sums for the layout as it stands (worked out again only when the layout, the units or the year change)
  function seasonNow(D) {
    const wx = yearFor(D.place);
    if (!wx) return null;
    const key = lastCommitted + '|' + (us() ? 'us' : 'm') + '|' + wx.n + '|' + wx.place + '|' + state.sim.rooms.length;
    if (seasonMemo.key !== key) { seasonMemo.key = key; seasonMemo.r = Season.season(state.scene, state.sim, D, wx, { us: us() }); }
    return seasonMemo.r;
  }
  function renderYear(body, D) {
    const sc = state.scene, usu = us();
    body.append(el('h2', null, 'A year of weather: energy and cost'));
    if (sc.mode !== 'plan' || !state.sim.rooms.length) {
      const p = el('p', 'small', sc.mode !== 'plan' ? 'The year is worked out for a building drawn from above, not for a side view.' : 'Once there is a closed room, and a weather file is in, its whole year is worked through here.');
      p.id = 'yearNone'; body.append(p);
      return;
    }
    const r = seasonNow(D);
    if (!r) {
      const p = el('p', 'small', D.place ? 'The design days came from the weather file for ' + D.place + ', but its hours are not held in this browser. Choose that file again (the button at the top) to see the year.'
        : 'Choose a weather file (the button at the top) and its whole year is worked through here, hour by hour: what the building needs, what the heating and cooling in the layout draw to give it, and what that costs.');
      p.id = 'yearNone'; body.append(p);
      return;
    }
    const eu = usu ? 'million BTU' : 'kWh', E = (kwh) => (usu ? (kwh * 0.003412142).toFixed(kwh * 0.003412142 < 99.95 ? 1 : 0) : commas(kwh));
    const money = (v) => '$' + (v < 99.995 ? v.toFixed(2) : commas(v)), hours = (h) => (h < 0.5 ? '0' : commas(h));
    const per = (heat, elec) => (elec > 0.05 ? (heat / elec).toFixed(2) : '–');
    const p0 = el('p', 'small', 'The weather file for ' + r.place + ', hour by hour through its year (' + commas(r.hours) + ' hours, ' + fmt.temp(r.meanOut, 0) + ' outdoors on average): what the building needs to stay between '
      + fmt.temp(r.heatTo, 0) + ' and ' + fmt.temp(r.coolTo, 0) + ' (the indoor temperatures of the two design days above' + (r.use.back ? '; between ' + fmt.temp(r.use.backHeat, 0) + ' and ' + fmt.temp(r.use.backCool, 0) + ' while it is empty' : '') + '), and what the heating and cooling in the layout draw to give it.');
    body.append(p0);
    const dy = el('div', 'loads-design'); body.append(dy);
    numField(dy, { label: 'Electricity, for each kWh', unit: '$', step: 0.01, digits: 3, value: D.price, min: 0, max: 10, onChange: (v, final) => { if (final) { const d = Loads.cleanDesign(sc.design); d.price = v; sc.design = d; commit(); } } }).querySelector('input').dataset.k = 'price';
    if (r.plant.gas > 0) numField(dy, { label: 'Gas, for each therm', unit: '$', step: 0.05, digits: 2, value: D.gasPrice, min: 0, max: 50, onChange: (v, final) => { if (final) { const d = Loads.cleanDesign(sc.design); d.gasPrice = v; sc.design = d; commit(); } } }).querySelector('input').dataset.k = 'gasPrice';
    selectField(dy, { label: 'On a mild day', wide: true, value: D.mild, options: [['open', 'Windows are opened: no cooling counted'], ['shut', 'Everything stays shut: the cooling runs']],
      onChange: (v) => { const d = Loads.cleanDesign(sc.design); d.mild = v; sc.design = d; commit(); } }).querySelector('select').dataset.k = 'mild';
    const table = (id, heads, rows) => {
      const wrap = el('div', 'loads-wrap'), t = el('table', 'loads-table'), hr = el('tr'), tb = el('tbody');
      t.id = id;
      heads.forEach((h, i) => hr.append(el('th', i === heads.main ? 'main' : null, h)));
      t.append(el('thead')); t.tHead.append(hr); t.append(tb);
      for (const row of rows) {
        const tr = el('tr', row.all ? 'all' : null);
        row.cells.forEach((v, i) => tr.append(el('td', (i === heads.main ? 'main' : '') + (v === '0' || v === '0.0' || v === '–' || v === '$0.00' ? ' zero' : '') + (row.warn === i ? ' short' : ''), v)));
        tb.append(tr);
      }
      wrap.append(t); body.append(wrap);
    };
    const H = r.heat, C = r.cool, coolNeed = C.need + C.needWet, coolGiven = C.given + C.wet;
    const heads = ['', 'Needed, ' + eu, 'Given, ' + eu, 'Electricity, kWh', 'Heat for each unit of electricity', 'Cost', 'Hours it falls short']; heads.main = 3;
    table('yearTable', heads, [
      { cells: ['Heating', E(H.need), E(H.given), commas(H.elec), per(H.given - H.gas, H.elec), money(r.cost.heat), hours(H.short)], warn: H.short >= 0.5 ? 6 : -1 },
      { cells: ['Cooling', E(coolNeed), E(coolGiven), commas(C.elec), per(coolGiven, C.elec), money(r.cost.cool), hours(C.short)], warn: C.short >= 0.5 ? 6 : -1 },
      { cells: ['Both', '', '', commas(H.elec + C.elec), '', money(r.cost.both), ''], all: true },
    ]);
    {
      const p = el('p', 'sum'); p.id = 'yearSum';
      let t = H.therms > 0.5 ? 'Over the year the heating and cooling draw ' + commas(H.elec + C.elec) + ' kWh of electricity and burn ' + commas(H.therms) + ' therms of gas: ' + money(r.cost.both) + ' in all (' + money(r.price) + ' a kWh, ' + money(r.gasPrice) + ' a therm), about ' + money(r.cost.both / 12) + ' a month. The gas gives ' + Math.round(100 * H.gas / Math.max(H.given, 1e-9)) + '% of the heat, four fifths of what it burns.'
        : 'Over the year the heating and cooling draw ' + commas(H.elec + C.elec) + ' kWh: ' + money(r.cost.both) + ' at ' + money(r.price) + ' a kWh, about ' + money(r.cost.both / 12) + ' a month.';
      if (H.elec > 0.05) t += ' The ' + (H.therms > 0.5 ? 'rest of the ' : '') + 'heating gives ' + per(H.given - H.gas, H.elec) + ' units of heat for each unit of electricity over the year' + (H.backup > 0.05 * H.given && H.pumps > 0 ? ' (the heat pumps ' + per(H.pumps, H.elecPumps) + ', with electric heat making up ' + Math.round(100 * H.backup / H.given) + '% of it one for one)' : '') + '.';
      if (H.peak > 0) t += ' The most heat it needed in any hour was ' + fmt.heat(H.peak) + ', with ' + fmt.temp(H.peakAt, 0) + ' outdoors.';
      if (C.peak > 0) t += ' The most cooling, ' + fmt.heat(C.peak) + ', with ' + fmt.temp(C.peakAt, 0) + ' outdoors.';
      p.textContent = t; body.append(p);
    }
    const notes = [], P = r.plant, plural = (n, one, many) => (n === 1 ? one : many);
    if (r.use.hours !== 'always') notes.push('The building is occupied for ' + commas(r.use.occupied) + ' of the ' + commas(r.hours) + ' hours (People, lights and plugs, above)' + (r.use.back ? ', and its temperatures are set back for ' + commas(r.use.setBack) + ' of them' : '') + '.' + (r.use.ventOff ? ' The ventilation air runs only while it is occupied.' : ''));
    if (r.use.lights > 0.5) notes.push('The lights and plugs counted by the floor area use ' + commas(r.use.lights) + ' kWh a year on those hours (' + money(r.use.costLights) + '). That is not in the sums above, but its heat is: it helps in winter and adds to the cooling in summer.');
    if (r.mild && r.aired >= 0.5) notes.push('On ' + commas(r.aired) + ' hours of the year the rooms would get warmer than ' + fmt.temp(r.coolTo, 0) + ' while it is under ' + fmt.temp(r.airingBelow, 0) + ' outdoors. The windows are taken to be opened then, so no cooling is counted for those hours.');
    if (!P.canHeat && H.need > 0.5) notes.push('No heat pump, gas heat or electric heat in the layout heats it, so no heating is counted: the rooms would be under ' + fmt.temp(r.heatTo, 0) + ' for ' + commas(H.short) + ' hours of the year and fall as low as ' + fmt.temp(H.lowest, 0) + '.');
    else if (H.short >= 0.5) notes.push('The heating cannot keep up for ' + commas(H.short) + ' ' + plural(Math.round(H.short), 'hour', 'hours') + ' of the year: the rooms slip as low as ' + fmt.temp(H.lowest, 0) + '.');
    if (!P.canCool && coolNeed > 0.5) notes.push('No heat pump or air conditioner in the layout cools it, so no cooling is counted: the rooms would be over ' + fmt.temp(r.coolTo, 0) + ' for ' + commas(C.short) + ' hours of the year and reach ' + fmt.temp(C.highest, 0) + '.');
    else if (C.short >= 0.5) notes.push('The cooling cannot keep up for ' + commas(C.short) + ' ' + plural(Math.round(C.short), 'hour', 'hours') + ' of the year: the rooms reach ' + fmt.temp(C.highest, 0) + '.');
    if (P.pumps > P.sheets) notes.push((P.pumps === 1 ? 'The heat pump has' : P.pumps - P.sheets + ' of the ' + P.pumps + ' heat pumps ' + plural(P.pumps - P.sheets, 'has', 'have')) + ' no data sheet, so its electricity goes by a rough rule for a typical unit. Click the unit and fill in its data sheet for its own figures.');
    if (P.wood) notes.push('A wood stove is in the layout. Its heat is not counted here: these sums are for electricity.');
    if (r.equipment > 0.5) notes.push('The equipment switched on in the layout would use ' + commas(r.equipment) + ' kWh a year if it ran all the time (' + money(r.cost.equipment) + '). That is not in the sums above, but its heat is: it helps in winter and adds to the cooling in summer.');
    if (r.crawl) notes.push('The crawl space runs from ' + fmt.temp(r.crawl.low, 0) + ' to ' + fmt.temp(r.crawl.high, 0) + ' through the year (' + fmt.temp(r.crawl.mean, 0) + ' on the average)'
      + (r.crawl.damp >= 0.5 ? ', and its air is at 80% humidity or more for ' + commas(r.crawl.damp) + ' ' + plural(Math.round(r.crawl.damp), 'hour', 'hours') + ': long spells of that grow mould on wood.' : ', and its air stays under 80% humidity.') + ' It is taken to come to rest with each hour\'s weather.');
    for (const n of notes) body.append(el('p', 'small', '• ' + n));
    // month by month
    body.append(el('h2', null, 'The year, month by month'));
    const mh = ['Month', 'Outdoors, mean', 'Heating needed, ' + eu, 'Heating, kWh', 'Cooling needed, ' + eu, 'Cooling, kWh', 'Cost']; mh.main = 6;
    table('yearMonths', mh, r.months.map((m, i) => ({ cells: [WxFile.MONTHS[i], m.tout == null ? '–' : fmt.temp(m.tout, 0), E(m.needHeat), commas(m.elecHeat), E(m.needCool), commas(m.elecCool), money((m.elecHeat + m.elecCool) * r.price + m.gas * 3.6e6 / S.GAS.therm * r.gasPrice)] })));
    // by outdoor temperature
    body.append(el('h2', null, 'The year, by outdoor temperature'));
    const band = (b) => (usu ? Math.round(b.lo * 1.8 + 32) + ' to ' + Math.round(b.hi * 1.8 + 32) + ' °F' : +b.lo.toFixed(1) + ' to ' + +b.hi.toFixed(1) + ' °C');
    const bh = ['Outdoors', 'Hours', 'Heating needed, ' + eu, 'Heating, kWh', 'Heat for each unit of electricity', 'Cooling needed, ' + eu, 'Cooling, kWh', 'Cooling for each unit of electricity']; bh.main = -1;
    table('yearBands', bh, r.bands.map((b) => ({ cells: [band(b), commas(b.hours), E(b.needHeat), commas(b.elecHeat), per(b.heat, b.elecHeat), E(b.needCool), commas(b.elecCool), per(b.cool, b.elecCool)] })));
    body.append(el('p', 'small', 'How the year is worked out: the building is the same shell as in the tables above, with the sun where it stands each hour and the heat of the people and equipment that are switched on. Indoors is one temperature that holds the heat of the rooms\' air and of what is in them'
      + (r.holds > 0 ? ' (this building holds its heat for about ' + (r.holds < 10 ? r.holds.toFixed(1) : Math.round(r.holds)) + ' hours)' : '') + ': it drifts between the two settings and is held at them, so a sunny afternoon carries into the evening. '
      + 'A heat pump counts for heating and for cooling, whichever it is set to now. The heat pumps give what is needed first, then gas heat (four fifths of the gas burned reaches the rooms), and electric heat makes up the rest; a heat pump\'s electricity is what its data sheet says for what it is asked to give that hour at that outdoor temperature, with its turndown and its turns on and off. '
      + 'People, and the lights and plugs counted by the floor area, follow the hours the building is occupied; equipment drawn in the layout is on all year. '
      + 'Left out: defrosting, fans, shade, sun on the roof, rooms at different temperatures, holidays, and how full the building is from hour to hour. Set it beside a real bill before trusting the dollars.'));
  }

  // --- two versions side by side: a layout that was kept, set against the layout as it is (compare.js) ---
  // The kept version is not part of the layout (every undo step would copy it, and it would nest): it lives here,
  // in the browser's storage under its own key, and in a saved file beside the layout as `keptVersion`. It carries
  // the year of weather that counted for it, so a version kept for one place can be set against another place.
  const Compare = window.AirCompare, KEPT_KEY = 'airflowlab.kept.v1';
  const kept = { v: null, looked: false, rev: 0, memo: { key: '', A: null, scene: null } };
  function keptNow() {
    if (!kept.looked) { kept.looked = true; try { kept.v = Compare.cleanKept(JSON.parse(localStorage.getItem(KEPT_KEY) || 'null')); } catch (e) { kept.v = null; } }
    return kept.v;
  }
  // sums: its layout or its weather changed, so its figures are worked out again (a new name or cost leaves them)
  function storeKept(sums) {
    if (sums) kept.rev++;
    try { if (kept.v) localStorage.setItem(KEPT_KEY, JSON.stringify(kept.v)); else localStorage.removeItem(KEPT_KEY); }
    catch (e) { try { localStorage.removeItem(KEPT_KEY); } catch (e2) { /* storage is off */ } }      // (no room for it: it is still kept while this page stays open)
  }
  // the layout as it stands, as a version to keep, with the year of weather that counts for it
  function versionNow(name, other, cost) {
    const wx = yearFor(Loads.cleanDesign(state.scene.design).place);
    return Compare.cleanKept({ name, now: other || '', at: Date.now(), scene: JSON.parse(lastCommitted), year: wx ? WxFile.packYear(wx) : null, cost: cost || 0 });
  }
  function keepVersion() {
    const old = keptNow();
    kept.v = versionNow(old ? old.name : '', old ? old.now : '', old ? old.cost : 0);
    storeKept(true); renderLoads();
    toast('Kept. Change the layout: the two are set side by side at the end of the Loads window.', 4500);
  }
  function forgetVersion() { kept.v = null; kept.looked = true; storeKept(true); renderLoads(); }
  // The two trade places: the kept version becomes the layout, and the layout as it was is kept in its stead, with
  // its own year of weather. Switching again comes back, so nothing is lost; Undo starts afresh, as after opening a
  // file (a step back into the other version's history would leave two copies of one and none of the other).
  function swapVersions() {
    const k = keptNow();
    if (!k) return;
    const mine = versionNow(k.now, k.name, k.cost);      // (their names go with them)
    const year = k.year ? WxFile.unpackYear(k.year) : null;
    kept.v = mine; storeKept(true);
    if (year) keepWeather(year);
    undoStack.length = 0; redoStack.length = 0;
    restore(JSON.stringify(S.normalize(JSON.parse(JSON.stringify(k.scene)))));
    toast('This is now ' + (k.name || 'the version that was kept') + '. The layout as it was is kept' + (mine.name ? ' as ' + mine.name : '') + '.', 4500);
  }
  // the kept version's figures: its own solver object is made for it once, and the sums are held until it changes
  function keptFigures() {
    const k = keptNow();
    if (!k) return null;
    const key = kept.rev + '|' + (us() ? 'us' : 'm');
    if (kept.memo.key !== key) {
      let A = null, sc = null;
      try {
        sc = S.normalize(JSON.parse(JSON.stringify(k.scene)));
        const sim = S.createSim(sc), wx = k.year ? WxFile.unpackYear(k.year) : null;
        A = Compare.figures(sc, sim, wx && wx.place === Loads.cleanDesign(sc.design).place ? wx : null, { us: us() });
      } catch (e) { A = null; }
      kept.memo = { key, A, scene: sc };
    }
    return kept.memo.A ? kept.memo : null;
  }
  function renderCompare(body, rep, D) {
    const sc = state.scene, usu = us(), k = keptNow();
    body.append(el('h2', null, 'Two versions side by side'));
    const none = (text) => { const p = el('p', 'small', text); p.id = 'cmpNone'; body.append(p); };
    const btn = (id, text, title, fn) => { const b = el('button', 'btn', text); b.type = 'button'; b.id = id; b.title = title; b.addEventListener('click', fn); return b; };
    if (sc.mode !== 'plan' || !state.sim.rooms.length) { none(sc.mode !== 'plan' ? 'Two versions are set side by side for a building drawn from above, not for a side view.' : 'Once there is a closed room, a version of the layout can be kept here and set against a changed one.'); return; }
    if (!k) {
      none('Keep the layout as it is now, then change something: the insulation, the windows, a unit, the place. The two are then set side by side here: the two design days, part by part, the year\'s energy and what it costs.');
      const row = el('div', 'loads-from');
      row.append(btn('cmpKeep', 'Keep this layout to compare with', 'Keeps a copy of the layout as it is now, with its design days and its year of weather. Nothing in the layout changes.', keepVersion));
      body.append(row);
      return;
    }
    const K = keptFigures();
    if (!K) {
      none('The kept version could not be worked out.');
      const row = el('div', 'loads-from'); row.append(btn('cmpForget', 'Forget it', 'Drops the kept version.', forgetVersion)); body.append(row);
      return;
    }
    const A = K.A, B = Compare.sheet(rep, seasonNow(D)), nameA = k.name || 'The kept version', calledA = k.name || 'the kept version', nameB = k.now || 'This layout', called = k.now || 'this layout';
    // their names, what the change costs, and the buttons
    {
      const top = el('div', 'loads-design');
      const name = (label, value, hint, key, set) => {
        const id = 'f' + (++fieldSeq), row = el('div', 'field wide'), lab = el('label', null, label), inp = el('input');
        lab.htmlFor = id; inp.type = 'text'; inp.id = id; inp.value = value; inp.maxLength = 60; inp.placeholder = hint; inp.dataset.k = key;
        inp.addEventListener('change', () => { set(inp.value.trim()); storeKept(false); renderLoads(); });
        row.append(lab, inp); top.append(row);
      };
      name('The kept version is called', k.name, 'The kept version', 'cmpName', (v) => { k.name = v; });
      name('This layout is called', k.now, 'This layout', 'cmpNow', (v) => { k.now = v; });
      numField(top, { label: 'What the change costs', unit: '$', step: 100, digits: 0, value: k.cost, min: 0, max: 1e9, onChange: (v, final) => { if (final) { k.cost = v; storeKept(false); renderLoads(); } } }).querySelector('input').dataset.k = 'cmpCost';
      body.append(top);
      const row = el('div', 'loads-from cmp-acts');
      row.append(
        btn('cmpSwap', 'Switch to ' + calledA, 'The two trade places: ' + calledA + ' becomes the layout on the drawing, and the layout as it is now is kept. Switch again to come back.', swapVersions),
        btn('cmpKeep', 'Keep this layout instead', 'Keeps the layout as it is now in place of ' + calledA + '.', keepVersion),
        btn('cmpForget', 'Forget ' + calledA, 'Drops the kept version. The layout on the drawing stays as it is.', forgetVersion),
        el('span', 'small', k.at ? 'Kept ' + new Date(k.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) + '.' : ''));
      body.append(row);
    }
    // what is different between the two
    {
      const money3 = (v) => '$' + v.toFixed(v < 1 ? 3 : 2);
      const diffs = Compare.differences(K.scene, sc, { us: us(), fmt: { temp: (c) => fmt.temp(c, 0), heat: fmt.heat, flow: fmt.flow, len: fmt.len, wind: fmt.wind, money: money3, rvalue: fmt.rvalue, uvalue: fmt.uvalue } }), box = el('div', 'cmp-diff');
      box.id = 'cmpDiff';
      box.append(el('p', 'small', diffs.length ? 'What is different in ' + called + ', set against ' + calledA + ':' : 'Nothing these sums go by is different yet. Change the insulation, the windows, a unit or the place, and it shows here.'));
      if (diffs.length) {
        const ul = el('ul'), most = 14;
        for (const d of diffs.slice(0, most)) ul.append(el('li', null, d.text));
        if (diffs.length > most) ul.append(el('li', null, 'and ' + (diffs.length - most) + ' more'));
        box.append(ul);
      }
      body.append(box);
    }
    // the table: every figure in both, and the change
    const eu = usu ? 'million BTU' : 'kWh', money = (v) => '$' + (Math.abs(v) < 99.995 ? v.toFixed(2) : commas(v));
    const show = (kind, v) => (kind === 'power' ? fmt.heat(v) : kind === 'energy' ? (usu ? (v * 0.003412142).toFixed(v * 0.003412142 < 99.95 ? 1 : 0) : commas(v)) + ' ' + eu
      : kind === 'kwh' ? commas(v) + ' kWh' : kind === 'therms' ? commas(v) + ' therms' : kind === 'money' ? money(v) : commas(v) + ' h');
    const same = (kind, d) => show(kind, Math.abs(d)) === show(kind, 0);
    const pct = (p) => (p == null || Math.abs(p) < 0.5 ? '' : ' (' + (p < 0 ? '−' : '+') + Math.round(Math.abs(p)) + '%)');
    {
      const wrap = el('div', 'loads-wrap'), t = el('table', 'loads-table cmp-table'), hr = el('tr'), tb = el('tbody');
      t.id = 'cmpTable';
      for (const h of ['', nameA, nameB, 'Change']) hr.append(el('th', h === nameB ? 'main' : null, h));
      t.append(el('thead')); t.tHead.append(hr); t.append(tb);
      for (const sec of Compare.rows(A, B)) {
        const head = el('tr', 'cmp-head'), td = el('td', null, sec.title); td.colSpan = 4; head.append(td); head.dataset.sec = sec.key; tb.append(head);
        for (const r of sec.rows) {
          const tr = el('tr', r.all ? 'all' : null), zero = (v) => (show(r.kind, v) === show(r.kind, 0) ? ' zero' : '');
          tr.append(el('td', null, r.label), el('td', zero(r.a).trim() || null, show(r.kind, r.a)), el('td', 'main' + zero(r.b), show(r.kind, r.b)),
            el('td', same(r.kind, r.diff) ? 'zero' : null, same(r.kind, r.diff) ? 'the same' : (r.diff < 0 ? '−' : '+') + show(r.kind, Math.abs(r.diff)) + pct(r.pct)));
          tb.append(tr);
        }
      }
      wrap.append(t); body.append(wrap);
    }
    // what it comes to
    const V = Compare.verdict(A, B, k.cost), hand = 'design days set by hand';
    {
      const p = el('p', 'sum'); p.id = 'cmpSum';
      const by = (c, verb) => (same('power', c.diff) ? verb + ' the same' : verb + ' ' + show('power', Math.abs(c.diff)) + (c.diff < 0 ? ' less' : ' more') + (c.pct != null && Math.abs(c.pct) >= 0.5 ? ' (' + Math.round(Math.abs(c.pct)) + '%)' : ''));
      let t = 'Set against ' + calledA + ', ' + called + ' ' + by(V.heat, 'loses') + ' on the winter design day and ' + by(V.cool, 'gains') + ' on the summer one.';
      if (V.year) {
        const s = V.year.saving;
        t += Math.abs(s) < 0.005 ? ' Over the year the heating and cooling cost the same: ' + money(B.year.cost) + '.'
          : ' Over the year its heating and cooling cost ' + money(Math.abs(s)) + (s > 0 ? ' less' : ' more') + ': ' + money(B.year.cost) + ' against ' + money(A.year.cost) + '.';
      } else if (V.lacks === 'both') t += ' With a weather file in (the button at the top), the year\'s energy and cost of the two are set side by side as well.';
      else if (V.lacks === 'a') t += ' ' + nameA + ' was kept without a year of weather for its place, so only the design days are compared.';
      else t += ' There is no year of weather for the place of ' + called + ', so only the design days are compared.';
      if (V.unlike.includes('place')) t += ' The two are worked out for different places (' + (A.place || hand) + ', and ' + (B.place || hand) + '): each with its own design days' + (V.year ? ' and its own year of weather.' : '.');
      else if (V.unlike.includes('days')) t += ' The two have different design days, so part of the difference is the weather they are sized for.';
      if (V.unlike.includes('prices')) t += ' The two use different prices for electricity or gas.';
      p.textContent = t; body.append(p);
    }
    {
      const p = el('p', 'small'); p.id = 'cmpPay';
      if (!(k.cost > 0)) p.append(el('span', 'screen', 'Type what the change costs, and the years of savings it takes to pay it back are worked out here.'));
      else if (!V.year) p.textContent = 'The change costs ' + money(k.cost) + '. With a year of weather for both versions, the years of savings it takes to pay that back are worked out here.';
      else if (V.payback == null) p.textContent = 'The change costs ' + money(k.cost) + ', and ' + called + ' costs no less to run: its savings never pay that back.';
      else {
        const y = V.payback, years = y < 1 ? Math.max(1, Math.round(y * 12)) + (Math.round(y * 12) <= 1 ? ' month' : ' months') : (y < 10 ? y.toFixed(1) : Math.round(y)) + ' years';
        p.textContent = 'The change costs ' + money(k.cost) + ' and saves ' + money(V.year.saving) + ' a year: paid back in about ' + years + '. (The cost divided by a year\'s saving: no interest, and prices as they are now.)';
      }
      if (p.childNodes.length) body.append(p);
    }
  }

  // --- the loads report: what each room loses and gains on the design days (loads.js) ---
  let loadsRep = null;
  function renderLoads() {
    if ($('loads').hidden) return;
    if (state.dirty) { requestAnimationFrame(renderLoads); return; }      // (the grid is about to be redrawn from the layout: wait for it)
    const body = $('loadsBody'), keep = document.activeElement && document.activeElement.id && body.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    loadsInto(body);
    $('loadsName').textContent = state.scene.name && state.scene.name !== 'Untitled' ? state.scene.name : '';
    if (keep) { const n = body.querySelector('[data-k="' + keep + '"]'); if (n) n.focus(); }
  }
  // The parts of the loads report, put into `body`: the design days, the ventilation air, the two tables and the
  // year. The Loads window shows them as they are; the report to print takes the same and turns the boxes into
  // plain words (plainReport). A sentence that only makes sense on screen is a span with class "screen".
  // What a room can be used as: as the building is, or a use of its own.
  const roomUseOptions = () => [['', 'As the building']].concat(Object.keys(Loads.USE).map((k) => [k, k === 'drawn' ? 'Only what is drawn in it' : Loads.USE[k].label]));
  function loadsInto(body) {
    const sc = state.scene;
    const D = Loads.cleanDesign(sc.design), rep = loadsRep = Loads.report(sc, state.sim, D);
    const screen = (t) => el('span', 'screen', t);
    body.textContent = '';
    const set = (season, key, v) => { const d = Loads.cleanDesign(sc.design); d[season][key] = v; sc.design = d; commit(); };      // (commit draws the report again)
    const field = (parent, season, key, label, conv, min, max) => { const row = numField(parent, { label, conv, value: D[season][key], min, max, onChange: (v, final) => { if (final) set(season, key, v); } }); row.querySelector('input').dataset.k = season + key; };
    const sunConv = () => (us() ? { unit: 'BTU/h·ft²', to: (w) => w / 3.15459, from: (v) => v * 3.15459, step: 10, d: 0 } : plain('W/m²', 50, 0));
    // the design days
    {
      const p = el('p', 'small', 'Worked out from the drawing by hand sums (areas × how well each part insulates × the temperature difference), with the same figures the moving model uses.');
      p.append(screen(' Set the two design days for where the building is: the coldest and the hottest weather it should be sized for.'));
      body.append(p);
    }
    {
      const row = el('div', 'loads-from');
      const btn = el('button', 'btn', 'Take them from a weather file'); btn.type = 'button'; btn.id = 'loadsWx';
      btn.title = 'Choose a weather file (.epw): a year of hourly weather for a place. The design days are worked out from its hours.';
      btn.addEventListener('click', () => $('wxInput').click());
      row.append(btn, el('span', 'small', D.place ? 'Started from the weather file for ' + D.place + '. Any of them can still be changed.'
        : 'A weather file (.epw) holds a year of hourly weather for one place. They are free for nearly anywhere (climate.onebuilding.org has them). Dropping the file on this window works too.'));
      body.append(row);
    }
    body.append(el('h2', null, 'Winter design day'));
    const dw = el('div', 'loads-design'); body.append(dw);
    field(dw, 'heat', 'tout', 'Outdoors', CONV.temp(), -50, 20); field(dw, 'heat', 'tin', 'Indoors', CONV.temp(), 5, 30); field(dw, 'heat', 'wind', 'Wind', CONV.wind(), 0, 20);
    body.append(el('h2', null, 'Summer design day'));
    const ds = el('div', 'loads-design'); body.append(ds);
    field(ds, 'cool', 'tout', 'Outdoors', CONV.temp(), 10, 55); field(ds, 'cool', 'rhOut', 'Outdoor humidity', CONV.pct(), 5, 100);
    field(ds, 'cool', 'tin', 'Indoors', CONV.temp(), 15, 32); field(ds, 'cool', 'rhIn', 'Indoor humidity', CONV.pct(), 20, 80);
    field(ds, 'cool', 'wind', 'Wind', CONV.wind(), 0, 20); field(ds, 'cool', 'sun', 'Sun, full strength', sunConv(), 0, 1200);
    selectField(ds, { label: 'Sun from', value: D.cool.sunFrom, options: Object.keys(S.COMPASS).map((k) => [k, k]), onChange: (v) => set('cool', 'sunFrom', v) });
    field(ds, 'cool', 'sunHeight', 'Sun, height in the sky', plain('°', 5, 0), 3, 87);
    // outdoor air brought in on purpose
    {
      const V = rep.vent, setV = (key, v) => { const d = Loads.cleanDesign(sc.design); d.vent[key] = v; sc.design = d; commit(); };
      body.append(el('h2', null, 'Outdoor air for ventilation'));
      const dv = el('div', 'loads-design'); body.append(dv);
      selectField(dv, { label: 'How much', wide: true, value: V.kind, options: Object.keys(Loads.VENT).map((k) => [k, Loads.VENT[k].label]), onChange: (v) => { const d = Loads.cleanDesign(sc.design); d.vent.kind = v; d.vent.people = null; sc.design = d; commit(); } }).querySelector('select').dataset.k = 'ventkind';
      if (V.person) numField(dv, { label: 'People', unit: '', step: 1, digits: 0, value: Math.round(V.people), min: 0, max: 2000, onChange: (v, final) => { if (final) setV('people', v); } }).querySelector('input').dataset.k = 'ventpeople';
      if (V.kind === 'set') numField(dv, { label: 'Amount', conv: CONV.flow(), value: D.vent.flow, min: 0, max: 50, onChange: (v, final) => { if (final) setV('flow', v); } }).querySelector('input').dataset.k = 'ventflow';
      if (V.kind !== 'none') {
        selectField(dv, { label: 'Brought in', wide: true, value: D.vent.via, options: Object.keys(Loads.VENT_VIA).map((k) => [k, Loads.VENT_VIA[k].label]), onChange: (v) => setV('via', v) }).querySelector('select').dataset.k = 'ventvia';
        if (Loads.VENT_VIA[D.vent.via].heat) numField(dv, { label: 'Heat it hands over', unit: '%', step: 5, digits: 0, value: Math.round(D.vent.keep * 100), min: 0, max: 95, onChange: (v, final) => { if (final) setV('keep', v / 100); } }).querySelector('input').dataset.k = 'ventkeep';
      }
      const p = el('p', 'small'), cfm = (q) => commas(CONV.flow().to(q)) + ' ' + CONV.flow().unit, areaText = us() ? commas(V.area * 10.7639) + ' sq ft' : V.area.toFixed(0) + ' m²';
      const people = (n) => (Math.round(n) === 1 ? '1 person' : commas(Math.round(n)) + ' people');
      if (V.kind === 'none') { p.textContent = 'None is counted: the only outdoor air in the sums is what leaks in. A building where people live or work needs outdoor air brought in on purpose.'; p.append(screen(' Choose what it is used for and it gets its own column below.')); }
      else if (V.kind === 'set') p.textContent = cfm(V.flow) + ' of outdoor air, shared out to the rooms by their floor area and counted on top of the air leaks.';
      else if (V.kind === 'units') p.textContent = V.flow > 0 ? cfm(V.flow) + ' of outdoor air: what the air handlers and rooftop units in the drawing bring in at the least (their Outdoor air setting, of the air they move). It is shared out to the rooms by their floor area and counted on top of the air leaks.'
        : 'No air handler in the drawing brings in outdoor air yet. Pick one, give it ducts, and set its Outdoor air.';
      else {
        const rate = us() ? V.person + ' CFM a person and ' + V.perArea + ' CFM per sq ft' : (V.person * 0.4719474).toFixed(1) + ' L/s a person and ' + (V.perArea * 5.08).toFixed(2) + ' L/s per m²';
        const who = V.own ? people(V.people) + ' (the number set here)' : V.kind === 'home' ? people(V.people) + ' (' + (V.bedrooms ? (V.bedrooms === 1 ? 'the 1 room named as a bedroom' : 'the ' + V.bedrooms + ' rooms named as bedrooms') : 'no room is named as a bedroom yet, so one is taken') + ', plus one)'
          : Loads.VENT[V.kind].density ? people(V.people) + ' (the usual ' + Loads.VENT[V.kind].density + ' for each 1,000 sq ft of this use)' : 'no people (the standard gives no usual head count for this use: type yours)';
        if (!V.uses.length) p.textContent = cfm(V.flow) + ' of outdoor air: ' + rate + ', for ' + who + ' and ' + areaText + ' of floor. It is shared out to the rooms by their floor area and counted on top of the air leaks.';
        else {
          // rooms with a use of their own get the air of that use
          const rateOf = (u) => (us() ? u.person + ' CFM a person and ' + u.perArea + ' CFM per sq ft' : (u.person * 0.4719474).toFixed(1) + ' L/s a person and ' + (u.perArea * 5.08).toFixed(2) + ' L/s per m²');
          const floorOf = (a) => (us() ? commas(a * 10.7639) + ' sq ft' : a.toFixed(0) + ' m²');
          p.textContent = cfm(V.flow) + ' of outdoor air in all. ' + (V.area > 0 ? 'The rooms that go by the building: ' + cfm(V.baseFlow) + ' (' + rate + ', for ' + who + ' and ' + areaText + ' of floor). ' : '')
            + 'The rooms with a use of their own get the air of that use: ' + V.uses.map((u) => u.label.replace(/^A /, 'a ').replace(/^[A-Z]/, (c) => c.toLowerCase()) + ' ' + cfm(u.flow) + ' (' + rateOf(u) + ', for ' + people(u.people).replace(/^0 people$/, 'no people') + ' and ' + floorOf(u.area) + ')').join('; ')
            + '. Each is shared out to its rooms by their floor area and counted on top of the air leaks.';
        }
        if (V.units > 0) p.append(' (The equipment in the drawing brings in ' + cfm(V.units) + ' at the least.)');
        if (!V.own) p.append(screen(' Type a number of people to use your own.'));
        if (V.own) { const back = el('button', 'linkish', 'Use the usual number'); back.type = 'button'; back.addEventListener('click', () => setV('people', null)); p.append(' ', back); }
      }
      if (rep.inside.mixed && !V.person && V.kind !== 'none') p.append(' A room with a use of its own gets the ventilation air of that use only while this is counted by people and floor.');
      body.append(p);
    }
    // people, lights and plugs by the floor area, and the hours the building is occupied
    {
      const I = rep.inside, U = D.use, usu = us(), setU = (key, v) => { const d = Loads.cleanDesign(sc.design); d.use[key] = v; sc.design = d; commit(); };
      const key = (row, k) => { (row.querySelector('select') || row.querySelector('input')).dataset.k = k; return row; };
      body.append(el('h2', null, 'People, lights and plugs'));
      const du = el('div', 'loads-design'); body.append(du);
      key(selectField(du, { label: 'Counted', wide: true, value: U.kind, options: Object.keys(Loads.USE).map((k) => [k, Loads.USE[k].label]),
        onChange: (v) => { const d = Loads.cleanDesign(sc.design); d.use.kind = v; d.use.people = null; d.use.lights = null; d.use.plugs = null; sc.design = d; commit(); } }), 'usekind');
      // (kept in the units they are published in: people for each 1000 sq ft, watts per sq ft)
      const perHead = usu ? { unit: '', to: (v) => v, from: (v) => v, step: 1, d: 1 } : { unit: '', to: (v) => v * 1.07639, from: (v) => v / 1.07639, step: 1, d: 1 };
      const perArea = usu ? { unit: 'W/ft²', to: (v) => v, from: (v) => v, step: 0.05, d: 2 } : { unit: 'W/m²', to: (v) => v * 10.7639, from: (v) => v / 10.7639, step: 0.5, d: 1 };
      const base = I.base, floorText = (a) => (usu ? commas(a * 10.7639) + ' sq ft' : a.toFixed(0) + ' m²'), heads = (n) => (n === 1 ? '1 person' : n ? commas(n) + ' people' : 'No people');
      if (base.on) {
        key(numField(du, { label: usu ? 'People for each 1,000 sq ft' : 'People for each 100 m²', conv: perHead, value: I.density, min: 0, max: 500, onChange: (v, final) => { if (final) setU('people', v); } }), 'usepeople');
        key(numField(du, { label: 'Lights', conv: perArea, value: I.lightsBy, min: 0, max: 20, onChange: (v, final) => { if (final) setU('lights', v); } }), 'uselights');
        key(numField(du, { label: 'Plugs', conv: perArea, value: I.plugsBy, min: 0, max: 50, onChange: (v, final) => { if (final) setU('plugs', v); } }), 'useplugs');
      }
      if (I.on && (I.over.people > 0 || I.over.equipment > 0)) key(selectField(du, { label: 'What is drawn', wide: true, value: U.drawn, options: [['add', 'Counted too: the people and equipment in the layout'], ['skip', 'Left out: these figures cover them']], onChange: (v) => setU('drawn', v) }), 'usedrawn');
      {
        const p = el('p', 'small'), watts = (w) => commas(w) + ' W', one = S.DEVICES.person.defaults;
        p.id = 'useSum';
        if (!base.on) {
          p.textContent = I.drawn.people > 0 || I.drawn.equipment > 0 ? 'What the drawing has switched on: ' + fmt.heat(I.drawn.people) + ' from its people and ' + fmt.heat(I.drawn.equipment) + ' from its equipment.' : 'The drawing has no people and no equipment that gives off heat switched on, so none is counted.';
          if (I.mixed && I.on) p.append(' The rooms with a use of their own (below) are counted by their floor area.');
          else p.append(screen(' For a building whose people and lights are not drawn one by one, choose what it is used for: they are then counted by the floor area.'));
        } else if (I.mixed && !base.rooms.length) p.textContent = 'Every room has a use of its own (below), so nothing goes by these figures.';
        else {
          p.textContent = heads(base.count) + (base.count ? ' (each gives ' + fmt.heat(one.power) + ', and moisture)' : I.kind === 'warehouse' && !I.own.people ? ' (there is no usual head count for a warehouse: type yours)' : '')
            + ', ' + watts(base.lights) + ' of lights and ' + watts(base.plugs) + ' of plugs over ' + floorText(base.area) + ' of floor' + (I.mixed ? ' (the rooms that go by the building)' : '') + ', shared out to the rooms by their floor area.'
            + (I.kind === 'set' ? '' : ' These are usual figures for ' + Loads.USE[I.kind].label.replace(/^A /, 'a ').replace(/^[A-Z]/, (c) => c.toLowerCase()) + ' to begin with; any of them can be typed over.')
            + (I.over.people > 0 || I.over.equipment > 0 ? ' The drawing has ' + fmt.heat(I.over.people + I.over.equipment) + ' of people and equipment switched on as well: ' + (I.skip ? 'left out.' : 'counted too.') : '');
          if (I.kind !== 'set' && (I.own.people || I.own.lights || I.own.plugs)) { const back = el('button', 'linkish', 'Use the usual figures'); back.type = 'button'; back.addEventListener('click', () => { const d = Loads.cleanDesign(sc.design); d.use.people = null; d.use.lights = null; d.use.plugs = null; sc.design = d; commit(); }); p.append(' ', back); }
        }
        body.append(p);
      }
      // room by room: a room can have a use of its own (offices beside a warehouse floor)
      if (rep.rooms.length >= 2) {
        const note = el('p', 'small' + (I.mixed ? '' : ' screen')); note.id = 'useRoomsNote';
        note.textContent = I.mixed ? 'Room by room. A room with a use of its own has the people, lights and plugs of that use for its floor' + (rep.vent.uses.length ? ', and its ventilation air' : '') + '; rooms with the same use and figures share one head count.'
          : 'A room can have a use of its own, such as offices beside a warehouse floor: choose it here, or in the room\'s own panel. Its people, lights and plugs then go by that use, and so does its ventilation air while the building\'s is counted by people and floor.';
        body.append(note);
        const wrap = el('div', 'loads-wrap' + (I.mixed ? '' : ' screen')), t = el('table', 'loads-table use-rooms'), hr = el('tr'), tb = el('tbody'); t.id = 'useRooms';
        for (const h of ['Room', 'Floor, ' + (usu ? 'sq ft' : 'm²'), 'Used as', usu ? 'People for each 1,000 sq ft' : 'People for each 100 m²', 'Lights, ' + perArea.unit, 'Plugs, ' + perArea.unit, 'People', 'Lights and plugs, W', 'Outdoor air, ' + CONV.flow().unit]) hr.append(el('th', null, h));
        t.append(el('thead')); t.tHead.append(hr); t.append(tb);
        const some = (v, d) => String(+v.toFixed(d));
        // (a room of another storey: its use is kept on that storey's plan)
        const storeyOf = (r) => S.storeySims(sc, state.sim)[r.storey || 0];
        const useOf = (r) => { const st = storeyOf(r); return S.roomUse(st.scene, st.sim, r.index); };
        const setUse = (r, use) => { const st = storeyOf(r); S.setRoomUse(st.scene, st.sim, r.index, use); if (!st.live) sc.storeys[st.k].roomTags = st.scene.roomTags; commit(); };
        rep.rooms.forEach((r, i) => {
          const by = I.rooms[i], g = by.group, tr = el('tr'), own = g.ownUse;
          tr.append(el('td', null, r.label || r.name), el('td', null, usu ? commas(r.area * 10.7639) : r.area.toFixed(1)));
          {
            const td = el('td'), sel = el('select'); sel.dataset.k = 'roomuse'; sel.dataset.room = String(r.index); sel.dataset.storey = String(r.storey || 0); sel.setAttribute('aria-label', 'Used as, ' + (r.label || r.name));
            for (const [v, text] of roomUseOptions()) { const op = el('option', null, text); op.value = v; sel.append(op); }
            sel.value = own ? g.kind : '';
            sel.addEventListener('change', () => setUse(r, sel.value ? { kind: sel.value } : null));
            td.append(sel); tr.append(td);
          }
          // its figures: boxes to type over where the room has a use of its own, the building's figures otherwise
          const fig = (k, field, label, conv, value, usual, hi) => {
            const td = el('td');
            if (!own || !g.on) { td.textContent = g.on ? some(conv.to(value), conv.d) : '–'; td.className = 'zero'; tr.append(td); return; }
            const inp = el('input'); inp.type = 'number'; inp.step = conv.step; inp.className = 'num'; inp.dataset.k = k; inp.dataset.room = String(r.index); inp.dataset.storey = String(r.storey || 0); inp.setAttribute('aria-label', label + ', ' + (r.label || r.name));
            const show = (v) => some(conv.to(v), conv.d);
            inp.value = show(value);
            inp.addEventListener('change', () => {
              const raw = parseFloat(inp.value);
              if (!Number.isFinite(raw)) { inp.value = show(value); return; }
              const v = Math.max(0, Math.min(hi, conv.from(raw))), use = Object.assign({}, useOf(r));
              use[field] = show(v) === show(usual) ? null : v;      // (the usual figure typed again is the usual figure)
              setUse(r, use);
            });
            td.append(inp); tr.append(td);
          };
          fig('roompeople', 'people', 'People by the floor area', perHead, g.density, g.usual.people, 500);
          fig('roomlights', 'lights', 'Lights', perArea, g.lightsBy, g.usual.lights, 20);
          fig('roomplugs', 'plugs', 'Plugs', perArea, g.plugsBy, g.usual.plugs, 50);
          const lit = by.lights + by.plugs;
          tr.append(el('td', by.count > 0 ? null : 'zero', by.count > 0 ? some(by.count, 1) : '0'), el('td', lit > 0 ? null : 'zero', commas(lit)), el('td', r.cool.ventFlow > 0 ? null : 'zero', commas(CONV.flow().to(r.cool.ventFlow))));
          tb.append(tr);
        });
        {
          const tr = el('tr', 'all');
          tr.append(el('td', null, 'Whole building'), el('td', null, usu ? commas(rep.area * 10.7639) : rep.area.toFixed(1)), el('td'), el('td'), el('td'), el('td'), el('td', null, String(I.count)), el('td', null, commas(I.lights + I.plugs)), el('td', null, commas(CONV.flow().to(rep.vent.flow))));
          tb.append(tr);
        }
        wrap.append(t); body.append(wrap);
      }
      const dh = el('div', 'loads-design'); body.append(dh);
      key(selectField(dh, { label: 'Occupied', wide: true, value: U.hours, options: Object.keys(Loads.HOURS).map((k) => [k, Loads.HOURS[k].label]), onChange: (v) => setU('hours', v) }), 'usehours');
      if (U.hours === 'set') {
        key(numField(dh, { label: 'From, hour of the day', unit: 'h', step: 1, digits: 0, value: U.from, min: 0, max: 23, onChange: (v, final) => { if (final) setU('from', Math.round(v)); } }), 'usefrom');
        key(numField(dh, { label: 'To, hour of the day', unit: 'h', step: 1, digits: 0, value: U.to, min: 0, max: 24, onChange: (v, final) => { if (final) setU('to', Math.round(v)); } }), 'useto');
        key(selectField(dh, { label: 'On', value: String(U.days), options: [['5', 'Monday to Friday'], ['6', 'Monday to Saturday'], ['7', 'Every day']], onChange: (v) => setU('days', +v) }), 'usedays');
      }
      if (U.hours !== 'always') {
        if (I.on) key(numField(dh, { label: 'Lights and plugs left on when empty', unit: '%', step: 5, digits: 0, value: Math.round(U.idle * 100), min: 0, max: 100, onChange: (v, final) => { if (final) setU('idle', v / 100); } }), 'useidle');
        key(selectField(dh, { label: 'While it is empty', wide: true, value: U.back ? 'yes' : 'no', options: [['no', 'The temperatures stay as they are'], ['yes', 'The temperatures are set back']], onChange: (v) => setU('back', v === 'yes') }), 'useback');
        if (U.back) {
          key(numField(dh, { label: 'Heat to', conv: CONV.temp(), value: U.backHeat, min: 0, max: 30, onChange: (v, final) => { if (final) setU('backHeat', v); } }), 'usebackheat');
          key(numField(dh, { label: 'Cool to', conv: CONV.temp(), value: U.backCool, min: 15, max: 45, onChange: (v, final) => { if (final) setU('backCool', v); } }), 'usebackcool');
        }
        if (rep.vent.flow > 0) key(selectField(dh, { label: 'Ventilation air', wide: true, value: U.air, options: [['always', 'Runs all the time'], ['occupied', 'Runs only while it is occupied']], onChange: (v) => setU('air', v) }), 'useair');
      }
      {
        const p = el('p', 'small'); p.id = 'useHours';
        if (U.hours === 'always') { p.textContent = 'The building is taken as occupied all the time.'; p.append(screen(' Choose its hours, and the year of weather below counts the people only while they are there; the temperatures can be set back while it is empty.')); }
        else {
          let week = 0;
          for (let d = 1; d <= 7; d++) for (let h = 0; h < 24; h++) if (Loads.occupied(U, d, h + 0.5)) week++;
          p.textContent = 'Occupied ' + week + ' of the 168 hours of a week. This goes into the year of weather below: the people' + (I.on ? ', and the lights and plugs counted by the floor area,' : '') + ' are there for those hours'
            + (U.back ? ', and the temperatures go back to the two settings ' + Loads.LEAD + ' hours before people come' : '') + '. The two design days above take the building as full. Equipment drawn in the layout runs all the time. The year is taken to start on a Monday.';
        }
        body.append(p);
      }
    }
    // the two tables
    const hu = us() ? 'BTU/h' : 'W', k = us() ? 3.412142 : 1, round = us() ? 10 : 1;
    const heat = (w) => commas(Math.round(w * k / round) * round), flow = (q) => commas(CONV.flow().to(q));
    const per = (w, a) => (a > 0 ? (us() ? (w * 3.412142 / (a * 10.7639)).toFixed(1) : (w / a).toFixed(0)) : '–');
    const table = (title, cols, season) => {
      body.append(el('h2', null, title));
      const wrap = el('div', 'loads-wrap'), t = el('table', 'loads-table'), hr = el('tr');
      for (const c of cols) { const th = el('th', c.main ? 'main' : null, c.label); hr.append(th); }
      t.append(el('thead')); t.tHead.append(hr);
      const tb = el('tbody'); t.append(tb);
      const line = (name, area, L, can, cls) => {
        const tr = el('tr', cls || null);
        for (const c of cols) {
          const v = c.get(name, area, L, can), td = el('td', (c.main ? 'main' : '') + (v === '0' || v === '–' ? ' zero' : '') + (c.warn && c.warn(L, can) ? ' short' : ''), v);
          tr.append(td);
        }
        tb.append(tr);
      };
      for (const r of rep.rooms) line(r.label || r.name, r.area, r[season], season === 'heat' ? r.canHeat : r.canCool);
      // (each storey's sum, in a building of several)
      if (rep.storeys.length > 1) for (const st of rep.storeys) { const mine = rep.rooms.filter((r) => r.storey === st.k), L = {}; for (const key of Object.keys(rep[season])) L[key] = mine.reduce((a, r) => a + (r[season][key] || 0), 0); line(st.name + ', all of it', st.area, L, mine.reduce((a, r) => a + (season === 'heat' ? r.canHeat : r.canCool), 0), 'all storey'); }
      line('Whole building', rep.area, rep[season], season === 'heat' ? rep.canHeat : rep.canCool, 'all');
      wrap.append(t); body.append(wrap);
    };
    const part = (key, label) => ({ label, get: (n, a, L) => heat(L[key]) });
    const shared = [part('walls', 'Walls'), part('windows', 'Windows'), part('doors', 'Doors'), part('ceiling', 'Ceiling'), part('floor', 'Floor'), part('leaks', 'Air leaks'), part('vent', 'Ventilation air')];
    const first = [{ label: 'Room', get: (n) => n }, { label: 'Floor, ' + (us() ? 'sq ft' : 'm²'), get: (n, a) => (us() ? commas(a * 10.7639) : a.toFixed(1)) }];
    const last = (what) => [{ label: 'Load, ' + hu, main: true, get: (n, a, L) => heat(L.total) }, { label: (us() ? 'BTU/h per sq ft' : 'W per m²'), get: (n, a, L) => per(L.total, a) },
      { label: 'Air to carry it, ' + CONV.flow().unit, get: (n, a, L) => flow(L.flow) }, { label: what + ' there can give, ' + hu, get: (n, a, L, can) => (can > 0 ? heat(can) : '–'), warn: (L, can) => can > 0 && can < 0.98 * L.total }];
    table('Winter: what each room loses, ' + hu, first.concat(shared, last('Heating')), 'heat');
    {
      const H = rep.heat, d = D.heat, p = el('p', 'sum');
      p.textContent = 'With ' + fmt.temp(d.tout, 0) + ' outdoors, ' + fmt.temp(d.tin, 0) + ' indoors and a ' + fmt.wind(d.wind) + ' wind the building loses ' + fmt.heat(H.total) + (rep.area > 0 ? ' (' + per(H.total, rep.area) + (us() ? ' BTU/h per sq ft' : ' W per m²') + ')' : '') + '. '
        + (rep.canHeat > 0 ? 'The heating in the layout can give ' + fmt.heat(rep.canHeat) + ' in that weather: ' + Math.round(100 * rep.canHeat / Math.max(1, H.total)) + '% of it.' : 'There is no heating in the layout yet.');
      body.append(p);
    }
    const summer = shared.concat([part('sunGlass', 'Sun through glass'), part('sunWalls', 'Sun on walls'), part('people', 'People')], rep.inside.on ? [part('lights', 'Lights')] : [], [part('equipment', 'Equipment')]);
    const lastC = last('Cooling'); lastC.splice(1, 0, { label: 'Moisture, ' + hu, get: (n, a, L) => heat(L.latent) });
    table('Summer: what each room gains, ' + hu, first.concat(summer, lastC), 'cool');
    {
      const C = rep.cool, d = D.cool, p = el('p', 'sum'), all = C.total + C.latent;
      p.textContent = 'With ' + fmt.temp(d.tout, 0) + ' and ' + Math.round(d.rhOut) + '% outdoors, ' + fmt.temp(d.tin, 0) + ' and ' + Math.round(d.rhIn) + '% indoors, the building gains ' + fmt.heat(C.total) + ' of heat and ' + fmt.heat(C.latent) + ' as moisture to take out: ' + fmt.heat(all) + ' in all'
        + (us() ? ' (' + (all * 3.412142 / 12000).toFixed(1) + ' tons)' : '') + '. ' + (rep.canCool > 0 ? 'The cooling in the layout can give ' + fmt.heat(rep.canCool) + ' in that weather.' : 'There is no cooling in the layout yet.');
      body.append(p);
    }
    for (const n of rep.notes) body.append(el('p', 'small', '• ' + n));
    if (rep.crawl) {
      // a crawl space of its own on the two design days
      const h = rep.crawl.heat, c = rep.crawl.cool, one = (b) => fmt.temp(b.T, 0) + ' and ' + Math.round(b.rh * 100) + '% humidity' + (b.ach > 0.05 ? ', its air changed ' + b.ach.toFixed(1) + ' times an hour through the vents' : '');
      const p = el('p', 'small', '• The crawl space on the winter day: ' + one(h) + '.' + (c ? ' On the summer day: ' + one(c) + (c.rh >= 0.8 ? '. That is damp enough for mould on wood: outdoor air that warm and humid, cooled by the ground, cannot hold its water.' : '.') : ''));
      p.dataset.k = 'crawlday'; body.append(p);
    }
    body.append(el('p', 'small', '"Air to carry it" is the supply air that brings that much heat at ' + (us() ? '30 °F' : '17 °C') + ' above the room (heating) or takes it away at ' + (us() ? '20 °F' : '11 °C') + ' below it (cooling). '
      + 'A heat pump set from its data sheet is counted at what its sheet says it gives at the design temperature; an air handler is counted in the room it stands in. '
      + 'Ventilation air is taken as coming to every room, with as much going out again, so it adds to the air leaks rather than taking their place. '
      + 'Left out: the heat the building itself stores (a real summer peak is lower for it), sun on the roof, shade, and duct losses.'));
    body.lastChild.append(screen(' Press Play to see the same building as moving air.'));
    renderChoose(body, rep);
    renderYear(body, D);
    renderCompare(body, rep, D);
    return rep;
  }

  // --- choosing the equipment: the loads set against what heats and cools the layout (sizing.js) ---
  const Sizing = window.AirSizing;
  function renderChoose(body, rep) {
    const sc = state.scene, usu = us(), C = Sizing.choose(sc, state.sim, rep.design, rep, { us: usu }), L = C.line;
    const pct = (a, b) => Math.round(100 * a / Math.max(b, 1e-9)) + '%';
    const sizeText = (z) => (z.tons > 0 ? z.tons + (z.tons === 1 ? ' ton' : ' tons') + ' (' + fmt.heat(z.w) + ')' : '–');
    const how = (x) => (x.verdict === 'none' ? '–' : !(x.have > 0) ? 'None in the layout' : x.verdict === 'short' ? 'Short by ' + fmt.heat(x.load - x.have) + ': ' + pct(x.have, x.load) + ' of the load'
      : x.verdict === 'over' ? 'Much more than it needs: ' + pct(x.have, x.load) + ' of the load' : 'About right: ' + pct(x.have, x.load) + ' of the load');
    const table = (id, heads, rows) => {
      const wrap = el('div', 'loads-wrap'), t = el('table', 'loads-table'), hr = el('tr'), tb = el('tbody');
      t.id = id;
      heads.forEach((h, i) => hr.append(el('th', i === 0 ? 'rp-left' : null, h)));
      t.append(el('thead')); t.tHead.append(hr); t.append(tb);
      for (const row of rows) { const tr = el('tr'); row.cells.forEach((v, i) => tr.append(el('td', (v === '–' ? 'zero' : '') + (row.warn === i ? ' short' : ''), v))); tb.append(tr); }
      wrap.append(t); body.append(wrap);
    };
    const head = el('h2', null, 'Choosing the equipment'); head.id = 'chooseHead';
    body.append(head);
    body.append(el('p', 'small', 'What these loads ask for, set against what is in the layout. Sizes are the ones equipment comes in, in tons (12,000 BTU/h each).'));
    table('chooseSize', ['', 'Load on the design day', 'Nearest size at or above it', 'In the layout, in that weather', 'How it compares'], [
      { cells: ['Heating', fmt.heat(C.heat.load), sizeText(C.heat.size), C.heat.have > 0 ? fmt.heat(C.heat.have) : '–', how(C.heat)], warn: C.heat.verdict === 'short' ? 4 : -1 },
      { cells: ['Cooling, with the moisture', fmt.heat(C.cool.load), sizeText(C.cool.size), C.cool.have > 0 ? fmt.heat(C.cool.have) : '–', how(C.cool)], warn: C.cool.verdict === 'short' ? 4 : -1 },
    ]);
    if (C.cool.verdict === 'over') body.append(el('p', 'small', '• Cooling equipment much bigger than its load reaches the setting in short turns, and between them it dries the air poorly: the room ends up cool and clammy. A unit that turns itself down (a heat pump at varying speed) has more room for this than one that only runs on and off.'));
    // the heat pumps against the building's load line
    if (L.pumps > 0 && C.heat.load > 0) {
      const h2 = el('h2', null, 'The heat pumps against the cold'); h2.id = 'chooseLineHead';
      body.append(h2);
      const W = 640, H = 250, ml = 62, mr = 14, mt = 12, mb = 36, pts = L.points, t0 = pts[0].t, t1 = L.tin;
      const top = 1.08 * Math.max(...pts.map((p) => Math.max(p.need, p.all)), 1);
      const X = (t) => ml + (W - ml - mr) * (t - t0) / (t1 - t0), Y = (q) => H - mb - (H - mt - mb) * q / top, n1 = (v) => v.toFixed(1);
      const path = (key) => pts.map((p, i) => (i ? 'L' : 'M') + n1(X(p.t)) + ' ' + n1(Y(p[key]))).join(' ');
      const hc = CONV.heat(), tc = CONV.temp();
      // round steps for the two scales, in the units on screen
      const niceStep = (span, n) => { const raw = span / n, k = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / k; return (m > 5 ? 10 : m > 2 ? 5 : m > 1 ? 2 : 1) * k; };
      let g = '';
      const qs = niceStep(hc.to(top), 4);
      for (let v = 0; v <= hc.to(top) + 1e-9; v += qs) { const y = n1(Y(hc.from(v))); g += `<line x1="${ml}" y1="${y}" x2="${W - mr}" y2="${y}" class="cc-grid"/><text x="${ml - 6}" y="${y}" dy="3.5" text-anchor="end" class="cc-t">${commas(v)}</text>`; }
      const ts = niceStep(tc.to(t1) - tc.to(t0), 7), tFirst = Math.ceil(tc.to(t0) / ts - 1e-9) * ts;
      for (let v = tFirst; v <= tc.to(t1) + 1e-9; v += ts) { const x = n1(X(tc.from(v))); g += `<line x1="${x}" y1="${H - mb}" x2="${x}" y2="${H - mb + 4}" class="cc-axis"/><text x="${x}" y="${H - mb + 16}" text-anchor="middle" class="cc-t">${Math.round(v)}</text>`; }
      g += `<line x1="${ml}" y1="${H - mb}" x2="${W - mr}" y2="${H - mb}" class="cc-axis"/><line x1="${ml}" y1="${mt}" x2="${ml}" y2="${H - mb}" class="cc-axis"/>`;
      g += `<text x="${(ml + W - mr) / 2}" y="${H - 4}" text-anchor="middle" class="cc-t">Outdoors, ${tc.unit}</text><text x="12" y="${(mt + H - mb) / 2}" text-anchor="middle" transform="rotate(-90 12 ${(mt + H - mb) / 2})" class="cc-t">${hc.unit}</text>`;
      const xd = n1(X(L.tdesign));
      g += `<line x1="${xd}" y1="${mt}" x2="${xd}" y2="${H - mb}" class="cc-mark"/><text x="${xd}" y="${mt + 9}" dx="4" class="cc-t">design day</text>`;
      if (L.other > 0) g += `<path d="${path('all')}" class="cc-all"/>`;
      g += `<path d="${path('need')}" class="cc-need"/><path d="${path('pumps')}" class="cc-pumps"/>`;
      if (L.balance != null) { const p = pts.reduce((m, q) => (Math.abs(q.t - L.balance) < Math.abs(m.t - L.balance) ? q : m)), nb = Sizing.loadLine(sc, state.sim, rep.design).need(L.balance); g += `<circle cx="${n1(X(L.balance))}" cy="${n1(Y(nb))}" r="4" class="cc-dot"/><text x="${n1(X(L.balance))}" y="${n1(Y(nb))}" dx="7" dy="-6" class="cc-t">balance point, ${fmt.temp(L.balance, 0)}</text>`; void p; }
      const fig = el('div', 'choose-chart'); fig.id = 'chooseChart';
      fig.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="What the building needs and what the heat pumps give, by outdoor temperature">${g}</svg>`
        + '<div class="cc-key"><span class="k need"></span>The building needs <span class="k pumps"></span>The heat pumps can give' + (L.other > 0 ? ' <span class="k all"></span>With the other heat' : '') + '</div>';
      body.append(fig);
      const p = el('p', 'sum'); p.id = 'chooseSum';
      let t = L.balance == null ? 'The heat pumps give all the building needs down to the winter design temperature of ' + fmt.temp(L.tdesign, 0) + ' and below: at that temperature they can give ' + fmt.heat(L.pumpsAtDesign) + ' for the ' + fmt.heat(C.heat.load) + ' it needs.'
        : 'Down to ' + fmt.temp(L.balance, 0) + ' outdoors (the balance point) the heat pumps give all the building needs. Colder than that they fall short: at the design temperature of ' + fmt.temp(L.tdesign, 0) + ' they give ' + fmt.heat(L.pumpsAtDesign) + ' of the ' + fmt.heat(C.heat.load)
          + ' needed (' + pct(L.pumpsAtDesign, C.heat.load) + '), and ' + fmt.heat(L.backup) + ' has to come from other heat' + (L.other > 0 ? ': the layout has ' + fmt.heat(L.other) + ' of gas and electric heat, ' + (L.other >= L.backup * 0.98 ? 'which covers it.' : 'which leaves ' + fmt.heat(L.backup - L.other) + ' short.') : ', and the layout has none.');
      if (L.sheets < L.pumps) t += ' ' + (L.pumps === 1 ? 'The heat pump has' : L.pumps - L.sheets + ' of the ' + L.pumps + ' heat pumps have') + ' no data sheet, so it is taken to give its size in any weather, which no real one does in the cold: fill in its data sheet (click the unit) for its own line.';
      if (L.gains > 0) t += ' The line counts nothing for the people and equipment, as the winter design day does: with what is switched on in the layout (' + fmt.heat(L.gains) + '), the building needs no heating above ' + fmt.temp(L.tfree, 0) + '.';
      p.textContent = t; body.append(p);
      const rows = pts.filter((q) => q.t < L.tin - 1e-9).map((q) => { const short = q.need - q.all; return { cells: [fmt.temp(q.t, 0) + (Math.abs(q.t - L.tdesign) < 1e-9 ? ' (design day)' : ''), fmt.heat(q.need), fmt.heat(q.pumps), L.other > 0 ? fmt.heat(Math.min(L.other, Math.max(0, q.need - q.pumps))) : '–', short > 0.02 * q.need ? fmt.heat(short) : '–'], warn: short > 0.02 * q.need ? 4 : -1 }; });
      table('chooseLine', ['Outdoors', 'The building needs', 'The heat pumps can give', 'Other heat used', 'Short by'], rows);
    }
    // the air for each room
    if (C.airIn > 0 || C.rooms.some((r) => r.verdict === 'nothing')) {
      const h2 = el('h2', null, 'The air for each room'); h2.id = 'chooseAirHead';
      body.append(h2);
      const say = { right: 'About right', none: '–', own: 'Has a heater or cooler of its own', nothing: 'No supply air and nothing of its own' };
      table('chooseAir', ['Room', 'Air to carry its heating', 'Air to carry its cooling', 'Its registers and units move now', 'How it compares'],
        C.rooms.map((r) => ({ cells: [r.label || r.name, r.airHeat > 0 ? fmt.flow(r.airHeat) : '–', r.airCool > 0 ? fmt.flow(r.airCool) : '–', r.gets > 0 ? fmt.flow(r.gets) : '–',
          r.verdict === 'short' ? 'Short: ' + pct(r.gets, r.air) + ' of what it needs' : r.verdict === 'over' ? 'More than it needs: ' + pct(r.gets, r.air) : say[r.verdict]], warn: r.verdict === 'short' || r.verdict === 'nothing' ? 4 : -1 })));
      body.append(el('p', 'small', 'A room that gets much less air than its load needs runs warm in summer or cool in winter however big the unit is: open its damper, give it a bigger duct, or add a register. One that gets far more is drafty and takes air the others need. The air needed is at the usual supply temperatures ('
        + (usu ? '30 °F' : '17 °C') + ' above the room for heating, ' + (usu ? '20 °F' : '11 °C') + ' below it for cooling); what the registers move is what the ducts give them now, with every box and damper as it stands.'));
    }
  }

  // --- the report to print: the drawing to scale, the equipment, the loads, and what the building is made of (report.js) ---
  // What is chosen at the top of it: the sheet ('auto': the usual one for the units, turned to suit the building; or a
  // key of Report.SHEETS with '-up' or '-side') and a scale that was picked (0: the biggest standard one that fits).
  const Report = window.AirReport, reportOpt = { sheet: 'auto', ratio: 0 };
  function reportFit() {
    const m = /^([a-z0-9]+)-(up|side)$/.exec(reportOpt.sheet);
    return { us: us(), sheet: m && Report.SHEETS[m[1]] ? m[1] : undefined, sideways: m ? m[2] === 'side' : undefined, ratio: reportOpt.ratio || undefined };
  }
  // The Loads window's parts as plain words: each box becomes "name: value", buttons and screen-only sentences go.
  function plainReport(root, D) {
    for (const e of root.querySelectorAll('.screen, .linkish, .loads-from, input[type=range]')) e.remove();
    for (const e of root.querySelectorAll('#yearNone, #cmpNone')) { const h = e.previousElementSibling; if (h && h.tagName === 'H2') h.remove(); e.remove(); }      // (no year of weather: no section for it)
    for (const c of root.querySelectorAll('td select, td input')) c.replaceWith(c.tagName === 'SELECT' ? (c.options[c.selectedIndex] || {}).text || '' : c.value);      // (a choice or a box in a table: its words)
    for (const f of root.querySelectorAll('.field')) {
      const lab = f.querySelector('label'), sel = f.querySelector('select'), inp = f.querySelector('input'), unit = f.querySelector('.unit'), u = unit ? unit.textContent : '';
      if (!sel && inp && inp.type === 'text' && !inp.value) { f.remove(); continue; }      // (a name box left empty says nothing on paper)
      const v = sel ? (sel.options[sel.selectedIndex] || {}).text || '' : inp ? (u === '$' ? '$' + inp.value : inp.value + (u ? (u === '%' || u === '°' ? '' : ' ') + u : '')) : '';
      const row = el('div', 'rp-kv'); row.append(el('span', null, lab ? lab.textContent : ''), el('b', null, v));
      f.replaceWith(row);
    }
    for (const b of root.querySelectorAll('button')) b.remove();
    for (const h of root.querySelectorAll('h2')) { const h3 = el('h3', null, h.textContent); h.replaceWith(h3); }
    for (const e of root.querySelectorAll('[id]')) e.removeAttribute('id');
    for (const e of root.querySelectorAll('[data-k]')) e.removeAttribute('data-k');
    if (D.place) { const first = root.querySelector('h3'); if (first) first.before(el('p', 'small', 'The two design days were started from the weather file for ' + D.place + '.')); }
  }
  function renderReport() {
    if ($('report').hidden) return;
    if (state.dirty) { requestAnimationFrame(renderReport); return; }      // (the grid is about to be redrawn from the layout: wait for it)
    const sc = state.scene, sim = state.sim, sheet = $('rpPaper'), usu = us(), F = Report.formats(usu), plan = sc.mode === 'plan';
    let draw = Report.drawing(sc, sim, reportFit());
    if (reportOpt.ratio && draw.scale.ratio !== reportOpt.ratio) { reportOpt.ratio = 0; draw = Report.drawing(sc, sim, reportFit()); }      // (the scale that was picked does not fit this sheet)
    const fit = draw.fit, box = fit.box, paper = Report.SHEETS[fit.sheet].label + (fit.sideways ? ', sideways' : ', upright');
    // the choices at the top
    {
      const ss = $('rpSheet'), sl = $('rpScale'), opt = (sel, v, t) => { const o = el('option', null, t); o.value = v; sel.append(o); };
      ss.textContent = ''; sl.textContent = '';
      opt(ss, 'auto', 'To suit the building: ' + paper);
      for (const k of Object.keys(Report.SHEETS)) { opt(ss, k + '-side', Report.SHEETS[k].label + ', sideways'); opt(ss, k + '-up', Report.SHEETS[k].label + ', upright'); }
      ss.value = reportOpt.sheet; if (ss.value !== reportOpt.sheet) { reportOpt.sheet = 'auto'; ss.value = 'auto'; }
      opt(sl, '0', 'The biggest that fits: ' + fit.auto.label);
      for (const q of fit.scales) opt(sl, String(q.ratio), q.label);
      sl.value = String(reportOpt.ratio || 0); sl.disabled = !!draw.empty;
    }
    sheet.textContent = '';
    sheet.style.width = box.w + 'mm'; sheet.style.padding = box.margin + 'mm';
    $('rpPage').textContent = '@page { size: ' + box.w + 'mm ' + box.h + 'mm; margin: ' + box.margin + 'mm; }';
    const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    const table = (heads, rows, cls) => {
      const wrap = el('div', 'loads-wrap'), t = el('table', 'loads-table rp-left' + (cls ? ' ' + cls : '')), hr = el('tr'), tb = el('tbody');
      for (const h of heads) hr.append(el('th', h.num ? 'rp-n' : null, h.label));
      t.append(el('thead')); t.tHead.append(hr); t.append(tb);
      for (const r of rows) { const tr = el('tr'); r.forEach((v, i) => tr.append(el('td', (heads[i].num ? 'rp-n' : '') + (heads[i].cls ? ' ' + heads[i].cls : '') + (v === '–' ? ' zero' : ''), v))); tb.append(tr); }
      wrap.append(t); return wrap;
    };
    const some = (v, f) => (v > 0 ? f(v) : '–');

    // the first page: the name, and the drawing to scale (a building of several storeys: a page for each, from the bottom up)
    const sts = plan ? S.storeySims(sc, sim) : [{ k: 0, live: true, name: '' }], many = sts.length > 1, tagsAll = many ? Report.tagged(sc, sim) : null;
    for (const st of sts) {
    const draw1 = st.live ? draw : Report.drawing(st.scene, st.sim, Object.assign(reportFit(), { sheet: fit.sheet, sideways: fit.sideways, tags: tagsAll.filter((q) => q.storey === st.k) }));
    const first = el('div', 'rp-first'), head = el('div', 'rp-head');
    head.append(el('h1', null, sc.name && sc.name !== 'Untitled' ? sc.name : 'Untitled layout'), el('div', 'rp-sub', (plan ? 'Floor plan' : 'Side view') + (many ? ', ' + st.name : '') + (draw1.empty ? '' : ' · scale ' + draw1.scale.label) + ' · ' + today));
    first.append(head);
    if (draw1.empty) first.append(el('p', null, 'Nothing is drawn yet.'));
    else {
      const holder = el('div', 'rp-drawing');
      holder.innerHTML = draw1.svg;      // (report.js builds it from the layout's numbers; every name in it is escaped there)
      first.append(holder, el('p', 'rp-note', 'To scale (' + draw1.scale.label + ') when printed at 100%, "actual size", on ' + paper + '; the scale bar stays right at any size. '
        + 'The sizes along the outside walls are between wall centres. Dashed outlines are overhead: a unit on the roof, a ceiling fan, a door that lifts. Each tag is listed under Equipment.'));
    }
    sheet.append(first);
    }

    // the equipment, by its tags
    const rest = el('div', 'rp-rest'); sheet.append(rest);
    rest.append(el('h2', null, 'Equipment'));
    const eq = Report.equipment(sc, sim, sc.design, usu);
    if (!eq.length) rest.append(el('p', null, 'No heating, cooling or fans are drawn yet.'));
    else {
      rest.append(table([{ label: 'Tag', cls: 'tag' }, { label: 'What it is' }, { label: 'Room' }, { label: 'Heating, ' + F.heatUnit, num: true }, { label: 'Cooling, ' + F.heatUnit, num: true }, { label: 'Air, ' + F.flowUnit, num: true }, { label: 'Set to', num: true }, { label: 'Notes' }],
        eq.map((r) => [r.tag, r.what, r.roomName || '–', some(r.heat, F.heat), some(r.cool, F.heat), some(r.flow, F.flow), r.set || '–', r.notes]), 'rp-equip'));
      rest.append(el('p', 'small', 'Heating and cooling are the most each one can give on the winter and the summer design day below (a heat pump gives less heat the colder it is outdoors). Air is what it moves.'));
    }
    const gains = Report.gains(sc, sim);
    if (gains.length) {
      rest.append(el('h3', null, 'People and things that give off heat'));
      rest.append(table([{ label: 'Room' }, { label: 'What' }, { label: 'How many', num: true }, { label: 'Each, W', num: true }, { label: 'Together, ' + F.heatUnit, num: true }, { label: '' }],
        gains.map((g) => [g.roomName || '–', g.what, String(g.count), commas(g.each), F.heat(g.each * g.count), g.on ? '' : 'switched off: not counted'])));
      rest.append(el('p', 'small', 'Drawn faintly on the plan, without tags. They count in the summer loads while they are switched on.'));
    }

    // the loads: the Loads window's own parts, as plain words
    rest.append(el('h2', null, 'Heating and cooling loads'));
    const loads = el('div', 'rp-loads'); rest.append(loads);
    loadsInto(loads);
    plainReport(loads, Loads.cleanDesign(sc.design));

    // what the building is made of
    rest.append(el('h2', null, 'What the building is made of'));
    const made = Report.constructions(sc, sim, sc.design, usu);
    if (made.walls.length) {
      rest.append(el('h3', null, 'Walls'));
      rest.append(table([{ label: 'Built as' }, { label: 'Thickness', num: true }, { label: 'Insulates', num: true }, { label: 'Length, all of it', num: true }].concat(plan ? [{ label: 'Outside wall, less its windows and doors', num: true }] : []),
        made.walls.map((w) => [w.what, F.thick(w.t), F.rvalue(w.rsi), F.len(w.length)].concat(plan ? [some(w.outside, F.area)] : []))));
    }
    if (made.openings.length) {
      rest.append(el('h3', null, 'Windows, doors and openings'));
      rest.append(table([{ label: 'What' }, { label: 'Wide', num: true }, { label: 'High', num: true }, { label: 'How many', num: true }, { label: 'Passes heat at', num: true }, { label: 'Of the sun, lets in', num: true }],
        made.openings.map((o) => [o.what, F.len(o.w), plan ? F.len(o.h) : '–', String(o.count), o.u == null ? '–' : F.uvalue(o.u), o.shgc == null ? '–' : Math.round(o.shgc * 100) + '%'])));
    }
    {
      const dl = el('dl', 'rp-facts');
      for (const [k, v] of made.facts) dl.append(el('dt', null, k), el('dd', null, v));
      rest.append(dl);
      rest.append(el('p', 'small', 'A wall\'s "Insulates" figure is the whole wall, framing included, without the still air on its two faces. "Passes heat at" is the whole window or door with that air, in the winter design day\'s wind.'));
    }
    rest.append(el('p', 'rp-foot', 'Made with Airflow Lab ' + $('appVersion').textContent + ' on ' + today + '. The numbers are worked out from the drawing by a simplified model, with what is listed above left out: have them checked before equipment is bought on them.'));
  }
  // (closing it goes back to the Loads window it was opened from)
  function showReport(show) {
    $('report').hidden = !show;
    document.body.classList.toggle('rp-open', !!show);
    if (show) { renderReport(); $('report').querySelector('.report-scroll').scrollTop = 0; $('rpPrint').focus({ preventScroll: true }); }
    else { $('rpPaper').textContent = ''; $('rpPage').textContent = ''; }
  }
  // A weather file chosen or dropped: the design days are worked out of its hours and put in the report.
  function designFromFile(file) {
    if (!file) return;
    if (file.size > 40e6) { toast('That file is too big to be a weather file.', 5000); return; }
    const rd = new FileReader();
    rd.onerror = () => toast('That file could not be read.', 5000);
    rd.onload = () => {
      const text = String(rd.result);
      if (!/^\s*LOCATION\s*,/i.test(text.slice(0, 200))) {
        toast(/\.zip$/i.test(file.name) || text.startsWith('PK') ? 'That is a zip file. Open it and choose the file ending in .epw that is inside.' : 'That is not an EPW weather file. Choose the file ending in .epw.', 7000);
        return;
      }
      const wx = WxFile.parseEpw(text);
      if (wx.error) { toast(wx.error, 7000); return; }
      keepWeather(wx);      // (its hours stay, for the year's sums)
      const dd = WxFile.designDays(wx), d = Loads.cleanDesign(state.scene.design);
      Object.assign(d.heat, dd.heat); Object.assign(d.cool, dd.cool); d.place = dd.place;
      state.scene.design = Loads.cleanDesign(d);
      commit(); showLoads(true);
      const f = state.scene.design;
      toast('Design days for ' + dd.place + ': ' + fmt.temp(f.heat.tout, 0) + ' in winter, ' + fmt.temp(f.cool.tout, 0) + ' and ' + Math.round(f.cool.rhOut) + '% in summer (' + (dd.how.published ? 'the figures published in the file' : 'worked out from its ' + commas(dd.how.hours) + ' hours') + ').', 9000);
    };
    rd.readAsText(file);
  }
  function showLoads(show) {
    $('loads').hidden = !show;
    if (show) { renderLoads(); $('loads').querySelector('.loads-card').scrollTop = 0; $('loadsClose').focus({ preventScroll: true }); }
  }

  // The Guide: a list of topics on the left, one topic shown at a time. The topics are sections in index.html; the
  // ones for Advanced carry `adv`, so Simple has a short guide. It opens where it was left.
  const guide = { topic: 'start' };
  const guideTopics = () => Array.from($('guidePages').children).filter((s) => state.level !== 'simple' || !s.classList.contains('adv'));
  function showTopic(id) {
    const list = guideTopics(), now = list.find((s) => s.dataset.topic === id) || list[0], i = list.indexOf(now), next = list[i + 1];
    guide.topic = now.dataset.topic;
    for (const s of $('guidePages').children) s.hidden = s !== now;
    for (const b of $('guideNav').querySelectorAll('button[data-topic]')) {
      const on = b.dataset.topic === guide.topic;
      b.classList.toggle('on', on);
      if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    }
    $('guidePrev').disabled = i === 0;
    $('guideNext').hidden = !next;
    if (next) $('guideNext').textContent = 'Next: ' + next.dataset.title;
    $('guideMore').textContent = ($('guidePages').children.length - list.length) + ' more topics in Advanced';
    $('guidePages').scrollTop = 0;
  }
  function stepTopic(by) { const list = guideTopics(), i = list.findIndex((s) => s.dataset.topic === guide.topic) + by; if (list[i]) showTopic(list[i].dataset.topic); }
  function showGuide(show) {
    $('guide').hidden = !show;
    if (show) { showTopic(guide.topic); $('guideClose').focus({ preventScroll: true }); }
    else { try { localStorage.setItem(GUIDE_KEY, '1'); } catch (e) { /* ignore */ } }
  }

  function updateReadouts(force) {
    const sim = state.sim; if (!sim) return;
    const now = performance.now();
    if (!force && now - lastReadout < 250) return;
    lastReadout = now;
    $('clock').textContent = fmt.time(sim.time);
    $('rate').textContent = state.playing ? (rateEma < 10 ? rateEma.toFixed(1) : commas(rateEma)) + '×' : 'paused';
    fitTop();      // (a clock that has grown by a digit can need the room)
    const avg = roomAverage(sim);
    readEl.rdAvgL.textContent = avg.enclosed ? 'Room air, average' : 'All air, average';
    setRead('rdAvg', fmt.temp(avg.value));
    setRead('rdPower', fmt.heat(sim.totalPower || 0));
    setRead('rdMax', fmt.speed(sim.stats.maxSpeed));
    const g3 = state.sim3 && state.sim3.gpu && !state.sim3.gpu.lost ? state.sim3.gpu : null;
    setRead('rdSolver', state.ff ? 'jumping ' + fmt.time(ff.dt) + ' at a time' : stepMsEma.toFixed(1) + ' ms' + (g3 ? ' · graphics card, ' + g3.stats.sweeps + ' sweeps' : state.sim3 ? ' · processor' : ''));
    readEl.rdSolverL.textContent = state.ff ? 'Fast-forward' : 'Time per step';
    if (force || now - lastTotals > 600) { lastTotals = now; updateTotals(); }
    if (liveSel) liveSel();
    // legend
    const r = renderer.legendRange(state.layer), l = state.layer;
    const f = l === 'temp' ? (v) => fmt.temp(v) : l === 'speed' ? (v) => fmt.speed(v) : l === 'smoke' ? (v) => v.toFixed(2) + ' g/m³' : l === 'co2' ? (v) => Math.round(v) + ' ppm' : l === 'rh' ? (v) => Math.round(v) + ' %' : (v) => v.toFixed(2) + ' Pa';
    // (outdoor air beyond a scale set by the rooms takes the end colour)
    const offLo = l === 'temp' && state.range.auto && renderer.rangeIndoor && sim.tout < r.lo - 0.5, offHi = l === 'temp' && state.range.auto && renderer.rangeIndoor && sim.tout > r.hi + 0.5;
    $('legendLo').textContent = (offLo ? '≤ ' : '') + f(r.lo); $('legendHi').textContent = (l === 'smoke' || l === 'co2' || offHi ? '≥ ' : '') + f(r.hi);
    $('legendMid').textContent = l === 'smoke' ? '' : f((r.lo + r.hi) / 2);
    if (state.range.auto && l === 'temp') refreshRangeInputs();
    // under the cursor
    const c = state.cursor, probe = $('probe');
    const cell = c ? sim.cellAt(c.x, c.y) : -1;
    if (cell < 0) probe.textContent = '';
    else if (sim.solid[cell]) probe.textContent = S.TAGS[sim.tag[cell]] + ' · ' + fmt.temp(sim.T[cell]);
    else {
      let s = fmt.temp(sim.T[cell]) + ' · ' + fmt.speed(sim.spd[cell]) + ' · ' + Math.round(100 * psy.rhOf(sim.T[cell], sim.hum[cell])) + ' % RH';
      if (sim.co2Active) s += ' · CO₂ ' + commas(420 + sim.co2[cell]) + ' ppm';
      if (sim.smokeActive) s += ' · smoke ' + sim.smoke[cell].toFixed(2) + ' g/m³';
      probe.textContent = fmt.len(c.x) + ', ' + fmt.len(c.y) + ' · ' + s;
    }
    if (!Number.isFinite(sim.stats.maxSpeed) || sim.stats.maxSpeed > 150) {
      resetSim(); toast('The simulation ran away and was restarted. Try gentler settings.', 5000);
    }
  }

  // --- a blueprint under the drawing, and sizes that are typed ------------------
  // The picture of a floor plan that walls are traced over. Where it lies and how big it is are in the layout
  // (scene.blueprint: moving it can be undone, and it is saved with the layout). The picture itself is held here,
  // written into the layout's file beside the numbers, and kept between visits in this browser's storage when it fits.
  const BP_KEY = 'airflowlab.blueprint.v1', BP_MAX = 2600;
  const blueprint = {
    img: null, id: '', src: '', lightImg: null,
    // the same picture with dark and light swapped, so the lines of a drawing on white paper show light
    light() {
      if (!this.lightImg) {
        const c = document.createElement('canvas'); c.width = this.img.width; c.height = this.img.height;
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.globalCompositeOperation = 'difference'; g.drawImage(this.img, 0, 0);
        this.lightImg = c;
      }
      return this.lightImg;
    },
  };
  const blueprintShown = () => { const b = state.scene.blueprint; return !!(b && blueprint.img && blueprint.id === b.id); };
  // A picture as a canvas on white, no bigger than BP_MAX pixels on its long side.
  function pictureToCanvas(im) {
    const w0 = im.naturalWidth || im.width, h0 = im.naturalHeight || im.height;
    if (!(w0 > 0 && h0 > 0)) return null;
    const k = Math.min(1, BP_MAX / Math.max(w0, h0)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, c.width, c.height);
    return c;
  }
  function loadPicture(src, done) { const im = new Image(); im.onload = () => done(pictureToCanvas(im)); im.onerror = () => done(null); im.src = src; }
  function storeBlueprint() {
    try { localStorage.setItem(BP_KEY, JSON.stringify({ id: blueprint.id, src: blueprint.src })); return true; }
    catch (e) { try { localStorage.removeItem(BP_KEY); } catch (e2) { /* storage is off */ } return false; }
  }
  function holdPicture(c, id, src) { blueprint.img = c; blueprint.lightImg = null; blueprint.id = id; blueprint.src = src; if (view3d) view3d.dirty = true; }
  // A picture the user chose (a file, one dropped on the page, or one from the clipboard) becomes the blueprint.
  function newBlueprint(file) {
    if (state.scene.mode !== 'plan') { toast('A blueprint goes under a building drawn from above. Load "Empty floor plan" first.', 5000); return; }
    if (!file || !/^image\//.test(file.type)) {
      toast(file && /pdf/i.test(file.type + ' ' + file.name) ? 'A PDF cannot be read here yet. Save the page as a picture (PNG or JPG), or take a screenshot of it, and choose that.' : 'That is not a picture. Choose a PNG or JPG of the floor plan.', 7000);
      return;
    }
    const rd = new FileReader();
    rd.onload = () => loadPicture(String(rd.result), (c) => {
      if (!c) { toast('That picture could not be read.', 4000); return; }
      const old = state.scene.blueprint, back = old && !blueprintShown() && old.pw === c.width && old.ph === c.height;
      const id = back ? old.id : 'b' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      holdPicture(c, id, c.toDataURL('image/jpeg', 0.85));
      if (!back) S.placeBlueprint(state.scene, id, c.width, c.height);      // (a picture found again goes back where it was)
      commit();
      const kept = storeBlueprint();
      if (state.show !== 'plan') setShow('plan');
      app.editor.cancel(true); setTool('blueprint');
      if (!back) startBlueprintScale();
      renderToolOpts();
      toast((back ? 'The picture is back where it was.' : 'Now set its scale: click the two ends of a length you know (a wall with its size written on it), then type that length.')
        + (kept ? '' : ' The picture is too big for this browser to keep between visits: save the layout to a file to keep it.'), 9000);
    });
    rd.readAsDataURL(file);
  }
  // After a layout is loaded: find the picture that goes with it. It came in the file, or is already held, or is in
  // this browser's storage. When none of those has it, its place is kept and nothing is drawn.
  function adoptBlueprint(src) {
    const b = state.scene.blueprint;
    if (!b) return;
    if (!src && blueprint.img && blueprint.id === b.id) return;
    if (!src) { try { const st = JSON.parse(localStorage.getItem(BP_KEY) || 'null'); if (st && st.id === b.id && typeof st.src === 'string') src = st.src; } catch (e) { /* ignore */ } }
    if (!src) return;
    const id = b.id;
    loadPicture(src, (c) => {
      if (!c || !state.scene.blueprint || state.scene.blueprint.id !== id) return;
      holdPicture(c, id, src); storeBlueprint();
      if (state.tool === 'blueprint') renderToolOpts();
    });
  }
  function removeBlueprint() { delete state.scene.blueprint; endBlueprintScale(); commit(); renderToolOpts(); }
  function turnBlueprint() { const b = state.scene.blueprint; if (!b) return; b.rot = (b.rot + 90) % 360; commit(); renderToolOpts(); }
  function startBlueprintScale() {
    if (!blueprintShown()) return;
    state.bpScale = true; app.editor.bpPts = null; app.editor.ghost = null;
    renderToolOpts();
  }
  function endBlueprintScale() {
    if (!state.bpScale && !app.editor.bpPts) return;
    state.bpScale = false; app.editor.bpPts = null; app.editor.ghost = null;
    closeTypeBox(false);
    if (state.tool === 'blueprint') renderToolOpts();
  }
  // The two points are clicked: ask how far apart they really are, and resize the picture to match.
  function askBlueprintScale(q) {
    const v = state.view, r = canvas.getBoundingClientRect(), s = stage.getBoundingClientRect();
    askLength('How long is that really?', (q.x2 - v.x) * v.scale + r.left - s.left, (q.y2 - v.y) * v.scale + r.top - s.top, '', (m) => {
      if (!S.scaleBlueprint(state.scene, q.x1, q.y1, q.x2, q.y2, m)) return 'That length does not work here. Try another.';
      commit(); endBlueprintScale();
      const b = state.scene.blueprint, sc = state.scene, bw = b.rot % 180 ? b.ph * b.mpp : b.pw * b.mpp, bh = b.rot % 180 ? b.pw * b.mpp : b.ph * b.mpp;
      const big = bw > S.sceneW(sc) + 1e-6 || bh > S.sceneH(sc) + 1e-6;
      toast('The picture is to scale now: ' + fmt.len(bw) + ' by ' + fmt.len(bh) + '. '
        + (big ? (S.fieldOf(sc) === 'x6' || sc.mode === 'section' && S.isLarge(sc) ? 'It is bigger than the field: only the part on the field can be traced.' : 'It is bigger than the field: set Field to a bigger one under Conditions.') + ' ' : '')
        + 'Drag it so a corner of the building sits on a grid line, then pick Wall or Room and trace over it.', 10000);
    }, () => { if (app.editor.bpPts === q) { app.editor.bpPts = null; app.editor.ghost = null; } });      // (a click elsewhere has already started a new pair of points: leave those)
  }
  async function pasteBlueprint() {
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const type = it.types.find((t) => /^image\//.test(t));
        if (type) { newBlueprint(new File([await it.getType(type)], 'clipboard', { type })); return; }
      }
      toast('There is no picture on the clipboard. Copy a picture, or take a screenshot, first.', 5000);
    } catch (e) { toast('The browser did not let the page read the clipboard. Save the picture to a file and choose it instead.', 6000); }
  }

  // A small box on the picture for typing a length. done(metres) may return a sentence saying why that length will
  // not do, and the box then stays open; cancel() is called when it is closed without an answer.
  let typeDone = null, typeCancel = null;
  const mouse = { x: 0, y: 0 };
  window.addEventListener('pointermove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; }, true);
  function askLength(label, x, y, first, done, cancel) {
    const box = $('typeBox'), inp = $('typeIn');
    closeTypeBox(true);
    $('typeLab').textContent = label;
    $('typeHint').textContent = us() ? 'such as 12\' 6" or 12.5 (feet), then Enter' : 'such as 3.8 or 380 cm, then Enter';
    $('typeHint').classList.remove('bad');
    box.hidden = false;
    const s = stage.getBoundingClientRect();
    box.style.left = Math.max(8, Math.min(s.width - box.offsetWidth - 8, x + 14)) + 'px';
    box.style.top = Math.max(8, Math.min(s.height - box.offsetHeight - 8, y + 14)) + 'px';
    inp.value = first || ''; typeDone = done; typeCancel = cancel || null;
    const aim = () => { if (box.hidden || typeDone !== done) return; inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); };
    aim(); setTimeout(aim, 0);      // (again after the click that opened it has finished: a press on the drawing takes the pointer's place away)
  }
  function closeTypeBox(cancelled) {
    const box = $('typeBox');
    if (box.hidden) return;
    box.hidden = true;
    const c = typeCancel; typeDone = typeCancel = null;
    if (cancelled && c) c();
  }
  $('typeIn').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeTypeBox(true); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault(); e.stopPropagation();
    const m = S.parseLen($('typeIn').value, us()), hint = $('typeHint'), done = typeDone;
    let err = m > 0 ? null : 'That is not a length. Try ' + (us() ? '12\' 6" or 12.5' : '3.8 or 380 cm') + '.';
    if (!err && done) err = done(m);
    if (typeof err === 'string') { hint.textContent = err; hint.classList.add('bad'); $('typeIn').select(); } else closeTypeBox(false);
  });
  $('typeIn').addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== $('typeIn')) closeTypeBox(true); }, 0));
  // A number typed while a wall is being drawn: its length, the way the pointer is leading it.
  function typeWallLength(first) {
    const s = stage.getBoundingClientRect();
    askLength('Length of this wall', mouse.x - s.left, mouse.y - s.top, first, (m) => {
      const got = app.editor.wallTyped(m);
      if (!got) return 'Too short, or it would leave the field.';
      // (said a moment later, and after anything the new wall itself gave rise to, such as "New room")
      if (Math.abs(got - m) > 0.004) setTimeout(() => { const t = $('toast'), said = t.hidden ? '' : t.textContent + ' '; toast(said + 'Walls sit on the ' + fmt.thick(S.editStep(state.scene)) + ' grid: this one is ' + fmt.len(got) + ' long.', 6000); }, 350);
      return null;
    });
  }
  // The Room tool with a typed inside size: the size between wall centres that gives it, in whole cells (null when no size is typed).
  function roomSize() {
    const o = state.toolOpts, sc = state.scene;
    if (!(o.roomW > 0 && o.roomH > 0)) return null;
    const dx = sc.dx, th = 2 * S.rasterHalf(newWallT(), dx);
    const cells = (v, most) => Math.round(Math.max(4 * dx, Math.min(most, Math.round((v + th) / dx) * dx)) * 1e4) / 1e4;
    return { w: cells(o.roomW, S.sceneW(sc)), h: cells(o.roomH, S.sceneH(sc)), th };
  }
  // A labelled box for a length that is typed the way people write one (12' 6", 3.8 m). onChange(metres, or null when emptied).
  function lenField(parent, label, value, onChange, empty) {
    const id = 'f' + (++fieldSeq);
    const row = el('div', 'field');
    const lab = el('label', null, label); lab.htmlFor = id;
    const inp = el('input'); inp.type = 'text'; inp.id = id; inp.maxLength = 16; inp.autocomplete = 'off';
    const show = () => { inp.value = value > 0 ? fmt.len(value) : ''; };
    if (empty) inp.placeholder = empty;
    show();
    inp.addEventListener('change', () => {
      const raw = inp.value.trim();
      if (!raw) { value = null; onChange(null); return; }
      const m = S.parseLen(raw, us());
      if (!(m > 0)) { show(); toast('That is not a length. Try ' + (us() ? '12\' 6" or 12.5' : '3.8 or 380 cm') + '.', 4000); return; }
      value = m; show(); onChange(m);
    });
    row.append(lab, inp); parent.append(row);
    return row;
  }

  // --- files -----------------------------------------------------------------
  function saveFile() {
    // (a blueprint's picture goes into the file beside the layout, so the file opens with it anywhere)
    const out = blueprintShown() ? Object.assign({}, state.scene, { blueprintImage: blueprint.src }) : state.scene;
    // (and the year of weather its design days came from, as one line of whole numbers at the end)
    let text = JSON.stringify(out, null, 1);
    const year = yearFor(Loads.cleanDesign(state.scene.design).place);
    if (year) text = text.slice(0, text.lastIndexOf('}')).replace(/\s+$/, '') + ',\n "weatherYear": ' + JSON.stringify(WxFile.packYear(year)) + '\n}';
    // (and the version kept to set it against, if there is one: also one line)
    if (keptNow()) text = text.slice(0, text.lastIndexOf('}')).replace(/\s+$/, '') + ',\n "keptVersion": ' + JSON.stringify(keptNow()) + '\n}';
    download(text, 'application/json', fileBase() + '.airflow.json');
  }
  function openFile(file) {
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const data = JSON.parse(String(rd.result));
        if (!data || !Array.isArray(data.walls)) throw new Error('not a layout');
        loadScene(data); toast('Opened ' + file.name);
      } catch (e) { toast('That file is not an Airflow Lab layout.', 4000); }
    };
    rd.readAsText(file);
  }

  // --- main loop -------------------------------------------------------------
  let nextFrame = 0;
  function frame(now) {
    // (one loop only: a turn made by hand through Lab.frame takes over the request that was waiting, it does not add a second)
    cancelAnimationFrame(nextFrame); nextFrame = requestAnimationFrame(frame);
    const dtFrame = Math.min(0.1, Math.max(0.001, (now - lastFrame) / 1000));
    lastFrame = now;
    const sim = state.sim;
    if (!sim || renderer.cssW <= 1) return;
    if (state.dirty) {
      const rooms = sim.rooms.length;
      S.rasterize(state.scene, sim); state.dirty = false;
      if (state.sim3) {
        // the 3D grid follows the ceiling height; anything else is taken up as it runs
        if (S3.grid3(state.scene, state.sim).nz !== state.sim3.nz) make3();
        else { S3.refresh3(state.scene, sim, state.sim3); S3.mirror(state.sim3, sim, state.slice); }
      }
      // a room that was just closed off still holds outdoor air
      if (sim.rooms.length > rooms) toast('New room. Press Restart to fill it with air at the indoor start temperature.', 4500);
      if (state.sel && state.sel.type === 'room') { if (getSelected()) renderSel(); else select(null); }
      else if (selSignature() !== selShown) renderSel();
    }
    let simmed = 0;
    if (state.playing) {
      S.applyWeather(state.scene, sim);   // the weather for this moment of the run
      const t0 = performance.now(), tStart = sim.time;
      const sample = () => { recGather(); if (sim.time + 1e-9 >= rec.next) { recSample(); rec.next = sim.time + rec.interval; } };
      const s3 = state.sim3;
      const air3 = s3 ? { view: (st) => (st.live ? S3.view3(s3) : null) } : null;      // (the air between storeys meets 3D air in its own cells)
      if (s3 && state.ff) {
        // fast-forward in 3D air: the same cycle as the flat model's, with the 3D solver
        while (performance.now() - t0 < BUDGET_MS) {
          if (ff.spin < 0) { S3.ffBegin3(state.scene, sim, s3, ff.dt); S.ffStoreys.begin(state.scene, sim, ff.dt, air3); ff.spin = S3.FF_SPIN3; }
          if (ff.spin > 0) { sample(); s3.step(S3.DT3); s3.addMean(); sim.time = s3.time; S.ffStoreys.spin(state.scene, sim); ff.spin--; }
          else { const used = ff.dt; ff.dt = S3.ffEnd3(s3, used); sim.time = s3.time; ff.dt = Math.min(ff.dt, S.ffStoreys.end(state.scene, sim, used)); ff.spin = -1; sample(); break; }
        }
        S3.mirror(s3, sim, state.slice);
      } else if (s3) {
        // 3D air: its own, longer step; the slice is copied to the flat picture once per frame
        S3.weather3(sim, s3);
        acc += dtFrame * state.speed;
        let n = 0;
        while (acc >= S3.DT3) {
          sample();
          S.control(s3, S3.DT3);
          s3.step(S3.DT3); sim.time = s3.time; acc -= S3.DT3; n++;
          S.stepStoreys(state.scene, sim, S3.DT3, air3);      // (the storeys that are not shown, as flat air)
          if (performance.now() - t0 > BUDGET_MS) break;
        }
        if (acc > 2 * S3.DT3) acc = 2 * S3.DT3;
        if (n) { stepMsEma += ((performance.now() - t0) / n - stepMsEma) * 0.1; S3.mirror(s3, sim, state.slice); }
      } else if (state.ff) {
        // fast-forward: a short run of normal steps to gather the air flow, then one long
        // step of heat and moisture with that flow, over and over
        while (performance.now() - t0 < BUDGET_MS) {
          if (ff.spin < 0) { S.ffBegin(sim, ff.dt, state.scene); S.ffStoreys.begin(state.scene, sim, ff.dt); ff.spin = S.FF_SPIN; }
          if (ff.spin > 0) { sample(); sim.step(DT); sim.addMean(); S.ffStoreys.spin(state.scene, sim); ff.spin--; }
          else { const used = ff.dt; ff.dt = Math.min(S.ffEnd(sim, used), S.ffStoreys.end(state.scene, sim, used)); ff.spin = -1; sample(); break; }
        }
      } else {
        acc += dtFrame * state.speed;
        let n = 0;
        while (acc >= DT) {
          sample();
          S.control(sim, DT);
          sim.step(DT); acc -= DT; n++;
          S.stepStoreys(state.scene, sim, DT);      // (the storeys that are not shown)
          if (performance.now() - t0 > BUDGET_MS) break;
        }
        if (acc > 2 * DT) acc = 2 * DT;   // cannot keep up: run as fast as the budget allows
        if (n) stepMsEma += ((performance.now() - t0) / n - stepMsEma) * 0.1;
      }
      if ((state.sim3 || sim).redo || sim.redo) state.dirty = true;      // a VAV box has asked for a different amount of air, or a storey's share of ducts that pass between storeys is out of date: the ducts are solved again
      simmed = sim.time - tStart;
      energyJ += elecW * simmed;
      if (simmed > 0) chartRefresh(false);
    }
    rateEma += (simmed / dtFrame - rateEma) * 0.05;
    const dtVis = state.playing ? Math.min(0.2, dtFrame * rateEma) : 0;
    if (state.view3d) { renderer.prepare(state); view3d.frame(dtFrame, dtVis); }
    else if (state.cutView) { renderer.prepare(state); cutView.frame(dtFrame, dtVis); }
    else renderer.draw(app, dtFrame, dtVis);
    updateReadouts(false);
    updateTip();
  }

  // --- pop-ups for buttons -----------------------------------------------------
  // data-tip="Name (K)|What it does": shown beside the button after a short pause.
  let uiTimer = 0, uiFor = null;
  function hideUiTip() { clearTimeout(uiTimer); uiFor = null; $('uitip').hidden = true; }
  function showUiTip(target) {
    const tip = $('uitip'), [head, text] = target.dataset.tip.split('|');
    tip.textContent = '';
    const m = /^(.*) \((.)\)$/.exec(head), title = el('div', 'tip-title', m ? m[1] : head);
    if (m) title.append(el('span', 'tip-key', 'key ' + m[2]));
    tip.append(title);
    if (text) tip.append(el('div', 'tip-line', text));
    tip.hidden = false;
    const r = target.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    let x, y;
    if (target.closest('#tools')) { x = r.right + 8; y = r.top + r.height / 2 - h / 2; }
    else { x = r.left + r.width / 2 - w / 2; y = r.bottom + 8; if (y + h > innerHeight - 6) y = r.top - h - 8; }
    tip.style.left = Math.max(6, Math.min(innerWidth - w - 6, x)) + 'px';
    tip.style.top = Math.max(6, Math.min(innerHeight - h - 6, y)) + 'px';
  }
  document.addEventListener('pointerover', (e) => {
    const t = e.target.closest && e.target.closest('[data-tip]');
    if (t === uiFor) return;
    hideUiTip();
    if (t) { uiFor = t; uiTimer = setTimeout(() => { if (uiFor === t && document.contains(t)) showUiTip(t); }, 350); }
  });
  document.addEventListener('pointerdown', hideUiTip, true);
  document.addEventListener('keydown', hideUiTip, true);

  // --- wiring ----------------------------------------------------------------
  const app = {
    state, renderer, fmt, toWorld, fitView, zoomAt, commit, markDirty, undo, redo, select, getSelected, rec, sensorRead, seasonNow, yearFor,
    removeItem, removeSelected, toggleSelected, duplicateSelected, nudgeSelected, rotateSelected, canAddSensor,
    picked, isPicked, itemOf, pickMany, togglePick, pickBox, selectAll, copySelected, cutSelected, pasteClip,
    setTool, setPlaying, cycleLayer, toast, saveFile, loadScene, describe, newWallT, unitState, roomAt,
    ductWidth, ductLook, ductLabel, ductPlace, registerLook, suppliesByDuct, set3d, fitAny, setShow, toolPicked, cutChanged,
    roomStatsOf: (r) => roomStats(r), refreshSel: () => renderSel(),
    blueprint, blueprintShown, askBlueprintScale, endBlueprintScale, typeWallLength, roomSize,
    humidWork: (d) => { const hu = hunitOf(d); return hu ? hu.frac : 0; },      // how hard a humidifier or dehumidifier is working, 0 to 1
    selectedRoom: () => { const g = state.sel && state.sel.type === 'room' ? getSelected() : null; return g ? g.room : -1; },
  };
  app.onSensorPlaced = () => { setDock(true); };
  app.editor = new window.AirEditor.Editor(app, canvas);
  view3d = new window.AirView3D.View3D($('view3d'), $('view3dLabels'), app);
  cutView = new window.AirCutView.CutView($('viewCut'), app);
  app.view3d = view3d; app.cutView = cutView;
  app.frame = frame;       // one turn of the main loop (for checking the page while it is not on screen)
  window.Lab = app;

  buildPalette();
  $('tools').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.classList.contains('cap')) { foldGroup(b.dataset.group); return; }
    app.editor.cancel(true); toolPicked(b.dataset.tool); setTool(b.dataset.tool);
  });
  $('viewSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !b.disabled) setShow(b.dataset.show); });
  $('btnPlay').addEventListener('click', () => setPlaying(!state.playing));
  $('btnReset').addEventListener('click', resetSim);
  $('speedSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.ff = b.dataset.speed === 'ff';
    state.speed = state.ff ? 'ff' : parseFloat(b.dataset.speed);
    ff.dt = 5; ff.spin = -1; acc = 0;
    refreshTop(); updateReadouts(true);
  });
  $('unitSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setUnits(b.dataset.units); });
  $('btnUndo').addEventListener('click', undo);
  $('btnRedo').addEventListener('click', redo);
  $('btnSave').addEventListener('click', saveFile);
  $('btnOpen').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) openFile(f); e.target.value = ''; });
  $('bpInput').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) newBlueprint(f); e.target.value = ''; });
  // a file dropped on the drawing: a picture becomes the blueprint, a saved layout is opened
  stage.addEventListener('dragover', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault(); });
  stage.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    e.preventDefault();
    if (/\.epw$/i.test(f.name)) designFromFile(f); else if (/^image\//.test(f.type) || /pdf/i.test(f.type)) newBlueprint(f); else openFile(f);
  });
  $('wxInput').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) designFromFile(f); e.target.value = ''; });
  $('loads').addEventListener('dragover', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault(); });
  $('loads').addEventListener('drop', (e) => { const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (!f) return; e.preventDefault(); designFromFile(f); });
  const exSel = $('examples');
  fillExamples();      // (filled again below once it is known whether the page is in Simple or Advanced)
  exSel.addEventListener('change', () => {
    const ex = S.EXAMPLES.find((x) => x.id === exSel.value);
    exSel.value = '';
    if (ex) { loadScene(ex.build()); setPlaying(true); setLayer(ex.layer || 'temp'); if (ex.view) setShow(ex.view); }
  });
  $('layerChips').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setLayer(b.dataset.layer); });
  $('chkParticles').addEventListener('change', (e) => { state.particles = e.target.checked; renderer.clearTrails(); savePrefs(); refreshLegendHelp(); });
  $('chkLabels').addEventListener('change', (e) => { state.labels = e.target.checked; savePrefs(); });
  $('chkDims').addEventListener('change', (e) => { state.dims = e.target.checked; savePrefs(); });
  $('chkAuto').addEventListener('change', (e) => {
    state.range.auto = e.target.checked;
    if (!state.range.auto) { state.range.lo = renderer.range.temp.lo; state.range.hi = renderer.range.temp.hi; }
    refreshRangeInputs();
  });
  for (const id of ['rangeLo', 'rangeHi']) {
    $(id).addEventListener('change', () => {
      const k = CONV.temp(), lo = k.from(parseFloat($('rangeLo').value)), hi = k.from(parseFloat($('rangeHi').value));
      if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) { state.range.lo = lo; state.range.hi = hi; }
      refreshRangeInputs();
    });
  }
  $('zoomIn').addEventListener('click', () => { if (state.view3d) view3d.zoom(1 / 1.3); else if (state.cutView) cutView.zoom(1.3); else zoomAt(renderer.cssW / 2, renderer.cssH / 2, 1.3); });
  $('zoomOut').addEventListener('click', () => { if (state.view3d) view3d.zoom(1.3); else if (state.cutView) cutView.zoom(1 / 1.3); else zoomAt(renderer.cssW / 2, renderer.cssH / 2, 1 / 1.3); });
  $('zoomFit').addEventListener('click', fitAny);
  $('dockToggle').addEventListener('click', () => setDock(!state.dockOpen));
  $('chartChips').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setChartQ(b.dataset.q); });
  $('btnAddSensor').addEventListener('click', () => { app.editor.cancel(true); setTool('sensor'); if (state.tool === 'sensor') setDock(true); });
  $('btnCsv').addEventListener('click', saveCsv);
  $('noteClose').addEventListener('click', () => { state.noteHidden = true; refreshNote(); });
  $('btnHelp').addEventListener('click', () => showGuide(true));
  $('guideClose').addEventListener('click', () => showGuide(false));
  $('guide').addEventListener('pointerdown', (e) => { if (e.target === $('guide')) showGuide(false); });
  $('btnLoads').addEventListener('click', () => showLoads(true));
  $('storeySel').addEventListener('change', () => showStorey(+$('storeySel').value));
  $('btnStorey').addEventListener('click', addStorey);
  $('loadsClose').addEventListener('click', () => showLoads(false));
  $('loads').addEventListener('pointerdown', (e) => { if (e.target === $('loads')) showLoads(false); });
  $('loadsPrint').addEventListener('click', () => { showLoads(false); showReport(true); });
  $('rpClose').addEventListener('click', () => { showReport(false); showLoads(true); });
  $('rpPrint').addEventListener('click', () => window.print());
  $('rpSheet').addEventListener('change', (e) => { reportOpt.sheet = e.target.value; savePrefs(); renderReport(); });
  $('rpScale').addEventListener('change', (e) => { reportOpt.ratio = +e.target.value || 0; renderReport(); });
  // while the report to print is open, Esc goes back to the Loads window and nothing else reaches the page
  window.addEventListener('keydown', (e) => {
    if ($('report').hidden) return;
    e.stopImmediatePropagation();
    if (e.key === 'Escape') { e.preventDefault(); showReport(false); showLoads(true); }
  }, true);
  $('loadsCsv').addEventListener('click', () => { if (loadsRep) download(Loads.csv(loadsRep, us()), 'text/csv', fileBase() + '-loads.csv'); });
  // while the report is open, Esc closes it and nothing but typing in its own boxes reaches the page
  window.addEventListener('keydown', (e) => {
    if ($('loads').hidden) return;
    e.stopImmediatePropagation();
    if (e.key === 'Escape') { e.preventDefault(); showLoads(false); }
  }, true);
  // while the guide is open nothing reaches the editor: Esc closes it (Enter too, unless a button of the guide has
  // the keyboard, which it then presses), and the arrow keys go from topic to topic
  window.addEventListener('keydown', (e) => {
    if ($('guide').hidden) return;
    e.stopImmediatePropagation();
    const onButton = e.target && e.target.closest && e.target.closest('#guide button, #guide a');
    if (e.key === 'Escape' || ((e.key === 'Enter' || e.key === ' ') && !onButton)) { e.preventDefault(); showGuide(false); }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); stepTopic(1); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); stepTopic(-1); }
  }, true);
  {
    // the guide's list of topics, from its sections
    const nav = $('guideNav');
    for (const s of $('guidePages').children) {
      const b = el('button', s.classList.contains('adv') ? 'adv' : null, s.dataset.title); b.type = 'button'; b.dataset.topic = s.dataset.topic;
      nav.append(b);
    }
    const more = el('button', 'simple-only more'); more.type = 'button'; more.id = 'guideMore';
    more.addEventListener('click', () => { setLevel('advanced'); const first = $('guidePages').querySelector('section.adv'); if (first) showTopic(first.dataset.topic); });      // (on to the first of the topics that were not listed)
    nav.append(more);
    nav.addEventListener('click', (e) => { const b = e.target.closest('button[data-topic]'); if (b) showTopic(b.dataset.topic); });
    $('guidePrev').addEventListener('click', () => stepTopic(-1));
    $('guideNext').addEventListener('click', () => stepTopic(1));
  }
  {
    // colour key in the guide, straight from the definitions so it cannot drift
    const key = $('guideKey');
    const add = (color, text) => { const row = el('div'); const sw = el('i'); sw.style.background = color; row.append(sw, el('span', null, text)); key.append(row); };
    add(S.MATERIALS.insulated.color, 'Wall');
    add('#8fc7f2', 'Window');
    add('#b98b5c', 'Door');
    add('#3a424c', 'Vent');
    for (const k in S.DEVICES) if (!S.DEVICES[k].base) add(k === 'sensor' ? window.AirChart.PALETTE[0] : S.DEVICES[k].color, S.DEVICES[k].label);
  }
  // a list that was just used should not keep the keyboard either, or the tool keys stop working
  document.addEventListener('change', (e) => { if (e.target && e.target.tagName === 'SELECT') e.target.blur(); });
  // a clicked button should not keep the keyboard (Space is play / pause)
  document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('button'); if (b) b.blur(); });

  // --- start -----------------------------------------------------------------
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
    if (p.units === 'us' || p.units === 'metric') state.units = p.units;
    if (LAYERS.includes(p.layer)) state.layer = p.layer;
    if (typeof p.particles === 'boolean') state.particles = p.particles;
    if (typeof p.labels === 'boolean') state.labels = p.labels;
    if (typeof p.dims === 'boolean') state.dims = p.dims;
    if (QS.includes(p.chartQ)) state.chartQ = p.chartQ;
    if (typeof p.dockOpen === 'boolean') state.dockOpen = p.dockOpen;
    if (['ghost', 'solid', 'off'].includes(p.roofShow)) state.roofShow = p.roofShow;
    if (typeof p.shadows === 'boolean') state.shadows = p.shadows;
    if (typeof p.cloud === 'boolean') state.cloud = p.cloud;
    if (typeof p.wallsFade === 'boolean') state.wallsFade = p.wallsFade;
    if (typeof p.ceiling === 'boolean') state.ceilingShow = p.ceiling;
    if (p.folded && typeof p.folded === 'object') { for (const k in p.folded) if (p.folded[k] === true) state.folded[k] = true; applyFolds(); }
    if (typeof p.gpu3 === 'boolean') state.gpu3 = p.gpu3;
    if (typeof p.sheet === 'string' && /^(auto|[a-z0-9]+-(up|side))$/.test(p.sheet)) reportOpt.sheet = p.sheet;
    // (the 3D view always starts off: it is switched on with its button)
  } catch (e) { /* ignore */ }
  {
    // Simple or Advanced: as chosen last. A first visit starts in Simple; someone who has used the page before it had
    // the switch stays where everything is.
    let lv = null, seen = false;
    try { lv = JSON.parse(localStorage.getItem(PREF_KEY) || '{}').level; seen = localStorage.getItem(GUIDE_KEY) === '1'; } catch (e) { /* ignore */ }
    state.level = lv === 'simple' || lv === 'advanced' ? lv : seen ? 'advanced' : 'simple';
    document.body.classList.toggle('simple', state.level === 'simple');
    setSeg($('levelSeg'), 'level', state.level);
    if (state.level === 'simple') {
      if (!SIMPLE_LAYERS.includes(state.layer)) state.layer = 'temp';
      if (!SIMPLE_LAYERS.includes(state.chartQ)) state.chartQ = 'temp';
    }
    fillExamples();
    if (lv !== state.level) savePrefs();
  }
  $('levelSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setLevel(b.dataset.level); });
  $('chkParticles').checked = state.particles;
  $('chkShadows').checked = state.shadows;
  $('chkShadows').addEventListener('change', (e) => { state.shadows = e.target.checked; savePrefs(); });
  $('chkCloud').checked = state.cloud;
  $('chkCloud').addEventListener('change', (e) => { state.cloud = e.target.checked; savePrefs(); });
  $('chkFade').checked = state.wallsFade;
  $('chkFade').addEventListener('change', (e) => { state.wallsFade = e.target.checked; savePrefs(); });
  $('chkCeil').checked = state.ceilingShow;
  $('chkCeil').addEventListener('change', (e) => { state.ceilingShow = e.target.checked; savePrefs(); if (view3d) view3d.dirty = true; });
  $('chkLabels').checked = state.labels;
  $('chkDims').checked = state.dims;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { saved = null; }
  {
    const r = stage.getBoundingClientRect();
    if (r.width > 2 && r.height > 2) renderer.resize(r.width, r.height);
  }
  loadScene(saved && Array.isArray(saved.walls) ? saved : S.EXAMPLES[0].build());
  setPlaying(true);
  setLayer(state.layer);
  setSeg($('chartChips'), 'q', state.chartQ);
  refreshTool();
  let seenGuide = false;
  try { seenGuide = localStorage.getItem(GUIDE_KEY) === '1'; } catch (e) { /* ignore */ }
  if (!seenGuide) showGuide(true);
  new ResizeObserver(fitTop).observe($('topbar'));
  requestAnimationFrame((t) => { lastFrame = t; nextFrame = requestAnimationFrame(frame); });
})();

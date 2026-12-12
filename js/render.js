// Airflow Lab drawing: the field as a colour image, flow lines, and the layout on top.
(function () {
  'use strict';
  const S = window.AirScene;

  function hex(h) { return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]; }
  function makeLut(stops) {
    const out = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      let k = 0;
      while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
      const a = stops[k], b = stops[k + 1];
      const f = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
      const ca = hex(a[1]), cb = hex(b[1]);
      const r = Math.round(ca[0] + (cb[0] - ca[0]) * f), g = Math.round(ca[1] + (cb[1] - ca[1]) * f), bl = Math.round(ca[2] + (cb[2] - ca[2]) * f);
      out[i] = ((255 << 24) | (bl << 16) | (g << 8) | r) >>> 0;   // little-endian RGBA
    }
    return out;
  }
  const LUT = {
    temp: makeLut([[0, '#182a6e'], [0.18, '#2a6cc0'], [0.36, '#54b6d8'], [0.5, '#d3ead9'], [0.64, '#f7d873'], [0.8, '#ee8a3a'], [0.92, '#cc342c'], [1, '#7c0d20']]),
    speed: makeLut([[0, '#0b1020'], [0.25, '#1c3f78'], [0.5, '#1f9089'], [0.75, '#86d54a'], [1, '#fdf0a0']]),
    smoke: makeLut([[0, '#cbd5df'], [0.5, '#6c747d'], [1, '#14161a']]),
    co2: makeLut([[0, '#1c6b47'], [0.37, '#d8c84a'], [0.7, '#e2743a'], [1, '#a01c2c']]),
    pressure: makeLut([[0, '#2b5fc4'], [0.5, '#e8ecef'], [1, '#c6402f']]),
    rh: makeLut([[0, '#b08a55'], [0.3, '#dccfa6'], [0.5, '#d2e4df'], [0.7, '#62b4ca'], [0.9, '#2a66b0'], [1, '#3b2f90']]),
  };
  const WALL_PX = ((255 << 24) | (0x1c << 16) | (0x18 << 8) | 0x14) >>> 0;
  const SMOKE_K = 6;          // opacity = 1 - exp(-SMOKE_K * g/m3)
  const CO2_SPAN = 1580;      // legend runs from outdoor (420) to 2000 ppm
  const ACCENT = '#4cc2ff';
  const FONT = '11px "Segoe UI", system-ui, sans-serif', FONT_BOLD = '600 12px "Segoe UI", system-ui, sans-serif';

  // ---------------------------------------------------------------------------
  // What things look like. Devices are drawn in their own frame: +x is the way
  // they point, w is their size along x and h across it, both in pixels.
  // ---------------------------------------------------------------------------
  const INKY = 'rgba(8,11,16,0.6)';
  function lin(ctx, x0, y0, x1, y1, c0, c1) { const g = ctx.createLinearGradient(x0, y0, x1, y1); g.addColorStop(0, c0); g.addColorStop(1, c1); return g; }
  // rounded body with a soft drop shadow and a thin dark edge
  function body(ctx, w, h, fill, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 1.5;
    ctx.fillStyle = fill; ctx.beginPath(); ctx.roundRect(-w / 2, -h / 2, w, h, rr); ctx.fill();
    ctx.restore();
    ctx.strokeStyle = INKY; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(-w / 2 + 0.5, -h / 2 + 0.5, w - 1, h - 1, rr); ctx.stroke();
  }
  // a tint over the body, with a glow around it
  function glow(ctx, w, h, rgb, a, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.save();
    ctx.shadowColor = `rgba(${rgb},0.9)`; ctx.shadowBlur = 10;
    ctx.fillStyle = `rgba(${rgb},${a})`; ctx.beginPath(); ctx.roundRect(-w / 2, -h / 2, w, h, rr); ctx.fill();
    ctx.restore();
  }
  // evenly spaced lines across the short side (fins, louvres, rack units)
  function slats(ctx, w, h, gap, color, inset, phase) {
    ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.beginPath();
    const m = inset == null ? 1.5 : inset, ph = phase || 0;
    if (h >= w) { const n = Math.max(2, Math.round(h / gap)), st = h / n; for (let i = 0; i < n; i++) { const y = -h / 2 + ((i + 0.5 + ph) % n) * st; ctx.moveTo(-w / 2 + m, y); ctx.lineTo(w / 2 - m, y); } }
    else { const n = Math.max(2, Math.round(w / gap)), st = w / n; for (let i = 0; i < n; i++) { const x = -w / 2 + ((i + 0.5 + ph) % n) * st; ctx.moveTo(x, -h / 2 + m); ctx.lineTo(x, h / 2 - m); } }
    ctx.stroke();
  }
  // small arrow head on the outlet side, so the direction reads at a glance
  function outlet(ctx, w, h, color) {
    const a = Math.max(2.5, Math.min(5, h / 4, w / 2.2));
    ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(w / 2 - a - 2, -a); ctx.lineTo(w / 2 - 2, 0); ctx.lineTo(w / 2 - a - 2, a); ctx.stroke();
  }
  const pulse = (t, speed) => 0.5 + 0.5 * Math.sin(t * speed);

  const ART = {
    // ---- shops, plants and laboratories ----
    // a make-up air unit set in a wall: louvres where the outdoor air comes in, its burner, the way into the room
    makeupair(ctx, w, h, d) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#6d7a88', '#c5d0da'), 2);
      ctx.save(); ctx.translate(-w * 0.22, 0); slats(ctx, w * 0.5, h, 4, 'rgba(20,26,34,0.7)', 2); ctx.restore();
      ctx.fillStyle = d.on && S.burnsGas(d) ? '#ff8a3d' : '#39a6ff'; ctx.fillRect(w * 0.08, -h / 2 + 1.5, Math.max(1.5, w * 0.12), h - 3);
      outlet(ctx, w, h, 'rgba(20,26,34,0.85)');
    },
    // a unit heater hung under the roof: a casing, its fan behind, louvres in front that glow while it heats
    unitheater(ctx, w, h, d, t, mode) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#7a4a2e', '#d98a55'), 2);
      const r = Math.max(1.5, Math.min(w * 0.3, h * 0.32));
      ctx.fillStyle = '#20242a'; ctx.beginPath(); ctx.arc(-w / 2 + r + 1, 0, r, 0, 7); ctx.fill();
      ctx.save(); ctx.translate(w * 0.2, 0); slats(ctx, w * 0.5, h, 3.5, 'rgba(30,20,14,0.75)', 1.5); ctx.restore();
      if (mode === 'heat') glow(ctx, w, h, '255,110,40', 0.3 + 0.2 * pulse(t, 3), 2);
      outlet(ctx, w, h, 'rgba(255,240,225,0.9)');
    },
    // a machine: its bed, its motor, a wheel that turns while it runs
    process(ctx, w, h, d, t) {
      body(ctx, w, h, lin(ctx, 0, -h / 2, 0, h / 2, '#8a8f97', '#5f666f'), 2);
      ctx.fillStyle = '#c9a36b'; ctx.fillRect(-w / 2 + 2, -h / 2 + 2, w - 4, Math.max(2, h * 0.22));
      const r = Math.max(2, Math.min(w, h) * 0.24), cy = h * 0.14, a = d.on ? t * 2 : 0;
      ctx.strokeStyle = 'rgba(20,24,30,0.85)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(0, cy, r, 0, 7); ctx.stroke();
      ctx.beginPath(); for (let i = 0; i < 3; i++) { const q = a + i * 2.094; ctx.moveTo(0, cy); ctx.lineTo(r * Math.cos(q), cy + r * Math.sin(q)); } ctx.stroke();
      if (d.on && d.power > 0) glow(ctx, w, h, '255,120,50', 0.1, 2);
    },
    // a process cooling unit: a tall cabinet, cold air out of its front
    processcool(ctx, w, h, d, t, mode) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#9fb3c4', '#e8f0f6'), 2);
      ctx.save(); ctx.translate(w * 0.18, 0); slats(ctx, w * 0.5, h, 4, 'rgba(40,60,80,0.6)', 2); ctx.restore();
      ctx.fillStyle = '#58b0e6'; ctx.fillRect(-w / 2 + 2, -h / 2 + 2, Math.max(1.5, w * 0.12), h - 4);
      if (mode === 'cool') glow(ctx, w, h, '60,160,255', 0.25 + 0.15 * pulse(t, 3), 2);
      outlet(ctx, w, h, 'rgba(20,40,60,0.85)');
    },
    // a fume hood: the cabinet, its work space open to the room at the front, the sash as far as it is down
    fumehood(ctx, w, h, d) {
      body(ctx, w, h, '#c3ccd4', 2);
      const m = Math.max(1.5, Math.min(w, h) * 0.1), sash = Math.max(10, Math.min(100, d.sash == null ? 100 : d.sash)) / 100;
      ctx.fillStyle = '#39424c'; ctx.fillRect(-w / 2 + m, -h / 2 + m, w - m, h - 2 * m);
      ctx.fillStyle = '#8fa0ae'; ctx.fillRect(-w / 2 + m, -h / 2 + m, Math.max(1.5, w * 0.14), h - 2 * m);
      ctx.strokeStyle = 'rgba(190,225,255,0.95)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(w / 2 - 1.5, -h / 2 + m); ctx.lineTo(w / 2 - 1.5, -h / 2 + m + (h - 2 * m) * (1 - sash)); ctx.stroke();
    },
    // a dust collector: the housing with its round filter house, air in at the back and out at the front
    dustcollector(ctx, w, h, d, t) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#6f7a86', '#a9b4bf'), 2);
      const r = Math.min(w, h) * 0.34, a = d.on ? t * 0.6 : 0;
      ctx.fillStyle = '#d9dee3'; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
      ctx.strokeStyle = 'rgba(30,36,44,0.8)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.stroke();
      ctx.beginPath(); for (let i = 0; i < 8; i++) { const q = i * Math.PI / 4 + a; ctx.moveTo(r * 0.35 * Math.cos(q), r * 0.35 * Math.sin(q)); ctx.lineTo(r * Math.cos(q), r * Math.sin(q)); } ctx.stroke();
      outlet(ctx, w, h, 'rgba(240,246,250,0.9)');
    },
    // an air curtain over a doorway: a long narrow casing, and behind it the sheet of air it blows down across the door
    aircurtain(ctx, w, h, d, t) {
      if (d.on) { ctx.fillStyle = 'rgba(120,205,240,' + (0.22 + 0.1 * pulse(t, 4)) + ')'; ctx.fillRect(-w / 2 - Math.max(4, 1.2 * w), -h / 2, Math.max(4, 1.2 * w), h); }
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#9fb0bd', '#e6edf2'), 1.5);
      ctx.strokeStyle = 'rgba(30,60,80,0.8)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, -h / 2 + 2); ctx.lineTo(0, h / 2 - 2); ctx.stroke();
    },
    // a VAV box on a duct: its casing, its damper blade; warm while its coil reheats
    vav(ctx, w, h, d, t, mode) {
      body(ctx, w, h, lin(ctx, 0, -h / 2, 0, h / 2, '#a9c3d6', '#6f93ad'), 2);
      ctx.strokeStyle = 'rgba(14,26,36,0.85)'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(-w * 0.28, h * 0.28); ctx.lineTo(w * 0.28, -h * 0.28); ctx.stroke();
      ctx.fillStyle = '#20303c'; ctx.beginPath(); ctx.arc(0, 0, Math.max(1.2, Math.min(w, h) * 0.08), 0, 7); ctx.fill();
      if (mode === 'heat') glow(ctx, w, h, '255,110,40', 0.3, 2);
    },
    // ---- everyday things by name (the rest take the picture of their plain kind) ----
    bathfan(ctx, w, h) {
      body(ctx, w, h, '#eef1f4', 2);
      ctx.strokeStyle = 'rgba(40,50,62,0.75)'; ctx.lineWidth = 1; ctx.beginPath();
      for (let i = 1; i <= 4; i++) { const y = -h / 2 + i * h / 5; ctx.moveTo(-w / 2 + 2, y); ctx.lineTo(w / 2 - 2, y); }
      ctx.stroke();
    },
    hood(ctx, w, h) {
      // (it hangs over the range: seen through, so the range underneath still shows)
      ctx.save(); ctx.globalAlpha *= 0.62;
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#aeb7c0', '#e3e8ed'), 2);
      ctx.restore();
      ctx.strokeStyle = 'rgba(40,50,62,0.7)'; ctx.lineWidth = 1; ctx.strokeRect(-w / 2 + 2.5, -h / 2 + 2.5, w - 5, h - 5);
    },
    shower(ctx, w, h) {
      body(ctx, w, h, '#e4edf3', 2);
      ctx.strokeStyle = 'rgba(70,110,140,0.7)'; ctx.lineWidth = 1; ctx.strokeRect(-w / 2 + 2.5, -h / 2 + 2.5, w - 5, h - 5);
      ctx.fillStyle = '#6b7783'; ctx.beginPath(); ctx.arc(0, 0, Math.max(1.5, Math.min(w, h) * 0.07), 0, 7); ctx.fill();
      ctx.fillStyle = '#9aa6b2'; ctx.beginPath(); ctx.arc(-w / 2 + Math.max(3, w * 0.2), 0, Math.max(2, Math.min(w, h) * 0.12), 0, 7); ctx.fill();
    },
    dryer(ctx, w, h) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#dfe4e9', '#f8fafb'), 2);
      ctx.strokeStyle = 'rgba(70,82,96,0.85)'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(0, 0, Math.min(w, h) * 0.3, 0, 7); ctx.stroke();
    },
    waterheater(ctx, w, h) {
      const r = Math.min(w, h) / 2;
      ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 6; ctx.fillStyle = '#e4e7ea'; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill(); ctx.restore();
      ctx.strokeStyle = INKY; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(0, 0, r - 0.5, 0, 7); ctx.stroke();
      ctx.fillStyle = '#b87333'; for (const s of [-1, 1]) { ctx.beginPath(); ctx.arc(0, s * r * 0.45, Math.max(1.2, r * 0.14), 0, 7); ctx.fill(); }
    },
    tv(ctx, w, h, d) {
      body(ctx, w, h, '#14171b', 1.5);
      if (d.on) { const b = Math.max(1.5, w * 0.3); ctx.fillStyle = 'rgba(90,150,220,0.85)'; ctx.fillRect(w / 2 - b - 0.5, -h / 2 + 1.5, b, h - 3); }
    },
    computer(ctx, w, h) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#b08a5a', '#c9a676'), 2);
      ctx.fillStyle = '#20242a'; ctx.fillRect(-w * 0.28, -h * 0.22, Math.max(2, w * 0.12), h * 0.44);
      ctx.fillStyle = '#3a414b'; ctx.fillRect(w * 0.08, -h * 0.16, w * 0.2, h * 0.32);
    },
    light(ctx, w, h, d) {
      const r = Math.min(w, h) / 2;
      ctx.save(); if (d.on) { ctx.shadowColor = 'rgba(255,230,160,0.95)'; ctx.shadowBlur = 10; }
      ctx.fillStyle = d.on ? '#fff1c9' : '#c9ccd0'; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill(); ctx.restore();
      ctx.strokeStyle = INKY; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(0, 0, r - 0.5, 0, 7); ctx.stroke();
    },
    // radiator / electric heater: pale metal with fins, glowing when it is giving heat
    heater(ctx, w, h, d, t, mode) {
      const vert = h >= w;
      body(ctx, w, h, vert ? lin(ctx, -w / 2, 0, w / 2, 0, '#f4f0e9', '#c9c1b4') : lin(ctx, 0, -h / 2, 0, h / 2, '#f4f0e9', '#c9c1b4'), 3);
      slats(ctx, w, h, 5, 'rgba(110,100,86,0.75)');
      if (d.on && mode !== 'idle') glow(ctx, w, h, '255,92,30', 0.3 + 0.12 * pulse(t, 3), 3);
    },
    // cooling unit: grey case with louvres, blue when it is cooling
    cooler(ctx, w, h, d, t, mode) {
      const vert = h >= w;
      body(ctx, w, h, vert ? lin(ctx, -w / 2, 0, w / 2, 0, '#eef3f7', '#b4c0cb') : lin(ctx, 0, -h / 2, 0, h / 2, '#eef3f7', '#b4c0cb'), 3);
      slats(ctx, w, h, 4, 'rgba(70,86,102,0.7)');
      if (d.on && mode !== 'idle') glow(ctx, w, h, '60,160,255', 0.26 + 0.1 * pulse(t, 2), 3);
    },
    // fan seen edge-on: dark guard, hub at the back, grille lines that shimmer as it spins
    fan(ctx, w, h, d, t) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#2b323b', '#56606c'), Math.min(w, h) / 2);
      const spin = d.on ? t * (2 + (d.speed || 0) * 1.5) : 0;
      slats(ctx, w, h, 4, 'rgba(210,220,230,0.55)', 2, spin % 1);
      const r = Math.max(1.5, Math.min(w, h) * 0.32);
      ctx.fillStyle = '#12161b'; ctx.beginPath(); ctx.arc(-w / 2 + r + 1, 0, r, 0, 7); ctx.fill();
      outlet(ctx, w, h, 'rgba(235,242,248,0.9)');
    },
    // supply register: bright frame, angled louvres, a strip showing warm or cool air
    supply(ctx, w, h, d) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#c9d1d9', '#f2f5f8'), 2);
      slats(ctx, w, h, 4, 'rgba(60,72,86,0.65)', 2);
      const warm = d.temp != null && d.temp > 22;
      ctx.fillStyle = warm ? '#ff7a3d' : '#39a6ff';
      ctx.fillRect(w / 2 - Math.max(2, Math.min(4, w * 0.22)) - 1, -h / 2 + 1.5, Math.max(2, Math.min(4, w * 0.22)), h - 3);
    },
    // exhaust / return grille: darker, a square mesh
    exhaust(ctx, w, h) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#8d98a5', '#5d6875'), 2);
      ctx.save(); ctx.beginPath(); ctx.rect(-w / 2 + 1.5, -h / 2 + 1.5, w - 3, h - 3); ctx.clip();
      ctx.strokeStyle = 'rgba(12,16,22,0.7)'; ctx.lineWidth = 1; ctx.beginPath();
      for (let x = -w / 2; x < w / 2; x += 4) { ctx.moveTo(x, -h / 2); ctx.lineTo(x, h / 2); }
      for (let y = -h / 2; y < h / 2; y += 4) { ctx.moveTo(-w / 2, y); ctx.lineTo(w / 2, y); }
      ctx.stroke(); ctx.restore();
    },
    // register at the end of a duct. On the supply side: a bright frame with louvres and a strip
    // in the colour of the air it gives. On the return side: a darker grille. With no duct: plain.
    register(ctx, w, h, d, t, look) {
      if (look === 'return') { ART.exhaust(ctx, w, h); return; }
      if (look === 'loose' || !look) {
        body(ctx, w, h, '#7b8590', 2);
        ctx.setLineDash([3, 3]); ctx.strokeStyle = 'rgba(240,244,248,0.8)'; ctx.lineWidth = 1;
        ctx.strokeRect(-w / 2 + 1.5, -h / 2 + 1.5, w - 3, h - 3); ctx.setLineDash([]);
        return;
      }
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#c9d1d9', '#f2f5f8'), 2);
      slats(ctx, w, h, 4, 'rgba(60,72,86,0.65)', 2);
      const s = Math.max(2, Math.min(4, w * 0.22));
      ctx.fillStyle = look === 'warm' ? '#ff7a3d' : look === 'cool' ? '#39a6ff' : '#e9eef3';
      ctx.fillRect(w / 2 - s - 1, -h / 2 + 1.5, s, h - 3);
    },
    baseboard(ctx, w, h, d, t, mode) { ART.heater(ctx, w, h, d, t, mode); },
    // heated floor: the edge of the heated area and the tubing snaking across it; the air's colours show through
    radiant(ctx, w, h, d, t, mode) {
      const hot = d.on && mode === 'heat';
      ctx.strokeStyle = hot ? 'rgba(255,120,50,0.95)' : 'rgba(222,160,118,0.75)'; ctx.lineWidth = 1.5; ctx.lineJoin = 'round';
      ctx.setLineDash([7, 4]); ctx.strokeRect(-w / 2 + 1, -h / 2 + 1, w - 2, h - 2); ctx.setLineDash([]);
      const n = Math.max(2, Math.round(h / 16)), st = (h - 14) / n, L = -w / 2 + 7, R = w / 2 - 7;
      ctx.lineWidth = hot ? 2 : 1.4; ctx.beginPath(); ctx.moveTo(L, -h / 2 + 7);
      for (let i = 0; i <= n; i++) { const y = -h / 2 + 7 + i * st; ctx.lineTo(i % 2 ? L : R, y); if (i < n) ctx.lineTo(i % 2 ? L : R, y + st); }
      ctx.stroke();
    },
    // a duct riser, seen from above: a round duct with the cross that marks a duct going through the floor
    riser(ctx, w, h) {
      const r = Math.max(4, Math.min(w, h) / 2 - 1);
      ctx.fillStyle = 'rgba(157,180,201,0.38)'; ctx.strokeStyle = 'rgba(236,241,247,0.95)'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill(); ctx.stroke();
      ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(-r * 0.7, -r * 0.7); ctx.lineTo(r * 0.7, r * 0.7); ctx.moveTo(-r * 0.7, r * 0.7); ctx.lineTo(r * 0.7, -r * 0.7); ctx.stroke();
    },
    // stairs or an open well: the hole in the floor, treads across its length and an arrow down them
    well(ctx, w, h, d) {
      const alongX = w >= h, long = alongX ? w : h, short = alongX ? h : w;
      ctx.save();
      if (!alongX) ctx.rotate(Math.PI / 2);
      ctx.fillStyle = 'rgba(10,14,20,0.30)'; ctx.fillRect(-long / 2, -short / 2, long, short);
      ctx.strokeStyle = 'rgba(236,241,247,0.92)'; ctx.lineWidth = 1.6; ctx.lineJoin = 'round'; ctx.strokeRect(-long / 2 + 0.8, -short / 2 + 0.8, long - 1.6, short - 1.6);
      const n = Math.max(2, Math.min(16, Math.round(Math.max(d.w, d.h) / 0.28)));
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(236,241,247,0.6)'; ctx.beginPath();
      for (let i = 1; i < n; i++) { const x = -long / 2 + long * i / n; ctx.moveTo(x, -short / 2 + 1); ctx.lineTo(x, short / 2 - 1); }
      ctx.stroke();
      if (long > 26 && short > 10) {
        const a = long / 2 - 5, b = Math.min(5, short / 4);
        ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(-a, 0); ctx.lineTo(a, 0); ctx.moveTo(a - b, -b); ctx.lineTo(a, 0); ctx.lineTo(a - b, b); ctx.stroke();
      }
      ctx.restore();
    },
    // wood stove: black iron, a glowing door, the flue at the back
    stove(ctx, w, h, d, t) {
      body(ctx, w, h, lin(ctx, 0, -h / 2, 0, h / 2, '#4d535c', '#22262c'), 3);
      const g = Math.min(w, h) * 0.46;
      ctx.fillStyle = d.on ? `rgb(255,${(110 + 70 * pulse(t, 6)) | 0},36)` : '#3a3f47';
      ctx.fillRect(-g / 2 + w * 0.08, -g / 2, g, g);
      ctx.strokeStyle = 'rgba(0,0,0,0.65)'; ctx.lineWidth = 1; ctx.strokeRect(-g / 2 + w * 0.08 + 0.5, -g / 2 + 0.5, g - 1, g - 1);
      ctx.fillStyle = '#101216'; ctx.beginPath(); ctx.arc(-w / 2 + Math.max(2.5, w * 0.17), 0, Math.max(1.5, Math.min(w, h) * 0.11), 0, 7); ctx.fill();
      if (d.on) glow(ctx, w, h, '255,92,30', 0.1 + 0.05 * pulse(t, 3), 3);
    },
    // ceiling fan: from above, a hub and four turning blades; from the side, its rod and blades edge on
    ceilfan(ctx, w, h, d, t, mode, side) {
      if (side) {
        ctx.fillStyle = '#d9c9a8'; ctx.beginPath(); ctx.roundRect(-Math.max(1.5, w * 0.2), -h / 2 + 1, Math.max(3, w * 0.4), h - 2, 2); ctx.fill();
        ctx.fillStyle = '#6b5a3c'; ctx.beginPath(); ctx.arc(-w * 0.1, 0, Math.max(2.5, w * 0.5), 0, 7); ctx.fill();
        return;
      }
      const r = Math.min(w, h) / 2 - 1, a0 = d.on ? t * (2 + 4 * (d.speed || 0)) : 0.4;
      ctx.fillStyle = 'rgba(8,11,16,0.18)'; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
      ctx.fillStyle = 'rgba(222,206,172,0.92)';
      for (let k = 0; k < 4; k++) { ctx.save(); ctx.rotate(a0 + k * Math.PI / 2); ctx.beginPath(); ctx.ellipse(r * 0.56, 0, r * 0.44, Math.max(1.5, r * 0.15), 0, 0, 7); ctx.fill(); ctx.restore(); }
      ctx.fillStyle = '#6b5a3c'; ctx.beginPath(); ctx.arc(0, 0, Math.max(2, r * 0.16), 0, 7); ctx.fill();
    },
    // dehumidifier: a grey-blue case with a water drop; humidifier: a pale one with mist
    dehum(ctx, w, h) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#6f93b5', '#9dbdd8'), 3);
      slats(ctx, w, h, 4, 'rgba(30,52,74,0.5)', 2);
      const r = Math.max(2, Math.min(w, h) * 0.2);
      ctx.fillStyle = '#eaf6ff'; ctx.beginPath(); ctx.moveTo(0, -r * 1.3); ctx.quadraticCurveTo(r, 0, 0, r); ctx.quadraticCurveTo(-r, 0, 0, -r * 1.3); ctx.fill();
    },
    humid(ctx, w, h, d, t) {
      body(ctx, w, h, lin(ctx, 0, -h / 2, 0, h / 2, '#f4fbff', '#bcd9e8'), Math.min(w, h) / 3);
      ctx.fillStyle = 'rgba(70,150,210,0.85)';
      for (let k = 0; k < 3; k++) { const a = t * 1.5 + k * 2.1, r = Math.min(w, h) * 0.22; ctx.beginPath(); ctx.arc(Math.cos(a) * r, Math.sin(a) * r, Math.max(1, Math.min(w, h) * 0.07), 0, 7); ctx.fill(); }
    },
    // any appliance: a white case with a door line and a handle
    appliance(ctx, w, h) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#cfd6dd', '#f6f8fa'), 2);
      ctx.strokeStyle = 'rgba(70,82,96,0.7)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(w / 2 - Math.max(2, w * 0.18), -h / 2 + 2); ctx.lineTo(w / 2 - Math.max(2, w * 0.18), h / 2 - 2); ctx.stroke();
      ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(w / 2 - 1.5, -h * 0.18); ctx.lineTo(w / 2 - 1.5, h * 0.18); ctx.stroke();
    },
    // ductless heat pump head: white rounded case, outlet vane, a light that shows what it is doing
    heatpump(ctx, w, h, d, t, mode) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#dfe6ec', '#ffffff'), 4);
      ctx.strokeStyle = 'rgba(90,104,118,0.8)'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(w / 2 - Math.max(2.5, w * 0.28), -h / 2 + 3); ctx.lineTo(w / 2 - Math.max(2.5, w * 0.28), h / 2 - 3); ctx.stroke();
      const c = !d.on ? '#5b6672' : mode === 'heat' ? '#ff5a2a' : mode === 'cool' ? '#2f9bff' : '#7a8794';
      ctx.fillStyle = c; ctx.fillRect(-w / 2 + 1.5, -h / 2 + 2.5, Math.max(2, Math.min(4, w * 0.22)), h - 5);
      if (d.on && (mode === 'heat' || mode === 'cool')) glow(ctx, w, h, mode === 'heat' ? '255,92,30' : '60,160,255', 0.12 + 0.06 * pulse(t, 2.5), 4);
    },
    // air handler: sheet-metal cabinet, blower wheel at the back, coil at the front
    ahu(ctx, w, h, d, t, mode) {
      body(ctx, w, h, lin(ctx, 0, -h / 2, 0, h / 2, '#c5cdd6', '#8e99a5'), 3);
      const r = Math.max(2, Math.min(h * 0.32, w * 0.26)), cx = -w / 2 + r + Math.max(2, w * 0.08);
      ctx.fillStyle = '#2a313a'; ctx.beginPath(); ctx.arc(cx, 0, r, 0, 7); ctx.fill();
      ctx.strokeStyle = 'rgba(200,210,220,0.8)'; ctx.lineWidth = 1; ctx.beginPath();
      const a0 = d.on ? t * 6 : 0;
      for (let k = 0; k < 6; k++) { const a = a0 + k * Math.PI / 3; ctx.moveTo(cx + Math.cos(a) * r * 0.3, Math.sin(a) * r * 0.3); ctx.lineTo(cx + Math.cos(a + 0.5) * r * 0.92, Math.sin(a + 0.5) * r * 0.92); }
      ctx.stroke();
      // coil: a zigzag, coloured by what it is doing
      const x0 = w / 2 - Math.max(4, w * 0.3), x1 = w / 2 - Math.max(2, w * 0.1), n = Math.max(3, Math.round(h / 5));
      ctx.strokeStyle = !d.on || mode === 'idle' || !mode ? '#59636f' : mode === 'heat' ? '#ff5a2a' : '#2f9bff'; ctx.lineWidth = 1.5; ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i <= n; i++) { const y = -h / 2 + 3 + (h - 6) * i / n; if (i === 0) ctx.moveTo(x0, y); else ctx.lineTo(i % 2 ? x1 : x0, y); }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(40,48,58,0.55)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo((cx + r + x0) / 2, -h / 2 + 1.5); ctx.lineTo((cx + r + x0) / 2, h / 2 - 1.5); ctx.stroke();
    },
    // person: from above (shoulders and head), or standing when the shape is tall
    person(ctx, w, h, d, t, mode, side) {
      const shirt = '#3d7fd0', skin = '#e9b996', hair = '#4a3526';
      ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 5; ctx.shadowOffsetY = 1.5;
      if (side && h > 1.8 * w) {
        const hr = Math.min(w * 0.42, h * 0.12);
        ctx.fillStyle = '#2f3b4c'; ctx.beginPath(); ctx.roundRect(-w * 0.3, 0, w * 0.6, h / 2, 2); ctx.fill();                      // legs
        ctx.fillStyle = shirt; ctx.beginPath(); ctx.roundRect(-w * 0.42, -h / 2 + 2 * hr, w * 0.84, h * 0.42, Math.min(5, w * 0.3)); ctx.fill(); // torso
        ctx.fillStyle = skin; ctx.beginPath(); ctx.arc(0, -h / 2 + hr, hr, 0, 7); ctx.fill();
        ctx.fillStyle = hair; ctx.beginPath(); ctx.arc(0, -h / 2 + hr, hr, Math.PI, 2 * Math.PI); ctx.fill();
      } else {
        ctx.fillStyle = shirt; ctx.beginPath(); ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, 7); ctx.fill();
        ctx.shadowColor = 'transparent';
        const hr = Math.min(w, h) * 0.3;
        ctx.fillStyle = skin; ctx.beginPath(); ctx.arc(w * 0.06, 0, hr, 0, 7); ctx.fill();
        ctx.fillStyle = hair; ctx.beginPath(); ctx.arc(w * 0.06, 0, hr, Math.PI * 0.5, Math.PI * 1.5); ctx.fill();
      }
      ctx.restore();
    },
    // server rack: dark cabinet, rows of machines with status lights
    rack(ctx, w, h, d, t) {
      body(ctx, w, h, lin(ctx, -w / 2, 0, w / 2, 0, '#1b2027', '#343c47'), 2);
      slats(ctx, w, h, 4, 'rgba(120,134,150,0.45)', 2);
      if (Math.min(w, h) > 9) {
        const n = Math.max(2, Math.min(8, Math.round(h / 6)));
        for (let i = 0; i < n; i++) {
          const y = -h / 2 + (i + 0.5) * h / n, lit = d.on && pulse(t + i * 1.7, 5 + (i % 3)) > 0.35;
          ctx.fillStyle = !d.on ? '#3c4651' : lit ? (i % 4 === 3 ? '#ffb84d' : '#47e38a') : '#1f6b45';
          ctx.fillRect(w / 2 - 5, y - 1, 2, 2);
        }
      }
      outlet(ctx, w - 10, h, 'rgba(200,212,224,0.75)');
    },
    // smoke source: a cooktop with burners that glow
    smoke(ctx, w, h, d, t) {
      body(ctx, w, h, lin(ctx, 0, -h / 2, 0, h / 2, '#343a43', '#1c2026'), 3);
      const horizontal = w >= h, n = Math.max(1, Math.min(3, Math.round((horizontal ? w : h) / Math.max(8, Math.min(w, h)))));
      const r = Math.max(2, Math.min(w, h) * 0.34, 0) * (n > 1 ? 0.9 : 1);
      for (let i = 0; i < n; i++) {
        const q = ((i + 0.5) / n - 0.5) * (horizontal ? w : h), cx = horizontal ? q : 0, cy = horizontal ? 0 : q;
        ctx.save();
        if (d.on) { ctx.shadowColor = 'rgba(255,90,30,0.95)'; ctx.shadowBlur = 8; }
        ctx.strokeStyle = d.on ? `rgba(255,${Math.round(90 + 60 * pulse(t + i, 4))},40,0.95)` : '#566170'; ctx.lineWidth = Math.max(1.2, r * 0.3);
        ctx.beginPath(); ctx.arc(cx, cy, Math.min(r, Math.min(w, h) / 2 - 1.5), 0, 7); ctx.stroke();
        ctx.restore();
      }
    },
  };

  // How each wall construction is drawn: 'batt' (studs with insulation), 'studs' (empty
  // cavity), 'plain', 'foam' (skins with a foam core), 'icf' (foam, concrete, foam),
  // 'brick', 'block', 'speckle' (poured concrete), 'grain' (wood), 'metal'.
  const WALL_LOOK = {
    insulated: 'batt', stud2x4: 'batt', roof38: 'batt', roofDeck: 'grain', studEmpty: 'studs', drywall: 'plain', sip: 'foam', icf: 'icf',
    brick: 'brick', block: 'block', concrete: 'speckle', wood: 'grain', metal: 'metal',
  };
  // decorate one wall in its own frame: x runs along it from 0 to len, y across from -half to half (pixels)
  function wallDetail(ctx, look, len, half, sc) {
    const skin = () => {
      ctx.strokeStyle = 'rgba(226,232,238,0.8)'; ctx.lineWidth = Math.max(1, half * 0.16);
      ctx.beginPath(); ctx.moveTo(0, -half + 1); ctx.lineTo(len, -half + 1); ctx.moveTo(0, half - 1); ctx.lineTo(len, half - 1); ctx.stroke();
    };
    const ticks = (every, color, lw, inset) => {
      ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.beginPath();
      for (let x = every; x < len - 1; x += every) { ctx.moveTo(x, -half + inset); ctx.lineTo(x, half - inset); }
      ctx.stroke();
    };
    if (look === 'batt') {
      skin();
      // the wavy line architects use for batt insulation
      const amp = half * 0.5, per = Math.max(5, half * 1.5);
      ctx.strokeStyle = 'rgba(244,170,186,0.95)'; ctx.lineWidth = Math.max(1, half * 0.14); ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(0, 0);
      for (let x = 0; x < len; x += per) { ctx.quadraticCurveTo(x + per / 4, -amp * 1.6, x + per / 2, 0); ctx.quadraticCurveTo(x + per * 0.75, amp * 1.6, Math.min(len, x + per), 0); }
      ctx.stroke();
    } else if (look === 'studs') {
      skin(); ticks(0.4064 * sc, 'rgba(190,150,100,0.9)', Math.max(1.2, 0.04 * sc), 2);
    } else if (look === 'plain') {
      skin();
    } else if (look === 'foam') {
      ctx.fillStyle = 'rgba(226,238,248,0.85)'; ctx.fillRect(0, -half * 0.62, len, half * 1.24); skin();
    } else if (look === 'icf') {
      ctx.fillStyle = 'rgba(226,238,248,0.85)'; ctx.fillRect(0, -half + 1, len, 2 * half - 2);
      ctx.fillStyle = '#8e939a'; ctx.fillRect(0, -half * 0.4, len, half * 0.8);
    } else if (look === 'brick') {
      ctx.strokeStyle = 'rgba(236,222,206,0.55)'; ctx.lineWidth = 1; ctx.beginPath();
      ctx.moveTo(0, 0); ctx.lineTo(len, 0);
      const b = 0.2 * sc;
      for (let x = b, i = 0; x < len - 1; x += b / 2, i++) { if (i % 2) { ctx.moveTo(x, 0); ctx.lineTo(x, half - 1); } else { ctx.moveTo(x, -half + 1); ctx.lineTo(x, 0); } }
      ctx.stroke();
    } else if (look === 'block') {
      ticks(0.4064 * sc, 'rgba(40,42,46,0.6)', 1, 1);
      ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(len, 0); ctx.stroke();
    } else if (look === 'speckle') {
      // poured concrete: scattered aggregate, the same every frame
      for (let x = 2, i = 1; x < len - 1; x += 3.5, i++) {
        const r = Math.sin(i * 12.9898) * 43758.5453, f = r - Math.floor(r);
        ctx.fillStyle = i % 3 ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.28)';
        ctx.fillRect(x, (f * 2 - 1) * (half - 2), 1.4, 1.4);
      }
    } else if (look === 'grain') {
      ctx.strokeStyle = 'rgba(70,44,20,0.55)'; ctx.lineWidth = 1; ctx.beginPath();
      for (const y of [-half * 0.45, 0.05 * half, half * 0.5]) { ctx.moveTo(0, y); for (let x = 0; x < len; x += 9) ctx.quadraticCurveTo(x + 4.5, y + (x % 18 ? 1.3 : -1.3), Math.min(len, x + 9), y); }
      ctx.stroke();
    } else if (look === 'metal') {
      ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = Math.max(1, half * 0.25); ctx.beginPath(); ctx.moveTo(0, -half * 0.3); ctx.lineTo(len, -half * 0.3); ctx.stroke();
    }
  }

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d');
      this.field = document.createElement('canvas'); this.fctx = this.field.getContext('2d');
      this.trail = document.createElement('canvas'); this.tctx = this.trail.getContext('2d');
      this.wallLayer = document.createElement('canvas'); this.wctx = this.wallLayer.getContext('2d');
      this.wallsDirty = true;
      this.cssW = 1; this.cssH = 1; this.dpr = 1;
      this.frameNo = 0;
      this.range = { temp: { lo: 0, hi: 30, init: false }, speed: { lo: 0, hi: 1, init: false }, pressure: { lo: -1, hi: 1, init: false } };
      this.vel = [0, 0];
    }

    setSim(sim) {
      this.sim = sim;
      this.field.width = sim.nx; this.field.height = sim.ny;
      this.img = this.fctx.createImageData(sim.nx, sim.ny);
      this.px = new Uint32Array(this.img.data.buffer);
      this.sortBuf = new Float32Array(sim.n);
      this.rhArr = new Float32Array(sim.n);
      this.np = 2200;
      this.pxs = new Float32Array(this.np); this.pys = new Float32Array(this.np); this.life = new Float32Array(this.np);
      for (let i = 0; i < this.np; i++) this.spawn(i);
      this.resetRanges();
      this.fxp = []; this.fx = null; this._runoff = 0; this._dripLeft = 0;
      this.clearTrails(); this.wallsDirty = true;
    }
    resetRanges() { for (const k in this.range) this.range[k].init = false; }

    resize(cssW, cssH) {
      const dpr = this.dpr = window.devicePixelRatio || 1;
      this.cssW = cssW; this.cssH = cssH;
      for (const c of [this.canvas, this.trail, this.wallLayer]) { c.width = Math.max(1, Math.round(cssW * dpr)); c.height = Math.max(1, Math.round(cssH * dpr)); }
      this.wallsDirty = true;
    }
    clearTrails() { this.tctx.setTransform(1, 0, 0, 1, 0, 0); this.tctx.clearRect(0, 0, this.trail.width, this.trail.height); }
    viewChanged() { this.clearTrails(); this.wallsDirty = true; }

    // The layout changed grid (metres <-> feet): keep the flow lines where they are in the picture.
    rescale(k) { for (let i = 0; i < this.np; i++) { this.pxs[i] *= k; this.pys[i] *= k; } this.viewChanged(); }

    spawn(i) {
      const sim = this.sim;
      this.pxs[i] = Math.random() * sim.nx * sim.dx; this.pys[i] = Math.random() * sim.ny * sim.dx;
      this.life[i] = 2.5 + Math.random() * 5;
    }

    // Colour range of the layer on screen. Percentiles, so one hot cell at a
    // heater does not wash out the rest of the picture.
    updateRanges(state) {
      const sim = this.sim, { nf, fluid } = sim, buf = this.sortBuf;
      if (!nf) return;
      const sorted = (arr, abs) => {
        for (let k = 0; k < nf; k++) { const v = arr[fluid[k]]; buf[k] = abs && v < 0 ? -v : v; }
        const sub = buf.subarray(0, nf); sub.sort(); return sub;
      };
      const blend = (r, lo, hi) => {
        if (!r.init) { r.lo = lo; r.hi = hi; r.init = true; }
        else { r.lo += (lo - r.lo) * 0.25; r.hi += (hi - r.hi) * 0.25; }
      };
      const layer = state.layer;
      if (layer === 'temp') {
        if (state.range.auto) {
          // Where there are rooms, the scale is set by the air inside them, so that differences
          // from room to room and across a room show. Outdoor air much colder or warmer than that
          // simply takes the end colour. With no rooms, all the air sets the scale.
          let m = 0;
          for (const cells of sim.rooms || []) { if (cells.length < 40) continue; for (let q = 0; q < cells.length; q++) buf[m++] = sim.T[cells[q]]; }
          let s;
          if (m >= 40) { s = buf.subarray(0, m); s.sort(); this.rangeIndoor = true; } else { s = sorted(sim.T, false); m = nf; this.rangeIndoor = false; }
          let lo = s[Math.floor(m * 0.01)], hi = s[Math.min(m - 1, Math.floor(m * 0.99))];
          if (hi - lo < 3) { const mid = (lo + hi) / 2; lo = mid - 1.5; hi = mid + 1.5; }
          blend(this.range.temp, lo, hi);
        } else {
          const r = this.range.temp; r.lo = state.range.lo; r.hi = Math.max(state.range.lo + 0.5, state.range.hi); r.init = true;
        }
      } else if (layer === 'speed') {
        const s = sorted(sim.spd, false);
        blend(this.range.speed, 0, Math.max(0.2, s[Math.min(nf - 1, Math.floor(nf * 0.995))]));
      } else if (layer === 'pressure') {
        const s = sorted(sim.p, true);
        const m = Math.max(0.02, s[Math.min(nf - 1, Math.floor(nf * 0.99))]);
        blend(this.range.pressure, -m, m);
      }
    }

    // Range shown in the legend, in SI.
    legendRange(layer) {
      if (layer === 'smoke') return { lo: 0, hi: 0.5 };
      if (layer === 'co2') return { lo: 420, hi: 420 + CO2_SPAN };
      if (layer === 'rh') return { lo: 0, hi: 100 };
      return this.range[layer];
    }

    drawField(state) {
      const sim = this.sim, { n, nx, solid } = sim, px = this.px, layer = state.layer, lut = LUT[layer];
      let arr, lo = 0, hi = 1, smoke = false;
      if (layer === 'temp') { arr = sim.T; lo = this.range.temp.lo; hi = this.range.temp.hi; }
      else if (layer === 'speed') { arr = sim.spd; hi = this.range.speed.hi; }
      else if (layer === 'smoke') { arr = sim.smoke; smoke = true; }
      else if (layer === 'co2') { arr = sim.co2; hi = CO2_SPAN; }
      else if (layer === 'rh') {
        // relative humidity from the air's moisture and its temperature
        arr = this.rhArr; hi = 100;
        const rhOf = window.AirSim.psy.rhOf, T = sim.T, hum = sim.hum;
        for (let c = 0; c < n; c++) arr[c] = solid[c] ? 0 : 100 * rhOf(T[c], hum[c]);
      }
      else { arr = sim.p; lo = this.range.pressure.lo; hi = this.range.pressure.hi; }
      const k = 255 / (hi - lo), showSolids = layer === 'temp';
      // (a basement with a walk-out side: the ground beyond it is level with the floor, and is shown as grass, here and on the floor of the 3D view)
      const gz = sim.tgnd != null && sim.below ? sim.below.gz : null, ro = sim.roomOf, LAWN = layer === 'smoke' ? 0xff547860 : 0xff243422;
      for (let c = 0; c < n; c++) {
        let val;
        if (gz && ro[c] === -2 && gz[c] <= 1e-9) { px[c] = LAWN; continue; }
        if (solid[c] && !showSolids) {
          // air values only: borrow from the air next door so walls do not smear
          let s = 0, m = 0;
          const i = c % nx;
          if (i > 0 && !solid[c - 1]) { s += arr[c - 1]; m++; }
          if (i < nx - 1 && !solid[c + 1]) { s += arr[c + 1]; m++; }
          if (c >= nx && !solid[c - nx]) { s += arr[c - nx]; m++; }
          if (c + nx < n && !solid[c + nx]) { s += arr[c + nx]; m++; }
          if (!m) { px[c] = WALL_PX; continue; }
          val = s / m;
        } else val = arr[c];
        let idx = smoke ? 255 * (1 - Math.exp(-SMOKE_K * val)) : (val - lo) * k;
        idx = idx > 0 ? (idx < 255 ? idx | 0 : 255) : 0;   // NaN falls to 0
        px[c] = lut[idx];
      }
      this.fctx.putImageData(this.img, 0, 0);
    }

    stepParticles(state, dtFrame, dtVis) {
      const sim = this.sim, t = this.tctx, v = state.view, sc = v.scale, vel = this.vel;
      t.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      t.globalCompositeOperation = 'destination-out';
      t.fillStyle = 'rgba(0,0,0,0.085)';
      t.fillRect(0, 0, this.cssW, this.cssH);
      t.globalCompositeOperation = 'source-over';
      const paths = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
      const { pxs, pys, life } = this;
      for (let i = 0; i < this.np; i++) {
        const x = pxs[i], y = pys[i];
        sim.velAt(x, y, vel);
        const sp = Math.hypot(vel[0], vel[1]);
        const x2 = x + vel[0] * dtVis, y2 = y + vel[1] * dtVis;
        life[i] -= dtFrame;
        const c = sim.cellAt(x2, y2);
        if (life[i] <= 0 || c < 0 || sim.solid[c]) { this.spawn(i); continue; }
        pxs[i] = x2; pys[i] = y2;
        if (sp < 0.015) continue;
        const p = paths[sp < 0.1 ? 0 : sp < 0.3 ? 1 : sp < 0.9 ? 2 : 3];
        p.moveTo((x - v.x) * sc, (y - v.y) * sc); p.lineTo((x2 - v.x) * sc, (y2 - v.y) * sc);
      }
      const dark = state.layer === 'smoke' || state.layer === 'pressure' || state.layer === 'rh';
      const alpha = [0.2, 0.36, 0.52, 0.7];
      t.lineWidth = 1.15; t.lineCap = 'round';
      for (let b = 0; b < 4; b++) {
        t.strokeStyle = dark ? `rgba(18,28,40,${alpha[b]})` : `rgba(255,255,255,${alpha[b]})`;
        t.stroke(paths[b]);
      }
    }

    drawWalls(state) {
      const ctx = this.wctx, scene = state.scene, v = state.view, sc = v.scale, dx = scene.dx;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, this.cssW, this.cssH);
      ctx.lineCap = 'round';
      // (a wall is drawn where the grid has it and as thick: S.rasterLine, S.rasterHalf)
      for (const w0 of scene.walls) {
        const w = S.rasterLine(w0, dx), half = S.rasterHalf(w.t, dx);
        ctx.strokeStyle = (S.MATERIALS[w0.mat] || S.MATERIALS.insulated).color;
        ctx.lineWidth = 2 * half * sc;
        ctx.beginPath(); ctx.moveTo((w.x1 - v.x) * sc, (w.y1 - v.y) * sc); ctx.lineTo((w.x2 - v.x) * sc, (w.y2 - v.y) * sc); ctx.stroke();
      }
      // what each wall is built from, once it is wide enough on screen to show it
      for (const w0 of scene.walls) {
        const w = S.rasterLine(w0, dx), half = S.rasterHalf(w.t, dx) * sc, len = S.wallLen(w) * sc;
        if (half < 2.6 || len < 4) continue;
        ctx.save();
        ctx.translate((w.x1 - v.x) * sc, (w.y1 - v.y) * sc);
        ctx.rotate(Math.atan2(w.y2 - w.y1, w.x2 - w.x1));
        ctx.lineCap = 'butt';
        wallDetail(ctx, WALL_LOOK[w0.mat] || 'plain', len, half, sc);
        ctx.restore();
      }
      for (const o of scene.openings) {
        const w0 = S.wallById(scene, o.wall);
        if (!w0) continue;
        const w = S.rasterLine(w0, dx), half = S.rasterHalf(w.t, dx) * sc, a = (o.pos - o.w / 2) * sc, len = o.w * sc;
        ctx.save();
        ctx.translate((w.x1 - v.x) * sc, (w.y1 - v.y) * sc);
        ctx.rotate(Math.atan2(w.y2 - w.y1, w.x2 - w.x1));
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = '#000';
        ctx.fillRect(a, -half - 1, len, 2 * half + 2);
        ctx.globalCompositeOperation = 'source-over';
        // the frame at each side of the opening
        const j = Math.max(1.5, Math.min(3, len * 0.06));
        ctx.fillStyle = o.kind === 'door' || o.kind === 'gap' ? '#d7c3a4' : '#eef3f7';
        ctx.fillRect(a, -half, j, 2 * half); ctx.fillRect(a + len - j, -half, j, 2 * half);
        if (!o.open) {
          if (o.kind === 'door') {
            // a closed door: the slab in its frame, with a handle
            const th = Math.max(2, Math.min(half * 0.9, 0.05 * sc));
            ctx.fillStyle = S.doorOf(o).sun ? '#9fd4ff' : '#b07f4e'; ctx.fillRect(a + j, -th / 2, len - 2 * j, th);      // (a glass door: the colour of glass)
            ctx.strokeStyle = 'rgba(60,36,14,0.8)'; ctx.lineWidth = 1; ctx.strokeRect(a + j + 0.5, -th / 2 + 0.5, len - 2 * j - 1, th - 1);
            ctx.fillStyle = '#e8d9a8'; ctx.beginPath(); ctx.arc(a + len - j - Math.max(3, len * 0.1), 0, Math.max(1, th * 0.28), 0, 7); ctx.fill();
          } else if (o.kind === 'vent') {
            // a shut vent: a dark louvre with slats
            ctx.fillStyle = '#3a424c'; ctx.fillRect(a + j, -half * 0.7, len - 2 * j, half * 1.4);
            ctx.strokeStyle = '#aeb9c5'; ctx.lineWidth = 1; ctx.beginPath();
            for (let q = a + j + 2; q < a + len - j - 1; q += 3) { ctx.moveTo(q, -half * 0.55); ctx.lineTo(q, half * 0.55); }
            ctx.stroke();
          } else {
            // closed glass: one line per pane
            const panes = o.glazing === 'single' ? 1 : o.glazing === 'triple' ? 3 : 2, gap = Math.max(1.5, Math.min(half * 0.45, 3));
            ctx.fillStyle = 'rgba(150,210,255,0.22)'; ctx.fillRect(a + j, -half * 0.55, len - 2 * j, half * 1.1);
            ctx.strokeStyle = '#a9dbff'; ctx.lineWidth = 1.2; ctx.beginPath();
            for (let k = 0; k < panes; k++) { const y = (k - (panes - 1) / 2) * gap; ctx.moveTo(a + j, y); ctx.lineTo(a + len - j, y); }
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }

    // The colours of the air as an image (this.field), without drawing the flat picture: for the 3D view.
    prepare(state) {
      this.animT = (this.animT || 0) + (state.playing ? 0.016 : 0);
      if (this.frameNo++ % 8 === 0 || !(this.range[state.layer] || { init: true }).init) this.updateRanges(state);
      this.drawField(state);
    }

    draw(app, dtFrame, dtVis) {
      const state = app.state, scene = state.scene, sim = this.sim, ctx = this.ctx;
      const v = state.view, sc = v.scale, X = (x) => (x - v.x) * sc, Y = (y) => (y - v.y) * sc;
      const W = S.sceneW(scene), H = S.sceneH(scene), editor = app.editor;
      this.app = app;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#0a0c10';
      ctx.fillRect(0, 0, this.cssW, this.cssH);

      this.animT = (this.animT || 0) + (state.playing ? dtFrame : 0);
      this.sideView = scene.mode === 'section';
      if (this.frameNo++ % 8 === 0 || !(this.range[state.layer] || { init: true }).init) this.updateRanges(state);
      this.drawField(state);
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.field, X(0), Y(0), W * sc, H * sc);

      if (state.particles) {
        if (state.playing && dtVis > 0) this.stepParticles(state, dtFrame, dtVis);
        ctx.save(); ctx.beginPath(); ctx.rect(X(0), Y(0), W * sc, H * sc); ctx.clip();
        ctx.drawImage(this.trail, 0, 0, this.cssW, this.cssH);
        ctx.restore();
      }

      this.drawBlueprint(ctx, app);
      this.drawStoreyUnder(ctx, state);

      // drawing grid while a drawing tool is active
      if (state.tool !== 'select' && state.tool !== 'erase') {
        // (the lines things snap to; where they would be closer than 7 px, every 2nd, 5th or 10th of them)
        const st = S.snapSteps(scene), off = st.off || 0;
        let g = st.coarse;
        for (const k of [2, 5, 10, 20, 50]) { if (g * sc >= 7) break; g = st.coarse * k; }
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = off; x <= W + 1e-6; x += g) { ctx.moveTo(Math.round(X(x)) + 0.5, Y(0)); ctx.lineTo(Math.round(X(x)) + 0.5, Y(H)); }
        for (let y = off; y <= H + 1e-6; y += g) { ctx.moveTo(X(0), Math.round(Y(y)) + 0.5); ctx.lineTo(X(W), Math.round(Y(y)) + 0.5); }
        ctx.strokeStyle = state.layer === 'smoke' ? 'rgba(0,0,0,0.10)' : 'rgba(255,255,255,0.08)';
        ctx.stroke();
      }

      // a basement: what lies outside its walls is the ground
      if (this.sim.tgnd != null && this.sim.roomOf) {
        const ro = this.sim.roomOf, nx = this.sim.nx, ny = this.sim.ny, dx = this.sim.dx, vw = state.view, s = vw.scale;
        // (beyond a walk-out side the ground is level with the floor: grass there, not earth up the wall)
        const gz = this.sim.below && this.sim.below.gz, earth = state.layer === 'smoke' ? 'rgba(92,70,48,0.9)' : 'rgba(46,33,22,0.92)', lawn = state.layer === 'smoke' ? 'rgba(96,120,84,0.9)' : 'rgba(34,52,36,0.94)';
        for (let j = 0; j < ny; j++) {
          let i0 = -1, kind = 0;
          for (let i = 0; i <= nx; i++) {
            const c = i + j * nx, k = i < nx && ro[c] === -2 ? (gz && gz[c] <= 1e-9 ? 2 : 1) : 0;
            if (k !== kind) {
              if (kind) { ctx.fillStyle = kind === 2 ? lawn : earth; ctx.fillRect((i0 * dx - vw.x) * s, (j * dx - vw.y) * s, (i - i0) * dx * s + 0.6, dx * s + 0.6); }
              kind = k; i0 = i;
            }
          }
        }
      }
      if (this.wallsDirty) { this.drawWalls(state); this.wallsDirty = false; }
      ctx.globalAlpha = state.layer === 'temp' ? 0.6 : 0.97;
      ctx.drawImage(this.wallLayer, 0, 0, this.cssW, this.cssH);
      ctx.globalAlpha = 1;

      // water (blue) or frost (white) sitting on cold surfaces
      {
        const wet = sim.wet, T = sim.T, solid = sim.solid, nx = sim.nx, cs = sim.dx * sc, n = sim.n;
        for (let c = 0; c < n; c++) {
          const m = wet[c];
          if (m < 0.0005 || !solid[c]) continue;
          const a = 0.3 + 0.6 * Math.min(1, m / 0.05);
          ctx.fillStyle = T[c] < 0 ? `rgba(255,255,255,${a})` : `rgba(70,180,255,${a})`;
          ctx.fillRect(X((c % nx) * sim.dx), Y(((c / nx) | 0) * sim.dx), cs + 0.5, cs + 0.5);
        }
      }

      // open windows and doors
      for (const o of scene.openings) {
        if (!o.open) continue;
        const w = S.wallById(scene, o.wall); if (!w) continue;
        const half = S.rasterHalf(w.t, scene.dx) * sc, a = (o.pos - o.w / 2) * sc, len = o.w * sc;
        ctx.save();
        ctx.translate(X(w.x1), Y(w.y1)); ctx.rotate(Math.atan2(w.y2 - w.y1, w.x2 - w.x1));
        ctx.lineCap = 'round';
        if (scene.mode === 'section' || o.kind === 'vent' || o.kind === 'gap' || o.dock) {
          // seen from the side an open opening is just a gap (as is an open vent, an opening with no door, and a dock door rolled up): mark it with a dashed line
          ctx.setLineDash([4, 4]); ctx.lineWidth = 1.5; ctx.strokeStyle = o.kind === 'door' || o.kind === 'gap' ? '#e0b98c' : '#bfe3ff';
          ctx.beginPath(); ctx.moveTo(a, 0); ctx.lineTo(a + len, 0); ctx.stroke();
        } else if (o.kind === 'door') {
          // seen from above: the door stands open at its hinge, with the arc it swings through
          ctx.strokeStyle = 'rgba(224,196,160,0.55)'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
          ctx.beginPath(); ctx.arc(a, half, len, 0, Math.PI / 2); ctx.stroke();
          ctx.setLineDash([]);
          const th = Math.max(2, Math.min(4, 0.045 * sc));
          ctx.fillStyle = '#b07f4e'; ctx.fillRect(a, half, th, len);
          ctx.strokeStyle = 'rgba(60,36,14,0.8)'; ctx.strokeRect(a + 0.5, half + 0.5, th - 1, len - 1);
        } else {
          // an open window: two sashes swung outward
          const leaf = len * 0.42;
          ctx.strokeStyle = '#bfe3ff'; ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(a, -half); ctx.lineTo(a + leaf * 0.5, -half - leaf * 0.87);
          ctx.moveTo(a + len, -half); ctx.lineTo(a + len - leaf * 0.5, -half - leaf * 0.87);
          ctx.stroke();
        }
        ctx.restore();
      }

      this.drawSun(ctx, app);
      this.drawSnow(ctx, app, dtFrame);
      this.drawRoof(ctx, app);
      this.drawDucts(ctx, app);
      for (const d of scene.devices) if (d.kind === 'radiant' || d.kind === 'well') this.drawDevice(ctx, d, X(d.x), Y(d.y), sc, 1, app.unitState(d));
      for (const d of scene.devices) if (d.kind !== 'radiant' && d.kind !== 'well') this.drawDevice(ctx, d, X(d.x), Y(d.y), sc, 1, d.kind === 'register' ? app.registerLook(d) : app.unitState(d));
      this.updateEffects(app, state.playing ? Math.min(0.05, dtFrame) : 0);
      this.drawEffects(ctx, app);

      // field edge, ground in side view
      ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(X(0)) + 0.5, Math.round(Y(0)) + 0.5, Math.round(W * sc), Math.round(H * sc));
      if (scene.mode === 'section') {
        // the ground: a strip of earth with grass along the top
        const gy = Y(H), gh = 16;
        ctx.fillStyle = lin(ctx, 0, gy, 0, gy + gh, '#5b4a37', '#2a231b'); ctx.fillRect(X(0), gy, W * sc, gh);
        ctx.fillStyle = '#5f8f4a'; ctx.fillRect(X(0), gy, W * sc, 2.5);
        ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.font = FONT; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
        ctx.fillText('ground', X(0) + 6, gy + 9.5);
      }
      this.drawWind(ctx, app, X(0) + 10, Y(0) + 10);
      this._dimRects = state.dims ? this.drawDims(ctx, app) : [];
      if (state.labels) this.drawLabels(ctx, app);
      if (scene.mode === 'plan') this.drawCutLine(ctx, app);

      // hover and selection
      const hov = editor.hover;
      if (hov && !app.isPicked(hov.type, hov.obj.id)) {
        this.outline(ctx, state, hov.type, hov.obj, state.tool === 'erase' ? '#ff6b6b' : 'rgba(255,255,255,0.75)', 1.5, false);
      }
      const selObj = app.getSelected();
      if (state.multi) { for (const it of app.picked()) this.outline(ctx, state, it.type, it.obj, ACCENT, 2, false); }      // several picked: each outlined, no handles
      else if (selObj && state.sel.type === 'room') {
        // the selected room: a dashed frame around it
        const info = this.roomInfo(scene).find((r) => r.index === selObj.room);
        if (info) {
          const [x0, y0, x1, y1] = info.box;
          ctx.save();
          ctx.fillStyle = 'rgba(76,194,255,0.07)'; ctx.strokeStyle = ACCENT; ctx.lineWidth = 2; ctx.setLineDash([7, 5]);
          ctx.beginPath(); ctx.roundRect(X(x0) + 2, Y(y0) + 2, (x1 - x0) * sc - 4, (y1 - y0) * sc - 4, 4); ctx.fill(); ctx.stroke();
          ctx.restore();
        }
      } else if (selObj && state.sel.type !== 'roof') this.outline(ctx, state, state.sel.type, selObj, ACCENT, 2, true);      // (a selected roof is marked by its own outline)
      const turning = editor.drag && editor.drag.kind === 'rotate' ? editor.drag.obj : null;
      if (turning) this.label(ctx, Math.round(turning.angle) + '°', X(turning.x), Y(turning.y) - Math.hypot(turning.w, turning.h) / 2 * sc - 18, 'center', true);

      if (editor.ghost) this.drawGhost(ctx, state, editor.ghost, app);
      this.drawScaleBar(ctx, sc, state.units === 'us');
    }

    // A picture of a floor plan laid on the field, to trace walls over. `scene.blueprint` says where it lies and how
    // big it is; the app holds the picture (app.blueprint). It shows through at the strength set for it: as it is, or
    // only its dark lines (multiplied onto the colours), or its lines turned light (for line drawings on white paper).
    // A building of several storeys: the walls of the storey under the one shown (of the one over it, on the lowest),
    // as faint dashed lines under the drawing, to line this storey's walls up with.
    drawStoreyUnder(ctx, state) {
      const scene = state.scene, n = S.storeyCount(scene);
      if (n < 2 || scene.mode !== 'plan') return;
      const now = S.storeyNow(scene), plan = S.storeyPlan(scene, now > 0 ? now - 1 : 1), v = state.view, sc = v.scale;
      ctx.save();
      ctx.strokeStyle = state.layer === 'smoke' ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.42)'; ctx.lineWidth = 1.5; ctx.setLineDash([7, 5]);
      ctx.beginPath();
      for (const w of plan.walls) { ctx.moveTo((w.x1 - v.x) * sc, (w.y1 - v.y) * sc); ctx.lineTo((w.x2 - v.x) * sc, (w.y2 - v.y) * sc); }
      ctx.stroke();
      // the stairs and open wells in the floor of the storey above: the holes in this storey's ceiling
      if (now < n - 1) {
        ctx.strokeStyle = state.layer === 'smoke' ? 'rgba(0,0,0,0.6)' : 'rgba(255,255,255,0.8)'; ctx.fillStyle = state.layer === 'smoke' ? 'rgba(0,0,0,0.6)' : 'rgba(255,255,255,0.8)';
        ctx.lineWidth = 1.4; ctx.setLineDash([5, 4]); ctx.font = '600 10px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        for (const d of S.storeyPlan(scene, now + 1).devices) {
          if (d.kind === 'riser') {
            // (the foot of a riser of the storey above: a duct end here joins it)
            const r = Math.max(5, 0.5 * Math.min(d.w, d.h) * sc);
            ctx.save(); ctx.translate((d.x - v.x) * sc, (d.y - v.y) * sc); ctx.globalAlpha = d.on === false ? 0.4 : 1;
            ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.moveTo(-r * 0.7, -r * 0.7); ctx.lineTo(r * 0.7, r * 0.7); ctx.moveTo(-r * 0.7, r * 0.7); ctx.lineTo(r * 0.7, -r * 0.7); ctx.stroke();
            if (sc > 40) ctx.fillText('riser above', 0, r + 9);
            ctx.restore();
            continue;
          }
          if (d.kind !== 'well') continue;
          ctx.save();
          ctx.translate((d.x - v.x) * sc, (d.y - v.y) * sc); ctx.rotate(d.angle * Math.PI / 180);
          ctx.globalAlpha = d.on === false ? 0.4 : 1;
          ctx.strokeRect(-d.w * sc / 2, -d.h * sc / 2, d.w * sc, d.h * sc);
          if (Math.min(d.w, d.h) * sc > 14 && Math.max(d.w, d.h) * sc > 44) { if (d.h > d.w) ctx.rotate(-Math.PI / 2); ctx.fillText(d.on === false ? 'shut above' : 'open above', 0, 0); }
          ctx.restore();
        }
      }
      ctx.restore();
    }
    drawBlueprint(ctx, app) {
      const state = app.state, b = state.scene.blueprint, pic = app.blueprint;
      if (!b || !pic || !pic.img || pic.id !== b.id || state.scene.mode !== 'plan') return;
      const v = state.view, sc = v.scale, w = b.pw * b.mpp * sc, h = b.ph * b.mpp * sc, tool = state.tool === 'blueprint';
      if (!b.show && !tool) return;
      ctx.save();
      ctx.translate((b.cx - v.x) * sc, (b.cy - v.y) * sc); ctx.rotate(b.rot * Math.PI / 180);
      ctx.globalAlpha = b.show ? b.opacity : 0.25;
      ctx.globalCompositeOperation = b.look === 'dark' ? 'multiply' : b.look === 'light' ? 'screen' : 'source-over';
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(b.look === 'light' ? pic.light() : pic.img, -w / 2, -h / 2, w, h);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      if (tool) {
        // its edge, while it is the thing being worked on
        ctx.strokeStyle = ACCENT; ctx.lineWidth = 1.5; ctx.setLineDash([7, 5]);
        ctx.strokeRect(-w / 2, -h / 2, w, h);
      }
      ctx.restore();
    }

    // The roof of a floor plan, seen from above. See-through: its edge and ridge as dashed lines, and
    // what lies on the eaves (snow white, ice blue, water dark blue), which is where ice dams grow.
    // Shown: the whole roof, shaded by its slopes, with the snow and ice on it.
    drawRoof(ctx, app) {
      const state = app.state, sim = this.sim, R = sim.planRoof;
      if (!R || !R.cells.length || state.roofShow === 'off') return;
      const v = state.view, sc = v.scale, X = (x) => (x - v.x) * sc, Y = (y) => (y - v.y) * sc, dx = R.dx, nx = R.nx, ny = R.ny;
      const solid = state.roofShow === 'solid', cells = R.cells, rhoS = sim.snowDensity;
      if (!this.roofCan) { this.roofCan = document.createElement('canvas'); this.roofCtx = this.roofCan.getContext('2d'); }
      if (this.roofCan.width !== nx || this.roofCan.height !== ny) { this.roofCan.width = nx; this.roofCan.height = ny; this.roofFor = null; }
      if (this.roofFor !== R.order || this.roofMode !== state.roofShow || this.frameNo % 10 === 1) {
        const im = this.roofCtx.createImageData(nx, ny), px = new Uint32Array(im.data.buffer);
        const rgba = (r, g, b, a) => ((a * 255) << 24 | b << 16 | g << 8 | r) >>> 0;
        for (let k = 0; k < cells.length; k++) {
          const c = cells[k];
          if (!solid && R.cover[c] !== 2) continue;
          const snow = R.swe[c] / rhoS, ice = R.ice[c] / 917, water = R.water[c] / 1000;
          if (snow > 0.003) {
            // snow, tinted blue where ice has built up under it
            const t = Math.min(1, ice / 0.02);
            px[c] = rgba(244 - 110 * t | 0, 248 - 50 * t | 0, 252, solid ? 0.96 : 0.9);
          } else if (ice > 0.0003) px[c] = rgba(142, 203, 255, 0.55 + 0.4 * Math.min(1, ice / 0.01));
          else if (water > 0.0002) px[c] = rgba(47, 143, 255, 0.75);
          else if (solid) { const sh = Math.max(0.72, Math.min(1.25, 1 + 0.45 * (-R.gx[c] - R.gy[c]))); px[c] = rgba(Math.min(255, 119 * sh) | 0, Math.min(255, 105 * sh) | 0, Math.min(255, 95 * sh) | 0, 0.97); }
        }
        this.roofCtx.putImageData(im, 0, 0);
        this.roofFor = R.order; this.roofMode = state.roofShow;
        // the edge of the roof, and the lines where two slopes meet (ridge, hips)
        const edge = [], ridge = [], cov = R.cover, sg = (q) => (q > 1e-6 ? 1 : q < -1e-6 ? -1 : 0);
        for (let k = 0; k < cells.length; k++) {
          const c = cells[k], i = c % nx, j = (c / nx) | 0, x0 = i * dx, y0 = j * dx, x1 = x0 + dx, y1 = y0 + dx;
          if (j === 0 || !cov[c - nx]) edge.push(x0, y0, x1, y0);
          if (j === ny - 1 || !cov[c + nx]) edge.push(x0, y1, x1, y1);
          if (i === 0 || !cov[c - 1]) edge.push(x0, y0, x0, y1);
          if (i === nx - 1 || !cov[c + 1]) edge.push(x1, y0, x1, y1);
          if (i < nx - 1 && cov[c + 1] && (sg(R.gx[c]) !== sg(R.gx[c + 1]) || sg(R.gy[c]) !== sg(R.gy[c + 1]))) ridge.push(x1, y0, x1, y1);
          if (j < ny - 1 && cov[c + nx] && (sg(R.gx[c]) !== sg(R.gx[c + nx]) || sg(R.gy[c]) !== sg(R.gy[c + nx]))) ridge.push(x0, y1, x1, y1);
        }
        this.roofEdge = edge; this.roofRidge = ridge;
      }
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.roofCan, X(0), Y(0), nx * dx * sc, ny * dx * sc);
      const stroke = (list) => { ctx.beginPath(); for (let q = 0; q < list.length; q += 4) { ctx.moveTo(X(list[q]), Y(list[q + 1])); ctx.lineTo(X(list[q + 2]), Y(list[q + 3])); } ctx.stroke(); };
      const selected = state.sel && state.sel.type === 'roof';
      ctx.lineWidth = selected ? 2 : 1.3; ctx.strokeStyle = selected ? ACCENT : solid ? 'rgba(20,16,14,0.8)' : 'rgba(226,214,200,0.75)';
      ctx.setLineDash(solid ? [] : [7, 4]); stroke(this.roofEdge || []);
      ctx.setLineDash(solid ? [] : [2, 4]); ctx.lineWidth = 1.2; ctx.strokeStyle = solid ? 'rgba(20,16,14,0.7)' : 'rgba(226,214,200,0.6)'; stroke(this.roofRidge || []);
      ctx.restore();
    }

    // Where the Side view cuts the building: a dashed line across the plan, with arrows the way it looks.
    drawCutLine(ctx, app) {
      const state = app.state, scene = state.scene, v = state.view, sc = v.scale, X = (x) => (x - v.x) * sc, Y = (y) => (y - v.y) * sc;
      const c = S.cutOf(scene), W = S.sceneW(scene), H = S.sceneH(scene), hot = app.editor.hoverCut || (app.editor.drag && app.editor.drag.kind === 'cut');
      ctx.save();
      ctx.strokeStyle = hot ? '#ffffff' : 'rgba(76,194,255,0.8)'; ctx.fillStyle = ctx.strokeStyle; ctx.lineWidth = hot ? 2 : 1.4;
      ctx.setLineDash([12, 5, 2, 5]);
      ctx.beginPath();
      if (c.dir === 'x') { ctx.moveTo(X(0), Y(c.at)); ctx.lineTo(X(W), Y(c.at)); } else { ctx.moveTo(X(c.at), Y(0)); ctx.lineTo(X(c.at), Y(H)); }
      ctx.stroke(); ctx.setLineDash([]);
      // arrow heads at both ends, pointing the way the Side view looks
      const tri = (x, y, dx, dy) => { ctx.beginPath(); ctx.moveTo(x + dx * 11, y + dy * 11); ctx.lineTo(x - dy * 5, y + dx * 5); ctx.lineTo(x + dy * 5, y - dx * 5); ctx.closePath(); ctx.fill(); };
      if (c.dir === 'x') { tri(X(0) + 16, Y(c.at), 0, -1); tri(X(W) - 16, Y(c.at), 0, -1); this.label(ctx, 'Side view', X(0) + 34, Y(c.at) - 13, 'left'); }
      else { tri(X(c.at), Y(0) + 16, 1, 0); tri(X(c.at), Y(H) - 16, 1, 0); this.label(ctx, 'Side view', X(c.at) + 18, Y(0) + 36, 'left'); }
      ctx.restore();
    }

    // Ducts: sheet metal or ribbed flex, drawn to their real width, with a wrap when insulated.
    // Dashes run along each one the way its air is going, faster for faster air, in the colour
    // of what it carries (orange for warmed air, blue for cooled, pale for room air going back).
    drawDucts(ctx, app) {
      const state = app.state, scene = state.scene, ducts = scene.ducts || [];
      if (!ducts.length) return;
      const v = state.view, sc = v.scale, X = (x) => (x - v.x) * sc, Y = (y) => (y - v.y) * sc, t = this.animT || 0;
      for (const k of ducts) {
        const L = S.ductLen(k) * sc;
        if (L < 1) continue;
        const look = app.ductLook(k), wpx = Math.max(5, look.size * sc), half = wpx / 2;
        const wrap = k.ins && k.ins !== 'none' ? Math.max(1.5, Math.min(4, wpx * 0.16)) : 0;
        ctx.save();
        ctx.translate(X(k.x1), Y(k.y1)); ctx.rotate(Math.atan2(k.y2 - k.y1, k.x2 - k.x1));
        ctx.globalAlpha = look.side ? 0.94 : 0.62;
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 5; ctx.shadowOffsetY = 1.5;
        ctx.fillStyle = wrap ? '#5d6671' : '#8b95a1';
        ctx.fillRect(0, -half - wrap, L, wpx + 2 * wrap);
        ctx.restore();
        const g = ctx.createLinearGradient(0, -half, 0, half);
        if (k.kind === 'flex') { g.addColorStop(0, '#aab2bb'); g.addColorStop(0.4, '#d5dae0'); g.addColorStop(1, '#6f7884'); }
        else { g.addColorStop(0, '#c4ccd4'); g.addColorStop(0.38, '#f3f6f9'); g.addColorStop(1, '#8792a0'); }
        ctx.fillStyle = g; ctx.fillRect(0, -half, L, wpx);
        // seams of sheet metal, or the ribs of flex
        ctx.beginPath();
        if (k.kind === 'flex') { for (let x = 2; x < L; x += 4) { ctx.moveTo(x, -half); ctx.lineTo(x, half); } ctx.strokeStyle = 'rgba(40,48,58,0.38)'; }
        else { const gap = Math.max(18, 0.9 * sc); for (let x = gap; x < L - 4; x += gap) { ctx.moveTo(x, -half); ctx.lineTo(x, half); } ctx.strokeStyle = 'rgba(40,48,58,0.45)'; }
        ctx.lineWidth = 1; ctx.stroke();
        if (look.tone === 'warm' || look.tone === 'cool') { ctx.fillStyle = look.tone === 'warm' ? 'rgba(255,110,40,0.24)' : 'rgba(50,150,255,0.26)'; ctx.fillRect(0, -half, L, wpx); }
        ctx.strokeStyle = INKY; ctx.lineWidth = 1; ctx.strokeRect(0.5, -half - wrap + 0.5, L - 1, wpx + 2 * wrap - 1);
        if (k.where === 'out') {
          // outside the heated space: a dashed edge
          ctx.setLineDash([5, 4]); ctx.strokeStyle = 'rgba(160,205,255,0.9)'; ctx.lineWidth = 1.2;
          ctx.strokeRect(-0.5, -half - wrap - 1.5, L + 1, wpx + 2 * wrap + 3); ctx.setLineDash([]);
        }
        if (look.bad) {
          ctx.setLineDash([6, 4]); ctx.strokeStyle = '#ff6b6b'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(L, 0); ctx.stroke(); ctx.setLineDash([]);
        } else if (look.q > 1e-6) {
          const dash = Math.max(5, Math.min(12, wpx * 0.9)), speed = Math.max(14, Math.min(90, look.v * 14));
          ctx.setLineDash([dash, dash * 1.6]); ctx.lineDashOffset = -look.dir * t * speed;
          ctx.strokeStyle = look.tone === 'warm' ? 'rgba(214,72,10,0.9)' : look.tone === 'cool' ? 'rgba(20,110,220,0.9)' : 'rgba(40,52,66,0.75)';
          ctx.lineWidth = Math.max(1.6, Math.min(5, wpx * 0.24)); ctx.lineCap = 'butt';
          ctx.beginPath(); ctx.moveTo(1, 0); ctx.lineTo(L - 1, 0); ctx.stroke(); ctx.setLineDash([]);
        }
        if (k.damper != null && k.damper < 100 && L > 16) {
          // damper blade near the start of the run, turned as far as it is shut
          const a = (1 - k.damper / 100) * Math.PI / 2, x = Math.min(L / 2, 12 + half), r = half - 0.5;
          ctx.strokeStyle = '#1a2028'; ctx.lineWidth = 2.2; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(x - Math.cos(a) * r, -Math.sin(a) * r); ctx.lineTo(x + Math.cos(a) * r, Math.sin(a) * r); ctx.stroke();
          ctx.fillStyle = '#ffd84d'; ctx.beginPath(); ctx.arc(x, 0, 2, 0, 7); ctx.fill();
        }
        ctx.restore();
      }
      // collars where runs meet
      const net = this.sim.ductNet;
      if (net) {
        for (const n of net.nodes) {
          if (n.edges.length < 2) continue;
          let D = 0;
          for (const e of n.edges) D = Math.max(D, e.D || e.duct.size || 0.2);
          const r = Math.max(3.5, D * sc / 2 + 1);
          ctx.fillStyle = '#aab3bd'; ctx.strokeStyle = INKY; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(X(n.x), Y(n.y), r, 0, 7); ctx.fill(); ctx.stroke();
        }
      }
    }

    // The sun: a yellow wash on every surface and patch of floor it is warming (stronger where more
    // lands), and the sun itself at the edge of the picture it shines from. At night in a
    // day-and-night run, a moon instead.
    drawSun(ctx, app) {
      const state = app.state, sim = this.sim, v = state.view, sc = v.scale, dx = sim.dx, nx = sim.nx;
      const X = (x) => (x - v.x) * sc, Y = (y) => (y - v.y) * sc;
      const W = nx * dx, H = sim.ny * dx, sun = sim.sunNow || { I: 0 }, wx = sim.weather || {};
      const t = this.animT || 0;
      if (sun.I > 0) {
        const { solar, massS, n } = sim, cs = dx * sc, k = dx / sun.I;
        for (let c = 0; c < n; c++) {
          const q = solar[c] + massS[c];
          if (q <= 0) continue;
          ctx.fillStyle = `rgba(255,214,64,${(0.12 + 0.42 * Math.min(1, q * k)).toFixed(3)})`;
          ctx.fillRect(X((c % nx) * dx), Y(((c / nx) | 0) * dx), cs + 0.5, cs + 0.5);
        }
        // where it shines from: back along the light from the middle of the picture, just inside the edge
        const mx = W / 2, my = H / 2, m = 34 / sc;
        const reach = Math.min(Math.abs(sun.dx) > 1e-6 ? (W / 2 - m) / Math.abs(sun.dx) : 1e9, Math.abs(sun.dy) > 1e-6 ? (H / 2 - m) / Math.abs(sun.dy) : 1e9);
        const sx = X(mx - sun.dx * reach), sy = Y(my - sun.dy * reach);
        ctx.save();
        const glow = ctx.createRadialGradient(sx, sy, 4, sx, sy, 38);
        glow.addColorStop(0, 'rgba(255,236,150,0.75)'); glow.addColorStop(1, 'rgba(255,220,90,0)');
        ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(sx, sy, 38, 0, 7); ctx.fill();
        ctx.strokeStyle = 'rgba(255,224,100,0.95)'; ctx.lineWidth = 2; ctx.lineCap = 'round';
        ctx.beginPath();
        for (let q = 0; q < 8; q++) { const a = t * 0.25 + q * Math.PI / 4; ctx.moveTo(sx + Math.cos(a) * 16, sy + Math.sin(a) * 16); ctx.lineTo(sx + Math.cos(a) * 22, sy + Math.sin(a) * 22); }
        ctx.stroke();
        ctx.fillStyle = '#ffd94a'; ctx.beginPath(); ctx.arc(sx, sy, 11, 0, 7); ctx.fill();
        ctx.strokeStyle = 'rgba(120,80,0,0.55)'; ctx.lineWidth = 1; ctx.stroke();
        // a few faint beams, so its direction reads at a glance
        ctx.strokeStyle = 'rgba(255,226,120,0.16)'; ctx.lineWidth = 6;
        ctx.beginPath();
        for (const o of [-18, 0, 18]) { const ox = -sun.dy * o, oy = sun.dx * o; ctx.moveTo(sx + ox + sun.dx * 26, sy + oy + sun.dy * 26); ctx.lineTo(sx + ox + sun.dx * 95, sy + oy + sun.dy * 95); }
        ctx.stroke();
        ctx.restore();
        this.label(ctx, 'Sun ' + app.fmt.sun(sun.I), sx, sy + (sy < Y(H / 2) ? 34 : -34), 'center');
      } else if (wx.mode && wx.mode !== 'steady') {
        // night
        const sx = X(W) - 46, sy = Y(0) + 44;
        ctx.save();
        ctx.fillStyle = '#e8edf5'; ctx.beginPath(); ctx.arc(sx, sy, 11, 0, 7); ctx.fill();
        ctx.globalCompositeOperation = 'destination-out'; ctx.beginPath(); ctx.arc(sx + 5, sy - 3, 10, 0, 7); ctx.fill();
        ctx.restore();
        this.label(ctx, 'Night', sx - 34, sy, 'center');
      }
    }

    // Snow (white), ice (pale blue) and pooled meltwater (blue) lying on the roof, drawn to
    // scale above the roof line. Ice and pooled water that would be thinner than a couple of
    // pixels are drawn that thick so they can be seen; the pop-up gives the real numbers.
    // Icicles hang where ice has built up at an edge. Falling snow and rain are drawn too.
    drawSnow(ctx, app, dtFrame) {
      const state = app.state, scene = state.scene, sim = this.sim, R = sim.roof;
      if (!R) return;
      const v = state.view, sc = v.scale, dx = sim.dx, nx = sim.nx;
      const X = (x) => (x - v.x) * sc, Y = (y) => (y - v.y) * sc;
      const edgeY = (i, side) => { const n = i + side; return n >= 0 && n < nx && R.top[n] >= 0 && Math.abs(R.y[n] - R.y[i]) < 2.5 * dx ? (R.y[i] + R.y[n]) / 2 : R.y[i]; };
      const snow = new Path2D(), ice = new Path2D(), water = new Path2D();
      let any = false;
      for (let i = 0; i < nx; i++) {
        if (R.top[i] < 0) continue;
        let hi = R.ice[i] / 917, hw = R.water[i] / 1000;
        const hs = R.swe[i] / sim.snowDensity;
        if (R.ice[i] > 0.2) hi = Math.max(hi, 2.5 / sc); else hi = 0;
        if (R.water[i] > 0.5) hw = Math.max(hw, 2 / sc); else hw = 0;
        if (hi + hw + hs <= 0) continue;
        any = true;
        const yl = edgeY(i, -1), yr = edgeY(i, 1), x0 = X(i * dx) - 0.3, x1 = X((i + 1) * dx) + 0.3;
        const quad = (p, a, b) => { p.moveTo(x0, Y(yl - a)); p.lineTo(x1, Y(yr - a)); p.lineTo(x1, Y(yr - b)); p.lineTo(x0, Y(yl - b)); p.closePath(); };
        if (hi > 0) quad(ice, 0, hi);
        if (hw > 0) quad(water, hi, hi + hw);
        if (hs > 0) quad(snow, hi + hw, hi + hw + hs);
        // icicles at an edge of the roof where ice has formed
        if (R.ice[i] > 0.2) {
          for (const side of [-1, 1]) {
            const n = i + side;
            if (n >= 0 && n < nx && R.top[n] >= 0) continue;
            const ex = side < 0 ? X(i * dx) : X((i + 1) * dx), ey = Y(R.y[i]), len = Math.max(5, Math.min(26, R.ice[i] / 917 * sc * 5 + 5));
            for (let q = 0; q < 3; q++) {
              const px = ex - side * (1.5 + q * 3.2), l = len * (1 - q * 0.28);
              ice.moveTo(px - 1.4, ey); ice.lineTo(px + 1.4, ey); ice.lineTo(px, ey + l); ice.closePath();
            }
          }
        }
      }
      if (any) {
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.4)'; ctx.shadowBlur = 3; ctx.shadowOffsetY = 1;
        ctx.fillStyle = '#f2f6fa'; ctx.fill(snow);
        ctx.shadowColor = 'transparent';
        ctx.fillStyle = 'rgba(45,140,255,0.95)'; ctx.fill(water);
        ctx.fillStyle = 'rgba(176,226,255,0.97)'; ctx.fill(ice);
        ctx.strokeStyle = 'rgba(90,150,200,0.7)'; ctx.lineWidth = 0.6; ctx.stroke(ice);
        ctx.restore();
      }
      // falling snow or rain, carried by the wind, in the outdoor air only
      const env = scene.env, snowing = env.snowfall > 0, raining = env.rain > 0;
      if (!snowing && !raining) return;
      const N = 220, W = sim.nx * dx, H = sim.ny * dx;
      if (!this.fx) {
        this.fx = new Float32Array(N); this.fy = new Float32Array(N); this.fs = new Float32Array(N); this.fp = new Float32Array(N);
        for (let k = 0; k < N; k++) { this.fx[k] = Math.random() * W; this.fy[k] = Math.random() * H; this.fs[k] = 0.6 + Math.random(); this.fp[k] = Math.random() * 6.28; }
      }
      const dt = state.playing ? Math.min(0.05, dtFrame) : 0, vel = this.vel, t = this.animT || 0;
      // heavier snow or rain shows more of them
      const count = Math.round(N * Math.min(1, 0.35 + (raining ? env.rain / 12 : env.snowfall / 0.05)));
      ctx.save();
      ctx.beginPath(); ctx.rect(X(0), Y(0), W * sc, H * sc); ctx.clip();
      ctx.strokeStyle = 'rgba(175,210,255,0.85)'; ctx.lineWidth = 1.1; ctx.lineCap = 'round';
      const streaks = new Path2D();
      for (let k = 0; k < count; k++) {
        let x = this.fx[k], y = this.fy[k];
        const size = this.fs[k];
        sim.velAt(x, y, vel);
        // flakes drift and sway, big ones fall faster; rain falls fast and straight
        const vx = vel[0] + (raining ? 0 : Math.sin(t * 1.7 + this.fp[k]) * 0.35), vy = vel[1] + (raining ? 6.5 : 0.7 + 0.6 * size);
        x += vx * dt; y += vy * dt;
        const c = sim.cellAt(x, y);
        if (c < 0 || sim.solid[c] || (sim.roomOf && sim.roomOf[c] !== -2)) {
          if (raining && dt > 0 && c >= 0) this.spawnFx('splash', x, y - 0.03, 0, 0, 0.22, 2, 'water');
          x = Math.random() * W; y = c < 0 && y > 0 && y < H ? Math.random() * H : 0.02;
        }
        this.fx[k] = x; this.fy[k] = y;
        if (raining) { streaks.moveTo(X(x), Y(y)); streaks.lineTo(X(x - vx * 0.035), Y(y - vy * 0.035)); }
        else {
          ctx.globalAlpha = 0.55 + 0.4 * Math.min(1, size);
          ctx.fillStyle = '#ffffff';
          ctx.beginPath(); ctx.arc(X(x), Y(y), 0.9 + size * 1.1, 0, 7); ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      if (raining) ctx.stroke(streaks);
      ctx.restore();
    }

    // ---- moving effects: so you can see what each thing is doing -----------------------
    // Puffs of warm (orange), cool (blue) or plain air leaving heaters, coolers, heat pumps,
    // vents and fans, carried by the simulated air. Smoke rising from smoke sources. Beads of
    // meltwater sliding down the roof under the snow, turning white where they freeze, and
    // drops falling from the eaves. They are pictures of what the numbers are doing, not extra physics.
    spawnFx(kind, x, y, vx, vy, life, size, tone) {
      const P = this.fxp || (this.fxp = []);
      if (P.length < 560) P.push({ kind, x, y, vx, vy, life, max: life, size, tone });
    }

    updateEffects(app, dt) {
      const state = app.state, scene = state.scene, sim = this.sim, P = this.fxp || (this.fxp = []);
      const dx = sim.dx, H = sim.ny * dx, vel = this.vel, R = sim.roof;
      if (!(dt > 0)) return;
      // devices
      for (const d of scene.devices) {
        if (!d.on) continue;
        const mode = app.unitState(d);
        let tone = null, rate = 0, anywhere = false;
        switch (d.kind) {
          case 'heater': if (mode !== 'idle') { tone = 'warm'; rate = 6; anywhere = true; } break;
          case 'cooler': if (mode !== 'idle') { tone = 'cool'; rate = 6; anywhere = true; } break;
          case 'heatpump': case 'ahu':
            if (app.suppliesByDuct(d)) break;   // its air comes out at the registers instead
            tone = mode === 'heat' ? 'warm' : mode === 'cool' ? 'cool' : 'air'; rate = tone === 'air' ? 3 : 10; break;
          case 'register': { const look = app.registerLook(d); if (look === 'warm' || look === 'cool' || look === 'air') { tone = look; rate = look === 'air' ? 4 : 8; } break; }
          case 'supply': tone = d.temp > 24 ? 'warm' : d.temp < 18 ? 'cool' : 'air'; rate = 9; break;
          case 'fan': tone = 'air'; rate = 7; break;
          case 'rack': tone = 'warm'; rate = 5; break;
          case 'baseboard': if (mode !== 'idle') { tone = 'warm'; rate = 6; anywhere = true; } break;
          case 'stove': tone = 'warm'; rate = 9; anywhere = true; break;
          case 'smoke': if (d.smoke > 0) { tone = 'smoke'; rate = 9; anywhere = true; } break;
          default: break;
        }
        if (!tone || Math.random() > rate * dt) continue;
        const a = d.angle * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
        const ly = (Math.random() - 0.5) * d.h * 0.8, lx = anywhere ? (Math.random() - 0.5) * d.w : d.w / 2 + 0.03;
        this.spawnFx(tone === 'smoke' ? 'smoke' : 'puff', d.x + lx * ca - ly * sa, d.y + lx * sa + ly * ca, 0, 0, tone === 'smoke' ? 2.8 : 1.6, tone === 'smoke' ? 5 : 3.5, tone);
      }
      // the roof: beads of meltwater where snow is melting, drops where water leaves the roof
      if (R) {
        const nx = sim.nx;
        for (let q = 0; q < 3; q++) {
          const i = (Math.random() * nx) | 0, f = R.top[i];
          if (f < 0) continue;
          if ((sim.pin[f] && R.lastE[i] > 0 && R.swe[i] + R.ice[i] > 0) || R.water[i] > 0.05) {
            if (Math.random() < 14 * dt) this.spawnFx('bead', (i + Math.random()) * dx, 0, 0, 0, 7, 2, 'water');
          }
        }
        const ran = R.runoff - (this._runoff || 0);
        this._runoff = R.runoff;
        if (ran > 0 || this._dripLeft > 0) {
          // water is leaving the roof: let it drip for a moment from each edge
          this._dripLeft = ran > 0 ? 1.2 : this._dripLeft - dt;
          for (let i = 0; i < nx; i++) {
            if (R.top[i] < 0) continue;
            for (const side of [-1, 1]) {
              const n = i + side;
              if (n >= 0 && n < nx && R.top[n] >= 0) continue;
              if (Math.random() < 5 * dt) this.spawnFx('drop', (side < 0 ? i : i + 1) * dx + side * 0.02 * Math.random(), R.y[i] + 0.03, 0, 0.2, 3, 2, 'water');
            }
          }
        }
      }
      // move them
      for (let k = P.length - 1; k >= 0; k--) {
        const p = P[k];
        p.life -= dt;
        if (p.kind === 'puff' || p.kind === 'smoke') {
          sim.velAt(p.x, p.y, vel);
          p.x += vel[0] * dt; p.y += vel[1] * dt;
          const c = sim.cellAt(p.x, p.y);
          if (c < 0 || sim.solid[c]) p.life = 0;
        } else if (p.kind === 'bead') {
          // slide down the roof line toward the lower neighbour
          const i = Math.floor(p.x / dx);
          if (!R || i < 0 || i >= sim.nx || R.top[i] < 0) { p.kind = 'drop'; p.vy = 0.3; p.life = 3; }
          else {
            const yl = i > 0 && R.top[i - 1] >= 0 ? R.y[i - 1] : R.y[i] + 1, yr = i < sim.nx - 1 && R.top[i + 1] >= 0 ? R.y[i + 1] : R.y[i] + 1;
            const dir = yl > R.y[i] + 1e-4 && yl >= yr ? -1 : yr > R.y[i] + 1e-4 ? 1 : 0;
            p.x += dir * 0.4 * dt; p.y = R.y[i] - 0.015;
            const f = R.top[i];
            if (dir === 0) p.life = Math.min(p.life, 0.4);
            else if (sim.T[f] < 0 && !sim.pin[f] && p.tone !== 'ice') { p.tone = 'ice'; p.life = Math.min(p.life, 0.7); }   // it freezes onto a cold roof
          }
        } else if (p.kind === 'drop') {
          p.vy += 6 * dt; p.y += p.vy * dt;
          const c = sim.cellAt(p.x, p.y);
          if (p.y >= H - 0.02 || (c >= 0 && sim.solid[c])) { this.spawnFx('splash', p.x, Math.min(p.y, H - 0.02), 0, 0, 0.25, 2, 'water'); p.life = 0; }
        }
        if (p.life <= 0) { P[k] = P[P.length - 1]; P.pop(); }
      }
    }

    drawEffects(ctx, app) {
      const P = this.fxp;
      if (!P || !P.length) return;
      const state = app.state, sim = this.sim, v = state.view, sc = v.scale;
      const X = (x) => (x - v.x) * sc, Y = (y) => (y - v.y) * sc;
      ctx.save();
      ctx.beginPath(); ctx.rect(X(0), Y(0), sim.nx * sim.dx * sc, sim.ny * sim.dx * sc); ctx.clip();
      for (const p of P) {
        const f = Math.max(0, p.life / p.max), x = X(p.x), y = Y(p.y);
        if (p.kind === 'puff') {
          ctx.globalAlpha = 0.34 * f;
          ctx.fillStyle = p.tone === 'warm' ? '#ff8a3c' : p.tone === 'cool' ? '#5ab4ff' : '#eef3f8';
          ctx.beginPath(); ctx.arc(x, y, p.size + (1 - f) * 9, 0, 7); ctx.fill();
        } else if (p.kind === 'smoke') {
          ctx.globalAlpha = 0.4 * f;
          ctx.fillStyle = '#4b4f55';
          ctx.beginPath(); ctx.arc(x, y, p.size + (1 - f) * 15, 0, 7); ctx.fill();
        } else if (p.kind === 'bead') {
          ctx.globalAlpha = Math.min(1, f * 4);
          ctx.fillStyle = p.tone === 'ice' ? '#ffffff' : '#2f8fff';
          ctx.beginPath(); ctx.arc(x, y, p.tone === 'ice' ? 2.6 : 2.1, 0, 7); ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(x - 0.6, y - 1.2, 1, 1);
        } else if (p.kind === 'drop') {
          ctx.globalAlpha = 0.95;
          ctx.strokeStyle = '#49a0ff'; ctx.lineWidth = 1.6; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(x, y - Math.min(7, 2 + p.vy * 2)); ctx.lineTo(x, y); ctx.stroke();
        } else if (p.kind === 'splash') {
          ctx.globalAlpha = f;
          ctx.strokeStyle = '#a9d4ff'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(x, y, 1 + (1 - f) * 6, Math.PI, 2 * Math.PI); ctx.stroke();
        }
      }
      ctx.restore();
    }

    // The length of every wall, drawn beside it like the dimensions on a plan. The sizes go
    // on the outer side of the layout. Returns the label boxes so names can keep clear of them.
    drawDims(ctx, app) {
      const state = app.state, scene = state.scene, v = state.view, sc = v.scale;
      const X = (x) => (x - v.x) * sc, Y = (y) => (y - v.y) * sc, rects = [];
      if (!scene.walls.length) return rects;
      let cx = 0, cy = 0;
      for (const w of scene.walls) { cx += w.x1 + w.x2; cy += w.y1 + w.y2; }
      cx /= 2 * scene.walls.length; cy /= 2 * scene.walls.length;
      ctx.save();
      ctx.lineCap = 'butt';
      for (const w of scene.walls) {
        const L = S.wallLen(w);
        if (L * sc < 44) continue;                     // too short on screen to label
        const ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L;
        let nx = -uy, ny = ux;
        const mx = (w.x1 + w.x2) / 2, my = (w.y1 + w.y2) / 2;
        if ((mx - cx) * nx + (my - cy) * ny < 0) { nx = -nx; ny = -ny; }
        const off = S.rasterHalf(w.t, scene.dx) * sc + 14;
        const ax = X(w.x1) + nx * off, ay = Y(w.y1) + ny * off, bx = X(w.x2) + nx * off, by = Y(w.y2) + ny * off;
        const tick = 4;
        for (const [col, lw] of [['rgba(8,12,18,0.75)', 3], ['rgba(255,255,255,0.92)', 1]]) {
          ctx.strokeStyle = col; ctx.lineWidth = lw;
          ctx.beginPath();
          ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
          ctx.moveTo(ax - nx * tick, ay - ny * tick); ctx.lineTo(ax + nx * tick, ay + ny * tick);
          ctx.moveTo(bx - nx * tick, by - ny * tick); ctx.lineTo(bx + nx * tick, by + ny * tick);
          ctx.stroke();
        }
        const text = app.fmt.len(L), tx = (ax + bx) / 2, ty = (ay + by) / 2;
        this.label(ctx, text, tx, ty, 'center');
        const tw = ctx.measureText(text).width;
        rects.push([tx - tw / 2 - 5, ty - 10, tw + 10, 20]);
      }
      ctx.restore();
      return rects;
    }

    drawWind(ctx, app, x, y) {
      // the weather right now (it may be changing through the day)
      const wx = this.sim.weather || app.state.scene.env, below = this.sim.tgnd != null, env = { wind: wx.wind, windFrom: wx.windFrom }, windy = env.wind > 0 && !below;
      // (round a basement: the ground and its temperature, with the outdoor air's after it; no wind blows there)
      const crw = S.crawlNow ? S.crawlNow(this.sim) : null;      // (a crawl space of its own under this storey)
      const text = (crw ? 'Crawl space ' + app.fmt.temp(crw.T, 0) + ', ' + Math.round(crw.rh * 100) + '% · ' : '') + (below ? 'In the ground: ' + app.fmt.temp(this.sim.tgnd, 0) + ' round it · outdoors ' + app.fmt.temp(this.sim.tout, 0) : 'Outdoors ' + app.fmt.temp(this.sim.tout, 0) + ' · ' + (windy ? 'wind ' + app.fmt.wind(env.wind) : 'no wind')) + (wx.mode && wx.mode !== 'steady' ? ' · ' + app.fmt.clock(wx.hour, wx.day) : '');
      if (!windy) { this.label(ctx, text, x + 4, y + 12, 'left'); return; }
      const section = app.state.scene.mode === 'section';
      let ang = 0;
      if (env.windFrom === 'E') ang = Math.PI;
      else if (env.windFrom === 'N' && !section) ang = Math.PI / 2;
      else if (env.windFrom === 'S' && !section) ang = -Math.PI / 2;
      ctx.save();
      ctx.translate(x + 12, y + 12); ctx.rotate(ang);
      ctx.fillStyle = 'rgba(10,12,16,0.78)'; ctx.beginPath(); ctx.roundRect(-14, -10, 28, 20, 4); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(-10, 0); ctx.lineTo(10, 0); ctx.moveTo(4, -6); ctx.lineTo(10, 0); ctx.lineTo(4, 6); ctx.stroke();
      ctx.restore();
      this.label(ctx, text, x + 34, y + 12, 'left');
    }

    label(ctx, text, x, y, align, bold) {
      ctx.font = bold ? FONT_BOLD : FONT; ctx.textBaseline = 'middle'; ctx.textAlign = align || 'center';
      const w = ctx.measureText(text).width, x0 = align === 'left' ? x - 4 : x - w / 2 - 4;
      ctx.fillStyle = 'rgba(10,12,16,0.78)';
      ctx.beginPath(); ctx.roundRect(x0, y - 9, w + 8, 18, 4); ctx.fill();
      ctx.fillStyle = '#e6edf5'; ctx.fillText(text, x, y + 0.5);
    }

    // Rooms of the layout with their centre and mean air temperature.
    roomInfo(scene) {
      const sim = this.sim, nx = sim.nx, src = sim.rooms || [];
      if (this._roomsFor !== src) {
        this._roomsFor = src; this._roomsAt = -1e9; this._rooms = [];
        for (let r = 0; r < src.length; r++) {
          const cells = src[r];
          if (cells.length < 40) continue;
          let sx = 0, sy = 0;
          for (let k = 0; k < cells.length; k++) { sx += cells[k] % nx; sy += (cells[k] / nx) | 0; }
          const mx = sx / cells.length, my = sy / cells.length;
          // the centre of an L-shaped room can fall outside it: use the nearest cell that is in the room
          let best = cells[0], bd = Infinity;
          for (let k = 0; k < cells.length; k++) {
            const ddx = cells[k] % nx - mx, ddy = ((cells[k] / nx) | 0) - my, d = ddx * ddx + ddy * ddy;
            if (d < bd) { bd = d; best = cells[k]; }
          }
          const st = S.roomStats(scene, sim, r);
          this._rooms.push({ index: r, cells, x: (best % nx + 0.5) * sim.dx, y: (((best / nx) | 0) + 0.5) * sim.dx, t: 0, area: st.area, box: st.box, name: S.roomName(scene, sim, r) });
        }
      }
      const now = performance.now();
      if (now - this._roomsAt > 400) {
        this._roomsAt = now;
        for (const r of this._rooms) { let s = 0; for (let k = 0; k < r.cells.length; k++) s += sim.T[r.cells[k]]; r.t = s / r.cells.length; }
      }
      return this._rooms;
    }

    // Names on the picture: what each thing is, and how warm each room is.
    // A label takes the first free spot next to its object and is left out if there is none.
    drawLabels(ctx, app) {
      const state = app.state, scene = state.scene;
      const v = state.view, sc = v.scale, X = (x) => (x - v.x) * sc, Y = (y) => (y - v.y) * sc;
      const fx0 = X(0), fy0 = Y(0), fx1 = X(S.sceneW(scene)), fy1 = Y(S.sceneH(scene));
      const taken = [[fx0, fy0, 250, 36]].concat(this._dimRects || []);
      const hits = (r) => {
        if (r[0] < fx0 || r[1] < fy0 || r[0] + r[2] > fx1 || r[1] + r[3] > fy1) return true;
        for (const t of taken) if (r[0] < t[0] + t[2] && r[0] + r[2] > t[0] && r[1] < t[1] + t[3] && r[1] + r[3] > t[1]) return true;
        return false;
      };
      const place = (text, spots, bold) => {
        ctx.font = bold ? FONT_BOLD : FONT;
        const tw = ctx.measureText(text).width;
        for (const [cx, cy] of spots(tw)) {
          const r = [cx - tw / 2 - 5, cy - 10, tw + 10, 20];
          if (hits(r)) continue;
          taken.push(r); this.label(ctx, text, cx, cy, 'center', bold);
          return;
        }
      };
      const boxes = scene.devices.map((d) => {
        const a = d.angle * Math.PI / 180, ca = Math.abs(Math.cos(a)), sa = Math.abs(Math.sin(a));
        const ex = (d.w * ca + d.h * sa) / 2 * sc, ey = (d.w * sa + d.h * ca) / 2 * sc;
        taken.push([X(d.x) - ex, Y(d.y) - ey, 2 * ex, 2 * ey]);
        return { d, ex, ey };
      });
      for (const o of scene.openings) {
        const w = S.wallById(scene, o.wall); if (!w) continue;
        const L = S.wallLen(w); if (!(L > 0)) continue;
        const ux = (w.x2 - w.x1) / L, uy = (w.y2 - w.y1) / L, nx = -uy, ny = ux;
        const mx = X(w.x1 + ux * o.pos), my = Y(w.y1 + uy * o.pos), half = S.rasterHalf(w.t, scene.dx) * sc;
        const text = S.openingLabel(o) + (o.kind === 'gap' ? '' : o.open ? ' (open)' : o.kind === 'vent' ? ' (shut)' : '');
        place(text, (tw) => {
          const off = half + 7 + Math.abs(nx) * tw / 2 + Math.abs(ny) * 10;
          return [[mx + nx * off, my + ny * off], [mx - nx * off, my - ny * off]];
        });
      }
      if (state.dims) {
        // every duct of a system: its size and the air it carries, beside its middle
        for (const k of scene.ducts || []) {
          const L = S.ductLen(k);
          if (L * sc < 70) continue;
          const text = app.ductLabel(k);
          if (!text) continue;
          const ux = (k.x2 - k.x1) / L, uy = (k.y2 - k.y1) / L, nx = -uy, ny = ux;
          const mx = X((k.x1 + k.x2) / 2), my = Y((k.y1 + k.y2) / 2), half = app.ductWidth(k) * sc / 2;
          place(text, (tw) => {
            const off = half + 8 + Math.abs(nx) * tw / 2 + Math.abs(ny) * 10;
            return [[mx + nx * off, my + ny * off], [mx - nx * off, my - ny * off]];
          });
        }
      }
      for (const { d, ex, ey } of boxes) {
        const cx = X(d.x), cy = Y(d.y);
        place(app.describe(d), (tw) => [[cx, cy + ey + 13], [cx, cy - ey - 13], [cx + ex + 9 + tw / 2, cy], [cx - ex - 9 - tw / 2, cy]]);
      }
      for (const r of this.roomInfo(scene)) {
        const cx = X(r.x), cy = Y(r.y);
        place((r.name || 'Room') + ' · ' + app.fmt.temp(r.t) + ' · ' + app.fmt.area(r.area), () => [[cx, cy], [cx, cy - 36], [cx, cy + 36], [cx - 110, cy], [cx + 110, cy], [cx - 110, cy - 36], [cx + 110, cy - 36], [cx, cy - 72], [cx, cy + 72]], true);
      }
    }

    drawDevice(ctx, d, sx, sy, sc, alpha, mode) {
      const look = S.lookOf(d), def = S.DEVICES[look] || S.DEVICES[d.kind], w = d.w * sc, h = d.h * sc;
      if (d.kind === 'sensor') {
        // a sensor is a dot in its chart colour with a light ring, so it reads on any background
        const r = Math.max(5, Math.min(w, h) / 2);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 5; ctx.shadowOffsetY = 1;
        ctx.beginPath(); ctx.arc(sx, sy, r + 2.5, 0, 7); ctx.fillStyle = '#f4f6f8'; ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.beginPath(); ctx.arc(sx, sy, r, 0, 7); ctx.fillStyle = window.AirChart.PALETTE[(d.slot || 0) % 8]; ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(8,10,14,0.7)'; ctx.stroke();
        ctx.restore();
        return;
      }
      ctx.save();
      ctx.translate(sx, sy); ctx.rotate(d.angle * Math.PI / 180);
      ctx.globalAlpha = alpha * (d.on ? 1 : 0.45);
      const art = ART[look] || ART[def.like] || ART[S.baseOf(look)];
      if (art && Math.min(w, h) >= 4) art(ctx, w, h, d, this.animT || 0, mode, this.sideView);
      else {
        // too small to draw in detail: a plain block in the device's colour
        ctx.fillStyle = def.color;
        ctx.beginPath(); ctx.roundRect(-w / 2, -h / 2, w, h, Math.min(3, w / 4, h / 4)); ctx.fill();
        ctx.strokeStyle = INKY; ctx.lineWidth = 1; ctx.stroke();
      }
      ctx.restore();
    }

    outline(ctx, state, type, obj, color, width, handles) {
      const scene = state.scene, v = state.view, sc = v.scale, X = (x) => (x - v.x) * sc, Y = (y) => (y - v.y) * sc;
      ctx.save();
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round';
      if (type === 'device') {
        ctx.translate(X(obj.x), Y(obj.y)); ctx.rotate(obj.angle * Math.PI / 180);
        ctx.strokeRect(-obj.w * sc / 2 - 3, -obj.h * sc / 2 - 3, obj.w * sc + 6, obj.h * sc + 6);
        if (handles && obj.kind !== 'sensor') {
          // the handle that turns it
          const hx = obj.w * sc / 2 + 22;
          ctx.beginPath(); ctx.moveTo(obj.w * sc / 2 + 3, 0); ctx.lineTo(hx - 6, 0); ctx.stroke();
          ctx.beginPath(); ctx.arc(hx, 0, 6, 0, 7); ctx.fillStyle = '#fff'; ctx.fill(); ctx.stroke();
        }
      } else if (type === 'duct') {
        const half = this.app.ductWidth(obj) * sc / 2 + 4, len = S.ductLen(obj) * sc;
        ctx.translate(X(obj.x1), Y(obj.y1)); ctx.rotate(Math.atan2(obj.y2 - obj.y1, obj.x2 - obj.x1));
        ctx.beginPath(); ctx.roundRect(-3, -half, len + 6, 2 * half, 3); ctx.stroke();
        if (handles) {
          ctx.fillStyle = '#fff'; ctx.lineWidth = 2;
          for (const hx of [0, len]) { ctx.beginPath(); ctx.arc(hx, 0, 5, 0, 7); ctx.fill(); ctx.stroke(); }
        }
      } else {
        const w = type === 'wall' ? obj : S.wallById(scene, obj.wall);
        if (w) {
          const half = S.rasterHalf(w.t, scene.dx) * sc + 3;
          const a = type === 'wall' ? 0 : (obj.pos - obj.w / 2) * sc, len = type === 'wall' ? S.wallLen(w) * sc : obj.w * sc;
          ctx.translate(X(w.x1), Y(w.y1)); ctx.rotate(Math.atan2(w.y2 - w.y1, w.x2 - w.x1));
          ctx.beginPath(); ctx.roundRect(a - (type === 'wall' ? half : 0), -half, len + (type === 'wall' ? 2 * half : 0), 2 * half, type === 'wall' ? half : 2); ctx.stroke();
          if (handles && type === 'wall') {
            ctx.fillStyle = '#fff'; ctx.lineWidth = 2;
            for (const hx of [0, len]) { ctx.beginPath(); ctx.arc(hx, 0, 5, 0, 7); ctx.fill(); ctx.stroke(); }
          }
        }
      }
      ctx.restore();
    }

    drawGhost(ctx, state, g, app) {
      const scene = state.scene, v = state.view, sc = v.scale, X = (x) => (x - v.x) * sc, Y = (y) => (y - v.y) * sc;
      const ok = g.valid !== false, col = ok ? ACCENT : '#ff6b6b';
      ctx.save();
      if (g.type === 'box') {
        // the box being dragged around several things
        const bx = Math.min(X(g.x1), X(g.x2)), by = Math.min(Y(g.y1), Y(g.y2)), bw = Math.abs(X(g.x2) - X(g.x1)), bh = Math.abs(Y(g.y2) - Y(g.y1));
        ctx.fillStyle = 'rgba(76,194,255,0.10)'; ctx.strokeStyle = ACCENT; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
        ctx.fillRect(bx, by, bw, bh); ctx.strokeRect(bx + 0.5, by + 0.5, bw, bh);
      } else if (g.type === 'wall') {
        const half = S.rasterHalf(g.t, scene.dx);
        ctx.strokeStyle = col; ctx.globalAlpha = 0.55; ctx.lineCap = 'round'; ctx.lineWidth = 2 * half * sc;
        ctx.beginPath(); ctx.moveTo(X(g.x1), Y(g.y1)); ctx.lineTo(X(g.x2), Y(g.y2)); ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(X(g.x1), Y(g.y1), 3, 0, 7); ctx.arc(X(g.x2), Y(g.y2), 3, 0, 7); ctx.fill();
        const len = Math.hypot(g.x2 - g.x1, g.y2 - g.y1);
        if (len > 0) this.label(ctx, app.fmt.len(len), X((g.x1 + g.x2) / 2), Y((g.y1 + g.y2) / 2) - 16);
      } else if (g.type === 'duct') {
        const x1 = X(g.x1), y1 = Y(g.y1), x2 = X(g.x2), y2 = Y(g.y2), len = Math.hypot(g.x2 - g.x1, g.y2 - g.y1);
        if (len > 0) {
          ctx.strokeStyle = col; ctx.globalAlpha = 0.55; ctx.lineCap = 'butt'; ctx.lineWidth = Math.max(5, g.size * sc);
          ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x1, y1, 3, 0, 7); ctx.fill();
        }
        // where the end will click onto
        const what = { supply: 'Supply side: blows air out', return: 'Return side: draws air back', register: 'Joins this register', end: 'Joins this duct', tee: 'Branches off this duct', riser: 'Joins this riser: on to the storey below', riserUp: 'Joins the riser that comes down from the storey above' }[g.magnet];
        ctx.strokeStyle = g.magnet ? '#ffd84d' : '#fff'; ctx.lineWidth = 2; ctx.fillStyle = g.magnet ? 'rgba(255,216,77,0.25)' : 'rgba(255,255,255,0.9)';
        ctx.beginPath(); ctx.arc(x2, y2, g.magnet ? 8 : 3, 0, 7); ctx.fill(); if (g.magnet) ctx.stroke();
        const text = (len > 0 ? app.fmt.len(len) : '') + (what ? (len > 0 ? ' · ' : '') + what : '');
        if (text) this.label(ctx, text, x2, y2 - 22, 'center', !!what);
      } else if (g.type === 'room') {
        const half = S.rasterHalf(g.t, scene.dx);
        const x = Math.min(g.x1, g.x2), y = Math.min(g.y1, g.y2), w = Math.abs(g.x2 - g.x1), h = Math.abs(g.y2 - g.y1);
        ctx.strokeStyle = col; ctx.globalAlpha = 0.55; ctx.lineWidth = 2 * half * sc; ctx.lineJoin = 'round';
        ctx.strokeRect(X(x), Y(y), w * sc, h * sc);
        ctx.globalAlpha = 1;
        // the size between wall centres (what the sizes on the picture show), and the clear size inside
        const th = 2 * half;
        if (w > 0 && h > 0) this.label(ctx, app.fmt.len(w) + ' × ' + app.fmt.len(h) + (w > th + 1e-6 && h > th + 1e-6 ? '  ·  inside ' + app.fmt.len(w - th) + ' × ' + app.fmt.len(h - th) : ''), X(x + w / 2), Y(y + h / 2));
      } else if (g.type === 'opening') {
        const w = g.wall, half = S.rasterHalf(w.t, scene.dx) * sc + 2;
        ctx.translate(X(w.x1), Y(w.y1)); ctx.rotate(Math.atan2(w.y2 - w.y1, w.x2 - w.x1));
        ctx.fillStyle = col; ctx.globalAlpha = 0.6;
        ctx.fillRect((g.pos - g.w / 2) * sc, -half, g.w * sc, 2 * half);
        ctx.globalAlpha = 1; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
        ctx.strokeRect((g.pos - g.w / 2) * sc, -half, g.w * sc, 2 * half);
        ctx.rotate(-Math.atan2(w.y2 - w.y1, w.x2 - w.x1));
        ctx.translate(-X(w.x1), -Y(w.y1));
        const L = S.wallLen(w) || 1, mx = w.x1 + (w.x2 - w.x1) / L * g.pos, my = w.y1 + (w.y2 - w.y1) / L * g.pos;
        this.label(ctx, app.fmt.len(g.w), X(mx), Y(my) - half - 12);
      } else if (g.type === 'device') {
        this.drawDevice(ctx, g.d, X(g.d.x), Y(g.d.y), sc, 0.7, g.d.kind === 'register' ? 'air' : undefined);
      } else if (g.type === 'scale') {
        // setting a blueprint's scale: two points on the picture that are a known distance apart
        const x1 = X(g.x1), y1 = Y(g.y1), x2 = X(g.x2), y2 = Y(g.y2);
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(8,12,18,0.85)'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        ctx.strokeStyle = '#ff9f43'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        ctx.strokeStyle = '#ff9f43'; ctx.lineWidth = 1.5;
        for (const [px, py] of [[x1, y1], [x2, y2]]) { ctx.beginPath(); ctx.moveTo(px - 8, py); ctx.lineTo(px + 8, py); ctx.moveTo(px, py - 8); ctx.lineTo(px, py + 8); ctx.stroke(); }
        if (!g.done) this.label(ctx, 'Click the other end of a length you know', x2, y2 - 22, 'center', true);
      } else if (g.type === 'measure') {
        // a tape measure: the distance, and how far across and up when it is slanted
        const x1 = X(g.x1), y1 = Y(g.y1), x2 = X(g.x2), y2 = Y(g.y2);
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(8,12,18,0.85)'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        ctx.strokeStyle = '#ffd84d'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = '#ffd84d'; ctx.strokeStyle = 'rgba(8,12,18,0.85)'; ctx.lineWidth = 1.5;
        for (const [px, py] of [[x1, y1], [x2, y2]]) { ctx.beginPath(); ctx.arc(px, py, 4, 0, 7); ctx.fill(); ctx.stroke(); }
        const ddx = Math.abs(g.x2 - g.x1), ddy = Math.abs(g.y2 - g.y1), len = Math.hypot(ddx, ddy);
        if (len > 0) {
          const slanted = ddx > 1e-6 && ddy > 1e-6;
          this.label(ctx, app.fmt.len(len) + (slanted ? '  (' + app.fmt.len(ddx) + ' across, ' + app.fmt.len(ddy) + (state.scene.mode === 'section' ? ' up' : ' down the page') + ')' : ''), (x1 + x2) / 2, (y1 + y2) / 2 - 16, 'center', true);
        }
      }
      ctx.restore();
    }

    drawScaleBar(ctx, sc, feet) {
      const n = feet ? (sc > 140 ? 2 : sc > 45 ? 5 : 10) : (sc > 140 ? 0.5 : sc > 45 ? 1 : 2), len = n * (feet ? 0.3048 : 1) * sc;
      const x = this.cssW - 16 - len, y = this.cssH - 18;
      ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.lineWidth = 1.5; ctx.lineCap = 'butt';
      ctx.beginPath(); ctx.moveTo(x, y - 4); ctx.lineTo(x, y); ctx.lineTo(x + len, y); ctx.lineTo(x + len, y - 4); ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.font = '11px "Segoe UI", system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(n + (feet ? ' ft' : ' m'), x + len / 2, y - 5);
    }
  }

  window.AirRender = { Renderer, LUT, CO2_SPAN };
})();

// Airflow Lab: what the things you place look like in the Side view (seen from the side, standing up).
//
// The Side view gives each thing the rectangle it fills on screen: as wide as it is along the cut,
// from its bottom to its top. Here each kind is drawn inside that rectangle as it looks from where
// the view stands: from the front (it points at us), the back, or side on (pointing right or left).
// The shapes and colours follow the 3D models (models3d.js). Nothing here touches the simulation.
(function () {
  'use strict';
  const INK = 'rgba(8,11,16,0.7)', DARK = '#20242a', TAU = Math.PI * 2;
  const pulse = (t, s) => 0.5 + 0.5 * Math.sin(t * s);

  // ---- small drawing helpers (x, y: left and top; sizes in screen pixels) ---------------------------
  function rr(c, x, y, w, h, r, fill, stroke) {
    if (!(w > 0 && h > 0)) return;
    c.beginPath(); c.roundRect(x, y, w, h, Math.max(0, Math.min(r || 0, w / 2, h / 2)));
    if (fill) { c.fillStyle = fill; c.fill(); }
    if (stroke !== null) { c.strokeStyle = stroke || INK; c.lineWidth = 1; c.stroke(); }
  }
  function disc(c, x, y, r, fill, stroke) {
    c.beginPath(); c.arc(x, y, Math.max(0.5, r), 0, TAU);
    if (fill) { c.fillStyle = fill; c.fill(); }
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = 1; c.stroke(); }
  }
  function lines(c, x, y, w, h, n, color, upright) {
    c.strokeStyle = color; c.lineWidth = 1; c.beginPath();
    for (let i = 0; i < n; i++) {
      if (upright) { const q = x + (i + 0.5) * w / n; c.moveTo(q, y); c.lineTo(q, y + h); } else { const q = y + (i + 0.5) * h / n; c.moveTo(x, q); c.lineTo(x + w, q); }
    }
    c.stroke();
  }
  // the colour laid over a part that is heating or cooling
  function warm(p, k) {
    if (p.mode !== 'heat' && p.mode !== 'cool') return null;
    const a = (k == null ? 1 : k) * (0.3 + 0.12 * pulse(p.t, 3));
    return p.mode === 'heat' ? `rgba(255,90,42,${a})` : `rgba(47,155,255,${a})`;
  }
  // a dark opening with slats across it; the slats take the heating or cooling colour
  function grille(p, x, y, w, h, n, slat) {
    const c = p.ctx;
    rr(c, x, y, w, h, 1, DARK, null);
    lines(c, x + 1, y, w - 2, h, n, slat || '#c9d6e2');
    const t = warm(p, 1.6);
    if (t) lines(c, x + 1, y, w - 2, h, n, t);
  }
  // a part running from the thing up to the ceiling, or down to the floor
  const toCeil = (p, x, w, fill) => { if (p.yc < -p.h / 2 - 1) rr(p.ctx, x, p.yc, w, -p.h / 2 - p.yc, 0, fill); };
  const toFloor = (p, x, w, fill, from) => { const y = from == null ? p.h / 2 : from; if (p.yf > y + 1) rr(p.ctx, x, y, w, p.yf - y, 0, fill, null); };

  const ELEV = {
    // ---- everyday things by name (the rest are drawn as their plain kind) ----
    // ---- shops, plants and laboratories ----
    // a make-up air unit: a casing with louvres
    makeupair(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      rr(c, L, T, w, h, 2, '#8794a1');
      if (p.view === 'side') { const g = Math.max(2, w * 0.18), t = warm(p, 1.2); rr(c, w / 2 - g, T + h * 0.1, g, h * 0.8, 0, t || DARK, null); lines(c, L + 1, T + h * 0.12, w * 0.4, h * 0.76, 5, '#c9d6e2'); }
      else grille(p, L + w * 0.08, T + h * 0.12, w * 0.84, h * 0.76, Math.max(3, Math.round(h / 8)));
    },
    // a unit heater hung from the roof: its casing on two rods, louvres in front, the fan behind
    unitheater(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, t = warm(p, 1.4);
      toCeil(p, -w * 0.3, Math.max(1, w * 0.04), '#59616d'); toCeil(p, w * 0.26, Math.max(1, w * 0.04), '#59616d');
      rr(c, L, T, w, h, 2, '#c97a48');
      if (p.view === 'front') grille(p, L + w * 0.08, T + h * 0.1, w * 0.84, h * 0.8, Math.max(3, Math.round(h / 7)), '#e7c3a6');
      else if (p.view === 'back') { disc(c, 0, 0, Math.min(w, h) * 0.36, DARK, '#8d5a3a'); disc(c, 0, 0, Math.min(w, h) * 0.08, '#8d97a2'); }
      else { const g = Math.max(2, w * 0.12), b = Math.min(4, w * 0.12); rr(c, w / 2 - g, T + h * 0.1, g, h * 0.8, 0, t || '#e7c3a6', null); rr(c, L - b, -h * 0.3, b, h * 0.6, 1, DARK, null); }
    },
    // a machine: its bed, its motor, a wheel that turns while it runs
    process(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      rr(c, L, T + h * 0.45, w, h * 0.55, 2, '#6a7079');
      rr(c, L + w * 0.08, T + h * 0.12, w * 0.42, h * 0.36, 2, '#c9a36b');
      const r = Math.min(w * 0.2, h * 0.24), cx = w * 0.22, cy = T + h * 0.32, a = p.on ? p.t * 2 : 0;
      disc(c, cx, cy, r, '#30353c', INK);
      c.strokeStyle = '#aab2bb'; c.lineWidth = 1.2; c.beginPath(); for (let i = 0; i < 3; i++) { const q = a + i * 2.094; c.moveTo(cx, cy); c.lineTo(cx + r * Math.cos(q), cy + r * Math.sin(q)); } c.stroke();
      rr(c, L + w * 0.1, T + h * 0.62, w * 0.3, h * 0.2, 1, '#454c55', null);
    },
    // a process cooling unit: a tall cabinet, cold air out near the top of its front, room air back in low at the back
    processcool(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, t = warm(p, 1.2);
      rr(c, L, T, w, h, 2, '#dfe8ef');
      if (p.view === 'side') { const g = Math.max(2, w * 0.1); rr(c, w / 2 - g, T + h * 0.06, g, h * 0.3, 0, t || DARK, null); rr(c, L, T + h * 0.55, g, h * 0.38, 0, DARK, null); }
      else if (p.view === 'front') { grille(p, L + w * 0.1, T + h * 0.06, w * 0.8, h * 0.3, 5); rr(c, L + w * 0.1, T + h * 0.42, w * 0.8, h * 0.5, 1, '#cdd8e1', 'rgba(8,11,16,0.35)'); rr(c, L + w * 0.14, T + h * 0.46, w * 0.2, Math.max(2, h * 0.03), 0, '#58b0e6', null); }
      else { rr(c, L + w * 0.1, T + h * 0.5, w * 0.8, h * 0.42, 1, DARK, null); lines(c, L + w * 0.1, T + h * 0.5, w * 0.8, h * 0.42, 7, '#8f99a4'); }
    },
    // a fume hood: a cupboard, a bench, the work space behind a glass sash, a duct up through the roof
    fumehood(p) {
      const { ctx: c, w, h, d } = p, L = -w / 2, T = -h / 2, bench = T + h * 0.62, top = T + h * 0.12;
      const sash = Math.max(10, Math.min(100, d.sash == null ? 100 : d.sash)) / 100;
      toCeil(p, -w * 0.12, w * 0.24, '#9aa5b0');
      rr(c, L, T, w, h, 2, '#c3ccd4');
      rr(c, L, bench, w, h / 2 - bench, 1, '#aab4be');
      if (p.view === 'front') {
        rr(c, L + w * 0.07, top, w * 0.86, bench - top, 1, '#39424c');
        rr(c, L + w * 0.07, top, w * 0.86, (bench - top) * (1 - sash), 0, 'rgba(170,215,250,0.55)', 'rgba(8,11,16,0.4)');
      } else if (p.view === 'side') { const g = Math.max(2, w * 0.08); rr(c, w / 2 - g, top, g, (bench - top) * (1 - sash), 0, 'rgba(170,215,250,0.7)', null); rr(c, w / 2 - g, top + (bench - top) * (1 - sash), g, (bench - top) * sash, 0, '#39424c', null); }
    },
    // a dust collector: the filter house on legs, the hopper under it, the bin the dust falls into
    dustcollector(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      for (const s of [-1, 1]) rr(c, s * w * 0.38 - 1.5, T + h * 0.5, 3, h * 0.5, 0, '#4c545d', null);
      rr(c, L + w * 0.1, T, w * 0.8, h * 0.5, 2, '#8a96a2');
      c.beginPath(); c.moveTo(L + w * 0.1, T + h * 0.5); c.lineTo(w * 0.4, T + h * 0.5); c.lineTo(w * 0.1, T + h * 0.8); c.lineTo(-w * 0.1, T + h * 0.8); c.closePath(); c.fillStyle = '#77828e'; c.fill(); c.strokeStyle = INK; c.lineWidth = 1; c.stroke();
      rr(c, -w * 0.13, T + h * 0.8, w * 0.26, h * 0.14, 1, '#59626c');
      lines(c, L + w * 0.16, T + h * 0.06, w * 0.68, h * 0.38, Math.max(3, Math.round(w / 9)), 'rgba(30,36,44,0.45)', true);
    },
    // an air curtain: a casing over the door, and the sheet of air it blows down to the floor
    aircurtain(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, side = p.view === 'side';
      if (p.on && p.yf > h / 2 + 2) { c.fillStyle = 'rgba(120,205,240,0.22)'; c.fillRect(side ? L : L + w * 0.04, h / 2, side ? Math.max(2, w * 0.5) : w * 0.92, p.yf - h / 2); }
      rr(c, L, T, w, h, 2, '#dbe4ea');
      rr(c, L + w * 0.05, h / 2 - Math.max(2, h * 0.22), w * 0.9, Math.max(1.5, h * 0.14), 0, DARK, null);
    },
    // a VAV box above the ceiling: its casing, the damper inside, its control box
    vav(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, t = warm(p, 1.2);
      rr(c, L, T, w, h, 2, '#8fb0c6'); if (t) rr(c, L, T, w, h, 2, t, null);
      rr(c, L + w * 0.62, T + h * 0.2, w * 0.3, h * 0.6, 1, '#3d4a55', null);
      disc(c, L + w * 0.32, 0, Math.min(w, h) * 0.2, null, 'rgba(14,26,36,0.8)');
      c.strokeStyle = 'rgba(14,26,36,0.85)'; c.lineWidth = 1.4; c.beginPath(); c.moveTo(L + w * 0.2, h * 0.14); c.lineTo(L + w * 0.44, -h * 0.14); c.stroke();
    },
    shower(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      rr(c, L, h / 2 - Math.max(3, h * 0.04), w, Math.max(3, h * 0.04), 1, '#e9edf0');                 // the tray
      rr(c, L, T + h * 0.04, w, h * 0.92, 1, 'rgba(190,227,245,0.2)', 'rgba(190,227,245,0.75)');       // the glass
      c.strokeStyle = '#b9c2cb'; c.lineWidth = 2; c.beginPath(); c.moveTo(L + w * 0.12, h / 2); c.lineTo(L + w * 0.12, T + h * 0.1); c.lineTo(L + w * 0.4, T + h * 0.1); c.stroke();
      rr(c, L + w * 0.32, T + h * 0.1, w * 0.18, Math.max(2, h * 0.02), 1, '#b9c2cb', null);
      if (p.on) {
        c.strokeStyle = 'rgba(160,210,240,0.85)'; c.lineWidth = 1; c.setLineDash([3, 5]); c.lineDashOffset = -(p.t * 40) % 8; c.beginPath();
        for (let i = 0; i < 4; i++) { const x = L + w * (0.34 + i * 0.045); c.moveTo(x, T + h * 0.14); c.lineTo(x, T + h * 0.7); }
        c.stroke(); c.setLineDash([]);
      }
    },
    tv(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      toFloor(p, L - w * 0.03, w * 1.06, '#6f5a44');                                                    // the stand it is on
      if (p.view === 'side') { rr(c, -2, T, 4, h * 0.9, 1, '#14171b'); return; }
      rr(c, L, T, w, h * 0.9, 2, '#14171b');
      rr(c, L + 2, T + 2, w - 4, h * 0.9 - 4, 1, p.on && p.view === 'front' ? '#3a6ea8' : '#0c1016', null);
      rr(c, -w * 0.05, T + h * 0.9, w * 0.1, h * 0.1, 0, '#14171b', null);
    },
    computer(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, top = T + h * 0.37;
      rr(c, L, top, w, Math.max(2, h * 0.03), 0, '#b08a5a');
      for (const s of [-1, 1]) rr(c, s * (w / 2 - 2) - 1.5, top, 3, h / 2 - top, 0, '#b08a5a', null);
      rr(c, L + w * 0.08, top + h * 0.2, w * 0.14, h * 0.4, 1, DARK, null);
      rr(c, -w * 0.22, T, w * 0.44, h * 0.3, 2, DARK); rr(c, -w * 0.2, T + 2, w * 0.4, h * 0.3 - 4, 1, p.on ? '#4c86c6' : '#0c1016', null);
      rr(c, -w * 0.03, T + h * 0.3, w * 0.06, h * 0.07, 0, DARK, null);
    },
    light(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      rr(c, L, T, w, h * 0.3, 1, '#dfe3e8');
      c.save(); if (p.on) { c.shadowColor = 'rgba(255,230,160,0.95)'; c.shadowBlur = 12; }
      c.fillStyle = p.on ? '#fff1c9' : '#c9ccd0'; c.beginPath(); c.ellipse(0, T + h * 0.3, w * 0.45, h * 0.7, 0, 0, Math.PI); c.fill(); c.restore();
    },
    waterheater(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      toCeil(p, -w * 0.3, Math.max(3, w * 0.14), '#b8c0c8');
      rr(c, L + w * 0.03, T + h * 0.06, w * 0.94, h * 0.9, w * 0.12, '#e4e7ea');
      rr(c, L, h / 2 - h * 0.05, w, h * 0.05, 1, '#3a414b', null);
      for (const s of [-1, 1]) rr(c, s * w * 0.25 - 1.5, T, 3, h * 0.07, 0, '#b87333', null);
      rr(c, w * 0.2, h * 0.2, Math.max(3, w * 0.12), h * 0.12, 1, '#3a414b', null);
    },
    dryer(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      rr(c, L, T, w, h, 2, '#f1f3f5');
      rr(c, L + w * 0.1, T + h * 0.05, w * 0.8, h * 0.1, 1, '#2a2f36', null);
      if (p.view !== 'side') { disc(c, 0, h * 0.08, Math.min(w, h) * 0.3, '#9aa2ab', INK); disc(c, 0, h * 0.08, Math.min(w, h) * 0.23, '#39424d'); }
    },
    // a fan through a wall: its sleeve, with a grille where it faces us
    wallfan(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      rr(c, L, T, w, h, 2, '#e6eaee');
      if (p.view === 'side') { c.strokeStyle = 'rgba(40,50,62,0.8)'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(-w * 0.25, 0); c.lineTo(w * 0.25, 0); c.moveTo(w * 0.1, -h * 0.15); c.lineTo(w * 0.25, 0); c.lineTo(w * 0.1, h * 0.15); c.stroke(); }
      else grille(p, L + w * 0.07, T + h * 0.07, w * 0.86, h * 0.86, 6, '#c8ccd2');
    },
    bathfan(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, box = Math.max(5, 0.17 * p.sc);
      rr(c, L + w * 0.1, T - box, w * 0.8, box, 1, '#b8c0c8');                                           // the housing, above the ceiling
      rr(c, L, T, w, Math.max(2, h), 1, '#f2f4f6');
    },
    windowac(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      rr(c, L, T, w, h, 3, '#eef1f4');
      const t = warm(p, 0.5); if (t) rr(c, L, T, w, h, 3, t, null);
      if (p.view === 'front') grille(p, L + w * 0.07, T + h * 0.12, w * 0.86, h * 0.5, 5);
      else if (p.view === 'back') lines(c, L + 2, T + 2, w - 4, h - 4, Math.max(4, Math.round(w / 4)), 'rgba(90,100,112,0.8)', true);
    },
    // column radiator: fins between two rails, on feet
    heater(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, foot = h * 0.12, t = warm(p);
      if (p.view === 'side') {
        rr(c, L + w * 0.1, T, w * 0.8, h - foot, w * 0.3, '#ece7dc'); if (t) rr(c, L + w * 0.1, T, w * 0.8, h - foot, w * 0.3, t, null);
        rr(c, L, h / 2 - foot, w, foot, 1, '#3a3f47', null);
        return;
      }
      const n = Math.max(3, Math.min(18, Math.round(w / Math.max(5, 0.085 * p.sc)))), fw = w / n;
      for (const s of [-1, 1]) rr(c, s * w * 0.38 - 2, h / 2 - foot, 4, foot, 0, '#3a3f47', null);
      for (let i = 0; i < n; i++) { rr(c, L + i * fw + fw * 0.15, T, fw * 0.7, h - foot, fw * 0.3, '#ece7dc'); if (t) rr(c, L + i * fw + fw * 0.15, T, fw * 0.7, h - foot, fw * 0.3, t, null); }
      rr(c, L, T + (h - foot) * 0.06, w, Math.max(2, (h - foot) * 0.07), 2, '#dcd6c9', null);
      rr(c, L, h / 2 - foot - (h - foot) * 0.13, w, Math.max(2, (h - foot) * 0.07), 2, '#dcd6c9', null);
      disc(c, w / 2 + 2, h / 2 - foot - (h - foot) * 0.1, Math.max(2, 0.03 * p.sc), '#ff7a45', INK);
    },
    // room air conditioner: a white case with a louvred front, on a stand
    cooler(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      for (const s of [-1, 1]) toFloor(p, s * w * 0.4 - 1.5, 3, '#59616b');
      rr(c, L, T, w, h, 3, '#eef1f4');
      const t = warm(p, 0.5); if (t) rr(c, L, T, w, h, 3, t, null);
      if (p.view === 'front') {
        grille(p, L + w * 0.07, T + h * 0.11, w * 0.86, h * 0.5, 5);
        rr(c, L + w * 0.07, T + h * 0.68, w * 0.86, Math.max(2, h * 0.045), 0, '#4fb3ff', null);
        for (const s of [-1, 1]) disc(c, s * w * 0.3, T + h * 0.84, Math.max(1.5, h * 0.05), DARK);
      } else if (p.view === 'side') {
        rr(c, w / 2 - Math.max(2, w * 0.14), T + h * 0.11, Math.max(2, w * 0.14), h * 0.5, 0, DARK, null);
        rr(c, L + w * 0.1, T, w * 0.6, Math.max(1.5, h * 0.04), 0, DARK, null);
      } else lines(c, L + w * 0.12, T + h * 0.2, w * 0.76, h * 0.5, 6, 'rgba(90,100,112,0.6)');
    },
    // pedestal fan: guard, blades that turn, a pole and a base
    fan(p) {
      const { ctx: c, w, h, d } = p, T = -h / 2, wire = '#8f99a6';
      const spin = p.on ? p.t * Math.min(20, 5 + 3 * Math.abs(d.speed || 0)) : 0.5;
      if (p.view === 'side') {
        const R = h * 0.24, dep = Math.min(w * 0.8, R * 0.9), cy = T + R + 1, bx = -dep * 0.45;
        toFloor(p, bx - 1.5, 3, '#30353c', cy);
        rr(c, bx - R * 0.6, p.yf - 3, R * 1.5, 3, 1.5, '#30353c', null);
        rr(c, -dep / 2 - dep * 0.3, cy - R * 0.2, dep * 0.5, R * 0.4, 2, wire);
        c.beginPath(); c.ellipse(dep * 0.1, cy, Math.max(2, dep * 0.45), R, 0, 0, TAU); c.fillStyle = 'rgba(195,204,216,0.35)'; c.fill(); c.strokeStyle = wire; c.lineWidth = 1.4; c.stroke();
        lines(c, dep * 0.1 - dep * 0.4, cy - R * 0.85, dep * 0.8, R * 1.7, 5, 'rgba(143,153,166,0.7)');
        return;
      }
      const R = Math.min(w, h) * 0.47, cy = T + R + 1;
      toFloor(p, -1.5, 3, '#30353c', cy);
      c.beginPath(); c.ellipse(0, p.yf - 2, R * 0.8, Math.max(2, R * 0.12), 0, 0, TAU); c.fillStyle = '#30353c'; c.fill();
      disc(c, 0, cy, R, 'rgba(20,26,34,0.25)');
      c.fillStyle = 'rgba(195,204,216,0.85)';
      for (let i = 0; i < 3; i++) { c.save(); c.translate(0, cy); c.rotate(spin + i * TAU / 3); c.beginPath(); c.ellipse(R * 0.5, 0, R * 0.38, R * 0.17, 0.3, 0, TAU); c.fill(); c.restore(); }
      c.strokeStyle = wire; c.lineWidth = 1.4; c.beginPath(); c.arc(0, cy, R, 0, TAU); c.stroke();
      c.lineWidth = 0.8; c.beginPath(); c.arc(0, cy, R * 0.62, 0, TAU); c.moveTo(R * 0.3, cy); c.arc(0, cy, R * 0.3, 0, TAU);
      for (let i = 0; i < 4; i++) { const a = i * Math.PI / 4; c.moveTo(-R * Math.cos(a), cy - R * Math.sin(a)); c.lineTo(R * Math.cos(a), cy + R * Math.sin(a)); }
      c.stroke();
      disc(c, 0, cy, R * 0.16, wire, INK);
    },
    // supply grille: a box with louvres on the side its air leaves, fed from above
    supply(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      toCeil(p, -w * (p.view === 'side' ? 0.4 : 0.3), w * (p.view === 'side' ? 0.8 : 0.6), '#b8c0c8');
      rr(c, L, T, w, h, 2, '#e6ecef');
      if (p.view === 'front') { grille(p, L + w * 0.05, T + h * 0.13, w * 0.9, h * 0.74, 4, '#dfe8ea'); rr(c, L + w * 0.03, T + h * 0.04, w * 0.94, Math.max(1.5, h * 0.05), 0, '#5fd4c4', null); rr(c, L + w * 0.03, h / 2 - h * 0.09, w * 0.94, Math.max(1.5, h * 0.05), 0, '#5fd4c4', null); }
      else if (p.view === 'side') { const g = Math.max(2.5, w * 0.2); rr(c, w / 2 - g, T + h * 0.13, g, h * 0.74, 0, DARK, null); const t = warm(p, 1.6); if (t) rr(c, w / 2 - g, T + h * 0.13, g, h * 0.74, 0, t, null); }
    },
    // exhaust fan: a housing with grilles, and a round duct up and away
    exhaust(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, r = Math.min(w, h * 1.4) * 0.3;
      toCeil(p, -r, 2 * r, '#b8c0c8');
      rr(c, L, T, w, h, 2, '#d9dde2');
      if (p.view === 'side') rr(c, L + w * 0.1, h / 2 - Math.max(2, h * 0.1), w * 0.8, Math.max(2, h * 0.1), 0, DARK, null);
      else { rr(c, L + w * 0.07, T + h * 0.2, w * 0.86, h * 0.66, 1, DARK, null); lines(c, L + w * 0.07, T + h * 0.2, w * 0.86, h * 0.66, 4, '#c8ccd2'); }
      rr(c, L, T + h * 0.03, w, Math.max(2, h * 0.07), 0, '#c78bff', null);
    },
    // something cooking: a range with burners that glow, or just the cooktop when it is low
    smoke(p) {
      const { ctx: c, w, h, d } = p, L = -w / 2, T = -h / 2, lit = p.on && ((d.power || 0) > 0 || (d.smoke || 0) > 0);
      rr(c, L, T, w, h, 2, '#2a2f36');
      if (h > 0.5 * p.sc && p.view !== 'back') {
        if (p.view === 'front') { rr(c, L + w * 0.1, T + h * 0.3, w * 0.8, h * 0.55, 2, '#353b44'); rr(c, L + w * 0.2, T + h * 0.42, w * 0.6, h * 0.3, 1, '#14171b', null); rr(c, L + w * 0.14, T + h * 0.33, w * 0.72, Math.max(1.5, h * 0.03), 1, '#9aa2ab', null); for (let i = 0; i < 3; i++) disc(c, L + w * (0.25 + 0.25 * i), T + h * 0.16, Math.max(1.2, h * 0.03), '#9aa2ab'); }
        else rr(c, w / 2 - Math.max(2, w * 0.08), T + h * 0.3, Math.max(2, w * 0.08), h * 0.55, 0, '#353b44', null);
      }
      c.save();
      if (lit) { c.shadowColor = 'rgba(255,90,30,0.95)'; c.shadowBlur = 8; }
      rr(c, L + w * 0.12, T - 1.5, w * 0.76, 3, 1.5, lit ? `rgb(255,${Math.round(90 + 60 * pulse(p.t, 4))},40)` : '#566170', null);
      c.restore();
    },
    // a standing person
    person(p) {
      const { ctx: c, w, h } = p, H = h + 0.25 * p.sc, foot = h / 2, y = (f) => foot - f * H, side = p.view === 'side';
      const shirt = '#3d7fd0', legs = '#2c3e55', skin = '#e9b996', hair = '#4a3526';
      c.save(); c.shadowColor = 'rgba(0,0,0,0.4)'; c.shadowBlur = 4; c.shadowOffsetY = 1;
      if (side) {
        rr(c, -0.055 * H, y(0.49), 0.11 * H, 0.49 * H, 0.03 * H, legs, null);
        rr(c, -0.08 * H, y(0.81), 0.16 * H, 0.35 * H, 0.05 * H, shirt, null);
        c.shadowColor = 'transparent';
        rr(c, -0.03 * H, y(0.775), 0.065 * H, 0.31 * H, 0.03 * H, '#3472bd', null);
        disc(c, 0.002 * H, y(0.45), 0.035 * H, skin);
      } else {
        for (const s of [-1, 1]) rr(c, s * 0.062 * H - 0.05 * H, y(0.49), 0.1 * H, 0.49 * H, 0.03 * H, legs, null);
        for (const s of [-1, 1]) { rr(c, s * 0.15 * H - 0.032 * H, y(0.775), 0.064 * H, 0.31 * H, 0.03 * H, '#3472bd', null); disc(c, s * 0.153 * H, y(0.45), 0.032 * H, skin); }
        rr(c, -0.118 * H, y(0.81), 0.236 * H, 0.35 * H, 0.05 * H, shirt, null);
      }
      c.shadowColor = 'transparent';
      rr(c, -0.035 * H, y(0.87), 0.07 * H, 0.07 * H, 0, skin, null);
      disc(c, 0, y(0.925), 0.075 * H, skin);
      c.fillStyle = hair; c.beginPath();
      if (p.view === 'back') c.arc(0, y(0.925), 0.075 * H, 0, TAU); else if (side) c.arc(0, y(0.925), 0.075 * H, Math.PI * 0.75, Math.PI * 1.85); else c.arc(0, y(0.925), 0.075 * H, Math.PI, TAU);
      c.fill(); c.restore();
    },
    // server cabinet: equipment fronts on the side the air goes in, a perforated door where it comes out
    rack(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2;
      rr(c, L, T, w, h, 2, '#3d444e');
      if (p.view === 'back') {
        const n = Math.max(3, Math.min(16, Math.round(h / 9))), rh = h * 0.93 / n, x = L + w * 0.06, ww = w * 0.88;
        for (let i = 0; i < n; i++) {
          const yy = T + h * 0.035 + i * rh;
          rr(c, x, yy + 0.5, ww, rh - 1, 0, i % 5 === 4 ? '#1b1e23' : '#2b3038', null);
          if (i % 5 === 4 || ww < 14) continue;
          const lit = p.on && pulse(p.t + i * 1.7, 5 + (i % 3)) > 0.35;
          c.fillStyle = !p.on ? '#3c4651' : lit ? (i % 4 === 3 ? '#ffb347' : '#4dff88') : '#1f6b45'; c.fillRect(x + 3, yy + rh / 2 - 1, 2.5, 2);
          c.fillStyle = '#596270'; c.fillRect(x + ww - 6, yy + 2, 3, Math.max(1, rh - 4));
        }
        rr(c, x, T + 1, ww, 2, 0, '#8d97ff', null);
      } else if (p.view === 'front') {
        rr(c, L + w * 0.05, T + h * 0.035, w * 0.9, h * 0.93, 1, '#59616d');
        c.fillStyle = 'rgba(20,24,30,0.55)';
        const st = Math.max(4, Math.min(8, w / 8));
        for (let yy = T + h * 0.05, row = 0; yy < h / 2 - h * 0.05; yy += st, row++) for (let xx = L + w * 0.09 + (row % 2) * st / 2; xx < w / 2 - w * 0.08; xx += st) c.fillRect(xx, yy, st * 0.4, st * 0.4);
        const t = warm(p, 0.6); if (t) rr(c, L + w * 0.05, T + h * 0.035, w * 0.9, h * 0.93, 1, t, null);
        rr(c, w * 0.34, -h * 0.1, Math.max(1.5, w * 0.03), h * 0.2, 1, '#9aa2ab', null);
      } else { rr(c, w / 2 - Math.max(2, w * 0.05), T + h * 0.035, Math.max(2, w * 0.05), h * 0.93, 0, '#59616d', null); rr(c, L, T + h * 0.035, Math.max(2, w * 0.05), h * 0.93, 0, '#22262c', null); }
      for (const s of [-1, 1]) rr(c, s * w * 0.4 - 2, h / 2, 4, Math.min(3, p.yf - h / 2), 0, '#22262c', null);
    },
    // the indoor head of a ductless heat pump: a rounded white case, air out of a flap underneath
    heatpump(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, t = warm(p, 1.4), tb = warm(p, 0.35);
      if (p.view === 'side') {
        c.beginPath(); c.moveTo(L, T); c.lineTo(0, T); c.ellipse(0, 0, w / 2, h / 2, 0, -Math.PI / 2, Math.PI / 2); c.lineTo(L, h / 2); c.closePath();
        c.fillStyle = '#f2f4f6'; c.fill(); if (tb) { c.fillStyle = tb; c.fill(); } c.strokeStyle = INK; c.lineWidth = 1; c.stroke();
        c.strokeStyle = t || '#aeb6bd'; c.lineWidth = 2; c.beginPath(); c.moveTo(w * 0.05, h / 2 - 1); c.lineTo(w * 0.4, h / 2 + (p.on ? h * 0.22 : 2)); c.stroke();
        return;
      }
      rr(c, L, T, w, h, Math.min(h * 0.35, 8), '#f2f4f6'); if (tb) rr(c, L, T, w, h, Math.min(h * 0.35, 8), tb, null);
      if (p.view === 'back') return;
      rr(c, L + w * 0.08, h / 2 - Math.max(3, h * 0.2), w * 0.84, Math.max(2, h * 0.12), 1, t || '#cfd6dc', 'rgba(8,11,16,0.4)');
      rr(c, -w * 0.2, -h * 0.02, w * 0.4, Math.max(1.2, h * 0.04), 0, '#35c9a5', null);
      disc(c, w * 0.38, h * 0.12, Math.max(1.2, h * 0.045), p.mode === 'heat' ? '#ff5a2a' : p.mode === 'cool' ? '#2f9bff' : '#5b6672');
    },
    // air handler: a sheet-metal cabinet, supply opening at the front, filter grille at the back
    ahu(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, base = h * 0.06;
      rr(c, L + w * 0.015, h / 2 - base, w * 0.97, base, 0, '#6c7681', null);
      rr(c, L, T, w, h - base, 2, '#aab4bf');
      c.strokeStyle = '#6c7681'; c.lineWidth = 1; c.beginPath(); c.moveTo(L, T + h * 0.38); c.lineTo(w / 2, T + h * 0.38); c.stroke();
      if (p.view === 'front') {
        grille(p, L + w * 0.15, T + h * 0.08, w * 0.7, h * 0.24, 4, '#c4ccd4');
        rr(c, L + w * 0.08, T + h * 0.44, w * 0.84, h * 0.42, 1, '#bcc5cf', 'rgba(8,11,16,0.35)');
        rr(c, w * 0.32, T + h * 0.57, Math.max(2, w * 0.03), h * 0.1, 1, '#6c7681', null);
        rr(c, L + w * 0.12, T + h * 0.48, w * 0.16, Math.max(2, h * 0.035), 0, '#4aa3df', null);
      } else if (p.view === 'back') {
        rr(c, L + w * 0.1, T + h * 0.45, w * 0.8, h * 0.42, 1, DARK, null); lines(c, L + w * 0.1, T + h * 0.45, w * 0.8, h * 0.42, 6, '#8f99a4');
        rr(c, L + w * 0.09, T + h * 0.41, w * 0.82, Math.max(1.5, h * 0.03), 0, '#f2f5f8', null);
      } else {
        const g = Math.max(2, w * 0.05), t = warm(p, 1.6);
        rr(c, w / 2 - g, T + h * 0.08, g, h * 0.24, 0, t || DARK, null);
        rr(c, L, T + h * 0.45, g, h * 0.42, 0, DARK, null);
        rr(c, -w * 0.16, T + h * 0.2, w * 0.32, h * 0.14, 1, '#8e99a5', 'rgba(8,11,16,0.35)');
      }
    },
    // ceiling register: a frame with slats
    register(p) {
      const { ctx: c, w, h } = p, hh = Math.max(3, h), L = -w / 2, T = -hh / 2, back = p.look === 'return';
      rr(c, L, T, w, hh, 1, back ? '#7b8590' : '#dfe5ea');
      lines(c, L + 2, T + 0.5, w - 4, hh - 1, Math.max(3, Math.round(w / 5)), 'rgba(40,50,62,0.7)', true);
      const t = p.look === 'warm' ? 'rgba(255,90,42,0.5)' : p.look === 'cool' ? 'rgba(47,155,255,0.5)' : null;
      if (t) rr(c, L, T, w, hh, 1, t, null);
    },
    // baseboard heater: a long low cover with the fins showing at the top and bottom
    baseboard(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, t = warm(p, 1.5);
      if (p.view === 'side') { rr(c, L, T, w, h, 1, '#8a8f96'); if (t) rr(c, L, T, w, h, 1, t, null); rr(c, w * 0.15, T + h * 0.2, w * 0.25, h * 0.6, 1, '#e9e2d2', null); rr(c, L, T, w * 0.2, h, 0, '#e9e2d2', null); return; }
      rr(c, L, T, w, h, 2, '#8a8f96'); if (t) rr(c, L, T, w, h, 2, t, null);
      rr(c, L, T + h * 0.2, w, h * 0.6, 0, '#e9e2d2', 'rgba(8,11,16,0.35)');
      rr(c, L, T, w, Math.max(1.5, h * 0.08), 0, '#e9e2d2', null);
      for (const s of [-1, 1]) rr(c, s * (w / 2 - 2) - 2, T, 4, h, 1, '#dcd4c2', null);
    },
    // heated floor: the tubing in the slab, cut across
    radiant(p) {
      const { ctx: c, w, h } = p, hh = Math.max(4, h), L = -w / 2, y = h / 2 - hh, t = warm(p, 2);
      rr(c, L, y, w, hh, 1, 'rgba(229,138,74,0.35)', null);
      const n = Math.max(2, Math.min(40, Math.round(w / Math.max(6, 0.22 * p.sc))));
      for (let i = 0; i < n; i++) disc(c, L + (i + 0.5) * w / n, y + hh / 2, Math.max(1.3, hh * 0.32), t ? '#ff6a2a' : '#d9603a');
    },
    // wood stove: a cast-iron box on legs, fire behind a window, flue to the ceiling
    stove(p) {
      const { ctx: c, w, h, d } = p, L = -w / 2, T = -h / 2, lit = p.on && (d.power || 0) > 0, leg = h * 0.14, bh = h * 0.56, top = h / 2 - leg - bh - h * 0.04;
      const fx = p.view === 'side' ? -w * 0.18 : 0, fr = Math.max(2, Math.min(0.075 * p.sc, w * 0.16));
      if (p.yc < top) rr(c, fx - fr, p.yc, 2 * fr, top - p.yc, 0, '#2b2e33'); else rr(c, fx - fr, T, 2 * fr, top - T, 0, '#2b2e33');
      for (const s of [-1, 1]) rr(c, s * w * 0.34 - 2, h / 2 - leg, 4, leg, 0, '#41464d', null);
      rr(c, L + w * 0.08, h / 2 - leg - bh, w * 0.84, bh, 2, '#2b2e33');
      rr(c, L + w * 0.03, top, w * 0.94, h * 0.04, 1, '#41464d', null);
      const fire = lit ? `rgb(255,${(110 + 70 * pulse(p.t, 6)) | 0},36)` : '#15161a';
      c.save(); if (lit) { c.shadowColor = 'rgba(255,90,30,0.9)'; c.shadowBlur = 8; }
      if (p.view === 'front') { rr(c, -w * 0.31, h / 2 - leg - bh * 0.9, w * 0.62, bh * 0.74, 2, '#41464d', null); rr(c, -w * 0.22, h / 2 - leg - bh * 0.78, w * 0.44, bh * 0.46, 1, fire, null); }
      else if (p.view === 'side') rr(c, w * 0.42 - 1, h / 2 - leg - bh * 0.78, Math.max(2, w * 0.05), bh * 0.46, 0, fire, null);
      c.restore();
    },
    // ceiling fan: a rod down from the ceiling, a motor, blades edge on that sweep round, a lamp
    ceilfan(p) {
      const { ctx: c, w, h, d } = p, R = w / 2, mh = Math.max(4, h * 0.7), spin = p.on ? p.t * Math.min(14, 2.5 + 5 * Math.abs(d.speed || 0)) : 0.4;
      const yc = Math.min(p.yc, -h / 2 - 2);
      rr(c, -1, yc, 2, -yc, 0, '#8c8478', null);
      rr(c, -Math.max(2.5, 0.05 * p.sc), yc, Math.max(5, 0.1 * p.sc), Math.max(2, 0.04 * p.sc), 1, '#8c8478', null);
      const blades = []; for (let i = 0; i < 5; i++) { const a = spin + i * TAU / 5; blades.push([Math.cos(a), Math.sin(a)]); }
      blades.sort((a, b) => a[1] - b[1]);                      // the far ones first
      const bt = Math.max(1.6, 0.012 * p.sc * 1.6);
      for (const [co, si] of blades) { const len = (R - 0.2 * p.sc * 0) * Math.abs(co), x = co >= 0 ? 0.1 * R : -0.1 * R - len * 0.9; rr(c, x, -bt / 2 + si * bt * 0.6, len * 0.9, bt, bt / 2, si < 0 ? '#86683f' : '#9c7a50', null); }
      rr(c, -Math.max(4, 0.11 * p.sc), -mh / 2, Math.max(8, 0.22 * p.sc), mh, 2, '#8c8478');
      c.beginPath(); c.ellipse(0, mh / 2 + Math.max(2, 0.03 * p.sc), Math.max(3, 0.07 * p.sc), Math.max(2, 0.04 * p.sc), 0, 0, TAU); c.fillStyle = p.on ? '#ffe9b8' : '#cfc7b4'; c.fill();
    },
    // dehumidifier: a case on castors with a grille and a water tank you can see into
    dehum(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, lift = Math.min(h * 0.08, 0.04 * p.sc);
      for (const s of [-1, 1]) disc(c, s * (w / 2 - Math.max(2, w * 0.1)), h / 2 - lift * 0.6, Math.max(1.3, lift * 0.7), DARK);
      rr(c, L, T, w, h - lift, 3, '#e8ecef');
      if (p.view === 'front') { grille(p, L + w * 0.1, T + h * 0.1, w * 0.8, h * 0.36, 5, '#cdd5db'); rr(c, L + w * 0.25, T + h * 0.62, w * 0.5, h * 0.2, 1, 'rgba(79,159,224,0.8)', 'rgba(8,11,16,0.4)'); }
      else if (p.view === 'side') rr(c, w / 2 - Math.max(2, w * 0.08), T + h * 0.1, Math.max(2, w * 0.08), h * 0.36, 0, DARK, null);
      rr(c, L, T + h * 0.5, w, Math.max(1.5, h * 0.03), 0, '#7fa6c9', null);
      disc(c, w * 0.3, T + Math.max(3, h * 0.06), Math.max(1.3, h * 0.03), p.mode === 'run' ? '#39ff7a' : '#5b6672');
    },
    // humidifier: a base, a water tank, and mist from the spout while it works
    humid(p) {
      const { ctx: c, w, h } = p, T = -h / 2, r = w / 2 * 0.85;
      c.beginPath(); c.moveTo(-r, h / 2); c.lineTo(r, h / 2); c.lineTo(r * 0.96, h / 2 - h * 0.4); c.lineTo(-r * 0.96, h / 2 - h * 0.4); c.closePath(); c.fillStyle = '#eef2f5'; c.fill(); c.strokeStyle = INK; c.lineWidth = 1; c.stroke();
      c.beginPath(); c.moveTo(-r * 0.9, h / 2 - h * 0.4); c.lineTo(r * 0.9, h / 2 - h * 0.4); c.lineTo(r * 0.76, T + h * 0.2); c.lineTo(-r * 0.76, T + h * 0.2); c.closePath(); c.fillStyle = 'rgba(140,205,245,0.8)'; c.fill(); c.stroke();
      rr(c, -r * 0.5, T + h * 0.06, r, h * 0.14, 2, '#eef2f5');
      disc(c, 0, h / 2 - h * 0.2, Math.max(1.3, h * 0.05), '#7fb9d9');
      if (p.mode !== 'run') return;
      for (let i = 0; i < 4; i++) { const f = (p.t * 0.45 + i / 4) % 1; disc(c, (p.view === 'side' ? r * 0.25 + f * 0.2 * p.sc : Math.sin((i + f) * 5) * r * 0.3), T - f * 0.4 * p.sc, (0.03 + 0.07 * f) * p.sc, `rgba(255,255,255,${0.5 * (1 - f)})`); }
    },
    // anything that gives off steady heat, drawn as the commonest one: a refrigerator
    appliance(p) {
      const { ctx: c, w, h } = p, L = -w / 2, T = -h / 2, kick = Math.min(h * 0.08, 0.06 * p.sc), split = T + (h - kick) * 0.38;
      rr(c, L + w * 0.03, h / 2 - kick, w * 0.94, kick, 0, '#30353c', null);
      rr(c, L, T, w, h - kick, 2, '#cfd5db');
      if (p.view === 'front') {
        c.strokeStyle = 'rgba(40,48,58,0.8)'; c.lineWidth = 1.2; c.beginPath(); c.moveTo(L, split); c.lineTo(w / 2, split); c.stroke();
        rr(c, w * 0.34, split - (split - T) * 0.7, Math.max(1.5, w * 0.04), (split - T) * 0.55, 1, '#8f98a2', null);
        rr(c, w * 0.34, split + (h / 2 - kick - split) * 0.1, Math.max(1.5, w * 0.04), (h / 2 - kick - split) * 0.45, 1, '#8f98a2', null);
      } else if (p.view === 'side') {
        const g = Math.max(2, w * 0.07);
        rr(c, w / 2 - g, T, g, h - kick, 1, '#dbe0e5', 'rgba(8,11,16,0.4)');
        c.strokeStyle = 'rgba(40,48,58,0.8)'; c.beginPath(); c.moveTo(w / 2 - g, split); c.lineTo(w / 2, split); c.stroke();
      } else lines(c, L + w * 0.12, T + h * 0.3, w * 0.76, h * 0.5, 7, 'rgba(60,70,82,0.55)');
    },
  };

  // Draw device d inside the screen rectangle x0..x1 by y0 (its top) .. y1 (its bottom).
  // o: { view: 'front' | 'back' | 'side', dir: 1 (pointing right) or -1, t: seconds of animation,
  //      mode: 'heat' | 'cool' | 'run' | null, look: a register's look, sc: pixels per metre,
  //      yCeil, yFloor: where the ceiling and the floor are on screen }.
  // Returns false when the thing is too small on screen to draw (the caller then draws a block).
  function draw(ctx, d, x0, y0, x1, y1, o) {
    // (a named thing with no drawing of its own is drawn as its plain kind)
    const S = window.AirScene, look = S.lookOf(d), fn = ELEV[look] || ELEV[(S.DEVICES[look] || {}).like] || ELEV[S.baseOf(look)], w = x1 - x0, h = y1 - y0;
    if (!fn || w < 6 || (h < 6 && d.kind !== 'register' && d.kind !== 'radiant')) return false;
    const cy = (y0 + y1) / 2;
    ctx.save();
    ctx.translate((x0 + x1) / 2, cy);
    if (o.view === 'side' && o.dir < 0) ctx.scale(-1, 1);
    ctx.lineJoin = 'round';
    fn({ ctx, w, h, d, view: o.view, t: o.t || 0, mode: d.on === false ? null : o.mode, look: o.look, sc: o.sc, on: d.on !== false, yc: o.yCeil - cy, yf: o.yFloor - cy });
    ctx.restore();
    return true;
  }

  window.AirElevation = { draw, kinds: Object.keys(ELEV) };
})();

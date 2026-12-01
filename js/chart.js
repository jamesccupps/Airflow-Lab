// Airflow Lab: line chart of sensor readings over simulated time.
// One quantity at a time, so there is a single y-axis.
(function () {
  'use strict';
  // Colours for up to eight sensors, in fixed order (a sensor keeps its colour for life).
  // Checked for colour-blind separation and contrast on the panel surface.
  const PALETTE = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'];
  const INK = '#dbe3ec', MUTED = '#8793a1', GRID = 'rgba(255,255,255,0.07)', AXIS = 'rgba(255,255,255,0.18)', SURFACE = '#151a21';
  const FONT = '11px "Segoe UI", system-ui, sans-serif';
  const TIME_STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400];

  function niceStep(span, target) {
    const raw = span / target, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
  }

  class LineChart {
    constructor(canvas, tip) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.tip = tip;
      this.data = null; this.hover = null; this.w = 1; this.h = 1; this.dpr = 1;
      canvas.addEventListener('pointermove', (e) => {
        const r = canvas.getBoundingClientRect();
        this.hover = { x: e.clientX - r.left, y: e.clientY - r.top }; this.draw();
      });
      canvas.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
    }

    resize(w, h) {
      this.dpr = window.devicePixelRatio || 1; this.w = w; this.h = h;
      this.canvas.width = Math.max(1, Math.round(w * this.dpr)); this.canvas.height = Math.max(1, Math.round(h * this.dpr));
      this.draw();
    }

    // d = { t: seconds[], series: [{ name, color, values (SI), dash, lo, hi }], toUser(v), fmt(vSI) -> text with unit,
    //       (lo and hi, where given: the lowest and highest within the stretch of time each reading stands for; drawn as a band)
    //       fmtTime(s), floor (lowest sensible value in user units, or null), minSpan (user units) }
    setData(d) { this.data = d; this.draw(); }

    draw() {
      const ctx = this.ctx, w = this.w, h = this.h, d = this.data;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const hide = () => { if (this.tip) this.tip.hidden = true; };
      if (!d || d.t.length < 2 || !d.series.length) return hide();
      const n = d.t.length, toU = d.toUser;
      let lo = Infinity, hi = -Infinity;
      for (const s of d.series) for (let i = 0; i < n; i++) {
        const v = s.values[i]; if (v === v) { const q = toU(v); if (q < lo) lo = q; if (q > hi) hi = q; }
        if (s.lo && s.hi) { const a = s.lo[i], b = s.hi[i]; if (a === a && b === b) { const qa = toU(a), qb = toU(b); if (qa < lo) lo = qa; if (qb > hi) hi = qb; } }
      }
      if (!(hi >= lo)) return hide();
      if (hi - lo < d.minSpan) { const mid = (hi + lo) / 2; lo = mid - d.minSpan / 2; hi = mid + d.minSpan / 2; }
      const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
      if (d.floor != null && lo < d.floor) lo = d.floor;
      const direct = d.series.length <= 4;
      const L = 54, R = w - (direct ? 84 : 14), T = 28, B = h - 22;
      if (R - L < 40 || B - T < 30) return hide();
      const t0 = d.t[0], t1 = d.t[n - 1];
      const X = (t) => L + (t - t0) / (t1 - t0) * (R - L), Y = (q) => B - (q - lo) / (hi - lo) * (B - T);

      // grid and axes: recessive, solid hairlines
      ctx.font = FONT; ctx.lineWidth = 1;
      const step = niceStep(hi - lo, Math.max(2, Math.floor((B - T) / 34)));
      const dec = Math.max(0, Math.min(4, -Math.floor(Math.log10(step) + 1e-9)));
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      for (let q = Math.ceil(lo / step) * step; q <= hi + 1e-9; q += step) {
        const y = Math.round(Y(q)) + 0.5;
        ctx.strokeStyle = GRID; ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(R, y); ctx.stroke();
        ctx.fillStyle = MUTED; ctx.fillText(q.toFixed(dec), L - 7, y);
      }
      ctx.strokeStyle = AXIS; ctx.beginPath(); ctx.moveTo(L, B + 0.5); ctx.lineTo(R, B + 0.5); ctx.stroke();
      let ts = TIME_STEPS[TIME_STEPS.length - 1];
      for (const c of TIME_STEPS) if ((t1 - t0) / c <= Math.max(2, (R - L) / 90)) { ts = c; break; }
      ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = MUTED;
      for (let t = Math.ceil(t0 / ts) * ts; t <= t1 + 1e-9; t += ts) {
        const x = X(t);
        ctx.strokeStyle = AXIS; ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, B); ctx.lineTo(Math.round(x) + 0.5, B + 4); ctx.stroke();
        ctx.fillText(d.fmtTime(t), x, B + 7);
      }
      ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillStyle = MUTED;
      ctx.fillText(d.unit, 8, 7);

      // lines
      const stride = Math.max(1, Math.floor(n / ((R - L) * 2)));
      const ends = [];
      // the band a reading swung through within its stretch of time, behind the lines (nothing to see where it held still)
      for (const s of d.series) {
        if (!s.lo || !s.hi) continue;
        let seg = [];
        const flush = () => {
          if (seg.length > 1 && seg.some((p) => Math.abs(p[1] - p[2]) > 1.5)) {
            ctx.beginPath(); ctx.moveTo(seg[0][0], seg[0][1]);
            for (let k = 1; k < seg.length; k++) ctx.lineTo(seg[k][0], seg[k][1]);
            for (let k = seg.length - 1; k >= 0; k--) ctx.lineTo(seg[k][0], seg[k][2]);
            ctx.closePath(); ctx.globalAlpha = 0.2; ctx.fillStyle = s.color; ctx.fill(); ctx.globalAlpha = 1;
          }
          seg = [];
        };
        for (let i = 0; i < n; i += stride) {
          // (with a stride, the band takes in every reading the stride passes over)
          let a = Infinity, b = -Infinity;
          for (let k = i; k < Math.min(n, i + stride); k++) { const x = s.lo[k], y = s.hi[k]; if (x === x && x < a) a = x; if (y === y && y > b) b = y; }
          if (!(b >= a)) { flush(); continue; }
          seg.push([X(d.t[i]), Y(toU(b)), Y(toU(a))]);
        }
        flush();
      }
      ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      for (const s of d.series) {
        ctx.strokeStyle = s.color; ctx.setLineDash(s.dash ? [6, 5] : []);
        ctx.beginPath();
        let pen = false, last = -1;
        for (let i = 0; i < n; i += stride) {
          const v = s.values[i];
          if (v !== v) { pen = false; continue; }
          const x = X(d.t[i]), y = Y(toU(v));
          if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; }
          last = i;
        }
        const vEnd = s.values[n - 1];
        if (vEnd === vEnd) { if (pen) ctx.lineTo(X(t1), Y(toU(vEnd))); last = n - 1; }
        ctx.stroke();
        if (last >= 0) ends.push({ s, y: Y(toU(s.values[last])), x: X(d.t[last]) });
      }
      ctx.setLineDash([]);

      // names at the line ends when there are few enough to fit; ink colour, not the series colour
      if (direct) {
        ends.sort((a, b) => a.y - b.y);
        for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
        ctx.font = FONT; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        for (const e of ends) {
          const y = Math.max(T + 6, Math.min(B - 6, e.y));
          ctx.fillStyle = e.s.color; ctx.fillRect(R + 6, y - 1, 8, 2);
          ctx.fillStyle = INK; ctx.fillText(e.s.name.length > 11 ? e.s.name.slice(0, 10) + '…' : e.s.name, R + 18, y);
        }
      }

      // hover: crosshair snapped to the nearest reading, one read-out for every line
      const hv = this.hover;
      if (!hv || hv.x < L - 10 || hv.x > R + 10) return hide();
      const tt = t0 + (Math.max(L, Math.min(R, hv.x)) - L) / (R - L) * (t1 - t0);
      let a = 0, b = n - 1;
      while (b - a > 1) { const m = (a + b) >> 1; if (d.t[m] < tt) a = m; else b = m; }
      const idx = tt - d.t[a] < d.t[b] - tt ? a : b, hx = Math.round(X(d.t[idx])) + 0.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(hx, T); ctx.lineTo(hx, B); ctx.stroke();
      for (const s of d.series) {
        const v = s.values[idx];
        if (v !== v) continue;
        const y = Y(toU(v));
        ctx.beginPath(); ctx.arc(hx, y, 4, 0, 7); ctx.fillStyle = s.color; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = SURFACE; ctx.stroke();
      }
      const tip = this.tip;
      if (!tip) return;
      tip.textContent = '';
      const head = document.createElement('div'); head.className = 'ct-time'; head.textContent = 'At ' + d.fmtTime(d.t[idx]); tip.append(head);
      for (const s of d.series) {
        const v = s.values[idx], row = document.createElement('div'); row.className = 'ct-row';
        const key = document.createElement('i'); key.style.borderTopColor = s.color; if (s.dash) key.style.borderTopStyle = 'dashed';
        const val = document.createElement('b'), a = s.lo ? s.lo[idx] : NaN, b = s.hi ? s.hi[idx] : NaN;
        // (the range within that stretch of time, where it is wide enough to read differently)
        val.textContent = v === v ? d.fmt(v) + (a === a && b === b && d.fmt(a) !== d.fmt(b) ? '  (' + d.fmt(a) + ' to ' + d.fmt(b) + ')' : '') : '–';
        const name = document.createElement('span'); name.textContent = s.name;
        row.append(key, val, name); tip.append(row);
      }
      tip.hidden = false;
      const tw = tip.offsetWidth, th = tip.offsetHeight;
      tip.style.left = (hx + 14 + tw > w ? hx - 14 - tw : hx + 14) + 'px';
      tip.style.top = Math.max(2, Math.min(h - th - 2, hv.y - th / 2)) + 'px';
    }
  }

  window.AirChart = { LineChart, PALETTE };
})();

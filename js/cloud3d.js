// Airflow Lab: the air drawn through the rooms in the 3D view, as a see-through cloud.
//
// With 3D air on, every cell of the building has its own temperature, smoke, CO2, humidity and air
// speed. The floor of the 3D view can show only one level of that. This draws all of it: the cells'
// values go to the graphics card as one block (a 3D texture), and a stack of clear sheets cutting
// through the building picks its colours from that block. Where the air is like the rest of its room
// the sheets stay clear; where it is warmer, colder, smokier, damper or faster it shows, in the same
// colours as the scale. So a plume over a radiator reads as a plume, and the warm layer under a
// ceiling as a layer. Nothing here changes the simulation.
(function () {
  'use strict';
  const S = window.AirScene;
  const SMOKE_K = 6;                 // as the flat picture: opacity = 1 - exp(-SMOKE_K * g/m3)
  const DENSITY = 3.2;               // how thick the cloud is, per metre, where the air differs most

  const VS = 'varying vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
  // vol: for every cell, r = where its value sits on the colour scale, g = how much it differs from its surroundings
  const FS = [
    'precision highp sampler3D;',
    'uniform sampler3D vol; uniform sampler2D lut; uniform vec3 size; uniform float kd; uniform float plain;',
    'varying vec3 vP;',
    'void main() {',
    '  vec2 s = texture(vol, vec3(vP.x / size.x, vP.z / size.z, vP.y / size.y)).rg;',
    '  float w = smoothstep(0.1, 1.0, s.g);',
    '  float a = 1.0 - exp(-kd * (plain > 0.5 ? s.g : w * w));',
    '  if (a < 0.004) discard;',
    '  gl_FragColor = vec4(texture2D(lut, vec2(s.r * 0.99609375 + 0.001953125, 0.5)).rgb, a);',
    '}',
  ].join('\n');

  // How the 3D air's cells are read for a layer: value(c) is a cell's value, index(v) its place on the
  // colour scale (0 to 255), the same as the flat picture works it out.
  function scaleOf(app, s3) {
    const layer = app.state.layer, R2 = app.renderer, psy = S.psy, { T, spd, smoke, co2, hum } = s3;
    let lo = 0, hi = 1;
    if (layer === 'temp') { lo = R2.range.temp.lo; hi = R2.range.temp.hi; } else if (layer === 'speed') hi = R2.range.speed.hi;
    else if (layer === 'co2') hi = window.AirRender.CO2_SPAN; else if (layer === 'rh') hi = 100;
    else if (layer === 'pressure') { lo = R2.range.pressure.lo; hi = R2.range.pressure.hi; }
    const k = 255 / Math.max(1e-9, hi - lo), p = s3.p;
    const value = layer === 'temp' ? (c) => T[c] : layer === 'speed' ? (c) => spd[c] : layer === 'smoke' ? (c) => smoke[c] : layer === 'co2' ? (c) => co2[c] : layer === 'pressure' ? (c) => p[c] : (c) => 100 * psy.rhOf(T[c], hum[c]);
    const index = layer === 'smoke' ? (v) => 255 * (1 - Math.exp(-SMOKE_K * v)) : (v) => { const x = (v - lo) * k; return x < 0 ? 0 : x > 255 ? 255 : x; };
    return { layer, lo, hi, value, index };
  }

  // The floor of the 3D view with 3D air: the air right at the floor (its lowest level), so what is
  // painted on the ground is what is at the ground. (The floor plan shows a chosen height instead.)
  class Floor {
    constructor(T, s3) {
      this.nx = s3.nx; this.ny = s3.ny;
      this.data = new Uint8Array(s3.nx * s3.ny * 4).fill(255);
      this.tex = new T.DataTexture(this.data, s3.nx, s3.ny, T.RGBAFormat);
      this.tex.colorSpace = T.SRGBColorSpace; this.tex.minFilter = this.tex.magFilter = T.LinearFilter; this.tex.needsUpdate = true;
    }
    update(app, s3) {
      const sc = scaleOf(app, s3), lut = window.AirRender.LUT[sc.layer], { nx, ny, data } = this;
      if (!lut) return;
      // (the picture's rows run the other way from the plan's)
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const v = lut[sc.index(sc.value(i + nx * j)) | 0], o = 4 * (i + nx * (ny - 1 - j));
        data[o] = v & 255; data[o + 1] = (v >> 8) & 255; data[o + 2] = (v >> 16) & 255;
      }
      this.tex.needsUpdate = true;
    }
    dispose() { this.tex.dispose(); }
  }

  class Cloud {
    // s3: the 3D air; W, H: the size of the layout on the ground (m)
    constructor(T, s3, W, H) {
      this.T = T;
      const nx = this.nx = s3.nx, ny = this.ny = s3.ny, nz = this.nz = s3.nz;
      this.top = nz * s3.h; this.W = W; this.H = H;
      this.data = new Uint8Array(nx * ny * nz * 2);
      this.tex = new T.Data3DTexture(this.data, nx, ny, nz);
      this.tex.format = T.RGFormat; this.tex.type = T.UnsignedByteType;
      this.tex.minFilter = this.tex.magFilter = T.LinearFilter; this.tex.unpackAlignment = 1; this.tex.needsUpdate = true;
      this.lutData = new Uint8Array(256 * 4);
      this.lut = new T.DataTexture(this.lutData, 256, 1, T.RGBAFormat);
      this.lut.minFilter = this.lut.magFilter = T.LinearFilter; this.lut.needsUpdate = true;
      this.lutFor = '';
      this.mat = new T.ShaderMaterial({
        uniforms: { vol: { value: this.tex }, lut: { value: this.lut }, size: { value: new T.Vector3(W, this.top, H) }, kd: { value: 0.1 }, plain: { value: 0 } },
        vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, side: T.DoubleSide,
      });
      // three stacks of sheets, one across each direction; the one most square to the eye is drawn,
      // its sheets from the far one to the near one
      this.group = new T.Group();
      const count = (cells, cap) => Math.min(cap, Math.round(cells * 1.6));
      this.stacks = {
        y: this.stack('y', count(nz * 2, 64)),
        x: this.stack('x', count(nx, 128)),
        z: this.stack('z', count(ny, 128)),
      };
      this.mean = new Float64Array(8); this.tick = 0;
    }
    // One stack: n sheets across the axis, as two meshes (near-to-far both ways).
    stack(axis, n) {
      const T = this.T, W = this.W, H = this.H, top = this.top, len = axis === 'x' ? W : axis === 'y' ? top : H;
      const pos = new Float32Array(n * 12), up = new Uint32Array(n * 6), down = new Uint32Array(n * 6);
      for (let q = 0; q < n; q++) {
        const a = (q + 0.5) * len / n, o = q * 12;
        const quad = axis === 'x' ? [a, 0, 0, a, top, 0, a, top, H, a, 0, H] : axis === 'y' ? [0, a, 0, W, a, 0, W, a, H, 0, a, H] : [0, 0, a, W, 0, a, W, top, a, 0, top, a];
        pos.set(quad, o);
        const tri = [q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3];
        up.set(tri, q * 6); down.set(tri, (n - 1 - q) * 6);
      }
      const make = (index) => {
        const geo = new T.BufferGeometry();
        geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setIndex(new T.BufferAttribute(index, 1));
        const m = new T.Mesh(geo, this.mat);
        m.frustumCulled = false; m.renderOrder = 1.5; m.visible = false;
        this.group.add(m);
        return m;
      };
      return { up: make(up), down: make(down), gap: len / n };
    }

    // Take the air's numbers as they are now. layer: what the colours show.
    update(app, s3) {
      const state = app.state, layer = state.layer, R2 = app.renderer, n = s3.n, data = this.data;
      // big grids are not refreshed on every frame
      if (this.tick++ % (n > 100000 ? 3 : 1) !== 0 && this.layerNow === layer) return;
      this.layerNow = layer;
      const lut = window.AirRender.LUT[layer];
      if (lut && this.lutFor !== layer) { this.lutData.set(new Uint8Array(lut.buffer, lut.byteOffset, 1024)); this.lut.needsUpdate = true; this.lutFor = layer; }
      const { T, spd, smoke, co2, hum, roomOf } = s3, psy = S.psy;
      let lo = 0, hi = 1;
      if (layer === 'temp') { lo = R2.range.temp.lo; hi = R2.range.temp.hi; } else if (layer === 'speed') hi = R2.range.speed.hi;
      else if (layer === 'co2') hi = window.AirRender.CO2_SPAN; else if (layer === 'rh') hi = 100;
      const k = 255 / Math.max(1e-9, hi - lo);
      const value = layer === 'temp' ? (c) => T[c] : layer === 'speed' ? (c) => spd[c] : layer === 'smoke' ? (c) => smoke[c] : layer === 'co2' ? (c) => co2[c] : (c) => 100 * psy.rhOf(T[c], hum[c]);
      // temperature, CO2 and humidity show where they differ from the rest of their room (outdoors: from the weather)
      const differs = layer === 'temp' || layer === 'co2' || layer === 'rh';
      // how big a difference makes the cloud thick: half the biggest one there is (a plume stands out
      // against a room that is only a little warmer at the top), but never less than a small fixed step
      const least = layer === 'temp' ? 1.5 : layer === 'co2' ? 250 : 8;
      const outdoors = layer === 'temp' ? (s3.tgnd != null ? s3.tgnd : s3.tout) : layer === 'co2' ? 0 : 100 * psy.rhOf(s3.tout, s3.humOut);
      let mean = this.mean;
      if (differs) {
        const rooms = s3.rooms || [];
        if (mean.length < rooms.length) mean = this.mean = new Float64Array(rooms.length);
        for (let r = 0; r < rooms.length; r++) { const cells = rooms[r]; let sum = 0; for (let q = 0; q < cells.length; q++) sum += value(cells[q]); mean[r] = cells.length ? sum / cells.length : outdoors; }
      }
      let most = 0;
      if (differs) for (let c = 0; c < n; c++) { const r = roomOf[c], dv = Math.abs(value(c) - (r >= 0 ? mean[r] : outdoors)); if (dv > most) most = dv; }
      // (eased, so the cloud does not flicker as the biggest difference moves about)
      this.span = this.span && this.spanFor === layer ? this.span + 0.2 * (Math.max(least, 0.5 * most) - this.span) : Math.max(least, 0.5 * most);
      this.spanFor = layer;
      const span = this.span;
      for (let c = 0; c < n; c++) {
        const v = value(c);
        let idx = layer === 'smoke' ? 255 * (1 - Math.exp(-SMOKE_K * v)) : (v - lo) * k;
        idx = idx < 0 ? 0 : idx > 255 ? 255 : idx;
        let w;
        if (differs) { const r = roomOf[c]; w = Math.abs(v - (r >= 0 ? mean[r] : outdoors)) / span; }
        else if (layer === 'smoke') w = v * 2;                              // smoke hides what is behind it by how much of it there is: half a gram in a cubic metre is thick
        else w = roomOf[c] < 0 ? 0 : idx / 255;                             // (the wind outdoors is everywhere: it stays on the ground's colours)
        data[2 * c] = idx; data[2 * c + 1] = w >= 1 ? 255 : w * 255;
      }
      this.tex.needsUpdate = true;
      this.mat.uniforms.plain.value = layer === 'smoke' ? 1 : 0;
    }

    // Pick the stack that faces the eye. eye, at: where the camera is and what it looks at.
    aim(eye, at) {
      const dx = eye.x - at.x, dy = eye.y - at.y, dz = eye.z - at.z, len = Math.hypot(dx, dy, dz) || 1;
      const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
      const axis = ay >= ax && ay >= az ? 'y' : ax >= az ? 'x' : 'z', d = axis === 'x' ? dx : axis === 'y' ? dy : dz;
      for (const key in this.stacks) { const st = this.stacks[key]; st.up.visible = key === axis && d >= 0; st.down.visible = key === axis && d < 0; }
      // a sheet stands for the slab of air up to the next one, as the eye crosses it
      this.mat.uniforms.kd.value = DENSITY * this.stacks[axis].gap / Math.max(0.35, Math.abs(d) / len);
    }
    hide() { for (const key in this.stacks) { this.stacks[key].up.visible = false; this.stacks[key].down.visible = false; } }
    dispose() { this.tex.dispose(); this.lut.dispose(); }
  }

  window.AirCloud = { Cloud, Floor, scaleOf };
})();

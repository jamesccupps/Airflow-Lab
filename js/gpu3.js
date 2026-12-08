// Airflow Lab: the heavy part of a 3D air step, run on the graphics card (WebGL2).
//
// The 3D solver (sim3.js) stays the master: its arrays hold the air, and everything that touches
// only a few cells stays in ordinary JavaScript (walls, ceilings, heat stores, devices, ducts,
// condensation, the roof, thermostats). What is moved here is the work done on every cell:
//
//   1. moving the velocity along itself, with buoyancy            (one pass)
//   2. making the flow add up: the pressure equation               (many passes, see below)
//   3. moving temperature, humidity, smoke and CO2 with the flow   (one pass per sub-step)
//
// The equations and the order of operations are those of sim3.js, line for line, so both give
// the same air to within the accuracy of single-precision numbers and of the pressure solve.
//
// The grid is laid out in one tall texture: cell (i, j, k) is the texel (i, j + (ny + 1) k).
// There is one more texel each way than there are cells, for the faces on the far edges.
//
// Pressure: the processor solver uses conjugate gradients with an incomplete-Cholesky
// preconditioner, which runs one cell after another and cannot be spread over a graphics card.
// Here it is red-black successive over-relaxation: all "red" cells are updated at once from their
// "black" neighbours, then the black from the red, with the best over-relaxation factor for the
// size of the box. It starts from the last step's pressure. After each step the flow that failed
// to add up is measured, and the number of sweeps for the next step is raised or lowered to hold
// it under the solver's tolerance.
(function () {
  'use strict';
  const FREE = 1;

  const VS = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }`;
  const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform ivec3 N;                      // cells each way
out vec4 o;
vec4 F(sampler2D t, int i, int j, int k) { return texelFetch(t, ivec2(i, j + (N.y + 1) * k), 0); }
ivec3 here() { ivec2 q = ivec2(gl_FragCoord.xy); int r = N.y + 1; int k = q.y / r; return ivec3(q.x, q.y - k * r, k); }
bool isCell(ivec3 c) { return c.x < N.x && c.y < N.y && c.z < N.z; }
`;

  // 1. velocity moved along itself (RK2 backtrace, trilinear sampling of each component from its
  //    own faces), buoyancy on upright faces, and faces that are blocked or held kept at their set speed
  const FS_ADVECT = HEAD + `
uniform sampler2D vel, flag, setv, sca, cell, means;
uniform float dtc, kb;                // dt / h; dt * g * beta (0: no gravity)
uniform int meansW;
float U(int i, int j, int k) { return F(vel, i, j, k).r; }
float V(int i, int j, int k) { return F(vel, i, j, k).g; }
float W(int i, int j, int k) { return F(vel, i, j, k).b; }
float sampU(vec3 g) {
  float fx = clamp(g.x, 0.0, float(N.x)), fy = clamp(g.y - 0.5, 0.0, float(N.y - 1)), fz = clamp(g.z - 0.5, 0.0, float(N.z - 1));
  int i = min(int(fx), N.x - 1), j = min(int(fy), max(0, N.y - 2)), k = min(int(fz), max(0, N.z - 2));
  float a = fx - float(i), b = fy - float(j), c = fz - float(k);
  int j1 = N.y > 1 ? j + 1 : j, k1 = N.z > 1 ? k + 1 : k;
  return mix(mix(mix(U(i, j, k), U(i + 1, j, k), a), mix(U(i, j1, k), U(i + 1, j1, k), a), b),
             mix(mix(U(i, j, k1), U(i + 1, j, k1), a), mix(U(i, j1, k1), U(i + 1, j1, k1), a), b), c);
}
float sampV(vec3 g) {
  float fx = clamp(g.x - 0.5, 0.0, float(N.x - 1)), fy = clamp(g.y, 0.0, float(N.y)), fz = clamp(g.z - 0.5, 0.0, float(N.z - 1));
  int i = min(int(fx), max(0, N.x - 2)), j = min(int(fy), N.y - 1), k = min(int(fz), max(0, N.z - 2));
  float a = fx - float(i), b = fy - float(j), c = fz - float(k);
  int i1 = N.x > 1 ? i + 1 : i, k1 = N.z > 1 ? k + 1 : k;
  return mix(mix(mix(V(i, j, k), V(i1, j, k), a), mix(V(i, j + 1, k), V(i1, j + 1, k), a), b),
             mix(mix(V(i, j, k1), V(i1, j, k1), a), mix(V(i, j + 1, k1), V(i1, j + 1, k1), a), b), c);
}
float sampW(vec3 g) {
  float fx = clamp(g.x - 0.5, 0.0, float(N.x - 1)), fy = clamp(g.y - 0.5, 0.0, float(N.y - 1)), fz = clamp(g.z, 0.0, float(N.z));
  int i = min(int(fx), max(0, N.x - 2)), j = min(int(fy), max(0, N.y - 2)), k = min(int(fz), N.z - 1);
  float a = fx - float(i), b = fy - float(j), c = fz - float(k);
  int i1 = N.x > 1 ? i + 1 : i, j1 = N.y > 1 ? j + 1 : j;
  return mix(mix(mix(W(i, j, k), W(i1, j, k), a), mix(W(i, j1, k), W(i1, j1, k), a), b),
             mix(mix(W(i, j, k + 1), W(i1, j, k + 1), a), mix(W(i, j1, k + 1), W(i1, j1, k + 1), a), b), c);
}
vec3 velAt(vec3 g) { return vec3(sampU(g), sampV(g), sampW(g)); }
// where the air now at g (in cells) came from, and the wanted component of the velocity there
float trace(vec3 g, int comp) {
  vec3 v1 = velAt(g);
  vec3 v2 = velAt(g - 0.5 * dtc * v1);
  vec3 q = g - dtc * v2;
  return comp == 0 ? sampU(q) : comp == 1 ? sampV(q) : sampW(q);
}
void main() {
  ivec3 c = here();
  vec4 fl = F(flag, c.x, c.y, c.z), sv = F(setv, c.x, c.y, c.z);
  vec3 g = vec3(c);
  float u = 0.0, v = 0.0, w = 0.0;
  if (c.y < N.y && c.z < N.z) u = fl.r == 1.0 ? trace(g + vec3(0.0, 0.5, 0.5), 0) : sv.r;
  if (c.x < N.x && c.z < N.z) v = fl.g == 1.0 ? trace(g + vec3(0.5, 0.0, 0.5), 1) : sv.g;
  if (c.x < N.x && c.y < N.y) {
    if (fl.b == 1.0) {
      w = trace(g + vec3(0.5, 0.5, 0.0), 2);
      if (kb != 0.0 && c.z >= 1 && c.z < N.z) {
        // warm air is lighter: pushed by how much warmer it is than the average of its region
        int id = int(F(cell, c.x, c.y, c.z).b + 0.5);
        float m = texelFetch(means, ivec2(id - (id / meansW) * meansW, id / meansW), 0).r;
        w += kb * (0.5 * (F(sca, c.x, c.y, c.z).r + F(sca, c.x, c.y, c.z - 1).r) - m);
      }
    } else w = sv.b;
  }
  o = vec4(u, v, w, 0.0);
}`;

  // 2a. what the pressure has to put right in each cell: sources less what flows out (m/s)
  const FS_RHS = HEAD + `
uniform sampler2D vel, flag, cell;
uniform float h;
void main() {
  ivec3 c = here();
  if (!isCell(c) || F(flag, c.x, c.y, c.z).a == 0.0) { o = vec4(0.0); return; }
  vec4 q = F(vel, c.x, c.y, c.z), s = F(cell, c.x, c.y, c.z);
  float div = F(vel, c.x + 1, c.y, c.z).r - q.r + F(vel, c.x, c.y + 1, c.z).g - q.g + F(vel, c.x, c.y, c.z + 1).b - q.b;
  o = vec4(h * (s.r + s.g) - div, 0.0, 0.0, 1.0);
}`;
  // 2b. one half-sweep of red-black over-relaxation: (number of free faces) p - sum of p across them = rhs
  const FS_SOR = HEAD + `
uniform sampler2D phi, rhs, flag, setv;
uniform int color;
uniform float omega;
void main() {
  ivec3 c = here();
  if (!isCell(c)) { o = vec4(0.0); return; }
  float ad = F(flag, c.x, c.y, c.z).a;
  if (ad == 0.0) { o = vec4(0.0); return; }
  float p = F(phi, c.x, c.y, c.z).r;
  if (((c.x + c.y + c.z) & 1) != color) { o = vec4(p, 0.0, 0.0, 1.0); return; }
  int m = int(F(setv, c.x, c.y, c.z).a + 0.5);
  float s = F(rhs, c.x, c.y, c.z).r;
  if ((m & 1) != 0) s += F(phi, c.x - 1, c.y, c.z).r;
  if ((m & 2) != 0) s += F(phi, c.x + 1, c.y, c.z).r;
  if ((m & 4) != 0) s += F(phi, c.x, c.y - 1, c.z).r;
  if ((m & 8) != 0) s += F(phi, c.x, c.y + 1, c.z).r;
  if ((m & 16) != 0) s += F(phi, c.x, c.y, c.z - 1).r;
  if ((m & 32) != 0) s += F(phi, c.x, c.y, c.z + 1).r;
  o = vec4(p + omega * (s / ad - p), 0.0, 0.0, 1.0);
}`;
  // 2c. the pressure pushes each free face; the pressure itself rides along in the fourth channel
  const FS_GRAD = HEAD + `
uniform sampler2D vel, phi, flag;
float P(int i, int j, int k) { return F(phi, i, j, k).r; }
void main() {
  ivec3 c = here();
  vec4 q = F(vel, c.x, c.y, c.z), fl = F(flag, c.x, c.y, c.z);
  float u = q.r, v = q.g, w = q.b;
  if (fl.r == 1.0 && c.y < N.y && c.z < N.z) u -= (c.x < N.x ? P(c.x, c.y, c.z) : 0.0) - (c.x > 0 ? P(c.x - 1, c.y, c.z) : 0.0);
  if (fl.g == 1.0 && c.x < N.x && c.z < N.z) v -= (c.y < N.y ? P(c.x, c.y, c.z) : 0.0) - (c.y > 0 ? P(c.x, c.y - 1, c.z) : 0.0);
  if (fl.b == 1.0 && c.x < N.x && c.y < N.y && c.z > 0 && c.z < N.z) w -= P(c.x, c.y, c.z) - P(c.x, c.y, c.z - 1);
  o = vec4(u, v, w, isCell(c) ? P(c.x, c.y, c.z) : 0.0);
}`;

  // 3. temperature, humidity, smoke and CO2 (the four channels) moved with the flow for one
  //    sub-step: what crosses each face is the upwind value, sharpened by the van Leer limiter
  const FS_SCALAR = HEAD + `
uniform sampler2D sca, vel, flag, cell, sup;
uniform vec4 phiOut, ref;             // value in air from outside the box; a typical value
uniform float cdt, dts, h;            // sub-step / h; sub-step; cell size
vec4 S(int i, int j, int k) { return F(sca, i, j, k); }
// face: the upwind cell's value; far: the cell beyond it upwind; other: the downwind cell
vec4 lim(vec4 face, vec4 far, vec4 other, float fac) {
  // (the limiter r / (1 + r) with r = a / d, written as a / (a + d). Differences smaller than 1e-30
  // are left alone: graphics cards round such numbers to zero in some operations and not in others,
  // which would turn a trace of smoke far from its source into 0 / 0.)
  vec4 d = other - face, a = face - far, r = vec4(0.0);
  for (int q = 0; q < 4; q++) {
    float sum = a[q] + d[q];
    if (abs(sum) > 1e-30 && ((a[q] > 0.0 && d[q] > 0.0) || (a[q] < 0.0 && d[q] < 0.0))) r[q] = a[q] / sum * fac * d[q];
  }
  return face + r;
}
vec4 fluxX(int f, int j, int k) {     // through the face between cells f - 1 and f
  float vl = F(vel, f, j, k).r;
  if (vl == 0.0) return vec4(0.0);
  vec4 face;
  if (vl > 0.0) {
    if (f == 0) face = phiOut;
    else { face = S(f - 1, j, k); if (f < N.x && f >= 2 && F(flag, f - 1, j, k).r != 0.0) face = lim(face, S(f - 2, j, k), S(f, j, k), 1.0 - vl * cdt); }
  } else if (f == N.x) face = phiOut;
  else { face = S(f, j, k); if (f > 0 && f < N.x - 1 && F(flag, f + 1, j, k).r != 0.0) face = lim(face, S(f + 1, j, k), S(f - 1, j, k), 1.0 + vl * cdt); }
  return vl * face;
}
vec4 fluxY(int i, int f, int k) {
  float vl = F(vel, i, f, k).g;
  if (vl == 0.0) return vec4(0.0);
  vec4 face;
  if (vl > 0.0) {
    if (f == 0) face = phiOut;
    else { face = S(i, f - 1, k); if (f < N.y && f >= 2 && F(flag, i, f - 1, k).g != 0.0) face = lim(face, S(i, f - 2, k), S(i, f, k), 1.0 - vl * cdt); }
  } else if (f == N.y) face = phiOut;
  else { face = S(i, f, k); if (f > 0 && f < N.y - 1 && F(flag, i, f + 1, k).g != 0.0) face = lim(face, S(i, f + 1, k), S(i, f - 1, k), 1.0 + vl * cdt); }
  return vl * face;
}
vec4 fluxZ(int i, int j, int f) {     // the floor and the ceiling pass nothing
  if (f <= 0 || f >= N.z) return vec4(0.0);
  float vl = F(vel, i, j, f).b;
  if (vl == 0.0) return vec4(0.0);
  vec4 face;
  if (vl > 0.0) { face = S(i, j, f - 1); if (f >= 2 && F(flag, i, j, f - 1).b != 0.0) face = lim(face, S(i, j, f - 2), S(i, j, f), 1.0 - vl * cdt); }
  else { face = S(i, j, f); if (f < N.z - 1 && F(flag, i, j, f + 1).b != 0.0) face = lim(face, S(i, j, f + 1), S(i, j, f - 1), 1.0 + vl * cdt); }
  return vl * face;
}
void main() {
  ivec3 c = here();
  if (!isCell(c)) { o = vec4(0.0); return; }
  vec4 p = S(c.x, c.y, c.z);
  vec4 dq = fluxX(c.x, c.y, c.z) - fluxX(c.x + 1, c.y, c.z) + fluxY(c.x, c.y, c.z) - fluxY(c.x, c.y + 1, c.z) + fluxZ(c.x, c.y, c.z) - fluxZ(c.x, c.y, c.z + 1);
  vec4 q = F(vel, c.x, c.y, c.z), cs = F(cell, c.x, c.y, c.z);
  float div = F(vel, c.x + 1, c.y, c.z).r - q.r + F(vel, c.x, c.y + 1, c.z).g - q.g + F(vel, c.x, c.y, c.z + 1).b - q.b;
  float s = cs.r, lk = cs.g, res = div / h - s;
  // (what little the flow fails to add up by is cancelled with a typical value; a sealed room's leak brings outdoor air or takes room air)
  vec4 d = dq / h + ref * (res - lk) + lk * (lk < 0.0 ? p : phiOut);
  if (s > 0.0) d += s * F(sup, c.x, c.y, c.z); else if (s < 0.0) d += s * p;
  o = p + dts * d;
}`;

  class Gpu3 {
    // One solver is kept and handed to each 3D air grid of the same size in turn (a browser allows
    // only a few such contexts). Null when this browser or graphics card cannot run it.
    static attach(s3) {
      if (Gpu3.shared && !Gpu3.shared.lost && Gpu3.shared.nx === s3.nx && Gpu3.shared.ny === s3.ny && Gpu3.shared.nz === s3.nz) return Gpu3.shared;
      if (Gpu3.shared) Gpu3.shared.dispose();
      Gpu3.shared = Gpu3.create(s3);
      return Gpu3.shared;
    }
    static create(s3) {
      try { return new Gpu3(s3); } catch (e) { if (typeof console !== 'undefined') console.warn('3D air on the graphics card is not available: ' + e.message); return null; }
    }
    constructor(s3) {
      if (typeof document === 'undefined') throw new Error('no page');
      const canvas = this.canvas = document.createElement('canvas');
      canvas.width = 2; canvas.height = 2;
      const gl = this.gl = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, alpha: false, powerPreference: 'high-performance' });
      if (!gl) throw new Error('no WebGL2');
      if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('cannot draw into floating-point textures');
      const { nx, ny, nz } = s3;
      this.nx = nx; this.ny = ny; this.nz = nz;
      const W = this.W = nx + 1, H = this.H = (ny + 1) * (nz + 1);
      if (H > gl.getParameter(gl.MAX_TEXTURE_SIZE) || W > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw new Error('grid too large for this graphics card');
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      this.card = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'graphics card';
      canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
      this.lost = false;

      // one triangle that covers everything
      this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao);
      const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      this.prog = {};
      for (const [name, fs] of [['advect', FS_ADVECT], ['rhs', FS_RHS], ['sor', FS_SOR], ['grad', FS_GRAD], ['scalar', FS_SCALAR]]) this.prog[name] = this.program(fs);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
      gl.viewport(0, 0, W, H);

      const T4 = () => this.texture(gl.RGBA32F, gl.RGBA), T1 = () => this.texture(gl.R32F, gl.RED);
      this.tex = { velA: T4(), velB: T4(), scaA: T4(), scaB: T4(), phiA: T1(), phiB: T1(), rhs: T1(), flag: T4(), setv: T4(), cell: T4(), sup: T4() };
      this.fbo = {};
      for (const k of ['velA', 'velB', 'scaA', 'scaB', 'phiA', 'phiB', 'rhs']) {
        const f = this.fbo[k] = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex[k], 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('cannot draw into a ' + k + ' texture');
      }
      this.means = gl.createTexture(); this.meansW = 0; this.meansH = 0;
      gl.bindTexture(gl.TEXTURE_2D, this.means);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this.buf = new Float32Array(W * H * 4);          // for sending and fetching a whole texture
      this.buf2 = new Float32Array(W * H * 4);
      // the best over-relaxation factor for a box this size, and the sweeps per step to begin with
      const big = Math.max(nx, ny, nz);
      this.omega = 2 / (1 + Math.sin(Math.PI / big));
      this.sweeps = Math.round(Math.max(24, 0.9 * big));
      this.minSweeps = 12; this.maxSweeps = Math.round(Math.max(120, 5 * big));
      // How well the flow must add up (1/s). Single-precision numbers cannot do better than about
      // 2e-5 m/s on a face, which in a cell of size h is 2e-5 / h; the tolerance is three times that
      // (never tighter than the processor solver's), so the sweeps settle instead of chasing rounding.
      this.tol = Math.max(s3.tolDiv, 6e-5 / s3.h);
      this.maxOut = 0; this.cold = 3;
      this.stats = { sweeps: this.sweeps, divError: 0, msGpu: 0 };
      if (gl.getError() !== gl.NO_ERROR) throw new Error('the graphics card reported an error while setting up');
    }

    program(fs) {
      const gl = this.gl, sh = (type, src) => {
        const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
        return s;
      };
      const p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
      gl.bindAttribLocation(p, 0, 'a');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('program: ' + gl.getProgramInfoLog(p));
      const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name] = gl.getUniformLocation(p, info.name); }
      return { p, u };
    }
    texture(internal, format) {
      const gl = this.gl, t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, this.W, this.H, 0, format, gl.FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    }
    send(tex, data) { const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.W, this.H, gl.RGBA, gl.FLOAT, data); }
    // Draw into `target` with a program; ins: texture name in the shader -> texture; nums: its other inputs.
    pass(name, target, ins, nums) {
      const gl = this.gl, pr = this.prog[name];
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[target]);
      gl.useProgram(pr.p);
      gl.uniform3i(pr.u.N, this.nx, this.ny, this.nz);
      let unit = 0;
      for (const k in ins) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, ins[k]); gl.uniform1i(pr.u[k], unit); unit++; }
      if (nums) for (const k in nums) {
        const v = nums[k], loc = pr.u[k];
        if (loc == null) continue;
        if (Array.isArray(v)) gl.uniform4f(loc, v[0], v[1], v[2], v[3]); else if (k === 'color' || k === 'meansW') gl.uniform1i(loc, v); else gl.uniform1f(loc, v);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // What does not change from step to step: which faces pass air, set speeds, sources, the regions of air.
    sendStatics(s3) {
      const { nx, ny, nz, W } = this, sy = nx, sz = nx * ny, r = ny + 1, h = s3.h;
      // a sealed region cannot gain or lose air: whatever its sources and held faces would add leaks through its shell
      s3.leak.fill(0);
      const setDiv = (c) => {
        const fu = s3.cu[c], fv = s3.cv[c];
        return (s3.fu[fu + 1] !== FREE ? s3.uSet[fu + 1] : 0) - (s3.fu[fu] !== FREE ? s3.uSet[fu] : 0)
          + (s3.fv[fv + nx] !== FREE ? s3.vSet[fv + nx] : 0) - (s3.fv[fv] !== FREE ? s3.vSet[fv] : 0)
          + (s3.fw[c + sz] !== FREE ? s3.wSet[c + sz] : 0) - (s3.fw[c] !== FREE ? s3.wSet[c] : 0);
      };
      for (const cells of s3.closedComps) {
        let sum = 0;
        for (let q = 0; q < cells.length; q++) sum += h * s3.src[cells[q]] - setDiv(cells[q]);
        const lk = -sum / cells.length / h;
        if (lk !== 0) for (let q = 0; q < cells.length; q++) s3.leak[cells[q]] = lk;
      }
      const flag = this.buf, setv = this.buf2;
      flag.fill(0); setv.fill(0);
      for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
        const o = 4 * (i + W * (j + r * k));
        if (j < ny && k < nz) { const f = i + (nx + 1) * (j + ny * k); flag[o] = s3.fu[f]; setv[o] = s3.uSet[f]; }
        if (i < nx && k < nz) { const f = i + nx * (j + (ny + 1) * k); flag[o + 1] = s3.fv[f]; setv[o + 1] = s3.vSet[f]; }
        if (i < nx && j < ny) { const f = i + nx * (j + ny * k); flag[o + 2] = s3.fw[f]; setv[o + 2] = s3.wSet[f]; }
        if (i < nx && j < ny && k < nz) {
          const c = i + sy * j + sz * k;
          flag[o + 3] = s3.Ad[c];
          setv[o + 3] = (i > 0 && s3.Ax[c - 1] ? 1 : 0) + (s3.Ax[c] ? 2 : 0) + (j > 0 && s3.Ay[c - sy] ? 4 : 0) + (s3.Ay[c] ? 8 : 0) + (k > 0 && s3.Az[c - sz] ? 16 : 0) + (s3.Az[c] ? 32 : 0);
        }
      }
      this.send(this.tex.flag, flag); this.send(this.tex.setv, setv);
      const cell = this.buf; cell.fill(0);
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const c = i + sy * j + sz * k, o = 4 * (i + W * (j + r * k));
        cell[o] = s3.src[c]; cell[o + 1] = s3.leak[c]; cell[o + 2] = s3.comp[c];
      }
      this.send(this.tex.cell, cell);
      this.sendSupply(s3);
      // the velocity and pressure as the processor has them
      const v = this.buf, k1 = s3.dtLast ? s3.dtLast / (1.2 * h) : 0;
      v.fill(0);
      for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
        const o = 4 * (i + W * (j + r * k));
        if (j < ny && k < nz) v[o] = s3.u[i + (nx + 1) * (j + ny * k)];
        if (i < nx && k < nz) v[o + 1] = s3.v[i + nx * (j + (ny + 1) * k)];
        if (i < nx && j < ny) v[o + 2] = s3.w[i + nx * (j + ny * k)];
        if (i < nx && j < ny && k < nz) v[o + 3] = s3.p[i + sy * j + sz * k] * k1;
      }
      this.send(this.tex.velA, v);
      // (the pressure to start from: single channel)
      const gl = this.gl, ph = new Float32Array(W * this.H);
      for (let q = 0; q < ph.length; q++) ph[q] = v[4 * q + 3];
      gl.bindTexture(gl.TEXTURE_2D, this.tex.phiA); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, this.H, gl.RED, gl.FLOAT, ph);
      this.cold = 3;
    }
    // The sources alone, as the processor has them now: what each cell is given or loses, and what the air given is like.
    sendSources(s3) {
      const { nx, ny, nz, W } = this, sy = nx, sz = nx * ny, r = ny + 1, cell = this.buf;
      cell.fill(0);
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const c = i + sy * j + sz * k, o = 4 * (i + W * (j + r * k));
        cell[o] = s3.src[c]; cell[o + 1] = s3.leak[c]; cell[o + 2] = s3.comp[c];
      }
      this.send(this.tex.cell, cell);
      this.sendSupply(s3);
    }
    sendSupply(s3) {
      const { nx, ny, nz, W } = this, r = ny + 1, b = this.buf;
      b.fill(0);
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
        let c = nx * (j + ny * k), o = 4 * W * (j + r * k);
        for (let i = 0; i < nx; i++, c++, o += 4) { if (s3.src[c] > 0) { b[o] = s3.srcT[c]; b[o + 1] = s3.srcW[c]; b[o + 2] = s3.srcS[c]; b[o + 3] = s3.srcC[c]; } }
      }
      this.send(this.tex.sup, b);
    }

    // One step of the 3D air, in place of Sim3.step. Returns false, with nothing changed, if the
    // graphics card has dropped this page's context (the processor solver then carries on).
    step(s3, dt) {
      const gl = this.gl, { nx, ny, nz, W, H } = this, sy = nx, sz = nx * ny, r = ny + 1, h = s3.h, n = s3.n, T = this.tex;
      if (gl.isContextLost()) { this.lost = true; return false; }
      const t0 = performance.now();
      if (this.owner !== s3) { this.owner = s3; s3.gpuDirty = true; }
      if (s3.gpuDirty) { this.sendStatics(s3); s3.gpuDirty = false; }
      else if (s3.srcDirty) this.sendSources(s3);      // (the air between storeys moves its sources as the temperatures move)
      s3.srcDirty = false;
      // ducts: the air they deliver, from the air they take in (a few cells, in JavaScript)
      s3.updateDucts(); s3.spreadAtticHeat();
      if (s3.ducts.length || s3.portals.length) this.sendSupply(s3);
      // the scalars as they stand, and the mean temperature of every region (for buoyancy)
      const b = this.buf, Ts = s3.T, Hm = s3.hum, Sm = s3.smoke, Co = s3.co2;
      let tsum = 0;
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
        let c = nx * (j + ny * k), o = 4 * W * (j + r * k);
        for (let i = 0; i < nx; i++, c++, o += 4) { const t = Ts[c]; tsum += t; b[o] = t; b[o + 1] = Hm[c]; b[o + 2] = Sm[c]; b[o + 3] = Co[c]; }
      }
      this.send(T.scaA, b);
      const comps = s3.comps, mw = Math.min(4096, Math.max(1, comps.length)), mh = Math.max(1, Math.ceil(comps.length / mw));
      const mean = this.meanBuf && this.meanBuf.length === mw * mh ? this.meanBuf : (this.meanBuf = new Float32Array(mw * mh));
      if (s3.gravity) for (let m = 0; m < comps.length; m++) { const cells = comps[m]; let s = 0; for (let q = 0; q < cells.length; q++) s += Ts[cells[q]]; mean[m] = s / cells.length; }
      gl.bindTexture(gl.TEXTURE_2D, this.means);
      if (mw !== this.meansW || mh !== this.meansH) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, mw, mh, 0, gl.RED, gl.FLOAT, mean); this.meansW = mw; this.meansH = mh; }
      else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, mw, mh, gl.RED, gl.FLOAT, mean);

      // 1. velocity along itself, buoyancy, held faces
      this.pass('advect', 'velB', { vel: T.velA, flag: T.flag, setv: T.setv, sca: T.scaA, cell: T.cell, means: this.means }, { dtc: dt / h, kb: s3.gravity ? dt * 9.81 * (1 / 293.15) : 0, meansW: mw });
      // 2. pressure
      this.pass('rhs', 'rhs', { vel: T.velB, flag: T.flag, cell: T.cell }, { h });
      const sweeps = this.cold > 0 ? Math.min(this.maxSweeps, 3 * this.sweeps) : this.sweeps;
      for (let it = 0; it < sweeps; it++) {
        this.pass('sor', 'phiB', { phi: T.phiA, rhs: T.rhs, flag: T.flag, setv: T.setv }, { color: 0, omega: this.omega });
        this.pass('sor', 'phiA', { phi: T.phiB, rhs: T.rhs, flag: T.flag, setv: T.setv }, { color: 1, omega: this.omega });
      }
      this.pass('grad', 'velA', { vel: T.velB, phi: T.phiA, flag: T.flag }, null);
      // 3. the scalars with that flow, in as many sub-steps as the fastest air needs
      let nsub = Math.ceil(1.25 * this.maxOut * dt / h / 0.5);
      if (!(nsub >= 1)) nsub = 1; else if (nsub > 60) nsub = 60;
      const dts = dt / nsub, nums = { phiOut: [s3.tout, s3.humOut, 0, 0], ref: [tsum / n, 0, 0, 0], cdt: dts / h, dts, h };
      let from = 'scaA', to = 'scaB';
      for (let q = 0; q < nsub; q++) { this.pass('scalar', to, { sca: T[from], vel: T.velA, flag: T.flag, cell: T.cell, sup: T.sup }, nums); const sw = from; from = to; to = sw; }
      // bring it all back
      const vb = this.buf2;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo.velA); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, vb);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[from]); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, b);
      if (gl.isContextLost()) { this.lost = true; return false; }
      const tGpu = performance.now();
      const scale = 1.2 * h / dt, { u, v, w, p } = s3;
      for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) {
        let o = 4 * W * (j + r * k);
        const fu = (nx + 1) * (j + ny * k), fv = nx * (j + (ny + 1) * k), fw = nx * (j + ny * k), inU = j < ny && k < nz, inW = j < ny, inV = k < nz, cellRow = j < ny && k < nz;
        for (let i = 0; i <= nx; i++, o += 4) {
          if (inU) u[fu + i] = vb[o];
          if (i < nx) {
            if (inV) v[fv + i] = vb[o + 1];
            if (inW) w[fw + i] = vb[o + 2];
            if (cellRow) { const c = fw + i; p[c] = vb[o + 3] * scale; Ts[c] = b[o]; Hm[c] = b[o + 1]; Sm[c] = b[o + 2]; Co[c] = b[o + 3]; }
          }
        }
      }
      // what the flow does in each cell: what still fails to add up, the speed, the fastest way out (for the next step's sub-steps)
      const { cu, cv, src, res, spd, leak, Ad } = s3;
      let maxOut = 0, maxSpd = 0, worst = 0;
      for (let c = 0; c < n; c++) {
        const uL = u[cu[c]], uR = u[cu[c] + 1], vF = v[cv[c]], vB = v[cv[c] + nx], wD = w[c], wU = w[c + sz];
        const rs = (uR - uL + vB - vF + wU - wD) / h - src[c];
        res[c] = rs;
        if (Ad[c]) { const e = rs - leak[c]; if (e > worst) worst = e; else if (-e > worst) worst = -e; }
        const out = (uL < 0 ? -uL : 0) + (uR > 0 ? uR : 0) + (vF < 0 ? -vF : 0) + (vB > 0 ? vB : 0) + (wD < 0 ? -wD : 0) + (wU > 0 ? wU : 0);
        if (out > maxOut) maxOut = out;
        const cx = 0.5 * (uL + uR), cy = 0.5 * (vF + vB), cz = 0.5 * (wD + wU), sp = Math.sqrt(cx * cx + cy * cy + cz * cz);
        spd[c] = sp; if (sp > maxSpd) maxSpd = sp;
      }
      this.maxOut = maxOut;
      // sealed regions: pressure shown against their own average
      for (const cells of s3.closedComps) {
        let sum = 0;
        for (let q = 0; q < cells.length; q++) sum += p[cells[q]];
        const m = sum / cells.length;
        for (let q = 0; q < cells.length; q++) p[cells[q]] -= m;
      }
      // more sweeps next time if the flow did not add up well enough, fewer if it did so with room to spare
      if (this.cold > 0) this.cold--;
      else if (worst > this.tol) this.sweeps = Math.min(this.maxSweeps, Math.ceil(this.sweeps * 1.25) + 2);
      else if (worst < 0.5 * this.tol) this.sweeps = Math.max(this.minSweeps, Math.floor(this.sweeps * 0.95));
      s3.stats.iters = sweeps; s3.stats.nsub = nsub; s3.stats.maxSpeed = maxSpd;
      this.stats.sweeps = sweeps; this.stats.divError = worst; this.stats.msGpu = tGpu - t0;
      s3.dtLast = dt;
      // the rest of the step is the processor's, as in Sim3.transport and Sim3.step
      s3.heatStep(dt);
      if (s3.smokeActive) { const s = s3.smokeSrc; for (let c = 0; c < n; c++) Sm[c] += dt * s[c]; }
      if (s3.co2Active) { const s = s3.co2Src; for (let c = 0; c < n; c++) Co[c] += dt * s[c]; }
      if (s3.humOn) { const s = s3.humSrc; for (let c = 0; c < n; c++) Hm[c] += dt * s[c]; s3.surfaceMoisture(dt); }
      if (s3.planRoof) s3.planRoof.advance(s3, dt);
      s3.time += dt; s3.steps++;
      return true;
    }

    dispose() {
      const gl = this.gl, ext = gl.getExtension('WEBGL_lose_context');
      this.lost = true;
      if (ext) ext.loseContext();
    }
  }

  window.AirGpu3 = { Gpu3 };
})();

// Draws a LandField with WebGL2. Draws only while something moves, then stops, so an open map costs no battery.
import { BED, hash, type LandField } from './field.js';
import type { Light, RGB } from './light.js';
import { LIGHT, RINGS, SHEET } from './shaders.js';

const FOV = 0.46;
const TAN = Math.tan(FOV / 2);
/** Part of the stage, in fractions, that panels and words cover. The land is framed in what is left. */
export interface Inset {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
interface Camera {
  x: number;
  z: number;
  dist: number;
  pitch: number;
}
type Program = { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
type Mesh = { vao: WebGLVertexArrayObject; buffers: WebGLBuffer[]; n: number };

const mul = (a: Float32Array, b: Float32Array) => {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return o;
};
const ease = (k: number) => k * k * k * (k * (k * 6 - 15) + 10);

/** How hard the device finds it, after a frame that took `gap` ms. Past 12, draw fewer pixels. A pause is not a frame. */
export function strain(slow: number, gap: number): number {
  if (gap >= 1000) return slow;
  if (gap > 60) return slow + 5;
  if (gap > 26) return slow + 1;
  return gap < 20 ? Math.max(0, slow - 0.5) : slow;
}

export class LandView {
  cam: Camera = { x: 0, z: 0, dist: 9, pitch: 0.95 };
  goal: Camera = { ...this.cam };
  inset: Inset = { left: 0, right: 0, top: 0, bottom: 0 };
  light!: Light;
  ink: RGB = [0.07, 0.19, 0.24];
  mark: RGB = [0.68, 0.1, 0.42];
  pick: { x: number; z: number } | null = null;
  /** 0..1: how much of the coast being compared with is drawn. */
  ghost = 0;
  /** Direction the lines along the coast travel: 1 in towards the land, -1 out from it. */
  turn = 1;
  onFrame: () => void = () => {};
  /** Called once per drawn frame while awake; returns whether the land itself is still moving. */
  onStep: (dt: number) => boolean = () => false;
  frames = 0;

  private gl: WebGL2RenderingContext | null = null;
  private sheet!: Program;
  private lamp!: Program;
  private quad!: Mesh;
  private ground: Mesh | null = null;
  private grain!: WebGLTexture;
  private heights!: WebGLTexture;
  private lit!: WebGLTexture;
  private target!: WebGLFramebuffer;
  private field: LandField | null = null;
  private stale = true;
  private lightKey = '';
  private matrix = new Float32Array(16);
  private eye: RGB = [0, 1, 0];
  private trip: { from: Camera; at: number; seconds: number; lift: number } | null = null;
  private speed: Camera = { x: 0, z: 0, dist: 0, pitch: 0 };
  private rings: { x: number; z: number; age: number; power: number }[] = [];
  private raf = 0;
  private last = 0;
  private time = 20;
  private alive = 0;
  private streak = 0;
  private slow = 0;
  private scale: number;
  private sharp = false;
  private visible = true;

  /** Throws when WebGL2 is missing. `still`: no motion that the person did not cause. */
  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly still: boolean,
  ) {
    this.scale = !still && matchMedia('(pointer: coarse)').matches ? 0.85 : 1;
    this.start();
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.gl = null;
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.ground = null;
      this.start();
      if (this.field) this.setField(this.field);
    });
  }

  private start() {
    const gl = this.canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'low-power' });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.sheet = this.program(SHEET);
    this.lamp = this.program(LIGHT);
    this.quad = this.mesh([0, 0, 1, 0, 0, 1, 1, 1], [0, 1, 2, 2, 1, 3]);
    this.heights = gl.createTexture()!;
    this.lit = gl.createTexture()!;
    this.target = gl.createFramebuffer()!;
    // One tiling grain instead of noise worked out per pixel. r: height, gb: its slope.
    const S = 256;
    const f = new Float32Array(S * S);
    const wrap = (x: number, y: number, p: number) => {
      const xi = Math.floor(x);
      const yi = Math.floor(y);
      const a = x - xi;
      const b = y - yi;
      const h = (i: number, j: number) => hash((((xi + i) % p) + p) % p + p * 13, (((yi + j) % p) + p) % p + p * 7);
      const k = a * a * (3 - 2 * a);
      const l = b * b * (3 - 2 * b);
      return (h(0, 0) * (1 - k) + h(1, 0) * k) * (1 - l) + (h(0, 1) * (1 - k) + h(1, 1) * k) * l;
    };
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        let s = 0;
        let a = 0.5;
        for (let p = 5; p < 170; p *= 2) {
          s += a * wrap((x / S) * p, (y / S) * p, p);
          a *= 0.52;
        }
        f[y * S + x] = s;
      }
    const at = (x: number, y: number) => f[((y + S) % S) * S + ((x + S) % S)]!;
    const px = new Uint8Array(S * S * 4);
    const byte = (v: number) => Math.max(0, Math.min(255, v));
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) px.set([byte((at(x, y) - 0.22) * 440), byte(128 + (at(x - 1, y) - at(x + 1, y)) * 900), byte(128 + (at(x, y - 1) - at(x, y + 1)) * 900), 255], (y * S + x) * 4);
    this.grain = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.grain);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  }

  private program([vs, fs]: readonly [string, string]): Program {
    const gl = this.gl!;
    const p = gl.createProgram()!;
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, 'aP');
    gl.linkProgram(p);
    const u: Program['u'] = {};
    for (let i = 0; i < (gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0); i++) {
      const name = gl.getActiveUniform(p, i)!.name.replace('[0]', '');
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }

  private mesh(v: number[], ix: number[]): Mesh {
    const gl = this.gl!;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const a = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, a);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(ix), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, buffers: [a, b], n: ix.length };
  }

  setField(field: LandField) {
    this.field = field;
    const gl = this.gl;
    if (!gl) return;
    if (this.ground) {
      gl.deleteVertexArray(this.ground.vao);
      this.ground.buffers.forEach((b) => gl.deleteBuffer(b));
    }
    const nx = Math.min(260, field.nx);
    const nz = Math.min(260, field.nz);
    const v: number[] = [];
    const ix: number[] = [];
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) v.push(i / (nx - 1), j / (nz - 1));
    for (let j = nz - 2; j >= 0; j--)
      for (let i = 0; i < nx - 1; i++) {
        const o = j * nx + i; // nearest row first, so ground behind a mountain is never coloured in
        ix.push(o, o + nx, o + 1, o + 1, o + nx, o + nx + 1);
      }
    this.ground = this.mesh(v, ix);
    const flat = (tex: WebGLTexture, inner: number, type: number, data: Float32Array | null) => {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, inner, field.nx, field.nz, 0, gl.RGBA, type, data);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    };
    flat(this.heights, gl.RGBA16F, gl.FLOAT, field.data);
    flat(this.lit, gl.RGBA8, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.lit, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.touch();
  }
  /** Call after field.shape(). */
  touch() {
    this.stale = true;
    this.draw();
  }

  /* ---- when to draw ---- */
  draw() {
    if (!this.raf && this.gl && this.visible) this.raf = requestAnimationFrame((t) => this.tick(t));
  }
  /** Let the sea move for a while, then settle. */
  wake(seconds = 12) {
    if (!this.still) this.alive = Math.max(this.alive, seconds);
    this.draw();
  }
  setVisible(on: boolean) {
    this.visible = on;
    if (on) this.draw();
    else {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.last = 0; // time out of sight is not a slow frame
    }
  }
  /** Rings on the water, from a touch or from land coming up. */
  ripple(x: number, z: number, power = 1) {
    if (this.still) return;
    this.rings = [{ x, z, age: 0, power }, ...this.rings].slice(0, RINGS);
    this.wake(5);
  }

  /** Travel to the goal as one movement. */
  fly(seconds = 1.5, lift = 0.1) {
    if (this.still) {
      Object.assign(this.cam, this.goal);
      this.draw();
      return;
    }
    this.trip = { from: { ...this.cam }, at: 0, seconds, lift };
    this.speed = { x: 0, z: 0, dist: 0, pitch: 0 };
    this.wake(seconds + 3);
  }
  get flying() {
    return this.trip !== null;
  }
  /** A hand on the map takes over from any flight. */
  hold() {
    if (this.trip) this.goal = { ...this.cam };
    this.trip = null;
  }

  private tick(t: number) {
    this.raf = 0;
    const gap = this.last ? t - this.last : 16;
    this.last = t;
    const dt = gap / 1000; // never capped: all movement is exact at any step, so a slow device sees fewer pictures, not a longer film
    let moving = false;
    const c = this.cam;
    const g = this.goal;
    if (this.still) Object.assign(c, g);
    else if (this.trip) {
      const p = this.trip;
      p.at = Math.min(1, p.at + dt / p.seconds);
      const e = ease(p.at);
      for (const k of ['x', 'z', 'pitch'] as const) c[k] = p.from[k] + (g[k] - p.from[k]) * e;
      c.dist = Math.exp(Math.log(p.from.dist) + (Math.log(g.dist) - Math.log(p.from.dist)) * e) * (1 + p.lift * Math.sin(Math.PI * e));
      if (p.at >= 1) this.trip = null;
      moving = true;
    } else
      for (const k of ['x', 'z', 'dist', 'pitch'] as const) {
        const d = g[k] - c[k];
        const v = this.speed[k];
        if (Math.abs(d) < 0.0008 && Math.abs(v) < 0.005) {
          c[k] = g[k];
          this.speed[k] = 0;
          continue;
        }
        const w = 13; // a spring that never overshoots
        const x = (v - w * d) * dt;
        const f = Math.exp(-w * dt);
        c[k] = g[k] - (d - x) * f;
        this.speed[k] = (v - w * x) * f;
        moving = true;
      }
    if (this.alive > 0) {
      this.time += dt * Math.min(1, this.alive / 2.5);
      this.alive = Math.max(0, this.alive - dt); // by the clock, so a slow device rests as soon as a fast one
      moving = true;
    }
    if (this.rings.length) {
      this.rings.forEach((r) => (r.age += dt));
      this.rings = this.rings.filter((r) => r.age < 3.2);
      moving = true;
    }
    if (this.onStep(dt)) moving = true;
    // Too slow for this device: fewer pixels, not fewer frames. Judged only between back-to-back frames.
    if (this.streak > 3) {
      this.slow = strain(this.slow, gap);
      if (this.slow > 12 && this.scale * Math.min(devicePixelRatio || 1, 2) > 0.8) {
        this.scale *= 0.8;
        this.slow = 0;
      }
    }
    if (moving) this.sharp = false;
    this.streak = moving ? this.streak + 1 : 0;
    this.render();
    if (moving) this.draw();
    else {
      this.last = 0;
      if (this.scale < 1 && !this.sharp) {
        this.sharp = true; // at rest, always full detail
        this.render();
      }
    }
  }

  /* ---- camera ---- */
  private aim(c: Camera) {
    const asp = this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
    const s = Math.sin(c.pitch);
    const k = Math.cos(c.pitch);
    const eye: RGB = [c.x, s * c.dist, c.z + k * c.dist];
    const n = Math.max(0.1, c.dist * 0.05);
    const far = c.dist * 6;
    const { left, right, top, bottom } = this.inset;
    const P = new Float32Array([1 / (TAN * asp), 0, 0, 0, 0, 1 / TAN, 0, 0, -(left - right), -(bottom - top), (far + n) / (n - far), -1, 0, 0, (2 * far * n) / (n - far), 0]);
    // North is up, always: the way to a familiar place never changes.
    const view = new Float32Array([1, 0, 0, 0, 0, k, s, 0, 0, -s, k, 0, -eye[0], -(k * eye[1] - s * eye[2]), -(s * eye[1] + k * eye[2]), 1]);
    return { m: mul(P, view), eye };
  }
  /** Moves the goal so that these points, with room for a coast and a name around each, fill the free part of the stage. */
  frame(points: { x: number; z: number }[], pitch: number, closest = 4.2) {
    if (!points.length) {
      this.goal = { x: 0, z: 0, dist: 7, pitch };
      return;
    }
    const xs = points.map((p) => p.x);
    const zs = points.map((p) => p.z);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    const z = (Math.min(...zs) + Math.max(...zs)) / 2;
    const { left, right, top, bottom } = this.inset;
    const fits = (dist: number, shift: number) => {
      const { m } = this.aim({ x, z: z + shift, dist, pitch });
      let low = 1;
      let high = -1;
      let ok = true;
      for (const p of points)
        for (const [px, py, pz] of [
          [p.x - 0.62, 0, p.z],
          [p.x + 0.62, 0, p.z],
          [p.x, 0, p.z + 0.55],
          [p.x, 0.8, p.z],
        ] as const) {
          const w = m[3]! * px + m[7]! * py + m[11]! * pz + m[15]!;
          const X = (m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!) / w;
          const Y = (m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!) / w;
          low = Math.min(low, Y + 1 - 2 * bottom);
          high = Math.max(high, Y - 1 + 2 * top);
          ok &&= w > 0.2 && X > -1 + 2 * left && X < 1 - 2 * right;
        }
      return { ok: ok && low >= 0 && high <= 0, tilt: low + high };
    };
    let lo = closest;
    let hi = 90;
    let shift = 0;
    for (let i = 0; i < 20; i++) {
      const mid = i === 0 ? lo : (lo + hi) / 2;
      // Centre what is seen, not what is there: near things take more of the stage than far ones.
      let a = -mid / 2;
      let b = mid / 2;
      for (let q = 0; q < 12; q++) {
        const s = (a + b) / 2;
        if (fits(mid, s).tilt < 0) a = s;
        else b = s;
      }
      const s = (a + b) / 2;
      if (fits(mid, s).ok) {
        hi = mid;
        shift = s;
        if (i === 0) break;
      } else lo = mid;
    }
    this.goal = { x, z: z + shift, dist: hi, pitch };
  }
  /** Stage position of a world point, in CSS pixels. */
  project(x: number, y: number, z: number) {
    const m = this.matrix;
    const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
    return {
      x: (((m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w) * 0.5 + 0.5) * this.canvas.clientWidth,
      y: (0.5 - ((m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w) * 0.5) * this.canvas.clientHeight,
    };
  }
  /** Where on the sea a stage position points. */
  seaAt(px: number, py: number) {
    const { left, right, top, bottom } = this.inset;
    const asp = this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
    const X = ((px / this.canvas.clientWidth) * 2 - 1 - (left - right)) * TAN * asp;
    const Y = (1 - (py / this.canvas.clientHeight) * 2 - (bottom - top)) * TAN;
    const s = Math.sin(this.cam.pitch);
    const k = Math.cos(this.cam.pitch);
    const dy = Y * k - s;
    const dz = -Y * s - k;
    const t = this.eye[1] / Math.max(0.05, -dy);
    return { x: this.eye[0] + X * t, z: this.eye[2] + dz * t };
  }

  private render() {
    const gl = this.gl;
    const f = this.field;
    if (!gl || !f || !this.ground || !this.light) return;
    this.frames++;
    const dpr = Math.min(devicePixelRatio || 1, 2) * (this.sharp ? 1 : this.scale);
    const W = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const H = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== W || this.canvas.height !== H) [this.canvas.width, this.canvas.height] = [W, H];
    const { m, eye } = this.aim(this.cam);
    this.matrix = m;
    this.eye = eye;
    const L = this.light;
    const use = ({ p, u }: Program) => {
      gl.useProgram(p);
      gl.uniform4f(u.uBox!, f.x0, f.z0, f.w, f.d);
      gl.uniform3fv(u.uSun!, L.sun);
      [this.heights, this.lit, this.grain].forEach((tex, i) => {
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        const at = u[['uH', 'uLit', 'uGrain'][i]!];
        if (at) gl.uniform1i(at, i);
      });
      return u;
    };
    const key = L.sun.join();
    if (this.stale || key !== this.lightKey) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.heights);
      if (this.stale) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, f.nx, f.nz, gl.RGBA, gl.FLOAT, f.data);
      const u = use(this.lamp);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, null); // it is about to be drawn into
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
      gl.viewport(0, 0, f.nx, f.nz);
      gl.disable(gl.DEPTH_TEST);
      gl.uniform2f(u.uTexel!, 1 / f.nx, 1 / f.nz);
      this.put(this.quad);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.stale = false;
      this.lightKey = key;
    }
    gl.viewport(0, 0, W, H);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(...L.seaC, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const u = use(this.sheet);
    gl.uniformMatrix4fv(u.uView!, false, m);
    const three: [string, RGB][] = [['uEye', eye], ['uSunC', L.sunC], ['uShade', L.shade], ['uSeaA', L.seaA], ['uSeaB', L.seaB], ['uSeaC', L.seaC], ['uInk', this.ink], ['uMark', this.mark]];
    for (const [n, v] of three) gl.uniform3fv(u[n]!, v);
    gl.uniform1f(u.uTime!, this.time);
    gl.uniform1f(u.uNight!, L.night);
    gl.uniform1f(u.uGhost!, this.ghost);
    gl.uniform1f(u.uTurn!, this.turn);
    gl.uniform1f(u.uDash!, Math.min(70, (0.42 * this.canvas.clientHeight) / this.cam.dist)); // dashes keep their size on screen
    gl.uniform4f(u.uPick!, this.pick?.x ?? 0, this.pick?.z ?? 0, 0, this.pick ? 1 : 0);
    const rings = new Float32Array(RINGS * 4);
    this.rings.forEach((r, i) => rings.set([r.x, r.z, 0.1 + r.age * 0.55, r.power * Math.min(1, r.age * 6) * Math.max(0, 1 - r.age / 3.2) ** 1.5], i * 4));
    gl.uniform4fv(u.uRing!, rings);
    gl.uniform1f(u.uWide!, 0);
    this.put(this.ground);
    gl.uniform1f(u.uWide!, 1 + (this.cam.dist * 8) / Math.min(f.w, f.d));
    this.put(this.quad);
    gl.bindVertexArray(null);
    this.onFrame();
  }
  private put(m: Mesh) {
    this.gl!.bindVertexArray(m.vao);
    this.gl!.drawElements(this.gl!.TRIANGLES, m.n, this.gl!.UNSIGNED_INT, 0);
  }
}
export { BED };

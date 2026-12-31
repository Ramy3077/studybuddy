// Recall estimates in, heights out. Plain arithmetic, no drawing; test/field.test.ts holds it to its promises:
// a summit stands exactly as high as its own estimate, and nothing anywhere stands higher than the best remembered.
import { SEA } from '../model/track.js';
import { REACHABLE } from '../world/place.js';

/** World units of height per whole unit of recall: a straight line, so twice as far above the sea is twice as much. */
export const RELIEF = 1.25;
/** The sea bed. Something at 0% still stands a little above it: a shoal, not nothing. */
export const BED = -0.58;
/** How far a mountain spreads. */
const REACH = 1.3;
/** Draws as open sea bed. */
export const NOTHING = SEA + BED / RELIEF;

export const elevation = (recall: number) => (recall - SEA) * RELIEF;

export function hash(x: number, y: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const u = x - xi;
  const v = y - yi;
  const a = u * u * u * (u * (u * 6 - 15) + 10);
  const b = v * v * v * (v * (v * 6 - 15) + 10);
  const p = hash(xi, yi);
  const q = hash(xi + 1, yi);
  const r = hash(xi, yi + 1);
  const s = hash(xi + 1, yi + 1);
  return p + (q - p) * a + (r - p) * b + (p - q - r + s) * a * b;
}
const smooth = (t: number) => t * t * (3 - 2 * t);
/** Ridged noise, 0..1: sharp crests, broad hollows. Only ever used to cut downwards. */
function crests(x: number, y: number): number {
  let s = 0;
  let a = 0.6;
  let f = 1;
  let prev = 1;
  for (let o = 0; o < 3; o++) {
    const n = 1 - Math.abs(noise(x * f, y * f) * 2 - 1);
    s += n * n * a * prev;
    prev = n;
    a *= 0.52;
    f *= 2.07;
  }
  return Math.min(1, s);
}
/** A mountain's profile: a narrow top on a broad massif with a long foot. 1 at the summit, 0 at REACH. */
const profile = (d: number) => (d >= REACH ? 0 : (0.8 * Math.exp(-((d / 0.8) ** 2)) + 0.2 * Math.exp((0.05 - Math.hypot(d, 0.05)) / 0.17)) * smooth(Math.min(1, (REACH - d) / 0.45)));

export interface Node {
  x: number;
  y: number;
}
export interface Ridge {
  a: number;
  b: number;
  strength: number;
}

/** Things by position, so that a cell only looks at what is near it and a big atlas is not slower per cell. */
class Near {
  private cells = new Map<string, number[]>();
  constructor(
    points: Node[],
    private size: number,
  ) {
    points.forEach((p, i) => {
      const key = `${Math.floor(p.x / size)},${Math.floor(p.y / size)}`;
      const list = this.cells.get(key);
      if (list) list.push(i);
      else this.cells.set(key, [i]);
    });
  }
  around(x: number, y: number): number[] {
    const cx = Math.floor(x / this.size);
    const cy = Math.floor(y / this.size);
    const out: number[] = [];
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) out.push(...(this.cells.get(`${cx + i},${cy + j}`) ?? []));
    return out;
  }
}

export class LandField {
  readonly x0: number;
  readonly z0: number;
  readonly w: number;
  readonly d: number;
  readonly cell: number;
  readonly nx: number;
  readonly nz: number;
  /** Per cell: height, the coast being compared with (height), how unsure, unused. */
  readonly data: Float32Array;
  private start: Uint32Array;
  private who: Uint16Array;
  private weight: Float32Array;
  private cut: Float32Array;
  private amp: Float32Array;
  private amp2: Float32Array;

  /** World x is east and z is south, so a node's z is -y. `cells` bounds the work, however large the atlas. */
  constructor(
    readonly nodes: Node[],
    readonly ridges: Ridge[],
    cells = 90_000,
  ) {
    const xs = nodes.map((n) => n.x);
    const zs = nodes.map((n) => -n.y);
    const pad = REACH + 0.15;
    const min = (v: number[]) => v.reduce((a, b) => Math.min(a, b), v.length ? Infinity : 0);
    const max = (v: number[]) => v.reduce((a, b) => Math.max(a, b), v.length ? -Infinity : 0);
    this.x0 = min(xs) - pad;
    this.z0 = min(zs) - pad;
    const w = max(xs) + pad - this.x0;
    const d = max(zs) + pad - this.z0;
    this.cell = Math.max(0.018, Math.sqrt((w * d) / cells));
    this.nx = Math.ceil(w / this.cell) + 1;
    this.nz = Math.ceil(d / this.cell) + 1;
    this.w = (this.nx - 1) * this.cell;
    this.d = (this.nz - 1) * this.cell;
    const n = this.nx * this.nz;
    this.data = new Float32Array(n * 4);
    this.start = new Uint32Array(n + 1);
    this.cut = new Float32Array(n);
    const who: number[] = [];
    const weight: number[] = [];
    const flat = nodes.map((nd) => ({ x: nd.x, y: -nd.y }));
    const peaks = new Near(flat, REACH + 0.2);
    const mids = new Near(ridges.map((l) => ({ x: (flat[l.a]!.x + flat[l.b]!.x) / 2, y: (flat[l.a]!.y + flat[l.b]!.y) / 2 })), REACHABLE / 2 + 0.95);
    let k = 0;
    let bucket = '';
    let close: number[] = [];
    let spans: number[] = [];
    for (let j = 0; j < this.nz; j++) {
      for (let i = 0; i < this.nx; i++, k++) {
        this.start[k] = who.length;
        const X = this.x0 + i * this.cell;
        const Z = this.z0 + j * this.cell;
        const key = `${Math.floor(X / 0.25)},${Math.floor(Z / 0.25)}`;
        if (key !== bucket) {
          bucket = key;
          const bx = (Math.floor(X / 0.25) + 0.5) * 0.25;
          const bz = (Math.floor(Z / 0.25) + 0.5) * 0.25;
          close = peaks.around(bx, bz).filter((a) => Math.hypot(flat[a]!.x - bx, flat[a]!.y - bz) < REACH + 0.4);
          spans = mids.around(bx, bz);
        }
        if (!close.length) continue;
        let near = 9;
        let home = flat[close[0]!]!;
        const away = close.map((a) => {
          const f = flat[a]!;
          const dist = Math.hypot(X - f.x, Z - f.y);
          if (dist < near) [near, home] = [dist, f];
          return dist;
        });
        // A summit's height is its own and nobody else's, so other slopes give way close to it.
        const yields = (a: number, b: number) => {
          let f = 1;
          for (let q = 0; q < close.length; q++) if (close[q] !== a && close[q] !== b && away[q]! < 0.5) f *= smooth(away[q]! / 0.5);
          return f;
        };
        // Coastlines wander; summits stay put.
        const bend = 0.42 * Math.min(1, near / 0.42);
        const x = X + bend * (noise(X * 1.7 + 7, Z * 1.7 + 3) - 0.5) + bend * 0.5 * (noise(X * 4.6 + 17, Z * 4.6 + 9) - 0.5);
        const z = Z + bend * (noise(X * 1.7 + 31, Z * 1.7 + 57) - 0.5) + bend * 0.5 * (noise(X * 4.6 + 71, Z * 4.6 + 23) - 0.5);
        let top = 0;
        for (const a of close) {
          const s = profile(Math.hypot(x - flat[a]!.x, z - flat[a]!.y)) * yields(a, a);
          if (s < 0.012) continue;
          who.push(a);
          weight.push(s);
          top = Math.max(top, s);
        }
        for (const l of spans) {
          const { a, b, strength } = ridges[l]!;
          const A = flat[a]!;
          const bx = flat[b]!.x - A.x;
          const bz = flat[b]!.y - A.y;
          const t = Math.max(0, Math.min(1, ((x - A.x) * bx + (z - A.y) * bz) / (bx * bx + bz * bz)));
          const off = Math.hypot(x - A.x - t * bx, z - A.y - t * bz);
          const s = (0.6 + 0.16 * strength) * Math.exp(-((off / 0.36) ** 1.6)) * yields(a, b);
          if (s < 0.03) continue;
          who.push(nodes.length + l);
          weight.push(s);
          top = Math.max(top, s);
        }
        // Valleys run down from the nearest summit, the way water would, and none is cut into a summit.
        const angle = Math.atan2(Z - home.y, X - home.x) + 0.7 * (noise(X * 2.2, Z * 2.2) - 0.5);
        const seed = home.x * 3.1 + home.y * 7.7;
        const r = 0.6 * crests(Math.cos(angle) * 1.7 + seed, Math.sin(angle) * 1.7 + near * 1.1) + 0.4 * crests(X * 2.4 + 3.7, Z * 2.4 + 11.3);
        this.cut[k] = Math.min(1, 1.5 * (1 - r)) * Math.min(1, near / 0.16) * Math.min(1, top * 3);
      }
    }
    this.start[n] = who.length;
    this.who = Uint16Array.from(who);
    this.weight = Float32Array.from(weight);
    for (let o = 0; o < this.data.length; o += 4) this.data[o] = this.data[o + 1] = BED;
    this.amp = new Float32Array(nodes.length + ridges.length);
    this.amp2 = new Float32Array(this.amp.length);
  }

  /** recall and other: 0..1 per node, null where there is nothing. unsure: 0..1 per node. */
  shape(recall: (number | null)[], other: (number | null)[], unsure: number[]) {
    const { data, start, who, weight, cut, amp, amp2, ridges } = this;
    const N = this.nodes.length;
    const up = (r: number | null | undefined) => (r == null ? 0 : Math.max(0, elevation(r) - BED));
    let moved = false; // the coast being compared with rarely changes, so it is worked out only when it does
    for (let a = 0; a < N; a++) {
      amp[a] = up(recall[a]);
      const b = Math.fround(up(other[a]));
      if (b !== amp2[a]) moved = true;
      amp2[a] = b;
    }
    ridges.forEach((l, i) => {
      amp[N + i] = Math.min(amp[l.a]!, amp[l.b]!);
      amp2[N + i] = Math.min(amp2[l.a]!, amp2[l.b]!);
    });
    for (let k = 0, o = 0; k < cut.length; k++, o += 4) {
      if (start[k] === start[k + 1]) continue; // open sea, set once when the field was made
      let s = 0;
      let g = 0;
      let m = 0;
      let sum = 0;
      for (let q = start[k]!, end = start[k + 1]!; q < end; q++) {
        const a = who[q]!;
        const w = weight[q]!;
        // Weights add up to the eighth power, held to the highest of them: land joins without a seam and never piles up.
        let v = w * amp[a]!;
        v *= v;
        v *= v;
        s += v * v;
        if (moved) {
          v = w * amp2[a]!;
          v *= v;
          v *= v;
          g += v * v;
        }
        if (a < N) {
          m += w * w * unsure[a]!;
          sum += w * w;
        }
      }
      const c = 1 - cut[k]! * 0.34;
      data[o] = BED + Math.sqrt(Math.sqrt(Math.sqrt(s))) * c;
      if (moved) data[o + 1] = BED + Math.sqrt(Math.sqrt(Math.sqrt(g))) * c;
      data[o + 2] = sum > 0 ? m / sum : 0;
    }
  }

  /** Height at a world position, bilinear. */
  heightAt(x: number, z: number): number {
    const u = Math.max(0, Math.min(this.nx - 1.001, (x - this.x0) / this.cell));
    const v = Math.max(0, Math.min(this.nz - 1.001, (z - this.z0) / this.cell));
    const i = Math.floor(u);
    const j = Math.floor(v);
    const a = u - i;
    const b = v - j;
    const h = (p: number, q: number) => this.data[(q * this.nx + p) * 4]!;
    return (h(i, j) * (1 - a) + h(i + 1, j) * a) * (1 - b) + (h(i, j + 1) * (1 - a) + h(i + 1, j + 1) * a) * b;
  }
}

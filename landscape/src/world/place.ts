// Where things stand. A place is chosen once and then kept, because a map that rearranges itself never becomes
// familiar. Things in one region share an island; regions keep open water between them.
import type { Thing } from './types.js';

export interface Spot {
  x: number;
  y: number;
}
type Placed = Spot & { region: string };

/** Closest two summits may stand. Below this their slopes would hide each other's height. */
export const APART = 0.66;
/** Summits of one region within this distance are joined by a ridge. */
export const REACHABLE = 1.12;
const CHANNEL = 1.4; // open water to another region
const LANDFALL = 2.1; // room a new island asks for, so that it can grow

const TURN = 2.399963;
const jitter = (n: number, seed: number) => {
  let h = Math.imul(n + 1, 374761393) ^ Math.imul(seed + 1, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const near = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);
/** Whether anything stands closer than `d`. Written out because placing a long list asks it millions of times. */
function crowded(all: Spot[], x: number, y: number, d: number): boolean {
  for (let i = all.length - 1; i >= 0; i--) {
    const p = all[i]!;
    const dx = p.x - x;
    const dy = p.y - y;
    if (dx * dx + dy * dy < d * d) return true;
  }
  return false;
}

export function findPlace(taken: Placed[], region: string): Spot {
  const own = taken.filter((p) => p.region === region);
  const others = taken.filter((p) => p.region !== region);
  if (own.length) {
    const c = { x: own.reduce((s, p) => s + p.x, 0) / own.length, y: own.reduce((s, p) => s + p.y, 0) / own.length };
    let best: Spot | null = null;
    let score = Infinity;
    for (let k = 1; k < 900; k++) {
      const r = 0.13 * Math.sqrt(k);
      const spot = { x: c.x + r * Math.cos(k * TURN), y: c.y + r * Math.sin(k * TURN) };
      if (r - 0.4 > score) break;
      if (crowded(own, spot.x, spot.y, APART) || !crowded(own, spot.x, spot.y, REACHABLE - 0.06) || crowded(others, spot.x, spot.y, CHANNEL)) continue;
      const s = r + 0.4 * jitter(k, own.length * 31 + taken.length); // a little disorder, so islands are not discs
      if (s < score) [score, best] = [s, spot];
    }
    if (best) return best;
  }
  if (!taken.length) return { x: 0, y: 0 };
  const c = { x: taken.reduce((s, p) => s + p.x, 0) / taken.length, y: taken.reduce((s, p) => s + p.y, 0) / taken.length };
  for (let k = 1; ; k++) {
    const r = 0.2 * Math.sqrt(k);
    const spot = { x: c.x + r * Math.cos(k * TURN + 0.6), y: c.y + r * Math.sin(k * TURN + 0.6) };
    if (!crowded(taken, spot.x, spot.y, LANDFALL)) return spot;
  }
}

/** Ridges: every summit is joined to its nearest older neighbour in the region, if one is close enough. */
export function ridges(things: Pick<Thing, 'x' | 'y' | 'region'>[]): { a: number; b: number; strength: number }[] {
  const out: { a: number; b: number; strength: number }[] = [];
  const byRegion = new Map<string, number[]>();
  things.forEach((t, i) => {
    const older = byRegion.get(t.region) ?? [];
    let best = -1;
    let gap = REACHABLE;
    for (const j of older) {
      const d = near(t, things[j]!);
      if (d <= gap) [gap, best] = [d, j];
    }
    if (best >= 0) out.push({ a: best, b: i, strength: Math.max(0, Math.min(1, (REACHABLE - gap) / (REACHABLE - APART))) });
    byRegion.set(t.region, [...older, i]);
  });
  return out;
}

import { describe, expect, it } from 'vitest';
import { elevation, LandField } from '../src/land/field.js';
import { strain } from '../src/land/view.js';
import { APART, findPlace, ridges } from '../src/world/place.js';
import { exampleWorld } from '../src/world/example.js';
import { LIMITS } from '../src/world/types.js';

type P = { x: number; y: number; region: string };
const grow = (regions: string[]): P[] => regions.reduce<P[]>((all, region) => [...all, { region, ...findPlace(all, region) }], []);
const gap = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
const pairs = (ps: P[]) => ps.flatMap((a, i) => ps.slice(i + 1).map((b) => [a, b] as const));

describe('where things stand', () => {
  const mixed = grow(Array.from({ length: 120 }, (_, i) => `r${(i * 7) % 9}`));
  it('never puts two summits on top of each other, and keeps water between regions', () => {
    for (const [a, b] of pairs(mixed)) expect(gap(a, b)).toBeGreaterThanOrEqual(a.region === b.region ? APART - 1e-9 : 1.39);
  });
  it('is the same map every time, and nobody moves when something is added', () => {
    const again = grow(Array.from({ length: 121 }, (_, i) => `r${(i * 7) % 9}`));
    expect(again.slice(0, 120)).toEqual(mixed);
  });
  it('keeps a region together', () => {
    const one = grow(Array.from({ length: 30 }, () => 'same'));
    expect(ridges(one)).toHaveLength(29);
  });
  it('keeps a long list on one island, whole and in reach', () => {
    const one = grow(Array.from({ length: 300 }, () => 'same'));
    expect(ridges(one)).toHaveLength(299);
    expect(Math.max(...one.map((p) => gap(p, one[0]!)))).toBeLessThan(10);
  });
  it('a full atlas of long lists stays a few whole islands', () => {
    const many = grow(Array.from({ length: LIMITS.things }, (_, i) => `r${Math.floor(i / 100)}`));
    expect(ridges(many)).toHaveLength(LIMITS.things - LIMITS.things / 100);
  });
  it('places a very big atlas quickly', () => {
    const t0 = performance.now();
    const big = grow(Array.from({ length: 400 }, (_, i) => `r${i % 20}`));
    expect(new Set(big.map((p) => `${p.x},${p.y}`)).size).toBe(400);
    expect(performance.now() - t0).toBeLessThan(2500);
  });
});

describe('the shape of the land', () => {
  const things = exampleWorld(Date.UTC(2027, 0, 10)).things;
  const f = new LandField(things, ridges(things), 200_000);
  const recall = things.map((_, i) => 0.05 + 0.9 * ((i * 0.37) % 1));
  const none = things.map(() => null);
  const zero = things.map(() => 0);
  it('a summit stands as high as its estimate, whatever its neighbours do', () => {
    f.shape(recall, none, zero);
    things.forEach((t, i) => expect(Math.abs(f.heightAt(t.x, -t.y) - elevation(recall[i]!))).toBeLessThan(0.025)); // two points of recall
  });
  it('no ground stands higher than the best remembered', () => {
    f.shape(recall, none, zero);
    let top = -9;
    for (let i = 0; i < f.data.length; i += 4) top = Math.max(top, f.data[i]!);
    expect(top).toBeLessThanOrEqual(elevation(Math.max(...recall)) + 1e-6);
  });
  it('forgetting only lowers land', () => {
    f.shape(recall, none, zero);
    const before = f.data.slice();
    f.shape(recall.map((r) => r * 0.7), none, zero);
    for (let i = 0; i < before.length; i += 4) expect(f.data[i]!).toBeLessThanOrEqual(before[i]! + 1e-6);
  });
  it('the coast being compared with follows its own figures, also when only it changes', () => {
    const at = (t: { x: number; y: number }) => f.data[(Math.round((-t.y - f.z0) / f.cell) * f.nx + Math.round((t.x - f.x0) / f.cell)) * 4 + 1]!;
    for (const k of [1, 0.6, 0.6, 0.9]) {
      f.shape(recall, recall.map((r) => r * k), zero);
      things.forEach((t, i) => expect(Math.abs(at(t) - elevation(recall[i]! * k))).toBeLessThan(0.06));
    }
    f.shape(recall, none, zero);
    expect(at(things[0]!)).toBeLessThan(-0.5);
  });
  it('is flat sea bed at its edge, so it joins the open sea', () => {
    f.shape(recall, none, zero);
    const bed = f.heightAt(f.x0, f.z0);
    for (let i = 0; i < f.nx; i++) for (const j of [0, f.nz - 1]) expect(f.data[(j * f.nx + i) * 4]).toBeCloseTo(bed, 6);
    for (let j = 0; j < f.nz; j++) for (const i of [0, f.nx - 1]) expect(f.data[(j * f.nx + i) * 4]).toBeCloseTo(bed, 6);
  });
  it('an empty atlas is open sea, and a big one stays within its budget', () => {
    const empty = new LandField([], [], 5000);
    empty.shape([], [], []);
    expect(empty.heightAt(0, 0)).toBeLessThan(0);
    const many = grow(Array.from({ length: 300 }, (_, i) => `r${i % 15}`));
    const big = new LandField(many, ridges(many), 60_000);
    expect(big.nx * big.nz).toBeLessThan(63_000);
  });
});

describe('drawing on a slow device', () => {
  const frames = (gap: number) => {
    let slow = 0;
    for (let i = 1; i < 200; i++) if ((slow = strain(slow, gap)) > 12) return i;
    return Infinity;
  };
  it('lowers the resolution quickly when frames are very late, never at full speed, and not for one pause', () => {
    expect(frames(120)).toBeLessThanOrEqual(3);
    expect(frames(33)).toBeLessThanOrEqual(13);
    expect(frames(16.7)).toBe(Infinity);
    expect(strain(0, 5000)).toBe(0);
  });
});

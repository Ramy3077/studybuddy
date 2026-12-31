import { describe, expect, it } from 'vitest';
import { fitMemory, recallAt, recallIfRevised, type Review } from '../src/model/memory.js';
import { DAY, figure, FIRM, planRound, readTrack, recallNow, recallTrack, REST, reviewsOf, ROUND, SEA, words } from '../src/model/track.js';
import { exampleWorld } from '../src/world/example.js';
import type { Thing, Visit } from '../src/world/types.js';
import golden from './model.golden.json';

const NOW = Date.UTC(2027, 0, 10, 12);
let n = 0;
/** A thing written down `age` days ago, visited [days ago, recalled]. */
const thing = (age: number, ...visits: [number, 0 | 1][]): Thing => ({ id: `t${n++}`, name: 'x', detail: '', region: 'r', x: 0, y: 0, created: NOW - age * DAY, visits: visits.map(([d, ok]): Visit => [NOW - d * DAY, ok]) });

describe('the memory model is the original, unchanged', () => {
  it.each(golden.cases.map((c, i) => [i, c] as const))('history %i gives the figures the original gave', (_, c) => {
    const reviews: Review[] = c.history.map(([d, ok, guess]) => ({ at: golden.now - d! * DAY, correct: ok === 1, guess: guess! }));
    const m = fitMemory(reviews, golden.now);
    expect(m.expectedCorrect).toBeCloseTo(c.expectedCorrect, 12);
    for (const [d, mean, low, high] of c.recall) {
      const e = recallAt(m, golden.now + d! * DAY);
      expect([e.mean, e.low, e.high].map((v) => v.toFixed(12))).toEqual([mean, low, high].map((v) => v!.toFixed(12)));
    }
    for (const [d, p] of c.revised) expect(recallIfRevised(m, golden.now, golden.now + d! * DAY)).toBeCloseTo(p!, 12);
  });
});

describe('writing something down', () => {
  it('starts the clock but is not taken as proof of remembering', () => {
    const untold = fitMemory([], NOW);
    const written = fitMemory(reviewsOf(thing(0)), NOW);
    expect(written.last).toBe(NOW);
    written.particles.forEach((p, i) => {
      expect(p.w).toBeCloseTo(untold.particles[i]!.w, 12);
      expect(p.s).toBe(untold.particles[i]!.s);
    });
  });
  it('stands above the firm line at first, with a wide range, and wants a visit within a few days', () => {
    const e = recallNow(thing(0), NOW);
    expect(e.mean).toBeGreaterThan(FIRM);
    expect(e.high - e.low).toBeGreaterThan(0.5);
    const plan = planRound([thing(0)], NOW);
    expect(plan.now).toEqual([]);
    expect(plan.next!.days).toBeGreaterThanOrEqual(1);
    expect(plan.next!.days).toBeLessThanOrEqual(5);
  });
  it('recalling it a day later says more than recalling it a minute later', () => {
    const at = NOW + 14 * DAY;
    const minute = recallAt(fitMemory(reviewsOf(thing(1, [1 - 1 / 1440, 1])), NOW), at).mean;
    const day = recallAt(fitMemory(reviewsOf(thing(2, [1, 1])), NOW), at).mean;
    expect(day).toBeGreaterThan(minute + 0.02);
  });
  it('a visit dated before it was written down (a clock set back) cannot break the order', () => {
    const t = { ...thing(1), visits: [[NOW - 5 * DAY, 1]] as Visit[] };
    expect(reviewsOf(t).every((r) => r.at >= t.created)).toBe(true);
  });
});

describe('recall through time', () => {
  const t = thing(40, [38, 1], [30, 0], [20, 1], [6, 1]);
  const track = recallTrack(reviewsOf(t), NOW, NOW + 90 * DAY);
  it('is exact today and at the end, and close to the model in between', () => {
    const m = fitMemory(reviewsOf(t), NOW);
    expect(readTrack(track, NOW)!.mean).toBeCloseTo(recallAt(m, NOW).mean, 9);
    expect(readTrack(track, NOW + 90 * DAY)!.mean).toBeCloseTo(recallAt(m, NOW + 90 * DAY).mean, 9);
    for (let d = 0; d <= 90; d += 1.7) expect(Math.abs(readTrack(track, NOW + d * DAY)!.mean - recallAt(m, NOW + d * DAY).mean)).toBeLessThan(0.02);
  });
  it('shows the past as it was judged then: later visits do not rewrite it', () => {
    const then = NOW - 25 * DAY;
    const known = fitMemory(reviewsOf({ ...t, visits: t.visits.filter(([at]) => at <= then) }), then);
    expect(Math.abs(readTrack(track, then)!.mean - recallAt(known, then).mean)).toBeLessThan(0.02);
  });
  it('has nothing to say before it was written down', () => expect(readTrack(track, NOW - 41 * DAY)).toBeNull());
  it('only falls if nothing is done', () => {
    let last = 1;
    for (let d = 0; d <= 90; d++) {
      const p = readTrack(track, NOW + d * DAY)!.mean;
      expect(p).toBeLessThanOrEqual(last);
      last = p;
    }
  });
});

describe('what to visit', () => {
  const things = exampleWorld(NOW).things;
  it('picks only what is below the firm line and rested, at most a round of it, most helpful first', () => {
    const plan = planRound(things, NOW);
    expect(plan.now.length).toBeLessThanOrEqual(ROUND);
    const gain = (t: Thing) => {
      const m = fitMemory(reviewsOf(t), NOW);
      return recallIfRevised(m, NOW, NOW + 14 * DAY) - recallAt(m, NOW + 14 * DAY).mean;
    };
    plan.now.forEach((t, i) => {
      expect(recallNow(t, NOW).mean).toBeLessThan(FIRM);
      if (i) expect(gain(t)).toBeLessThanOrEqual(gain(plan.now[i - 1]!) + 1e-9);
    });
    const due = things.filter((t) => recallNow(t, NOW).mean < FIRM).length;
    expect(plan.now.length + plan.more).toBe(due);
  });
  it('leaves alone what was seen in the last twelve hours, so a round can be finished', () => {
    const missed = thing(30, [20, 0], [REST / DAY / 2, 0]);
    expect(planRound([missed], NOW).now).toEqual([]);
    expect(planRound([missed], NOW + DAY * 6).now).toEqual([missed]);
  });
  it('a finished round leaves nothing due', () => {
    let world = things;
    for (let i = 0; i < 5; i++) {
      const ids = new Set(planRound(world, NOW).now.map((t) => t.id));
      world = world.map((t) => (ids.has(t.id) ? { ...t, visits: [...t.visits, [NOW, 1] as Visit] } : t));
    }
    expect(planRound(world, NOW).now).toEqual([]);
  });
  it('copes with an empty atlas', () => expect(planRound([], NOW)).toEqual({ now: [], more: 0, next: null }));
});

describe('how a figure is said', () => {
  it('turns to 40 at the sea and to 70 at the firm line, and never claims certainty', () => {
    expect([figure(SEA - 0.001), figure(SEA + 0.001), figure(FIRM - 0.001), figure(FIRM + 0.001)]).toEqual(['35', '40', '65', '70']);
    expect([figure(0), figure(1), words(0), words(1), words(0.5)]).toEqual(['<10', '>90', 'under 10%', 'over 90%', 'about 50%']);
  });
});

describe('the example', () => {
  it('has something high, something wearing down and something under water', () => {
    const e = exampleWorld(NOW).things.map((t) => recallNow(t, NOW).mean);
    expect(e.filter((p) => p >= FIRM).length).toBeGreaterThan(4);
    expect(e.filter((p) => p < FIRM && p >= SEA).length).toBeGreaterThan(2);
    expect(e.filter((p) => p < SEA).length).toBeGreaterThan(1);
  });
  it('loses about half of what is above water in three months, which is the point of showing it', () => {
    const at = (d: number) => exampleWorld(NOW).things.filter((t) => recallAt(fitMemory(reviewsOf(t), NOW), NOW + d * DAY).mean >= SEA).length;
    expect(at(90)).toBeLessThanOrEqual(at(0) * 0.6);
  });
});

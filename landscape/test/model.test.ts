import { describe, expect, it } from 'vitest';
import { fitMemory, recallAt, recallIfRevised, type Review } from '../src/model/memory.js';
import { DAY, figure, FIRM, invitation, planRound, readTrack, recallNow, recallTrack, REST, reviewsOf, ROUND, SEA, SUNK, words } from '../src/model/track.js';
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
  const at = (t: Thing, now = NOW) => recallNow(t, now).mean;
  const gain = (t: Thing) => {
    const m = fitMemory(reviewsOf(t), NOW);
    return recallIfRevised(m, NOW, NOW + 14 * DAY) - recallAt(m, NOW + 14 * DAY).mean;
  };
  it('takes you to what is under water first, then to what is wearing down and gains most by a visit', () => {
    const plan = planRound(things, NOW);
    const under = things.filter((t) => at(t) < SEA);
    expect(under.length).toBeGreaterThan(1);
    expect(plan.now.slice(0, plan.under).every((t) => at(t) < SEA)).toBe(true);
    const low = plan.now.slice(plan.under, plan.under + plan.low);
    expect(low.length).toBeGreaterThan(1);
    expect(low.every((t) => at(t) >= SEA && at(t) < FIRM)).toBe(true);
    const byGain = low.map(gain);
    expect(byGain).toEqual([...byGain].sort((a, b) => b - a));
    expect(plan.now.length).toBeLessThanOrEqual(ROUND);
    expect(plan.under + plan.low + plan.more).toBe(things.filter((t) => at(t) < FIRM).length);
  });
  it('mixes the two when there is plenty of both, and fills up from either when there is not', () => {
    const sunk = Array.from({ length: 9 }, (_, i) => thing(60 + i));
    const low = Array.from({ length: 9 }, (_, i) => thing(4 + i / 10));
    const kinds = (ts: Thing[]) => (({ under, low, early, more }) => ({ under, low, early, more }))(planRound(ts, NOW));
    expect(kinds([...low, ...sunk])).toEqual({ under: SUNK, low: ROUND - SUNK, early: 0, more: 12 });
    expect(kinds(sunk)).toEqual({ under: ROUND, low: 0, early: 0, more: 3 });
    expect(kinds([...low, ...sunk.slice(0, 1)])).toEqual({ under: 1, low: ROUND - 1, early: 0, more: 4 });
  });
  it('does not spend the round on what was only just missed when a visit does more good elsewhere', () => {
    const missed = Array.from({ length: 6 }, () => thing(12, [9, 0], [1, 0]));
    const steady = Array.from({ length: 6 }, () => thing(12, [9, 1]));
    expect(at(missed[0]!)).toBeGreaterThan(SEA);
    expect(at(missed[0]!)).toBeLessThan(at(steady[0]!));
    expect(at(steady[0]!)).toBeLessThan(FIRM);
    expect(planRound([...missed, ...steady], NOW).now).toEqual(steady);
  });
  it('gives every sunk thing its turn, however hopeless', () => {
    let world = Array.from({ length: 15 }, (_, i) => thing(80 + i / 10, [40, 0], [20, 0]));
    const met = new Set<string>();
    for (let d = 0; d < 4; d++) {
      const now = NOW + d * DAY;
      const ids = new Set(planRound(world, now).now.map((t) => t.id));
      ids.forEach((id) => met.add(id));
      world = world.map((t) => (ids.has(t.id) ? { ...t, visits: [...t.visits, [now, 0] as Visit] } : t));
    }
    expect(met.size).toBe(15);
  });
  it('spreads the first visits to a long list over days instead of letting all of it fall due at once', () => {
    let world = Array.from({ length: 20 }, () => thing(0));
    expect(planRound(world, NOW).now).toEqual([]);
    const plan = planRound(world, NOW + DAY);
    expect([plan.under, plan.low, plan.early]).toEqual([0, 0, ROUND]);
    expect(plan.now).toEqual(world.slice(0, ROUND)); // in the order they were written down
    expect(planRound(world.slice(0, 5), NOW + DAY).now).toEqual([]); // a few can wait until they need it
    world = world.map((t, i) => (i < ROUND ? { ...t, visits: [[NOW + DAY, 1]] as Visit[] } : t));
    expect(planRound(world, NOW + DAY)).toMatchObject({ done: true, now: [] }); // and that was the day's round
  });
  it('a day asks for one round: after part of it only the rest, after all of it nothing pressing', () => {
    const world = Array.from({ length: 20 }, () => thing(30));
    const after = (n: number) => planRound(world.map((t, i) => (i < n ? { ...t, visits: [[NOW, 1]] as Visit[] } : t)), NOW + 60_000);
    expect([after(0).now.length, after(0).done]).toEqual([ROUND, false]);
    expect([after(4).now.length, after(4).done]).toEqual([ROUND - 4, false]);
    expect([after(6).now.length, after(6).done]).toEqual([ROUND, true]); // more is there for whoever wants it
  });
  it('two weeks with 20 things and four days away: what has sunk is always offered, and little sinks', () => {
    let world = Array.from({ length: 20 }, () => thing(0));
    let missed = 0;
    let sunkAfter = 0;
    for (let d = 1; d <= 14; d++) {
      const now = NOW + d * DAY;
      const plan = planRound(world, now);
      if (d < 6 || d > 9) {
        expect(plan.under).toBeGreaterThanOrEqual(Math.min(SUNK, world.filter((t) => at(t, now) < SEA).length));
        plan.now.forEach((t) => {
          const i = world.findIndex((q) => q.id === t.id);
          const hard = i % 3 === 1 && now - Math.max(t.created, ...t.visits.map((v) => v[0])) >= 2 * DAY; // six of them never stick
          if (hard) missed++;
          world[i] = { ...t, visits: [...t.visits, [now, hard ? 0 : 1]] };
        });
      }
      if (d >= 10) sunkAfter += world.filter((t) => at(t, now) < SEA).length;
    }
    expect(missed).toBeGreaterThan(6);
    expect(sunkAfter).toBeLessThanOrEqual(2); // evenings with something under water, added up; the order before this one left about ten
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
  it('copes with an empty atlas', () => expect(planRound([], NOW)).toEqual({ now: [], under: 0, low: 0, early: 0, more: 0, done: false, next: null }));
});

describe('how a figure is said', () => {
  it('the button names exactly what it will do', () => {
    const say = (under: number, low: number, early: number) => invitation({ under, low, early });
    expect([say(6, 0, 0), say(4, 2, 0), say(1, 0, 0), say(0, 1, 5), say(0, 0, 6), say(1, 2, 3), say(2, 0, 4)]).toEqual([
      'Visit 6 under water',
      'Visit 4 under water and 2 wearing down',
      'Visit one under water',
      'Visit one wearing down and 5 about to',
      'Visit 6 about to wear down',
      'Visit one under water, 2 wearing down and 3 about to',
      'Visit 2 under water and 4 about to wear down',
    ]);
  });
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

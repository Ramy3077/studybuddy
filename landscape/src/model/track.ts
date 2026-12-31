// Asks the memory model the same question at many dates. Nothing here changes the model.
import type { Thing, Visit } from '../world/types.js';
import { fitMemory, recallAt, recallIfRevised, type Memory, type Review } from './memory.js';

export const DAY = 86_400_000;
/** The forecast looks this far ahead. */
export const AHEAD_DAYS = 90;
/** About 40%: where the figure on screen turns to 40, and where the sea stands. */
export const SEA = 0.375;
/** Where the figure on screen turns to 70. Below this line a thing is worth a visit. */
export const FIRM = 0.675;
/** Something looked at in the last twelve hours rests: another go would prove little. */
export const REST = DAY / 2;
/** About two minutes' worth. */
export const ROUND = 6;
/** Places in a round kept for what is under water, if there is that much. The rest go to what is still above it. */
export const SUNK = 4;
/** How many days ahead a round looks for more than those days can hold. */
const LOOK_AHEAD = 3;
/** A visit to what is wearing down is judged by what it does to recall two weeks from now. */
const HORIZON = 14 * DAY;
/** A very long history is thinned to this many snapshots. */
const MAX_SNAPSHOTS = 40;

/** [time in ms, mean, low, high] */
export type Point = [number, number, number, number];
export interface Reading {
  mean: number;
  low: number;
  high: number;
}

/**
 * Writing something down is studying it, not proof of remembering it. The model is told so with an answer that
 * could not have been wrong (guess 1): that starts the clock and leaves every belief about the memory as it was.
 */
export const reviewsOf = (t: Pick<Thing, 'created' | 'visits'>, now = Infinity): Review[] => {
  const created = Math.min(t.created, now);
  return [
    { at: created, correct: true, guess: 1 },
    ...happened(t.visits, now).sort((a, b) => a[0] - b[0]).map(([at, ok]: Visit) => ({ at: Math.max(at, created), correct: ok === 1, guess: 0 })),
  ];
};
/** Visits up to now. Later ones mean a clock was wrong, here or on another device: they are kept, and wait. */
const happened = (visits: Visit[], now: number) => visits.filter(([at]) => at <= now + 60_000);

const point = (m: Memory, t: number): Point => {
  const e = recallAt(m, t);
  return [t, e.mean, e.low, e.high];
};

/** Sample times after `from`, ending exactly at `end`. Denser early, where the curve bends. */
function ahead(from: number, end: number): number[] {
  const n = Math.min(16, Math.max(2, Math.ceil((end - from) / DAY)));
  return Array.from({ length: n }, (_, i) => from + (end - from) * ((i + 1) / n) ** 1.6);
}

/**
 * Estimated recall from the day it was written down to `end`. Up to `now` each stretch uses only the visits made
 * by then, so it is what the model would have said that day. Two points at one time mark a visit.
 */
export function recallTrack(rs: Review[], now: number, end: number): Point[] {
  if (!rs.length) return [];
  const step = Math.max(1, rs.length / MAX_SNAPSHOTS);
  const cuts = new Set<number>([rs.length]);
  for (let k = 1; k <= rs.length; k += step) cuts.add(Math.round(k));
  const at = [...cuts].sort((a, b) => a - b);
  const states: Memory[] = [];
  fitMemory(rs, now, (m) => states.push(m));
  const out: Point[] = [];
  at.forEach((k, i) => {
    const m = states[k - 1]!;
    const from = rs[k - 1]!.at;
    const last = i === at.length - 1;
    const to = last ? Math.max(from, now) : rs[at[i + 1]! - 1]!.at;
    const days = (to - from) / DAY;
    const [n, bend] = days < 0.5 ? [1, 1] : days < 3 ? [3, 2] : [8, 3];
    for (let s = 0; s <= n; s++) out.push(point(m, from + (to - from) * (s / n) ** bend));
    if (last && end > to) for (const t of ahead(to, end)) out.push(point(m, t));
  });
  return out;
}

/** The track read at one time, or null before the thing was written down. */
export function readTrack(track: Point[], t: number): Reading | null {
  if (!track.length || t < track[0]![0]) return null;
  let lo = 0;
  let hi = track.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (track[mid]![0] <= t) lo = mid;
    else hi = mid - 1;
  }
  const a = track[lo]!;
  const b = track[Math.min(lo + 1, track.length - 1)]!;
  const k = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 0;
  return { mean: a[1] + (b[1] - a[1]) * k, low: a[2] + (b[2] - a[2]) * k, high: a[3] + (b[3] - a[3]) * k };
}

export const recallNow = (t: Thing, at: number): Reading => recallAt(fitMemory(reviewsOf(t, at), at), at);
export const lastSeen = (t: Thing, now = Infinity) => happened(t.visits, now).reduce((a, [at]) => Math.max(a, at), Math.min(t.created, now));

export interface Round {
  /** What to visit, in order: under water, then wearing down, then what is about to. Never more than ROUND. */
  now: Thing[];
  /** How many of `now` are of each kind. They follow each other in this order. */
  under: number;
  low: number;
  early: number;
  /** Under water or wearing down too, and left for another day. */
  more: number;
  /** A whole round has been visited in the last twelve hours. Anything in `now` is beyond what a day asks. */
  done: boolean;
  /** With nothing to visit: the next thing that will want it, and in how many days. */
  next: { thing: Thing; days: number } | null;
}

/**
 * Which things to visit today. Most of a round goes to what is under water, because that is what a person sees they
 * have lost, and the rest to what is wearing down and gains most by it. If the next days will ask for more than they can hold,
 * as they do after a long list was written down at once, some of it is visited early.
 */
export function planRound(things: Thing[], now: number): Round {
  const all = things.map((t) => {
    const m = fitMemory(reviewsOf(t, now), now);
    const seen = lastSeen(t, now);
    return { t, m, seen, p: recallAt(m, now).mean, rested: now - seen >= REST };
  });
  type Item = (typeof all)[number];
  const lowest = (a: Item, b: Item) => a.p - b.p || a.t.created - b.t.created;
  const due = all.filter((x) => x.rested && x.p < FIRM);
  // Longest unseen first, so that each of them gets its turn however many there are.
  const under = due.filter((x) => x.p < SEA).sort((a, b) => a.seen - b.seen || lowest(a, b));
  // Where a visit does most good, which is seldom the lowest: what was missed yesterday is low, and likely to be missed again.
  const gain = (x: Item) => recallIfRevised(x.m, now, now + HORIZON) - recallAt(x.m, now + HORIZON).mean;
  const low = due.filter((x) => x.p >= SEA).map((x) => ({ x, by: gain(x) })).sort((a, b) => b.by - a.by || lowest(a.x, b.x)).map(({ x }) => x);

  const visited = all.filter((x) => x.t.visits.length && !x.rested).length;
  const done = visited >= ROUND;
  const room = done ? ROUND : ROUND - visited;
  const nUnder = Math.min(under.length, Math.max(Math.ceil((room * SUNK) / ROUND), room - low.length));
  const nLow = Math.min(low.length, room - nUnder);

  // Room to spare means everything due is in the round already. What the coming days cannot hold is brought into it.
  let early: Item[] = [];
  const spare = done ? 0 : room - nUnder - nLow;
  if (spare && all.length > ROUND) {
    const dry = all.filter((x) => !due.includes(x));
    const falls = (x: Item, d: number) => recallAt(x.m, now + d * DAY).mean < FIRM;
    let excess = 0;
    for (let d = 1; d <= LOOK_AHEAD; d++) excess = Math.max(excess, dry.filter((x) => falls(x, d)).length - ROUND * d);
    if (excess) early = dry.filter((x) => x.rested && falls(x, LOOK_AHEAD)).sort(lowest).slice(0, Math.min(spare, excess));
  }

  let next: Round['next'] = null;
  if (!due.length) {
    for (const { m, t, seen } of all) {
      const cap = next ? next.days : 365;
      for (let d = 1; d < cap; d++) {
        const at = now + d * DAY;
        if (at - seen >= REST && recallAt(m, at).mean < FIRM) {
          next = { thing: t, days: d };
          break;
        }
      }
    }
  }
  const picked = [...under.slice(0, nUnder), ...low.slice(0, nLow), ...early];
  return { now: picked.map((x) => x.t), under: nUnder, low: nLow, early: early.length, more: due.length - nUnder - nLow, done, next };
}

/** What the button says: how many of what, and nothing it will not do. */
export function invitation(r: Pick<Round, 'under' | 'low' | 'early'>): string {
  const kinds: [number, string][] = [[r.under, 'under water'], [r.low, 'wearing down'], [r.early, r.low ? 'about to' : 'about to wear down']];
  const said = kinds.filter(([n]) => n).map(([n, what]) => `${n === 1 ? 'one' : n} ${what}`);
  return `Visit ${said.length < 2 ? said.join('') : `${said.slice(0, -1).join(', ')} and ${said.at(-1)}`}`;
}

/** The figure as it is said everywhere: to the nearest 5, and never claiming certainty at either end. */
export function figure(p: number): string {
  const n = Math.round(p * 20) * 5;
  return n <= 5 ? '<10' : n >= 95 ? '>90' : String(n);
}
export function words(p: number): string {
  const n = Math.round(p * 20) * 5;
  return n <= 5 ? 'under 10%' : n >= 95 ? 'over 90%' : `about ${n}%`;
}

// The memory model, copied from StudyBuddy's src/quiz/memory.ts so that this folder stands alone.
// Everything below the first line of code is the original, unchanged; test/model.test.ts holds it to
// figures the original produced. Its reasoning and limits are in docs/model.md. Where it says "student"
// or "concept", read "you" and "a thing you are keeping".
//
// Recall fades exponentially: p(recall after t days) = C * 2^(-t / S), where S is
// the half-life in days and C is how much of the concept the student has ever
// got hold of (one right answer does not prove the whole topic). S grows after a correct answer (more when the answer
// was nearly forgotten) and halves after a wrong one. We do not know a
// student's C, starting half-life or how fast it grows, so instead of guessing
// one value we keep a grid of plausible ones, weight each by how well it explains
// the answers so far, and report the spread. Few answers means a wide spread.

const DAY_MS = 86_400_000;

/** Median starting half-life, the same 14 days the confidence score has always used. */
const PRIOR_HALF_LIFE = 14;
/** Spread of the prior in log space: 80% of its mass is between about 4 and 50 days. */
const PRIOR_SIGMA = 1.0;
/** How strongly a well-spaced correct answer extends the half-life. [value, prior weight] */
const GROWTH: [number, number][] = [[1, 0.2], [3, 0.35], [6, 0.3], [10, 0.15]];
/** C, the ceiling on recall straight after studying. [value, prior weight] */
const CEILING: [number, number][] = [[0.4, 0.15], [0.6, 0.25], [0.8, 0.35], [0.97, 0.25]];
/** We never see when a topic was studied before its first question; assume two weeks earlier. */
const UNSEEN_GAP_DAYS = 14;
const LAPSE = 0.5;
/** Answers closer together than this are one sitting: several misses in it are one lapse, not many. */
const SITTING_DAYS = 0.5;
const MIN_S = 0.5;
const MAX_S = 365;

export interface Review {
  at: number; // ms
  correct: boolean;
  /** Chance of being right without remembering: 0.25 for four options, 0 for free text. */
  guess: number;
}

export interface Estimate {
  mean: number;
  /** 80% interval: the model puts a 10% chance on each side. */
  low: number;
  high: number;
}

interface Particle {
  w: number;
  s: number; // half-life after the last review
  g: number;
  c: number;
}

export interface Memory {
  particles: Particle[];
  /** When it was last studied; with no answers, assumed to be two weeks before the fit. */
  last: number;
  n: number;
  /** Sum of the probabilities given to a correct answer before each answer was seen. */
  expectedCorrect: number;
  actualCorrect: number;
}

function prior(): Particle[] {
  const out: Particle[] = [];
  for (let z = -2.4; z <= 2.401; z += 0.2) {
    for (const [g, gw] of GROWTH) {
      for (const [c, cw] of CEILING) {
        out.push({ w: gw * cw * Math.exp(-(z * z) / 2), s: PRIOR_HALF_LIFE * Math.exp(PRIOR_SIGMA * z), g, c });
      }
    }
  }
  return normalise(out);
}

function normalise(ps: Particle[]): Particle[] {
  const total = ps.reduce((a, p) => a + p.w, 0);
  return ps.map((p) => ({ ...p, w: p.w / total }));
}

const clampS = (s: number) => Math.min(MAX_S, Math.max(MIN_S, s));
const retention = (days: number, s: number) => 2 ** (-Math.max(0, days) / s);
const grow = (s: number, g: number, p: number) => clampS(s * (1 + g * (1 - p)));

/**
 * Work through a concept's answers, oldest first. `now` only matters when there are none.
 * `after` is given the state as it stood after each answer.
 */
export function fitMemory(reviews: Review[], now: number, after?: (m: Memory) => void): Memory {
  const m: Memory = { particles: prior(), last: now - UNSEEN_GAP_DAYS * DAY_MS, n: 0, expectedCorrect: 0, actualCorrect: 0 };
  let lapsedAt = -Infinity;
  for (const r of [...reviews].sort((a, b) => a.at - b.at)) {
    const first = m.n === 0;
    const gap = first ? UNSEEN_GAP_DAYS : (r.at - m.last) / DAY_MS;
    const newLapse = !r.correct && (r.at - lapsedAt) / DAY_MS >= SITTING_DAYS;
    if (newLapse) lapsedAt = r.at;
    let predicted = 0;
    const next = m.particles.map(({ w, s, g, c }) => {
      const kept = retention(gap, s);
      const pCorrect = Math.min(0.99, Math.max(0.01, r.guess + (1 - r.guess) * c * kept));
      predicted += w * pCorrect;
      // The first answer sets the starting point rather than extending it.
      const s2 = r.correct ? (first ? s : grow(s, g, kept)) : newLapse ? clampS(s * LAPSE) : s;
      return { w: w * (r.correct ? pCorrect : 1 - pCorrect), s: s2, g, c };
    });
    m.particles = normalise(next);
    m.last = r.at;
    m.n++;
    m.expectedCorrect += predicted;
    m.actualCorrect += r.correct ? 1 : 0;
    after?.({ ...m });
  }
  return m;
}

function summarise(pairs: { w: number; p: number }[]): Estimate {
  const sorted = [...pairs].sort((a, b) => a.p - b.p);
  const quantile = (q: number) => {
    let acc = 0;
    for (const x of sorted) if ((acc += x.w) >= q) return x.p;
    return sorted.at(-1)!.p;
  };
  return { mean: pairs.reduce((a, x) => a + x.w * x.p, 0), low: quantile(0.1), high: quantile(0.9) };
}

const daysSince = (m: Memory, at: number) => (at - m.last) / DAY_MS;

/** Estimated recall at time `at` if the student does nothing more until then. */
export function recallAt(m: Memory, at: number): Estimate {
  return summarise(m.particles.map(({ w, s, c }) => ({ w, p: c * retention(daysSince(m, at), s) })));
}

/**
 * Expected recall at `at` if the student answers one question on it `now` and
 * reads the explanation: averaged over getting it right and getting it wrong.
 */
export function recallIfRevised(m: Memory, now: number, at: number): number {
  const days = (at - now) / DAY_MS;
  return m.particles.reduce((sum, { w, s, g, c }) => {
    const kept = retention(daysSince(m, now), s);
    const p = c * kept;
    const right = m.n === 0 ? s : grow(s, g, kept);
    // Missing a question reveals forgetting, it does not cause it, so reading the
    // explanation can never leave someone worse off than not revising.
    const wrong = Math.max(retention(days, clampS(s * LAPSE)), retention(daysSince(m, at), s));
    return sum + w * c * (p * retention(days, right) + (1 - p) * wrong);
  }, 0);
}

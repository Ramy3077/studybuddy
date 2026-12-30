import { describe, it, expect } from 'vitest';
import { fitMemory, recallAt, recallIfRevised, type Review } from '../src/quiz/memory.js';
import { daysBetween, planReadiness, MAX_TODAY } from '../src/quiz/readiness.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 0, 10, 12);
const TODAY = '2027-01-10';
/** Reviews from [correct, days ago] pairs. */
const hist = (...xs: [boolean, number][]): Review[] => xs.map(([correct, d]) => ({ at: NOW - d * DAY, correct, guess: 0.25 }));
const width = (r: Review[], days: number) => {
  const e = recallAt(fitMemory(r, NOW), NOW + days * DAY);
  return e.high - e.low;
};

describe('memory model', () => {
  it('recall falls with time and stays inside its own interval', () => {
    const m = fitMemory(hist([true, 9], [true, 6], [false, 4], [true, 2]), NOW);
    let prev = 1;
    for (const d of [0, 1, 7, 30, 120]) {
      const e = recallAt(m, NOW + d * DAY);
      expect(e.mean).toBeLessThan(prev);
      expect(e.low).toBeLessThanOrEqual(e.mean);
      expect(e.high).toBeGreaterThanOrEqual(e.mean);
      prev = e.mean;
    }
  });

  it('spaced correct answers predict better exam-day recall than the same number crammed', () => {
    const at = NOW + 14 * DAY;
    const spaced = recallAt(fitMemory(hist([true, 21], [true, 14], [true, 7], [true, 0]), NOW), at).mean;
    const crammed = recallAt(fitMemory(hist([true, 0.03], [true, 0.02], [true, 0.01], [true, 0]), NOW), at).mean;
    expect(spaced).toBeGreaterThan(crammed + 0.1);
  });

  it('a wrong last answer predicts worse recall than a right one', () => {
    const at = NOW + 7 * DAY;
    expect(recallAt(fitMemory(hist([true, 5], [false, 1]), NOW), at).mean).toBeLessThan(recallAt(fitMemory(hist([true, 5], [true, 1]), NOW), at).mean - 0.2);
  });

  it('one answer, even just now, is never shown as certainty; more answers narrow the range', () => {
    const one = recallAt(fitMemory(hist([true, 0]), NOW), NOW);
    expect(one.mean).toBeLessThan(0.9);
    expect(one.high - one.low).toBeGreaterThan(0.4);
    expect(width(hist([true, 40], [true, 33], [true, 25], [true, 15], [true, 7], [true, 0]), 7)).toBeLessThan(width(hist([true, 0]), 7) - 0.15);
  });

  it('several misses in one sitting do not collapse the forecast to a certain zero', () => {
    const at = NOW + 14 * DAY;
    const bad = hist([true, 6], [false, 0.02], [false, 0.015], [false, 0.01], [false, 0.005], [false, 0]);
    const e = recallAt(fitMemory(bad, NOW), at);
    expect(e.high).toBeGreaterThan(0.1);
    expect(e.mean).toBeLessThan(recallAt(fitMemory(hist([true, 6], [false, 0]), NOW), at).mean + 0.02);
  });

  it('a right free-text answer counts for more than a right multiple-choice answer', () => {
    const mcq = fitMemory([{ at: NOW, correct: true, guess: 0.25 }], NOW);
    const free = fitMemory([{ at: NOW, correct: true, guess: 0 }], NOW);
    expect(recallAt(free, NOW + 7 * DAY).mean).toBeGreaterThan(recallAt(mcq, NOW + 7 * DAY).mean);
  });

  it('revising never lowers the forecast', () => {
    for (const h of [[], hist([true, 3]), hist([true, 20], [false, 10]), hist([true, 30], [true, 20], [true, 9])]) {
      for (const d of [0, 1, 14, 60]) {
        const m = fitMemory(h, NOW);
        expect(recallIfRevised(m, NOW, NOW + d * DAY)).toBeGreaterThanOrEqual(recallAt(m, NOW + d * DAY).mean - 0.01);
      }
    }
  });

  // Self-consistency only: students simulated from the model's own assumptions.
  // It shows the inference is implemented correctly, not that people behave this way.
  it('80% ranges contain the true recall about 80% of the time for simulated students', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    const pick = (xs: [number, number][]) => {
      let u = rnd();
      for (const [v, w] of xs) if ((u -= w) <= 0) return v;
      return xs.at(-1)![0];
    };
    let inside = 0;
    const N = 600;
    for (let i = 0; i < N; i++) {
      const z = Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
      let s = 14 * Math.exp(z);
      const g = pick([[1, 0.2], [3, 0.35], [6, 0.3], [10, 0.15]]);
      const c = pick([[0.4, 0.15], [0.6, 0.25], [0.8, 0.35], [0.97, 0.25]]);
      const reviews: Review[] = [];
      let last = -14 * DAY;
      let lapsedAt = -Infinity;
      const n = 1 + Math.floor(rnd() * 8);
      for (let k = 0; k < n; k++) {
        const at = k === 0 ? 0 : last + (0.5 + rnd() * 10) * DAY;
        const kept = 2 ** (-(at - last) / DAY / s);
        const correct = rnd() < 0.25 + 0.75 * c * kept;
        s = correct ? (k === 0 ? s : Math.min(365, s * (1 + g * (1 - kept)))) : at - lapsedAt >= DAY / 2 ? Math.max(0.5, s * 0.5) : s;
        if (!correct && at - lapsedAt >= DAY / 2) lapsedAt = at;
        reviews.push({ at, correct, guess: 0.25 });
        last = at;
      }
      const e = recallAt(fitMemory(reviews, NOW), last + 10 * DAY);
      const truth = c * 2 ** (-10 / s);
      if (truth >= e.low - 1e-9 && truth <= e.high + 1e-9) inside++;
    }
    expect(inside / N).toBeGreaterThan(0.74);
    expect(inside / N).toBeLessThan(0.9);
  });
});

const concept = (name: string, reviews: Review[]) => ({ id: name, name, week: 1, reviews });

describe('readiness plan', () => {
  it('shows no number at all for a concept with no answers, and still asks for it today', () => {
    const r = planReadiness([concept('New', [])], '2027-01-24', TODAY, NOW);
    expect(r.concepts[0]).toMatchObject({ evidence: 'none', recall_now: null, recall_exam: null, outlook: 'unknown' });
    expect(r.today[0]!.why).toMatch(/nothing to forecast/);
    expect(r.today[0]!.effect).toBeNull();
  });

  it('marks thin evidence, and explains each item from the actual history', () => {
    const r = planReadiness([concept('Missed', hist([true, 6], [false, 3])), concept('Old', hist([true, 20], [true, 17]))], '2027-01-24', TODAY, NOW);
    expect(r.concepts.map((c) => c.evidence)).toEqual(['thin', 'thin']);
    expect(r.today.find((t) => t.name === 'Missed')!.why).toMatch(/missed this 3 days ago/);
    expect(r.today.find((t) => t.name === 'Old')!.why).toMatch(/Last answered 17 days ago/);
  });

  it('something answered today is rested until tomorrow, so the list can be finished', () => {
    const r = planReadiness([concept('A', hist([true, 5], [false, 0.01]))], '2027-01-24', TODAY, NOW);
    expect(r.today).toEqual([]);
    expect(r.concepts[0]!.due_in_days).toBe(1);
    expect(r.next_due_in_days).toBe(1);
  });

  it('caps the day and counts the rest', () => {
    const r = planReadiness(Array.from({ length: 9 }, (_, i) => concept(`C${i}`, [])), null, TODAY, NOW);
    expect(r.today).toHaveLength(MAX_TODAY);
    expect(r.also_due).toBe(9 - MAX_TODAY);
  });

  it('handles no date, exam today and a past exam', () => {
    const cs = [concept('A', hist([true, 3]))];
    expect(planReadiness(cs, null, TODAY, NOW)).toMatchObject({ status: 'none', days_left: null });
    expect(planReadiness(cs, null, TODAY, NOW).concepts[0]!.recall_exam).toBeNull();
    const today = planReadiness(cs, TODAY, TODAY, NOW);
    expect(today).toMatchObject({ status: 'today', days_left: 0 });
    expect(today.concepts[0]!.recall_exam).toEqual(today.concepts[0]!.recall_now);
    expect(planReadiness(cs, '2027-01-09', TODAY, NOW)).toMatchObject({ status: 'past', days_left: -1 });
    expect(planReadiness(cs, '2027-01-09', TODAY, NOW).concepts[0]!.recall_exam).toBeNull();
  });

  it('reports how its forecasts compare with the real answers, once there are enough', () => {
    expect(planReadiness([concept('A', hist([true, 3]))], null, TODAY, NOW).check).toBeNull();
    const r = planReadiness([concept('A', hist(...Array.from({ length: 10 }, (_, i): [boolean, number] => [i % 3 !== 0, 30 - i * 3])))], null, TODAY, NOW);
    expect(r.check).toMatchObject({ answers: 10, actual_correct: 6 });
  });

  it('counts calendar days across a daylight-saving change', () => {
    expect(daysBetween('2027-03-27', '2027-03-29')).toBe(2);
  });

  it('a topic just missed is never called likely, and is not said to hold until the exam', () => {
    for (const exam of [TODAY, '2027-01-11']) {
      const c = planReadiness([concept('A', hist([false, 0.01]))], exam, TODAY, NOW).concepts[0]!;
      expect(c.outlook, exam).toBe('unsure');
      expect(c.due_in_days, exam).toBe(1);
    }
  });

  it('describes how long ago in elapsed time, because 20 hours ago may have been yesterday', () => {
    const why = (d: number) => planReadiness([concept('A', hist([false, d]))], '2027-01-11', TODAY, NOW).today[0]!.why;
    expect(why(0.8)).toMatch(/missed this less than a day ago/);
    expect(why(1.2)).toMatch(/missed this a day ago/);
  });
});

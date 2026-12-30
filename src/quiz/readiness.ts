import type pg from 'pg';
import { fitMemory, recallAt, recallIfRevised, type Estimate, type Memory, type Review } from './memory.js';

const DAY_MS = 86_400_000;
/** A concept is due once its estimated recall drops below this. */
export const DUE_BELOW = 0.7;
/** On the last day there is no later chance, so also top up what is merely shaky. */
const LAST_DAY_DUE_BELOW = 0.8;
/** Most concepts to put in one day's list. */
export const MAX_TODAY = 5;
/** Beyond this horizon one session fades whatever you do, so rank by recall two weeks out. */
const RANK_HORIZON_DAYS = 14;
/** Answered this recently: leave it until tomorrow, spacing does more than cramming. */
export const REST_MS = 12 * 3_600_000;
/** Head start for untested concepts: finding out where you stand is worth something in itself. */
const UNTESTED_BONUS = 0.1;
/** Fewer answers than this is thin evidence. */
const ENOUGH_ANSWERS = 4;

export type Evidence = 'none' | 'thin' | 'fair';
export type Outlook = 'unknown' | 'likely' | 'unsure' | 'unlikely';

export interface ConceptReadiness {
  id: string;
  name: string;
  week: number | null;
  answers: number;
  correct: number;
  last_answered: string | null;
  last_correct: boolean | null;
  evidence: Evidence;
  /** null when there are no answers: we show "no data", never an invented number. */
  recall_now: Estimate | null;
  recall_exam: Estimate | null;
  outlook: Outlook;
  /** Days from today until this is next due; null if it should hold until the exam. */
  due_in_days: number | null;
}

export interface TodayItem {
  concept_id: string;
  name: string;
  week: number | null;
  why: string;
  effect: string | null;
}

export interface Readiness {
  exam_date: string | null;
  status: 'none' | 'upcoming' | 'today' | 'past';
  days_left: number | null;
  concepts: ConceptReadiness[];
  today: TodayItem[];
  /** Due as well, but beyond a sensible amount for one day. */
  also_due: number;
  /** Soonest day something falls due, when nothing is due today. */
  next_due_in_days: number | null;
  /** How the model's forecasts compared with this student's actual answers so far. */
  check: { answers: number; expected_correct: number; actual_correct: number } | null;
}

interface AttemptRow {
  concept_id: string;
  is_correct: boolean;
  at: Date;
  type: 'mcq' | 'free_form';
}

/** Whole days from one YYYY-MM-DD to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** Nearest 5%, because the model is not more precise than that. */
export function roughly(p: number): string {
  const n = Math.round(p * 20) * 5;
  return n <= 5 ? 'under 10%' : n >= 95 ? 'over 90%' : `about ${n}%`;
}

function outlookOf(e: Estimate | null, last: Review | null): Outlook {
  if (!e) return 'unknown';
  const shown = Math.round(e.mean * 20) * 5; // the figure on screen, so equal figures get equal labels
  // After a miss the model assumes the explanation was read and stuck. Until a right
  // answer shows it did, do not call it likely.
  if (shown >= 70 && last?.correct) return 'likely';
  return shown >= 40 ? 'unsure' : 'unlikely';
}

const ago = (ms: number) => {
  const d = Math.floor(ms / DAY_MS);
  return d <= 0 ? 'less than a day ago' : d === 1 ? 'a day ago' : `${d} days ago`; // elapsed time: we do not know their midnight
};

/** First day from now on which estimated recall is below the due line, looking up to a year ahead. */
function daysUntilDue(m: Memory, now: number): number {
  const due = (d: number) => recallAt(m, now + d * DAY_MS).mean < DUE_BELOW;
  if (due(0)) return 0;
  let lo = 0;
  let hi = 365;
  if (!due(hi)) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (due(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** Pure planner: answers in, plan out. `today` is the student's own calendar date. */
export function planReadiness(
  concepts: { id: string; name: string; week: number | null; reviews: Review[] }[],
  examDate: string | null,
  today: string,
  now: number,
): Readiness {
  const daysLeft = examDate ? daysBetween(today, examDate) : null;
  const status = daysLeft === null ? 'none' : daysLeft > 0 ? 'upcoming' : daysLeft === 0 ? 'today' : 'past';
  const ahead = daysLeft !== null && daysLeft >= 0 ? daysLeft : null;
  const examAt = ahead === null ? null : now + ahead * DAY_MS;
  const rankAt = now + Math.min(ahead ?? RANK_HORIZON_DAYS, RANK_HORIZON_DAYS) * DAY_MS;

  let expected = 0;
  let actual = 0;
  let answers = 0;
  const due: (TodayItem & { gain: number })[] = [];
  const out = concepts.map((c): ConceptReadiness => {
    const m = fitMemory(c.reviews, now);
    expected += m.expectedCorrect;
    actual += m.actualCorrect;
    answers += m.n;
    const seen = m.n > 0;
    const last = c.reviews.reduce<Review | null>((a, r) => (!a || r.at >= a.at ? r : a), null);
    const recallNow = seen ? recallAt(m, now) : null;
    const recallExam = seen && examAt !== null ? recallAt(m, examAt) : null;

    let dueIn = seen ? daysUntilDue(m, now) : 0;
    if (recallExam && ahead! <= 1 && recallExam.mean < LAST_DAY_DUE_BELOW) dueIn = 0;
    // Decided before resting: something missed an hour ago is left alone, but it does not "hold".
    const holds = seen && dueIn > 0 && dueIn >= (ahead ?? 365);
    if (last && now - last.at < REST_MS) dueIn = Math.max(1, dueIn);

    if (dueIn === 0) {
      const pct = recallNow ? roughly(recallNow.mean) : '';
      const why = !last
        ? 'You have not answered a question on this yet, so there is nothing to forecast from.'
        : !last.correct
          ? `You missed this ${ago(now - last.at)}. Estimated recall now: ${pct}.`
          : `Last answered ${ago(now - last.at)}. Estimated recall now: ${pct}.`;
      let effect: string | null = null;
      if (recallExam && ahead! > 0) {
        const after = recallIfRevised(m, now, examAt!);
        effect =
          after >= 0.15 && after - recallExam.mean >= 0.08 && roughly(after) !== roughly(recallExam.mean)
            ? `Going over it today should lift exam-day recall from ${roughly(recallExam.mean)} to ${roughly(after)}.`
            : 'One session today will not last until the exam, but it sets up the next one.';
      }
      const before = recallAt(m, rankAt).mean;
      const gain = recallIfRevised(m, now, rankAt) - before + (seen ? 0 : UNTESTED_BONUS);
      due.push({ concept_id: c.id, name: c.name, week: c.week, why, effect, gain });
    }

    return {
      id: c.id,
      name: c.name,
      week: c.week,
      answers: m.n,
      correct: m.actualCorrect,
      last_answered: last ? new Date(last.at).toISOString() : null,
      last_correct: last ? last.correct : null,
      evidence: !seen ? 'none' : m.n < ENOUGH_ANSWERS ? 'thin' : 'fair',
      recall_now: recallNow,
      recall_exam: recallExam,
      outlook: outlookOf(examAt === null ? recallNow : recallExam, last),
      due_in_days: holds ? null : dueIn,
    };
  });

  due.sort((a, b) => b.gain - a.gain || a.name.localeCompare(b.name));
  const later = out.map((c) => c.due_in_days).filter((d): d is number => d !== null && d > 0);
  return {
    exam_date: examDate,
    status,
    days_left: daysLeft,
    concepts: out,
    today: due.slice(0, MAX_TODAY).map(({ gain: _gain, ...item }) => item),
    also_due: Math.max(0, due.length - MAX_TODAY),
    next_due_in_days: due.length === 0 && later.length ? Math.min(...later) : null,
    check: answers >= 8 ? { answers, expected_correct: Math.round(expected), actual_correct: actual } : null,
  };
}

export interface History {
  exam_date: string | null;
  concepts: { id: string; name: string; week: number | null; reviews: Review[] }[];
}

/** The signed-in student's exam date and answers. Pass an RLS connection. */
export async function loadHistory(db: Pick<pg.Pool, 'query'>, moduleId: string): Promise<History> {
  const plan = await db.query<{ exam_date: string }>(
    `SELECT to_char(exam_date, 'YYYY-MM-DD') AS exam_date FROM exam_plans WHERE module_id = $1`,
    [moduleId],
  );
  const concepts = await db.query<{ id: string; name: string; week: number | null }>(
    `SELECT c.id, c.name, c.week FROM concepts c
      WHERE c.module_id = $1 AND c.status = 'live'
        AND EXISTS (SELECT 1 FROM questions q WHERE q.concept_id = c.id)
      ORDER BY c.week NULLS LAST, c.name`,
    [moduleId],
  );
  const attempts = await db.query<AttemptRow>(
    `SELECT a.concept_id, a.is_correct, a.created_at AS at, q.type
       FROM attempts a JOIN questions q ON q.id = a.question_id JOIN concepts c ON c.id = a.concept_id
      WHERE c.module_id = $1 ORDER BY a.created_at`,
    [moduleId],
  );
  const byConcept = new Map<string, Review[]>();
  for (const a of attempts.rows) {
    const list = byConcept.get(a.concept_id) ?? [];
    list.push({ at: a.at.getTime(), correct: a.is_correct, guess: a.type === 'mcq' ? 0.25 : 0 });
    byConcept.set(a.concept_id, list);
  }
  return {
    exam_date: plan.rows[0]?.exam_date ?? null,
    concepts: concepts.rows.map((c) => ({ ...c, reviews: byConcept.get(c.id) ?? [] })),
  };
}

/** Load the signed-in student's history through the RLS connection and plan from it. */
export async function getReadiness(
  db: Pick<pg.Pool, 'query'>,
  moduleId: string,
  today: string,
  now: number = Date.now(),
): Promise<Readiness> {
  const h = await loadHistory(db, moduleId);
  return planReadiness(h.concepts, h.exam_date, today, now);
}

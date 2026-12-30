import { adminPool, withAdmin, withUser, type Db } from '../db/pool.js';
import { getChunksByIds } from '../retrieval.js';
import { judge, loadGradable, recordAttempt } from './grade.js';
import { primaryCitation, type WhyCitation } from './why.js';

/** Time allowed per question; the paper's length is the sum. */
export const SECONDS_PER = { mcq: 90, free_form: 180 } as const;
/** An answer sent just before the bell may arrive just after it. */
const GRACE_MS = 10_000;

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

export interface Candidate {
  id: string;
  type: 'mcq' | 'free_form';
  concept_id: string;
  times_seen: number;
}

/**
 * Pick a paper that spans the module: every concept gets one question before
 * any gets two. Within a concept, questions the student has seen least come
 * first. It does not favour weak concepts, because an exam would not.
 */
export function assemblePaper(pool: Candidate[], count: number, random: () => number = Math.random): Candidate[] {
  const shuffle = <T>(xs: T[]): T[] => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [a[i], a[j]] = [a[j]!, a[i]!];
    }
    return a;
  };
  const byConcept = new Map<string, Candidate[]>();
  for (const q of shuffle(pool)) byConcept.set(q.concept_id, [...(byConcept.get(q.concept_id) ?? []), q]);
  const stacks = shuffle([...byConcept.values()].map((qs) => qs.sort((a, b) => a.times_seen - b.times_seen)));
  const picked: Candidate[] = [];
  for (let round = 0; picked.length < count; round++) {
    const layer = stacks.map((s) => s[round]).filter((q): q is Candidate => !!q);
    if (layer.length === 0) break;
    picked.push(...layer.slice(0, count - picked.length));
  }
  return shuffle(picked);
}

export interface OpenPaper {
  id: string;
  state: 'open' | 'time_up';
  started_at: Date;
  /** Sent as a duration so a wrong clock on the student's device does not matter. */
  remaining_ms: number;
  total_ms: number;
  items: { position: number; type: 'mcq' | 'free_form'; question: string; options: string[] | null; answer: string }[];
}

export interface DebriefItem {
  position: number;
  question_id: string;
  concept_id: string;
  concept: string;
  week: number | null;
  type: 'mcq' | 'free_form';
  question: string;
  options: string[] | null;
  answer: string;
  outcome: 'correct' | 'wrong' | 'blank';
  feedback: string;
  correct_answer: string;
  explanation: string;
  /** The passage from the student's notes that answers it; set for everything not correct. */
  citation: WhyCitation | null;
}

export interface Debrief {
  id: string;
  state: 'submitted';
  started_at: Date;
  submitted_at: Date;
  correct: number;
  wrong: number;
  blank: number;
  total: number;
  concepts: { id: string; name: string; week: number | null; correct: number; total: number }[];
  items: DebriefItem[];
}

interface ExamRow {
  id: string;
  started_at: Date;
  deadline: Date;
  submitted_at: Date | null;
}

/** Own papers only: this goes through the RLS connection. */
async function findExam(db: Db, examId: string): Promise<ExamRow> {
  const { rows } = await db.query<ExamRow>('SELECT id, started_at, deadline, submitted_at FROM mock_exams WHERE id = $1', [examId]);
  if (!rows[0]) throw fail(404, 'no such mock exam');
  return rows[0];
}

export async function openExamId(userId: string, moduleId: string): Promise<string | null> {
  return withUser(userId, async (db) => {
    const { rows } = await db.query<{ id: string }>(
      'SELECT id FROM mock_exams WHERE module_id = $1 AND submitted_at IS NULL',
      [moduleId],
    );
    return rows[0]?.id ?? null;
  });
}

/** Start a paper, or return the one already open for this module. */
export async function startExam(userId: string, moduleId: string, count: number, now = Date.now()): Promise<string> {
  const existing = await openExamId(userId, moduleId);
  if (existing) return existing;
  const pool = await withUser(userId, async (db) => {
    const { rows } = await db.query<Candidate>(
      `SELECT q.id, q.type, q.concept_id,
              (SELECT count(*)::int FROM attempts a WHERE a.question_id = q.id) AS times_seen
         FROM questions q JOIN concepts c ON c.id = q.concept_id
        WHERE c.module_id = $1 AND c.status = 'live'`,
      [moduleId],
    );
    return rows;
  });
  const paper = assemblePaper(pool, count);
  if (paper.length === 0) throw fail(409, 'this module has no questions yet');
  const seconds = paper.reduce((s, q) => s + SECONDS_PER[q.type], 0);

  const created = await withAdmin(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO mock_exams (user_id, module_id, started_at, deadline)
       VALUES ($1,$2, to_timestamp($3/1000.0), to_timestamp($4/1000.0))
       ON CONFLICT (user_id, module_id) WHERE submitted_at IS NULL DO NOTHING
       RETURNING id`,
      [userId, moduleId, now, now + seconds * 1000],
    );
    const id = rows[0]?.id;
    if (id) {
      await db.query(
        `INSERT INTO mock_exam_items (exam_id, user_id, position, question_id)
         SELECT $1, $2, t.pos, t.qid FROM unnest($3::uuid[]) WITH ORDINALITY AS t(qid, pos)`,
        [id, userId, paper.map((q) => q.id)],
      );
    }
    return id ?? null;
  });
  // Lost a race with a second click: use the paper that won.
  const id = created ?? (await openExamId(userId, moduleId));
  if (!id) throw fail(409, 'could not start a mock exam, please try again');
  return id;
}

export async function getExam(userId: string, examId: string, now = Date.now()): Promise<OpenPaper | Debrief> {
  const exam = await withUser(userId, (db) => findExam(db, examId));
  return exam.submitted_at ? buildDebrief(userId, exam) : readOpenPaper(userId, exam, now);
}

async function readOpenPaper(userId: string, exam: ExamRow, now: number): Promise<OpenPaper> {
  return withUser(userId, async (db) => {
    const { rows } = await db.query<OpenPaper['items'][number]>(
      `SELECT i.position, q.type, q.question, q.options, i.answer
         FROM mock_exam_items i JOIN questions q ON q.id = i.question_id
        WHERE i.exam_id = $1 ORDER BY i.position`,
      [exam.id],
    );
    const remaining = Math.max(0, exam.deadline.getTime() - now);
    return {
      id: exam.id,
      state: remaining > 0 ? 'open' : 'time_up',
      started_at: exam.started_at,
      remaining_ms: remaining,
      total_ms: exam.deadline.getTime() - exam.started_at.getTime(),
      items: rows,
    };
  });
}

/** Save one answer while the paper is open. The server's clock decides. */
export async function saveAnswer(userId: string, examId: string, position: number, answer: string, now = Date.now()): Promise<void> {
  // The share lock waits for a hand-in that is already recording, then sees the
  // paper is closed. Without it a late save could replace an answer after marking.
  const { rowCount } = await adminPool.query(
    `WITH e AS (
       SELECT id FROM mock_exams
        WHERE id = $1 AND user_id = $2 AND submitted_at IS NULL AND deadline >= to_timestamp($5/1000.0)
          FOR SHARE)
     UPDATE mock_exam_items i SET answer = $4 FROM e WHERE i.exam_id = e.id AND i.position = $3`,
    [examId, userId, position, answer, now - GRACE_MS],
  );
  if (rowCount) return;
  const exam = await withUser(userId, (db) => findExam(db, examId)); // 404 if it is not theirs
  if (exam.submitted_at) throw fail(409, 'this mock exam has already been handed in');
  if (exam.deadline.getTime() < now - GRACE_MS) throw fail(409, 'time is up');
  throw fail(404, 'no such question');
}

/**
 * Hand in the paper: grade every saved answer, then record them. Grading runs
 * first, outside the transaction, because free-text answers may need a slow
 * model call; if it fails nothing is recorded and the student can hand in again.
 * The paper is then locked and claimed, so a double submit records it once. If
 * an answer was saved while marking ran (another tab), that answer is marked too.
 *
 * Answered questions become normal attempts and feed spaced repetition. Blank
 * ones do not: running out of time says nothing about memory.
 */
export async function submitExam(userId: string, examId: string, now = Date.now()): Promise<Debrief> {
  const verdicts = new Map<string, { is_correct: boolean; feedback: string }>();
  for (let tries = 0; !(await markAndRecord(userId, examId, now, verdicts)); tries++) {
    if (tries >= 4) throw fail(409, 'answers were still being saved, please hand in again');
  }
  return buildDebrief(userId, await withUser(userId, (db) => findExam(db, examId)));
}

const PAPER_ITEMS = 'SELECT position, question_id, answer FROM mock_exam_items WHERE exam_id = $1 ORDER BY position';
type PaperItem = { position: number; question_id: string; answer: string };

/** One marking pass. False if the paper changed under it; `verdicts` keeps what is already marked. */
async function markAndRecord(
  userId: string,
  examId: string,
  now: number,
  verdicts: Map<string, { is_correct: boolean; feedback: string }>,
): Promise<boolean> {
  const { exam, items } = await withUser(userId, async (db) => {
    const exam = await findExam(db, examId);
    return { exam, items: (await db.query<PaperItem>(PAPER_ITEMS, [examId])).rows };
  });
  if (exam.submitted_at) return true;
  const keyOf = (i: PaperItem) => `${i.question_id}:${i.answer}`;
  const keys = await loadGradable(items.map((i) => i.question_id));
  if (items.some((i) => !keys.has(i.question_id))) return false; // the question bank was just re-imported
  await Promise.all(
    items.map(async (i) => {
      if (verdicts.has(keyOf(i))) return;
      const answer = i.answer.trim();
      verdicts.set(keyOf(i), answer ? await judge(keys.get(i.question_id)!, answer) : { is_correct: false, feedback: '' });
    }),
  );
  // The answers were given before the deadline, however late the paper is handed in.
  const answeredAt = Math.min(now, exam.deadline.getTime());
  return withAdmin(async (db) => {
    const open = await db.query('SELECT 1 FROM mock_exams WHERE id = $1 AND user_id = $2 AND submitted_at IS NULL FOR UPDATE', [examId, userId]);
    if (!open.rowCount) return true;
    const current = (await db.query<PaperItem>(PAPER_ITEMS, [examId])).rows;
    if (current.map(keyOf).join('\n') !== items.map(keyOf).join('\n')) return false;
    await db.query('UPDATE mock_exams SET submitted_at = to_timestamp($2/1000.0) WHERE id = $1', [examId, answeredAt]);
    for (const [n, i] of items.entries()) {
      const { is_correct, feedback } = verdicts.get(keyOf(i))!;
      const answer = i.answer.trim();
      await db.query(
        'UPDATE mock_exam_items SET answer = $3, is_correct = $4, feedback = $5 WHERE exam_id = $1 AND position = $2',
        [examId, i.position, answer, is_correct, feedback],
      );
      // A millisecond apart keeps "most recent attempt" well defined.
      if (answer) await recordAttempt(db, userId, keys.get(i.question_id)!, answer, is_correct, answeredAt + n);
    }
    return true;
  });
}

/**
 * Questions on papers whose clock is still running. Practice must not serve them
 * or show their answers: the answer could be copied straight into the paper.
 */
export async function questionsUnderExam(db: Pick<Db, 'query'>, now = Date.now()): Promise<string[]> {
  const { rows } = await db.query<{ question_id: string }>(
    `SELECT i.question_id FROM mock_exam_items i JOIN mock_exams e ON e.id = i.exam_id
      WHERE e.user_id = app_current_user_id() AND e.submitted_at IS NULL AND e.deadline >= to_timestamp($1/1000.0)`,
    [now - GRACE_MS],
  );
  return rows.map((r) => r.question_id);
}

/** Throw away an open paper without grading it. */
export async function discardExam(userId: string, examId: string): Promise<void> {
  const { rowCount } = await adminPool.query(
    'DELETE FROM mock_exams WHERE id = $1 AND user_id = $2 AND submitted_at IS NULL',
    [examId, userId],
  );
  if (!rowCount) throw fail(404, 'no open mock exam to discard');
}

export async function listExams(userId: string, moduleId: string) {
  return withUser(userId, async (db) => {
    const { rows } = await db.query<{ id: string; submitted_at: Date; correct: number; total: number }>(
      `SELECT e.id, e.submitted_at, count(*) FILTER (WHERE i.is_correct)::int AS correct, count(*)::int AS total
         FROM mock_exams e JOIN mock_exam_items i ON i.exam_id = e.id
        WHERE e.module_id = $1 AND e.submitted_at IS NOT NULL
        GROUP BY e.id ORDER BY e.submitted_at DESC LIMIT 10`,
      [moduleId],
    );
    return rows;
  });
}

async function buildDebrief(userId: string, exam: ExamRow): Promise<Debrief> {
  // Which questions: through RLS. Their answer keys: owner connection, and only
  // because this paper belongs to the user and has been handed in.
  const mine = await withUser(userId, async (db) => {
    const { rows } = await db.query<{ position: number; question_id: string; answer: string; is_correct: boolean; feedback: string }>(
      'SELECT position, question_id, answer, is_correct, feedback FROM mock_exam_items WHERE exam_id = $1 ORDER BY position',
      [exam.id],
    );
    return rows;
  });
  const { rows: qs } = await adminPool.query<{
    id: string; type: 'mcq' | 'free_form'; question: string; options: string[] | null; correct_answer: string;
    explanation: string; evidence_quote: string; source_chunk_ids: string[]; concept_id: string; concept: string; week: number | null;
  }>(
    `SELECT q.id, q.type, q.question, q.options, q.correct_answer, q.explanation, q.evidence_quote, q.source_chunk_ids,
            c.id AS concept_id, c.name AS concept, c.week
       FROM questions q JOIN concepts c ON c.id = q.concept_id WHERE q.id = ANY($1::uuid[])`,
    [mine.map((i) => i.question_id)],
  );
  const byId = new Map(qs.map((q) => [q.id, q]));
  const chunks = await getChunksByIds(adminPool, [...new Set(qs.flatMap((q) => q.source_chunk_ids))]);

  const items = mine.map((i): DebriefItem => {
    const q = byId.get(i.question_id)!;
    const outcome = i.is_correct ? 'correct' : i.answer ? 'wrong' : 'blank';
    return {
      position: i.position,
      question_id: q.id,
      concept_id: q.concept_id,
      concept: q.concept,
      week: q.week,
      type: q.type,
      question: q.question,
      options: q.options,
      answer: i.answer,
      outcome,
      feedback: i.feedback,
      correct_answer: q.correct_answer,
      explanation: q.explanation,
      citation: outcome === 'correct' ? null : primaryCitation(q.evidence_quote, chunks.filter((c) => q.source_chunk_ids.includes(c.id))),
    };
  });
  const concepts = new Map<string, Debrief['concepts'][number]>();
  for (const i of items) {
    const c = concepts.get(i.concept_id) ?? { id: i.concept_id, name: i.concept, week: i.week, correct: 0, total: 0 };
    c.total++;
    if (i.outcome === 'correct') c.correct++;
    concepts.set(i.concept_id, c);
  }
  const count = (o: DebriefItem['outcome']) => items.filter((i) => i.outcome === o).length;
  return {
    id: exam.id,
    state: 'submitted',
    started_at: exam.started_at,
    submitted_at: exam.submitted_at!,
    correct: count('correct'),
    wrong: count('wrong'),
    blank: count('blank'),
    total: items.length,
    concepts: [...concepts.values()].sort((a, b) => a.correct / a.total - b.correct / b.total || a.name.localeCompare(b.name)),
    items,
  };
}

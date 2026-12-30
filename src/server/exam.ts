import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { config } from '../config.js';
import { withUser } from '../db/pool.js';
import type { AuthVars } from '../auth/middleware.js';
import { daysBetween, getReadiness } from '../quiz/readiness.js';
import { conceptPassages, getLandscape } from '../quiz/landscape.js';
import { discardExam, getExam, listExams, openExamId, questionsUnderExam, saveAnswer, startExam, submitExam } from '../quiz/mock.js';
import { rateLimit } from './ratelimit.js';

type Env = { Variables: AuthVars };
type ModuleResolver = (slug: string) => Promise<string | null>;

const DateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s));
const MAX_DAYS_AHEAD = 730;

/** The student's calendar date. Trusted only within a day of UTC, which covers every time zone. */
function studentToday(claimed: string | undefined): string {
  const utc = new Date().toISOString().slice(0, 10);
  const ok = DateStr.safeParse(claimed);
  return ok.success && Math.abs(daysBetween(utc, ok.data)) <= 1 ? ok.data : utc;
}

/** Exam date, readiness, landscape and mock exam routes. Mounted behind requireAuth. */
export function examRoutes(api: Hono<Env, any, any>, moduleIdForSlug: ModuleResolver): void {
  const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

  /** Module id for a slug, provided the user is enrolled in it. */
  async function enrolledModule(c: Context<Env>, slug = config.moduleSlug): Promise<string> {
    const id = await moduleIdForSlug(slug);
    if (!id) throw fail(404, 'unknown module');
    const ok = await withUser(c.get('userId'), (db) => db.query('SELECT 1 FROM module_enrollments WHERE module_id = $1', [id]));
    if (!ok.rowCount) throw fail(403, 'not enrolled in module');
    return id;
  }
  const limit = (c: Context<Env>, bucket: string, perMinute: number) => {
    if (!rateLimit(`${c.get('userId')}:${bucket}`, perMinute).ok) throw fail(429, 'rate limited');
  };
  const examId = (c: Context<Env>): string => {
    const id = c.req.param('id') ?? '';
    if (!z.string().uuid().safeParse(id).success) throw fail(400, 'invalid mock exam id');
    return id;
  };

  api.get('/readiness', async (c) => {
    const moduleId = await enrolledModule(c, c.req.query('module'));
    return c.json(await withUser(c.get('userId'), (db) => getReadiness(db, moduleId, studentToday(c.req.query('today')))));
  });

  // ---- memory landscape -----------------------------------------------------
  api.get('/landscape', async (c) => {
    limit(c, 'landscape', 60);
    const moduleId = await enrolledModule(c, c.req.query('module'));
    return c.json(await withUser(c.get('userId'), (db) => getLandscape(db, moduleId, studentToday(c.req.query('today')))));
  });

  api.get('/landscape/passages', async (c) => {
    limit(c, 'passages', 60);
    const conceptId = c.req.query('concept') ?? '';
    if (!z.string().uuid().safeParse(conceptId).success) return c.json({ error: 'invalid concept id' }, 400);
    const moduleId = await enrolledModule(c, c.req.query('module'));
    return withUser(c.get('userId'), async (db) => {
      const sitting = await questionsUnderExam(db);
      // Two topics can rest on the same passage, so a topic is also shut when its notes are behind a question on the paper.
      const { rowCount } = await db.query(
        `SELECT 1 FROM questions q WHERE q.id = ANY($2::uuid[]) AND (q.concept_id = $1
            OR q.source_chunk_ids && (SELECT c.source_chunk_ids FROM concepts c WHERE c.id = $1)) LIMIT 1`,
        [conceptId, sitting],
      );
      if (rowCount) return c.json({ error: 'This topic is part of the mock exam you have open. Hand that in first.' }, 409);
      const found = await conceptPassages(db, moduleId, conceptId);
      return found ? c.json(found) : c.json({ error: 'no such concept' }, 404);
    });
  });

  const PlanBody = z.object({ exam_date: DateStr, module: z.string().optional(), today: z.string().optional() });
  api.put('/exam-date', async (c) => {
    const body = PlanBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'exam_date must be a real date, YYYY-MM-DD' }, 400);
    const ahead = daysBetween(studentToday(body.data.today), body.data.exam_date);
    if (ahead < 0) return c.json({ error: 'That date has passed. Pick today or later.' }, 400);
    if (ahead > MAX_DAYS_AHEAD) return c.json({ error: 'Pick a date within the next two years.' }, 400);
    const moduleId = await enrolledModule(c, body.data.module);
    await withUser(c.get('userId'), (db) =>
      db.query(
        `INSERT INTO exam_plans (user_id, module_id, exam_date) VALUES ($1,$2,$3)
         ON CONFLICT (user_id, module_id) DO UPDATE SET exam_date = EXCLUDED.exam_date, updated_at = now()`,
        [c.get('userId'), moduleId, body.data.exam_date],
      ),
    );
    return c.json({ exam_date: body.data.exam_date });
  });

  api.delete('/exam-date', async (c) => {
    const moduleId = await enrolledModule(c, c.req.query('module'));
    await withUser(c.get('userId'), (db) => db.query('DELETE FROM exam_plans WHERE module_id = $1', [moduleId]));
    return c.json({ exam_date: null });
  });

  // ---- mock exams -----------------------------------------------------------
  api.get('/mock', async (c) => {
    const moduleId = await enrolledModule(c, c.req.query('module'));
    const userId = c.get('userId');
    const open = await openExamId(userId, moduleId);
    return c.json({ open, past: await listExams(userId, moduleId) });
  });

  const StartBody = z.object({ count: z.number().int().min(4).max(20).default(8), module: z.string().optional() });
  api.post('/mock', async (c) => {
    limit(c, 'mock-start', 6);
    const body = StartBody.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: 'count must be between 4 and 20' }, 400);
    const moduleId = await enrolledModule(c, body.data.module);
    const id = await startExam(c.get('userId'), moduleId, body.data.count);
    return c.json(await getExam(c.get('userId'), id));
  });

  api.get('/mock/:id', async (c) => c.json(await getExam(c.get('userId'), examId(c))));

  const AnswerBody = z.object({ answer: z.string().max(config.maxAnswerChars) });
  api.put('/mock/:id/answers/:position', async (c) => {
    limit(c, 'mock-save', 120);
    const raw = await c.req.text();
    if (Buffer.byteLength(raw, 'utf8') > config.aiMaxBodyBytes) return c.json({ error: 'payload too large' }, 413);
    let json: unknown = null;
    try { json = JSON.parse(raw); } catch { /* rejected below */ }
    const body = AnswerBody.safeParse(json);
    const position = Number(c.req.param('position'));
    if (!body.success || !Number.isInteger(position) || position < 1 || position > 100) return c.json({ error: 'invalid answer' }, 400);
    await saveAnswer(c.get('userId'), examId(c), position, body.data.answer);
    return c.json({ saved: true });
  });

  api.post('/mock/:id/submit', async (c) => {
    limit(c, 'mock-submit', 6);
    return c.json(await submitExam(c.get('userId'), examId(c)));
  });

  api.delete('/mock/:id', async (c) => {
    await discardExam(c.get('userId'), examId(c));
    return c.json({ discarded: true });
  });
}

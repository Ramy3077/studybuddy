import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { config } from '../config.js';
import { adminPool } from '../db/pool.js';
import { hashPassword } from '../auth/password.js';
import { ingestVault } from '../ingest/ingest.js';
import { importAuthored } from '../pipelines/authored.js';
import { nextScore } from '../quiz/knowledge.js';

async function moduleId(): Promise<string> {
  const { rows } = await adminPool.query<{ id: string }>('SELECT id FROM modules WHERE slug = $1', [config.moduleSlug]);
  if (!rows[0]) throw new Error(`module ${config.moduleSlug} missing (run migrations first)`);
  return rows[0].id;
}

/** Marker stored in attempts.user_answer so seeded rows are never mistaken for real answers. */
export const DEMO_SEED_ANSWER = '[demo seed]';

/**
 * A fictional six weeks of revision, one entry per topic in the order the module teaches them:
 * [days ago, right?] for each answer. Chosen so the landscape has every kind of ground in it.
 */
const DEMO_PROFILES: [number, boolean][][] = [
  [[41, false], [39, true], [34, true], [25, true], [9, true]], // well spaced: high ground that holds
  [[38, true], [36, true], [29, false], [28, true], [16, true]], // solid, starting to wear
  [[33, false], [31, true], [24, true], [12, true], [3, true]], // strong and recent
  [[30, true], [27, true]], // quick early success, then left alone: most of the way under
  [[22, true], [20, false], [15, true], [6, true]], // recovering
  [[17, true], [13, false], [5, false]], // keeps slipping
  [[8, false], [4, true]], // just begun: little to go on
]; // topics beyond these stay unanswered, under mist

/**
 * Gives a new guest a few concepts already studied so Atlas, Ranks and Desk are not empty.
 * Rows are real attempts and knowledge (so every screen behaves normally) but each attempt
 * is tagged DEMO_SEED_ANSWER. Concepts are spread across the module; some stay untested.
 * Returns the number of concepts seeded.
 */
export async function seedGuestProgress(userId: string, now: number = Date.now()): Promise<number> {
  const mid = await moduleId();
  const { rows: concepts } = await adminPool.query<{ id: string; qids: string[] }>(
    `SELECT c.id, (SELECT array_agg(q.id ORDER BY q.created_at, q.id) FROM questions q WHERE q.concept_id = c.id) AS qids
       FROM concepts c
      WHERE c.module_id = $1 AND c.status = 'live'
        AND EXISTS (SELECT 1 FROM questions q WHERE q.concept_id = c.id)
      ORDER BY c.week NULLS LAST, c.name`,
    [mid],
  );
  const count = Math.min(DEMO_PROFILES.length, concepts.length);
  const DAY = 86_400_000;
  const attempts: { question_id: string; concept_id: string; is_correct: boolean; at: string }[] = [];
  const knowledge: { concept_id: string; score: number; last_tested: string; history: unknown }[] = [];
  for (let i = 0; i < count; i++) {
    const concept = concepts[Math.floor((i * concepts.length) / count)]!;
    let score: number | null = null;
    let last: Date | null = null;
    const history = DEMO_PROFILES[i]!.map(([daysAgo, is_correct], j) => {
      const at = now - daysAgo * DAY;
      score = nextScore(score, last, is_correct, at);
      last = new Date(at);
      attempts.push({ question_id: concept.qids[j % concept.qids.length]!, concept_id: concept.id, is_correct, at: last.toISOString() });
      return { at: last.toISOString(), is_correct, score: Number(score.toFixed(4)) };
    });
    knowledge.push({ concept_id: concept.id, score: history.at(-1)!.score, last_tested: history.at(-1)!.at, history });
  }
  await adminPool.query(
    `INSERT INTO attempts (user_id, question_id, concept_id, is_correct, user_answer, created_at)
     SELECT $1, question_id, concept_id, is_correct, $2, at
       FROM jsonb_to_recordset($3::jsonb) AS x(question_id uuid, concept_id uuid, is_correct boolean, at timestamptz)`,
    [userId, DEMO_SEED_ANSWER, JSON.stringify(attempts)],
  );
  await adminPool.query(
    `INSERT INTO knowledge (user_id, concept_id, score, last_tested, history)
     SELECT $1, concept_id, score, last_tested, history
       FROM jsonb_to_recordset($2::jsonb) AS x(concept_id uuid, score real, last_tested timestamptz, history jsonb)
     ON CONFLICT (user_id, concept_id) DO NOTHING`,
    [userId, JSON.stringify(knowledge)],
  );
  // A sample exam two weeks out, so the readiness screen has something to forecast.
  await adminPool.query(
    `INSERT INTO exam_plans (user_id, module_id, exam_date) VALUES ($1,$2, (to_timestamp($3/1000.0) AT TIME ZONE 'UTC')::date + 14)
     ON CONFLICT DO NOTHING`,
    [userId, mid, now],
  );
  return count;
}

export async function enrollUser(userId: string): Promise<void> {
  await adminPool.query(
    'INSERT INTO module_enrollments (user_id, module_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
    [userId, await moduleId()],
  );
}

/**
 * Idempotent seed for the hosted demo. Safe to run on every boot:
 *  - ingests the corpus at VAULT_PATH (unchanged files are skipped by sha256);
 *  - imports the authored question bank when there are no questions yet, or
 *    the corpus or bank file changed (re-import resets attempts on old questions);
 *  - upserts the demo account when DEMO_EMAIL/DEMO_PASSWORD are set.
 * Expired guests are removed by src/maintenance.ts, not here.
 * Uses whatever embedding provider is configured; never calls an LLM.
 */
export async function seedDemo(log: (m: string) => void = console.log): Promise<void> {
  const stats = await ingestVault({ log });
  const errors = stats.filter((s) => s.status === 'error');
  if (errors.length) throw new Error(`ingest failed for: ${errors.map((e) => e.file).join(', ')}`);
  const changed = stats.some((s) => s.status === 'ingested');

  const mid = await moduleId();
  const { rows } = await adminPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM questions q JOIN concepts c ON c.id = q.concept_id WHERE c.module_id = $1`,
    [mid],
  );
  const bankHash = createHash('sha256').update(await readFile(config.authoredQuestionsPath)).digest('hex');
  const prev = await adminPool.query<{ value: string }>(`SELECT value FROM seed_state WHERE key = 'bank_sha256'`);
  if (changed || rows[0]!.n === 0 || prev.rows[0]?.value !== bankHash) {
    const r = await importAuthored(config.authoredQuestionsPath);
    await adminPool.query(
      `INSERT INTO seed_state (key, value) VALUES ('bank_sha256', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [bankHash],
    );
    log(`imported ${r.questions} question(s) across ${r.concepts} concept(s) (dropped ${r.dropped} ungrounded)`);
  } else {
    log(`question bank up to date (${rows[0]!.n} questions)`);
  }

  if (config.demoEmail && config.demoPassword) {
    const hash = await hashPassword(config.demoPassword);
    const up = await adminPool.query<{ id: string }>(
      `INSERT INTO profiles (email, password_hash, display_name) VALUES ($1,$2,'Demo student')
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash
       RETURNING id`,
      [config.demoEmail, hash],
    );
    await enrollUser(up.rows[0]!.id);
    log(`demo account ready: ${config.demoEmail}`);
  }
}

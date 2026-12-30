import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createApp } from '../src/server/app.js';
import { adminPool, withAdmin, withUser } from '../src/db/pool.js';
import { getLlmProvider } from '../src/providers/llm.js';
import { assemblePaper, submitExam, type Candidate } from '../src/quiz/mock.js';
import { createFreeForm, createMcq, createUser, deleteUser, type TestUser } from './helpers.js';

const app = createApp();
const slug = `exam-${Date.now().toString(36)}`;
const PASSAGE = 'Gradient descent moves the weights a small step against the gradient of the loss, and repeats until the loss stops falling.';
const QUOTE = 'moves the weights a small step against the gradient of the loss';
const FREE_ANSWER = 'It repeatedly steps the weights downhill against the gradient';
let mid = '';
let concepts: string[] = [];
let alice: TestUser;
let bob: TestUser;

async function http(user: TestUser, method: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { authorization: `Bearer ${user.token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const start = async (u: TestUser, count = 6) => (await http(u, 'POST', '/api/mock', { count, module: slug })).body;
const attemptsOf = async (u: TestUser) =>
  (await adminPool.query('SELECT is_correct FROM attempts WHERE user_id = $1', [u.id])).rows;

beforeAll(async () => {
  mid = (await adminPool.query(`INSERT INTO modules (slug, name) VALUES ($1,'Exam test') RETURNING id`, [slug])).rows[0].id;
  const src = await adminPool.query(
    `INSERT INTO sources (source_type, module, module_id, title, week, vault_path) VALUES ('notes',$1,$2,'Descent notes',2,$1) RETURNING id`,
    [slug, mid],
  );
  const chunk = await adminPool.query('INSERT INTO source_chunks (source_id, chunk_index, text) VALUES ($1,0,$2) RETURNING id', [src.rows[0].id, PASSAGE]);
  for (let i = 0; i < 3; i++) {
    const c = await adminPool.query(
      `INSERT INTO concepts (module_id, name, week, status, dedupe_key) VALUES ($1,$2,$3,'live',$2) RETURNING id`,
      [mid, `Concept ${i}`, i + 1],
    );
    concepts.push(c.rows[0].id);
    await createMcq(c.rows[0].id, `Pick one ${i}`, ['right', 'wrong a', 'wrong b', 'wrong c'], 'right');
    await createFreeForm(c.rows[0].id, `Explain ${i}`, FREE_ANSWER);
  }
  await adminPool.query('UPDATE questions SET evidence_quote = $1, source_chunk_ids = $2 WHERE concept_id = ANY($3)', [QUOTE, [chunk.rows[0].id], concepts]);
});
afterAll(async () => {
  await adminPool.query('DELETE FROM modules WHERE id = $1', [mid]);
});
// Fresh users per test keep rate limits and open papers from interfering.
async function pair() {
  alice = await createUser('Alice');
  bob = await createUser('Bob');
  await adminPool.query('INSERT INTO module_enrollments (user_id, module_id) VALUES ($1,$3),($2,$3)', [alice.id, bob.id, mid]);
  made.push(alice.id, bob.id);
}
const made: string[] = [];
afterAll(async () => {
  for (const id of made) await deleteUser(id);
});

describe('assembling a paper', () => {
  const pool = (perConcept: number[]): Candidate[] =>
    perConcept.flatMap((n, c) => Array.from({ length: n }, (_, i) => ({ id: `${c}-${i}`, type: 'mcq' as const, concept_id: `c${c}`, times_seen: i })));

  it('covers every concept before repeating one, without duplicate questions', () => {
    for (let run = 0; run < 25; run++) {
      const p = assemblePaper(pool([4, 4, 4, 1]), 7);
      expect(p).toHaveLength(7);
      expect(new Set(p.map((q) => q.id)).size).toBe(7);
      const counts = ['c0', 'c1', 'c2', 'c3'].map((c) => p.filter((q) => q.concept_id === c).length);
      expect(counts).toEqual([2, 2, 2, 1]);
      expect(p.some((q) => q.times_seen > 1)).toBe(false); // least-seen first
    }
  });

  it('gives what it can when the bank is small', () => {
    expect(assemblePaper(pool([1, 2]), 20)).toHaveLength(3);
    expect(assemblePaper([], 5)).toEqual([]);
  });
});

describe('mock exam over HTTP', () => {
  it('start, answer, hand in, and get each miss explained from the notes', async () => {
    await pair();
    const paper = await start(alice);
    expect(paper.state).toBe('open');
    expect(paper.items).toHaveLength(6);
    expect(paper.total_ms).toBe((3 * 90 + 3 * 180) * 1000);
    // Nothing about the answers leaves the server while the paper is open.
    const raw = JSON.stringify(paper);
    for (const leak of ['correct_answer', 'is_correct', QUOTE, FREE_ANSWER]) expect(raw).not.toContain(leak);
    expect((await start(alice)).id).toBe(paper.id); // a second click resumes it

    const mcqs = paper.items.filter((i: any) => i.type === 'mcq');
    const frees = paper.items.filter((i: any) => i.type === 'free_form');
    const put = (item: any, answer: string) => http(alice, 'PUT', `/api/mock/${paper.id}/answers/${item.position}`, { answer });
    await put(mcqs[0], 'wrong a');
    await put(mcqs[0], 'right'); // changed their mind
    await put(mcqs[1], 'wrong b');
    await put(frees[0], FREE_ANSWER);
    await put(frees[1], 'no idea at all really');
    expect((await http(alice, 'GET', `/api/mock/${paper.id}`)).body.items[mcqs[0].position - 1].answer).toBe('right');
    expect(await attemptsOf(alice)).toHaveLength(0); // graded only when handed in

    const { status, body: d } = await http(alice, 'POST', `/api/mock/${paper.id}/submit`);
    expect(status).toBe(200);
    expect(d).toMatchObject({ state: 'submitted', correct: 2, wrong: 2, blank: 2, total: 6 });
    for (const i of d.items) {
      if (i.outcome === 'correct') expect(i.citation).toBeNull();
      else {
        expect(i.citation.quote).toBe(QUOTE);
        expect(PASSAGE).toContain(i.citation.quote); // verbatim
        expect(i.citation.source_label).toContain('Descent notes');
      }
    }
    // Answered questions feed spaced repetition; blanks are not evidence about memory.
    expect(await attemptsOf(alice)).toHaveLength(4);
    const ready = (await http(alice, 'GET', `/api/readiness?module=${slug}`)).body;
    expect(ready.concepts.reduce((s: number, c: any) => s + c.answers, 0)).toBe(4);

    const list = (await http(alice, 'GET', `/api/mock?module=${slug}`)).body;
    expect(list).toMatchObject({ open: null, past: [{ id: paper.id, correct: 2, total: 6 }] });
  });

  it('handing in twice at once records the answers once', async () => {
    await pair();
    const paper = await start(alice);
    const item = paper.items.find((i: any) => i.type === 'mcq');
    await http(alice, 'PUT', `/api/mock/${paper.id}/answers/${item.position}`, { answer: 'right' });
    const all = await Promise.all([1, 2, 3].map(() => http(alice, 'POST', `/api/mock/${paper.id}/submit`)));
    for (const r of all) expect(r.body).toMatchObject({ state: 'submitted', correct: 1 });
    expect(await attemptsOf(alice)).toHaveLength(1);
    expect((await http(alice, 'PUT', `/api/mock/${paper.id}/answers/1`, { answer: 'right' })).status).toBe(409);
  });

  it('clicking Start several times at once opens one paper', async () => {
    await pair();
    const ids = (await Promise.all([1, 2, 3, 4].map(() => start(alice)))).map((p) => p.id);
    expect(new Set(ids).size).toBe(1);
    expect((await adminPool.query('SELECT 1 FROM mock_exams WHERE user_id = $1', [alice.id])).rowCount).toBe(1);
  });

  it("the server's clock ends the exam: late answers are refused, saved ones are graded", async () => {
    await pair();
    const paper = await start(alice);
    const [a, b] = paper.items.filter((i: any) => i.type === 'mcq');
    await http(alice, 'PUT', `/api/mock/${paper.id}/answers/${a.position}`, { answer: 'right' });
    await adminPool.query(`UPDATE mock_exams SET deadline = now() - interval '1 minute' WHERE id = $1`, [paper.id]);
    const late = await http(alice, 'PUT', `/api/mock/${paper.id}/answers/${b.position}`, { answer: 'right' });
    expect(late).toMatchObject({ status: 409, body: { error: 'time is up' } });
    expect((await http(alice, 'GET', `/api/mock/${paper.id}`)).body).toMatchObject({ state: 'time_up', remaining_ms: 0 });
    expect((await http(alice, 'POST', `/api/mock/${paper.id}/submit`)).body).toMatchObject({ correct: 1, blank: 5 });
  });

  it('an answer the server accepted while marking was running is marked too', async () => {
    await pair();
    const paper = await start(alice);
    const free = paper.items.find((i: any) => i.type === 'free_form');
    const mcq = paper.items.find((i: any) => i.type === 'mcq');
    const put = (i: any, answer: string) => http(alice, 'PUT', `/api/mock/${paper.id}/answers/${i.position}`, { answer });
    await put(free, FREE_ANSWER);
    const llm = getLlmProvider();
    const real = llm.complete.bind(llm);
    const spy = vi.spyOn(llm, 'complete').mockImplementation(async (a) => {
      expect((await put(mcq, 'right')).status).toBe(200); // a second tab saves during the slow model call
      return real(a);
    });
    try {
      expect((await http(alice, 'POST', `/api/mock/${paper.id}/submit`)).body).toMatchObject({ correct: 2, blank: 4 });
      expect(spy).toHaveBeenCalledTimes(1); // the unchanged answer is not paid for twice
    } finally { spy.mockRestore(); }
  });

  it('an answer that arrives as the paper is being recorded can not replace the marked one', async () => {
    await pair();
    const paper = await start(alice);
    let late!: Promise<{ status: number }>;
    await withAdmin(async (db) => {
      await db.query('UPDATE mock_exams SET submitted_at = now() WHERE id = $1', [paper.id]);
      await db.query(`UPDATE mock_exam_items SET answer = 'wrong a', is_correct = false WHERE exam_id = $1`, [paper.id]);
      late = http(alice, 'PUT', `/api/mock/${paper.id}/answers/1`, { answer: 'right' });
      await new Promise((r) => setTimeout(r, 150)); // let it reach the lock
    });
    expect((await late).status).toBe(409);
    const { rows } = await adminPool.query('SELECT answer FROM mock_exam_items WHERE exam_id = $1 AND position = 1', [paper.id]);
    expect(rows[0].answer).toBe('wrong a');
  });

  it('a paper handed in weeks late counts from when it was answered, not from today', async () => {
    await pair();
    const paper = await start(alice);
    const item = paper.items.find((i: any) => i.type === 'mcq');
    await http(alice, 'PUT', `/api/mock/${paper.id}/answers/${item.position}`, { answer: 'right' });
    await submitExam(alice.id, paper.id, Date.now() + 21 * 86_400_000);
    const { rows } = await adminPool.query(
      `SELECT a.created_at <= e.deadline + interval '1 second' AS on_time, k.last_tested <= e.deadline + interval '1 second' AS k_on_time
         FROM attempts a JOIN mock_exams e ON e.user_id = a.user_id JOIN knowledge k ON k.user_id = a.user_id WHERE a.user_id = $1`, [alice.id]);
    expect(rows).toEqual([{ on_time: true, k_on_time: true }]);
  });

  it('practice does not reveal the answers to questions on the paper being sat', async () => {
    await pair();
    const paper = await start(alice, 6); // all six questions in the module
    const ids = (await adminPool.query('SELECT question_id FROM mock_exam_items WHERE exam_id = $1', [paper.id])).rows.map((r) => r.question_id);
    // A miss from before the paper would otherwise unlock the explanation, which holds the answer.
    await adminPool.query('INSERT INTO attempts (user_id, question_id, concept_id, is_correct) SELECT $1, id, concept_id, false FROM questions WHERE id = $2', [alice.id, ids[0]]);
    expect((await http(alice, 'GET', `/api/quiz/next?module=${slug}&limit=20`)).body.questions).toEqual([]);
    for (const r of [
      await http(alice, 'POST', '/api/quiz/answer', { question_id: ids[0], answer: 'x' }),
      await http(alice, 'GET', `/api/quiz/why/context?question_id=${ids[0]}`),
      await http(alice, 'GET', `/api/quiz/why?question_id=${ids[0]}`),
    ]) {
      expect(r.status).toBe(409);
      expect(r.body).not.toHaveProperty('correct_answer');
    }
    // An abandoned paper stops blocking practice once its time has run out.
    await adminPool.query(`UPDATE mock_exams SET deadline = now() - interval '1 minute' WHERE id = $1`, [paper.id]);
    expect((await http(alice, 'POST', '/api/quiz/answer', { question_id: ids[0], answer: 'x' })).status).toBe(200);
  });

  it('refuses users who are not enrolled, bad ids and silly sizes', async () => {
    await pair();
    const outsider = await createUser();
    made.push(outsider.id);
    expect((await http(outsider, 'POST', '/api/mock', { module: slug })).status).toBe(403);
    expect((await http(outsider, 'GET', `/api/readiness?module=${slug}`)).status).toBe(403);
    expect((await http(alice, 'GET', '/api/mock/nope')).status).toBe(400);
    expect((await http(alice, 'POST', '/api/mock', { module: slug, count: 5000 })).status).toBe(400);
    expect((await app.request('/api/mock')).status).toBe(401);
  });
});

describe('exam date', () => {
  it('is saved per module, replaced, read back and cleared', async () => {
    await pair();
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const put = (exam_date: string) => http(alice, 'PUT', '/api/exam-date', { exam_date, module: slug });
    expect((await put(day(20))).status).toBe(200);
    expect((await put(day(10))).status).toBe(200);
    expect((await http(alice, 'GET', `/api/readiness?module=${slug}`)).body).toMatchObject({ exam_date: day(10), days_left: 10, status: 'upcoming' });
    for (const bad of [day(-3), day(3000), '2027-02-30', 'soon']) expect((await put(bad)).status).toBe(400);
    expect((await http(alice, 'DELETE', `/api/exam-date?module=${slug}`)).status).toBe(200);
    expect((await http(alice, 'GET', `/api/readiness?module=${slug}`)).body.status).toBe('none');
  });
});

describe('row-level security on the new tables', () => {
  it("one user can not read, change or delete another's exam date, papers or answers", async () => {
    await pair();
    const paper = await start(alice);
    await http(alice, 'PUT', '/api/exam-date', { exam_date: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10), module: slug });

    // In the database, as Bob, with no WHERE clause to help.
    await withUser(bob.id, async (db) => {
      for (const t of ['exam_plans', 'mock_exams', 'mock_exam_items', 'auth_sessions']) {
        const { rows } = await db.query(`SELECT user_id FROM ${t}`);
        expect(rows.filter((r) => r.user_id !== bob.id), t).toEqual([]);
      }
      expect((await db.query(`UPDATE exam_plans SET exam_date = '2030-01-01'`)).rowCount).toBe(0);
      expect((await db.query('DELETE FROM exam_plans')).rowCount).toBe(0);
    });
    await expect(
      withUser(bob.id, (db) => db.query(`INSERT INTO exam_plans (user_id, module_id, exam_date) VALUES ($1,$2,'2030-01-01')`, [alice.id, mid])),
    ).rejects.toThrow(/row-level security/);

    // And over HTTP, knowing the id.
    expect((await http(bob, 'GET', `/api/mock/${paper.id}`)).status).toBe(404);
    expect((await http(bob, 'PUT', `/api/mock/${paper.id}/answers/1`, { answer: 'x' })).status).toBe(404);
    expect((await http(bob, 'POST', `/api/mock/${paper.id}/submit`)).status).toBe(404);
    expect((await http(bob, 'DELETE', `/api/mock/${paper.id}`)).status).toBe(404);
    expect((await http(alice, 'GET', `/api/mock/${paper.id}`)).body.items[0].answer).toBe('');
  });

  it('a user can not write their own papers or grades, or plan for a module they are not in', async () => {
    await pair();
    const paper = await start(alice);
    for (const sql of [
      'UPDATE mock_exam_items SET is_correct = true',
      `UPDATE mock_exams SET deadline = now() + interval '1 day'`,
      'DELETE FROM mock_exams',
      `INSERT INTO mock_exams (user_id, module_id, deadline) VALUES ('${alice.id}','${mid}', now())`,
    ]) {
      await expect(withUser(alice.id, (db) => db.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
    const other = await adminPool.query(`INSERT INTO modules (slug, name) VALUES ($1,'Other') RETURNING id`, [`${slug}-other`]);
    try {
      await expect(
        withUser(alice.id, (db) => db.query(`INSERT INTO exam_plans (user_id, module_id, exam_date) VALUES ($1,$2,'2030-01-01')`, [alice.id, other.rows[0].id])),
      ).rejects.toThrow(/row-level security/);
    } finally {
      await adminPool.query('DELETE FROM modules WHERE id = $1', [other.rows[0].id]);
    }
    expect(paper.state).toBe('open');
  });

  it('nothing is visible without a user set', async () => {
    const { appPool } = await import('../src/db/pool.js');
    for (const t of ['exam_plans', 'mock_exams', 'mock_exam_items', 'auth_sessions']) {
      expect((await appPool.query(`SELECT 1 FROM ${t}`)).rowCount, t).toBe(0);
    }
  });
});

describe('focused revision and modules', () => {
  it('serves only the asked-for concepts and never repeats an excluded question', async () => {
    await pair();
    const seen: string[] = [];
    for (;;) {
      const r = await http(alice, 'GET', `/api/quiz/next?limit=1&module=${slug}&concepts=${concepts[1]}&exclude=${seen.join(',')}`);
      const q = r.body.questions[0];
      if (!q) break;
      expect(q.concept.id).toBe(concepts[1]);
      expect(seen).not.toContain(q.question.id);
      seen.push(q.question.id);
    }
    expect(seen).toHaveLength(2);
    expect((await http(alice, 'GET', `/api/quiz/next?module=${slug}&concepts=1;drop`)).status).toBe(400);
  });

  it('keeps progress separate per module', async () => {
    await pair();
    const q = await adminPool.query(`SELECT id FROM questions WHERE concept_id = $1 AND type = 'mcq'`, [concepts[0]]);
    await http(alice, 'POST', '/api/quiz/answer', { question_id: q.rows[0].id, answer: 'right' });
    expect((await http(alice, 'GET', `/api/stats?module=${slug}`)).body.totals.answered).toBe(1);
    expect((await http(alice, 'GET', '/api/stats')).body.totals.answered).toBe(0);
    const mods = (await http(alice, 'GET', '/api/modules')).body.modules;
    expect(mods.find((m: any) => m.slug === slug).questions).toBe(6);
  });
});

import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';
import { adminPool, withUser } from '../src/db/pool.js';
import { fitMemory, recallAt, recallIfRevised, type Review } from '../src/quiz/memory.js';
import { getGeography, planSession, recallTrack, type Point } from '../src/quiz/landscape.js';
import { linksBetween, MIN_GAP, placeAll, relate, type Material, type Place } from '../src/quiz/relate.js';
import { createFreeForm, createMcq, createUser, deleteUser, type TestUser } from './helpers.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 0, 10, 12);
const EXAM = NOW + 14 * DAY;
const hist = (...xs: [boolean, number][]): Review[] => xs.map(([correct, d]) => ({ at: NOW - d * DAY, correct, guess: 0.25 }));
/** A small repeatable random source, so a failure can be run again. */
const random = (seed: number) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

const NOTES: Material[] = [
  { key: 'descent', week: 1, text: 'Gradient descent moves the weights against the gradient of the loss in small steps' },
  { key: 'rate', week: 1, text: 'The learning rate sets the size of the steps gradient descent takes along the gradient' },
  { key: 'loss', week: 2, text: 'The squared loss measures the residual between prediction and target' },
  { key: 'kmeans', week: 5, text: 'Clustering assigns points to the nearest centroid then moves each centroid' },
  { key: 'elbow', week: 5, text: 'The elbow and silhouette help choose how many clusters and centroids to keep' },
];
/** Pure helpers out of the browser's atlas.js, as served. */
const atlasPart = (names: string[], globals: Record<string, unknown> = {}) => {
  const src = readFileSync(new URL('../web/atlas.js', import.meta.url), 'utf8');
  const parts = names.map((n) => src.match(new RegExp(`^function ${n}\\([\\s\\S]*?\\n}\\n`, 'm'))![0]);
  return vm.runInNewContext(`${parts.join('')};({ ${names.join(', ')} })`, { Math, Date, DAY, ...globals });
};
const gaps = (ps: Place[]) => ps.flatMap((p, i) => ps.slice(i + 1).map((q) => Math.hypot(p.x - q.x, p.y - q.y)));

describe('where topics sit', () => {
  it('puts topics whose notes share words closer than those that do not', () => {
    const { sim, shared } = relate(NOTES);
    const at = placeAll(NOTES, sim, new Map());
    const d = (a: string, b: string) => Math.hypot(at.get(a)!.x - at.get(b)!.x, at.get(a)!.y - at.get(b)!.y);
    expect(d('descent', 'rate')).toBeLessThan(d('descent', 'kmeans'));
    expect(d('kmeans', 'elbow')).toBeLessThan(d('elbow', 'rate'));
    expect(shared(0, 1)).toContain('gradient');
    expect(shared(0, 3)).not.toContain('gradient');
  });

  it('is the same map every time, whatever order the topics arrive in', () => {
    const a = placeAll(NOTES, relate(NOTES).sim, new Map());
    const b = placeAll(NOTES, relate(NOTES).sim, new Map());
    expect([...a]).toEqual([...b]);
  });

  it('moves nobody when a topic is added, and keeps the place of one that left', () => {
    const { sim } = relate(NOTES);
    const first = placeAll(NOTES.slice(0, 4), relate(NOTES.slice(0, 4)).sim, new Map());
    const later = placeAll(NOTES, sim, first);
    for (const [k, p] of first) expect(later.get(k)).toEqual(p);
    const gone = placeAll([NOTES[0]!, NOTES[4]!], relate([NOTES[0]!, NOTES[4]!]).sim, first);
    for (const [k, p] of first) if (k !== 'descent') expect(Math.hypot(gone.get('elbow')!.x - p.x, gone.get('elbow')!.y - p.y)).toBeGreaterThanOrEqual(MIN_GAP - 1e-6);
  });

  it('never lets two topics overlap, from one topic to sixty', () => {
    const rnd = random(5);
    const words = Array.from({ length: 90 }, (_, i) => `${'bcdfghjklm'[i % 10]}${'aeiou'[i % 5]}${'nprstvwz'[i % 8]}o${'klmnprst'[Math.floor(i / 9) % 8]}ax`);
    for (const n of [1, 2, 7, 25, 60]) {
      const items = Array.from({ length: n }, (_, i): Material => ({ key: `k${i}`, week: 1 + (i % 9), text: Array.from({ length: 14 }, () => words[Math.floor(rnd() * 90)]).join(' ') }));
      const rel = relate(items);
      const places = [...placeAll(items, rel.sim, new Map()).values()];
      expect(places.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
      expect(Math.min(MIN_GAP, ...gaps(places))).toBeGreaterThan(MIN_GAP * 0.97);
      for (const l of linksBetween(rel, places)) expect(l.a).not.toBe(l.b);
    }
  });

  it('copes with topics that have no notes at all', () => {
    const bare = ['a', 'b', 'c'].map((key): Material => ({ key, week: null, text: '' }));
    const at = [...placeAll(bare, relate(bare).sim, new Map()).values()];
    expect(at.every((p) => Number.isFinite(p.x + p.y))).toBe(true);
    expect(linksBetween(relate(bare), at)).toEqual([]);
  });
});

describe('recall through time', () => {
  const reviews = hist([true, 30], [false, 21], [true, 12], [true, 4]);
  const track = recallTrack(reviews, NOW, EXAM);

  it('agrees with the readiness estimate now and on exam day', () => {
    const m = fitMemory(reviews, NOW);
    const now = track.find((p) => p[0] === NOW)!;
    expect(now[1]).toBeCloseTo(recallAt(m, NOW).mean, 3);
    expect(track.at(-1)![0]).toBe(EXAM);
    expect(track.at(-1)![1]).toBeCloseTo(recallAt(m, EXAM).mean, 3);
  });

  it('shows the past as it looked then: later answers do not rewrite it', () => {
    const day = (t: Point[], d: number) => t.filter((p) => p[0] < NOW - d * DAY);
    const without = recallTrack(reviews.slice(0, 3), NOW, EXAM);
    // The estimate up to the third answer is the same whether or not a fourth came later.
    expect(day(track, 12)).toEqual(day(without, 12));
  });

  it('only falls between answers, and runs forward in time', () => {
    const at = new Set(reviews.map((r) => r.at));
    for (let i = 1; i < track.length; i++) {
      expect(track[i]![0]).toBeGreaterThanOrEqual(track[i - 1]![0]);
      if (!at.has(track[i]![0])) expect(track[i]![1]).toBeLessThanOrEqual(track[i - 1]![1] + 1e-9);
    }
  });

  it('stays quick and small for a very long history', () => {
    const long = Array.from({ length: 600 }, (_, i): Review => ({ at: NOW - (600 - i) * 0.5 * DAY, correct: i % 4 !== 0, guess: 0.25 }));
    const t0 = performance.now();
    const t = recallTrack(long, NOW, EXAM);
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(t.length).toBeLessThan(400);
    expect(t.at(-1)![0]).toBe(EXAM);
  });

  it('is exact at today and exam day, so one estimate never shows as two figures', () => {
    // 0.5746 rounds to 55%, but 0.575 (the same, rounded once already) to 60%.
    const rnd = random(3);
    for (let i = 0; i < 40; i++) {
      const rs = hist(...Array.from({ length: 1 + Math.floor(rnd() * 5) }, (): [boolean, number] => [rnd() < 0.7, 1 + rnd() * 40]));
      const m = fitMemory(rs, NOW), t = recallTrack(rs, NOW, EXAM);
      expect(t.find((p) => p[0] === NOW)![1]).toBe(recallAt(m, NOW).mean);
      expect(t.at(-1)![1]).toBe(recallAt(m, EXAM).mean);
    }
  });

  it('stays close to the model between its points too, past and future', () => {
    const { estimateAt } = atlasPart(['estimateAt']);
    const rnd = random(7);
    let worst = 0;
    for (let i = 0; i < 60; i++) {
      const rs = hist(...Array.from({ length: 1 + Math.floor(rnd() * 6) }, (): [boolean, number] => [rnd() < 0.65, 1 + rnd() * 150])).sort((a, b) => a.at - b.at);
      const track = recallTrack(rs, NOW, EXAM);
      for (let j = 0; j < 30; j++) {
        const t = rs[0]!.at + rnd() * (EXAM - rs[0]!.at);
        const then = fitMemory(rs.filter((r) => r.at <= t), t);
        worst = Math.max(worst, Math.abs(estimateAt({ track }, t).mean - recallAt(then, t).mean));
      }
    }
    expect(worst).toBeLessThan(0.035);
  });

  it('refits once per answer, not once per answer per picture', () => {
    const long = Array.from({ length: 300 }, (_, i): Review => ({ at: NOW - (300 - i) * 0.5 * DAY, correct: i % 4 !== 0, guess: 0.25 }));
    const seen: number[] = [];
    fitMemory(long, NOW, (m) => seen.push(recallAt(m, NOW).mean));
    expect(seen).toHaveLength(300);
    for (const k of [1, 2, 150, 300]) expect(seen[k - 1]).toBe(recallAt(fitMemory(long.slice(0, k), NOW), NOW).mean);
  });

  it('has nothing to say about a topic never answered', () => expect(recallTrack([], NOW, EXAM)).toEqual([]));
});

describe('what the screen says', () => {
  const data = { now: NOW, end: EXAM, status: 'upcoming', exam_date: '2027-01-24' };
  const { onDate, evidence } = atlasPart(['onDate', 'evidence'], { atlas: { data }, dated: () => true, plural: (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}` });

  it('names exam day by its date, not by counting hours, which clock changes throw off', () => {
    // Just after midnight in London, ten days before an exam on 30 October: 240 hours on is 29 October, 23:15.
    Object.assign(data, { exam_date: '2026-10-30', end: new Date('2026-10-29T23:15').getTime() });
    expect([onDate(data.end).getMonth(), onDate(data.end).getDate()]).toEqual([9, 30]);
    expect(onDate(NOW).getTime()).toBe(NOW);
  });

  it('counts the days since an answer the way the plan beside it does', () => {
    const reviews = hist([true, 6.6]);
    const plan = planSession([{ id: 'a', name: 'A', next_type: 'mcq', reviews }], NOW, EXAM);
    expect(plan.items[0]!.why).toContain('6 days ago');
    expect(evidence({ answers: 1, correct: 1, evidence: 'thin', events: [[reviews[0]!.at, 1]] })).toContain('6 days ago');
  });
});

describe('the best fifteen minutes', () => {
  const rnd = random(11);
  const make = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `c${i}`, name: `Topic ${i}`, next_type: rnd() < 0.5 ? ('mcq' as const) : ('free_form' as const),
      reviews: Array.from({ length: Math.floor(rnd() * 5) }, (): Review => ({ at: NOW - (1 + rnd() * 40) * DAY, correct: rnd() < 0.65, guess: 0.25 })),
    }));
  const worth = (c: ReturnType<typeof make>[number]) => { const m = fitMemory(c.reviews, NOW); return recallIfRevised(m, NOW, EXAM) - recallAt(m, EXAM).mean; };

  it('finds the best combination that fits, checked against every combination', () => {
    for (let run = 0; run < 40; run++) {
      const cs = make(9);
      const plan = planSession(cs, NOW, EXAM);
      let best = 0;
      const gain = cs.map(worth);
      for (let mask = 0; mask < 1 << cs.length; mask++) {
        let g = 0, t = 0;
        cs.forEach((c, i) => { if (mask & (1 << i) && gain[i]! >= 0.01) { g += gain[i]!; t += c.next_type === 'mcq' ? 3 : 4.5; } });
        if (t <= 15) best = Math.max(best, g);
      }
      expect(plan.used).toBeLessThanOrEqual(15);
      expect(plan.items.reduce((s, i) => s + gain[cs.findIndex((c) => c.id === i.concept_id)]!, 0)).toBeCloseTo(best, 9);
    }
  });

  it('promises exactly what the model says for each topic', () => {
    const cs = make(6);
    for (const i of planSession(cs, NOW, EXAM).items) {
      const m = fitMemory(cs.find((c) => c.id === i.concept_id)!.reviews, NOW);
      expect(i.after).toBeCloseTo(recallIfRevised(m, NOW, EXAM), 3);
      if (i.before === null) expect(m.n).toBe(0); else expect(i.before).toBeCloseTo(recallAt(m, EXAM).mean, 3);
      expect(i.track.at(-1)).toEqual([EXAM, i.after]);
    }
  });

  it('leaves alone what was answered in the last twelve hours, and says so', () => {
    const plan = planSession([{ id: 'a', name: 'A', next_type: 'mcq', reviews: hist([false, 0.1]) }], NOW, EXAM);
    expect(plan.items).toEqual([]);
    expect(plan.note).toMatch(/gap/);
  });
});

describe('the shape of the land', () => {
  // The browser file, as served. Only its plain arithmetic is used here.
  const ctx = vm.createContext({ Math, Float32Array, Uint32Array, Uint16Array, console });
  const { LAND, elevation, LandField } = vm.runInContext(`${readFileSync(new URL('../web/terrain.js', import.meta.url), 'utf8')};({ LAND, elevation, LandField })`, ctx);
  const nodes = [{ x: 0, y: 0 }, { x: 1.05, y: 0.1 }, { x: 0.4, y: 1.3 }, { x: 2.4, y: 1.2 }];
  const field = new LandField(nodes, [{ a: 0, b: 1, strength: 1 }, { a: 1, b: 3, strength: 0.5 }], 220);
  const flat = nodes.map(() => 0);

  it('a summit stands exactly as high as its estimate, whatever its neighbours do', () => {
    for (const now of [[0.8, 0.4, 0.6, 0.1], [0.1, 0.95, 0.2, 0.5], [0.5, 0.5, 0.5, 0.5]]) {
      field.shape(now, now, flat, nodes.map(() => 1));
      field.nodes.forEach((n: Place, i: number) => expect(Math.abs(field.heightAt(n.x, -n.y) - elevation(now[i]!)) / LAND.RELIEF).toBeLessThan(0.03));
    }
  });

  it('pins, camera and ground share one curvature, so a pin stays on its summit however large the module', () => {
    const { SHADERS, BEND } = vm.runInContext('({ SHADERS, BEND })', ctx);
    for (const name of ['ground', 'water', 'mist']) expect(Number(SHADERS[name][0].match(/float R = ([\d.]+)/)[1])).toBe(BEND);
  });

  it('trees and birds appear only above the green line', () => {
    const { SHADERS } = vm.runInContext('({ SHADERS })', ctx);
    // k is how far a tree or bird is grown. It starts at 0 on the line, and anything not grown is thrown away.
    expect(SHADERS.tree[0]).toMatch(/k = smoothstep\(0\.0, [\d.]+, rec - uTree - /);
    expect(SHADERS.bird[0]).toMatch(/k = smoothstep\(0\.0, [\d.]+, h \/ uRelief \+ uSea - uTree\)/);
    for (const name of ['tree', 'bird']) expect(SHADERS[name][0]).toMatch(/gl_Position = k < 0\.02 \? vec4\(2\.0/);
  });

  it('no ground anywhere stands higher than the best-remembered topic', () => {
    const now = [0.7, 0.45, 0.3, 0.6];
    field.shape(now, now, flat, flat);
    let top = -9;
    for (let i = 0; i < field.data.length; i += 4) top = Math.max(top, field.data[i]);
    expect((top - elevation(0.7)) / LAND.RELIEF).toBeLessThan(0.02);
  });

  it('forgetting only lowers land', () => {
    field.shape([0.8, 0.7, 0.6, 0.5], flat, flat, flat);
    const before = Float32Array.from(field.data);
    field.shape([0.6, 0.6, 0.4, 0.3], flat, flat, nodes.map(() => 0.4));
    let rose = 0;
    for (let i = 0; i < before.length; i += 4) rose = Math.max(rose, field.data[i] - before[i]!);
    expect(rose).toBeLessThan(1e-4);
  });
});

describe('landscape routes', () => {
  const app = createApp();
  const slug = `land-${Date.now().toString(36)}`;
  const QUOTE = 'assigns every point to its nearest centroid';
  const PASSAGE = `The algorithm ${QUOTE} and then moves each centroid to the mean of its points.`;
  let mid = '';
  let ids: string[] = [];
  let questions: string[] = [];
  let alice: TestUser, bob: TestUser, outsider: TestUser;
  const http = async (u: TestUser | null, path: string, method = 'GET', body?: unknown) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', ...(u ? { authorization: `Bearer ${u.token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const land = async (u: TestUser) => (await http(u, `/api/landscape?module=${slug}`)).body;
  const answer = (u: TestUser, i: number, ok: boolean, daysAgo: number) =>
    adminPool.query(`INSERT INTO attempts (user_id, question_id, concept_id, is_correct, created_at) VALUES ($1,$2,$3,$4, now() - $5 * interval '1 day')`, [u.id, questions[i], ids[i], ok, daysAgo]);

  beforeAll(async () => {
    mid = (await adminPool.query(`INSERT INTO modules (slug, name) VALUES ($1,'Land test') RETURNING id`, [slug])).rows[0].id;
    const src = (await adminPool.query(`INSERT INTO sources (source_type, module, module_id, title, week, vault_path) VALUES ('notes',$1,$2,'Clusters',5,$1) RETURNING id`, [slug, mid])).rows[0].id;
    const chunk = (await adminPool.query('INSERT INTO source_chunks (source_id, chunk_index, text) VALUES ($1,0,$2) RETURNING id', [src, PASSAGE])).rows[0].id;
    for (const [i, name] of ['Clustering', 'Centroids', 'Trees'].entries()) {
      const c = (await adminPool.query(`INSERT INTO concepts (module_id, name, week, status, dedupe_key, source_chunk_ids) VALUES ($1,$2,$3,'live',$2,$4) RETURNING id`, [mid, name, i + 1, i < 2 ? [chunk] : []])).rows[0].id;
      ids.push(c);
      questions.push(await createMcq(c, `Pick ${name}`, ['SECRET-ANSWER', 'x', 'y', 'z'], 'SECRET-ANSWER'));
      await createFreeForm(c, `Explain ${name}`, 'SECRET-ANSWER');
    }
    await adminPool.query('UPDATE questions SET evidence_quote = $1, source_chunk_ids = $2 WHERE concept_id = ANY($3)', [QUOTE, [chunk], ids.slice(0, 2)]);
    [alice, bob, outsider] = [await createUser('Alice'), await createUser('Bob'), await createUser('Out')];
    await adminPool.query('INSERT INTO module_enrollments (user_id, module_id) VALUES ($1,$3),($2,$3)', [alice.id, bob.id, mid]);
    await answer(alice, 0, true, 20);
    await answer(alice, 0, true, 9);
    await answer(bob, 0, false, 3);
    await answer(bob, 1, true, 5);
  });
  afterAll(async () => {
    for (const u of [alice, bob, outsider]) if (u) await deleteUser(u.id);
    await adminPool.query('DELETE FROM modules WHERE id = $1', [mid]);
  });

  it("draws only the student's own answers", async () => {
    const [a, b] = [await land(alice), await land(bob)];
    const of = (d: any, i: number) => d.concepts.find((c: any) => c.id === ids[i]);
    expect(of(a, 0).events.map((e: any) => e[1])).toEqual([1, 1]);
    expect(of(b, 0).events.map((e: any) => e[1])).toEqual([0]);
    expect(of(a, 1)).toMatchObject({ events: [], track: [], recall_now: null });
    expect(of(b, 1).events).toHaveLength(1);
    expect(a.session.items.find((i: any) => i.concept_id === ids[1])?.before ?? null).toBeNull();
    // Same place for everyone.
    expect(a.concepts.map((c: any) => [c.id, c.x, c.y])).toEqual(b.concepts.map((c: any) => [c.id, c.x, c.y]));
  });

  it('gives the same figures as the exam page', async () => {
    const [a, r] = [await land(alice), (await http(alice, `/api/readiness?module=${slug}`)).body];
    for (const c of r.concepts) {
      const l = a.concepts.find((x: any) => x.id === c.id);
      if (!c.recall_now) expect(l.recall_now).toBeNull(); else expect(l.recall_now.mean).toBeCloseTo(c.recall_now.mean, 3);
    }
  });

  it('refuses strangers, the unenrolled and nonsense', async () => {
    expect((await http(null, `/api/landscape?module=${slug}`)).status).toBe(401);
    expect((await http(null, `/api/landscape/passages?concept=${ids[0]}`)).status).toBe(401);
    expect((await http(outsider, `/api/landscape?module=${slug}`)).status).toBe(403);
    expect((await http(outsider, `/api/landscape/passages?module=${slug}&concept=${ids[0]}`)).status).toBe(403);
    expect((await http(alice, `/api/landscape/passages?module=${slug}&concept=nope`)).status).toBe(400);
    expect((await http(alice, `/api/landscape/passages?module=${slug}&concept=${alice.id}`)).status).toBe(404);
  });

  it('shows the notes without giving away answers, or that somebody else missed them', async () => {
    const [a, b] = await Promise.all([alice, bob].map((u) => http(u, `/api/landscape/passages?module=${slug}&concept=${ids[0]}`)));
    expect(a!.body.passages[0]).toMatchObject({ text: PASSAGE, source: 'Clusters', week: 5, missed: false });
    expect(b!.body.passages[0].missed).toBe(true);
    expect(Object.keys(a!.body.passages[0]).sort()).toEqual(['heading', 'missed', 'source', 'text', 'week']);
    expect(JSON.stringify([a!.body, await land(alice)])).not.toMatch(/SECRET-ANSWER|evidence_quote|correct_answer/);
  });

  it('keeps the notes shut while the topic is on an open mock exam', async () => {
    const started = await http(alice, '/api/mock', 'POST', { count: 6, module: slug });
    expect(started.status).toBeLessThan(300);
    const blocked = await http(alice, `/api/landscape/passages?module=${slug}&concept=${ids[0]}`);
    expect(blocked.status).toBe(409);
    expect((await http(bob, `/api/landscape/passages?module=${slug}&concept=${ids[0]}`)).status).toBe(200);
  });

  it('also shuts a topic that is not on the paper but shares the passage behind one of its questions', async () => {
    const exam = (await adminPool.query(`INSERT INTO mock_exams (user_id, module_id, deadline) VALUES ($1,$2, now() + interval '20 minutes') RETURNING id`, [bob.id, mid])).rows[0].id;
    const examine = (type: string, position: number) =>
      adminPool.query('INSERT INTO mock_exam_items (exam_id, user_id, position, question_id) SELECT $1, $2, $3, id FROM questions WHERE concept_id = $4 AND type = $5', [exam, bob.id, position, ids[0], type]);
    const costs = async () => Object.fromEntries((await land(bob)).session.items.map((i: any) => [i.concept_id, i.minutes]));
    expect((await costs())[ids[0]!]).toBe(4.5); // Bob has had the quick question, so the written one is next
    await examine('free_form', 1);
    const status = async (i: number) => (await http(bob, `/api/landscape/passages?module=${slug}&concept=${ids[i]}`)).status;
    expect(await status(1)).toBe(409); // Centroids: same passage as Clustering, which is being examined
    expect(await status(2)).toBe(200); // Trees: nothing in common

    // The plan is made of questions the quiz will really ask. The written one is on the paper, so the quick one is next.
    expect((await costs())[ids[0]!]).toBe(3);
    await examine('mcq', 2);
    expect(await costs()).not.toHaveProperty(ids[0]!); // nothing left to ask, so it is not promised
    await adminPool.query('DELETE FROM mock_exams WHERE id = $1', [exam]);
  });

  it('students can read places but not move them', async () => {
    const seen = await withUser(alice.id, (db) => db.query('SELECT * FROM concept_places WHERE module_id = $1', [mid]));
    expect(seen.rowCount).toBe(3);
    expect(Object.keys(seen.rows[0]).sort()).toEqual(['dedupe_key', 'module_id', 'placed_at', 'x', 'y']);
    for (const sql of ['UPDATE concept_places SET x = 0', 'DELETE FROM concept_places', `INSERT INTO concept_places (module_id, dedupe_key, x, y) VALUES ('${mid}','zz',0,0)`])
      await expect(withUser(alice.id, (db) => db.query(sql))).rejects.toThrow(/permission denied/);
  });

  it('two first visitors at once get one map, and re-importing a topic keeps its place', async () => {
    await adminPool.query('DELETE FROM concept_places WHERE module_id = $1', [mid]);
    const [p, q] = await Promise.all([alice, bob].map((u) => withUser(u.id, (db) => getGeography(db, mid))));
    expect([...p!.places]).toEqual([...q!.places]);
    const was = p!.places.get(ids[2]!);
    // An import that drops and re-creates the concept gives it a new id but the same key.
    await adminPool.query('DELETE FROM concepts WHERE id = $1', [ids[2]]);
    const again = (await adminPool.query(`INSERT INTO concepts (module_id, name, week, status, dedupe_key) VALUES ($1,'Trees',3,'live','Trees') RETURNING id`, [mid])).rows[0].id;
    await createMcq(again, 'Pick again', ['a', 'b'], 'a');
    const after = await withUser(alice.id, (db) => getGeography(db, mid));
    expect(after.places.get(again)).toEqual(was);
    expect(after.places.get(ids[0]!)).toEqual(p!.places.get(ids[0]!));
  });
});

describe('coming back from revising', () => {
  it('a label changed on the way is written again afterwards, so leaving halfway cannot strand a passing number', () => {
    const src = readFileSync(new URL('../web/atlas.js', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('function placeLabels'), src.indexOf('function walk('));
    const text = { textContent: 'about 75%' }, node = { querySelector: () => text, classList: { toggle() {}, add() {}, remove() {} }, style: {}, lastChild: { style: {} } };
    const label: any = { c: { id: 'a' }, level: 'high', rank: -1, look: 'high|-1|false|about 75%', said: '', w: 80, h: 30, node };
    const atlas: any = { labels: [label], cur: { h: [0.3] }, change: null, picked: null, reward: { items: [{ i: 0 }] } };
    const { placeLabels } = vm.runInNewContext(`${body.slice(0, body.indexOf('\n}\n') + 3)};({ placeLabels })`, { atlas, $: () => null, document: { querySelector: () => null }, elevation: (h: number) => h, say: (h: number) => `about ${Math.round(h * 100)}%`, Math, Set });
    placeLabels({ canvas: { clientWidth: 390, clientHeight: 500, classList: { add() {} } }, field: { nodes: [{ x: 0, y: 0 }] }, project: () => ({ x: 200, y: 200 }) });
    expect(text.textContent).toBe('about 30%');
    expect(label.look).toBe(''); // paintLabels skips a label whose look is unchanged
  });
  it('the land goes from the old estimate to the new one, never past it, and ends exactly on it', () => {
    const items = [{ i: 0, from: 0.4, to: 0.85, m0: 0.6, wear: 0.4, up: true, delay: 0.9, x: 0, z: 0 }, { i: 1, from: 0.8, to: 0.6, m0: 0.2, wear: 0, up: false, delay: 1.4, x: 1, z: 0 }];
    const atlas: any = {
      reward: { t: 0, items, end: 4, close: false }, cur: { h: [0.4, 0.8], m: [0.6, 0.2], w: [0.4, 0] }, goal: { h: [0.85, 0.6], m: [0.1, 0.3], w: [0, 0.1] },
      view: {}, labels: items.map(() => ({ node: { classList: { toggle() {}, remove() {} } } })),
    };
    const { stepReward } = atlasPart(['stepReward'], { atlas });
    let last = [...atlas.cur.h], frames = 0;
    while (stepReward(1 / 60)) {
      const [up, down] = atlas.cur.h;
      expect(up).toBeGreaterThanOrEqual(last[0] - 1e-9); expect(up).toBeLessThanOrEqual(0.85 + 1e-9);
      expect(down).toBeLessThanOrEqual(last[1] + 1e-9); expect(down).toBeGreaterThanOrEqual(0.6 - 1e-9);
      for (const [x] of atlas.view.rises) expect(x).toBe(0); // only the topic that rose is lit
      last = [up, down]; expect(++frames).toBeLessThan(600);
    }
    expect(atlas.cur.h[0]).toBeCloseTo(0.85, 9); expect(atlas.cur.h[1]).toBeCloseTo(0.6, 9);
    expect(atlas.cur.m[0]).toBeCloseTo(0.1, 9); expect(atlas.reward).toBeNull();
  });
});

describe('drawing on a slow device', () => {
  const { strain } = vm.runInNewContext(`${readFileSync(new URL('../web/terrain.js', import.meta.url), 'utf8')};({ strain })`, { Math }) as { strain: (slow: number, gap: number) => number };
  const framesToDrop = (gap: number) => { let s = 0, n = 0; while (s <= 12 && n < 200) { s = strain(s, gap); n++; } return n; };
  it('lowers the resolution quickly when frames are very late, also past 400 ms, and never at full speed', () => {
    expect(framesToDrop(134)).toBeLessThanOrEqual(3);
    expect(framesToDrop(600)).toBeLessThanOrEqual(3);
    expect(framesToDrop(33)).toBe(13);
    expect(framesToDrop(16.7)).toBe(200);
  });
  it('one pause is not a slow device', () => {
    expect(strain(0, 5000)).toBe(0);
    expect(strain(0, 300)).toBeLessThan(12);
  });
});

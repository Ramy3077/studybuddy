// The memory landscape: the readiness estimates of src/quiz/memory.ts laid out over
// time and over the module. Nothing here changes the model; it only asks it the
// same question at many dates. See docs/memory-landscape.md.
import type pg from 'pg';
import { withAdmin } from '../db/pool.js';
import { sourcesVersion } from '../lexical.js';
import { fitMemory, recallAt, recallIfRevised, type Memory, type Review } from './memory.js';
import { questionsUnderExam } from './mock.js';
import { loadHistory, planReadiness, REST_MS, type ConceptReadiness, type Readiness } from './readiness.js';
import { linksBetween, placeAll, relate, type Link, type Material, type Place, type Relations } from './relate.js';

const DAY_MS = 86_400_000;
/** With no exam date the view still looks ahead, but only this far. */
export const OPEN_HORIZON_DAYS = 14;
/** A very long history is thinned to this many snapshots, to keep the answer small. */
const MAX_SNAPSHOTS = 40;

export const SESSION_MINUTES = 15;
/** Answering takes as long as the mock paper allows for it, and then the passage has to be read. */
const ANSWER_MINUTES = { mcq: 1.5, free_form: 3 } as const;
const READING_MINUTES = 1.5;
/** A rise smaller than this is not worth a student's time, or within the model's rounding. */
const MIN_GAIN = 0.01;

/** [time in ms, mean, low, high] */
export type Point = [number, number, number, number];
const r3 = (n: number) => Math.round(n * 1000) / 1000;

const point = (m: Memory, t: number): Point => {
  const e = recallAt(m, t);
  // The mean is not rounded: the screen rounds it to 5%, and rounding twice can give a different figure.
  return [Math.round(t), e.mean, r3(e.low), r3(e.high)];
};

/**
 * Estimated recall from the first answer to `end`. Up to `now` each stretch uses only the answers given by
 * then, so it is what the model would have said on that day. Two points at one time mark an answer.
 */
export function recallTrack(reviews: Review[], now: number, end: number): Point[] {
  const rs = [...reviews].sort((a, b) => a.at - b.at);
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
    const days = (to - from) / DAY_MS;
    // Recall bends most just after an answer, so a long stretch is sampled mostly there.
    const [n, bend] = days < 0.5 ? [1, 1] : days < 3 ? [3, 2] : [8, 3];
    for (let s = 0; s <= n; s++) out.push(point(m, from + (to - from) * (s / n) ** bend));
    if (last && end > to) for (const t of ahead(to, end)) out.push(point(m, t));
  });
  return out;
}

/** Sample times after `now`, ending exactly at `end`. Denser early, where the curve bends. */
function ahead(now: number, end: number): number[] {
  const n = Math.min(16, Math.max(2, Math.ceil((end - now) / DAY_MS)));
  return Array.from({ length: n }, (_, i) => now + (end - now) * ((i + 1) / n) ** 1.6);
}

export interface PlanItem {
  concept_id: string;
  name: string;
  minutes: number;
  /** Expected recall on the target day if left alone (null: never answered, so nothing to say) and if revised today. */
  before: number | null;
  after: number;
  gain: number;
  why: string;
  /** [time, expected recall] from now to the target day if revised today. */
  track: [number, number][];
}
export interface SessionPlan {
  minutes: number;
  used: number;
  items: PlanItem[];
  /** The most helpful topic that did not fit, or why nothing is listed. */
  note: string;
}

interface Candidate {
  c: { id: string; name: string; reviews: Review[]; next_type: 'mcq' | 'free_form' };
  m: Memory;
  gain: number;
  cost: number;
}

const pct = (p: number) => {
  const n = Math.round(p * 20) * 5;
  return n <= 5 ? 'under 10%' : n >= 95 ? 'over 90%' : `about ${n}%`;
};

/** The set of single-question reviews that raises expected recall on `end` the most and fits the time (exact knapsack). */
export function planSession(concepts: Candidate['c'][], now: number, end: number, minutes = SESSION_MINUTES): SessionPlan {
  const all: Candidate[] = [];
  let resting = 0;
  for (const c of concepts) {
    const last = Math.max(-Infinity, ...c.reviews.map((r) => r.at));
    if (now - last < REST_MS) {
      resting++;
      continue;
    }
    const m = fitMemory(c.reviews, now);
    const gain = recallIfRevised(m, now, end) - recallAt(m, end).mean;
    if (gain >= MIN_GAIN) all.push({ c, m, gain, cost: ANSWER_MINUTES[c.next_type] + READING_MINUTES });
  }
  const UNIT = 0.5;
  const slots = Math.floor(minutes / UNIT);
  let best: { gain: number; pick: number[] }[] = Array.from({ length: slots + 1 }, () => ({ gain: 0, pick: [] }));
  all.forEach((x, i) => {
    const w = Math.round(x.cost / UNIT);
    best = best.map((b, s) => (s >= w && best[s - w]!.gain + x.gain > b.gain + 1e-9 ? { gain: best[s - w]!.gain + x.gain, pick: [...best[s - w]!.pick, i] } : b));
  });
  const picked = new Set(best[slots]!.pick);
  const chosen = all.filter((_, i) => picked.has(i)).sort((a, b) => b.gain - a.gain || a.c.name.localeCompare(b.c.name));
  const left = all.filter((_, i) => !picked.has(i)).sort((a, b) => b.gain - a.gain);
  const items = chosen.map(({ c, m, gain, cost }): PlanItem => {
    const before = m.n ? recallAt(m, end).mean : null;
    const after = recallIfRevised(m, now, end);
    const lastWrong = m.n > 0 && !c.reviews.reduce((a, r) => (r.at >= a.at ? r : a)).correct;
    const days = m.n ? Math.floor((now - m.last) / DAY_MS) : 0;
    const when = days <= 0 ? 'less than a day ago' : days === 1 ? 'a day ago' : `${days} days ago`;
    const why =
      before === null
        ? 'You have not answered on this yet, so the estimate rests on starting assumptions. One question begins to clear the mist.'
        : lastWrong
          ? `You missed this ${when}. The passage is worth a second look.`
          : days >= 7
            ? `Last answered ${when}. Going back after a gap is what makes it last.`
            : `Last answered ${when}, and there is still little to hold it in place.`;
    const track: [number, number][] = [now, ...ahead(now, end)].map((t) => [Math.round(t), recallIfRevised(m, now, t)]);
    return { concept_id: c.id, name: c.name, minutes: cost, before, after, gain, why, track };
  });
  const note = !items.length
    ? resting
      ? 'You have just been over what would help. Leaving a gap now does more than another go.'
      : 'Nothing would gain enough from fifteen minutes today.'
    : left.length
      ? `Next in line: ${left[0]!.c.name}. The same minutes would lift it less${left[0]!.m.n ? ` (${pct(recallAt(left[0]!.m, end).mean)} to ${pct(recallIfRevised(left[0]!.m, now, end))})` : ''}.`
      : '';
  return { minutes, used: items.reduce((s, i) => s + i.minutes, 0), items, note };
}

// ---- geography ---------------------------------------------------------------

type Queryable = Pick<pg.Pool, 'query'>;
interface Geography {
  places: Map<string, Place>; // by concept id
  links: { a: string; b: string; strength: number; terms: string[] }[];
}
interface ConceptMaterial extends Material {
  id: string;
}

// Relations come from shared notes and change only when those do, so they are kept per module.
const MAX_CACHED = 16;
const relationCache = new Map<string, { version: string; items: ConceptMaterial[]; rel: Relations }>();

async function relations(db: Queryable, moduleId: string): Promise<{ items: ConceptMaterial[]; rel: Relations }> {
  const { rows } = await db.query<{ v: string | null }>(
    `SELECT md5(string_agg(c.id::text || c.name || c.description || c.key_facts::text || c.source_chunk_ids::text, ',' ORDER BY c.id)) AS v
       FROM concepts c WHERE c.module_id = $1 AND c.status = 'live' AND EXISTS (SELECT 1 FROM questions q WHERE q.concept_id = c.id)`,
    [moduleId],
  );
  const version = `${rows[0]?.v ?? ''}:${await sourcesVersion(db, moduleId)}`;
  const hit = relationCache.get(moduleId);
  if (hit && hit.version === version) return hit;
  const { rows: items } = await db.query<ConceptMaterial>(
    `SELECT c.id, c.dedupe_key AS key, c.week,
            concat_ws(' ', c.name, c.name, c.description, array_to_string(c.key_facts, ' '),
              (SELECT string_agg(s.text, ' ' ORDER BY s.id) FROM source_chunks s WHERE s.id = ANY(c.source_chunk_ids))) AS text
       FROM concepts c
      WHERE c.module_id = $1 AND c.status = 'live' AND EXISTS (SELECT 1 FROM questions q WHERE q.concept_id = c.id)
      ORDER BY c.dedupe_key`,
    [moduleId],
  );
  const entry = { version, items, rel: relate(items) };
  relationCache.delete(moduleId);
  relationCache.set(moduleId, entry);
  if (relationCache.size > MAX_CACHED) relationCache.delete(relationCache.keys().next().value!);
  return entry;
}

const readPlaces = async (db: Queryable, moduleId: string) =>
  new Map(
    (await db.query<{ dedupe_key: string; x: number; y: number }>('SELECT dedupe_key, x, y FROM concept_places WHERE module_id = $1', [moduleId])).rows.map(
      (r): [string, Place] => [r.dedupe_key, { x: r.x, y: r.y }],
    ),
  );

/** Places and land bridges for a module. New concepts are given a place once, and nobody moves after that. */
export async function getGeography(db: Queryable, moduleId: string): Promise<Geography> {
  const { items, rel } = await relations(db, moduleId);
  let known = await readPlaces(db, moduleId);
  if (items.some((it) => !known.has(it.key))) {
    known = await withAdmin(async (owner) => {
      // Two first visitors at once must agree on the map.
      await owner.query(`SELECT pg_advisory_xact_lock(hashtext('concept_places'), hashtext($1))`, [moduleId]);
      const current = await readPlaces(owner, moduleId);
      const missing = [...placeAll(items, rel.sim, current)].filter(([key]) => !current.has(key));
      if (missing.length) {
        await owner.query(
          `INSERT INTO concept_places (module_id, dedupe_key, x, y)
           SELECT $1, * FROM unnest($2::text[], $3::real[], $4::real[]) ON CONFLICT DO NOTHING`,
          [moduleId, missing.map(([k]) => k), missing.map(([, p]) => p.x), missing.map(([, p]) => p.y)],
        );
      }
      return readPlaces(owner, moduleId);
    });
  }
  const at = items.map((it) => known.get(it.key)!);
  return {
    places: new Map(items.map((it, i) => [it.id, at[i]!])),
    links: linksBetween(rel, at).map((l: Link) => ({ ...l, a: items[l.a]!.id, b: items[l.b]!.id })),
  };
}

// ---- everything the screen needs -----------------------------------------------

export interface LandConcept extends ConceptReadiness, Place {
  track: Point[];
  events: [number, 0 | 1][];
}
export interface Landscape extends Omit<Readiness, 'concepts' | 'today' | 'also_due' | 'next_due_in_days'> {
  now: number;
  /** First answer, or null when there are none. */
  start: number | null;
  /** The exam, or two weeks ahead when no date is set. */
  end: number;
  concepts: LandConcept[];
  links: Geography['links'];
  session: SessionPlan;
}

export async function getLandscape(db: Queryable, moduleId: string, today: string, now: number = Date.now()): Promise<Landscape> {
  const h = await loadHistory(db, moduleId);
  const geo = await getGeography(db, moduleId);
  const plan = planReadiness(h.concepts, h.exam_date, today, now);
  const dated = plan.status === 'upcoming' || plan.status === 'today';
  const end = now + (dated ? plan.days_left! : OPEN_HORIZON_DAYS) * DAY_MS;
  // The question the quiz would serve next decides how long a topic takes. It never serves one from an open mock
  // exam, so a topic with nothing else to ask is left out of the plan.
  const next = await db.query<{ concept_id: string; type: 'mcq' | 'free_form' }>(
    `SELECT DISTINCT ON (q.concept_id) q.concept_id, q.type
       FROM questions q JOIN concepts c ON c.id = q.concept_id
       LEFT JOIN LATERAL (SELECT count(*) AS n, max(a.created_at) AS last_at FROM attempts a WHERE a.question_id = q.id) qa ON true
      WHERE c.module_id = $1 AND q.id <> ALL($2::uuid[])
      ORDER BY q.concept_id, COALESCE(qa.n, 0), qa.last_at NULLS FIRST, q.created_at`,
    [moduleId, await questionsUnderExam(db, now)],
  );
  const nextType = new Map(next.rows.map((r) => [r.concept_id, r.type]));
  const byId = new Map(plan.concepts.map((c) => [c.id, c]));
  const first = Math.min(...h.concepts.flatMap((c) => c.reviews.map((r) => r.at)));
  return {
    exam_date: plan.exam_date,
    status: plan.status,
    days_left: plan.days_left,
    check: plan.check,
    now,
    start: Number.isFinite(first) ? first : null,
    end,
    // A concept can go live between the two reads; it will have a place next time.
    concepts: h.concepts
      .filter((c) => geo.places.has(c.id))
      .map((c) => ({
        ...byId.get(c.id)!,
        ...geo.places.get(c.id)!,
        track: recallTrack(c.reviews, now, end),
        events: [...c.reviews].sort((a, b) => a.at - b.at).map((r): [number, 0 | 1] => [r.at, r.correct ? 1 : 0]),
      })),
    links: geo.links,
    session: planSession(h.concepts.flatMap((c) => (nextType.has(c.id) ? [{ ...c, next_type: nextType.get(c.id)! }] : [])), now, end),
  };
}

export interface Passage {
  text: string;
  heading: string | null;
  source: string;
  week: number | null;
  /** Set on the passage behind the question the student most recently missed. */
  missed: boolean;
}

/** The notes behind a concept, starting with the part last got wrong. Plain passages: never which words answer what. */
export async function conceptPassages(db: Queryable, moduleId: string, conceptId: string): Promise<{ name: string; passages: Passage[] } | null> {
  const { rows: concept } = await db.query<{ name: string; source_chunk_ids: string[] }>(
    `SELECT name, source_chunk_ids FROM concepts WHERE id = $1 AND module_id = $2 AND status = 'live'`,
    [conceptId, moduleId],
  );
  if (!concept[0]) return null;
  const { rows: missed } = await db.query<{ source_chunk_ids: string[] }>(
    `SELECT source_chunk_ids FROM (
       SELECT DISTINCT ON (a.question_id) a.is_correct, a.created_at, q.source_chunk_ids
         FROM attempts a JOIN questions q ON q.id = a.question_id
        WHERE a.concept_id = $1 ORDER BY a.question_id, a.created_at DESC) latest
      WHERE NOT is_correct ORDER BY created_at DESC LIMIT 1`,
    [conceptId],
  );
  const first = new Set(missed[0]?.source_chunk_ids ?? []);
  const { rows } = await db.query<{ id: string; text: string; heading: string | null; title: string; week: number | null }>(
    `SELECT c.id, c.text, c.locator->>'heading' AS heading, s.title, s.week
       FROM source_chunks c JOIN sources s ON s.id = c.source_id
      WHERE c.id = ANY($1::uuid[]) AND s.module_id = $2 ORDER BY s.week NULLS LAST, s.title, c.chunk_index`,
    [concept[0].source_chunk_ids, moduleId],
  );
  return {
    name: concept[0].name,
    passages: rows
      .map((r) => ({ text: r.text, heading: r.heading, source: r.title, week: r.week, missed: first.has(r.id) }))
      .sort((a, b) => Number(b.missed) - Number(a.missed)),
  };
}

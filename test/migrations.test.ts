import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { config } from '../src/config.js';
import { adminPool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';

// Rehearses both deploys on scratch databases: a fresh install, and an upgrade
// of a database that already holds user data under the schema on `main` (0008).
const LAST_RELEASED = '0008_leaderboard_no_guests.sql';
const name = `sb_mig_${Date.now().toString(36)}`;
const quiet = () => {};
const pools: pg.Pool[] = [];

async function scratch(db: string): Promise<pg.Pool> {
  await adminPool.query(`CREATE DATABASE ${db}`);
  const url = new URL(config.databaseUrl);
  url.pathname = `/${db}`;
  const pool = new pg.Pool({ connectionString: url.toString(), max: 2 });
  pools.push(pool);
  await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
  return pool;
}

let fresh: pg.Pool;
let upgraded: pg.Pool;
beforeAll(async () => {
  fresh = await scratch(`${name}_a`);
  upgraded = await scratch(`${name}_b`);
}, 60_000);
afterAll(async () => {
  for (const p of pools) await p.end();
  await adminPool.query(`DROP DATABASE IF EXISTS ${name}_a`);
  await adminPool.query(`DROP DATABASE IF EXISTS ${name}_b`);
});

const columns = async (p: pg.Pool) =>
  (await p.query(`SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
                   WHERE table_schema = 'public' ORDER BY 1, 2`)).rows;

describe('migrations', () => {
  it('run from an empty database, and a second run applies nothing', async () => {
    expect((await migrate(quiet, { pool: fresh })).length).toBeGreaterThan(8);
    expect(await migrate(quiet, { pool: fresh })).toEqual([]);
  });

  it('upgrade the released schema in place, keep user data, and end at the same schema', async () => {
    await migrate(quiet, { pool: upgraded, upTo: LAST_RELEASED });
    await upgraded.query(`
      WITH u AS (INSERT INTO profiles (email, password_hash, display_name) VALUES ('old@x.test','h','Old') RETURNING id),
           c AS (INSERT INTO concepts (module_id, name, status, dedupe_key) SELECT id,'C','live','c' FROM modules WHERE slug='ml' RETURNING id),
           q AS (INSERT INTO questions (concept_id, type, question, correct_answer, evidence_quote) SELECT id,'free_form','Q','A','E' FROM c RETURNING id, concept_id),
           a AS (INSERT INTO attempts (user_id, question_id, concept_id, is_correct) SELECT u.id, q.id, q.concept_id, true FROM u, q)
      INSERT INTO knowledge (user_id, concept_id, score, last_tested) SELECT u.id, q.concept_id, 0.7, now() FROM u, q`);
    const applied = await migrate(quiet, { pool: upgraded });
    expect(applied[0]).toMatch(/^0009/);
    const { rows } = await upgraded.query(
      `SELECT (SELECT count(*)::int FROM attempts) AS attempts, (SELECT score FROM knowledge)::float8 AS score, (SELECT email FROM profiles) AS email`,
    );
    expect(rows[0]).toMatchObject({ attempts: 1, email: 'old@x.test' });
    expect(rows[0].score).toBeCloseTo(0.7);
    expect(await columns(upgraded)).toEqual(await columns(fresh));
  });

  // Catches the next table someone adds and forgets to protect.
  it('every table with a user_id has forced RLS and a policy on that id', async () => {
    const { rows } = await fresh.query<{ t: string; ok: boolean; policies: number; loose: number }>(`
      SELECT c.relname AS t, (c.relrowsecurity AND c.relforcerowsecurity) AS ok,
             (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS policies,
             (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname
               AND COALESCE(p.qual, p.with_check) NOT LIKE '%app_current_user_id()%') AS loose
        FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'user_id'
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' ORDER BY 1`);
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const r of rows) expect(r, r.t).toMatchObject({ ok: true, loose: 0 });
    for (const r of rows) expect(r.policies, r.t).toBeGreaterThan(0);
  });
});

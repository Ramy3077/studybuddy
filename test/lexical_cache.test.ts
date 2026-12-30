import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminPool } from '../src/db/pool.js';
import { indexStats, lexicalSearch } from '../src/lexical.js';

// The BM25 index is cached per module; these tests pin down when it is rebuilt.
const tag = `lex-${Date.now().toString(36)}`;
let mid = '';

/** Same writes as ingest: upsert the source (touching updated_at) and replace its chunks. */
async function ingest(path: string, texts: string[]) {
  const { rows } = await adminPool.query<{ id: string }>(
    `INSERT INTO sources (source_type, module, module_id, title, vault_path) VALUES ('notes',$1,$2,$3,$3)
     ON CONFLICT (vault_path) DO UPDATE SET updated_at = now() RETURNING id`,
    [tag, mid, `${tag}/${path}`],
  );
  await adminPool.query('DELETE FROM source_chunks WHERE source_id = $1', [rows[0]!.id]);
  for (const [i, t] of texts.entries()) {
    await adminPool.query('INSERT INTO source_chunks (source_id, chunk_index, text) VALUES ($1,$2,$3)', [rows[0]!.id, i, t]);
  }
}
const search = async (q: string) => (await lexicalSearch(adminPool, q, { moduleId: mid })).map((c) => c.text);

const FILLER = ['Bananas ripen faster beside apples.', 'Trains stop at the northern platform.', 'Castles need deep moats.', 'Violins use four strings.'];

beforeAll(async () => {
  const { rows } = await adminPool.query<{ id: string }>(`INSERT INTO modules (slug, name) VALUES ($1,'Lexical') RETURNING id`, [tag]);
  mid = rows[0]!.id;
  await ingest('a', ['Gradient descent follows the negative gradient downhill.', ...FILLER]);
});
afterAll(async () => {
  await adminPool.query('DELETE FROM modules WHERE id = $1', [mid]);
});

describe('BM25 index cache', () => {
  it('is built once for many (also concurrent) requests', async () => {
    const before = indexStats.builds;
    const all = await Promise.all(Array.from({ length: 5 }, () => search('gradient descent downhill')));
    for (const r of all) expect(r).toEqual(['Gradient descent follows the negative gradient downhill.']);
    await search('violins strings');
    expect(indexStats.builds - before).toBe(1);
  });

  it('sees re-ingested, added and deleted sources on the next request', async () => {
    await ingest('a', ['Gradient descent now takes smaller downhill steps.', ...FILLER]);
    expect(await search('gradient descent downhill')).toEqual(['Gradient descent now takes smaller downhill steps.']);
    await ingest('b', ['Entropy measures uncertainty in a split.']);
    expect(await search('entropy uncertainty split')).toEqual(['Entropy measures uncertainty in a split.']);
    await adminPool.query('DELETE FROM sources WHERE vault_path = $1', [`${tag}/b`]);
    expect(await search('entropy uncertainty split')).toEqual([]);
  });
});

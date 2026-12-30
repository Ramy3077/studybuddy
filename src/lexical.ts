import type pg from 'pg';
import type { RetrievedChunk } from './types.js';
import { getChunksByIds } from './retrieval.js';
import { STOPWORDS } from './providers/mockEmbeddings.js';

type Queryable = Pick<pg.Pool, 'query'>;

/** Lowercase content-word tokens with a very light suffix stemmer. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stem);
}

function stem(t: string): string {
  if (t.length > 5 && t.endsWith('ing')) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 4 && t.endsWith('ed')) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}

export interface Scored {
  index: number;
  score: number;
  matched: number; // distinct query terms found in the document
}

export interface Bm25Options {
  k1?: number;
  b?: number;
  /** Drop hits that match fewer distinct query terms than this. */
  minMatched?: number;
  /** Drop hits scoring below this fraction of the best hit. */
  minRelative?: number;
  /** Drop hits scoring below this absolute BM25 score. */
  minScore?: number;
}

/** Inverted index: which documents contain a term, and how often. */
export interface LexicalIndex {
  docLengths: number[];
  avgLen: number;
  postings: Map<string, { doc: number; tf: number }[]>;
}

export function buildIndex(docs: string[]): LexicalIndex {
  const postings: LexicalIndex['postings'] = new Map();
  const docLengths = docs.map((text, doc) => {
    const tokens = tokenize(text);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const [term, n] of tf) {
      const list = postings.get(term);
      if (list) list.push({ doc, tf: n });
      else postings.set(term, [{ doc, tf: n }]);
    }
    return tokens.length;
  });
  const avgLen = docLengths.reduce((s, n) => s + n, 0) / docs.length || 1;
  return { docLengths, avgLen, postings };
}

/**
 * Okapi BM25 over a prebuilt index; only documents sharing a term with the
 * query are touched. Returns hits best first, with weak matches removed: a hit
 * must share at least `minMatched` distinct terms with the query and clear both
 * an absolute and a relative score floor. An empty array means "nothing
 * relevant", which callers should show as nothing.
 */
export function searchIndex(query: string, index: LexicalIndex, opts: Bm25Options = {}): Scored[] {
  const { k1 = 1.4, b = 0.75, minMatched = 2, minRelative = 0.35, minScore = 1.5 } = opts;
  const N = index.docLengths.length;
  const hits = new Map<number, Scored>();
  for (const term of new Set(tokenize(query))) {
    const list = index.postings.get(term);
    if (!list) continue;
    const idf = Math.log(1 + (N - list.length + 0.5) / (list.length + 0.5));
    for (const { doc, tf } of list) {
      const h = hits.get(doc) ?? { index: doc, score: 0, matched: 0 };
      h.score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * index.docLengths[doc]!) / index.avgLen)));
      h.matched++;
      hits.set(doc, h);
    }
  }
  let best = 0;
  for (const h of hits.values()) best = Math.max(best, h.score);
  return [...hits.values()]
    .filter((s) => s.matched >= minMatched && s.score >= minScore && s.score >= best * minRelative)
    .sort((x, y) => y.score - x.score || x.index - y.index);
}

/** One-off BM25 over a list of texts. */
export function bm25Rank(query: string, docs: string[], opts: Bm25Options = {}): Scored[] {
  return searchIndex(query, buildIndex(docs), opts);
}

interface CachedIndex {
  chunkIds: string[];
  index: LexicalIndex;
}

// One index per module, kept in process memory. Least recently used goes first.
const MAX_CACHED_MODULES = 16;
const cache = new Map<string, Promise<CachedIndex>>();
/** How many times an index has been built (for tests and diagnostics). */
export const indexStats = { builds: 0 };

/**
 * Fingerprint of a module's sources. Every ingest rewrites sources.updated_at in
 * the same transaction as the chunks, so any (re-)ingest or deletion changes it.
 * Reads one short row per file, not the chunks.
 */
export async function sourcesVersion(db: Queryable, moduleId: string): Promise<string> {
  const { rows } = await db.query(
    `SELECT COALESCE(md5(string_agg(id::text || extract(epoch FROM updated_at)::text, ',' ORDER BY id)), '') AS v
       FROM sources WHERE module_id = $1`,
    [moduleId],
  );
  return rows[0].v as string;
}

async function loadIndex(db: Queryable, moduleId: string): Promise<CachedIndex> {
  indexStats.builds++;
  const { rows } = await db.query(
    `SELECT c.id, c.text FROM source_chunks c JOIN sources s ON s.id = c.source_id
      WHERE s.module_id = $1 ORDER BY s.vault_path, c.chunk_index`,
    [moduleId],
  );
  const chunks = rows as { id: string; text: string }[];
  return { chunkIds: chunks.map((c) => c.id), index: buildIndex(chunks.map((c) => c.text)) };
}

async function moduleIndex(db: Queryable, moduleId: string): Promise<CachedIndex> {
  const version = await sourcesVersion(db, moduleId);
  const key = `${moduleId}:${version}`;
  let entry = cache.get(key);
  if (!entry) {
    // Concurrent requests share one build; a failed build is not remembered.
    entry = loadIndex(db, moduleId);
    entry.catch(() => cache.delete(key));
    for (const k of cache.keys()) if (k.startsWith(`${moduleId}:`)) cache.delete(k);
  }
  cache.delete(key);
  cache.set(key, entry); // most recently used last
  if (cache.size > MAX_CACHED_MODULES) cache.delete(cache.keys().next().value!);
  return entry;
}

/** Offline lexical retrieval: BM25 over a module's chunks, with a relevance floor. */
export async function lexicalSearch(
  db: Queryable,
  queryText: string,
  opts: { moduleId: string; limit?: number },
): Promise<RetrievedChunk[]> {
  const { index, chunkIds } = await moduleIndex(db, opts.moduleId);
  const hits = searchIndex(queryText, index).slice(0, opts.limit ?? 6);
  return getChunksByIds(db, hits.map((h) => chunkIds[h.index]!));
}

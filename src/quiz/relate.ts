// How concepts relate, and where that puts them on the map. Works only from the
// module's own notes (names, key facts, linked passages), never from answers, so
// every student of a module shares one geography. See docs/memory-landscape.md.
import { tokenize } from '../lexical.js';

export interface Material {
  key: string;
  week: number | null;
  /** Name, description, key facts and the passages the concept's questions came from. */
  text: string;
}
export interface Place {
  x: number;
  y: number;
}
export interface Link {
  a: number;
  b: number;
  /** 0..1, relative to the most similar pair in the module. */
  strength: number;
  /** Words from the notes that the two share, most telling first. */
  terms: string[];
}

/** Closest two concepts may sit. One unit is roughly a hill's width. */
export const MIN_GAP = 1;
const MAX_LINKS_EACH = 3;
const MIN_LINK = 0.3;
const MAX_LINK_LENGTH = 2.3;

export interface Relations {
  /** Symmetric, 0..1, scaled so the closest pair is 1. */
  sim: number[][];
  shared: (a: number, b: number, n?: number) => string[];
}

// Fine for measuring likeness, but they explain nothing when shown to a student.
const DULL = new Set(
  ('they them tell tells like many much both every each another become becomes make makes made give gives given take takes near far few off ' +
    'answer answers good better best small large little lower higher often usually always never still even whole whether choose choosing chosen ' +
    'used uses using instead different first second next last once twice well want wants needs need left right really simple useful idea').split(' '),
);

/** TF-IDF cosine over each concept's own material. */
export function relate(items: Material[]): Relations {
  const display = new Map<string, Map<string, number>>(); // stem -> how the notes actually write it
  const docs = items.map((it) => {
    const tf = new Map<string, number>();
    for (const word of it.text.toLowerCase().replace(/\$[^$]*\$/g, ' ').split(/[^a-z]+/)) {
      if (word.length < 3) continue;
      const stem = tokenize(word)[0];
      if (!stem) continue;
      tf.set(stem, (tf.get(stem) ?? 0) + 1);
      const forms = display.get(stem) ?? new Map<string, number>();
      forms.set(word, (forms.get(word) ?? 0) + 1);
      display.set(stem, forms);
    }
    return tf;
  });
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const vecs = docs.map((d) => {
    const v = new Map<string, number>();
    let norm = 0;
    for (const [t, n] of d) {
      const w = (1 + Math.log(n)) * Math.log((items.length + 1) / df.get(t)!);
      v.set(t, w);
      norm += w * w;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [t, w] of v) v.set(t, w / norm);
    return v;
  });
  let top = 0;
  const sim = items.map(() => new Array<number>(items.length).fill(0));
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      let s = 0;
      for (const [t, w] of vecs[i]!) s += w * (vecs[j]!.get(t) ?? 0);
      sim[i]![j] = sim[j]![i] = s;
      top = Math.max(top, s);
    }
  }
  if (top > 0) for (const row of sim) for (let j = 0; j < row.length; j++) row[j]! /= top;
  const shared = (a: number, b: number, n = 3) =>
    [...vecs[a]!]
      .map(([t, w]) => ({ t, w: w * (vecs[b]!.get(t) ?? 0) }))
      .filter((x) => x.w > 0)
      .sort((x, y) => y.w - x.w || x.t.localeCompare(y.t))
      .map(({ t }) => [...display.get(t)!].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]![0])
      .filter((w) => w.length > 3 && !DULL.has(w))
      .slice(0, n);
  return { sim, shared };
}

const wanted = (sim: number) => MIN_GAP * (1.05 + 1.9 * (1 - sim));
const dist = (a: Place, b: Place) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2); // Math.hypot is many times slower, and adding topics needs millions of these

/** Lay out a whole module at once: related concepts close, unrelated ones far (stress majorisation). */
function layoutAll(items: Material[], sim: number[][]): Place[] {
  const n = items.length;
  if (n === 1) return [{ x: 0, y: 0 }];
  // Deterministic start: a spiral in the order the module teaches things.
  const order = items.map((_, i) => i).sort((a, b) => (items[a]!.week ?? 1e9) - (items[b]!.week ?? 1e9) || (items[a]!.key < items[b]!.key ? -1 : 1));
  const pos: Place[] = new Array(n);
  order.forEach((i, k) => {
    const r = Math.sqrt(k + 0.5);
    pos[i] = { x: r * Math.cos(k * 2.39996), y: r * Math.sin(k * 2.39996) };
  });
  for (let iter = 0; iter < 300; iter++) {
    const next = pos.map((p, i) => {
      let x = 0;
      let y = 0;
      let w = 0;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const want = wanted(sim[i]![j]!);
        const d = Math.max(1e-6, dist(p, pos[j]!));
        const wij = 1 / (want * want);
        x += wij * (pos[j]!.x + (want * (p.x - pos[j]!.x)) / d);
        y += wij * (pos[j]!.y + (want * (p.y - pos[j]!.y)) / d);
        w += wij;
      }
      return { x: x / w, y: y / w };
    });
    next.forEach((p, i) => (pos[i] = p));
  }
  // Push apart anything still too close.
  for (let iter = 0; iter < 400; iter++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = dist(pos[i]!, pos[j]!);
        if (d >= MIN_GAP) continue;
        moved = true;
        const a = d > 1e-6 ? Math.atan2(pos[j]!.y - pos[i]!.y, pos[j]!.x - pos[i]!.x) : i + j;
        const push = (MIN_GAP * 1.001 - d) / 2;
        pos[i]!.x -= Math.cos(a) * push;
        pos[i]!.y -= Math.sin(a) * push;
        pos[j]!.x += Math.cos(a) * push;
        pos[j]!.y += Math.sin(a) * push;
      }
    }
    if (!moved) break;
  }
  // Distances fix the shape but not which way up it is. Lay it wide, with the early weeks in the west.
  const cx = pos.reduce((s, p) => s + p.x, 0) / n;
  const cy = pos.reduce((s, p) => s + p.y, 0) / n;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const p of pos) {
    xx += (p.x - cx) ** 2;
    yy += (p.y - cy) ** 2;
    xy += (p.x - cx) * (p.y - cy);
  }
  const a = -0.5 * Math.atan2(2 * xy, xx - yy);
  let out = pos.map((p) => ({
    x: (p.x - cx) * Math.cos(a) - (p.y - cy) * Math.sin(a),
    y: (p.x - cx) * Math.sin(a) + (p.y - cy) * Math.cos(a),
  }));
  const lean = out.reduce((s, p, i) => s + p.x * (items[i]!.week ?? 0), 0) - (out.reduce((s, p) => s + p.x, 0) * items.reduce((s, it) => s + (it.week ?? 0), 0)) / n;
  if (lean < 0) out = out.map((p) => ({ x: -p.x, y: -p.y }));
  return out;
}

/** Find a spot for one new concept without moving anything. `anchors` pull; `taken` only keep their distance. */
function placeOne(sims: { at: Place; sim: number }[], taken: Place[]): Place {
  const all = [...sims.map((s) => s.at), ...taken];
  const xs = all.map((p) => p.x);
  const ys = all.map((p) => p.y);
  let best: Place = { x: 0, y: 0 };
  let bestStress = Infinity;
  const pad = 1.6 * MIN_GAP;
  for (let y = Math.min(...ys) - pad; y <= Math.max(...ys) + pad; y += 0.1) {
    for (let x = Math.min(...xs) - pad; x <= Math.max(...xs) + pad; x += 0.1) {
      const p = { x, y };
      if (all.some((q) => dist(p, q) < MIN_GAP)) continue;
      let stress = 0;
      for (const s of sims) {
        const want = wanted(s.sim);
        stress += ((dist(p, s.at) - want) / want) ** 2;
      }
      if (stress < bestStress - 1e-9) {
        bestStress = stress;
        best = p;
      }
    }
  }
  return best;
}

/**
 * A place for every concept. Known places are returned untouched. `retired` are places of concepts that no
 * longer exist: kept clear, in case they come back.
 */
export function placeAll(items: Material[], sim: number[][], known: Map<string, Place>): Map<string, Place> {
  const out = new Map<string, Place>();
  items.forEach((it) => {
    const p = known.get(it.key);
    if (p) out.set(it.key, p);
  });
  if (!items.length) return out;
  if (out.size === 0) {
    const retired = [...known.values()];
    const fresh = layoutAll(items, sim);
    // A whole new module body on top of retired places: start clear of them, to the east.
    const shift = retired.length ? Math.max(...retired.map((p) => p.x)) + 2 * MIN_GAP - Math.min(...fresh.map((p) => p.x)) : 0;
    items.forEach((it, i) => out.set(it.key, { x: fresh[i]!.x + shift, y: fresh[i]!.y }));
    return out;
  }
  const retired = [...known].filter(([k]) => !out.has(k)).map(([, p]) => p);
  // Best-connected newcomers first, so each lands next to something it belongs with.
  const waiting = items.map((it, i) => ({ it, i })).filter(({ it }) => !out.has(it.key));
  while (waiting.length) {
    const score = (i: number) => Math.max(...items.map((o, j) => (j !== i && out.has(o.key) ? sim[i]![j]! : 0)));
    waiting.sort((a, b) => score(b.i) - score(a.i) || (a.it.key < b.it.key ? -1 : 1));
    const { it, i } = waiting.shift()!;
    const anchors = items.flatMap((o, j) => (out.has(o.key) ? [{ at: out.get(o.key)!, sim: sim[i]![j]! }] : []));
    out.set(it.key, placeOne(anchors, retired));
  }
  return out;
}

/** Which neighbours get a land bridge: each concept's closest relations, when they are actually nearby. */
export function linksBetween(rel: Relations, places: Place[]): Link[] {
  const n = places.length;
  const seen = new Set<string>();
  const out: Link[] = [];
  for (let i = 0; i < n; i++) {
    const near = rel.sim[i]!
      .map((s, j) => ({ s, j }))
      .filter(({ s, j }) => j !== i && s >= MIN_LINK && dist(places[i]!, places[j]!) <= MAX_LINK_LENGTH)
      .sort((x, y) => y.s - x.s || x.j - y.j)
      .slice(0, MAX_LINKS_EACH);
    for (const { s, j } of near) {
      const [a, b] = i < j ? [i, j] : [j, i];
      const key = `${a}:${b}`;
      if (seen.has(key)) continue;
      // Not through somebody else's hill.
      const A = places[a]!;
      const B = places[b]!;
      const len2 = (B.x - A.x) ** 2 + (B.y - A.y) ** 2;
      const blocked = places.some((p, k) => {
        if (k === a || k === b) return false;
        const t = ((p.x - A.x) * (B.x - A.x) + (p.y - A.y) * (B.y - A.y)) / len2;
        return t > 0.1 && t < 0.9 && Math.hypot(p.x - A.x - t * (B.x - A.x), p.y - A.y - t * (B.y - A.y)) < 0.5 * MIN_GAP;
      });
      if (blocked) continue;
      seen.add(key);
      out.push({ a, b, strength: Math.round(s * 1000) / 1000, terms: rel.shared(a, b) });
    }
  }
  return out;
}

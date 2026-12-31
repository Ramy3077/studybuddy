// Getting an atlas in and out: its own JSON file, and lists pasted or exported from elsewhere.
import { APART, findPlace } from './place.js';
import { DEFAULT_REGION, DEFAULT_TITLE, FORMAT, LIMITS, newId, type Thing, type Visit, type World } from './types.js';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const tidy = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max).trim() : '');
export const tidyDetail = (v: unknown) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, LIMITS.detail).trim() : '');
/** Year 2000 to 2100. A time later than now is kept: it is this device's clock that may be wrong, and the model waits for it. */
const isTime = (v: unknown): v is number => typeof v === 'number' && v > 946_684_800_000 && v < 4_102_444_800_000;

/** Further out than a full atlas ever reaches. Two things at opposite ends of the world would leave a map of nothing. */
const FAR = 60;

export class ImportError extends Error {}

export interface Reading {
  world: World;
  /** Entries that could not be read and were left out. */
  dropped: number;
}

/** Reads a saved atlas, trusting nothing in it. Entries that make no sense are left out and counted. */
export function readWorld(data: unknown, now: number): Reading {
  if (!isObject(data) || data.format !== FORMAT || !Array.isArray(data.things)) throw new ImportError('That is not a Memory Landscape file.');
  if (typeof data.version !== 'number' || data.version > 1) throw new ImportError('That file was made by a newer version of Memory Landscape.');
  const things: Thing[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const raw of data.things) {
    const name = isObject(raw) ? tidy(raw.name, LIMITS.name) : '';
    if (!isObject(raw) || !name || things.length >= LIMITS.things) {
      dropped++;
      continue;
    }
    const id = typeof raw.id === 'string' && /^[\w-]{1,64}$/.test(raw.id) ? raw.id : newId();
    if (seen.has(id)) {
      dropped++;
      continue;
    }
    seen.add(id);
    const visits = (Array.isArray(raw.visits) ? raw.visits : [])
      .filter((v): v is Visit => Array.isArray(v) && isTime(v[0]) && (v[1] === 0 || v[1] === 1))
      .map((v): Visit => [v[0], v[1]])
      .sort((a, b) => a[0] - b[0])
      .slice(-LIMITS.visits);
    const created = Math.min(isTime(raw.created) ? raw.created : now, visits[0]?.[0] ?? Infinity);
    const region = tidy(raw.region, LIMITS.region) || DEFAULT_REGION;
    const at = { x: raw.x, y: raw.y };
    const fits = (p: typeof at): p is { x: number; y: number } =>
      typeof p.x === 'number' && typeof p.y === 'number' && Math.abs(p.x) < FAR && Math.abs(p.y) < FAR && things.every((t) => Math.hypot(t.x - (p.x as number), t.y - (p.y as number)) >= APART * 0.95);
    const spot = fits(at) ? { x: at.x, y: at.y } : findPlace(things, region);
    things.push({ id, name, detail: tidyDetail(raw.detail), region, x: spot.x, y: spot.y, created, visits });
  }
  return { world: { format: FORMAT, version: 1, title: tidy(data.title, LIMITS.title) || DEFAULT_TITLE, things }, dropped };
}

export const writeWorld = (w: World) => JSON.stringify(w, null, 1);

export interface Merge {
  world: World;
  added: number;
  /** Things already here that gained visits from the other copy. */
  updated: number;
  /** Left out because the atlas is full. */
  full: number;
  /** Things worded differently in the other copy. The wording here is kept, and the person is told. */
  differ: number;
  /** Things that stand on another island in the other copy. They stay where they are here, and the person is told. */
  elsewhere: { name: string; here: string; there: string }[];
}

/**
 * Adds another copy to this one. Nothing already here is lost, moved or renamed: the same thing in both copies ends
 * up with the visits of both. So bringing in the same file twice changes nothing.
 */
export function mergeWorlds(mine: World, theirs: World): Merge {
  const things = mine.things.map((t) => ({ ...t }));
  const byId = new Map(things.map((t) => [t.id, t]));
  let added = 0;
  let updated = 0;
  let full = 0;
  let differ = 0;
  const elsewhere: Merge['elsewhere'] = [];
  for (const t of theirs.things) {
    const old = byId.get(t.id);
    if (old) {
      if (old.name !== t.name || old.detail !== t.detail) differ++;
      if (old.region.toLowerCase() !== t.region.toLowerCase()) elsewhere.push({ name: old.name, here: old.region, there: t.region });
      const known = new Set(old.visits.map((v) => v[0]));
      const fresh = t.visits.filter((v) => !known.has(v[0]));
      if (!fresh.length) continue;
      old.visits = [...old.visits, ...fresh].sort((a, b) => a[0] - b[0]).slice(-LIMITS.visits);
      old.created = Math.min(old.created, t.created);
      updated++;
    } else if (things.length >= LIMITS.things) full++;
    else {
      const clash = things.some((p) => Math.hypot(p.x - t.x, p.y - t.y) < (p.region === t.region ? APART * 0.95 : 1.4));
      const copy = { ...t, ...(clash ? findPlace(things, t.region) : {}) };
      things.push(copy);
      byId.set(copy.id, copy);
      added++;
    }
  }
  return { world: { ...mine, title: mine.things.length ? mine.title : theirs.title, things }, added, updated, full, differ, elsewhere };
}

/** Takes one import back out of the atlas as it is now, leaving everything done since. */
export function unmerge(world: World, before: World, theirs: World): World {
  const had = new Map(before.things.map((t) => [t.id, new Set(t.visits.map((v) => v[0]))]));
  const came = new Map(theirs.things.map((t) => [t.id, new Set(t.visits.map((v) => v[0]))]));
  const things = world.things.flatMap((t) => {
    const theirVisits = came.get(t.id);
    if (!theirVisits) return [t];
    const mine = had.get(t.id);
    const visits = t.visits.filter(([at]) => !theirVisits.has(at) || mine?.has(at));
    return mine || visits.length ? [{ ...t, visits, created: before.things.find((q) => q.id === t.id)?.created ?? t.created }] : [];
  });
  return { ...world, title: !before.things.length && world.title === theirs.title ? before.title : world.title, things };
}

/** What bringing in another copy did, and what of it was not taken over, in words. */
export function told(r: Merge, unusable: number): string {
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const did = [r.added && `${n(r.added, 'thing')} added`, r.updated && `${r.updated} brought up to date`].filter(Boolean).join(' and ');
  const said = [did || (r.differ || r.elsewhere.length ? 'Nothing new in that copy, but it is not the same as this one' : 'Everything in that copy was already here')];
  const left = unusable + r.full;
  if (left) said.push(`${n(left, 'entry', 'entries')} could not be used`);
  const [one] = r.elsewhere;
  if (one && r.elsewhere.length === 1) said.push(`${one.name} is on “${one.there}” there. It stays on “${one.here}” here`);
  else if (one) said.push(`${r.elsewhere.length} things are on other islands there. Here they stay where they are`);
  if (r.differ) said.push(`${n(r.differ, 'thing')} ${r.differ === 1 ? 'is' : 'are'} worded differently there. The wording here was kept, so do not throw that copy away yet`);
  return `${said.join('. ')}.`;
}

/** Puts one thing back where it stood, unless something else stands there by now. */
export function restore(world: World, t: Thing, index: number): World {
  if (world.things.some((q) => q.id === t.id) || world.things.length >= LIMITS.things) return world;
  const clash = world.things.some((p) => Math.hypot(p.x - t.x, p.y - t.y) < APART * 0.95);
  const things = [...world.things];
  things.splice(index, 0, clash ? { ...t, ...findPlace(things, t.region) } : t);
  return { ...world, things };
}

/** One row of comma-separated values, with the usual double-quote rules. */
function csvRows(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && !cell.trim()) {
      quoted = true;
      cell = '';
    } else if (c === ',' || c === '\n') {
      rows.at(-1)!.push(cell);
      cell = '';
      if (c === '\n') rows.push([]);
    } else cell += c;
  }
  rows.at(-1)!.push(cell);
  return rows;
}

export interface Line {
  name: string;
  detail: string;
}

/** Splits one line into what is asked and what should come to mind. */
function splitLine(line: string): Line {
  for (const mark of [/\t+/, /\s+=\s+/, /\s+[–—]\s+/, /\s+-\s+/, /\s*;\s*/, /:\s+/, /\s*=\s*/]) {
    const m = mark.exec(line);
    if (m && m.index > 0 && m.index + m[0].length < line.length) return { name: line.slice(0, m.index), detail: line.slice(m.index + m[0].length) };
  }
  return { name: line, detail: '' };
}

/** A list, one thing per line: "name = what to remember". Also takes tabs, dashes, colons, and .csv files. */
export function readList(text: string, csv = false): Line[] {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = csv
    ? csvRows(clean).map((r) => ({ name: r[0] ?? '', detail: r.slice(1).filter((c) => c.trim()).join('\n') }))
    : clean.split('\n').filter((l) => l.trim() && !/^#(separator|html|tags|columns|notetype|deck|guid)\b/i.test(l)).map((l) => splitLine(l.trim()));
  return lines
    .map((l) => (tidy(l.name, Infinity).length > LIMITS.name ? { name: `${tidy(l.name, LIMITS.name - 1)}…`, detail: `${l.name}\n${l.detail}` } : l)) // too long for the map: the whole of it is kept below
    .map((l) => ({ name: tidy(l.name, LIMITS.name), detail: tidyDetail(l.detail) }))
    .filter((l) => l.name);
}

/** The island as it is already written, if there is one: "Work" and "work" are the same. */
const islandFor = (things: Thing[], typed: string) => {
  const name = tidy(typed, LIMITS.region) || DEFAULT_REGION;
  return things.find((t) => t.region.toLowerCase() === name.toLowerCase())?.region ?? name;
};

/** Puts one thing on another island, with everything known about it. It becomes that island's newest, so that a ridge joins it. */
export function moveThing(world: World, id: string, region: string): World {
  const t = world.things.find((q) => q.id === id);
  const rest = world.things.filter((q) => q.id !== id);
  const where = islandFor(rest, region);
  if (!t || t.region === where) return world;
  return { ...world, things: [...rest, { ...t, region: where, ...findPlace(rest, where) }] };
}

/** Puts new things on the map. Returns the ones that fitted. */
export function addThings(world: World, lines: Line[], region: string, now: number): { world: World; added: Thing[] } {
  const things = [...world.things];
  const added: Thing[] = [];
  const where = islandFor(things, region);
  for (const l of lines) {
    if (things.length >= LIMITS.things) break;
    const t: Thing = { id: newId(), name: l.name, detail: l.detail, region: where, ...findPlace(things, where), created: now, visits: [] };
    things.push(t);
    added.push(t);
  }
  return { world: { ...world, things }, added };
}

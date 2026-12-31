import { describe, expect, it } from 'vitest';
import { DAMAGED, KEY, Store, type Box } from '../src/world/store.js';
import { recallNow } from '../src/model/track.js';
import { addThings, ImportError, mergeWorlds, moveThing, readList, readWorld, restore, told, unmerge, writeWorld } from '../src/world/transfer.js';
import { emptyWorld, FORMAT, LIMITS, type World } from '../src/world/types.js';

const NOW = Date.UTC(2027, 0, 10, 12);
const DAY = 86_400_000;
class FakeBox implements Box {
  data = new Map<string, string>();
  room = Infinity;
  getItem = (k: string) => this.data.get(k) ?? null;
  setItem = (k: string, v: string) => {
    if (v.length > this.room) throw new DOMException('full', 'QuotaExceededError');
    this.data.set(k, v);
  };
  removeItem = (k: string) => void this.data.delete(k);
}
const open = (box: Box | null) => new Store(box, () => NOW);
const add = (name: string, region = 'r') => (w: World) => addThings(w, [{ name, detail: `about ${name}` }], region, NOW).world;
const world = (...names: string[]) => names.reduce((w, n) => add(n)(w), emptyWorld());

describe('storage', () => {
  it('starts with nothing, keeps what is added, and gives back exactly that', () => {
    const box = new FakeBox();
    expect(open(box).load()).toBeNull();
    const w = open(box).update(add('Ada'));
    expect(open(box).load()).toEqual(w);
  });
  it('two open tabs add to each other', () => {
    const box = new FakeBox();
    const [a, b] = [open(box), open(box)];
    a.update(add('one'));
    b.load();
    a.update(add('two'));
    b.update(add('three'));
    expect(a.load()!.things.map((t) => t.name)).toEqual(['one', 'two', 'three']);
  });
  it('says so when the browser will not save, keeps the change for now, and recovers', () => {
    const box = new FakeBox();
    const s = open(box);
    s.update(add('kept'));
    box.room = 10;
    s.update(add('not saved'));
    expect(s.failed).toBe(true);
    expect(s.load()!.things).toHaveLength(2);
    expect(open(box).load()!.things).toHaveLength(1);
    box.room = Infinity;
    s.update(add('third'));
    expect(s.failed).toBe(false);
    expect(open(box).load()!.things).toHaveLength(3);
  });
  it('works for the visit when there is no storage at all', () => {
    const s = open(null);
    s.update(add('a'));
    s.update(add('b'));
    expect(s.failed).toBe(true);
    expect(s.load()!.things).toHaveLength(2);
  });
  it('sets a damaged atlas aside before anything can be written over it', () => {
    const box = new FakeBox();
    box.data.set(KEY, '{"format":"memory-landscape","things":[{"na');
    const s = open(box);
    expect(s.load()).toBeNull();
    s.update(add('new'));
    expect(s.damaged()).toContain('"na');
    expect(box.data.get(DAMAGED)).toBe('{"format":"memory-landscape","things":[{"na');
  });
  it('does not write over a damaged atlas it had no room to set aside', () => {
    const box = new FakeBox();
    box.data.set(KEY, 'x'.repeat(50));
    box.room = 10;
    const s = open(box);
    s.load();
    s.update(add('new'));
    expect(s.failed).toBe(true);
    expect(box.data.get(KEY)).toBe('x'.repeat(50));
  });
  it('a damaged entry is left out, the rest is read, and the original is set aside', () => {
    const box = new FakeBox();
    const w = world('a', 'b');
    box.data.set(KEY, JSON.stringify({ ...w, things: [w.things[0], { nonsense: true }, w.things[1]] }));
    const s = open(box);
    expect(s.load()!.things).toHaveLength(2);
    expect(s.damaged()).toContain('nonsense');
  });
});

describe('saving a file and bringing it back', () => {
  const mine = world('a', 'b', 'c');
  it('gives back the same atlas', () => expect(readWorld(JSON.parse(writeWorld(mine)), NOW)).toEqual({ world: mine, dropped: 0 }));
  it('bringing in the same file twice changes nothing', () => {
    const r = mergeWorlds(mine, mine);
    expect([r.added, r.updated, r.world.things]).toEqual([0, 0, mine.things]);
  });
  it('joins the visits of two devices, and loses none', () => {
    const at = (ds: number[]) => ({ ...mine, things: mine.things.map((t, i) => (i ? t : { ...t, created: NOW - 9 * DAY, visits: ds.map((d): [number, 0 | 1] => [NOW - d * DAY, 1]) })) });
    const r = mergeWorlds(at([5, 2]), at([5, 3]));
    expect(r.updated).toBe(1);
    expect(r.world.things[0]!.visits.map(([t]) => (NOW - t) / DAY)).toEqual([5, 3, 2]);
  });
  it('moves nobody already here, and finds room for newcomers standing in the same spot', () => {
    const theirs = world('x', 'y'); // both atlases start at the same place
    const r = mergeWorlds(mine, theirs);
    expect(r.added).toBe(2);
    expect(r.world.things.slice(0, 3)).toEqual(mine.things);
    for (const [i, a] of r.world.things.entries()) for (const b of r.world.things.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.6);
  });
  it('takes the name of the other atlas only when this one is empty', () => {
    const named = { ...mine, title: 'Theirs' };
    expect(mergeWorlds(emptyWorld(), named).world.title).toBe('Theirs');
    expect(mergeWorlds({ ...mine, title: 'Mine' }, named).world.title).toBe('Mine');
  });
  it.each([null, 3, [], {}, { format: 'other', things: [] }, { format: FORMAT, version: 1 }, { format: FORMAT, version: 2, things: [] }])('refuses %j', (data) => expect(() => readWorld(data, NOW)).toThrow(ImportError));
  it('trusts nothing inside: lengths, times, places, results and doubles are all checked', () => {
    const t = mine.things[0]!;
    const { world: w, dropped } = readWorld(
      {
        format: FORMAT,
        version: 1,
        title: 7,
        things: [
          { ...t, name: 'n'.repeat(500), detail: 5, x: NaN, y: 1e9, created: 'yesterday', visits: [[NOW - DAY, 1], [NOW - 2 * DAY, 0], [NOW + 9 * DAY, 1], [NOW, 2], 'x', [NaN, 1]] },
          { ...t, name: 'twin' },
          { ...t, id: '<img src=x>', name: ' <b>bold</b> ', region: '' },
          { ...t, id: 'q', name: '   ' },
          null,
        ],
      },
      NOW,
    );
    expect(dropped).toBe(3);
    expect(w.things).toHaveLength(2);
    const [a, b] = w.things as [World['things'][0], World['things'][0]];
    expect(a.name).toHaveLength(LIMITS.name);
    expect(a.detail).toBe('');
    expect(a.visits).toEqual([[NOW - 2 * DAY, 0], [NOW - DAY, 1], [NOW + 9 * DAY, 1]]); // a wrong clock, not a wrong visit: kept, and the model waits for it
    expect(a.created).toBe(NOW - 2 * DAY);
    expect(Number.isFinite(a.x) && Math.abs(a.y) < 60).toBe(true);
    expect(b.name).toBe('<b>bold</b>'); // kept as text; the screen never treats it as anything else
    expect(b.id).toMatch(/^[a-z0-9]+$/);
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.6);
  });
  it('stops at a full atlas and says how many did not fit', () => {
    const lines = Array.from({ length: LIMITS.things + 5 }, (_, i) => ({ name: `t${i}`, detail: '' }));
    const full = lines.slice(0, LIMITS.things).map((l, i) => ({ id: `i${i}`, ...l, region: 'r', x: (i % 40) * 2, y: Math.floor(i / 40) * 2, created: NOW, visits: [] }));
    const w = { ...emptyWorld(), things: full };
    expect(addThings(w, lines, 'r', NOW).added).toHaveLength(0);
    expect(mergeWorlds(w, world('late')).full).toBe(1);
  });
});

describe('bringing in a list', () => {
  it.each([
    ['obrigado = thank you', 'obrigado', 'thank you'],
    ['obrigado\tthank you', 'obrigado', 'thank you'],
    ['Sam - keeps bees', 'Sam', 'keeps bees'],
    ['Sam – keeps bees', 'Sam', 'keeps bees'],
    ['Sam: keeps bees', 'Sam', 'keeps bees'],
    ['Caro-Kann', 'Caro-Kann', ''],
    ['x=1', 'x', '1'],
    ['Look at 10:30', 'Look at 10:30', ''],
  ])('%s', (line, name, detail) => expect(readList(line)).toEqual([{ name, detail }]));
  it('skips blank lines and the header lines other flashcard apps write', () => expect(readList('#separator:tab\r\n#html:true\r\n\r\na\tb\r\n  \r\nc\td\n')).toEqual([{ name: 'a', detail: 'b' }, { name: 'c', detail: 'd' }]));
  it('reads .csv with quotes, commas and line breaks inside', () => expect(readList('a,"b, ""c""\nd"\n"e",f,g\n', true)).toEqual([{ name: 'a', detail: 'b, "c"\nd' }, { name: 'e', detail: 'f\ng' }]));
  it('puts "Work" and "work" on one island', () => {
    const w = add('b', ' work ')(add('a', 'Work')(emptyWorld()));
    expect(new Set(w.things.map((t) => t.region))).toEqual(new Set(['Work']));
  });
});

describe('nothing a person did is lost', () => {
  it('moving a thing to another island keeps everything known about it, and moves nothing else', () => {
    let w = addThings(world('a', 'b', 'c'), [{ name: 'd', detail: '' }], 'Work', NOW).world;
    w = { ...w, things: w.things.map((t) => (t.name === 'b' ? { ...t, visits: [[NOW, 1]], created: NOW - DAY } : t)) };
    const { x, y, region, ...kept } = w.things[1]!;
    const moved = moveThing(w, kept.id, ' work ');
    const b = moved.things.at(-1)!;
    expect(b).toMatchObject({ ...kept, region: 'Work' });
    expect([b.x, b.y]).not.toEqual([x, y]);
    const d = w.things[3]!;
    expect(Math.hypot(b.x - d.x, b.y - d.y)).toBeLessThan(1.12); // beside what is already there
    expect(moved.things.slice(0, 3)).toEqual(w.things.filter((t) => t.id !== kept.id));
    expect(moveThing(w, kept.id, region)).toBe(w);
    expect(moveThing(w, 'nobody', 'Work')).toBe(w);
  });
  it('a clock that jumps back hides later visits but never deletes them', () => {
    const box = new FakeBox();
    open(box).update((w) => {
      const next = add('Ada')(w);
      next.things[0]!.visits.push([NOW - 5 * DAY, 1], [NOW - DAY, 1]);
      return next;
    });
    const wrong = new Store(box, () => NOW - 400 * DAY); // a flat battery, say
    expect(recallNow(wrong.load()!.things[0]!, NOW - 400 * DAY).mean).toBeCloseTo(recallNow(world('x').things[0]!, NOW).mean, 6);
    wrong.update((w) => ({ ...w, title: 'Changed meanwhile' }));
    expect(open(box).load()!.things[0]!.visits).toEqual([[NOW - 5 * DAY, 1], [NOW - DAY, 1]]);
  });
  it('a tab that could not save takes in what another tab saved before it writes again', () => {
    const box = new FakeBox();
    const [a, b] = [open(box), open(box)];
    a.update(add('one'));
    a.update(add('two'));
    b.load();
    box.room = 0;
    a.update((w) => ({ ...add('while full')(w), things: add('while full')(w).things.filter((t) => t.name !== 'two') }));
    expect(a.failed).toBe(true);
    box.room = Infinity;
    b.update(add('other tab'));
    a.update(add('later'));
    expect(a.failed).toBe(false);
    expect(open(box).load()!.things.map((t) => t.name).sort()).toEqual(['later', 'one', 'other tab', 'while full']); // and what this tab removed stays removed
  });
  it('taking back an import or a removal leaves everything done since', () => {
    const before = world('mine', 'both');
    const theirs: World = { ...world('new'), things: [...world('new').things, { ...before.things[1]!, visits: [[NOW - DAY, 1]] }] };
    let w = add('since')(mergeWorlds(before, theirs).world);
    w = { ...w, things: w.things.map((t) => (t.name === 'both' ? { ...t, visits: [...t.visits, [NOW, 0]] } : t)) };
    const back = unmerge(w, before, theirs);
    expect(back.things.map((t) => [t.name, t.visits])).toEqual([['mine', []], ['both', [[NOW, 0]]], ['since', []]]);
    const [first, ...rest] = before.things;
    const again = restore(add('since')({ ...before, things: rest }), first!, 0);
    expect(again.things.map((t) => t.name)).toEqual(['mine', 'both', 'since']);
    expect(restore(again, first!, 0)).toBe(again);
  });
  it('says when the other copy is worded differently, and keeps this one', () => {
    const w = world('Ada');
    const m = mergeWorlds(w, { ...w, things: [{ ...w.things[0]!, detail: 'changed on the phone' }] });
    expect([m.differ, m.world.things[0]!.detail]).toEqual([1, 'about Ada']);
  });
  it('says which island a thing stays on when the other copy has it elsewhere', () => {
    const w = world('Ada', 'Bo');
    const there = { ...w, things: w.things.map((t) => ({ ...t, region: 'Work' })) };
    const one = mergeWorlds(w, { ...w, things: [there.things[0]!] });
    expect(one.world.things).toEqual(w.things);
    expect(told(one, 0)).toBe('Nothing new in that copy, but it is not the same as this one. Ada is on “Work” there. It stays on “r” here.');
    expect(told(mergeWorlds(w, there), 0)).toMatch(/2 things are on other islands there\. Here they stay where they are\.$/);
    expect(told(mergeWorlds(w, w), 0)).toBe('Everything in that copy was already here.');
    expect(told(mergeWorlds(there, { ...there, things: there.things.map((t) => ({ ...t, region: 'work' })) }), 0)).toBe('Everything in that copy was already here.');
  });
  it('knows whether anything is kept, and asks for a copy once a week at most', () => {
    let now = NOW;
    const box = new FakeBox();
    const s = new Store(box, () => now);
    expect([s.works(), new Store(null).works(), s.copyDue()]).toEqual([true, false, true]);
    s.copied();
    now += 6 * DAY;
    expect(s.copyDue()).toBe(false);
    now += 2 * DAY;
    expect(s.copyDue()).toBe(true);
    box.room = 0;
    expect(s.works()).toBe(false);
  });
  it('a line too long for the map keeps all its words', () => {
    const line = 'word '.repeat(60).trim();
    const [l] = readList(line);
    expect(l!.name.length).toBeLessThanOrEqual(LIMITS.name);
    expect(l!.detail).toBe(line);
  });
});

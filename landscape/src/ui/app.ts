// The one screen: a map, the words in its margin, and a slip of paper laid on it when something is asked or told.
import { elevation, LandField, NOTHING, type Ridge } from '../land/field.js';
import { lightAt } from '../land/light.js';
import { LandView } from '../land/view.js';
import { AHEAD_DAYS, DAY, figure, FIRM, invitation, lastSeen, planRound, readTrack, recallNow, recallTrack, REST, reviewsOf, SEA, words, type Point, type Reading, type Round } from '../model/track.js';
import { exampleWorld } from '../world/example.js';
import { ridges } from '../world/place.js';
import { Store, type Box } from '../world/store.js';
import { addThings, ImportError, mergeWorlds, moveThing, readList, readWorld, restore, tidy, tidyDetail, told, unmerge, writeWorld, type Line } from '../world/transfer.js';
import { DEFAULT_REGION, DEFAULT_TITLE, emptyWorld, LIMITS, type Thing, type World } from '../world/types.js';
import { copyOut, keepThroughReload } from './copy.js';
import { ago, count, h, hence } from './dom.js';

const LIGHT_KEY = 'memory-landscape-light';
const LIGHTS: [string, string, number | null][] = [
  ['clock', 'By the clock', null],
  ['morning', 'Morning', 7],
  ['day', 'Day', 12],
  ['evening', 'Evening', 19.5],
  ['night', 'Night', 23],
];
type Level = 'firm' | 'low' | 'under' | 'none';
const levelOf = (e: Reading | null): Level => (!e ? 'none' : e.mean >= FIRM ? 'firm' : e.mean >= SEA ? 'low' : 'under');
const LEVEL_WORDS: Record<Level, string> = { firm: 'on firm ground', low: 'wearing down', under: 'under water', none: 'not written down yet' };
/** How little is known: the width of the 80% range. None at 25 points or less, full at 85. */
const unsureOf = (e: Reading | null) => (e ? Math.max(0, Math.min(1, (e.high - e.low - 0.25) / 0.6)) : 0);

interface Name {
  thing: Thing;
  el: HTMLButtonElement;
  word: HTMLElement;
  look: string;
  level: Level;
  w: number;
  h: number;
}
interface Session {
  ids: string[];
  at: number;
  had: number;
  round: boolean;
}

/** A copy taken as text, not a list that happens to begin with a bracket. */
const isCopy = (text: string) => /^\s*\{[^]*"things"/.test(text);
const whyNot = (e: unknown) => (e instanceof ImportError ? e.message : 'That could not be read.');
/** The date here, not in Greenwich. */
const today = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

/** The button at the foot of a form, or Enter in one of its lines. Not a real form: a sandboxed frame may refuse to submit one. */
const onDone = (form: HTMLElement, done: () => void) => {
  form.querySelector('[data-done]')!.addEventListener('click', done);
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || !(e.target as HTMLElement).matches('input')) return;
    e.preventDefault();
    done();
  });
};

export class App {
  private store: Store;
  private example = false;
  private world: World;
  private now = Date.now();
  private tracks = new Map<string, { key: string; track: Point[] }>();
  private round: Round = planRound([], 0);
  /** Days from today shown on the map. */
  private offset = 0;
  private view: LandView | null = null;
  private field: LandField | null = null;
  private fieldKey = '';
  private cur = new Map<string, { h: number; m: number }>();
  private goalH: number[] = [];
  private goalM: number[] = [];
  private goalGhost: (number | null)[] = [];
  private ghostOn = 0;
  private settled = false;
  private rate = 9;
  private names: Name[] = [];
  private regions: { el: HTMLElement; x: number; z: number; w: number }[] = [];
  private session: Session | null = null;
  private before: Map<string, number> | null = null;
  private picked: string | null = null;
  private intro: { start: number; stage: number } | null = null;
  private slip: HTMLElement | null = null;
  private back: HTMLElement | null = null;
  private noteTimer = 0;
  private boxes: [number, number, number, number][] = [];
  private boxesAt = -1000;
  private lastRegion = '';
  /** What was typed and not yet put on the map, kept if the slip is closed. */
  private draft = { name: '', detail: '', list: '' };
  private still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private hour = Number(new URLSearchParams(location.search).get('hour') ?? NaN);

  private sheet = h('div', { class: 'sheet' });
  private canvas = h('canvas', { 'aria-hidden': 'true' });
  private labels = h('div', { class: 'names', role: 'group', 'aria-label': 'Places on the map. Arrow keys move between them.' });
  private sample = h('p', { class: 'sample' }, 'An example. None of this is yours.');
  private title = h('h1');
  private say = h('p', { class: 'say', role: 'status' });
  private actions = h('div', { class: 'do' });
  private range = h('input', { type: 'range', min: 0, max: AHEAD_DAYS, step: 0.5, value: 0, 'aria-label': 'Move through time', onInput: () => this.scrub(Number(this.range.value)) });
  private bars = h('div', { class: 'bars' });
  private ticks = h('div');
  private hand = h('div', { class: 'hand' });
  private glass = h('div', { class: 'glass' });
  private whole = h('button', { type: 'button', class: 'whole', hidden: true, onClick: () => this.goHome() }, 'Whole map');

  constructor(
    private root: HTMLElement,
    box: Box | null,
  ) {
    this.store = new Store(box);
    keepThroughReload(this.draft);
    const saved = this.store.load();
    this.example = !saved?.things.length;
    this.world = this.example ? exampleWorld(this.now) : saved!;
    this.build();
    this.adopt();
    this.placeLight();
    if (this.example) this.begin();
    else {
      this.goHome(0);
      this.arrive();
    }
    if (this.store.damaged()) this.tellDamaged();
    addEventListener('storage', (e) => {
      if (e.key !== null && e.key !== 'memory-landscape') return;
      const w = this.store.load();
      if (this.example || this.session || !w) return; // a visit under way is not interrupted: its answer is added to the latest copy
      this.world = w;
      this.adopt();
    });
    addEventListener('beforeunload', (e) => {
      if (this.store.failed && !this.example) e.preventDefault();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || Date.now() - this.now < 600_000 || this.session) return;
      this.now = Date.now(); // left open since this morning: the sea has moved
      this.placeLight();
      this.adopt();
    });
  }

  /* ============================ the screen ============================ */
  private build() {
    const time = h('div', { class: 'time' }, this.range, this.bars, this.ticks, this.hand);
    const margin = h(
      'nav',
      { class: 'margin', 'aria-label': 'About the map' },
      h('button', { type: 'button', onClick: () => this.openIndex() }, 'Index'),
      h('button', { type: 'button', onClick: () => this.openKey() }, 'How to read it'),
      h('button', { type: 'button', onClick: () => this.openCopies() }, 'Your copy'),
    );
    this.glass.append(
      this.whole,
      h('button', { type: 'button', class: 'nudge', 'aria-label': 'Closer', onClick: () => this.zoom(0.75) }, '+'),
      h('button', { type: 'button', class: 'nudge', 'aria-label': 'Further away', onClick: () => this.zoom(1.33) }, '−'),
    );
    this.sheet.append(this.canvas, this.labels);
    this.root.append(this.sheet, h('header', { class: 'head' }, this.sample, this.title, this.say), margin, this.glass, h('div', { class: 'foot' }, this.actions, time));
    try {
      this.view = new LandView(this.canvas, this.still);
      this.view.onFrame = () => this.placeNames();
      this.view.onStep = (dt) => this.step(dt);
      new ResizeObserver(() => {
        this.setInset();
        if (!this.view!.flying && this.whole.hidden) this.aim();
        this.view!.draw();
      }).observe(this.canvas);
      document.addEventListener('visibilitychange', () => this.view!.setVisible(!document.hidden));
      this.hands();
    } catch (e) {
      console.warn('No map:', e);
      this.view = null;
      this.canvas.hidden = true;
      this.glass.hidden = true;
    }
    addEventListener('keydown', (e) => {
      if (this.intro) this.endIntro();
      if (e.key === 'Escape' && this.slip) this.shut();
    });
  }
  private placeLight() {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(LIGHT_KEY);
    } catch {
      /* the clock will do */
    }
    const d = new Date();
    const hour = Number.isFinite(this.hour) ? this.hour : (LIGHTS.find(([k]) => k === saved)?.[2] ?? d.getHours() + d.getMinutes() / 60);
    const light = lightAt(hour);
    document.documentElement.classList.toggle('night', light.night === 1);
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', light.night ? '#091d2b' : '#82b5bf');
    if (!this.view) return;
    this.view.light = light;
    this.view.ink = light.night ? [0.75, 0.88, 0.9] : [0.07, 0.19, 0.24];
    this.view.mark = light.night ? [1, 0.54, 0.77] : [0.64, 0.07, 0.37];
    this.view.draw();
  }

  /* ============================ the data ============================ */
  private change(fn: (w: World) => World) {
    if (this.example) this.world = fn(this.world);
    else {
      this.world = this.store.update(fn);
      if (this.store.failed) this.note('This browser would not save that. Take a copy with you before you close the page.', () => this.openCopies(), true, 'Your copy');
    }
    this.now = Date.now();
  }
  private trackOf(t: Thing): Point[] {
    const rs = reviewsOf(t, this.now);
    const key = `${t.created > this.now ? this.now : t.created}:${rs.length}:${t.visits.length}:${t.visits.at(-1)?.[0] ?? 0}`;
    const hit = this.tracks.get(t.id);
    if (hit?.key === key) return hit.track;
    const track = recallTrack(rs, this.now, this.now + (AHEAD_DAYS + 2) * DAY);
    this.tracks.set(t.id, { key, track });
    return track;
  }
  private reading = (t: Thing, days = this.offset) => readTrack(this.trackOf(t), this.now + days * DAY);
  private find = (id: string) => this.world.things.find((t) => t.id === id);
  private get pastDays() {
    const first = this.world.things.reduce((a, t) => Math.min(a, t.created), this.now);
    return Math.min(120, Math.floor((this.now - first) / DAY));
  }

  /** Takes in the world as it is now: ground, names, time scale, words. */
  private adopt() {
    const things = this.world.things;
    this.round = planRound(things, this.now);
    const links: Ridge[] = ridges(things);
    const key = JSON.stringify([things.map((t) => [t.id, t.x, t.y]), links]);
    if (this.view && key !== this.fieldKey) {
      this.fieldKey = key;
      this.field = new LandField(things, links, matchMedia('(max-width: 700px)').matches ? 60_000 : 110_000);
      for (const id of this.cur.keys()) if (!this.find(id)) this.cur.delete(id);
      things.forEach((t) => this.cur.has(t.id) || this.cur.set(t.id, { h: NOTHING, m: 0 }));
      this.refresh(false);
      this.shape();
      this.view.setField(this.field);
    }
    this.buildNames();
    this.buildTime();
    this.sample.hidden = !this.example;
    this.title.textContent = things.length || this.world.title !== DEFAULT_TITLE ? this.world.title : 'Open water';
    this.refresh();
    this.buildActions();
  }

  /** Everything that depends on the date shown. */
  private refresh(speak = true) {
    const things = this.world.things;
    const vals = things.map((t) => this.reading(t));
    this.goalH = vals.map((e) => e?.mean ?? NOTHING);
    this.goalM = vals.map(unsureOf);
    this.goalGhost = things.map((t) => (this.before ? (this.before.get(t.id) ?? null) : (this.reading(t, 0)?.mean ?? null)));
    this.ghostOn = this.offset > 0.25 || this.before ? 1 : 0;
    this.settled = false;
    if (this.view) {
      const p = this.picked ? this.find(this.picked) : null;
      this.view.pick = p ? { x: p.x, z: -p.y } : null;
      this.view.turn = 1;
      this.view.draw();
    }
    this.paintNames(vals);
    this.paintTime(vals);
    if (speak && !this.intro && !this.session) this.tell(this.summary(vals));
  }
  private tell(text: string) {
    this.boxesAt = -1000;
    if (this.say.textContent === text) return;
    this.say.textContent = text;
    this.say.classList.remove('new');
    void this.say.offsetWidth;
    this.say.classList.add('new');
  }
  private summary(vals: (Reading | null)[]): string {
    const n = vals.filter(Boolean).length;
    const dry = vals.filter((e) => e && e.mean >= SEA).length;
    if (!this.world.things.length) return 'Nothing here yet. Write down one thing you would hate to forget, and it comes up as land.';
    if (this.offset > 0.25) {
      const d = Math.round(this.offset);
      return `${d === 1 ? 'Tomorrow' : `In ${d} days`}, if you visit nothing: ${dry} of ${n} still above water. The outline is today’s coast.`;
    }
    if (this.offset < -0.25) return n ? `${ago(-this.offset).replace(/^./, (c) => c.toUpperCase())}: ${count(n, 'thing')} kept, ${dry} above water, as it was judged then.` : 'Before anything was written down.';
    const under = vals.filter((e) => levelOf(e) === 'under').length;
    const low = vals.filter((e) => levelOf(e) === 'low').length;
    const parts = [under && `${under} ${under === 1 ? 'has' : 'have'} gone under`, low && `${low} ${low === 1 ? 'is' : 'are'} wearing down`].filter(Boolean) as string[];
    const head = `${count(n, 'thing')} kept. `;
    const { now, more, done, early, next } = this.round;
    if (parts.length) {
      const calm = !now.length ? 'You have just seen them, so let them rest until tomorrow.' : done ? 'You have done today’s round, so the rest can wait.' : more ? `${count(now.length, 'visit')} today ${now.length === 1 ? 'is' : 'are'} enough. The rest can wait.` : '';
      return `${head}${parts.join(' and ')}.${calm && ` ${calm}`}`;
    }
    if (early) return `${head}All on firm ground, but many will wear down at once, so a few are worth visiting early.`;
    return `${n === 1 ? 'One thing kept, on firm ground.' : `${head}All on firm ground.`}${next ? ` ${next.thing.name} will want a visit ${hence(next.days)}.` : ''}`;
  }

  private buildActions() {
    const due = this.round.now.length && !this.round.done; // after a day's round there is no hurry about the rest
    const visit = this.round.now.length ? h('button', { type: 'button', class: due && !this.example ? 'go' : 'plain', onClick: () => this.startRound() }, this.example ? 'Try visiting one' : invitation(this.round)) : null;
    const own = this.store.load();
    const add = this.example
      ? h('button', { type: 'button', class: 'go', onClick: () => this.startOwn() }, own?.things.length ? 'Back to your own' : 'Start your own')
      : h('button', { type: 'button', class: due ? 'plain' : 'go', onClick: () => this.openAdd() }, this.world.things.length ? 'Add something' : 'Write down the first');
    const samples = !this.example && !this.world.things.length ? h('button', { type: 'button', class: 'plain', onClick: () => this.showExample() }, 'See the example') : null;
    this.actions.replaceChildren(...(this.example ? [add, visit] : due ? [visit, add] : [add, visit, samples]).filter((b) => b !== null));
  }

  /* ============================ time ============================ */
  private buildTime() {
    const past = this.pastDays;
    const span = past + AHEAD_DAYS;
    const at = (d: number) => ((d + past) / span) * 100;
    this.range.min = String(-past);
    const bars: HTMLElement[] = [];
    for (let d = Math.ceil(-past / 14) * 14 - 14; d < AHEAD_DAYS; d += 14) {
      const a = Math.max(-past, d);
      const b = Math.min(AHEAD_DAYS, d + 7);
      if (b > a) bars.push(h('span', { class: d >= 0 ? 'ahead' : '', style: `left:${at(a)}%;width:${at(b) - at(a)}%` }));
    }
    this.bars.replaceChildren(...bars);
    const marks: [number, string][] = [[0, 'Today'], [30, innerWidth < 500 ? '1 month' : 'in a month'], [60, innerWidth < 500 ? '2' : 'two'], [90, innerWidth < 500 ? '3 months' : 'three months']];
    if (past > 20) marks.unshift([-past, ago(past)]);
    this.ticks.replaceChildren(...marks.map(([d, text]) => h('span', { class: `tick${d === -past || (d === 0 && past < 6) ? ' first' : d === AHEAD_DAYS ? ' last' : ''}`, style: `left:${at(d)}%`, 'aria-hidden': 'true' }, text)));
  }
  private paintTime(vals: (Reading | null)[]) {
    const past = this.pastDays;
    this.hand.style.left = `${((this.offset + past) / (past + AHEAD_DAYS)) * 100}%`;
    this.range.value = String(this.offset);
    const d = Math.round(this.offset);
    const dry = vals.filter((e) => e && e.mean >= SEA).length;
    this.range.setAttribute('aria-valuetext', `${d === 0 ? 'Today' : d > 0 ? `${count(d, 'day')} from now` : `${count(-d, 'day')} ago`}: ${dry} of ${vals.length} above water`);
  }
  private scrub(days: number) {
    if (this.intro) this.endIntro();
    this.before = null;
    this.offset = Math.abs(days) < 1.6 ? 0 : days; // today is easy to find again
    this.rate = 10;
    this.refresh();
    this.view?.wake(4);
  }

  /* ============================ movement ============================ */
  private arrive() {
    this.world.things.forEach((t, i) => this.cur.set(t.id, { h: this.goalH[i]!, m: this.goalM[i]! }));
    if (this.view) this.view.ghost = this.ghostOn;
    this.shape();
    this.view?.touch();
  }
  private shape() {
    if (!this.field) return;
    const c = this.world.things.map((t) => this.cur.get(t.id)!);
    this.field.shape(
      c.map((q) => q.h),
      this.goalGhost.map((g) => g ?? NOTHING),
      c.map((q) => q.m),
    );
  }
  /** Per frame: ease what is drawn towards what is true. It never goes past it. */
  private step(dt: number): boolean {
    const running = this.stepIntro();
    const view = this.view!;
    if (this.settled || !this.field) return running;
    const k = this.still ? 1 : 1 - Math.exp(-dt * this.rate);
    let left = 0;
    this.world.things.forEach((t, i) => {
      const c = this.cur.get(t.id);
      if (!c) return;
      for (const [key, goal] of [['h', this.goalH[i]!], ['m', this.goalM[i]!]] as const) {
        const e = goal - c[key];
        c[key] = Math.abs(e) < 0.0012 ? goal : c[key] + e * k;
        left = Math.max(left, Math.abs(goal - c[key]));
      }
    });
    const g = this.ghostOn - view.ghost;
    view.ghost = this.still || Math.abs(g) < 0.02 ? this.ghostOn : view.ghost + g * (1 - Math.exp(-dt * 7));
    this.shape();
    view.touch();
    if (left === 0 && view.ghost === this.ghostOn) this.settled = true;
    return !this.settled || running;
  }

  /* The first ten seconds: the place as it is, then what the sea takes if nobody comes back, then today again. */
  private begin() {
    this.setInset();
    this.aim();
    this.arrive();
    if (!this.view || this.still) return; // nothing moves by itself; the time scale shows the same thing by hand
    const g = this.view.goal;
    Object.assign(this.view.cam, { ...g, dist: g.dist * 0.62, z: g.z - g.dist * 0.1, pitch: g.pitch - 0.2 });
    this.view.fly(3.4, 0);
    this.intro = { start: 0, stage: 0 };
    this.tell('Everything somebody wants to remember, as land. The higher it stands, the surer the memory.');
  }
  private stepIntro(): boolean {
    const q = this.intro;
    if (!q) return false;
    q.start ||= performance.now();
    const t = (performance.now() - q.start) / 1000; // by the clock: a slow device sees fewer pictures, not a longer film
    if (q.stage === 0 && t > 3) {
      q.stage = 1;
      this.tell('This is what the sea takes in three months, if nobody goes back.');
    }
    if (q.stage === 1) {
      const k = Math.max(0, Math.min(1, (t - 3.4) / 4.2));
      this.offset = AHEAD_DAYS * k * k * (3 - 2 * k);
      this.refresh(false);
      if (t > 8.6) {
        q.stage = 2;
        this.tell('But this is still today. Two minutes a day, at what is sinking, holds the coast.');
      }
    }
    if (q.stage === 2) {
      const k = Math.max(0, Math.min(1, (t - 8.6) / 1.8));
      this.offset = AHEAD_DAYS * (1 - k * k * (3 - 2 * k));
      this.refresh(false);
      if (k >= 1) this.intro = null;
    }
    this.view!.wake(8);
    return true;
  }
  private endIntro() {
    if (!this.intro) return;
    this.intro = null;
    this.offset = 0;
    this.refresh();
  }

  private setInset() {
    this.boxesAt = -1000;
    if (!this.view) return;
    const W = Math.max(1, this.canvas.clientWidth);
    const H = Math.max(1, this.canvas.clientHeight);
    const small = W <= 700;
    const s = this.slip?.getBoundingClientRect();
    this.view.inset = small
      ? { left: 0.02, right: 0.02, top: s ? 0.1 : 0.215, bottom: s ? Math.min(0.72, (H - s.top + 10) / H) : 0.165 }
      : { left: s ? (s.right + 20) / W : 0.03, right: 0.05, top: W < 1250 && !s ? 0.24 : 0.1, bottom: 0.13 };
  }
  private get tilt() {
    return this.canvas.clientWidth <= 700 ? 1.16 : 0.86;
  }
  private aim() {
    this.view?.frame(this.world.things.map((t) => ({ x: t.x, z: -t.y })), this.tilt);
  }
  private goHome(seconds = 1.5) {
    this.setInset();
    this.aim();
    this.whole.hidden = true;
    if (seconds) this.view?.fly(seconds);
    else if (this.view) {
      Object.assign(this.view.cam, this.view.goal);
      this.view.wake(8);
    }
  }
  private goTo(t: Thing, seconds = 1.6) {
    if (!this.view) return;
    this.setInset();
    this.view.frame([{ x: t.x, z: -t.y }], this.tilt - 0.12, 3.6);
    this.view.fly(seconds, 0.12);
    this.whole.hidden = false;
  }
  private zoom(by: number, px?: number, py?: number) {
    const v = this.view;
    if (!v) return;
    v.hold();
    const dist = Math.max(2.2, Math.min(80, v.goal.dist * by));
    if (px !== undefined && py !== undefined) {
      const p = v.seaAt(px, py); // what is under the finger stays under it
      const k = 1 - dist / v.goal.dist;
      v.goal.x += (p.x - v.goal.x) * k;
      v.goal.z += (p.z - v.goal.z) * k;
    }
    v.goal.dist = dist;
    this.whole.hidden = false;
    v.wake(3);
  }

  /** Drag to move, two fingers or wheel to come closer, touch a summit to open it. */
  private hands() {
    const v = this.view!;
    const c = this.canvas;
    const down = new Map<number, { x: number; y: number }>();
    let moved = 0;
    let span = 0;
    let trail = { x: 0, z: 0 };
    c.addEventListener('pointerdown', (e) => {
      if (this.intro) this.endIntro();
      c.setPointerCapture(e.pointerId);
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (down.size === 1) moved = 0;
      span = 0;
      v.hold();
    });
    c.addEventListener('pointermove', (e) => {
      const was = down.get(e.pointerId);
      if (!was) {
        const p = v.seaAt(e.clientX, e.clientY);
        if (Math.hypot(p.x - trail.x, p.z - trail.z) > v.cam.dist * 0.12) {
          trail = p;
          v.ripple(p.x, p.z, 0.3);
        }
        return;
      }
      moved += Math.hypot(e.clientX - was.x, e.clientY - was.y);
      if (down.size === 1 && moved > 6) {
        const a = v.seaAt(was.x, was.y);
        const b = v.seaAt(e.clientX, e.clientY);
        const f = this.field;
        v.goal.x = v.cam.x = Math.max(f ? f.x0 : -5, Math.min(f ? f.x0 + f.w : 5, v.cam.x + a.x - b.x));
        v.goal.z = v.cam.z = Math.max(f ? f.z0 - 2 : -5, Math.min(f ? f.z0 + f.d + 4 : 5, v.cam.z + a.z - b.z));
        this.whole.hidden = false;
        v.wake(4);
      }
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (down.size === 2) {
        const [p, q] = [...down.values()] as [{ x: number; y: number }, { x: number; y: number }];
        const now = Math.hypot(p.x - q.x, p.y - q.y);
        if (span && now) this.zoom(span / now, (p.x + q.x) / 2, (p.y + q.y) / 2);
        span = now;
      }
    });
    const up = (e: PointerEvent) => {
      const one = down.size === 1;
      down.delete(e.pointerId);
      span = 0;
      if (e.type !== 'pointerup' || !one || moved > 6) return;
      const p = v.seaAt(e.clientX, e.clientY);
      v.ripple(p.x, p.z, 0.9);
      if (this.slip && !this.session && !this.typed()) this.shut();
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (this.intro) this.endIntro();
        this.zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.006), e.clientX, e.clientY);
      },
      { passive: false },
    );
  }

  /* ============================ names ============================ */
  private buildNames() {
    this.names = this.world.things.map((thing) => {
      const word = h('span', { class: 'word' }, h('b', {}, thing.name), h('i'));
      const el = h('button', { type: 'button', class: 'peak', 'data-id': thing.id, onClick: () => this.openThing(thing.id) }, h('span', { class: 'top' }), word);
      el.addEventListener('keydown', (e) => this.walk(e, thing));
      el.addEventListener('focus', () => el.matches(':focus-visible') && this.bringIntoView(thing));
      return { thing, el, word, look: '', level: 'none', w: 0, h: 0 };
    });
    const groups = new Map<string, Thing[]>();
    this.world.things.forEach((t) => groups.set(t.region, [...(groups.get(t.region) ?? []), t]));
    this.regions = [...groups].map(([name, ts]) => ({
      el: h('span', { class: 'region', 'aria-hidden': 'true' }, name),
      x: (Math.min(...ts.map((t) => t.x)) + Math.max(...ts.map((t) => t.x))) / 2,
      z: Math.max(...ts.map((t) => -t.y)) + 0.62,
      w: 0,
    }));
    const inReadingOrder = [...this.names].sort((a, b) => a.thing.region.localeCompare(b.thing.region) || a.thing.x - b.thing.x);
    this.labels.replaceChildren(...this.regions.map((r) => r.el), ...inReadingOrder.map((n) => n.el));
    this.labels.hidden = !this.view;
    this.labels.classList.toggle('many', this.names.length > 60);
  }
  private paintNames(vals: (Reading | null)[]) {
    this.names.forEach((n, i) => {
      const e = vals[i] ?? null;
      n.level = levelOf(e);
      const look = `${n.level}|${e ? figure(e.mean) : ''}|${this.picked === n.thing.id}`;
      if (look === n.look) return;
      n.look = look;
      n.el.className = `peak ${n.level}${this.picked === n.thing.id ? ' picked' : ''}`;
      n.el.hidden = !e;
      n.word.lastElementChild!.textContent = e ? figure(e.mean) : '';
      n.el.setAttribute('aria-label', e ? `${n.thing.name}, ${n.thing.region}. Recall ${words(e.mean)}, ${LEVEL_WORDS[n.level]}.` : n.thing.name);
      n.w = 0;
    });
  }
  /** Every name beside its summit if there is room, the ones that matter first. A summit without room keeps its mark. */
  private placeNames() {
    const v = this.view!;
    const W = this.canvas.clientWidth;
    const H = this.canvas.clientHeight;
    // Measuring the words in the margin makes the browser lay the page out, so not on every frame.
    const now = performance.now();
    if (now - this.boxesAt > 200) {
      this.boxesAt = now;
      this.boxes = [];
      for (const el of this.root.querySelectorAll<HTMLElement>('.sample, .head h1, .say, .margin button, .do button, .time, .slip, .glass button')) {
        const r = el.getBoundingClientRect();
        if (r.width) this.boxes.push([r.left - 4, r.top - 2, r.right + 4, r.bottom + 2]);
      }
    }
    const taken = [...this.boxes];
    const land: typeof taken = [];
    const hits = (boxes: typeof taken, a: number, b: number, c: number, d: number) => boxes.some((q) => q[0] < c && q[2] > a && q[1] < d && q[3] > b);
    const clash = (a: number, b: number, c: number, d: number) => a < 4 || c > W - 4 || b < 4 || d > H - 4 || hits(taken, a, b, c, d);
    const spots = this.names
      .filter((n) => !n.el.hidden)
      .map((n) => ({ n, at: v.project(n.thing.x, Math.max(0, elevation(this.cur.get(n.thing.id)?.h ?? 0)), -n.thing.y) }));
    // The land itself stays in view: a name may stand beside a mountain or over it, not on it.
    const unit = v.project(v.cam.x + 1, 0, v.cam.z).x - v.project(v.cam.x, 0, v.cam.z).x;
    spots.forEach(({ n, at }) => {
      taken.push([at.x - 7, at.y - 9, at.x + 7, at.y + 5]);
      const up = Math.max(0, elevation(this.cur.get(n.thing.id)?.h ?? 0));
      if (up > 0.02) land.push([at.x - unit * 0.32 * Math.min(1, up * 2.4), at.y + unit * up * 0.28, at.x + unit * 0.32 * Math.min(1, up * 2.4), at.y + unit * up * 0.95]);
    });
    for (const r of this.regions) {
      r.w ||= r.el.offsetWidth;
      const at = v.project(r.x, 0, r.z);
      const drop = [0, 14, 28, 44].find((d) => !clash(at.x - r.w / 2, at.y - 8 + d, at.x + r.w / 2, at.y + 8 + d) && !hits(land, at.x - r.w / 2, at.y - 8 + d, at.x + r.w / 2, at.y + 8 + d));
      r.el.style.visibility = drop === undefined ? 'hidden' : '';
      r.el.style.transform = `translate(${(at.x - r.w / 2).toFixed(1)}px,${(at.y - 9 + (drop ?? 0)).toFixed(1)}px)`;
      if (drop !== undefined) taken.push([at.x - r.w / 2, at.y - 9 + drop, at.x + r.w / 2, at.y + 9 + drop]);
    }
    const order = { firm: 1, low: 3, under: 2, none: 0 };
    spots.sort((a, b) => Number(b.n.thing.id === this.picked) - Number(a.n.thing.id === this.picked) || order[b.n.level] - order[a.n.level]);
    for (const { n, at } of spots) {
      if (!n.w) {
        n.w = n.word.offsetWidth;
        n.h = n.word.offsetHeight;
      }
      const { w, h: t } = n;
      const tries: [number, number][] = [[8, -t / 2 - 2], [-w - 8, -t / 2 - 2], [-w / 2, -t - 9], [-w / 2, 6], [6, -t - 4], [-w - 6, -t - 4], [6, 4], [-w - 6, 4], [-w * 0.2, -t - 12], [-w * 0.8, -t - 12], [-w / 2, -t - 24], [14, -t - 16], [-w - 14, -t - 16]];
      const free = tries.filter(([a, b]) => !clash(at.x + a, at.y + b, at.x + a + w, at.y + b + t));
      const spot = free.find(([a, b]) => !hits(land, at.x + a, at.y + b, at.x + a + w, at.y + b + t)) ?? free[0];
      n.el.style.transform = `translate(${at.x.toFixed(1)}px,${at.y.toFixed(1)}px)`;
      n.el.classList.toggle('mini', !spot);
      const [a, b] = spot ?? [at.x > W / 2 ? -w - 8 : 8, -t / 2];
      n.word.style.transform = `translate(${a.toFixed(1)}px,${b.toFixed(1)}px)`;
      const off = at.x < -30 || at.y < -30 || at.x > W + 30 || at.y > H + 30;
      n.el.style.opacity = off ? '0' : '';
      if (spot) taken.push([at.x + a, at.y + b, at.x + a + w, at.y + b + t]);
    }
  }
  /** Arrow keys: the nearest place in that direction. */
  private walk(e: KeyboardEvent, from: Thing) {
    const dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, [number, number]>)[e.key];
    if (!dir) return;
    e.preventDefault();
    let best: Name | null = null;
    let score = Infinity;
    for (const n of this.names) {
      const dx = n.thing.x - from.x;
      const dy = n.thing.y - from.y;
      const along = dx * dir[0] + dy * dir[1];
      const across = Math.abs(dx * dir[1]) + Math.abs(dy * dir[0]);
      if (n.thing === from || n.el.hidden || along <= 0.01 || along < across * 0.5) continue;
      if (along + across * 2 < score) [score, best] = [along + across * 2, n];
    }
    best?.el.focus();
  }
  private bringIntoView(t: Thing) {
    const v = this.view;
    if (!v) return;
    const p = v.project(t.x, 0, -t.y);
    if (p.x > 60 && p.y > 90 && p.x < this.canvas.clientWidth - 60 && p.y < this.canvas.clientHeight - 110) return;
    v.goal.x = t.x;
    v.goal.z = -t.y;
    this.whole.hidden = false;
    v.wake(2);
  }

  /* ============================ slips ============================ */
  private lay(label: string, kind: string, ...body: (Node | null | false)[]) {
    if (this.intro) this.endIntro();
    if (!this.slip) this.back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.slip?.remove();
    this.slip = h('section', { class: `slip ${kind}`, role: 'dialog', 'aria-label': label, tabindex: -1 }, h('button', { type: 'button', class: 'shut', 'aria-label': 'Close', onClick: () => this.shut() }, '×'), ...body);
    this.root.append(this.slip);
    this.root.classList.add('has-slip');
    (this.slip.querySelector<HTMLElement>('[data-first]') ?? this.slip).focus({ preventScroll: true });
    this.setInset();
    if (kind === 'wide' && this.canvas.clientWidth > 700) this.goHome(); // the map moves over rather than being covered
  }
  private shut() {
    const ended = this.session;
    this.slip?.remove();
    this.slip = null;
    this.session = null;
    this.picked = null;
    this.before = null;
    this.rate = 9;
    this.root.classList.remove('has-slip');
    this.adopt();
    this.goHome();
    if (ended?.round && ended.at) this.tell(`${ended.at > 1 ? `${ended.had} of ${ended.at} came back to you.` : ended.had ? 'It came back to you.' : 'It had gone, and now you have read it again.'} ${this.summary(this.world.things.map((t) => this.reading(t)))}`);
    if (ended?.round && ended.at && !this.example && !this.store.failed && this.world.things.length >= 5 && this.store.copyDue()) {
      this.store.copied();
      this.note('This atlas is in this browser and nowhere else. Keep a copy of it too.', () => this.openCopies(), false, 'Your copy');
    }
    const id = this.back?.dataset.id;
    const target = id ? this.names.find((n) => n.thing.id === id)?.el : this.back;
    if (target?.isConnected && target.offsetParent !== null) target.focus({ preventScroll: true });
    else this.actions.querySelector('button')?.focus({ preventScroll: true });
    this.back = null;
  }
  /** Whether the slip holds words that touching the map would throw away. */
  private typed() {
    return [...this.slip!.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[type=text], textarea')].some((f) => f.value !== f.defaultValue);
  }
  private note(text: string, act?: () => void, stay = false, label = 'Undo') {
    if (this.store.failed && !this.example && !stay) {
      text += ' But this browser would not save it: take a copy with you before you close the page.';
      stay = true;
      if (!act) [act, label] = [() => this.openCopies(), 'Your copy'];
    }
    clearTimeout(this.noteTimer);
    this.root.querySelector('.note')?.remove();
    const el = h('div', { class: 'note', role: 'status' }, h('span', {}, text));
    if (act) el.append(h('button', { type: 'button', onClick: () => (act(), el.remove()) }, label));
    if (stay) el.append(h('button', { type: 'button', onClick: () => el.remove() }, 'OK'));
    this.root.append(el);
    if (!stay) this.noteTimer = window.setTimeout(() => el.remove(), act ? 12_000 : 6000);
  }
  /** Takes back one step from the atlas as it is by then, so nothing done since is lost. */
  private undo(back: (w: World) => World) {
    return () => {
      this.change(back);
      this.adopt();
      if (!this.slip) this.goHome();
    };
  }

  /* ---- visiting ---- */
  private startRound() {
    const ids = this.round.now.slice(0, this.example ? 1 : undefined).map((t) => t.id);
    if (!ids.length) return;
    this.visit({ ids, at: 0, had: 0, round: true });
  }
  private visit(s: Session) {
    this.session = s;
    const t = this.find(s.ids[s.at]!);
    if (!t) {
      if (s.at + 1 < s.ids.length) this.visit({ ...s, at: s.at + 1 });
      else this.shut();
      return;
    }
    this.offset = 0;
    this.picked = t.id;
    this.before = null;
    this.rate = 9;
    const jot = h('textarea', { id: 'jot', rows: 2, autocomplete: 'off', placeholder: 'Say it aloud, or write it here' });
    const place = h('p', { class: 'where' }, s.ids.length > 1 ? `${t.region}, ${s.at + 1} of ${s.ids.length}` : t.region);
    const show = h('button', { type: 'button', class: 'go' }, 'Show me');
    const ask = h('div', {}, h('label', { for: 'jot' }, 'What do you remember?'), jot, h('div', { class: 'row' }, show, h('span', { class: 'quiet' }, 'Try first. Looking teaches much less.')));
    show.addEventListener('click', () => {
      const mine = jot.value.trim();
      const had = h('button', { type: 'button', onClick: () => this.answer(t, 1) }, 'I had it');
      ask.replaceChildren(
        mine ? h('p', { class: 'yours' }, `You wrote: ${mine}`) : '',
        h('p', { class: 'answer', tabindex: -1 }, t.detail || 'You kept only the name. Did it mean something to you?'),
        h('p', { class: 'quiet', style: 'margin-top:14px' }, 'Did it come to you before you looked? Nobody else sees this.'),
        h('div', { class: 'two' }, had, h('button', { type: 'button', onClick: () => this.answer(t, 0) }, 'It had gone')),
      );
      ask.querySelector<HTMLElement>('.answer')!.focus({ preventScroll: true });
      this.setInset();
      this.goTo(t, 0.7);
    });
    this.lay(`Visiting ${t.name}`, 'visit', place, h('h2', {}, t.name), ask);
    if (matchMedia('(pointer: fine)').matches) jot.focus({ preventScroll: true }); // on a phone the keyboard would cover the land
    this.refresh();
    this.tell('');
    this.goTo(t);
  }
  private answer(t: Thing, ok: 0 | 1) {
    const s = this.session!;
    this.offset = 0;
    const at = Date.now();
    const was = recallNow(t, at).mean;
    this.change((w) => ({ ...w, things: w.things.map((q) => (q.id === t.id ? { ...q, visits: [...q.visits, [Math.max(at, lastSeen(q, at) + 1), ok]] } : q)) }));
    const fresh = this.find(t.id);
    if (!fresh) return this.shut(); // removed in another tab meanwhile
    const e = recallNow(fresh, this.now).mean;
    s.had += ok;
    s.at++;
    const same = figure(was) === figure(e);
    const line =
      e < was && !same
        ? `The estimate came down, from ${words(was)} to ${words(e)}. That is the map becoming more accurate, not you knowing less.`
        : ok
          ? same
            ? `It stands at ${words(e)}, about where it was.`
            : `Up from ${words(was)} to ${words(e)}.`
          : `${same ? `It stands at ${words(e)}.` : `Up from ${words(was)} to ${words(e)}, because you have just read it again.`} It will wear down quickly, so come back to it soon.`;
    const last = s.at >= s.ids.length;
    const next = h('button', { type: 'button', class: 'go' }, last ? 'Back to the map' : `Next, ${s.at + 1} of ${s.ids.length}`);
    next.addEventListener('click', () => (last ? this.shut() : this.visit(s)));
    const slip = this.slip!;
    slip.querySelector('div')!.replaceChildren(h('p', { style: 'font-size:20px;line-height:1.35', role: 'status' }, line), h('div', { class: 'row' }, next, !last && h('button', { type: 'button', class: 'plain', onClick: () => this.shut() }, 'Stop here')));
    // The coast as it was stays as a dashed line while the land comes up past it.
    this.before = new Map([[t.id, was]]);
    this.rate = 1.9;
    this.adopt();
    this.goTo(fresh, 1.2);
    this.view?.ripple(t.x, -t.y, 1.2);
    if (this.view) this.view.turn = -1;
    setTimeout(() => this.view?.ripple(t.x, -t.y, 0.9), 700);
    next.focus({ preventScroll: true });
  }

  /* ---- one thing ---- */
  private openThing(id: string) {
    const t = this.find(id);
    if (!t) return;
    this.session = null;
    this.before = null;
    this.offset = 0;
    this.picked = id;
    const e = this.reading(t)!;
    const rested = this.now - lastSeen(t, this.now) >= REST;
    const n = t.visits.length;
    const days = (this.now - t.created) / DAY;
    const gone = t.visits.filter(([, ok]) => !ok).length;
    const go = h('button', { type: 'button', class: 'go', 'data-first': true, onClick: () => this.visit({ ids: [id], at: 0, had: 0, round: false }) }, 'Try to recall it');
    this.lay(
      t.name,
      '',
      h('p', { class: 'where' }, t.region),
      h('h2', {}, t.name),
      h('p', {}, `If you were asked now, the chance it comes to you is ${words(e.mean)}. ${e.high - e.low > 0.3 ? `That is a rough guess: anywhere from ${words(e.low).replace('about ', '')} to ${words(e.high).replace('about ', '')} would fit.` : ''}`),
      h('p', { class: 'quiet' }, `Written down ${ago(days)}. ${n ? `Visited ${n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`}${gone ? `, and gone ${gone === 1 ? 'once' : `${gone} times`}` : ''}, last ${ago((this.now - lastSeen(t, this.now)) / DAY)}.` : 'Never tested since.'}`),
      !rested && h('p', { class: 'quiet' }, 'You saw it only hours ago, so recalling it now would prove little. Tomorrow is better.'),
      h('div', { class: 'row' }, go, h('button', { type: 'button', class: 'plain', onClick: () => this.openEdit(id) }, 'Change it')),
    );
    this.refresh();
    this.goTo(t);
  }
  private regionField(value: string) {
    const known = [...new Set(this.world.things.map((t) => t.region))];
    return [
      h('label', { for: 'region' }, 'Island ', h('span', { class: 'hint' }, known.length ? 'pick one, or name a new one' : 'things that belong together share one')),
      h('input', { type: 'text', id: 'region', list: 'regions', maxlength: LIMITS.region, value, placeholder: DEFAULT_REGION, autocomplete: 'off' }),
      h('datalist', { id: 'regions' }, ...known.map((r) => h('option', { value: r }))),
    ];
  }
  private openEdit(id: string) {
    const t = this.find(id);
    if (!t) return;
    const name = h('input', { type: 'text', id: 'name', maxlength: LIMITS.name, value: t.name, required: true });
    const detail = h('textarea', { id: 'detail', rows: 3, maxlength: LIMITS.detail }, t.detail);
    const form = h('div', { role: 'form' }, h('label', { for: 'name' }, 'Name on the map'), name, h('label', { for: 'detail' }, 'What should come to mind'), detail, ...this.regionField(t.region));
    const region = form.querySelector<HTMLInputElement>('#region')!;
    form.append(
      h(
        'div',
        { class: 'row' },
        h('button', { type: 'button', class: 'go', 'data-done': true }, 'Save'),
        h('button', { type: 'button', class: 'plain', onClick: () => {
          let gone = t;
          let index = 0;
          this.change((w) => {
            index = Math.max(0, w.things.findIndex((q) => q.id === id));
            gone = w.things.find((q) => q.id === id) ?? t;
            return { ...w, things: w.things.filter((q) => q.id !== id) };
          });
          this.shut();
          this.note(`${t.name} is off the map.`, this.undo((w) => restore(w, gone, index)));
        } }, 'Take it off the map'),
      ),
    );
    onDone(form, () => {
      const n = tidy(name.value, LIMITS.name);
      if (!n) return name.focus();
      this.change((w) => moveThing({ ...w, things: w.things.map((q) => (q.id === id ? { ...q, name: n, detail: tidyDetail(detail.value) } : q)) }, id, tidy(region.value, LIMITS.region) || t.region));
      this.adopt();
      this.openThing(id);
    });
    this.lay(`Change ${t.name}`, '', h('p', { class: 'where' }, t.region), h('h2', {}, 'Change it'), form);
    this.goTo(t, 0.8);
  }

  /* ---- adding ---- */
  private startOwn() {
    const own = this.store.load();
    this.example = false;
    this.world = own ?? emptyWorld();
    this.swap();
    if (!this.world.things.length) this.openAdd();
    if (!this.store.works()) this.note('This browser keeps nothing for this page. What you write here is gone when you close or reload it, unless you take a copy with you first.', undefined, true);
  }
  private showExample() {
    this.example = true;
    this.now = Date.now();
    this.world = exampleWorld(this.now);
    this.swap();
  }
  private swap() {
    this.intro = null;
    this.offset = 0;
    this.cur.clear();
    this.fieldKey = '';
    this.adopt();
    this.goHome(0);
    this.settled = false;
  }
  private openAdd() {
    this.session = null;
    this.offset = 0;
    this.picked = null;
    const first = !this.world.things.length;
    const name = h('input', { type: 'text', id: 'name', maxlength: LIMITS.name, required: true, 'data-first': true, autocomplete: 'off', placeholder: 'Sam from accounts', value: this.draft.name });
    const detail = h('textarea', { id: 'detail', rows: 2, maxlength: LIMITS.detail, placeholder: 'Two girls, Mia and Jo. Keeps bees.' });
    detail.value = this.draft.detail;
    const form = h(
      'div',
      { role: 'form', onInput: () => Object.assign(this.draft, { name: name.value, detail: detail.value }) },
      h('label', { for: 'name' }, 'Name on the map'),
      name,
      h('label', { for: 'detail' }, 'What should come to mind'),
      detail,
      ...this.regionField(this.lastRegion || (this.world.things.at(-1)?.region ?? '')),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'go', 'data-done': true }, 'Put it on the map'), h('button', { type: 'button', class: 'plain', onClick: () => this.openCopies() }, 'Bring in a list')),
    );
    const region = form.querySelector<HTMLInputElement>('#region')!;
    detail.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      form.querySelector<HTMLElement>('[data-done]')!.click();
    });
    name.addEventListener('paste', (e) => {
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (isCopy(text)) {
        e.preventDefault(); // a copy of an atlas, not a list
        try {
          this.bringAtlas(text);
        } catch (err) {
          this.note(whyNot(err));
        }
        return;
      }
      const lines = readList(text);
      if (lines.length < 2) return;
      e.preventDefault();
      this.addLines(lines, region.value);
    });
    onDone(form, () => {
      const n = tidy(name.value, LIMITS.name);
      if (!n) return name.focus();
      if (!this.addLines([{ name: n, detail: tidyDetail(detail.value) }], region.value)) return;
      name.value = detail.value = this.draft.name = this.draft.detail = '';
      name.focus({ preventScroll: true });
    });
    this.lay('Add something', '', h('h2', {}, first ? 'What would you hate to forget?' : 'Add something'), form);
    this.refresh();
    if (first) this.tell('A name, a word, an opening, how something works. One line is enough.');
    this.goHome();
  }
  /** Puts things on the map and goes to look. Returns how many fitted. */
  private addLines(lines: Line[], region: string): number {
    let added: Thing[] = [];
    this.change((w) => {
      const r = addThings(w, lines, region, Date.now());
      added = r.added;
      return r.world;
    });
    if (!added.length) {
      this.note(`This atlas is full: ${LIMITS.things} things is the most it holds.`);
      return 0;
    }
    this.lastRegion = added[0]!.region;
    this.rate = 2.2;
    this.adopt();
    if (added.length === 1) {
      this.goTo(added[0]!, 1.1);
      this.view?.ripple(added[0]!.x, -added[0]!.y, 1.1);
      this.tell(`${added[0]!.name} is on the map. You have only just written it down, so its height is a guess until you come back to it, tomorrow or the day after.`);
    } else this.goHome();
    if (added.length > 1) this.note(`${added.length} things are on the map${added.length < lines.length ? '. The rest did not fit' : ''}.`, this.undo((w) => ({ ...w, things: w.things.filter((t) => t.visits.length || !added.some((a) => a.id === t.id)) })));
    return added.length;
  }

  /* ---- index, key, copies ---- */
  private openIndex() {
    this.session = null;
    const groups = new Map<string, Thing[]>();
    this.world.things.forEach((t) => groups.set(t.region, [...(groups.get(t.region) ?? []), t]));
    const parts = [...groups].sort((a, b) => a[0].localeCompare(b[0])).flatMap(([region, things]) => [
      h('h3', {}, region),
      h(
        'ul',
        { class: 'index' },
        ...things
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((t) => {
            const e = this.reading(t, 0);
            const level = levelOf(e);
            return h('li', {}, h('button', { type: 'button', class: level === 'under' ? 'under' : '', 'data-id': t.id, onClick: () => this.openThing(t.id) }, h('b', {}, t.name), h('span', { class: 'dots' }), h('span', { class: level === 'firm' ? '' : 'low' }, `${e ? words(e.mean) : ''}${level === 'firm' ? '' : `, ${LEVEL_WORDS[level]}`}`)));
          }),
      ),
    ]);
    this.lay('Index', 'wide', h('h2', {}, 'Index'), h('p', { class: 'quiet' }, 'Everything on the map, and how likely you are to recall it today.'), ...parts, !parts.length && h('p', {}, 'Nothing yet.'));
  }
  private openKey() {
    this.session = null;
    const swatch = (c: string) => h('div', { style: `background:${c}` });
    const pick = h('select', { id: 'light', onChange: () => {
      try {
        localStorage.setItem(LIGHT_KEY, pick.value);
      } catch {
        /* it lasts until the page is closed */
      }
      this.hour = LIGHTS.find(([k]) => k === pick.value)?.[2] ?? NaN;
      this.placeLight();
    } }, ...LIGHTS.map(([k, text]) => h('option', { value: k }, text)));
    try {
      pick.value = localStorage.getItem(LIGHT_KEY) ?? 'clock';
    } catch {
      pick.value = 'clock';
    }
    this.lay(
      'How to read the map',
      'wide',
      h('h2', {}, 'How to read it'),
      h('p', {}, 'Height is the chance that a thing would come to you if you were asked right now. Each brown line is ten points. The number by a summit is that chance.'),
      h(
        'div',
        { class: 'scale' },
        swatch('#fbf1e8'),
        h('p', {}, h('b', {}, '80 and up. '), 'Yours, for now.'),
        swatch('#ecc79b'),
        h('p', {}, h('b', {}, '70. '), 'The heavier brown line. Below it, a thing is worth a visit, and its mark turns magenta.'),
        swatch('#b9c48c'),
        h('p', {}, h('b', {}, '40. '), 'The sea. You are more likely to lose it than to find it.'),
        swatch('#9ecbce'),
        h('p', {}, h('b', {}, 'Under water. '), 'Faded, not erased. You can still see where it stood, and relearning is quicker than learning.'),
      ),
      h('h3', {}, 'It is an estimate'),
      h('p', {}, 'Nobody can measure your memory from here. The map knows when you wrote a thing down, when you came back, and whether you say you had it. From that it works out how memories like yours usually fade: slower after each well-spaced success, faster after a miss.'),
      h('p', {}, 'Pale ground with a broken coast means it has little to go on. The numbers are rounded to 5 and have not been checked against real people. Use them to choose what to look at, not to judge yourself.'),
      h('p', {}, 'The islands stay where they are put, and how near they are to each other means nothing.'),
      h('h3', {}, 'Getting about'),
      h('p', {}, 'Drag to move, pinch or scroll to come closer. With a keyboard, Tab reaches the names and the arrow keys go from one to the next. The ruled border at the foot moves you through time.'),
      h('label', { for: 'light' }, 'Light on the map'),
      pick,
      h('div', { class: 'row' }, !this.example && h('button', { type: 'button', class: 'plain', onClick: () => (this.shut(), this.showExample()) }, 'See the example again')),
    );
  }
  private openCopies() {
    this.session = null;
    if (this.example) {
      // Nothing is brought into the example: a list is the start of your own.
      const own = this.store.load();
      this.example = false;
      this.world = own ?? emptyWorld();
      this.swap();
    }
    const things = this.world.things.length;
    const out = h('p', { class: 'quiet', role: 'status' });
    const copy = copyOut(`memory-landscape-${today()}.json`, 'Save a file', () => writeWorld(this.store.load() ?? this.world), () => this.store.copied()); // another tab may have added to it
    const file = h('input', { type: 'file', accept: '.json,.txt,.csv,.tsv,application/json,text/plain,text/csv', class: 'sr', tabindex: -1, 'aria-label': 'Choose a file', onChange: () => file.files?.[0] && void this.bringIn(file.files[0], region.value, out) });
    const paste = h('textarea', { id: 'paste', rows: 4, placeholder: 'obrigado = thank you\nbom dia = good morning', onInput: () => (this.draft.list = paste.value) });
    paste.value = this.draft.list;
    const title = h('input', { type: 'text', id: 'title', maxlength: LIMITS.title, value: this.world.title, onChange: () => {
      this.change((w) => ({ ...w, title: tidy(title.value, LIMITS.title) || DEFAULT_TITLE }));
      this.adopt();
    } });
    const fields = this.regionField(this.lastRegion);
    const where = h('p', { class: 'quiet', role: 'status' });
    const region = fields[1] as HTMLInputElement;
    this.lay(
      'Your copy',
      'wide',
      h('h2', {}, 'Your copy'),
      h('p', {}, this.store.works()
        ? 'Your atlas is kept in this browser, on this device, and nowhere else. On another device, or for anyone else who opens this page, it is empty. If the browser’s data is cleared, it is gone, and Safari clears sites you have not opened for a week. So take a copy now and then.'
        : 'This browser keeps nothing for this page. Your atlas is gone when you close or reload it, unless you take a copy with you first.'),
      h('div', { class: 'row' }, ...(things ? copy.buttons : []), h('button', { type: 'button', class: things ? 'plain' : 'go', onClick: () => file.click() }, 'Bring in a file'), file),
      ...copy.below,
      out,
      h('p', { class: 'quiet' }, 'Bringing in a saved atlas adds to this one and never removes anything. That is also how to move to another device.'),
      h('h3', {}, 'Bring in a list or a copy'),
      h('p', { class: 'quiet' }, 'One thing to a line, then = and what should come to mind. Tabs, dashes and colons work too, and so do .txt and .csv files. A copy taken as text goes here as it is.'),
      paste,
      ...fields,
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'go', onClick: () => {
        if (isCopy(paste.value)) {
          try {
            this.bringAtlas(paste.value);
            this.draft.list = '';
          } catch (e) {
            where.textContent = whyNot(e);
          }
          return;
        }
        const lines = readList(paste.value);
        if (!lines.length) return paste.focus();
        if (!this.addLines(lines, region.value)) return;
        this.draft.list = '';
        this.shut();
      } }, 'Put them on the map')),
      where,
      h('label', { for: 'title' }, 'Name of the atlas'),
      title,
    );
  }
  private async bringIn(file: File, region: string, out: HTMLElement) {
    try {
      if (file.size > 20_000_000) throw new ImportError('That file is too big to be an atlas.');
      const text = await file.text();
      if (/^\s*[{[]/.test(text)) this.bringAtlas(text);
      else {
        const lines = readList(text, /\.csv$/i.test(file.name));
        if (!lines.length) throw new ImportError('There was nothing to read in that file.');
        if (this.addLines(lines, region || file.name.replace(/\.\w+$/, ''))) this.shut();
      }
    } catch (e) {
      out.textContent = whyNot(e);
    }
  }
  /** Adds another copy of an atlas to this one, from a file or as text. */
  private bringAtlas(text: string) {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new ImportError('That copy is damaged and could not be read.');
    }
    const { world, dropped } = readWorld(data, Date.now());
    let before = this.world;
    let r = mergeWorlds(before, world);
    this.change((w) => {
      before = w;
      r = mergeWorlds(w, world);
      return r.world;
    });
    this.shut();
    this.note(told(r, dropped), this.undo((w) => unmerge(w, before, world)));
  }
  private tellDamaged() {
    const raw = this.store.damaged()!;
    const copy = copyOut('memory-landscape-damaged.txt', 'Save the original', () => raw, () => {});
    this.lay(
      'Part of your atlas could not be read',
      '',
      h('h2', {}, 'Part of your atlas could not be read'),
      h('p', {}, 'What was saved in this browser is damaged. Whatever could be read is on the map. The original is untouched: save it before you go on.'),
      h('div', { class: 'row' }, ...copy.buttons, h('button', { type: 'button', class: 'plain', onClick: () => (this.store.forgetDamaged(), this.shut()) }, 'I have it, carry on')),
      ...copy.below,
    );
  }
}

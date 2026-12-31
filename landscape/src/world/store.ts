// The atlas lives in this browser and nowhere else. Every change is read, changed and written in one step, so two
// open tabs add to each other instead of overwriting each other.
import { mergeWorlds, readWorld, writeWorld } from './transfer.js';
import { emptyWorld, type World } from './types.js';

export const KEY = 'memory-landscape';
/** What was found when a saved atlas could not be read. Kept until the person has dealt with it. */
export const DAMAGED = 'memory-landscape-damaged';
const COPIED = 'memory-landscape-copied';
const WEEK = 7 * 86_400_000;

export type Box = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export class Store {
  /** Set when the browser refused to save. The atlas is then only in memory, and the screen must say so. */
  failed = false;
  private memory: World | null = null;
  /** The saved text is unreadable and there was no room to set it aside. It must not be written over. */
  private stuck = false;
  /** Every thing this tab has had. A saved thing not among them was added by another tab. */
  private known = new Set<string>();

  constructor(
    private box: Box | null,
    private clock: () => number = Date.now,
  ) {}

  /** The saved atlas, or null when none was ever started. */
  load(): World | null {
    if (this.failed) return this.memory;
    let raw: string | null = null;
    try {
      raw = this.box ? this.box.getItem(KEY) : null;
    } catch {
      return this.memory;
    }
    if (raw === null) return this.memory;
    try {
      const { world, dropped } = readWorld(JSON.parse(raw), this.clock());
      if (dropped) this.setAside(raw);
      return this.remember(world);
    } catch {
      this.setAside(raw);
      return null;
    }
  }

  private remember(w: World): World {
    w.things.forEach((t) => this.known.add(t.id));
    return (this.memory = w);
  }
  /** While saving failed, another tab may have managed to. Its things and visits are taken in before anything is written. */
  private catchUp(w: World): World {
    try {
      const raw = this.box?.getItem(KEY);
      if (!raw) return w;
      const { world } = readWorld(JSON.parse(raw), this.clock());
      const here = new Set(w.things.map((t) => t.id));
      return mergeWorlds(w, { ...world, title: w.title, things: world.things.filter((t) => here.has(t.id) || !this.known.has(t.id)) }).world;
    } catch {
      return w;
    }
  }

  /** Whether this browser keeps anything for this page. A private window or a sandboxed frame may not. */
  works(): boolean {
    try {
      this.box!.setItem(`${KEY}-try`, '1');
      this.box!.removeItem(`${KEY}-try`);
      return true;
    } catch {
      return false;
    }
  }
  /** Whether it is time to say again that a copy is worth having. Saying it counts, so that it is once a week at most. */
  copyDue(): boolean {
    try {
      const last = Number(this.box?.getItem(COPIED) ?? 0);
      return !(Math.abs(this.clock() - last) < WEEK);
    } catch {
      return false;
    }
  }
  copied() {
    try {
      this.box?.setItem(COPIED, String(this.clock()));
    } catch {
      /* then it is said again */
    }
  }

  /** The text of an atlas that could not be read whole, so that it can still be saved to a file. */
  damaged(): string | null {
    try {
      return this.box?.getItem(DAMAGED) ?? null;
    } catch {
      return null;
    }
  }
  forgetDamaged() {
    try {
      this.box?.removeItem(DAMAGED);
    } catch {
      /* nothing to forget */
    }
  }
  private setAside(raw: string) {
    try {
      if (this.box?.getItem(DAMAGED) == null) this.box?.setItem(DAMAGED, raw);
      this.stuck = false;
    } catch {
      this.stuck = true;
    }
  }

  /** Changes the latest saved atlas, not the copy this tab happened to have. */
  update(change: (w: World) => World): World {
    const changed = change(this.load() ?? emptyWorld());
    const next = this.remember(this.failed ? this.catchUp(changed) : changed);
    try {
      if (!this.box || this.stuck) throw new Error('cannot save');
      this.box.setItem(KEY, writeWorld(next));
      this.failed = false;
    } catch {
      this.failed = true;
    }
    return next;
  }
}

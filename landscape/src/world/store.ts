// The atlas lives in this browser and nowhere else. Every change is read, changed and written in one step, so two
// open tabs add to each other instead of overwriting each other.
import { readWorld, writeWorld } from './transfer.js';
import { emptyWorld, type World } from './types.js';

export const KEY = 'memory-landscape';
/** What was found when a saved atlas could not be read. Kept until the person has dealt with it. */
export const DAMAGED = 'memory-landscape-damaged';

export type Box = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export class Store {
  /** Set when the browser refused to save. The atlas is then only in memory, and the screen must say so. */
  failed = false;
  private memory: World | null = null;
  /** The saved text is unreadable and there was no room to set it aside. It must not be written over. */
  private stuck = false;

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
      return (this.memory = world);
    } catch {
      this.setAside(raw);
      return null;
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
    const next = change(this.load() ?? emptyWorld());
    this.memory = next;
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

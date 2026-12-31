// How a copy of the atlas leaves the page. An ordinary page starts a download. Inside a Claude artifact the page sits
// in a frame that quietly drops downloads, so there the viewer is asked through the `downloads` capability, if it was
// granted. Everywhere, and always, the copy can be taken as text.
import { h, saveFile } from './dom.js';

interface Downloads {
  save(file: { filename: string; data: string }): Promise<unknown>;
}
interface Hot<T> {
  data?: T;
  ready?(start: (data?: T) => void): void;
  snapshot?(take: () => T): void;
}
interface Claude {
  use?(name: string): Promise<unknown>;
  hot?: Hot<unknown>;
}
const claude = (window as { claude?: Claude }).claude;
const framed = (() => {
  try {
    return window.top !== window.self;
  } catch {
    return true;
  }
})();

let viewer: Downloads | null = null;
/** Sliding the button in when the answer comes: it can take a minute, or never come. */
const waiting = new Set<() => void>();
const tellAll = () => waiting.forEach((f) => f());
if (typeof claude?.use === 'function')
  claude.use('downloads').then(
    (d) => {
      viewer = d && typeof (d as Downloads).save === 'function' ? (d as Downloads) : null;
      tellAll();
    },
    () => {},
  );

const plain = !claude && !framed;
const canSave = () => plain || viewer !== null;

/** What became of asking, in words. Only a refusal by the viewer, or being asked too fast, leaves the button there. */
function refused(e: unknown): string {
  const code = (e as { code?: string } | null)?.code;
  if (code === 'declined') return 'Nothing was saved. Save it again, or copy it as text.';
  if (code === 'rate_limited') return 'Nothing was saved: it was asked too often just now. Wait a moment, or copy it as text.';
  viewer = null;
  tellAll();
  return 'Files cannot be saved from here. Copy it as text instead.';
}

/** The buttons that take a copy out, and what they have to say. `kept` is called once the person has a copy. */
export function copyOut(name: string, label: string, text: () => string, kept: () => void): { buttons: HTMLElement[]; below: HTMLElement[] } {
  const said = h('p', { class: 'quiet', role: 'status' });
  const shown = h('textarea', { id: 'copy', rows: 4, readonly: true, spellcheck: 'false', hidden: true, 'aria-label': 'Your copy, as text' });
  const save = h('button', { type: 'button', class: 'go', onClick: async () => {
    const data = text();
    if (plain) saveFile(name, data);
    else {
      if (!viewer) return;
      said.textContent = '';
      try {
        await viewer.save({ filename: name, data });
      } catch (e) {
        said.textContent = refused(e);
        return;
      }
    }
    said.textContent = plain ? 'Saved to your downloads.' : 'Saved.';
    kept();
  } }, label);
  const copy = h('button', { type: 'button', onClick: async () => {
    shown.defaultValue = text(); // the default, so that touching the map does not take it for something typed
    shown.hidden = false;
    shown.select();
    try {
      await navigator.clipboard.writeText(shown.value);
      said.textContent = 'Copied. Paste it into a note or a file that you keep. To bring it back, paste it under “Bring in a list or a copy”.';
      kept();
    } catch {
      said.textContent = 'Here it is. Select all of it, copy it, and keep it in a note or a file.';
      shown.focus();
      shown.select();
    }
  } }, 'Copy it as text');
  const show = () => {
    save.hidden = !canSave();
    copy.className = canSave() ? 'plain' : 'go';
  };
  show();
  waiting.clear(); // one slip at a time
  waiting.add(show);
  return { buttons: [save, copy], below: [said, shown] };
}

/** A new version of an artifact reloads the page. What was typed and not yet put on the map comes through it. */
export function keepThroughReload(draft: Record<string, string>) {
  const hot = claude?.hot;
  const back = (d: unknown) => {
    for (const k of Object.keys(draft)) {
      const v = (d as Record<string, unknown> | null | undefined)?.[k];
      if (typeof v === 'string' && !draft[k]) draft[k] = v;
    }
  };
  if (hot?.ready) hot.ready(back);
  else back(hot?.data);
  hot?.snapshot?.(() => ({ ...draft }));
}

type Child = Node | string | null | undefined | false;
type Props = Record<string, string | number | boolean | null | undefined | ((e: never) => void)>;

/** Makes an element. Text always goes in as text, never as HTML: names come from files people are sent. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, String(v));
  }
  el.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false && c !== ''));
  return el;
}

export const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export function ago(days: number): string {
  const d = Math.floor(days);
  if (days < 1 / 24) return 'just now';
  if (d < 1) return 'less than a day ago';
  if (d === 1) return 'a day ago';
  if (d < 14) return `${d} days ago`;
  if (d < 60) return `${Math.round(d / 7)} weeks ago`;
  return `${Math.round(d / 30.4)} months ago`;
}
export function hence(days: number): string {
  const d = Math.round(days);
  if (d <= 1) return 'tomorrow';
  if (d < 14) return `in about ${d} days`;
  if (d < 60) return `in about ${Math.round(d / 7)} weeks`;
  return `in about ${Math.round(d / 30.4)} months`;
}
export function saveFile(name: string, text: string) {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

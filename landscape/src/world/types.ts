export const FORMAT = 'memory-landscape';

/** [time in ms, 1 if it was recalled, 0 if not] */
export type Visit = [number, 0 | 1];

/** One thing worth remembering: a summit on the map. */
export interface Thing {
  id: string;
  /** What is written on the map, and the question asked. */
  name: string;
  /** What should come to mind. */
  detail: string;
  /** The island it stands on. */
  region: string;
  x: number;
  y: number;
  created: number;
  visits: Visit[];
}

export interface World {
  format: typeof FORMAT;
  version: 1;
  title: string;
  things: Thing[];
}

export const LIMITS = { name: 120, detail: 2000, region: 60, title: 60, things: 1000, visits: 5000 } as const;
export const DEFAULT_TITLE = 'My atlas';
export const DEFAULT_REGION = 'Odds and ends';

export const emptyWorld = (): World => ({ format: FORMAT, version: 1, title: DEFAULT_TITLE, things: [] });
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(36).padStart(2, '0')).join('');

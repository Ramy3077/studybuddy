// The light on the sheet follows the clock where you are: low and warm at the ends of the day, blue at night.
export type RGB = [number, number, number];
export interface Light {
  sun: RGB;
  sunC: RGB;
  shade: RGB;
  seaA: RGB;
  seaB: RGB;
  seaC: RGB;
  night: number;
}
type Look = Omit<Light, 'sun' | 'night'>;

const DAY: Look = { sunC: [1.05, 1.02, 0.95], shade: [0.50, 0.54, 0.70], seaA: [0.78, 0.89, 0.86], seaB: [0.62, 0.8, 0.81], seaC: [0.51, 0.71, 0.75] };
const LOW: Look = { sunC: [1.12, 0.93, 0.74], shade: [0.50, 0.44, 0.63], seaA: [0.9, 0.85, 0.77], seaB: [0.7, 0.78, 0.78], seaC: [0.55, 0.68, 0.73] };
const NIGHT: Look = { sunC: [0.74, 0.84, 0.94], shade: [0.13, 0.19, 0.33], seaA: [0.13, 0.34, 0.4], seaB: [0.065, 0.2, 0.27], seaC: [0.035, 0.115, 0.17] };

const blend = (a: Look, b: Look, k: number) => Object.fromEntries(Object.keys(a).map((q) => [q, a[q as keyof Look].map((v, i) => v + (b[q as keyof Look][i]! - v) * k)])) as unknown as Look;
const step = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** hour: 0 to 24. There is no half-lit sheet: words must stay readable, so night falls as a change of palette. */
export function lightAt(hour: number): Light {
  const night = hour < 6 || hour >= 21;
  if (night) return { ...NIGHT, sun: direction(-0.8, 0.72), night: 1 };
  const k = (hour - 6) / 15; // 0 sunrise, 1 sunset
  const low = Math.max(1 - step(0, 0.2, k), step(0.72, 0.95, k));
  return { ...blend(DAY, LOW, low), sun: direction(1 - 2 * k, 0.8 - 0.26 * low), night: 0 };
}
/**
 * From the east in the morning to the west at night, but never from straight ahead: relief needs a lit side and a
 * shaded side, so the middle of the day is drawn from the upper left as map-makers draw it.
 */
function direction(east: number, high: number): RGB {
  const side = Math.abs(east) < 0.62 ? -0.62 : east;
  const flat = Math.sqrt(1 - high * high);
  const l = Math.hypot(side, 0.42);
  return [(side / l) * flat, high, (0.42 / l) * flat];
}

import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

/** Uses a Chrome that is already there: CHROME=/path/to/chrome, a cloud session's own, or the installed one. */
export function launch(args = []) {
  const path = process.env.CHROME ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  return chromium.launch({ ...(path ? { executablePath: path } : { channel: 'chrome' }), args: ['--no-sandbox', '--enable-unsafe-swiftshader', ...args] });
}
export const page = new URL('../dist/index.html', import.meta.url).href;

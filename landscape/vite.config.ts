import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';

/** Puts the script and styles inside index.html, so the build is one file that opens with a double click. */
const oneFile = (): Plugin => ({
  name: 'one-file',
  apply: 'build',
  enforce: 'post',
  generateBundle(_options, bundle) {
    const page = bundle['index.html'];
    if (page?.type !== 'asset') return;
    let html = String(page.source);
    for (const [name, part] of Object.entries(bundle)) {
      const at = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (part.type === 'chunk') {
        const code = part.code.replace(/<\/script/g, '<\\/script');
        html = html.replace(new RegExp(`<script[^>]*${at}[^>]*></script>`), () => `<script type="module">${code}</script>`);
      } else if (name.endsWith('.css')) {
        html = html.replace(new RegExp(`<link[^>]*${at}[^>]*>`), () => `<style>${String(part.source)}</style>`);
      } else continue;
      delete bundle[name];
    }
    page.source = html;
  },
});

export default defineConfig({
  base: './',
  plugins: [oneFile()],
  build: { assetsInlineLimit: 10_000_000, cssCodeSplit: false, modulePreload: false, target: 'es2022' },
  test: { include: ['test/**/*.test.ts'] },
});

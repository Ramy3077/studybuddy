// Keeps the built page at publish/memory-landscape.html: npm run publish:file. With --check it only compares.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const [built, kept] = [at('../dist/index.html'), at('../publish/memory-landscape.html')];
if (process.argv.includes('--check')) {
  const same = existsSync(kept) && readFileSync(built).equals(readFileSync(kept));
  console.log(same ? '✓ publish/memory-landscape.html is what the source builds' : '✗ publish/memory-landscape.html is not what the source builds. Run: npm run publish:file');
  process.exit(same ? 0 : 1);
}
mkdirSync(at('../publish'), { recursive: true });
copyFileSync(built, kept);
console.log('publish/memory-landscape.html is up to date');

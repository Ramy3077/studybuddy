// Runs publish/memory-landscape.html the way a Claude artifact is shown: in a sandboxed frame that drops downloads,
// under a content policy that lets nothing out. In Chromium and in WebKit (WebKitGTK's own driver).
//   node scripts/frame.mjs [chromium|webkit]      REQUIRE_WEBKIT=1 fails instead of skipping when WebKit is missing
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { launch } from './chrome.mjs';

const html = readFileSync(new URL('../publish/memory-landscape.html', import.meta.url), 'utf8');
const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; worker-src blob:";

/** Stands in for the viewer. `cap`: granted, late, declined, refused (says yes, then cannot), null, never, absent (no window.claude). */
const viewer = (cap) => `<script>{
  window.saves = [];
  const say = (code) => Promise.reject({ code, message: code });
  const d = Object.freeze({ save: (f) => (saves.push(f), ${JSON.stringify(cap)} === 'declined' ? say('declined') : ${JSON.stringify(cap)} === 'refused' ? say('host_unavailable') : Promise.resolve({ status: 'saved' })) });
  const answer = { granted: () => Promise.resolve(d), declined: () => Promise.resolve(d), refused: () => Promise.resolve(d), late: () => new Promise((r) => (window.arrive = () => r(d))), null: () => Promise.resolve(null), never: () => new Promise(() => {}) }[${JSON.stringify(cap)}];
  if (answer) window.claude = Object.freeze({ use: answer });
}</script>`;
const asked = [];
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const cap = u.searchParams.get('cap');
  const store = u.searchParams.get('store') !== 'no';
  if (u.pathname === '/view') {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(`<!doctype html><title>viewer</title><link rel="icon" href="data:,"><style>body{margin:0}iframe{border:0;width:100vw;height:100vh;display:block}</style><iframe sandbox="allow-scripts${store ? ' allow-same-origin' : ''}" src="/page?cap=${cap}"></iframe>`);
  }
  if (u.pathname === '/page') {
    res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': POLICY });
    return res.end(html.replace(/<head>/, () => `<head>${viewer(cap)}`));
  }
  asked.push(req.url);
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const home = `http://127.0.0.1:${server.address().port}`;

/* Two browsers behind the same few words: run code in the frame, press a button by its name, type into a field. */
async function chromium() {
  const browser = await launch();
  return {
    close: () => browser.close(),
    async open(path) {
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const wrong = [];
      page.on('pageerror', (e) => wrong.push(`page error: ${e.message}`));
      page.on('request', (r) => r.url().startsWith(home) || /^(data|blob):/.test(r.url()) || wrong.push(`request to ${r.url()}`));
      page.on('download', () => wrong.push('tried an ordinary download'));
      page.on('console', (m) => /Content Security Policy/.test(m.text()) && wrong.push(m.text()));
      page.setDefaultTimeout(10_000);
      page.setDefaultNavigationTimeout(45_000); // as in browser.mjs
      await page.goto(home + path);
      const frame = page.frames()[1];
      await frame.waitForLoadState();
      return {
        wrong,
        run: (code) => frame.evaluate(code),
        press: (name) => frame.getByRole('button', { name, exact: true }).click(),
        type: (sel, text) => frame.locator(sel).pressSequentially(text),
        close: () => context.close(),
      };
    },
  };
}
async function webkit() {
  const port = 4400 + (process.pid % 500);
  const driver = spawn('WebKitWebDriver', [`--port=${port}`], { stdio: 'ignore' });
  const send = async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, body: body && JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    const { value } = await r.json();
    if (!r.ok) throw new Error(`${value.error}: ${value.message}`);
    return value;
  };
  for (let i = 0; ; i++)
    try {
      await send('GET', '/status');
      break;
    } catch (e) {
      if (i > 50) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';
  const binary = ['x86_64', 'aarch64'].map((a) => `/usr/lib/${a}-linux-gnu/webkit2gtk-4.1/MiniBrowser`).find(existsSync);
  const wanted = { 'webkitgtk:browserOptions': { ...(binary ? { binary } : {}), args: ['--automation'] } };
  return {
    close: () => driver.kill(),
    async open(path) {
      const { sessionId } = await send('POST', '/session', { capabilities: { alwaysMatch: wanted } });
      const s = `/session/${sessionId}`;
      const run = (code) => send('POST', `${s}/execute/sync`, { script: `return ${code}`, args: [] });
      const find = async (using, value) => (await send('POST', `${s}/element`, { using, value }))[ELEMENT];
      await send('POST', `${s}/timeouts`, { implicit: 10_000 });
      await send('POST', `${s}/url`, { url: home + path });
      await send('POST', `${s}/frame`, { id: 0 });
      return {
        wrong: [],
        run,
        press: async (name) => send('POST', `${s}/element/${await find('xpath', `//button[normalize-space(.)="${name}"][not(@hidden)]`)}/click`, {}),
        type: async (sel, text) => send('POST', `${s}/element/${await find('css selector', sel)}/value`, { text }),
        close: () => send('DELETE', s),
      };
    },
  };
}

const until = async (p, code) => {
  for (let i = 0; i < 80; i++) {
    if (await p.run(code)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`never came true: ${code}\nThe page said: ${await p.run("[...document.querySelectorAll('.slip, .note')].map((e) => e.textContent).join(' | ')")}`);
};
const has = (text) => `document.getElementById('app').textContent.includes(${JSON.stringify(text)})`;
const shown = "[...document.querySelectorAll('.slip button')].filter((b) => b.offsetParent).map((b) => b.textContent)";
const shownText = "document.querySelector('#copy').hidden ? '' : document.querySelector('#copy').value";
async function start(b, cap, store = 'yes') {
  const p = await b.open(`/view?cap=${cap}&store=${store}`);
  await p.press('Start your own');
  await p.type('#name', 'Sam');
  await p.type('#detail', 'keeps bees');
  await p.press('Put it on the map');
  await until(p, "document.querySelectorAll('.peak').length === 1");
  await p.press('Your copy');
  return p;
}
/** A copy as text is whole, and comes back the same through the list box. */
async function byText(p) {
  await p.press('Copy it as text');
  await until(p, `${shownText} !== ''`);
  const text = await p.run(shownText);
  assert.deepEqual(JSON.parse(text).things.map((t) => [t.name, t.detail]), [['Sam', 'keeps bees']]);
  await until(p, `${has('Copied. Paste it')} || ${has('Select all of it')}`);
}
const checks = [
  ['granted: the file goes through the viewer, whole', async (b) => {
    const p = await start(b, 'granted');
    await until(p, `${shown}.includes('Save a file')`);
    await p.press('Save a file');
    await until(p, has('Saved.'));
    const [file] = await p.run('window.saves');
    assert.match(file.filename, /^memory-landscape-\d{4}-\d\d-\d\d\.json$/);
    assert.equal(JSON.parse(file.data).things[0].detail, 'keeps bees');
    await byText(p);
    return p;
  }],
  ['granted late: the button comes when it can do something, not before', async (b) => {
    const p = await start(b, 'late');
    assert.deepEqual((await p.run(shown)).includes('Save a file'), false);
    await p.run('window.arrive()');
    await until(p, `${shown}.includes('Save a file')`);
    return p;
  }],
  ['declined by the person: says nothing was saved, and can be asked again', async (b) => {
    const p = await start(b, 'declined');
    await until(p, `${shown}.includes('Save a file')`);
    await p.press('Save a file');
    await until(p, has('Nothing was saved.'));
    assert.ok((await p.run(shown)).includes('Save a file'));
    return p;
  }],
  ['refused by the app around it: the button goes, the text stays', async (b) => {
    const p = await start(b, 'refused');
    await until(p, `${shown}.includes('Save a file')`);
    await p.press('Save a file');
    await until(p, has('Files cannot be saved from here.'));
    assert.equal((await p.run(shown)).includes('Save a file'), false);
    await byText(p);
    return p;
  }],
  ...['null', 'never', 'absent'].map((cap) => [`${{ null: 'not granted', never: 'no answer', absent: 'no such thing' }[cap]}: only the text is offered, and it brings the atlas back`, async (b) => {
    const p = await start(b, cap);
    assert.equal((await p.run(shown)).includes('Save a file'), false);
    await byText(p);
    const copy = await p.run(shownText);
    await p.run(`(() => { const w = JSON.parse(${JSON.stringify(copy)}); w.things.push({ ...w.things[0], id: 'other', name: 'Mia' }); w.things[0].region = 'Work'; const e = document.querySelector('#paste'); e.value = JSON.stringify(w); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await p.press('Put them on the map');
    await until(p, has('1 thing added. Sam is on “Work” there. It stays on “Odds and ends” here.'));
    await until(p, "document.querySelectorAll('.peak').length === 2");
    return p;
  }]),
  ['no storage: works, and says before anything is typed that nothing is kept', async (b) => {
    const p = await b.open('/view?cap=null&store=no');
    await p.press('Start your own');
    await until(p, has('This browser keeps nothing for this page.'));
    await p.type('#name', 'Sam');
    await p.press('Put it on the map');
    await until(p, "document.querySelectorAll('.peak').length === 1");
    await until(p, has('This browser would not save that.'));
    await p.run("[...document.querySelectorAll('.note button')].find((b) => b.textContent === 'Your copy').click()");
    await until(p, has('Your atlas is gone when you close or reload it'));
    return p;
  }],
  ['the map is drawn, and nothing is asked of the network', async (b) => {
    const p = await b.open('/view?cap=null');
    await until(p, "!document.querySelector('canvas').hidden && document.querySelectorAll('.peak').length === 19");
    assert.equal(await p.run('document.title'), 'Memory Landscape');
    assert.deepEqual(await p.run("performance.getEntriesByType('resource').map((r) => r.name).filter((n) => !/^(data|blob):/.test(n))"), []);
    return p;
  }],
];

assert.match(html, /<title>Memory Landscape<\/title>\s*<meta name="claude:search" content="[^"]{80,600}"/);
assert.doesNotMatch(html, /<(script|link|img|iframe)[^>]*\s(src|href)="(?!data:)/);
const only = process.argv[2];
let failed = 0;
for (const [name, make] of [['chromium', chromium], ['webkit', webkit]]) {
  if (only && only !== name) continue;
  if (name === 'webkit' && spawnSync('WebKitWebDriver', ['--version']).error) {
    console.log('– webkit: not tested, there is no WebKitWebDriver here (Ubuntu: apt install webkit2gtk-driver)');
    if (process.env.REQUIRE_WEBKIT) failed++;
    continue;
  }
  const b = await make();
  for (const [what, run] of checks) {
    let p;
    try {
      p = await run(b);
      assert.deepEqual([...p.wrong, ...asked], []);
      console.log(`✓ ${name}, ${what}`);
    } catch (e) {
      failed++;
      console.log(`✗ ${name}, ${what}\n    ${String(e.stack).split('\n').slice(0, 6).join('\n    ')}`);
    }
    await p?.close().catch(() => {});
  }
  await b.close();
}
server.close();
process.exit(failed ? 1 : 0);

// Runs the built page the way a person would, in a real browser: npm run test:browser
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, page as url } from './chrome.mjs';

const browser = await launch();
const tmp = mkdtempSync(join(tmpdir(), 'landscape-'));
const results = [];

/** Each check gets its own browser profile, and fails on any page error or any request that leaves the page. */
async function check(name, options, run) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 760 }, reducedMotion: 'reduce', ...options });
  const wrong = [];
  const watch = (p) => {
    p.setDefaultTimeout(15_000);
    p.setDefaultNavigationTimeout(45_000); // a busy shared machine can stall while a page opens; nothing here measures that
    p.on('pageerror', (e) => wrong.push(`page error: ${e.message}`));
    p.on('console', (m) => m.type() === 'error' && wrong.push(`console: ${m.text()}`));
    p.on('request', (r) => /^(file|data|blob):/.test(r.url()) || wrong.push(`request to ${r.url()}`));
  };
  context.on('page', watch);
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.frames_ = 0;
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (f) => raf((t) => (window.frames_++, f(t)));
    });
    await run(page, context);
    assert.deepEqual(wrong, []);
    results.push([name, null]);
  } catch (e) {
    results.push([name, e]);
  } finally {
    await context.close();
  }
}
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const go = (page, query = '?hour=12') => page.goto(url + query);
const button = (page, name) => page.getByRole('button', { name, exact: true });
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('memory-landscape')));
async function own(page, ...things) {
  await go(page);
  await button(page, 'Start your own').click();
  for (const [name, detail, region] of things) {
    await page.fill('#name', name);
    await page.fill('#detail', detail);
    if (region) await page.fill('#region', region);
    await page.locator('#detail').press('Enter');
  }
}
/** Makes the saved things older, so that they are worth a visit. */
async function age(page, days) {
  await page.evaluate((d) => {
    const w = JSON.parse(localStorage.getItem('memory-landscape'));
    w.things.forEach((t) => (t.created -= d * 86400000));
    localStorage.setItem('memory-landscape', JSON.stringify(w));
  }, days);
  await page.reload();
}

const film = { reducedMotion: 'no-preference', viewport: { width: 720, height: 480 } };
const checks = [
  ['the example is labelled, and nothing is stored by looking at it', {}, async (page) => {
    await go(page);
    await page.getByText('An example. None of this is yours.').waitFor();
    assert.equal(await page.locator('.peak').count(), 19);
    assert.equal(await page.evaluate(() => localStorage.length), 0);
  }],
  ['within ten seconds the sea takes the example’s land, and today comes back', film, async (page) => {
    await go(page);
    const at = () => page.locator('input[type=range]').evaluate((e) => Number(e.value));
    await page.waitForFunction(() => Number(document.querySelector('input[type=range]').value) > 60, null, { timeout: 12_000 });
    assert.match(await page.locator('.say').textContent(), /three months/);
    await page.waitForFunction(() => document.querySelector('input[type=range]').value === '0', null, { timeout: 12_000 });
    assert.equal(await at(), 0);
  }],
  ['any key stops the opening and returns to today', film, async (page) => {
    await go(page);
    await page.waitForFunction(() => Number(document.querySelector('input[type=range]').value) > 5);
    await page.keyboard.press('Shift');
    assert.equal(await page.locator('input[type=range]').inputValue(), '0');
    assert.match(await page.locator('.say').textContent(), /things kept/);
  }],
  ['starting your own and adding two things by keyboard alone, still there after a reload', {}, async (page) => {
    await go(page);
    await button(page, 'Start your own').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.type('Sam');
    await page.keyboard.press('Tab');
    await page.keyboard.type('keeps bees');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Mia');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await page.reload();
    assert.deepEqual((await saved(page)).things.map((t) => [t.name, t.detail]), [['Sam', 'keeps bees'], ['Mia', '']]);
    assert.equal(await page.getByText('An example.').isVisible(), false);
    assert.equal(await page.locator('.peak').count(), 2);
  }],
  ['a visit: the answer stays hidden until asked for, then is saved, and the land rises', {}, async (page) => {
    await own(page, ['Sam', 'keeps bees', 'Work'], ['Mia', 'plays chess']);
    await age(page, 20);
    const height = () => page.locator('.peak', { hasText: 'Sam' }).locator('i').textContent();
    const before = Number(await height());
    await button(page, 'Visit 2 under water').click();
    const first = await page.locator('.slip h2').textContent();
    assert.equal(await page.getByText(/keeps bees|plays chess/).count(), 0);
    assert.equal(await button(page, 'I had it').count(), 0);
    await button(page, 'Show me').click();
    await page.getByText(first === 'Sam' ? 'keeps bees' : 'plays chess').waitFor();
    await button(page, 'I had it').click();
    await page.getByText(/^Up from about \d+% to about \d+%\.$/).waitFor();
    await button(page, 'Next, 2 of 2').click();
    await button(page, 'Show me').click();
    await button(page, 'It had gone').click();
    await page.getByText(/It will wear down quickly/).waitFor();
    await button(page, 'Back to the map').click();
    assert.match(await page.locator('.say').textContent(), /^1 of 2 came back to you/);
    assert.ok(Number(await height()) > before);
    assert.deepEqual((await saved(page)).things.map((t) => t.visits.length), [1, 1]);
    assert.equal(await page.getByRole('button', { name: /^Visit/ }).count(), 0);
  }],
  ['a long list is asked for a round at a time, and after the round nothing presses', {}, async (page) => {
    await own(page, ...Array.from({ length: 9 }, (_, i) => [`Thing ${i + 1}`, 'x']));
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('button', { name: /^Visit/ }).count(), 0);
    await age(page, 40);
    assert.match(await page.locator('.say').textContent(), /^9 things kept\. 9 have gone under\. 6 visits today are enough\. The rest can wait\.$/);
    await button(page, 'Visit 6 under water').click();
    for (let i = 1; i <= 6; i++) {
      await button(page, 'Show me').click();
      await button(page, 'I had it').click();
      await button(page, i < 6 ? `Next, ${i + 1} of 6` : 'Back to the map').click();
    }
    assert.match(await page.locator('.say').textContent(), /^6 of 6 came back to you\..*You have done today’s round, so the rest can wait\.$/);
    assert.match(await button(page, 'Add something').getAttribute('class'), /go/);
    assert.match(await button(page, 'Visit 3 under water').getAttribute('class'), /plain/);
  }],
  ['a thing can move to another island and keep its visits', {}, async (page) => {
    await own(page, ['Sam', 'keeps bees', 'Work'], ['Mia', 'plays chess', 'Home']);
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const w = JSON.parse(localStorage.getItem('memory-landscape'));
      w.things[0].visits = [[w.things[0].created + 1, 1]];
      localStorage.setItem('memory-landscape', JSON.stringify(w));
    });
    await page.reload();
    await page.locator('.peak', { hasText: 'Sam' }).press('Enter');
    await button(page, 'Change it').click();
    await page.fill('#region', 'Home');
    await button(page, 'Save').click();
    assert.equal(await page.locator('.slip .where').textContent(), 'Home');
    const sam = (await saved(page)).things.find((t) => t.name === 'Sam');
    assert.deepEqual([sam.region, sam.visits.length], ['Home', 1]);
    await button(page, 'Change it').click();
    await page.mouse.click(1100, 400);
    assert.equal(await page.locator('.slip').count(), 0); // nothing was typed, so touching the map closes it
  }],
  ['the name of a thing on the map does not give the answer away', {}, async (page) => {
    await own(page, ['Sam', 'keeps bees']);
    await page.keyboard.press('Escape');
    await page.locator('.peak').press('Enter');
    await button(page, 'Try to recall it').waitFor();
    assert.equal(await page.getByText('keeps bees').count(), 0);
  }],
  ['save a file, bring it in elsewhere, bring it in twice', { acceptDownloads: true }, async (page) => {
    await own(page, ['Sam', 'keeps bees', 'Work'], ['Ada', 'twins', 'Street']);
    await button(page, 'Your copy').click();
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Save a file').click()]);
    const file = join(tmp, 'copy.json');
    await download.saveAs(file);
    const world = await saved(page);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), world);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.getByText('An example.').waitFor();
    for (const said of [/2 things added/, /already here/]) {
      await button(page, 'Your copy').click();
      await page.locator('input[type=file]').setInputFiles(file);
      await page.getByText(said).waitFor();
      assert.deepEqual(await saved(page), world);
    }
  }],
  ['a file that is not an atlas is refused and changes nothing', {}, async (page) => {
    await own(page, ['Sam', 'keeps bees']);
    const world = await saved(page);
    await button(page, 'Your copy').click();
    for (const [name, text, said] of [['a.json', '{"things":1}', /not a Memory Landscape file/], ['b.json', '{"form', /damaged/], ['c.txt', '\n\n', /nothing to read/]]) {
      writeFileSync(join(tmp, name), text);
      await page.locator('input[type=file]').setInputFiles(join(tmp, name));
      await page.getByText(said).waitFor();
    }
    assert.deepEqual(await saved(page), world);
  }],
  ['a pasted list becomes an island, and can be undone', {}, async (page) => {
    await own(page);
    await page.locator('#name').evaluate((el) => {
      const data = new DataTransfer();
      data.setData('text/plain', 'obrigado = thank you\nbom dia = good morning\nadeus = goodbye');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.getByText('3 things are on the map.').waitFor();
    assert.equal((await saved(page)).things.length, 3);
    await button(page, 'Undo').click();
    assert.equal((await saved(page)).things.length, 0);
  }],
  ['taking something off the map can be undone', {}, async (page) => {
    await own(page, ['Sam', 'keeps bees']);
    await page.keyboard.press('Escape');
    await page.locator('.peak').press('Enter');
    await button(page, 'Change it').click();
    await button(page, 'Take it off the map').click();
    assert.equal((await saved(page)).things.length, 0);
    await button(page, 'Undo').click();
    assert.equal((await saved(page)).things[0].name, 'Sam');
  }],
  ['undo takes back only its own step, and touching the map does not throw away what was typed', {}, async (page) => {
    await own(page, ['Sam', 'keeps bees']);
    const names = async () => (await saved(page)).things.map((t) => t.name);
    await page.evaluate(() => {
      const paste = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
      paste.clipboardData.setData('text/plain', 'a = 1\nb = 2');
      document.querySelector('#name').dispatchEvent(paste);
    });
    await page.locator('#name').fill('Later');
    await page.locator('#name').press('Enter');
    assert.deepEqual(await names(), ['Sam', 'a', 'b', 'Later']);
    await button(page, 'Undo').click();
    assert.deepEqual(await names(), ['Sam', 'Later']);
    await page.locator('#name').fill('Half typed');
    await page.mouse.click(1000, 400);
    assert.equal(await page.locator('#name').inputValue(), 'Half typed');
    await page.keyboard.press('Escape');
    await button(page, 'Add something').click();
    assert.equal(await page.locator('#name').inputValue(), 'Half typed');
  }],
  ['names from a file are only ever text', {}, async (page) => {
    const evil = '<img src=x onerror="window.hit=1">';
    writeFileSync(join(tmp, 'evil.json'), JSON.stringify({ format: 'memory-landscape', version: 1, title: evil, things: [{ id: 'a', name: evil, detail: evil, region: evil }] }));
    await go(page);
    await button(page, 'Your copy').click();
    await page.locator('input[type=file]').setInputFiles(join(tmp, 'evil.json'));
    await page.getByText('1 thing added.').waitFor();
    await button(page, 'Index').click();
    await page.locator('.index button').click();
    await button(page, 'Try to recall it').click();
    await button(page, 'Show me').click();
    assert.equal(await page.evaluate(() => window.hit), undefined);
    assert.equal(await page.locator('img').count(), 0);
  }],
  ['two tabs see and keep each other’s things', {}, async (page, context) => {
    await own(page, ['one', '']);
    await page.keyboard.press('Escape');
    const other = await context.newPage();
    await go(other);
    await button(other, 'Add something').click();
    await other.fill('#name', 'two');
    await other.locator('#name').press('Enter');
    await page.locator('.peak', { hasText: 'two' }).waitFor({ state: 'attached' });
    await button(page, 'Add something').click();
    await page.fill('#name', 'three');
    await page.locator('#name').press('Enter');
    assert.deepEqual((await saved(other)).things.map((t) => t.name), ['one', 'two', 'three']);
  }],
  ['when the browser will not save, it says so', {}, async (page) => {
    await page.addInitScript(() => (Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }));
    await own(page, ['Sam', 'keeps bees']);
    await page.getByText(/would not save that/).waitFor();
    assert.equal(await page.locator('.peak').count(), 1);
  }],
  ['a damaged atlas is set aside and offered for saving', {}, async (page) => {
    await go(page);
    await page.evaluate(() => localStorage.setItem('memory-landscape', '{"broken'));
    await page.reload();
    await page.getByRole('heading', { name: 'Part of your atlas could not be read' }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('memory-landscape-damaged')), '{"broken');
  }],
  ['without WebGL everything still works, from the index', {}, async (page) => {
    await page.addInitScript(() => (HTMLCanvasElement.prototype.getContext = () => null));
    await own(page, ['Sam', 'keeps bees']);
    await button(page, 'Index').click();
    await page.locator('.index button').click();
    await button(page, 'Try to recall it').click();
    await button(page, 'Show me').click();
    await button(page, 'I had it').click();
    await button(page, 'Back to the map').click();
    assert.equal((await saved(page)).things[0].visits.length, 1);
  }],
  ['arrow keys go from name to name', {}, async (page) => {
    await go(page);
    await page.locator('.peak', { hasText: 'Ruy López' }).focus();
    await page.keyboard.press('ArrowDown');
    const after = await page.evaluate(() => document.activeElement.textContent);
    assert.ok(after && !after.includes('Ruy López'), after);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.textContent.replace(/[<>\d]+$/, '')), after.replace(/[<>\d]+$/, '')); // back where you were
  }],
  ['the time scale answers to the keyboard and says what it shows', {}, async (page) => {
    await go(page);
    const range = page.locator('input[type=range]');
    await range.press('End');
    assert.match(await range.getAttribute('aria-valuetext'), /^90 days from now: \d+ of 19 above water$/);
    await range.press('Home');
    assert.match(await page.locator('.say').textContent(), /^Before anything|ago:/);
  }],
  ['with reduced motion nothing moves by itself: a few frames to draw the map, then none', {}, async (page) => {
    await go(page);
    // However slow the machine: three seconds without a frame, before the twelfth frame. Anything that keeps moving gets there first.
    let n = -1;
    for (let now; (now = await page.evaluate(() => window.frames_)) !== n || n === 0; ) {
      n = now;
      assert.ok(n < 12, `${n} frames and still drawing`);
      await page.waitForTimeout(3000);
    }
    assert.equal(await page.locator('input[type=range]').inputValue(), '0');
  }],
  ['left alone, it stops drawing', { reducedMotion: 'no-preference' }, async (page) => {
    await go(page);
    await page.keyboard.press('Shift');
    await page.waitForTimeout(16_000);
    const n = await page.evaluate(() => window.frames_);
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => window.frames_), n);
  }],
  ['left alone, it stops drawing just as soon when every frame is very late', { reducedMotion: 'no-preference', viewport: { width: 480, height: 320 } }, async (page) => {
    await page.addInitScript(() => {
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (f) => raf((t) => setTimeout(() => f(t + 1300), 1300)) || 1; // slower than the slowest runner seen
    });
    await go(page);
    await page.keyboard.press('Shift');
    await page.waitForTimeout(16_000);
    const n = await page.evaluate(() => window.frames_);
    await page.waitForTimeout(2500);
    assert.equal(await page.evaluate(() => window.frames_), n);
  }],
  ['on a phone nothing is cut off, and everything is big enough to touch', phone, async (page) => {
    await go(page);
    const small = async (where) => {
      const bad = await page.evaluate(() => [...document.querySelectorAll('button, input:not([type=file]), textarea')].filter((b) => b.offsetParent && getComputedStyle(b).visibility !== 'hidden' && !b.classList.contains('peak')).map((b) => [b.textContent || b.id || b.type, b.getBoundingClientRect()]).filter(([, r]) => r.height < 44 || r.left < 0 || r.right > innerWidth).map(([t, r]) => `${t} ${Math.round(r.width)}x${Math.round(r.height)}`));
      assert.deepEqual(bad, [], where);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, where);
    };
    await small('map');
    await button(page, 'Try visiting one').tap();
    await small('visit');
    await button(page, 'Show me').tap();
    await small('shown');
    await button(page, 'I had it').tap();
    await small('risen');
    await button(page, 'Back to the map').tap();
    await button(page, 'Index').tap();
    await small('index');
    await button(page, 'Close').tap();
    await button(page, 'Start your own').tap();
    await small('add');
  }],
];

// The two that watch the clock go first, alone; the rest share the machine.
// Name part of a check to run only that: node scripts/browser.mjs "left alone"
const wanted = checks.filter(([name]) => name.includes(process.argv[2] ?? ''));
const queue = wanted.filter(([, o]) => o !== film);
for (const c of wanted.filter((q) => !queue.includes(q))) await check(...c);
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let c; (c = queue.shift()); ) await check(...c);
}));
await browser.close();
for (const [name, e] of results) console.log(e ? `✗ ${name}\n    ${String(e.message).split('\n').slice(0, 12).join('\n    ')}` : `✓ ${name}`);
const failed = results.filter(([, e]) => e).length;
console.log(`\n${results.length - failed} of ${results.length} browser checks passed`);
process.exit(failed ? 1 : 0);

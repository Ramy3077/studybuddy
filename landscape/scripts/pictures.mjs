// Takes the pictures in docs/ from the built page: npm run pictures
import { launch, page as url } from './chrome.mjs';

const out = (name) => new URL(`../docs/${name}.jpg`, import.meta.url).pathname;
const browser = await launch();
async function take(viewport, hour, steps) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  await page.goto(`${url}?hour=${hour}`);
  const shot = async (name) => {
    await page.waitForTimeout(700);
    await page.screenshot({ path: out(name), type: 'jpeg', quality: 82 });
  };
  await steps(page, shot);
  await page.close();
}
const press = (page, name) => page.getByRole('button', { name, exact: true }).click();
const ahead = (page) => page.locator('input[type=range]').evaluate((e) => ((e.value = '80'), e.dispatchEvent(new Event('input'))));
const wide = { width: 1360, height: 820 };
const phone = { width: 390, height: 844 };
await Promise.all([
  take(wide, 11, async (page, shot) => {
    await shot('today');
    await ahead(page);
    await shot('three-months');
  }),
  take(wide, 23, async (page, shot) => {
    await press(page, 'Try visiting one');
    await press(page, 'Show me');
    await press(page, 'I had it');
    await shot('visit-night');
  }),
  take(phone, 11, async (page, shot) => {
    await shot('phone-today');
    await press(page, 'Try visiting one');
    await shot('phone-visit');
    await press(page, 'Show me');
    await press(page, 'I had it');
    await shot('phone-risen');
  }),
  take(phone, 19, async (page, shot) => {
    await press(page, 'Start your own');
    await page.fill('#name', 'Sam from accounts');
    await page.fill('#detail', 'Two girls, Mia and Jo');
    await page.fill('#region', 'Work');
    await page.locator('#region').press('Enter');
    await shot('phone-first');
  }),
]);
await browser.close();

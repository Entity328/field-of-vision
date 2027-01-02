import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 800, height: 560 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto('http://127.0.0.1:4180/?seed=19470613&z=3410', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#authScreen:not(.is-hidden)', { timeout: 15000 }).catch(() => {});
await page.click('#authOffline');
await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('is-hidden'), null, { timeout: 110000 });
await page.waitForTimeout(500);
await page.click('#startButton');
await page.waitForTimeout(800);
// place the walker beside the pen and pick it up through interact()
const picked = await page.evaluate(() => {
  const w = window.__wheatfield;
  const pen = w.world.getNearestEpipen(w.player.position, 9999);
  if (!pen) return 'no-pen';
  w.player.position.set(pen.x + 0.5, w.player.position.y, pen.z);
  return w.player.pickUpEpipen(pen) ?? 'picked';
});
console.log('pickup:', picked);
const bagHasPen = await page.evaluate(() => window.__wheatfield.player.findEpipen()?.key ?? 'none');
console.log('bag:', bagHasPen);
// inject through the real UI: open the bag, click 注射, sample hp/resist before and after
await page.evaluate(() => {
  const w = window.__wheatfield;
  w.player.hp = 40; w.player.resist = 90;
});
await page.keyboard.press('KeyI');
await page.waitForTimeout(300);
const btn = await page.evaluate(() => !!document.querySelector('#inventoryList .inv-inject'));
await page.evaluate(() => document.querySelector('#inventoryList .inv-inject')?.click());
await page.waitForTimeout(2600);
const after = await page.evaluate(() => {
  const w = window.__wheatfield;
  return { hp: w.player.hp, resist: w.player.resist, penLeft: !!w.player.findEpipen() };
});
console.log('inject button:', btn, '| after:', JSON.stringify(after), '(want hp 70, resist 70, pen gone)');
console.log('ERRORS:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();

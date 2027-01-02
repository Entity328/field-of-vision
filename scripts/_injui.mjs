import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto('http://127.0.0.1:4180/?seed=19470613&z=3410', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#authScreen:not(.is-hidden)', { timeout: 15000 }).catch(() => {});
await page.click('#authOffline');
await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('is-hidden'), null, { timeout: 110000 });
await page.waitForTimeout(600);
await page.click('#startButton');
await page.waitForTimeout(1000);
// Grant an epipen through the debug surface (offline → no WS, but injection applies locally too)
const granted = await page.evaluate(() => {
  const w = window.__wheatfield;
  w.player.inventory.items.push({ key: 'epipen', name: '肾上腺素', massKg: 0.05, count: 1 });
  w.player.hp = 60; // wounded so the heal is visible
  return w.player.inventory.items.length;
});
console.log('epipen granted, bag rows:', granted);
// open bag
await page.keyboard.press('KeyI');
const bag = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('#inventoryList .inv-item')];
  const injectBtn = document.querySelector('#inventoryList .inv-inject');
  return { rows: rows.length, first: rows[0]?.textContent, hasInject: !!injectBtn, injectText: injectBtn?.textContent };
});
console.log('bag:', JSON.stringify(bag));
// tap 注射
await page.evaluate(() => document.querySelector('#inventoryList .inv-inject')?.click());
await page.waitForTimeout(400);
const mid = await page.evaluate(() => {
  const w = window.__wheatfield;
  // the glove is a camera child; find it
  let glove = null;
  w.player.camera.children.forEach((c) => { if (c.visible && c.type === 'Group') glove = true; });
  return { gloveVisible: !!glove, hp: w.player.hp, resist: w.player.resist, injecting: w.player.injecting };
});
console.log('mid-injection:', JSON.stringify(mid));
await page.waitForTimeout(2300);
const done = await page.evaluate(() => {
  const w = window.__wheatfield;
  return { hp: w.player.hp, resist: w.player.resist, bagRows: w.player.inventory.items.length, injecting: w.player.injecting };
});
console.log('after injection:', JSON.stringify(done), '(want hp 90, resist 80, bag 0)');
console.log('ERRORS:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();

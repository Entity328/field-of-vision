import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto('http://127.0.0.1:4180/?seed=19470613&z=3410', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#authScreen:not(.is-hidden)', { timeout: 15000 }).catch(() => {});
await page.click('#authOffline');
await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('is-hidden'), null, { timeout: 110000 });
await page.waitForTimeout(600);
await page.click('#startButton');
await page.waitForTimeout(1000);
await page.evaluate(() => {
  const w = window.__wheatfield;
  w.player.inventory.items.push({ key: 'epipen', name: '肾上腺素', massKg: 0.05, count: 1 });
  w.player.hp = 60;
});
await page.keyboard.press('KeyI');
await page.waitForTimeout(300);
await page.evaluate(() => document.querySelector('#inventoryList .inv-inject')?.click());
// sample the glove + hp over 4 s
for (let i = 0; i < 8; i++) {
  await page.waitForTimeout(500);
  const s = await page.evaluate(() => {
    const w = window.__wheatfield;
    let vis = null;
    w.player.camera.children.forEach((c) => { if (c.type === 'Group') vis = c.visible; });
    return { vis, hp: w.player.hp, injecting: w.player.injecting };
  });
  console.log(i * 500 + 'ms:', JSON.stringify(s));
}
await browser.close();
// (appended inline check) — read resist after the same run:

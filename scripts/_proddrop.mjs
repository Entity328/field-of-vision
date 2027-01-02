// On the PROD bundle: walk to the shop with a CDP touch-drag on the stick zone,
// pick the canister via the prompt pill, then REAL-tap 丢弃.
import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage','--blink-settings=primaryHoverType=4,availableHoverTypes=4,primaryPointerType=4,availablePointerTypes=4'] });
const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const logs = [];
page.on('console', (m) => logs.push(m.text().slice(0, 140)));
await page.goto('http://127.0.0.1:4173/?seed=19470613&touch=1&z=3410', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#authScreen:not(.is-hidden)', { timeout: 15000 }).catch(() => {});
await page.evaluate(() => document.getElementById('authOffline').click());
await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('is-hidden'), null, { timeout: 110000 });
await page.waitForTimeout(800);
await page.evaluate(() => document.getElementById('startButton').click());
await page.waitForTimeout(1500);
const cdp = await ctx.newCDPSession(page);
async function touchDrag(x0, y0, x1, y1, steps = 10, holdMs = 60) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (x1 - x0) * i / steps, y: y0 + (y1 - y0) * i / steps }] });
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(holdMs);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
// Find the canister direction relative to the walker via the minimap? Simpler: the shop is east or west of
// the road. Try walking east (right) — drag the stick to the RIGHT: stick zone bottom-left, drag right = +x.
// Walker yaw starts at PI (facing -Z?). Instead of guessing, drag toward +x (east) for ~2.5s:
const zone = await page.evaluate(() => { const r = document.getElementById('touchStickZone').getBoundingClientRect(); return { x: r.left + 50, y: r.top + 140 }; });
for (let i = 0; i < 10; i++) {
  await touchDrag(zone.x, zone.y, zone.x + 50, zone.y, 6, 100);
  await page.waitForTimeout(150);
  const prompt = await page.evaluate(() => ({
    vis: !document.getElementById('interactionPrompt')?.classList.contains('is-hidden'),
    text: document.getElementById('interactionPrompt')?.textContent?.trim() ?? null,
  }));
  if (prompt.vis && prompt.text.includes('油桶')) { console.log('canister prompt at try', i); break; }
}
const p = await page.evaluate(() => document.getElementById('interactionPrompt')?.textContent?.trim() ?? null);
console.log('prompt now:', p);
if (p && p.includes('油桶')) {
  // tap the prompt pill (interact) — pick the canister up
  const pill = await page.evaluate(() => { const r = document.getElementById('interactionPrompt').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.touchscreen.tap(pill.x, pill.y);
  await page.waitForTimeout(900);
  // open the bag via the touch button
  const bagBtn = await page.evaluate(() => { const r = document.getElementById('touchInventory').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.touchscreen.tap(bagBtn.x, bagBtn.y);
  await page.waitForTimeout(700);
  const bag = await page.evaluate(() => ({
    open: document.getElementById('inventoryBox')?.classList.contains('is-open'),
    rows: document.querySelectorAll('#inventoryList .inv-item').length,
    btn: (() => { const b = document.querySelector('#inventoryList .inv-drop'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })(),
  }));
  console.log('bag:', JSON.stringify(bag));
  if (bag.btn) {
    await page.touchscreen.tap(bag.btn.x, bag.btn.y);
    await page.waitForTimeout(900);
    const after = await page.evaluate(() => ({
      rows: document.querySelectorAll('#inventoryList .inv-item').length,
      toast: document.getElementById('miniToast')?.textContent ?? null,
    }));
    console.log('after real 丢弃 tap on PROD:', JSON.stringify(after));
  }
}
console.log('LOGS:', logs.slice(-8));
console.log('ERRORS:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();

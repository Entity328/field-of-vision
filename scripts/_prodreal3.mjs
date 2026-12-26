import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage','--blink-settings=primaryHoverType=4,availableHoverTypes=4,primaryPointerType=4,availablePointerTypes=4'] });
const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto('http://127.0.0.1:4173/?seed=19470613&touch=1&z=3410', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#authScreen:not(.is-hidden)', { timeout: 15000 }).catch(() => {});
await page.evaluate(() => document.getElementById('authOffline').click());
await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('is-hidden'), null, { timeout: 110000 });
await page.waitForTimeout(800);
await page.evaluate(() => document.getElementById('startButton').click());
await page.waitForTimeout(1200);
// teleport to the store through the chat, then close the chat
await page.evaluate(() => document.getElementById('touchChat').click());
await page.waitForTimeout(400);
await page.evaluate(() => {
  const input = document.getElementById('chatInput');
  input.value = '/tp #store';
  input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', key: 'Enter', bubbles: true }));
  input.closest('form')?.requestSubmit();
});
await page.waitForTimeout(3500);
await page.evaluate(() => document.getElementById('touchChat').click());
await page.waitForTimeout(600);
const cdp = await ctx.newCDPSession(page);
async function drag(x0, y0, x1, y1, steps = 8, holdMs = 250) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (x1 - x0) * i / steps, y: y0 + (y1 - y0) * i / steps }] });
    await page.waitForTimeout(50);
  }
  await page.waitForTimeout(holdMs);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
const zone = await page.evaluate(() => { const r = document.getElementById('touchStickZone').getBoundingClientRect(); return { x: r.left + 60, y: r.top + 150 }; });
// drag toward +x (east side of the road where the store stands at z=3410)
let reached = false;
for (let i = 0; i < 60 && !reached; i++) {
  await drag(zone.x, zone.y, zone.x + 52, zone.y, 6, 300);
  const prompt = await page.evaluate(() => ({
    vis: !document.getElementById('interactionPrompt')?.classList.contains('is-hidden'),
    text: document.getElementById('interactionPrompt')?.textContent?.trim() ?? '',
  }));
  if (prompt.vis && prompt.text.includes('油桶')) { reached = true; console.log('canister prompt after', i, 'drags'); }
}
if (!reached) { console.log('never reached a canister'); await browser.close(); process.exit(0); }
// tap the prompt pill to pick it up
const pill = await page.evaluate(() => { const r = document.getElementById('interactionPrompt').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
await page.touchscreen.tap(pill.x, pill.y);
await page.waitForTimeout(900);
const bagBtn = await page.evaluate(() => { const r = document.getElementById('touchInventory').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
await page.touchscreen.tap(bagBtn.x, bagBtn.y);
await page.waitForTimeout(800);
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
  console.log('after REAL 丢弃 tap:', JSON.stringify(after));
  console.log(after.rows === 0 && /丢下/.test(after.toast ?? '') ? 'DROP WORKS ON TOUCH (PROD)' : 'DROP STILL BROKEN');
}
console.log('ERRORS:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();

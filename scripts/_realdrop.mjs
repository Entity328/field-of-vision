import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage','--blink-settings=primaryHoverType=4,availableHoverTypes=4,primaryPointerType=4,availablePointerTypes=4'] });
const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const logs = [];
page.on('console', (m) => logs.push(m.text().slice(0, 140)));
await page.goto('http://127.0.0.1:4180/?seed=19470613&touch=1&z=3410', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#authScreen:not(.is-hidden)', { timeout: 15000 }).catch(() => {});
await page.evaluate(() => document.getElementById("authOffline").click());
await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('is-hidden'), null, { timeout: 110000 });
await page.waitForTimeout(800);
await page.evaluate(() => document.getElementById("startButton").click());
await page.waitForTimeout(1500);
await page.evaluate(() => {
  const w = window.__wheatfield;
  const can = w.world.getNearestOilCanister(w.player.position, 9999);
  w.player.pickUpOilCanister(can);
});
await page.evaluate(() => document.getElementById('touchInventory').click());
await page.waitForTimeout(700);
const st = await page.evaluate(() => ({
  open: document.getElementById('inventoryBox')?.classList.contains('is-open'),
  rows: document.querySelectorAll('#inventoryList .inv-item').length,
  // geometry of the first drop button vs the stick zone:
  btn: (() => { const b = document.querySelector('#inventoryList .inv-drop'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })(),
  zone: (() => { const z = document.getElementById('touchStickZone'); const r = z.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })(),
}));
console.log('state:', JSON.stringify(st));
// instrument: catch all pointer/click events
await page.evaluate(() => {
  for (const t of ['pointerdown', 'pointerup', 'click']) {
    document.addEventListener(t, (e) => console.log('EV', t, e.target.id || e.target.className || e.target.tagName), true);
  }
});
if (st.rows > 0 && st.btn) {
  await page.touchscreen.tap(st.btn.x + st.btn.w / 2, st.btn.y + st.btn.h / 2);
  await page.waitForTimeout(900);
  const after = await page.evaluate(() => ({
    rows: document.querySelectorAll('#inventoryList .inv-item').length,
    miniToast: document.getElementById('miniToast')?.textContent ?? null,
  }));
  console.log('after real touch tap:', JSON.stringify(after));
}
console.log('LOGS:', logs.slice(-14));
console.log('ERRORS:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();

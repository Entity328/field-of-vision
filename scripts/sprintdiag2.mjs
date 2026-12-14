import { chromium } from 'playwright';
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(90000);
await page.goto('http://127.0.0.1:4173/?touch=1', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 240000 });
await page.evaluate(() => {
  window.__log = [];
  for (const type of ['pointerdown', 'pointerup', 'pointerleave', 'pointercancel']) {
    document.addEventListener(type, (e) => window.__log.push(`${type}:${e.target.id || e.target.className || e.target.tagName}`), true);
  }
});
await page.tap('#startButton');
await page.waitForTimeout(1500);
console.log(await page.evaluate(() => {
  const btn = document.getElementById('touchSprint');
  const r = btn.getBoundingClientRect();
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  const el = document.elementFromPoint(x, y);
  const stack = document.elementsFromPoint(x, y).map((e) => `${e.id || e.tagName}.${(e.className || '').toString().slice(0, 20)}`);
  return JSON.stringify({ x, y, hit: el?.id || el?.tagName, stack, btnPE: getComputedStyle(btn).pointerEvents, layerPE: getComputedStyle(document.getElementById('touchLayer')).pointerEvents, startPE: getComputedStyle(document.getElementById('startScreen')).pointerEvents, startVis: getComputedStyle(document.getElementById('startScreen')).visibility });
}));
await page.mouse.move(712, 334);
await page.mouse.down();
await page.waitForTimeout(400);
console.log('log', JSON.stringify(await page.evaluate(() => window.__log)));
await page.mouse.up();
await page.waitForTimeout(200);
console.log('final', JSON.stringify(await page.evaluate(() => ({ log: window.__log, ts: window.__wheatfield.player.touchSprint }))));
await browser.close();

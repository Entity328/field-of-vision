import { chromium } from 'playwright';
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(90000);
page.on('console', (m) => console.log('[console]', m.text()));
await page.goto('http://127.0.0.1:4173/?touch=1', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 240000 });
await page.evaluate(() => {
  window.__log = [];
  const btn = document.getElementById('touchSprint');
  for (const type of ['pointerdown', 'pointerup', 'pointerleave', 'pointercancel', 'pointerenter', 'lostpointercapture']) {
    btn.addEventListener(type, (e) => window.__log.push(`${type}:${e.pointerId}`), true);
  }
  const r = btn.getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  window.__log.push(`hit=${hit?.id || hit?.tagName}.${hit?.className}`);
});
await page.tap('#startButton');
await page.waitForTimeout(1200);
const box = await page.evaluate(() => {
  const r = document.getElementById('touchSprint').getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, rect: [r.x, r.y, r.width, r.height] };
});
console.log('box', JSON.stringify(box));
await page.mouse.move(box.x, box.y);
await page.mouse.down();
await page.waitForTimeout(300);
console.log('log', JSON.stringify(await page.evaluate(() => window.__log)));
console.log('state', JSON.stringify(await page.evaluate(() => ({
  touchSprint: window.__wheatfield.player.touchSprint,
  active: document.getElementById('touchSprint').classList.contains('is-active'),
}))));
await page.mouse.up();
await browser.close();

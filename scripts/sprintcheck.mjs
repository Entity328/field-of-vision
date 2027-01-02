// Focused check: the round sprint button really puts the walker into a run.
import { chromium } from 'playwright';
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(90000);
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('http://127.0.0.1:4173/?touch=1', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 240000 });
await page.tap('#startButton');
// The software rasteriser here runs at about one frame per second, so the
// HUD's fade-in needs to be waited out before touching anything in it.
await page.waitForFunction(
  () => {
    const hud = document.getElementById('hud');
    const s = getComputedStyle(hud);
    return s.visibility === 'visible' && Number(s.opacity) > 0.9;
  },
  null,
  { timeout: 120000 },
);
const box = await page.evaluate(() => {
  const r = document.getElementById('touchSprint').getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
await page.mouse.move(box.x, box.y);
await page.mouse.down();
await page.waitForTimeout(500);
const held = await page.evaluate(() => ({
  touchSprint: window.__wheatfield.player.touchSprint,
  active: document.getElementById('touchSprint').classList.contains('is-active'),
  speed: Math.hypot(window.__wheatfield.player.velocity.x, window.__wheatfield.player.velocity.z).toFixed(2),
}));
await page.evaluate(() => window.__wheatfield.player.setAnalog(0, 1));
await page.waitForTimeout(2200);
const running = await page.evaluate(() => Math.hypot(window.__wheatfield.player.velocity.x, window.__wheatfield.player.velocity.z).toFixed(2));
await page.mouse.up();
await page.evaluate(() => window.__wheatfield.player.setAnalog(0, 0));
await page.waitForTimeout(400);
const released = await page.evaluate(() => window.__wheatfield.player.touchSprint);
console.log(JSON.stringify({ held, running, released, box }));
await browser.close();

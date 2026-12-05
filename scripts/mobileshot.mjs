// Phone screenshots: the landscape start screen, the HUD while the thumb is
// on the stick, and the reading card.
import { chromium } from 'playwright';

const PHONE = { width: 844, height: 390 };
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: PHONE, hasTouch: true, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(90000);
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('http://127.0.0.1:4173/?touch=1', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 240000 });
await page.waitForTimeout(1200);
await page.screenshot({ path: 'shots/mobile-title.png', timeout: 180000 });
console.log('shot mobile-title');

await page.tap('#startButton');
await page.waitForTimeout(800);
// The software rasteriser runs at ~1 fps here; wait for the HUD fade-in so
// taps are not swallowed by an element that is still hidden.
await page.waitForFunction(
  () => {
    const s = getComputedStyle(document.getElementById('hud'));
    return s.visibility === 'visible' && Number(s.opacity) > 0.9;
  },
  null,
  { timeout: 120000 },
);
await page.waitForTimeout(1800);
await page.screenshot({ path: 'shots/mobile-play.png', timeout: 180000 });
console.log('shot mobile-play');

// Hold the stick forward so the ring and the knob are on screen.
await page.mouse.move(150, 300);
await page.mouse.down();
await page.mouse.move(150, 245, { steps: 5 });
await page.waitForTimeout(2200);
await page.screenshot({ path: 'shots/mobile-stick.png', timeout: 180000 });
await page.mouse.up();
console.log('shot mobile-stick');

// Teleport next to a sign and open it with a tap on the pill.
await page.evaluate(() => {
  const api = window.__wheatfield;
  const player = api.player;
  let best = null;
  for (const chunk of api.world.roadChunks.values()) {
    for (const sign of chunk.signs) {
      const d = Math.hypot(sign.x - player.position.x, sign.z - player.position.z);
      if (!best || d < best.d) best = { ...sign, d };
    }
  }
  if (!best) return;
  player.position.x = best.x + 1.5;
  player.position.z = best.z + 0.4;
  player.feetY = api.world.surfaceHeight(player.position.x, player.position.z, player.feetY);
  player.yaw = Math.PI;
  player.pitch = -0.06;
  api.world.update(player.position.x, player.position.z);
});
await page.waitForTimeout(2600);
await page.screenshot({ path: 'shots/mobile-prompt.png', timeout: 180000 });
console.log('shot mobile-prompt');

const shown = await page.evaluate(() => !document.getElementById('interactionPrompt').classList.contains('is-hidden'));
if (shown) {
  await page.tap('#interactionPrompt');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'shots/mobile-reader.png', timeout: 180000 });
  console.log('shot mobile-reader');
}
await browser.close();
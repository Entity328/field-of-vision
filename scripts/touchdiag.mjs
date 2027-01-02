import { chromium, devices } from 'playwright';
const device = devices['iPhone 13 landscape'];
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'],
});
const context = await browser.newContext({ ...device, hasTouch: true, isMobile: true });
const page = await context.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('http://127.0.0.1:4173/?touch=1', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 240000 });
console.log('booted');
console.log(await page.evaluate(() => {
  const btn = document.getElementById('startButton');
  const r = btn.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const el = document.elementFromPoint(cx, cy);
  return JSON.stringify({ rect: { x: r.x, y: r.y, w: r.width, h: r.height }, cx, cy, hit: el?.id || el?.className, dpr: devicePixelRatio, vw: innerWidth, vh: innerHeight });
}));
const t0 = Date.now();
console.log('frames in 6s:', await page.evaluate(() => new Promise((res) => {
  let n = 0; const t = performance.now();
  const tick = () => { n += 1; if (performance.now() - t < 6000) requestAnimationFrame(tick); else res(n); };
  requestAnimationFrame(tick);
})), 'wall', Date.now() - t0);
try {
  await page.tap('#startButton', { timeout: 15000 });
  console.log('tap ok');
} catch (e) { console.log('tap failed', e.message.split('\n')[0]); }
console.log('started?', await page.evaluate(() => !document.getElementById('startScreen').classList.contains('is-hidden')));
await browser.close();

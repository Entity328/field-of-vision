// Layout probe for the responsive/touch CSS. It never waits for the world to
// generate: only computed styles matter here.
import { chromium } from 'playwright';

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});

const cases = [
  { name: 'desktop', viewport: { width: 1280, height: 720 }, touch: false, query: '?touch=0' },
  { name: 'laptop', viewport: { width: 1024, height: 700 }, touch: false, query: '?touch=0' },
  { name: 'phone-portrait', viewport: { width: 390, height: 844 }, touch: true, query: '?touch=1' },
  { name: 'phone-landscape', viewport: { width: 844, height: 390 }, touch: true, query: '?touch=1' },
  { name: 'tablet', viewport: { width: 1024, height: 768 }, touch: true, query: '?touch=1' },
];

for (const item of cases) {
  const context = await browser.newContext({ viewport: item.viewport, hasTouch: item.touch, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:4173/${item.query}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('#startScreen', { timeout: 60000 });
  await page.waitForTimeout(1200);
  const result = await page.evaluate(() => {
    const show = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return 'missing';
      return getComputedStyle(el).display;
    };
    const rect = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
    };
    return {
      touch: document.documentElement.classList.contains('is-touch'),
      stick: show('#touchStickZone'),
      map: show('.map-panel'),
      hint: show('.controls-hint'),
      rotate: show('#rotateNotice'),
      startCopy: show('.start-copy'),
      stickZone: rect('#touchStickZone'),
      prompt: rect('#interactionPrompt'),
      buttons: rect('.touch-buttons'),
      frame: rect('.start-frame'),
      button: rect('#startButton'),
      scroll: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
      inner: [innerWidth, innerHeight],
    };
  });
  console.log(item.name.padEnd(16), JSON.stringify(result));
  await context.close();
}

await browser.close();
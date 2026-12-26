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
const dump = () => page.evaluate(() => {
  const out = [];
  let el = document.getElementById('touchSprint');
  while (el && el !== document.documentElement) {
    const s = getComputedStyle(el);
    out.push(`${el.tagName}#${el.id || '-'}.${(el.className || '').toString().split(' ')[0]} d=${s.display} v=${s.visibility} pe=${s.pointerEvents} z=${s.zIndex} op=${s.opacity}`);
    el = el.parentElement;
  }
  return out;
});
console.log('before start');
console.log((await dump()).join('\n'));
await page.tap('#startButton');
await page.waitForTimeout(1600);
console.log('after start');
console.log((await dump()).join('\n'));
console.log(await page.evaluate(() => {
  const btn = document.getElementById('touchSprint');
  const r = btn.getBoundingClientRect();
  return JSON.stringify({ rect: [r.x, r.y, r.width, r.height], stack: document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2).map((e) => e.id || e.tagName) });
}));
await browser.close();

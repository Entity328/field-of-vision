import { chromium } from 'playwright';
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() !== 'debug') console.log('[log]', m.text()); });
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 180000 });
console.log('booted');
console.log(await page.evaluate(() => {
  const api = window.__wheatfield;
  api.enterGame();
  const all = api.structuresNear(0, 8);
  return JSON.stringify({ count: all.length, first: all[0] });
}));
console.log('step1 ok');
console.log(await page.evaluate(() => {
  const api = window.__wheatfield;
  const w = api.world;
  const all = api.structuresNear(0, 8);
  const b = all.find((s) => s.kind === 'bridge');
  const bmid = (b.z0 + b.z1) / 2;
  api.flyTo({ x: b.x0 + 40, y: 9, z: b.z0 - 2, tx: b.x0, ty: -4, tz: bmid });
  return JSON.stringify({ b, bmid, cameras: 1 });
}));
console.log('step2 ok');
console.log(await page.evaluate(() => {
  const map = window.__wheatfield.describeView(40, 14);
  return map.lines.join('\n');
}));
console.log('step3 ok');
await browser.close();

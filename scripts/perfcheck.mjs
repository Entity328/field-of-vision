import { chromium } from 'playwright';
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 180000 });
await page.evaluate(() => window.__wheatfield.enterGame());
const shot = async (name, setup) => {
  await page.evaluate(setup);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `shots/${name}.png`, timeout: 120000 });
};
const z = 30;
await shot('cmp-normal', () => {
  const api = window.__wheatfield;
  const z = 30;
  const c = api.world.getRoadContext(z);
  api.flyTo({ x: c.x + 2, y: c.y + 2.4, z, yaw: Math.PI, pitch: -0.02 });
});
await shot('cmp-noshadow', () => {
  const api = window.__wheatfield;
  api.environment.sun.castShadow = false;
  api.render();
});
await shot('cmp-nosun', () => {
  const api = window.__wheatfield;
  api.environment.sun.intensity = 0;
  api.render();
});
const perf = await page.evaluate(() => {
  const api = window.__wheatfield;
  api.environment.sun.castShadow = true;
  api.environment.sun.intensity = 2.4;
  const renderer = api.world.scene && window.__wheatfield.render;
  const times = [];
  for (let i = 0; i < 3; i += 1) {
    const t = performance.now();
    api.render();
    times.push(Math.round(performance.now() - t));
  }
  const info = { renderTimes: times };
  const gl = document.getElementById('game').getContext('webgl2');
  info.renderer = gl ? gl.getParameter(gl.RENDERER) : null;
  return info;
});
console.log(JSON.stringify(perf));
await browser.close();

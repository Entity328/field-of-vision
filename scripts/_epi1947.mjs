import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 800, height: 560 } });
await page.goto('http://127.0.0.1:4180/?seed=19470613&z=3410', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#authScreen:not(.is-hidden)', { timeout: 15000 }).catch(() => {});
await page.click('#authOffline');
await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('is-hidden'), null, { timeout: 110000 });
await page.waitForTimeout(500);
await page.click('#startButton');
await page.waitForTimeout(900);
const r = await page.evaluate(() => {
  const w = window.__wheatfield;
  const pens = [];
  for (const ch of w.world.roadChunks.values()) for (const st of ch.stations ?? []) for (const p of st.epipens ?? []) pens.push({ key: p.key, x: p.x, z: p.z });
  const gone = [...w.world.worldState.keys()].filter((k) => k.startsWith('gone:epipen'));
  return { pens, gone };
});
console.log(JSON.stringify(r));
await browser.close();

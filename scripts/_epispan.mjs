import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 800, height: 560 } });
let withPen = 0; let total = 0; let seeded = [];
for (const seed of ['111', '222', '333', '444', '555', '666', '777', '888']) {
  try {
    await page.goto(`http://127.0.0.1:4180/?seed=${seed}&z=3410`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('#authScreen:not(.is-hidden)', { timeout: 15000 }).catch(() => {});
    await page.click('#authOffline');
    await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('is-hidden'), null, { timeout: 110000 }).catch(() => {});
    await page.waitForTimeout(400);
    await page.click('#startButton').catch(() => {});
    await page.waitForTimeout(800);
  } catch { seeded.push(seed + ':TIMEOUT'); continue; }
  const r = await page.evaluate(() => {
    const w = window.__wheatfield;
    const pens = [];
    for (const ch of w.world.roadChunks.values()) for (const st of ch.stations ?? []) for (const p of st.epipens ?? []) pens.push(p.key);
    return pens;
  });
  total += 1; withPen += r.length > 0 ? 1 : 0;
  seeded.push(seed + ':' + (r.length ? 'pen' : 'none'));
}
console.log('shops with epipen:', withPen + '/' + total, JSON.stringify(seeded));
await browser.close();

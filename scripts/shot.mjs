import { chromium } from 'playwright';

const executablePath = process.env.CHROME_PATH;
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (msg) => logs.push(`[console:${msg.type()}] ${msg.text()}`));
page.on('pageerror', (err) => logs.push(`[pageerror] ${err.stack || err.message}`));
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 120000 }).catch(() => {});
await page.waitForTimeout(3000);
await page.screenshot({ path: 'shots/start.png' });
await page.evaluate(() => window.__wheatfield?.enterGame());
await page.waitForTimeout(1200);
await page.screenshot({ path: 'shots/spawn.png' });
const biomes = ['wheat', 'desert', 'snow', 'plains'];
for (const biome of biomes) {
  await page.evaluate((key) => {
    const api = window.__wheatfield;
    const z = api.findBiome(key, 0);
    api.teleport(z, 2);
    api.setView(Math.PI, -0.03);
  }, biome);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `shots/${biome}.png` });
}
console.log(logs.join('\n'));
console.log(await page.evaluate(() => ({
  roadChunks: window.__wheatfield?.world.roadChunks.size,
  tiles: window.__wheatfield?.world.tiles.size,
  stats: [...window.__wheatfield?.world.tiles.values() ?? []].slice(0, 3).map((t) => t.stats),
  biome: window.__wheatfield?.player ? window.__wheatfield.world.getDominantBiome(window.__wheatfield.player.position.z) : null,
  render: window.__wheatfield?.environment ? true : false,
})));
await browser.close();

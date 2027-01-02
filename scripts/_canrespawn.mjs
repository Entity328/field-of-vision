import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 800, height: 560 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto('http://127.0.0.1:4180/?seed=19470613&z=3410', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#authScreen:not(.is-hidden)', { timeout: 15000 }).catch(() => {});
await page.click('#authOffline');
await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('is-hidden'), null, { timeout: 110000 });
await page.waitForTimeout(800);
await page.click('#startButton');
await page.waitForTimeout(1500);
const r = await page.evaluate(() => {
  const w = window.__wheatfield;
  const world = w.world, player = w.player;
  const can = world.getNearestOilCanister(player.position, 9999);
  if (!can) return 'no-canister';
  const key = can.key;
  player.pickUpOilCanister(can); // removes it, no worldState record now
  const recorded = world.worldState.has('gone:' + key);
  // rebuild the chunk
  const idx = Math.floor(can.z / 64);
  const chunk = world.roadChunks.get(idx);
  if (chunk) world.disposeRoadChunk(chunk);
  world.buildRoadChunk(idx);
  let back = false;
  for (const ch of world.roadChunks.values()) {
    for (const st of ch.stations ?? []) {
      for (const c of st.canisters ?? []) if (c.key === key) back = true;
    }
  }
  return { recorded: recorded, respawned: back };
});
console.log(JSON.stringify(r), '| expect: recorded=false, respawned=true');
console.log('ERRORS:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();

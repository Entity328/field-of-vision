// One semantic viewport map per process (the headless browser is memory tight).
import { chromium } from 'playwright';
const want = process.argv[2] ?? 'tunnel-inside';
const withDepth = process.argv[3] === 'depth';
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 180000 });
const result = await page.evaluate((name) => {
  const api = window.__wheatfield;
  const world = api.world;
  api.enterGame();
  const all = api.structuresNear(0, 8);
  const tunnel = all.find((s) => s.kind === 'tunnel');
  const bridge = all.find((s) => s.kind === 'bridge');
  const tmid = (tunnel.z0 + tunnel.z1) / 2;
  const bmid = (bridge.z0 + bridge.z1) / 2;
  const bDeck = (bridge.deck0 + bridge.deck1) / 2;
  const bx = (bridge.x0 + bridge.x1) / 2;
  let pos;
  if (name === 'tunnel-inside') pos = (() => { const c = world.getRoadContext(tmid - 9); return { x: c.x + 1.1, y: c.y + 1.7, z: tmid - 9, tx: c.x + 1.1, ty: c.y + 1.2, tz: tmid + 40 }; })();
  if (name === 'tunnel-exit') pos = (() => { const c = world.getRoadContext(tunnel.z1 - 6); return { x: c.x + 1.1, y: c.y + 1.7, z: tunnel.z1 - 6, tx: c.x, ty: c.y + 1.2, tz: tunnel.z1 + 60 }; })();
  if (name === 'bridge-deck') pos = (() => { const c = world.getRoadContext(bridge.z0 + 4); return { x: c.x + 1.1, y: c.y + 1.75, z: bridge.z0 + 4, tx: c.x + 1, ty: c.y + 1.2, tz: bridge.z0 + 40 }; })();
  if (name === 'bridge-side') pos = { x: bridge.x0 + 42, y: 10, z: bridge.z0 - 2, tx: bridge.x0, ty: -4, tz: bmid };
  if (name === 'bridge-close') pos = { x: bx + 30, y: bDeck + 5.5, z: bmid + 6, tx: bx, ty: bDeck - 5.5, tz: bmid };
  if (name === 'bridge-under') pos = { x: bx + 9, y: world.heightAt(bx + 9, bmid + 14) + 2.2, z: bmid + 14, tx: bx, ty: bDeck - 0.6, tz: bmid };
  if (name === 'bridge-approach') pos = (() => { const c = world.getRoadContext(bridge.z0 - 26); return { x: c.x + 7.5, y: c.y + 2.4, z: bridge.z0 - 26, tx: bx, ty: bDeck + 1, tz: bmid }; })();
  if (name === 'mountain') pos = (() => { const c = world.getRoadContext(tmid - 60); return { x: c.x + 40, y: 22, z: tmid - 120, tx: c.x, ty: 8, tz: tmid }; })();
  api.flyTo(pos);
  const map = api.describeView(64, 24);
  return { pos, lines: map.lines, depths: map.distances };
}, want);
console.log(`### ${want}`, JSON.stringify(result.pos));
if (withDepth) {
  for (let i = 0; i < result.lines.length; i += 1) {
    console.log(result.lines[i] + '  ' + result.depths[i]);
  }
} else {
  console.log(result.lines.join('\n'));
}
await browser.close();
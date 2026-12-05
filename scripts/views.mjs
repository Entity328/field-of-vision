// Prints semantic viewport maps (what the camera sees) for the set pieces.
import { chromium } from 'playwright';
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 180000 });
await page.evaluate(() => window.__wheatfield.enterGame());

const plan = await page.evaluate(() => {
  const api = window.__wheatfield;
  const all = api.structuresNear(0, 8);
  return { tunnel: all.find((s) => s.kind === 'tunnel'), bridge: all.find((s) => s.kind === 'bridge') };
});

const which = process.argv[2] ?? 'all';
async function view(name, spec) {
  const map = await page.evaluate((s) => {
    const api = window.__wheatfield;
    const world = api.world;
    let pos = { ...s };
    if (s.roadZ !== undefined) {
      const c = world.getRoadContext(s.roadZ);
      pos = { x: c.x + (s.offset ?? 0), y: c.y + (s.lift ?? 1.8), z: s.roadZ };
      if (s.tx === undefined) {
        pos.tx = c.x + (s.txOffset ?? 0);
        pos.ty = c.y + (s.tyLift ?? 1);
        pos.tz = s.roadZ + (s.tzForward ?? 40);
      }
    }
    api.flyTo(pos);
    return api.describeView(s.cols ?? 52, s.rows ?? 20);
  }, spec);
  console.log(`\n### ${name}  ${JSON.stringify(spec)}`);
  console.log(map.lines.join('\n'));
}

const { tunnel, bridge } = plan;
if (tunnel && (which === 'all' || which === 'tunnel')) {
  const mid = (tunnel.z0 + tunnel.z1) / 2;
  await view('tunnel-mouth', { roadZ: tunnel.z0 - 9, lift: 1.9 });
  await view('tunnel-inside', { roadZ: mid - 10, lift: 1.75 });
}
if (bridge && (which === 'all' || which === 'bridge')) {
  const bmid = (bridge.z0 + bridge.z1) / 2;
  await view('bridge-deck', { roadZ: bridge.z0 + 4, lift: 1.8, tzForward: 30 });
  await view('bridge-side', { x: bridge.x0 + 45, y: 12, z: bridge.z0 - 4, tx: bridge.x0, ty: -3, tz: bmid, cols: 64, rows: 22 });
}
await browser.close();

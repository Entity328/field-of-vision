// Walks the debug camera around the new set pieces and saves screenshots.
// Usage: node scripts/shots.mjs [filter]   (filter matches a name substring)
import { chromium } from 'playwright';

const filter = process.argv[2] ?? '';
const executablePath = process.env.CHROME_PATH;
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (msg) => {
  if (msg.type() === 'error' || msg.type() === 'warning') logs.push(`[${msg.type()}] ${msg.text()}`);
});
page.on('pageerror', (err) => logs.push(`[pageerror] ${err.stack || err.message}`));
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 180000 });
await page.evaluate(() => {
  window.__wheatfield.enterGame();
  window.__wheatfield.hideHud();
});
await page.waitForTimeout(1500);

const plan = await page.evaluate(() => {
  const api = window.__wheatfield;
  const world = api.world;
  const structures = api.structuresNear(0, 14);
  const tunnel = structures.find((s) => s.kind === 'tunnel');
  const bridge = structures.find((s) => s.kind === 'bridge');
  const wheatZ = api.findBiome('wheat', 0);
  let snowZ = api.findBiome('snow', 0);
  for (let z = snowZ; z < snowZ + 500; z += 4) {
    if (world.getSectionAt(z) || world.getSectionAt(z + 26) || world.getSectionAt(z - 26)) continue;
    snowZ = z;
    break;
  }
  const ctx = (z) => {
    const c = world.getRoadContext(z);
    return { x: c.x, y: c.y, z };
  };
  return { structures, tunnel, bridge, wheatZ, snowZ, ctx: {
    tApproach: ctx(tunnel.z0 - 52),
    tMouth: ctx(tunnel.z0 - 18),
    tInside: ctx((tunnel.z0 + tunnel.z1) / 2),
    tExit: ctx(tunnel.z1 - 9),
    tMid: ctx((tunnel.z0 + tunnel.z1) / 2),
    bEnter: ctx(bridge.z0 - 26),
    bDeck: ctx(bridge.z0 + 8),
    bMid: ctx((bridge.z0 + bridge.z1) / 2),
    snow: ctx(snowZ + 6),
    wheat: ctx(wheatZ + 30),
  } };
});
console.log(JSON.stringify({ tunnel: plan.tunnel, bridge: plan.bridge, wheatZ: plan.wheatZ, snowZ: plan.snowZ }, null, 1));

const { tunnel, bridge } = plan;
const c = plan.ctx;
const shots = [];
const add = (name, view) => shots.push({ name, view });

add('wheat-flat', { x: c.wheat.x + 2, y: c.wheat.y + 2.4, z: c.wheat.z, yaw: Math.PI, pitch: -0.02 });
add('snow-road', { x: c.snow.x + 1.6, y: c.snow.y + 1.9, z: c.snow.z, yaw: Math.PI, pitch: 0.01 });

add('tunnel-approach', { x: c.tApproach.x + 1.6, y: c.tApproach.y + 2.0, z: c.tApproach.z, yaw: Math.PI, pitch: 0.02 });
add('tunnel-mouth', { x: c.tMouth.x + 1.6, y: c.tMouth.y + 2.0, z: c.tMouth.z, yaw: Math.PI, pitch: 0.04 });
add('tunnel-inside', { x: c.tInside.x + 1.2, y: c.tInside.y + 1.75, z: c.tInside.z, yaw: Math.PI, pitch: 0 });
add('tunnel-exit', { x: c.tExit.x + 1.2, y: c.tExit.y + 1.75, z: c.tExit.z, yaw: Math.PI, pitch: 0 });
add('tunnel-side', {
  x: c.tMid.x + 68,
  y: c.tMid.y + 24,
  z: tunnel.z0 - 34,
  tx: c.tMid.x,
  ty: c.tMid.y + 5,
  tz: (tunnel.z0 + tunnel.z1) / 2,
});

add('bridge-enter', { x: c.bEnter.x + 1.5, y: c.bEnter.y + 2.2, z: c.bEnter.z, yaw: Math.PI, pitch: 0.02 });
add('bridge-deck', { x: c.bDeck.x + 1.2, y: c.bDeck.y + 1.8, z: c.bDeck.z, yaw: Math.PI, pitch: 0.03 });
add('bridge-side', {
  x: c.bMid.x + 30,
  y: c.bMid.y + 5.5,
  z: (bridge.z0 + bridge.z1) / 2 + 22,
  tx: c.bMid.x,
  ty: c.bMid.y - 7.5,
  tz: (bridge.z0 + bridge.z1) / 2 - 6,
});
add('bridge-under', {
  x: c.bMid.x + 20,
  y: c.bMid.y - 11,
  z: (bridge.z0 + bridge.z1) / 2 + 14,
  tx: c.bMid.x,
  ty: c.bMid.y - 2,
  tz: (bridge.z0 + bridge.z1) / 2,
});

for (const { name, view } of shots) {
  if (filter && !name.includes(filter)) continue;
  await page.evaluate((v) => window.__wheatfield.flyTo(v), view);
  await page.waitForFunction(
    (z) => {
      const api = window.__wheatfield;
      const world = api.world;
      const base = Math.floor(z / 64);
      for (let i = base - 3; i <= base + 3; i += 1) if (!world.roadChunks.has(i)) return false;
      const cx = Math.floor(api.player.position.x / 64);
      const cz = Math.floor(api.player.position.z / 64);
      for (let dx = -2; dx <= 2; dx += 1) {
        for (let dz = -2; dz <= 2; dz += 1) if (!world.tiles.has(`${cx + dx},${cz + dz}`)) return false;
      }
      return true;
    },
    view.z,
    { timeout: 240000 },
  );
  await page.waitForTimeout(2200);
  await page.screenshot({ path: `shots/${name}.png`, timeout: 180000 });
  console.log('shot', name);
}

console.log(logs.slice(-15).join('\n'));
await browser.close();
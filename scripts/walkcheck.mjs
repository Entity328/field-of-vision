// Walkability check around bridges and tunnels: the deck must be the surface
// under the walker's feet for the whole span, and nothing may block the road.
import { chromium } from 'playwright';

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 180000 });

const report = await page.evaluate(() => {
  const api = window.__wheatfield;
  const world = api.world;
  const PLAYER_RADIUS = 0.45;
  const out = [];
  const features = api.structuresNear(0, 14);
  for (const f of features) {
    const rows = [];
    let worstSurface = 0;
    let blocked = 0;
    let blockedAt = null;
    for (let z = f.z0 - 6; z <= f.z1 + 6; z += 0.5) {
      const x = world.getRoadContext(z).x;
      const deck = world.getRoadContext(z).y;
      for (const dx of [-3, -1.2, 0, 1.2, 3]) {
        const surface = world.surfaceHeight(x + dx, z);
        const delta = Math.abs(surface - deck);
        if (delta > worstSurface) worstSurface = delta;
      }
      if (z >= f.z0 && z <= f.z1) {
        const colliders = world.getCollidersNear({ x, z }, 7);
        for (const c of colliders) {
          const dist = Math.hypot(c.x - x, c.z - z);
          // Mirrors player.js: colliders outside the vertical band are ignored.
          const feet = deck;
          if (c.maxY !== undefined && feet > c.maxY) continue;
          if (c.minY !== undefined && feet + 1.9 < c.minY) continue;
          if (dist < c.radius + PLAYER_RADIUS - 0.01) {
            blocked += 1;
            if (!blockedAt) blockedAt = { z: Number(z.toFixed(1)), dist: Number(dist.toFixed(2)), r: c.radius, minY: c.minY, maxY: c.maxY };
          }
        }
      }
    }
    out.push({
      kind: f.kind,
      region: f.region,
      z0: Number(f.z0.toFixed(1)),
      z1: Number(f.z1.toFixed(1)),
      length: Number((f.z1 - f.z0).toFixed(1)),
      worstSurfaceDelta: Number(worstSurface.toFixed(3)),
      centreBlocked: blocked,
      blockedAt,
    });
  }
  return out;
});

for (const f of report) {
  console.log(
    `${f.kind.padEnd(7)} region ${String(f.region).padStart(2)} z ${f.z0}..${f.z1} (${f.length} m)`,
    `| surface off deck: ${f.worstSurfaceDelta} m`,
    `| centre blocked: ${f.centreBlocked}`,
    f.blockedAt ? JSON.stringify(f.blockedAt) : '',
  );
}
await browser.close();
import { chromium } from 'playwright';
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 180000 });
const out = await page.evaluate(() => {
  const api = window.__wheatfield;
  const world = api.world;
  const structures = api.structuresNear(0, 8);
  const tunnel = structures.find((s) => s.kind === 'tunnel');
  const bridge = structures.find((s) => s.kind === 'bridge');
  // Force-build the chunks that own them.
  world.update(world.getRoadContext((tunnel.z0 + tunnel.z1) / 2).x, (tunnel.z0 + tunnel.z1) / 2);
  const boxes = [];
  world.root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    if (!/bridge|tunnel/.test(o.name)) return;
    o.geometry.computeBoundingBox();
    const b = o.geometry.boundingBox;
    boxes.push({
      name: o.name,
      min: b.min.toArray().map((v) => +v.toFixed(2)),
      max: b.max.toArray().map((v) => +v.toFixed(2)),
      tris: o.geometry.attributes.position.count / 3,
    });
  });
  const section = world.getSectionAt((tunnel.z0 + tunnel.z1) / 2);
  return {
    tunnel,
    bridge,
    section: section && { kind: section.kind, local: +section.local.toFixed(2) },
    roadAt: {
      z0: world.getRoadContext(tunnel.z0),
      z1: world.getRoadContext(tunnel.z1),
      mid: world.getRoadContext((tunnel.z0 + tunnel.z1) / 2),
    },
    terrainAtPortal: {
      x0: +world.landform.groundAt(tunnel.z0 + 0.5).toFixed(2),
      x4: +world.landform.groundAt(tunnel.z0 + 4).toFixed(2),
      x8: +world.landform.groundAt(tunnel.z0 + 8).toFixed(2),
      outside: +world.landform.groundAt(tunnel.z0 - 4).toFixed(2),
    },
    heightAtSamples: [
      [0, tunnel.z0 + 6],
      [4, tunnel.z0 + 6],
      [8, tunnel.z0 + 6],
      [12, tunnel.z0 + 6],
    ].map(([dx, z]) => +world.heightAt(world.getRoadContext(z).x + dx, z, []).toFixed(2)),
    boxes,
  };
});
console.log(JSON.stringify(out, null, 2));
await browser.close();

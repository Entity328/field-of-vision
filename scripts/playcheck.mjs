// Physics-only walk test: drives player.update() directly so the result does
// not depend on the headless frame rate.
import { chromium } from 'playwright';

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 480, height: 270 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`[console] ${m.text()}`); });
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 180000 });

const report = await page.evaluate(() => {
  const api = window.__wheatfield;
  const world = api.world;
  const player = api.player;
  api.enterGame();
  player.locked = true;

  const all = api.structuresNear(0, 8);
  const tunnel = all.find((s) => s.kind === 'tunnel');
  const bridge = all.find((s) => s.kind === 'bridge');

  const place = (z, dx) => {
    const road = world.getRoadContext(z);
    player.position.set(road.x + dx, 0, z);
    player.feetY = world.surfaceHeight(road.x + dx, z);
    player.velocity.set(0, 0, 0);
    player.onGround = true;
    player.yaw = Math.PI;
    player.pitch = 0;
    world.update(world.getRoadContext(z).x, z);
  };

  const run = (steps, keys, window) => {
    player.keys.clear();
    for (const k of keys) player.keys.add(k);
    const trace = [];
    for (let i = 0; i < steps; i += 1) {
      player.update(1 / 60);
      if (i % 10 === 0) {
        if (window && (player.position.z < window[0] || player.position.z > window[1])) continue;
        const road = world.getRoadContext(player.position.z);
        trace.push({
          z: Number(player.position.z.toFixed(1)),
          dx: Number((player.position.x - road.x).toFixed(2)),
          dy: Number((player.feetY - road.y).toFixed(2)),
        });
      }
    }
    player.keys.clear();
    return trace;
  };

  const summarise = (trace) => {
    const worstDy = Math.max(...trace.map((t) => Math.abs(t.dy)));
    const worstDx = Math.max(...trace.map((t) => Math.abs(t.dx)));
    return {
      from: trace[0],
      to: trace[trace.length - 1],
      worstDy: Number(worstDy.toFixed(2)),
      worstDx: Number(worstDx.toFixed(2)),
      trace,
    };
  };

  // 1. Straight through the bore.
  place(tunnel.z0 + 1, 1.4);
  const through = summarise(run(60 * 14, ['KeyW', 'ShiftLeft'], [tunnel.z0 - 1, tunnel.z1 + 1]));

  // 2. Straight across the bridge.
  place(bridge.z0 + 1, 1.4);
  const across = summarise(run(60 * 14, ['KeyW', 'ShiftLeft'], [bridge.z0 - 1, bridge.z1 + 1]));

  // 3. Push sideways on the deck: the parapet must hold the walker in.
  place((bridge.z0 + bridge.z1) / 2, 0);
  const sideways = summarise(run(60 * 8, ['KeyA'], [bridge.z0, bridge.z1]));

  // 3b. Same push right where the deck begins.
  place(bridge.z0 + 1.2, 0);
  const edge = summarise(run(60 * 6, ['KeyA'], [bridge.z0 - 1, bridge.z1]));

  // 4. Walk under the bridge into a pier: the pier must stop the walker.
  const midZ = (bridge.z0 + bridge.z1) / 2;
  const x0 = world.getRoadContext(midZ).x;
  const ground = world.heightAt(x0 + 2.7, midZ);
  player.position.set(x0 + 12, 0, midZ);
  player.feetY = world.surfaceHeight(x0 + 12, midZ);
  player.velocity.set(0, 0, 0);
  player.onGround = true;
  player.yaw = Math.PI / 2;
  player.pitch = 0;
  world.update(world.getRoadContext(midZ).x, midZ);
  const underStart = { x: Number((player.position.x - x0).toFixed(2)), feetY: Number(player.feetY.toFixed(2)) };
  const under = summarise(run(60 * 10, ['KeyW']));
  const underEnd = { x: Number((player.position.x - x0).toFixed(2)), feetY: Number(player.feetY.toFixed(2)) };

  // 5. Walk into a pier from the gorge floor: it must stop the walker.
  const pierZ = bridge.z0 + (bridge.z1 - bridge.z0) / 3;
  const xp = world.getRoadContext(pierZ).x;
  player.position.set(xp + 11, 0, pierZ);
  player.feetY = world.surfaceHeight(xp + 11, pierZ);
  player.velocity.set(0, 0, 0);
  player.onGround = true;
  player.yaw = Math.PI / 2;
  player.pitch = 0;
  world.update(world.getRoadContext(pierZ).x, pierZ);
  run(60 * 8, ['KeyW']);
  const pierStop = { dx: Number((player.position.x - xp).toFixed(2)), feetY: Number(player.feetY.toFixed(2)) };

  // 6. The same plan on the deck must not be blocked by those very piers.
  place(pierZ, 0);
  const deckAtPier = summarise(run(60 * 6, ['KeyA'], [bridge.z0, bridge.z1]));

  return { tunnel, bridge, through, across, sideways, edge, pierStop, deckAtPier, underStart, underEnd, under: under.trace.slice(-1)[0], ground: Number(ground.toFixed(2)), worldY: Number(world.getRoadContext(midZ).y.toFixed(2)) };
});

const fmt = (label, r) => `${label}: ${r.from.z} -> ${r.to.z} (${(r.to.z - r.from.z).toFixed(1)} m), max |dy| ${r.worstDy} m, max |dx| ${r.worstDx} m`;
console.log(fmt('tunnel  ', report.through));
console.log(fmt('bridge  ', report.across));
console.log(fmt('sideways', report.sideways));
console.log('under bridge start', JSON.stringify(report.underStart), 'end', JSON.stringify(report.underEnd), 'pier leg x offset 2.7, ground y', report.ground, 'deck y', report.worldY);
console.log('pier stop', JSON.stringify(report.pierStop));
console.log(fmt('edge@start', report.edge));
console.log(fmt('deck@piers', report.deckAtPier));
console.log('errors:', errors.length ? errors.slice(0, 6).join(' | ') : 'none');
await browser.close();
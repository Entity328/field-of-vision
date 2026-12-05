import { chromium } from 'playwright';
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 180000 });
await page.evaluate(() => { window.__wheatfield.enterGame(); });
await page.evaluate(() => {
  const z = 30;
  const c = window.__wheatfield.world.getRoadContext(z);
  window.__wheatfield.flyTo({ x: c.x + 2, y: c.y + 2.4, z, yaw: Math.PI, pitch: -0.02 });
});
await page.waitForTimeout(2500);
const info = await page.evaluate(() => {
  const out = {};
  const el = document.elementFromPoint(640, 10);
  out.topElement = el ? `${el.tagName}#${el.id}.${el.className}` : null;
  out.stack = [];
  for (const id of ['vignette','grain','hud','startScreen','pauseScreen','loader','signReader','crosshair']) {
    const node = document.getElementById(id);
    if (!node) continue;
    const cs = getComputedStyle(node);
    out.stack.push({ id, className: node.className, display: cs.display, opacity: cs.opacity, background: cs.backgroundColor, blend: cs.mixBlendMode, zIndex: cs.zIndex, visible: node.offsetParent !== null || cs.position === 'fixed' });
  }
  const api = window.__wheatfield;
  const player = api.player;
  out.camera = { x: +player.camera.position.x.toFixed(2), y: +player.camera.position.y.toFixed(2), z: +player.camera.position.z.toFixed(2), fov: player.camera.fov };
  out.player = { yaw: +player.yaw.toFixed(2), pitch: +player.pitch.toFixed(2), locked: player.locked, feetY: +player.feetY.toFixed(2) };
  out.groundHere = api.world.surfaceHeight(player.position.x, player.position.z);
  out.biome = api.world.getDominantBiome(player.position.z);
  out.scene = { background: api.world.scene.background?.getHexString?.() };
  return out;
});
console.log(JSON.stringify(info, null, 2));
await page.screenshot({ path: 'shots/domcheck.png' });
await browser.close();

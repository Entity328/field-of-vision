// Phone layout and touch input check: emulates an iPhone in landscape and
// drives the stick, the look surface, the prompt pill and the pause button.
import { chromium } from 'playwright';

// A landscape phone in CSS pixels, with touch enabled. deviceScaleFactor stays
// at 1 because the software rasteriser here is far slower than a real A-series
// GPU: at DPR 3 a single frame took eight seconds.
const PHONE = { width: 844, height: 390 };
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: PHONE, hasTouch: true, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(90000);
const errors = [];
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`[console] ${m.text()}`); });

await page.goto('http://127.0.0.1:4173/?touch=1', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 240000 });

const size = await page.evaluate(() => ({ w: innerWidth, h: innerHeight, touch: navigator.maxTouchPoints, coarse: matchMedia('(pointer: coarse)').matches }));
console.log('viewport', JSON.stringify(size));

const layout = await page.evaluate(() => {
  const style = (id) => getComputedStyle(document.getElementById(id)).display;
  return {
    isTouch: document.documentElement.classList.contains('is-touch'),
    look: style('touchLook'),
    layer: style('touchLayer'),
    stick: style('touchStickZone'),
    map: getComputedStyle(document.querySelector('.map-panel')).display,
    hint: getComputedStyle(document.querySelector('.controls-hint')).display,
    onlyTouch: [...document.querySelectorAll('.only-touch')].every((el) => getComputedStyle(el).display !== 'none'),
    onlyKeyboardHidden: [...document.querySelectorAll('.only-keyboard')].every((el) => getComputedStyle(el).display === 'none'),
  };
});
console.log('layout', JSON.stringify(layout));

// Tap "开始漫游" like a thumb would.
await page.tap('#startButton', { timeout: 90000 });
await page.waitForTimeout(800);
// The software rasteriser runs at ~1 fps here; wait for the HUD fade-in so
// taps are not swallowed by an element that is still hidden.
await page.waitForFunction(
  () => {
    const s = getComputedStyle(document.getElementById('hud'));
    return s.visibility === 'visible' && Number(s.opacity) > 0.9;
  },
  null,
  { timeout: 120000 },
);
const afterStart = await page.evaluate(() => ({
  locked: window.__wheatfield.player.locked,
  touchMode: window.__wheatfield.player.touchMode,
  startHidden: document.getElementById('startScreen').classList.contains('is-hidden'),
}));
console.log('after start', JSON.stringify(afterStart));

const audit = await page.evaluate(() => {
  const rect = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const boxes = {
    top: rect('.hud-top'),
    brand: rect('.brand-small'),
    compass: rect('.compass'),
    stats: rect('.journey-stats'),
    biome: rect('.biome-card'),
    buttons: rect('.touch-buttons'),
    icons: rect('.touch-top'),
    prompt: rect('#interactionPrompt'),
  };
  const overlap = (a, b) => {
    if (!a || !b) return false;
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  };
  return {
    boxes,
    overflowRight: Object.entries(boxes).filter(([, b]) => b && b.x + b.w > innerWidth + 1).map(([k]) => k),
    overflowBottom: Object.entries(boxes).filter(([, b]) => b && b.y + b.h > innerHeight + 1).map(([k]) => k),
    biomeVsStats: overlap(boxes.biome, boxes.stats),
    biomeVsButtons: overlap(boxes.biome, boxes.buttons),
    brandVsStats: overlap(boxes.brand, boxes.stats),
    iconsVsButtons: overlap(boxes.icons, boxes.buttons),
  };
});
console.log('audit', JSON.stringify(audit));

await page.screenshot({ path: 'shots/mobile-hud.png', timeout: 180000 });

// Drag the look surface: yaw must change and the vertical drag must tilt.
const before = await page.evaluate(() => ({ yaw: window.__wheatfield.player.yaw, pitch: window.__wheatfield.player.pitch }));
await page.mouse.move(size.w * 0.68, size.h * 0.34);
await page.mouse.down();
for (let i = 1; i <= 6; i += 1) {
  await page.mouse.move(size.w * 0.68 - i * 18, size.h * 0.34 + i * 6);
  await page.waitForTimeout(40);
}
await page.mouse.up();
const afterLook = await page.evaluate(() => ({ yaw: window.__wheatfield.player.yaw, pitch: window.__wheatfield.player.pitch }));
console.log('look drag', JSON.stringify({ before, afterLook }));

// Push the stick forward and watch the walker advance along the road.
const startZ = await page.evaluate(() => window.__wheatfield.player.position.z);
await page.mouse.move(size.w * 0.18, size.h * 0.72);
await page.mouse.down();
await page.mouse.move(size.w * 0.18, size.h * 0.72 - 60, { steps: 4 });
const analog = await page.evaluate(() => ({ ...window.__wheatfield.player.analog }));
await page.waitForTimeout(4200);
const moved = await page.evaluate(() => ({
  z: window.__wheatfield.player.position.z,
  analog: { ...window.__wheatfield.player.analog },
  knob: document.getElementById('touchStickKnob').style.transform,
  active: document.getElementById('touchStick').classList.contains('is-active'),
}));
await page.mouse.up();
await page.waitForTimeout(600);
const released = await page.evaluate(() => ({ ...window.__wheatfield.player.analog }));
console.log('stick', JSON.stringify({ startZ, analog, moved, released, delta: moved.z - startZ }));

// Sprint button: hold it and the walker should be in its run state.
await page.mouse.move(700, 330);
await page.mouse.down();
await page.waitForTimeout(400);
const sprintOn = await page.evaluate(() => ({
  touchSprint: window.__wheatfield.player.touchSprint,
  active: document.getElementById('touchSprint').classList.contains('is-active'),
}));
await page.mouse.up();
await page.waitForTimeout(300);
const sprintOff = await page.evaluate(() => window.__wheatfield.player.touchSprint);
console.log('sprint', JSON.stringify({ sprintOn, sprintOff }));

// Jump button.
await page.tap('#touchJump');
const jump = await page.evaluate(() => ({
  queued: window.__wheatfield.player.jumpQueued,
  vy: window.__wheatfield.player.velocity.y,
}));
console.log('jump', JSON.stringify(jump));

// Walk up to a sign, tap the prompt pill, then close the note.
const signInfo = await page.evaluate(() => {
  const api = window.__wheatfield;
  const player = api.player;
  let found = null;
  for (const chunk of api.world.roadChunks.values()) {
    for (const sign of chunk.signs) {
      const distance = Math.hypot(sign.x - player.position.x, sign.z - player.position.z);
      if (!found || distance < found.distance) found = { x: sign.x, z: sign.z, distance, phrase: sign.phrase };
    }
  }
  if (!found) return null;
  player.position.x = found.x + 1.6;
  player.position.z = found.z;
  player.feetY = api.world.surfaceHeight(player.position.x, player.position.z, player.feetY);
  api.world.update(player.position.x, player.position.z);
  return found;
});
await page.waitForTimeout(2600);
const promptShown = await page.evaluate(() => {
  const el = document.getElementById('interactionPrompt');
  return { visible: !el.classList.contains('is-hidden'), text: el.textContent.trim(), pointer: getComputedStyle(el).pointerEvents };
});
console.log('prompt', JSON.stringify({ signInfo, promptShown }));

if (promptShown.visible) {
  await page.tap('#interactionPrompt');
  await page.waitForTimeout(900);
  const reader = await page.evaluate(() => ({
    open: !document.getElementById('signReader').classList.contains('is-hidden'),
    phrase: document.getElementById('readerPhrase').textContent,
    kbdHidden: getComputedStyle(document.querySelector('#closeReader kbd')).display === 'none',
  }));
  console.log('reader', JSON.stringify(reader));
  await page.tap('#closeReader');
  await page.waitForTimeout(900);
  console.log('reader closed', await page.evaluate(() => ({
    hidden: document.getElementById('signReader').classList.contains('is-hidden'),
    locked: window.__wheatfield.player.locked,
  })));
}

// Pause and resume through the round buttons.
await page.tap('#touchPause');
await page.waitForTimeout(800);
const paused = await page.evaluate(() => ({
  pauseVisible: !document.getElementById('pauseScreen').classList.contains('is-hidden'),
  locked: window.__wheatfield.player.locked,
}));
await page.tap('#resumeButton');
await page.waitForTimeout(900);
const resumed = await page.evaluate(() => ({
  pauseHidden: document.getElementById('pauseScreen').classList.contains('is-hidden'),
  locked: window.__wheatfield.player.locked,
}));
console.log('pause', JSON.stringify({ paused, resumed }));

await page.tap('#touchPause');
await page.waitForTimeout(700);
await page.screenshot({ path: 'shots/mobile-pause.png', timeout: 180000 });

// Nothing may scroll sideways or zoom out of the frame.
const overflow = await page.evaluate(() => ({
  scrollWidth: document.documentElement.scrollWidth,
  clientWidth: document.documentElement.clientWidth,
  scrollHeight: document.documentElement.scrollHeight,
  clientHeight: document.documentElement.clientHeight,
}));
console.log('overflow', JSON.stringify(overflow));
console.log('errors', errors.length ? errors.slice(0, 8).join(' | ') : 'none');
await browser.close();
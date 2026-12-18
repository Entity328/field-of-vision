// Day and night: a 30-minute cycle that touches the sky and nothing else.
//
//   node scripts/timecheck.mjs
//
// What is checked:
//   - the clock starts at noon and advances (a full cycle is 1800 s)
//   - ?time=0.5 opens the county at midnight
//   - the same pixel on a parked car has the same colour at noon and at midnight
//     (the lights and the materials are not touched)
//   - the sky above it is much darker at midnight, and the fog follows the sky
import { chromium } from 'playwright';

const BASE = process.env.WF_URL ?? 'http://127.0.0.1:4180';
const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};
const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: { width: 1024, height: 640 }, hasTouch: true });
const page = await context.newPage();
page.setDefaultTimeout(240000);
const errors = [];
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`[console] ${m.text()}`);
});

const boot = async (url, { start = true } = {}) => {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => {
    const a = document.getElementById('authScreen');
    const s = document.getElementById('startScreen');
    return !s.classList.contains('is-hidden') || !a.classList.contains('is-hidden');
  }, null, { timeout: 240000 });
  if (await page.evaluate(() => !document.getElementById('authScreen').classList.contains('is-hidden'))) {
    await page.evaluate(() => document.getElementById('authOffline')?.click());
  }
  await page.waitForFunction(() => !document.getElementById('startScreen').classList.contains('is-hidden'), null, { timeout: 240000 });
  await page.waitForFunction(() => window.__wheatfield, null, { timeout: 240000 });
  if (start) {
    await page.evaluate(() => document.getElementById('startButton').click());
    await page.waitForFunction(() => {
      const s = getComputedStyle(document.getElementById('hud'));
      return s.visibility === 'visible' && Number(s.opacity) > 0.9;
    }, null, { timeout: 120000 });
  }
};

await boot(`${BASE}/?touch=1`);

// ---------------------------------------------------------------- the clock
const clock = await page.evaluate(() => {
  const { environment } = window.__wheatfield;
  return {
    cycle: environment.daySeconds,
    timeOfDay: environment.timeOfDay,
    at: new Date().toISOString(),
  };
});
console.log('clock', JSON.stringify(clock));
ok('从正午开始（timeOfDay 约 0）', clock.timeOfDay < 0.02, `timeOfDay=${clock.timeOfDay.toFixed(4)}`);

const advanced = await page.evaluate(() => new Promise((resolve) => {
  const { environment } = window.__wheatfield;
  const before = environment.daySeconds;
  let frames = 0;
  const tick = () => {
    frames += 1;
    if (frames >= 4) resolve({ before, after: environment.daySeconds });
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
ok('时钟在走', advanced.after > advanced.before, `${advanced.before.toFixed(2)} → ${advanced.after.toFixed(2)} s`);
ok('一天是 30 分钟', await page.evaluate(async () => {
  const { DAY_CYCLE_SECONDS } = await import('/src/world/environment.js');
  return DAY_CYCLE_SECONDS === 1800;
}));

// ------------------------------------------------- the car, at noon and midnight
await page.evaluate(() => window.__wheatfield.teleport(2566, 1.6));
await page.waitForFunction(() => Boolean(window.__wheatfield.world.getNearestVehicle(window.__wheatfield.player.position, 60)), null, { timeout: 120000 });
const carSpot = await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const v = world.getNearestVehicle(player.position, 60);
  const cos = Math.cos(v.yaw);
  const sin = Math.sin(v.yaw);
  // 2.6 m off the car's right flank, aimed down at the body: the grid below
  // lands on the bonnet and the doors, not on the sky.
  player.position.x = v.x + 2.6 * cos;
  player.position.z = v.z - 2.6 * sin;
  player.feetY = world.surfaceHeight(player.position.x, player.position.z, v.y + 1);
  player.position.y = player.feetY + 1.72;
  player.velocity.set(0, 0, 0);
  const dx = v.x - player.position.x;
  const dz = v.z - player.position.z;
  player.yaw = Math.atan2(-dx, -dz);
  player.pitch = -0.35;
  world.update(player.position.x, player.position.z);
  return { x: v.x, z: v.z, key: v.worldKey };
});
console.log('car', JSON.stringify(carSpot));

// The sample grid: a 5x5 block over the car, plus three points high in the sky.
const points = [];
for (let row = 0; row < 5; row += 1) {
  for (let col = 0; col < 5; col += 1) points.push([392 + col * 60, 250 + row * 40]);
}
points.push([500, 20], [200, 30], [820, 25]);

const sample = async (fraction) => {
  await page.evaluate((f) => window.__wheatfield.environment.setTimeOfDay(f), fraction);
  // Two frames: one for the uniforms to land, one for the frame to be drawn.
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
  }));
  return page.evaluate((pts) => {
    const { environment } = window.__wheatfield;
    return {
      pixels: window.__wheatfield.samplePixels(pts),
      night: environment.nightFactor(),
      timeOfDay: +environment.timeOfDay.toFixed(3),
      sun: environment.sun.intensity,
      hemisphere: environment.hemisphere.intensity,
      top: environment.topColor.getHexString(),
      horizon: environment.horizonColor.getHexString(),
      fog: environment.fogColor.getHexString(),
      sunVisibility: +environment.skyUniforms.sunVisibility.value.toFixed(3),
    };
  }, points);
};

const noon = await sample(0);
const dusk = await sample(0.25);
const midnight = await sample(0.5);
const dawn = await sample(0.75);
console.log('noon', JSON.stringify({ ...noon, pixels: undefined }));
console.log('dusk', JSON.stringify({ night: dusk.night, top: dusk.top, horizon: dusk.horizon, fog: dusk.fog }));
console.log('midnight', JSON.stringify({ ...midnight, pixels: undefined }));
console.log('dawn', JSON.stringify({ night: dawn.night, top: dawn.top, horizon: dawn.horizon }));

const grid = noon.pixels.slice(0, 25);
const skyIdx = [25, 26, 27];
const unchanged = grid.filter((p, i) => {
  const m = midnight.pixels[i];
  return Math.max(Math.abs(p[0] - m[0]), Math.abs(p[1] - m[1]), Math.abs(p[2] - m[2])) <= 2;
}).length;
console.log('car grid noon', JSON.stringify(grid.slice(0, 6)), 'midnight', JSON.stringify(midnight.pixels.slice(0, 6)));
ok('车上的像素在正午和午夜一个样（只动天空）', unchanged >= 20, `${unchanged}/25 个点没变`);
ok('天空在午夜变暗', skyIdx.every((i) => luma(midnight.pixels[i]) < luma(noon.pixels[i]) * 0.6),
  skyIdx.map((i) => `${luma(noon.pixels[i]).toFixed(0)}→${luma(midnight.pixels[i]).toFixed(0)}`).join(' '));
ok('两盏灯一点没动', noon.sun === midnight.sun && noon.hemisphere === midnight.hemisphere,
  `sun ${noon.sun}, hemi ${noon.hemisphere}`);
ok('雾色跟着天空走', noon.fog !== midnight.fog, `${noon.fog} → ${midnight.fog}`);
ok('太阳圆盘在午夜看不见', midnight.sunVisibility < 0.01, `sunVisibility=${midnight.sunVisibility}`);
ok('黄昏和黎明是渐变（不是开关）', dusk.night > 0.2 && dusk.night < 0.9 && dawn.night > 0.2 && dawn.night < 0.9,
  `dusk=${dusk.night.toFixed(2)} dawn=${dawn.night.toFixed(2)}`);

// ------------------------------------------------------------ ?time= opens at that hour
await boot(`${BASE}/?touch=1&time=0.5`, { start: false });
const opened = await page.evaluate(() => {
  const { environment } = window.__wheatfield;
  return { timeOfDay: environment.timeOfDay, night: environment.nightFactor() };
});
console.log('?time=0.5', JSON.stringify(opened));
ok('?time=0.5 直接开在午夜', Math.abs(opened.timeOfDay - 0.5) < 0.02 && opened.night > 0.95,
  `timeOfDay=${opened.timeOfDay.toFixed(3)}, night=${opened.night.toFixed(2)}`);

console.log('errors', errors.length ? errors.slice(0, 6).join(' | ') : 'none');
ok('没有报错', errors.length === 0, errors.slice(0, 2).join(' | '));

await browser.close();
if (fail.length) {
  console.log(`\n${fail.length} 项没过：${fail.join('、')}`);
  process.exitCode = 1;
} else {
  console.log('\n全部通过');
}

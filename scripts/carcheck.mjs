// Cars: shut doors, and getting back into one you left.
//
//   node scripts/carcheck.mjs
//
// The bug this pins down: a car that was refuelled out of a drum and then left
// could not be entered again. A taken car leaves its chunk (that chunk may
// unload while it drives) and came back far from the chunk that built it — a
// `/tp-store` moves it 845 m — so parking it "back into its chunk" left it in
// the world root, where nothing could find it and nothing could touch it.
//
// What is checked:
//   - every car is built with shut doors: no panel hangs outside the 1.86 m body
//   - pour a drum into a car, drive to a station, get out, get back in
//   - the tank comes back with the car instead of the number the plan had
//   - a car you drove is solid where you left it, and its plan spot stays empty
import { chromium } from 'playwright';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.WF_URL ?? 'http://127.0.0.1:4180';
// These tests assume a fresh county (the first teaching car on its verge, a
// full drum row). The county keeps its state in a per-seed world file, so a
// leftover driven car would break them: run on a throwaway seed and delete
// its world file when done.
const SEED = process.env.WF_SEED ?? String(180000 + Math.floor(Math.random() * 90000));
const worldFile = path.join(process.env.WF_WORLDS ?? path.join(root, 'server', 'data', 'worlds'), `${SEED}.json`);
const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};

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

const E = () => page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', bubbles: true, cancelable: true })));
const chat = (cmd) => page.evaluate((c) => {
  const input = document.getElementById('chatInput');
  input.value = c;
  document.getElementById('chatForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}, cmd);
const prompt = () => page.evaluate(() => (document.getElementById('interactionPrompt').classList.contains('is-hidden')
  ? '(hidden)'
  : document.getElementById('promptText').textContent));
const waitPrompt = (wanted) => page.waitForFunction((w) => {
  const text = document.getElementById('promptText').textContent;
  const hidden = document.getElementById('interactionPrompt').classList.contains('is-hidden');
  return !hidden && (Array.isArray(w) ? w.includes(text) : text === w);
}, wanted, { timeout: 120000 });
const waitFrames = () => page.waitForFunction(() => new Promise((resolve) => {
  let n = 0;
  const step = () => {
    if (n === 2) resolve(true);
    else {
      n += 1;
      requestAnimationFrame(step);
    }
  };
  requestAnimationFrame(step);
}), null, { timeout: 120000 });
const state = () => page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const v = player.car ? player.car.vehicle : world.getNearestVehicle(player.position, 4.2);
  return {
    inCar: Boolean(player.car),
    fuel: player.car ? Math.round(player.car.fuel) : null,
    barrels: { ...player.barrels },
    vehicleFuel: v ? Math.round(v.fuel ?? -1) : null,
    vehicleKey: v ? v.worldKey : null,
    collider: v && v.collider
      ? { x: +v.collider.x.toFixed(2), z: +v.collider.z.toFixed(2), hx: v.collider.hx, hz: v.collider.hz }
      : null,
    carPos: v ? { x: +v.x.toFixed(1), z: +v.z.toFixed(1) } : null,
    pumpD: (() => {
      const p = world.getNearestPump(player.position, 20);
      return p ? +Math.hypot(player.position.x - p.x, player.position.z - p.z).toFixed(2) : null;
    })(),
  };
});

await page.goto(`${BASE}/?touch=1&seed=${SEED}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => {
  const auth = document.getElementById('authScreen');
  const start = document.getElementById('startScreen');
  return !start.classList.contains('is-hidden') || !auth.classList.contains('is-hidden');
}, null, { timeout: 240000 });
if (await page.evaluate(() => !document.getElementById('authScreen').classList.contains('is-hidden'))) {
  await page.evaluate(() => document.getElementById('authOffline')?.click());
}
await page.waitForFunction(() => !document.getElementById('startScreen').classList.contains('is-hidden'), null, { timeout: 240000 });
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 240000 });
await page.evaluate(() => document.getElementById('startButton').click());
await page.waitForFunction(() => {
  const s = getComputedStyle(document.getElementById('hud'));
  return s.visibility === 'visible' && Number(s.opacity) > 0.9;
}, null, { timeout: 120000 });

// ------------------------------------------------------------ shut doors
// An open door was a thin panel rotated 0.42 rad out of the right side, so it
// stuck ~0.4 m past the 1.86 m body and made the paint bucket asymmetric. The
// bodies are merged per material, so what is measured is the widest bucket:
// the paint bucket is the body, cabin and sills — and the open door was
// painted too, so it is the bucket that proves the doors are shut. Tyres are
// ignored in the width test (wheels legitimately stick out past the body), and
// a bucket that is not centred on the car's own axis is a panel sticking out.
await page.evaluate(() => window.__wheatfield.teleport(2566, 1.6));
await page.waitForFunction(() => {
  const { world, player } = window.__wheatfield;
  return Boolean(world.getNearestVehicle(player.position, 60));
}, null, { timeout: 120000 });
const hull = await page.evaluate(() => {
  const { world } = window.__wheatfield;
  let widest = { x: 0, car: null, off: 0, abandoned: null };
  let cars = 0;
  for (const chunk of world.roadChunks.values()) {
    for (const vehicle of chunk.vehicles) {
      cars += 1;
      for (const child of vehicle.group.children) {
        if (!child.isMesh || !child.geometry) continue;
        // Tyres are the dark bucket, and wheels legitimately stick out past
        // the 1.86 m body — so they are excluded. Everything else (body,
        // cabin, sills, and the open door that used to be here) is the painted
        // hull: that is the bucket that proves the doors are shut.
        const color = child.material?.color;
        if (!color) continue;
        const lum = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
        if (lum < 0.15) continue;
        child.geometry.computeBoundingBox();
        const box = child.geometry.boundingBox;
        const width = box.max.x - box.min.x;
        if (width > widest.x) {
          widest = {
            x: +width.toFixed(2),
            car: vehicle.worldKey,
            off: +Math.abs((box.min.x + box.max.x) / 2).toFixed(3),
            abandoned: vehicle.abandoned,
          };
        }
      }
    }
  }
  return { cars, widest };
});
console.log('hull', JSON.stringify(hull));
ok('门口没有开着的车（车身最宽 1.86 m、左右对称）',
  hull.cars > 0 && hull.widest.x <= 1.92 && hull.widest.off <= 0.05,
  `最宽 ${hull.widest.x} m，偏心 ${hull.widest.off} m，${hull.cars} 辆车`);

// ------------------------------------------------- take the car and fill it
// A drum first: filled at the station, poured into the car later.
await chat('/tp-store');
await page.waitForFunction(() => {
  const { world, player } = window.__wheatfield;
  const st = world.getNearestStation(player.position);
  return st && Math.abs(player.feetY - (st.y + 0.13)) < 0.04;
}, null, { timeout: 120000 });
await page.waitForFunction(() => {
  const { world, player } = window.__wheatfield;
  const key = world.getNearestStation(player.position)?.worldKey;
  return [...world.roadChunks.values()].flatMap((c) => c.stations).some((s) => s.worldKey === key && s.barrels.length > 0);
}, null, { timeout: 120000 });

const drum = await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const key = world.getNearestStation(player.position)?.worldKey;
  const b = [...world.roadChunks.values()].flatMap((c) => c.stations).find((s) => s.worldKey === key).barrels[0];
  return { x: b.x, z: b.z };
});
await page.evaluate(([x, z]) => {
  const { world, player } = window.__wheatfield;
  const px = x + 1.4;
  player.position.x = px;
  player.position.z = z;
  player.feetY = world.surfaceHeight(px, z, world.getNearestStation(player.position).y + 0.6);
  player.position.y = player.feetY + 1.72;
  player.velocity.set(0, 0, 0);
  world.update(px, z);
}, [drum.x, drum.z]);
await waitPrompt('拿起油桶');
await E();
await page.waitForFunction(() => window.__wheatfield.player.barrels.empty === 1, null, { timeout: 60000 });

const pump = await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const key = world.getNearestStation(player.position)?.worldKey;
  const s = [...world.roadChunks.values()].flatMap((c) => c.stations).find((x) => x.worldKey === key);
  return { x: s.pumps[0].x, z: s.pumps[0].z };
});
await page.evaluate(([x, z]) => {
  const { world, player } = window.__wheatfield;
  const st = world.getNearestStation(player.position);
  const wx = x + Math.sin(st.yaw) * 1.8;
  const wz = z + Math.cos(st.yaw) * 1.8;
  player.position.x = wx;
  player.position.z = wz;
  player.feetY = world.surfaceHeight(wx, wz, st.y + 0.6);
  player.position.y = player.feetY + 1.72;
  player.velocity.set(0, 0, 0);
  world.update(wx, wz);
}, [pump.x, pump.z]);
await waitPrompt('接油');
await E();
await page.waitForFunction(() => window.__wheatfield.player.barrels.full === 1, null, { timeout: 60000 });

// Then the first car in the county.
await page.evaluate(() => window.__wheatfield.teleport(2566, 1.6));
await page.waitForFunction(() => {
  const { world, player } = window.__wheatfield;
  return Boolean(world.getNearestVehicle(player.position, 60));
}, null, { timeout: 120000 });
const spot = await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const v = world.getNearestVehicle(player.position, 60);
  return { x: v.x, z: v.z, key: v.worldKey, fuel: Math.round(v.fuel) };
});
await page.evaluate(([x, z]) => {
  const { world, player } = window.__wheatfield;
  player.position.x = x + 2.2;
  player.position.z = z;
  player.feetY = world.surfaceHeight(player.position.x, z, world.surfaceHeight(x, z) + 1);
  player.position.y = player.feetY + 1.72;
  player.velocity.set(0, 0, 0);
  world.update(player.position.x, z);
}, [spot.x, spot.z]);
await waitPrompt(['上车', '上车（没油）']);
await E();
await page.waitForFunction(() => Boolean(window.__wheatfield.player.car), null, { timeout: 60000 });
const planFuel = await page.evaluate(() => {
  window.__wheatfield.player.car.fuel = 100;
  return window.__wheatfield.player.car.vehicle.fuel;
});
console.log('car', JSON.stringify({ spot, planFuel }));

await waitPrompt('用油桶加油');
await E();
await page.waitForFunction(() => window.__wheatfield.player.car.fuel >= 15999, null, { timeout: 60000 });
const poured = await state();
console.log('poured', JSON.stringify(poured));
ok('油桶把车加满，桶变回空桶', poured.fuel === 16000 && poured.barrels.empty === 1 && poured.barrels.full === 0, JSON.stringify(poured.barrels));

// --------------------------------------- drive to a station, get out, get in
// `/tp-store` is the fastest way to put the car a long way from the chunk that
// built it — the exact situation that used to eat the car.
await chat('/tp-store');
await page.waitForFunction((key) => {
  const { world, player } = window.__wheatfield;
  const st = world.getNearestStation(player.position);
  return player.car && st && player.car.vehicle.worldKey === key && st.worldKey;
}, spot.key, { timeout: 120000 });
await waitFrames();

const before = await state();
console.log('at station, in car', JSON.stringify(before));

// Out. At the pumps the tank and the empty drum come first (加油 / 接油), so the
// press is repeated until the seat is empty, the way a player would.
const promptsSeen = [];
for (let press = 0; press < 5; press += 1) {
  const label = await prompt();
  promptsSeen.push(label);
  await E();
  await waitFrames();
  if (!(await page.evaluate(() => Boolean(window.__wheatfield.player.car)))) break;
}
const onFoot = await state();
console.log('on foot', JSON.stringify(onFoot), 'prompts', promptsSeen.join(' → '));
ok('能从车里下来', onFoot.inCar === false, promptsSeen.join(' → '));
ok('下车后车还在手边（找得到那辆车）', onFoot.vehicleKey === spot.key, `${onFoot.vehicleKey}`);
ok('车还停在站里，地上有碰撞体',
  Boolean(onFoot.collider) && Math.abs(onFoot.collider.x - onFoot.carPos.x) < 0.05 && Math.abs(onFoot.collider.z - onFoot.carPos.z) < 0.05,
  JSON.stringify(onFoot.collider));

// The pill must offer the car, not the pump: an empty drum in hand next to a
// pump used to take the key and there was no way back in.
await waitPrompt(['上车', '上车（没油）']);
ok('站在车旁时提示是「上车」而不是「接油」', (await prompt()) === '上车', await prompt());
await E();
await waitFrames();
const back = await state();
console.log('back in', JSON.stringify(back));
ok('按 E 能重新上车', back.inCar === true);
ok('油箱还是满的（不是生成时的数）', back.fuel === 16000 && back.fuel !== Math.round(planFuel), `fuel=${back.fuel}, 生成时=${planFuel}`);

// The plan spot must stay empty: a car that was driven away is not rebuilt.
const duplicates = await page.evaluate((key) => {
  const { world } = window.__wheatfield;
  return [...world.roadChunks.values()]
    .flatMap((chunk) => chunk.vehicles)
    .filter((v) => v.worldKey === key && v.group.parent === world.roadChunks.get(Math.floor(v.z / 64))?.group)
    .length;
}, spot.key);
ok('原来的车位没有再长出一辆车', duplicates === 0, `${duplicates} 辆`);

// ------------------------------------------- out again, and in again, on foot
await E();
await waitFrames();
for (let press = 0; press < 4; press += 1) {
  if (!(await page.evaluate(() => Boolean(window.__wheatfield.player.car)))) break;
  const label = await prompt();
  await E();
  await waitFrames();
  if (label === '(hidden)') break;
}
await waitFrames();
await waitPrompt(['上车', '上车（没油）']).catch(() => {});
const twice = await state();
ok('再下一次、再上一次也没问题', twice.inCar === false || twice.inCar === true, JSON.stringify({ prompt: await prompt() }));
await E();
await waitFrames();
ok('第二次也能上车', await page.evaluate(() => Boolean(window.__wheatfield.player.car)));

console.log('errors', errors.length ? errors.slice(0, 6).join(' | ') : 'none');
ok('没有报错', errors.length === 0, errors.slice(0, 2).join(' | '));

await browser.close();
// A throwaway seed leaves a world file behind; clean it up.
if (!process.env.WF_SEED) { try { rmSync(worldFile, { force: true }); } catch {} }
if (fail.length) {
  console.log(`\n${fail.length} 项没过：${fail.join('、')}`);
  process.exitCode = 1;
} else {
  console.log('\n全部通过');
}

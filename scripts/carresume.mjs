// Cars across a sign-out: where the car was left, what was left in the tank.
//
//   node scripts/carresume.mjs
//
// Needs the dev server (and the game server behind it) running, the same way
// `carcheck.mjs` does: WF_URL defaults to http://127.0.0.1:4180. It registers a
// throwaway account, so it wants a server whose database is disposable.
//
// Two bugs are pinned down here.
//
//  1. "汽车生成地点出现莫名透明碰撞箱": a car taken straight off its plan spot
//     kept its parking collider, because nothing recorded which chunk held it.
//     The box stayed on the verge with no car in it — and since the car probes
//     the world with its own body, the car could not be driven off its own spot
//     either. A taken car has to leave no collider behind.
//
//  2. "退出游戏重新登录后汽车的位置不会保留": the server remembered where the
//     walker was but not what they were driving. Signing back in dropped the
//     walker at the car's last spot with the car back on its verge — 4 km away
//     — and, if they left in the driver's seat, standing inside nothing. The
//     car's spot and tank travel with the position now.
import { chromium } from 'playwright';

const BASE = process.env.WF_URL ?? 'http://127.0.0.1:4180';
const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};

const name = `car${Date.now().toString(36)}`;
const password = 'a-long-enough-password';

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: { width: 1024, height: 640 }, hasTouch: true });
const page = await context.newPage();
page.setDefaultTimeout(300000);
const errors = [];
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`[console] ${m.text()}`);
});

const authVisible = () => page.evaluate(() => !document.getElementById('authScreen').classList.contains('is-hidden'));
const startVisible = () => page.evaluate(() => !document.getElementById('startScreen').classList.contains('is-hidden'));

async function signIn(mode) {
  await page.waitForFunction(() => {
    const auth = document.getElementById('authScreen');
    const start = document.getElementById('startScreen');
    return !auth.classList.contains('is-hidden') || !start.classList.contains('is-hidden');
  }, null, { timeout: 300000 });
  if (await authVisible()) {
    await page.evaluate((m) => {
      document.querySelector(`[data-auth-mode="${m}"]`)?.click();
    }, mode);
    await page.fill('#authName', name);
    await page.fill('#authPassword', password);
    await page.evaluate(() => {
      document.getElementById('authForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }
  await page.waitForFunction(() => !document.getElementById('startScreen').classList.contains('is-hidden'), null, { timeout: 300000 });
  await page.evaluate(() => document.getElementById('startButton').click());
  await page.waitForFunction(() => {
    const s = getComputedStyle(document.getElementById('hud'));
    return s.visibility === 'visible' && Number(s.opacity) > 0.9;
  }, null, { timeout: 120000 });
  await page.waitForFunction(() => Boolean(window.__wheatfield?.player), null, { timeout: 120000 });
}

const prompt = () => page.evaluate(() => (document.getElementById('interactionPrompt').classList.contains('is-hidden')
  ? '(hidden)'
  : document.getElementById('promptText').textContent));
const waitPrompt = (wanted) => page.waitForFunction((w) => {
  const text = document.getElementById('promptText').textContent;
  const hidden = document.getElementById('interactionPrompt').classList.contains('is-hidden');
  return !hidden && (Array.isArray(w) ? w.includes(text) : text === w);
}, wanted, { timeout: 120000 });
const pressE = () => page.evaluate(() => window.dispatchEvent(
  new KeyboardEvent('keydown', { code: 'KeyE', bubbles: true, cancelable: true }),
));
// Frames, not milliseconds: a headless page throttles requestAnimationFrame
// whenever nothing is waiting on it, so a wait for time can be a wait for one
// frame. Waiting on frames keeps the county running while the test looks away.
const idle = (count = 4) => page.evaluate((n) => new Promise((resolve) => {
  let i = 0;
  const step = () => {
    i += 1;
    if (i >= n) resolve(true);
    else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}), count);

/** Where the car is, and whether the walker is in it. */
const carState = () => page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const driven = player.car;
  const vehicle = driven ? driven.vehicle : world.getNearestVehicle(player.position, 6);
  if (!vehicle) return { inCar: Boolean(driven), vehicle: null };
  return {
    inCar: Boolean(driven),
    vehicle: {
      key: vehicle.worldKey,
      x: +vehicle.x.toFixed(2),
      z: +vehicle.z.toFixed(2),
      // While driving, the tank lives on the seat, not on the record: the car's
      // own `fuel` is only written back when it is parked.
      fuel: Math.round((driven ? driven.fuel : vehicle.fuel) ?? -1),
      driving: Boolean(vehicle.driving),
    },
    player: { x: +player.position.x.toFixed(2), z: +player.position.z.toFixed(2) },
  };
});

/** Every collider the world would stop a walker with, near a point. */
const collidersNear = (x, z, radius = 5) => page.evaluate(([px, pz, r]) => {
  const { world } = window.__wheatfield;
  const out = [];
  for (const chunk of world.roadChunks.values()) {
    for (const collider of chunk.colliders) {
      if (Math.hypot(collider.x - px, collider.z - pz) > r) continue;
      out.push({
        kind: collider.type === 'box' ? 'box' : 'circle',
        x: +collider.x.toFixed(2),
        z: +collider.z.toFixed(2),
        hx: collider.hx,
        hz: collider.hz,
      });
    }
  }
  return out;
}, [x, z, radius]);

/** Signs out from the pause card, the way the account flow does it. */
async function signOut() {
  await page.evaluate(() => window.__wheatfield.player.releaseLock());
  await page.waitForFunction(() => !document.getElementById('pauseScreen').classList.contains('is-hidden'), null, { timeout: 60000 });
  await page.evaluate(() => document.getElementById('signOutButton').click());
  await page.waitForFunction(() => !document.getElementById('authScreen').classList.contains('is-hidden'), null, { timeout: 120000 });
  // The position is written by the socket's close handler, not by the form:
  // give the server the moment it needs before the next sign-in reads it back.
  await page.waitForTimeout(500);
}

/**
 * Drives the car forward `distance` metres.
 *
 * The physics is stepped by hand instead of waiting for the renderer: a
 * headless page throttles `requestAnimationFrame` to about one frame a second
 * whenever nothing is painting, and a test that waits for the car that way
 * waits for a car that is barely moving. `player.update()` is the same code
 * the frame loop calls, so what is tested is the real drive.
 */
async function drive(distance) {
  const result = await page.evaluate((d) => {
    const { player, world } = window.__wheatfield;
    const car = player.car;
    if (!car) return { error: 'not driving' };
    const from = { x: car.x, z: car.z };
    player.setAnalog(0, 1);
    let frames = 0;
    for (; frames < 60 * 40; frames += 1) {
      player.update(1 / 60);
      if (frames % 15 === 0) world.update(player.position.x, player.position.z);
      if (Math.hypot(car.x - from.x, car.z - from.z) > d) break;
    }
    player.clearAnalog();
    for (let i = 0; i < 60 * 10 && Math.abs(car.speed) > 0.3; i += 1) player.update(1 / 60);
    return {
      frames,
      travelled: +Math.hypot(car.x - from.x, car.z - from.z).toFixed(2),
      speed: +car.speed.toFixed(2),
      fuel: Math.round(car.fuel),
    };
  }, distance);
  console.log('  drive', JSON.stringify(result));
  return result;
}

try {
  await page.goto(`${BASE}/?touch=1`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await signIn('register');

  // ------------------------------------------------ the plan spot's box
  await page.evaluate(() => window.__wheatfield.teleport(2566, 1.6));
  await page.waitForFunction(() => Boolean(window.__wheatfield.world.getNearestVehicle(window.__wheatfield.player.position, 60)), null, { timeout: 120000 });
  const plan = await page.evaluate(() => {
    const { world, player } = window.__wheatfield;
    const v = world.getNearestVehicle(player.position, 60);
    return { key: v.worldKey, x: +v.x.toFixed(2), z: +v.z.toFixed(2), fuel: Math.round(v.fuel ?? -1) };
  });
  const before = await collidersNear(plan.x, plan.z);
  ok('车位上有碰撞体（停着的车是实心的）', before.length > 0, `${before.length} 个`);

  await page.evaluate(([x, z]) => {
    const { world, player } = window.__wheatfield;
    const feet = world.surfaceHeight(x + 2.2, z, world.surfaceHeight(x, z) + 1);
    player.position.set(x + 2.2, feet + 1.72, z);
    player.feetY = feet;
    player.velocity.set(0, 0, 0);
    world.update(x + 2.2, z);
  }, [plan.x, plan.z]);
  await waitPrompt(['上车', '上车（没油）']);
  await pressE();
  await page.waitForFunction(() => Boolean(window.__wheatfield.player.car), null, { timeout: 60000 });
  const afterTake = await collidersNear(plan.x, plan.z);
  ok('上车后原地不留透明碰撞箱', afterTake.length === 0, `${afterTake.length} 个：${JSON.stringify(afterTake)}`);

  // The car used to be stuck inside that box, which is the same bug seen from
  // the driving seat: it could not be driven off its plan spot at all.
  await drive(25);
  const moved = await carState();
  const travelled = Math.hypot(moved.vehicle.x - plan.x, moved.vehicle.z - plan.z);
  ok('车能开出车位', travelled > 20, `开了 ${travelled.toFixed(1)} m`);
  // A metre driven is a metre of tank: fuel is spent by distance, coasting
  // included, so the two numbers have to agree to the metre.
  ok('油耗按米数扣', Math.abs(plan.fuel - moved.vehicle.fuel - travelled) <= 2,
    `${plan.fuel} → ${moved.vehicle.fuel}，开了 ${travelled.toFixed(1)} m`);

  // Get out, so the record saved is a parked car.
  for (let press = 0; press < 4; press += 1) {
    if (!(await page.evaluate(() => Boolean(window.__wheatfield.player.car)))) break;
    await pressE();
    await idle(4);
  }
  const parked = await carState();
  ok('下车后车停在原地', parked.inCar === false && Boolean(parked.vehicle), JSON.stringify(parked));
  ok('下车后车有碰撞体', (await collidersNear(parked.vehicle.x, parked.vehicle.z, 1)).length > 0);

  // -------------------------------------- out of the game, and back in
  await signOut();
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 });
  await signIn('login');

  const resumed = await carState();
  const gap = resumed.vehicle
    ? Math.hypot(resumed.vehicle.x - parked.vehicle.x, resumed.vehicle.z - parked.vehicle.z)
    : Infinity;
  ok('重新登录后车还在原地', Boolean(resumed.vehicle) && gap < 2.5,
    resumed.vehicle ? `差 ${gap.toFixed(2)} m：${JSON.stringify(resumed.vehicle)} 期望 ${JSON.stringify(parked.vehicle)}` : '附近没有车');
  ok('车是同一辆', resumed.vehicle?.key === parked.vehicle.key, `${resumed.vehicle?.key} / ${parked.vehicle.key}`);
  // The car is rebuilt before any chunk exists, so its collider has to arrive
  // with the chunk that streams in around the walker afterwards.
  ok('回来以后车还是实心的（碰撞体跟着分块补上）',
    (await collidersNear(parked.vehicle.x, parked.vehicle.z, 1)).length > 0,
    JSON.stringify(await collidersNear(parked.vehicle.x, parked.vehicle.z, 1)));
  ok('油箱没变', Math.abs((resumed.vehicle?.fuel ?? -1) - parked.vehicle.fuel) <= 2,
    `${resumed.vehicle?.fuel} / ${parked.vehicle.fuel}`);
  const duplicates = await page.evaluate((key) => {
    const { world } = window.__wheatfield;
    let count = 0;
    for (const chunk of world.roadChunks.values()) {
      for (const vehicle of chunk.vehicles) {
        // A plan car that was rebuilt would sit inside its chunk's group. A
        // driven car lives under the world root, so this counts only copies.
        if (vehicle.worldKey === key && vehicle.group.parent === chunk.group) count += 1;
      }
    }
    return count;
  }, plan.key);
  ok('原来生成它的车位上没有第二辆车', duplicates === 0, `${duplicates} 辆`);
  ok('身后没有透明碰撞箱', (await collidersNear(plan.x, plan.z)).length === 0,
    JSON.stringify(await collidersNear(plan.x, plan.z)));

  // ------------------------------------- and once more, in the driving seat
  await page.evaluate(([x, z]) => {
    const { world, player } = window.__wheatfield;
    const feet = world.surfaceHeight(x + 2.2, z, world.surfaceHeight(x, z) + 1);
    player.position.set(x + 2.2, feet + 1.72, z);
    player.feetY = feet;
    player.velocity.set(0, 0, 0);
    world.update(x + 2.2, z);
  }, [resumed.vehicle.x, resumed.vehicle.z]);
  await waitPrompt(['上车', '上车（没油）']);
  await pressE();
  await page.waitForFunction(() => Boolean(window.__wheatfield.player.car), null, { timeout: 60000 });
  await drive(12);
  const driving = await carState();
  // The car record is published by the frame loop, at most once a second:
  // two frames a second apart is what a real browser does anyway.
  await idle(3);
  await page.waitForTimeout(1200);
  await idle(3);
  await signOut();
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 });
  await signIn('login');
  const back = await carState();
  ok('在车上退出，回来还在车上', back.inCar === true, JSON.stringify(back));
  if (back.vehicle) {
    const distance = Math.hypot(back.vehicle.x - driving.vehicle.x, back.vehicle.z - driving.vehicle.z);
    ok('车停在退出时的位置', distance < 3, `差 ${distance.toFixed(2)} m`);
    ok('油箱还是退出时的数', Math.abs(back.vehicle.fuel - driving.vehicle.fuel) <= 2,
      `${back.vehicle.fuel} / ${driving.vehicle.fuel}`);
  } else {
    ok('车还在手边', false, JSON.stringify(back));
  }

  console.log('errors', errors.length ? errors.slice(0, 6).join(' | ') : 'none');
  ok('没有报错', errors.length === 0, errors.slice(0, 2).join(' | '));
} catch (error) {
  console.error('测试异常：', error.message);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
  fail.push('exception');
} finally {
  await browser.close();
}

console.log(fail.length ? `\n失败 ${fail.length} 项：${fail.join('、')}` : '\n全部通过');
process.exit(fail.length ? 1 : 0);

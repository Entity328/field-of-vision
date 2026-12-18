// Check for the fuel drums, the empty shop and /tp-store.
//
//   node scripts/storecheck.mjs
//
// One offline walker on a dev server (127.0.0.1:4180). What is checked:
//   - /tp-store lands on the forecourt of the nearest station, on foot
//   - the shop is a room: you can walk in through the doorway, the floor is
//     the shop floor, and there is nothing standing inside it
//   - a station has 1–3 drums, fixed by its seed
//   - a drum is picked up, filled at a pump again and again, poured into a car
//     anywhere, and comes back empty
//   - one refuel is 4000 m (4 km), at a pump and from a drum
//   - /tp-store with a car brings the car too
import { chromium } from 'playwright';

const BASE = process.env.WF_URL ?? 'http://127.0.0.1:4180';
const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
// ?touch=1 gives the player a virtual lock, so the E key works without pointer
// lock (and the prompt pill is tappable, which is how a phone presses E).
const context = await browser.newContext({ viewport: { width: 1024, height: 640 }, hasTouch: true, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(120000);
const errors = [];
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`[console] ${m.text()}`);
});

const E = () => page.evaluate(() => {
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', bubbles: true, cancelable: true }));
});
const waitPrompt = (text) => page.waitForFunction(
  (wanted) => document.getElementById('promptText').textContent === wanted
    && !document.getElementById('interactionPrompt').classList.contains('is-hidden'),
  text,
  { timeout: 60000 },
);
await page.goto(`${BASE}/?touch=1`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.evaluate(() => document.getElementById('authOffline').click());
await page.waitForFunction(
  () => !document.getElementById('startScreen').classList.contains('is-hidden'),
  null,
  { timeout: 240000 },
);
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 240000 });
await page.evaluate(() => document.getElementById('startButton').click());
await page.waitForFunction(
  () => {
    const s = getComputedStyle(document.getElementById('hud'));
    return s.visibility === 'visible' && Number(s.opacity) > 0.9;
  },
  null,
  { timeout: 120000 },
);

// ------------------------------------------------- the grid and /tp-store
const counts = await page.evaluate(() => {
  const { world } = window.__wheatfield;
  const out = [];
  for (let k = 0; k < 12; k += 1) {
    const st = world.getNearestStation({ x: 0, z: k * 4096 + 2048 });
    if (st) out.push(st.barrels);
  }
  return out;
});
console.log('barrel counts', JSON.stringify(counts));
ok('每个加油站 1–3 个油桶', counts.length >= 4 && counts.every((n) => n >= 1 && n <= 3), `${counts.length} 站：${counts.join(' ')}`);
ok('数量不只是同一个值', new Set(counts).size > 1, [...new Set(counts)].join('/'));

const chatNow = await page.evaluate(() => {
  const input = document.getElementById('chatInput');
  input.value = '/tp-store';
  document.getElementById('chatForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  // Chat lines fade after 14 s, and building the station's chunk can take
  // longer than that under swiftshader, so read the line while it is there.
  return document.getElementById('chatLog').textContent;
});
console.log('chat', chatNow);
// The chunk (and with it the apron and the shop floor) is built over the next
// frames; wait for the shop floor before measuring anything. floorAt only
// considers floors within 1.2 m of the height it is asked from, so probe from
// just above the forecourt.
await page.waitForFunction(() => {
  const { world, player } = window.__wheatfield;
  const st = world.getNearestStation(player.position);
  if (!st) return false;
  const cos = Math.cos(st.yaw);
  const sin = Math.sin(st.yaw);
  const x = st.x + -5.5 * sin;
  const z = st.z + -5.5 * cos;
  return Math.abs(world.surfaceHeight(x, z, st.y + 0.5) - (st.y + 0.17)) < 0.03;
}, null, { timeout: 120000 });
// Landing is on bare terrain until the chunk is built; the walker then steps
// up onto the apron on its own. Wait for that before measuring.
await page.waitForFunction(() => {
  const { world, player } = window.__wheatfield;
  const st = world.getNearestStation(player.position);
  return Boolean(st) && Math.abs(player.feetY - (st.y + 0.13)) < 0.04;
}, null, { timeout: 60000 });

const arrival = await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const st = world.getNearestStation(player.position);
  const cos = Math.cos(st.yaw);
  const sin = Math.sin(st.yaw);
  const dx = player.position.x - st.x;
  const dz = player.position.z - st.z;
  return {
    lx: +(dx * cos - dz * sin).toFixed(2),
    lz: +(dx * sin + dz * cos).toFixed(2),
    feet: +(player.feetY - st.y).toFixed(2),
    stationZ: Math.round(st.z),
  };
});
console.log('arrival', JSON.stringify(arrival));
ok('走路 /tp-store 落在店门口', Math.abs(arrival.lx) < 0.4 && Math.abs(arrival.lz + 2.3) < 0.4,
  `local=(${arrival.lx}, ${arrival.lz})`);
ok('落在前场板上（0.12 m）', Math.abs(arrival.feet - 0.12) < 0.05, `feet=+${arrival.feet}`);
ok('/tp-store 在聊天里回了话', chatNow.includes('最近加油站'), chatNow);

// Wait until the station's chunk (with its drums) is built.
await page.waitForFunction(() => {
  const { world, player } = window.__wheatfield;
  const key = world.getNearestStation(player.position)?.worldKey;
  return [...world.roadChunks.values()]
    .flatMap((chunk) => chunk.stations)
    .some((station) => station.worldKey === key && station.barrels.length > 0);
}, null, { timeout: 120000 });

// ----------------------------------------------------------- the shop room
// The walker starts in front of the doorway and holds "forward" for a moment.
await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const st = world.getNearestStation(player.position);
  const cos = Math.cos(st.yaw);
  const sin = Math.sin(st.yaw);
  const wx = st.x + 0 * cos + -2.0 * sin;
  const wz = st.z - 0 * sin + -2.0 * cos;
  player.position.x = wx;
  player.position.z = wz;
  player.feetY = st.y + 0.12;
  player.position.y = player.feetY + 1.72;
  player.yaw = st.yaw;
  player.pitch = 0;
  player.velocity.set(0, 0, 0);
  player.setAnalog(0, 1);
  world.update(wx, wz);
});
await page.waitForTimeout(2600);
// Keep walking: through the doorway and all the way to the back wall. That one
// run shows both that the door is walkable and that nothing stands in the room.
const deep = await page
  .waitForFunction(() => {
    const { world, player } = window.__wheatfield;
    const st = world.getNearestStation(player.position);
    if (!st) return false;
    const dx = player.position.x - st.x;
    const dz = player.position.z - st.z;
    return dx * Math.sin(st.yaw) + dz * Math.cos(st.yaw) < -7.2;
  }, null, { timeout: 120000 })
  .then(() => true)
  .catch(() => false);
// A last two seconds of pushing, so a wall that does not hold is visible.
await page.waitForTimeout(2000);
const walkedIn = await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const st = world.getNearestStation(player.position);
  const cos = Math.cos(st.yaw);
  const sin = Math.sin(st.yaw);
  const dx = player.position.x - st.x;
  const dz = player.position.z - st.z;
  player.setAnalog(0, 0);
  return {
    lx: +(dx * cos - dz * sin).toFixed(2),
    lz: +(dx * sin + dz * cos).toFixed(2),
    feet: +(player.feetY - st.y).toFixed(2),
  };
});
console.log('walked in', JSON.stringify(walkedIn));
ok('能从门走到店的后墙，被墙挡住', deep && walkedIn.lz < -7.15 && walkedIn.lz > -7.75,
  `local=(${walkedIn.lx}, ${walkedIn.lz})`);
ok('店里踩的是店内地板（0.17 m）', Math.abs(walkedIn.feet - 0.17) < 0.06, `feet=+${walkedIn.feet}`);

const room = await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const st = world.getNearestStation(player.position);
  const cos = Math.cos(st.yaw);
  const sin = Math.sin(st.yaw);
  const at = (lx, lz) => ({ x: st.x + lx * cos + lz * sin, z: st.z - lx * sin + lz * cos });
  const contained = (c, point) => {
    if (c.type === 'box') {
      const cc = Math.cos(c.rotation ?? 0);
      const ss = Math.sin(c.rotation ?? 0);
      const dx = point.x - c.x;
      const dz = point.z - c.z;
      return Math.abs(dx * cc - dz * ss) < c.hx && Math.abs(dx * ss + dz * cc) < c.hz;
    }
    return Math.hypot(point.x - c.x, point.z - c.z) < c.radius;
  };
  const probes = [];
  for (const lx of [-2.2, 0, 2.2]) {
    for (const lz of [-7.0, -5.5, -4.5]) {
      const point = at(lx, lz);
      const blockers = world.getCollidersNear(point, 0.2).filter((c) => contained(c, point));
      probes.push({
        lx,
        lz,
        blockers: blockers.length,
        floor: +(world.surfaceHeight(point.x, point.z, st.y + 0.5) - st.y).toFixed(2),
      });
    }
  }
  // A point on the middle of the front wall's line must be free: that is the
  // doorway. The same line 1.5 m to either side is wall.
  const door = at(0, -4.03);
  const wallL = at(-1.5, -4.03);
  const wallR = at(1.5, -4.03);
  const blocked = (point) => world.getCollidersNear(point, 0.2).some((c) => contained(c, point));
  return {
    probes,
    doorBlocked: blocked(door),
    wallBlocked: [blocked(wallL), blocked(wallR)],
  };
});
console.log('room', JSON.stringify(room));
ok('店门洞是通的，两侧是墙',
  room.doorBlocked === false && room.wallBlocked.every(Boolean),
  JSON.stringify({ door: room.doorBlocked, walls: room.wallBlocked }));
ok('店里什么都没有（9 个探测点全空）',
  room.probes.every((p) => p.blockers === 0 && Math.abs(p.floor - 0.17) < 0.06),
  JSON.stringify(room.probes.map((p) => `${p.floor}/${p.blockers}`)));

// -------------------------------------------------------------- the drums
// Walk to each drum and pick it up with the interaction key.
const drums = await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const key = world.getNearestStation(player.position)?.worldKey;
  return [...world.roadChunks.values()]
    .flatMap((chunk) => chunk.stations)
    .filter((station) => station.worldKey === key)
    .flatMap((station) => station.barrels)
    .filter((b) => !b.taken)
    .map((b) => ({ x: b.x, z: b.z, station: b.station }));
});
console.log('drums', JSON.stringify(drums));
ok('前场上有 1–3 个油桶', drums.length >= 1 && drums.length <= 3, `${drums.length} 个`);

for (const drum of drums) {
  await page.evaluate(([x, z]) => {
    const { world, player } = window.__wheatfield;
    // Stand 1.4 m to one side of the drum, on the apron.
    const st = world.getNearestStation(player.position);
    const px = x + 1.4;
    player.position.x = px;
    player.position.z = z;
    player.feetY = world.surfaceHeight(px, z, st.y + 1.2);
    player.position.y = player.feetY + 1.72;
    player.velocity.set(0, 0, 0);
    world.update(px, z);
  }, [drum.x, drum.z]);
  await waitPrompt('拿起油桶');
  await E();
  await page.waitForFunction(
    (count) => window.__wheatfield.player.barrels.empty === count,
    drums.indexOf(drum) + 1,
    { timeout: 30000 },
  );
}
const carried = await page.evaluate(() => ({ ...window.__wheatfield.player.barrels }));
console.log('carried', JSON.stringify(carried));
ok('按 E 能拿起空油桶', carried.empty === drums.length && carried.full === 0);

await page.waitForFunction(
  (count) => document.getElementById('canEmpty').textContent === String(count),
  drums.length,
  { timeout: 30000 },
);
const hud = await page.evaluate(() => ({
  visible: !document.getElementById('canGauge').classList.contains('is-hidden'),
  full: document.getElementById('canFull').textContent,
  empty: document.getElementById('canEmpty').textContent,
}));
console.log('hud', JSON.stringify(hud));
ok('HUD 显示油桶数量', hud.visible && hud.empty === String(drums.length), JSON.stringify(hud));

// ------------------------------------------------- filling at the pump
const pump = await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const key = world.getNearestStation(player.position)?.worldKey;
  const station = [...world.roadChunks.values()]
    .flatMap((c) => c.stations)
    .find((s) => s.worldKey === key);
  return { x: station.pumps[0].x, z: station.pumps[0].z };
});
await page.evaluate(([x, z]) => {
  const { world, player } = window.__wheatfield;
  const st = world.getNearestStation(player.position);
  // 1.8 m in front of the nozzle (+local Z faces the forecourt).
  const wx = x + Math.sin(st.yaw) * 1.8;
  const wz = z + Math.cos(st.yaw) * 1.8;
  player.position.x = wx;
  player.position.z = wz;
  player.feetY = world.surfaceHeight(wx, wz, st.y + 1.2);
  player.position.y = player.feetY + 1.72;
  player.velocity.set(0, 0, 0);
  world.update(wx, wz);
}, [pump.x, pump.z]);
await waitPrompt('接油');
await E();
await page.waitForFunction(() => window.__wheatfield.player.barrels.full === 1, null, { timeout: 30000 });
ok('加油机旁按 E 能接油', await page.evaluate(() => window.__wheatfield.player.barrels.full === 1));
// The pump is an infinite source: call it again and again, up to the number
// of empty drums carried. No cooldown, no per-visit limit.
const nDrums = drums.length;
for (let i = 1; i < nDrums; i += 1) {
  await E();
  await page.waitForFunction(
    (count) => window.__wheatfield.player.barrels.full === count,
    i + 1,
    { timeout: 30000 },
  );
}
const filled = await page.evaluate(() => ({ ...window.__wheatfield.player.barrels }));
console.log('filled', JSON.stringify(filled));
ok('同一台加油机连续接满所有空桶', filled.full === nDrums && filled.empty === 0, JSON.stringify(filled));

// -------------------------------------------------- a full drum in a car
// The first teaching car is about 2.5 km along z; the debug teleport puts the
// walker beside that chunk, then we find the car and stand next to it.
await page.evaluate(() => window.__wheatfield.teleport(2566, 1.6));
await page.waitForFunction(() => {
  const { world, player } = window.__wheatfield;
  return Boolean(world.getNearestVehicle(player.position, 60));
}, null, { timeout: 120000 });
const nearCar = await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const v = world.getNearestVehicle(player.position, 60);
  return { x: v.x, z: v.z, fuel: v.fuel, maxFuel: window.__wheatfield.player.car?.maxFuel ?? null };
});
await page.evaluate(([x, z]) => {
  const { world, player } = window.__wheatfield;
  player.position.x = x + 2.2;
  player.position.z = z;
  player.feetY = world.surfaceHeight(player.position.x, z, world.surfaceHeight(x, z) + 1);
  player.position.y = player.feetY + 1.72;
  player.velocity.set(0, 0, 0);
  world.update(player.position.x, z);
}, [nearCar.x, nearCar.z]);
// A car may already be out of fuel, in which case the pill says so.
await page.waitForFunction(() => {
  const text = document.getElementById('promptText').textContent;
  return (text === '上车' || text === '上车（没油）')
    && !document.getElementById('interactionPrompt').classList.contains('is-hidden');
}, null, { timeout: 60000 });
await E();
await page.waitForFunction(() => Boolean(window.__wheatfield.player.car), null, { timeout: 30000 });
const carState = await page.evaluate(() => {
  const { player } = window.__wheatfield;
  // Force the tank low: the first car may already be nearly full.
  player.car.fuel = 200;
  return { maxFuel: player.car.maxFuel, fuel: player.car.fuel };
});
console.log('car', JSON.stringify({ ...carState, nearCar }));
ok('一箱油是 4000 m（4 km）', carState.maxFuel === 4000, `maxFuel=${carState.maxFuel}`);

await waitPrompt('用油桶加油');
await E();
await page.waitForFunction(() => window.__wheatfield.player.car.fuel >= 3999, null, { timeout: 30000 });
const poured = await page.evaluate(() => ({
  fuel: window.__wheatfield.player.car.fuel,
  barrels: { ...window.__wheatfield.player.barrels },
  prompt: document.getElementById('promptText').textContent,
  promptHidden: document.getElementById('interactionPrompt').classList.contains('is-hidden'),
}));
console.log('poured', JSON.stringify(poured));
ok('油桶能把车加满，且桶变回空桶', poured.fuel === 4000 && poured.barrels.full === nDrums - 1 && poured.barrels.empty === 1,
  JSON.stringify(poured.barrels));

// -------------------------------------------------- /tp-store with the car
await page.evaluate(() => {
  const input = document.getElementById('chatInput');
  input.value = '/tp-store';
  document.getElementById('chatForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
});
const carArrival = await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const st = world.getNearestStation(player.position);
  const cos = Math.cos(st.yaw);
  const sin = Math.sin(st.yaw);
  const dx = player.car.x - st.x;
  const dz = player.car.z - st.z;
  return {
    lx: +(dx * cos - dz * sin).toFixed(2),
    lz: +(dx * sin + dz * cos).toFixed(2),
    speed: player.car.speed,
    onFoot: Math.abs(player.position.x - player.car.x) < 0.01 && Math.abs(player.position.z - player.car.z) < 0.01,
  };
});
console.log('car arrival', JSON.stringify(carArrival));
ok('开车 /tp-store 把车也带过来', Math.abs(carArrival.lx + 6.2) < 0.4 && Math.abs(carArrival.lz - 2.1) < 0.4,
  `local=(${carArrival.lx}, ${carArrival.lz})`);
ok('车停下来，人坐在车里', Math.abs(carArrival.speed) < 0.01 && carArrival.onFoot);

// -------------------------------------------------- pump refuel in the car
// Park between the pumps, low tank: the pump fills 4 km; then the empty drum
// is filled again at the same pump.
await page.evaluate(() => {
  const { world, player } = window.__wheatfield;
  const st = world.getNearestStation(player.position);
  const cos = Math.cos(st.yaw);
  const sin = Math.sin(st.yaw);
  const lx = 0;
  const lz = 2.6;
  const wx = st.x + lx * cos + lz * sin;
  const wz = st.z - lx * sin + lz * cos;
  const car = player.car;
  car.x = wx;
  car.z = wz;
  car.y = st.y + 0.12;
  car.fuel = 100;
  car.speed = 0;
  player.velocity.set(0, 0, 0);
  player.position.set(wx, car.y + 1.72, wz);
  player.feetY = car.y;
  world.update(wx, wz);
});
await waitPrompt('加油');
await E();
await page.waitForFunction(() => window.__wheatfield.player.car.fuel >= 3999, null, { timeout: 30000 });
ok('加油机把车加满 4000 m', await page.evaluate(() => window.__wheatfield.player.car.fuel === 4000));
const beforeRefill = await page.evaluate(() => ({ ...window.__wheatfield.player.barrels }));
await waitPrompt('接油');
await E();
await page.waitForFunction(() => window.__wheatfield.player.barrels.empty === 0, null, { timeout: 30000 });
const last = await page.evaluate(() => ({ ...window.__wheatfield.player.barrels }));
ok('空桶在加油机处还能再接一次',
  last.empty === 0 && last.full === beforeRefill.full + 1,
  JSON.stringify({ before: beforeRefill, after: last }));

// --------------------------------------------- a refresh keeps the drums
// Drums are carried, not dropped: leaving the game and coming back must not
// empty your hands. They live in localStorage under the seed, so a reload is
// the same walker with the same drums.
const beforeReload = await page.evaluate(() => ({ ...window.__wheatfield.player.barrels }));
await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 });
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
await page.waitForFunction(
  (full) => document.getElementById('canFull').textContent === String(full)
    && !document.getElementById('canGauge').classList.contains('is-hidden'),
  beforeReload.full,
  { timeout: 60000 },
).catch(() => {});
const restored = await page.evaluate(() => ({
  ...window.__wheatfield.player.barrels,
  gauge: !document.getElementById('canGauge').classList.contains('is-hidden'),
  shown: `${document.getElementById('canFull').textContent}/${document.getElementById('canEmpty').textContent}`,
}));
console.log('after reload', JSON.stringify({ beforeReload, restored }));
ok('刷新后手里的油桶还在', restored.full === beforeReload.full && restored.empty === beforeReload.empty,
  `${JSON.stringify(beforeReload)} → ${JSON.stringify({ full: restored.full, empty: restored.empty })}`);
ok('刷新后 HUD 立刻显示这些桶', restored.gauge && restored.shown === `${beforeReload.full}/${beforeReload.empty}`,
  restored.shown);

console.log('errors', errors.length ? errors.slice(0, 8).join(' | ') : 'none');
ok('没有报错', errors.length === 0, errors.slice(0, 2).join(' | '));
await browser.close();
if (fail.length) {
  console.log(`\n${fail.length} 项没过：${fail.join('、')}`);
  process.exitCode = 1;
} else {
  console.log('\n全部通过');
}

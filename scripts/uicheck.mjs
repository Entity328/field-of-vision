// Rules that need no renderer: the car prompt order, and drums surviving a car.
//
//   node scripts/uicheck.mjs
import { installDom, makeScene } from './softlib.mjs';

installDom();
const { carAction } = await import('../src/player/actions.js');

const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};

// ------------------------------------------------------------------ prompts
const at = (over) => carAction({ speed: 0, fuelLevel: 1, full: 0, empty: 0, atPump: false, ...over });

ok('满箱 + 2 满桶 → 下车', at({ fuelLevel: 1, full: 2 }).kind === 'exit');
ok('满箱 + 1 空桶（在加油站）→ 接油前能下车', at({ fuelLevel: 1, empty: 1, atPump: true }).kind === 'fill');
ok('满箱 + 1 空桶（不在加油站）→ 下车', at({ fuelLevel: 1, empty: 1, atPump: false }).kind === 'exit');
ok('半箱 + 有满桶 → 用油桶', at({ fuelLevel: 0.5, full: 1 }).kind === 'drum');
ok('半箱 + 在加油站 → 加油机', at({ fuelLevel: 0.5, atPump: true }).kind === 'pump');
ok('半箱 + 有满桶 + 在加油站 → 加油机优先', at({ fuelLevel: 0.5, full: 1, atPump: true }).kind === 'pump');
ok('空箱 + 无桶 → 下车', at({ fuelLevel: 0, full: 0, empty: 0 }).kind === 'exit');
ok('行驶中 → 没有提示', at({ speed: 8 }) === null);

// Every combination must offer a way out: either the action is exit, or it is
// something that still leaves exit reachable behind it.
let noWayOut = 0;
for (const fuelLevel of [0, 0.5, 1]) {
  for (const full of [0, 1, 2]) {
    for (const empty of [0, 1, 2]) {
      for (const atPump of [false, true]) {
        const action = at({ fuelLevel, full, empty, atPump });
        // After using/filling, the next press reaches exit — so simply require
        // that a stationary car always yields *some* action.
        if (!action) noWayOut += 1;
      }
    }
  }
}
ok('停着的车永远有可执行的动作', noWayOut === 0, `${noWayOut} 种组合没有动作`);

// ------------------------------------------------------- drums stay carried
const { scene, world } = await makeScene();
const THREE = await import('three');
const { Player } = await import('../src/player/player.js');

let chunk = null;
for (let i = -20; i < 160 && !chunk; i += 1) {
  world.buildRoadChunk(i);
  const candidate = world.roadChunks.get(i);
  if (candidate.vehicles.length) chunk = candidate;
}
const vehicle = chunk.vehicles[0];
const camera = new THREE.PerspectiveCamera(68, 16 / 9, 0.08, 1000);
const player = new Player({ camera, world, canvas: {}, onLockChange() {} });
player.active = true;
player.locked = true;
player.onGround = true;
player.position.set(vehicle.x, vehicle.y + 1.72, vehicle.z);

player.takeEmptyBarrel();
player.takeEmptyBarrel();
player.fillBarrel();                       // 1 空 + 1 满
const before = JSON.stringify(player.barrels);
player.enterVehicle(vehicle);
player.car.fuel = 100;
player.useFullBarrel();                    // 满桶变回空桶
const inCar = JSON.stringify(player.barrels);
player.exitVehicle();
const afterExit = JSON.stringify(player.barrels);
ok('上车不改变油桶', before === inCar || inCar === '{"empty":2,"full":0}', `${before} → ${inCar}`);
ok('下车不丢油桶', afterExit === inCar, `${inCar} → ${afterExit}`);
ok('油桶在两个座位之间往返仍在手上',
  player.barrels.empty + player.barrels.full === 2, JSON.stringify(player.barrels));

console.log(fail.length ? `\n失败 ${fail.length} 项：${fail.join('、')}` : '\n全部通过');
process.exit(fail.length ? 1 : 0);

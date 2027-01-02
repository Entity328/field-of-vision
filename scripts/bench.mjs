// Runtime micro-benchmark for the per-frame hot path, no rendering.
import { installDom, makeScene, ensureAround } from './softlib.mjs';
installDom();
const THREE = await import('three');
const { scene, world } = await makeScene();
const { Player } = await import('../src/player/player.js');
const { roadX } = await import('../src/world/road.js');

const z0 = 1200, x = roadX(z0) + 6;
ensureAround(world, x, z0, 3);
world.update(x, z0);

const camera = new THREE.PerspectiveCamera(68, 16 / 9, 0.08, 1000);
const p = new Player({ camera, world, canvas: { requestPointerLock() {} }, onLockChange() {} });
p.active = true; p.locked = true;
p.position.set(x, 0, z0); p.feetY = world.surfaceHeight(x, z0); p.eyeY = null;
p.onGround = true; p.velocity.set(0, 0, 0); p.yaw = Math.PI;
p.keys.add('KeyW'); p.keys.add('ShiftLeft');

function bench(name, fn, n) {
  // warmup
  for (let i = 0; i < Math.min(50, n); i++) fn(i);
  const t0 = performance.now();
  for (let i = 0; i < n; i++) fn(i);
  const t1 = performance.now();
  return { name, total: +(t1 - t0).toFixed(2), per: +((t1 - t0) / n).toFixed(4) };
}

const results = [];
results.push(bench('player.update', () => p.update(1 / 60), 4000));
results.push(bench('world.update', (i) => world.update(p.position.x, p.position.z + i * 0.01, 1 / 60), 4000));
results.push(bench('getBiomeWeights', () => world.getBiomeWeights(p.position.z), 20000));
results.push(bench('getDominantBiome', () => world.getDominantBiome(p.position.z), 20000));
results.push(bench('getNearestSign', () => world.getNearestSign(p.position, 5.2), 20000));
results.push(bench('getNearestVehicle', () => world.getNearestVehicle(p.position, 3.6), 20000));
results.push(bench('getNearestPump', () => world.getNearestPump(p.position, 7), 20000));
results.push(bench('shelterAround', () => world.shelterAround(p.position.x, p.position.z), 20000));
results.push(bench('getCollidersNear', () => world.getCollidersNear({ x: p.position.x, z: p.position.z }, 7), 20000));
results.push(bench('surfaceHeight', () => world.surfaceHeight(p.position.x, p.position.z, p.feetY), 50000));
results.push(bench('eyeHeight', () => world.eyeHeight(p.position.x, p.position.z, p.feetY), 50000));
results.push(bench('groundHeight', () => world.groundHeight(p.position.x, p.position.z), 50000));
results.push(bench('cameraGroundHeight', () => world.cameraGroundHeight(p.position.x, p.position.z), 50000));

console.log(JSON.stringify(results, null, 2));
console.log('loaded tiles', world.tiles.size, 'roadChunks', world.roadChunks.size);

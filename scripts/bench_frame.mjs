// Simulates one animate() frame's own JS (no rendering) while the walker
// sprints along the road, and reports ms/frame plus per-op totals.
import { installDom, makeScene, ensureAround } from './softlib.mjs';
installDom();
const THREE = await import('three');
const { scene, world } = await makeScene();
const { Player } = await import('../src/player/player.js');
const { roadX } = await import('../src/world/road.js');

const z0 = 1200, x = roadX(z0) + 2;
ensureAround(world, x, z0, 4);

const camera = new THREE.PerspectiveCamera(68, 16 / 9, 0.08, 1000);
const p = new Player({ camera, world, canvas: { requestPointerLock() {} }, onLockChange() {} });
p.active = true; p.locked = true;
p.position.set(x, 0, z0); p.feetY = world.surfaceHeight(x, z0); p.eyeY = null;
p.onGround = true; p.velocity.set(0, 0, 0); p.yaw = Math.PI;
p.keys.add('KeyW'); p.keys.add('ShiftLeft');
world.update(p.position.x, p.position.z, 1 / 60);

const N = 3000;
const dt = 1 / 60;
// warm
for (let i = 0; i < 200; i++) {
  p.update(dt); world.update(p.position.x, p.position.z, dt);
  world.getBiomeWeights(p.position.z); world.getDominantBiome(p.position.z);
  world.shelterAround(p.position.x, p.position.z);
  world.getNearestVehicle(p.position, 3.6); world.getNearestSign(p.position, 5.2);
}

const t0 = performance.now();
let acc = 0;
for (let i = 0; i < N; i++) {
  p.update(dt);
  world.update(p.position.x, p.position.z, dt);
  const w = world.getBiomeWeights(p.position.z);
  world.getDominantBiome(p.position.z);
  world.shelterAround(p.position.x, p.position.z);
  world.getNearestVehicle(p.position, 3.6);
  world.getNearestSign(p.position, 5.2);
  acc += w.wheat;
}
const t1 = performance.now();
console.log(JSON.stringify({
  frames: N,
  msPerFrame: +((t1 - t0) / N).toFixed(4),
  totalMs: +(t1 - t0).toFixed(1),
  acc: +acc.toFixed(1),
  tiles: world.tiles.size,
  chunks: world.roadChunks.size,
}, null, 2));

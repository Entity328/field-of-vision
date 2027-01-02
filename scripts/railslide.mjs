// Headless check: walk along a bridge deck while pressing into the rail and
// measure how much the barrier's stopping distance wobbles.
import { installDom, makeScene, ensureAround } from './softlib.mjs';
installDom();
const THREE = await import('three');
const { scene, world } = await makeScene();
const { roadX, roadY } = await import('../src/world/road.js');
const { Player } = await import('../src/player/player.js');
const { BRIDGE_HALF } = await import('../src/core/constants.js');

let bridge = null;
for (let region = 1; region < 14 && !bridge; region += 1) {
  for (const f of world.landform.planFor(region).features) if (f.kind === 'bridge') bridge = f;
}
const midZ = (bridge.z0 + bridge.z1) / 2;
ensureAround(world, roadX(midZ), midZ, 1);

const camera = new THREE.PerspectiveCamera(68, 1.7, 0.1, 800);
const player = new Player({ camera, world, canvas: { addEventListener() {}, requestPointerLock() {} }, onLockChange: null });
player.touchMode = true;
player.locked = true;
const z = bridge.z0 + 10;
const deck = roadY(z);
player.position.set(roadX(z) + 3, deck + 1.72, z);
player.feetY = deck + 0.085;
player.velocity.set(0, 0, 0);
player.yaw = Math.PI; // forward is +z
player.keys.add('KeyW');
player.keys.add('KeyA'); // A walks toward +x, i.e. into the right-hand rail
const offsets = [];
for (let step = 0; step < 420; step += 1) {
  player.update(1 / 60);
  if (step > 120) offsets.push(player.position.x - roadX(player.position.z));
}
const railInner = BRIDGE_HALF - 0.2 - 0.28; // centre of the rail minus the cap
const min = Math.min(...offsets);
const max = Math.max(...offsets);
console.log(`bridge ${bridge.z0.toFixed(1)}..${bridge.z1.toFixed(1)} · rail inner face ${railInner.toFixed(2)} m from the centreline`);
console.log(`offset from centreline: ${min.toFixed(3)} .. ${max.toFixed(3)} (spread ${(max - min).toFixed(3)} m)`);
console.log(`player centre should stop at ${(railInner - 0.45).toFixed(3)} m`);
// Is the walker still on the deck at the far end of the run?
console.log(`walked to z ${player.position.z.toFixed(1)} · feetY ${player.feetY.toFixed(2)} · deck ${roadY(player.position.z).toFixed(2)}`);

// Find the exact frame where the car's y jumps, collapsing a cliff fall into
// a teleport. Track car.y vs ground around the tunnel.
import { installDom, makeScene, ensureAround } from './softlib.mjs';
installDom();
const THREE = await import('three');
const { scene, world } = await makeScene();
const { Player } = await import('../src/player/player.js');
const { roadX, roadY } = await import('../src/world/road.js');

let tunnel = null;
for (let i = 1; i < 20 && !tunnel; i += 1)
  for (const f of world.landform.planFor(i).features) if (f.kind === 'tunnel') { tunnel = f; break; }
const mid = (tunnel.z0 + tunnel.z1) / 2;
ensureAround(world, roadX(mid), mid, 2);
const x = roadX(mid);
const deck = roadY(mid);

const cam = new THREE.PerspectiveCamera(68, 16 / 9, 0.08, 1600);
const p = new Player({ camera: cam, world, canvas: {}, onLockChange() {} });
p.active = true; p.locked = true; p.onGround = true;
const group = new THREE.Group();
const vehicle = { x, z: mid, y: world.surfaceHeight(x, mid, deck + 20), yaw: 0, fuel: 500, worldKey: 'car:1:1', group };
p.car = { vehicle, x, z: mid, y: vehicle.y, yaw: 0, speed: 0, fuel: 500, maxFuel: 5000 };
p.keys.add('KeyW');

let prevY = p.car.y, prevZ = p.car.z, jumps = 0;
for (let i = 0; i < 400; i += 1) {
  p.update(1 / 60);
  const dy = p.car.y - prevY;
  const dz = p.car.z - prevZ;
  if (Math.abs(dy) > 0.5 || Math.abs(dz) > 3) {
    jumps += 1;
    console.log(`frame ${i}: y ${prevY.toFixed(2)} → ${p.car.y.toFixed(2)} (dy ${dy.toFixed(2)}), z ${prevZ.toFixed(1)} → ${p.car.z.toFixed(1)} (dz ${dz.toFixed(2)})`);
  }
  prevY = p.car.y; prevZ = p.car.z;
}
console.log('car jumps:', jumps, '| final', p.car.x.toFixed(1), p.car.y.toFixed(2), p.car.z.toFixed(1));

import { installDom, makeScene, ensureAround } from './softlib.mjs';
installDom();
const THREE = await import('three');
const { scene, world } = await makeScene();
const { Player } = await import('../src/player/player.js');
const { roadX, roadY } = await import('../src/world/road.js');

let tunnel = null;
for (let i = 1; i < 20 && !tunnel; i += 1) {
  for (const f of world.landform.planFor(i).features) if (f.kind === 'tunnel') { tunnel = f; break; }
}
const mid = (tunnel.z0 + tunnel.z1) / 2;
ensureAround(world, roadX(mid), mid, 2);

const x = roadX(mid), deck = roadY(mid);
const groundAbove = world.surfaceHeight(x, mid, deck + 20);
console.log('tunnel', tunnel.z0.toFixed(0), tunnel.z1.toFixed(0), '| deck', deck.toFixed(2), '| ridge', groundAbove.toFixed(2));

const cam = new THREE.PerspectiveCamera(68, 16 / 9, 0.08, 1600);
const p = new Player({ camera: cam, world, canvas: {}, onLockChange() {} });
p.active = true; p.locked = true; p.onGround = true;

const group = new THREE.Group();
const vehicle = { x, z: mid, y: groundAbove, yaw: 0, fuel: 500, worldKey: 'car:1:1', group };
p.car = { vehicle, x, z: mid, y: groundAbove, yaw: 0, speed: 0, fuel: 500, maxFuel: 5000 };

for (const [label, yaw] of [['+z', 0], ['-z', Math.PI]]) {
  p.car.x = x; p.car.z = mid; p.car.y = groundAbove; p.car.yaw = yaw; p.car.speed = 0;
  p.keys.clear(); p.keys.add('KeyW');
  const trace = [];
  let minY = Infinity;
  for (let i = 0; i < 300; i += 1) {
    p.update(1 / 60);
    if (i % 20 === 0) trace.push(`${(i / 60).toFixed(2)}s z=${p.car.z.toFixed(1)} y=${p.car.y.toFixed(2)}`);
    minY = Math.min(minY, p.car.y);
  }
  console.log('\n==', label, '==');
  console.log(trace.slice(0, 10).join('\n'));
  console.log('… minY', minY.toFixed(2), '| final y', p.car.y.toFixed(2), 'z', p.car.z.toFixed(1));
}

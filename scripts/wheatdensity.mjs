// Objective density check: sweep horizontal rays through the crop at stalk
// height and count how many meet a wheat blade before 20 m. A field of isolated
// tufts lets most rays through; a dense one stops nearly all of them.
import { installDom, makeScene, ensureAround, collectMeshes } from './softlib.mjs';
installDom();
const THREE = await import('three');
const { scene, world } = await makeScene();
const { roadX } = await import('../src/world/road.js');

const z = 2600, x = roadX(z) + 24.5; // clear of the road corridor, pure crop
ensureAround(world, x, z, 1);

// Every wheat mesh that is loaded, not just the biggest one: the walker's ray
// path can cross a tile boundary, and the neighbouring tile has its own mesh.
const wheat = collectMeshes(scene, { skipInstanced: false }).filter((mesh) => mesh.isInstancedMesh);
const clumpVerts = wheat.reduce((most, mesh) => Math.max(most, mesh.count * mesh.geometry.attributes.position.count), 0);
const biggest = wheat.reduce((a, b) => (b.count > (a?.count ?? -1) ? b : a), null);
const gy = world.groundHeight(x, z);
const raycaster = new THREE.Raycaster();
raycaster.far = 20;

let hits = 0;
let rays = 0;
let bladesCrossed = 0;
const pathLength = 20;
for (const height of [0.25, 0.5, 0.8]) {
  for (let dx = -6; dx <= 6; dx += 0.5) {
    rays += 1;
    raycaster.set(new THREE.Vector3(x + dx, gy + height, z - 8), new THREE.Vector3(0, 0, 1));
    const got = raycaster.intersectObjects(wheat, false);
    if (got.length) hits += 1;
    bladesCrossed += got.length;
  }
}
console.log(JSON.stringify({
  rays,
  blockedRatio: +(hits / rays).toFixed(3),
  // Blades met per metre of a ray driven through the crop at stalk height: the
  // honest measure of how many stalks stand between two points.
  bladesPerMetre: +(bladesCrossed / (rays * pathLength)).toFixed(2),
  instancesPerTile: biggest.count,
  totalInstances: wheat.reduce((sum, mesh) => sum + mesh.count, 0),
  vertsPerClump: biggest.geometry.attributes.position.count,
  trisPerClump: (biggest.geometry.index ? biggest.geometry.index.count : biggest.geometry.attributes.position.count) / 3,
}, null, 2));

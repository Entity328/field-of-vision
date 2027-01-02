// Counts what the wheat field actually costs: instances, vertices, triangles
// per tile, plus the tile's build time. Run before/after a change to prove a
// density change did not buy its density with geometry.
import { installDom, makeScene } from './softlib.mjs';
installDom();
const { scene, world } = await makeScene();
const { roadX } = await import('../src/world/road.js');

// A fixed, fully-wheat tile, so runs are comparable: z = 2560..2624 is deep in
// the wheat country of the default seed.
const z = 2600;
world.buildRoadChunk(Math.floor(z / 64));
const tiles = [];
for (let i = 0; i < 6; i += 1) {
  const t0 = performance.now();
  const tile = world.buildTile(0, Math.floor(z / 64) + i);
  const ms = performance.now() - t0;
  // The wheat mesh is simply the instanced mesh with the most instances in a
  // wheat tile (there are thousands of clumps and a few dozen of anything else).
  let wheat = null;
  tile.group.traverse((o) => {
    if (!o.isInstancedMesh) return;
    const verts = o.geometry.attributes.position.count;
    const tris = (o.geometry.index ? o.geometry.index.count : verts) / 3;
    if (!wheat || o.count > wheat.count) {
      wheat = { count: o.count, verts, tris, instanceVerts: o.count * verts, instanceTris: o.count * tris };
    }
  });
  tiles.push({ ms: +ms.toFixed(1), wheat });
}
const mean = (fn) => +(tiles.reduce((s, t) => s + fn(t), 0) / tiles.length).toFixed(1);
console.log(JSON.stringify({
  tiles: tiles.length,
  buildMs: mean((t) => t.ms),
  instances: mean((t) => t.wheat.count),
  vertsPerClump: tiles[0].wheat.verts,
  trisPerClump: tiles[0].wheat.tris,
  vertsPerTile: mean((t) => t.wheat.instanceVerts),
  trisPerTile: mean((t) => t.wheat.instanceTris),
  // Two vertices per stalk row and two rows per stalk (levels = 2).
  stalksPerTile: mean((t) => t.wheat.count * (t.wheat.verts / 4)),
}, null, 2));

import { BoxGeometry, CylinderGeometry, Group, Mesh } from 'three';
import { mulberry32, hashInt } from '../core/random.js';
import { FUEL_RANGE } from '../core/constants.js';
import { cloneEpipenModel } from './epipenModel.js';

/**
 * Abandoned cars and filling stations.
 *
 * Both live in the road-chunk stream, because they belong to the road rather
 * than to the land: a car parked on the verge has to stay put while the walker
 * walks away and comes back. Their placement rate is set in constants.js
 * (`VEHICLE_SPACING`, `STATION_SPACING`), and how far a tank carries a car in
 * `FUEL_RANGE`.
 */

const CAR_LENGTH = 4.35;
const CAR_WIDTH = 1.86;
const WHEEL_RADIUS = 0.36;

/**
 * The car's collision footprint, shared by the parked obstacle and by the
 * driver's own collision. A circle at the middle left the bonnet and the boot
 * poking through walls; an oriented box covers the whole body.
 */
export const CAR_BOX = {
  halfWidth: CAR_WIDTH / 2,
  halfLength: CAR_LENGTH / 2,
  height: 1.85,
};

function addBox(parent, material, size, position, rotation = null) {
  const mesh = new Mesh(new BoxGeometry(size[0], size[1], size[2]), material);
  mesh.position.set(position[0], position[1], position[2]);
  if (rotation) mesh.rotation.set(rotation[0] ?? 0, rotation[1] ?? 0, rotation[2] ?? 0);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/** A point given in a plan's own frame, in world space. */
function toWorld(plan, lx, lz) {
  const cos = Math.cos(plan.yaw);
  const sin = Math.sin(plan.yaw);
  return {
    x: plan.x + lx * cos + lz * sin,
    z: plan.z - lx * sin + lz * cos,
  };
}

/**
 * A car, centred on its own origin with the bonnet pointing at -Z (the same
 * "forward" a walker starts with), so driving only has to set the group's
 * position and rotation.y.
 */
export function buildVehicle(plan, materials) {
  const group = new Group();
  group.name = 'car';
  group.position.set(plan.x, plan.y, plan.z);
  group.rotation.y = plan.yaw;

  const paint = materials.carPaints[plan.color % materials.carPaints.length];
  const halfLength = CAR_LENGTH / 2;

  // Body, cabin, and a slight rake so it does not read as a brick.
  addBox(group, paint, [CAR_WIDTH, 0.52, CAR_LENGTH], [0, 0.62, 0]);
  addBox(group, paint, [CAR_WIDTH - 0.16, 0.34, CAR_LENGTH - 1.5], [0, 0.98, 0.1]);
  addBox(group, paint, [CAR_WIDTH - 0.26, 0.56, 2.05], [0, 1.28, 0.16]);
  // Glass: windscreen, rear window, both sides.
  addBox(group, materials.glass, [CAR_WIDTH - 0.34, 0.42, 0.06], [0, 1.3, -0.88]);
  addBox(group, materials.glass, [CAR_WIDTH - 0.34, 0.38, 0.06], [0, 1.28, 1.19]);
  for (const side of [-1, 1]) {
    addBox(group, materials.glass, [0.05, 0.34, 1.7], [side * (CAR_WIDTH / 2 - 0.24), 1.3, 0.16]);
  }
  // Bumpers, grille and headlights.
  addBox(group, materials.chrome, [CAR_WIDTH, 0.16, 0.14], [0, 0.62, -halfLength + 0.02]);
  addBox(group, materials.chrome, [CAR_WIDTH, 0.16, 0.14], [0, 0.62, halfLength - 0.02]);
  addBox(group, materials.metalDark, [CAR_WIDTH - 0.5, 0.2, 0.08], [0, 0.92, -halfLength + 0.06]);
  for (const side of [-1, 1]) {
    addBox(group, materials.stationGlow, [0.34, 0.16, 0.06], [side * 0.56, 0.94, -halfLength + 0.05]);
  }

  // Wheels. An abandoned car has lost one and lists toward that corner.
  const wheels = [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ];
  const missing = plan.abandoned ? plan.color % 4 : -1;
  wheels.forEach(([sx, sz], index) => {
    if (index === missing) return;
    const wheel = new Mesh(new CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.24, 12), materials.tyre);
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(sx * (CAR_WIDTH / 2 - 0.06), WHEEL_RADIUS, sz * (halfLength - 0.92));
    wheel.castShadow = true;
    group.add(wheel);
  });

  if (plan.abandoned) {
    // Rust along the sills and a door left open: the county has been keeping
    // these cars for a while.
    addBox(group, materials.rust, [CAR_WIDTH + 0.02, 0.12, 1.5], [0, 0.42, 0.5]);
    addBox(group, paint, [0.06, 0.78, 1.0], [CAR_WIDTH / 2 - 0.02, 1.0, 1.6], [0, 0.42, 0]);
    group.rotation.z = plan.color % 2 === 0 ? 0.018 : -0.018;
  }
  return group;
}

/**
 * A filling station: a canopy over two pumps, a shop, and a price board — enough
 * to be unmistakable from the road at any distance. The forecourt faces the
 * carriageway, which is the plan's +Z side.
 */
export function buildStation(plan, materials, addCollider, addFloor) {
  const group = new Group();
  group.name = 'station';
  group.position.set(plan.x, plan.y, plan.z);
  group.rotation.y = plan.yaw;

  const apronW = 15.5;
  const apronD = 12.5;
  // The slab is a raft, not a decal: it goes 1.6 m down into the ground, so
  // wherever the terrain falls away under an edge the concrete is still there
  // instead of a floating plate. Its top is the walkable surface (see the floor
  // collider below).
  const apronTop = 0.12;
  addBox(group, materials.concrete, [apronW, 1.6, apronD], [0, apronTop - 0.8, 0]);
  addBox(group, materials.concreteDark, [apronW + 0.6, 1.6, apronD + 0.6], [0, apronTop - 0.86, 0]);

  // Canopy: four legs, a slab and a painted fascia.
  const canopyY = 4.5;
  for (const [lx, lz] of [
    [-4.2, -3.4],
    [4.2, -3.4],
    [-4.2, 3.4],
    [4.2, 3.4],
  ]) {
    addBox(group, materials.metal, [0.34, canopyY, 0.34], [lx, canopyY / 2, lz]);
    const at = toWorld(plan, lx, lz);
    addCollider({ x: at.x, z: at.z, radius: 0.42, maxY: plan.y + canopyY });
  }
  addBox(group, materials.chrome, [11, 0.3, 8.4], [0, canopyY + 0.15, 0]);
  addBox(group, materials.canopy, [10.6, 0.22, 8.0], [0, canopyY + 0.42, 0]);
  addBox(group, materials.canopyTrim, [11.2, 0.5, 8.6], [0, canopyY - 0.28, 0]);
  for (const [lx, lz] of [
    [-3, -2.4],
    [3, -2.4],
  ]) {
    addBox(group, materials.stationGlow, [1.5, 0.08, 1.1], [lx, canopyY - 0.02, lz]);
  }

  // Two pumps, each its own obstacle.
  for (const [px, pz] of [
    [-2.4, 0],
    [2.4, 0],
  ]) {
    addBox(group, materials.pumpBody, [0.9, 1.5, 0.62], [px, 0.83, pz]);
    addBox(group, materials.pumpScreen, [0.62, 0.42, 0.06], [px, 1.28, pz - 0.33]);
    addBox(group, materials.metalDark, [0.86, 0.16, 0.66], [px, 1.66, pz]);
    addBox(group, materials.metalDark, [0.12, 0.9, 0.12], [px + 0.7, 0.85, pz + 0.36]);
    const at = toWorld(plan, px, pz);
    addCollider({ x: at.x, z: at.z, radius: 0.72, minY: plan.y });
  }

  // Shop, set back from the pumps: the canopy takes the road side, the shop
  // sits behind it, and only the price board stands out by the asphalt.
  // The shop is hollow so it can be walked into: four walls cut around a
  // doorway, a ceiling, and an interior floor the walker can stand on.
  const shopW = 6.4;   // width, along the shop's local X
  const shopD = 4.2;   // depth, along local Z (front at +Z)
  const shopH = 3.0;   // wall height
  const shopCx = 0;    // local centre x
  const shopCz = -6.0; // local centre z
  const frontZ = shopCz + shopD / 2;  // the face toward the pumps
  const backZ = shopCz - shopD / 2;
  const doorW = 1.4;
  const doorH = 2.15;
  const t = 0.12;      // wall thickness

  // Front wall (facing the pumps): two piers either side of a central doorway,
  // with a lintel over the top. No full panel is drawn, so the door is a real
  // opening you can walk through.
  const pierW = (shopW - doorW) / 2;         // each pier spans from the corner to the door edge
  const pierX = (shopW + doorW) / 4;         // pier centre, ±1.95 m
  // Box size is [X width, Y height, Z depth]: a wall is tall in Y and thin in Z.
  addBox(group, materials.whitePaint, [pierW, shopH, t], [shopCx - pierX, shopH / 2, frontZ]);
  addBox(group, materials.whitePaint, [pierW, shopH, t], [shopCx + pierX, shopH / 2, frontZ]);
  addBox(group, materials.whitePaint, [doorW, shopH - doorH, t], [shopCx, doorH + (shopH - doorH) / 2, frontZ]);
  // Back wall (runs along local X, tall and thin).
  addBox(group, materials.whitePaint, [shopW, shopH, t], [shopCx, shopH / 2, backZ]);
  // Side walls (run along local Z).
  addBox(group, materials.whitePaint, [t, shopH, shopD], [shopCx - shopW / 2, shopH / 2, shopCz]);
  addBox(group, materials.whitePaint, [t, shopH, shopD], [shopCx + shopW / 2, shopH / 2, shopCz]);
  // Ceiling (flat and horizontal).
  addBox(group, materials.whitePaint, [shopW, t, shopD], [shopCx, shopH, shopCz]);
  // Interior floor: a walkable surface just above the concrete apron.
  const shopFloorY = plan.y + apronTop + 0.02;
  addBox(group, materials.concrete, [shopW - t * 2, 0.1, shopD - t * 2], [shopCx, shopFloorY - plan.y + 0.05, shopCz]);
  addFloor?.({
    x: toWorld(plan, shopCx, shopCz).x,
    z: toWorld(plan, shopCx, shopCz).z,
    hx: shopW / 2 - t,
    hz: shopD / 2 - t,
    rotation: plan.yaw,
    y: shopFloorY,
  });
  // Wall colliders: solid boxes that stop the walker at the walls, leaving the
  // doorway open. A box collider cannot be a hollow frame, so it is one box per
  // panel, matching the geometry above.
  const at = (lx, lz) => toWorld(plan, lx, lz);
  const wallCollider = (lx, lz, hx, hz) => addCollider({
    type: 'box',
    x: at(lx, lz).x,
    z: at(lx, lz).z,
    hx,
    hz,
    rotation: plan.yaw,
    minY: plan.y,
    maxY: plan.y + shopH,
  });
  // Front wall: two piers either side of the door.
  wallCollider(shopCx - (shopW + doorW) / 4, frontZ, pierW / 2, t);
  wallCollider(shopCx + (shopW + doorW) / 4, frontZ, pierW / 2, t);
  // Back and side walls are full panels.
  wallCollider(shopCx, backZ, shopW / 2, t);
  wallCollider(shopCx - shopW / 2, shopCz, t, shopD / 2);
  wallCollider(shopCx + shopW / 2, shopCz, t, shopD / 2);
  // The strip between each rear canopy pillar and the shop's side wall is left
  // walkable on purpose: no filler collider, no panel. The pillar's own circle
  // collider stops a walker from standing *inside* the gap without sealing it.
  // Glass window in the front face. The doorway stays a bare frame — no door
  // leaf — so the shop reads as open for business.
  addBox(group, materials.glass, [2.4, 1.0, 0.05], [shopCx, 1.7, frontZ + t + 0.02]);

  // A flat red roof, overhanging the walls a little: the one bright note on the
  // shop's plain white box.
  addBox(group, materials.canopyTrim, [shopW + 0.6, 0.16, shopD + 0.6], [shopCx, shopH + t / 2 + 0.08, shopCz]);

  // The forecourt is a floor: the walker and the car stand on the concrete,
  // not on the ground underneath it.
  const apronY = plan.y + apronTop;
  addFloor?.({
    x: plan.x,
    z: plan.z,
    hx: apronW / 2,
    hz: apronD / 2,
    rotation: plan.yaw,
    y: apronY,
  });

  // Roofs are surfaces too. Without these the walker fell straight through the
  // canopy and the shop roof — "the gas station has no roof collision".
  const canopyTop = plan.y + canopyY + 0.42 + 0.11; // top of the canopy panel
  addFloor?.({
    x: plan.x,
    z: plan.z,
    hx: 10.6 / 2,
    hz: 8.0 / 2,
    rotation: plan.yaw,
    y: canopyTop,
  });
  const shopRoof = toWorld(plan, shopCx, shopCz);
  addFloor?.({
    x: shopRoof.x,
    z: shopRoof.z,
    hx: (shopW + 0.6) / 2,
    hz: (shopD + 0.6) / 2,
    rotation: plan.yaw,
    y: plan.y + shopH + t / 2 + 0.08 + 0.16,
  });

  // Price board on a pole.
  addBox(group, materials.metal, [0.18, 4.4, 0.18], [5.4, 2.2, 5.2]);
  addBox(group, materials.stationGlow, [2.2, 1.5, 0.2], [5.4, 4.3, 5.2]);
  addBox(group, materials.canopyTrim, [2.4, 0.18, 0.26], [5.4, 5.12, 5.2]);
  const board = toWorld(plan, 5.4, 5.2);
  addCollider({ x: board.x, z: board.z, radius: 0.34, maxY: plan.y + 4.4 });

  // Oil canisters inside the shop: 1-3 of them, seeded by the plan so they are
  // the same canisters every visit. They stand on the interior floor, clear of
  // the doorway, and are pick-up targets for the walker.
  //
  // They live in their own root, *outside* the station group: the road-chunk
  // builder runs `mergeStaticMeshes` over the station to cut draw calls, and a
  // merged canister is welded into the station's own mesh — the pick-up data
  // kept working while the model quietly vanished. A separate, unmerged root
  // keeps each canister a real, visible object.
  const canisters = [];
  const epipens = [];
  const canisterRoot = new Group();
  canisterRoot.name = 'station-canisters';
  const canRng = mulberry32(hashInt(plan.z, 0x5a7c));
  const canCount = 1 + (canRng() * 3) % 3;
  for (let i = 0; i < canCount; i += 1) {
    const lx = (canRng() - 0.5) * (shopW - 2.2);
    const lz = shopCz + (canRng() - 0.5) * (shopD - 1.6);
    const spot = toWorld(plan, lx, lz);
    // ~half the canisters start empty, half start with some fuel.
    const fuel = canRng() < 0.5 ? 0 : FUEL_RANGE * (0.2 + canRng() * 0.5);
    const canister = buildOilCanister(materials);
    canister.position.set(spot.x, shopFloorY, spot.z);
    canister.rotation.y = plan.yaw + canRng() * Math.PI;
    canisterRoot.add(canister);
    canisters.push({
      key: `oilcan:${plan.z}:${i}`,
      x: spot.x,
      z: spot.z,
      y: shopFloorY,
      fuel,
      massKg: fuel > 0 ? 5 : 1,
      group: canister,
      worldKey: `oilcan:${Math.floor(plan.z)}:${i}`,
    });
  }

  // An adrenaline syringe lies in the shop 75% of the time (same seeded roll:
  // a given shop either always has one or never does). 0.05 kg, one use.
  const penRng = mulberry32(hashInt(plan.z, 0x1a4e));
  if (penRng() < 0.75) {
    const lx = (penRng() - 0.5) * (shopW - 2.6);
    const lz = shopCz + (penRng() - 0.5) * (shopD - 2.0);
    const spot = toWorld(plan, lx, lz);
    const pen = buildEpipen(materials);
    pen.position.set(spot.x, shopFloorY + 0.06, spot.z);
    pen.rotation.y = plan.yaw + penRng() * Math.PI;
    canisterRoot.add(pen);
    epipens.push({
      key: `epipen:${plan.z}`,
      x: spot.x,
      z: spot.z,
      y: shopFloorY + 0.06,
      massKg: 0.05,
      group: pen,
      worldKey: `epipen:${Math.floor(plan.z)}`,
    });
  }

  return { group, canisterRoot, canisters, epipens };
}

/** A one-use adrenaline syringe: slim body, plunger and a short needle. */
export function buildEpipen(materials) {
  const g = new Group();
  // The detailed GLB pen (per-vertex colours) when it has loaded; the box
  // version below stays as the fallback and for the first seconds of a page.
  buildEpipen._async = cloneEpipenModel().then((model) => {
    if (!model) return null;
    // A fresh copy per build: the caller may rotate/remove any clone freely.
    const copy = model.clone(true);
    copy.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
    // Lie flat on the floor: the authored needle points along −x, and the
    // scaled pen is ~15 cm long, ~2 cm thick.
    copy.rotation.z = Math.PI / 2;
    g.add(copy);
    g.userData.glb = copy;
    for (const c of [...g.children]) if (c.userData?.boxFallback) g.remove(c);
    return copy;
  }).catch(() => null);
  const body = new Mesh(new CylinderGeometry(0.045, 0.045, 0.34, 8), materials.whitePaint ?? materials.chrome);
  body.userData = { boxFallback: true };
  body.position.y = 0.05;
  body.castShadow = true;
  g.add(body);
  const plunger = new Mesh(new CylinderGeometry(0.02, 0.02, 0.14, 6), materials.metalDark);
  plunger.position.y = 0.28;
  plunger.userData = { boxFallback: true };
  g.add(plunger);
  const needle = new Mesh(new CylinderGeometry(0.008, 0.008, 0.1, 6), materials.metalDark);
  needle.position.y = -0.16;
  needle.userData = { boxFallback: true };
  g.add(needle);
  return g;
}

/** The two pump nozzles a driver can refuel from. */
export function pumpPoints(plan) {
  return [toWorld(plan, -2.4, 0), toWorld(plan, 2.4, 0)];
}

/**
 * A small plastic oil canister the walker can carry. Exported because dropped
 * items rebuild the same model on the roadside.
 */
export function buildOilCanister(materials) {
  const g = new Group();
  addBox(g, materials.canopyTrim, [0.34, 0.5, 0.5], [0, 0.25, 0]);
  addBox(g, materials.stationGlow, [0.2, 0.12, 0.12], [0, 0.5, 0]);
  const handle = new Mesh(new CylinderGeometry(0.04, 0.04, 0.24, 6), materials.metalDark);
  handle.rotation.x = Math.PI / 2;
  handle.position.set(0, 0.56, -0.1);
  g.add(handle);
  return g;
}

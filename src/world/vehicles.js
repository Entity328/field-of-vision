import { BoxGeometry, CylinderGeometry, Group, Mesh } from 'three';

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
  addBox(group, materials.whitePaint, [6.4, 3.0, 4.2], [0, 1.5, -6.0]);
  addBox(group, materials.canopyTrim, [6.6, 0.34, 4.4], [0, 3.05, -6.0]);
  addBox(group, materials.glass, [3.4, 1.3, 0.06], [0, 1.85, -8.08]);
  addBox(group, materials.darkWood, [1.0, 2.1, 0.08], [-2.3, 1.05, -8.08]);
  const shop = toWorld(plan, 0, -6.0);
  addCollider({
    type: 'box',
    x: shop.x,
    z: shop.z,
    hx: 3.3,
    hz: 2.2,
    rotation: plan.yaw,
    minY: plan.y,
    maxY: plan.y + 3.2,
  });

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

  // Price board on a pole.
  addBox(group, materials.metal, [0.18, 4.4, 0.18], [5.4, 2.2, 5.2]);
  addBox(group, materials.stationGlow, [2.2, 1.5, 0.2], [5.4, 4.3, 5.2]);
  addBox(group, materials.canopyTrim, [2.4, 0.18, 0.26], [5.4, 5.12, 5.2]);
  const board = toWorld(plan, 5.4, 5.2);
  addCollider({ x: board.x, z: board.z, radius: 0.34, maxY: plan.y + 4.4 });

  return group;
}

/** The two pump nozzles a driver can refuel from. */
export function pumpPoints(plan) {
  return [toWorld(plan, -2.4, 0), toWorld(plan, 2.4, 0)];
}

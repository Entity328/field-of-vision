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

function addBox(parent, material, size, position, rotation = null, castShadow = true) {
  const mesh = new Mesh(new BoxGeometry(size[0], size[1], size[2]), material);
  mesh.position.set(position[0], position[1], position[2]);
  if (rotation) mesh.rotation.set(rotation[0] ?? 0, rotation[1] ?? 0, rotation[2] ?? 0);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/**
 * One wall of the box, built as boxes around its openings. A doorway or a
 * window has to be a real hole: a solid slab behind a glass pane would simply
 * show the slab, and there would be no way to walk in.
 *
 * `axis` is 'x' when the wall runs along local X and 'z' when it runs along Z;
 * `at` is the wall's coordinate on the other axis. `u` runs along the wall and
 * `v` is height, both in the station's own frame.
 */
function addWallPanel(parent, material, { axis, at, thickness, u0, u1, v0, v1, holes = [] }) {
  const us = [u0, u1];
  const vs = [v0, v1];
  for (const hole of holes) {
    us.push(Math.max(u0, hole.u0), Math.min(u1, hole.u1));
    vs.push(Math.max(v0, hole.v0), Math.min(v1, hole.v1));
  }
  const uList = [...new Set(us)].sort((a, b) => a - b);
  const vList = [...new Set(vs)].sort((a, b) => a - b);
  const open = (u, v) =>
    holes.some((hole) => u > hole.u0 && u < hole.u1 && v > hole.v0 && v < hole.v1);
  for (let i = 0; i < uList.length - 1; i += 1) {
    for (let j = 0; j < vList.length - 1; j += 1) {
      const ua = uList[i];
      const ub = uList[i + 1];
      const va = vList[j];
      const vb = vList[j + 1];
      const du = ub - ua;
      const dv = vb - va;
      if (du < 1e-4 || dv < 1e-4) continue;
      if (open((ua + ub) / 2, (va + vb) / 2)) continue;
      if (axis === 'x') {
        addBox(parent, material, [du, dv, thickness], [(ua + ub) / 2, (va + vb) / 2, at]);
      } else {
        addBox(parent, material, [thickness, dv, du], [at, (va + vb) / 2, (ua + ub) / 2]);
      }
    }
  }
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
    // Rust along the sills and a list toward the missing wheel: the county has
    // been keeping these cars for a while. Every door stays shut — a car with a
    // door hanging open still looks like it is yours to drive, but the open
    // panel reads as a broken model from most angles.
    addBox(group, materials.rust, [CAR_WIDTH + 0.02, 0.12, 1.5], [0, 0.42, 0.5]);
    group.rotation.z = plan.color % 2 === 0 ? 0.018 : -0.018;
  }
  return group;
}

/**
 * The shop, in the station's own frame. The forecourt (local +Z) faces the
 * road, so the doorway is on that side, behind the pumps; the room is 6.4 x
 * 4.2 m and its floor sits 5 cm above the apron (0.17 m above the station's
 * ground). This one table feeds the builder, the floor collider, the room
 * weather can recognise (shopRoom) and the place /tp-store puts you down.
 */
const SHOP = {
  x: 0,
  z: -6.0,
  width: 6.4,
  depth: 4.2,
  wall: 0.26,
  floor: 0.17,
  ceiling: 2.84,
  top: 3.0,
  doorWidth: 1.8,
  doorHeight: 2.35,
  glassWidth: 1.0,
  glassHeight: 1.1,
  glassSill: 1.37,
  glassAt: 2.2,
};

/** The apron's top, above the station's own ground. */
export const STATION_APRON = 0.12;

/**
 * A filling station: a canopy over two pumps, a shop, and a price board — enough
 * to be unmistakable from the road at any distance. The forecourt faces the
 * carriageway, which is the plan's +Z side. The shop is a room, not a box: the
 * doorway faces the pumps and the inside is deliberately empty.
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
  const apronTop = STATION_APRON;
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
  // The room's doorway is cut into the wall that faces the pumps, so the store
  // is entered from the forecourt rather than from the field behind it.
  const halfW = SHOP.width / 2;
  const halfD = SHOP.depth / 2;
  const wallT = SHOP.wall;
  const shopFront = SHOP.z + halfD;
  const shopBack = SHOP.z - halfD;
  const shopHeight = SHOP.top - apronTop;
  const shopMid = (apronTop + SHOP.top) / 2;

  // Sides and back are solid slabs.
  for (const side of [-1, 1]) {
    addBox(group, materials.whitePaint, [wallT, shopHeight, SHOP.depth], [side * (halfW - wallT / 2), shopMid, SHOP.z]);
  }
  addBox(group, materials.whitePaint, [SHOP.width, shopHeight, wallT], [0, shopMid, shopBack + wallT / 2]);

  // Front: a doorway in the middle, one window on each side of it.
  addWallPanel(group, materials.whitePaint, {
    axis: 'x',
    at: shopFront - wallT / 2,
    thickness: wallT,
    u0: -halfW,
    u1: halfW,
    v0: apronTop,
    v1: SHOP.top,
    holes: [
      { u0: -SHOP.doorWidth / 2, u1: SHOP.doorWidth / 2, v0: apronTop, v1: apronTop + SHOP.doorHeight },
      ...[-SHOP.glassAt, SHOP.glassAt].map((u) => ({
        u0: u - SHOP.glassWidth / 2,
        u1: u + SHOP.glassWidth / 2,
        v0: SHOP.glassSill,
        v1: SHOP.glassSill + SHOP.glassHeight,
      })),
    ],
  });

  // Fascia, door frame and the lit shop sign over the entrance.
  addBox(group, materials.canopyTrim, [SHOP.width + 0.2, 0.34, SHOP.depth + 0.2], [0, 3.05, SHOP.z]);
  for (const side of [-1, 1]) {
    addBox(
      group,
      materials.trim,
      [0.12, SHOP.doorHeight, 0.1],
      [side * (SHOP.doorWidth / 2 + 0.06), apronTop + SHOP.doorHeight / 2, shopFront + 0.02],
      null,
      false,
    );
  }
  addBox(
    group,
    materials.trim,
    [SHOP.doorWidth + 0.24, 0.14, 0.1],
    [0, apronTop + SHOP.doorHeight + 0.07, shopFront + 0.02],
    null,
    false,
  );
  addBox(
    group,
    materials.stationGlow,
    [2.0, 0.3, 0.06],
    [0, apronTop + SHOP.doorHeight + 0.36, shopFront + 0.03],
    null,
    false,
  );

  // One pane per opening, set in the middle of the wall thickness: from
  // outside the reveal frames it, from inside the same pane is the window.
  for (const u of [-SHOP.glassAt, SHOP.glassAt]) {
    addBox(
      group,
      materials.glass,
      [SHOP.glassWidth, SHOP.glassHeight, 0.04],
      [u, SHOP.glassSill + SHOP.glassHeight / 2, shopFront - wallT / 2],
      null,
      false,
    );
  }

  // The room: a floor and a ceiling, and nothing else. No counter, no shelf,
  // no light fitting — an empty store is the brief.
  addBox(
    group,
    materials.interiorFloor,
    [SHOP.width - 2 * wallT - 0.02, 0.1, SHOP.depth - 2 * wallT - 0.02],
    [SHOP.x, SHOP.floor - 0.05, SHOP.z],
    null,
    false,
  );
  addBox(
    group,
    materials.interiorCeiling,
    [SHOP.width - 2 * wallT, 0.12, SHOP.depth - 2 * wallT],
    [SHOP.x, SHOP.ceiling, SHOP.z],
    null,
    false,
  );

  // Walls are solid boxes: the doorway is the only way in.
  const frontSeg = halfW - SHOP.doorWidth / 2;
  const shopWalls = [
    { lx: -(SHOP.doorWidth / 2 + frontSeg / 2), lz: shopFront - wallT / 2, hx: frontSeg / 2, hz: wallT / 2 },
    { lx: SHOP.doorWidth / 2 + frontSeg / 2, lz: shopFront - wallT / 2, hx: frontSeg / 2, hz: wallT / 2 },
    { lx: 0, lz: shopBack + wallT / 2, hx: halfW, hz: wallT / 2 },
    { lx: -(halfW - wallT / 2), lz: SHOP.z, hx: wallT / 2, hz: halfD - wallT },
    { lx: halfW - wallT / 2, lz: SHOP.z, hx: wallT / 2, hz: halfD - wallT },
  ];
  for (const wall of shopWalls) {
    const at = toWorld(plan, wall.lx, wall.lz);
    addCollider({
      type: 'box',
      x: at.x,
      z: at.z,
      hx: wall.hx,
      hz: wall.hz,
      rotation: plan.yaw,
    });
  }

  // The shop floor is a walkable surface, a step above the forecourt. Without
  // it a walker inside would be dropped onto the apron (or the ground beyond).
  const shopCentre = toWorld(plan, SHOP.x, SHOP.z);
  addFloor?.({
    x: shopCentre.x,
    z: shopCentre.z,
    hx: halfW - wallT,
    hz: halfD - wallT,
    rotation: plan.yaw,
    y: plan.y + SHOP.floor,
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

/** Where the station's fuel barrels stand, in the station's own frame. */
const BARREL_SPOTS = [
  [3.75, -4.3],
  [3.75, -5.1],
  [3.75, -5.9],
];

/** The drums are 0.9 m tall; the collider is a little taller than the steel. */
export const FUEL_BARREL_HEIGHT = 0.9;

/**
 * The first `count` barrel spots of a station: a row along the shop's right-
 * hand side wall, clear of the pumps, the canopy legs and the doorway.
 */
export function barrelPoints(plan, count) {
  const points = [];
  for (let i = 0; i < Math.min(count, BARREL_SPOTS.length); i += 1) {
    const [lx, lz] = BARREL_SPOTS[i];
    points.push(toWorld(plan, lx, lz));
  }
  return points;
}

/**
 * A red steel fuel drum. Empty it is carried in hand, at a pump it is filled,
 * and full it pours a tank's worth into a car anywhere. It is built as its own
 * group (never merged into the station) so one drum can be picked up without
 * touching the rest of the forecourt.
 */
export function buildFuelBarrel(materials) {
  const group = new Group();
  group.name = 'fuel-barrel';
  const radius = 0.29;
  const height = FUEL_BARREL_HEIGHT;

  const body = new Mesh(new CylinderGeometry(radius, radius, height, 14), materials.pumpBody);
  body.position.y = height / 2;
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  // Two ribs, so the drum reads as a drum and not as a red cylinder.
  for (const y of [height * 0.28, height * 0.72]) {
    const rib = new Mesh(new CylinderGeometry(radius + 0.015, radius + 0.015, 0.05, 14), materials.metalDark);
    rib.position.y = y;
    rib.castShadow = true;
    rib.receiveShadow = true;
    group.add(rib);
  }

  // A cap off to one side, like a drum someone has opened.
  const cap = new Mesh(new CylinderGeometry(0.075, 0.075, 0.05, 10), materials.chrome);
  cap.position.set(-0.14, height + 0.02, 0.08);
  cap.castShadow = true;
  group.add(cap);

  return group;
}

/**
 * Where /tp-store puts you down: on foot, squarely in front of the shop door;
 * in a car, on the quiet left side of the forecourt, clear of the pumps, the
 * canopy legs and the price board. Both face the road, which is the station's
 * local +Z.
 */
export function stationArrivals(plan) {
  const y = plan.y + STATION_APRON;
  const yaw = plan.yaw + Math.PI;
  const walk = toWorld(plan, 0, SHOP.z + SHOP.depth / 2 + 1.6);
  const car = toWorld(plan, -6.2, 2.1);
  return {
    walk: { x: walk.x, z: walk.z, y, yaw },
    car: { x: car.x, z: car.z, y, yaw },
  };
}

/**
 * The room inside the shop, in the same shape world.roomAround() hands to the
 * weather code: centred on the room, rotated with the station, with the floor
 * and ceiling measured from the station's own ground.
 */
export function shopRoom(plan) {
  const centre = toWorld(plan, SHOP.x, SHOP.z);
  return {
    x: centre.x,
    z: centre.z,
    rotation: plan.yaw,
    halfW: SHOP.width / 2 - SHOP.wall,
    halfD: SHOP.depth / 2 - SHOP.wall,
    floor: plan.y + SHOP.floor,
    ceiling: plan.y + SHOP.ceiling,
  };
}

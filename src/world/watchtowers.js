// A fire-lookout tower: four tall wooden legs, a ladder, and a small roofed
// cabin on a platform high above the field. Climbing it puts the walker above
// the county, which is what the view-distance rule is about — the higher the
// eye sits, the farther the fog lets you see (see Environment.update).
//
// The top platform is a walkable floor with a collider, so the walker can stand
// up there and watch the county from the tower. It is its own group (never
// merged) and a random, biome-agnostic roadside landmark, like a farmhouse but
// rarer.
import { BoxGeometry, CylinderGeometry, Group, Mesh } from 'three';

const LEGS = [
  [-1.6, -1.6],
  [1.6, -1.6],
  [-1.6, 1.6],
  [1.6, 1.6],
];

/** How tall the tower is: the platform sits at this height. */
export const TOWER_PLATFORM_Y = 13.5;

/**
 * Where the climbable ladder sits, in tower-local coords: centred on the front
 * face, so the walker has a clear spot to grab hold of and ride to the top.
 */
export const LADDER_LOCAL = { x: 0, z: 1.55 };

/** How fast the walker rides a ladder up, in metres per second. */
export const LADDER_CLIMB_SPEED = 4.4;

/** Builds the tower meshes; the caller places the group and registers colliders. */
export function buildWatchtower(plan, materials) {
  const group = new Group();
  group.name = 'watchtower';
  group.position.set(plan.x, plan.y, plan.z);
  group.rotation.y = plan.yaw;

  const wood = materials.darkWood;
  const trim = materials.canopyTrim ?? materials.metalDark;
  const deck = materials.porchWood ?? materials.darkWood;

  // Four tall legs, angled out slightly at the base like a real fire tower.
  for (const [lx, lz] of LEGS) {
    const leg = new Mesh(new BoxGeometry(0.32, TOWER_PLATFORM_Y, 0.32), wood);
    leg.position.set(lx, TOWER_PLATFORM_Y / 2, lz);
    leg.rotation.z = lx * 0.03;
    leg.rotation.x = -lz * 0.03;
    leg.castShadow = true;
    group.add(leg);
  }

  // The platform the walker stands on.
  const platform = new Mesh(new BoxGeometry(4.6, 0.22, 4.6), deck);
  platform.position.y = TOWER_PLATFORM_Y;
  platform.castShadow = true;
  group.add(platform);

  // A railing around the deck.
  for (const [lx, lz] of [[-2.2, 0], [2.2, 0], [0, -2.2], [0, 2.2]]) {
    const rail = new Mesh(new BoxGeometry(lx === 0 ? 4.4 : 0.12, 1.0, lz === 0 ? 4.4 : 0.12), trim);
    rail.position.set(lx, TOWER_PLATFORM_Y + 0.5, lz);
    group.add(rail);
  }

  // A small cabin/roof over the platform.
  const cabin = new Mesh(new BoxGeometry(2.2, 1.3, 2.2), wood);
  cabin.position.set(0, TOWER_PLATFORM_Y + 1.6, 0);
  cabin.castShadow = true;
  group.add(cabin);
  const roof = new Mesh(new CylinderGeometry(2.0, 2.4, 0.7, 4), trim);
  roof.rotation.y = Math.PI / 4;
  roof.position.set(0, TOWER_PLATFORM_Y + 2.6, 0);
  roof.castShadow = true;
  group.add(roof);

  // A ladder up the front face, centred so there is a clear spot to climb. Two
  // rails on either side of the rungs, rising from the ground to the platform.
  const rungs = 11;
  for (let rung = 0; rung < rungs; rung += 1) {
    const y = 0.35 + (rung / (rungs - 1)) * (TOWER_PLATFORM_Y - 0.7);
    const bar = new Mesh(new BoxGeometry(0.72, 0.03, 0.05), trim);
    bar.position.set(LADDER_LOCAL.x, y, LADDER_LOCAL.z);
    group.add(bar);
  }
  for (const side of [-1, 1]) {
    const rail = new Mesh(new BoxGeometry(0.06, TOWER_PLATFORM_Y, 0.08), wood);
    rail.position.set(LADDER_LOCAL.x + side * 0.39, TOWER_PLATFORM_Y / 2, LADDER_LOCAL.z);
    rail.castShadow = true;
    group.add(rail);
  }

  return group;
}

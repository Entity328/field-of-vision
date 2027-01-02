import { BoxGeometry, CircleGeometry, ConeGeometry, CylinderGeometry, Group, IcosahedronGeometry, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry, Shape, ShapeGeometry, SphereGeometry, TorusGeometry } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../core/random.js';

const treeTrunkMaterial = new MeshStandardMaterial({ color: 0x5b4430, roughness: 1 });
const treeLeafMaterials = [
  new MeshStandardMaterial({ color: 0x536b37, roughness: 0.95, flatShading: true }),
  new MeshStandardMaterial({ color: 0x667a40, roughness: 0.95, flatShading: true }),
  new MeshStandardMaterial({ color: 0x485f32, roughness: 0.95, flatShading: true }),
];
const treeTrunkGeometry = new CylinderGeometry(0.22, 0.34, 3.2, 7);
const treeBlobGeometry = new IcosahedronGeometry(1, 1);
const shutterMaterials = [
  new MeshStandardMaterial({ color: 0x304b3e, roughness: 0.8 }),
  new MeshStandardMaterial({ color: 0x5b4937, roughness: 0.8 }),
  new MeshStandardMaterial({ color: 0x394554, roughness: 0.8 }),
];

// The house is hollow: walls with a doorway, a floor and a ceiling. These are
// the dimensions of that hollow, in the house's own local space.
const WALL_THICKNESS = 0.26;
const DOOR_WIDTH = 1.8;
const DOOR_HEIGHT = 2.35;
const FLOOR_HEIGHT = 0.5;
const PORCH_TOP = 0.64;

function addBox(parent, material, width, height, depth, x, y, z, castShadow = true) {
  const mesh = new Mesh(new BoxGeometry(width, height, depth), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addPlane(parent, material, width, height, x, y, z, rotationY = 0) {
  const mesh = new Mesh(new PlaneGeometry(width, height), material);
  mesh.position.set(x, y, z);
  mesh.rotation.y = rotationY;
  parent.add(mesh);
  return mesh;
}

// Window openings, relative to the wall they are cut into. Kept in one place so
// the hole in the siding and the pane that fills it can never drift apart.
const WINDOW_WIDTH = 1.05;
const WINDOW_HEIGHT = 1.35;

/**
 * One wall of the box, built as boxes around its openings.
 *
 * A wall that is one solid slab makes a transparent window pointless: the glass
 * would simply show the siding behind it. `holes` are cut out of the slab, so a
 * pane looks into the room instead of at the wall, and the cut faces become the
 * reveal.
 *
 * `axis` is 'x' when the wall runs along local X (front and back walls) and 'z'
 * for the gable-end walls; `at` is the wall's own coordinate on the other axis.
 * Everything is in the house's local frame: u runs along the wall, v is height.
 */
function addWall(parent, material, { axis, at, thickness, u0, u1, v0, v1, holes = [] }) {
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
        addBox(parent, material, du, dv, thickness, (ua + ub) / 2, (va + vb) / 2, at);
      } else {
        addBox(parent, material, thickness, dv, du, at, (va + vb) / 2, (ua + ub) / 2);
      }
    }
  }
}

function gableTriangle(width, rise) {
  const shape = new Shape();
  shape.moveTo(-width / 2, 0);
  shape.lineTo(width / 2, 0);
  shape.lineTo(0, rise);
  shape.closePath();
  return new ShapeGeometry(shape);
}

function addGable(parent, material, width, rise, y, z, flip = false) {
  const mesh = new Mesh(gableTriangle(width, rise), material);
  mesh.position.set(0, y, z);
  if (flip) mesh.rotation.y = Math.PI;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addRoof(parent, materials, width, depth, bodyTop, rise, roofMaterial) {
  const run = width / 2 + 0.62;
  const slope = Math.hypot(run, rise);
  const angle = Math.atan2(rise, run);
  const overhang = 0.62;
  const left = addBox(
    parent,
    roofMaterial,
    slope,
    0.2,
    depth + overhang * 2,
    -run / 2,
    bodyTop + rise / 2,
    0,
  );
  left.rotation.z = angle;
  const right = addBox(
    parent,
    roofMaterial,
    slope,
    0.2,
    depth + overhang * 2,
    run / 2,
    bodyTop + rise / 2,
    0,
  );
  right.rotation.z = -angle;
  addBox(
    parent,
    materials.roofs[0],
    0.22,
    0.17,
    depth + overhang * 2 + 0.08,
    0,
    bodyTop + rise + 0.02,
    0,
  );
}

function addWindow(parent, materials, x, y, z, rotationY = 0, width = 1.05, height = 1.35) {
  addPlane(parent, materials.window, width, height, x, y, z, rotationY);
}

function addShutters(parent, x, y, z, shutterMaterial, width = 0.25, height = 1.35, outward = 1) {
  addBox(parent, shutterMaterial, width, height, 0.07, x - 0.68, y, z + 0.03 * outward, false);
  addBox(parent, shutterMaterial, width, height, 0.07, x + 0.68, y, z + 0.03 * outward, false);
}

function createTree(x, z, scale, seed) {
  const rng = mulberry32(seed);
  const group = new Group();
  group.position.set(x, 0, z);
  group.scale.setScalar(scale);
  const trunk = new Mesh(treeTrunkGeometry, treeTrunkMaterial);
  trunk.position.y = 1.6;
  trunk.castShadow = true;
  trunk.receiveShadow = true;
  group.add(trunk);
  const blobs = 3 + Math.floor(rng() * 2);
  for (let i = 0; i < blobs; i += 1) {
    const blob = new Mesh(
      treeBlobGeometry,
      treeLeafMaterials[Math.floor(rng() * treeLeafMaterials.length)],
    );
    blob.position.set((rng() - 0.5) * 2.1, 3.2 + rng() * 1.35, (rng() - 0.5) * 1.9);
    blob.scale.set(1.25 + rng() * 0.7, 0.95 + rng() * 0.5, 1.15 + rng() * 0.55);
    blob.castShadow = true;
    blob.receiveShadow = true;
    group.add(blob);
  }
  return group;
}

function createPicketFence(length, gapStart, gapEnd, material) {
  const pieces = [];
  const height = 0.98;
  const picket = new BoxGeometry(0.085, height, 0.07);
  const rail = new BoxGeometry(1, 0.09, 0.065);
  const post = new BoxGeometry(0.15, 1.2, 0.15);
  const matrix = new Matrix4();

  const addTransformed = (geometry, x, y, z, scaleX = 1) => {
    const geo = geometry.clone();
    matrix.makeScale(scaleX, 1, 1);
    matrix.setPosition(x, y, z);
    geo.applyMatrix4(matrix);
    pieces.push(geo);
  };

  for (let x = -length / 2; x <= length / 2 + 0.01; x += 0.34) {
    if (x > gapStart - 0.2 && x < gapEnd + 0.2) continue;
    addTransformed(picket, x, height / 2, 0);
  }
  const spans = [
    [-length / 2, gapStart],
    [gapEnd, length / 2],
  ];
  for (const [a, b] of spans) {
    if (b - a < 0.2) continue;
    addTransformed(rail, (a + b) / 2, 0.35, -0.005, b - a);
    addTransformed(rail, (a + b) / 2, 0.74, -0.005, b - a);
  }
  for (let x = -length / 2; x <= length / 2 + 0.01; x += 2.4) {
    if (x > gapStart - 0.2 && x < gapEnd + 0.2) continue;
    addTransformed(post, x, 0.6, 0);
  }
  for (const x of [gapStart - 0.12, gapEnd + 0.12]) {
    addTransformed(post, x, 0.6, 0);
  }

  const merged = mergeGeometries(pieces, false);
  pieces.forEach((piece) => piece.dispose());
  picket.dispose();
  rail.dispose();
  post.dispose();
  const mesh = new Mesh(merged, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function addStonePath(group, material, fromZ, toZ) {
  let index = 0;
  for (let z = fromZ; z < toZ; z += 0.95) {
    const slab = addBox(group, material, 0.95, 0.06, 0.58, (index % 2 ? 0.07 : -0.04), 0.035, z, false);
    slab.rotation.y = (index % 2 ? 1 : -1) * 0.04;
    index += 1;
  }
}

function addMailbox(group, materials, x, z) {
  addBox(group, materials.darkWood, 0.11, 1.55, 0.11, x, 0.78, z, false);
  addBox(group, materials.mailboxMetal, 0.52, 0.34, 0.34, x, 1.54, z, false);
  const lid = new Mesh(
    new CylinderGeometry(0.17, 0.17, 0.53, 10, 1, false, 0, Math.PI),
    materials.mailboxMetal,
  );
  lid.rotation.z = Math.PI / 2;
  lid.position.set(x, 1.7, z);
  group.add(lid);
  addBox(group, new MeshStandardMaterial({ color: 0xa34532, roughness: 0.8 }), 0.04, 0.38, 0.16, x + 0.27, 1.78, z, false);
}

function addBarn(parent, materials, site, rng) {
  const barn = new Group();
  barn.position.set(-10.6, 0, -1.6);
  barn.rotation.y = 0.12;
  parent.add(barn);

  const width = 8.2;
  const depth = 9.6;
  const bodyHeight = 4.6;
  addBox(barn, materials.foundation, width + 0.35, 0.7, depth + 0.35, 0, 0.05, 0);
  addBox(barn, materials.barnRed, width, bodyHeight, depth, 0, 0.35 + bodyHeight / 2, 0);
  addGable(barn, materials.barnRed, width, 2.8, 0.35 + bodyHeight, depth / 2 + 0.012);
  addGable(barn, materials.barnRed, width, 2.8, 0.35 + bodyHeight, -depth / 2 - 0.012, true);
  addRoof(barn, materials, width, depth, 0.35 + bodyHeight, 2.8, materials.barnRoof);

  const doorZ = depth / 2 + 0.025;
  addBox(barn, materials.whitePaint, 4.8, 3.25, 0.13, 0, 2.02, doorZ, false);
  addBox(barn, materials.barnRed, 2.18, 3.0, 0.16, -1.1, 1.95, doorZ + 0.04, false);
  addBox(barn, materials.barnRed, 2.18, 3.0, 0.16, 1.1, 1.95, doorZ + 0.04, false);
  for (const side of [-1, 1]) {
    for (const y of [0.95, 2.95]) {
      const brace = addBox(barn, materials.whitePaint, 2.75, 0.12, 0.06, side * 1.1, y, doorZ + 0.16, false);
      brace.rotation.z = side * (y < 2 ? -0.72 : 0.72);
    }
  }
  addBox(barn, materials.whitePaint, 0.14, 3.1, 0.17, 0, 1.95, doorZ + 0.05, false);
  addBox(barn, materials.whitePaint, 4.9, 0.16, 0.18, 0, 3.6, doorZ + 0.06, false);
  addBox(barn, materials.darkWood, 1.35, 1.4, 0.14, 0, 5.05, depth / 2 + 0.03, false);
  addWindow(barn, materials, 3.1, 2.7, depth / 2 + 0.03, 0, 0.7, 0.9);

  const cupola = new Group();
  cupola.position.set(0, 0.35 + bodyHeight + 2.8, 0);
  addBox(cupola, materials.trim, 0.8, 0.9, 0.8, 0, 0.35, 0, false);
  const cupolaRoof = new Mesh(new ConeGeometry(0.7, 0.65, 4), materials.barnRoof);
  cupolaRoof.position.y = 1.11;
  cupolaRoof.rotation.y = Math.PI / 4;
  cupola.add(cupolaRoof);
  barn.add(cupola);

  // A box, not a circle: the circle ate the whole alley between the barn and
  // the farmhouse, so nobody could walk between the two buildings.
  site.barnLocal = { x: -10.6, z: -1.6, hx: 4.1, hz: 4.8, rotation: 0.12 };
  if (rng() < 0.65) {
    const silo = new Group();
    silo.position.set(11.0, 0, -3.3);
    parent.add(silo);
    const body = new Mesh(new CylinderGeometry(1.55, 1.68, 7.2, 16), materials.metal);
    body.position.y = 3.25;
    body.castShadow = true;
    body.receiveShadow = true;
    silo.add(body);
    const dome = new Mesh(
      new SphereGeometry(1.55, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2),
      materials.metal,
    );
    dome.position.y = 6.85;
    dome.castShadow = true;
    silo.add(dome);
    const bandMaterial = materials.metalDark;
    for (let y = 1.2; y < 6.5; y += 1.5) {
      const band = new Mesh(new TorusGeometry(1.6, 0.035, 5, 18), bandMaterial);
      band.rotation.x = Math.PI / 2;
      band.position.y = y;
      silo.add(band);
    }
    for (let i = 0; i < 5; i += 1) {
      const rung = new Mesh(new BoxGeometry(0.05, 0.06, 0.38), bandMaterial);
      rung.position.set(0, 0.6 + i * 0.7, 1.63);
      silo.add(rung);
    }
    site.siloLocal = { x: 11.0, z: -3.3, radius: 2.0 };
  }
}

/** Local house coordinates to world coordinates (the group is rotated about Y). */
export function toWorldPoint(site, lx, lz) {
  const cos = Math.cos(site.rotation);
  const sin = Math.sin(site.rotation);
  return { x: site.x + lx * cos + lz * sin, z: site.z - lx * sin + lz * cos };
}

/**
 * Bakes every small box, plane and cone of a farmstead into one mesh per
 * material. A farmhouse is a hundred little pieces; merging them keeps the
 * building from being a hundred draw calls.
 */
function bakeStaticGroup(root) {
  root.updateMatrixWorld(true);
  const toLocal = new Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map();
  const meshes = [];
  root.traverse((object) => {
    if (object.isMesh) meshes.push(object);
  });
  for (const mesh of meshes) {
    const matrix = new Matrix4().multiplyMatrices(toLocal, mesh.matrixWorld);
    const source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    source.applyMatrix4(matrix);
    let bucket = buckets.get(mesh.material);
    if (!bucket) {
      bucket = [];
      buckets.set(mesh.material, bucket);
    }
    bucket.push(source);
  }
  for (const mesh of meshes) mesh.removeFromParent();
  for (const [material, geometries] of buckets) {
    const merged = mergeGeometries(geometries, false);
    if (merged) {
      geometries.forEach((geometry) => geometry.dispose());
      merged.computeBoundingSphere();
      const mesh = new Mesh(merged, material);
      // Glass does not cast a shadow: a solid shadow from a window would put a
      // bright rectangle on the floor and give the room away.
      mesh.castShadow = !material.transparent;
      mesh.receiveShadow = true;
      root.add(mesh);
    } else {
      // Odd attribute sets (a shape without a uv, say) still get to exist.
      for (const geometry of geometries) {
        geometry.computeBoundingSphere();
        const mesh = new Mesh(geometry, material);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        root.add(mesh);
      }
    }
  }
}

/**
 * The room inside a farmhouse, from the same seed and in the same order the
 * builder draws it. Weather uses this to know where the roof is: snow and rain
 * must not fall indoors. Local coordinates are relative to (site.x, site.y,
 * site.z) with the group's Y rotation applied.
 */
export function houseInterior(site) {
  const rng = mulberry32(site.seed);
  const width = 8.2 + rng() * 1.1;
  const depth = 6.1 + rng() * 0.7;
  const bodyHeight = 3.25 + rng() * 0.3;
  const base = 0.42;
  return {
    halfW: width / 2 - WALL_THICKNESS,
    halfD: depth / 2 - WALL_THICKNESS,
    floor: FLOOR_HEIGHT,
    ceiling: base + bodyHeight - 0.12,
  };
}

export function buildFarmstead(site, materials, addCollider, addFloor) {
  const rng = mulberry32(site.seed);
  const group = new Group();
  group.name = 'farmstead';
  group.position.set(site.x, site.y, site.z);
  group.rotation.y = site.rotation;

  const width = 8.2 + rng() * 1.1;
  const depth = 6.1 + rng() * 0.7;
  const bodyHeight = 3.25 + rng() * 0.3;
  const rise = 1.9 + rng() * 0.35;
  const base = 0.42;
  const bodyTop = base + bodyHeight;
  const siding = materials.sidings[site.style % materials.sidings.length];
  const roof = materials.roofs[(site.roofStyle ?? site.style + 1) % materials.roofs.length];
  const doorMaterial = materials.doors[site.style % materials.doors.length];
  const shutter = shutterMaterials[site.style % shutterMaterials.length];

  const halfW = width / 2;
  const halfD = depth / 2;
  const t = WALL_THICKNESS;
  const innerHalfW = halfW - t;

  addBox(group, materials.foundation, width + 0.55, 0.92, depth + 0.55, 0, 0, 0);

  // Four walls, each cut where a door or a window goes. No door leaf: the house
  // is meant to be walked into.
  const frontSegment = halfW - DOOR_WIDTH / 2;
  const frontWindows = [width * 0.31, -width * 0.31];
  const backWindows = [width * 0.28, -width * 0.28];
  const sideWindows = [1.3, -1.25];

  const windowHole = (u, v) => ({
    u0: u - WINDOW_WIDTH / 2,
    u1: u + WINDOW_WIDTH / 2,
    v0: v - WINDOW_HEIGHT / 2,
    v1: v + WINDOW_HEIGHT / 2,
  });

  addWall(group, siding, {
    axis: 'x',
    at: halfD - t / 2,
    thickness: t,
    u0: -halfW,
    u1: halfW,
    v0: base,
    v1: bodyTop,
    holes: [
      { u0: -DOOR_WIDTH / 2, u1: DOOR_WIDTH / 2, v0: base, v1: base + DOOR_HEIGHT },
      ...frontWindows.map((u) => windowHole(u, 2.15)),
    ],
  });
  addWall(group, siding, {
    axis: 'x',
    at: -halfD + t / 2,
    thickness: t,
    u0: -halfW,
    u1: halfW,
    v0: base,
    v1: bodyTop,
    holes: backWindows.map((u) => windowHole(u, 2.15)),
  });
  for (const side of [-1, 1]) {
    addWall(group, siding, {
      axis: 'z',
      at: side * (halfW - t / 2),
      thickness: t,
      u0: -(halfD - t),
      u1: halfD - t,
      v0: base,
      v1: bodyTop,
      holes: sideWindows.map((u) => windowHole(u, 2.2)),
    });
  }

  addGable(group, siding, width, rise, bodyTop, halfD + 0.012);
  addGable(group, siding, width, rise, bodyTop, -halfD - 0.012, true);
  addRoof(group, materials, width, depth, bodyTop, rise, roof);

  // The room: a floor and a ceiling, and nothing else.
  addBox(group, materials.interiorFloor, width - 2 * t - 0.02, 0.1, depth - 2 * t - 0.02, 0, FLOOR_HEIGHT - 0.05, 0, false);
  addBox(group, materials.interiorCeiling, width - 2 * t, 0.12, depth - 2 * t, 0, bodyTop - 0.06, 0, false);

  // Door frame, so the opening reads as a doorway rather than a missing wall.
  for (const side of [-1, 1]) {
    addBox(group, materials.trim, 0.12, DOOR_HEIGHT, 0.1, side * (DOOR_WIDTH / 2 + 0.06), base + DOOR_HEIGHT / 2, halfD + 0.02, false);
  }
  addBox(group, materials.trim, DOOR_WIDTH + 0.24, 0.14, 0.1, 0, base + DOOR_HEIGHT + 0.07, halfD + 0.02, false);
  addBox(group, materials.foundation, DOOR_WIDTH + 0.1, 0.08, 0.34, 0, 0.46, halfD + 0.02, false);

  // Porch, and the small rituals of a farmhouse. The slab sits on a solid
  // skirt: without it the porch reads as a board floating above the lawn.
  addBox(group, materials.foundation, width + 0.9, 0.38, 2.35, 0, 0.19, halfD + 1.17);
  addBox(group, materials.porchWood, width + 0.9, 0.26, 2.35, 0, 0.5, halfD + 1.17);
  addBox(group, materials.trim, width + 1.1, 0.16, 2.7, 0, bodyTop - 0.16, halfD + 1.3, false);
  const porchRoof = addBox(
    group,
    materials.darkWood,
    width + 1.35,
    0.13,
    2.8,
    0,
    bodyTop + 0.32,
    halfD + 1.38,
  );
  porchRoof.rotation.x = -0.035;
  for (const x of [-halfW - 0.15, -width / 4, width / 4, halfW + 0.15]) {
    addBox(group, materials.trim, 0.16, bodyTop + 0.16, 0.16, x, (bodyTop + 0.16) / 2, halfD + 2.52);
  }
  // Porch rail, broken in the middle so the doorway is actually reachable.
  const railHalf = (width + 0.75) / 2;
  const railGap = 1.1;
  for (const side of [-1, 1]) {
    const span = railHalf - railGap;
    const centerX = side * (railGap + span / 2);
    addBox(group, materials.trim, span, 0.09, 0.09, centerX, 1.42, halfD + 2.53, false);
    addBox(group, materials.trim, span, 0.07, 0.09, centerX, 0.73, halfD + 2.53, false);
    addBox(group, materials.trim, 0.09, 0.8, 0.09, side * railHalf, 1.03, halfD + 2.53, false);
    addBox(group, materials.trim, 0.09, 0.8, 0.09, side * railGap, 1.03, halfD + 2.53, false);
  }
  addBox(group, materials.trim, 1.45, 0.17, 0.42, 0, 0.565, halfD + 2.82, false);
  addBox(group, materials.foundation, 1.45, 0.48, 0.44, 0, 0.24, halfD + 3.14, false);

  // The door is hinged on the frame, not parked next to it: leaf width matches
  // the opening, the hinge sits on the jamb, and the leaf swings onto the porch
  // at ~98 degrees. A box collider follows the leaf, so it stops a walker while
  // the opening stays clear.
  const doorAngle = -1.72;
  const doorWidth = DOOR_WIDTH - 0.02;
  const doorHeight = base + DOOR_HEIGHT - PORCH_TOP - 0.02;
  const doorThickness = 0.055;
  const hingeX = -DOOR_WIDTH / 2 + 0.01;
  const hingeZ = halfD - t / 2;
  const leafX = hingeX + (doorWidth / 2) * Math.cos(doorAngle);
  const leafZ = hingeZ - (doorWidth / 2) * Math.sin(doorAngle);
  // Width runs along the leaf, thickness across it -- the same axes the box
  // collider below uses, so the brass and the collision agree.
  const leaf = addBox(
    group,
    doorMaterial,
    doorWidth,
    doorHeight,
    doorThickness,
    leafX,
    PORCH_TOP + doorHeight / 2,
    leafZ,
    false,
  );
  leaf.rotation.y = doorAngle;
  const leafWorld = toWorldPoint(site, leafX, leafZ);
  addCollider({
    type: 'box',
    x: leafWorld.x,
    z: leafWorld.z,
    hx: doorWidth / 2,
    hz: doorThickness / 2 + 0.02,
    rotation: site.rotation + doorAngle,
  });

  // Front, back and both flanks. One pane per opening, set in the middle of the
  // wall thickness: from outside the reveal frames it, from inside the same
  // pane is what you look through. Two panes would double the alpha and turn
  // the glass milky.
  const paneZ = halfD - t / 2;
  addWindow(group, materials, -width * 0.31, 2.15, paneZ);
  addWindow(group, materials, width * 0.31, 2.15, paneZ);
  addShutters(group, -width * 0.31, 2.15, halfD + 0.01, shutter);
  addShutters(group, width * 0.31, 2.15, halfD + 0.01, shutter);

  addWindow(group, materials, -width * 0.28, 2.15, -paneZ, Math.PI);
  addWindow(group, materials, width * 0.28, 2.15, -paneZ, Math.PI);
  addShutters(group, -width * 0.28, 2.15, -halfD - 0.01, shutter, 0.25, 1.35, -1);
  addShutters(group, width * 0.28, 2.15, -halfD - 0.01, shutter, 0.25, 1.35, -1);

  const paneX = halfW - t / 2;
  for (const side of [-1, 1]) {
    addWindow(group, materials, side * paneX, 2.2, 1.3, side * (Math.PI / 2));
    addWindow(group, materials, side * paneX, 2.2, -1.25, side * (Math.PI / 2));
  }

  for (const side of [1, -1]) {
    const attic = new Mesh(new CircleGeometry(0.34, 20), materials.window);
    attic.position.set(0, bodyTop + rise * 0.35, side * (halfD + 0.03));
    if (side < 0) attic.rotation.y = Math.PI;
    group.add(attic);
    const atticTrim = new Mesh(new TorusGeometry(0.36, 0.045, 6, 20), materials.trim);
    atticTrim.position.copy(attic.position);
    group.add(atticTrim);
  }

  // Brick chimney and a gutter line catch late sunlight.
  addBox(group, materials.brick, 0.72, 2.8, 0.72, -width * 0.32, bodyTop + 1.36, -1.4);
  addBox(group, materials.trimShadow, 0.92, 0.12, 0.92, -width * 0.32, bodyTop + 2.78, -1.4, false);
  addBox(group, materials.trimShadow, width + 1.1, 0.1, 0.14, 0, bodyTop - 0.44, halfD + 0.65, false);

  addStonePath(group, materials.foundation, halfD + 3.25, 7.65);
  const fence = createPicketFence(15.5, -0.85, 1.45, materials.whitePaint);
  fence.position.set(0, 0.02, 8.0);
  group.add(fence);
  addMailbox(group, materials, 1.9, 8.45);
  const mailboxAt = toWorldPoint(site, 1.9, 8.45);
  addCollider({ x: mailboxAt.x, z: mailboxAt.z, radius: 0.32 });

  // The picket fence and the porch rail are solid; their gaps are the gate and
  // the steps, which is the way any visitor would come in.
  for (const [from, to] of [
    [-7.75, -0.85],
    [1.45, 7.75],
  ]) {
    const at = toWorldPoint(site, (from + to) / 2, 8.0);
    addCollider({
      type: 'box',
      x: at.x,
      z: at.z,
      hx: (to - from) / 2,
      hz: 0.08,
      rotation: site.rotation,
    });
  }
  for (const side of [-1, 1]) {
    const at = toWorldPoint(site, side * (railGap + (railHalf - railGap) / 2), halfD + 2.53);
    addCollider({
      type: 'box',
      x: at.x,
      z: at.z,
      hx: (railHalf - railGap) / 2,
      hz: 0.08,
      rotation: site.rotation,
    });
  }

  const treeCount = rng() < 0.7 ? 1 + Math.floor(rng() * 2) : 0;
  const treeSpots = [];
  for (let i = 0; i < treeCount; i += 1) {
    const treeX = (rng() < 0.5 ? -1 : 1) * (6.5 + rng() * 4);
    const treeZ = -5.5 - rng() * 3.5;
    group.add(createTree(treeX, treeZ, 0.85 + rng() * 0.4, site.seed + i * 77));
    treeSpots.push({ x: treeX, z: treeZ });
  }

  if (site.barn) addBarn(group, materials, site, rng);

  // One draw call per material instead of one per plank, pane and rail.
  bakeStaticGroup(group);

  // Walls are solid boxes now: the doorway is the only way in, and the floor
  // height query below keeps a walker from sinking into the foundation.
  const wallColliders = [
    { lx: -(DOOR_WIDTH / 2 + frontSegment / 2), lz: halfD - t / 2, hx: frontSegment / 2, hz: t / 2 },
    { lx: DOOR_WIDTH / 2 + frontSegment / 2, lz: halfD - t / 2, hx: frontSegment / 2, hz: t / 2 },
    { lx: 0, lz: -halfD + t / 2, hx: halfW, hz: t / 2 },
    { lx: -(halfW - t / 2), lz: 0, hx: t / 2, hz: halfD - t },
    { lx: halfW - t / 2, lz: 0, hx: t / 2, hz: halfD - t },
  ];
  for (const wall of wallColliders) {
    const at = toWorldPoint(site, wall.lx, wall.lz);
    addCollider({
      type: 'box',
      x: at.x,
      z: at.z,
      hx: wall.hx,
      hz: wall.hz,
      rotation: site.rotation,
    });
  }

  const porchCenter = toWorldPoint(site, 0, halfD + 1.17);
  addFloor({
    x: porchCenter.x,
    z: porchCenter.z,
    hx: (width + 0.9) / 2,
    hz: 1.17,
    rotation: site.rotation,
    y: site.y + PORCH_TOP,
  });
  const stepCenter = toWorldPoint(site, 0, halfD + 3.14);
  addFloor({
    x: stepCenter.x,
    z: stepCenter.z,
    hx: 0.72,
    hz: 0.22,
    rotation: site.rotation,
    y: site.y + 0.48,
  });
  addFloor({
    x: site.x,
    z: site.z,
    hx: innerHalfW,
    hz: halfD,
    rotation: site.rotation,
    y: site.y + FLOOR_HEIGHT,
  });

  // No big circle around the house any more: the walls above are the collision
  // hull, and a circle would wall off the doorway.
  if (site.barnLocal) {
    const local = site.barnLocal;
    const at = toWorldPoint(site, local.x, local.z);
    addCollider({
      type: 'box',
      x: at.x,
      z: at.z,
      hx: local.hx,
      hz: local.hz,
      rotation: site.rotation + local.rotation,
    });
  }
  if (site.siloLocal) {
    const local = site.siloLocal;
    const at = toWorldPoint(site, local.x, local.z);
    addCollider({ x: at.x, z: at.z, radius: local.radius });
  }
  for (const spot of treeSpots) {
    const at = toWorldPoint(site, spot.x, spot.z);
    addCollider({ x: at.x, z: at.z, radius: 0.4 });
  }

  return group;
}

treeTrunkGeometry.userData.shared = true;
treeBlobGeometry.userData.shared = true;
treeTrunkMaterial.userData.shared = true;
treeLeafMaterials.forEach((material) => {
  material.userData.shared = true;
});
shutterMaterials.forEach((material) => {
  material.userData.shared = true;
});

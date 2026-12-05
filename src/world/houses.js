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

export function toLocalPoint(site, x, z) {
  const cos = Math.cos(site.rotation);
  const sin = Math.sin(site.rotation);
  const dx = x - site.x;
  const dz = z - site.z;
  return { x: dx * cos - dz * sin, z: dx * sin + dz * cos };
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
      mesh.castShadow = true;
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

  // Four walls, the front one split around an open doorway. No door leaf: the
  // house is meant to be walked into.
  const frontSegment = halfW - DOOR_WIDTH / 2;
  for (const side of [-1, 1]) {
    addBox(
      group,
      siding,
      frontSegment,
      bodyHeight,
      t,
      side * (DOOR_WIDTH / 2 + frontSegment / 2),
      base + bodyHeight / 2,
      halfD - t / 2,
    );
  }
  const lintelHeight = bodyHeight - DOOR_HEIGHT;
  addBox(group, siding, DOOR_WIDTH, lintelHeight, t, 0, base + DOOR_HEIGHT + lintelHeight / 2, halfD - t / 2);
  addBox(group, siding, width, bodyHeight, t, 0, base + bodyHeight / 2, -halfD + t / 2);
  for (const side of [-1, 1]) {
    addBox(group, siding, t, bodyHeight, depth - 2 * t, side * (halfW - t / 2), base + bodyHeight / 2, 0);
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

  // Porch, and the small rituals of a farmhouse.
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
    addBox(group, materials.trim, 0.16, bodyTop - 0.46, 0.16, x, 0.62 + (bodyTop - 0.46) / 2, halfD + 2.52);
  }
  // Porch rail, broken in the middle so the doorway is actually reachable.
  const railHalf = (width + 0.75) / 2;
  const railGap = 1.1;
  for (const side of [-1, 1]) {
    const span = railHalf - railGap;
    const centerX = side * (railGap + span / 2);
    addBox(group, materials.trim, span, 0.09, 0.09, centerX, 1.42, halfD + 2.53, false);
    addBox(group, materials.trim, span, 0.07, 0.09, centerX, 0.73, halfD + 2.53, false);
    addBox(group, materials.trim, 0.09, 0.72, 0.09, side * railHalf, 1.06, halfD + 2.53, false);
    addBox(group, materials.trim, 0.09, 0.72, 0.09, side * railGap, 1.06, halfD + 2.53, false);
  }
  addBox(group, materials.trim, 1.45, 0.17, 0.42, 0, 0.65, halfD + 2.82, false);
  addBox(group, materials.foundation, 1.45, 0.16, 0.44, 0, 0.4, halfD + 3.14, false);

  addBox(group, doorMaterial, 0.06, 2.1, 1.55, -DOOR_WIDTH / 2 - 0.12, PORCH_TOP + 1.05, halfD + 0.9, false).rotation.y = 0.9;

  // Front, back and both flanks, plus the inside faces of the same openings:
  // a farmhouse that can be entered should not be a room without windows.
  addWindow(group, materials, -width * 0.31, 2.15, halfD + 0.026);
  addWindow(group, materials, width * 0.31, 2.15, halfD + 0.026);
  addShutters(group, -width * 0.31, 2.15, halfD + 0.01, shutter);
  addShutters(group, width * 0.31, 2.15, halfD + 0.01, shutter);

  addWindow(group, materials, -width * 0.28, 2.15, -halfD - 0.026, Math.PI);
  addWindow(group, materials, width * 0.28, 2.15, -halfD - 0.026, Math.PI);
  addShutters(group, -width * 0.28, 2.15, -halfD - 0.01, shutter, 0.25, 1.35, -1);
  addShutters(group, width * 0.28, 2.15, -halfD - 0.01, shutter, 0.25, 1.35, -1);

  for (const side of [-1, 1]) {
    addWindow(group, materials, side * (halfW + 0.02), 2.2, 1.3, side * (Math.PI / 2));
    addWindow(group, materials, side * (halfW + 0.02), 2.2, -1.25, side * (Math.PI / 2));
  }

  addWindow(group, materials, -width * 0.31, 2.15, halfD - t - 0.012, Math.PI);
  addWindow(group, materials, width * 0.31, 2.15, halfD - t - 0.012, Math.PI);
  addWindow(group, materials, -width * 0.28, 2.15, -halfD + t + 0.012, 0);
  addWindow(group, materials, width * 0.28, 2.15, -halfD + t + 0.012, 0);
  for (const side of [-1, 1]) {
    addWindow(group, materials, side * (halfW - t - 0.012), 2.2, 1.3, (-side * Math.PI) / 2);
    addWindow(group, materials, side * (halfW - t - 0.012), 2.2, -1.25, (-side * Math.PI) / 2);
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
  fence.position.set(0, 0.05, 8.0);
  group.add(fence);
  addMailbox(group, materials, 1.9, 8.45);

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

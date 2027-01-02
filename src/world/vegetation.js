import { BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DodecahedronGeometry, DoubleSide, Float32BufferAttribute, Group, IcosahedronGeometry, InstancedMesh, Matrix4, MeshStandardMaterial, Object3D, Quaternion, StaticDrawUsage, TetrahedronGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ROAD_HALF, ROAD_SHOULDER, TILE_SIZE } from '../core/constants.js';
import { perlinFbm2D } from '../core/noise.js';
import { mulberry32 } from '../core/random.js';
import { roadX } from './road.js';

const tempWeights = { wheat: 0, desert: 0, snow: 0, plains: 0 };
const tempObject = new Object3D();
const tempColor = new Color();

// Wheat is laid out on a grid rather than by rejection sampling: a tile either
// gets a clump every WHEAT_CELL metres or it does not, and the field reads as
// solid instead of merely speckled. The cell matches the clump's own spread, so
// neighbouring clumps just touch; the wind shader then bends them into each
// other and the ground is never visible through the crop.
const WHEAT_CELL = 0.85;

// Where the crop stops relative to the centre line. The asphalt is 4.7 m out and
// the gravel shoulder another 2.1 m, so 7.2 m is the far edge of the shoulder:
// the field now runs right up to the road instead of leaving a four-metre strip
// of bare verge. A clump is about 0.8 m across and leans, so its outer stalks
// touch the gravel without lying on the asphalt.
const WHEAT_ROAD_MARGIN = ROAD_HALF + ROAD_SHOULDER + 0.4;
// Bridges and tunnel portals are wider than the road: the parapet sits 7.35 m
// out and a portal face 11.4 m out, so the crop keeps the old generous margin
// wherever a span is overhead.
const WHEAT_STRUCTURE_MARGIN = 12.0;

function assignColor(geometry, color) {
  const count = geometry.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  return geometry;
}

function buildBladeGeometry({
  blades,
  height,
  spread,
  width,
  bend,
  baseColor,
  tipColor,
  seed,
  levels = 4,
  // How much of the base width is left at the tip. Grass blades taper to a
  // needle (0.1); a wheat stalk ends in a blunt seed head, which reads as wheat
  // rather than as lawn even when the blade is only two quads tall.
  tipScale = 0.1,
}) {
  const rng = mulberry32(seed);
  const positions = [];
  const colors = [];
  const indices = [];
  const base = new Color(baseColor);
  const tip = new Color(tipColor);
  const middle = base.clone().lerp(tip, 0.55);
  let vertexOffset = 0;

  for (let b = 0; b < blades; b += 1) {
    const angle = rng() * Math.PI * 2;
    const dirX = Math.cos(angle);
    const dirZ = Math.sin(angle);
    const sideX = -dirZ;
    const sideZ = dirX;
    const baseX = (rng() - 0.5) * spread;
    const baseZ = (rng() - 0.5) * spread;
    const bladeHeight = height * (0.82 + rng() * 0.34);
    const bladeBend = bend * (0.5 + rng() * 0.9) * bladeHeight;

    for (let level = 0; level < levels; level += 1) {
      const t = level / (levels - 1);
      const widthHere = width * (1 - t * (1 - tipScale));
      const curve = t * t;
      const cx = baseX + dirX * bladeBend * curve;
      const cz = baseZ + dirZ * bladeBend * curve;
      const y = bladeHeight * t;
      positions.push(cx - sideX * widthHere * 0.5, y, cz - sideZ * widthHere * 0.5);
      positions.push(cx + sideX * widthHere * 0.5, y, cz + sideZ * widthHere * 0.5);
      const c = t < 0.5 ? base.clone().lerp(middle, t * 2) : middle.clone().lerp(tip, (t - 0.5) * 2);
      colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
      if (level < levels - 1) {
        const a = vertexOffset + level * 2;
        indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    vertexOffset += levels * 2;
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function buildFlowerGeometry() {
  const positions = [];
  const colors = [];
  const indices = [];
  const stem = new Color(0x47652c);
  const petal = new Color(0xf4e5b6);
  const center = new Color(0xd3a83d);
  let offset = 0;

  // Stem.
  positions.push(-0.025, 0, 0, 0.025, 0, 0, -0.012, 0.34, 0, 0.012, 0.34, 0);
  colors.push(stem.r, stem.g, stem.b, stem.r, stem.g, stem.b, stem.r, stem.g, stem.b, stem.r, stem.g, stem.b);
  indices.push(offset, offset + 2, offset + 1, offset + 1, offset + 2, offset + 3);
  offset += 4;

  // Three small upright petals arranged like a tiny star. They stay legible
  // from walking height rather than disappearing edge-on.
  for (let petalIndex = 0; petalIndex < 3; petalIndex += 1) {
    const angle = (petalIndex / 3) * Math.PI;
    const cx = Math.cos(angle);
    const sx = Math.sin(angle);
    const yLow = 0.335;
    const yHigh = 0.405;
    positions.push(
      -cx * 0.085, yLow, -sx * 0.085,
      cx * 0.085, yLow, sx * 0.085,
      -cx * 0.085, yHigh, -sx * 0.085,
      cx * 0.085, yHigh, sx * 0.085,
    );
    for (let i = 0; i < 4; i += 1) colors.push(petal.r, petal.g, petal.b);
    indices.push(offset, offset + 2, offset + 1, offset + 1, offset + 2, offset + 3);
    offset += 4;
  }
  // Golden heart.
  positions.push(-0.035, 0.365, 0, 0.035, 0.365, 0, 0, 0.39, 0.035, 0, 0.39, -0.035);
  for (let i = 0; i < 4; i += 1) colors.push(center.r, center.g, center.b);
  indices.push(offset, offset + 1, offset + 2, offset, offset + 3, offset + 1);

  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * A spruce: a tapered trunk and three skirts of needles with a cap of snow on
 * top. Built indexed and merged indexed — the parts are cones and a cylinder,
 * and converting them to non-indexed first (as this used to) tripled the vertex
 * count for no visual gain, since the merge recomputes normals anyway.
 */
function buildPineGeometry() {
  const parts = [];
  const trunk = new CylinderGeometry(0.17, 0.3, 3.4, 6);
  trunk.translate(0, 1.7, 0);
  parts.push(assignColor(trunk, new Color(0x594633)));

  const layers = [
    { y: 2.5, radius: 1.7, height: 3.0, color: 0x2f4a34 },
    { y: 4.3, radius: 1.35, height: 2.6, color: 0x3a573c },
    { y: 5.9, radius: 0.95, height: 2.2, color: 0x486349 },
  ];
  for (const layer of layers) {
    const cone = new ConeGeometry(layer.radius, layer.height, 7);
    cone.translate(0, layer.y + layer.height * 0.32, 0);
    parts.push(assignColor(cone, new Color(layer.color)));
  }
  const cap = new ConeGeometry(0.62, 1.35, 7);
  cap.translate(0, 7.6, 0);
  parts.push(assignColor(cap, new Color(0xe2e8e5)));

  const merged = mergeGeometries(parts, false);
  parts.forEach((part) => part.dispose());
  merged.computeVertexNormals();
  merged.computeBoundingSphere();
  return merged;
}

/** The prairie tree: a short trunk and three blobs of dusty green. */
function buildLeafyGeometry() {
  const parts = [];
  // The blobs are polyhedra and therefore un-indexed, so the trunk is converted
  // to match: mergeGeometries refuses a mix.
  const trunkIndexed = new CylinderGeometry(0.2, 0.3, 2.6, 6);
  trunkIndexed.translate(0, 1.3, 0);
  const trunk = trunkIndexed.toNonIndexed();
  trunkIndexed.dispose();
  parts.push(assignColor(trunk, new Color(0x6b5540)));
  const blobs = [
    { r: 1.75, x: 0, y: 3.6, z: 0, color: 0x4d6b38 },
    { r: 1.15, x: 1.05, y: 3.0, z: 0.35, color: 0x436030 },
    { r: 1.0, x: -0.9, y: 3.2, z: -0.5, color: 0x577741 },
  ];
  for (const blob of blobs) {
    const ball = new IcosahedronGeometry(blob.r, 0);
    ball.translate(blob.x, blob.y, blob.z);
    parts.push(assignColor(ball, new Color(blob.color)));
  }
  const merged = mergeGeometries(parts, false);
  parts.forEach((part) => part.dispose());
  merged.computeVertexNormals();
  merged.computeBoundingSphere();
  return merged;
}

function buildThornGeometry(seed) {
  const rng = mulberry32(seed);
  const parts = [];
  const baseIndexed = new IcosahedronGeometry(0.52, 0);
  baseIndexed.scale(1.0, 0.48, 0.84);
  baseIndexed.translate(0, 0.2, 0);
  const base = baseIndexed.index ? baseIndexed.toNonIndexed() : baseIndexed;
  if (base !== baseIndexed) baseIndexed.dispose();
  assignColor(base, new Color(0x5f6b3e));
  parts.push(base);

  const stemColors = [0x5d6337, 0x707a46, 0x4c5b33, 0x8a7c53];
  const upVector = new Vector3(0, 1, 0);
  const quaternion = new Quaternion();
  const matrix = new Matrix4();
  const dir = new Vector3();

  for (let i = 0; i < 22; i += 1) {
    const angle = rng() * Math.PI * 2;
    const upward = 0.48 + rng() * 0.48;
    const radial = Math.sqrt(Math.max(0.05, 1 - upward * upward));
    dir.set(Math.cos(angle) * radial, upward, Math.sin(angle) * radial).normalize();
    const length = 0.42 + rng() * 0.72;
    const spikeBase = new ConeGeometry(0.018 + rng() * 0.014, length, 3);
    quaternion.setFromUnitVectors(upVector, dir);
    matrix.compose(
      new Vector3(
        Math.cos(angle) * 0.25 + dir.x * length * 0.5,
        0.23 + dir.y * length * 0.5,
        Math.sin(angle) * 0.22 + dir.z * length * 0.5,
      ),
      quaternion,
      new Vector3(1, 1, 1),
    );
    spikeBase.applyMatrix4(matrix);
    const spike = spikeBase.index ? spikeBase.toNonIndexed() : spikeBase;
    if (spike !== spikeBase) spikeBase.dispose();
    assignColor(spike, new Color(stemColors[i % stemColors.length]));
    parts.push(spike);
  }

  for (let i = 0; i < 5; i += 1) {
    const budBase = new TetrahedronGeometry(0.05);
    budBase.translate((rng() - 0.5) * 1.35, 0.5 + rng() * 0.5, (rng() - 0.5) * 1.2);
    const bud = budBase.index ? budBase.toNonIndexed() : budBase;
    if (bud !== budBase) budBase.dispose();
    assignColor(bud, new Color(i % 2 ? 0xb58aa0 : 0xc3a86c));
    parts.push(bud);
  }

  const merged = mergeGeometries(parts, false);
  parts.forEach((part) => part.dispose());
  merged.computeVertexNormals();
  merged.computeBoundingSphere();
  return merged;
}

function addWind(material, windUniform, strength = 1) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = windUniform;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      '#include <common>\nuniform float uTime;',
    );
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float windHeight = smoothstep(0.0, 1.15, position.y);
        vec3 instanceOrigin = instanceMatrix[3].xyz;
        float sway = sin(uTime * 1.7 + instanceOrigin.x * 0.36 + instanceOrigin.z * 0.19) * ${(
          0.09 * strength
        ).toFixed(3)} * windHeight * windHeight;
        float gust = sin(uTime * 0.55 + instanceOrigin.z * 0.045) * ${(0.035 * strength).toFixed(3)} * windHeight;
        transformed.x += sway + gust;
        transformed.z += sway * 0.38;
      #endif
      `,
    );
  };
  material.customProgramCacheKey = () => `wind-${strength}`;
  material.userData.shared = true;
}

/**
 * Wheat density params for a mode.
 *
 * The three modes only govern how thick the wheat field is; every other piece
 * of the renderer (shadows, tile radius, antialias, pixel ratio) keeps its own
 * device-based quality logic untouched.
 *
 *   experience  the full field exactly as built today — densest and richest
 *   performance the reduced field, tuned so a weak GPU can still stream it
 *   balanced    the default: pick a middle density from the device, leaning
 *               toward performance on a detected low-end machine and toward
 *               experience on a capable one
 */
export function resolveWheatParams(mode, lowEnd = false) {
  if (mode === 'experience') return { blades: 14, cell: 0.85, spread: 0.8 };
  if (mode === 'performance') return { blades: 10, cell: 1.0, spread: 1.0 };
  // balanced
  return lowEnd
    ? { blades: 11, cell: 0.95, spread: 0.9 }
    : { blades: 13, cell: 0.88, spread: 0.82 };
}

const WHEAT_MODES = ['experience', 'balanced', 'performance'];

export function isWheatMode(value) {
  return WHEAT_MODES.includes(value);
}

export function createVegetationAssets(windUniform, quality = 'high', wheat = null) {
  const low = quality === 'low';
  // A wheat clump. Density is paid for in stalks, not in vertices: a blade is
  // two quads' worth of shape (a base row and a head row) instead of three, so
  // the same vertex budget buys half again as many stalks. A wheat stalk is
  // straight, so the missing middle row was drawing a curve the plant does not
  // have anyway; what was missing was the blunt seed head, which `tipScale`
  // restores. The clump's spread is pulled in to match the tighter cell, so the
  // field closes over the ground instead of leaving bare patches between tufts.
  const wheatParams = wheat ?? resolveWheatParams('performance', low);
  const wheatGeometry = buildBladeGeometry({
    // Low-end machines get fewer stalks per clump and a wider cell: the field
    // still closes over the ground, it just spends fewer vertices doing it.
    blades: wheatParams.blades,
    // Three rows instead of two: a real wheat stalk bows in the middle under
    // the weight of the head, so a base row, a mid row and a head row give it
    // that organic sag instead of the two-row straight "lawn" outline.
    levels: 3,
    // Waist-high, not shoulder-high: the eye sits at 1.72 m, so a 1.06 m stalk
    // with a little variation puts the tips just above the belt.
    height: 1.06,
    spread: wheatParams.spread,
    width: 0.11,
    // A touch more lean so the heads nod into each other across the field.
    bend: 0.2,
    // A fuller, grainier seed head: wheat ends in a fat awned ear, not a blade
    // tip, and this wider cap is what reads as "wheat" rather than "grass".
    tipScale: 0.55,
    baseColor: 0x6f5727,
    tipColor: 0xf0d489,
    seed: 90210,
  });
  const wheatMaterial = new MeshStandardMaterial({
    vertexColors: true,
    side: DoubleSide,
    roughness: 0.84,
    metalness: 0,
  });
  addWind(wheatMaterial, windUniform, 1);

  const grassGeometry = buildBladeGeometry({
    blades: 10,
    height: 0.6,
    spread: 0.62,
    width: 0.055,
    bend: 0.26,
    baseColor: 0x30471e,
    tipColor: 0x819d4e,
    seed: 70123,
  });
  const grassMaterial = new MeshStandardMaterial({
    vertexColors: true,
    side: DoubleSide,
    roughness: 0.9,
  });
  addWind(grassMaterial, windUniform, 0.55);

  const dryGrassGeometry = buildBladeGeometry({
    blades: 7,
    height: 0.5,
    spread: 0.44,
    width: 0.04,
    bend: 0.24,
    baseColor: 0x5f4f2c,
    tipColor: 0xb69b63,
    seed: 33331,
  });
  const dryGrassMaterial = new MeshStandardMaterial({
    vertexColors: true,
    side: DoubleSide,
    roughness: 0.95,
  });
  addWind(dryGrassMaterial, windUniform, 0.35);

  const flowerGeometry = buildFlowerGeometry();
  const flowerMaterial = new MeshStandardMaterial({
    vertexColors: true,
    side: DoubleSide,
    roughness: 0.8,
  });
  addWind(flowerMaterial, windUniform, 0.35);

  const pineGeometry = buildPineGeometry();
  const leafyGeometry = buildLeafyGeometry();
  const pineMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    flatShading: true,
  });
  pineMaterial.userData.shared = true;

  const thornGeometry = buildThornGeometry(44041);
  const thornMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.92,
    flatShading: true,
    side: DoubleSide,
  });
  thornMaterial.userData.shared = true;

  const rockGeometry = new DodecahedronGeometry(1, 0);
  const rockMaterial = new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.96,
    flatShading: true,
  });
  rockMaterial.userData.shared = true;

  return {
    wheat: { geometry: wheatGeometry, material: wheatMaterial, cell: wheatParams.cell },
    grass: { geometry: grassGeometry, material: grassMaterial },
    dryGrass: { geometry: dryGrassGeometry, material: dryGrassMaterial },
    flower: { geometry: flowerGeometry, material: flowerMaterial },
    pine: { geometry: pineGeometry, material: pineMaterial },
    leafy: { geometry: leafyGeometry, material: pineMaterial },
    thorn: { geometry: thornGeometry, material: thornMaterial },
    rock: { geometry: rockGeometry, material: rockMaterial },
  };
}

function isBlocked(x, z, avoidCircles, roadMargin) {
  if (Math.abs(x - roadX(z)) < roadMargin) return true;
  for (const circle of avoidCircles) {
    const dx = x - circle.x;
    const dz = z - circle.z;
    const r = circle.radius + 1.5;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

function addInstances(group, asset, entries, { castShadow = false, receiveShadow = true } = {}) {
  if (!entries.length) return;
  const mesh = new InstancedMesh(asset.geometry, asset.material, entries.length);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  mesh.instanceMatrix.setUsage(StaticDrawUsage);
  entries.forEach((entry, index) => {
    tempObject.position.set(entry.x, entry.y, entry.z);
    tempObject.rotation.set(entry.rx ?? 0, entry.ry ?? 0, entry.rz ?? 0);
    tempObject.scale.set(entry.sx ?? entry.scale, entry.sy ?? entry.scale, entry.sz ?? entry.scale);
    tempObject.updateMatrix();
    mesh.setMatrixAt(index, tempObject.matrix);
    if (entry.color) {
      mesh.setColorAt(index, entry.color);
    } else if (entry.r !== undefined) {
      // Numbers instead of a Color object, so a dense field does not allocate
      // one object per stalk.
      tempColor.setRGB(entry.r, entry.g, entry.b);
      mesh.setColorAt(index, tempColor);
    }
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.frustumCulled = true;
  mesh.computeBoundingSphere();
  group.add(mesh);
}

/** How thick the planting is, by how far the tile lies from the asphalt. */
function coverFor(distanceToRoad, { dense = 1, mid = 0.5, far = 0.12 } = {}) {
  if (distanceToRoad < 46) return dense;
  if (distanceToRoad < 96) return mid;
  if (distanceToRoad < 150) return far;
  return far * 0.45;
}

export function buildVegetation({
  x0,
  x1,
  z0,
  z1,
  seed,
  biomeManager,
  heightAt,
  avoidCircles,
  assets,
  quality = 'high',
  clearance = null,
}) {
  const group = new Group();
  group.name = 'vegetation';
  const rng = mulberry32(seed ^ 0x51f15e);
  const area = Math.max(1, (x1 - x0) * (z1 - z0));
  const areaScale = area / (TILE_SIZE * TILE_SIZE);
  const distanceToRoad = Math.abs((x0 + x1) / 2 - roadX((z0 + z1) / 2));
  const landCover = coverFor(distanceToRoad, { dense: 0.26, mid: 0.14, far: 0.06 });

  // ---------------------------------------------------------------- wheat
  // Wheat does not thin out with distance from the road: a field is a field all
  // the way to the horizon. Only the biome decides where it grows, and the
  // coarse pre-check below keeps snow tiles from walking 4096 empty cells.
  // The wheat field is filled directly into its InstancedMesh instead of being
  // collected into an array of per-stalk objects first: a dense tile holds four
  // thousand clumps, and building one throwaway object per clump (plus the
  // array growth and a second pass to copy it into matrices) was most of what a
  // denser field would have cost at build time.
  let wheatMesh = null;
  let wheatFilled = 0;
  const wheatHere = Math.max(
    biomeManager.weightsAt(z0, tempWeights).wheat,
    biomeManager.weightsAt(z0 + (z1 - z0) / 2, tempWeights).wheat,
    biomeManager.weightsAt(z1, tempWeights).wheat,
  );
  if (wheatHere > 0.05) {
    const cell = assets.wheat.cell ?? WHEAT_CELL;
    const columns = Math.max(1, Math.round((x1 - x0) / cell));
    const rows = Math.max(1, Math.round((z1 - z0) / cell));
    const stepX = (x1 - x0) / columns;
    const stepZ = (z1 - z0) / rows;
    // Every cell is a candidate, so columns × rows is a hard upper bound and the
    // instance buffer never has to grow.
    wheatMesh = new InstancedMesh(assets.wheat.geometry, assets.wheat.material, columns * rows);
    wheatMesh.castShadow = false;
    wheatMesh.receiveShadow = true;
    wheatMesh.instanceMatrix.setUsage(StaticDrawUsage);
    wheatMesh.frustumCulled = true;
    for (let row = 0; row < rows; row += 1) {
      // The biome mix only changes along Z, and slowly; ask once per row instead
      // of once per stalk, which is most of the boot-time cost of a big field.
      const rowZ = z0 + (row + 0.5) * stepZ;
      const rowWheat = biomeManager.weightsAt(rowZ, tempWeights).wheat;
      if (rowWheat < 0.12) continue;
      // Once per row, not once per clump: a bridge deck or a portal is far
      // wider than the asphalt, so the crop backs off to the old margin there.
      const margin = clearance && clearance(rowZ) ? WHEAT_STRUCTURE_MARGIN : WHEAT_ROAD_MARGIN;
      for (let col = 0; col < columns; col += 1) {
        const z = rowZ + (rng() - 0.5) * stepZ * 0.9;
        const x = x0 + (col + 0.5) * stepX + (rng() - 0.5) * stepX * 0.9;
        if (rng() > rowWheat) continue;
        if (isBlocked(x, z, avoidCircles, margin)) continue;
        const y = heightAt(x, z);
        // Colour is kept as three numbers instead of a Color clone: a clone per
        // clump is one allocation for every stalk in the county, and a dense
        // field has four thousand of them in a single tile.
        tempColor.setHSL(0.105 + (rng() - 0.5) * 0.04, 0.38 + rng() * 0.24, 0.46 + rng() * 0.2);
        tempObject.position.set(x, y, z);
        // A wheat field is not a parade ground: a few degrees of lean in a
        // random direction, per clump, breaks up the grid for free.
        tempObject.rotation.set((rng() - 0.5) * 0.11, rng() * Math.PI * 2, (rng() - 0.5) * 0.11);
        // Height, not just size: some clumps stand taller and lean more, so the
        // field has a shoulder of high stalks here and a dip of low ones there
        // instead of one uniform tabletop.
        const scale = 0.86 + rng() * 0.28;
        tempObject.scale.set(scale, scale, scale);
        tempObject.updateMatrix();
        wheatMesh.setMatrixAt(wheatFilled, tempObject.matrix);
        wheatMesh.setColorAt(wheatFilled, tempColor);
        wheatFilled += 1;
      }
    }
  }
  if (wheatFilled > 0) {
    // Only the filled head of the buffer is drawn.
    wheatMesh.count = wheatFilled;
    wheatMesh.instanceMatrix.needsUpdate = true;
    if (wheatMesh.instanceColor) wheatMesh.instanceColor.needsUpdate = true;
    wheatMesh.computeBoundingSphere();
    group.add(wheatMesh);
  } else if (wheatMesh) {
    wheatMesh.dispose();
    wheatMesh = null;
  }

  // ------------------------------------------------------- plains planting
  const grassEntries = [];
  const flowerEntries = [];
  const plainsTarget = Math.round(360 * areaScale * landCover * 3);
  for (let attempts = 0; attempts < plainsTarget * 4 && grassEntries.length < plainsTarget; attempts += 1) {
    const x = x0 + rng() * (x1 - x0);
    const z = z0 + rng() * (z1 - z0);
    const weights = biomeManager.weightsAt(z, tempWeights);
    if (weights.plains < 0.1) continue;
    if (isBlocked(x, z, avoidCircles, 10.8)) continue;
    const y = heightAt(x, z);
    if (rng() < weights.plains * 1.15) {
      tempColor.setHSL(0.27 + (rng() - 0.5) * 0.03, 0.5 + rng() * 0.18, 0.26 + rng() * 0.15);
      grassEntries.push({
        x,
        y,
        z,
        ry: rng() * Math.PI * 2,
        scale: 0.75 + rng() * 0.85,
        color: tempColor.clone(),
      });
    }
    if (flowerEntries.length < 90 * areaScale && rng() < weights.plains * 0.35) {
      tempColor.setHSL(rng() < 0.5 ? 0.11 : 0.83, 0.35 + rng() * 0.3, 0.75 + rng() * 0.15);
      flowerEntries.push({
        x: x + (rng() - 0.5) * 2,
        y: heightAt(x, z),
        z: z + (rng() - 0.5) * 2,
        ry: rng() * Math.PI * 2,
        scale: 0.7 + rng() * 0.8,
        color: tempColor.clone(),
      });
    }
  }
  addInstances(group, assets.grass, grassEntries);
  addInstances(group, assets.flower, flowerEntries);

  // ---------------------------------------------------------------- desert
  // The high desert is meant to read as empty: a thorn every few hundred square
  // metres, not a scrubland. The old targets (34 thorns and 80 tufts per 64 m
  // tile near the road) made the roadside look planted.
  const thornEntries = [];
  const thornTarget = Math.round(14 * areaScale * landCover * 3);
  for (let attempts = 0; attempts < thornTarget * 6 && thornEntries.length < thornTarget; attempts += 1) {
    const x = x0 + rng() * (x1 - x0);
    const z = z0 + rng() * (z1 - z0);
    const weights = biomeManager.weightsAt(z, tempWeights);
    if (weights.desert < 0.2 || rng() > weights.desert * 1.08) continue;
    if (isBlocked(x, z, avoidCircles, 11.2)) continue;
    const cluster = rng() < 0.3 ? 1 + Math.floor(rng() * 3) : 1;
    for (let c = 0; c < cluster && thornEntries.length < thornTarget; c += 1) {
      const ox = x + (rng() - 0.5) * 1.9;
      const oz = z + (rng() - 0.5) * 1.9;
      if (isBlocked(ox, oz, avoidCircles, 11.2)) continue;
      const scale = 0.62 + rng() * 0.72;
      tempColor.setHSL(0.14 + (rng() - 0.5) * 0.035, 0.18 + rng() * 0.18, 0.85 + rng() * 0.15);
      thornEntries.push({
        x: ox,
        y: heightAt(ox, oz),
        z: oz,
        ry: rng() * Math.PI * 2,
        rx: (rng() - 0.5) * 0.08,
        scale,
        sy: scale * (0.8 + rng() * 0.33),
        color: tempColor.clone(),
      });
    }
  }
  addInstances(group, assets.thorn, thornEntries);

  const desertGrass = [];
  const desertGrassTarget = Math.round(26 * areaScale * landCover * 3);
  for (let attempts = 0; attempts < desertGrassTarget * 5 && desertGrass.length < desertGrassTarget; attempts += 1) {
    const x = x0 + rng() * (x1 - x0);
    const z = z0 + rng() * (z1 - z0);
    const weights = biomeManager.weightsAt(z, tempWeights);
    if (weights.desert < 0.15 || rng() > weights.desert * 0.55) continue;
    if (isBlocked(x, z, avoidCircles, 10.8)) continue;
    tempColor.setHSL(0.1, 0.2, 0.64 + rng() * 0.2);
    desertGrass.push({
      x,
      y: heightAt(x, z),
      z,
      ry: rng() * Math.PI * 2,
      scale: 0.65 + rng() * 0.7,
      color: tempColor.clone(),
    });
  }
  addInstances(group, assets.dryGrass, desertGrass);

  // ------------------------------------------------------------------ snow
  const rocks = [];
  const rockTarget = Math.round(18 * areaScale * landCover * 3);
  for (let attempts = 0; attempts < rockTarget * 6 && rocks.length < rockTarget; attempts += 1) {
    const x = x0 + rng() * (x1 - x0);
    const z = z0 + rng() * (z1 - z0);
    const weights = biomeManager.weightsAt(z, tempWeights);
    if (weights.desert + weights.snow < 0.2) continue;
    if (isBlocked(x, z, avoidCircles, 11.0)) continue;
    const desert = weights.desert > weights.snow;
    tempColor.setRGB(
      desert ? 0.46 + rng() * 0.14 : 0.58 + rng() * 0.16,
      desert ? 0.37 + rng() * 0.1 : 0.64 + rng() * 0.12,
      desert ? 0.26 + rng() * 0.08 : 0.7 + rng() * 0.1,
    );
    rocks.push({
      x,
      y: heightAt(x, z) + 0.02,
      z,
      ry: rng() * Math.PI * 2,
      rx: (rng() - 0.5) * 0.4,
      scale: 0.15 + rng() * 0.65,
      sy: 0.18 + rng() * 0.5,
      color: tempColor.clone(),
    });
  }
  addInstances(group, assets.rock, rocks);

  // ------------------------------------------------------------------ snow
  // Pines are laid out by a forest mask rather than by a flat probability: a
  // slow noise field decides where the woods are, so the snowfield gets dense
  // stands, thinning slopes and open bowls instead of an even sprinkle.
  const pines = [];
  const pineTarget = Math.round(46 * areaScale * landCover * 3);
  for (let attempts = 0; attempts < pineTarget * 6 && pines.length < pineTarget; attempts += 1) {
    const x = x0 + rng() * (x1 - x0);
    const z = z0 + rng() * (z1 - z0);
    const weights = biomeManager.weightsAt(z, tempWeights);
    if (weights.snow < 0.18) continue;
    const woods = perlinFbm2D(x * 0.0075 + 11.3, z * 0.0075 - 4.1, 3, 7741);
    const grove = woods + (rng() - 0.5) * 0.42;
    if (grove < 0.06) continue;
    if (rng() > weights.snow * (0.35 + grove * 1.25)) continue;
    if (isBlocked(x, z, avoidCircles, 12.0)) continue;
    const scale = 0.62 + rng() * 0.5 + grove * 0.22;
    tempColor.setHSL(0.33, 0.06 + rng() * 0.06, 0.92 + rng() * 0.08);
    pines.push({
      x,
      y: heightAt(x, z) - 0.05,
      z,
      ry: rng() * Math.PI * 2,
      scale,
      color: tempColor.clone(),
      collide: 0.5 * scale,
    });
  }
  addInstances(group, assets.pine, pines, { castShadow: quality !== 'low' });

  // The prairie keeps a handful of trees: rare enough to be a landmark, common
  // enough that a long walk is not a lawn.
  const leafy = [];
  const leafyTarget = Math.round(4 * areaScale * landCover * 3);
  for (let attempts = 0; attempts < leafyTarget * 8 && leafy.length < leafyTarget; attempts += 1) {
    const x = x0 + rng() * (x1 - x0);
    const z = z0 + rng() * (z1 - z0);
    const weights = biomeManager.weightsAt(z, tempWeights);
    if (weights.plains < 0.15 || rng() > weights.plains * 0.32) continue;
    if (isBlocked(x, z, avoidCircles, 11.0)) continue;
    const scale = 0.8 + rng() * 0.7;
    tempColor.setHSL(0.24 + rng() * 0.04, 0.2 + rng() * 0.14, 0.55 + rng() * 0.18);
    leafy.push({
      x,
      y: heightAt(x, z) - 0.05,
      z,
      ry: rng() * Math.PI * 2,
      scale,
      color: tempColor.clone(),
      collide: 0.42 * scale,
    });
  }
  addInstances(group, assets.leafy, leafy, { castShadow: quality !== 'low' });

  const snowGrass = [];
  const snowGrassTarget = Math.round(48 * areaScale * landCover * 3);
  for (let attempts = 0; attempts < snowGrassTarget * 6 && snowGrass.length < snowGrassTarget; attempts += 1) {
    const x = x0 + rng() * (x1 - x0);
    const z = z0 + rng() * (z1 - z0);
    const weights = biomeManager.weightsAt(z, tempWeights);
    if (weights.snow < 0.18 || rng() > weights.snow * 0.45) continue;
    if (isBlocked(x, z, avoidCircles, 10.8)) continue;
    tempColor.setHSL(0.1, 0.08, 0.68 + rng() * 0.18);
    snowGrass.push({
      x,
      y: heightAt(x, z),
      z,
      ry: rng() * Math.PI * 2,
      scale: 0.5 + rng() * 0.5,
      color: tempColor.clone(),
    });
  }
  addInstances(group, assets.dryGrass, snowGrass);

  group.userData.stats = {
    wheat: wheatFilled,
    grass: grassEntries.length,
    flowers: flowerEntries.length,
    thorn: thornEntries.length,
    pines: pines.length,
    leafy: leafy.length,
  };
  // Trunks are solid: the walker and the car both stop at a tree. Only the big
  // ones are listed, so a sapling does not become an invisible post.
  const colliders = [];
  for (const tree of pines) colliders.push({ x: tree.x, z: tree.z, radius: tree.collide });
  for (const tree of leafy) colliders.push({ x: tree.x, z: tree.z, radius: tree.collide });
  group.userData.colliders = colliders;
  return group;
}

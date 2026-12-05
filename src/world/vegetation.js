import { BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DodecahedronGeometry, DoubleSide, Float32BufferAttribute, Group, IcosahedronGeometry, InstancedMesh, Matrix4, MeshStandardMaterial, Object3D, Quaternion, StaticDrawUsage, TetrahedronGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TILE_SIZE } from '../core/constants.js';
import { mulberry32 } from '../core/random.js';
import { roadX } from './road.js';

const tempWeights = { wheat: 0, desert: 0, snow: 0, plains: 0 };
const tempObject = new Object3D();
const tempColor = new Color();

// Wheat is laid out on a grid rather than by rejection sampling: a tile either
// gets a stalk every WHEAT_CELL metres or it does not, and the field reads as
// solid instead of merely speckled. The cell is small enough that neighbouring
// clumps overlap once they are bent by the wind.
const WHEAT_CELL = 1.15;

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

function buildBladeGeometry({ blades, height, spread, width, bend, baseColor, tipColor, seed, levels = 4 }) {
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
      const widthHere = width * (1 - t * 0.9);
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

function buildPineGeometry() {
  const parts = [];
  const trunkBase = new CylinderGeometry(0.16, 0.24, 1.9, 6);
  trunkBase.translate(0, 0.95, 0);
  const trunk = trunkBase.index ? trunkBase.toNonIndexed() : trunkBase;
  if (trunk !== trunkBase) trunkBase.dispose();
  assignColor(trunk, new Color(0x594633));
  parts.push(trunk);

  const layers = [
    { y: 1.55, radius: 1.25, height: 1.9, color: 0x37523a },
    { y: 2.65, radius: 0.98, height: 1.65, color: 0x436044 },
    { y: 3.6, radius: 0.7, height: 1.5, color: 0x516d50 },
  ];
  for (const layer of layers) {
    const coneBase = new ConeGeometry(layer.radius, layer.height, 7);
    coneBase.translate(0, layer.y + layer.height * 0.35, 0);
    const cone = coneBase.index ? coneBase.toNonIndexed() : coneBase;
    if (cone !== coneBase) coneBase.dispose();
    assignColor(cone, new Color(layer.color));
    parts.push(cone);
  }
  const capBase = new ConeGeometry(0.45, 0.85, 7);
  capBase.translate(0, 4.55, 0);
  const snowCap = capBase.index ? capBase.toNonIndexed() : capBase;
  if (snowCap !== capBase) capBase.dispose();
  assignColor(snowCap, new Color(0xe2e8e5));
  parts.push(snowCap);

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

export function createVegetationAssets(windUniform) {
  // A wheat clump is deliberately wide: at one clump per 1.25 m the field needs
  // the clumps to touch, not to look like isolated tufts on bare soil.
  const wheatGeometry = buildBladeGeometry({
    blades: 12,
    levels: 3,
    // Waist-high, not shoulder-high: the eye sits at 1.72 m, so a 1.04 m stalk
    // with a little variation puts the tips just above the belt.
    height: 1.04,
    spread: 1.28,
    width: 0.12,
    bend: 0.2,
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
    wheat: { geometry: wheatGeometry, material: wheatMaterial },
    grass: { geometry: grassGeometry, material: grassMaterial },
    dryGrass: { geometry: dryGrassGeometry, material: dryGrassMaterial },
    flower: { geometry: flowerGeometry, material: flowerMaterial },
    pine: { geometry: pineGeometry, material: pineMaterial },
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
    if (entry.color) mesh.setColorAt(index, entry.color);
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
  const wheatEntries = [];
  const wheatHere = Math.max(
    biomeManager.weightsAt(z0, tempWeights).wheat,
    biomeManager.weightsAt(z0 + (z1 - z0) / 2, tempWeights).wheat,
    biomeManager.weightsAt(z1, tempWeights).wheat,
  );
  if (wheatHere > 0.05) {
    const columns = Math.max(1, Math.round((x1 - x0) / WHEAT_CELL));
    const rows = Math.max(1, Math.round((z1 - z0) / WHEAT_CELL));
    const stepX = (x1 - x0) / columns;
    const stepZ = (z1 - z0) / rows;
    for (let row = 0; row < rows; row += 1) {
      // The biome mix only changes along Z, and slowly; ask once per row instead
      // of once per stalk, which is most of the boot-time cost of a big field.
      const rowZ = z0 + (row + 0.5) * stepZ;
      const rowWheat = biomeManager.weightsAt(rowZ, tempWeights).wheat;
      if (rowWheat < 0.12) continue;
      for (let col = 0; col < columns; col += 1) {
        const z = rowZ + (rng() - 0.5) * stepZ * 0.9;
        const x = x0 + (col + 0.5) * stepX + (rng() - 0.5) * stepX * 0.9;
        if (rng() > rowWheat) continue;
        if (isBlocked(x, z, avoidCircles, 10.8)) continue;
        const y = heightAt(x, z);
        tempColor.setHSL(0.115 + (rng() - 0.5) * 0.025, 0.44 + rng() * 0.2, 0.5 + rng() * 0.16);
        wheatEntries.push({
          x,
          y,
          z,
          ry: rng() * Math.PI * 2,
          scale: 0.9 + rng() * 0.16,
          color: tempColor.clone(),
        });
      }
    }
  }
  addInstances(group, assets.wheat, wheatEntries);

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
      tempColor.setHSL(0.22 + (rng() - 0.5) * 0.03, 0.34 + rng() * 0.16, 0.38 + rng() * 0.18);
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
  const thornEntries = [];
  const thornTarget = Math.round(34 * areaScale * landCover * 3);
  for (let attempts = 0; attempts < thornTarget * 6 && thornEntries.length < thornTarget; attempts += 1) {
    const x = x0 + rng() * (x1 - x0);
    const z = z0 + rng() * (z1 - z0);
    const weights = biomeManager.weightsAt(z, tempWeights);
    if (weights.desert < 0.2 || rng() > weights.desert * 1.08) continue;
    if (isBlocked(x, z, avoidCircles, 11.2)) continue;
    const cluster = rng() < 0.45 ? 1 + Math.floor(rng() * 3) : 1;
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
  const desertGrassTarget = Math.round(80 * areaScale * landCover * 3);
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

  const pines = [];
  const pineTarget = Math.round(34 * areaScale * landCover * 3);
  for (let attempts = 0; attempts < pineTarget * 6 && pines.length < pineTarget; attempts += 1) {
    const x = x0 + rng() * (x1 - x0);
    const z = z0 + rng() * (z1 - z0);
    const weights = biomeManager.weightsAt(z, tempWeights);
    if (weights.snow < 0.18 || rng() > weights.snow * 0.92) continue;
    if (isBlocked(x, z, avoidCircles, 13.0)) continue;
    const scale = 0.65 + rng() * 0.75;
    tempColor.setHSL(0.33, 0.06 + rng() * 0.06, 0.92 + rng() * 0.08);
    pines.push({
      x,
      y: heightAt(x, z) - 0.05,
      z,
      ry: rng() * Math.PI * 2,
      scale,
      color: tempColor.clone(),
    });
  }
  addInstances(group, assets.pine, pines, { castShadow: true });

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
    wheat: wheatEntries.length,
    grass: grassEntries.length,
    flowers: flowerEntries.length,
    thorn: thornEntries.length,
    pines: pines.length,
  };
  return group;
}

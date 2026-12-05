import { Group } from 'three';
import {
  CHUNK_LENGTH,
  CHUNK_RADIUS,
  ROAD_HALF,
  ROAD_SHOULDER,
  TILE_RADIUS,
  TILE_SIZE,
  TUNNEL_HALF,
} from '../core/constants.js';
import { fbm2D, lerp, perlinFbm2D, smoothstep } from '../core/noise.js';
import { hashInt, mulberry32 } from '../core/random.js';
import { BiomeManager } from './biomes.js';
import { createMaterials } from './materials.js';
import { createTerrainChunk } from './terrain.js';
import { buildRoadChunk as buildRoadRibbon, roadAngle, roadX, roadY } from './road.js';
import { buildRoadsideFurniture } from './roadside.js';
import { buildFarmstead } from './houses.js';
import { buildSignpost, makeSignSite } from './signs.js';
import { buildVegetation, createVegetationAssets } from './vegetation.js';
import { Landform, PORTAL_CAP, PORTAL_CUT_HALF, PORTAL_INNER, PORTAL_OUTER, setActiveLandform } from './landform.js';
import { buildStructures } from './structures.js';

const tempWeights = { wheat: 0, desert: 0, snow: 0, plains: 0 };

/** Point in a rotated rectangle's own frame (the inverse of the road's Y rotation). */
function localOf(rect, x, z) {
  const cos = Math.cos(rect.rotation);
  const sin = Math.sin(rect.rotation);
  const dx = x - rect.x;
  const dz = z - rect.z;
  return { x: dx * cos - dz * sin, z: dx * sin + dz * cos };
}

export class World {
  constructor(scene, seed, { onProgress } = {}) {
    this.scene = scene;
    this.seed = seed >>> 0;
    this.onProgress = onProgress;
    this.biomes = new BiomeManager(this.seed);
    this.landform = new Landform(this.seed, this.biomes);
    setActiveLandform(this.landform);
    this.windUniform = { value: 0 };
    this.materials = createMaterials();
    this.vegetationAssets = createVegetationAssets(this.windUniform);
    // The land is a grid of square tiles; the road and everything that belongs
    // to it is a separate ribbon of z-chunks, so a walker can leave the road
    // sideways and the county simply keeps going.
    this.tiles = new Map();
    this.roadChunks = new Map();
    this.siteCache = new Map();
    this.signPlanCache = new Map();
    this.padCache = new Map();
    this.avoidCache = new Map();
    this.root = new Group();
    this.root.name = 'world';
    scene.add(this.root);
    this.startZ = 20;
    this.startX = roadX(this.startZ) + 1.5;
    this.markSharedAssets();
  }

  markSharedAssets() {
    for (const value of Object.values(this.materials)) {
      if (Array.isArray(value)) {
        value.forEach((material) => {
          material.userData.shared = true;
          if (material.map) material.map.userData.shared = true;
        });
      } else if (value?.isMaterial) {
        value.userData.shared = true;
        if (value.map) value.map.userData.shared = true;
      }
    }
    for (const asset of Object.values(this.vegetationAssets)) {
      asset.geometry.userData.shared = true;
      asset.material.userData.shared = true;
    }
  }

  // ---------------------------------------------------------------- terrain

  rawHeight(x, z) {
    const weights = this.biomes.weightsAt(z, tempWeights);
    const { wheat, desert, snow, plains } = weights;

    // Wheat country is dead flat: only a whisper of noise keeps the horizon
    // from looking like a rendered plane.
    let height = wheat * fbm2D(x * 0.018 + 3.3, z * 0.018 - 1.7, 2, this.seed + 17) * 0.13;
    height +=
      plains *
      (fbm2D(x * 0.009 + 2.1, z * 0.009 + 4.4, 3, this.seed + 61) * 1.1 +
        fbm2D(x * 0.035, z * 0.035, 2, this.seed + 613) * 0.28);
    height +=
      desert *
      (fbm2D(x * 0.0052 + 4.7, z * 0.0052 - 1.3, 4, this.seed + 71) * 3.4 +
        Math.sin(x * 0.041 + Math.sin(z * 0.018) * 4.4) * 0.6 +
        fbm2D(x * 0.013, z * 0.026, 3, this.seed + 301) * 1.5);

    if (snow > 0.001) {
      // Eight octaves of gradient noise, not the handful of sine-cut shoulders
      // this used to be. The old field repeated the plan's cross-section at the
      // same angle all the way across the county, which read as one long wall
      // per snow region; now the range has its own shape.
      const corridor = this.landform.groundAt(z);
      const fromRoad = Math.abs(x - roadX(z));
      const freedom = smoothstep(12, 82, fromRoad);
      const relief =
        perlinFbm2D(x * 0.0031, z * 0.0031, 8, this.seed + 911) * 17.5 +
        perlinFbm2D(x * 0.0135, z * 0.0135, 5, this.seed + 97) * 2.2;
      // The ridge itself swells and thins sideways, so the trunk of a tunnel
      // is never a straight embankment.
      const swell = 0.74 + 0.52 * (0.5 + 0.5 * perlinFbm2D(x * 0.0019 + 4.2, z * 0.0019 - 2.1, 6, this.seed + 411));
      const canyon = 0.82 + 0.36 * (0.5 + 0.5 * perlinFbm2D(x * 0.0026, z * 0.0026, 4, this.seed + 233));
      const shaped = corridor >= 0 ? corridor * swell : corridor * canyon;
      height += snow * (shaped * (1 - freedom) + relief * freedom);
    }
    return height;
  }

  roadAdjustedHeight(x, z) {
    return this.applyRoadCorridor(x, z, this.rawHeight(x, z));
  }

  /**
   * Cuts the highway into whatever is underneath it. On an ordinary stretch the
   * ground is pulled up (or carved down) to the deck; inside a tunnel the hill
   * is left standing and only the mouths are scooped out; under a bridge the
   * canyon is left alone.
   */
  applyRoadCorridor(x, z, height) {
    const section = this.landform.sectionAt(z);
    const deck = roadY(z);
    const distance = Math.abs(x - roadX(z));

    if (section && section.kind === 'tunnel') {
      const notch = this.landform.portalNotchAt(z, section);
      if (notch > 0.002) {
        const scoop = 1 - smoothstep(PORTAL_INNER, PORTAL_OUTER, distance);
        height = lerp(height, deck + PORTAL_CAP, scoop * notch);
      }
      return height;
    }

    const flatten = section && section.kind === 'bridge' ? 0 : 1 - smoothstep(7.0, 26.0, distance);
    if (flatten > 0) {
      height = lerp(height, deck - 0.12, flatten);
    }
    return height;
  }

  heightAt(x, z, pads = this.getPadsForZ(z)) {
    let height = this.rawHeight(x, z);
    let padWeight = 0;
    let padY = 0;
    for (const pad of pads) {
      const dx = x - pad.x;
      const dz = z - pad.z;
      const distance = Math.sqrt(dx * dx + dz * dz);
      if (distance > pad.radius * 1.45) continue;
      // A farmstead needs one flat yard, not a flat house on a hillside: the
      // core is dead level all the way out past the barn and the silo, and the
      // edge falls away over the last few metres.
      const weight = 1 - smoothstep(pad.radius * 0.72, pad.radius * 1.2, distance);
      if (weight > padWeight) {
        padWeight = weight;
        padY = pad.y;
      }
    }
    if (padWeight > 0.001) {
      height = lerp(height, padY, padWeight);
    }
    return this.applyRoadCorridor(x, z, height);
  }

  /** The highest walkable floor (porch, or a room) at a point, if any. */
  floorAt(x, z, fromY = null) {
    let best = null;
    for (const chunk of this.roadChunks.values()) {
      for (const floor of chunk.floors) {
        if (Math.abs(x - floor.x) > floor.reach || Math.abs(z - floor.z) > floor.reach) continue;
        const local = localOf(floor, x, z);
        if (Math.abs(local.x) > floor.hx || Math.abs(local.z) > floor.hz) continue;
        if (fromY !== null && Math.abs(fromY - floor.y) > 1.2) continue;
        if (best === null || floor.y > best) best = floor.y;
      }
    }
    return best;
  }

  /**
   * Height a walker stands on. `fromY` is the height they are coming from: a
   * deck is only the surface for somebody already up on it, otherwise the
   * gorge under a bridge and the mountain over a bore would both swallow a
   * walker passing beneath or above it.
   */
  surfaceHeight(x, z, fromY = null) {
    const deck = roadY(z);
    const onDeck = fromY === null || Math.abs(fromY - deck) < 1.25;
    const distance = Math.abs(x - roadX(z));
    if (onDeck && distance < ROAD_HALF + ROAD_SHOULDER) {
      const asphaltWeight = 1 - smoothstep(ROAD_HALF - 0.15, ROAD_HALF + 0.2, distance);
      return deck + lerp(0.07, 0.085, asphaltWeight);
    }
    const section = this.landform.sectionAt(z);
    if (onDeck && section && section.kind === 'tunnel' && distance < TUNNEL_HALF) {
      return deck + 0.07;
    }
    const floor = this.floorAt(x, z, fromY);
    if (floor !== null) return floor;
    return this.heightAt(x, z);
  }

  getSectionAt(z) {
    return this.landform.sectionAt(z);
  }

  portalCutsForChunk(index) {
    const portals = this.landform.portalsForChunk(index);
    if (!portals.length) return null;
    return (x, z) => {
      for (const portal of portals) {
        if (Math.abs(z - portal.z) > 1.4) continue;
        if (Math.abs(x - roadX(z)) < PORTAL_CUT_HALF) return true;
      }
      return false;
    };
  }

  // ------------------------------------------------------------------ sites

  /** True where a building would be ridiculous: on a bridge, in a bore, or on a cliff. */
  isBuildableSpot(x, z) {
    if (this.landform.sectionAt(z)) return false;
    // No pads here: getPads depends on getSites, and this runs inside it.
    const height = this.heightAt(x, z, []);
    if (Math.abs(height - roadY(z)) > 14) return false;
    const grade = Math.max(
      Math.abs(this.heightAt(x + 4, z, []) - height),
      Math.abs(this.heightAt(x, z + 4, []) - height),
    ) / 4;
    return grade < 0.26;
  }

  getSites(index) {
    if (this.siteCache.has(index)) return this.siteCache.get(index);
    const rng = mulberry32(hashInt(this.seed, index, 0x71a4d));
    const z0 = index * CHUNK_LENGTH;
    const sites = [];

    const makeSite = (side, z, offset, style, options = {}) => {
      const x = roadX(z) + side * offset;
      const y = this.roadAdjustedHeight(x, z);
      const jitter = (rng() - 0.5) * 0.18;
      return {
        x,
        z,
        y,
        side,
        offset,
        style,
        roofStyle: Math.floor(rng() * 5),
        rotation: (side < 0 ? Math.PI / 2 : -Math.PI / 2) + roadAngle(z) + jitter,
        seed: hashInt(this.seed, index, Math.floor(z * 10 + side * 31)),
        barn: options.barn ?? rng() < 0.48,
        silo: options.silo ?? rng() < 0.52,
        radius: 15.5,
        index,
      };
    };

    if (index === 0) {
      // The opening view is hand-composed, the rest of the county is not.
      sites.push(makeSite(-1, 50, 23.0, 5, { barn: true, silo: true }));
      sites.push(makeSite(1, 82, 23.5, 2, { barn: false, silo: true }));
    } else {
      for (const side of [-1, 1]) {
        const chance = 0.42;
        if (rng() > chance) continue;
        const z = z0 + 13 + rng() * (CHUNK_LENGTH - 26);
        const offset = 22.5 + rng() * 9.5;
        if (!this.isBuildableSpot(roadX(z) + side * offset, z)) continue;
        const style = Math.floor(rng() * 6);
        sites.push(makeSite(side, z, offset, style));
      }
    }
    this.siteCache.set(index, sites);
    return sites;
  }

  getSignPlans(index) {
    if (this.signPlanCache.has(index)) return this.signPlanCache.get(index);
    const z0 = index * CHUNK_LENGTH;
    const rng = mulberry32(hashInt(this.seed, index, 0x51c4));
    const sites = this.getSites(index);
    const plans = [];

    const tryAdd = (z, side, forcedPhrase = null) => {
      const x = roadX(z) + side * 9.3;
      if (this.landform.sectionAt(z)) return false;
      if (side > 0) {
        // a small variation keeps signs from looking machine-planted
        z += (rng() - 0.5) * 1.2;
      }
      for (const site of sites) {
        const dx = x - site.x;
        const dz = z - site.z;
        if (dx * dx + dz * dz < 100) return false;
      }
      const site = makeSignSite({ x, z, y: 0, side, seed: hashInt(this.seed, index, Math.floor(z * 17)) });
      if (forcedPhrase !== null) {
        site.phrase = forcedPhrase.phrase;
        site.subtitle = forcedPhrase.subtitle;
      }
      plans.push(site);
      return true;
    };

    if (index === 0) {
      tryAdd(48.5, 1, { phrase: '风从麦田来', subtitle: 'WHEATFIELD COUNTY · ROUTE 12' });
    }
    if (index !== 0 && rng() < 0.86) {
      const side = rng() < 0.5 ? -1 : 1;
      const z = z0 + 12 + rng() * (CHUNK_LENGTH - 24);
      tryAdd(z, side);
      if (rng() < 0.16) {
        tryAdd(z0 + 18 + rng() * (CHUNK_LENGTH - 36), -side);
      }
    }
    this.signPlanCache.set(index, plans);
    return plans;
  }

  getPads(index) {
    if (this.padCache.has(index)) return this.padCache.get(index);
    const pads = [];
    for (let offset = -1; offset <= 1; offset += 1) {
      for (const site of this.getSites(index + offset)) {
        pads.push({ x: site.x, z: site.z, y: site.y, radius: site.radius });
      }
    }
    this.padCache.set(index, pads);
    return pads;
  }

  getPadsForZ(z) {
    return this.getPads(Math.floor(z / CHUNK_LENGTH));
  }

  /** Houses and signs a planting pass must keep clear of. */
  getAvoidCircles(index) {
    if (this.avoidCache.has(index)) return this.avoidCache.get(index);
    const circles = [];
    for (let i = index - 1; i <= index + 1; i += 1) {
      for (const site of this.getSites(i)) {
        circles.push({ x: site.x, z: site.z, radius: 13.5 });
      }
      for (const plan of this.getSignPlans(i)) {
        circles.push({ x: plan.x, z: plan.z, radius: 2.4 });
      }
    }
    this.avoidCache.set(index, circles);
    return circles;
  }

  getSpawn() {
    return {
      x: this.startX,
      z: this.startZ,
      y: this.surfaceHeight(this.startX, this.startZ),
      yaw: Math.PI,
      biome: this.biomes.dominantAt(this.startZ),
    };
  }

  // ------------------------------------------------------------ road ribbon

  buildRoadChunk(index) {
    if (this.roadChunks.has(index)) return this.roadChunks.get(index);
    const z0 = index * CHUNK_LENGTH;
    const z1 = z0 + CHUNK_LENGTH;
    const pads = this.getPads(index);
    const group = new Group();
    group.name = `road-${index}`;
    const colliders = [];
    const signs = [];
    const floors = [];
    const addCollider = (collider) => colliders.push(collider);
    const addFloor = (floor) => floors.push({ ...floor, reach: Math.hypot(floor.hx, floor.hz) + 1 });

    // Road first. The terrain is sampled after it, houses are set back from
    // it, and every other feature treats it as an exclusion zone.
    group.add(buildRoadRibbon(z0, z1, this.materials));

    const heightAt = (x, z) => this.heightAt(x, z, pads);
    group.add(
      buildStructures({
        features: this.landform.featuresOwnedBy(index),
        materials: this.materials,
        addCollider,
        addFloor,
        heightAt,
      }),
    );

    const avoidCircles = [];
    const roadside = buildRoadsideFurniture({
      z0,
      z1,
      seed: hashInt(this.seed, index, 11),
      heightAt,
      materials: this.materials,
      addCollider,
      avoidCircles,
      isStructure: (z) => this.landform.sectionAt(z) !== null,
    });
    group.add(roadside);

    for (const site of this.getSites(index)) {
      const houseGroup = buildFarmstead(site, this.materials, addCollider, addFloor);
      group.add(houseGroup);
    }

    const signPlans = this.getSignPlans(index);
    for (const plan of signPlans) {
      plan.y = heightAt(plan.x, plan.z);
      const signGroup = buildSignpost(plan, this.materials, addCollider);
      group.add(signGroup);
      signs.push({
        x: plan.x,
        z: plan.z,
        y: plan.y,
        side: plan.side,
        phrase: plan.phrase,
        subtitle: plan.subtitle,
        worldKey: plan.worldKey,
        group: signGroup,
      });
    }

    this.root.add(group);
    const chunk = {
      index,
      group,
      colliders,
      signs,
      floors,
      sites: this.getSites(index),
      structures: this.landform.featuresOwnedBy(index).map((f) => ({ kind: f.kind, z0: f.z0, z1: f.z1 })),
    };
    this.roadChunks.set(index, chunk);
    return chunk;
  }

  disposeRoadChunk(chunk) {
    disposeGroup(this.root, chunk.group);
    this.roadChunks.delete(chunk.index);
  }

  // ------------------------------------------------------------------- land

  buildTile(tx, tz) {
    const key = `${tx},${tz}`;
    const existing = this.tiles.get(key);
    if (existing) return existing;
    const x0 = tx * TILE_SIZE;
    const x1 = x0 + TILE_SIZE;
    const z0 = tz * CHUNK_LENGTH;
    const z1 = z0 + CHUNK_LENGTH;
    const pads = this.getPads(tz);
    const group = new Group();
    group.name = `tile-${key}`;

    const heightAt = (x, z) => this.heightAt(x, z, pads);
    const terrain = createTerrainChunk({
      x0,
      x1,
      z0,
      z1,
      biomeManager: this.biomes,
      seed: this.seed,
      heightAt,
      material: this.materials.terrain,
      cutTest: this.portalCutsForChunk(tz),
    });
    group.add(terrain.mesh);

    const vegetation = buildVegetation({
      x0,
      x1,
      z0,
      z1,
      seed: hashInt(this.seed ^ 0x9e37, tx * 73856093 ^ tz * 19349663, 0x51f),
      biomeManager: this.biomes,
      heightAt: terrain.heightAt,
      avoidCircles: this.getAvoidCircles(tz),
      assets: this.vegetationAssets,
    });
    group.add(vegetation);

    this.root.add(group);
    const tile = { key, tx, tz, group, stats: vegetation.userData.stats };
    this.tiles.set(key, tile);
    return tile;
  }

  disposeTile(tile) {
    disposeGroup(this.root, tile.group);
    this.tiles.delete(tile.key);
  }

  // --------------------------------------------------------------- streaming

  loadInitialAround(startZ) {
    const centerX = Math.floor(this.startX / TILE_SIZE);
    const centerZ = Math.floor(startZ / CHUNK_LENGTH);
    const work = [];
    for (let dz = -CHUNK_RADIUS; dz <= CHUNK_RADIUS; dz += 1) {
      for (let dx = -TILE_RADIUS; dx <= TILE_RADIUS; dx += 1) {
        work.push({ dx, dz });
      }
    }
    work.sort((a, b) => a.dx * a.dx + a.dz * a.dz - (b.dx * b.dx + b.dz * b.dz));
    const roadCount = CHUNK_RADIUS * 2 + 1;
    let done = 0;
    for (let dz = -CHUNK_RADIUS; dz <= CHUNK_RADIUS; dz += 1) {
      this.buildRoadChunk(centerZ + dz);
      done += 1;
    }
    for (const { dx, dz } of work) {
      this.buildTile(centerX + dx, centerZ + dz);
      done += 1;
      if (this.onProgress) this.onProgress(done / (work.length + roadCount));
    }
  }

  /** Streams tiles and road chunks around the walker; nothing is ever a wall. */
  update(playerX, playerZ) {
    const centerX = Math.floor(playerX / TILE_SIZE);
    const centerZ = Math.floor(playerZ / CHUNK_LENGTH);

    // Road chunks carry collision and buildings, so they are never skipped;
    // they are just built a couple per frame after a teleport.
    let builtRoad = 0;
    for (let dz = -CHUNK_RADIUS; dz <= CHUNK_RADIUS && builtRoad < 2; dz += 1) {
      if (!this.roadChunks.has(centerZ + dz)) {
        this.buildRoadChunk(centerZ + dz);
        builtRoad += 1;
      }
    }

    const missing = [];
    for (let dz = -CHUNK_RADIUS; dz <= CHUNK_RADIUS; dz += 1) {
      for (let dx = -TILE_RADIUS; dx <= TILE_RADIUS; dx += 1) {
        const tx = centerX + dx;
        const tz = centerZ + dz;
        if (!this.tiles.has(`${tx},${tz}`)) missing.push({ tx, tz, d: dx * dx + dz * dz });
      }
    }
    if (missing.length) {
      missing.sort((a, b) => a.d - b.d);
      // A small budget: crossing a tile boundary should never drop a frame.
      const budget = 2;
      for (let i = 0; i < Math.min(budget, missing.length); i += 1) {
        this.buildTile(missing[i].tx, missing[i].tz);
      }
    }

    for (const [index, chunk] of this.roadChunks) {
      if (Math.abs(index - centerZ) > CHUNK_RADIUS + 1) this.disposeRoadChunk(chunk);
    }
    for (const [key, tile] of this.tiles) {
      if (Math.abs(tile.tx - centerX) > TILE_RADIUS + 1 || Math.abs(tile.tz - centerZ) > CHUNK_RADIUS + 1) {
        this.disposeTile(tile);
      }
    }
  }

  updateTime(time) {
    this.windUniform.value = time;
  }

  getNearestSign(position, maxDistance = 5.5) {
    let best = null;
    let bestDistance = maxDistance;
    for (const chunk of this.roadChunks.values()) {
      for (const sign of chunk.signs) {
        const dx = position.x - sign.x;
        const dz = position.z - sign.z;
        const distance = Math.hypot(dx, dz);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = sign;
        }
      }
    }
    return best;
  }

  getCollidersNear(position, radius = 10) {
    const result = [];
    for (const chunk of this.roadChunks.values()) {
      for (const collider of chunk.colliders) {
        const reach = collider.radius ?? Math.hypot(collider.hx ?? 0, collider.hz ?? 0);
        if (Math.abs(collider.x - position.x) < radius + reach && Math.abs(collider.z - position.z) < radius + reach) {
          result.push(collider);
        }
      }
    }
    return result;
  }

  getBiomeWeights(z) {
    return this.biomes.weightsAt(z);
  }

  getDominantBiome(z) {
    return this.biomes.dominantAt(z);
  }

  getRoadContext(z) {
    return { x: roadX(z), y: roadY(z), angle: roadAngle(z) };
  }

  get loadedTiles() {
    return this.tiles.size;
  }
}

function disposeGroup(root, group) {
  root.remove(group);
  group.traverse((object) => {
    if (object.isInstancedMesh) object.dispose();
    if (object.geometry && !object.geometry.userData.shared && !object.isInstancedMesh) {
      object.geometry.dispose();
    }
    if (object.material) {
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => {
        if (!material.userData.shared) material.dispose();
      });
    }
  });
}

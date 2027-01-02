import { Group } from 'three';
import {
  CHUNK_LENGTH,
  CHUNK_RADIUS,
  ROAD_HALF,
  ROAD_SHOULDER,
  TILE_RADIUS,
  TILE_SIZE,
  TUNNEL_CROWN,
  TUNNEL_HALF,
  STATION_SPACING,
  FUEL_RANGE,
  VEHICLE_SPACING,
} from '../core/constants.js';
import { fbm2D, lerp, perlinFbm2D, smoothstep } from '../core/noise.js';
import { hash01, hashInt, mulberry32 } from '../core/random.js';
import { BiomeManager } from './biomes.js';
import { createMaterials } from './materials.js';
import { createTerrainChunk } from './terrain.js';
import { buildRoadChunk as buildRoadRibbon, roadAngle, roadX, roadY } from './road.js';
import { buildRoadsideFurniture } from './roadside.js';
import { mergeStaticMeshes } from './meshkit.js';
import { buildFarmstead, houseInterior } from './houses.js';
import { buildSignpost, makeSignSite } from './signs.js';
import { buildStation, buildVehicle, CAR_BOX, pumpPoints } from './vehicles.js';
import { SIGN_CONFIG } from './phrases.js';
import { buildVegetation, createVegetationAssets, resolveWheatParams } from './vegetation.js';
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
  constructor(scene, seed, { onProgress, quality = 'high', wheatMode = 'balanced', wheatParams = null } = {}) {
    this.scene = scene;
    this.seed = seed >>> 0;
    this.onProgress = onProgress;
    this.biomes = new BiomeManager(this.seed);
    this.landform = new Landform(this.seed, this.biomes);
    setActiveLandform(this.landform);
    this.windUniform = { value: 0 };
    this.materials = createMaterials();
    this.quality = quality;
    // The wheat-density mode (experience / balanced / performance) and the
    // resolved params. The mode only governs how thick the field is; every
    // other renderer knob keeps its own device-based logic.
    this.wheatMode = wheatMode;
    this.wheatParams = wheatParams;
    // Opt-in: the terrain's own cast shadows, off because the shadow map crawls.
    this.terrainShadows = typeof location !== 'undefined'
      && new URLSearchParams(location.search).get('terrainShadows') === '1';
    // A little more reach on desktop: the extra ring of tiles is built after the
    // first frame, so the horizon never pops a new tile into view.
    this.tileRadius = quality === 'low' ? TILE_RADIUS : TILE_RADIUS + 1;
    this.vegetationAssets = createVegetationAssets(this.windUniform, quality, this.wheatParams);
    // The land is a grid of square tiles; the road and everything that belongs
    // to it is a separate ribbon of z-chunks, so a walker can leave the road
    // sideways and the county simply keeps going.
    this.tiles = new Map();
    this.roadChunks = new Map();
    // What has changed in this county (this seed), keyed by worldKey. Only
    // objects the walker altered go in here — everything else is left to the
    // generator. It is shared across everyone in the seed, so it is fetched
    // once at boot and written back when leaving.
    this.worldState = new Map();
    this.siteCache = new Map();
    this.signPlanCache = new Map();
    this.padCache = new Map();
    this.vehiclePlanCache = new Map();
    this.stationPlanCache = new Map();
    this.avoidCache = new Map();
    this.colliderScratch = [];
    // The streaming scan only changes work when the walker enters a new 64 m
    // cell, so the last cell is remembered and identical frames are skipped.
    this.streamCenterX = null;
    this.streamCenterZ = null;
    this.streamMissing = 0;
    // One reused biome-weight object for the per-frame hot path, so sampling
    // the current biome does not allocate a fresh {wheat,desert,snow,plains}
    // sixty times a second.
    this.frameWeights = { wheat: 0, desert: 0, snow: 0, plains: 0 };
    this.root = new Group();
    this.root.name = 'world';
    scene.add(this.root);
    // The first car in the county is the one that teaches the feature, so it is
    // given half a tank. Everything after it is chance.
    this.firstVehicleZ = this.findFirstVehicleZ();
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
    if (plains > 0.001) {
      // The prairie rolls the way the snowfield does, at about three quarters
      // of its height: a slow wash decides where the long swells sit, a ridged
      // field folds them, and finer octaves put grass-scale bumps on the
      // flanks. The road corridor still levels the last few metres either side
      // of the asphalt.
      const swell = perlinFbm2D(x * 0.0019 + 6.3, z * 0.0019 - 3.7, 5, this.seed + 2201);
      const folds = 1 - Math.abs(perlinFbm2D(x * 0.0026 + 2.9, z * 0.0026 - 1.4, 4, this.seed + 2301));
      // The relief fades in away from the carriageway, so the swells never end
      // in a wall of cut grass at the edge of the flattened corridor.
      const nearRoad = 0.34 + 0.66 * smoothstep(15, 120, Math.abs(x - roadX(z)));
      height +=
        plains *
        nearRoad *
        (swell * 31 +
          (folds - 0.45) * 23 +
          perlinFbm2D(x * 0.0075, z * 0.0075, 4, this.seed + 2401) * 6.0 +
          fbm2D(x * 0.031, z * 0.031, 3, this.seed + 613) * 1.0);
    }
    if (desert > 0.001) {
      // The high desert is not a pan: it gets the snowfield's recipe — a slow
      // wash, a ridged fold, fine detail — at nearly the same height, and keeps
      // its own wind ripples on top of it. The relief fades in away from the
      // carriageway so the dunes never end in a wall of cut sand at the edge of
      // the flattened corridor.
      const swell = perlinFbm2D(x * 0.0017 + 4.7, z * 0.0017 - 1.3, 6, this.seed + 71);
      const folds = 1 - Math.abs(perlinFbm2D(x * 0.0023 + 8.1, z * 0.0023 + 2.6, 5, this.seed + 3101));
      const detail = perlinFbm2D(x * 0.0034, z * 0.0034, 7, this.seed + 3201);
      const ripples = Math.sin(x * 0.041 + Math.sin(z * 0.018) * 4.4) * 0.6;
      const nearRoad = 0.42 + 0.58 * smoothstep(18, 150, Math.abs(x - roadX(z)));
      height +=
        desert *
        nearRoad *
        (swell * 38 +
          (folds - 0.45) * 33 +
          detail * 10.5 +
          ripples +
          fbm2D(x * 0.013, z * 0.026, 3, this.seed + 301) * 1.2);
    }

    if (snow > 0.001) {
      // The snowfield is mountains everywhere, not just where the road happens
      // to cross a ridge. A slow six-octave wash decides where the high country
      // sits, a ridged field (`1 - |noise|`) cuts peaks and saddles through it,
      // and eight octaves of ordinary gradient noise break up the slopes.
      const macro = perlinFbm2D(x * 0.0016 + 3.1, z * 0.0016 - 7.4, 6, this.seed + 1201);
      const ridges = 1 - Math.abs(perlinFbm2D(x * 0.0022 + 1.7, z * 0.0022 + 5.2, 5, this.seed + 1301));
      const relief =
        macro * 44 +
        (ridges - 0.45) * 38 +
        perlinFbm2D(x * 0.0031, z * 0.0031, 8, this.seed + 911) * 13 +
        perlinFbm2D(x * 0.0135, z * 0.0135, 5, this.seed + 97) * 3.1;

      // Only a stretch that actually carries a bridge or a tunnel hands the
      // road its planned cross-section; everywhere else the range is free. The
      // plan fades over 30 m beyond the last portal so this never ends in a
      // wall.
      const planWeight = this.landform.planWeightAt(z);
      let shaped = 0;
      if (planWeight > 0) {
        const corridor = this.landform.groundAt(z);
        // The ridge swells and thins sideways, so the trunk of a tunnel is
        // never a straight embankment.
        const swell = 0.74 + 0.52 * (0.5 + 0.5 * perlinFbm2D(x * 0.0019 + 4.2, z * 0.0019 - 2.1, 6, this.seed + 411));
        const canyon = 0.82 + 0.36 * (0.5 + 0.5 * perlinFbm2D(x * 0.0026, z * 0.0026, 4, this.seed + 233));
        shaped = corridor >= 0 ? corridor * swell : corridor * canyon;
      }
      const fromRoad = Math.abs(x - roadX(z));
      const corridorWeight = planWeight * (1 - smoothstep(9, 58, fromRoad));
      height += snow * (relief * (1 - corridorWeight) + shaped * corridorWeight);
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
    let padInner = 10;
    let padOuter = 18;
    for (const pad of pads) {
      const dx = x - pad.x;
      const dz = z - pad.z;
      const distance = Math.sqrt(dx * dx + dz * dz);
      if (distance > pad.radius * 1.45) continue;
      // A farmstead needs one flat yard, not a flat house on a hillside: the
      // core is dead level all the way out past the barn and the silo, and the
      // edge falls away over the last few metres. A filling station brings its
      // own core, because its forecourt is a rectangle rather than a circle.
      const core = pad.core ?? pad.radius * 0.72;
      const weight = 1 - smoothstep(core, pad.radius * 1.2, distance);
      if (weight > padWeight) {
        padWeight = weight;
        padY = pad.y;
        padInner = pad.maskInner ?? 10;
        padOuter = pad.maskOuter ?? 18;
      }
    }
    // The road corridor is cut first, then the yard is levelled on top of it.
    // Doing it the other way round let the corridor drag the far corners of a
    // farmyard back down towards the asphalt, which is what made a house near
    // the road look like it was floating.
    height = this.applyRoadCorridor(x, z, height);
    if (padWeight > 0.001) {
      // Keep the pad out of the carriageway: within `maskInner` metres of the
      // centreline the road wins. A filling station tucks its forecourt up to
      // the shoulder, so its mask starts at the asphalt edge instead of ten
      // metres out — that is what used to leave the front half of the slab
      // hanging over a slope.
      const mask = smoothstep(padInner, padOuter, Math.abs(x - roadX(z)));
      height = lerp(height, padY, padWeight * mask);
    }
    return height;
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

  /** Ground height from the drawn tile when it exists, from the formula before that. */
  groundHeight(x, z) {
    const tile = this.tiles.get(`${Math.floor(x / TILE_SIZE)},${Math.floor(z / CHUNK_LENGTH)}`);
    return tile && tile.heightAt ? tile.heightAt(x, z) : this.heightAt(x, z);
  }

  /**
   * Where the eye sits. On a deck, a porch or the forecourt the surface is
   * exact and must be used as-is; on bare terrain the smoother curve is used so
   * the horizon does not judder at every grid line.
   */
  eyeHeight(x, z, fromY) {
    const surface = this.surfaceHeight(x, z, fromY);
    // `surfaceHeight` returns `groundHeight` verbatim when nothing is standing
    // in the way (no deck, floor or kerb), so an identity check is exact: on
    // bare land the eye gets the curved surface, on anything built the eye gets
    // exactly what the feet get.
    if (surface !== this.groundHeight(x, z)) return surface;
    return this.cameraGroundHeight(x, z);
  }

  /**
   * The height the *camera* rides on: the same ground, curved instead of
   * faceted, so the eye does not change direction at every 2 m grid line.
   */
  cameraGroundHeight(x, z) {
    const tile = this.tiles.get(`${Math.floor(x / TILE_SIZE)},${Math.floor(z / CHUNK_LENGTH)}`);
    return tile && tile.smoothAt ? tile.smoothAt(x, z) : this.heightAt(x, z);
  }

  /**
   * Height a walker stands on. `fromY` is the height they are coming from: a
   * deck is only the surface for somebody already up on it, otherwise the
   * gorge under a bridge and the mountain over a bore would both swallow a
   * walker passing beneath or above it.
   */
  surfaceHeight(x, z, fromY = null) {
    const deck = roadY(z);
    const distance = Math.abs(x - roadX(z));
    const eye = fromY === null ? deck : fromY;
    const ground = this.groundHeight(x, z);

    // A ridge with a bore through it sits *on* the carriageway. The road is the
    // surface for somebody under that ridge (inside the bore) and for somebody
    // at deck level, but never for somebody walking on top of the mountain —
    // that was what teleported a walker down to the road when they stepped off
    // the portal roof.
    const buried = ground > deck + 2;
    // Inside a bore the walker is under the arch; anything above the arch is
    // somebody falling past the mouth or walking on the ridge, and must keep
    // falling until they hit the ground.
    const insideBore = buried && eye < deck + TUNNEL_CROWN - 0.3;
    const atDeck = !buried && (fromY === null || (eye > deck - 0.4 && eye < deck + 2.4));
    const onDeck = insideBore || atDeck;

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
    return ground;
  }

  getSectionAt(z) {
    return this.landform.sectionAt(z);
  }

  /** Everything roofed the camera is standing in: tunnel bore, house room. */
  shelterAround(x, z) {
    const bore = this.boreAround(x, z);
    const room = this.roomAround(x, z);
    return bore || room ? { bore, room } : null;
  }

  /**
   * The farmhouse room the camera is standing in, if any. Weather asks for it
   * so no flake falls through a roof.
   */
  roomAround(x, z) {
    for (const chunk of this.roadChunks.values()) {
      for (const site of chunk.sites) {
        if (Math.abs(x - site.x) > 9 || Math.abs(z - site.z) > 9) continue;
        const room = houseInterior(site);
        const local = localOf({ x: site.x, z: site.z, rotation: site.rotation }, x, z);
        if (Math.abs(local.x) > room.halfW || Math.abs(local.z) > room.halfD) continue;
        return {
          x: site.x,
          z: site.z,
          rotation: site.rotation,
          halfW: room.halfW,
          halfD: room.halfD,
          floor: site.y + room.floor,
          ceiling: site.y + room.ceiling,
        };
      }
    }
    return null;
  }

  /**
   * The bore the camera is in, about to enter, or looking into — or null.
   * Weather asks for this once a frame: a flake that drifts into the bore has
   * fallen through a mountain, and the tunnel should stay dry inside.
   */
  boreAround(x, z, range = 70) {
    for (const feature of this.landform.featuresNear(z, range)) {
      if (feature.kind !== 'tunnel') continue;
      if (z < feature.z0 - range || z > feature.z1 + range) continue;
      return {
        z0: feature.z0,
        z1: feature.z1,
        deck: roadY((feature.z0 + feature.z1) / 2),
        half: TUNNEL_HALF + 0.4,
        crown: TUNNEL_CROWN,
      };
    }
    return null;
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
    if (Math.abs(height - roadY(z)) > 12) return false;
    // Sample the footprint, not a four-metre probe: a farmyard needs a level
    // shelf, and a house that lands on a hillside looks like it is floating no
    // matter how carefully the pad is cut.
    let low = height;
    let high = height;
    for (const [dx, dz] of [[-6, -4], [6, -4], [-6, 4], [6, 4], [0, 5], [0, -5]]) {
      const h = this.heightAt(x + dx, z + dz, []);
      low = Math.min(low, h);
      high = Math.max(high, h);
    }
    if (high - low > 1.6) return false;
    const grade = Math.max(
      Math.abs(this.heightAt(x + 4, z, []) - height),
      Math.abs(this.heightAt(x, z + 4, []) - height),
    ) / 4;
    return grade < 0.12;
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
        // A farm every kilometre or so is a county; every few hundred metres is
        // a suburb. Sparser so the road reads as open country: roughly one farm
        // per two kilometres of shoulder.
        const chance = 0.13;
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

  /** The z of the first parked car south of the spawn, cached once. */
  findFirstVehicleZ() {
    for (let index = 1; index < 160; index += 1) {
      const z = this.spacedZ(index, VEHICLE_SPACING, 0x9a1);
      if (z === null) continue;
      if (this.landform.sectionAt(z)) continue;
      return Math.floor(z);
    }
    return -1;
  }

  /**
   * The z a spaced landmark falls at, if it lands inside this chunk.
   *
   * Landmarks are placed on a fixed grid of `spacing` metres with a seeded
   * jitter, not rolled per chunk: that is what makes "one every 4096 m" mean
   * what it says instead of "on average, sometimes twice in a row, sometimes
   * never".
   */
  spacedZ(index, spacing, salt) {
    const z0 = index * CHUNK_LENGTH;
    const z1 = z0 + CHUNK_LENGTH;
    for (let node = Math.floor(z0 / spacing) - 1; node <= Math.floor(z1 / spacing) + 1; node += 1) {
      // Jitter stays well inside the cell, so two neighbours can never crowd
      // each other: the closest two landmarks can be is 30% of the spacing.
      const jitter = spacing * (0.15 + hash01(this.seed ^ salt, node, 17) * 0.7);
      const z = node * spacing + jitter;
      if (z >= z0 && z < z1) return z;
    }
    return null;
  }

  /**
   * Abandoned cars: one per `VEHICLE_SPACING` metres, parked on the verge and
   * turned with the road.
   */
  getVehiclePlans(index) {
    if (this.vehiclePlanCache.has(index)) return this.vehiclePlanCache.get(index);
    const rng = mulberry32(hashInt(this.seed, index, 0x2c1a));
    const plans = [];
    const base = this.spacedZ(index, VEHICLE_SPACING, 0x9a1);
    if (base !== null) {
      // A car cannot park on a bridge or inside a bore, so those nodes are
      // simply empty. Otherwise the verge is tried at three distances and both
      // sides before the node is given up, which keeps the spacing honest even
      // where a farmhouse already owns the shoulder.
      if (!this.landform.sectionAt(base)) {
        const side = rng() < 0.5 ? -1 : 1;
        for (const offset of [7.8, 9.7, 11.6]) {
          for (const turn of [0, 1]) {
            const useSide = turn === 0 ? side : -side;
            const x = roadX(base) + useSide * offset;
            if (!this.isClearOfBuildings(x, base, 4.5)) continue;
            plans.push({
              x,
              y: this.roadAdjustedHeight(x, base),
              z: base,
              side: useSide,
              // Parked along the road, nose out on the verge.
              yaw: roadAngle(base) + (useSide < 0 ? Math.PI : 0) + (rng() - 0.5) * 0.1,
              color: Math.floor(rng() * 5),
              abandoned: rng() < 0.55,
              // Most of these cars are dry. The first one in the county is not:
              // it is the car that teaches the whole idea.
              fuel:
                Math.floor(base) === this.firstVehicleZ || rng() < 0.45
                  ? FUEL_RANGE * (0.45 + rng() * 0.55)
                  : 0,
              worldKey: `car:${Math.floor(base)}:${useSide}`,
            });
            break;
          }
          if (plans.length) break;
        }
      }
    }
    // A car that was moved in a previous visit is rebuilt where the walker
    // left it, not back at its generated parking spot.
    for (const plan of plans) {
      const saved = this.worldState.get(plan.worldKey);
      if (!saved) continue;
      plan.x = saved.x;
      plan.z = saved.z;
      plan.y = saved.y;
      plan.yaw = saved.yaw;
    }
    this.vehiclePlanCache.set(index, plans);
    return plans;
  }

  /**
   * Filling stations: one per `STATION_SPACING` metres, set back far enough that
   * the forecourt is off the carriageway.
   */
  getStationPlans(index) {
    if (this.stationPlanCache.has(index)) return this.stationPlanCache.get(index);
    const rng = mulberry32(hashInt(this.seed, index, 0x7b31));
    const plans = [];
    const base = this.spacedZ(index, STATION_SPACING, 0x5c7);
    if (base !== null && !this.landform.sectionAt(base)) {
      const first = rng() < 0.5 ? -1 : 1;
      for (const side of [first, -first]) {
        const x = roadX(base) + side * 19.5;
        // A forecourt is wide: neither a farmhouse nor a signpost may stand in
        // it. The other side of the road is tried before the station is given
        // up, so a node is only lost where both verges are taken.
        if (!this.isClearOfBuildings(x, base, 9, 8)) continue;
        plans.push({
          x,
          y: this.roadAdjustedHeight(x, base),
          z: base,
          side,
          // The forecourt (the station's +Z) has to face the road.
          yaw: roadAngle(base) + side * (Math.PI / 2) + Math.PI / 2,
          radius: 11,
          fuel: FUEL_RANGE,
          worldKey: `station:${Math.floor(base)}:${side}`,
        });
        break;
      }
    }
    this.stationPlanCache.set(index, plans);
    return plans;
  }

  /**
   * True when no farmstead or signpost is already within `radius`. Cars and
   * stations are checked against buildings only: they are kilometres apart from
   * each other by construction, and a car parked at the pumps is a scene, not a
   * collision.
   */
  isClearOfBuildings(x, z, radius, houseReach = 13.5) {
    const centre = Math.floor(z / CHUNK_LENGTH);
    for (let i = centre - 1; i <= centre + 1; i += 1) {
      for (const site of this.getSites(i)) {
        if (Math.hypot(x - site.x, z - site.z) < radius + houseReach) return false;
      }
      for (const plan of this.getSignPlans(i)) {
        if (Math.hypot(x - plan.x, z - plan.z) < radius + 2.4) return false;
      }
    }
    return true;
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
      // The opening sign is the cover of the walk: it always carries the first
      // line of the pool, so a custom phrases.json opens the county with it too.
      const opener = SIGN_CONFIG.phrases[0];
      if (opener) tryAdd(48.5, 1, opener);
    }
    // Signs are sparse on purpose: the road should feel lonelier than a
    // museum wall of plaques. The rate lives in phrases.js / phrases.json.
    if (index !== 0 && rng() < SIGN_CONFIG.chance) {
      const side = rng() < 0.5 ? -1 : 1;
      const z = z0 + 12 + rng() * (CHUNK_LENGTH - 24);
      tryAdd(z, side);
      if (rng() < SIGN_CONFIG.extraChance) {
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
      // A filling station is a building with a forecourt: it needs the same
      // level yard a farmhouse gets, or the pumps would stand on a slope.
      for (const plan of this.getStationPlans(index + offset)) {
        pads.push({
          x: plan.x,
          z: plan.z,
          y: plan.y,
          radius: plan.radius,
          // The forecourt is 15.5 × 12.5 m: the flat core has to cover its
          // corners (9.95 m from the middle) and no more.
          core: 12,
          maskInner: 6.8,
          maskOuter: 9.5,
        });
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
      // A filling station owns its whole forecourt: nothing may sprout out of
      // the concrete or through the canopy.
      for (const plan of this.getStationPlans(i)) {
        circles.push({ x: plan.x, z: plan.z, radius: 11.5 });
      }
      // Parked cars, so a pine does not grow through a windscreen.
      for (const plan of this.getVehiclePlans(i)) {
        circles.push({ x: plan.x, z: plan.z, radius: 3 });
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
      // Wheat country has no utility poles: an open field under a clean sky is
      // the point of the starting region, and a row of telephone poles every
      // 52 m reads as clutter on a flat tabletop.
      isWheat: (z) => this.biomes.dominantAt(z) === 'wheat',
    });
    mergeStaticMeshes(roadside);
    group.add(roadside);

    for (const site of this.getSites(index)) {
      const houseGroup = buildFarmstead(site, this.materials, addCollider, addFloor);
      group.add(houseGroup);
    }

    // Cars and filling stations. Stations first: they claim the ground, and a
    // car that ends up at the pumps is a good accident to keep.
    const stations = [];
    for (const plan of this.getStationPlans(index)) {
      const built = buildStation(plan, this.materials, addCollider, addFloor);
      // A canister somebody carried away does not respawn when the chunk
      // rebuilds: drop the taken ones here. The taking lives in the county's
      // change-set (removeOilCanister), so it survives a visit and a reload.
      // While they sit in the shop they are scenery: no hour clock on them.
      const taken = built.canisters?.filter((canister) => this.worldState.has(`gone:${canister.key}`)) ?? [];
      for (const canister of taken) {
        const at = built.canisters.indexOf(canister);
        built.canisters.splice(at, 1);
        canister.group?.parent?.remove(canister.group);
      }
      const stationGroup = built.group;
      mergeStaticMeshes(stationGroup);
      group.add(stationGroup);
      // The canisters ride in their own unmerged root: merging them welded the
      // models into the station mesh and the pick-up data lost its bodies.
      if (built.canisterRoot) group.add(built.canisterRoot);
      // Shop takes are recorded per item kind: a carried-off canister stays
      // carried off, and a used epipen stays used.
      const takenEpi = built.epipens?.filter((pen) => this.worldState.has(`gone:${pen.key}`)) ?? [];
      for (const pen of takenEpi) {
        const at = built.epipens.indexOf(pen);
        built.epipens.splice(at, 1);
        pen.group?.parent?.remove(pen.group);
      }
      stations.push({ ...plan, group: stationGroup, pumps: pumpPoints(plan), canisters: built.canisters ?? [], epipens: built.epipens ?? [] });
    }
    const vehicles = [];
    for (const plan of this.getVehiclePlans(index)) {
      const carGroup = buildVehicle(plan, this.materials);
      mergeStaticMeshes(carGroup);
      group.add(carGroup);
      // The whole body is solid, not a circle around the middle.
      const collider = {
        type: 'box',
        x: plan.x,
        z: plan.z,
        hx: CAR_BOX.halfWidth,
        hz: CAR_BOX.halfLength,
        rotation: plan.yaw,
        minY: plan.y,
        maxY: plan.y + CAR_BOX.height,
      };
      addCollider(collider);
      vehicles.push({ ...plan, group: carGroup, collider });
    }

    const signPlans = this.getSignPlans(index);
    for (const plan of signPlans) {
      plan.y = heightAt(plan.x, plan.z);
      const signGroup = buildSignpost(plan, this.materials, addCollider);
      mergeStaticMeshes(signGroup);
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
      vehicles,
      stations,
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
      // The ground does not cast shadows of its own by default. Its shadow map
      // is a 6 cm grid that has to be re-sampled whenever the walker moves a
      // texel, and over rolling terrain — where every slope shades the next —
      // that crawl is exactly the shimmer a walker sees as "抖动". Mountains
      // still read from their own shading; structures, houses and trees still
      // cast. ?terrainShadows=1 brings the long shadows back.
      castShadow: this.terrainShadows,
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
      quality: this.quality,
      // A span is wider than the road it carries: the crop has to give way to a
      // bridge deck or a tunnel portal that happens to stand in a blend zone.
      clearance: (z) => this.landform.sectionAt(z) !== null,
    });
    group.add(vegetation);

    this.root.add(group);
    // The tile keeps its own bilinear sampler so the walker stands on the
    // surface that was actually drawn, not on a second opinion of it.
    const tile = {
      key,
      tx,
      tz,
      group,
      stats: vegetation.userData.stats,
      treeColliders: vegetation.userData.colliders ?? [],
      heightAt: terrain.heightAt,
      smoothAt: terrain.smoothAt,
    };
    this.tiles.set(key, tile);
    return tile;
  }

  /**
   * Builds a tile when the browser has nothing better to do. The radius keeps a
   * five-tile buffer, so this is allowed to be late; the timeout keeps a busy
   * tab from starving the frontier entirely.
   */
  scheduleTile(tx, tz) {
    if (this.pendingTile === `${tx},${tz}`) return;
    this.pendingTile = `${tx},${tz}`;
    const run = () => {
      this.pendingTile = null;
      if (!this.tiles.has(`${tx},${tz}`)) this.buildTile(tx, tz);
    };
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(run, { timeout: 120 });
    } else {
      setTimeout(run, 0);
    }
  }

  disposeTile(tile) {
    disposeGroup(this.root, tile.group);
    this.tiles.delete(tile.key);
  }

  /**
   * Switches the wheat field's density at runtime.
   *
   * A new mode means a new blade geometry and a new grid cell, so every loaded
   * land tile is dropped and the streaming ring rebuilds it over the next few
   * frames with the new params. The road ribbon and everything on it (bridges,
   * farms, signs, cars) is untouched.
   */
  applyWheatMode(mode, lowEnd) {
    const params = resolveWheatParams(mode, lowEnd);
    this.wheatMode = mode;
    this.wheatParams = params;
    this.vegetationAssets = createVegetationAssets(this.windUniform, this.quality, params);
    for (const tile of [...this.tiles.values()]) this.disposeTile(tile);
    // Force the streaming scan to treat every ring tile as missing again.
    this.streamCenterX = null;
    this.streamCenterZ = null;
    this.streamMissing = 1;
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
  update(playerX, playerZ, dt = 1 / 60) {
    const centerX = Math.floor(playerX / TILE_SIZE);
    const centerZ = Math.floor(playerZ / CHUNK_LENGTH);

    // Steady state: the walker is still in the same cell, the streaming ring is
    // already full, and no tile build is in flight — so nothing can have
    // entered or left it. The scan below would only re-derive last frame's
    // answer; skip it, and the ~120 per-frame map-key string allocations that
    // come with it. (While a new row is still being filled, `streamMissing`
    // stays positive, so we keep arriving here until the ring is complete.)
    if (
      centerX === this.streamCenterX &&
      centerZ === this.streamCenterZ &&
      this.streamMissing === 0 &&
      !this.pendingTile
    ) {
      return;
    }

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
    for (let dz = -this.tileRadius; dz <= this.tileRadius; dz += 1) {
      for (let dx = -this.tileRadius; dx <= this.tileRadius; dx += 1) {
        const tx = centerX + dx;
        const tz = centerZ + dz;
        if (!this.tiles.has(`${tx},${tz}`)) missing.push({ tx, tz, d: dx * dx + dz * dz });
      }
    }
    if (missing.length) {
      missing.sort((a, b) => a.d - b.d);
      // A tile costs around 40 ms to build. One per frame while the frame rate
      // is healthy, and none at all straight after a slow frame: the streaming
      // radius is five tiles deep — three hundred metres of slack — so a
      // deferred tile is never missed. When the machine is struggling, the work
      // moves to idle time instead of eating a frame.
      const next = missing[0];
      if (dt > 0.028) this.scheduleTile(next.tx, next.tz);
      else this.buildTile(next.tx, next.tz);
    }
    // One tile was dealt with this pass; the rest are still missing, so keep
    // scanning on the following frames until the ring is full again.
    this.streamMissing = Math.max(0, missing.length - 1);

    for (const [index, chunk] of this.roadChunks) {
      if (Math.abs(index - centerZ) > CHUNK_RADIUS + 1) this.disposeRoadChunk(chunk);
    }
    for (const [key, tile] of this.tiles) {
      if (Math.abs(tile.tx - centerX) > this.tileRadius + 1 || Math.abs(tile.tz - centerZ) > this.tileRadius + 1) {
        this.disposeTile(tile);
      }
    }

    this.streamCenterX = centerX;
    this.streamCenterZ = centerZ;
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

  /**
   * Hands a parked car over to the driver: the group leaves its chunk (which
   * may unload while the car drives on) and its parking collider goes with it.
   */
  takeVehicle(vehicle) {
    const chunk = this.roadChunks.get(Math.floor(vehicle.z / CHUNK_LENGTH));
    if (chunk) {
      const at = chunk.colliders.indexOf(vehicle.collider);
      if (at >= 0) chunk.colliders.splice(at, 1);
    }
    this.root.attach(vehicle.group);
    return vehicle;
  }

  /** Parks a car where it was stopped and gives it a collider again. */
  parkVehicle(vehicle, x, z, y, yaw) {
    vehicle.x = x;
    vehicle.z = z;
    vehicle.y = y;
    vehicle.yaw = yaw;
    vehicle.group.position.set(x, y, z);
    vehicle.group.rotation.set(0, yaw, 0);
    vehicle.collider = {
      type: 'box',
      x,
      z,
      hx: CAR_BOX.halfWidth,
      hz: CAR_BOX.halfLength,
      rotation: yaw,
      minY: y,
      maxY: y + CAR_BOX.height,
    };
    const chunk = this.roadChunks.get(Math.floor(z / CHUNK_LENGTH));
    if (chunk) {
      chunk.colliders.push(vehicle.collider);
      chunk.group.add(vehicle.group);
      vehicle.group.position.set(x, y, z);
    }
    // A car the walker left somewhere else is a change to this county: record
    // it so the next visit finds it where it was parked.
    if (vehicle.worldKey) {
      this.worldState.set(vehicle.worldKey, { x, y, z, yaw });
      this.onWorldChange?.();
    }
  }

  /**
   * Applies a saved county change-set to the generator's own plans. A car that
   * was parked somewhere else is moved to that spot before it is built, so the
   * world the walker left behind is the world that comes back.
   */
  applyWorldState(saved) {
    if (!saved || typeof saved !== 'object') return;
    for (const [key, value] of Object.entries(saved)) {
      if (!key || !value || typeof value !== 'object') continue;
      const x = Number(value.x);
      const z = Number(value.z);
      const y = Number(value.y);
      const yaw = Number(value.yaw);
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      this.worldState.set(key, {
        x,
        z,
        y: Number.isFinite(y) ? y : 0,
        yaw: Number.isFinite(yaw) ? yaw : 0,
      });
    }
  }

  /** The serialisable change-set for this county, for the world-file save. */
  worldStateData() {
    const out = {};
    for (const [key, value] of this.worldState) out[key] = value;
    return out;
  }

  /** The nearest parked car within `maxDistance`, from the loaded chunks. */
  getNearestVehicle(position, maxDistance = 4.2) {
    let best = null;
    let bestDistance = maxDistance;
    for (const chunk of this.roadChunks.values()) {
      for (const vehicle of chunk.vehicles) {
        if (vehicle.group.parent !== chunk.group) continue;
        const distance = Math.hypot(position.x - vehicle.x, position.z - vehicle.z);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = vehicle;
        }
      }
    }
    return best;
  }

  /** The nearest oil canister within `maxDistance`, from the loaded chunks. */
  getNearestOilCanister(position, maxDistance = 2.2) {
    let best = null;
    let bestDistance = maxDistance;
    for (const chunk of this.roadChunks.values()) {
      for (const station of chunk.stations) {
        for (const canister of station.canisters ?? []) {
          const distance = Math.hypot(position.x - canister.x, position.z - canister.z);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = canister;
          }
        }
      }
    }
    return best;
  }

  /** Removes an oil canister from the world once it has been picked up. */
  removeOilCanister(canister) {
    return this.removeShopItem('canisters', canister);
  }

  /** The nearest adrenaline syringe lying in a shop. */
  getNearestEpipen(position, maxDistance = 2.2) {
    let best = null;
    let bestDistance = maxDistance;
    for (const chunk of this.roadChunks.values()) {
      for (const station of chunk.stations) {
        for (const pen of station.epipens ?? []) {
          const distance = Math.hypot(position.x - pen.x, position.z - pen.z);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = pen;
          }
        }
      }
    }
    return best;
  }

  /** Removes a used shop item (canister or epipen) and records the taking. */
  removeShopItem(listName, item) {
    for (const chunk of this.roadChunks.values()) {
      for (const station of chunk.stations) {
        const list = station[listName];
        if (!list) continue;
        const at = list.indexOf(item);
        if (at >= 0) {
          list.splice(at, 1);
          if (item.group && item.group.parent) item.group.parent.remove(item.group);
          // A taken shop item stays taken: record it in the county change-set
          // so the chunk rebuild (and the next visit) does not restock the
          // shop. The shop never restocks; the item now lives in somebody's
          // bag or on the ground under the dropped-items clock.
          if (item.key) {
            this.worldState.set(`gone:${item.key}`, { x: item.x, z: item.z, y: 0, yaw: 0 });
            this.onWorldChange?.();
          }
          return true;
        }
      }
    }
    return false;
  }

  /** Removes a used adrenaline syringe from the shop floor. */
  removeEpipen(pen) {
    return this.removeShopItem('epipens', pen);
  }

  /** The nearest pump the walker or the driver can fill up at. */
  getNearestPump(position, maxDistance = 6) {
    let best = null;
    let bestDistance = maxDistance;
    for (const chunk of this.roadChunks.values()) {
      for (const station of chunk.stations) {
        for (const pump of station.pumps) {
          const distance = Math.hypot(position.x - pump.x, position.z - pump.z);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = { station, pump, distance };
          }
        }
      }
    }
    return best;
  }

  /**
   * The nearest filling station's plan anywhere in the county, not just among
   * the loaded road chunks. Stations sit on a 4096 m grid, so the nearest one
   * is always inside a modest window around the walker; this searches it
   * deterministically so /tp #store works from any distance.
   */
  getNearestStation(x, z) {
    const span = 3000;
    const start = Math.floor((z - span) / CHUNK_LENGTH);
    const end = Math.floor((z + span) / CHUNK_LENGTH);
    let best = null;
    let bestDistance = Infinity;
    for (let index = start; index <= end; index += 1) {
      for (const plan of this.getStationPlans(index)) {
        const distance = Math.hypot(x - plan.x, z - plan.z);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = plan;
        }
      }
    }
    return best;
  }

  getCollidersNear(position, radius = 10) {
    // One scratch array: this runs twice a frame and the callers only iterate
    // it once, so there is no reason to hand out a fresh array each time.
    const result = this.colliderScratch;
    result.length = 0;
    for (const chunk of this.roadChunks.values()) {
      for (const collider of chunk.colliders) {
        const reach = collider.radius ?? Math.hypot(collider.hx ?? 0, collider.hz ?? 0);
        if (Math.abs(collider.x - position.x) < radius + reach && Math.abs(collider.z - position.z) < radius + reach) {
          result.push(collider);
        }
      }
    }
    // Trees live on the land tiles, not in the road chunks. Only the tiles the
    // query circle can touch are scanned: a walker on a boundary reads four
    // tiles, not eighty.
    const tx0 = Math.floor((position.x - radius) / TILE_SIZE);
    const tx1 = Math.floor((position.x + radius) / TILE_SIZE);
    const tz0 = Math.floor((position.z - radius) / CHUNK_LENGTH);
    const tz1 = Math.floor((position.z + radius) / CHUNK_LENGTH);
    for (let tz = tz0; tz <= tz1; tz += 1) {
      for (let tx = tx0; tx <= tx1; tx += 1) {
        const tile = this.tiles.get(`${tx},${tz}`);
        if (!tile) continue;
        for (const collider of tile.treeColliders) {
          if (Math.abs(collider.x - position.x) < radius + collider.radius && Math.abs(collider.z - position.z) < radius + collider.radius) {
            result.push(collider);
          }
        }
      }
    }
    return result;
  }

  getBiomeWeights(z) {
    return this.biomes.weightsAt(z);
  }

  /**
   * Hot-path variant: fills and returns a shared scratch object. Only valid for
   * the caller to read immediately — the next call overwrites it. Saves one
   * object allocation per frame in the animate loop.
   */
  sampleBiomeWeights(z) {
    return this.biomes.weightsAt(z, this.frameWeights);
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

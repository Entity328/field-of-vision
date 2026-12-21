import { Group } from 'three';
import {
  CHUNK_LENGTH,
  CHUNK_RADIUS,
  REGION_LENGTH,
  ROAD_HALF,
  ROAD_SHOULDER,
  TILE_RADIUS,
  TILE_SIZE,
  TUNNEL_CROWN,
  TUNNEL_HALF,
  STATION_SPACING,
  FUEL_MAX,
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
import {
  buildStation,
  buildVehicle,
  CAR_BOX,
  pumpPoints,
  buildFuelBarrel,
  barrelPoints,
  shopRoom,
  STATION_APRON,
  FUEL_BARREL_HEIGHT,
} from './vehicles.js';
import { SIGN_CONFIG } from './phrases.js';
import { buildVegetation, createVegetationAssets } from './vegetation.js';
import { Landform, PORTAL_CAP, PORTAL_CUT_HALF, PORTAL_INNER, PORTAL_OUTER, setActiveLandform } from './landform.js';
import { buildStructures } from './structures.js';
import { buildWatchtower, LADDER_CLIMB_SPEED, LADDER_LOCAL, TOWER_PLATFORM_Y } from './watchtowers.js';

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
  constructor(scene, seed, { onProgress, quality = 'high' } = {}) {
    this.scene = scene;
    this.seed = seed >>> 0;
    this.onProgress = onProgress;
    this.biomes = new BiomeManager(this.seed);
    this.landform = new Landform(this.seed, this.biomes);
    setActiveLandform(this.landform);
    this.windUniform = { value: 0 };
    this.materials = createMaterials();
    this.quality = quality;
    // Opt-in: the terrain's own cast shadows, off because the shadow map crawls.
    this.terrainShadows = typeof location !== 'undefined'
      && new URLSearchParams(location.search).get('terrainShadows') === '1';
    // A little more reach on desktop: the extra ring of tiles is built after the
    // first frame, so the horizon never pops a new tile into view.
    this.tileRadius = quality === 'low' ? TILE_RADIUS : TILE_RADIUS + 1;
    this.vegetationAssets = createVegetationAssets(this.windUniform, quality);
    // The land is a grid of square tiles; the road and everything that belongs
    // to it is a separate ribbon of z-chunks, so a walker can leave the road
    // sideways and the county simply keeps going.
    this.tiles = new Map();
    this.roadChunks = new Map();
    this.siteCache = new Map();
    this.signPlanCache = new Map();
    this.padCache = new Map();
    this.vehiclePlanCache = new Map();
    this.stationPlanCache = new Map();
    // Cars the walker has driven. A car leaves its chunk when it is taken and
    // is never put back: a driven car can end up 4 km from the chunk that built
    // it, and that chunk may not even be loaded when it is parked. These two
    // sets are how a car stays findable and solid wherever it is left.
    this.roamingVehicles = new Set();
    this.roamingKeys = new Set();
    this.vehiclesByKey = new Map();
    // The county's own stored state (server/worlds.mjs): drums already carried
    // off a forecourt, cars driven off their verge. `stationBarrels` is the
    // count a station builds with where the seed's own count is overridden;
    // `pendingWorld` is the patch waiting for the next flush to the world file.
    this.stationBarrels = new Map();
    this.pendingWorld = { vehicles: {}, stations: {} };
    this.avoidCache = new Map();
    this.colliderScratch = [];
    this.ladderScratch = [];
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
      // The shop at a filling station is a roofed room too, set back from the
      // station's own centre, so its box is checked in the station's frame.
      for (const station of chunk.stations) {
        if (Math.abs(x - station.x) > 12 || Math.abs(z - station.z) > 12) continue;
        const room = shopRoom(station);
        const local = localOf(room, x, z);
        if (Math.abs(local.x) > room.halfW || Math.abs(local.z) > room.halfD) continue;
        return room;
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
        // a suburb. This used to be 0.42, then 0.22, and it still read as a
        // housing estate: it is now about one farm per kilometre and a half.
        const chance = 0.06;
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
          // One to three empty drums per station, fixed by the site's seed:
          // the row is part of the station, not a per-visit roll.
          barrels: 1 + Math.floor(rng() * 3),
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

  /**
   * Watchtowers: at most one per region, on the far verge, so the county has a
   * scattering of high places to look out from. A region is 768 m (twelve 64 m
   * chunks), and the tower's spot is deterministic for the region — only the
   * chunk that contains that z builds it, so the tower is never duplicated as
   * the region streams in. Each tower is tall, and the higher the walker stands
   * on its platform, the farther the fog lets them see (Environment.update).
   */
  getWatchtowerPlans(index) {
    const z0 = index * CHUNK_LENGTH;
    const region = Math.floor(z0 / REGION_LENGTH);
    const rng = mulberry32(hashInt(this.seed, region, 0x6f3a2c));
    // One tower per region, in the region's middle half, on a random side.
    const z = region * REGION_LENGTH + 240 + rng() * 288;
    // Only the chunk holding the tower's z returns it.
    if (z < z0 || z >= z0 + CHUNK_LENGTH) return [];
    if (this.landform.sectionAt(z)) return [];
    const side = rng() < 0.5 ? -1 : 1;
    const x = roadX(z) + side * 17;
    if (this.isClearOfBuildings(x, z, 7)) {
      const y = this.roadAdjustedHeight(x, z);
      const yaw = roadAngle(z);
      // A tower with any non-finite coordinate is a tower that renders nowhere
      // (Three.js silently drops it), so skip rather than plant a ghost.
      if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(y) || !Number.isFinite(yaw)) {
        return [];
      }
      return [{
        x,
        z,
        y,
        side,
        yaw,
        seed: hashInt(this.seed, region, Math.floor(z * 13)),
        worldKey: `tower:${Math.floor(z)}:${side}`,
      }];
    }
    return [];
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
    const ladders = [];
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
      // Wheat country gets no utility poles: the open field stays clean.
      biomeAt: (z) => this.biomes.dominantAt(z),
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
      const stationGroup = buildStation(plan, this.materials, addCollider, addFloor);
      mergeStaticMeshes(stationGroup);
      group.add(stationGroup);
      // Fuel drums are their own objects, never merged into the station: one
      // drum is picked up and carried off without the forecourt noticing.
      const barrels = [];
      barrelPoints(plan, this.stationBarrelCount(plan)).forEach((spot, i) => {
        const barrelGroup = buildFuelBarrel(this.materials);
        barrelGroup.position.set(spot.x, plan.y + STATION_APRON, spot.z);
        barrelGroup.rotation.y = i * 0.7;
        mergeStaticMeshes(barrelGroup);
        group.add(barrelGroup);
        const collider = {
          x: spot.x,
          z: spot.z,
          radius: 0.34,
          minY: plan.y,
          maxY: plan.y + STATION_APRON + FUEL_BARREL_HEIGHT + 0.1,
        };
        addCollider(collider);
        barrels.push({
          x: spot.x,
          z: spot.z,
          y: plan.y + STATION_APRON,
          group: barrelGroup,
          collider,
          station: plan.worldKey,
          taken: false,
        });
      });
      stations.push({ ...plan, group: stationGroup, pumps: pumpPoints(plan), barrels });
    }
    const vehicles = [];
    for (const plan of this.getVehiclePlans(index)) {
      // A car the walker drove away is out on the road somewhere; its plan spot
      // stays empty instead of growing a second copy of the same car.
      if (this.roamingKeys.has(plan.worldKey)) continue;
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
      // Which chunk holds this collider, so taking the car can hand it back.
      // Without it `unregisterVehicleCollider()` had no index to look in and
      // the box stayed behind on the verge: an invisible car you walked into,
      // and — because the car itself probes the world — the car could not be
      // driven off its own plan spot either.
      vehicles.push({ ...plan, group: carGroup, collider, colliderChunk: index });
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

    // Watchtowers: a scattering of tall lookouts, one per region at most. The
    // platform is a walkable floor with a collider, so the walker can climb up
    // and see farther (higher eye, longer view). Each leg is its own solid
    // collider — a walker can pass between them under the deck, but not through
    // a leg — and the ladder on the front face is climbable.
    for (const plan of this.getWatchtowerPlans(index)) {
      const towerGroup = buildWatchtower(plan, this.materials);
      group.add(towerGroup);
      // The four legs are solid, so a walker cannot walk through the tower.
      // They only block near the ground: somebody up on the platform walks past
      // them, and the gap between legs stays a doorway into the shade.
      const legCos = Math.cos(plan.yaw);
      const legSin = Math.sin(plan.yaw);
      for (const [lx, lz] of [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]]) {
        addCollider({
          x: plan.x + lx * legCos + lz * legSin,
          z: plan.z + -lx * legSin + lz * legCos,
          radius: 0.42,
          minY: plan.y,
          maxY: plan.y + 2.6,
        });
      }
      // The platform is a surface to stand on at tower height.
      addFloor({
        x: plan.x,
        z: plan.z,
        hx: 2.0,
        hz: 2.0,
        rotation: plan.yaw,
        y: plan.y + TOWER_PLATFORM_Y,
      });
      // The cabin on the deck is solid, so a walker up top walks around it.
      addCollider({
        type: 'box',
        x: plan.x,
        z: plan.z,
        hx: 1.05,
        hz: 1.05,
        rotation: plan.yaw,
        minY: plan.y + TOWER_PLATFORM_Y - 0.1,
        maxY: plan.y + TOWER_PLATFORM_Y + 3.2,
      });
      // The ladder the walker climbs. The anchor is the foot of the ladder on
      // the front face; `fx/fz` point from the anchor toward the tower, so the
      // walker faces the tower while riding up.
      const lx = plan.x + LADDER_LOCAL.x * legCos + LADDER_LOCAL.z * legSin;
      const lz = plan.z + -LADDER_LOCAL.x * legSin + LADDER_LOCAL.z * legCos;
      ladders.push({
        x: lx,
        z: lz,
        bottom: plan.y,
        top: plan.y + TOWER_PLATFORM_Y,
        fx: -legSin,
        fz: -legCos,
      });
    }

    this.root.add(group);
    const chunk = {
      index,
      group,
      colliders,
      signs,
      floors,
      ladders,
      sites: this.getSites(index),
      vehicles,
      stations,
      structures: this.landform.featuresOwnedBy(index).map((f) => ({ kind: f.kind, z0: f.z0, z1: f.z1 })),
    };
    this.roadChunks.set(index, chunk);

    // Driven cars standing in this chunk get their collider back: the chunk
    // they were parked in may have unloaded since — or may only be arriving
    // now, which is the case for a car restored on sign-in (it is built before
    // a single chunk exists). This runs *after* the chunk is registered, or
    // `registerVehicleCollider()` would look it up and find nothing, leaving
    // the car see-through until somebody got in and out again. The one being
    // driven right now has no collider at all — it would be a box around the
    // driver.
    for (const vehicle of this.roamingVehicles) {
      if (vehicle.driving) continue;
      if (Math.floor(vehicle.z / CHUNK_LENGTH) === index) {
        vehicle.colliderChunk = null;
        this.registerVehicleCollider(vehicle);
      }
    }
    return chunk;
  }

  disposeRoadChunk(chunk) {
    disposeGroup(this.root, chunk.group);
    this.roadChunks.delete(chunk.index);
    // A driven car's collider lives in whatever chunk it is standing in. The
    // collider itself is the car's, not the chunk's, so it survives; it is just
    // re-registered when that chunk is built again.
    for (const vehicle of this.roamingVehicles) {
      if (vehicle.colliderChunk === chunk.index) vehicle.colliderChunk = null;
    }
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
    this.unregisterVehicleCollider(vehicle);
    this.root.attach(vehicle.group);
    vehicle.driving = true;
    this.markRoaming(vehicle);
    return vehicle;
  }

  /**
   * Parks a car where it was stopped and makes it solid again.
   *
   * The car does not go back into a chunk group. It was taken out of one
   * because that chunk may unload while it drives; on the way back it can be
   * a kilometre or four away from the chunk that built it, and the chunk it is
   * actually standing in may not be built yet (a `/tp-store`, a fast drive,
   * the first frame after a jump). Putting the group back into "its" chunk
   * would leave a car nobody can find or touch — that was the bug where a car
   * refuelled with a drum could not be entered again after getting out. It
   * stays under the world root instead, and only its collider is registered
   * with whichever chunk it happens to be standing in.
   */
  parkVehicle(vehicle, x, z, y, yaw) {
    vehicle.x = x;
    vehicle.z = z;
    vehicle.y = y;
    vehicle.yaw = yaw;
    vehicle.driving = false;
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
    this.root.attach(vehicle.group);
    this.markRoaming(vehicle);
    this.registerVehicleCollider(vehicle);
  }

  /** Remembers that this car is out on the road rather than at its plan spot. */
  markRoaming(vehicle) {
    this.roamingVehicles.add(vehicle);
    this.roamingKeys.add(vehicle.worldKey);
    this.vehiclesByKey.set(vehicle.worldKey, vehicle);
  }

  /**
   * Loads the county's stored state before a single chunk is built.
   *
   * Stations keep the number of drums the world file says are left, so a row
   * already emptied does not grow back every time the chunk streams in. Cars
   * listed there are restored at the spot they were left (their plan spot stays
   * empty, see `roamingKeys`). `state` comes over HTTP, so every key and value
   * is checked here again — `restoreVehicle` vets the car side.
   */
  applyWorldState(state) {
    if (!state || typeof state !== 'object') return 0;
    for (const [key, record] of Object.entries(state.stations ?? {})) {
      if (typeof key !== 'string' || !/^station:-?\d+:-?1$/.test(key)) continue;
      const barrels = Number(record?.barrels);
      if (!Number.isFinite(barrels)) continue;
      this.stationBarrels.set(key, Math.max(0, Math.min(3, Math.floor(barrels))));
    }
    let restored = 0;
    for (const [key, record] of Object.entries(state.vehicles ?? {})) {
      if (this.restoreVehicle({ ...record, worldKey: key })) restored += 1;
    }
    return restored;
  }

  /** How many drums stand at a station: the stored count if there is one. */
  stationBarrelCount(plan) {
    const saved = this.stationBarrels.get(plan.worldKey);
    const seeded = plan.barrels ?? 0;
    return saved === undefined ? seeded : Math.min(seeded, saved);
  }

  /** Remembers the drums left at a station and queues it for the world file. */
  setStationBarrels(worldKey, count) {
    const left = Math.max(0, Math.min(3, Math.floor(count)));
    this.stationBarrels.set(worldKey, left);
    this.pendingWorld.stations[worldKey] = { barrels: left };
  }

  /** The parked state of a car, queued for the world file. */
  queueVehicle(vehicle) {
    if (!vehicle || typeof vehicle.worldKey !== 'string') return;
    this.pendingWorld.vehicles[vehicle.worldKey] = {
      x: vehicle.x,
      y: vehicle.y,
      z: vehicle.z,
      yaw: vehicle.yaw,
      fuel: Math.max(0, Math.round(vehicle.fuel ?? 0)),
      color: vehicle.color ?? 0,
      abandoned: Boolean(vehicle.abandoned),
    };
  }

  /** The state of the car being driven right now (position and tank come from the seat). */
  queueDrivenVehicle(car) {
    const vehicle = car?.vehicle;
    if (!vehicle || typeof vehicle.worldKey !== 'string') return;
    this.pendingWorld.vehicles[vehicle.worldKey] = {
      x: car.x,
      y: car.y,
      z: car.z,
      yaw: car.yaw,
      fuel: Math.max(0, Math.round(car.fuel)),
      color: vehicle.color ?? 0,
      abandoned: Boolean(vehicle.abandoned),
    };
  }

  hasWorldChanges() {
    return Object.keys(this.pendingWorld.vehicles).length > 0
      || Object.keys(this.pendingWorld.stations).length > 0;
  }

  /** Hands the patch to the caller and clears it; a failed send puts it back. */
  takeWorldPatch() {
    const patch = this.pendingWorld;
    this.pendingWorld = { vehicles: {}, stations: {} };
    return patch;
  }

  restoreWorldPatch(patch) {
    if (!patch) return;
    for (const [key, value] of Object.entries(patch.vehicles ?? {})) {
      if (this.pendingWorld.vehicles[key] === undefined) this.pendingWorld.vehicles[key] = value;
    }
    for (const [key, value] of Object.entries(patch.stations ?? {})) {
      if (this.pendingWorld.stations[key] === undefined) this.pendingWorld.stations[key] = value;
    }
  }

  /** Puts a driven car's collider in the chunk it is standing in, if that chunk exists. */
  registerVehicleCollider(vehicle) {
    const index = Math.floor(vehicle.z / CHUNK_LENGTH);
    const chunk = this.roadChunks.get(index);
    if (!chunk) {
      vehicle.colliderChunk = null;
      return false;
    }
    if (!chunk.colliders.includes(vehicle.collider)) chunk.colliders.push(vehicle.collider);
    vehicle.colliderChunk = index;
    return true;
  }

  /** Takes a driven car's collider back out of whichever chunk holds it. */
  unregisterVehicleCollider(vehicle) {
    // A car taken straight off its plan spot used to have no `colliderChunk`
    // recorded at all, so this returned early and left the box standing on the
    // verge. The fallback keeps that from coming back: at take time the car is
    // still standing where its collider is.
    const index = vehicle.colliderChunk ?? Math.floor(vehicle.z / CHUNK_LENGTH);
    vehicle.colliderChunk = null;
    if (index === null || index === undefined) return;
    const chunk = this.roadChunks.get(index);
    if (!chunk) return;
    const at = chunk.colliders.indexOf(vehicle.collider);
    if (at >= 0) chunk.colliders.splice(at, 1);
  }

  /**
   * Rebuilds a car the walker drove, at the spot they left it.
   *
   * The county comes out of its seed the same way every time, so the record
   * only has to say *which* car and where: the plan spot it would otherwise
   * occupy stays empty (the car is marked roaming before any chunk is built),
   * and its collider is registered with whatever chunk it ends up standing in.
   * `record` is the `carState` the server kept next to the walker's position
   * (see store.mjs) — it is network data, so it is vetted here as well.
   */
  restoreVehicle(record) {
    if (!record || typeof record !== 'object') return null;
    const key = typeof record.worldKey === 'string' ? record.worldKey : '';
    if (!/^car:-?\d+:(-?1)$/.test(key)) return null;
    // The world file restores a car, then the account's saved seat record may
    // name the same one: that is one car, not two copies of it.
    const existing = this.vehiclesByKey.get(key);
    if (existing) return existing;
    const x = Number(record.x);
    const z = Number(record.z);
    const yaw = Number(record.yaw);
    if (![x, z].every((v) => Number.isFinite(v) && Math.abs(v) < 1e7)) return null;
    // The saved height is used as-is: it was measured with the forecourt and
    // the bridge decks already streaming, and at boot none of them exist yet.
    const y = Number.isFinite(Number(record.y)) && Math.abs(Number(record.y)) < 1e7
      ? Number(record.y)
      : this.surfaceHeight(x, z);
    const plan = {
      x,
      y,
      z,
      yaw: Number.isFinite(yaw) ? yaw : 0,
      color: Number.isFinite(Number(record.color)) ? Math.max(0, Math.floor(Number(record.color))) : 0,
      abandoned: Boolean(record.abandoned),
    };
    const vehicle = {
      ...plan,
      worldKey: key,
      // The tank cannot hold more than a tank, whatever a client says it held.
      fuel: Number.isFinite(Number(record.fuel))
        ? Math.max(0, Math.min(FUEL_MAX, Number(record.fuel)))
        : 0,
      group: buildVehicle(plan, this.materials),
      collider: null,
      colliderChunk: null,
      driving: false,
    };
    this.parkVehicle(vehicle, x, z, y, plan.yaw);
    return vehicle;
  }

  /**
   * The nearest parked car within `maxDistance`: the ones still waiting on
   * their stretch of verge, plus every car the walker has driven and left
   * somewhere, whichever chunk that is.
   */
  getNearestVehicle(position, maxDistance = 4.2) {
    let best = null;
    let bestDistance = maxDistance;
    const consider = (vehicle) => {
      const distance = Math.hypot(position.x - vehicle.x, position.z - vehicle.z);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = vehicle;
      }
    };
    for (const chunk of this.roadChunks.values()) {
      for (const vehicle of chunk.vehicles) {
        if (vehicle.group.parent !== chunk.group) continue;
        consider(vehicle);
      }
    }
    // A car being driven is not something to walk up to: its position is the
    // driver's own, and it has no collider in the world to find it by.
    for (const vehicle of this.roamingVehicles) {
      if (!vehicle.driving) consider(vehicle);
    }
    return best;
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

  /** The nearest upright fuel drum the walker can pick up. */
  getNearestBarrel(position, maxDistance = 2.4) {
    let best = null;
    let bestDistance = maxDistance;
    for (const chunk of this.roadChunks.values()) {
      for (const station of chunk.stations) {
        for (const barrel of station.barrels) {
          if (barrel.taken) continue;
          const distance = Math.hypot(position.x - barrel.x, position.z - barrel.z);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = barrel;
          }
        }
      }
    }
    return best;
  }

  /**
   * Picks a drum up: its mesh leaves the render graph, its collider leaves the
   * chunk, and the record stays marked so nothing offers it again. Streaming
   * the station out and back in rebuilds the row, which is what "1–3 per
   * station, fixed" means.
   */
  takeBarrel(barrel) {
    if (!barrel || barrel.taken) return false;
    barrel.taken = true;
    barrel.group.parent?.remove(barrel.group);
    barrel.group.traverse((object) => {
      if (object.isMesh) object.geometry.dispose();
    });
    const chunk = this.roadChunks.get(Math.floor(barrel.z / CHUNK_LENGTH));
    if (chunk) {
      const at = chunk.colliders.indexOf(barrel.collider);
      if (at >= 0) chunk.colliders.splice(at, 1);
    }
    // How many drums are still standing here goes into the world file: without
    // it the station would regrow its full seeded row on the next chunk build
    // (the endless supply), and a refresh would put the drum back on its spot.
    for (const loaded of this.roadChunks.values()) {
      for (const station of loaded.stations) {
        if (station.worldKey !== barrel.station) continue;
        this.setStationBarrels(station.worldKey, station.barrels.filter((b) => !b.taken).length);
        return true;
      }
    }
    return true;
  }

  /**
   * The nearest filling station, loaded or not. Stations sit on the same
   * jittered `STATION_SPACING` grid `getStationPlans()` uses, so only the few
   * nodes around the walker can hold one; the plan cache answers without
   * building a chunk. `/tp-store` is the only caller.
   */
  getNearestStation(position) {
    const node = Math.floor(position.z / STATION_SPACING);
    let best = null;
    let bestDistance = Infinity;
    for (let n = node - 2; n <= node + 2; n += 1) {
      const jitter = STATION_SPACING * (0.15 + hash01(this.seed ^ 0x5c7, n, 17) * 0.7);
      const z = n * STATION_SPACING + jitter;
      for (const plan of this.getStationPlans(Math.floor(z / CHUNK_LENGTH))) {
        if (Math.abs(plan.z - z) > 0.5) continue;
        const distance = Math.hypot(plan.x - position.x, plan.z - position.z);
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

  getLaddersNear(position, radius = 3) {
    const result = this.ladderScratch;
    result.length = 0;
    for (const chunk of this.roadChunks.values()) {
      for (const ladder of chunk.ladders ?? []) {
        if (Math.abs(ladder.x - position.x) < radius && Math.abs(ladder.z - position.z) < radius) {
          result.push(ladder);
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

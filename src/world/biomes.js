import { BIOME_KEYS, BIOME_SHARE, REGION_LENGTH, REGION_BLEND } from '../core/constants.js';
import { clamp, smoothstep } from '../core/noise.js';
import { hash01 } from '../core/random.js';

export const BIOMES = {
  wheat: {
    key: 'wheat',
    name: '麦田',
    english: 'WHEAT FIELDS',
    blurb: '风把金色一路推向天边',
    accent: '#d8b160',
    mapColor: '#b48a3f',
    groundDark: [0.47, 0.38, 0.22],
    groundLight: [0.76, 0.63, 0.35],
  },
  desert: {
    key: 'desert',
    name: '荒漠',
    english: 'HIGH DESERT',
    blurb: '骆驼刺在热风里醒着',
    accent: '#d89c61',
    mapColor: '#bd8453',
    groundDark: [0.57, 0.43, 0.29],
    groundLight: [0.81, 0.66, 0.45],
  },
  snow: {
    key: 'snow',
    name: '雪原',
    english: 'SNOWFIELD',
    blurb: '桥跨过雪谷，隧道穿过雪脊',
    accent: '#c7dbe8',
    mapColor: '#d8e4eb',
    groundDark: [0.52, 0.61, 0.70],
    groundLight: [0.88, 0.92, 0.95],
  },
  plains: {
    key: 'plains',
    name: '平原',
    english: 'THE RARE PRAIRIE',
    blurb: '最温柔的绿，只留给走远的人',
    accent: '#63c247',
    mapColor: '#3d7d2b',
    // A deep grass green, not the olive the wheat fields fade into: the prairie
    // has to read as green from the road, before a single blade is drawn. Red
    // is kept out of the mix on purpose — the moment it creeps above ~0.12 the
    // ground turns khaki next to the wheat. The two stops sit low and close
    // together so the meadow is a deep even green instead of a bright wash:
    // a lit field, not a lit lawn.
    groundDark: [0.035, 0.215, 0.025],
    groundLight: [0.135, 0.455, 0.065],
  },
};

// One roll per region, against the cumulative share list. Keeping the table in
// constants.js means the documented mix and the code can never drift apart.
// How many 768 m regions behind the spawn stay in the wheat country. One region
// means the field reaches z = -768: walking backwards from the start line gets
// the same 788 m of wheat that walking forwards does, then a normal blend.
const START_WHEAT_BACK = 1;

const CUMULATIVE = (() => {
  let sum = 0;
  return BIOME_SHARE.map(({ key, weight }) => {
    sum += weight;
    return { key, edge: sum };
  });
})();

function pickBiome(roll) {
  for (const entry of CUMULATIVE) {
    if (roll < entry.edge) return entry.key;
  }
  return CUMULATIVE[CUMULATIVE.length - 1].key;
}

/** The key with the largest share in a weight object. No allocation. */
export function dominantKey(weights) {
  let key = BIOME_KEYS[0];
  let max = -1;
  for (let i = 0; i < BIOME_KEYS.length; i += 1) {
    const k = BIOME_KEYS[i];
    const v = weights[k];
    if (v > max) {
      max = v;
      key = k;
    }
  }
  return key;
}

export class BiomeManager {
  constructor(seed) {
    this.seed = seed >>> 0;
    this.cache = new Map();
  }

  regionAt(z) {
    return Math.floor(z / REGION_LENGTH);
  }

  biomeForRegion(index) {
    if (this.cache.has(index)) return this.cache.get(index);
    let key;
    if (index <= 0 && index >= -START_WHEAT_BACK) {
      // The opening is hand-set, and it is hand-set *around* the spawn, not in
      // front of it. Spawning at z = 20 used to mean that one step north put
      // the walker straight into region -1, which is an ordinary random biome:
      // the wheat ended 20 m behind the start line. The counties behind the
      // spawn are wheat too, so turning around leaves the same field underfoot.
      key = 'wheat';
    } else {
      key = pickBiome(hash01(this.seed ^ 0x2f6e2b1, index, 9));
    }
    this.cache.set(index, key);
    return key;
  }

  weightsAt(z, out = { wheat: 0, desert: 0, snow: 0, plains: 0 }) {
    for (const key of BIOME_KEYS) out[key] = 0;

    const index = this.regionAt(z);
    const local = z - index * REGION_LENGTH;
    const current = this.biomeForRegion(index);
    out[current] = 1;

    if (local < REGION_BLEND) {
      // Blend with whatever lies behind, on both sides of z = 0. The old
      // `index > 0` guard existed because the start *was* the edge of the world;
      // now that the wheat country also runs backwards, a region at a negative
      // index has to fade in from its neighbour exactly like a positive one —
      // otherwise z = -768 would be a hard cut between two biomes.
      const previous = this.biomeForRegion(index - 1);
      const f = smoothstep(-REGION_BLEND, REGION_BLEND, local);
      out[previous] += 1 - f;
      out[current] *= f;
    } else if (local > REGION_LENGTH - REGION_BLEND) {
      const next = this.biomeForRegion(index + 1);
      const f = smoothstep(-REGION_BLEND, REGION_BLEND, local - REGION_LENGTH);
      out[next] += f;
      out[current] *= 1 - f;
    }

    const total = BIOME_KEYS.reduce((sum, key) => sum + out[key], 0);
    if (total > 0.00001) {
      for (const key of BIOME_KEYS) out[key] /= total;
    }
    return out;
  }

  dominantAt(z) {
    return dominantKey(this.weightsAt(z));
  }

  definition(key) {
    return BIOMES[key];
  }

  environmentAt(z) {
    const weights = this.weightsAt(z);
    return {
      weights,
      snowAmount: clamp(weights.snow),
      desertAmount: clamp(weights.desert),
      plainsAmount: clamp(weights.plains),
      wheatAmount: clamp(weights.wheat),
      fog: 0.00275 + clamp(weights.snow) * 0.0016 + clamp(weights.desert) * 0.0007,
    };
  }
}

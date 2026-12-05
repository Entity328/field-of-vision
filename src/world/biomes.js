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
    accent: '#9fbd7a',
    mapColor: '#769852',
    groundDark: [0.30, 0.41, 0.19],
    groundLight: [0.52, 0.64, 0.31],
  },
};

// One roll per region, against the cumulative share list. Keeping the table in
// constants.js means the documented mix and the code can never drift apart.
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
    if (index <= 0) {
      // The opening is hand-set: every county starts in the wheat, and the
      // region behind the start is wheat too so the edge blend cannot mix snow
      // into the first field.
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
    const w = this.weightsAt(z);
    let key = 'wheat';
    let max = -1;
    for (const k of Object.keys(w)) {
      if (w[k] > max) {
        max = w[k];
        key = k;
      }
    }
    return key;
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

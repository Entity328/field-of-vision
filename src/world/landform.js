import { CHUNK_LENGTH, REGION_LENGTH } from '../core/constants.js';
import { clamp, lerp, smoothstep } from '../core/noise.js';
import { hashInt, mulberry32 } from '../core/random.js';

// The road never gets steeper than a real mountain highway: the deck keeps its
// slow undulation, and the *land* does the climbing. Snow regions fold into a
// mountain range crossing the road, so the same level deck is carried over a
// gorge on piers and bored through ridges in a tunnel.
export const PORTAL_CAP = 8.6; // earth left over the bore where it meets daylight
export const PORTAL_NOTCH = 24; // how far inside the mouth that dip reaches
export const PORTAL_INNER = 10; // lateral half width of the portal scoop
export const PORTAL_OUTER = 27;
export const PORTAL_CUT_HALF = 9.0; // terrain quads wider than this stay put

const WINDOW_IN = 16; // flat plain at each region edge, so regions always meet

export function roadUndulation(z) {
  return (
    Math.sin(z * 0.0042 + 0.8) * 0.72 +
    Math.sin(z * 0.00155 - 0.4) * 0.4 +
    Math.sin(z * 0.011 + 2.2) * 0.14
  ) / 1.26;
}

let active = null;

export function setActiveLandform(landform) {
  active = landform;
}

export function roadElevation(z) {
  return active ? active.deckAt(z) : 0;
}

function sampleKnots(knots, u) {
  if (!knots.length) return 0;
  if (u <= knots[0].u) return knots[0].h;
  const last = knots[knots.length - 1];
  if (u >= last.u) return last.h;
  for (let i = 1; i < knots.length; i += 1) {
    const b = knots[i];
    if (u <= b.u) {
      const a = knots[i - 1];
      const span = b.u - a.u;
      if (span <= 0.0001) return b.h;
      const t = (u - a.u) / span;
      return lerp(a.h, b.h, t * t * (3 - 2 * t));
    }
  }
  return last.h;
}

export class Landform {
  constructor(seed, biomes) {
    this.seed = seed >>> 0;
    this.biomes = biomes;
    this.plans = new Map();
    this.cache = new Map();
    this._weights = { wheat: 0, desert: 0, snow: 0, plains: 0 };
  }

  regionAt(z) {
    return Math.floor(z / REGION_LENGTH);
  }

  /** Road surface elevation. Nearly flat in wheat country, softly rolling in snow. */
  deckAt(z) {
    const w = this.biomes.weightsAt(z, this._weights);
    const amplitude = w.wheat * 0.2 + w.plains * 0.6 + w.desert * 1.25 + w.snow * 3.1;
    return amplitude * roadUndulation(z);
  }

  planFor(index) {
    let plan = this.plans.get(index);
    if (plan) return plan;
    plan = this.createPlan(index);
    this.plans.set(index, plan);
    return plan;
  }

  createPlan(index) {
    const z0 = index * REGION_LENGTH;
    const biome = this.biomes.biomeForRegion(index);
    const plan = { index, z0, biome, knots: [], features: [] };
    if (biome !== 'snow') return plan;

    const rng = mulberry32(hashInt(this.seed, index, 0x7a15c3));
    const tunnelFirst = rng() < 0.5;
    // Big spans: a snow gorge you can see the far wall of, a ridge thick enough
    // to bury a tunnel rather than a speed bump.
    const start = 36 + rng() * 24;
    const lenA = 46 + rng() * 22;
    const gap = 42 + rng() * 20;
    const lenB = 50 + rng() * 22;
    const uA = start;
    const uB = uA + lenA;
    const uC = uB + gap;
    const uD = uC + lenB;

    const ridge = 26 + rng() * 16;
    const ridgeB = ridge * (0.76 + rng() * 0.24);
    const clearance = 18 + rng() * 9;
    const clearanceB = clearance * (0.85 + rng() * 0.2);

    const buildFeature = (kind, u0, u1) => {
      const deck0 = this.deckAt(z0 + u0);
      const deck1 = this.deckAt(z0 + u1);
      const deckMid = this.deckAt(z0 + (u0 + u1) / 2);
      if (kind === 'tunnel') {
        return {
          kind,
          u0,
          u1,
          length: u1 - u0,
          z0: z0 + u0,
          z1: z0 + u1,
          deck0,
          deck1,
          deckMid,
          top: deckMid + ridge,
          topEnd: deck1 + ridgeB,
        };
      }
      return {
        kind,
        u0,
        u1,
        length: u1 - u0,
        z0: z0 + u0,
        z1: z0 + u1,
        deck0,
        deck1,
        deckMid,
        floor: deckMid - clearance,
        floorEnd: deck1 - clearanceB,
      };
    };

    const first = buildFeature(tunnelFirst ? 'tunnel' : 'bridge', uA, uB);
    const second = buildFeature(tunnelFirst ? 'bridge' : 'tunnel', uC, uD);

    const featureKnots = (feature) => {
      if (feature.kind === 'tunnel') {
        return [
          { u: feature.u0, h: feature.top - 1.8 },
          { u: (feature.u0 + feature.u1) / 2, h: feature.top },
          { u: feature.u1, h: feature.topEnd },
        ];
      }
      // A bridge leaves the ground at both ends and spans a canyon: the abutments
      // sit just under the deck, the middle of the span hangs over the gorge.
      // The gorge stays deep right up to the abutments, so the span reads as a
      // bridge over a real canyon instead of a dip that fills in at both ends.
      const lip = Math.min(8, (feature.deck0 - feature.floor) * 0.35);
      return [
        { u: feature.u0, h: feature.deck0 - lip },
        { u: feature.u0 + Math.min(12, (feature.u1 - feature.u0) * 0.3), h: feature.floor + 2.0 },
        { u: (feature.u0 + feature.u1) / 2, h: feature.floor },
        { u: feature.u1 - Math.min(12, (feature.u1 - feature.u0) * 0.3), h: feature.floorEnd + 2.0 },
        { u: feature.u1, h: feature.deck1 - lip },
      ];
    };

    const firstKnots = featureKnots(first);
    const secondKnots = featureKnots(second);
    const knots = [
      { u: 0, h: 0 },
      { u: WINDOW_IN, h: 0 },
      { u: first.u0 - 12, h: firstKnots[0].h * 0.45 },
      ...firstKnots,
      {
        u: second.u0 - 12,
        h: lerp(firstKnots[firstKnots.length - 1].h, secondKnots[0].h, 0.55),
      },
      ...secondKnots,
      { u: Math.min(second.u1 + 18, REGION_LENGTH - WINDOW_IN), h: secondKnots[secondKnots.length - 1].h * 0.45 },
      { u: REGION_LENGTH - WINDOW_IN, h: 0 },
      { u: REGION_LENGTH, h: 0 },
    ];
    knots.sort((a, b) => a.u - b.u);

    // A gap knot that lands exactly on the window would put a spike in the plain.
    plan.knots = knots;
    plan.features = [first, second].sort((a, b) => a.u0 - b.u0);
    for (const feature of plan.features) {
      feature.ownerChunk = Math.floor((feature.z0 + feature.z1) / 2 / CHUNK_LENGTH);
    }
    plan.ridges = plan.features.filter((f) => f.kind === 'tunnel').length;
    return plan;
  }

  /** Mountain silhouette at the road centerline; 0 in every other biome. */
  groundAt(z) {
    const index = this.regionAt(z);
    let plan = this.cache.get(index);
    if (!plan) {
      plan = this.planFor(index);
      this.cache.set(index, plan);
    }
    if (!plan.knots.length) return 0;
    return sampleKnots(plan.knots, z - plan.z0);
  }

  sectionAt(z) {
    const plan = this.planFor(this.regionAt(z));
    if (!plan.features.length) return null;
    const u = z - plan.z0;
    for (const feature of plan.features) {
      if (u >= feature.u0 && u <= feature.u1) {
        return {
          kind: feature.kind,
          feature,
          local: u - feature.u0,
          length: feature.u1 - feature.u0,
        };
      }
    }
    return null;
  }

  isBridge(z) {
    return this.sectionAt(z)?.kind === 'bridge';
  }

  isTunnel(z) {
    return this.sectionAt(z)?.kind === 'tunnel';
  }

  /** Structural spans that the chunk at `index` is responsible for building. */
  featuresOwnedBy(index) {
    // Chunk indices and region indices are different clocks: one chunk can
    // straddle two regions, and a feature's owner chunk is never assumed to be
    // its region number.
    const z0 = index * CHUNK_LENGTH;
    const z1 = z0 + CHUNK_LENGTH;
    const first = this.regionAt(z0);
    const last = this.regionAt(z1);
    const owned = [];
    for (let region = first; region <= last; region += 1) {
      for (const feature of this.planFor(region).features) {
        if (feature.ownerChunk === index) owned.push(feature);
      }
    }
    return owned;
  }

  /** Portals (and their terrain cut outs) that fall inside a chunk. */
  portalsForChunk(index) {
    const chunkZ0 = index * CHUNK_LENGTH;
    const chunkZ1 = chunkZ0 + CHUNK_LENGTH;
    const portals = [];
    for (let region = this.regionAt(chunkZ0); region <= this.regionAt(chunkZ1); region += 1) {
      for (const feature of this.planFor(region).features) {
        if (feature.kind !== 'tunnel') continue;
        for (const z of [feature.z0, feature.z1]) {
          if (z >= chunkZ0 - 3 && z < chunkZ1 + 3) portals.push({ z, feature });
        }
      }
    }
    return portals;
  }

  /** Longitudinal clearance helpers used by the terrain shader. */
  portalNotchAt(z, section) {
    const distance = Math.min(section.local, section.length - section.local);
    return 1 - smoothstep(0, PORTAL_NOTCH, distance);
  }

  /**
   * How strongly the plan asks for a cross-section here: 1 inside a bridge or
   * tunnel, fading out over 30 m beyond either end. Used by the terrain so the
   * mountain does not end in a vertical wall at the mouth of a section.
   */
  planWeightAt(z) {
    const plan = this.planFor(this.regionAt(z));
    if (!plan.features.length) return 0;
    let weight = 0;
    for (const feature of plan.features) {
      if (z >= feature.z0 && z <= feature.z1) return 1;
      const distance = z < feature.z0 ? feature.z0 - z : z - feature.z1;
      if (distance < 30) weight = Math.max(weight, 1 - distance / 30);
    }
    return weight;
  }

  /** True within the scoop where the bore meets daylight. */
  inPortalZone(z) {
    const section = this.sectionAt(z);
    if (!section || section.kind !== 'tunnel') return false;
    return this.portalNotchAt(z, section) > 0.02;
  }

  /** Every structural span whose z range touches `[z - range, z + range]`. */
  featuresNear(z, range = 175) {
    const found = [];
    const first = this.regionAt(z - range);
    const last = this.regionAt(z + range);
    for (let region = first; region <= last; region += 1) {
      for (const feature of this.planFor(region).features) {
        if (feature.z1 < z - range || feature.z0 > z + range) continue;
        found.push(feature);
      }
    }
    return found;
  }

  /** Sanity helper used by tooling: the plan's extreme values. */
  describe(index) {
    const plan = this.planFor(index);
    let low = 0;
    let high = 0;
    for (let u = 0; u <= REGION_LENGTH; u += 2) {
      const h = sampleKnots(plan.knots, u);
      low = Math.min(low, h);
      high = Math.max(high, h);
    }
    return { index, biome: plan.biome, z0: plan.z0, low, high, features: plan.features };
  }
}

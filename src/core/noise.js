import { hashInt } from './random.js';

export const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (edge0, edge1, x) => {
  const t = clamp((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

function hash2(ix, iy, seed) {
  return (hashInt(ix, iy, seed) >>> 8) / 16777216;
}

export function valueNoise2D(x, y, seed = 1337) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  const ab = lerp(a, b, ux);
  const cd = lerp(c, d, ux);
  return lerp(ab, cd, uy) * 2 - 1;
}

export function fbm2D(x, y, octaves = 4, seed = 1337, persistence = 0.5) {
  let sum = 0;
  let amplitude = 1;
  let frequency = 1;
  let normalizer = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += valueNoise2D(x * frequency, y * frequency, seed + i * 1013) * amplitude;
    normalizer += amplitude;
    amplitude *= persistence;
    frequency *= 2.03;
  }
  return sum / normalizer;
}

// ---------------------------------------------------------------- perlin
// Gradient noise, kept separate from the value noise above: the snowfield uses
// eight octaves of this, and value noise at eight octaves looks like a quilt.

const GRADIENTS = [
  [1, 1], [-1, 1], [1, -1], [-1, -1],
  [1, 0], [-1, 0], [0, 1], [0, -1],
];

function gradDot(ix, iy, seed, dx, dy) {
  const g = GRADIENTS[hashInt(ix, iy, seed) & 7];
  return g[0] * dx + g[1] * dy;
}

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);

export function perlin2D(x, y, seed = 1337) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fade(fx);
  const v = fade(fy);
  const n00 = gradDot(ix, iy, seed, fx, fy);
  const n10 = gradDot(ix + 1, iy, seed, fx - 1, fy);
  const n01 = gradDot(ix, iy + 1, seed, fx, fy - 1);
  const n11 = gradDot(ix + 1, iy + 1, seed, fx - 1, fy - 1);
  return lerp(lerp(n00, n10, u), lerp(n01, n11, u), v) * 1.4142;
}

export function perlinFbm2D(x, y, octaves = 8, seed = 1337, persistence = 0.5) {
  let sum = 0;
  let amplitude = 1;
  let frequency = 1;
  let normalizer = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += perlin2D(x * frequency, y * frequency, seed + i * 1013) * amplitude;
    normalizer += amplitude;
    amplitude *= persistence;
    frequency *= 2.03;
  }
  return sum / normalizer;
}

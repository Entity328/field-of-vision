import { BufferAttribute, Color, Mesh, PlaneGeometry } from 'three';
import { BIOME_KEYS } from '../core/constants.js';
import { clamp, fbm2D, lerp, smoothstep } from '../core/noise.js';
import { roadDistance } from './road.js';
import { BIOMES } from './biomes.js';

const tempWeights = { wheat: 0, desert: 0, snow: 0, plains: 0 };
const tempColor = new Color();
const rockColor = new Color();

const ROCK = [0.34, 0.33, 0.31];
const METRES_PER_SEGMENT = 2;

function paletteColor(biome, patch, fine, out) {
  const definition = BIOMES[biome];
  out.setRGB(
    definition.groundDark[0] + (definition.groundLight[0] - definition.groundDark[0]) * patch,
    definition.groundDark[1] + (definition.groundLight[1] - definition.groundDark[1]) * patch,
    definition.groundDark[2] + (definition.groundLight[2] - definition.groundDark[2]) * patch,
  );
  const tint = 1 + fine * 0.08;
  out.r = clamp(out.r * tint, 0, 1);
  out.g = clamp(out.g * tint, 0, 1);
  out.b = clamp(out.b * tint, 0, 1);
  return out;
}

export function createTerrainChunk({ x0, x1, z0, z1, biomeManager, seed, heightAt, material, cutTest, castShadow = true }) {
  const width = x1 - x0;
  const length = z1 - z0;
  const segmentsX = Math.max(4, Math.round(width / METRES_PER_SEGMENT));
  const segmentsZ = Math.max(4, Math.round(length / METRES_PER_SEGMENT));
  const geometry = new PlaneGeometry(width, length, segmentsX, segmentsZ);
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(x0 + width / 2, 0, z0 + length / 2);

  const position = geometry.attributes.position;
  const colors = new Float32Array(position.count * 3);
  const dust = new Color();

  // Heights on a grid one ring larger than the mesh. Two tiles that meet at a
  // boundary each computed their own normals from their own half of the world,
  // so the shared edge had two different normals (up to 8.5° apart) and drew a
  // hard line across the ground every 64 m. Sampling the same padded grid on
  // both sides of the seam makes them agree by construction.
  const cellX = width / segmentsX;
  const cellZ = length / segmentsZ;
  const gridW = segmentsX + 3;
  const gridH = segmentsZ + 3;
  const heights = new Float32Array(gridW * gridH);
  for (let gz = 0; gz < gridH; gz += 1) {
    const z = z0 + (gz - 1) * cellZ;
    for (let gx = 0; gx < gridW; gx += 1) {
      heights[gz * gridW + gx] = heightAt(x0 + (gx - 1) * cellX, z);
    }
  }
  const heightOf = (gx, gz) => heights[gz * gridW + gx];

  let lastRowZ = NaN;
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i);
    const z = position.getZ(i);
    const gx = Math.round((x - x0) / cellX) + 1;
    const gz = Math.round((z - z0) / cellZ) + 1;
    const y = heightOf(gx, gz);
    position.setY(i, y);

    // Biome weights depend only on z, and the mesh walks row by row, so the
    // sample is reused for the whole row instead of once per vertex. Exactly
    // the same values, ~a thousand fewer calls per tile.
    if (z !== lastRowZ) {
      biomeManager.weightsAt(z, tempWeights);
      lastRowZ = z;
    }
    const biomeWeights = tempWeights;
    const patch = clamp(0.5 + fbm2D(x * 0.033, z * 0.036, 3, seed + 17) * 0.65);
    const fine = fbm2D(x * 0.16, z * 0.16, 2, seed + 51);
    let r = 0;
    let g = 0;
    let b = 0;
    for (const key of BIOME_KEYS) {
      const weight = biomeWeights[key];
      if (weight <= 0.0005) continue;
      paletteColor(key, patch, fine, tempColor);
      // Wheat rows and desert ripples are painted directly into the ground so
      // fields read from a distance, before the individual plants do.
      let line = 0;
      if (key === 'wheat') {
        line = Math.sin(x * 0.7 + z * 0.12 + fbm2D(x * 0.02, z * 0.02, 2, seed) * 5) * 0.5 + 0.5;
        tempColor.multiplyScalar(0.94 + line * 0.1);
      } else if (key === 'desert') {
        line = Math.sin(x * 0.24 + Math.sin(z * 0.035) * 5.2) * 0.5 + 0.5;
        tempColor.multiplyScalar(0.95 + line * 0.09);
      } else if (key === 'plains') {
        line = Math.sin(z * 0.19 + Math.sin(x * 0.016) * 4) * 0.5 + 0.5;
        tempColor.multiplyScalar(0.95 + line * 0.06);
      }
      r += tempColor.r * weight;
      g += tempColor.g * weight;
      b += tempColor.b * weight;
    }

    // A strip of dry verge accompanies the highway through every climate. It is
    // thinner in the prairie, where a dry dust band would fight the green.
    const distanceFromRoad = roadDistance(x, z);
    const verge = 1 - smoothstep(7.1, 14.0, distanceFromRoad);
    if (verge > 0) {
      dust.setRGB(0.43, 0.36, 0.25);
      const vergeWeight = verge * 0.72 * (1 - biomeWeights.plains * 0.72);
      r += (dust.r - r) * vergeWeight;
      g += (dust.g - g) * vergeWeight;
      b += (dust.b - b) * vergeWeight;
    }

    // Slight darkening where the terrain rolls away from the sun.
    const shade = 1 + fbm2D(x * 0.009 + 4.1, z * 0.009 - 1.7, 2, seed + 8) * 0.075;
    colors[i * 3] = clamp(r * shade, 0, 1);
    colors[i * 3 + 1] = clamp(g * shade, 0, 1);
    colors[i * 3 + 2] = clamp(b * shade, 0, 1);
  }

  geometry.setAttribute('color', new BufferAttribute(colors, 3));

  const normals = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i += 1) {
    const gx = Math.round((position.getX(i) - x0) / cellX) + 1;
    const gz = Math.round((position.getZ(i) - z0) / cellZ) + 1;
    const dx = (heightOf(gx + 1, gz) - heightOf(gx - 1, gz)) / (2 * cellX);
    const dz = (heightOf(gx, gz + 1) - heightOf(gx, gz - 1)) / (2 * cellZ);
    const length = Math.hypot(dx, 1, dz);
    normals[i * 3] = -dx / length;
    normals[i * 3 + 1] = 1 / length;
    normals[i * 3 + 2] = -dz / length;
  }
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));

  // Snow does not hold on cliffs, so steep slopes in the snowfield show rock.
  const normal = geometry.attributes.normal;
  let lastSnowZ = NaN;
  let snowWeight = 0;
  for (let i = 0; i < position.count; i += 1) {
    const steepness = 1 - smoothstep(0.62, 0.9, normal.getY(i));
    if (steepness <= 0.01) continue;
    const z = position.getZ(i);
    if (z !== lastSnowZ) {
      snowWeight = biomeManager.weightsAt(z, tempWeights).snow;
      lastSnowZ = z;
    }
    const weight = snowWeight;
    if (weight <= 0.05) continue;
    const mix = steepness * weight * 0.82;
    const grain = fbm2D(position.getX(i) * 0.11, position.getZ(i) * 0.11, 2, seed + 733);
    rockColor.setRGB(
      ROCK[0] + grain * 0.05,
      ROCK[1] + grain * 0.05,
      ROCK[2] + grain * 0.045,
    );
    colors[i * 3] = lerp(colors[i * 3], rockColor.r, mix);
    colors[i * 3 + 1] = lerp(colors[i * 3 + 1], rockColor.g, mix);
    colors[i * 3 + 2] = lerp(colors[i * 3 + 2], rockColor.b, mix);
  }
  geometry.attributes.color.needsUpdate = true;

  // Tunnel mouths are real holes in the surface: drop the quads the headwall
  // is going to fill anyway.
  if (cutTest) {
    const index = geometry.index;
    const array = index.array;
    const kept = [];
    for (let i = 0; i < array.length; i += 6) {
      let cx = 0;
      let cz = 0;
      for (let v = 0; v < 6; v += 1) {
        cx += position.getX(array[i + v]);
        cz += position.getZ(array[i + v]);
      }
      cx /= 6;
      cz /= 6;
      if (cutTest(cx, cz)) continue;
      for (let v = 0; v < 6; v += 1) kept.push(array[i + v]);
    }
    geometry.setIndex(kept);
  }

  geometry.computeBoundingSphere();

  const mesh = new Mesh(geometry, material);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.name = 'terrain';

  /**
   * The same grid, interpolated with a Catmull-Rom curve instead of a plane.
   *
   * The drawn surface is made of flat triangles, so walking on it makes the eye
   * height change direction abruptly every two metres — on flat wheat nobody
   * notices, on a snowfield it reads as a constant judder. The camera stands on
   * this smoother version of the same ground; the feet still stand on the exact
   * surface, so nothing about the physics moves.
   */
  const catmull = (p0, p1, p2, p3, t) =>
    0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
  // Grid coordinates run 0..segments for the mesh; the padded ring (one cell
  // outside) holds real samples, so the interpolators can reach over the edge
  // and still agree with the neighbouring tile.
  const cell = (gx, gz) => {
    const cx = gx < -1 ? -1 : gx > segmentsX + 1 ? segmentsX + 1 : gx;
    const cz = gz < -1 ? -1 : gz > segmentsZ + 1 ? segmentsZ + 1 : gz;
    return heights[(cz + 1) * gridW + (cx + 1)];
  };

  const sampleSmooth = (x, z) => {
    const fx = (x - x0) / cellX;
    const fz = (z - z0) / cellZ;
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const col = [0, 0, 0, 0];
    for (let row = 0; row < 4; row += 1) {
      const gz = iz - 1 + row;
      col[row] = catmull(cell(ix - 1, gz), cell(ix, gz), cell(ix + 1, gz), cell(ix + 2, gz), tx);
    }
    return catmull(col[0], col[1], col[2], col[3], tz);
  };

  const sampleHeight = (x, z) => {
    const gx = clamp((x - x0) / cellX, 0, segmentsX);
    const gz = clamp((z - z0) / cellZ, 0, segmentsZ);
    const ix = Math.min(segmentsX - 1, Math.floor(gx));
    const iz = Math.min(segmentsZ - 1, Math.floor(gz));
    const fx = gx - ix;
    const fz = gz - iz;
    return lerp(
      lerp(cell(ix, iz), cell(ix + 1, iz), fx),
      lerp(cell(ix, iz + 1), cell(ix + 1, iz + 1), fx),
      fz,
    );
  };

  return { mesh, heightAt: sampleHeight, smoothAt: sampleSmooth };
}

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

export function createTerrainChunk({ x0, x1, z0, z1, biomeManager, seed, heightAt, material, cutTest }) {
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

  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i);
    const z = position.getZ(i);
    const y = heightAt(x, z);
    position.setY(i, y);

    const biomeWeights = biomeManager.weightsAt(z, tempWeights);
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

    // A strip of dry verge accompanies the highway through every climate.
    const distanceFromRoad = roadDistance(x, z);
    const verge = 1 - smoothstep(7.1, 14.0, distanceFromRoad);
    if (verge > 0) {
      dust.setRGB(0.43, 0.36, 0.25);
      const vergeWeight = verge * 0.72;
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
  geometry.computeVertexNormals();

  // Snow does not hold on cliffs, so steep slopes in the snowfield show rock.
  const normal = geometry.attributes.normal;
  for (let i = 0; i < position.count; i += 1) {
    const steepness = 1 - smoothstep(0.62, 0.9, normal.getY(i));
    if (steepness <= 0.01) continue;
    const weight = biomeManager.weightsAt(position.getZ(i), tempWeights).snow;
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
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.name = 'terrain';

  // A bilinear sampler over the grid that was just built. Vegetation uses it
  // instead of re-evaluating half a dozen fbm calls per stalk, and the blades
  // end up sitting on the rendered surface rather than a second opinion of it.
  const gridW = segmentsX + 1;
  const gridH = segmentsZ + 1;
  const cellX = width / segmentsX;
  const cellZ = length / segmentsZ;
  const heights = new Float32Array(gridW * gridH);
  for (let i = 0; i < position.count; i += 1) {
    const gx = Math.round((position.getX(i) - x0) / cellX);
    const gz = Math.round((position.getZ(i) - z0) / cellZ);
    heights[gz * gridW + gx] = position.getY(i);
  }
  const sampleHeight = (x, z) => {
    const gx = clamp((x - x0) / cellX, 0, segmentsX);
    const gz = clamp((z - z0) / cellZ, 0, segmentsZ);
    const ix = Math.min(segmentsX - 1, Math.floor(gx));
    const iz = Math.min(segmentsZ - 1, Math.floor(gz));
    const fx = gx - ix;
    const fz = gz - iz;
    const row = iz * gridW + ix;
    const h00 = heights[row];
    const h10 = heights[row + 1];
    const h01 = heights[row + gridW];
    const h11 = heights[row + gridW + 1];
    return lerp(lerp(h00, h10, fx), lerp(h01, h11, fx), fz);
  };

  return { mesh, heightAt: sampleHeight };
}

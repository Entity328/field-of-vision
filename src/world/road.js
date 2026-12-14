import { BufferGeometry, Float32BufferAttribute, Group, Mesh } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ROAD_HALF, ROAD_SHOULDER } from '../core/constants.js';
import { roadElevation } from './landform.js';

// The highway is deliberately generated first, then everything else yields to
// it: terrain is flattened around this centerline, farms are set back from it,
// and all signs point back toward it.
export function roadX(z) {
  return (
    Math.sin(z * 0.0068 + 0.4) * 10.5 +
    Math.sin(z * 0.00195 + 1.1) * 14.0 +
    Math.sin(z * 0.016 + 0.7) * 1.25
  );
}

// The asphalt surface is the authority for everything vertical: terrain, farms,
// bridges and tunnels all measure themselves against this one line.
export function roadY(z) {
  return roadElevation(z);
}

export function roadAngle(z) {
  const dz = 0.6;
  return Math.atan2(roadX(z + dz) - roadX(z - dz), dz * 2);
}

export function roadNormal(z) {
  const angle = roadAngle(z);
  return { x: Math.cos(angle), z: -Math.sin(angle) };
}

export function roadSidePoint(z, side, distance) {
  const n = roadNormal(z);
  return {
    x: roadX(z) + n.x * side * distance,
    z: z + n.z * side * distance,
  };
}

export function roadDistance(x, z) {
  return Math.abs(x - roadX(z));
}

export function buildRoadChunk(z0, z1, materials) {
  const group = new Group();
  const length = z1 - z0;
  const segments = Math.max(10, Math.ceil(length / 2));

  // One bucket per material: the asphalt, both shoulders, both edge lines and
  // every centre-line dash used to be their own mesh (about thirteen draw calls
  // per 64 m). They are welded into five.
  const buckets = new Map();
  const addGeometry = (material, geometry, name = '') => {
    let bucket = buckets.get(material);
    if (!bucket) {
      bucket = { material, name, list: [] };
      buckets.set(material, bucket);
    }
    bucket.list.push(geometry);
  };

  const asphalt = new BufferGeometry();
  const positions = [];
  const uvs = [];
  const normals = [];
  const indices = [];
  for (let i = 0; i <= segments; i += 1) {
    const z = z0 + (length * i) / segments;
    const y = roadY(z) + 0.08;
    positions.push(roadX(z) - ROAD_HALF, y, z, roadX(z) + ROAD_HALF, y, z);
    uvs.push(0, (z - z0) / 8, 1, (z - z0) / 8);
    normals.push(0, 1, 0, 0, 1, 0);
    if (i < segments) {
      const a = i * 2;
      indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  asphalt.setAttribute('position', new Float32BufferAttribute(positions, 3));
  asphalt.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  asphalt.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  asphalt.setIndex(indices);
  asphalt.computeBoundingSphere();
  addGeometry(materials.asphalt, asphalt, 'asphalt');

  // Gravel shoulders are separate ribbons so their edges can catch the light.
  for (const side of [-1, 1]) {
    const shoulder = new BufferGeometry();
    const pos = [];
    const uv = [];
    const idx = [];
    for (let i = 0; i <= segments; i += 1) {
      const z = z0 + (length * i) / segments;
      const center = roadX(z);
      const y = roadY(z) + 0.015;
      pos.push(center + side * ROAD_HALF, y, z, center + side * (ROAD_HALF + ROAD_SHOULDER), y - 0.035, z);
      uv.push(0, (z - z0) / 6, 1, (z - z0) / 6);
      if (i < segments) {
        const a = i * 2;
        if (side > 0) idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
        else idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    shoulder.setAttribute('position', new Float32BufferAttribute(pos, 3));
    shoulder.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    shoulder.setIndex(idx);
    shoulder.computeVertexNormals();
    addGeometry(materials.gravel, shoulder);
  }

  // Edge lines.
  for (const side of [-1, 1]) {
    const geo = new BufferGeometry();
    const pos = [];
    const idx = [];
    for (let i = 0; i <= segments; i += 1) {
      const z = z0 + (length * i) / segments;
      const center = roadX(z);
      const y = roadY(z) + 0.094;
      const x = center + side * (ROAD_HALF - 0.42);
      pos.push(x - 0.055, y, z, x + 0.055, y, z);
      if (i < segments) {
        const a = i * 2;
        idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    addGeometry(materials.roadPaint, geo);
  }

  // Dashed yellow centerline. Each dash is a short ribbon that follows the
  // curve, so the markings never float off the asphalt.
  const dashLength = 3.7;
  const dashGap = 5.6;
  const period = dashLength + dashGap;
  const first = Math.ceil(z0 / period) * period;
  for (let zStart = first; zStart < z1; zStart += period) {
    const a = Math.max(z0, zStart);
    const b = Math.min(z1, zStart + dashLength);
    if (b - a < 0.2) continue;
    const geo = new BufferGeometry();
    const pos = [];
    const idx = [];
    const dashSegments = Math.max(2, Math.ceil((b - a) / 1.2));
    for (let i = 0; i <= dashSegments; i += 1) {
      const z = a + ((b - a) * i) / dashSegments;
      const x = roadX(z);
      const y = roadY(z) + 0.097;
      pos.push(x - 0.075, y, z, x + 0.075, y, z);
      if (i < dashSegments) {
        const n = i * 2;
        idx.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
      }
    }
    geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    addGeometry(materials.roadPaintYellow, geo);
  }

  // A worn center seam gives the asphalt some memory.
  const seam = new BufferGeometry();
  const seamPos = [];
  const seamIdx = [];
  for (let i = 0; i <= segments; i += 1) {
    const z = z0 + (length * i) / segments;
    const y = roadY(z) + 0.092;
    seamPos.push(roadX(z) - 0.018, y, z, roadX(z) + 0.018, y, z);
    if (i < segments) {
      const n = i * 2;
      seamIdx.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
    }
  }
  seam.setAttribute('position', new Float32BufferAttribute(seamPos, 3));
  seam.setIndex(seamIdx);
  seam.computeVertexNormals();
  addGeometry(materials.roadSeam, seam);

  for (const bucket of buckets.values()) {
    const merged = bucket.list.length === 1 ? bucket.list[0] : mergeGeometries(bucket.list, false);
    if (!merged) continue;
    if (bucket.list.length > 1) bucket.list.forEach((geometry) => geometry.dispose());
    merged.computeBoundingSphere();
    const mesh = new Mesh(merged, bucket.material);
    if (bucket.name) mesh.name = bucket.name;
    mesh.matrixAutoUpdate = false;
    if (bucket.material === materials.asphalt || bucket.material === materials.gravel) {
      mesh.receiveShadow = true;
    }
    group.add(mesh);
  }

  return group;
}

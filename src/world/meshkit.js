import { BufferGeometry, Float32BufferAttribute, Matrix4, Mesh } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// A small geometry accumulator. Bridges and tunnels are made of dozens of
// small slabs, so they are welded into a handful of meshes instead of a
// hundred draw calls.
export class MeshBuilder {
  constructor(uvScale = 2.4) {
    this.positions = [];
    this.normals = [];
    this.uvs = [];
    this.uvScale = uvScale;
  }

  get empty() {
    return this.positions.length === 0;
  }

  tri(p0, p1, p2, uv0, uv1, uv2) {
    const ax = p1[0] - p0[0];
    const ay = p1[1] - p0[1];
    const az = p1[2] - p0[2];
    const bx = p2[0] - p0[0];
    const by = p2[1] - p0[1];
    const bz = p2[2] - p0[2];
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;
    for (const [point, uv] of [
      [p0, uv0],
      [p1, uv1],
      [p2, uv2],
    ]) {
      this.positions.push(point[0], point[1], point[2]);
      this.normals.push(nx, ny, nz);
      this.uvs.push(uv[0], uv[1]);
    }
  }

  /** Quad with corners in counter-clockwise order as seen from the front. */
  quad(p0, p1, p2, p3, uv0 = [0, 0], uv1 = [1, 0], uv2 = [1, 1], uv3 = [0, 1]) {
    this.tri(p0, p1, p2, uv0, uv1, uv2);
    this.tri(p0, p2, p3, uv0, uv2, uv3);
  }

  /** Axis aligned box, optionally rotated about Y. */
  box(cx, cy, cz, sx, sy, sz, rotationY = 0, tile = this.uvScale) {
    const hx = sx / 2;
    const hy = sy / 2;
    const hz = sz / 2;
    const cos = Math.cos(rotationY);
    const sin = Math.sin(rotationY);
    const corner = (x, y, z) => [cx + x * cos + z * sin, cy + y, cz - x * sin + z * cos];
    const p000 = corner(-hx, -hy, -hz);
    const p001 = corner(-hx, -hy, hz);
    const p010 = corner(-hx, hy, -hz);
    const p011 = corner(-hx, hy, hz);
    const p100 = corner(hx, -hy, -hz);
    const p101 = corner(hx, -hy, hz);
    const p110 = corner(hx, hy, -hz);
    const p111 = corner(hx, hy, hz);
    const u = (a) => a / tile;
    // +X / -X
    this.quad(p100, p110, p111, p101, [u(sz), 0], [u(sz), u(sy)], [0, u(sy)], [0, 0]);
    this.quad(p000, p001, p011, p010, [0, 0], [u(sz), 0], [u(sz), u(sy)], [0, u(sy)]);
    // +Y / -Y
    this.quad(p010, p011, p111, p110, [0, 0], [0, u(sz)], [u(sx), u(sz)], [u(sx), 0]);
    this.quad(p000, p100, p101, p001, [0, 0], [u(sx), 0], [u(sx), u(sz)], [0, u(sz)]);
    // +Z / -Z
    this.quad(p001, p101, p111, p011, [0, 0], [u(sx), 0], [u(sx), u(sy)], [0, u(sy)]);
    this.quad(p000, p010, p110, p100, [0, 0], [0, u(sy)], [u(sx), u(sy)], [u(sx), 0]);
  }

  /** Builds the accumulated mesh; returns null when nothing was added. */
  build(material, { castShadow = true, receiveShadow = true, name = '' } = {}) {
    if (this.empty) return null;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(this.uvs, 2));
    geometry.computeBoundingSphere();
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.matrixAutoUpdate = false;
    if (name) mesh.name = name;
    return mesh;
  }
}


/**
 * Welds every mesh under a group into one mesh per material, keeping the
 * group's own transform. Roadside furniture and signposts are built as dozens
 * of little boxes; on an integrated GPU the draw calls cost more than the
 * vertices, so they get folded together.
 */
export function mergeStaticMeshes(root) {
  root.updateMatrixWorld(true);
  const toLocal = new Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map();
  const meshes = [];
  root.traverse((object) => {
    if (object.isMesh) meshes.push(object);
  });
  for (const mesh of meshes) {
    const matrix = new Matrix4().multiplyMatrices(toLocal, mesh.matrixWorld);
    const source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    source.applyMatrix4(matrix);
    let bucket = buckets.get(mesh.material);
    if (!bucket) {
      bucket = { castShadow: mesh.castShadow, receiveShadow: mesh.receiveShadow, list: [] };
      buckets.set(mesh.material, bucket);
    }
    bucket.list.push(source);
  }
  for (const mesh of meshes) mesh.removeFromParent();
  for (const [material, bucket] of buckets) {
    const merged = bucket.list.length === 1 ? bucket.list[0] : mergeGeometries(bucket.list, false);
    if (!merged) {
      for (const geometry of bucket.list) {
        const mesh = new Mesh(geometry, material);
        mesh.castShadow = bucket.castShadow;
        mesh.receiveShadow = bucket.receiveShadow;
        root.add(mesh);
      }
      continue;
    }
    if (bucket.list.length > 1) bucket.list.forEach((geometry) => geometry.dispose());
    merged.computeBoundingSphere();
    const mesh = new Mesh(merged, material);
    mesh.castShadow = bucket.castShadow;
    mesh.receiveShadow = bucket.receiveShadow;
    root.add(mesh);
  }
}

// Headless geometry inspection: a tiny software rasteriser for the world, so
// shapes can be checked without a browser. This is a debug tool, not the game.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

// ------------------------------------------------------------- fake DOM bits
function fakeCanvas() {
  const gradient = { addColorStop() {} };
  const ctx = {
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    putImageData() {},
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    measureText: () => ({ width: 40 }),
    createPattern: () => null,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  };
  return new Proxy(ctx, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => {};
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  });
}

function makeCanvas() {
  const canvas = {
    width: 1,
    height: 1,
    style: {},
    getContext: () => fakeCanvas(),
    toDataURL: () => '',
  };
  return canvas;
}

export function installDom() {
  const doc = {
    createElement: (tag) => (tag === 'canvas' ? makeCanvas() : { style: {}, appendChild() {} }),
    createElementNS: () => makeCanvas(),
    addEventListener() {},
    removeEventListener() {},
    body: { appendChild() {}, style: {}, classList: { add() {}, remove() {}, toggle() {} } },
    documentElement: { style: {}, classList: { add() {}, remove() {} } },
    querySelector: () => null,
    querySelectorAll: () => [],
    exitPointerLock() {},
  };
  globalThis.document = doc;
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (fn) => setTimeout(() => fn(0), 0),
    cancelAnimationFrame: () => {},
  };
  globalThis.window = win;
  try {
    globalThis.self = win;
  } catch {}
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'node', maxTouchPoints: 0, hardwareConcurrency: 8 },
      configurable: true,
    });
  } catch {}
}

// ----------------------------------------------------------------- PNG output
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(bytes) {
  let c = -1;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

export function writePng(path, width, height, rgb) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0;
    rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  mkdirSync(path.replace(/\/[^/]+$/, ''), { recursive: true });
  writeFileSync(path, png);
}

// ------------------------------------------------------------------ renderer
const NEAR = 0.08;

export async function makeScene({ seed = 19470613, quality = 'high' } = {}) {
  const THREE = await import('three');
  const { World } = await import('../src/world/world.js');
  const scene = new THREE.Scene();
  const world = new World(scene, seed, { quality });
  return { THREE, scene, world };
}

/** Builds the road chunks and terrain tiles that cover a square around a point. */
export function ensureAround(world, x, z, radius = 1) {
  const cx = Math.floor(x / 64);
  const cz = Math.floor(z / 64);
  for (let dz = -radius; dz <= radius; dz += 1) {
    world.buildRoadChunk(cz + dz);
    for (let dx = -radius; dx <= radius; dx += 1) world.buildTile(cx + dx, cz + dz);
  }
}

export function collectMeshes(root, { skipInstanced = true } = {}) {
  const list = [];
  root.traverse((object) => {
    if (!object.isMesh || !object.geometry || object.isSprite) return;
    if (object.isInstancedMesh && skipInstanced) return;
    const geometry = object.geometry;
    if (!geometry.attributes.position) return;
    list.push(object);
  });
  return list;
}

/**
 * Software render. Returns { rgb: Buffer, stats }.
 */
export function render({
  THREE,
  meshes,
  width = 640,
  height = 360,
  eye,
  target,
  fov = 60,
  skyTop = [0.56, 0.60, 0.64],
  skyHorizon = [0.78, 0.80, 0.82],
  fogDensity = 0.0042,
  fogColor = [0.75, 0.77, 0.79],
  sun = [0.52, 0.72, 0.32],
  ambient = 0.42,
  exposure = 1,
  clipBelowY = -Infinity,
}) {
  const camera = new THREE.PerspectiveCamera(fov, width / height, NEAR, 4000);
  camera.position.set(eye[0], eye[1], eye[2]);
  camera.lookAt(target[0], target[1], target[2]);
  camera.updateMatrixWorld(true);
  const view = camera.matrixWorldInverse.clone();
  const proj = camera.projectionMatrix.clone();
  const viewProj = new THREE.Matrix4().multiplyMatrices(proj, view);

  const rt = new Float32Array(width * height * 3);
  const depth = new Float32Array(width * height).fill(Infinity);
  const mask = new Uint8Array(width * height);
  // Sky: vertical gradient.
  for (let y = 0; y < height; y += 1) {
    const t = Math.pow(y / height, 0.8);
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      rt[i] = skyTop[0] + (skyHorizon[0] - skyTop[0]) * t;
      rt[i + 1] = skyTop[1] + (skyHorizon[1] - skyTop[1]) * t;
      rt[i + 2] = skyTop[2] + (skyHorizon[2] - skyTop[2]) * t;
    }
  }

  const sunLen = Math.hypot(sun[0], sun[1], sun[2]) || 1;
  const sx = sun[0] / sunLen;
  const sy = sun[1] / sunLen;
  const sz = sun[2] / sunLen;

  const v = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  const cam = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const ndc = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const world4 = [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()];
  let triangles = 0;
  let drawn = 0;

  for (const mesh of meshes) {
    const geometry = mesh.geometry;
    const position = geometry.attributes.position;
    const colorAttr = geometry.attributes.color;
    const index = geometry.index;
    const count = index ? index.count : position.count;
    const matrix = mesh.matrixWorld;
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const base = material?.color ? material.color : { r: 0.75, g: 0.75, b: 0.72 };
    const tone = material?.map ? 0.62 : 1;
    const doubleSided = true;

    for (let t = 0; t < count; t += 3) {
      const ia = index ? index.getX(t) : t;
      const ib = index ? index.getX(t + 1) : t + 1;
      const ic = index ? index.getX(t + 2) : t + 2;
      triangles += 1;

      for (let k = 0; k < 3; k += 1) {
        const idx = k === 0 ? ia : k === 1 ? ib : ic;
        v[k].fromBufferAttribute(position, idx).applyMatrix4(matrix);
        if (k === 0 && colorAttr) {
          world4[0].set(0, 0, 0, 0);
        }
        cam[k].copy(v[k]).applyMatrix4(view);
      }
      if (cam[0].z > -NEAR && cam[1].z > -NEAR && cam[2].z > -NEAR) continue;

      // Vertex colours (terrain).
      let cr = base.r;
      let cg = base.g;
      let cb = base.b;
      if (colorAttr) {
        cr = 0;
        cg = 0;
        cb = 0;
        for (const idx of [ia, ib, ic]) {
          cr += colorAttr.getX(idx);
          cg += colorAttr.getY(idx);
          cb += colorAttr.getZ(idx);
        }
        cr /= 3;
        cg /= 3;
        cb /= 3;
      }

      // Face normal in world space.
      const e1 = v[1].clone().sub(v[0]);
      const e2 = v[2].clone().sub(v[0]);
      const n = e1.cross(e2);
      const nlen = n.length() || 1;
      n.multiplyScalar(1 / nlen);
      // Light comes from the sun; flip for back faces so walls read on both sides.
      let lambert = Math.abs(n.x * sx + n.y * sy + n.z * sz);
      let light = ambient + lambert * (1 - ambient) * 1.06;
      if (n.y < -0.35) light *= 0.72;

      let poly = [0, 1, 2];
      // Clip against the near plane in camera space.
      const clipped = [];
      for (let k = 0; k < poly.length; k += 1) {
        const a = cam[poly[k]];
        const b = cam[poly[(k + 1) % poly.length]];
        const da = a.z + NEAR;
        const db = b.z + NEAR;
        if (da <= 0) clipped.push(a.clone());
        if (da <= 0 !== db <= 0) {
          const s = da / (da - db);
          clipped.push(a.clone().lerp(b, s));
        }
      }
      if (clipped.length < 3) continue;

      const screen = clipped.map((p) => {
        const q = p.clone().applyMatrix4(proj);
        return {
          x: (q.x * 0.5 + 0.5) * width,
          y: (1 - (q.y * 0.5 + 0.5)) * height,
          z: q.z,
          w: p.length(),
        };
      });

      for (let k = 1; k < screen.length - 1; k += 1) {
        const p0 = screen[0];
        const p1 = screen[k];
        const p2 = screen[k + 1];
        const minX = Math.max(0, Math.floor(Math.min(p0.x, p1.x, p2.x)));
        const maxX = Math.min(width - 1, Math.ceil(Math.max(p0.x, p1.x, p2.x)));
        const minY = Math.max(0, Math.floor(Math.min(p0.y, p1.y, p2.y)));
        const maxY = Math.min(height - 1, Math.ceil(Math.max(p0.y, p1.y, p2.y)));
        if (maxX < minX || maxY < minY) continue;
        const area = (p1.x - p0.x) * (p2.y - p0.y) - (p2.x - p0.x) * (p1.y - p0.y);
        if (Math.abs(area) < 1e-9) continue;
        const inv = 1 / area;
        let touched = false;
        for (let py = minY; py <= maxY; py += 1) {
          const fy = py + 0.5;
          for (let px = minX; px <= maxX; px += 1) {
            const fx = px + 0.5;
            const w0 = ((p1.x - fx) * (p2.y - fy) - (p2.x - fx) * (p1.y - fy)) * inv;
            const w1 = ((p2.x - fx) * (p0.y - fy) - (p0.x - fx) * (p2.y - fy)) * inv;
            const w2 = 1 - w0 - w1;
            if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
            const z = w0 * p0.z + w1 * p1.z + w2 * p2.z;
            const o = py * width + px;
            if (z >= depth[o]) continue;
            depth[o] = z;
            mask[o] = 1;
            touched = true;
            // Distance for fog.
            const dist = 1 / Math.max(1e-4, w0 / p0.w + w1 / p1.w + w2 / p2.w);
            const fog = 1 - Math.exp(-Math.pow(dist * fogDensity, 2));
            const i = o * 3;
            rt[i] = (cr * light * exposure) * (1 - fog) + fogColor[0] * fog;
            rt[i + 1] = (cg * light * exposure) * (1 - fog) + fogColor[1] * fog;
            rt[i + 2] = (cb * light * exposure) * (1 - fog) + fogColor[2] * fog;
          }
        }
        if (touched) drawn += 1;
      }
    }
  }

  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height * 3; i += 1) {
    const value = rt[i] * (i % 3 === 0 ? 1 : 1);
    const g = Math.max(0, Math.min(1, value));
    rgb[i] = Math.round(Math.pow(g, 1 / 2.2) * 255);
  }
  return { rgb, mask, depth, camera, stats: { triangles, drawn } };
}

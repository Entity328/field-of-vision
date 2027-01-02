import { installDom, makeScene, ensureAround, collectMeshes, render } from './softlib.mjs';

installDom();
const THREE = await import('three');
const { Raycaster, Vector2, Vector3 } = THREE;
const { scene, world } = await makeScene();
const { roadX, roadY } = await import('../src/world/road.js');
const {
  TUNNEL_HALF, TUNNEL_SPRING, TUNNEL_CROWN, TUNNEL_PORTAL_DEPTH,
  TUNNEL_PORTAL_HALF_WIDTH, TUNNEL_PORTAL_HEIGHT,
} = await import('../src/core/constants.js');

let tunnel = null;
for (let region = 1; region < 14 && !tunnel; region += 1) {
  for (const f of world.landform.planFor(region).features) if (f.kind === 'tunnel') tunnel = f;
}
ensureAround(world, 0, (tunnel.z0 + tunnel.z1) / 2, 1);
const all = collectMeshes(scene);

function insideProfile(x, y, pad = 0.05) {
  if (y < -0.45 - pad) return false;
  if (Math.abs(x) > TUNNEL_HALF + pad) return false;
  if (y <= TUNNEL_SPRING) return true;
  const nx = x / (TUNNEL_HALF + pad * 0.5);
  const ny = (y - TUNNEL_SPRING) / (TUNNEL_CROWN - TUNNEL_SPRING + pad * 0.5);
  return nx * nx + ny * ny <= 1;
}

const W = 240, H = 135, FOV = 62;
function viewLeaks(eye, target) {
  const { mask, camera } = render({ THREE, meshes: all, eye, target, width: W, height: H, fov: FOV });
  const d = new Vector3();
  let daylight = 0;
  const leaks = [];
  for (let py = 0; py < H; py += 1) {
    for (let px = 0; px < W; px += 1) {
      if (mask[py * W + px]) continue;
      d.set((px / W) * 2 - 1, -(py / H) * 2 + 1, 0.5).unproject(camera).sub(camera.position).normalize();
      let kind = 'side';
      for (const [portalZ, faceZ] of [
        [tunnel.z0, tunnel.z0],
        [tunnel.z1, tunnel.z1],
      ]) {
        const t = (faceZ - camera.position.z) / d.z;
        if (!Number.isFinite(t) || t <= 0) continue;
        const u = camera.position.x + d.x * t - roadX(portalZ);
        const v = camera.position.y + d.y * t - roadY(portalZ);
        if (insideProfile(u, v)) kind = 'daylight';
        else if (Math.abs(u) <= TUNNEL_PORTAL_HALF_WIDTH && v >= -1.3 && v <= TUNNEL_PORTAL_HEIGHT) {
          // Only a ray that actually got past the concrete counts: if it hits
          // the headwall or the seal on the way, the pixel is covered and the
          // "outside the opening" verdict is just the pixel's own size.
          const probe = new Raycaster(
            camera.position.clone(),
            d.clone(),
            0.01,
            t + 0.6,
          );
          const blocked = probe.intersectObjects(
            all.filter((mesh) => /tunnel-portal|tunnel-seal|tunnel-lining/.test(mesh.name)),
            false,
          );
          if (!blocked.length) {
            kind = 'leak';
            leaks.push({ u, v });
          }
        }
        break;
      }
      if (kind === 'daylight') daylight += 1;
    }
  }
  return { leaks, daylight };
}

function sweep(label, eye, pitches = [-20, 0, 20], yaws = 8) {
  let leaks = 0;
  let daylight = 0;
  const us = [];
  const vs = [];
  for (const pitch of pitches) {
    for (let i = 0; i < yaws; i += 1) {
      const yaw = (i / yaws) * Math.PI * 2;
      const p = (pitch * Math.PI) / 180;
      const dir = new Vector3(Math.sin(yaw) * Math.cos(p), Math.sin(p), Math.cos(yaw) * Math.cos(p));
      const r = viewLeaks(eye, [eye[0] + dir.x * 10, eye[1] + dir.y * 10, eye[2] + dir.z * 10]);
      leaks += r.leaks.length;
      daylight += r.daylight;
      for (const l of r.leaks) { us.push(l.u); vs.push(l.v); }
    }
  }
  console.log(
    `${label.padEnd(24)} leaks ${String(leaks).padStart(6)} daylight ${String(daylight).padStart(6)}` +
      (leaks ? ` · u ${Math.min(...us).toFixed(1)}..${Math.max(...us).toFixed(1)} v ${Math.min(...vs).toFixed(1)}..${Math.max(...vs).toFixed(1)}` : ''),
  );
  return leaks;
}

const z0 = tunnel.z0, z1 = tunnel.z1;
const deck = roadY(z0);
const cx = roadX(z0);
console.log(`tunnel ${z0.toFixed(2)}..${z1.toFixed(2)} deck ${deck.toFixed(2)}`);
let total = 0;
for (const dz of [3, 10, 25]) {
  total += sweep(`inside z+${dz} centre`, [roadX(z0 + dz), deck + 1.72, z0 + dz]);
  total += sweep(`inside z+${dz} right`, [roadX(z0 + dz) + 6.3, deck + 1.72, z0 + dz]);
  total += sweep(`inside z+${dz} left`, [roadX(z0 + dz) - 6.3, deck + 1.72, z0 + dz]);
}
for (const dz of [-4, -10, -20]) {
  total += sweep(`outside z${dz} centre`, [roadX(z0 + dz), deck + 1.72, z0 + dz]);
  total += sweep(`outside z${dz} right`, [roadX(z0 + dz) + 8.5, deck + 1.72, z0 + dz]);
  total += sweep(`outside z${dz} left`, [roadX(z0 + dz) - 8.5, deck + 1.72, z0 + dz]);
}
for (const [dx, dy, dz] of [[-12, 9, -2], [12, 9, -2], [0, 10, -6], [-10, 6, 4], [10, 6, 4], [0, 8, -3]]) {
  total += sweep(`shelf ${dx},${dy},${dz}`, [cx + dx, deck + dy, z0 + dz]);
}
console.log(`\nTOTAL leaks ${total}`);

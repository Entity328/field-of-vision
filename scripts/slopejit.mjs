// Measure eye-height jitter while sprinting along a slope, using the real
// player physics but a fixed timestep and no rendering.
import { installDom, makeScene, ensureAround } from './softlib.mjs';

installDom();
const THREE = await import('three');
const { scene, world } = await makeScene();
const { Player } = await import('../src/player/player.js');
const { roadX } = await import('../src/world/road.js');

const argZ = Number(process.argv[2] ?? NaN);
const argOff = Number(process.argv[3] ?? 12); // lateral offset from road
const argYaw = process.argv[4]; // optional fixed heading

// find a snowy stretch with relief away from the road
let z0 = Number.isFinite(argZ) ? argZ : null;
if (z0 === null) {
  for (let z = 900; z < 20000; z += 16) {
    if (world.biomes.dominantAt(z) === 'snow') { z0 = z; break; }
  }
}
const x = roadX(z0) + argOff;
ensureAround(world, x, z0, 2);
world.update(x, z0);

const camera = new THREE.PerspectiveCamera(68, 16 / 9, 0.08, 1000);
const player = new Player({ camera, world, canvas: { requestPointerLock() {} }, onLockChange() {} });
player.active = true;
player.locked = true;

// Put the walker down exactly, then let the eye settle.
player.position.set(x, 0, z0);
player.feetY = world.surfaceHeight(x, z0);
player.position.y = player.feetY + 1.72;
player.eyeY = null;
player.velocity.set(0, 0, 0);
player.onGround = true;

// Choose a heading along the local gradient (downhill/uphill) unless given.
let yaw = argYaw !== undefined ? Number(argYaw) : null;
if (yaw === null) {
  const h0 = world.groundHeight(x, z0);
  let best = null;
  for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
    const dx = Math.sin(a) * 8;
    const dz = Math.cos(a) * 8;
    const g = (world.groundHeight(x + dx, z0 + dz) - h0) / 8;
    if (best === null || Math.abs(g) > Math.abs(best.g)) best = { a, g };
  }
  // yaw convention: forward = (-sin yaw, -cos yaw); to move along +a direction:
  yaw = Math.atan2(-Math.sin(best.a), -Math.cos(best.a));
  console.log('gradient', best, 'yaw', yaw.toFixed(3));
}
player.yaw = yaw;
player.pitch = -0.02;

const dt = Number(process.env.DT ?? (1/60));
const steps = Number(process.env.STEPS ?? 720);
const rows = [];
for (let i = 0; i < steps; i += 1) {
  player.keys.add('KeyW');
  if (process.env.WALK !== '1') player.keys.add('ShiftLeft');
  const beforeEye = player.eyeY;
  const beforeFeet = player.feetY;
  player.update(dt);
  rows.push({
    i,
    eye: player.eyeY,
    feet: player.feetY,
    ground: world.surfaceHeight(player.position.x, player.position.z, player.feetY),
    onGround: player.onGround,
    vx: player.velocity.x,
    vz: player.velocity.z,
    dEye: beforeEye === null ? 0 : player.eyeY - beforeEye,
    dFeet: player.feetY - beforeFeet,
  });
}

// trim the first second (settling)
const r = rows.slice(60);
let maxJerk = 0, jerkSum = 0, spikes = 0, airFrames = 0, snaps = 0;
let prevV = null;
for (const row of r) {
  const v = row.dEye / dt;
  if (prevV !== null) {
    const j = Math.abs(v - prevV);
    maxJerk = Math.max(maxJerk, j);
    jerkSum += j;
    if (j > 0.5) spikes += 1;
  }
  prevV = v;
  if (!row.onGround) airFrames += 1;
  if (Math.abs(row.dEye) > 0.15) snaps += 1;
}
const speed = Math.hypot(r[r.length - 1].vx, r[r.length - 1].vz);
const dz = r[r.length - 1].feet - r[0].feet;
const dist = Math.hypot(r[r.length - 1].i - r[0].i, 0) * dt * speed;
console.log(JSON.stringify({
  z0, x: +x.toFixed(2), yaw: +yaw.toFixed(3),
  startFeet: +r[0].feet.toFixed(2), endFeet: +r[r.length - 1].feet.toFixed(2),
  rise: +dz.toFixed(2), speed: +speed.toFixed(2),
  maxJerk: +maxJerk.toFixed(3), meanJerk: +(jerkSum / Math.max(1, r.length - 1)).toFixed(3),
  spikes, airFrames, eyeSnaps: snaps,
  eyeRange: +(Math.max(...r.map((v) => v.eye)) - Math.min(...r.map((v) => v.eye))).toFixed(2),
}, null, 2));
// print a short trace around a spike
const idx = r.findIndex((row, k) => k > 0 && Math.abs(row.dEye / dt - r[k - 1].dEye / dt) > 0.5);
if (idx > 2) {
  console.log('trace around first spike:');
  for (let k = idx - 3; k <= idx + 3 && k < r.length; k += 1) {
    const row = r[k];
    console.log(k, 'eye', row.eye.toFixed(3), 'dEye', row.dEye.toFixed(4), 'feet', row.feet.toFixed(3), 'ground', row.ground.toFixed(3), 'onG', row.onGround);
  }
}

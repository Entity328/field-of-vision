import { BackSide, BufferAttribute, BufferGeometry, CircleGeometry, Color, DirectionalLight, FogExp2, Group, HemisphereLight, Mesh, MeshStandardMaterial, Object3D, Points, PointsMaterial, ShaderMaterial, SphereGeometry, Sprite, SpriteMaterial, Vector3 } from 'three';
import { getCloudTexture, getSnowflakeTexture } from '../core/textures.js';
import { mulberry32 } from '../core/random.js';
import { smoothstep } from '../core/noise.js';
import { roadX } from './road.js';

const SKY_PRESETS = {
  // Blue is the point in wheat and desert country: a high, clean sky with only
  // a pale wash at the horizon, the way it looks at noon in dry air.
  wheat: { top: 0x2a68d8, horizon: 0x7fb4ee, fog: 0xb4cfea, ground: 0x756347 },
  desert: { top: 0x2b6ad8, horizon: 0xb4d2ef, fog: 0xccdbe7, ground: 0x8d7250 },
  // Snow gets an overcast lid instead: no blue, no sun-drenched horizon, just a
  // flat grey gradient that the fog can disappear into.
  snow: { top: 0x8f99a3, horizon: 0xc6cbd0, fog: 0xbfc5c9, ground: 0x9ba7aa },
  plains: { top: 0x2a6ed2, horizon: 0x9fc6ef, fog: 0xb9d0e4, ground: 0x3f6631 },
};

// The day/night cycle is a 30-minute loop that only tints the sky box. The
// world's light is deliberately left alone — a lamp on a pole is just as bright
// at midnight as at noon — so this is a mood change, not a difficulty change.
const DAY_NIGHT_SECONDS = 30 * 60;
// The night sky is pure black. The world's light is deliberately left alone —
// a lamp on a pole is just as bright at midnight as at noon — so the change is
// a mood change (a black lid overhead) rather than a difficulty change. The
// ground stays on the biome palette so the land never disappears into the sky.
const NIGHT_SKY = {
  top: new Color(0x000000),
  horizon: new Color(0x000000),
  fog: new Color(0x000000),
};

// The preset colours are converted once: the per-frame blend below must not
// allocate a Colour per biome per frame.
const PRESET_COLORS = Object.fromEntries(
  Object.entries(SKY_PRESETS).map(([key, preset]) => [
    key,
    {
      top: new Color(preset.top),
      horizon: new Color(preset.horizon),
      fog: new Color(preset.fog),
      ground: new Color(preset.ground),
    },
  ]),
);

// The ring of cones on the skyline is a stand-in horizon for the far edge of
// the county. The streamed terrain fills the horizon on its own now, so the
// ring is off by default; set this to true (or load with ?mountains=1) to bring
// it back without touching anything else.
const FAR_MOUNTAINS = false;

const SUN_OFFSET = new Vector3(56, 78, 32);
const PRESET_KEYS = Object.keys(SKY_PRESETS);
// Fixed key order for the smoothed weights, so the per-frame easing loop does
// not allocate a fresh key array every frame.
const WEIGHT_KEYS = ['wheat', 'desert', 'snow', 'plains'];

const skyVertex = `
  varying vec3 vDirection;
  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vDirection = worldPosition.xyz - cameraPosition;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const skyFragment = `
  uniform vec3 topColor;
  uniform vec3 horizonColor;
  uniform vec3 sunColor;
  uniform vec3 sunDirection;
  uniform float sunVisibility;
  varying vec3 vDirection;

  void main() {
    vec3 dir = normalize(vDirection);
    float height = clamp(dir.y, 0.0, 1.0);
    float gradient = pow(height, 0.48);
    vec3 color = mix(horizonColor, topColor, gradient);
    float sunDot = max(dot(dir, normalize(sunDirection)), 0.0);
    float sunDisk = pow(sunDot, 920.0);
    float sunGlow = pow(sunDot, 14.0);
    // An overcast lid hides the disc but keeps a little of the glow.
    color += sunColor * sunDisk * 1.6 * sunVisibility;
    color += sunColor * sunGlow * 0.17 * mix(0.35, 1.0, sunVisibility);
    float haze = pow(1.0 - height, 7.0);
    color = mix(color, horizonColor, haze * 0.2);
    gl_FragColor = vec4(color, 1.0);
  }
`;


/**
 * The ring of cones itself. Built straight into three typed arrays: one peak,
 * one loop, no intermediate ConeGeometry per mountain and no merge pass at
 * boot. The old version allocated 34 cone geometries, converted each to
 * non-indexed, merged them and uploaded 1,272 vertices (45.8 KB with position,
 * normal and colour); this one uploads 612 vertices, 22.0 KB, for the same 34
 * peaks with the same placements, colours and flat shading. The cones' bottom
 * caps are gone: the camera always sits inside the ring, so nothing ever sees
 * the underside of a peak.
 */
function createMountainRing() {
  const rng = mulberry32(77102);
  const peaks = 34;
  // 5-7 sides per peak, three vertices per side, three floats per vertex.
  const stride = peaks * 7 * 3 * 3;
  const positions = new Float32Array(stride);
  const normals = new Float32Array(stride);
  const colors = new Float32Array(stride);
  const color = new Color();
  let v = 0;
  for (let i = 0; i < peaks; i += 1) {
    // The draw order of the RNG is kept exactly as it was, so the ring lands
    // where it always did.
    const angle = (i / peaks) * Math.PI * 2 + (rng() - 0.5) * 0.1;
    const distance = 335 + rng() * 145;
    const radius = 65 + rng() * 105;
    const height = 32 + rng() * 74;
    const sides = 5 + Math.floor(rng() * 3);
    const spin = rng() * Math.PI;
    color.setHSL(0.57 - rng() * 0.03, 0.12 + rng() * 0.08, 0.34 + rng() * 0.12);
    const cx = Math.cos(angle) * distance;
    const cz = Math.sin(angle) * distance;
    const baseY = -17;
    const apexY = baseY + height;
    for (let s = 0; s < sides; s += 1) {
      // three's cone walks its base ring as (r sin t, r cos t); the spin of the
      // old rotateY() adds to that angle, and the old scale(1, 1, 0.72) squashed
      // z afterwards. Same vertices, same squashed silhouette.
      const t0 = spin + (s / sides) * Math.PI * 2;
      const t1 = spin + ((s + 1) / sides) * Math.PI * 2;
      const x0 = cx + Math.sin(t0) * radius;
      const z0 = cz + Math.cos(t0) * radius * 0.72;
      const x1 = cx + Math.sin(t1) * radius;
      const z1 = cz + Math.cos(t1) * radius * 0.72;
      // e1 = p1 - p0, e2 = apex - p0.
      const e1x = x1 - x0;
      const e1z = z1 - z0;
      const e2x = cx - x0;
      const e2y = apexY - baseY;
      const e2z = cz - z0;
      let nx = -e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      // Which winding faces out of the peak depends on which way round the base
      // ring runs, so it is settled by the facet's own midpoint instead of being
      // assumed.
      const outward = (x0 + x1) * 0.5 - cx;
      const outwardZ = (z0 + z1) * 0.5 - cz;
      const flip = nx * outward + nz * outwardZ < 0;
      const corners = flip
        ? [x0, baseY, z0, cx, apexY, cz, x1, baseY, z1]
        : [x1, baseY, z1, cx, apexY, cz, x0, baseY, z0];
      const sign = flip ? -1 : 1;
      for (let c = 0; c < 9; c += 3) {
        positions[v] = corners[c];
        positions[v + 1] = corners[c + 1];
        positions[v + 2] = corners[c + 2];
        normals[v] = nx * sign;
        normals[v + 1] = ny * sign;
        normals[v + 2] = nz * sign;
        colors[v] = color.r;
        colors[v + 1] = color.g;
        colors[v + 2] = color.b;
        v += 3;
      }
    }
  }
  // Only the peaks that were actually written are uploaded.
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions.subarray(0, v), 3));
  geometry.setAttribute('normal', new BufferAttribute(normals.subarray(0, v), 3));
  geometry.setAttribute('color', new BufferAttribute(colors.subarray(0, v), 3));
  geometry.computeBoundingSphere();
  const material = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    flatShading: true,
    fog: true,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

export class Environment {
  constructor(scene, { lowEnd = false, mountains = FAR_MOUNTAINS } = {}) {
    this.scene = scene;
    this.weights = { wheat: 1, desert: 0, snow: 0, plains: 0 };
    this.smoothedWeights = { wheat: 1, desert: 0, snow: 0, plains: 0 };
    this.topColor = new Color(SKY_PRESETS.wheat.top);
    this.horizonColor = new Color(SKY_PRESETS.wheat.horizon);
    this.fogColor = new Color(SKY_PRESETS.wheat.fog);
    this.groundColor = new Color(SKY_PRESETS.wheat.ground);
    // The biome-only sky, held separate so the day/night tint can blend against
    // it without erasing which biome the walker is standing in.
    this.baseTop = new Color();
    this.baseHorizon = new Color();
    this.baseFog = new Color();
    this.elapsed = 0;

    this.skyUniforms = {
      topColor: { value: this.topColor },
      horizonColor: { value: this.horizonColor },
      sunColor: { value: new Color(0xffdfb2) },
      sunDirection: { value: new Vector3(0.38, 0.58, 0.22).normalize() },
      sunVisibility: { value: 1 },
    };
    const skyMaterial = new ShaderMaterial({
      uniforms: this.skyUniforms,
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      side: BackSide,
      depthWrite: false,
      fog: false,
    });
    this.sky = new Mesh(new SphereGeometry(920, 32, 18), skyMaterial);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -10;
    scene.add(this.sky);

    this.hemisphere = new HemisphereLight(0xbfd5e5, 0x79684c, 0.82);
    scene.add(this.hemisphere);

    this.sun = new DirectionalLight(0xffd9ac, 2.4);
    this.sun.castShadow = true;
    // A 2048 map over a 104 m box is a lot of pixels for an integrated GPU.
    this.lowEnd = lowEnd;
    this.sun.shadow.mapSize.set(lowEnd ? 1024 : 2048, lowEnd ? 1024 : 2048);
    this.sun.shadow.camera.left = lowEnd ? -52 : -64;
    this.sun.shadow.camera.right = lowEnd ? 52 : 64;
    this.sun.shadow.camera.top = lowEnd ? 52 : 64;
    this.sun.shadow.camera.bottom = lowEnd ? -52 : -64;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = lowEnd ? 160 : 190;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.08;
    this.sun.target = new Object3D();
    scene.add(this.sun);
    scene.add(this.sun.target);

    this.scene.fog = new FogExp2(this.fogColor.getHex(), 0.0035);

    this.mountains = mountains ? createMountainRing() : null;
    if (this.mountains) scene.add(this.mountains);

    const skirtGeometry = new CircleGeometry(980, 64);
    skirtGeometry.rotateX(-Math.PI / 2);
    this.skirtMaterial = new MeshStandardMaterial({
      color: this.groundColor,
      roughness: 1,
      metalness: 0,
    });
    this.skirt = new Mesh(skirtGeometry, this.skirtMaterial);
    this.skirt.position.y = -21;
    this.skirt.frustumCulled = false;
    scene.add(this.skirt);

    this.cloudGroup = new Group();
    this.clouds = [];
    const cloudTexture = getCloudTexture();
    const rng = mulberry32(33017);
    for (let i = 0; i < 13; i += 1) {
      const material = new SpriteMaterial({
        map: cloudTexture,
        color: 0xfff4e1,
        transparent: true,
        opacity: 0.34 + rng() * 0.16,
        depthWrite: false,
        fog: true,
      });
      const sprite = new Sprite(material);
      const distance = 155 + rng() * 340;
      const angle = rng() * Math.PI * 2;
      sprite.position.set(Math.cos(angle) * distance, 46 + rng() * 62, Math.sin(angle) * distance);
      const width = 95 + rng() * 160;
      sprite.scale.set(width, width * (0.28 + rng() * 0.1), 1);
      this.cloudGroup.add(sprite);
      this.clouds.push({ sprite, drift: 0.35 + rng() * 0.6, baseOpacity: material.opacity });
    }
    scene.add(this.cloudGroup);

    this.createSnow();
    this.createDust();
    this.elapsed = 0;
  }

  createSnow() {
    const count = this.lowEnd ? 700 : 1200;
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count);
    const rng = mulberry32(50123);
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = (rng() - 0.5) * 57;
      positions[i * 3 + 1] = (rng() - 0.5) * 24;
      positions[i * 3 + 2] = (rng() - 0.5) * 57;
      velocities[i] = 1.2 + rng() * 1.9;
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    const material = new PointsMaterial({
      map: getSnowflakeTexture(),
      color: 0xf3f8fb,
      size: 0.15,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      sizeAttenuation: true,
      alphaTest: 0.02,
    });
    this.snow = new Points(geometry, material);
    this.snow.frustumCulled = false;
    this.snow.visible = false;
    this.snowVelocities = velocities;
    this.snowRng = rng;
    this.scene.add(this.snow);
  }

  createDust() {
    const count = this.lowEnd ? 180 : 320;
    const positions = new Float32Array(count * 3);
    const rng = mulberry32(80014);
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = (rng() - 0.5) * 42;
      positions[i * 3 + 1] = (rng() - 0.5) * 8;
      positions[i * 3 + 2] = (rng() - 0.5) * 42;
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    const material = new PointsMaterial({
      color: 0xd7b882,
      size: 0.065,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.dust = new Points(geometry, material);
    this.dust.frustumCulled = false;
    this.dust.visible = false;
    this.scene.add(this.dust);
  }

  update(dt, time, camera, biomeWeights, shelter = null) {
    this.elapsed += dt;
    const smoothing = 1 - Math.exp(-1.4 * dt);
    for (const key of WEIGHT_KEYS) {
      this.smoothedWeights[key] += ((biomeWeights[key] ?? 0) - this.smoothedWeights[key]) * smoothing;
    }
    const w = this.smoothedWeights;

    this.topColor.setRGB(0, 0, 0);
    this.horizonColor.setRGB(0, 0, 0);
    this.fogColor.setRGB(0, 0, 0);
    this.groundColor.setRGB(0, 0, 0);
    for (const key of PRESET_KEYS) {
      const preset = PRESET_COLORS[key];
      const amount = w[key];
      if (amount < 0.001) continue;
      this.topColor.r += preset.top.r * amount;
      this.topColor.g += preset.top.g * amount;
      this.topColor.b += preset.top.b * amount;
      this.horizonColor.r += preset.horizon.r * amount;
      this.horizonColor.g += preset.horizon.g * amount;
      this.horizonColor.b += preset.horizon.b * amount;
      this.fogColor.r += preset.fog.r * amount;
      this.fogColor.g += preset.fog.g * amount;
      this.fogColor.b += preset.fog.b * amount;
      this.groundColor.r += preset.ground.r * amount;
      this.groundColor.g += preset.ground.g * amount;
      this.groundColor.b += preset.ground.b * amount;
    }
    // Hold the biome sky aside, then tint it toward night. Doing it this way
    // means the tint is always a *blend*, so a biome's identity survives even at
    // the darkest point of the loop.
    this.baseTop.copy(this.topColor);
    this.baseHorizon.copy(this.horizonColor);
    this.baseFog.copy(this.fogColor);
    // Phase p: 0→1 over one full 30-minute loop. p = 0.25 is midday, p = 0.75
    // is the middle of the night. The factor rises to 1 at night and to 0 at
    // noon, and the sky colours are lerped toward the night palette by it.
    const p = (this.elapsed % DAY_NIGHT_SECONDS) / DAY_NIGHT_SECONDS;
    const nightFactor = 0.5 - 0.5 * Math.cos((p - 0.25) * Math.PI * 2);
    this.topColor.lerp(NIGHT_SKY.top, nightFactor);
    this.horizonColor.lerp(NIGHT_SKY.horizon, nightFactor);
    this.fogColor.lerp(NIGHT_SKY.fog, nightFactor * 0.7);
    // The sun disc is part of the sky box, so it sets with the sun; the world's
    // directional light is untouched, so a lamp still lights the ground at
    // midnight. The snowfield has no sun at any hour — day or night — its sky
    // is one flat overcast lid, so the disc is fully suppressed there.
    this.skyUniforms.sunVisibility.value = (1 - w.snow) * (1 - nightFactor * 0.92);
    this.scene.fog.color.copy(this.fogColor);
    // A touch more haze than the old 180 m-wide county needed: the county now
    // runs to the horizon, and the far tiles should dissolve before their edge.
    this.scene.fog.density = 0.0042 + w.snow * 0.0012 + w.desert * 0.0004;
    // The snowfield has no sun: the disc is gone (see sunVisibility above) and
    // the directional sunlight fades out with the snow weight, leaving only the
    // soft overcast hemisphere light. Every other biome keeps its full sun.
    this.sun.intensity = 2.4 * (1 - w.snow);
    this.skirtMaterial.color.copy(this.groundColor);

    // The shadow map only redraws cleanly when its grid is pinned to the world:
    // a camera that slides continuously makes every shadow edge crawl, and over
    // rolling terrain — where the ground shadows itself — that reads as a
    // constant shimmer. Snapping the light's target to whole shadow texels
    // means the map is identical until the walker crosses one, so the edges
    // stay still.
    const shadowCamera = this.sun.shadow.camera;
    const span = shadowCamera.right - shadowCamera.left;
    const texel = span / Math.max(1, this.sun.shadow.mapSize.x);
    const snap = (value) => Math.round(value / texel) * texel;
    const targetX = snap(camera.position.x);
    const targetZ = snap(camera.position.z);
    this.sun.target.position.set(targetX, camera.position.y - 2, targetZ);
    this.sun.position.set(targetX + SUN_OFFSET.x, camera.position.y - 2 + SUN_OFFSET.y, targetZ + SUN_OFFSET.z);
    this.sun.target.updateMatrixWorld();

    this.sky.position.set(camera.position.x, 0, camera.position.z);
    if (this.mountains) this.mountains.position.set(camera.position.x, 0, camera.position.z);
    this.skirt.position.set(camera.position.x, -21, camera.position.z);
    this.cloudGroup.position.set(camera.position.x, 0, camera.position.z);
    // Wheat country keeps the clearest sky: four faint clouds instead of
    // thirteen. Every other biome keeps the full deck.
    const cloudFade = 1 - w.wheat * 0.82;
    // Snow country has no clouds at all: its sky is one flat overcast lid, and
    // a white puff floating in it contradicts the whole idea.
    const cloudGone = 1 - smoothstep(0.25, 0.7, w.snow);
    for (let i = 0; i < this.clouds.length; i += 1) {
      const cloud = this.clouds[i];
      const keep = i < 4 ? 1 : Math.max(0, 1 - w.wheat * 1.4);
      cloud.sprite.material.opacity = cloud.baseOpacity * cloudFade * keep * cloudGone;
      cloud.sprite.visible = cloud.sprite.material.opacity > 0.02;
      cloud.sprite.position.x += cloud.drift * dt;
      if (cloud.sprite.position.x > 410) cloud.sprite.position.x = -410;
    }

    const snowVisibility = smoothstep(0.12, 0.58, w.snow);
    this.snow.visible = snowVisibility > 0.01;
    this.snow.material.opacity = snowVisibility * 0.92;
    if (this.snow.visible) {
      this.snow.position.set(camera.position.x, camera.position.y + 3, camera.position.z);
      const positions = this.snow.geometry.attributes.position;
      const array = positions.array;
      for (let i = 0; i < this.snowVelocities.length; i += 1) {
        const index = i * 3;
        array[index + 1] -= this.snowVelocities[i] * dt;
        array[index] += Math.sin(this.elapsed * 0.8 + i) * dt * 0.78 + dt * 0.35;
        array[index + 2] += Math.cos(this.elapsed * 0.6 + i * 0.7) * dt * 0.45;
        if (array[index + 1] < -12) {
          array[index + 1] = 12;
          array[index] = (this.snowRng() - 0.5) * 57;
          array[index + 2] = (this.snowRng() - 0.5) * 57;
        }
        if (array[index] > 28.5) array[index] = -28.5;
        if (array[index + 2] > 28.5) array[index + 2] = -28.5;
      }
      // Roofed spaces: the bore and the inside of a farmhouse. A flake that
      // drifts into either has fallen through a mountain or a roof, and snow in
      // the air indoors reads as a bug. Such a flake is parked below the ground
      // for a frame; the wrap above lifts it back into the sky at once, so the
      // flurry keeps its density everywhere it is allowed to fall.
      if (shelter) {
        const cx = camera.position.x;
        const cy = camera.position.y + 3;
        const cz = camera.position.z;
        const { bore, room } = shelter;
        const boreLow = bore ? bore.deck - 1.5 : 0;
        const boreHigh = bore ? bore.deck + bore.crown + 0.3 : 0;
        const cos = room ? Math.cos(room.rotation) : 1;
        const sin = room ? Math.sin(room.rotation) : 0;
        for (let i = 0; i < this.snowVelocities.length; i += 1) {
          const index = i * 3;
          const wx = cx + array[index];
          const wy = cy + array[index + 1];
          const wz = cz + array[index + 2];
          let roofed = false;
          if (bore && wy >= boreLow && wy <= boreHigh && wz >= bore.z0 && wz <= bore.z1) {
            roofed = Math.abs(wx - roadX(wz)) <= bore.half;
          }
          if (!roofed && room && wy >= room.floor && wy <= room.ceiling) {
            const dx = wx - room.x;
            const dz = wz - room.z;
            const lx = dx * cos - dz * sin;
            const lz = dx * sin + dz * cos;
            roofed = Math.abs(lx) <= room.halfW && Math.abs(lz) <= room.halfD;
          }
          if (roofed) array[index + 1] = -120;
        }
      }
      positions.needsUpdate = true;
    }

    const dustVisibility = smoothstep(0.18, 0.72, w.desert);
    this.dust.visible = dustVisibility > 0.01;
    this.dust.material.opacity = dustVisibility * 0.28;
    if (this.dust.visible) {
      this.dust.position.set(camera.position.x, camera.position.y - 1, camera.position.z);
      this.dust.rotation.y += dt * 0.014;
      const positions = this.dust.geometry.attributes.position;
      const array = positions.array;
      for (let i = 0; i < array.length; i += 3) {
        array[i] += Math.sin(this.elapsed * 0.32 + i) * dt * 0.24 + dt * 0.16;
        array[i + 1] += Math.cos(this.elapsed * 0.2 + i * 0.4) * dt * 0.06;
        if (array[i] > 21) array[i] = -21;
      }
      positions.needsUpdate = true;
    }
  }
}

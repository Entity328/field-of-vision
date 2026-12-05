import { BackSide, BufferAttribute, BufferGeometry, CircleGeometry, Color, ConeGeometry, DirectionalLight, Float32BufferAttribute, FogExp2, Group, HemisphereLight, Mesh, MeshStandardMaterial, Object3D, Points, PointsMaterial, ShaderMaterial, SphereGeometry, Sprite, SpriteMaterial, Vector3 } from 'three';
import { getCloudTexture, getSnowflakeTexture } from '../core/textures.js';
import { mulberry32 } from '../core/random.js';
import { smoothstep } from '../core/noise.js';

const SKY_PRESETS = {
  // Blue is the point in wheat and desert country: a high, clean sky with only
  // a pale wash at the horizon, the way it looks at noon in dry air.
  wheat: { top: 0x2f6fd6, horizon: 0xa9cdf2, fog: 0xc3d7ea, ground: 0x756347 },
  desert: { top: 0x2b6ad8, horizon: 0xb4d2ef, fog: 0xccdbe7, ground: 0x8d7250 },
  // Snow gets an overcast lid instead: no blue, no sun-drenched horizon, just a
  // flat grey gradient that the fog can disappear into.
  snow: { top: 0x8f99a3, horizon: 0xc6cbd0, fog: 0xbfc5c9, ground: 0x9ba7aa },
  plains: { top: 0x6d90b5, horizon: 0xe7d8b1, fog: 0xc4cea9, ground: 0x6d7c50 },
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

// The ring of cones on the skyline was a stand-in for a horizon. The county is
// streamed far enough now that it can fill that horizon itself, so the ring is
// off by default; flip this back on if the far edge ever wants its mountains.
const FAR_MOUNTAINS = false;

const SUN_OFFSET = new Vector3(56, 78, 32);
const PRESET_KEYS = Object.keys(SKY_PRESETS);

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

function createMountainRing() {
  const rng = mulberry32(77102);
  const parts = [];
  const count = 34;
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.1;
    const distance = 335 + rng() * 145;
    const radius = 65 + rng() * 105;
    const height = 32 + rng() * 74;
    const cone = new ConeGeometry(radius, height, 5 + Math.floor(rng() * 3), 1);
    cone.rotateY(rng() * Math.PI);
    cone.scale(1, 1, 0.72);
    cone.translate(Math.cos(angle) * distance, height * 0.5 - 17, Math.sin(angle) * distance);
    const color = new Color().setHSL(0.57 - rng() * 0.03, 0.12 + rng() * 0.08, 0.34 + rng() * 0.12);
    const countVerts = cone.attributes.position.count;
    const colors = new Float32Array(countVerts * 3);
    for (let v = 0; v < countVerts; v += 1) {
      colors[v * 3] = color.r;
      colors[v * 3 + 1] = color.g;
      colors[v * 3 + 2] = color.b;
    }
    cone.setAttribute('color', new BufferAttribute(colors, 3));
    parts.push(cone);
  }
  const geometry = mergeGeometries(parts);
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

function mergeGeometries(geometries) {
  // Import-free merge keeps startup lean; all geometries are non-indexed
  // cones with the same attributes.
  const positions = [];
  const normals = [];
  const colors = [];
  for (const geometry of geometries) {
    const nonIndexed = geometry.index ? geometry.toNonIndexed() : geometry;
    const pos = nonIndexed.attributes.position;
    const nor = nonIndexed.attributes.normal;
    const col = nonIndexed.attributes.color;
    for (let i = 0; i < pos.count; i += 1) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(nor.getX(i), nor.getY(i), nor.getZ(i));
      colors.push(col.getX(i), col.getY(i), col.getZ(i));
    }
    if (nonIndexed !== geometry) nonIndexed.dispose();
    geometry.dispose();
  }
  const merged = new BufferGeometry();
  merged.setAttribute('position', new Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  merged.setAttribute('color', new Float32BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

export class Environment {
  constructor(scene) {
    this.scene = scene;
    this.weights = { wheat: 1, desert: 0, snow: 0, plains: 0 };
    this.smoothedWeights = { wheat: 1, desert: 0, snow: 0, plains: 0 };
    this.topColor = new Color(SKY_PRESETS.wheat.top);
    this.horizonColor = new Color(SKY_PRESETS.wheat.horizon);
    this.fogColor = new Color(SKY_PRESETS.wheat.fog);
    this.groundColor = new Color(SKY_PRESETS.wheat.ground);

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
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.left = -52;
    this.sun.shadow.camera.right = 52;
    this.sun.shadow.camera.top = 52;
    this.sun.shadow.camera.bottom = -52;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 190;
    this.sun.shadow.bias = -0.00035;
    this.sun.shadow.normalBias = 0.03;
    this.sun.target = new Object3D();
    scene.add(this.sun);
    scene.add(this.sun.target);

    this.scene.fog = new FogExp2(this.fogColor.getHex(), 0.0035);

    this.mountains = FAR_MOUNTAINS ? createMountainRing() : null;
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
    const count = 1200;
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
    const count = 320;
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

  update(dt, time, camera, biomeWeights) {
    this.elapsed += dt;
    const smoothing = 1 - Math.exp(-1.4 * dt);
    for (const key of Object.keys(this.smoothedWeights)) {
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
    this.skyUniforms.sunVisibility.value = 1 - w.snow * 0.9;
    this.scene.fog.color.copy(this.fogColor);
    // A touch more haze than the old 180 m-wide county needed: the county now
    // runs to the horizon, and the far tiles should dissolve before their edge.
    this.scene.fog.density = 0.0034 + w.snow * 0.0014 + w.desert * 0.0004;
    this.skirtMaterial.color.copy(this.groundColor);

    this.sun.position.copy(camera.position).add(SUN_OFFSET);
    this.sun.target.position.set(camera.position.x, camera.position.y - 2, camera.position.z);
    this.sun.target.updateMatrixWorld();

    this.sky.position.set(camera.position.x, 0, camera.position.z);
    if (this.mountains) this.mountains.position.set(camera.position.x, 0, camera.position.z);
    this.skirt.position.set(camera.position.x, -21, camera.position.z);
    this.cloudGroup.position.set(camera.position.x, 0, camera.position.z);
    // Wheat country keeps the clearest sky: four faint clouds instead of
    // thirteen. Every other biome keeps the full deck.
    const cloudFade = 1 - w.wheat * 0.82;
    for (let i = 0; i < this.clouds.length; i += 1) {
      const cloud = this.clouds[i];
      const keep = i < 4 ? 1 : Math.max(0, 1 - w.wheat * 1.4);
      cloud.sprite.material.opacity = cloud.baseOpacity * cloudFade * keep;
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

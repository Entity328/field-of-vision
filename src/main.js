import './style.css';
import { ACESFilmicToneMapping, Clock, Color, MathUtils, PCFSoftShadowMap, PerspectiveCamera, Raycaster, SRGBColorSpace, Scene, Vector2, WebGLRenderer } from 'three';
import { DEFAULT_SEED, CHUNK_LENGTH } from './core/constants.js';
import { stringToSeed } from './core/random.js';
import { World } from './world/world.js';
import { Environment } from './world/environment.js';
import { Player } from './player/player.js';
import { Hud } from './ui/hud.js';
import { SIGN_PHRASES } from './world/signs.js';
import { roadX, roadY } from './world/road.js';
import { Ambience } from './audio/ambience.js';
import { TouchControls } from './ui/touch.js';

const params = new URLSearchParams(window.location.search);
const seedText = params.get('seed') ?? String(DEFAULT_SEED);
const seed = stringToSeed(seedText);

// Touch devices have no pointer lock and no keyboard, so they get an analog
// stick, a drag-to-look surface and two round buttons. ?touch=1 forces the
// touch build anywhere, which is how the phone layout gets tested on a desktop.
const coarsePointer = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
const touchParam = params.get('touch');
const IS_TOUCH = touchParam === null ? coarsePointer : touchParam !== '0';
document.documentElement.classList.toggle('is-touch', IS_TOUCH);
document.documentElement.classList.toggle('is-ios', /iPad|iPhone|iPod/.test(navigator.userAgent));

const appElement = document.getElementById('app');
const canvas = document.getElementById('game');
let renderer;
try {
  renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    alpha: false,
  });
} catch (error) {
  document.getElementById('loaderLabel').textContent = '这个浏览器没能打开 WebGL。换一个浏览器再试试。';
  throw error;
}
// A phone at devicePixelRatio 3 would render nine times the pixels of a phone
// at 1; capping is the difference between a slideshow and a walk.
let maxPixelRatio = Math.min(window.devicePixelRatio || 1, IS_TOUCH ? 1.5 : 2);
renderer.setPixelRatio(maxPixelRatio);
renderer.setSize(appElement.clientWidth || window.innerWidth, appElement.clientHeight || window.innerHeight, false);
renderer.outputColorSpace = SRGBColorSpace;
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = PCFSoftShadowMap;

// iOS reclaims WebGL contexts when the browser is put away for a while. There
// is no clean way back, so say so plainly instead of showing a frozen field.
canvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  player?.releaseLock();
  hud.loader.classList.remove('is-hidden');
  const label = document.getElementById('loaderLabel');
  if (label) label.textContent = '显卡把画面收走了，点一下重新加载。';
  document.getElementById('loader').addEventListener('click', () => window.location.reload(), { once: true });
});

const scene = new Scene();
scene.background = new Color(0x141a15);
const camera = new PerspectiveCamera(
  68,
  (appElement.clientWidth || window.innerWidth) / (appElement.clientHeight || window.innerHeight),
  0.1,
  1600,
);
camera.rotation.order = 'YXZ';

const hud = new Hud({ seed });
const ambience = new Ambience();
let world = null;
let environment = null;
let player = null;
let started = false;
let paused = false;
let reading = false;
let introTime = 0;
let touchControls = null;

function setLoading(progress, label) {
  hud.setLoading(progress, label);
}

function waitForFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

async function loadFonts() {
  if (!document.fonts) return;
  try {
    const chinese = SIGN_PHRASES.map((item) => item.phrase).join('') + '麦田公路雪原荒漠平原正在铺一条柏油路';
    await Promise.race([
      Promise.all([
        document.fonts.load('600 48px "Noto Serif SC Variable"', chinese),
        document.fonts.load('500 14px "Noto Sans SC Variable"', chinese),
        document.fonts.ready,
      ]),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
  } catch {
    // System fonts remain a perfectly serviceable fallback.
  }
}

function startPlayerAndWorld() {
  const spawn = world.getSpawn();
  player = new Player({
    camera,
    world,
    canvas,
    onLockChange: handleLockChange,
  });
  player.setSpawn(spawn);
  player.onFootstep = (data) => ambience.footstep(data);
  player.touchMode = IS_TOUCH;
  if (IS_TOUCH) {
    touchControls = new TouchControls({
      player,
      onInteract: () => tryReadSign(),
      onPause: () => {
        if (started && !reading) player.releaseLock();
      },
      onSound: () => toggleSound(),
    });
  }
  hud.attachWorld(world);
  hud.setSeed(seed);
  hud.updateBiome(world.getDominantBiome(spawn.z), world, spawn.z);
}

function handleLockChange(locked) {
  if (locked) {
    paused = false;
    hud.hidePause();
    return;
  }
  if (reading || !started) return;
  paused = true;
  player.keys.clear();
  touchControls?.reset();
  const biome = world.getDominantBiome(player.position.z);
  hud.showPause({
    distance: player.distanceTravelled,
    biomeName: world.biomes.definition(biome).name,
  });
}

function beginPlay() {
  if (!player) return;
  started = true;
  paused = false;
  reading = false;
  hud.enterGame();
  hud.hidePause();
  player.active = true;
  // iOS only unlocks audio inside a real user gesture; this click is it.
  ambience.start().catch(() => {});
  player.requestLock();
}

function toggleSound() {
  const enabled = ambience.toggle();
  hud.flash(enabled ? '声音：开' : '声音：关');
}

/** Shared by the E key and by tapping the prompt pill on a phone. */
function tryReadSign() {
  if (!player || !started || paused || reading || !player.locked) return;
  const sign = world.getNearestSign(player.position, 5.2);
  if (sign) openSign(sign);
}

function reseed(value) {
  const url = new URL(window.location.href);
  url.searchParams.set('seed', String(value));
  window.location.href = url.toString();
}

async function boot() {
  hud.bindStartControls({ onStart: beginPlay, onReseed: reseed });
  setLoading(0.04, '等待字体与风…');
  await waitForFrame();
  await loadFonts();
  setLoading(0.1, '先画出公路…');
  await waitForFrame();

  environment = new Environment(scene);
  setLoading(0.14, '把地形压平在公路两侧…');
  await waitForFrame();

  world = new World(scene, seed, {
    onProgress: (progress) => {
      setLoading(0.14 + progress * 0.82, progress < 0.55 ? '种下麦子和骆驼刺…' : '把路牌钉进土里…');
    },
  });
  startPlayerAndWorld();
  world.loadInitialAround(player.position.z);
  hud.attachWorld(world);
  hud.updateBiome(world.getDominantBiome(player.position.z), world, player.position.z);
  hud.setLoading(1, '路已经很长了。');
  await waitForFrame();
  hud.hideLoader();
  hud.showStart();
}

function openSign(sign) {
  if (!sign) return;
  reading = true;
  ambience.signOpen();
  hud.openReader(sign);
  player.releaseLock();
  player.keys.clear();
}

hud.onReaderClose = () => {
  reading = false;
  if (started) {
    player.requestLock();
  }
};

window.addEventListener('keydown', (event) => {
  if (event.repeat) return;
  if (event.code === 'KeyE') {
    if (reading) {
      event.preventDefault();
      hud.closeReader();
      return;
    }
    if (player?.locked) {
      event.preventDefault();
      tryReadSign();
    }
  }
  if (event.code === 'Escape' && reading) {
    event.preventDefault();
    hud.closeReader();
  }
  if (event.code === 'KeyM' && started) toggleSound();
});

document.getElementById('pauseScreen').addEventListener('click', (event) => {
  if (event.target.id === 'pauseScreen') beginPlay();
});

// Tapping the dark area around a note closes it, the way a thumb expects.
document.getElementById('signReader').addEventListener('click', (event) => {
  if (event.target.id === 'signReader') hud.closeReader();
});

function resizeRenderer() {
  if (!renderer) return;
  const width = appElement.clientWidth || window.innerWidth;
  const height = appElement.clientHeight || window.innerHeight;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
  renderer.setSize(width, height, false);
}

window.addEventListener('resize', resizeRenderer);
// iOS reports the toolbar collapsing only through visualViewport.
window.visualViewport?.addEventListener('resize', resizeRenderer);
window.addEventListener('orientationchange', () => setTimeout(resizeRenderer, 220));

// A phone that is put away should stop walking (and stop its audio) instead of
// running in the background until the battery gives out.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (started && !paused && !reading) player?.releaseLock();
    return;
  }
  ambience.ctx?.resume?.().catch(() => {});
});

const clock = new Clock();
// One downscale, only if the first seconds are slow: cheaper than a settings
// menu, and it keeps a mid-range phone from rendering at 20 fps forever.
let frameTime = 0;
let frameSamples = 0;
let qualitySettled = false;

function updateIntroCamera() {
  introTime += 0.016;
  const sway = Math.sin(introTime * 0.16) * 0.12;
  camera.position.set(
    player.position.x + Math.sin(introTime * 0.3) * 0.18,
    player.position.y + Math.sin(introTime * 0.45) * 0.035,
    player.position.z,
  );
  camera.rotation.set(-0.018 + Math.sin(introTime * 0.22) * 0.008, Math.PI + sway, 0);
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const time = clock.elapsedTime;

  if (!world || !environment || !player) {
    renderer.render(scene, camera);
    return;
  }

  if (!qualitySettled && started) {
    frameTime += dt;
    frameSamples += 1;
    if (frameSamples >= 120) {
      qualitySettled = true;
      if (frameTime / frameSamples > 0.042 && maxPixelRatio > 1) {
        maxPixelRatio = 1;
        resizeRenderer();
      }
    }
  }

  if (player.locked && !paused && !reading) {
    player.update(dt);
    world.update(player.position.x, player.position.z);
    world.updateTime(time);
  } else if (!started) {
    updateIntroCamera();
  }

  const activeCameraZ = player.position.z;
  const weights = world.getBiomeWeights(activeCameraZ);
  environment.update(dt, time, camera, weights);
  ambience.setEnvironment(weights, paused || reading || !started);
  hud.updateBiome(world.getDominantBiome(activeCameraZ), world, activeCameraZ);

  const nearSign = started && !paused && !reading ? world.getNearestSign(player.position, 5.2) : null;
  if (nearSign) {
    hud.setPrompt(hud.readSet.has(nearSign.worldKey) ? '再看一眼路牌' : '读一读路牌');
  } else {
    hud.setPrompt(null);
  }

  if (started) hud.update(player, world, dt);
  renderer.render(scene, camera);
}

boot()
  .then(() => {
    animate();
    // A small, deliberately quiet debug surface for inspecting generated
    // counties and taking screenshots.
    window.__wheatfield = {
      get world() {
        return world;
      },
      get player() {
        return player;
      },
      get environment() {
        return environment;
      },
      enterGame() {
        started = true;
        paused = false;
        reading = false;
        hud.hideLoader();
        hud.enterGame();
        hud.hidePause();
        player.active = true;
        player.camera.position.copy(player.position);
        player.camera.rotation.set(player.pitch, player.yaw, 0);
      },
      setView(yaw = Math.PI, pitch = -0.02) {
        player.yaw = yaw;
        player.pitch = pitch;
        player.camera.rotation.set(pitch, yaw, 0);
      },
      hideHud() {
        hud.hud.classList.add('is-hidden');
      },
      teleport(z, offset = 1.6) {
        const x = roadX(z) + offset;
        player.position.x = x;
        player.position.z = z;
        player.feetY = world.surfaceHeight(x, z);
        player.velocity.set(0, 0, 0);
        player.distanceTravelled = 0;
        world.update(x, z);
        player.camera.position.set(x, player.feetY + 1.72, z);
        hud.updateBiome(world.getDominantBiome(z), world, z);
      },
      findBiome(key, startZ = 0) {
        for (let z = startZ; z < startZ + CHUNK_LENGTH * 300; z += 16) {
          if (world.biomes.dominantAt(z) === key) return z;
        }
        return 0;
      },
      /** Free camera for screenshots: put the eye at a point and look at another. */
      flyTo({ x, y, z, tx, ty, tz, yaw, pitch = -0.05 }) {
        if (!player) return null;
        if (tx !== undefined) {
          const dx = tx - x;
          const dy = ty - y;
          const dz = tz - z;
          yaw = Math.atan2(-dx, -dz);
          pitch = Math.atan2(dy, Math.hypot(dx, dz));
        }
        const heading = yaw ?? Math.PI;
        const tilt = MathUtils.clamp(pitch, -1.3, 1.3);
        player.position.set(x, y - 1.72, z);
        player.feetY = y - 1.72;
        player.velocity.set(0, 0, 0);
        player.yaw = heading;
        player.pitch = tilt;
        player.locked = false;
        world.update(x, z);
        camera.position.set(x, y, z);
        camera.rotation.set(tilt, heading, 0);
        hud.updateBiome(world.getDominantBiome(z), world, z);
        return { yaw: heading, pitch: tilt };
      },
      /** Summary of the structures around a region, handy for scripting shots. */
      structuresNear(startRegion = 0, count = 6) {
        const out = [];
        for (let i = startRegion; i < startRegion + count; i += 1) {
          const plan = world.landform.planFor(i);
          for (const feature of plan.features) {
            out.push({
              region: i,
              kind: feature.kind,
              z0: feature.z0,
              z1: feature.z1,
              x0: roadX(feature.z0),
              x1: roadX(feature.z1),
              deck0: roadY(feature.z0),
              deck1: roadY(feature.z1),
              ground: world.landform.groundAt((feature.z0 + feature.z1) / 2),
            });
          }
        }
        return out;
      },
      render() {
        renderer.render(scene, camera);
      },
      /**
       * Semantic viewport map: casts a ray per cell and reports what is seen.
       * T terrain, = asphalt, B bridge deck, p pier, L tunnel lining,
       * O portal, * lamp, V vegetation, H building, S sign, R roadside, . sky.
       */
      describeView(cols = 60, rows = 26) {
        camera.updateMatrixWorld(true);
        camera.updateProjectionMatrix();
        const raycaster = new Raycaster();
        const ndc = new Vector2();
        const targets = [];
        world.root.traverse((object) => {
          if (!object.isMesh && !object.isSprite) return;
          targets.push(object);
        });
        const label = (object) => {
          const names = [];
          let node = object;
          for (let depth = 0; depth < 4 && node; depth += 1) {
            if (node.name) names.push(node.name);
            node = node.parent;
          }
          const key = names.join('|');
          if (key.includes('tunnel-portal')) return 'O';
          if (key.includes('tunnel-lining')) return 'L';
          if (key.includes('tunnel-lamps')) return '*';
          if (key.includes('tunnel-curb')) return 'c';
          if (key.includes('bridge-deck')) return 'B';
          if (key.includes('bridge-piers')) return 'p';
          if (key.includes('asphalt')) return '=';
          if (key.includes('terrain')) return 'T';
          if (key.includes('vegetation')) return 'V';
          if (key.includes('roadside')) return 'R';
          if (key.includes('sign')) return 'S';
          if (key.includes('farmstead')) return 'H';
          return '?';
        };
        const lines = [];
        const distances = [];
        for (let row = 0; row < rows; row += 1) {
          let line = '';
          let depthLine = '';
          for (let col = 0; col < cols; col += 1) {
            ndc.set(((col + 0.5) / cols) * 2 - 1, -(((row + 0.5) / rows) * 2 - 1));
            raycaster.setFromCamera(ndc, camera);
            const hit = raycaster.intersectObjects(targets, false)[0];
            if (!hit) {
              line += '.';
              depthLine += '.';
              continue;
            }
            line += label(hit.object);
            const d = Math.min(9, Math.floor(hit.distance / 12));
            depthLine += '0123456789'[d];
          }
          lines.push(line);
          distances.push(depthLine);
        }
        return { keys: 'T terrain = road B bridge-deck p pier L lining O portal * lamp V plants R roadside H house S sign . sky', lines, distances };
      },
    };
  })
  .catch((error) => {
    console.error(error);
    const label = document.getElementById('loaderLabel');
    if (label) label.textContent = '生成世界时出了点问题，请刷新页面。';
  });

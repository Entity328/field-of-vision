import './style.css';
import { ACESFilmicToneMapping, Color, Group, MathUtils, PCFShadowMap, PCFSoftShadowMap, PerspectiveCamera, Raycaster, SRGBColorSpace, Scene, Timer, Vector2, Vector3, WebGLRenderer } from 'three';
import { DEFAULT_SEED, CHUNK_LENGTH, FUEL_RANGE, PLAYER_EYE, BARREL_WEIGHT, INVENTORY_MAX_WEIGHT } from './core/constants.js';
import { stringToSeed } from './core/random.js';
import { World } from './world/world.js';
import { Environment } from './world/environment.js';
import { Player } from './player/player.js';
import { Hud } from './ui/hud.js';
import { getSignPhrases } from './world/signs.js';
import { applySignConfig } from './world/phrases.js';
import { dominantKey } from './world/biomes.js';
import { roadX, roadY } from './world/road.js';
import { Ambience } from './audio/ambience.js';
import { TouchControls } from './ui/touch.js';
import { AuthScreen } from './ui/auth.js';
import { Multiplayer } from './net/multiplayer.js';
import { logout } from './net/api.js';
import { loadWorldState, saveWorldState } from './net/worldState.js';
import { RemotePlayers } from './world/remotePlayers.js';
import { carAction } from './player/actions.js';
import { ITEMS, sanitizeInventory } from './player/inventory.js';
import { loadModelTemplate, instantiate, modelUrl, countTriangles } from './world/models.js';
import { stationArrivals } from './world/vehicles.js';
import { createDaggerView } from './player/dagger.js';
import { applyStab, MAX_HEALTH, STAB_COOLDOWN, STAB_RANGE, stabPart } from './player/combat.js';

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

// Integrated graphics (UHD 620, Mali, Adreno...) cannot carry the full wheat
// field at native multi-sampling. Ask the driver what it is before the renderer
// exists, then drop MSAA, shadows and pixel ratio for those machines.
function detectLowEnd() {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    // Apple silicon on an iPad is not a UHD 620: an M-series iPad gets the full
    // build, and only the genuinely small machines fall through to low.
    if (/Apple GPU|Apple M\d/i.test(name)) return (navigator.hardwareConcurrency ?? 8) <= 4;
    if (/UHD|HD Graphics|Iris|Mali|Adreno|PowerVR|Intel/i.test(name)) return true;
  } catch {
    // If the probe fails, assume a modest machine rather than a fast one.
    return true;
  }
  return (navigator.hardwareConcurrency ?? 8) <= 4;
}
const qualityParam = params.get('quality');
const LOW_END = qualityParam === null ? detectLowEnd() : qualityParam === 'low';

let renderer;
try {
  renderer = new WebGLRenderer({
    canvas,
    antialias: !LOW_END,
    powerPreference: 'high-performance',
    alpha: false,
  });
} catch (error) {
  document.getElementById('loaderLabel').textContent = '这个浏览器没能打开 WebGL。换一个浏览器再试试。';
  throw error;
}
// A phone at devicePixelRatio 3 would render nine times the pixels of a phone
// at 1; capping is the difference between a slideshow and a walk. A laptop on
// integrated graphics gets one render target pixel per screen pixel.
let maxPixelRatio = Math.min(window.devicePixelRatio || 1, LOW_END ? 1 : IS_TOUCH ? 2 : 1.5);
renderer.setPixelRatio(maxPixelRatio);
renderer.setSize(appElement.clientWidth || window.innerWidth, appElement.clientHeight || window.innerHeight, false);
renderer.outputColorSpace = SRGBColorSpace;
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = LOW_END ? PCFShadowMap : PCFSoftShadowMap;

// Diagnostic handshake for the /api/debug page: report what WebGL the renderer
// actually got, so a blank scene without a JS error points at the GPU instead of
// a blind spot in our own code. Only sent when the debug page asked for it.
try {
  if (params.get('debug') === '1' && window.parent !== window) {
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    let gpu = null;
    try {
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      if (info && gl) gpu = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
    } catch { /* gpu stays null */ }
    window.parent.postMessage({
      __wheatfieldDebug: true,
      webgl: gl ? (gl.isContextLost() ? 'lost' : 'ok') : 'none',
      gpu,
      lowEnd: LOW_END,
      bundle: import.meta.env.DEV ? 'dev' : 'dist',
    }, location.origin);
  }
} catch { /* not in an iframe; nothing to report to */ }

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
const DIR = new Vector3(); // scratch: dagger aim, reused per stab


/** Builds the dagger and hangs it off the camera. Called once, at boot. */
function initDagger() {
  daggerView = createDaggerView();
  camera.add(daggerView);
  daggerView.visible = false;
}

/**
 * The stab itself: aims from the eye along the camera direction and asks the
 * server who was in the way, if anybody. The server decides the damage and
 * tells the whole county; the client only fires and plays the thrust.
 */
function tryStab() {
  if (!player || !started || paused || reading) return false;
  if (player.hotSlot !== 0 || player.car) return false;
  const now = performance.now();
  if (now < nextStabAt) return false;
  nextStabAt = now + STAB_COOLDOWN * 1000;
  // Aim from the eye along the view. remotePlayers.hitTest does the geometry.
  camera.getWorldDirection(DIR);
  const hit = remotePlayers?.hitTest(camera.position, DIR, STAB_RANGE) ?? null;
  if (hit) {
    multiplayer?.sendStab(hit.id, hit.part);
    hud.flash('刺中');
  }
  stabKick = 1;
  return true;
}
const ambience = new Ambience();
let world = null;
let environment = null;
let player = null;
let started = false;
let paused = false;
let reading = false;
let introTime = 0;
let touchControls = null;
let authScreen = null;
let multiplayer = null;
let remotePlayers = null;
let account = null;
let openDoor = null;
// The spot the server handed back on sign-in, kept so the HUD can say why the
// walk did not start at the usual first field.
let resumedSpot = null;
// The version string of the model this account has uploaded, or null. The
// server owns it; the client only mirrors it to know what to fetch.
let myModelVersion = null;
// The mannequin used to look at your own model when nobody else is around.
let modelPreview = null;
// The dagger in hand, parented to the camera so it rides the view, and the
// cooldown of the next stab. It is only there (and only draws) while the
// hotbar slot 1 is selected.
let daggerView = null;
let nextStabAt = 0;
// The stab animation: a thrust that eases out over a few frames. 0 means idle,
// 1 is the full lunge.
let stabKick = 0;
// When the last per-frame error was shown, so the overlay does not spam.
let lastFrameErrorAt = 0;

function setLoading(progress, label) {
  hud.setLoading(progress, label);
}

/**
 * Sign copy can be overridden without a rebuild: public/phrases.json is fetched
 * before the first sign is built. A missing or broken file simply leaves the
 * defaults from src/world/phrases.js in place.
 */
async function loadPhrases() {
  const url = `${import.meta.env.BASE_URL}phrases.json`;
  try {
    const response = await Promise.race([
      fetch(url, { cache: 'no-cache' }),
      new Promise((resolve) => setTimeout(() => resolve(null), 2500)),
    ]);
    if (!response || !response.ok) return;
    applySignConfig(await response.json());
  } catch {
    // Offline or a bare file server: the built-in copy is the fallback.
  }
}

function waitForFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

async function loadFonts() {
  if (!document.fonts) return;
  try {
    const chinese = getSignPhrases().map((item) => item.phrase).join('') + '麦田公路雪原荒漠平原正在铺一条柏油路';
    await Promise.race([
      Promise.all([
        document.fonts.load('600 48px "Noto Serif SC Variable"', chinese),
        document.fonts.load('500 14px "Noto Sans SC Variable"', chinese),
        // The mile plates and route plates are drawn on canvases, which never
        // trigger a font load on their own.
        document.fonts.load('600 20px "Noto Sans SC Variable"', chinese),
        document.fonts.ready,
      ]),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
  } catch {
    // System fonts remain a perfectly serviceable fallback.
  }
}

/**
 * The drums in hand are the walker's, not the county's, so they outlive a
 * refresh: a JSON line in localStorage under this seed, next to the "signs I
 * have read" list. Coming back to the game is the same walker carrying the
 * same drums — only the position comes from the server.
 */
/**
 * The bag as the server remembers it for this county.
 *
 * It used to live in localStorage, which meant it only survived a failed walk
 * on the same browser. Now it is a column on the account's position record:
 * the walker's own drums, kept where the walker is kept.
 */
function savedInventory() {
  const resume = account?.resume;
  if (!resume || String(resume.seed) !== String(seed)) return null;
  return resume.inventory ?? null;
}

/**
 * The car this account has been using, once the walker has got out of it.
 *
 * A car belongs to the county, but the spot it stands on is the result of a
 * walk: the car was generated on a verge somewhere and then driven. That spot
 * is therefore saved next to the walker's own position, by the server (see
 * `positions.car_state` in store.mjs), and not with the county's seed.
 */
let parkedVehicle = null;

/**
 * What the server should keep about that car: which one, where it stands, and
 * how much is left in the tank. While the walker is sitting in it the car's
 * spot *is* the walker's, and the server fills those numbers in itself.
 */
function carStateForServer() {
  if (!player) return null;
  const driven = player.car;
  const vehicle = driven ? driven.vehicle : parkedVehicle;
  if (!vehicle || typeof vehicle.worldKey !== 'string') return null;
  const x = driven ? driven.x : vehicle.x;
  const y = driven ? driven.y : vehicle.y;
  const z = driven ? driven.z : vehicle.z;
  const fuel = driven ? driven.fuel : vehicle.fuel;
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  return {
    worldKey: vehicle.worldKey,
    x,
    y,
    z,
    yaw: driven ? driven.yaw : vehicle.yaw,
    // Whole metres: the tank drains by the metre driven, and a number that
    // changes every frame is a payload that changes every frame.
    fuel: Number.isFinite(fuel) ? Math.max(0, Math.round(fuel)) : 0,
    color: vehicle.color,
    abandoned: Boolean(vehicle.abandoned),
    driving: Boolean(driven),
  };
}

// --------------------------------------------------------------- world file
// The county keeps its own state (moved cars, drums left at stations) in a
// world file on the server, one per seed. Changes are queued by World and sent
// as small patches: on the interaction that caused them, once a second while a
// car is moving, and when the page is being put away.
let worldSaveAt = 0;

function flushWorldState() {
  if (!world || !world.hasWorldChanges()) return false;
  const patch = world.takeWorldPatch();
  saveWorldState(seed, patch).then((ok) => {
    // The server was out of reach: keep the patch and try with the next flush.
    if (!ok) world.restoreWorldPatch(patch);
  });
  return true;
}

/** The saved car record for this county, if it belongs to the seed being loaded. */
function savedCarState() {
  const resume = account?.resume;
  if (!resume || String(resume.seed) !== String(seed)) return null;
  return resume.carState ?? null;
}

/**
 * Brings the walker's car back to the spot they left it at.
 *
 * The county is generated from its seed, so a car saved at (x, z) is exactly
 * where it belongs this time: its plan spot stays empty and it is parked where
 * the record says. If the walker left while sitting in it, they come back in
 * the driving seat — the walker is put down on the same coordinates, so the
 * alternative is standing inside the car you cannot see.
 */
function restoreCar() {
  const record = savedCarState();
  if (!record) return null;
  const vehicle = world.restoreVehicle(record);
  if (!vehicle) return null;
  parkedVehicle = vehicle;
  // An account record from before world files has no entry in the county's
  // state yet: queue it so the car is pinned where it stands from now on.
  world.queueVehicle(vehicle);
  const resumed = resumePoint();
  const distance = Math.hypot(player.position.x - vehicle.x, player.position.z - vehicle.z);
  if (resumed && record.driving && distance < 5) player.enterVehicle(vehicle);
  return vehicle;
}

/**
 * Puts the walker back where this account last left this county.
 *
 * The server answers every sign-in with `resume`, a position it recorded when
 * the socket closed (and every thirty seconds in between). It is only honoured
 * when it belongs to the seed being loaded — coordinates mean nothing in a
 * county you have never walked — and an explicit `?z=` still wins, because that
 * flag exists to inspect a specific place.
 */
function resumePoint() {
  const resume = account?.resume;
  if (!resume) return null;
  if (String(resume.seed) !== String(seed)) return null;
  if (params.get('z')) return null;
  if (!Number.isFinite(resume.x) || !Number.isFinite(resume.z)) return null;
  return resume;
}

function applyResume() {
  const resume = resumePoint();
  if (!resume) return null;
  world.startX = resume.x;
  world.startZ = resume.z;
  return resume;
}

function startPlayerAndWorld() {
  clearModelPreview();
  const resumed = applyResume();
  resumedSpot = resumed;
  const spawn = world.getSpawn();
  player = new Player({
    camera,
    world,
    canvas,
    onLockChange: handleLockChange,
  });
  player.setSpawn(spawn);
  player.inventory = sanitizeInventory(savedInventory());
  if (resumed && Number.isFinite(resumed.yaw)) {
    player.yaw = resumed.yaw;
    player.camera.rotation.set(player.pitch, player.yaw, 0);
  }
  // Before a single chunk is built, so the county never grows a second copy of
  // a car on its plan spot.
  restoreCar();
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
      onHotbar: () => toggleHotbar(),
      onTeleport: () => {
        // The button is always on screen; say why it did nothing rather than
        // open a card that cannot list anybody.
        if (!multiplayer) {
          hud.flash('离线漫游时没有人可以传送');
          return;
        }
        toggleTeleportPicker();
      },
      onChat: () => {
        if (!hud.openChat()) return;
        if (player) {
          player.keys.clear();
          player.inputBlocked = true;
        }
      },
      onInventory: () => toggleInventory(),
    });
  }
  hud.attachWorld(world);
  hud.setSeed(seed);
  hud.updateBiome(world.getDominantBiome(spawn.z), world, spawn.z);
  attachSession();
}

/**
 * Binds the county to whoever is at the door: the shared world when there is an
 * account, nothing at all when the walk is offline. Called once at boot and
 * again after a switch, so the same build serves both.
 */
function attachSession() {
  // The status line belongs to whoever is signed in.
  if (!account) setModelStatus('未上传 · 用默认小人');
  hud.setAccount(account?.name ?? null);
  hud.setIp(account ? account.ip : undefined);
  hud.setPing(null);
  if (!account) {
    hud.setOnline(-1);
    return;
  }
  remotePlayers ??= new RemotePlayers({ scene, materials: world.materials });
  multiplayer?.disconnect();
  remotePlayers.dispose();
  multiplayer = new Multiplayer({
    seed: String(seed),
    onRoster: (players, context) => {
      remotePlayers.setRoster(players, context);
      if (players) hud.setOnline(Math.max(0, remotePlayers.count));
      if (context && context.selfIp !== undefined) hud.setIp(context.selfIp || null);
    },
    onStatus: (status) => {
      hud.setOnline(status === 'online' ? remotePlayers.count : -1);
      if (status !== 'online') hud.setPing(null);
    },
    onLatency: (ms) => hud.setPing(ms),
    onChat: ({ name, text }) => hud.addChat({ name, text }),
    onChatSlow: () => hud.addChat({ text: '说得太快了，缓一缓' }),
    onTeleportRequest: ({ from, name }) => {
      // Only one card at a time: a second request replaces the first, which is
      // also what the server does with the pending set.
      hud.hideTeleportRequest();
      hud.showTeleportRequest({ name }, (accept) => {
        multiplayer?.answerTeleport(from, accept);
        hud.flash(accept ? `让 ${name} 过来了` : `拒绝了 ${name}`);
      });
    },
    onTeleportAnswer: ({ name, accept, reason, x, z, yaw }) => {
      if (accept && Number.isFinite(x) && Number.isFinite(z)) {
        placePlayerAt(x, z, yaw);
        hud.flash(`到了 ${name} 那里`);
        return;
      }
      hud.flash(teleportRefusal(name, reason));
    },
    onTeleportCancel: ({ name }) => {
      hud.hideTeleportRequest();
      hud.flash(`${name ?? '对方'} 取消了请求`);
    },
    onStab: ({ to, part, dead }) => {
      // The victim is a different peer than the stabber, so the server reports
      // who it was on; only that walker's own client takes the hit.
      if (to === multiplayer?.selfId) {
        takeStab(part);
        if (!dead) hud.flash(`被刺中 · ${part === 'upper' ? '90' : '40'} 生命`);
      } else {
        hud.flash('刺中');
      }
    },
  });
  multiplayer.onKicked = () => {
    // The same account opened somewhere else. Stay in the county, but alone.
    remotePlayers.dispose();
    hud.setOnline(null);
    hud.flash('这个账号已经在另一个窗口里继续了');
  };
  if (started && !paused) multiplayer.connect();
  hud.setOnline(0);
}

function handleLockChange(locked) {
  if (locked) {
    paused = false;
    hud.hidePause();
    return;
  }
  hud.closeTeleportPicker();
  closeInventory();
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

/**
 * Leaving the account. Both paths drop the session on the server, stop the
 * socket and come back to the door — "switch" lands on a form with the name
 * already filled in, "sign out" on an empty one.
 */
/**
 * The door is answered. The first time it starts the county; after a sign-out
 * or a switch the county is already standing, so the answer only re-binds the
 * session and goes back to the menu.
 */
/**
 * Moves an already-running walker to the spot this account last left this
 * county at. Used when somebody signs in without reloading the page — a switch
 * of accounts, or coming back from the door — where the county is already built
 * and only the body has to move.
 */
/**
 * Puts the walker down at a specific place, standing on the ground there.
 *
 * The ground height is recomputed from the seed rather than taken from the
 * caller: the world is deterministic, and a position that came from the network
 * should not be trusted to say how high the ground is.
 */
function placePlayerAt(x, z, yaw = null) {
  if (!player || !world) return false;
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  player.position.set(x, player.position.y, z);
  player.feetY = world.surfaceHeight(x, z);
  player.position.y = player.feetY + PLAYER_EYE;
  // A teleport must not be eased away: drop the smoothing state entirely.
  player.eyeY = null;
  player.eyeTarget = null;
  player.velocity.set(0, 0, 0);
  player.onGround = true;
  if (Number.isFinite(yaw)) player.yaw = yaw;
  world.update(x, z);
  player.camera.position.set(x, player.position.y, z);
  player.camera.rotation.set(player.pitch, player.yaw, 0);
  return true;
}

function restoreWalk() {
  const resume = resumePoint();
  if (!resume) return false;
  return placePlayerAt(resume.x, resume.z, resume.yaw);
}

function answerDoor(user) {
  account = user ?? null;
  if (world && player) {
    attachSession();
    if (restoreWalk()) hud.flash('接着上次的位置');
    authScreen?.hide();
    started = false;
    paused = false;
    reading = false;
    hud.showStart();
    return;
  }
  openDoor();
}

async function leaveAccount({ switching }) {
  // Whatever the walker just did to the county goes out before the socket and
  // the page go away.
  if (player?.car && world) world.queueDrivenVehicle(player.car);
  flushWorldState();
  if (multiplayer) {
    multiplayer.disconnect();
    multiplayer = null;
  }
  remotePlayers?.dispose();
  hud.setOnline(null);
  hud.setAccount(null);
  await logout();
  if (authScreen) {
    await authScreen.signOut({ switching });
  } else {
    window.location.reload();
  }
}

/**
 * `/tp-store`: put the walker on the forecourt of the nearest filling station,
 * or the car they are driving, wherever they are. The station comes from the
 * plan grid (see world.getNearestStation), so this works before its chunk has
 * loaded; the chunk stream catches up a frame or two later, the same way it
 * does after any other teleport.
 */
function teleportToNearestStore() {
  if (!player || !world) return;
  const station = world.getNearestStation(player.position);
  if (!station) {
    hud.addChat({ text: '附近没有加油站' });
    return;
  }
  const jumped = Math.hypot(station.x - player.position.x, station.z - player.position.z);
  const at = stationArrivals(station);
  if (player.car) {
    // The driver and the car are one thing, so the whole car moves: a
    // walker-only teleport would be undone by the next frame of car physics.
    const car = player.car;
    car.x = at.car.x;
    car.z = at.car.z;
    car.y = at.car.y;
    car.yaw = at.car.yaw;
    car.speed = 0;
    car.vehicle.group.position.set(at.car.x, at.car.y, at.car.z);
    car.vehicle.group.rotation.set(0, at.car.yaw, 0);
    player.position.set(at.car.x, at.car.y + PLAYER_EYE, at.car.z);
    player.feetY = at.car.y;
    player.velocity.set(0, 0, 0);
    player.onGround = true;
    player.eyeY = null;
    player.eyeTarget = null;
    world.update(at.car.x, at.car.z);
    player.camera.position.set(at.car.x, at.car.y + PLAYER_EYE, at.car.z);
    player.camera.rotation.set(player.pitch, player.yaw, 0);
    world.queueDrivenVehicle(player.car);
    flushWorldState();
  } else {
    placePlayerAt(at.walk.x, at.walk.z, at.walk.yaw);
  }
  hud.flash('到了最近的加油站');
  hud.addChat({ text: `最近加油站 · ${(jumped / 1000).toFixed(1)} km · ${player.car ? '车开过来了' : '到了门口'}` });
}

/**
 * Slash commands, typed into the chat field.
 *
 * They never leave the browser: a command is something this client does, not
 * something the room hears. Everything that is not a command goes to the room.
 */
function runChatCommand(text) {
  const [rawName, ...rest] = text.slice(1).trim().split(/\s+/);
  const name = rawName.toLowerCase();
  if (name === 'skin') {
    toggleModelPreview();
    return true;
  }
  if (name === 'tp-store') {
    teleportToNearestStore();
    return true;
  }
  if (name === 'help') {
    hud.addChat({ text: '/tp-store — 去最近的加油站；/skin — 看看自己的模型；/help — 这条' });
    return true;
  }
  hud.addChat({ text: `没有这个命令：/${rawName}` });
  return true;
}

/** Sends whatever is in the chat field, or runs it as a command. */
function submitChat() {
  const input = document.getElementById('chatInput');
  if (!input) return;
  const text = input.value.trim();
  hud.closeChat();
  if (player) {
    player.inputBlocked = false;
    player.keys.clear();
  }
  if (!text) return;
  if (text.startsWith('/')) {
    runChatCommand(text);
  } else if (!multiplayer) {
    hud.addChat({ text: '离线漫游时没有人能听见你' });
  } else if (!multiplayer.sendChat(text)) {
    hud.addChat({ text: '还没连上，稍等一下再发' });
  } else {
    // Own messages are not echoed by the server, so show them here.
    hud.addChat({ name: account?.name ?? '我', text });
  }
}

/**
 * Keys for the teleport cards. They are handled down here rather than in the
 * Player because the walker's key handler ignores everything until the pointer
 * is locked, and these have to work while it is.
 */
function bindTeleportKeys() {
  window.addEventListener('keydown', (event) => {
    if (!started || paused || reading) return;
    if (event.repeat) return;

    // An incoming request takes the Y/N keys first.
    if (hud.teleportRequestOpen) {
      if (event.code === 'KeyY') {
        event.preventDefault();
        hud.answerTeleport(true);
        return;
      }
      if (event.code === 'KeyN' || event.code === 'Escape') {
        event.preventDefault();
        hud.answerTeleport(false);
        return;
      }
    }

    if (event.code === 'Enter' || event.code === 'NumpadEnter') {
      // Enter belongs to the chat while it is open; the field's own handler
      // deals with it then.
      if (hud.chatVisible) return;
      event.preventDefault();
      if (hud.openChat()) {
        if (player) {
          player.keys.clear();
          player.inputBlocked = true;
        }
      }
      return;
    }
    if (event.code === 'KeyT') {
      event.preventDefault();
      toggleTeleportPicker();
      return;
    }
    if (event.code === 'KeyP') {
      event.preventDefault();
      toggleInventory();
      return;
    }
    if (!hud.teleportPickerOpen) return;
    if (event.code === 'ArrowUp' || event.code === 'KeyW') {
      event.preventDefault();
      hud.moveTeleportSelection(-1);
    } else if (event.code === 'ArrowDown' || event.code === 'KeyS') {
      event.preventDefault();
      hud.moveTeleportSelection(1);
    } else if (event.code === 'Enter' || event.code === 'NumpadEnter') {
      event.preventDefault();
      requestTeleportToSelection();
    } else if (event.code === 'Escape') {
      event.preventDefault();
      hud.closeTeleportPicker();
    }
  });

  // Clicking a row asks immediately; the buttons on the request card answer.
  hud.onTeleportPick = (entry) => {
    if (multiplayer?.askTeleport(entry.id)) {
      hud.closeTeleportPicker();
      hud.flash(`已请求传送到 ${entry.name}`);
      return;
    }
    // A tap that does nothing is unexplainable without a cursor: say it.
    hud.flash('连不上服务器，稍后再试');
  };
  hud.bindTeleportControls();
}

function beginPlay() {
  if (!player) return;
  if (multiplayer && !multiplayer.socket) multiplayer.connect();
  started = true;
  paused = false;
  reading = false;
  hud.enterGame();
  hud.hidePause();
  player.active = true;
  hud.setHotbarVisible(hotbarVisibleSaved());
  if (resumedSpot) {
    const km = Math.abs(resumedSpot.z) / 1000;
    hud.flash(km >= 0.05 ? `接着上次的位置 · ${km.toFixed(2)} km` : '接着上次的位置');
  }
  // iOS only unlocks audio inside a real user gesture; this click is it.
  ambience.start().catch(() => {});
  player.requestLock();
}

/**
 * Why a teleport did not happen, in words a walker can read. The server's
 * reasons are terse codes; the card should not show the raw reason.
 */
function teleportRefusal(name, reason) {
  switch (reason) {
    case 'self': return '不能传送到自己';
    case 'gone': return '对方已经不在了';
    case 'wait': return '刚申请过，缓一缓再试';
    case 'busy': return '对方正在处理别的请求';
    case 'timeout': return `${name ?? '对方'} 没有回应`;
    default: return `${name ?? '对方'} 没有同意`;
  }
}

function openTeleportPicker() {
  if (!multiplayer || !started || paused || reading) return;
  const people = remotePlayers?.list(player.position) ?? [];
  // The card is modal on a touch screen, so the thumb is handed back: without
  // this a stick that was still being pushed keeps the walker moving under the
  // sheet, where the pad can no longer be seen or released.
  touchControls?.reset();
  hud.openTeleportPicker(people, 0);
}

function toggleTeleportPicker() {
  if (hud.teleportPickerOpen) {
    hud.closeTeleportPicker();
    return;
  }
  openTeleportPicker();
}

/** Enter in the picker: ask the highlighted walker to let us come over. */
function requestTeleportToSelection() {
  const target = hud.selectedTeleportTarget();
  if (!target) {
    hud.closeTeleportPicker();
    hud.flash('附近没有别人');
    return;
  }
  if (multiplayer?.askTeleport(target.id)) {
    hud.closeTeleportPicker();
    hud.flash(`已请求传送到 ${target.name}`);
    return;
  }
  hud.flash('连不上服务器，稍后再试');
}

/**
 * Puts an uploaded model on the server. The browser does the parsing, so a
 * broken file costs this tab and nothing else; the server only checks the size
 * and the magic bytes.
 */
async function uploadModel(file) {
  if (!file) return;
  if (!account) {
    setModelStatus('离线漫游时不能上传', true);
    return;
  }
  setModelStatus('上传中…');
  try {
    const response = await fetch('/api/skin', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'model/gltf-binary' },
      body: file,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      setModelStatus(payload.error ?? `上传失败（${response.status}）`, true);
      return;
    }
    myModelVersion = payload.skin ?? null;
    setModelStatus(`已上传 · ${(payload.size / 1024).toFixed(0)} KB`);
    hud.flash('模型已上传 · 别人现在看到的是它');
    // If the preview is open it is showing the old body.
    if (modelPreview) {
      clearModelPreview();
      toggleModelPreview();
    }
  } catch {
    setModelStatus('连接不到服务器', true);
  }
}

async function clearModel() {
  if (!account) return;
  try {
    const response = await fetch('/api/skin', { method: 'DELETE', credentials: 'same-origin' });
    if (!response.ok) {
      setModelStatus('移除失败', true);
      return;
    }
    myModelVersion = null;
    setModelStatus('未上传 · 用默认小人');
    hud.flash('已恢复默认小人');
    clearModelPreview();
  } catch {
    setModelStatus('连接不到服务器', true);
  }
}

function setModelStatus(text, isError = false) {
  const node = document.getElementById('modelStatus');
  if (!node) return;
  node.textContent = text;
  node.classList.toggle('is-error', isError);
  document.getElementById('modelClear')?.classList.toggle('is-hidden', !myModelVersion);
}

/** A body of your own model, three metres ahead, so you can look at it alone. */
function toggleModelPreview() {
  if (modelPreview) {
    clearModelPreview();
    return;
  }
  if (!myModelVersion) {
    hud.flash('还没有上传模型 · 在暂停界面选择 .glb');
    return;
  }
  const url = modelUrl(account.id, myModelVersion);
  loadModelTemplate(url)
    .then((template) => {
      if (modelPreview || !player) return;
      const body = instantiate(template);
      const holder = new Group();
      holder.add(body);
      const forwardX = -Math.sin(player.yaw);
      const forwardZ = -Math.cos(player.yaw);
      const x = player.position.x + forwardX * 3.2;
      const z = player.position.z + forwardZ * 3.2;
      holder.position.set(x, world.surfaceHeight(x, z), z);
      holder.rotation.y = player.yaw + Math.PI;
      holder.name = 'model-preview';
      scene.add(holder);
      modelPreview = holder;
      hud.flash(`预览 · ${countTriangles(body)} 个三角形 · 再按一次收起`);
    })
    .catch(() => hud.flash('这个模型加载不出来'));
}

function clearModelPreview() {
  if (!modelPreview) return;
  modelPreview.traverse((node) => {
    if (node.isMesh || node.isSkinnedMesh) node.geometry?.dispose?.();
  });
  scene.remove(modelPreview);
  modelPreview = null;
}

// ------------------------------------------------------------- inventory
// The bag is a card, like the teleport picker and the chat field: the pointer
// stays locked while walking, so the keyboard is the way in and the touch
// column has a 袋 button for the same job.
let inventoryOpen = false;
// The card only needs redrawing a few times a second: the bag changes on a
// pickup or a pour, not on a frame.
let inventoryClock = 0;

/** Rebuilds the bag card from the walker's inventory, if it is on screen. */
function refreshInventory() {
  if (!player) return;
  const entries = [];
  for (const [id, count] of Object.entries(player.inventory ?? {})) {
    if (count <= 0) continue;
    const item = ITEMS[id];
    entries.push({ id, name: item?.name ?? id, count, weight: item?.weight ?? 0 });
  }
  entries.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  hud.setInventory(entries, player.carriedWeight, INVENTORY_MAX_WEIGHT, assignToHotbar);
}

/** Puts a bag item on the next empty hotbar slot, or the selected one if free. */
function assignToHotbar(itemId) {
  if (!player) return;
  if (!ITEMS[itemId]) {
    hud.flash('只有背包里的东西能放进快捷栏');
    return;
  }
  // Slot 0 is the dagger, so bag items go in 1 or 2. Prefer the selected slot
  // if it is free, otherwise the first empty one.
  let target = null;
  if (player.hotSlot >= 1 && player.hotSlot <= 2 && !player.hotbar[player.hotSlot].item) {
    target = player.hotSlot;
  } else {
    for (let i = 1; i <= 2; i += 1) {
      if (!player.hotbar[i].item) { target = i; break; }
    }
  }
  if (target === null) {
    hud.flash('快捷栏满了 · 先清空一格');
    return;
  }
  player.setHotbarItem(target, itemId);
  hud.flash(`已把${ITEMS[itemId].name}放进快捷栏`);
  refreshInventory();
}

function toggleInventory() {
  if (!player) return;
  if (inventoryOpen) {
    closeInventory();
    return;
  }
  inventoryOpen = true;
  refreshInventory();
  hud.showInventory();
}

function closeInventory() {
  if (!inventoryOpen) return;
  inventoryOpen = false;
  hud.hideInventory();
}

function toggleSound() {
  const enabled = ambience.toggle();
  hud.flash(enabled ? '声音：开' : '声音：关');
}

// The hotbar is on by default; a walker can tuck it away and it stays tucked.
const HOTBAR_KEY = 'wheatfield.hotbar';
function hotbarVisibleSaved() {
  try { return localStorage.getItem(HOTBAR_KEY) !== 'off'; } catch { return true; }
}

function toggleHotbar() {
  const visible = hud.toggleHotbar();
  try { localStorage.setItem(HOTBAR_KEY, visible ? 'on' : 'off'); } catch {}
  hud.flash(visible ? '快捷栏：显示' : '快捷栏：隐藏');
}

/** "4 km" — the distance one refuel buys, in the words a walker reads. */
function fuelRangeText() {
  const km = FUEL_RANGE / 1000;
  return `${Number.isInteger(km) ? km : km.toFixed(1)} km`;
}

/**
 * What `E` would do right now. The prompt pill and the key both read this, so
 * the label can never promise an action the key does not take.
 *
 * Priority is by what is closest and most useful: a pump while driving beats
 * getting out, a full drum beats getting out, a parked car beats a signpost.
 */
function currentAction() {
  if (!player) return null;
  if (player.car) {
    return carAction({
      speed: player.car.speed,
      fuelLevel: player.fuelLevel,
      full: player.barrels.full,
      empty: player.barrels.empty,
      atPump: Boolean(world.getNearestPump(player.position, 7)),
    });
  }
  const barrel = world.getNearestBarrel(player.position, 2.4);
  if (barrel) return { kind: 'take', barrel };
  // The car before the pump: a car is something you walk up to and press, while
  // the pump is a 7 m zone. With the pump first, parking next to it while
  // carrying an empty drum made `E` fill drums instead of letting you back in.
  const vehicle = world.getNearestVehicle(player.position, 3.6);
  if (vehicle) return { kind: 'enter', vehicle };
  if (player.barrels.empty > 0 && world.getNearestPump(player.position, 7)) return { kind: 'fill' };
  const sign = world.getNearestSign(player.position, 5.2);
  if (sign) return { kind: 'sign', sign };
  return null;
}

/** The pill text for an action; null means there is nothing to press. */
function actionLabel(action) {
  switch (action.kind) {
    case 'pump': return '加油';
    case 'fill': return '接油';
    case 'drum': return '用油桶加油';
    case 'exit': return '下车';
    case 'take': return '拿起油桶';
    case 'enter': return action.vehicle.fuel > 0 ? '上车' : '上车（没油）';
    case 'sign': return hud.readSet.has(action.sign.worldKey) ? '再看一眼路牌' : '读一读路牌';
    default: return null;
  }
}

/** The walker died: back at the spawn with a full bar, and out of any car. */
function respawn() {
  if (!player || !world) return;
  const spawn = world.getSpawn();
  // A walker can die behind the wheel. The car is a real object — leaving the
  // player's position but keeping `player.car` would put them back in a car
  // that is still where they died, so the car is parked where it is and the
  // walker is put out of it before the teleport.
  if (player.car) {
    const car = player.car;
    car.vehicle.fuel = car.fuel;
    world.parkVehicle(car.vehicle, car.x, car.z, car.y, car.yaw);
    world.queueVehicle(car.vehicle);
    player.car = null;
    player.inputBlocked = false;
  }
  player.health = MAX_HEALTH;
  player.hotSlot = 0;
  player.hotbar = [{ item: null }, { item: null }, { item: null }];
  player.velocity.set(0, 0, 0);
  player.position.set(spawn.x, spawn.y + PLAYER_EYE, spawn.z);
  player.feetY = spawn.y;
  player.yaw = spawn.yaw;
  player.pitch = -0.025;
  player.eyeY = null;
  player.eyeTarget = null;
  player.onGround = true;
  world.update(spawn.x, spawn.z);
  camera.position.copy(player.position);
  camera.rotation.set(player.pitch, player.yaw, 0);
  hud.flash('倒下了 · 回到出生点');
}

/** Applies one server-confirmed stab to the walker's own health. */
function takeStab(part) {
  if (!player) return;
  const { health, dead } = applyStab(player.health, part);
  player.health = health;
  if (dead) respawn();
}

/** The one interaction key. */
function interact() {
  if (!player || !started || paused || reading || !player.locked) return;
  const action = currentAction();
  if (!action) return;
  switch (action.kind) {
    case 'pump':
      player.refuel();
      if (player.car) world.queueDrivenVehicle(player.car);
      flushWorldState();
      hud.flash(`加满了 · 还能开 ${fuelRangeText()}`);
      break;
    case 'fill':
      if (player.fillBarrel()) {
        hud.flash('接满一桶油');
      }
      break;
    case 'drum':
      if (player.useFullBarrel()) {
        if (player.car) world.queueDrivenVehicle(player.car);
        flushWorldState();
        hud.flash(`倒进一桶油 · 还能开 ${fuelRangeText()}`);
      }
      break;
    case 'exit': {
      const carried = player.barrels.empty + player.barrels.full;
      const left = player.exitVehicle();
      if (left) {
        parkedVehicle = left.vehicle;
        world.queueVehicle(left.vehicle);
        flushWorldState();
      }
      hud.flash(carried > 0 ? `下车 · 带着 ${carried} 个油桶` : '下车');
      break;
    }
    case 'take':
      // Check room before touching the world: a barrel that cannot be carried
      // must not be lifted off the forecourt either, or it would vanish.
      if (player.freeWeight < BARREL_WEIGHT) {
        hud.flash(`拿不下了 · 已背 ${player.carriedWeight}/${INVENTORY_MAX_WEIGHT} kg`);
        break;
      }
      if (world.takeBarrel(action.barrel) && player.takeEmptyBarrel()) {
        flushWorldState();
        hud.flash(`拿起一个空油桶 · ${player.inventory.barrel_empty + player.inventory.barrel_full} 桶 / ${player.carriedWeight} kg`);
      }
      break;
    case 'enter':
      player.enterVehicle(action.vehicle);
      hud.flash(action.vehicle.fuel > 0 ? '上车 · 还有点油' : '上车 · 油箱是空的');
      break;
    case 'sign':
      openSign(action.sign);
      break;
  }
}

function tryReadSign() {
  interact();
}

function reseed(value) {
  const url = new URL(window.location.href);
  url.searchParams.set('seed', String(value));
  window.location.href = url.toString();
}

async function boot() {
  bindTeleportKeys();
  const chatForm = document.getElementById('chatForm');
  chatForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    submitChat();
  });
  document.getElementById('chatInput')?.addEventListener('keydown', (event) => {
    if (event.code === 'Escape') {
      event.preventDefault();
      hud.closeChat();
      if (player) {
        player.inputBlocked = false;
        // The browser drops pointer lock on Escape; ask for it back so closing
        // chat does not also leave the walk paused.
        player.requestLock();
      }
      return;
    }
    // Enter is handled by the form's submit event.
    event.stopPropagation();
  });

  document.getElementById('modelFile')?.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) uploadModel(file);
  });
  document.getElementById('modelClear')?.addEventListener('click', () => clearModel());
  document.getElementById('hotbar')?.addEventListener('click', (event) => {
    const button = event.target.closest('.hot-slot');
    if (!button || !player) return;
    player.hotSlot = Number(button.dataset.slot) || 0;
    hud.selectSlot(player.hotSlot);
    event.preventDefault();
  });

  hud.bindStartControls({
    onStart: beginPlay,
    onReseed: reseed,
    onSwitchAccount: () => leaveAccount({ switching: true }),
    onSignOut: () => leaveAccount({ switching: false }),
  });
  // The door comes first: no county is generated until somebody walks in, and
  // the menu's title is the state of that door.
  const door = new Promise((resolve) => {
    openDoor = resolve;
  });
  authScreen = new AuthScreen({
    seed,
    onEnter: (user) => answerDoor(user),
    onOffline: () => answerDoor(null),
  });
  // Returning to the door from the pause screen: hide the card and the HUD so
  // the form is what the walker sees.
  const showDoor = () => {
    hud.hidePause();
    hud.hud.classList.add('is-hidden');
    player?.releaseLock();
  };
  authScreen.onShow = showDoor;
  // The door is answered: from here on the county is actually being built, so
  // the loading screen takes over from the login form.
  await door;
  hud.showLoader();
  setLoading(0.03, '读一读路牌上写了什么…');
  await loadPhrases();
  setLoading(0.04, '等待字体与风…');
  await waitForFrame();
  await loadFonts();
  setLoading(0.1, '先画出公路…');
  await waitForFrame();

  // ?mountains=1 draws the old ring of cones on the skyline, which is off by
  // default now that the streamed terrain owns the horizon.
  environment = new Environment(scene, {
    lowEnd: LOW_END,
    mountains: params.get('mountains') === '1' || undefined,
    time: params.get('time'),
  });
  setLoading(0.14, '把地形压平在公路两侧…');
  await waitForFrame();

  world = new World(scene, seed, {
    quality: LOW_END ? 'low' : 'high',
    onProgress: (progress) => {
      setLoading(0.14 + progress * 0.82, progress < 0.55 ? '种下麦子和骆驼刺…' : '把路牌钉进土里…');
    },
  });
  // ?z=21000 starts the walk at that kilometre stone instead of the county
  // line: the prairie is rare enough that it is 20 km south of the start, and
  // checking a biome should not cost an hour of walking.
  const startZParam = Number(params.get('z'));
  if (Number.isFinite(startZParam) && params.get('z')) {
    world.startZ = startZParam;
    world.startX = roadX(startZParam) + 1.5;
  }
  // The county's own state (cars off their verge, drums already carried off)
  // is read before the first chunk is built: a restored car must be marked
  // roaming before its plan chunk can grow a second copy of it.
  world.applyWorldState(await loadWorldState(seed));
  startPlayerAndWorld();
  world.loadInitialAround(player.position.z);
  hud.attachWorld(world);
  hud.updateBiome(world.getDominantBiome(player.position.z), world, player.position.z);
  hud.setLoading(1, '路已经很长了。');
  await waitForFrame();
  hud.hideLoader();
  hud.showStart();
  initDagger();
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
  if (event.code === 'Digit1') { if (player) { player.hotSlot = 0; } return; }
  if (event.code === 'Digit2') { if (player) { player.hotSlot = 1; } return; }
  if (event.code === 'Digit3') { if (player) { player.hotSlot = 2; } return; }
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
  if (event.code === 'KeyB' && started) toggleHotbar();
});

document.getElementById('pauseScreen').addEventListener('click', (event) => {
  if (event.target.id === 'pauseScreen') beginPlay();
});

// Tapping the dark area around a note closes it, the way a thumb expects.
document.getElementById('signReader').addEventListener('click', (event) => {
  if (event.target.id === 'signReader') hud.closeReader();
});

// Left click is the stab. A click on the 3D canvas, out of any card, is the
// only one that reaches this; the pointer lock keeps it from firing while a
// menu is up.
window.addEventListener('mousedown', (event) => {
  if (event.button !== 0) return;
  if (!started || paused || reading) return;
  if (hud.chatVisible || hud.teleportPickerOpen || hud.inventoryOpen) return;
  if (!player?.locked) return;
  event.preventDefault();
  tryStab();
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
// A closed or reloaded tab still gets its last patch out: a parked car, a
// driven one at the frame it was left on, the drum taken a moment ago.
window.addEventListener('pagehide', () => {
  if (player?.car && world) world.queueDrivenVehicle(player.car);
  flushWorldState();
});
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

// Timer, not the deprecated Clock: it keeps delta and elapsed stable across
// several reads in one frame, and it can pause itself when the tab is hidden.
const timer = new Timer();
timer.connect(document);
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
  try {
    timer.update();
    const dt = Math.min(timer.getDelta(), 0.05);
    const time = timer.getElapsed();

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
    world.update(player.position.x, player.position.z, dt);
    world.updateTime(time);
  } else if (!started) {
    updateIntroCamera();
  }

  if (multiplayer && started && !paused) {
    multiplayer.sendPosition(
      player.position.x,
      player.feetY,
      player.position.z,
      player.yaw,
      Boolean(player.car),
      carStateForServer(),
      player.inventory,
    );
  }
  // The county's state on a one-second beat: while a car is driven its spot
  // and tank move every frame, and a parked car only changes when something
  // happened, so there is nothing to send on frames without a change.
  if (started && !paused && performance.now() - worldSaveAt >= 1000) {
    worldSaveAt = performance.now();
    if (player.car) world.queueDrivenVehicle(player.car);
    flushWorldState();
  }
  remotePlayers?.update(dt);
  if (modelPreview) modelPreview.rotation.y += dt * 0.55;

  const activeCameraZ = player.position.z;
  // One biome sample per frame: the same weights feed the sky, the audio mix
  // and the HUD, and the dominant biome is derived from them instead of being
  // recomputed. The scratch object is read synchronously below before anything
  // can overwrite it.
  const weights = world.sampleBiomeWeights(activeCameraZ);
  const dominantBiome = dominantKey(weights);
  environment.update(dt, time, camera, weights, world.shelterAround(camera.position.x, camera.position.z));
  ambience.setEnvironment(weights, paused || reading || !started);
  hud.updateBiome(dominantBiome, world, activeCameraZ);

  if (!started || paused || reading) {
    hud.setPrompt(null);
  } else {
    const action = currentAction();
    hud.setPrompt(action ? actionLabel(action) : null);
  }

  if (started) hud.update(player, world, dt);
  hud.setFuel(player.fuelLevel);
  hud.setBarrels(player.barrels);
  hud.setHealth(player.health / MAX_HEALTH);
  hud.setHotbar(player);
  hud.selectSlot(player.hotSlot);
  // The dagger rides the view only while slot 1 is chosen and the walker is on
  // foot; the kick eases a lunge back to the resting pose.
  if (daggerView) {
    const drawn = started && !paused && player.hotSlot === 0 && !player.car;
    daggerView.visible = drawn;
    if (stabKick > 0.001) {
      daggerView.position.z = -0.46 - 0.18 * stabKick;
      daggerView.position.y = -0.24 - 0.04 * stabKick;
      stabKick = Math.max(0, stabKick - dt * 3.2);
    } else {
      daggerView.position.z = -0.46;
      daggerView.position.y = -0.24;
    }
  }
  if (inventoryOpen) {
    inventoryClock += dt;
    if (inventoryClock >= 0.25) {
      inventoryClock = 0;
      refreshInventory();
    }
  }
  renderer.render(scene, camera);
  } catch (error) {
    // Never let a frame error silently grey the screen: surface it so a stuck
    // county is readable instead of a blank void. Throttled so it does not
    // scream every frame of the same fault.
    const now = performance.now();
    if (now - (lastFrameErrorAt ?? 0) > 3000) {
      lastFrameErrorAt = now;
      const el = document.getElementById('frameError');
      if (el) {
        el.classList.remove('is-hidden');
        el.textContent = String(error?.message ?? error);
      }
      console.error('[wheatfield] frame error', error);
    }
  }
}

boot()
  .then(() => {
    animate();
    // A small, deliberately quiet debug surface for inspecting generated
    // counties and taking screenshots.
    // Dev-only: the debug surface is dropped from production builds.
    if (import.meta.env.DEV) {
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
        // The HUD is here so the self-check scripts can open the teleport card
        // without a second real account behind it.
        get hud() {
          return hud;
        },
        // The dagger rules on the debug surface, so a headless check can run the
        // exact same path the game uses.
        stabPart,
        applyStab,
        respawn,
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
        /**
         * Colours of a few pixels of one freshly drawn frame, in CSS pixels from
         * the top-left. The day/night self-check compares the same points at
         * noon and at midnight to prove that the sky changed and the county did
         * not — no screenshot needed.
         */
        samplePixels(points) {
          renderer.render(scene, camera);
          const gl = renderer.getContext();
          const buffer = new Uint8Array(4);
          const ratio = renderer.getPixelRatio();
          const height = renderer.domElement.height;
          return points.map(([x, y]) => {
            gl.readPixels(
              Math.round(x * ratio),
              height - 1 - Math.round(y * ratio),
              1,
              1,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              buffer,
            );
            return [buffer[0], buffer[1], buffer[2]];
          });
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
    }
  })
  .catch((error) => {
    console.error(error);
    // Never freeze silently: the loader stays up with the reason on it.
    hud.showLoader();
    const label = document.getElementById('loaderLabel');
    if (label) label.textContent = '生成世界时出了点问题，请刷新页面。';
    const bar = document.getElementById('loaderProgress');
    if (bar) bar.style.background = '#b4553a';
  });

// Any error the per-frame try/catch does not reach — an uncaught throw, a
// rejected promise, a stray listener — is surfaced the same way instead of
// leaving a grey, frozen screen. Throttled so one fault does not scream.
let lastGlobalErrorAt = 0;
function surfaceError(text) {
  const now = performance.now();
  if (now - lastGlobalErrorAt < 3000) return;
  lastGlobalErrorAt = now;
  const el = document.getElementById('frameError');
  if (el) {
    el.classList.remove('is-hidden');
    el.textContent = text;
  }
  console.error(text);
}
window.addEventListener('error', (event) => {
  if (event?.message) surfaceError(`页面错误：${event.message}`);
});
window.addEventListener('unhandledrejection', (event) => {
  const reason = event?.reason;
  surfaceError(`未处理的 Promise：${reason?.message ?? String(reason)}`);
});

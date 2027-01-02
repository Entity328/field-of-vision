import './style.css';
import { ACESFilmicToneMapping, BoxGeometry, Color, CylinderGeometry, Group, MathUtils, Mesh, MeshStandardMaterial, PCFShadowMap, PCFSoftShadowMap, PerspectiveCamera, Raycaster, SRGBColorSpace, Scene, Timer, Vector2, Vector3, WebGLRenderer } from 'three';
import { ATTACK_RANGE_M, DEFAULT_SEED, CHUNK_LENGTH, FUEL_MAX, FUEL_RANGE, PLAYER_EYE, PLAYER_MAX_HP } from './core/constants.js';
import { stringToSeed } from './core/random.js';
import { World } from './world/world.js';
import { Environment } from './world/environment.js';
import { Player } from './player/player.js';
import { drawDefaultSkin, loadSkinCanvas } from './world/skins.mjs';
import { cloneEpipenModel } from './world/epipenModel.js';
import { Hud } from './ui/hud.js';
import { getSignPhrases } from './world/signs.js';
import { resolveWheatParams, isWheatMode } from './world/vegetation.js';
import { applySignConfig } from './world/phrases.js';
import { dominantKey } from './world/biomes.js';
import { roadX, roadY } from './world/road.js';
import { Ambience } from './audio/ambience.js';
import { TouchControls } from './ui/touch.js';
import { AuthScreen } from './ui/auth.js';
import { Multiplayer } from './net/multiplayer.js';
import { logout, uploadSkin, clearSkin } from './net/api.js';
import { RemotePlayers } from './world/remotePlayers.js';
import { DroppedItems } from './world/droppedItems.js';

const params = new URLSearchParams(window.location.search);
const seedText = params.get('seed') ?? String(DEFAULT_SEED);
const seed = stringToSeed(seedText);

// Wheat-density mode. Defaults to balanced; the choice lives in localStorage so
// it survives a reload, and ?mode=experience|balanced|performance overrides it.
const WHEAT_MODE_KEY = 'wheatfield.wheatMode';
function storedWheatMode() {
  try {
    const stored = localStorage.getItem(WHEAT_MODE_KEY);
    if (stored && isWheatMode(stored)) return stored;
  } catch {
    // Private browsing: fall through to the default.
  }
  return 'balanced';
}
let wheatMode = params.get('mode') && isWheatMode(params.get('mode'))
  ? params.get('mode')
  : storedWheatMode();
function saveWheatMode(mode) {
  wheatMode = mode;
  try {
    localStorage.setItem(WHEAT_MODE_KEY, mode);
  } catch {
    // Private browsing: the choice just does not persist.
  }
}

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
let authScreen = null;
let multiplayer = null;
let remotePlayers = null;
let droppedItems = null;
let account = null;
let openDoor = null;
// The spot the server handed back on sign-in, kept so the HUD can say why the
// walk did not start at the usual first field.
let resumedSpot = null;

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
  // The county's shared ground: whatever anybody threw out of their bag lands
  // here, and anything lying here can be picked back up with the left button.
  droppedItems ??= new DroppedItems({ scene, materials: world.materials });
  if (resumed && Number.isFinite(resumed.yaw)) {
    player.yaw = resumed.yaw;
    player.camera.rotation.set(player.pitch, player.yaw, 0);
  }
  if (resumed) player.loadInventory(resumed.inventory);
  // A wound survives a reload: the server stores both bars with the position.
  if (resumed && Number.isFinite(resumed.hp)) {
    // 0 is a body that died and never respawned in that tab: start fresh.
    player.hp = resumed.hp > 0 ? Math.min(PLAYER_MAX_HP, resumed.hp) : PLAYER_MAX_HP;
  }
  if (resumed && Number.isFinite(resumed.resist)) player.resist = Math.max(0, Math.min(100, resumed.resist));
  hud.inventoryPlayer = player;
  player.onFootstep = (data) => ambience.footstep(data);
  player.touchMode = IS_TOUCH;
  player.onHealthChange = (hp) => hud.setHealth(hp);
  player.onFallDamage = (fell, damage) => {
    hud.flash(`摔了一下（${fell.toFixed(1)} m）：生命 −${damage}`);
  };
  player.onResistChange = (resist) => hud.setResist(resist);
  hud.setHealth(player.hp);
  hud.setResist(player.resist);
  hud.syncHotbar(player);
  hud.onHotbarSelect = (slot) => {
    const item = player?.inventory?.items?.[slot];
    hud.flash(item ? `选中：${item.name ?? item.key}` : '空手');
  };
  // The pause panel's skin preview is painted once here too, so the panel is
  // never blank on the first open even if nothing has changed the skin yet.
  refreshSkinPreview();
  player.onDeath = () => {
    // Down: a moment on the ground, then back to the spawn point with a full
    // bar. The bag and the world keep everything — death only moves the body.
    hud.flash('你倒下了…');
    setTimeout(() => {
      if (!player) return;
      player.respawn();
      hud.flash('在出生点附近醒来了');
      multiplayer?.sendRespawned();
    }, 2200);
  };
  if (IS_TOUCH) {
    touchControls = new TouchControls({
      player,
      onInteract: () => tryReadSign(),
      onAttack: () => {
        if (useSelectedSlot()) return;
        if (!interact()) attackForward();
      },
      onPause: () => {
        if (started && !reading) player.releaseLock();
      },
      onSound: () => toggleSound(),
      onChat: () => {
        if (!account) return;
        hud.toggleChat();
      },
      onInventory: () => {
        hud.toggleInventory();
      },
    });
  }
  hud.attachWorld(world);
  hud.setSeed(seed);
  hud.updateBiome(world.getDominantBiome(spawn.z), world, spawn.z);
  // Opening the bag lets go of the mouse so 丢弃 is clickable; closing it takes
  // the walk back. A touch walker never had a lock to begin with.
  hud.onInventoryToggle = (open) => {
    if (!IS_TOUCH) {
      if (open) {
        player.keys.clear();
        player.releaseLock();
      } else if (started && !reading) {
        player.requestLock();
      }
    } else if (open) {
      player.keys.clear();
      touchControls?.reset();
    }
  };
  attachSession();
}

/**
 * Binds the county to whoever is at the door: the shared world when there is an
 * account, nothing at all when the walk is offline. Called once at boot and
 * again after a switch, so the same build serves both.
 */
function attachSession() {
  hud.setAccount(account?.name ?? null);
  hud.setIp(account ? account.ip : undefined);
  hud.setPing(null);
  if (!account) {
    hud.setOnline(-1);
    hud.setChatEnabled(false);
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
    onChat: (message) => {
      hud.addChatMessage(message.name, message.text);
    },
    onTeleportRequest: (message) => {
      // Somebody wants to come to where we are. Ask whether to allow it.
      hud.askTeleport(message.from, (allow) => {
        if (allow) {
          multiplayer?.sendTeleportAccept(message.from, player.position.x, player.position.y, player.position.z, player.yaw);
          hud.flash(`允许了 ${message.from} 传送过来`);
        } else {
          multiplayer?.sendTeleportDeny(message.from);
        }
      });
    },
    onTeleportAccept: (message) => {
      // They said yes: drop us at their feet.
      teleportTo(message.x, message.y, message.z, message.yaw);
      hud.flash(`${message.from} 允许了传送`);
    },
    onTeleportDeny: (message) => {
      hud.addChatMessage('系统', `${message.from} 拒绝了传送请求`);
    },
    onDrop: (message) => {
      // Somebody in the county dropped an item: it lands here too.
      droppedItems?.applyRemote(message);
    },
    onPickup: (message) => {
      // Somebody picked a drop up (or it expired): take the model away.
      droppedItems?.removeById?.(message.id);
    },
    onHurt: (message) => {
      // You were punched. The server already decided the hp; adopt it.
      player?.setHealth(message.hp, message.died);
      hud.flash(`${message.by ?? '有人'} 打了你一下`);
    },
    onHit: (message) => {
      // Your swing landed: the county confirms the damage.
      hud.flash(message.died ? `${message.name} 倒下了` : `打中了 ${message.name}`);
    },
    onDown: () => {
      hud.addChatMessage('系统', '有人倒下了，正在回出生点醒来');
    },
    onInjected: (message) => {
      player?.setHealth(message.hp);
      player?.setResist(message.resist);
    },
    onRegen: (message) => {
      if (message.kind === 'hp') player?.setHealth(message.hp);
      else player?.setResist(message.resist);
    },
    onSkins: (map) => remotePlayers?.setSkins(map),
    onSkin: (accountId, url) => remotePlayers?.setSkin(accountId, url),
    onSwing: (id) => remotePlayers?.swing(id),
    onGiveResult: (message) => {
      // The county answered /get: an item lands in the bag, a coordinate hops
      // the walker there (the untouched axes keep their current value).
      if (!message?.ok) {
        hud.addChatMessage('系统', message.text ?? '获取失败');
        return;
      }
      if (message.kind === 'item' && player) {
        const msg = player.addItem(message.item);
        if (msg) {
          hud.addChatMessage('系统', msg);
          return;
        }
        hud.syncHotbar(player);
        hud.renderInventory();
        hud.addChatMessage('系统', `已放入背包：${message.item.name ?? message.item.key}`);
        return;
      }
      if (message.kind === 'pos') {
        teleportTo(message.x, message.y, message.z, message.yaw);
        hud.addChatMessage('系统', `已传送到 ${message.x}, ${message.y}, ${message.z}`);
        return;
      }
    },
  });
  // The welcome list fills the roadside with what earlier walkers dropped.
  multiplayer.onDropsList = (list) => droppedItems?.applyServerList(list);
  hud.setChatEnabled(true);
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
  // The bag is a menu, not a pause: opening it lets go of the mouse on
  // purpose, so the walker can reach the 丢弃 buttons.
  if (reading || !started || hud.inventoryBox?.classList.contains('is-open')) return;
  paused = true;
  player.keys.clear();
  touchControls?.reset();
  const biome = world.getDominantBiome(player.position.z);
  hud.showPause({
    distance: player.distanceTravelled,
    biomeName: world.biomes.definition(biome).name,
  });
  // The pause panel carries the walker's own face and their current view mode:
  // repaint both whenever it opens.
  refreshSkinPreview();
  hud.setViewMode(player.viewMode ?? null);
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
function restoreWalk() {
  const resume = resumePoint();
  if (!resume || !player) return false;
  const x = resume.x;
  const z = resume.z;
  player.position.set(x, player.position.y, z);
  player.feetY = world.surfaceHeight(x, z);
  player.position.y = player.feetY + PLAYER_EYE;
  // A teleport must not be eased away: drop the smoothing state entirely.
  player.eyeY = null;
  player.eyeTarget = null;
  player.velocity.set(0, 0, 0);
  player.onGround = true;
  if (Number.isFinite(resume.yaw)) player.yaw = resume.yaw;
  world.update(x, z);
  player.camera.position.set(x, player.position.y, z);
  player.camera.rotation.set(player.pitch, player.yaw, 0);
  return true;
}

/** Teleports the walker to a point in the current county, dropping the smoothing. */
function teleportTo(x, y, z, yaw) {
  if (!player) return false;
  player.position.set(x, player.position.y, z);
  player.feetY = world.surfaceHeight(x, z);
  player.position.y = player.feetY + PLAYER_EYE;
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

/** The music-mode key that survives a reload. */
const MUSIC_MODE_KEY = 'wheatfield.musicMode';
function storedMusicMode() {
  try {
    const stored = localStorage.getItem(MUSIC_MODE_KEY);
    if (stored === 'on' || stored === 'auto' || stored === 'off') return stored;
  } catch {
    // Private browsing: fall through to the default.
  }
  return 'auto';
}
function applyMusicMode(mode) {
  try {
    localStorage.setItem(MUSIC_MODE_KEY, mode);
  } catch {
    // Private browsing: the choice just does not persist.
  }
  ambience.setMusicMode?.(mode);
  return mode;
}

/**
 * Chat commands, entered with a leading slash:
 *   /music on|auto|off   keep the song playing / default / silent
 *   /tp #store           teleport to the nearest gas station
 *   /tp <name>           ask another walker to summon you
 *   /help                list every command
 */
/** This walker's skin texture, shared by the pause preview and /skin. */
let ownSkinCanvas = null;
let ownSkinUrl = null;

/**
 * The walker's own third-person body: the same blocky figure the county sees,
 * built once and shown only while the camera is outside the head. It reuses
 * RemotePlayers' figure builder so everybody's shape matches, and it wears the
 * same skin the pause panel previews.
 */
let ownFigure = null;

/**
 * 愚人节彩蛋：一年一度的"头长在胸口"重现。本地时间是 4 月 1 日时，方块人的
 * 头部枢轴临时翻回当年的符号错误——头沉到胸口，头顶留下空洞。第二天早上
 * 一切恢复正常，没有任何提示。
 */
function isAprilFools(now = new Date()) {
  return now.getMonth() === 3 && now.getDate() === 1;
}

function ensureOwnFigure() {
  if (ownFigure || !remotePlayers || !world) return ownFigure;
  ownFigure = remotePlayers.buildFigure({
    id: -1,
    account: account?.id ?? -1,
    name: account?.name ?? '漫游',
    x: player.position.x,
    y: player.feetY,
    z: player.position.z,
  });
  ownFigure.group.visible = false;
  // No name tag over your own head: the label is how other walkers find you,
  // and a third-person camera does not need to be told who it is following.
  ownFigure.sprite.visible = false;
  scene.add(ownFigure.group);
  const url = ownSkinUrl ?? account?.skin ?? remotePlayers.skinFor(account?.id ?? null);
  if (url) remotePlayers.applySkin(ownFigure, url);
  remotePlayers.setAprilFools(isAprilFools());
  remotePlayers.applyAprilFools(ownFigure);
  return ownFigure;
}

/** Shows or hides the third-person body, keeping it glued to the walker. */
function updateOwnFigure(dt = 0) {
  if (!player || !world) return;
  const want = Boolean(player.viewMode) && started && !player.dead;
  if (want) {
    const figure = ensureOwnFigure();
    if (!figure) return;
    // The egg flips at midnight: checked every frame, applied the moment the
    // calendar turns over (or the day after, when the head climbs back up).
    remotePlayers.setAprilFools(isAprilFools());
    remotePlayers.applyAprilFools(figure);
    figure.group.position.set(player.position.x, player.feetY, player.position.z);
    figure.group.rotation.y = player.yaw + Math.PI;
    figure.group.visible = true;
    // The same walk cycle and punch the county sees on remote figures.
    figure.speed = Math.hypot(player.velocity.x, player.velocity.z);
    remotePlayers?.poseFigure(figure, dt, 0);
  } else if (ownFigure) {
    ownFigure.group.visible = false;
  }
}

/** Builds the walker's own skin canvas: the uploaded one, else the default. */
function ownSkinTexture() {
  if (ownSkinCanvas) return ownSkinCanvas;
  ownSkinCanvas = document.createElement('canvas');
  drawDefaultSkin(ownSkinCanvas, { coat: '#6f7c52', hair: '#3d3630', pants: '#4a4a52' });
  return ownSkinCanvas;
}

/** Repaints the pause panel's preview from whatever skin is current. */
function refreshSkinPreview() {
  const url = ownSkinUrl ?? account?.skin ?? null;
  if (!url) {
    const canvas = document.createElement('canvas');
    drawDefaultSkin(canvas, { coat: '#6f7c52', hair: '#3d3630', pants: '#4a4a52' });
    ownSkinCanvas = canvas;
    hud.renderSkinPreview(canvas);
    return;
  }
  loadSkinCanvas(url).then((canvas) => {
    if (canvas) ownSkinCanvas = canvas;
    hud.renderSkinPreview(ownSkinCanvas ?? ownSkinTexture());
  });
}

/** Uploads a skin PNG: the server keeps it, the county sees it at once. */
async function uploadOwnSkin(dataUrl) {
  if (!account) {
    hud.setSkinHint('需要登录才能保存皮肤', true);
    return;
  }
  const canvas = await loadSkinCanvas(dataUrl);
  if (!canvas) {
    hud.setSkinHint('皮肤需要是 64×64 的 PNG', true);
    return;
  }
  const result = await uploadSkin(dataUrl);
  if (!result.ok) {
    hud.setSkinHint(result.error ?? '上传失败', true);
    return;
  }
  ownSkinUrl = dataUrl;
  ownSkinCanvas = canvas;
  hud.renderSkinPreview(canvas);
  hud.setSkinHint('已换上你的皮肤');
  rememberOwnSkin(account.name, dataUrl);
  // The third-person body wears the uploaded skin at once; its overlay layer
  // switches on by itself if the sheet has hat/jacket pixels.
  if (ownFigure) remotePlayers?.applySkin(ownFigure, dataUrl);
}

/** Drops the uploaded skin, back to the generated default. */
async function clearOwnSkin() {
  ownSkinUrl = null;
  ownSkinCanvas = null;
  if (account) {
    await clearSkin();
    rememberOwnSkin(account.name, null);
  }
  if (ownFigure) remotePlayers?.applySkin(ownFigure, null);
  refreshSkinPreview();
  hud.setSkinHint('已恢复默认皮肤');
}

/** A local copy so the pause preview has something while offline. */
function rememberOwnSkin(name, url) {
  if (!name) return;
  try {
    const map = JSON.parse(localStorage.getItem('wf-skins') ?? '{}');
    if (url) map[name] = url;
    else delete map[name];
    localStorage.setItem('wf-skins', JSON.stringify(map));
  } catch {
    // Private browsing: the choice just does not persist.
  }
}

/**
 * `/skin` — shows the walker's own skin: the texture itself plus the paper
 * doll the pause panel draws, posted into the chat as a rendered preview.
 */
function showOwnSkin() {
  const url = ownSkinUrl ?? account?.skin ?? null;
  const report = (canvas) => {
    hud.renderSkinPreview(canvas);
    hud.showSkinCard(canvas, {
      name: account?.name ?? '离线漫游',
      custom: Boolean(url),
      onUpload: () => document.getElementById('uploadSkinButton')?.click(),
    });
  };
  if (!url) {
    const canvas = document.createElement('canvas');
    drawDefaultSkin(canvas, { coat: '#6f7c52', hair: '#3d3630', pants: '#4a4a52' });
    ownSkinCanvas = canvas;
    report(canvas);
    return;
  }
  loadSkinCanvas(url).then((canvas) => {
    if (canvas) ownSkinCanvas = canvas;
    report(ownSkinCanvas ?? ownSkinTexture());
  });
}

function handleCommand(text) {
  const parts = text.trim().split(/\s+/);
  const cmd = (parts[0] || '').toLowerCase();
  const arg = parts.slice(1).join(' ');
  switch (cmd) {
    case '/music':
      if (arg === 'on' || arg === 'auto' || arg === 'off') {
        applyMusicMode(arg);
        hud.addChatMessage('系统', `音乐：${arg === 'on' ? '一直播放' : arg === 'off' ? '关闭' : '随机播放（默认）'}`);
      } else {
        hud.addChatMessage('系统', '用法：/music on | auto | off');
      }
      return;
    case '/tp':
      if (arg === '#store' || arg === '#Store') {
        const station = world?.getNearestStation(player.position.x, player.position.z);
        if (station) {
          teleportTo(station.x, station.y + 0.5, station.z, station.yaw);
          hud.flash('已传送到最近的加油站');
        } else {
          hud.addChatMessage('系统', '附近没有加油站');
        }
      } else if (arg) {
        if (!account) { hud.addChatMessage('系统', '需要登录才能请求传送'); return; }
        const targetName = arg.trim();
        if (targetName === account.name) { hud.addChatMessage('系统', '不能传送到自己'); return; }
        multiplayer?.sendTeleportRequest(targetName);
        hud.addChatMessage('系统', `已向 ${targetName} 发送传送请求`);
      } else {
        hud.addChatMessage('系统', '用法：/tp #store 或 /tp <玩家名>');
      }
      return;
    case '/skin':
      showOwnSkin();
      return;
    case '/get': {
      // Admin-only fetch: an item by name, or a coordinate hop. The server
      // decides who is Admin; the client just forwards the ask.
      if (!arg) {
        hud.addChatMessage('系统', '用法：/get 油桶 | /get 肾上腺素 | /get x,y,z（写 * 保持原坐标）');
        return;
      }
      if (!multiplayer || !multiplayer.socket || multiplayer.socket.readyState !== WebSocket.OPEN) {
        hud.addChatMessage('系统', '需要登录并进入联机世界才能使用 /get');
        return;
      }
      multiplayer.sendGive(arg);
      return;
    }
    case '/help':
      hud.addChatMessage('系统', '/skin · /music on|auto|off · /tp #store · /tp <玩家名> · /get <物品|x,y,z>（Admin） · /help');
      return;
    default:
      hud.addChatMessage('系统', '未知指令：输入 /help 查看全部');
  }
}

function answerDoor(user) {  account = user ?? null;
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
  await saveWorldState();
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
 * Pushes the county change-set (moved cars etc.) to the world file. Best
 * effort: a slow network must not block a sign-out, and a bare file server
 * simply has nowhere to put it. Debounced so a parking spree writes once.
 */
let worldSaveTimer = null;
async function saveWorldState() {
  if (!world || !world.worldState?.size) return;
  const entities = world.worldStateData();
  if (!Object.keys(entities).length) return;
  try {
    await fetch('/api/world', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ seed: String(seed), entities }),
    });
  } catch {
    // Offline: nothing we can do; the next save will pick it up.
  }
}
function scheduleWorldSave() {
  clearTimeout(worldSaveTimer);
  worldSaveTimer = setTimeout(() => saveWorldState(), 1500);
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
  if (resumedSpot) {
    const km = Math.abs(resumedSpot.z) / 1000;
    hud.flash(km >= 0.05 ? `接着上次的位置 · ${km.toFixed(2)} km` : '接着上次的位置');
  }
  // iOS only unlocks audio inside a real user gesture; this click is it.
  ambience.start().catch(() => {});
  // Apply the stored music mode (on/auto/off) once the context is live.
  ambience.setMusicMode?.(storedMusicMode());
  player.requestLock();
}

function toggleSound() {
  const enabled = ambience.toggle();
  hud.flash(enabled ? '声音：开' : '声音：关');
}

/**
 * The screenshot key: one clean frame of the scene, no GUI, downloaded as a
 * PNG. WebGL canvases erase themselves after each composite, so the frame is
 * grabbed from the same render call that drew it — a second render straight
 * into toDataURL, with the HUD (a DOM layer) simply not there by nature.
 */
let screenshotPending = false;
/** Name and size of the last saved shot, for the debug surface and tests. */
let lastShot = null;

function takeScreenshot() {
  if (!renderer || screenshotPending) return;
  screenshotPending = true;
  // Let this keydown unwind so the flash text below describes the *saved* file,
  // not one that is about to exist.
  requestAnimationFrame(() => {
    try {
      renderer.render(scene, camera);
      const canvas = renderer.domElement;
      const stamp = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const name = `wheatfield-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}.png`;
      // toDataURL rather than toBlob: measured in this app, a WebGL canvas
      // hands back a real frame through toDataURL straight after render,
      // while toBlob on the same canvas can stall. The anchor is appended to
      // the document before the click, which some browsers require.
      const url = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
      lastShot = { name, bytes: Math.round((url.length * 3) / 4) };
      hud.flash('已保存截图');
      screenshotPending = false;
    } catch {
      hud.flash('截图失败', true);
      screenshotPending = false;
    }
  });
}

/**
 * The one interaction action — the left mouse button (or E on the keyboard, or
 * a tap of the prompt pill). Priority is by what is closest and most useful: a
 * pump while driving beats getting out, a drop or a canister beats a car, a
 * car beats a signpost, a signpost beats nothing.
 */
function interact() {
  if (!player || !started || paused || reading || !player.locked) return false;
  if (player.dead || player.injecting) return false;
  // While the syringe is in your own arm, your hands are on the needle:
  // others may still punch you, but you cannot act.
  if (player.car) {
    // Driving: the only interactive act is refuelling with the canister in
    // the selected quick-bar slot (a pump alone refills that same canister).
    // Nothing gates the exit — the prompt says 下车 and tapping exits.
    const item = selectedSlotItem();
    if (item?.key === 'oilcan') {
      const pump = world.getNearestPump(player.position, 7);
      if (pump && (item.fuel ?? 0) < (item.maxFuel ?? FUEL_MAX) - 0.5) {
        item.fuel = item.maxFuel ?? FUEL_MAX;
        item.massKg = 5;
        hud.flash('油桶已加满');
        hud.syncHotbar(player);
        return true;
      }
      const msg = player.useCanisterItemToFuel(item);
      if (msg) hud.flash(msg);
      else hud.flash('用油桶加了油');
      hud.syncHotbar(player);
      return true;
    }
    if (player.car.speed < 1.5) {
      player.exitVehicle();
      hud.flash('下车');
    }
    return true;
  }
  // A dropped item on the ground comes first: picking your own litter back up
  // must not wait behind the shop's canisters.
  const dropped = droppedItems?.getNearest(player.position, 2.2);
  if (dropped) {
    const msg = player.addItem(dropped.item);
    if (msg) {
      hud.flash(msg);
      return true;
    }
    droppedItems.remove(dropped);
    multiplayer?.sendPickup(dropped.id);
    hud.flash(`捡起${dropped.item.name ?? '物品'}`);
    hud.syncHotbar(player);
    return true;
  }
  const oilCanister = world.getNearestOilCanister(player.position, 2.2);
  if (oilCanister) {
    const msg = player.pickUpOilCanister(oilCanister);
    if (msg) hud.flash(msg);
    else hud.flash('捡起一个油桶');
    hud.syncHotbar(player);
    return true;
  }
  // A syringe on the shop floor: same walk-over-and-pick-up rule.
  const epipen = world.getNearestEpipen?.(player.position, 2.2);
  if (epipen) {
    const msg = player.pickUpEpipen(epipen);
    if (msg) hud.flash(msg);
    else hud.flash('捡起一支肾上腺素');
    hud.syncHotbar(player);
    return true;
  }
  const pump = world.getNearestPump(player.position, 7);
  if (pump) {
    // At a pump the hand's canister fills — the selected one, not "the first
    // in the bag", so the quick bar's promise (use what is selected) holds.
    const item = selectedSlotItem();
    if (item?.key !== 'oilcan') {
      hud.flash('手里没有油桶（用快捷栏选中它）');
      return true;
    }
    if ((item.fuel ?? 0) >= (item.maxFuel ?? FUEL_MAX) - 0.5) {
      hud.flash('油桶已经加满了');
      return true;
    }
    item.fuel = item.maxFuel ?? FUEL_MAX;
    item.massKg = 5;
    hud.flash('油桶已加满');
    hud.syncHotbar(player);
    return true;
  }
  const vehicle = world.getNearestVehicle(player.position, 3.6);
  if (vehicle) {
    player.enterVehicle(vehicle);
    hud.flash(vehicle.fuel > 0 ? '上车 · 还有点油' : '上车 · 油箱是空的');
    return true;
  }
  const sign = world.getNearestSign(player.position, 5.2);
  if (sign) {
    openSign(sign);
    return true;
  }
  return false;
}

function tryReadSign() {
  interact();
}

/**
 * Throws one item out of the bag. The model lands just ahead of the walker, on
 * the surface they are standing on; the county is told so other walkers can
 * pick it up, and it all disappears an hour later.
 */
function dropItem(index) {
  if (!player || !started) return;
  const item = player.takeItemAt(index);
  if (!item) return;
  const forwardX = -Math.sin(player.yaw);
  const forwardZ = -Math.cos(player.yaw);
  const x = player.position.x + forwardX * 0.9;
  const z = player.position.z + forwardZ * 0.9;
  const y = world.surfaceHeight(x, z, player.feetY) + 0.02;
  const drop = droppedItems.drop(item, x, y, z);
  multiplayer?.sendDrop(drop);
  hud.flash(`丢下了${item.name ?? '物品'}`);
  // The row is gone from the bag: redraw whatever panel is open.
  hud.renderInventory();
  hud.syncHotbar(player);
}

function reseed(value) {
  const url = new URL(window.location.href);
  url.searchParams.set('seed', String(value));
  window.location.href = url.toString();
}

async function boot() {
  // The chat bar is wired once so its commands (/music, /tp, /help) work even
  // before an account session exists; only broadcasting a normal message needs
  // the socket.
  hud.onChatSend = (text) => {
    if (text.startsWith('/')) {
      handleCommand(text);
      return;
    }
    // Echo locally so the sender sees it too; then relay to the county.
    hud.addChatMessage(account?.name ?? '我', text);
    multiplayer?.sendChat(text);
  };
  // Opening the chat on a touch device parks the walk (stops the stick) so
  // nobody is walking while typing; the desktop walker just types into the box.
  hud.onChatToggle = (closed) => {
    if (!closed) touchControls?.reset();
  };
  hud.bindStartControls({
    onStart: beginPlay,
    onReseed: reseed,
    onSwitchAccount: () => leaveAccount({ switching: true }),
    onSignOut: () => leaveAccount({ switching: false }),
    onDropItem: (index) => dropItem(index),
    onHotbarReorder: (from, to) => {
      if (!player?.moveItem(from, to)) return;
      // Slot 0 stays selected: the bar is the bag's first three entries, so
      // the hand keeps holding whichever item now occupies the slot.
      hud.renderInventory();
      hud.syncHotbar(player);
    },
    onInjectItem: (index) => {
      // The button says which row, but the injection is not index-bound: the
      // walker may reorder... no, they cannot. Use the row's epipen if it is
      // one, else the first syringe in the bag.
      const item = player?.inventory?.items?.[index];
      if (item?.key !== 'epipen') {
        hud.flash('这一行不是肾上腺素');
        return;
      }
      startInjection();
    },
    onSkinFile: (dataUrl) => uploadOwnSkin(dataUrl),
    onSkinClear: () => clearOwnSkin(),
    onViewMode: (mode) => {
      player?.setViewMode(mode);
      hud.flash(mode === 'back' ? '视角：身后' : mode === 'front' ? '视角：面前' : '视角：第一人称');
    },
    onScreenshot: () => {
      // The pause menu covers the view, so a "screenshot" from here would be a
      // picture of the menu: close it first, grab the world, reopen.
      const wasPaused = paused;
      hud.hidePause();
      paused = false;
      takeScreenshot();
      if (wasPaused) {
        paused = true;
        const biomeKey = world.getDominantBiome(player.position.z);
        hud.showPause({
          distance: player.distanceTravelled,
          biomeName: world.biomes.definition(biomeKey).name,
        });
      }
    },
    onWheatMode: (mode) => {
      wheatMode = mode;
      saveWheatMode(mode);
      // The world rebuilds its wheat field over the next few frames; the road
      // ribbon and its furniture stay put.
      world?.applyWheatMode(mode, LOW_END);
      hud.flash(mode === 'experience' ? '画质：体验 · 小麦最密' : mode === 'performance' ? '画质：性能 · 小麦减密' : '画质：平衡 · 按设备自动');
    },
  });
  // Render the pause-menu mode selector with the current (stored) choice.
  hud.setWheatMode(wheatMode);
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
  });
  setLoading(0.14, '把地形压平在公路两侧…');
  await waitForFrame();

  world = new World(scene, seed, {
    quality: LOW_END ? 'low' : 'high',
    wheatMode,
    wheatParams: resolveWheatParams(wheatMode, LOW_END),
    onProgress: (progress) => {
      setLoading(0.14 + progress * 0.82, progress < 0.55 ? '种下麦子和骆驼刺…' : '把路牌钉进土里…');
    },
  });
  // A parked car or a moved crate is a change to this county: write it to the
  // world file a moment after it happens.
  world.onWorldChange = scheduleWorldSave;
  // ?z=21000 starts the walk at that kilometre stone instead of the county
  // line: the prairie is rare enough that it is 20 km south of the start, and
  // checking a biome should not cost an hour of walking.
  const startZParam = Number(params.get('z'));
  if (Number.isFinite(startZParam) && params.get('z')) {
    world.startZ = startZParam;
    world.startX = roadX(startZParam) + 1.5;
  }
  // The county change-set (moved cars etc.) comes back so the world the walker
  // left behind is the world that reappears.
  try {
    const savedWorld = await fetch(`/api/world?seed=${encodeURIComponent(seed)}`, { credentials: 'same-origin' });
    if (savedWorld.ok) world.applyWorldState(await savedWorld.json());
  } catch {
    // Offline or a bare file server: the world starts fresh, as before.
  }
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
  // While typing in a field (chat, seed), the keys belong to that field, not
  // the game's shortcuts.
  const target = event.target;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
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
  if (event.code === 'KeyI' && started && !paused && !reading) hud.toggleInventory();
  if (event.code === 'KeyV' && started && !reading) {
    event.preventDefault();
    const mode = player?.cycleView();
    hud.flash(mode === 'back' ? '视角：身后' : mode === 'front' ? '视角：面前' : '视角：第一人称');
  }
  if (event.code === 'KeyB' && started && !reading) {
    event.preventDefault();
    takeScreenshot();
  }
  if (event.code === 'KeyT' && started && !reading) {
    event.preventDefault();
    hud.toggleChat();
  }
  if (started && !reading && !paused) {
    const slot = { Digit1: 0, Digit2: 1, Digit3: 2 }[event.code];
    if (slot !== undefined) {
      event.preventDefault();
      hud.selectHotbarSlot(slot);
    }
    if (event.code === 'KeyG') {
      event.preventDefault();
      useSelectedSlot();
    }
  }
});

// The left button is the pick-up / interact hand. It only counts while the
// walk is actually live (pointer locked), so clicking a menu never swings at
// the world — and the bag's own buttons keep their clicks for themselves. A
// touch screen keeps its own way in: tapping the prompt pill.
// When nothing is close enough to pick up, the same swing becomes a punch:
// the server picks the walker in front of the fist, if any.
document.getElementById('app').addEventListener('mousedown', (event) => {
  if (event.button !== 0 || IS_TOUCH) return;
  if (event.target.closest('.inventory-box, .chat-box, .side-menu, .teleport-prompt, .map-panel, .biome-card')) return;
  if (!player?.locked || reading || paused) return;
  event.preventDefault();
  if (useSelectedSlot()) return;
  if (!interact()) attackForward();
});

/**
 * The item in the selected quick-bar slot, or null for bare fists. The bar
 * mirrors the bag's first three entries, in bag order.
 */
function selectedSlotItem() {
  if (!player) return null;
  const items = player.inventory?.items ?? [];
  return items[hud.hotbarSlot ?? 0] ?? null;
}

/**
 * Uses whatever the quick bar holds: a syringe starts the injection, a
 * canister pours into the tank (walking refills it at a pump, driving feeds
 * the engine). An empty slot — or anything unknown — swings the fist.
 * Returns true when the slot's action consumed the tap.
 */
function useSelectedSlot() {
  if (!player || !started || paused || player.dead || player.injecting) return false;
  const item = selectedSlotItem();
  if (!item) return false;
  if (item.key === 'epipen') {
    startInjection();
    return true;
  }
  if (item.key === 'oilcan') {
    // Out of the car the canister tops itself up at a pump; in the car it
    // feeds the engine. Mirrors the walking/driver branches of interact().
    if (player.car) {
      const msg = player.useCanisterItemToFuel(item);
      if (msg) hud.flash(msg);
      else hud.flash('用油桶加了油');
      hud.syncHotbar(player);
      return true;
    }
    const pump = world?.getNearestPump?.(player.position, 7);
    if (pump) {
      if ((item.fuel ?? 0) >= 0.5) {
        hud.flash('油桶已经加满了');
        return true;
      }
      item.fuel = item.maxFuel ?? FUEL_MAX;
      item.massKg = 5;
      hud.flash('油桶已加满');
      hud.syncHotbar(player);
      return true;
    }
    hud.flash('油桶（去加油站加油）');
    return true;
  }
  return false;
}

/**
 * Swings at the walker in front: the client only says "I swing"; the server
 * picks the target from its own copy of the county. A swing with nobody in
 * front is a swing at the air.
 */
/** The ray through the crosshair, cast from the walker's own eye. */
const attackDir = new Vector3();
const bodyPoint = new Vector3();

// The walker's body as a stack of spheres: feet, waist, chest, head. A punch
// connects when the look ray passes within a hand's width of one of them. The
// old rule was a 60-degree cone in front of the attacker, so a swing that went
// well past somebody's shoulder still counted as a hit.
const BODY_BANDS = [0.35, 0.8, 1.25, 1.5];
const BODY_RADIUS = 0.32;

/**
 * The walker the crosshair is really on, or null. Tests the body only — never
 * the name tag — and only walkers within arm's reach.
 */
function aimedPeerId() {
  if (!remotePlayers || !player) return null;
  const cosPitch = Math.cos(player.pitch);
  attackDir.set(-Math.sin(player.yaw) * cosPitch, Math.sin(player.pitch), -Math.cos(player.yaw) * cosPitch);
  let best = null;
  for (const entry of remotePlayers.players.values()) {
    if (!entry.figure?.visible) continue;
    const gx = entry.group.position.x;
    const gy = entry.group.position.y;
    const gz = entry.group.position.z;
    let nearest = null;
    for (const lift of BODY_BANDS) {
      bodyPoint.set(gx, gy + lift, gz);
      // Distance along the look direction, then the gap from that point to the
      // sphere's centre: the standard ray-sphere test without building a ray.
      const t = (bodyPoint.x - player.position.x) * attackDir.x
        + (bodyPoint.y - player.position.y) * attackDir.y
        + (bodyPoint.z - player.position.z) * attackDir.z;
      if (t < 0.2 || t > ATTACK_RANGE_M) continue;
      const cx = player.position.x + attackDir.x * t;
      const cy = player.position.y + attackDir.y * t;
      const cz = player.position.z + attackDir.z * t;
      const gap = Math.hypot(bodyPoint.x - cx, bodyPoint.y - cy, bodyPoint.z - cz);
      if (gap <= BODY_RADIUS && (nearest === null || t < nearest)) nearest = t;
    }
    if (nearest !== null && (best === null || nearest < best.distance)) {
      best = { id: entry.id, distance: nearest };
    }
  }
  return best ? best.id : null;
}

function attackForward() {
  if (!player || !started || paused || player.dead || player.injecting) return;
  // The arm goes forward for the swing itself, and the server is told which
  // walker (if any) is under the crosshair — not "somebody in front of me".
  if (ownFigure) ownFigure.swingAt = performance.now();
  multiplayer?.sendAttack(aimedPeerId());
}

/** The syringe animation state: null while idle, else a start timestamp. */
let injectAnim = null;
let injectHand = null;
let injectSyringe = null;

function buildInjectHand() {
  // A white glove around an unseen forearm: a palm, a thumb and four folded
  // fingers, plus the syringe it holds. Everything lives on the camera so it
  // swings with the look.
  const group = new Group();
  const glove = new MeshStandardMaterial({ color: 0xf2ede2, roughness: 0.55 });
  const palm = new Mesh(new BoxGeometry(0.09, 0.045, 0.11), glove);
  group.add(palm);
  const thumb = new Mesh(new BoxGeometry(0.028, 0.02, 0.06), glove);
  thumb.position.set(-0.052, 0.004, 0.035);
  thumb.rotation.y = 0.5;
  group.add(thumb);
  for (let i = 0; i < 4; i += 1) {
    const finger = new Mesh(new BoxGeometry(0.02, 0.018, 0.055), glove);
    finger.position.set(-0.032 + i * 0.023, 0.004, -0.072);
    group.add(finger);
  }
  // The syringe: the detailed GLB pen points along its −x, so it is turned to
  // +z (away from the eye, into the forearm). The hand-built barrel below is
  // the placeholder while the GLB streams in; it is swapped out the moment
  // the real model arrives.
  const barrel = new Mesh(new CylinderGeometry(0.014, 0.014, 0.12, 8), new MeshStandardMaterial({ color: 0xf7f4ea, roughness: 0.35 }));
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0.01, 0.028, -0.02);
  group.add(barrel);
  const fluid = new Mesh(new CylinderGeometry(0.011, 0.011, 0.07, 8), new MeshStandardMaterial({ color: 0xc9d8a8, roughness: 0.3 }));
  fluid.rotation.x = Math.PI / 2;
  fluid.position.set(0.01, 0.028, 0.005);
  group.add(fluid);
  const plunger = new Mesh(new CylinderGeometry(0.008, 0.008, 0.06, 6), world.materials.metalDark);
  plunger.rotation.x = Math.PI / 2;
  plunger.position.set(0.01, 0.028, 0.06);
  group.add(plunger);
  const needle = new Mesh(new CylinderGeometry(0.0022, 0.0022, 0.05, 6), world.materials.metalDark);
  needle.rotation.x = Math.PI / 2;
  needle.position.set(0.01, 0.028, -0.1);
  group.add(needle);
  cloneEpipenModel().then((model) => {
    if (!model) return;
    // The authored needle points along −x of the model; turning −90° about y
    // sends it along −z of the hand — away from the eye, into the forearm.
    model.rotation.y = -Math.PI / 2;
    model.position.set(0.01, 0.028, 0);
    group.add(model);
    // The placeholders were built pointing along ±z with the same origin; the
    // real pen replaces all four of them in one go.
    for (const part of [barrel, fluid, plunger, needle]) group.remove(part);
  }).catch(() => {});
  group.visible = false;
  // The camera must sit in the scene graph for its children (the glove) to
  // draw; three.js renders camera children only when the camera is attached.
  if (camera.parent !== scene) scene.add(camera);
  camera.add(group);
  return group;
}

/**
 * Runs the two-second injection: the gloved hand rises from the lower right,
 * presses the needle into the left forearm, holds, and withdraws. The effect
 * (+30 hp, −20 resist) lands with the needle, then the item is spent.
 */
function startInjection() {
  if (!player || !started || paused || player.dead || player.injecting) return;
  if (!player.findEpipen()) {
    hud.flash('背包里没有肾上腺素');
    return;
  }
  player.injecting = true;
  injectAnim = { startedAt: performance.now(), applied: false };
  if (!injectHand) injectHand = buildInjectHand();
  injectHand.visible = true;
  hud.flash('正在注射肾上腺素…');
}

function updateInjection(nowMs) {
  if (!injectAnim || !injectHand) return;
  const t = (nowMs - injectAnim.startedAt) / 2000; // 0..1 over the two seconds
  if (t >= 1) {
    // A slow frame can leapfrog the press moment entirely (headless renders
    // at a few frames per second): the effect still lands with the syringe.
    if (!injectAnim.applied) {
      injectAnim.applied = true;
      player.takeEpipen(hud.hotbarSlot ?? 0);
      player.applyInjection();
      hud.renderInventory();
      hud.syncHotbar(player);
      multiplayer?.sendInject();
      hud.flash('肾上腺素起效：生命 +30');
    }
    injectHand.visible = false;
    injectAnim = null;
    player.injecting = false;
    return;
  }
  // Rise in (0–0.25), press in (0.25–0.5), hold (0.5–0.8), withdraw (0.8–1).
  let height = 0; let depth = 0; let tilt = 0;
  if (t < 0.25) {
    const k = t / 0.25;
    height = 1 - k;
  } else if (t < 0.5) {
    height = 0;
    depth = (t - 0.25) / 0.25;
  } else if (t < 0.8) {
    depth = 1;
  } else {
    const k = (t - 0.8) / 0.2;
    depth = 1 - k;
    height = k * 0.6;
  }
  injectHand.position.set(0.16 - depth * 0.05, -0.16 + (1 - height) * -0.02 + height * -0.05, -0.34 + depth * 0.05);
  injectHand.rotation.set(-0.9 + tilt, 0, -0.35 + depth * 0.25);
  // The effect lands at the moment of full press.
  if (!injectAnim.applied && t >= 0.5) {
    injectAnim.applied = true;
    player.takeEpipen(hud.hotbarSlot ?? 0);
    player.applyInjection();
    hud.renderInventory();
    hud.syncHotbar(player);
    multiplayer?.sendInject();
    hud.flash('肾上腺素起效：生命 +30');
  }
}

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

// Leaving the page should not cost the walker their moved cars.
window.addEventListener('pagehide', () => {
  saveWorldState();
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
  try {
    animateInner();
  } catch (error) {
    // The freeze tell: an exception before renderer.render leaves the loop
    // alive but the picture dead. Show it instead of silently freezing.
    console.error('[animate]', error);
    const el = document.getElementById('loaderLabel');
    if (el && !window.__animateErrShown) {
      window.__animateErrShown = true;
      el.textContent = '渲染循环出错：' + (error?.message ?? error);
      document.getElementById('loader')?.classList.remove('is-hidden');
    }
  }
  requestAnimationFrame(animate);
}

function animateInner() {
  timer.update();
  const dt = Math.min(timer.getDelta(), 0.05);
  const time = timer.getElapsed();

  updateInjection(performance.now());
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
  // The hour-long clock on dropped items runs while the county is live, in
  // walking or in menus: a drop does not wait for somebody to look at it.
  droppedItems?.update();

  if (multiplayer && started && !paused) {
    multiplayer.sendPosition(
      player.position.x,
      player.feetY,
      player.position.z,
      player.yaw,
      player.car ? player.carId : 0,
      player.car ? player.seat ?? 0 : -1,
      player.inventory.items,
    );
  }
  remotePlayers?.update(dt, time);
  // The walker's own body rides the same loop, but only when the camera is
  // away from the eyes (third person): first person never draws a body.
  updateOwnFigure(dt);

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

  if (!started || paused || reading || hud.inventoryBox?.classList.contains('is-open')) {
    hud.setPrompt(null);
  } else if (player.car) {
    // 提示永远写「下车」：下车不再被加油挡住。手里（选中的快捷栏格）拿着
    // 油桶并按下使用键才加油——加油是主动动作，不是下车的代价。
    hud.setPrompt('下车');
  } else {
    const dropped = droppedItems?.getNearest(player.position, 2.2);
    if (dropped) {
      hud.setPrompt('捡起物品');
    } else {
      const oilCanister = world.getNearestOilCanister(player.position, 2.2);
      if (oilCanister) {
        hud.setPrompt('捡起油桶');
      } else if (world.getNearestEpipen?.(player.position, 2.2)) {
        // The syringe on the shop floor: the same prompt as the canisters, so
        // the walk-over-and-pick-up gesture is discoverable.
        hud.setPrompt('捡起肾上腺素');
      } else {
        const pump = world.getNearestPump(player.position, 7);
        if (pump) {
          const has = player.findOilCanister();
          if (has && (has.fuel ?? 0) < (has.maxFuel ?? FUEL_MAX) - 0.5) hud.setPrompt('加满油桶');
          else hud.setPrompt(null);
        } else {
          const vehicle = world.getNearestVehicle(player.position, 3.6);
          const nearSign = world.getNearestSign(player.position, 5.2);
          if (vehicle) {
            hud.setPrompt(vehicle.fuel > 0 ? '上车' : '上车（没油）');
          } else if (nearSign) {
            hud.setPrompt(hud.readSet.has(nearSign.worldKey) ? '再看一眼路牌' : '读一读路牌');
          } else {
            hud.setPrompt(null);
          }
        }
      }
    }
  }

  if (started) hud.update(player, world, dt);
  hud.setFuel(player.fuelLevel);
  renderer.render(scene, camera);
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
        get hotbarSlot() {
          return hud.hotbarSlot ?? 0;
        },
        selectHotbarSlot: (slot) => hud.selectHotbarSlot(slot),
        syncHotbar: () => hud.syncHotbar(player),
        useSelectedSlot: () => useSelectedSlot(),
        get player() {
          return player;
        },
        get environment() {
          return environment;
        },
        get remotePlayers() {
          return remotePlayers;
        },
        get hud() {
          return hud;
        },
        get lastShot() {
          return lastShot;
        },
        screenshot() {
          takeScreenshot();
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

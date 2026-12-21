import { CHUNK_LENGTH, ROAD_HALF, ROAD_SHOULDER } from '../core/constants.js';
import { BIOMES } from '../world/biomes.js';
import { roadX } from '../world/road.js';
import { ITEMS } from '../player/inventory.js';

const BIOME_ORDER = ['wheat', 'desert', 'snow', 'plains'];
const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const headingNames = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function normalizeDegrees(value) {
  return ((value % 360) + 360) % 360;
}

export class Hud {
  constructor({ seed }) {
    this.seed = seed;
    this.$ = (id) => document.getElementById(id);
    this.startScreen = this.$('startScreen');
    this.loader = this.$('loader');
    this.pauseScreen = this.$('pauseScreen');
    this.readerScreen = this.$('signReader');
    this.hud = this.$('hud');
    this.compassCanvas = this.$('compassCanvas');
    this.compassCtx = this.compassCanvas.getContext('2d');
    this.minimap = this.$('minimap');
    this.mapCtx = this.minimap.getContext('2d');
    this.currentBiome = null;
    this.biomeToastTimer = null;
    this.mapTimer = 0;
    this.readSet = this.loadReadSet();
    this.promptVisible = false;
    this.readerOpen = false;
    this.onReaderClose = null;
    this.lastSign = null;
    this.spanKey = null;
    this.chatOpen = false;
    this.tpOpen = false;
    this.tpList = [];
    this.tpIndex = 0;
    this.tpAnswer = null;
    this.tpAskTicker = null;
    this.onTeleportPick = null;
    this.lastBarrelKey = '';
    this.lastHotbarKey = '';
    // The HUD is redrawn every frame; remember the last strings written to the
    // live read-outs so unchanged text does not dirty the layout each frame.
    this.lastHeadingText = '';
    this.lastDistanceText = '';
    this.lastRoadText = '';
    this.setSeed(seed);
  }

  loadReadSet() {
    try {
      const raw = localStorage.getItem(`wheatfield.read.${this.seed}`);
      const parsed = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(parsed) ? parsed : []);
    } catch {
      return new Set();
    }
  }

  saveReadSet() {
    try {
      localStorage.setItem(`wheatfield.read.${this.seed}`, JSON.stringify([...this.readSet]));
    } catch {
      // Private browsing or a full disk: reading still works without storage.
    }
  }

  setSeed(seed) {
    this.seed = seed;
    this.seedLabel = this.$('seedLabel');
    this.seedInput = this.$('seedInput');
    if (this.seedLabel) this.seedLabel.textContent = `SEED ${seed}`;
    if (this.seedInput) this.seedInput.value = String(seed);
    this.$('signCount').textContent = String(this.readSet.size);
  }

  /**
   * The teleport card's controls: the two answer buttons, the close cross and
   * the backdrop. Every one of them has a keyboard path, but on a touch screen
   * these are the only paths there are.
   */
  bindTeleportControls() {
    this.$('tpAccept')?.addEventListener('click', () => this.answerTeleport(true));
    this.$('tpDecline')?.addEventListener('click', () => this.answerTeleport(false));
    this.$('tpClose')?.addEventListener('click', () => this.closeTeleportPicker());
    // A tap anywhere off the card closes it. pointerdown, not click: the backdrop
    // exists only to be dismissed, so it should not wait to see if it was a tap.
    this.$('tpBackdrop')?.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.closeTeleportPicker();
    });
  }

  bindStartControls({ onStart, onReseed, onSwitchAccount, onSignOut }) {
    this.onStart = onStart;
    this.onReseed = onReseed;
    this.onSwitchAccount = onSwitchAccount;
    this.onSignOut = onSignOut;
    this.$('switchAccountButton').addEventListener('click', () => this.onSwitchAccount?.());
    this.$('signOutButton').addEventListener('click', () => this.onSignOut?.());
    this.$('startButton').addEventListener('click', () => this.onStart?.());
    this.$('resumeButton').addEventListener('click', () => this.onStart?.());
    const reseed = () => {
      const value = this.seedInput.value.trim() || String(Date.now() % 100000000);
      this.onReseed?.(value);
    };
    this.$('reseedButton').addEventListener('click', reseed);
    this.$('pauseReseedButton').addEventListener('click', reseed);
    this.$('backToTitleButton').addEventListener('click', () => window.location.reload());
    this.$('seedInput').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        reseed();
      }
    });
    this.$('closeReader').addEventListener('click', () => this.closeReader());
  }

  setLoading(progress, label) {
    const bar = this.$('loaderProgress');
    if (bar) bar.style.width = `${Math.round(clamp01(progress) * 100)}%`;
    if (label) this.$('loaderLabel').textContent = label;
  }

  showLoader() {
    this.loader.classList.remove('is-hidden');
  }

  hideLoader() {
    this.loader.classList.add('is-hidden');
  }

  showStart() {
    this.startScreen.classList.remove('is-hidden');
    this.hud.classList.add('is-hidden');
    this.pauseScreen.classList.add('is-hidden');
  }

  enterGame() {
    this.startScreen.classList.add('is-hidden');
    this.loader.classList.add('is-hidden');
    this.pauseScreen.classList.add('is-hidden');
    this.hud.classList.remove('is-hidden');
    this.$('firstHint').classList.remove('dismiss');
    clearTimeout(this.firstHintTimer);
    this.firstHintTimer = window.setTimeout(() => this.$('firstHint').classList.add('dismiss'), 11000);
  }

  showPause({ distance, biomeName }) {
    this.pauseScreen.classList.remove('is-hidden');
    this.$('pauseDistance').textContent = `${(distance / 1000).toFixed(2)} km`;
    this.$('pauseSigns').textContent = String(this.readSet.size);
    this.$('pauseBiome').textContent = biomeName;
    this.$('firstHint').classList.add('dismiss');
  }

  hidePause() {
    this.pauseScreen.classList.add('is-hidden');
  }

  flash(text) {
    const toast = this.$('miniToast');
    if (!toast) return;
    toast.textContent = text;
    toast.classList.add('show');
    clearTimeout(this.miniToastTimer);
    this.miniToastTimer = window.setTimeout(() => toast.classList.remove('show'), 1500);
  }

  /**
   * The fuel bar. It only exists while driving: passing null hides it, so a
   * walker never sees a gauge that means nothing.
   */
  /** Who is walking this county with you. -1 means the socket is down. */
  setOnline(count) {
    const node = this.$('menuOnline');
    const state = this.$('menuState');
    if (!node) return;
    if (count === null || count === undefined) {
      node.textContent = '—';
      node.className = 'is-muted';
      if (state) {
        state.textContent = '离线';
        state.className = 'side-menu-state is-offline';
      }
      return;
    }
    if (count < 0) {
      node.textContent = '离线';
      node.className = 'is-muted';
      if (state) {
        state.textContent = '离线';
        state.className = 'side-menu-state is-offline';
      }
      return;
    }
    // The server only sends people this walker is allowed to see, so "1" here
    // means one other person in the county, not one connection.
    node.textContent = count > 0 ? `在线 ${count + 1}` : '独自一人';
    node.className = count > 0 ? '' : 'is-muted';
    if (state) {
      state.textContent = '在线';
      state.className = 'side-menu-state is-online';
    }
  }

  /** The address the server saw this session arrive from. */
  /**
   * The address the server sees for this connection. `null` means it genuinely
   * does not know: an opaque TCP tunnel (frp `type = "tcp"`) carries no client
   * address, so the honest answer is "内网穿透" rather than a misleading
   * 127.0.0.1 that looks like a bug.
   */
  setIp(ip) {
    const node = this.$('menuIp');
    if (!node) return;
    // undefined = nothing to show (offline); null = the server cannot know.
    node.textContent = ip === null ? '内网穿透' : (ip || '—');
    node.classList.toggle('is-muted', !ip);
  }

  /** Round-trip time in ms, or null while the socket is down. */
  setPing(ms) {
    const node = this.$('menuPing');
    if (!node) return;
    if (ms === null || ms === undefined) {
      node.textContent = '—';
      node.className = 'is-muted';
      return;
    }
    node.textContent = `${ms} ms`;
    node.className = ms < 60 ? 'is-good' : ms < 160 ? 'is-fair' : 'is-poor';
  }

  /** The name on the door, shown in the HUD and on the pause card. */
  setAccount(name) {
    const pauseNode = this.$('pauseAccount');
    if (pauseNode) {
      pauseNode.textContent = name || '离线漫游';
      pauseNode.classList.toggle('is-offline', !name);
    }
    // Signing out is meaningless without an account: the two buttons below the
    // pause card are there, but only one of them can do anything.
    const signOut = this.$('signOutButton');
    if (signOut) signOut.disabled = !name;
    const switchAccount = this.$('switchAccountButton');
    if (switchAccount) switchAccount.disabled = !name;
    const node = this.$('menuName');
    if (!node) return;
    node.textContent = name || '离线漫游';
    node.classList.toggle('is-muted', !name);
  }

  /**
   * The fuel drums in hand: how many are full and how many are empty. Hidden
   * while the walker carries none, so a normal walk sees nothing new; the
   * counts are compared before anything is written, like the other read-outs.
   */
  setBarrels({ empty = 0, full = 0 } = {}) {
    const gauge = this.$('canGauge');
    if (!gauge) return;
    const key = `${full}:${empty}`;
    if (key === this.lastBarrelKey) return;
    this.lastBarrelKey = key;
    gauge.classList.toggle('is-hidden', full + empty === 0);
    this.$('canFull').textContent = String(full);
    this.$('canEmpty').textContent = String(empty);
  }

  // -------------------------------------------------------------- inventory

  /**
   * The bag card. `entries` is [{ id, name, count, weight }] already shaped by
   * the caller, so the HUD does not have to know the item catalogue; `weight`
   * and `capacity` fill the header.
   */
  setInventory(entries, weight, capacity, onAssign = null) {
    const list = this.$('invList');
    if (!list) return;
    this.invWeight = weight;
    this.invCapacity = capacity;
    list.innerHTML = '';
    for (const entry of entries ?? []) {
      const row = document.createElement('li');
      const item = document.createElement('span');
      item.className = 'inv-item';
      const name = document.createElement('b');
      name.textContent = entry.name;
      item.append(name);
      if (entry.id) {
        const id = document.createElement('i');
        id.textContent = entry.id;
        item.append(id);
      }
      const right = document.createElement('span');
      const count = document.createElement('span');
      count.className = 'inv-count';
      count.textContent = `${entry.count} ×`;
      const mass = document.createElement('span');
      mass.className = 'inv-weight';
      mass.textContent = `${entry.weight} kg`;
      right.append(count, mass);
      // A bag item can be put on the hotbar: it stays in the bag (still weighs,
      // the slot shows its count) but is given a quick slot. The dagger is not
      // a bag item, so it never gets this button.
      if (onAssign && !this.onAssignItem) this.onAssignItem = onAssign;
      if (this.onAssignItem) {
        const assign = document.createElement('button');
        assign.className = 'inv-assign';
        assign.type = 'button';
        assign.textContent = '放快捷栏';
        assign.setAttribute('aria-label', `把${entry.name}放到快捷栏`);
        assign.addEventListener('click', () => this.onAssignItem?.(entry.id));
        right.append(assign);
      }
      row.append(item, right);
      list.append(row);
    }
    this.$('invEmpty').classList.toggle('is-hidden', (entries ?? []).length > 0);
    this.$('invWeight').textContent = `${weight ?? 0} / ${capacity ?? 0} kg`;
  }

  showInventory() {
    const card = this.$('inventory');
    if (!card) return;
    card.classList.remove('is-hidden');
  }

  hideInventory() {
    this.$('inventory')?.classList.add('is-hidden');
  }

  /** Whether the hotbar is currently on screen. */
  isHotbarVisible() {
    return this.$('hotbar')?.classList.contains('is-visible') ?? false;
  }

  /** Shows or hides the hotbar. */
  setHotbarVisible(on) {
    this.$('hotbar')?.classList.toggle('is-visible', Boolean(on));
  }

  /** Flips the hotbar on or off; returns the new state. */
  toggleHotbar() {
    const next = !this.isHotbarVisible();
    this.setHotbarVisible(next);
    return next;
  }

  /** Moves the hotbar's selection highlight to slot 0..2. */
  selectSlot(slot) {
    const slots = [...(this.$('hotbar')?.querySelectorAll('.hot-slot') ?? [])];
    slots.forEach((button, index) => button.classList.toggle('is-selected', index === slot));
  }

  /**
   * Renders the three hotbar slots from the walker's inventory. Slot 0 is the
   * dagger; slots 1 and 2 reference bag items, so their labels and counts come
   * from the bag. Empty slots show 空.
   */
  setHotbar(player) {
    const container = this.$('hotbar');
    if (!container) return;
    // The labels only change when a slot's item or the bag count changes; skip
    // the writes on identical frames the way the fuel gauge does.
    const key = `${player.hotbar[0].item}|${player.hotbar[1].item}|${player.hotbar[2].item}|`
      + `${player.inventory?.barrel_empty ?? 0}|${player.inventory?.barrel_full ?? 0}`;
    if (key === this.lastHotbarKey) return;
    this.lastHotbarKey = key;
    const slots = [...container.querySelectorAll('.hot-slot')];
    for (let i = 0; i < slots.length; i += 1) {
      const item = player.hotbarItem(i);
      const name = slots[i].querySelector('span');
      const count = slots[i].querySelector('b');
      if (item === 'dagger') {
        if (name) name.textContent = '匕首';
        if (count) count.textContent = String(i + 1);
      } else if (item && (player.inventory?.[item] ?? 0) > 0) {
        if (name) name.textContent = ITEMS[item]?.name ?? item;
        if (count) count.textContent = String(player.inventory[item]);
      } else {
        // Empty slot, or a reference to an item the bag no longer holds.
        if (name) name.textContent = '空';
        if (count) count.textContent = String(i + 1);
      }
    }
  }

  /** The walker's health, 0..1, drawn on the vitals bar the shell already ships. */
  setHealth(level) {
    const bar = this.$('vitalHealth');
    if (!bar) return;
    const clamped = Math.max(0, Math.min(1, Number(level) || 0));
    if (Math.abs(clamped - (this.lastHealth ?? -1)) < 0.002) return;
    this.lastHealth = clamped;
    bar.style.setProperty('--fill', clamped.toFixed(3));
    bar.classList.toggle('is-low', clamped < 0.3);
  }

  setFuel(level) {
    const gauge = this.$('fuelGauge');
    if (!gauge) return;
    if (level === null) {
      gauge.classList.add('is-hidden');
      this.fuelLevel = null;
      return;
    }
    if (!gauge.classList.contains('is-hidden')) {
      // Same value, same bar: no layout work every frame.
      if (Math.abs((this.fuelLevel ?? -1) - level) < 0.002) return;
    }
    gauge.classList.remove('is-hidden');
    this.fuelLevel = level;
    const bar = this.$('fuelFill');
    bar.style.transform = `scaleX(${Math.max(0.001, level).toFixed(3)})`;
    bar.classList.toggle('is-low', level < 0.18);
    this.$('fuelText').textContent = `${Math.round(level * 100)}%`;
  }

  // ------------------------------------------------------------ teleporting

  /** Opens the picker on a roster of {id, name, distance}. */
  openTeleportPicker(list, selectedIndex = 0) {
    this.tpList = list;
    this.tpIndex = list.length ? Math.min(selectedIndex, list.length - 1) : 0;
    this.tpOpen = true;
    this.renderTeleportPicker();
    this.$('teleportPicker').classList.remove('is-hidden');
    this.$('teleportPicker').setAttribute('aria-hidden', 'false');
    // Touch only: the dim sheet swallows the taps that would otherwise reach
    // the stick or the look surface underneath the card.
    this.$('tpBackdrop')?.classList.remove('is-hidden');
  }

  closeTeleportPicker() {
    this.tpOpen = false;
    this.$('teleportPicker').classList.add('is-hidden');
    this.$('teleportPicker').setAttribute('aria-hidden', 'true');
    this.$('tpBackdrop')?.classList.add('is-hidden');
  }

  renderTeleportPicker() {
    const listNode = this.$('tpList');
    if (!listNode) return;
    const list = this.tpList ?? [];
    listNode.innerHTML = '';
    list.forEach((entry, index) => {
      const item = document.createElement('li');
      item.className = index === this.tpIndex ? 'is-selected' : '';
      const label = document.createElement('span');
      label.textContent = entry.name;
      const distance = document.createElement('span');
      distance.className = 'tp-distance';
      distance.textContent = entry.distance >= 1
        ? `${entry.distance >= 1000 ? `${(entry.distance / 1000).toFixed(1)} km` : `${Math.round(entry.distance)} m`}`
        : '';
      item.append(label, distance);
      item.addEventListener('click', () => {
        this.tpIndex = index;
        this.renderTeleportPicker();
        this.onTeleportPick?.(entry);
      });
      listNode.append(item);
    });
    this.$('tpEmpty').classList.toggle('is-hidden', list.length > 0);
    this.$('tpCount').textContent = `${list.length} 位`;
  }

  /** Moves the highlight; returns the entry now under it. */
  moveTeleportSelection(delta) {
    const list = this.tpList ?? [];
    if (!list.length) return null;
    this.tpIndex = (this.tpIndex + delta + list.length) % list.length;
    this.renderTeleportPicker();
    return list[this.tpIndex];
  }

  selectedTeleportTarget() {
    return (this.tpList ?? [])[this.tpIndex] ?? null;
  }

  get teleportPickerOpen() {
    return Boolean(this.tpOpen);
  }

  /**
   * Somebody asked to come here. `onAnswer(true|false)` is called by the keys
   * or the buttons; the card also fades itself out when the request expires.
   */
  showTeleportRequest({ name, seconds = 30 }, onAnswer) {
    this.tpAnswer = onAnswer;
    this.$('tpAskName').textContent = name ?? '某人';
    this.$('teleportAsk').classList.remove('is-hidden');
    clearInterval(this.tpAskTicker);
    let left = seconds;
    const tick = () => {
      this.$('tpAskTimer').textContent = left > 0 ? `${left} 秒后自动拒绝` : '';
      if (left <= 0) clearInterval(this.tpAskTicker);
      left -= 1;
    };
    tick();
    this.tpAskTicker = setInterval(tick, 1000);
  }

  hideTeleportRequest() {
    clearInterval(this.tpAskTicker);
    this.tpAskTicker = null;
    this.$('teleportAsk').classList.add('is-hidden');
    this.tpAnswer = null;
  }

  answerTeleport(accept) {
    const callback = this.tpAnswer;
    this.hideTeleportRequest();
    callback?.(Boolean(accept));
  }

  get teleportRequestOpen() {
    return Boolean(this.tpAnswer);
  }

  // ------------------------------------------------------------------ chat

  /**
   * Appends one line to the log. `name` is null for system lines (commands and
   * notices), which are drawn without a speaker.
   */
  addChat({ name = null, text, ttl = 14000 }) {
    const log = this.$('chatLog');
    if (!log) return;
    const line = document.createElement('div');
    line.className = name ? 'chat-line' : 'chat-line is-system';
    if (name) {
      const who = document.createElement('b');
      who.textContent = name;
      line.append(who);
    }
    line.append(document.createTextNode(text));
    log.append(line);
    // Keep the log short: an old line is not worth a scrollbar over the road.
    while (log.children.length > 6) log.firstChild.remove();
    if (ttl > 0) {
      window.setTimeout(() => {
        line.classList.add('is-fading');
        window.setTimeout(() => line.remove(), 700);
      }, ttl);
    }
  }

  /** Opens the chat field and focuses it. Returns false when it is unavailable. */
  openChat(prefill = '') {
    const form = this.$('chatForm');
    const input = this.$('chatInput');
    if (!form || !input) return false;
    form.classList.remove('is-hidden');
    input.value = prefill;
    this.chatOpen = true;
    // The pointer stays locked — releasing it would pause the game — so the
    // walker's own key handling is blocked instead (see Player.inputBlocked).
    input.focus({ preventScroll: true });
    return true;
  }

  closeChat() {
    const form = this.$('chatForm');
    const input = this.$('chatInput');
    if (!form || !input) return;
    form.classList.add('is-hidden');
    input.value = '';
    input.blur();
    this.chatOpen = false;
  }

  get chatVisible() {
    return Boolean(this.chatOpen);
  }

  setPrompt(text) {
    const prompt = this.$('interactionPrompt');
    if (!text) {
      prompt.classList.add('is-hidden');
      this.promptVisible = false;
      return;
    }
    if (this.$('promptText').textContent !== text) this.$('promptText').textContent = text;
    prompt.classList.remove('is-hidden');
    this.promptVisible = true;
  }

  updateBiome(key, world, z) {
    if (!key || key === this.currentBiome) return;
    this.currentBiome = key;
    const definition = BIOMES[key];
    const card = this.$('biomeCard');
    document.documentElement.style.setProperty('--accent', definition.accent);
    const hex = definition.accent.replace('#', '');
    const accentRgb = `${parseInt(hex.slice(0, 2), 16)}, ${parseInt(hex.slice(2, 4), 16)}, ${parseInt(hex.slice(4, 6), 16)}`;
    document.documentElement.style.setProperty('--accent-rgb', accentRgb);
    this.$('biomeEn').textContent = definition.english;
    this.$('biomeName').textContent = definition.name;
    this.$('biomeBlurb').textContent = definition.blurb;
    this.$('biomeIndex').textContent = `BIOME 0${BIOME_ORDER.indexOf(key) + 1} / 04`;
    this.$('toastName').textContent = definition.name;
    this.$('toastEn').textContent = definition.english;
    const toast = this.$('biomeToast');
    toast.classList.add('show');
    clearTimeout(this.biomeToastTimer);
    this.biomeToastTimer = window.setTimeout(() => toast.classList.remove('show'), 3600);
    card.animate(
      [
        { opacity: 0.35, transform: 'translateY(8px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 600, easing: 'ease-out' },
    );
  }

  openReader(sign) {
    if (!sign) return;
    this.readerOpen = true;
    const isNew = !this.readSet.has(sign.worldKey);
    this.readSet.add(sign.worldKey);
    this.saveReadSet();
    this.lastSign = sign;
    this.$('readerPhrase').textContent = sign.phrase;
    this.$('readerSub').textContent = sign.subtitle;
    const number = String(([...this.readSet].indexOf(sign.worldKey) + 1)).padStart(3, '0');
    this.$('readerIndex').textContent = `NO. ${number}`;
    this.$('readerStatus').textContent = isNew
      ? `新收录 · ${this.readSet.size} / ∞`
      : `重读 · ${this.readSet.size} / ∞`;
    this.$('signCount').textContent = String(this.readSet.size);
    this.readerScreen.classList.remove('is-hidden');
    this.$('interactionPrompt').classList.add('is-hidden');
    this.$('firstHint').classList.add('dismiss');
  }

  closeReader() {
    if (!this.readerOpen) return;
    this.readerOpen = false;
    this.readerScreen.classList.add('is-hidden');
    this.setPrompt(null);
    this.onReaderClose?.();
  }

  update(player, world, dt) {
    const heading = normalizeDegrees((Math.atan2(-Math.sin(player.yaw), -Math.cos(player.yaw)) * 180) / Math.PI);
    this.drawCompass(heading);
    const cardinalIndex = Math.round(heading / 45) % 8;
    const headingText = `${CARDINALS[cardinalIndex]} ${String(Math.round(heading)).padStart(3, '0')}°`;
    if (headingText !== this.lastHeadingText) {
      this.lastHeadingText = headingText;
      this.$('headingText').textContent = headingText;
    }
    const distanceText = (player.distanceTravelled / 1000).toFixed(2);
    if (distanceText !== this.lastDistanceText) {
      this.lastDistanceText = distanceText;
      this.$('distance').textContent = distanceText;
    }

    const distanceFromRoad = Math.abs(player.position.x - roadX(player.position.z));
    // A span is only "entered" while the walker is actually on the carriageway.
    const span = world.landform?.sectionAt(player.position.z) ?? null;
    const onSpan = span && distanceFromRoad < 9.2 ? span : null;
    const spanKey = onSpan ? `${onSpan.kind}:${onSpan.feature.z0}` : null;
    if (spanKey !== this.spanKey) {
      this.spanKey = spanKey;
      if (onSpan) this.flash(onSpan.kind === 'bridge' ? '走上桥面 · 桥下是雪谷' : '进入隧道 · 山体在头顶');
    }
    let roadText;
    if (onSpan) {
      roadText = onSpan.kind === 'bridge' ? '正在过桥' : '隧道中';
    } else if (distanceFromRoad < ROAD_HALF + ROAD_SHOULDER) {
      roadText = '正在公路上';
    } else if (distanceFromRoad < 30) {
      roadText = `距公路 ${Math.round(distanceFromRoad)} m`;
    } else {
      roadText = '离开公路';
    }
    if (roadText !== this.lastRoadText) {
      this.lastRoadText = roadText;
      this.$('roadBearing').textContent = roadText;
    }

    this.mapTimer += dt;
    if (this.mapTimer > 0.16) {
      this.mapTimer = 0;
      this.drawMinimap(player, world);
      this.$('mapCoords').textContent = `X ${Math.round(player.position.x)} · Z ${Math.round(player.position.z)}`;
    }
  }

  drawCompass(heading) {
    const ctx = this.compassCtx;
    const width = this.compassCanvas.width;
    const center = width / 2;
    const pixelsPerDegree = 5.1;
    ctx.clearRect(0, 0, width, this.compassCanvas.height);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let offset = -50; offset <= 50; offset += 1) {
      const degree = normalizeDegrees(heading + offset);
      if (Math.abs(degree - Math.round(degree)) > 0.02) continue;
      const rounded = Math.round(degree);
      if (rounded % 5 !== 0) continue;
      const x = center + (offset - (heading - Math.floor(heading))) * pixelsPerDegree;
      const major = rounded % 45 === 0;
      ctx.strokeStyle = major ? 'rgba(240,232,214,0.7)' : 'rgba(240,232,214,0.26)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, 48 - (major ? 14 : 6));
      ctx.lineTo(x, 48);
      ctx.stroke();
      if (major) {
        const label = rounded % 90 === 0 ? CARDINALS[Math.round(rounded / 90) % 4] : `${rounded}`;
        ctx.fillStyle = rounded % 90 === 0 ? 'rgba(240,232,214,0.86)' : 'rgba(240,232,214,0.38)';
        ctx.font = rounded % 90 === 0
          ? '600 15px "Noto Sans SC Variable", sans-serif'
          : '500 9px "Noto Sans SC Variable", sans-serif';
        ctx.fillText(label, x, 21);
      }
    }
  }

  drawMinimap(player) {
    const ctx = this.mapCtx;
    const width = this.minimap.width;
    const height = this.minimap.height;
    const centerX = width / 2;
    const centerY = height / 2;
    const scaleX = 1.23;
    const scaleZ = 1.08;
    const pz = player.position.z;
    const px = player.position.x;
    const toX = (x) => centerX + (x - px) * scaleX;
    const toY = (z) => centerY - (z - pz) * scaleZ;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#192019';
    ctx.fillRect(0, 0, width, height);

    // Biome bands run across the route.
    for (let z = pz - 170; z < pz + 170; z += 12) {
      const biome = this.worldDominant(z);
      const def = BIOMES[biome];
      ctx.fillStyle = def.mapColor;
      ctx.globalAlpha = 0.2;
      const y = toY(z + 12);
      const h = 12 * scaleZ + 1;
      ctx.fillRect(0, y, width, h);
      ctx.globalAlpha = 1;
    }

    ctx.strokeStyle = 'rgba(222,208,174,0.08)';
    ctx.lineWidth = 1;
    for (let i = -3; i <= 3; i += 1) {
      ctx.beginPath();
      ctx.moveTo(centerX + i * 65, 0);
      ctx.lineTo(centerX + i * 65, height);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, centerY + i * 60);
      ctx.lineTo(width, centerY + i * 60);
      ctx.stroke();
    }

    // Road ribbon.
    ctx.beginPath();
    for (let i = 0; i <= 80; i += 1) {
      const z = pz - 175 + (i / 80) * 350;
      const x = toX(roadX(z));
      const y = toY(z);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(12,15,12,0.85)';
    ctx.lineWidth = 9;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.strokeStyle = '#c9ac6e';
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,245,220,0.45)';
    ctx.lineWidth = 0.9;
    ctx.setLineDash([5, 8]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Bridges and tunnels sit on top of the route: a solid casing for a span
    // over a gorge, a dashed one for a bore through a ridge.
    const landform = this.world?.landform;
    if (landform) {
      for (const feature of landform.featuresNear(pz, 175)) {
        const bridge = feature.kind === 'bridge';
        const steps = 14;
        ctx.beginPath();
        for (let i = 0; i <= steps; i += 1) {
          const z = feature.z0 + ((feature.z1 - feature.z0) * i) / steps;
          const x = toX(roadX(z));
          const y = toY(z);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.lineCap = 'butt';
        ctx.strokeStyle = 'rgba(10,13,11,0.9)';
        ctx.lineWidth = 13;
        ctx.stroke();
        ctx.strokeStyle = bridge ? '#8fb6cf' : '#d8a05c';
        ctx.lineWidth = bridge ? 7 : 5;
        ctx.setLineDash(bridge ? [] : [7, 5]);
        ctx.stroke();
        ctx.setLineDash([]);
        if (bridge) {
          // Rungs so a span reads as a span even when the map is scaled down.
          ctx.strokeStyle = 'rgba(10,13,11,0.55)';
          ctx.lineWidth = 1;
          for (let i = 1; i < steps; i += 1) {
            const z = feature.z0 + ((feature.z1 - feature.z0) * i) / steps;
            const x = toX(roadX(z));
            const y = toY(z);
            ctx.beginPath();
            ctx.moveTo(x - 5, y);
            ctx.lineTo(x + 5, y);
            ctx.stroke();
          }
        }
      }
      ctx.lineCap = 'round';
    }

    // Farmsteads and signs from loaded chunks.
    for (const chunk of this.chunkList(player)) {
      for (const site of chunk.sites ?? []) {
        if (Math.abs(site.z - pz) > 180 || Math.abs(site.x - px) > 170) continue;
        const x = toX(site.x);
        const y = toY(site.z);
        ctx.fillStyle = '#e2d8bf';
        ctx.fillRect(x - 3, y - 3, 6, 6);
        ctx.strokeStyle = 'rgba(22,28,22,0.8)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x - 3, y - 3, 6, 6);
      }
      for (const sign of chunk.signs) {
        if (Math.abs(sign.z - pz) > 180 || Math.abs(sign.x - px) > 170) continue;
        const x = toX(sign.x);
        const y = toY(sign.z);
        ctx.beginPath();
        ctx.arc(x, y, 3.1, 0, Math.PI * 2);
        ctx.fillStyle = this.readSet.has(sign.worldKey) ? '#e4c47b' : '#b18b50';
        ctx.fill();
        ctx.strokeStyle = 'rgba(18,23,18,0.8)';
        ctx.stroke();
      }
    }

    // Cars and filling stations. Stations are square with a pump bar so a
    // driver can spot one across four kilometres of map; cars are small ticks.
    const drawCar = (vehicle) => {
      const x = toX(vehicle.x);
      const y = toY(vehicle.z);
      ctx.fillStyle = vehicle.fuel > 0 ? '#b9c4a6' : '#7d8478';
      ctx.fillRect(x - 1.6, y - 2.6, 3.2, 5.2);
    };
    for (const chunk of this.chunkList(player)) {
      for (const station of chunk.stations ?? []) {
        if (Math.abs(station.z - pz) > 180 || Math.abs(station.x - px) > 170) continue;
        const x = toX(station.x);
        const y = toY(station.z);
        ctx.fillStyle = 'rgba(18,23,18,0.85)';
        ctx.fillRect(x - 5, y - 5, 10, 10);
        ctx.fillStyle = '#d9924f';
        ctx.fillRect(x - 4, y - 4, 8, 8);
        ctx.fillStyle = '#1a1f19';
        ctx.fillRect(x - 1, y - 2.6, 2, 5.2);
      }
      for (const vehicle of chunk.vehicles ?? []) {
        if (Math.abs(vehicle.z - pz) > 180 || Math.abs(vehicle.x - px) > 170) continue;
        drawCar(vehicle);
      }
    }
    // Cars the walker has driven stay findable: they are not in any chunk any
    // more, so the map draws them from the world's roaming list instead.
    for (const vehicle of this.world?.roamingVehicles ?? []) {
      if (player.car && player.car.vehicle === vehicle) continue;
      if (Math.abs(vehicle.z - pz) > 180 || Math.abs(vehicle.x - px) > 170) continue;
      drawCar(vehicle);
    }

    // Player triangular heading marker.
    const forwardX = -Math.sin(player.yaw);
    const forwardY = Math.cos(player.yaw);
    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.rotate(Math.atan2(forwardX, forwardY));
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(6.2, 6);
    ctx.lineTo(0, 3.2);
    ctx.lineTo(-6.2, 6);
    ctx.closePath();
    ctx.fillStyle = '#f0e2be';
    ctx.fill();
    ctx.strokeStyle = 'rgba(20,28,22,0.8)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    // North arrow and scale bar.
    ctx.fillStyle = 'rgba(240,232,214,0.55)';
    ctx.font = '600 11px "Noto Sans SC Variable", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', width / 2, 22);
    ctx.beginPath();
    ctx.moveTo(width / 2, 28);
    ctx.lineTo(width / 2 - 4, 36);
    ctx.lineTo(width / 2 + 4, 36);
    ctx.closePath();
    ctx.fill();
    const scaleStart = width - 104;
    const scaleY = height - 22;
    ctx.strokeStyle = 'rgba(240,232,214,0.6)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(scaleStart, scaleY);
    ctx.lineTo(scaleStart + 50 * scaleX, scaleY);
    ctx.moveTo(scaleStart, scaleY - 3);
    ctx.lineTo(scaleStart, scaleY + 3);
    ctx.moveTo(scaleStart + 50 * scaleX, scaleY - 3);
    ctx.lineTo(scaleStart + 50 * scaleX, scaleY + 3);
    ctx.stroke();
    ctx.fillStyle = 'rgba(240,232,214,0.45)';
    ctx.font = '500 8px "Noto Sans SC Variable", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('50 m', width - 13, scaleY - 5);

    ctx.strokeStyle = 'rgba(222,208,174,0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, width - 1, height - 1);
  }

  chunkList(player) {
    const pz = player.position.z;
    const chunks = [];
    for (const chunk of this.world.roadChunks.values()) {
      const center = chunk.index * CHUNK_LENGTH + CHUNK_LENGTH / 2;
      if (Math.abs(center - pz) < 500) chunks.push(chunk);
    }
    return chunks;
  }

  worldDominant(z) {
    return this.world.getDominantBiome(z);
  }

  attachWorld(world) {
    this.world = world;
  }
}

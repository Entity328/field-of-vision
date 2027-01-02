import { CHUNK_LENGTH, ROAD_HALF, ROAD_SHOULDER } from '../core/constants.js';
import { BIOMES } from '../world/biomes.js';
import { roadX } from '../world/road.js';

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
    // The HUD is redrawn every frame; remember the last strings written to the
    // live read-outs so unchanged text does not dirty the layout each frame.
    this.lastHeadingText = '';
    this.lastDistanceText = '';
    this.lastRoadText = '';
    this.setSeed(seed);
    this.bindChat();
    this.bindInventory();
    this.bindHotbar();
    this.bindTeleport();
  }

  /**
   * The chat panel. Wires the open/close toggle and the send form, and exposes
   * `addChatMessage` for the multiplayer layer to feed. Touch friendly: the
   * input is a normal field, the toggle is a generous tap target.
   */
  bindChat() {
    this.chatBox = this.$('chatBox');
    this.chatBody = this.$('chatBody');
    this.chatMessages = this.$('chatMessages');
    this.chatInput = this.$('chatInput');
    const toggle = this.$('chatToggle');
    const form = this.$('chatForm');
    if (!this.chatBox) return;
    this.onChatSend = null;
    this.toggleChat = () => {
      const closed = this.chatBox.classList.toggle('is-closed');
      toggle?.setAttribute('aria-expanded', closed ? 'false' : 'true');
      this.onChatToggle?.(closed);
      if (!closed) this.chatInput?.focus({ preventScroll: true });
    };
    if (toggle) toggle.addEventListener('click', () => this.toggleChat());
    if (form) {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const text = this.chatInput?.value.trim();
        if (!text) return;
        this.onChatSend?.(text);
        if (this.chatInput) this.chatInput.value = '';
      });
    }
    // Start collapsed so the map and menu are what the walker sees.
    this.chatBox.classList.add('is-closed');
    toggle?.setAttribute('aria-expanded', 'false');
  }

  /**
   * The pause screen's skin panel: a small preview, an upload button that
   * opens a file picker for a 64x64 PNG, and a button that drops back to the
   * generated default.
   */
  bindSkinControls() {
    const upload = this.$('uploadSkinButton');
    const clear = this.$('clearSkinButton');
    const input = this.$('skinFileInput');
    this.skinPreview = this.$('pauseSkinPreview');
    this.skinHint = this.$('skinHint');
    upload?.addEventListener('click', () => input?.click());
    input?.addEventListener('change', () => {
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      if (!/^image\/png$/i.test(file.type)) {
        this.setSkinHint('只能上传 PNG 皮肤', true);
        return;
      }
      if (file.size > 64 * 1024) {
        this.setSkinHint('文件太大，64×64 的皮肤一般不到 8 KB', true);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => this.onSkinFile?.(String(reader.result ?? ''));
      reader.onerror = () => this.setSkinHint('这个文件读不出来', true);
      reader.readAsDataURL(file);
    });
    clear?.addEventListener('click', () => this.onSkinClear?.());
  }

  /** A one-line answer under the skin buttons. */
  setSkinHint(text, bad = false) {
    if (!this.skinHint) return;
    this.skinHint.textContent = text;
    this.skinHint.classList.toggle('is-bad', bad);
  }

  /**
   * Draws the paper-doll front view of a skin into the pause panel: the front
   * face of the head, torso, arms and legs, scaled with hard pixels.
   */
  renderSkinPreview(skinCanvas) {
    const out = this.skinPreview;
    if (!out) return;
    const ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, out.width, out.height);
    if (!skinCanvas) return;
    // Source rects are the FRONT faces of the classic 64x64 layout:
    // (u+d, v+d, w, h) for a box at (u,v) of size w x h x d.
    const pieces = [
      [8, 8, 8, 8, 4, 0],     // head
      [20, 20, 8, 12, 4, 8],  // torso
      [44, 20, 4, 12, 0, 8],  // right arm
      [36, 52, 4, 12, 12, 8], // left arm
      [4, 20, 4, 12, 4, 20],  // right leg
      [20, 52, 4, 12, 8, 20], // left leg
    ];
    const S = out.width / 16; // the figure is 16 skin pixels wide
    for (const [sx, sy, sw, sh, dx, dy] of pieces) {
      ctx.drawImage(skinCanvas, sx, sy, sw, sh, dx * S, dy * S, sw * S, sh * S);
    }
  }

  /**
   * `/skin` — a small card with the walker's face on it: the paper-doll preview,
   * the account name and whether this is a custom skin or the default.
   */
  showSkinCard(skinCanvas, { name = '', custom = false, onUpload = null } = {}) {
    let card = this.$('skinCard');
    if (!card) {
      card = document.createElement('div');
      card.id = 'skinCard';
      card.className = 'skin-card';
      card.innerHTML = `
        <div class="skin-card-head"><span>MY SKIN</span><button id="skinCardClose" type="button">×</button></div>
        <canvas id="skinCardCanvas" width="128" height="256"></canvas>
        <strong id="skinCardName"></strong>
        <span id="skinCardKind" class="skin-card-kind"></span>
        <button id="skinCardUpload" class="skin-card-button" type="button">换一张脸</button>
      `;
      document.getElementById('app')?.appendChild(card);
      card.querySelector('#skinCardClose').addEventListener('click', () => card.remove());
    }
    const canvas = card.querySelector('#skinCardCanvas');
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (skinCanvas) {
      // Same paper doll as the pause panel, at twice the size.
      const pieces = [
        [8, 8, 8, 8, 4, 0],
        [20, 20, 8, 12, 4, 8],
        [44, 20, 4, 12, 0, 8],
        [36, 52, 4, 12, 12, 8],
        [4, 20, 4, 12, 4, 20],
        [20, 52, 4, 12, 8, 20],
      ];
      const S = canvas.width / 16;
      for (const [sx, sy, sw, sh, dx, dy] of pieces) {
        ctx.drawImage(skinCanvas, sx, sy, sw, sh, dx * S, dy * S, sw * S, sh * S);
      }
    }
    card.querySelector('#skinCardName').textContent = name;
    card.querySelector('#skinCardKind').textContent = custom ? '自定义皮肤' : '默认皮肤';
    const upload = card.querySelector('#skinCardUpload');
    upload.onclick = onUpload ? () => { card.remove(); onUpload(); } : null;
    upload.style.display = onUpload ? '' : 'none';
    return card;
  }

  /** Hides the chat when there is no session to carry it. */
  setChatEnabled(enabled) {
    if (!this.chatBox) return;
    this.chatBox.style.display = enabled ? '' : 'none';
  }

  /** The carried-items panel. Wires the close button and exposes toggleInventory. */
  bindInventory() {
    this.inventoryBox = this.$('inventoryBox');
    this.inventoryList = this.$('inventoryList');
    this.inventoryWeight = this.$('inventoryWeight');
    this.bagHotbar = this.$('inventoryHotbar');
    this.inventoryPlayer = null;
    this.inventoryWasOpen = false;
    this.onInventoryToggle = null;
    this.onDropItem = null;
    this.onHotbarReorder = null;
    const close = this.$('inventoryClose');
    if (!this.inventoryBox) return;
    close?.addEventListener('click', () => this.toggleInventory(false));
    // Start closed.
    this.inventoryBox.classList.remove('is-open');
  }

  /**
   * The quick bar: three slots under the vitals. The selected slot is what the
   * attack button uses. Slot assignment is simple and predictable: the bag's
   * first three items, in bag order; tapping a slot selects it. An empty slot
   * leaves the walker bare-fisted.
   */
  bindHotbar() {
    this.hotbar = this.$('hotbar');
    this.hotbarPlayer = null;
    this.hotbarSlot = 0;
    this.onHotbarSelect = null;
    if (!this.hotbar) return;
    for (const button of this.hotbar.querySelectorAll('.hotbar-slot')) {
      button.addEventListener('click', () => {
        const slot = Number(button.dataset.slot ?? 0);
        this.selectHotbarSlot(slot);
      });
    }
  }

  selectHotbarSlot(slot) {
    this.hotbarSlot = Math.max(0, Math.min(2, Number(slot) || 0));
    this.renderHotbar();
    this.onHotbarSelect?.(this.hotbarSlot);
  }

  /** Keeps the hotbar in sync with the bag; called whenever the bag changes. */
  syncHotbar(player) {
    this.hotbarPlayer = player ?? this.hotbarPlayer;
    // The bag's mirror reads the same player through inventoryPlayer; keep it
    // fresh for the first sync (the bag panel may never have been opened).
    this.inventoryPlayer = this.inventoryPlayer ?? this.hotbarPlayer;
    this.renderHotbar();
    this.renderBagHotbar();
  }

  renderHotbar() {
    if (!this.hotbar) return;
    const items = this.hotbarPlayer?.inventory?.items ?? [];
    const buttons = this.hotbar.querySelectorAll('.hotbar-slot');
    buttons.forEach((button, index) => {
      const item = items[index];
      button.classList.toggle('is-selected', index === (this.hotbarSlot ?? 0));
      button.innerHTML = item
        ? `<span class="slot-name">${item.name ?? item.key}</span>${item.count > 1 ? `<span class="slot-count">×${item.count}</span>` : ''}`
        : '<span class="slot-count">空手</span>';
    });
  }

  /** Opens (true) or closes (false) the inventory panel. */
  toggleInventory(open) {
    if (!this.inventoryBox) return;
    const willOpen = open === undefined ? !this.inventoryBox.classList.contains('is-open') : open;
    this.inventoryBox.classList.toggle('is-open', willOpen);
    this.inventoryBox.setAttribute('aria-hidden', willOpen ? 'false' : 'true');
    if (willOpen && this.inventoryPlayer) this.renderInventory();
    if (willOpen !== this.inventoryWasOpen) {
      this.inventoryWasOpen = willOpen;
      // The game wants to know: a mouse walker has to lose the pointer lock to
      // reach the 丢弃 buttons, and win it back when the bag closes.
      this.onInventoryToggle?.(willOpen);
    }
    return willOpen;
  }

  /** Renders the items and the weight read-out from the player's inventory. */
  renderInventory() {
    if (!this.inventoryList) return;
    const player = this.inventoryPlayer;
    if (!player) return;
    const items = player.inventory?.items ?? [];
    const carried = player.carryMass ? player.carryMass() : 0;
    const cap = player.inventory?.capacityKg ?? 20;
    if (this.inventoryWeight) this.inventoryWeight.textContent = `${carried.toFixed(1)} / ${cap.toFixed(1)} kg`;
    if (!items.length) {
      this.inventoryList.innerHTML = '<div class="inv-empty">还没有物品。</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    items.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = 'inv-item';
      row.dataset.index = String(index);
      const name = document.createElement('span');
      name.className = 'inv-name';
      name.textContent = item.name || item.key;
      const qty = document.createElement('span');
      qty.className = 'inv-qty';
      qty.textContent = item.count > 1 ? `×${item.count}` : '';
      const mass = document.createElement('span');
      mass.className = 'inv-mass';
      mass.textContent = `${(item.massKg * item.count).toFixed(1)} kg`;
      const drop = document.createElement('button');
      drop.type = 'button';
      drop.className = 'inv-drop';
      drop.textContent = '丢弃';
      drop.dataset.index = String(index);
      // Both click and pointerup: some mobile browsers deliver the tap as a
      // pointer event but swallow the synthesized click inside a
      // backdrop-filtered, transformed panel. One drop per rendered row.
      let dropped = false;
      const handOut = (event) => {
        event.preventDefault();
        if (dropped) return;
        dropped = true;
        this.onDropItem?.(index);
      };
      drop.addEventListener('click', handOut);
      drop.addEventListener('pointerup', handOut);
      row.appendChild(name);
      row.appendChild(qty);
      row.appendChild(mass);
      row.appendChild(drop);
      // A syringe gets its own 注射 button beside 丢弃.
      if (item?.key === 'epipen') {
        const inject = document.createElement('button');
        inject.type = 'button';
        inject.className = 'inv-drop inv-inject';
        inject.textContent = '注射';
        inject.dataset.index = String(index);
        let injected = false;
        const handIn = (event) => {
          event.preventDefault();
          if (injected) return;
          injected = true;
          this.onInjectItem?.(index);
        };
        inject.addEventListener('click', handIn);
        inject.addEventListener('pointerup', handIn);
        row.appendChild(inject);
      }
      frag.appendChild(row);
    });
    this.inventoryList.replaceChildren(frag);
    this.wireInventoryDrag();
    this.renderBagHotbar();
  }

  /**
   * Drag & drop between the bag rows and the three bag-hotbar slots. The bag
   * holds every item; the hotbar slots 0..2 mirror the bag's first three
   * entries, so "putting an item into the hotbar" means reordering the bag so
   * the item sits at that index. A swap: drag row 5 onto slot 1 and the item
   * that was at index 1 moves to index 5.
   */
  wireInventoryDrag() {
    if (!this.inventoryList) return;
    const items = this.inventoryPlayer?.inventory?.items ?? [];
    const rows = [...this.inventoryList.querySelectorAll('.inv-item')];
    rows.forEach((row) => {
      const index = Number(row.dataset.index);
      if (!Number.isInteger(index) || !items[index]) return;
      row.draggable = true;
      row.addEventListener('dragstart', (event) => {
        event.dataTransfer.setData('text/plain', String(index));
        event.dataTransfer.effectAllowed = 'move';
        row.classList.add('is-dragging');
      });
      row.addEventListener('dragend', () => row.classList.remove('is-dragging'));
      // A row is also a drop target: swapping with whatever occupies it.
      row.addEventListener('dragover', (event) => {
        event.preventDefault();
        row.classList.add('is-over');
      });
      row.addEventListener('dragleave', () => row.classList.remove('is-over'));
      row.addEventListener('drop', (event) => {
        event.preventDefault();
        row.classList.remove('is-over');
        const from = Number(event.dataTransfer.getData('text/plain'));
        if (Number.isInteger(from) && from !== index) this.onHotbarReorder?.(from, index);
      });
    });
    // The three slots: drop here to pull an item into the quick bar.
    for (const slot of (this.bagHotbar?.querySelectorAll('.inventory-hotbar-slot') ?? [])) {
      slot.addEventListener('dragover', (event) => {
        event.preventDefault();
        slot.classList.add('is-over');
      });
      slot.addEventListener('dragleave', () => slot.classList.remove('is-over'));
      slot.addEventListener('drop', (event) => {
        event.preventDefault();
        slot.classList.remove('is-over');
        const from = Number(event.dataTransfer.getData('text/plain'));
        const to = Number(slot.dataset.slot);
        if (Number.isInteger(from) && from !== to) this.onHotbarReorder?.(from, to);
      });
      // Tap a slot to select it, same as the HUD hotbar.
      slot.addEventListener('click', () => this.selectHotbarSlot(Number(slot.dataset.slot)));
    }
  }

  /** The bag's mirror of the HUD hotbar: same items, same selection. */
  renderBagHotbar() {
    if (!this.bagHotbar) return;
    const items = this.inventoryPlayer?.inventory?.items ?? [];
    this.bagHotbar.querySelectorAll('.inventory-hotbar-slot').forEach((slot, index) => {
      const item = items[index];
      slot.classList.toggle('is-selected', index === (this.hotbarSlot ?? 0));
      slot.innerHTML = item
        ? `<span class="slot-name">${item.name ?? item.key}</span>${item.count > 1 ? `<span class="slot-count">×${item.count}</span>` : ''}`
        : '<span class="slot-empty">空</span>';
    });
  }

  /** Adds one incoming line from somebody else in the county. */
  addChatMessage(name, text) {    if (!this.chatMessages) return;
    if (!name || !text) return;
    const empty = this.chatMessages.querySelector('.chat-empty');
    if (empty) empty.remove();
    const line = document.createElement('div');    line.className = 'chat-line';
    const who = document.createElement('span');
    who.className = 'chat-who';
    who.textContent = name;
    const body = document.createElement('span');
    body.className = 'chat-text';
    body.textContent = text;
    line.appendChild(who);
    line.appendChild(body);
    this.chatMessages.appendChild(line);
    // Keep a small window of the newest lines.
    while (this.chatMessages.children.length > 40) this.chatMessages.firstElementChild.remove();
    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
  }

  /** Wires the teleport allow/deny prompt and exposes askTeleport. */
  bindTeleport() {
    this.teleportBox = this.$('teleportPrompt');
    this.teleportWho = this.$('tpWho');
    this.teleportAllow = this.$('tpAllow');
    this.teleportDeny = this.$('tpDeny');
    if (!this.teleportBox) return;
    this.teleportRespond = null;
    this.teleportAllow?.addEventListener('click', () => this.respondTeleport(true));
    this.teleportDeny?.addEventListener('click', () => this.respondTeleport(false));
  }

  /** Asks the walker whether to let someone teleport to them. */
  askTeleport(name, onAnswer) {
    if (!this.teleportBox) { onAnswer?.(false); return; }
    if (this.teleportWho) this.teleportWho.textContent = name;
    this.teleportRespond = onAnswer;
    this.teleportBox.classList.add('is-open');
    this.teleportBox.setAttribute('aria-hidden', 'false');
  }

  /** Resolves the pending teleport request. */
  respondTeleport(allow) {
    if (!this.teleportBox) return;
    this.teleportBox.classList.remove('is-open');
    this.teleportBox.setAttribute('aria-hidden', 'true');
    const answer = this.teleportRespond;
    this.teleportRespond = null;
    answer?.(allow);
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

  bindStartControls({ onStart, onReseed, onSwitchAccount, onSignOut, onWheatMode, onDropItem, onInjectItem, onHotbarReorder, onSkinFile, onSkinClear, onViewMode, onScreenshot }) {
    this.onStart = onStart;
    this.onSkinFile = onSkinFile ?? null;
    this.onSkinClear = onSkinClear ?? null;
    this.bindSkinControls();
    this.onViewMode = onViewMode ?? null;
    this.onScreenshot = onScreenshot ?? null;
    this.$('screenshotButton')?.addEventListener('click', () => this.onScreenshot?.());
    const views = [...document.querySelectorAll('.view-mode')];
    for (const button of views) {
      button.addEventListener('click', () => {
        const mode = button.dataset.viewMode || null;
        this.setViewMode(mode, true);
      });
    }
    if (this.onViewMode === null && views.length) this.onViewMode = null;
    this.onReseed = onReseed;
    this.onSwitchAccount = onSwitchAccount;
    this.onSignOut = onSignOut;
    this.onWheatMode = onWheatMode;
    // 丢弃 button: wired here so the bag's rows can hand the item back out.
    this.onDropItem = onDropItem ?? null;
    this.onHotbarReorder = onHotbarReorder ?? null;
    this.onInjectItem = onInjectItem ?? null;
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

    // Wheat-density mode: 体验 / 平衡 / 性能. Clicking a mode applies it (which
    // rebuilds the field) and persists the choice.
    const modeButtons = [...document.querySelectorAll('.quality-mode')];
    for (const button of modeButtons) {
      button.addEventListener('click', () => {
        const mode = button.dataset.wheatMode;
        this.setWheatMode(mode, true);
      });
    }
  }

  /**
   * Renders the wheat-mode selector and, when `apply` is set, tells main.js to
   * switch the field density. The label line explains what each mode does.
   */
  /** Marks the pause panel's view radio and (optionally) applies the choice. */
  setViewMode(mode, apply = false) {
    const value = mode ?? '';
    const hint = this.$('viewHint');
    if (hint) {
      hint.textContent = value === 'back'
        ? '从身后看自己 · 游戏里按 V 切换'
        : value === 'front'
          ? '看自己的脸 · 游戏里按 V 切换'
          : '第一人称 · 游戏里按 V 切换';
    }
    for (const button of [...document.querySelectorAll('.view-mode')]) {
      const active = (button.dataset.viewMode || '') === value;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    }
    if (apply) this.onViewMode?.(mode || null);
  }

  setWheatMode(mode, apply = false) {    if (!mode) return;
    const hint = {
      experience: '体验 · 最密的小麦，和当前一致',
      balanced: '平衡 · 按设备自动寻找平衡点',
      performance: '性能 · 按设备型号自动取舍',
    };
    const hintNode = this.$('qualityHint');
    if (hintNode) hintNode.textContent = hint[mode] ?? '';
    const buttons = [...document.querySelectorAll('.quality-mode')];
    for (const button of buttons) {
      const active = button.dataset.wheatMode === mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    }
    if (apply) this.onWheatMode?.(mode);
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

  flash(text, bad = false) {
    const toast = this.$('miniToast');
    if (!toast) return;
    toast.classList.toggle('is-bad', bad);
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
  /** The life bar: 0..100 points → the width of the red fill, plus the number. */
  setHealth(hp) {
    const value = Number.isFinite(hp) ? Math.max(0, Math.min(100, hp)) : 100;
    const fill = document.querySelector('.vital-fill.is-health');
    if (fill) fill.style.setProperty('--fill', String(value / 100));
    const node = document.getElementById('healthValue');
    if (node) node.textContent = String(value);
  }

  /** The resist bar (抗性): 0..100 → the width of the blue fill. */
  setResist(resist) {
    const fill = document.querySelector('.vital-fill.is-resist');
    if (!fill) return;
    const value = Number.isFinite(resist) ? Math.max(0, Math.min(100, resist)) : 100;
    fill.style.setProperty('--fill', String(value / 100));
  }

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
        const x = toX(vehicle.x);
        const y = toY(vehicle.z);
        ctx.fillStyle = vehicle.fuel > 0 ? '#b9c4a6' : '#7d8478';
        ctx.fillRect(x - 1.6, y - 2.6, 3.2, 5.2);
      }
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

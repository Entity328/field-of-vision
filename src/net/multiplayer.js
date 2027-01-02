// The shared county. The client sends where it is; the server knows nothing
// about the terrain and only relays. Eight snapshots a second, one room per
// seed, and an exponential backoff that never gives up on its own.
const SEND_HZ = 8;

export class Multiplayer {
  constructor({ seed, onRoster, onStatus, onLatency, onChat, onTeleportRequest, onTeleportAccept, onTeleportDeny, onDrop, onPickup, onHurt, onHit, onDown, onInjected, onRegen, onSkin, onSkins, onSwing, onGiveResult }) {
    this.seed = String(seed);
    this.onRoster = onRoster;
    this.onStatus = onStatus;
    this.onLatency = onLatency;
    this.onChat = onChat;
    this.onTeleportRequest = onTeleportRequest;
    this.onTeleportAccept = onTeleportAccept;
    this.onTeleportDeny = onTeleportDeny;
    this.onGiveResult = onGiveResult;
    this.onDrop = onDrop;
    this.onPickup = onPickup;
    this.onHurt = onHurt;
    this.onHit = onHit;
    this.onDown = onDown;
    this.onInjected = onInjected;
    this.onRegen = onRegen;
    this.onSkin = onSkin;
    this.onSkins = onSkins;
    this.onSwing = onSwing;
    this.onDropsList = null;
    this.latency = null;
    this.pingTimer = null;
    this.socket = null;
    this.ready = false;
    this.retry = 0;
    this.timer = null;
    this.queued = null;
    this.closed = false;
    this.selfId = undefined;
    this.selfAccount = undefined;
    this.selfIp = undefined;
  }

  connect() {
    if (this.closed || this.socket) return;
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${protocol}//${location.host}/ws`);
    this.socket = socket;
    socket.addEventListener('open', () => {
      this.retry = 0;
      this.ready = true;
      socket.send(JSON.stringify({ t: 'join', seed: this.seed }));
      this.onStatus?.('online');
      // A ping every three seconds; the round trip is the number the menu shows.
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.ping(), 3000);
      this.ping();
      if (this.queued) this.sendPosition(...this.queued);
      this.timer = setInterval(() => this.flush(), 1000 / SEND_HZ);
    });
    socket.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.t === 'welcome' || message.t === 'state') {
        // Only the welcome carries our own identity; snapshots are anonymous,
        // so it has to be remembered or the walker would see themselves.
        if (message.id !== undefined) this.selfId = message.id;
        if (message.account !== undefined) this.selfAccount = message.account;
        if (message.ip !== undefined) this.selfIp = message.ip;
        // The welcome also carries everything lying on the county's ground.
        if (message.t === 'welcome' && Array.isArray(message.drops)) {
          this.onDropsList?.(message.drops);
        }
        // ...and everyone's face, once: skins are too big for the snapshots.
        if (message.t === 'welcome' && message.skins) this.onSkins?.(message.skins);
        this.onRoster?.(message.players ?? [], {
          selfId: this.selfId,
          selfAccount: this.selfAccount,
          selfIp: this.selfIp,
        });
      } else if (message.t === 'leave') {
        this.onRoster?.(null, { leaveId: message.id });
      } else if (message.t === 'pong') {
        const rtt = Math.max(0, Date.now() - Number(message.at || 0));
        // A little smoothing: one slow frame should not read as a bad line.
        this.latency = this.latency === null ? rtt : this.latency * 0.7 + rtt * 0.3;
        this.onLatency?.(Math.round(this.latency));
      } else if (message.t === 'chat') {
        // Somebody else in the county said something.
        this.onChat?.(message);
      } else if (message.t === 'tpr') {
        // Somebody wants to teleport to you.
        this.onTeleportRequest?.(message);
      } else if (message.t === 'tpa') {
        // They said yes.
        this.onTeleportAccept?.(message);
      } else if (message.t === 'tpd') {
        // They said no.
        this.onTeleportDeny?.(message);
      } else if (message.t === 'giveResult') {
        // The county answered a /get: item granted or refused.
        this.onGiveResult?.(message);
      } else if (message.t === 'drop') {
        // Somebody in the county threw an item on the ground.
        this.onDrop?.(message);
      } else if (message.t === 'pick') {
        // Somebody picked a drop up: take the model out of the county.
        this.onPickup?.(message);
      } else if (message.t === 'hurt') {
        // You were punched: the server has already taken the point away.
        this.onHurt?.(message);
      } else if (message.t === 'hit') {
        // Your swing connected: the server confirms who and how hard.
        this.onHit?.(message);
      } else if (message.t === 'down') {
        // Somebody in the county is down.
        this.onDown?.(message);
      } else if (message.t === 'injected') {
        // Your syringe took effect: the county confirms the numbers.
        this.onInjected?.(message);
      } else if (message.t === 'regen') {
        // A slow trickle: the body heals itself.
        this.onRegen?.(message);
      } else if (message.t === 'swing') {
        // Somebody took a swing: their arm plays the punch, hit or miss.
        this.onSwing?.(message.id);
      } else if (message.t === 'skin') {
        // Somebody in the county changed their skin (or dropped it).
        this.onSkin?.(message.account, message.skin);
      } else if (message.t === 'kicked') {
        // Another window signed in as the same person: this one steps aside
        // instead of reconnecting and fighting for the same body.
        this.closed = true;
        this.ready = false;
        clearInterval(this.timer);
        this.timer = null;
        this.onKicked?.();
        this.socket?.close();
      }
    });
    socket.addEventListener('close', () => {
      this.ready = false;
      clearInterval(this.timer);
      this.timer = null;
      clearInterval(this.pingTimer);
      this.pingTimer = null;
      this.latency = null;
      this.onLatency?.(null);
      this.socket = null;
      this.onStatus?.('offline');
      if (this.closed) return;
      // 1s, 2s, 4s… capped at 15s: a walk should survive a phone going to sleep.
      const wait = Math.min(15000, 1000 * 2 ** this.retry);
      this.retry += 1;
      setTimeout(() => this.connect(), wait);
    });
    socket.addEventListener('error', () => socket.close());
  }

  ping() {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ t: 'ping', at: Date.now() }));
  }

  /** Sends a chat message to everyone else in the county. */
  sendChat(text) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!clean) return;
    this.socket.send(JSON.stringify({ t: 'chat', text: clean }));
  }

  /** Asks another walker (by name) to summon you to their spot. */
  sendTeleportRequest(to) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ t: 'tpr', to }));
  }

  /**
   * /get: asks the county for an item by name or a coordinate hop. The server
   * answers only the Admin account; everyone else gets a polite refusal.
   */
  sendGive(what) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    const clean = String(what ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!clean) return;
    this.socket.send(JSON.stringify({ t: 'give', what: clean }));
  }

  /** Accepts a teleport request and sends the summoner your position. */
  sendTeleportAccept(to, x, y, z, yaw) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ t: 'tpa', to, x, y, z, yaw }));
  }

  /** Refuses a teleport request. */
  sendTeleportDeny(to) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ t: 'tpd', to }));
  }

  /** Tells the county an item landed on the ground here. */
  sendDrop(drop) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    if (!drop?.id || !drop?.item) return;
    const item = { ...drop.item, count: 1 };
    this.socket.send(JSON.stringify({
      t: 'drop',
      id: drop.id,
      item,
      x: Math.round(drop.x * 100) / 100,
      y: Math.round(drop.y * 100) / 100,
      z: Math.round(drop.z * 100) / 100,
      bornAt: drop.bornAt,
    }));
  }

  /** Tells the county a drop on the ground was picked up. */
  sendPickup(dropId) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    if (!dropId) return;
    this.socket.send(JSON.stringify({ t: 'pick', id: dropId }));
  }

  /** Swings at whoever is in front of the walker; the server picks the target. */
  sendAttack(target = null) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    // `target` is the walker the crosshair is actually on, or null for a swing
    // at the air. The server still checks range and facing; the name only stops
    // a swing that grazes the ground next to somebody from counting as a hit.
    this.socket.send(JSON.stringify({ t: 'attack', target }));
  }

  /** The syringe went in: the county applies +30 hp / −20 resist. */
  sendInject() {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ t: 'inject' }));
  }

  sendPosition(x, y, z, yaw, car, seat, inventory) {
    this.queued = [x, y, z, yaw, car, seat, inventory];
    this.flush();
  }

  flush() {
    if (!this.ready || !this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    const [x, y, z, yaw, car, seat, inventory] = this.queued ?? [0, 0, 0, 0, 0, -1, undefined];
    const message = {
      t: 'pos',
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      z: Math.round(z * 100) / 100,
      yaw: Math.round(yaw * 1000) / 1000,
      car: car ? car : 0,
      seat: Number.isInteger(seat) ? seat : (car ? 0 : -1),
    };
    // The carried items only travel when they changed; the server keeps the
    // last one so a disconnect saves both the spot and the bag in one row.
    if (inventory) message.inventory = inventory;
    this.socket.send(JSON.stringify(message));
  }

  /** After a respawn the county must hear that this walker is whole again. */
  sendRespawned() {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ t: 'respawned' }));
  }

  disconnect() {
    this.closed = true;
    clearInterval(this.timer);
    clearInterval(this.pingTimer);
    this.timer = null;
    this.pingTimer = null;
    this.socket?.close();
    this.socket = null;
    this.ready = false;
  }
}

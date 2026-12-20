// The shared county. The client sends where it is; the server knows nothing
// about the terrain and only relays. Eight snapshots a second, one room per
// seed, and an exponential backoff that never gives up on its own.
const SEND_HZ = 8;

export class Multiplayer {
  constructor({
    seed,
    onRoster,
    onStatus,
    onLatency,
    onTeleportRequest,
    onTeleportAnswer,
    onTeleportCancel,
    onChat,
    onChatSlow,
    onStab,
  }) {
    this.seed = String(seed);
    this.onRoster = onRoster;
    this.onStatus = onStatus;
    this.onLatency = onLatency;
    this.onChat = onChat;
    this.onChatSlow = onChatSlow;
    this.onStab = onStab;
    this.onTeleportRequest = onTeleportRequest;
    this.onTeleportAnswer = onTeleportAnswer;
    this.onTeleportCancel = onTeleportCancel;
    this.latency = null;
    this.pingTimer = null;
    this.socket = null;
    this.ready = false;
    this.retry = 0;
    this.timer = null;
    this.queued = null;
    // The last car record the server was told about, and when: see flush().
    this.sentCarState = '';
    this.carStateAt = 0;
    this.sentInventory = null;
    this.inventoryAt = 0;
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
      // A new socket is a new peer on the server, so the car record it was told
      // about last time is not there any more: forget what we "already sent"
      // and publish it again with this connection's first frame.
      this.sentCarState = '';
      this.carStateAt = 0;
      this.sentInventory = null;
      this.inventoryAt = 0;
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
        this.onRoster?.(message.players ?? [], {
          selfId: this.selfId,
          selfAccount: this.selfAccount,
          selfIp: this.selfIp,
        });
      } else if (message.t === 'chat') {
        this.onChat?.({ from: message.from, name: message.name, text: message.text });
      } else if (message.t === 'chat-slow') {
        this.onChatSlow?.();
      } else if (message.t === 'tp-request') {
        this.onTeleportRequest?.({ from: message.from, name: message.name });
      } else if (message.t === 'tp-answer') {
        this.onTeleportAnswer?.({
          from: message.from,
          name: message.name,
          accept: message.accept === true,
          reason: message.reason ?? null,
          x: message.x,
          y: message.y,
          z: message.z,
          yaw: message.yaw,
        });
      } else if (message.t === 'tp-cancel') {
        this.onTeleportCancel?.({ from: message.from, reason: message.reason ?? null });
      } else if (message.t === 'stab') {
        this.onStab?.({ from: message.from, to: message.to, part: message.part, damage: message.damage, dead: message.dead });
      } else if (message.t === 'leave') {
        this.onRoster?.(null, { leaveId: message.id });
      } else if (message.t === 'pong') {
        const rtt = Math.max(0, Date.now() - Number(message.at || 0));
        // A little smoothing: one slow frame should not read as a bad line.
        this.latency = this.latency === null ? rtt : this.latency * 0.7 + rtt * 0.3;
        this.onLatency?.(Math.round(this.latency));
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

  /** Says something in the room. False when there is no room yet. */
  sendChat(text) {
    if (!this.ready || !this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ t: 'chat', text: String(text ?? '') }));
    return true;
  }

  /** "May I come to you?" The other walker decides. */
  askTeleport(id) {
    if (!this.ready || !this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ t: 'tp-ask', to: id }));
    return true;
  }

  /** Answering somebody who asked to come to us. */
  answerTeleport(id, accept) {
    if (!this.ready || !this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ t: 'tp-reply', to: id, accept: Boolean(accept) }));
    return true;
  }

  /** "I just stabbed connection `id` on the `part`." The server decides damage. */
  sendStab(id, part) {
    if (!this.ready || !this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ t: 'stab', to: id, part }));
    return true;
  }

  /**
   * Where the walker is, plus — when it is worth saying — which car they are
   * using and where it stands. The car record is only resent when it changes,
   * and never more than once a second: while driving, its position *is* the
   * walker's, so most of it would be the same numbers twice.
   */
  sendPosition(x, y, z, yaw, car, carState = null, inventory = null) {
    this.queued = [x, y, z, yaw, car, carState, inventory];
    this.flush();
  }

  flush() {
    if (!this.ready || !this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    const [x, y, z, yaw, car, carState, inventory] = this.queued ?? [0, 0, 0, 0, false, null, null];
    const payload = {
      t: 'pos',
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      z: Math.round(z * 100) / 100,
      yaw: Math.round(yaw * 1000) / 1000,
      car: car ? 1 : 0,
    };
    if (carState) {
      const json = JSON.stringify(carState);
      const now = Date.now();
      if (json !== this.sentCarState && now - this.carStateAt >= 1000) {
        this.sentCarState = json;
        this.carStateAt = now;
        payload.carState = carState;
      }
    }
    // The bag travels the same way, and just as rarely: it only changes when a
    // drum is picked up, filled, poured or dropped.
    if (inventory) {
      const json = JSON.stringify(inventory);
      const now = Date.now();
      if (json !== this.sentInventory && now - this.inventoryAt >= 1000) {
        this.sentInventory = json;
        this.inventoryAt = now;
        payload.inventory = inventory;
      }
    }
    this.socket.send(JSON.stringify(payload));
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

// 麦田公路 — a static game plus the two things a static page cannot do by
// itself: accounts and a shared world. One process, no dependencies beyond the
// Node runtime (SQLite and the WebSocket handshake are both built in).
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createReadStream, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword, verifyPassword, newSessionToken, digestToken, validateName, validatePassword } from './auth.mjs';
import { Store } from './store.mjs';
import { acceptUpgrade, isUpgrade } from './ws.mjs';
import { tlsOptions, describeTls } from './tls.mjs';
import { parseProxyHeader } from './proxyproto.mjs';
import { createServer as createFrontServer } from 'node:net';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const port = Number(process.env.PORT ?? 4173);
const host = process.env.HOST ?? '0.0.0.0';
const store = new Store(process.env.WF_DB ?? path.join(root, 'server', 'data', 'wheatfield.db'));

const COOKIE = 'wf_session';
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
};

// ---------------------------------------------------------------- utilities
function json(response, status, body) {
  const payload = Buffer.from(JSON.stringify(body));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.length,
    'cache-control': 'no-store',
  });
  response.end(payload);
}

function readBody(request, limit = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('bad json'));
      }
    });
    request.on('error', reject);
  });
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    out[part.slice(0, at).trim()] = decodeURIComponent(part.slice(at + 1).trim());
  }
  return out;
}

function sessionCookie(token, maxAge, secure) {
  // `Secure` keeps the cookie off any plain-HTTP request once the door is on
  // TLS. It is only added when the connection really is encrypted: a Secure
  // cookie over http:// would be dropped by the browser and nobody could log in.
  return `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

/** True when this request arrived over TLS, so the cookie may carry `Secure`. */
function isSecure(request) {
  return Boolean(request.socket && request.socket.encrypted);
}

/**
 * One address, no port, no IPv4-mapped IPv6 prefix.
 *
 * `[::1]:443`, `1.2.3.4:5678` and `::ffff:1.2.3.4` all have to collapse to the
 * bare address, because the value is compared against other addresses (the
 * "same network is invisible to each other" rule) and is shown in the HUD.
 */
function normalizeIp(value) {
  let ip = String(value ?? '').trim();
  if (!ip) return '';
  if (ip.startsWith('[')) {
    const close = ip.indexOf(']');
    if (close > 0) ip = ip.slice(1, close);
  } else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(ip)) {
    ip = ip.slice(0, ip.lastIndexOf(':'));
  }
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip;
}

// A proxy on the machine itself: the loopback interface, always. Anything else
// has to be named with WF_TRUSTED_PROXIES (comma separated).
const TRUSTED_PROXIES = new Set(['127.0.0.1', '::1', '0:0:0:0:0:0:0:1']);
for (const entry of String(process.env.WF_TRUSTED_PROXIES ?? '').split(',')) {
  const ip = normalizeIp(entry);
  if (ip) TRUSTED_PROXIES.add(ip);
}

/**
 * The peer's address as it *really* is, which behind a tunnel is not the
 * address of the socket.
 *
 * A tunnel (frp, ngrok, cloudflared, nginx) terminates the connection on the
 * machine and opens a second one to us, so `remoteAddress` is always 127.0.0.1
 * and every visitor looked like the same person: the side menu showed
 * 127.0.0.1, and — worse — the "people on the same IP cannot see each other"
 * rule hid *everybody* from everybody, because they all shared that address.
 *
 * X-Forwarded-For is only believed when the connection actually came from a
 * proxy we trust. Otherwise a client could simply send the header and pick
 * someone else's address: that would defeat the same-IP invisibility *and*
 * hand out a fresh rate-limit bucket per made-up address.
 */
/**
 * A skin has to be a PNG data URL of exactly 64x64 (or the legacy 64x32), and
 * small enough to broadcast eight times a second to a county of walkers.
 */
function validateSkin(value) {
  if (typeof value !== 'string') return null;
  if (value.length > 64 * 1024) return null;
  if (!value.startsWith('data:image/png;base64,')) return null;
  const base64 = value.slice('data:image/png;base64,'.length);
  // Cheap structural check: a PNG starts with the 8-byte signature, and the
  // IHDR width/height sit at bytes 16..23 of the decoded stream.
  let head;
  try {
    head = Buffer.from(base64.slice(0, 64), 'base64');
  } catch {
    return null;
  }
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (head.length < 24 || !head.subarray(0, 8).equals(PNG_SIG)) return null;
  if (head.toString('latin1', 12, 16) !== 'IHDR') return null;
  const width = head.readUInt32BE(16);
  const height = head.readUInt32BE(20);
  if (width !== 64 || (height !== 64 && height !== 32)) return null;
  return value;
}

function addressOf(request) {
  // A PROXY preamble is written by the forwarder, before any byte the client
  // controls, so it is the most trustworthy address there is.
  const fromProxyProtocol = normalizeIp(request.socket?.proxySource);
  if (fromProxyProtocol) return fromProxyProtocol;

  const direct = normalizeIp(request.socket?.remoteAddress) || 'unknown';
  if (!TRUSTED_PROXIES.has(direct)) return direct;

  const forwarded = request.headers['x-forwarded-for'];
  if (forwarded) {
    // "client, proxy1, proxy2" — walk from the right, which is the end our own
    // proxy wrote, and take the first hop that is not another proxy.
    const chain = String(forwarded)
      .split(',')
      .map((part) => normalizeIp(part))
      .filter(Boolean);
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      if (!TRUSTED_PROXIES.has(chain[i])) return chain[i];
    }
    if (chain.length) return chain[0];
  }
  const real = normalizeIp(request.headers['x-real-ip'])
    || normalizeIp(request.headers['cf-connecting-ip'])
    || normalizeIp(request.headers['true-client-ip']);
  if (real) return real;

  // A loopback peer with no forwarding header at all, reached under a name that
  // is not this machine's: an opaque TCP tunnel. The real address never entered
  // our process, so reporting 127.0.0.1 would be a lie — and a costly one,
  // because "two people on the same address are invisible to each other" would
  // then hide every player from every other player. null means "unknown".
  if (isOpaqueTunnel(request)) return null;
  return direct;
}

/** Names that mean "this machine", so a loopback peer is a real local visitor. */
const LOCAL_HOSTS = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\]|0\.0\.0\.0)(:\d+)?$/i;

/**
 * True when the request arrived from a local forwarder under a public name.
 * That is the signature of frp/ngrok-style TCP tunnelling: the socket is
 * loopback, but the Host the browser asked for is not this machine.
 */
function isOpaqueTunnel(request) {
  const host = String(request.headers.host ?? '');
  if (!host || LOCAL_HOSTS.test(host)) return false;
  return !hasForwardingHeader(request);
}

function hasForwardingHeader(request) {
  return Boolean(
    request.headers['x-forwarded-for']
    || request.headers['x-real-ip']
    || request.headers['cf-connecting-ip']
    || request.headers['true-client-ip'],
  );
}

/**
 * Where this account last left this particular county, or null. The seed is part
 * of the question: coordinates only mean something in the world they were
 * walked in.
 */
function resumeFor(accountId, seed) {
  if (!seed) return null;
  const point = store.readPosition(accountId, String(seed).slice(0, 24));
  if (!point) return null;
  return {
    seed: String(seed).slice(0, 24),
    x: point.x,
    y: point.y,
    z: point.z,
    yaw: point.yaw,
    inventory: point.inventory,
    hp: point.hp,
    resist: point.resist,
  };
}

function currentAccount(request) {
  const token = parseCookies(request.headers.cookie)[COOKIE];
  if (!token) return null;
  return store.readSession(digestToken(token));
}

// A tiny sliding window per address, so one script cannot grind the login form.
const attempts = new Map();
function rateLimited(address) {
  // No address, no bucket: see the note where `address` is computed.
  if (!address) return false;
  const now = Date.now();
  const window = attempts.get(address) ?? [];
  const recent = window.filter((t) => now - t < 10 * 60000);
  recent.push(now);
  attempts.set(address, recent);
  return recent.length > 20;
}

// ------------------------------------------------------------------- routes
async function handleApi(request, response, url) {
  // null = an address we cannot know (opaque tunnel). Such a visitor must not
  // swallow the shared bucket, or one person's retries would lock out the
  // whole county; the per-name lockout still applies to them.
  const address = addressOf(request);
  const pathname = url.pathname;

  if (pathname === '/api/me' && request.method === 'GET') {
    const account = currentAccount(request);
    // "Nobody is signed in yet" is the normal state of the door, not an error:
    // answering 200 keeps the browser console clean on a first visit.
    if (!account) return json(response, 200, { signedIn: false });
    // The address is shown in the side menu: it is the same value the
    // multiplayer room uses to decide who can see whom.
    return json(response, 200, {
      signedIn: true,
      id: account.id,
      name: account.name,
      ip: addressOf(request),
      // The walker's own skin (a 64x64 PNG data URL), so a fresh device shows
      // the right face before the county's hello arrives.
      skin: store.readSkin(account.id),
      resume: resumeFor(account.id, url.searchParams.get('seed')),
    });
  }

  // Uploading a skin: one PNG data URL per account, 64x64 (or legacy 64x32).
  // The bytes are checked here rather than trusted: it has to be a PNG, it has
  // to be a legal skin size, and it has to be small enough to broadcast.
  if (pathname === '/api/skin') {
    const account = currentAccount(request);
    if (!account) return json(response, 401, { error: '还没登录' });
    if (request.method === 'POST') {
      const body = await readBody(request, 96 * 1024).catch(() => null);
      const skin = validateSkin(body?.skin);
      if (!skin) return json(response, 400, { error: '皮肤需要是 64×64 的 PNG' });
      store.writeSkin(account.id, skin);
      // Tell the county: whoever can see the uploader gets the new face, and
      // the uploader gets it back too (a second tab of theirs must repaint).
      // Visibility is decided by the uploader's own socket, not by the HTTP
      // request's address — behind a tunnel those can disagree, and comparing
      // against the HTTP address silently muted the whole broadcast.
      broadcastSkin(account.id, skin);
      return json(response, 200, { ok: true, skin });
    }
    if (request.method === 'DELETE') {
      // No skin of your own: the generated default takes over again, and the
      // county is told, otherwise everybody else keeps the old face.
      store.clearSkin?.(account.id);
      broadcastSkin(account.id, null);
      return json(response, 200, { ok: true, skin: null });
    }
    return json(response, 405, { error: 'method' });
  }

  // What this very request looks like from the server's side. Behind a tunnel
  // this answers the question "why does it say 127.0.0.1?" in one page visit:
  // it shows the socket address, every forwarding header that arrived, and the
  // address the game will actually use.
  if (pathname === '/api/net-info' && request.method === 'GET') {
    return json(response, 200, {
      remoteAddress: request.socket?.remoteAddress ?? null,
      proxyProtocol: request.socket?.proxySource ?? null,
      headers: {
        'x-forwarded-for': request.headers['x-forwarded-for'] ?? null,
        'x-real-ip': request.headers['x-real-ip'] ?? null,
        'cf-connecting-ip': request.headers['cf-connecting-ip'] ?? null,
        'true-client-ip': request.headers['true-client-ip'] ?? null,
      },
      trusted: TRUSTED_PROXIES.has(normalizeIp(request.socket?.remoteAddress)),
      resolved: addressOf(request),
      note: 'resolved 是游戏里显示/使用的地址；127.0.0.1 + 全为 null 说明穿透没有携带客户端地址',
    });
  }

  if (pathname === '/api/logout' && request.method === 'POST') {
    const token = parseCookies(request.headers.cookie)[COOKIE];
    // The socket usually closes a moment later and saves on its own, but a
    // client that logs out without one must not lose the walk either.
    const who = currentAccount(request);
    if (who) {
      for (const room of rooms.values()) {
        for (const peer of room.peers) {
          if (peer.user?.id === who.id) remember(peer);
        }
      }
    }
    if (token) store.closeSession(digestToken(token));
    response.setHeader('set-cookie', sessionCookie('', 0, isSecure(request)));
    return json(response, 200, { ok: true });
  }

  if ((pathname === '/api/register' || pathname === '/api/login') && request.method === 'POST') {
    if (rateLimited(address)) return json(response, 429, { error: '尝试太频繁，稍后再试' });
    let body;
    try {
      body = await readBody(request);
    } catch {
      return json(response, 400, { error: '请求格式不对' });
    }
    const nameError = validateName(body.username);
    if (nameError) return json(response, 400, { error: nameError });
    const passwordError = validatePassword(body.password);
    if (passwordError) return json(response, 400, { error: passwordError });
    const name = String(body.username).trim();
    const key = name.toLocaleLowerCase();
    const locked = store.lockRemaining(key);
    if (locked > 0) {
      return json(response, 429, { error: `登录失败次数过多，请 ${Math.ceil(locked / 60000)} 分钟后再试` });
    }

    if (pathname === '/api/register') {
      if (store.findByNameKey(key)) return json(response, 409, { error: '这个名字已经被占用了' });
      // Salted, iterated hash: the plaintext password never reaches the disk.
      const secret = hashPassword(String(body.password));
      let account;
      try {
        account = store.createAccount(name, key, secret);
      } catch {
        return json(response, 409, { error: '这个名字已经被占用了' });
      }
      const token = newSessionToken();
      store.openSession(digestToken(token), account.id);
      response.setHeader('set-cookie', sessionCookie(token, 30 * 86400, isSecure(request)));
      return json(response, 201, {
        id: account.id,
        name: account.name,
        ip: addressOf(request),
        resume: resumeFor(account.id, body.seed),
      });
    }

    const row = store.findByNameKey(key);
    // Always run a verification, even for an unknown name, so a wrong guess
    // costs the server the same work as a right one.
    const ok = row
      ? verifyPassword(String(body.password), row.secret)
      : verifyPassword(String(body.password), hashPassword(String(body.password)));
    if (!row || !ok) {
      store.noteFailure(key);
      return json(response, 401, { error: '名字或密码不对' });
    }
    store.clearFailures(key);
    const token = newSessionToken();
    store.openSession(digestToken(token), row.id);
    response.setHeader('set-cookie', sessionCookie(token, 30 * 86400, isSecure(request)));
    return json(response, 200, {
      id: row.id,
      name: row.name,
      ip: addressOf(request),
      resume: resumeFor(row.id, body.seed),
    });
  }

  // The county's change-set for one seed: moved cars and anything else the
  // walker has altered. It is shared across every account in that seed (it is
  // the world, not a player), so it is read back on page load and written on
  // save.
  if (pathname === '/api/world' && request.method === 'GET') {
    const world = store.readWorldState(url.searchParams.get('seed'));
    return json(response, 200, world ?? {});
  }
  if (pathname === '/api/world' && request.method === 'POST') {
    let body;
    try {
      body = await readBody(request, 256 * 1024);
    } catch {
      return json(response, 400, { error: '请求格式不对' });
    }
    const seed = String(body.seed ?? '').slice(0, 24);
    if (!seed || typeof body.entities !== 'object') return json(response, 400, { error: '少了 seed 或 entities' });
    store.writeWorldState(seed, body.entities);
    return json(response, 200, { ok: true });
  }

  return json(response, 404, { error: '没有这个接口' });
}

async function serveStatic(request, response, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname.endsWith('/')) pathname += 'index.html';
  const file = path.join(dist, pathname);
  if (!file.startsWith(dist)) {
    response.writeHead(403).end('forbidden');
    return;
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error('dir');
    const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
    const immutable = pathname.startsWith('/assets/') || pathname.startsWith('/fonts/') || pathname.startsWith('/bgm/');

    // Precompressed siblings are written by scripts/precompress.mjs at build
    // time. Serving them keeps the wire smaller (~586 KB → ~146 KB for the
    // renderer) at zero per-request CPU, and the encoding is negotiated so a
    // client that cannot decompress still gets the plain file.
    const accept = String(request.headers['accept-encoding'] ?? '');
    const encodings = [];
    if (/\bbr\b/.test(accept)) encodings.push(['br', `${file}.br`]);
    if (/\bgzip\b/.test(accept)) encodings.push(['gzip', `${file}.gz`]);
    let serving = file;
    let encoding = null;
    for (const [name, candidate] of encodings) {
      try {
        const alt = await stat(candidate);
        if (alt.isFile() && alt.size > 0) {
          serving = candidate;
          encoding = name;
          break;
        }
      } catch {
        // No precompressed sibling; try the next encoding or fall back.
      }
    }

    const outInfo = encoding ? await stat(serving) : info;
    const headers = {
      'content-type': type,
      'content-length': outInfo.size,
      // HTML must always be revalidated: a stale index.html points at a bundle
      // that the next build deletes. Everything non-hashed stays no-cache too.
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache, must-revalidate, max-age=0',
      vary: 'accept-encoding',
    };
    if (encoding) headers['content-encoding'] = encoding;
    response.writeHead(200, headers);
    createReadStream(serving).pipe(response);
  } catch {
    // Hashed assets must 404, never fall back: a stale cached index.html
    // pointing at a rebuilt-away bundle would otherwise get index.html served
    // as .js — the module fails to parse and the game freezes on a dead screen
    // until a hard refresh. Only real pages get the single-page fallback.
    if (pathname.startsWith('/assets/') || pathname.startsWith('/fonts/') || pathname.startsWith('/bgm/')) {
      response.writeHead(404).end('not found');
      return;
    }
    // Single page app: anything unknown is the game itself.
    const index = path.join(dist, 'index.html');
    try {
      const html = await stat(index);
      // must-revalidate: some mobile browsers heuristically cache no-cache
      // documents; an explicit revalidation mandate plus a short max-age keeps
      // the HTML/bundle pair coherent after every deploy.
      response.writeHead(200, {
        'content-type': TYPES['.html'],
        'content-length': html.size,
        'cache-control': 'no-cache, must-revalidate, max-age=0',
      });
      createReadStream(index).pipe(response);
    } catch {
      response.writeHead(404).end('run npm run build first');
    }
  }
}

// --------------------------------------------------------------- multiplayer
// One room per world seed: people only see each other when they walk the same
// county. State is relayed, never simulated here.
const rooms = new Map();
let nextId = 1;

function roomFor(seed) {
  let room = rooms.get(seed);
  if (!room) {
    // `drops` is the county's shared ground: items walkers threw out of their
    // bags. It is relay state only (the hour-long expiry is enforced here), not
    // saved to disk — a restart clears the roadside.
    room = { seed, peers: new Set(), snapshot: null, timer: null, drops: [] };
    rooms.set(seed, room);
  }
  return room;
}

/**
 * Who a given peer is allowed to see.
 *
 * Two people on the same address are invisible to each other: a shared house,
 * a school, or one browser with two windows open must never turn into a crowd
 * of ghosts walking through each other.
 */
/** Two addresses that are genuinely the same person's network. */
function sameNetwork(a, b) {
  // `null` means "unknown" (an opaque tunnel). Two unknowns are not evidence of
  // anything, so they must not hide each other: that is what made a tunnelled
  // county show every player as "alone".
  if (!a || !b) return false;
  return a === b;
}

function visibleTo(room, viewer) {
  return [...room.peers].filter(
    (peer) => peer !== viewer && !peer.closed && !sameNetwork(peer.ip, viewer.ip),
  );
}

function rosterOf(room, viewer) {
  return visibleTo(room, viewer).map((peer) => ({
    id: peer.id,
    // The account is sent as well as the connection id: a browser tab can be
    // reloaded while its old socket is still open, and the client must never
    // draw a second copy of the person holding the mouse.
    account: peer.user.id,
    name: peer.user.name,
    x: peer.x ?? 0,
    y: peer.y ?? 0,
    z: peer.z ?? 0,
    yaw: peer.yaw ?? 0,
    car: peer.car ?? 0,
    seat: peer.seat ?? (peer.car ? 0 : -1),
    hp: peer.hp ?? PLAYER_MAX_HP,
    resist: peer.resist ?? RESIST_MAX,
  }));
}

/** The closest on-foot walker the attacker could hit: in range and in front. */
function nearestAttackTarget(room, attacker) {
  if (attacker.x === undefined) return null;
  const fx = -Math.sin(attacker.yaw ?? 0);
  const fz = -Math.cos(attacker.yaw ?? 0);
  let best = null;
  let bestDistance = ATTACK_RANGE_M;
  for (const peer of room.peers) {
    if (peer === attacker || peer.closed || peer.x === undefined) continue;
    if (peer.car) continue;
    if (peer.hp <= 0) continue;
    // Same-network walkers are invisible to each other, so they cannot be hit
    // either: the county's one mercy rule covers fists too.
    if (sameNetwork(peer.ip, attacker.ip)) continue;
    const dx = peer.x - attacker.x;
    const dz = peer.z - attacker.z;
    const distance = Math.hypot(dx, dz);
    if (distance > bestDistance) continue;
    const dot = (dx * fx + dz * fz) / (distance || 1);
    if (dot < 0.5) continue; // roughly in front of the swing
    best = peer;
    bestDistance = distance;
  }
  return best;
}

/**
 * One specific walker, if the swing really reaches them: same checks as the
 * nearest-target path, but no "someone in the cone" fallback. A client that
 * names a target outside its reach is simply swinging at air.
 */
function attackTargetById(room, attacker, targetId) {
  if (!Number.isInteger(targetId)) return null;
  const peer = [...room.peers].find((p) => p.id === targetId);
  if (!peer || peer === attacker || peer.closed) return null;
  if (peer.x === undefined || attacker.x === undefined) return null;
  if (peer.car) return null;
  if (peer.hp <= 0) return null;
  if (sameNetwork(peer.ip, attacker.ip)) return null;
  const dx = peer.x - attacker.x;
  const dz = peer.z - attacker.z;
  const distance = Math.hypot(dx, dz);
  if (distance > ATTACK_RANGE_M) return null;
  const fx = -Math.sin(attacker.yaw ?? 0);
  const fz = -Math.cos(attacker.yaw ?? 0);
  if ((dx * fx + dz * fz) / (distance || 1) < 0.5) return null;
  return peer;
}

/** The skins of everyone this peer can see, as { accountId: dataUrl }. */
function skinsFor(room, viewer) {
  const out = {};
  for (const peer of visibleTo(room, viewer)) {
    const skin = store.readSkin(peer.user.id);
    if (skin) out[peer.user.id] = skin;
  }
  return out;
}

/**
 * Tells every walker who can see `accountId` that its skin changed (null = back
 * to the generated default). Uses the uploader's own peer for the visibility
 * test when they are connected; falls back to everyone in the room otherwise.
 */
function broadcastSkin(accountId, skin) {
  for (const room of rooms.values()) {
    const self = [...room.peers].find((peer) => !peer.closed && peer.user.id === accountId);
    const targets = new Set();
    if (self) {
      self.send({ t: 'skin', account: accountId, skin });
      for (const peer of visibleTo(room, self)) targets.add(peer);
    } else {
      for (const peer of room.peers) targets.add(peer);
    }
    for (const peer of targets) {
      if (peer.closed || peer.user.id === accountId) continue;
      peer.send({ t: 'skin', account: accountId, skin });
    }
  }
}

/** Sends to every peer that is allowed to see `subject`. */
function broadcastToViewers(room, subject, message) {
  for (const peer of room.peers) {
    if (peer.closed || peer === subject) continue;
    if (sameNetwork(peer.ip, subject.ip)) continue;
    peer.send(message);
  }
}

const AUTOSAVE_MS = 30000;
// A dropped item sits on the roadside for an hour, then the county clears it.
const DROP_LIFETIME_MS = 60 * 60 * 1000;
// Health referee: a hundred points, a landed punch takes one, zero means
// death and the walker wakes up near the spawn. One swing per second keeps
// the punch from becoming a drum solo.
const PLAYER_MAX_HP = 100;
const ATTACK_COOLDOWN_MS = 1000;
const ATTACK_RANGE_M = 2.6;
// Resist (抗性) is what a syringe spends: 100 max, −20 per injection.
const RESIST_MAX = 100;
const INJECT_RESIST_COST = 20;
// The body heals on its own: +1 resist every 20 s, +1 health every 60 s.
const RESIST_REGEN_MS = 20000;
const HP_REGEN_MS = 60000;
// A county holds at most this many dropped items, so the relay state cannot
// grow without bound; the oldest drop falls off the list first.
const DROP_MAX = 64;
// /get is an Admin-only command: the county's caretaker account (the very
// first one created, named Admin). Everything else stays out.
const ADMIN_ACCOUNT_ID = 1;
// What /get may hand out. Anything the walker can carry, with sane stats.
const GIVE_ITEMS = {
  oilcan: { key: 'oilcan', name: '油桶', massKg: 5, count: 1, fuel: 5, maxFuel: 5 },
  epipen: { key: 'epipen', name: '肾上腺素', massKg: 0.05, count: 1 },
};

/** Prunes expired drops and returns them. Safe to call often.
 *  Everything a walker dropped runs on the hour clock. */
function pruneDrops(room, now = Date.now()) {
  const expired = room.drops.filter((drop) => now - drop.bornAt > DROP_LIFETIME_MS);
  if (expired.length) {
    room.drops = room.drops.filter((drop) => now - drop.bornAt <= DROP_LIFETIME_MS);
  }
  return expired;
}

function tick(room) {
  if (!room.peers.size) {
    clearInterval(room.timer);
    room.timer = null;
    return;
  }
  // A few times a minute, not a few times a second: a crash should cost the
  // walker their last few steps, never their afternoon.
  const now = Date.now();
  if (now - (room.savedAt ?? 0) > AUTOSAVE_MS) {
    room.savedAt = now;
    for (const peer of room.peers) {
      if (!peer.closed) remember(peer);
    }
  }
  // The body heals on its own: resist trickles back at one point every 20 s,
  // health at one point every 60 s, each capped. Only the walker whose number
  // moved hears about it.
  for (const peer of room.peers) {
    if (peer.closed) continue;
    if (peer.hp < PLAYER_MAX_HP && now - (peer.lastHpRegenAt ?? now) >= HP_REGEN_MS) {
      peer.lastHpRegenAt = now;
      peer.hp = Math.min(PLAYER_MAX_HP, peer.hp + 1);
      peer.send({ t: 'regen', kind: 'hp', hp: peer.hp });
    }
    if (peer.resist < RESIST_MAX && now - (peer.lastResistRegenAt ?? now) >= RESIST_REGEN_MS) {
      peer.lastResistRegenAt = now;
      peer.resist = Math.min(RESIST_MAX, peer.resist + 1);
      peer.send({ t: 'regen', kind: 'resist', resist: peer.resist });
    }
  }
  // Eight snapshots a second is plenty for a walk, and a tenth of the traffic.
  // Each peer gets its own roster, because the list depends on where it is.
  for (const peer of room.peers) {
    if (peer.closed) continue;
    peer.send({ t: 'state', players: rosterOf(room, peer) });
  }
  // An expired drop leaves every walker's world quietly: one broadcast covers
  // the county, and the hour itself was set by whoever dropped the item.
  for (const drop of pruneDrops(room)) {
    for (const peer of room.peers) {
      if (!peer.closed) peer.send({ t: 'pick', id: drop.id, reason: 'expired' });
    }
  }
}

function attach(peer, account, ip) {
  peer.user = account;
  peer.id = nextId++;
  peer.ip = ip;
  // Health is the server's business: five points, a validated punch takes one,
  // zero means the county tells everyone the walker went down.
  peer.hp = PLAYER_MAX_HP;
  peer.resist = RESIST_MAX;
  peer.lastAttackAt = 0;
  peer.lastHpRegenAt = Date.now();
  peer.lastResistRegenAt = Date.now();
  peer.onText = (message) => {
    if (message.t === 'join') {
      const seed = String(message.seed ?? '').slice(0, 24);
      if (peer.room) leave(peer);
      const room = roomFor(seed);
      // One window per account per county. A second window takes over: the old
      // one is told why and dropped, so the county never shows two of you.
      for (const other of [...room.peers]) {
        if (other.user.id !== account.id) continue;
        other.send({ t: 'kicked', reason: 'duplicate' });
        other.close(4001, 'duplicate session');
      }
      peer.room = room;
      peer.seed = seed;
      room.peers.add(peer);
      // The body comes back as it left: a stored wound is not healed by a
      // reload, and a walker who closed the tab at 30 hp reopens at 30 hp.
      const body = store.readPosition(account.id, seed);
      if (body) {
        // Zero means the walker died in that tab and never heard the respawn:
        // a dead body is not restored, it wakes up at the spawn with full hp.
        if (Number.isFinite(body.hp)) {
          peer.hp = body.hp > 0 ? Math.min(PLAYER_MAX_HP, body.hp) : PLAYER_MAX_HP;
        }
        if (Number.isFinite(body.resist)) peer.resist = Math.max(0, Math.min(RESIST_MAX, body.resist));
      }
      peer.send({
        t: 'welcome',
        id: peer.id,
        account: account.id,
        ip: peer.ip,
        name: peer.user.name,
        seed,
        // Everything lying on the county's ground right now, so a late joiner
        // sees what earlier walkers dropped (the hour clock still runs from
        // when each item landed).
        drops: room.drops,
        players: rosterOf(room, peer),
        // Skins travel once, not in every snapshot: a county of twenty walkers
        // would otherwise push a megabyte a second of base64. Each entry is
        // { accountId: 64x64 PNG data URL }.
        skins: skinsFor(room, peer),
      });
      broadcastToViewers(room, peer, {
        t: 'join',
        player: { id: peer.id, account: account.id, name: peer.user.name, x: 0, y: 0, z: 0, yaw: 0, car: 0 },
      });
      if (!room.timer) room.timer = setInterval(() => tick(room), 125);
      return;
    }
    if (message.t === 'pos' && peer.room) {
      const n = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);
      peer.x = n(message.x);
      peer.y = n(message.y);
      peer.z = message.z !== undefined ? n(message.z) : peer.z;
      peer.yaw = n(message.yaw);
      peer.car = message.car ? message.car : 0;
      // 0 = driver, 1..3 = passengers, -1 = on foot.
      peer.seat = Number.isInteger(message.seat) ? Math.max(-1, Math.min(3, message.seat)) : (peer.car ? 0 : -1);
      // The carried items ride along with the position so one save covers both.
      if (Array.isArray(message.inventory)) peer.inventory = message.inventory;
      return;
    }
    // Back from the dead: the county refills the walker's health.
    if (message.t === 'respawned' && peer.room) {
      peer.hp = PLAYER_MAX_HP;
      peer.lastAttackAt = 0;
      return;
    }
    // A punch: the attacker names nobody — the server picks the target from
    // its own copy of the county, so a hacked client can only ever swing at
    // air. Reach, facing and cooldown are all checked here.
    if (message.t === 'attack' && peer.room) {
      const now = Date.now();
      if (now - peer.lastAttackAt < ATTACK_COOLDOWN_MS) return;
      peer.lastAttackAt = now;
      if (peer.car) return; // no punching from the driver's seat
      // The swing itself is visible to everyone watching: the arm goes forward
      // whether or not it connects. Sent before the hit so the animation and
      // the wound land in the same frame.
      broadcastToViewers(peer.room, peer, { t: 'swing', id: peer.id });
      // Where the client said it aimed. A client may not name nobody, and the
      // same range/facing tests still apply — the name only makes the hit as
      // precise as the crosshair, instead of a wide cone that connected even
      // when the swing went past the walker's shoulder.
      const target = message.target !== undefined
        ? attackTargetById(peer.room, peer, message.target)
        : nearestAttackTarget(peer.room, peer);
      if (!target) return;
      target.hp -= 1;
      // The healing clock restarts from the moment of the wound.
      target.lastHpRegenAt = Date.now();
      const died = target.hp <= 0;
      if (died) target.hp = 0;
      // Both ends learn at once: the victim sees the hit, the attacker sees
      // the connect (their swing animation/feedback is local, the truth is
      // this message).
      peer.send({ t: 'hit', id: target.id, hp: target.hp, died, name: target.user.name });
      target.send({ t: 'hurt', hp: target.hp, by: peer.user.name, died });
      if (died) {
        broadcastToViewers(peer.room, peer, { t: 'down', id: target.id });
      }
      return;
    }
    // The syringe went in (the client ran the 2 s animation first): +30 health,
    // −20 resist. The bag is the client's truth for whether a pen was there;
    // the numbers are the server's truth.
    if (message.t === 'inject' && peer.room) {
      peer.hp = Math.min(PLAYER_MAX_HP, peer.hp + 30);
      peer.resist = Math.max(0, peer.resist - INJECT_RESIST_COST);
      peer.send({ t: 'injected', hp: peer.hp, resist: peer.resist });
      return;
    }
    // Chat: a short message relayed to everyone else in the county (same-IP
    // invisible people still cannot see each other). Text is bounded and the
    // name is the sender's own, so nobody can impersonate anybody.
    if (message.t === 'chat' && peer.room && peer.room.peers.size > 1) {
      const text = String(message.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (!text) return;
      broadcastToViewers(peer.room, peer, {
        t: 'chat',
        id: peer.id,
        name: peer.user.name,
        text,
      });
      return;
    }
    // Teleport requests: a walker asks a specific other walker (by name) to
    // summon them, and that walker answers yes (tpa) or no (tpd). The target is
    // looked up only among the people the sender can see, so the same-IP
    // invisibility rule still holds.
    if ((message.t === 'tpr' || message.t === 'tpa' || message.t === 'tpd') && peer.room) {
      const to = String(message.to ?? '').trim();
      const from = peer.user.name;
      if (!to) return;
      const target = visibleTo(peer.room, peer).find((p) => p.user.name === to);
      if (!target || target.closed) return;
      if (message.t === 'tpr') {
        target.send({ t: 'tpr', from, id: peer.id });
      } else if (message.t === 'tpa') {
        target.send({ t: 'tpa', from, x: message.x ?? 0, y: message.y ?? 0, z: message.z ?? 0, yaw: message.yaw ?? 0 });
      } else {
        target.send({ t: 'tpd', from });
      }
      return;
    }
    // /get: Admin asks for an item (into the bag, no drop on the ground) or
    // for a coordinate readout / hop. Only the caretaker account passes.
    if (message.t === 'give' && peer.room) {
      if (peer.user?.id !== ADMIN_ACCOUNT_ID) {
        peer.send({ t: 'giveResult', ok: false, text: '只有 Admin 能用 /get' });
        return;
      }
      const what = String(message.what ?? '').trim();
      // Item form: /get 油桶 | /get 肾上腺素 (also accepts the keys).
      if (what === 'oilcan' || what === '油桶' || what === 'epipen' || what === '肾上腺素') {
        const item = what === 'oilcan' || what === '油桶' ? { ...GIVE_ITEMS.oilcan } : { ...GIVE_ITEMS.epipen };
        peer.send({ t: 'giveResult', ok: true, kind: 'item', item });
        return;
      }
      // Coordinate form: /get x,y,z (any subset, `*` or empty keeps your own).
      const m = what.match(/^([\d.*-]+)\s*,\s*([\d.*-]+)\s*,\s*([\d.*-]+)$/);
      if (m) {
        const read = (token, own) => (token === '*' || token === '' ? own : Number(token));
        const x = read(m[1], peer.x ?? 0);
        const y = read(m[2], peer.y ?? 0);
        const z = read(m[3], peer.z ?? 0);
        if (![x, y, z].every(Number.isFinite) || Math.abs(x) > 100000 || Math.abs(z) > 100000 || y < -50 || y > 5000) {
          peer.send({ t: 'giveResult', ok: false, text: '坐标超出范围' });
          return;
        }
        peer.send({ t: 'giveResult', ok: true, kind: 'pos', x, y, z, yaw: peer.yaw ?? 0 });
        return;
      }
      peer.send({ t: 'giveResult', ok: false, text: '用法：/get 油桶 | /get 肾上腺素 | /get x,y,z' });
      return;
    }
    // A dropped item: one walker threw something out of their bag. The server
    // keeps the relay copy so late joiners see it, and relays it to everybody
    // who can see the dropper.
    if (message.t === 'drop' && peer.room) {
      const room = peer.room;
      const id = String(message.id ?? '').slice(0, 48);
      const item = message.item;
      if (!id || !item || typeof item !== 'object') return;
      const x = Number(message.x);
      const y = Number(message.y);
      const z = Number(message.z);
      if (!Number.isFinite(x) || !Number.isFinite(z)) return;
      const drop = {
        id,
        // Only the handful of fields an item needs travel: nothing else in a
        // payload is trusted.
        item: {
          key: String(item.key ?? '').slice(0, 32),
          name: String(item.name ?? '').slice(0, 40),
          massKg: Number.isFinite(item.massKg) ? Math.max(0, Math.min(100, item.massKg)) : 0,
          count: 1,
          fuel: Number.isFinite(item.fuel) ? Math.max(0, item.fuel) : 0,
          maxFuel: Number.isFinite(item.maxFuel) ? Math.max(0, item.maxFuel) : 0,
        },
        x: Math.round(x * 100) / 100,
        y: Math.round(y * 100) / 100,
        z: Math.round(z * 100) / 100,
        bornAt: Date.now(),
      };
      if (!drop.item.key) return;
      // Replacing an id keeps a drop idempotent; the cap keeps the list small.
      room.drops = room.drops.filter((existing) => existing.id !== id);
      room.drops.push(drop);
      if (room.drops.length > DROP_MAX) room.drops.splice(0, room.drops.length - DROP_MAX);
      broadcastToViewers(peer.room, peer, { t: 'drop', ...drop });
      return;
    }
    // A pick-up: the item is off the ground, for whoever said so or for the
    // hour being out. One relay covers everyone; the act itself trusts nothing.
    if (message.t === 'pick' && peer.room) {
      const room = peer.room;
      const id = String(message.id ?? '').slice(0, 48);
      if (!id) return;
      const before = room.drops.length;
      room.drops = room.drops.filter((drop) => drop.id !== id);
      if (room.drops.length === before) return;
      broadcastToViewers(peer.room, peer, { t: 'pick', id, reason: 'picked' });
      return;
    }
    if (message.t === 'ping') peer.send({ t: 'pong', at: message.at ?? 0 });
  };
  peer.onClose = () => leave(peer);
  peer.send({ t: 'hello', name: account.name });
}

/**
 * Writes where a walker currently is, so the next sign-in can put them back.
 *
 * Positions arrive eight times a second and are only interesting at the moment
 * somebody leaves, so nothing is written on the hot path: this runs on
 * disconnect, on logout, and from the room's own clock every thirty seconds so
 * a killed process costs at most half a minute of walking.
 */
function remember(peer) {
  if (!peer || peer.x === undefined || !peer.seed || !peer.user) return false;
  return store.writePosition(peer.user.id, peer.seed, {
    x: peer.x,
    y: peer.y,
    z: peer.z,
    yaw: peer.yaw,
    car: peer.car,
    inventory: peer.inventory ?? [],
    hp: peer.hp,
    resist: peer.resist,
  });
}

function leave(peer) {
  const room = peer.room;
  if (!room) return;
  // Save before the peer leaves the room: after this point the position it
  // was reporting has nowhere to live.
  remember(peer);
  room.peers.delete(peer);
  peer.room = null;
  broadcastToViewers(room, peer, { t: 'leave', id: peer.id });
}

// -------------------------------------------------------------------- server
// With WF_TLS_CERT/WF_TLS_KEY set, the whole site (API, static files, the
// WebSocket upgrade) is served over TLS 1.3 with a post-quantum hybrid key
// exchange. Without them nothing changes and the server is plain HTTP, which is
// what a box behind a TLS-terminating reverse proxy wants.
let secure = null;
try {
  secure = tlsOptions();
} catch (error) {
  console.error(`[tls] ${error.message}`);
  process.exit(1);
}

function handle(request, response) {
  const url = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    handleApi(request, response, url).catch(() => json(response, 500, { error: '服务器出错了' }));
    return;
  }
  serveStatic(request, response, url).catch(() => response.writeHead(500).end('error'));
}

const server = secure ? createHttpsServer(secure, handle) : createServer(handle);

// Accept a PROXY protocol preamble in front of a connection when one arrives.
//
// A TCP tunnel (frp `type = "tcp"`) copies bytes and carries no client address;
// if it is configured with `proxyProtocolVersion = "v1"` it writes a short
// "PROXY TCP4 <client> ..." line first, and this is how the real address
// reaches us. It is detected rather than announced: an ordinary request starts
// with "GET "/"POST ", which fails the prefix test instantly and is passed
// through untouched. That matters because a tunnel that switches this on while
// the server has it switched off would otherwise break every request — the
// preamble would be parsed as a bad HTTP method.
//
// WF_PROXY_PROTOCOL=0 turns the sniffer off for anyone who wants the socket
// path left completely alone.
//
// Not with TLS, though: a TLS server hands the socket straight to OpenSSL,
// which reads the kernel handle rather than Node's readable buffer, so bytes we
// have already consumed and pushed back are invisible to the handshake — the
// connection just hangs. Behind a TLS tunnel, terminate TLS at the tunnel (or
// at nginx in front) and let it pass X-Forwarded-For instead.
const wantsProxyProtocol = process.env.WF_PROXY_PROTOCOL !== '0';
const proxyProtocol = wantsProxyProtocol && !secure;
if (wantsProxyProtocol && secure) {
  console.warn('[proxy-protocol] 与 TLS 不能同时使用，已关闭；请让代理层终止 TLS 并转发 X-Forwarded-For');
}
let front = null;
if (proxyProtocol) {
  front = createFrontServer((socket) => {
    // No pause() here: a socket paused before anything reads it never delivers
    // its first bytes, and the connection simply hangs.
    let buffered = Buffer.alloc(0);
    const onData = (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      const parsed = parseProxyHeader(buffered);
      if (!parsed.done) return;
      socket.removeListener('data', onData);
      socket.removeListener('error', onSocketError);
      if (parsed.source) socket.proxySource = parsed.source;
      // Hand the socket over paused, with any leftover bytes pushed back in,
      // so the HTTP parser sees exactly what the client sent.
      socket.pause();
      if (parsed.rest && parsed.rest.length) socket.unshift(parsed.rest);
      server.emit('connection', socket);
      socket.resume();
    };
    const onSocketError = () => socket.destroy();
    socket.on('data', onData);
    socket.on('error', onSocketError);
  });
  front.on('error', (error) => {
    console.error(`[proxy-protocol] ${error.message}`);
    process.exit(1);
  });
}

server.on('upgrade', (request, socket) => {
  const url = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`);
  if (url.pathname !== '/ws' || !isUpgrade(request)) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }
  // Websockets authenticate with the same HttpOnly session cookie as the API.
  const account = currentAccount(request);
  if (!account) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  const peer = acceptUpgrade(request, socket);
  attach(peer, account, addressOf(request));
});

(front ?? server).listen(port, host, () => {
  const scheme = secure ? 'https' : 'http';
  console.log(`麦田公路 ready on ${scheme}://${host}:${port}`);
  console.log(`accounts: ${process.env.WF_DB ?? 'server/data/wheatfield.db'}`);
  if (secure) {
    console.log(`key exchange: ${secure.ecdhCurve} (TLS 1.3 minimum, post-quantum hybrid first)`);
  }
  if (proxyProtocol) console.log('proxy protocol: auto (v1/v2 preamble accepted when present)');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    for (const room of rooms.values()) if (room.timer) clearInterval(room.timer);
    front?.close();
    server.close(() => process.exit(0));
  });
}

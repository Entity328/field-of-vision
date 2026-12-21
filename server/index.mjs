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
import { ModelStore, MAX_MODEL_BYTES } from './models.mjs';
import { WorldStore } from './worlds.mjs';
import { parseProxyHeader } from './proxyproto.mjs';
import { createServer as createFrontServer } from 'node:net';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const port = Number(process.env.PORT ?? 4173);
const host = process.env.HOST ?? '0.0.0.0';
const store = new Store(process.env.WF_DB ?? path.join(root, 'server', 'data', 'wheatfield.db'));
// Uploaded player models live next to the database, and for the same reason:
// they belong to accounts, not to the repository.
const models = new ModelStore(
  process.env.WF_SKINS ?? path.join(root, 'server', 'data', 'skins'),
);
// The county's own state (moved cars, emptied drum rows) lives in one JSON
// file per seed, next to the account database but independent of it: it is
// shared by everybody walking that seed, signed in or not.
const worlds = new WorldStore(
  process.env.WF_WORLDS ?? path.join(root, 'server', 'data', 'worlds'),
);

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

/**
 * Collects a request body as bytes. For uploads, not JSON.
 *
 * An oversized body is *drained* rather than cut off: destroying the socket the
 * moment the limit is passed leaves the browser with a network error and no
 * message, which is a terrible way to say "too big". The bytes are dropped on
 * the floor as they arrive, and only a body several times over the limit is
 * killed outright.
 */
function readBinary(request, limit) {
  const hardLimit = limit * 4;
  return new Promise((resolve, reject) => {
    let size = 0;
    let overflow = false;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > hardLimit) {
        const error = new Error('too large');
        error.code = 'TOO_LARGE';
        request.destroy();
        reject(error);
        return;
      }
      if (size > limit) {
        overflow = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (overflow) {
        const error = new Error('too large');
        error.code = 'TOO_LARGE';
        reject(error);
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    request.on('error', reject);
  });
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
    // The car the account was using, or null: where it stood and what was left
    // in the tank. It travels with the position because a car's spot only means
    // something next to the walk that put it there.
    carState: point.carState ?? null,
    // The bag travels with the walker too: drums picked up in a county stay
    // in the bag, across a refresh, a crash or a change of device.
    inventory: point.inventory ?? null,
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

// The name of the freshly built JS bundle in dist, so a debug page can say what
// the server is actually serving. Null when dist has not been built yet.
function listDistBundle() {
  try {
    const names = readdirSync(dist).filter((n) => /^index-[A-Za-z0-9_-]+\.js$/.test(n));
    return names.length ? names.sort().pop() : null;
  } catch {
    return null;
  }
}

// The standalone /api/debug page. Same origin as the game, so the script on it
// can open the real game in an iframe and capture that iframe's page/console
// errors — the exact thing a grey, frozen screen hides.
function debugPage({
  started,
  memory,
  node,
  host,
  bundle,
  account,
}) {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const rows = [
    ['服务器已运行', `${Math.round(started)} 秒`],
    ['Node', esc(node)],
    ['主机端口', esc(host)],
    ['当前 bundle', bundle ? esc(bundle) : '未构建（先 npm run build）'],
    ['已登录账号', account ? esc(account.name) : '未登录'],
    ['进程内存', `${Math.round(memory / 1048576)} MB`],
  ];
  const body = rows.map(([k, v]) =>
    `<div class="row"><span class="k">${k}</span><span class="v">${v}</span></div>`,
  ).join('');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>麦田公路 · 调试台</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #0c0f0d; color: #d9e2d2; font: 13px/1.5 ui-monospace, Menlo, Consolas, monospace; }
  header { padding: 14px 18px; border-bottom: 1px solid #2a332b; }
  h1 { margin: 0; font-size: 15px; letter-spacing: .08em; color: #d8b160; }
  header p { margin: 6px 0 0; color: #8a968a; font-size: 11px; }
  .panel { max-width: 860px; margin: 18px auto; padding: 0 16px; }
  h2 { font-size: 12px; letter-spacing: .1em; color: #7fae6a; margin: 22px 0 8px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fill,minmax(190px,1fr)); gap: 8px; }
  .row { background:#141a16; border:1px solid #25302a; border-radius:6px; padding:8px 10px; }
  .row .k { display:block; font-size:10px; color:#7b857b; text-transform:uppercase; letter-spacing:.08em; }
  .row .v { font-size:13px; color:#e6eee0; word-break:break-all; }
  #log { background:#0a0d0b; border:1px solid #2a332b; border-radius:8px; padding:10px 12px; min-height:120px; max-height:60vh; overflow:auto; white-space:pre-wrap; font-size:11px; color:#cfd9cc; }
  #log .err { color:#ff8080; }
  #log .ok { color:#7fe07f; }
  .toolbar { display:flex; gap:8px; margin:10px 0; flex-wrap:wrap; }
  button { background:#1c2android11; border:1px solid #3a4a3d; color:#e6eee0; padding:8px 12px; border-radius:6px; font-size:12px; cursor:pointer; }
  button:active{ background:#263229; }
  iframe#game { width:100%; height:56vh; border:1px solid #2a332b; border-radius:8px; background:#000; }
  .hint { color:#7b857b; font-size:11px; margin:6px 0; }
</style>
</head>
<body>
<header><h1>麦田公路 · 调试台 /api/debug</h1>
<p>这里把游戏嵌在一个 iframe 里，抓取它的 console 报错与页面异常——灰屏冻结时，错就藏在里面。</p>
</header>
<div class="panel">
  <h2>服务器</h2>
  <div class="cards">${body}</div>

  <h2>游戏画面与报错</h2>
  <div class="toolbar">
    <button id="loadBtn">重新加载游戏并抓报错</button>
    <button id="clearBtn">清空报错</button>
  </div>
  <div class="hint">如果下面的画面是灰的、且日志里出现红字报错，把日志原文发我。</div>
  <iframe id="game" title="game" loading="eager"></iframe>
  <div id="log">（尚未加载）</div>
</div>
<script>
  const frame = document.getElementById('game');
  const logEl = document.getElementById('log');
  const stamp = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });
  function log(text, cls) {
    const line = document.createElement('div');
    if (cls) line.className = cls;
    line.textContent = '[' + stamp() + '] ' + text;
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
  }
  function capture(target) {
    target.window.addEventListener('error', (e) => {
      log('window.onerror: ' + (e.message || '未知错误') + ' @ ' + (e.filename || '') + ':' + e.lineno, 'err');
    }, true);
    target.window.addEventListener('unhandledrejection', (e) => {
      log('unhandledrejection: ' + (e.reason && e.reason.message ? e.reason.message : String(e.reason)), 'err');
    }, true);
    try {
      const orig = target.window.console.error.bind(target.window.console);
      target.window.console.error = (...a) => {
        log('console.error: ' + a.map((x) => typeof x === 'string' ? x : (x && x.message ? x.message : JSON.stringify(x))).join(' '), 'err');
        orig(...a);
      };
    } catch (_) { /* iframe not yet same-origin; window error listener still works */ }
  }
  function loadGame() {
    log('加载游戏：' + location.origin + '/?touch=1&debug=1');
    frame.onload = () => { log('iframe 已加载，抓取中…', 'ok'); capture(frame.contentWindow); };
    frame.src = location.origin + '/?touch=1&debug=1';
  }
  // The game itself reports WebGL status back when asked (?debug=1), so a blank
  // scene without a JS error points at the GPU rather than a code blind spot.
  window.addEventListener('message', (event) => {
    if (event.source !== frame.contentWindow || !event.data || !event.data.__wheatfieldDebug) return;
    const d = event.data;
    log('WebGL: ' + d.webgl + (d.gpu ? ' · ' + d.gpu : '') + ' · lowEnd=' + d.lowEnd + ' · ' + d.bundle, d.webgl === 'ok' ? 'ok' : 'err');
  });
  document.getElementById('loadBtn').addEventListener('click', () => { logEl.textContent = ''; loadGame(); });
  document.getElementById('clearBtn').addEventListener('click', () => { logEl.textContent = ''; });
  loadGame();
</script>
</body>
</html>`;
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
      resume: resumeFor(account.id, url.searchParams.get('seed')),
    });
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

  // A player's uploaded model. Public on purpose — it is what everybody else
  // renders — and immutable, because the version in the URL changes with the
  // bytes.
  if (pathname.startsWith('/skin/') && request.method === 'GET') {
    const match = /^\/skin\/(\d+)\.glb$/.exec(pathname);
    if (!match) return json(response, 404, { error: '没有这个模型' });
    const bytes = models.read(match[1]);
    if (!bytes) return json(response, 404, { error: '没有这个模型' });
    response.writeHead(200, {
      'content-type': 'model/gltf-binary',
      'content-length': bytes.length,
      'cache-control': 'public, max-age=31536000, immutable',
      // A model is content, not code; nothing here should ever be sniffed.
      'x-content-type-options': 'nosniff',
    });
    response.end(bytes);
    return;
  }

  // Uploading / removing one's own model.
  if (pathname === '/api/skin' && (request.method === 'POST' || request.method === 'DELETE')) {
    const account = currentAccount(request);
    if (!account) return json(response, 401, { error: '先登录' });
    if (request.method === 'DELETE') {
      models.remove(account.id);
      return json(response, 200, { ok: true, skin: null });
    }
    let body;
    try {
      body = await readBinary(request, MAX_MODEL_BYTES);
    } catch {
      return json(response, 413, { error: `模型太大了（上限 ${Math.round(MAX_MODEL_BYTES / 1024)} KB）` });
    }
    const result = models.save(account.id, body);
    if (result.error) return json(response, 400, { error: result.error });
    return json(response, 200, { ok: true, skin: result.version, size: result.size });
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

  // The world file: what has happened to the cars and the drums of this
  // county. Reading it needs nothing (the county is the same for everybody);
  // writing it is a merge of a small patch, vetted key by key in worlds.mjs.
  if (pathname === '/api/world' && request.method === 'GET') {
    const seed = String(url.searchParams.get('seed') ?? '').slice(0, 24);
    if (!seed) return json(response, 400, { error: '缺少 seed' });
    return json(response, 200, worlds.read(seed));
  }
  if (pathname === '/api/world' && request.method === 'POST') {
    let body;
    try {
      body = await readBody(request, 65536);
    } catch {
      return json(response, 400, { error: '请求格式不对' });
    }
    const seed = String(body?.seed ?? '').slice(0, 24);
    if (!seed) return json(response, 400, { error: '缺少 seed' });
    return json(response, 200, worlds.merge(seed, body));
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

  // A standalone diagnostic page for a stuck game. Same origin, so it embeds
  // the real game in an iframe and captures that iframe's page/console errors —
  // exactly what a grey, frozen screen hides. Also reports server-side health.
  if (pathname === '/api/debug') {
    const started = process.uptime();
    const bundle = listDistBundle();
    const html = debugPage({
      started,
      memory: Math.round(process.memoryUsage().rss / 1048576),
      node: process.version,
      bundle,
      host: request.headers.host ?? '',
    });
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(html),
      'cache-control': 'no-store',
    });
    return response.end(html);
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
    const immutable = pathname.startsWith('/assets/') || pathname.startsWith('/fonts/');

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
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      vary: 'accept-encoding',
    };
    if (encoding) headers['content-encoding'] = encoding;
    response.writeHead(200, headers);
    createReadStream(serving).pipe(response);
  } catch {
    // Single page app: anything unknown is the game itself.
    const index = path.join(dist, 'index.html');
    try {
      const html = await stat(index);
      response.writeHead(200, { 'content-type': TYPES['.html'], 'content-length': html.size, 'cache-control': 'no-cache' });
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
    room = { seed, peers: new Set(), snapshot: null, timer: null };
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
/**
 * Whom `viewer` may see.
 *
 * Visibility used to be based on public IP too: two walkers on one address
 * were hidden from each other, so two tabs in one house did not turn into a
 * crowd of ghosts. That also hid genuinely different people behind the same
 * NAT/office, and made an opaque tunnel (unknown IP) show everyone as alone.
 * Now the only dedup is the account: one account is one body (the join handler
 * kicks a second window), and the client also filters out its own connection
 * and account. Different accounts see each other no matter what IP they share.
 */
function visibleTo(room, viewer) {
  return [...room.peers].filter(
    (peer) => peer !== viewer && !peer.closed,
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
    // Health, 0..1, so a walker that has been stabbed shows a damaged bar to
    // everyone who can see them (and the dagger victim knows what happened).
    health: peer.health ?? 1,
    // null when this player has never uploaded a model; the client draws the
    // default walker for them.
    skin: models.version(peer.user.id),
  }));
}

/** Sends to every peer that is allowed to see `subject`. */
function broadcastToViewers(room, subject, message) {
  for (const peer of room.peers) {
    if (peer.closed || peer === subject) continue;
    peer.send(message);
  }
}

const AUTOSAVE_MS = 30000;

// Teleport requests. A walker may ask to be brought to somebody else; the
// somebody else has to agree, because being teleported onto is a change to
// their game too. The numbers keep one person from pestering the county: one
// request per requester, a few seconds between asks, and a request that nobody
// answers simply expires.
// Chat is relayed, never stored: nothing a walker says outlives their session.
// The limits are there because the room is shared — one person flooding it
// would drown everybody else, and an unbounded string would cost every client.
const CHAT_MAX_LENGTH = 200;
const CHAT_BURST = 4;
const CHAT_WINDOW_MS = 5000;

const TELEPORT_COOLDOWN_MS = 5000;
const TELEPORT_TIMEOUT_MS = 30000;
const TELEPORT_MAX_PENDING = 3;

/**
 * Chat text as it will be relayed: one line, no control characters, trimmed,
 * length-capped. Anything else — a newline stuffed with terminal escapes, a
 * wall of text — never leaves the server.
 */
function sanitizeChat(value) {
  if (typeof value !== 'string') return null;
  // Strip control characters (including newlines and tabs) rather than escape
  // them: chat is one line, and a line break in a name plate is nobody's idea
  // of a good time.
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length > CHAT_MAX_LENGTH ? `${cleaned.slice(0, CHAT_MAX_LENGTH - 1)}…` : cleaned;
}

/** Sliding window: `CHAT_BURST` messages per `CHAT_WINDOW_MS` per peer. */
function mayChat(peer, now) {
  const stamps = peer.chatStamps ?? (peer.chatStamps = []);
  while (stamps.length && now - stamps[0] > CHAT_WINDOW_MS) stamps.shift();
  if (stamps.length >= CHAT_BURST) return false;
  stamps.push(now);
  return true;
}

/** A peer that is in a room, still connected, and is not `except`. */
function peerInRoom(room, id, except = null) {
  if (!room || id === undefined || id === null) return null;
  const wanted = Number(id);
  if (!Number.isFinite(wanted)) return null;
  for (const peer of room.peers) {
    if (peer.id !== wanted || peer.closed || peer === except) continue;
    return peer;
  }
  return null;
}

/** Drops a pending request from `requester`, in both directions. */
function clearTeleport(requester) {
  if (!requester) return;
  if (requester.askTimer) clearTimeout(requester.askTimer);
  requester.askTimer = null;
  const target = requester.askTo === null || requester.askTo === undefined
    ? null
    : peerInRoom(requester.room, requester.askTo);
  requester.askTo = null;
  target?.pendingFrom?.delete(requester.id);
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
  // Eight snapshots a second is plenty for a walk, and a tenth of the traffic.
  // Each peer gets its own roster, because the list depends on where it is.
  for (const peer of room.peers) {
    if (peer.closed) continue;
    peer.send({ t: 'state', players: rosterOf(room, peer) });
  }
}

function attach(peer, account, ip) {
  peer.user = account;
  peer.id = nextId++;
  peer.ip = ip;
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
      peer.send({
        t: 'welcome',
        id: peer.id,
        account: account.id,
        ip: peer.ip,
        name: peer.user.name,
        seed,
        players: rosterOf(room, peer),
      });
      broadcastToViewers(room, peer, {
        t: 'join',
        player: {
          id: peer.id,
          account: account.id,
          name: peer.user.name,
          x: 0,
          y: 0,
          z: 0,
          yaw: 0,
          car: 0,
          skin: models.version(account.id),
        },
      });
      if (!room.timer) room.timer = setInterval(() => tick(room), 125);
      return;
    }
    if (message.t === 'pos' && peer.room) {
      const n = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);
      peer.x = n(message.x);
      peer.y = n(message.y);
      peer.z = n(message.z);
      peer.yaw = n(message.yaw);
      peer.car = message.car ? 1 : 0;
      // The car record is only sent when it changes (a car is worth a few
      // hundred bytes, and its position is the walker's own while driving), so
      // it is kept on the peer and saved with the position. A record that is
      // not small and flat is not a car: it is dropped here, and store.mjs
      // checks every field again before it reaches the table.
      if (message.carState && typeof message.carState === 'object') {
        const state = message.carState;
        if (JSON.stringify(state).length <= 512) peer.carState = state;
      }
      // Same idea for the bag: it only travels when it changes, and it is kept
      // on the peer so the autosave and the disconnect both write it.
      if (message.inventory && typeof message.inventory === 'object') {
        if (JSON.stringify(message.inventory).length <= 256) peer.inventory = message.inventory;
      }
      return;
    }
    // ---------------------------------------------------------- teleporting
    // "May I come to you?" The requester learns the target's position only if
    // the target agrees, and only the position at the moment of agreeing —
    // nothing is streamed and nothing is remembered.
    if (message.t === 'tp-ask' && peer.room) {
      const target = peerInRoom(peer.room, message.to, peer);
      const refuse = (reason) =>
        peer.send({ t: 'tp-answer', accept: false, reason, to: Number(message.to) || null });
      if (Number(message.to) === peer.id) return refuse('self');
      if (!target) return refuse('gone');
      if (Date.now() - (peer.lastAskAt ?? 0) < TELEPORT_COOLDOWN_MS) return refuse('wait');
      if ((target.pendingFrom?.size ?? 0) >= TELEPORT_MAX_PENDING) return refuse('busy');

      // Asking someone else replaces the previous request: one outstanding ask
      // per walker, so nobody can queue up a fleet of invitations.
      clearTeleport(peer);
      peer.lastAskAt = Date.now();
      peer.askTo = target.id;
      peer.askTimer = setTimeout(() => {
        peer.askTo = null;
        peer.askTimer = null;
        target.pendingFrom?.delete(peer.id);
        peer.send({ t: 'tp-answer', accept: false, reason: 'timeout', to: target.id });
      }, TELEPORT_TIMEOUT_MS);
      target.pendingFrom ??= new Set();
      target.pendingFrom.add(peer.id);
      target.send({ t: 'tp-request', from: peer.id, name: peer.user.name });
      return;
    }

    if (message.t === 'tp-reply' && peer.room) {
      const requester = peerInRoom(peer.room, message.to, peer);
      if (!requester) return;
      // A reply only counts if that person is actually waiting on this peer.
      if (requester.askTo !== peer.id) return;
      clearTeleport(requester);
      const accept = message.accept === true;
      requester.send({
        t: 'tp-answer',
        from: peer.id,
        name: peer.user.name,
        accept,
        // Where the target stands right now. Sent once, and only on a yes.
        ...(accept ? { x: peer.x ?? 0, y: peer.y ?? 0, z: peer.z ?? 0, yaw: peer.yaw ?? 0 } : {}),
      });
      return;
    }

    if (message.t === 'stab' && peer.room) {
      // A dagger stab: the attacker names the connection they hit and the part
      // ('upper' / 'other'). The server decides the damage, tells the room so
      // the victim's bar drops and everybody sees the hit, and lets the victim
      // go back to the spawn when the blow is fatal. The victim's health is
      // also carried on the roster, so the next snapshot shows it everywhere.
      const target = peerInRoom(peer.room, message.to, peer);
      if (!target) return;
      const part = message.part === 'upper' ? 'upper' : 'other';
      const damage = part === 'upper' ? 90 : 40;
      const before = target.health ?? 1;
      const next = Math.max(0, before - damage / 100);
      target.health = next;
      const dead = next <= 0;
      broadcastToViewers(peer.room, peer, {
        t: 'stab',
        from: peer.id,
        to: target.id,
        part,
        damage,
        dead,
      });
      if (dead) target.health = 1; // they respawn with a full bar
      return;
    }

    if (message.t === 'chat' && peer.room) {
      const text = sanitizeChat(message.text);
      if (!text) return;
      if (!mayChat(peer, Date.now())) {
        peer.send({ t: 'chat-slow' });
        return;
      }
      // Everybody who can see the speaker hears it — the same rule that decides
      // who can see whom, so people sharing an address do not suddenly become
      // each other's pen pals.
      broadcastToViewers(peer.room, peer, {
        t: 'chat',
        from: peer.id,
        name: peer.user.name,
        text,
      });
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
    carState: carStateWithPeer(peer),
    inventory: peer.inventory ?? null,
  });
}

/**
 * The car record as it should be saved. While the walker is sitting in the car
 * its spot *is* the walker's spot, and the walker's numbers are the ones that
 * arrive eight times a second — so the car is not left behind at wherever it
 * was up to a second ago on the way to the verge of the road.
 */
function carStateWithPeer(peer) {
  const state = peer.carState;
  if (!state || typeof state !== 'object') return null;
  if (!state.driving) return state;
  return { ...state, x: peer.x, y: peer.y, z: peer.z, yaw: peer.yaw };
}

function leave(peer) {
  const room = peer.room;
  if (!room) return;
  // Save before the peer leaves the room: after this point the position it
  // was reporting has nowhere to live.
  remember(peer);
  // A pending teleport dies with the connection that asked for it, and the
  // person who was being asked is told so the prompt does not stay on screen.
  const waiting = peer.askTo;
  if (waiting !== null && waiting !== undefined) {
    const target = peerInRoom(room, waiting);
    target?.send({ t: 'tp-cancel', from: peer.id, reason: 'left' });
  }
  clearTeleport(peer);
  for (const requesterId of peer.pendingFrom ?? []) {
    const requester = peerInRoom(room, requesterId);
    if (!requester) continue;
    clearTeleport(requester);
    requester.send({ t: 'tp-cancel', from: peer.id, reason: 'left' });
  }
  peer.pendingFrom?.clear();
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
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/skin/')) {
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

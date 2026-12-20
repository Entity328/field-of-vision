// Who does the server think is knocking?
//
//   node scripts/iptest.mjs
//
// Behind a tunnel (frp / ngrok / cloudflared) every request arrives from
// 127.0.0.1, so the side menu used to show 127.0.0.1 for everybody — and the
// "same address cannot see each other" rule then hid every player from every
// other player. The fix reads X-Forwarded-For, but only from a proxy it trusts:
// otherwise a client could forge the header to escape both that rule and the
// login rate limiter.
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { networkInterfaces } from 'node:os';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSocket } from './wsclient.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = path.join('/tmp', `wf-ip-${process.pid}.db`);
const port = 5100 + (process.pid % 90);
const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};

const child = spawn(process.execPath, ['server/index.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(port), WF_DB: db },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stderr.on('data', (d) => process.stderr.write(d));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function ask(host, headers = {}, pathname = '/api/me') {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ port, host, path: pathname, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* ignore */ }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// A LAN address of this machine, which is *not* loopback: a request from there
// must not be allowed to claim an X-Forwarded-For of its own choosing.
const lan = Object.values(networkInterfaces())
  .flat()
  .find((net) => net && net.family === 'IPv4' && !net.internal)?.address;

try {
  await wait(1200);

  // Signed-in only: /api/me answers with an address when there is an account.
  const name = `ip_${randomBytes(3).toString('hex')}`;
  const reg = await new Promise((resolve, reject) => {
    const payload = JSON.stringify({ username: name, password: 'a-long-enough-password' });
    const req = httpRequest(
      { port, host: '127.0.0.1', path: '/api/register', method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } },
      (res) => {
        let text = '';
        res.on('data', (c) => { text += c; });
        res.on('end', () => resolve({
          json: JSON.parse(text || '{}'),
          cookie: String([].concat(res.headers['set-cookie'] ?? []).join(';')).split(';')[0],
        }));
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
  const cookie = reg.cookie;

  const plain = await ask('127.0.0.1', { cookie });
  ok('直连没有转发头时就是 127.0.0.1', plain.json?.ip === '127.0.0.1', plain.json?.ip);

  const tunneled = await ask('127.0.0.1', { cookie, 'x-forwarded-for': '203.0.113.9' });
  ok('受信代理转发后显示真实地址', tunneled.json?.ip === '203.0.113.9', tunneled.json?.ip);

  const realIp = await ask('127.0.0.1', { cookie, 'x-real-ip': '198.51.100.7' });
  ok('只有 X-Real-IP 时也认', realIp.json?.ip === '198.51.100.7', realIp.json?.ip);

  // The rightmost entry is the one our own proxy wrote, so it is the hop that
  // actually reached us; the entries to its left are claims we cannot check.
  const multi = await ask('127.0.0.1', { cookie, 'x-forwarded-for': '203.0.113.9, 10.0.0.1' });
  ok('多级链路取最右一跳（我们代理看到的来源）', multi.json?.ip === '10.0.0.1', multi.json?.ip);

  const chained = await ask('127.0.0.1', { cookie, 'x-forwarded-for': '203.0.113.9, 127.0.0.1' });
  ok('最右一跳本身是受信代理时继续往左找', chained.json?.ip === '203.0.113.9', chained.json?.ip);

  const mapped = await ask('127.0.0.1', { cookie, 'x-forwarded-for': '::ffff:192.0.2.44' });
  ok('IPv4-mapped IPv6 被折回 IPv4', mapped.json?.ip === '192.0.2.44', mapped.json?.ip);

  // The visibility rule depends on this address: two people on the same one are
  // invisible to each other. Behind a tunnel everybody used to share
  // 127.0.0.1, so nobody could see anybody — this is the half of the bug that
  // actually breaks the game.
  const mkAccount = async (label) => {
    const who = `vis_${label}_${randomBytes(2).toString('hex')}`;
    const result = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({ username: who, password: 'a-long-enough-password' });
      const req = httpRequest(
        { port, host: '127.0.0.1', path: '/api/register', method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } },
        (res) => {
          let text = '';
          res.on('data', (c) => { text += c; });
          res.on('end', () => resolve(String([].concat(res.headers['set-cookie'] ?? []).join(';')).split(';')[0]));
        },
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
    return result;
  };

  const SEED = '19470613';
  const cookieA = await mkAccount('a');
  const cookieB = await mkAccount('b');
  const cookieC = await mkAccount('c');

  const a = await openSocket({ port, cookie: cookieA, headers: { 'x-forwarded-for': '203.0.113.10' } });
  a.send({ t: 'join', seed: SEED });
  await a.next((m) => m.t === 'welcome');

  const b = await openSocket({ port, cookie: cookieB, headers: { 'x-forwarded-for': '203.0.113.11' } });
  b.send({ t: 'join', seed: SEED });
  const bWelcome = await b.next((m) => m.t === 'welcome');
  b.id = bWelcome.id;
  const stateB = await b.next((m) => m.t === 'state' && m.players?.length > 0);
  ok('穿透后不同真实地址的人互相可见', stateB.players.length >= 1, `B 看到 ${stateB.players.length} 人`);

  const c = await openSocket({ port, cookie: cookieC, headers: { 'x-forwarded-for': '203.0.113.10' } });
  c.send({ t: 'join', seed: SEED });
  const cWelcome = await c.next((m) => m.t === 'welcome');
  c.id = cWelcome.id;
  // C is a different account on the same IP as A. Visibility is no longer gated
  // on the address, so A must see both B and C — only the account is identity.
  a.clear();
  const aState = await a.next((m) => m.t === 'state');
  const seen = aState.players.map((p) => p.id);
  const hasB = seen.includes(b.id);
  const hasC = seen.includes(c.id);
  ok(
    '同一地址的不同账号互相可见',
    seen.length === 2 && hasB && hasC,
    `A 看到 ${aState.players.length} 人：${seen.join(',')}（应 B=${b.id}、C=${c.id}）`,
  );

  a.close();
  b.close();
  c.close();

  // Login throttling used to be keyed on the socket address too, so behind a
  // tunnel every visitor in the world shared one bucket of twenty attempts.
  // A fresh name every time: the per-*name* lockout (8 failures) is a separate
  // mechanism and would mask the per-address bucket this test is about.
  let attemptNo = 0;
  const attempt = (xff) =>
    new Promise((resolve, reject) => {
      attemptNo += 1;
      const payload = JSON.stringify({ username: `nobody_${attemptNo}`, password: 'wrong-password' });
      const req = httpRequest(
        { port, host: '127.0.0.1', path: '/api/login', method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload),
            'x-forwarded-for': xff } },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        },
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });

  const statuses = [];
  for (let i = 0; i < 21; i += 1) statuses.push(await attempt('198.51.100.1'));
  ok('同一真实地址第 21 次被限流', statuses[19] !== 429 && statuses[20] === 429,
    `前 20 次 ${[...new Set(statuses.slice(0, 20))].join('/')}，第 21 次 ${statuses[20]}`);
  const otherVisitor = await attempt('198.51.100.2');
  ok('换一个真实地址另有配额', otherVisitor !== 429, String(otherVisitor));

  // An opaque TCP tunnel: loopback socket, public Host, no forwarding header.
  // The address is genuinely unknown, so the answer must be null (the HUD says
  // 内网穿透) rather than a 127.0.0.1 that hides every player from every other.
  const tunnel = await ask('127.0.0.1', { cookie, host: 'abcd.example-tunnel.net' });
  ok('不透明 TCP 穿透：地址标记为未知', tunnel.json?.ip === null, JSON.stringify(tunnel.json?.ip));

  const honest = await ask('127.0.0.1', { cookie, host: `127.0.0.1:${port}` });
  ok('本机直连仍然报告 127.0.0.1', honest.json?.ip === '127.0.0.1', honest.json?.ip);

  // Two players behind the same opaque tunnel must still see each other: with
  // an unknown address there is no evidence they share a network, and treating
  // them as "same IP" would leave everyone alone in a multiplayer county.
  const tunnelHost = { host: 'abcd.example-tunnel.net' };
  const ta = await openSocket({ port, cookie: await mkAccount('ta'), headers: tunnelHost });
  ta.send({ t: 'join', seed: SEED });
  await ta.next((m) => m.t === 'welcome');
  const tb = await openSocket({ port, cookie: await mkAccount('tb'), headers: tunnelHost });
  tb.send({ t: 'join', seed: SEED });
  await tb.next((m) => m.t === 'welcome');
  ta.clear();
  const tunnelState = await ta.next((m) => m.t === 'state');
  ok('同一穿透下的两名玩家互相可见', tunnelState.players.length === 1, `看到 ${tunnelState.players.length} 人`);
  ta.close();
  tb.close();

  if (lan) {
    const spoof = await ask(lan, { cookie, 'x-forwarded-for': '203.0.113.9' });
    ok('非受信来源伪造 XFF 被忽略', spoof.json?.ip === lan, `${spoof.json?.ip}（真实来源 ${lan}）`);
  } else {
    console.log('· 没有非回环地址可用，跳过伪造测试');
  }

  console.log(`\n端口 ${port}，库 ${path.basename(db)}`);
} catch (error) {
  console.error('测试异常：', error.message);
  fail.push('exception');
} finally {
  child.kill('SIGTERM');
  await wait(300);
  for (const suffix of ['', '-wal', '-shm']) {
    try { rmSync(`${db}${suffix}`, { force: true }); } catch { /* ignore */ }
  }
}

console.log(fail.length ? `\n失败 ${fail.length} 项：${fail.join('、')}` : '\n全部通过');
process.exit(fail.length ? 1 : 0);

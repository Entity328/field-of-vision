// End-to-end check for the TLS build: start the real server on a scratch port
// with a scratch database, then talk to it the way a browser would.
//
//   node scripts/tlstest.mjs
//
// Asserts: TLS 1.3, the hybrid post-quantum group is actually negotiated, the
// session cookie carries Secure, the API answers, and the WebSocket upgrade
// works over the encrypted connection.
import { spawn } from 'node:child_process';
import { request as httpsRequest } from 'node:https';
import { connect as tlsConnect } from 'node:tls';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cert = path.join(root, 'server', 'certs', 'cert.pem');
const key = path.join(root, 'server', 'certs', 'key.pem');
const db = path.join('/tmp', `wf-tlstest-${process.pid}.db`);
const port = 4400 + (process.pid % 200);

const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};

const child = spawn(process.execPath, ['server/index.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(port), WF_DB: db, WF_TLS_CERT: cert, WF_TLS_KEY: key },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let banner = '';
child.stdout.on('data', (d) => { banner += d.toString(); });
child.stderr.on('data', (d) => { banner += d.toString(); });

const waitForPort = () =>
  new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const socket = tlsConnect({ port, host: '127.0.0.1', rejectUnauthorized: false }, () => {
        socket.end();
        resolve();
      });
      socket.on('error', () => {
        if (Date.now() - started > 15000) reject(new Error(`server never came up:\n${banner}`));
        else setTimeout(tick, 120);
      });
    };
    tick();
  });

/** One HTTPS request over a connection whose negotiated group we can inspect. */
function httpsJson(pathname, { method = 'GET', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(JSON.stringify(body));
    const req = httpsRequest(
      {
        port,
        host: '127.0.0.1',
        path: pathname,
        method,
        rejectUnauthorized: false,
        headers: payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {},
      },
      (res) => {
        let text = '';
        res.on('data', (c) => { text += c; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(text); } catch { /* not json */ }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            json,
            group: req.socket.getEphemeralKeyInfo?.(),
            protocol: req.socket.getProtocol?.(),
          });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

try {
  await waitForPort();

  const me = await httpsJson('/api/me');
  ok('HTTPS 提供页面与 API', me.status === 200, `status ${me.status}`);
  ok('协议是 TLS 1.3', me.protocol === 'TLSv1.3', me.protocol);
  ok(
    '后量子混合组已协商（X25519MLKEM768）',
    me.group?.name === 'X25519MLKEM768',
    JSON.stringify(me.group),
  );

  const name = `pq_${randomBytes(4).toString('hex')}`;
  const reg = await httpsJson('/api/register', {
    method: 'POST',
    body: { username: name, password: 'a-long-enough-password' },
  });
  ok('注册成功', reg.status === 201, `status ${reg.status} ${JSON.stringify(reg.json)}`);
  const cookie = [].concat(reg.headers['set-cookie'] ?? []).join(';');
  ok('会话 cookie 带 Secure', /;\s*Secure/i.test(cookie), cookie.replace(/wf_session=[^;]+/, 'wf_session=<省略>'));
  ok('会话 cookie 仍是 HttpOnly', /HttpOnly/i.test(cookie));

  // The cookie has to survive the round trip: ask who we are with it.
  const who = await new Promise((resolve, reject) => {
    const req = httpsRequest(
      { port, host: '127.0.0.1', path: '/api/me', rejectUnauthorized: false, headers: { cookie } },
      (res) => {
        let t = '';
        res.on('data', (c) => { t += c; });
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(t) }));
      },
    );
    req.on('error', reject);
    req.end();
  });
  ok('带 cookie 能认出账号', who.json?.signedIn === true && who.json?.name === name, JSON.stringify(who.json));

  // WebSocket upgrade over TLS: the multiplayer socket must come up encrypted.
  const ws = await new Promise((resolve, reject) => {
    const socket = tlsConnect({ port, host: '127.0.0.1', rejectUnauthorized: false }, () => {
      socket.write(
        `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n` +
          `Cookie: ${cookie.split(';')[0]}\r\n\r\n`,
      );
    });
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('latin1');
      if (buf.includes('\r\n\r\n')) {
        const status = buf.split('\r\n')[0];
        const group = socket.getEphemeralKeyInfo?.();
        socket.destroy();
        resolve({ status, group });
      }
    });
    socket.on('error', reject);
    setTimeout(() => reject(new Error('ws upgrade timeout')), 8000);
  });
  ok('WebSocket 在 TLS 上完成升级', /101/.test(ws.status), ws.status);
  ok('WebSocket 连接也是后量子混合组', ws.group?.name === 'X25519MLKEM768', JSON.stringify(ws.group));

  console.log(`\n服务器启动输出：\n${banner.trim().split('\n').map((l) => `  ${l}`).join('\n')}`);
} catch (error) {
  console.error('测试异常：', error.message);
  fail.push('exception');
} finally {
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  for (const suffix of ['', '-wal', '-shm']) {
    try { rmSync(`${db}${suffix}`, { force: true }); } catch { /* ignore */ }
  }
}

console.log(fail.length ? `\n失败 ${fail.length} 项：${fail.join('、')}` : '\n全部通过');
process.exit(fail.length ? 1 : 0);

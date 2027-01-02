// End-to-end check for the resume point: where an account leaves a county, and
// whether signing back in finds it again.
//
//   node scripts/resumetest.mjs
//
// Starts the real server on a scratch port and database, walks a socket to a
// known spot, drops it exactly the way a closed tab does, then asks the API what
// it remembers and opens a second socket to prove the round trip survives.
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSocket } from './wsclient.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = path.join('/tmp', `wf-resume-${process.pid}.db`);
const port = 4900 + (process.pid % 90);
const SEED = '19470613';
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
let banner = '';
child.stdout.on('data', (d) => { banner += d.toString(); });
child.stderr.on('data', (d) => { banner += d.toString(); });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function api(pathname, { method = 'GET', body = null, cookie = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(JSON.stringify(body));
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (payload) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = payload.length;
    }
    const req = httpRequest({ port, host: '127.0.0.1', path: pathname, method, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const WHERE = { x: 137.25, y: 3.5, z: -412.75, yaw: 1.234 };

try {
  await wait(1200);

  const name = `walk_${randomBytes(3).toString('hex')}`;
  const reg = await api('/api/register', {
    method: 'POST',
    body: { username: name, password: 'a-long-enough-password', seed: SEED },
  });
  ok('注册成功', reg.status === 201, `status ${reg.status}`);
  ok('新账号没有续玩点', reg.json?.resume === null, JSON.stringify(reg.json?.resume ?? null));
  const cookie = String([].concat(reg.headers['set-cookie'] ?? []).join(';')).split(';')[0];

  // Walk, then drop the socket the way a closed tab does.
  const first = await openSocket({ port, cookie });
  first.send({ t: 'join', seed: SEED });
  await wait(150);
  first.send({ t: 'pos', ...WHERE, car: false });
  await wait(150);
  first.close();
  await wait(400);

  const me = await api(`/api/me?seed=${SEED}`, { cookie });
  ok('下线后 /api/me 带回续玩点', Boolean(me.json?.resume), JSON.stringify(me.json?.resume));
  // Positions are relayed at centimetre precision, so 1.234 comes back as 1.23.
  const near = (a, b) => Number.isFinite(a) && Math.abs(a - b) < 0.01;
  ok(
    '坐标与下线时一致（±1 cm）',
    near(me.json?.resume?.x, WHERE.x) && near(me.json?.resume?.z, WHERE.z) && near(me.json?.resume?.yaw, WHERE.yaw),
    `x=${me.json?.resume?.x} z=${me.json?.resume?.z} yaw=${me.json?.resume?.yaw}`,
  );
  ok('续玩点记录了种子', String(me.json?.resume?.seed) === SEED, String(me.json?.resume?.seed));

  const otherSeed = await api('/api/me?seed=42', { cookie });
  ok('换一个种子就没有续玩点', otherSeed.json?.resume === null, JSON.stringify(otherSeed.json?.resume ?? null));

  // Sign in again (as the door does) and check the answer.
  const again = await api('/api/login', {
    method: 'POST',
    body: { username: name, password: 'a-long-enough-password', seed: SEED },
  });
  ok('重新登录带回续玩点', again.json?.resume?.x === WHERE.x, JSON.stringify(again.json?.resume));

  // A second walk to a new spot must overwrite, not pile up.
  const second = await openSocket({ port, cookie });
  second.send({ t: 'join', seed: SEED });
  await wait(150);
  second.send({ t: 'pos', x: 10, y: 1, z: 900.5, yaw: 0, car: true });
  await wait(150);
  second.close();
  await wait(400);
  const third = await api(`/api/me?seed=${SEED}`, { cookie });
  ok('再次下线会覆盖旧位置', third.json?.resume?.z === 900.5, JSON.stringify(third.json?.resume));

  console.log(`\n服务器启动输出：\n  ${banner.trim().split('\n').join('\n  ')}`);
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

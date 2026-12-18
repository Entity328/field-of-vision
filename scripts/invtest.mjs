// The inventory lives in the account's position record: it survives a
// disconnect, a new login and a new socket, and the server refuses a bag that
// does not fit the twenty kilograms.
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSocket } from './wsclient.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = path.join('/tmp', `wf-inv-${process.pid}.db`);
const port = 6200 + (process.pid % 90);
const SEED = '19470613';
const fail = [];
const ok = (l, pass, d = '') => { console.log(`${pass ? '✓' : '✗'} ${l}${d ? ` — ${d}` : ''}`); if (!pass) fail.push(l); };

const child = spawn(process.execPath, ['server/index.mjs'], {
  cwd: root, env: { ...process.env, PORT: String(port), WF_DB: db }, stdio: ['ignore', 'pipe', 'pipe'],
});
child.stderr.on('data', (d) => process.stderr.write(d));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function call(method, pathname, { body = null, cookie = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(JSON.stringify(body));
    const headers = { ...(cookie ? { cookie } : {}) };
    if (payload) { headers['content-type'] = 'application/json'; headers['content-length'] = payload.length; }
    const req = httpRequest({ port, host: '127.0.0.1', path: pathname, method, headers }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString() || '{}') }));
    });
    req.on('error', reject); if (payload) req.write(payload); req.end();
  });
}

try {
  await wait(1200);
  const name = `inv_${randomBytes(2).toString('hex')}`;
  const reg = await call('POST', '/api/register', { body: { username: name, password: 'a-long-enough-password', seed: SEED } });
  const cookie = [].concat(reg.json?.setCookie ?? [])?.length ? null : null;
  // Registration sets the cookie in a header we need raw for; use login instead.
  const login = await new Promise((resolve, reject) => {
    const payload = JSON.stringify({ username: name, password: 'a-long-enough-password', seed: SEED });
    const req = httpRequest({ port, host: '127.0.0.1', path: '/api/login', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } }, (res) => {
      res.on('data', () => {});
      res.on('end', () => resolve(String([].concat(res.headers['set-cookie'] ?? []).join(';')).split(';')[0]));
    });
    req.on('error', reject); req.write(payload); req.end();
  });
  const jar = login;

  ok('新账号的背包是空的', (await call('GET', `/api/me?seed=${SEED}`, { cookie: jar })).json?.resume === null);

  const s = await openSocket({ port, cookie: jar });
  s.send({ t: 'join', seed: SEED });
  await s.next((m) => m.t === 'welcome');
  await wait(150);
  s.send({ t: 'pos', x: 10, y: 1, z: 20, yaw: 0, car: 0, inventory: { barrel_empty: 2, barrel_full: 1 } });
  await wait(200);
  s.close();
  await wait(400);

  const me = await call('GET', `/api/me?seed=${SEED}`, { cookie: jar });
  ok('断线后背包还在', JSON.stringify(me.json?.resume?.inventory) === '{"barrel_empty":2,"barrel_full":1}', JSON.stringify(me.json?.resume?.inventory));

  // Sign in again on a new socket: the bag is still there, and a new one can
  // pick it up from the resume payload.
  const s2 = await openSocket({ port, cookie: jar });
  s2.send({ t: 'join', seed: SEED });
  await s2.next((m) => m.t === 'welcome');
  await wait(150);
  s2.send({ t: 'pos', x: 10, y: 1, z: 20, yaw: 0, car: 0, inventory: { barrel_empty: 4 } });
  await wait(200);
  s2.close();
  await wait(400);
  const me2 = await call('GET', `/api/me?seed=${SEED}`, { cookie: jar });
  ok('换成 4 个空桶也被记住', JSON.stringify(me2.json?.resume?.inventory) === '{"barrel_empty":4}', JSON.stringify(me2.json?.resume?.inventory));

  // Over the cap: refused, and the old bag stays (COALESCE keeps the row).
  const s3 = await openSocket({ port, cookie: jar });
  s3.send({ t: 'join', seed: SEED });
  await s3.next((m) => m.t === 'welcome');
  await wait(150);
  s3.send({ t: 'pos', x: 10, y: 1, z: 20, yaw: 0, car: 0, inventory: { barrel_full: 9, barrel_empty: 9 } });
  await wait(200);
  s3.close();
  await wait(400);
  const me3 = await call('GET', `/api/me?seed=${SEED}`, { cookie: jar });
  ok('超重背包不被接受，旧背包保留', JSON.stringify(me3.json?.resume?.inventory) === '{"barrel_empty":4}', JSON.stringify(me3.json?.resume?.inventory));

  // An empty bag is a real value: it must be written, not treated as silence.
  const s4 = await openSocket({ port, cookie: jar });
  s4.send({ t: 'join', seed: SEED });
  await s4.next((m) => m.t === 'welcome');
  await wait(150);
  s4.send({ t: 'pos', x: 10, y: 1, z: 20, yaw: 0, car: 0, inventory: { barrel_empty: 0, barrel_full: 0 } });
  await wait(200);
  s4.close();
  await wait(400);
  const me4 = await call('GET', `/api/me?seed=${SEED}`, { cookie: jar });
  ok('空背包能清空记录', JSON.stringify(me4.json?.resume?.inventory) === '{}', JSON.stringify(me4.json?.resume?.inventory));
} catch (error) {
  console.error('测试异常：', error.message);
  fail.push('exception');
} finally {
  child.kill('SIGTERM');
  await wait(300);
  for (const suffix of ['', '-wal', '-shm']) { try { rmSync(`${db}${suffix}`, { force: true }); } catch {} }
}

console.log(fail.length ? `\n失败 ${fail.length} 项：${fail.join('、')}` : '\n全部通过');
process.exit(fail.length ? 1 : 0);

// End-to-end check for "may I come to you?".
//
//   node scripts/teleporttest.mjs
//
// Two real sockets in the same county: A asks, B is prompted, B agrees, A gets
// B's position. Then the ways it must NOT work: asking yourself, asking
// somebody who cannot see you, asking too often, and letting a request expire.
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSocket } from './wsclient.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = path.join('/tmp', `wf-tp-${process.pid}.db`);
const port = 5800 + (process.pid % 90);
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
child.stderr.on('data', (d) => process.stderr.write(d));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function register(name) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ username: name, password: 'a-long-enough-password', seed: SEED });
    const req = httpRequest(
      { port, host: '127.0.0.1', path: '/api/register', method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } },
      (res) => {
        res.on('data', () => {});
        res.on('end', () => resolve(String([].concat(res.headers['set-cookie'] ?? []).join(';')).split(';')[0]));
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function walker(label, ip, position) {
  const cookie = await register(`tp_${label}_${randomBytes(2).toString('hex')}`);
  const socket = await openSocket({ port, cookie, headers: { 'x-forwarded-for': ip } });
  socket.send({ t: 'join', seed: SEED });
  const welcome = await socket.next((m) => m.t === 'welcome');
  if (position) {
    socket.send({ t: 'pos', ...position, car: false });
    await wait(120);
  }
  return { label, socket, id: welcome.id, name: welcome.name };
}

try {
  await wait(1200);

  const a = await walker('a', '203.0.113.10', { x: 11, y: 1.5, z: 22, yaw: 0.5 });
  const b = await walker('b', '203.0.113.11', { x: 137.25, y: 3.5, z: -412.75, yaw: 1.234 });

  // --- the happy path -------------------------------------------------------
  a.socket.send({ t: 'tp-ask', to: b.id });
  const request = await b.socket.next((m) => m.t === 'tp-request');
  ok('B 收到请求', request.from === a.id, `from=${request.from} name=${request.name}`);

  b.socket.send({ t: 'tp-reply', to: a.id, accept: true });
  const answer = await a.socket.next((m) => m.t === 'tp-answer');
  ok('A 收到同意', answer.accept === true, JSON.stringify(answer).slice(0, 90));
  ok(
    'A 拿到 B 的坐标',
    Math.abs(answer.x - 137.25) < 0.02 && Math.abs(answer.z + 412.75) < 0.02,
    `x=${answer.x} z=${answer.z}`,
  );
  ok('同时带回朝向', Math.abs(answer.yaw - 1.234) < 0.01, `yaw=${answer.yaw}`);

  // --- asking yourself ------------------------------------------------------
  a.socket.clear();
  a.socket.send({ t: 'tp-ask', to: a.id });
  const self = await a.socket.next((m) => m.t === 'tp-answer');
  ok('不能申请传送到自己', self.accept === false && self.reason === 'self', `reason=${self.reason}`);

  // --- cooldown -------------------------------------------------------------
  a.socket.clear();
  a.socket.send({ t: 'tp-ask', to: b.id });
  const tooSoon = await a.socket.next((m) => m.t === 'tp-answer');
  ok('冷却期内再次申请被拒', tooSoon.accept === false && tooSoon.reason === 'wait', `reason=${tooSoon.reason}`);

  // --- refusing -------------------------------------------------------------
  await wait(5100);
  a.socket.clear();
  a.socket.send({ t: 'tp-ask', to: b.id });
  await b.socket.next((m) => m.t === 'tp-request');
  b.socket.send({ t: 'tp-reply', to: a.id, accept: false });
  const refused = await a.socket.next((m) => m.t === 'tp-answer');
  ok('拒绝时不带坐标', refused.accept === false && refused.x === undefined, JSON.stringify(refused).slice(0, 80));

  // --- different accounts on the same IP can see and reach each other ------
  // Visibility (and so teleport) used to be gated on public IP; now only the
  // account is the identity, so two accounts behind one address are two people.
  // Clear the teleport cooldown A still has from the refusing block above.
  await wait(5100);
  const c = await walker('c', '203.0.113.10', null); // same IP as A, different account
  a.socket.clear();
  c.socket.clear();
  a.socket.send({ t: 'tp-ask', to: c.id });
  await c.socket.next((m) => m.t === 'tp-request');
  c.socket.send({ t: 'tp-reply', to: a.id, accept: true });
  const shared = await a.socket.next((m) => m.t === 'tp-answer');
  ok('同一 IP 的不同账号能互相传送', shared.accept === true, JSON.stringify(shared).slice(0, 80));

  // --- unknown target -------------------------------------------------------
  a.socket.clear();
  a.socket.send({ t: 'tp-ask', to: 999999 });
  const gone = await a.socket.next((m) => m.t === 'tp-answer');
  ok('目标不存在时立即失败', gone.accept === false && gone.reason === 'gone', `reason=${gone.reason}`);

  // --- the requester leaving cancels the prompt ----------------------------
  await wait(5100);
  const d = await walker('d', '203.0.113.12', null);
  d.socket.send({ t: 'tp-ask', to: b.id });
  await b.socket.next((m) => m.t === 'tp-request');
  b.socket.clear();
  d.socket.close();
  const cancel = await b.socket.next((m) => m.t === 'tp-cancel');
  ok('申请人离线时提示被撤回', cancel.from === d.id, `reason=${cancel.reason}`);

  a.socket.close();
  b.socket.close();
  c.socket.close();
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

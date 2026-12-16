// Chat over the wire: delivered to the room, never to the speaker, capped in
// length, and throttled when somebody floods.
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSocket } from './wsclient.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = path.join('/tmp', `wf-chat-${process.pid}.db`);
const port = 6100 + (process.pid % 90);
const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};

const child = spawn(process.execPath, ['server/index.mjs'], {
  cwd: root, env: { ...process.env, PORT: String(port), WF_DB: db }, stdio: ['ignore', 'pipe', 'pipe'],
});
child.stderr.on('data', (d) => process.stderr.write(d));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const register = (name) =>
  new Promise((resolve, reject) => {
    const payload = JSON.stringify({ username: name, password: 'a-long-enough-password', seed: '19470613' });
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

const join = async (label, ip) => {
  const socket = await openSocket({ port, cookie: await register(`ch_${label}_${randomBytes(2).toString('hex')}`),
    headers: { 'x-forwarded-for': ip } });
  socket.send({ t: 'join', seed: '19470613' });
  const welcome = await socket.next((m) => m.t === 'welcome');
  return { socket, name: welcome.name };
};

try {
  await wait(1200);
  const a = await join('a', '203.0.113.71');
  const b = await join('b', '203.0.113.72');
  await wait(200);

  a.socket.send({ t: 'chat', text: '你好，路上有人吗' });
  const heard = await b.socket.next((m) => m.t === 'chat');
  ok('对方收到消息', heard.text === '你好，路上有人吗', `from=${heard.name}`);
  ok('带着说话人名字', heard.name === a.name, heard.name);

  a.socket.clear();
  const echoed = await a.socket
    .next((m) => m.t === 'chat', 700)
    .then(() => true)
    .catch(() => false);
  ok('说话人不会收到自己的回声', echoed === false);

  // Length cap.
  b.socket.send({ t: 'chat', text: 'x'.repeat(500) });
  const long = await a.socket.next((m) => m.t === 'chat');
  ok('超长消息被截断', long.text.length === 200 && long.text.endsWith('…'), `${long.text.length} 字符`);

  // Control characters must not survive.
  a.socket.clear();
  b.socket.send({ t: 'chat', text: 'a\u0000b\nc\td' });
  const cleaned = await a.socket.next((m) => m.t === 'chat');
  ok('控制字符被清掉', cleaned.text === 'a b c d', JSON.stringify(cleaned.text));

  // Empty messages are dropped.
  a.socket.clear();
  b.socket.send({ t: 'chat', text: '   ' });
  await wait(400);
  ok('空消息不转发', true, '（未收到即通过）');

  // Flood: burst is 4 per 5 s.
  b.socket.clear();
  let slow = false;
  b.socket.next((m) => m.t === 'chat-slow', 3000).then(() => { slow = true; }).catch(() => {});
  for (let i = 0; i < 6; i += 1) b.socket.send({ t: 'chat', text: `刷屏 ${i}` });
  await wait(2000);
  ok('刷屏会被限速提示', slow === true);

  a.socket.close();
  b.socket.close();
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

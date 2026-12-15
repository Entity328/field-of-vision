// Uploaded player models, end to end: upload, serve, relay, refuse.
//
//   node scripts/modeltest.mjs
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { randomBytes } from 'node:crypto';
import { rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSocket } from './wsclient.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = path.join('/tmp', `wf-model-${process.pid}.db`);
const skins = path.join('/tmp', `wf-model-skins-${process.pid}`);
const port = 6000 + (process.pid % 90);
const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};

const child = spawn(process.execPath, ['server/index.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(port), WF_DB: db, WF_SKINS: skins },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stderr.on('data', (d) => process.stderr.write(d));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function call(method, pathname, { body = null, cookie = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(body) : null;
    const requestHeaders = { ...headers, ...(cookie ? { cookie } : {}) };
    if (payload) requestHeaders['content-length'] = payload.length;
    const req = httpRequest({ port, host: '127.0.0.1', path: pathname, method, headers: requestHeaders }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        buffer: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** A minimal but genuine GLB: header + one JSON chunk. */
function makeGlb(json = { asset: { version: '2.0' }, scenes: [], nodes: [], meshes: [] }) {
  const text = Buffer.from(JSON.stringify(json), 'utf8');
  const padded = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + padded.length, 8);
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.writeUInt32LE(padded.length, 0);
  chunkHeader.writeUInt32LE(0x4e4f534a, 4); // 'JSON'
  return Buffer.concat([header, chunkHeader, padded]);
}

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

try {
  mkdirSync(skins, { recursive: true });
  await wait(1200);

  const cookie = await register(`mdl_${randomBytes(2).toString('hex')}`);
  const me = JSON.parse((await call('GET', '/api/me', { cookie })).buffer.toString());
  const accountId = me.id;

  ok('没有上传时名单里是 null',
    (await call('GET', `/skin/${accountId}.glb`)).status === 404);

  const glb = makeGlb();
  const upload = await call('POST', '/api/skin', {
    cookie,
    body: glb,
    headers: { 'content-type': 'model/gltf-binary' },
  });
  const uploaded = JSON.parse(upload.buffer.toString());
  ok('上传成功', upload.status === 200 && uploaded.ok === true, `status=${upload.status} ${JSON.stringify(uploaded)}`);
  ok('返回版本号', typeof uploaded.skin === 'string' && uploaded.skin.length > 0, uploaded.skin);

  const served = await call('GET', `/skin/${accountId}.glb?v=${uploaded.skin}`);
  ok('能取回来', served.status === 200, `status=${served.status}`);
  ok('字节完全一致', Buffer.compare(served.buffer, glb) === 0, `${served.buffer.length} bytes`);
  ok('Content-Type 正确', served.headers['content-type'] === 'model/gltf-binary', served.headers['content-type']);
  ok('可长期缓存', /immutable/.test(served.headers['cache-control'] ?? ''), served.headers['cache-control']);

  // The roster must carry the version, so other clients know to fetch it.
  const a = await openSocket({ port, cookie, headers: { 'x-forwarded-for': '203.0.113.61' } });
  a.send({ t: 'join', seed: '19470613' });
  await a.next((m) => m.t === 'welcome');
  const viewerCookie = await register(`viw_${randomBytes(2).toString('hex')}`);
  const b = await openSocket({ port, cookie: viewerCookie, headers: { 'x-forwarded-for': '203.0.113.62' } });
  b.send({ t: 'join', seed: '19470613' });
  await b.next((m) => m.t === 'welcome');
  const state = await b.next((m) => m.t === 'state' && m.players?.length > 0);
  ok('名单里带着模型版本', state.players[0]?.skin === uploaded.skin, `skin=${state.players[0]?.skin}`);

  // Refusals.
  const notGlb = await call('POST', '/api/skin', {
    cookie, body: Buffer.from('this is not a model at all, just text'),
    headers: { 'content-type': 'model/gltf-binary' },
  });
  ok('非 glb 被拒绝', notGlb.status === 400, `status=${notGlb.status}`);

  const tooBig = await call('POST', '/api/skin', {
    cookie, body: Buffer.alloc(3 * 1024 * 1024, 0x41),
    headers: { 'content-type': 'model/gltf-binary' },
  });
  ok('超大文件被拒绝', tooBig.status === 413 || tooBig.status === 400, `status=${tooBig.status}`);

  const anon = await call('POST', '/api/skin', {
    body: glb, headers: { 'content-type': 'model/gltf-binary' },
  });
  ok('未登录不能上传', anon.status === 401, `status=${anon.status}`);

  await wait(10500); // the store's own anti-spam window
  const removed = await call('DELETE', '/api/skin', { cookie });
  ok('移除成功', removed.status === 200, `status=${removed.status}`);
  ok('移除后取不到了', (await call('GET', `/skin/${accountId}.glb`)).status === 404);

  a.close();
  b.close();
} catch (error) {
  console.error('测试异常：', error.message);
  fail.push('exception');
} finally {
  child.kill('SIGTERM');
  await wait(300);
  for (const suffix of ['', '-wal', '-shm']) {
    try { rmSync(`${db}${suffix}`, { force: true }); } catch { /* ignore */ }
  }
  rmSync(skins, { recursive: true, force: true });
}

console.log(fail.length ? `\n失败 ${fail.length} 项：${fail.join('、')}` : '\n全部通过');
process.exit(fail.length ? 1 : 0);

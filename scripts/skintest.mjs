// Every skin must actually build, stand on the ground and be roughly the size
// it claims. This is the check a third-party skin should run on itself.
import { installDom } from './softlib.mjs';
installDom();
const THREE = await import('three');
const { listSkins, buildSkin, hasSkin, DEFAULT_SKIN_ID, registerSkin } = await import(
  '../src/world/skins/index.js'
);

const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};

const skins = listSkins();
ok('注册表里有皮肤', skins.length >= 3, skins.map((s) => `${s.id}(${s.name})`).join('、'));

for (const skin of skins) {
  const { object } = buildSkin(skin.id, { tint: new THREE.Color(0x8899aa) });
  const box = new THREE.Box3().setFromObject(object);
  const size = box.getSize(new THREE.Vector3());
  const tris = (() => {
    let n = 0;
    object.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry;
      n += (g.index ? g.index.count : g.attributes.position.count) / 3;
    });
    return n;
  })();
  const meshes = (() => {
    let n = 0;
    object.traverse((o) => { if (o.isMesh) n += 1; });
    return n;
  })();
  ok(
    `${skin.id}: 脚在地面上`,
    Math.abs(box.min.y) < 0.02,
    `min.y=${box.min.y.toFixed(3)}`,
  );
  ok(
    `${skin.id}: 高度与声明相符`,
    Math.abs(box.max.y - skin.height) < 0.25,
    `实测 ${box.max.y.toFixed(2)} m / 声明 ${skin.height} m`,
  );
  ok(`${skin.id}: 三角形数合理`, tris > 0 && tris < 3000, `${tris} 个三角形 / ${meshes} 个网格`);
}

// An unknown id must never leave an invisible player on the road.
const fallback = buildSkin('does-not-exist', {});
const fallbackBox = new THREE.Box3().setFromObject(fallback.object);
ok('未知皮肤回退到默认', fallback.skin.id === DEFAULT_SKIN_ID, fallback.skin.id);
ok('回退后仍然有可见模型', fallbackBox.max.y > 1, `高度 ${fallbackBox.max.y.toFixed(2)} m`);
ok('hasSkin 只认已注册的', hasSkin('catgirl') && !hasSkin('nope'));

// A badly formed registration must be refused rather than quietly half-added.
let refused = 0;
for (const bad of [{ id: 'Has Space', build() {} }, { id: 'ok-but-no-build' }, { id: 'x'.repeat(40), build() {} }]) {
  try { registerSkin(bad); } catch { refused += 1; }
}
ok('非法注册被拒绝', refused === 3, `${refused}/3`);

// ---------------------------------------------------------------- over the wire
// The server does not know any of these shapes; it only has to carry the id
// intact and refuse anything that is not a boring identifier.
const { spawn } = await import('node:child_process');
const { request: httpRequest } = await import('node:http');
const { randomBytes } = await import('node:crypto');
const { rmSync } = await import('node:fs');
const { openSocket } = await import('./wsclient.mjs');

const port = 5900 + (process.pid % 90);
const db = `/tmp/wf-skin-${process.pid}.db`;
const server = spawn(process.execPath, ['server/index.mjs'], {
  cwd: new URL('..', import.meta.url).pathname,
  env: { ...process.env, PORT: String(port), WF_DB: db },
  stdio: 'ignore',
});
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

try {
  await wait(1200);
  const a = await openSocket({ port, cookie: await register(`sk_a_${randomBytes(2).toString('hex')}`),
    headers: { 'x-forwarded-for': '203.0.113.51' } });
  a.send({ t: 'join', seed: '19470613', skin: 'catgirl' });
  await a.next((m) => m.t === 'welcome');

  const b = await openSocket({ port, cookie: await register(`sk_b_${randomBytes(2).toString('hex')}`),
    headers: { 'x-forwarded-for': '203.0.113.52' } });
  b.send({ t: 'join', seed: '19470613', skin: 'walker' });
  const state = await b.next((m) => m.t === 'state' && m.players?.length > 0);
  ok('名单里带着皮肤 id', state.players[0]?.skin === 'catgirl', `skin=${state.players[0]?.skin}`);

  // A junk id must be dropped, not relayed into somebody else's renderer.
  a.socket ??= null;
  a.send({ t: 'pos', x: 1, y: 1, z: 1, yaw: 0, car: 0, skin: 'DROP TABLE;' });
  await wait(300);
  b.clear();
  const after = await b.next((m) => m.t === 'state');
  ok('非法 id 被丢弃、保留原样', after.players[0]?.skin === 'catgirl', `skin=${after.players[0]?.skin}`);

  const longName = 'z'.repeat(33);
  a.send({ t: 'pos', x: 1, y: 1, z: 1, yaw: 0, car: 0, skin: longName });
  await wait(300);
  b.clear();
  const stillFine = await b.next((m) => m.t === 'state');
  ok('超长 id 也不会被转发', stillFine.players[0]?.skin === 'catgirl', `skin=${stillFine.players[0]?.skin}`);

  a.close();
  b.close();
} catch (error) {
  console.error('线缆测试异常：', error.message);
  fail.push('wire');
} finally {
  server.kill('SIGTERM');
  await wait(300);
  for (const suffix of ['', '-wal', '-shm']) {
    try { rmSync(`${db}${suffix}`, { force: true }); } catch { /* ignore */ }
  }
}

console.log(fail.length ? `\n失败 ${fail.length} 项：${fail.join('、')}` : '\n全部通过');
process.exit(fail.length ? 1 : 0);

// PROXY protocol, end to end: the tunnel sends a preamble, the browser does
// not, and both must be served. Also proves a preamble reaches the WebSocket
// upgrade and that the address is used for the in-game "who am I" answer.
//
//   node scripts/proxytest.mjs
import { spawn } from 'node:child_process';
import net from 'node:net';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = path.join('/tmp', `wf-proxy-${process.pid}.db`);
const port = 5700 + (process.pid % 90);
const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};

const child = spawn(process.execPath, ['server/index.mjs'], {
  cwd: root,
  // Nothing but the port: the sniffer has to be on by default, because a tunnel
  // can start sending a preamble at any time and nobody re-reads the docs.
  env: { ...process.env, PORT: String(port), WF_DB: db, WF_PROXY_PROTOCOL: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let banner = '';
child.stdout.on('data', (d) => { banner += d; });
child.stderr.on('data', (d) => { banner += d; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function raw(preamble, pathname = '/api/net-info') {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(preamble + `GET ${pathname} HTTP/1.1\r\nHost: tunnel.example.net\r\nConnection: close\r\n\r\n`);
    });
    let data = '';
    socket.on('data', (c) => { data += c.toString(); });
    socket.on('end', () => resolve({ status: data.split('\r\n')[0], body: data.slice(data.indexOf('\r\n\r\n') + 4) }));
    socket.on('error', reject);
  });
}

try {
  await wait(1200);

  const tunneled = await raw('PROXY TCP4 203.0.113.9 127.0.0.1 51234 4173\r\n');
  const info = JSON.parse(tunneled.body);
  ok('隧道带前导时被解析', info.proxyProtocol === '203.0.113.9', `proxyProtocol=${info.proxyProtocol}`);
  ok('游戏里用的是真实地址', info.resolved === '203.0.113.9', `resolved=${info.resolved}`);

  const plain = await raw('');
  const plainInfo = JSON.parse(plain.body);
  ok('普通请求不带前导也照常服务', plain.status === 'HTTP/1.1 200 OK', plain.status);
  ok('不带前导时地址仍是未知（内网穿透）', plainInfo.resolved === null, `resolved=${plainInfo.resolved}`);

  const page = await raw('PROXY TCP4 203.0.113.9 127.0.0.1 51234 4173\r\n', '/');
  ok('带前导也能取到静态页面', page.body.trimStart().startsWith('<'), page.status);

  // A WebSocket upgrade through the preamble must still reach the game.
  const ws = await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write('PROXY TCP4 198.51.100.7 127.0.0.1 40000 4173\r\n');
      socket.write('GET /ws HTTP/1.1\r\nHost: tunnel.example.net\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
    });
    let buf = '';
    socket.on('data', (c) => {
      buf += c.toString('latin1');
      if (buf.includes('\r\n\r\n')) { socket.destroy(); resolve(buf.split('\r\n')[0]); }
    });
    socket.on('error', reject);
    setTimeout(() => reject(new Error('ws timeout')), 5000);
  });
  ok('WebSocket 升级穿过前导（未登录应 401）', /401/.test(ws), ws);

  // A preamble split across two packets must still be understood.
  const split = await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write('PROXY TCP4 203.0.113.9 127.0.0.1 512');
      setTimeout(() => {
        socket.write('34 4173\r\nGET /api/net-info HTTP/1.1\r\nHost: tunnel.example.net\r\nConnection: close\r\n\r\n');
      }, 60);
    });
    let data = '';
    socket.on('data', (c) => { data += c.toString(); });
    socket.on('end', () => resolve(data.slice(data.indexOf('\r\n\r\n') + 4)));
    socket.on('error', reject);
  });
  ok('前导分两段到达也能解析', JSON.parse(split).resolved === '203.0.113.9', JSON.parse(split).resolved);

  console.log('\n启动输出：\n  ' + banner.trim().split('\n').join('\n  '));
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

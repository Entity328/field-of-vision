// End to end: a client that writes a PROXY preamble (what frpc does with
// proxyProtocolVersion="v1") and then speaks HTTP, against a server started
// with WF_PROXY_PROTOCOL=1.
import { spawn } from 'node:child_process';
import net from 'node:net';
import { rmSync } from 'node:fs';

const port = 5300 + (process.pid % 90);
const db = `/tmp/wf-pp-${process.pid}.db`;
const child = spawn(process.execPath, ['server/index.mjs'], {
  cwd: '/root/wfo-dev',
  env: { ...process.env, PORT: String(port), WF_DB: db, WF_PROXY_PROTOCOL: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let banner = '';
child.stdout.on('data', (d) => { banner += d; });
child.stderr.on('data', (d) => { banner += d; });
await new Promise((r) => setTimeout(r, 1200));

function ask(preamble) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(preamble + `GET /api/net-info HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    });
    let data = '';
    socket.on('data', (c) => { data += c.toString(); });
    socket.on('end', () => {
      const body = data.slice(data.indexOf('\r\n\r\n') + 4);
      try { resolve(JSON.parse(body)); } catch { reject(new Error(`bad body: ${body.slice(0, 80)}`)); }
    });
    socket.on('error', reject);
  });
}

const withHeader = await ask('PROXY TCP4 203.0.113.9 127.0.0.1 51234 4173\r\n');
console.log('带 PROXY 头  ->', JSON.stringify({ proxyProtocol: withHeader.proxyProtocol, resolved: withHeader.resolved }));

const plain = await ask('');
console.log('不带 PROXY   ->', JSON.stringify({ proxyProtocol: plain.proxyProtocol, resolved: plain.resolved }));

// WebSocket upgrade through the same preamble.
const ws = await new Promise((resolve, reject) => {
  const socket = net.connect(port, '127.0.0.1', () => {
    socket.write('PROXY TCP4 198.51.100.7 127.0.0.1 40000 4173\r\n');
    socket.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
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
console.log('WS 升级（无 cookie）->', ws);

console.log('\n服务器输出:\n  ' + banner.trim().split('\n').join('\n  '));
child.kill('SIGTERM');
await new Promise((r) => setTimeout(r, 300));
for (const s of ['', '-wal', '-shm']) { try { rmSync(db + s, { force: true }); } catch {} }

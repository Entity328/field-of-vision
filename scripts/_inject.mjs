import net from 'node:net';
import { randomBytes } from 'node:crypto';
const PORT = 4173;
async function login(name) {
  let res = await fetch(`http://127.0.0.1:${PORT}/api/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: name, password: 'pass-inj-1', seed: '19470613' }) });
  if (res.status === 409) res = await fetch(`http://127.0.0.1:${PORT}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: name, password: 'pass-inj-1', seed: '19470613' }) });
  return (res.headers.get('set-cookie') ?? '').split(';')[0];
}
class Peer {
  constructor(cookie, ip) { this.cookie = cookie; this.ip = ip; this.log = []; }
  open() {
    const key = randomBytes(16).toString('base64');
    this.socket = net.connect(PORT, '127.0.0.1');
    let buf = Buffer.alloc(0); let up = false;
    this.ready = new Promise((resolve) => { this.resolveOpen = resolve; });
    this.socket.on('connect', () => this.socket.write(
      `PROXY TCP4 ${this.ip} 10.0.0.2 51234 ${PORT}\r\n` +
      `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nCookie: ${this.cookie}\r\n\r\n`));
    this.socket.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      if (!up) { const end = buf.indexOf('\r\n\r\n'); if (end < 0) return; up = true; buf = buf.subarray(end + 4); this.resolveOpen(); return; }
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f; let off = 2;
        if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
        if (buf.length < off + len) break;
        try { this.log.push(JSON.parse(buf.subarray(off, off + len).toString('utf8'))); } catch {}
        buf = buf.subarray(off + len);
      }
    });
    this.socket.on('error', () => {});
    return this.ready;
  }
  send(obj) {
    const payload = Buffer.from(JSON.stringify(obj));
    const mask = randomBytes(4);
    this.socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, payload.map((b, i) => b ^ mask[i % 4])]));
  }
}
const a = new Peer(await login('inj-' + (Date.now() % 100000)), '203.0.113.91');
await a.open();
a.send({ t: 'join', seed: '19470613' });
await new Promise((r) => setTimeout(r, 500));
// attacker reduces hp by 3 to 97
const b = new Peer(await login('injb-' + (Date.now() % 100000)), '203.0.113.92');
await b.open();
b.send({ t: 'join', seed: '19470613' });
await new Promise((r) => setTimeout(r, 400));
a.send({ t: 'pos', x: 3.73, y: 1.2, z: 3410, yaw: Math.PI, car: 0, seat: -1 });
b.send({ t: 'pos', x: 3.73, y: 1.2, z: 3412.5, yaw: 0, car: 0, seat: -1 });
await new Promise((r) => setTimeout(r, 500));
for (let i = 0; i < 3; i++) { b.send({ t: 'attack' }); await new Promise((r) => setTimeout(r, 1500)); }
const hurtMsgs = a.log.filter((m) => m.t === 'hurt');
console.log('after 3 hits hp (want 97):', hurtMsgs[hurtMsgs.length - 1]?.hp ?? 'NO HITS');
// inject: hp +30 (97→100 capped), resist -20 (100→80)
a.send({ t: 'inject' });
await new Promise((r) => setTimeout(r, 500));
const inj = a.log.filter((m) => m.t === 'injected').pop();
console.log('after inject hp (want 100, capped):', inj?.hp, 'resist (want 80):', inj?.resist);
// inject again: hp stays 100, resist 60
a.send({ t: 'inject' });
await new Promise((r) => setTimeout(r, 500));
const inj2 = a.log.filter((m) => m.t === 'injected').pop();
console.log('second inject hp:', inj2?.hp, 'resist (want 60):', inj2?.resist);
// resist regen: +1/20s — wait 21s
console.log('waiting 21s for resist regen…');
await new Promise((r) => setTimeout(r, 21000));
const regen = a.log.filter((m) => m.t === 'regen');
console.log('regen messages:', JSON.stringify(regen.map((m) => ({ k: m.kind, resist: m.resist, hp: m.hp }))));
await a.socket.destroy(); await b.socket.destroy();

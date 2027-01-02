import { chromium } from 'playwright';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
// 1) register + login (fetch), 2) raw WS: join + pos + destroy, 3) verify resume via /api/me,
// 4) page login → bag → REAL tap 丢弃.
const PORT = 4173;
const NAME = 'dropfix-' + (Date.now() % 10000000);
const PASS = 'pass-' + (Date.now() % 1000000);
let res = await fetch(`${'http://127.0.0.1'}:${PORT}/api/register`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: NAME, password: PASS, seed: '19470613' }),
});
if (res.status === 409) res = await fetch(`http://127.0.0.1:${PORT}/api/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: NAME, password: PASS, seed: '19470613' }),
});
const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
console.log('auth:', res.status);

const wsResult = await new Promise((resolve) => {
  const key = randomBytes(16).toString('base64');
  const socket = net.connect(PORT, '127.0.0.1');
  let buf = Buffer.alloc(0); let up = false; let joined = false; let posSent = false;
  const frame = (obj) => {
    const payload = Buffer.from(JSON.stringify(obj));
    const mask = randomBytes(4);
    const h = Buffer.from([0x81, 0x80 | payload.length]);
    return Buffer.concat([h, mask, payload.map((b, i) => b ^ mask[i % 4])]);
  };
  socket.on('connect', () => socket.write(
    `PROXY TCP4 203.0.113.51 10.0.0.2 51234 ${PORT}\r\n` +
    `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
    `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nCookie: ${cookie}\r\n\r\n`));
  socket.on('data', (c) => {
    buf = Buffer.concat([buf, c]);
    if (!up) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      up = buf.subarray(0, end).toString('latin1').startsWith('HTTP/1.1 101');
      buf = buf.subarray(end + 4);
      socket.write(frame({ t: 'join', seed: '19470613' }));
      return;
    }
    while (buf.length >= 2) {
      let len = buf[1] & 0x7f; let off = 2;
      if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
      if (buf.length < off + len) break;
      const text = buf.subarray(off, off + len).toString('utf8');
      buf = buf.subarray(off + len);
      if (!joined && text.includes('"welcome"')) {
        joined = true;
        socket.write(frame({ t: 'pos', x: 10.5, y: 1.2, z: 3410, yaw: 3.14, car: 0, seat: -1, inventory: [
          { key: 'oilcan', name: '油桶', massKg: 5, count: 1, fuel: 1234, maxFuel: 16000 },
        ] }));
        posSent = true;
        setTimeout(() => { socket.destroy(); resolve({ joined, posSent }); }, 300);
      }
    }
  });
  socket.on('error', (e) => resolve({ error: e.message }));
  setTimeout(() => resolve({ joined, posSent }), 5000);
});
console.log('ws:', JSON.stringify(wsResult));
await new Promise((r) => setTimeout(r, 500));
const me = await (await fetch(`http://127.0.0.1:${PORT}/api/me?seed=19470613`, { headers: { cookie } })).json();
console.log('resume inventory:', Array.isArray(me.resume?.inventory) ? me.resume.inventory.length + ' item(s)' : 'null');
if (!me.resume?.inventory?.length) { console.log('SEED FAILED'); process.exit(1); }

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage','--blink-settings=primaryHoverType=4,availableHoverTypes=4,primaryPointerType=4,availablePointerTypes=4'] });
const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://127.0.0.1:${PORT}/?seed=19470613&touch=1&z=3410`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#authScreen:not(.is-hidden)', { timeout: 15000 }).catch(() => {});
await page.fill('#authName', NAME);
await page.fill('#authPassword', PASS);
await page.evaluate(() => document.querySelector('#authForm button[type=submit], #authSubmit')?.click());
await page.waitForFunction(() => document.getElementById('authScreen')?.classList.contains('is-hidden'), null, { timeout: 20000 });
await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('is-hidden'), null, { timeout: 110000 });
await page.waitForTimeout(800);
await page.evaluate(() => document.getElementById('startButton').click());
await page.waitForTimeout(1500);
const bagBtn = await page.evaluate(() => { const r = document.getElementById('touchInventory').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
await page.touchscreen.tap(bagBtn.x, bagBtn.y);
await page.waitForTimeout(800);
const bag = await page.evaluate(() => ({
  open: document.getElementById('inventoryBox')?.classList.contains('is-open'),
  rows: document.querySelectorAll('#inventoryList .inv-item').length,
  btn: (() => { const b = document.querySelector('#inventoryList .inv-drop'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })(),
}));
console.log('bag:', JSON.stringify(bag));
if (bag.btn) {
  await page.touchscreen.tap(bag.btn.x, bag.btn.y);
  await page.waitForTimeout(900);
  const after = await page.evaluate(() => ({
    rows: document.querySelectorAll('#inventoryList .inv-item').length,
    toast: document.getElementById('miniToast')?.textContent ?? null,
  }));
  console.log('after REAL 丢弃 tap:', JSON.stringify(after));
  console.log(after.rows === 0 && /丢下/.test(after.toast ?? '') ? 'DROP WORKS ON TOUCH (PROD)' : 'DROP STILL BROKEN');
}
console.log('ERRORS:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();

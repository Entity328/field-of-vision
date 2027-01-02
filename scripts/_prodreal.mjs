// PROD end-to-end: seed a bag with an oilcan through the server's own resume
// path, then on a real touch viewport: open bag → REAL tap 丢弃 → expect rows 0
// and the toast 丢下了油桶.
import { chromium } from 'playwright';
import { openSocket } from './wsclient.mjs';
const PORT = 4173;
const NAME = 'dropfix-' + Date.now() % 100000;
const PASS = 'pass-' + (Date.now() % 1000000);
// register (or login)
let res = await fetch(`http://127.0.0.1:${PORT}/api/register`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: NAME, password: PASS }),
});
if (res.status === 409) res = await fetch(`http://127.0.0.1:${PORT}/api/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: NAME, password: PASS }),
});
const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
console.log('auth:', res.status, cookie ? 'cookie ok' : 'NO COOKIE');
// WS: send pos carrying the oilcan inventory
const ws = await openSocket({ port: PORT, cookie, preamble: 'PROXY TCP4 203.0.113.77 10.0.0.2 51234 4173\r\n' });
ws.send(JSON.stringify({ t: 'join', seed: '19470613' }));
await new Promise((r) => setTimeout(r, 400));
const canister = { key: 'oilcan', name: '油桶', massKg: 5, count: 1, fuel: 1234, maxFuel: 16000 };
ws.send(JSON.stringify({ t: 'pos', x: 10.5, y: 1.2, z: 3410, yaw: 3.14, car: 0, seat: -1, inventory: [canister] }));
await new Promise((r) => setTimeout(r, 400));
ws.close();
await new Promise((r) => setTimeout(r, 600)); // let remember() write
console.log('inventory seeded');

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage','--blink-settings=primaryHoverType=4,availableHoverTypes=4,primaryPointerType=4,availablePointerTypes=4'] });
const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://127.0.0.1:${PORT}/?seed=19470613&touch=1&z=3410`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#authScreen:not(.is-hidden)', { timeout: 15000 }).catch(() => {});
// login with the seeded account
await page.fill('#authName', NAME);
await page.fill('#authPassword', PASS);
await page.evaluate(() => document.querySelector('#authForm button[type=submit], #authSubmit')?.click());
await page.waitForFunction(() => document.getElementById('authScreen')?.classList.contains('is-hidden'), null, { timeout: 20000 });
await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('is-hidden'), null, { timeout: 110000 });
await page.waitForTimeout(800);
await page.evaluate(() => document.getElementById('startButton').click());
await page.waitForTimeout(1500);
// open the bag through the touch button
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
  console.log(after.rows === 0 && /丢下/.test(after.toast ?? '') ? 'DROP WORKS ON TOUCH' : 'DROP STILL BROKEN');
}
console.log('ERRORS:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();

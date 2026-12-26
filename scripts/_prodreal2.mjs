import { chromium } from 'playwright';
import { openSocket } from './wsclient.mjs';
const PORT = 4173;
const NAME = 'dropfix-' + (Date.now() % 10000000);
const PASS = 'pass-' + (Date.now() % 1000000);
let res = await fetch(`http://127.0.0.1:${PORT}/api/register`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: NAME, password: PASS, seed: '19470613' }),
});
if (res.status === 409) res = await fetch(`http://127.0.0.1:${PORT}/api/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: NAME, password: PASS, seed: '19470613' }),
});
const setCookie = res.headers.get('set-cookie') ?? '';
const cookie = setCookie.split(';')[0];
console.log('auth:', res.status, '| cookie len:', cookie.length);
const ws = await openSocket({ port: PORT, cookie, preamble: 'PROXY TCP4 203.0.113.21 10.0.0.2 51234 4173\r\n' });
ws.send(JSON.stringify({ t: 'join', seed: '19470613' }));
let dump = [];

const welcome = await ws.next((m) => m.t === 'welcome', 3000).then((m) => { console.log('WELCOME MSG:', JSON.stringify(m).slice(0, 120)); return m; }).catch(() => null);
console.log('welcome:', !!welcome);
const canister = { key: 'oilcan', name: '油桶', massKg: 5, count: 1, fuel: 1234, maxFuel: 16000 };
for (let i = 0; i < 2; i++) {
  ws.send(JSON.stringify({ t: 'pos', x: 10.5, y: 1.2, z: 3410, yaw: 3.14, car: 0, seat: -1, inventory: [canister] }));
  await new Promise((r) => setTimeout(r, 250));
}
ws.close();
await new Promise((r) => setTimeout(r, 800));
// verify the save through the API before opening the page
const check = await fetch(`http://127.0.0.1:${PORT}/api/me?seed=19470613`, { headers: { cookie } });
const me = await check.json();
console.log('resume has inventory:', Array.isArray(me.resume?.inventory) ? me.resume.inventory.length : 'null');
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

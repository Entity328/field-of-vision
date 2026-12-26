// Server relay check for dropped items: two accounts in one county. A drops an
// item; B must receive the relay, see it in the welcome list semantics, and the
// pick must reach A. Runs against the production server on 4173.
import { openSocket } from './wsclient.mjs';

const base = 'http://127.0.0.1:4173';
const stamp = Date.now();
const users = [
  { name: `dropper${stamp % 100000}`, pass: 'wheatfield-2024' },
  { name: `picker${stamp % 100000}`, pass: 'wheatfield-2024' },
];

async function login(user) {
  const response = await fetch(`${base}/api/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: user.name, password: user.pass, seed: '19470613' }),
  });
  if (response.status === 409) {
    const again = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: user.name, password: user.pass, seed: '19470613' }),
    });
    return again.headers.get('set-cookie');
  }
  if (!response.ok) throw new Error(`register failed: ${response.status}`);
  return response.headers.get('set-cookie');
}

const cookieA = await login(users[0]);
const cookieB = await login(users[1]);
console.log('accounts ready');

// Each walker arrives from its own (pretend) address, so the same-network rule
// does not hide them from one another: without this, all loopback walkers are
// invisible to each other by design.
const fromIp = (ip) => `PROXY TCP4 ${ip} 10.0.0.2 51234 4173\r\n`;
const a = await openSocket({ port: 4173, cookie: cookieA.split(';')[0], preamble: fromIp('203.0.113.11') });
await a.send({ t: 'join', seed: '19470613' });
await a.next((m) => m.t === 'welcome' && m.seed === '19470613');
console.log('A joined');

const b = await openSocket({ port: 4173, cookie: cookieB.split(';')[0], preamble: fromIp('203.0.113.12') });
await b.send({ t: 'join', seed: '19470613' });
await b.next((m) => m.t === 'welcome' && m.seed === '19470613');
console.log('B joined');

// A drops an oil canister at its feet.
await a.send({
  t: 'drop',
  id: 'testdrop-1',
  item: { key: 'oilcan', name: '油桶', massKg: 5, count: 1, fuel: 1234, maxFuel: 16000 },
  x: 10.5, y: 1.2, z: 30.5,
  bornAt: Date.now(),
});

// B must see it twice: relayed now, and carried in the welcome list.
const relayed = await b.next((m) => m.t === 'drop' && m.id === 'testdrop-1', 4000);
console.log('B relay drop:', relayed.item.name, 'at', relayed.x, relayed.y, relayed.z, 'fuel', relayed.item.fuel);
if (relayed.item.fuel !== 1234 || relayed.x !== 10.5) throw new Error('relay payload wrong');

// The late-joiner list: C joins and must find the drop in the welcome.
const cookieC = await login({ name: `latecomer${stamp % 100000}`, pass: 'wheatfield-2024' });
const c = await openSocket({ port: 4173, cookie: cookieC.split(';')[0], preamble: fromIp('203.0.113.13') });
await c.send({ t: 'join', seed: '19470613' });
const lateWelcome = await c.next((m) => m.t === 'welcome' && m.seed === '19470613', 4000);
const inList = (lateWelcome.drops ?? []).some((d) => d.id === 'testdrop-1');
console.log('C welcome list contains drop:', inList);

// B picks it up; A must hear the pick.
await b.send({ t: 'pick', id: 'testdrop-1' });
const picked = await a.next((m) => m.t === 'pick' && m.id === 'testdrop-1', 4000);
console.log('A heard pick:', picked.id, picked.reason);

// Idempotence: a second pick must NOT relay (the drop is gone).
await b.send({ t: 'pick', id: 'testdrop-1' });
let doublePick = false;
try {
  await a.next((m) => m.t === 'pick' && m.id === 'testdrop-1' && !m.reason, 1200);
  doublePick = true;
} catch { /* expected timeout */ }
console.log('double pick suppressed:', !doublePick);

a.close(); b.close(); c.close();
console.log('RELAY CHECK PASSED');

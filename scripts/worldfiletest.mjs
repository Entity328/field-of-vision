// The world file: the county's own state, one JSON file per seed, independent
// of every account.
//
//   node scripts/worldfiletest.mjs
//
// Spawns its own server against a throwaway account database and a throwaway
// world directory, so nothing here touches the county somebody is playing in.
// What is checked:
//   - an unvisited seed has an empty state, and /api/world reads it back
//   - a car's spot and a station's drum count are written to the file
//   - a second patch merges into the same file instead of replacing it
//   - bad keys, bad coordinates and silly drum counts are dropped or clamped
//   - the file lands under server-style `WF_WORLDS/<seed>.json` and re-reads
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(path.join(tmpdir(), 'wf-world-'));
const db = path.join(work, 'accounts.db');
const worlds = path.join(work, 'worlds');
const port = 6300 + (process.pid % 90);
const SEED = '19470613';
const SEED_B = '424242';
const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const child = spawn(process.execPath, ['server/index.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(port), WF_DB: db, WF_WORLDS: worlds },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stderr.on('data', (chunk) => process.stderr.write(chunk));

const call = async (method, pathname, body = null) => {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method,
    headers: body === null ? {} : { 'content-type': 'application/json' },
    body: body === null ? undefined : JSON.stringify(body),
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  return { status: response.status, json: payload };
};

try {
  await wait(1200);
  const empty = await call('GET', `/api/world?seed=${SEED}`);
  ok('新世界没有记录', empty.status === 200 && Object.keys(empty.json.vehicles ?? {}).length === 0
    && Object.keys(empty.json.stations ?? {}).length === 0, JSON.stringify(empty.json));

  const patch = {
    seed: SEED,
    vehicles: {
      'car:2565:-1': { x: 12.5, y: 1.2, z: 2565.5, yaw: 0.3, fuel: 15900, color: 2, abandoned: false },
    },
    stations: { 'station:-1874:1': { barrels: 1 } },
  };
  const first = await call('POST', '/api/world', patch);
  ok('写入车的位置和油桶数', first.status === 200
    && first.json.vehicles?.['car:2565:-1']?.x === 12.5
    && first.json.stations?.['station:-1874:1']?.barrels === 1,
  JSON.stringify(first.json));

  const file = path.join(worlds, `${SEED}.json`);
  ok('世界文件独立落在 worlds/<seed>.json', existsSync(file), file);
  const onDisk = JSON.parse(readFileSync(file, 'utf8'));
  ok('磁盘上的文件就是刚写的内容', onDisk.vehicles?.['car:2565:-1']?.fuel === 15900
    && onDisk.stations?.['station:-1874:1']?.barrels === 1
    && typeof onDisk.updatedAt === 'number', `updatedAt=${onDisk.updatedAt}`);

  // A second patch from somewhere else in the county must not wipe the first.
  const second = await call('POST', '/api/world', {
    seed: SEED,
    vehicles: { 'car:9000:1': { x: 100, y: 0, z: 9000, yaw: 1, fuel: 8000, color: 1, abandoned: true } },
    stations: { 'station:4096:-1': { barrels: 0 } },
  });
  ok('第二次写入是合并，不是覆盖',
    second.json.vehicles?.['car:2565:-1']?.x === 12.5
      && second.json.vehicles?.['car:9000:1']?.z === 9000
      && second.json.stations?.['station:-1874:1']?.barrels === 1
      && second.json.stations?.['station:4096:-1']?.barrels === 0,
    JSON.stringify(second.json));

  const readBack = await call('GET', `/api/world?seed=${SEED}`);
  ok('GET 读回合并后的状态', readBack.json.vehicles?.['car:9000:1']?.x === 100
    && readBack.json.stations?.['station:4096:-1']?.barrels === 0);
  ok('另一个种子是另一片世界',
    Object.keys((await call('GET', `/api/world?seed=${SEED_B}`)).json.vehicles ?? {}).length === 0);

  // Guards. None of these may create an entry; the good ones in the same patch
  // still have to land.
  const vetted = await call('POST', '/api/world', {
    seed: SEED,
    vehicles: {
      '2f8d7c': { x: 1, z: 2 },
      'car:12:2': { x: 1, z: 2 },
      'car:13:1': { x: 'NaN', z: 5 },
      'car:14:1': { x: 1, z: 2, fuel: 1e12, color: 99 },
    },
    stations: {
      'station:1:2': { barrels: 2 },
      'station:2:1': { barrels: 9 },
      'station:3:-1': { barrels: -4 },
      'station:4:1': { barrels: 'lots' },
      'station:5:1': null,
    },
  });
  ok('不认识的键、坏坐标被丢掉',
    vetted.json.vehicles?.['2f8d7c'] === undefined
      && vetted.json.vehicles?.['car:12:2'] === undefined
      && vetted.json.vehicles?.['car:13:1'] === undefined,
    JSON.stringify(vetted.json.vehicles));
  ok('油量、颜色夹在范围内', vetted.json.vehicles?.['car:14:1']?.fuel <= 1e6
    && vetted.json.vehicles?.['car:14:1']?.color === 63,
  JSON.stringify(vetted.json.vehicles?.['car:14:1']));
  ok('油桶数夹在 0..3', vetted.json.stations?.['station:2:1']?.barrels === 3
    && vetted.json.stations?.['station:3:-1']?.barrels === 0
    && vetted.json.stations?.['station:4:1'] === undefined
    && vetted.json.stations?.['station:1:2'] === undefined,
  JSON.stringify(vetted.json.stations));

  const missing = await call('GET', '/api/world');
  ok('不带 seed 的读取被拒绝', missing.status === 400, `${missing.status}`);
  ok('坏 JSON 的写入被拒绝',
    (await fetch(`http://127.0.0.1:${port}/api/world`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops',
    })).status === 400);
} catch (error) {
  console.error('测试异常：', error.message);
  fail.push('exception');
} finally {
  child.kill('SIGTERM');
  await wait(300);
  rmSync(work, { recursive: true, force: true });
}

console.log(fail.length ? `\n失败 ${fail.length} 项：${fail.join('、')}` : '\n全部通过');
process.exit(fail.length ? 1 : 0);

// World state on disk: one independent file per seed.
//
// Accounts and their last positions live in the account database, but the
// county itself is not an account: a car driven off its verge, a drum lifted
// off a forecourt, is a fact about the world that every walker sees. Left in
// memory it would be regenerated from the seed on the next load — cars would
// snap back, and every station would grow a fresh row of drums forever.
//
// So the world gets its own files here (`server/data/worlds/<seed>.json`),
// separate from the account database:
//
//   {
//     "seed": "19470613",
//     "updatedAt": 1766...,
//     "vehicles": { "car:2565:-1": { x, y, z, yaw, fuel, color, abandoned } },
//     "stations": { "station:-1874:1": { barrels: 2 } }
//   }
//
// Only what changed is written: a car that has never been moved is still at
// its deterministic plan spot, and a station whose drums nobody has touched
// still grows its seeded count. The client sends small patches; a patch is
// merged key by key, so two walkers in different parts of the county do not
// overwrite each other.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Mirrors the clamps the client and store.mjs use; the file accepts network
// data, so nothing in it is trusted.
const MAX_ABS = 1e7;
const MAX_FUEL = 1e6;
const MAX_STATIONS_PER_PATCH = 512;
const MAX_VEHICLES_PER_PATCH = 512;
const VEHICLE_KEY = /^car:-?\d+:-?1$/;
const STATION_KEY = /^station:-?\d+:-?1$/;

const finite = (value, limit = MAX_ABS) => {
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) < limit ? number : null;
};

function vetVehicle(key, value) {
  if (typeof key !== 'string' || key.length > 64 || !VEHICLE_KEY.test(key)) return null;
  if (!value || typeof value !== 'object') return null;
  const x = finite(value.x);
  const z = finite(value.z);
  if (x === null || z === null) return null;
  const y = finite(value.y);
  const yaw = finite(value.yaw, 1e4);
  const fuel = Number(value.fuel);
  const color = Number(value.color);
  return {
    x,
    y: y ?? 0,
    z,
    yaw: yaw ?? 0,
    fuel: Number.isFinite(fuel) ? Math.max(0, Math.min(MAX_FUEL, Math.round(fuel))) : 0,
    color: Number.isFinite(color) ? Math.max(0, Math.min(63, Math.floor(color))) : 0,
    abandoned: Boolean(value.abandoned),
  };
}

function vetStation(key, value) {
  if (typeof key !== 'string' || key.length > 64 || !STATION_KEY.test(key)) return null;
  if (!value || typeof value !== 'object') return null;
  const barrels = Number(value.barrels);
  if (!Number.isFinite(barrels)) return null;
  // A station has at most three drums; a patch can only ever lower the count,
  // never conjure more than the site was built with.
  return { barrels: Math.max(0, Math.min(3, Math.floor(barrels))) };
}

/** A seed is a short name; it becomes a file name, so keep it boring. */
function seedName(seed) {
  const name = String(seed ?? '').slice(0, 24).replace(/[^0-9A-Za-z_-]/g, '_');
  return name || 'seed';
}

export class WorldStore {
  constructor(dir) {
    this.dir = dir;
  }

  fileFor(seed) {
    return path.join(this.dir, `${seedName(seed)}.json`);
  }

  /** The whole state of one county, or an empty one when it has no file yet. */
  read(seed) {
    const file = this.fileFor(seed);
    const empty = { seed: seedName(seed), updatedAt: 0, vehicles: {}, stations: {} };
    if (!existsSync(file)) return empty;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return empty;
      const state = { seed: seedName(seed), updatedAt: Number(parsed.updatedAt) || 0, vehicles: {}, stations: {} };
      for (const [key, value] of Object.entries(parsed.vehicles ?? {})) {
        const clean = vetVehicle(key, value);
        if (clean) state.vehicles[key] = clean;
      }
      for (const [key, value] of Object.entries(parsed.stations ?? {})) {
        const clean = vetStation(key, value);
        if (clean) state.stations[key] = clean;
      }
      return state;
    } catch {
      // A torn or hand-edited file must not take the county down: it is
      // treated as unwritten, and the next patch writes a clean one.
      return empty;
    }
  }

  /**
   * Merges a patch of moved cars and touched stations into the world file.
   * Any entry that does not name a real world object, or carries a value that
   * is not a sane coordinate, is dropped; the rest is written atomically.
   */
  merge(seed, patch) {
    const state = this.read(seed);
    if (patch?.stations && typeof patch.stations === 'object') {
      let seen = 0;
      for (const [key, value] of Object.entries(patch.stations)) {
        if (seen >= MAX_STATIONS_PER_PATCH) break;
        const clean = vetStation(key, value);
        if (!clean) continue;
        state.stations[key] = clean;
        seen += 1;
      }
    }
    if (patch?.vehicles && typeof patch.vehicles === 'object') {
      let seen = 0;
      for (const [key, value] of Object.entries(patch.vehicles)) {
        if (seen >= MAX_VEHICLES_PER_PATCH) break;
        const clean = vetVehicle(key, value);
        if (!clean) continue;
        state.vehicles[key] = clean;
        seen += 1;
      }
    }
    state.updatedAt = Date.now();
    mkdirSync(this.dir, { recursive: true });
    const file = this.fileFor(seed);
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(state, null, 1)}\n`, 'utf8');
    renameSync(temporary, file);
    return state;
  }
}

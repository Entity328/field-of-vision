// Accounts and sessions, in the SQLite that ships inside Node itself — no
// server dependency, and no password (or password-shaped value) on disk.
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const SESSION_DAYS = 30;
const MAX_ATTEMPTS = 8;
const LOCK_MINUTES = 15;

export class Store {
  constructor(file) {
    mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    // The database holds account names and password digests: it has no business
    // being world-readable. WAL adds two sibling files that SQLite creates, and
    // they inherit the same secrets, so they are tightened too (SQLite creates
    // them with the process umask, which is 644 on most systems).
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        chmodSync(`${file}${suffix}`, 0o600);
      } catch {
        // Not created yet (WAL files appear on first write) or a filesystem
        // without POSIX permissions: nothing to do.
      }
    }
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS accounts (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE,
        secret TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        digest TEXT PRIMARY KEY,
        account_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS failures (
        name_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        until INTEGER NOT NULL
      );
      -- Where each account was last seen, per county. A position only means
      -- something inside the world it was walked in, so the seed is part of the
      -- key: signing in on a different seed starts at that seed's own start
      -- line instead of dropping the walker into a field they have never seen.
      CREATE TABLE IF NOT EXISTS positions (
        account_id INTEGER NOT NULL,
        seed TEXT NOT NULL,
        x REAL NOT NULL,
        y REAL NOT NULL,
        z REAL NOT NULL,
        yaw REAL NOT NULL,
        car INTEGER NOT NULL DEFAULT 0,
        -- Which car the account was using, where it stood and what was left in
        -- its tank, as one JSON line. A car's spot is the result of a walk, so
        -- it is remembered with the walker's position rather than with the
        -- county's seed: coming back puts both of them where they were left.
        car_state TEXT,
        -- What the walker is carrying, as one JSON line keyed by item name.
        -- Like the position, it belongs to the account and the county it was
        -- picked up in: the drums are in the bag, not in the browser.
        inventory TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, seed)
      );
    `);
    // A database from before the car record: add the column instead of making
    // every account walk its car back to the verge it was generated on.
    const columns = this.db.prepare('PRAGMA table_info(positions)').all().map((row) => row.name);
    if (!columns.includes('car_state')) {
      this.db.exec('ALTER TABLE positions ADD COLUMN car_state TEXT');
    }
    if (!columns.includes('inventory')) {
      this.db.exec('ALTER TABLE positions ADD COLUMN inventory TEXT');
    }
    this.insert = this.db.prepare(
      'INSERT INTO accounts (name, name_key, secret, created_at) VALUES (?, ?, ?, ?)',
    );
    this.byKey = this.db.prepare('SELECT id, name, secret FROM accounts WHERE name_key = ?');
    this.byId = this.db.prepare('SELECT id, name FROM accounts WHERE id = ?');
    this.createSession = this.db.prepare(
      'INSERT INTO sessions (digest, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    );
    this.sessionByDigest = this.db.prepare(
      'SELECT s.account_id, s.expires_at, a.name FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.digest = ?',
    );
    this.dropSession = this.db.prepare('DELETE FROM sessions WHERE digest = ?');
    this.purgeSessions = this.db.prepare('DELETE FROM sessions WHERE expires_at < ?');
    this.getFailure = this.db.prepare('SELECT count, until FROM failures WHERE name_key = ?');
    this.setFailure = this.db.prepare(
      'INSERT INTO failures (name_key, count, until) VALUES (?, ?, ?) ON CONFLICT(name_key) DO UPDATE SET count = excluded.count, until = excluded.until',
    );
    this.clearFailure = this.db.prepare('DELETE FROM failures WHERE name_key = ?');
    this.savePosition = this.db.prepare(
      `INSERT INTO positions (account_id, seed, x, y, z, yaw, car, car_state, inventory, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, seed) DO UPDATE SET
         x = excluded.x, y = excluded.y, z = excluded.z,
         yaw = excluded.yaw, car = excluded.car,
         -- A client that says nothing about the car (an old build, or a walk
         -- with no car in it yet) must not wipe what is already remembered.
         car_state = COALESCE(excluded.car_state, positions.car_state),
         -- An empty bag is a real value (the walker emptied it), so the
         -- difference between "said nothing" and "said zero" is kept: null
         -- leaves the row alone.
         inventory = COALESCE(excluded.inventory, positions.inventory),
         updated_at = excluded.updated_at`,
    );
    this.positionFor = this.db.prepare(
      'SELECT x, y, z, yaw, car, car_state, inventory, updated_at FROM positions WHERE account_id = ? AND seed = ?',
    );
  }

  createAccount(name, nameKey, secret) {
    const info = this.insert.run(name, nameKey, secret, Date.now());
    return { id: Number(info.lastInsertRowid), name };
  }

  findByNameKey(nameKey) {
    return this.byKey.get(nameKey) ?? null;
  }

  findById(id) {
    return this.byId.get(id) ?? null;
  }

  openSession(digest, accountId) {
    const now = Date.now();
    this.purgeSessions.run(now);
    this.createSession.run(digest, accountId, now, now + SESSION_DAYS * 86400000);
  }

  readSession(digest) {
    const row = this.sessionByDigest.get(digest);
    if (!row) return null;
    if (row.expires_at < Date.now()) {
      this.dropSession.run(digest);
      return null;
    }
    return { id: row.account_id, name: row.name };
  }

  closeSession(digest) {
    this.dropSession.run(digest);
  }

  /** How long this name is locked out for, in ms; 0 when it is free to try. */
  lockRemaining(nameKey) {
    const row = this.getFailure.get(nameKey);
    if (!row) return 0;
    const left = row.until - Date.now();
    return left > 0 ? left : 0;
  }

  noteFailure(nameKey) {
    const now = Date.now();
    const row = this.getFailure.get(nameKey);
    // A name that is already locked stays locked for the rest of its sentence:
    // hammering the form must not reset the sentence to zero.
    if (row && row.until > now) return;
    // A lock that has run out starts a fresh count.
    const count = (row && row.until > 0 ? 0 : row?.count ?? 0) + 1;
    const locked = count >= MAX_ATTEMPTS;
    this.setFailure.run(nameKey, locked ? 0 : count, locked ? now + LOCK_MINUTES * 60000 : 0);
  }

  clearFailures(nameKey) {
    this.clearFailure.run(nameKey);
  }

  /**
   * Remembers where an account left the county. Called on every disconnect and
   * a few times a minute while connected, so a crash costs at most the last
   * autosave. Values arrive from the network, so they are vetted here rather
   * than trusted: a non-finite coordinate would poison the table forever.
   */
  writePosition(accountId, seed, { x, y, z, yaw, car, carState, inventory }) {
    const ok = [x, y, z].every((v) => Number.isFinite(v) && Math.abs(v) < 1e7);
    if (!ok) return false;
    this.savePosition.run(
      accountId,
      String(seed),
      Number(x),
      Number(y),
      Number(z),
      Number.isFinite(yaw) ? Number(yaw) : 0,
      car ? 1 : 0,
      vetCarState(carState),
      vetInventory(inventory),
      Date.now(),
    );
    return true;
  }

  readPosition(accountId, seed) {
    const row = this.positionFor.get(accountId, String(seed));
    if (!row) return null;
    return {
      x: row.x,
      y: row.y,
      z: row.z,
      yaw: row.yaw,
      car: Boolean(row.car),
      carState: parseCarState(row.car_state),
      inventory: parseInventory(row.inventory),
      updatedAt: row.updated_at,
    };
  }
}

/**
 * The one car a player can be using, as JSON, or null when the record is not
 * worth keeping. Everything in it crosses the network, so every field is
 * checked: a car key names a world object, and a coordinate that is not a
 * finite number would park a car inside the void forever.
 */
function vetCarState(carState) {
  if (!carState || typeof carState !== 'object') return null;
  const key = typeof carState.worldKey === 'string' ? carState.worldKey.slice(0, 64) : '';
  // `car:<z a plan fell at>:<side>` — see World.getVehiclePlans(). Nothing else
  // can name a car, so nothing else is worth storing.
  if (!/^car:-?\d+:-?1$/.test(key)) return null;
  const finite = (value, limit = 1e7) =>
    Number.isFinite(Number(value)) && Math.abs(Number(value)) < limit ? Number(value) : null;
  const x = finite(carState.x);
  const y = finite(carState.y);
  const z = finite(carState.z);
  if (x === null || z === null) return null;
  const fuel = Number(carState.fuel);
  const colour = Number(carState.color);
  return JSON.stringify({
    worldKey: key,
    x,
    y: y ?? 0,
    z,
    yaw: finite(carState.yaw, 1e4) ?? 0,
    fuel: Number.isFinite(fuel) ? Math.max(0, Math.min(1e6, Math.round(fuel))) : 0,
    color: Number.isFinite(colour) ? Math.max(0, Math.min(63, Math.floor(colour))) : 0,
    abandoned: Boolean(carState.abandoned),
    driving: Boolean(carState.driving),
  });
}

/**
 * The carried bag as it arrives from a client: only known item names, small
 * whole counts, and a total that fits the cap. The weights live in the client
 * (player/inventory.js) and in constants.js; they are repeated here on purpose,
 * because the server must not believe a number it was handed.
 */
const ITEM_WEIGHTS = { barrel_empty: 5, barrel_full: 5 };
const INVENTORY_CAP = 20;

function vetInventory(inventory) {
  if (!inventory || typeof inventory !== 'object') return null;
  const clean = {};
  let total = 0;
  for (const [key, weight] of Object.entries(ITEM_WEIGHTS)) {
    const value = Number(inventory[key]);
    const count = Number.isFinite(value) ? Math.max(0, Math.min(999, Math.floor(value))) : 0;
    if (count <= 0) continue;
    if (total + count * weight > INVENTORY_CAP) return null;
    clean[key] = count;
    total += count * weight;
  }
  return JSON.stringify(clean);
}

function parseInventory(json) {
  if (typeof json !== 'string' || !json) return null;
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function parseCarState(json) {
  if (typeof json !== 'string' || !json) return null;
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

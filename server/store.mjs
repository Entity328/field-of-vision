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
        inventory TEXT NOT NULL DEFAULT '[]',
        -- The walker's body travels with the position: a reload must not heal
        -- a wound, and a fresh session should come back as hurt as it left.
        hp INTEGER NOT NULL DEFAULT 100,
        resist INTEGER NOT NULL DEFAULT 100,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, seed)
      );
      -- The world itself is shared across everyone in a county, so what changed
      -- in it belongs to the seed, not to an account: moved cars and other
      -- objects that stop being where the generator put them. The whole change
      -- set is one JSON blob per seed, so a new entity type never needs a
      -- migration.
      CREATE TABLE IF NOT EXISTS worldstate (
        seed TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      -- A walker's skin: one 64x64 PNG data URL per account. It lives outside
      -- the account row so a skin write never touches the credentials.
      CREATE TABLE IF NOT EXISTS skins (
        account_id INTEGER PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    // The inventory column was added later. A database made before that just
    // gets the column now; existing rows keep an empty list.
    try {
      this.db.exec("ALTER TABLE positions ADD COLUMN inventory TEXT NOT NULL DEFAULT '[]'");
    } catch {
      // Column already present: fine.
    }
    // Health joined the row later, after a bug report: refreshing the page used
    // to refill both bars because nothing about the body was ever stored.
    for (const [column, fallback] of [['hp', 100], ['resist', 100]]) {
      try {
        this.db.exec(`ALTER TABLE positions ADD COLUMN ${column} INTEGER NOT NULL DEFAULT ${fallback}`);
      } catch {
        // Column already present: fine.
      }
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
      `INSERT INTO positions (account_id, seed, x, y, z, yaw, car, inventory, hp, resist, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, seed) DO UPDATE SET
         x = excluded.x, y = excluded.y, z = excluded.z,
         yaw = excluded.yaw, car = excluded.car,
         inventory = excluded.inventory, hp = excluded.hp,
         resist = excluded.resist, updated_at = excluded.updated_at`,
    );
    this.positionFor = this.db.prepare(
      'SELECT x, y, z, yaw, car, inventory, hp, resist, updated_at FROM positions WHERE account_id = ? AND seed = ?',
    );
    this.saveWorldState = this.db.prepare(
      `INSERT INTO worldstate (seed, data, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(seed) DO UPDATE SET
         data = excluded.data, updated_at = excluded.updated_at`,
    );
    this.worldStateFor = this.db.prepare(
      'SELECT data, updated_at FROM worldstate WHERE seed = ?',
    );
    this.saveSkin = this.db.prepare(
      `INSERT INTO skins (account_id, data, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET
         data = excluded.data, updated_at = excluded.updated_at`,
    );
    this.skinFor = this.db.prepare('SELECT data FROM skins WHERE account_id = ?');
    this.deleteSkin = this.db.prepare('DELETE FROM skins WHERE account_id = ?');
    this.allSkins = this.db.prepare('SELECT account_id, data FROM skins');
  }

  /** Stores a walker's skin data URL (already validated by the caller). */
  writeSkin(accountId, dataUrl) {
    this.saveSkin.run(accountId, String(dataUrl), Date.now());
  }

  /** The skin data URL for one account, or null. */
  readSkin(accountId) {
    const row = this.skinFor.get(accountId);
    return row?.data ?? null;
  }

  /** Drops the stored skin: the generated default takes over again. */
  clearSkin(accountId) {
    this.deleteSkin.run(accountId);
  }

  /** Every stored skin as { accountId: dataUrl }, for the county's first hello. */
  readAllSkins() {
    const out = {};
    for (const row of this.allSkins.all()) out[row.account_id] = row.data;
    return out;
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
  writePosition(accountId, seed, { x, y, z, yaw, car, inventory, hp, resist }) {
    const ok = [x, y, z].every((v) => Number.isFinite(v) && Math.abs(v) < 1e7);
    if (!ok) return false;
    const inventoryText = Array.isArray(inventory)
      ? JSON.stringify(inventory.slice(0, 64))
      : '[]';
    this.savePosition.run(
      accountId,
      String(seed),
      Number(x),
      Number(y),
      Number(z),
      Number.isFinite(yaw) ? Number(yaw) : 0,
      car ? 1 : 0,
      inventoryText,
      Number.isFinite(hp) ? Math.max(0, Math.min(1000, Math.round(hp))) : 100,
      Number.isFinite(resist) ? Math.max(0, Math.min(1000, Math.round(resist))) : 100,
      Date.now(),
    );
    return true;
  }

  readPosition(accountId, seed) {
    const row = this.positionFor.get(accountId, String(seed));
    if (!row) return null;
    let inventory = [];
    try {
      const parsed = JSON.parse(row.inventory);
      if (Array.isArray(parsed)) inventory = parsed;
    } catch {
      // A corrupt payload is treated as an empty inventory.
    }
    return {
      x: row.x,
      y: row.y,
      z: row.z,
      yaw: row.yaw,
      car: Boolean(row.car),
      inventory,
      hp: Number.isFinite(row.hp) ? row.hp : 100,
      resist: Number.isFinite(row.resist) ? row.resist : 100,
      updatedAt: row.updated_at,
    };
  }

  /**
   * Records what changed in one county (one seed). The world is shared across
   * every account in it, so the blob is keyed by seed alone. `data` is a JSON
   * object whose keys are worldKeys (e.g. "car:2566:-1") and whose values are
   * the current {x,y,z,yaw}. Only changed objects are stored; everything the
   * generator would place anyway is left to the generator.
   */
  writeWorldState(seed, data) {
    if (!seed || typeof data !== 'object') return false;
    const text = JSON.stringify(data);
    if (!text || text.length > 200000) return false;
    this.saveWorldState.run(String(seed).slice(0, 24), text, Date.now());
    return true;
  }

  /** The whole change-set for a county, or null when nothing has been saved. */
  readWorldState(seed) {
    if (!seed) return null;
    const row = this.worldStateFor.get(String(seed).slice(0, 24));
    if (!row) return null;
    try {
      return JSON.parse(row.data);
    } catch {
      return null;
    }
  }
}

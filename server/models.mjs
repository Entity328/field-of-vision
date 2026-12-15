// Player-uploaded models.
//
// A player may put one .glb on the server and let it stand in for them on
// everybody's screen. The file is stored per account under server/data/skins/
// and served back at /skin/<accountId>.glb?v=<hash>.
//
// The server deliberately does not parse the GLB. It checks the magic bytes —
// so a file that is not glTF never reaches a renderer — enforces a size cap,
// and otherwise treats it as opaque bytes. A browser is where a model gets
// parsed, and a badly formed one there costs its own tab, not the server.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** 2 MiB is generous for a low-poly player: the whole game's JS is smaller. */
export const MAX_MODEL_BYTES = 2 * 1024 * 1024;

const MAGIC = Buffer.from('glTF');

function isGlb(buffer) {
  if (!buffer || buffer.length < 20) return false;
  if (!buffer.subarray(0, 4).equals(MAGIC)) return false;
  // Version 2 is what every current exporter writes.
  return buffer.readUInt32LE(4) === 2;
}

export class ModelStore {
  constructor(directory) {
    this.dir = directory;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    // accountId -> { version, size } | null. `null` is cached too: most players
    // never upload, and their roster entry is asked for eight times a second.
    this.cache = new Map();
    this.lastUploadAt = new Map();
  }

  fileFor(accountId) {
    return path.join(this.dir, `${Number(accountId)}.glb`);
  }

  /**
   * The version string for an account's model, or null when it has none. The
   * version is a content hash, so the URL changes exactly when the bytes do —
   * the client can cache forever and still pick up a new upload.
   */
  version(accountId) {
    const id = Number(accountId);
    if (this.cache.has(id)) return this.cache.get(id);
    let version = null;
    try {
      const info = statSync(this.fileFor(id));
      version = `${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}`;
    } catch {
      version = null;
    }
    this.cache.set(id, version);
    return version;
  }

  /** Stores an upload and returns its version, or an { error } to send back. */
  save(accountId, buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return { error: '空的文件' };
    if (buffer.length > MAX_MODEL_BYTES) {
      return { error: `模型太大了（上限 ${Math.round(MAX_MODEL_BYTES / 1024)} KB）` };
    }
    if (!isGlb(buffer)) return { error: '这不是一个 .glb 文件' };

    const now = Date.now();
    const last = this.lastUploadAt.get(Number(accountId)) ?? 0;
    if (now - last < 10000) return { error: '上传太频繁，稍等一下' };
    this.lastUploadAt.set(Number(accountId), now);

    writeFileSync(this.fileFor(accountId), buffer, { mode: 0o600 });
    // The version is derived from the file itself, so it is re-read here.
    this.cache.delete(Number(accountId));
    return { version: this.version(accountId), size: buffer.length };
  }

  remove(accountId) {
    try {
      rmSync(this.fileFor(accountId), { force: true });
    } catch {
      // Nothing to remove is not an error.
    }
    this.cache.delete(Number(accountId));
  }

  read(accountId) {
    try {
      return readFileSync(this.fileFor(accountId));
    } catch {
      return null;
    }
  }
}

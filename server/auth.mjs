// Accounts: passwords are never stored. Each account keeps a scrypt digest of
// the password with its own 16-byte random salt, and the digest is compared in
// constant time. This is the same construction every password store has used
// since bcrypt/scrypt became the baseline (OWASP: scrypt N=2^15, r=8, p=1).
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const N = 32768;
const R = 8;
const P = 1;
const KEY_BYTES = 64;
const SALT_BYTES = 16;

export function hashPassword(password) {
  const salt = randomBytes(SALT_BYTES);
  const key = scryptSync(password, salt, KEY_BYTES, {
    N,
    r: R,
    p: P,
    maxmem: 96 * 1024 * 1024,
  });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, keyB64] = parts;
  const salt = Buffer.from(saltB64, 'base64');
  const expected = Buffer.from(keyB64, 'base64');
  if (expected.length !== KEY_BYTES) return false;
  const actual = scryptSync(password, salt, KEY_BYTES, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: 96 * 1024 * 1024,
  });
  // Constant time: an attacker learns nothing from how long a wrong password
  // took to be rejected.
  return timingSafeEqual(actual, expected);
}

/** Session tokens are random; only their digest is written to the database. */
export function newSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function digestToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

const NAME_PATTERN = /^[\p{L}\p{N}_-]{2,16}$/u;

export function validateName(name) {
  if (typeof name !== 'string') return '名字必须是文字';
  const trimmed = name.trim();
  if (trimmed.length < 2) return '名字至少 2 个字符';
  if (trimmed.length > 16) return '名字最多 16 个字符';
  if (!NAME_PATTERN.test(trimmed)) return '只能使用字母、数字、下划线、连字符或汉字';
  return null;
}

export function validatePassword(password) {
  if (typeof password !== 'string') return '密码不能为空';
  if (password.length < 8) return '密码至少 8 位';
  if (password.length > 200) return '密码太长';
  return null;
}

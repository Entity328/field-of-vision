// TLS for user information in transit.
//
// The county itself is a game, but the door is not: passwords, session cookies
// and every WebSocket frame carry somebody's identity. Plain HTTP puts all of
// that on the wire in the clear — fine on a loopback cable, not on a LAN and
// certainly not on the open internet.
//
// Key exchange is post-quantum. A quantum computer cannot read today's traffic,
// but it can record it now and decrypt it later ("harvest now, decrypt later"),
// which is exactly the threat that matters for a password typed today. TLS 1.3
// with the hybrid group X25519MLKEM768 closes that: the session key needs both
// X25519 *and* ML-KEM-768 to be broken.
//
// What this file is honest about
// ------------------------------
// * ML-KEM-1024 exists in this Node's OpenSSL and works as a raw KEM, but it is
//   not offered as a TLS group: `SecP256r1MLKEM1024` (and the standalone 1024
//   groups) are rejected with "Failed to set ECDH curve" by the OpenSSL 3.5
//   build that ships here. X25519MLKEM768 is the group browsers actually
//   negotiate, and it is the one used by default. `WF_TLS_GROUPS` can override
//   the preference list; a group the local OpenSSL cannot do is dropped with a
//   warning instead of taking the server down.
// * ML-KEM is a key-encapsulation mechanism, not a password hash. It has no role
//   in how passwords are stored — `auth.mjs` keeps scrypt for that, and quantum
//   computers do not break it (Grover only halves the exponent).
import { readFileSync, existsSync } from 'node:fs';
import { createSecureContext } from 'node:tls';

/** Preference order: hybrid PQ first, classical fallbacks for old clients. */
const DEFAULT_GROUPS = ['X25519MLKEM768', 'X25519', 'P-256'];

function readSecret(envName) {
  const file = process.env[envName];
  if (!file) return null;
  if (!existsSync(file)) {
    throw new Error(`${envName} points at ${file}, which does not exist`);
  }
  return readFileSync(file);
}

/**
 * TLS options when a certificate is configured, otherwise null (plain HTTP,
 * exactly as before — a box behind a reverse proxy that terminates TLS should
 * stay on the old behaviour).
 */
export function tlsOptions() {
  const cert = readSecret('WF_TLS_CERT');
  const key = readSecret('WF_TLS_KEY');
  if (!cert && !key) return null;
  if (!cert || !key) {
    throw new Error('WF_TLS_CERT and WF_TLS_KEY must be set together');
  }

  const requested = (process.env.WF_TLS_GROUPS ?? DEFAULT_GROUPS.join(':'))
    .split(':')
    .map((name) => name.trim())
    .filter(Boolean);

  // Drop groups this OpenSSL cannot create a server for, so one unknown name in
  // the list (or a 1024-bit hybrid this build does not implement) cannot stop
  // the server from starting.
  const usable = [];
  for (const name of requested) {
    try {
      createSecureContext({ ecdhCurve: name });
      usable.push(name);
    } catch {
      console.warn(`[tls] 这台机器的 OpenSSL 不支持密钥交换组 ${name}，已跳过`);
    }
  }
  if (!usable.length) {
    throw new Error('WF_TLS_GROUPS 里没有一个可用的密钥交换组');
  }
  if (!usable.some((name) => /KEM|KYBER/i.test(name))) {
    console.warn('[tls] 没有后量子混合组可用：这条连接的后量子保护是关闭的');
  }

  const options = {
    cert,
    key,
    minVersion: 'TLSv1.3',
    ecdhCurve: usable.join(':'),
    // Tunnel negotiation is cheap; keep the handshake honest.
    honorCipherOrder: true,
  };
  const ca = readSecret('WF_TLS_CA');
  if (ca) options.ca = ca;
  return options;
}

/** One line about which post-quantum group a live socket settled on. */
export function describeTls(socket) {
  if (!socket || typeof socket.getEphemeralKeyInfo !== 'function') return '';
  const info = socket.getEphemeralKeyInfo();
  if (!info) return '';
  const name = info.name ?? info.type ?? 'unknown';
  const quantum = /KEM|KYBER/i.test(String(name));
  return `${name}${quantum ? ' (post-quantum hybrid)' : ' (classical)'}`;
}

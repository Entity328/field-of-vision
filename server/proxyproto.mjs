// PROXY protocol (HAProxy) — the one way a plain TCP tunnel can still tell us
// where a connection really came from.
//
// A TCP forwarder like `frpc` (type = "tcp") opens a second connection to us
// and copies bytes; the client's address is not part of HTTP, so behind such a
// tunnel every visitor looks like 127.0.0.1. The standard escape hatch is that
// the forwarder writes a short preamble *before* the protocol data:
//
//   v1 (text):  "PROXY TCP4 203.0.113.9 10.0.0.2 51234 443\r\n"
//   v2 (binary): a 12-byte signature, a 4-byte header, then addresses
//
// frp sends v1 when a proxy sets `proxyProtocolVersion = "v1"`; nginx,
// HAProxy, and most load balancers can send either. Parsing it is cheap, but it
// changes how connections are accepted, so it is opt-in: WF_PROXY_PROTOCOL=1.
import { isIPv4, isIPv6 } from 'node:net';

const V2_SIGNATURE = Buffer.from([
  0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a,
]);

const V1_START = 'PROXY ';

function matchesV1Prefix(buffer) {
  const take = Math.min(buffer.length, V1_START.length);
  for (let i = 0; i < take; i += 1) {
    if (buffer[i] !== V1_START.charCodeAt(i)) return false;
  }
  return true;
}

function matchesV2Prefix(buffer) {
  const take = Math.min(buffer.length, V2_SIGNATURE.length);
  for (let i = 0; i < take; i += 1) {
    if (buffer[i] !== V2_SIGNATURE[i]) return false;
  }
  return true;
}

/**
 * True when the bytes so far could still turn out to be a PROXY header — which
 * includes the case of a header that has only partly arrived.
 *
 * This is what lets the server auto-detect: a normal HTTP request ("GET ...")
 * fails both prefix tests immediately, so it is passed straight through with no
 * configuration at all.
 */
export function looksLikeProxyProtocol(buffer) {
  if (!buffer || buffer.length === 0) return true;
  return matchesV1Prefix(buffer) || matchesV2Prefix(buffer);
}

/**
 * Parses as much of a PROXY header as has arrived.
 *
 * Returns `{ done: false }` while more bytes are needed, `{ source: null }` when
 * the preamble was present but carried no address (LOCAL/UNKNOWN), and
 * `{ source, rest }` with whatever followed the header.
 */
export function parseProxyHeader(buffer) {
  if (!looksLikeProxyProtocol(buffer)) {
    // Not a preamble at all: hand the bytes straight on.
    return { done: true, source: null, rest: buffer };
  }

  if (buffer.length >= 6 && buffer.subarray(0, 6).toString('latin1') === 'PROXY ') {
    const end = buffer.indexOf('\r\n');
    if (end < 0) {
      // A v1 line is short; refuse to buffer a flood.
      return end < 0 && buffer.length > 200 ? { done: true, source: null, rest: buffer } : { done: false };
    }
    const line = buffer.subarray(0, end).toString('latin1');
    const rest = buffer.subarray(end + 2);
    const parts = line.split(' ');
    // "PROXY UNKNOWN" and malformed lines mean: no address, keep going.
    if (parts.length < 6 || parts[1] === 'UNKNOWN') return { done: true, source: null, rest };
    const source = parts[2];
    if (!isIPv4(source) && !isIPv6(source)) return { done: true, source: null, rest };
    return { done: true, source, rest };
  }

  if (buffer.length >= 12 && buffer.subarray(0, 12).equals(V2_SIGNATURE)) {
    if (buffer.length < 16) return { done: false };
    const versionCommand = buffer[12];
    const family = buffer[13];
    const length = buffer.readUInt16BE(14);
    if (buffer.length < 16 + length) return { done: false };
    const rest = buffer.subarray(16 + length);
    // High nibble 0x2 means PROXY (0x0 is LOCAL: a health check, no address).
    if ((versionCommand >> 4) !== 0x2) return { done: true, source: null, rest };
    const body = buffer.subarray(16, 16 + length);
    // Family 0x1 = IPv4 over TCP, 0x2 = IPv6 over TCP.
    if (family === 0x11 && length >= 12) {
      return { done: true, source: `${body[0]}.${body[1]}.${body[2]}.${body[3]}`, rest };
    }
    if (family === 0x21 && length >= 36) {
      const parts = [];
      for (let i = 0; i < 16; i += 2) parts.push(body.readUInt16BE(i).toString(16));
      return { done: true, source: parts.join(':'), rest };
    }
    return { done: true, source: null, rest };
  }

  // A partial v1/v2 prefix: wait for the rest of it.
  return { done: false };
}

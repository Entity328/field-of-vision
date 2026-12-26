// A tiny WebSocket player for tests: enough of RFC 6455 to open a socket with
// extra headers, send a text frame, and read the JSON the server sends back.
// The game's protocol is JSON text in both directions, so nothing else is
// needed — no fragmentation, no binary, no compression.
import net from 'node:net';
import { randomBytes } from 'node:crypto';

/** One masked client frame. Payloads in these tests are small. */
function encodeFrame(text) {
  const payload = Buffer.from(text);
  const mask = randomBytes(4);
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, 0x80 | payload.length]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  }
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) masked[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

/**
 * Opens a socket and performs the upgrade. `headers` are extra request headers,
 * which is how the tests pretend to arrive through a tunnel.
 */
export function openSocket({ port, host = '127.0.0.1', cookie, headers = {}, preamble = '' } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, host, () => {
      // A test may need to present a different Host — that is how an opaque
      // tunnel looks to the server (loopback socket, public name).
      const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
      const hostHeader = lower.host ?? `${host}:${port}`;
      const extra = Object.entries(lower)
        .filter(([key]) => key !== 'host')
        .map(([key, value]) => `${key}: ${value}\r\n`)
        .join('');
      socket.write(
        // A PROXY protocol preamble, when given, goes before everything: the
        // server's front server sniffs it and takes the source address from it.
        preamble +
        `GET /ws HTTP/1.1\r\nHost: ${hostHeader}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n` +
          (cookie ? `Cookie: ${cookie}\r\n` : '') +
          extra +
          '\r\n',
      );
    });

    let buffered = Buffer.alloc(0);
    let upgraded = false;
    const messages = [];
    const waiters = [];

    const flush = () => {
      for (let i = 0; i < waiters.length; i += 1) {
        const waiter = waiters[i];
        const found = messages.find((m) => waiter.match(m));
        if (found) {
          waiters.splice(i, 1);
          i -= 1;
          waiter.resolve(found);
        }
      }
    };

    const parseFrames = () => {
      for (;;) {
        if (buffered.length < 2) return;
        const opcode = buffered[0] & 0x0f;
        const masked = (buffered[1] & 0x80) !== 0;
        let length = buffered[1] & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffered.length < 4) return;
          length = buffered.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (buffered.length < 10) return;
          length = Number(buffered.readBigUInt64BE(2));
          offset = 10;
        }
        const maskOffset = masked ? 4 : 0;
        if (buffered.length < offset + maskOffset + length) return;
        let payload = buffered.subarray(offset + maskOffset, offset + maskOffset + length);
        if (masked) {
          const mask = buffered.subarray(offset, offset + 4);
          payload = Buffer.from(payload);
          for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
        }
        buffered = buffered.subarray(offset + maskOffset + length);
        if (opcode === 0x1) {
          try {
            messages.push(JSON.parse(payload.toString('utf8')));
          } catch {
            // Not JSON: ignore.
          }
          flush();
        } else if (opcode === 0x8) {
          socket.destroy();
          return;
        }
      }
    };

    socket.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      if (!upgraded) {
        const end = buffered.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = buffered.subarray(0, end).toString('latin1');
        const rest = buffered.subarray(end + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) {
          reject(new Error(`upgrade refused: ${head.split('\r\n')[0]}`));
          return;
        }
        upgraded = true;
        buffered = Buffer.alloc(0);
        resolve({
          send: (obj) => socket.write(encodeFrame(JSON.stringify(obj))),
          /** Resolves with the first message (past or future) matching `match`. */
          next: (match, timeoutMs = 3000) =>
            new Promise((resolveMessage, rejectMessage) => {
              const already = messages.find(match);
              if (already) {
                resolveMessage(already);
                return;
              }
              const waiter = { match, resolve: resolveMessage };
              waiters.push(waiter);
              setTimeout(() => {
                const at = waiters.indexOf(waiter);
                if (at >= 0) {
                  waiters.splice(at, 1);
                  rejectMessage(new Error('timed out waiting for a message'));
                }
              }, timeoutMs);
            }),
          /** Forgets messages already received, so `next` only sees new ones. */
          clear: () => {
            messages.length = 0;
          },
          close: () => socket.destroy(),
        });
        if (rest.length) {
          buffered = rest;
          parseFrames();
        }
        return;
      }
      parseFrames();
    });
    socket.on('error', reject);
    setTimeout(() => { if (!upgraded) reject(new Error('ws upgrade timeout')); }, 5000);
  });
}

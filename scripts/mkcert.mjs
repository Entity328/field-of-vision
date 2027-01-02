#!/usr/bin/env node
// Generates a self-signed certificate for local use, so `WF_TLS_CERT` /
// `WF_TLS_KEY` have something to point at. No dependencies: it shells out to
// the openssl CLI that ships with the OS.
//
//   node scripts/mkcert.mjs                 # localhost + this machine's IPv4s
//   node scripts/mkcert.mjs 192.168.3.23    # add an explicit address
//
// The result is a *self-signed* certificate: browsers will show a warning until
// you trust it, and a phone will refuse it outright unless the certificate is
// installed. For anything beyond a LAN, use a real certificate (e.g. Let's
// Encrypt) — the server code is the same either way.
import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, chmodSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'certs');
const certPath = path.join(outDir, 'cert.pem');
const keyPath = path.join(outDir, 'key.pem');

// Flags are not addresses: `--force` used to end up in the subjectAltName list
// and made openssl fail with "bad ip address".
const extra = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
const addresses = new Set(['127.0.0.1', '::1']);
for (const list of Object.values(networkInterfaces())) {
  for (const net of list ?? []) {
    if (net.family === 'IPv4' && !net.internal) addresses.add(net.address);
  }
}
for (const value of extra) addresses.add(value);

const san = [...addresses].map((ip) => (ip.includes(':') ? `IP:${ip}` : `IP:${ip}`)).join(',');
const altNames = `DNS:localhost,${san}`;

mkdirSync(outDir, { recursive: true });
if (existsSync(certPath) && !process.argv.includes('--force')) {
  console.log(`已存在：${certPath}\n要重新生成加 --force`);
  process.exit(0);
}

execFileSync(
  'openssl',
  [
    'req', '-x509',
    '-newkey', 'rsa:2048',
    '-keyout', keyPath,
    '-out', certPath,
    '-days', '825',
    '-nodes',
    '-subj', '/CN=wheatfield',
    '-addext', `subjectAltName=${altNames}`,
  ],
  { stdio: 'inherit' },
);
chmodSync(keyPath, 0o600);

console.log(`\n证书：${certPath}`);
console.log(`私钥：${keyPath}  (权限 600)`);
console.log(`覆盖地址：${altNames}`);
console.log('\n启动：');
console.log(`  WF_TLS_CERT=${certPath} WF_TLS_KEY=${keyPath} npm start`);

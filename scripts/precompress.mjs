// Writes .br and .gz siblings for every compressible asset in dist/, so the
// static server can hand a browser ~3-4x fewer bytes without doing any work at
// request time. Run automatically as `postbuild`; uses only node:zlib.
//
// Nothing about the game changes — the plain files stay, and a client that does
// not send Accept-Encoding still gets them. This is pure transfer size.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, gzipSync, constants as zlibConstants } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.map']);
const SKIP_BELOW = 1024; // compressing a tiny file can grow it

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

let rawTotal = 0;
let brTotal = 0;
let gzTotal = 0;
const files = walk(dist).filter((file) => {
  const ext = path.extname(file);
  // Never re-compress our own output.
  return COMPRESSIBLE.has(ext) && !file.endsWith('.br') && !file.endsWith('.gz');
});

for (const file of files) {
  const info = statSync(file);
  if (info.size < SKIP_BELOW) continue;
  const buf = readFileSync(file);
  const br = brotliCompressSync(buf, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: buf.length,
    },
  });
  const gz = gzipSync(buf, { level: 9 });
  writeFileSync(`${file}.br`, br);
  writeFileSync(`${file}.gz`, gz);
  rawTotal += buf.length;
  brTotal += br.length;
  gzTotal += gz.length;
}

if (rawTotal > 0) {
  const pct = (n) => `${(100 - (n / rawTotal) * 100).toFixed(1)}%`;
  console.log(
    `precompress: ${files.length} files  raw ${(rawTotal / 1024).toFixed(0)} KB` +
      ` → br ${(brTotal / 1024).toFixed(0)} KB (-${pct(brTotal)}),` +
      ` gz ${(gzTotal / 1024).toFixed(0)} KB (-${pct(gzTotal)})`,
  );
}

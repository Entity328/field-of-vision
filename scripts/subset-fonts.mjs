// Rebuilds the two self-hosted fonts in public/fonts.
//
// The game only ever renders a fixed set of sentences, so shipping the full
// 15 MB CJK font (or the ~200 unicode-range shards that @fontsource emits) is
// wasteful. This script takes the full Google font for the four weights the
// stylesheet asks for, keeps only the characters that appear in index.html and
// src/, and writes small woff2 files.
//
// Usage: node scripts/subset-fonts.mjs
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import subsetFont from 'subset-font';

const CACHE = '/tmp/wheatfield-fonts';
const OUT = 'public/fonts';

// Google's CSS API hands out static instances to a plain user agent. Open one
// of these URLs in a browser if the version segment ever changes.
const SOURCES = [
  ['serif', 400, 'https://fonts.gstatic.com/s/notoserifsc/v36/H4cyBXePl9DZ0Xe7gG9cyOj7uK2-n-D2rd4FY7SCqyWv.ttf'],
  ['serif', 500, 'https://fonts.gstatic.com/s/notoserifsc/v36/H4cyBXePl9DZ0Xe7gG9cyOj7uK2-n-D2rd4FY7SwqyWv.ttf'],
  ['serif', 600, 'https://fonts.gstatic.com/s/notoserifsc/v36/H4cyBXePl9DZ0Xe7gG9cyOj7uK2-n-D2rd4FY7RcrCWv.ttf'],
  ['serif', 700, 'https://fonts.gstatic.com/s/notoserifsc/v36/H4cyBXePl9DZ0Xe7gG9cyOj7uK2-n-D2rd4FY7RlrCWv.ttf'],
  ['sans', 400, 'https://fonts.gstatic.com/s/notosanssc/v41/k3kCo84MPvpLmixcA63oeAL7Iqp5IZJF9bmaG9_FnYw.ttf'],
  ['sans', 500, 'https://fonts.gstatic.com/s/notosanssc/v41/k3kCo84MPvpLmixcA63oeAL7Iqp5IZJF9bmaG-3FnYw.ttf'],
  ['sans', 600, 'https://fonts.gstatic.com/s/notosanssc/v41/k3kCo84MPvpLmixcA63oeAL7Iqp5IZJF9bmaGwHCnYw.ttf'],
  ['sans', 700, 'https://fonts.gstatic.com/s/notosanssc/v41/k3kCo84MPvpLmixcA63oeAL7Iqp5IZJF9bmaGzjCnYw.ttf'],
];

async function loadSource(family, weight, url) {
  const file = path.join(CACHE, `${family}-${weight}.ttf`);
  if (!existsSync(file)) {
    await mkdir(CACHE, { recursive: true });
    console.log('fetching', url);
    await fetch(url).then(async (response) => writeFile(file, Buffer.from(await response.arrayBuffer())));
  }
  return readFile(file);
}

/** Every character index.html or src/ can put on screen, plus plain ASCII. */
function collectText(files) {
  const chars = new Set();
  for (let code = 0x20; code <= 0x7e; code += 1) chars.add(String.fromCharCode(code));
  for (const file of files) {
    for (const char of readFileSync(file, 'utf8')) {
      if (char.codePointAt(0) > 0x7f) chars.add(char);
    }
  }
  return [...chars].sort().join('');
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const files = ['index.html', ...walk('src')];
const text = collectText(files);
console.log('characters:', text.length);

await mkdir(OUT, { recursive: true });
for (const [family, weight, url] of SOURCES) {
  const source = await loadSource(family, weight, url);
  const subset = await subsetFont(source, text, { targetFormat: 'woff2' });
  const target = path.join(OUT, `${family}-${weight}.woff2`);
  await writeFile(target, subset);
  console.log(`${target}: ${(subset.length / 1024).toFixed(1)} kB`);
}

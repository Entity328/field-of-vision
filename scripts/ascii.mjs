// Turns a PNG screenshot into a coarse text map, so the composition of a shot
// can be checked without opening it. Usage: node scripts/ascii.mjs shot.png [cols]
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

function decodePng(buffer) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  const idat = [];
  while (pos < buffer.length) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString('ascii', pos + 4, pos + 8);
    const data = buffer.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error('interlaced PNG is not supported');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + length;
  }
  if (bitDepth !== 8) throw new Error(`unsupported bit depth ${bitDepth}`);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  let rp = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[rp];
    rp += 1;
    const row = raw.subarray(rp, rp + stride);
    rp += stride;
    const prev = y ? out.subarray((y - 1) * stride, y * stride) : null;
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= channels ? prev[x - channels] : 0;
      let v = row[x];
      if (filter === 1) v = (v + a) & 255;
      else if (filter === 2) v = (v + b) & 255;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      cur[x] = v;
    }
  }
  return { width, height, channels, data: out };
}

function colorName(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const sat = max === 0 ? 0 : (max - min) / max;
  if (luma < 42) return 'K';
  if (sat < 0.14) return luma > 190 ? 'W' : 'r';
  let hue;
  const d = max - min;
  if (max === r) hue = ((g - b) / d) % 6;
  else if (max === g) hue = (b - r) / d + 2;
  else hue = (r - g) / d + 4;
  hue = ((hue * 60) + 360) % 360;
  if (hue >= 20 && hue < 50) return 'Y';
  if (hue >= 50 && hue < 80) return 'O';
  if (hue >= 80 && hue < 170) return 'G';
  if (hue >= 170 && hue < 260) return 'B';
  if (hue >= 260 && hue < 330) return 'M';
  return 'R';
}

const file = process.argv[2];
const cols = Number(process.argv[3] ?? 100);
if (!file) {
  console.error('usage: node scripts/ascii.mjs <png> [cols]');
  process.exit(1);
}
const { width, height, channels, data } = decodePng(readFileSync(file));
const cellW = width / cols;
const rows = Math.max(1, Math.round((height / width) * cols * 0.5));
const cellH = height / rows;
const ramp = ' .:-=+*#%@';
const lumaLines = [];
const colorLines = [];
let sum = 0;
let count = 0;
let dark = 0;
let bright = 0;
const hist = new Array(10).fill(0);
for (let row = 0; row < rows; row += 1) {
  let lumaLine = '';
  let colorLine = '';
  for (let col = 0; col < cols; col += 1) {
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    const x0 = Math.floor(col * cellW);
    const x1 = Math.max(x0 + 1, Math.floor((col + 1) * cellW));
    const y0 = Math.floor(row * cellH);
    const y1 = Math.max(y0 + 1, Math.floor((row + 1) * cellH));
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        const i = (y * width + x) * channels;
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        n += 1;
      }
    }
    r /= n;
    g /= n;
    b /= n;
    const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    sum += luma;
    count += 1;
    hist[Math.min(9, Math.floor(luma * 10))] += 1;
    if (luma < 0.18) dark += 1;
    if (luma > 0.82) bright += 1;
    lumaLine += ramp[Math.min(9, Math.floor(luma * 10))];
    colorLine += colorName(r, g, b);
  }
  lumaLines.push(lumaLine);
  colorLines.push(colorLine);
}
console.log(`${file}  ${width}x${height}  channels=${channels}`);
console.log(`mean luma ${(sum / count).toFixed(3)}  dark ${((dark / count) * 100).toFixed(0)}%  bright ${((bright / count) * 100).toFixed(0)}%`);
console.log(`histogram ${hist.map((v) => Math.round((v / count) * 100)).join(' ')}`);
console.log('\n-- luma --');
console.log(lumaLines.join('\n'));
console.log('\n-- colour (K=black W=white r=grey Y=yellow O=orange G=green B=blue M=magenta R=red) --');
console.log(colorLines.join('\n'));

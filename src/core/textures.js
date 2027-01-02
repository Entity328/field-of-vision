import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from 'three';
import { mulberry32 } from './random.js';

function canvas2d(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return { canvas, ctx: canvas.getContext('2d') };
}

function makeTexture(canvas, { srgb = true, repeat = true } = {}) {
  const texture = new CanvasTexture(canvas);
  if (srgb) texture.colorSpace = SRGBColorSpace;
  if (repeat) {
    texture.wrapS = RepeatWrapping;
    texture.wrapT = RepeatWrapping;
  }
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

function speckle(ctx, width, height, count, colors, rng, minR = 0.4, maxR = 2.6) {
  for (let i = 0; i < count; i += 1) {
    ctx.fillStyle = colors[Math.floor(rng() * colors.length)];
    const r = minR + rng() * (maxR - minR);
    ctx.globalAlpha = 0.08 + rng() * 0.45;
    ctx.beginPath();
    ctx.arc(rng() * width, rng() * height, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function grain(ctx, width, height, rng, amount = 0.08) {
  const image = ctx.getImageData(0, 0, width, height);
  const data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    const n = (rng() - 0.5) * 255 * amount;
    data[i] = Math.max(0, Math.min(255, data[i] + n));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + n));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + n));
  }
  ctx.putImageData(image, 0, 0);
}

let asphaltTexture;
export function getAsphaltTexture() {
  if (asphaltTexture) return asphaltTexture;
  const { canvas, ctx } = canvas2d(512, 512);
  const rng = mulberry32(9911);
  ctx.fillStyle = '#373a3b';
  ctx.fillRect(0, 0, 512, 512);
  speckle(ctx, 512, 512, 4200, ['#1d2021', '#55595a', '#6b6c68', '#242728'], rng, 0.3, 1.8);
  ctx.strokeStyle = 'rgba(16,18,19,0.24)';
  ctx.lineWidth = 1.1;
  for (let i = 0; i < 18; i += 1) {
    let x = rng() * 512;
    let y = rng() * 512;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let j = 0; j < 7; j += 1) {
      x += (rng() - 0.5) * 30;
      y += 8 + rng() * 34;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  grain(ctx, 512, 512, rng, 0.1);
  asphaltTexture = makeTexture(canvas);
  asphaltTexture.repeat.set(1, 1);
  return asphaltTexture;
}

let gravelTexture;
export function getGravelTexture() {
  if (gravelTexture) return gravelTexture;
  const { canvas, ctx } = canvas2d(256, 256);
  const rng = mulberry32(2211);
  ctx.fillStyle = '#857f6e';
  ctx.fillRect(0, 0, 256, 256);
  speckle(ctx, 256, 256, 2800, ['#625d4f', '#b0a58e', '#544f43', '#c8bda5', '#716b5c'], rng, 0.6, 3.2);
  grain(ctx, 256, 256, rng, 0.12);
  gravelTexture = makeTexture(canvas);
  gravelTexture.repeat.set(2, 7);
  return gravelTexture;
}

let sidingTexture;
export function getSidingTexture() {
  if (sidingTexture) return sidingTexture;
  const { canvas, ctx } = canvas2d(512, 512);
  const rng = mulberry32(719);
  ctx.fillStyle = '#f5f1e6';
  ctx.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y += 22) {
    const shade = 220 + Math.floor(rng() * 22);
    ctx.fillStyle = `rgb(${shade},${shade - 3},${shade - 8})`;
    ctx.fillRect(0, y, 512, 19);
    ctx.fillStyle = 'rgba(104,96,82,0.26)';
    ctx.fillRect(0, y + 19, 512, 3);
  }
  grain(ctx, 512, 512, rng, 0.05);
  sidingTexture = makeTexture(canvas);
  sidingTexture.repeat.set(2.2, 2.2);
  return sidingTexture;
}

let roofTexture;
export function getRoofTexture() {
  if (roofTexture) return roofTexture;
  const { canvas, ctx } = canvas2d(512, 512);
  const rng = mulberry32(5514);
  ctx.fillStyle = '#676c6b';
  ctx.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y += 34) {
    for (let x = -32; x < 512; x += 64) {
      const offset = Math.floor(y / 34) % 2 === 0 ? 0 : 32;
      const value = 83 + Math.floor(rng() * 32);
      ctx.fillStyle = `rgb(${value},${value + 1},${value})`;
      ctx.fillRect(x + offset + 1, y + 1, 61, 30);
      ctx.fillStyle = 'rgba(24,27,27,0.22)';
      ctx.fillRect(x + offset, y + 30, 64, 4);
    }
  }
  grain(ctx, 512, 512, rng, 0.09);
  roofTexture = makeTexture(canvas);
  roofTexture.repeat.set(2.4, 1.8);
  return roofTexture;
}

let woodTexture;
export function getWoodTexture() {
  if (woodTexture) return woodTexture;
  const { canvas, ctx } = canvas2d(256, 512);
  const rng = mulberry32(8701);
  ctx.fillStyle = '#7c5c3a';
  ctx.fillRect(0, 0, 256, 512);
  for (let x = 0; x < 256; x += 32) {
    const value = 98 + Math.floor(rng() * 50);
    ctx.fillStyle = `rgb(${value + 20},${value - 10},${value - 42})`;
    ctx.fillRect(x + 1, 0, 29, 512);
    ctx.fillStyle = 'rgba(35,25,16,0.22)';
    ctx.fillRect(x + 29, 0, 3, 512);
  }
  ctx.strokeStyle = 'rgba(42,27,14,0.22)';
  for (let i = 0; i < 40; i += 1) {
    const x = rng() * 256;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.bezierCurveTo(x + rng() * 12, 160, x - rng() * 8, 350, x + rng() * 10, 512);
    ctx.stroke();
  }
  grain(ctx, 256, 512, rng, 0.08);
  woodTexture = makeTexture(canvas);
  woodTexture.repeat.set(1, 2);
  return woodTexture;
}

let windowTexture;
/**
 * A window, drawn with an alpha channel: the frame and the mullions are solid
 * wood, the panes are clear glass (alpha ~0.2) with a warm interior glow and a
 * diagonal reflection. The texture is used as both `map` and `emissiveMap`, so
 * the glow only lands on the glass and the frame stays matte.
 */
export function getWindowTexture() {
  if (windowTexture) return windowTexture;
  const { canvas, ctx } = canvas2d(256, 320);
  // Start transparent: every texel the frame does not cover is glass.
  ctx.clearRect(0, 0, 256, 320);

  // Clear glass: a cool blue-grey wash, thin enough to look through.
  const glassGradient = ctx.createLinearGradient(0, 24, 0, 296);
  glassGradient.addColorStop(0, 'rgba(150,180,196,0.20)');
  glassGradient.addColorStop(0.55, 'rgba(178,196,190,0.12)');
  glassGradient.addColorStop(1, 'rgba(132,158,170,0.17)');
  ctx.fillStyle = glassGradient;
  ctx.fillRect(24, 24, 208, 272);

  // A lit room behind the glass: amber, strongest near the middle.
  const glow = ctx.createLinearGradient(24, 24, 232, 296);
  glow.addColorStop(0, 'rgba(214,158,87,0.14)');
  glow.addColorStop(0.5, 'rgba(236,192,119,0.26)');
  glow.addColorStop(1, 'rgba(137,89,46,0.10)');
  ctx.fillStyle = glow;
  ctx.fillRect(24, 24, 208, 272);

  // The frame, drawn after the glass so it stays opaque.
  ctx.fillStyle = '#e9e4d7';
  ctx.fillRect(0, 0, 256, 24);
  ctx.fillRect(0, 296, 256, 24);
  ctx.fillRect(0, 0, 24, 320);
  ctx.fillRect(232, 0, 24, 320);
  ctx.fillStyle = '#efe9dc';
  ctx.fillRect(0, 0, 256, 24);
  ctx.fillRect(0, 296, 256, 24);
  ctx.fillRect(0, 0, 24, 320);
  ctx.fillRect(232, 0, 24, 320);

  // Mullions.
  ctx.fillStyle = '#e7e0d2';
  ctx.fillRect(122, 24, 12, 272);
  ctx.fillRect(24, 142, 208, 12);

  // A diagonal reflection across the pane; the only part of the glass that is
  // meant to read as a surface rather than as a hole.
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.beginPath();
  ctx.moveTo(40, 24);
  ctx.lineTo(110, 24);
  ctx.lineTo(60, 296);
  ctx.lineTo(28, 296);
  ctx.closePath();
  ctx.fill();

  windowTexture = makeTexture(canvas, { repeat: false });
  return windowTexture;
}

let brickTexture;
export function getBrickTexture() {
  if (brickTexture) return brickTexture;
  const { canvas, ctx } = canvas2d(256, 256);
  const rng = mulberry32(4477);
  ctx.fillStyle = '#9b8974';
  ctx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 24) {
    for (let x = -32; x < 256; x += 64) {
      const offset = Math.floor(y / 24) % 2 ? 32 : 0;
      const value = 102 + Math.floor(rng() * 38);
      ctx.fillStyle = `rgb(${value + 32},${value - 4},${value - 25})`;
      ctx.fillRect(x + offset + 2, y + 2, 59, 20);
    }
  }
  grain(ctx, 256, 256, rng, 0.08);
  brickTexture = makeTexture(canvas);
  return brickTexture;
}

let snowflakeTexture;
export function getSnowflakeTexture() {
  if (snowflakeTexture) return snowflakeTexture;
  const { canvas, ctx } = canvas2d(64, 64);
  const gradient = ctx.createRadialGradient(32, 32, 1, 32, 32, 30);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.35, 'rgba(255,255,255,0.8)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  snowflakeTexture = makeTexture(canvas, { repeat: false });
  return snowflakeTexture;
}

let cloudTexture;
export function getCloudTexture() {
  if (cloudTexture) return cloudTexture;
  const { canvas, ctx } = canvas2d(512, 256);
  const rng = mulberry32(9002);
  ctx.clearRect(0, 0, 512, 256);
  for (let i = 0; i < 22; i += 1) {
    const x = 90 + rng() * 330;
    const y = 100 + rng() * 55;
    const r = 35 + rng() * 62;
    const grad = ctx.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(0, 'rgba(255,250,240,0.52)');
    grad.addColorStop(0.55, 'rgba(250,245,235,0.28)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  cloudTexture = makeTexture(canvas, { repeat: false });
  return cloudTexture;
}

const signCache = new Map();

export function getSignTexture(phrase, subtitle = 'WHEATFIELD COUNTY · ROUTE 12') {
  // One texture per phrase. Subtitles are decorative, and a bounded cache
  // matters when the road continues for hundreds of kilometres.
  const cacheKey = phrase;
  if (signCache.has(cacheKey)) return signCache.get(cacheKey);
  const { canvas, ctx } = canvas2d(1024, 288);
  const rng = mulberry32(phrase.length * 991 + phrase.charCodeAt(0) * 17);

  ctx.fillStyle = '#243f38';
  ctx.fillRect(0, 0, 1024, 288);

  const wash = ctx.createLinearGradient(0, 0, 1024, 288);
  wash.addColorStop(0, 'rgba(116,138,113,0.35)');
  wash.addColorStop(0.4, 'rgba(255,255,255,0.05)');
  wash.addColorStop(1, 'rgba(5,18,17,0.36)');
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, 1024, 288);

  for (let i = 0; i < 110; i += 1) {
    const x = rng() * 1024;
    const y = rng() * 288;
    ctx.strokeStyle = `rgba(${175 + rng() * 50},${170 + rng() * 40},${140 + rng() * 30},${0.03 + rng() * 0.08})`;
    ctx.lineWidth = 0.7 + rng() * 1.6;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + rng() * 90 - 45, y + rng() * 6 - 3);
    ctx.stroke();
  }

  ctx.strokeStyle = '#d9cfad';
  ctx.lineWidth = 8;
  ctx.strokeRect(19, 19, 986, 250);
  ctx.strokeStyle = 'rgba(40,26,16,0.45)';
  ctx.lineWidth = 3;
  ctx.strokeRect(33, 33, 958, 222);

  ctx.fillStyle = '#d9cfad';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '500 27px "Noto Sans SC Variable", "Helvetica Neue", sans-serif';
  ctx.letterSpacing = '5px';
  ctx.fillText(subtitle, 512, 70);
  ctx.letterSpacing = '0px';

  ctx.font = '600 70px "Noto Serif SC Variable", "Songti SC", serif';
  let fontSize = 70;
  while (ctx.measureText(phrase).width > 840 && fontSize > 34) {
    fontSize -= 4;
    ctx.font = `600 ${fontSize}px "Noto Serif SC Variable", "Songti SC", serif`;
  }
  ctx.fillStyle = '#f1e7c9';
  ctx.fillText(phrase, 512, 174);

  ctx.font = '400 22px "Noto Sans SC Variable", sans-serif';
  ctx.fillStyle = 'rgba(224,213,181,0.66)';
  ctx.fillText('·  KEEP DRIVING, KEEP LOOKING  ·', 512, 236);

  const texture = makeTexture(canvas, { repeat: false });
  signCache.set(cacheKey, texture);
  return texture;
}

let mileMarkerTexture;
export function getMileMarkerTexture() {
  if (mileMarkerTexture) return mileMarkerTexture;
  const { canvas, ctx } = canvas2d(256, 384);
  ctx.fillStyle = '#dfe0d4';
  ctx.fillRect(0, 0, 256, 384);
  ctx.strokeStyle = '#31513d';
  ctx.lineWidth = 14;
  ctx.strokeRect(12, 12, 232, 360);
  ctx.fillStyle = '#31513d';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 30px "Noto Sans SC Variable", sans-serif';
  ctx.fillText('COUNTY', 128, 82);
  ctx.font = '700 108px "Noto Serif SC Variable", serif';
  ctx.fillText('12', 128, 190);
  ctx.font = '700 28px "Noto Sans SC Variable", sans-serif';
  ctx.fillText('MILE', 128, 278);
  ctx.font = '500 18px "Noto Sans SC Variable", sans-serif';
  ctx.fillText('ROUTE 9', 128, 326);
  mileMarkerTexture = makeTexture(canvas, { repeat: false });
  return mileMarkerTexture;
}


let routePlateTexture;
export function getRoutePlateTexture() {
  if (routePlateTexture) return routePlateTexture;
  const { canvas, ctx } = canvas2d(320, 96);
  ctx.fillStyle = '#dedccd';
  ctx.fillRect(0, 0, 320, 96);
  ctx.strokeStyle = '#34513e';
  ctx.lineWidth = 6;
  ctx.strokeRect(7, 7, 306, 82);
  ctx.fillStyle = '#34513e';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 34px "Noto Sans SC Variable", sans-serif';
  ctx.fillText('COUNTY 12', 160, 38);
  ctx.font = '500 15px "Noto Sans SC Variable", sans-serif';
  ctx.fillText('NO SERVICES', 160, 68);
  routePlateTexture = makeTexture(canvas, { repeat: false });
  return routePlateTexture;
}

let concreteTexture;
export function getConcreteTexture() {
  if (concreteTexture) return concreteTexture;
  const { canvas, ctx } = canvas2d(256, 256);
  const rng = mulberry32(60713);
  ctx.fillStyle = '#b4b0a6';
  ctx.fillRect(0, 0, 256, 256);
  // Formwork boards: a dark seam every so often, plus a few stains running down.
  for (let y = 0; y < 256; y += 64) {
    ctx.fillStyle = 'rgba(88,85,78,0.22)';
    ctx.fillRect(0, y, 256, 2);
    for (let x = 0; x < 256; x += 128) {
      ctx.fillStyle = 'rgba(96,93,86,0.16)';
      ctx.fillRect(x, y, 1.5, 64);
    }
  }
  for (let i = 0; i < 16; i += 1) {
    const x = rng() * 256;
    const width = 1 + rng() * 5;
    const gradient = ctx.createLinearGradient(0, 0, 0, 256);
    gradient.addColorStop(0, 'rgba(92,92,86,0.22)');
    gradient.addColorStop(1, 'rgba(92,92,86,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(x, 0, width, 256);
  }
  speckle(ctx, 256, 256, 2200, ['#8d8a82', '#cfccc2', '#a09c93', '#76736c'], rng, 0.4, 2.2);
  grain(ctx, 256, 256, rng, 0.07);
  concreteTexture = makeTexture(canvas);
  concreteTexture.repeat.set(1, 1);
  return concreteTexture;
}

let glowTexture;
export function getGlowTexture() {
  if (glowTexture) return glowTexture;
  const { canvas, ctx } = canvas2d(128, 128);
  const gradient = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  gradient.addColorStop(0, 'rgba(255,226,178,0.85)');
  gradient.addColorStop(0.25, 'rgba(255,205,140,0.34)');
  gradient.addColorStop(0.6, 'rgba(255,190,120,0.1)');
  gradient.addColorStop(1, 'rgba(255,180,110,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  glowTexture = makeTexture(canvas, { repeat: false });
  return glowTexture;
}

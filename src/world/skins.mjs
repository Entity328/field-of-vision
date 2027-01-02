// Minecraft-compatible skins: a 64x64 (or legacy 64x32) skin layout drawn onto
// a canvas, then sampled by the blocky figure in remotePlayers.js. The default
// skin is generated locally — no external assets — and any 64x64 skin PNG (a
// data URL or a same-origin URL) can replace it per walker.

export const SKIN_SIZE = 64;

/** Pixels: 1 skin pixel = 1/20 m, so a 32px-tall figure stands 1.6 m. */
export const SKIN_SCALE = 1 / 20;

function px(ctx, x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

function shade(color, f) {
  const n = parseInt(color.slice(1), 16);
  const r = Math.min(255, Math.round(((n >> 16) & 255) * f));
  const g = Math.min(255, Math.round(((n >> 8) & 255) * f));
  const b = Math.min(255, Math.round((n & 255) * f));
  return `rgb(${r},${g},${b})`;
}

/**
 * Draws the default walker skin: skin tone, hair, eyes, a countryside coat and
 * trousers, on the classic 64x64 layout.
 */
export function drawDefaultSkin(canvas, { coat = '#6f7c52', hair = '#3d3630', pants = '#4a4a52' } = {}) {
  canvas.width = SKIN_SIZE;
  canvas.height = SKIN_SIZE;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, SKIN_SIZE, SKIN_SIZE);
  const skinTone = '#e8b896';
  const skinDark = shade(skinTone, 0.82);
  const hairDark = shade(hair, 0.8);
  const coatDark = shade(coat, 0.8);

  // Head: up (8,0), down (16,0), right (0,8), front (8,8), left (16,8),
  // back (24,8).
  px(ctx, 0, 0, 32, 16, hairDark);
  px(ctx, 8, 8, 8, 8, skinTone);
  px(ctx, 8, 8, 8, 3, hair);
  px(ctx, 9, 12, 2, 2, '#2d2438');
  px(ctx, 13, 12, 2, 2, '#2d2438');
  px(ctx, 11, 14, 2, 1, shade(skinTone, 0.75));
  px(ctx, 16, 8, 8, 8, skinTone);
  px(ctx, 16, 8, 2, 8, hair);
  px(ctx, 0, 8, 8, 8, skinTone);
  px(ctx, 6, 8, 2, 8, hair);
  px(ctx, 24, 8, 8, 8, hair);
  px(ctx, 8, 0, 8, 8, hair);
  px(ctx, 16, 0, 8, 8, skinDark);

  // Torso: a coat with a collar shadow and a zip line.
  px(ctx, 16, 16, 24, 16, coat);
  px(ctx, 20, 20, 8, 3, coatDark);
  px(ctx, 23, 24, 2, 6, coatDark);

  // Arms (4x12x4): right at (40,16), left at (32,48). The bottom 4 rows of
  // every arm face are the hand (skin).
  for (const [ax, ay] of [[40, 16], [32, 48]]) {
    px(ctx, ax, ay, 16, 16, coat);
    px(ctx, ax, ay + 12, 16, 4, skinTone);
  }

  // Legs (4x12x4): right at (0,16), left at (16,48). Trousers, shoe-dark at
  // the bottom 3 rows.
  for (const [lx, ly] of [[0, 16], [16, 48]]) {
    px(ctx, lx, ly, 16, 16, pants);
    px(ctx, lx, ly + 13, 16, 3, '#2c2c30');
  }

  // Overlay layers stay empty: the default skin has no hat/jacket layer.
  return canvas;
}

/**
 * Loads a Minecraft skin (PNG, 64x64 modern or 64x32 classic) from a data URL
 * or a same-origin URL. Resolves to the canvas, or null on any failure; the
 * caller keeps the default skin then.
 */
export function loadSkinCanvas(url) {
  return new Promise((resolve) => {
    // 96 KB: a detailed 64x64 skin runs a few KB in base64, and the file
    // picker already refuses anything over 64 KB — this only stops a
    // hand-made monster URL before it reaches an Image.
    if (!url || typeof url !== 'string' || url.length > 96 * 1024) return resolve(null);
    const img = new Image();
    img.onload = () => {
      if (!img.width || img.width % 64 !== 0 || ![32, 64].includes(img.height)) return resolve(null);
      const canvas = document.createElement('canvas');
      canvas.width = SKIN_SIZE;
      canvas.height = SKIN_SIZE;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      // Holes in the base layer become black on an opaque box (slim arms are
      // 3 px wide, leaving a transparent column). Seal them with the part's
      // own colour before the texture is ever used.
      sealBaseLayer(canvas);
      resolve(canvas);
    };
    img.onerror = () => resolve(null);
    img.crossOrigin = 'anonymous';
    img.src = url;
  });
}

/**
 * The second skin layer (hat / jacket / sleeves / pants overlay): where it
 * lives on the 64x64 sheet, one rect per body part. Each entry is the part's
 * layout origin (u, v) and its w x h x d size — the same numbers the figure
 * builder uses, offset by (32, 0) for the head and (0, 32) or (16, 32) for the
 * limbs, exactly as the modern skin format lays them out.
 */
// The base (first) layer of a 64x64 sheet: one rect per body part. Anything
// transparent in here is a hole in the skin — a slim (3px) arm, or a skin that
// simply was not finished. The figure is drawn with opaque materials, so a
// hole would render black; sealBaseLayer fills those pixels with the part's
// own average colour instead.
export const SKIN_BASE_RECTS = [
  [0, 0, 32, 16],   // head
  [16, 16, 24, 16], // torso
  [40, 16, 16, 16], // right arm
  [0, 16, 16, 16],  // right leg
  [32, 48, 16, 16], // left arm
  [16, 48, 16, 16], // left leg
];

export function sealBaseLayer(canvas) {
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = img.data;
  const W = canvas.width;
  let changed = false;
  for (const [rx, ry, rw, rh] of SKIN_BASE_RECTS) {
    let r = 0; let g = 0; let b = 0; let n = 0;
    for (let y = ry; y < ry + rh; y += 1) {
      for (let x = rx; x < rx + rw; x += 1) {
        const o = (y * W + x) * 4;
        if (data[o + 3] > 8) { r += data[o]; g += data[o + 1]; b += data[o + 2]; n += 1; }
      }
    }
    if (!n) continue;
    const ar = Math.round(r / n); const ag = Math.round(g / n); const ab = Math.round(b / n);
    for (let y = ry; y < ry + rh; y += 1) {
      for (let x = rx; x < rx + rw; x += 1) {
        const o = (y * W + x) * 4;
        if (data[o + 3] > 8) continue;
        data[o] = ar; data[o + 1] = ag; data[o + 2] = ab; data[o + 3] = 255;
        changed = true;
      }
    }
  }
  if (changed) ctx.putImageData(img, 0, 0);
  return changed;
}

export const SKIN_OVERLAYS = [
  { u: 32, v: 0, w: 8, h: 8, d: 8 },    // hat
  { u: 16, v: 32, w: 8, h: 12, d: 4 },  // jacket
  { u: 40, v: 32, w: 4, h: 12, d: 4 },  // right sleeve
  { u: 48, v: 48, w: 4, h: 12, d: 4 },  // left sleeve
  { u: 0, v: 32, w: 4, h: 12, d: 4 },   // right pants
  { u: 0, v: 48, w: 4, h: 12, d: 4 },   // left pants
];

/**
 * True when any overlay pixel on this skin canvas is transparent — a mostly
 * cosmetic test, but it lets the figure skip the second draw pass on the
 * generated default skins, which leave the overlay empty.
 */
export function hasOverlayPixels(canvas) {
  if (!canvas) return false;
  const ctx = canvas.getContext('2d');
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  for (const { u, v, w, h, d } of SKIN_OVERLAYS) {
    // Sample the six face rects of this overlay part; one opaque pixel is
    // enough to say the layer is in use.
    for (const [fu, fv, fw, fh] of [
      [u + d, v + d, w, h],       // front
      [u + d + w + d, v + d, w, h], // back
      [u + d, v, w, d],           // top
    ]) {
      for (let y = fv; y < fv + fh; y += 2) {
        for (let x = fu; x < fu + fw; x += 2) {
          if (data[(y * canvas.width + x) * 4 + 3] > 12) return true;
        }
      }
    }
  }
  return false;
}

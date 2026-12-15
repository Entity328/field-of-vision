// Touch check for the two teleport cards.
//
//   node scripts/tpcheck.mjs
//
// A phone has no `T` to open the picker and no `Y`/`N` to answer a request, so
// the cards have to work with a thumb: a round button opens them, a name is a
// row tall enough to hit, the dim backdrop under the card is the "never mind"
// target, and the two answer buttons are the size of a real tap. The desktop
// rules are checked at the end, because none of this furniture may show up
// there.
//
// Expects a dev server on 127.0.0.1:4180 (the debug surface and the account
// API only exist while the client is served by Vite).
import { chromium } from 'playwright';
import { randomBytes } from 'node:crypto';

const BASE = process.env.WF_URL ?? 'http://127.0.0.1:4180';
// A landscape phone in CSS pixels; the software rasteriser here is much slower
// than a real GPU, so the device pixel ratio stays at 1.
const PHONE = { width: 844, height: 390 };
const fail = [];
const ok = (label, pass, detail = '') => {
  console.log(`${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!pass) fail.push(label);
};

// The card is faded in over 0.16 s, but this browser renders at about one
// frame per second: a fixed sleep would sample the transition before it starts.
// These wait for the settled state instead, which is also what a real thumb
// sees.
const waitVisible = (page, id) => page.waitForFunction((cardId) => {
  const el = document.getElementById(cardId);
  const style = getComputedStyle(el);
  return !el.classList.contains('is-hidden') && style.visibility === 'visible' && Number(style.opacity) > 0.9;
}, id, { timeout: 60000 });
const waitHidden = (page, id) => page.waitForFunction((cardId) => {
  const el = document.getElementById(cardId);
  const style = getComputedStyle(el);
  return el.classList.contains('is-hidden') && (style.visibility === 'hidden' || Number(style.opacity) === 0);
}, id, { timeout: 60000 });

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: PHONE, hasTouch: true, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(90000);
const errors = [];
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`[console] ${m.text()}`);
});

await page.goto(`${BASE}/?touch=1`, { waitUntil: 'domcontentloaded', timeout: 120000 });

// A real account, so the multiplayer roster and the card's "pick" path exist.
// The door comes before any county: the world is not built until it is answered.
await page.waitForFunction(
  () => !document.getElementById('authScreen').classList.contains('is-hidden'),
  null,
  { timeout: 120000 },
);
const name = `tpui_${randomBytes(2).toString('hex')}`;
await page.tap('[data-auth-mode="register"]');
await page.fill('#authName', name);
await page.fill('#authPassword', 'a-long-enough-password');
await page.tap('#authSubmit');
await page.waitForFunction(
  () => !document.getElementById('startScreen').classList.contains('is-hidden'),
  null,
  { timeout: 240000 },
);
await page.waitForFunction(() => window.__wheatfield, null, { timeout: 240000 });
await page.tap('#startButton');
await page.waitForFunction(
  () => {
    const s = getComputedStyle(document.getElementById('hud'));
    return s.visibility === 'visible' && Number(s.opacity) > 0.9;
  },
  null,
  { timeout: 120000 },
);
// Give the socket a moment: a tap that asks to travel needs an open connection.
await page.waitForFunction(
  () => window.__wheatfield.hud.$('menuState').textContent === '在线',
  null,
  { timeout: 30000 },
).catch(() => {});

// ---------------------------------------------------------------- the button
const button = await page.evaluate(() => {
  const el = document.getElementById('touchTeleport');
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return {
    visible: style.display !== 'none' && style.visibility !== 'hidden',
    label: el.textContent.trim(),
    w: Math.round(rect.width),
    h: Math.round(rect.height),
    right: Math.round(innerWidth - rect.right),
    bottom: Math.round(innerHeight - rect.bottom),
    hit: hit?.id || hit?.className || hit?.tagName,
  };
});
console.log('button', JSON.stringify(button));
ok('touch: 传送按钮在屏幕上', button.visible && button.hit === 'touchTeleport', `${button.w}×${button.h}`);
ok('touch: 传送按钮够大', button.w >= 44 && button.h >= 44);

// ----------------------------------------------------------------- the picker
await page.tap('#touchTeleport');
await waitVisible(page, 'teleportPicker');
const opened = await page.evaluate(() => {
  const card = document.getElementById('teleportPicker');
  const rect = card.getBoundingClientRect();
  const backdrop = getComputedStyle(document.getElementById('tpBackdrop'));
  return {
    open: window.__wheatfield.hud.teleportPickerOpen,
    visible: !card.classList.contains('is-hidden') && Number(getComputedStyle(card).opacity) > 0.9,
    empty: !document.getElementById('tpEmpty').classList.contains('is-hidden'),
    emptyText: document.getElementById('tpEmpty').textContent.trim(),
    card: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
    backdrop: { display: backdrop.display, visibility: backdrop.visibility, pointer: backdrop.pointerEvents },
    // The keyboard footer is replaced by a one-line touch hint.
    keyboardHintShown: [...document.querySelectorAll('.tp-foot .only-keyboard')]
      .some((el) => getComputedStyle(el).display !== 'none'),
    touchHintShown: getComputedStyle(document.querySelector('.tp-foot .only-touch')).display !== 'none',
  };
});
console.log('opened', JSON.stringify(opened));
ok('touch: 点按钮打开传送面板', opened.open && opened.visible);
ok('touch: 面板整张在屏幕内', opened.card.x >= 0 && opened.card.y >= 0
  && opened.card.x + opened.card.w <= PHONE.width && opened.card.y + opened.card.h <= PHONE.height,
  JSON.stringify(opened.card));
ok('touch: 面板里说清楚没人可去', opened.empty && opened.emptyText.length > 0);
ok('touch: 背板盖住画面', opened.backdrop.display !== 'none' && opened.backdrop.visibility === 'visible' && opened.backdrop.pointer === 'auto');
ok('touch: 键盘提示换成触屏提示', !opened.keyboardHintShown && opened.touchHintShown);

// Rows: tall enough for a thumb, and the one under the finger is the row, not
// the stick or the look surface.
await page.evaluate(() => {
  window.__wheatfield.hud.openTeleportPicker([
    { id: 9001, name: '甲', distance: 42 },
    { id: 9002, name: '乙', distance: 1600 },
  ], 0);
});
await waitVisible(page, 'teleportPicker');
const rows = await page.evaluate(() => {
  return [...document.querySelectorAll('#tpList li')].map((li) => {
    const r = li.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { text: li.textContent.trim(), h: Math.round(r.height), hit: li.contains(hit) };
  });
});
console.log('rows', JSON.stringify(rows));
ok('touch: 每人一行，行高够点', rows.length === 2 && rows.every((r) => r.h >= 44));
ok('touch: 行上接的是这一行本身', rows.every((r) => r.hit));
await page.screenshot({ path: 'shots/tp-touch.png', timeout: 180000 });

// A tap on a name has to reach it. Stub the pick handler so the check can see
// the entry arrive even if the server later refuses a fake id.
await page.evaluate(() => {
  window.__picked = null;
  const hud = window.__wheatfield.hud;
  const original = hud.onTeleportPick;
  hud.onTeleportPick = (entry) => {
    window.__picked = entry.name;
    original?.(entry);
  };
});
await page.tap('#tpList li:nth-child(2)');
await page.waitForTimeout(500);
const picked = await page.evaluate(() => ({
  picked: window.__picked,
  open: window.__wheatfield.hud.teleportPickerOpen,
}));
console.log('picked', JSON.stringify(picked));
ok('touch: 点名字就发出申请', picked.picked === '乙');

// The backdrop takes "never mind".
await page.evaluate(() => {
  window.__wheatfield.hud.openTeleportPicker([{ id: 9001, name: '甲', distance: 42 }], 0);
});
await waitVisible(page, 'tpBackdrop');
const backdropTap = await page.evaluate(() => {
  const hit = document.elementFromPoint(24, 24);
  return { hit: hit?.id || hit?.className, open: window.__wheatfield.hud.teleportPickerOpen };
});
await page.mouse.click(24, 24);
await waitHidden(page, 'tpBackdrop');
const afterBackdrop = await page.evaluate(() => ({
  open: window.__wheatfield.hud.teleportPickerOpen,
  backdropHidden: getComputedStyle(document.getElementById('tpBackdrop')).visibility === 'hidden',
}));
console.log('backdrop', JSON.stringify({ ...backdropTap, afterBackdrop }));
ok('touch: 空白处是背板', backdropTap.hit === 'tpBackdrop');
ok('touch: 点空白处合上面板', !afterBackdrop.open && afterBackdrop.backdropHidden);

// The cross in the card's corner does the same thing.
await page.evaluate(() => window.__wheatfield.hud.openTeleportPicker([{ id: 9001, name: '甲', distance: 42 }], 0));
await waitVisible(page, 'teleportPicker');
await page.tap('#tpClose');
await waitHidden(page, 'teleportPicker');
ok('touch: 角上的 ✕ 也能合上', await page.evaluate(() => !window.__wheatfield.hud.teleportPickerOpen));

// The sheet owns the screen: nothing under it can be pushed while it is open.
await page.evaluate(() => window.__wheatfield.hud.openTeleportPicker([], 0));
await waitVisible(page, 'tpBackdrop');
const frozen = await page.evaluate(() => {
  const pad = document.getElementById('touchStickZone').getBoundingClientRect();
  const hit = document.elementFromPoint(pad.left + pad.width / 2, pad.top + pad.height / 2);
  return { hit: hit?.id || hit?.className, yaw: window.__wheatfield.player.yaw };
});
// Drag across the card: the head must not turn under it.
const cardBox = await page.evaluate(() => {
  const r = document.getElementById('teleportPicker').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
await page.mouse.move(cardBox.x, cardBox.y);
await page.mouse.down();
await page.mouse.move(cardBox.x - 120, cardBox.y + 30, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(300);
const afterDrag = await page.evaluate(() => ({
  yaw: window.__wheatfield.player.yaw,
  analog: { ...window.__wheatfield.player.analog },
}));
console.log('frozen', JSON.stringify({ ...frozen, afterDrag }));
ok('touch: 面板打开时摇杆被盖住', frozen.hit === 'tpBackdrop');
ok('touch: 面板打开时拖动不转头', Math.abs(afterDrag.yaw - frozen.yaw) < 1e-6);
ok('touch: 面板打开时不会自己走', Math.abs(afterDrag.analog.x) < 1e-6 && Math.abs(afterDrag.analog.y) < 1e-6);
await page.evaluate(() => window.__wheatfield.hud.closeTeleportPicker());

// ------------------------------------------------------------ the request card
await page.evaluate(() => {
  window.__answer = null;
  window.__wheatfield.hud.showTeleportRequest({ name: '乙', seconds: 30 }, (accept) => {
    window.__answer = accept;
  });
});
await waitVisible(page, 'teleportAsk');
const ask = await page.evaluate(() => {
  const card = document.getElementById('teleportAsk');
  const rect = card.getBoundingClientRect();
  const buttons = [...card.querySelectorAll('button')].map((b) => {
    const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { text: b.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height), hit: b.contains(hit) };
  });
  return {
    visible: !card.classList.contains('is-hidden'),
    onScreen: rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth,
    kbdHidden: [...card.querySelectorAll('kbd')].every((k) => getComputedStyle(k).display === 'none'),
    buttons,
  };
});
console.log('ask', JSON.stringify(ask));
ok('touch: 请求卡片在屏幕内', ask.visible && ask.onScreen);
ok('touch: 同意 / 拒绝够大', ask.buttons.length === 2 && ask.buttons.every((b) => b.w >= 44 && b.h >= 44 && b.hit));
ok('touch: 卡片上不显示 Y / N 键', ask.kbdHidden);
await page.screenshot({ path: 'shots/tp-touch-ask.png', timeout: 180000 });
await page.tap('#tpAccept');
await waitHidden(page, 'teleportAsk');
const answered = await page.evaluate(() => ({
  answer: window.__answer,
  hidden: document.getElementById('teleportAsk').classList.contains('is-hidden'),
}));
console.log('answered', JSON.stringify(answered));
ok('touch: 点「同意」给出答复', answered.answer === true && answered.hidden);

// ------------------------------------------------------------------- desktop
// Dropping .is-touch is exactly what the desktop build looks like as far as the
// cards are concerned: no backdrop, no cross, and the card still keyboard-only.
const desktop = await page.evaluate(() => {
  const root = document.documentElement;
  root.classList.remove('is-touch');
  window.__wheatfield.hud.openTeleportPicker([{ id: 9001, name: '甲', distance: 42 }], 0);
  const backdrop = getComputedStyle(document.getElementById('tpBackdrop'));
  const close = getComputedStyle(document.getElementById('tpClose'));
  const card = document.getElementById('teleportPicker');
  const rect = card.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  const out = {
    backdrop: backdrop.display,
    close: close.display,
    cardPointerEvents: getComputedStyle(card).pointerEvents,
    // The pointer is locked on the desktop, so no clickable layer is wanted.
    hitIsCard: card.contains(hit),
    touchHint: getComputedStyle(document.querySelector('.tp-foot .only-touch')).display,
  };
  root.classList.add('is-touch');
  return out;
});
console.log('desktop', JSON.stringify(desktop));
ok('desktop: 没有背板和 ✕', desktop.backdrop === 'none' && desktop.close === 'none');
ok('desktop: 卡片仍只吃键盘', desktop.cardPointerEvents === 'none' && !desktop.hitIsCard);
ok('desktop: 触屏提示不出现', desktop.touchHint === 'none');

console.log('errors', errors.length ? errors.slice(0, 6).join(' | ') : 'none');
ok('没有报错', errors.length === 0, errors.slice(0, 2).join(' | '));

await browser.close();
if (fail.length) {
  console.log(`\n${fail.length} 项没过：${fail.join('、')}`);
  process.exitCode = 1;
} else {
  console.log('\n全部通过');
}

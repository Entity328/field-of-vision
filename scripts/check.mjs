import { chromium } from 'playwright';
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.stack || e.message}`));
page.on('crash', () => logs.push('[crash] page crashed'));
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(60000);
const state = await page.evaluate(() => ({
  api: !!window.__wheatfield,
  loader: document.getElementById('loaderLabel')?.textContent,
  progress: document.getElementById('loaderProgress')?.style.width,
})).catch((e) => ({ error: e.message }));
console.log(JSON.stringify(state));
console.log(logs.join('\n'));
await browser.close();

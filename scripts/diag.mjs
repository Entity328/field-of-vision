import { chromium } from 'playwright';
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport:{width:1280,height:720} });
const logs=[];
page.on('console', m=>{logs.push('CONSOLE '+m.type()+' '+m.text()); console.log('CONSOLE',m.type(),m.text())});
page.on('pageerror', e=>{logs.push('PAGEERROR '+e.message); console.log('PAGEERROR',e.stack)});
page.on('requestfailed', r=>console.log('REQFAIL', r.url(), r.failure()?.errorText));
console.log('goto');
await page.goto('http://127.0.0.1:4173/', {waitUntil:'domcontentloaded', timeout:60000});
console.log('dom loaded');
console.log(await page.evaluate(()=>({
  webgl: (()=>{try{const c=document.createElement('canvas');return !!(c.getContext('webgl2')||c.getContext('webgl'));}catch(e){return 'ERR '+e.message}})(),
  loader: document.getElementById('loaderLabel')?.textContent,
  startHidden: document.getElementById('startScreen')?.className,
  api: !!window.__wheatfield,
})));
for (let i=0;i<12;i++) {
  await page.waitForTimeout(5000);
  const state = await page.evaluate(()=>({
    api:!!window.__wheatfield,
    loader:document.getElementById('loaderLabel')?.textContent,
    progress:document.getElementById('loaderProgress')?.style.width,
    loaderHidden:document.getElementById('loader')?.className,
    startHidden:document.getElementById('startScreen')?.className,
    chunks: window.__wheatfield?.world?.chunks?.size,
  })).catch(e=>({err:e.message}));
  console.log(i, state);
  if(state.api) break;
}
console.log(logs.slice(-30).join('\n'));
await browser.close();

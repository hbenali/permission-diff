// End-to-end check in real Chromium: loads build/chrome, visits a local site 3 times and asserts the
// toolbar badge (0 -> 2 -> 2), then drives the popup (trust, mute). Not part of CI (needs a browser).
// Run: node scripts/build.mjs && npm i --no-save playwright-core && npx playwright-core install chromium
//      node test/e2e.mjs   (PD_CHROMIUM=/path/to/chromium to use a specific binary)
//          (branded Chrome ignores --load-extension, so use Playwright's Chromium)
import { chromium } from 'playwright-core';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
let visit = 1;
const got = [];
let tabId;
const lib = http.createServer((q, r) => { r.setHeader('Cache-Control','no-store'); r.setHeader('Content-Type','text/javascript'); r.setHeader('Access-Control-Allow-Origin','*'); r.end(q.url.startsWith('/lib.js') ? `window.lib=${visit};` : 'window.extra=1;'); });
const site = http.createServer((q, r) => {
  r.setHeader('Content-Type','text/html');
  r.end(`<html><body>site<script src="http://127.0.0.1:${lib.address().port}/lib.js"></script>` +
    (visit >= 2 ? `<script src="http://127.0.0.1:${lib.address().port}/extra.js"></script><script>navigator.geolocation.getCurrentPosition(()=>{},()=>{})</script>` : '') +
    (visit >= 3 ? `<script src="http://127.0.0.2:${lib.address().port}/more.js"></script>` : '') + '</body></html>');
});
await Promise.all([lib, site].map(s => new Promise(r => s.listen(0, '0.0.0.0', r))));
const url = `http://localhost:${site.address().port}/`;  // site host "localhost", third party "127.0.0.1"
const ext = new URL('../build/chrome', import.meta.url).pathname;
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'pd-')), {
  headless: false, executablePath: process.env.PD_CHROMIUM || undefined, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--headless=new'] });
let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
const state = async () => sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'http://localhost/*' }); return { badge: await chrome.action.getBadgeText({ tabId: t.id }), color: await chrome.action.getBadgeBackgroundColor({ tabId: t.id }), tabId: t.id }; });
const page = await ctx.newPage();
await page.goto(`http://127.0.0.2:${site.address().port}/`); await page.waitForTimeout(1000); // warm-up: worker cold start
for (visit = 1; visit <= 3; visit++) {
  await page.goto(url); await page.waitForTimeout(1500);
  const s = await state();
  got.push(s.badge); tabId = s.tabId;
}

// Popup UI, pointed at the test tab (visit 3: one changed script, no new domain or capability).
const fails = [];
const check = (name, ok) => { if (!ok) fails.push(name); console.log(ok ? 'ok  ' : 'FAIL', name); };
const pop = await ctx.newPage();
await pop.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html?tab=${tabId}`);
await pop.waitForSelector('.site');
check('popup shows the site', (await pop.textContent('.site')) === 'localhost');
check('pill says 2 new', (await pop.textContent('#pill')).trim() === '2 new');
check('changed-scripts section listed', (await pop.textContent('main')).includes('Changed scripts (1)'));
check('third-party section listed', (await pop.textContent('main')).includes('New third-party domains (1)'));
check('pill takes the top severity (high)', (await pop.getAttribute('#pill', 'class')).includes('sev-high'));
check('badge is the high colour', JSON.stringify((await state()).color) === '[192,57,43,255]');
if (process.env.PD_SHOT) await pop.screenshot({ path: process.env.PD_SHOT });
await pop.selectOption('#min', 'high');
await pop.waitForFunction(() => document.querySelector('.item.below'));
check('threshold high: badge counts only the script', (await state()).badge === '1');
check('threshold high: low item stays listed, dimmed', (await pop.locator('.item.below').count()) === 1);
await pop.selectOption('#min', 'low');
await pop.waitForFunction(() => !document.querySelector('.item.below'));
check('threshold low: badge counts both', (await state()).badge === '2');
await pop.click('button.trust >> nth=0');
await pop.waitForFunction(() => document.getElementById('pill').textContent.trim() === '1 new');
check('Trust removes one item', (await state()).badge === '1');
await pop.click('button.trust');
await pop.waitForFunction(() => document.getElementById('pill').textContent.trim() === 'No changes');
check('Trust clears the diff', true);
check('Trust clears the badge', (await state()).badge === '');
await pop.click('#mute');
await pop.waitForFunction(() => document.getElementById('pill').textContent.trim() === 'Muted');
check('Mute shows the Muted pill', true);
await pop.click('#mute');
await pop.waitForFunction(() => document.getElementById('pill').textContent.trim() === 'No changes');
check('Unmute restores the view', true);
await ctx.close(); site.close(); lib.close();
const want = ['', '2', '2'];
console.log('badges per visit:', JSON.stringify(got), 'expected', JSON.stringify(want));
if (JSON.stringify(got) !== JSON.stringify(want) || fails.length) process.exit(1);

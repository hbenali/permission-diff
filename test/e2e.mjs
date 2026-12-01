// End-to-end check in real Chromium: loads build/chrome, visits a local site 3 times and asserts the
// toolbar badge (0 -> 2 -> 1). Not part of CI (needs a browser).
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
const lib = http.createServer((q, r) => { r.setHeader('Cache-Control','no-store'); r.setHeader('Content-Type','text/javascript'); r.setHeader('Access-Control-Allow-Origin','*'); r.end(q.url.startsWith('/lib.js') ? `window.lib=${visit};` : 'window.extra=1;'); });
const site = http.createServer((q, r) => {
  r.setHeader('Content-Type','text/html');
  r.end(`<html><body>site<script src="http://127.0.0.1:${lib.address().port}/lib.js"></script>` +
    (visit >= 2 ? `<script src="http://127.0.0.1:${lib.address().port}/extra.js"></script><script>navigator.geolocation.getCurrentPosition(()=>{},()=>{})</script>` : '') + '</body></html>');
});
await Promise.all([lib, site].map(s => new Promise(r => s.listen(0, '0.0.0.0', r))));
const url = `http://localhost:${site.address().port}/`;  // site host "localhost", third party "127.0.0.1"
const ext = new URL('../build/chrome', import.meta.url).pathname;
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'pd-')), {
  headless: false, executablePath: process.env.PD_CHROMIUM || undefined, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--headless=new'] });
let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
const state = async () => sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'http://localhost/*' }); return { badge: await chrome.action.getBadgeText({ tabId: t.id }) }; });
const page = await ctx.newPage();
await page.goto(`http://127.0.0.2:${site.address().port}/`); await page.waitForTimeout(1000); // warm-up: worker cold start
for (visit = 1; visit <= 3; visit++) {
  await page.goto(url); await page.waitForTimeout(1500);
  const s = await state();
  got.push(s.badge);
}
await ctx.close(); site.close(); lib.close();
const want = ['', '2', '1'];
console.log('badges per visit:', JSON.stringify(got), 'expected', JSON.stringify(want));
if (JSON.stringify(got) !== JSON.stringify(want)) process.exit(1);

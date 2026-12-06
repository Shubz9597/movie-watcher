// Desktop Home rows: every row that runs off the screen has a visible Next
// button that moves it (a mouse wheel only scrolls the page down), and Back
// appears once it has moved. Phones swipe and show no buttons. Real Home page,
// fixture catalog padded so every row overflows. Headless Chrome reports no
// mouse, so the desktop runs apply the mouse-only CSS rules themselves.
import assert from 'node:assert/strict';
import { writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';
const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(app, 'src', '__desktop-rails-smoke.html');
const out = process.argv[2]; // optional folder for a 1920px screenshot
const html = `<!doctype html><html class="dark"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
import React from 'react'; import {createRoot} from 'react-dom/client';
import {AppShell} from '/components/shared/AppShell.tsx';
import Home from '/pages/HomePage.tsx';
import {PlatformProvider} from '/platform/PlatformProvider.tsx';
import {LibraryContextProvider} from '/lib/library-react.tsx';
import {createLibraryStateFixture} from '/platform/library-fixtures.ts';
import {installFixtureAdapter,FixtureConnection,FixtureStorage} from '/platform/fixtures.ts';
import '/globals.css';
installFixtureAdapter('ok');
const originalFetch = window.fetch;
window.fetch = async (...args) => {
  const url = String(args[0]);
  if (url.split('?')[0].endsWith('/v2/recommendations')) {
    const items = Array.from({length: 20}, (_, i) => ({canonicalId: 'tmdb:movie:' + (500 + i), type: 'movie', title: 'Pick ' + i, year: 2000 + i, reason: {code: 'popular', text: 'Because you watched The Boys'}}));
    return new Response(JSON.stringify({revision: 'r', fallback: false, degraded: false, generatedAt: new Date().toISOString(), items}), {headers: {'Content-Type': 'application/json'}});
  }
  const response = await originalFetch(...args);
  if (url.includes('/v1/version')) {
    const data = await response.json();
    data.capabilities = [...(data.capabilities || []), 'library.household.v1', 'recommendations.basic.v1'];
    return new Response(JSON.stringify(data), {headers: {'Content-Type': 'application/json'}});
  }
  if (url.includes('/v1/continue') && !url.includes('dismiss')) {
    const rows = await response.json();
    const many = [];
    for (let i = 0; i < 3; i++) for (const row of rows) many.push({...row, season: row.season + i * 10});
    return new Response(JSON.stringify(many), {headers: {'Content-Type': 'application/json'}});
  }
  if (url.includes('/v2/catalog/sections')) {
    const data = await response.json();
    const many = [];
    for (let i = 0; i < 20; i++) for (const row of data.results) many.push({...row, id: row.id + i, providerIds: Object.fromEntries(Object.entries(row.providerIds||{}).map(([k,v])=>[k, String(v)+i])), mergedFrom: []});
    data.results = many;
    return new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
  }
  return response;
};
const store = createLibraryStateFixture('populated');
const platform = {kind:'fixture',connection:new FixtureConnection('ok'),storage:new FixtureStorage()};
function App(){ return React.createElement(PlatformProvider,{platform},React.createElement(LibraryContextProvider,{store},React.createElement(AppShell,{routePath:'home',navigate:()=>{},onBack:()=>{},onOpenSettings:()=>{}},React.createElement(Home,{navigate:()=>{}})))); }
createRoot(document.getElementById('root')).render(React.createElement(App));
</script></body></html>`;
let server, browser;
const ROWS = ['Continue watching', 'Recommended for you', 'Trending movies', 'Trending series', 'Trending anime'];
try {
  await writeFile(fixture, html);
  server = await createServer({ configFile: path.join(app, 'vite.config.browser.mts'), root: path.join(app, 'src'), server: { host: '127.0.0.1', port: 5194, strictPort: true }, logLevel: 'error' });
  await server.listen();
  browser = await puppeteer.launch({ headless: true });
  for (const [width, height, phone] of [[1920, 1080], [1366, 768], [390, 844, true]]) {
    const page = await browser.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width, height, isMobile: !!phone, hasTouch: !!phone });
    await page.goto('http://127.0.0.1:5194/__desktop-rails-smoke.html');
    await page.waitForSelector('[aria-label="Next Trending anime"]');
    await page.waitForSelector('[aria-label="Next Recommended for you"]');
    if (!phone) await page.evaluate(() => {
      const css = [];
      for (const sheet of document.styleSheets) for (const rule of sheet.cssRules) {
        if (rule instanceof CSSMediaRule && rule.conditionText.includes('any-pointer: fine')) css.push(...[...rule.cssRules].map((r) => r.cssText));
      }
      const tag = document.createElement('style'); tag.textContent = css.join('\n'); document.head.append(tag);
    });
    for (const row of ROWS) {
      const next = `[aria-label="Next ${row}"]`;
      await page.$eval(next, (b) => b.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await new Promise((r) => setTimeout(r, 200));
      const seen = await page.$eval(next, (b) => {
        const box = b.getBoundingClientRect(); const shown = getComputedStyle(b).display !== 'none';
        const hit = shown && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return { shown, inView: box.left >= 0 && box.right <= innerWidth, onTop: Boolean(hit && b.contains(hit)) };
      });
      if (phone) { assert.equal(seen.shown, false, `${row}: no buttons on a phone`); continue; }
      assert.deepEqual(seen, { shown: true, inView: true, onTop: true }, `${row}: Next visible at ${width}px`);
      const before = await page.$eval(next, (b) => b.parentElement.firstElementChild.scrollLeft);
      await page.click(next);
      await page.waitForSelector(`[aria-label="Previous ${row}"]`);
      await new Promise((r) => setTimeout(r, 900)); // smooth scroll settles
      const after = await page.$eval(`[aria-label="Previous ${row}"]`, (b) => b.parentElement.firstElementChild.scrollLeft);
      assert.ok(after > before + 300, `${row}: Next moved the row (${before} -> ${after})`);
    }
    if (out && width === 1920) { await page.evaluate(() => scrollTo(0, 0)); await new Promise((r) => setTimeout(r, 400)); await page.screenshot({ path: path.join(out, 'desktop-rails-1920.png') }); }
    assert.deepEqual(errors, []); await page.close();
    console.log(phone ? `${width}px phone: no row buttons, rows swipe` : `${width}px desktop: Next shows and moves all ${ROWS.length} rows; Previous appears`);
  }
} finally { await browser?.close(); await server?.close(); await rm(fixture, { force: true }); }

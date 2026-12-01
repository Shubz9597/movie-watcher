// The last search survives opening a title and coming back: phone Search tab
// (text, results, scroll; Search tab tapped again starts over) and the
// desktop search window (Back reopens it with the text selected; closing it
// by hand means Back does not reopen it). Real pages, fixture catalog.
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import puppeteer from 'puppeteer';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(app, 'src', '__search-memory-smoke.html');
const html = `<!doctype html><html class="dark"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module">
import React from 'react'; import {createRoot} from 'react-dom/client';
import {AppShell} from '/components/shared/AppShell.tsx';
import Search from '/pages/SearchPage.tsx';
import {PlatformProvider} from '/platform/PlatformProvider.tsx';
import {LibraryContextProvider} from '/lib/library-react.tsx';
import {createLibraryStateFixture} from '/platform/library-fixtures.ts';
import {installFixtureAdapter,FixtureConnection,FixtureStorage} from '/platform/fixtures.ts';
import {navigateHash,goBackHash} from '/lib/hash-navigation.ts';
import '/globals.css';
installFixtureAdapter('ok');
window.searchRequests = 0;
const originalFetch = window.fetch;
window.fetch = async (...args) => {
  const url = String(args[0]);
  if (url.includes('/v2/catalog/search')) {
    window.searchRequests += 1;
    const type = new URL(url).searchParams.get('type');
    const rows = type === 'anime' ? [] : Array.from({length:40},(_,i)=>({id:'tmdb:movie:'+(100+i),type:'movie',title:'Interstellar '+i,year:1990+i,providerIds:{tmdb:'movie:'+(100+i)},mergedFrom:[]}));
    return new Response(JSON.stringify({results:rows}),{headers:{'Content-Type':'application/json'}});
  }
  return originalFetch(...args);
};
const store = createLibraryStateFixture('populated');
const platform = {kind:'fixture',connection:new FixtureConnection('ok'),storage:new FixtureStorage()};
const parse = () => { const [p,q] = (location.hash.slice(1)||'home').split('?'); return {path:p, params:new URLSearchParams(q||'')}; };
function App(){
  const [route,setRoute] = React.useState(parse);
  React.useEffect(()=>{ const on=()=>setRoute(parse()); addEventListener('hashchange',on); addEventListener('popstate',on); return ()=>{removeEventListener('hashchange',on);removeEventListener('popstate',on);}; },[]);
  const navigate = React.useCallback((p,params={})=>navigateHash(window,p,params,false),[]);
  const page = route.path==='search' ? React.createElement(Search,{navigate})
    : route.path==='title' ? React.createElement('h1',{id:'title-page'},'Title '+route.params.get('id'))
    : React.createElement('h1',{id:'home-page'},'Home');
  return React.createElement(PlatformProvider,{platform},React.createElement(LibraryContextProvider,{store},
    React.createElement(AppShell,{routePath:route.path,navigate,onBack:()=>goBackHash(window),onOpenSettings:()=>{}},page)));
}
createRoot(document.getElementById('root')).render(React.createElement(App));
</script></body></html>`;

const port = 5193;
let server, browser;
try {
  await writeFile(fixture, html);
  server = await createServer({ configFile: path.join(app, 'vite.config.browser.mts'), root: path.join(app, 'src'), server: { host: '127.0.0.1', port, strictPort: true }, logLevel: 'error' });
  await server.listen();
  browser = await puppeteer.launch({ headless: true });

  // Phone: the Search tab.
  {
    const page = await browser.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.goto(`http://127.0.0.1:${port}/__search-memory-smoke.html#search`);
    await page.waitForSelector('.search-page input');
    await page.type('.search-page input', 'Interstellar');
    await page.waitForSelector('[aria-label="Open Interstellar 30"]');
    await page.$eval('[aria-label="Search results"]', (el) => { el.scrollTop = 900; el.dispatchEvent(new Event('scroll')); });
    const requests = await page.evaluate(() => window.searchRequests);
    await page.$eval('[aria-label="Open Interstellar 12"]', (el) => el.click());
    await page.waitForSelector('#title-page');
    await page.evaluate(() => history.back());
    await page.waitForSelector('.search-page input');
    const back = await page.evaluate(() => ({
      value: document.querySelector('.search-page input').value,
      results: document.querySelectorAll('[aria-label="Search results"] ul button').length,
      status: document.querySelector('[role="status"]')?.textContent,
      scroll: document.querySelector('[aria-label="Search results"]').scrollTop,
      inputFocused: document.activeElement === document.querySelector('.search-page input'),
    }));
    assert.equal(back.value, 'Interstellar');
    assert.ok(back.results >= 40, `results restored (${back.results})`);
    assert.match(back.status, /Results for/);
    assert.ok(Math.abs(back.scroll - 900) < 2, `scroll restored (${back.scroll})`);
    assert.equal(back.inputFocused, false, 'keyboard stays down on return');
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await page.evaluate(() => window.searchRequests), requests, 'no new search on return');
    // Search tab from another tab keeps it too.
    await page.evaluate(() => { location.hash = 'home'; });
    await page.waitForSelector('#home-page');
    await page.$eval('nav[aria-label="Main destinations"] button:has(svg.lucide-search)', (el) => el.click());
    await page.waitForSelector('.search-page input');
    assert.equal(await page.$eval('.search-page input', (el) => el.value), 'Interstellar');
    // Tapping Search while on Search starts over.
    await page.$eval('nav[aria-label="Main destinations"] button:has(svg.lucide-search)', (el) => el.click());
    await page.waitForFunction(() => document.querySelector('.search-page input').value === '');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.search-page input')), true);
    assert.equal(await page.$('[aria-label="Recent searches"]') !== null, true);
    assert.deepEqual(errors, []); await page.close();
    console.log('phone: text, results and scroll kept on Back; Search tab again starts over');
  }

  // Desktop: the search window in the header.
  {
    const page = await browser.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width: 1280, height: 860 });
    await page.goto(`http://127.0.0.1:${port}/__search-memory-smoke.html#home`);
    await page.waitForSelector('#home-page');
    await page.$eval('header button[aria-label="Search titles"]', (el) => el.click());
    await page.waitForSelector('[role="dialog"] input');
    await page.type('[role="dialog"] input', 'Interstellar');
    await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"] [cmdk-item]')].some((el) => el.textContent.includes('Interstellar 5')));
    await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] [cmdk-item]')].find((el) => el.textContent.includes('Interstellar 5')).click());
    await page.waitForSelector('#title-page');
    assert.equal(await page.$('[role="dialog"]'), null);
    // Back (header button) reopens the window with the same search, text selected.
    await page.$eval('header button[aria-label="Back"]', (el) => el.click());
    await page.waitForSelector('#home-page');
    await page.waitForSelector('[role="dialog"] input');
    await page.waitForFunction(() => { const i = document.querySelector('[role="dialog"] input'); return i.selectionStart === 0 && i.selectionEnd === i.value.length && i.value.length > 0; });
    assert.equal(await page.$eval('[role="dialog"] input', (el) => el.value), 'Interstellar');
    assert.ok(await page.$$eval('[role="dialog"] [cmdk-item]', (els) => els.filter((el) => el.textContent.includes('Interstellar')).length) >= 12);
    // Closed by hand: Back to this page later does not reopen it.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    await page.evaluate(() => { location.hash = 'title?kind=movie&id=1'; });
    await page.waitForSelector('#title-page');
    await page.evaluate(() => history.back());
    await page.waitForSelector('#home-page');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(await page.$('[role="dialog"]'), null, 'dismissed search stays closed on Back');
    // Opening it fresh still shows the last search; Clear empties it.
    await page.$eval('header button[aria-label="Search titles"]', (el) => el.click());
    await page.waitForSelector('[role="dialog"] input');
    assert.equal(await page.$eval('[role="dialog"] input', (el) => el.value), 'Interstellar');
    await page.$eval('[role="dialog"] button[aria-label="Clear search"]', (el) => el.click());
    await page.waitForFunction(() => document.querySelector('[role="dialog"] input').value === '');
    assert.deepEqual(errors, []); await page.close();
    console.log('desktop: Back reopens the search with text selected; dismissed stays closed; reopen keeps it; Clear empties');
  }
} finally {
  await browser?.close(); await server?.close(); await rm(fixture, { force: true });
}

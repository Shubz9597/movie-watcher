// The last search survives opening a title and coming back: phone Search tab
// (text, results, scroll; Search tab tapped again starts over) and desktop,
// where the header's search box and Ctrl+K open the same search page (Back
// returns to it; Ctrl+K selects the text to type over). Real pages, fixture
// catalog.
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

  // Desktop: the header's search box opens the search page.
  {
    const page = await browser.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width: 1280, height: 860 });
    await page.goto(`http://127.0.0.1:${port}/__search-memory-smoke.html#home`);
    await page.waitForSelector('#home-page');
    await page.$eval('header button[aria-label="Search titles"]', (el) => el.click());
    await page.waitForSelector('.search-page input');
    await page.waitForFunction(() => document.activeElement === document.querySelector('.search-page input'));
    await page.type('.search-page input', 'Interstellar');
    await page.waitForSelector('[aria-label="Open Interstellar 5"]');
    assert.equal(await page.$('[role="dialog"]'), null, 'a page, not a pop-up');
    await page.$eval('[aria-label="Open Interstellar 5"]', (el) => el.click());
    await page.waitForSelector('#title-page');
    // Back (header button) returns to the search page with the same search.
    await page.$eval('header button[aria-label="Back"]', (el) => el.click());
    await page.waitForSelector('.search-page input');
    assert.equal(await page.$eval('.search-page input', (el) => el.value), 'Interstellar');
    assert.ok(await page.$$eval('[aria-label="Search results"] ul button', (els) => els.length) >= 40);
    // Ctrl+K from another page: the search page, last search selected to type over.
    await page.evaluate(() => { location.hash = 'home'; });
    await page.waitForSelector('#home-page');
    await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control');
    await page.waitForSelector('.search-page input');
    await page.waitForFunction(() => { const i = document.querySelector('.search-page input'); return document.activeElement === i && i.selectionStart === 0 && i.selectionEnd === i.value.length && i.value === 'Interstellar'; });
    assert.deepEqual(errors, []); await page.close();
    console.log('desktop: header search opens the search page; Back returns to it; Ctrl+K selects the last search');
  }
} finally {
  await browser?.close(); await server?.close(); await rm(fixture, { force: true });
}

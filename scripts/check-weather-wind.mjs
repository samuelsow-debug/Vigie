// Run after vite build. The demo runs entirely from local assets without live feeds.
import { chromium } from 'playwright-core';
import { readFile } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(process.argv[2] ?? 'dist');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ hasTouch: true, serviceWorkers: 'block' });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      const path = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
      if (url.origin !== 'https://vigie.test' || !path.startsWith(root + sep)) return route.abort();
      const body = await readFile(path).catch(() => null);
      if (!body) return route.fulfill({ status: 404 });
      const type = { '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
      return route.fulfill({ body, contentType: type[extname(path)] });
    });
    await page.addInitScript(theme => localStorage.setItem('vigie.v1', JSON.stringify({
      version: 2, state: { prefs: { demo: true, view: 'wx', theme } },
    })), theme);
    await page.goto('https://vigie.test/');
    await page.waitForSelector('.wxc-wind-part', { timeout: 8000 }).catch(async e => {
      console.log((await page.locator('body').innerText()).slice(0, 300));
      throw e;
    });
    for (const [width, height] of [[390,844],[960,1280],[1280,960],[1440,900]]) {
      await page.setViewportSize({width, height});
      await page.evaluate(() => document.fonts.ready);
      const pairs = await page.locator('.wxcard:visible').evaluateAll(cards => cards.map(card =>
        [...card.querySelectorAll('.wxc-wind-part')].map(el => el.getBoundingClientRect().toJSON())
      ).filter(pair => pair.length));
      assert.ok(pairs.length > 0);
      for (const [a,b] of pairs) {
        assert.ok(a.width > 0 && b.width > 0 && (a.right <= b.left + 0.5 || a.bottom <= b.top + 0.5));
      }
      console.log(theme, width, pairs.length, 'wind readings checked');
    }
    await page.close();
  }
} finally { await browser.close(); }

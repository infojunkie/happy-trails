/* global window */
// Prototype: browser online/offline events, periodic backend probe, and a
// service worker shell used to reload the page while offline.
//
// Run: node scripts/prototypes/offline-mode/connectivity.mjs [--browser=chromium]

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from '@playwright/test';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const browserName =
  args.find((arg) => arg.startsWith('--browser='))?.split('=')[1] ?? 'chromium';
const browsers = { chromium, firefox, webkit };
const browserType = browsers[browserName];
if (!browserType) {
  console.error(`Unknown browser: ${browserName}`);
  process.exit(1);
}

const SHELL_VERSION = 'shell-v1';
let apiFailures = 0;

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/api/status') {
    if (apiFailures > 0) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, at: Date.now() }));
    return;
  }
  if (url.pathname === '/sw.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
    fs.createReadStream(path.join(DIR, 'connectivity-sw.js')).pipe(res);
    return;
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    const html = fs
      .readFileSync(path.join(DIR, 'connectivity.html'), 'utf8')
      .replace('SHELL_VERSION', SHELL_VERSION);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }
  res.writeHead(404);
  res.end('not found');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitForState(page, expected, timeout = 10_000) {
  const started = Date.now();
  await page.waitForFunction(
    (state) => window.__state === state,
    expected,
    { timeout },
  );
  return Date.now() - started;
}

let browser;
try {
  browser = await browserType.launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error('[pageerror]', error.message));

  await page.goto(baseUrl);
  await page.waitForFunction(() => window.__state === 'online');
  const swReady = await page.evaluate(() => window.__serviceWorkerReady);
  console.log(`SW ready: ${swReady}`);
  if (swReady) {
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  }

  // 1. Browser goes offline: the offline event fires and probes fail.
  const offlineStart = Date.now();
  await context.setOffline(true);
  const offlineTransitionMs = await waitForState(page, 'offline');
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  const offlineEvents = await page.evaluate(() => window.__events);
  const sawOfflineEvent = offlineEvents.some(
    (entry) => entry.event === 'window:offline',
  );
  console.log(
    `PASS setOffline(true): state became offline in ${offlineTransitionMs} ms ` +
      `(${Date.now() - offlineStart} ms wall); window offline event fired: ${sawOfflineEvent}`,
  );

  // 2. Reloading while offline works from the service worker shell cache.
  await page.reload();
  await page.waitForFunction(() => window.__state === 'offline');
  const shell = await page.locator('#shell-version').textContent();
  assert.equal(shell, SHELL_VERSION);
  console.log(
    'PASS page.reload() while offline served the cached service worker shell',
  );

  // 3. Browser comes back online: the online event fires and a probe succeeds.
  const onlineStart = Date.now();
  await context.setOffline(false);
  const onlineTransitionMs = await waitForState(page, 'online');
  const onlineEvents = await page.evaluate(() => window.__events);
  const sawOnlineEvent = onlineEvents.some(
    (entry) => entry.event === 'window:online',
  );
  console.log(
    `PASS setOffline(false): state became online in ${onlineTransitionMs} ms ` +
      `(${Date.now() - onlineStart} ms wall); window online event fired: ${sawOnlineEvent}`,
  );

  // 4. Navigator is online but the backend fails: the periodic probe detects it.
  apiFailures = 1;
  const apiFailStart = Date.now();
  const apiOfflineMs = await waitForState(page, 'offline');
  assert.equal(await page.evaluate(() => window.__navigatorOnLine()), true);
  console.log(
    `PASS backend 503 detected by periodic probe in ${apiOfflineMs} ms ` +
      `(${Date.now() - apiFailStart} ms wall) while navigator.onLine=true`,
  );
  const failEvents = await page.evaluate(() => window.__events);
  assert.ok(failEvents.some((entry) => entry.event === 'probe:503'));

  // 5. Backend recovers: a later periodic probe restores online state.
  apiFailures = 0;
  const recoverMs = await waitForState(page, 'online');
  console.log(
    `PASS backend recovery detected by periodic probe in ${recoverMs} ms`,
  );

  // Give a short pause to confirm no duplicate timers / state flapping.
  await sleep(600);
  assert.equal(await page.evaluate(() => window.__state), 'online');
  console.log('PASS state remained stable online');
} finally {
  if (browser) await browser.close();
  server.close();
}

/* global window */
// Prototype: stream the real server SQLite index into browser OPFS, open it
// with SQLite WASM in a Web Worker, run representative queries, and compare
// the results with node:sqlite on the same file.
//
// Run:
//   npm install --no-save --no-package-lock @sqlite.org/sqlite-wasm
//   node scripts/prototypes/offline-mode/index-cache.mjs [--browser=chromium]
//   node scripts/prototypes/offline-mode/index-cache.mjs --index=path/to/file

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from '@playwright/test';
import {
  INDEX_QUERIES,
  seededRank,
} from './index-cache-queries.mjs';

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const prefix = `--${name}=`;
  const match = args.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
};
const indexPath = path.resolve(
  argValue('index', path.join(ROOT, 'data/happy-trails-index.sqlite')),
);
const browserName = argValue('browser', 'chromium');
const sqliteDist = path.join(
  ROOT,
  'node_modules/@sqlite.org/sqlite-wasm/dist',
);

if (!fs.existsSync(indexPath)) {
  console.error(`Index file not found: ${indexPath}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(sqliteDist, 'sqlite3.wasm'))) {
  console.error(
    'SQLite WASM package missing; run: npm install --no-save --no-package-lock @sqlite.org/sqlite-wasm',
  );
  process.exit(1);
}

function runNodeQueries(indexFile) {
  const db = new DatabaseSync(indexFile, { readOnly: true });
  db.function('random_rank', { deterministic: true }, (id, seed) =>
    seededRank(Number(id), Number(seed)),
  );
  const results = {};
  const timings = {};
  for (const query of INDEX_QUERIES) {
    const started = performance.now();
    const rows =
      query.bind.length > 0
        ? db.prepare(query.sql).all(...query.bind)
        : db.prepare(query.sql).all();
    timings[query.name] = Math.round((performance.now() - started) * 10) / 10;
    results[query.name] = JSON.parse(JSON.stringify(rows));
  }
  db.close();
  return { results, timings };
}

const CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.wasm', 'application/wasm'],
]);

function serveFile(res, filePath) {
  const type =
    CONTENT_TYPES.get(path.extname(filePath)) ?? 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  if (url.pathname === '/') {
    return serveFile(res, path.join(path.dirname(fileURLToPath(import.meta.url)), 'index-cache.html'));
  }
  if (url.pathname === '/worker.mjs') {
    return serveFile(res, path.join(path.dirname(fileURLToPath(import.meta.url)), 'index-cache-worker.mjs'));
  }
  if (url.pathname === '/queries.mjs') {
    return serveFile(res, path.join(path.dirname(fileURLToPath(import.meta.url)), 'index-cache-queries.mjs'));
  }
  if (url.pathname.startsWith('/sqlite/')) {
    const name = path.basename(url.pathname);
    return serveFile(res, path.join(sqliteDist, name));
  }
  if (url.pathname === '/index') {
    const stat = fs.statSync(indexPath);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(stat.size),
      ETag: `W/"${stat.size}-${Math.round(stat.mtimeMs)}"`,
    });
    fs.createReadStream(indexPath).pipe(res);
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
const baseUrl = `http://127.0.0.1:${address.port}`;

const browsers = { chromium, firefox, webkit };
const browserType = browsers[browserName];
if (!browserType) {
  console.error(`Unknown browser: ${browserName}`);
  process.exit(1);
}

let browser;
try {
  const nodeBaseline = runNodeQueries(indexPath);
  const nodeResults = nodeBaseline.results;
  console.log(`Node baseline on ${indexPath}`);
  console.log('Node query timings:', JSON.stringify(nodeBaseline.timings));

  browser = await browserType.launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') console.error('[page]', message.text());
  });
  page.on('pageerror', (error) => console.error('[pageerror]', error.message));

  const started = Date.now();
  await page.goto(baseUrl);
  await page.waitForFunction(() => window.__offlineResult !== undefined, null, {
    timeout: 180_000,
  });
  const first = await page.evaluate(() => window.__offlineResult);
  console.log(`First load (${browserName}) took ${Date.now() - started} ms`);
  console.log(
    'First load metrics:',
    JSON.stringify(
      {
        error: first.error,
        sqliteVersion: first.sqliteVersion,
        initMs: first.initMs,
        fetchWriteMs: first.fetchWriteMs,
        bytes: first.bytes,
        openMs: first.openMs,
        persist: first.persist,
        storageBefore: first.storageBefore,
        storageAfter: first.storageAfter,
        secondHandleWhileOpen: first.secondHandleWhileOpen,
        timings: first.timings,
      },
      null,
      2,
    ),
  );

  if (!first.error) {
    for (const query of INDEX_QUERIES) {
      assert.deepEqual(
        first.results[query.name],
        nodeResults[query.name],
        `mismatch in ${query.name}`,
      );
    }
    console.log('PASS browser results match node:sqlite for all queries');

    // Reload the page in the same context: OPFS should persist the index.
    const reloadStarted = Date.now();
    await page.goto(`${baseUrl}/?reuse=1`);
    await page.waitForFunction(() => window.__offlineResult !== undefined, null, {
      timeout: 60_000,
    });
    const second = await page.evaluate(() => window.__offlineResult);
    console.log(
      `Reused cached OPFS file after reload (${Date.now() - reloadStarted} ms):`,
      JSON.stringify(
        {
          error: second.error,
          bytes: second.bytes,
          openMs: second.openMs,
          timings: second.timings,
        },
        null,
        2,
      ),
    );
    if (!second.error) {
      for (const query of INDEX_QUERIES) {
        assert.deepEqual(
          second.results[query.name],
          nodeResults[query.name],
          `mismatch after reload in ${query.name}`,
        );
      }
      console.log('PASS reloaded page reused OPFS index and matched node:sqlite');
    }
  } else {
    console.log(`Browser run error: ${first.error}`);
  }
} finally {
  if (browser) await browser.close();
  server.close();
}

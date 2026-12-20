/* global self */
import sqlite3InitModule from '/sqlite/index.mjs';
import { INDEX_QUERIES, seededRank } from '/queries.mjs';

let sqlite3Promise = null;

function now() {
  return performance.now();
}

async function initSqlite() {
  if (!sqlite3Promise) sqlite3Promise = sqlite3InitModule();
  return sqlite3Promise;
}

async function writeIndexToOpfs(fileName, url, onProgress) {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(fileName, { create: true });
  const access = await handle.createSyncAccessHandle();
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`index fetch failed: ${response.status}`);
    const total = Number(response.headers.get('content-length') ?? 0);
    const reader = response.body.getReader();
    let offset = 0;
    let lastProgress = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let written = 0;
      while (written < value.byteLength) {
        written += access.write(value.subarray(written), {
          at: offset + written,
        });
      }
      offset += value.byteLength;
      if (offset - lastProgress >= 64 * 1024 * 1024) {
        lastProgress = offset;
        onProgress({ offset, total });
      }
    }
    access.flush();
    return offset;
  } finally {
    access.close();
  }
}

async function opfsFileSize(fileName) {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(fileName);
  const file = await handle.getFile();
  return file.size;
}

async function runQueries(db) {
  const results = {};
  const timings = {};
  db.createFunction('random_rank', (_ctxPtr, id, seed) =>
    seededRank(Number(id), Number(seed)),
  );
  for (const query of INDEX_QUERIES) {
    const started = now();
    const rows =
      query.bind.length > 0
        ? db.exec({
            sql: query.sql,
            bind: query.bind,
            rowMode: 'object',
            returnValue: 'resultRows',
          })
        : db.exec({
            sql: query.sql,
            rowMode: 'object',
            returnValue: 'resultRows',
          });
    results[query.name] = JSON.parse(JSON.stringify(rows));
    timings[query.name] = Math.round((now() - started) * 10) / 10;
  }
  return { results, timings };
}

self.onmessage = async (event) => {
  const { fileName, url, reuse } = event.data;
  const log = (message) => self.postMessage({ type: 'log', message });
  try {
    const started = now();
    const sqlite3 = await initSqlite();
    const initMs = Math.round((now() - started) * 10) / 10;
    log(`SQLite WASM ${sqlite3.version.libVersion} initialized in ${initMs} ms`);
    if (!sqlite3.oo1?.OpfsDb) throw new Error('OPFS VFS is unavailable');

    const storageBefore = await navigator.storage.estimate();
    let persist = null;
    if (navigator.storage.persist) {
      try {
        persist = await navigator.storage.persist();
      } catch (error) {
        persist = `error: ${error.message}`;
      }
    }

    const fetchStarted = now();
    let bytes;
    if (reuse) {
      bytes = await opfsFileSize(fileName);
      log(`reused cached OPFS file (${bytes} bytes)`);
    } else {
      bytes = await writeIndexToOpfs(fileName, url, ({ offset, total }) => {
        self.postMessage({ type: 'progress', offset, total });
      });
      log(`downloaded and wrote ${bytes} bytes in ${Math.round(now() - fetchStarted)} ms`);
    }
    const writeMs = Math.round((now() - fetchStarted) * 10) / 10;

    const openStarted = now();
    const db = new sqlite3.oo1.OpfsDb(`/${fileName}`);
    const openMs = Math.round((now() - openStarted) * 10) / 10;
    const storageAfter = await navigator.storage.estimate();
    try {
      const { results, timings } = await runQueries(db);
      let lock = null;
      try {
        const root = await navigator.storage.getDirectory();
        const handle = await root.getFileHandle(fileName);
        const access = await handle.createSyncAccessHandle();
        access.close();
        lock = 'second sync access handle succeeded';
      } catch (error) {
        lock = `${error.name}: ${error.message}`;
      }
      self.postMessage({
        type: 'result',
        result: {
          sqliteVersion: sqlite3.version.libVersion,
          initMs,
          fetchWriteMs: writeMs,
          bytes,
          openMs,
          persist,
          storageBefore: {
            usage: storageBefore.usage,
            quota: storageBefore.quota,
          },
          storageAfter: {
            usage: storageAfter.usage,
            quota: storageAfter.quota,
          },
          secondHandleWhileOpen: lock,
          timings,
          results,
        },
      });
    } finally {
      db.close();
    }
  } catch (error) {
    self.postMessage({
      type: 'result',
      result: { error: `${error.name}: ${error.message}` },
    });
  }
};

// Validate in-place WAL updates with node:sqlite across threads: a worker
// writes while the main connection keeps reading, with snapshot isolation and
// rollback.
//
// Run: node scripts/prototypes/differential-reindexing/wal-concurrency.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';

function nextMessage(worker) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      worker.off('message', onMessage);
      worker.off('error', onError);
    };
    const onMessage = (message) => {
      cleanup();
      if (message.phase === 'error') reject(new Error(message.message));
      else resolve(message);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    worker.on('message', onMessage);
    worker.on('error', onError);
  });
}

async function send(worker, message, expectedPhase) {
  worker.postMessage(message);
  const reply = await nextMessage(worker);
  assert.equal(
    reply.phase,
    expectedPhase,
    `expected ${expectedPhase}, got ${JSON.stringify(reply)}`,
  );
}

function readValue(db, id) {
  return db.prepare('SELECT v FROM t WHERE id = ?').get(id).v;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ht-wal-proto-'));
  const file = path.join(dir, 'wal.sqlite');
  const workerUrl = new URL('./wal-worker.mjs', import.meta.url);
  let worker;
  let db;

  try {
    db = new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout = 5000');
    const mode = db.prepare('PRAGMA journal_mode = WAL').get().journal_mode;
    assert.equal(mode, 'wal');
    db.exec(`
      CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL);
      BEGIN;
      INSERT INTO t(id, v) VALUES (1, 'old');
    `);
    for (let id = 2; id <= 1000; id += 1) {
      db.prepare('INSERT INTO t(id, v) VALUES (?, ?)').run(id, 'old');
    }
    db.exec('COMMIT');

    worker = new Worker(workerUrl, { workerData: { file } });
    worker.on('error', (error) => {
      console.error('worker error:', error);
      process.exitCode = 1;
    });

    // A. Uncommitted writes from another connection are invisible.
    await send(
      worker,
      { op: 'begin-update', value: 'changed', upTo: 1000 },
      'updated',
    );
    assert.equal(readValue(db, 1), 'old');
    await send(worker, { op: 'commit' }, 'committed');
    assert.equal(readValue(db, 1), 'changed');
    console.log('PASS uncommitted worker write is invisible until commit');

    // B. A long-lived read transaction on the main connection keeps its
    // snapshot while the worker commits new data.
    db.exec('BEGIN');
    assert.equal(readValue(db, 1), 'changed');
    await send(
      worker,
      { op: 'begin-update', value: 'second', upTo: 1000 },
      'updated',
    );
    assert.equal(
      readValue(db, 1),
      'changed',
      'main read transaction must not see uncommitted data',
    );
    await send(worker, { op: 'commit' }, 'committed');
    assert.equal(
      readValue(db, 1),
      'changed',
      'main read transaction must keep its snapshot after worker commit',
    );
    db.exec('COMMIT');
    assert.equal(
      readValue(db, 1),
      'second',
      'new transaction on main connection should see committed data',
    );
    console.log(
      'PASS main reader keeps its snapshot across a worker commit, then sees the new data',
    );

    // C. Worker rollback leaves the previous value intact.
    await send(
      worker,
      { op: 'begin-update', value: 'rolled-back', upTo: 1000 },
      'updated',
    );
    assert.equal(readValue(db, 1), 'second');
    await send(worker, { op: 'rollback' }, 'rolled-back');
    assert.equal(readValue(db, 1), 'second');
    console.log('PASS worker rollback leaves committed data intact');

    // D. WAL sidecar files appear beside the database.
    const walExists = fs.existsSync(`${file}-wal`);
    const shmExists = fs.existsSync(`${file}-shm`);
    assert.ok(walExists && shmExists);
    console.log(`PASS WAL sidecars exist while connections are open (${walExists}, ${shmExists})`);

    await send(worker, { op: 'quit' }, 'closed');
    await worker.terminate();
    worker = undefined;
    db.close();
    db = undefined;
  } finally {
    if (worker) await worker.terminate().catch(() => undefined);
    if (db) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

await main().catch((error) => {
  console.error('FAIL', error);
  process.exitCode = 1;
});

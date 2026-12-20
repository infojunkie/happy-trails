// Validate the copy-and-swap publication model: a copied index is modified,
// renamed over the stable path, and the open main connection keeps serving the
// old inode while a new connection sees the new data. Also measures a
// synthetic file copy to estimate the per-update copy cost.
//
// Run: node scripts/prototypes/differential-reindexing/copy-swap.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function readValue(db) {
  return db.prepare('SELECT v FROM t WHERE id = 1').get().v;
}

function measureCopy(dir, sizeMb) {
  const source = path.join(dir, 'copy-source.bin');
  const target = path.join(dir, 'copy-target.bin');
  const chunk = Buffer.alloc(8 * 1024 * 1024, 0x5a);
  const fd = fs.openSync(source, 'w');
  try {
    for (let written = 0; written < sizeMb * 1024 * 1024; written += chunk.length) {
      fs.writeSync(fd, chunk);
    }
  } finally {
    fs.closeSync(fd);
  }
  const started = process.hrtime.bigint();
  fs.copyFileSync(source, target);
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  fs.rmSync(source, { force: true });
  fs.rmSync(target, { force: true });
  return { sizeMb, elapsedMs, mbPerSecond: sizeMb / (elapsedMs / 1000) };
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ht-copy-swap-'));
  const stable = path.join(dir, 'stable.sqlite');

  try {
    const main = new DatabaseSync(stable);
    main.exec(`
      CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL);
      INSERT INTO t(id, v) VALUES (1, 'old');
    `);
    assert.equal(readValue(main), 'old');

    // Build the new snapshot in a copy and publish it by rename.
    const temp = path.join(dir, 'build.sqlite');
    fs.copyFileSync(stable, temp);
    const writer = new DatabaseSync(temp);
    writer.prepare('UPDATE t SET v = ? WHERE id = 1').run('new');
    writer.close();
    fs.renameSync(temp, stable);

    // The main thread's open connection still points at the old inode.
    assert.equal(readValue(main), 'old');
    const fresh = new DatabaseSync(stable);
    assert.equal(readValue(fresh), 'new');
    fresh.close();
    console.log(
      'PASS rename over the stable path: open main connection keeps serving old data, new connection sees new data',
    );

    // Same with the main connection inside an open read transaction.
    main.exec('BEGIN');
    assert.equal(readValue(main), 'old');
    const temp2 = path.join(dir, 'build2.sqlite');
    fs.copyFileSync(stable, temp2);
    const writer2 = new DatabaseSync(temp2);
    writer2.prepare('UPDATE t SET v = ? WHERE id = 1').run('third');
    writer2.close();
    fs.renameSync(temp2, stable);
    assert.equal(readValue(main), 'old');
    main.exec('COMMIT');
    assert.equal(
      readValue(main),
      'old',
      'the old connection remains bound to the replaced inode',
    );
    const fresh2 = new DatabaseSync(stable);
    assert.equal(readValue(fresh2), 'third');
    fresh2.close();
    main.close();
    console.log(
      'PASS open read transaction survives the rename; the swapped connection is required to see the new file',
    );

    const copy = measureCopy(dir, 256);
    console.log('Copy timing (synthetic 256 MB file):');
    console.log(
      JSON.stringify(
        {
          sizeMb: copy.sizeMb,
          elapsedMs: Math.round(copy.elapsedMs),
          mbPerSecond: Math.round(copy.mbPerSecond),
          extrapolatedMsFor373Mb: Math.round((373 / copy.mbPerSecond) * 1000),
        },
        null,
        2,
      ),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

await main().catch((error) => {
  console.error('FAIL', error);
  process.exitCode = 1;
});

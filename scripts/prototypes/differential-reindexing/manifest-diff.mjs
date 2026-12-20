// Model the source_rows manifest at the 410k-track reference scale and compare
// two diff strategies: JS Maps vs a SQLite TEMP snapshot table with joins.
// Also measures the manifest table's on-disk size.
//
// Run: node scripts/prototypes/differential-reindexing/manifest-diff.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROW_COUNT = 410_000;
const ADDED = Array.from({ length: 10 }, (_, i) => ROW_COUNT + 1 + i);
const REMOVED = [5, 10, 15, 20, 25];
const MODIFIED = Array.from({ length: 20 }, (_, i) => 100 + i * 1000);

function makeHash(seed) {
  let a = seed >>> 0;
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    a = (a + 0x9e3779b9) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    t = (t ^ (t >>> 14)) >>> 0;
    out += t.toString(16).padStart(8, '0');
  }
  return out;
}

function sortedNumbers(values) {
  return values.map(Number).sort((a, b) => a - b);
}

function msSince(started) {
  return Math.round((Number(process.hrtime.bigint() - started) / 1e6) * 10) / 10;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ht-manifest-proto-'));
  const file = path.join(dir, 'manifest.sqlite');
  const findings = {};

  try {
    const db = new DatabaseSync(file);
    db.exec(`
      PRAGMA journal_mode = MEMORY;
      PRAGMA synchronous = OFF;
      PRAGMA temp_store = MEMORY;
      CREATE TABLE source_rows (
        id    INTEGER PRIMARY KEY,
        hash  TEXT NOT NULL
      ) STRICT;
    `);

    let started = process.hrtime.bigint();
    const insertRow = db.prepare(
      'INSERT INTO source_rows(id, hash) VALUES (?, ?)',
    );
    db.exec('BEGIN');
    for (let id = 1; id <= ROW_COUNT; id += 1) {
      insertRow.run(id, makeHash(id));
    }
    db.exec('COMMIT');
    findings.manifest = {
      rows: ROW_COUNT,
      insertMs: msSince(started),
      databaseBytes: fs.statSync(file).size,
      pageCount: Number(db.prepare('PRAGMA page_count').get().page_count),
    };
    console.log(
      `PASS manifest built: ${ROW_COUNT} rows, ` +
        `${(findings.manifest.databaseBytes / 1024 / 1024).toFixed(1)} MB, ` +
        `${findings.manifest.insertMs} ms`,
    );

    const removedSet = new Set(REMOVED);
    const modifiedSet = new Set(MODIFIED);

    // --- SQL approach: TEMP snapshot table + joins -------------------------
    started = process.hrtime.bigint();
    db.exec(
      'CREATE TEMP TABLE snapshot (id INTEGER PRIMARY KEY, hash TEXT NOT NULL) STRICT',
    );
    const insertSnapshot = db.prepare(
      'INSERT INTO snapshot(id, hash) VALUES (?, ?)',
    );
    db.exec('BEGIN');
    for (let id = 1; id <= ROW_COUNT; id += 1) {
      if (removedSet.has(id)) continue;
      const hash = modifiedSet.has(id) ? makeHash(id + 1_000_000) : makeHash(id);
      insertSnapshot.run(id, hash);
    }
    for (const id of ADDED) insertSnapshot.run(id, makeHash(id));
    db.exec('COMMIT');
    findings.sql = { snapshotInsertMs: msSince(started) };

    started = process.hrtime.bigint();
    const sqlAdded = sortedNumbers(
      db
        .prepare(
          `SELECT s.id FROM snapshot s
             LEFT JOIN source_rows m ON m.id = s.id
            WHERE m.id IS NULL`,
        )
        .all()
        .map((row) => row.id),
    );
    findings.sql.addedMs = msSince(started);

    started = process.hrtime.bigint();
    const sqlRemoved = sortedNumbers(
      db
        .prepare(
          `SELECT m.id FROM source_rows m
             LEFT JOIN snapshot s ON s.id = m.id
            WHERE s.id IS NULL`,
        )
        .all()
        .map((row) => row.id),
    );
    findings.sql.removedMs = msSince(started);

    started = process.hrtime.bigint();
    const sqlModified = sortedNumbers(
      db
        .prepare(
          `SELECT m.id FROM source_rows m
             JOIN snapshot s ON s.id = m.id
            WHERE m.hash <> s.hash`,
        )
        .all()
        .map((row) => row.id),
    );
    findings.sql.modifiedMs = msSince(started);

    started = process.hrtime.bigint();
    const sqlCombined = db
      .prepare(
        `SELECT COALESCE(s.id, m.id) AS id,
                CASE
                  WHEN m.id IS NULL THEN 'added'
                  WHEN s.id IS NULL THEN 'removed'
                  ELSE 'modified'
                END AS kind
           FROM source_rows m
           FULL OUTER JOIN snapshot s ON m.id = s.id
          WHERE m.id IS NULL OR s.id IS NULL OR m.hash <> s.hash`,
      )
      .all();
    findings.sql.combinedMs = msSince(started);
    findings.sql.combinedRows = sqlCombined.length;

    assert.deepEqual(sqlAdded, ADDED);
    assert.deepEqual(sqlRemoved, REMOVED);
    assert.deepEqual(sqlModified, MODIFIED);
    assert.equal(sqlCombined.length, ADDED.length + REMOVED.length + MODIFIED.length);

    db.exec('DROP TABLE snapshot');
    console.log(
      `PASS SQL diff: added=${sqlAdded.length}, removed=${sqlRemoved.length}, ` +
        `modified=${sqlModified.length}, ` +
        `added ${findings.sql.addedMs} ms, removed ${findings.sql.removedMs} ms, ` +
        `modified ${findings.sql.modifiedMs} ms, combined ${findings.sql.combinedMs} ms`,
    );

    // --- JS Map approach ----------------------------------------------------
    db.exec('DROP TABLE source_rows');
    db.close();

    // Rebuild a fresh DB so the JS approach measures only map work, not the
    // SQLite snapshot table.
    const jsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ht-manifest-js-'));
    try {
      const jsFile = path.join(jsDir, 'manifest.sqlite');
      const jsDb = new DatabaseSync(jsFile);
      jsDb.exec(`
        PRAGMA journal_mode = MEMORY;
        PRAGMA synchronous = OFF;
        CREATE TABLE source_rows (id INTEGER PRIMARY KEY, hash TEXT NOT NULL) STRICT;
      `);
      const insert = jsDb.prepare(
        'INSERT INTO source_rows(id, hash) VALUES (?, ?)',
      );
      jsDb.exec('BEGIN');
      for (let id = 1; id <= ROW_COUNT; id += 1) {
        insert.run(id, makeHash(id));
      }
      jsDb.exec('COMMIT');

      started = process.hrtime.bigint();
      const manifest = new Map();
      for (const row of jsDb.prepare('SELECT id, hash FROM source_rows').iterate()) {
        manifest.set(Number(row.id), String(row.hash));
      }
      const loadMs = msSince(started);

      started = process.hrtime.bigint();
      const snapshot = new Map(manifest);
      for (const id of REMOVED) snapshot.delete(id);
      for (const id of MODIFIED) snapshot.set(id, makeHash(id + 1_000_000));
      for (const id of ADDED) snapshot.set(id, makeHash(id));
      const cloneMs = msSince(started);

      started = process.hrtime.bigint();
      const jsAdded = [];
      const jsModified = [];
      for (const [id, hash] of snapshot) {
        const old = manifest.get(id);
        if (old === undefined) jsAdded.push(id);
        else if (old !== hash) jsModified.push(id);
      }
      const jsRemoved = [];
      for (const id of manifest.keys()) {
        if (!snapshot.has(id)) jsRemoved.push(id);
      }
      const diffMs = msSince(started);

      assert.deepEqual(sortedNumbers(jsAdded), ADDED);
      assert.deepEqual(sortedNumbers(jsRemoved), REMOVED);
      assert.deepEqual(sortedNumbers(jsModified), MODIFIED);

      findings.js = {
        loadMs,
        cloneMs,
        diffMs,
        heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      };
      console.log(
        `PASS JS diff: load ${loadMs} ms, clone ${cloneMs} ms, diff ${diffMs} ms, ` +
          `heapUsed ${findings.js.heapUsedMb} MB (includes both maps)`,
      );
      jsDb.close();
    } finally {
      fs.rmSync(jsDir, { recursive: true, force: true });
    }

    console.log('\nSummary:');
    console.log(JSON.stringify(findings, null, 2));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

await main().catch((error) => {
  console.error('FAIL', error);
  process.exitCode = 1;
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { indexBuildSignature } from '../../src/server/indexMeta.js';
import { SqliteIndex } from '../../src/server/sqlite.js';
import { createFixtureContext } from '../fixtures/library.js';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'happy-trails-index-test-'));
}

test('a file-backed index builds, queries, and keeps its file on close', async () => {
  const dir = makeTempDir();
  const file = path.join(dir, 'index.sqlite');

  const context = await createFixtureContext({ indexDbPath: file });
  try {
    assert.ok(fs.existsSync(file));
    assert.ok(fs.statSync(file).size > 0);

    const result = context.index.queryTracks({
      q: 'track:"so what"',
      sort: 'added',
      order: 'desc',
      seed: 0,
      offset: 0,
      limit: 10,
    });
    assert.equal(result.total, 1);
    assert.equal(result.tracks[0]?.title, 'So What');

    const random = context.index.queryTracks({
      q: '',
      sort: 'random',
      order: 'desc',
      seed: 99,
      offset: 0,
      limit: 5,
    });
    assert.equal(random.tracks.length, 5);
  } finally {
    context.close();
    // The index is persistent: closing must not remove the file.
    assert.equal(fs.existsSync(file), true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a persisted index file can be reopened by another connection', async () => {
  const dir = makeTempDir();
  const file = path.join(dir, 'index.sqlite');

  const context = await createFixtureContext({ indexDbPath: file });
  try {
    // This is the handoff the builder worker and startup both use: close the
    // connection but leave the file for another owner.
    context.index.persist();
    assert.ok(fs.existsSync(file));

    const opened = SqliteIndex.openExisting(
      file,
      context.index.buildSignature,
    );
    assert.ok(opened);
    try {
      const result = opened.queryTracks({
        q: 'track:"so what"',
        sort: 'added',
        order: 'desc',
        seed: 0,
        offset: 0,
        limit: 10,
      });
      assert.equal(result.total, 1);
      assert.equal(result.tracks[0]?.title, 'So What');

      // The reopened connection must register the random-sort function too.
      const random = opened.queryTracks({
        q: '',
        sort: 'random',
        order: 'desc',
        seed: 99,
        offset: 0,
        limit: 5,
      });
      assert.equal(random.tracks.length, 5);
    } finally {
      opened.close();
    }

    assert.equal(fs.existsSync(file), true);
  } finally {
    context.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the persisted index records its fingerprint, version, and signature', async () => {
  const dir = makeTempDir();
  const file = path.join(dir, 'index.sqlite');

  const context = await createFixtureContext({
    indexDbPath: file,
    indexBuildOptions: { fingerprint: 'f-1', buildSignature: 'sig-1' },
  });
  try {
    assert.equal(context.index.fingerprint, 'f-1');
    assert.equal(context.index.buildSignature, 'sig-1');
    assert.equal(context.index.version, 1);
    context.index.persist();

    const matching = SqliteIndex.openExisting(file, 'sig-1');
    assert.ok(matching);
    assert.equal(matching.fingerprint, 'f-1');
    assert.equal(matching.version, 1);
    assert.equal(matching.albumCount, context.index.albumCount);
    assert.equal(matching.trackCount, context.index.trackCount);
    matching.close();

    // A different code/configuration signature invalidates the file.
    assert.equal(SqliteIndex.openExisting(file, 'sig-2'), null);
  } finally {
    context.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the real build signature round-trips through a persisted file', async () => {
  const dir = makeTempDir();
  const file = path.join(dir, 'index.sqlite');
  const signature = indexBuildSignature();
  assert.match(signature, /^[0-9a-f]{64}$/);
  assert.equal(signature, indexBuildSignature());

  const context = await createFixtureContext({
    indexDbPath: file,
    indexBuildOptions: { fingerprint: 'snapshot-1', buildSignature: signature },
  });
  context.index.persist();

  try {
    const reopened = SqliteIndex.openExisting(file, signature);
    assert.ok(reopened);
    assert.equal(reopened.fingerprint, 'snapshot-1');
    assert.equal(reopened.buildSignature, signature);
    reopened.close();

    assert.equal(SqliteIndex.openExisting(file, `${signature}0`), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an index with a different schema version is rejected', async () => {
  const dir = makeTempDir();
  const file = path.join(dir, 'index.sqlite');

  const context = await createFixtureContext({
    indexDbPath: file,
    indexBuildOptions: { fingerprint: 'f-1', buildSignature: 'sig-1' },
  });
  context.index.persist();

  const db = new DatabaseSync(file);
  db.exec("UPDATE meta SET value = '999' WHERE key = 'schema_version'");
  db.close();

  try {
    assert.equal(SqliteIndex.openExisting(file, 'sig-1'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a database without index metadata is rejected', async () => {
  const dir = makeTempDir();
  const file = path.join(dir, 'other.sqlite');

  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE other(x INTEGER)');
  db.close();

  try {
    assert.equal(SqliteIndex.openExisting(file), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('building a second file-backed index leaves the first one intact', async () => {
  const dir = makeTempDir();
  const first = path.join(dir, 'first.sqlite');
  const second = path.join(dir, 'second.sqlite');

  const one = await createFixtureContext({ indexDbPath: first });
  const two = await createFixtureContext({ indexDbPath: second });
  try {
    assert.ok(fs.existsSync(first));
    assert.ok(fs.existsSync(second));
    assert.equal(one.index.albumCount, two.index.albumCount);
  } finally {
    one.close();
    two.close();
    assert.equal(fs.existsSync(first), true);
    assert.equal(fs.existsSync(second), true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

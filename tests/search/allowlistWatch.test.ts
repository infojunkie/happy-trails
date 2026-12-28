import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  allowlistChangeReasons,
  checkAllowlists,
  createAllowlistWatch,
} from '../../src/server/allowlistWatch.js';

test('allowlist watching detects meaningful file changes only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happy-trails-watch-'));
  const artistPath = path.join(dir, 'artist.txt');
  const albumPath = path.join(dir, 'album.txt');
  const seriesPath = path.join(dir, 'series.txt');
  try {
    fs.writeFileSync(artistPath, 'A & B\n', 'utf8');
    fs.writeFileSync(albumPath, 'Verve Remixed // The Hits\n', 'utf8');
    fs.writeFileSync(
      seriesPath,
      'Rock Candy=Rock Candy Edition\n',
      'utf8',
    );

    const initial = createAllowlistWatch({
      artistPath,
      albumPath,
      seriesPath,
    });
    assert.deepEqual(initial.artistEntries, ['A & B']);
    assert.deepEqual(initial.albumEntries, ['Verve Remixed // The Hits']);
    assert.deepEqual(initial.seriesEntries, [
      { name: 'Rock Candy', match: 'Rock Candy Edition' },
    ]);
    assert.deepEqual(checkAllowlists(initial).changed, []);

    fs.writeFileSync(artistPath, 'A & B\nC & D\n', 'utf8');
    const artistChange = checkAllowlists(initial);
    assert.deepEqual(artistChange.changed, ['artist']);
    assert.deepEqual(artistChange.state.artistEntries, ['A & B', 'C & D']);
    assert.notEqual(artistChange.state.artistHash, initial.artistHash);

    // Blank lines and surrounding spaces do not change the parsed entries,
    // so they update the hash without asking for a rebuild.
    fs.writeFileSync(artistPath, '\n  A & B  \n\nC & D\n', 'utf8');
    const cosmetic = checkAllowlists(artistChange.state);
    assert.deepEqual(cosmetic.changed, []);
    assert.notEqual(cosmetic.state.artistHash, artistChange.state.artistHash);
    assert.deepEqual(cosmetic.state.artistEntries, ['A & B', 'C & D']);

    fs.writeFileSync(seriesPath, 'Millennium\n', 'utf8');
    const seriesChange = checkAllowlists(cosmetic.state);
    assert.deepEqual(seriesChange.changed, ['series']);
    assert.deepEqual(seriesChange.state.seriesEntries, [
      { name: 'Millennium', match: 'Millennium' },
    ]);

    fs.writeFileSync(albumPath, 'Literal // Title\n', 'utf8');
    const albumChange = checkAllowlists(seriesChange.state);
    assert.deepEqual(albumChange.changed, ['album']);
    assert.deepEqual(albumChange.state.albumEntries, ['Literal // Title']);

    fs.writeFileSync(artistPath, 'Changed Artist\n', 'utf8');
    const both = checkAllowlists(albumChange.state);
    assert.deepEqual(both.changed, ['artist']);
    assert.deepEqual(both.state.artistEntries, ['Changed Artist']);

    fs.rmSync(artistPath);
    const missing = checkAllowlists(both.state);
    assert.deepEqual(missing.changed, []);
    assert.equal(missing.state.artistMissing, true);
    assert.equal(missing.state.artistHash, null);
    assert.deepEqual(missing.state.artistEntries, ['Changed Artist']);

    fs.writeFileSync(artistPath, 'Changed Artist\n', 'utf8');
    const restored = checkAllowlists(missing.state);
    assert.deepEqual(restored.changed, []);
    assert.equal(restored.state.artistMissing, false);

    fs.writeFileSync(artistPath, 'Brand New\n', 'utf8');
    const reappeared = checkAllowlists(restored.state);
    assert.deepEqual(reappeared.changed, ['artist']);
    assert.deepEqual(reappeared.state.artistEntries, ['Brand New']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing allowlist at startup is flagged, not fatal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happy-trails-watch-'));
  const artistPath = path.join(dir, 'missing.txt');
  try {
    const state = createAllowlistWatch({
      artistPath,
      albumPath: null,
      seriesPath: null,
    });
    assert.equal(state.artistMissing, true);
    assert.deepEqual(state.artistEntries, []);
    assert.deepEqual(checkAllowlists(state).changed, []);

    fs.writeFileSync(artistPath, 'A & B\n', 'utf8');
    const created = checkAllowlists(state);
    assert.deepEqual(created.changed, ['artist']);
    assert.equal(created.state.artistMissing, false);
    assert.deepEqual(created.state.artistEntries, ['A & B']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('unconfigured allowlist paths never report changes', () => {
  const state = createAllowlistWatch({
    artistPath: null,
    albumPath: null,
    seriesPath: null,
  });
  assert.deepEqual(state.artistEntries, []);
  assert.deepEqual(state.albumEntries, []);
  assert.deepEqual(state.seriesEntries, []);
  assert.deepEqual(checkAllowlists(state).changed, []);
});

test('allowlist change reasons name the changed files', () => {
  assert.deepEqual(
    allowlistChangeReasons(['artist', 'album', 'series'], {
      artistPath: '/config/artist-allowlist.txt',
      albumPath: '/config/album-allowlist.txt',
      seriesPath: null,
    }),
    [
      'artist allowlist changed (/config/artist-allowlist.txt)',
      'album allowlist changed (/config/album-allowlist.txt)',
      'series allowlist changed',
    ],
  );
});

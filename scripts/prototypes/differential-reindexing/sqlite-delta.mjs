// Validate SQLite-side assumptions for differential reindexing against the
// real index schema: FTS trigger maintenance on incremental inserts, updates,
// deletes, cascade deletes, transaction rollback, and the INSERT OR REPLACE
// hazard.
//
// Run: node --import tsx scripts/prototypes/differential-reindexing/sqlite-delta.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteIndex } from '../../../src/server/sqlite.ts';
import { foldAlnum } from '../../../src/shared/text.ts';

function albumRow(overrides = {}) {
  return {
    album: 'Test Album',
    artist: 'Test Artist',
    year: 2020,
    track_count: 2,
    duration: 300,
    latest: '2024-02-01T00:00:00',
    genres: 'Rock',
    track_artists: ['Test Artist'],
    composers: [],
    comments: [],
    title_track: false,
    cover_path: '/music/test/01.flac',
    ...overrides,
  };
}

function trackRow(overrides = {}) {
  return {
    id: 1,
    title: 'Original Song',
    artist: 'Test Artist',
    album_artist: 'Test Artist',
    source_album: 'Test Album',
    composer: null,
    genre: 'Rock',
    year: 2020,
    track: 1,
    disc: 1,
    duration: 100,
    date: '2024-01-01T00:00:00',
    format: 'flac',
    path: '/music/test/01.flac',
    ...overrides,
  };
}

function ftsPhrase(text) {
  return `"${text.replaceAll('"', '""')}"`;
}

function matchCount(db, table, text) {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${table} MATCH ?`)
    .get(ftsPhrase(text));
  return Number(row.n);
}

function checkFtsIntegrity(db, table) {
  db.exec(`INSERT INTO ${table}(${table}) VALUES ('integrity-check')`);
}

function insertAlbum(db, { id, key, album, artist = 'Test Artist' }) {
  db.prepare(
    `INSERT INTO albums(
       id, key, album, artist, year, track_count, duration, latest, cover_path,
       track_only, search_text, search_album, search_artist, search_source,
       search_composer, album_rank, artist_rank, key_rank
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    key,
    album,
    artist,
    2024,
    1,
    100,
    '2024-01-01T00:00:00',
    '/music/x/01.flac',
    0,
    foldAlnum(album),
    foldAlnum(album),
    foldAlnum(artist),
    foldAlnum(album),
    '',
    999_999,
    999_999,
    999_999,
  );
}

function insertTrack(
  db,
  { id, albumId, title, albumArtist = 'Test Artist', sourceAlbum = 'Test Album' },
) {
  db.prepare(
    `INSERT INTO tracks(
       id, album_id, title, artist, source_album, year, disc, track, duration,
       playable, date, genre_names, region_names, genre_keys, region_keys,
       track_series_names, track_series_keys, search_title, search_artist,
       search_source, search_composer, artist_rank, album_rank
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    albumId,
    title,
    albumArtist,
    sourceAlbum,
    2024,
    1,
    1,
    100,
    1,
    '2024-01-01T00:00:00',
    '["Rock"]',
    '[]',
    '["rock"]',
    '[]',
    '[]',
    '[]',
    foldAlnum(title),
    foldAlnum(albumArtist),
    foldAlnum(sourceAlbum),
    '',
    999_999,
    999_999,
  );
}

function buildFileIndex(file) {
  const albums = [
    albumRow(),
    albumRow({
      album: 'Second Album',
      artist: 'Other Artist',
      track_count: 1,
      duration: 150,
      genres: 'Jazz',
      track_artists: ['Other Artist'],
      cover_path: '/music/other/01.flac',
    }),
  ];
  const tracks = [
    trackRow({ id: 1, title: 'Original Song', track: 1 }),
    trackRow({ id: 2, title: 'Second Song', track: 2 }),
    trackRow({
      id: 3,
      title: 'Jazz Tune',
      artist: 'Other Artist',
      album_artist: 'Other Artist',
      source_album: 'Second Album',
      genre: 'Jazz',
      track: 1,
      path: '/music/other/01.flac',
    }),
  ];
  return SqliteIndex.build(albums, tracks, 1, file, {
    fingerprint: 'proto-fp',
    buildSignature: 'proto-sig',
  });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ht-sqlite-delta-'));
  const file = path.join(dir, 'index.sqlite');
  const findings = [];

  try {
    const built = await buildFileIndex(file);
    built.persist();

    const db = new DatabaseSync(file);
    const sqliteVersion = db.prepare('SELECT sqlite_version() AS v').get().v;
    console.log(`SQLite ${sqliteVersion}`);

    // node:sqlite enables foreign key constraints by default
    // (enableForeignKeyConstraints defaults to true).
    const fkDefault = Number(
      db.prepare('PRAGMA foreign_keys').get().foreign_keys,
    );
    const recursiveDefault = Number(
      db.prepare('PRAGMA recursive_triggers').get().recursive_triggers,
    );
    assert.equal(fkDefault, 1);
    assert.equal(recursiveDefault, 0);
    console.log(
      `PASS fresh node:sqlite connection: foreign_keys=${fkDefault} (default ON), ` +
        `recursive_triggers=${recursiveDefault}`,
    );
    db.exec('PRAGMA foreign_keys = ON');

    // 1. Insert a track: tracks_ai keeps track_search in sync.
    insertTrack(db, { id: 100, albumId: 1, title: 'Brand New Song' });
    assert.equal(matchCount(db, 'track_search', 'brand new'), 1);
    checkFtsIntegrity(db, 'track_search');
    console.log('PASS insert track updates track_search');

    // 2. Update search_title: tracks_au replaces the FTS entry.
    db.prepare(
      'UPDATE tracks SET title = ?, search_title = ? WHERE id = ?',
    ).run('Updated Song', foldAlnum('Updated Song'), 100);
    assert.equal(matchCount(db, 'track_search', 'brand new'), 0);
    assert.equal(matchCount(db, 'track_search', 'updated song'), 1);
    checkFtsIntegrity(db, 'track_search');
    console.log('PASS update search_title keeps track_search in sync');

    // 3. Updating a non-search column leaves FTS untouched.
    db.prepare('UPDATE tracks SET duration = 321 WHERE id = ?').run(100);
    assert.equal(matchCount(db, 'track_search', 'updated song'), 1);
    checkFtsIntegrity(db, 'track_search');
    console.log('PASS non-search column update leaves track_search intact');

    // 4. Delete a track: tracks_ad removes the FTS entry.
    db.prepare('DELETE FROM tracks WHERE id = ?').run(100);
    assert.equal(matchCount(db, 'track_search', 'updated song'), 0);
    checkFtsIntegrity(db, 'track_search');
    console.log('PASS delete track removes track_search entry');

    // 5. Album insert/update/delete triggers.
    insertAlbum(db, { id: 50, key: 'proto-50', album: 'Third Album' });
    assert.equal(matchCount(db, 'album_search', 'third album'), 1);
    db.prepare(
      'UPDATE albums SET search_text = ?, search_album = ?, search_source = ? WHERE id = ?',
    ).run(
      foldAlnum('Renamed Album'),
      foldAlnum('Renamed Album'),
      foldAlnum('Renamed Album'),
      50,
    );
    assert.equal(matchCount(db, 'album_search', 'third album'), 0);
    assert.equal(matchCount(db, 'album_search', 'renamed album'), 1);
    checkFtsIntegrity(db, 'album_search');
    db.prepare('DELETE FROM albums WHERE id = ?').run(50);
    assert.equal(matchCount(db, 'album_search', 'renamed album'), 0);
    checkFtsIntegrity(db, 'album_search');
    console.log('PASS album insert/update/delete keeps album_search in sync');

    // 6. Deleting an album cascades to tracks and the track delete trigger
    // still fires, leaving no stale track_search entry.
    insertAlbum(db, { id: 51, key: 'proto-51', album: 'Cascade Album' });
    insertTrack(db, {
      id: 101,
      albumId: 51,
      title: 'Cascade Song',
      sourceAlbum: 'Cascade Album',
    });
    assert.equal(matchCount(db, 'track_search', 'cascade song'), 1);
    db.prepare('DELETE FROM albums WHERE id = ?').run(51);
    assert.equal(
      Number(db.prepare('SELECT COUNT(*) AS n FROM tracks WHERE id = 101').get().n),
      0,
    );
    assert.equal(matchCount(db, 'track_search', 'cascade song'), 0);
    checkFtsIntegrity(db, 'track_search');
    console.log(
      'PASS FK cascade delete removes tracks and fires tracks_ad (no stale FTS)',
    );

    // 7. Explicit delete-then-insert (the proposed pattern) is clean.
    insertAlbum(db, { id: 53, key: 'proto-53', album: 'Explicit Album' });
    insertTrack(db, {
      id: 103,
      albumId: 53,
      title: 'Explicit Song',
      sourceAlbum: 'Explicit Album',
    });
    db.prepare('DELETE FROM albums WHERE id = ?').run(53);
    db.prepare('DELETE FROM tracks WHERE id = ?').run(103);
    insertAlbum(db, { id: 53, key: 'proto-53', album: 'Fresh Album' });
    assert.equal(matchCount(db, 'album_search', 'explicit album'), 0);
    assert.equal(matchCount(db, 'album_search', 'fresh album'), 1);
    checkFtsIntegrity(db, 'album_search');
    console.log('PASS explicit delete + insert leaves no stale album_search');

    // 8. A connection with foreign keys explicitly disabled does not cascade
    // album deletes to tracks, leaving the track row and its FTS entry behind.
    const noFk = new DatabaseSync(file, {
      enableForeignKeyConstraints: false,
    });
    assert.equal(
      Number(noFk.prepare('PRAGMA foreign_keys').get().foreign_keys),
      0,
    );
    insertAlbum(noFk, { id: 54, key: 'proto-54', album: 'No Cascade Album' });
    insertTrack(noFk, {
      id: 104,
      albumId: 54,
      title: 'No Cascade Song',
      sourceAlbum: 'No Cascade Album',
    });
    noFk.prepare('DELETE FROM albums WHERE id = ?').run(54);
    assert.equal(
      Number(
        noFk.prepare('SELECT COUNT(*) AS n FROM tracks WHERE id = 104').get().n,
      ),
      1,
    );
    assert.equal(matchCount(noFk, 'track_search', 'no cascade song'), 1);
    noFk.prepare('DELETE FROM tracks WHERE id = ?').run(104);
    assert.equal(matchCount(noFk, 'track_search', 'no cascade song'), 0);
    noFk.close();
    console.log(
      'PASS enableForeignKeyConstraints:false skips cascade deletes (orphan track left)',
    );

    // 9. Rollback reverts both content and FTS changes.
    db.exec('BEGIN');
    db.prepare('DELETE FROM tracks WHERE id = ?').run(1);
    assert.equal(matchCount(db, 'track_search', 'original song'), 0);
    db.exec('ROLLBACK');
    assert.equal(matchCount(db, 'track_search', 'original song'), 1);
    checkFtsIntegrity(db, 'track_search');
    console.log('PASS rollback restores content and FTS');

    // 9. INSERT OR REPLACE hazard: replacing by PK deletes the row and
    // cascades to tracks. With recursive_triggers OFF the album delete
    // trigger does not fire, so the old search tokens may remain.
    insertAlbum(db, { id: 52, key: 'proto-52', album: 'Old Replace Album' });
    insertTrack(db, {
      id: 102,
      albumId: 52,
      title: 'Old Replace Song',
      sourceAlbum: 'Old Replace Album',
    });
    db.prepare(
      `INSERT OR REPLACE INTO albums(
         id, key, album, artist, year, track_count, duration, latest,
         cover_path, track_only, search_text, search_album, search_artist,
         search_source, search_composer, album_rank, artist_rank, key_rank
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      52,
      'proto-52',
      'Fresh New Album',
      'Test Artist',
      2024,
      1,
      100,
      '2024-01-01T00:00:00',
      '/music/x/01.flac',
      0,
      foldAlnum('Fresh New Album'),
      foldAlnum('Fresh New Album'),
      foldAlnum('Test Artist'),
      foldAlnum('Fresh New Album'),
      '',
      999_999,
      999_999,
      999_999,
    );
    const tracksAfterReplace = Number(
      db.prepare('SELECT COUNT(*) AS n FROM tracks WHERE id = 102').get().n,
    );
    const staleOldTokens = matchCount(db, 'album_search', 'old replace');
    const newTokens = matchCount(db, 'album_search', 'fresh new');
    assert.equal(tracksAfterReplace, 0);
    findings.push({
      insertOrReplaceDeletedTracks: tracksAfterReplace === 0,
      staleOldAlbumSearchMatches: staleOldTokens,
      newAlbumSearchMatches: newTokens,
    });
    console.log(
      `PASS INSERT OR REPLACE hazard observed: tracks removed=${tracksAfterReplace === 0}, ` +
        `stale old album_search matches=${staleOldTokens}, new matches=${newTokens}`,
    );

    db.close();
    console.log('\nSummary:');
    console.log(JSON.stringify({ findings }, null, 2));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

await main().catch((error) => {
  console.error('FAIL', error);
  process.exitCode = 1;
});

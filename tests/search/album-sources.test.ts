import assert from 'node:assert/strict';
import test from 'node:test';
import type { AlbumRow, TrackIndexRow } from '../../src/server/db.js';
import { albumSourceKey } from '../../src/server/search.js';
import { SqliteIndex } from '../../src/server/sqlite.js';

const ARTIST = 'Box Artist';

function row(title: string, path: string): AlbumRow {
  return {
    album: title,
    artist: ARTIST,
    year: 2000,
    track_count: 1,
    duration: 120,
    latest: '2024-01-01T00:00:00',
    genres: 'Pop',
    track_artists: [ARTIST],
    composers: [],
    comments: [],
    title_track: false,
    cover_path: path,
  };
}

function track(id: number, title: string, album: string, path: string): TrackIndexRow {
  return {
    id,
    title,
    artist: ARTIST,
    album_artist: ARTIST,
    source_album: album,
    composer: null,
    genre: 'Pop',
    year: 2000,
    track: 1,
    disc: 1,
    duration: 120,
    date: '2024-01-01T00:00:00',
    format: 'flac',
    path,
  };
}

test('album folder and per-source cover paths are indexed', async () => {
  const index = await SqliteIndex.build(
    [
      row('Box // Disc 1', '/volume1/music/Box/CD1/01.flac'),
      row('Box // Disc 2', '/volume1/music/Box/CD2/01.flac'),
    ],
    [
      track(1, 'Disc One', 'Box // Disc 1', '/volume1/music/Box/CD1/01.flac'),
      track(2, 'Disc Two', 'Box // Disc 2', '/volume1/music/Box/CD2/01.flac'),
    ],
    1,
    ':memory:',
    {
      fingerprint: 'folders',
      buildSignature: 'folders',
      watermark: { lastMdate: '2024-01-01T00:00:00.000000', maxId: 2 },
    },
  );
  try {
    assert.equal(index.albumFolderFor('Box', ARTIST), '/volume1/music/Box');
    assert.equal(
      index.discCoverPathFor('Box', ARTIST, albumSourceKey('Box // Disc 1')),
      '/volume1/music/Box/CD1/01.flac',
    );
    assert.equal(
      index.discCoverPathFor('Box', ARTIST, albumSourceKey('Box // Disc 2')),
      '/volume1/music/Box/CD2/01.flac',
    );
    assert.equal(
      index.discCoverPathFor('Box', ARTIST, albumSourceKey('Other')),
      null,
    );
  } finally {
    index.close();
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AlbumRow, TrackIndexRow } from '../../src/server/db.js';
import { Library } from '../../src/server/library.js';
import { SqliteIndex } from '../../src/server/sqlite.js';

const albumRow: AlbumRow = {
  album: 'Album One',
  artist: 'Artist A',
  year: 2000,
  track_count: 1,
  duration: 100,
  latest: '2024-01-01T00:00:00',
  genres: null,
  track_artists: ['Artist A'],
  composers: [],
  comments: [],
  cover_path: '',
  title_track: false,
};

const trackRow: TrackIndexRow = {
  id: 1,
  title: 'One',
  artist: 'Artist A',
  album_artist: 'Artist A',
  source_album: 'Album One',
  composer: null,
  genre: null,
  year: 2000,
  track: 1,
  disc: 1,
  duration: 100,
  date: '2024-01-01T00:00:00',
  format: 'flac',
};

test('fakeVersionBump advances status and every query version', async () => {
  const index = await SqliteIndex.build([albumRow], [trackRow], 1);
  const library = new Library();
  // Attach the built index without starting the database-backed library.
  const internals = library as unknown as {
    index: SqliteIndex | null;
    version: number;
  };
  internals.index = index;
  internals.version = 1;

  const albumsQuery = {
    q: '',
    sort: 'added' as const,
    order: 'desc' as const,
    seed: 0,
    offset: 0,
    limit: 10,
  };
  const artistsQuery = { q: '', offset: 0, limit: 10 };
  const versions = () => ({
    status: library.status().libraryVersion,
    albums: library.queryAlbums(albumsQuery).libraryVersion,
    tracks: library.queryTracks(albumsQuery).libraryVersion,
    artists: library.queryArtists(artistsQuery).libraryVersion,
    albumTracks: library.queryAlbumTracks(albumsQuery).libraryVersion,
  });

  try {
    assert.deepEqual(versions(), {
      status: 1,
      albums: 1,
      tracks: 1,
      artists: 1,
      albumTracks: 1,
    });

    assert.equal(library.fakeVersionBump(), 2);
    assert.deepEqual(versions(), {
      status: 2,
      albums: 2,
      tracks: 2,
      artists: 2,
      albumTracks: 2,
    });

    assert.equal(library.fakeVersionBump(), 3);
    assert.deepEqual(versions(), {
      status: 3,
      albums: 3,
      tracks: 3,
      artists: 3,
      albumTracks: 3,
    });
  } finally {
    library.stop();
  }
});

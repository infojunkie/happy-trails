import assert from 'node:assert/strict';
import test from 'node:test';
import { setAlbumAllowlist } from '../../src/server/allowlistState.js';
import type { AlbumRow, TrackIndexRow } from '../../src/server/db.js';
import {
  albumAllowlistKeys,
  albumKey,
  albumSourceLabel,
  normalizeAlbumName,
} from '../../src/server/search.js';
import {
  incrementalTrackAlbumKey,
  SqliteIndex,
} from '../../src/server/sqlite.js';

const LITERAL_TITLE = 'Verve Remixed // The Hits';
const BASE_TITLE = 'Verve Remixed';

function albumRow(title: string, path: string): AlbumRow {
  return {
    album: title,
    artist: 'Various Artists',
    year: 2001,
    track_count: 1,
    duration: 120,
    latest: '2024-01-01T00:00:00',
    genres: 'Pop',
    track_artists: ['Various Artists'],
    composers: [],
    comments: [],
    title_track: false,
    cover_path: path,
  };
}

function trackRow(
  id: number,
  title: string,
  album: string,
  path: string,
): TrackIndexRow {
  return {
    id,
    title,
    artist: 'Various Artists',
    album_artist: 'Various Artists',
    source_album: album,
    composer: null,
    genre: 'Pop',
    year: 2001,
    track: 1,
    disc: 1,
    duration: 120,
    date: '2024-01-01T00:00:00',
    format: 'flac',
    path,
  };
}

async function buildIndex(): Promise<SqliteIndex> {
  return SqliteIndex.build(
    [albumRow(LITERAL_TITLE, '/music/v1.flac'), albumRow(BASE_TITLE, '/music/v2.flac')],
    [
      trackRow(1, 'Literal Song', LITERAL_TITLE, '/music/v1.flac'),
      trackRow(2, 'Base Song', BASE_TITLE, '/music/v2.flac'),
    ],
    1,
    ':memory:',
    {
      fingerprint: 'allowlist-test',
      buildSignature: 'allowlist-test',
      watermark: { lastMdate: '2024-01-01T00:00:00.000000', maxId: 2 },
    },
  );
}

test('allowlisted album titles stay literal and do not merge with their base', async () => {
  setAlbumAllowlist([]);
  assert.equal(normalizeAlbumName(LITERAL_TITLE), BASE_TITLE);
  assert.equal(albumSourceLabel(LITERAL_TITLE, BASE_TITLE), 'The Hits');

  setAlbumAllowlist(['  verve remixed  //  the hits  ']);
  try {
    assert.deepEqual(albumAllowlistKeys(), ['verve remixed // the hits']);
    assert.equal(normalizeAlbumName(LITERAL_TITLE), LITERAL_TITLE);
    assert.equal(
      normalizeAlbumName('  Verve Remixed // The Hits  '),
      LITERAL_TITLE,
    );
    assert.equal(albumSourceLabel(LITERAL_TITLE, LITERAL_TITLE), null);
    // Punctuation stays significant: a different title keeps the normal rule.
    assert.equal(
      normalizeAlbumName('Verve Remixed // The Hits // Deluxe'),
      BASE_TITLE,
    );
    assert.equal(
      albumSourceLabel('Abbey Road // Bonus Tracks', 'Abbey Road'),
      'Bonus Tracks',
    );
    assert.equal(
      incrementalTrackAlbumKey(
        trackRow(1, 'Literal Song', LITERAL_TITLE, '/music/v1.flac'),
      ),
      albumKey(LITERAL_TITLE, 'Various Artists'),
    );

    const index = await buildIndex();
    try {
      const albums = index.queryAlbums({
        q: '',
        sort: 'album',
        order: 'asc',
        seed: 0,
        offset: 0,
        limit: 100,
      }).albums;
      assert.deepEqual(
        albums.map((album) => album.album).sort(),
        [BASE_TITLE, LITERAL_TITLE].sort(),
      );
      assert.ok(
        albums.every(
          (album) => album.key === albumKey(album.album, 'Various Artists'),
        ),
      );

      const literal = index.queryAlbums({
        q: `album:=="${LITERAL_TITLE}"`,
        sort: 'album',
        order: 'asc',
        seed: 0,
        offset: 0,
        limit: 100,
      });
      assert.deepEqual(
        literal.albums.map((album) => album.album),
        [LITERAL_TITLE],
      );

      const base = index.queryAlbums({
        q: `album:=="${BASE_TITLE}"`,
        sort: 'album',
        order: 'asc',
        seed: 0,
        offset: 0,
        limit: 100,
      });
      assert.deepEqual(
        base.albums.map((album) => album.album),
        [BASE_TITLE],
      );

      const literalTracks = index.queryTracks({
        q: `album:=="${LITERAL_TITLE}"`,
        sort: 'album',
        order: 'asc',
        seed: 0,
        offset: 0,
        limit: 100,
      });
      assert.deepEqual(
        literalTracks.tracks.map((track) => track.title),
        ['Literal Song'],
      );
    } finally {
      index.close();
    }
  } finally {
    setAlbumAllowlist([]);
  }
});

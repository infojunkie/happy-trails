import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { AlbumRow, TrackIndexRow } from '../../src/server/db.js';
import { albumKey, albumSourceKey } from '../../src/server/search.js';
import { rankNormalizer } from '../../src/server/ranks.js';
import {
  IncrementalFallbackError,
  incrementalTrackAlbumKey,
  SqliteIndex,
} from '../../src/server/sqlite.js';

const ALPHA_KEY = albumKey('Alpha', 'Artist One');
const BETA_KEY = albumKey('Beta', 'Artist Two');

const ALPHA: AlbumRow = {
  album: 'Alpha',
  artist: 'Artist One',
  year: 2001,
  track_count: 2,
  duration: 300,
  latest: '2024-01-02T00:00:00',
  genres: 'Rock,Pop',
  track_artists: ['Artist One', 'Artist Two'],
  composers: ['Comp One'],
  comments: ['c1'],
  title_track: false,
  cover_path: '/music/A1.flac',
};

const BETA: AlbumRow = {
  album: 'Beta',
  artist: 'Artist Two',
  year: 2002,
  track_count: 2,
  duration: 400,
  latest: '2024-01-04T00:00:00',
  genres: 'Jazz',
  track_artists: ['Artist Two'],
  composers: [],
  comments: [],
  title_track: false,
  cover_path: '/music/B1.flac',
};

function track(overrides: Partial<TrackIndexRow> & Pick<TrackIndexRow, 'id' | 'title'>): TrackIndexRow {
  return {
    artist: 'Artist One',
    album_artist: 'Artist One',
    source_album: 'Alpha',
    composer: null,
    genre: 'Rock,Pop',
    year: 2001,
    track: 1,
    disc: 1,
    duration: 150,
    date: '2024-01-01T00:00:00',
    format: 'flac',
    path: '/music/A1.flac',
    ...overrides,
  };
}

const BASE_TRACKS: TrackIndexRow[] = [
  track({
    id: 1,
    title: 'Alpha One',
    composer: 'Comp One',
    date: '2024-01-01T00:00:00',
  }),
  track({
    id: 2,
    title: 'Alpha Two',
    artist: 'Artist Two',
    genre: 'Pop',
    track: 2,
    date: '2024-01-02T00:00:00',
    path: '/music/A2.flac',
    track_series: ['Folder Series'],
  }),
  track({
    id: 3,
    title: 'Beta One',
    artist: 'Artist Two',
    album_artist: 'Artist Two',
    source_album: 'Beta',
    genre: 'Jazz',
    year: 2002,
    duration: 200,
    date: '2024-01-03T00:00:00',
    path: '/music/B1.flac',
  }),
  track({
    id: 4,
    title: 'Beta Two',
    artist: 'Artist Two',
    album_artist: 'Artist Two',
    source_album: 'Beta',
    genre: 'Jazz',
    year: 2002,
    track: 2,
    duration: 200,
    date: '2024-01-04T00:00:00',
    path: '/music/B2.flac',
  }),
];

async function buildIndex(
  albums: AlbumRow[],
  tracks: TrackIndexRow[],
  version = 1,
  fingerprint = 'snap-1',
): Promise<SqliteIndex> {
  return SqliteIndex.build(
    albums.map((row) => ({ ...row })),
    tracks.map((row) => ({ ...row })),
    version,
    ':memory:',
    {
      fingerprint,
      buildSignature: 'test-signature',
      watermark: { lastMdate: '2024-01-04T00:00:00.000000', maxId: 4 },
    },
  );
}

function snapshot(index: SqliteIndex) {
  const queryAlbums = (
    q = '',
    sort: 'album' | 'artist' = 'album',
    order: 'asc' | 'desc' = 'asc',
  ) =>
    index.queryAlbums({
      q,
      sort,
      order,
      seed: 0,
      offset: 0,
      limit: 1000,
    }).albums;
  const queryTracks = (
    q = '',
    sort: 'album' | 'artist' = 'album',
    order: 'asc' | 'desc' = 'asc',
  ) =>
    index.queryTracks({
      q,
      sort,
      order,
      seed: 0,
      offset: 0,
      limit: 1000,
    }).tracks;
  const queries = [
    '',
    'alpha',
    'beta',
    'jazz',
    'rock',
    'composer:comp',
    'artist:one',
    'artist:two',
    'album:=="Alpha"',
    'artist:=="Artist One"',
    'albumartist:one',
    'albumartist:=="Artist Two"',
    'composer:=="Comp One"',
    'track:=="Alpha One"',
    '=="Artist one"',
  ];
  return {
    albums: queryAlbums(),
    albumsByArtist: queryAlbums('', 'artist', 'asc'),
    albumsByArtistDesc: queryAlbums('', 'artist', 'desc'),
    tracks: queryTracks(),
    tracksByArtist: queryTracks('', 'artist', 'asc'),
    tracksByArtistDesc: queryTracks('', 'artist', 'desc'),
    genres: index.genres(),
    regions: index.regions(),
    series: index.series(),
    albumFolder: index.albumFolderFor('Alpha', 'Artist One'),
    sourceCover: index.discCoverPathFor(
      'Alpha',
      'Artist One',
      albumSourceKey('Alpha'),
    ),
    searches: queries.map((q) => ({
      q,
      albums: queryAlbums(q),
      tracks: queryTracks(q),
    })),
  };
}

async function applyAndCompare(
  albumsAfter: AlbumRow[],
  tracksAfter: TrackIndexRow[],
  affectedAlbums: AlbumRow[],
  affectedTracks: TrackIndexRow[],
  affectedKeys: string[],
): Promise<SqliteIndex> {
  const incremental = await buildIndex(
    [ALPHA, BETA],
    BASE_TRACKS,
  );
  await incremental.applyIncremental({
    affectedKeys,
    albums: affectedAlbums,
    tracks: affectedTracks,
    version: 2,
    fingerprint: 'snap-2',
    buildSignature: 'test-signature',
    watermark: { lastMdate: '2024-01-05T00:00:00.000000', maxId: 5 },
  });
  const full = await buildIndex(albumsAfter, tracksAfter, 2, 'snap-2');
  assert.deepEqual(snapshot(incremental), snapshot(full));
  return incremental;
}

test('incremental update modifies track metadata and album aggregates', async () => {
  const updatedTrack = {
    ...BASE_TRACKS[0]!,
    title: 'Alpha One Updated',
    composer: 'Comp Two',
    genre: 'Rock+Blues',
    duration: 170,
    date: '2024-01-05T00:00:00',
  };
  const alphaAfter: AlbumRow = {
    ...ALPHA,
    duration: 320,
    latest: '2024-01-05T00:00:00',
    genres: 'Rock,Pop,Blues',
    composers: ['Comp Two'],
  };
  const tracksAfter = [updatedTrack, ...BASE_TRACKS.slice(1)];
  const index = await applyAndCompare(
    [alphaAfter, BETA],
    tracksAfter,
    [alphaAfter],
    tracksAfter.filter((row) => incrementalTrackAlbumKey(row) === ALPHA_KEY),
    [ALPHA_KEY],
  );
  assert.equal(index.queryTracks({
    q: 'track:"alpha one updated"',
    sort: 'album',
    order: 'asc',
    seed: 0,
    offset: 0,
    limit: 10,
  }).total, 1);
  assert.equal(
    index.queryTracks({
      q: 'track:"alpha one"',
      sort: 'album',
      order: 'asc',
      seed: 0,
      offset: 0,
      limit: 10,
    }).tracks[0]?.title,
    'Alpha One Updated',
  );
  assert.ok(index.genres().some((genre) => genre.name === 'Blues'));
});

test('incremental update adds and deletes tracks in an existing album', async () => {
  const added = track({
    id: 5,
    title: 'Alpha Three',
    composer: 'Comp Three',
    genre: 'Rock',
    track: 3,
    duration: 100,
    date: '2024-01-06T00:00:00',
    path: '/music/A3.flac',
  });
  const alphaAdded: AlbumRow = {
    ...ALPHA,
    track_count: 3,
    duration: 400,
    latest: '2024-01-06T00:00:00',
    genres: 'Rock,Pop',
    composers: ['Comp One', 'Comp Three'],
  };
  await applyAndCompare(
    [alphaAdded, BETA],
    [...BASE_TRACKS, added],
    [alphaAdded],
    [...BASE_TRACKS.slice(0, 2), added],
    [ALPHA_KEY],
  );

  // Remove Alpha Two; its FTS tokens must disappear too.
  const alphaDeleted: AlbumRow = {
    ...ALPHA,
    track_count: 1,
    duration: 150,
    latest: '2024-01-01T00:00:00',
    genres: 'Rock,Pop',
    track_artists: ['Artist One'],
    composers: ['Comp One'],
  };
  const index = await applyAndCompare(
    [alphaDeleted, BETA],
    [BASE_TRACKS[0]!, BASE_TRACKS[2]!, BASE_TRACKS[3]!],
    [alphaDeleted],
    [BASE_TRACKS[0]!],
    [ALPHA_KEY],
  );
  assert.equal(index.queryTracks({
    q: 'track:"alpha two"',
    sort: 'album',
    order: 'asc',
    seed: 0,
    offset: 0,
    limit: 10,
  }).total, 0);
  assert.equal(index.albumForKey(ALPHA_KEY)?.trackCount, 1);
});

test('incremental update moves a track between existing albums', async () => {
  const moved = {
    ...BASE_TRACKS[0]!,
    id: 1,
    title: 'Alpha One Moved',
    artist: 'Artist One',
    album_artist: 'Artist Two',
    source_album: 'Beta',
    genre: 'Jazz',
    year: 2002,
    date: '2024-01-06T00:00:00',
  };
  const alphaAfter: AlbumRow = {
    ...ALPHA,
    track_count: 1,
    duration: 150,
    latest: '2024-01-02T00:00:00',
    genres: 'Pop',
    track_artists: ['Artist Two'],
    composers: [],
  };
  const betaAfter: AlbumRow = {
    ...BETA,
    track_count: 3,
    duration: 550,
    latest: '2024-01-06T00:00:00',
    track_artists: ['Artist One', 'Artist Two'],
    composers: ['Comp One'],
  };
  await applyAndCompare(
    [alphaAfter, betaAfter],
    [moved, BASE_TRACKS[1]!, BASE_TRACKS[2]!, BASE_TRACKS[3]!],
    [alphaAfter, betaAfter],
    [moved, BASE_TRACKS[1]!, BASE_TRACKS[2]!, BASE_TRACKS[3]!],
    [ALPHA_KEY, BETA_KEY],
  );
});

test('incremental update adds a new track artist and a brand-new album', async () => {
  const newArtistTrack = track({
    id: 5,
    title: 'Alpha Three',
    artist: 'Brand New Artist',
    track: 3,
    duration: 150,
    date: '2024-01-07T00:00:00',
  });
  const alphaAfter: AlbumRow = {
    ...ALPHA,
    track_count: 3,
    duration: 450,
    latest: '2024-01-07T00:00:00',
    track_artists: ['Artist One', 'Artist Two', 'Brand New Artist'],
  };
  await applyAndCompare(
    [alphaAfter, BETA],
    [...BASE_TRACKS, newArtistTrack],
    [alphaAfter],
    [BASE_TRACKS[0]!, BASE_TRACKS[1]!, newArtistTrack],
    [ALPHA_KEY],
  );

  const gammaKey = albumKey('Gamma', 'Brand New Artist');
  const gammaAlbum: AlbumRow = {
    ...ALPHA,
    album: 'Gamma',
    artist: 'Brand New Artist',
    track_count: 1,
    duration: 180,
    latest: '2024-01-08T00:00:00',
    genres: 'Electronic',
    track_artists: ['Brand New Artist'],
    composers: [],
    comments: [],
    cover_path: '/music/G1.flac',
  };
  const gammaTrack = track({
    id: 5,
    title: 'Gamma One',
    artist: 'Brand New Artist',
    album_artist: 'Brand New Artist',
    source_album: 'Gamma',
    composer: null,
    genre: 'Electronic',
    year: 2024,
    track: 1,
    duration: 180,
    date: '2024-01-08T00:00:00',
    path: '/music/G1.flac',
  });
  await applyAndCompare(
    [ALPHA, BETA, gammaAlbum],
    [...BASE_TRACKS, gammaTrack],
    [gammaAlbum],
    [gammaTrack],
    [gammaKey],
  );
});

test('incremental update deletes an album and the last track of an artist', async () => {
  // Delete both Beta tracks: the album disappears, while its artist remains
  // present through Alpha Two.
  await applyAndCompare(
    [ALPHA],
    [BASE_TRACKS[0]!, BASE_TRACKS[1]!],
    [],
    [],
    [BETA_KEY],
  );

  // Remove Alpha One, leaving Artist One with no remaining indexed tracks.
  const alphaAfter: AlbumRow = {
    ...ALPHA,
    track_count: 1,
    duration: 150,
    latest: '2024-01-02T00:00:00',
    genres: 'Pop',
    track_artists: ['Artist Two'],
    composers: [],
  };
  const index = await applyAndCompare(
    [alphaAfter, BETA],
    [BASE_TRACKS[1]!, BASE_TRACKS[2]!, BASE_TRACKS[3]!],
    [alphaAfter],
    [BASE_TRACKS[1]!],
    [ALPHA_KEY],
  );
  assert.equal(
    index.queryTracks({
      q: 'track:"alpha one"',
      sort: 'artist',
      order: 'asc',
      seed: 0,
      offset: 0,
      limit: 10,
    }).total,
    0,
  );

  // Re-adding Artist One later works even though its old rank dictionary
  // entry was left behind as a stale gap.
  const readded = track({
    id: 6,
    title: 'Alpha Three',
    artist: 'Artist One',
    track: 2,
    date: '2024-01-09T00:00:00',
    path: '/music/A3.flac',
  });
  const alphaWithReturn: AlbumRow = {
    ...alphaAfter,
    track_count: 2,
    duration: 300,
    latest: '2024-01-09T00:00:00',
    track_artists: ['Artist One', 'Artist Two'],
  };
  await index.applyIncremental({
    affectedKeys: [ALPHA_KEY],
    albums: [alphaWithReturn],
    tracks: [BASE_TRACKS[1]!, readded],
    version: 3,
    fingerprint: 'snap-3',
    buildSignature: 'test-signature',
    watermark: { lastMdate: '2024-01-09T00:00:00.000000', maxId: 6 },
  });
  const full = await buildIndex(
    [alphaWithReturn, BETA],
    [BASE_TRACKS[1]!, readded, BASE_TRACKS[2]!, BASE_TRACKS[3]!],
    3,
    'snap-3',
  );
  assert.deepEqual(snapshot(index), snapshot(full));
});

test('incremental update renames an album to a new key', async () => {
  const renamedKey = albumKey('Alpha Renamed', 'Artist One');
  const alphaRenamed: AlbumRow = {
    ...ALPHA,
    album: 'Alpha Renamed',
    cover_path: '/music/A1.flac',
  };
  const movedTracks = BASE_TRACKS.slice(0, 2).map((row) => ({
    ...row,
    source_album: 'Alpha Renamed',
  }));
  await applyAndCompare(
    [alphaRenamed, BETA],
    [...movedTracks, BASE_TRACKS[2]!, BASE_TRACKS[3]!],
    [alphaRenamed],
    movedTracks,
    [ALPHA_KEY, renamedKey],
  );
});

test('incremental update adds a new track-only album', async () => {
  const looseKey = albumKey('Loose Set', 'Loose Artist');
  const looseAlbum: AlbumRow = {
    ...ALPHA,
    album: 'Loose Set',
    artist: 'Loose Artist',
    track_count: 1,
    duration: 200,
    latest: '2024-01-10T00:00:00',
    genres: 'Folk',
    track_artists: ['Loose Artist'],
    composers: [],
    comments: [],
    track_only: true,
    cover_path: '/loose/1.flac',
  };
  const looseTrack = track({
    id: 5,
    title: 'Loose One',
    artist: 'Loose Artist',
    album_artist: 'Loose Artist',
    source_album: 'Loose Set',
    genre: 'Folk',
    year: 2024,
    track: 1,
    duration: 200,
    date: '2024-01-10T00:00:00',
    path: '/loose/1.flac',
    track_series: ['Loose Folder'],
  });
  const index = await applyAndCompare(
    [ALPHA, BETA, looseAlbum],
    [...BASE_TRACKS, looseTrack],
    [looseAlbum],
    [looseTrack],
    [looseKey],
  );
  assert.equal(
    index.queryAlbums({
      q: 'album:"loose set"',
      sort: 'album',
      order: 'asc',
      seed: 0,
      offset: 0,
      limit: 10,
    }).total,
    0,
  );
  assert.equal(
    index.queryTracks({
      q: 'track:"loose one"',
      sort: 'artist',
      order: 'asc',
      seed: 0,
      offset: 0,
      limit: 10,
    }).total,
    1,
  );
  assert.ok(index.series().some((row) => row.name === 'Loose Folder' && row.trackCount === 1));
});

test('incremental update rejects mismatched source data and leaves the index unchanged', async () => {
  const index = await buildIndex([ALPHA, BETA], BASE_TRACKS);
  const before = snapshot(index);
  await assert.rejects(
    index.applyIncremental({
      affectedKeys: [ALPHA_KEY],
      albums: [{ ...ALPHA, track_count: 3 }],
      tracks: [BASE_TRACKS[0]!, BASE_TRACKS[1]!],
      version: 2,
      fingerprint: 'snap-2',
      buildSignature: 'test-signature',
      watermark: { lastMdate: '2024-01-05T00:00:00.000000', maxId: 5 },
    }),
    IncrementalFallbackError,
  );
  assert.deepEqual(snapshot(index), before);

  await assert.rejects(
    index.applyIncremental({
      affectedKeys: [ALPHA_KEY],
      albums: [ALPHA],
      tracks: [BASE_TRACKS[2]!],
      version: 2,
      fingerprint: 'snap-2',
      buildSignature: 'test-signature',
      watermark: { lastMdate: '2024-01-05T00:00:00.000000', maxId: 5 },
    }),
    IncrementalFallbackError,
  );
  assert.deepEqual(snapshot(index), before);
});


function assertRankTablesConsistent(databasePath: string): void {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const ranks = new Map<string, Map<string, number>>();
    const rows = db
      .prepare('SELECT kind, fold_key, rank FROM rank_groups')
      .all() as Array<{ kind: string; fold_key: string; rank: number }>;
    for (const row of rows) {
      const kind = String(row.kind);
      let map = ranks.get(kind);
      if (!map) {
        map = new Map<string, number>();
        ranks.set(kind, map);
      }
      map.set(String(row.fold_key), Number(row.rank));
    }
    const normalize = {
      album: rankNormalizer('album'),
      album_artist: rankNormalizer('album_artist'),
      album_key: rankNormalizer('album_key'),
      track_artist: rankNormalizer('track_artist'),
    };
    const albums = db
      .prepare(
        'SELECT id, album, artist, key, album_rank, artist_rank, key_rank FROM albums',
      )
      .all() as Array<{
      id: number;
      album: string;
      artist: string;
      key: string;
      album_rank: number;
      artist_rank: number;
      key_rank: number;
    }>;
    for (const album of albums) {
      assert.equal(
        Number(album.album_rank),
        ranks.get('album')?.get(normalize.album(album.album)),
        `album_rank mismatch for ${album.album}`,
      );
      assert.equal(
        Number(album.artist_rank),
        ranks.get('album_artist')?.get(normalize.album_artist(album.artist)),
        `artist_rank mismatch for ${album.artist}`,
      );
      assert.equal(
        Number(album.key_rank),
        ranks.get('album_key')?.get(normalize.album_key(album.key)),
        `key_rank mismatch for ${album.key}`,
      );
    }
    const tracks = db
      .prepare(
        `SELECT t.id, t.artist, t.album_rank, t.artist_rank,
                a.album_rank AS album_row_rank, a.artist AS album_artist
           FROM tracks t JOIN albums a ON a.id = t.album_id`,
      )
      .all() as Array<{
      id: number;
      artist: string | null;
      album_rank: number;
      artist_rank: number;
      album_row_rank: number;
      album_artist: string;
    }>;
    for (const track of tracks) {
      assert.equal(
        Number(track.album_rank),
        Number(track.album_row_rank),
        `track ${track.id} album_rank copy mismatch`,
      );
      const effectiveArtist =
        (track.artist ?? '').trim() || track.album_artist;
      assert.equal(
        Number(track.artist_rank),
        ranks.get('track_artist')?.get(normalize.track_artist(effectiveArtist)),
        `track ${track.id} artist_rank mismatch`,
      );
    }
  } finally {
    db.close();
  }
}

function compressRankTable(databasePath: string): void {
  const db = new DatabaseSync(databasePath);
  try {
    const compress = (
      kind: string,
      targets: Array<{ table: 'albums' | 'tracks'; column: string }>,
    ): void => {
      const rows = db
        .prepare(
          'SELECT fold_key, rank FROM rank_groups WHERE kind = ? ORDER BY rank, fold_key',
        )
        .all(kind) as Array<{ fold_key: string; rank: number }>;
      const oldRanks = [...new Set(rows.map((row) => Number(row.rank)))];
      const mapping = new Map<number, number>();
      oldRanks.forEach((oldRank, index) => mapping.set(oldRank, index));
      const updateKey = db.prepare(
        'UPDATE rank_groups SET rank = ? WHERE kind = ? AND fold_key = ?',
      );
      for (const row of rows) {
        const oldRank = Number(row.rank);
        const newRank = mapping.get(oldRank);
        if (newRank !== undefined) {
          updateKey.run(newRank, kind, String(row.fold_key));
        }
      }
      for (const target of targets) {
        const changes = [...mapping.entries()].filter(
          ([oldRank, newRank]) => oldRank !== newRank,
        );
        if (changes.length === 0) continue;
        const cases = changes.map(() => 'WHEN ? THEN ?').join(' ');
        const placeholders = changes.map(() => '?').join(', ');
        db.prepare(
          `UPDATE ${target.table}
              SET ${target.column} = CASE ${target.column} ${cases} ELSE ${target.column} END
            WHERE ${target.column} IN (${placeholders})`,
        ).run(
          ...changes.flatMap(([oldRank, newRank]) => [oldRank, newRank]),
          ...changes.map(([oldRank]) => oldRank),
        );
      }
    };
    compress('album', [
      { table: 'albums', column: 'album_rank' },
      { table: 'tracks', column: 'album_rank' },
    ]);
    compress('album_artist', [
      { table: 'albums', column: 'artist_rank' },
    ]);
    compress('album_key', [{ table: 'albums', column: 'key_rank' }]);
    compress('track_artist', [
      { table: 'tracks', column: 'artist_rank' },
    ]);
  } finally {
    db.close();
  }
}

test('incremental rebalance updates existing rank columns across all families', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happy-trails-rebalance-'));
  const file = path.join(dir, 'index.sqlite');
  try {
    const built = await buildIndexFile(file, [ALPHA, BETA], BASE_TRACKS);
    built.persist();
    // Collapse every family to adjacent ranks so adding a value between two
    // existing sorted neighbours forces a real rebalance in SQLite.
    compressRankTable(file);

    const index = SqliteIndex.openExisting(file, 'test-signature');
    assert.ok(index);
    // Album title, album artist and track artist all land between existing
    // values. A second album's opaque key also lands between the two existing
    // album keys, so every sparse rank family collides and rebalances.
    const newKey = albumKey('Alpha Renamed', 'Artist One A');
    const newAlbum: AlbumRow = {
      ...ALPHA,
      album: 'Alpha Renamed',
      artist: 'Artist One A',
      track_count: 1,
      duration: 150,
      latest: '2024-01-05T00:00:00',
      genres: 'Rock',
      track_artists: ['Artist One A'],
      composers: [],
      comments: [],
      cover_path: '/music/N1.flac',
    };
    const newTrack = track({
      id: 5,
      title: 'Renamed One',
      artist: 'Artist One A',
      album_artist: 'Artist One A',
      source_album: 'Alpha Renamed',
      composer: null,
      genre: 'Rock',
      year: 2021,
      track: 1,
      duration: 150,
      date: '2024-01-05T00:00:00',
      path: '/music/N1.flac',
    });
    const newKey2 = albumKey('Beta A', 'Artist One A');
    const newAlbum2: AlbumRow = {
      ...newAlbum,
      album: 'Beta A',
      cover_path: '/music/N2.flac',
    };
    const newTrack2 = track({
      ...newTrack,
      id: 6,
      title: 'Beta A One',
      source_album: 'Beta A',
      path: '/music/N2.flac',
    });
    await index.applyIncremental({
      affectedKeys: [newKey, newKey2],
      albums: [newAlbum, newAlbum2],
      tracks: [newTrack, newTrack2],
      version: 2,
      fingerprint: 'snap-2',
      buildSignature: 'test-signature',
      watermark: { lastMdate: '2024-01-05T00:00:00.000000', maxId: 6 },
    });
    index.persist();

    const reopened = SqliteIndex.openExisting(file, 'test-signature');
    assert.ok(reopened);
    assertRankTablesConsistent(file);
    const full = await buildIndex(
      [ALPHA, BETA, newAlbum, newAlbum2],
      [...BASE_TRACKS, newTrack, newTrack2],
      2,
      'snap-2',
    );
    assert.deepEqual(snapshot(reopened), snapshot(full));
    reopened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('incremental updates persist metadata and rows in a file-backed index', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happy-trails-incremental-'));
  const file = path.join(dir, 'index.sqlite');
  try {
    const built = await buildIndexFile(file, [ALPHA, BETA], BASE_TRACKS);
    built.persist();
    assertRankTablesConsistent(file);

    const opened = SqliteIndex.openExisting(file, 'test-signature');
    assert.ok(opened);
    assert.equal(opened.lastMdate, '2024-01-04T00:00:00.000000');
    assert.equal(opened.maxId, 4);
    assert.equal(
      opened.trackLocations([1]).get(1)?.albumKey,
      ALPHA_KEY,
    );
    assert.ok(opened.albumKeyInfo([ALPHA_KEY]).existing.has(ALPHA_KEY));
    assert.deepEqual(opened.albumKeyInfo([ALPHA_KEY]).targets, [
      { artist: 'Artist One', title: 'Alpha' },
    ]);

    const updatedTrack = {
      ...BASE_TRACKS[0]!,
      title: 'Alpha One Persisted',
      date: '2024-01-06T00:00:00',
    };
    const alphaAfter: AlbumRow = {
      ...ALPHA,
      latest: '2024-01-06T00:00:00',
    };
    await opened.applyIncremental({
      affectedKeys: [ALPHA_KEY],
      albums: [alphaAfter],
      tracks: [updatedTrack, BASE_TRACKS[1]!],
      version: 2,
      fingerprint: 'snap-2',
      buildSignature: 'test-signature',
      watermark: { lastMdate: '2024-01-06T00:00:00.000000', maxId: 6 },
    });
    opened.persist();

    const reopened = SqliteIndex.openExisting(file, 'test-signature');
    assert.ok(reopened);
    assertRankTablesConsistent(file);
    assert.equal(reopened.version, 2);
    assert.equal(reopened.fingerprint, 'snap-2');
    assert.equal(reopened.lastMdate, '2024-01-06T00:00:00.000000');
    assert.equal(reopened.maxId, 6);
    const result = reopened.queryTracks({
      q: 'track:"alpha one persisted"',
      sort: 'album',
      order: 'asc',
      seed: 0,
      offset: 0,
      limit: 10,
    });
    assert.equal(result.total, 1);
    assert.equal(result.tracks[0]?.title, 'Alpha One Persisted');
    reopened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function buildIndexFile(
  file: string,
  albums: AlbumRow[],
  tracks: TrackIndexRow[],
): Promise<SqliteIndex> {
  return SqliteIndex.build(
    albums.map((row) => ({ ...row })),
    tracks.map((row) => ({ ...row })),
    1,
    file,
    {
      fingerprint: 'snap-1',
      buildSignature: 'test-signature',
      watermark: { lastMdate: '2024-01-04T00:00:00.000000', maxId: 4 },
    },
  );
}

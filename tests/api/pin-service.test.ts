import assert from 'node:assert/strict';
import test from 'node:test';
import type { DsmPin } from '../../src/server/dsm.js';
import {
  combinePinQueries,
  filterPinsByQuery,
  genrePinQuery,
  PinService,
  pinItem,
  resolvePinnedPlaylists,
  type PinSearchLibrary,
  type PinSource,
} from '../../src/server/pins.js';
import type { PinItem, PlaylistSummary } from '../../src/shared/types.js';

test('genre pins use the same genre/region split as the index', () => {
  assert.equal(genrePinQuery('Art Rock'), 'genre:"Art Rock"');
  assert.equal(
    genrePinQuery('Rock, USA'),
    'genre:"Rock" AND region:"USA"',
  );
  assert.equal(
    genrePinQuery('Chanson, Egypt'),
    'genre:"Chanson" AND region:"Egypt"',
  );
  // Slashes and plus signs split into separate genre/region terms.
  assert.equal(
    genrePinQuery('Chanson/Brazil'),
    'genre:"Chanson" AND region:"Brazil"',
  );
  assert.equal(
    genrePinQuery('Rock+USA'),
    'genre:"Rock" AND region:"USA"',
  );
  assert.equal(genrePinQuery(''), null);
});

test('artist pins and unresolved album pins become search queries', () => {
  const artist = pinItem(
    {
      id: '1',
      name: 'The Beatles',
      type: 'artist',
      criteria: { artist: 'The Beatles' },
    },
    () => null,
  );
  assert.equal(artist?.query, 'artist:"The Beatles"');

  const album = pinItem(
    {
      id: '2',
      name: 'Unknown album',
      type: 'album',
      criteria: { album: 'Missing', album_artist: 'Nobody' },
    },
    () => null,
  );
  assert.equal(
    album?.query,
    'album:"Missing" AND artist:"Nobody"',
  );

  assert.equal(
    pinItem(
      {
        id: '3',
        name: 'Folder',
        type: 'folder',
        criteria: { path: '/music/x' },
      },
      () => null,
    ),
    null,
  );
});

test('playlist pins resolve by smart id and normal playlist path', () => {
  const playlists: PlaylistSummary[] = [
    {
      id: 'playlist_personal_normal/fixme',
      name: 'FIXME',
      library: 'personal',
      type: 'normal',
    },
    {
      id: 'playlist_shared_normal/boogie',
      name: 'Boogie Nite',
      library: 'shared',
      type: 'normal',
    },
    {
      id: 'playlist_shared_smart/actual-name',
      name: 'Actual smart name',
      library: 'shared',
      type: 'smart',
    },
  ];
  const pins: DsmPin[] = [
    {
      id: 'p1',
      name: 'Custom smart label',
      type: 'playlist',
      criteria: { playlist: 'playlist_shared_smart/actual-name' },
    },
    {
      id: 'p2',
      name: 'Boogie Nite',
      type: 'playlist',
      criteria: {
        path: '/volume1/music/playlists/Boogie Nite.m3u',
        playlist: 'shared',
      },
    },
    {
      id: 'p3',
      name: 'Boogie Nite',
      type: 'playlist',
      criteria: { playlist: 'playlist_shared_normal/boogie' },
    },
    {
      id: 'p4',
      name: 'Missing',
      type: 'playlist',
      criteria: { playlist: 'playlist_shared_normal/missing' },
    },
  ];

  assert.deepEqual(
    resolvePinnedPlaylists(pins, playlists).map((playlist) => playlist.id),
    ['playlist_shared_smart/actual-name', 'playlist_shared_normal/boogie'],
  );
});

test('pin filtering intersects pin targets with the current search', () => {
  assert.equal(combinePinQueries('', 'artist:"X"'), 'artist:"X"');
  assert.equal(combinePinQueries('genre:"Jazz"', ''), 'genre:"Jazz"');
  assert.equal(
    combinePinQueries('genre:"Jazz"', 'artist:"X"'),
    '(genre:"Jazz") AND (artist:"X")',
  );
  // An implicit keyword phrase stays a phrase when combined in parentheses.
  assert.equal(
    combinePinQueries('fernanda jobim', 'artist:"X"'),
    '("fernanda jobim") AND (artist:"X")',
  );

  const albumPin: PinItem = {
    id: 'a',
    type: 'album',
    name: 'Abbey Road',
    album: {
      key: 'album-key',
      album: 'Abbey Road',
      artist: 'The Beatles',
      artists: ['The Beatles'],
      year: 1969,
      trackCount: 1,
      duration: 200,
      latest: null,
      genres: [],
      regions: [],
      series: [],
      comments: [],
    },
  };
  const artistPin: PinItem = {
    id: 'b',
    type: 'artist',
    name: 'The Beatles',
    query: 'artist:"The Beatles"',
  };
  const genrePin: PinItem = {
    id: 'c',
    type: 'genre',
    name: 'Rock, USA',
    query: 'genre:"Rock" AND region:"USA"',
  };
  const emptyPin: PinItem = { id: 'd', type: 'album', name: 'No target' };

  const albumChecks: string[] = [];
  const queries: string[] = [];
  const library: PinSearchLibrary = {
    albumMatchesQuery(key, q) {
      albumChecks.push(`${key}|${q}`);
      return q === 'genre:"Jazz"';
    },
    queryAlbums(query) {
      queries.push(query.q);
      const matchesArtist =
        query.q.includes('(genre:"Jazz") AND (artist:"The Beatles")');
      return { total: matchesArtist ? 1 : 0, albums: [], libraryVersion: 1 };
    },
  };

  const all = [albumPin, artistPin, genrePin, emptyPin];
  // An empty query leaves the pin list untouched and does no lookups.
  assert.deepEqual(filterPinsByQuery(all, '', library), all);
  assert.deepEqual(albumChecks, []);
  assert.deepEqual(queries, []);

  const filtered = filterPinsByQuery(all, 'genre:"Jazz"', library);
  assert.deepEqual(filtered.map((pin) => pin.id), ['a', 'b']);
  assert.deepEqual(albumChecks, ['album-key|genre:"Jazz"']);
  assert.deepEqual(queries, [
    '(genre:"Jazz") AND (artist:"The Beatles")',
    '(genre:"Jazz") AND (genre:"Rock" AND region:"USA")',
  ]);
});

test('refresh bypasses the pin list cache', async () => {
  let calls = 0;
  const source: PinSource = {
    async listPins() {
      calls += 1;
      return [];
    },
  };
  const service = new PinService();

  await service.list(source, 'refresh-pins');
  await service.list(source, 'refresh-pins');
  assert.equal(calls, 1);
  await service.list(source, 'refresh-pins', true);
  assert.equal(calls, 2);
});

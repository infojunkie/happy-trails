import assert from 'node:assert/strict';
import test from 'node:test';
import type { DsmPin } from '../../src/server/dsm.js';
import {
  genrePinQuery,
  PinService,
  pinItem,
  resolvePinnedPlaylists,
  type PinSource,
} from '../../src/server/pins.js';
import type { PlaylistSummary } from '../../src/shared/types.js';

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
  // Slashes are not split by the index, so they stay one genre tag.
  assert.equal(genrePinQuery('Chanson/Arabia'), 'genre:"Chanson/Arabia"');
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

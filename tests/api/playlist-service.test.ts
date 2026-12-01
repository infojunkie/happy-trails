import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DsmError,
  type DsmPlaylist,
  type DsmPlaylistTracks,
} from '../../src/server/dsm.js';
import {
  PlaylistService,
  type PlaylistSource,
} from '../../src/server/playlists.js';

const visible: DsmPlaylist = {
  id: 'playlist_shared_normal/visible',
  name: 'Visible playlist',
  library: 'shared',
  type: 'normal',
};

const internal: DsmPlaylist = {
  id: 'playlist_shared_normal/syno-shared',
  name: '__SYNO_AUDIO_SHARED_SONGS__',
  library: 'shared',
  type: 'normal',
};

const source: PlaylistSource = {
  async listPlaylists() {
    return [internal, visible];
  },
  async getPlaylist(id): Promise<DsmPlaylistTracks> {
    const playlist = id === internal.id ? internal : visible;
    return { playlist, songs: [], total: 0 };
  },
};

test('the AudioStation shared-songs playlist is never listed', async () => {
  const service = new PlaylistService();
  const result = await service.list(source, 'unit-test-list', true);
  assert.deepEqual(
    result.shared.map((playlist) => playlist.name),
    ['Visible playlist'],
  );
  assert.deepEqual(result.personal, []);
});

test('the AudioStation shared-songs playlist cannot be opened directly', async () => {
  const service = new PlaylistService();
  await assert.rejects(
    service.tracks(source, 'unit-test-tracks', internal.id, 0, 48),
    (error: unknown) =>
      error instanceof DsmError && error.code === 412,
  );
});

test('refresh bypasses the playlist list and page caches', async () => {
  let listCalls = 0;
  let pageCalls = 0;
  const countingSource: PlaylistSource = {
    async listPlaylists() {
      listCalls += 1;
      return [visible];
    },
    async getPlaylist(_id): Promise<DsmPlaylistTracks> {
      pageCalls += 1;
      return { playlist: visible, songs: [], total: 0 };
    },
  };
  const service = new PlaylistService();

  await service.list(countingSource, 'refresh-list', true);
  await service.list(countingSource, 'refresh-list', true);
  assert.equal(listCalls, 1);
  await service.list(countingSource, 'refresh-list', true, true);
  assert.equal(listCalls, 2);

  await service.tracks(countingSource, 'refresh-page', visible.id, 0, 48);
  await service.tracks(countingSource, 'refresh-page', visible.id, 0, 48);
  assert.equal(pageCalls, 1);
  await service.tracks(
    countingSource,
    'refresh-page',
    visible.id,
    0,
    48,
    true,
  );
  assert.equal(pageCalls, 2);
});

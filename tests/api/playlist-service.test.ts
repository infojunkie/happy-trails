import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

test('reads shared and personal smart definitions from separate roots', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ht-smart-'));
  try {
    const sharedFile = path.join(folder, 'mt-daapd.playlist');
    fs.writeFileSync(
      sharedFile,
      '"Shared Smart" { composer includes "Bob Dylan" }',
    );
    const usersRoot = path.join(folder, 'AudioStation');
    const userFolder = path.join(usersRoot, '1026', 'playlists');
    fs.mkdirSync(userFolder, { recursive: true });
    fs.writeFileSync(
      path.join(userFolder, 'smart.playlist'),
      '"Personal Smart" { genre includes "Brazil" }',
    );

    const personal: DsmPlaylist = {
      id: 'playlist_personal_smart/Personal Smart',
      name: 'Personal Smart',
      library: 'personal',
      type: 'smart',
    };
    const shared: DsmPlaylist = {
      id: 'playlist_shared_smart/Shared Smart',
      name: 'Shared Smart',
      library: 'shared',
      type: 'smart',
    };
    const smartSource: PlaylistSource = {
      async listPlaylists() {
        return [personal, shared];
      },
      async getPlaylist(id): Promise<DsmPlaylistTracks> {
        return {
          playlist: id === personal.id ? personal : shared,
          songs: [],
          total: 0,
        };
      },
    };

    const service = new PlaylistService(sharedFile, usersRoot);
    const list = await service.list(smartSource, 'smart-folder', true);
    assert.equal(list.personal[0]?.query, 'region:"Brazil"');
    assert.equal(
      list.shared[0]?.query,
      'composer:"Bob Dylan"',
    );

    const page = await service.tracks(
      smartSource,
      'smart-folder-tracks',
      personal.id,
      0,
      48,
    );
    assert.equal(page.playlist.query, 'region:"Brazil"');
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('personal smart playlists are fetched from the shared AudioStation library', async () => {
  const requested: Array<{ id: string; library: string }> = [];
  const smart: DsmPlaylist = {
    id: 'playlist_personal_smart/smart',
    name: 'Smart',
    library: 'personal',
    type: 'smart',
  };
  const normal: DsmPlaylist = {
    id: 'playlist_personal_normal/normal',
    name: 'Normal',
    library: 'personal',
    type: 'normal',
  };
  const source: PlaylistSource = {
    async listPlaylists() {
      return [smart, normal];
    },
    async getPlaylist(id, library): Promise<DsmPlaylistTracks> {
      requested.push({ id, library });
      return {
        playlist: id === smart.id ? smart : normal,
        songs: [],
        total: 0,
      };
    },
  };
  const service = new PlaylistService(
    '/nonexistent-smart-file',
    '/nonexistent-user-folder',
  );

  await service.tracks(source, 'smart-library', smart.id, 0, 48);
  await service.tracks(source, 'normal-library', normal.id, 0, 48);

  assert.deepEqual(requested, [
    { id: smart.id, library: 'shared' },
    { id: normal.id, library: 'personal' },
  ]);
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

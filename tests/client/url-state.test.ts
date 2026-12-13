import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodePlaylistKey,
  encodePlaylistKey,
  isPlaylistId,
  MAX_PLAYLIST_KEY_LENGTH,
} from '../../src/shared/urlKeys.js';
import {
  albumPath,
  isAlbumPath,
  isPlaylistPath,
  parseAppPath,
  playlistPath,
} from '../../src/client/urlState.js';

test('playlist keys round-trip arbitrary ids', () => {
  const ids = [
    'playlist_shared_normal/boogie',
    'playlist_personal_normal/FIXME CHARACTERS',
    'playlist_shared_smart/bob',
    'playlist_personal_smart/Ünïcode ✨/mix',
  ];
  for (const id of ids) {
    const key = encodePlaylistKey(id);
    assert.match(key, /^[A-Za-z0-9_-]+$/);
    assert.equal(decodePlaylistKey(key), id);
  }
});

test('playlist keys reject malformed values', () => {
  assert.equal(decodePlaylistKey(''), null);
  assert.equal(decodePlaylistKey('not a key'), null);
  assert.equal(decodePlaylistKey('!!!!'), null);
  assert.equal(decodePlaylistKey('a'.repeat(MAX_PLAYLIST_KEY_LENGTH + 1)), null);

  // Valid base64url that decodes to something that is not a playlist id.
  assert.equal(decodePlaylistKey(encodePlaylistKey('something else')), null);
  assert.equal(
    decodePlaylistKey(encodePlaylistKey('playlist_other_normal/x')),
    null,
  );
});

test('isPlaylistId matches only supported playlist prefixes', () => {
  assert.equal(isPlaylistId('playlist_personal_normal/x'), true);
  assert.equal(isPlaylistId('playlist_shared_smart/x'), true);
  assert.equal(isPlaylistId('playlist_shared_normal/'), false);
  assert.equal(isPlaylistId('playlist_other_normal/x'), false);
  assert.equal(isPlaylistId(''), false);
});

test('entity paths are built and parsed', () => {
  assert.equal(albumPath('abc_-123'), '/album/abc_-123');

  const id = 'playlist_shared_normal/boogie';
  const path = playlistPath(id);
  assert.deepEqual(parseAppPath(path), { kind: 'playlist', id });
  assert.deepEqual(parseAppPath(`${path}/`), { kind: 'playlist', id });
  assert.deepEqual(parseAppPath('/album/abc_-123'), {
    kind: 'album',
    key: 'abc_-123',
  });
  assert.deepEqual(parseAppPath('/album/abc_-123/'), {
    kind: 'album',
    key: 'abc_-123',
  });
});

test('unrecognized paths fall back to the app', () => {
  assert.deepEqual(parseAppPath('/'), { kind: 'app' });
  assert.deepEqual(parseAppPath('/album'), { kind: 'app' });
  assert.deepEqual(parseAppPath('/album/a/b'), { kind: 'app' });
  assert.deepEqual(parseAppPath('/playlist'), { kind: 'app' });
  assert.deepEqual(parseAppPath('/playlist/not-a-key'), { kind: 'app' });
  assert.deepEqual(parseAppPath('/playlist/abc/def'), { kind: 'app' });
});

test('path predicates include malformed entity routes', () => {
  assert.equal(isAlbumPath('/album/abc'), true);
  assert.equal(isAlbumPath('/album'), true);
  assert.equal(isAlbumPath('/albums/abc'), false);
  assert.equal(isPlaylistPath('/playlist/abc'), true);
  assert.equal(isPlaylistPath('/playlist'), true);
  assert.equal(isPlaylistPath('/playlists'), false);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  commonParentFolder,
  parentFolderPath,
} from '../../src/server/search.js';

test('parentFolderPath preserves absolute and relative path styles', () => {
  assert.equal(parentFolderPath('/volume1/music/Artist/Album/01.flac'), '/volume1/music/Artist/Album');
  assert.equal(parentFolderPath('/music/Album/01.flac'), '/music/Album');
  assert.equal(parentFolderPath('covers/abbey.jpg'), 'covers');
  assert.equal(parentFolderPath('/music'), null);
  assert.equal(parentFolderPath(''), null);
});

test('commonParentFolder finds the shared album folder across disc subfolders', () => {
  assert.equal(
    commonParentFolder([
      '/volume1/music/Radio Nova 25 Ans/CD1/01.flac',
      '/volume1/music/Radio Nova 25 Ans/CD2/01.flac',
    ]),
    '/volume1/music/Radio Nova 25 Ans',
  );
  assert.equal(
    commonParentFolder([
      '/volume1/music/Album/Disc 1/01.flac',
      '/volume1/music/Album/Disc 2/01.flac',
    ]),
    '/volume1/music/Album',
  );
  assert.equal(
    commonParentFolder(['/music/Artist/Album/Disc 1/01.flac']),
    '/music/Artist/Album/Disc 1',
  );
});

test('commonParentFolder rejects share roots and unrelated folders', () => {
  assert.equal(
    commonParentFolder([
      '/volume1/music/Artist One/Album/01.flac',
      '/volume1/music/Artist Two/Album/01.flac',
    ]),
    null,
  );
  assert.equal(
    commonParentFolder(['/music/Artist/Album/01.flac']),
    '/music/Artist/Album',
  );
  assert.equal(commonParentFolder(['/music/01.flac']), null);
  assert.equal(commonParentFolder(['covers/abbey.jpg']), null);
  assert.equal(commonParentFolder([]), null);
});

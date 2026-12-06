import assert from 'node:assert/strict';
import test from 'node:test';

// Set before importing the module: config snapshots env at import time.
process.env.ARTIST_SEPARATOR_WORDS = 'y,y su,y sus';
const { parseArtists } = await import('../../src/server/artists.js');

test('artist separator words match the longest configured word first', () => {
  assert.deepEqual(parseArtists('A y sus B'), ['A', 'B']);
  assert.deepEqual(parseArtists('A y su B'), ['A', 'B']);
  assert.deepEqual(parseArtists('A y B'), ['A', 'B']);
});

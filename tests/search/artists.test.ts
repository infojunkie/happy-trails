import assert from 'node:assert/strict';
import test from 'node:test';

// Set before importing the module: config snapshots env at import time.
process.env.ARTIST_SEPARATOR_WORDS = 'y,y su,y sus';
const { parseArtists, reloadArtistAllowlist } = await import(
  '../../src/server/artists.js'
);
const { setArtistAllowlist } = await import(
  '../../src/server/allowlistState.js'
);

test('artist separator words match the longest configured word first', () => {
  assert.deepEqual(parseArtists('A y sus B'), ['A', 'B']);
  assert.deepEqual(parseArtists('A y su B'), ['A', 'B']);
  assert.deepEqual(parseArtists('A y B'), ['A', 'B']);
});

test('reloading the artist allowlist updates masking', () => {
  try {
    setArtistAllowlist(['Simon & Garfunkel']);
    reloadArtistAllowlist();
    assert.deepEqual(parseArtists('Simon & Garfunkel'), [
      'Simon & Garfunkel',
    ]);
  } finally {
    setArtistAllowlist([]);
    reloadArtistAllowlist();
  }
  assert.deepEqual(parseArtists('Simon & Garfunkel'), [
    'Simon',
    'Garfunkel',
  ]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { albumSourceLabel } from '../../src/server/search.js';

test('albumSourceLabel extracts the trimmed suffix after a spaced //', () => {
  assert.equal(
    albumSourceLabel('Radio Nova 25 Ans // CD02 1982', 'Radio Nova 25 Ans'),
    'CD02 1982',
  );
  assert.equal(
    albumSourceLabel('Abbey Road // Bonus Tracks', 'Abbey Road'),
    'Bonus Tracks',
  );
  assert.equal(albumSourceLabel('Album\t//\tDeluxe', 'Album'), 'Deluxe');
  assert.equal(
    albumSourceLabel('Album // Disc 1 // Disc 2', 'Album'),
    'Disc 1 // Disc 2',
  );
});

test('albumSourceLabel rejects titles without a matching trailing label', () => {
  assert.equal(albumSourceLabel(null, 'Album'), null);
  assert.equal(albumSourceLabel('Album', 'Album'), null);
  assert.equal(albumSourceLabel('Album //', 'Album'), null);
  assert.equal(albumSourceLabel('Album //   ', 'Album'), null);
  assert.equal(albumSourceLabel('Other // Bonus Tracks', 'Album'), null);
  assert.equal(
    albumSourceLabel('jazz//techno//triphop', 'jazz//techno//triphop'),
    null,
  );
  assert.equal(albumSourceLabel(' // Bonus', ' // Bonus'), null);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendUniqueAlbums,
  uniqueAlbums,
} from '../../src/client/albumPages.js';
import type { AlbumSummary } from '../../src/shared/types.js';

function album(key: string): AlbumSummary {
  return {
    key,
    album: key,
    artist: 'Artist',
    artists: ['Artist'],
    year: 2000,
    trackCount: 1,
    duration: 180,
    latest: '2026-01-01T00:00:00',
    genres: [],
    regions: [],
    series: [],
    comments: [],
  };
}

test('appendUniqueAlbums keeps the first occurrence across overlapping pages', () => {
  const existing = [album('a'), album('b')];
  const merged = appendUniqueAlbums(existing, [
    album('b'),
    album('c'),
    album('b'),
    album('d'),
  ]);

  assert.deepEqual(
    merged.map((entry) => entry.key),
    ['a', 'b', 'c', 'd'],
  );
  assert.equal(merged[1], existing[1]);
});

test('uniqueAlbums removes duplicates within a page', () => {
  const sanitized = uniqueAlbums([album('a'), album('a'), album('b')]);
  assert.deepEqual(
    sanitized.map((entry) => entry.key),
    ['a', 'b'],
  );
});

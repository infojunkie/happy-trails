import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createTrackMatcher,
  splitTrackTags,
} from '../../src/server/trackSearch.js';
import { fixtureTracks } from '../fixtures/library.js';

const tracks =
  fixtureTracks.get('Abbey Road\u0000The Beatles') ?? [];

function matches(query: string): string[] {
  const matcher = createTrackMatcher('Abbey Road', query);
  return tracks.filter((track) => matcher(track)).map((track) => track.title);
}

test('an empty query matches every track', () => {
  assert.deepEqual(matches(''), tracks.map((track) => track.title));
  assert.deepEqual(matches('   '), tracks.map((track) => track.title));
});

test('composer terms narrow the track list', () => {
  assert.deepEqual(matches('composer:"George Harrison"'), [
    'Something',
    'While My Guitar Gently Weeps',
  ]);
  assert.deepEqual(matches('composer:lennon'), [
    'Come Together',
    'Come Together (Take 1)',
  ]);
  assert.deepEqual(matches('composer:"Lennon, Paul"'), [
    'Come Together',
    'Come Together (Take 1)',
  ]);
});

test('track title, artist, album, and bare terms use per-track fields', () => {
  assert.deepEqual(matches('track:"guitar"'), ['While My Guitar Gently Weeps']);
  assert.deepEqual(matches('artist:clapton'), [
    'While My Guitar Gently Weeps',
  ]);
  assert.deepEqual(matches('album:"bonus tracks"'), [
    'Come Together (Take 1)',
  ]);
  assert.deepEqual(matches('album:"abbey road"'), tracks.map((track) => track.title));
  assert.deepEqual(matches('artist:beatles'), tracks.map((track) => track.title));
  assert.deepEqual(matches('george'), [
    'Something',
    'While My Guitar Gently Weeps',
  ]);
});

test('equals operator matches whole words in album dialog filtering', () => {
  assert.deepEqual(matches('track:=guitar'), [
    'While My Guitar Gently Weeps',
  ]);
  assert.deepEqual(matches('track:=guita'), []);
  assert.deepEqual(matches('composer:=harrison'), [
    'Something',
    'While My Guitar Gently Weeps',
  ]);
  assert.deepEqual(matches('composer:=harr'), []);
  assert.deepEqual(matches('album:="abbey road"'), tracks.map((t) => t.title));
  assert.deepEqual(matches('album:="abbey roa"'), []);
  assert.deepEqual(matches('artist:=beatles NOT(composer:=harrison)'), [
    'Come Together',
    "Maxwell's Silver Hammer",
    'Come Together (Take 1)',
  ]);
});

test('albumartist is an artist-like substring field; == matches parsed identities', () => {
  const all = tracks.map((track) => track.title);
  assert.deepEqual(matches('albumartist:"The Beatles"'), all);
  assert.deepEqual(matches('albumartist:"the beatles"'), all);
  assert.deepEqual(matches('albumartist:beatles'), all);
  assert.deepEqual(matches('albumartist:=beatles'), all);
  // Substring, but guest credits still do not match.
  assert.deepEqual(matches('albumartist:"Eric Clapton"'), []);

  assert.deepEqual(matches('albumartist:=="The Beatles"'), all);
  assert.deepEqual(matches('albumartist:=="Beatles"'), []);
  assert.deepEqual(matches('albumartist:=="Eric Clapton"'), []);
  assert.deepEqual(
    matches('albumartist:=="The Beatles" artist:clapton'),
    ['While My Guitar Gently Weeps'],
  );
});

test('whole-field == uses parsed containment on one credit line', () => {
  const all = tracks.map((track) => track.title);
  assert.deepEqual(matches('artist:=="The Beatles feat. Eric Clapton"'), [
    'While My Guitar Gently Weeps',
  ]);
  assert.deepEqual(matches('artist:=="The Beatles"'), all);
  assert.deepEqual(matches('artist:=="Eric Clapton"'), [
    'While My Guitar Gently Weeps',
  ]);
  assert.deepEqual(matches('artist:=="Clapton"'), []);

  assert.deepEqual(matches('composer:=="John Lennon"'), [
    'Come Together',
    'Come Together (Take 1)',
  ]);
  assert.deepEqual(matches('composer:=="John Lennon, Paul McCartney"'), [
    'Come Together',
    'Come Together (Take 1)',
  ]);
  assert.deepEqual(matches('composer:=="Lennon"'), []);

  assert.deepEqual(matches('album:=="Abbey Road"'), all);
  assert.deepEqual(matches('album:=="Abbey Road // Bonus Tracks"'), []);
  assert.deepEqual(matches('track:=="Come Together"'), ['Come Together']);
  assert.deepEqual(matches('track:=="Come Together (Take 1)"'), [
    'Come Together (Take 1)',
  ]);
  assert.deepEqual(matches('track:=="Come"'), []);

  assert.deepEqual(matches('=="Abbey Road"'), all);
  assert.deepEqual(matches('=="The Beatles feat. Eric Clapton"'), [
    'While My Guitar Gently Weeps',
  ]);
  assert.deepEqual(matches('=="John Lennon"'), [
    'Come Together',
    'Come Together (Take 1)',
  ]);
});

test('artist:== falls back to album artist only when the track artist is empty', () => {
  const first = tracks[0];
  assert.ok(first);
  const beatles = createTrackMatcher('Abbey Road', 'artist:=="The Beatles"');
  const clapton = createTrackMatcher('Abbey Road', 'artist:=="Eric Clapton"');

  assert.equal(
    beatles({ ...first, artist: 'The Beatles', album_artist: 'The Beatles' }),
    true,
  );
  const guestOnly = {
    ...first,
    artist: 'Eric Clapton',
    album_artist: 'The Beatles',
  };
  assert.equal(beatles(guestOnly), false);
  assert.equal(clapton(guestOnly), true);
  const missingArtist = {
    ...first,
    artist: null,
    album_artist: 'The Beatles',
  };
  assert.equal(beatles(missingArtist), true);
  assert.equal(clapton(missingArtist), false);
});

test('whole-field == matches multi-entity album artists on Songhai', () => {
  const songhai =
    fixtureTracks.get(
      'Songhai\u0000Ketama, Toumani Diabaté, Danny Thompson',
    ) ?? [];
  const matcher = (query: string) =>
    songhai
      .filter(createTrackMatcher('Songhai', query))
      .map((track) => track.title);
  const all = songhai.map((track) => track.title);

  assert.deepEqual(
    matcher('artist:=="Ketama, Toumani Diabaté, Danny Thompson"'),
    all,
  );
  assert.deepEqual(matcher('artist:=="Ketama"'), all);
  assert.deepEqual(
    matcher('albumartist:=="Ketama, Toumani Diabaté, Danny Thompson"'),
    all,
  );
  assert.deepEqual(matcher('albumartist:=="Ketama"'), all);
  assert.deepEqual(
    matcher('albumartist:=="Eric Clapton"'),
    [],
  );
});

test('raw genre tags split on commas, slashes, and plus signs', () => {
  assert.deepEqual(
    splitTrackTags('Rock/Pop, Jazz+Blues, Brazil/Spain, Bossa Nova. Jazz'),
    {
      genres: ['Rock', 'Pop', 'Jazz', 'Blues', 'Bossa Nova. Jazz'],
      regions: ['Brazil', 'Spain'],
    },
  );
});

test('genre and region terms use the track genre tags', () => {
  assert.deepEqual(matches('genre:rock'), tracks.map((track) => track.title));
  assert.deepEqual(matches('genre:jazz'), []);

  const first = tracks[0];
  assert.ok(first);
  const brazilTrack = { ...first, genre: 'Jazz,Brazil' };
  const matcher = createTrackMatcher('Anything', 'region:brazil');
  assert.equal(matcher(brazilTrack), true);
  const noRegion = createTrackMatcher('Anything', 'region:brazil');
  assert.equal(noRegion({ ...first, genre: 'Jazz' }), false);
});

test('boolean expressions are evaluated per track', () => {
  assert.deepEqual(matches('composer:harrison OR artist:clapton'), [
    'Something',
    'While My Guitar Gently Weeps',
  ]);
  assert.deepEqual(matches('composer:harrison artist:clapton'), [
    'While My Guitar Gently Weeps',
  ]);
  assert.deepEqual(
    matches('(composer:lennon OR composer:harrison) album:abbey'),
    [
      'Come Together',
      'Something',
      'While My Guitar Gently Weeps',
      'Come Together (Take 1)',
    ],
  );
});

test('NOT negates a parenthesized expression per track', () => {
  const all = tracks.map((track) => track.title);
  const harrison = matches('composer:harrison');
  const either = matches('composer:harrison OR artist:clapton');

  assert.deepEqual(
    matches('NOT(composer:harrison)'),
    all.filter((title) => !harrison.includes(title)),
  );
  assert.deepEqual(matches('NOT(NOT(composer:harrison))'), harrison);
  assert.deepEqual(
    matches('NOT(composer:harrison OR artist:clapton)'),
    all.filter((title) => !either.includes(title)),
  );
  assert.deepEqual(
    matches('artist:beatles NOT(composer:harrison)'),
    all.filter((title) => !harrison.includes(title)),
  );
  // A bare NOT stays a searchable word.
  assert.deepEqual(matches('NOT'), []);
});

test('serie and label match the album series exactly', () => {
  const track = tracks[0];
  assert.ok(track);

  const blueNote = createTrackMatcher(
    'Blue Train {Blue Note}',
    'serie:"blue note"',
    '\u0000blue note\u0000',
  );
  assert.equal(blueNote(track), true);

  const rockCandy = createTrackMatcher(
    'A Love Supreme {Rock Candy}',
    'label:"rock candy"',
    '\u0000rock candy\u0000',
  );
  assert.equal(rockCandy(track), true);

  const semLimite = createTrackMatcher(
    'Sem Limite [2008 Edition]',
    'serie:"sem limite"',
    '\u0000sem limite\u0000',
  );
  assert.equal(semLimite(track), true);

  // Only the exact series value matches.
  const partial = createTrackMatcher(
    'Blue Train {Blue Note}',
    'serie:blue',
    '\u0000blue note\u0000',
  );
  assert.equal(partial(track), false);

  // Variable artist text is not part of the detected series value.
  const arte = createTrackMatcher(
    'A Arte de Caetano Veloso',
    'label:"a arte de"',
    '\u0000a arte de\u0000',
  );
  assert.equal(arte(track), true);
  const artistName = createTrackMatcher(
    'A Arte de Caetano Veloso',
    'serie:"caetano"',
    '\u0000a arte de\u0000',
  );
  assert.equal(artistName(track), false);

  const unrelated = createTrackMatcher('Abbey Road', 'serie:"blue note"');
  assert.equal(unrelated(track), false);
});

test('no-match and malformed queries return no tracks', () => {
  assert.deepEqual(matches('foo:bar'), []);
  assert.deepEqual(matches('album:"abbey tracks"'), []);
  assert.deepEqual(matches('composer:does-not-exist'), []);
});

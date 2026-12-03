import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseSmartPlaylistFile,
  translateDaapExpression,
} from '../../src/server/playlists.js';

test('translates mt-daapd includes expressions into search syntax', () => {
  assert.equal(
    translateDaapExpression(
      'composer includes "Bob Dylan" && artist not includes "Bob Dylan"',
    ),
    'composer:"Bob Dylan" AND NOT(artist:"Bob Dylan")',
  );
  assert.equal(
    translateDaapExpression('title includes "Blue" || name includes "Kind"'),
    'track:"Blue" OR track:"Kind"',
  );
});

test('translates genre tags that the index classifies as regions', () => {
  assert.equal(
    translateDaapExpression('genre includes "Jazz"'),
    'genre:"Jazz"',
  );
  assert.equal(
    translateDaapExpression('genre includes "Brazil"'),
    'region:"Brazil"',
  );
  assert.equal(
    translateDaapExpression('genre includes "Middle East"'),
    'region:"Middle East"',
  );
  assert.equal(
    translateDaapExpression('genre not includes "France"'),
    'NOT(region:"France")',
  );
  assert.equal(
    translateDaapExpression(
      'genre includes "Samba" || genre includes "Brazil"',
    ),
    'genre:"Samba" OR region:"Brazil"',
  );
});

test('translates path terms to track-or-album searches', () => {
  assert.equal(
    translateDaapExpression('path includes "’"'),
    '(track:"’" OR album:"’")',
  );
  assert.equal(
    translateDaapExpression('path not includes "backup"'),
    'NOT((track:"backup" OR album:"backup"))',
  );
  assert.equal(
    translateDaapExpression('path includes "\\"'),
    '(track:"\\\\" OR album:"\\\\")',
  );
  assert.equal(
    translateDaapExpression(
      'path includes "a" || path includes "b"',
    ),
    '(track:"a" OR album:"a") OR (track:"b" OR album:"b")',
  );
});

test('preserves parentheses and escapes query values', () => {
  assert.equal(
    translateDaapExpression(
      'genre includes "Rock" && (album includes "Live" || artist includes "AC/DC")',
    ),
    'genre:"Rock" AND (album:"Live" OR artist:"AC/DC")',
  );
  assert.equal(
    translateDaapExpression('title includes "Say \\"Hello\\""'),
    'track:"Say \\"Hello\\""',
  );
  assert.equal(
    translateDaapExpression('album includes "Back\\\\Slash"'),
    'album:"Back\\\\Slash"',
  );
});

test('leaves unsupported fields untouched and skips empty expressions', () => {
  assert.equal(
    translateDaapExpression('year includes "1969"'),
    'year:"1969"',
  );
  assert.equal(translateDaapExpression('   '), '');
  assert.equal(translateDaapExpression('year > 1969'), 'year > 1969');
});

test('parses named smart playlist definitions from the mt-daapd file', () => {
  const queries = parseSmartPlaylistFile(`
    "Versions - Bob Dylan" {
        composer includes "Bob Dylan"  &&
        artist not includes "Bob Dylan"
    }

    "Versions - Beatles" {
        composer includes "Beatles" ||
        composer includes "Paul McCartney"
    }

    "Empty query" {
        year > 1969
    }

    "Broken" {
    }
  `);

  assert.equal(
    queries.get('Versions - Bob Dylan'),
    'composer:"Bob Dylan" AND NOT(artist:"Bob Dylan")',
  );
  assert.equal(
    queries.get('Versions - Beatles'),
    'composer:"Beatles" OR composer:"Paul McCartney"',
  );
  // An expression made only of unsupported comparisons is still valid syntax.
  assert.equal(queries.get('Empty query'), 'year > 1969');
  // Definitions with no terms do not produce a query.
  assert.equal(queries.has('Broken'), false);
});

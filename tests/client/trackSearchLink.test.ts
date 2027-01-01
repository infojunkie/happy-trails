import assert from 'node:assert/strict';
import test from 'node:test';
import {
  trackTitleParts,
  trackTitleQueryFor,
  trackTitleQueryName,
} from '../../src/client/trackSearchLink.js';

test('trackTitleQueryName uses the full title when it has no brackets', () => {
  assert.equal(trackTitleQueryName('Come Together'), 'Come Together');
});

test('trackTitleQueryName drops a complete trailing bracket group', () => {
  assert.equal(
    trackTitleQueryName('Come Together [Remastered 2009]'),
    'Come Together',
  );
  assert.equal(
    trackTitleQueryName('Song [Live] [Deluxe Edition]'),
    'Song',
  );
  assert.equal(trackTitleQueryName('Song [Live] Version'), 'Song');
  assert.equal(trackTitleQueryName('  Song   [Remix]  '), 'Song');
});

test('trackTitleQueryName keeps the full title for unclosed brackets', () => {
  assert.equal(trackTitleQueryName('Song [Live'), 'Song [Live');
});

test('trackTitleQueryName falls back to the full title when no prefix remains', () => {
  assert.equal(trackTitleQueryName('[Intro]'), '[Intro]');
  assert.equal(trackTitleQueryName('[Intro] Song'), '[Intro] Song');
  assert.equal(trackTitleQueryName('   [Interlude]'), '[Interlude]');
});

test('trackTitleQueryFor generates an escaped whole-word track query', () => {
  assert.equal(
    trackTitleQueryFor('Come Together [Remastered 2009]'),
    'track:="Come Together"',
  );
  assert.equal(
    trackTitleQueryFor('Rock "n" Roll \\ [Live]'),
    'track:="Rock \\"n\\" Roll \\\\"',
  );
  assert.equal(trackTitleQueryFor('[Intro]'), 'track:="[Intro]"');
});

test('trackTitleParts splits around exact separators', () => {
  assert.deepEqual(trackTitleParts('A: B / C = D'), [
    { kind: 'link', text: 'A', name: 'A', query: 'track:="A"' },
    { kind: 'text', text: ': ' },
    { kind: 'link', text: 'B', name: 'B', query: 'track:="B"' },
    { kind: 'text', text: ' / ' },
    { kind: 'link', text: 'C', name: 'C', query: 'track:="C"' },
    { kind: 'text', text: ' = ' },
    { kind: 'link', text: 'D', name: 'D', query: 'track:="D"' },
  ]);
});

test('trackTitleParts requires the separator spaces', () => {
  for (const title of ['AC/DC', 'Song:Part', 'A=B', 'A /B', 'A/ B']) {
    assert.deepEqual(trackTitleParts(title), [
      {
        kind: 'link',
        text: title,
        name: title,
        query: `track:="${title}"`,
      },
    ]);
  }
});

test('trackTitleParts keeps separators inside brackets intact', () => {
  assert.deepEqual(trackTitleParts('Song [Live: Remix]'), [
    {
      kind: 'link',
      text: 'Song [Live: Remix]',
      name: 'Song',
      query: 'track:="Song"',
    },
  ]);
  assert.deepEqual(trackTitleParts('Song [Live]: Encore'), [
    {
      kind: 'link',
      text: 'Song [Live]',
      name: 'Song',
      query: 'track:="Song"',
    },
    { kind: 'text', text: ': ' },
    {
      kind: 'link',
      text: 'Encore',
      name: 'Encore',
      query: 'track:="Encore"',
    },
  ]);
});

test('trackTitleParts drops empty parts and preserves leading separators', () => {
  assert.deepEqual(trackTitleParts(': Intro'), [
    { kind: 'text', text: ': ' },
    {
      kind: 'link',
      text: 'Intro',
      name: 'Intro',
      query: 'track:="Intro"',
    },
  ]);
  assert.deepEqual(trackTitleParts('A:  B'), [
    { kind: 'link', text: 'A', name: 'A', query: 'track:="A"' },
    { kind: 'text', text: ':  ' },
    {
      kind: 'link',
      text: 'B',
      name: 'B',
      query: 'track:="B"',
    },
  ]);
});

test('trackTitleParts makes parenthesized text a clickable part', () => {
  assert.deepEqual(trackTitleParts('Come Together (Take 1)'), [
    {
      kind: 'link',
      text: 'Come Together',
      name: 'Come Together',
      query: 'track:="Come Together"',
    },
    { kind: 'text', text: ' (' },
    {
      kind: 'link',
      text: 'Take 1',
      name: 'Take 1',
      query: 'track:="Take 1"',
    },
    { kind: 'text', text: ')' },
  ]);
  assert.deepEqual(trackTitleParts('Reinventions (Piano Concerto): III'), [
    {
      kind: 'link',
      text: 'Reinventions',
      name: 'Reinventions',
      query: 'track:="Reinventions"',
    },
    { kind: 'text', text: ' (' },
    {
      kind: 'link',
      text: 'Piano Concerto',
      name: 'Piano Concerto',
      query: 'track:="Piano Concerto"',
    },
    { kind: 'text', text: '): ' },
    {
      kind: 'link',
      text: 'III',
      name: 'III',
      query: 'track:="III"',
    },
  ]);
  assert.deepEqual(trackTitleParts('Song (Live: Version)'), [
    { kind: 'link', text: 'Song', name: 'Song', query: 'track:="Song"' },
    { kind: 'text', text: ' (' },
    { kind: 'link', text: 'Live', name: 'Live', query: 'track:="Live"' },
    { kind: 'text', text: ': ' },
    {
      kind: 'link',
      text: 'Version',
      name: 'Version',
      query: 'track:="Version"',
    },
    { kind: 'text', text: ')' },
  ]);
});

test('trackTitleParts keeps parentheses inside brackets and trailing suffixes intact', () => {
  assert.deepEqual(trackTitleParts('Song [Live (Remastered)]'), [
    {
      kind: 'link',
      text: 'Song [Live (Remastered)]',
      name: 'Song',
      query: 'track:="Song"',
    },
  ]);
  assert.deepEqual(trackTitleParts('Song (Live) [Remastered]'), [
    { kind: 'link', text: 'Song', name: 'Song', query: 'track:="Song"' },
    { kind: 'text', text: ' (' },
    { kind: 'link', text: 'Live', name: 'Live', query: 'track:="Live"' },
    { kind: 'text', text: ') [Remastered]' },
  ]);
});

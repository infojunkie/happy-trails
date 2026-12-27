import assert from 'node:assert/strict';
import test from 'node:test';
import { insertSearchField } from '../../src/client/searchFieldInsert.js';

test('selection: prefixes the selected token in place', () => {
  const result = insertSearchField('beatles abbey', 0, 7, 'album');
  assert.deepEqual(result, {
    value: 'album:beatles abbey',
    selectionStart: 6,
    selectionEnd: 13,
  });
});

test('selection: prefixes the selection itself, not the whole token', () => {
  const result = insertSearchField('beatles abbey', 1, 4, 'album');
  assert.equal(result.value, 'balbum:eatles abbey');
  assert.equal(
    result.value.slice(result.selectionStart, result.selectionEnd),
    'eat',
  );
});

test('selection: wraps a whitespace selection in quotes', () => {
  const result = insertSearchField(
    'beatles abbey stones',
    0,
    13,
    'album',
  );
  assert.deepEqual(result, {
    value: 'album:"beatles abbey" stones',
    selectionStart: 7,
    selectionEnd: 20,
  });
});

test('selection: keeps an already quoted phrase as one token', () => {
  assert.deepEqual(
    insertSearchField('"abbey road"', 0, 12, 'album'),
    {
      value: 'album:"abbey road"',
      selectionStart: 6,
      selectionEnd: 18,
    },
  );
  // Selecting the words inside the quotes fields the whole quoted phrase.
  assert.deepEqual(
    insertSearchField('"abbey road"', 1, 11, 'album'),
    {
      value: 'album:"abbey road"',
      selectionStart: 7,
      selectionEnd: 17,
    },
  );
});

test('selection: escapes quotes when wrapping an unquoted selection', () => {
  const result = insertSearchField(
    'kind "blue" note',
    0,
    16,
    'album',
  );
  assert.equal(result.value, 'album:"kind \\"blue\\" note"');
});

test('caret: prefixes a token when right in front of it', () => {
  const result = insertSearchField('beatles abbey', 0, 0, 'artist');
  assert.deepEqual(result, {
    value: 'artist:beatles abbey',
    selectionStart: 7,
    selectionEnd: 7,
  });
});

test('caret: prefixes the token containing the caret', () => {
  const inside = insertSearchField('beatles abbey', 3, 3, 'artist');
  assert.equal(inside.value, 'artist:beatles abbey');
  assert.equal(inside.selectionStart, 10);

  // A quoted phrase is one token; the caret anywhere inside fields it.
  const quoted = insertSearchField(
    '"abbey road" stones',
    5,
    5,
    'album',
  );
  assert.equal(quoted.value, 'album:"abbey road" stones');
  assert.equal(quoted.selectionStart, 11);

  // At a term's start (right before the next token) also prefixes that token.
  const start = insertSearchField('beatles abbey', 8, 8, 'artist');
  assert.equal(start.value, 'beatles artist:abbey');
  assert.equal(start.selectionStart, 15);

  // Right at a term's last character (caret after it) prefixes that term
  // rather than the next one.
  const lastChar = insertSearchField('beatles abbey', 7, 7, 'artist');
  assert.equal(lastChar.value, 'artist:beatles abbey');
  assert.equal(lastChar.selectionStart, 14);

  // Same for the last token in the draft.
  const lastToken = insertSearchField('beatles abbey', 13, 13, 'artist');
  assert.equal(lastToken.value, 'beatles artist:abbey');
  assert.equal(lastToken.selectionStart, 20);

  // The end of a quoted phrase belongs to the quoted token.
  const quotedEnd = insertSearchField(
    '"abbey road" stones',
    12,
    12,
    'album',
  );
  assert.equal(quotedEnd.value, 'album:"abbey road" stones');
  assert.equal(quotedEnd.selectionStart, 18);

  // The end of an already fielded token replaces its field name.
  assert.equal(
    insertSearchField('album:x artist:y', 16, 16, 'genre').value,
    'album:x genre:y',
  );
});

test('field name: replaces the existing field name at the caret', () => {
  // Within the field name.
  assert.deepEqual(insertSearchField('album:beatles', 2, 2, 'artist'), {
    value: 'artist:beatles',
    selectionStart: 7,
    selectionEnd: 7,
  });

  // Either edge of the field name, and right after the colon.
  for (const caret of [0, 5, 6]) {
    assert.deepEqual(
      insertSearchField('album:beatles', caret, caret, 'artist'),
      { value: 'artist:beatles', selectionStart: 7, selectionEnd: 7 },
    );
  }

  // Inside the value keeps the caret in the same place in the value.
  const inValue = insertSearchField('album:beatles', 9, 9, 'artist');
  assert.equal(inValue.value, 'artist:beatles');
  assert.equal(inValue.selectionStart, 10);

  // Quoted values stay quoted.
  assert.equal(
    insertSearchField('album:"abbey road"', 2, 2, 'artist').value,
    'artist:"abbey road"',
  );

  // Field aliases are replaced with the canonical field name.
  assert.equal(
    insertSearchField('label:blue note', 2, 2, 'serie').value,
    'serie:blue note',
  );

  // A fielded term in the gap after the caret has its field name replaced.
  const gap = insertSearchField('beatles   album:x', 8, 8, 'artist');
  assert.equal(gap.value, 'beatles   artist:x');
  assert.equal(gap.selectionStart, 8);
});

test('field name: replaces the existing field name in a selection', () => {
  // The whole fielded token is selected.
  assert.deepEqual(insertSearchField('album:beatles', 0, 13, 'artist'), {
    value: 'artist:beatles',
    selectionStart: 0,
    selectionEnd: 14,
  });

  // Only the field name is selected.
  assert.deepEqual(insertSearchField('album:beatles', 0, 5, 'artist'), {
    value: 'artist:beatles',
    selectionStart: 0,
    selectionEnd: 6,
  });

  // Only the value is selected; the selection stays on the value.
  assert.deepEqual(insertSearchField('album:beatles', 6, 13, 'artist'), {
    value: 'artist:beatles',
    selectionStart: 7,
    selectionEnd: 14,
  });

  // Selecting words inside a fielded quoted value keeps the quotes intact.
  assert.equal(
    insertSearchField('album:"abbey road"', 7, 17, 'artist').value,
    'artist:"abbey road"',
  );
  assert.deepEqual(insertSearchField('album:"abbey road"', 0, 18, 'artist'), {
    value: 'artist:"abbey road"',
    selectionStart: 0,
    selectionEnd: 19,
  });

  // A selection spanning other text and a fielded token replaces the field
  // name without quoting the selection.
  assert.equal(
    insertSearchField('album:x stones', 6, 14, 'artist').value,
    'artist:x stones',
  );

  // The first field name in a multi-term selection is replaced.
  assert.equal(
    insertSearchField('album:x artist:y', 0, 16, 'genre').value,
    'genre:x artist:y',
  );
});

test('caret: prefixes a later token from a gap before it', () => {
  const inSpaces = insertSearchField(
    'beatles   abbey',
    8,
    8,
    'artist',
  );
  assert.equal(inSpaces.value, 'beatles   artist:abbey');
  assert.equal(inSpaces.selectionStart, 8);

  const afterQuote = insertSearchField(
    '"abbey road"  stones',
    13,
    13,
    'artist',
  );
  assert.equal(afterQuote.value, '"abbey road"  artist:stones');
  assert.equal(afterQuote.selectionStart, 13);

  // Parentheses and operators are skipped; the next real term is prefixed.
  assert.equal(
    insertSearchField('beatles (abbey)', 8, 8, 'artist').value,
    'beatles (artist:abbey)',
  );
  assert.equal(
    insertSearchField('beatles AND abbey', 9, 9, 'artist').value,
    'beatles AND artist:abbey',
  );
  assert.equal(
    insertSearchField('NOT(beatles)', 0, 0, 'artist').value,
    'NOT(artist:beatles)',
  );
});

test('caret: appends the field beyond the last token', () => {
  // Caret after trailing whitespace.
  assert.deepEqual(insertSearchField('beatles ', 8, 8, 'artist'), {
    value: 'beatles artist:',
    selectionStart: 15,
    selectionEnd: 15,
  });

  // Caret beyond trailing whitespace keeps the existing spacing.
  const beyond = insertSearchField('beatles   ', 10, 10, 'artist');
  assert.equal(beyond.value, 'beatles   artist:');
  assert.equal(beyond.selectionStart, 17);

  // Empty draft.
  assert.deepEqual(insertSearchField('', 0, 0, 'album'), {
    value: 'album:',
    selectionStart: 6,
    selectionEnd: 6,
  });

  // Every term already fielded still appends beyond the last token.
  assert.equal(
    insertSearchField('album:x artist:y ', 17, 17, 'genre').value,
    'album:x artist:y genre:',
  );

  // Caret beyond a quoted last token.
  assert.equal(
    insertSearchField('"abbey road" ', 13, 13, 'album').value,
    '"abbey road" album:',
  );

  // Caret beyond the last token in a multi-term query.
  assert.equal(
    insertSearchField('beatles abbey ', 14, 14, 'artist').value,
    'beatles abbey artist:',
  );
});

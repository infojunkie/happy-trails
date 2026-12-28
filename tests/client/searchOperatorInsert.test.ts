import assert from 'node:assert/strict';
import test from 'node:test';
import {
  insertSearchOperator,
  insertWholeWord,
} from '../../src/client/searchFieldInsert.js';

test('=word follows field-style selection handling', () => {
  assert.deepEqual(insertWholeWord('beatles abbey', 0, 7, false), {
    value: '=beatles abbey',
    selectionStart: 1,
    selectionEnd: 8,
  });
  assert.deepEqual(insertWholeWord('beatles abbey', 0, 13, false), {
    value: '="beatles abbey"',
    selectionStart: 2,
    selectionEnd: 15,
  });
  assert.deepEqual(insertWholeWord('"abbey road"', 1, 11, false), {
    value: '="abbey road"',
    selectionStart: 2,
    selectionEnd: 12,
  });
  assert.deepEqual(insertWholeWord('artist:beatles', 0, 14, false), {
    value: 'artist:=beatles',
    selectionStart: 0,
    selectionEnd: 15,
  });
  assert.deepEqual(insertWholeWord('artist:beatles', 7, 14, false), {
    value: 'artist:=beatles',
    selectionStart: 8,
    selectionEnd: 15,
  });
  assert.equal(
    insertWholeWord('artist:"abbey road"', 0, 19, false).value,
    'artist:="abbey road"',
  );
  assert.equal(
    insertWholeWord('kind "blue" note', 0, 16, false).value,
    '="kind \\"blue\\" note"',
  );
});

test('=word targets the term at the caret like field names', () => {
  assert.equal(
    insertWholeWord('beatles abbey', 3, 3, false).value,
    '=beatles abbey',
  );
  assert.equal(
    insertWholeWord('beatles abbey', 7, 7, false).value,
    '=beatles abbey',
  );
  assert.equal(
    insertWholeWord('beatles abbey', 8, 8, false).value,
    'beatles =abbey',
  );
  assert.equal(
    insertWholeWord('artist:beatles', 10, 10, false).value,
    'artist:=beatles',
  );
  assert.equal(
    insertWholeWord('"abbey road"', 5, 5, false).value,
    '="abbey road"',
  );
});

test('=word does not duplicate an existing whole-word prefix', () => {
  assert.equal(insertWholeWord('=beatles', 4, 4, false).value, '=beatles');
  assert.equal(
    insertWholeWord('=beatles', 1, 8, false).value,
    '=beatles',
  );
  assert.equal(
    insertWholeWord('album:=beatles', 10, 10, false).value,
    'album:=beatles',
  );
  assert.equal(
    insertWholeWord('="abbey road"', 5, 5, false).value,
    '="abbey road"',
  );
});

test('="..." quotes even a single keyword selection or term', () => {
  assert.deepEqual(insertWholeWord('beatles abbey', 0, 7, true), {
    value: '="beatles" abbey',
    selectionStart: 2,
    selectionEnd: 9,
  });
  assert.equal(
    insertWholeWord('beatles abbey', 0, 13, true).value,
    '="beatles abbey"',
  );
  assert.equal(
    insertWholeWord('artist:beatles', 0, 14, true).value,
    'artist:="beatles"',
  );
  assert.equal(
    insertWholeWord('beatles abbey', 3, 3, true).value,
    '="beatles" abbey',
  );
  assert.equal(
    insertWholeWord('artist:beatles', 10, 10, true).value,
    'artist:="beatles"',
  );
  assert.equal(
    insertWholeWord('=beatles', 4, 4, true).value,
    '="beatles"',
  );
  assert.equal(
    insertWholeWord('="abbey road"', 5, 5, true).value,
    '="abbey road"',
  );
  assert.deepEqual(insertWholeWord('', 0, 0, true), {
    value: '=""',
    selectionStart: 2,
    selectionEnd: 2,
  });
});

test('whole-word insertion appends when there is no target term', () => {
  assert.equal(
    insertWholeWord('beatles abbey ', 14, 14, false).value,
    'beatles abbey =',
  );
  assert.equal(insertWholeWord('', 0, 0, false).value, '=');
});

test('==word follows field-style selection handling', () => {
  assert.deepEqual(insertWholeWord('beatles abbey', 0, 7, false, '=='), {
    value: '==beatles abbey',
    selectionStart: 2,
    selectionEnd: 9,
  });
  assert.deepEqual(insertWholeWord('beatles abbey', 0, 13, false, '=='), {
    value: '=="beatles abbey"',
    selectionStart: 3,
    selectionEnd: 16,
  });
  assert.deepEqual(insertWholeWord('"abbey road"', 1, 11, false, '=='), {
    value: '=="abbey road"',
    selectionStart: 3,
    selectionEnd: 13,
  });
  assert.deepEqual(insertWholeWord('artist:beatles', 0, 14, false, '=='), {
    value: 'artist:==beatles',
    selectionStart: 0,
    selectionEnd: 16,
  });
  assert.deepEqual(insertWholeWord('artist:beatles', 7, 14, false, '=='), {
    value: 'artist:==beatles',
    selectionStart: 9,
    selectionEnd: 16,
  });
  assert.equal(
    insertWholeWord('artist:"abbey road"', 0, 19, false, '==').value,
    'artist:=="abbey road"',
  );
});

test('==word targets the term at the caret like field names', () => {
  assert.equal(
    insertWholeWord('beatles abbey', 3, 3, false, '==').value,
    '==beatles abbey',
  );
  assert.equal(
    insertWholeWord('beatles abbey', 7, 7, false, '==').value,
    '==beatles abbey',
  );
  assert.equal(
    insertWholeWord('beatles abbey', 8, 8, false, '==').value,
    'beatles ==abbey',
  );
  assert.equal(
    insertWholeWord('artist:beatles', 10, 10, false, '==').value,
    'artist:==beatles',
  );
  assert.equal(
    insertWholeWord('"abbey road"', 5, 5, false, '==').value,
    '=="abbey road"',
  );
});

test('==word replaces or keeps an existing = / == prefix', () => {
  assert.equal(insertWholeWord('==beatles', 4, 4, false, '==').value, '==beatles');
  assert.equal(insertWholeWord('==beatles', 4, 4, false, '=').value, '=beatles');
  assert.equal(insertWholeWord('=beatles', 4, 4, false, '==').value, '==beatles');
  assert.equal(
    insertWholeWord('album:=beatles', 10, 10, false, '==').value,
    'album:==beatles',
  );
  assert.equal(
    insertWholeWord('=="abbey road"', 5, 5, false, '==').value,
    '=="abbey road"',
  );
});

test('=="..." quotes even a single keyword selection or term', () => {
  assert.deepEqual(insertWholeWord('beatles abbey', 0, 7, true, '=='), {
    value: '=="beatles" abbey',
    selectionStart: 3,
    selectionEnd: 10,
  });
  assert.equal(
    insertWholeWord('beatles abbey', 0, 13, true, '==').value,
    '=="beatles abbey"',
  );
  assert.equal(
    insertWholeWord('artist:beatles', 0, 14, true, '==').value,
    'artist:=="beatles"',
  );
  assert.equal(
    insertWholeWord('beatles abbey', 3, 3, true, '==').value,
    '=="beatles" abbey',
  );
  assert.equal(
    insertWholeWord('artist:beatles', 10, 10, true, '==').value,
    'artist:=="beatles"',
  );
  assert.equal(
    insertWholeWord('=beatles', 4, 4, true, '==').value,
    '=="beatles"',
  );
  assert.equal(
    insertWholeWord('=="abbey road"', 5, 5, true, '==').value,
    '=="abbey road"',
  );
  assert.deepEqual(insertWholeWord('', 0, 0, true, '=='), {
    value: '==""',
    selectionStart: 3,
    selectionEnd: 3,
  });
});

test('whole-field insertion appends when there is no target term', () => {
  assert.equal(
    insertWholeWord('beatles abbey ', 14, 14, false, '==').value,
    'beatles abbey ==',
  );
  assert.equal(insertWholeWord('', 0, 0, false, '==').value, '==');
});

test('AND/OR insert in front within/in front, behind otherwise', () => {
  assert.equal(
    insertSearchOperator('beatles abbey', 3, 3, 'and').value,
    'AND beatles abbey',
  );
  assert.equal(
    insertSearchOperator('beatles abbey', 7, 7, 'and').value,
    'beatles AND abbey',
  );
  assert.equal(
    insertSearchOperator('beatles abbey', 8, 8, 'and').value,
    'beatles AND abbey',
  );
  assert.equal(
    insertSearchOperator('beatles abbey', 13, 13, 'and').value,
    'beatles abbey AND ',
  );
  assert.equal(
    insertSearchOperator('beatles abbey', 3, 3, 'or').value,
    'OR beatles abbey',
  );
  assert.equal(
    insertSearchOperator('beatles abbey', 10, 10, 'or').value,
    'beatles OR abbey',
  );
  assert.equal(
    insertSearchOperator('beatles   abbey', 8, 8, 'and').value,
    'beatles   AND abbey',
  );
});

test('AND/OR place the operator before a selection', () => {
  assert.deepEqual(insertSearchOperator('beatles abbey', 8, 13, 'and'), {
    value: 'beatles AND abbey',
    selectionStart: 12,
    selectionEnd: 17,
  });
  assert.equal(
    insertSearchOperator('beatles abbey', 8, 13, 'or').value,
    'beatles OR abbey',
  );
});

test('NOT, quotes, and parentheses wrap the targeted keyword', () => {
  for (const [operator, expected] of [
    ['not', 'NOT(beatles) abbey'],
    ['quote', '"beatles" abbey'],
    ['parens', '(beatles) abbey'],
  ] as const) {
    assert.equal(
      insertSearchOperator('beatles abbey', 3, 3, operator).value,
      expected,
      operator,
    );
    assert.equal(
      insertSearchOperator('beatles abbey', 7, 7, operator).value,
      expected,
      `${operator} at last char`,
    );
  }

  assert.equal(
    insertSearchOperator('beatles abbey', 8, 8, 'not').value,
    'beatles NOT(abbey)',
  );
  assert.equal(
    insertSearchOperator('beatles abbey', 10, 10, 'quote').value,
    'beatles "abbey"',
  );
  assert.equal(
    insertSearchOperator('beatles abbey', 10, 10, 'parens').value,
    'beatles (abbey)',
  );
  assert.equal(
    insertSearchOperator('artist:beatles', 10, 10, 'not').value,
    'NOT(artist:beatles)',
  );
  assert.equal(
    insertSearchOperator('artist:beatles', 10, 10, 'quote').value,
    'artist:"beatles"',
  );
  assert.equal(
    insertSearchOperator('artist:beatles', 10, 10, 'parens').value,
    '(artist:beatles)',
  );
  assert.equal(
    insertSearchOperator('"abbey road"', 5, 5, 'not').value,
    'NOT("abbey road")',
  );
  assert.equal(
    insertSearchOperator('"abbey road"', 5, 5, 'quote').value,
    '"abbey road"',
  );
  assert.equal(
    insertSearchOperator('"abbey road"', 5, 5, 'parens').value,
    '("abbey road")',
  );
  assert.equal(
    insertSearchOperator('=beatles', 3, 3, 'quote').value,
    '="beatles"',
  );
});

test('wrapping operators wrap selections and skip existing wrappers', () => {
  assert.equal(
    insertSearchOperator('beatles abbey', 8, 13, 'not').value,
    'beatles NOT(abbey)',
  );
  assert.equal(
    insertSearchOperator('beatles abbey', 8, 13, 'quote').value,
    'beatles "abbey"',
  );
  assert.equal(
    insertSearchOperator('beatles abbey', 8, 13, 'parens').value,
    'beatles (abbey)',
  );
  assert.equal(
    insertSearchOperator('beatles abbey', 0, 13, 'not').value,
    'NOT(beatles abbey)',
  );
  assert.equal(
    insertSearchOperator('beatles abbey', 0, 13, 'quote').value,
    '"beatles abbey"',
  );
  assert.equal(
    insertSearchOperator('beatles abbey', 0, 13, 'parens').value,
    '(beatles abbey)',
  );
  assert.equal(
    insertSearchOperator('artist:beatles', 7, 14, 'quote').value,
    'artist:"beatles"',
  );
  assert.equal(
    insertSearchOperator('artist:beatles', 7, 14, 'not').value,
    'NOT(artist:beatles)',
  );
  assert.equal(
    insertSearchOperator('kind "blue" note', 0, 16, 'quote').value,
    '"kind \\"blue\\" note"',
  );
  assert.equal(
    insertSearchOperator('NOT(beatles)', 6, 6, 'not').value,
    'NOT(beatles)',
  );
  assert.equal(
    insertSearchOperator('(beatles)', 4, 4, 'parens').value,
    '(beatles)',
  );
});

test('operator buttons handle an empty draft with an empty wrapper', () => {
  assert.deepEqual(insertSearchOperator('', 0, 0, 'and'), {
    value: 'AND ',
    selectionStart: 4,
    selectionEnd: 4,
  });
  assert.deepEqual(insertSearchOperator('', 0, 0, 'not'), {
    value: 'NOT()',
    selectionStart: 4,
    selectionEnd: 4,
  });
  assert.deepEqual(insertSearchOperator('', 0, 0, 'quote'), {
    value: '""',
    selectionStart: 1,
    selectionEnd: 1,
  });
  assert.deepEqual(insertSearchOperator('', 0, 0, 'parens'), {
    value: '()',
    selectionStart: 1,
    selectionEnd: 1,
  });
});

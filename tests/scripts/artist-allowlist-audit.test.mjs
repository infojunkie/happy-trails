import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { foldSearch } from '../../src/shared/text.ts';
import {
  categorize,
  finalizeCandidates,
  generateCandidates,
  loadDenylist,
  mergeAllowlist,
  scanDiscogs,
  writeAllowlistFile,
} from '../../scripts/lib/artist-allowlist-audit.mjs';

const rows = (entries) => entries.map(([raw, count]) => ({ raw, count }));

const candidate = (candidates, value) => candidates.get(foldSearch(value));

const makeEntry = (overrides = {}) => ({
  value: 'X & Y',
  raws: new Map([['X & Y', 10]]),
  discogs: new Set(['X & Y']),
  members: new Map(),
  parts: new Map([
    ['x', 'X'],
    ['y', 'Y'],
  ]),
  styles: new Set(['collab']),
  independent: new Map(),
  primaryMatch: true,
  variationMatches: new Map(),
  ...overrides,
});

test('candidate generation covers whole names and trailing punctuation', () => {
  const { candidates } = generateCandidates(
    rows([
      ['Earth, Wind & Fire', 10],
      ['Bigre ! & Célia Kameni', 18],
    ]),
  );

  const earth = candidate(candidates, 'Earth, Wind & Fire');
  assert.ok(earth);
  assert.deepEqual([...earth.parts.values()], ['Earth', 'Wind', 'Fire']);

  const bigre = candidate(candidates, 'Bigre !');
  assert.ok(bigre);
  assert.deepEqual([...bigre.parts.values()], ['Bigre']);

  // A single parsed part is not itself a candidate.
  assert.equal(candidate(candidates, 'Earth'), undefined);
});

test('allowlist and rejection entries are excluded case-insensitively', () => {
  const raw = rows([['Earth, Wind & Fire', 10]]);

  assert.equal(
    candidate(
      generateCandidates(raw, { allowlist: ['earth, wind & fire'] })
        .candidates,
      'Earth, Wind & Fire',
    ),
    undefined,
  );
  assert.equal(
    candidate(
      generateCandidates(raw, { denylist: ['Earth, Wind & Fire'] })
        .candidates,
      'Earth, Wind & Fire',
    ),
    undefined,
  );
  assert.ok(
    candidate(
      generateCandidates(raw, { allowlist: ['Something Else'] }).candidates,
      'Earth, Wind & Fire',
    ),
  );
});

test('independent-part evidence is scoped to the candidate parts', () => {
  const { candidates } = generateCandidates(
    rows([
      ['Amadou & Mariam feat. Bertrand Cantat', 4],
      ['Bertrand Cantat', 10],
    ]),
  );

  const duo = candidate(candidates, 'Amadou & Mariam');
  assert.ok(duo);
  assert.equal(duo.independent.size, 0);

  const full = candidate(
    candidates,
    'Amadou & Mariam feat. Bertrand Cantat',
  );
  assert.ok(full);
  assert.equal(full.independent.get('Bertrand Cantat'), 10);
});

test('Discogs primary names and name variations are matched', async () => {
  const { candidates } = generateCandidates(
    rows([
      ['Earth, Wind & Fire', 468],
      ['Susanna & The Magical Orchestra', 3],
    ]),
  );
  const blocks = [
    '<artist><id>1</id><name>Earth, Wind &amp; Fire</name>' +
      '<members><name>Maurice White</name></members></artist>',
    '<artist><id>2</id><name>Susanna And The Magical Orchestra</name>' +
      '<namevariations><name>Susanna &amp; The Magical Orchestra</name>' +
      '</namevariations></artist>',
  ];

  assert.equal(await scanDiscogs(blocks, candidates), 2);

  const earth = candidate(candidates, 'Earth, Wind & Fire');
  assert.equal(earth.primaryMatch, true);
  assert.ok(earth.members.has(foldSearch('Maurice White')));

  const susanna = candidate(candidates, 'Susanna & The Magical Orchestra');
  assert.equal(susanna.primaryMatch, false);
  assert.equal(susanna.variationMatches.size, 1);

  const { outputMatches, reviewMatches } = finalizeCandidates(candidates);
  assert.ok(
    outputMatches.some((entry) => entry.value === 'Earth, Wind & Fire'),
  );
  assert.equal(
    outputMatches.some(
      (entry) => entry.value === 'Susanna & The Magical Orchestra',
    ),
    false,
  );
  assert.equal(
    reviewMatches.find(
      (entry) => entry.value === 'Susanna & The Magical Orchestra',
    )?.category,
    'variation-match',
  );
});

test('variation members do not affect a primary-name match', async () => {
  const { candidates } = generateCandidates(
    rows([['Earth, Wind & Fire', 10]]),
  );
  const blocks = [
    '<artist><id>1</id><name>Earth, Wind &amp; Fire</name></artist>',
    '<artist><id>2</id><name>Other Group</name>' +
      '<namevariations><name>Earth, Wind &amp; Fire</name>' +
      '</namevariations><members><name>Fire</name></members></artist>',
  ];

  await scanDiscogs(blocks, candidates);
  const earth = candidate(candidates, 'Earth, Wind & Fire');
  assert.equal(earth.primaryMatch, true);
  assert.equal(earth.members.size, 0);

  const { outputMatches, reviewMatches } = finalizeCandidates(candidates);
  const reviewed = reviewMatches.find(
    (entry) => entry.value === 'Earth, Wind & Fire',
  );
  assert.equal(reviewed?.category, 'uncertain');
  assert.equal(
    outputMatches.some((entry) => entry.value === 'Earth, Wind & Fire'),
    false,
  );
});

test('multi-line blocks and XML entities are handled', async () => {
  const { candidates } = generateCandidates(
    rows([['Simon & Garfunkel', 285]]),
  );
  const lines = [
    '<artist><id>1</id>',
    '<name>Simon &amp; Garfunkel</name>',
    '<members><name>Paul Simon</name><name>Art Garfunkel</name></members>',
    '</artist>',
  ];

  assert.equal(await scanDiscogs(lines, candidates), 1);
  const hit = candidate(candidates, 'Simon & Garfunkel');
  assert.ok(hit.discogs.has('Simon & Garfunkel'));
  assert.equal(hit.members.size, 2);
});

test('classification precedence', () => {
  assert.equal(
    categorize(
      makeEntry({
        primaryMatch: false,
        variationMatches: new Map([['x & y', {}]]),
      }),
    ),
    'variation-match',
  );

  assert.equal(
    categorize(makeEntry({ members: new Map([['x', 'X']]) })),
    'member-billing',
  );

  assert.equal(
    categorize(makeEntry({ independent: new Map([['X', 5]]) })),
    'independent-part',
  );
  assert.equal(
    categorize(makeEntry({ independent: new Map([['X', 2]]) })),
    'uncertain',
  );

  assert.equal(
    categorize(makeEntry({ members: new Map([['z', 'Z']]) })),
    'group',
  );
  assert.equal(
    categorize(makeEntry({ styles: new Set(['name']) })),
    'name-punctuation',
  );
  assert.equal(categorize(makeEntry()), 'uncertain');
});

test('finalizeCandidates splits confirmed from review', () => {
  const candidates = new Map();
  const group = makeEntry({
    value: 'Group Name',
    discogs: new Set(['Group Name']),
    members: new Map([['z', 'Z']]),
  });
  const variation = makeEntry({
    value: 'Variation Name',
    primaryMatch: false,
    variationMatches: new Map([['variation name', {}]]),
    discogs: new Set(['Primary Name']),
  });
  candidates.set(foldSearch(group.value), group);
  candidates.set(foldSearch(variation.value), variation);

  const { outputMatches, reviewMatches } = finalizeCandidates(candidates);
  assert.deepEqual(
    outputMatches.map((entry) => entry.value),
    ['Group Name'],
  );
  assert.deepEqual(
    reviewMatches.map((entry) => entry.value),
    ['Variation Name'],
  );
});

test('finalizeCandidates reports allowlist-covered matches separately', () => {
  const variation = makeEntry({
    value: 'Var Name',
    primaryMatch: false,
    variationMatches: new Map([
      ['var name', { variation: 'Var Name', primary: 'Primary Name' }],
    ]),
    discogs: new Set(['Primary Name']),
  });
  const candidates = new Map([[foldSearch('Var Name'), variation]]);

  let result = finalizeCandidates(candidates, {
    allowlist: ['Primary Name'],
  });
  assert.deepEqual(
    result.overriddenMatches.map((entry) => entry.value),
    ['Var Name'],
  );
  assert.deepEqual(result.overriddenMatches[0].overriddenBy, [
    'Primary Name',
  ]);
  assert.deepEqual(result.reviewMatches, []);

  // Either the variation or the candidate itself also covers it.
  for (const allowlist of [['Var Name'], ['var name']]) {
    result = finalizeCandidates(candidates, { allowlist });
    assert.equal(result.overriddenMatches.length, 1);
    assert.deepEqual(result.reviewMatches, []);
  }

  // An unrelated allowlist entry does not override it.
  result = finalizeCandidates(candidates, { allowlist: ['Other'] });
  assert.equal(result.overriddenMatches.length, 0);
  assert.equal(result.reviewMatches.length, 1);

  // Confirmed candidates covered by the allowlist are not emitted.
  const group = makeEntry({
    value: 'Group Name',
    members: new Map([['z', 'Z']]),
  });
  result = finalizeCandidates(
    new Map([[foldSearch('Group Name'), group]]),
    { allowlist: ['Group Name'] },
  );
  assert.equal(result.overriddenMatches.length, 1);
  assert.deepEqual(result.outputMatches, []);
});

test('finalizeCandidates ignores fragments of larger matched names', () => {
  const raw = 'Earth, Wind & Fire';
  const full = makeEntry({
    value: raw,
    raws: new Map([[raw, 456]]),
    discogs: new Set([raw]),
    members: new Map([['z', 'Z']]),
  });
  const fragment = makeEntry({
    value: 'Wind & Fire',
    raws: new Map([[raw, 456]]),
    discogs: new Set(['Wind & Fire']),
    members: new Map([['y', 'Y']]),
  });

  const result = finalizeCandidates(
    new Map([
      [foldSearch(raw), full],
      [foldSearch('Wind & Fire'), fragment],
    ]),
  );

  assert.deepEqual(
    result.outputMatches.map((entry) => entry.value),
    [raw],
  );
  assert.deepEqual(
    result.fragmentMatches.map((entry) => entry.value),
    ['Wind & Fire'],
  );
  assert.equal(result.fragmentMatches[0].fragmentOf, raw);
  assert.equal(result.reviewMatches.length, 0);
  assert.equal(result.overriddenMatches.length, 0);
});

test('a name that is also a full raw tag is not a fragment', () => {
  const raw = 'Earth, Wind & Fire';
  const larger = 'Earth, Wind & Fire with The Emotions';
  const ewf = makeEntry({
    value: raw,
    raws: new Map([
      [raw, 456],
      [larger, 4],
    ]),
    discogs: new Set([raw]),
    members: new Map([['z', 'Z']]),
  });
  const fullLarger = makeEntry({
    value: larger,
    raws: new Map([[larger, 4]]),
    discogs: new Set([larger]),
    members: new Map([['z', 'Z']]),
  });

  const result = finalizeCandidates(
    new Map([
      [foldSearch(raw), ewf],
      [foldSearch(larger), fullLarger],
    ]),
  );

  assert.equal(result.fragmentMatches.length, 0);
  assert.ok(result.outputMatches.some((entry) => entry.value === raw));
  assert.ok(
    result.outputMatches.some((entry) => entry.value === larger),
  );
});

test('mergeAllowlist sorts, deduplicates, and appends only new names', () => {
  assert.deepEqual(
    mergeAllowlist(['B', 'A'], [
      { value: 'C' },
      { value: 'b' },
    ]),
    {
      outputNames: ['A', 'B', 'C'],
      appended: 1,
      carried: 2,
      duplicates: 0,
    },
  );

  // A deleted entry is not carried; a confirmed new name is added.
  assert.deepEqual(mergeAllowlist(['A'], [{ value: 'B' }]), {
    outputNames: ['A', 'B'],
    appended: 1,
    carried: 1,
    duplicates: 0,
  });

  // The current file order does not matter: the merged list is sorted.
  assert.deepEqual(mergeAllowlist(['Z', 'A'], [{ value: 'B' }]), {
    outputNames: ['A', 'B', 'Z'],
    appended: 1,
    carried: 2,
    duplicates: 0,
  });

  // A case variant of a current entry is not appended twice.
  assert.deepEqual(mergeAllowlist(['Z', 'A'], [{ value: 'a' }]), {
    outputNames: ['A', 'Z'],
    appended: 0,
    carried: 2,
    duplicates: 0,
  });

  // Duplicate current entries are removed, keeping the first spelling.
  assert.deepEqual(mergeAllowlist(['B', 'A', 'b', ' a '], []), {
    outputNames: ['A', 'B'],
    appended: 0,
    carried: 2,
    duplicates: 2,
  });

  assert.deepEqual(mergeAllowlist(['Zeta', 'zeta', 'Alpha'], []), {
    outputNames: ['Alpha', 'Zeta'],
    appended: 0,
    carried: 2,
    duplicates: 1,
  });
});

test('writeAllowlistFile atomically replaces the file', () => {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'happy-trails-write-'),
  );
  try {
    const file = path.join(dir, 'allowlist.txt');
    fs.writeFileSync(file, 'Old\n', 'utf8');

    writeAllowlistFile(file, ['A & B', 'C']);
    assert.equal(fs.readFileSync(file, 'utf8'), 'A & B\nC\n');

    writeAllowlistFile(file, []);
    assert.equal(fs.readFileSync(file, 'utf8'), '');

    if (process.platform !== 'win32') {
      const target = path.join(dir, 'target.txt');
      const link = path.join(dir, 'link.txt');
      fs.writeFileSync(target, 'Old\n', 'utf8');
      fs.symlinkSync(target, link);
      writeAllowlistFile(link, ['Through link']);
      assert.equal(fs.readFileSync(target, 'utf8'), 'Through link\n');
      assert.ok(fs.lstatSync(link).isSymbolicLink());
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('denylist files are optional and read verbatim', () => {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'happy-trails-denylist-'),
  );
  try {
    assert.deepEqual(loadDenylist(undefined, dir), []);

    const file = path.join(dir, 'denylist.txt');
    fs.writeFileSync(
      file,
      '\uFEFFOne\r\n\r\n  Two # literal  \r\n',
      'utf8',
    );
    assert.deepEqual(loadDenylist(file, dir), [
      'One',
      'Two # literal',
    ]);

    assert.deepEqual(
      loadDenylist(path.join(dir, 'missing.txt'), dir),
      [],
    );

    fs.writeFileSync(
      path.join(dir, 'artist-denylist.txt'),
      'Three\n',
      'utf8',
    );
    assert.deepEqual(loadDenylist(undefined, dir), ['Three']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

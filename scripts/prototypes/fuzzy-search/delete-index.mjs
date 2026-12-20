// Compare the length-bucketed vocabulary scan with a SymSpell-style
// one-character deletion-neighborhood index for max edit distance 1: build
// cost/memory versus lookup latency, and candidate-set equality.
//
// Run: node --import tsx scripts/prototypes/fuzzy-search/delete-index.mjs
// Optional: --index=/path/to/happy-trails-index.sqlite

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_INDEX,
  bucketByLength,
  findCandidates,
  formatMs,
  loadVocabulary,
  osaDistance,
  parseArgs,
} from './fuzzy-common.mjs';

const WORDS = [
  'beatls',
  'beatels',
  'roaad',
  'davs',
  'coltrne',
  'floid',
  'togeter',
  'mozrt',
  'beethovn',
  'radiohed',
  'zepelin',
  'mettalica',
  'rod',
];

const args = parseArgs(process.argv.slice(2));
const indexPath = path.resolve(args.index ?? DEFAULT_INDEX);
if (!fs.existsSync(indexPath)) {
  console.error(`Index not found: ${indexPath}`);
  process.exit(1);
}

const db = new DatabaseSync(indexPath, { readOnly: true });
const vocab = loadVocabulary(db);
db.close();

const buckets = bucketByLength(vocab.tokens);
const MIN_LENGTH = 3;
const MIN_CANDIDATE_LENGTH = 3;
const MAX_DISTANCE = 1;

/** Generate the original token plus all one-character deletions. */
function deletionKeys(word, minimumKeyLength = 2) {
  const keys = new Set([word]);
  if (word.length >= 2) {
    for (let i = 0; i < word.length; i += 1) {
      const key = word.slice(0, i) + word.slice(i + 1);
      if (key.length >= minimumKeyLength) keys.add(key);
    }
  }
  return keys;
}

console.log(
  `Vocabulary: ${vocab.tokens.length.toLocaleString()} tokens (from ${indexPath})`,
);

// ---------------------------------------------------------------------------
// Build the deletion index
// ---------------------------------------------------------------------------
const heapBefore = process.memoryUsage().heapUsed;
const buildStarted = performance.now();
const index = new Map();
let refs = 0;

function addReference(key, tokenId) {
  let ids = index.get(key);
  if (!ids) {
    ids = [];
    index.set(key, ids);
  }
  ids.push(tokenId);
  refs += 1;
}

for (let id = 0; id < vocab.tokens.length; id += 1) {
  const token = vocab.tokens[id];
  if (token.length < MIN_LENGTH) continue;
  for (const key of deletionKeys(token)) {
    addReference(key, id);
  }
}
const buildMs = performance.now() - buildStarted;
const heapAfter = process.memoryUsage().heapUsed;
const heapDelta = heapAfter - heapBefore;

console.log('Deletion-neighborhood index (max distance 1):');
console.log(
  `  ${index.size.toLocaleString()} keys, ${refs.toLocaleString()} token references, build ${formatMs(buildMs)}, +${(heapDelta / (1024 * 1024)).toFixed(1)} MB heap`,
);

function lookupWithIndex(word, maxDistance = MAX_DISTANCE) {
  const ids = new Set();
  for (const key of deletionKeys(word)) {
    const matches = index.get(key);
    if (!matches) continue;
    for (const id of matches) ids.add(id);
  }
  const candidates = [];
  for (const id of ids) {
    const token = vocab.tokens[id];
    if (token.length < MIN_CANDIDATE_LENGTH) continue;
    if (Math.abs(token.length - word.length) > maxDistance) continue;
    const distance = osaDistance(word, token, maxDistance);
    if (distance <= maxDistance) {
      candidates.push({
        token,
        distance,
        hits: vocab.hits.get(token) ?? 0,
      });
    }
  }
  candidates.sort(
    (left, right) =>
      left.distance - right.distance ||
      right.hits - left.hits ||
      left.token.localeCompare(right.token),
  );
  return candidates;
}

console.log('\nLookup comparison (candidate sets must match exactly):');
console.log(
  '  word       scan ms  delete ms  candidates  equal  top candidates',
);

for (const word of WORDS) {
  if (word.length < MIN_LENGTH) continue;
  const scanStarted = performance.now();
  const scan = findCandidates(vocab.tokens, vocab.hits, buckets, word, {
    maxDistance: MAX_DISTANCE,
    minLength: MIN_LENGTH,
    minCandidateLength: MIN_CANDIDATE_LENGTH,
    limit: Number.POSITIVE_INFINITY,
  }).candidates;
  const scanMs = performance.now() - scanStarted;

  const deleteStarted = performance.now();
  const fromDelete = lookupWithIndex(word);
  const deleteMs = performance.now() - deleteStarted;

  const scanTokens = scan.map((candidate) => candidate.token).sort();
  const deleteTokens = fromDelete.map((candidate) => candidate.token).sort();
  assert.deepEqual(
    deleteTokens,
    scanTokens,
    `candidate sets differ for ${word}`,
  );

  console.log(
    `  ${word.padEnd(10)} ${formatMs(scanMs).padStart(7)}  ${formatMs(deleteMs).padStart(9)}  ${String(fromDelete.length).padStart(10)}  yes    ${fromDelete
      .slice(0, 5)
      .map((candidate) => `${candidate.token}(${candidate.distance}/${candidate.hits})`)
      .join(' ')}`,
  );
}

// A one-deletion intersection can also produce edit-distance-2 pairs, but it
// is not complete for distance 2; show one positive and the recall caveat.
const distanceTwo = lookupWithIndex('mettalica', 2).filter(
  (candidate) => candidate.token === 'metallica',
);
const directDistance = osaDistance('mettalica', 'metallica', 3);
console.log(
  `\nDistance-2 note: mettalica -> metallica has OSA distance ${directDistance}; ` +
    `one-deletion lookup ${distanceTwo.length > 0 ? 'finds' : 'does not find'} it before verification, ` +
    'but one-deletion neighborhoods are not complete for maxDistance=2.',
);

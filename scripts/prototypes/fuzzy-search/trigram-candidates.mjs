// Compare candidate retrieval using the existing FTS5 trigram index with the
// vocabulary-based scan: trigram row counts, fetch/extract latency, capped
// sampling, short-token coverage, and track-index scaling.
//
// Run: node --import tsx scripts/prototypes/fuzzy-search/trigram-candidates.mjs
// Optional: --index=/path/to/happy-trails-index.sqlite --limit=2000

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_INDEX,
  foldQuery,
  formatMs,
  ftsPhrase,
  maxDistanceForLength,
  median,
  osaDistance,
  parseArgs,
  splitTokens,
} from './fuzzy-common.mjs';

function trigrams(word) {
  if (word.length < 3) return [];
  const unique = new Set();
  for (let i = 0; i + 3 <= word.length; i += 1) {
    unique.add(word.slice(i, i + 3));
  }
  return [...unique];
}

function sharedTrigramCount(left, right) {
  const rightSet = new Set(trigrams(right));
  return trigrams(left).filter((trigram) => rightSet.has(trigram)).length;
}

// `rod` -> `road` has no shared trigram: trigram retrieval cannot reliably
// propose `road` for `rod`.
assert.equal(sharedTrigramCount('rod', 'road'), 0);
assert.equal(sharedTrigramCount('beatls', 'beatles') > 0, true);

const CASES = [
  ['beatls', 'beatles'],
  ['roaad', 'road'],
  ['davs', 'davis'],
  ['coltrne', 'coltrane'],
  ['floid', 'floyd'],
  ['togeter', 'together'],
  ['mozaart', 'mozart'],
  ['radiohed', 'radiohead'],
  ['zepelin', 'zeppelin'],
  ['mettalica', 'metallica'],
  ['rod', 'road'],
];

const args = parseArgs(process.argv.slice(2));
const indexPath = path.resolve(args.index ?? DEFAULT_INDEX);
const sampleLimit = Math.max(1, Number.parseInt(args.limit ?? '2000', 10));
if (!fs.existsSync(indexPath)) {
  console.error(`Index not found: ${indexPath}`);
  process.exit(1);
}

const db = new DatabaseSync(indexPath, { readOnly: true });
const meta = Object.fromEntries(
  db
    .prepare('SELECT key, value FROM meta')
    .all()
    .map((row) => [row.key, row.value]),
);
console.log(`Index: ${indexPath}`);
console.log(
  `Meta: schema_version=${meta.schema_version} album_count=${meta.album_count} track_count=${meta.track_count}`,
);
console.log(`Sample limit: ${sampleLimit} rows per token`);

function timedMedian(fn, runs = 3) {
  let value;
  const times = [];
  for (let run = 0; run < runs; run += 1) {
    const started = performance.now();
    value = fn();
    times.push(performance.now() - started);
  }
  return { value, ms: median(times) };
}

function rankCandidates(tokens, word, maxDistance, limit = 5) {
  const hits = new Map();
  for (const token of tokens) {
    hits.set(token, (hits.get(token) ?? 0) + 1);
  }
  const candidates = [];
  for (const [token, count] of hits) {
    if (token.length < 3) continue;
    if (Math.abs(token.length - word.length) > maxDistance) continue;
    const distance = osaDistance(word, token, maxDistance);
    if (distance <= maxDistance) {
      candidates.push({ token, distance, hits: count });
    }
  }
  candidates.sort(
    (left, right) =>
      left.distance - right.distance ||
      right.hits - left.hits ||
      left.token.localeCompare(right.token),
  );
  return candidates.slice(0, limit);
}

console.log('\nAlbum search (cap applied to fetched rows):');
console.log(
  '  word       shared trigrams  total matches  fetched  tokens  count ms  scan ms  top candidates',
);

for (const [rawWord, expected] of CASES) {
  const word = foldQuery(rawWord);
  const wordTrigrams = trigrams(word);
  const expression = wordTrigrams.map((t) => ftsPhrase(t)).join(' OR ');
  const shared = sharedTrigramCount(word, expected);
  const maxDistance = maxDistanceForLength('length-scaled', word.length);

  const countResult = timedMedian(() => {
    const row = db
      .prepare(
        'SELECT COUNT(*) AS n FROM album_search WHERE album_search MATCH ?',
      )
      .get(expression);
    return Number(row.n);
  });
  const fetchStmt = db.prepare(
    `SELECT a.search_text
       FROM album_search
       JOIN albums a ON a.id = album_search.rowid
      WHERE album_search MATCH ?
      LIMIT ?`,
  );
  const scanResult = timedMedian(() => {
    const tokens = [];
    let fetched = 0;
    for (const row of fetchStmt.iterate(expression, sampleLimit)) {
      fetched += 1;
      for (const token of splitTokens(row.search_text)) tokens.push(token);
    }
    const candidates = rankCandidates(tokens, word, maxDistance);
    return { fetched, tokens: tokens.length, candidates };
  });
  const { fetched, candidates } = scanResult.value;
  const found = candidates.some((candidate) => candidate.token === expected);
  console.log(
    `  ${word.padEnd(10)} ${`${shared}/${wordTrigrams.length}`.padEnd(15)} ${String(countResult.value).padStart(13)} ${String(fetched).padStart(8)} ${String(scanResult.value.tokens).padStart(7)} ${formatMs(countResult.ms).padStart(8)} ${formatMs(scanResult.ms).padStart(8)}  ${candidates
      .map(
        (candidate) =>
          `${candidate.token}${candidate.token === expected ? '*' : ''}(${candidate.distance}/${candidate.hits})`,
      )
      .join(' ')}${found ? '' : '  [expected not in top-5]'}`,
  );
}

console.log(
  '\nTrack index scaling (cap applied; sample tokens come from four track search columns):',
);
console.log(
  '  word       total matches  fetched  count ms  scan ms  top candidates',
);
const trackWords = ['beatls', 'togeter', 'rod', 'mettalica'];
for (const rawWord of trackWords) {
  const word = foldQuery(rawWord);
  const expression = trigrams(word).map((t) => ftsPhrase(t)).join(' OR ');
  const maxDistance = maxDistanceForLength('length-scaled', word.length);
  const countResult = timedMedian(() => {
    const row = db
      .prepare(
        'SELECT COUNT(*) AS n FROM track_search WHERE track_search MATCH ?',
      )
      .get(expression);
    return Number(row.n);
  });
  const fetchStmt = db.prepare(
    `SELECT t.search_title, t.search_artist, t.search_source, t.search_composer
       FROM track_search
       JOIN tracks t ON t.id = track_search.rowid
      WHERE track_search MATCH ?
      LIMIT ?`,
  );
  const scanResult = timedMedian(() => {
    const tokens = [];
    let fetched = 0;
    for (const row of fetchStmt.iterate(expression, sampleLimit)) {
      fetched += 1;
      for (const column of [
        'search_title',
        'search_artist',
        'search_source',
        'search_composer',
      ]) {
        for (const token of splitTokens(row[column])) tokens.push(token);
      }
    }
    const candidates = rankCandidates(tokens, word, maxDistance);
    return { fetched, tokens: tokens.length, candidates };
  });
  console.log(
    `  ${word.padEnd(10)} ${String(countResult.value).padStart(13)} ${String(scanResult.value.fetched).padStart(8)} ${formatMs(countResult.ms).padStart(8)} ${formatMs(scanResult.ms).padStart(8)}  ${scanResult.value.candidates
      .map(
        (candidate) =>
          `${candidate.token}(${candidate.distance}/${candidate.hits})`,
      )
      .join(' ')}`,
  );
}

db.close();

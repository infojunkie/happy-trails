// Benchmark vocabulary-based fuzzy candidate lookup on the persisted index:
// vocabulary size/build cost, parameter sweep for length/min-length/distance,
// temp SQLite table cost, and exact FTS5 expansion latency/counts.
//
// Run: node --import tsx scripts/prototypes/fuzzy-search/vocab-benchmark.mjs
// Optional: --index=/path/to/happy-trails-index.sqlite

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_INDEX,
  bucketByLength,
  expandableTokens,
  findCandidates,
  formatBytes,
  formatMs,
  ftsOrExpression,
  loadVocabulary,
  maxDistanceForLength,
  median,
  osaDistance,
  parseArgs,
  percentile,
  splitTokens,
} from './fuzzy-common.mjs';

// Sanity-check the edit-distance implementation and cutoff.
assert.equal(osaDistance('beatls', 'beatles', 1), 1);
assert.equal(osaDistance('beatels', 'beatles', 1), 1);
assert.equal(osaDistance('mettalica', 'metallica', 2), 2);
assert.ok(osaDistance('mettalica', 'metallica', 1) > 1);
assert.equal(osaDistance('kitten', 'sitting', 3), 3);

const args = parseArgs(process.argv.slice(2));
const indexPath = path.resolve(args.index ?? DEFAULT_INDEX);
if (!fs.existsSync(indexPath)) {
  console.error(`Index not found: ${indexPath}`);
  process.exit(1);
}

const db = new DatabaseSync(indexPath, { readOnly: true });
const metaRows = db.prepare('SELECT key, value FROM meta').all();
const meta = Object.fromEntries(metaRows.map((row) => [row.key, row.value]));
console.log(`Index: ${indexPath}`);
console.log(
  `Meta: schema_version=${meta.schema_version} album_count=${meta.album_count} track_count=${meta.track_count}`,
);

// ---------------------------------------------------------------------------
// 1. Vocabulary build
// ---------------------------------------------------------------------------
const vocab = loadVocabulary(db);
const stats = vocab.stats;
console.log('\nVocabulary build (albums.search_text + tracks text columns):');
console.log(
  `  albums: ${stats.albumRows.toLocaleString()} rows, ${stats.albumTokens.toLocaleString()} token occurrences, ${stats.albumDistinct.toLocaleString()} distinct, ${formatMs(stats.albumMs)}`,
);
console.log(
  `  tracks: ${stats.trackRows.toLocaleString()} rows, ${stats.trackTokens.toLocaleString()} token occurrences, +${stats.trackDistinct.toLocaleString()} new distinct, ${formatMs(stats.trackMs)}`,
);
console.log(
  `  union: ${stats.distinct.toLocaleString()} distinct tokens, ${stats.characters.toLocaleString()} chars, build ${formatMs(stats.albumMs + stats.trackMs)}`,
);

const buckets = bucketByLength(vocab.tokens);

// ---------------------------------------------------------------------------
// 2. Parameter sweep
// ---------------------------------------------------------------------------
const CASES = [
  { word: 'beatls', expected: 'beatles' },
  { word: 'beatels', expected: 'beatles' }, // adjacent transposition
  { word: 'roaad', expected: 'road' },
  { word: 'davs', expected: 'davis' },
  { word: 'coltrne', expected: 'coltrane' },
  { word: 'floid', expected: 'floyd' },
  { word: 'togeter', expected: 'together' },
  { word: 'mozrt', expected: 'mozart' },
  { word: 'beethovn', expected: 'beethoven' },
  { word: 'radiohed', expected: 'radiohead' },
  { word: 'zepelin', expected: 'zeppelin' },
  { word: 'mettalica', expected: 'metallica' },
  { word: 'rod', expected: 'road' }, // 3-char token
];

const CONFIGS = [
  { name: 'fixed-1', mode: 'fixed-1', minLength: 4 },
  { name: 'length-scaled', mode: 'length-scaled', minLength: 4 },
  { name: 'length-scaled', mode: 'length-scaled', minLength: 3 },
  { name: 'fixed-2', mode: 'fixed-2', minLength: 4 },
];

console.log('\nParameter sweep (top-5 candidates, single scan per query):');
console.log(
  '  config             minLen  evaluated  skipped  top-1  top-5   median    p95',
);

function runConfig(config) {
  const latencies = [];
  let evaluated = 0;
  let skipped = 0;
  let top1 = 0;
  let top5 = 0;
  for (const item of CASES) {
    const word = item.word;
    if (word.length < config.minLength) {
      skipped += 1;
      continue;
    }
    evaluated += 1;
    const maxDistance = maxDistanceForLength(config.mode, word.length);
    const started = performance.now();
    const result = findCandidates(vocab.tokens, vocab.hits, buckets, word, {
      maxDistance,
      minLength: config.minLength,
      limit: 5,
    });
    latencies.push(performance.now() - started);
    const tokens = result.candidates.map((candidate) => candidate.token);
    if (tokens[0] === item.expected) top1 += 1;
    if (tokens.includes(item.expected)) top5 += 1;
  }
  return { latencies, evaluated, skipped, top1, top5 };
}

for (const config of CONFIGS) {
  const result = runConfig(config);
  console.log(
    `  ${config.name.padEnd(17)} ${String(config.minLength).padEnd(6)} ${String(result.evaluated).padStart(9)}  ${String(result.skipped).padStart(7)}  ${String(result.top1).padStart(5)}  ${String(result.top5).padStart(5)}  ${formatMs(median(result.latencies)).padStart(7)}  ${formatMs(percentile(result.latencies, 0.95)).padStart(7)}`,
  );
}

const DETAIL_CONFIG = { mode: 'length-scaled', minLength: 4, limit: 5 };
console.log(
  '\nTop candidates with length-scaled distance, minLength=4 (expected in *):',
);
for (const item of CASES) {
  const maxDistance = maxDistanceForLength(
    DETAIL_CONFIG.mode,
    item.word.length,
  );
  const result = findCandidates(
    vocab.tokens,
    vocab.hits,
    buckets,
    item.word,
    { ...DETAIL_CONFIG, maxDistance },
  );
  if (result.skipped) {
    console.log(`  ${item.word.padEnd(11)} -> skipped (length < minLength)`);
    continue;
  }
  const rendered = result.candidates
    .map(
      (candidate) =>
        `${candidate.token}${candidate.token === item.expected ? '*' : ''}(${candidate.distance}/${candidate.hits})`,
    )
    .join(' ');
  console.log(
    `  ${item.word.padEnd(11)} k=${maxDistance} -> ${rendered}`,
  );
}

console.log('\nShort-token check (minLength=3, length-scaled):');
for (const word of ['rod', 'the', 'and']) {
  const result = findCandidates(vocab.tokens, vocab.hits, buckets, word, {
    maxDistance: 1,
    minLength: 3,
    limit: 5,
  });
  console.log(
    `  ${word.padEnd(4)} -> ${result.candidates.map((c) => `${c.token}(${c.distance}/${c.hits})`).join(' ')}`,
  );
}

// ---------------------------------------------------------------------------
// 3. Storing the vocabulary in SQLite
// ---------------------------------------------------------------------------
function measureVocabTable() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ht-fuzzy-vocab-'));
  const file = path.join(dir, 'vocab.sqlite');
  let vdb = null;
  try {
    vdb = new DatabaseSync(file);
    vdb.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;');
    vdb.exec(`
      CREATE TABLE search_vocab (
        token TEXT PRIMARY KEY,
        hits  INTEGER NOT NULL
      ) STRICT, WITHOUT ROWID
    `);
    const insert = vdb.prepare(
      'INSERT INTO search_vocab(token, hits) VALUES (?, ?)',
    );
    const insertStarted = performance.now();
    vdb.exec('BEGIN');
    for (const token of vocab.tokens) {
      insert.run(token, vocab.hits.get(token) ?? 0);
    }
    vdb.exec('COMMIT');
    const insertMs = performance.now() - insertStarted;

    const loadStarted = performance.now();
    let reloaded = 0;
    for (const row of vdb
      .prepare('SELECT token, hits FROM search_vocab')
      .iterate()) {
      if (row.token) reloaded += 1;
    }
    const loadMs = performance.now() - loadStarted;

    const size = fs.statSync(file).size;
    return { insertMs, loadMs, reloaded, size };
  } finally {
    vdb?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const table = measureVocabTable();
console.log('\nSQLite vocabulary table cost:');
console.log(
  `  ${table.reloaded.toLocaleString()} rows inserted in ${formatMs(table.insertMs)}; file ${formatBytes(table.size)}; full table reload ${formatMs(table.loadMs)}`,
);

// ---------------------------------------------------------------------------
// 4. Expanded FTS5 queries against the real index
// ---------------------------------------------------------------------------
function timeMedian(fn, runs = 5) {
  let value;
  const times = [];
  for (let run = 0; run < runs; run += 1) {
    const started = performance.now();
    value = fn();
    times.push(performance.now() - started);
  }
  return { value, ms: median(times) };
}

function albumCount(expression) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n
         FROM albums a
        WHERE a.track_only = 0
          AND a.id IN (
            SELECT rowid FROM album_search WHERE album_search MATCH ?
          )`,
    )
    .get(expression);
  return Number(row.n);
}

function albumPage(expression) {
  return db
    .prepare(
      `SELECT a.album, a.artist
         FROM albums a
        WHERE a.track_only = 0
          AND a.id IN (
            SELECT rowid FROM album_search WHERE album_search MATCH ?
          )
        ORDER BY a.latest DESC, a.album_rank, a.artist_rank
        LIMIT 5`,
    )
    .all(expression);
}

function trackCount(expression) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n
         FROM tracks t
        WHERE t.id IN (
          SELECT rowid FROM track_search WHERE track_search MATCH ?
        )`,
    )
    .get(expression);
  return Number(row.n);
}

function candidatesFor(word, { limit = 5, minLength = 4, mode = 'length-scaled' } = {}) {
  const maxDistance = maxDistanceForLength(mode, word.length);
  const result = findCandidates(vocab.tokens, vocab.hits, buckets, word, {
    maxDistance,
    minLength,
    limit,
  });
  return {
    maxDistance,
    skipped: result.skipped,
    tokens: expandableTokens(result.candidates),
  };
}

console.log('\nExpanded FTS5 queries (visible albums / tracks):');

// Single-token album field and artist field.
for (const [label, column, word, expectedPhrase] of [
  ['album:beatls', 'search_album', 'beatls', 'search_album : "beatles"'],
  ['artist:beatls', 'search_artist', 'beatls', 'search_artist : "beatles"'],
]) {
  const lookupStarted = performance.now();
  const candidates = candidatesFor(word);
  const lookupMs = performance.now() - lookupStarted;
  const expression = ftsOrExpression(column, candidates.tokens);
  const expanded = timeMedian(() => albumCount(expression));
  const exact = timeMedian(() => albumCount(expectedPhrase));
  const rows = albumPage(expression);
  console.log(
    `  ${label.padEnd(15)} lookup ${formatMs(lookupMs)} (k=${candidates.maxDistance}) | ${candidates.tokens.length} terms -> ${expanded.value} visible albums in ${formatMs(expanded.ms)} | exact "beatles" ${exact.value} in ${formatMs(exact.ms)}`,
  );
  console.log(
    `    terms: ${candidates.tokens.join(', ')}; sample: ${rows.map((row) => row.album).join(' | ')}`,
  );
}

// Track title expansion, including a larger candidate cap probe.
for (const limit of [5, 20]) {
  const lookupStarted = performance.now();
  const candidates = candidatesFor('togeter', { limit });
  const lookupMs = performance.now() - lookupStarted;
  const expression = ftsOrExpression('search_title', candidates.tokens);
  const expanded = timeMedian(() => trackCount(expression));
  console.log(
    `  track:togeter  lookup ${formatMs(lookupMs)} (k=${candidates.maxDistance}) | ${candidates.tokens.length} terms (limit ${limit}) -> ${expanded.value} tracks in ${formatMs(expanded.ms)}`,
  );
  if (limit === 5) {
    const exact = timeMedian(() =>
      trackCount('search_title : "together"'),
    );
    console.log(
      `    terms: ${candidates.tokens.join(', ')}; exact "together" ${exact.value} in ${formatMs(exact.ms)}`,
    );
  }
}

// Phrase expansion: per-token candidate products, capped at 3 per token.
function phraseExpansion(query, minLength) {
  const words = splitTokens(query);
  const perToken = words.map((word) => ({
    word,
    ...candidatesFor(word, { limit: 3, minLength }),
  }));
  if (perToken.some((entry) => entry.skipped)) {
    return { perToken, phrases: [], skipped: true };
  }
  let phrases = [''];
  for (const entry of perToken) {
    const next = [];
    for (const prefix of phrases) {
      for (const token of entry.tokens) {
        next.push(prefix ? `${prefix} ${token}` : token);
      }
    }
    phrases = next;
  }
  return { perToken, phrases: [...new Set(phrases)], skipped: false };
}

console.log('\nPhrase expansion (3 candidate tokens per word, cartesian product):');
for (const query of ['abbey roaad', 'abbey rod']) {
  for (const minLength of [4, 3]) {
    const expansion = phraseExpansion(query, minLength);
    if (expansion.skipped) {
      console.log(
        `  "${query}" minLen=${minLength}: skipped (${expansion.perToken.map((entry) => `${entry.word}:${entry.skipped ? 'skip' : entry.tokens.join('|')}`).join(', ')})`,
      );
      continue;
    }
    const expression = ftsOrExpression('search_album', expansion.phrases);
    const count = timeMedian(() => albumCount(expression));
    const rows = albumPage(expression);
    console.log(
      `  "${query}" minLen=${minLength}: phrases ${expansion.phrases.length} -> ${count.value} visible albums in ${formatMs(count.ms)} (${expansion.phrases.join(' | ')})`,
    );
    console.log(
      `    sample: ${rows.map((row) => row.album).join(' | ')}`,
    );
  }
}

db.close();

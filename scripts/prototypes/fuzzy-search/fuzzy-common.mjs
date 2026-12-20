// Shared helpers for the fuzzy-search prototypes. They model the candidate
// generation and parameter controls described in
// docs/features/fuzzy-search.md, without changing the application code.

import { foldAlnum } from '../../../src/shared/text.ts';

export const DEFAULT_INDEX = 'data/happy-trails-index.sqlite';

/** Parse `--name=value` arguments. */
export function parseArgs(argv) {
  const args = {};
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const body = arg.slice(2);
    const eq = body.indexOf('=');
    if (eq === -1) args[body] = 'true';
    else args[body.slice(0, eq)] = body.slice(eq + 1);
  }
  return args;
}

/** Split an already folded search column into whitespace-separated tokens. */
export function splitTokens(value) {
  const text = String(value ?? '').trim();
  return text ? text.split(/\s+/) : [];
}

/** Fold a raw query token exactly as the application does. */
export function foldQuery(value) {
  return foldAlnum(value);
}

/**
 * Optimal string alignment (restricted Damerau-Levenshtein) distance, with a
 * safe early exit when the distance is known to exceed `maxDistance`.
 * Adjacent transpositions cost 1, like insertion/deletion/substitution.
 */
export function osaDistance(a, b, maxDistance = Number.POSITIVE_INFINITY) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDistance) return maxDistance + 1;
  if (a === b) return 0;
  if (la === 0) return Math.min(lb, maxDistance + 1);
  if (lb === 0) return Math.min(la, maxDistance + 1);

  let prev2 = null;
  let prev = Array.from({ length: lb + 1 }, (_, j) => j);
  let prevMin = 0;

  for (let i = 1; i <= la; i += 1) {
    const cur = new Array(lb + 1);
    cur[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);

    for (let j = 1; j <= lb; j += 1) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let value = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (
        i > 1 &&
        j > 1 &&
        ca === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === cb
      ) {
        const transposed = prev2[j - 2] + 1;
        if (transposed < value) value = transposed;
      }
      cur[j] = value;
      if (value < rowMin) rowMin = value;
    }

    // A future row can still improve via a transposition from the previous
    // row, so only stop once neither row can lead to a value <= maxDistance.
    if (rowMin > maxDistance && prevMin > maxDistance - 1) {
      return maxDistance + 1;
    }
    prevMin = rowMin;
    prev2 = prev;
    prev = cur;
  }
  return prev[lb];
}

/** Read and tokenize the index columns that would feed a token vocabulary. */
export function loadVocabulary(db) {
  const hits = new Map();
  let albumRows = 0;
  let albumTokens = 0;
  let trackRows = 0;
  let trackTokens = 0;

  const started = performance.now();
  for (const row of db.prepare('SELECT search_text FROM albums').iterate()) {
    albumRows += 1;
    for (const token of splitTokens(row.search_text)) {
      albumTokens += 1;
      hits.set(token, (hits.get(token) ?? 0) + 1);
    }
  }
  const albumDistinct = hits.size;
  const albumMs = performance.now() - started;

  const tracksStarted = performance.now();
  const trackColumns = [
    'search_title',
    'search_artist',
    'search_source',
    'search_composer',
  ];
  const trackStmt = db.prepare(
    `SELECT ${trackColumns.join(', ')} FROM tracks`,
  );
  for (const row of trackStmt.iterate()) {
    trackRows += 1;
    for (const column of trackColumns) {
      for (const token of splitTokens(row[column])) {
        trackTokens += 1;
        hits.set(token, (hits.get(token) ?? 0) + 1);
      }
    }
  }
  const trackMs = performance.now() - tracksStarted;

  const tokens = [...hits.keys()];
  const characters = tokens.reduce((sum, token) => sum + token.length, 0);
  return {
    tokens,
    hits,
    stats: {
      albumRows,
      albumTokens,
      albumDistinct,
      albumMs,
      trackRows,
      trackTokens,
      trackDistinct: hits.size - albumDistinct,
      trackMs,
      distinct: tokens.length,
      characters,
    },
  };
}

/** Bucket vocabulary tokens by UTF-16 length for length-filtered scans. */
export function bucketByLength(tokens) {
  const buckets = new Map();
  for (const token of tokens) {
    let bucket = buckets.get(token.length);
    if (!bucket) {
      bucket = [];
      buckets.set(token.length, bucket);
    }
    bucket.push(token);
  }
  return buckets;
}

/** Parameter presets used by the benchmark sweep. */
export function maxDistanceForLength(mode, length) {
  if (mode === 'fixed-1') return 1;
  if (mode === 'fixed-2') return 2;
  // Length-scaled rule proposed in the feature plan.
  return length <= 6 ? 1 : 2;
}

// eslint-disable-next-line no-control-regex -- match the server's guard
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Find vocabulary candidates within `maxDistance` using a length-bucketed
 * full scan, then rank by distance, vocabulary frequency, and token.
 */
export function findCandidates(
  tokens,
  hits,
  buckets,
  rawWord,
  { maxDistance, minLength = 4, minCandidateLength = 3, limit = 10 },
) {
  const word = foldQuery(rawWord);
  if (!word || CONTROL_CHARS.test(word) || word.length < minLength) {
    return { word, skipped: true, candidates: [] };
  }

  const candidates = [];
  const firstLength = Math.max(minCandidateLength, word.length - maxDistance);
  const lastLength = word.length + maxDistance;
  for (let length = firstLength; length <= lastLength; length += 1) {
    const bucket = buckets.get(length);
    if (!bucket) continue;
    for (const token of bucket) {
      if (token === word) {
        candidates.push({ token, distance: 0, hits: hits.get(token) ?? 0 });
        continue;
      }
      const distance = osaDistance(word, token, maxDistance);
      if (distance <= maxDistance) {
        candidates.push({ token, distance, hits: hits.get(token) ?? 0 });
      }
    }
  }

  candidates.sort(
    (left, right) =>
      left.distance - right.distance ||
      right.hits - left.hits ||
      left.token.localeCompare(right.token),
  );
  return { word, skipped: false, candidates: candidates.slice(0, limit) };
}

/** Quote a token as an FTS5 phrase. */
export function ftsPhrase(text) {
  return `"${text.replaceAll('"', '""')}"`;
}

/** Join candidate tokens into an OR expression for an FTS5 column filter. */
export function ftsOrExpression(column, tokens) {
  const phrases = tokens.map((token) => ftsPhrase(token)).join(' OR ');
  return `${column} : (${phrases})`;
}

/** Keep only candidate tokens the FTS5 trigram index can query directly. */
export function expandableTokens(candidates) {
  return candidates
    .map((candidate) => candidate.token)
    .filter((token) => token.length >= 3 && !CONTROL_CHARS.test(token));
}

export function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

export function percentile(values, fraction) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * fraction) - 1),
  );
  return sorted[index];
}

export function formatMs(value) {
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ms`;
}

export function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

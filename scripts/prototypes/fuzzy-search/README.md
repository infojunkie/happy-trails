# Fuzzy search prototypes

Throwaway validation scripts for
[`docs/features/fuzzy-search.md`](../../../docs/features/fuzzy-search.md).
They read the persisted index and do not change application code or the index.

## Requirements

- Node 24 with `tsx` available (`npm ci` installs it as a dev dependency).
- A persisted server index, normally `data/happy-trails-index.sqlite`, or pass
  `--index=/path/to/index.sqlite`.
- For the optional SQLite Wasm probe in `sqlite-capabilities.mjs`, install the
  package without saving (same requirement as the offline prototypes):

  ```bash
  npm install --no-save @sqlite.org/sqlite-wasm
  ```

Run commands from the repository root. Results below were observed on
2026-12-20 with Node 24.22.2, native SQLite 3.53.4, SQLite Wasm
3.55.0-build1, and the local `data/happy-trails-index.sqlite` (419 MB,
schema 18, 408,190 tracks, 26,109 visible albums / 33,497 album rows).

## Scripts

| Script | Assumption validated | Command |
| --- | --- | --- |
| [`vocab-benchmark.mjs`](vocab-benchmark.mjs) | Vocabulary size/build cost from the real index; length/min-length/distance parameter sweep; length-bucketed OSA candidate lookup latency and quality; SQLite vocabulary table size/cost; expanded FTS5 query counts/latency; phrase-combination expansion. | `node --import tsx scripts/prototypes/fuzzy-search/vocab-benchmark.mjs` |
| [`delete-index.mjs`](delete-index.mjs) | A SymSpell-style one-character deletion-neighborhood index speeds max-distance-1 lookup from tens of ms to sub-ms with exact candidate-set equality, at the cost of build time and memory. | `node --import tsx scripts/prototypes/fuzzy-search/delete-index.mjs` |
| [`trigram-candidates.mjs`](trigram-candidates.mjs) | Whether the existing FTS5 trigram index can serve as a candidate generator: row counts, capped fetching/extraction latency, short-token coverage, and track-index scaling. | `node --import tsx scripts/prototypes/fuzzy-search/trigram-candidates.mjs` |
| [`sqlite-capabilities.mjs`](sqlite-capabilities.mjs) | Built-in fuzzy functions/modules, FTS5 `fts5vocab` terms under `trigram`, extension-loading behavior, and SQLite Wasm compile options/extension support. | `node --import tsx scripts/prototypes/fuzzy-search/sqlite-capabilities.mjs` |
| [`fuzzy-common.mjs`](fuzzy-common.mjs) | Shared helpers (OSA/damerau distance with cutoff, vocabulary loader, length-bucketed scan, FTS phrase/OR helpers); not run directly. | imported by the scripts above |

## Observed results: `vocab-benchmark.mjs`

### Vocabulary build and storage

- Album vocabulary (`albums.search_text`): 33,497 rows, 1,030,640 token
  occurrences, 73,731 distinct, ~220 ms.
- Track vocabulary (4 `tracks.search_*` columns): 408,190 rows, 5,650,955
  occurrences, +81,307 new distinct, ~1.55 s.
- Combined vocabulary: **155,038 distinct tokens**, 1,087,302 characters,
  build ~1.8 s.
- Storing it as `search_vocab(token TEXT PRIMARY KEY, hits INTEGER) STRICT,
  WITHOUT ROWID` on disk: **2.3 MB**, 233 ms to insert 155k rows, 141–157 ms to
  reload.

### Parameter sweep (top-5 candidates)

| Config | minLen | Evaluated | Skipped | Top-1 | Top-5 | Median | p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| fixed-1 | 4 | 12 | 1 (`rod`) | 9 | 11 | 46 ms | 60 ms |
| length-scaled | 4 | 12 | 1 (`rod`) | 10 | 12 | 69 ms | 88 ms |
| length-scaled | 3 | 13 | 0 | 10 | 13 | 64 ms | 89 ms |
| fixed-2 | 4 | 12 | 1 (`rod`) | 10 | 12 | 77 ms | 85 ms |

Findings:

- Length-scaled (`4–6 chars -> 1 edit`, `7+ -> 2 edits`) recovers
  `mettalica -> metallica` (distance 2) and transpositions such as
  `beatels -> beatles`; fixed-1 misses them.
- `davs` ranks `dave` above `davis` by frequency, so top-1 is not always the
  intended name; top-5 recovers it.
- `rod -> road` requires minLength 3; at minLength 4 the token is skipped.
  Short tokens are noisy: `rod` also proposes `red`, `roy`, `god`, and `the`
  proposes `she`, `they`; caps/min-length are needed.
- Candidate ranking puts exact tokens first (`zepelin` before `zeppelin`) and
  frequency often outranks a weaker edit-distance candidate (`dave` before
  `davis`, `red` before `road` for `rod`), so phrase expansion may need
  top-3+ per token or distance-priority selection.

### Expanded FTS5 queries against the real index

| Query | Lookup | Terms | Expanded result | Exact corrected result |
| --- | ---: | ---: | --- | --- |
| `album:beatls` | 49–59 ms (k=1) | 3 | 547 visible albums, 3–4 ms | `"beatles"`: 445 albums, 1.3–1.5 ms |
| `artist:beatls` | 47–57 ms (k=1) | 3 | 138 visible albums, 2.6–3.1 ms | `"beatles"`: 66 albums, 1.2–1.3 ms |
| `track:togeter` | 80–92 ms (k=2) | 5 / 17 | 884 / 895 tracks, 6.5–17 ms | `"together"`: 861 tracks, 3.3 ms |

- Expanded FTS OR queries remain cheap (single-digit to ~17 ms) compared
  with the vocabulary scan (~50–90 ms per token); the scan dominates
  fallback latency on native Node.
- Phrase expansion (3 candidates per token, cartesian product = 9 phrases):
  - `"abbey roaad"` -> 31 visible albums in ~5 ms, includes `Abbey Road`.
  - `"abbey rod"` with minLength 3 -> 31 visible albums in ~6 ms; with
    minLength 4 it is skipped because `rod` is below the minimum. With only 2
    candidates per token, `road` was missed for `rod` (`rod` and `red` ranked
    ahead by frequency), so the phrase cap affects recall.
  - Candidate products grow exponentially; the same cap/guardrail is needed
    in production.

## Observed results: `delete-index.mjs`

- One-deletion index: 990,049 keys, 1,208,294 token references, build ~886 ms,
  **+238 MB heap** on top of the vocabulary.
- For variants (`beatels` transposition, `davs`, `rod`, etc.) the candidate
  set matched the length-bucketed scan **exactly** at max distance 1.
- Lookup dropped from 7–73 ms (scan) to **0.0–0.2 ms** per token.
- One-deletion neighborhoods can also find some distance-2 pairs
  (`mettalica -> metallica`) when verified at distance 2, but they are not
  complete for distance 2.
- The ~238 MB memory cost is large relative to the server's ~75 MB steady
  RSS and would need lazy/LRU caching or a different index if tens-of-ms scans
  are not acceptable. The full scan needs no extra structure.

## Observed results: `trigram-candidates.mjs`

Album index, sample cap 2,000 fetched rows per token:

| Token | Shared trigrams | Total album matches | Fetched | Scan time | Top-5 contains expected? |
| --- | ---: | ---: | ---: | ---: | --- |
| `beatls` | 3/4 | 7,951 | 2,000 | 34 ms | yes (`beatles`) |
| `roaad` | 1/3 | 518 | 518 | 13 ms | yes (`road`) |
| `davs` | 1/2 | 1,807 | 1,807 | 38 ms | yes (`davis`) |
| `coltrne` | 3/5 | 3,429 | 2,000 | 51 ms | yes (`coltrane`) |
| `floid` | 1/3 | 826 | 826 | 17 ms | yes (`floyd`) |
| `togeter` | 3/5 | 7,903 | 2,000 | 35 ms | yes (`together`) |
| `mozaart` | 3/5 | 8,512 | 2,000 | 49 ms | yes (`mozart`) |
| `radiohed` | 5/6 | 2,971 | 2,000 | 43 ms | yes (`radiohead`) |
| `zepelin` | 4/5 | 6,134 | 2,000 | 37 ms | yes (`zeppelin`) |
| `mettalica` | 4/7 | 8,488 | 2,000 | 29 ms | yes (`metallica`) |
| `rod` | **0/1** | 835 | 835 | 14 ms | **no** (`road` absent) |

Track index scale: `beatls` matched 42,998 tracks, `togeter` 77,652, `rod`
4,061, `mettalica` 57,858; fetching 2,000 rows took ~10 ms of scan time after
a 0.2–5 ms count. In this sample `together` appeared only 17 times and
`metallica` 9 times — sampling 2,000 of 77k rows is not reliable recall.

Conclusions:

- Trigram retrieval is fast to query but returns large row sets (thousands of
  albums, tens of thousands of tracks) and requires arbitrary sampling unless
  all rows are scanned. It is not a reliable candidate generator by itself.
- `rod -> road` shares **zero** trigrams, so the trigram index cannot propose
  `road` for `rod` at all (even though `road` appears in the top-5 of the
  capped track sample by coincidence of other matched rows).
- A word-token vocabulary is the more predictable candidate source.

## Observed results: `sqlite-capabilities.mjs`

- Native `node:sqlite` SQLite 3.53.4 compile options include `ENABLE_FTS5`,
  `ENABLE_RTREE`, `ENABLE_FTS3`; **no fuzzy functions/modules**, no
  `spellfix1`. `SELECT levenshtein('kitten','sitting')` fails with
  `no such function: levenshtein`.
- `fts5vocab` exists, but for `tokenize='trigram'` its terms for `"beatles"`
  are `atl, bea, eat, les, tle` — trigrams, not words.
- `loadExtension()` is rejected by default (`extension loading is not
  allowed`); it can be enabled only when the database is created with
  `{ allowExtension: true }` and needs a compiled extension file (not
  bundled).
- SQLite Wasm 3.55.0 has `ENABLE_FTS5`/`ENABLE_RTREE` and works with trigram
  `MATCH`, but its compile options include **`OMIT_LOAD_EXTENSION`** and it
  has no fuzzy functions. `spellfix1` is therefore unavailable in the planned
  offline browser worker without a separate custom WASM build.

## Caveats

- These are native Node read-only benchmarks, not browser WASM timings.
  Browser SQLite Wasm is ~20–150× slower on some full-scan/FTS work (see
  [`../offline-mode/README.md`](../offline-mode/README.md)); vocabulary
  loading/query latency in the worker still needs a separate browser test.
- Vocabulary tokens are raw whitespace-split folded columns; frequency counts
  are raw occurrences, not distinct-document counts, and UTF-16 lengths were
  used for bucketing. Production should decide document weighting and
  handling of non-BMP characters.
- Vocabulary build time (~1.8 s) and table size (~2.3 MB) are measured on a
  warm cache; differential reindexing would need to maintain or rebuild this
  table.
- FTS expansion tests use simple single-field queries and phrase products;
  boolean (`AND`/`OR`/`NOT`) integration and album-dialog matching were not
  prototyped.

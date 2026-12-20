# Fuzzy search

Status: **Proposed** (planning only; no implementation yet).

## Goal

When an exact search returns fewer results than a configurable threshold, run a
second, approximate ("fuzzy") search and show the recovered matches. Exact
search stays the primary path and its behavior must not change when enough
exact results are found.

The feature should:

- tolerate spelling mistakes, missing/extra letters, and adjacent-letter
  transpositions in free-text searches (for example
  `album:beatls`, `artist:beatls`, `abbey rod`, `track:come togeter`);
- reuse the existing query grammar (`album:`, `artist:`, `track:`, `composer:`,
  `source:`, `all:`, `AND`/`OR`/`NOT(...)`, parentheses);
- keep categorical filters (`genre:`, `region:`, `serie:`) exact;
- preserve pagination, sorting, Search history, share links, Play all, album
  dialog matching, Artists and Pins consistency;
- work without native SQLite extensions so the same logic can run in the
  browser SQLite WASM/OPFS worker planned for offline mode;
- be bounded in time and expansion size on a ~410k-track library.

Out of scope for the first plan:

- Semantic/embedding search, natural-language question answering, or
  cross-lingual search.
- Phonetic matching, stemming, and synonym expansion (candidate for later
  tuning, not required for typo tolerance).
- Changing the exact match semantics for queries that already return at least
  the threshold.
- Alias resolution itself; see [artist-aliases.md](artist-aliases.md). Fuzzy
  matching and alias expansion should compose, not duplicate each other.

## How search works today

- [`src/server/searchQuery.ts`](../../src/server/searchQuery.ts) parses the
  top search bar into an AST of `term`, `and`, `or`, and `not` nodes.
- Values are folded with `foldAlnum()` from
  [`src/shared/text.ts`](../../src/shared/text.ts), then matched as literal
  substrings/phrases against the folded `search_*` columns.
- Album search builds a shared SQL predicate in `buildAlbumFilter()`
  ([`src/server/sqlite.ts`](../../src/server/sqlite.ts#L686)). That predicate is
  reused by album listing, Artists, album-mode Play all, Pins filtering
  (`albumMatchesQuery`), and album matching in the UI.
- Track search has its own SQL builder in `queryTracks()`
  ([`src/server/sqlite.ts`](../../src/server/sqlite.ts#L1886)).
- `album_search` and `track_search` are FTS5 external-content tables using the
  `trigram` tokenizer. Terms of at least three folded characters become FTS5
  phrases; shorter terms use `instr()` scans. Plain keyword lists are treated
  as one quoted phrase by the parser.
- Album-dialog track filtering uses the JavaScript `createTrackMatcher()` in
  [`src/server/trackSearch.ts`](../../src/server/trackSearch.ts), not the
  SQLite index, so it must receive the same fuzzy semantics separately.
- Counts are already computed by the album and track query endpoints. That
  makes the first exact total available before deciding whether a second fuzzy
  pass is needed. Ordering is currently by the selected sort (`added`,
  `released`, `artist`, `album`, `random`), not by relevance.
- The server runs on Node 24 with built-in `node:sqlite` (SQLite 3.53.4 in the
  current environment). The offline proposal adds SQLite WASM in a browser
  worker; see [offline-mode.md](offline-mode.md).

## SQLite fuzzy-matching capabilities

### Native SQLite / FTS5

SQLite has **no built-in fuzzy matching function** (no built-in
`levenshtein()`, `damerau_levenshtein()`, or fuzzy FTS operator). What is
available natively:

- `LIKE`, `GLOB`, and `instr()` for exact patterns/substrings; no edit distance.
- FTS5 tokenizers: `unicode61`, `ascii`, `porter` (English stemming), and
  `trigram`. `trigram` supports substring matching and `LIKE`/`GLOB`
  optimization, but still requires the exact three-character sequence in the
  target text; a typo breaks the match. `unicode61` supports prefix queries
  (`term*`) and phrases, not typo matching.
- FTS5 ranking/auxiliary functions such as `bm25()`, `highlight()`, and
  `snippet()`. `fts5vocab` can expose the terms in an FTS5 index, but with the
  current `trigram` tokenizer those terms are trigrams, not whole words.
- Loadable extensions can add functionality. `node:sqlite` can load an
  extension when the database is created with `{ allowExtension: true }` and
  `loadExtension()` is called. No SQLite extension is bundled by Happy Trails,
  and the browser WASM package used by the offline prototype does not ship
  fuzzy extensions.

### Official extension: `spellfix1`

`spellfix1` is a virtual-table extension shipped in the SQLite source tree
(`ext/misc/spellfix.c`), not part of core SQLite and not compiled into the
default Node or browser WASM builds. It is designed for spelling correction
against a vocabulary and provides:

- a virtual table with `word`, `rank`, `distance`, `langid`, `score`,
  `matchlen`, and `phonehash` columns;
- `MATCH` queries against a vocabulary, including prefix `*` patterns;
- query controls such as `top=N` (default 20 results), `scope=N` (search
  breadth versus speed, capped at 4), `langid=N`, and `soundslike` entries for
  phonetic/alternative spellings;
- Wagner/Levenshtein edit distance and an optional weighted Unicode edit
  distance (`editdist3`) configured through an `edit_cost_table=TABLE`
  argument, plus `spellfix1_editdist(X, Y)` and
  `spellfix1_phonehash(X)` helper functions.

It is a good fit for "suggest a corrected word from a dictionary", but not a
drop-in full-text search feature: the app would still have to populate and
maintain its vocabulary, map suggested words back to search fields/rows, and
combine candidates with the boolean query grammar. It would also require
shipping a compiled extension in the Node Alpine runtime and would not be
available in the planned browser SQLite WASM offline worker without a separate
WASM build. For those reasons it is documented as an alternative below, not the
recommended first choice.

### Application-level matching

Because the app already folds text consistently and can register custom SQLite
functions, an edit-distance / similarity implementation can live in
TypeScript and be shared by the server and a browser worker. That still needs
a bounded candidate generator: running a JS similarity function over every
album or track row would be too slow, especially in SQLite WASM (the offline
prototype measured WASM queries 20–150× slower than native on the 410k-track
index).

### Candidate-generation options

1. **Vocabulary table + TypeScript edit distance (recommended for the first
   prototype).**
   - Build a small `search_vocab` table of distinct folded tokens (optionally
     per-field or with occurrence counts) alongside the existing search index.
   - For each query token, find dictionary tokens within the allowed edit
     distance, rank them by distance/frequency, and expand the query into
     exact FTS5 phrases (for example `album:"beatles" OR album:"beatle"`),
     still evaluated by the normal FTS5 index.
   - No native extension; the same table and algorithm work in Node and in
     SQLite WASM/OPFS.
   - Adds index build work and a schema bump; differential reindexing must
     maintain or rebuild the vocabulary table.
2. **Trigram candidate retrieval + TypeScript rescoring.**
   - Use the existing `trigram` FTS index to find rows sharing character
     trigrams with the query, then score candidate tokens/text in TypeScript.
   - No vocabulary table/schema change, but weak for short words whose trigrams
     do not overlap (for example `rod` → `road`), and broad OR queries can be
     expensive. Best as a supplement or fallback when a vocabulary table is
     not acceptable.
3. **Official `spellfix1` extension.**
   - Least custom edit-distance code and a ready-made vocabulary search, but
     the deployment/offline costs above make it unattractive for Happy Trails
     unless offline/WASM support is dropped or a WASM extension build is
     committed to.
4. **Custom SQL function (`db.function`) scanning rows or vocabulary.**
   - Easy to register in `node:sqlite` (the existing `random_rank` function is
     registered the same way), but a full scan of hundreds of thousands of
     rows is too slow and does not solve candidate generation. Only viable as
     an internal lookup helper over a small vocabulary/candidate set.

Recommendation: prototype option 1, benchmark it against option 2 on the real
index, and keep `spellfix1` as a documented fallback only.

## What "fuzzy" should mean here

Exact search currently treats plain keywords as a contiguous phrase.
"Fuzzy" needs a precise definition so results are predictable:

- Folding stays the same (`foldAlnum`): case, accents, ligatures, and
  punctuation are already normalized before matching.
- A fuzzy-eligible text term is split into folded tokens. Each token is
  approximate-matched to indexed tokens within an edit-distance/similarity
  limit. For a multi-token phrase, decide whether to require all token matches
  in order/proximity or simply all tokens in the same field (see decisions
  below). A token-level match is the simpler first implementation.
- Exact text terms that already match are not expanded; only text terms with no
  exact match are relaxed. This avoids turning a mostly-correct query into a
  broad approximate search.
- Categorical terms (`genre:`, `region:`, `serie:`, with aliases) remain exact
  mapping-table lookups. Fuzzy matching of facet names can be a later,
  separate enhancement if desired.
- Boolean structure is preserved. `NOT(...)` needs an explicit policy because
  expanding a negated term changes what is excluded.
- Field scope is preserved: `album:`, `artist:`, `track:`, `source:`,
  `composer:`, and bare `all` match the same fields as their exact
  counterparts. In Albums mode the returned units are albums; in Tracks mode
  they are tracks.

Examples once the feature exists:

| Query | Exact match | Fuzzy fallback |
| --- | --- | --- |
| `album:beatls` | no album with that literal substring | albums with album title token `beatles` |
| `artist:beatls` | none | albums/tracks by `The Beatles` |
| `abbey rod` | none | `Abbey Road` |
| `track:come togeter` | none | `Come Together` |
| `genre:jaz` | none (categorical exact) | stays exact in Phase 1; no fuzzy facet expansion |
| `album:road` | many albums (literal substring) | fuzzy pass not run |

## Parameter controls

There are two layers of controls: product/query parameters in Happy Trails,
and `spellfix1`-specific controls if that extension is ever chosen.

### Happy Trails fuzzy parameters

| Control | Meaning | Suggested starting point / range |
| --- | --- | --- |
| Trigger threshold (`FUZZY_SEARCH_THRESHOLD`) | Run the fuzzy pass only when the exact result total is below this value. Define clearly whether `1` means "only when exact result is 0", or whether `N` also triggers on a few exact results. | Start with "only when exact total is 0"; make it configurable and test `N = 3`/`5` for a few-results mode. |
| Trigger scope | Whether the threshold is evaluated on the endpoint's own total (albums, tracks, artists, pins) or on a shared underlying album/track exact total; and whether `all`/field terms / boolean composition are considered. | Evaluate on the mode's exact total; resolve once per query for Albums/Artists/Pins sharing the album filter. |
| Minimum query length / token length | Skip fuzzy matching for empty, single-character, or very short terms where edit distance produces too much noise. | Prototype showed min 3 is needed for 3-letter tokens (`rod` → `road`) but adds noisy candidates (`the` → `she`, `and` → `band`); min 4 is cleaner but skips those tokens. Make configurable; start with 4 or 3 with stricter caps/ranking. |
| Distance metric | Levenshtein, Damerau-Levenshtein, or optimal string alignment (adjacent transposition counts as one edit); optional trigram similarity score. | Damerau-Levenshtein/OSA (handles `teh` → `the`, `beatls` → `beatles`). |
| Maximum edit distance | Absolute cap on edits per query token, often scaled by token length. | Length 4–6 → 1; length 7–10 → 2; length >10 → 2 (hard cap 2). |
| Weighted edit costs | Optional costs for insertion, deletion, substitution, and transposition; can make common typo classes cheaper or penalize first-character errors. | Start with unit costs (1/1/1/1); add weights only if quality requires it. |
| Similarity threshold | Normalized cutoff such as `distance / max(lengths) <= 0.33`, or Dice/Jaccard threshold if trigram scoring is used. | Equivalent to the length-scaled edit limit above; keep a hard similarity floor. |
| Tokenization / phrase mode | Match each query token independently (`AND` tokens in the same field), require phrase order/proximity, or approximate the whole phrase. | Token-level in Phase 1; preserve phrase behavior for exact hits; add proximity/order filtering if false positives are noisy. |
| Field scope | Which fields are fuzzy-eligible (`all`, `album`, `artist`, `track`, `source`, `composer`) versus exact (`genre`, `region`, `serie`). | All text fields fuzzy; categorical fields exact. |
| Expansion strategy | Whether to expand every eligible term or only unmatched terms; how many candidate dictionary tokens per term; whether to include the original token. | Expand unmatched text terms only; top 5–10 candidates per term (top 3+ per token for phrase products); cap 24–32 expanded terms/phrases per query. |
| Candidate cap / time budget | Maximum vocabulary or row candidates examined and a query-level budget so a bad query cannot stall the server. | Cap candidate tokens and total expansions; fail closed to exact results if the budget is exceeded. |
| Result policy | If exact total is 0, show fuzzy results; if `0 < exact < T`, choose whether to union exact + fuzzy (deduplicated), replace with fuzzy only, or show only exact. | Exact hits are never discarded; start with exact-0 fallback, then union for "few results". |
| Ranking | Keep the user-selected sort (`added`/`released`/`artist`/`album`/`random`) or switch/append a relevance sort based on fuzzy score. | Keep the current sort first for consistency; expose score only if relevance ordering is added later. |
| User control / UI indicator | Banner or chip ("No exact matches — showing approximate results") and an "Exact only" opt-out. | Show banner when fuzzy is used; add a transient `fuzzy=0` request option without changing canonical share URLs. |
| Index / build impact | Whether a vocabulary table or word-token index is added, and whether changing the parameter requires a rebuild. | Query-time limits do not require a rebuild; adding vocabulary data requires `SCHEMA_VERSION`/build-signature handling. |
| Scope across surfaces | Albums, Tracks, Artists, Pins, Playlists, album dialog track matcher, Play all/queue refills. | Start with Albums + Tracks + Artists (shared filter); wire album dialog and Play all in the same change; defer Pins/Playlists decisions. |

`spellfix1`, if used, adds its own controls: `top` (default 20), `scope`
(1–4), `langid`, `edit_cost_table` (weighted `editdist3` costs), `soundslike`
spelling alternatives, and the reported `distance`/`score`/`matchlen` columns.

## Proposed implementation plan

### Phase 0 — prototype and benchmark

Prototype scripts now live in
[`scripts/prototypes/fuzzy-search/`](../../scripts/prototypes/fuzzy-search/README.md)
(see that README for commands and full results). They build a vocabulary from
the existing album/track search columns, sweep length/min-length/distance
parameters, compare the scan with a deletion-neighborhood index and the
existing trigram index, measure expanded FTS5 queries, and probe `node:sqlite`
and SQLite Wasm capabilities. Remaining before coding: a browser SQLite Wasm
benchmark of vocabulary loading/candidate lookup and validation of boolean/AST
integration.

### Phase 1 — core fuzzy fallback

1. Add a shared, dependency-free fuzzy core (folding already exists in
   `src/shared/text.ts`; edit distance/similarity and token ranking should be
   testable in Node and browser builds).
2. If option 1 is chosen, add the vocabulary table during index build, bump
   `SCHEMA_VERSION`, and update the build signature/rebuild path. Plan for
   incremental maintenance under [differential
   reindexing](differential-reindexing.md), or rebuild the vocabulary with the
   index at first.
3. Refactor query resolution so exact and fuzzy decisions are made once for a
   query and shared by album listing, Artists, album-mode Play all, album
   match checks, and track listing. This avoids the same query behaving
   differently across tabs or Play all refills.
4. Run exact search first; if its total is below the configured threshold and
   there are fuzzy-eligible terms, generate bounded candidate expansions,
   rebuild the existing filter AST leaf-by-leaf, and execute the fuzzy query.
5. Extend API responses with non-breaking metadata: whether fuzzy was applied,
   the exact total before fallback, and (optionally in diagnostics) the
   expanded terms. Keep the request `q` unchanged. Add a `fuzzy=0`/explicit
   option if the UI needs to force exact-only results. Pagination and Play all
   must use the same resolution; resolve per request or carry the resolved
   expansion in queue descriptors so page 2/refills cannot drift.
6. Apply the same fuzzy token matcher to the album-dialog JavaScript track
   matcher (`createTrackMatcher`), or pass the resolved fuzzy terms to it, so
   opening an album from a fuzzy result still marks its matching tracks.
7. Add the UI indicator/summary and exact-only opt-out; keep the query text in
   the search box and Search history unchanged. Canonical share URLs should
   not include a transient fuzzy switch unless explicitly requested. Update
   empty-state messaging for "no exact or approximate matches".
8. Tests:
   - unit tests for edit distance, token splitting, length limits, candidate
     ranking, and exact+fuzzy composition;
   - fixture/API tests for typos in album, artist, track, composer, and bare
     searches; fielded and boolean queries; categorical fields staying exact;
     threshold behavior; pagination; Artists; Pins; Play all; album-dialog
     matches;
   - UI tests for the fuzzy indicator, empty states, opt-out, and existing
     exact-search regression coverage;
   - performance checks on the 410k-track index (server and, if available,
     SQLite WASM).

### Phase 2 — extensions and tuning

- Pins and Playlists integration; Pins currently filter via album matching and
  Playlists query filtering is a separate planned feature
  ([playlist-query.md](playlist-query.md)).
- Fuzzy matching of facet names (genre/region/series) if useful, separate from
  exact facet counts.
- Relevance ordering when fuzzy is active, or mixed exact-first ranking.
- Configurable environment settings for thresholds/distance/candidate caps,
  plus search-help documentation of approximate matching.
- Optimizations based on prototype data (caching resolutions per
  `libraryVersion`, vocabulary delta updates during differential reindexing).

## Prototype findings

Observed on 2026-12-20 with the local schema-18 index (408,190 tracks, 26,109
visible albums); details and scripts are under
[`scripts/prototypes/fuzzy-search/`](../../scripts/prototypes/fuzzy-search/README.md).

- **Vocabulary is practical.** Album + track text columns yield 155,038
  distinct folded tokens (1.09M chars); building it in JS took ~1.8 s. A
  `search_vocab` table is only ~2.3 MB and inserts in ~230 ms. Candidate scan
  with length buckets and length-scaled OSA took ~20–90 ms per query token
  in native Node; expanded FTS5 OR/AND queries over the real trigram index
  took ~3–17 ms.
- **Length-scaled distance works better than fixed 1.** Length-scaled
  (4–6 chars → 1 edit, 7+ → 2 edits) with top-5 recovered all 12
  long-token typo cases, including `mettalica` → `metallica` (distance 2) and
  the transposition `beatels` → `beatles`; fixed distance 1 missed distance-2
  cases. Frequency ranking can put another word first (`dave` before `davis`
  for `davs`), so top-5 (not just top-1) matters.
- **Short tokens are a tradeoff.** `rod` → `road` requires min token length
  3 (at 4 the token is skipped), but 3-letter tokens produce noisy candidates
  (`rod` → `red`, `roy`, `god`; `the` → `she`, `they`). For phrase expansion
  with 3 candidates per token, top-3 was needed to include `road` for
  `abbey rod`; frequency ranking placed exact `rod` and `red` ahead of it.
  Phrase products are cartesian and need a cap.
- **A deletion-neighborhood index is fast but memory-heavy.** One-character
  deletion keys made max-distance-1 lookup sub-millisecond (0.0–0.2 ms) with
  an exact candidate-set match to the scan for test cases, but cost ~886 ms
  to build and +238 MB heap (990,049 keys) — too much for steady server RSS
  without lazy/LRU caching. The simple scan needs no extra structure.
- **Existing trigram FTS is a poor standalone candidate generator.** For
  `beatls`, 3,429–8,512 albums and 42,998–77,652 tracks matched trigram OR
  queries; fetching a capped 2,000 rows took ~10 ms of track scan, but recall
  depends on the sample (e.g. `together` appeared only 17 times in the
  sampled track rows). `rod` and `road` share zero trigrams, so the trigram
  index cannot propose `road` for `rod`.
- **No native/fuzzy extension path.** Native SQLite 3.53.4 has no fuzzy
  functions or `spellfix1`; default `loadExtension()` is disabled, and
  SQLite Wasm 3.55.0 is compiled with `OMIT_LOAD_EXTENSION` and has no fuzzy
  functions (trigram FTS5 works). This confirms the vocabulary + TypeScript
  choice for server and offline worker; SQLite Wasm performance for that
  path still needs a browser benchmark.

## Corner cases and risks

- **Short tokens and noisy corrections:** three-character tokens have many
  near neighbours; require a minimum length and distance cap. `rod` → `road`
  has no shared trigram, so pure trigram candidate retrieval is weak there.
- **Boolean queries:** OR can multiply candidate expansions; NOT can invert
  meaning. Prefer expanding only unmatched positive text leaves; explicitly
  decide whether terms inside `NOT(...)` are left exact.
- **Phrase semantics:** exact bare keywords are a contiguous phrase. Token
  fuzzy matching may match tokens that are scattered in the field. Add
  proximity/order checks or phrase-level scoring if this produces too many
  irrelevant matches.
- **Exact matches below a non-zero threshold:** do not hide real exact hits;
  union/dedupe them with fuzzy results and make ordering explicit.
- **Cross-surface consistency:** `buildAlbumFilter` is shared by Albums,
  Artists, album Play all, Pins, and album matching; Tracks and the album
  dialog use separate query/matcher code. All must use the same resolution or
  the same query will disagree between tabs, dialogs, and playback.
- **Pagination/refresh:** the exact total can change if the library rebuilds
  between pages. Cache a resolution keyed by query + `libraryVersion` if
  needed; keep Play all's descriptor self-consistent.
- **Offline mode:** SQLite WASM is much slower than native; avoid extensions
  and full scans, cache vocabulary/candidates, and benchmark the worker path.
- **Aliases:** alias expansion into folded columns happens at index time;
  fuzzy matches the expanded text. Phase 2 query-time alias resolution must
  compose with fuzzy expansion without generating duplicate searches.
- **Differential reindexing:** a vocabulary table becomes index state that
  must be updated or rebuilt when source rows change.
- **Safety limits:** `MAX_SEARCH_LENGTH` already caps input; bound expansion
  count and runtime, preserve bound SQL parameters, and handle control
  characters as the existing search code does.

## Decisions needed before coding

1. **Threshold semantics:** trigger fuzzy only when exact results are zero, or
   also when exact results are below a non-zero threshold? If non-zero, should
   exact hits stay in the results alongside fuzzy extras (recommended: exact
   never disappears), or be replaced?
2. **First-release scope:** Albums + Tracks + Artists + album dialog + Play
   all, or limit to Albums first? Should Pins and future Playlists be included
   in this pass?
3. **Candidate engine:** approve a prototype of the vocabulary +
   TypeScript-Damerau-Levenshtein approach (recommended for offline support),
   or prefer the SQL-native `spellfix1` extension despite its deployment and
   WASM costs?
4. **Fuzzy semantics:** token-level matching with all tokens required in the
   same field, or strict phrase order/proximity? Leave categorical
   `genre:`/`region:`/`serie:` exact in Phase 1 (recommended)?
5. **Ranking and UI:** keep the currently selected sort for fuzzy results or
   introduce relevance ordering? Is an always-on indicator plus an "Exact
   only" opt-out sufficient, or should fuzzy be opt-in?
6. **Configuration:** fixed sensible defaults, or environment-tunable
   threshold/distance/min-length/candidate caps? Which defaults should apply
   (`T = 0`/zero-exact, minimum token length, max edit distance 1 vs 2)?

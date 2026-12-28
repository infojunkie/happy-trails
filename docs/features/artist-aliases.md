# Artist and composer aliases

Status: **Proposed** — planning only; no implementation yet.

## Goal

Support name aliases for **both artists and composers** from a single shared,
role-neutral entity dictionary, modelled on Discogs artist aliases and name
variations:

- Searching for `artist:"Tom Jobim"` finds performer credits tagged
  `Antonio Carlos Jobim` (and vice versa).
- Searching for `composer:"Tom Jobim"` finds composer credits tagged
  `Antonio Carlos Jobim` or `A.C. Jobim` (and vice versa).
- An entity is the same whether it appears in an artist tag, album-artist tag,
  or composer tag; role is an attribute of the credit, not of the entity.

Decisions for this phase:

- One shared alias file, `ARTIST_ALIASES_FILE`, is used by both roles.
  Composer aliases are not maintained separately.
- Search fields stay **role-specific**: `artist:` matches artist credits only
  and `composer:` matches composer credits only. Bare/`all` searches continue
  to match both roles.
- No composer-specific view, composer facet, or canonical entity grouping is
  planned for this phase. No per-track composer keys are stored.
- Aliases are expanded into the existing folded search columns at index build
  time, plus the request-time track dialog matcher. No new SQLite tables or
  columns are required beyond the content change and `SCHEMA_VERSION` bump.
- Display names on cards, dialogs, and track rows remain the tags stored in
  the library.

Phase 2, which replaces folded expansion with stored entity keys and
query-time resolution, is planned separately in the Phase 2 section below. It
is not part of this phase's implementation.

## How artist and composer search works today

### Artists

- [`src/server/artists.ts`](../../src/server/artists.ts) splits raw artist tag
  values into individual display names (allowlist-aware).
- Albums store the folded raw/display/track artists in `albums.search_artist`
  and also fold them into `albums.search_text`
  ([`src/server/sqlite.ts`](../../src/server/sqlite.ts)).
- Tracks store `tracks.search_artist` from the track artist and album artist
  ([`src/server/sqlite.ts`](../../src/server/sqlite.ts)).
- `artist:"..."` matches `search_artist`.
- A **bare** search in Albums mode matches the `all` field, which maps to
  `search_text`, not `search_artist`. Bare track searches use `track_search`,
  which includes `search_artist`.
- The Artists view aggregates `album_artists` by folded artist identity
  (`artist_key`), using a canonical display spelling
  ([`src/server/sqlite.ts`](../../src/server/sqlite.ts)). `albumartist:`
  matches the album-artist text (`search_albumartist`); `albumartist:==`
  matches parsed identities in that table; `artist:` matches `search_artist`
  (including track-level credits).
- Artist pins and smart playlists produce `artist:"Name"` queries, so they
  inherit whatever matches `search_artist`.

### Composers

- [`parseComposers()`](../../src/server/artists.ts) splits raw composer tags
  into individual names. It reuses the artist parsing rules and
  `ARTIST_ALLOWLIST_FILE` protection, then additionally splits on `;` and `/`
  (for example `jacques dutronc/jacques lanzmann`).
- The index does **not** store parsed composer identities:
  - albums store the folded distinct raw composer tag strings in
    `albums.search_composer`;
  - tracks store `foldAlnum(row.composer)` in `tracks.search_composer`;
  - `albums.search_text` includes the raw composer strings, so bare album
    searches match composer tags.
- `composer:"..."` targets `search_composer` in album mode and
  `search_composer` in `track_search` for track mode. Bare track searches
  already include the composer column.
- The track dialog displays parsed composer names (via `parseComposers()` in
  [`src/server/app.ts`](../../src/server/app.ts)), but the server-side
  track matcher ([`src/server/trackSearch.ts`](../../src/server/trackSearch.ts))
  filters dialog tracks using raw `TrackRow.composer` strings and does not
  resolve aliases today.
- There is no `album_composers` mapping table and no composer view or facet.

### Shared parsing configuration

- `ARTIST_ALLOWLIST_FILE` protects names from being split by both
  `parseArtists()` and `parseComposers()`. It is separate from aliases.
- `ARTIST_ALIASES_FILE` (new) decides that different spellings refer to the
  same entity. It is role-neutral and consumed by both roles.

## Minimal design (Phase 1: search-only)

Keep display names and the SQLite schema shape untouched; expand the shared
alias map into the existing folded search columns at index build time.

### 1. Alias data (`ARTIST_ALIASES_FILE`)

One compact, role-neutral file of entity groups generated offline from a
Discogs artists dump, with curated artist/composer additions merged into the
same file:

- each group has a canonical name plus its aliases/name variations; the same
  group applies whether a name is used as an artist or a composer;
- never put the same alias in two groups; flag conflicts and ambiguous names
  for review;
- strip Discogs `(2)` disambiguation suffixes;
- do not merge `<members>`;
- candidate names for scanning the Discogs dump must be collected from both
  library artist tags (parsed with `parseArtists`) and library composer tags
  (parsed with `parseComposers`), so composer-only names are matched against
  Discogs too;
- the exact Discogs fields remain flexible: `<namevariations>` and `<aliases>`
  (transitively merged, since alias entries may reference other entries by id),
  optionally `<realname>`, plus curated entries in the same file;
- curated composer aliases (and any artist aliases not present in Discogs) live
  in the same shared file.

The existing Discogs audit streams the artists dump and parses
`<namevariations>` ([`scripts/lib/artist-allowlist-audit.mjs`](../../scripts/lib/artist-allowlist-audit.mjs),
[`scripts/audit-artist-allowlist.mjs`](../../scripts/audit-artist-allowlist.mjs)).
Extend it or add a sibling script that emits the shared alias file and a review
report. Note that the existing candidate builder targets multi-artist splitting;
alias generation needs a different candidate set (all parsed artist and
composer names) and alias-group output.

The exact file format (line-oriented text vs. JSON) is still open; it should be
reviewable and easy to hand-curate.

### 2. Configuration and rebuild invalidation

- Add an `ARTIST_ALIASES_FILE` setting and parser in
  [`src/server/config.ts`](../../src/server/config.ts), resolving the path like
  the allowlist files.
- Load it at startup into the alias state and watch it for changes like the
  allowlist files ([`src/server/allowlistWatch.ts`](../../src/server/allowlistWatch.ts)):
  - the content hash is checked on each library check;
  - a meaningful edit reloads the resolver, recomputes the build signature, and
    triggers the normal atomic rebuild;
  - whitespace-only edits update the stored hash without rebuilding;
  - a missing/unreadable file warns in `/api/status` (like the allowlist
    warnings) and leaves the resolver empty so names match as today; it is
    retried on later checks.
- Include the alias file contents in `buildConfigPayload()` in
  [`src/server/indexMeta.ts`](../../src/server/indexMeta.ts) so an edit
  invalidates the persisted index even across restarts.
- Bump `SCHEMA_VERSION` because the indexed output changes.
- In Docker, mount the containing directory read-only if live edits should be
  observed across rename-style saves (single-file bind mounts are inode-bound).

### 3. Resolver

Add a small lookup from folded name to all folded names in its group (canonical
plus aliases). Fold keys consistently with the existing search folding
(`foldSearch`/`foldAlnum`):

- a library name that matches any member of a group resolves to the whole
  group's names;
- unmatched names resolve to themselves;
- conflicting entries are rejected/reported at load or generation time;
- the resolver is read-only and shared by index builds and the track matcher;
  no query reads the file from disk.

### 4. Index-time expansion

Apply the shared resolver while building the search columns in
[`src/server/sqlite.ts`](../../src/server/sqlite.ts), deduplicating per row and
leaving raw/display text untouched:

- **Artists** (parsed with `parseArtists`):
  - append folded group names to `albums.search_artist` (for `artist:`
    queries), `tracks.search_artist` (for `artist:` and bare track searches),
    and `albums.search_text` (for bare album searches);
  - expand every parsed individual artist, including track-level and
    multi-artist strings.
- **Composers** (parsed with `parseComposers`):
  - append folded group names to `albums.search_composer` (for `composer:` in
    Albums mode), `tracks.search_composer` (for `composer:` and bare track
    searches), and `albums.search_text` (for bare album searches);
  - expand each parsed composer name individually, both for track-level
    composer tags and for the album's distinct composer values.

Role separation is preserved:

- `artist:` searches only artist-credit columns; `composer:` searches only
  composer-credit columns;
- artist aliases are not added to `search_composer`, and composer aliases are
  not added to `search_artist`;
- bare/`all` searches match both roles because album `search_text` and
  `track_search` already include the composer columns;
- `NOT` follows the same expanded matching as the positive fields.

No changes are needed to the search parser, API, client display, `album_artists`,
sorting/ranks, pins, or smart-playlist translation. A search for
`artist:"Tom Jobim"`, `composer:"A.C. Jobim"`, or bare `Tom Jobim` matches the
same entity across its role columns, while cards and dialogs keep showing the
original tag names.

Folded-only is deliberate for this phase: no per-track composer keys or
`album_composers` mapping table are added. On the current 410k-track index,
composer search text is a small share of the corpus (`tracks.search_composer`
~1.5M chars, `albums.search_composer` ~0.7M chars); artist alias expansion
dominates the index-size and build-time growth, and avoiding extra structured
composer columns keeps this change additive to the existing FTS columns.

### 5. Track dialog matcher parity

[`src/server/trackSearch.ts`](../../src/server/trackSearch.ts) implements the
album-dialog track matcher on raw `TrackRow` fields (`artist`,
`album_artist`, `composer`). It must apply the same shared resolver to its
artist, composer, and `all` fields so dialog filtering agrees with server
search. This is independent of the SQLite search columns and requires access to
the current resolver state.

### 6. Not included in this phase

- No composer-specific view, facet, or `album_composers` mapping table.
- No per-track composer keys or canonical entity identity; the shared entity
  dictionary is not materialized as a table in SQLite.
- No unified `person:`/`credit:` search field; `artist:` and `composer:` remain
  distinct (option 1).

## Phase 2 plan: entity keys and query-time resolution

Phase 2 replaces index-time alias expansion with canonical entity keys stored
alongside each credit and resolved at query time through the same shared
`ARTIST_ALIASES_FILE`. Phase 1 remains a valid standalone implementation;
Phase 2 is the next step when exact entity matching, smaller per-row index
text, or alias edits without full reindexing are worth the schema and
query-layer work.

### Goals

- Store a compact, role-neutral entity key for every parsed artist and
  composer credit on albums and tracks.
- Resolve search terms to entity keys at request time using the shared alias
  dictionary, instead of copying every alias spelling into every track's
  folded search column.
- Keep artists and composers in the same entity vocabulary while preserving
  role-specific `artist:`/`composer:` fields and no duplicated alias data.
- Keep raw-tag display names unless a separate canonical display policy is
  adopted.

### 1. Entity keys and the alias file

- Each `ARTIST_ALIASES_FILE` group carries a **stable entity key** (prefer a
  stable external id such as the Discogs artist id; otherwise a persistent
  generated id). Canonical name, aliases, and name variations are attributes of
  the key; adding or removing spellings does not change the key.
- Ungrouped names get a deterministic fallback key derived from the folded name
  (for example `name:<folded>`), so credits without a Discogs group still have
  an exact key and can be searched exactly.
- The alias file remains the single source of entity groups; query-time
  resolution uses the in-memory resolver built from it, not a duplicate alias
  table in SQLite.
- If group keys or memberships change in a way that invalidates stored keys
  (for example splitting or merging groups), the build signature change
  triggers a rebuild exactly as in Phase 1.

### 2. Schema

- `entities` table: one row per entity key referenced by a credit (including
  fallback keys for unmatched names), with the canonical display name and
  collation rank available for optional grouping/sorting:

  ```sql
  CREATE TABLE entities (
    key       TEXT PRIMARY KEY,   -- stable entity key
    name      TEXT NOT NULL,      -- canonical display name
    name_rank INTEGER NOT NULL
  ) STRICT;
  ```

- **Album mappings:**
  - extend `album_artists` with an entity key column (`entity_key` referencing
    `entities`, or a compact integer surrogate id) while keeping the stored
    display `artist` text, indexed by `(entity_key, album_id)`;
  - add `album_composers(album_id, position, composer, entity_key)` indexed by
    `(entity_key, album_id)` for album-mode `composer:` queries;
  - these mirror current search coverage: album artist keys include the parsed
    effective album artist and distinct parsed track artists (as
    `albums.search_artist` does today); album composer keys include every
    parsed composer name from the album's tracks.
- **Track mappings** for Tracks-mode exact matching:
  - either compact JSON columns on `tracks` (`artist_keys`, `composer_keys`,
    analogous to `genre_keys`/`region_keys`), queried with `json_each`; or
  - a normalized
    `track_entities(track_id, role, position, entity_key)` table (text key or
    integer surrogate id) with `(role, entity_key, track_id)` indexes;
  - the normalized table gives indexed lookups for selective filters; JSON
    columns are simpler and match the existing tag-key pattern but require a
    scan. Choose based on measured query latency on the 410k-track index.
- Folded search columns (`search_artist`, `search_composer`, `search_text`,
  FTS tables) remain for raw free-text/substring matching, but **stop being
  expanded with every alias**. That removes the per-track alias repetition
  from Phase 1 and shrinks the FTS text. Role columns stay separate.
- Bump `SCHEMA_VERSION`; an existing Phase 1 index is rejected at startup and
  rebuilt once, as with any schema change.
- Mapping tables may store a compact integer entity id (foreign key to
  `entities`) instead of the stable text key; compact ids explain the lower
  end of the size estimate below.

### 3. Build

- Parse tags as in Phase 1 (`parseArtists`/`parseComposers`), resolve each
  parsed name through the shared resolver to its entity key, and insert the
  role mappings and track keys.
- Populate `entities` with every referenced key: alias-file groups use their
  canonical name, and unmatched names use the fallback key with their folded
  display name. No alias expansion is written to folded columns.
- `ARTIST_ALIASES_FILE` remains in `buildConfigPayload()` so key-affecting
  edits invalidate the persisted index. (If alias-only edits should ever avoid
  a rebuild, the alternative is to store per-name folded keys and resolve query
  terms to the set of member name keys; see open decisions.)
- Compare index size and build time against Phase 1: per-row search text
  shrinks, while mapping/key rows are added.

### 4. Index size and query-time impact estimate

Measured baseline on the current 407,731-track index (schema 17, ~436 MB on
disk, 412.8 MB summed by `dbstat`):

- Search text: tracks `search_artist` 13.4M chars + `search_composer` 1.5M
  chars; albums `search_artist` 3.4M + `search_composer` 0.7M + `search_text`
  6.6M chars.
- FTS cost: `track_search` data+docsize ~129 MB for 34.1M chars (~3.8 bytes
  per char); `album_search` ~32 MB for 13.4M chars (~2.4 bytes per char).
- Mapping baseline: `album_artists` 37.7k rows / 0.9 MB; `tracks` table
  105.1 MB.

**Phase 1 alias expansion cost (what Phase 2 avoids).** Let `g` be the share of
artist/composer search text that grows because affected names belong to
multi-name alias groups (coverage × extra length). Roughly 23.5M characters of
search text can be affected (track artist+composer 14.9M, album
artist+composer 4.2M, and the artist/composer portion of `albums.search_text`
~4.5M). At ~3.8 bytes/char for tracks and ~2.4 for albums, plus ~1.2
bytes/char of table text, Phase 1 growth is roughly **10 MB per 0.1 of `g`**:
~10 MB at `g = 0.1`, ~25 MB at `g = 0.25`, ~50 MB at `g = 0.5`, ~100 MB at
`g = 1.0`. The actual value depends on the generated alias file; compute it
from its group sizes and library coverage once available.

**Phase 2 storage additions.** Phase 2 removes the Phase 1 expansion from the
folded/FTS columns and adds:

| Piece | Estimate |
| --- | --- |
| `entities` + album mappings (`album_artists.entity_key`, `album_composers`) | ~5–12 MB |
| Per-track keys as compact JSON integer ids on `tracks` | ~8–15 MB (no extra index) |
| Normalized `track_entities` with integer ids + `(role, entity_key, track_id)` index | ~25–40 MB (text keys instead of integer ids: ~50–80 MB) |
| Optional removal of raw `search_artist`/`search_composer` FTS columns | up to ~50–65 MB of FTS data (plus column text) further reduction, but changes bare-substring behavior and needs query-time entity-name matching |

Net effect relative to a **Phase 1 expanded index**: compact tracking (JSON or
integer ids) should usually be smaller by the saved expansion minus ~15–25 MB
of key storage (roughly −35 MB to +15 MB over the scenarios above); a
normalized table with text keys can erase that saving. Relative to **today's
unexpanded index**, Phase 2 is likely +10–25 MB (compact) or +30–50 MB
(normalized), unless raw artist/composer FTS columns are also removed. Exact
numbers require measuring once the alias file exists.

**Query-time impact.**

- Resolver lookups are in-memory map operations (negligible).
- Fielded `artist:`/`composer:` queries against indexed mapping tables
  (`EXISTS` on `(entity_key, album_id)` / `(entity_key, track_id)`) should be
  equal to or faster than today's FTS-trigram queries: roughly the existing
  selective-filter range (~25–50 ms), and short (<3-char) terms no longer need
  `instr` scans.
- If track keys are JSON columns queried with `json_each`, each term scans the
  tracks table (similar to the existing `genre_keys`/`region_keys` filters);
  measure on 410k tracks and prefer the normalized indexed table if broad
  entity filters are common.
- Bare/`all` terms keep the existing FTS branch and add one entity-key branch
  per term using a small in-memory alias-name search cache; overhead is
  expected to be small compared with the existing broad-term FTS cost
  (~220 ms reference) and the existing tag/series branches.
- Build time: removing alias text from FTS saves trigram indexing time; adding
  ~600–800k track key rows and indexes costs roughly 1–3 s, so the net is
  expected to be neutral to faster than a Phase 1 expanded build and only
  modestly slower than today's unexpanded build.

### 5. Query-time resolution and query layer

- The server keeps the shared resolver in memory (loaded from
  `ARTIST_ALIASES_FILE`, reloaded by the existing watch). It exposes:
  - `entityKeyForName(foldedName)` for exact fielded terms, with fallback to
    `name:<foldedName>` for unknown names;
  - `entityKeysForPhrase(foldedPhrase)` returning keys for entities whose any
    name/alias contains the phrase, for bare/substring matching (mirroring the
    existing genre/region/series `SearchName` caches).
- **Fielded `artist:` / `composer:` terms** become exact entity-key lookups
  (like `genre:`/`serie:`):
  - album mode: `EXISTS` against `album_artists` / `album_composers` filtered
    by `entity_key`;
  - tracks mode: exact lookup against track keys (`json_each` or
    `track_entities`);
  - for backward compatibility, a term that is not a known alias can also keep
    the existing raw folded-text substring fallback (`search_artist` /
    `search_composer` / FTS); decide whether fielded terms should be exact-only
    or exact + raw-substring (see open decisions).
- **Bare / `all` terms** keep the existing FTS substring branch on raw folded
  columns and gain an entity branch when the folded phrase matches any alias
  name: materialize the matching entity keys and add `EXISTS` against the role
  mappings (both roles for `all`). This mirrors how track-mode `allTerm`
  already unions tag/series branches and avoids storing expanded alias text per
  row. Boolean composition, quoting, parentheses, and `NOT` work unchanged.
- **Role separation** remains: artist terms use artist mappings, composer terms
  use composer mappings; bare terms use both.
- **Track dialog matcher** (`trackSearch.ts`) uses the same resolver to map
  query terms to keys and compare against the track's resolved keys (plus its
  existing folded-field matching), keeping dialog parity.
- No client/display change is required; `artist:"..."` and `composer:"..."`
  links generated from raw tags resolve through the alias map automatically.

### 6. Optional canonical grouping/display

- If the Artists view should merge aliases, `queryArtists()` can group
  `album_artists` by `entity_key` instead of display `artist`, using the
  `entities` table or resolver for the canonical display name and
  `name_rank`. This remains a separate product decision; no composer view is
  planned.
- Keeping raw display names is otherwise unchanged.

### 7. Alias-file change behavior

- Default: `ARTIST_ALIASES_FILE` stays in the build signature, so any
  meaningful edit triggers a full rebuild and stored entity keys stay in sync.
  Query-time resolution means newly added alias spellings become searchable
  immediately after the resolver reload, even before the rebuild completes.
- Optional optimization (if alias-only edits must avoid rebuilds): store each
  credit's parsed folded name key in addition to (or instead of) the resolved
  entity key, and have query resolution expand the query to all member name
  keys (`IN (...)`). Adding aliases then changes only the resolver, not stored
  keys; group splits/merges still require a rebuild.

### 8. Phase 2 test plan

- Unit: entity-key lookup/fallback, member-name expansion,
  phrase-to-keys matching, and resolver reload behavior.
- Search: Phase 2 returns the same results as Phase 1 for every alias spelling
  and group member in Albums/Tracks, fielded and bare, both roles, multi-name
  tags, boolean/parenthesized queries, and `NOT`; round-trip link queries.
- Exactness: `artist:`/`composer:` matching is exact when entity keys are used
  (no unintended substring matches), and raw fallback behavior matches the
  chosen policy.
- Track matcher parity with server results.
- Key stability: alias additions, group splits/merges, missing file, and
  fallback keys; verify rebuild triggers and that stored keys match the
  expected resolver state.
- Index build/reuse: schema-bump rejection/rebuild; compare index size and
  build time against Phase 1; benchmark selective and broad queries on the
  410k-track index (album and track modes).
- Optional grouping: Artists view entity grouping/display/rank tests if
  enabled.

### 9. Phase 2 open decisions

1. Entity key stability: Discogs ids vs. generated stable ids vs. folded-name
   keys; whether alias-file-only edits should avoid a rebuild (name-key
   storage) or always trigger one.
2. Track key storage: JSON arrays on `tracks` vs. normalized `track_entities`
   table; measure query latency and size.
3. Fielded semantics: exact entity matching only, or exact entity branch plus
   raw folded-text substring fallback.
4. Bare search: query-time alias-name substring cache + mapping branches, or
   retain Phase 1 expanded columns for bare search only.
5. Keep `album_artists` + new `album_composers` vs. one shared album-credit
   table; store display names per mapping or rely on resolver/entities.
6. Whether to add canonical display/grouping for the Artists view, and which
   display-name policy.
7. Whether raw `search_artist`/`search_composer` columns can be narrowed or
   removed once key mappings cover fielded queries (remember bare fallback).

## Corner cases and open decisions

- **Role separation:** `artist:"Tom Jobim"` does not match an album where
  Jobim is credited only as composer, and `composer:"Tom Jobim"` does not match
  an album where he is credited only as performer. Bare searches match both.
- **Ambiguity:** an alias shared by multiple Discogs entries, or a name that is
  one entity's primary name and another's variation. Policy: exact primary
  match wins; ambiguous aliases are withheld for review; the alias file rejects
  a name appearing in multiple groups.
- **Composer parsing:** `parseComposers` splits artist separators plus `;` and
  `/`. Names such as `Bach, J.S.` need `ARTIST_ALLOWLIST_FILE` protection;
  reversed or abbreviated forms not in Discogs may need curated entries in the
  same alias file.
- **Multi-composer tags:** resolve each parsed composer name; track-level and
  album-level expansion are independent, and both must be deduplicated per row.
- **Variation scope:** include all `<namevariations>`/`<aliases>`, or filter
  short/partial variations (`Jobim`, `Tom`) to limit false positives and index
  size? The exact Discogs field list is kept flexible; `<realname>` is optional.
- **Discogs source:** `<aliases>` may need transitive resolution across entries;
  release-credit `anv` values require the releases dump (out of scope).
- **Non-person composer values:** values such as `Traditional`, `Trad.`,
  `Anonymous`, and `Unknown` should be excluded from alias merging.
- **Normalization:** `foldAlnum` removes punctuation but preserves token
  boundaries, so `A.C.` and `A. C.` fold differently. Decide whether a secondary
  punctuation-collapsing key is needed for lookup or whether curated entries
  bridge such variants.
- **Missing/malformed file:** warns and behaves as an empty resolver; a file
  that disappears at runtime keeps the last loaded list until it returns,
  matching the allowlist behavior.
- **Index cost:** every alias adds trigram text to the artist/composer search
  columns; deduplicate and keep generated groups bounded. Composer text is
  currently a small share of the corpus; artist aliases are the larger cost.
- **Indexing vs. query-time expansion:** query-time expansion would avoid
  rebuilds on alias edits but needs parser/boolean/negation handling and keeps
  the alias query in the URL; index-time expansion is simpler and recommended.
- **Curated entries:** hand-maintained aliases and generated Discogs groups
  share one file; decide how regeneration preserves curated edits and resolves
  conflicts.
- **Display and links:** raw tag spellings remain displayed; clicking an
  artist/composer link queries that raw spelling, which matches via the folded
  expansion of every group name.
- **Smart playlists and pins:** they emit `artist:"Name"` / `composer:"Name"`
  and inherit the role-specific matching semantics.

## Suggested phases

1. Shared alias file format + parser/resolver + in-memory alias state +
   `ARTIST_ALIASES_FILE` config/watch + build signature + `SCHEMA_VERSION` bump.
2. Index-time expansion for artist and composer search columns; integrate the
   resolver into `trackSearch.ts`; add search tests for both roles, both modes,
   bare/fielded queries, role separation, multi-name tags, and `NOT`.
3. Discogs alias-generation script: candidate names from both library artists
   and composers, `<namevariations>` + `<aliases>` transitive merge, `(2)`
   suffix stripping, conflict/review report, and curated-entry merging.
4. Phase 2: entity keys and query-time resolution (schema, build, query layer,
   and tests); see the Phase 2 plan above.

## Test plan

- Unit: alias-file parsing (including curated entries and conflicts), resolver
  folding/groups/ties/ambiguity, composer parsing reuse, per-row deduplication.
- Search: album and track rows tagged with one artist alias match `artist:` and
  bare queries for every name in the group; composer rows tagged with one alias
  match `composer:` and bare queries in Albums and Tracks modes; role separation
  (artist vs. composer); multi-artist and multi-composer strings; `NOT`
  behavior; display names and `album_artists` remain unchanged.
- Track matcher: album-dialog track filtering matches server results for both
  artist and composer aliases.
- Index reuse: editing `ARTIST_ALIASES_FILE` changes the build signature and
  triggers a rebuild; whitespace-only edits do not; a missing file warns and
  leaves names unexpanded.
- Script: Discogs `<namevariations>`/`<aliases>` extraction, transitive alias
  resolution, `(2)` suffix stripping, composer candidate coverage, conflict
  reporting, and preservation of curated entries.
- Phase 2-specific tests are listed in the Phase 2 plan above.

## Open questions

1. Alias file format: line-oriented text (like the allowlists) or generated
   JSON? How should curated hand-edited entries coexist with regenerated
   content?
2. Which Discogs fields and variation filters should be applied by default
   (`<namevariations>`, `<aliases>`, `<realname>`; drop one-word/partial
   variations)?
3. How is the generated file distributed: committed to the repository, or
   generated offline and mounted/configured via `ARTIST_ALIASES_FILE`?
4. Conflict policy: automatic primary-name precedence or manual review in the
   alias file; how are ambiguous aliases represented?
5. Should Phase 2 (entity keys + query-time resolution) follow Phase 1
   immediately, or wait until repeated alias text or exact matching makes it
   worthwhile? (See the Phase 2 plan.)
6. Should a secondary normalization key (for example punctuation-collapsing for
   `A.C.` vs. `A. C.`) be added, or handled through curated entries?

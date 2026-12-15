# Artist aliases

Status: **Proposed** (planning only; no implementation yet).

## Goal

Support artist aliases, modelled on Discogs artist name variations and aliases,
so that searching for `Tom Jobim` also finds albums and tracks tagged
`Antonio Carlos Jobim`, and vice versa. Display names on cards, dialogs, and
track rows should remain the tags stored in the library.

## How artist search works today

There is no `artists` table; artist identity is implicit:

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
- The Artists view aggregates `album_artists` by **display name**
  ([`src/server/sqlite.ts`](../../src/server/sqlite.ts)).
- Artist pins and smart playlists produce `artist:"Name"` queries, so they
  inherit whatever matches `search_artist`.

## Minimal design (Phase 1: search-only)

Keep display names untouched and expand an alias map into the existing search
columns at index build time.

### 1. Alias data

Create a compact alias file generated offline from a Discogs artists dump:

- canonical name plus its aliases/name variations (`<namevariations>` and
  `<aliases>`, merged transitively; optionally `<realname>`).
- do not merge `<members>`.
- strip Discogs `(2)` disambiguation suffixes.
- flag conflicts and ambiguous names for review; never put the same alias in
  two groups.

The existing Discogs audit already streams the dump and parses
`<namevariations>` ([`scripts/lib/artist-allowlist-audit.mjs`](../../scripts/lib/artist-allowlist-audit.mjs),
[`scripts/audit-artist-allowlist.mjs`](../../scripts/audit-artist-allowlist.mjs));
extend it or add a sibling script that emits the alias file and a review
report.

### 2. Configuration and rebuild invalidation

- Add a config file setting (for example `ARTIST_ALIASES_FILE`) and parser in
  [`src/server/config.ts`](../../src/server/config.ts).
- Watch it for changes like the allowlists
  ([`src/server/allowlistWatch.ts`](../../src/server/allowlistWatch.ts)).
- Include the alias contents in `buildConfigPayload()` in
  [`src/server/indexMeta.ts`](../../src/server/indexMeta.ts) so a change
  invalidates the persisted index.
- Bump `SCHEMA_VERSION` because the indexed output changes.

### 3. Resolver

Add a small lookup from folded artist name to the folded names of its group
(canonical plus all aliases). Fold keys consistently with the existing search
folding (`foldSearch`/`foldAlnum`). A library display name that matches any
member of a group gets the whole group's names appended; unmatched names are
unchanged.

### 4. Index-time expansion

Apply the resolver while building the search columns in
[`src/server/sqlite.ts`](../../src/server/sqlite.ts):

- albums: append folded group names to both `search_artist` (for `artist:`
  queries) and `search_text` (for bare album searches);
- tracks: append folded group names to `search_artist` (covers `artist:` and
  bare track searches);
- expand every parsed individual artist, including track-level and
  multi-artist strings, and deduplicate per row.

No changes are needed to the search parser, API, client, display names,
`album_artists`, sorting/ranks, pins, or smart-playlist translation. A search
for `artist:"Tom Jobim"`, bare `Tom Jobim` in Albums or Tracks mode, and the
reverse all match; cards keep showing the original tag names.

## When a canonical artist entity is needed (Phase 2)

A canonical column or `artists` table becomes necessary if the product goal
extends beyond search to **one merged artist identity**:

- the Artists view should show one canonical card with combined counts;
- links, pins, and UI should use the canonical name;
- artist sorting/ranks should follow the canonical identity.

That requires:

- storing a canonical key/group id alongside `album_artists` (or introducing an
  `artists` table);
- grouping `queryArtists()` by canonical key instead of `album_artists.artist`;
- a display-name policy (canonical name vs. the most common library tag) and a
  sort/rank policy;
- updating artist links, pins, and tests.

Even with a canonical column, either index all aliases in the search columns
(Phase 1) or rewrite query terms through the alias map. Indexing all names is
simpler and handles boolean expressions, quotes, `NOT`, pins, and smart
playlists without touching the parser.

## Corner cases and open decisions

- **Ambiguity**: an alias shared by multiple Discogs entries, or a name that is
  one artist's primary name and another's variation. Policy: exact primary
  match wins; ambiguous aliases are withheld for review; the alias file rejects
  a name appearing in multiple groups.
- **Variation scope**: include all `<namevariations>`/`<aliases>`, or filter
  short/partial variations (`Jobim`, `Tom`) to limit false positives and index
  size?
- **`<realname>`**: often a birth name rather than a common credit; exclude
  unless requested.
- **Normalization**: `foldAlnum` removes punctuation but preserves token
  boundaries, so `A.C.` and `A. C.` differ. Decide whether a secondary
  punctuation-collapsing key is needed for lookup.
- **Track-level artists**: expand each parsed name, not the joined raw string.
- **`NOT artist:"Tom Jobim"`**: with expansion this also excludes Antonio
  Carlos Jobim's albums, consistent with treating aliases as the same artist.
- **Discogs source**: `<namevariations>`/`<aliases>` come from the artists
  dump; release-credit `anv` values require the releases dump.
- **Index cost**: every alias increases FTS trigram text; deduplicate and keep
  generated files bounded.
- **Indexing vs query-time expansion**: query-time expansion would avoid
  rebuilds on alias edits but needs parser/boolean/negation handling and keeps
  the alias query in the URL; index-time expansion is simpler and recommended.

## Suggested phases

1. Alias file format + parser/resolver + config/watch/signature.
2. Index-time expansion in `search_artist` and `search_text`; search tests for
   both directions (Albums/Tracks, bare and `artist:` fielded, multi-artist).
3. Discogs alias-generation script with conflict/review report and tests.
4. Optional Phase 2: canonical artist identity for the Artists view and links.

## Test plan

- Unit: alias-file parsing, group resolution, folding, ambiguity rejection,
  multi-artist expansion.
- Search: album and track rows tagged with one alias match queries for every
  other name in the group; bare and `artist:` queries work in both modes;
  display names and `album_artists` remain unchanged; `NOT` behavior.
- Index reuse: editing the alias file changes the build signature and triggers
  a rebuild.
- Script: Discogs `<namevariations>`/`<aliases>` extraction, `(2)` suffix
  stripping, conflict reporting, denylist handling.

## Open questions

1. Is the goal search results only, or should the Artists view merge aliases
   into one canonical artist card?
2. Which Discogs fields: `<namevariations>`, `<aliases>`, `<realname>`?
   Include one-word variations?
3. Alias file format: generated JSON, or plain text like the allowlist? Should
   edits auto-trigger a rebuild?
4. Should aliases be generated offline from a local Discogs artists dump and
   mounted/committed, rather than read at server build time?
5. Conflict policy: automatic primary-name precedence, or always require manual
   review in the alias file?

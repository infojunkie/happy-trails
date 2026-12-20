# Differential reindexing

Status: **Proposed** (planning only; no implementation yet).

## Goal

Keep the persisted SQLite search index current by evaluating changes in the
PostgreSQL source table and applying only the affected work, instead of
rebuilding the whole index from scratch. It must handle **additions, deletions,
and modifications** and produce the same query results, facets, FTS matches,
and sort order as a full rebuild of the same source snapshot.

The full rebuild stays as the fallback for changes that cannot be applied
differentially (schema, build-affecting configuration, allowlist files, large
batches, failures) and as a periodic safety net.

Out of scope:

- Changes to the SQLite schema itself, `SCHEMA_VERSION`, build-affecting config
  or allowlist files. These already invalidate the build signature and force a
  full rebuild; differential reindexing does not change that.
- The `track` table used for playback/cover lookups. It is queried live and is
  not part of the index.
- Using the source `date`/`mdate` columns as an incremental change feed (see
  the change-capture options below).

## How the index is built and refreshed today

- **Source rows.** The index is derived from the configurable `music` table
  ([`docs/mediaserver.sql`](../mediaserver.sql), table `public.music`), filtered
  by `fs_online IS NOT FALSE` and by `IGNORE_FOLDERS`
  ([`src/server/db.ts`](../../src/server/db.ts), `ALBUM_QUERY` and
  `TRACK_INDEX_QUERY`).
- **Snapshot.** [`loadLibraryRows()`](../../src/server/db.ts) runs the album
  aggregate, the per-track query, and the change fingerprint inside one
  `REPEATABLE READ` transaction, so all three describe the same source
  snapshot.
- **Album model.** Rows are grouped by raw album title and effective album
  artist; raw titles are merged after `normalizeAlbumName()` strips a trailing
  ` // …` suffix and trims ([`src/server/search.ts`](../../src/server/search.ts)).
  The album key is `albumKey(album, artist)` (base64url of the JSON pair).
  Album aggregates include track count, duration, minimum year, latest upload
  date, distinct genres/artists/composers/comments, `track_only`, and a
  representative cover path.
- **Derived data.** [`SqliteIndex.build()`](../../src/server/sqlite.ts) writes
  `albums`, `tracks`, the `album_*` mapping tables, genre/region/series facet
  tables, and search columns, then creates FTS triggers and populates
  `album_search`/`track_search` with a single `'rebuild'`. Sorting uses dense
  ranks computed with `Intl.Collator` (`album_rank`, `artist_rank`, `key_rank`,
  `track.artist_rank`, `track.album_rank`, facet `name_rank`).
- **Publication.** In file-backed mode a worker builds a temporary SQLite file;
  the main thread validates it, atomically renames it over
  `happy-trails-index.sqlite`, swaps connections, and closes the previous
  index. A failed build keeps the previous index.
- **Change detection.** [`Library.checkForChanges()`](../../src/server/library.ts)
  runs every `LIBRARY_CHECK_MS` (default 60s). It compares a cheap aggregate
  fingerprint (row count, `MAX(date)`, `MAX(mdate)`, `SUM(filesize)`,
  `MAX(id)`) with the fingerprint stored in `meta`, checks allowlist files, and
  triggers a full rebuild on any difference. See
  [`docs/sqlite-index.md`](../sqlite-index.md) for the full build and query
  model.
- **Cost.** On the 410k-track reference library a full worker build takes
  ~43–46 s, peaks around 560–600 MB RSS, and needs room for two files
  (~750 MB) while the old and new indexes coexist.

What already helps incremental maintenance:

- FTS5 triggers (`albums_ai/ad/au`, `tracks_ai/ad/au` in
  [`src/server/sqlite.ts`](../../src/server/sqlite.ts)) are persisted in the
  database and already maintain `album_search`/`track_search` when rows are
  inserted, deleted, or have their search columns updated.
- `tracks.id` is `music.id`, and `tracks.album_id` maps each indexed track to
  its album; `albums.key` is unique.
- `album_sources` stores every raw album title merged into an album,
  `tracks.source_album` stores each row's raw title, and
  `album_artists`/`album_comments`/`album_series`/`album_genres`/`album_regions`
  hold the per-album mappings that would need to be recomputed.
- The mapping tables and `tracks` reference `albums` with `ON DELETE CASCADE`.

## Source columns and their index effects

| `music` column | Effect on the index |
| --- | --- |
| `id` | Track identity (`tracks.id`); additions/deletions are id-set changes. |
| `fs_online`, `path` | Row inclusion (`IS NOT FALSE`, `IGNORE_FOLDERS`), `format`/`playable`, `TRACKS_FOLDERS` series, album `cover_path` (`MIN(path)`), `track_only` and the ignore-folder filter. |
| `title` | Track row and `search_title`; album `title_track` (computed, currently unused). |
| `album` | Normalized album title and key, `source_album`, `album_sources`, album merge/split. |
| `artist` | Track artist and album `track_artists`; fallback for the effective album artist. |
| `album_artist` | Effective album artist (`ALBUM_ARTIST`), hence the album key and `search_artist`; also the track's album artist. |
| `composer` | Track/album composers and `search_composer`. |
| `comment` | `album_comments` (album aggregate only; not currently part of the search text). |
| `genre` | Per-track and per-album genres/regions, facet counts, search text. |
| `year`, `track`, `disc`, `duration`, `date` | Album `year`, ordering, `latest`, track row fields and `tracks.date`. |
| `mdate`, `filesize` | Used only by the change fingerprint today; not stored in the index. |
| `bitrate`, `frequency`, `channel`, `covercount`, `fs_uuid` | Not indexed. |

Note that `mdate` has an index (`music_mdate_idx`) but the schema has no
trigger that guarantees it changes on every edit, and deletes leave no trace.

## Change capture options

| Option | How it finds changes | Pros | Cons |
| --- | --- | --- | --- |
| **1. Manifest diff in SQLite** (recommended baseline) | Store a per-row hash of the index-relevant projection in the index; when the existing fingerprint moves, scan the source and compare `(id, hash)` sets. | No writes to the source DB; exact additions/modifications/deletions; works with the existing read-only account; self-contained in the index snapshot. | O(N) scan of ~410k rows per detected change; needs periodic reconciliation to catch fingerprint-blind edits. |
| **2. `mdate`/`id` watermark** | Query rows with `mdate > last_mdate` or `id > max_id`, using `music_mdate_idx` and the PK. | Very cheap for updates/inserts. | Deletes are invisible without an id reconciliation scan; depends on the media server updating `mdate` for every relevant edit and on clock/ordering assumptions; `mdate` is null/unchanged for some changes. |
| **3. PostgreSQL change-log trigger** | A trigger on `music` appends `(id, op)` to a change table; the server consumes rows since its last sequence number. | O(changes) per check; exact deletes; catches any edit. | Requires DDL/write access to the source database (the app currently only issues `SELECT`; the table is owned by `MediaIndex`), setup and maintenance of triggers/retention, and trigger overhead on every media-server write. |
| **4. Logical replication / WAL decoding** | Consume a PostgreSQL replication slot. | Exact stream of changes. | Heavy operational setup and permissions; not a good fit for the Synology appliance context. |

**Recommendation:** start with option 1. It requires no change to the source
database and matches the current "snapshot + fingerprint" architecture. Keep
the diff step behind a small interface so option 2 or 3 can replace the scan
later if change frequency or scan cost demands it.

### Fingerprint gate limitation

The existing fingerprint catches inserts, deletes, and edits that move `date`,
`mdate`, `filesize`, and the row count/id maximum. An edit that changes only,
for example, `title` or `comment` without moving `mdate` is invisible to the
gate today. Differential reindexing inherits that gap. Mitigations:

- Run the manifest diff on a slower reconciliation schedule (for example once
  every few hours or once a day) even when the fingerprint has not moved.
- Optionally strengthen the fingerprint with a per-row hash aggregate over the
  indexed columns; this is still O(N) but can run less often than the cheap
  check.
- Or adopt option 3 (trigger change log) where DDL access is available.

## Detailed design

### 1. Source manifest in the index

Add a manifest table to the SQLite schema, populated by the full build and
updated in the same transaction as each incremental apply:

```sql
CREATE TABLE source_rows (
  id    INTEGER PRIMARY KEY,   -- music.id
  hash  TEXT NOT NULL          -- hash of the index-relevant projection
) STRICT;
```

- Only **included** rows (passing `fs_online` and `IGNORE_FOLDERS`) are stored.
  A row leaving or entering the filtered set therefore appears as a delete or
  add.
- `hash` covers the union of fields used by `ALBUM_QUERY` and
  `TRACK_INDEX_QUERY`: effective album artist, raw `album`, `title`, `artist`,
  `composer`, `comment`, `genre`, `year`, `track`, `disc`, `duration`,
  formatted `date`, `path`, and the derived format. It excludes non-indexed
  columns (`bitrate`, `frequency`, `channel`, `covercount`, `fs_uuid`,
  `mdate`, `filesize`) so a size-only change does not cause index work.
- Define a canonical encoding (explicit null markers, fixed delimiters or JSON,
  the same `to_char` date format as the build) and compute the hash in
  PostgreSQL (for example `md5` of the encoded projection). Add a parity test
  that the SQL projection and the Node mapping produce identical hashes for
  nulls, empty strings, and formatted dates.
- Tie the manifest format to `SCHEMA_VERSION` (already stored in `meta`); an
  index built before the manifest existed is rejected and rebuilt once (as
  happens today on a schema bump).
- Estimate: 410k rows of an id plus a hex hash is on the order of 25–40 MB
  including row overhead (the prototype measures ~29 MB), small relative to
  the ~373 MB index. Optionally store the computed `album_key` alongside the
  hash to simplify old-album lookup; `tracks.album_id` → `albums.key` can also
  provide it.

### 2. Detecting changes and computing a delta

1. On each library check, keep the cheap fingerprint query first. If it is
   unchanged and no reconciliation is due, stop.
2. When the fingerprint moves (or reconciliation is due), open one
   `REPEATABLE READ` transaction and read:
   - the current fingerprint (same query as today), and
   - `(id, hash)` for every included row, ordered by `id` (keyset pagination
     by `id` keeps memory bounded if the projection is built in Node rather
     than hashed in SQL).
3. Diff against `source_rows`:
   - **added** = in source snapshot, absent from manifest;
   - **removed** = in manifest, absent from source snapshot (deleted row,
     `fs_online` turned false, or moved under an ignored folder);
   - **modified** = present in both with a different hash.
4. If the diff is empty (for example `filesize` moved but no indexed field
   changed), update `meta.fingerprint` to the snapshot fingerprint and stop;
   no index writes are needed.
5. The fingerprint stored after a successful apply must be the one from the
   same snapshot query. Changes made while the diff/apply runs are picked up by
   the next check, matching the current "changes during a rebuild are not
   lost" behavior.

### 3. Mapping changed rows to affected albums and tracks

- **Tracks:** added and modified ids need new/updated track rows; removed ids
  need their track rows deleted. A modified row whose effective album artist
  or normalized album title changed moves from one album to another.
- **Affected album keys:** for every added or modified row compute the new key
  with the same helpers as the build:

  ```text
  album   = normalizeAlbumName(sourceAlbumTitle(row.album))
  artist  = COALESCE(NULLIF(album_artist, ''), NULLIF(artist, ''), 'Unknown Artist')
  key     = albumKey(album, artist)
  ```

  For removed/modified rows, the old album key comes from SQLite (`tracks` join
  `albums`). The affected set is the union of old and new keys.
- **Deleting albums:** an affected album with no remaining source rows is
  deleted (along with its mapping rows and tracks).
- **Creating albums:** a new key with at least one row creates a new album row
  and its mappings, exactly as the build would.
- **Albums that may not be fully represented by changed rows:** recompute each
  affected album from the source snapshot, never by arithmetic on the old
  aggregates. A single track edit can change `year`, `latest`, `cover_path`,
  `comments`, `genres`, `track_only`, `source_albums`, or the album artist's
  parsed names.

### 4. Recomputing album aggregates from the same snapshot

For each affected album key, fetch its full row set from the same PostgreSQL
transaction and run the same aggregation logic as the full build:

- The raw-title set for an existing album is already stored in
  `album_sources`; add the raw titles of any changed rows that now map to the
  key. Because unchanged rows cannot introduce a new raw title, this set is
  complete without needing to reimplement `normalizeAlbumName()` in SQL.
- Query a parameterized variant of `ALBUM_QUERY` filtered by effective album
  artist and the raw-title set (`m.album = ANY($titles)`), handling the
  `(Unknown Album)` case where `album` is NULL or blank (NULL does not match
  `ANY`).
- Reuse the build's accumulator, series detection, genre/region
  classification, search-column folding, cover preference, comment sorting, and
  mapping-write code. Refactoring the monolithic `SqliteIndex.build()` into
  reusable per-album/per-track helpers and writers is a prerequisite so both
  paths cannot drift.
- Fetch full track projections for added/modified ids with the same expressions
  as `TRACK_INDEX_QUERY` (`ALBUM_ARTIST`, `to_char(date)`, format from path),
  and resolve `track_series` via `trackSeriesForPath()`.

### 5. Applying the delta to SQLite

Run the whole apply inside one SQLite transaction:

1. Delete removed/changed track rows explicitly (`DELETE FROM tracks WHERE id
   IN ...`) so the `tracks_ad` trigger removes their FTS entries.
2. Delete the old mapping rows and album row for each affected album (or
   update them in place). Prefer explicit deletes plus inserts over
   `INSERT OR REPLACE`, which can silently cascade-delete tracks and (with
   `recursive_triggers` off) skip the album delete trigger, leaving stale
   `album_search` tokens (validated by the prototype).
3. Insert recomputed album rows, mapping rows (`album_artists`,
   `album_sources`, `album_comments`, `album_series`, `album_genres`,
   `album_regions`), and the new/updated track rows. Album/track search-column
   changes fire the existing FTS triggers.
4. Update facet tables:
   - Adjust `genres`/`regions`/`series` `album_count` and `track_count` by the
     affected album/track deltas, or recompute counts from the mapping tables
     for affected keys.
   - Add facet rows for newly appearing keys and remove rows that no longer
     occur. Decide the canonical `name` policy (see corner cases); `name_rank`
     lives in small tables and can be recomputed cheaply.
5. Update ranks if the name universe changed (see below), and `meta`:
   `fingerprint`, `version` (incremented), `album_count`, `track_count`,
   `built_at`/`updated_at`, and `region_count`.
6. Update `source_rows` for the added/modified/removed ids.
7. Verify the build invariant `SUM(albums.track_count) == COUNT(tracks)` (and
   optionally FTS integrity) before committing; roll back on mismatch.

SQLite details that matter for the update path:

- `node:sqlite`'s `DatabaseSync` enables foreign key constraints by default
  (`enableForeignKeyConstraints` defaults to true), so an `albums` delete
  cascades to `tracks` even though `openExisting()` does not run the pragma.
  The cascade still fires the `tracks_ad` trigger and cleans FTS with
  `recursive_triggers` off. Deleting tracks explicitly before the album keeps
  the ordering obvious; a connection created with foreign keys disabled leaves
  orphan tracks, so the incremental writer must keep constraints enabled and
  test that album deletions leave no stale `track_search` entries.
- The FTS triggers only fire on insert/delete and updates of `search_*`
  columns, so updating non-search album columns (ranks, counts, cover, etc.)
  does not touch the FTS index.
- Per-row trigger maintenance is slower than the bulk `'rebuild'` used by a
  full build, but the delta is small; consider `INSERT INTO fts(fts) VALUES
  ('optimize')` occasionally.

### 6. Ranks under incremental updates

Ranks are the hardest part of differential reindexing. The current build
assigns dense ranks from `Intl.Collator` over the full name universe:

- `albums.album_rank`, `albums.artist_rank`, `albums.key_rank`;
- `tracks.artist_rank` (per visible track artist) and `tracks.album_rank` (a
  copy of the album rank);
- facet `name_rank` for genres, regions, and series.

Adding or removing a name, or renaming an album/artist, can shift the dense
integer rank of every name that sorts after it, and with it every row that
stores a copy of that rank. Options:

1. **Full fallback in Phase 1 (recommended first step).** If a change would
   alter the album/artist/key/track-artist name universe (adding, removing, or
   renaming an album, artist, track artist, or key), fall back to a full
   rebuild. Facet tables (genres, regions, series) are small and can be
   recomputed in full on each apply; if that is not implemented at first,
   include facet-name changes in the fallback too. Track-level edits that do
   not change album/artist names (title, composer, year, duration, date,
   comment on an existing album) can be applied incrementally. This keeps the
   first milestone simple and always correct.
2. **Recompute dense ranks and update affected rows.** Recompute the ranks in
   JS (cheap for ~30k albums) and update `albums`/`tracks` rows whose rank
   changed. Because `tracks.album_rank`/`artist_rank` are copied onto ~410k
   track rows, an early insertion can force a large rewrite of the tracks table
   and its indexes.
3. **Gap (sparse) ranks.** Assign ranks in steps (for example multiples of
   1024); on insert, use the midpoint between neighbours, rebalancing only a
   local range when a gap is exhausted. Names that fold to the same key keep
   sharing a rank. Then only the inserted/renamed entity and a localized range
   shift, and `tracks.album_rank`/`artist_rank` copies are updated only for
   the affected entities. This is the recommended long-term approach once
   Phase 1 has established the update path.
4. **Replace ranks with a binary-comparable sort key.** Store a precomputed
   text key per name (folded and numeric-padded to approximate the collator)
   and order by it; no other rows shift on insert. This is a deeper schema and
   query redesign and needs careful verification against `Intl.Collator`
   ordering (including ties across accents/punctuation and numeric runs).

Facet `name_rank` tables are small enough to recompute in full on every
incremental apply, regardless of which option is chosen for albums/tracks.

### 7. Publication, atomicity, and concurrency

The main thread keeps an open `DatabaseSync` connection to the live index while
serving requests, and the incremental work should not block the event loop.
Two viable delivery models:

1. **Copy-and-swap (recommended for Phase 1).** The worker copies the current
   `happy-trails-index.sqlite` to a temporary file (same directory), applies
   the delta there, validates it, and the main thread validates/renames it over
   the stable path and swaps connections—reusing the existing publication
   path. Main-thread readers keep serving the old file throughout; a failure
   deletes only the copy. Costs a full file copy (~373 MB, roughly 0.5–several
   seconds depending on storage) plus double disk space during the update, but
   avoids WAL/sidecar and concurrent-writer complexity. Disk space during a
   copy+delta is comparable to the existing rebuild (~750 MB).
2. **In-place WAL update.** Put the index in WAL mode (`-wal`/`-shm` sidecars
   appear beside the database), have the worker open the live file, run one
   `IMMEDIATE` transaction, and commit while the main connection keeps reading
   its last committed snapshot. This avoids the file copy and is better if
   changes are frequent, at the cost of sidecar files, checkpoint/recovery
   handling, `busy_timeout`/lock-retry logic, and the existing
   "single disposable file" assumptions in the storage docs. Switching a
   published file to WAL must also be ordered around the rename/swap so the
   startup path opens a consistent database.

A third option—applying the transaction on the main thread—blocks HTTP while
it runs and is only acceptable for tiny deltas; it is not recommended as the
general path.

For `:memory:` mode, differential updates would run on the main thread; the
initial recommendation is to keep the existing full rebuild for that mode.

### 8. Failure handling and full-rebuild fallbacks

Differential apply failure must leave the previous snapshot untouched: roll
back the SQLite transaction (or discard the copied file), keep the previous
fingerprint and manifest, report the error, and retry on the next interval.

Fall back to the existing full rebuild when any of the following holds:

- no persisted index, schema/build-signature mismatch, or a config/allowlist
  change (already handled today);
- the index has no `source_rows` manifest (upgrade from the current format);
- the delta exceeds a configurable threshold (for example more than a few
  thousand rows or a percentage of the library—measure, since a full build is
  ~45 s);
- a rank-universe change occurs before incremental ranks are implemented;
- the transactional apply fails validation (count invariant, FTS check) or the
  file is locked/unavailable;
- repeated incremental failures (avoid an endless retry loop);
- a manual force-rebuild request, if added to `/api/status`/admin tooling.

### 9. Metadata, status, and logging

- Reuse the JSONL build log (`BuildLogger`):
  `build.change_detected` → a diff event with counts
  (`added`/`removed`/`modified` ids, affected albums, snapshot fingerprint,
  diff duration) → apply timings → `build.success`/`build.error`, plus a
  `fallback` event with the reason when the full rebuild path is taken.
- Console output should distinguish an incremental update from a full rebuild,
  for example `[library] updating index (2 added, 1 removed, 5 modified)` vs
  the existing `[library] rebuilding index (...)`.
- Update `lastChangeReasons` with a concise description (for example
  `database changed: 2 added, 1 removed, 5 modified`) and increment
  `libraryVersion` after a successful apply so clients detect the new snapshot
  and enable the Refresh control as they do after a rebuild.
- Decide whether `meta.built_at`/`lastRefreshed` is updated on incremental
  applies or a separate `updated_at` is added (the UI labels it "Library
  indexed …").

## Suggested phases

1. **Refactor for shared aggregation.** Extract the album accumulator,
   per-track row builder, series/genre/region handling, rank computation, and
   mapping writers from `SqliteIndex.build()` into reusable helpers. Add the
   `source_rows` manifest table and populate it during the full build; bump
   `SCHEMA_VERSION`. This changes the index format but not behavior.
2. **Diff and apply the common cases.** Add the manifest-diff query,
   affected-album discovery, targeted album re-aggregation, SQLite delta
   writer, and status/logging. Use copy-and-swap (or WAL if preferred) and keep
   full-rebuild fallbacks for rank-universe changes, large deltas, and
   failures. Prove full-vs-differential equivalence in tests.
3. **Incremental ranks and facets.** Implement gap ranks (or the chosen rank
   strategy), facet canonical-name updates, and remove the rank fallback.
   Tune thresholds and add periodic reconciliation for fingerprint-blind
   edits.
4. **Optional faster change capture.** If full-row manifest scans prove too
   expensive at the chosen cadence, add the PostgreSQL trigger change log or a
   watermark fast path, keeping the manifest diff as reconciliation.

## Corner cases and open design points

- **Album key changes:** editing `album`, `album_artist`, or falling back
  between `artist`/`album_artist` moves a track between album keys; both old
  and new albums need recomputation, and the old album may disappear.
- **Album merges and splits:** a raw title such as `X // Bonus Tracks` merging
  into `X`; removing the last ` // …` row may split the aggregate back.
- **Last track removed / first track added:** deleting an album when its row
  set becomes empty; creating a new album and its facet entries.
- **`(Unknown Album)`:** NULL and blank raw album titles normalize to the
  placeholder and do not match `album = ANY(...)`; handle them explicitly.
- **`track_only` flips:** adding or removing a row under `TRACKS_FOLDERS`
  changes the album's visibility and its facet album counts.
- **Path changes:** moving a row can change inclusion (`IGNORE_FOLDERS`),
  the extension-derived `format`/`playable`, `TRACKS_FOLDERS` series, the
  album's `cover_path`, and `track_only` at once.
- **`fs_online` toggles:** false → delete; true → insert; a row may also
  disappear from the filtered set by moving under an ignored folder.
- **Non-indexed edits:** `filesize`/`mdate` can move the fingerprint while no
  indexed field changes; the diff should find nothing and update only the
  stored fingerprint.
- **Fingerprint-blind edits:** changes that leave `date`/`mdate`/size/count/id
  unchanged are not detected by the current gate; decide the reconciliation
  cadence or change-capture upgrade.
- **Multiple changed rows in one album:** deduplicate album keys and recompute
  each album once; update `album_id`/`album_rank` (and other album-derived track
  fields) for all tracks of an affected album, not only the changed ids.
- **Comments/composers/genres:** distinct/sorted aggregates can change when a
  row that supplied a value disappears; recompute, don't delta-arith.
- **Facet canonical names:** the build uses the first spelling encountered in
  build iteration order; incremental updates need a deterministic policy
  (preserve the existing spelling unless it no longer occurs, or define a
  stable rule used by both paths).
- **Rank ties and ordering:** names that fold equal share a rank; gap ranks and
  any sort-key redesign must preserve the existing tie-breaking and numeric
  ordering tests.
- **FTS maintenance:** the triggers live in the persisted database and fire on
  row deletes, including FK cascade deletes under `node:sqlite` (which enables
  foreign keys by default). Keep foreign keys enabled on every writer
  connection and still test that album deletions leave no stale
  `track_search` entries.
- **Configuration/allowlist changes:** still take the full rebuild path (build
  signature), not the differential path.
- **Old indexes:** an index built before the manifest table exists is rejected
  by the schema/signature check and rebuilt once, populating the manifest.
- **Concurrent source changes:** the diff/apply uses one repeatable-read
  snapshot; edits made after the snapshot are left for the next check.
- **Crash/failure during apply:** transaction rollback or discarded copy keeps
  the old snapshot; in WAL mode, SQLite recovery applies or discards the
  committed transaction atomically, and the manifest/meta live in the same
  transaction.
- **`:memory:` mode:** no cross-thread file sharing; keep the full rebuild or
  run synchronous updates on the main thread.
- **Multiple instances:** the index directory is still single-writer; this
  feature does not change that contract.

## Test plan

- **Unit:** hash projection parity (NULL vs empty, formatted date, path
  format); diff classification (added/removed/modified/no-op); affected-album
  key computation including normalized titles and effective artist fallback;
  shared album aggregation parity; facet count/canonical-name updates; gap-rank
  insertion/deletion/rebalance (if adopted).
- **Equivalence oracle:** on a fixture source, apply a sequence of inserts,
  updates, and deletes; compare the differentially updated index with a
  from-scratch build of the same snapshot across all tables (albums, mappings,
  tracks, facets, FTS queries, sorted listings, counts) ignoring
  timestamps/version.
- **Scenario coverage:** single track metadata edit; title/comment-only edit;
  album/artist change (move); album merge/split; last-track deletion;
  first-track insertion; `track_only` flip; path move into/out of
  `IGNORE_FOLDERS`/`TRACKS_FOLDERS`; `fs_online` toggle; `(Unknown Album)`
  NULL/blank; new genre/region/series; comment/composer set changes; cover path
  change; `latest`/`year`/duration changes.
- **FTS:** inserted, updated, and deleted tracks/albums match search results
  immediately after apply; album deletion with track removal leaves no stale
  `track_search` entries.
- **Failure/fallback:** injected SQLite/Postgres errors roll back and preserve
  the old snapshot; fallback triggers on rank-universe change, delta threshold,
  missing manifest, config/allowlist change, and validation failure; retry
  behavior and status/log output.
- **Concurrency:** source edits during diff/apply are picked up on the next
  check; readers during copy-and-swap or WAL apply keep seeing a consistent
  old/new snapshot.
- **Performance:** measure diff scan, targeted album re-aggregation, and apply
  time for 1, 100, and 10k changed rows on the 410k-track reference library;
  verify memory, lock contention, disk usage, and that non-indexed-only
  changes are cheap.
- **Regression:** full build, startup restore, signature/schema invalidation,
  allowlist watching, and existing search/sort/facet tests remain unchanged.

## Prototype scripts

Planning prototypes live in
[`scripts/prototypes/differential-reindexing/`](../../scripts/prototypes/differential-reindexing/);
see its [README](../../scripts/prototypes/differential-reindexing/README.md)
for commands and caveats. Results at the time of writing (Node 24.22.2,
SQLite 3.53.4):

- `sqlite-delta.mjs` — confirmed the FTS triggers keep both FTS tables
  consistent across insert/update/delete, FK cascade delete, explicit
  delete + insert, and rollback; confirmed `node:sqlite` enables foreign keys
  by default, and that `INSERT OR REPLACE` cascades away tracks while leaving
  stale `album_search` tokens.
- `gap-ranks.mjs` — gap ranks matched dense-rank order and ties through 200
  randomized operations (1,252 folded keys, 9 rebalances); on 20,000 keys,
  inserting after a random existing name shifted 9,366.7 dense ranks on
  average versus 0 for gap ranks.
- `wal-concurrency.mjs` — a worker writer and main reader share a WAL
  database with snapshot isolation; rollback works; `-wal`/`-shm` sidecars
  appear.
- `copy-swap.mjs` — renaming a modified copy over the stable path leaves the
  open main connection on the old inode while a new connection sees the new
  data; a synthetic 256 MB copy took ~155–170 ms on the test machine.
- `manifest-diff.mjs` — a 410k-row manifest is ~29 MB; SQL temp-table diff
  queries took ~40–55 ms each (~207 ms combined) and the JS Map diff took
  ~85–90 ms after a ~725–740 ms load. PostgreSQL transfer is not included.
- `pg-scan.mjs` — opt-in read-only PostgreSQL benchmark (not run during
  planning) for fingerprint timing, row-hash scan, watermark/keyset plans,
  triggers/indexes, and a targeted album query.

## Open questions

1. Is a full manifest scan of ~410k rows acceptable whenever the fingerprint
   moves, or is a source-side change feed (PostgreSQL trigger change log)
   required from day one? Is DDL/write access to the source database ever
   acceptable in deployment?
2. How should edits that do not move the current fingerprint be caught:
   periodic reconciliation scans, a stronger hash aggregate, or a change log?
3. What are acceptable change volumes and fallback thresholds (rows/albums/
   percentage) before switching to a full rebuild?
4. Rank strategy: start with a full-rebuild fallback on any rank-universe
   change and add gap ranks later, or implement gap ranks (or a sort-key
   redesign) immediately?
5. Publish model: copy-and-swap (simple, extra copy I/O) or in-place WAL
   updates (faster, sidecar/recovery complexity)?
6. Manifest storage: minimal `(id, hash)` plus targeted source re-queries, or
   keep more per-row fields in SQLite to recompute albums locally?
7. Facet canonical display-name policy when the spelling that supplied the
   current name disappears.
8. Should the existing fingerprint be strengthened, and what should happen to
   `built_at`/`lastRefreshed` after an incremental update?
9. Should `:memory:` mode gain differential updates or keep the full rebuild?
10. Should there be a manual "reindex now" action/API, and which full-rebuild
    fallbacks should be observable in `/api/status`?
